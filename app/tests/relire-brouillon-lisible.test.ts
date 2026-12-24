// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import {
  blocsDuBrouillon,
  placeDansLeCadre,
  signesCaches,
  texteVisible,
} from "@/components/channels/brouillon-lisible";

/** Ce qu'une personne lit, une ligne par bloc, les cellules séparées par « / ». */
function lu(texte: string): string[] {
  const voir = (plage: { debut: number; fin: number }) =>
    texteVisible(texte, plage, signesCaches(texte, plage));
  return blocsDuBrouillon(texte).flatMap((bloc) => {
    if (bloc.genre === "tableau")
      return bloc.lignes.map((ligne) => ligne.map(voir).join(" / "));
    const mots = bloc.brut ? texte.slice(bloc.debut, bloc.fin) : voir(bloc);
    return [`${bloc.titre ? "TITRE " : ""}${bloc.tete ?? ""}${mots}`];
  });
}

describe("#1906 : le brouillon relu sans ses signes Markdown", () => {
  test("titres, listes, mots mis en forme et repères", () => {
    expect(
      lu(
        [
          "## Décisions",
          "- **Navette** : départ à 8 h (`00:51`)",
          "  * *Extrait* : *« Nous écartons. »*",
          "> cité",
          "---",
          "1. premier",
        ].join("\n"),
      ),
    ).toEqual([
      "TITRE Décisions",
      "• Navette : départ à 8 h (00:51)",
      "  • Extrait : « Nous écartons. »",
      "cité",
      "",
      "1. premier",
    ]);
  });

  test("un tableau devient des cellules, sa ligne de tirets disparaît", () => {
    expect(
      lu(
        "| Qui | Quoi |\n|:---|---:|\n| Zoé | a \\| b |\n| **Paul** | |\nAprès",
      ),
    ).toEqual(["Qui / Quoi", "Zoé / a | b", "Paul / ", "Après"]);
    // Une barre sans ligne de tirets n'est pas un tableau.
    expect(lu("oui | non\nsuite")).toEqual(["oui | non", "suite"]);
  });

  test("ce qui n'est pas une mise en forme reste, lettre pour lettre", () => {
    for (const ligne of [
      "2*3*4 = 24",
      "Total : 5 * 3",
      "#ticket sans espace",
      "[Titre](https://exemple.test/a?b=1)",
      "![x](https://exemple.test/i.png) <img src=x onerror=alert(1)>",
      "variable_en_minuscules_",
      "un ` seul",
      "https://exemple.test/_a_/b__c__d et compte_rendu_final.md",
      "Voir __init__.py",
    ])
      expect(lu(ligne)).toEqual([ligne]);
  });

  test("un bloc de code garde ses signes", () => {
    const code = ["```", "# pas un titre", "| a | b |", "|---|---|", "```"];
    expect(lu([...code, "## Fin"].join("\n"))).toEqual([...code, "TITRE Fin"]);
  });

  test("les autres signes de mise en forme disparaissent aussi", () => {
    expect(
      lu(
        "__Gras__, _italique_ et ~~barré~~ (_« cité »_)\n> ## Titre cité\n> - puce citée\n## Titre fermé ##\n## C#",
      ),
    ).toEqual([
      "Gras, italique et barré (« cité »)",
      "TITRE Titre cité",
      "• puce citée",
      "TITRE Titre fermé",
      "TITRE C#",
    ]);
  });

  test("du code en ligne à trois accents graves n'ouvre pas de bloc, et une clôture ne ferme que la sienne", () => {
    expect(lu("```00:51``` départ\n## Suite")).toEqual([
      "00:51 départ",
      "TITRE Suite",
    ]);
    const code = ["~~~", "```", "# brut", "~~~"];
    expect(lu([...code, "## Fin"].join("\n"))).toEqual([...code, "TITRE Fin"]);
  });

  test("la place du repère ne dépend pas de l'échelle de la fenêtre qui s'ouvre", () => {
    const place = (echelle: number) =>
      placeDansLeCadre(
        {
          top: 50 + 9_001 * echelle,
          height: 20 * echelle,
          left: 30 + 401 * echelle,
          width: 85 * echelle,
        },
        {
          offsetHeight: 137,
          clientTop: 1,
          clientLeft: 1,
          scrollTop: 0,
          scrollLeft: 0,
          getBoundingClientRect: () => ({
            top: 50,
            left: 30,
            width: 294 * echelle,
            height: 137 * echelle,
          }),
        },
      );
    for (const echelle of [1, 0.98]) {
      expect(place(echelle).haut).toBeCloseTo(9_000, 5);
      expect(place(echelle).hauteur).toBeCloseTo(20, 5);
      expect(place(echelle).gauche).toBeCloseTo(400, 5);
      expect(place(echelle).largeur).toBeCloseTo(85, 5);
    }
  });

  test("chaque caractère montré garde sa position d'origine", () => {
    const texte = "- **a** `00:51` b";
    const [bloc] = blocsDuBrouillon(texte);
    if (!bloc) throw new Error("aucun bloc");
    const caches = signesCaches(texte, bloc);
    const debut = texte.indexOf("00:51");
    expect(texteVisible(texte, { debut, fin: debut + 5 }, caches)).toBe(
      "00:51",
    );
  });
});
