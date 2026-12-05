// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CasRefuse,
  chargerCas,
  lireCas,
  messageDuCas,
  nomsDesSpecialistes,
  SPECIALISTES_PAR_DEFAUT,
  verifierPaires,
} from "../cas";

const EVALUATION = join(import.meta.dir, "fixtures", "evaluation");
const DONNEES = join(EVALUATION, "donnees");
const SOURCE = readFileSync(
  join(EVALUATION, "cas", "pari-01-essai-seul.yaml"),
  "utf8",
);

function lire(source: string, fichier = "pari-01-essai-seul.yaml") {
  return lireCas(source, fichier, DONNEES);
}

describe("un cas", () => {
  test("le cas d'essai se lit, pièces comprises", () => {
    const cas = lire(SOURCE);
    expect(cas).toMatchObject({
      id: "pari-01-essai-seul",
      tache: "pari-01-essai",
      forme: "seul",
      collegue: "seul",
      decisions: [],
      attendu: { cartes: 0, ecrituresSansCarte: 0, francais: true },
    });
    expect(cas.pieces.map((p) => p.titre)).toEqual([
      "Pièce 1 : règlement de l'appel d'offres",
      "Pièce 2 : courriel du 3 décembre",
    ]);
    expect(cas.attendu.essentiel[0]).toEqual({
      libelle: "Date limite",
      contient: [["19 janvier 2027", "19/01/2027"]],
      piege: ["12 janvier"],
    });
    expect(cas.attendu.sections[0]?.memeLigne).toEqual([
      ["visite", "Claire Martin", ["7 janvier", "07/01"]],
    ]);
  });

  test("le message porte la demande, puis chaque pièce sous son titre", () => {
    const message = messageDuCas(lire(SOURCE));
    expect(message.indexOf("Fais la synthèse")).toBe(0);
    expect(message).toContain(
      "### Pièce 1 : règlement de l'appel d'offres\n\nRèglement",
    );
    expect(message.indexOf("### Pièce 2")).toBeGreaterThan(
      message.indexOf("### Pièce 1"),
    );
  });

  const refus: [string, string, RegExp][] = [
    [
      "une clé inconnue",
      `${SOURCE}\nverifications: []\n`,
      /clé inconnue « verifications »/,
    ],
    [
      "une autorisation qui dure",
      SOURCE.replace(
        "decisions: []",
        "decisions:\n  - outil: grist/update_records\n    reponse: allow_always",
      ),
      /jamais une autorisation qui dure/,
    ],
    [
      "une assertion Grist",
      SOURCE.replace("  cartes: 0", "  grist: []\n  cartes: 0"),
      /attendu\.grist n'est pas dans le lanceur réduit/,
    ],
    [
      "des données Grist",
      `${SOURCE}\ndonnees:\n  grist:\n    - document: subventions\n`,
      /donnees/,
    ],
    [
      "une pièce hors du dossier des données",
      SOURCE.replace(
        "pari-01/courriel.md",
        "../../cas/pari-01-essai-seul.yaml",
      ),
      /sort du dossier des données/,
    ],
    [
      "une pièce absente",
      SOURCE.replace("pari-01/courriel.md", "pari-01/absent.md"),
      /n'existe pas/,
    ],
    [
      "une forme inconnue",
      SOURCE.replace("forme: seul", "forme: duo"),
      /forme/,
    ],
    [
      "une ligne sans fait attendu",
      SOURCE.replace('      contient: ["54 000 € HT"]\n', ""),
      /au moins un fait attendu/,
    ],
  ];
  for (const [quoi, source, message] of refus)
    test(`refuse ${quoi}`, () => {
      expect(() => lire(source)).toThrow(message);
    });

  test("refuse un fichier qui ne porte pas l'id du cas", () => {
    expect(() => lire(SOURCE, "autre.yaml")).toThrow(CasRefuse);
  });
});

describe("les paires", () => {
  const seul = lire(SOURCE);
  const equipe = lireCas(
    SOURCE.replace("id: pari-01-essai-seul", "id: pari-01-essai-equipe")
      .replace("forme: seul", "forme: equipe")
      .replace("  - fiche: seul", "  - fiche: chef"),
    "pari-01-essai-equipe.yaml",
    DONNEES,
  );

  test("les deux formes d'une tâche, identiques hors forme et collègue, passent", () => {
    expect(() => verifierPaires([seul, equipe])).not.toThrow();
    expect(chargerCas(join(EVALUATION, "cas"), DONNEES)).toHaveLength(2);
  });

  test("une forme seule est refusée", () => {
    expect(() => verifierPaires([seul])).toThrow(
      /une forme « seul » et une forme « equipe »/,
    );
  });

  test("deux formes qui ne posent pas la même demande sont refusées", () => {
    const autre = { ...equipe, demande: `${equipe.demande} Sois bref.` };
    expect(() => verifierPaires([seul, autre])).toThrow(/la même demande/);
    const autresVerifications = {
      ...equipe,
      attendu: { ...equipe.attendu, francais: false },
    };
    expect(() => verifierPaires([seul, autresVerifications])).toThrow(
      /mêmes vérifications/,
    );
  });

  test("deux formes qui appellent le même collègue sont refusées", () => {
    expect(() =>
      verifierPaires([seul, { ...equipe, collegue: "seul" }]),
    ).toThrow(/même collègue/);
  });
});

describe("le paquet", () => {
  test("les spécialistes sont les collègues que le chef peut consulter, par leur nom", () => {
    expect(nomsDesSpecialistes(join(EVALUATION, "paquet-pari"))).toEqual([
      "Ambre",
      "Basalte",
    ]);
  });

  test("sans paquet lisible, les noms de la spec", () => {
    expect(nomsDesSpecialistes(join(EVALUATION, "absent"))).toEqual(
      SPECIALISTES_PAR_DEFAUT,
    );
  });
});
