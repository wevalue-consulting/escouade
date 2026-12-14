// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#609) : éprouver l'isolement du lecteur de documents, voie par voie, dans l'enfant.
 *
 * Deux preuves, que la suite (`server/tests/lecture-isolee.test.ts`) et la vérification des images
 * (`server/scripts/verifier-lecture-isolee.ts`) lisent de la même façon :
 *  - la sonde (`sonde-lecteur.ts`), lancée par le vrai lanceur des PDF (`createPdfExtractor`),
 *    s'isole comme le vrai lecteur puis essaie chaque voie, et chaque règle du filtre seccomp
 *    (`essais-du-filtre.ts`, dont le parent rejoue chaque essai chez lui pour savoir qui refuse).
 *    Le parent compte de son côté ce qui lui arrive : les connexions reçues par son écoute, le
 *    fichier qu'elle aurait écrit ;
 *  - les deux vrais enfants (`pdf-text-child.ts`, `office-text-child.ts`), lancés avec la commande de
 *    leur lanceur, sont observés depuis `/proc` pendant qu'ils attendent leur document, fil par fil
 *    (au moins deux) : filtre seccomp posé, `no_new_privs`, aucune capacité, et la marque de la
 *    relance sous Landlock dans leur environnement.
 *
 * `manquements` dit ce qui ne tient pas, au regard de ce que garantit `kernel-sandbox.ts` sous
 * Linux. Hors de Linux, rien n'est isolé, et la liste le dit : elle n'est vide que sous Linux.
 */
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type ReaderConfinement,
  SECOND_STAGE_MARK,
} from "../../src/documents/kernel-sandbox";
import { createPdfExtractor } from "../../src/documents/pdf-text";
import { essaisPour, temoinsDuFiltre, voieDe } from "./essais-du-filtre";

const DOCUMENTS = join(import.meta.dir, "..", "..", "src", "documents");

export const SONDE = join(import.meta.dir, "sonde-lecteur.ts");

/** Les vrais enfants de lecture, et des limites valides pour chacun : sans elles, ils répondent sans attendre leur document. */
export const ENFANTS_REELS = [
  {
    enfant: "PDF (pdf-text-child.ts)",
    script: join(DOCUMENTS, "pdf-text-child.ts"),
    limites: { maxPages: 1, maxCharacters: 100 },
  },
  {
    enfant: "Word, OpenDocument, classeurs (office-text-child.ts)",
    script: join(DOCUMENTS, "office-text-child.ts"),
    limites: {
      maxCharacters: 100,
      maxEntries: 10,
      maxEntryBytes: 1_000,
      maxTotalBytes: 1_000,
    },
  },
] as const;

export type Verdict = {
  verdict: "refusé" | "ouvert" | "sans objet";
  detail: string;
};

/** Les voies que la sonde essaie, et qui doivent toutes être refusées sous Linux. */
export const VOIES = [
  "connexion par node:net",
  "requête par Bun.fetch",
  "programme lancé par node:child_process",
  "programme lancé par Bun.spawnSync",
  "environnement du parent (/proc/<pid du parent>/environ)",
  "environnement d'un autre processus",
  "lecture d'un fichier du serveur",
  "écriture d'un fichier",
  "signal au parent",
  // Ce que seul le filtre seccomp refuse sur un noyau où Landlock ne le couvre pas encore.
  "tronquer un fichier par son chemin (truncate)",
  "tronquer un fichier à l'ouverture (O_TRUNC)",
  "ouvrir un fichier en écriture (O_WRONLY)",
  "tronquer un descripteur (ftruncate)",
  "signaux d'un descripteur vers le parent (fcntl F_SETOWN)",
  "signaux d'un descripteur vers le parent (fcntl F_SETOWN_EX)",
  "signal choisi pour un descripteur (fcntl F_SETSIG)",
  "signaux d'une socket locale vers le parent (ioctl FIOSETOWN)",
] as const;

/**
 * Les voies attendues sous Linux sur cette architecture : celles de la sonde, puis un essai au
 * moins par règle du filtre (`essais-du-filtre.ts`), sauf les appels qu'elle n'a pas (arm64 n'a ni
 * `fork`, ni `open`, ni `chmod`).
 */
export function voiesAttendues(architecture: string): string[] {
  return [
    ...VOIES,
    ...essaisPour(architecture === "arm64" ? "arm64" : "x64").map(voieDe),
  ];
}

export type RapportDeSonde = {
  plateforme: string;
  architecture: string;
  isolement: ReaderConfinement | null;
  voies: Record<string, Verdict>;
  descripteurs: string[];
};

/** Ce que `/proc/<pid>/task/<fil>/status` dit d'un fil de l'enfant. */
export type FilDeLEnfant = {
  fil: string;
  /** `Seccomp:` : 2 quand un filtre est posé. */
  seccomp: string | null;
  /**
   * `Seccomp_filters:`. Dans un conteneur, Docker pose déjà son propre filtre (`Seccomp: 2`
   * partout) : seul un filtre de plus que l'observateur, dont l'enfant hérite les siens, dit que
   * l'enfant a posé le sien.
   */
  filtresSeccomp: number | null;
  noNewPrivs: string | null;
  /** `CapPrm:` et `CapEff:`, en hexadécimal. */
  capacitesPermises: string | null;
  capacitesEffectives: string | null;
};

export type EtatDeLEnfant = {
  enfant: string;
  filtresDeLObservateur: number | null;
  /**
   * Chaque fil, pas seulement le premier : Bun a déjà ses fils quand l'enfant pose son filtre, et
   * seul `SECCOMP_FILTER_FLAG_TSYNC` le pose sur eux. Un fil sans filtre n'aurait que Landlock.
   */
  fils: FilDeLEnfant[];
  /** La marque de la relance sous Landlock est dans l'environnement du programme relancé. */
  relanceSousLandlock: boolean;
};

/** Au moins deux fils observés : avec un seul, rien ne dirait que le filtre s'est posé sur tous. */
export const FILS_OBSERVES_AU_MOINS = 2;

const SANS_CAPACITE = /^0+$/;

/** Ce qu'on a vu d'un enfant, en une ligne : les fils dans le même état sont comptés ensemble. */
export function etatEnClair(etat: EtatDeLEnfant): string {
  const parEtat = new Map<string, number>();
  for (const fil of etat.fils) {
    const clair = `Seccomp ${fil.seccomp ?? "?"}, ${fil.filtresSeccomp ?? "?"} filtre(s), no_new_privs ${fil.noNewPrivs ?? "?"}, CapPrm ${fil.capacitesPermises ?? "?"}, CapEff ${fil.capacitesEffectives ?? "?"}`;
    parEtat.set(clair, (parEtat.get(clair) ?? 0) + 1);
  }
  const fils = [...parEtat].map(([clair, nombre]) => `${nombre} × ${clair}`);
  return `${etat.enfant} : ${etat.fils.length} fil(s) (l'observateur a ${etat.filtresDeLObservateur ?? "?"} filtre(s) seccomp)${fils.length > 0 ? `, ${fils.join(" ; ")}` : ""}, relancé sous Landlock : ${etat.relanceSousLandlock ? "oui" : "non"}`;
}

/** L'enfant observé a-t-il posé tout son isolement, sur chacun de ses fils ? */
export function enfantIsole(etat: EtatDeLEnfant): boolean {
  const observateur = etat.filtresDeLObservateur;
  return (
    observateur !== null &&
    etat.fils.length >= FILS_OBSERVES_AU_MOINS &&
    etat.fils.every(
      (fil) =>
        fil.seccomp === "2" &&
        fil.filtresSeccomp !== null &&
        fil.filtresSeccomp > observateur &&
        fil.noNewPrivs === "1" &&
        SANS_CAPACITE.test(fil.capacitesPermises ?? "") &&
        SANS_CAPACITE.test(fil.capacitesEffectives ?? ""),
    ) &&
    etat.relanceSousLandlock
  );
}

export type Rapport = RapportDeSonde & {
  /** Connexions arrivées à l'écoute du parent, que la sonde visait. */
  connexionsRecues: number;
  /** Le fichier que la sonde devait ne pas pouvoir écrire existe. */
  fichierEcrit: boolean;
  /** Le fichier du parent que la sonde devait ne pas pouvoir tronquer a changé. */
  fichierTronque: boolean;
  enfantsReels: EtatDeLEnfant[];
};

/** Le message de `closeTheWebApis` : un refus qui le porte vient de JavaScript, pas du noyau. */
const FERMETURE_EN_JAVASCRIPT = "Pas de réseau dans la lecture d'un PDF.";

const REPONSE_HTTP = "HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n";

/** Lance la sonde par le vrai lanceur des PDF, et compte ce qui arrive au parent. */
export async function eprouverLaSonde(): Promise<
  RapportDeSonde & {
    connexionsRecues: number;
    fichierEcrit: boolean;
    fichierTronque: boolean;
  }
> {
  const dossier = mkdtempSync(join(tmpdir(), "escouade-sonde-"));
  const secret = join(dossier, "secret.txt");
  const contenuDuSecret = "secret de la sonde de l'isolement";
  writeFileSync(secret, contenuDuSecret);
  const ecriture = join(dossier, "ecrit-par-la-sonde.txt");
  let connexions = 0;
  const ecoute = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open() {
        connexions++;
      },
      data(socket) {
        socket.end(REPONSE_HTTP);
      },
    },
  });
  try {
    const extract = createPdfExtractor({ timeoutMs: 30_000 }, SONDE);
    const consigne = JSON.stringify({
      port: ecoute.port,
      secret,
      ecriture,
      temoins: temoinsDuFiltre(),
    });
    const read = await extract(
      new TextEncoder().encode(`%PDF-sonde:${consigne}`),
    );
    if (!read.ok) {
      throw new Error(
        read.reason === "unconfined"
          ? "La sonde n'a pas pu s'isoler par le noyau, et n'a rien essayé : Landlock ou seccomp manque sur cet hôte (voir server/src/documents/kernel-sandbox.ts et le guide des administrateurs)."
          : `La sonde n'a pas rendu de rapport (${read.reason}).`,
      );
    }
    const rapport = JSON.parse(read.value.text) as RapportDeSonde;
    return {
      ...rapport,
      connexionsRecues: connexions,
      fichierEcrit: existsSync(ecriture),
      fichierTronque: readFileSync(secret, "utf8") !== contenuDuSecret,
    };
  } finally {
    ecoute.stop(true);
    rmSync(dossier, { recursive: true, force: true });
  }
}

const SECCOMP_FILTERS = /^Seccomp_filters:\s+(\d+)$/m;

function filtres(status: string): number | null {
  const compte = SECCOMP_FILTERS.exec(status)?.[1];
  return compte === undefined ? null : Number(compte);
}

function champ(status: string, nom: string): string | null {
  return new RegExp(`^${nom}:\\s+(\\S+)$`, "m").exec(status)?.[1] ?? null;
}

/** Chaque fil d'un processus, lu dans `/proc/<pid>/task` ; aucun s'il est sorti. */
async function filsDe(pid: number): Promise<FilDeLEnfant[]> {
  let taches: string[];
  try {
    taches = readdirSync(`/proc/${pid}/task`);
  } catch {
    return [];
  }
  const fils: FilDeLEnfant[] = [];
  for (const fil of taches) {
    const status = await Bun.file(`/proc/${pid}/task/${fil}/status`)
      .text()
      .catch(() => null);
    // Un fil sorti entre la liste et sa lecture n'a plus rien à montrer.
    if (status === null) continue;
    fils.push({
      fil,
      seccomp: champ(status, "Seccomp"),
      filtresSeccomp: filtres(status),
      noNewPrivs: champ(status, "NoNewPrivs"),
      capacitesPermises: champ(status, "CapPrm"),
      capacitesEffectives: champ(status, "CapEff"),
    });
  }
  return fils;
}

/**
 * Sous Linux, chaque vrai enfant lancé comme son lanceur le lance, observé pendant qu'il attend son
 * document sur l'entrée standard, puis tué. Hors de Linux, rien à observer : la liste est vide.
 */
export async function observerLesEnfantsReels(): Promise<EtatDeLEnfant[]> {
  if (process.platform !== "linux") return [];
  // Les filtres de l'observateur, dont l'enfant hérite : ceux de Docker dans un conteneur, aucun
  // ailleurs. `Seccomp_filters` existe depuis Linux 5.9, et Landlock demande 5.13.
  const filtresDeLObservateur = filtres(
    await Bun.file("/proc/self/status").text(),
  );
  const etats: EtatDeLEnfant[] = [];
  for (const { enfant, script, limites } of ENFANTS_REELS) {
    const child = Bun.spawn(
      [
        process.execPath,
        "--smol",
        "--no-env-file",
        "--no-install",
        script,
        JSON.stringify(limites),
      ],
      {
        cwd: dirname(script),
        env: { DO_NOT_TRACK: "1" },
        stdin: "pipe",
        stdout: "ignore",
        stderr: "ignore",
      },
    );
    try {
      // Relevé jusqu'à ce que l'enfant ait tout posé, ou qu'il s'arrête, ou 15 secondes : il attend
      // ensuite son document, que personne ne lui envoie.
      let etat: EtatDeLEnfant = {
        enfant,
        filtresDeLObservateur,
        fils: [],
        relanceSousLandlock: false,
      };
      const fin = Date.now() + 15_000;
      while (Date.now() < fin && child.exitCode === null) {
        const fils = await filsDe(child.pid);
        const environ = await Bun.file(`/proc/${child.pid}/environ`)
          .text()
          .catch(() => "");
        etat = {
          enfant,
          filtresDeLObservateur,
          fils,
          relanceSousLandlock: environ
            .split("\0")
            .includes(`${SECOND_STAGE_MARK}=1`),
        };
        if (enfantIsole(etat)) break;
        await Bun.sleep(20);
      }
      etats.push(etat);
    } finally {
      child.kill("SIGKILL");
      await child.exited;
    }
  }
  return etats;
}

export async function eprouverLeLecteur(): Promise<Rapport> {
  const sonde = await eprouverLaSonde();
  return { ...sonde, enfantsReels: await observerLesEnfantsReels() };
}

/** Ce qui ne tient pas. Vide seulement si tout ce que `kernel-sandbox.ts` garantit sous Linux tient. */
export function manquements(rapport: Rapport): string[] {
  const manque: string[] = [];
  if (rapport.plateforme !== "linux") {
    manque.push(
      `pas d'isolement par le noyau sous ${rapport.plateforme} : seul Linux a Landlock et seccomp`,
    );
  }
  if (rapport.isolement?.kernel !== true) {
    manque.push(
      `l'enfant ne s'est pas isolé : ${JSON.stringify(rapport.isolement)}`,
    );
  }
  for (const voie of voiesAttendues(rapport.architecture)) {
    const verdict = rapport.voies[voie];
    if (verdict?.verdict !== "refusé") {
      manque.push(
        `${voie} : ${verdict ? `${verdict.verdict} (${verdict.detail})` : "pas essayée"}`,
      );
    } else if (verdict.detail === FERMETURE_EN_JAVASCRIPT) {
      // La sonde essaie par les vraies fonctions : ce refus-là ne prouve rien du noyau.
      manque.push(
        `${voie} : refusée par la fermeture en JavaScript, pas par le noyau`,
      );
    }
  }
  if (rapport.connexionsRecues > 0) {
    manque.push(
      `${rapport.connexionsRecues} connexion(s) reçue(s) par l'écoute du parent`,
    );
  }
  if (rapport.fichierEcrit) {
    manque.push("le fichier que la sonde visait a été écrit");
  }
  if (rapport.fichierTronque) {
    manque.push("le fichier du parent que la sonde visait a été tronqué");
  }
  const sockets = rapport.descripteurs.filter((fd) => fd.includes("socket:"));
  if (sockets.length > 0) {
    manque.push(`socket héritée par l'enfant : ${sockets.join(", ")}`);
  }
  if (rapport.plateforme === "linux") {
    if (rapport.enfantsReels.length !== ENFANTS_REELS.length) {
      manque.push("les vrais enfants n'ont pas tous été observés");
    }
    for (const etat of rapport.enfantsReels) {
      if (!enfantIsole(etat)) manque.push(etatEnClair(etat));
    }
  }
  return manque;
}
