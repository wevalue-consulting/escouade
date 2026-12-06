// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#354) : un script de mutants factice, pour `banc-mutants-borne.test.ts`. Il passe par le
 * banc commun (`server/scripts/support/mutants.ts`) et lance `suite-boucle.ts` sur le fichier
 * BANC_CIBLE. Le test pose `BANC_BORNE_MS` pour ne pas attendre dix minutes. Selon BANC_CAS :
 * - `mutants` : deux mutants, dont la suite ne rend plus la main (boucle synchrone, boucle de
 *   microtâches). Chacun doit être compté tué, « (délai) ».
 * - `sans-mutant` : la suite boucle déjà sans mutant. Le banc doit échouer avant le premier mutant.
 * - `lanceur` : `lancerSuite` seul, comme l'appellent les bancs qui lancent leurs suites eux-mêmes
 *   (`mutants-lasuite.ts` et les autres) ; il écrit ce qu'il rend, en JSON, sur la sortie standard.
 *
 * Le test lance ce script au lieu d'importer le banc : à l'import, le banc pose ses écouteurs de
 * signaux sur le processus qui l'importe, ici ce serait le lanceur de tests.
 */
import { join, relative } from "node:path";
import {
  jouerLesMutants,
  lancerSuite,
  ROOT,
} from "../../../scripts/support/mutants";

const cible = process.env.BANC_CIBLE;
if (!cible) {
  console.error(
    "BANC_CIBLE manque : ce script se lance par banc-mutants-borne.test.ts.",
  );
  process.exit(2);
}
const suite = join(import.meta.dir, "suite-boucle.ts");
// Le banc joint ce chemin à la racine du dépôt : un chemin absolu n'y serait pas pris tel quel.
const file = relative(ROOT, cible);

switch (process.env.BANC_CAS) {
  case "mutants":
    await jouerLesMutants(
      [
        {
          name: "la suite tourne dans une boucle synchrone",
          group: "borne",
          file,
          from: "intact",
          to: "boucle synchrone",
          suites: [suite],
        },
        {
          name: "la suite tourne dans une boucle de microtâches",
          group: "borne",
          file,
          from: "intact",
          to: "boucle de microtâches",
          suites: [suite],
        },
      ],
      { needsDatabase: new Set() },
    );
    break;
  case "sans-mutant":
    await jouerLesMutants(
      [
        {
          name: "la suite boucle déjà sans mutant",
          group: "borne",
          file,
          from: "boucle synchrone",
          to: "intact",
          suites: [suite],
        },
      ],
      { needsDatabase: new Set() },
    );
    break;
  case "lanceur": {
    const run = await lancerSuite(["test", suite]);
    console.log(
      JSON.stringify({ ok: run.ok, borneAtteinte: run.borneAtteinte }),
    );
    process.exit(0);
    break;
  }
  default:
    console.error("BANC_CAS : mutants, sans-mutant ou lanceur.");
    process.exit(2);
}
