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
 * Le masque est idempotent par construction (#818) : il se repasse jusqu'à ce que le texte ne
 * change plus ({@link masquerLesSecrets}). Il reste linéaire. Le masque du registre et le refus
 * avant la carte lisent ce même repérage.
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
 */
const NOM_PUIS_SEPARATEUR =
  /(password|token|secret|api[_-]?key)\s*(?:[=:]|(?:\?\?|\|\||&&|\*\*|\/\/|<<|>>>?|[-+*/%&|^.?])=)\s*/gi;
/** Ce qui fait partie du nom entier devant le mot de secret : `X-Amz-Security-`, `$skip`, `page`. */
const DANS_UN_NOM = /[A-Za-z0-9_$-]/;

/**
 * `password=…`, `token: …`, `secret=…`, `api_key=…` : la valeur, jusqu'à un espace ou un `;`, devient
 * `[private value]`. Pas quand le nom entier est un nom connu sans secret, ni quand le reste de la
 * ligne ne porte qu'un nom ou du code ({@link restesSansSecret}), ni pour le port d'une adresse
 * (`http://vault-token:8200/`). Un nom dans ce reste permis en fait partie (`${TOKEN:-}`). Le reste
 * du texte se lit ensuite, valeur comprise : `$skiptoken=X&token=abc` masque `token=abc`. Sans
 * `formesPermises`, aucun reste n'est permis : c'est le repli de {@link masquerLesSecrets}.
 */
export function masquerApresUnNom(
  texte: string,
  formesPermises = true,
): string {
  let rendu = "";
  let copie = 0;
  let permis = 0;
  const finDeValeur = finsDeValeur(texte);
  const finDuReste = restesSansSecret(texte);
  for (const trouve of texte.matchAll(NOM_PUIS_SEPARATEUR)) {
    const debutDuMot = trouve.index;
    if (debutDuMot < copie || debutDuMot < permis) continue;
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
    copie = finDeLaValeur;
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
    if (
      formesPermises &&
      !trouve[0].includes("\n") &&
      finDuReste(debutDeLaValeur, false) !== -1
    )
      continue;
    rendu += `${texte.slice(copie, debut)}Bearer ${MASQUE}`;
    copie = finDeLaValeur;
  }
  return rendu + texte.slice(copie);
}

/**
 * Les passages du masque, puis ceux du repli. Sur le corpus et 300 000 textes tirés au hasard, aucun
 * texte n'a changé plus de deux fois : un troisième passage le confirme, et le quatrième est une
 * marge.
 */
const PASSAGES = 4;

/**
 * Un passage du masque : {@link masquerApresUnNom} puis {@link masquerApresBearer}. Sans
 * `formesPermises`, aucun reste n'est permis.
 */
function unPassage(texte: string, formesPermises: boolean): string {
  return masquerApresBearer(
    masquerApresUnNom(texte, formesPermises),
    formesPermises,
  );
}

/**
 * Repasse le masque, `passages` fois au plus, jusqu'à ce que le texte ne change plus : le texte
 * stable, ou `undefined` s'il change encore au dernier passage.
 */
function stable(
  texte: string,
  formesPermises: boolean,
  passages: number,
): string | undefined {
  let rendu = texte;
  for (let passage = 0; passage < passages; passage++) {
    const suivant = unPassage(rendu, formesPermises);
    if (suivant === rendu) return rendu;
    rendu = suivant;
  }
  return undefined;
}

/**
 * Le masque d'un texte (`maskSecretsInText`, `types.ts`) : {@link masquerApresUnNom} puis
 * {@link masquerApresBearer}, repassés jusqu'à ce que le texte ne change plus. Il ne rend qu'un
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
 * port près, qui se stabilise dès le passage d'après. S'il change encore, ce que seul un défaut du
 * repérage peut faire, le texte entier est remplacé par `[private value]`, qui se relit tel quel.
 * Le masque s'arrête donc toujours, reste linéaire, et masque plus, jamais moins.
 */
export function masquerLesSecrets(
  texte: string,
  passages = PASSAGES,
  passagesDuRepli = PASSAGES,
): string {
  return (
    stable(texte, true, passages) ??
    stable(texte, false, passagesDuRepli) ??
    MASQUE
  );
}
