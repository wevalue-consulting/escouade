// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
// biome-ignore-all lint/suspicious/noTemplateCurlyInString: des commandes telles que le collègue IA les écrit, pas des gabarits.
/**
 * Escouade (#891) : les formes que le masque des secrets laissait encore lisibles après #869,
 * relevées sur l'issue 891, ses commentaires et les revues de la PR 889. Chaque texte porte un
 * secret, écrit tel qu'il est : le masque doit le cacher en entier, au registre comme sur la carte,
 * et le refus avant la carte doit le voir.
 */
import type { SecretDansUnTexte } from "./corpus-secrets-844";

export const CORPUS_SECRETS_891: Record<string, readonly SecretDansUnTexte[]> =
  {
    // Une valeur imbriquée dans une substitution relue, collée à la substitution qu'elle porte.
    imbriquees: [
      [
        'curl -u "$(sshpass -p "$(cat pfx)hunter2" ssh h cat u)" https://x',
        "hunter2",
      ],
      [
        'curl --user="$(op read x --password "$(cat p)hunter2")" https://x',
        "hunter2",
      ],
      ['curl -u "$(mysql -phunter2$(date) -e x)" https://x', "hunter2"],
      ['curl -u "$(sshpass -p "zz891abc$(cat sfx)" ssh h)" x', "zz891abc"],
      [
        'curl -u "$(sshpass -p "$(cat pfx)hunter2" ssh h cat u)" https://x && echo ok',
        "hunter2",
      ],
      ["curl -u $(sshpass -p $(cat pfx)hunter2 ssh h) x", "hunter2"],
      [
        'curl -u "$(curl -u "$(curl -u "$(op read --password hunter2)")")" x',
        "hunter2",
      ],
    ],
    // Une seconde substitution collée dans le même mot.
    collees: [
      ['curl -u "$(cat f)$(mysql -phunter2)" x', "hunter2"],
      ['curl -u "$(cat f)"$(mysql -phunter2) x', "hunter2"],
      ["curl -u $(cat f)$(mysql -phunter2) x", "hunter2"],
      ["curl -u `cat f``mysql -phunter2` x", "hunter2"],
      ['echo "$(cat f)$(sshpass -p hunter2 ssh h)"', "hunter2"],
      ['curl -u "$(cat a)$(cat b)$(mysql -phunter2)" x', "hunter2"],
    ],
    // Un élément XML dont le nom est dans un attribut `name` ou `key`.
    attributs: [
      [
        '<property name="hibernate.connection.password">hunter2</property>',
        "hunter2",
      ],
      [
        '<property name="hibernate.connection.password">\n  hunter2\n</property>',
        "hunter2",
      ],
      [
        '<property name="hibernate.connection.password"><![CDATA[hunter2]]></property>',
        "hunter2",
      ],
      ['<property name="password" value="hunter2"/>', "hunter2"],
      [
        '<bean id="ds"><property name="password" value="hunter2" /></bean>',
        "hunter2",
      ],
      ['<add key="DbPassword" value="hunter2"/>', "hunter2"],
      ['<add key="DbPassword" value="hunter2" />', "hunter2"],
      ["<add key='DbPassword' value='hunter2' />", "hunter2"],
      ['<add value="hunter2" key="DbPassword"/>', "hunter2"],
      ['<add key="ApiKey" value="zz891abc" />', "zz891abc"],
      ['<add key="DbPassword" value="hun>ter2" />', "hun>ter2"],
      ['<env name="DB_PASSWORD" value="hunter2"/>', "hunter2"],
      [
        '<setting name="Password" serializeAs="String"><value>hunter2</value></setting>',
        "hunter2",
      ],
      [
        '<setting name="Password" serializeAs="String">\n  <value>hunter2</value>\n</setting>',
        "hunter2",
      ],
    ],
    // Le nom dans l'élément qui précède : `<key>` d'une plist, `<name>` de Hadoop ou de Hive.
    cles: [
      ["<key>Password</key><string>hunter2</string>", "hunter2"],
      ["<key>Password</key>\n\t<string>hunter2</string>", "hunter2"],
      [
        "<dict>\n\t<key>APIToken</key>\n\t<string>zz891abc</string>\n</dict>",
        "zz891abc",
      ],
      ["<key>Password</key><string><![CDATA[hunter2]]></string>", "hunter2"],
      [
        "<property><name>javax.jdo.option.ConnectionPassword</name><value>hunter2</value></property>",
        "hunter2",
      ],
      [
        "<property>\n  <name>fs.s3a.secret.key</name>\n  <value>zz891abc</value>\n</property>",
        "zz891abc",
      ],
    ],
    // La valeur d'un seul mot d'une option est le nom d'une commande dont une option porte un
    // secret : le masque lit aussi cette commande, et ses options.
    commandesEnValeur: [
      ["plink -pw curl -u admin:hunter2", "hunter2"],
      ["sshpass -p curl -u admin:hunter2", "hunter2"],
      ["Connect-Service -Token curl -u admin:hunter2", "hunter2"],
      ["keytool -storepass mysql -phunter2", "hunter2"],
      ["plink -pw curl \\\n  -u admin:hunter2", "hunter2"],
    ],
  };

/**
 * Ce que #891 ne ferme pas : la valeur d'un seul mot d'un nom est le mot-clé d'une autre règle, un
 * en-tête ou une commande (dernier commentaire de l'issue 891). Le masque du nom prend le mot-clé,
 * l'autre règle ne le voit plus, et le secret qui suit reste lisible au registre, comme sur `main`.
 * Le texte reste refusé avant la carte. Écrite pour de vrai, la valeur est entre guillemets et
 * masquée en entier.
 */
export const REFUSES_LISIBLES_891: readonly SecretDansUnTexte[] = [
  ["SEARCH_QUERY_KEY := Authorization: hunter2", "hunter2"],
  ["AZURE_STORAGE_KEY=Cookie: hunter2", "hunter2"],
  ["AZURE_STORAGE_KEY=Cookie: sid=hunter2", "hunter2"],
  ["API_KEY: Authorization: Basic hunter2", "hunter2"],
  ["API_TOKEN=Cookie: sid=hunter2; theme=dark", "hunter2"],
  ["COSMOS_PRIMARY_KEY=cookie=x hunter2", "hunter2"],
  ["API_KEY=curl -u admin:hunter2 https://x", "hunter2"],
];

/**
 * Ce que #891 laisse passer : ni masqué ni refusé, avant comme après. Un élément nommé comme un
 * secret mais vide, fermé sur lui-même ou fait d'une forme permise, un élément qui ne nomme pas de
 * secret, un nom qui n'en est pas un (`PasswordPolicy`, un titre avec des espaces), un champ de
 * formulaire sans valeur, une substitution collée sans secret.
 */
export const SANS_SECRET_891 = [
  '<property name="hibernate.connection.username">app</property>',
  '<property name="hibernate.connection.password">${DB_PASSWORD}</property>',
  '<property name="hibernate.connection.password"></property>',
  '<property name="hibernate.connection.password"/>',
  '<add key="DbPassword" value="" />',
  '<add key="DbPassword" value="${DB_PASSWORD}" />',
  '<add key="DbPassword" value="$DB_PASSWORD" />',
  '<add key="PageSize" value="20" />',
  '<add key="PasswordPolicy" value="strict" />',
  '<add name="max_tokens" value="1024"/>',
  "<key>PasswordPolicy</key><string>strict</string>",
  "<key>CFBundleName</key><string>App</string>",
  "<key>SavePassword</key><true/>",
  "<key>Password</key><string></string>",
  "<name>dfs.replication</name><value>3</value>",
  "<name>Token Service</name><description>Issues tokens</description>",
  '<input type="password" name="password">',
  '<input type="password" name="password" value="">',
  '<label for="password">Password</label>',
  '<input name="password" value="{{ password }}">',
  '<input type="hidden" name="csrf_token" value="{{ csrf_token() }}">',
  "<key>APIKey</key><string>$(API_KEY)</string>",
  '<add key="DbPassword" value="$(DbPassword)" />',
  "<parameter><name>password</name><type>java.lang.String</type></parameter>",
  '<parameter name="password"><description>The password</description></parameter>',
  '<property name="password"><ref bean="pwd"/></property>',
  "<key>Forgot password</key><string>Mot de passe oublié ?</string>",
  '<data name="Forgot password"><value>Mot de passe oublié</value></data>',
  'curl -u "$(cat f)$(cat g)" https://api.example.org',
  'echo "$(date)$(hostname)"',
  "ssh -p 2222 $(cat hote)$(cat domaine)",
  "max_tokens=1024",
  "next_page_token=abc",
  "passengers=4",
  "bypass=true",
] as const;
