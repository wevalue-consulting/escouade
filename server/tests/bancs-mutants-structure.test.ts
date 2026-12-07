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
 * Lu dans le source : ce test ne lance aucun banc, sauf `mutants-lasuite.ts` sur un mutant qu'il ne
 * mesure pas sans base, donc sans lancer aucune suite (#517).
 */
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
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

  /*
   * Escouade (#517) : un banc qui lance ses suites lui-même (`lancerSuite`) les juge par le juge
   * commun (`jugerLeLancement`), qui dit INVALIDE un mutant dont un fichier ne se charge plus, et
   * compte ses verdicts par `bilanDesMutants`. Juger sur le seul code de sortie comptait ce mutant
   * tué ; chercher un mot dans la sortie le comptait invalide à tort, ou le manquait.
   */
  const QUI_JUGENT = BANCS.filter((nom) =>
    source(nom).includes("lancerSuite("),
  );

  test("les douze bancs qui jugent eux-mêmes se lisent (#517)", () => {
    expect(QUI_JUGENT.length).toBeGreaterThanOrEqual(12);
    expect(QUI_JUGENT).toContain("mutants-lecture-web.ts");
    expect(QUI_JUGENT).toContain("mutants-lasuite.ts");
  });

  for (const nom of QUI_JUGENT) {
    test(`${nom} : ses verdicts par le juge commun (#517)`, () => {
      const texte = source(nom);
      // Des booléens nommés : un échec dit lequel, sans recopier tout le banc.
      expect({
        nom,
        juge: texte.includes("jugerLeLancement("),
        bilan: texte.includes("bilanDesMutants("),
        // Ni le seul code de sortie, ni un mot cherché dans la sortie.
        codeDeSortieSeul: /return run\.ok\b|passed: run\.ok\b/.test(texte),
        motDansLaSortie: /\.test\(run\.sortie\)/.test(texte),
      }).toEqual({
        nom,
        juge: true,
        bilan: true,
        codeDeSortieSeul: false,
        motDansLaSortie: false,
      });
    });
  }

  /**
   * Escouade (#517, point 5) : `mutants-lasuite.ts` ignorait les numéros donnés en arguments et
   * lançait tous ses mutants. Lancé ici avec le seul numéro 13, sans base : ce mutant n'a qu'une
   * suite d'intégration, il est donc annoncé non mesuré, et aucune suite ne se lance. Un banc qui
   * prendrait d'autres mutants que le 13 lancerait leurs suites : la borne l'arrête, et le test
   * rougit.
   */
  test("mutants-lasuite.ts ne joue que les numéros demandés (#517)", () => {
    const environnement: Record<string, string | undefined> = {
      ...process.env,
    };
    delete environnement.TEST_DATABASE_URL;
    delete environnement.BANC_A_SEC;
    const banc = spawnSync(
      process.execPath,
      [join(SCRIPTS, "mutants-lasuite.ts"), "13"],
      {
        cwd: join(SCRIPTS, ".."),
        encoding: "utf8",
        env: environnement,
        timeout: 20_000,
      },
    );
    const lignes = banc.stdout.split("\n").filter((ligne) => ligne !== "");
    expect({
      status: banc.status,
      // Une ligne par mutant joué ou annoncé, puis le compte.
      mutants: lignes.slice(0, -1).map((ligne) => ligne.slice(0, 14)),
      bilan: lignes.at(-1),
    }).toEqual({
      status: 1,
      mutants: ["NON MESURÉ 13."],
      bilan: "0/0 mutants tués, 1 non mesurés.",
    });
  }, 30_000);

  test("les dix bancs sans borne de la PR 349 et les huit bancs à spawnSync passent par le banc commun", () => {
    for (const nom of [...PASSES_PAR_354, ...PASSES_PAR_364])
      expect({ nom, commun: parLeBancCommun(source(nom)) }).toEqual({
        nom,
        commun: true,
      });
  });
});
