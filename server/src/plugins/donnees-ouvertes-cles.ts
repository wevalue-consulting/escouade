// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#878, spec 29 §5, question 7) : les API à clé gratuite de l'État, Sirene de l'INSEE et
 * Météo-France. Une variable par API, posée par l'exploitant dans le coffre de l'instance ; une API
 * dont la variable manque ou est vide reste fermée.
 *
 * Ce qui tient la clé :
 * - OÙ ELLE PART. À l'origine et sous le chemin écrits ici, jamais à une adresse que le catalogue
 *   seul donne : la fiche d'une API se modifie par un membre de l'organisation qui la publie, et une
 *   clé envoyée à l'adresse de la fiche partirait chez qui l'a écrite. `enteteDeCle` ne rend la clé
 *   que pour une adresse composée et vérifiée qui est sous cette origine et ce chemin.
 * - PAR OÙ. L'en-tête que l'API documente, jamais l'adresse, que la référence et le registre
 *   montrent : `X-INSEE-Api-Key-Integration` pour l'INSEE (relevé le 15/12/2026 dans les
 *   descriptions OpenAPI de Sirene 3.11 et 4), `apikey` pour Météo-France (sa passerelle le demande
 *   dans sa réponse 401, relevée le même jour).
 * - CE QUI N'EN DIT RIEN. Aucun texte rendu au modèle, au registre ou au journal ne la reprend : les
 *   phrases nomment la variable, jamais sa valeur.
 *
 * Météo-France : ses fiches du catalogue donnent la page de chaque API sur son portail, pas l'adresse
 * de l'API (toutes sauf « Météo des Forêts », relevé le 15/12/2026). L'adresse se lit alors dans la
 * description OpenAPI de la fiche (`servers`), servie par ce portail à une adresse de la forme écrite
 * ici (`portail.documentation`), et n'est retenue que sous l'origine et le chemin de la clé.
 */

export type ApiACle = Readonly<{
  /** La variable d'environnement qui porte la clé. */
  variable: string;
  /** Le nom de l'API, dit à l'exploitant et au modèle. */
  nom: string;
  /** L'origine où la clé part, et elle seule. */
  origine: string;
  /** Le chemin sous lequel la clé part, fini par `/`. */
  prefixe: string;
  /** L'en-tête qui porte la clé. */
  entete: string;
  /**
   * Quand le catalogue donne une page du portail au lieu de l'adresse de l'API : le début de cette
   * page, et la forme exacte de l'adresse de la description OpenAPI où l'adresse de l'API se lit.
   */
  portail?: Readonly<{ page: string; documentation: RegExp }>;
}>;

export const APIS_A_CLE: readonly ApiACle[] = Object.freeze([
  Object.freeze({
    variable: "DONNEES_OUVERTES_CLE_SIRENE",
    nom: "Sirene de l'INSEE",
    origine: "https://api.insee.fr",
    prefixe: "/api-sirene/",
    entete: "X-INSEE-Api-Key-Integration",
  }),
  Object.freeze({
    variable: "DONNEES_OUVERTES_CLE_METEO_FRANCE",
    nom: "Météo-France",
    origine: "https://public-api.meteofrance.fr",
    prefixe: "/public/",
    entete: "apikey",
    portail: Object.freeze({
      page: "https://portail-api.meteofrance.fr/web/fr/api/",
      documentation:
        /^https:\/\/portail-api\.meteofrance\.fr\/api\/am\/devportal\/v3\/apis\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/swagger\?environmentName=APIS%20publiques$/,
    }),
  }),
]);

/** Les variables des clés, pour la configuration et ses contrôles. */
export const VARIABLES_DES_CLES: readonly string[] = Object.freeze(
  APIS_A_CLE.map((api) => api.variable),
);

/** Vrai si `adresse` est sous l'origine et le chemin de `api`. */
export function sousLaCle(api: ApiACle, adresse: URL): boolean {
  return (
    adresse.origin === api.origine &&
    adresse.username === "" &&
    adresse.password === "" &&
    adresse.pathname.startsWith(api.prefixe)
  );
}

/** La clé de `api` dans cet environnement, ou `null` si sa variable manque ou est vide. */
export function cleDe(
  api: ApiACle,
  environnement: Record<string, string | undefined> = process.env,
): string | null {
  const cle = environnement[api.variable]?.trim();
  return cle ? cle : null;
}

function adresseOuRien(brute: unknown): URL | null {
  if (typeof brute !== "string" || brute.length > 500) return null;
  try {
    return new URL(brute.trim());
  } catch {
    return null;
  }
}

/**
 * L'API à clé dont relève l'adresse de base d'une fiche du catalogue : sous l'origine et le chemin
 * de la clé, ou sur la page du portail. `null` pour toute autre adresse.
 */
export function apiACleDeLaFiche(base: unknown): ApiACle | null {
  const adresse = adresseOuRien(base);
  if (!adresse) return null;
  for (const api of APIS_A_CLE) {
    if (sousLaCle(api, adresse)) return api;
    if (api.portail && adresse.href.startsWith(api.portail.page)) return api;
  }
  return null;
}

/** Vrai si la fiche donne la page du portail de `api` au lieu de l'adresse de l'API. */
export function surLePortail(api: ApiACle, base: unknown): boolean {
  const adresse = adresseOuRien(base);
  return (
    adresse !== null &&
    api.portail !== undefined &&
    adresse.href.startsWith(api.portail.page)
  );
}

/** L'adresse de la description OpenAPI du portail de `api`, si `brute` a sa forme exacte. */
export function documentationDuPortail(
  api: ApiACle,
  brute: unknown,
): URL | null {
  if (!api.portail || typeof brute !== "string") return null;
  return api.portail.documentation.test(brute) ? new URL(brute) : null;
}

/** Ce qui remplace une clé dans la réponse d'une API. */
export const CLE_MASQUEE = "[clé de l'exploitant, masquée]";

/** Les échappements courts du JSON, pour les caractères qui en ont un. */
const ECHAPPEMENTS_COURTS: Readonly<Record<string, string>> = Object.freeze({
  '"': '\\\\"',
  "\\": "\\\\\\\\",
  "/": "\\\\/",
});

/**
 * La clé telle qu'un texte JSON peut l'écrire (#1753) : chaque caractère en clair, en `\uXXXX`
 * (chiffres hexadécimaux en minuscules ou en majuscules), ou par son échappement court (`\/`, `\"`,
 * `\\`). `JSON.parse` décode toutes ces formes en la clé.
 */
function cleSousToutesSesFormes(cle: string): RegExp {
  let motif = "";
  for (const caractere of cle) {
    const formes = [caractere.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&")];
    const code = caractere.codePointAt(0) ?? 0;
    if (code <= 0xffff) {
      const hex = [...code.toString(16).padStart(4, "0")]
        .map((c) => (/[a-f]/.test(c) ? `[${c}${c.toUpperCase()}]` : c))
        .join("");
      formes.push(`\\\\u${hex}`);
    }
    const courte = ECHAPPEMENTS_COURTS[caractere];
    if (courte) formes.push(courte);
    motif += `(?:${formes.join("|")})`;
  }
  return new RegExp(motif, "g");
}

/**
 * `texte` sans la valeur d'aucune des clés jointes : une API qui répéterait sa clé dans sa réponse
 * (un message d'erreur qui cite l'en-tête reçu) ne la fait lire ni au modèle, ni à la conversation.
 * La clé écrite en échappements JSON (`\uXXXX`) est masquée aussi (#1753) : `JSON.parse` la rendrait
 * en clair.
 */
export function sansLesCles(
  texte: string,
  entetes: Readonly<Record<string, string>>,
): string {
  let sortie = texte;
  for (const valeur of Object.values(entetes))
    if (valeur) {
      sortie = sortie.split(valeur).join(CLE_MASQUEE);
      sortie = sortie.replace(cleSousToutesSesFormes(valeur), CLE_MASQUEE);
    }
  return sortie;
}

/**
 * L'en-tête de clé à joindre à un appel vers `adresse`, déjà composée et vérifiée : seulement si elle
 * est sous l'origine et le chemin de `api`, et que sa variable est posée.
 */
export function enteteDeCle(
  api: ApiACle,
  adresse: URL,
  environnement: Record<string, string | undefined> = process.env,
): Readonly<Record<string, string>> | null {
  if (!sousLaCle(api, adresse)) return null;
  const cle = cleDe(api, environnement);
  return cle ? Object.freeze({ [api.entete]: cle }) : null;
}
