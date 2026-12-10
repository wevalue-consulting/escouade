// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
// biome-ignore-all lint/suspicious/noTemplateCurlyInString: des commandes telles que le collègue IA les écrit, pas des gabarits.
/**
 * Escouade (#869) : les formes que le masque des secrets laissait encore lisibles après #844,
 * relevées sur l'issue 869, ses commentaires et les revues de la PR 864. Chaque texte porte un
 * secret, écrit tel qu'il est : le masque doit le cacher en entier, au registre comme sur la carte,
 * et le refus avant la carte doit le voir.
 */
import type { SecretDansUnTexte } from "./corpus-secrets-844";

export const CORPUS_SECRETS_869: Record<string, readonly SecretDansUnTexte[]> =
  {
    // Une option longue à un seul tiret, Java ou PowerShell.
    tiret: [
      ["java -jar outil.jar -password hunter2", "hunter2"],
      ["New-LocalUser -Name bob -Password hunter2", "hunter2"],
      ["Connect-Service -Token zz869abc", "zz869abc"],
      ["Connect-Service -ApiKey zz869abc", "zz869abc"],
      ["plink -ssh -pw hunter2 admin@hote", "hunter2"],
      [
        "New-LocalUser -Name bob -Password (ConvertTo-SecureString 'hunter2' -AsPlainText -Force)",
        "hunter2",
      ],
    ],
    // Une commande écrite pour Windows.
    exe: [
      ["curl.exe -u admin:hunter2 https://api.example.org", "hunter2"],
      [
        "C:\\Windows\\System32\\curl.exe -u admin:hunter2 https://api.example.org",
        "hunter2",
      ],
      ["CURL.EXE --user admin:hunter2 https://api.example.org", "hunter2"],
      ["mysql.exe -u root -phunter2 base", "hunter2"],
    ],
    // L'option de mot de passe d'un outil.
    outils: [
      ["ldapsearch -x -D cn=admin,dc=x -w hunter2 -b dc=x", "hunter2"],
      ["ldapmodify -D cn=admin -whunter2 -f f.ldif", "hunter2"],
      ["sqlcmd -S db -U sa -P hunter2 -Q 'select 1'", "hunter2"],
      ["bcp base.dbo.t out f.dat -S db -U sa -P hunter2", "hunter2"],
      ["keytool -list -keystore k.jks -storepass hunter2", "hunter2"],
      [
        "keytool -importkeystore -srckeystore a.p12 -srcstorepass hunter2 -destkeystore b.jks",
        "hunter2",
      ],
      ["jarsigner -keystore k.jks -keypass hunter2 app.jar cle", "hunter2"],
      ["twine upload -u __token__ -p zz869abc dist/*", "zz869abc"],
      ["zip -P hunter2 archive.zip fichier", "hunter2"],
    ],
    // Un élément XML nommé comme un secret.
    xml: [
      ["<password>hunter2</password>", "hunter2"],
      [
        "<settings><servers><server><id>depot</id><username>admin</username><password>hunter2</password></server></servers></settings>",
        "hunter2",
      ],
      ["<password>\n  hunter2\n</password>", "hunter2"],
      ['<password encrypted="false">hunter2</password>', "hunter2"],
      ["<password><![CDATA[hun<ter2]]></password>", "hun<ter2"],
      ["<password><![CDATA[<token>zz869abc</token>", "zz869abc"],
      ["<password><![CDATA[<token>zz869abc</token>]]></pass>", "zz869abc"],
      ["<api-key>zz869abc</api-key>", "zz869abc"],
    ],
    // Le nom d'une variable d'environnement, d'un éditeur, en `_KEY`.
    cles: [
      ["STRIPE_KEY=zz869abcdef", "zz869abcdef"],
      ["export MAILGUN_KEY=zz869abc", "zz869abc"],
      ['SENDGRID_KEY: "zz869abc"', "zz869abc"],
      // Une clé de stockage, primaire ou de requête, mais d'un service (revue de la PR 889).
      ["AZURE_STORAGE_KEY=Zz869abcDEF==", "Zz869abcDEF=="],
      ["COSMOS_PRIMARY_KEY=Zz869abcDEF==", "Zz869abcDEF=="],
      ["AZURE_SEARCH_QUERY_KEY=zz869abc", "zz869abc"],
    ],
    // Des mots entre le nom et le verbe, ou le `:`.
    phrases: [
      ["le mot de passe de admin est hunter2", "hunter2"],
      ["le mot de passe d'admin est hunter2", "hunter2"],
      // Un secret qui s'écrit comme un verbe : `est` n'est pas un complément.
      ["Le mot de passe est Sera", "Sera"],
      ["Le mot de passe du compte root est hunter2.", "hunter2"],
      ["le mot de passe de l'utilisateur admin est hunter2", "hunter2"],
      ["Le mot de passe Wi-Fi est hunter2", "hunter2"],
      ["Mot de passe provisoire : hunter2", "hunter2"],
      ["the password for admin is hunter2", "hunter2"],
      ["The password for the admin account is hunter2", "hunter2"],
      ["The password for your account: hunter2", "hunter2"],
      ["the API key for production is zz869abc", "zz869abc"],
    ],
    // Un commentaire sur sa ligne, avant le repli.
    commentaire: [
      [
        'const token = process.env.TOKEN\n  /* repli */\n  || "zz869abc";',
        "zz869abc",
      ],
      [
        'const token = process.env.TOKEN\n  /* a */\n  /* b */\n  ?? "zz869abc";',
        "zz869abc",
      ],
    ],
    // Un en-tête dont le secret est une liste de paramètres.
    digest: [
      [
        'Authorization: Digest username="admin", realm="r", nonce="n", uri="/", response="zz869abc", opaque="o"',
        "zz869abc",
      ],
      [
        'curl -H \'Authorization: Digest username="admin", response="zz869abc"\' https://api.example.org',
        "zz869abc",
      ],
      [
        "Authorization: AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20261209/eu-west-3/s3/aws4_request, SignedHeaders=host, Signature=zz869abc",
        "zz869abc",
      ],
    ],
    // Un cookie nommé `cookie`, ou dont le nom finit par `-cookie`, après un `;`.
    cookies: [
      [
        'curl -H "Cookie: session=$SESSION; cookie=hunter2" https://example.org',
        "hunter2",
      ],
      ["Cookie: _ga=1; auth-cookie=hunter2", "hunter2"],
      ["Cookie: a=$A; set-cookie=hunter2", "hunter2"],
    ],
    // Un `cookie` sans `=`, puis l'en-tête `Authorization` sur la même ligne : la valeur du cookie
    // s'arrête à l'en-tête suivant, qui se lit à son tour (revue de la PR 889).
    apresUnCookie: [
      ["Cookie: theme Authorization: Basic hunter2", "hunter2"],
      [
        "app.use(session({ cookie: { secure: true }, headers: { Authorization: 'Basic hunter2' } }))",
        "hunter2",
      ],
      [
        'fetch(u, { credentials: "include", cookie: jar, headers: { Authorization: "Basic hunter2" } })',
        "hunter2",
      ],
    ],
    // Une valeur faite d'une commande, collée ou non à son option.
    substitutions: [
      [
        'curl --user="$(op read x --password hunter2)" https://api.example.org',
        "hunter2",
      ],
      ["curl -u$(cat f; mysql -phunter2) https://api.example.org", "hunter2"],
      ["curl -u$(mysql -phunter2) https://api.example.org", "hunter2"],
      ["curl -u `mysql -phunter2` https://api.example.org", "hunter2"],
      [
        "curl -u$(cat f; echo) -b session=hunter2 https://example.org",
        "hunter2",
      ],
      [
        "curl -u$(curl -u$(op read x --password hunter2)) https://api.example.org",
        "hunter2",
      ],
    ],
  };

/**
 * Ce que #869 laisse passer : ni masqué ni refusé, avant comme après. Une forme permise dans un
 * élément XML, un exemple à remplir, une clé de données, une phrase ordinaire, une option qui ne
 * prend pas de secret ou qui n'en prend un que pour une autre commande, une valeur faite d'une
 * commande sans secret.
 */
export const SANS_SECRET_869 = [
  "<password>${env.MAVEN_PASSWORD}</password>",
  "<password>$DB_PASSWORD</password>",
  "<password></password>",
  "<password/>",
  "Enter your <password> here",
  "<passwordPolicy>strict</passwordPolicy>",
  "<maxTokens>1024</maxTokens>",
  "PRIMARY_KEY=id",
  "PUBLIC_KEY=ssh-ed25519",
  "CACHE_KEY=user",
  'export const SKIN_STORAGE_KEY = "openbot-skin";',
  'const TASKS_VIEW_STORAGE_KEY = "openbot-tasks-view";',
  'export const NOTIFY_PROMPT_KEY = "openbot-notify-prompt";',
  'const QUERY_KEY = ["bots"];',
  "STORAGE_KEY=app-state",
  "Connect-Service -Token $env:API_TOKEN",
  "New-LocalUser -Name bob -Password $Env:UserPass -Verbose",
  "$password = $env:DB_PASSWORD",
  "AWS_KMS_KEY_ID=arn:aws:kms:x",
  "The password policy is strict.",
  "The password for your account is incorrect.",
  "The secret to success is persistence.",
  "Mot de passe oublié : cliquez ici.",
  "Le mot de passe de votre compte est expiré.",
  "Le jeton JWT est signé avec RS256.",
  'curl -u "$(cat identifiants)" https://api.example.org',
  'curl -H "Cookie: session=$SESSION; cookie=$COOKIE; theme=$THEME" https://example.org',
  "ssh -p 2222 admin@hote",
  "curl -w '%{http_code}' https://api.example.org",
  "mysql -P 3306 -u root -p base",
  "zip -r archive.zip dossier",
  "ldapsearch -x -W -D cn=admin -b dc=x",
  "New-LocalUser -Name bob -NoPassword",
  "java -jar outil.jar -passwordFile pw.txt",
  "Authorization: Digest $DIGEST",
  'headers = {"Authorization": "Digest " + parametres}',
  "max_tokens=1024",
  "next_page_token=abc",
  "passengers=4",
  "bypass=true",
] as const;
