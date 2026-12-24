// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { createHash } from "node:crypto";
import {
  ACCEPTED_PDF_MIME,
  MAX_EXTRACTED_CHARACTERS,
  MAX_OFFICE_BYTES,
  MAX_PDF_BYTES,
  mediaTypeOf,
  SRT_MIME,
} from "@openbot/shared/attachments";
import { de } from "@openbot/shared/elision";
import {
  DEPOT_A_VERIFIER,
  DEPOT_CONTREDIT,
  MAX_DEPOT_OCTETS,
  REFUS_DEPOT,
  REFUS_DEPOT_AVANT_CARTE,
  REFUS_STOCKAGE,
} from "@openbot/shared/lasuite-drive";
import { productName } from "@openbot/shared/product-name";
import { APPROVAL_PREVIEW_CHARS, shownWhole } from "../approvals/types";
import { NOT_IN_TEXT } from "../channels/attachment-mime";
import { noteDesReperesLus } from "../channels/reperes-transcription";
import {
  type ContenuSource,
  type SourceLue,
  sourceLue,
} from "../documents/copie-modifiee";
import {
  type DroitsSource,
  droitsFichiers,
  droitsIllisibles,
} from "../documents/droits-source";
import {
  claimsToBeOfficeText,
  officeToolResult,
  officeWithoutReader,
  SHEET_START_PROPERTIES,
  sheetStartArgument,
  sheetStartRefusal,
  textStartArgument,
} from "../documents/office-result";
import {
  claimsToBeLegacyOffice,
  claimsToBeOffice,
  claimsToBeSpreadsheet,
  officeFileRefusal,
} from "../documents/office-text";
import {
  pdfPartResult,
  TEXT_OR_PDF_START_PROPERTIES,
  textOrPdfStartRefusal,
} from "../documents/pdf-part";
import {
  cleanText,
  extractPdfText,
  pdfFileRefusal,
  surUneLigne,
} from "../documents/pdf-text";
import { avecArret, delaiOuArret, phraseAppelArrete } from "./arret-des-appels";
import { laSuiteDriveFor } from "./catalogue";
import { attendreAvantDeReessayer } from "./delai-annonce";
import {
  MAX_COMPUTER_FILE_BYTES,
  type SaveFileToComputer,
  saveDownloadedFile,
} from "./fichier-ordinateur";
import { asResult, isTextual } from "./google-drive-rest";
import { storageUrlAdmitted } from "./lasuite";
import {
  documentIdSegment,
  guillemetsRetires,
  jsonWithin,
  laSuiteErrorDetail,
  lectureARedemander,
  lectureIndisponible,
  rechercheDUnSeulTenant,
  titreCherche,
} from "./lasuite-docs";
import {
  markdownLine,
  markdownLinkTitle,
  markdownText,
  messageDuReseau,
  reseauDit,
  sansEchappementMarkdown,
} from "./markdown-link";
import { MAX_RESULT_CHARS, type McpCallResult, type McpTool } from "./mcp";
import {
  MAX_START_LINE,
  readLines,
  START_LINE_SCHEMA,
  startLineOf,
  type TextLines,
  textFileUnderExcelType,
  textLinesNote,
} from "./text-lines";
import type { AccountOfAnswer } from "./transport";

/**
 * Escouade (#76) : Fichiers (Drive, La Suite numérique) par son API externe, le serveur d'outils du
 * connecteur, dans le processus.
 *
 * Même contrat et même modèle que `lasuite-docs.ts` : chaque appel part avec le jeton d'accès de la
 * personne qui demande, que Fichiers fait vérifier par le fournisseur d'identité (introspection) ; un
 * appel ne voit que ce qu'elle voit. Vérifié dans le code de Drive v1.1.1 (`core/api/viewsets.py`,
 * `core/external_api/`).
 *
 * LIRE UN FICHIER. L'action `download` de l'API externe ne rend pas le contenu : c'est une
 * redirection (302) vers `{MEDIA_BASE_URL}/media/item/<id>/<nom>`, la même adresse que le champ `url`
 * d'un élément. Cette adresse est gardée par le proxy de Fichiers, qui demande à Drive si la requête a
 * le droit de lire (`media-auth`) ; dans la configuration livrée par Drive, cette question va à l'API
 * du navigateur, qui ne lit que le cookie de session : un jeton y est anonyme, et refusé. L'exploitant
 * de Fichiers ouvre donc la lecture en deux réglages (`docs/guide/administrateurs.md`) : l'action
 * `media_auth` dans `EXTERNAL_API`, et une route du proxy qui envoie à l'API externe la question des
 * requêtes qui portent un jeton. Sans eux, `read_file` dit pourquoi il n'a rien lu. Le jeton ne part
 * que vers cette adresse, sur l'origine de Fichiers, au chemin du fichier demandé ; le proxy le
 * remplace par la signature du stockage objet avant d'aller y chercher le fichier.
 *
 * DÉPOSER UN FICHIER. Trois requêtes, toutes après la validation de la personne : Fichiers réserve
 * l'élément et rend une adresse pré-signée (une minute par défaut), le contenu y part, puis Fichiers
 * est prévenu que l'envoi est fini (`upload-ended`) et analyse le fichier. L'adresse pré-signée est
 * chez le stockage objet de l'exploitant : un second hôte de sortie, que l'exploitant nomme dans
 * `LASUITE_DRIVE_STORAGE_URL`. Une adresse ailleurs n'est pas appelée, et le jeton n'y va jamais.
 *
 * CE QUE CE MODULE NE FAIT PAS, ET C'EST VOULU :
 * - aucun partage : ni accès, ni invitation, ni lien (`item_access`, `item_invitation`,
 *   `batch_share`, `link_configuration`) ;
 * - aucune modification, suppression, déplacement, duplication ni renommage d'un élément existant ;
 * - aucune création de dossier ;
 * - aucune requête libre : les chemins sont écrits ici, les identifiants venus du modèle sont des
 *   UUID vérifiés, et aucune adresse de page suivante n'est suivie ;
 * - aucune autre adresse que l'API de la configuration, la route du fichier lu sur la même origine,
 *   et le stockage objet configuré pour un dépôt. Aucune redirection n'est suivie.
 *
 * La seule écriture dans Fichiers, `upload_file`, est soumise à la personne à chaque fois (`alwaysAsk` de
 * l'entrée). Descriptions et résultats en anglais, pour le modèle, comme les autres connecteurs.
 * Chaque résultat porte les identifiants touchés (`identifiers`), que le registre garde à la place du
 * contenu.
 */

/** Assez long pour un fichier de quelques mégaoctets, assez court pour ne pas tenir un tour ouvert. */
const REQUEST_TIMEOUT_MS = 30_000;

/** Combien d'éléments une liste rend. */
const PAGE_SIZE = 25;
// #1081 : au plus cinq pages du service et cent éléments par parcours, même si
// une réponse contient une très longue liste ou annonce une suite sans fin.
const MAX_LIST_PAGES = 5;
const MAX_LIST_ITEMS = 100;
const CURSOR_SCHEMA = {
  type: "string",
  description:
    "To continue a partial list, copy its cursor and repeat the same arguments. Never infer absence from a partial list.",
};

/** Le plus long JSON lu de Fichiers, et le plus long corps d'erreur : comme pour Docs. */
const MAX_DRIVE_RESPONSE_CHARS = 2_000_000;

/** Le plus gros fichier déposé, en octets UTF-8 (`MAX_DEPOT_OCTETS`, partagé avec l'app, #1606). */
export const MAX_UPLOAD_BYTES = MAX_DEPOT_OCTETS;

/** Le plus long nom de fichier : Fichiers garde 255 caractères de titre. */
export const MAX_FILENAME_LENGTH = 255;

/**
 * Les extensions qu'un dépôt peut porter, et le type annoncé au stockage objet. Des textes, que
 * Fichiers admet par défaut (`FILE_EXTENSIONS_ALLOWED`) et dont il reconnaît le type à l'analyse ; la
 * carte de validation les montre tels quels.
 */
export const UPLOAD_TYPES: Readonly<Record<string, string>> = Object.freeze({
  ".md": "text/markdown",
  ".txt": "text/plain",
  ".csv": "text/csv",
});

/**
 * La part d'un PDF rendue par un appel, pour tenir dans un résultat d'outil avec le nom et la note
 * des pages sans texte, comme pour Microsoft 365. Escouade (#1747) : ce n'est plus la fin de la
 * lecture ; le PDF se lit jusqu'à la limite d'une pièce jointe, et la note de coupe dit d'où
 * reprendre (`pdfPartResult`).
 */
const PDF_RESULT_CHARACTERS = MAX_RESULT_CHARS - 1_000;

const TOOLS: readonly McpTool[] = Object.freeze([
  {
    name: "search_files",
    description:
      "Search, by words in their name, the files and folders the person can open in Drive (Fichiers, La Suite numérique). Returns names, links, last update, and the fileId that read_file takes or the folderId that list_folder takes. Reads only.",
    inputSchema: {
      type: "object",
      properties: {
        cursor: CURSOR_SCHEMA,
        query: {
          type: "string",
          description:
            "Text that the names must contain as written, in one run of characters, case aside (at most 200 characters). One or two distinctive words find more than a whole name.",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "list_files",
    description:
      "List the top-level files and folders the person can open in Drive, most recently updated first, with names, links and their fileId or folderId. Use list_folder for what is inside a folder. Reads only.",
    inputSchema: { type: "object", properties: { cursor: CURSOR_SCHEMA } },
  },
  {
    name: "list_folder",
    description:
      "List the files and folders directly inside one Drive folder, with names, links and their fileId or folderId. Reads only.",
    inputSchema: {
      type: "object",
      properties: {
        cursor: CURSOR_SCHEMA,
        folderId: {
          type: "string",
          description: "The folder's id, from a search or a list.",
        },
      },
      required: ["folderId"],
    },
  },
  {
    name: "read_file",
    description:
      "Lit un fichier de Fichiers à partir de son fileId. Rend le nom, le type, la taille et les dates. Lit le texte brut, le Markdown, les CSV, le JSON, les PDF, les documents Word ou OpenDocument, les classeurs Excel ou OpenDocument et les présentations PowerPoint ou OpenDocument. Chaque valeur de classeur porte sa feuille et sa cellule ; une présentation se lit diapositive par diapositive, avec ses notes de l'orateur. Décrit les autres formats, dont les images. Pour un long fichier texte, la note indique la dernière ligne lue et l'appel qui lit la suite. Pour un grand classeur, la note de coupe donne la feuille et la cellule où reprendre, avec startSheet et startCell. Pour un long PDF, un long document ou une longue présentation, elle donne le caractère où reprendre, avec startCharacter.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: {
          type: "string",
          description:
            "Identifiant du fichier renvoyé par une recherche ou une liste.",
        },
        startLine: START_LINE_SCHEMA,
        ...SHEET_START_PROPERTIES,
        ...TEXT_OR_PDF_START_PROPERTIES,
      },
      required: ["fileId"],
    },
  },
  {
    name: "save_file_to_computer",
    description:
      "Copie le fichier original sur l'ordinateur du collègue IA. Rend le chemin, la taille et l'empreinte SHA-256.",
    inputSchema: {
      type: "object",
      properties: {
        fileId: { type: "string", description: "Identifiant du fichier." },
      },
      required: ["fileId"],
    },
  },
  {
    name: "upload_file",
    description: `Put a new text file in the person's Drive, in their name: a file name ending in .md, .txt or .csv, and its content, at the top level of their Drive or inside a folder. The person is always asked to approve this first, and reads the name and content on the approval card. At the top level, only the person can open the file until they share it in Drive. Inside a folder, everybody who can open the folder can open it at once, so all of it must fit on the card: at most ${APPROVAL_PREVIEW_CHARS} characters of content and nothing that looks like a password, a key or a token. At most ${MAX_UPLOAD_BYTES} bytes. If the requested folder is unavailable or unclear, the name already exists, or uniqueness is required and the check is incomplete, stop and ask the person. Never change the destination (including to the top level) or the name without their decision. It cannot change, move, share or delete any file.`,
    inputSchema: {
      type: "object",
      properties: {
        filename: {
          type: "string",
          description:
            "The file's name, with its extension: .md, .txt or .csv.",
        },
        content: {
          type: "string",
          description: "The file's content, as text.",
        },
        folderId: {
          type: "string",
          description:
            "The folderId of the destination folder. Omit only if the person chose the top level.",
        },
        restrictedAudience: {
          type: "boolean",
          description:
            "True when the person said that only specific people may read this file. Drive does not tell who can read a folder, so inside a folder the upload is refused before the approval card and the person checks the sharing in Drive; at the top level, only the person can open the file. Never name the people here. Set it to false only when the person says the folder's sharing has been checked, by them or by the folder's owner; never drop it on your own to get past a refusal.",
        },
      },
      required: ["filename", "content"],
    },
  },
]);

/**
 * `actorId` : la personne pour qui l'appel est fait, que le transport passe à chaque connecteur
 * (`plugin-store/calls.ts`). Il distingue les parcours de liste et les voies du lecteur de PDF.
 *
 * `signal` : Escouade (#379), l'arrêt du tour. Il coupe chaque lecture, celle d'avant la carte et le
 * téléchargement d'un fichier compris, jamais un dépôt une fois parti (`write`, voir `drive`) : voir
 * `arret-des-appels.ts`.
 */
type Connection = {
  url: string;
  token?: string;
  actorId?: string;
  /** Seulement pour restituer un reçu, jamais pour exécuter le dépôt (#1081). */
  answeredUpload?: { folderCheck: string | null; mayHaveUploaded: boolean };
  /**
   * Escouade (#2161) : cet appel de dépôt est validé et pas encore répondu. `folderCheck` est la ligne
   * que sa carte a montrée, ou null.
   */
  approvedUpload?: { folderCheck: string | null };
  saveFileToComputer?: SaveFileToComputer;
  signal?: AbortSignal;
  /**
   * Escouade (#1046) : une requête faite pour une écriture (un dépôt, une copie sur l'ordinateur), ou
   * une lecture d'avant la carte d'un dépôt. Elle garde sa phrase, sans « redemandez plus tard »
   * (`lectureIndisponible`, `lectureARedemander`) : un dépôt a pu aboutir, et rien ne doit dire de le
   * redemander avant de l'avoir vérifié.
   */
  pourUneEcriture?: true;
};
type Environment = Record<string, string | undefined>;

/** La liste est ce fichier : nul besoin d'un jeton pour la connaître. */
export const listNeedsCredential = false;

/** Ce fichier est la liste : chaque démarrage remet la copie enregistrée à jour. */
export const listIsThisCode = true;

export async function listTools(_connection: Connection): Promise<McpTool[]> {
  return TOOLS.map((tool) => ({ ...tool }));
}

/** Un résultat d'erreur, que le modèle lit. */
const failure = (message: string): McpCallResult => ({
  text: message,
  isError: true,
  truncated: false,
});

/**
 * Un refus que les relances ne rejouent jamais (`definitive`, voir `transient.ts`) : un fichier qui
 * ne se lit pas ne se lira pas mieux une seconde plus tard, et chaque essai le retéléchargerait.
 */
const refusal = (message: string): McpCallResult => ({
  ...failure(message),
  definitive: true,
});

/** Un texte non vide, ou null. */
function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * Un nom venu de Fichiers, que le modèle lit : la règle des champs d'une ligne (`surUneLigne`, donc
 * `cleanText`), celle du nom d'un fichier Microsoft 365 et des champs de la messagerie (#335). Elle
 * remplace une recopie de l'ancienne règle des noms de Microsoft 365 : NEL, U+2028 et U+2029
 * deviennent une espace comme CR et LF, un caractère de contrôle devient U+FFFD, et le trait
 * d'union conditionnel et les liants (ZWJ, ZWNJ) restent, comme dans le texte d'un fichier.
 */
function cleanName(value: unknown, fallback: string): string {
  const name = typeof value === "string" ? surUneLigne(value).trim() : "";
  return name || fallback;
}

/**
 * Un titre lisible dans un lien Markdown, sur une ligne, qui ne détourne pas le lien : la règle
 * partagée avec Docs ({@link markdownLinkTitle}, `surUneLigne` puis `markdownLinkText`, #346
 * point 7). Les noms y arrivent déjà par {@link cleanName} ; un titre qui n'y serait pas passé
 * n'écrirait pas pour autant de fausse ligne.
 */
const linkText = markdownLinkTitle;

/**
 * Le plus long corps d'une réponse d'erreur lu : son détail est coupé à 300 caractères, sans champ
 * d'adresse, par la règle partagée avec Docs ({@link laSuiteErrorDetail}, #367 point 3, #372).
 */
const MAX_DRIVE_ERROR_CHARS = 20_000;

/**
 * Escouade (#355) : le refus de la session du navigateur, pas celui du jeton. Avec un indexeur
 * (`SEARCH_INDEXER_*`, `FEATURES_INDEXED_SEARCH` vrai par défaut), la recherche de Fichiers v1.2.0
 * passe par `_indexed_search`, décoré par `refresh_oidc_access_token` de django-lasuite : il lit le
 * jeton OIDC gardé dans la session du navigateur, qu'un appel par jeton n'a pas, et répond 401 par
 * une `JsonResponse` qui porte ce texte (et une adresse de reconnexion silencieuse, qui n'est pas
 * lue). Le jeton de la personne a été accepté avant : un jeton refusé reçoit un 401 au format de
 * drf-standardized-errors, sans ce champ. Le texte est le même de django-lasuite 0.1.0 à 1.2.1.
 */
const BROWSER_SESSION_REFUSAL = "the authentication session has expired";

function asksForBrowserSession(body: unknown): boolean {
  return (
    body !== null &&
    typeof body === "object" &&
    (body as { error?: unknown }).error === BROWSER_SESSION_REFUSAL
  );
}

/**
 * Ce que Fichiers dit d'une requête refusée, pour le modèle. `lecture` : une requête d'un outil de
 * lecture, dont le corps ne demande pas une session du navigateur (#355) : en 5xx, Fichiers ne répond
 * pas, il ne refuse rien (#1046, `lectureIndisponible`).
 *
 * #1731 : un 429 dit combien attendre, d'après l'en-tête `Retry-After` de la réponse (borné à une
 * heure, `attendreAvantDeReessayer`), sans le détail de Fichiers. Avant, « Try again in a moment ».
 * Le dépôt garde sa règle : un 429 à sa dernière étape le laisse à vérifier (#1244).
 */
function refusalFor(
  status: number,
  said: string,
  lecture: boolean,
  response: Response,
): string {
  // Le détail de Fichiers finit déjà souvent par un point : la phrase n'en met pas un second.
  const detail = said.replace(/[.\s]+$/, "");
  if (status === 401) {
    return "Drive did not accept this person's sign-in. If they have never opened Drive, they must sign in to Drive once; otherwise they reconnect Drive on Connections.";
  }
  if (status === 403) {
    return `Drive refused this request (403)${detail ? `: ${detail}` : ""}. Either the person cannot do this on this item, or the Drive instance does not open this action to its external API (EXTERNAL_API).`;
  }
  if (status === 404) {
    return "Drive has no item with this id that the person can open.";
  }
  if (status === 429) {
    return `Drive is limiting requests right now (429). ${attendreAvantDeReessayer(response)}`;
  }
  if (lecture && status >= 500)
    return lectureIndisponible("Drive", status, detail);
  return `Drive refused this request (${status})${detail ? `: ${detail}` : ""}.`;
}

type DriveAnswer =
  | { ok: true; body: unknown }
  | {
      ok: false;
      message: string;
      status?: number;
      /** Fichiers a voulu une session du navigateur, que l'API externe n'a pas (#355). */
      browserSessionOnly?: true;
    };

/**
 * Une requête à l'API externe de Fichiers, avec le jeton de la personne, sur un chemin écrit ici.
 *
 * L'adresse de la connexion doit être celle de la configuration : une autre est refusée avant le
 * réseau. Les redirections ne sont pas suivies, et une réponse 3xx est une erreur : le jeton ne part
 * jamais ailleurs que chez Fichiers.
 *
 * Escouade (#379) : une lecture s'arrête avec le tour (`connection.signal`), corps compris. `write`,
 * une étape d'un dépôt : elle ne reçoit que son délai, et va à son terme une fois partie.
 */
async function drive(
  connection: Connection,
  environment: Environment,
  method: "GET" | "POST",
  path: string,
  options: { query?: Record<string, string>; body?: object; write?: true } = {},
): Promise<DriveAnswer> {
  const configuration = laSuiteDriveFor(environment);
  if (!configuration) {
    return {
      ok: false,
      message:
        "Drive is not set up on this deployment, so nothing was sent to it.",
    };
  }
  if (connection.url.replace(/\/+$/, "") !== configuration.driveApiUrl) {
    return {
      ok: false,
      message:
        "This connection does not point at this deployment's Drive, so nothing was sent.",
    };
  }
  if (!connection.token) {
    return { ok: false, message: "No credential was available for this call." };
  }

  const url = new URL(`${configuration.driveApiUrl}${path}`);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    url.searchParams.set(key, value);
  }
  const headers: Record<string, string> = {
    authorization: `Bearer ${connection.token}`,
    accept: "application/json",
  };
  let body: string | undefined;
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      ...(body !== undefined ? { body } : {}),
      redirect: "manual",
      signal: options.write
        ? AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        : delaiOuArret(REQUEST_TIMEOUT_MS, connection.signal),
    });
  } catch (error) {
    const said =
      error instanceof Error && error.name === "TimeoutError"
        ? "Drive did not answer in time."
        : `Drive could not be reached${reseauDit(error)}`;
    // #1046 : un outil de lecture se redemande plus tard ; une écriture et ses lectures, non.
    return {
      ok: false,
      message:
        options.write || connection.pourUneEcriture
          ? said
          : lectureARedemander(said),
    };
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => {});
    return {
      ok: false,
      status: response.status,
      message: `Drive answered with a redirect (${response.status}), which was not followed.`,
    };
  }
  if (!response.ok) {
    const read = await jsonWithin(response, MAX_DRIVE_ERROR_CHARS);
    const said = read.ok ? read.value : null;
    return {
      ok: false,
      status: response.status,
      message: refusalFor(
        response.status,
        laSuiteErrorDetail(said),
        !options.write &&
          !connection.pourUneEcriture &&
          !asksForBrowserSession(said),
        response,
      ),
      ...(asksForBrowserSession(said)
        ? { browserSessionOnly: true as const }
        : {}),
    };
  }
  const parsed = await jsonWithin(response, MAX_DRIVE_RESPONSE_CHARS);
  if (!parsed.ok || parsed.value === null) {
    // #1046 : un outil de lecture se redemande plus tard ; une écriture et ses lectures, non.
    const lue = (said: string) =>
      options.write || connection.pourUneEcriture
        ? said
        : lectureARedemander(said);
    return {
      ok: false,
      message: !parsed.ok
        ? {
            too_long: `Drive answered with more than ${MAX_DRIVE_RESPONSE_CHARS} characters, which this deployment does not read.`,
            timeout: lue("Drive did not finish its answer in time."),
            cut: lue(
              "The connection to Drive was lost while reading its answer.",
            ),
            not_json: "Drive answered with something other than JSON.",
          }[parsed.reason]
        : "Drive answered with something other than JSON.",
    };
  }
  return { ok: true, body: parsed.value };
}

/**
 * Escouade (#74) : l'adresse du compte Fichiers auquel ce jeton appartient (`GET users/me/`, action
 * `get_me`, ouverte par défaut), ou null quand Fichiers ne la dit pas. Lue au retour d'un
 * consentement, avant de ranger le jeton, comme pour Docs.
 *
 * Escouade (#1415) : un 401 rend `unknown_to_vendor`. Le jeton vient d'être délivré à la personne par
 * le fournisseur d'identité de Fichiers ; Fichiers le refuse quand il ne connaît pas encore cette
 * personne, qui ne l'a jamais ouvert (`refusalFor` lit le 401 de la même façon). La personne lit
 * alors d'ouvrir Fichiers une fois, puis de reconnecter. Le 401 qui demande une session du
 * navigateur (#355) n'en est pas : la personne est connue.
 */
export async function accountOf(
  connection: Connection,
  environment: Environment = process.env,
): Promise<AccountOfAnswer> {
  const answer = await drive(connection, environment, "GET", "/users/me/");
  if (!answer.ok)
    return answer.status === 401 && !answer.browserSessionOnly
      ? "unknown_to_vendor"
      : null;
  const email = (answer.body as { email?: unknown } | null)?.email;
  return typeof email === "string" && email.trim() !== "" ? [email] : null;
}

type ListedItem = {
  id?: unknown;
  title?: unknown;
  type?: unknown;
  mimetype?: unknown;
  size?: unknown;
  updated_at?: unknown;
  numchild?: unknown;
  upload_state?: unknown;
  /** Un dossier restreint apparaît chez ceux qui n'ont pas accès au parent par une « restriction ». */
  target?: { id?: unknown; title?: unknown; can_access?: unknown } | null;
};

/** Le lien d'un élément dans l'interface de Fichiers. */
export function itemLink(origin: string, id: string, folder: boolean): string {
  return folder
    ? `${origin}/explorer/items/${id}/`
    : `${origin}/explorer/items/files/${id}/`;
}

/** Une taille lisible. */
function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Une restriction ne montre sa cible que si la personne peut l'ouvrir. */
function listedTarget(item: ListedItem) {
  return item.type !== "restriction"
    ? item
    : item.target?.can_access === true
      ? item.target
      : null;
}

/** Une ligne entière par élément, et les seuls identifiants affichés. */
function itemLines(
  origin: string,
  items: readonly ListedItem[],
  budget: number,
) {
  const lines: string[] = [];
  const fileIds: string[] = [];
  const folderIds: string[] = [];
  let consumed = 0;
  for (const item of items) {
    const target = listedTarget(item);
    const id = documentIdSegment(target?.id);
    if (!id) {
      consumed++;
      continue;
    }
    const folder = item.type !== "file";
    const title = cleanName(target?.title, "(untitled)");
    const parts = [
      `[${linkText(title)}](${itemLink(origin, id, folder)})`,
      folder ? `folderId: ${id}` : `fileId: ${id}`,
    ];
    if (folder) {
      parts.push("folder");
      if (typeof item.numchild === "number" && item.numchild > 0)
        parts.push(`items: ${item.numchild}`);
    } else {
      // Le type, que Fichiers tient de qui a déposé le fichier : son Markdown échappé (#346).
      const details = [markdownText(cleanName(item.mimetype, "file"))];
      if (typeof item.size === "number") details.push(sizeText(item.size));
      parts.push(details.join(", "));
      if (item.upload_state !== undefined && item.upload_state !== "ready")
        parts.push(
          `state: ${markdownText(cleanName(item.upload_state, "unknown"))}`,
        );
    }
    if (typeof item.updated_at === "string")
      parts.push(
        `updated: ${markdownText(cleanName(item.updated_at, "unknown"))}`,
      );
    const line = `- ${parts.join(" — ")}`;
    if (line.length > budget && consumed > 0) break;
    consumed++;
    if (line.length > budget) continue;
    (folder ? folderIds : fileIds).push(id);
    lines.push(line);
    budget -= line.length + 1;
  }
  return { lines, fileIds, folderIds, consumed };
}

type Listing = { path: string; query: Record<string, string> };
type Batch =
  | { ok: true; items: ListedItem[]; count: number; limited: boolean }
  | Extract<DriveAnswer, { ok: false }>;

const UNKNOWN_LIST =
  "Drive returned an incomplete or inconsistent list. Do not assume a file is absent or upload a duplicate.";

/**
 * #1081. Drive v1.1.1 et v1.2.0, core/api/viewsets.py : list, children et search
 * utilisent PageNumberPagination (ou rendent un tableau). Seule la présence
 * d'une suite compte. Son adresse ne sert jamais, même pour le numéro de page.
 * Chaque appel relit le début avec le compte courant. Aucune page en cache.
 */
async function readListing(
  connection: Connection,
  environment: Environment,
  listing: Listing,
  wanted: number,
): Promise<Batch> {
  const bounded = {
    ...connection,
    signal: delaiOuArret(REQUEST_TIMEOUT_MS, connection.signal),
  };
  const items: ListedItem[] = [];
  const seen = new Set<string>();
  const inconsistent = { ok: false, message: UNKNOWN_LIST } as const;
  let count: number | undefined;
  let width = 0;
  for (let page = 1; page <= MAX_LIST_PAGES; page++) {
    const answer = await drive(bounded, environment, "GET", listing.path, {
      query:
        page === 1 ? listing.query : { ...listing.query, page: String(page) },
    });
    if (!answer.ok) {
      // Un refus après la première page ne déclenche jamais le repli de la recherche.
      if (page === 1) return answer;
      return {
        ok: false,
        message: `Drive could not continue the list. ${answer.message} Do not assume a file is absent.`,
      };
    }
    const body =
      Array.isArray(answer.body) && page === 1
        ? { results: answer.body, count: answer.body.length, next: null }
        : (answer.body as {
            results?: unknown;
            count?: unknown;
            next?: unknown;
          });
    const rows = body.results;
    if (
      !Array.isArray(rows) ||
      typeof body.count !== "number" ||
      !Number.isSafeInteger(body.count) ||
      body.count < 0 ||
      (count !== undefined && body.count !== count)
    )
      return inconsistent;
    count = body.count;
    if (page === 1) width = rows.length;
    const end = items.length + rows.length;
    const more = end < count;
    if (
      end > count ||
      rows.length > width ||
      (more
        ? !text(body.next) || rows.length !== width || !width
        : body.next !== null)
    )
      return inconsistent;

    for (const item of rows) {
      if (items.length === wanted) break;
      const id = documentIdSegment(item?.id);
      if (
        !id ||
        seen.has(id) ||
        !["file", "folder", "restriction"].includes(item.type)
      )
        return inconsistent;
      seen.add(id);
      items.push(item);
    }
    const limited =
      items.length < count &&
      (items.length === MAX_LIST_ITEMS ||
        (page === MAX_LIST_PAGES && items.length === end));
    if (items.length === wanted || !more || limited)
      return { ok: true, items, count, limited };
  }
  return inconsistent;
}

/**
 * Un repère de lecture, pas un droit d'accès. Il lie le début déjà lu à la
 * personne, au périmètre et à l'ordre. Il ne contient ni adresse ni jeton.
 */
function listScope(connection: Connection, listing: Listing): string {
  const digest = createHash("sha256")
    .update(JSON.stringify([connection.url, connection.actorId, listing]))
    .digest("hex")
    .slice(0, 16);
  const top = listing.path === "/items/" && listing.query.title;
  return `${top ? "top" : "list"}-${digest}`;
}

function listCursor(
  connection: Connection,
  listing: Listing,
  batch: Extract<Batch, { ok: true }>,
  offset: number,
): string {
  const prefix = batch.items.slice(0, offset).map((item) => {
    const target = listedTarget(item);
    return [item.id, item.type, target?.id, target?.title];
  });
  const digest = createHash("sha256")
    .update(JSON.stringify([batch.count, prefix]))
    .digest("hex")
    .slice(0, 24);
  return `${listScope(connection, listing)}-${offset}-${digest}`;
}

async function listAnswer(
  connection: Connection,
  environment: Environment,
  tool: "search_files" | "list_files" | "list_folder",
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  const cursor = args.cursor;
  const match =
    typeof cursor === "string"
      ? /^(list|top)-[0-9a-f]{16}-([1-9]\d?)-[0-9a-f]{24}$/.exec(cursor)
      : null;
  const offset = Number(match?.[2] ?? 0);
  const top = match?.[1] === "top";
  if ((cursor !== undefined && !match) || offset >= MAX_LIST_ITEMS)
    return refusal("Use only the cursor returned by the same Drive list.");
  const wanted = Math.min(offset + PAGE_SIZE, MAX_LIST_ITEMS);
  let listing: Listing = {
    path: "/items/",
    query: { ordering: "-updated_at" },
  };
  let scope = "";
  let retires = "";
  let empty = "No file or folder is visible at the top level of Drive.";
  if (tool === "list_folder") {
    const id = documentIdSegment(args.folderId);
    if (!id)
      return failure(
        "list_folder needs the folderId that a search or a list returned.",
      );
    listing = { path: `/items/${id}/children/`, query: {} };
    empty = "This folder is empty.";
  } else if (tool === "search_files") {
    const query = text(args.query)?.trim();
    if (!query || query.length > 200)
      return failure("A Drive search needs between 1 and 200 characters.");
    // Escouade (#1769) : les guillemets qui entourent la requête ne sont pas cherchés.
    const { titre: title, sansGuillemets } = titreCherche(query);
    retires = sansGuillemets ? guillemetsRetires("Drive", title) : "";
    empty = [
      rechercheDUnSeulTenant("Drive", title),
      "No matching file or folder was visible in this search.",
    ]
      .filter(Boolean)
      .join(" ");
    if (top) {
      listing.query.title = title;
      scope =
        "Only top-level files and folders were searched by name. Use list_folder to look inside a folder.";
    } else listing = { path: "/items/search/", query: { title } };
  }

  if (match && !match[0].startsWith(`${listScope(connection, listing)}-`))
    return refusal(
      "This cursor does not belong to this Drive list. Repeat the original arguments.",
    );
  let batch = await readListing(connection, environment, listing, wanted);
  if (!batch.ok && tool === "search_files" && !cursor) {
    // #355 : le refus de la session du navigateur ne demande pas de reconnexion.
    scope =
      batch.status === 403
        ? "This Drive instance does not open its search to applications (the search action of EXTERNAL_API), so only top-level files and folders were searched by name. Use list_folder to look inside a folder."
        : batch.browserSessionOnly
          ? "This Drive instance runs its search through a search index that its external API cannot use: Drive asked for a session of its own web pages, which applications do not have. The person's sign-in was accepted, and reconnecting Drive would not change this. So only top-level files and folders were searched by name. Use list_folder to look inside a folder."
          : "";
    if (scope) {
      listing = {
        path: "/items/",
        query: { ordering: "-updated_at", title: listing.query.title },
      };
      batch = await readListing(connection, environment, listing, wanted);
    }
  }
  if (!batch.ok) return failure(batch.message);
  if (
    cursor &&
    (offset >= batch.items.length ||
      cursor !== listCursor(connection, listing, batch, offset))
  ) {
    return refusal(
      "Drive could not verify the continuation. Restart the same list without a cursor. Do not assume a file is absent.",
    );
  }
  const origin = laSuiteDriveFor(environment)?.driveOrigin ?? "";
  const visible = batch.items.slice(offset);
  const head = [retires, scope].filter(Boolean).join(" ");
  const { lines, fileIds, folderIds, consumed } = itemLines(
    origin,
    visible,
    MAX_RESULT_CHARS - head.length - 2,
  );
  const omitted =
    lines.length !== consumed ||
    batch.items.some((item) => !text(listedTarget(item)?.title));
  const end = offset + consumed;
  const result = asResult(
    [
      head,
      lines.join("\n") ||
        (omitted ? "No accessible item was shown on this page." : empty),
    ]
      .filter(Boolean)
      .join("\n\n"),
  );
  const more = end < batch.count;
  const warnings: string[] = [];
  if (omitted || result.truncated)
    warnings.push("Some items could not be shown in full.");
  if (batch.limited && end === batch.items.length)
    warnings.push(
      "The Drive listing limit was reached. Check the rest in Drive.",
    );
  else if (more) {
    const next = listCursor(connection, listing, batch, end);
    warnings.push(
      `To continue, call ${tool} with the same arguments and cursor "${next}".`,
    );
  }
  return {
    ...result,
    ...(lines.length ? { identifiers: { fileIds, folderIds } } : {}),
    ...(warnings.length
      ? {
          truncated: true,
          note: `Partial Drive list. Do not assume a file is absent. ${warnings.join(" ")}`,
        }
      : {}),
  };
}

/**
 * Le nom d'un fichier à déposer, prêt pour Fichiers, ou null : sans caractère de contrôle ni de
 * format, une barre devient un tiret (Fichiers ne garderait que ce qui la suit), et l'extension est
 * l'une de {@link UPLOAD_TYPES}.
 *
 * Sans ignorable par défaut non plus, depuis #381 (`\p{Default_Ignorable_Code_Point}`, la propriété
 * de `cleanText`, #359) : le nom part chez Fichiers, où les personnes qui ont accès au dossier le
 * lisent, et la carte de validation le montre. Un remplissage hangul (`rapport\u3164.md`) ferait un
 * nom qui s'affiche comme un autre, et une suite de sélecteurs de variante y porterait un message
 * qu'aucun écran ne montre, ni sur la carte ni dans Fichiers. Tous partent, les sélecteurs d'un emoji
 * compris, comme les liants depuis toujours.
 */
export function uploadFileName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value
    .toWellFormed()
    // biome-ignore lint/suspicious/noControlCharactersInRegex: les retirer est le but.
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]+/gu, "")
    .replace(/[/\\]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned === "" || cleaned.length > MAX_FILENAME_LENGTH) return null;
  const dot = cleaned.lastIndexOf(".");
  if (dot <= 0) return null;
  if (!(cleaned.slice(dot).toLowerCase() in UPLOAD_TYPES)) return null;
  return cleaned;
}

/**
 * Escouade (#1693) : un nom tel que le contrôle des homonymes le compare, pour le nom proposé comme
 * pour ceux du dossier. La mise en forme du dépôt ({@link uploadFileName} : blancs resserrés, barres
 * changées en tirets), puis la forme composée d'Unicode (NFC) : un nom déposé depuis un Mac porte
 * souvent ses accents décomposés (NFD), qui s'affichent comme les accents composés que le collègue IA
 * écrit. La casse et l'extension distinguent encore deux noms, comme le guide le dit.
 */
function nomCompare(value: string): string {
  return (uploadFileName(value) ?? value).normalize("NFC");
}

/** Le type annoncé au stockage objet pour ce nom, déjà vérifié par {@link uploadFileName}. */
function uploadType(name: string): string {
  return (
    UPLOAD_TYPES[name.slice(name.lastIndexOf(".")).toLowerCase()] ??
    "text/plain"
  );
}

/** Le dossier d'un dépôt, ou `null` à la racine, ou `false` quand il est mal formé. */
function folderOf(args: Record<string, unknown>): string | null | false {
  if (
    args.folderId === undefined ||
    args.folderId === null ||
    args.folderId === ""
  )
    return null;
  return documentIdSegment(args.folderId) ?? false;
}

/**
 * Ce qui ferait refuser un dépôt sans que la personne y puisse rien, ou null : dit avant la carte de
 * validation (`refusalBeforeApproval`), et redit au moment de déposer.
 */
function uploadRefusal(
  args: Record<string, unknown>,
  environment: Environment,
): string | null {
  const configuration = laSuiteDriveFor(environment);
  // #1606 : des phrases partagées, que l'app dit à la personne dans sa langue.
  if (configuration && !configuration.storage) {
    return REFUS_DEPOT_AVANT_CARTE.ferme;
  }
  if (!uploadFileName(args.filename)) {
    return REFUS_DEPOT_AVANT_CARTE.nom;
  }
  if (typeof args.content !== "string" || args.content.trim() === "") {
    return REFUS_DEPOT_AVANT_CARTE.vide;
  }
  const bytes = Buffer.byteLength(args.content, "utf8");
  if (bytes > MAX_UPLOAD_BYTES) {
    const { debut, fin } = REFUS_DEPOT_AVANT_CARTE.tropLong;
    return `${debut}${bytes}${fin}`;
  }
  const folder = folderOf(args);
  if (folder === false) {
    return REFUS_DEPOT.dossierInvalide;
  }
  /*
   * #1080. Un dépôt réservé à des personnes précises : dans un dossier, ni la portée du lien ni le
   * nombre d'accès ne disent qui le lira, et la liste des accès n'est pas ouverte au connecteur. Le
   * dépôt s'arrête avant la carte, sans réseau ; la personne fait vérifier le partage. Toute valeur
   * autre que `false` compte comme une réserve ; absente ou nulle, il n'y en a pas, comme pour
   * `folderId`. Au premier niveau, seule la personne lit le fichier.
   */
  if (
    typeof folder === "string" &&
    args.restrictedAudience !== undefined &&
    args.restrictedAudience !== null &&
    args.restrictedAudience !== false
  ) {
    return REFUS_DEPOT.diffusionRestreinte;
  }
  return null;
}

/**
 * Escouade : un dépôt que Fichiers refuserait de toute façon est refusé avant la carte, pour que la
 * personne ne valide jamais ce qui ne partira pas : dépôt fermé (pas de stockage objet nommé), nom,
 * contenu vide ou trop long, dossier mal formé.
 */
export async function refusalBeforeApproval(
  toolName: string,
  args: Record<string, unknown>,
  environment: Environment = process.env,
): Promise<string | null> {
  if (toolName !== "upload_file") return null;
  return uploadRefusal(args, environment);
}

/** Les seules clés que `upload_file` lit, dans l'ordre où la carte les montre. */
const UPLOAD_KEYS = ["filename", "content", "folderId"] as const;

/**
 * Qui verrait le fichier déposé dans ce dossier, dit sur la carte, comme le parent d'un document Docs
 * (#73). `computed_link_reach` : celui du dossier et de ses ancêtres. `nb_accesses` : les accès
 * nommés du dossier et de ses ancêtres (`effective_accesses`, Drive v1.1.1), dont un fichier hérite.
 * « de » suit la règle commune (#760) : « Visible d'accès nommés… », « Visible de 3 accès… ».
 */
export function folderAccessLine(folder: {
  computed_link_reach?: unknown;
  nb_accesses?: unknown;
}): string {
  const count = folder.nb_accesses;
  const known =
    typeof count === "number" && Number.isInteger(count) && count >= 0;
  const named = !known
    ? "accès nommés dont Fichiers n'a pas donné le nombre"
    : count === 1
      ? "1 accès nommé (une personne ou une équipe)"
      : `${count} accès nommés (personnes ou équipes)`;
  const visible = `Visible ${de(named)}`;
  const reach = folder.computed_link_reach;
  if (reach === "restricted")
    return `${visible}, et ${known && count === 1 ? "de lui seul" : "d'eux seuls"}.`;
  if (reach === "authenticated")
    return `${visible}, et de toute personne connectée qui a le lien.`;
  if (reach === "public")
    return `${visible}, et de toute personne qui a le lien, même sans compte.`;
  return `${visible} ; Fichiers n'a pas dit qui d'autre a accès par le lien.`;
}

type DriveFolder = {
  id?: unknown;
  title?: unknown;
  type?: unknown;
  path?: unknown;
  is_restricted?: unknown;
  deleted_at?: unknown;
  computed_link_reach?: unknown;
  nb_accesses?: unknown;
  abilities?: { children_create?: unknown; retrieve?: unknown };
};

/**
 * #1182. Drive 1.2 renvoie dans path les UUID séparés par des points, dossier
 * compris. L'action breadcrumb n'est pas ouverte par défaut à l'API externe.
 * Ne montrer que les noms lus via retrieve avec les droits de la personne.
 * Un dossier restreint peut démarrer un arbre détaché du chemin visible.
 */
async function folderPath(
  connection: Connection,
  environment: Environment,
  folderId: string,
  folder: DriveFolder,
) {
  if (typeof folder.path !== "string") return null;
  const ids = folder.path.split(".");
  if (
    ids.length > 12 ||
    ids.at(-1) !== folderId ||
    ids.some((id) => documentIdSegment(id) !== id) ||
    new Set(ids).size !== ids.length
  )
    return null;

  const titles: string[] = [];
  for (const [index, id] of ids.entries()) {
    let item = folder;
    if (id !== folderId) {
      const read = await drive(connection, environment, "GET", `/items/${id}/`);
      if (!read.ok) return null;
      item = read.body as DriveFolder;
    }
    const name = cleanName(item?.title, "");
    if (
      item?.id !== id ||
      item.type !== "folder" ||
      item.path !== ids.slice(0, index + 1).join(".") ||
      item.abilities?.retrieve === false ||
      item.is_restricted !== false ||
      item.deleted_at != null ||
      !name ||
      name.includes("›")
    )
      return null;
    titles.push(name);
  }
  return {
    title: titles.join(" › "),
    // La carte porte déjà le dossier final. Lier aussi les identités de
    // ses parents à l'accord, même si deux chemins ont des noms identiques.
    digest:
      ids.length > 1
        ? createHash("sha256").update(folder.path).digest("hex")
        : undefined,
  };
}

/**
 * Escouade (#1980, #2161) : la destination n'a pas été lue en entier ; dit sur la carte (`folderCheck`).
 * Lue du plus récent au plus ancien, la phrase dit ce qui est sûr : un fichier que ce lot vient de
 * déposer y serait. Sinon, elle ne promet rien.
 */
function verificationPartielle(
  racine: boolean,
  items: readonly ListedItem[],
): string {
  const [ou, a] = racine
    ? ["la racine de Fichiers", "à la racine de Fichiers"]
    : ["le dossier dans Fichiers", "dans ce dossier"];
  return duPlusRecent(items)
    ? `Vérification partielle. Aucun des ${items.length} éléments modifiés en dernier ${a} ne porte ce nom. Un élément plus ancien peut le porter : vérifiez ${ou} avant d'autoriser le dépôt.`
    : `Vérification partielle. Un élément du même nom peut déjà exister. Vérifiez ${ou} avant d'autoriser le dépôt.`;
}

/** Vrai si tous les noms ont été lus et si Fichiers a rendu la liste du plus récent au plus ancien. */
function duPlusRecent(items: readonly ListedItem[]): boolean {
  let avant = Number.POSITIVE_INFINITY;
  for (const item of items) {
    const date = Date.parse(text(item.updated_at) ?? "");
    if (!(date <= avant) || !text(listedTarget(item)?.title)) return false;
    avant = date;
  }
  return true;
}

/**
 * Escouade : les arguments d'un dépôt tels que la carte de validation les montre, lus avant elle,
 * comme pour une création Docs sous un parent (#73).
 *
 * Dans un dossier, le fichier est aussitôt visible de ceux qui y ont accès : la carte montre le nom du
 * dossier et de ses parents (« Folder title ») et qui le voit (« Folder access »), lus avec le jeton de la personne
 * (`GET /items/{id}/`, l'action `retrieve`, ouverte par défaut). Les arguments sont reconstruits à
 * partir des seules clés que l'outil lit, suivies de ce qui a été lu : une ligne « Folder title »
 * écrite par le modèle n'arrive jamais sur la carte. Ces lignes entrent dans l'empreinte de l'action :
 * un dossier renommé ou partagé entre la carte et la reprise fait refuser la reprise.
 *
 * Refusé avant la carte : un dossier qui ne se lit pas, un élément qui n'est pas un dossier, ou un
 * dossier où la personne ne peut pas déposer (`abilities.children_create`).
 */
export async function readBeforeApproval(
  toolName: string,
  args: Record<string, unknown>,
  connection: (() => Promise<Connection>) & {
    /** Escouade (#1980) : ce que la personne a déjà fait de cet appel, lu sans ouvrir la connexion. */
    etatDeLAppel?: () => Promise<{
      answeredCall?: true;
      folderCheck?: string;
    }>;
  },
  environment: Environment = process.env,
): Promise<
  | { args: Record<string, unknown>; driveFolderDigest?: string }
  | { refusal: string }
  | null
> {
  if (toolName !== "upload_file") return null;
  const shown: Record<string, unknown> = {};
  for (const key of UPLOAD_KEYS) if (key in args) shown[key] = args[key];
  /*
   * Escouade (#412, point 3) : le nom tel que Fichiers l'écrira, montré sur la carte, comme le titre
   * d'un document Docs (revue de la PR 403). D'abord sans les barres obliques que le modèle a
   * recopiées d'un champ échappé (`sansEchappementMarkdown`, la règle des connecteurs d'Escouade,
   * #412 point 4), puis par `uploadFileName`, qui change chaque `/` et `\` en `-`. Avant, la carte
   * montrait `Compte rendu \[EXT\] 2026/12.md`, et Fichiers recevait `Compte rendu -[EXT-] 2026-12.md`.
   * Les deux sont idempotentes, et `uploadFileName` ne laisse aucune barre oblique : `callTool`, qui
   * repasse `uploadFileName`, écrit ce nom-là, et la reprise d'un dépôt validé le retrouve. Un nom
   * qu'elle refuse reste tel quel : `refusalBeforeApproval` l'a déjà refusé avant la carte.
   */
  if (typeof args.filename === "string") {
    const ecrit = uploadFileName(sansEchappementMarkdown(args.filename));
    if (ecrit !== null) shown.filename = ecrit;
  }
  const folderId = folderOf(args);
  if (folderId === false) return { refusal: REFUS_DEPOT.dossierInvalide };
  /*
   * Escouade (#1980) : à la racine, un appel déjà répondu garde sa carte telle quelle, sans ouvrir la
   * connexion : la porte lui rend son reçu, ou son issue inconnue (#1085). Son propre fichier n'est pas un
   * doublon de lui-même.
   */
  if (folderId === null) {
    const etat = await connection.etatDeLAppel?.();
    if (etat?.answeredCall) {
      if (etat.folderCheck) shown.folderCheck = etat.folderCheck;
      return { args: shown };
    }
  }
  // Escouade (#379) : la connexion porte l'arrêt du tour (`plugin-store/calls.ts`), qui coupe la
  // lecture du dossier ; arrêté, l'appel n'est soumis à personne, et rien n'est déposé. #1046 : une
  // lecture faite pour un dépôt, qui ne dit jamais de redemander plus tard.
  const ouverte: Connection = {
    ...(await connection()),
    pourUneEcriture: true,
  };
  /*
   * Escouade (#1980) : à la racine, rien à montrer d'un dossier, mais le même contrôle des noms, avec le
   * compte de la personne. Sans lui, un second dépôt du même nom passait sans un mot, et la carte
   * s'affichait avant de demander la connexion.
   */
  if (folderId === null)
    return sansHomonyme({
      card: { args: shown },
      ouverte,
      environment,
      path: "/items/",
      doublon: REFUS_DEPOT.doublonRacine,
      illisible: "The top level of Drive",
      racine: true,
    });
  const bounded = {
    ...ouverte,
    signal: delaiOuArret(REQUEST_TIMEOUT_MS, ouverte.signal),
  };
  const read = await drive(bounded, environment, "GET", `/items/${folderId}/`);
  if (!read.ok && ouverte.signal?.aborted)
    return { refusal: phraseAppelArrete("Fichiers") };
  // #1057. Si la réservation a pu partir, le refus actuel ne dit rien du
  // résultat du dépôt précédent. Ne jamais en restituer le contenu ici.
  const refusDossier = (motif: string) => ({
    refusal: ouverte.answeredUpload?.mayHaveUploaded
      ? REFUS_DEPOT.recuInaccessible
      : motif,
  });
  /*
   * #1046 : une relecture qui échoue, quelle qu'en soit la cause (Fichiers en panne, un délai, une
   * adresse injoignable, un jeton refusé), après un dépôt qui a pu partir : le refus renvoie au dépôt
   * précédent, mot pour mot, comme un dossier retiré (#1057). Avant, seuls un 403 et un 404 y
   * renvoyaient ; les autres causes disaient « The folder could not be read… », comme si rien
   * n'avait été déposé.
   */
  if (!read.ok && ouverte.answeredUpload?.mayHaveUploaded)
    return { refusal: REFUS_DEPOT.recuInaccessible };
  if (!read.ok) {
    // Ici, aucun dépôt n'a pu partir (plus haut) : le motif fixe, sans renvoi au dépôt précédent.
    if (
      !read.browserSessionOnly &&
      (read.status === 403 || read.status === 404)
    )
      return { refusal: REFUS_DEPOT.dossierIndisponible };
    return {
      refusal: `The folder could not be read with the person's account. ${read.message}`,
    };
  }
  const folder = (read.body ?? {}) as DriveFolder;
  if (folder.type !== "folder")
    return refusDossier(REFUS_DEPOT.dossierInvalide);
  if (folder.abilities?.children_create !== true)
    return refusDossier(REFUS_DEPOT.lectureSeule);
  const path = await folderPath(bounded, environment, folderId, folder);
  if (ouverte.signal?.aborted)
    return { refusal: phraseAppelArrete("Fichiers") };
  if (!path) return refusDossier(REFUS_DEPOT.cheminInverifiable);
  shown.folderTitle = path.title;
  shown.folderAccess = folderAccessLine(folder);
  const card = {
    args: shown,
    ...(path.digest ? { driveFolderDigest: path.digest } : {}),
  };
  return sansHomonyme({
    card,
    ouverte,
    environment,
    path: `/items/${folderId}/children/`,
    doublon: REFUS_DEPOT.doublon,
    illisible: "The folder contents",
    racine: false,
  });
}

/**
 * La carte d'un dépôt, si aucun élément de la destination ne porte déjà son nom : un dossier (#1081) ou la
 * racine de Fichiers (#1980). Une liste incomplète se dit sur la carte (`folderCheck`).
 *
 * Escouade (#2161) : les éléments modifiés en dernier sont lus d'abord. Dans un dossier plus long que la
 * limite, un lot recommencé retrouve ainsi ce qu'il vient de déposer, qu'une carte l'ait validé ou non.
 * À la reprise d'un accord, la ligne reste celle de la carte acceptée, comme pour Docs (#1430) : un dossier
 * qui passe la limite pendant le lot ne fait pas refuser l'accord. Un homonyme trouvé refuse toujours.
 */
async function sansHomonyme({
  card,
  ouverte,
  environment,
  path,
  doublon,
  illisible,
  racine,
}: {
  card: { args: Record<string, unknown>; driveFolderDigest?: string };
  ouverte: Connection;
  environment: Environment;
  path: string;
  doublon: string;
  illisible: string;
  racine: boolean;
}): Promise<typeof card | { refusal: string }> {
  const shown = card.args;
  // Un reçu déjà enregistré repasse par les droits et l’empreinte de la
  // carte, sans prendre le nouveau fichier pour un doublon de lui-même.
  if (ouverte.answeredUpload) {
    if (ouverte.answeredUpload.folderCheck)
      shown.folderCheck = ouverte.answeredUpload.folderCheck;
    return card;
  }

  // #1081 : même lecture avant la carte et à la reprise. Ne pas envoyer le nom
  // proposé en filtre à Fichiers avant l'accord. L'action children est déjà
  // celle du dépôt, son GET vérifie children_list avec le compte de la personne.
  const lire = () =>
    readListing(
      ouverte,
      environment,
      { path, query: { ordering: "-updated_at" } },
      MAX_LIST_ITEMS,
    );
  let children = await lire();
  // #2161 : un élément modifié entre deux pages remonte en tête et décale la suite, ce qu'un lot en cours
  // provoque de lui-même. Une seconde lecture, entière, suffit d'ordinaire ; sinon, le refus tient.
  if (!children.ok && children.message === UNKNOWN_LIST)
    children = await lire();
  if (ouverte.signal?.aborted)
    return { refusal: phraseAppelArrete("Fichiers") };
  if (!children.ok)
    return {
      refusal: `${illisible} could not be verified. Nothing was asked or uploaded. ${children.message}`,
    };
  const names = children.items.map((item) => text(listedTarget(item)?.title));
  const propose =
    typeof shown.filename === "string" ? nomCompare(shown.filename) : null;
  if (names.some((name) => name !== null && nomCompare(name) === propose)) {
    return { refusal: doublon };
  }
  const ligne = ouverte.approvedUpload
    ? ouverte.approvedUpload.folderCheck
    : children.limited || names.includes(null)
      ? verificationPartielle(racine, children.items)
      : null;
  if (ligne) shown.folderCheck = ligne;
  return card;
}

/**
 * Les octets d'un téléchargement, ou `null` dès qu'ils dépassent `maxBytes` : la suite n'est pas
 * téléchargée. Comme pour Microsoft 365.
 */
async function readBytesAtMost(
  response: Response,
  maxBytes: number,
): Promise<Uint8Array | null> {
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > maxBytes) return null;
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks);
}

/**
 * L'adresse du contenu d'un fichier, telle que Fichiers la rend (`url` de l'élément), si elle est
 * celle qu'on attend : l'origine de Fichiers, le chemin `/media/item/<id>/…` de CE fichier, ni
 * identifiant, ni paramètre, ni fragment. Sinon null, et le jeton ne part pas.
 */
export function contentUrlAdmitted(
  raw: unknown,
  driveOrigin: string,
  fileId: string,
): URL | null {
  if (typeof raw !== "string" || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  if (url.origin !== driveOrigin) return null;
  if (url.username || url.password || url.search || url.hash) return null;
  if (raw.includes("?") || raw.includes("#")) return null;
  const prefix = `/media/item/${fileId}/`;
  if (!url.pathname.startsWith(prefix)) return null;
  // Rien qui remonte le chemin, même encodé : un seul segment de nom après le préfixe.
  const rest = url.pathname.slice(prefix.length);
  if (rest === "" || rest.includes("/") || /%2f|%5c|\.\./i.test(rest))
    return null;
  return url;
}

/** Ce que le modèle lit quand Fichiers ne sert pas le contenu d'un fichier à son API externe. */
const CONTENT_CLOSED =
  "Drive did not serve this file's content to this deployment. Reading file contents through Drive's external API needs two settings on the Drive instance, which its administrator makes: the media_auth action in EXTERNAL_API, and a route in Drive's proxy that checks requests carrying a token with the external API. Until then, give the person the file's link.";

/**
 * Un appel d'outil. Escouade (#379) : arrêté avec le tour, il ne part pas, et une lecture en cours
 * est coupée (`arret-des-appels.ts`). Un dépôt dont la première étape est partie va au bout des
 * trois : arrêté entre deux, il laisserait chez Fichiers un élément inachevé.
 */
export async function callTool(
  connection: Connection,
  toolName: string,
  args: Record<string, unknown>,
  environment: Environment = process.env,
): Promise<McpCallResult> {
  const lecture =
    toolName !== "upload_file" && toolName !== "save_file_to_computer";
  return await avecArret(connection.signal, "Fichiers", lecture, () =>
    appeler(
      // #1046 : une écriture ne dit jamais de redemander plus tard, ses lectures comprises.
      lecture ? connection : { ...connection, pourUneEcriture: true },
      toolName,
      args,
      environment,
    ),
  );
}

async function appeler(
  connection: Connection,
  toolName: string,
  args: Record<string, unknown>,
  environment: Environment,
): Promise<McpCallResult> {
  if (
    toolName === "search_files" ||
    toolName === "list_files" ||
    toolName === "list_folder"
  )
    return listAnswer(connection, environment, toolName, args);

  const copier = toolName === "save_file_to_computer";
  if (toolName === "read_file" || copier) {
    if (copier && (!connection.actorId || !connection.saveFileToComputer)) {
      return refusal(
        "La copie demande le compte de la personne et un ordinateur autorisé.",
      );
    }
    const id = documentIdSegment(args.fileId);
    if (!id)
      return failure(
        copier
          ? "Indiquez l'identifiant du fichier à copier."
          : "read_file needs the fileId that a search or a list returned.",
      );
    const identifiers = { fileId: id };
    const startLine = copier ? 1 : startLineOf(args.startLine);
    if (startLine === null) {
      return {
        ...failure(`startLine doit être un entier de 1 à ${MAX_START_LINE}.`),
        identifiers,
      };
    }
    // Escouade (#658) : le départ d'un classeur, revérifié avant toute requête. La copie n'en a
    // pas : elle prend le fichier entier, comme pour `startLine`.
    const asked = copier
      ? ({ ok: true, start: undefined } as const)
      : sheetStartArgument(args);
    if (!asked.ok) return { ...failure(asked.message), identifiers };
    // Escouade (#1547) : le caractère de départ d'un document, revérifié avant toute requête.
    const askedText = copier
      ? ({ ok: true, start: undefined } as const)
      : textStartArgument(args);
    if (!askedText.ok) return { ...failure(askedText.message), identifiers };
    const read = await drive(connection, environment, "GET", `/items/${id}/`);
    if (!read.ok) return { ...failure(read.message), identifiers };
    const item = (read.body ?? {}) as {
      title?: unknown;
      type?: unknown;
      mimetype?: unknown;
      size?: unknown;
      upload_state?: unknown;
      url?: unknown;
      created_at?: unknown;
      updated_at?: unknown;
    };
    const origin = laSuiteDriveFor(environment)?.driveOrigin ?? "";
    const name = cleanName(item.title, id);
    /*
     * Montrés hors du lien, le nom et le type ont leur Markdown échappé (#346) : `inline` dans une
     * phrase, `markdownLine` quand le nom ouvre la ligne. Le nom et le type nettoyés servent aux tests
     * (`.pdf`, type textuel).
     */
    const inline = markdownText(name);
    if (item.type !== "file") {
      return {
        ...refusal(
          `${markdownLine(name)} is a folder, not a file: use list_folder with folderId ${id}.`,
        ),
        identifiers,
      };
    }
    const link = `[${linkText(name)}](${itemLink(origin, id, false)})`;
    const mimeType = cleanName(item.mimetype, "");
    const shownType = markdownText(mimeType);
    const header = [
      link,
      `fileId: ${id}`,
      `type: ${shownType || "unknown"}`,
      ...(typeof item.size === "number"
        ? [`size: ${sizeText(item.size)}`]
        : []),
      ...(typeof item.created_at === "string"
        ? [`created: ${item.created_at}`]
        : []),
      ...(typeof item.updated_at === "string"
        ? [`updated: ${item.updated_at}`]
        : []),
    ].join("\n");
    if (item.upload_state !== "ready") {
      return {
        ...refusal(
          `${header}\n\nDrive has not made this file available yet (state: ${String(item.upload_state ?? "unknown")}): it is still being uploaded or checked, or Drive flagged it. It was not read.`,
        ),
        identifiers,
      };
    }
    const pdf =
      mediaTypeOf(mimeType) === ACCEPTED_PDF_MIME || /\.pdf$/i.test(name);
    // Escouade (#654) : un `.csv` ou un `.txt` typé classeur Excel ancien se lit comme un texte.
    // Un classeur binaire renommé est refusé à la lecture (`readLines`).
    const textUnderExcelType = textFileUnderExcelType(mimeType, name);
    /*
     * Escouade (#571) : un document Word ou OpenDocument se lit par le même lecteur isolé qu'une
     * pièce jointe (`documents/office-result.ts`), après le téléchargement, qui garde ses portes.
     * L'ancien format binaire (`.doc`, `.xls`) est refusé avant, en le disant.
     */
    const office = !pdf && claimsToBeOffice(mimeType, name);
    if (copier) {
      if (
        typeof item.size === "number" &&
        item.size > MAX_COMPUTER_FILE_BYTES
      ) {
        return {
          ...refusal("Le fichier dépasse la taille maximale de copie."),
          identifiers,
        };
      }
    } else {
      if ((pdf || office) && startLine > 1) {
        return {
          ...refusal(
            "La lecture par ligne est réservée au texte. Appelez read_file sans startLine pour lire ce document depuis le début.",
          ),
          identifiers,
        };
      }
      // Escouade (#658) : un départ de classeur sur un fichier qui ne se dit pas classeur (texte, PDF,
      // document Word ou OpenDocument) est refusé avant le téléchargement.
      if (
        asked.start !== undefined &&
        !(office && claimsToBeSpreadsheet(mimeType, name))
      )
        return { ...sheetStartRefusal(inline), identifiers };
      // Escouade (#1547) : de même, un caractère de départ sur un fichier qui ne se dit pas document
      // ni présentation. Escouade (#1747) : ni PDF (un texte, un classeur).
      if (
        askedText.start !== undefined &&
        !pdf &&
        !(office && claimsToBeOfficeText(mimeType, name))
      )
        return { ...textOrPdfStartRefusal(inline), identifiers };
      if (
        !pdf &&
        !office &&
        !textUnderExcelType &&
        claimsToBeLegacyOffice(mimeType, name)
      ) {
        return {
          ...refusal(`${header}\n\n${officeFileRefusal("legacy", inline)}`),
          identifiers,
        };
      }
      // Escouade (#1748) : un SRT typé `application/x-subrip` se lit comme un texte. Son contenu
      // décide ensuite, comme pour tout texte (`readLines`).
      const srt = mediaTypeOf(mimeType) === SRT_MIME;
      if (
        !pdf &&
        !office &&
        !textUnderExcelType &&
        !srt &&
        !isTextual(mimeType)
      ) {
        return {
          ...refusal(
            `${header}\n\nThis is a ${shownType || "binary"} file, which this connector cannot read as text. Give the person its link.`,
          ),
          identifiers,
        };
      }
      // Sans personne, aucun PDF : le lecteur isolé lit pour une personne, dans sa voie.
      if (pdf && !connection.actorId) {
        return {
          ...refusal(
            `${productName()} n'a pas lu « ${inline} » : la lecture d'un PDF se fait pour une personne, et cet appel n'en nomme aucune.`,
          ),
          identifiers,
        };
      }
      if (office && !connection.actorId) {
        return { ...refusal(officeWithoutReader(inline)), identifiers };
      }
      if (
        office &&
        typeof item.size === "number" &&
        item.size > MAX_OFFICE_BYTES
      ) {
        return {
          ...refusal(officeFileRefusal("too-large", inline)),
          identifiers,
        };
      }
      if (pdf && typeof item.size === "number" && item.size > MAX_PDF_BYTES) {
        return { ...refusal(pdfFileRefusal("too-large", inline)), identifiers };
      }
    }
    const target = contentUrlAdmitted(item.url, origin, id);
    if (!target) {
      return {
        ...refusal(
          `${header}\n\nDrive gave an address for this file's content outside its own file route, so it was not followed and nothing was downloaded.`,
        ),
        identifiers,
      };
    }

    let response: Response;
    try {
      response = await fetch(target, {
        headers: { authorization: `Bearer ${connection.token ?? ""}` },
        redirect: "manual",
        // Escouade (#379) : le téléchargement s'arrête avec le tour, comme les lectures de l'API.
        signal: delaiOuArret(REQUEST_TIMEOUT_MS, connection.signal),
      });
    } catch (error) {
      // Escouade (#381, point 7, revue de la PR 403) : sur une ligne, borné, échappé, sans adresse
      // (`reseauDit`), comme le dépôt au stockage objet.
      const said =
        error instanceof Error && error.name === "TimeoutError"
          ? "Drive did not send the file in time."
          : `The file could not be downloaded from Drive${reseauDit(error)}`;
      // #1046 : une lecture se redemande plus tard ; la copie sur l'ordinateur garde sa phrase.
      return {
        ...failure(
          connection.pourUneEcriture ? said : lectureARedemander(said),
        ),
        identifiers,
      };
    }
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {});
      return {
        ...failure(
          `Drive answered the file's address with a redirect (${response.status}), which was not followed.`,
        ),
        identifiers,
      };
    }
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel().catch(() => {});
      return { ...refusal(`${header}\n\n${CONTENT_CLOSED}`), identifiers };
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      // #1046 : en 5xx, Fichiers ne sert pas le contenu, il ne refuse rien : une lecture se redemande
      // plus tard, comme une lecture de l'API en 5xx. La copie sur l'ordinateur garde sa phrase.
      return {
        ...failure(
          response.status >= 500 && !connection.pourUneEcriture
            ? lectureIndisponible("Drive", response.status, "")
            : `The file could not be downloaded (${response.status}).`,
        ),
        identifiers,
      };
    }

    if (copier) {
      return {
        ...(await saveDownloadedFile(connection, name, response)),
        identifiers,
      };
    }
    if (pdf) {
      let bytes: Uint8Array | null;
      try {
        bytes = await readBytesAtMost(response, MAX_PDF_BYTES);
      } catch {
        return {
          ...refusal(
            `${productName()} n'a pas lu « ${inline} » : son téléchargement depuis Fichiers n'a pas abouti.`,
          ),
          identifiers,
        };
      }
      if (bytes === null)
        return { ...refusal(pdfFileRefusal("too-large", inline)), identifiers };
      /*
       * Escouade (#1747) : comme Microsoft 365 depuis #1746, le PDF se lit toujours avec la limite
       * d'une pièce jointe, et la part de l'appel y est découpée à partir de `startCharacter`
       * (`pdfPartResult`) : la note, hors de l'enveloppe, dit d'où reprendre. Avant, il se lisait
       * avec la limite d'un appel, et sa suite ne se lisait pas.
       */
      const extracted = await extractPdfText(bytes, {
        maxCharacters: MAX_EXTRACTED_CHARACTERS,
        reader: connection.actorId,
      });
      if (!extracted.ok)
        return {
          ...refusal(pdfFileRefusal(extracted.reason, inline)),
          identifiers,
        };
      const { pages } = extracted.value;
      return {
        ...pdfPartResult(extracted.value, {
          head: `${header}\n(PDF, ${pages} page${pages > 1 ? "s" : ""})`,
          from: askedText.start ?? 1,
          perCall: PDF_RESULT_CHARACTERS,
        }),
        identifiers,
      };
    }
    if (office) {
      return {
        ...(await officeToolResult({
          response,
          head: header,
          name: inline,
          reader: connection.actorId ?? "",
          source: "Fichiers",
          start: asked.start,
          startCharacter: askedText.start,
          claimsSpreadsheet: claimsToBeSpreadsheet(mimeType, name),
        })),
        identifiers,
      };
    }
    const emptyFile = "(This file is empty.)";
    // Garder de la place pour les lignes du fichier, même si les métadonnées de Fichiers sont longues.
    const textHeader = header.length <= 1_024 ? header : `fileId: ${id}`;
    let lines: TextLines;
    try {
      lines = await readLines(response, {
        startLine,
        maxCharacters: MAX_RESULT_CHARS - textHeader.length - 2,
      });
    } catch {
      return {
        ...failure("The connection to Drive was lost while reading the file."),
        identifiers,
      };
    }
    if (lines.kind === "beyond") {
      return {
        ...refusal(
          `Le fichier compte ${lines.lines} ligne${lines.lines > 1 ? "s" : ""}. Aucune ligne à lire depuis la ligne ${startLine}.`,
        ),
        identifiers,
      };
    }
    // Escouade (#654) : un `.xls`, même nommé `.csv`, n'est pas lu comme un texte. Escouade (#1582) :
    // un document chiffré ainsi renommé est dit protégé par un mot de passe (`reason`).
    if (lines.kind === "legacy-office") {
      return {
        ...refusal(`${header}\n\n${officeFileRefusal(lines.reason, inline)}`),
        identifiers,
      };
    }
    /*
     * Escouade (#1748) : un fichier typé `application/x-subrip` n'est lu que s'il est du texte. Un
     * PNG ou un ZIP renommé `.srt` porte des caractères de contrôle, qu'un SRT n'a jamais, en UTF-8
     * comme en Windows-1252 : il est refusé comme binaire, comme avant, au lieu d'être lu en
     * charabia. La règle de l'envoi d'une pièce jointe (`NOT_IN_TEXT`), sur le texte avant
     * `cleanText`, qui les retirerait.
     */
    if (mediaTypeOf(mimeType) === SRT_MIME && NOT_IN_TEXT.test(lines.text)) {
      return {
        ...refusal(
          `${header}\n\nThis is a ${shownType} file, which this connector cannot read as text. Give the person its link.`,
        ),
        identifiers,
      };
    }
    const note = textLinesNote(
      lines,
      (next) =>
        `read_file with ${JSON.stringify({ fileId: id, startLine: next })}`,
    );
    /*
     * Le texte va au modèle et en base comme celui d'un PDF ou d'une pièce jointe de la messagerie :
     * sans caractère nul ni de contrôle (Postgres refuse un NUL dans un fil), sans étiquette, forçage
     * ni isolat de direction qui feraient lire autre chose que ce qu'une personne voit. Un `.txt` en
     * UTF-16 lu comme de l'UTF-8 porte un NUL après chaque lettre.
     */
    const text = cleanText(lines.text);
    const shown = `${textHeader}\n\n${!note && text.trim() === "" ? emptyFile : text}`;
    // Escouade (#1748) : un SRT ou un WebVTT dit, après la note de coupe et celle du codage, que ses
    // repères sont des temps écoulés, comme la même transcription jointe (#1737).
    const reperes = noteDesReperesLus(mimeType, name, text);
    const notes = [note, reperes].filter(Boolean).join("\n");
    return {
      text: shown,
      isError: false,
      truncated: lines.more,
      ...(notes ? { note: notes } : {}),
      identifiers,
    };
  }

  if (toolName === "upload_file") {
    const refused = uploadRefusal(args, environment);
    if (refused) return failure(refused);
    const filename = uploadFileName(args.filename) as string;
    const folderId = folderOf(args) as string | null;
    const content = args.content as string;
    /*
     * Dans un dossier, le fichier est aussitôt visible de ceux qui y ont accès : la personne doit
     * l'avoir lu en entier sur la carte. L'appel est déjà refusé avant elle (`shownWholeWhen` de
     * l'entrée) ; ceci tient la même règle au dernier moment. À la racine, Fichiers crée l'élément en
     * accès restreint (`link_reach` restreint) : seule la personne l'ouvre.
     */
    if (folderId && !shownWhole(args)) {
      return failure(
        `Inside a folder, the person must read all of the file on the approval card: at most ${APPROVAL_PREVIEW_CHARS} characters of content, and nothing that looks like a password, a key or a token. Nothing was uploaded. Ask the person how to proceed before changing the destination or content.`,
      );
    }
    const storage = laSuiteDriveFor(environment)?.storage;
    if (!storage) {
      return failure(
        "Drive is not set up on this deployment, so nothing was sent to it.",
      );
    }
    const bytes = new TextEncoder().encode(content);

    /*
     * 1. Fichiers réserve l'élément et rend l'adresse pré-signée où envoyer le contenu.
     *
     * Escouade (#379) : aucune des trois étapes ne prend l'arrêt du tour (`write`). Un appel arrêté
     * avant la première ne part pas (`callTool`) ; une fois elle partie, les deux autres suivent.
     */
    const created = await drive(
      connection,
      environment,
      "POST",
      folderId ? `/items/${folderId}/children/` : "/items/",
      { body: { type: "file", filename, size: bytes.byteLength }, write: true },
    );
    if (!created.ok) return failure(`${created.message} Nothing was uploaded.`);
    const item = created.body as { id?: unknown; policy?: unknown };
    const id = documentIdSegment(item.id);
    if (!id)
      return failure(
        "Drive answered without the new file's id. Nothing was uploaded.",
      );
    const identifiers: Record<string, string> = folderId
      ? { fileId: id, folderId }
      : { fileId: id };
    const unfinished =
      "Nothing was uploaded; Drive keeps an unfinished entry that it does not list.";
    const target =
      typeof item.policy === "string"
        ? storageUrlAdmitted(item.policy, storage)
        : null;
    if (!target) {
      return {
        ...failure(
          `Drive gave an upload address outside the object storage this deployment names (LASUITE_DRIVE_STORAGE_URL), so the content was not sent. ${unfinished}`,
        ),
        identifiers,
      };
    }

    // 2. Le contenu part au stockage objet, sans le jeton de la personne.
    const headers: Record<string, string> = {
      "content-type": uploadType(filename),
    };
    // L'ACL est signée quand Fichiers en impose une (`AWS_S3_UPLOAD_ACL`, `private` par défaut) :
    // Escouade n'envoie jamais que `private`. Une autre ACL fait échouer la signature, et rien ne part.
    if (
      (target.searchParams.get("X-Amz-SignedHeaders") ?? "")
        .toLowerCase()
        .split(";")
        .includes("x-amz-acl")
    ) {
      headers["x-amz-acl"] = "private";
    }
    let stored: Response;
    try {
      stored = await fetch(target, {
        method: "PUT",
        headers,
        body: bytes,
        redirect: "manual",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      // Escouade (#381, point 7) : le message du runtime, sur une ligne, borné, échappé, sans
      // adresse (`messageDuReseau`). L'adresse présignée porte sa signature.
      const dit = messageDuReseau(error);
      return {
        ...failure(
          `Drive's object storage could not be reached${dit ? `: ${dit}` : ""}. ${unfinished}`,
        ),
        identifiers,
      };
    }
    await stored.body?.cancel().catch(() => {});
    if (stored.status >= 300 && stored.status < 400) {
      return {
        ...failure(
          `Drive's object storage answered with a redirect (${stored.status}), which was not followed. ${unfinished}`,
        ),
        identifiers,
      };
    }
    if (!stored.ok) {
      /*
       * #1253. Le stockage refuse le contenu : rien n'est déposé, et l'entrée réservée reste en
       * attente, hors des listes. Le motif, en français, distingue le manque de place (507) des
       * autres refus et dit quoi faire. Ni le code, ni l'adresse pré-signée, ni la réponse du
       * stockage n'en sortent. Rien n'est renvoyé de nouveau.
       */
      return {
        ...failure(
          stored.status === 507 ? REFUS_STOCKAGE.plein : REFUS_STOCKAGE.refus,
        ),
        identifiers,
      };
    }

    // 3. Fichiers vérifie le fichier reçu (taille, type) et lance son analyse.
    const ended = await drive(
      connection,
      environment,
      "POST",
      `/items/${id}/upload-ended/`,
      { body: {}, write: true },
    );
    if (!ended.ok) {
      // #1244. Après le PUT, la réponse peut se perdre alors que le fichier
      // existe déjà. Seul un refus explicite permet de conclure à l'échec.
      const refused =
        ended.status !== undefined &&
        ended.status >= 400 &&
        ended.status < 500 &&
        ended.status !== 408 &&
        ended.status !== 429;
      return {
        ...failure(
          refused
            ? `The file was sent, but Drive did not accept it: ${ended.message}`
            : DEPOT_A_VERIFIER,
        ),
        identifiers,
      };
    }
    const done = ended.body as { id?: unknown; title?: unknown };
    /*
     * #1246. Fichiers v1.1.1 et v1.2.0 rendent l'élément de l'adresse appelée (`upload_ended`,
     * `ItemSerializer`) : son `id` est celui réservé. Une confirmation sans `id` ne dit rien de plus
     * et reste un succès ; un autre `id` contredit la réservation. Le reçu garde alors la référence
     * réservée, sans lien ni nom tirés de cette réponse, et rien n'est redéposé.
     */
    if (
      done !== null &&
      typeof done === "object" &&
      !Array.isArray(done) &&
      done.id !== undefined &&
      done.id !== null &&
      documentIdSegment(done.id) !== id
    ) {
      return { ...failure(DEPOT_CONTREDIT), identifiers };
    }
    const origin = laSuiteDriveFor(environment)?.driveOrigin ?? "";
    const title = cleanName(done.title, filename);
    return {
      ...asResult(
        [
          `Uploaded [${linkText(title)}](${itemLink(origin, id, false)})`,
          `fileId: ${id}`,
          folderId ? `in folder: ${folderId}` : "at the top level",
          "Drive checks new files before it serves them: it opens in Drive once that check is done.",
        ].join("\n"),
      ),
      identifiers,
    };
  }

  return failure(`Drive has no tool called ${toolName}.`);
}

/**
 * Escouade (#1381, #1400) : un fichier de Fichiers lu pour une copie modifiée, ses droits et son
 * contenu ensemble (`documents/copie-modifiee.ts`). Une seule lecture de l'élément (`GET /items/{id}/`,
 * l'action `retrieve`, ouverte par défaut), avec le jeton de la personne, par la même porte que les
 * autres lectures : elle donne `abilities.update` (les droits, `documents/droits-source.ts`) et
 * l'adresse du contenu de CE fichier, revérifiée comme pour `read_file` (`contentUrlAdmitted`), dont
 * les octets sont téléchargés jusqu'à la limite d'un document. Droits et contenu viennent donc du même
 * élément. Un identifiant qui n'en est pas un, un refus, une réponse illisible ou pour un autre
 * élément donnent un doute, jamais un droit de modifier ; un contenu qui ne se télécharge pas est dit
 * illisible. Rien n'est écrit chez Fichiers. Le traitement par lot (#1059) l'appellera juste avant
 * chaque copie ; rien ne l'appelle encore.
 */
export async function lireSourceFichiers(
  connection: Connection,
  fileId: string,
  environment: Environment = process.env,
): Promise<SourceLue> {
  const nonLu = (droits: DroitsSource) =>
    sourceLue({
      service: "fichiers",
      fichier: fileId,
      droits,
      contenu: { ok: false, refus: "failed" },
    });
  const id = documentIdSegment(fileId);
  if (id === null || id !== fileId) return nonLu(droitsIllisibles("fichiers"));
  const read = await drive(connection, environment, "GET", `/items/${id}/`);
  if (!read.ok) return nonLu(droitsIllisibles("fichiers"));
  const item = read.body as { id?: unknown; url?: unknown } | null;
  if (item?.id !== id) return nonLu(droitsFichiers(null));
  const droits = droitsFichiers(item);
  return sourceLue({
    service: "fichiers",
    fichier: id,
    droits,
    contenu: await contenuPourCopie(connection, environment, item.url, id),
  });
}

/** Le contenu d'un fichier de Fichiers, à l'adresse que son élément vient de donner (#1400). */
async function contenuPourCopie(
  connection: Connection,
  environment: Environment,
  url: unknown,
  id: string,
): Promise<ContenuSource> {
  const origin = laSuiteDriveFor(environment)?.driveOrigin ?? "";
  const target = contentUrlAdmitted(url, origin, id);
  if (!target) return { ok: false, refus: "failed" };
  try {
    const response = await fetch(target, {
      headers: { authorization: `Bearer ${connection.token ?? ""}` },
      redirect: "manual",
      signal: delaiOuArret(REQUEST_TIMEOUT_MS, connection.signal),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return { ok: false, refus: "failed" };
    }
    const octets = await readBytesAtMost(response, MAX_OFFICE_BYTES);
    return octets === null
      ? { ok: false, refus: "too-large" }
      : { ok: true, octets };
  } catch {
    return { ok: false, refus: "failed" };
  }
}
