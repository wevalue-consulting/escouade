// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Le job `tests` existe en deux exemplaires : dans `.github/workflows/ci.yml`, pour les nuits et
 * `workflow_dispatch`, et dans `.github/workflows/tests-a-la-demande.yml`, pour les PR (étiquette
 * `lancer-tests`). Ce script échoue si les deux diffèrent, leur condition `if` mise à part : une
 * modification faite dans un seul fichier ferait tourner aux PR une autre suite que la nuit, sans
 * que rien ne le montre.
 *
 * Lancé par `contrôles`, à la racine du dépôt : `bun scripts/verifier-job-tests.ts`.
 */
import { readFileSync } from "node:fs";
import { parse } from "yaml";

const FICHIERS = [
  ".github/workflows/ci.yml",
  ".github/workflows/tests-a-la-demande.yml",
] as const;

function jobTests(fichier: string): Record<string, unknown> {
  const job = parse(readFileSync(fichier, "utf8"))?.jobs?.tests;
  if (!job || typeof job !== "object") {
    console.error(
      `::error file=${fichier}::Pas de job \`tests\` dans ${fichier}.`,
    );
    process.exit(1);
  }
  const { if: _condition, ...reste } = job as Record<string, unknown>;
  return reste;
}

const [nuits, demande] = FICHIERS.map(jobTests) as [
  Record<string, unknown>,
  Record<string, unknown>,
];

if (!Bun.deepEquals(nuits, demande, true)) {
  const cles = new Set([...Object.keys(nuits), ...Object.keys(demande)]);
  const differentes = [...cles].filter(
    (cle) => !Bun.deepEquals(nuits[cle], demande[cle], true),
  );
  console.error(
    `::error::Le job \`tests\` diffère entre ${FICHIERS[0]} et ${FICHIERS[1]} (clés : ${differentes.join(", ")}). Portez la modification dans les deux fichiers.`,
  );
  process.exit(1);
}

console.log(
  `Job \`tests\` identique dans ${FICHIERS.join(" et ")}, condition \`if\` mise à part.`,
);
