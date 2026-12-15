// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#571) : le processus enfant qui lit un document Word ou OpenDocument. Jamais importé :
 * `office-text.ts` le lance avec `bun --smol --no-env-file --no-install`, sans les variables du
 * serveur (sa seule variable : `DO_NOT_TRACK=1`, qui coupe le rapport de plantage de Bun vers
 * bun.report), lui passe le document sur son entrée standard et lit une seule ligne JSON sur sa
 * sortie. C'est l'enveloppe du PDF (`pdf-text-child.ts`), dont il reprend les gardes.
 *
 * Un document de bureau est une archive ZIP pleine de XML : le décompresser et l'analyser se fait
 * ici, à part du serveur. S'il boucle, s'il gonfle ou s'il plante, c'est ce processus que le parent
 * tue, et il ne partage ni la mémoire du serveur, ni ses connexions à la base, ni ses secrets.
 *
 * ISOLÉ PAR LE NOYAU, SOUS LINUX, comme celui du PDF (Escouade, #609) : `closeTheNetwork` le relance
 * une fois sous Landlock, puis pose un filtre seccomp sur tous ses fils (`kernel-sandbox.ts`). Un code
 * détourné dans l'analyse de l'archive ou du XML ne peut plus ouvrir de socket (ni `node:net`, ni
 * `Bun.fetch`), ni lancer un programme, ni lire `/proc/<pid du serveur>/environ` ou un fichier hors de
 * Bun, de ses bibliothèques et du code du serveur, ni écrire où que ce soit, ni signaler un autre
 * processus. Le détail et ses preuves : l'en-tête de `pdf-text-child.ts`. S'il ne peut pas s'isoler,
 * il s'arrête sans lire. Hors de Linux, rien n'est isolé. La frontière tient aussi aux limites du
 * parent (taille, délai, mémoire, sortie), à l'environnement sans secret et à un lecteur qui ne suit
 * aucune adresse (voir l'en-tête de `office-markdown.ts`).
 *
 * Avant de toucher au document :
 *  - il s'isole et ferme les voies réseau (`closeTheNetwork`, la même que pour le PDF : son message
 *    d'erreur nomme le PDF, il ne sort jamais d'ici). Sous Linux, l'isolement le désigne d'abord au
 *    noyau comme le premier processus à tuer en cas de manque de mémoire (`oom_score_adj` à 1000) ;
 *  - il fait taire la console, pour que rien d'autre que le résultat n'arrive sur la sortie.
 * Son propre `volunteerForTheOomKiller`, plus bas, est devenu redondant : il vient après
 * l'isolement, qui a déjà posé la valeur, et sous Linux l'écriture y est refusée, sans dommage.
 * Le lecteur (`office-markdown.ts`, et htmlparser2 avec lui) n'est chargé qu'APRÈS : ce qu'il
 * exécute au chargement trouve déjà le réseau fermé.
 */

import { closeTheNetwork, silenceTheConsole } from "./pdf-child-sandbox";

async function volunteerForTheOomKiller(): Promise<void> {
  if (process.platform !== "linux") return;
  try {
    const { writeFile } = await import("node:fs/promises");
    await writeFile("/proc/self/oom_score_adj", "1000");
  } catch {
    // Un noyau qui refuse ne change rien au reste : le plafond du parent s'applique quand même.
  }
}

type Limits = {
  maxCharacters: number;
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
};

/** Escouade (#658) : où commencer la lecture d'un classeur, tel que le serveur l'a revérifié. */
type Start = { index: number; cell: string };

function readLimits(): Limits {
  const parsed = JSON.parse(process.argv[2] ?? "{}") as Partial<Limits>;
  const limits = {
    maxCharacters: Number(parsed.maxCharacters),
    maxEntries: Number(parsed.maxEntries),
    maxEntryBytes: Number(parsed.maxEntryBytes),
    maxTotalBytes: Number(parsed.maxTotalBytes),
  };
  if (!Object.values(limits).every((value) => value > 0)) {
    throw new Error("Limites de lecture absentes.");
  }
  return limits;
}

function readStart(): Start | null {
  const { start } = JSON.parse(process.argv[2] ?? "{}") as {
    start?: Partial<Start>;
  };
  if (start === undefined) return null;
  if (typeof start.index !== "number" || typeof start.cell !== "string") {
    throw new Error("Départ de lecture illisible.");
  }
  return { index: start.index, cell: start.cell };
}

/** Escouade (#1434) : le texte de recherche d'un document Word est-il demandé ? */
function readSearch(): boolean {
  const { search } = JSON.parse(process.argv[2] ?? "{}") as {
    search?: unknown;
  };
  return search === true;
}

closeTheNetwork();
silenceTheConsole();
await volunteerForTheOomKiller();

let result: unknown;
try {
  const limits = readLimits();
  const asked = readStart();
  const bytes = new Uint8Array(await Bun.stdin.arrayBuffer());
  const reader = await import("./office-markdown");
  const start =
    asked === null ? null : reader.sheetStartOf(asked.index, asked.cell);
  if (asked !== null && start === null)
    throw new Error("Départ de lecture illisible.");
  result = reader.readOfficeDocument(bytes, limits, start, readSearch());
} catch {
  result = { ok: false, reason: "malformed" };
}
await Bun.write(Bun.stdout, JSON.stringify(result));
process.exit(0);
