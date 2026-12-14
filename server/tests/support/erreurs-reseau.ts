// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#381, point 7) : des messages qu'un `fetch` qui lève peut porter, pour les tests des
 * connecteurs qui les recopient après « … could not be reached » (Microsoft 365, Google Drive, Docs,
 * Fichiers), par la règle commune `messageDuReseau` (`markdown-link.ts`). Depuis #412, aussi pour
 * la phrase d'un refus de Google Drive et le message d'une erreur que rend un outil, qui suivent la
 * même règle.
 */
import {
  ADRESSE_DE_RECONNEXION,
  HOTE_DU_FOURNISSEUR,
} from "./erreurs-la-suite";

export { HOTE_DU_FOURNISSEUR };

/** Une erreur de `fetch`, comme Bun la lève : un `TypeError` ; seul son message compte ici. */
export function erreurDeFetch(message: string): TypeError {
  return new TypeError(message);
}

/**
 * Ce que Bun 1.4.3 dit d'une connexion coupée, mesuré : ses accents graves ouvriraient une zone de
 * code à l'écran.
 */
export const CONNEXION_COUPEE =
  "ECONNRESET: The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()";

/** Ce que le modèle en lit : le même message, ses accents graves échappés. */
export const CONNEXION_COUPEE_LUE =
  "ECONNRESET: The socket connection was closed unexpectedly. For more information, pass \\`verbose: true\\` in the second argument to fetch()";

/**
 * Ce que Bun dit d'un nom introuvable : un nom d'hôte seul, qui n'est pas une adresse au sens de la
 * règle. Il reste, et dit d'où vient la panne.
 */
export const HOTE_INTROUVABLE = `getaddrinfo ENOTFOUND ${HOTE_DU_FOURNISSEUR}`;

/** Des étiquettes Unicode : aucun écran ne les montre. */
const ETIQUETTES = "\u{E0049}\u{E0047}\u{E004E}";

/** Le début du message piégé : des étiquettes, chaque fin de ligne, un lien, une image, du HTML. */
const DEBUT_PIEGE = `ECONNRESET${ETIQUETTES}\r\n# Faux titre\u0085[x](piege) ![i](image.png) <img src=x> \`code\` &#x202E; `;

/** Ce début, tel que le modèle le lit avant l'échappement : une ligne. */
const DEBUT_NETTOYE =
  "ECONNRESET # Faux titre [x](piege) ![i](image.png) <img src=x> `code` &#x202E; ";

/** Assez de « é » pour que l'emoji qui suit commence à la 300e unité : la coupe tombe dedans. */
const REMPLISSAGE = "é".repeat(299 - DEBUT_NETTOYE.length);

/** Le message piégé : sur plusieurs lignes, avec son Markdown, trop long, sans adresse. */
export const MESSAGE_PIEGE = `${DEBUT_PIEGE}${REMPLISSAGE}👍 et la suite, coupée.`;

/**
 * Ce que le modèle en lit : une ligne, 299 caractères (l'emoji coupé part entier), puis huit barres
 * obliques devant `[ ] [ ] < ` ` &`.
 */
export const MESSAGE_PIEGE_LU = `ECONNRESET # Faux titre \\[x\\](piege) !\\[i\\](image.png) \\<img src=x> \\\`code\\\` \\&#x202E; ${REMPLISSAGE}`;

/**
 * Des messages qui portent une adresse, sous chacune des formes que la règle reconnaît : avec son
 * schéma, sans schéma (`//`), à barres inverses, en `www.`, en `https:` sans barres, coupée par un
 * invisible ou par une fin de ligne. Depuis #476 : un nom d'hôte sans schéma suivi de son chemin,
 * une adresse encodée en pourcentages, une adresse IPv4 avec son port et son chemin. Depuis #514 et
 * #558, les formes plus bas. Aucun n'est recopié.
 */
export const MESSAGES_A_ADRESSE: readonly string[] = [
  `Unable to connect to ${ADRESSE_DE_RECONNEXION}`,
  `fetch failed: //${HOTE_DU_FOURNISSEUR}/bucket/item?X-Amz-Signature=signature-de-l-adresse`,
  `proxy refused \\\\${HOTE_DU_FOURNISSEUR}\\auth?prompt=none`,
  `proxy refused www.${HOTE_DU_FOURNISSEUR}/auth?state=etat-de-reconnexion`,
  `redirected to https:${HOTE_DU_FOURNISSEUR}/auth?state=etat-de-reconnexion`,
  `see h​ttps://${HOTE_DU_FOURNISSEUR}/auth?prompt=none`,
  `Open\r\n//${HOTE_DU_FOURNISSEUR}/auth?prompt=none`,
  // Le trait d'union conditionnel et ZWJ, que `cleanText` garde : la règle les retire pour lire.
  `Unable to connect to /­/${HOTE_DU_FOURNISSEUR}/auth?prompt=none`,
  `Unable to connect to w‍ww.${HOTE_DU_FOURNISSEUR}/auth?prompt=none`,
  // #476 : une adresse présignée écrite sans `https://`, qui part avec sa signature.
  `fetch failed: ${HOTE_DU_FOURNISSEUR}/bucket/item?X-Amz-Signature=signature-de-l-adresse`,
  // #476 : la même adresse de reconnexion, encodée en pourcentages comme dans un `redirect_uri`.
  `invalid redirect_uri https%3A%2F%2F${HOTE_DU_FOURNISSEUR}%2Fauth%3Fstate%3Detat-de-reconnexion`,
  // #476 : une adresse IPv4 avec son port et son chemin, sans schéma.
  "Unable to connect to 10.0.0.5:8443/auth?prompt=none",
  // #514, point 1 : le nom d'un service de Compose, sans point, avec son port et son chemin.
  "Unable to connect to minio:9000/bucket/item?X-Amz-Signature=signature-de-l-adresse",
  // #514, point 2 : une adresse IPv6 entre crochets, avec son port et son chemin.
  "Unable to connect to [fd00::5]:8443/auth?prompt=none",
  // #514, point 5 : un chemin et une requête encodés, sans schéma.
  `fetch failed: ${HOTE_DU_FOURNISSEUR}%2Fbucket%2Fitem%3FX-Amz-Signature%3Dsignature-de-l-adresse`,
  // #558 : un caractère de contrôle, VT ou FF, entre l'hôte et son port ou son chemin. `cleanText`
  // en fait U+FFFD, et la requête qui suit est reconnue comme après une fin de ligne.
  "Unable to connect to minio\u000B:9000/bucket/item?X-Amz-Signature=signature-de-l-adresse",
  `fetch failed: ${HOTE_DU_FOURNISSEUR}\u000C/bucket/item?X-Amz-Signature=signature-de-l-adresse`,
  // #1002 : une ancre, une requête sans clé ou à clé vide, après une fin de ligne qui suit l'hôte
  // ou son port ; puis une fin de ligne dans le nom ou dans l'adresse IPv4, et un VT dans une
  // adresse IPv6 ; puis un VT entre l'hôte et une ancre.
  "fetch failed: minio\n:9000/auth#etat-de-reconnexion",
  "fetch failed: 10.0.0.5\n/auth?etat-de-reconnexion",
  "fetch failed: 10.0.0.5\n#signature-de-l-adresse",
  "fetch failed: 10.0.0.5\n/auth?=etat-de-reconnexion",
  "fetch failed: idp\n.ministere.test/auth?prompt=none",
  "fetch failed: 10.0.\n0.5:8443/auth?prompt=none",
  "Unable to connect to [fd00::5\u000B]:8443/auth?prompt=none",
  `fetch failed: ${HOTE_DU_FOURNISSEUR}\u000B#signature-de-l-adresse`,
  // #1031 : un nom, une adresse IPv4 ou un nom sans point suivis de leur point final, celui de la
  // racine du DNS ; puis une fin de ligne avant ou après ce point.
  `fetch failed: ${HOTE_DU_FOURNISSEUR}./bucket/item?X-Amz-Signature=signature-de-l-adresse`,
  "Unable to connect to minio.:9000/auth#etat-de-reconnexion",
  "fetch failed: 10.0.0.5.#signature-de-l-adresse",
  "fetch failed: 10.0.0.5.\n#signature-de-l-adresse",
  "fetch failed: 10.0.0.5\n./auth#etat-de-reconnexion",
];

/**
 * Le message piégé, suivi d'une adresse de téléchargement qui porte son jeton (revue de la PR 403) :
 * l'adresse vient après la 300e unité, que la coupe aurait laissée dehors. Rien n'est recopié.
 */
export function piegeAvecAdresse(adresse: string): string {
  return `${MESSAGE_PIEGE} ${adresse}`;
}

/** Ce qu'aucun message ne doit contenir d'une adresse : son chemin, sa requête, sa signature. */
export const MORCEAUX_D_ADRESSE_RESEAU = [
  "//",
  "prompt=none",
  "etat-de-reconnexion",
  "X-Amz-Signature",
  "signature-de-l-adresse",
  "/auth",
] as const;
