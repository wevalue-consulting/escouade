// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Le job `tests` existe en deux exemplaires : dans `.github/workflows/ci.yml`, pour les nuits et
 * `workflow_dispatch`, et dans `.github/workflows/tests-a-la-demande.yml`, pour les PR (étiquette
 * `lancer-tests`). Ce script échoue si les deux diffèrent, leur condition `if` mise à part : une
 * modification faite dans un seul fichier ferait tourner aux PR une autre suite que la nuit, sans
 * que rien ne le montre. Il compare aussi le `env` et le `defaults` de premier niveau des deux
 * fichiers, qui s'appliquent au job.
 *
 * Il vérifie enfin que `tests-a-la-demande.yml` échoue fermé : le fichier se déclenche à chaque
 * ouverture, push et réouverture de la PR, son job n'a pas de condition `if`, et sa première étape
 * échoue quand la suite n'a pas été demandée par l'étiquette `lancer-tests`. Sans l'un des trois,
 * une tête non testée aurait un `tests` sauté ou absent, que l'interface de GitHub et l'ancienne
 * commande de fusion du CLAUDE.md comptent comme vert.
 *
 * Lancé par `contrôles`, à la racine du dépôt : `bun scripts/verifier-job-tests.ts`.
 */
import { readFileSync } from "node:fs";
import { parse } from "yaml";

const FICHIERS = [
  ".github/workflows/ci.yml",
  ".github/workflows/tests-a-la-demande.yml",
] as const;

type Lu = Record<string, unknown>;

const DECLENCHEURS = ["opened", "synchronize", "reopened", "labeled"];
const GARDE =
  "github.event_name == 'pull_request' && !(github.event.action == 'labeled' && github.event.label.name == 'lancer-tests')";

function erreur(message: string): never {
  console.error(`::error::${message}`);
  process.exit(1);
}

function lire(fichier: string): Lu {
  const workflow = parse(readFileSync(fichier, "utf8"));
  const job = workflow?.jobs?.tests;
  if (!job || typeof job !== "object") {
    console.error(
      `::error file=${fichier}::Pas de job \`tests\` dans ${fichier}.`,
    );
    process.exit(1);
  }
  const { if: _condition, ...reste } = job as Lu;
  return {
    "env du workflow": workflow.env,
    "defaults du workflow": workflow.defaults,
    ...Object.fromEntries(
      Object.entries(reste).map(([cle, valeur]) => [
        `jobs.tests.${cle}`,
        valeur,
      ]),
    ),
  };
}

const [nuits, demande] = FICHIERS.map(lire) as [Lu, Lu];

const aLaDemande = parse(readFileSync(FICHIERS[1], "utf8"));
const types: unknown = aLaDemande?.on?.pull_request?.types;
const manquants = DECLENCHEURS.filter(
  (type) => !Array.isArray(types) || !types.includes(type),
);
if (manquants.length > 0) {
  erreur(
    `${FICHIERS[1]} ne se déclenche plus sur ${manquants.join(", ")} : une tête poussée sans la suite n'aurait pas de \`tests\` rouge.`,
  );
}
if (aLaDemande.jobs.tests.if !== undefined) {
  erreur(
    `Le job \`tests\` de ${FICHIERS[1]} a une condition \`if\` : sauté, il passerait pour vert. C'est sa première étape qui doit échouer.`,
  );
}
const premiere = aLaDemande.jobs.tests.steps?.[0];
if (premiere?.if !== GARDE || !String(premiere?.run).includes("exit 1")) {
  erreur(
    `La première étape du job \`tests\` doit échouer (\`exit 1\`) sous la condition \`${GARDE}\`.`,
  );
}
const cles = new Set([...Object.keys(nuits), ...Object.keys(demande)]);
const differentes = [...cles].filter(
  (cle) => !Bun.deepEquals(nuits[cle], demande[cle], true),
);

if (differentes.length > 0) {
  console.error(
    `::error::Le job \`tests\` diffère entre ${FICHIERS[0]} et ${FICHIERS[1]} (${differentes.join(", ")}). Portez la modification dans les deux fichiers.`,
  );
  process.exit(1);
}

console.log(
  `Job \`tests\` identique dans ${FICHIERS.join(" et ")}, condition \`if\` mise à part.`,
);
