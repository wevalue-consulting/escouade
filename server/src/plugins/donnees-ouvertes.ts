// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#874, #876, #877, spec 29 §1 à §5) : l'application « Données ouvertes », les données
 * ouvertes de l'État lues à la source.
 *
 * DIX OUTILS, EN LECTURE. Chercher dans tout le catalogue de data.gouv.fr (`search_datasets`), lire
 * la fiche d'un jeu (`get_dataset`), trouver un producteur (`search_organizations`) ou une API
 * publique (`search_apis`), interroger un tableau sans le télécharger, par l'API tabulaire : le lire
 * (`query_table`), le décrire (`describe_table`), compter ou sommer par groupe (`count_table`) ;
 * lire un fichier hébergé qui n'est pas un tableau (`read_file`, #877) ; appeler une API ouverte de
 * l'État en GET (`call_open_api`) et lire sa documentation (`get_api_doc`, #876). Rien ne s'écrit
 * nulle part.
 *
 * CE QUI SORT, ET VERS OÙ. Voir `./donnees-ouvertes-acces.ts` : trois hôtes écrits dans le code, des
 * GET bornés (15 s, 2 Mo, 10 par seconde). Chaque identifiant que le modèle donne est vérifié avant
 * d'entrer dans une adresse (un jeu : 24 caractères hexadécimaux ou un slug ; un fichier : un UUID ;
 * une colonne : sans `__` ni virgule). Les adresses du catalogue et de l'API tabulaire sont
 * composées ici : aucune adresse lue dans une réponse (un lien de page suivante, par exemple) n'y
 * est appelée. Une seule exception, l'adresse d'un fichier hébergé, que seule sa fiche donne :
 * `read_file` n'en garde que le chemin, sous `/resources/`, sur l'hôte des fichiers de ce
 * déploiement (`adresseDuFichier`), sans sa requête ni son fragment. Un fichier qui n'est qu'un lien
 * vers un autre site n'est jamais appelé.
 *
 * LES API OUVERTES (#876). `call_open_api` et `get_api_doc` appellent en plus l'hôte d'une API lu
 * dans sa fiche du catalogue, relue à chaque appel, d'un producteur « service public » ou
 * « collectivité territoriale », par la seule voie de `./donnees-ouvertes-api.ts` (nom résolu,
 * adresse publique vérifiée, connexion à cette adresse, chemin borné, aucune redirection suivie) :
 * une API ouverte sans clé, ou une API à clé gratuite (#878) dont l'exploitant a posé la clé, Sirene
 * de l'INSEE ou Météo-France. La clé ne part que dans un en-tête, vers l'origine et sous le chemin
 * que `./donnees-ouvertes-cles.ts` écrit pour elle. Aucune autre API n'est appelée.
 *
 * CE QUE LIT LE MODÈLE. Un texte court, pensé pour la citation, pas le JSON de data.gouv.fr. Il se
 * termine par sa référence : « Source : « Titre du jeu », Producteur, licence, mis à jour le … —
 * lien ». Le titre, le producteur, la licence et la date viennent de la fiche, jamais du modèle ; la
 * date est celle du fichier lu, ou du jeu quand aucun fichier n'est lu. Une dernière ligne suit, la
 * partie structurée (`@openbot/shared/sources-lues`) : chaque jeu ou API rendu, que l'écran compare
 * aux liens de la réponse pour poser la mention « Lu à la source ». Les descriptions et les
 * cellules sont écrites par des producteurs, parfois par n'importe quel compte : du contenu
 * extérieur, que `vendorAnswer` (`./tools.ts`) enveloppe comme tel et coupe à 20 000 caractères.
 *
 * LE REGISTRE. Chaque appel y laisse ses identifiants (`identifiers`) : jeux, fichier, nombre de
 * lignes rendues, API appelée. Jamais les mots de recherche, les filtres, ni le chemin ou les
 * paramètres d'un appel d'API, jamais le contenu rendu. Un refus va au registre avec sa phrase : aucune
 * ne les reprend, et une réponse d'API qui refuse la demande (un 404, un 400) est rendue comme une
 * réponse, pas comme un échec, parce que son texte peut les citer.
 */
import {
  ligneDesSourcesLues,
  type SourceLue,
} from "@openbot/shared/sources-lues";
import { hasPdfSignature } from "../channels/attachment-mime";
import { cutAtCodeUnits } from "../channels/text";
import { compoundFileRefusal } from "../documents/fichier-composite";
import {
  claimsToBeOffice,
  extractOfficeText,
  officeCutNote,
  officeFileRefusal,
} from "../documents/office-text";
import {
  cleanText,
  extractPdfText,
  pdfCutNote,
  pdfFileRefusal,
} from "../documents/pdf-text";
import {
  hasCompoundFileSignature,
  hasZipSignature,
  openZip,
  ZipRefusal,
} from "../documents/zip-archive";
import { avecArret } from "./arret-des-appels";
import {
  CALCULS_PAR_SECONDE,
  type HotesDonneesOuvertes,
  hotesDonneesOuvertes,
  type Lecture,
  lireJson,
  lireOctets,
  MAX_OCTETS,
} from "./donnees-ouvertes-acces";
import {
  ADRESSE_MAX,
  adresseDansLApi,
  adresseLueDansLaFiche,
  CHEMIN_MAX,
  type CleJointe,
  cheminLu,
  type Limite,
  limiteLue,
  lireAupresDeLApi,
  PARAMETRES_MAX,
  requeteLue,
  VALEUR_DE_PARAMETRE_MAX,
} from "./donnees-ouvertes-api";
import {
  type ApiACle,
  apiACleDeLaFiche,
  cleDe,
  documentationDuPortail,
  enteteDeCle,
  sansLesCles,
  sousLaCle,
  surLePortail,
} from "./donnees-ouvertes-cles";
import { MAX_RESULT_CHARS, type McpCallResult, type McpTool } from "./mcp";
import { decodeTextFile } from "./text-lines";
import { siStatutPassager } from "./transient";

/** Le nom qui figure dans les phrases d'un appel arrêté. */
const FOURNISSEUR = "data.gouv.fr";

export const OUTILS_DONNEES_OUVERTES = Object.freeze({
  chercherJeux: "search_datasets",
  lireJeu: "get_dataset",
  chercherProducteurs: "search_organizations",
  chercherApi: "search_apis",
  lireTableau: "query_table",
  decrireTableau: "describe_table",
  compterTableau: "count_table",
  lireFichier: "read_file",
  appelerApi: "call_open_api",
  documenterApi: "get_api_doc",
} as const);

/** Jeux, producteurs ou API par page de recherche. */
export const PAR_PAGE = 10;
/** Lignes d'un tableau par page : la borne de l'API tabulaire. */
export const LIGNES_PAR_PAGE = 50;
/** Fichiers d'un jeu listés par page de sa fiche. */
export const FICHIERS_PAR_PAGE = 50;
/** La page la plus loin d'une recherche. */
export const PAGE_MAX = 50;
/** La description d'une fiche, au plus. */
export const DESCRIPTION_MAX = 2_000;
/** Les lignes qu'Escouade lit elle-même pour un calcul que data.gouv.fr ne fait pas. */
export const CALCUL_LIGNES_MAX = 5_000;
/** La durée d'un calcul, sous la borne de 60 s d'un appel d'outil. */
export const CALCUL_DUREE_MS = 50_000;
/** Une requête, pas un document. */
export const REQUETE_MAX = 400;

const OPERATEURS = Object.freeze([
  "exact",
  "differs",
  "contains",
  "in",
  "less",
  "greater",
  "strictly_less",
  "strictly_greater",
  "isnull",
  "isnotnull",
] as const);
type Operateur = (typeof OPERATEURS)[number];
const SANS_VALEUR: ReadonlySet<Operateur> = new Set(["isnull", "isnotnull"]);

const CALCULS = Object.freeze(["count", "sum", "avg", "min", "max"] as const);
type Calcul = (typeof CALCULS)[number];

const PRODUCTEURS = Object.freeze({
  "public-service": "public-service",
  "local-authority": "local-authority",
  all: null,
} as const);

const TRIS = Object.freeze({
  relevance: null,
  last_update: "-last_update",
  reuses: "-reuses",
} as const);

const FILTRES_MAX = 10;
const COLONNES_MAX = 30;
const VALEURS_IN_MAX = 50;
const VALEUR_MAX = 200;
const CELLULE_MAX = 200;

const filtreSchema = {
  type: "object",
  properties: {
    column: { type: "string", description: "The exact column name." },
    op: {
      type: "string",
      enum: [...OPERATEURS],
      // Escouade (#1742) : l'API tabulaire traduit `less` et `greater` par `lte` et `gte`
      // (`api_tabular/core/query.py`), ce que ni sa documentation ni son swagger ne disent.
      description:
        "`less` and `greater` include the value itself (≤, ≥): for more than or less than, use `strictly_greater` or `strictly_less` (>, <). `in` takes a list of values without commas.",
    },
    value: {
      description:
        "The value to compare with. A list of values for `in`. Leave it out for `isnull` and `isnotnull`.",
    },
  },
  required: ["column", "op"],
  additionalProperties: false,
};

const RESOURCE = {
  type: "string",
  description:
    "The file's identifier (`rid`, a UUID), as get_dataset lists it with the files of a dataset.",
};

const API = {
  type: "string",
  description:
    "The API's identifier in the data.gouv.fr API catalogue (24 hexadecimal characters), as search_apis gives it.",
} as const;

const TOOLS: readonly McpTool[] = Object.freeze([
  {
    name: OUTILS_DONNEES_OUVERTES.chercherJeux,
    description:
      "Search the whole catalogue of data.gouv.fr, the French State's open data platform. Returns up to 10 datasets per page, each with its identifier, title, producer, licence, last update of its record, the period its data covers, number of files and link, and the total found. The last update is the record's, not the data's: a dataset updated yesterday can hold figures from years ago, so choose by the period covered. By default only producers badged as public services; producers=local-authority for local authorities, all for the whole catalogue. Search categories and topics, never a person.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: `What to search for, as a short query in French (at most ${REQUETE_MAX} characters).`,
        },
        producers: {
          type: "string",
          enum: Object.keys(PRODUCTEURS),
          description:
            "Which producers to search: public-service (default), local-authority, or all.",
        },
        organization: {
          type: "string",
          description:
            "Only datasets of this producer: its identifier, from search_organizations.",
        },
        tag: { type: "string", description: "Only datasets with this tag." },
        format: {
          type: "string",
          description: "Only datasets with a file in this format, such as csv.",
        },
        geozone: {
          type: "string",
          description:
            "Only datasets covering this zone, as data.gouv.fr names it, such as fr:departement:69.",
        },
        sort: {
          type: "string",
          enum: Object.keys(TRIS),
          description: "relevance (default), last_update or reuses.",
        },
        page: { type: "integer", minimum: 1, maximum: PAGE_MAX },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: OUTILS_DONNEES_OUVERTES.lireJeu,
    description:
      "Read a dataset's record on data.gouv.fr: description, producer, licence, update frequency, coverage, last update, and its files with their identifier (rid), format, size, last change, and whether each can be queried as a table with query_table.",
    inputSchema: {
      type: "object",
      properties: {
        dataset: {
          type: "string",
          description:
            "The dataset's identifier or slug, from search_datasets.",
        },
        files_page: {
          type: "integer",
          minimum: 1,
          description: `Which page of its files, ${FICHIERS_PAR_PAGE} per page (default 1).`,
        },
      },
      required: ["dataset"],
      additionalProperties: false,
    },
  },
  {
    name: OUTILS_DONNEES_OUVERTES.chercherProducteurs,
    description:
      "Find a producer on data.gouv.fr (a ministry, an agency, a local authority) and its identifier, to search its datasets with search_datasets.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "The producer's name." },
        page: { type: "integer", minimum: 1, maximum: PAGE_MAX },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: OUTILS_DONNEES_OUVERTES.chercherApi,
    description:
      "Search the catalogue of public APIs on data.gouv.fr. Returns each API with its access (open, free key, or authorisation), producer, base address and documentation, and says which ones call_open_api can call: from a public-service or local-authority producer, open without a key, or with a free key that the operator has set (INSEE's Sirene, Météo-France).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "What the API is about." },
        page: { type: "integer", minimum: 1, maximum: PAGE_MAX },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: OUTILS_DONNEES_OUVERTES.lireTableau,
    description:
      "Query a table published on data.gouv.fr without downloading it: filter, sort, choose columns. Returns up to 50 rows as a text table, the number of rows matching the filters, the column names and the reference to cite. Call describe_table first to know the exact column names.",
    inputSchema: {
      type: "object",
      properties: {
        resource: RESOURCE,
        filters: {
          type: "array",
          maxItems: FILTRES_MAX,
          items: filtreSchema,
        },
        columns: {
          type: "array",
          maxItems: COLONNES_MAX,
          items: { type: "string" },
          description: "Only these columns, by exact name.",
        },
        sort: {
          type: "object",
          properties: {
            column: { type: "string" },
            direction: { type: "string", enum: ["asc", "desc"] },
          },
          required: ["column"],
          additionalProperties: false,
        },
        page: { type: "integer", minimum: 1 },
      },
      required: ["resource"],
      additionalProperties: false,
    },
  },
  {
    name: OUTILS_DONNEES_OUVERTES.decrireTableau,
    description:
      "Describe a table published on data.gouv.fr: its columns in order, the type detected for each, a few frequent values, and its number of rows. Use it before filtering with query_table or count_table.",
    inputSchema: {
      type: "object",
      properties: { resource: RESOURCE },
      required: ["resource"],
      additionalProperties: false,
    },
  },
  {
    name: OUTILS_DONNEES_OUVERTES.compterTableau,
    description: `Count rows, or sum, average, minimum or maximum a column, in a table published on data.gouv.fr, optionally per group of another column and after filters. data.gouv.fr computes it when it can; otherwise this application reads up to ${CALCUL_LIGNES_MAX} rows itself and says when the result is partial.`,
    inputSchema: {
      type: "object",
      properties: {
        resource: RESOURCE,
        operation: {
          type: "string",
          enum: [...CALCULS],
          description: "count (default), sum, avg, min or max.",
        },
        column: {
          type: "string",
          description:
            "The column to sum, average, or take the minimum or maximum of. Not needed to count.",
        },
        group_by: {
          type: "string",
          description: "One result per value of this column.",
        },
        filters: {
          type: "array",
          maxItems: FILTRES_MAX,
          items: filtreSchema,
        },
      },
      required: ["resource"],
      additionalProperties: false,
    },
  },
  {
    name: OUTILS_DONNEES_OUVERTES.lireFichier,
    description:
      "Read a file hosted by data.gouv.fr that query_table cannot query: a PDF (text, page by page), a Word, Excel, PowerPoint or OpenDocument file, a text file (JSON, CSV, XML…), or a ZIP archive (its file names only, never unpacked). Files of 2 MB at most; a link to another site is not followed. Returns the text and the reference to cite.",
    inputSchema: {
      type: "object",
      properties: { resource: RESOURCE },
      required: ["resource"],
      additionalProperties: false,
    },
  },
  {
    name: OUTILS_DONNEES_OUVERTES.appelerApi,
    description:
      "Call an open API of the French State or of a local authority found with search_apis: GET only, and only an API whose producer data.gouv.fr badges as public service or local authority, open without a key or with a free key that the operator has set (INSEE's Sirene, Météo-France). The API's address is read from the catalogue at each call; give the path under it and the query parameters (read get_api_doc first). Escouade adds the operator's key itself: never put a key in the path or the query. Returns the API's answer as it is, cut at 20,000 characters, and the reference to cite.",
    inputSchema: {
      type: "object",
      properties: {
        api: API,
        path: {
          type: "string",
          maxLength: CHEMIN_MAX,
          description:
            "The path under the API's address, starting with /, for example /search. No query string here.",
        },
        query: {
          type: "object",
          additionalProperties: { type: "string" },
          description: `Query parameters by name, ${PARAMETRES_MAX} at most.`,
        },
      },
      required: ["api"],
      additionalProperties: false,
    },
  },
  {
    name: OUTILS_DONNEES_OUVERTES.documenterApi,
    description:
      "Read the OpenAPI documentation of an API found with search_apis, summarised: its GET paths and their parameters, to call it right with call_open_api. Same APIs as call_open_api.",
    inputSchema: {
      type: "object",
      properties: {
        api: API,
        path_prefix: {
          type: "string",
          maxLength: CHEMIN_MAX,
          description:
            "Only the paths that start with this prefix, for a large API.",
        },
      },
      required: ["api"],
      additionalProperties: false,
    },
  },
]);

/** La liste est ce fichier : aucun identifiant n'est nécessaire pour la connaître. */
export const listNeedsCredential = false;

/** Ramenée à jour à chaque démarrage, comme celle de SearXNG. */
export const listIsThisCode = true;

export async function listTools(): Promise<McpTool[]> {
  return TOOLS.map((tool) => ({
    ...tool,
    inputSchema: structuredClone(tool.inputSchema),
  }));
}

// --- Petits outils de texte ----------------------------------------------------------------------

function echec(
  message: string,
  identifiers?: McpCallResult["identifiers"],
): McpCallResult {
  return {
    text: message,
    isError: true,
    truncated: false,
    ...(identifiers ? { identifiers } : {}),
  };
}

/**
 * Un échec de lecture, avec sa phrase. Un 429 n'est jamais rejoué par les relances du magasin
 * (`definitive`, `../transient`) : data.gouv.fr a dit d'attendre, et le modèle le lit (§1, « sans
 * réessai automatique »). Escouade (#1974) : une panne (5xx) ou une connexion qui n'aboutit pas est
 * marquée passagère, et relancée comme toute lecture.
 */
function echecDeLecture(
  lu: Extract<Lecture, { ok: false }>,
  identifiers?: McpCallResult["identifiers"],
): McpCallResult {
  return {
    ...echec(lu.raison, identifiers),
    ...(lu.statut === 429 ? { definitive: true as const } : {}),
    ...(lu.transient ? { transient: true as const } : {}),
    ...siStatutPassager(lu.statut),
  };
}

/**
 * Escouade (#1560) : la phrase d'une réponse de data.gouv.fr qui n'a pas la forme attendue (un champ
 * manque, ou n'a pas son type). L'API tabulaire est en bêta et change (spec 29, « Risques et
 * mesures ») : lue comme une liste vide, une telle réponse deviendrait « aucun jeu trouvé » ou un
 * chiffre « ? » cité avec sa source. `quoi` est écrit ici, jamais repris de la réponse.
 */
function phraseDeForme(quoi: string): string {
  return `La réponse de data.gouv.fr n'a pas la forme attendue (${quoi}) : rien n'en est tiré. Ce n'est pas une absence de résultat : ne pas en conclure qu'aucune donnée n'existe et ne citer aucun chiffre ; le dire tel quel.`;
}

/** Un échec de forme : sans ligne « Source : » ni partie structurée, donc sans « Lu à la source ». */
function formeInattendue(
  quoi: string,
  identifiers?: McpCallResult["identifiers"],
): McpCallResult {
  return echec(phraseDeForme(quoi), identifiers);
}

/** Une liste attendue dans une réponse : `null` quand le champ n'en est pas une (#1560). */
function listeAttendue(valeur: unknown): unknown[] | null {
  return Array.isArray(valeur) ? valeur : null;
}

/** Une ligne lisible : sans caractères de contrôle ni invisibles, espaces resserrés, bornée. */
export function ligne(valeur: unknown, max: number): string | undefined {
  if (typeof valeur !== "string") return undefined;
  const visible = cleanText(valeur.replace(/\p{Cc}+/gu, " "));
  const serre = visible.replace(/\s+/g, " ").trim();
  if (!serre) return undefined;
  return serre.length > max ? `${cutAtCodeUnits(serre, max)}…` : serre;
}

/** Des mots de recherche : ce qui part dans l'adresse, sans rien d'invisible. */
function motsDeRecherche(valeur: unknown): string | null | "trop long" {
  if (typeof valeur !== "string") return null;
  const mots = valeur
    .replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]+/gu, "")
    .replace(/[\p{Cc}\p{Z}]+/gu, " ")
    .trim();
  if (!mots) return null;
  return mots.length > REQUETE_MAX ? "trop long" : mots;
}

const ID_JEU = /^[0-9a-f]{24}$/;
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,198}[a-z0-9])?$/;
const RID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FORMAT = /^[a-z0-9][a-z0-9.+-]{0,19}$/;
const TAG = /^[\p{L}\p{N}][\p{L}\p{N} _.'-]{0,99}$/u;
const ZONE = /^[A-Za-z0-9][A-Za-z0-9:@_.-]{1,99}$/;

/** Le numéro de page demandé, entre 1 et `max`, ou 1. */
function page(valeur: unknown, max: number): number | null {
  if (valeur === undefined) return 1;
  if (typeof valeur !== "number" || !Number.isInteger(valeur)) return null;
  return valeur >= 1 && valeur <= max ? valeur : null;
}

const MOIS = new Intl.DateTimeFormat("fr-FR", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "Europe/Paris",
});

/** « 3 décembre 2026 », ou undefined si la date ne se lit pas. */
export function dateEnFrancais(valeur: unknown): string | undefined {
  if (typeof valeur !== "string") return undefined;
  const instant = Date.parse(valeur);
  return Number.isNaN(instant) ? undefined : MOIS.format(new Date(instant));
}

const JOUR = new Intl.DateTimeFormat("fr-FR", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

/**
 * Un jour écrit `AAAA-MM-JJ`, en français, ou undefined. Escouade (#1727) : `Date.parse` lit trop de
 * formes (« 2018 », « 2018-02-30 » devenu le 2 mars, une heure qui change le jour) ; la couverture
 * d'un jeu, chez data.gouv.fr, est une date seule, et un jour qui ne se relit pas tel quel est écarté.
 */
export function jourEnFrancais(valeur: unknown): string | undefined {
  if (typeof valeur !== "string") return undefined;
  const lu = /^(\d{4})-(\d{2})-(\d{2})$/.exec(valeur);
  if (!lu) return undefined;
  const an = Number(lu[1]);
  const mois = Number(lu[2]) - 1;
  const jour = Number(lu[3]);
  const date = new Date(Date.UTC(an, mois, jour));
  if (
    date.getUTCFullYear() !== an ||
    date.getUTCMonth() !== mois ||
    date.getUTCDate() !== jour
  )
    return undefined;
  return JOUR.format(date);
}

/**
 * La période que couvrent les données d'un jeu (`temporal_coverage` de sa fiche), en français :
 * « 1 janvier 2024 – 31 janvier 2024 », une seule date quand le début et la fin tombent le même jour,
 * « depuis le … » ou « jusqu'au … » quand l'un manque, undefined quand la fiche ne la donne pas.
 * Escouade (#1720) : la date de mise à jour d'un jeu est celle de sa fiche, pas celle de ses
 * données ; sans la période, un jeu de 2018 touché la veille passe pour le plus récent.
 */
export function periodeCouverte(valeur: unknown): string | undefined {
  const couverture = objet(valeur);
  const debut = jourEnFrancais(couverture.start);
  const fin = jourEnFrancais(couverture.end);
  if (debut && fin) return debut === fin ? debut : `${debut} – ${fin}`;
  if (debut) return `depuis le ${debut}`;
  if (fin) return `jusqu'au ${fin}`;
  return undefined;
}

const LICENCES: Readonly<Record<string, string>> = Object.freeze({
  lov2: "Licence Ouverte 2.0",
  "fr-lo": "Licence Ouverte 1.0",
  "odc-odbl": "ODbL",
  "odc-by": "ODC-BY",
  "odc-pddl": "ODC-PDDL",
  "cc-by": "CC BY",
  "cc-by-sa": "CC BY-SA",
  "cc-zero": "CC0",
  "other-at": "autre licence (attribution)",
  "other-open": "autre licence ouverte",
  "other-pd": "domaine public",
  notspecified: "licence non précisée",
});

/** Le nom d'une licence de data.gouv.fr. */
export function licence(valeur: unknown): string {
  if (typeof valeur !== "string" || !valeur) return "licence non précisée";
  return Object.hasOwn(LICENCES, valeur)
    ? (LICENCES[valeur] as string)
    : (ligne(valeur, 60) ?? "licence non précisée");
}

const FREQUENCES: Readonly<Record<string, string>> = Object.freeze({
  continuous: "en continu",
  hourly: "toutes les heures",
  fourTimesADay: "quatre fois par jour",
  threeTimesADay: "trois fois par jour",
  semidaily: "deux fois par jour",
  daily: "quotidienne",
  fourTimesAWeek: "quatre fois par semaine",
  threeTimesAWeek: "trois fois par semaine",
  semiweekly: "deux fois par semaine",
  weekly: "hebdomadaire",
  biweekly: "toutes les deux semaines",
  threeTimesAMonth: "trois fois par mois",
  semimonthly: "deux fois par mois",
  monthly: "mensuelle",
  bimonthly: "tous les deux mois",
  quarterly: "trimestrielle",
  threeTimesAYear: "trois fois par an",
  semiannual: "semestrielle",
  annual: "annuelle",
  biennial: "tous les deux ans",
  triennial: "tous les trois ans",
  quinquennial: "tous les cinq ans",
  irregular: "irrégulière",
  punctual: "ponctuelle",
  unknown: "inconnue",
});

/** La fréquence de mise à jour d'un jeu, en français. */
function frequence(valeur: unknown): string | undefined {
  if (typeof valeur !== "string" || !valeur) return undefined;
  return Object.hasOwn(FREQUENCES, valeur)
    ? FREQUENCES[valeur]
    : ligne(valeur, 40);
}

/**
 * Escouade (#1721) : les formats que data.gouv.fr écrit en type MIME, et le nom usuel qui les dit.
 * Coupés à 20 caractères, « vnd.openxmlformats-o… » valait pour un classeur, un document et une
 * présentation, « vnd.oasis.opendocume… » pour ods et odt.
 */
const FORMATS_MIME: Readonly<Record<string, string>> = Object.freeze({
  "vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "vnd.ms-excel": "xls",
  msword: "doc",
  "vnd.ms-powerpoint": "ppt",
  "vnd.oasis.opendocument.spreadsheet": "ods",
  "vnd.oasis.opendocument.text": "odt",
  "vnd.oasis.opendocument.presentation": "odp",
});

/** Un format au plus, en caractères : au-delà, coupé et marqué « … ». */
export const FORMAT_MAX = 100;

/**
 * Le format d'un fichier, tel que le modèle le lit : le nom usuel d'un type MIME connu (xlsx,
 * docx, ods…), sinon le format de la fiche en entier, nettoyé comme toute ligne (`ligne`) et borné
 * à {@link FORMAT_MAX} caractères, assez pour qu'aucun format réel ne soit coupé.
 */
export function nomDuFormat(valeur: unknown): string | undefined {
  const lu = ligne(valeur, FORMAT_MAX);
  if (!lu) return undefined;
  const cle = lu.toLowerCase();
  return Object.hasOwn(FORMATS_MIME, cle) ? FORMATS_MIME[cle] : lu;
}

const OCTETS = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });
const ENTIER = new Intl.NumberFormat("fr-FR");

function taille(valeur: unknown): string | undefined {
  if (typeof valeur !== "number" || !Number.isFinite(valeur) || valeur < 0)
    return undefined;
  if (valeur < 1_000) return `${valeur} o`;
  if (valeur < 1_000_000) return `${OCTETS.format(valeur / 1_000)} ko`;
  if (valeur < 1_000_000_000) return `${OCTETS.format(valeur / 1_000_000)} Mo`;
  return `${OCTETS.format(valeur / 1_000_000_000)} Go`;
}

function nombre(valeur: unknown): string {
  return typeof valeur === "number" && Number.isFinite(valeur)
    ? ENTIER.format(valeur)
    : "?";
}

function objet(valeur: unknown): Record<string, unknown> {
  return valeur && typeof valeur === "object" && !Array.isArray(valeur)
    ? (valeur as Record<string, unknown>)
    : {};
}

function liste(valeur: unknown): unknown[] {
  return Array.isArray(valeur) ? valeur : [];
}

/** Un identifiant rendu par data.gouv.fr, gardé seulement s'il a la forme attendue. */
function idSur(valeur: unknown, forme: RegExp): string | undefined {
  return typeof valeur === "string" && forme.test(valeur) ? valeur : undefined;
}

// --- La référence --------------------------------------------------------------------------------

/** Ce que la référence d'un jeu tire de sa fiche. */
export type FicheJeu = {
  id: string;
  titre: string;
  producteur: string;
  licence: string;
  /** La dernière mise à jour du jeu, en français. */
  miseAJour?: string;
  lien: string;
};

/** Le lien d'un jeu, composé ici sur l'hôte du site, jamais lu dans la réponse. */
function lienDuJeu(
  hotes: HotesDonneesOuvertes,
  slug: unknown,
  id: string,
): string {
  const nom = idSur(slug, SLUG) ?? id;
  return `${hotes.site}/datasets/${nom}`;
}

function producteurDe(fiche: Record<string, unknown>): string {
  return (
    ligne(objet(fiche.organization).name, 200) ??
    ligne(
      [objet(fiche.owner).first_name, objet(fiche.owner).last_name]
        .filter((part) => typeof part === "string")
        .join(" "),
      200,
    ) ??
    "producteur non précisé"
  );
}

export function ficheDuJeu(
  corps: unknown,
  hotes: HotesDonneesOuvertes,
): FicheJeu | null {
  const fiche = objet(corps);
  const id = idSur(fiche.id, ID_JEU);
  if (!id) return null;
  const miseAJour = dateEnFrancais(fiche.last_update);
  return {
    id,
    titre: ligne(fiche.title, 300) ?? "jeu sans titre",
    producteur: producteurDe(fiche),
    licence: licence(fiche.license),
    ...(miseAJour ? { miseAJour } : {}),
    lien: lienDuJeu(hotes, fiche.slug, id),
  };
}

/**
 * La référence à recopier : « Source : « Titre », Producteur, licence, mis à jour le … — lien ».
 * `fichier` nomme le fichier lu, dont la date remplace alors celle du jeu.
 */
export function reference(
  jeu: FicheJeu,
  fichier?: { titre?: string; miseAJour?: string },
): string {
  const quoi = fichier?.titre
    ? `« ${jeu.titre} » (fichier « ${fichier.titre} »)`
    : `« ${jeu.titre} »`;
  const date = fichier ? fichier.miseAJour : jeu.miseAJour;
  const quand = date
    ? `, mis à jour le ${date}`
    : ", date de mise à jour non précisée";
  return `Source : ${quoi}, ${jeu.producteur}, ${jeu.licence}${quand} — ${jeu.lien}`;
}

/** Ce que la partie structurée dit d'un jeu : les mêmes champs que sa référence (§4). */
export function sourceDuJeu(
  jeu: FicheJeu,
  fichier?: { titre?: string; miseAJour?: string },
): SourceLue {
  const date = fichier ? fichier.miseAJour : jeu.miseAJour;
  return {
    lien: jeu.lien,
    titre: jeu.titre,
    producteur: jeu.producteur,
    licence: jeu.licence,
    ...(date ? { date } : {}),
    ...(fichier?.titre ? { fichier: fichier.titre } : {}),
  };
}

/** Ce qu'il faut savoir d'un fichier pour l'interroger et le citer. */
type Fichier = {
  rid: string;
  titre?: string;
  format?: string;
  miseAJour?: string;
  tableau: boolean;
  jeu: FicheJeu;
  /** Escouade (#877) : `file` pour un fichier que data.gouv.fr héberge, `remote` pour un lien. */
  hebergement?: string;
  /** L'adresse du fichier, telle que sa fiche la donne : jamais appelée sans vérification. */
  adresse?: string;
  /** Le type annoncé par la fiche. */
  mime?: string;
  /** La taille annoncée par la fiche, en octets. */
  taille?: number;
};

const FICHES_EN_MEMOIRE_MS = 10 * 60_000;
const FICHES_MAX = 500;
const fiches = new Map<string, { quand: number; valeur: Fichier | FicheJeu }>();

/** Pour les tests : oublie les fiches gardées. */
export function oublierLesFiches(): void {
  fiches.clear();
}

function enMemoire<T extends Fichier | FicheJeu>(cle: string): T | undefined {
  const garde = fiches.get(cle);
  if (!garde) return undefined;
  if (Date.now() - garde.quand > FICHES_EN_MEMOIRE_MS) {
    fiches.delete(cle);
    return undefined;
  }
  return garde.valeur as T;
}

function garder(cle: string, valeur: Fichier | FicheJeu): void {
  if (fiches.size >= FICHES_MAX) {
    const premiere = fiches.keys().next().value;
    if (premiere !== undefined) fiches.delete(premiere);
  }
  fiches.set(cle, { quand: Date.now(), valeur });
}

/** Si data.gouv.fr a préparé ce fichier pour l'API tabulaire. */
function estUnTableau(fichier: Record<string, unknown>): boolean {
  return (
    typeof objet(fichier.extras)["analysis:parsing:parsing_table"] === "string"
  );
}

/** La fiche d'un jeu, par son identifiant : de la mémoire, ou de data.gouv.fr. */
async function ficheParId(
  hotes: HotesDonneesOuvertes,
  id: string,
  arret: AbortSignal | undefined,
): Promise<FicheJeu | Lecture> {
  const cle = `${hotes.site}|jeu|${id}`;
  const gardee = enMemoire<FicheJeu>(cle);
  if (gardee) return gardee;
  const lu = await lireJson(new URL(`/api/2/datasets/${id}/`, hotes.site), {
    arret,
  });
  if (!lu.ok) return lu;
  const fiche = ficheDuJeu(lu.corps, hotes);
  if (!fiche) return { ok: false, raison: "La fiche du jeu ne se lit pas." };
  garder(cle, fiche);
  return fiche;
}

function estUneLecture(valeur: unknown): valeur is Lecture {
  return typeof valeur === "object" && valeur !== null && "ok" in valeur;
}

/** Un fichier et la fiche de son jeu, pour l'interroger et le citer. */
async function fichier(
  hotes: HotesDonneesOuvertes,
  rid: string,
  arret: AbortSignal | undefined,
): Promise<Fichier | Lecture> {
  const cle = `${hotes.site}|fichier|${rid}`;
  const gardee = enMemoire<Fichier>(cle);
  if (gardee) return gardee;
  const lu = await lireJson(
    new URL(`/api/2/datasets/resources/${rid}/`, hotes.site),
    { arret },
  );
  if (!lu.ok)
    return lu.statut === 404
      ? {
          ok: false,
          raison: `Aucun fichier ${rid} sur data.gouv.fr. Prendre l'identifiant (rid) que get_dataset liste avec les fichiers d'un jeu.`,
        }
      : lu;
  const corps = objet(lu.corps);
  const ressource = objet(corps.resource);
  if (typeof ressource.id !== "string")
    return { ok: false, raison: phraseDeForme("pas de fiche « resource »") };
  const idDuJeu = idSur(corps.dataset_id, ID_JEU);
  if (!idDuJeu)
    return { ok: false, raison: "Le jeu de ce fichier ne se lit pas." };
  const jeu = await ficheParId(hotes, idDuJeu, arret);
  if (estUneLecture(jeu)) return jeu;
  const titre = ligne(ressource.title, 200);
  const format = nomDuFormat(ressource.format);
  const miseAJour = dateEnFrancais(ressource.last_modified);
  const hebergement = ligne(ressource.filetype, 20);
  const adresse =
    typeof ressource.url === "string" && ressource.url.length <= 2_000
      ? ressource.url
      : undefined;
  const mime = ligne(ressource.mime, 100);
  const tailleAnnoncee =
    typeof ressource.filesize === "number" &&
    Number.isFinite(ressource.filesize) &&
    ressource.filesize >= 0
      ? ressource.filesize
      : undefined;
  const lu2: Fichier = {
    rid,
    ...(titre ? { titre } : {}),
    ...(format ? { format } : {}),
    ...(miseAJour ? { miseAJour } : {}),
    tableau: estUnTableau(ressource),
    jeu,
    ...(hebergement ? { hebergement } : {}),
    ...(adresse ? { adresse } : {}),
    ...(mime ? { mime } : {}),
    ...(tailleAnnoncee !== undefined ? { taille: tailleAnnoncee } : {}),
  };
  garder(cle, lu2);
  return lu2;
}

/** Le refus d'un fichier que l'API tabulaire ne couvre pas, avec son lien. */
function pasUnTableau(f: Fichier): McpCallResult {
  return echec(
    `Le fichier « ${f.titre ?? f.rid} »${f.format ? ` (${f.format})` : ""} ne s'interroge pas comme un tableau : data.gouv.fr ne le couvre pas par son API tabulaire (trop grand, ou pas un tableau : PDF, JSON, ZIP…). read_file le lit s'il est hébergé par data.gouv.fr et fait 2 Mo au plus ; sinon, il se consulte sur la page du jeu, ${f.jeu.lien}.`,
    { dataset: f.jeu.id, resource: f.rid },
  );
}

/**
 * Coupe un texte rendu sous le plafond de ce que lit le modèle, en gardant sa référence, puis sa
 * partie structurée, toujours en dernière ligne : l'écran ne la lit que là
 * (`sourcesLuesDuResultat`).
 */
function rendu(
  corps: string[],
  source: string,
  identifiers: McpCallResult["identifiers"],
  sources: readonly SourceLue[] = [],
  coupe = false,
): McpCallResult {
  const structuree = ligneDesSourcesLues(sources);
  const fin = `\n\n${source}${structuree ? `\n${structuree}` : ""}`;
  let texte = corps.join("\n");
  let tronque = coupe;
  const place = MAX_RESULT_CHARS - fin.length - 40;
  if (texte.length > place) {
    texte = `${cutAtCodeUnits(texte, place)}\n[…coupé]`;
    tronque = true;
  }
  return {
    text: `${texte}${fin}`,
    isError: false,
    truncated: tronque,
    ...(identifiers ? { identifiers } : {}),
  };
}

// --- Le catalogue (partie 1, §2) ----------------------------------------------------------------

async function chercherJeux(
  hotes: HotesDonneesOuvertes,
  args: Record<string, unknown>,
  arret: AbortSignal | undefined,
): Promise<McpCallResult> {
  const mots = motsDeRecherche(args.query);
  if (mots === null) return echec("Une recherche a besoin de mots à chercher.");
  if (mots === "trop long")
    return echec(
      `La recherche dépasse ${REQUETE_MAX} caractères : rien n'est parti. Chercher par quelques mots, pas par un passage de texte.`,
    );
  const producteurs = args.producers ?? "public-service";
  if (typeof producteurs !== "string" || !(producteurs in PRODUCTEURS))
    return echec(
      "producers vaut public-service, local-authority ou all : rien n'est parti.",
    );
  const tri = args.sort ?? "relevance";
  if (typeof tri !== "string" || !(tri in TRIS))
    return echec(
      "sort vaut relevance, last_update ou reuses : rien n'est parti.",
    );
  const numero = page(args.page, PAGE_MAX);
  if (numero === null)
    return echec(`page va de 1 à ${PAGE_MAX} : rien n'est parti.`);

  const adresse = new URL("/api/2/datasets/search/", hotes.site);
  adresse.searchParams.set("q", mots);
  const badge = PRODUCTEURS[producteurs as keyof typeof PRODUCTEURS];
  if (badge) adresse.searchParams.set("organization_badge", badge);
  const ordre = TRIS[tri as keyof typeof TRIS];
  if (ordre) adresse.searchParams.set("sort", ordre);
  for (const [nom, forme, champ] of [
    ["organization", ID_JEU, "organization"],
    ["format", FORMAT, "format"],
    ["tag", TAG, "tag"],
    ["geozone", ZONE, "geozone"],
  ] as const) {
    const valeur = args[nom];
    if (valeur === undefined) continue;
    const texte =
      typeof valeur === "string"
        ? nom === "format"
          ? valeur.trim().toLowerCase()
          : valeur.trim()
        : "";
    if (!forme.test(texte))
      return echec(
        nom === "organization"
          ? "organization est l'identifiant d'un producteur (24 caractères), que search_organizations donne : rien n'est parti."
          : `${nom} ne se lit pas : rien n'est parti.`,
      );
    adresse.searchParams.set(champ, texte);
  }
  adresse.searchParams.set("page", String(numero));
  adresse.searchParams.set("page_size", String(PAR_PAGE));

  const lu = await lireJson(adresse, { arret });
  if (!lu.ok) return echecDeLecture(lu);
  const corps = objet(lu.corps);
  const total = corps.total;
  const trouves = listeAttendue(corps.data);
  if (trouves === null)
    return formeInattendue("pas de liste « data » des jeux");
  const jeux: string[] = [];
  const sources: SourceLue[] = [];
  const lignes: string[] = [];
  for (const brut of trouves.slice(0, PAR_PAGE)) {
    const fiche = ficheDuJeu(brut, hotes);
    if (!fiche) continue;
    jeux.push(fiche.id);
    sources.push(sourceDuJeu(fiche));
    const nbFichiers = objet(objet(brut).resources).total;
    const periode = periodeCouverte(objet(brut).temporal_coverage);
    lignes.push(
      `${jeux.length}. « ${fiche.titre} » — ${fiche.producteur} ; ${fiche.licence} ; ${fiche.miseAJour ? `fiche mise à jour le ${fiche.miseAJour}` : "date non précisée"} ; ${periode ? `données : ${periode}` : "période des données non précisée"} ; ${typeof nbFichiers === "number" ? `${nbFichiers} fichier${nbFichiers > 1 ? "s" : ""}` : "fichiers non comptés"} ; identifiant ${fiche.id} ; ${fiche.lien}`,
    );
  }
  if (lignes.length === 0 && trouves.length > 0)
    return formeInattendue("aucun jeu de la liste n'a d'identifiant lisible");
  const quels =
    producteurs === "all"
      ? "dans tout le catalogue"
      : producteurs === "local-authority"
        ? "parmi les collectivités territoriales"
        : "parmi les producteurs « service public »";
  const tete =
    lignes.length === 0
      ? `Aucun jeu trouvé ${quels}${numero > 1 ? ` à la page ${numero}` : ""}. Essayer d'autres mots, ou producers=all.`
      : `${nombre(total)} jeu${total === 1 ? "" : "x"} trouvé${total === 1 ? "" : "s"} ${quels} ; page ${numero}, ${lignes.length} ci-dessous. La date de mise à jour est celle de la fiche, pas celle des données : choisir un jeu d'après la période de ses données. Les formats des fichiers sont dans get_dataset.`;
  return rendu(
    [tete, ...lignes],
    `Source : catalogue de data.gouv.fr, ${hotes.site}`,
    { datasets: jeux },
    sources,
  );
}

/** Le motif d'un accès restreint (`access_type_reason_category` de la fiche). */
const MOTIFS_DE_RESTRICTION: Readonly<Record<string, string>> = Object.freeze({
  confidentiality_of_personal_data: "protection des données personnelles",
  intellectual_property_rights: "droits de propriété intellectuelle",
  confidentiality_of_proceedings_of_public_authorities:
    "secret des délibérations des autorités publiques",
  confidentiality_of_commercial_or_industrial_information:
    "secret des affaires",
  international_relations_public_security_or_national_defence:
    "relations internationales, sécurité publique ou défense nationale",
  // Escouade (#1733) : INSPIRE 13.1.c, « Cours de la justice » dans udata.
  course_of_justice_or_fair_trial: "cours de la justice",
  protection_of_voluntary_information_suppliers:
    "protection de qui a fourni l'information de son plein gré",
  protection_of_environment: "protection de l'environnement",
});

/** Qui peut obtenir l'accès à un jeu restreint (`access_audiences` de la fiche). */
const PUBLICS: Readonly<Record<string, string>> = Object.freeze({
  local_authority_and_administration: "collectivités et administrations",
  company_and_association: "entreprises et associations",
  private: "particuliers",
});

/**
 * Les lignes d'un jeu à accès restreint (`access_type: restricted`), ou undefined pour un autre jeu.
 * Escouade (#1727) : sans elles, le modèle présentait comme ouvert un jeu réservé, dont les fichiers
 * publiés ne sont souvent qu'un exemple, ou un lien qui demande un accès.
 */
function accesRestreint(fiche: Record<string, unknown>): string | undefined {
  if (fiche.access_type !== "restricted") return undefined;
  const categorie = fiche.access_type_reason_category;
  const motif =
    typeof categorie === "string" &&
    Object.hasOwn(MOTIFS_DE_RESTRICTION, categorie)
      ? MOTIFS_DE_RESTRICTION[categorie]
      : undefined;
  // Escouade (#1733) : un public `under_condition` (« sous conditions » dans udata) peut demander
  // l'accès. Le taire faisait dire au modèle qu'une entreprise ou un particulier n'y avait pas droit.
  const admis: string[] = [];
  const sousConditions: string[] = [];
  for (const p of liste(fiche.access_audiences)) {
    const { role, condition } = objet(p);
    if (typeof role !== "string" || !Object.hasOwn(PUBLICS, role)) continue;
    if (condition === "yes") admis.push(PUBLICS[role]);
    else if (condition === "under_condition")
      sousConditions.push(PUBLICS[role]);
  }
  const demande = adresseAffichee(fiche.authorization_request_url);
  const lignes = [
    `Accès : restreint, sur habilitation${motif ? ` (motif : ${motif})` : ""}. Ce jeu n'est pas ouvert à tous : ses fichiers publiés peuvent n'être qu'un extrait, un exemple ou un lien qui demande un accès. Le dire, sans présenter ces données comme ouvertes.`,
  ];
  if (admis.length > 0)
    lignes.push(`Accès possible pour : ${admis.join(", ")}.`);
  if (sousConditions.length > 0)
    lignes.push(`Accès sous conditions pour : ${sousConditions.join(", ")}.`);
  if (demande) lignes.push(`Demande d'accès : ${demande}`);
  return lignes.join("\n");
}

/** Ce que get_dataset dit d'un fichier hébergé par data.gouv.fr que l'API tabulaire ne couvre pas. */
function lectureDuFichier(octets: unknown): string {
  if (typeof octets !== "number" || !Number.isFinite(octets) || octets < 0)
    return "pas interrogeable comme un tableau, se lit par read_file s'il fait 2 Mo au plus";
  // Escouade (#1727) : au-delà de la borne, read_file le refuse ; l'annoncer lisible faisait faire au
  // modèle un appel perdu, ou promettre une lecture qui n'aura pas lieu.
  return octets > MAX_OCTETS
    ? "pas interrogeable comme un tableau, et trop grand pour read_file (plus de 2 Mo) : ne se lit pas ici, se télécharge depuis la page du jeu"
    : "pas interrogeable comme un tableau, se lit par read_file";
}

async function lireJeu(
  hotes: HotesDonneesOuvertes,
  args: Record<string, unknown>,
  arret: AbortSignal | undefined,
): Promise<McpCallResult> {
  const nom = typeof args.dataset === "string" ? args.dataset.trim() : "";
  if (!ID_JEU.test(nom) && !SLUG.test(nom))
    return echec(
      "dataset est l'identifiant ou le slug d'un jeu, que search_datasets donne : rien n'est parti.",
    );
  const numero = page(args.files_page, 1_000);
  if (numero === null)
    return echec("files_page commence à 1 : rien n'est parti.");

  const lu = await lireJson(new URL(`/api/2/datasets/${nom}/`, hotes.site), {
    arret,
  });
  if (!lu.ok)
    return lu.statut === 404
      ? echec(
          `Aucun jeu « ${nom} » sur data.gouv.fr. Prendre l'identifiant que search_datasets donne.`,
        )
      : echecDeLecture(lu);
  const brut = objet(lu.corps);
  const jeu = ficheDuJeu(brut, hotes);
  if (!jeu) return echec("La fiche du jeu ne se lit pas.");
  garder(`${hotes.site}|jeu|${jeu.id}`, jeu);

  const adresse = new URL(`/api/2/datasets/${jeu.id}/resources/`, hotes.site);
  adresse.searchParams.set("page", String(numero));
  adresse.searchParams.set("page_size", String(FICHIERS_PAR_PAGE));
  const lus = await lireJson(adresse, { arret });
  if (!lus.ok) return echecDeLecture(lus, { dataset: jeu.id });
  const ressources = objet(lus.corps);

  const lignes: string[] = [
    `« ${jeu.titre} »`,
    `Producteur : ${jeu.producteur}`,
    `Licence : ${jeu.licence}`,
  ];
  const acces = accesRestreint(brut);
  if (acces) lignes.push(acces);
  const rythme = frequence(brut.frequency);
  if (rythme) lignes.push(`Fréquence de mise à jour : ${rythme}`);
  const periode = periodeCouverte(brut.temporal_coverage);
  if (periode) lignes.push(`Période couverte : ${periode}`);
  const granularite = ligne(objet(brut.spatial).granularity, 60);
  if (granularite) lignes.push(`Granularité géographique : ${granularite}`);
  lignes.push(
    `Dernière mise à jour : ${jeu.miseAJour ?? "non précisée"}`,
    `Identifiant : ${jeu.id}`,
  );
  const description = ligne(brut.description, DESCRIPTION_MAX);
  if (description)
    lignes.push("", "Description (écrite par le producteur) :", description);

  const totalFichiers = ressources.total;
  const fichiers = listeAttendue(ressources.data);
  if (fichiers === null)
    return formeInattendue("pas de liste « data » des fichiers du jeu", {
      dataset: jeu.id,
    });
  lignes.push(
    "",
    fichiers.length === 0
      ? "Aucun fichier sur cette page."
      : `Fichiers : ${nombre(totalFichiers)} au total ; page ${numero}, ${fichiers.length} ci-dessous.`,
  );
  const rids: string[] = [];
  for (const f of fichiers) {
    const r = objet(f);
    const rid = idSur(r.id, RID);
    if (!rid) continue;
    rids.push(rid);
    const morceaux = [
      `rid ${rid}`,
      nomDuFormat(r.format) ?? "format non précisé",
      taille(r.filesize),
      dateEnFrancais(r.last_modified)
        ? `modifié le ${dateEnFrancais(r.last_modified)}`
        : undefined,
      estUnTableau(r)
        ? "s'interroge comme un tableau (query_table)"
        : r.filetype === "file"
          ? lectureDuFichier(r.filesize)
          : r.filetype === "remote"
            ? "pas interrogeable comme un tableau, lien vers un autre site"
            : "pas interrogeable comme un tableau",
    ].filter(Boolean);
    lignes.push(
      `- « ${ligne(r.title, 200) ?? "sans titre"} » : ${morceaux.join(" ; ")}`,
    );
  }
  return rendu(lignes, reference(jeu), { dataset: jeu.id, resources: rids }, [
    sourceDuJeu(jeu),
  ]);
}

const BADGES: Readonly<Record<string, string>> = Object.freeze({
  "public-service": "service public",
  "local-authority": "collectivité territoriale",
  certified: "certifié",
});

async function chercherProducteurs(
  hotes: HotesDonneesOuvertes,
  args: Record<string, unknown>,
  arret: AbortSignal | undefined,
): Promise<McpCallResult> {
  const mots = motsDeRecherche(args.query);
  if (mots === null)
    return echec("Une recherche a besoin d'un nom à chercher.");
  if (mots === "trop long")
    return echec(
      `La recherche dépasse ${REQUETE_MAX} caractères : rien n'est parti.`,
    );
  const numero = page(args.page, PAGE_MAX);
  if (numero === null)
    return echec(`page va de 1 à ${PAGE_MAX} : rien n'est parti.`);
  const adresse = new URL("/api/2/organizations/search/", hotes.site);
  adresse.searchParams.set("q", mots);
  adresse.searchParams.set("page", String(numero));
  adresse.searchParams.set("page_size", String(PAR_PAGE));
  const lu = await lireJson(adresse, { arret });
  if (!lu.ok) return echecDeLecture(lu);
  const corps = objet(lu.corps);
  const trouves = listeAttendue(corps.data);
  if (trouves === null)
    return formeInattendue("pas de liste « data » des producteurs");
  const ids: string[] = [];
  const lignes: string[] = [];
  for (const brut of trouves.slice(0, PAR_PAGE)) {
    const o = objet(brut);
    const id = idSur(o.id, ID_JEU);
    if (!id) continue;
    ids.push(id);
    const sigle = ligne(o.acronym, 30);
    const badges = liste(o.badges)
      .map((b) => String(objet(b).kind))
      .filter((kind) => Object.hasOwn(BADGES, kind))
      .map((kind) => BADGES[kind]);
    const lien = `${hotes.site}/organizations/${idSur(o.slug, SLUG) ?? id}`;
    lignes.push(
      `${ids.length}. ${ligne(o.name, 200) ?? "sans nom"}${sigle ? ` (${sigle})` : ""}${badges.length ? ` — ${badges.join(", ")}` : ""} ; identifiant ${id} ; ${lien}`,
    );
  }
  if (lignes.length === 0 && trouves.length > 0)
    return formeInattendue(
      "aucun producteur de la liste n'a d'identifiant lisible",
    );
  const tete =
    lignes.length === 0
      ? "Aucun producteur trouvé. Essayer un autre nom, ou son sigle."
      : `${nombre(corps.total)} producteur${corps.total === 1 ? "" : "s"} trouvé${corps.total === 1 ? "" : "s"} ; page ${numero}. Pour ses jeux : search_datasets avec organization=<identifiant>.`;
  return rendu(
    [tete, ...lignes],
    `Source : catalogue de data.gouv.fr, ${hotes.site}`,
    { organizations: ids },
  );
}

const ACCES: Readonly<Record<string, string>> = Object.freeze({
  open: "ouverte, sans clé",
  open_with_account: "ouverte avec une clé gratuite",
  restricted: "sur habilitation",
});

/**
 * Une adresse rendue par le catalogue, affichée seulement. `call_open_api` et `get_api_doc` relisent
 * les leurs dans la fiche de l'API, sous les gardes de `./donnees-ouvertes-api.ts` (#876).
 */
function adresseAffichee(valeur: unknown): string | undefined {
  if (typeof valeur !== "string" || valeur.length > 500) return undefined;
  try {
    const url = new URL(valeur);
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    if (url.username || url.password) return undefined;
    return url.href;
  } catch {
    return undefined;
  }
}

async function chercherApi(
  hotes: HotesDonneesOuvertes,
  args: Record<string, unknown>,
  arret: AbortSignal | undefined,
): Promise<McpCallResult> {
  const mots = motsDeRecherche(args.query);
  if (mots === null) return echec("Une recherche a besoin de mots à chercher.");
  if (mots === "trop long")
    return echec(
      `La recherche dépasse ${REQUETE_MAX} caractères : rien n'est parti.`,
    );
  const numero = page(args.page, PAGE_MAX);
  if (numero === null)
    return echec(`page va de 1 à ${PAGE_MAX} : rien n'est parti.`);
  const adresse = new URL("/api/2/dataservices/search/", hotes.site);
  adresse.searchParams.set("q", mots);
  adresse.searchParams.set("page", String(numero));
  adresse.searchParams.set("page_size", String(PAR_PAGE));
  const lu = await lireJson(adresse, { arret });
  if (!lu.ok) return echecDeLecture(lu);
  const corps = objet(lu.corps);
  const trouves = listeAttendue(corps.data);
  if (trouves === null) return formeInattendue("pas de liste « data » des API");
  const ids: string[] = [];
  const sources: SourceLue[] = [];
  const lignes: string[] = [];
  for (const brut of trouves.slice(0, PAR_PAGE)) {
    const a = objet(brut);
    const id = idSur(a.id, ID_JEU);
    if (!id) continue;
    ids.push(id);
    const lienApi = `${hotes.site}/dataservices/${idSur(a.slug, SLUG) ?? id}`;
    const titreApi = ligne(a.title, 200) ?? "API sans titre";
    sources.push({
      lien: lienApi,
      titre: titreApi,
      producteur: producteurDe(a),
    });
    const acces =
      typeof a.access_type === "string" && Object.hasOwn(ACCES, a.access_type)
        ? a.access_type
        : "";
    const doc =
      adresseAffichee(a.technical_documentation_url) ??
      adresseAffichee(a.machine_documentation_url);
    const debit = ligne(String(a.rate_limiting ?? "").split("\n")[0], 160);
    const morceaux = [
      `accès : ${ACCES[acces] ?? "non précisé"}`,
      `producteur : ${producteurDe(a)}`,
      adresseAffichee(a.base_api_url)
        ? `adresse : ${adresseAffichee(a.base_api_url)}`
        : undefined,
      doc ? `documentation : ${doc}` : undefined,
      debit ? `limite : ${debit}` : undefined,
      appelable(a)
        ? a.access_type === "open"
          ? "s'appelle par call_open_api"
          : "s'appelle par call_open_api, avec la clé de l'exploitant"
        : undefined,
      `identifiant ${id}`,
      lienApi,
    ].filter(Boolean);
    let ligneApi = `${ids.length}. « ${titreApi} » — ${morceaux.join(" ; ")}`;
    if (acces === "restricted") {
      const demande = adresseAffichee(a.authorization_request_url);
      ligneApi += `. Escouade ne l'appelle pas : elle demande une habilitation${demande ? `, à demander sur ${demande}` : ""}.`;
    }
    lignes.push(ligneApi);
  }
  if (lignes.length === 0 && trouves.length > 0)
    return formeInattendue("aucune API de la liste n'a d'identifiant lisible");
  const tete =
    lignes.length === 0
      ? "Aucune API trouvée. Essayer d'autres mots."
      : `${nombre(corps.total)} API trouvée${corps.total === 1 ? "" : "s"} ; page ${numero}. call_open_api appelle une API d'un producteur « service public » ou « collectivité territoriale », ouverte sans clé, ou à clé gratuite quand l'exploitant a posé sa clé (Sirene de l'INSEE, Météo-France), et get_api_doc en lit la documentation ; les autres ne sont pas appelées.`;
  return rendu(
    [tete, ...lignes],
    `Source : catalogue des API de data.gouv.fr, ${hotes.site}/dataservices`,
    { apis: ids },
    sources,
  );
}

// --- Les tableaux (partie 1, §3) ----------------------------------------------------------------

/** Un nom de colonne recevable dans une adresse de l'API tabulaire. */
function colonne(valeur: unknown): string | null {
  if (typeof valeur !== "string") return null;
  const nom = valeur;
  if (!nom.trim() || nom.length > 200) return null;
  // L'API tabulaire décode l'adresse avant de la couper sur `&` et `=`, lit l'opérateur après `__`,
  // et sépare les colonnes de `columns` par des virgules : aucun de ces signes ne passe.
  if (/__|[,"&=]/.test(nom)) return null;
  if (/[\p{Cc}\p{Cf}]/u.test(nom)) return null;
  return nom;
}

function valeurSimple(valeur: unknown): string | null {
  if (typeof valeur === "number" && Number.isFinite(valeur))
    return String(valeur);
  if (typeof valeur === "boolean") return String(valeur);
  if (typeof valeur !== "string") return null;
  const texte = valeur.replace(/[\p{Cc}]+/gu, " ");
  // Décodée avant d'être coupée, une valeur qui porte `&` ou `=` ne se lirait pas.
  return texte.length > VALEUR_MAX || /[&=]/.test(texte) ? null : texte;
}

type Filtre = { colonne: string; op: Operateur; valeur?: string };

/** Les filtres du modèle, vérifiés, ou la phrase qui dit lequel ne va pas. */
function filtres(valeur: unknown): Filtre[] | string {
  if (valeur === undefined) return [];
  if (!Array.isArray(valeur))
    return "filters est une liste de { column, op, value }.";
  if (valeur.length > FILTRES_MAX) return `${FILTRES_MAX} filtres au plus.`;
  const lus: Filtre[] = [];
  for (const [i, brut] of valeur.entries()) {
    const f = objet(brut);
    const nom = colonne(f.column);
    if (nom === null)
      return `Le filtre ${i + 1} : la colonne ne se lit pas (ni « __ », ni virgule, guillemet, & ou =).`;
    const op = f.op;
    if (
      typeof op !== "string" ||
      !(OPERATEURS as readonly string[]).includes(op)
    )
      return `Le filtre ${i + 1} : op vaut ${OPERATEURS.join(", ")}.`;
    const operateur = op as Operateur;
    if (SANS_VALEUR.has(operateur)) {
      lus.push({ colonne: nom, op: operateur });
      continue;
    }
    if (operateur === "in") {
      const valeurs = Array.isArray(f.value) ? f.value : [f.value];
      if (valeurs.length === 0 || valeurs.length > VALEURS_IN_MAX)
        return `Le filtre ${i + 1} : in prend de 1 à ${VALEURS_IN_MAX} valeurs.`;
      const textes = valeurs.map(valeurSimple);
      if (textes.some((t) => t === null || t.includes(",")))
        return `Le filtre ${i + 1} : chaque valeur de in est un texte ou un nombre, sans virgule, & ni =.`;
      lus.push({ colonne: nom, op: operateur, valeur: textes.join(",") });
      continue;
    }
    const texte = valeurSimple(f.value);
    if (texte === null)
      return `Le filtre ${i + 1} : value est un texte (${VALEUR_MAX} caractères au plus, sans & ni =), un nombre ou un booléen. Pour un texte qui en porte, filtrer par contains sur une partie.`;
    lus.push({ colonne: nom, op: operateur, valeur: texte });
  }
  return lus;
}

/** Un paramètre de l'API tabulaire : `clé=valeur`, ou `clé` seule (un agrégateur, `isnull`). */
type Parametre = readonly [cle: string, valeur: string | null];

function parametresDesFiltres(lus: Filtre[]): Parametre[] {
  return lus.map((f) => [
    `${f.colonne}__${f.op}`,
    SANS_VALEUR.has(f.op) ? null : (f.valeur ?? ""),
  ]);
}

/**
 * L'adresse des lignes d'un fichier, composée ici. Pas par `URLSearchParams` : un agrégateur s'écrit
 * sans `=` (`colonne__groupby`), que l'API lit comme un filtre s'il en porte un, et une espace
 * s'encode en `%20`, pas en `+`.
 */
function adresseDesDonnees(
  hotes: HotesDonneesOuvertes,
  rid: string,
  parametres: Parametre[],
): URL {
  const adresse = new URL(`/api/resources/${rid}/data/`, hotes.tabulaire);
  adresse.search = parametres
    .map(([cle, valeur]) =>
      valeur === null
        ? encodeURIComponent(cle)
        : `${encodeURIComponent(cle)}=${encodeURIComponent(valeur)}`,
    )
    .join("&");
  return adresse;
}

/** Une cellule d'un tableau texte : une ligne, bornée, sans barre verticale qui casserait le tableau. */
function cellule(valeur: unknown): string {
  if (valeur === null || valeur === undefined) return "";
  const texte =
    typeof valeur === "string"
      ? valeur
      : typeof valeur === "number" || typeof valeur === "boolean"
        ? String(valeur)
        : JSON.stringify(valeur);
  return (ligne(texte, CELLULE_MAX) ?? "").replace(/\|/g, "\\|");
}

function tableauTexte(
  colonnes: string[],
  lignes: Record<string, unknown>[],
): string[] {
  const tete = `| ${colonnes.map(cellule).join(" | ")} |`;
  const filet = `| ${colonnes.map(() => "---").join(" | ")} |`;
  return [
    tete,
    filet,
    ...lignes.map(
      (l) => `| ${colonnes.map((c) => cellule(l[c])).join(" | ")} |`,
    ),
  ];
}

/** Ce qui a été demandé à l'API tabulaire, pour dire lequel de ses morceaux un type refuse (#1679). */
type Demande = { calcul?: Calcul; cible?: string; filtres?: Filtre[] };

/**
 * Escouade (#1679) : la phrase d'un calcul ou d'un filtre que le type d'une colonne refuse. Le
 * fichier est bien un tableau. Elle est écrite ici, à partir de ce qu'Escouade a envoyé : rien du
 * message de data.gouv.fr n'y passe.
 */
function phraseDuTypeRefuse(demande: Demande): string {
  const raisons: string[] = [];
  const { calcul, cible } = demande;
  if (cible && calcul && calcul !== "count")
    raisons.push(
      `la colonne « ${ligne(cible, 120)} » n'est pas rangée comme un nombre par l'API tabulaire de data.gouv.fr (texte, par exemple « 100 % » ou « 1 234,50 », ou booléen) : ${calcul === "sum" || calcul === "avg" ? "la" : "le"} ${NOMS_DES_CALCULS[calcul]} ne s'y calcule pas`,
    );
  const contains = [
    ...new Set(
      (demande.filtres ?? [])
        .filter((f) => f.op === "contains")
        .map((f) => `« ${ligne(f.colonne, 120)} »`),
    ),
  ];
  if (contains.length)
    raisons.push(
      `contains ne vaut que pour une colonne de texte, et ${contains.join(", ")} peut être rangée en nombres ou en dates : filtrer par exact, less ou greater`,
    );
  const pourquoi = raisons.length
    ? `${raisons.join(" ; ou ")}.`
    : "le type d'une colonne ne permet pas ce calcul ou ce filtre.";
  return `data.gouv.fr a refusé la demande : ${pourquoi} Le fichier s'interroge bien comme un tableau. Ce qui reste possible : describe_table donne le type de chaque colonne ; query_table lit les valeurs telles qu'écrites ; count_table compte les lignes, y compris par groupe (group_by), et donne le minimum ou le maximum d'une colonne de texte ou de dates. Ne pas dire que le fichier ne se lit pas.`;
}

/** Le refus d'une lecture de l'API tabulaire, dit pour ce fichier. */
function refusTabulaire(
  lu: Extract<Lecture, { ok: false }>,
  f: Fichier,
  demande: Demande = {},
): McpCallResult {
  const ids = { dataset: f.jeu.id, resource: f.rid };
  if (lu.typeRefuse) return echec(phraseDuTypeRefuse(demande), ids);
  if (lu.statut === 404) return pasUnTableau(f);
  if (lu.statut === 400)
    return echec(
      "data.gouv.fr a refusé la demande : une colonne n'existe pas, ou un filtre ne va pas avec son type. Lire les noms exacts avec describe_table, puis réessayer.",
      ids,
    );
  return echecDeLecture(lu, ids);
}

/** Escouade (#1738) : les opérateurs qui rangent les valeurs, que l'API applique aussi à un texte. */
const COMPARAISONS: ReadonlySet<Operateur> = new Set([
  "less",
  "greater",
  "strictly_less",
  "strictly_greater",
]);

/** Escouade (#1738) : ce que le profil dit d'une colonne rangée en texte sans format reconnu. */
type ColonneEnTexte = { exemple?: string; nombres: boolean };

/**
 * Escouade (#1738) : les colonnes que l'API tabulaire range en texte sans format reconnu, d'après le
 * profil du fichier, ou `null` quand il ne se lit pas.
 *
 * POURQUOI. L'API tabulaire compare et trie une colonne de texte caractère par caractère. Un montant
 * écrit « 10 000,00 » y est du texte : `greater` 50000 retenait « 8 333,00 » et laissait
 * « 2 390 000,00 », et le tri « du plus grand » mettait « 91 000,00 » en tête ; 29 lignes fausses
 * partaient citées avec leur source (constaté le 16 décembre 2026 sur les subventions de la DGS).
 *
 * CE QUI EST TEXTE. Le `format` « string » du profil, le texte sans format reconnu (son `python_type`
 * est alors « string »). Une colonne d'un nombre, d'une date, ou d'un format reconnu (année, code postal, UAI, commune…) n'y est pas : un code de longueur fixe s'y range
 * bien, et un nom n'est pas un nombre. `nombres` dit que toutes ses valeurs fréquentes se lisent
 * comme des nombres.
 */
async function colonnesEnTexte(
  hotes: HotesDonneesOuvertes,
  rid: string,
  arret: AbortSignal | undefined,
): Promise<{ texte: Map<string, ColonneEnTexte>; lignes: unknown } | null> {
  const lu = await lireJson(
    new URL(`/api/resources/${rid}/profile/`, hotes.tabulaire),
    { arret },
  );
  if (!lu.ok) return null;
  const profil = objet(objet(lu.corps).profile);
  const types = objet(profil.columns);
  const details = objet(profil.profile);
  const texte = new Map<string, ColonneEnTexte>();
  for (const [nom, brut] of Object.entries(types)) {
    const type = objet(brut);
    if (type.format !== "string") continue;
    const tops = liste(objet(details[nom]).tops).map((t) => objet(t).value);
    const premier = tops.find((v) => typeof v === "string" && v.trim());
    texte.set(nom, {
      ...(typeof premier === "string" ? { exemple: premier } : {}),
      nombres: tops.length > 0 && tops.every((v) => enNombre(v) !== null),
    });
  }
  return { texte, lignes: profil.total_lines };
}

/** Escouade (#1742) : le signe de chaque comparaison, telle que l'API tabulaire l'applique. */
const SIGNES: Readonly<Record<string, string>> = Object.freeze({
  less: "≤",
  greater: "≥",
  strictly_less: "<",
  strictly_greater: ">",
});

/**
 * Escouade (#1742) : la phrase qui redit les comparaisons envoyées, avec leur signe, ou rien sans
 * comparaison. `greater` et `less` comprennent la borne (`gte`, `lte` dans l'API tabulaire) : « plus
 * de 517 élèves » demandé par `greater` 517 retenait l'école qui en a 517. La phrase le dit, et nomme
 * l'opérateur qui l'exclut, pour que la réponse ne dise pas « plus de » d'une borne comprise.
 */
function phraseDesComparaisons(lus: Filtre[]): string[] {
  const comparaisons = lus.filter((l) => COMPARAISONS.has(l.op));
  if (comparaisons.length === 0) return [];
  const dites = comparaisons.map(
    (l) => `« ${ligne(l.colonne, 120)} » ${SIGNES[l.op]} ${l.valeur ?? ""}`,
  );
  const comprises = comparaisons.some(
    (l) => l.op === "less" || l.op === "greater",
  );
  return [
    `Comparaisons appliquées : ${dites.join(" ; ")}.${comprises ? " less et greater comprennent la borne : la valeur elle-même est retenue. Pour « plus de » ou « moins de », strictly_greater ou strictly_less l'excluent." : ""}`,
  ];
}

/** Escouade (#1738) : les filtres qui comparent une colonne à un nombre. */
function comparaisonsAUnNombre(lus: Filtre[]): Filtre[] {
  return lus.filter(
    (l) => COMPARAISONS.has(l.op) && enNombre(l.valeur) !== null,
  );
}

/**
 * Escouade (#1738) : le refus d'une comparaison à un nombre sur une colonne rangée en texte, avant
 * tout appel des lignes, ou `null` quand aucun filtre n'en est une. Pour `query_table` et
 * `count_table`, qui partagent les filtres. Un profil illisible (`null`) laisse passer les filtres,
 * comme avant : rien n'est inventé sur le type d'une colonne.
 */
function refusDeComparaison(
  f: Fichier,
  lus: Filtre[],
  profil: Awaited<ReturnType<typeof colonnesEnTexte>>,
): McpCallResult | null {
  if (!profil) return null;
  const fautif = comparaisonsAUnNombre(lus).find((l) =>
    profil.texte.has(l.colonne),
  );
  if (!fautif) return null;
  const exemple = ligne(profil.texte.get(fautif.colonne)?.exemple, 60);
  const nom = ligne(fautif.colonne, 120);
  // La revue de la PR 1741 : `in` ne prend pas une valeur qui porte une virgule (`filtres`), et un
  // montant écrit à la française en porte une. Seul `exact` est proposé sans condition.
  return echec(
    `Rien n'est parti : la colonne « ${nom} » est rangée en texte par l'API tabulaire de data.gouv.fr${exemple ? ` (par exemple « ${exemple} »)` : ""}. ${fautif.op} y compare des caractères, pas des nombres (« 9 » s'y range après « 10 ») : les lignes retenues seraient fausses, des lignes en trop et d'autres oubliées. Ce qui reste possible : query_table sans ce filtre, page par page (${nombre(profil.lignes)} lignes au total), en comparant soi-même les valeurs ; exact sur une valeur écrite comme dans le tableau, virgule comprise (in ne prend que des valeurs sans virgule). Ne pas dire qu'aucune ligne ne répond.`,
    { dataset: f.jeu.id, resource: f.rid },
  );
}

async function lireTableau(
  hotes: HotesDonneesOuvertes,
  args: Record<string, unknown>,
  arret: AbortSignal | undefined,
): Promise<McpCallResult> {
  const rid =
    typeof args.resource === "string" ? args.resource.trim().toLowerCase() : "";
  if (!RID.test(rid))
    return echec(
      "resource est l'identifiant d'un fichier (rid), que get_dataset liste : rien n'est parti.",
    );
  const lus = filtres(args.filters);
  if (typeof lus === "string") return echec(`${lus} Rien n'est parti.`);
  let choisies: string[] | undefined;
  if (args.columns !== undefined) {
    if (!Array.isArray(args.columns) || args.columns.length > COLONNES_MAX)
      return echec(
        `columns est une liste de ${COLONNES_MAX} noms au plus : rien n'est parti.`,
      );
    const noms = args.columns.map(colonne);
    if (noms.some((n) => n === null))
      return echec(
        "Une colonne de columns ne se lit pas (ni « __ », ni virgule, guillemet, & ou =) : rien n'est parti.",
      );
    choisies = noms as string[];
  }
  let tri: { colonne: string; sens: "asc" | "desc" } | undefined;
  if (args.sort !== undefined) {
    const s = objet(args.sort);
    const nom = colonne(s.column);
    const sens = s.direction ?? "asc";
    if (nom === null || (sens !== "asc" && sens !== "desc"))
      return echec(
        "sort est { column, direction: asc ou desc } : rien n'est parti.",
      );
    tri = { colonne: nom, sens };
  }
  const numero = page(args.page, Number.MAX_SAFE_INTEGER);
  if (numero === null) return echec("page commence à 1 : rien n'est parti.");

  const f = await fichier(hotes, rid, arret);
  if (estUneLecture(f))
    return f.ok
      ? echec("Le fichier ne se lit pas.")
      : echecDeLecture(f, { resource: rid });
  if (!f.tableau) return pasUnTableau(f);
  // Escouade (#1738) : le profil, lu une fois, pour une comparaison à un nombre ou un tri.
  const profil =
    tri || comparaisonsAUnNombre(lus).length
      ? await colonnesEnTexte(hotes, rid, arret)
      : null;
  const refus = refusDeComparaison(f, lus, profil);
  if (refus) return refus;
  const triEnTexte = tri && profil?.texte.get(tri.colonne)?.nombres;

  const adresse = adresseDesDonnees(hotes, rid, [
    ...parametresDesFiltres(lus),
    ...(choisies?.length ? [["columns", choisies.join(",")] as const] : []),
    ...(tri ? [[`${tri.colonne}__sort`, tri.sens] as const] : []),
    ["page", String(numero)],
    ["page_size", String(LIGNES_PAR_PAGE)],
  ]);
  const lu = await lireJson(adresse, { arret });
  if (!lu.ok) return refusTabulaire(lu, f, { filtres: lus });
  const corps = objet(lu.corps);
  const lues = listeAttendue(corps.data);
  if (lues === null)
    return formeInattendue("pas de liste « data » des lignes", {
      dataset: f.jeu.id,
      resource: rid,
    });
  const lignes = lues.slice(0, LIGNES_PAR_PAGE).map(objet);
  const total = objet(corps.meta).total;
  const colonnes = choisies?.length
    ? choisies
    : Object.keys(lignes[0] ?? {}).filter((c) => c !== "__id");
  const premier = (numero - 1) * LIGNES_PAR_PAGE + 1;
  const identifiers = {
    dataset: f.jeu.id,
    resource: rid,
    rows: String(lignes.length),
  };
  const morceaux =
    lignes.length === 0
      ? [
          `Aucune ligne${lus.length ? " ne répond aux filtres" : ""}${numero > 1 ? ` à la page ${numero}` : ""} (${nombre(total)} au total).`,
          ...phraseDesComparaisons(lus),
        ]
      : [
          `${nombre(total)} ligne${total === 1 ? "" : "s"} ${lus.length ? (total === 1 ? "répond aux filtres" : "répondent aux filtres") : "au total"} ; lignes ${nombre(premier)} à ${nombre(premier + lignes.length - 1)} ci-dessous${typeof total === "number" && premier + lignes.length - 1 < total ? ` (page suivante : page=${numero + 1})` : ""}.`,
          ...phraseDesComparaisons(lus),
          ...(tri && triEnTexte
            ? [
                `Tri par « ${ligne(tri.colonne, 120)} » : la colonne est rangée en texte par l'API tabulaire de data.gouv.fr, ses lignes viennent dans l'ordre des caractères (« 9 » après « 10 »), pas dans l'ordre des nombres. La première n'est ni forcément la plus grande ni forcément la plus petite : ne pas la citer comme telle.`,
              ]
            : []),
          `Colonnes : ${colonnes.map((c) => ligne(c, 120) ?? "").join(", ")}`,
          "",
          ...tableauTexte(colonnes, lignes),
        ];
  return rendu(
    morceaux,
    reference(f.jeu, { titre: f.titre, miseAJour: f.miseAJour }),
    identifiers,
    [sourceDuJeu(f.jeu, { titre: f.titre, miseAJour: f.miseAJour })],
  );
}

/** Escouade (#1633) : les valeurs distinctes données en exemple pour une colonne, au plus. */
const EXEMPLES_PAR_COLONNE = 5;

/**
 * Escouade (#1633) : des valeurs de colonnes de texte, lues dans la première page du tableau.
 *
 * POURQUOI. Le profil de l'API tabulaire ne donne des valeurs fréquentes (`tops`) que pour les
 * nombres, les codes et les booléens : pour une colonne de texte, il rend `tops: []`, même quand il
 * la range dans `categorical`. Ce sont pourtant les colonnes que le collègue IA filtre (une région,
 * un type d'établissement). Sans exemple, il écrit la valeur en bon français, « École », quand le
 * tableau écrit « Ecole » : le filtre exact ne retient rien, et « 0 » partait cité avec sa source
 * (constaté le 15 décembre 2026 sur l'Annuaire de l'éducation).
 *
 * CE QUE C'EST. Un seul appel, une page, seulement les colonnes demandées (`columns=`). Des exemples,
 * pas la liste des valeurs : la phrase qui les suit le dit. Un échec ou une réponse d'une autre forme
 * ne donne aucun exemple, et `describe_table` répond comme sans eux : rien n'est inventé.
 */
async function exemplesDesColonnes(
  hotes: HotesDonneesOuvertes,
  rid: string,
  colonnes: readonly string[],
  arret: AbortSignal | undefined,
): Promise<Map<string, string[]>> {
  const exemples = new Map<string, string[]>();
  if (colonnes.length === 0) return exemples;
  const lu = await lireJson(
    adresseDesDonnees(hotes, rid, [
      ["columns", colonnes.join(",")],
      ["page_size", String(LIGNES_PAR_PAGE)],
    ]),
    { arret },
  );
  if (!lu.ok) return exemples;
  const lues = listeAttendue(objet(lu.corps).data);
  if (lues === null) return exemples;
  for (const brute of lues.slice(0, LIGNES_PAR_PAGE)) {
    const rangee = objet(brute);
    for (const nom of colonnes) {
      const valeur = cellule(rangee[nom]);
      const vues = exemples.get(nom) ?? [];
      if (
        !valeur ||
        vues.includes(valeur) ||
        vues.length >= EXEMPLES_PAR_COLONNE
      )
        continue;
      exemples.set(nom, [...vues, valeur]);
    }
  }
  return exemples;
}

async function decrireTableau(
  hotes: HotesDonneesOuvertes,
  args: Record<string, unknown>,
  arret: AbortSignal | undefined,
): Promise<McpCallResult> {
  const rid =
    typeof args.resource === "string" ? args.resource.trim().toLowerCase() : "";
  if (!RID.test(rid))
    return echec(
      "resource est l'identifiant d'un fichier (rid), que get_dataset liste : rien n'est parti.",
    );
  const f = await fichier(hotes, rid, arret);
  if (estUneLecture(f))
    return f.ok
      ? echec("Le fichier ne se lit pas.")
      : echecDeLecture(f, { resource: rid });
  if (!f.tableau) return pasUnTableau(f);
  const lu = await lireJson(
    new URL(`/api/resources/${rid}/profile/`, hotes.tabulaire),
    { arret },
  );
  if (!lu.ok) return refusTabulaire(lu, f);
  const profil = objet(objet(lu.corps).profile);
  const colonnesTypees = objet(profil.columns);
  const details = objet(profil.profile);
  const entete = liste(profil.header).filter(
    (c): c is string => typeof c === "string",
  );
  const noms = entete.length ? entete : Object.keys(colonnesTypees);
  if (noms.length === 0)
    return formeInattendue("ni « header » ni « columns » dans le profil", {
      dataset: f.jeu.id,
      resource: rid,
    });
  const lignes = [
    `${nombre(profil.total_lines)} ligne${profil.total_lines === 1 ? "" : "s"} ; ${noms.length} colonne${noms.length > 1 ? "s" : ""}, dans l'ordre :`,
  ];
  const decrites = noms.slice(0, 200);
  const frequentes = new Map(
    decrites.map((nom) => [
      nom,
      liste(objet(details[nom]).tops)
        .slice(0, 3)
        .map((t) => cellule(objet(t).value))
        .filter(Boolean),
    ]),
  );
  // Escouade (#1633) : une colonne de texte que le profil range parmi les catégories, sans en donner
  // aucune valeur : quelques valeurs lues dans les premières lignes, telles qu'écrites.
  const categorielles = new Set(liste(profil.categorical));
  const exemples = await exemplesDesColonnes(
    hotes,
    rid,
    decrites
      .filter(
        (nom) =>
          categorielles.has(nom) &&
          frequentes.get(nom)?.length === 0 &&
          colonne(nom) !== null,
      )
      .slice(0, COLONNES_MAX),
    arret,
  );
  for (const nom of decrites) {
    const type = objet(colonnesTypees[nom]);
    const genre =
      ligne(type.format, 40) ??
      ligne(type.python_type, 40) ??
      "type non détecté";
    const guillemets = (valeurs: readonly string[]) =>
      valeurs.map((v) => `« ${cutAtCodeUnits(v, 60)} »`).join(", ");
    const tops = frequentes.get(nom) ?? [];
    const vus = exemples.get(nom) ?? [];
    lignes.push(
      `- ${ligne(nom, 200) ?? "?"} (${genre})${tops.length ? ` ; valeurs fréquentes : ${guillemets(tops)}` : vus.length ? ` ; exemples lus dans les premières lignes : ${guillemets(vus)}` : ""}`,
    );
  }
  if (exemples.size > 0)
    lignes.push(
      "",
      "Les exemples ne sont pas toutes les valeurs d'une colonne. Un filtre exact s'écrit comme dans le tableau, casse et accents compris (« Ecole » n'est pas « École ») ; count_table avec group_by sur la colonne donne la liste de ses valeurs.",
    );
  return rendu(
    lignes,
    reference(f.jeu, { titre: f.titre, miseAJour: f.miseAJour }),
    {
      dataset: f.jeu.id,
      resource: rid,
    },
    [sourceDuJeu(f.jeu, { titre: f.titre, miseAJour: f.miseAJour })],
  );
}

/** Un nombre lu dans une cellule : nombre, ou texte « 1 234,5 ». */
function enNombre(valeur: unknown): number | null {
  if (typeof valeur === "number")
    return Number.isFinite(valeur) ? valeur : null;
  if (typeof valeur !== "string") return null;
  const texte = valeur.replace(/[\s  ]/g, "").replace(",", ".");
  if (!/^[-+]?\d+(?:\.\d+)?(?:e[-+]?\d+)?$/i.test(texte)) return null;
  const n = Number(texte);
  return Number.isFinite(n) ? n : null;
}

type Groupe = {
  cle: string;
  n: number;
  somme: number;
  min?: number;
  max?: number;
  valeur?: number;
  /**
   * Escouade (#1678) : un minimum ou un maximum que data.gouv.fr a calculé sur une date ou un texte
   * (« 2026-01-01 »), gardé tel qu'écrit, en cellule. Ce n'est pas un nombre, mais c'est une valeur.
   */
  texte?: string;
};

const NOMBRE_RESULTAT = new Intl.NumberFormat("fr-FR", {
  maximumFractionDigits: 4,
});

/** Un résultat tel que le lit le modèle : un nombre en français, une date ou un texte tel quel. */
function valeurEcrite(valeur: number | string): string {
  return typeof valeur === "number" ? NOMBRE_RESULTAT.format(valeur) : valeur;
}

/**
 * Le plus grand résultat d'abord. Une colonne n'a qu'un type : des nombres entre eux, ou des dates et
 * des textes entre eux, rangés par leurs caractères (une date AAAA-MM-JJ s'y range dans le temps).
 * Ce n'est pas la collation de PostgreSQL, qui a choisi chaque valeur : seul l'ordre des groupes
 * s'en ressent (« Évreux » passe après « Zutzendorf »), jamais leur valeur.
 */
function plusGrandeDAbord(a: number | string, b: number | string): number {
  if (typeof a === "number" && typeof b === "number") return b - a;
  if (typeof a === "number") return -1;
  if (typeof b === "number") return 1;
  return a < b ? 1 : a > b ? -1 : 0;
}

function valeurDuGroupe(g: Groupe, calcul: Calcul): number | undefined {
  if (g.valeur !== undefined) return g.valeur;
  switch (calcul) {
    case "count":
      return g.n;
    case "sum":
      return g.somme;
    case "avg":
      return g.n ? g.somme / g.n : undefined;
    case "min":
      return g.min;
    case "max":
      return g.max;
  }
}

const NOMS_DES_CALCULS: Readonly<Record<Calcul, string>> = Object.freeze({
  count: "nombre de lignes",
  sum: "somme",
  avg: "moyenne",
  min: "minimum",
  max: "maximum",
});

/**
 * Le nom d'un groupe, tel que le tableau du résultat l'écrit. Une cellule absente et une cellule de
 * texte vide sont deux groupes pour data.gouv.fr : elles gardent deux noms, et aucune ne remplace
 * l'autre.
 */
function cleDuGroupe(valeur: unknown): string {
  if (valeur === null || valeur === undefined) return "(vide)";
  return cellule(valeur) || "(texte vide)";
}

/**
 * Escouade (#1602) : pourquoi un calcul de `count_table` s'est arrêté avant la fin. Les bornes
 * d'Escouade (pages, lignes, durée), ou une page suivante de data.gouv.fr d'une autre forme, ou
 * qui n'a pas été rendue. Le modèle lit la vraie cause : un filtre ne sert que contre les bornes.
 */
type ArretDuCalcul =
  | { cause: "bornes" }
  | { cause: "forme"; page: number; quoi: string }
  | { cause: "taille"; page: number }
  | { cause: "erreur"; page: number; lu: Extract<Lecture, { ok: false }> };

/**
 * Un échec d'une page suivante. Une place que le limiteur refuse parce que l'attente dépasserait la
 * fin du calcul (`sansPlace`, jusqu'à une seconde avant elle), ou une requête sans réponse une fois
 * la durée passée : c'est la borne de durée qui l'a arrêté, pas data.gouv.fr. Une page de plus de
 * 2 Mo est la borne de lecture, dite à part : un filtre ne la réduit pas.
 */
function arretSurEchec(
  lu: Extract<Lecture, { ok: false }>,
  page: number,
  limite: number,
): ArretDuCalcul {
  if (lu.sansPlace) return { cause: "bornes" };
  if (lu.statut === undefined && Date.now() >= limite)
    return { cause: "bornes" };
  if (lu.tropGrosse) return { cause: "taille", page };
  return { cause: "erreur", page, lu };
}

/**
 * La phrase du résultat partiel, écrite ici. Celle d'une erreur reprend la raison de la lecture,
 * qu'Escouade a écrite (`lireJson`), et son code : rien du corps de la réponse de data.gouv.fr.
 */
function phraseDuPartiel(arret: ArretDuCalcul, lu: string): string {
  if (arret.cause === "bornes")
    return `Résultat PARTIEL : le calcul s'est arrêté avant la fin (${lu}, bornes de ${nombre(CALCUL_LIGNES_MAX)} lignes et de ${CALCUL_DUREE_MS / 1_000} s, ${CALCULS_PAR_SECONDE} requêtes par seconde). Ajouter un filtre pour un résultat complet.`;
  if (arret.cause === "taille")
    return `Résultat PARTIEL : le calcul s'est arrêté avant la fin (${lu}), parce que la page ${arret.page} de data.gouv.fr dépasse 2 Mo, la borne de lecture d'Escouade : elle a été laissée de côté. Le dire tel quel.`;
  const pourquoi =
    arret.cause === "forme"
      ? `la réponse de data.gouv.fr à la page ${arret.page} n'a pas la forme attendue (${arret.quoi}).`
      : `data.gouv.fr n'a pas rendu la page ${arret.page}${arret.lu.statut === undefined ? "" : ` (code ${arret.lu.statut})`} : ${arret.lu.raison}`;
  return `Résultat PARTIEL : le calcul s'est arrêté avant la fin (${lu}), parce que ${pourquoi} Ce ne sont pas les bornes d'Escouade : un filtre n'y change rien. Le dire tel quel ; réessayer plus tard peut suffire.`;
}

async function compterTableau(
  hotes: HotesDonneesOuvertes,
  args: Record<string, unknown>,
  arret: AbortSignal | undefined,
): Promise<McpCallResult> {
  const debutDuCalcul = Date.now();
  const limite = debutDuCalcul + CALCUL_DUREE_MS;
  const rid =
    typeof args.resource === "string" ? args.resource.trim().toLowerCase() : "";
  if (!RID.test(rid))
    return echec(
      "resource est l'identifiant d'un fichier (rid), que get_dataset liste : rien n'est parti.",
    );
  const operation = args.operation ?? "count";
  if (
    typeof operation !== "string" ||
    !(CALCULS as readonly string[]).includes(operation)
  )
    return echec(`operation vaut ${CALCULS.join(", ")} : rien n'est parti.`);
  const calcul = operation as Calcul;
  const cible = args.column === undefined ? undefined : colonne(args.column);
  if (cible === null) return echec("column ne se lit pas : rien n'est parti.");
  if (calcul !== "count" && !cible)
    return echec(
      `${calcul} a besoin de column, la colonne à calculer : rien n'est parti.`,
    );
  const groupe =
    args.group_by === undefined ? undefined : colonne(args.group_by);
  if (groupe === null)
    return echec("group_by ne se lit pas : rien n'est parti.");
  const lus = filtres(args.filters);
  if (typeof lus === "string") return echec(`${lus} Rien n'est parti.`);

  const f = await fichier(hotes, rid, arret);
  if (estUneLecture(f))
    return f.ok
      ? echec("Le fichier ne se lit pas.")
      : echecDeLecture(f, { resource: rid });
  if (!f.tableau) return pasUnTableau(f);
  // Escouade (#1738, #1739) : le profil, lu une fois, pour une comparaison à un nombre ou pour le
  // minimum ou le maximum d'une colonne.
  const extreme = (calcul === "min" || calcul === "max") && Boolean(cible);
  const profil =
    comparaisonsAUnNombre(lus).length || extreme
      ? await colonnesEnTexte(hotes, rid, arret)
      : null;
  const refus = refusDeComparaison(f, lus, profil);
  if (refus) return refus;
  // Escouade (#1739) : data.gouv.fr prendrait le minimum ou le maximum des caractères d'un nombre
  // écrit en texte (« 91 000,00 » au-dessus de « 2 390 000,00 ») ; Escouade lit alors les lignes et
  // les valeurs comme des nombres, sous ses bornes.
  const nombresEnTexte =
    extreme &&
    cible !== undefined &&
    profil?.texte.get(cible)?.nombres === true;
  const source = reference(f.jeu, { titre: f.titre, miseAJour: f.miseAJour });
  const lue = [sourceDuJeu(f.jeu, { titre: f.titre, miseAJour: f.miseAJour })];
  const demande: Demande = {
    calcul,
    ...(cible ? { cible } : {}),
    filtres: lus,
  };
  const quoi = `${NOMS_DES_CALCULS[calcul]}${cible && calcul !== "count" ? ` de « ${ligne(cible, 120)} »` : ""}${groupe ? ` par « ${ligne(groupe, 120)} »` : ""}${lus.length ? ", après les filtres" : ""}`;

  // Compter sans groupe : le total que l'API rend avec une seule ligne.
  if (calcul === "count" && !groupe) {
    const adresse = adresseDesDonnees(hotes, rid, [
      ...parametresDesFiltres(lus),
      ["page_size", "1"],
    ]);
    const lu = await lireJson(adresse, { arret });
    if (!lu.ok) return refusTabulaire(lu, f, demande);
    const total = objet(objet(lu.corps).meta).total;
    if (typeof total !== "number" || !Number.isFinite(total))
      return formeInattendue("pas de nombre « meta.total »", {
        dataset: f.jeu.id,
        resource: rid,
      });
    return rendu(
      [
        `${quoi[0]?.toUpperCase()}${quoi.slice(1)} : ${nombre(total)}.`,
        ...phraseDesComparaisons(lus),
      ],
      source,
      { dataset: f.jeu.id, resource: rid, rows: "1" },
      lue,
    );
  }

  // D'abord, le calcul par data.gouv.fr. Un compte compte les lignes : `__id__count`, et non
  // `<colonne>__count`, qui ne compterait que ses valeurs non vides (le `count(colonne)` de SQL) et
  // rendrait 0 pour le groupe des cellules vides.
  const groupes = new Map<string, Groupe>();
  const nomCalcule = calcul === "count" ? "__id__count" : `${cible}__${calcul}`;
  let pages = 0;
  let parDataGouv = !nombresEnTexte;
  let arretDuCalcul: ArretDuCalcul | undefined;
  for (let numero = 1; parDataGouv; numero++) {
    if (Date.now() >= limite || pages >= CALCUL_LIGNES_MAX / LIGNES_PAR_PAGE) {
      arretDuCalcul = { cause: "bornes" };
      break;
    }
    const adresse = adresseDesDonnees(hotes, rid, [
      ...parametresDesFiltres(lus),
      ...(groupe ? [[`${groupe}__groupby`, null] as const] : []),
      [nomCalcule, null],
      ["page", String(numero)],
      ["page_size", String(LIGNES_PAR_PAGE)],
    ]);
    const lu = await lireJson(adresse, { arret, calcul: true, limite });
    pages++;
    if (!lu.ok) {
      if (lu.agregationRefusee && numero === 1) {
        parDataGouv = false;
        break;
      }
      if (lu.arretee || numero === 1) return refusTabulaire(lu, f, demande);
      pages--;
      arretDuCalcul = arretSurEchec(lu, numero, limite);
      break;
    }
    const corps = objet(lu.corps);
    // #1560 : sans liste, ou sans le champ calculé sur aucune ligne, la réponse a changé de forme.
    // Un champ présent mais nul (une somme sur des cellules vides) reste « aucune valeur ».
    const calculees = listeAttendue(corps.data);
    if (
      calculees === null ||
      (calculees.length > 0 &&
        !calculees.some((brut) => Object.hasOwn(objet(brut), nomCalcule)))
    ) {
      if (numero === 1)
        return formeInattendue(`pas de champ « ${nomCalcule} » calculé`, {
          dataset: f.jeu.id,
          resource: rid,
        });
      pages--;
      arretDuCalcul = {
        cause: "forme",
        page: numero,
        quoi: `pas de champ « ${nomCalcule} » calculé`,
      };
      break;
    }
    for (const brut of calculees) {
      const l = objet(brut);
      const cle = groupe ? cleDuGroupe(l[groupe]) : "";
      // #1678 : le minimum ou le maximum d'une date ou d'un texte est une valeur, pas « aucune ».
      // data.gouv.fr rend une colonne de nombres en nombres JSON : une chaîne est un texte, gardé tel
      // qu'écrit (« 01003 », un code commune, n'est pas 1 003).
      const texte = calcul === "min" || calcul === "max" ? l[nomCalcule] : null;
      if (typeof texte === "string") {
        if (cellule(texte))
          groupes.set(cle, { cle, n: 0, somme: 0, texte: cellule(texte) });
        continue;
      }
      const v = enNombre(l[nomCalcule]);
      if (v !== null) groupes.set(cle, { cle, n: 0, somme: 0, valeur: v });
    }
    if (!objet(corps.links).next) break;
  }

  // Sinon, Escouade lit les lignes elle-même, sous ses bornes.
  let lignesLues = 0;
  let totalDesLignes: unknown;
  let ignorees = 0;
  if (!parDataGouv) {
    groupes.clear();
    arretDuCalcul = undefined;
    const colonnesLues = [groupe, cible].filter((c): c is string => Boolean(c));
    for (let numero = 1; ; numero++) {
      if (Date.now() >= limite || lignesLues >= CALCUL_LIGNES_MAX) {
        arretDuCalcul = { cause: "bornes" };
        break;
      }
      const adresse = adresseDesDonnees(hotes, rid, [
        ...parametresDesFiltres(lus),
        ...(colonnesLues.length
          ? [["columns", [...new Set(colonnesLues)].join(",")] as const]
          : []),
        ["page", String(numero)],
        ["page_size", String(LIGNES_PAR_PAGE)],
      ]);
      const lu = await lireJson(adresse, { arret, calcul: true, limite });
      if (!lu.ok) {
        if (lu.arretee || numero === 1) return refusTabulaire(lu, f, demande);
        arretDuCalcul = arretSurEchec(lu, numero, limite);
        break;
      }
      const corps = objet(lu.corps);
      totalDesLignes ??= objet(corps.meta).total;
      const lignes = listeAttendue(corps.data);
      if (lignes === null) {
        if (numero === 1)
          return formeInattendue("pas de liste « data » des lignes", {
            dataset: f.jeu.id,
            resource: rid,
          });
        arretDuCalcul = {
          cause: "forme",
          page: numero,
          quoi: "pas de liste « data » des lignes",
        };
        break;
      }
      for (const brut of lignes) {
        const l = objet(brut);
        lignesLues++;
        const cle = groupe ? cleDuGroupe(l[groupe]) : "";
        const g = groupes.get(cle) ?? { cle, n: 0, somme: 0 };
        if (calcul === "count") g.n++;
        else {
          const v = enNombre(l[cible ?? ""]);
          if (v === null) {
            ignorees++;
          } else {
            g.n++;
            g.somme += v;
            g.min = g.min === undefined ? v : Math.min(g.min, v);
            g.max = g.max === undefined ? v : Math.max(g.max, v);
          }
        }
        groupes.set(cle, g);
      }
      if (lignes.length < LIGNES_PAR_PAGE || !objet(corps.links).next) break;
    }
  }

  const resultats = [...groupes.values()]
    .map((g) => ({ cle: g.cle, valeur: g.texte ?? valeurDuGroupe(g, calcul) }))
    .filter(
      (r): r is { cle: string; valeur: number | string } =>
        r.valeur !== undefined,
    )
    .sort((a, b) => plusGrandeDAbord(a.valeur, b.valeur));
  const comment = parDataGouv
    ? "Calculé par data.gouv.fr."
    : `Calculé par Escouade sur ${nombre(lignesLues)} ligne${lignesLues > 1 ? "s" : ""} lue${lignesLues > 1 ? "s" : ""}${typeof totalDesLignes === "number" ? ` sur ${nombre(totalDesLignes)}` : ""}${ignorees ? ` ; ${nombre(ignorees)} valeur${ignorees > 1 ? "s" : ""} non numérique${ignorees > 1 ? "s" : ""} laissée${ignorees > 1 ? "s" : ""} de côté` : ""}.${nombresEnTexte ? ` La colonne « ${ligne(cible, 120)} » est rangée en texte par l'API tabulaire de data.gouv.fr, qui en rangerait les valeurs dans l'ordre des caractères : Escouade les a lues comme des nombres.` : ""}`;
  const partiel = arretDuCalcul
    ? [
        phraseDuPartiel(
          arretDuCalcul,
          parDataGouv
            ? `${pages} page${pages > 1 ? "s" : ""} de résultats lue${pages > 1 ? "s" : ""}`
            : `${nombre(lignesLues)} ligne${lignesLues > 1 ? "s" : ""} lue${lignesLues > 1 ? "s" : ""}`,
        ),
      ]
    : [];
  const identifiers = {
    dataset: f.jeu.id,
    resource: rid,
    rows: String(parDataGouv ? resultats.length : lignesLues),
  };
  if (!groupe) {
    const seul = resultats[0];
    return rendu(
      [
        seul === undefined
          ? `${quoi[0]?.toUpperCase()}${quoi.slice(1)} : aucune valeur.`
          : `${quoi[0]?.toUpperCase()}${quoi.slice(1)} : ${valeurEcrite(seul.valeur)}.`,
        ...phraseDesComparaisons(lus),
        comment,
        ...partiel,
      ],
      source,
      identifiers,
      lue,
    );
  }
  const montres = resultats.slice(0, LIGNES_PAR_PAGE);
  return rendu(
    [
      `${quoi[0]?.toUpperCase()}${quoi.slice(1)} : ${nombre(resultats.length)} groupe${resultats.length > 1 ? "s" : ""}${resultats.length > montres.length ? `, les ${montres.length} plus grands ci-dessous` : ""}.`,
      ...phraseDesComparaisons(lus),
      comment,
      ...partiel,
      "",
      `| ${cellule(groupe)} | ${NOMS_DES_CALCULS[calcul]} |`,
      "| --- | --- |",
      ...montres.map((r) => `| ${r.cle} | ${valeurEcrite(r.valeur)} |`),
    ],
    source,
    identifiers,
    lue,
  );
}

// --- Les fichiers hors tableau (#877, spec 29 §3) -----------------------------------------------

/** Les formats lus comme du texte : leurs octets doivent en être, sans octet nul. */
const FORMATS_TEXTE: ReadonlySet<string> = new Set([
  "json",
  "geojson",
  "jsonld",
  "ndjson",
  "csv",
  "tsv",
  "txt",
  "xml",
  "md",
  "yaml",
  "yml",
]);

/** Les types annoncés lus comme du texte. */
const MIME_TEXTE =
  /^(?:text\/(?:plain|csv|tab-separated-values|markdown|xml)|application\/(?:json|geo\+json|ld\+json|x-ndjson|xml|yaml|x-yaml))$/;

/** Ce que read_file rend du texte d'un fichier, au plus : la référence et la partie structurée suivent. */
const TEXTE_DU_FICHIER_MAX = MAX_RESULT_CHARS - 4_000;

/** Les entrées d'une archive ZIP au plus, et celles dont le nom est rendu. */
const ZIP_ENTREES_MAX = 10_000;
const ZIP_NOMS_RENDUS = 100;

/**
 * L'adresse d'un fichier hébergé, reprise sur l'hôte des fichiers de ce déploiement : https, sans
 * identifiants, sous `/resources/`, sans requête ni fragment. Null pour toute autre adresse, que la
 * fiche ait été écrite par erreur ou par malveillance.
 */
function adresseDuFichier(
  hotes: HotesDonneesOuvertes,
  brute: string | undefined,
): URL | null {
  if (!brute) return null;
  let lue: URL;
  try {
    lue = new URL(brute);
  } catch {
    return null;
  }
  if (
    lue.protocol !== "https:" ||
    lue.origin !== hotes.fichiers ||
    lue.username ||
    lue.password ||
    !lue.pathname.startsWith("/resources/")
  )
    return null;
  return new URL(lue.pathname, hotes.fichiers);
}

/** Le nom du fichier pour une phrase, et l'extension qui le classe. */
function nomDuFichier(f: Fichier): string {
  return f.titre ?? f.rid;
}

/** Le texte d'un fichier, ou la phrase qui dit pourquoi il n'a pas été lu. */
async function texteDuFichier(
  f: Fichier,
  octets: Uint8Array,
  lecteur: string | undefined,
): Promise<{ ok: true; lignes: string[] } | { ok: false; raison: string }> {
  const nom = nomDuFichier(f);
  const format = f.format?.toLowerCase();
  if (hasPdfSignature(octets)) {
    const lu = await extractPdfText(octets, {
      maxCharacters: TEXTE_DU_FICHIER_MAX,
      ...(lecteur ? { reader: lecteur } : {}),
    });
    if (!lu.ok) return { ok: false, raison: pdfFileRefusal(lu.reason, nom) };
    const { text, pages } = lu.value;
    const note = pdfCutNote(lu.value, {
      maxCharacters: TEXTE_DU_FICHIER_MAX,
    });
    return {
      ok: true,
      lignes: [
        `(PDF, ${pages} page${pages > 1 ? "s" : ""})`,
        "",
        text,
        ...(note ? ["", note] : []),
      ],
    };
  }
  // Un fichier composite : un ancien format binaire, ou un document Office protégé par un mot de
  // passe (#1555), que son répertoire distingue.
  if (hasCompoundFileSignature(octets))
    return {
      ok: false,
      raison: officeFileRefusal(compoundFileRefusal(octets), nom),
    };
  if (hasZipSignature(octets)) {
    if (claimsToBeOffice(f.mime, `fichier.${format ?? ""}`)) {
      const lu = await extractOfficeText(octets, {
        maxCharacters: TEXTE_DU_FICHIER_MAX,
        ...(lecteur ? { reader: lecteur } : {}),
      });
      if (!lu.ok)
        return { ok: false, raison: officeFileRefusal(lu.reason, nom) };
      const note = officeCutNote(lu.value, {
        maxCharacters: TEXTE_DU_FICHIER_MAX,
      });
      return {
        ok: true,
        lignes: [lu.value.text, ...(note ? ["", note] : [])],
      };
    }
    // Une archive n'est pas décompressée : comme une pièce jointe, qu'Escouade ne lit pas, elle est
    // seulement décrite, par les noms de son répertoire central.
    let noms: readonly string[];
    try {
      noms = openZip(octets, {
        maxEntries: ZIP_ENTREES_MAX,
        maxEntryBytes: 0,
        maxTotalBytes: 0,
      }).names;
    } catch (error) {
      // Seul le répertoire central est lu : une entrée chiffrée ne lève qu'à sa lecture, jamais ici.
      return {
        ok: false,
        raison:
          error instanceof ZipRefusal && error.reason === "too-large"
            ? `L'archive « ${nom} » compte plus de ${ENTIER.format(ZIP_ENTREES_MAX)} fichiers : rien n'en a été lu.`
            : `L'archive « ${nom} » est endommagée ou mal formée : rien n'en a été lu.`,
      };
    }
    const rendus = noms
      .slice(0, ZIP_NOMS_RENDUS)
      .map((n) => `- ${ligne(n, 200) ?? "(nom illisible)"}`);
    const reste = noms.length - rendus.length;
    return {
      ok: true,
      lignes: [
        `(Archive ZIP de ${ENTIER.format(noms.length)} fichier${noms.length > 1 ? "s" : ""}. Escouade ne la décompresse pas : voici les noms qu'elle contient.)`,
        "",
        ...rendus,
        ...(reste > 0 ? [`… et ${ENTIER.format(reste)} autres.`] : []),
      ],
    };
  }
  const enTexte =
    (format !== undefined && FORMATS_TEXTE.has(format)) ||
    MIME_TEXTE.test((f.mime ?? "").toLowerCase());
  if (!enTexte)
    return {
      ok: false,
      raison: `Le fichier « ${nom} »${f.format ? ` (${f.format})` : ""} n'est ni un PDF, ni un document, un classeur ou une présentation (.docx, .odt, .xlsx, .ods, .pptx, .odp), ni une archive ZIP, ni un texte (JSON, CSV, XML…) : il n'a pas été lu.`,
    };
  if (octets.includes(0))
    return {
      ok: false,
      raison: `Le fichier « ${nom} » contient des octets nuls : ce n'est pas un texte en UTF-8 ni en Windows-1252 (c'est peut-être de l'UTF-16). Il n'a pas été lu.`,
    };
  const decode = decodeTextFile(octets);
  if (decode.kind === "legacy-office")
    return { ok: false, raison: officeFileRefusal("legacy", nom) };
  const texte = cleanText(decode.text);
  const coupe = texte.length > TEXTE_DU_FICHIER_MAX;
  return {
    ok: true,
    lignes: [
      coupe ? cutAtCodeUnits(texte, TEXTE_DU_FICHIER_MAX) : texte,
      ...(coupe
        ? [
            "",
            `[Fichier coupé : limite de ${ENTIER.format(TEXTE_DU_FICHIER_MAX)} caractères atteinte. La suite n'a pas été lue.]`,
          ]
        : []),
    ],
  };
}

/**
 * read_file : un fichier que data.gouv.fr héberge et que l'API tabulaire ne couvre pas (PDF,
 * document, JSON, ZIP…), lu comme une pièce jointe, sous les bornes du §1 : 2 Mo, 15 s.
 */
async function lireFichier(
  hotes: HotesDonneesOuvertes,
  args: Record<string, unknown>,
  arret: AbortSignal | undefined,
  lecteur?: string,
): Promise<McpCallResult> {
  const rid =
    typeof args.resource === "string" ? args.resource.trim().toLowerCase() : "";
  if (!RID.test(rid))
    return echec(
      "resource est l'identifiant d'un fichier (rid), que get_dataset liste : rien n'est parti.",
    );
  const f = await fichier(hotes, rid, arret);
  if (estUneLecture(f))
    return f.ok
      ? echec("Le fichier ne se lit pas.")
      : echecDeLecture(f, { resource: rid });
  const ids = { dataset: f.jeu.id, resource: f.rid };
  const nom = nomDuFichier(f);
  if (f.tableau)
    return echec(
      `Le fichier « ${nom} » est un tableau : l'interroger avec describe_table puis query_table.`,
      ids,
    );
  if (f.hebergement !== "file")
    return echec(
      f.hebergement === "remote"
        ? `Le fichier « ${nom} » n'est pas hébergé par data.gouv.fr : c'est un lien vers un autre site, qu'Escouade n'appelle pas. Il se consulte depuis la page du jeu, ${f.jeu.lien}.`
        : `La fiche du fichier « ${nom} » ne dit pas qu'il est hébergé par data.gouv.fr : il n'est pas lu. Il se consulte depuis la page du jeu, ${f.jeu.lien}.`,
      ids,
    );
  if (f.taille !== undefined && f.taille > MAX_OCTETS)
    return echec(
      `Le fichier « ${nom} » fait ${taille(f.taille) ?? "plus de 2 Mo"} : au-delà de 2 Mo, il n'est pas lu. Il se consulte sur la page du jeu, ${f.jeu.lien}.`,
      ids,
    );
  const adresse = adresseDuFichier(hotes, f.adresse);
  if (!adresse)
    return echec(
      `L'adresse du fichier « ${nom} » n'est pas sur l'hôte des fichiers de data.gouv.fr : rien n'est parti. Il se consulte depuis la page du jeu, ${f.jeu.lien}.`,
      ids,
    );
  const lu = await lireOctets(adresse, { arret });
  if (!lu.ok) return echecDeLecture(lu, ids);
  const texte = await texteDuFichier(f, lu.octets, lecteur);
  if (!texte.ok) return echec(texte.raison, ids);
  const tailleLue = taille(lu.octets.byteLength);
  return rendu(
    [
      `Fichier « ${nom} »${f.format ? ` (${f.format}${tailleLue ? `, ${tailleLue}` : ""})` : ""}, du jeu « ${f.jeu.titre} »`,
      ...texte.lignes,
    ],
    reference(f.jeu, f),
    ids,
    [sourceDuJeu(f.jeu, f)],
  );
}

// --- Les API ouvertes de l'État (partie 2, §5, #876) ------------------------------------------

/**
 * Les producteurs dont une API s'appelle : badgés « service public » ou « collectivité territoriale »
 * sur data.gouv.fr (question 4 de la spec 29, décision D15 de `docs/decisions.md`). Toutes les API
 * ouvertes ouvriraient des hôtes privés lus dans un catalogue que personne ne relit.
 */
const BADGES_APPELABLES: ReadonlySet<string> = new Set([
  "public-service",
  "local-authority",
]);

const HORODATAGE = new Intl.DateTimeFormat("fr-FR", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: "Europe/Paris",
});

const ACCEPT_API =
  "application/json, application/geo+json;q=0.9, text/csv;q=0.5, text/plain;q=0.5, */*;q=0.1";

const ACCEPT_DOC =
  "application/json, application/yaml;q=0.9, application/x-yaml;q=0.9, text/yaml;q=0.9, text/plain;q=0.5";

/** Ce qu'une réponse d'API peut être pour être lue : du JSON, du XML, du CSV ou du texte. */
const TYPE_TEXTE =
  /^(?:application\/(?:[a-z0-9.+-]*\+)?(?:json|xml)|application\/(?:x-)?ndjson|text\/(?:plain|csv|xml|tab-separated-values))$/;

type FicheApi = {
  id: string;
  titre: string;
  producteur: string;
  /** La fiche de l'API sur data.gouv.fr, composée ici sur l'hôte du site. */
  lien: string;
  /** L'adresse de base, relue dans la fiche et vérifiée (`adresseLueDansLaFiche`). */
  base: URL;
  documentation: unknown;
  limite: Limite | null;
  /** L'API à clé gratuite dont elle relève (#878), quand elle n'est pas ouverte sans clé. */
  cle: ApiACle | null;
  /**
   * La description OpenAPI déjà lue sur le portail pour trouver l'adresse de l'API (#878), et son
   * adresse : `get_api_doc` la reprend au lieu de la relire.
   */
  descriptionDuPortail: {
    adresse: URL;
    description: Record<string, unknown>;
  } | null;
};

function badgesDe(fiche: Record<string, unknown>): string[] {
  return liste(objet(fiche.organization).badges)
    .map((badge) => objet(badge).kind)
    .filter((kind): kind is string => typeof kind === "string");
}

/** Vrai pour une API de la recherche que `call_open_api` appellerait (le reste se vérifie à l'appel). */
function appelable(fiche: Record<string, unknown>): boolean {
  if (!badgesDe(fiche).some((badge) => BADGES_APPELABLES.has(badge)))
    return false;
  if (fiche.access_type === "open") return true;
  if (fiche.access_type !== "open_with_account") return false;
  const cle = apiACleDeLaFiche(fiche.base_api_url);
  return cle !== null && cleDe(cle) !== null;
}

/**
 * L'adresse d'une API de Météo-France que sa fiche ne donne pas (#878) : la fiche donne la page de
 * l'API sur le portail, et l'adresse se lit dans la description OpenAPI (`servers`), à l'adresse
 * exacte du portail que `./donnees-ouvertes-cles.ts` écrit. Seule est retenue une adresse que
 * `adresseLueDansLaFiche` accepte et qui est sous l'origine et le chemin de la clé.
 */
async function baseDuPortail(
  cle: ApiACle,
  documentation: unknown,
  arret: AbortSignal | undefined,
): Promise<
  | {
      ok: true;
      adresse: URL;
      documentation: URL;
      description: Record<string, unknown>;
    }
  | { ok: false; echec: Extract<Lecture, { ok: false }> }
> {
  const sur = `Sa fiche donne la page de l'API sur le portail de ${cle.nom}, pas son adresse`;
  const doc = documentationDuPortail(cle, documentation);
  if (!doc)
    return {
      ok: false,
      echec: {
        ok: false,
        raison: `${sur}, et sa documentation n'est pas à une adresse du portail qu'Escouade lise.`,
      },
    };
  const reponse = await lireAupresDeLApi(doc, ACCEPT_DOC, {
    arret,
    limite: null,
  });
  if (!reponse.ok)
    return {
      ok: false,
      echec: { ...reponse, raison: `${sur}. ${reponse.raison}` },
    };
  const decode = decodeTextFile(reponse.octets);
  const spec =
    reponse.statut < 400 && decode.kind === "text"
      ? documentationLue(decode.text)
      : null;
  for (const serveur of liste(spec?.servers)) {
    const lue = adresseLueDansLaFiche(objet(serveur).url);
    if (spec && lue.ok && sousLaCle(cle, lue.adresse))
      return {
        ok: true,
        adresse: lue.adresse,
        documentation: doc,
        description: spec,
      };
  }
  return {
    ok: false,
    echec: {
      ok: false,
      raison: `${sur}, et sa documentation ne donne aucune adresse en https sous ${cle.origine}${cle.prefixe}.`,
    },
  };
}

/**
 * La fiche d'une API, relue dans le catalogue à chaque appel, et ce qui permet de l'appeler. Refusée,
 * sans appel vers l'API : un identifiant qui ne se lit pas, une API retirée, archivée ou privée, une
 * API qui n'est ni ouverte sans clé, ni l'une des API à clé gratuite dont l'exploitant a posé la clé
 * (#878), un producteur qui n'est badgé ni « service public » ni « collectivité territoriale » (ou un
 * compte personnel), une adresse de base que `adresseLueDansLaFiche` refuse, et, pour une API à clé,
 * une adresse hors de l'origine et du chemin de sa clé.
 */
async function ficheDeLApi(
  hotes: HotesDonneesOuvertes,
  args: Record<string, unknown>,
  arret: AbortSignal | undefined,
): Promise<
  { ok: true; fiche: FicheApi } | { ok: false; refus: McpCallResult }
> {
  const id =
    typeof args.api === "string" ? idSur(args.api.trim(), ID_JEU) : undefined;
  if (!id)
    return {
      ok: false,
      refus: echec(
        "api est l'identifiant d'une API du catalogue (24 caractères hexadécimaux), tel que search_apis le donne : rien n'est parti.",
      ),
    };
  const ids = { apis: [id] };
  const lu = await lireJson(new URL(`/api/1/dataservices/${id}/`, hotes.site), {
    arret,
  });
  if (!lu.ok) return { ok: false, refus: echecDeLecture(lu, ids) };
  const a = objet(lu.corps);
  if (idSur(a.id, ID_JEU) !== id)
    return {
      ok: false,
      refus: echec(
        "La fiche de cette API ne se lit pas : rien n'est parti.",
        ids,
      ),
    };
  const titre = ligne(a.title, 200) ?? "API sans titre";
  const lien = `${hotes.site}/dataservices/${idSur(a.slug, SLUG) ?? id}`;
  const nommee = `L'API « ${titre} » (${lien})`;
  const refus = (phrase: string) => ({
    ok: false as const,
    refus: echec(`${nommee} ${phrase}`, ids),
  });
  if (a.deleted_at || a.archived_at || a.private === true)
    return refus(
      "est retirée, archivée ou privée sur data.gouv.fr : Escouade ne l'appelle pas.",
    );
  let cle: ApiACle | null = null;
  if (a.access_type !== "open") {
    if (a.access_type === "restricted") {
      const demande = adresseAffichee(a.authorization_request_url);
      return refus(
        `demande une habilitation : Escouade ne l'appelle pas${demande ? `. Elle se demande sur ${demande}` : ""}.`,
      );
    }
    if (a.access_type !== "open_with_account")
      return refus(
        "n'est pas dite ouverte sans clé dans le catalogue : Escouade ne l'appelle pas.",
      );
    cle = apiACleDeLaFiche(a.base_api_url);
    if (!cle)
      return refus(
        "demande une clé, même gratuite, qu'Escouade n'a pas : elle n'en a que pour Sirene de l'INSEE et Météo-France, et ne l'appelle pas.",
      );
    if (!cleDe(cle))
      return refus(
        `demande la clé de ${cle.nom}, que l'exploitant n'a pas posée (${cle.variable}) : Escouade ne l'appelle pas.`,
      );
  }
  if (!badgesDe(a).some((badge) => BADGES_APPELABLES.has(badge)))
    return refus(
      "est publiée par un producteur que data.gouv.fr ne badge ni « service public » ni « collectivité territoriale » : Escouade ne l'appelle pas. Elle se consulte depuis sa fiche.",
    );
  let base: URL;
  let descriptionDuPortail: FicheApi["descriptionDuPortail"] = null;
  if (cle && surLePortail(cle, a.base_api_url)) {
    const lue = await baseDuPortail(cle, a.machine_documentation_url, arret);
    if (!lue.ok) return { ok: false, refus: echecDeLecture(lue.echec, ids) };
    base = lue.adresse;
    descriptionDuPortail = {
      adresse: lue.documentation,
      description: lue.description,
    };
  } else {
    const lue = adresseLueDansLaFiche(a.base_api_url);
    if (!lue.ok) return refus(`n'est pas appelée. ${lue.raison}`);
    base = lue.adresse;
  }
  if (cle && !sousLaCle(cle, base))
    return refus(
      `n'est pas appelée : son adresse n'est pas celle de ${cle.nom}, seule à recevoir la clé de l'exploitant.`,
    );
  return {
    ok: true,
    fiche: {
      id,
      titre,
      producteur: producteurDe(a),
      lien,
      base,
      documentation: a.machine_documentation_url,
      limite: limiteLue(a.rate_limiting),
      cle,
      descriptionDuPortail,
    },
  };
}

function sourceDeLApi(f: FicheApi): SourceLue {
  return { lien: f.lien, titre: f.titre, producteur: f.producteur };
}

/** L'heure d'un appel, en français et à l'heure de Paris. */
function horodatage(): string {
  return `${HORODATAGE.format(new Date())} (heure de Paris)`;
}

const CHAMPS_DU_RESUME_MAX = 20;
const VALEUR_DU_RESUME_MAX = 100;

/** Une liste de `n` éléments, en français. */
function listeDe(n: number): string {
  return `une liste de ${nombre(n)} élément${n > 1 ? "s" : ""}`;
}

/**
 * Ce qu'une réponse coupée perd, lu dans la réponse entière (#1753) : sa taille ; pour une liste,
 * son nombre d'éléments ; pour un objet, ses champs simples de premier niveau et la taille de ses
 * listes. Plusieurs API écrivent leur pagination à la fin (`total_results` de la recherche
 * d'entreprises), et l'API Géo n'en a pas : sans cela, le modèle ne compte que ce qui tient ici.
 * Rien d'autre qu'une taille pour une réponse qui n'est pas du JSON.
 */
function ceQuiEstCoupe(texte: string): string[] {
  const lignes = [
    `La réponse entière fait ${nombre(texte.length)} caractères ; moins de ${nombre(MAX_RESULT_CHARS)} tiennent ici.`,
  ];
  let lue: unknown;
  try {
    lue = JSON.parse(texte);
  } catch {
    return lignes;
  }
  if (Array.isArray(lue)) {
    lignes.push(
      `La réponse entière est ${listeDe(lue.length)} : ne pas compter ceux qui sont lus ici comme le tout.`,
    );
    return lignes;
  }
  if (lue === null || typeof lue !== "object") return lignes;
  const simples: string[] = [];
  const listes: string[] = [];
  for (const [nom, valeur] of Object.entries(lue)) {
    const cle = ligne(nom, 60);
    if (!cle) continue;
    if (Array.isArray(valeur)) {
      if (listes.length < CHAMPS_DU_RESUME_MAX)
        listes.push(`${cle} : ${listeDe(valeur.length)}.`);
      continue;
    }
    if (
      valeur !== null &&
      typeof valeur !== "number" &&
      typeof valeur !== "boolean" &&
      typeof valeur !== "string"
    )
      continue;
    // Un texte passe par le filtre de `ligne` (U+202E, U+200B, U+2028… retirés), sans être coupé.
    const ecrite = JSON.stringify(
      typeof valeur === "string"
        ? (ligne(valeur, Number.MAX_SAFE_INTEGER) ?? "")
        : valeur,
    );
    if (ecrite.length > VALEUR_DU_RESUME_MAX) continue;
    if (simples.length < CHAMPS_DU_RESUME_MAX)
      simples.push(`${cle} : ${ecrite}`);
  }
  if (simples.length > 0)
    lignes.push(
      `Ses champs de premier niveau, lus dans la réponse entière : ${simples.join(" ; ")}.`,
    );
  lignes.push(...listes);
  return lignes;
}

async function appelerApi(
  hotes: HotesDonneesOuvertes,
  args: Record<string, unknown>,
  arret: AbortSignal | undefined,
): Promise<McpCallResult> {
  const chemin = cheminLu(args.path);
  if (chemin === null)
    return echec(
      `path est un chemin sous l'adresse de l'API : il commence par /, sans .. ni //, sans ? ni #, sans point ni barre encodés, ${CHEMIN_MAX} caractères au plus. Les paramètres de requête vont dans query. Rien n'est parti.`,
    );
  const requete = requeteLue(args.query);
  if (requete === null)
    return echec(
      `query est un objet de ${PARAMETRES_MAX} paramètres au plus : chaque nom en lettres, chiffres, _ . - [ ], chaque valeur un texte, un nombre ou un booléen de ${VALEUR_DE_PARAMETRE_MAX} caractères au plus, ou une liste de 10 de ces valeurs. Rien n'est parti.`,
    );
  const lue = await ficheDeLApi(hotes, args, arret);
  if (!lue.ok) return lue.refus;
  const f = lue.fiche;
  const ids = { apis: [f.id] };
  const adresse = adresseDansLApi(f.base, chemin, requete);
  if (!adresse)
    return echec(
      `Le chemin et les paramètres sortent de l'adresse de l'API, ou la font dépasser ${ADRESSE_MAX} caractères : rien n'est parti.`,
      ids,
    );
  let cle: CleJointe | undefined;
  if (f.cle) {
    const entetes = enteteDeCle(f.cle, adresse);
    if (!entetes)
      return echec(
        `La clé de ${f.cle.nom} ne part que sous ${f.cle.origine}${f.cle.prefixe}, et seulement quand l'exploitant l'a posée (${f.cle.variable}) : rien n'est parti.`,
        ids,
      );
    cle = { entetes, variable: f.cle.variable };
  }
  const reponse = await lireAupresDeLApi(adresse, ACCEPT_API, {
    arret,
    limite: f.limite,
    cle,
  });
  if (!reponse.ok) return echecDeLecture(reponse, ids);
  const type = reponse.type.split(";")[0]?.trim() ?? "";
  if (!TYPE_TEXTE.test(type))
    return echec(
      `L'API a répondu par un contenu ${type ? `de type ${ligne(type, 80)}` : "sans type"}, qui n'est ni du JSON, ni du XML, ni du CSV, ni du texte : il n'a pas été lu.`,
      ids,
    );
  const decode = decodeTextFile(reponse.octets);
  if (decode.kind !== "text")
    return echec(
      "La réponse de l'API ne se lit pas comme un texte : elle n'a pas été lue.",
      ids,
    );
  const brut = cleanText(decode.text);
  const texte = cle ? sansLesCles(brut, cle.entetes) : brut;
  const masquee =
    texte === brut ? "" : ", la clé de l'exploitant qu'elle reprenait masquée";
  const tete =
    reponse.statut >= 400
      ? `L'API « ${f.titre} » refuse la demande (${reponse.statut}). Sa réponse, telle quelle${masquee} :`
      : `Réponse de l'API « ${f.titre} » (${reponse.statut}), telle quelle${masquee} :`;
  const longue =
    texte.length > TEXTE_DU_FICHIER_MAX
      ? [
          "Elle est longue : seul son début tient ici. Demander moins, avec les paramètres de pagination ou de filtre de l'API (get_api_doc).",
          ...ceQuiEstCoupe(texte).map((l) =>
            cle ? sansLesCles(l, cle.entetes) : l,
          ),
        ]
      : [];
  return rendu(
    [tete, ...longue, "", texte || "(réponse vide)"],
    `Source : API « ${f.titre} », ${f.producteur}, appelée le ${horodatage()} — ${adresse.href}\nFiche de l'API : ${f.lien}`,
    ids,
    [sourceDeLApi(f)],
  );
}

const METHODES_HTTP: ReadonlySet<string> = new Set([
  "get",
  "put",
  "post",
  "delete",
  "options",
  "head",
  "patch",
  "trace",
]);
const DOC_CHEMINS_MAX = 80;
const DOC_PARAMETRES_MAX = 25;

/** Une description OpenAPI (3) ou Swagger (2), en JSON ou en YAML, ou `null`. */
function documentationLue(texte: string): Record<string, unknown> | null {
  let lue: unknown;
  try {
    lue = JSON.parse(texte);
  } catch {
    try {
      // Bun.YAML refuse un document qui démultiplie ses alias (« Excessive aliasing », mesuré le 14/12).
      lue = Bun.YAML.parse(texte);
    } catch {
      return null;
    }
  }
  const spec = objet(lue);
  if (typeof spec.openapi !== "string" && typeof spec.swagger !== "string")
    return null;
  if (Object.keys(objet(spec.paths)).length === 0) return null;
  return spec;
}

/** Un paramètre, sa référence suivie un niveau dans la même description (`#/components/parameters/…`). */
function parametreResolu(
  spec: Record<string, unknown>,
  brut: unknown,
): Record<string, unknown> {
  const p = objet(brut);
  if (typeof p.$ref !== "string") return p;
  const morceaux = p.$ref
    .split("/")
    .map((morceau) => morceau.replaceAll("~1", "/").replaceAll("~0", "~"));
  const nom = morceaux.at(-1) ?? "";
  if (p.$ref.startsWith("#/components/parameters/"))
    return objet(objet(objet(spec.components).parameters)[nom]);
  if (p.$ref.startsWith("#/parameters/"))
    return objet(objet(spec.parameters)[nom]);
  return {};
}

/** Le résumé de la description : les chemins en GET et leurs paramètres ; le reste compté. */
function resumeOpenApi(
  spec: Record<string, unknown>,
  f: FicheApi,
  filtre: string,
): string[] {
  const info = objet(spec.info);
  const norme = ligne(spec.openapi ?? spec.swagger, 20);
  const version = ligne(info.version, 40);
  const lignes = [
    `Documentation de l'API « ${f.titre} » (${f.producteur})${norme ? `, OpenAPI ${norme}` : ""}${version ? `, version ${version}` : ""}.`,
    `Adresse de l'API : ${f.base.href}. Les chemins ci-dessous s'ajoutent à cette adresse : call_open_api prend l'identifiant de l'API (${f.id}), le chemin (path) et les paramètres de requête (query). Seules les opérations GET s'appellent, et un paramètre d'en-tête ou de corps ne se donne pas.`,
  ];
  const description = ligne(info.description, 500);
  if (description) lignes.push(description);
  let rendus = 0;
  let reste = 0;
  let autres = 0;
  for (const [chemin, brut] of Object.entries(objet(spec.paths))) {
    if (!chemin.startsWith("/")) continue;
    const operations = objet(brut);
    for (const methode of Object.keys(operations))
      if (methode !== "get" && METHODES_HTTP.has(methode)) autres++;
    if (!operations.get || typeof operations.get !== "object") continue;
    if (filtre && !chemin.startsWith(filtre)) continue;
    if (rendus >= DOC_CHEMINS_MAX) {
      reste++;
      continue;
    }
    rendus++;
    const op = objet(operations.get);
    const resume = ligne(op.summary, 200) ?? ligne(op.description, 200);
    lignes.push("", `GET ${ligne(chemin, 300)}${resume ? ` — ${resume}` : ""}`);
    const parametres = [
      ...liste(operations.parameters),
      ...liste(op.parameters),
    ]
      .map((p) => parametreResolu(spec, p))
      .filter((p) => ligne(p.name, 80) !== undefined);
    for (const p of parametres.slice(0, DOC_PARAMETRES_MAX)) {
      const type = ligne(objet(p.schema).type ?? p.type, 30);
      const description = ligne(p.description, 160);
      lignes.push(
        `- ${ligne(p.name, 80)} (${ligne(p.in, 20) ?? "?"}${type ? `, ${type}` : ""}${p.required === true ? ", requis" : ""})${description ? ` : ${description}` : ""}`,
      );
    }
    if (parametres.length > DOC_PARAMETRES_MAX)
      lignes.push(
        `- et ${parametres.length - DOC_PARAMETRES_MAX} autres paramètres.`,
      );
  }
  if (rendus === 0)
    lignes.push(
      "",
      filtre
        ? "Aucune opération GET sous ce préfixe."
        : "Aucune opération GET n'est décrite.",
    );
  if (reste > 0)
    lignes.push(
      "",
      `${nombre(reste)} autres chemins en GET ne sont pas listés : demander ceux d'un préfixe avec path_prefix.`,
    );
  if (autres > 0)
    lignes.push(
      "",
      `${nombre(autres)} opérations autres que GET ne sont pas listées : Escouade ne les appelle pas.`,
    );
  return lignes;
}

async function documenterApi(
  hotes: HotesDonneesOuvertes,
  args: Record<string, unknown>,
  arret: AbortSignal | undefined,
): Promise<McpCallResult> {
  const filtre = cheminLu(args.path_prefix);
  if (filtre === null)
    return echec(
      "path_prefix est un début de chemin, qui commence par / : rien n'est parti.",
    );
  const lue = await ficheDeLApi(hotes, args, arret);
  if (!lue.ok) return lue.refus;
  const f = lue.fiche;
  const ids = { apis: [f.id] };
  if (f.descriptionDuPortail)
    return documentationRendue(
      f,
      f.descriptionDuPortail.description,
      f.descriptionDuPortail.adresse,
      filtre,
    );
  const doc = adresseLueDansLaFiche(f.documentation);
  if (!doc.ok)
    return echec(
      `L'API « ${f.titre} » n'a pas de description OpenAPI qu'Escouade lise. ${doc.raison} Sa documentation se consulte depuis sa fiche, ${f.lien}.`,
      ids,
    );
  const reponse = await lireAupresDeLApi(doc.adresse, ACCEPT_DOC, {
    arret,
    limite: null,
  });
  if (!reponse.ok) return echecDeLecture(reponse, ids);
  const decode = decodeTextFile(reponse.octets);
  const spec =
    reponse.statut < 400 &&
    !reponse.type.startsWith("text/html") &&
    decode.kind === "text"
      ? documentationLue(decode.text)
      : null;
  if (!spec)
    return echec(
      `La documentation de l'API « ${f.titre} » n'est pas une description OpenAPI lisible (JSON ou YAML) : elle n'a pas été lue. Elle se consulte depuis sa fiche, ${f.lien}.`,
      ids,
    );
  return documentationRendue(f, spec, doc.adresse, filtre);
}

function documentationRendue(
  f: FicheApi,
  spec: Record<string, unknown>,
  adresse: URL,
  filtre: string,
): McpCallResult {
  return rendu(
    resumeOpenApi(spec, f, filtre),
    `Source : documentation de l'API « ${f.titre} », ${f.producteur}, lue le ${horodatage()} — ${adresse.href}\nFiche de l'API : ${f.lien}`,
    { apis: [f.id] },
    [sourceDeLApi(f)],
  );
}

// --- L'appel ------------------------------------------------------------------------------------

type Connection = {
  url: string;
  /** L'arrêt du tour (`arret-des-appels.ts`). */
  signal?: AbortSignal;
  /** La personne de l'appel : la voie de ses lectures de PDF et de documents (#877). */
  actorId?: string;
};

const OUTILS: Readonly<
  Record<
    string,
    (
      hotes: HotesDonneesOuvertes,
      args: Record<string, unknown>,
      arret: AbortSignal | undefined,
      lecteur?: string,
    ) => Promise<McpCallResult>
  >
> = Object.freeze({
  [OUTILS_DONNEES_OUVERTES.chercherJeux]: chercherJeux,
  [OUTILS_DONNEES_OUVERTES.lireJeu]: lireJeu,
  [OUTILS_DONNEES_OUVERTES.chercherProducteurs]: chercherProducteurs,
  [OUTILS_DONNEES_OUVERTES.chercherApi]: chercherApi,
  [OUTILS_DONNEES_OUVERTES.lireTableau]: lireTableau,
  [OUTILS_DONNEES_OUVERTES.lireFichier]: lireFichier,
  [OUTILS_DONNEES_OUVERTES.decrireTableau]: decrireTableau,
  [OUTILS_DONNEES_OUVERTES.compterTableau]: compterTableau,
  [OUTILS_DONNEES_OUVERTES.appelerApi]: appelerApi,
  [OUTILS_DONNEES_OUVERTES.documenterApi]: documenterApi,
});

/**
 * Un appel d'outil.
 *
 * De `connection`, seul l'arrêt du tour est lu : ni son adresse (`builtin://donnees-ouvertes`, jamais
 * composée), ni la personne, le collègue IA ou la conversation (rien de tout cela ne part). Le droit
 * d'appeler a été décidé avant ce module, comme pour tout connecteur ; l'ouverture par l'exploitant
 * (`OPENBOT_PUBLIC_SOURCES`) aussi, par `closedEntryRefusal`.
 */
export async function callTool(
  connection: Connection,
  toolName: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  const outil = Object.hasOwn(OUTILS, toolName) ? OUTILS[toolName] : undefined;
  if (!outil) return echec(`Données ouvertes n'a pas d'outil ${toolName}.`);
  const hotes = hotesDonneesOuvertes();
  return await avecArret(connection.signal, FOURNISSEUR, true, () =>
    outil(hotes, args ?? {}, connection.signal, connection.actorId),
  );
}
