// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#483, suite de #232, #721, #794 et #800) : le repérage d'un secret que la carte de
 * validation masque (`approvalPreview`, `maskSecretsInText` et `hidesSecret` dans `types.ts`).
 *
 * Ce que la carte masque est refusé avant elle, quelle que soit la règle : un envoi reconnu, une
 * frappe, une adresse ou une commande de l'ordinateur d'un collègue IA, une commande dans un dossier
 * de l'agent. Le registre garde le même texte masqué. Un faux positif ne cache donc pas seulement un
 * bout de la carte : il bloque l'action, sans recours. Ce module laisse passer des formes permises,
 * listées, et garde le masque d'avant pour tout le reste : un vrai secret masqué et refusé avant
 * #483 le reste (revues de la PR 842).
 *
 * - **Un nom connu qui contient un mot de secret sans en nommer un** ({@link NOMS_SANS_SECRET}) :
 *   `passengers`, le champ `bypass`, `max_tokens`, `next_page_token`, `$skiptoken`, et `pageToken`
 *   dans la requête d'une adresse. Il vaut pour le nom entier, lu mot par mot quelle que soit son
 *   écriture (`nextPageToken`, `--next-page-token`). Un mot de plus en fait un autre nom, qui reste
 *   un secret (`fb_page_token`, `x-vercel-protection-bypass`, `bypass_code`, `passage_key`), de même
 *   qu'un nom tout en capitales, celui d'une variable d'environnement (`PAGE_TOKEN`, `SYNC_TOKEN`).
 * - **Une valeur qui ne porte qu'un nom ou du code** ({@link restesSansSecret}) : tout le reste
 *   de la ligne, depuis la valeur, entre dans une grammaire courte. C'est une forme permise, puis
 *   seulement des guillemets, `;`, `,`, `)`, `]`, `}` et des espaces. Les formes permises :
 *   - une variable (`$API_TOKEN`, `${DB_PASSWORD}`, `${DB_PASSWORD:-}`, `{token}`) ;
 *   - un membre d'une racine de code qui nomme un secret (`req.query.token`) ;
 *   - un appel ou un indice dont l'argument est un nom en capitales entre guillemets, ou rien
 *     (`os.environ.get("API_KEY")`, `getpass.getpass()`) ;
 *   - un type ou une valeur du langage, avant ou après le `=` d'une déclaration typée
 *     (`password: str | None = None`) ;
 *   - rien (`grep -rn config/ -e "password="`).
 *   Tout autre signe sur la ligne fait retomber sur le masque d'avant : un opérateur, un littéral,
 *   `{`, un commentaire, `\`. Il en va de même quand la ligne suivante la continue en commençant
 *   par un opérateur, `if` ou `else` ({@link DEBUT_QUI_CONTINUE}). Après `Bearer`, la forme permise
 *   est sur la même ligne.
 * - **Le port d'une adresse** : `http://vault-token:8200/` n'est pas `token:8200`.
 *
 * `bearer` dans une phrase (`fix bearer handling`) reste refusé, comme avant #483 : tout ce qui
 * suit `Bearer`, quelle que soit son écriture, est un jeton (quatrième revue de la PR 842).
 *
 * Ce qui reste un secret, même proche : `Authorization: Bearer abc`, `token=abc`, `api_key=…` dans
 * une commande `curl`, `export X_TOKEN=abc`, `password=$Summer2024` (une variable n'est écrite qu'en
 * capitales, sans chiffre), `${TOKEN:-abc}` (une valeur par défaut), `os.getenv("TOKEN", "abc")`,
 * `getpass("abc1")`, `Hello()`, `password=Top.Secret` (un membre hors d'une racine de code),
 * `api_key: str | None = "abc"`, `process.env.TOKEN || "abc"`, `ENV.fetch("TOKEN") { "abc" }`,
 * `const pageToken = 'abc';`, `token ??= "abc"` (une affectation composée se lit comme `=`).
 *
 * Escouade (#844) : les trous du masque, antérieurs à #483. Règle du pilote : dans le doute, on
 * masque et on refuse. Un passage ({@link unPassage}) lit le nom mot par mot ({@link nomDeSecret}),
 * d'autres séparateurs ({@link NOM_PUIS_SEPARATEUR}), la valeur entière ({@link finDuMasque} : une
 * chaîne, un appel, un bloc YAML, un repli, un commentaire), `Bearer` sous d'autres écritures, puis
 * les en-têtes, les options, les adresses, les phrases et les jetons d'une forme connue. Ce qui
 * n'a que la forme d'un secret passe toujours, comme depuis #483.
 *
 * Escouade (#869) : les formes que #844 laissait lisibles. Une option à un seul tiret
 * (`-password …`, `-Password …`), le nom d'une commande sans son dossier ni `.exe`
 * ({@link nomDeCommande}), l'option de mot de passe de LDAP, `sqlcmd`, `zip` et `twine`, une
 * valeur d'option faite d'une commande, relue depuis elle, un élément XML
 * ({@link masquerLesBalises}), un nom en capitales en `_KEY`, une phrase dont le nom a un
 * complément ({@link COMPLEMENT}), un commentaire `/* … *\/` avant un repli, la liste de
 * paramètres d'un en-tête `Digest` ({@link finDesParametres}) et un cookie nommé `cookie`
 * ({@link nomDUnCookie}). Chaque règle avance son curseur sans relire ce qu'elle a lu.
 *
 * Escouade (#891) : les formes que #869 laissait lisibles. Une valeur imbriquée dans une
 * substitution relue, jugée en entier avant que ses mots se relisent (`sshpass -p "$(cat pfx)…"`),
 * une seconde substitution collée dans le même mot (`"$(cat f)$(mysql -p…)"`,
 * {@link nomDeCommande}), une valeur d'option faite du nom d'une commande, dont les options se
 * lisent (`plink -pw curl -u admin:…`), et un élément XML nommé ailleurs que par sa balise : par un
 * attribut (`<property name="hibernate.connection.password">`, `<add key="DbPassword" value="…"/>`)
 * ou par l'élément qui le précède (`<key>Password</key><string>…</string>` d'une plist,
 * {@link lireLesAttributs}, {@link elementApresUnNom}).
 *
 * Escouade (#891, revue de la PR 896) : des substitutions imbriquées que `main` masquait. Une valeur
 * que ses guillemets ou ses espaces coupent dans une substitution va jusqu'à la fin de celle-ci,
 * dans une option, un en-tête ou après un nom ({@link finDeLaSubstitution}) ; un compte qui porte
 * une commande avant son `:` se masque en entier ; un accent grave se relit comme `$(` ; une valeur
 * qui colle du texte à sa substitution se masque en entier quand un secret y est masqué
 * ({@link colleASaSubstitution}) ; une balise peut aller à la ligne entre ses attributs.
 *
 * Escouade (#907) : un nom de secret entre guillemets échappés, dans une chaîne d'un argument de
 * n'importe quelle commande : le corps JSON de `curl -d "{\"password\":\"…\"}"`, de `--data-raw`,
 * de `wget --post-data`, d'`Invoke-RestMethod -Body "{`"password`":`"…`"}"`, un JSON doublement
 * échappé (`\\\"`), un en-tête (`\"Authorization\":\"Basic …\"`, `\"Cookie\":\"…\"`, et les
 * guillemets doublés `""Authorization"":""…""` de PowerShell) et un attribut XML
 * (`<add key=\"DbPassword\" value=\"…\"/>`). Le guillemet échappé cachait la fin du nom. La valeur
 * entre guillemets échappés va jusqu'au même guillemet, échappé de même ({@link fermantEchappe}).
 * Ce masque passe le dernier ({@link masquerLesGuillemetsEchappes}), et seulement sur un texte que
 * les autres, qui le lisent comme avant, laissent tel quel ({@link stable}) : il ne fait qu'ajouter
 * des masques au texte qu'ils rendaient.
 *
 * Escouade (#928) : trois formes qui n'ont pas de nom de secret devant elles, ou pas de
 * séparateur. Un nom de mot de passe suivi de sa valeur après un blanc (« MDP hunter2-Secret »,
 * `PASSWORD 'hunter2'`, {@link masquerApresUnBlanc}), une clé secrète d'AWS nue
 * ({@link masquerLesClesNues}) et un numéro de carte de paiement à la clé de Luhn juste
 * ({@link masquerLesCartes}). Ils ne lisent qu'un texte que les masques d'avant laissent tel quel
 * ({@link masquerLesFormesNues}, {@link stable}) : le texte de `main` est atteint d'abord, et ils
 * n'y ajoutent que des `[private value]` (revue de la PR 1545).
 *
 * Le masque est idempotent par construction (#818) : il se repasse jusqu'à ce que le texte ne
 * change plus ({@link masquerLesSecrets}). Il reste linéaire. Le masque du registre et le refus
 * avant la carte lisent ce même repérage.
 */

/** Un repérage qui se lit comme une expression : `SECRET_DANS_UN_NOM.test(nom)`. */
type Repere = { test(nom: string): boolean };

/**
 * Ce que contient le nom d'un champ qui porte un secret (`approvalPreview`, `types.ts`). Depuis
 * #844, aussi `mdp`, `jeton`, et un nom de secret lu mot par mot ({@link nomDeSecret}) :
 * `api_key`, `apiKey`, `private_key`, `AWS_SECRET_ACCESS_KEY`, `pwd`.
 */
export const SECRET_DANS_UN_NOM: Repere = {
  test: (nom) =>
    /pass|secret|token|authorization|cookie|credential|mdp|jeton/i.test(nom) ||
    nomDeSecret(nom),
};

/**
 * Ce qui fait du nom devant `=` ou `:`, dans un texte, celui d'un secret ({@link masquerApresUnNom}) :
 * il finit par un mot de secret, comme avant #483, ou il en porte un mot par mot ({@link nomDeSecret},
 * #844).
 */
const SECRET_DEVANT_UNE_VALEUR: Repere = {
  test: (nom) =>
    /(?:password|token|secret|api[_-]?key)$/i.test(nom) || nomDeSecret(nom),
};

/**
 * Les mots qui finissent un mot de secret : `password`, `PGPASSWORD`, `githubtoken`, `apikey`, et,
 * depuis #869, `storepass` et `keypass` de `keytool` et `jarsigner` (`-storepass`, `-srckeypass`).
 */
const FIN_D_UN_MOT_DE_SECRET =
  /(?:password|passwd|token|secret|apikey|storepass|keypass)$/;
/** Les mots de secret courts, français ou collés : `pwd`, `DB_PASS`, `mot_de_passe`, `mdp`. */
const MOTS_DE_SECRET = new Set([
  "pwd",
  "pw",
  "pass",
  "passe",
  "passphrase",
  "passcode",
  "mdp",
  "jeton",
  "accesskey",
  "secretkey",
  "privatekey",
]);
/**
 * Les mots qui font de `key` une clé secrète : `api_key`, `AWS_SECRET_ACCESS_KEY`, `private_key`,
 * `APP_KEY`. Seul, `key` nomme le plus souvent une clé de données (`primary_key`, `cache_key`,
 * `queryKey`, `rowKey`), et ne compte pas.
 */
const AVANT_KEY = new Set([
  "api",
  "access",
  "secret",
  "private",
  "signing",
  "encryption",
  "decryption",
  "master",
  "license",
  "licence",
  "account",
  "subscription",
  "consumer",
  "app",
  "auth",
  "hmac",
  "jwt",
  "webhook",
  "write",
  "admin",
  "service",
]);
/**
 * Les derniers mots d'un nom qui disent ce qu'est un secret sans le porter : `token_type`,
 * `secretName`, `secretKeyRef`, `token_url`, `POSTGRES_PASSWORD_FILE`, `--password-stdin`,
 * `AUTH_PASSWORD_VALIDATORS`, `token_expires_in`.
 */
const MOTS_SUR_UN_SECRET = new Set(
  `name names ref refs type types kind url urls uri uris endpoint endpoints path paths file files
  dir length len count size limit min max ttl timeout expiry expires expiration lifetime at in policy
  policies validators hashers header headers field fields label placeholder prompt stdin env arn
  version store manager provider scope scopes audience issuer algorithm format mode enabled required
  command cmd regex pattern prefix location fd`.split(/\s+/),
);

/**
 * Escouade (#869) : les mots qui font d'un nom en capitales fini par `_KEY` une clé de données, pas
 * une clé secrète : `PRIMARY_KEY`, `PUBLIC_KEY`, `CACHE_KEY`, `PARTITION_KEY`, et les constantes
 * du code d'une interface (`SKIN_STORAGE_KEY = "openbot-skin"`, `NOTIFY_PROMPT_KEY`,
 * `QUERY_KEY = ["bots"]`, revue de la PR 889).
 */
const AVANT_UNE_CLE_DE_DONNEES = new Set([
  "public",
  "publishable",
  "primary",
  "foreign",
  "cache",
  "sort",
  "partition",
  "hash",
  "range",
  "routing",
  "idempotency",
  "storage",
  "query",
  "prompt",
]);
/**
 * Les mots d'un service dont ces clés-là sont secrètes : la clé d'un compte de stockage d'Azure
 * (`AZURE_STORAGE_KEY`), la clé primaire de Cosmos DB (`COSMOS_PRIMARY_KEY`), la clé de requête
 * d'Azure AI Search (`SEARCH_QUERY_KEY`). Dans un nom, ils en refont une clé secrète.
 */
const MOTS_D_UN_SERVICE = new Set(["azure", "cosmos", "search"]);

/** Vrai quand le mot avant `key`, le `i`-ième, en fait une clé de données ({@link AVANT_UNE_CLE_DE_DONNEES}). */
function cleDeDonnees(mots: readonly string[], i: number): boolean {
  return (
    AVANT_UNE_CLE_DE_DONNEES.has(mots[i - 1] ?? "") &&
    !mots.some((mot) => MOTS_D_UN_SERVICE.has(mot))
  );
}

/**
 * Escouade (#844) : vrai quand ce nom, lu mot par mot ({@link motsDuNom}), porte un mot de secret,
 * même quand ce n'est pas son dernier mot, ou que le nom est court : `AWS_SECRET_ACCESS_KEY`,
 * `aws_secret_access_key`, `access_key`, `private_key`, `passwd`, `pwd`, `DB_PASS`,
 * `password_confirmation`, `DB_PASSWORD_PROD`. Un mot de secret : un mot qui finit par `password`,
 * `passwd`, `token`, `secret` ou `apikey`, un mot court, français ou collé ({@link MOTS_DE_SECRET}),
 * ou `key` après un mot qui en fait une clé secrète ({@link AVANT_KEY}). Sauf quand le dernier mot
 * dit ce qu'est le secret sans le porter ({@link MOTS_SUR_UN_SECRET}) : `token_type`, `secretName`.
 * `max_tokens` n'en porte pas : `tokens` n'est pas `token`.
 *
 * Escouade (#869) : un nom tout en capitales, de plusieurs mots, qui finit par `_KEY` est celui
 * d'une variable d'environnement qui porte une clé, le plus souvent d'un éditeur (`STRIPE_KEY`,
 * `MAILGUN_KEY`) ; sauf une clé de données ({@link AVANT_UNE_CLE_DE_DONNEES} : `PRIMARY_KEY`).
 */
export function nomDeSecret(nom: string): boolean {
  // `PWD` et `OLDPWD` du shell sont des dossiers, pas des mots de passe.
  if (nom === "PWD" || nom === "OLDPWD") return false;
  const mots = motsDuNom(nom).split("_");
  if (mots.length > 1 && MOTS_SUR_UN_SECRET.has(mots.at(-1) ?? ""))
    return false;
  const capitales = !/[a-z]/.test(nom);
  return mots.some(
    (mot, i) =>
      FIN_D_UN_MOT_DE_SECRET.test(mot) ||
      MOTS_DE_SECRET.has(mot) ||
      (mot === "key" &&
        (AVANT_KEY.has(mots[i - 1] ?? "") ||
          (capitales &&
            i > 0 &&
            i === mots.length - 1 &&
            !cleDeDonnees(mots, i)))),
  );
}

/**
 * Les noms connus qui contiennent un mot de secret sans en nommer un. Chaque motif se lit sur le nom
 * entier, en minuscules, mot par mot ({@link motsDuNom}) : un mot de plus devant ou derrière
 * (`fb_page_token`, `x-vercel-protection-bypass`, `bypass_code`) en fait un autre nom, qui reste un
 * secret.
 */
const NOMS_SANS_SECRET = [
  // `pass` d'un voyageur, d'une boussole, d'un passage, et le champ `bypass` seul ; `secret` d'un secrétaire.
  "passengers?",
  "bypass",
  "compass",
  "passages?",
  "secretar(?:y|ies|iat)",
  // Un compte de jetons d'un modèle de langue, ou sa limite : un nombre.
  "(?:max(?:_new|_completion|_output)?|min|total|num|prompt|completion|input|output|cached|reasoning|budget)_?tokens",
  "tokens?_(?:count|limit|budget|usage|used)",
  // La page suivante ou précédente d'une liste, que l'application a donnée elle-même.
  "(?:next|prev|previous)_page_token",
  // `$skiptoken` de Microsoft Graph et de SharePoint ; `%24skiptoken` une fois le `$` encodé.
  "(?:24_)?skiptoken",
];
const SANS_SECRET = new RegExp(`^(?:${NOMS_SANS_SECRET.join("|")})$`);
/**
 * Les noms connus sous cette seule écriture : `pageToken`, la page suivante des API de Google, en
 * nom de champ ou dans la requête d'une adresse. `page_token` peut nommer le jeton d'une page
 * Facebook, et reste un secret ; dans du code, `pageToken` en est l'écriture en JavaScript
 * (`const pageToken = '…';`), et en reste un aussi (revue de la PR 842).
 */
const ECRITURES_SANS_SECRET = new Set(["pageToken"]);

/**
 * Les mots d'un nom, en minuscules, joints par `_` : `nextPageToken`, `next_page_token` et
 * `--next-page-token` donnent `next_page_token` ; `X-Amz-Security-Token` donne
 * `x_amz_security_token` ; `%24skiptoken` (un `$` encodé) donne `24_skiptoken`.
 */
export function motsDuNom(nom: string): string {
  return nom
    .replace(
      /(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])|(?<=[A-Za-z])(?=[0-9])|(?<=[0-9])(?=[A-Za-z])/g,
      "_",
    )
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .join("_");
}

/**
 * Vrai quand ce nom nomme un secret : il contient un mot de `secret`, et il n'est pas tout entier un
 * nom connu qui n'en nomme pas ({@link NOMS_SANS_SECRET}). Un nom tout en capitales est celui d'une
 * variable d'environnement, qui porte un secret : `PAGE_TOKEN` et `MAX_TOKENS` en restent un.
 * `ecritures` dit si les écritures connues ({@link ECRITURES_SANS_SECRET}) valent ici.
 */
export function nommeUnSecret(
  nom: string,
  secret: Repere,
  ecritures = true,
): boolean {
  if (!secret.test(nom)) return false;
  if (!/[a-z]/.test(nom)) return true;
  return !(
    (ecritures && ECRITURES_SANS_SECRET.has(nom)) ||
    SANS_SECRET.test(motsDuNom(nom))
  );
}

/** Le nom d'un appel ou d'un indice écrit comme du code : pointé (`getpass.getpass`), ou en minuscule (`getpass`). */
const NOM_DE_CODE = "(?:(?:[A-Za-z_]+\\.)+[A-Za-z_]+|[a-z_][A-Za-z_]*)";
/** Le nom d'une variable d'environnement entre guillemets : `"API_KEY"`, `'TOKEN'`. */
const NOM_EN_CAPITALES = `(?:"[A-Z_]+"|'[A-Z_]+')`;

/**
 * Les formes permises d'une valeur, sans chiffre : `$ABC123`, `{abc123}`, `getpass("abc1")` et
 * `Summer[2024]` restent des secrets.
 */
const FORMES_PERMISES = [
  // Une variable d'environnement, toujours en capitales : `$API_TOKEN`.
  "\\$[A-Z_]+",
  // Escouade (#869) : une variable d'environnement de PowerShell, `$env:API_TOKEN`, `$Env:Path`.
  "\\$[Ee][Nn][Vv]:[A-Za-z_]+",
  // Une variable du shell, vide si elle n'est pas définie : `${DB_PASSWORD:-}`.
  "\\$\\{[A-Z_]+:-\\}",
  // Une variable entre accolades, sans valeur par défaut : `${DB_PASSWORD}`, `${this.token}`, `{token}`.
  "\\$?\\{[A-Za-z_][A-Za-z_.]*\\}",
  // Un appel ou un indice dont l'argument est un nom en capitales entre guillemets, ou rien :
  // `os.environ.get("API_KEY")`, `os.environ['TOKEN']`, `getpass.getpass()`.
  `${NOM_DE_CODE}(?:\\(${NOM_EN_CAPITALES}?\\)|\\[${NOM_EN_CAPITALES}\\])+`,
  // Une valeur vide ou un booléen du langage.
  "(?:None|null|nil|undefined|true|false|True|False)",
];
/** Une valeur permise : une forme, entre guillemets ou non, ou une chaîne vide (`""`, `-e "password="`). */
const VALEUR_PERMISE = `(?:["'\`]?(?:${FORMES_PERMISES.join("|")})|["'\`])`;
/** Ce qui peut finir la ligne après une valeur permise : des espaces, des guillemets, `;`, `,`, `)`, `]`, `}`. */
const FIN_PERMISE = "[ \\t\\r\"'`;,)\\]}]*(?=\\n|$)";
/** Le reste de la ligne : une valeur permise, puis la fin permise. */
const RESTE_PERMIS = new RegExp(`${VALEUR_PERMISE}${FIN_PERMISE}`, "y");

/** Les racines d'un membre écrit comme du code : la requête, le processus, l'objet, les réglages. */
const RACINES_DE_CODE = [
  "req",
  "request",
  "process",
  "os",
  "self",
  "this",
  "settings",
  "config",
  "cfg",
  "conf",
  "env",
  "options",
  "opts",
  "args",
  "params",
  "props",
  "ctx",
  "context",
  "credentials",
  "secrets",
];
/** Le reste de la ligne : un membre d'une racine de code (`req.query.token`), puis la fin permise. */
const RESTE_MEMBRE = new RegExp(
  `(?:${RACINES_DE_CODE.join("|")})(?:\\.[A-Za-z_]+)*\\.([A-Za-z_]+)${FIN_PERMISE}`,
  "y",
);
/** Le dernier mot du nom d'un secret, entier : `token` de `GITHUB_TOKEN`, `key` de `api_key`. */
const MOT_DE_SECRET =
  /(?:^|_)(?:password|passwd|token|secret|key|cookie|credentials?|authorization)$/;

/** Un type, seul ou en union : `str`, `str | None`, `string | undefined`. */
const TYPE =
  "(?:string|str|String|number|int|bool|boolean|bytes|any|unknown|SecretStr|None|null|nil|undefined)";
const TYPES = `${TYPE}(?:[ \\t]*\\|[ \\t]*${TYPE})*`;
/**
 * Après `:`, le type d'une déclaration : seul jusqu'à la fin permise (`password: str`,
 * `token: string;`), ou suivi de son `=` et d'une valeur sur la même ligne, qui doit
 * entrer à son tour dans la grammaire (`api_key: str | None = None`).
 */
const TYPE_SEUL = new RegExp(`${TYPES}${FIN_PERMISE}`, "y");
const TYPE_PUIS_EGAL = new RegExp(`${TYPES}[ \\t]*=[ \\t]*`, "y");

/**
 * Des espaces en tête d'une ligne : toute espace d'Unicode (`\s`, sauf `\n`), U+0085, et tout
 * caractère invisible de la catégorie Cf (`\p{Cf}` : U+200B, U+2060, U+200C, U+200D, U+00AD, les
 * marques de direction…), qu'un éditeur ou un copier-coller y laisse et qui cacherait l'opérateur
 * qui suit (cinquième revue de la PR 842). Les expressions qui l'emploient portent le drapeau `u`.
 */
const ESPACES = "(?:[^\\S\\n]|\\u0085|\\p{Cf})*";
/**
 * Les lignes passées avant la suivante : lignes vides, et lignes de commentaire `# …` qui ne
 * portent aucune autre fin de ligne. Un retour chariot seul, U+0085, U+2028 ou U+2029 pourrait finir
 * le commentaire, et ce qui suit se lirait comme du code : la ligne n'est pas passée, et elle
 * continue la valeur ({@link DEBUT_QUI_CONTINUE}). Une ligne `//` n'est jamais passée : en Perl,
 * c'est l'opérateur « défini ou » (`my $token = get_token()` puis `// '…';`), et elle continue la
 * valeur, même quand c'est un commentaire JavaScript (cinquième revue de la PR 842).
 */
const LIGNES_SAUTEES = new RegExp(
  `\\n(?:${ESPACES}(?:#[^\\n\\r\\u0085\\u2028\\u2029]*)?\\r?(?:\\n|$))*${ESPACES}`,
  "uy",
);
/**
 * Une ligne qui en continue une autre, lignes passées comprises ({@link LIGNES_SAUTEES}) : elle
 * commence par un opérateur qui donne une valeur, `.` (sauf un chemin `./`, `../`), `?`, `|`, `&`,
 * `+`, `/*`, `//` (un commentaire, ou le « défini ou » de Perl), un `#` qui n'a pas pu être passé,
 * `or`, `and`, `if`, ou
 * `else` suivi d'autre chose que `:` ou un commentaire sur sa ligne (`else "…"`, `else("…")`).
 * Ainsi Prettier, Black, yapf ou un développeur coupent une expression : `  || "…"`,
 * `  .concat("…")`, `  ? process.env.TOKEN`, `  if "TOKEN" in os.environ else "…"`. Une ligne
 * `if …` qui suit la valeur fait donc refuser, même quand elle commence une autre instruction
 * (quatrième revue de la PR 842).
 */
const DEBUT_QUI_CONTINUE = new RegExp(
  `(?:[?|&+]|\\.(?!\\.?\\/)|\\/[*/]|#|(?:or|and|if)(?![A-Za-z0-9_])|else(?![A-Za-z0-9_])${ESPACES}[^\\s:#])`,
  "uy",
);

/**
 * Pour un texte : vrai quand la ligne qui finit à `fin` est continuée par une suivante
 * ({@link LIGNES_SAUTEES}, {@link DEBUT_QUI_CONTINUE}). Les lignes sautées sont gardées : une
 * fin dans ces lignes (un nom dans un commentaire) donne la même suivante, sans les relire, et le
 * masque reste linéaire.
 */
function lignesQuiContinuent(texte: string): (fin: number) => boolean {
  let depuis = 0;
  let jusqua = -1;
  let continuee = false;
  return (fin) => {
    if (fin < depuis || fin > jusqua) {
      depuis = fin;
      LIGNES_SAUTEES.lastIndex = fin;
      if (!LIGNES_SAUTEES.test(texte)) {
        jusqua = fin;
        continuee = false;
        return false;
      }
      jusqua = LIGNES_SAUTEES.lastIndex;
      DEBUT_QUI_CONTINUE.lastIndex = jusqua;
      continuee = DEBUT_QUI_CONTINUE.test(texte);
    }
    return continuee;
  };
}

/**
 * Vrai quand la ligne de `debut` ferme chacune de ses chaînes, lue d'un bout à l'autre : un
 * guillemet ouvre une chaîne, le même la ferme, et les autres n'y comptent pas (`"l'API"`). Un
 * guillemet ouvert et jamais fermé (`password="` suivi du secret à la ligne suivante, `"""`) fait
 * continuer la valeur sur la ligne d'après. Elle n'est lue que pour un reste permis, une fois par
 * ligne au plus pour chaque masque.
 */
function ligneFermee(texte: string, debut: number): boolean {
  let fin = texte.indexOf("\n", debut);
  if (fin === -1) fin = texte.length;
  let ouverte = "";
  for (let i = texte.lastIndexOf("\n", debut - 1) + 1; i < fin; i++) {
    const signe = texte.charAt(i);
    if (signe === ouverte) ouverte = "";
    else if (ouverte === "" && /["'`]/.test(signe)) ouverte = signe;
  }
  return ouverte === "";
}

/**
 * Pour un texte : la fin du reste de la ligne quand, depuis `debut`, il ne porte qu'un nom ou du
 * code. C'est une valeur permise ({@link FORMES_PERMISES}), un membre d'une racine de code dont le
 * dernier nom finit par un mot de secret entier, ou après `:` (`declaration`) un type
 * ({@link TYPE_SEUL}, {@link TYPE_PUIS_EGAL}) ; puis seulement la fin permise ({@link FIN_PERMISE}) ;
 * chaque chaîne de la ligne y est fermée ({@link ligneFermee}), et la ligne suivante ne la
 * continue pas ({@link lignesQuiContinuent}). Sinon -1, et le masque d'avant vaut. La carte montre
 * alors tout ce qui partira : le nom, jamais le secret qu'il désigne.
 */
function restesSansSecret(
  texte: string,
): (debut: number, declaration: boolean) => number {
  const ligneContinuee = lignesQuiContinuent(texte);
  return (debut, declaration) => {
    let depuis = debut;
    let fin = -1;
    if (declaration) {
      TYPE_PUIS_EGAL.lastIndex = debut;
      TYPE_SEUL.lastIndex = debut;
      if (TYPE_PUIS_EGAL.test(texte)) depuis = TYPE_PUIS_EGAL.lastIndex;
      else if (TYPE_SEUL.test(texte)) fin = TYPE_SEUL.lastIndex;
    }
    if (fin === -1) {
      RESTE_PERMIS.lastIndex = depuis;
      RESTE_MEMBRE.lastIndex = depuis;
      if (RESTE_PERMIS.test(texte)) fin = RESTE_PERMIS.lastIndex;
      else {
        const dernier = RESTE_MEMBRE.exec(texte)?.[1];
        if (dernier !== undefined && MOT_DE_SECRET.test(motsDuNom(dernier)))
          fin = RESTE_MEMBRE.lastIndex;
      }
    }
    if (fin === -1 || !ligneFermee(texte, debut)) return -1;
    return ligneContinuee(fin) ? -1 : fin;
  };
}

/** Une lettre, de n'importe quelle écriture. */
const LETTRE = /\p{L}/u;

/**
 * Vrai quand le signe à `i` ouvre ou ferme une chaîne : `"`, `` ` ``, ou `'` sauf une apostrophe
 * entre deux lettres (`it's`, `l'API`), qui ne ferme ni n'ouvre rien.
 */
function ouvreUneChaine(texte: string, i: number): boolean {
  const car = texte.charAt(i);
  if (car === '"' || car === "`") return true;
  return (
    car === "'" &&
    !(LETTRE.test(texte.charAt(i - 1)) && LETTRE.test(texte.charAt(i + 1)))
  );
}

/**
 * Pour un texte : le guillemet de la chaîne ouverte à `position` sur sa ligne, ou `""`. Les
 * positions demandées croissent ({@link masquerApresUnNom} lit les noms dans l'ordre) : le texte se
 * lit une fois, et le masque reste linéaire.
 */
function guillemetsOuverts(texte: string): (position: number) => string {
  let lu = 0;
  let guillemet = "";
  return (position) => {
    if (position < lu) {
      lu = texte.lastIndexOf("\n", position - 1) + 1;
      guillemet = "";
    }
    for (; lu < position; lu++) {
      const car = texte.charAt(lu);
      if (car === "\n") guillemet = "";
      else if (guillemet === "") {
        if (ouvreUneChaine(texte, lu)) guillemet = car;
      } else if (car === guillemet && ouvreUneChaine(texte, lu)) guillemet = "";
    }
    return guillemet;
  };
}

/**
 * Escouade (#891, seconde revue de la PR 896) : comme {@link guillemetsOuverts}, mais une
 * substitution ouverte dans une chaîne entre `"` ouvre ses propres chaînes, comme en shell :
 * dans `-u "$(VAULT_TOKEN="$VT" vault …)"`, le `"` qui ouvre `"$VT"` ouvre une chaîne, il ne ferme
 * pas celle de `-u`. Pour chaque substitution ouverte : ses parenthèses ouvertes, et la chaîne qui
 * la porte, que sa `)` rouvre. Les positions demandées croissent : le texte se lit une fois.
 */
function guillemetsDesSubstitutions(
  texte: string,
): (position: number) => { guillemet: string; substitutions: number } {
  let lu = 0;
  let guillemet = "";
  let parentheses = 0;
  const portees: { guillemet: string; parentheses: number }[] = [];
  const toutFermer = () => {
    guillemet = "";
    parentheses = 0;
    portees.length = 0;
  };
  return (position) => {
    if (position < lu) {
      lu = texte.lastIndexOf("\n", position - 1) + 1;
      toutFermer();
    }
    for (; lu < position; lu++) {
      const car = texte.charAt(lu);
      if (car === "\n") toutFermer();
      else if (guillemet === "") {
        if (ouvreUneChaine(texte, lu)) guillemet = car;
        else if (car === "(") parentheses++;
        else if (car === ")") {
          if (parentheses > 0) parentheses--;
          else {
            const portee = portees.pop();
            if (portee) ({ guillemet, parentheses } = portee);
          }
        }
      } else if (
        guillemet === '"' &&
        car === "$" &&
        texte.charAt(lu + 1) === "("
      ) {
        portees.push({ guillemet, parentheses });
        guillemet = "";
        parentheses = 0;
        lu++;
      } else if (car === guillemet && ouvreUneChaine(texte, lu)) guillemet = "";
    }
    return { guillemet, substitutions: portees.length };
  };
}

/**
 * Escouade (#898, revue de la PR 910) : les signes ASCII qu'une valeur lue par {@link finDuJeton}
 * passe sans rien changer, hors d'une chaîne : ni guillemet, ni parenthèse, crochet ou accolade, ni
 * blanc, ni `;`. La valeur les saute sans les comparer un à un à chaque cas : une valeur relue au
 * fond d'un mot imbriqué (`curl -u$(-u$(…x)x)`) prenait deux fois plus de temps.
 */
const SIGNES_ORDINAIRES = (() => {
  const ordinaires = new Uint8Array(128).fill(1);
  for (const car of "\"'`([{)]};\t\n\v\f\r ") ordinaires[car.charCodeAt(0)] = 0;
  return ordinaires;
})();

/**
 * Escouade (#907) : le plus long échappement lu devant un guillemet, en barres obliques : 15 est
 * celui d'un JSON échappé quatre fois. Chaque guillemet échappé se lit ainsi en un temps borné.
 */
const ECHAPPEMENT_AU_PLUS = 15;

/**
 * Escouade (#907) : le guillemet échappé qui commence à `debut`, son échappement compris, ou `""` :
 * `\"` d'un JSON dans une chaîne shell, `\\\"` d'un JSON échappé deux fois, `\'`, ou `` `" `` de
 * PowerShell.
 */
function guillemetEchappe(texte: string, debut: number): string {
  let i = debut;
  if (texte.charAt(i) === "`") i++;
  else while (i - debut < ECHAPPEMENT_AU_PLUS && texte.charAt(i) === "\\") i++;
  const guillemet = texte.charAt(i);
  return i > debut && (guillemet === '"' || guillemet === "'")
    ? texte.slice(debut, i + 1)
    : "";
}

/**
 * Escouade (#907) : dans une chaîne ouverte par un guillemet échappé (`ouvrant`,
 * {@link guillemetEchappe}), lue depuis `depuis`, le début du même guillemet échappé de même, qui
 * la ferme ; -1 si la ligne ou `limite` vient avant. Un guillemet échappé autrement ne la ferme
 * pas : plus (`\\\"`, un guillemet dans la valeur), ou moins (`"`, la fin de la chaîne shell qui la
 * porte, comme dans `"{\"password\":\"" + "…" + "\"}"`). Un `` `" `` de PowerShell qui suit une
 * barre oblique (`` \`" ``) est un guillemet échappé du JSON qu'il porte : il ne ferme pas non plus.
 * `""`, le guillemet doublé de PowerShell, se ferme par `""`. Chaque signe se lit une fois.
 */
function fermantEchappe(
  texte: string,
  depuis: number,
  ouvrant: string,
  limite = texte.length,
): number {
  const echappement = ouvrant.charAt(0);
  const longueur = ouvrant.length - 1;
  const guillemet = ouvrant.charAt(longueur);
  // Les signes d'échappement qui précèdent le signe lu, et le signe qui précède leur suite.
  let suite = 0;
  let avant = "";
  for (let i = depuis; i < limite; i++) {
    const car = texte.charAt(i);
    if (car === "\n") return -1;
    if (car === guillemet && suite === longueur && avant !== "\\")
      return i - longueur;
    if (car !== echappement) suite = 0;
    else if (suite++ === 0) avant = texte.charAt(i - 1);
  }
  return -1;
}

/**
 * Escouade (#907) : ce qui finit une valeur juste après sa chaîne entre guillemets échappés : un
 * blanc, `,`, `;`, un fermant, un guillemet ou un autre échappement. Le reste d'un objet JSON
 * (`,\"user\":\"…\"}"`) reste lisible, et la chaîne shell qui le porte reste fermée.
 */
const APRES_UNE_VALEUR_ECHAPPEE = /[\s,;)\]}"'`\\]/;

/**
 * Escouade (#844) : la fin d'une valeur masquée, depuis `debut`. Comme avant, le prochain espace ou
 * `;` ; mais une chaîne ou une parenthèse ouverte dans la valeur va jusqu'à sa fin, sur plusieurs
 * lignes au besoin : `os.getenv("TOKEN", "abc")`, `"correct horse battery staple"`, `"""` puis le
 * secret à la ligne suivante. Le masque s'arrêtait à l'espace, et laissait lisible ce qui le suivait.
 * Dans une chaîne ouverte avant la valeur (`fermant`, son guillemet de fin), un espace ne finit pas la
 * valeur, seuls la fin de cette chaîne ou de la ligne : `-d "password=correct horse"`.
 *
 * Escouade (#907) : après un nom entre guillemets échappés (`nomEchappe` :
 * `curl -d "{\"password\":\"…\"}"`), une valeur ouverte par un guillemet échappé
 * ({@link guillemetEchappe}) va jusqu'au même guillemet, échappé de même ({@link fermantEchappe}),
 * espaces compris, et s'arrête après lui ({@link APRES_UNE_VALEUR_ECHAPPEE}) : le masque lisait
 * `\"` comme la fin de la chaîne shell. Jamais fermée sur sa ligne, elle va jusqu'à la fin de la
 * ligne. Une valeur déjà masquée s'y relit telle quelle. Suivie d'autre chose, la valeur se lit
 * ensuite comme ailleurs.
 */
function finDuJeton(
  texte: string,
  debut: number,
  fermant: string,
  dansUneSubstitution = false,
  nomEchappe = false,
): number {
  valeurOuverte = false;
  let i = debut;
  if (nomEchappe) {
    const ouvrant = texte.startsWith(MASQUE, debut)
      ? MASQUE
      : guillemetEchappe(texte, debut);
    if (ouvrant !== "") {
      i = debut + ouvrant.length;
      if (ouvrant !== MASQUE) {
        const fin = fermantEchappe(texte, i, ouvrant);
        if (fin === -1) {
          valeurOuverte = true;
          const finDeLigne = texte.indexOf("\n", i);
          return finDeLigne === -1 ? texte.length : finDeLigne;
        }
        i = fin + ouvrant.length;
      }
      if (i >= texte.length || APRES_UNE_VALEUR_ECHAPPEE.test(texte.charAt(i)))
        return i;
    }
  }
  let chaine = "";
  let profondeur = 0;
  let exterieure = fermant;
  let finDesFermants = -1;
  let fermantsSeuls = false;
  // Vrai quand, depuis `i`, le mot n'a plus que des fermants ({@link FERMANTS}) : la suite de
  // fermants est lue une fois, et le masque reste linéaire.
  const finitLeMot = (i: number) => {
    if (i >= finDesFermants) {
      finDesFermants = i;
      while (
        finDesFermants < texte.length &&
        FERMANTS.includes(texte.charAt(finDesFermants))
      )
        finDesFermants++;
      fermantsSeuls =
        finDesFermants === texte.length ||
        /\s/.test(texte.charAt(finDesFermants));
    }
    return fermantsSeuls;
  };
  // Une chaîne ne passe à la ligne qu'ouverte en tête de la valeur, triple (`"""`, `'''`) ou entre
  // `` ` `` : ailleurs, c'est un guillemet que le texte ne ferme pas, et la valeur finit à la ligne.
  let multiligne = false;
  // Escouade (#891, seconde revue de la PR 896) : dans une substitution ouverte dans la chaîne
  // d'avant (`dansUneSubstitution`), la dernière `)` qui n'ouvre rien dans la valeur, ou -1.
  let finDeSaSubstitution = -1;
  for (; i < texte.length; i++) {
    if (chaine === "" && SIGNES_ORDINAIRES[texte.charCodeAt(i)] === 1) continue;
    const car = texte.charAt(i);
    if (chaine !== "") {
      if (car === "\\") i++;
      else if (car === "\n" && !multiligne) break;
      else if (
        chaine.length === 3
          ? texte.startsWith(chaine, i)
          : car === chaine && ouvreUneChaine(texte, i)
      ) {
        i += chaine.length - 1;
        chaine = "";
      }
    } else if (
      car === exterieure &&
      profondeur === 0 &&
      (car !== "'" || ouvreUneChaine(texte, i))
    ) {
      if (i > debut && finitLeMot(i)) break;
      // Escouade (#891, seconde revue de la PR 896) : la valeur, lue jusqu'au-delà de la `)` qui
      // ferme sa substitution (`-u "$(docker login --password=… r)"x`), s'arrête à cette `)` plutôt
      // que de prendre le guillemet qui ferme la chaîne, suivi d'autre chose : la chaîne de l'option
      // restait ouverte, et son masque mangeait les lignes suivantes, un élément XML compris.
      if (finDeSaSubstitution !== -1) {
        i = finDeSaSubstitution;
        break;
      }
      exterieure = "";
    } else if (ouvreUneChaine(texte, i)) {
      chaine =
        car !== "`" &&
        texte.charAt(i + 1) === car &&
        texte.charAt(i + 2) === car
          ? car.repeat(3)
          : car;
      multiligne =
        chaine.length === 3 ||
        chaine === "`" ||
        (i - debut <= 2 && /^[A-Za-z]*$/.test(texte.slice(debut, i)));
      i += chaine.length - 1;
    } else if (car === "(" || car === "[" || car === "{") profondeur++;
    else if (car === ")" || car === "]" || car === "}") {
      if (profondeur > 0) profondeur--;
      else if (i > debut && finitLeMot(i)) break;
      else if (car === ")" && dansUneSubstitution) finDeSaSubstitution = i;
    } else if (
      profondeur === 0 &&
      (/\s/.test(car) || car === ";") &&
      (exterieure === "" || car === "\n")
    )
      break;
  }
  valeurOuverte = chaine !== "" || profondeur > 0;
  return i;
}

/**
 * Vrai quand la dernière valeur lue par {@link finDuJeton} finit sur une chaîne ou une parenthèse
 * que le texte ne ferme pas : la valeur va alors jusqu'à la fin de la ligne ou du texte, et ce
 * qu'elle emporte ne se lit pas ailleurs ({@link masquerLesOptions}).
 */
let valeurOuverte = false;

/**
 * Les signes qui ferment ce qui était ouvert avant la valeur : la chaîne ouverte avant elle, une
 * parenthèse, un crochet, une accolade, puis `;` ou `,`. Quand le mot n'a plus qu'eux jusqu'à
 * l'espace ou la fin du texte, la valeur s'arrête avant eux : `echo "token=[private value]" && …`,
 * `{"password": [private value]}`. Le masque les emportait, et la ligne relue ne fermait plus ses
 * chaînes. Suivis d'autre chose, ils font partie de la valeur (`"token=abc"def` en shell,
 * `${X})&…`).
 */
const FERMANTS = ")]}\"'`;,";

/** Des espaces, un `\` en fin de ligne, ou un commentaire `/* … *\/` court, entre deux morceaux. */
const ENTRE_DEUX = /(?:\s|\\(?=\r?\n)|\/\*[^*\n]{0,200}\*\/)*/y;
/**
 * Ce qui continue une valeur masquée dans du code, sur sa ligne ou en tête de la suivante : un repli
 * (`||`, `??`, `or`, `?:`, `//` de Perl), une condition (`? … :`, `if … else`, `!=`), une
 * concaténation (`+`, `.`, `..`), un bloc Ruby (`{ … }`, `do`). Le masque prenait la valeur et
 * laissait le repli lisible : `process.env.TOKEN || "ghp_…"`.
 */
const OPERATEUR_QUI_CONTINUE =
  /(?:[ \t]|\/\*[^*\n]{0,200}\*\/)*(?:\|\||\?\?|\/\/|&&|\?:|!==?|===?|[|+?:]|\.\.?(?!\.?\/)|(?:and|or|if|else|do|in|not|is)(?![\w])|(?=\{))/y;
/**
 * Ce qui, en tête d'une ligne, la fait continuer la précédente, en plus de
 * {@link DEBUT_QUI_CONTINUE} : la branche d'une condition (`: "…"` après `? …`), une comparaison,
 * `in`, `not`, `is`.
 */
const LIGNE_QUI_CONTINUE = /(?:!==?|===?|:(?!:)|(?:in|not|is)(?![\w]))/y;
/**
 * Un `=` qui suit une valeur masquée : la valeur était un nom, auquel le `=` donne la sienne
 * (`token = api_key = "…"`, `token || api_key = "…"`). Le nom masqué ne se relisait plus, et sa
 * valeur passait en clair.
 */
const AFFECTATION_QUI_SUIT =
  /[ \t]*(?::=|=>|===?|(?:[-+*/%&|^?.]|&&|\?\?|\*\*|<<|>>>?|\/\/|\|\|)?=)/y;
/**
 * Une valeur qui finit par `Bearer` : le jeton la suit. Comme pour {@link masquerApresBearer}, le
 * mot peut être collé à ce qui le précède (`-pBearer …`).
 */
const FINIT_PAR_BEARER = /bearer$/i;
/** Ce qui sépare `Bearer` de son jeton : des espaces, à la ligne au besoin, échappés ou non. */
const APRES_BEARER = /(?:\s|\\(?=\s))+(?=\S)/y;
/** Un commentaire après une valeur masquée, jusqu'à la fin de sa ligne : `# ou …`, `// …`, `/*`. */
const COMMENTAIRE_EN_FIN = /[ \t]+(?:#|\/\/|\/\*)[^\n]*/y;

/** Des espaces en tête d'une ligne ({@link ESPACES}), lus depuis une position. */
const ESPACES_EN_TETE = new RegExp(ESPACES, "uy");

/**
 * Vrai quand le signe à `position` finit une ligne sans être `\n` : un retour chariot seul, U+0085,
 * U+2028 ou U+2029. Un éditeur ou un terminal peut y passer à la ligne.
 */
function autreFinDeLigne(texte: string, position: number): boolean {
  const car = texte.charAt(position);
  return (
    /[\u0085\u2028\u2029]/.test(car) ||
    (car === "\r" && texte.charAt(position + 1) !== "\n")
  );
}

/**
 * Pour un texte : le début de la ligne qui continue celle qui finit à `fin`, lignes passées
 * comprises (`LIGNES_SAUTEES`, `DEBUT_QUI_CONTINUE`), ou -1. Comme {@link lignesQuiContinuent},
 * les lignes passées sont gardées : une fin dans ces lignes donne la même suivante, sans les relire.
 * Une ligne finie par un retour chariot seul, U+0085, U+2028 ou U+2029 a aussi sa suivante
 * (`process.env.TOKEN`, un retour chariot seul, puis `|| "…"`), sans ligne passée.
 */
function lignesQuiSuivent(texte: string): (fin: number) => number {
  let debutDuCache = 0;
  let finDuCache = -1;
  let suite = -1;
  return (fin) => {
    let position = fin;
    while (/[ \t]/.test(texte.charAt(position))) position++;
    if (autreFinDeLigne(texte, position)) {
      ESPACES_EN_TETE.lastIndex = position + 1;
      ESPACES_EN_TETE.test(texte);
      const debut = ESPACES_EN_TETE.lastIndex;
      return continueLaValeur(texte, debut) ? debut : -1;
    }
    while (/[ \t\r]/.test(texte.charAt(position))) position++;
    if (texte.charAt(position) !== "\n") return -1;
    if (position < debutDuCache || position > finDuCache) {
      debutDuCache = position;
      LIGNES_SAUTEES.lastIndex = position;
      LIGNES_SAUTEES.test(texte);
      finDuCache = LIGNES_SAUTEES.lastIndex;
      suite = continueLaValeur(texte, finDuCache) ? finDuCache : -1;
    }
    return suite;
  };
}

/**
 * Vrai quand la ligne qui commence à `debut` continue la valeur de la précédente : elle commence
 * par {@link DEBUT_QUI_CONTINUE}, sauf une instruction `if` ({@link instructionSi}), ou par
 * {@link LIGNE_QUI_CONTINUE}.
 */
function continueLaValeur(texte: string, debut: number): boolean {
  DEBUT_QUI_CONTINUE.lastIndex = debut;
  LIGNE_QUI_CONTINUE.lastIndex = debut;
  return (
    (DEBUT_QUI_CONTINUE.test(texte) && !instructionSi(texte, debut)) ||
    LIGNE_QUI_CONTINUE.test(texte)
  );
}

/**
 * Vrai quand la ligne qui commence à `debut` est une instruction `if`, et non la suite d'une
 * expression (`… \n    if prod else "…"`) : elle finit par `:`, `{` ou `then`. Le masque ne la
 * prend pas avec la valeur qui la précède.
 */
function instructionSi(texte: string, debut: number): boolean {
  if (!/^if(?![\w])/.test(texte.slice(debut, debut + 3))) return false;
  // La ligne finit à toute fin de ligne ({@link autreFinDeLigne} comprise) : une ligne n'est lue
  // qu'une fois, et le masque reste linéaire.
  JUSQU_A_LA_FIN_DE_LIGNE.lastIndex = debut;
  JUSQU_A_LA_FIN_DE_LIGNE.test(texte);
  const ligne = texte.slice(debut, JUSQU_A_LA_FIN_DE_LIGNE.lastIndex).trimEnd();
  return /(?::|\{|\bthen)$/.test(ligne);
}
const JUSQU_A_LA_FIN_DE_LIGNE = /[^\n\r\u0085\u2028\u2029]*/y;

/** L'indicateur d'un bloc en YAML : `|`, `>`, `|-`, `>+`, `|2`. */
const BLOC_YAML = /^[|>][-+1-9]{0,2}$/;

/** Une ligne : son début, sa fin (son `\n`, ou la fin du texte), et son retrait (`[ \t]` en tête). */
type Ligne = { debut: number; fin: number; retrait: number };

/** La ligne qui commence à `debut`. */
function ligneQuiCommence(texte: string, debut: number): Ligne {
  const fin = texte.indexOf("\n", debut);
  let retrait = 0;
  while (/[ \t]/.test(texte.charAt(debut + retrait))) retrait++;
  return { debut, fin: fin === -1 ? texte.length : fin, retrait };
}

/**
 * Escouade (#898) : les lignes d'un texte, lues pour les blocs YAML ({@link finDuBlocYaml}).
 * - `de` : la ligne qui porte une position. La dernière lue est gardée, son retrait compté une
 *   fois : des positions qui croissent ne relisent ni une longue ligne, ni son retrait, à chaque
 *   valeur. Un long retrait suivi de `token: | ` répété relisait le retrait à chaque nom (5 s pour
 *   200 000 caractères).
 * - `nonVide` : la première ligne non vide qui commence à `debut` ou après, ou `undefined`. Une
 *   ligne vide n'a que des espaces, ou un retour chariot après elles. Les lignes vides passées sont
 *   gardées : `\rtoken: |` répété, chaque ligne vide, relisait toutes les lignes qui le suivent à
 *   chaque nom (2 s pour 200 000 caractères).
 */
type LignesDuTexte = {
  de: (position: number) => Ligne;
  nonVide: (debut: number) => Ligne | undefined;
};
function lignesDuTexte(texte: string): LignesDuTexte {
  let ligne: Ligne = { debut: 0, fin: -1, retrait: 0 };
  // Aucune ligne non vide ne commence entre `depuis` et `jusqua` ; `nonVide` commence à `jusqua`.
  let depuis = 0;
  let jusqua = -1;
  let nonVide: Ligne | undefined;
  return {
    de: (position) => {
      if (position < ligne.debut || position > ligne.fin)
        ligne = ligneQuiCommence(
          texte,
          texte.lastIndexOf("\n", position - 1) + 1,
        );
      return ligne;
    },
    nonVide: (debut) => {
      if (debut < depuis || debut > jusqua) {
        depuis = debut;
        nonVide = undefined;
        for (let suivante = debut; ; ) {
          const lue = ligneQuiCommence(texte, suivante);
          if (
            lue.debut + lue.retrait < lue.fin &&
            texte.charAt(lue.debut + lue.retrait) !== "\r"
          ) {
            nonVide = lue;
            break;
          }
          if (lue.fin === texte.length) break;
          suivante = lue.fin + 1;
        }
        jusqua = nonVide === undefined ? texte.length + 1 : nonVide.debut;
      }
      return nonVide;
    },
  };
}

/**
 * Escouade (#844) : la fin d'un bloc YAML (`password: |`, puis le secret sur les lignes suivantes),
 * depuis son indicateur : les lignes vides ou plus en retrait que la ligne du nom. Le masque prenait
 * l'indicateur seul, et le bloc restait lisible. Escouade (#898) : la ligne du nom et les lignes
 * vides se lisent une fois ({@link lignesDuTexte}).
 */
function finDuBlocYaml(
  texte: string,
  debut: number,
  fin: number,
  lignes: LignesDuTexte,
): number {
  const { retrait } = lignes.de(debut);
  let finDuBloc = fin;
  const finDeLaLigneDuNom = lignes.de(fin).fin;
  let ligne = finDeLaLigneDuNom === texte.length ? -1 : finDeLaLigneDuNom;
  if (!/^[ \t\r]*$/.test(texte.slice(fin, finDeLaLigneDuNom))) return fin;
  while (ligne !== -1) {
    const suivante = lignes.nonVide(ligne + 1);
    if (suivante === undefined || suivante.retrait <= retrait) break;
    finDuBloc = suivante.fin;
    ligne = suivante.fin === texte.length ? -1 : suivante.fin;
  }
  return finDuBloc;
}

/** Comment lire la valeur qui suit un nom de secret, pour la masquer ({@link finDuMasque}). */
type Lecture = {
  /** Le guillemet de fin de la chaîne ouverte avant la valeur, ou `""`. */
  fermant: string;
  /** Vrai quand la valeur est dans une substitution ouverte dans cette chaîne (#891). */
  dansUneSubstitution?: boolean;
  /** Un `=` ou un `:` entouré d'espaces, comme dans du code : un opérateur continue la valeur. */
  enchaine: boolean;
  /** Vrai quand le nom est fermé par un guillemet échappé (`\"password\":`, #907). */
  nomEchappe?: boolean;
};

/**
 * Escouade (#844) : la fin de ce que masque un nom de secret, depuis le début de sa valeur. La
 * valeur ({@link finDuJeton}), un bloc YAML (`password: |`), le jeton qui suit un `Bearer`, puis
 * chaque morceau qu'un `=` lui enchaîne (`password: str = "hunter2"` : le masque prenait `str` et
 * laissait `"hunter2"`), et, dans du code, chaque morceau qu'un opérateur lui enchaîne, sur sa ligne
 * ou en tête de la suivante (`process.env.TOKEN || "…"`, `?? "…"`, `or "…"`, `. "…"`, `? … : "…"`,
 * `if … in … else "…"`). Un morceau qui suit la valeur à la ligne suivante l'est aussi, même sans
 * espace autour du `=` (`token=os.environ.get("TOKEN")` puis `or "…"`, comme Black coupe les
 * arguments d'un appel), et la ligne est alors lue comme du code. Enfin un commentaire sur la même
 * ligne, qui pouvait porter le secret (`export TOKEN=$VAULT_TOKEN # ou …`). Ce qui est masqué finit
 * avant un espace, un `;`, un fermant ou la fin du texte : le masque se relit tel quel (#818).
 */
function finDuMasque(
  texte: string,
  debut: number,
  lecture: Lecture,
  ligneSuivante: (fin: number) => number,
  lignes: LignesDuTexte,
): number {
  let fin = finDuJeton(
    texte,
    debut,
    lecture.fermant,
    lecture.dansUneSubstitution,
    lecture.nomEchappe,
  );
  // Escouade (#891, revue de la PR 896) : une valeur qui ouvre une substitution
  // (`--password="$(curl -H "Authorization: …" …)"`) va jusqu'à sa fin, comme dans une option.
  if (!valeurOuverte) fin = finDeLaSubstitution(texte, debut, fin, false);
  // `password: |` en YAML : la valeur est le bloc des lignes plus en retrait qui suivent.
  if (BLOC_YAML.test(texte.slice(debut, fin)))
    fin = finDuBlocYaml(texte, debut, fin, lignes);
  // Une valeur continuée à la ligne est du code : ses opérateurs la continuent aussi sur la ligne.
  let enchaine = lecture.enchaine;
  for (;;) {
    // `token: Bearer abc` : le jeton suit `Bearer`, que le masque d'un nom prenait seul, même à la
    // ligne, comme pour {@link masquerApresBearer}.
    for (
      APRES_BEARER.lastIndex = fin;
      finitParBearer(texte, debut, fin) && APRES_BEARER.test(texte);
      APRES_BEARER.lastIndex = fin
    ) {
      const jeton = APRES_BEARER.lastIndex;
      fin = Math.max(
        finDuMot(texte, jeton),
        finDuJeton(texte, jeton, lecture.fermant),
      );
    }
    AFFECTATION_QUI_SUIT.lastIndex = fin;
    let suite = AFFECTATION_QUI_SUIT.test(texte)
      ? AFFECTATION_QUI_SUIT.lastIndex
      : -1;
    OPERATEUR_QUI_CONTINUE.lastIndex = fin;
    if (suite === -1 && enchaine && OPERATEUR_QUI_CONTINUE.test(texte))
      suite = OPERATEUR_QUI_CONTINUE.lastIndex;
    if (suite === -1) {
      const ligne = ligneSuivante(fin);
      if (ligne !== -1) {
        enchaine = true;
        // Une ligne de commentaire qui continue la valeur (`//` de Perl, ou un `#` qu'une autre fin
        // de ligne coupe, puis du code) : toute la ligne, jusqu'à son `\n`.
        if (/^(?:#|\/\/)/.test(texte.slice(ligne, ligne + 2))) {
          const finDeLigne = texte.indexOf("\n", ligne);
          fin = finDeLigne === -1 ? texte.length : finDeLigne;
          continue;
        }
        OPERATEUR_QUI_CONTINUE.lastIndex = ligne;
        suite = OPERATEUR_QUI_CONTINUE.test(texte)
          ? OPERATEUR_QUI_CONTINUE.lastIndex
          : ligne;
      }
    }
    if (suite === -1) break;
    ENTRE_DEUX.lastIndex = suite;
    ENTRE_DEUX.test(texte);
    // Escouade (#869) : un commentaire `/* … */` sur sa ligne, puis l'opérateur en tête de la
    // suivante (`process.env.TOKEN`, `/* repli */`, puis `|| "…"`). Le masque prenait l'opérateur
    // pour le morceau, et laissait lisible ce qu'il enchaîne : l'opérateur est passé à son tour.
    OPERATEUR_QUI_CONTINUE.lastIndex = ENTRE_DEUX.lastIndex;
    if (OPERATEUR_QUI_CONTINUE.test(texte)) {
      ENTRE_DEUX.lastIndex = OPERATEUR_QUI_CONTINUE.lastIndex;
      ENTRE_DEUX.test(texte);
    }
    const suivant = finDuJeton(texte, ENTRE_DEUX.lastIndex, "");
    if (suivant <= fin) break;
    fin = suivant;
  }
  COMMENTAIRE_EN_FIN.lastIndex = fin;
  return COMMENTAIRE_EN_FIN.test(texte) ? COMMENTAIRE_EN_FIN.lastIndex : fin;
}

/** Le masque d'un secret, et sa marque quand il est déjà posé (#818). */
const MASQUE = "[private value]";
function dejaMasque(texte: string, debut: number, fin: RegExp): boolean {
  return (
    texte.startsWith(MASQUE, debut) &&
    fin.test(texte.charAt(debut + MASQUE.length))
  );
}
const FIN_APRES_UN_NOM = /^(?:[\s;]|)$/;
const FIN_APRES_BEARER = /^(?:\s|)$/;

/**
 * La fin d'une valeur : le prochain espace ou `;` depuis `debut`. Le dernier trouvé est gardé : une
 * valeur sautée (`$skiptoken=…&$skiptoken=…`) ne fait pas relire la suite du texte à chaque nom, ce
 * qui rendait le masque quadratique.
 */
function finsDeValeur(texte: string): (debut: number) => number {
  let depuis = 0;
  let fin = -1;
  return (debut) => {
    if (debut < depuis || debut > fin) {
      depuis = debut;
      fin = debut;
      while (fin < texte.length && !/[\s;]/.test(texte.charAt(fin))) fin++;
    }
    return fin;
  };
}

/**
 * Ce qui suit le nom d'un secret et son `=` ou son `:`. Une affectation composée se lit comme `=`
 * (`token ??= "…"`, `||=`, `&&=`, `+=`, `-=`, `.=` de PHP, `//=` de Perl, `?=` d'un Makefile…) :
 * elle donne une valeur au nom, comme `=` (quatrième revue de la PR 842).
 *
 * Depuis #844, le nom entier (le groupe 1 en porte la fin, depuis un mot de secret) : le mot de
 * secret n'en est plus forcément le dernier (`AWS_SECRET_ACCESS_KEY=…`), et le nom peut être court
 * (`pwd=…`) ; {@link SECRET_DEVANT_UNE_VALEUR} juge le nom. Le nom peut être fermé par un guillemet
 * ou un crochet (groupe 2 : `"password": "…"`, `os.environ["API_KEY"] = "…"`, `'api_key' => '…'`).
 * Et d'autres séparateurs (groupe 4) : `:=` de Go, `=>` de PHP, Ruby et Perl, `==` et `===` d'une
 * comparaison (suivis d'une valeur ; sinon, comme avant, le second signe est la valeur : `token== `),
 * le type d'une déclaration en Go (`var token string = "…"`), et `,` entre un nom entre
 * guillemets et sa valeur, comme premier argument d'un appel qui lit ou pose la valeur
 * (`define('DB_PASSWORD', '…')`, `os.getenv("TOKEN", "…")`, {@link APPEL_AVANT_UN_NOM}).
 *
 * Escouade (#898) : les espaces entre le nom et le séparateur (groupe 3) se lisent d'un seul tenant,
 * sans retour en arrière : chaque séparateur commence par un signe qui n'est pas une espace, et le
 * type d'une déclaration en Go suit une espace ou une tabulation (`(?<=[ \t])`). L'expression
 * relisait les espaces à chaque essai du type : `"password"` suivi de 200 000 espaces prenait 45 s.
 * Le séparateur est le groupe 4. Le nom se lit à part ({@link nomsPuisSeparateurs}) : cette
 * expression lit, depuis sa fin, ses guillemets (groupe 1 ici), ses espaces (2) et son séparateur (3).
 *
 * Escouade (#907) : un guillemet du nom peut être échappé, d'au plus {@link ECHAPPEMENT_AU_PLUS}
 * barres obliques ou d'un accent grave : `\"password\":` d'un JSON dans une chaîne shell,
 * `\\\"token\\\":` d'un JSON échappé deux fois, `` `"password`": `` de PowerShell. Le nom est alors
 * entre guillemets échappés, et sa valeur se lit comme telle ({@link finDuJeton}).
 */
const NOM_PUIS_SEPARATEUR =
  /((?:\\{1,15}["']|`["']|["'\]]){0,2})(?=(\s*))\2((?::=|=>|===?)(?=\s*[^\s;])|,|(?<=[ \t])(?:\[\]|\*)?(?:string|byte|rune)[ \t]*=|(?:[=:]|(?:\?\?|\|\||&&|\*\*|\/\/|<<|>>>?|[-+*/%&|^.?])=))\s*/iy;
/** Un guillemet échappé dans les guillemets d'un nom ({@link NOM_PUIS_SEPARATEUR}). */
const GUILLEMET_ECHAPPE_DU_NOM = /[\\`]/;
/** Un mot de secret, au début d'un nom ({@link nomsPuisSeparateurs}). */
const DEBUT_D_UN_NOM = /pass|pw|token|secret|key|mdp|jeton/gi;
/** Le plus long mot de secret : `secret`. */
const LONGUEUR_D_UN_MOT_DE_SECRET = 6;
/** La suite de `[\w-]` qui continue un mot de secret : la fin du nom. */
const SUITE_D_UN_NOM = /[\w-]*/y;
/** Ce qu'un nom de secret prend après son mot de secret, au plus. */
const SUITE_D_UN_NOM_AU_PLUS = 100;

/** Un nom de secret suivi de son séparateur, avec les groupes d'une expression ({@link nomsPuisSeparateurs}). */
type NomTrouve = [string, string, string, string, string] & { index: number };

/**
 * Escouade (#898) : les noms de secret suivis d'un séparateur, tels que `texte.matchAll` les donnait
 * avec `((?:pass|pw|token|secret|key|mdp|jeton)[\w-]{0,100}?)` suivi de {@link NOM_PUIS_SEPARATEUR} :
 * le nom, depuis son mot de secret (groupe 1), ses guillemets (2), ses espaces (3) et son séparateur
 * (4). Le nom finit où finit sa suite de `[\w-]`, s'il n'y a pas plus de cent signes après le mot de
 * secret ; ou juste avant le `-` d'un `-=` qui la finit, essayé d'abord : aucun autre séparateur ne
 * commence par un `[\w-]`. La fin de la suite se lit une fois, et chaque mot de secret de la suite
 * la reprend ; ce qui suit le nom ne se lit qu'une fois par suite. L'expression d'avant essayait
 * jusqu'à cent fins de nom à chaque mot de secret : `pw` répété prenait 47 ms par passage sur
 * 200 000 caractères.
 */
function* nomsPuisSeparateurs(texte: string): Generator<NomTrouve> {
  const motDeSecret = new RegExp(DEBUT_D_UN_NOM);
  let debutDeLaSuite = -1;
  let finDeLaSuite = -1;
  for (
    let mot = motDeSecret.exec(texte);
    mot !== null;
    mot = motDeSecret.exec(texte)
  ) {
    const debut = mot.index;
    const finDuMot = debut + mot[0].length;
    if (debut < debutDeLaSuite || debut >= finDeLaSuite) {
      SUITE_D_UN_NOM.lastIndex = finDuMot;
      SUITE_D_UN_NOM.test(texte);
      debutDeLaSuite = debut;
      finDeLaSuite = SUITE_D_UN_NOM.lastIndex;
    }
    const fin = finDeLaSuite;
    const fins: number[] = [];
    if (
      texte.charAt(fin - 1) === "-" &&
      texte.charAt(fin) === "=" &&
      fin - 1 >= finDuMot &&
      fin - 1 - finDuMot <= SUITE_D_UN_NOM_AU_PLUS
    )
      fins.push(fin - 1);
    if (fin - finDuMot <= SUITE_D_UN_NOM_AU_PLUS) fins.push(fin);
    let trouve: NomTrouve | undefined;
    for (const finDuNom of fins) {
      NOM_PUIS_SEPARATEUR.lastIndex = finDuNom;
      const apres = NOM_PUIS_SEPARATEUR.exec(texte);
      if (apres === null) continue;
      trouve = Object.assign(
        [
          texte.slice(debut, finDuNom + apres[0].length),
          texte.slice(debut, finDuNom),
          apres[1] ?? "",
          apres[2] ?? "",
          apres[3] ?? "",
        ] as [string, string, string, string, string],
        { index: debut },
      );
      break;
    }
    if (trouve !== undefined) {
      yield trouve;
      motDeSecret.lastIndex = debut + trouve[0].length;
    } else if (fin - finDuMot <= SUITE_D_UN_NOM_AU_PLUS)
      // Chaque mot de secret de la suite échouerait de même : la lecture reprend après elle.
      motDeSecret.lastIndex = fin;
    // Trop loin de la fin de la suite : seul un mot de secret plus proche d'elle peut la prendre.
    else
      motDeSecret.lastIndex = Math.max(
        debut + 1,
        fin - 1 - SUITE_D_UN_NOM_AU_PLUS - LONGUEUR_D_UN_MOT_DE_SECRET,
      );
  }
}
/** Ce qui fait partie du nom entier devant le mot de secret : `X-Amz-Security-`, `$skip`, `page`. */
const DANS_UN_NOM = /[A-Za-z0-9_$-]/;
/**
 * Un appel qui lit ou pose une valeur sous le nom qu'il reçoit entre guillemets, en premier
 * argument : `getenv(`, `setenv(`, `putenv(`, `setdefault(`, `define(`, `fetch(`, `get(`,
 * `env(` de Laravel, `getProperty(`. Ailleurs, `"password",` est un nom dans une liste
 * (`fields = ["username", "password"]`), sans valeur.
 */
const APPEL_AVANT_UN_NOM =
  /(?:env|default|define|fetch|get|property)\s*\(\s*["']$/i;
/**
 * Escouade (#907) : {@link APPEL_AVANT_UN_NOM}, et la valeur entre guillemets qui suit le nom, pour
 * un nom entre guillemets échappés : `define(\"DB_PASSWORD\", \"…\")`.
 */
const APPEL_AVANT_UN_NOM_ECHAPPE =
  /(?:env|default|define|fetch|get|property)\s*\(\s*(?:\\{1,15}|`)["']$/i;
const VALEUR_ENTRE_GUILLEMETS_ECHAPPES = /^(?:\\{1,15}|`)?["'`]/;

/** Escouade (#907) : vrai quand le nom du mot de secret à `debutDuMot` suit un appel échappé. */
function appelAvantUnNomEchappe(texte: string, debutDuMot: number): boolean {
  let debutDuNom = debutDuMot;
  while (debutDuNom > 0 && DANS_UN_NOM.test(texte.charAt(debutDuNom - 1)))
    debutDuNom--;
  return APPEL_AVANT_UN_NOM_ECHAPPE.test(
    texte.slice(Math.max(0, debutDuNom - 40), debutDuNom),
  );
}

/**
 * `password=…`, `token: …`, `secret=…`, `api_key=…` : la valeur, jusqu'à un espace ou un `;`, devient
 * `[private value]`. Pas quand le nom entier est un nom connu sans secret, ni quand le reste de la
 * ligne ne porte qu'un nom ou du code ({@link restesSansSecret}), ni pour le port d'une adresse
 * (`http://vault-token:8200/`). Un nom dans ce reste permis en fait partie (`${TOKEN:-}`). Le reste
 * du texte se lit ensuite, valeur comprise : `$skiptoken=X&token=abc` masque `token=abc`. Sans
 * `formesPermises`, aucun reste n'est permis : c'est le repli de {@link masquerLesSecrets}.
 *
 * Escouade (#907) : avec `echappes`, seulement un nom fermé par un guillemet échappé
 * (`\"password\":\"…\"`, {@link NOM_PUIS_SEPARATEUR}), dont la valeur entre guillemets échappés
 * se lit jusqu'au même guillemet, échappé de même ({@link finDuJeton}). Sans `echappes`, un tel nom
 * est passé, comme l'expression d'avant #907, qui ne le lisait pas : le masque d'avant, signe pour
 * signe.
 */
export function masquerApresUnNom(
  texte: string,
  formesPermises = true,
  echappes = false,
): string {
  let rendu = "";
  let copie = 0;
  let permis = 0;
  const finDeValeur = finsDeValeur(texte);
  const finDuReste = restesSansSecret(texte);
  const guillemetsDuTexte = guillemetsOuverts(texte);
  const guillemetsDansLesSubstitutions = guillemetsDesSubstitutions(texte);
  // Le guillemet de la chaîne ouverte avant la valeur. Escouade (#891, seconde revue de la PR 896) :
  // une valeur qui s'ouvre sur ce guillemet, dans une substitution ouverte dans cette chaîne
  // (`-u "$(VAULT_TOKEN="$VT" vault read …)"`), ouvre sa propre chaîne et s'arrête à son guillemet
  // fermant. Le masque lisait ce guillemet comme la fin de la chaîne de `-u`, prenait la suite de
  // la commande jusqu'au guillemet d'après, et la chaîne de `-u`, restée ouverte, mangeait les
  // lignes suivantes : un élément XML qui les suivait passait en clair.
  const guillemetOuvert = (position: number) => {
    const dehors = guillemetsDuTexte(position);
    const dedans = guillemetsDansLesSubstitutions(position);
    return {
      fermant:
        dehors !== "" && texte.charAt(position) === dehors
          ? dedans.guillemet
          : dehors,
      dansUneSubstitution:
        dehors !== "" && dedans.guillemet === "" && dedans.substitutions > 0,
    };
  };
  const ligneSuivante = lignesQuiSuivent(texte);
  const lignes = lignesDuTexte(texte);
  let debutDuMasque = -1;
  for (const trouve of nomsPuisSeparateurs(texte)) {
    const debutDuMot = trouve.index;
    // Escouade (#907) : un nom entre guillemets échappés (`\"password\":`) ne se lit qu'avec
    // `echappes`, et lui seul.
    const nomEchappe = GUILLEMET_ECHAPPE_DU_NOM.test(trouve[2]);
    if (nomEchappe !== echappes) continue;
    // `,` ne sépare un nom échappé de sa valeur qu'en premier argument d'un appel
    // (`define(\"DB_PASSWORD\", \"…\")`) : ailleurs, `\"zz907mdp\",` finit une valeur, et la
    // valeur qu'il prendrait serait la clé suivante (`\"PassWord\":`), qui ne se lirait plus.
    if (
      nomEchappe &&
      trouve[4] === "," &&
      !appelAvantUnNomEchappe(texte, debutDuMot)
    )
      continue;
    // Escouade (#844) : un nom que le masque a pris, sans sa valeur, qui suit le masque
    // (`token = a || password = "…"`, `--password :…`, `TOKEN=` puis `password: …` à la ligne). Le
    // masque, qui ne relisait pas ce nom, laissait sa valeur lisible : il la prend aussi.
    const debutDeSaValeur = debutDuMot + trouve[0].length;
    if (
      debutDuMot >= debutDuMasque &&
      debutDuMot < copie &&
      debutDeSaValeur >= copie &&
      finDeValeur(debutDeSaValeur) > debutDeSaValeur &&
      !dejaMasque(texte, debutDeSaValeur, FIN_APRES_UN_NOM)
    ) {
      copie = finDuMasque(
        texte,
        debutDeSaValeur,
        {
          ...guillemetOuvert(debutDeSaValeur),
          enchaine: /\s/.test(
            trouve[0].slice(trouve[1].length + trouve[2].length),
          ),
          nomEchappe,
        },
        ligneSuivante,
        lignes,
      );
      continue;
    }
    if (debutDuMot < copie || debutDuMot < permis) continue;
    const debutDeLaValeur = debutDuMot + trouve[0].length;
    const finDeLaValeur = finDeValeur(debutDeLaValeur);
    if (finDeLaValeur === debutDeLaValeur) continue;
    // Une valeur déjà masquée se relit telle quelle : `[private value]` se lit comme un crochet,
    // jusqu'à son `]` ({@link finDuJeton}). Depuis #844, ce qui la suit se lit comme après une autre
    // valeur : `token = [private value] || "…"` ne laisse plus lisible la valeur de repli.
    let debutDuNom = debutDuMot;
    while (debutDuNom > 0 && DANS_UN_NOM.test(texte.charAt(debutDuNom - 1)))
      debutDuNom--;
    const nom = texte.slice(debutDuNom, debutDuMot) + trouve[1];
    const valeur = texte.slice(debutDeLaValeur, finDeLaValeur);
    // `pageToken` n'est un nom connu que dans la requête d'une adresse, après `?` ou `&`.
    const dansUneRequete = /[?&]/.test(texte.charAt(debutDuNom - 1));
    if (!nommeUnSecret(nom, SECRET_DEVANT_UNE_VALEUR, dansUneRequete)) continue;
    // `,` ne sépare un nom de sa valeur qu'en premier argument d'un appel qui la lit ou la pose.
    const separateur = trouve[4] ?? "";
    const avantLeNom = texte.slice(Math.max(0, debutDuNom - 40), debutDuNom);
    if (
      separateur === "," &&
      !(nomEchappe
        ? APPEL_AVANT_UN_NOM_ECHAPPE.test(avantLeNom) &&
          VALEUR_ENTRE_GUILLEMETS_ECHAPPES.test(valeur)
        : APPEL_AVANT_UN_NOM.test(avantLeNom) && /^["'`]/.test(valeur))
    )
      continue;
    if (formesPermises) {
      const finPermise = finDuReste(debutDeLaValeur, trouve[0].includes(":"));
      if (finPermise !== -1) {
        permis = finPermise;
        continue;
      }
    }
    if (
      trouve[0] === `${trouve[1]}:` &&
      texte.slice(Math.max(0, debutDuNom - 3), debutDuNom) === "://" &&
      /^\d{1,5}(?:[/?#]|$)/.test(valeur)
    )
      continue;
    rendu += `${texte.slice(copie, debutDeLaValeur)}${MASQUE}`;
    debutDuMasque = debutDeLaValeur;
    const lecture: Lecture = {
      ...guillemetOuvert(debutDeLaValeur),
      enchaine: /\s/.test(trouve[0].slice(trouve[1].length + trouve[2].length)),
      nomEchappe,
    };
    // Une valeur qui n'est qu'un fermant (`password=)`) se masque jusqu'à l'espace, comme avant.
    const finDuMasqueLu = finDuMasque(
      texte,
      debutDeLaValeur,
      lecture,
      ligneSuivante,
      lignes,
    );
    copie = finDuMasqueLu > debutDeLaValeur ? finDuMasqueLu : finDeLaValeur;
  }
  return rendu + texte.slice(copie);
}

/**
 * `Bearer …`, quelle que soit son écriture : tout ce qui suit, jusqu'à un espace, devient
 * `Bearer [private value]`, même un mot dans une phrase (`fix bearer handling`). Pas quand le reste
 * de la ligne ne porte qu'un nom ou du code ({@link restesSansSecret} : `Bearer $API_TOKEN`), sur
 * la ligne de `Bearer` : le masque d'un `Bearer` en fin de ligne joint deux lignes, et la ligne
 * jointe se relirait autrement. Sans `formesPermises`, aucun reste n'est permis.
 */
export function masquerApresBearer(
  texte: string,
  formesPermises = true,
): string {
  let rendu = "";
  let copie = 0;
  const finDuReste = restesSansSecret(texte);
  const restePermis = (position: number) =>
    formesPermises && finDuReste(position, false) !== -1;
  // Depuis #844, un espace échappé compte (`Authorization:\ Bearer\ abc`).
  for (const trouve of texte.matchAll(BEARER)) {
    const debut = trouve.index;
    if (debut < copie) continue;
    const debutDeLaValeur = debut + trouve[0].length;
    let finDeLaValeur = debutDeLaValeur;
    while (
      finDeLaValeur < texte.length &&
      !/\s/.test(texte.charAt(finDeLaValeur))
    )
      finDeLaValeur++;
    if (finDeLaValeur === debutDeLaValeur) continue;
    // Un jeton déjà masqué se relit tel quel : {@link finDuMot} saute `[private value]`.
    if (
      formesPermises &&
      !trouve[0].includes("\n") &&
      finDuReste(debutDeLaValeur, false) !== -1
    )
      continue;
    // Escouade (#844) : ce qui suit `Bearer` n'est pas toujours le jeton.
    const valeur = texte.slice(debutDeLaValeur, finDeLaValeur);
    let mot = debutDeLaValeur;
    let fin = finDeLaValeur;
    // `--auth-type bearer --auth abc` (httpie) : le jeton suit l'option, qui restait seule masquée.
    // L'option et le mot qui la suit sont masqués ensemble.
    MOT_SUIVANT.lastIndex = finDeLaValeur;
    const motSuivant = MOT_SUIVANT.test(texte) ? MOT_SUIVANT.lastIndex : -1;
    if (
      motSuivant !== -1 &&
      /^-/.test(valeur) &&
      !dejaMasque(texte, motSuivant, FIN_APRES_BEARER) &&
      !restePermis(motSuivant)
    ) {
      mot = motSuivant;
      fin = finDuMot(texte, motSuivant);
    }
    // `Bearer Bearer abc`, `Bearer \` puis le jeton à la ligne : le jeton suit, et restait lisible.
    fin = Math.max(fin, finDuMot(texte, mot));
    for (
      APRES_BEARER.lastIndex = fin;
      (finitParBearer(texte, mot, fin) || texte.slice(mot, fin) === "\\") &&
      APRES_BEARER.test(texte);
      APRES_BEARER.lastIndex = fin
    ) {
      mot = APRES_BEARER.lastIndex;
      fin = finDuMot(texte, mot);
    }
    // Un jeton déjà masqué se relit tel quel, avec ses espaces : `Bearer\t[private value]` ne
    // devient pas `Bearer [private value]`, et n'est pas refusé.
    if (texte.slice(debutDeLaValeur, fin) === MASQUE) continue;
    if (fin !== finDeLaValeur) {
      rendu += `${texte.slice(copie, debut)}Bearer ${MASQUE}`;
      copie = fin;
      continue;
    }
    // `"Bearer " + "…"`, `'Bearer ' . env('API_TOKEN', '…')`, `"Bearer " .. "…"` : le jeton suit
    // la concaténation, qui le laissait lisible.
    CONCATENATION.lastIndex = finDeLaValeur;
    if (/^["'`]$/.test(valeur) && CONCATENATION.test(texte)) {
      rendu += `${texte.slice(copie, debut)}Bearer ${MASQUE}`;
      copie = finDuJeton(texte, CONCATENATION.lastIndex, "");
      continue;
    }
    rendu += `${texte.slice(copie, debut)}Bearer ${MASQUE}`;
    // Escouade (#891, seconde revue de la PR 896) : un jeton qui ouvre une substitution
    // (`Bearer $(cat t)`) va jusqu'à sa fin. Le masque prenait `$(cat`, et la `)` restée seule
    // fermait la substitution qui porte l'en-tête : `-u "$(curl -H "…Bearer $(cat t)" …):…"`
    // laissait lisible ce qui suit le compte.
    copie = finDeLaSubstitution(texte, debutDeLaValeur, finDeLaValeur, false);
  }
  return rendu + texte.slice(copie);
}
/** `Bearer`, puis ce qui le sépare de son jeton : des espaces, échappés ou non (#844). */
const BEARER = /Bearer(?:\s|\\(?=[ \t]))+/gi;
/** Le mot qui suit, sur la même ligne, après des espaces. */
const MOT_SUIVANT = /[ \t]+(?=\S)/y;
/** Une concaténation, puis l'opérande qui la suit : `+`, `.` de PHP, `..` de Lua. */
const CONCATENATION = /[ \t]*(?:\+|\.\.?)\s*(?=\S)/y;

/**
 * La fin d'un mot : le prochain espace depuis `debut`, hors d'un `[private value]` qu'un autre
 * masque y a posé (`Bearer PASS=[private value];…`). Pas au-delà de `limite` (#907).
 */
function finDuMot(texte: string, debut: number, limite = texte.length): number {
  let fin = debut;
  while (fin < limite && !/\s/.test(texte.charAt(fin)))
    fin += texte.startsWith(MASQUE, fin) ? MASQUE.length : 1;
  return fin;
}

/** Vrai quand le morceau entre `debut` et `fin` finit par `Bearer`, espaces de fin compris. */
function finitParBearer(texte: string, debut: number, fin: number): boolean {
  let dernier = fin;
  while (dernier > debut && /\s/.test(texte.charAt(dernier - 1))) dernier--;
  return FINIT_PAR_BEARER.test(
    texte.slice(Math.max(debut, dernier - 6), dernier),
  );
}

/**
 * Un en-tête `Authorization` ou `Cookie`, son `:` ou son `=`, et le guillemet qui ouvre sa valeur
 * (`f"` de Python compris). Un espace échappé compte (`Authorization:\ Basic\ …`).
 */
const EN_TETE =
  /\b(?:proxy-)?(authorization|(?:set-)?cookie)["']?(?:[ \t]|\\(?=[ \t]))*[:=](?:[ \t]|\\(?=[ \t]))*([fFbBrRuU]{0,2}["'`])?/gi;
/**
 * Escouade (#907) : {@link EN_TETE}, dont les guillemets peuvent être échappés, après le nom comme
 * devant la valeur : `\"Authorization\":\"Basic …\"` d'un JSON dans une chaîne shell,
 * `-H \"Cookie: …\"`, `` `"Authorization`": `` ou `""Authorization"": ` de PowerShell. Lu par le
 * dernier masque d'un passage ({@link masquerLesGuillemetsEchappes}), qui ne garde que les en-têtes
 * échappés ({@link GUILLEMET_ECHAPPE}) ou doublés ({@link EN_TETE_DOUBLE}).
 */
const EN_TETE_ECHAPPE =
  /\b(?:proxy-)?(authorization|(?:set-)?cookie)(?:`["']|""|\\{0,15}["'])?(?:[ \t]|\\(?=[ \t]))*[:=](?:[ \t]|\\(?=[ \t]))*([fFbBrRuU]{0,2}(?:`["']|""|\\{0,15}["'`]))?/gi;
/**
 * Escouade (#907) : un en-tête entre guillemets doublés de PowerShell, nom et valeur :
 * `""Authorization"": ""Basic …""` d'un `-Body "{…}"`.
 */
const EN_TETE_DOUBLE = /^[\w-]+""[\s\S]*""$/;
/** Le préfixe d'une chaîne de Python, devant le guillemet qui ouvre la valeur d'un en-tête. */
const PREFIXE_DE_CHAINE = /^[fFbBrRuU]{0,2}/;
/** Les schémas d'un en-tête `Authorization`, que suit le secret (`Bearer` a son propre masque). */
const SCHEMAS =
  /^(?:basic|token|digest|negotiate|ntlm|apikey|api-key|key|oauth|hmac|aws4-hmac-sha256|sharedkey|sharedkeylite|ssws|splunk|geniekey|hawk|jwt|bot|dpop|signature|mac|kerberos)$/i;
/**
 * Escouade (#869) : les schémas dont le secret est une liste de paramètres, que le masque prend en
 * entier : `Digest username="…", response="…"`, `OAuth …, oauth_signature="…"`,
 * `AWS4-HMAC-SHA256 Credential=…, Signature=…`.
 */
const SCHEMAS_A_PARAMETRES =
  /^(?:digest|oauth|signature|hawk|mac|aws4-hmac-sha256)$/i;
/** Des espaces, échappés ou non, entre le schéma et le secret. */
const APRES_LE_SCHEMA = /(?:[ \t]|\\(?=[ \t]))+(?=\S)/y;

/**
 * Escouade (#869) : vrai quand ce `cookie=` est le nom d'un cookie, pas un en-tête : il suit un `;`
 * (`Cookie: session=…; cookie=…`) ou fait partie d'un nom (`auth-cookie=…`, `; set-cookie=…`). Il
 * coupait la valeur du cookie précédent, qui passait en clair.
 */
function nomDUnCookie(texte: string, trouve: RegExpExecArray): boolean {
  if (!/cookie$/i.test(trouve[1] ?? "")) return false;
  if (/[:=]/.exec(trouve[0])?.[0] !== "=") return false;
  let avant = trouve.index;
  if (/[\w-]/.test(texte.charAt(avant - 1))) return true;
  while (avant > 0 && /[ \t]/.test(texte.charAt(avant - 1))) avant--;
  return texte.charAt(avant - 1) === ";";
}

/**
 * Escouade (#869) : la fin d'une liste de paramètres après un schéma ({@link SCHEMAS_A_PARAMETRES}),
 * depuis `debut` : la fin de la chaîne de l'en-tête (`fermant`, hors d'un guillemet échappé), de sa
 * ligne, ou l'en-tête suivant, espaces de fin exclues.
 */
function finDesParametres(
  texte: string,
  debut: number,
  limite: number,
  fermant: string,
): number {
  let fin = debut;
  while (fin < limite && texte.charAt(fin) !== "\n") {
    const car = texte.charAt(fin);
    if (car === fermant) break;
    fin += car === "\\" ? 2 : 1;
  }
  fin = Math.min(fin, limite);
  while (fin > debut && /[ \t\r]/.test(texte.charAt(fin - 1))) fin--;
  return fin;
}

/**
 * Escouade (#844) : la valeur d'un en-tête `Authorization` ou `Cookie`, que le masque laissait
 * lisible. Après un schéma connu, le secret qui le suit : `Authorization: Basic [private value]`,
 * `Authorization: token [private value]` ; `Bearer` garde son masque ({@link masquerApresBearer}).
 * Un secret entre guillemets aussi (`Authorization: Basic "[private value]`), sauf quand ce guillemet
 * ferme la chaîne de l'en-tête (`{"Authorization": "Basic " + identifiants}`).
 * Sans schéma connu, le premier mot, qui est alors le secret (`Authorization: sk_…`). Pour `Cookie`
 * et `Set-Cookie`, toute la valeur jusqu'à la fin de sa chaîne ou de sa ligne, quand elle porte un
 * `=` (`Cookie: session=…; theme=…`) : une valeur sans `=` n'est pas un cookie
 * (`cookie: { secure: true }`). La valeur d'un cookie s'arrête à l'en-tête suivant : plusieurs
 * en-têtes sur une ligne se lisent chacun une fois, et le masque reste linéaire. Comme après un nom,
 * une forme permise sur le reste de la ligne passe (`Authorization: $AUTH_HEADER`). Sans
 * `formesPermises`, aucune ne passe.
 *
 * Escouade (#907) : avec `echappes`, seulement un en-tête dont un guillemet est échappé
 * ({@link EN_TETE_ECHAPPE}) : `\"Authorization\":\"Basic …\"`, `\"Cookie\":\"session=…\"`. Sa
 * valeur entre guillemets échappés va jusqu'au même guillemet, échappé de même
 * ({@link fermantEchappe}). Sans `echappes`, le masque d'avant #907, signe pour signe.
 *
 * Escouade (#924) : une valeur déjà masquée se passe avant d'être lue, et le masque reste
 * linéaire.
 */
export function masquerUnEnTete(
  texte: string,
  formesPermises = true,
  echappes = false,
): string {
  let rendu = "";
  let copie = 0;
  const permise = valeursPermises(texte, formesPermises);
  const trouves = [...texte.matchAll(echappes ? EN_TETE_ECHAPPE : EN_TETE)];
  // Escouade (#869) : le début de l'en-tête suivant, pour chacun. Un nom de cookie
  // ({@link nomDUnCookie}) n'en commence pas un : il fait partie de la valeur qu'il suit.
  const suivants: number[] = [];
  let prochain = texte.length;
  for (let rang = trouves.length - 1; rang >= 0; rang--) {
    const trouve = trouves[rang] as RegExpExecArray;
    suivants[rang] = prochain;
    if (!nomDUnCookie(texte, trouve)) prochain = trouve.index;
  }
  // La fin de la dernière valeur lue jusqu'à l'en-tête suivant : un nom de cookie qu'elle a lu ne
  // se relit pas, et le masque reste linéaire.
  let lu = 0;
  for (const [rang, trouve] of trouves.entries()) {
    const apres = trouve.index + trouve[0].length;
    const enTeteSuivant = suivants[rang] ?? texte.length;
    if (trouve.index < copie || trouve.index < lu) continue;
    let debut = apres;
    let fin: number;
    // Le guillemet qui ouvre la valeur, son échappement compris (#907) : `"`, `\"`, `` `" ``, `""`.
    const ouvrant = (trouve[2] ?? "").replace(PREFIXE_DE_CHAINE, "");
    // Un en-tête sans guillemet échappé a été lu par le masque d'avant #907. `""` n'ouvre la
    // valeur que d'un nom entre `""` : `"Authorization": ""` est une valeur vide.
    if (
      echappes &&
      !(ouvrant === '""' ? EN_TETE_DOUBLE : GUILLEMET_ECHAPPE).test(trouve[0])
    )
      continue;
    if (/cookie$/i.test(trouve[1] ?? "")) {
      const guillemet = ouvrant.slice(-1);
      // Escouade (#907) : une valeur entre guillemets échappés va jusqu'au même guillemet, échappé
      // de même ({@link fermantEchappe}) ; jamais fermée, jusqu'à la fin de sa ligne ou à l'en-tête
      // suivant.
      const fermant =
        ouvrant.length > 1
          ? fermantEchappe(texte, debut, ouvrant, enTeteSuivant)
          : -1;
      fin = fermant === -1 ? debut : fermant;
      while (
        fermant === -1 &&
        fin < enTeteSuivant &&
        texte.charAt(fin) !== "\n" &&
        (guillemet === ""
          ? !/["'`]/.test(texte.charAt(fin))
          : ouvrant.length > 1 || texte.charAt(fin) !== guillemet)
      )
        fin++;
      lu = fin;
      while (fin > debut && /[ \t\r]/.test(texte.charAt(fin - 1))) fin--;
      if (!texte.slice(debut, fin).includes("=")) continue;
    } else {
      // Escouade (#924, revue de la PR 919) : une valeur déjà masquée se passe avant d'être lue.
      // Lue jusqu'au premier blanc, que `[private value]` ne finit pas, puis passée, elle se
      // relisait jusqu'à la fin du texte à chaque en-tête : `Authorization:[private value]` répété
      // prenait 6,7 s sur 200 000 caractères, et `\"Authorization\":\"[private value]\\` répété
      // autant. Le masque est le même : une telle valeur était passée après sa lecture.
      if (texte.startsWith(MASQUE, debut)) continue;
      // Escouade (#907) : une valeur entre guillemets échappés va jusqu'au même guillemet, échappé
      // de même, avant l'en-tête suivant ({@link fermantEchappe}) : espaces compris
      // (`\"Authorization\": \"correct horse …\"`), et sans prendre l'en-tête qui la suit dans le
      // même objet (`\"Basic …\",\"Authorization\": \"token …\"`). Vide (`\"\"`), il n'y a rien à
      // masquer. Elle ne se lit pas au-delà de ce guillemet : une valeur vide, que le masque passe,
      // faisait lire à chaque en-tête le mot qui la suit jusqu'à sa fin (`""Authorization"":""`
      // répété : 17 s sur 200 000 caractères).
      const fermant =
        echappes && ouvrant.length > 1
          ? fermantEchappe(texte, debut, ouvrant, enTeteSuivant)
          : -1;
      const borne = fermant === -1 ? texte.length : fermant;
      fin = debut;
      while (fin < borne && !/[\s"'`\\]/.test(texte.charAt(fin))) fin++;
      const schema = texte.slice(debut, fin);
      if (SCHEMAS.test(schema)) {
        APRES_LE_SCHEMA.lastIndex = fin;
        if (!APRES_LE_SCHEMA.test(texte)) continue;
        debut = APRES_LE_SCHEMA.lastIndex;
        // Le guillemet qui ferme la chaîne de l'en-tête suit le schéma : `"Basic " + identifiants`,
        // `\"Basic \" + identifiants` (#907).
        if (ouvrant !== "" && texte.startsWith(ouvrant, debut)) continue;
        fin = SCHEMAS_A_PARAMETRES.test(schema)
          ? finDesParametres(texte, debut, enTeteSuivant, ouvrant.slice(-1))
          : finDuMot(texte, debut, borne);
      } else if (/^bearer$/i.test(texte.slice(debut, fin))) continue;
      else fin = finDuMot(texte, debut, borne);
      if (fermant !== -1) fin = fermant;
      // Escouade (#891, revue de la PR 896) : une valeur qui ouvre une substitution
      // (`Authorization: Basic $(echo -n admin:… | base64)`) va jusqu'à sa fin : le masque prenait
      // `$(echo`, laissait lisible le secret de la commande, et la valeur qui porte l'en-tête
      // perdait sa parenthèse. Pas une valeur déjà masquée, qui se saute : lue jusqu'au bout du
      // texte, puis sautée, elle se relisait à chaque en-tête, et le masque devenait quadratique
      // (`Authorization: [private value]$(` répété, seconde revue de la PR 896).
      if (!texte.startsWith(MASQUE, debut))
        fin = finDeLaSubstitution(texte, debut, fin, false);
    }
    if (fin === debut || texte.startsWith(MASQUE, debut)) continue;
    if (permise(debut, fin)) continue;
    rendu += `${texte.slice(copie, debut)}${MASQUE}`;
    copie = fin;
  }
  return rendu + texte.slice(copie);
}

/**
 * Pour un texte : vrai quand la valeur entre `debut` et `fin` est permise, sur le reste de sa
 * ligne ({@link restesSansSecret}) ou parce qu'elle ne porte que des variables
 * ({@link seulementDesVariables}). Sans `formesPermises`, rien n'est permis.
 */
function valeursPermises(
  texte: string,
  formesPermises: boolean,
): (debut: number, fin: number) => boolean {
  const finDuReste = restesSansSecret(texte);
  return (debut, fin) =>
    formesPermises &&
    (finDuReste(debut, false) !== -1 ||
      seulementDesVariables(texte.slice(debut, fin)));
}

/**
 * Une variable seule dans un mot, entre guillemets ou suivie de fermants : `$GITHUB_TOKEN`,
 * `"${PASS}"`. La même forme que {@link VARIABLE_SEULE}, en capitales sans chiffre, ou une variable
 * d'environnement de PowerShell (`-Token $env:API_TOKEN`, #869).
 */
const VARIABLE_DANS_UN_MOT =
  /^["'`]?\$(?:[A-Z_]+|\{[A-Za-z_.]+\}|[Ee][Nn][Vv]:[A-Za-z_]+)["'`;,)\]}]*$/;

/**
 * Escouade (#844) : vrai quand la valeur d'une option, d'un en-tête ou d'un cookie ne porte que
 * des variables : `curl -u $USER:$PASS`, `Authorization: token $GITHUB_TOKEN`,
 * `Cookie: session=$SESSION`. Une variable seule n'est pas un secret, même suivie d'autre chose sur
 * la ligne (une adresse) : la valeur est un mot du shell, lu seul.
 */
function seulementDesVariables(valeur: string): boolean {
  if (VARIABLE_DANS_UN_MOT.test(valeur)) return true;
  if (!valeur.includes("=")) return false;
  return valeur.split(";").every((cookie) => {
    const egal = cookie.indexOf("=");
    if (egal === -1) return cookie.trim() === "";
    return VARIABLE_DANS_UN_MOT.test(cookie.slice(egal + 1).trim());
  });
}

/**
 * Les commandes dont une option porte un secret sans le nommer. Depuis #869, les commandes LDAP
 * (`ldapsearch -w …`), `sqlcmd`, `bcp` et `osql` (`-P …`), `twine` (`-p …`), `zip` et `unzip`
 * (`-P …`).
 */
const COMMANDES =
  /^(?:curl|https?|sshpass|redis-cli|(?:mysql|mariadb)[\w-]*|mongo(?:sh|dump|restore|export|import)?|ldap[a-z]*|sqlcmd|bcp|osql|twine|zip|unzip)$/;
/** Escouade (#869) : les commandes dont `-P` prend le mot de passe (ailleurs, souvent un port). */
const MOT_DE_PASSE_EN_P = /^(?:sqlcmd|bcp|osql|zip|unzip)$/;
/** Aucune commande : une option longue à un seul tiret se lit sans elles. */
const AUCUNE_COMMANDE: ReadonlySet<string> = new Set();

/**
 * Escouade (#869) : le nom d'une commande tel que le masque la reconnaît, depuis le mot qui la
 * porte : sans ce qui l'ouvre (`(`, un guillemet, `$`, `\`), ni son dossier (`/usr/bin/`,
 * `C:\Windows\System32\`), et, sous Windows, sans `.exe`, en minuscules (`curl.exe`, `MySQL.exe`).
 *
 * Escouade (#891) : ni ce qui précède la dernière substitution du mot. Une substitution collée à
 * une autre (`"$(cat f)$(mysql -p…)"`) donne le mot `f)$(mysql`, dont la commande est `mysql` : le
 * masque ne la reconnaissait pas, et son mot de passe passait en clair. Escouade (#898) : la
 * dernière substitution se cherche une fois par mot ({@link commandesDesMots}), qui passe ici ce
 * qui la suit ; le dossier se cherche depuis la fin, sans expression régulière qui relise le mot.
 */
function nomDeCommande(apresLaSubstitution: string): string {
  const nom = apresLaSubstitution.replace(/^[("'`$\\]+/, "");
  const dossier = Math.max(nom.lastIndexOf("/"), nom.lastIndexOf("\\"));
  const commande = nom.slice(dossier + 1);
  return /\.exe$/i.test(commande)
    ? commande.slice(0, -4).toLowerCase()
    : commande;
}

/** Ce que le masque garde d'un mot : sa commande ({@link nomDeCommande}), et si elle est connue. */
type CommandeDuMot = { commande: string; connue: boolean };

/**
 * Escouade (#898) : pour un texte, la commande du mot lu de `debut` à `fin` ({@link nomDeCommande}),
 * après la dernière substitution du mot (`$(` ou `` ` ``) qui commence à `debut` ou après (#891).
 * Une substitution relue reprend dans un mot déjà lu, à chaque niveau d'un mot imbriqué
 * (`-u$(-u$(…x)x)`) : la dernière substitution du mot se cherche une fois, et la commande qui la
 * suit ne se lit qu'une fois. Chaque niveau relisait la fin du mot : 4 s pour 200 000 caractères.
 */
function commandesDesMots(
  texte: string,
): (debut: number, fin: number) => CommandeDuMot {
  // Le mot lu, sa dernière substitution `$(` et son dernier `` ` `` (-1 : aucun).
  let debutDuMot = -1;
  let finDuMot = -1;
  let dollar = -1;
  let accent = -1;
  // La commande lue, depuis la position qui suit la dernière substitution.
  let depuis = -1;
  let lue: CommandeDuMot = { commande: "", connue: false };
  return (debut, fin) => {
    if (fin !== finDuMot || debut < debutDuMot) {
      debutDuMot = debut;
      finDuMot = fin;
      const mot = texte.slice(debut, fin);
      const dernierDollar = mot.lastIndexOf("$(");
      const dernierAccent = mot.lastIndexOf("`");
      dollar = dernierDollar === -1 ? -1 : debut + dernierDollar;
      accent = dernierAccent === -1 ? -1 : debut + dernierAccent;
      depuis = -1;
    }
    const substitution = Math.max(
      dollar >= debut ? dollar + 2 : debut,
      accent >= debut ? accent + 1 : debut,
    );
    if (substitution !== depuis) {
      depuis = substitution;
      lue = commandeLue(texte.slice(substitution, fin));
    }
    return lue;
  };
}

/**
 * Escouade (#898, revue de la PR 910) : les commandes des mots courts déjà lus, gardées d'un texte à
 * l'autre, au plus {@link COMMANDES_GARDEES} : un mot répété (`` -u`") `` répété) ne repasse plus
 * par {@link nomDeCommande} et {@link COMMANDES} à chaque fois. Un mot long n'y entre pas : le
 * retrouver coûterait sa longueur.
 */
const COMMANDES_LUES = new Map<string, CommandeDuMot>();
const COMMANDES_GARDEES = 4_096;
const MOT_COURT = 64;

/** La commande que nomme ce qui suit la dernière substitution d'un mot. */
function commandeLue(apresLaSubstitution: string): CommandeDuMot {
  const court = apresLaSubstitution.length <= MOT_COURT;
  const gardee = court ? COMMANDES_LUES.get(apresLaSubstitution) : undefined;
  if (gardee !== undefined) return gardee;
  const commande = nomDeCommande(apresLaSubstitution);
  const lue = { commande, connue: COMMANDES.test(commande) };
  if (court) {
    if (COMMANDES_LUES.size >= COMMANDES_GARDEES) COMMANDES_LUES.clear();
    COMMANDES_LUES.set(apresLaSubstitution, lue);
  }
  return lue;
}

/** Des espaces, puis un mot : ce que le masque des options lit, depuis une position. */
const BLANCS_AVANT_UN_MOT = /\s*/y;
const MOT_DU_SHELL = /\S+/y;

/**
 * Escouade (#898) : pour un texte, le mot qui suit une position (`\S+`, après des espaces), ou
 * `undefined` à la fin du texte. Une lecture qui reprend dans le dernier mot lu (une substitution
 * relue, `-u$(-u$(…`) en garde la fin, sans relire le mot.
 */
function motsDuShell(
  texte: string,
): (depuis: number) => { debut: number; fin: number } | undefined {
  let debutDuMot = -1;
  let finDuMot = -1;
  return (depuis) => {
    if (depuis >= texte.length) return undefined;
    let debut = depuis;
    if (debut < debutDuMot || debut >= finDuMot) {
      BLANCS_AVANT_UN_MOT.lastIndex = depuis;
      BLANCS_AVANT_UN_MOT.test(texte);
      debut = BLANCS_AVANT_UN_MOT.lastIndex;
      if (debut >= texte.length) return undefined;
      if (debut < debutDuMot || debut >= finDuMot) {
        MOT_DU_SHELL.lastIndex = debut;
        MOT_DU_SHELL.test(texte);
        debutDuMot = debut;
        finDuMot = MOT_DU_SHELL.lastIndex;
      }
    }
    return { debut, fin: finDuMot };
  };
}
/** Les premiers mots d'une option qui ne prend pas de secret : `--ask-pass`, `--no-password`, `--with-token`. */
const DRAPEAUX = new Set([
  "ask",
  "no",
  "with",
  "prompt",
  "use",
  "require",
  "skip",
  "show",
  "hide",
  "generate",
  "save",
  "store",
  "forget",
]);
/** Ce qui suit une option sans être sa valeur : une autre option, une redirection, un enchaînement. */
const PAS_UNE_VALEUR = /^(?:-|\d?[<>]|[|&;]|\\$)/;
/**
 * La valeur que `--secret` reçoit sans être un secret : le nom et la source d'un secret de BuildKit
 * (`docker build --secret id=npmrc,src=.npmrc`), la façon sûre de lui en passer un.
 */
const REFERENCE_DE_SECRET = /^["']?(?:id|src|source|env|type|target|required)=/;

/** Ce que prend une option qui attend sa valeur. */
type Attente =
  | "entier" // tout le mot : `--password …`, `sshpass -p …`
  | "compte" // après le premier `:` : `curl -u compte:…`
  | "auth" // après le premier `:`, ou tout le mot : `http --auth compte:…`, `--auth <jeton>`
  | "cookie"; // tout le mot, s'il porte un `=` : `curl -b session=…`

/**
 * Pour le nom d'une option longue sans `=` : ce qu'elle attend. Une option dont le nom est celui d'un
 * secret ({@link nomDeSecret} et les noms connus : `--password`, `--api-key`, `--client-secret`,
 * `--registry-password`), ou qui finit par `auth`, prend le mot suivant ; pas un drapeau
 * ({@link DRAPEAUX}), ni une option qui dit ce qu'est le secret (`--password-stdin`, `--token-file`).
 */
function attenteDeLOption(
  nom: string,
  commandes: ReadonlySet<string>,
): Attente | undefined {
  if (commandes.has("curl")) {
    if (nom === "user" || nom === "proxy-user") return "compte";
    if (nom === "cookie") return "cookie";
  }
  if ((commandes.has("http") || commandes.has("https")) && nom === "auth")
    return "auth";
  const mots = motsDuNom(nom).split("_");
  if (DRAPEAUX.has(mots[0] ?? "")) return undefined;
  if (mots.at(-1) === "auth") return "entier";
  return nommeUnSecret(nom, SECRET_DEVANT_UNE_VALEUR) ? "entier" : undefined;
}

/**
 * Pour une option courte (`-u`, `-pX`) : ce qu'elle attend, et où commence sa valeur si elle y est
 * collée. `-u`, `-U` (avec `-su`) et `-b` de `curl`, `-a` de httpie et de `redis-cli`, `-p` de
 * `sshpass`, des commandes de MongoDB et d'une commande `… login` (`docker login -p …`), et `-p`
 * collé à sa valeur pour MySQL et MariaDB (`mysql -p…` ; seul, `-p` y demande le mot de passe).
 * Depuis #869, `-w` des commandes LDAP, `-P` de `sqlcmd`, `bcp`, `osql`, `zip` et `unzip`, et `-p`
 * de `twine`.
 */
function attenteDeLOptionCourte(
  mot: string,
  commandes: ReadonlySet<string>,
  login: boolean,
): [Attente, number] | undefined {
  if (commandes.has("curl")) {
    if (/^-[A-Za-z]*[uU]$/.test(mot)) return ["compte", -1];
    if (/^-[uU]./.test(mot)) return ["compte", 2];
    if (mot === "-b") return ["cookie", -1];
    if (/^-b./.test(mot)) return ["cookie", 2];
  }
  const courte = /^-([A-Za-z])(.*)$/.exec(mot);
  if (!courte) return undefined;
  const [, option, collee = ""] = courte;
  const position = collee === "" ? -1 : 2;
  const httpie = commandes.has("http") || commandes.has("https");
  if (option === "a" && httpie) return ["auth", position];
  if (option === "a" && commandes.has("redis-cli")) return ["entier", position];
  // Escouade (#869) : `-w` des commandes LDAP (`ldapsearch -w …`), `-P` de `sqlcmd` ou de `zip`.
  for (const commande of commandes) {
    if (option === "w" && commande.startsWith("ldap"))
      return ["entier", position];
    if (option === "P" && MOT_DE_PASSE_EN_P.test(commande))
      return ["entier", position];
  }
  if (option !== "p") return undefined;
  if (commandes.has("sshpass") || commandes.has("twine") || login)
    return ["entier", position];
  for (const commande of commandes) {
    if (commande.startsWith("mongo")) return ["entier", position];
    if (/^(?:mysql|mariadb)/.test(commande) && collee !== "")
      return ["entier", position];
  }
  return undefined;
}

/** Une substitution de commande du shell : `$(…)`, ou entre `` ` ``. */
const SUBSTITUTION = /\$\(|`/;
/**
 * Escouade (#891, revue de la PR 896) : un `` ` `` en tête du mot, après un guillemet, ouvre une
 * substitution, même dans une substitution relue (`` -u `sshpass -p … ssh h cat u` ``) : un `` ` ``
 * qui la ferme finit un mot.
 */
const ACCENT_GRAVE_EN_TETE = /["']?`/y;
/** Une suite de signes qui ne sont pas des blancs : un mot, ou rien. */
const SUITE_SANS_BLANC = /\S*/y;

/**
 * Pour un texte : dans une substitution relue, la position qui suit la substitution que porte le
 * mot à `debut`, ou -1. C'est le premier `$(` du mot depuis `debut` (#869 ; pas `` ` `` : dans une
 * substitution relue, il la ferme plus souvent qu'il n'en ouvre une autre), ou un `` ` `` en tête.
 *
 * Escouade (#898) : la fin du mot et le premier `$(` qui suit une position se gardent d'un appel à
 * l'autre. `\S*?\$\(` relisait le mot jusqu'à sa fin à chaque niveau d'un mot imbriqué sans `$(`
 * (`` curl -u`-u`…`` ``) : suivi d'une ligne que le masque relit, il prenait 7 s sur 200 000
 * caractères.
 */
function substitutionsImbriquees(texte: string): (debut: number) => number {
  let debutDuMot = 0;
  let finDuMot = 0;
  // Le premier `$(` du texte depuis `depuis`, ou -1.
  let depuis = -1;
  let dollar = -1;
  return (debut) => {
    if (debut < debutDuMot || debut >= finDuMot) {
      SUITE_SANS_BLANC.lastIndex = debut;
      SUITE_SANS_BLANC.test(texte);
      debutDuMot = debut;
      finDuMot = SUITE_SANS_BLANC.lastIndex;
    }
    if (depuis === -1 || debut < depuis || (dollar !== -1 && debut > dollar)) {
      depuis = debut;
      dollar = texte.indexOf("$(", debut);
    }
    if (dollar !== -1 && dollar < finDuMot) return dollar + 2;
    ACCENT_GRAVE_EN_TETE.lastIndex = debut;
    return ACCENT_GRAVE_EN_TETE.test(texte)
      ? ACCENT_GRAVE_EN_TETE.lastIndex
      : -1;
  };
}

/**
 * Escouade (#891, revue de la PR 896) : la fin d'une valeur lue de `debut` à `fin`, qui ferme
 * chaque substitution qu'elle ouvre. Une valeur dont la lecture s'arrête dans une substitution
 * (`"$(bash -c "redis-cli`, le guillemet intérieur ferme la chaîne) va jusqu'à la `)` ou au `` ` ``
 * qui la ferme, puis jusqu'à la fin de son mot : le masque prenait la commande, et le secret de ses
 * options passait en clair. Sans fermeture, elle va jusqu'à la fin du texte, ouverte
 * ({@link valeurOuverte}). Chaque signe se lit une fois.
 */
function finDeLaSubstitution(
  texte: string,
  debut: number,
  fin: number,
  jusquALaFinDuMot = true,
): number {
  let ouvertes = 0;
  let accent = false;
  let i = debut;
  for (; i < texte.length && (i < fin || ouvertes > 0 || accent); i++) {
    const car = texte.charAt(i);
    if (car === "$" && texte.charAt(i + 1) === "(") {
      ouvertes++;
      i++;
    } else if (car === ")" && ouvertes > 0) ouvertes--;
    else if (car === "`") accent = !accent;
  }
  if (i <= fin) return fin;
  if (i >= texte.length) {
    valeurOuverte = true;
    return texte.length;
  }
  while (
    jusquALaFinDuMot &&
    i < texte.length &&
    !/[\s);]/.test(texte.charAt(i))
  )
    i++;
  return i;
}

/**
 * Escouade (#891, revue de la PR 896) : vrai quand la valeur entre `debut` et `fin` porte, hors de
 * ses substitutions et de ses guillemets, du texte collé à elles : `"$(…):P@ss"`, `"P@ss$(…)"`,
 * `"$(…)"x`. Chaque signe se lit une fois.
 */
function colleASaSubstitution(
  texte: string,
  debut: number,
  fin: number,
): boolean {
  let ouvertes = 0;
  let accent = false;
  for (let i = debut; i < fin; i++) {
    const car = texte.charAt(i);
    if (car === "$" && texte.charAt(i + 1) === "(") {
      ouvertes++;
      i++;
    } else if (car === ")" && ouvertes > 0) ouvertes--;
    else if (car === "`") accent = !accent;
    else if (ouvertes === 0 && !accent && car !== '"' && car !== "'")
      return true;
  }
  return false;
}

/**
 * Escouade (#844) : la valeur d'une option séparée de son nom par une espace, que le masque laissait
 * lisible (`docker login --password …`, `sshpass -p …`, `mysql -p…`, `curl -u compte:…`,
 * `http --auth …`). Le texte se lit mot par mot, commande par commande (une ligne, ou ce qui suit
 * `;`, `|`, `&&`) ; une option ne compte que dans une commande qui la lit ainsi (`-p` est un port
 * pour `ssh`, `-u` un compte sans secret pour `docker run`). Comme après un nom, une forme permise
 * sur le reste de la ligne passe. Sans `formesPermises`, aucune ne passe.
 *
 * Escouade (#869) : aussi une option longue à un seul tiret (`java -jar … -password …`,
 * `New-LocalUser -Password …`, `keytool -storepass …`), une commande écrite pour Windows
 * (`curl.exe`), les options de mot de passe de `ldapsearch -w`, `sqlcmd -P`, `twine -p` et
 * `zip -P`, et une valeur laissée en clair qui porte une commande (`curl --user="$(…)"`) : ses mots
 * se lisent comme une commande, et un secret qu'ils portent est masqué.
 */
export function masquerLesOptions(
  texte: string,
  formesPermises = true,
): string {
  let rendu = "";
  let copie = 0;
  const permise = valeursPermises(texte, formesPermises);
  let commandes = new Set<string>();
  const substitutionImbriquee = substitutionsImbriquees(texte);
  let login = false;
  let attente: Attente | undefined;
  let nomDeLOption = "";
  let finPrecedente = 0;
  let motPrecedent = "";
  // Escouade (#869) : la fin de la valeur dont le masque relit la substitution, et les commandes
  // lues avant elle, que la substitution ne fait pas oublier.
  let relecture = -1;
  let commandesDeLaValeur: ReadonlySet<string> = new Set();
  let loginDeLaValeur = false;
  // Escouade (#891) : la fin de la dernière valeur imbriquée jugée puis relue. Une valeur
  // imbriquée qui commence avant elle relit un texte déjà lu : elle n'est jugée en entier que tant
  // que le masque n'a pas relu deux fois la longueur du texte (revue de la PR 896). Au-delà, ses
  // mots seuls sont jugés, et le masque reste linéaire.
  let jugeeJusqua = -1;
  let relectureRestante = 2 * texte.length + 1_000;
  // Escouade (#891, seconde revue de la PR 896) : ce que le masque peut encore lire de valeurs
  // jamais fermées et permises, avant qu'elles emportent la suite du texte comme avant.
  let ouverteRestante = 2 * texte.length + 1_000;
  // Escouade (#891, revue de la PR 896) : vrai quand la valeur, lue de `debutDuMot` à `fin`, colle
  // du texte à sa substitution (`-b "$(…):…"`, `--user="…$(…)"`) et qu'un secret y est déjà masqué,
  // dans sa substitution, par une règle ou un passage d'avant : elle est alors masquée en entier.
  // Le texte collé n'est jugé par aucune règle, et le secret masqué dit qu'il peut en être un.
  const masquerSiCollee = (debutDuMot: number, fin: number) => {
    if (
      debutDuMot < copie ||
      !colleASaSubstitution(texte, debutDuMot, fin) ||
      !texte.slice(debutDuMot, fin).includes(MASQUE)
    )
      return false;
    rendu += `${texte.slice(copie, debutDuMot)}${MASQUE}`;
    copie = fin;
    return true;
  };
  // Où reprendre la lecture quand une valeur se relit, ou -1.
  let reprise = -1;
  // Vrai quand la valeur, lue de `debutDuMot` à `fin`, est masquée.
  const juger = (debutDuMot: number, fin: number, genre: Attente) => {
    // Une valeur jamais fermée emporte la suite, que le masque ne lit plus : dans le doute, elle
    // est masquée, même sans `:` ni `=` (`curl -u(x --password …`).
    const ouverte = valeurOuverte;
    const valeur = texte.slice(debutDuMot, fin);
    let debut = debutDuMot;
    if (genre === "compte" || genre === "auth") {
      const deuxPoints = valeur.indexOf(":");
      if (deuxPoints !== -1) debut += deuxPoints + 1;
      else if (genre === "compte" && !ouverte) return false;
    }
    if (genre === "cookie" && !valeur.includes("=") && !ouverte) return false;
    if (nomDeLOption === "secret" && REFERENCE_DE_SECRET.test(valeur))
      return false;
    if (debut >= fin || debut < copie || texte.startsWith(MASQUE, debut))
      return false;
    if (permise(debut, fin)) return false;
    // Escouade (#891, revue de la PR 896) : un compte qui porte une commande avant son `:`
    // (`-u "$(curl -b session=… https://…)"`, `-u "$(redis-cli -a … get a:b)"`) se masque depuis
    // son début. Le `:` peut être celui d'une adresse ou d'un argument de la commande : masquer
    // après lui laissait lisible le secret de la commande, que le masque ne relit pas.
    if (debut > debutDuMot && SUBSTITUTION.test(texte.slice(debutDuMot, debut)))
      debut = Math.max(debutDuMot, copie);
    rendu += `${texte.slice(copie, debut)}${MASQUE}`;
    copie = fin;
    return true;
  };
  // La fin de la valeur qui commence à `debutDuMot`, masquée ou non, ou, quand elle se relit,
  // l'endroit où reprendre la lecture (`reprise`).
  const masquer = (debutDuMot: number, genre: Attente) => {
    reprise = -1;
    // Escouade (#869) : dans une substitution que le masque relit, une valeur qui en porte une
    // autre se relit depuis elle : ses mots se lisent à leur tour.
    if (debutDuMot < relecture) {
      const substitution = substitutionImbriquee(debutDuMot);
      if (substitution !== -1) {
        // Escouade (#891) : elle est d'abord jugée en entier, comme hors d'une substitution. Un
        // secret collé à la substitution qu'elle porte (`sshpass -p "$(cat pfx)…"`,
        // `mysql -p…$(date)`) passait en clair. Une fois jugée et laissée en clair, les valeurs
        // imbriquées en elle ne sont plus jugées que par leurs mots : aucune ne relit le texte
        // qu'une autre a lu, et le masque reste linéaire. Une valeur dont la lecture coupe une
        // substitution (`"$(bash -c "redis-cli`) va jusqu'à sa fin ({@link finDeLaSubstitution}) :
        // le masque prenait la commande, et le secret de ses options passait en clair (revue de la
        // PR 896).
        if (debutDuMot >= jugeeJusqua || relectureRestante > 0) {
          let fin = finDuJeton(texte, debutDuMot, "");
          if (!valeurOuverte) fin = finDeLaSubstitution(texte, debutDuMot, fin);
          if (debutDuMot < jugeeJusqua) relectureRestante -= fin - debutDuMot;
          jugeeJusqua = Math.max(jugeeJusqua, fin);
          if (
            juger(debutDuMot, fin, genre) ||
            valeurOuverte ||
            debutDuMot < copie
          )
            return fin;
          if (masquerSiCollee(debutDuMot, fin)) return fin;
        }
        reprise = substitution;
        return reprise;
      }
    }
    let fin = finDuJeton(texte, debutDuMot, "");
    if (!valeurOuverte) fin = finDeLaSubstitution(texte, debutDuMot, fin);
    if (juger(debutDuMot, fin, genre)) return fin;
    // Escouade (#891, seconde revue de la PR 896) : une valeur jamais fermée et laissée en clair,
    // parce que permise sur sa ligne (`` U=`op read x --password $PASS` ``, l'accent grave lu comme
    // une chaîne), ne fait plus sauter la suite du texte : la lecture reprend à la ligne suivante.
    // Le masque ne lisait plus les options des lignes suivantes, et leur secret passait en clair.
    // Tant que le masque n'a pas lu deux fois la longueur du texte : au-delà, la valeur emporte la
    // suite comme avant, et le masque reste linéaire.
    if (
      valeurOuverte &&
      debutDuMot >= copie &&
      debutDuMot >= relecture &&
      ouverteRestante > 0
    ) {
      ouverteRestante -= fin - debutDuMot;
      const finDeLigne = texte.indexOf("\n", debutDuMot);
      return finDeLigne === -1 ? fin : finDeLigne;
    }
    if (valeurOuverte || debutDuMot < copie || debutDuMot < relecture)
      return fin;
    // Escouade (#869) : une valeur fermée et laissée en clair qui porte une commande
    // (`--user="$(op read x --password …)"`, `-u$(cat f; mysql -p…)`) se relit depuis cette
    // commande : le masque la sautait, et le secret de la commande passait en clair.
    const substitution = SUBSTITUTION.exec(texte.slice(debutDuMot, fin));
    if (!substitution) return fin;
    if (masquerSiCollee(debutDuMot, fin)) return fin;
    relecture = fin;
    commandesDeLaValeur = new Set(commandes);
    loginDeLaValeur = login;
    reprise = debutDuMot + substitution.index + substitution[0].length;
    return reprise;
  };
  // Une valeur collée à son option (`-u…`, `--user=…`) se saute comme une valeur séparée : une
  // parenthèse ou une chaîne jamais fermée ne se relit pas à chaque option, et le masque reste
  // linéaire. Sauf la substitution d'une valeur qui se relit (#869).
  const sauter = (fin: number) => {
    curseur = reprise !== -1 ? reprise : Math.max(curseur, fin);
    finPrecedente = curseur;
  };
  // Une autre commande commence. Dans une substitution relue, celles d'avant elle restent lues :
  // la commande qui la porte reprend après elle (#869).
  const autreCommande = (position: number) => {
    const dedans = position < relecture;
    commandes = new Set(dedans ? commandesDeLaValeur : []);
    login = dedans && loginDeLaValeur;
  };
  // Escouade (#898) : les mots se lisent un à un depuis le curseur. Une substitution relue reprend
  // dans un mot déjà lu, à chaque niveau d'un mot imbriqué (`curl -u$(-u$(…x)x)`) : la fin du mot
  // et sa commande sont gardées, et rien de ce qui suit ne lit le mot entier. Chaque niveau relisait
  // la fin du mot, et le masque était quadratique.
  const motSuivant = motsDuShell(texte);
  const commandeDuMot = commandesDesMots(texte);
  let curseur = 0;
  for (let lu = motSuivant(curseur); lu; lu = motSuivant(curseur)) {
    const { debut, fin: finDuMot } = lu;
    curseur = finDuMot;
    const mot = texte.slice(debut, finDuMot);
    // Une ligne commence une autre commande, sauf après un `\` en fin de ligne.
    if (
      texte.slice(finPrecedente, debut).includes("\n") &&
      motPrecedent !== "\\"
    ) {
      autreCommande(debut);
      attente = undefined;
    }
    finPrecedente = finDuMot;
    motPrecedent = mot;
    if (attente !== undefined && mot !== "\\") {
      const genre = attente;
      attente = undefined;
      if (!PAS_UNE_VALEUR.test(mot)) {
        // Escouade (#891) : une valeur qui est le nom d'une commande (`plink -pw curl -u …`) se
        // masque, et sa commande se lit aussi : ses options gardent leur secret.
        const commandeEnValeur = commandeDuMot(debut, finDuMot);
        if (commandeEnValeur.connue) commandes.add(commandeEnValeur.commande);
        curseur = masquer(debut, genre);
        finPrecedente = curseur;
        continue;
      }
    }
    const { commande, connue } = commandeDuMot(debut, finDuMot);
    if (connue) commandes.add(commande);
    if (commande === "login") login = true;
    const longue = /^--([A-Za-z][\w-]*)(=?)/.exec(mot);
    if (longue) {
      nomDeLOption = longue[1] ?? "";
      const genre = attenteDeLOption(nomDeLOption, commandes);
      // `--password=…` : le masque d'un nom l'a déjà lu ; `--user=…`, `--auth=…`, `--cookie=…` non.
      const dejaLu =
        genre === "entier" &&
        nommeUnSecret(nomDeLOption, SECRET_DEVANT_UNE_VALEUR);
      if (longue[2] === "") attente = genre;
      else if (genre !== undefined && !dejaLu)
        sauter(masquer(debut + longue[0].length, genre));
    } else if (mot.startsWith("-")) {
      nomDeLOption = "";
      const courte = attenteDeLOptionCourte(mot, commandes, login);
      if (courte) {
        const [genre, collee] = courte;
        if (collee === -1) attente = genre;
        else sauter(masquer(debut + collee, genre));
      }
      // Escouade (#869) : une option longue à un seul tiret (`-password …`, `-Password …` de
      // PowerShell, `-storepass …` de `keytool`, `-pw …` de PuTTY) prend le mot suivant, comme
      // `--password …`, quelle que soit la commande.
      const longueAUnTiret = /^-([A-Za-z][A-Za-z0-9-]+)$/.exec(mot);
      if (longueAUnTiret && attente === undefined)
        attente = attenteDeLOption(longueAUnTiret[1] ?? "", AUCUNE_COMMANDE);
    }
    if (finitUneCommande(texte, debut, finDuMot)) autreCommande(debut);
  }
  return rendu + texte.slice(copie);
}

/**
 * Vrai quand le mot de `debut` à `fin` finit une commande : son dernier signe est `;`, `|` ou `&`,
 * sans `\` devant lui. Escouade (#898) : lu à la fin du mot, sans expression qui relise le mot.
 */
function finitUneCommande(texte: string, debut: number, fin: number): boolean {
  return (
    /[;|&]/.test(texte.charAt(fin - 1)) &&
    (fin - debut === 1 || texte.charAt(fin - 2) !== "\\")
  );
}

/** Une variable seule, en mot de passe d'une adresse : `$DB_PASSWORD`, `${DB_PASSWORD}`. */
const VARIABLE_SEULE = /^\$(?:[A-Z_]+|\{[A-Za-z_.]+\})$/;

/**
 * Escouade (#844) : le mot de passe d'une adresse, que le masque laissait lisible :
 * `https://admin:[private value]@hôte`, `postgres://app:[private value]@db/app`. Il suit le premier
 * `:` du compte, entre `://` et le dernier `@` de l'autorité : un `@` non encodé reste dans le mot
 * de passe (`postgres://app:[private value]@db/app` pour `P@ssw0rd`). Une variable seule passe
 * (`postgres://app:${DB_PASSWORD}@db`). Sans `formesPermises`, elle ne passe pas.
 */
export function masquerLesAdresses(
  texte: string,
  formesPermises = true,
): string {
  let rendu = "";
  let copie = 0;
  for (
    let schema = texte.indexOf("://");
    schema !== -1;
    schema = texte.indexOf("://", schema + 3)
  ) {
    if (!/[A-Za-z0-9]/.test(texte.charAt(schema - 1))) continue;
    let fin = -1;
    let deuxPoints = -1;
    for (
      let i = schema + 3;
      i < texte.length && !/[\s/?#"'<>`\\]/.test(texte.charAt(i));
      i++
    ) {
      if (texte.charAt(i) === "@") fin = i;
      else if (deuxPoints === -1 && texte.charAt(i) === ":") deuxPoints = i;
    }
    if (fin === -1 || deuxPoints === -1 || deuxPoints > fin) continue;
    const debut = deuxPoints + 1;
    if (debut === fin || debut < copie) continue;
    if (formesPermises && VARIABLE_SEULE.test(texte.slice(debut, fin)))
      continue;
    rendu += `${texte.slice(copie, debut)}${MASQUE}`;
    copie = fin;
  }
  return rendu + texte.slice(copie);
}

/** Des espaces dans une phrase, insécables comprises. */
const BLANCS = "[ \\t\\u00a0\\u202f]";
/**
 * Les noms d'un secret dans une phrase, au singulier. Depuis #869, en deux groupes : les noms
 * français que peut suivre un mot qui les précise (« le mot de passe root est … »), et les autres ;
 * `secret`, seul, n'en est d'aucun ({@link PHRASE}).
 */
const NOMS_FRANCAIS_DANS_UNE_PHRASE = [
  "mot de passe",
  "mdp",
  "phrase de passe",
  "code secret",
].join("|");
const NOMS_DANS_UNE_PHRASE = [
  "jeton(?: d['’]acc[eè]s| d['’]api)?",
  "cl[ée]f?(?: d['’]api| api| secr[eè]te| priv[ée]e| d['’]acc[eè]s)",
  "password",
  "passphrase",
  "passcode",
  "api[ -]key",
  "access[ -]key",
  "secret[ -]key",
  "private[ -]key",
  "access[ -]token",
  "token",
].join("|");
/** Les verbes qui donnent sa valeur à un secret dans une phrase : « est », « is »… */
const VERBES = "est|[ée]tait|sera|reste|c['’]est|is|was|will be|remains";
/**
 * Escouade (#869) : un mot entre le nom et le verbe : ni espace, ni ponctuation qui finit une
 * phrase (un point n'y entre que suivi d'un autre signe : `admin@example.org`), ni guillemet double.
 * Ni un verbe : dans « le mot de passe is … », `is` est le verbe, et ce qui le suit le secret.
 */
const MOT_D_UN_COMPLEMENT = `(?!(?:${VERBES})(?![\\p{L}\\p{N}_]))(?:[^\\s:=,.;!?«»“”"]|\\.(?=[^\\s.])){1,40}`;
/** Les mots qui ouvrent un complément du nom : « de admin », « du compte root », `for admin`. */
const PREPOSITIONS = "de|du|des|pour|sur|chez|of|for|on|at|to";
/**
 * Ce qui suit un complément, sans quoi le complément ne se lit pas : le verbe, un `:` ou un `=`.
 */
const PUIS_LE_VERBE = `(?=${BLANCS}+(?:${VERBES})(?![\\p{L}\\p{N}_])|${BLANCS}*[:=])`;
/**
 * Escouade (#869) : un complément entre le nom et le verbe, que le masque ne lisait pas : une
 * préposition et jusqu'à quatre mots (« le mot de passe de admin est … », `the password for the
 * admin account is …`, « le mot de passe d'admin est … », « le mot de passe du compte : … »).
 */
const COMPLEMENT = `${BLANCS}+(?:(?:${PREPOSITIONS})(?:${BLANCS}+${MOT_D_UN_COMPLEMENT}){1,4}?|d['’]${MOT_D_UN_COMPLEMENT}(?:${BLANCS}+${MOT_D_UN_COMPLEMENT}){0,3}?)${PUIS_LE_VERBE}`;
/**
 * Les mots qui disent l'état d'un mot de passe sans en préciser un : « Mot de passe oublié : cliquez
 * ici », « Mot de passe expiré : … ». Ils ne sont pas un complément.
 */
const ETATS_D_UN_SECRET =
  "(?:oubli[ée]e?|perdue?|expir[ée]e?|incorrecte?|invalide|erron[ée]e?|requise?|obligatoire)(?![\\p{L}\\p{N}_])";
/**
 * Après un nom français, aussi un mot seul, qui le précise comme en français l'adjectif suit le nom
 * (« le mot de passe root est … », « mot de passe provisoire : … »), sauf un état
 * ({@link ETATS_D_UN_SECRET}). En anglais, ce mot précède le nom (`the root password is …`) : un
 * mot seul après `password` dit autre chose (`the password policy is strict`).
 */
const COMPLEMENT_FRANCAIS = `(?:${COMPLEMENT}|${BLANCS}+(?!${ETATS_D_UN_SECRET})${MOT_D_UN_COMPLEMENT}${PUIS_LE_VERBE})`;
/**
 * Un nom de secret dans une phrase, puis un verbe (« mon mot de passe est … », `My password is …`,
 * « … est le suivant : … ») ou un `:` ou un `=` (« la clé d'API : … »), puis le guillemet qui ouvre
 * la valeur. Depuis #869, un complément peut séparer le nom du verbe, du `:` ou du `=`
 * ({@link COMPLEMENT}), sauf après `secret` seul (`The secret to success is persistence`).
 * Les groupes : 1 et 2, un nom français et son complément ; 3 et 4, un autre nom et son
 * complément ; 5, `secret` ; 6, le verbe ; 7, le `:` qui le suit ; 8, le `:` ou le `=` ; 9, le
 * guillemet.
 */
const PHRASE = new RegExp(
  `(?<![\\p{L}\\p{N}_-])(?:(${NOMS_FRANCAIS_DANS_UNE_PHRASE})(?![\\p{L}\\p{N}_])(${COMPLEMENT_FRANCAIS})?|(${NOMS_DANS_UNE_PHRASE})(?![\\p{L}\\p{N}_])(${COMPLEMENT})?|(secret)(?![\\p{L}\\p{N}_]))(?:${BLANCS}+(${VERBES})(?:${BLANCS}+(?:le suivant|la suivante|the following|as follows))?${BLANCS}*(:?)|${BLANCS}*([:=]))${BLANCS}*([«“"'‘]${BLANCS}*)?`,
  "giu",
);
/** La ponctuation qui finit le mot d'une phrase sans en faire partie : « est expiré. », `is None)`. */
const PONCTUATION_DE_FIN = ".,;:!?»”’\"')]";
/** Le guillemet qui ferme chaque guillemet ouvrant. */
const GUILLEMETS_FERMANTS: Record<string, string> = {
  "«": "»",
  "“": "”",
  "‘": "’",
  '"': '"',
  "'": "'",
};
/**
 * Les mots courants qui suivent « est » ou « is » sans être un secret : « Votre mot de passe est
 * expiré », « The password is incorrect », `if password is None`. Un autre mot y est un secret.
 */
const MOTS_COURANTS = new Set(
  `à a au aux en dans sur sous chez par pour sans avec de du des d le la les l un une ce cet cette
  ces celui celle mon ma mes ton ta tes son sa ses notre nos votre vos leur leurs pas plus ne n non
  toujours jamais déjà encore bien mal très trop assez aussi alors ensuite maintenant désormais ici
  là identique différent différente faux fausse vrai vraie correct correcte incorrect incorrecte
  erroné erronée invalide valide valable expiré expirée périmé périmée requis requise obligatoire
  facultatif facultative optionnel optionnelle vide manquant manquante absent absente oublié oubliée
  perdu perdue bloqué bloquée verrouillé verrouillée révoqué révoquée désactivé désactivée activé
  activée changé changée modifié modifiée réinitialisé réinitialisée renouvelé renouvelée envoyé
  envoyée stocké stockée enregistré enregistrée chiffré chiffrée haché hachée masqué masquée caché
  cachée généré générée défini définie configuré configurée sécurisé sécurisée sensible personnel
  personnelle confidentiel confidentielle secret secrète fort forte faible court courte long longue
  robuste simple complexe inconnu inconnue introuvable disponible indisponible nécessaire utilisé
  utilisée demandé demandée partagé partagée temporaire provisoire unique juste bon bonne mauvais
  mauvaise nouveau nouvelle ancien ancienne même autre the an to in on at by for of from with
  without not no now still already also then too very so just only always never being been set
  stored saved encrypted hashed hidden masked missing empty required optional invalid valid
  incorrect correct wrong right expired revoked disabled enabled changed reset sent generated
  configured defined secure insecure weak strong short long unknown same different used needed
  shared temporary unique case-sensitive your my our their his her its this that these those null
  none nil undefined blank good bad new old here there available unavailable ready sensitive
  private confidential personal mandatory necessary out up off about what how why safe`.split(
    /\s+/,
  ),
);

/**
 * Escouade (#844) : un secret écrit dans une phrase, que le masque laissait lisible : « mon mot de
 * passe est … », « le jeton : … » (un nom d'un mot avec `:` ou `=` relève de
 * {@link masquerApresUnNom}), « la clé d'API : … », `My password is …`, `The API key: …`. Le mot qui
 * suit le verbe ou le `:` est masqué, ou toute la valeur entre guillemets (« « … » »). Après un
 * verbe, un mot courant ({@link MOTS_COURANTS} : « est expiré », « is incorrect ») passe, et une
 * forme permise sur le reste de la ligne passe partout. Sans `formesPermises`, rien ne passe.
 */
export function masquerLesPhrases(
  texte: string,
  formesPermises = true,
): string {
  let rendu = "";
  let copie = 0;
  const finDuReste = restesSansSecret(texte);
  for (const trouve of texte.matchAll(PHRASE)) {
    const [
      ,
      nomFrancais,
      complementFrancais,
      autreNom,
      complement,
      secret,
      verbe,
      deuxPoints,
      separateur,
      guillemet,
    ] = trouve;
    const nom = nomFrancais ?? autreNom ?? secret ?? "";
    if (trouve.index < copie) continue;
    // Un nom d'un mot suivi de `:` ou de `=` relève du masque d'un nom, sauf après un complément.
    if (
      separateur !== undefined &&
      complementFrancais === undefined &&
      complement === undefined &&
      !/\s/u.test(nom)
    )
      continue;
    const debut = trouve.index + trouve[0].length;
    const fermant = guillemet
      ? (GUILLEMETS_FERMANTS[guillemet.trim()] ?? "")
      : "";
    const fin = finDuJeton(texte, debut, fermant);
    if (fin === debut || texte.startsWith(MASQUE, debut)) continue;
    // Escouade (#898) : la ponctuation de fin se retire depuis la fin du mot. L'expression
    // `[.,;:!?»”’"')\]]+$` la relisait depuis chacun de ses signes : une suite de `")` de 40 000
    // caractères prenait 0,6 s.
    let finDuMot = fin;
    while (
      finDuMot > debut &&
      PONCTUATION_DE_FIN.includes(texte.charAt(finDuMot - 1))
    )
      finDuMot--;
    const mot = texte.slice(debut, finDuMot).toLowerCase();
    // « Le jeton est Bearer … » : le masque de `Bearer` prend le jeton qui le suit.
    if (mot === "bearer") continue;
    const courant =
      verbe !== undefined &&
      !deuxPoints &&
      !guillemet &&
      MOTS_COURANTS.has(mot);
    if (formesPermises && (courant || finDuReste(debut, false) !== -1))
      continue;
    rendu += `${texte.slice(copie, debut)}${MASQUE}`;
    copie = fin;
  }
  return rendu + texte.slice(copie);
}

/**
 * Escouade (#928) : un nom de mot de passe, au singulier, suivi de sa valeur après un blanc, sans
 * verbe, `:` ni `=` : « MDP hunter2-Secret », « mot de passe Xyz123 », `PASSWORD 'hunter2'` (SQL).
 * Les noms sont ceux d'une phrase française ({@link NOMS_FRANCAIS_DANS_UNE_PHRASE}), et `password`,
 * `passphrase` et `passcode`. Ni `pwd` ni `passwd`, qui sont aussi des commandes. Un tiret ou une
 * lettre collés au nom en font un autre mot (« password-protected », « passwords »). Le groupe 1
 * est le guillemet qui ouvre la valeur, s'il y en a un.
 */
const NOM_PUIS_UN_BLANC = new RegExp(
  `(?<![\\p{L}\\p{N}_-])(?:${NOMS_FRANCAIS_DANS_UNE_PHRASE}|password|passphrase|passcode)(?![\\p{L}\\p{N}_-])${BLANCS}+([«“"'‘]${BLANCS}*)?`,
  "giu",
);
/** Escouade (#928) : un signe de mot de passe, après le premier signe du mot (« P@ss », « a#1 »). */
const SIGNE_DANS_LE_MOT = /.[!@#$%^&*+=?~|]/u;
/** Escouade (#928) : une lettre ou un chiffre, de n'importe quelle écriture. */
const LETTRE_OU_CHIFFRE = /[\p{L}\p{N}]/u;
/** Escouade (#928) : un chiffre, de n'importe quelle écriture. */
const CHIFFRE = /\p{N}/u;
/**
 * Escouade (#928) : quatre chiffres ou plus, et rien d'autre (un code, « MDP 1234 »), sauf une
 * année (« mot de passe 2026 de la DSI »).
 */
const CHIFFRES_SEULS = /^(?!(?:19|20)\d\d$)\p{N}{4,}$/u;
/**
 * Escouade (#928, revue de la PR 1545) : la longueur, au moins, d'un mot de passe fait de lettres et
 * de chiffres ou de signes. Plus court, c'est le plus souvent un nom : « M365 », « WPA2 », « 2FA »,
 * « v2 ».
 */
const LONGUEUR_D_UN_MOT_DE_PASSE = 6;
/**
 * Escouade (#928, revue de la PR 1545) : des noms courants qui ont la forme d'un mot de passe, en
 * minuscules : « le mot de passe Office365 expire », `password SHA256 hash`.
 */
const NOMS_QUI_EN_ONT_LA_FORME = new Set([
  "office365",
  "microsoft365",
  "sha256",
  "sha384",
  "sha512",
  "base64",
  "windows10",
  "windows11",
  "wpa2-psk",
  "wpa3-sae",
]);

/**
 * Escouade (#928) : vrai quand le mot qui suit un nom de mot de passe, sans verbe ni séparateur, a
 * la forme d'un mot de passe. Il mêle une lettre et un chiffre (« hunter2-Secret », « Xyz123 »), ou
 * porte un signe de mot de passe après son premier signe (« P@ssword »), sur six signes au moins
 * ({@link LONGUEUR_D_UN_MOT_DE_PASSE}) et hors d'un nom courant ({@link NOMS_QUI_EN_ONT_LA_FORME}) ;
 * ou il n'a que des chiffres, quatre au moins, sans être une année (« 1234 »,
 * {@link CHIFFRES_SEULS}). Les mots qui ne l'ont pas restent lisibles : « MDP oublié », « mot de
 * passe incorrect », `password reset`, `password manager`, « mot de passe 8 caractères »,
 * `password && ls`, « mot de passe M365 », « Office365 », « 2FA », « WPA2 », `v2`, « mot de passe
 * 2026 ». Un mot de passe fait de mots seuls (« MDP Soleil ») aussi : le masque ne peut pas le
 * distinguer d'un mot de la phrase.
 */
function formeDUnMotDePasse(mot: string): boolean {
  if (CHIFFRES_SEULS.test(mot)) return true;
  if (
    Array.from(mot).length < LONGUEUR_D_UN_MOT_DE_PASSE ||
    NOMS_QUI_EN_ONT_LA_FORME.has(mot.toLowerCase())
  )
    return false;
  if (LETTRE.test(mot) && CHIFFRE.test(mot)) return true;
  return LETTRE_OU_CHIFFRE.test(mot) && SIGNE_DANS_LE_MOT.test(mot);
}

/**
 * Escouade (#928, revue de la PR 1545) : vrai quand une valeur entre guillemets n'est faite que de
 * mots courants ({@link MOTS_COURANTS}) : « Choisissez un mot de passe « fort » », `mot de passe
 * "robuste" exigé`. Une autre est masquée, quelle qu'elle soit (`PASSWORD 'hunter2'`, « Soleil »).
 */
function motsCourantsSeuls(valeur: string): boolean {
  const mots = valeur
    .toLowerCase()
    .split(/[\s,.;:!?]+/u)
    .filter((mot) => mot !== "");
  return mots.length > 0 && mots.every((mot) => MOTS_COURANTS.has(mot));
}

/** Escouade (#928) : un mot sans blanc ni guillemet, lu d'un coup. */
const MOT_SANS_GUILLEMET = /[^\s"'`«»“”‘’]+/y;
/** Escouade (#928) : ce qui peut suivre une valeur, ou le guillemet qui la ferme : un blanc ou un fermant. */
const APRES_UNE_VALEUR = /[\s;,.!?)\]}»”’]/;
/** Escouade (#928) : la longueur d'une valeur entre guillemets, au plus, sur sa ligne. */
const LONGUEUR_D_UNE_VALEUR = 200;

/**
 * Escouade (#928) : la fin de la valeur qui commence à `debut`, ou -1 quand elle n'a pas une forme
 * simple. Après un guillemet ouvrant, jusqu'au guillemet qui le ferme, sur la même ligne, à
 * {@link LONGUEUR_D_UNE_VALEUR} signes au plus, suivi d'un blanc, d'un fermant ou de la fin du
 * texte. Sans guillemet, un mot sans blanc ni guillemet ({@link MOT_SANS_GUILLEMET}), suivi de
 * même. Une autre valeur (« MDP P@ss'word1 », `password 'abc'def`) n'est pas lue : le masque n'en
 * prendrait qu'un morceau.
 */
function finDUneValeurSimple(
  texte: string,
  debut: number,
  fermant: string,
): number {
  let fin = -1;
  if (fermant) {
    const limite = Math.min(texte.length, debut + LONGUEUR_D_UNE_VALEUR);
    for (let i = debut; i < limite; i++) {
      const car = texte.charAt(i);
      if (car === "\n") return -1;
      if (car === fermant) {
        fin = i;
        break;
      }
    }
    if (fin <= debut) return -1;
  } else {
    MOT_SANS_GUILLEMET.lastIndex = debut;
    if (!MOT_SANS_GUILLEMET.test(texte)) return -1;
    fin = MOT_SANS_GUILLEMET.lastIndex;
  }
  const suivant = texte.charAt(fermant ? fin + 1 : fin);
  return suivant === "" || APRES_UNE_VALEUR.test(suivant) ? fin : -1;
}

/**
 * Escouade (#928) : la valeur qui suit un nom de mot de passe après un blanc, sans verbe, `:` ni `=`
 * ({@link NOM_PUIS_UN_BLANC}), que {@link masquerLesPhrases} et {@link masquerApresUnNom} ne lisent
 * pas : « MDP hunter2-Secret » restait lisible, quand « MDP : hunter2 » et « le MDP est hunter2 »
 * étaient masqués. Une valeur entre guillemets est masquée sauf si elle n'est faite que de mots
 * courants (`WITH PASSWORD 'hunter2'`, mais pas « un mot de passe « fort » »,
 * {@link motsCourantsSeuls}) ; sans guillemet, seulement si elle a la forme d'un mot de passe
 * ({@link formeDUnMotDePasse}). La valeur a une forme simple ({@link finDUneValeurSimple}), et ne
 * porte pas déjà un masque. Une forme permise passe (`password $DB_PASSWORD`), comme dans une
 * phrase ; sans `formesPermises`, elle ne passe pas. La ponctuation qui finit un mot reste lisible
 * (« MDP hunter2. »).
 */
export function masquerApresUnBlanc(
  texte: string,
  formesPermises = true,
): string {
  let rendu = "";
  let copie = 0;
  const finDuReste = restesSansSecret(texte);
  for (const trouve of texte.matchAll(NOM_PUIS_UN_BLANC)) {
    if (trouve.index < copie) continue;
    const guillemet = trouve[1];
    const debut = trouve.index + trouve[0].length;
    const fermant = guillemet
      ? (GUILLEMETS_FERMANTS[guillemet.trim()] ?? "")
      : "";
    if (texte.startsWith(MASQUE, debut)) continue;
    const fin = finDUneValeurSimple(texte, debut, fermant);
    // Une valeur qui porte un masque, ou dans laquelle il commence (« x1[private value] »).
    if (fin === -1 || texte.slice(debut, fin + MASQUE.length).includes(MASQUE))
      continue;
    // Entre guillemets, les blancs avant le fermant restent (« « hunter2 » ») ; sans guillemet, la
    // ponctuation qui finit le mot (« MDP hunter2. »).
    let finDuMot = fin;
    while (
      finDuMot > debut &&
      (guillemet
        ? /\s/.test(texte.charAt(finDuMot - 1))
        : PONCTUATION_DE_FIN.includes(texte.charAt(finDuMot - 1)))
    )
      finDuMot--;
    if (finDuMot === debut) continue;
    const valeur = texte.slice(debut, finDuMot);
    if (guillemet ? motsCourantsSeuls(valeur) : !formeDUnMotDePasse(valeur))
      continue;
    if (formesPermises && finDuReste(debut, false) !== -1) continue;
    rendu += `${texte.slice(copie, debut)}${MASQUE}`;
    copie = finDuMot;
  }
  return rendu + texte.slice(copie);
}

/**
 * Une balise ouvrante : son nom (groupe 1), ses attributs, puis `>`. Les attributs sont bornés :
 * chaque balise se lit en un temps borné, et le masque reste linéaire. Escouade (#891, revue de la
 * PR 896) : les attributs peuvent aller à la ligne, comme dans une transformation de `Web.config`
 * (`<add key="DbPassword" value="…"` puis `xdt:Transform="…"/>` à la ligne suivante).
 */
const BALISE = /<([A-Za-z_][\w.:-]{0,100})(?:\s[^<>]{0,500})?>/g;
/** Le contenu d'une balise qui n'est qu'une forme permise : `${env.MAVEN_PASSWORD}`, `$DB_PASSWORD`. */
const CONTENU_PERMIS = new RegExp(`^(?:${FORMES_PERMISES.join("|")})$`);
/** Une section CDATA, qui peut porter le contenu d'une balise : `<password><![CDATA[…]]></password>`. */
const DEBUT_CDATA = "<![CDATA[";

/**
 * Escouade (#891) : un attribut entre guillemets, lu depuis une position dans une balise : son nom
 * (groupe 1), sa valeur (groupe 2 ou 3). La valeur peut porter `>` (`value="a>b"`), que la balise
 * ({@link BALISE}) ne lit pas. Bornée, comme la balise : chacune se lit en un temps borné.
 */
const ATTRIBUT =
  /\s+([A-Za-z_][\w.:-]{0,100})\s*=\s*(?:"([^"]{0,500})"|'([^']{0,500})')/y;
/**
 * Escouade (#907) : {@link ATTRIBUT}, ou un attribut entre guillemets échappés (groupes 4 à 6),
 * d'un élément écrit dans une chaîne shell (`echo "<add key=\"DbPassword\" value=\"…\"/>"`) :
 * l'échappement (4), le guillemet (5), puis la valeur (6), jusqu'au premier guillemet, qui doit
 * être échappé de même. Bornée comme lui.
 */
const ATTRIBUT_ECHAPPE =
  /\s+([A-Za-z_][\w.:-]{0,100})\s*=\s*(?:"([^"]{0,500})"|'([^']{0,500})'|(\\{1,15}|`)(["'])((?:(?!\5)[\s\S]){0,500}?)\4\5)/y;
/** Ce que les attributs d'une balise se lisent au plus, depuis son nom. */
const LONGUEUR_DES_ATTRIBUTS = 1_000;
/** Les attributs qui nomment un élément : `name="…password"`, `key="DbPassword"`. */
const ATTRIBUTS_DE_NOM = new Set(["name", "key"]);
/**
 * Un nom d'un seul mot, comme une clé de configuration (`hibernate.connection.password`,
 * `fs.s3a.secret.key`, `DbPassword`) : pas un titre (`<name>Token Service</name>`).
 */
const NOM_D_UNE_CLE = /^[\w.:$-]{1,200}$/;

/** Vrai quand ce texte, la valeur d'un attribut ou le contenu d'un élément, nomme un secret. */
function nomDUneCle(texte: string): boolean {
  return (
    NOM_D_UNE_CLE.test(texte) && nommeUnSecret(texte, SECRET_DEVANT_UNE_VALEUR)
  );
}

/**
 * Escouade (#891) : les attributs d'une balise, lus depuis la fin de son nom (`depuis`). `nomme`
 * dit qu'un attribut `name` ou `key` nomme un secret : `<property name="…password">`,
 * `<add key="DbPassword" …/>`. `valeur` donne alors les bornes de la valeur de l'attribut `value`,
 * s'il y en a un, dans le texte.
 *
 * Escouade (#907) : avec `echappes`, un attribut entre guillemets échappés se lit aussi
 * ({@link ATTRIBUT_ECHAPPE}), et `echappe` dit qu'il y en a un.
 */
function lireLesAttributs(
  texte: string,
  depuis: number,
  echappes = false,
): {
  nomme: boolean;
  valeur: [number, number] | undefined;
  echappe: boolean;
} {
  let nomme = false;
  let echappe = false;
  let valeur: [number, number] | undefined;
  const attributs = echappes ? ATTRIBUT_ECHAPPE : ATTRIBUT;
  attributs.lastIndex = depuis;
  for (
    let trouve = attributs.exec(texte);
    trouve !== null && trouve.index < depuis + LONGUEUR_DES_ATTRIBUTS;
    trouve = attributs.exec(texte)
  ) {
    const attribut = (trouve[1] ?? "").toLowerCase();
    const contenu = trouve[2] ?? trouve[3] ?? trouve[6] ?? "";
    // La fin de la valeur : avant son guillemet, et avant son échappement (#907).
    const echappement = trouve[4]?.length ?? 0;
    if (echappement > 0) echappe = true;
    const fin = attributs.lastIndex - 1 - echappement;
    if (ATTRIBUTS_DE_NOM.has(attribut) && nomDUneCle(contenu)) nomme = true;
    else if (attribut === "value") valeur = [fin - contenu.length, fin];
  }
  return { nomme, valeur: nomme ? valeur : undefined, echappe };
}

/**
 * Escouade (#891) : ce que le contenu d'un élément nommé par un attribut ou par l'élément qui le
 * précède peut être sans porter de secret, en plus des formes permises ({@link CONTENU_PERMIS}) :
 * une variable de Xcode ou de MSBuild (`$(API_KEY)`, `$(DbPassword)`), une expression de gabarit
 * (`{{ password }}`, `{{ csrf_token() }}`).
 */
const CONTENU_PERMIS_891 = new RegExp(
  `^(?:${FORMES_PERMISES.join("|")}|\\$\\([A-Za-z_][\\w.]{0,100}\\)|\\{\\{[^{}]{0,200}\\}\\})$`,
);

/** Une balise ouvrante, après des blancs, lue depuis une position. */
const BALISE_QUI_SUIT = /\s*<([A-Za-z_][\w.:-]{0,100})(?:\s[^<>]{0,500})?>/y;
/**
 * Les éléments qui portent la valeur d'un nom donné ailleurs : `<value>` de Spring, de .NET et de
 * Hadoop, `<string>` et `<data>` d'une plist. Un autre élément (`<description>`, `<type>`) n'en
 * porte pas.
 */
const ELEMENTS_DE_VALEUR = new Set(["value", "string", "data"]);

/**
 * Escouade (#891) : l'élément de valeur ({@link ELEMENTS_DE_VALEUR}) dont la balise ouvrante suit
 * `debut`, blancs passés : son nom et le début de son contenu. Pas un élément vide (`<true/>`).
 */
function elementQuiSuit(
  texte: string,
  debut: number,
): { nom: string; debut: number } | undefined {
  BALISE_QUI_SUIT.lastIndex = debut;
  const trouve = BALISE_QUI_SUIT.exec(texte);
  if (trouve === null || trouve[0].endsWith("/>")) return undefined;
  const nom = trouve[1] ?? "";
  if (!ELEMENTS_DE_VALEUR.has(nom.toLowerCase())) return undefined;
  return { nom, debut: BALISE_QUI_SUIT.lastIndex };
}

/** Les éléments dont le contenu nomme l'élément qui les suit : `<key>` d'une plist, `<name>` de Hadoop. */
const ELEMENTS_DE_NOM = new Set(["key", "name"]);

/**
 * Escouade (#891) : pour un élément `<key>` ou `<name>` dont le contenu, depuis `debut`, nomme un
 * secret, l'élément qui le suit : `<key>Password</key><string>…</string>` d'une plist,
 * `<name>javax.jdo.option.ConnectionPassword</name><value>…</value>` de Hadoop ou de Hive.
 */
function elementApresUnNom(
  texte: string,
  nom: string,
  debut: number,
): { nom: string; debut: number } | undefined {
  if (!ELEMENTS_DE_NOM.has(nom.toLowerCase())) return undefined;
  const fermeture = texte.indexOf("<", debut);
  if (fermeture === -1 || !texte.startsWith(`</${nom}>`, fermeture))
    return undefined;
  if (!nomDUneCle(texte.slice(debut, fermeture).trim())) return undefined;
  return elementQuiSuit(texte, fermeture + nom.length + 3);
}

/**
 * Escouade (#869) : le contenu d'un élément XML nommé comme un secret, que le masque laissait
 * lisible : `<password>[private value]</password>` (`settings.xml` de Maven, un fichier de
 * configuration), `<api-key>…</api-key>`, une section CDATA comprise. L'élément est fermé par sa
 * balise : `<password>` seul est un exemple à remplir (`curl -u user:<password>`), pas une valeur.
 * Un contenu vide ou qui n'est qu'une forme permise passe (`<password>${env.MAVEN_PASSWORD}</password>`).
 * Sans `formesPermises`, aucune ne passe.
 *
 * Escouade (#891) : aussi un élément nommé par un attribut `name` ou `key` d'un seul mot
 * (Hibernate, Spring, `App.config` de .NET) ou par l'élément `<key>` ou `<name>` qui le précède
 * (plist, Hadoop) : la valeur de son attribut `value`, son élément de valeur, ou son contenu. Une
 * variable de Xcode ou de MSBuild, une expression de gabarit y passent aussi
 * ({@link CONTENU_PERMIS_891}).
 *
 * Escouade (#907) : avec `echappes`, seulement un élément dont un attribut est entre guillemets
 * échappés ({@link ATTRIBUT_ECHAPPE}) : `echo "<add key=\"DbPassword\" value=\"…\"/>"`. Sans
 * `echappes`, le masque d'avant #907, signe pour signe.
 */
export function masquerLesBalises(
  texte: string,
  formesPermises = true,
  echappes = false,
): string {
  let rendu = "";
  let copie = 0;
  // Le prochain `]]>` déjà cherché (la longueur du texte s'il n'y en a plus), et la balise qui
  // peut le suivre, blancs passés. Plusieurs sections ouvertes avant le même `]]>` ne le cherchent
  // qu'une fois : le masque reste linéaire, même devant une section jamais fermée.
  let finDeCdata = -1;
  let apresCdata = 0;
  for (const trouve of texte.matchAll(BALISE)) {
    if (trouve.index < copie) continue;
    let nom = trouve[1] ?? "";
    let debut = trouve.index + trouve[0].length;
    let permis = CONTENU_PERMIS;
    if (!nommeUnSecret(nom, SECRET_DEVANT_UNE_VALEUR)) {
      // Escouade (#891) : un élément dont le nom est dans un attribut (`name`, `key`), ou dans
      // l'élément `<key>` ou `<name>` qui le précède. Sa valeur est dans l'attribut `value`, dans
      // un élément de valeur ({@link ELEMENTS_DE_VALEUR}), ou dans son contenu.
      permis = CONTENU_PERMIS_891;
      const attributs = lireLesAttributs(
        texte,
        trouve.index + 1 + nom.length,
        echappes,
      );
      // Un élément sans attribut échappé a été lu par le masque d'avant #907.
      if (echappes && !attributs.echappe) continue;
      if (attributs.nomme && attributs.valeur) {
        const [debutDeLaValeur, finDeLaValeur] = attributs.valeur;
        const contenu = texte.slice(debutDeLaValeur, finDeLaValeur);
        if (
          contenu !== "" &&
          contenu !== MASQUE &&
          !(formesPermises && permis.test(contenu))
        ) {
          rendu += `${texte.slice(copie, debutDeLaValeur)}${MASQUE}`;
          copie = finDeLaValeur;
        }
        continue;
      }
      const element = attributs.nomme
        ? trouve[0].endsWith("/>")
          ? undefined
          : (elementQuiSuit(texte, debut) ?? { nom, debut })
        : elementApresUnNom(texte, nom, debut);
      if (element === undefined) continue;
      ({ nom, debut } = element);
    } else if (echappes) continue;
    while (/\s/.test(texte.charAt(debut))) debut++;
    let fin: number;
    let fermeture: number;
    if (texte.startsWith(DEBUT_CDATA, debut)) {
      debut += DEBUT_CDATA.length;
      if (finDeCdata < debut) {
        const trouvee = texte.indexOf("]]>", debut);
        finDeCdata = trouvee === -1 ? texte.length : trouvee;
        apresCdata = finDeCdata + 3;
        while (/\s/.test(texte.charAt(apresCdata))) apresCdata++;
      }
      if (finDeCdata === texte.length) continue;
      fin = finDeCdata;
      fermeture = apresCdata;
    } else {
      fin = texte.indexOf("<", debut);
      fermeture = fin;
      while (fin > debut && /\s/.test(texte.charAt(fin - 1))) fin--;
    }
    if (
      fin === -1 ||
      !texte.startsWith(`</${nom}`, fermeture) ||
      !/[\s>]/.test(texte.charAt(fermeture + nom.length + 2))
    )
      continue;
    const contenu = texte.slice(debut, fin);
    if (contenu === "" || contenu === MASQUE) continue;
    if (formesPermises && permis.test(contenu)) continue;
    rendu += `${texte.slice(copie, debut)}${MASQUE}`;
    copie = fin;
  }
  return rendu + texte.slice(copie);
}

/**
 * Les formes connues d'un jeton ou d'une clé, quel que soit le nom qui les précède : un bloc de clé
 * privée, les jetons de GitHub, GitLab, Slack, OpenAI et Anthropic (`sk-…`, des chiffres et des
 * capitales), Stripe, les clés d'accès d'AWS, les clés et jetons de Google, un JWT, les jetons de
 * npm, Hugging Face et SendGrid.
 *
 * Escouade (#898) : d'un JWT (`eyJ….eyJ….…`), l'expression ne lit que le début (groupe 1) ;
 * {@link masquerLesJetons} lit la suite ({@link SUITE_D_UN_JWT}). Lue d'un coup, chaque `eyJ` d'un
 * même morceau relisait le morceau jusqu'à sa fin : `eyJ-` répété sur 200 000 caractères prenait
 * 1,4 s.
 */
const JETONS_RECONNUS = new RegExp(
  [
    "-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\\s\\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)",
    "\\bgh[pousr]_[A-Za-z0-9]{16,}",
    "\\bgithub_pat_\\w{20,}",
    "\\bglpat-[\\w-]{20,}",
    "\\bxox[abposre]-[A-Za-z0-9-]{10,}",
    "(?<![\\w-])sk-(?=[\\w-]*[0-9])(?=[\\w-]*[A-Z])[\\w-]{20,}",
    "\\b[rs]k_(?:live|test)_[A-Za-z0-9]{10,}",
    "\\bwhsec_[A-Za-z0-9]{20,}",
    "\\b(?:AKIA|ASIA)[A-Z0-9]{16}\\b",
    "\\bAIza[\\w-]{35}",
    "\\bya29\\.[\\w-]{20,}",
    "\\b(eyJ)(?=[\\w-]{8})",
    "\\bnpm_[A-Za-z0-9]{36}\\b",
    "\\bhf_[A-Za-z0-9]{30,}",
    "\\bSG\\.[\\w-]{16,}\\.[\\w-]{16,}",
  ].join("|"),
  "g",
);
/** Le premier morceau d'un JWT, depuis son `eyJ` : `[\w-]` jusqu'au premier autre signe. */
const MORCEAU_D_UN_JWT = /[\w-]*/y;
/** Ce qui suit le premier morceau d'un JWT : `.eyJ` et le second morceau, `.`, puis la signature. */
const SUITE_D_UN_JWT = /\.eyJ[\w-]{8,}\.[\w-]*/y;

/**
 * Escouade (#844) : un jeton d'une forme connue ({@link JETONS_RECONNUS}) est masqué partout, même
 * sans nom de secret devant lui : `Authorization: token ghp_…` à la ligne, un JWT ou une clé d'AWS
 * dans une phrase ou une commande. Aucune forme permise ne ressemble à un jeton.
 *
 * Escouade (#898) : un JWT se lit en deux temps, son premier morceau jusqu'à sa fin, puis sa suite.
 * Un `eyJ` dans un morceau déjà lu (`eyJ-eyJ-…`) a la même fin, et la même suite : ni l'un ni
 * l'autre ne se relisent, et le masque reste linéaire. Le texte masqué est celui d'avant.
 */
export function masquerLesJetons(texte: string): string {
  let rendu = "";
  let copie = 0;
  // Le premier morceau du dernier JWT lu, et la fin de ce JWT (-1 : pas un JWT).
  let debutDuMorceau = -1;
  let finDuMorceau = -1;
  let finDuJwt = -1;
  JETONS_RECONNUS.lastIndex = 0;
  for (
    let trouve = JETONS_RECONNUS.exec(texte);
    trouve !== null;
    trouve = JETONS_RECONNUS.exec(texte)
  ) {
    let fin = trouve.index + trouve[0].length;
    if (trouve[1] !== undefined) {
      if (trouve.index <= debutDuMorceau || fin >= finDuMorceau) {
        debutDuMorceau = trouve.index;
        MORCEAU_D_UN_JWT.lastIndex = fin;
        MORCEAU_D_UN_JWT.test(texte);
        finDuMorceau = MORCEAU_D_UN_JWT.lastIndex;
        SUITE_D_UN_JWT.lastIndex = finDuMorceau;
        finDuJwt = SUITE_D_UN_JWT.test(texte) ? SUITE_D_UN_JWT.lastIndex : -1;
      }
      // Seul un JWT commence par `eyJ` : rien d'autre ne se lit à cette place.
      if (finDuJwt === -1) {
        JETONS_RECONNUS.lastIndex = trouve.index + 1;
        continue;
      }
      fin = finDuJwt;
    }
    rendu += `${texte.slice(copie, trouve.index)}${MASQUE}`;
    copie = fin;
    JETONS_RECONNUS.lastIndex = fin;
  }
  return rendu + texte.slice(copie);
}

/** Escouade (#928) : ce qui sépare les groupes d'un numéro de carte : une espace, insécable ou non, ou un tiret. */
const SEPARATEUR_DE_CARTE = "[ \\u00a0\\u202f-]";
/**
 * Escouade (#928) : ce qui, avant un nombre, en fait la suite d'un plus long : un chiffre puis un
 * séparateur de groupes, un point ou une virgule (un IBAN, un numéro de téléphone, une décimale).
 */
const SUITE_D_UN_NOMBRE = "[ \\u00a0\\u202f.,-]";
/**
 * Escouade (#928) : un numéro qui a la forme d'une carte de paiement. Seize chiffres, d'un bloc ou en
 * quatre groupes de quatre (Visa, Mastercard, CB, Discover, JCB, UnionPay), ou quinze, d'un bloc ou
 * en groupes de quatre, six et cinq (American Express). Ni une lettre, ni un chiffre, ni `_` collés.
 * Avant lui, aucun chiffre suivi d'un séparateur, d'un point ou d'une virgule : la suite d'un IBAN
 * (`FR76 3000 6000 0112 3456 7890 189`), d'un UUID ou d'une décimale (`0.4970101234567896`) n'est pas
 * une carte. Après lui, ni une décimale, ni, pour un numéro groupé, un autre groupe de quatre
 * chiffres (`4970 1012 3456 7893 1234` est un plus long nombre). Une date d'expiration ou un
 * cryptogramme peuvent le suivre (revue de la PR 1545) : `4970 1012 3456 7893 12/27 123`,
 * `4970101234567893 0927 123`. Le SIRET (quatorze chiffres) n'est pas une carte : il a lui aussi
 * une clé de Luhn. Le reste se vérifie au numéro ({@link numeroDeCarte}).
 */
const NUMERO_DE_CARTE = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?<!\\p{N}${SUITE_D_UN_NOMBRE})(?:\\d{16}|\\d{15}|\\d{4}(?:${SEPARATEUR_DE_CARTE}\\d{4}){3}(?!${SEPARATEUR_DE_CARTE}\\p{N}{4})|\\d{4}${SEPARATEUR_DE_CARTE}\\d{6}${SEPARATEUR_DE_CARTE}\\d{5}(?!${SEPARATEUR_DE_CARTE}\\p{N}{4}))(?![\\p{L}\\p{N}_])(?![.,]\\p{N})`,
  "gu",
);
/**
 * Escouade (#928) : le début d'un numéro de carte de seize chiffres : 4 (Visa, CB), 5 (Mastercard,
 * Maestro), 6 (Discover, UnionPay, Maestro), 2221 à 2720 (Mastercard) ou 35 (JCB). Un numéro de
 * dossier qui commence par une année (« 2026 0012 … ») n'en est pas un.
 */
const DEBUT_D_UNE_CARTE =
  /^(?:[456]|35|2(?:22[1-9]|2[3-9]\d|[3-6]\d\d|7[01]\d|720))/;
/** Escouade (#928) : le début d'un numéro d'American Express, de quinze chiffres : 34 ou 37. */
const DEBUT_D_UNE_CARTE_AMEX = /^3[47]/;

/** Escouade (#928) : vrai quand la clé de Luhn de ces chiffres est juste. */
function cleDeLuhn(chiffres: string): boolean {
  let somme = 0;
  for (let rang = 0; rang < chiffres.length; rang++) {
    let chiffre = chiffres.charCodeAt(chiffres.length - 1 - rang) - 48;
    if (rang % 2 === 1) {
      chiffre *= 2;
      if (chiffre > 9) chiffre -= 9;
    }
    somme += chiffre;
  }
  return somme % 10 === 0;
}

/**
 * Escouade (#928) : vrai quand ce numéro, à la forme d'une carte ({@link NUMERO_DE_CARTE}), en est
 * une : il commence comme une carte de sa longueur ({@link DEBUT_D_UNE_CARTE},
 * {@link DEBUT_D_UNE_CARTE_AMEX}), et sa clé de Luhn est juste ({@link cleDeLuhn}). Un numéro de
 * seize chiffres pris au hasard a une chance sur dix d'avoir une clé juste : le début de la carte
 * écarte ceux qui commencent par 0, 1, 7, 8, 9, une année, et la plupart de ceux qui commencent par
 * 2 ou 3.
 */
function numeroDeCarte(numero: string): boolean {
  const chiffres = numero.replace(/\D/g, "");
  const debut =
    chiffres.length === 15 ? DEBUT_D_UNE_CARTE_AMEX : DEBUT_D_UNE_CARTE;
  return debut.test(chiffres) && cleDeLuhn(chiffres);
}

/**
 * Escouade (#928, revue de la PR 1545) : un masque suivi des trois derniers groupes d'un numéro de
 * carte (trois de quatre chiffres, ou six puis cinq). Le masque d'un nom suivi de `:` ou d'une
 * phrase (« password: 4970 1012 3456 7893 », « mon mot de passe est 4970 … ») ne prend que le
 * premier groupe, comme sur `main` : la suite se masque avec lui. Le texte porte déjà un masque, il
 * est déjà refusé : rien n'est refusé en plus.
 */
const RESTE_D_UNE_CARTE = new RegExp(
  `\\[private value\\](?:(?:${SEPARATEUR_DE_CARTE}\\d{4}){3}|${SEPARATEUR_DE_CARTE}\\d{6}${SEPARATEUR_DE_CARTE}\\d{5})(?![\\p{L}\\p{N}_])(?!${SEPARATEUR_DE_CARTE}\\p{N}{4})(?![.,]\\p{N})`,
  "gu",
);

/**
 * Escouade (#928) : un numéro de carte de paiement, où qu'il soit : « le code de la carte est 4970
 * 1012 3456 7893 », `4970-1012-3456-7893`, `4970101234567893 12/27`. Il n'a aucun nom de secret devant
 * lui, et restait lisible. Seul un numéro qui a la forme d'une carte, son début et sa clé de Luhn
 * est masqué ({@link numeroDeCarte}) : un SIRET, un numéro de dossier, un IBAN ou un nombre de seize
 * chiffres qui n'est pas une carte restent lisibles. Un numéro dont la clé est fausse aussi, même
 * après le mot « carte » : il n'est pas celui d'une carte.
 */
export function masquerLesCartes(texte: string): string {
  return texte
    .replace(NUMERO_DE_CARTE, (numero) =>
      numeroDeCarte(numero) ? MASQUE : numero,
    )
    .replace(RESTE_D_UNE_CARTE, MASQUE);
}

/**
 * Escouade (#928) : une clé secrète d'AWS nue, sans nom devant elle : quarante signes de base64
 * (`[A-Za-z0-9+/]`), ni plus ni moins, comme `wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY`. Ni un de ces
 * signes, ni `_` ou `-` ne la touchent, ni `=` ne la suit : une fenêtre de quarante signes dans un
 * plus long bloc de base64, ou dans un nom, n'en est pas une. Un `=` peut la précéder
 * (`?k=…`), un point la suivre, à la fin d'une phrase. Le reste se vérifie à la clé
 * ({@link cleSecreteDAws}).
 */
const CLE_SECRETE_NUE =
  /(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/]{40}(?![A-Za-z0-9+/=_-])/g;
/** Escouade (#928) : une capitale, une minuscule, un chiffre (ASCII). */
const CAPITALE = /[A-Z]/;
const MINUSCULE = /[a-z]/;
const CHIFFRE_ASCII = /[0-9]/;
/**
 * Escouade (#928) : la variété des signes d'une clé tirée au hasard, en bits par signe (entropie de
 * Shannon de ses quarante signes). Une clé secrète d'AWS en a 4,78 en médiane, et moins de 4,4
 * une fois sur deux cents environ ; l'exemple de la documentation d'AWS, 4,66. Un chemin ou un nom
 * de code de quarante signes, fait de mots (`Users/felix/Documents/Projet2026/NotesAB`,
 * `AbstractSingletonProxyFactoryBean2Helper`), en a de 4,1 à 4,3.
 */
const VARIETE_D_UNE_CLE = 4.4;

/** Escouade (#928) : l'entropie de Shannon d'un texte, en bits par signe. */
function variete(texte: string): number {
  const comptes = new Map<string, number>();
  for (const signe of texte) comptes.set(signe, (comptes.get(signe) ?? 0) + 1);
  let bits = 0;
  for (const compte of comptes.values()) {
    const part = compte / texte.length;
    bits -= part * Math.log2(part);
  }
  return bits;
}

/**
 * Escouade (#928) : vrai quand ces quarante signes ({@link CLE_SECRETE_NUE}) sont une clé secrète
 * d'AWS : une capitale, une minuscule et un chiffre au moins, et la variété d'une clé tirée au
 * hasard ({@link VARIETE_D_UNE_CLE}). L'empreinte d'un commit (quarante signes hexadécimaux, sans
 * capitale ni minuscule selon l'écriture) n'en est pas une, ni un chemin ou un nom fait de mots.
 */
function cleSecreteDAws(cle: string): boolean {
  return (
    CAPITALE.test(cle) &&
    MINUSCULE.test(cle) &&
    CHIFFRE_ASCII.test(cle) &&
    variete(cle) >= VARIETE_D_UNE_CLE
  );
}

/**
 * Escouade (#928) : une clé secrète d'AWS nue, où qu'elle soit ({@link cleSecreteDAws}). Son nom
 * (`aws_secret_access_key = …`) la faisait déjà masquer ; seule, elle restait lisible. Elle passe
 * après les jetons d'une forme connue ({@link masquerLesJetons}) : un morceau d'un JWT, déjà masqué,
 * ne se relit pas.
 */
export function masquerLesClesNues(texte: string): string {
  return texte.replace(CLE_SECRETE_NUE, (cle) =>
    cleSecreteDAws(cle) ? MASQUE : cle,
  );
}

/**
 * Les passages du masque, puis ceux du repli. Sur le corpus et 300 000 textes tirés au hasard, aucun
 * texte n'a changé plus de deux fois : un troisième passage le confirme, et le quatrième est une
 * marge.
 */
const PASSAGES = 4;

/** Escouade (#907) : un guillemet échappé, d'une barre oblique ou d'un accent grave : `\"`, `` `" ``. */
const GUILLEMET_ECHAPPE = /[\\`]["']/;
/** Escouade (#907) : ce que lit le dernier masque d'un passage : un guillemet échappé, ou doublé. */
const GUILLEMET_ECHAPPE_OU_DOUBLE = /[\\`]["']|""/;

/**
 * Escouade (#907) : le dernier masque, pour ce que les guillemets échappés cachaient aux autres :
 * un nom de secret ({@link masquerApresUnNom}), un en-tête ({@link masquerUnEnTete}) ou un attribut
 * XML ({@link masquerLesBalises}) entre guillemets échappés, dans la chaîne d'un argument de
 * n'importe quelle commande. Il ne lit qu'un texte que {@link unPassage}, le masque d'avant #907
 * signe pour signe, laisse tel quel ({@link stable}) : il ne fait qu'ajouter des `[private value]`
 * au texte que celui-ci rendait. Un texte sans guillemet échappé ni doublé est rendu tel quel,
 * sans être relu.
 */
function masquerLesGuillemetsEchappes(
  texte: string,
  formesPermises: boolean,
): string {
  if (!GUILLEMET_ECHAPPE_OU_DOUBLE.test(texte)) return texte;
  return masquerLesBalises(
    masquerUnEnTete(
      masquerApresUnNom(texte, formesPermises, true),
      formesPermises,
      true,
    ),
    formesPermises,
    true,
  );
}

/**
 * Un passage du masque : {@link masquerApresUnNom} puis {@link masquerApresBearer}, puis, depuis
 * #844, {@link masquerUnEnTete}, {@link masquerLesOptions}, {@link masquerLesAdresses},
 * {@link masquerLesPhrases}, {@link masquerLesBalises} (#869) et {@link masquerLesJetons}. `Bearer`
 * passe avant les masques de #844 : l'un d'eux qui prendrait le mot `Bearer` laisserait lisible le
 * jeton qui le suit. Sans `formesPermises`, aucun reste n'est permis. Le dernier masque de #907
 * ({@link masquerLesGuillemetsEchappes}) n'en fait pas partie : il passe après ({@link stable}),
 * comme ceux de #928 ({@link masquerLesFormesNues}).
 */
function unPassage(texte: string, formesPermises: boolean): string {
  let rendu = masquerApresBearer(
    masquerApresUnNom(texte, formesPermises),
    formesPermises,
  );
  for (const masquer of [
    masquerUnEnTete,
    masquerLesOptions,
    masquerLesAdresses,
    masquerLesPhrases,
    masquerLesBalises,
  ])
    rendu = masquer(rendu, formesPermises);
  return masquerLesJetons(rendu);
}

/**
 * Escouade (#928) : les masques des formes sans nom ou sans séparateur, dans cet ordre : un numéro
 * de carte ({@link masquerLesCartes}), une clé secrète d'AWS nue ({@link masquerLesClesNues}), puis
 * un nom de mot de passe suivi de sa valeur après un blanc ({@link masquerApresUnBlanc}). Ils ne
 * lisent qu'un texte que les masques d'avant laissent tel quel ({@link stable}).
 */
function masquerLesFormesNues(texte: string, formesPermises: boolean): string {
  return masquerApresUnBlanc(
    masquerLesClesNues(masquerLesCartes(texte)),
    formesPermises,
  );
}

/**
 * Escouade (#1568, relevé par la revue de la PR 1545) : les guillemets qu'un traitement de texte
 * espace de leur valeur, chacun avec celui qui le ferme : le guillemet français, et l'anglais.
 */
const GUILLEMETS_ESPACES: readonly (readonly [string, string])[] = [
  ["«", "»"],
  ["“", "”"],
];
/** Escouade (#1568) : les guillemets fermants de {@link GUILLEMETS_ESPACES}, puis tous. */
const FERMANTS_ESPACES = "»”";
const GUILLEMETS_DES_PAIRES = "«»“”";

/**
 * Escouade (#1568) : un blanc sur une ligne, entre un séparateur et sa valeur, ou entre la valeur et
 * son guillemet : toute espace, insécable, fine ou non, sauf une fin de ligne.
 */
const BLANC_SUR_LA_LIGNE = /[^\S\n\r\u2028\u2029]/;

/** Escouade (#1568) : une fin de ligne ; une valeur entre guillemets ne la passe pas. */
function finDeLigne(car: string): boolean {
  return car === "\n" || car === "\r" || car === "\u2028" || car === "\u2029";
}

/**
 * Escouade (#1568, deuxième revue de la PR 1640) : vrai quand le signe à `position` est un blanc, une
 * fin de ligne, ou la fin du texte. Un autre signe, collé à un fermant qui partirait, se relirait
 * avec le masque comme la suite de la valeur : un mot jusqu'au blanc, une parenthèse, un crochet ou
 * un guillemet ouverts jusqu'à leur fermeture, lignes suivantes comprises.
 */
function separeDeLaSuite(texte: string, position: number): boolean {
  const car = texte.charAt(position);
  return car === "" || finDeLigne(car) || BLANC_SUR_LA_LIGNE.test(car);
}

/**
 * Escouade (#1568, deuxième revue de la PR 1640) : pour un texte, vrai quand ce qui suit `position`
 * prolonge la valeur d'un masque qui finirait là, comme le lit {@link finDuMasque} : une affectation
 * ({@link AFFECTATION_QUI_SUIT}), un opérateur sur la ligne ({@link OPERATEUR_QUI_CONTINUE}), une
 * ligne suivante qui la continue ({@link lignesQuiSuivent}), ou un commentaire, que le masque prend
 * jusqu'au `\n` ({@link COMMENTAIRE_EN_FIN}).
 */
function valeursQuiContinuent(texte: string): (position: number) => boolean {
  const ligneSuivante = lignesQuiSuivent(texte);
  return (position) => {
    AFFECTATION_QUI_SUIT.lastIndex = position;
    OPERATEUR_QUI_CONTINUE.lastIndex = position;
    COMMENTAIRE_EN_FIN.lastIndex = position;
    return (
      AFFECTATION_QUI_SUIT.test(texte) ||
      OPERATEUR_QUI_CONTINUE.test(texte) ||
      COMMENTAIRE_EN_FIN.test(texte) ||
      ligneSuivante(position) !== -1
    );
  };
}

/**
 * Escouade (#1568) : {@link masquerLaSuiteDesGuillemets} pour une paire de guillemets. Chaque ligne
 * qui porte un masque se lit une fois, la recherche du premier guillemet après chaque masque
 * comprise, et une valeur a {@link LONGUEUR_D_UNE_VALEUR} signes au plus : le masque reste linéaire.
 */
function masquerJusquAuFermant(
  texte: string,
  ouvrant: string,
  fermant: string,
): string {
  let rendu = "";
  let copie = 0;
  const valeurContinuee = valeursQuiContinuent(texte);
  // La ligne du masque lu : sa fin (l'indice de sa fin de ligne, ou la longueur du texte), le
  // nombre de ses fermants de la paire, son dernier guillemet fermant, de l'une ou l'autre paire, et
  // le début de son dernier masque.
  let finDeLaLigne = -1;
  let fermantsDeLaLigne = 0;
  let dernierFermant = -1;
  let dernierMasque = -1;
  // De son début jusqu'à `lu` : les guillemets ouverts qu'aucun fermant n'a encore fermés, et les
  // fermants.
  let lu = 0;
  let ouverts = 0;
  let fermantsLus = 0;
  // Le premier guillemet de la ligne, de l'une ou l'autre paire, depuis la valeur du dernier masque
  // lu, ou la fin de la ligne.
  let prochainGuillemet = -1;
  for (
    let debut = texte.indexOf(MASQUE);
    debut !== -1;
    debut = texte.indexOf(MASQUE, Math.max(debut + 1, copie))
  ) {
    if (debut > finDeLaLigne) {
      let debutDeLaLigne = Math.max(finDeLaLigne + 1, lu);
      for (let i = debutDeLaLigne; i < debut; i++)
        if (finDeLigne(texte.charAt(i))) debutDeLaLigne = i + 1;
      finDeLaLigne = debut;
      while (
        finDeLaLigne < texte.length &&
        !finDeLigne(texte.charAt(finDeLaLigne))
      )
        finDeLaLigne++;
      fermantsDeLaLigne = 0;
      dernierFermant = -1;
      for (let i = debutDeLaLigne; i < finDeLaLigne; i++) {
        const car = texte.charAt(i);
        if (car === fermant) fermantsDeLaLigne++;
        if (FERMANTS_ESPACES.includes(car)) dernierFermant = i;
      }
      dernierMasque = texte.lastIndexOf(MASQUE, finDeLaLigne - MASQUE.length);
      lu = debutDeLaLigne;
      ouverts = 0;
      fermantsLus = 0;
    }
    for (; lu < debut; lu++) {
      const car = texte.charAt(lu);
      if (car === ouvrant) ouverts++;
      else if (car === fermant) {
        fermantsLus++;
        if (ouverts > 0) ouverts--;
      }
    }
    // Le masque suit un séparateur (`:`, `=`, `=>`) et ses blancs : il a pris la valeur d'un nom,
    // ici son guillemet ouvrant. Un masque qui suit un mot (un jeton, une clé, une carte dans une
    // phrase) n'ouvre pas de valeur.
    let avant = debut;
    while (avant > 0 && BLANC_SUR_LA_LIGNE.test(texte.charAt(avant - 1)))
      avant--;
    const separateur = texte.charAt(avant - 1);
    if (separateur !== ":" && separateur !== "=" && separateur !== ">")
      continue;
    if (separateur === ">" && texte.charAt(avant - 2) !== "=") continue;
    // La valeur va jusqu'au premier guillemet de la ligne, de l'une ou l'autre paire, qui doit être
    // le fermant de la paire. Elle n'en porte aucun : la masquer ne change pas ce que lit la garde
    // d'une autre paire, ni celle d'une autre valeur. Ce guillemet est gardé d'un masque à l'autre :
    // la ligne se lit une fois, même quand ses masques se suivent de près.
    const debutDeLaValeur = debut + MASQUE.length;
    if (prochainGuillemet < debutDeLaValeur) {
      prochainGuillemet = debutDeLaValeur;
      while (
        prochainGuillemet < finDeLaLigne &&
        !GUILLEMETS_DES_PAIRES.includes(texte.charAt(prochainGuillemet))
      )
        prochainGuillemet++;
    }
    const fin = Math.min(
      prochainGuillemet,
      debutDeLaValeur + LONGUEUR_D_UNE_VALEUR,
    );
    if (texte.charAt(fin) !== fermant) continue;
    // Ce fermant ferme une citation ouverte avant le masque sur sa ligne, quand les fermants qui le
    // suivent ne suffisent pas à la fermer : « « Le mot de passe : abc pour le wifi » dit-il ».
    if (ouverts > fermantsDeLaLigne - fermantsLus - 1) continue;
    // La valeur, sans les blancs qui la séparent du fermant : il en faut une.
    let finDeLaValeur = fin;
    while (
      finDeLaValeur > debutDeLaValeur &&
      BLANC_SUR_LA_LIGNE.test(texte.charAt(finDeLaValeur - 1))
    )
      finDeLaValeur--;
    if (finDeLaValeur === debutDeLaValeur) continue;
    // Un fermant que ne suivent sur sa ligne ni un autre fermant ni un masque part avec la valeur :
    // « Mot de passe : [private value] ». Un autre reste, après un blanc (« Mot de passe : [private
    // value] » pour demain » ») : le texte rendu ne se relit pas comme une valeur à masquer, et un
    // fermant plus loin sur la ligne ne prolonge pas le masque. Collé à la valeur, il serait relu
    // avec le masque par celui d'un nom, jusqu'au fermant suivant : la valeur reste comme avant.
    // Le masque qu'il laisse suit les fermants d'avant : aucun ne devient le dernier.
    // Sauf quand ce qui le suit continue la valeur d'un nom (deuxième revue de la PR 1640) : un
    // signe collé au fermant (`« abc »(voir`), un opérateur qui finit la ligne (`password: « abc »
    // ||`) ou commence la suivante (`|| …`). Le masque d'un nom relirait le masque et la suite comme
    // une seule valeur, lignes suivantes comprises, jusqu'à un dernier fermant, que ce masque
    // prendrait à son tour : de ligne en ligne, tout le texte. Le fermant reste alors, comme un
    // autre ; collé à la valeur, rien ne change.
    const dernier =
      fin === dernierFermant &&
      dernierMasque < fin &&
      separeDeLaSuite(texte, fin + 1) &&
      !valeurContinuee(fin + 1);
    if (!dernier && finDeLaValeur === fin) continue;
    rendu += `${texte.slice(copie, debut)}${MASQUE}`;
    copie = dernier ? fin + 1 : finDeLaValeur;
  }
  return rendu + texte.slice(copie);
}

/**
 * Escouade (#1568, relevé par la revue de la PR 1545) : la suite d'une valeur entre guillemets
 * espacés ({@link GUILLEMETS_ESPACES}), dont le masque d'avant ne prenait que le guillemet ouvrant.
 * Dans « Mot de passe : « Soleil2024 » », `token: « abc123def »` ou `password: “ hunter2 ”`, le
 * masque d'un nom lit la valeur jusqu'à l'espace : il rendait « Mot de passe : [private value]
 * Soleil2024 » », et le mot de passe restait lisible au registre et dans le texte envoyé au modèle.
 * Le texte, qui portait un masque, était refusé avant la carte.
 *
 * Ce masque ne lit qu'un texte que tous les autres laissent tel quel ({@link stable}), où le
 * guillemet ouvrant n'est donc plus : il lit un masque qui suit un séparateur (`:`, `=`, `=>`) et
 * ses blancs, suivi, sur sa ligne, de la valeur et du premier guillemet, qui doit être le fermant
 * de la paire, à {@link LONGUEUR_D_UNE_VALEUR} signes au plus. La valeur devient un masque. Le fermant part avec elle s'il est le dernier de la
 * ligne (« Mot de passe : [private value] »), et reste sinon, séparé d'elle par un blanc
 * (« Mot de passe : [private value] » pour demain » ») ; collé à elle, rien ne change. Il reste
 * aussi devant ce que le masque d'un nom lirait comme la suite de la valeur : un signe collé à lui,
 * un opérateur, une ligne qui continue ({@link valeursQuiContinuent}). Ainsi le texte rendu ne se
 * relit pas comme une valeur à masquer : le masque ne se prolonge ni d'un fermant à l'autre, ni de
 * ligne en ligne par son fermant. Limite connue (troisième revue de la PR 1640) : une valeur qui
 * porte un guillemet droit, une accolade ou un crochet refermait peut-être, pour le masque d'un nom,
 * une chaîne ou un bloc ouverts avant le nom (`echo "password: « a\" »`). Masquée, elle les laisse
 * ouverts, et des lignes qui suivent en commençant par un opérateur sont masquées aussi, de ligne
 * en ligne. Rien n'y devient lisible ; `docs/approvals.md` le décrit. Pas quand ce fermant ferme une citation ouverte avant le masque, sur sa ligne, que les
 * fermants qui le suivent ne ferment pas : dans « « Le mot de passe : abc pour le wifi » dit-il »,
 * il ne suit pas une valeur. Ni après un masque qui suit un mot : un jeton, une clé ou une carte dans
 * une phrase n'ouvre pas de valeur.
 *
 * Il ne voit pas le guillemet ouvrant, que le masque d'avant a pris : un fermant qui suit sur sa
 * ligne la valeur d'un nom, sans guillemet (`password: abc et puis il a dit » fin`), se lit de même,
 * car le masque d'avant rend le même texte. Il n'ajoute un masque qu'à un texte qui en porte déjà
 * un, donc déjà refusé : rien n'est refusé en plus, sauf un texte qui porte lui-même `[private
 * value]` suivi d'une valeur et d'un fermant, comme une ligne du registre écrite avant lui. Remasquée
 * à la lecture, elle se lit comme le texte entier masqué aujourd'hui.
 */
function masquerLaSuiteDesGuillemets(texte: string): string {
  let rendu = texte;
  for (const [ouvrant, fermant] of GUILLEMETS_ESPACES)
    if (rendu.includes(fermant) && rendu.includes(MASQUE))
      rendu = masquerJusquAuFermant(rendu, ouvrant, fermant);
  return rendu;
}

/**
 * Escouade (#921) : ce que les masques avalent sans le masquer. `\"Bearer x\",\"access_token\": \"…\"` :
 * le jeton va jusqu'à l'espace et emporte la clé qui le suit, collée à sa virgule ; sa valeur reste
 * lisible, et plus rien ne dit que c'en est une. De même la suite d'un en-tête qui est un objet ou une
 * liste, dont seul le premier mot est masqué, et celle d'une chaîne triple échappée de Python, dont
 * seuls les guillemets le sont. Arrêter le masque plus tôt changeait ce que lisent les passages
 * suivants, et rendait lisibles des secrets que `main` masquait (revue de la PR 919).
 *
 * Ces valeurs se relèvent donc sur le texte avant qu'un passage le masque ({@link releverLesValeurs}),
 * et se masquent en dernier, sur le texte que tous les autres masques laissent tel quel
 * ({@link masquerLesValeursRelevees}), là où elles suivent un `[private value]`. Chaque valeur est
 * rangée sous son premier mot ({@link premierMot}).
 */
type ValeursRelevees = Map<string, Set<string>>;
/** Au-delà, les valeurs d'un même premier mot ne se comparent plus : la ligne entière est masquée. */
const VALEURS_PAR_MOT = 8;
/** Ce qui sépare un masque de la suite de la valeur : des blancs, des guillemets, leur échappement, un `:`, un fermant. */
const ENTRE_LE_MASQUE_ET_LA_SUITE = /[\s\\"'`:,;)\]}]*/y;
/** Le premier mot d'une valeur, au plus 64 signes. */
const PREMIER_MOT = /[^\s\\"'`:,;)\]}]{1,64}/y;
/**
 * Une clé entre guillemets échappés, à la fin de ce qu'un `Bearer` prend : `x\",\"access_token\":`,
 * avec le début de sa valeur quand elle a une espace (`x\",\"password\":\"correct` puis `horse\"`).
 */
const CLE_AVALEE =
  /(?:\\{1,15}|`)["']([\w.$-]{1,100})(?:\\{1,15}|`)["']:?((?:(?:\\{1,15}|`)["'])?)([^\\"'`]{0,200})$/;
/** Ce qui sépare une clé avalée ({@link CLE_AVALEE}) de sa valeur. */
const APRES_LA_CLE = /\s*:?\s*(?=\S)/y;
/** Un en-tête dont la valeur est un objet ou une liste. */
const EN_TETE_EN_STRUCTURE =
  /\b(?:proxy-)?(authorization|(?:set-)?cookie)(?:\\{0,15}["']|`["'])?[ \t]*[:=]\s*(?=[[{])/gi;
/** Des triples guillemets échappés : `\"\"\"`. */
const TRIPLE_ECHAPPE = /(\\{1,15}["'])\1\1/g;
/** Le nom qui les précède, à la fin du texte lu : `password = `, `\"password\": `. */
const NOM_AVANT_UN_TRIPLE =
  /([\w$-]{1,100})(?:\\{1,15}["'])?[ \t]{0,9}[:=][ \t]{0,9}[fFbBrRuU]{0,2}$/;
/** La plus longue structure lue ; au-delà, ou jamais fermée, elle est prise jusque-là. */
const LONGUEUR_D_UNE_STRUCTURE = 2_000;
/** Un en-tête entre guillemets, dont la valeur, entre guillemets, commence à la ligne suivante. */
const EN_TETE_PUIS_LIGNE =
  /\b(?:proxy-)?(authorization|(?:set-)?cookie)((?:\\{0,15}|`)["'])[ \t]*:[ \t\r]*\n\s*((?:\\{0,15}|`)["'])/gi;

function premierMot(texte: string, position: number): string {
  PREMIER_MOT.lastIndex = position;
  return PREMIER_MOT.exec(texte)?.[0] ?? "";
}

/** La fin d'un objet ou d'une liste qui s'ouvre à `debut`, chaînes comprises. */
function finDeLaStructure(texte: string, debut: number): number {
  const limite = Math.min(texte.length, debut + LONGUEUR_D_UNE_STRUCTURE);
  let profondeur = 0;
  let chaine = "";
  for (let i = debut; i < limite; i++) {
    const car = texte.charAt(i);
    if (car === "\\" || car === "`" || car === '"' || car === "'") {
      const guillemet = guillemetEchappe(texte, i) || car;
      if (chaine === "" && /["']$/.test(guillemet)) chaine = guillemet;
      else if (guillemet === chaine) chaine = "";
      i += guillemet.length - 1;
    } else if (car === "\n")
      // Une apostrophe d'un commentaire (`// durée d'une session`) n'ouvre pas une chaîne au-delà.
      chaine = "";
    else if (chaine !== "") continue;
    else if (car === "{" || car === "[") profondeur++;
    else if ((car === "}" || car === "]") && --profondeur === 0) return i + 1;
  }
  return limite;
}

/** Relève dans `releve` les valeurs que les masques avaleraient à moitié ({@link ValeursRelevees}). */
function releverLesValeurs(texte: string, releve: ValeursRelevees): void {
  const ajouter = (valeur: string) => {
    // Les guillemets et les blancs du bord restent : le texte garde ses chaînes fermées.
    ENTRE_LE_MASQUE_ET_LA_SUITE.lastIndex = 0;
    ENTRE_LE_MASQUE_ET_LA_SUITE.test(valeur);
    let fin = valeur.length;
    while (fin > 0 && /[\s\\"'`]/.test(valeur.charAt(fin - 1))) fin--;
    const nette = valeur.slice(ENTRE_LE_MASQUE_ET_LA_SUITE.lastIndex, fin);
    const mot = premierMot(nette, 0);
    if (mot === "" || nette.startsWith(MASQUE)) return;
    const valeurs = releve.get(mot);
    if (valeurs === undefined) releve.set(mot, new Set([nette]));
    else if (valeurs.size <= VALEURS_PAR_MOT) valeurs.add(nette);
  };
  if (!/[\\`]["']/.test(texte) && !/[[{]/.test(texte)) return;
  // La clé avalée par un `Bearer`.
  let lu = 0;
  for (const trouve of texte.matchAll(BEARER)) {
    if (trouve.index < lu) continue;
    const jeton = trouve.index + trouve[0].length;
    const fin = finDuMot(texte, jeton);
    lu = fin;
    const cle = CLE_AVALEE.exec(texte.slice(Math.max(jeton, fin - 400), fin));
    if (cle === null || !cleDUnSecret(cle[1] ?? "")) continue;
    // La valeur commence dans le mot, entre guillemets : sa fin est le même guillemet.
    if (cle[2]) {
      const limite = texte.indexOf("\n", fin);
      const finDeLigne = limite === -1 ? texte.length : limite;
      const fermant = fermantEchappe(texte, fin, cle[2], finDeLigne);
      lu = fermant === -1 ? finDeLigne : fermant;
      ajouter(texte.slice(fin, lu));
      continue;
    }
    if (cle[3]) continue;
    APRES_LA_CLE.lastIndex = fin;
    if (!APRES_LA_CLE.test(texte)) continue;
    const debut = APRES_LA_CLE.lastIndex;
    lu = finDuJeton(texte, debut, "", false, true);
    ajouter(texte.slice(debut, lu));
  }
  // La suite d'un en-tête qui est un objet ou une liste, après son premier mot.
  lu = 0;
  for (const trouve of texte.matchAll(EN_TETE_EN_STRUCTURE)) {
    if (trouve.index < lu || /cookie$/i.test(trouve[1] ?? "")) continue;
    const debut = trouve.index + trouve[0].length;
    lu = finDeLaStructure(texte, debut);
    const mot = finDuMot(texte, debut, lu);
    ajouter(texte.slice(mot, lu));
  }
  // La suite d'une chaîne triple échappée.
  lu = 0;
  for (const trouve of texte.matchAll(TRIPLE_ECHAPPE)) {
    if (trouve.index < lu) continue;
    const nom = NOM_AVANT_UN_TRIPLE.exec(
      texte.slice(Math.max(0, trouve.index - 140), trouve.index),
    );
    if (nom === null || !cleDUnSecret(nom[1] ?? "")) continue;
    const debut = trouve.index + trouve[0].length;
    const fermant = texte.indexOf(trouve[0], debut);
    lu = fermant === -1 ? texte.length : fermant;
    ajouter(texte.slice(debut, lu));
  }
}

/** Vrai quand ce nom de clé porte un secret : un nom de secret, ou un en-tête d'identité. */
function cleDUnSecret(nom: string): boolean {
  return (
    /^(?:proxy-)?(?:authorization|(?:set-)?cookie)$/i.test(nom) ||
    nommeUnSecret(nom, SECRET_DEVANT_UNE_VALEUR, false)
  );
}

/**
 * Escouade (#921) : masque chaque valeur relevée ({@link releverLesValeurs}) qui suit un masque, aux
 * guillemets et aux blancs près. Il ne lit qu'un texte que tous les autres masques laissent tel quel
 * ({@link stable}), et n'y ajoute que des `[private value]`.
 */
function masquerLesValeursRelevees(
  texte: string,
  releve: ValeursRelevees,
): string {
  if (releve.size === 0) return texte;
  let rendu = "";
  let copie = 0;
  for (
    let masque = texte.indexOf(MASQUE);
    masque !== -1;
    masque = texte.indexOf(MASQUE, Math.max(copie, masque + MASQUE.length))
  ) {
    ENTRE_LE_MASQUE_ET_LA_SUITE.lastIndex = masque + MASQUE.length;
    ENTRE_LE_MASQUE_ET_LA_SUITE.test(texte);
    const debut = ENTRE_LE_MASQUE_ET_LA_SUITE.lastIndex;
    const valeurs = releve.get(premierMot(texte, debut));
    if (valeurs === undefined) continue;
    let fin = debut;
    if (valeurs.size > VALEURS_PAR_MOT) {
      fin = texte.indexOf("\n", debut);
      if (fin === -1) fin = texte.length;
    } else
      for (const valeur of valeurs)
        if (texte.startsWith(valeur, debut))
          fin = Math.max(fin, debut + valeur.length);
    if (fin === debut) continue;
    rendu += texte.slice(copie, debut) + MASQUE;
    copie = fin;
  }
  return rendu + texte.slice(copie);
}

/**
 * Une chaîne d'un objet ou d'une liste, qui commence par `nom=`, le nom fait des signes permis dans
 * celui d'un cookie : `">= 0.6"`, la version de Node d'un `package-lock.json`, n'en est pas un.
 */
const CHAINE_DE_COOKIE = /["']([\w!#$%&*+.^|~-]{1,200}=[^"'\\\n]*)/g;

/**
 * Vrai quand une chaîne de cet objet ou de cette liste est un cookie, `nom=valeur`. Pas une empreinte
 * d'un fichier de verrouillage (`"sha512-…=="`), dont le `=` ne finit que le base64, ni une valeur
 * faite de variables (`"sid=$SID"`), ni une valeur déjà masquée.
 */
function porteUnCookie(structure: string, formesPermises: boolean): boolean {
  for (const [, cookie = ""] of structure.matchAll(CHAINE_DE_COOKIE)) {
    const valeur = cookie.slice(cookie.indexOf("=") + 1);
    if (/^=?$/.test(valeur) || valeur.startsWith(MASQUE)) continue;
    if (formesPermises && seulementDesVariables(cookie)) continue;
    return true;
  }
  return false;
}

/**
 * Escouade (#921) : les en-têtes que les masques d'avant laissent entiers : une valeur entre
 * guillemets à la ligne suivante (`"Authorization":` puis `"…"`), et un `Cookie` dont la valeur est
 * une liste ou un objet (`"Cookie": ["sid=…"]`). Comme pour un `Cookie` sur sa ligne, la valeur doit
 * porter un `=` : `cookie: { secure: true }` est un réglage.
 */
function masquerLesEnTetesEntiers(
  texte: string,
  formesPermises: boolean,
): string {
  if (!/authorization|cookie/i.test(texte)) return texte;
  const permise = valeursPermises(texte, formesPermises);
  const aMasquer: { debut: number; fin: number }[] = [];
  let lu = 0;
  for (const trouve of texte.matchAll(EN_TETE_EN_STRUCTURE)) {
    if (!/cookie$/i.test(trouve[1] ?? "")) continue;
    const debut = trouve.index + trouve[0].length;
    // Une structure se lit une fois : un en-tête qu'elle contient ne la relit pas.
    if (debut < lu) continue;
    const fin = finDeLaStructure(texte, debut);
    lu = fin;
    if (porteUnCookie(texte.slice(debut, fin), formesPermises))
      aMasquer.push({ debut, fin });
  }
  for (const trouve of texte.matchAll(EN_TETE_PUIS_LIGNE)) {
    const debut = trouve.index + trouve[0].length;
    const ouvrant = trouve[3] ?? "";
    const finDeLigne = texte.indexOf("\n", debut);
    const limite = finDeLigne === -1 ? texte.length : finDeLigne;
    const fermant =
      ouvrant.length > 1
        ? fermantEchappe(texte, debut, ouvrant, limite)
        : texte.slice(debut, limite).search(/(?<!\\)["']/) + debut;
    const fin = fermant < debut ? limite : fermant;
    const valeur = texte.slice(debut, fin);
    if (fin === debut || valeur.includes(MASQUE) || permise(debut, fin))
      continue;
    if (/cookie$/i.test(trouve[1] ?? "") && !valeur.includes("=")) continue;
    aMasquer.push({ debut, fin });
  }
  let rendu = "";
  let copie = 0;
  for (const { debut, fin } of aMasquer.sort((a, b) => a.debut - b.debut)) {
    if (debut < copie) continue;
    rendu += texte.slice(copie, debut) + MASQUE;
    copie = fin;
  }
  return rendu + texte.slice(copie);
}

/**
 * Repasse le masque, `passages` fois au plus, jusqu'à ce que le texte ne change plus : le texte
 * stable, ou `undefined` s'il change encore au dernier passage.
 *
 * Escouade (#907, revue de la PR 919) : un passage lit d'abord {@link unPassage}, et le dernier
 * masque ({@link masquerLesGuillemetsEchappes}) seulement quand celui-ci laisse le texte tel quel.
 * Le masque d'avant #907 suit donc son chemin, passage pour passage, jusqu'au texte qu'il rendait,
 * au même passage ; le dernier masque n'y ajoute que des `[private value]`, puis le masque d'avant
 * relit ce qu'il a changé. Lu à chaque passage, le dernier masque retirait des guillemets au texte
 * que lisait le passage suivant, qui ne prolongeait plus un masque que `main` prolongeait :
 * `curl -d "{\"password\":\"hun\\\"ter2\"}" https://a && PGPASSWORD="correct horse battery staple"`
 * laissait lisible `horse battery staple`.
 *
 * Le masque d'avant doit se stabiliser dans ses `passages`, comme avant. Une fois stable, `main`
 * aurait rendu ce texte : le repli, qui ne suit pas son chemin, ne le remplacera pas, et ses
 * passages (`passagesDuRepli`) s'ajoutent à ceux du dernier masque et de ce qu'il fait relire. Si
 * le texte change encore au dernier, il devient `[private value]` en entier.
 *
 * Escouade (#928, revue de la PR 1545) : les masques des formes sans nom ou sans séparateur
 * ({@link masquerLesFormesNues}) passent de même, en dernier, quand le dernier masque de #907
 * laisse lui aussi le texte tel quel. Lus dans chaque passage, ils masquaient le début d'une
 * valeur, ou le nom collé à elle (`"Password 5secret =" …`), et le masque d'un nom ou d'une phrase,
 * qui se prolongeait sur `main` au passage suivant jusqu'à la fin de la ligne, s'arrêtait : la
 * suite restait lisible. Ici, le texte de `main` est atteint d'abord, et ils n'y ajoutent que des
 * `[private value]`.
 *
 * Escouade (#1568) : la suite d'une valeur entre guillemets espacés
 * ({@link masquerLaSuiteDesGuillemets}) passe après eux, quand ils laissent à leur tour le texte tel
 * quel : elle lit le masque que les autres ont posé sur le guillemet ouvrant.
 */
function stable(
  texte: string,
  formesPermises: boolean,
  passages: number,
  passagesDuRepli = 0,
): string | undefined {
  let rendu = texte;
  let stableAvant907 = false;
  const releve: ValeursRelevees = new Map();
  for (
    let passage = 0;
    passage < passages + (stableAvant907 ? passagesDuRepli : 0);
    passage++
  ) {
    releverLesValeurs(rendu, releve);
    let suivant = unPassage(rendu, formesPermises);
    if (suivant === rendu) {
      stableAvant907 = true;
      suivant = masquerLesGuillemetsEchappes(rendu, formesPermises);
      // Escouade (#928) : de même, les formes sans nom ou sans séparateur, sur le texte que les
      // masques d'avant, celui de #907 compris, laissent tel quel.
      if (suivant === rendu)
        suivant = masquerLesFormesNues(rendu, formesPermises);
      // Escouade (#1568) : puis la suite d'une valeur entre guillemets espacés, sur le texte que tous
      // les autres masques laissent tel quel.
      if (suivant === rendu) suivant = masquerLaSuiteDesGuillemets(rendu);
      // Escouade (#921) : enfin ce que les masques ont avalé sans le masquer, et les en-têtes qu'ils
      // laissent entiers.
      if (suivant === rendu) suivant = masquerLesValeursRelevees(rendu, releve);
      if (suivant === rendu)
        suivant = masquerLesEnTetesEntiers(rendu, formesPermises);
      if (suivant === rendu) return rendu;
    }
    rendu = suivant;
  }
  return stableAvant907 ? MASQUE : undefined;
}

/**
 * Le masque d'un texte (`maskSecretsInText`, `types.ts`) : {@link unPassage}, repassé jusqu'à ce
 * que le texte ne change plus. Il ne rend qu'un
 * texte qu'un passage laisse tel quel : il est donc idempotent par construction (#818), et le
 * registre remasque à la lecture une ligne déjà masquée à l'écriture, que l'essai d'une règle
 * compare (`rule-backtest.ts`). Un passage peut en appeler un autre : le masque d'une valeur peut
 * emporter son guillemet fermant (`echo "token=abc" && export GH_TOKEN="$API_TOKEN"`), et la ligne,
 * relue, ne ferme plus ses chaînes ; la forme permise qui la suit est alors masquée au passage
 * d'après (quatrième revue de la PR 842). Le masque ne fait qu'ajouter des `[private value]` : un
 * texte que le premier passage laisse tel quel est rendu tel quel, et `hidesSecret` reste d'accord
 * avec lui.
 *
 * Si le texte change encore après `passages`, le repli le masque depuis le début sans aucune forme
 * permise, `passagesDuRepli` fois au plus : c'est le masque d'avant #483, aux noms connus et au
 * port près, avec ceux de #844, qui se stabilise dès le passage d'après. S'il change encore, ce que seul un défaut du
 * repérage peut faire, le texte entier est remplacé par `[private value]`, qui se relit tel quel.
 * Le masque s'arrête donc toujours, reste linéaire, et masque plus, jamais moins. Depuis #907, un
 * texte que seul le dernier masque change encore au dernier passage n'a pas de repli : il est
 * remplacé en entier ({@link stable}).
 *
 * Escouade (#898) : un long texte a moins de passages ({@link LECTURE_DU_MASQUE}). Un texte qui ne
 * se stabilise pas (`` -u`") `` répété, dont chaque passage ne referme que les dernières valeurs)
 * faisait huit passages entiers : vingt de ces valeurs derrière 200 000 caractères multipliaient
 * par huit le coût du reste.
 */
export function masquerLesSecrets(
  texte: string,
  passages = PASSAGES,
  passagesDuRepli = PASSAGES,
): string {
  const permis = passagesPermis(texte.length);
  const premiers = Math.min(passages, permis);
  const duRepli = Math.min(passagesDuRepli, permis - premiers);
  return (
    stable(texte, true, premiers, duRepli) ??
    stable(texte, false, duRepli) ??
    MASQUE
  );
}

/**
 * Escouade (#898) : ce que le masque lit en tout, passages et repli compris, en caractères. Jusqu'à
 * 37 500 caractères, il a ses quatre passages et ses quatre de repli ; au-delà, ses passages se
 * partagent cette lecture, le repli retiré d'abord : six à 50 000 caractères, trois à 100 000, deux
 * jusqu'à 150 000. Au-delà, un seul : le texte qu'il laisse tel quel est rendu tel quel, celui qu'il
 * change est masqué en entier, faute d'un passage qui confirme ce masque. Un texte qui ne se
 * stabilise pas dans ses passages est masqué en entier, comme un texte qui ne se stabilise jamais :
 * dans le doute, on masque. Le refus ne change pas : il suit le premier passage.
 */
const LECTURE_DU_MASQUE = 300_000;

/** Le nombre de passages, repli compris, qu'un texte de cette longueur peut avoir. */
function passagesPermis(longueur: number): number {
  return Math.max(1, Math.floor(LECTURE_DU_MASQUE / Math.max(longueur, 1)));
}
