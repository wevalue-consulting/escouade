// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import {
  ACCEPTED_PDF_MIME,
  MAX_EXTRACTED_CHARACTERS,
  MAX_OFFICE_BYTES,
  MAX_PDF_BYTES,
  mediaTypeOf,
  SRT_MIME,
} from "@openbot/shared/attachments";
import {
  avecPartieCreneaux,
  creneauLigne,
  FENETRE_A_L_ENVERS,
  FENETRE_ILLISIBLE,
  fenetreTropLongue,
  OUTLOOK_AGENDA_ILLISIBLE,
  OUTLOOK_AUCUN_CRENEAU,
  OUTLOOK_DUREE_INVALIDE,
  OUTLOOK_DUREE_TROP_LONGUE,
  OUTLOOK_INCERTAIN,
  OUTLOOK_TROP_D_EVENEMENTS,
  outlookInconnus,
  outlookSansDisponibilites,
  type PartieCreneaux,
} from "@openbot/shared/agenda-creneaux";
import {
  avecPartieAgenda,
  type EvenementAgenda,
  OUTLOOK_ANNULE,
  type PersonneAgenda,
  OUTLOOK_PLUS_D_EVENEMENTS,
  outlookAffiche,
  outlookId,
  outlookInvites,
  outlookJournee,
  outlookJournees,
  outlookLieu,
  outlookOrganisateur,
  outlookPlage,
  SEPARATEUR,
} from "@openbot/shared/agenda-evenements";
import { brouillonOutlookEnregistre } from "@openbot/shared/microsoft-brouillon";
import { REPLI_AGENDA } from "@openbot/shared/microsoft-calendar";
import { eventReceipt, outlookEventUrl } from "@openbot/shared/microsoft-event";
import { runTimeZone } from "@openbot/shared/person-time-zone";
import { productName } from "@openbot/shared/product-name";
import { z } from "zod";
import { withEvent } from "../approvals/event";
import {
  APPROVAL_PREVIEW_CHARS,
  currentApprovalContext,
} from "../approvals/types";
import { NOT_IN_TEXT } from "../channels/attachment-mime";
import { noteDesReperesLus } from "../channels/reperes-transcription";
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
  pdfPartResult,
  TEXT_OR_PDF_START_PROPERTIES,
  textOrPdfStartRefusal,
} from "../documents/pdf-part";
import {
  claimsToBeLegacyOffice,
  claimsToBeOffice,
  claimsToBeSpreadsheet,
  officeFileRefusal,
} from "../documents/office-text";
import {
  ADRESSE_ILLISIBLE,
  adresseLue,
  cleanText,
  extractPdfText,
  pdfFileRefusal,
  surUneLigne,
} from "../documents/pdf-text";
import { appsPage } from "../edition";
import { entreeFinie, refusDatePassee } from "./agenda-date-passee";
import { avecArret, delaiOuArret } from "./arret-des-appels";
import { decalage, murDe } from "./caldav-ics";
import { attendreAvantDeReessayer } from "./delai-annonce";
import {
  MAX_COMPUTER_FILE_BYTES,
  type SaveFileToComputer,
  saveDownloadedFile,
} from "./fichier-ordinateur";
import { asResult, codeCourt, isTextual } from "./google-drive-rest";
import { jsonWithin } from "./lasuite-docs";
import {
  brouillonSansEchappement,
  champsSansEchappement,
  citationMarkdown,
  markdownAutolink,
  markdownLine,
  markdownLinkDestination,
  markdownLinkText,
  markdownText,
  messageDuReseau,
  reseauDit,
} from "./markdown-link";
import { MAX_RESULT_CHARS, type McpCallResult, type McpTool } from "./mcp";
import {
  type CalendarEvent,
  calendarBusy,
  calendarPage,
  interval,
  unavailableAttendees,
  VIEW_MINUTES,
} from "./microsoft-calendar";
import {
  MAX_START_LINE,
  readLines,
  START_LINE_SCHEMA,
  startLineOf,
  type TextLines,
  textFileUnderExcelType,
  textLinesNote,
} from "./text-lines";

/**
 * Microsoft 365 par Microsoft Graph : le serveur d'outils du connecteur, hébergé dans le processus.
 *
 * Même contrat que `google-drive-rest.ts` (`listTools`, `callTool`), choisi par l'entrée
 * `microsoft-365` du catalogue. Chaque appel part avec le jeton d'accès de la personne qui demande,
 * obtenu par le magasin à partir de SON jeton de rafraîchissement : Graph applique ses droits, et la
 * boîte, l'agenda et les fichiers lus sont les siens.
 *
 * CE QUE CE MODULE NE FAIT PAS, ET C'EST VOULU :
 * - aucun envoi : pas d'outil `send`, `reply`, `forward`, et aucune adresse Graph qui envoie
 *   (`/send`, `/sendMail`, `/reply`, `/replyAll`, `/forward`). Un brouillon reste dans les
 *   brouillons ; la personne l'envoie elle-même depuis Outlook. Le connecteur ne demande d'ailleurs
 *   pas `Mail.Send`, si bien que Graph refuserait un envoi ;
 * - aucune requête Graph libre : les chemins sont écrits ici, les identifiants venus du modèle sont
 *   vérifiés puis encodés, et aucune adresse de page suivante ne vient du modèle ;
 * - aucun accès à la boîte ou à l'agenda d'un autre : seulement `/me/...` ; les fichiers d'autres
 *   espaces (SharePoint) par leur identifiant, et Graph n'ouvre que ceux que la personne peut lire ;
 * - aucune modification ni suppression d'événement, aucune réponse à une invitation (accepter ou
 *   refuser écrit à l'organisateur).
 *
 * L'invitation (`create_event`) part chez les invités dès sa création (« the server sends
 * invitations to all attendees », non configurable) : elle est déclarée écriture, et l'entrée du
 * catalogue la soumet à la validation de la personne à chaque fois (`alwaysAsk`).
 *
 * Les descriptions d'outils et les résultats sont écrits pour le modèle, en anglais comme ceux des
 * autres connecteurs. Chaque résultat porte les identifiants touchés (`identifiers`), que le
 * registre d'audit garde à la place du contenu.
 */

/** Assez long pour une recherche lente, assez court pour ne pas tenir un tour ouvert. */
const REQUEST_TIMEOUT_MS = 30_000;

/** Combien de messages, d'événements ou de fichiers une liste rend. */
const PAGE_SIZE = 25;

/**
 * Escouade (#1567) : la dernière page qu'une recherche ou une liste de courriels lit, soit 1 000
 * résultats. Au-delà, la personne cherche dans Outlook, OneDrive ou SharePoint.
 */
const MAX_LIST_PAGE = 40;

/** Escouade (#1567) : l'argument `page` des trois listes, que le modèle reprend de la note. */
const LIST_PAGE_SCHEMA = {
  type: "integer",
  description:
    "The page of this list to read, from 1, as given by the note of the previous page. Omit for the first page.",
} as const;

/** Combien d'événements on lit pour calculer des disponibilités. */
const BUSY_PAGE_SIZE = 100;

/** Une fenêtre d'agenda plus longue n'est plus une question d'agenda. */
const MAX_WINDOW_DAYS = 62;

/** Destinataires ou invités au plus, par appel. */
const MAX_PEOPLE = 50;

/** Combien de créneaux on propose. */
const MAX_SLOTS = 10;

/** Pas entre deux créneaux candidats. */
const SLOT_STEP_MS = 30 * 60_000;

/** Combien d'identifiants une ligne d'audit garde par liste. */
const MAX_AUDITED_IDS = 50;

/**
 * Escouade (#472) : le plus long corps d'un refus de Graph que le serveur lit, en caractères, comme
 * pour Docs, Fichiers et Grist. Sa phrase est coupée à 300 caractères (`messageDuReseau`).
 */
const MAX_GRAPH_ERROR_BODY_CHARS = 20_000;

const windowFields = (precision: "millisecond" | "second") => ({
  start: {
    type: "string",
    description: `Start, ISO 8601 with Z or an explicit offset, e.g. 2026-12-07T08:00:00+01:00. At most ${precision} precision.`,
  },
  end: {
    type: "string",
    description: `End, ISO 8601 with Z or an explicit offset, at most ${precision} precision. Must be after start and within ${MAX_WINDOW_DAYS} days.`,
  },
});

const TOOLS: readonly McpTool[] = Object.freeze([
  {
    name: "list_recent_mail",
    description:
      "List the most recent messages in the person's Outlook inbox, newest first, with sender, subject, date and id, 25 per page: a note after the result says when the list goes on, and the page that reads on. Reads only.",
    inputSchema: { type: "object", properties: { page: LIST_PAGE_SCHEMA } },
  },
  {
    name: "search_mail",
    description:
      "Search the person's Outlook mailbox (subject, body, sender). Returns matching messages with sender, subject, date and id, 25 per page: a note after the result says when more messages match, and the page that reads on. Reads only.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Words to look for, for example a name, a subject or a phrase.",
        },
        page: LIST_PAGE_SCHEMA,
      },
      required: ["query"],
    },
  },
  {
    name: "read_mail",
    description:
      "Read one message from the person's Outlook mailbox by its id: sender, recipients, date, body as text and the names of its attachments. Reads only.",
    inputSchema: {
      type: "object",
      properties: {
        messageId: { type: "string", description: "The message id." },
      },
      required: ["messageId"],
    },
  },
  {
    name: "create_draft",
    description:
      "Save a draft in the person's Outlook Drafts folder: a new message, or a reply to a message when replyToMessageId is given. It is NOT sent: the person reviews and sends it from Outlook. This connector cannot send mail.",
    inputSchema: {
      type: "object",
      properties: {
        to: {
          type: "array",
          items: { type: "string" },
          description: "Recipients' email addresses (new message only).",
        },
        cc: {
          type: "array",
          items: { type: "string" },
          description: "Copy recipients' email addresses (new message only).",
        },
        subject: {
          type: "string",
          description: "The subject (new message only).",
        },
        body: { type: "string", description: "The text of the message." },
        replyToMessageId: {
          type: "string",
          description:
            "The id of the message to reply to. The draft then goes to its sender, with the original quoted.",
        },
      },
      required: ["body"],
    },
  },
  {
    name: "list_events",
    description:
      "List the events in the person's Outlook calendar between two times (ISO 8601, at most 62 days apart). Times are returned in UTC. An all-day event is given by its dates, first and last day included, with no time and no time zone. Reads only.",
    inputSchema: {
      type: "object",
      properties: {
        ...windowFields("millisecond"),
      },
      required: ["start", "end"],
    },
  },
  {
    name: "find_free_slots",
    description:
      "Propose time slots when the person, and any colleagues named, are all free, within a window you choose (keep it inside working hours). All requested calendars must be readable. Times in UTC. Reads only.",
    inputSchema: {
      type: "object",
      properties: {
        ...windowFields("millisecond"),
        durationMinutes: {
          type: "integer",
          minimum: 5,
          maximum: 480,
          description:
            "Meeting length in whole minutes, 5 to 480. Fractions are rejected.",
        },
        attendees: {
          type: "array",
          items: { type: "string" },
          description: "Colleagues' email addresses whose free/busy to check.",
        },
      },
      required: ["start", "end", "durationMinutes"],
    },
  },
  {
    name: "create_event",
    description: `Create an event in the person's Outlook calendar. If attendees are given, Outlook sends them the invitation as soon as the event is created, so the person is always asked to approve this first and must read all of it on the approval card: at most 20 attendees, at most ${APPROVAL_PREVIEW_CHARS} characters of text, and nothing that looks like a password, a key or a token.`,
    inputSchema: {
      type: "object",
      properties: {
        subject: { type: "string", description: "The event's title." },
        ...windowFields("second"),
        attendees: {
          type: "array",
          items: { type: "string" },
          description: "Attendees' email addresses.",
        },
        body: { type: "string", description: "The invitation's text." },
        location: { type: "string", description: "Where it takes place." },
        teams: {
          type: "boolean",
          description: "Add a Microsoft Teams meeting link.",
        },
        duplicateAccepted: {
          type: "boolean",
          description:
            "If the calendar already holds an event with the same title at the same times, the call is refused before the card: tell the person, and call again with this set to true only if they ask for a second one.",
        },
      },
      required: ["subject", "start", "end"],
    },
  },
  {
    name: "search_files",
    description:
      "Search the OneDrive and SharePoint files the person can already open. Returns names, links, dates and the driveId and itemId that read_file takes, 25 per page: a note after the result says when more files match, and the page that reads on. Reads only.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Words to look for in file names and contents.",
        },
        page: LIST_PAGE_SCHEMA,
      },
      required: ["query"],
    },
  },
  {
    name: "read_file",
    description:
      "Read the text of one OneDrive or SharePoint file by its driveId and itemId (from search_files). Text files, PDFs (text with page numbers), Word or OpenDocument text documents (Markdown, with comments and tracked changes listed after the text), Excel or OpenDocument spreadsheets (each value with its sheet and cell, formulas as saved, never recalculated), and PowerPoint or OpenDocument presentations (slide by slide, with speaker notes and comments); for other formats, the name and link are returned. A long text file is read in whole lines, about 20,000 characters per call: a note after the result gives the last line read and the call that reads on. A long spreadsheet is read on from a sheet and cell with startSheet and startCell: a note after the result gives where reading stopped and the values that read on. A long PDF, document or presentation is read on from a character with startCharacter: a note after the result gives the characters read and the value that reads on. Reads only.",
    inputSchema: {
      type: "object",
      properties: {
        driveId: { type: "string", description: "The file's driveId." },
        itemId: { type: "string", description: "The file's itemId." },
        startLine: START_LINE_SCHEMA,
        ...SHEET_START_PROPERTIES,
        ...TEXT_OR_PDF_START_PROPERTIES,
      },
      required: ["driveId", "itemId"],
    },
  },
  {
    name: "save_file_to_computer",
    description:
      "Save the original bytes of a OneDrive or SharePoint file to your computer. Use the driveId and itemId from search_files. Returns the path, size in bytes and SHA-256 digest.",
    inputSchema: {
      type: "object",
      properties: {
        driveId: { type: "string", description: "The file's driveId." },
        itemId: { type: "string", description: "The file's itemId." },
      },
      required: ["driveId", "itemId"],
    },
  },
]);

/**
 * `actorId` : la personne pour qui l'appel est fait, que le transport passe à chaque connecteur
 * (`plugin-store/calls.ts`). Il nomme la voie de lecture des documents et la personne qui dépose le fichier.
 *
 * `signal` : l'arrêt du tour (#379). Il coupe chaque requête de lecture, jamais celle qui écrit
 * (`write`, voir `graph`) : voir `arret-des-appels.ts`.
 */
type Connection = {
  url: string;
  token?: string;
  actorId?: string;
  saveFileToComputer?: SaveFileToComputer;
  signal?: AbortSignal;
};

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
 * Une réponse d'erreur que les relances ne rejouent jamais (#111, `definitive`, voir
 * `transient.ts`) : tout refus de lire un fichier. La plupart reviendraient tels quels une seconde
 * plus tard (un fichier qui n'est pas lisible, un PDF trop gros, chiffré ou scanné). D'autres
 * pourraient aboutir à un nouvel essai : la lecture occupée (`busy`), la lecture qui a échoué
 * (`failed`), le téléchargement interrompu. Ils ne sont pas relancés non plus : chaque essai
 * retéléchargerait et relirait le fichier, et leur texte nomme le fichier, si bien qu'un nom comme
 * « timeout.pdf » le faisait lire trois fois. Le modèle peut toujours redemander la lecture.
 */
const refusal = (message: string): McpCallResult => ({
  ...failure(message),
  definitive: true,
});

/**
 * Un identifiant Graph (message, événement, lecteur, élément) venu du modèle, ou null.
 *
 * Les identifiants Graph sont du base64 « sûr pour les adresses » (`-`, `_`, `=`) ; ceux de
 * SharePoint commencent par `b!`. Rien d'autre n'est admis : ni `/`, ni `.`, ni `%`, si bien qu'un
 * identifiant ne peut ni changer de segment ni remonter le chemin (`../sendMail`). Encodé ensuite
 * quand même.
 */
const GRAPH_ID = /^[A-Za-z0-9!_=-]{1,1024}$/;
export function graphIdSegment(value: unknown): string | null {
  if (typeof value !== "string" || !GRAPH_ID.test(value)) return null;
  return encodeURIComponent(value);
}

/**
 * Les hôtes où Graph renvoie le téléchargement d'un fichier : SharePoint et OneDrive professionnel,
 * `<annuaire>.sharepoint.com` et `<annuaire>-my.sharepoint.com`. L'adresse pré-signée est suivie sans
 * le jeton ; même ainsi, une adresse hors de cette liste est refusée, pour que le serveur n'aille
 * jamais chercher un fichier ailleurs que là où le guide RSSI dit qu'il va.
 */
const DOWNLOAD_HOST_SUFFIX = ".sharepoint.com";

/**
 * L'adresse de téléchargement est-elle chez SharePoint ?
 *
 * Le nom d'hôte, en minuscules et sans point final, doit finir par `.sharepoint.com` après au moins
 * un label. Seul autre hôte admis : celui de Graph lui-même (`graph.microsoft.com`), où le faux Graph
 * des tests sert ses téléchargements.
 */
export function downloadHostAllowed(target: URL, graphUrl: string): boolean {
  const host = target.hostname.toLowerCase().replace(/\.$/, "");
  if (
    host.endsWith(DOWNLOAD_HOST_SUFFIX) &&
    host.length > DOWNLOAD_HOST_SUFFIX.length
  ) {
    return true;
  }
  return host === new URL(graphUrl).hostname.toLowerCase();
}

/** Une adresse électronique, au sens large : un `@` entre deux mots sans espace. */
const ADDRESS = /^[^\s@<>"(),;:]+@[^\s@<>"(),;:]+\.[^\s@<>"(),;:]+$/;

/** Une liste d'adresses, ou l'erreur à rendre au modèle. */
function addresses(
  value: unknown,
  field: string,
): { ok: true; list: string[] } | { ok: false; message: string } {
  if (value === undefined || value === null) return { ok: true, list: [] };
  const raw = typeof value === "string" ? [value] : value;
  if (!Array.isArray(raw)) {
    return {
      ok: false,
      message: `${field} must be a list of email addresses.`,
    };
  }
  const list = raw.map((entry) =>
    typeof entry === "string" ? entry.trim() : "",
  );
  /*
   * Le refus nomme la place de la valeur fautive, jamais la valeur (#367, point 4). Le modèle peut
   * l'avoir recopiée d'un courriel ou d'une invitation : citée, elle portait au modèle et à l'écran,
   * sans borne ni échappement, ce qu'un tiers y avait écrit (des lignes, du Markdown, une consigne).
   * Le modèle a sa propre liste sous les yeux : la place lui suffit pour la corriger.
   */
  const wrong = list.findIndex((entry) => !ADDRESS.test(entry));
  if (wrong !== -1) {
    return {
      ok: false,
      message: `${field} holds something that is not an email address (entry ${wrong + 1} of ${list.length}). Give each address alone, as name@domain.`,
    };
  }
  /*
   * Une adresse que le nettoyage changerait (un caractère invisible ou de contrôle) n'est pas écrite
   * (#346, point 3) : Graph la recevrait telle quelle, et le registre garderait une adresse qu'aucun
   * écran ne montre comme elle est. Ce qui part chez Graph, ce que le registre garde et ce que le
   * résultat redit sont ainsi la même adresse, lisible.
   */
  if (list.some((entry) => surUneLigne(entry) !== entry)) {
    return {
      ok: false,
      message: `${field} holds an address with invisible or control characters. Write each address as plain text.`,
    };
  }
  if (list.length > MAX_PEOPLE) {
    return {
      ok: false,
      message: `${field} names more than ${MAX_PEOPLE} people.`,
    };
  }
  return { ok: true, list };
}

// Vérifier le jour civil avant la conversion en UTC. Date seule reporte
// le 31 février en mars et tronque les fractions de milliseconde.
const zonedDateTime = z.iso.datetime({ offset: true });
function instant(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const text = value
    .trim()
    .replace(/z$/, "Z")
    .replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  if (!zonedDateTime.safeParse(text).success || /\.\d{3}0*[1-9]/.test(text))
    return null;
  const date = new Date(text);
  // Graph reçoit une année à quatre chiffres, même après le décalage.
  const year = date.getUTCFullYear();
  return year >= 1 && year <= 9999 ? date : null;
}

/** Une fenêtre de temps valide, ou l'erreur à rendre au modèle. */
export function timeWindow(
  args: Record<string, unknown>,
): { ok: true; start: Date; end: Date } | { ok: false; message: string } {
  const start = instant(args.start);
  const end = instant(args.end);
  if (!start || !end) {
    return {
      ok: false,
      message: FENETRE_ILLISIBLE,
    };
  }
  if (end.getTime() <= start.getTime()) {
    return { ok: false, message: FENETRE_A_L_ENVERS };
  }
  if (end.getTime() - start.getTime() > MAX_WINDOW_DAYS * 86_400_000) {
    return {
      ok: false,
      message: fenetreTropLongue(MAX_WINDOW_DAYS),
    };
  }
  return { ok: true, start, end };
}

/** `+02:00` : le décalage d'un fuseau IANA à un instant. */
function decalageTexte(ms: number, zone: string): string {
  const minutes = Math.round(decalage(ms, zone) / 60_000);
  const abs = Math.abs(minutes);
  return `${minutes < 0 ? "-" : "+"}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

/** `2027-04-03T15:00+02:00` : l'heure murale d'un instant dans un fuseau IANA, et son décalage. */
function heureDans(ms: number, zone: string): string {
  const m = murDe(ms, zone);
  const deux = (n: number) => String(n).padStart(2, "0");
  return `${m.year}-${deux(m.month)}-${deux(m.day)}T${deux(m.hour)}:${deux(m.minute)}${m.second ? `:${deux(m.second)}` : ""}${decalageTexte(ms, zone)}`;
}

/** Le décalage écrit au bout d'une date (`Z`, `+01:00`, `+0100`), en millisecondes, ou null. */
function decalageEcrit(valeur: unknown): number | null {
  const lu = String(valeur)
    .trim()
    .match(/(?:([zZ])|([+-])(\d{2}):?(\d{2}))$/);
  if (!lu) return null;
  if (lu[1]) return 0;
  const minutes = Number(lu[3]) * 60 + Number(lu[4]);
  return (lu[2] === "-" ? -1 : 1) * minutes * 60_000;
}

/**
 * Escouade (#1583) : le début ou la fin d'une invitation écrits avec un décalage qui n'est pas celui
 * du fuseau de la personne à cette date, dit au modèle ; ou null.
 *
 * La carte montre l'heure et le décalage tels que le modèle les écrit (`eventTime`,
 * `shared/microsoft-event.ts`) ; Graph reçoit l'instant, qu'Outlook montre dans le fuseau de la
 * personne. « Le 3 avril à 14 h » écrit `+01:00` (l'heure d'hiver pour une date d'été), ou une heure
 * de Paris écrite `Z`, faisait valider 14 h et inscrire 15 h, chez la personne et chez ses invités.
 * Le fuseau est celui que le navigateur de la personne dit pour le tour (`person-time-zone.ts`), le
 * même que le modèle reçoit pour « 9 h » (`todayGuidance`) ; un tour qui n'en dit pas garde l'heure
 * écrite telle quelle. L'agenda CalDAV fait le même contrôle, dans le fuseau de l'agenda
 * (`ecritureDe`, `caldav.ts`).
 */
function horsDuFuseau(
  args: Record<string, unknown>,
  span: { start: Date; end: Date },
): string | null {
  const zone = runTimeZone(currentApprovalContext()?.forwardedProps);
  if (!zone) return null;
  for (const [nom, instant] of [
    ["start", span.start.getTime()],
    ["end", span.end.getTime()],
  ] as const) {
    if (decalageEcrit(args[nom]) === decalage(instant, zone)) continue;
    const attendu = decalageTexte(instant, zone);
    const local = heureDans(instant, zone);
    return `${nom} is written with a UTC offset that is not the person's (${zone}) on that date (${attendu}): as written, it is ${local} there, which is what Outlook would show them. Write the time with ${attendu}, keeping the time of day the person gave; if the time came from a tool in UTC, write ${local}. If the person named another time zone, convert the time into theirs.`;
  }
  return null;
}

/**
 * #1658 : le refus d'un événement dont la fin est passée, à l'heure de la personne (en UTC quand le
 * tour ne dit pas son fuseau). Voir `agenda-date-passee.ts`.
 */
function datePassee(fin: number, apresAccord: boolean): string {
  const maintenant = Date.now();
  const zone = runTimeZone(currentApprovalContext()?.forwardedProps);
  const ecrit = (ms: number) => {
    if (zone) return heureDans(ms, zone);
    const iso = new Date(ms).toISOString();
    return `${iso.slice(0, iso.slice(17, 19) === "00" ? 16 : 19)}Z`;
  };
  return refusDatePassee(
    ecrit(fin),
    ecrit(Math.floor(maintenant / 1000) * 1000),
    apresAccord,
  );
}

// Une invitation doit partir aux heures validées, à la seconde exacte.
// Même contrôle avant la carte et à la reprise de l’écriture.
function eventWindow(
  args: Record<string, unknown>,
): ReturnType<typeof timeWindow> {
  const span = timeWindow(args);
  if (!span.ok) return span;
  if (span.start.getUTCMilliseconds() || span.end.getUTCMilliseconds())
    return {
      ok: false,
      message:
        "create_event requires whole seconds for start and end. Fractional seconds cannot be sent.",
    };
  const fuseau = horsDuFuseau(args, span);
  if (fuseau) return { ok: false, message: fuseau };
  return span;
}

/** Une date pour Graph : sans fuseau ni millisecondes, accompagnée de `timeZone: "UTC"`. */
const graphDateTime = (date: Date) => ({
  dateTime: date.toISOString().slice(0, 19),
  timeZone: "UTC",
});

/** Un texte non vide, ou null. */
function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * Une requête à Graph, avec le jeton de la personne, sur un chemin écrit dans ce fichier.
 *
 * Les redirections ne sont pas suivies : une réponse 3xx est rendue telle quelle à l'appelant, pour
 * que le jeton ne parte jamais vers une autre adresse que Graph.
 *
 * Escouade (#379) : une lecture s'arrête avec le tour (`connection.signal`), corps compris. `write`,
 * la requête qui écrit (un brouillon, une invitation) : elle ne reçoit que son délai, et va à son
 * terme une fois partie. Un `POST` qui lit (une recherche, des disponibilités) n'en est pas une.
 */
async function graph(
  connection: Connection,
  method: "GET" | "POST",
  path: string,
  options: {
    query?: Record<string, string>;
    body?: unknown;
    prefer?: string;
    write?: true;
  } = {},
): Promise<
  | { ok: true; response: Response; signal: AbortSignal }
  | {
      ok: false;
      message: string;
      status?: number;
      signal?: AbortSignal;
      /** #1706 : une écriture partie dont la réponse s'est perdue, ou en 5xx. */
      ecriturePeutEtreFaite?: true;
    }
> {
  if (!connection.token) {
    return { ok: false, message: "No credential was available for this call." };
  }
  const url = new URL(`${connection.url.replace(/\/+$/, "")}${path}`);
  for (const [key, value] of Object.entries(options.query ?? {})) {
    url.searchParams.set(key, value);
  }
  const headers: Record<string, string> = {
    authorization: `Bearer ${connection.token}`,
    accept: "application/json",
  };
  if (options.body !== undefined) headers["content-type"] = "application/json";
  if (options.prefer) headers.prefer = options.prefer;

  const signal = options.write
    ? AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    : delaiOuArret(REQUEST_TIMEOUT_MS, connection.signal);
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      ...(options.body !== undefined
        ? { body: JSON.stringify(options.body) }
        : {}),
      redirect: "manual",
      signal,
    });
  } catch (error) {
    return {
      ok: false,
      signal,
      /*
       * #1706 : une écriture lancée dont la réponse n'est pas arrivée. Graph a peut-être reçu la
       * requête entière et écrit (une connexion coupée après l'envoi se lit ici aussi « could not be
       * reached ») : la dire seulement injoignable faisait recommencer le collègue IA. Sa phrase
       * tient sans le message du réseau, pour que la suite (`echecDEcriture`) reste dans les 400
       * caractères que le registre garde (`mcp.call_failed`).
       */
      message:
        error instanceof Error && error.name === "TimeoutError"
          ? "Microsoft 365 did not answer in time."
          : options.write
            ? "Microsoft 365 could not be reached, or the connection was lost before its answer."
            : `Microsoft 365 could not be reached${reseauDit(error)}`,
      ...(options.write ? { ecriturePeutEtreFaite: true as const } : {}),
    };
  }
  if (response.status >= 300 && response.status < 400) {
    return { ok: true, response, signal };
  }
  if (!response.ok) {
    /*
     * La phrase de Microsoft, gardée : pour un 403 c'est elle qui nomme la permission qui manque.
     * Elle peut reprendre ce qu'un tiers a écrit (une adresse, une recherche) et part au modèle dans
     * l'enveloppe des contenus extérieurs : un champ d'une ligne, nettoyé (`surUneLigne`), borné à
     * 300 caractères entre deux caractères, et son Markdown échappé (#346).
     *
     * Escouade (#472) : et sans adresse. Elle passe par la règle du détail d'une erreur
     * (`messageDuReseau`, PR 377), comme le refus de Google Drive depuis #412 : une phrase qui porte
     * une adresse n'est pas recopiée, et le refus garde son statut. Avant, l'adresse restait, au
     * modèle comme au registre (`failure` de `mcp.call_failed`, qui garde ce texte borné à 400
     * caractères, sans y repasser la règle : `reportedFailureForTheTrail`).
     *
     * Escouade (#472) : le corps est lu par morceaux et borné (`jsonWithin`, comme Docs, Fichiers et
     * Grist) : `response.json()` le gardait en entier en mémoire, quelle qu'en soit la taille, pour
     * n'en recopier que 300 caractères. Un corps plus long, coupé en route ou illisible ne dit que
     * le statut.
     *
     * Escouade (#519, point 1) : la cause revient par le code de Graph (`error.code` :
     * `ErrorAccessDenied`, `Authorization_RequestDenied`, `itemNotFound`), après le statut, comme
     * le code court de Google Drive depuis #460 : `(403, ErrorAccessDenied)`. Une phrase qui porte
     * une adresse n'est pas recopiée, et sans lui le refus ne disait que son statut. Il n'est
     * recopié que s'il a la forme d'un code (`codeCourt` : une lettre, puis des lettres, des
     * chiffres ou `_`, 63 caractères au plus) : il ne peut alors porter ni adresse, ni Markdown, ni
     * fin de ligne. Toute autre valeur est ignorée.
     */
    const lu = await jsonWithin(response, MAX_GRAPH_ERROR_BODY_CHARS);
    const body = (lu.ok ? lu.value : null) as {
      error?: { code?: unknown; message?: unknown };
    } | null;
    const detail =
      typeof body?.error?.message === "string"
        ? messageDuReseau(body.error.message)
        : "";
    const code = codeCourt(body?.error?.code);
    const statut = code ? `${response.status}, ${code}` : `${response.status}`;
    /*
     * #1706 : une erreur 5xx ne dit pas que rien n'est écrit (un 504 est la réponse perdue d'un
     * relais). Un 4xx, dont le 429, est un refus : rien n'est écrit. Pour une écriture en 5xx, la
     * phrase de Graph n'est pas recopiée, comme pour Docs : longue, elle repoussait la suite
     * (`echecDEcriture`) au-delà des 400 caractères que le registre garde (`mcp.call_failed`).
     */
    const peutEtreFaite = options.write === true && response.status >= 500;
    /*
     * #1726 : un 429 dit combien attendre, d'après `Retry-After` (`attendreAvantDeReessayer`, la
     * phrase partagée avec Docs et Fichiers depuis #1731). Avant, le refus ne disait que son statut,
     * et le collègue IA pouvait réessayer aussitôt, ce qui prolonge la limitation. La phrase de
     * Graph n'est pas recopiée : elle n'ajoute rien au statut et au code, et, longue, elle
     * repousserait le délai au-delà des 400 caractères que le registre garde (`mcp.call_failed`).
     */
    const message =
      response.status === 429
        ? `Microsoft 365 refused this request (${statut}). ${attendreAvantDeReessayer(response)}`
        : detail && !peutEtreFaite
          ? `Microsoft 365 refused this request (${statut}): ${detail}`
          : `Microsoft 365 refused this request (${statut}).`;
    return {
      ok: false,
      status: response.status,
      signal,
      message,
      ...(peutEtreFaite ? { ecriturePeutEtreFaite: true as const } : {}),
    };
  }
  return { ok: true, response, signal };
}

/**
 * Escouade (#519, point 2) : le plus long corps d'une réponse réussie de Graph que le serveur lit,
 * en caractères, comme Docs et Grist (`MAX_DOCS_RESPONSE_CHARS`, `MAX_GRIST_RESPONSE_CHARS`).
 */
export const MAX_GRAPH_RESPONSE_CHARS = 2_000_000;

/**
 * Une réponse de lecture plus longue que {@link MAX_GRAPH_RESPONSE_CHARS} : levée par {@link json},
 * rendue en refus par {@link callTool}. Jamais pour une écriture ({@link jsonApresEcriture}).
 */
class ReponseTropLongue extends Error {}

/**
 * Le JSON d'une réponse réussie d'une lecture, ou null quand ce n'en est pas.
 *
 * Escouade (#519, point 2) : lu par morceaux et borné (`jsonWithin`, comme le corps d'un refus
 * depuis #472). `response.json()` gardait tout le corps en mémoire, quelle qu'en soit la taille,
 * dans le processus qui sert tout le monde. Un corps qui n'est pas du JSON, ou coupé en route, donne
 * null comme avant. Un corps trop long lève {@link ReponseTropLongue} au lieu de donner null : une
 * liste lue comme vide dirait « aucun message » quand Graph en a trop dit.
 */
async function json<T>(response: Response): Promise<T | null> {
  const lu = await jsonWithin(response, MAX_GRAPH_RESPONSE_CHARS);
  if (lu.ok) return lu.value as T | null;
  if (lu.reason === "too_long") throw new ReponseTropLongue();
  return null;
}

/**
 * Le JSON de la réponse d'une écriture faite (un brouillon, un événement), ou null.
 *
 * Borné comme {@link json}, mais un corps trop long donne null et ne lève pas : l'écriture a eu lieu,
 * et la réponse n'en donne que le lien et l'identifiant. La dire en échec ferait recommencer le
 * modèle, et créerait un second brouillon ou un second événement.
 */
async function jsonApresEcriture<T>(response: Response): Promise<T | null> {
  const lu = await jsonWithin(response, MAX_GRAPH_RESPONSE_CHARS);
  return lu.ok ? (lu.value as T | null) : null;
}

// #1309. Comme pour un événement, une redirection ou une simple prise
// en charge ne confirme pas la création. Ne pas répéter le POST.
async function draftUnconfirmed(response: Response) {
  await response.body?.cancel().catch(() => {});
  return failure(
    "Microsoft 365 n’a pas confirmé l’enregistrement du brouillon. Vérifiez votre boîte avant de réessayer.",
  );
}

/**
 * #1706 : ce qu'une écriture restée sans réponse (délai, connexion coupée, 5xx) ajoute au message,
 * pour le collègue IA. Graph a peut-être écrit : le brouillon est peut-être enregistré, l'événement
 * peut-être créé, et Outlook envoie l'invitation dès la création. Sans ces mots, le collègue IA
 * recommençait, et faisait un second brouillon, ou une seconde invitation reçue par les invités.
 */
export const BROUILLON_PEUT_ETRE_ENREGISTRE =
  "The draft may have been saved all the same. Do not create it again: ask the person to check their Outlook Drafts folder first.";
export const EVENEMENT_PEUT_ETRE_CREE =
  "The event may have been created all the same, and Outlook may already have sent the invitation to its attendees. Do not create it again: read the calendar over this time with list_events, and tell the person, before any new attempt.";

/** L'échec d'une écriture de Graph, avec la suite à donner quand elle a peut-être eu lieu (#1706). */
function echecDEcriture(
  result: { message: string; ecriturePeutEtreFaite?: true },
  suite: string,
): McpCallResult {
  if (!result.ecriturePeutEtreFaite) return failure(result.message);
  const phrase = /[.!?]$/.test(result.message)
    ? result.message
    : `${result.message}.`;
  return failure(`${phrase} ${suite}`);
}

type Recipient = { emailAddress?: { name?: string; address?: string } };
type Message = {
  id?: string;
  subject?: string;
  from?: Recipient;
  toRecipients?: Recipient[];
  ccRecipients?: Recipient[];
  receivedDateTime?: string;
  isRead?: boolean;
  hasAttachments?: boolean;
  bodyPreview?: string;
  body?: { contentType?: string; content?: string };
  webLink?: string;
  parentFolderId?: string;
};
/*
 * CE QU'UN TIERS A ÉCRIT ET QUE LE MODÈLE LIT (#328). Un courriel, une invitation, un fichier
 * partagé viennent de n'importe qui. Leur texte passe par `cleanText`, la règle des PDF (#111) et de
 * la messagerie IMAP (#298), AVANT l'enveloppe des contenus extérieurs (`vendorAnswer`), qui ne
 * retire rien : les demi-paires UTF-16 isolées deviennent U+FFFD, puis les caractères de format
 * invisibles partent, dont les étiquettes (U+E0000 à U+E007F), qui écrivent une consigne qu'aucun
 * écran ne montre, et les forçages de direction (U+202E), qui font lire autre chose que ce qu'une
 * personne voit.
 *
 * Un champ d'une ligne (sujet, aperçu, noms et adresses, titre et lieu d'un événement, nom de
 * fichier, de dossier ou de pièce jointe) passe par `surUneLigne`, la règle de la messagerie IMAP
 * (#310), à côté de `cleanText` (#335) : `cleanText`, puis chaque fin de ligne devient une espace,
 * pour qu'il n'écrive pas une fausse ligne (`from:`, `attendees:`, un faux message d'une liste)
 * dans ce que le modèle lit. Un corps de texte (un courriel, un fichier) garde ses lignes.
 *
 * Le sujet d'un message ou d'une invitation et le nom d'un fichier sont aussi le texte d'un lien
 * Markdown vers Outlook ou SharePoint : `markdownLinkText` y échappe ce qui détournerait ce lien vers
 * une adresse écrite plus loin dans la ligne, par exemple dans le nom de l'expéditeur (revue de la
 * PR 332). Hors du texte d'un lien, un champ d'une ligne a son Markdown échappé de même
 * (`markdownText`, `markdownLine` en tête de ligne, #346) : un lieu, un aperçu, un nom de pièce
 * jointe n'écrivent ni lien, ni image, ni balise, ni entité, ni bloc. Le nom d'une personne est cité
 * entre guillemets, et son adresse n'arrive au modèle que valide, sinon dite illisible (`who`, #358).
 * Le corps d'un courriel ou d'un fichier reste du texte cité, non échappé.
 *
 * Le corps d'un courriel arrive en texte : Graph convertit le HTML (`Prefer:
 * outlook.body-content-type="text"`), et c'est ce texte qui est nettoyé. Nettoyer le HTML brut ne
 * suffirait pas : une étiquette s'y écrit en entité (`&#xE0049;`), que seule la conversion décode.
 *
 * Ce que Graph écrit lui-même (identifiants, dates, liens, statuts) passe tel quel. Un champ vidé
 * par le nettoyage se dit comme une absence (« (no subject) », l'adresse sans nom).
 */

/** Un champ d'une ligne écrit par un tiers, nettoyé ; vide s'il ne reste rien. */
const cleanField = (value: string | undefined) =>
  surUneLigne(value ?? "").trim();

/**
 * Une personne écrite par un tiers (expéditeur, destinataire, organisateur, participant), comme la
 * messagerie l'écrit (#358) :
 *  - le nom est cité entre guillemets, ses `"` et `\` échappés (`entreGuillemets`, #335), son
 *    Markdown aussi ({@link citationMarkdown}, #346) : un nom qui imite une adresse
 *    (`"chef@ministere.fr"`) ne se lit plus comme l'expéditeur ;
 *  - l'adresse n'arrive au modèle que valide et inchangée par le nettoyage (`adresseLue`), entre
 *    `<…>`, où le Markdown n'en fait qu'un lien `mailto:` vers elle-même ; sinon
 *    {@link ADRESSE_ILLISIBLE}, sans rien en recopier.
 * Graph rend l'adresse comme nom quand la personne n'en a pas : le nom n'est alors pas répété.
 */
const who = (recipient: Recipient | undefined) => {
  const rawName = recipient?.emailAddress?.name;
  const rawAddress = recipient?.emailAddress?.address;
  const name = rawName === rawAddress ? "" : cleanField(rawName);
  const address = adresseLue(rawAddress);
  const shown = address
    ? `<${address}>`
    : cleanField(rawAddress)
      ? ADRESSE_ILLISIBLE
      : "";
  if (name && name !== address)
    return shown
      ? `${citationMarkdown(name)} ${shown}`
      : citationMarkdown(name);
  return shown || "(unknown)";
};

/** Combien de caractères de l'aperçu d'un message une liste montre. */
const PREVIEW_CHARS = 200;

function messageLine(message: Message): string {
  const subject = cleanField(message.subject) || "(no subject)";
  const parts = [
    message.webLink
      ? `[${markdownLinkText(subject)}](${message.webLink})`
      : markdownLine(subject),
    `from ${who(message.from)}`,
  ];
  if (message.receivedDateTime) parts.push(message.receivedDateTime);
  if (message.isRead === false) parts.push("unread");
  if (message.hasAttachments) parts.push("attachments");
  if (message.id) parts.push(`id: ${message.id}`);
  const preview = cleanField(message.bodyPreview).replace(/\s+/g, " ");
  // La coupe peut tomber au milieu d'une paire UTF-16 (un emoji) : la demi-paire laissée devient
  // U+FFFD, comme dans le résumé de la messagerie IMAP (#298). Le Markdown est échappé après la
  // coupe, qui ne sépare donc jamais une barre oblique de son caractère, et la ligne de l'aperçu
  // ne fait pas de bloc (#346).
  return `- ${parts.join(" · ")}${preview ? `\n  ${markdownLine(preview.slice(0, PREVIEW_CHARS).toWellFormed())}` : ""}`;
}

function eventLine(event: CalendarEvent): string {
  const subject = cleanField(event.subject) || "(no title)";
  const parts = [
    event.webLink
      ? `[${markdownLinkText(subject)}](${event.webLink})`
      : markdownLine(subject),
    plageDe(event),
  ];
  const location = cleanField(event.location?.displayName);
  if (location) parts.push(outlookLieu(markdownText(location)));
  if (event.organizer) parts.push(outlookOrganisateur(who(event.organizer)));
  if (event.showAs) parts.push(outlookAffiche(event.showAs));
  if (event.isCancelled) parts.push(OUTLOOK_ANNULE);
  const attendees = (event.attendees ?? []).map(who);
  if (attendees.length > 0) parts.push(outlookInvites(attendees.join(", ")));
  if (event.id) parts.push(outlookId(event.id));
  return `- ${parts.join(SEPARATEUR)}`;
}

/**
 * #1752 : les heures d'un événement pour le modèle. Une journée entière se dit par ses dates, comme
 * dans CalDAV et dans la partie structurée : Graph la rend de minuit à minuit, sans fuseau, et le
 * modèle, à qui l'outil dit que les heures sont en UTC, la décalait vers le fuseau de la personne.
 */
function plageDe(event: CalendarEvent): string {
  const journees = journeesDe(event);
  if (!journees) return outlookPlage(event.start.dateTime, event.end.dateTime);
  return journees.dernierJour
    ? outlookJournees(journees.jour, journees.dernierJour)
    : outlookJournee(journees.jour);
}

/**
 * #1614 : une journée entière, par ses dates. Graph la rend de minuit à minuit dans le fuseau
 * demandé (UTC) ; la fin est le lendemain du dernier jour.
 */
function journeesDe(
  event: CalendarEvent,
): { jour: string; dernierJour?: string } | null {
  const debut = event.start.dateTime;
  const fin = event.end.dateTime;
  const jour = /^\d{4}-\d{2}-\d{2}/;
  if (!event.isAllDay || !jour.test(debut) || !jour.test(fin)) return null;
  const premier = debut.slice(0, 10);
  const dernier = new Date(
    Date.parse(`${fin.slice(0, 10)}T00:00:00Z`) - 86_400_000,
  )
    .toISOString()
    .slice(0, 10);
  return dernier > premier
    ? { jour: premier, dernierJour: dernier }
    : { jour: premier };
}

const AFFICHAGES_GRAPH = new Set([
  "free",
  "tentative",
  "busy",
  "oof",
  "workingElsewhere",
  "unknown",
]);

/**
 * #1614 : le même événement, pour la partie structurée de l'écran (`shared/agenda-evenements.ts`).
 * Les mêmes valeurs que {@link eventLine}, chacune à sa place. Une journée entière se dit par ses
 * dates : Graph la rend de minuit à minuit dans le fuseau demandé (UTC).
 */
function eventData(event: CalendarEvent): EvenementAgenda {
  const subject = cleanField(event.subject);
  const e: EvenementAgenda = {};
  const journees = journeesDe(event);
  if (journees) {
    e.jour = journees.jour;
    if (journees.dernierJour) e.dernierJour = journees.dernierJour;
  } else {
    e.debut = `${event.start.dateTime}Z`;
    e.fin = `${event.end.dateTime}Z`;
  }
  // L'objet et le lien à part : l'écran fait le lien lui-même, d'une adresse https vérifiée.
  if (subject) e.objet = markdownText(subject);
  if (event.webLink) e.lien = event.webLink;
  const location = cleanField(event.location?.displayName);
  if (location) e.lieu = markdownText(location);
  if (event.organizer) e.organisateur = personneDe(event.organizer);
  if (event.showAs && AFFICHAGES_GRAPH.has(event.showAs))
    e.affichage = event.showAs as EvenementAgenda["affichage"];
  if (event.isCancelled) e.annule = true;
  const attendees = (event.attendees ?? []).map(personneDe);
  if (attendees.length > 0) e.invites = attendees;
  return e;
}

/**
 * #1614 : une personne, comme {@link who} la lit, pour la partie structurée : le nom (échappé comme
 * le texte), l'adresse seulement si elle est valide et inchangée (`adresseLue`), sinon illisible.
 */
function personneDe(recipient: Recipient | undefined): PersonneAgenda {
  const rawName = recipient?.emailAddress?.name;
  const rawAddress = recipient?.emailAddress?.address;
  const name = rawName === rawAddress ? "" : cleanField(rawName);
  const address = adresseLue(rawAddress);
  const p: PersonneAgenda = {};
  if (name && name !== address) p.nom = markdownText(name);
  if (address) p.adresse = address;
  else if (cleanField(rawAddress) || !p.nom) p.illisible = true;
  return p;
}

/** Les identifiants gardés par l'audit : bornés, jamais vides. */
const capped = (ids: (string | undefined)[]) =>
  ids
    .filter((id): id is string => typeof id === "string" && id !== "")
    .slice(0, MAX_AUDITED_IDS);

const MESSAGE_FIELDS =
  "id,subject,from,receivedDateTime,isRead,hasAttachments,bodyPreview,webLink,parentFolderId";

/**
 * Escouade (#1567) : la page demandée d'une liste, de 1 à {@link MAX_LIST_PAGE}, ou null. Absente,
 * la première. Même règle que les listes de Docs (#1539).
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

/** Le refus d'une page hors bornes, rendu avant toute requête. */
const pageRefusal = () =>
  failure(
    `page must be a whole number from 1 to ${MAX_LIST_PAGE}, as given by the note of the previous page.`,
  );

/**
 * Escouade (#1567) : la note d'une liste qui continue, hors de l'enveloppe des contenus extérieurs,
 * comme celle de Docs (#1539). `total` : le nombre de résultats que Graph estime, ou null.
 */
function partialNote(
  what: "Outlook list" | "OneDrive and SharePoint search",
  item: "message" | "file",
  tool: string,
  page: number,
  total: number | null,
): string {
  const pages = total !== null ? Math.ceil(total / PAGE_SIZE) : null;
  const where =
    pages !== null && pages > page
      ? `This is page ${page} of about ${pages} (Microsoft 365 estimates ${total} ${item}s in all).`
      : `This is page ${page}.`;
  const next =
    page < MAX_LIST_PAGE
      ? ` To read on, call ${tool} with the same arguments and page ${page + 1}.`
      : ` No further page is read here: the person checks the rest in ${item === "message" ? "Outlook" : "OneDrive or SharePoint"}.`;
  return `Partial ${what}. Do not assume a ${item} is absent. ${where}${next}`;
}

/**
 * Une liste de messages, une page à la fois.
 *
 * Escouade (#1567) : Graph rend une page (`$top`) et annonce la suite par `@odata.nextLink`. Seule
 * la présence de cette adresse compte : elle n'est jamais suivie, ni rendue au modèle (« aucune
 * adresse de page suivante ne vient du modèle », en tête de ce fichier). La page suivante est
 * redemandée ici, sur le même chemin écrit dans ce fichier, avec `$skip`, calculé depuis un numéro
 * de page vérifié avant toute requête. Avant, seule la première page était lue, sans le dire : le
 * collègue IA pouvait conclure qu'un courriel manquait.
 */
async function listMessages(
  connection: Connection,
  tool: "list_recent_mail" | "search_mail",
  path: string,
  query: Record<string, string>,
  pageArgument: unknown,
): Promise<McpCallResult> {
  const page = listPageOf(pageArgument);
  if (page === null) return pageRefusal();
  const result = await graph(connection, "GET", path, {
    query: {
      $top: String(PAGE_SIZE),
      ...(page > 1 ? { $skip: String((page - 1) * PAGE_SIZE) } : {}),
      $select: MESSAGE_FIELDS,
      ...query,
    },
  });
  if (!result.ok) return failure(result.message);
  const body = await json<{ value?: Message[]; "@odata.nextLink"?: unknown }>(
    result.response,
  );
  const messages = body?.value ?? [];
  const more = text(body?.["@odata.nextLink"]) !== null;
  if (messages.length === 0 && page > 1 && !more)
    return asResult(
      `Page ${page} of this list has no message: it ends before. Call ${tool} again without page to read it from the start.`,
    );
  const answer = {
    // Une page vide qui annonce une suite ne dit pas « rien trouvé » : la note dit de lire la suite.
    ...asResult(
      messages.length === 0 && more
        ? "No message could be shown on this page."
        : messages.map(messageLine).join("\n"),
    ),
    identifiers: { messageIds: capped(messages.map((message) => message.id)) },
  };
  if (!more) return answer;
  return {
    ...answer,
    truncated: true,
    note: partialNote("Outlook list", "message", tool, page, null),
  };
}

/** Une lecture partielle (206) peut aussi contenir un JSON bien formé. */
async function calendarResponse(response: Response) {
  if (response.status === 200) return json<unknown>(response);
  await response.body?.cancel().catch(() => {});
  return null;
}

/** Les événements d'une fenêtre, en UTC. */
async function eventsBetween(
  connection: Connection,
  start: Date,
  end: Date,
  top: number,
): Promise<
  | { ok: true; events: CalendarEvent[]; more: boolean }
  | { ok: false; message: string; status?: number; signal?: AbortSignal }
> {
  const result = await graph(connection, "GET", "/me/calendarView", {
    query: {
      startDateTime: start.toISOString(),
      endDateTime: end.toISOString(),
      $top: String(top),
      $orderby: "start/dateTime",
      $select:
        "id,subject,start,end,location,organizer,attendees,showAs,isCancelled,isAllDay,webLink",
    },
    prefer: 'outlook.timezone="UTC"',
  });
  if (!result.ok) return result;
  const page = calendarPage(
    await calendarResponse(result.response),
    start,
    end,
  );
  if (!page)
    return {
      ok: false,
      signal: result.signal,
      message: OUTLOOK_AGENDA_ILLISIBLE,
    };
  return { ok: true, ...page };
}

type Interval = [number, number];

/** Les créneaux libres pour tous dans la fenêtre, au plus {@link MAX_SLOTS}. */
export function freeSlots(
  start: Date,
  end: Date,
  durationMs: number,
  busy: readonly Interval[],
): Interval[] {
  const slots: Interval[] = [];
  let at = Math.ceil(start.getTime() / SLOT_STEP_MS) * SLOT_STEP_MS;
  while (at + durationMs <= end.getTime() && slots.length < MAX_SLOTS) {
    const until = at + durationMs;
    const clash = busy.some(([from, to]) => from < until && to > at);
    if (clash) {
      at += SLOT_STEP_MS;
      continue;
    }
    slots.push([at, until]);
    // Le créneau suivant commence après celui-ci, pour proposer des choix distincts.
    at = Math.ceil(until / SLOT_STEP_MS) * SLOT_STEP_MS;
  }
  return slots;
}

/**
 * Fork Escouade (#40) : un PDF de OneDrive ou SharePoint se lit comme un PDF joint, par le même
 * lecteur isolé (`server/src/documents/pdf-text.ts`) et sous les mêmes plafonds : 8 Mo, 300 pages,
 * 20 secondes, 512 Mo de mémoire. La lecture se fait APRÈS le téléchargement, qui garde toutes ses
 * portes (Graph, puis SharePoint seulement, sans jeton) : aucun hôte nouveau.
 *
 * Escouade (#1746) : c'est la part d'un appel, pas la fin de la lecture. Le PDF se lit jusqu'à la
 * limite d'une pièce jointe (`MAX_EXTRACTED_CHARACTERS`), et chaque appel en rend au plus ce nombre
 * de caractères, pour tenir dans un résultat d'outil ({@link MAX_RESULT_CHARS}) avec le nom et la
 * note des pages sans texte ; la note de coupe dit d'où reprendre (`pdfPartResult`).
 */
const PDF_RESULT_CHARACTERS = MAX_RESULT_CHARS - 1_000;

/** Annoncé PDF par Graph, ou nommé `.pdf`. La signature tranche ensuite, dans `extractPdfText`. */
function looksLikePdf(mimeType: string | undefined, name: string): boolean {
  return (
    mediaTypeOf(mimeType ?? "") === ACCEPTED_PDF_MIME || /\.pdf$/i.test(name)
  );
}

/**
 * Les octets d'un téléchargement, ou `null` dès qu'ils dépassent `maxBytes` : la suite n'est pas
 * téléchargée. La taille donnée par Graph a déjà été vérifiée, mais c'est le corps reçu qui compte.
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
 * La voie de la personne pour qui on lit, chez le lecteur de PDF : son identifiant, la même voie que
 * ses envois et ses tours (`PDF_LIMITS` dans `documents/pdf-text.ts`). Ses PDF passent l'un après
 * l'autre, et elle n'occupe qu'une place à la fois dans la file commune.
 *
 * PAS LE JETON : Microsoft 365 en émet un neuf à chaque appel (`plugin-store/context.ts`), si bien
 * qu'une voie par jeton serait une voie par lecture, et une personne seule remplirait la file en
 * lançant ses lectures en parallèle.
 *
 * SANS PERSONNE, PAS DE LECTURE (#111). Un appel qui n'en nomme pas entrerait directement dans la
 * file commune, hors de toute voie. Aucun chemin d'aujourd'hui ne l'omet : `plugin-store/calls.ts`
 * passe la personne, et un appel sans elle n'a pas de jeton Microsoft 365. Mais rien ne le tenait :
 * `read_file` refuse donc un PDF avant de le télécharger quand la personne manque.
 */
function pdfReader(connection: Connection): string | undefined {
  return connection.actorId || undefined;
}

/**
 * Le texte d'un PDF téléchargé, ou une phrase en français qui dit au modèle pourquoi il n'y en a pas.
 * `name` est le nom nettoyé ; son Markdown est échappé ici, en tête de ligne ou dans une phrase
 * (#346).
 *
 * Escouade (#1746) : à partir du caractère `from` (1 pour le début). Le PDF se lit toujours avec la
 * limite d'une pièce jointe, et la part de l'appel y est découpée (`pdfPartResult`) : la note dit
 * d'où reprendre. Avant, il se lisait avec la limite d'un appel, et sa suite ne se lisait pas.
 */
async function pdfResult(
  cleanName: string,
  response: Response,
  reader: string | undefined,
  from = 1,
): Promise<McpCallResult> {
  const name = markdownText(cleanName);
  /*
   * Le corps arrive sous le délai de la requête (`REQUEST_TIMEOUT_MS`) : un serveur qui sert le
   * fichier au compte-gouttes fait échouer la lecture du flux, avec une erreur brute en anglais.
   * Elle devient un constat en français, comme les autres refus.
   */
  let bytes: Uint8Array | null;
  try {
    bytes = await readBytesAtMost(response, MAX_PDF_BYTES);
  } catch {
    return refusal(
      `${productName()} n'a pas lu « ${name} » : son téléchargement depuis Microsoft 365 n'a pas abouti.`,
    );
  }
  if (bytes === null) return refusal(pdfFileRefusal("too-large", name));
  const read = await extractPdfText(bytes, {
    maxCharacters: MAX_EXTRACTED_CHARACTERS,
    reader,
  });
  if (!read.ok) return refusal(pdfFileRefusal(read.reason, name));
  const { pages } = read.value;
  return pdfPartResult(read.value, {
    head: `${markdownLine(cleanName)} (PDF, ${pages} page${pages > 1 ? "s" : ""})`,
    from,
    perCall: PDF_RESULT_CHARACTERS,
  });
}

type DriveHit = {
  resource?: {
    id?: string;
    name?: string;
    webUrl?: string;
    lastModifiedDateTime?: string;
    size?: number;
    file?: { mimeType?: string };
    parentReference?: { driveId?: string };
  };
  summary?: string;
};

/**
 * Escouade (#367, point 6) : le sujet et le corps d'un brouillon, sans les barres obliques que le
 * modèle a recopiées d'un champ échappé, AVANT la carte de validation (`brouillonSansEchappement`,
 * `markdown-link.ts`). Les arguments rendus remplacent ceux du modèle pour la carte, la règle et
 * l'écriture (`calls.ts`) : la personne valide le brouillon tel qu'il s'écrira, barres retirées.
 * Aucune lecture chez Graph pour un brouillon : la connexion n'est ouverte que pour un événement
 * (#2138).
 *
 * Escouade (#381, point 8) : de même pour le sujet, le lieu et le texte d'une invitation
 * (`create_event`). Graph les écrit en texte brut (`contentType: "Text"` pour le texte), et Outlook
 * envoie l'invitation dès sa création : un sujet recopié de `list_events` ou de `read_mail`
 * (`Point \[EXT\] R\&D`) partait chez les invités avec ses barres obliques. L'invitation part telle
 * que la carte la montre, et la carte montre le texte sans les barres que l'échappement avait
 * posées : c'est ce texte que Graph reçoit. Ce qu'un champ perd est celui d'un brouillon
 * (`sansEchappementMarkdown`). Depuis #412 (point 4), c'est la règle de ce que les connecteurs
 * d'Escouade font partir chez un tiers en texte brut, `send_mail` de la messagerie compris.
 */
export async function readBeforeApproval(
  toolName: string,
  args: Record<string, unknown>,
  // #1658 : pour la date, seul l'état de la demande est lu, sans ouvrir la connexion. #2138 : elle
  // s'ouvre pour chercher un événement identique.
  connection?: (() => Promise<Connection>) & {
    etatDeLAppel?: () => Promise<{ answeredCall?: true; approvedCall?: true }>;
    peutLire?: (
      outil: string,
      args: Record<string, unknown>,
    ) => Promise<boolean>;
  },
): Promise<{ args: Record<string, unknown> } | { refusal: string } | null> {
  if (toolName === "create_event") {
    const span = eventWindow(args);
    if (!span.ok) return { refusal: span.message };
    // #1658 : l'état de la demande de cet appel, lu sans ouvrir la connexion.
    const finie = entreeFinie(span.end.getTime(), Date.now());
    const etat =
      (finie || args.duplicateAccepted !== true) && connection?.etatDeLAppel
        ? await connection.etatDeLAppel()
        : {};
    if (finie) {
      if (!etat.answeredCall)
        return {
          refusal: datePassee(span.end.getTime(), etat.approvedCall === true),
        };
    } else if (
      connection &&
      args.duplicateAccepted !== true &&
      // Un appel déjà répondu ou commencé : la porte rend ce qui a été fait, même si le compte a été
      // retiré depuis, et son propre événement n'est pas un doublon.
      !etat.answeredCall &&
      // Cette lecture suit les droits de `list_events` : sans eux, la carte vient sans vérification.
      (await connection.peutLire?.("list_events", {
        start: args.start,
        end: args.end,
      }))
    ) {
      const refusal = await dejaDansLAgenda(
        connection,
        // L'objet tel qu'il s'écrira, sans les barres obliques que le modèle a recopiées.
        champsSansEchappement(args, ["subject"])?.subject ?? args.subject,
        span.start,
        span.end,
      );
      if (refusal) return { refusal };
    }
  }
  const ecrits =
    toolName === "create_draft"
      ? brouillonSansEchappement(args)
      : toolName === "create_event"
        ? champsSansEchappement(args, ["subject", "location", "body"])
        : null;
  // #1710 : chaque invité une fois sur la carte, comme dans la requête à Graph.
  // Seulement une liste valide : une adresse fautive est refusée à sa place dans la liste du modèle.
  const invites =
    toolName === "create_event" &&
    Array.isArray(args.attendees) &&
    addresses(args.attendees, "attendees").ok
      ? inviteesUneFois(args.attendees)
      : null;
  if (invites && invites.length !== (args.attendees as unknown[]).length)
    return { args: { ...(ecrits ?? args), attendees: invites } };
  return ecrits ? { args: ecrits } : null;
}

/**
 * Escouade (#2138) : le refus d'un événement déjà dans l'agenda, pour le modèle. L'objet n'y est pas
 * répété : c'est celui qu'il a écrit.
 */
export const EVENEMENT_DEJA_LA =
  "Un événement de même objet, au même début et à la même fin, est déjà dans l'agenda Outlook de la personne. Rien n'a été créé, et aucune invitation n'est partie cette fois. Dites-le-lui. Pour inviter quelqu'un de plus, elle l'ajoute elle-même à cet événement dans Outlook : cet outil ne le modifie pas. Si elle veut quand même un second événement, rappelez l'outil avec duplicateAccepted à true.";

/** Un objet tel qu'on le compare : ni les blancs, ni les majuscules ne comptent. */
const objetCompare = (objet: unknown): string =>
  cleanField(typeof objet === "string" ? objet : "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

/** Le plus d'événements lus sur le créneau demandé : au-delà, le doublon peut échapper. */
const MAX_COMPARED = 50;

/**
 * Escouade (#2138) : le refus si l'agenda Outlook de la personne a déjà cet événement. Même objet, même
 * début, même fin, pas annulé. Redemander une invitation après une coupure, ou depuis un autre sujet,
 * en créait une seconde, et les invités la recevaient deux fois. L'agenda CalDAV l'évite par une
 * référence stable (`uidStable`, `caldav.ts`), que Graph n'offre pas à relire.
 *
 * UNE LECTURE QUI ÉCHOUE NE BLOQUE RIEN, ouverture du compte comprise : la carte vient, comme avant.
 * La personne la lit, et un agenda illisible un instant n'empêche pas d'inviter. Un compte absent se dit
 * après l'accord, comme avant. Seul l'arrêt du tour refuse l'appel, sans carte (#379).
 */
async function dejaDansLAgenda(
  connection: () => Promise<Connection>,
  subject: unknown,
  start: Date,
  end: Date,
): Promise<string | null> {
  const objet = objetCompare(subject);
  if (!objet) return null;
  let ouverte: Connection | undefined;
  let lus: Awaited<ReturnType<typeof eventsBetween>> | undefined;
  try {
    ouverte = await connection();
    lus = await eventsBetween(ouverte, start, end, MAX_COMPARED);
  } catch {
    // Dit plus bas : arrêt, ou lecture impossible.
  }
  // Le tour arrêté : `avecArret` ne relance rien, et rend sa phrase.
  if (ouverte?.signal?.aborted)
    return (
      await avecArret(ouverte.signal, "Microsoft 365", true, async () =>
        failure(EVENEMENT_DEJA_LA),
      )
    ).text;
  if (!lus?.ok) return null;
  return lus.events.some((event) => {
    const [from, to] = interval(event);
    return (
      !event.isCancelled &&
      from === start.getTime() &&
      to === end.getTime() &&
      objetCompare(event.subject) === objet
    );
  })
    ? EVENEMENT_DEJA_LA
    : null;
}

/**
 * Escouade (#1710) : une liste d'invités où chaque adresse ne vient qu'une fois, sous sa première
 * graphie. Deux adresses sont la même quand elles ne diffèrent que par les majuscules ou les espaces
 * autour : Exchange ne distingue pas les majuscules d'une adresse. Le collègue IA recopie ses invités
 * d'une transcription, d'un courriel ou de `list_events`, et la même personne pouvait y venir deux
 * fois : la carte la montrait deux fois, Graph la recevait deux fois, et le résultat la comptait deux
 * fois. Seules les majuscules ASCII sont ramenées aux minuscules : `toLowerCase()` replierait le
 * signe kelvin (U+212A), ohm (U+2126) ou angström (U+212B) sur une lettre ASCII, et fusionnerait
 * deux adresses différentes. La partie locale d'une adresse peut, selon la RFC 5321 (§ 2.4),
 * distinguer les majuscules ; Exchange ne le fait pas, et la carte montre la liste qui partira.
 * N'est appelée que sur une liste qu'`addresses()` accepte.
 */
function inviteesUneFois<T>(list: readonly T[]): T[] {
  const vues = new Set<string>();
  return list.filter((entry) => {
    if (typeof entry !== "string") return true;
    const cle = entry.trim().replace(/[A-Z]/g, (c) => c.toLowerCase());
    if (vues.has(cle)) return false;
    vues.add(cle);
    return true;
  });
}

/** Les outils qui écrivent : une fois partie, leur requête va à son terme (#379). */
const ECRITURES: ReadonlySet<string> = new Set([
  "create_draft",
  "create_event",
  "save_file_to_computer",
]);

/**
 * Un appel d'outil. Escouade (#379) : arrêté avec le tour, il ne part pas, et une lecture en cours
 * est coupée (`arret-des-appels.ts`).
 */
export async function callTool(
  connection: Connection,
  toolName: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  return await avecArret(
    connection.signal,
    "Microsoft 365",
    !ECRITURES.has(toolName),
    () =>
      appeler(connection, toolName, args).catch((error: unknown) => {
        // Escouade (#519, point 2) : seulement une lecture trop longue. Tout le reste remonte.
        if (error instanceof ReponseTropLongue)
          return failure(
            `Microsoft 365 answered with more than ${MAX_GRAPH_RESPONSE_CHARS} characters, which this deployment does not read.`,
          );
        throw error;
      }),
  );
}

async function appeler(
  connection: Connection,
  toolName: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  if (toolName === "list_recent_mail") {
    return await listMessages(
      connection,
      toolName,
      "/me/mailFolders/inbox/messages",
      { $orderby: "receivedDateTime desc" },
      args.page,
    );
  }

  if (toolName === "search_mail") {
    const query = text(args.query);
    if (!query) return failure("A search needs something to search for.");
    // Entre guillemets pour Graph ; un guillemet dans la recherche fermerait la phrase.
    const phrase = query.replace(/["\\]/g, " ").trim();
    if (!phrase) return failure("A search needs something to search for.");
    return await listMessages(
      connection,
      toolName,
      "/me/messages",
      { $search: `"${phrase}"` },
      args.page,
    );
  }

  if (toolName === "read_mail") {
    const id = graphIdSegment(args.messageId);
    if (!id)
      return failure(
        "read_mail needs the message id that a list or a search returned.",
      );
    const result = await graph(connection, "GET", `/me/messages/${id}`, {
      query: {
        $select:
          "id,subject,from,toRecipients,ccRecipients,receivedDateTime,body,hasAttachments,webLink,parentFolderId",
      },
      // Le corps en texte, pas en HTML : moins de jetons, et pas de balises à interpréter.
      prefer: 'outlook.body-content-type="text"',
    });
    if (!result.ok) return failure(result.message);
    const message = await json<Message>(result.response);
    if (!message)
      return failure(
        "Microsoft 365 answered with something other than a message.",
      );

    let attachments: string[] = [];
    if (message.hasAttachments) {
      const listed = await graph(
        connection,
        "GET",
        `/me/messages/${id}/attachments`,
        {
          query: { $select: "name,contentType,size" },
        },
      );
      if (listed.ok) {
        const body = await json<{
          value?: { name?: string; contentType?: string; size?: number }[];
        }>(listed.response);
        // Le nom et le type d'une pièce jointe, l'expéditeur les a choisis : nettoyés, et leur
        // Markdown échappé (#346).
        attachments = (body?.value ?? []).map((attachment) => {
          const contentType = markdownText(cleanField(attachment.contentType));
          return `${markdownText(cleanField(attachment.name)) || "(unnamed)"}${contentType ? ` (${contentType}` : ""}${attachment.size ? `, ${attachment.size} bytes)` : contentType ? ")" : ""}`;
        });
      }
    }

    const subject = cleanField(message.subject) || "(no subject)";
    const lines = [
      message.webLink
        ? `[${markdownLinkText(subject)}](${message.webLink})`
        : markdownLine(subject),
      `from: ${who(message.from)}`,
      `to: ${(message.toRecipients ?? []).map(who).join(", ") || "(nobody)"}`,
    ];
    if ((message.ccRecipients ?? []).length > 0) {
      lines.push(`cc: ${(message.ccRecipients ?? []).map(who).join(", ")}`);
    }
    if (message.receivedDateTime)
      lines.push(`received: ${message.receivedDateTime}`);
    if (attachments.length > 0)
      lines.push(`attachments: ${attachments.join("; ")}`);
    lines.push(
      `id: ${message.id ?? args.messageId}`,
      "",
      // Le texte que Graph a tiré du HTML, nettoyé après cette conversion : il garde ses lignes.
      cleanText(message.body?.content ?? ""),
    );
    return {
      ...asResult(lines.join("\n")),
      identifiers: {
        messageId: message.id ?? String(args.messageId),
        ...(message.parentFolderId ? { folderId: message.parentFolderId } : {}),
      },
    };
  }

  if (toolName === "create_draft") {
    /*
     * Le sujet et le corps tels que la carte les a montrés : les barres obliques recopiées d'un champ
     * échappé sont retirées avant elle (#367, point 6, {@link readBeforeApproval}), pas ici.
     */
    const body = typeof args.body === "string" ? args.body : null;
    if (body === null) return failure("A draft needs a body.");

    if (args.replyToMessageId !== undefined && args.replyToMessageId !== null) {
      const id = graphIdSegment(args.replyToMessageId);
      if (!id)
        return failure(
          "replyToMessageId must be the id of a message from this mailbox.",
        );
      // `createReply` enregistre un brouillon de réponse ; `reply` l'enverrait, et n'est jamais appelé.
      const result = await graph(
        connection,
        "POST",
        `/me/messages/${id}/createReply`,
        {
          body: { comment: body },
          write: true,
        },
      );
      if (!result.ok)
        return echecDEcriture(result, BROUILLON_PEUT_ETRE_ENREGISTRE);
      if (result.response.status !== 201)
        return draftUnconfirmed(result.response);
      const draft = await jsonApresEcriture<Message>(result.response);
      const link = markdownAutolink(draft?.webLink);
      return {
        // #1543 : la phrase est écrite dans `shared/`, et le fil la relit pour la personne.
        text: brouillonOutlookEnregistre(true, link, draft?.id || undefined),
        isError: false,
        truncated: false,
        identifiers: {
          draftId: draft?.id ?? "",
          inReplyTo: String(args.replyToMessageId),
          /*
           * Le destinataire d'une réponse est l'expéditeur du message, que Graph rend tel qu'il l'a
           * écrit : au registre, par la règle des adresses que le modèle lit (#346, point 3 ; #358).
           * Une adresse que le nettoyage changerait y est dite illisible, jamais nettoyée : nettoyée,
           * elle en nommerait une autre.
           */
          recipients: capped(
            (draft?.toRecipients ?? []).map((r) => {
              const address = r.emailAddress?.address;
              if (!address?.trim()) return undefined;
              return adresseLue(address) ?? ADRESSE_ILLISIBLE;
            }),
          ),
        },
      };
    }

    const to = addresses(args.to, "to");
    if (!to.ok) return failure(to.message);
    const cc = addresses(args.cc, "cc");
    if (!cc.ok) return failure(cc.message);
    const subject = typeof args.subject === "string" ? args.subject : "";
    const recipient = (address: string) => ({ emailAddress: { address } });
    const result = await graph(connection, "POST", "/me/messages", {
      body: {
        subject,
        body: { contentType: "Text", content: body },
        toRecipients: to.list.map(recipient),
        ccRecipients: cc.list.map(recipient),
      },
      write: true,
    });
    if (!result.ok)
      return echecDEcriture(result, BROUILLON_PEUT_ETRE_ENREGISTRE);
    if (result.response.status !== 201)
      return draftUnconfirmed(result.response);
    const draft = await jsonApresEcriture<Message>(result.response);
    const link = markdownAutolink(draft?.webLink);
    return {
      text: brouillonOutlookEnregistre(false, link, draft?.id || undefined),
      isError: false,
      truncated: false,
      identifiers: {
        draftId: draft?.id ?? "",
        recipients: capped([...to.list, ...cc.list]),
      },
    };
  }

  if (toolName === "list_events") {
    const span = timeWindow(args);
    if (!span.ok) return failure(span.message);
    const listed = await eventsBetween(
      connection,
      span.start,
      span.end,
      PAGE_SIZE * 2,
    );
    if (!listed.ok) {
      // #1044 : un 403 reste un refus même si son corps tarde. Le signal
      // couvre aussi la lecture après les en-têtes, sans se fier au texte.
      if (listed.status === 403)
        return {
          ...refusal(listed.message),
          calendarAccessDenied: true,
          note: REPLI_AGENDA,
        };
      if (listed.signal?.aborted && !connection.signal?.aborted)
        return {
          ...refusal(
            listed.status
              ? listed.message
              : "Le délai de lecture de l’agenda Microsoft 365 est dépassé.",
          ),
          calendarTimedOut: true,
          note: REPLI_AGENDA,
        };
      return failure(listed.message);
    }
    const lines = listed.events.map(eventLine);
    if (listed.more) lines.push(OUTLOOK_PLUS_D_EVENEMENTS);
    const read = asResult(lines.join("\n"));
    return {
      ...read,
      // #1614 : ce que le fil affiche, en partie structurée, si le texte n'a pas été coupé.
      ...(read.truncated
        ? {}
        : {
            text: avecPartieAgenda(
              read.text,
              {
                evenements: {
                  liste: listed.events.map(eventData),
                  ...(listed.more ? { plus: true as const } : {}),
                },
              },
              MAX_RESULT_CHARS,
            ),
          }),
      identifiers: { eventIds: capped(listed.events.map((event) => event.id)) },
    };
  }

  if (toolName === "find_free_slots") {
    const span = timeWindow(args);
    if (!span.ok) return failure(span.message);
    const minutes =
      typeof args.durationMinutes === "number"
        ? args.durationMinutes
        : Number.NaN;
    if (!Number.isInteger(minutes) || minutes < 5 || minutes > 8 * 60) {
      return failure(OUTLOOK_DUREE_INVALIDE);
    }
    const people = addresses(args.attendees, "attendees");
    if (!people.ok) return failure(people.message);

    // getSchedule reçoit des secondes entières. Resserre la période vers
    // l’intérieur pour interroger et comparer tous les agendas aux mêmes bornes.
    const start = new Date(Math.ceil(span.start.getTime() / 1000) * 1000);
    const end = new Date(Math.floor(span.end.getTime() / 1000) * 1000);
    const durationMs = minutes * 60_000;
    if (end.getTime() - start.getTime() < durationMs)
      return asResult(OUTLOOK_DUREE_TROP_LONGUE);
    const own = await eventsBetween(connection, start, end, BUSY_PAGE_SIZE);
    if (!own.ok) return failure(own.message);
    if (own.more) return failure(OUTLOOK_TROP_D_EVENEMENTS);
    const busy: Interval[] = [];
    for (const event of own.events) {
      if (event.isCancelled || event.showAs === "free") continue;
      busy.push(interval(event));
    }

    const unknown: string[] = [];
    /** #1665 : pour le fil, les adresses à part, et le nombre de ceux qu'Outlook n'a pas nommés. */
    const nommes: string[] = [];
    let sansAdresse = 0;
    if (people.list.length > 0) {
      const schedule = await graph(
        connection,
        "POST",
        "/me/calendar/getSchedule",
        {
          body: {
            schedules: people.list,
            startTime: graphDateTime(start),
            endTime: graphDateTime(end),
            availabilityViewInterval: VIEW_MINUTES,
          },
          prefer: 'outlook.timezone="UTC"',
        },
      );
      if (!schedule.ok) return failure(schedule.message);
      const response = await calendarResponse(schedule.response);
      const calendars = calendarBusy(response, people.list, { start, end });
      if (!calendars) {
        const failed = unavailableAttendees(response, people.list);
        const detail = failed.length
          ? ` Free/busy unknown for: ${failed.map((i) => `attendee #${i}`).join(", ")}.`
          : "";
        return failure(outlookSansDisponibilites(detail));
      }
      for (const range of calendars.busy) busy.push(range);
      for (const address of calendars.unknown) {
        unknown.push(address ? markdownText(address) : "(someone)");
        if (address) nommes.push(markdownText(address));
        else sansAdresse += 1;
      }
    }

    // #1665 : ce que le fil affiche, en partie structurée (`shared/agenda-creneaux.ts`).
    let lines: string[];
    let partie: PartieCreneaux;
    if (unknown.length > 0) {
      lines = [OUTLOOK_INCERTAIN, outlookInconnus(unknown.join(", "))];
      partie = {
        inconnus: {
          invites: nommes,
          ...(sansAdresse ? { sansAdresse } : {}),
        },
      };
    } else {
      const liste = freeSlots(start, end, durationMs, busy).map(
        ([from, to]) => ({
          debut: new Date(from).toISOString(),
          fin: new Date(to).toISOString(),
        }),
      );
      lines = liste.length
        ? liste.map((c) => creneauLigne(c.debut, c.fin))
        : [OUTLOOK_AUCUN_CRENEAU];
      partie = { creneaux: { liste } };
    }
    return {
      text: avecPartieCreneaux(lines.join("\n"), partie, MAX_RESULT_CHARS),
      isError: false,
      truncated: false,
      identifiers: { attendees: capped(people.list) },
    };
  }

  if (toolName === "create_event") {
    const subject = text(args.subject);
    if (!subject) return failure("An event needs a subject.");
    const span = eventWindow(args);
    if (!span.ok) return failure(span.message);
    const people = addresses(args.attendees, "attendees");
    if (!people.ok) return failure(people.message);
    // #1710 : chaque invité une fois, même si l'appel n'est pas passé par la carte.
    people.list = inviteesUneFois(people.list);
    const teams = args.teams === true;
    const result = await graph(connection, "POST", "/me/events", {
      body: {
        subject,
        start: graphDateTime(span.start),
        end: graphDateTime(span.end),
        ...(typeof args.body === "string"
          ? { body: { contentType: "Text", content: args.body } }
          : {}),
        ...(text(args.location)
          ? { location: { displayName: args.location } }
          : {}),
        attendees: people.list.map((address) => ({
          emailAddress: { address },
          type: "required",
        })),
        ...(teams
          ? { isOnlineMeeting: true, onlineMeetingProvider: "teamsForBusiness" }
          : {}),
      },
      write: true,
    });
    if (!result.ok) return echecDEcriture(result, EVENEMENT_PEUT_ETRE_CREE);
    // #1270. Graph confirme la création par 201. Une autre réponse après
    // le POST peut cacher une écriture. Ne pas inciter à la répéter.
    if (result.response.status !== 201) {
      await result.response.body?.cancel().catch(() => {});
      return {
        text: "Microsoft 365 n’a pas confirmé la création de l’événement. Vérifiez votre agenda avant de réessayer.",
        isError: true,
        truncated: false,
      };
    }
    const event = await jsonApresEcriture<{ id?: string; webLink?: string }>(
      result.response,
    );
    // Le modèle et la carte utilisent le même reçu. Ne pas recopier une
    // adresse libre ni un identifiant qui pourrait former un lien Markdown.
    const receipt = eventReceipt(event?.id, event?.webLink);
    const link = markdownAutolink(outlookEventUrl(receipt));
    return withEvent(
      {
        text: `Event created${link ? `: ${link}` : ""}${receipt ? ` (id: ${receipt.id})` : ""}.${people.list.length > 0 ? ` Outlook sent the invitation to ${people.list.length} ${people.list.length === 1 ? "person" : "people"}.` : ""}`,
        isError: false,
        truncated: false,
        identifiers: {
          eventId: receipt?.id ?? "",
          attendees: capped(people.list),
        },
      },
      receipt,
    );
  }

  if (toolName === "search_files") {
    const query = text(args.query);
    if (!query) return failure("A search needs something to search for.");
    /*
     * Escouade (#1567) : la recherche se lit par pages de {@link PAGE_SIZE}. Graph dit qu'elle
     * continue par `moreResultsAvailable` et en estime le total (`total`) ; la page suivante est
     * redemandée par `from`, calculé ici depuis un numéro de page vérifié avant toute requête.
     * Avant, seule la première page était lue, sans le dire.
     */
    const page = listPageOf(args.page);
    if (page === null) return pageRefusal();
    const result = await graph(connection, "POST", "/search/query", {
      body: {
        requests: [
          {
            entityTypes: ["driveItem"],
            query: { queryString: query.slice(0, 500) },
            from: (page - 1) * PAGE_SIZE,
            size: PAGE_SIZE,
          },
        ],
      },
    });
    if (!result.ok) return failure(result.message);
    const body = await json<{
      value?: {
        hitsContainers?: {
          hits?: DriveHit[];
          moreResultsAvailable?: unknown;
          total?: unknown;
        }[];
      }[];
    }>(result.response);
    const containers = (body?.value ?? []).flatMap(
      (answer) => answer.hitsContainers ?? [],
    );
    const hits = containers.flatMap((container) => container.hits ?? []);
    const more = containers.some(
      (container) => container.moreResultsAvailable === true,
    );
    const total =
      containers
        .map((container) => container.total)
        .find(
          (value): value is number =>
            typeof value === "number" &&
            Number.isSafeInteger(value) &&
            value > 0,
        ) ?? null;
    if (hits.length === 0 && page > 1 && !more)
      return asResult(
        `Page ${page} of this search has no file: it ends before. Call search_files again without page to read it from the start.`,
      );
    const lines = hits.map(({ resource }) => {
      // Le nom d'un fichier ou d'un dossier, choisi par qui l'a déposé. Son adresse dans
      // SharePoint le porte aussi : elle passe par `markdownLinkDestination` (#346, point 6).
      const name = cleanField(resource?.name) || "(untitled)";
      const link = markdownLinkDestination(resource?.webUrl);
      const parts = [
        link ? `[${markdownLinkText(name)}](${link})` : markdownLine(name),
      ];
      const type = markdownText(cleanField(resource?.file?.mimeType));
      if (type) parts.push(type);
      if (resource?.lastModifiedDateTime)
        parts.push(`modified ${resource.lastModifiedDateTime}`);
      if (resource?.parentReference?.driveId)
        parts.push(`driveId: ${resource.parentReference.driveId}`);
      if (resource?.id) parts.push(`itemId: ${resource.id}`);
      return `- ${parts.join(" · ")}`;
    });
    const answer = {
      // Une page vide qui annonce une suite ne dit pas « rien trouvé » : la note dit de lire la suite.
      ...asResult(
        lines.length === 0 && more
          ? "No file could be shown on this page."
          : lines.join("\n"),
      ),
      identifiers: {
        files: capped(
          hits.map(({ resource }) =>
            resource?.id
              ? `${resource.parentReference?.driveId ?? "?"}/${resource.id}`
              : undefined,
          ),
        ),
      },
    };
    if (!more) return answer;
    return {
      ...answer,
      truncated: true,
      note: partialNote(
        "OneDrive and SharePoint search",
        "file",
        "search_files",
        page,
        total,
      ),
    };
  }

  if (toolName === "read_file" || toolName === "save_file_to_computer") {
    const drive = graphIdSegment(args.driveId);
    const item = graphIdSegment(args.itemId);
    if (!drive || !item) {
      return failure(
        `${toolName} needs the driveId and itemId that search_files returned.`,
      );
    }
    const identifiers = {
      file: `${String(args.driveId)}/${String(args.itemId)}`,
    };
    if (
      toolName === "save_file_to_computer" &&
      (!connection.actorId?.trim() || !connection.saveFileToComputer)
    )
      return {
        ...refusal(
          "Saving a file requires the person's connection and an available computer.",
        ),
        identifiers,
      };
    /*
     * Escouade (#651) : la ligne de départ d'un fichier texte, vérifiée avant toute requête. Elle
     * ne choisit que l'endroit où la lecture commence DANS le fichier demandé : elle n'entre dans
     * aucune adresse, et chaque appel garde le même plafond (`readLines`).
     */
    const startLine =
      toolName === "read_file" ? startLineOf(args.startLine) : 1;
    if (startLine === null) {
      return {
        ...failure(
          `startLine must be a whole number from 1 to ${MAX_START_LINE}: the line of the text file to start reading at.`,
        ),
        identifiers,
      };
    }
    // Escouade (#658) : le départ d'un classeur, revérifié avant toute requête. La copie n'en a
    // pas : elle prend le fichier entier, comme pour `startLine`.
    const asked =
      toolName === "read_file"
        ? sheetStartArgument(args)
        : ({ ok: true, start: undefined } as const);
    if (!asked.ok) return { ...failure(asked.message), identifiers };
    // Escouade (#1547) : le caractère de départ d'un document, revérifié avant toute requête.
    const askedText =
      toolName === "read_file"
        ? textStartArgument(args)
        : ({ ok: true, start: undefined } as const);
    if (!askedText.ok) return { ...failure(askedText.message), identifiers };
    const metadata = await graph(
      connection,
      "GET",
      `/drives/${drive}/items/${item}`,
      {
        query: { $select: "id,name,file,size,webUrl" },
      },
    );
    if (!metadata.ok) return { ...failure(metadata.message), identifiers };
    const file = await json<{
      name?: string;
      webUrl?: string;
      size?: number;
      file?: { mimeType?: string };
    }>(metadata.response);
    /*
     * Le nom vient de qui a déposé le fichier, et le modèle le lit : un champ d'une ligne, par la
     * règle de `cleanText` (#111, #328) et non plus par une règle à part. Les demi-paires isolées
     * deviennent U+FFFD avant le retrait des caractères de format, qui ne peut donc pas les recoller
     * en une étiquette (revue de la PR 286), et une fin de ligne devient une espace. Vidé par le
     * nettoyage, le fichier se nomme par son identifiant, déjà vérifié par `graphIdSegment`.
     *
     * Montré, son Markdown est échappé (#346) : `inline` dans une phrase, `atLineStart` quand il
     * ouvre la ligne, où `# …` ou `1. …` feraient un bloc. Le nom nettoyé, lui, sert aux tests
     * (`.pdf`).
     */
    const name = cleanField(file?.name) || String(args.itemId);
    const inline = markdownText(name);
    const atLineStart = markdownLine(name);
    if (!file?.file) {
      if (toolName === "save_file_to_computer")
        return { ...refusal("This item is not a file."), identifiers };
      return {
        ...refusal(
          `${atLineStart} is a folder or not a file, so it has no text to read.`,
        ),
        identifiers,
      };
    }
    if (
      toolName === "save_file_to_computer" &&
      typeof file.size === "number" &&
      file.size > MAX_COMPUTER_FILE_BYTES
    )
      return {
        ...refusal("This file exceeds the computer's file size limit."),
        identifiers,
      };
    const pdf = looksLikePdf(file.file.mimeType, name);
    /*
     * Escouade (#571) : un document Word ou OpenDocument se lit comme une pièce jointe, par le même
     * lecteur isolé (`documents/office-result.ts`), APRÈS le téléchargement, qui garde toutes ses
     * portes. L'ancien format binaire (`.doc`, `.xls`) est refusé avant, en le disant.
     */
    const office = !pdf && claimsToBeOffice(file.file.mimeType, name);
    // Escouade (#654) : un `.csv` ou un `.txt` typé classeur Excel ancien se lit comme un texte.
    // Un classeur binaire renommé est refusé à la lecture (`readLines`).
    const textUnderExcelType = textFileUnderExcelType(file.file.mimeType, name);
    // Un PDF ou un document se lit depuis son début : un départ ailleurs est refusé, pas ignoré.
    if ((pdf || office) && startLine > 1) {
      return {
        ...refusal(
          `${atLineStart} is not a text file, so startLine does not apply: it is read from its start. Call read_file without startLine.`,
        ),
        identifiers,
      };
    }
    // Escouade (#658) : un départ de classeur sur un fichier qui ne se dit pas classeur (texte, PDF,
    // document Word ou OpenDocument) est refusé avant le téléchargement, comme `startLine` ailleurs.
    if (
      asked.start !== undefined &&
      !(office && claimsToBeSpreadsheet(file.file.mimeType, name))
    )
      return { ...sheetStartRefusal(inline), identifiers };
    // Escouade (#1547) : de même, un caractère de départ sur un fichier qui ne se dit pas document ni
    // présentation. Escouade (#1746) : ni PDF (un texte, un classeur).
    if (
      askedText.start !== undefined &&
      !pdf &&
      !(office && claimsToBeOfficeText(file.file.mimeType, name))
    )
      return { ...textOrPdfStartRefusal(inline), identifiers };
    if (
      toolName === "read_file" &&
      !pdf &&
      !office &&
      !textUnderExcelType &&
      claimsToBeLegacyOffice(file.file.mimeType, name)
    ) {
      return { ...refusal(officeFileRefusal("legacy", inline)), identifiers };
    }
    // Escouade (#1761) : un SRT typé `application/x-subrip` se lit comme un texte, comme dans
    // Fichiers depuis #1748. Son contenu décide ensuite (plus bas, `NOT_IN_TEXT`).
    const srt = mediaTypeOf(file.file.mimeType ?? "") === SRT_MIME;
    if (
      toolName === "read_file" &&
      !pdf &&
      !office &&
      !textUnderExcelType &&
      !srt &&
      !isTextual(file.file.mimeType)
    ) {
      // Entre `<…>` : l'interface ne fait pas de lien d'une adresse nue (#367, point 1).
      const link = markdownAutolink(file.webUrl);
      // Le type, que Graph déduit du nom donné par qui a déposé le fichier : écrit comme le nom.
      const type = markdownText(cleanField(file.file.mimeType)) || "binary";
      return {
        ...refusal(
          `${atLineStart} is a ${type} file, which this connector cannot read as text.${link ? ` Its link: ${link}` : ""}`,
        ),
        identifiers,
      };
    }
    // Sans personne, aucun PDF : voir `pdfReader`. Refusé avant tout téléchargement.
    if (pdf && !pdfReader(connection)) {
      return {
        ...refusal(
          `${productName()} n'a pas lu « ${inline} » : la lecture d'un PDF se fait pour une personne, et cet appel n'en nomme aucune.`,
        ),
        identifiers,
      };
    }
    if (office && !pdfReader(connection)) {
      return { ...refusal(officeWithoutReader(inline)), identifiers };
    }
    if (
      office &&
      typeof file.size === "number" &&
      file.size > MAX_OFFICE_BYTES
    ) {
      return {
        ...refusal(officeFileRefusal("too-large", inline)),
        identifiers,
      };
    }
    // Trop gros d'après Graph : refusé avant tout téléchargement.
    if (pdf && typeof file.size === "number" && file.size > MAX_PDF_BYTES) {
      return { ...refusal(pdfFileRefusal("too-large", inline)), identifiers };
    }

    const content = await graph(
      connection,
      "GET",
      `/drives/${drive}/items/${item}/content`,
    );
    if (!content.ok) return { ...failure(content.message), identifiers };
    let response = content.response;
    if (response.status >= 300 && response.status < 400) {
      /*
       * Graph renvoie vers une adresse de téléchargement pré-signée (SharePoint). Suivie ici, SANS
       * le jeton : elle n'en a pas besoin, et il ne doit aller nulle part ailleurs que chez Graph.
       * Et seulement chez SharePoint (`downloadHostAllowed`).
       */
      const location = response.headers.get("location");
      if (!location || !URL.canParse(location, connection.url)) {
        return {
          ...failure(
            "Microsoft 365 gave no address to download this file from.",
          ),
          identifiers,
        };
      }
      const target = new URL(location, connection.url);
      // En https, ou dans le protocole de Graph lui-même (le faux Graph des tests parle http).
      if (
        target.protocol !== "https:" &&
        target.protocol !== new URL(connection.url).protocol
      ) {
        return {
          ...failure(
            "Microsoft 365 gave a download address that is not https.",
          ),
          identifiers,
        };
      }
      if (!downloadHostAllowed(target, connection.url)) {
        return {
          ...failure(
            "Microsoft 365 gave a download address outside SharePoint, so the file was not downloaded.",
          ),
          identifiers,
        };
      }
      try {
        response = await fetch(target, {
          redirect: "manual",
          // Escouade (#379) : le téléchargement s'arrête avec le tour, comme les lectures à Graph.
          signal: delaiOuArret(REQUEST_TIMEOUT_MS, connection.signal),
        });
      } catch (error) {
        // Escouade (#381, point 7, revue de la PR 403) : le message du runtime, sur une ligne,
        // borné, échappé, sans adresse (`reseauDit`). L'adresse pré-signée porte son `tempauth`.
        return {
          ...failure(`The file could not be downloaded${reseauDit(error)}`),
          identifiers,
        };
      }
      if (!response.ok) {
        // #1726 : un 429 de SharePoint dit aussi combien attendre.
        const attente =
          response.status === 429
            ? ` ${attendreAvantDeReessayer(response)}`
            : "";
        return {
          ...failure(
            `The file could not be downloaded (${response.status}).${attente}`,
          ),
          identifiers,
        };
      }
    }
    if (toolName === "save_file_to_computer")
      return {
        ...(await saveDownloadedFile(connection, name, response)),
        identifiers,
      };
    if (pdf) {
      return {
        ...(await pdfResult(
          name,
          response,
          pdfReader(connection),
          askedText.start,
        )),
        identifiers,
      };
    }
    if (office) {
      return {
        ...(await officeToolResult({
          response,
          head: atLineStart,
          name: inline,
          reader: pdfReader(connection) ?? "",
          source: "Microsoft 365",
          start: asked.start,
          startCharacter: askedText.start,
          claimsSpreadsheet: claimsToBeSpreadsheet(file.file.mimeType, name),
        })),
        identifiers,
      };
    }
    /*
     * Le texte du fichier, nettoyé comme celui d'un PDF (`extractPdfText` le fait pour un PDF).
     *
     * Escouade (#379) : un téléchargement qui s'arrête en route (l'arrêt du tour, le délai, la
     * connexion perdue) est un constat, avec le fichier demandé pour le registre, comme pour un PDF
     * (`pdfResult`) et comme dans Fichiers. Il levait l'erreur brute du runtime, sans identifiant.
     */
    let lu: TextLines;
    try {
      /*
       * Escouade (#651) : des lignes entières, depuis `startLine`, tant qu'elles tiennent avec le
       * nom dans un résultat (`MAX_RESULT_CHARS`). `cleanText` ne fait que raccourcir le texte et
       * garde ses fins de ligne : le plafond et les numéros de ligne tiennent après lui.
       */
      lu = await readLines(response, {
        startLine,
        maxCharacters: MAX_RESULT_CHARS - atLineStart.length - 2,
      });
    } catch {
      return {
        ...refusal(
          `${productName()} n'a pas lu « ${inline} » : son téléchargement depuis Microsoft 365 n'a pas abouti.`,
        ),
        identifiers,
      };
    }
    if (lu.kind === "beyond") {
      return {
        ...refusal(
          `${atLineStart} has ${lu.lines} lines, so there is nothing to read from line ${startLine}.`,
        ),
        identifiers,
      };
    }
    // Escouade (#654) : un `.xls`, même nommé `.csv`, n'est pas lu comme un texte. Escouade (#1582) :
    // un document chiffré ainsi renommé est dit protégé par un mot de passe (`reason`).
    if (lu.kind === "legacy-office")
      return { ...refusal(officeFileRefusal(lu.reason, inline)), identifiers };
    /*
     * Escouade (#1761) : un fichier typé `application/x-subrip` n'est lu que s'il est du texte. Un
     * binaire renommé `.srt` porte des caractères de contrôle, qu'un SRT n'a jamais : il est refusé
     * comme avant, au lieu d'être lu en charabia (`NOT_IN_TEXT`, sur le texte avant `cleanText`,
     * la règle de #1748).
     */
    if (srt && NOT_IN_TEXT.test(lu.text)) {
      const link = markdownAutolink(file.webUrl);
      return {
        ...refusal(
          `${atLineStart} is a ${markdownText(cleanField(file.file.mimeType))} file, which this connector cannot read as text.${link ? ` Its link: ${link}` : ""}`,
        ),
        identifiers,
      };
    }
    const shown = `${atLineStart}\n\n${cleanText(lu.text)}`;
    /*
     * L'appel qui lit la suite, avec les identifiants que `graphIdSegment` a déjà vérifiés : rien
     * d'autre que des lettres, des chiffres et `!_=-`.
     */
    const coupe = textLinesNote(
      lu,
      (next) =>
        `read_file with ${JSON.stringify({ driveId: args.driveId, itemId: args.itemId, startLine: next })}`,
    );
    // Escouade (#1761) : un SRT ou un WebVTT dit que ses repères sont des temps écoulés, comme la
    // même transcription jointe (#1737) ou lue dans Fichiers (#1748).
    const reperes = noteDesReperesLus(
      file.file.mimeType ?? "",
      name,
      cleanText(lu.text),
    );
    const note = [coupe, reperes].filter(Boolean).join("\n");
    // Lu en entier depuis la première ligne : le résultat d'avant #651, sans note.
    if (note === "") return { ...asResult(shown), identifiers };
    return {
      text: shown,
      isError: false,
      truncated: lu.more,
      note,
      identifiers,
    };
  }

  return failure(
    `${toolName} is not a tool this connector implements. The stored tool list is out of date; refresh it on the ${appsPage()} page.`,
  );
}
