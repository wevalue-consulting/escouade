// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#921) : ce que les masques avalaient sans le masquer (la clé collée à un jeton `Bearer`
 * entre guillemets échappés, la suite d'un en-tête en objet ou en liste, une chaîne triple échappée
 * de Python), et les en-têtes qu'ils laissaient entiers (valeur à la ligne suivante, `Cookie` en
 * liste). Les mutants de `server/scripts/mutants-masque-921.ts` font échouer ces tests.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hidesSecret, maskSecretsInText } from "../src/approvals/types";

/** Masqué, refusé, idempotent : le masque ne laisse lire ni `zz921a` ni `zz921b`. */
function sansSecret(texte: string) {
  const masque = maskSecretsInText(texte);
  expect(masque).not.toMatch(/zz921/);
  expect(hidesSecret({ command: texte })).toBe(true);
  expect(maskSecretsInText(masque)).toBe(masque);
  return masque;
}

describe("la clé collée après un jeton Bearer entre guillemets échappés (#921)", () => {
  test("sa valeur est masquée, et la chaîne du shell reste fermée", () => {
    expect(
      sansSecret(
        String.raw`curl -d "{\"Authorization\": \"Bearer x\",\"access_token\": \"zz921a\"}" https://a`,
      ),
    ).toBe(
      String.raw`curl -d "{\"Authorization\": \"Bearer [private value] \"[private value]\"}" https://a`,
    );
  });

  test.each([
    String.raw`"{\"Authorization\": \"Bearer x\",\"access_token\" : \"zz921a\"}"`,
    String.raw`"{\"Authorization\": \"Bearer x\",\"password\": \"zz921a zz921b\", \"user\": \"bob\"}"`,
    String.raw`"{\"Authorization\": \"Bearer x\",\"Cookie\": \"zz921a\"}"`,
    String.raw`"{\"Authorization\": \"Bearer x\",\"password\": zz921a}"`,
    // La valeur commence dans le mot du jeton, et sa suite reste après l'espace.
    String.raw`"{\"Authorization\": \"Bearer x\",\"password\":\"correct zz921a zz921b\"}"`,
    String.raw`"{\"Authorization\": \"Bearer x\",\"password\":\"correct zz921a`,
    // Deux valeurs de même début : la plus longue l'emporte.
    [
      String.raw`\"Bearer x\",\"access_token\": \"mot zz921a zz921b\"`,
      String.raw`\"Bearer x\",\"access_token\": \"mot zz921a\"`,
    ].join("\n"),
    String.raw`"{\\\"Authorization\\\": \\\"Bearer x\\\",\\\"access_token\\\": \\\"zz921a\\\"}"`,
    '"{`"Authorization`": `"Bearer x`",`"access_token`": `"zz921a`"}"',
    // Une ligne déjà masquée au registre par la version d'avant, dont la clé se lit encore.
    String.raw`"{\"Authorization\": \"Bearer [private value]\",\"access_token\": \"zz921a\"}"`,
    // Plus de valeurs du même premier mot que le masque n'en compare.
    Array.from(
      { length: 12 },
      (_, i) => String.raw`\"Bearer x\",\"access_token\": \"mot zz921a${i}\"`,
    ).join("\n"),
  ])("%s", (texte) => {
    sansSecret(texte);
  });

  test("une clé qui n'est pas un secret garde sa valeur lisible", () => {
    expect(
      maskSecretsInText(
        String.raw`"{\"Authorization\": \"Bearer x\",\"user\": \"bob\"}"`,
      ),
    ).toContain("bob");
  });
});

describe("un en-tête dont la valeur est un objet ou une liste (#921)", () => {
  test.each([
    String.raw`"{\"Authorization\": {\"value\": \"zz921a\"}}"`,
    String.raw`"{\"Authorization\": [\"zz921a\", \"zz921b\"]}"`,
    `{"Authorization": ["zz921a", "zz921b"]}`,
    String.raw`"{\"Cookie\": [\"sid=zz921a\", \"b=zz921b\"]}"`,
    `{"Cookie": {"v": "sid=zz921a"}}`,
    `{"Set-Cookie": ["sid=zz921a; Path=/", "b=zz921b"]}`,
    // Un crochet dans une chaîne ne ferme pas la liste, et une longue liste se lit au-delà.
    `{"Cookie": ["theme]", "sid=zz921a"]}`,
    `{"Cookie": ["${"a".repeat(400)}", "sid=zz921a"]}`,
  ])("%s", (texte) => {
    sansSecret(texte);
  });

  test.each([
    "cookie: { secure: true, path: '/' }",
    `{"cookie": {"name": "session", "sameSite": "lax"}}`,
    "const cookies = [a, b];",
    // Un fichier de verrouillage : l'empreinte du paquet `cookie` finit en base64.
    `"cookie": ["cookie@0.7.2", "", {}, "sha512-yki5XnKuf750l50uGTllt6kKILY4nQ1eNIQatoXEByZ5dWgnKqbnqmTrBE5B4N7lrMJKQ2ytWMiTO2o0v6Ew/w=="],`,
    `"node_modules/cookie": {\n  "integrity": "sha512-yki5XnKuf750l50uGTllt6kKILY4nQ1eNIQatoXEByZ5="\n}`,
    // Une apostrophe dans un commentaire n'ouvre pas une chaîne jusqu'au « x=… » d'après.
    `cookie: {\n  maxAge: 3600, // durée d'une session\n  path: "/",\n};\nconst adresse = "x=1";`,
    `{"Cookie": ["sid=$SID"]}`,
  ])("un réglage de cookie n'est ni masqué ni refusé : %s", (texte) => {
    expect(maskSecretsInText(texte)).toBe(texte);
    expect(hidesSecret({ command: texte })).toBe(false);
  });
});

describe("une valeur qui commence à la ligne suivante (#921)", () => {
  test.each([
    String.raw`"{\"Authorization\":` + "\n" + String.raw`  \"zz921a\"}"`,
    `{"Authorization":\n  "zz921a zz921b"}`,
    `{"Cookie":\n  "sid=zz921a"}`,
    `{"Authorization":\n  "zz921a`,
  ])("%j", (texte) => {
    sansSecret(texte);
  });

  test.each([`{"Authorization":\n  "$AUTH_HEADER"}`, `{"Cookie":\n  "lax"}`])(
    "ce qui ne porte pas de secret passe : %j",
    (texte) => {
      expect(hidesSecret({ command: texte })).toBe(false);
    },
  );
});

describe("une chaîne Python à triples guillemets échappés (#921)", () => {
  test.each([
    String.raw`python -c "password = \"\"\"` +
      "\nzz921a\nzz921b\n" +
      String.raw`\"\"\""`,
    String.raw`python -c "d={\"password\": \"\"\"` +
      "\nzz921a\n" +
      String.raw`\"\"\"}"`,
    // Jamais fermée : jusqu'au bout.
    String.raw`python -c "password = \"\"\"` + "\nzz921a\nzz921b",
  ])("%j", (texte) => {
    sansSecret(texte);
  });
});

describe("un fichier de dépendances ordinaire n'est ni masqué ni refusé (#921)", () => {
  const RACINE = join(import.meta.dir, "..", "..");
  const VERROU_NPM = JSON.stringify(
    {
      name: "exemple",
      lockfileVersion: 3,
      packages: {
        "": { name: "exemple", dependencies: { cookie: "^0.7.2" } },
        "node_modules/cookie": {
          version: "0.7.2",
          resolved: "https://registry.npmjs.org/cookie/-/cookie-0.7.2.tgz",
          integrity:
            "sha512-yki5XnKuf750l50uGTllt6kKILY4nQ1eNIQatoXEByZ5dWgnKqbnqmTrBE5B4N7lrMJKQ2ytWMiTO2o0v6Ew/w==",
          license: "MIT",
          engines: { node: ">= 0.6" },
        },
      },
    },
    null,
    2,
  );
  test.each([
    // Celui-ci contient le paquet `cookie`, que la première version de ce masque refusait.
    [
      "docker/judilibre/bun.lock",
      readFileSync(join(RACINE, "docker/judilibre/bun.lock"), "utf8"),
    ],
    [
      "server/package.json",
      readFileSync(join(RACINE, "server/package.json"), "utf8"),
    ],
    ["un package-lock.json", VERROU_NPM],
  ])("%s", (_nom, texte) => {
    expect(texte).toContain('"');
    expect(maskSecretsInText(texte)).toBe(texte);
    expect(hidesSecret({ command: texte })).toBe(false);
  });
});

describe("le masque reste linéaire (#921)", () => {
  test.each([
    String.raw`Bearer x\",\"access_token\": \"zz\"`,
    String.raw`Bearer x\",\"access_token\": \"zz`,
    String.raw`\"Authorization\": [\"a\", `,
    "Cookie: [",
    `"Authorization":\n"`,
    String.raw`password=\"\"\"`,
  ])("%j répété : 200 000 caractères en moins de 150 ms", (morceau) => {
    const texte = morceau.repeat(Math.ceil(200_000 / morceau.length));
    let ms = Number.POSITIVE_INFINITY;
    for (let essai = 0; essai < 3; essai++) {
      const debut = performance.now();
      maskSecretsInText(texte);
      ms = Math.min(ms, performance.now() - debut);
    }
    expect(ms).toBeLessThan(150);
  });
});
