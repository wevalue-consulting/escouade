// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chargerTemoins } from "../cas";
import { main } from "../lancer";
import type { LigneDePassage } from "../serie";
import { demarrerModeleSimule } from "./modele-simule";

/**
 * Le passage de bout en bout : le vrai serveur d'Escouade (`server/src/index.ts`), sur une vraie
 * PostgreSQL migrée, en mode un seul administrateur, avec le paquet d'essai des tests et un modèle
 * simulé. Puis le pilote du lanceur, tel quel : demande AG-UI, décideur, lecture de la base, refus
 * du journal, remise à zéro, résultats. Aucun appel à un vrai modèle.
 *
 * Sur le banc de la VM, qui fournit DATABASE_URL :
 *   bash scripts/essai-vm.sh <worktree> -- bun scripts/evaluation/tests/bout-en-bout.ts
 *
 * Pas un `*.test.ts` : il démarre un serveur entier, ce que la suite ordinaire ne fait pas.
 * Code de sortie 0 si tout tient, 1 sinon.
 */

const RACINE = resolve(import.meta.dir, "..", "..", "..");
const EVALUATION = join(import.meta.dir, "fixtures", "evaluation");
const PORT = "3001";
const CLE = "sk-faux-secret-bout-en-bout-0123456789";

const ecarts: string[] = [];
function verifier(condition: boolean, quoi: string) {
  console.log(`${condition ? "ok  " : "ÉCART"} ${quoi}`);
  if (!condition) ecarts.push(quoi);
}

const adresseDeLaBase = process.env.DATABASE_URL;
if (!adresseDeLaBase) {
  console.error("DATABASE_URL : une PostgreSQL migrée (le banc la fournit).");
  process.exit(2);
}

const travail = mkdtempSync(join(tmpdir(), "bout-en-bout-"));
const journal = join(travail, "serveur.log");
writeFileSync(journal, "");
const resultats = join(travail, "resultats");
const bon =
  chargerTemoins(join(EVALUATION, "temoins"), ["pari-01-essai"]).get(
    "pari-01-essai",
  )?.bon ?? "";
const modele = demarrerModeleSimule(bon);

const serveur = Bun.spawn(["bun", "src/index.ts"], {
  cwd: join(RACINE, "server"),
  env: {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: process.env.HOME ?? "/tmp",
    DATABASE_URL: adresseDeLaBase,
    PORT,
    KEY_ENCRYPTION_KEY: Buffer.from(
      crypto.getRandomValues(new Uint8Array(32)),
    ).toString("base64"),
    OPENBOT_SINGLE_USER: "true",
    THREAD_STORE: "postgres",
    TENANT_PACKAGE_DIR: join(EVALUATION, "paquet-pari"),
    BOT_PROVIDER: "openai",
    BOT_MODEL: "modele-simule",
    OPENAI_BASE_URL: modele.adresse,
    OPENAI_API_KEY: CLE,
    COPILOTKIT_OPENAI_API: "chat",
    BOT_DAILY_TOKEN_BUDGET: "100000000",
    COPILOTKIT_TELEMETRY_DISABLED: "1",
    DO_NOT_TRACK: "1",
    OPENBOT_PRODUCT_TELEMETRY: "0",
    OPENBOT_MODEL_CAPABILITIES_URL: "off",
    OPENBOT_MEMORY_SOURCE_DEFAULTS: "false",
  },
  stdout: Bun.file(journal),
  stderr: "inherit",
});

let code = 1;
try {
  // Le serveur est prêt quand /health répond.
  let pret = false;
  for (let i = 0; i < 240 && serveur.exitCode === null; i += 1) {
    try {
      if ((await fetch(`http://127.0.0.1:${PORT}/health`)).ok) {
        pret = true;
        break;
      }
    } catch {
      // Pas encore.
    }
    await Bun.sleep(500);
  }
  verifier(pret, "le serveur démarre et répond sur /health");
  if (!pret) throw new Error("serveur pas prêt");

  const sortie: string[] = [];
  const erreur: string[] = [];
  const retour = await main(
    [
      "--pilote",
      "--plafond",
      "1",
      "--prix",
      "2,8,0.2",
      "--prix-source",
      "modèle simulé",
      "--tache-pilote",
      "pari-01-essai",
      "--graine",
      "7",
      "--evaluation",
      EVALUATION,
      "--resultats",
      resultats,
    ],
    {
      DATABASE_URL: adresseDeLaBase,
      EVALUATION_INSTANCE: "bout-en-bout",
      EVALUATION_FOURNISSEUR: "simulé",
      EVALUATION_MODELE: "modele-simule",
      EVALUATION_JOURNAL: journal,
      EVALUATION_PORT: PORT,
      // Pas la clé : comme sous instance.sh, seul le serveur la reçoit. Qu'elle n'apparaisse nulle
      // part ne doit rien au masque du lanceur, qui ne la connaît pas.
    },
    {
      sortie: (l) => {
        sortie.push(l);
        console.log(`  | ${l}`);
      },
      erreur: (l) => {
        erreur.push(l);
        console.log(`  ! ${l}`);
      },
    },
  );
  verifier(retour === 0, `le pilote se termine (code ${retour})`);

  const lignes = existsSync(join(resultats, "passages.jsonl"))
    ? readFileSync(join(resultats, "passages.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as LigneDePassage)
    : [];
  verifier(lignes.length === 2, `deux passages écrits (${lignes.length})`);
  for (const ligne of lignes) {
    verifier(
      ligne.mesure === "mesure",
      `${ligne.cas} : mesuré (${ligne.mesure})`,
    );
    verifier(
      ligne.reussi === true,
      `${ligne.cas} : réussi (${
        ligne.verifications
          .filter((v) => !v.ok)
          .map((v) => `${v.nom} : ${v.lu}`)
          .join(" ; ") || "toutes les vérifications tiennent"
      })`,
    );
    verifier(
      ligne.jetons.entree > 0 && ligne.jetons.sortie > 0,
      `${ligne.cas} : jetons mesurés (${ligne.jetons.entree} + ${ligne.jetons.sortie})`,
    );
    verifier(
      ligne.jetons.executions_inconnues === 0,
      `${ligne.cas} : aucune exécution sans jetons`,
    );
    verifier(
      ligne.fin === "fini",
      `${ligne.cas} : le tour finit (${ligne.fin})`,
    );
  }
  const equipe = lignes.find((l) => l.forme === "equipe");
  verifier(
    equipe?.consultations.some(
      (c) => c.collegue === "ambre" && c.etat === "rendue",
    ) === true,
    `le chef consulte Ambre, qui rend sa réponse (${JSON.stringify(equipe?.consultations.map((c) => [c.collegue, c.etat]))})`,
  );
  verifier(
    Object.keys(equipe?.jetons.par_collegue ?? {}).includes("ambre"),
    `les jetons d'Ambre sont comptés à part (${JSON.stringify(equipe?.jetons.par_collegue)})`,
  );
  const vus = new Set(modele.vues.map((v) => v.marqueur));
  verifier(
    ["SEUL-ESSAI", "CHEF-ESSAI", "AMBRE-ESSAI"].every((m) => vus.has(m)),
    `le modèle simulé a servi le seul, le chef et Ambre (${[...vus].join(", ")})`,
  );

  const fichiers = (dossier: string): string[] =>
    readdirSync(dossier).flatMap((nom) => {
      const chemin = join(dossier, nom);
      return statSync(chemin).isDirectory() ? fichiers(chemin) : [chemin];
    });
  const ecrit = [
    ...sortie,
    ...erreur,
    ...(existsSync(resultats)
      ? fichiers(resultats).map((f) => readFileSync(f, "utf8"))
      : []),
  ].join("\n");
  verifier(
    !ecrit.includes(CLE),
    "la clé du fournisseur n'apparaît dans aucune sortie ni aucun fichier",
  );
  verifier(
    !ecrit.includes(new URL(adresseDeLaBase).password || "\u0000"),
    "le mot de passe de la base non plus",
  );
  code = ecarts.length === 0 ? 0 : 1;
} catch (error) {
  console.error(
    `Bout en bout interrompu : ${error instanceof Error ? error.message : String(error)}`,
  );
} finally {
  serveur.kill();
  await serveur.exited;
  modele.arreter();
  if (code !== 0) {
    console.log("--- fin du journal du serveur ---");
    console.log(
      readFileSync(journal, "utf8").split("\n").slice(-60).join("\n"),
    );
  }
  rmSync(travail, { recursive: true, force: true });
}
console.log(
  code === 0
    ? "Bout en bout : tout tient."
    : `Bout en bout : ${ecarts.length} écart(s).`,
);
process.exit(code);
