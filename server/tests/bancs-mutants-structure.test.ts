// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#354, #364) : chaque banc de mutants (`server/scripts/mutants-*.ts`) passe par le banc
 * commun (`support/mutants.ts`).
 *
 * Un banc qui lance ses suites sans borne reste bloqué sans fin sur un mutant qui fait tourner une
 * boucle synchrone ou de microtâches : le `--timeout` de bun 1.4.3 ne les arrête pas. Dix bancs
 * étaient dans ce cas (PR 349), passés au banc commun par #354. Huit autres donnaient un `timeout` à
 * leur `spawnSync` : un délai dépassé y comptait comme « survit » (ou selon la sortie de la suite), et
 * les petits-enfants de la suite restaient en vie. Ils passent au banc commun par #364.
 *
 * Le banc commun arrête une suite qui dépasse sa borne avec tout son groupe, et compte le mutant comme
 * tué ; son contrôle vérifie les textes de tous les mutants avant la première suite, et c'est par lui
 * que `bancs-mutants-a-sec.test.ts` les vérifie à chaque passage de la CI. Un banc ne lance donc
 * aucune suite lui-même.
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
const PASSES_PAR_354 = [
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

/** Les huit bancs à `spawnSync` et `timeout`, passés au banc commun par #364. */
const PASSES_PAR_364 = [
  "mutants-apprentissage.ts",
  "mutants-chef-equipe.ts",
  "mutants-consultation.ts",
  "mutants-ecrans-masques.ts",
  "mutants-identite.ts",
  "mutants-lecture-web.ts",
  "mutants-menage-v1.ts",
  "mutants-sortie-reseau.ts",
];

const source = (nom: string) => readFileSync(join(SCRIPTS, nom), "utf8");
const parLeBancCommun = (texte: string) =>
  texte.includes('from "./support/mutants"');

describe("chaque banc de mutants passe par le banc commun (#354, #364)", () => {
  test("la liste des bancs se lit", () => {
    expect(BANCS.length).toBeGreaterThanOrEqual(22);
    for (const nom of [...PASSES_PAR_354, ...PASSES_PAR_364])
      expect(BANCS).toContain(nom);
  });

  for (const nom of BANCS) {
    test(`${nom} : ses suites par le lanceur commun, ses textes par le contrôle commun`, () => {
      const texte = source(nom);
      expect(parLeBancCommun(texte)).toBe(true);
      // Aucune suite lancée en dehors du lanceur commun, qui la borne.
      expect(texte).not.toContain("node:child_process");
      expect(texte).not.toContain("spawnSync(");
      expect(texte).not.toMatch(/\bspawn\(/);
      expect(texte).not.toContain("Bun.spawn");
      // Et ses textes par le contrôle commun, avant la première suite.
      expect(
        texte.includes("verifierLesTextes(") ||
          texte.includes("jouerLesMutants("),
      ).toBe(true);
    });
  }

  test("les dix bancs sans borne de la PR 349 et les huit bancs à spawnSync passent par le banc commun", () => {
    for (const nom of [...PASSES_PAR_354, ...PASSES_PAR_364])
      expect({ nom, commun: parLeBancCommun(source(nom)) }).toEqual({
        nom,
        commun: true,
      });
  });
});
