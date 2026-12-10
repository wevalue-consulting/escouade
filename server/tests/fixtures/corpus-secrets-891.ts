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
    // La revue de la PR 896 : des substitutions imbriquées dans une valeur relue, dans une
    // affectation ou entre accents graves, que `main` masquait et refusait. Les quatre premiers
    // sont ceux de la revue.
    imbriqueesRevue896: [
      [
        'R=$(curl -s -u "$(curl -s -b session=hunter2 https://vault/creds)" https://api)',
        "hunter2",
      ],
      [
        'R=$(curl -s -u "$(redis-cli -a hunter2 get creds:api)" https://api)',
        "hunter2",
      ],
      [
        'U=$(curl -b "$(curl -u `sshpass -p hunter2 ssh h cat u` https://login)" https://api)',
        "hunter2",
      ],
      [
        'curl -u "$(sshpass -p "$(bash -c "redis-cli -a hunter2 get k")" ssh h)" https://x',
        "hunter2",
      ],
      // Une valeur dont la lecture coupe une substitution, hors d'une valeur relue.
      [
        'R=$(mysql -u root -p"`bash -c "ldapsearch -x -w hunter2 -b dc=x"`" -e q)',
        "hunter2",
      ],
      // Une valeur collée à sa substitution, imbriquée sous deux autres.
      [
        'x="$(curl -b "admin:$(curl -u "$(mysql -u root -p"$(cat f)"hunter2 -e q)x" https://x)" https://x)"',
        "hunter2",
      ],
      // Du texte collé à la substitution d'une valeur relue, quand elle porte un secret.
      [
        'curl -b "$(mysql -u root -phunter2 -e q):zz891abc" https://x',
        "zz891abc",
      ],
      [
        'R=$(curl -b "`curl -b "$(redis-cli -a hunter2 get k)zz891abc" https://x`" https://x)',
        "zz891abc",
      ],
      [
        'curl -b "$(curl -b "$(mysql -phunter2)y" https://x):zz891abc" https://x',
        "zz891abc",
      ],
    ],
    // La revue de la PR 896 : la valeur d'un en-tête ou d'un nom qui ouvre une substitution, coupée
    // par ses espaces ou ses guillemets. Le masque prenait `$(echo`, et le secret de la commande
    // restait lisible ; la valeur qui la porte perdait sa parenthèse, et ce qui la suit aussi.
    substitutionsEnValeur: [
      [
        'curl -H "Authorization: Basic $(echo -n admin:hunter2 | base64)" https://x',
        "hunter2",
      ],
      ['export DB_PASSWORD="$(bash -c "echo hunter2")"', "hunter2"],
      [
        'curl -b "$(curl -H "Authorization: Basic $(cat f)" https://x)zz891abc" https://x',
        "zz891abc",
      ],
    ],
    // La revue de la PR 896 : une balise dont les attributs vont à la ligne, comme une
    // transformation de `Web.config`.
    attributsALaLigne: [
      [
        '<add key="DbPassword" value="hunter2"\n     xdt:Transform="SetAttributes" xdt:Locator="Match(key)"/>',
        "hunter2",
      ],
      [
        '<property name="hibernate.connection.password"\n          value="hunter2"/>',
        "hunter2",
      ],
      [
        '<setting name="Password"\n         serializeAs="String"><value>hunter2</value></setting>',
        "hunter2",
      ],
      ['<add\n  key="DbPassword"\n  value="hunter2" />', "hunter2"],
      ['<add key="DbPassword"\r\n     value="hunter2" />', "hunter2"],
      [
        '<setting name="Password" serializeAs="String"><value\n  xml:space="preserve">hunter2</value></setting>',
        "hunter2",
      ],
    ],
    // La seconde revue de la PR 896 : un élément XML écrit après une commande dont la valeur entre
    // guillemets porte une substitution, qui ouvre ses propres chaînes (`"$VT"`) ou colle du texte
    // à sa `)`. Le masque lisait le guillemet de la substitution comme la fin de la chaîne de
    // l'option, et la chaîne restée ouverte mangeait les lignes suivantes : l'élément XML qui les
    // suivait passait en clair au registre, alors que `main` le masquait.
    xmlApresUneSubstitution: [
      [
        'curl -s -u "$(VAULT_TOKEN="$VT" vault read -field=user secret/app)" https://x\ncat > cfg.xml <<EOF\n<property name="hibernate.connection.password"\n value="hunter2"/>\nEOF',
        "hunter2",
      ],
      [
        'curl -s --user="$(VAULT_TOKEN="$VT" vault read -field=user secret/app)" https://x\n<property name="hibernate.connection.password"\n value="hunter2"/>',
        "hunter2",
      ],
      [
        'curl --user="$(PGPASSWORD="$PW" psql -tAc \'select 1\')" https://x\n<setting name="Password"\n serializeAs="String"><value>hunter2</value></setting>',
        "hunter2",
      ],
      [
        'PGPASSWORD="$PW" psql -h db -c \'select 1\'\n<property name="hibernate.connection.password"\n value="hunter2"/>',
        "hunter2",
      ],
      [
        'mysql -u root -p"$(VAULT_TOKEN="$VT" vault read -field=p s)" -e q\n<property name="hibernate.connection.password"\n value="hunter2"/>',
        "hunter2",
      ],
      [
        'sshpass -p "$(VAULT_TOKEN="$VT" vault read -field=p s)" ssh h\n<property name="hibernate.connection.password"\n value="hunter2"/>',
        "hunter2",
      ],
      [
        'curl -b "$(VAULT_TOKEN="$VT" vault read -field=c s)" https://x\n<property name="hibernate.connection.password"\n value="hunter2"/>',
        "hunter2",
      ],
      [
        'curl -u "admin:$(VAULT_TOKEN="$VT" vault read -field=p s)" https://x\n<property name="hibernate.connection.password"\n value="hunter2"/>',
        "hunter2",
      ],
      [
        'curl -u "$(echo $(cat f) VAULT_TOKEN="$VT" vault read x)" https://x\n<property name="hibernate.connection.password"\n value="hunter2"/>',
        "hunter2",
      ],
      [
        'curl -u "$(docker login --password=x9Y8 r)"x https://x\n<property name="hibernate.connection.password"\n value="hunter2"/>',
        "hunter2",
      ],
      [
        'curl -u "$(docker login --password=x9Y8 r)"x https://x\n<property name="hibernate.connection.password"\n value="hunter2"/>',
        "x9Y8",
      ],
      [
        'curl -u "$(cat f)$(docker login --password=x9Y8 r)"x https://x\n<property name="hibernate.connection.password"\n value="hunter2"/>',
        "hunter2",
      ],
      [
        'echo "a\ncurl -u "$(docker login --password=x9Y8 r)"x https://x\n<property name="hibernate.connection.password"\n value="hunter2"/>',
        "hunter2",
      ],
      ['curl -d "password=abc)hunter2"x https://x', "hunter2"],
      // Un jeton qui ouvre une substitution, dans un compte : le masque prenait `$(cat`, et la `)`
      // restée seule fermait la substitution qui porte l'en-tête.
      [
        'curl -u "$(curl -H "Authorization: Bearer $(cat t)" https://api/me | jq -r .login):hunter2" https://api',
        "hunter2",
      ],
      // Une valeur d'option jamais fermée, mais permise sur sa ligne : la lecture reprend à la ligne
      // suivante, au lieu de sauter la suite du texte.
      [
        "U=`op read x --password $PASS`\ncurl -u admin:hunter2 https://x",
        "hunter2",
      ],
      [
        'op read x --password "$X`"\ncurl -u admin:hunter2 https://x',
        "hunter2",
      ],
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
 * Les faux positifs de #891 relevés par la revue de la PR 896 : un élément nommé comme un secret
 * dont la valeur n'en est pas un. Un texte d'interface d'Android ou d'un `.resx` (« Mot de passe
 * oublié ? »), un jeton de remplacement d'un déploiement (`#{DbPassword}#`, `__DbPassword__`,
 * `%DB_PASSWORD%`), une expression de Spring, un réglage dont le nom contient `Token` ou `password`.
 * Ils restent masqués et refusés : dans le doute, on masque, et la plupart ne se distinguent d'un
 * mot de passe que par leur sens.
 */
export const FAUX_POSITIFS_891 = [
  '<string name="prompt_password">Password</string>',
  '<string name="invalid_password">Password is too short</string>',
  '<string name="password_hint">Password</string>',
  '<string name="forgot_password">Forgot password?</string>',
  '<string name="label_api_key">API key</string>',
  '<data name="ForgotPassword" xml:space="preserve"><value>Forgot your password?</value></data>',
  '<add key="DbPassword" value="#{DbPassword}#" />',
  '<add key="DbPassword" value="__DbPassword__" />',
  '<add key="DbPassword" value="%DB_PASSWORD%" />',
  '<property name="password" value="#{systemProperties[\'db.password\']}"/>',
  '<add key="TokenExpiryMinutes" value="60"/>',
  '<param name="passwordEncoder" value="bcrypt"/>',
] as const;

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
  'curl -u "$(whoami)@corp" https://api.example.org',
  'curl -b "$(cat jar).txt" https://api.example.org',
  'echo "$(date)$(hostname)"',
  "ssh -p 2222 $(cat hote)$(cat domaine)",
  "max_tokens=1024",
  "next_page_token=abc",
  "passengers=4",
  "bypass=true",
] as const;
