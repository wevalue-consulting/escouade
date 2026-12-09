// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#483, revues de la PR 842) : le test différentiel du repérage d'un secret. Pour chaque
 * texte d'un corpus de vrais secrets, famille par famille (`fixtures/corpus-secrets-483.ts`), ce
 * qui était un secret pour le repérage d'avant #483, figé dans `fixtures/masque-avant-483.ts`,
 * l'est encore aujourd'hui : masqué au registre, et refusé avant la carte. #483 ne laisse passer que
 * des formes permises ; une forme qu'il n'a pas listée retombe sur le masque d'avant. Chaque texte
 * masqué se masque de même une seconde fois (#818).
 */
import { describe, expect, test } from "bun:test";
import { hidesSecret, maskSecretsInText } from "../src/approvals/types";
import {
  AFFECTATIONS_COMPOSEES,
  CORPUS_SECRETS_483,
  SECRETS,
} from "./fixtures/corpus-secrets-483";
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
        const une = maskSecretsInText(texte);
        expect({ texte, deux: maskSecretsInText(une) }).toEqual({
          texte,
          deux: une,
        });
      }
    });

  test("une affectation composée se lit comme = : masquée, refusée et idempotente (quatrième revue de la PR 842)", () => {
    for (const texte of AFFECTATIONS_COMPOSEES) {
      const une = maskSecretsInText(texte);
      expect({
        texte,
        masque: une !== texte,
        refus: hidesSecret({ command: texte }),
        deux: maskSecretsInText(une),
      }).toEqual({ texte, masque: true, refus: true, deux: une });
      expect(une).toContain("[private value]");
    }
  });

  // #844 : le masque refusait ces textes, mais en laissait souvent le secret lisible, au registre
  // comme sur la carte (343 textes du corpus sur 929 avant #844). Il le cache désormais, sauf là où
  // le secret n'est pas une valeur : un argument d'une autre commande, d'une ligne continuée, ou
  // d'une adresse qui suit une variable.
  test("le secret d'un texte du corpus n'en reste pas lisible (#844)", () => {
    const pasUneValeur = new Set(
      SECRETS.flatMap((secret) => [
        `PASSWORD=$DB_PASSWORD; echo ${secret}`,
        `API_KEY=$OPENAI_API_KEY \\\n  ${secret}`,
        `curl -H "Authorization: Bearer \${API_TOKEN}" "https://api.example.org/?k=${secret}"`,
      ]),
    );
    const textes = [
      ...Object.values(CORPUS_SECRETS_483).flat(),
      ...AFFECTATIONS_COMPOSEES,
    ];
    for (const texte of textes) {
      if (pasUneValeur.has(texte)) continue;
      const masque = maskSecretsInText(texte);
      expect({
        texte,
        lisibles: SECRETS.filter(
          (secret) => texte.includes(secret) && masque.includes(secret),
        ),
      }).toEqual({ texte, lisibles: [] });
    }
    for (const texte of pasUneValeur) expect(textes).toContain(texte);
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
