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
  FAUX_POSITIFS_891,
  REFUSES_LISIBLES_891,
  SANS_SECRET_891,
} from "./fixtures/corpus-secrets-891";
import { tempsProcesseur } from "./support/temps-processeur";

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

  test("les faux positifs relevés par la revue de la PR 896 restent masqués et refusés", () => {
    // Dans le doute, on masque : un texte d'interface (`prompt_password`), un jeton de
    // remplacement (`#{DbPassword}#`) ne se distinguent d'un mot de passe que par leur sens.
    for (const texte of FAUX_POSITIFS_891)
      expect({
        texte,
        masque: maskSecretsInText(texte) !== texte,
        refus: hidesSecret({ command: texte }),
      }).toEqual({ texte, masque: true, refus: true });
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
      // La revue de la PR 896 : le compte qui porte une commande avant son `:` est masqué en
      // entier, comme une valeur imbriquée qui porte une commande coupée par ses guillemets ; une
      // commande imbriquée entre accents graves garde le reste lisible.
      [
        'R=$(curl -s -u "$(curl -s -b session=hunter2 https://vault/creds)" https://api)',
        "R=$(curl -s -u [private value] https://api)",
      ],
      [
        'U=$(curl -b "$(curl -u `sshpass -p hunter2 ssh h cat u` https://login)" https://api)',
        'U=$(curl -b "$(curl -u `sshpass -p [private value] ssh h cat u` https://login)" https://api)',
      ],
      [
        'curl -u "$(sshpass -p "$(bash -c "redis-cli -a hunter2 get k")" ssh h)" https://x',
        'curl -u "$(sshpass -p [private value] ssh h)" https://x',
      ],
      // Du texte collé à la substitution : la valeur entière.
      [
        'curl -b "$(mysql -u root -phunter2 -e q):zz891abc" https://x',
        "curl -b [private value] https://x",
      ],
      [
        '<add key="DbPassword" value="hunter2"\n     xdt:Transform="SetAttributes"/>',
        '<add key="DbPassword" value="[private value]"\n     xdt:Transform="SetAttributes"/>',
      ],
      // La seconde revue de la PR 896 : la valeur d'un nom, dans la substitution d'une chaîne,
      // s'arrête à son guillemet fermant ou à la `)` de sa substitution, et l'élément XML qui suit
      // se masque seul.
      [
        'curl -s -u "$(VAULT_TOKEN="$VT" vault read -field=user secret/app)" https://x\ncat > cfg.xml <<EOF\n<property name="hibernate.connection.password"\n value="hunter2"/>\nEOF',
        'curl -s -u "$(VAULT_TOKEN=[private value])" https://x\ncat > cfg.xml <<EOF\n<property name="hibernate.connection.password"\n value="[private value]"/>\nEOF',
      ],
      [
        'curl --user="$(PGPASSWORD="$PW" psql -tAc \'select 1\')" https://x\n<setting name="Password"\n serializeAs="String"><value>hunter2</value></setting>',
        'curl --user="$(PGPASSWORD=[private value])" https://x\n<setting name="Password"\n serializeAs="String"><value>[private value]</value></setting>',
      ],
      [
        'curl -u "$(docker login --password=x9Y8 r)"x https://x\n<property name="hibernate.connection.password"\n value="hunter2"/>',
        'curl -u [private value] https://x\n<property name="hibernate.connection.password"\n value="[private value]"/>',
      ],
      [
        'curl -u "$(curl -H "Authorization: Bearer $(cat t)" https://api/me | jq -r .login):hunter2" https://api',
        "curl -u [private value] https://api",
      ],
      [
        "U=`op read x --password $PASS`\ncurl -u admin:hunter2 https://x",
        "U=`op read x --password $PASS`\ncurl -u admin:[private value] https://x",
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
    // La revue de la PR 896.
    [
      "des valeurs imbriquées jugées à chaque niveau",
      imbrique("curl -u $(", ")"),
    ],
    [
      "des valeurs imbriquées collées à leur substitution",
      imbrique('curl -b "$(curl -b "$(', ')x")x"'),
    ],
    [
      "des valeurs relues collées, un secret dans chacune",
      repete('curl -b "$(mysql -pX):P" '),
    ],
    [
      "une valeur relue collée, des secrets dedans",
      `curl -b "$(${repete("mysql -pX ")}):P"`,
    ],
    ["des accents graves en tête", repete("curl -u `sshpass -p a ssh h` ")],
    ["des accents graves imbriqués", imbrique('curl -u "`curl -u "$(', ')"`"')],
    ["des comptes qui portent une commande", repete('curl -u "$(a b:c)" ')],
    [
      "des valeurs coupées dans une substitution",
      imbrique('curl -u "$(bash -c "curl -u "$(', ')")"'),
    ],
    [
      "des valeurs coupées jamais fermées",
      repete('curl -u "$(bash -c "curl -u "$('),
    ],
    ["des balises à la ligne", repete('<add key="DbPassword"\n value="a"/>')],
    ["des attributs à la ligne", repete('<a\n b="x"\n c="y">')],
    ["des balises à la ligne jamais fermées", repete("<a\n")],
    [
      "des éléments de valeur à la ligne",
      repete('<setting name="Password"\n><value\n>a</value></setting>'),
    ],
    [
      "des en-têtes qui ouvrent une substitution",
      imbrique(
        '-H "Authorization: Basic $(curl -H "Authorization: Basic $(',
        ')")',
      ),
    ],
    [
      "des en-têtes qui ouvrent une substitution jamais fermée",
      repete('-H "Authorization: Basic $('),
    ],
    [
      "des noms qui ouvrent une substitution",
      imbrique('PASSWORD="$(bash -c "PASSWORD="$(', ')")'),
    ],
    [
      "des noms qui ouvrent une substitution jamais fermée",
      repete('PASSWORD="$('),
    ],
    [
      "des valeurs collées qui portent un masque",
      repete('curl -b "$(curl -H "Authorization: Basic $(cat f)" x)z" '),
    ],
    // La seconde revue de la PR 896.
    [
      "des valeurs d'option ouvertes, permises, à la ligne",
      repete("--password [private value]$(\n"),
    ],
    [
      "des comptes ouverts, permis, à la ligne",
      repete("curl -u [private value]$(\n"),
    ],
    [
      "des noms dans une substitution, entre guillemets",
      repete('curl -u "$(PGPASSWORD="$PW" psql)" '),
    ],
    [
      "des noms dans une substitution, collés à leur chaîne",
      repete('x="$(password="$P" y)"z '),
    ],
    [
      "des valeurs collées à la `)` de leur substitution",
      repete('-u "$(docker login --password=x r)"x '),
    ],
    [
      "des substitutions jamais fermées dans une chaîne",
      repete('"$(token="x" '),
    ],
    [
      "des jetons qui ouvrent une substitution",
      repete("Bearer [private value]$( "),
    ],
  ])("%s : 200 000 caractères en moins de 2 s", (_genre, texte) => {
    const debut = performance.now();
    const une = maskSecretsInText(texte);
    hidesSecret({ command: texte });
    expect(performance.now() - debut).toBeLessThan(2_000);
    expect(maskSecretsInText(une)).toBe(une);
  });

  // La seconde revue de la PR 896 : une valeur d'en-tête déjà masquée qui ouvre une substitution
  // se lisait jusqu'au bout du texte, puis se sautait, à chaque en-tête : 3,7 s pour 200 000
  // caractères. Le garde est celui de la règle, 150 ms, masque et refus compris.
  test.each([
    ["Authorization: [private value]$( "],
    ["Authorization: [private value]$(\n"],
    ["Authorization: Basic [private value]$( "],
  ])("%j répété : 200 000 caractères en moins de 150 ms", (morceau) => {
    const texte = repete(morceau);
    let une = "";
    const ms = tempsProcesseur(() => {
      une = maskSecretsInText(texte);
      hidesSecret({ command: texte });
    });
    expect(ms).toBeLessThan(150);
    expect(maskSecretsInText(une)).toBe(une);
  });
});
