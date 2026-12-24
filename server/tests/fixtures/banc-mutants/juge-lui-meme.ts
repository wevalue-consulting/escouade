// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#517) : un banc factice qui juge lui-même ses mutants, comme `mutants-grist.ts` et les
 * onze autres : il lance sa suite par `lancerSuite`, et la juge par le juge commun
 * (`jugerLeLancement`). Pour `banc-mutants-illisible.test.ts`.
 *
 * Il mute le module BANC_CIBLE que le test écrit (voir `illisible.ts`), et `suite-import.ts` le charge :
 * 1. le module importé n'existe plus : la suite sort en erreur sans qu'aucun test ne se lance. Ces
 *    bancs le comptaient tué, sur le seul code de sortie ; il doit être INVALIDE ;
 * 2. la valeur lue change : un test nommé échoue, il est tué ;
 * 3. le module lève en se chargeant : la suite échoue, mais aucun test nommé. Il survit, comme dans le
 *    banc commun (#542).
 *
 * Le test lance ce script au lieu d'importer le banc : à l'import, le banc pose ses écouteurs de
 * signaux sur le processus qui l'importe, ici ce serait le lanceur de tests.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  avecLeFichierMute,
  bilanDesMutants,
  type Jugement,
  jugerLeLancement,
  lancerSuite,
  ligneDuJugement,
  sansEchec,
  type Verdict,
  verifierLesTextes,
} from "../../../scripts/support/mutants";

const cible = process.env.BANC_CIBLE;
if (!cible) {
  console.error(
    "BANC_CIBLE manque : ce script se lance par banc-mutants-illisible.test.ts.",
  );
  process.exit(2);
}
const suite = join(import.meta.dir, "suite-import.ts");

const MUTANTS = [
  {
    name: "le module importé n'existe plus",
    from: '"./voisin.ts"',
    to: '"./voisin-absent.ts"',
  },
  {
    name: "la valeur lue change",
    from: "export const valeur = un;",
    to: "export const valeur = un + 1;",
  },
  {
    name: "le module lève en se chargeant",
    from: "export const valeur = un;",
    to: 'export const valeur = un;\nthrow new Error("au chargement");',
  },
];

async function juger(): Promise<Jugement> {
  return jugerLeLancement(await lancerSuite(["test", suite]));
}

verifierLesTextes(
  MUTANTS.map((mutant) => ({
    nom: mutant.name,
    chemin: cible,
    edits: [[mutant.from, mutant.to]],
  })),
);

if (!sansEchec(await juger())) {
  console.error(`${suite} échoue sans mutant : rien à mesurer.`);
  process.exit(1);
}

const verdicts: Verdict[] = [];
for (const mutant of MUTANTS) {
  const original = readFileSync(cible, "utf8");
  const jugement = await avecLeFichierMute(
    cible,
    original,
    original.replace(mutant.from, () => mutant.to),
    juger,
  );
  verdicts.push(jugement.verdict);
  console.log(ligneDuJugement(jugement, mutant.name));
}
process.exit(bilanDesMutants(verdicts));
