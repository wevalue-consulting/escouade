// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#483, suite de #232, #721, #794 et #800) : le repérage d'un secret que la carte de
 * validation masque (`approvalPreview`, `maskSecretsInText` et `hidesSecret` dans `types.ts`).
 *
 * Ce que la carte masque est refusé avant elle, quelle que soit la règle : un envoi reconnu, une
 * frappe, une adresse ou une commande de l'ordinateur d'un collègue IA, une commande dans un dossier
 * de l'agent. Le registre garde le même texte masqué. Un faux positif ne cache donc pas seulement un
 * bout de la carte : il bloque l'action, sans recours. Ce module resserre le repérage sur ce qui ne
 * peut pas porter de secret, et sur rien d'autre. Un vrai secret masqué et refusé avant #483 le reste
 * (revue de la PR 842) :
 *
 * - **un nom connu qui contient un mot de secret sans en nommer un** ({@link NOMS_SANS_SECRET}) :
 *   `passengers`, le champ `bypass`, `max_tokens`, `next_page_token`, `$skiptoken`, et `pageToken`
 *   dans la requête d'une adresse. Il vaut pour le nom entier, lu mot par mot quelle que soit son
 *   écriture (`nextPageToken`, `--next-page-token`). Un mot de plus en fait un autre nom, qui reste un secret
 *   (`fb_page_token`, `x-vercel-protection-bypass`, `bypass_code`, `passage_key`), de même qu'un nom
 *   tout en capitales, celui d'une variable d'environnement (`PAGE_TOKEN`, `SYNC_TOKEN`) ;
 * - **une valeur qui ne porte qu'un nom, du code ou rien** ({@link valeurSansSecret}) : un motif
 *   cherché (`grep "password="`), une variable (`$API_TOKEN`, `${DB_PASSWORD}`, `{token}`), un type
 *   (`password: string`), un appel ou un indice écrit comme du code (`getpass.getpass()`,
 *   `os.environ['TOKEN']`), un membre d'une racine de code qui nomme un secret (`req.query.token`).
 *   La carte montre alors tout ce qui partira : le nom, jamais le secret qu'il désigne. Quand un `=`
 *   suit sur la ligne (`api_key: str = "sk-…"`), c'est ce qui suit ce `=` qui se juge, et de même
 *   après une valeur de repli (`process.env.TOKEN || "ghp_…"`, {@link replisSecrets}) ;
 * - **`bearer` dans une phrase** ({@link bearerDansUnePhrase}) : juste après un mot sur la même ligne
 *   (`fix bearer handling`, `the bearer of good news`), et suivi d'un mot ordinaire. En tête d'une
 *   ligne, après `Authorization`, après un nom d'option ou d'en-tête (`--header`, `-H`, `X-Token`),
 *   ou après tout autre signe, tout ce qui suit `Bearer` reste un secret, même un mot ordinaire ;
 * - **le port d'une adresse** : `http://vault-token:8200/` n'est pas `token:8200`.
 *
 * Ce qui reste un secret, même proche : `Authorization: Bearer abc`, `token=abc`, `api_key=…` dans
 * une commande `curl`, `export X_TOKEN=abc`, `password=$Summer2024` (une variable n'est écrite qu'en
 * capitales, sans chiffre), `${TOKEN:-abc}` (une valeur par défaut), `os.getenv("TOKEN", "abc")`,
 * `getpass("abc1")`, `Hello()`, `password=Top.Secret` (un membre hors d'une racine de code),
 * `const token: string = 'abc';`, `process.env.TOKEN || "abc"`, `const pageToken = 'abc';`.
 *
 * Le masque reste idempotent (#818) et linéaire : un texte qu'il a masqué se masque de même. Le
 * masque du registre et le refus avant la carte lisent ce même repérage.
 */

/** Ce que contient le nom d'un champ qui porte un secret (`approvalPreview`, `types.ts`). */
export const SECRET_DANS_UN_NOM =
  /pass|secret|token|authorization|cookie|credential/i;

/** Ce qui finit le nom d'un secret devant `=` ou `:`, dans un texte ({@link masquerApresUnNom}). */
const SECRET_DEVANT_UNE_VALEUR = /password|token|secret|api[_-]?key/i;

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
  secret: RegExp,
  ecritures = true,
): boolean {
  if (!secret.test(nom)) return false;
  if (!/[a-z]/.test(nom)) return true;
  return !(
    (ecritures && ECRITURES_SANS_SECRET.has(nom)) ||
    SANS_SECRET.test(motsDuNom(nom))
  );
}

/** Ce qui peut suivre une valeur sans en faire partie : guillemet, parenthèse, crochet, accolade fermants, virgule. */
const FERMANTS = "[\"'`)\\]},]*";
const NOM_EN_CHAINE = `(?:"[A-Za-z_]+"|'[A-Za-z_]+')`;
/** Le nom d'un appel ou d'un indice écrit comme du code : pointé (`getpass.getpass`), ou en minuscule (`getpass`). */
const NOM_DE_CODE = "(?:(?:[A-Za-z_]+\\.)+[A-Za-z_]+|[a-z_][A-Za-z_]*)";

/**
 * Une valeur qui ne porte qu'un nom, du code ou rien. Elle se lit en entier, entre un guillemet
 * ouvrant et des {@link FERMANTS}. Pas de chiffre dans une variable, dans un nom de code, dans une
 * chaîne qu'un appel reçoit ni dans un indice : `$ABC123`, `{abc123}`, `getpass("abc1")` et
 * `Summer[2024]` restent des secrets.
 */
const VALEUR_DE_CODE = new RegExp(
  `^["'\`]?(?:${[
    // Rien : un motif cherché (`grep "password="`), une valeur vide (`token: ""`).
    "",
    // Une variable d'environnement, toujours en capitales : `$API_TOKEN`.
    "\\$[A-Z_]+",
    // Une variable entre accolades, sans valeur par défaut : `${DB_PASSWORD}`, `${this.token}`, `{token}`.
    "\\$?\\{[A-Za-z_][A-Za-z_.]*\\}",
    // Un type ou une valeur du langage : `password: string`, `token = None`.
    "(?:string|str|String|number|int|bool|boolean|bytes|any|unknown|None|null|nil|undefined|true|false|SecretStr)",
    // Un appel ou un indice écrit comme du code : `getpass.getpass()`, `os.environ['TOKEN']`, `getpass()`.
    `${NOM_DE_CODE}(?:\\(${NOM_EN_CHAINE}?\\)|\\[(?:${NOM_EN_CHAINE}|[A-Za-z_]+)\\])+`,
  ].join("|")})${FERMANTS}$`,
);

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
/** Un membre d'une racine de code : `req.query.token`, `process.env.GITHUB_TOKEN`, `settings.api_key`. */
const MEMBRE = new RegExp(
  `^["'\`]?(?:${RACINES_DE_CODE.join("|")})(?:\\.[A-Za-z_]+)*\\.([A-Za-z_]+)${FERMANTS}$`,
);
/** Le dernier mot du nom d'un secret, entier : `token` de `GITHUB_TOKEN`, `key` de `api_key`. */
const MOT_DE_SECRET =
  /(?:^|_)(?:password|passwd|token|secret|key|cookie|credentials?|authorization)$/;

/**
 * Vrai quand cette valeur ne porte qu'un nom, du code ou rien ({@link VALEUR_DE_CODE}), ou un membre
 * d'une racine de code dont le dernier nom finit par un mot de secret entier (`req.query.token`) : la
 * carte la montre telle qu'elle partira, et le secret qu'elle désigne n'y est pas.
 * `password=Top.Secret` et `password=self.passion` restent des secrets.
 */
export function valeurSansSecret(valeur: string): boolean {
  if (VALEUR_DE_CODE.test(valeur)) return true;
  const dernier = MEMBRE.exec(valeur)?.[1];
  return dernier !== undefined && MOT_DE_SECRET.test(motsDuNom(dernier));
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

/** Un `=` (pas `==`) sur la même ligne, après la valeur. */
const EGAL_EN_SUITE = /[ \t]*=(?!=)[ \t]*/y;

/**
 * Vrai quand un `=` suit la valeur sur sa ligne et que ce qui le suit porte un secret, ou n'est pas
 * sur la ligne : `api_key: str = "sk-…"` déclare un type, puis donne la valeur. Le type ne vaut que
 * si rien ne suit, ou ce qui ne porte pas de secret (`token: str = None`).
 */
function valeurDonneeEnSuite(
  texte: string,
  fin: number,
  finDe: (debut: number) => number,
): boolean {
  EGAL_EN_SUITE.lastIndex = fin;
  if (!EGAL_EN_SUITE.test(texte)) return false;
  const debut = EGAL_EN_SUITE.lastIndex;
  const suite = texte.slice(debut, finDe(debut));
  return suite === "" || !valeurSansSecret(suite);
}

/**
 * Ce qui donne, sur la ligne, une autre valeur après la première (revue de la PR 842) : une valeur
 * de repli, une condition, une concaténation. Précédé d'un espace ou en tête de ligne, et suivi d'un
 * espace, d'un guillemet ou de la fin de la ligne.
 */
const OPERATEURS_EN_SUITE = [
  "||", // `process.env.TOKEN || "…"`
  "??", // `process.env.TOKEN ?? "…"`
  "?:", // `System.getenv("TOKEN") ?: "…"` (Kotlin, PHP)
  "or", // `os.getenv("TOKEN") or "…"` (Python)
  "else", // `settings.api_key if settings else "…"` (Python)
  "?", // `process.env.TOKEN ? "…" : null`
  ":", // `process.env.TOKEN ? process.env.TOKEN : "…"`
  "&&", // `process.env.TOKEN && "…"`
  "and", // `os.getenv("TOKEN") and "…"` (Python)
  "+", // `process.env.PREFIX_TOKEN + "…"`
]
  .map((operateur) => operateur.replace(/[|?+]/g, "\\$&"))
  .join("|");
const OPERATEUR_EN_SUITE = new RegExp(
  `(?<=^|[ \\t])(?:${OPERATEURS_EN_SUITE})(?=[ \\t"'\`]|$)[ \\t]*`,
  "gm",
);
/** Une ligne qui commence par un opérateur continue la précédente (`  || "…"`, `  : "…"`). */
const LIGNE_QUI_CONTINUE = new RegExp(
  `[ \\t]*(?:${OPERATEURS_EN_SUITE})(?=[ \\t"'\`]|$)`,
  "my",
);
const JUSQU_A_UNE_FIN = /[^\s;]*/y;
/** Un littéral : une chaîne, préfixe compris (`f"…"`, `b'…'`, `@"…"`, `$"…"`), ou un nombre. */
const LITTERAL = /^(?:[bfruBFRU]{1,2}|[$@]{1,2})?["'`]|^[-+]?\.?\d/;

/**
 * Vrai quand ce que donne un opérateur porte un secret : un littéral ({@link LITTERAL}) qui ne porte
 * pas qu'un nom ou du code (`''`, `"${DEFAULT_TOKEN}"` n'en portent pas), ou rien sur la ligne, la
 * valeur venant à la suivante. Un nom n'en porte pas : après ces opérateurs, c'est une variable
 * (`fallback`, `null`) ou, dans le shell, une commande (`|| echo absent`).
 */
function suiteSecrete(suite: string): boolean {
  return suite === "" || (LITTERAL.test(suite) && !valeurSansSecret(suite));
}

/**
 * Pour un texte : vrai quand, après `fin` sur la même ligne, un opérateur ({@link OPERATEURS_EN_SUITE})
 * donne une valeur qui porte un secret : `const token = process.env.TOKEN || "ghp_…";`,
 * `api_key = settings.api_key if settings else "sk-…"`. La ligne continue sur la suivante quand
 * celle-ci commence par un opérateur, comme Prettier coupe une condition. Chaque opérateur se juge
 * une fois par texte, et les curseurs avancent : le masque reste linéaire.
 */
function replisSecrets(texte: string): (fin: number) => boolean {
  let positions: number[] | undefined;
  let suivant = 0;
  let finDeLigne = -1;
  return (fin) => {
    if (positions === undefined) {
      positions = [];
      for (const operateur of texte.matchAll(OPERATEUR_EN_SUITE)) {
        const debut = operateur.index + operateur[0].length;
        JUSQU_A_UNE_FIN.lastIndex = debut;
        JUSQU_A_UNE_FIN.test(texte);
        if (suiteSecrete(texte.slice(debut, JUSQU_A_UNE_FIN.lastIndex)))
          positions.push(operateur.index);
      }
    }
    if (finDeLigne < fin) {
      finDeLigne = fin;
      for (;;) {
        finDeLigne = texte.indexOf("\n", finDeLigne);
        if (finDeLigne === -1) {
          finDeLigne = texte.length;
          break;
        }
        LIGNE_QUI_CONTINUE.lastIndex = finDeLigne + 1;
        if (!LIGNE_QUI_CONTINUE.test(texte)) break;
        finDeLigne++;
      }
    }
    while (suivant < positions.length && positions[suivant] < fin) suivant++;
    return suivant < positions.length && positions[suivant] < finDeLigne;
  };
}

/** Ce qui suit le nom d'un secret et son `=` ou son `:`. */
const NOM_PUIS_SEPARATEUR = /(password|token|secret|api[_-]?key)\s*[=:]\s*/gi;
/** Ce qui fait partie du nom entier devant le mot de secret : `X-Amz-Security-`, `$skip`, `page`. */
const DANS_UN_NOM = /[A-Za-z0-9_$-]/;

/**
 * `password=…`, `token: …`, `secret=…`, `api_key=…` : la valeur, jusqu'à un espace ou un `;`, devient
 * `[private value]`. Pas quand le nom entier est un nom connu sans secret, ni quand la valeur ne porte
 * pas de secret ({@link valeurSansSecret}) et qu'aucune valeur ne la suit ({@link valeurDonneeEnSuite},
 * {@link replisSecrets}), ni pour le port d'une adresse (`http://vault-token:8200/`). Le reste du texte se lit ensuite, valeur
 * comprise : `$skiptoken=X&token=abc` masque `token=abc`.
 */
export function masquerApresUnNom(texte: string): string {
  let rendu = "";
  let copie = 0;
  const finDeValeur = finsDeValeur(texte);
  const finApresUnEgal = finsDeValeur(texte);
  const repliSecret = replisSecrets(texte);
  for (const trouve of texte.matchAll(NOM_PUIS_SEPARATEUR)) {
    const debutDuMot = trouve.index;
    if (debutDuMot < copie) continue;
    const debutDeLaValeur = debutDuMot + trouve[0].length;
    const finDeLaValeur = finDeValeur(debutDeLaValeur);
    if (finDeLaValeur === debutDeLaValeur) continue;
    if (dejaMasque(texte, debutDeLaValeur, FIN_APRES_UN_NOM)) continue;
    let debutDuNom = debutDuMot;
    while (debutDuNom > 0 && DANS_UN_NOM.test(texte.charAt(debutDuNom - 1)))
      debutDuNom--;
    const nom = texte.slice(debutDuNom, debutDuMot) + trouve[1];
    const valeur = texte.slice(debutDeLaValeur, finDeLaValeur);
    // `pageToken` n'est un nom connu que dans la requête d'une adresse, après `?` ou `&`.
    const dansUneRequete = /[?&]/.test(texte.charAt(debutDuNom - 1));
    if (!nommeUnSecret(nom, SECRET_DEVANT_UNE_VALEUR, dansUneRequete)) continue;
    if (
      valeurSansSecret(valeur) &&
      !valeurDonneeEnSuite(texte, finDeLaValeur, finApresUnEgal) &&
      !repliSecret(finDeLaValeur)
    )
      continue;
    if (
      trouve[0] === `${trouve[1]}:` &&
      texte.slice(Math.max(0, debutDuNom - 3), debutDuNom) === "://" &&
      /^\d{1,5}(?:[/?#]|$)/.test(valeur)
    )
      continue;
    rendu += `${texte.slice(copie, debutDeLaValeur)}${MASQUE}`;
    copie = finDeLaValeur;
  }
  return rendu + texte.slice(copie);
}

/**
 * Vrai quand `bearer` est écrit dans une phrase : juste après un mot sur la même ligne, espaces et
 * guillemets passés (`fix bearer handling`), sauf `Authorization` et un nom d'option ou d'en-tête
 * (`--header`, `-H`, `X-Token`). En tête d'une ligne, ou après tout autre signe (`:`, `=`, une
 * virgule, une parenthèse), il annonce un jeton.
 */
function bearerDansUnePhrase(texte: string, debut: number): boolean {
  let avant = debut;
  while (avant > 0 && /[ \t"'`]/.test(texte.charAt(avant - 1))) avant--;
  let mot = avant;
  while (mot > 0 && /[\p{L}\p{N}]/u.test(texte.charAt(mot - 1))) mot--;
  return (
    mot < avant &&
    texte.charAt(mot - 1) !== "-" &&
    !/^authorization$/i.test(texte.slice(mot, avant))
  );
}
/** Un mot ordinaire, suivi au plus d'une ponctuation : `handling"`, `of`, `Tokens.` */
const MOT_ORDINAIRE = /^[A-Za-z][a-z]{0,24}["'`.,;:!?)\]}]*$/;

/**
 * `Bearer …` : tout ce qui suit, jusqu'à un espace, devient `Bearer [private value]`. Pas quand ce
 * qui suit ne porte pas de secret ({@link valeurSansSecret} : `Bearer $API_TOKEN`) et qu'aucune
 * valeur de repli ne le suit (`"Bearer " + (process.env.TOKEN || "ghp_…")`), ni quand
 * `bearer` est écrit dans une phrase et suivi d'un mot ordinaire ({@link bearerDansUnePhrase}).
 */
export function masquerApresBearer(texte: string): string {
  let rendu = "";
  let copie = 0;
  const repliSecret = replisSecrets(texte);
  for (const trouve of texte.matchAll(/Bearer\s+/gi)) {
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
    if (dejaMasque(texte, debutDeLaValeur, FIN_APRES_BEARER)) continue;
    const valeur = texte.slice(debutDeLaValeur, finDeLaValeur);
    if (valeurSansSecret(valeur) && !repliSecret(finDeLaValeur)) continue;
    if (bearerDansUnePhrase(texte, debut) && MOT_ORDINAIRE.test(valeur))
      continue;
    rendu += `${texte.slice(copie, debut)}Bearer ${MASQUE}`;
    copie = finDeLaValeur;
  }
  return rendu + texte.slice(copie);
}
