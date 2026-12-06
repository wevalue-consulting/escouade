// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#367 point 3, #372 point 1) : des corps de réponse d'erreur de Docs et de Fichiers, pour
 * les tests des deux connecteurs (`lasuite-docs.test.ts`, `lasuite-drive.test.ts`), qui passent par
 * la même règle (`laSuiteErrorDetail`).
 */

/** L'hôte du fournisseur d'identité, qu'aucun message ne doit nommer. */
export const HOTE_DU_FOURNISSEUR = "idp.ministere.test";

/**
 * Une adresse de reconnexion silencieuse, comme django-lasuite et mozilla-django-oidc la donnent :
 * chez le fournisseur d'identité, `prompt=none`, avec son `state`.
 */
export const ADRESSE_DE_RECONNEXION = `https://${HOTE_DU_FOURNISSEUR}/realms/lasuite/protocol/openid-connect/auth?response_type=code&client_id=drive&prompt=none&state=etat-de-reconnexion`;

/** Ce qu'aucun message ne doit contenir : l'hôte, la requête, le nom du champ. */
export const MORCEAUX_D_ADRESSE = [
  HOTE_DU_FOURNISSEUR,
  "prompt=none",
  "etat-de-reconnexion",
  "refresh_url",
  "refreshUrl",
  "redirect",
  "//",
] as const;

/** Les statuts d'une réponse d'erreur : ceux dont le message lit le détail, et les autres. */
export const STATUTS = [400, 401, 403, 404, 409, 429, 500, 502] as const;

/**
 * Des corps qui portent une adresse, et ce qui doit en rester (le détail sans adresse), quand le
 * statut fait lire le détail.
 */
export const CORPS_A_ADRESSE: readonly {
  nom: string;
  corps: unknown;
  reste: string | null;
}[] = [
  {
    nom: "le 401 de session de django-lasuite (#355), à n'importe quel statut",
    corps: {
      error: "the authentication session has expired",
      refresh_url: ADRESSE_DE_RECONNEXION,
    },
    reste: "error: the authentication session has expired",
  },
  {
    nom: "le 403 de mozilla-django-oidc (SessionRefresh), qui n'a que l'adresse",
    corps: { refresh_url: ADRESSE_DE_RECONNEXION },
    reste: null,
  },
  {
    nom: "drf-standardized-errors : une adresse en `detail`, nommée par `attr` ou dans une phrase",
    corps: {
      type: "client_error",
      errors: [
        {
          code: "session",
          detail: ADRESSE_DE_RECONNEXION,
          attr: "refresh_url",
        },
        {
          code: "session",
          detail: `Reconnect at ${ADRESSE_DE_RECONNEXION}`,
          attr: null,
        },
        { code: "redirect", detail: "Follow the next step.", attr: "next" },
        { code: "expired", detail: "Session expired.", attr: null },
      ],
    },
    reste: "Session expired",
  },
  {
    nom: "un champ au nom d'adresse, sans schéma : en camelCase, après un sigle (revue de la PR 377)",
    corps: {
      detail: "Session expired.",
      redirectUri: `${HOTE_DU_FOURNISSEUR}/auth?prompt=none&state=etat-de-reconnexion`,
      URLRefresh: `${HOTE_DU_FOURNISSEUR}/auth?prompt=none&state=etat-de-reconnexion`,
      OIDCCallback: `${HOTE_DU_FOURNISSEUR}/auth?prompt=none`,
    },
    reste: "Session expired",
  },
  {
    nom: "un nom d'adresse ou deux barres coupés par un invisible : liant, CGJ, remplissage hangul (revue de la PR 377)",
    corps: {
      detail: "Session expired.",
      "refresh_u\u00ADrl": `${HOTE_DU_FOURNISSEUR}/auth?prompt=none`,
      "refresh_u\u200Drl": `${HOTE_DU_FOURNISSEUR}/auth?prompt=none`,
      "refresh_u\u034Frl": `${HOTE_DU_FOURNISSEUR}/auth?prompt=none`,
      "refresh_u\u3164rl": `${HOTE_DU_FOURNISSEUR}/auth?prompt=none`,
      zwsp: `/\u200B/${HOTE_DU_FOURNISSEUR}/auth?prompt=none`,
      soft: `/\u00AD/${HOTE_DU_FOURNISSEUR}/auth?prompt=none`,
      zwj: `/\u200D/${HOTE_DU_FOURNISSEUR}/auth?prompt=none`,
      cgj: `/\u034F/${HOTE_DU_FOURNISSEUR}/auth?prompt=none`,
      hangul: `/\u3164/${HOTE_DU_FOURNISSEUR}/auth?prompt=none`,
    },
    reste: "Session expired",
  },
  {
    nom: "chaque mot qui désigne une adresse, seul dans son nom, la valeur sans barres",
    corps: {
      detail: "Session expired.",
      href: `${HOTE_DU_FOURNISSEUR}/href`,
      location: `${HOTE_DU_FOURNISSEUR}/location`,
      callback: `${HOTE_DU_FOURNISSEUR}/callback`,
      link: `${HOTE_DU_FOURNISSEUR}/link`,
      links: [`${HOTE_DU_FOURNISSEUR}/links`],
      urls: [`${HOTE_DU_FOURNISSEUR}/urls`],
      uris: [`${HOTE_DU_FOURNISSEUR}/uris`],
      redirect_to: `${HOTE_DU_FOURNISSEUR}/redirect`,
      return_uri: `${HOTE_DU_FOURNISSEUR}/uri`,
      avatar_url: `${HOTE_DU_FOURNISSEUR}/url`,
    },
    reste: "Session expired",
  },
  {
    nom: "une adresse sous un autre nom : sans schéma, à barres inverses, en www. (après `_` aussi), en https: sans barres, après une fin de ligne",
    corps: {
      detail: "Session expired.",
      retry: `//${HOTE_DU_FOURNISSEUR}/auth?prompt=none`,
      see: `www.${HOTE_DU_FOURNISSEUR}/auth?prompt=none`,
      // GFM fait un lien d'un `www.` après `_` (revue de la PR 377).
      souligne: `Expired, see _www.${HOTE_DU_FOURNISSEUR}/auth?prompt=none&state=etat-de-reconnexion`,
      back: `\\\\${HOTE_DU_FOURNISSEUR}/auth?prompt=none`,
      // Un navigateur complète `https:hote` en `https://hote` (revue de la PR 377).
      bare: `https:${HOTE_DU_FOURNISSEUR}/auth?state=etat-de-reconnexion`,
      split: `Open\r\n//${HOTE_DU_FOURNISSEUR}/auth?prompt=none`,
      [`https://${HOTE_DU_FOURNISSEUR}/auth?prompt=none`]: "go there",
    },
    reste: "Session expired",
  },
];

/** Des étiquettes Unicode : aucun écran ne les montre. */
const ETIQUETTES_CACHEES = "\u{E0049}\u{E0047}\u{E004E}";

/**
 * Le début d'un détail piégé : des étiquettes, chaque fin de ligne que `surUneLigne` change, un lien,
 * une image, du HTML, du code, une entité. Sans adresse : un détail qui en porte une n'est pas
 * recopié du tout.
 */
const DEBUT_PIEGE = `Titre${ETIQUETTES_CACHEES}\r\n# Faux titre\u0085[x](piege) ![i](image.png)\u2028<img src=x> \`code\`\u2029&#x202E; `;

/** Ce début, sous le nom du champ, tel que le modèle le lit avant l'échappement. */
const DEBUT_NETTOYE =
  "title: Titre # Faux titre [x](piege) ![i](image.png) <img src=x> `code` &#x202E; ";

/**
 * Assez de « é » pour que l'emoji qui suit commence au 300e caractère : la coupe tombe entre ses deux
 * moitiés, et la première part avec lui.
 */
const REMPLISSAGE = "é".repeat(299 - DEBUT_NETTOYE.length);

/** Le détail piégé, sous le champ `title` : trop long, sur plusieurs lignes, avec son Markdown. */
export const DETAIL_PIEGE = `${DEBUT_PIEGE}${REMPLISSAGE}👍 et la suite, coupée.`;

/**
 * Ce que le modèle lit : une ligne, 299 caractères (l'emoji coupé part entier), puis huit barres
 * obliques devant `[ ] [ ] < ` ` &`.
 */
export const DETAIL_LU = `title: Titre # Faux titre \\[x\\](piege) !\\[i\\](image.png) \\<img src=x> \\\`code\\\` \\&#x202E; ${REMPLISSAGE}`;
