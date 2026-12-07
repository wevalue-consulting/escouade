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
 * CE N'EST PAS UN BAC À SABLE DU NOYAU, pas plus que pour le PDF : même utilisateur, même
 * conteneur. La frontière réelle : les limites tenues par le parent (taille, délai, mémoire,
 * sortie), l'environnement sans secret, les API réseau du web fermées avant de charger quoi que ce
 * soit, et un lecteur qui ne suit aucune adresse (voir l'en-tête de `office-markdown.ts`).
 *
 * Avant de toucher au document :
 *  - il ferme les voies réseau (`closeTheNetwork`, la même que pour le PDF : son message d'erreur
 *    nomme le PDF, il ne sort jamais d'ici) ;
 *  - il fait taire la console, pour que rien d'autre que le résultat n'arrive sur la sortie ;
 *  - sous Linux, il se désigne au noyau comme le premier processus à tuer en cas de manque de
 *    mémoire (`oom_score_adj` à 1000).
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
  result = reader.readOfficeDocument(bytes, limits, start);
} catch {
  result = { ok: false, reason: "malformed" };
}
await Bun.write(Bun.stdout, JSON.stringify(result));
process.exit(0);
