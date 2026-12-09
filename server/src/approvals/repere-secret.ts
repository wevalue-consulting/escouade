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
 * peut pas porter de secret, et sur rien d'autre :
 *
 * - **un nom connu qui contient un mot de secret sans en nommer un** ({@link NOMS_SANS_SECRET}) :
 *   `passengers`, `bypass`, `max_tokens`, `next_page_token`, `$skiptoken`, `X-Amz-Security-Token`.
 *   Il se lit mot par mot, quelle que soit l'écriture du nom (`nextPageToken`, `next_page_token`,
 *   `--next-page-token`). Un nom qui garde un mot de secret hors d'un nom connu reste un secret :
 *   `bypass_token`, `access_token`, `page_token_secret` ;
 * - **une valeur qui ne porte qu'un nom, du code ou rien** ({@link valeurSansSecret}) : un motif
 *   cherché (`grep "password="`), une variable (`$API_TOKEN`, `${DB_PASSWORD}`, `{token}`), un type
 *   (`password: string`), un appel ou un indice sur des noms (`getpass.getpass()`,
 *   `os.environ['TOKEN']`), un membre qui nomme un secret (`req.query.token`). La carte montre alors
 *   tout ce qui partira : le nom, jamais le secret qu'il désigne ;
 * - **`bearer` dans une phrase** ({@link bearerDansUnePhrase}) : après un mot (`fix bearer handling`,
 *   `the bearer of good news`) et suivi d'un mot ordinaire. Après `Authorization:`, un `:`, un `=`,
 *   un `-` (`--oauth2-bearer`), une virgule ou en tête du texte, tout ce qui suit `Bearer` reste un
 *   secret, même un mot ordinaire ;
 * - **le port d'une adresse** : `http://vault-token:8200/` n'est pas `token:8200`.
 *
 * Ce qui reste un secret, même proche : `Authorization: Bearer abc`, `token=abc`, `api_key=…` dans
 * une commande `curl`, `export X_TOKEN=abc`, `password=$Summer2024` (une variable n'est écrite qu'en
 * capitales), `${TOKEN:-abc}` (une valeur par défaut), `os.getenv("TOKEN", "abc")`,
 * `getpass("abc1")`, `password=correct.horse` (un membre qui ne nomme pas de secret).
 *
 * Le masque reste idempotent (#818) : un texte qu'il a masqué se masque de même. Le masque du
 * registre et le refus avant la carte lisent ce même repérage : ce qui passe n'est pas masqué, et ce
 * qui est masqué est refusé.
 */

/** Ce que contient le nom d'un champ qui porte un secret (`approvalPreview`, `types.ts`). */
export const SECRET_DANS_UN_NOM =
  /pass|secret|token|authorization|cookie|credential/i;

/** Ce qui finit le nom d'un secret devant `=` ou `:`, dans un texte ({@link masquerApresUnNom}). */
const SECRET_DEVANT_UNE_VALEUR = /password|token|secret|api[_-]?key/i;

/**
 * Les noms connus qui contiennent un mot de secret sans en nommer un. Chaque motif se lit sur les
 * mots du nom, en minuscules, joints par `_` ({@link motsDuNom}), et vaut pour des mots entiers.
 */
const NOMS_SANS_SECRET = [
  // `pass` d'un voyageur, d'un contournement, d'une boussole, d'un passage ; `secret` d'un secrétaire.
  "passengers?",
  "bypass(?:es|ed)?",
  "compass",
  "passages?",
  "secretar(?:y|ies|iat)",
  // Un compte de jetons d'un modèle de langue, ou sa limite : un nombre.
  "(?:max(?:_new|_completion|_output)?|min|total|num|prompt|completion|input|output|cached|reasoning|budget)_?tokens",
  "tokens?_(?:count|limit|budget|usage|used)",
  // Un repère de pagination ou de synchronisation, que l'application a donné elle-même.
  "(?:(?:next|prev|previous)_?)?page_?token",
  "skip_?token",
  "(?:next_?)?sync_?token",
  "continuation_?token",
  // Le jeton de session d'une adresse S3 pré-signée : il ne sert à rien sans la clé qui a signé.
  "amz_security_token",
];
const SANS_SECRET = new RegExp(
  `(?<=^|_)(?:${NOMS_SANS_SECRET.join("|")})(?=_|$)`,
  "g",
);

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
 * Vrai quand ce nom nomme un secret : il contient un mot de `secret`, hors d'un nom connu qui n'en
 * nomme pas ({@link NOMS_SANS_SECRET}). Un nom sans nom connu se juge tel quel, comme avant #483.
 */
export function nommeUnSecret(nom: string, secret: RegExp): boolean {
  if (!secret.test(nom)) return false;
  const mots = motsDuNom(nom);
  const reste = mots.replace(SANS_SECRET, "");
  return reste === mots || secret.test(reste.replaceAll("_", ""));
}

/** Ce qui peut suivre une valeur sans en faire partie : guillemet, parenthèse, crochet, accolade fermants, virgule. */
const FERMANTS = "[\"'`)\\]},]*";
const NOM_EN_CHAINE = `(?:"[A-Za-z_]+"|'[A-Za-z_]+')`;

/**
 * Une valeur qui ne porte qu'un nom, du code ou rien. Elle se lit en entier, entre un guillemet
 * ouvrant et des {@link FERMANTS}. Pas de chiffre dans un nom de code, dans une chaîne qu'un appel
 * reçoit ni dans un indice : `getpass("abc1")` et `Summer[2024]` restent des secrets.
 */
const VALEUR_DE_CODE = new RegExp(
  `^["'\`]?(?:${[
    // Rien : un motif cherché (`grep "password="`), une valeur vide (`token: ""`).
    "",
    // Une variable d'environnement, toujours en capitales : `$API_TOKEN`.
    "\\$[A-Z_][A-Z0-9_]*",
    // Une variable entre accolades, sans valeur par défaut : `${DB_PASSWORD}`, `${this.token}`, `{token}`.
    "\\$?\\{[A-Za-z_][A-Za-z0-9_.]*\\}",
    // Un type ou une valeur du langage : `password: string`, `token = None`.
    "(?:string|str|String|number|int|bool|boolean|bytes|any|unknown|None|null|nil|undefined|true|false|SecretStr)",
    // Un appel ou un indice sur des noms : `getpass.getpass()`, `os.environ['TOKEN']`, `Optional[str]`.
    `(?:[A-Za-z_]+\\.)*[A-Za-z_]+(?:\\(${NOM_EN_CHAINE}?\\)|\\[(?:${NOM_EN_CHAINE}|[A-Za-z_]+)\\])+`,
  ].join("|")})${FERMANTS}$`,
);
/** Un membre : `req.query.token`, `process.env.GITHUB_TOKEN`. Son dernier nom doit nommer un secret. */
const MEMBRE = new RegExp(`^["'\`]?(?:[A-Za-z_]+\\.)+([A-Za-z_]+)${FERMANTS}$`);

/**
 * Vrai quand cette valeur ne porte qu'un nom, du code ou rien ({@link VALEUR_DE_CODE}), ou un membre
 * dont le dernier nom nomme un secret (`req.query.token`) : la carte la montre telle qu'elle partira,
 * et le secret qu'elle désigne n'y est pas.
 */
export function valeurSansSecret(valeur: string): boolean {
  if (VALEUR_DE_CODE.test(valeur)) return true;
  const dernier = MEMBRE.exec(valeur)?.[1];
  return (
    dernier !== undefined &&
    (SECRET_DANS_UN_NOM.test(dernier) || SECRET_DEVANT_UNE_VALEUR.test(dernier))
  );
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

/** Ce qui suit le nom d'un secret et son `=` ou son `:`. */
const NOM_PUIS_SEPARATEUR = /(password|token|secret|api[_-]?key)\s*[=:]\s*/gi;
/** Ce qui fait partie du nom entier devant le mot de secret : `X-Amz-Security-`, `$skip`, `page`. */
const DANS_UN_NOM = /[A-Za-z0-9_$-]/;

/**
 * `password=…`, `token: …`, `secret=…`, `api_key=…` : la valeur, jusqu'à un espace ou un `;`, devient
 * `[private value]`. Pas quand le nom entier est un nom connu sans secret, ni quand la valeur ne porte
 * pas de secret ({@link valeurSansSecret}), ni pour le port d'une adresse (`//vault-token:8200/`).
 * Le reste du texte se lit ensuite, valeur comprise : `$skiptoken=X&token=abc` masque `token=abc`.
 */
export function masquerApresUnNom(texte: string): string {
  let rendu = "";
  let copie = 0;
  // Le prochain espace ou `;`, déjà cherché : une valeur sautée (`$skiptoken=…&$skiptoken=…`) ne
  // fait pas relire la suite du texte à chaque nom, ce qui rendait le masque quadratique.
  let finConnue = -1;
  for (const trouve of texte.matchAll(NOM_PUIS_SEPARATEUR)) {
    const debutDuMot = trouve.index;
    if (debutDuMot < copie) continue;
    const debutDeLaValeur = debutDuMot + trouve[0].length;
    if (finConnue < debutDeLaValeur) {
      finConnue = debutDeLaValeur;
      while (finConnue < texte.length && !/[\s;]/.test(texte.charAt(finConnue)))
        finConnue++;
    }
    const finDeLaValeur = finConnue;
    if (finDeLaValeur === debutDeLaValeur) continue;
    if (dejaMasque(texte, debutDeLaValeur, FIN_APRES_UN_NOM)) continue;
    let debutDuNom = debutDuMot;
    while (debutDuNom > 0 && DANS_UN_NOM.test(texte.charAt(debutDuNom - 1)))
      debutDuNom--;
    const nom = texte.slice(debutDuNom, debutDuMot) + trouve[1];
    const valeur = texte.slice(debutDeLaValeur, finDeLaValeur);
    if (!nommeUnSecret(nom, SECRET_DEVANT_UNE_VALEUR)) continue;
    if (valeurSansSecret(valeur)) continue;
    if (
      trouve[0] === `${trouve[1]}:` &&
      texte.slice(Math.max(0, debutDuNom - 2), debutDuNom) === "//" &&
      /^\d{1,5}(?:[/?#]|$)/.test(valeur)
    )
      continue;
    rendu += `${texte.slice(copie, debutDeLaValeur)}${MASQUE}`;
    copie = finDeLaValeur;
  }
  return rendu + texte.slice(copie);
}

/**
 * Vrai quand `bearer` est écrit dans une phrase : après une lettre ou un chiffre, espaces et
 * guillemets passés (`fix bearer handling`), sauf après `Authorization`. En tête du texte, ou après
 * tout autre signe (`:`, `=`, le `-` de `--oauth2-bearer`, une virgule, une parenthèse), il annonce
 * un jeton.
 */
function bearerDansUnePhrase(texte: string, debut: number): boolean {
  let avant = debut;
  while (avant > 0 && /[\s"'`]/.test(texte.charAt(avant - 1))) avant--;
  return (
    avant > 0 &&
    /[\p{L}\p{N}]/u.test(texte.charAt(avant - 1)) &&
    !/authorization$/i.test(texte.slice(Math.max(0, avant - 13), avant))
  );
}
/** Un mot ordinaire, suivi au plus d'une ponctuation : `handling"`, `of`, `Tokens.` */
const MOT_ORDINAIRE = /^[A-Za-z][a-z]{0,24}["'`.,;:!?)\]}]*$/;

/**
 * `Bearer …` : tout ce qui suit, jusqu'à un espace, devient `Bearer [private value]`. Pas quand ce
 * qui suit ne porte pas de secret ({@link valeurSansSecret} : `Bearer $API_TOKEN`), ni quand
 * `bearer` est écrit dans une phrase et suivi d'un mot ordinaire ({@link bearerDansUnePhrase}).
 */
export function masquerApresBearer(texte: string): string {
  let rendu = "";
  let copie = 0;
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
    if (valeurSansSecret(valeur)) continue;
    if (bearerDansUnePhrase(texte, debut) && MOT_ORDINAIRE.test(valeur))
      continue;
    rendu += `${texte.slice(copie, debut)}Bearer ${MASQUE}`;
    copie = finDeLaValeur;
  }
  return rendu + texte.slice(copie);
}
