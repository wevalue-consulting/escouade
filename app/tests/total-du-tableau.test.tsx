// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { NoteTotal } from "@/components/channels/note-total";
import { locale, setLocale } from "@/lib/i18n";
import { totauxFaux } from "@/lib/total-du-tableau";

beforeAll(() => {
  if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
});
afterEach(cleanup);
afterAll(async () => {
  if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
});

const DEMANDES = `| Demandeur | Montant demandé | Date limite |
|---|---|---|
| Tilleuls | 1 200 € | 12/01/2027 |
| Club nautique | 3 400 € | 15/01/2027 |
| Ludothèque | 800 € | 18/01/2027 |`;
const table = (lignes: string[], entete = "| Poste | Montant |") =>
  [entete, "|---|---:|", ...lignes].join("\n");
const dits = (texte: string) =>
  totauxFaux(texte).map(({ ecrit, colonne, somme }) => [ecrit, colonne, somme]);

describe("#2220 · un total faux est vu", () => {
  test("dans une phrase, sous un tableau juste", () => {
    expect(
      dits(
        `J'ai lu trois fichiers.\n\n${DEMANDES}\n\nLe total des montants lus s'élève à **6 400 €** sur trois demandes. Voulez-vous la suite ?`,
      ),
    ).toEqual([["6 400 €", "Montant demandé", 5400]]);
  });

  test("dans la dernière ligne, en gras, avec des espaces insécables et des centimes", () => {
    expect(
      dits(
        table([
          "| Navette | 1\u202f200,50\u00a0€ |",
          "| Salle | 300,25 € [2] |",
          "| **Total** | **1 600,75 €** |",
        ]),
      ),
    ).toEqual([["1 600,75 €", "Montant", 1500.75]]);
  });

  test("colonne par colonne, sans toucher à celle qui est juste", () => {
    expect(
      dits(
        "| Service | 2025 | 2026 |\n|---|---|---|\n| Culture | 10 | 20 |\n| Sport | -5 | 30 |\n| Total | 5 | 60 |",
      ),
    ).toEqual([["60", "2026", 50]]);
  });

  test("une colonne d'euros dont l'unité n'est que dans l'en-tête", () => {
    expect(
      dits(
        `${table(["| A | 100 |", "| B | 200 |"], "| Poste | Montant (€) |")}\n\nTotal : 350 euros.`,
      ),
    ).toEqual([["350 euros", "Montant (€)", 300]]);
  });

  test("une case sans montant compte pour rien", () => {
    expect(
      dits(
        `${table(["| A | 100 € |", "| B | à confirmer |", "| C | 50 € |"])}\n\nAu total : 250 €.`,
      ),
    ).toEqual([["250 €", "Montant", 150]]);
  });
});

describe("#2220 · au moindre doute, rien", () => {
  const muets: [string, string][] = [
    [
      "un total juste",
      `${DEMANDES}\n| **Total** | 5 400 € | |\n\nTotal : 5 400 €.`,
    ],
    ["aucun total", DEMANDES],
    [
      "un sous-total",
      table([
        "| A | 10 € |",
        "| Sous-total | 10 € |",
        "| B | 5 € |",
        "| Total | 15 € |",
      ]),
    ],
    [
      "une ligne « dont »",
      table([
        "| Personnel | 100 € |",
        "| dont titulaires | 60 € |",
        "| Total | 100 € |",
      ]),
    ],
    [
      "des lignes coupées",
      table(["| A | 10 € |", "| B | 5 € |", "| … | … |", "| Total | 90 € |"]),
    ],
    [
      "des pourcentages",
      table(
        ["| A | 40 % |", "| B | 70 % |", "| Total | 100 % |"],
        "| Poste | Part |",
      ),
    ],
    [
      "une colonne qui ne s'additionne pas",
      table(
        ["| A | 100 € |", "| B | 200 € |", "| Total | 150 € |"],
        "| Poste | Prix unitaire |",
      ),
    ],
    [
      "une colonne de médianes",
      table(
        ["| A | 40 s |", "| B | 60 s |", "| Total | 96 s |"],
        "| Étape | Durée médiane |",
      ),
    ],
    [
      "des unités mêlées",
      table(["| A | 10 € |", "| B | 5 k€ |", "| Total | 90 € |"]),
    ],
    [
      "un nombre à deux lectures",
      table(["| A | 1.200 € |", "| B | 5 € |", "| Total | 90 € |"]),
    ],
    [
      "une virgule de milliers",
      table(["| A | 1,200 € |", "| B | 5 € |", "| Total | 90 € |"]),
    ],
    [
      "une cellule qui dit deux nombres",
      table(["| A | 10 à 20 € |", "| B | 5 € |", "| Total | 90 € |"]),
    ],
    [
      "des milliers arrondis",
      table(["| A | 10,4 k€ |", "| B | 5,4 k€ |", "| Total | 15,9 k€ |"]),
    ],
    [
      "un total arrondi à l'euro",
      table(["| A | 10,40 € |", "| B | 5,30 € |", "| Total | 16 € |"]),
    ],
    [
      "une moyenne sous le total",
      table([
        "| A | 10 € |",
        "| B | 5 € |",
        "| Total | 90 € |",
        "| Moyenne | 7,50 € |",
      ]),
    ],
    [
      "une seule ligne chiffrée",
      `${table(["| A | 10 € |", "| B | – |"])}\n\nTotal : 90 €.`,
    ],
    [
      "un autre total que celui des lignes",
      `${DEMANDES}\n\nLe budget total de la ville est de 100 000 €. Le total hors ludothèque est de 4 600 €.`,
    ],
    [
      "deux totaux différents dans le texte",
      `${DEMANDES}\n\nTotal demandé : 9 000 €. Total accordé : 7 000 €.`,
    ],
    [
      "un extrait du tableau",
      `Voici les trois premières lignes.\n\n${DEMANDES}\n\nTotal : 90 000 €.`,
    ],
    [
      "deux tableaux et un total en phrase",
      `${DEMANDES}\n\n${DEMANDES}\n\nTotal : 90 000 €.`,
    ],
    [
      "deux colonnes d'euros et un total en phrase",
      "| A | Demandé | Accordé |\n|---|---|---|\n| x | 10 € | 5 € |\n| y | 20 € | 5 € |\n\nTotal : 90 €.",
    ],
    [
      "une phrase qui dit deux montants",
      `${DEMANDES}\n\nTotal : 9 000 €, et non 5 400 €.`,
    ],
    [
      "un tableau montré en code",
      `\`\`\`\n${DEMANDES}\n| Total | 9 000 € | |\n\`\`\``,
    ],
    [
      "le mot « totalement »",
      `${DEMANDES}\n\nLa somme de 9 000 € est totalement versée.`,
    ],
  ];
  test.each(muets)("%s", (_cas, texte) => {
    expect(totauxFaux(texte)).toEqual([]);
  });
});

test("#2220 · la note nomme le total écrit, la colonne et la somme, et ne se sélectionne pas", () => {
  const avant = locale();
  setLocale("fr");
  const vue = render(<NoteTotal text={`${DEMANDES}\n\nTotal : 6 400 €.`} />);
  expect(vue.container.textContent?.replace(/[\u00a0\u202f]/g, " ")).toBe(
    "Total à vérifier : la réponse écrit 6 400 €, mais les lignes de la colonne « Montant demandé » font 5 400 €.",
  );
  expect(vue.container.firstElementChild?.className).toContain("select-none");
  vue.rerender(<NoteTotal text={`${DEMANDES}\n\nTotal : 5 400 €.`} />);
  expect(vue.container.textContent).toBe("");
  setLocale(avant);
});
