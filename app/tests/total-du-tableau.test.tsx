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
        "| Service | 2025 | 2026 |\n|---|---|---|\n| Culture | 10 € | 20 € |\n| Sport | -5 € | 30 € |\n| Total | 5 € | 60 € |",
      ),
    ).toEqual([["60 €", "2026", 50]]);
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

test("#2220 · une ligne Total et une phrase fausses ne font qu'une note, et le total juste d'à côté n'en fait pas", () => {
  expect(
    dits(
      `${table(["| A | 100 € |", "| B | 200 € |", "| Total | 400 € |"])}\n\nTotal : 400 €.`,
    ),
  ).toEqual([["400 €", "Montant", 300]]);
});

test("#2220 · le compte écrit avec le total tranche, même si d'autres fichiers n'ont pas été lus", () => {
  expect(
    dits(
      `J'ai ouvert les vingt fichiers. Trois sont lisibles.\n\n${DEMANDES}\n\nLe total des montants lus s'élève à 6 400 € sur trois demandes.`,
    ),
  ).toEqual([["6 400 €", "Montant demandé", 5400]]);
});

test("#2220 · en puce", () => {
  expect(dits(`${DEMANDES}\n\n- **Total** : 9 000 €`)).toHaveLength(1);
});

test("#2220 · des montants ronds qui se ressemblent ne cachent pas une erreur", () => {
  // 300 = 200 + 100 : une rubrique, peut-être. La retirer ne donne pas 900.
  const lignes = ["| A | 300 € |", "| B | 200 € |", "| C | 100 € |"];
  expect(dits(table([...lignes, "| Total | 900 € |"]))).toEqual([
    ["900 €", "Montant", 600],
  ]);
  expect(totauxFaux(table([...lignes, "| Total | 300 € |"]))).toEqual([]);
});

test("#2220 · des rubriques sans gras, dont le total ne compte pas les lignes deux fois", () => {
  const deux =
    "| P | 300 € |;| a | 200 € |;| b | 100 € |;| Q | 70 € |;| c | 40 € |;| d | 30 € |";
  expect(totauxFaux(table([...deux.split(";"), "| Total | 370 € |"]))).toEqual(
    [],
  );
  // 50 = 40 + 10 : un hasard, à côté d'une vraie rubrique.
  const hasard =
    "| P | 300 € |;| a | 200 € |;| b | 100 € |;| c | 10 € |;| d | 40 € |;| e | 50 € |";
  expect(
    totauxFaux(table([...hasard.split(";"), "| Total | 400 € |"])),
  ).toEqual([]);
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
      `${DEMANDES}\n\nTotal : 9 000 €. Au total : 7 000 €.`,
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
  // Revue de la PR 2225 : des réponses justes et courantes.
  test.each([
    "Le club nautique représente 3 400 € du total.",
    "Le total est d'environ 5 000 €.",
    "Total : environ 5 000 €.",
    "Total accordé l'an dernier : 4 000 €.",
    "Total TTC : 6 480 €.",
    "Total : 64 800 € par an.",
    "Total : 9 000 € pour 2025.",
    "Le budget total de la ville est de 100 000 €.",
    "Le total hors ludothèque est de 4 600 €.",
    "Le total ne dépasse pas 9 000 €.",
    "Total après remise : 5 000 €.",
    "La somme de 9 000 € est totalement versée.",
    "Le total passerait à 9 000 € avec la suite.",
    "Total : 9 000 €, et non 5 400 €.",
  ])("la phrase « %s »", (phrase) => {
    expect(totauxFaux(`${DEMANDES}\n\n${phrase}`)).toEqual([]);
  });

  test.each(["Montant HT", "Montant mensuel"])(
    "un total tout court sous une colonne « %s »",
    (titre) => {
      const lignes = table(
        ["| A | 10 € |", "| B | 25 € |"],
        `| P | ${titre} |`,
      );
      expect(totauxFaux(`${lignes}\n\nTotal : 420 €.`)).toEqual([]);
      const mot = titre.split(" ")[1];
      expect(dits(`${lignes}\n\nTotal ${mot} : 420 €.`)).toEqual([
        ["420 €", titre, 35],
      ]);
    },
  );

  test.each([
    "Prix",
    "PU",
    "P.U.",
    "Tarif",
    "Cumul",
    "Solde",
    "Plafond",
    "Coût par habitant",
    "€/m²",
  ])("la colonne « %s » ne s'additionne pas", (titre) => {
    expect(
      totauxFaux(
        table(
          ["| A | 100 € |", "| B | 250 € |", "| Total | 900 € |"],
          `| Poste | ${titre} |`,
        ),
      ),
    ).toEqual([]);
  });

  test("à côté d'une quantité, seule une colonne de montants se juge", () => {
    const devis = (titre: string) =>
      `| Article | Quantité | ${titre} |\n|---|---|---|\n| Chaise | 10 | 40 € |\n| Table | 2 | 150 € |\n| Total | 12 | 800 € |`;
    expect(totauxFaux(devis("Coût"))).toEqual([]);
    expect(dits(devis("Montant"))).toEqual([["800 €", "Montant", 190]]);
  });

  test.each([
    [
      "des effectifs",
      "| Service | Effectif |",
      ["| A | 3 |", "| B | 4 |", "| Total | 8 |"],
    ],
    [
      "des années",
      "| Projet | Année |",
      ["| A | 2025 |", "| B | 2026 |", "| Total | 2 |"],
    ],
    [
      "des dates",
      "| Projet | Date |",
      ["| A | 12 janvier |", "| B | 15 janvier |", "| Total | 2 |"],
    ],
    [
      "des milliers dits par l'en-tête",
      "| Poste | Montant (k€) |",
      ["| A | 10 |", "| B | 20 |", "| Total | 40 |"],
    ],
    [
      "une unité du total autre que celle des lignes",
      "| Poste | Montant |",
      ["| A | 1 000 € |", "| B | 2 000 € |", "| Total | 3 k€ |"],
    ],
    [
      "une ligne plus courte que l'en-tête",
      "| Poste | Montant |",
      ["| A | 10 € |", "| B |", "| C | 5 € |", "| Total | 90 € |"],
    ],
    [
      "des rubriques en gras",
      "| Poste | Montant |",
      [
        "| **Personnel** | 350 € |",
        "| Titulaires | 200 € |",
        "| Vacataires | 100 € |",
        "| Total | 350 € |",
      ],
    ],
    [
      "des rubriques sans gras",
      "| Poste | Montant |",
      [
        "| Personnel | 300 € |",
        "| Titulaires | 200 € |",
        "| Vacataires | 100 € |",
        "| Achats | 50 € |",
        "| Total | 350 € |",
      ],
    ],
    [
      "une rubrique sous ses lignes",
      "| Poste | Montant |",
      [
        "| Titulaires | 200 € |",
        "| Vacataires | 100 € |",
        "| Personnel | 300 € |",
        "| Total | 300 € |",
      ],
    ],
    [
      "un retrait",
      "| Poste | Montant |",
      ["| A | 350 € |", "| &nbsp;a | 200 € |", "| Total | 350 € |"],
    ],
    [
      "une numérotation à niveaux",
      "| Poste | Montant |",
      ["| 1 A | 350 € |", "| 1.1 a | 200 € |", "| Total | 350 € |"],
    ],
    [
      "recettes et dépenses",
      "| Poste | Montant |",
      ["| Recettes | 900 € |", "| Dépenses | 700 € |", "| Total | 250 € |"],
    ],
    [
      "une remise",
      "| Poste | Montant |",
      [
        "| Salle | 900 € |",
        "| Son | 70 € |",
        "| Remise | 100 € |",
        "| Total | 860 € |",
      ],
    ],
    [
      "une ligne retranchée sans le dire",
      "| Poste | Montant |",
      [
        "| Salle | 900 € |",
        "| Son | 70 € |",
        "| Geste commercial | 100 € |",
        "| Total | 870 € |",
      ],
    ],
    [
      "un total TTC en dernière ligne",
      "| Poste | Montant |",
      ["| Salle | 900 € |", "| Son | 70 € |", "| Total TTC | 1 164 € |"],
    ],
  ] as const)("%s", (_cas, entete, lignes) => {
    expect(totauxFaux(table([...lignes], entete))).toEqual([]);
  });

  // Seconde revue de la PR 2225.
  test.each([
    "Le total s'élève à 38 050 € sur vingt demandes.",
    "J'ai lu 20 demandes.\n\nTotal : 38 050 €.",
    "Le dossier contient vingt fichiers.\n\nTotal : 38 050 €.",
    "J'en ai lu beaucoup, en voici trois.\n\nTotal : 38 050 €.",
    "Voici quelques demandes.\n\nTotal : 38 050 €.",
    "Les 17 autres demandes suivent.\n\nTotal : 38 050 €.",
    "TVA (20 %) : 1 080 €\n\nTotal : 6 480 €.",
    "Frais de dossier : 30 €\n\nTotal : 5 430 €.",
    "Les montants sont hors taxes.\n\nTotal : 6 480 €.",
    "Report de l'an dernier : 1 000 €.\n\nTotal : 6 400 €.",
  ])("un total qui compte autre chose que les lignes : « %s »", (suite) => {
    expect(totauxFaux(`${DEMANDES}\n\n${suite}`)).toEqual([]);
  });

  test.each([
    ["Jours", "TJM", 1700],
    ["Heures", "Coût horaire", 1700],
    ["Agents", "Loyer", 1700],
    ["Agents", "Loyer", 1701],
  ] as const)(
    "%s et %s : le total des produits (%i €) est juste, un autre non",
    (facteur, titre, total) => {
      const devis = `| P | ${facteur} | ${titre} |\n|---|---|---|\n| A | 2 | 400 € |\n| B | 3 | 300 € |\n| Total | 5 | ${total} € |`;
      expect(totauxFaux(devis)).toHaveLength(total === 1701 ? 1 : 0);
    },
  );

  test.each(["(inclus)", "refusée", "Annulé", "en option"])(
    "une ligne montrée mais pas comptée : « %s »",
    (statut) => {
      const lignes = `| P | Montant | Statut |\n|---|---|---|\n| A | 400 € | reçue |\n| B | 350 € | reçue |\n| C | 90 € | ${statut} |\n| Total | 750 € | |`;
      expect(totauxFaux(lignes)).toEqual([]);
    },
  );

  test("un second tableau, même s'il ne se juge pas, et une colonne en milliers font taire la phrase", () => {
    const autre = "| Étape | Durée |\n|---|---|\n| Lecture | 2 h |";
    expect(totauxFaux(`${DEMANDES}\n\n${autre}\n\nTotal : 90 000 €.`)).toEqual(
      [],
    );
    const milliers = table(["| A | 10 k€ |", "| B | 25 k€ |"]);
    expect(totauxFaux(`${milliers}\n\nTotal : 36 000 €.`)).toEqual([]);
  });

  test("une seule cellule illisible fait taire sa colonne", () => {
    const lignes = ["| A | 1.200 € |", "| B | 5 € |", "| C | 9 € |"];
    expect(totauxFaux(table([...lignes, "| Total | 90 € |"]))).toEqual([]);
  });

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
