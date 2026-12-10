// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
// biome-ignore-all lint/suspicious/noTemplateCurlyInString: des commandes et des fichiers tels que le collègue IA les écrit, pas des gabarits.
/**
 * Escouade (#891) : les formes que le masque des secrets laissait encore lisibles après #869.
 * Chaque texte du corpus (`fixtures/corpus-secrets-891.ts`) porte un secret : il est masqué au
 * registre et sur la carte, refusé avant la carte, sans que le secret en reste lisible, et masqué
 * de même une seconde fois (#818). Ce qui n'en porte pas passe toujours, les faux positifs de #483
 * compris, ce que #891 ne ferme pas reste refusé, et chaque nouvelle règle reste linéaire.
 */
import { describe, expect, test } from "bun:test";
import { hidesSecret, maskSecretsInText } from "../src/approvals/types";
import {
  CORPUS_SECRETS_891,
  REFUSES_LISIBLES_891,
  SANS_SECRET_891,
} from "./fixtures/corpus-secrets-891";

describe("chaque forme relevée sur l'issue 891 est masquée et refusée", () => {
  for (const [famille, textes] of Object.entries(CORPUS_SECRETS_891))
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

  test("le fichier écrit par un collègue IA est refusé, quel que soit le champ", () => {
    for (const contenu of [
      '<property name="hibernate.connection.password">hunter2</property>',
      '<add key="DbPassword" value="hunter2"/>',
      "<key>Password</key><string>hunter2</string>",
    ])
      expect({
        contenu,
        refus: hidesSecret({ path: "config.xml", content: contenu }),
      }).toEqual({ contenu, refus: true });
  });
});

describe("ce que #891 laisse passer", () => {
  test("ni masqué ni refusé", () => {
    for (const texte of SANS_SECRET_891)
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

  test("ce que #891 ne ferme pas reste refusé avant la carte", () => {
    // La valeur d'un seul mot d'un nom est le mot-clé d'une autre règle (dernier commentaire de
    // l'issue 891) : lisible au registre comme sur `main`, mais jamais envoyé sans refus.
    for (const [texte, secret] of REFUSES_LISIBLES_891) {
      expect(texte).toContain(secret);
      expect({ texte, refus: hidesSecret({ command: texte }) }).toEqual({
        texte,
        refus: true,
      });
    }
  });
});

describe("ce que la carte montre (#891)", () => {
  test("le secret seul, le reste de la commande ou de l'élément lisible", () => {
    for (const [texte, masque] of [
      [
        'curl -u "$(sshpass -p "$(cat pfx)hunter2" ssh h cat u)" https://x',
        'curl -u "$(sshpass -p [private value] ssh h cat u)" https://x',
      ],
      [
        'curl -u "$(mysql -phunter2$(date) -e x)" https://x',
        'curl -u "$(mysql -p[private value] -e x)" https://x',
      ],
      [
        'curl -u "$(cat f)$(mysql -phunter2)" x',
        'curl -u "$(cat f)$(mysql -p[private value])" x',
      ],
      [
        '<property name="hibernate.connection.password">hunter2</property>',
        '<property name="hibernate.connection.password">[private value]</property>',
      ],
      [
        '<property name="hibernate.connection.password"><![CDATA[hunter2]]></property>',
        '<property name="hibernate.connection.password"><![CDATA[[private value]]]></property>',
      ],
      [
        '<add key="DbPassword" value="hunter2"/>',
        '<add key="DbPassword" value="[private value]"/>',
      ],
      [
        '<add value="hunter2" key="DbPassword"/>',
        '<add value="[private value]" key="DbPassword"/>',
      ],
      [
        '<setting name="Password" serializeAs="String">\n  <value>hunter2</value>\n</setting>',
        '<setting name="Password" serializeAs="String">\n  <value>[private value]</value>\n</setting>',
      ],
      [
        "<key>Password</key>\n\t<string>hunter2</string>",
        "<key>Password</key>\n\t<string>[private value]</string>",
      ],
      [
        "<property>\n  <name>fs.s3a.secret.key</name>\n  <value>zz891abc</value>\n</property>",
        "<property>\n  <name>fs.s3a.secret.key</name>\n  <value>[private value]</value>\n</property>",
      ],
      [
        "plink -pw curl -u admin:hunter2",
        "plink -pw [private value] -u admin:[private value]",
      ],
      [
        "keytool -storepass mysql -phunter2",
        "keytool -storepass [private value] -p[private value]",
      ],
      [
        "plink -pw curl \\\n  -u admin:hunter2",
        "plink -pw [private value] \\\n  -u admin:[private value]",
      ],
    ])
      expect(maskSecretsInText(texte)).toBe(masque);
  });
});

describe("chaque règle de #891 reste linéaire", () => {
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
    [
      "des valeurs imbriquées jugées",
      imbrique('curl -u "$(sshpass -p "$(', ')")'),
    ],
    [
      "des valeurs imbriquées sans guillemets",
      imbrique("curl -u $(sshpass -p $(", "))"),
    ],
    ["des valeurs imbriquées collées", imbrique("curl -u$(mysql -pa$(", "))")],
    [
      "des valeurs imbriquées que chaque substitution relit",
      imbrique("curl -u$(", ")"),
    ],
    [
      "des valeurs imbriquées dans une seule",
      `curl -u "$(${repete('sshpass -p "$(cat p)" ')})"`,
    ],
    [
      "des valeurs imbriquées en clair dans une seule",
      `curl -u "$(${repete('curl -u "$(cat p)" ')})"`,
    ],
    ["des substitutions collées", repete('curl -u "$(cat f)$(mysql -pa)" ')],
    ["un mot fait de substitutions", `curl -u "$(${repete("a$(b")})"`],
    ["des mots faits de backticks", repete("a`b`c`d ")],
    ["des commandes en valeur d'option", repete("-pw curl -u a:b ")],
    ["des commandes en valeur d'option, seules", repete("plink -pw curl ")],
    [
      "des éléments nommés par un attribut",
      repete('<property name="password">a</property>'),
    ],
    [
      "des éléments nommés par un attribut, jamais fermés",
      repete('<property name="password">a'),
    ],
    [
      "des éléments nommés par un attribut, suivis de blancs",
      `<property name="password">${" ".repeat(200_000)}`,
    ],
    ["des attributs value", repete('<add key="DbPassword" value="a"/>')],
    [
      "des attributs value jamais fermés",
      repete('<add key="DbPassword" value="a'),
    ],
    [
      "des attributs value qui portent >",
      repete('<add key="DbPassword" value="a>b"/>'),
    ],
    ["des attributs en chaîne", repete('<a b="x" c="y" d="z" e="w">')],
    ["des attributs ouverts sur des chevrons", repete('<a b="> <a c="')],
    [
      "des éléments de valeur",
      repete('<setting name="Password"><value>a</value></setting>'),
    ],
    [
      "des éléments de valeur jamais fermés",
      repete('<setting name="Password"><value>'),
    ],
    ["des clés de plist", repete("<key>Password</key><string>a</string>")],
    ["des clés de plist seules", repete("<key>Password</key>")],
    ["des clés de plist jamais fermées", repete("<key>Password")],
    ["une clé de plist longue", `<key>${"a".repeat(200_000)}</key>`],
    [
      "des noms de Hadoop",
      repete("<name>fs.s3a.secret.key</name><value>a</value>"),
    ],
  ])("%s : 200 000 caractères en moins de 2 s", (_genre, texte) => {
    const debut = performance.now();
    const une = maskSecretsInText(texte);
    hidesSecret({ command: texte });
    expect(performance.now() - debut).toBeLessThan(2_000);
    expect(maskSecretsInText(une)).toBe(une);
  });
});
