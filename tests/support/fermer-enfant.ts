// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { readFile } from "node:fs/promises";

/**
 * Escouade (#1146) : fermer le processus qu'une suite a lancé, dans un délai borné, et dire pourquoi
 * s'il ne se ferme pas.
 *
 * POURQUOI. Une suite qui lance l'ordinateur (`src/index.ts`) l'arrêtait par `child.kill()` puis
 * `await child.exited`, dans un `afterAll` sans délai, donc avec les 5 s de Bun. Sur SIGTERM,
 * l'ordinateur ferme ses navigateurs pour écrire leurs profils : au moins 2 s fixes
 * (`CLOSE_SETTLE_MS`), plus la fermeture de Chromium et l'écriture des cookies. Mesuré en CI, 2,07 à
 * 2,13 s quand le runner va bien. Sur un runner chargé, l'attente a passé les 5 s : Bun a compté un
 * échec sans nom (« a beforeEach/afterEach hook timed out »), puis tué l'ordinateur encore en train
 * de se fermer (« killed 1 dangling process »), sans rien dire de ce qu'il faisait.
 *
 * CE QUE FAIT CETTE FONCTION.
 * - SIGTERM, comme `docker stop`, puis attente de la sortie pendant `borneMs` au plus.
 * - Sorti à temps : les processus qu'il avait lancés (Chromium) doivent être partis avec lui. Ceux qui
 *   restent encore au bout de `survivantsMs` sont une fuite : ils sont tués, et la fonction lève une
 *   erreur qui les nomme.
 * - Pas sorti à temps : la fonction relève ce qui tourne encore sous lui et la fin de son journal,
 *   tue l'enfant et ses descendants par SIGKILL, et lève une erreur qui dit tout cela.
 *
 * Elle ne tue que l'enfant et les processus qui descendent de lui, reconnus par leur pid et leur
 * commande : jamais un processus qu'un pid réattribué ferait prendre pour l'un d'eux. Elle rend la
 * main au plus `borneMs + survivantsMs` après le signal quand l'enfant sort, `borneMs + 2 × SIGKILL_MS`
 * quand il ne sort pas : le hook qui l'appelle doit avoir un délai plus grand que le pire des deux,
 * sinon Bun le coupe avant le diagnostic.
 */
export type FermerEnfantOptions = {
  /** Le nom de l'enfant dans les messages, par exemple « l'ordinateur ». */
  nom: string;
  /** L'attente de la sortie après SIGTERM. 15 s : sept fois la fermeture ordinaire, et sous les 30 s du conteneur. */
  borneMs?: number;
  /** Combien de temps les descendants ont pour partir après la sortie de l'enfant. */
  survivantsMs?: number;
  /** Un fichier où l'enfant écrit : sa fin est citée si l'enfant ne se ferme pas. */
  journal?: string;
};

const BORNE_MS = 15_000;
const SURVIVANTS_MS = 2_000;
/** Ce qu'on laisse à un processus tué par SIGKILL pour disparaître. */
const SIGKILL_MS = 2_000;
const LIGNES_DE_JOURNAL = 20;

type Processus = { pid: number; ppid: number; commande: string };

/** Les processus vivants de la machine, zombies exclus. `ps` s'écrit pareil sous Linux et macOS. */
function processus(): Processus[] {
  const sortie = Bun.spawnSync(["ps", "-A", "-o", "pid=,ppid=,stat=,command="])
    .stdout.toString()
    .split("\n");
  const vivants: Processus[] = [];
  for (const ligne of sortie) {
    const champs = ligne.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
    if (!champs || champs[3]?.startsWith("Z")) continue;
    vivants.push({
      pid: Number(champs[1]),
      ppid: Number(champs[2]),
      commande: champs[4] ?? "",
    });
  }
  return vivants;
}

/** Les descendants vivants de `pid`, enfants des enfants compris. */
function descendants(pid: number, tous = processus()): Processus[] {
  const parParent = new Map<number, Processus[]>();
  for (const p of tous)
    parParent.set(p.ppid, [...(parParent.get(p.ppid) ?? []), p]);
  const trouves: Processus[] = [];
  const suivre = (parent: number) => {
    for (const p of parParent.get(parent) ?? []) {
      trouves.push(p);
      suivre(p.pid);
    }
  };
  suivre(pid);
  return trouves;
}

/** Ceux de `connus` qui tournent encore : même pid et même commande, pour ne pas suivre un pid réattribué. */
function encoreLa(connus: Processus[]): Processus[] {
  const vivants = new Map(processus().map((p) => [p.pid, p.commande]));
  return connus.filter((p) => vivants.get(p.pid) === p.commande);
}

function tuer(liste: Processus[]): void {
  for (const p of liste) {
    try {
      process.kill(p.pid, "SIGKILL");
    } catch {
      // Parti entre le relevé et le signal : c'est ce qu'on voulait.
    }
  }
}

async function attendre(
  condition: () => boolean,
  ms: number,
): Promise<boolean> {
  const fin = Date.now() + ms;
  for (;;) {
    if (condition()) return true;
    if (Date.now() >= fin) return false;
    await Bun.sleep(50);
  }
}

/** La sortie de l'enfant, ou `false` au bout de `ms`, sans laisser de minuterie derrière. */
async function sortieAvant(
  enfant: Bun.Subprocess,
  ms: number,
): Promise<boolean> {
  let minuterie: ReturnType<typeof setTimeout> | undefined;
  const delai = new Promise<false>((resolve) => {
    minuterie = setTimeout(() => resolve(false), ms);
  });
  try {
    return await Promise.race([enfant.exited.then(() => true as const), delai]);
  } finally {
    clearTimeout(minuterie);
  }
}

function lister(liste: Processus[]): string {
  return liste
    .map((p) => `  ${p.pid} (parent ${p.ppid}) ${p.commande.slice(0, 200)}`)
    .join("\n");
}

async function finDuJournal(chemin: string | undefined): Promise<string> {
  if (!chemin) return "";
  const texte = await readFile(chemin, "utf8").catch(() => "");
  const lignes = texte.trimEnd().split("\n").slice(-LIGNES_DE_JOURNAL);
  return lignes.length && lignes[0]
    ? `\nFin de son journal :\n${lignes.map((l) => `  ${l}`).join("\n")}`
    : "\nSon journal est vide.";
}

export async function fermerEnfant(
  enfant: Bun.Subprocess,
  options: FermerEnfantOptions,
): Promise<void> {
  const {
    nom,
    borneMs = BORNE_MS,
    survivantsMs = SURVIVANTS_MS,
    journal,
  } = options;
  if (enfant.exitCode !== null || enfant.signalCode !== null) return;

  // Relevés avant le signal : une fois l'enfant sorti, ses descendants n'ont plus de lien avec lui.
  const avant = descendants(enfant.pid);
  const debut = performance.now();
  enfant.kill("SIGTERM");

  if (await sortieAvant(enfant, borneMs)) {
    const lances = encoreLa(avant);
    if (
      lances.length === 0 ||
      (await attendre(() => encoreLa(lances).length === 0, survivantsMs))
    )
      return;
    const survivants = encoreLa(lances);
    tuer(survivants);
    const secondes = ((performance.now() - debut) / 1000).toFixed(1);
    throw new Error(
      `${nom} (pid ${enfant.pid}) est sorti sur SIGTERM (code ${enfant.exitCode}), mais ${survivants.length} processus qu'il avait lancés tournaient encore ${secondes} s après le signal. Tués par SIGKILL :\n${lister(survivants)}`,
    );
  }

  // Pas sorti dans la borne : relever ce qui tourne encore sous lui, puis tout tuer.
  const secondes = ((performance.now() - debut) / 1000).toFixed(1);
  const restants = [
    ...new Map(
      [...encoreLa(avant), ...descendants(enfant.pid)].map((p) => [p.pid, p]),
    ).values(),
  ];
  const fin = await finDuJournal(journal);
  enfant.kill("SIGKILL");
  tuer(restants);
  const tue = await sortieAvant(enfant, SIGKILL_MS);
  const partis = await attendre(
    () => encoreLa(restants).length === 0,
    SIGKILL_MS,
  );
  const apres = encoreLa(restants);
  throw new Error(
    [
      `${nom} (pid ${enfant.pid}) ne s'est pas fermé dans les ${borneMs / 1000} s qui ont suivi SIGTERM (${secondes} s écoulées). Arrêté par SIGKILL${tue ? "" : ", sans sortir pour autant"}.`,
      restants.length
        ? `Ses descendants encore là au bout de la borne, tués aussi :\n${lister(restants)}`
        : "Aucun descendant encore là au bout de la borne : c'est lui seul qui ne sortait pas.",
      partis ? "" : `Encore là après SIGKILL :\n${lister(apres)}`,
    ]
      .filter(Boolean)
      .join("\n") + fin,
  );
}
