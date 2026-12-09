// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#483, revues de la PR 842) : le test différentiel du repérage d'un secret. Pour chaque
 * texte d'un corpus de vrais secrets, famille par famille (`fixtures/corpus-secrets-483.ts`), ce
 * qui était un secret pour le repérage d'avant #483, figé dans `fixtures/masque-avant-483.ts`,
 * l'est encore aujourd'hui : masqué au registre, et refusé avant la carte. #483 ne laisse passer que
 * des formes permises ; une forme qu'il n'a pas listée retombe sur le masque d'avant.
 */
import { describe, expect, test } from "bun:test";
import { hidesSecret, maskSecretsInText } from "../src/approvals/types";
import { CORPUS_SECRETS_483 } from "./fixtures/corpus-secrets-483";
import { secretAvant483 } from "./fixtures/masque-avant-483";

describe("ce qui était un secret avant #483 l'est encore (revues de la PR 842)", () => {
  for (const [famille, textes] of Object.entries(CORPUS_SECRETS_483))
    test(`${famille} : chaque texte, secret pour le repérage d'avant, est masqué et refusé`, () => {
      for (const texte of textes) {
        expect({ texte, avant: secretAvant483(texte) }).toEqual({
          texte,
          avant: true,
        });
        expect({
          texte,
          masque: maskSecretsInText(texte) !== texte,
          refus: hidesSecret({ command: texte }),
        }).toEqual({ texte, masque: true, refus: true });
      }
    });

  test("le corpus couvre chaque famille demandée, et plus de quatre cents textes", () => {
    expect(Object.keys(CORPUS_SECRETS_483).sort()).toEqual(
      [
        "adresses",
        "curl",
        "entetes",
        "env",
        "export",
        "go",
        "java_kotlin",
        "js",
        "json",
        "lua",
        "php",
        "python",
        "revues",
        "ruby",
        "shell",
        "texte",
        "yaml",
      ].sort(),
    );
    const textes = Object.values(CORPUS_SECRETS_483).flat();
    expect(new Set(textes).size).toBe(textes.length);
    expect(textes.length).toBeGreaterThan(400);
  });
});
