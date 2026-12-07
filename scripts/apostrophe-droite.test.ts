// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { apostropheDroite, aRemplacer } from "./apostrophe-droite";

/**
 * Escouade (#197) : `scripts/apostrophe-droite.ts` passe le texte français de l'interface à
 * l'apostrophe droite, et seulement lui. Le dernier test lit le dépôt : une apostrophe courbe
 * ajoutée côté français, par exemple par une PR fusionnée après celle-ci, le fait échouer, et le
 * script la reprend.
 */

describe("le texte français de l'interface", () => {
  test("le côté français de t(), de plural() et d'un choix de langue ; l'anglais garde la sienne", () => {
    const avant = [
      't("L’arbre d’Escouade", "Escouade’s tree");',
      'plural(n, "l’un", "l’autre", "one’s", "others’");',
      'locale() === "en" ? "Bot’s" : "Collègue d’équipe";',
      '"fr" !== locale() ? "Bot’s" : "Collègue d’équipe";',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: du code source à réécrire, pas un gabarit.
      't(`${a} n’est pas ${t("prêt aujourd’hui", "ready today’s")}`, `${a} isn’t`);',
      "t('L’accès', 'Access’s');",
      'const hors = "L’arbre";',
      '// t("l’arbre", "tree")',
    ].join("\n");
    const { source, lignes } = apostropheDroite(avant, "a.ts", "interface");
    expect(source).toBe(
      [
        't("L\'arbre d\'Escouade", "Escouade’s tree");',
        'plural(n, "l\'un", "l\'autre", "one’s", "others’");',
        'locale() === "en" ? "Bot’s" : "Collègue d\'équipe";',
        '"fr" !== locale() ? "Bot’s" : "Collègue d\'équipe";',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: du code source réécrit, pas un gabarit.
        't(`${a} n\'est pas ${t("prêt aujourd\'hui", "ready today’s")}`, `${a} isn’t`);',
        "t('L\\'accès', 'Access’s');",
        'const hors = "L’arbre";',
        '// t("l’arbre", "tree")',
      ].join("\n"),
    );
    expect(lignes).toEqual([1, 2, 2, 3, 4, 5, 5, 6]);
  });

  test("en JSX : le texte et les attributs de la branche française", () => {
    const avant =
      "const p = locale() === \"en\" ? <p title='Bot’s'>Bot’s</p> : <p title='L’arbre'>L’arbre d’ici</p>;";
    expect(apostropheDroite(avant, "a.tsx", "interface").source).toBe(
      "const p = locale() === \"en\" ? <p title='Bot’s'>Bot’s</p> : <p title=\"L'arbre\">L'arbre d'ici</p>;",
    );
  });

  test("une source sans apostrophe courbe côté français reste la même", () => {
    const avant = 't("L\'arbre", "Escouade’s tree");';
    expect(apostropheDroite(avant, "a.ts", "interface")).toEqual({
      source: avant,
      lignes: [],
    });
  });
});

describe("les tests qui comparent ce texte", () => {
  test("une élision française, dans une chaîne, un gabarit ou une expression régulière", () => {
    const avant = [
      'expect(text).toContain("rien n’a été enregistré");',
      "findByText(/n’est pas à votre adresse/);",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: du code source à réécrire, pas un gabarit.
      "expect(x).toBe(`${PRODUCT} ne pourra plus l’utiliser, jusqu’à demain, qu’il soit là ou non`);",
      "expect(y).toBe('L’Hôtel d’Été');",
    ].join("\n");
    expect(apostropheDroite(avant, "a.test.ts", "tests").source).toBe(
      [
        'expect(text).toContain("rien n\'a été enregistré");',
        "findByText(/n'est pas à votre adresse/);",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: du code source réécrit, pas un gabarit.
        "expect(x).toBe(`${PRODUCT} ne pourra plus l'utiliser, jusqu'à demain, qu'il soit là ou non`);",
        "expect(y).toBe('L\\'Hôtel d\\'Été');",
      ].join("\n"),
    );
  });

  test("l'anglais garde ses apostrophes", () => {
    const avant =
      'expect(a).toBe("Cass’s computer, the organization’s deal: don’t, it’s, we’re, I’m, o’clock");';
    expect(apostropheDroite(avant, "a.test.ts", "tests").source).toBe(avant);
  });
});

// Lire et analyser les quelque 1 800 sources de l'application prend quelques secondes.
test("le dépôt n'a plus d'apostrophe courbe côté français (#197)", () => {
  expect(aRemplacer()).toEqual([]);
}, 60_000);
