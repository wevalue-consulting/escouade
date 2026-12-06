// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#354) : chaque banc de mutants (`server/scripts/mutants-*.ts`) a une borne.
 *
 * Un banc qui lance ses suites sans borne reste bloqué sans fin sur un mutant qui fait tourner une
 * boucle synchrone ou de microtâches : le `--timeout` de bun 1.4.3 ne les arrête pas. Dix bancs
 * étaient dans ce cas (PR 349). Deux façons d'avoir une borne :
 * - passer par le banc commun (`support/mutants.ts`) : son lanceur arrête la suite et son groupe, et
 *   compte le mutant comme tué ; son contrôle vérifie les textes de tous les mutants avant la première
 *   suite. Le banc ne lance alors aucune suite lui-même ;
 * - ou donner un `timeout` à chacun de ses `spawnSync`, comme le font encore huit bancs plus anciens.
 *
 * Lu dans le source : ce test ne lance aucun banc.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SCRIPTS = join(import.meta.dir, "..", "scripts");

const BANCS = readdirSync(SCRIPTS)
  .filter((nom) => /^mutants-.+\.ts$/.test(nom))
  .sort();

/** Les dix bancs sans borne relevés par la PR 349, passés au banc commun par #354. */
const PASSES_AU_BANC_COMMUN = [
  "mutants-adresses-privees.ts",
  "mutants-dictee-navigateur.ts",
  "mutants-grist.ts",
  "mutants-invitation.ts",
  "mutants-jetons.ts",
  "mutants-lasuite.ts",
  "mutants-plancher.ts",
  "mutants-retrait-intelligence.ts",
  "mutants-searxng.ts",
  "mutants-shell-vivant.ts",
];

const source = (nom: string) => readFileSync(join(SCRIPTS, nom), "utf8");
const parLeBancCommun = (texte: string) =>
  texte.includes('from "./support/mutants"');

/** Le texte de chaque appel `spawnSync(…)`, parenthèses équilibrées. */
function appelsSpawnSync(texte: string): string[] {
  const appels: string[] = [];
  let depuis = texte.indexOf("spawnSync(");
  while (depuis !== -1) {
    let profondeur = 0;
    let fin = depuis + "spawnSync".length;
    for (; fin < texte.length; fin++) {
      if (texte[fin] === "(") profondeur++;
      else if (texte[fin] === ")" && --profondeur === 0) break;
    }
    appels.push(texte.slice(depuis, fin + 1));
    depuis = texte.indexOf("spawnSync(", fin);
  }
  return appels;
}

describe("chaque banc de mutants a une borne (#354)", () => {
  test("la liste des bancs se lit", () => {
    expect(BANCS.length).toBeGreaterThanOrEqual(20);
    for (const nom of PASSES_AU_BANC_COMMUN) expect(BANCS).toContain(nom);
  });

  for (const nom of BANCS) {
    test(`${nom} : par le banc commun, ou un timeout à chaque spawnSync`, () => {
      const texte = source(nom);
      if (parLeBancCommun(texte)) {
        // Ses suites passent toutes par le lanceur commun.
        expect(texte).not.toContain("spawnSync(");
        expect(texte).not.toMatch(/\bspawn\(/);
        // Et ses textes par le contrôle commun, avant la première suite.
        expect(
          texte.includes("verifierLesTextes(") ||
            texte.includes("jouerLesMutants("),
        ).toBe(true);
      } else {
        const appels = appelsSpawnSync(texte);
        expect(appels.length).toBeGreaterThan(0);
        for (const appel of appels) expect(appel).toMatch(/\btimeout\s*:/);
      }
    });
  }

  test("les dix bancs sans borne de la PR 349 passent par le banc commun", () => {
    for (const nom of PASSES_AU_BANC_COMMUN)
      expect({ nom, commun: parLeBancCommun(source(nom)) }).toEqual({
        nom,
        commun: true,
      });
  });
});
