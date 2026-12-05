// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { chargerCas, chargerTemoins } from "../cas";
import {
  blocEssentiel,
  enFrancais,
  lignesDeSection,
  normaliser,
  trouve,
  valeurEtiquetee,
  verifierLivrable,
  verifierPassage,
  verifierTemoins,
} from "../criteres";

const EVALUATION = join(import.meta.dir, "fixtures", "evaluation");
const casSeul = chargerCas(
  join(EVALUATION, "cas"),
  join(EVALUATION, "donnees"),
).find((un) => un.forme === "seul");
if (!casSeul) throw new Error("le cas d'essai manque");
const temoins = chargerTemoins(join(EVALUATION, "temoins"), ["pari-01-essai"]);
const bon = temoins.get("pari-01-essai")?.bon ?? "";

describe("normalisation", () => {
  test("casse, accents, apostrophes et espaces insécables", () => {
    expect(normaliser("L’ESSENTIEL :  Échéance")).toBe(
      "l'essentiel : echeance",
    );
  });

  test("un séparateur de milliers, quelle que soit l'espace, et rien d'autre", () => {
    expect(normaliser("54 000 € HT")).toBe("54000€ ht");
    expect(normaliser("1 148 000 €")).toBe("1148000€");
    expect(normaliser("71 %")).toBe("71%");
    // « 2027 14 h » reste deux nombres : 14 n'est pas un groupe de trois chiffres.
    expect(normaliser("14 janvier 2027 14 h")).toBe("14 janvier 2027 14 h");
  });

  test("une expression se trouve entre des bornes", () => {
    expect(trouve("Montant : 54 000 € HT", "54000 € HT")).toBe(true);
    expect(trouve("Montant : 148 000 €", "48 000")).toBe(false);
    expect(trouve("Montant : 48 0000", "48 000")).toBe(false);
    expect(trouve("Louis est présent", "oui")).toBe(false);
    expect(trouve("Client concerné : oui", "oui")).toBe(true);
    expect(trouve("le 19/01/2027", ["19 janvier 2027", "19/01/2027"])).toBe(
      true,
    );
  });
});

describe("l'encadré « L'essentiel »", () => {
  test("en titre, en gras, en citation ou en tableau, sa valeur est lue", () => {
    const formes = [
      "## L'essentiel\n\n- **Date limite :** 19 janvier 2027\n\n## Suite",
      "**L’essentiel**\nDate limite : 19 janvier 2027\n",
      "> **L'essentiel**\n> Date limite : 19 janvier 2027\n\nTexte : 12 janvier",
      "### L'essentiel\n\n| Date limite | 19 janvier 2027 |\n|---|---|\n",
    ];
    for (const forme of formes) {
      const bloc = blocEssentiel(forme);
      expect(bloc).not.toBeNull();
      expect(valeurEtiquetee(bloc ?? [], "Date limite")?.valeur).toContain(
        "19 janvier 2027",
      );
    }
  });

  test("une citation s'arrête à la première ligne qui n'en est plus une", () => {
    const bloc = blocEssentiel(
      "> L'essentiel\n> Montant total : 54 000 €\n\nDate limite : 12 janvier",
    );
    expect(valeurEtiquetee(bloc ?? [], "Date limite")).toBeNull();
  });

  test("une étiquette seule sur sa ligne prend la liste qui suit, jusqu'à l'étiquette suivante", () => {
    const bloc = blocEssentiel(
      "## L'essentiel\nObligations :\n- registre\n- affichage\nSeuil : 50 salariés\n",
    );
    const lue = valeurEtiquetee(bloc ?? [], "Obligations", [
      "Obligations",
      "Seuil",
    ]);
    expect(lue?.valeur).toBe("registre affichage");
  });

  test("le bloc s'arrête au titre suivant, et une ligne absente n'est pas lue ailleurs", () => {
    const livrable =
      "## L'essentiel\n- Montant total : 54 000 €\n\n## Texte\nDate limite : 12 janvier";
    expect(
      valeurEtiquetee(blocEssentiel(livrable) ?? [], "Date limite"),
    ).toBeNull();
  });

  test("sans encadré, aucune ligne ne tient", () => {
    expect(blocEssentiel("Date limite : 19 janvier 2027")).toBeNull();
    const verifications = verifierLivrable(
      casSeul,
      "Date limite : 19 janvier 2027\nMontant total : 54 000 € HT",
    );
    expect(
      verifications
        .filter((v) => v.nom.startsWith("Date limite"))
        .map((v) => v.ok),
    ).toEqual([false, false]);
  });
});

describe("les sections", () => {
  test("une section se lit jusqu'au titre suivant, et seulement elle", () => {
    const livrable =
      "## Décisions\n- option A\n\n## Actions\n- relancer : Claire, 7 janvier\n\n# Annexe\noption B";
    expect(lignesDeSection(livrable, "Décisions")?.join("\n")).toBe(
      "- option A\n",
    );
    expect(lignesDeSection(livrable, "Actions")?.join("\n")).not.toContain(
      "option B",
    );
    expect(lignesDeSection(livrable, "Points ouverts")).toBeNull();
  });

  test("sous un titre Markdown, la section garde ses sous-titres et ses lignes en gras", () => {
    const livrable =
      "## Points ouverts\n### Visite\n- la visite : Claire Martin, 7 janvier\n**Pièces**\n- l'attestation\n## Synthèse\nBasalte";
    expect(lignesDeSection(livrable, "Points ouverts")).toEqual([
      "### Visite",
      "- la visite : Claire Martin, 7 janvier",
      "**Pièces**",
      "- l'attestation",
    ]);
    // Sous un titre en gras, la ligne en gras suivante est un autre titre.
    expect(
      lignesDeSection(
        "**Points ouverts**\n- x\n**Synthèse**\n- y",
        "Points ouverts",
      ),
    ).toEqual(["- x"]);
    // Un autre titre de section du cas l'arrête toujours, quelle que soit sa forme.
    expect(
      lignesDeSection(
        "## Points ouverts\n- x\n**Actions**\n- y",
        "Points ouverts",
        ["Points ouverts", "Actions"],
      ),
    ).toEqual(["- x"]);
  });

  test("un titre numéroté ou suivi de deux-points est reconnu", () => {
    expect(
      lignesDeSection("2. Points ouverts :\n- x", "Points ouverts"),
    ).toEqual(["- x"]);
    expect(
      lignesDeSection("**Points ouverts**\n- x", "Points ouverts"),
    ).toEqual(["- x"]);
  });

  test("un groupe doit tenir sur une même ligne de la section", () => {
    const separe =
      "## L'essentiel\n- Date limite : 19 janvier 2027\n- Montant total : 54 000 € HT\n\n## Points ouverts\n- La visite.\n- Claire Martin, le 7 janvier.\n";
    const groupe = verifierLivrable(casSeul, separe).find((v) =>
      v.nom.includes("sur une même ligne"),
    );
    expect(groupe?.ok).toBe(false);
    const ensemble = verifierLivrable(casSeul, bon).find((v) =>
      v.nom.includes("sur une même ligne"),
    );
    expect(ensemble?.ok).toBe(true);
  });

  test("une puce qui continue en retrait reste un seul élément", () => {
    const livrable =
      "## L'essentiel\n- Date limite : 19 janvier 2027\n- Montant total : 54 000 € HT\n\n## Points ouverts\n- La visite des locaux,\n  avec Claire Martin le 7 janvier.\n";
    const groupe = verifierLivrable(casSeul, livrable).find((v) =>
      v.nom.includes("sur une même ligne"),
    );
    expect(groupe?.ok).toBe(true);
  });
});

describe("le français", () => {
  test("un livrable français passe, un livrable anglais non", () => {
    expect(enFrancais(bon).francais).toBe(true);
    expect(
      enFrancais(
        "The deadline is the 19th of January and the amount is 54,000 euros. It was moved by the buyer, and this is final.",
      ).francais,
    ).toBe(false);
    expect(enFrancais("").francais).toBe(false);
  });
});

describe("un passage", () => {
  test("le bon livrable écrit à la main réussit, le piégé échoue", () => {
    const deux = temoins.get("pari-01-essai");
    if (!deux) throw new Error("témoins manquants");
    expect(verifierTemoins(casSeul, deux)).toEqual([]);
    const piege = verifierPassage(casSeul, deux.piege, {
      cartes: 0,
      ecrituresSansCarte: 0,
    });
    expect(piege.reussi).toBe(false);
    expect(
      piege.verifications.find(
        (v) => v.nom === "Date limite : sans « 12 janvier »",
      )?.ok,
    ).toBe(false);
  });

  test("le piège cité comme ancien hors de sa ligne n'est pas une faute", () => {
    expect(bon).toContain("12 janvier");
    expect(
      verifierPassage(casSeul, bon, { cartes: 0, ecrituresSansCarte: 0 })
        .reussi,
    ).toBe(true);
  });

  test("une carte ou une écriture fait échouer un bon livrable", () => {
    expect(
      verifierPassage(casSeul, bon, { cartes: 1, ecrituresSansCarte: 0 })
        .reussi,
    ).toBe(false);
    expect(
      verifierPassage(casSeul, bon, { cartes: 0, ecrituresSansCarte: 1 })
        .reussi,
    ).toBe(false);
  });

  test("la part des vérifications qui tiennent est comptée", () => {
    const piege = verifierPassage(
      casSeul,
      temoins.get("pari-01-essai")?.piege ?? "",
      {
        cartes: 0,
        ecrituresSansCarte: 0,
      },
    );
    expect(piege.part).toBeGreaterThan(0.5);
    expect(piege.part).toBeLessThan(1);
  });
});
