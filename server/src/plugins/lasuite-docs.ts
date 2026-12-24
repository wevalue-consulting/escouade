// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { createHash } from "node:crypto";
import { OUTCOME_UNKNOWN } from "@openbot/shared/approval-outcomes";
import { de } from "@openbot/shared/elision";
import {
  CREATION_PEUT_ETRE_FAITE,
  CREATION_SANS_CONTENU,
  CREATION_SANS_IDENTIFIANT,
  creationAVerifier,
  ERREUR_DE_DOCS,
  NOTE_RENOMMAGE,
  PARENT_A_LA_CORBEILLE,
  PARENT_ILLISIBLE,
  PARENT_INVALIDE,
  PARENT_NON_RELU,
  PARTAGE_PARENT_CHANGE,
  REPONSE_PERDUE,
  SOUS_PARENT_INTERDIT,
} from "@openbot/shared/lasuite-docs";
import { shownWhole } from "../approvals/types";
import { cutAtCodeUnits } from "../channels/text";
import { cleanText, surUneLigne } from "../documents/pdf-text";
import { avecArret, delaiOuArret, phraseAppelArrete } from "./arret-des-appels";
import { laSuiteFor } from "./catalogue";
import { MAX_STRING_LENGTH } from "./content-governance";
import { attendreAvantDeReessayer } from "./delai-annonce";
import { asResult } from "./google-drive-rest";
import {
  type AccesDocs,
  accesDesDestinataires,
  accesLeMoinsSur,
} from "./lasuite-docs-acces";
import {
  documentIdSegment,
  lienDeDocument,
  longDocsPreview,
} from "./lasuite-docs-card";
import {
  docsTimestampOf,
  fromPassageOf,
  type ListedTitle,
  type MeetingTitle,
  meetingTitleOf,
  sameRoomNote,
  sameTitleNote,
  splitLongPassages,
  transcriptOf,
  transcriptPart,
} from "./lasuite-docs-transcription";
import {
  commeLu,
  markdownLinkTitle,
  markdownText,
  PORTE_UNE_ADRESSE,
  reseauDit,
  sansEchappementMarkdown,
} from "./markdown-link";
import { MAX_RESULT_CHARS, type McpCallResult, type McpTool } from "./mcp";
import { CONNECTION_UNCHANGED } from "./transient";
import type { AccountOfAnswer } from "./transport";

export { documentIdSegment };

// #1327. Seul le transport natif peut attester la lecture. Ni le Markdown,
// ni le résultat d'un autre outil ne peuvent construire cette association.
export type DocsReading = {
  documentId: string;
  fingerprint: string;
  first: number;
  last: number;
  title: string;
  passages: ReturnType<typeof splitLongPassages>;
};
const readings = new WeakMap<object, DocsReading>();
export function docsReadingOf(result: object) {
  return readings.get(result);
}

/**
 * Docs (La Suite numérique) par son API externe : le serveur d'outils du connecteur, dans le
 * processus.
 *
 * Même contrat que `microsoft-graph.ts` (`listTools`, `callTool`), choisi par l'entrée
 * `lasuite-docs` du catalogue. Chaque appel part avec le jeton d'accès de la personne qui demande,
 * délivré à ce déploiement par le fournisseur d'identité de l'administration et obtenu par le magasin
 * à partir de SON jeton de rafraîchissement. Docs le fait vérifier par ce fournisseur (introspection),
 * retrouve la personne et applique ses droits : un appel ne voit que ce qu'elle voit.
 *
 * Côté Docs, l'exploitant de l'instance ouvre le serveur de ressources (`OIDC_RESOURCE_SERVER_ENABLED`),
 * admet ce déploiement (`OIDC_RS_ALLOWED_AUDIENCES`), ajoute `formatted_content` aux actions de
 * `EXTERNAL_API` pour la lecture, `partial_update` pour que le document créé avec son contenu porte
 * son titre sans `.md` (#637), et `CONVERSION_UPLOAD_ENABLED` pour créer un document avec son
 * contenu. Voir `docs/guide/administrateurs.md`.
 *
 * CE QUE CE MODULE NE FAIT PAS, ET C'EST VOULU :
 * - aucune modification, suppression, déplacement ni duplication d'un document existant. Escouade
 *   (#637) : la seule modification est le titre du document que `create_document` vient de créer,
 *   dans le même appel, à l'identifiant que Docs vient de rendre (voir {@link renameCreated}) ;
 * - aucun partage : ni accès, ni invitation, ni réglage du lien ;
 * - aucune requête libre : les chemins sont écrits ici, les identifiants venus du modèle sont des
 *   UUID vérifiés, et aucune adresse de page suivante n'est suivie ;
 * - aucune autre adresse que l'API de la configuration : une connexion qui en nomme une autre est
 *   refusée avant le réseau, et une redirection n'est jamais suivie, pour que le jeton ne parte
 *   jamais ailleurs que chez Docs.
 *
 * La seule écriture, `create_document`, est soumise à la personne à chaque fois (`alwaysAsk` de
 * l'entrée). Les descriptions et les résultats sont écrits pour le modèle, en anglais comme ceux des
 * autres connecteurs. Chaque résultat porte les identifiants touchés (`identifiers`), que le registre
 * d'audit garde à la place du contenu.
 */

/** Assez long pour une conversion de document, assez court pour ne pas tenir un tour ouvert. */
const REQUEST_TIMEOUT_MS = 30_000;

/** Combien de documents une liste rend. */
const PAGE_SIZE = 25;

/**
 * Escouade (#1539) : la dernière page qu'une liste lit, soit 1 000 documents. Au-delà, la personne
 * cherche dans Docs.
 */
const MAX_LIST_PAGE = 40;

/** Escouade (#1539) : l'argument `page` des trois listes, que le modèle reprend de la note. */
const LIST_PAGE_SCHEMA = {
  type: "integer",
  description:
    "The page of this list to read, from 1, as given by the note of the previous page. Omit for the first page.",
} as const;

/**
 * Le plus long titre accepté : Docs en garde 255 caractères, et un document créé avec son contenu
 * prend d'abord pour titre le nom du fichier envoyé, extension `.md` comprise (voir
 * {@link markdownFileName}), avant d'être renommé (#637).
 */
const MAX_TITLE_LENGTH = 252;

/** Le plus long contenu qu'on envoie à la création (Docs refuse au-delà de 2,5 Mo par défaut). */
const MAX_CONTENT_CHARS = 1_000_000;

const TOOLS: readonly McpTool[] = Object.freeze([
  {
    name: "search_documents",
    description:
      'Search, by words in their title, the Docs documents the person was given access to directly (usually top-level ones). A sub-page reached only through its parent is not searched: use list_child_documents on the parent. Returns titles, links, last update and the documentId that read_document takes. A Visio meeting transcription is titled Réunion "<room>" du <YYYY-MM-DD> à <HH:MM> (or Meeting "<room>" on … at …): search the room name. One opened from Transcripts keeps its recording\'s name. Reads only.',
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Text that the titles must contain as written, in one run of characters, case and accents aside. One or two distinctive words find more than a whole title.",
        },
        page: LIST_PAGE_SCHEMA,
      },
      required: ["query"],
    },
  },
  {
    name: "list_recent_documents",
    description:
      "List the Docs documents the person can open, most recently updated first, with titles, links and documentId. Only top-level documents are listed; use list_child_documents for the documents under one. Reads only.",
    inputSchema: { type: "object", properties: { page: LIST_PAGE_SCHEMA } },
  },
  {
    name: "read_document",
    description:
      "Read one Docs document by its documentId: title, dates and its content as Markdown. A long document comes in parts: go on with startCharacter, as the note after each part says. A meeting transcription from Visio or Transcripts comes as numbered passages (speaker, words, and a timestamp only when the source has one), in parts: go on with fromPassage. Reads only.",
    inputSchema: {
      type: "object",
      properties: {
        documentId: {
          type: "string",
          description:
            "The document's id, from a search or a list, or the document's link in this Docs.",
        },
        fromPassage: {
          type: "integer",
          description:
            "For a meeting transcription only: the passage to start from, as given at the end of the previous part. Omit to start at the beginning.",
        },
        startCharacter: {
          type: "integer",
          description:
            "For any other document: the character of its text to start reading from, 1 for the first, as given by the note of the previous part. Omit to start at the beginning. Refused for a meeting transcription (use fromPassage).",
        },
      },
      required: ["documentId"],
    },
  },
  {
    name: "list_child_documents",
    description:
      "List the documents directly under one Docs document (its sub-pages), with titles, links and documentId. Reads only.",
    inputSchema: {
      type: "object",
      properties: {
        documentId: {
          type: "string",
          description:
            "The parent document's id, from a search or a list, or its link in this Docs.",
        },
        page: LIST_PAGE_SCHEMA,
      },
      required: ["documentId"],
    },
  },
  {
    name: "create_document",
    description: `Create a new Docs document in the person's name, with a title and Markdown content, at the top level of their Docs or under a parent document. The person must approve each creation on a card. At the top level, long content is previewed and only the person can open the document until they share it in Docs. Under a parent, everybody who can open the parent can open it at once, so the card must show the entire content (up to ${MAX_STRING_LENGTH} UTF-16 code units). Anything that looks like a password, key or token blocks this creation. If blocked, stop and ask the person before changing the destination, editing or splitting the text. It cannot change, move, share or delete any document, except to give the document it has just created its title. If a creation was cut off or got no answer, the document may already exist under a provisional title ending in .md: look under the parent with list_child_documents, or among the recent documents at the top level, before creating it again.`,
    inputSchema: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description:
            "The document's title, as the person will read it in Docs.",
        },
        content: {
          type: "string",
          description:
            "The document's content, in Markdown (headings, lists, tables, links). Docs shows the title above it: do not repeat the title as a first heading.",
        },
        parentId: {
          type: "string",
          description:
            "The documentId of the document to create it under, or its link in this Docs. Omit only when the intended destination is the top level.",
        },
      },
      required: ["title"],
    },
  },
]);

/**
 * `signal` : Escouade (#379), l'arrêt du tour. Il coupe chaque lecture, celle d'avant la carte
 * comprise, jamais la création (`write`, voir `docs`) : voir `arret-des-appels.ts`.
 */
type Connection = {
  url: string;
  token?: string;
  signal?: AbortSignal;
  /**
   * Escouade (#1413) : cet appel de création a déjà une réponse enregistrée. La lecture d'avant la
   * carte repasse alors par les droits et l'empreinte sans chercher d'homonyme : le document que cet
   * appel a créé n'est pas un doublon de lui-même. `partial` redit la vérification partielle de la
   * carte, pour que l'empreinte reste la même. #1046 : `mayHaveCreated`, la création a pu partir
   * (l'accord consommé, et la réponse n'est pas un refus qui dit que rien n'a été créé, calculé dans
   * `plugin-store/calls.ts`), comme `mayHaveUploaded` pour un dépôt dans Fichiers.
   */
  answeredCreation?: { partial: boolean; mayHaveCreated: boolean };
  /**
   * Escouade (#1416) : cet appel de création est validé et pas encore répondu (sa reprise le vérifie
   * ou l'exécute). `parentAccess` est la ligne « qui le voit » que la carte acceptée a montrée, null
   * à la racine. #1430 : `partial` dit si cette carte annonçait une vérification partielle du titre.
   */
  approvedCreation?: { parentAccess: string | null; partial: boolean };
  /**
   * Escouade (#1046) : une requête faite pour la création, la création elle-même ou une lecture
   * d'avant sa carte. Elle ne dit jamais de redemander plus tard ({@link lectureIndisponible},
   * {@link lectureARedemander}) : une création a pu aboutir, et seule la vérifier d'abord évite un
   * doublon (`ERREUR_DE_DOCS`, `PARENT_NON_RELU`).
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
 * Escouade (#1616) : le caractère où commence la lecture d'un document, de 1 à
 * {@link MAX_DOCS_RESPONSE_CHARS}, ou null. Absent, 1. Un nombre écrit en chiffres passe, comme
 * `fromPassage`.
 */
export function startCharacterOf(value: unknown): number | null {
  if (value === undefined || value === null) return 1;
  const number =
    typeof value === "string" && /^\d{1,7}$/.test(value.trim())
      ? Number(value.trim())
      : value;
  return typeof number === "number" &&
    Number.isInteger(number) &&
    number >= 1 &&
    number <= MAX_DOCS_RESPONSE_CHARS
    ? number
    : null;
}

/** Escouade (#1616) : une part du texte d'un document, en unités UTF-16, de 1 à `total`. */
export type DocumentPart = { from: number; to: number; total: number };

/**
 * Escouade (#1616) : la part du texte qui commence au caractère `start` (à partir de 1) et tient en
 * `limit` caractères, ou `beyond` (la taille du texte) quand `start` est après la fin.
 *
 * Les parts se suivent bout à bout : la suivante commence au caractère `to + 1`, que la note donne.
 * Une part suivie d'une autre finit après la dernière fin de ligne de sa seconde moitié, pour ne
 * couper ni une ligne de tableau ni un titre ; sans fin de ligne, elle va jusqu'à la limite. Une
 * paire de substitution n'est jamais coupée. Chaque part avance d'au moins un caractère.
 */
export function documentPart(
  text: string,
  start: number,
  limit: number,
): DocumentPart | { beyond: number } {
  const total = text.length;
  if (start > total) return { beyond: total };
  let end = Math.min(total, start - 1 + limit);
  if (end < total) {
    const window = text.slice(start - 1, end);
    const newline = window.lastIndexOf("\n");
    if (newline >= Math.floor(limit / 2)) end = start + newline;
    else {
      const last = text.charCodeAt(end - 1);
      if (last >= 0xd800 && last <= 0xdbff && end - 1 >= start) end -= 1;
    }
  }
  return { from: start, to: end, total };
}

/**
 * Escouade (#1616) : la note d'une part, posée APRÈS l'enveloppe des contenus extérieurs
 * (`McpCallResult.note`) : elle vient de nous. Rien que des nombres calculés ici. Une part suivie
 * d'une autre commence par `[truncated`, comme la note des fichiers texte (`text-lines.ts`).
 */
function documentPartNote(part: DocumentPart): string {
  const read = `${part.from} to ${part.to} of the ${part.total} characters of this document's text were read`;
  return part.to < part.total
    ? `[truncated: characters ${read}. To read on, call read_document with the same documentId and startCharacter ${part.to + 1}.]`
    : `[Characters ${read}: the document ends there.]`;
}

/** Un texte non vide, ou null. */
function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * Escouade (#1046) : une lecture à laquelle Docs ou Fichiers répond 5xx. L'application ne répond
 * pas, elle ne refuse rien. La phrase le dit, et que la lecture n'a pas abouti (une liste de
 * Fichiers peut s'arrêter après sa première page), comme celle du service de connexion en panne
 * (`TokenServiceUnavailableError`, `plugin-store/model.ts`), avec la même suite : la connexion n'a
 * pas changé, redemander dans quelques minutes, prévenir un administrateur si cela dure, sans
 * reconnexion. Avant, elle disait « Docs refused this request (503) », sans dire de redemander plus
 * tard. Le détail de l'application vient en dernier, comme le code du fournisseur dans celle du
 * service de connexion.
 *
 * UN OUTIL DE LECTURE SEULEMENT. Une écriture en 5xx a pu aboutir chez l'application, et
 * « redemandez » pourrait la faire deux fois : la création ou le dépôt, et chaque lecture faite pour
 * eux (`pourUneEcriture`), ne reçoivent jamais cette phrase. Une création en 5xx dit où chercher le
 * document (`ERREUR_DE_DOCS`) ; une création ou un dépôt rejoué dont la relecture échoue renvoie à
 * la création ou au dépôt précédent (`PARENT_NON_RELU`, `REFUS_DEPOT.recuInaccessible`) ; les
 * lectures d'avant la carte gardent leur phrase.
 */
export function lectureIndisponible(
  app: "Docs" | "Drive",
  status: number,
  detail: string,
): string {
  return `${app} is unavailable right now (${status}), so this read did not go through. ${CONNECTION_UNCHANGED}${detail ? ` ${app} said: ${detail}.` : ""}`;
}

/**
 * Escouade (#1046, revues de la PR 1699) : la réponse enregistrée d'une création dit-elle que le
 * document a pu être créé (`mayHaveCreated`, lu par `plugin-store/calls.ts`) ? Il faut que l'accord
 * ait été consommé (un refus de la personne ou une demande retirée ont une réponse sans que rien
 * parte), puis une réussite, ou un échec d'après l'envoi qui ne dit pas que rien n'a été fait : la
 * réponse perdue, coupée ou en 5xx (`creationAVerifier`), une réponse sans identifiant, trop longue
 * ou qui n'est pas du JSON, ou une issue inconnue (`OUTCOME_UNKNOWN` : le processus s'est arrêté
 * après avoir pris l'accord, avant d'enregistrer la réponse ; troisième revue de la PR 1699). Tout autre échec dit que rien n'a été créé : un refus de Docs, à tout
 * statut (4xx, 401, 404, 429, faute de conversion), ou un échec d'avant l'envoi (la revérification,
 * l'accès perdu, l'arrêt du tour). La liste dit ce qui a pu créer, et non ce qui n'a rien créé : une
 * phrase nouvelle d'avant l'envoi ne renvoie pas, à tort, à une création peut-être faite.
 */
export function creationPeutEtreFaite(reponse: {
  consommee: boolean;
  erreur: string | null;
}): boolean {
  const { consommee, erreur } = reponse;
  if (!consommee) return false;
  return (
    erreur === null ||
    erreur === OUTCOME_UNKNOWN ||
    creationAVerifier(erreur) !== undefined ||
    erreur === CREATION_SANS_IDENTIFIANT ||
    erreur === REPONSE_TROP_LONGUE ||
    erreur === REPONSE_NON_JSON
  );
}

/**
 * Escouade (#1046) : une lecture restée sans réponse (délai dépassé, adresse injoignable, réponse
 * coupée ou inachevée) chez Docs ou Fichiers. La phrase de la panne reste telle quelle, la cause du
 * réseau comprise, et la même suite que {@link lectureIndisponible} la suit : la connexion n'a pas
 * changé, redemander dans quelques minutes, sans reconnexion. Avant, la lecture s'arrêtait sur la
 * panne, sans dire quoi faire.
 *
 * UN OUTIL DE LECTURE SEULEMENT, comme {@link lectureIndisponible} : une écriture et chaque lecture
 * faite pour elle (`pourUneEcriture`) gardent leur phrase, et une création restée sans réponse dit
 * où la chercher (#1417).
 */
export function lectureARedemander(said: string): string {
  return `${said}${/[.!?]$/.test(said) ? "" : "."} ${CONNECTION_UNCHANGED}`;
}

/**
 * Ce que Docs dit d'une requête refusée, pour le modèle, sans recopier une page entière. `lecture` :
 * une requête qui ne fait que lire (#1046, {@link lectureIndisponible}).
 *
 * #1731 : un 429 dit combien attendre, d'après l'en-tête `Retry-After` de la réponse (borné à une
 * heure, `attendreAvantDeReessayer`), sans le détail de Docs. Avant, « Try again in a moment » : le
 * collègue IA pouvait réessayer aussitôt, ce qui prolonge la limitation. Un 429 reste un refus :
 * Docs n'a rien fait, une création comprise (`creationPeutEtreFaite`).
 */
function refusalFor(
  status: number,
  said: string,
  lecture: boolean,
  response: Response,
): string {
  // Le détail de Docs finit souvent par un point : la phrase n'en met pas un second (#327).
  const detail = said.replace(/[.\s]+$/, "");
  if (status === 401) {
    return "Docs did not accept this person's sign-in. If they have never opened Docs, they must sign in to Docs once; otherwise they reconnect Docs on Connections.";
  }
  if (status === 403) {
    return `Docs refused this request (403)${detail ? `: ${detail}` : ""}. Either the person cannot do this on this document, or the Docs instance does not open this action to its external API (EXTERNAL_API).`;
  }
  if (status === 404) {
    return "Docs has no document with this id that the person can open.";
  }
  if (status === 429) {
    return `Docs is limiting requests right now (429). ${attendreAvantDeReessayer(response)}`;
  }
  if (lecture && status >= 500)
    return lectureIndisponible("Docs", status, detail);
  return `Docs refused this request (${status})${detail ? `: ${detail}` : ""}.`;
}

/**
 * Escouade (#1707) : le document est à la corbeille de Docs. Sa date n'est recopiée que si c'en est
 * une (`AAAA-MM-JJ` en tête), le jour seul : le reste vient de Docs et n'est pas lu.
 *
 * Escouade (#2183) : `restaurable` faux, le document a été supprimé avec un document au-dessus, le seul
 * que Docs v6.1.1 laisse restaurer (`abilities.restore`, vrai si `deleted_at` est le sien).
 */
export function documentALaCorbeille(
  deletedAt: unknown,
  restaurable = true,
): string {
  const jour =
    typeof deletedAt === "string"
      ? /^(\d{4}-\d{2}-\d{2})(?:$|T)/.exec(deletedAt)?.[1]
      : undefined;
  if (!restaurable)
    return `This document was deleted with a document above it, which is in the Docs trash${jour ? ` (deleted on ${jour})` : ""}: Docs lets nobody read it there, not even its owner. Tell the person: they can restore that document from the trash in Docs if they want this one read; this one cannot be restored alone. Do not look for another copy and do not recreate it.`;
  return `This document is in the Docs trash${jour ? ` (deleted on ${jour})` : ""}: Docs lets nobody read it there, not even its owner. Tell the person: they can restore it from the trash in Docs if they want it read. Do not look for another copy and do not recreate it.`;
}

/**
 * Escouade (#1707) : la personne ouvre le document, mais l'instance n'ouvre pas sa lecture à l'API
 * externe : `formatted_content` manque aux actions de `EXTERNAL_API`, dont il n'est pas par défaut.
 */
export const LECTURE_FERMEE_A_L_API =
  "Docs refused to give this document's content (403), although the person can open this document: this Docs instance does not open reading a document's content to its external API (formatted_content is missing from the documents actions of EXTERNAL_API). Only the Docs administrator can change this, for every document: tell the person so, and do not ask them to check their access or to share the document.";

/**
 * Escouade (#1707) : pourquoi Docs refuse (403) la lecture d'un document. Dans Docs v6.1.1, trois
 * causes donnent ce 403 : le document est à la corbeille et la personne en est propriétaire
 * (`formatted_content` lui est fermé, `retrieve` non) ; l'instance n'ouvre pas `formatted_content` à
 * son API externe (refusé avant de lire le document) ; la personne n'y a pas accès. `retrieve`,
 * ouverte par défaut dans `EXTERNAL_API`, les départage : rendu avec `deleted_at`, le document est à
 * la corbeille ; rendu sans, la personne l'ouvre et c'est l'instance. Tout autre réponse (403, 404,
 * panne, réponse illisible) garde la phrase de Docs (`said`), avec ses deux causes. Une lecture seule,
 * avec le jeton de la personne ; rien de ce qu'elle rend n'est recopié, hors la date de corbeille.
 */
async function pourquoiLectureRefusee(
  connection: Connection,
  environment: Environment,
  id: string,
  said: string,
): Promise<string> {
  const lu = await docs(connection, environment, "GET", `/documents/${id}/`);
  if (!lu.ok || lu.body === null || typeof lu.body !== "object") return said;
  const {
    id: rendu,
    deleted_at: corbeille,
    abilities,
  } = lu.body as {
    id?: unknown;
    deleted_at?: unknown;
    abilities?: { restore?: unknown } | null;
  };
  if (rendu !== id) return said;
  if (dateDeCorbeille(corbeille))
    return documentALaCorbeille(corbeille, abilities?.restore !== false);
  return LECTURE_FERMEE_A_L_API;
}

/**
 * Escouade (#2183) : ce que le modèle lit d'un document que Docs dit à la corbeille, ou null s'il n'y
 * est pas ou si Docs ne le dit pas. `deleted_at` y rend `ancestors_deleted_at` (Docs v6.1.1) : une
 * page dont le parent est supprimé a une date aussi.
 */
async function corbeilleDe(
  connection: Connection,
  environment: Environment,
  id: string,
): Promise<string | null> {
  const lu = await docs(connection, environment, "GET", `/documents/${id}/`);
  if (!lu.ok || lu.body === null || typeof lu.body !== "object") return null;
  const {
    id: rendu,
    deleted_at: date,
    abilities,
  } = lu.body as {
    id?: unknown;
    deleted_at?: unknown;
    abilities?: { restore?: unknown } | null;
  };
  return rendu === id && dateDeCorbeille(date)
    ? documentALaCorbeille(date, abilities?.restore !== false)
    : null;
}

/** Vrai quand Docs donne une date de mise à la corbeille (`deleted_at`). */
const dateDeCorbeille = (date: unknown): boolean =>
  date !== null && date !== undefined && date !== "";

/**
 * Le plus long corps de réponse que le serveur lit de Docs, en caractères. `response.json()` gardait
 * toute la réponse en mémoire, quelle qu'en soit la taille, dans le processus qui sert tout le monde.
 * Un document lu en Markdown y tient largement ; le modèle n'en voit de toute façon que le début
 * (`MAX_RESULT_CHARS`).
 */
export const MAX_DOCS_RESPONSE_CHARS = 2_000_000;

/** Une réponse de Docs trop longue pour être lue. */
const REPONSE_TROP_LONGUE = `Docs answered with more than ${MAX_DOCS_RESPONSE_CHARS} characters, which this deployment does not read.`;

/** Une réponse de Docs qui n'est pas du JSON. */
const REPONSE_NON_JSON = "Docs answered with something other than JSON.";

/** Le plus long corps d'une réponse d'erreur lu : son détail est coupé à 300 caractères. */
const MAX_DOCS_ERROR_CHARS = 20_000;

/**
 * Pourquoi un corps de réponse n'a pas été lu : trop long, coupé en route (connexion perdue, délai
 * dépassé pendant la lecture), ou lu en entier mais pas du JSON.
 */
export type UnreadBody = "too_long" | "cut" | "timeout" | "not_json";

/**
 * Le JSON d'une réponse, lu par morceaux. Au-delà de `max` caractères, la lecture s'arrête et le
 * reste n'est pas téléchargé. Décodé comme `response.json()` le décode : UTF-8, sans marque d'ordre.
 * Grist le lit de même (`grist.ts`).
 *
 * Une lecture interrompue (`cut`, `timeout`) se dit à part d'un corps qui n'est pas du JSON
 * (`not_json`) : « Docs a répondu autre chose que du JSON » faisait chercher une faute chez Docs
 * quand c'était le réseau.
 */
export async function jsonWithin(
  response: Response,
  max: number,
): Promise<{ ok: true; value: unknown } | { ok: false; reason: UnreadBody }> {
  const unread = (reason: UnreadBody) => ({ ok: false as const, reason });
  if (!response.body) return unread("not_json");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      if (text.length > max) return unread("too_long");
    }
    text += decoder.decode();
  } catch (error) {
    return unread(
      error instanceof Error &&
        (error.name === "TimeoutError" || error.name === "AbortError")
        ? "timeout"
        : "cut",
    );
  } finally {
    await reader.cancel().catch(() => {});
  }
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return unread("not_json");
  }
}

/** Combien de caractères du détail d'une erreur de Docs ou de Fichiers le modèle lit, comme pour Graph. */
const MAX_ERROR_DETAIL_CHARS = 300;

/**
 * Un nom de champ qui désigne une adresse : `refresh_url`, `redirect_uri`, `refreshUrl`, `href`,
 * `next`… Découpé en mots (`_`, `-`, `.`, espaces, majuscules, et la fin d'un sigle :
 * `URLRefresh`, `HTTPRedirect`, `OIDCCallback`) : il suffit qu'un mot en soit un.
 */
const MOTS_D_ADRESSE = new Set([
  "url",
  "urls",
  "uri",
  "uris",
  "href",
  "link",
  "links",
  "location",
  "redirect",
  "next",
  "callback",
]);

function nommeUneAdresse(nom: string): boolean {
  return commeLu(nom)
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((mot) => MOTS_D_ADRESSE.has(mot));
}

/**
 * Escouade (#367 point 3, #372 point 1) : le détail du corps d'une réponse d'erreur de Docs ou de
 * Fichiers, tel que le modèle le lit et que le registre l'écrit (`failure` de `mcp.call_failed`, qui
 * reprend le début du résultat).
 *
 * Deux formats sont lus : celui de drf-standardized-errors, que Fichiers v1.1.1 rend
 * (`{"type": …, "errors": [{"code", "detail", "attr"}]}`), et celui de Django REST framework, que
 * Docs garde (`{"detail": …}`, `{"champ": ["…"]}`).
 *
 * AUCUN CHAMP D'ADRESSE, QUEL QUE SOIT LE STATUT. Une réponse d'erreur peut porter une adresse : le
 * 401 de session de django-lasuite (`{"error": …, "refresh_url": …}`, #355), le 403 de
 * mozilla-django-oidc (`{"refresh_url": …}`), une adresse de reconnexion silencieuse chez le
 * fournisseur d'identité avec son `state`. Le message d'un 401 ne lit pas le détail, mais celui d'un
 * 403, d'un 400 ou d'un 500 le lit : l'adresse passait. Un champ dont le nom désigne une adresse
 * ({@link nommeUneAdresse}, `attr` compris), ou dont le nom ou la valeur en porte une
 * ({@link PORTE_UNE_ADRESSE}), n'est donc jamais recopié, ni son nom ni sa valeur.
 *
 * LA RÈGLE DE L'ERREUR DE GRAPH (#346 point 4), dans le même ordre : une ligne (`surUneLigne`, puis
 * `trim`), bornée à {@link MAX_ERROR_DETAIL_CHARS} caractères entre deux caractères
 * (`cutAtCodeUnits`), puis son Markdown échappé (`markdownText`). Le nom du champ, que le corps
 * choisit aussi, passe par la même règle. Couper avant d'échapper : une barre oblique posée par
 * l'échappement n'est jamais séparée de ce qu'elle échappe.
 */
export function laSuiteErrorDetail(body: unknown): string {
  if (body === null || typeof body !== "object") return "";
  const parts: string[] = [];
  const keep = (name: string | null, said: string) => {
    if (said === "") return;
    if (name !== null && nommeUneAdresse(name)) return;
    const part = name === null ? said : `${name}: ${said}`;
    /*
     * La règle lit la partie telle qu'elle sera recopiée : sur une ligne, puis sans ses blancs de
     * tête (revue de la PR 525). `commeLu` n'en lit que le début ; des blancs de tête, que le
     * `trim` final retire, y cacheraient l'adresse qui les suit.
     */
    if (PORTE_UNE_ADRESSE.test(commeLu(surUneLigne(part).trim()))) return;
    parts.push(part);
  };
  const errors = (body as { errors?: unknown }).errors;
  if (Array.isArray(errors)) {
    for (const error of errors) {
      if (error === null || typeof error !== "object") continue;
      const { detail, attr } = error as { detail?: unknown; attr?: unknown };
      if (typeof detail !== "string") continue;
      keep(typeof attr === "string" && attr !== "" ? attr : null, detail);
    }
  } else {
    for (const [key, value] of Object.entries(
      body as Record<string, unknown>,
    )) {
      const said = Array.isArray(value)
        ? value.filter((item) => typeof item === "string").join(" ")
        : typeof value === "string"
          ? value
          : "";
      keep(key === "detail" ? null : key, said);
    }
  }
  return markdownText(
    cutAtCodeUnits(
      surUneLigne(parts.join("; ")).trim(),
      MAX_ERROR_DETAIL_CHARS,
    ),
  );
}

/** Le détail d'une réponse d'erreur de Docs, court : {@link laSuiteErrorDetail}. */
async function errorDetail(response: Response): Promise<string> {
  const read = await jsonWithin(response, MAX_DOCS_ERROR_CHARS);
  return laSuiteErrorDetail(read.ok ? read.value : null);
}

/**
 * Escouade (#1417) : où chercher un document dont la création a peut-être abouti, sa réponse perdue.
 * À la racine, la liste des documents récents le montre. Sous un parent, elle ne voit que le premier
 * niveau : seule la liste des enfants du parent (`list_child_documents`) le montre.
 */
function siCreation(method: "GET" | "POST" | "PATCH", path: string): string {
  const parent =
    method === "POST"
      ? /^\/documents\/([0-9a-f-]{36})\/children\/$/.exec(path)?.[1]
      : undefined;
  // #1666 : les phrases partagées avec l'app, qui les dit à la personne dans sa langue.
  const { racine, parent: sous } = CREATION_PEUT_ETRE_FAITE;
  return parent ? `${sous.debut}${parent}${sous.fin}` : racine;
}

/**
 * Une requête à l'API externe de Docs, avec le jeton de la personne, sur un chemin écrit ici.
 *
 * L'adresse de la connexion doit être celle de la configuration La Suite : une autre, venue d'une
 * ligne de la base ou d'un appelant, est refusée avant le réseau. Les redirections ne sont pas
 * suivies, et une réponse 3xx est une erreur : le jeton ne part jamais ailleurs que chez Docs.
 *
 * Escouade (#379) : une lecture s'arrête avec le tour (`connection.signal`), corps compris. `write`,
 * la création d'un document et son renommage (#637) : elle ne reçoit que son délai, et va à son
 * terme une fois partie.
 *
 * Escouade (#637) : un échec rendu par Docs (un statut HTTP) porte ce statut et le détail de Docs
 * (`laSuiteErrorDetail`, déjà nettoyé), pour que l'appelant distingue un refus d'une réponse qui
 * n'est pas arrivée, et dise le refus sans le conseil de `refusalFor`.
 */
async function docs(
  connection: Connection,
  environment: Environment,
  method: "GET" | "POST" | "PATCH",
  path: string,
  options: {
    query?: Record<string, string>;
    body?: FormData | object;
    write?: true;
  } = {},
): Promise<
  | { ok: true; body: unknown }
  | { ok: false; message: string; status?: number; detail?: string }
> {
  const configuration = laSuiteFor(environment);
  if (!configuration) {
    return {
      ok: false,
      message:
        "Docs is not set up on this deployment, so nothing was sent to it.",
    };
  }
  if (connection.url.replace(/\/+$/, "") !== configuration.docsApiUrl) {
    return {
      ok: false,
      message:
        "This connection does not point at this deployment's Docs, so nothing was sent.",
    };
  }
  if (!connection.token) {
    return { ok: false, message: "No credential was available for this call." };
  }

  const url = new URL(`${configuration.docsApiUrl}${path}`);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    url.searchParams.set(key, value);
  }
  const headers: Record<string, string> = {
    authorization: `Bearer ${connection.token}`,
    accept: "application/json",
  };
  let body: FormData | string | undefined;
  if (options.body instanceof FormData) {
    body = options.body;
  } else if (options.body !== undefined) {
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
        ? REPONSE_PERDUE.delai
        : `${REPONSE_PERDUE.injoignable}${reseauDit(error)}`;
    // #1417 : une écriture partie sans réponse a pu aboutir ; une lecture, non. #1046 : un outil de
    // lecture se redemande plus tard ; une lecture faite pour une création garde sa phrase.
    return {
      ok: false,
      message: options.write
        ? `${said}${/[.!?]$/.test(said) ? "" : "."} ${siCreation(method, path)}`
        : connection.pourUneEcriture
          ? said
          : lectureARedemander(said),
    };
  }
  if (response.status >= 300 && response.status < 400) {
    // Le corps d'une redirection n'est pas lu : la connexion est rendue tout de suite.
    await response.body?.cancel().catch(() => {});
    return {
      ok: false,
      message: `Docs answered with a redirect (${response.status}), which was not followed.`,
    };
  }
  if (!response.ok) {
    const detail = await errorDetail(response);
    return {
      ok: false,
      /*
       * #1046 : une création à laquelle Docs, ou le mandataire devant lui, répond 5xx a pu aboutir,
       * comme une création restée sans réponse (#1417) : la phrase dit où la chercher avant de la
       * redemander, sans le détail de Docs, pour que l'app la reconnaisse (`creationAVerifier`).
       */
      message:
        options.write && response.status >= 500
          ? `${ERREUR_DE_DOCS.debut}${response.status}${ERREUR_DE_DOCS.fin} ${siCreation(method, path)}`
          : refusalFor(
              response.status,
              detail,
              !options.write && !connection.pourUneEcriture,
              response,
            ),
      status: response.status,
      detail,
    };
  }
  const parsed = await jsonWithin(response, MAX_DOCS_RESPONSE_CHARS);
  if (!parsed.ok) {
    // #1046 : un outil de lecture se redemande plus tard ; une lecture faite pour une création, non.
    const lue = (said: string) =>
      connection.pourUneEcriture ? said : lectureARedemander(said);
    return {
      ok: false,
      message: {
        too_long: REPONSE_TROP_LONGUE,
        // #1417, #1430 : seule une écriture a pu créer quelque chose ; une lecture le dit sans plus.
        timeout: options.write
          ? `${REPONSE_PERDUE.finDeReponse} ${siCreation(method, path)}`
          : lue(REPONSE_PERDUE.finDeReponse),
        cut: options.write
          ? `${REPONSE_PERDUE.coupee} ${siCreation(method, path)}`
          : lue(REPONSE_PERDUE.coupee),
        not_json: REPONSE_NON_JSON,
      }[parsed.reason],
    };
  }
  if (parsed.value === null) {
    return {
      ok: false,
      message: REPONSE_NON_JSON,
    };
  }
  return { ok: true, body: parsed.value };
}

/**
 * Escouade (#74) : l'adresse du compte Docs auquel ce jeton appartient (`GET users/me/`), ou null
 * quand Docs ne la dit pas. Lue au retour d'un consentement, avant de ranger le jeton.
 *
 * Docs connaît une personne quand elle s'y est déjà connectée : son adresse vient alors du
 * fournisseur d'identité. Docs ne crée pas de compte depuis l'API externe : sinon il refuse le jeton,
 * et la connexion est refusée faute de compte connu, ce que ferait de toute façon chaque appel.
 * L'action `get_me` doit rester ouverte dans `EXTERNAL_API` (elle l'est par défaut).
 *
 * Escouade (#1431) : ce refus (401) rend `unknown_to_vendor`, comme pour Fichiers (#1415). Le jeton
 * vient d'être délivré à la personne par le fournisseur d'identité de Docs ; Docs le refuse quand il
 * ne connaît pas encore cette personne, qui ne l'a jamais ouvert (`refusalFor` lit le 401 de la même
 * façon). La personne lit alors d'ouvrir Docs une fois, puis de reconnecter. Le 401 « session du
 * navigateur » de Fichiers (#355) vient de sa recherche indexée, pas de `users/me/` : Docs n'en a pas.
 */
export async function accountOf(
  connection: Connection,
  environment: Environment = process.env,
): Promise<AccountOfAnswer> {
  const answer = await docs(connection, environment, "GET", "/users/me/");
  if (!answer.ok) return answer.status === 401 ? "unknown_to_vendor" : null;
  const email = (answer.body as { email?: unknown } | null)?.email;
  return typeof email === "string" && email.trim() !== "" ? [email] : null;
}

/**
 * #1151. L'accès de chaque destinataire aux documents qu'un courriel cite, lu avec le jeton de la
 * personne : son adresse (`GET users/me/`), puis par document ce que la carte d'une création lit
 * déjà (`GET documents/{id}/`, l'action `retrieve`), et la liste des accès
 * (`GET documents/{id}/accesses/`), que Docs n'ouvre à son API externe que si l'exploitant y ajoute
 * `document_access` avec l'action `list`. Fermée, la route n'existe pas (404) : l'accès reste
 * inconnu, sauf un document public ou à un seul accès. Aucune écriture, ni partage, ni invitation.
 * Rien de ce qui est lu n'est gardé : la réponse ne porte que les trois mots par adresse
 * (`lasuite-docs-acces.ts`).
 */
export async function lireAccesDocs(
  connection: Connection,
  documentIds: readonly string[],
  adresses: readonly string[],
  environment: Environment = process.env,
): Promise<Map<string, AccesDocs>> {
  const moi = await docs(connection, environment, "GET", "/users/me/");
  const email = moi.ok
    ? (moi.body as { email?: unknown } | null)?.email
    : undefined;
  const parDocument: Map<string, AccesDocs>[] = [];
  for (const id of documentIds) {
    const segment = documentIdSegment(id);
    if (!segment || connection.signal?.aborted) {
      parDocument.push(new Map());
      continue;
    }
    const document = await docs(
      connection,
      environment,
      "GET",
      `/documents/${segment}/`,
    );
    const acces = document.ok
      ? await docs(
          connection,
          environment,
          "GET",
          `/documents/${segment}/accesses/`,
        )
      : undefined;
    parDocument.push(
      accesDesDestinataires(
        {
          moi: typeof email === "string" ? email : null,
          document:
            document.ok && document.body && typeof document.body === "object"
              ? document.body
              : null,
          acces: acces?.ok ? acces.body : null,
        },
        adresses,
      ),
    );
  }
  return accesLeMoinsSur(parDocument, adresses);
}

type ListedDocument = {
  id?: unknown;
  title?: unknown;
  /** Escouade (#1413) : 1 au premier niveau de Docs. */
  depth?: unknown;
  /** Escouade (#1489) : départage deux documents de même titre ({@link sameTitleNote}). */
  created_at?: unknown;
  updated_at?: unknown;
  numchild?: unknown;
};

/** Le lien d'un document dans l'interface de Docs. */
export function documentLink(origin: string, id: string): string {
  return `${origin}/docs/${id}/`;
}

/**
 * Un titre lisible dans un lien Markdown, sur une ligne, qui ne détourne pas le lien : la règle
 * partagée avec Fichiers ({@link markdownLinkTitle}). Le titre d'un document vient de qui l'a écrit,
 * et le modèle le lit : `surUneLigne`, donc `cleanText` (caractères invisibles, forçages de
 * direction, étiquettes, #346 point 2), et toute fin de ligne en espace, NEL, U+2028 et U+2029
 * compris (#346 point 7), puis `markdownLinkText` (revue de la PR 332).
 */
const linkText = markdownLinkTitle;

/**
 * Une ligne de liste par document, et les identifiants listés.
 *
 * Escouade (#1314) : un titre de Visio dit ce qu'est le document (la transcription d'une réunion, ou
 * son résumé), sa salle, sa date et son heure, pour départager deux réunions de même nom
 * ({@link sameRoomNote}). Escouade (#1489) : les titres listés, avec leurs dates de création et de
 * modification, départagent deux documents de même titre qui n'est pas celui d'une réunion Visio
 * ({@link sameTitleNote}) ; la ligne de liste, elle, ne change pas.
 */
function documentLines(
  origin: string,
  documents: readonly ListedDocument[],
): {
  lines: string[];
  ids: string[];
  meetings: MeetingTitle[];
  titles: ListedTitle[];
} {
  const lines: string[] = [];
  const ids: string[] = [];
  const meetings: MeetingTitle[] = [];
  const titles: ListedTitle[] = [];
  for (const document of documents.slice(0, PAGE_SIZE)) {
    const id = documentIdSegment(document.id);
    if (!id) continue;
    ids.push(id);
    const title = typeof document.title === "string" ? document.title : "";
    titles.push({
      id,
      title,
      createdAt: docsTimestampOf(document.created_at),
      updatedAt: docsTimestampOf(document.updated_at),
    });
    const parts = [
      `[${linkText(title)}](${documentLink(origin, id)})`,
      `documentId: ${id}`,
    ];
    if (typeof document.updated_at === "string")
      parts.push(`updated: ${document.updated_at}`);
    if (typeof document.numchild === "number" && document.numchild > 0)
      parts.push(`sub-pages: ${document.numchild}`);
    const meeting = meetingTitleOf(title);
    if (meeting) {
      meetings.push(meeting);
      parts.push(
        meeting.kind === "transcript"
          ? `Visio meeting transcription, recorded ${meeting.date} at ${meeting.time}`
          : `Visio summary of the meeting of ${meeting.date} at ${meeting.time}, not its transcription`,
      );
    }
    lines.push(`- ${parts.join(" — ")}`);
  }
  return { lines, ids, meetings, titles };
}

/** Les documents d'une réponse de liste de Docs (paginée ou non). */
function listedDocuments(body: unknown): ListedDocument[] {
  if (Array.isArray(body)) return body as ListedDocument[];
  if (body !== null && typeof body === "object") {
    const results = (body as { results?: unknown }).results;
    if (Array.isArray(results)) return results as ListedDocument[];
  }
  return [];
}

/**
 * Escouade (#1539) : la page demandée d'une liste, de 1 à {@link MAX_LIST_PAGE}, ou null. Absente,
 * la première.
 */
function listPageOf(value: unknown): number | null {
  if (value === undefined || value === null) return 1;
  const number =
    typeof value === "string" && /^\d{1,3}$/.test(value.trim())
      ? Number(value.trim())
      : value;
  return typeof number === "number" &&
    Number.isInteger(number) &&
    number >= 1 &&
    number <= MAX_LIST_PAGE
    ? number
    : null;
}

/** Le nombre de documents que Docs annonce pour toute la liste, ou null. */
function listedCount(body: unknown): number | null {
  if (body === null || typeof body !== "object" || Array.isArray(body))
    return null;
  const count = (body as { count?: unknown }).count;
  return typeof count === "number" && Number.isSafeInteger(count) && count >= 0
    ? count
    : null;
}

/** Docs annonce une page suivante : seule sa présence compte, son adresse n'est jamais suivie. */
function hasNextPage(body: unknown): boolean {
  return (
    body !== null &&
    typeof body === "object" &&
    !Array.isArray(body) &&
    text((body as { next?: unknown }).next) !== null
  );
}

/**
 * Escouade (#1769) : pour chaque guillemet ouvrant, les fermants qui entourent avec lui toute une
 * requête. Le français ouvre par « et ferme par », l'anglais par “ et ”, l'allemand par „ et “ ; un
 * clavier ou un modèle met aussi des guillemets droits, ou deux fois le même guillemet courbe.
 */
const GUILLEMETS_FERMANTS: Readonly<Record<string, string>> = Object.freeze({
  '"': '"',
  "'": "'",
  "«": "»",
  "»": "«",
  "“": "”",
  "”": "”",
  "‘": "’",
  "’": "’",
  "„": "“”",
});

/**
 * Escouade (#1769) : le titre cherché dans Docs ou dans Fichiers, sans les guillemets qui entourent
 * toute la requête. Docs et Fichiers cherchent par `unaccent__icontains` (`core/api/filters.py`,
 * `title`) : le titre doit contenir la requête telle quelle. Un modèle met souvent un titre exact entre
 * guillemets, que Docs cherchait alors avec ses guillemets : rien ne les contient, et la réponse disait
 * le document introuvable. Un guillemet dans la requête (`Réunion "littoral"`) reste : seuls partent
 * ceux qui l'entourent tout entière, et l'espace (insécable comprise) qui les sépare du texte.
 */
export function titreCherche(requete: string): {
  titre: string;
  sansGuillemets: boolean;
} {
  let titre = requete.trim();
  let sansGuillemets = false;
  for (;;) {
    const fermants = GUILLEMETS_FERMANTS[titre.charAt(0)];
    if (!fermants || titre.length < 3 || !fermants.includes(titre.at(-1) ?? ""))
      break;
    const dedans = titre.slice(1, -1).trim();
    if (dedans === "") break;
    titre = dedans;
    sansGuillemets = true;
  }
  return { titre, sansGuillemets };
}

/** Escouade (#1769) : la phrase qui dit au modèle que les guillemets de sa requête sont partis. */
export function guillemetsRetires(
  service: "Docs" | "Drive",
  titre: string,
): string {
  return `The quotation marks around the query were removed: ${service} searched for ${JSON.stringify(titre)}.`;
}

/**
 * Escouade (#1769) : ce qu'une recherche vide de plusieurs mots, ou avec une apostrophe, ne prouve
 * pas. Docs et Fichiers cherchent la requête d'un seul tenant : des mots dans un autre ordre, séparés
 * par d'autres, ou une apostrophe droite devant un titre à apostrophe typographique (« Plan d’action »)
 * ne trouvent rien, et le modèle concluait que le document n'existait pas. Vide pour un seul mot sans
 * apostrophe : la réponse vide garde alors son texte.
 */
export function rechercheDUnSeulTenant(
  service: "Docs" | "Drive",
  titre: string,
): string {
  const raisons = [
    ...(/\s/.test(titre)
      ? ["words in another order or with other words between them"]
      : []),
    ...(/['’ʼ`]/.test(titre)
      ? ["an apostrophe typed differently (' or ’)"]
      : []),
  ];
  if (raisons.length === 0) return "";
  return `No ${service === "Drive" ? "name" : "title"} contains ${JSON.stringify(titre)} as written: ${service} looks for the query as one run of characters, so ${raisons.join(", or ")} may not match. Search again with one distinctive word before concluding that it is absent.`;
}

type ListTool =
  | "search_documents"
  | "list_recent_documents"
  | "list_child_documents";

/**
 * Une liste de Docs, une page à la fois.
 *
 * Escouade (#1539) : Docs pagine ses listes (20 par défaut dans Docs 6.1.1). La page est demandée
 * avec sa taille ({@link PAGE_SIZE}) ; quand Docs annonce une suite, le modèle le lit dans la note,
 * avec l'appel qui lit la page suivante, et ne conclut pas qu'un document manque. Sous un parent,
 * Docs rend les sous-pages de la plus ancienne à la plus récente (voir {@link homonyme}) : la note
 * le dit, et nomme la dernière page. L'adresse `next` de Docs n'est jamais suivie : la page suivante
 * est redemandée ici, sur le même chemin.
 */
async function listResult(
  connection: Connection,
  environment: Environment,
  tool: ListTool,
  path: string,
  query: Record<string, string>,
  empty: string,
  pageArgument: unknown,
  /** Escouade (#1769) : une phrase lue avant les documents trouvés. */
  avant = "",
): Promise<McpCallResult> {
  const page = listPageOf(pageArgument);
  if (page === null)
    return failure(
      `page must be a whole number from 1 to ${MAX_LIST_PAGE}, as given by the note of the previous page.`,
    );
  const result = await docs(connection, environment, "GET", path, {
    query: { ...query, page_size: String(PAGE_SIZE), page: String(page) },
  });
  if (!result.ok) {
    // Escouade (#2183) : Docs refuse (403) les sous-pages d'un document à la corbeille sans le dire.
    const parent = /^\/documents\/([0-9a-f-]{36})\/children\/$/.exec(path)?.[1];
    if (parent && result.status === 403) {
      const dit = await corbeilleDe(connection, environment, parent);
      if (dit !== null) return failure(dit);
    }
    // Docs répond 404 (« Invalid page. ») à une page au-delà de la fin de la liste.
    if (page > 1 && result.status === 404)
      return failure(
        `This list has no page ${page}: it ends before. Call ${tool} again without page to read it from the start. Do not assume a document is absent.`,
      );
    return failure(result.message);
  }
  const origin = laSuiteFor(environment)?.docsOrigin ?? "";
  const { lines, ids, meetings, titles } = documentLines(
    origin,
    listedDocuments(result.body),
  );
  const more = hasNextPage(result.body);
  if (lines.length === 0 && !more)
    return asResult(
      page === 1
        ? empty
        : `Page ${page} of this list has no document. Call ${tool} again without page to read it from the start.`,
    );
  if (avant && lines.length) lines.unshift(avant, "");
  const note = sameRoomNote(meetings);
  if (note) lines.push("", note);
  const titleNote = sameTitleNote(titles);
  if (titleNote) lines.push("", titleNote);
  const answer = {
    ...asResult(
      lines.length
        ? lines.join("\n")
        : "No document could be shown on this page.",
    ),
    ...(ids.length ? { identifiers: { documentIds: ids } } : {}),
  };
  if (!more) return answer;
  const count = listedCount(result.body);
  const pages =
    count !== null && count > 0 ? Math.ceil(count / PAGE_SIZE) : null;
  const where =
    pages !== null
      ? `This is page ${page} of ${pages} (${count} documents in all).`
      : `This is page ${page}.`;
  const order =
    tool !== "list_child_documents"
      ? ""
      : ` Docs lists sub-pages from the oldest to the most recent: the most recent are on ${pages !== null ? `page ${pages}` : "the last page"}.`;
  const next =
    page < MAX_LIST_PAGE
      ? ` To read on, call ${tool} with the same arguments and page ${page + 1}.`
      : " No further page is read here: the person checks the rest in Docs.";
  return {
    ...answer,
    truncated: true,
    note: `Partial Docs list. Do not assume a document is absent. ${where}${order}${next}`,
  };
}

/**
 * Escouade (#1314) : l'identifiant d'un document, donné tel quel ou par son lien dans le Docs de ce
 * déploiement (`<origine>/docs/<id>/`, une personne colle souvent le lien reçu par courriel). Un lien
 * vers une autre adresse n'est pas lu : rien n'est demandé à Docs pour lui. Le lien n'est jamais
 * suivi, seul l'identifiant en est tiré. #1749 : le parent d'une création (`parentId`) et le document
 * dont on liste les sous-pages se donnent de même.
 */
export function documentIdFrom(value: unknown, origin: string): string | null {
  const id = documentIdSegment(value);
  if (id || origin === "") return id;
  const lien = lienDeDocument(value);
  if (!lien) return null;
  let docsOrigin: string;
  try {
    docsOrigin = new URL(origin).origin;
  } catch {
    return null;
  }
  return lien.origin === docsOrigin ? lien.id : null;
}

/**
 * Un titre de document venu du modèle, prêt pour Docs, ou null.
 *
 * Docs prend le titre d'un document importé dans le nom de son fichier, dont Django ne garde que ce
 * qui suit la dernière barre : une barre est donc remplacée par un tiret, pour que « Compte rendu
 * 2026/12 » ne devienne pas « 12 ».
 */
export function documentTitle(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value
    // biome-ignore lint/suspicious/noControlCharactersInRegex: les retirer est le but.
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/[/\\]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned === "" || cleaned.length > MAX_TITLE_LENGTH) return null;
  return cleaned;
}

/**
 * Le nom du fichier Markdown qui porte le contenu d'un document à créer.
 *
 * Docs v6.1.1 refuse un fichier dont l'extension n'est pas `.md` ou `.docx`
 * (`CONVERSION_FILE_EXTENSIONS_ALLOWED`) et donne au document le nom du fichier tel quel : le titre
 * d'un document créé avec son contenu finit donc par `.md`. Docs ne laisse pas, dans le même appel,
 * choisir un autre titre (`_apply_uploaded_file_conversion` écrase `title`) : Escouade (#637) le
 * renomme ensuite ({@link renameCreated}).
 */
export function markdownFileName(title: string): string {
  return /\.md$/i.test(title) ? title : `${title}.md`;
}

/**
 * Escouade (#637) : donner au document que `create_document` vient de créer le titre que la carte a
 * montré, quand Docs en a écrit un autre (le nom du fichier Markdown, `.md` compris).
 *
 * Docs v6.1.1 : `PATCH /external_api/v1.0/documents/{id}/`, l'action `partial_update` du
 * `DocumentViewSet` (son `UpdateModelMixin`), que l'API externe n'ouvre pas par défaut :
 * l'exploitant l'ajoute aux actions `documents` de `EXTERNAL_API` (`settings.py`), sinon Docs
 * répond 403 (`ResourceServerClientPermission`). Il faut aussi pouvoir modifier le document
 * (l'aptitude `partial_update`) : c'est le cas de qui vient de le créer, au premier niveau (il en
 * est propriétaire) comme sous un parent (il y crée parce qu'il peut modifier le parent, et l'enfant
 * en hérite). Dans le `DocumentSerializer`, `title` est le seul champ modifiable que ce corps porte.
 *
 * Ce que cet appel ne fait jamais : viser un autre document que celui que Docs vient de rendre
 * (`id`, un UUID vérifié, jamais un argument du modèle), ni envoyer autre chose que le titre.
 * Comme la création, il va à son terme une fois parti (`write`) : un arrêt du tour entre les deux
 * laisserait le document mal nommé.
 */
async function renameCreated(
  connection: Connection,
  environment: Environment,
  id: string,
  title: string,
): Promise<{ ok: true; title: string } | { ok: false; note: string }> {
  const renamed = await docs(
    connection,
    environment,
    "PATCH",
    `/documents/${id}/`,
    { body: { title }, write: true },
  );
  if (renamed.ok) {
    const written = (renamed.body as { title?: unknown } | null)?.title;
    return {
      ok: true,
      title:
        typeof written === "string" && written.trim() !== "" ? written : title,
    };
  }
  return { ok: false, note: renameNote(renamed.status, renamed.detail) };
}

/**
 * Escouade (#637, revue de la PR 644) : la note d'un renommage qui n'a pas abouti, juste pour chaque
 * cas. Le document existe : la seule relance que le modèle pourrait tenter est une nouvelle
 * création, donc un doublon. La note ne reprend donc aucun conseil de `refusalFor` ou de `docs`
 * (« Try again in a moment », « list the recent documents before trying again »), ni la phrase du
 * 404 (« no document with this id »), qui contredirait la création.
 *
 * - Pas de réponse lisible, ou un statut 5xx (souvent un mandataire : le renommage a pu avoir lieu)
 *   : Docs n'a pas confirmé, le titre finit peut-être encore par `.md`.
 * - 403 : refusé ; l'action `partial_update` est sans doute fermée, la note dit quoi ouvrir.
 * - Tout autre statut 4xx : non renommé, avec le statut et le détail de Docs, sans conseil.
 */
function renameNote(status: number | undefined, detail = ""): string {
  const said = detail.replace(/[.\s]+$/, "");
  const answered = `${status}${said ? `: ${said}` : ""}`;
  const what =
    status === undefined || status >= 500
      ? `Docs did not confirm that it was renamed${status === undefined ? "" : ` (it answered ${status})`}, so its title in Docs may still end in .md`
      : status === 403
        ? `Docs refused to rename it (403${said ? `: ${said}` : ""}), so its title in Docs ends in .md. This Docs instance probably does not open renaming to its external API: to name documents created with content without .md, the Docs administrator adds partial_update to the documents actions of EXTERNAL_API`
        : `Docs did not rename it (it answered ${answered}), so its title in Docs ends in .md`;
  // #1414 : la conversation reconnaît cette note à son début et à sa fin (`shared/lasuite-docs.ts`).
  return `${NOTE_RENOMMAGE.debut}${what}${NOTE_RENOMMAGE.fin}`;
}

/**
 * Escouade (#1413) : un document de même titre au même endroit arrête la création avant la carte,
 * comme un homonyme dans un dossier de Fichiers (#1081). Une reprise ou une demande répétée ne crée
 * donc pas un second compte rendu à côté du premier. Les titres sont comparés tels que Docs les
 * écrit (`documentTitle`), et un document dont le renommage a échoué garde « .md » (`renameNote`) :
 * il compte aussi.
 */
export function refusDocumentHomonyme(lien: string): string {
  return `Un document porte déjà ce titre à cet endroit dans Docs : ${lien}. Aucun document créé, et aucun autre ne doit l'être sous un titre voisin sans une demande explicite de la personne. Ouvrez-le pour le compléter, ou demandez un autre titre si un second document est voulu.`;
}

/** Escouade (#1413) : la carte le dit quand la recherche d'un homonyme n'a pas pu aller au bout. */
export const VERIFICATION_TITRE_PARTIELLE =
  "Vérification partielle. Un document du même titre peut déjà exister à cet endroit. Vérifiez dans Docs avant d'autoriser la création.";

/** Docs 6.1.1 pagine par 20, jusqu'à 200 avec `page_size` (`core/api/viewsets.py`, `Pagination`). */
const HOMONYME_PAGE = 200;
/** Au-delà, la vérification est dite partielle sur la carte. */
const HOMONYME_PAGES = 5;

/**
 * Escouade (#1413) : un titre tel que la comparaison le lit, pour le titre proposé comme pour ceux de
 * la liste. La même mise en forme que `documentTitle` (une barre devient un tiret, les blancs sont
 * resserrés), sur une ligne, sans tenir compte de la casse : « Compte rendu » et « compte rendu » sont
 * le même document pour la personne.
 */
function titreCompare(value: string): string {
  const ligne = surUneLigne(value);
  return (documentTitle(ligne) ?? ligne.trim()).toLocaleLowerCase("fr");
}

/** Un espace ou une tabulation, les seuls blancs d'un titre Markdown. */
const blanc = (signe: string | undefined) => signe === " " || signe === "\t";

/**
 * La position qui suit les lignes vides (blancs et `\r` seulement) à partir de `debut`. Un seul
 * passage sur le texte, sans expression rationnelle : le contenu va jusqu'à un million de signes.
 */
function apresLignesVides(content: string, debut: number): number {
  let ligne = debut;
  for (let i = debut; i < content.length; i += 1) {
    const signe = content[i];
    if (signe === "\n") ligne = i + 1;
    else if (!blanc(signe) && signe !== "\r") return ligne;
  }
  return ligne;
}

/**
 * Le texte d'un titre de niveau 1 (`# …`, jusqu'à trois espaces devant, sa suite de `#` fermante
 * facultative), ou null. La ligne est déjà bornée en longueur.
 */
function texteDuTitre(ligne: string): string | null {
  let i = 0;
  while (i < 3 && ligne[i] === " ") i += 1;
  if (ligne[i] !== "#") return null;
  i += 1;
  if (i < ligne.length && !blanc(ligne[i])) return null;
  let fin = ligne.length;
  while (fin > i && (blanc(ligne[fin - 1]) || ligne[fin - 1] === "\r"))
    fin -= 1;
  let diese = fin;
  while (diese > i && ligne[diese - 1] === "#") diese -= 1;
  if (diese < fin && (diese === i || blanc(ligne[diese - 1]))) fin = diese;
  return ligne.slice(i, fin).trim();
}

/**
 * Escouade (#1576) : le contenu à envoyer à Docs, sans son premier titre quand celui-ci redit le
 * titre du document. Docs montre le titre au-dessus du contenu et convertit `# …` en titre de
 * niveau 1 : un compte rendu rédigé dans la conversation, qui commence par son titre, le montrait
 * deux fois. Seule la première ligne non vide est lue, et seulement si elle tient dans la longueur
 * d'un titre (revue de la PR 1579 : une expression sur le contenu entier prenait un temps
 * quadratique). Le titre doit être le même, majuscules comprises, une fois écrit comme Docs
 * l'écrira (`documentTitle`). Un titre de niveau 1 différent, un titre de niveau 2 ou un titre plus
 * bas dans le texte restent.
 */
export function sansTitreRepete(content: string, title: string): string {
  const debut = apresLignesVides(content, 0);
  const saut = content.indexOf("\n", debut);
  const fin = saut === -1 ? content.length : saut;
  if (fin - debut > MAX_TITLE_LENGTH + 16) return content;
  const texte = texteDuTitre(content.slice(debut, fin));
  if (texte === null) return content;
  const attendu = documentTitle(title);
  if (attendu === null || documentTitle(texte) !== attendu) return content;
  return content.slice(apresLignesVides(content, saut === -1 ? fin : saut + 1));
}

/**
 * Escouade (#1413) : le document de même titre parmi ceux que liste `path`, ou `partial` quand la
 * liste n'a pas pu être lue en entier. Le titre proposé n'est jamais envoyé à Docs en filtre avant
 * l'accord, comme pour Fichiers : la liste est lue, et comparée ici. À la racine (`racine`), la liste
 * de Docs garde le plus haut document lisible de chaque arbre, qui peut être une sous-page : seuls
 * ceux de profondeur 1 comptent (`depth`, `ListDocumentSerializer` de Docs 6.1.1). Un 401 dit que
 * Docs n'accepte pas la connexion de la personne : la création échouerait aussi, et son message
 * (première visite comprise) est rendu tel quel.
 */
async function homonyme(
  connection: Connection,
  environment: Environment,
  path: string,
  query: Record<string, string>,
  titre: string,
  racine: boolean,
): Promise<{ id: string | null; partial: boolean } | { refusal: string }> {
  const cherche = titreCompare(titre);
  for (let page = 1; page <= HOMONYME_PAGES; page += 1) {
    const lu = await docs(connection, environment, "GET", path, {
      query: {
        ...query,
        /*
         * #1430 : à la racine, par date de création et non de modification (le tri par défaut de
         * Docs) : un document modifié pendant la lecture ne glisse pas d'une page à l'autre. Le plus
         * récent d'abord : une liste trop longue pour être lue en entier couvre encore les dernières
         * créations, où un doublon d'une création redemandée se trouve. Sous un parent, Docs 6.1.1
         * ignore `ordering` (l'action `children` trie par `path`, du plus ancien au plus récent, un
         * ordre qu'une modification ne change pas) : rien n'est envoyé.
         */
        ...(racine ? { ordering: "-created_at" } : {}),
        page_size: String(HOMONYME_PAGE),
        page: String(page),
      },
    });
    if (!lu.ok)
      return lu.status === 401
        ? { refusal: lu.message }
        : { id: null, partial: true };
    for (const document of listedDocuments(lu.body)) {
      if (racine && typeof document.depth === "number" && document.depth !== 1)
        continue;
      if (typeof document.title !== "string") continue;
      const listed = titreCompare(document.title);
      if (listed === cherche || listed === `${cherche}.md`) {
        const id = documentIdSegment(document.id);
        if (id) return { id, partial: false };
      }
    }
    const next =
      lu.body !== null && typeof lu.body === "object" && !Array.isArray(lu.body)
        ? (lu.body as { next?: unknown }).next
        : null;
    if (typeof next !== "string" || next === "")
      return { id: null, partial: false };
  }
  return { id: null, partial: true };
}

/** Les seules clés que `create_document` lit, dans l'ordre où la carte les montre. */
const CREATE_KEYS = ["title", "content", "parentId"] as const;

/**
 * Escouade (#73) : qui verrait le document créé sous ce parent, dit sur la carte. `computed_link_reach`
 * plutôt que `link_reach` : l'enfant d'un document public est public, même si son propre lien est
 * restreint. `nb_accesses_ancestors` compte les accès du document et de ses ancêtres, directs compris
 * (`Document.get_nb_accesses`, Docs v6.1.1) : un enfant en hérite. « de » suit la règle commune
 * (#760) : « Visible d'accès nommés… », « Visible de 3 accès… ».
 */
export function parentAccessLine(parent: {
  computed_link_reach?: unknown;
  nb_accesses_ancestors?: unknown;
}): string {
  const count = parent.nb_accesses_ancestors;
  const known =
    typeof count === "number" && Number.isInteger(count) && count >= 0;
  const named = !known
    ? "accès nommés dont Docs n'a pas donné le nombre"
    : count === 1
      ? "1 accès nommé (une personne ou une équipe)"
      : `${count} accès nommés (personnes ou équipes)`;
  const visible = `Visible ${de(named)}`;
  const reach = parent.computed_link_reach;
  if (reach === "restricted")
    return `${visible}, et ${known && count === 1 ? "de lui seul" : "d'eux seuls"}.`;
  if (reach === "authenticated")
    return `${visible}, et de toute personne connectée qui a le lien.`;
  if (reach === "public")
    return `${visible}, et de toute personne qui a le lien, même sans compte.`;
  return `${visible} ; Docs n'a pas dit qui d'autre a accès par le lien.`;
}

/**
 * Escouade (#73) : les arguments d'une création tels que la carte de validation les montre, lus
 * avant elle.
 *
 * Sous un parent, ce que crée `create_document` est aussitôt visible de ceux qui ont accès au parent.
 * C'est le chemin d'exfiltration réel : le modèle lit un document privé, puis le recrée sous un parent
 * largement partagé. La carte nommait le parent par son seul identifiant ; elle montre maintenant son
 * titre (« Parent title ») et qui le voit (« Parent access »), lus avec le jeton de la personne, en
 * une lecture (`GET /documents/{id}/`, l'action `retrieve` de l'API externe, ouverte par défaut).
 *
 * Les arguments sont reconstruits à partir des seules clés que l'outil lit (`title`, `content`,
 * `parentId`), suivies de ce qui a été lu : une ligne « Parent title » écrite par le modèle, sous
 * quelque orthographe que ce soit (`parent_title`, `ParentTitle`), n'arrive jamais sur la carte, même
 * au premier niveau. Ces lignes entrent dans l'empreinte de l'action : un parent renommé ou partagé
 * entre la carte et la reprise fait refuser la reprise.
 *
 * Refusé avant la carte, pour que la personne ne valide jamais ce que Docs refuserait ensuite : un
 * parent qui ne se lit pas (supprimé, sans accès, identifiant mal formé), ou sous lequel elle ne peut
 * pas créer (`abilities.children_create`). Refusé aussi quand un document de même titre est déjà là
 * où celui-ci serait créé (#1413, `sansHomonyme`) : sous le parent, ou à la racine parmi les documents
 * que la personne a créés. La connexion s'ouvre donc pour toute création au titre valable.
 */
export async function readBeforeApproval(
  toolName: string,
  args: Record<string, unknown>,
  connection: () => Promise<Connection>,
  environment: Environment = process.env,
  /** #1430 : le délai de toute la lecture d'avant la carte ; un test le raccourcit. */
  delaiLectureMs: number = REQUEST_TIMEOUT_MS,
): Promise<{ args: Record<string, unknown> } | { refusal: string } | null> {
  if (toolName !== "create_document") return null;
  // #1046 : ces lectures sont faites pour une création : elles ne disent jamais de redemander plus tard.
  const pourLaCreation = async (): Promise<Connection> => ({
    ...(await connection()),
    pourUneEcriture: true,
  });
  const shown: Record<string, unknown> = {};
  for (const key of CREATE_KEYS) if (key in args) shown[key] = args[key];
  /*
   * Escouade (#381, point 8) : le titre, du texte brut que Docs affiche tel quel, sans les barres
   * obliques que le modèle a recopiées d'un champ échappé (`Compte rendu \[EXT\]`), avant la carte.
   * Puis tel que Docs l'écrira (`documentTitle`, revue de la PR 403) : une barre devient un tiret
   * (`Compte rendu 2026/12` s'écrit `Compte rendu 2026-12`), les blancs sont resserrés. La carte
   * montre donc le titre écrit ; avec un contenu, celui que le document porte une fois renommé
   * (#637), et qui finit par `.md` si Docs refuse le renommage (`renameCreated`).
   * `documentTitle` est idempotente : `callTool`, qui la repasse, écrit ce titre-là. Un titre
   * qu'elle refuse (vide, trop long) reste tel quel, et `callTool` le refuse. Le contenu, lui, est
   * du Markdown, où `\[` se lit `[` : il ne change pas.
   */
  if (typeof shown.title === "string") {
    const ecrit = documentTitle(sansEchappementMarkdown(shown.title));
    if (ecrit !== null) shown.title = ecrit;
  }
  const titre =
    typeof shown.title === "string" ? documentTitle(shown.title) : null;
  if (
    args.parentId === undefined ||
    args.parentId === null ||
    args.parentId === ""
  ) {
    if (titre === null) return { args: shown };
    // Escouade (#1413) : à la racine, parmi les documents de premier niveau que la personne a créés.
    // La connexion s'ouvre donc aussi à la racine, pour cette seule lecture.
    const ouverte = await pourLaCreation();
    return await sansHomonyme(
      ouverte,
      bornee(ouverte, delaiLectureMs),
      environment,
      shown,
      "/documents/",
      { is_creator_me: "true" },
      titre,
    );
  }
  // #1749 : un parent donné par son lien ; la carte, l'empreinte et la création ont son identifiant.
  const parentId = documentIdFrom(
    args.parentId,
    laSuiteFor(environment)?.docsOrigin ?? "",
  );
  if (!parentId) return { refusal: PARENT_INVALIDE };
  shown.parentId = parentId;
  // Escouade (#379) : la connexion porte l'arrêt du tour (`plugin-store/calls.ts`), qui coupe la
  // lecture du parent ; arrêté, l'appel n'est soumis à personne, et rien n'est créé.
  const ouverte = await pourLaCreation();
  // #1430 : un seul délai pour toute la lecture d'avant la carte (le parent, puis ses enfants).
  const lecture = bornee(ouverte, delaiLectureMs);
  const read = await docs(
    lecture,
    environment,
    "GET",
    `/documents/${parentId}/`,
  );
  if (!read.ok && ouverte.signal?.aborted)
    return { refusal: phraseAppelArrete("Docs") };
  /*
   * #1046 : une création déjà répondue, rejouée, relit son parent avant que sa réponse enregistrée
   * soit rendue (`plugin-store/calls.ts`). Si la création a pu partir (`mayHaveCreated`) et que cette
   * relecture échoue, quelle qu'en soit la cause, le refus ne dit pas « rien n'a été créé » : la
   * création a pu aboutir. Il renvoie aux enfants du parent, comme le « vérifiez le dépôt précédent »
   * d'un dépôt dans Fichiers (#1057). Une création refusée par la personne, retirée ou refusée par
   * Docs n'est jamais partie : elle garde « nothing was asked or created » (revue de la PR 1699).
   */
  if (!read.ok && ouverte.answeredCreation?.mayHaveCreated)
    return {
      refusal: `${PARENT_NON_RELU} ${siCreation("POST", `/documents/${parentId}/children/`)}`,
    };
  if (!read.ok)
    return {
      refusal: `${PARENT_ILLISIBLE.debut}${read.message}${PARENT_ILLISIBLE.fin}`,
    };
  const parent = (read.body ?? {}) as {
    title?: unknown;
    computed_link_reach?: unknown;
    nb_accesses_ancestors?: unknown;
    deleted_at?: unknown;
    abilities?: { children_create?: unknown };
  };
  // Escouade (#2183) : le parent est à la corbeille. Une création déjà partie garde son renvoi (#1046).
  if (dateDeCorbeille(parent.deleted_at))
    return {
      refusal: ouverte.answeredCreation?.mayHaveCreated
        ? `${PARENT_NON_RELU} ${siCreation("POST", `/documents/${parentId}/children/`)}`
        : PARENT_A_LA_CORBEILLE,
    };
  if (parent.abilities?.children_create === false)
    return { refusal: SOUS_PARENT_INTERDIT };
  /*
   * Le titre du parent, écrit par qui l'a créé, sur la carte que la personne valide : sur une ligne et
   * sans caractère invisible (`surUneLigne`, #346 point 2), comme le nom d'un dossier de Fichiers.
   * La carte l'affiche en texte, pas en Markdown : rien à échapper.
   */
  const title =
    (typeof parent.title === "string"
      ? surUneLigne(parent.title).trim()
      : "") || "(sans titre)";
  shown.parentTitle = title;
  shown.parentAccess = parentAccessLine(parent);
  /*
   * Escouade (#1416) : à la reprise, qui peut lire le parent n'est plus ce que la carte acceptée a
   * montré. L'empreinte changerait aussi, mais la personne ne lirait que « la cible a changé » : elle
   * lit pourquoi, et quoi faire. Rien n'est créé. Les autres changements gardent le refus générique.
   */
  if (
    typeof ouverte.approvedCreation?.parentAccess === "string" &&
    ouverte.approvedCreation.parentAccess !== shown.parentAccess
  )
    return { refusal: PARTAGE_PARENT_CHANGE };
  if (titre === null) return { args: shown };
  return await sansHomonyme(
    ouverte,
    lecture,
    environment,
    shown,
    `/documents/${parentId}/children/`,
    {},
    titre,
  );
}

/**
 * Escouade (#1430) : la connexion de la lecture d'avant la carte, bornée par un seul délai pour toutes
 * ses requêtes (le parent, puis jusqu'à cinq pages de liste), comme celle d'un dépôt dans Fichiers.
 * L'arrêt du tour la coupe aussi. Le délai dépassé pendant la liste rend la vérification partielle.
 */
function bornee(ouverte: Connection, delaiMs: number): Connection {
  return { ...ouverte, signal: delaiOuArret(delaiMs, ouverte.signal) };
}

/**
 * Escouade (#1413) : la carte, sauf si un document de même titre est déjà là où celui-ci serait créé.
 * Une liste qui n'a pas pu être lue en entier n'arrête rien : la carte le dit (`titleCheck`). Une
 * réponse déjà enregistrée pour cet appel ne cherche pas d'homonyme (`answeredCreation`).
 *
 * #1430 : à la reprise d'un accord (`approvedCreation`), la ligne `titleCheck` suit celle de la carte
 * acceptée, quelle que soit la lecture d'alors : une liste lue en partie à la carte puis en entier à
 * la reprise, ou l'inverse, ne change pas l'empreinte, et l'accord donné n'est pas refusé. Un homonyme
 * trouvé, créé entre-temps, refuse toujours.
 */
async function sansHomonyme(
  ouverte: Connection,
  lecture: Connection,
  environment: Environment,
  shown: Record<string, unknown>,
  path: string,
  query: Record<string, string>,
  titre: string,
): Promise<{ args: Record<string, unknown> } | { refusal: string }> {
  if (ouverte.answeredCreation) {
    if (ouverte.answeredCreation.partial)
      shown.titleCheck = VERIFICATION_TITRE_PARTIELLE;
    return { args: shown };
  }
  const trouve = await homonyme(
    lecture,
    environment,
    path,
    query,
    titre,
    path === "/documents/",
  );
  if (ouverte.signal?.aborted) return { refusal: phraseAppelArrete("Docs") };
  if ("refusal" in trouve) return trouve;
  if (trouve.id) {
    const origin = laSuiteFor(environment)?.docsOrigin ?? "";
    return {
      refusal: refusDocumentHomonyme(
        origin ? documentLink(origin, trouve.id) : `documentId ${trouve.id}`,
      ),
    };
  }
  const partielle = ouverte.approvedCreation
    ? ouverte.approvedCreation.partial
    : trouve.partial;
  if (partielle) shown.titleCheck = VERIFICATION_TITRE_PARTIELLE;
  return { args: shown };
}

/**
 * Un appel d'outil. Escouade (#379) : arrêté avec le tour, il ne part pas, et une lecture en cours
 * est coupée (`arret-des-appels.ts`). La création, une fois partie, va à son terme.
 */
export async function callTool(
  connection: Connection,
  toolName: string,
  args: Record<string, unknown>,
  environment: Environment = process.env,
): Promise<McpCallResult> {
  const lecture = toolName !== "create_document";
  return await avecArret(connection.signal, "Docs", lecture, () =>
    appeler(
      // #1046 : la création ne dit jamais de redemander plus tard, ses lectures comprises.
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
  if (toolName === "search_documents") {
    const query = text(args.query)?.trim();
    if (!query) return failure("A search needs something to search for.");
    // Escouade (#1769) : les guillemets qui entourent la requête ne sont pas cherchés.
    const { titre, sansGuillemets } = titreCherche(query.slice(0, 200));
    const retires = sansGuillemets ? guillemetsRetires("Docs", titre) : "";
    return await listResult(
      connection,
      environment,
      toolName,
      "/documents/",
      { title: titre, ordering: "-updated_at" },
      [
        retires,
        rechercheDUnSeulTenant("Docs", titre),
        "No title match among Docs documents the person has direct access to. A sub-page accessible only through its parent may still exist. If the parent is known, use list_child_documents on it. Otherwise, ask the person which parent to check. Do not recreate the document.",
      ]
        .filter(Boolean)
        .join(" "),
      args.page,
      retires,
    );
  }

  if (toolName === "list_recent_documents") {
    return await listResult(
      connection,
      environment,
      toolName,
      "/documents/",
      { ordering: "-updated_at" },
      "The person has no Docs document yet.",
      args.page,
    );
  }

  if (toolName === "list_child_documents") {
    const id = documentIdFrom(
      args.documentId,
      laSuiteFor(environment)?.docsOrigin ?? "",
    );
    if (!id)
      return failure(
        "list_child_documents needs the documentId that a search or a list returned, or the document's link in this deployment's Docs.",
      );
    return await listResult(
      connection,
      environment,
      toolName,
      `/documents/${id}/children/`,
      {},
      "This document has no sub-pages.",
      args.page,
    );
  }

  if (toolName === "read_document") {
    const origin = laSuiteFor(environment)?.docsOrigin ?? "";
    const id = documentIdFrom(args.documentId, origin);
    if (!id)
      return failure(
        "read_document needs the documentId that a search or a list returned, or the document's link in this deployment's Docs.",
      );
    const fromPassage = fromPassageOf(args.fromPassage);
    if (fromPassage === null)
      return failure(
        "fromPassage must be a whole passage number, from 1, as given at the end of the previous part.",
      );
    const startCharacter = startCharacterOf(args.startCharacter);
    if (startCharacter === null)
      return failure(
        "startCharacter must be a whole character number, from 1, as given by the note of the previous part.",
      );
    const result = await docs(
      connection,
      environment,
      "GET",
      `/documents/${id}/formatted-content/`,
      { query: { content_format: "markdown" } },
    );
    if (!result.ok)
      return failure(
        result.status === 403
          ? await pourquoiLectureRefusee(
              connection,
              environment,
              id,
              result.message,
            )
          : result.message,
      );
    const document = result.body as {
      id?: unknown;
      title?: unknown;
      content?: unknown;
      created_at?: unknown;
      updated_at?: unknown;
    };
    const title = typeof document.title === "string" ? document.title : "";
    const lines = [`[${linkText(title)}](${documentLink(origin, id)})`];
    if (typeof document.created_at === "string")
      lines.push(`created: ${document.created_at}`);
    if (typeof document.updated_at === "string")
      lines.push(`updated: ${document.updated_at}`);
    lines.push(`documentId: ${id}`, "");
    /*
     * Le texte du document, écrit par qui l'a rédigé, peut-être un autre : nettoyé comme celui d'un
     * fichier de Fichiers ou de Microsoft 365 (`cleanText`, #346 point 2), sans caractère invisible
     * ni forçage de direction. Il garde ses lignes, et reste du texte cité : son Markdown n'est pas
     * échappé, c'est celui du document.
     */
    const content =
      typeof document.content === "string" ? cleanText(document.content) : "";
    const meeting = meetingTitleOf(title);
    /*
     * Escouade (#1314) : Docs rend `content: null` quand le document n'a pas encore de contenu,
     * celui d'une transcription que Visio vient de déposer par exemple : ni vide ni lisible.
     */
    if (content.trim() === "") {
      if (fromPassage > 1)
        return failure(
          "This document has no passage to read on from: Docs returned no content for it.",
        );
      if (startCharacter > 1)
        return failure(
          "This document has no text to read on from: Docs returned no content for it.",
        );
      lines.push(
        document.content === null || document.content === undefined
          ? `Docs returned no content for this document: it is empty, or not ready yet${meeting?.kind === "transcript" ? " (a Visio transcription may still be in preparation)" : ""}. Do not make up its content: tell the person, and try again later if they ask.`
          : "(This document is empty.)",
      );
      return { ...asResult(lines.join("\n")), identifiers: { documentId: id } };
    }
    /*
     * Escouade (#1314) : une transcription de Visio ou de Transcripts se lit en passages numérotés,
     * par parties sans recouvrement (`lasuite-docs-transcription.ts`). Le lien du document ouvre
     * chaque partie.
     */
    const transcript = transcriptOf(title, content);
    if (transcript && startCharacter > 1)
      return failure(
        "startCharacter does not apply to a meeting transcription from Visio or Transcripts: read it by passages, with fromPassage.",
      );
    if (transcript) {
      const part = transcriptPart(transcript, meeting, fromPassage);
      if ("beyond" in part)
        return failure(
          `This transcription has ${part.beyond} passages: fromPassage ${fromPassage} is past its end, so there is nothing more to read.`,
        );
      lines.push(part.text);
      const answer = {
        ...asResult(lines.join("\n")),
        identifiers: { documentId: id },
      };
      if (
        document.id === id &&
        !answer.truncated &&
        !transcript.noSpeech &&
        part.last >= fromPassage
      ) {
        readings.set(answer, {
          documentId: id,
          fingerprint: createHash("sha256")
            .update(JSON.stringify([title, document.content]))
            .digest("hex"),
          title: surUneLigne(title),
          first: fromPassage,
          last: part.last,
          passages: splitLongPassages(transcript.passages),
        });
      }
      return answer;
    }
    if (fromPassage > 1)
      return failure(
        "fromPassage only applies to a meeting transcription from Visio or Transcripts, and this document is not one. Read it without fromPassage.",
      );
    /*
     * Escouade (#1616) : un document qui tient dans un résultat se lit comme avant, en entier. Plus
     * long, il se lit par parts bout à bout ({@link documentPart}), et la note dit d'où reprendre.
     */
    const header = `${lines.join("\n")}\n`;
    const budget = Math.max(1_000, MAX_RESULT_CHARS - header.length);
    if (startCharacter === 1 && content.length <= budget) {
      lines.push(content);
      return {
        ...asResult(lines.join("\n")),
        identifiers: { documentId: id },
      };
    }
    const part = documentPart(content, startCharacter, budget);
    if ("beyond" in part)
      return failure(
        `This document's text has ${part.beyond} characters: startCharacter ${startCharacter} is past its end, so there is nothing more to read.`,
      );
    /*
     * Sans `asResult`, qui ôterait la fin de ligne qui termine la part : la suivante ne reprendrait
     * plus bout à bout. L'en-tête rend le texte non vide.
     */
    return {
      text: header + content.slice(part.from - 1, part.to),
      isError: false,
      truncated: part.to < part.total,
      identifiers: { documentId: id },
      note: documentPartNote(part),
    };
  }

  if (toolName === "create_document") {
    const title = documentTitle(args.title);
    if (!title)
      return failure(
        `create_document needs a title of 1 to ${MAX_TITLE_LENGTH} characters.`,
      );
    let parentId: string | null = null;
    if (
      args.parentId !== undefined &&
      args.parentId !== null &&
      args.parentId !== ""
    ) {
      parentId = documentIdFrom(
        args.parentId,
        laSuiteFor(environment)?.docsOrigin ?? "",
      );
      if (!parentId)
        return failure(
          "parentId must be the documentId of an existing document, from a search or a list, or its link in this deployment's Docs.",
        );
    }
    const content = typeof args.content === "string" ? args.content : "";
    if (content.length > MAX_CONTENT_CHARS) {
      return failure(
        `The content is too long for one document (${content.length} characters, at most ${MAX_CONTENT_CHARS}).`,
      );
    }
    /*
     * Sous un parent, le document est aussitôt visible de ceux qui ont accès au parent : la personne
     * doit l'avoir lu en entier sur la carte de validation, y compris
     * la fin du contenu long (#1284). L'appel est déjà refusé avant
     * la carte (`shownWholeWhen` de l'entrée) ; ceci tient la même règle au dernier moment. Au premier
     * niveau, Docs le crée en accès restreint (seule la personne l'ouvre, `link_reach` restreint par
     * défaut) : elle le relit dans Docs avant de le partager.
     */
    if (parentId && !shownWhole(args) && !longDocsPreview(args)) {
      return failure(
        `Under a parent document, the person must read all of it on the approval card: at most ${MAX_STRING_LENGTH} UTF-16 code units of content, and nothing that looks like a password, a key or a token. Long documents also require every field to be readable unchanged, with no hidden characters or direction overrides that would be filtered on readback. Nothing was created. Ask the person before changing the destination, editing or splitting the text.`,
      );
    }

    /*
     * Avec un contenu : un fichier Markdown, que Docs convertit (son service de conversion) et dont
     * il prend le nom pour titre, `.md` compris, avant que le document soit renommé (#637). Sans
     * contenu : un document vide, avec son titre. #1576 : sans le premier titre qui redit celui du
     * document, que Docs montre déjà au-dessus du contenu.
     */
    const envoye = sansTitreRepete(content, title);
    const withFile = envoye.trim() !== "";
    let body: FormData | object;
    if (withFile) {
      const form = new FormData();
      form.append(
        "file",
        new File([envoye], markdownFileName(title), { type: "text/markdown" }),
      );
      body = form;
    } else {
      body = { title };
    }
    const path = parentId ? `/documents/${parentId}/children/` : "/documents/";
    const result = await docs(connection, environment, "POST", path, {
      body,
      write: true,
    });
    if (!result.ok) {
      // #1046 : en 5xx, le message ne recopie plus le détail de Docs ; le détail est lu à part.
      if (
        `${result.message} ${result.detail ?? ""}`.includes(
          "file upload is not allowed",
        )
      ) {
        return failure(CREATION_SANS_CONTENU);
      }
      return failure(result.message);
    }
    const created = result.body as { id?: unknown; title?: unknown };
    const id = documentIdSegment(created.id);
    if (!id) return failure(CREATION_SANS_IDENTIFIANT);
    const origin = laSuiteFor(environment)?.docsOrigin ?? "";
    let createdTitle =
      typeof created.title === "string" && created.title.trim() !== ""
        ? created.title
        : title;
    /*
     * Escouade (#637) : Docs a nommé le document d'après le fichier (`.md` compris) ; il prend le
     * titre que la carte a montré. Un renommage qui échoue laisse le document créé : le résultat le
     * rend, avec une note, et n'est pas une erreur. Rien n'est recréé. Revue de la PR 644 : jamais
     * le parent, même si la réponse de Docs donne son identifiant pour celui du document créé.
     */
    let note: string | null = null;
    if (withFile && created.title !== title && id !== parentId) {
      const renamed = await renameCreated(connection, environment, id, title);
      if (renamed.ok) createdTitle = renamed.title;
      else note = renamed.note;
    }
    return {
      ...asResult(
        [
          `Created [${linkText(createdTitle)}](${documentLink(origin, id)})`,
          `documentId: ${id}`,
          parentId ? `under: ${parentId}` : "at the top level",
          ...(note ? [note] : []),
        ].join("\n"),
      ),
      identifiers: parentId ? { documentId: id, parentId } : { documentId: id },
    };
  }

  return failure(`Docs has no tool called ${toolName}.`);
}
