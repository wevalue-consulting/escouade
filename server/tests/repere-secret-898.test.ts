// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#898) : les textes qui rendaient le masque des secrets quadratique. `hidesSecret` lance
 * le masque avant chaque carte : un texte de 200 000 caractères la retenait jusqu'à 45 s. Chaque
 * texte piège pousse une règle à bout ; il se masque et se refuse en moins de 150 ms, masque
 * idempotent et refus d'accord avec lui. Les mutants 680 et suivants de `mutants-vigilance.ts`
 * rendent chaque règle quadratique de nouveau : chacun fait échouer au moins une de ces gardes.
 */
import { describe, expect, test } from "bun:test";
import { hidesSecret, maskSecretsInText } from "../src/approvals/types";

/** 200 000 caractères environ : `morceau` répété. */
const repete = (morceau: string, taille = 200_000) =>
  morceau.repeat(Math.ceil(taille / morceau.length));
/** 200 000 caractères environ : `ouvre` répété, puis autant de `ferme`, en un seul mot. */
const imbrique = (ouvre: string, ferme: string, taille = 200_000) => {
  const fois = Math.ceil(taille / (ouvre.length + ferme.length));
  return ouvre.repeat(fois) + ferme.repeat(fois);
};

describe("le masque reste linéaire sur les textes pièges de #898", () => {
  test.each([
    // Le nom d'un secret, puis des espaces sans séparateur : l'expression des noms relisait les
    // espaces à chaque essai du type d'une déclaration en Go (45 s sur main).
    ['"password" puis des espaces', `"password"${" ".repeat(199_990)}`],
    ["pw puis des tabulations", `pw${"\t".repeat(199_998)}`],
    // Une valeur d'option imbriquée dans un seul mot : chaque niveau relisait la fin du mot (4 s,
    // 1,6 s et 3 s sur main).
    ["curl -u$(-u$(…x)x)", `curl ${imbrique("-u$(", "x)")}`],
    ["curl --user=$(--user=$(…))", `curl ${imbrique("--user=$(", ")")}`],
    ['curl -u"$(-u"$(…)")"', `curl ${imbrique('-u"$(', ')"')}`],
    // Chaque `eyJ` d'un même morceau relisait le morceau jusqu'à sa fin (1,3 s sur main).
    ["eyJ- répété", repete("eyJ-")],
    // Un long retrait relu à chaque `token: |` de la ligne (4,6 s sur main).
    [
      "token: | répété après un long retrait",
      " ".repeat(150_000) + repete("token: | ", 50_000),
    ],
    // Chaque bloc YAML jamais fermé relisait toutes les lignes vides qui le suivent (2,4 s sur
    // main) : la ligne du nom, commencée par un retour chariot, est vide elle aussi.
    [
      "\\rtoken: | puis 50 lignes vides",
      repete(`\rtoken: |\n${"\n".repeat(50)}`),
    ],
    // La ponctuation de fin d'une valeur dans une phrase, relue depuis chacun de ses signes (14 s
    // sur main).
    ['une phrase puis des ")', `the password is ${repete(')"', 199_983)}x`],
  ])(
    "%s : 200 000 caractères masqués et refusés en moins de 150 ms",
    (_piege, texte) => {
      expect(texte.length).toBeGreaterThanOrEqual(200_000);
      const debut = performance.now();
      const une = maskSecretsInText(texte);
      const refus = hidesSecret({ command: texte });
      expect(performance.now() - debut).toBeLessThan(150);
      expect(refus).toBe(une !== texte);
      expect(maskSecretsInText(une)).toBe(une);
    },
  );
});
