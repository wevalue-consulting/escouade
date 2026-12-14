// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#869) : les formes que le masque des secrets laissait encore lisibles après #844. Chaque
 * texte du corpus (`fixtures/corpus-secrets-869.ts`) porte un secret : il est masqué au registre et
 * sur la carte, refusé avant la carte, sans que le secret en reste lisible, et masqué de même une
 * seconde fois (#818). Ce qui n'en porte pas passe toujours, les faux positifs de #483 compris, et
 * chaque nouvelle règle reste linéaire.
 */
import { describe, expect, test } from "bun:test";
import {
  approvalPreview,
  hidesSecret,
  maskSecretsInText,
} from "../src/approvals/types";
import {
  CORPUS_SECRETS_869,
  SANS_SECRET_869,
} from "./fixtures/corpus-secrets-869";

describe("chaque forme relevée sur l'issue 869 est masquée et refusée", () => {
  for (const [famille, textes] of Object.entries(CORPUS_SECRETS_869))
    test(`${famille} : masqué au registre, refusé avant la carte, sans rien laisser lisible`, () => {
      for (const [texte, secret] of textes) {
        expect(texte).toContain(secret);
        const une = maskSecretsInText(texte);
        expect({
          texte,
          masque: une !== texte,
          lisible: une.includes(secret),
          refus: hidesSecret({ command: texte }),
          deux: maskSecretsInText(une),
        }).toEqual({
          texte,
          masque: true,
          lisible: false,
          refus: true,
          deux: une,
        });
      }
    });

  test("un champ nommé comme la clé d'un éditeur est masqué sur la carte, et l'envoi refusé", () => {
    for (const nom of ["STRIPE_KEY", "MAILGUN_KEY", "storepass"]) {
      const args = { [nom]: "zz869abc", model: "x" };
      expect({ nom, refus: hidesSecret(args) }).toEqual({ nom, refus: true });
      expect({ nom, apercu: approvalPreview(args) }).toEqual({
        nom,
        apercu: { [nom]: "[private value]", model: "x" },
      });
    }
    for (const nom of ["PRIMARY_KEY", "PUBLIC_KEY", "CACHE_KEY"])
      expect({ nom, refus: hidesSecret({ [nom]: "x" }) }).toEqual({
        nom,
        refus: false,
      });
  });
});

describe("ce que #869 laisse passer", () => {
  test("ni masqué ni refusé", () => {
    for (const texte of SANS_SECRET_869)
      expect({
        texte,
        masque: maskSecretsInText(texte),
        refus: hidesSecret({ command: texte }),
      }).toEqual({ texte, masque: texte, refus: false });
  });

  test("les faux positifs de l'issue 483 restent des champs ordinaires", () => {
    for (const args of [
      { max_tokens: 1024 },
      { next_page_token: "CAoQAA" },
      { passengers: 4 },
      { bypass: true },
    ])
      expect({ args, refus: hidesSecret(args) }).toEqual({
        args,
        refus: false,
      });
  });
});

describe("ce que la carte montre (#869)", () => {
  test("le secret seul, le reste de la commande, de l'élément ou de la phrase lisible", () => {
    for (const [texte, masque] of [
      [
        "java -jar outil.jar -password hunter2 --verbose",
        "java -jar outil.jar -password [private value] --verbose",
      ],
      [
        "curl.exe -u admin:hunter2 https://api.example.org",
        "curl.exe -u admin:[private value] https://api.example.org",
      ],
      [
        "ldapsearch -x -D cn=admin -w hunter2 -b dc=x",
        "ldapsearch -x -D cn=admin -w [private value] -b dc=x",
      ],
      [
        "sqlcmd -S db -U sa -P hunter2",
        "sqlcmd -S db -U sa -P [private value]",
      ],
      [
        "keytool -list -keystore k.jks -storepass hunter2",
        "keytool -list -keystore k.jks -storepass [private value]",
      ],
      [
        "twine upload -u __token__ -p zz869abc dist/*",
        "twine upload -u __token__ -p [private value] dist/*",
      ],
      ["zip -P hunter2 a.zip f", "zip -P [private value] a.zip f"],
      [
        "<server><id>depot</id><password>hunter2</password></server>",
        "<server><id>depot</id><password>[private value]</password></server>",
      ],
      [
        "<password><![CDATA[hunter2]]></password>",
        "<password><![CDATA[[private value]]]></password>",
      ],
      ["STRIPE_KEY=zz869abcdef", "STRIPE_KEY=[private value]"],
      [
        "le mot de passe de admin est hunter2, garde-le",
        "le mot de passe de admin est [private value] garde-le",
      ],
      [
        "the password for admin is hunter2",
        "the password for admin is [private value]",
      ],
      [
        'const token = process.env.TOKEN\n  /* repli */\n  || "zz869abc";',
        "const token = [private value];",
      ],
      [
        'Authorization: Digest username="admin", response="zz869abc"\nAccept: */*',
        "Authorization: Digest [private value]\nAccept: */*",
      ],
      [
        'curl -H "Cookie: session=$SESSION; cookie=hunter2" https://example.org',
        'curl -H "Cookie: [private value]" https://example.org',
      ],
      [
        'curl --user="$(op read x --password hunter2)" https://api.example.org',
        'curl --user="$(op read x --password [private value])" https://api.example.org',
      ],
      [
        "curl -u$(cat f; mysql -phunter2) https://api.example.org",
        "curl -u$(cat f; mysql -p[private value]) https://api.example.org",
      ],
    ])
      expect(maskSecretsInText(texte)).toBe(masque);
  });
});

describe("chaque règle de #869 reste linéaire", () => {
  // Chaque règle a son morceau, écrit pour la pousser à bout : 200 000 caractères se masquent et se
  // refusent en moins de 100 ms en local. Un masque quadratique y passe des secondes, et
  // `hidesSecret` le lance avant chaque carte.
  const imbrique = (ouvre: string, ferme: string) => {
    const fois = Math.ceil(100_000 / ouvre.length);
    return ouvre.repeat(fois) + ferme.repeat(fois);
  };
  const repete = (morceau: string) =>
    morceau.repeat(Math.ceil(200_000 / morceau.length));
  test.each([
    ["une option à un tiret", repete("-password a ")],
    ["une option à un tiret, suivie d'une parenthèse", repete("-Token ( ")],
    ["curl.exe", repete("C:\\x\\curl.exe -u a:b ")],
    ["ldapsearch -w", repete("ldapsearch -w( ")],
    ["sqlcmd -P", repete("sqlcmd -P a ")],
    ["des substitutions", repete('curl -u "$(cat f)" ')],
    ["des substitutions collées", repete("curl -u$(cat f; mysql -pa) ")],
    ["des substitutions imbriquées", imbrique("curl -u$(", ")")],
    ["des parenthèses imbriquées", imbrique("curl -u (x $(", "))")],
    ["des balises", repete("<password>a</password>")],
    ["des balises jamais fermées", repete("<password>a")],
    ["des sections CDATA jamais fermées", repete("<password><![CDATA[")],
    [
      "des sections CDATA fermées au même endroit, loin",
      `${"<password><![CDATA[".repeat(5_000)}]]>${" ".repeat(100_000)}`,
    ],
    ["des noms en _KEY", repete("STRIPE_KEY=a ")],
    ["des phrases", repete("le mot de passe de admin est a. ")],
    ["des compléments sans verbe", repete("mot de passe de a b c d e f g ")],
    ["des cookies nommés cookie", `Cookie: a=$B${repete("; cookie=$B")}`],
    ["des en-têtes Digest", repete("Authorization: Digest [private value] ")],
    ["des commentaires avant un repli", repete("token = a\n/* c */\n|| ")],
  ])("%s : 200 000 caractères en moins de 2 s", (_genre, texte) => {
    const debut = performance.now();
    const une = maskSecretsInText(texte);
    hidesSecret({ command: texte });
    expect(performance.now() - debut).toBeLessThan(2_000);
    expect(maskSecretsInText(une)).toBe(une);
  });
});
