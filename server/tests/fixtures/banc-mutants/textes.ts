// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#354) : un script de mutants factice, pour `banc-mutants-borne.test.ts`. Il passe par le
 * banc commun (`server/scripts/support/mutants.ts`) deux mutants du fichier BANC_CIBLE :
 * - le premier s'applique, et sa suite (`suite-boucle.ts`) se lance sans base ;
 * - le second a un texte absent du fichier, et sa suite demande une base. Sans
 *   `TEST_DATABASE_URL`, il n'est pas mesuré : le banc doit quand même s'arrêter sur son texte, avant
 *   de lancer la moindre suite.
 */
import { join, relative } from "node:path";
import { jouerLesMutants, ROOT } from "../../../scripts/support/mutants";

const cible = process.env.BANC_CIBLE;
if (!cible) {
  console.error(
    "BANC_CIBLE manque : ce script se lance par banc-mutants-borne.test.ts.",
  );
  process.exit(2);
}
const suite = join(import.meta.dir, "suite-boucle.ts");
const integration = join(import.meta.dir, "suite-integration-absente.ts");
const file = relative(ROOT, cible);

await jouerLesMutants(
  [
    {
      name: "un mutant qui s'applique",
      group: "textes",
      file,
      from: "intact",
      to: "muté",
      suites: [suite],
    },
    {
      name: "un mutant dont le texte n'est plus dans le code",
      group: "textes",
      file,
      from: "texte disparu",
      to: "muté",
      suites: [integration],
    },
  ],
  { needsDatabase: new Set([integration]) },
);
