// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#265) : un script de mutants factice, pour `banc-mutants-signaux.test.ts`. Il joue par le
 * banc commun (`server/scripts/support/mutants.ts`) un seul mutant : `intact` devient `muté` dans le
 * fichier BANC_CIBLE, que tient la suite lente d'à côté.
 *
 * Le test lance ce script au lieu d'importer le banc : à l'import, le banc pose ses écouteurs de
 * SIGINT, SIGTERM et SIGHUP sur le processus qui l'importe, ici ce serait le lanceur de tests.
 */
import { join, relative } from "node:path";
import { jouerLesMutants, ROOT } from "../../../scripts/support/mutants";

const cible = process.env.BANC_CIBLE;
if (!cible) {
  console.error(
    "BANC_CIBLE manque : ce script se lance par banc-mutants-signaux.test.ts.",
  );
  process.exit(2);
}

await jouerLesMutants(
  [
    {
      name: "mutant factice",
      group: "banc",
      // Le banc joint ce chemin à la racine du dépôt : un chemin absolu n'y serait pas pris tel quel.
      file: relative(ROOT, cible),
      from: "intact",
      to: "muté",
      suites: [join(import.meta.dir, "suite-lente.ts")],
    },
  ],
  { needsDatabase: new Set() },
);
