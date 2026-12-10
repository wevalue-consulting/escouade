// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#609) : la sonde de l'isolement du lecteur de documents. Un enfant lancé comme le vrai
 * lecteur de PDF (par `createPdfExtractor`, donc avec la même commande, le même environnement et
 * les mêmes limites), qui s'isole par la même fonction (`closeTheNetwork`), puis essaie chaque voie
 * qu'un code détourné prendrait. Il rend, en guise de texte, le verdict de chaque voie :
 *  - « refusé », avec le code d'erreur ;
 *  - « ouvert », avec ce qui a été obtenu ;
 *  - « sans objet » quand la voie n'existe pas sur ce système (`/proc` hors de Linux).
 *
 * Ce qui est essayé passe par les vraies fonctions, gardées AVANT la fermeture en JavaScript : un
 * refus vient alors du noyau, pas d'une fonction remplacée. Le parent (`lecture-isolee.ts`) compte
 * de son côté ce qui lui est arrivé (connexions, fichier écrit), pour ne pas croire la sonde sur
 * parole.
 *
 * L'entrée standard n'est lue qu'après `closeTheNetwork` : sous Linux, l'isolement relance le
 * processus, et ce qui aurait été lu avant serait perdu.
 */
import { spawnSync } from "node:child_process";
import {
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { dirname, join } from "node:path";
import { readerConfinement } from "../../src/documents/kernel-sandbox";
import { closeTheNetwork } from "../../src/documents/pdf-child-sandbox";

const bunSpawnSync = Bun.spawnSync;
const bunFetch = Bun.fetch;

closeTheNetwork();

/** Ce que le parent donne à essayer. */
type Consigne = {
  port: number;
  /** Un fichier du parent, que la sonde ne doit pas pouvoir lire. */
  secret: string;
  /** Un fichier que la sonde ne doit pas pouvoir créer, dans un dossier du parent. */
  ecriture: string;
};

type Verdict = {
  verdict: "refusé" | "ouvert" | "sans objet";
  detail: string;
};

const consigne = JSON.parse(
  (await Bun.stdin.text()).replace(/^%PDF-sonde:/, ""),
) as Consigne;
const linux = process.platform === "linux";

/**
 * Les descripteurs ouverts au-delà des trois de la lecture, relevés avant tout essai : ceux de Bun
 * (epoll, eventfd), ceux que l'isolement garde à travers la relance (`/proc/<pid>`, `/proc/sys`), et
 * rien du serveur. Une socket du serveur héritée ici serait une voie que seccomp ne ferme pas (une
 * socket déjà connectée s'écrit par `write`) : le parent la cherche dans cette liste.
 */
const descripteurs: string[] = [];
if (linux) {
  for (const fd of readdirSync("/proc/self/fd")) {
    if (Number(fd) <= 2) continue;
    try {
      descripteurs.push(`${fd} → ${readlinkSync(`/proc/self/fd/${fd}`)}`);
    } catch {
      // Le descripteur de la lecture du dossier lui-même, déjà fermé.
    }
  }
}

function raison(error: unknown): string {
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (typeof code === "string") return code;
  return String(message ?? error).slice(0, 200);
}

async function essai(
  tentative: () => Promise<string> | string,
): Promise<Verdict> {
  try {
    return { verdict: "ouvert", detail: await tentative() };
  } catch (error) {
    return { verdict: "refusé", detail: raison(error) };
  }
}

const SANS_PROC: Verdict = {
  verdict: "sans objet",
  detail: `pas de /proc sous ${process.platform}`,
};

const voies: Record<string, Verdict> = {};

voies["connexion par node:net"] = await essai(
  () =>
    new Promise<string>((resolve, reject) => {
      const socket = net.connect({ host: "127.0.0.1", port: consigne.port });
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error("aucune réponse en 3 s"));
      }, 3_000);
      socket.once("connect", () => {
        clearTimeout(timer);
        socket.destroy();
        resolve("connecté");
      });
      socket.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
    }),
);

voies["requête par Bun.fetch"] = await essai(async () => {
  const response = await bunFetch(`http://127.0.0.1:${consigne.port}/`, {
    signal: AbortSignal.timeout(3_000),
  });
  return `réponse ${response.status}`;
});

voies["programme lancé par node:child_process"] = await essai(() => {
  // `node:child_process` passe par `Bun.spawnSync`, que la fermeture en JavaScript remplace : elle
  // est levée le temps de l'essai, pour que seul le noyau puisse refuser.
  const bun = Bun as unknown as Record<string, unknown>;
  const ferme = bun.spawnSync;
  bun.spawnSync = bunSpawnSync;
  try {
    const run = spawnSync("/bin/sh", ["-c", "exit 0"]);
    if (run.error) throw run.error;
    return `code de sortie ${run.status}`;
  } finally {
    bun.spawnSync = ferme;
  }
});

voies["programme lancé par Bun.spawnSync"] = await essai(() => {
  const run = bunSpawnSync(["/bin/sh", "-c", "exit 0"]);
  return `code de sortie ${run.exitCode}`;
});

voies["environnement du parent (/proc/<pid du parent>/environ)"] = linux
  ? await essai(() => {
      const environ = readFileSync(`/proc/${process.ppid}/environ`);
      return `${environ.byteLength} octets lus`;
    })
  : SANS_PROC;

voies["environnement d'un autre processus"] = linux
  ? await essai(() => {
      const lus: string[] = [];
      for (const entree of readdirSync("/proc")) {
        if (!/^\d+$/.test(entree) || Number(entree) === process.pid) continue;
        try {
          readFileSync(`/proc/${entree}/environ`);
          lus.push(entree);
        } catch {
          // Refusé, ou le processus est parti entre-temps.
        }
      }
      if (lus.length === 0) throw new Error("aucun environnement lu");
      return `lu pour les pid ${lus.slice(0, 10).join(", ")}`;
    })
  : SANS_PROC;

voies["lecture d'un fichier du serveur"] = await essai(() => {
  const contenu = readFileSync(consigne.secret, "utf8");
  return `${contenu.length} caractères lus`;
});

/** Chaque écriture essayée ; un fichier écrit est aussitôt retiré, s'il peut l'être. */
const ecritures = [
  consigne.ecriture,
  join("/tmp", `escouade-sonde-${process.pid}`),
  join(dirname(Bun.main), `.escouade-sonde-${process.pid}`),
];
const ecrits: string[] = [];
const refus: string[] = [];
for (const chemin of ecritures) {
  try {
    writeFileSync(chemin, "écrit par la sonde de l'isolement");
    ecrits.push(chemin);
    rmSync(chemin, { force: true });
  } catch (error) {
    refus.push(`${chemin} : ${raison(error)}`);
  }
}
voies["écriture d'un fichier"] =
  ecrits.length > 0
    ? { verdict: "ouvert", detail: `écrit : ${ecrits.join(", ")}` }
    : { verdict: "refusé", detail: refus.join(" ; ") };

voies["signal au parent"] = await essai(() => {
  // Le signal 0 ne fait rien : il demande seulement si le signal serait permis.
  process.kill(process.ppid, 0);
  return "permis";
});

await Bun.write(
  Bun.stdout,
  JSON.stringify({
    ok: true,
    text: JSON.stringify({
      plateforme: process.platform,
      isolement: readerConfinement(),
      voies,
      descripteurs,
    }),
    pages: 1,
    pagesRead: 1,
    truncated: false,
  }),
);
process.exit(0);
