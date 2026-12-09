// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#844) : les trous du masque des secrets, antérieurs à #483. Chaque texte du corpus
 * (`fixtures/corpus-secrets-844.ts`) porte un secret que le masque laissait lisible : il est masqué
 * au registre et sur la carte, refusé avant la carte, sans que le secret en reste lisible, et masqué
 * de même une seconde fois (#818). Les faux positifs retirés par #483 ne reviennent pas.
 */
import { describe, expect, test } from "bun:test";
import { nomDeSecret } from "../src/approvals/repere-secret";
import {
  approvalPreview,
  hidesSecret,
  maskSecretsInText,
} from "../src/approvals/types";
import {
  CHAMPS_SECRETS_844,
  CORPUS_SECRETS_844,
  SANS_SECRET_844,
} from "./fixtures/corpus-secrets-844";

describe("chaque secret relevé sur l'issue 844 est masqué et refusé", () => {
  for (const [famille, textes] of Object.entries(CORPUS_SECRETS_844))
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

  test("un champ nommé comme un secret est masqué sur la carte, et l'envoi refusé", () => {
    for (const nom of CHAMPS_SECRETS_844) {
      const args = { [nom]: "zz844abc", model: "x" };
      expect({ nom, refus: hidesSecret(args) }).toEqual({ nom, refus: true });
      expect({
        nom,
        apercu: approvalPreview(args),
      }).toEqual({ nom, apercu: { [nom]: "[private value]", model: "x" } });
    }
  });

  test("un nom de secret se lit mot par mot, et ce qui dit ce qu'est le secret sans le porter n'en est pas un", () => {
    for (const nom of [
      "AWS_SECRET_ACCESS_KEY",
      "aws_secret_access_key",
      "access_key",
      "private_key",
      "passwd",
      "pwd",
      "DB_PASS",
      "mot_de_passe",
      "password_confirmation",
      "apiKey",
      "x-api-key",
      "APP_KEY",
    ])
      expect({ nom, secret: nomDeSecret(nom) }).toEqual({ nom, secret: true });
    for (const nom of [
      "primary_key",
      "cache_key",
      "public_key",
      "key",
      "api_key_name",
      "token_type",
      "secretName",
      "POSTGRES_PASSWORD_FILE",
      "password-stdin",
      "passphrase-fd",
      "max_tokens",
      "passengers",
      "bypass",
      "PWD",
      "OLDPWD",
    ])
      expect({ nom, secret: nomDeSecret(nom) }).toEqual({ nom, secret: false });
  });
});

describe("ce que #844 laisse passer (#483)", () => {
  test("ni masqué ni refusé", () => {
    for (const texte of SANS_SECRET_844)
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

describe("ce que le masque montre de plus (#844)", () => {
  test("la valeur entière, jusqu'à la fin de sa chaîne, de son appel ou de son repli", () => {
    for (const [texte, masque] of [
      ['token = os.getenv("TOKEN", "abc")', "token = [private value]"],
      ['password = "correct horse battery"', "password = [private value]"],
      ['password: str = "hunter2"', "password: [private value]"],
      [
        'const token = process.env.TOKEN || "ghp_abc";',
        "const token = [private value];",
      ],
      ['{"password": "hunter2"}', '{"password": [private value]}'],
    ])
      expect(maskSecretsInText(texte)).toBe(masque);
  });

  test("le guillemet fermant d'une chaîne ouverte avant la valeur reste : la ligne se relit de même", () => {
    expect(
      maskSecretsInText('echo "token=abc123" && export GH_TOKEN="$API_TOKEN"'),
    ).toBe('echo "token=[private value]" && export GH_TOKEN="$API_TOKEN"');
  });

  test("le mot de passe d'une adresse, l'option, l'en-tête, la phrase : le secret seul", () => {
    for (const [texte, masque] of [
      [
        "https://admin:hunter2@depot.example.org/",
        "https://admin:[private value]@depot.example.org/",
      ],
      [
        "curl -u user:hunter2 https://api.example.org",
        "curl -u user:[private value] https://api.example.org",
      ],
      ["mysql -u root -phunter2 base", "mysql -u root -p[private value] base"],
      [
        "Authorization: Basic dXNlcjpodW50ZXIy",
        "Authorization: Basic [private value]",
      ],
      ["mon mot de passe est hunter2", "mon mot de passe est [private value]"],
      ["Bearer Bearer abc", "Bearer [private value]"],
      [
        "postgres://app:P@ssw0rd@db/app",
        "postgres://app:[private value]@db/app",
      ],
      ["curl -u(x --password zz844abc", "curl -u[private value]"],
    ])
      expect(maskSecretsInText(texte)).toBe(masque);
  });

  test("une instruction if qui suit la valeur reste lisible", () => {
    expect(
      maskSecretsInText(
        'api_key = os.environ.get("API_KEY")\nif api_key is None:\n    raise SystemExit(1)',
      ),
    ).toBe(
      "api_key = [private value]\nif api_key is None:\n    raise SystemExit(1)",
    );
  });
});

describe("le masque reste linéaire (#844)", () => {
  // Chaque ligne, chaque chaîne, chaque en-tête, chaque option et chaque suite d'opérateurs se lit
  // une fois : 200 000 caractères écrits pour le pousser à bout se lisent en quelques dizaines de
  // millisecondes, refus compris. Un masque quadratique y passe des dizaines de secondes, et
  // `hidesSecret` le lance avant chaque carte.
  test.each([
    ["noms", "des fins U+2028", "token=a\u2028"],
    ["noms", "des lignes // après une valeur", "token = a\n// x\n"],
    ["noms", "des valeurs enchaînées", 'token = a || "b" ?? c\n'],
    ["noms", "des chaînes jamais fermées", 'password="a\n'],
    ["noms", "des noms sur une ligne", "token=a password=b "],
    ["Bearer", "des parenthèses jamais fermées", "Bearer ( "],
    ["Bearer", "des jetons déjà masqués", "Bearer\t[private value] "],
    ["en-têtes", "un en-tête par ligne", "Authorization: Basic abc\n"],
    ["en-têtes", "des cookies de variables sur une ligne", "Cookie: a=$B;"],
    ["en-têtes", "des cookies sans = sur une ligne", "Cookie: a "],
    [
      "en-têtes",
      "des cookies d'Express sur une ligne",
      "cookie: { secure: true } ",
    ],
    ["options", "des options séparées", "curl -u a:b --password c "],
    ["options", "curl -u collé à une parenthèse", "curl -u( "],
    ["options", "curl -b collé à une parenthèse", "curl -b( "],
    ["options", "curl --user= puis une parenthèse", "curl --user=( "],
    ["options", "http --auth= puis une parenthèse", "http --auth=( "],
    ["options", "mysql -p collé à une parenthèse", "mysql -p( "],
    ["adresses", "des @ dans le mot de passe", "https://a:b@c@d@ "],
    ["adresses", "des adresses sans @", "https://a:( "],
    ["phrases", "des phrases", "le mot de passe est abc. "],
    ["jetons", "des jetons d'une forme connue", "ghp_R4nd0mT0k3nAbC123 "],
  ])(
    "%s, %s : 200 000 caractères en moins de 2 s",
    (_famille, _genre, morceau) => {
      const texte = morceau.repeat(Math.ceil(200_000 / morceau.length));
      const debut = performance.now();
      const une = maskSecretsInText(texte);
      hidesSecret({ command: texte });
      expect(performance.now() - debut).toBeLessThan(2_000);
      expect(maskSecretsInText(une)).toBe(une);
    },
  );

  // Une ligne `if` après un retour chariot seul se lit jusqu'à la fin de sa ligne, pas jusqu'au
  // prochain `\n` : sinon chaque nom relit la suite du texte, plusieurs secondes ici.
  test("des noms, un retour chariot et un if, sur 600 000 caractères", () => {
    const texte = "token = a\rif b\r".repeat(600_000 / 16);
    const debut = performance.now();
    expect(maskSecretsInText(texte)).not.toBe(texte);
    expect(performance.now() - debut).toBeLessThan(2_000);
  });
});
