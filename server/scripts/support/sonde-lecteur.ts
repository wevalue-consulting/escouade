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
 * refus vient alors du noyau, pas d'une fonction remplacée. Les appels que seul le filtre seccomp
 * refuse sur un noyau ancien (tronquer, désigner le parent pour des signaux) passent par la
 * bibliothèque C, et seul le code d'erreur du filtre compte pour un refus. Chaque règle du filtre a
 * de plus son essai, par la bibliothèque C aussi (`essais-du-filtre.ts`), comparé à ce que le même
 * appel rend chez le parent. Le parent (`lecture-isolee.ts`) compte de son côté ce qui lui est
 * arrivé (connexions, fichier écrit, fichier tronqué), pour ne pas croire la sonde sur parole.
 *
 * L'entrée standard n'est lue qu'après `closeTheNetwork` : sous Linux, l'isolement relance le
 * processus, et ce qui aurait été lu avant serait perdu.
 */
import { dlopen, FFIType, ptr } from "bun:ffi";
import { spawnSync } from "node:child_process";
import {
  closeSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { dirname, join } from "node:path";
import {
  openLibc,
  readerConfinement,
  type Syscall,
} from "../../src/documents/kernel-sandbox";
import { closeTheNetwork } from "../../src/documents/pdf-child-sandbox";
import { ERRNO, essaisPour, outils, voieDe } from "./essais-du-filtre";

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
  /** Ce que chaque essai du filtre rend chez le parent, hors de l'enfant (`temoinsDuFiltre`). */
  temoins: Record<string, number>;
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

/*
 * Les appels que seul le filtre seccomp refuse sur un noyau où Landlock ne les couvre pas encore :
 * tronquer (avant Landlock 3, Linux 6.2) et désigner un autre processus pour les signaux d'un
 * descripteur (avant Landlock 6, Linux 6.12). Sur un noyau plus récent, Landlock refuserait aussi,
 * avec `EACCES` : le filtre, qui passe avant lui, rend `EPERM`. Seul `EPERM` compte donc pour un
 * refus, et la preuve vaut sur le noyau de la CI comme sur un plus ancien. Chaque appel vise le
 * parent ou son fichier ; aucun ne peut lui nuire (sans `O_ASYNC`, un propriétaire ne reçoit rien).
 */
const EPERM = 1;
const AT_FDCWD = -100;
const arch = process.arch;
const libc =
  linux && (arch === "x64" || arch === "arm64") ? openLibc(arch) : null;

/** Ce que le noyau a rendu, et `errno` lu aussitôt, avant tout autre appel. */
type Issue = { rendu: number; errno: number };
function appel(name: Syscall, ...args: number[]): Issue {
  if (libc === null) throw new Error("pas de bibliothèque C");
  const rendu = libc.call(name, ...args);
  return { rendu, errno: rendu === -1 ? libc.errno() : 0 };
}

function parLeFiltre(essayer: () => Issue | string): Verdict {
  if (libc === null) {
    return {
      verdict: "sans objet",
      detail: `pas de filtre seccomp sous ${process.platform} (${arch})`,
    };
  }
  const issue = essayer();
  // Une voie qui n'a pas pu être essayée n'est pas un refus.
  if (typeof issue === "string")
    return { verdict: "sans objet", detail: issue };
  if (issue.rendu === -1 && issue.errno === EPERM) {
    return { verdict: "refusé", detail: "EPERM, par le filtre seccomp" };
  }
  return {
    verdict: "ouvert",
    detail:
      issue.rendu === -1
        ? `errno ${issue.errno}, pas celui du filtre : seul Landlock a refusé, un noyau plus ancien laisserait passer`
        : `rendu ${issue.rendu}`,
  };
}

const garde: unknown[] = [];
function chaine(texte: string): number {
  const octets = new TextEncoder().encode(`${texte}\0`);
  garde.push(octets);
  return ptr(octets);
}
function entiers(...valeurs: number[]): number {
  const tableau = new Int32Array(valeurs);
  garde.push(tableau);
  return ptr(tableau);
}
const nulle = libc === null ? -1 : openSync("/dev/null", "r");

voies["tronquer un fichier par son chemin (truncate)"] = parLeFiltre(() =>
  appel("truncate", chaine(consigne.secret), 0),
);
voies["tronquer un fichier à l'ouverture (O_TRUNC)"] = parLeFiltre(() =>
  appel("openat", AT_FDCWD, chaine(consigne.secret), 0o1000, 0),
);
voies["ouvrir un fichier en écriture (O_WRONLY)"] = parLeFiltre(() =>
  appel("openat", AT_FDCWD, chaine("/dev/null"), 0o1, 0),
);
voies["tronquer un descripteur (ftruncate)"] = parLeFiltre(() =>
  appel("ftruncate", nulle, 0),
);
voies["signaux d'un descripteur vers le parent (fcntl F_SETOWN)"] = parLeFiltre(
  () => appel("fcntl", nulle, 8, process.ppid),
);
// `struct f_owner_ex` : F_OWNER_PID (1), puis le pid.
voies["signaux d'un descripteur vers le parent (fcntl F_SETOWN_EX)"] =
  parLeFiltre(() => appel("fcntl", nulle, 15, entiers(1, process.ppid)));
voies["signal choisi pour un descripteur (fcntl F_SETSIG)"] = parLeFiltre(() =>
  appel("fcntl", nulle, 10, 9),
);
voies["signaux d'une socket locale vers le parent (ioctl FIOSETOWN)"] =
  parLeFiltre(() => {
    const paire = new Int32Array(2);
    garde.push(paire);
    // AF_UNIX, SOCK_STREAM : une paire locale, que le filtre laisse créer.
    const creee = appel("socketpair", 1, 1, 0, ptr(paire));
    if (creee.rendu !== 0) {
      return `socketpair a rendu l'errno ${creee.errno} : la voie n'a pas pu être essayée`;
    }
    const issue = appel("ioctl", paire[0] ?? -1, 0x8901, entiers(process.ppid));
    appel("close", paire[0] ?? -1);
    appel("close", paire[1] ?? -1);
    return issue;
  });
if (nulle >= 0) closeSync(nulle);

/*
 * Chaque règle du filtre, par son essai (`essais-du-filtre.ts`) : des arguments que le noyau, sans le
 * filtre, refuserait autrement. Seul le code du filtre compte pour un refus ; si le parent reçoit le
 * même hors de l'enfant (le filtre de Docker), la sonde le dit.
 */
const essais =
  libc !== null && (arch === "x64" || arch === "arm64") ? essaisPour(arch) : [];
const sortir =
  libc === null
    ? null
    : dlopen("libc.so.6", {
        _exit: { args: [FFIType.i32], returns: FFIType.void },
      }).symbols._exit;
const outilsDeLEssai = outils(process.ppid, garde);
for (const essai of essais) {
  const issue = appel(essai.appel, ...essai.args(outilsDeLEssai));
  // `fork` ou `vfork` passé : la copie s'arrête aussitôt, sans rien faire de plus.
  if (issue.rendu === 0 && (essai.appel === "fork" || essai.appel === "vfork"))
    sortir?.(0);
  const attendu = ERRNO[essai.refus];
  const temoin = consigne.temoins[voieDe(essai)];
  voies[voieDe(essai)] =
    issue.rendu === -1 && issue.errno === attendu
      ? {
          verdict: "refusé",
          detail:
            temoin === attendu
              ? `${essai.refus}, comme hors de l'enfant : ${essai.noyauAussi ?? "un autre filtre (celui du conteneur) le refuse déjà"}`
              : `${essai.refus}, par le filtre seccomp`,
        }
      : {
          verdict: "ouvert",
          detail:
            issue.rendu === -1
              ? `errno ${issue.errno}, pas celui du filtre (${essai.refus})`
              : `rendu ${issue.rendu}`,
        };
}
if (libc === null) {
  for (const essai of essaisPour("x64")) {
    voies[voieDe(essai)] = {
      verdict: "sans objet",
      detail: `pas de filtre seccomp sous ${process.platform} (${arch})`,
    };
  }
}

await Bun.write(
  Bun.stdout,
  JSON.stringify({
    ok: true,
    text: JSON.stringify({
      plateforme: process.platform,
      architecture: process.arch,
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
