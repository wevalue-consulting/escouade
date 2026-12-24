// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#571) : lire le texte d'un document Word (`.docx`) ou OpenDocument (`.odt`), dans le
 * conteneur, sans rien envoyer nulle part ; et, par la même porte, un classeur (`.xlsx`, `.ods`) ou
 * une présentation (`.pptx`, `.odp`, #1407).
 *
 * `extractOfficeText` est la seule porte, comme `extractPdfText` pour le PDF : la pièce jointe d'une
 * conversation (`channels/attachments.ts`, `channels/attachment-parts.ts`), `read_file` de
 * Microsoft 365, la lecture d'un fichier de Fichiers (La Suite) et celle de Google Drive y passent
 * toutes, ces trois derniers par `office-result.ts`. Elle reçoit des octets, elle rend du Markdown
 * ou une raison de refus. Rien ici ne dépend d'une conversation ni d'une base.
 *
 * BIBLIOTHÈQUES : une seule ajoutée au serveur, htmlparser2 10.1.0 (MIT), déjà dans son arbre par
 * `mailparser` ; la décompression est celle de zlib, livrée avec Bun. Le choix et ses raisons :
 * en-têtes de `office-xml.ts` (l'analyseur XML) et de `zip-archive.ts` (l'archive). Ce qui est lu
 * et ce qui ne l'est jamais : en-tête de `office-markdown.ts`.
 *
 * L'ENVELOPPE EST CELLE DU PDF (`pdf-text.ts`), et ses raisons aussi. L'analyse tourne dans un
 * processus enfant (`office-text-child.ts`), isolé par le noyau sous Linux (#609, voir son en-tête et
 * `kernel-sandbox.ts`). Il est :
 *  - lancé sans les variables d'environnement du serveur (sa seule variable : `DO_NOT_TRACK=1`),
 *    sans `.env`, sans installation automatique de Bun (`--no-install`), sans shell : la commande
 *    est une liste d'arguments, le document passe par l'entrée standard ;
 *  - tué au bout de `timeoutMs`, et si sa mémoire résidente dépasse `maxMemoryBytes` (relevée par
 *    le parent toutes les 50 ms, comme pour le PDF) ;
 *  - borné dans ce qu'il décompresse : `maxEntries` entrées d'archive, `maxEntryBytes` par entrée,
 *    `maxTotalBytes` en tout, tenus par zlib lui-même (`zip-archive.ts`). Une bombe ZIP est refusée
 *    à la borne, sans attendre le délai ni la mémoire ;
 *  - dont la sortie est bornée, et dont le résultat est revérifié ici (forme, longueur, format) ;
 *  - à raison de `maxConcurrent` à la fois, `maxWaiting` en file, et une seule place par voie
 *    (`maxPerReader`, `maxWaitingInLanes`), comme le PDF.
 *
 * SA PROPRE FILE, PAS CELLE DU PDF. Les deux lecteurs ont chacun deux places : au pire, quatre
 * enfants tournent ensemble, deux PDF et deux documents, soit 2 Go de mémoire résidente au plus.
 * Partager la file demanderait de réécrire celle du PDF, que ses bancs de mutants tiennent ligne à
 * ligne ; c'est noté dans `docs/guide/rssi.md` comme une suite possible.
 *
 * LE TEXTE EST UNE DONNÉE NON FIABLE. Il est nettoyé ici par `cleanText`, la règle de tout ce que
 * le modèle lit (caractères de contrôle, de format, invisibles), puis chaque appelant le remet au
 * modèle dans l'enveloppe des contenus non fiables (`markUntrusted`), comme le texte d'un PDF ; la
 * note de coupe vient après l'enveloppe, puisqu'elle vient de nous.
 */

import { dirname, join } from "node:path";
import {
  ACCEPTED_OFFICE_MIME,
  DOCX_MIME,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_EXTRACTED_CHARACTERS,
  MAX_OFFICE_BYTES,
  mediaTypeOf,
  ODP_MIME,
  ODS_MIME,
  ODT_MIME,
  PPTX_MIME,
  XLSX_MIME,
} from "@openbot/shared/attachments";
import {
  type PersonError,
  type PersonMessageCode,
  personError,
  personMessageText,
} from "@openbot/shared/person-messages";
import { productName } from "@openbot/shared/product-name";
import PQueue from "p-queue";
import { compoundFileRefusal } from "./fichier-composite";
import { cleanText, logUnconfinedReader, residentBytes } from "./pdf-text";
import {
  checkedRestriction,
  restrictionNote,
  type WordEditRestriction,
} from "./restriction-modification";
import { hasCompoundFileSignature, hasZipSignature } from "./zip-archive";

export type OfficeFormat = "docx" | "odt" | "xlsx" | "ods" | "pptx" | "odp";

/** Le type MIME rangé pour chaque format, celui que la lecture a trouvé dans l'archive. */
export const OFFICE_FORMAT_MIME: Readonly<Record<OfficeFormat, string>> = {
  docx: DOCX_MIME,
  odt: ODT_MIME,
  xlsx: XLSX_MIME,
  ods: ODS_MIME,
  pptx: PPTX_MIME,
  odp: ODP_MIME,
};

/** Comment le format se dit, au modèle comme à la personne. */
export const OFFICE_FORMAT_LABEL: Readonly<Record<OfficeFormat, string>> = {
  docx: "document Word",
  odt: "document OpenDocument",
  xlsx: "classeur Excel",
  ods: "classeur OpenDocument",
  pptx: "présentation PowerPoint",
  odp: "présentation OpenDocument",
};

/**
 * Escouade (#1407) : le nom du format est féminin (« une présentation »), pour accorder les phrases
 * qui le reprennent (« jointe », « elle »).
 */
export const OFFICE_FORMAT_FEMININE: Readonly<Record<OfficeFormat, boolean>> = {
  docx: false,
  odt: false,
  xlsx: false,
  ods: false,
  pptx: true,
  odp: true,
};

/** Un classeur, dont les valeurs sont rendues avec leur feuille et leur cellule. */
export function isSpreadsheet(format: OfficeFormat): boolean {
  return format === "xlsx" || format === "ods";
}

/** Escouade (#1407) : une présentation, lue diapositive par diapositive. */
export function isPresentation(format: OfficeFormat): boolean {
  return format === "pptx" || format === "odp";
}

/** Où la lecture d'un classeur s'est arrêtée : la feuille (rang sur le nombre) et la cellule. */
export type OfficeSheetStop = { index: number; count: number; cell: string };

/**
 * Escouade (#658) : où commencer la lecture d'un classeur, pour en lire la suite. La feuille par son
 * rang parmi les feuilles de valeurs (celui des titres « Feuille 2 sur 3 » et de la note de coupe),
 * jamais par son nom, que le fichier choisit ; la cellule par sa référence (`C340`).
 */
export type SheetStartRequest = { index: number; cell: string };

/** Feuilles d'un classeur au plus, pour un rang comme pour un compte venus de l'enfant. */
const MAX_SHEETS = 100_000;

/** Une référence de cellule : ses lettres de colonne et son numéro de ligne, ou null. */
function cellParts(cell: string): { letters: string; row: number } | null {
  const found = cell.match(/^([A-Z]{1,3})([1-9][0-9]{0,6})$/);
  if (!found) return null;
  const letters = found[1] ?? "";
  const row = Number(found[2]);
  let column = 0;
  for (const letter of letters)
    column = column * 26 + letter.charCodeAt(0) - 64;
  // XFD1048576 : la dernière cellule d'une feuille, dans Excel comme dans LibreOffice.
  if (column > 16_384 || row > 1_048_576) return null;
  return { letters, row };
}

/**
 * Le départ d'une lecture, revérifié : un rang entier de 1 à 100 000 et une référence de cellule
 * dans les bornes d'une feuille, rien d'autre. Null sinon. La note de coupe le répète hors de
 * l'enveloppe des contenus non fiables.
 */
export function sheetStart(
  index: unknown,
  cell: unknown,
): SheetStartRequest | null {
  if (
    typeof index !== "number" ||
    !Number.isInteger(index) ||
    index < 1 ||
    index > MAX_SHEETS ||
    typeof cell !== "string" ||
    cellParts(cell) === null
  )
    return null;
  return { index, cell };
}

/** Les limites de lecture d'un document, écrites une fois. */
export type OfficeReaderLimits = {
  /** Taille du fichier. La même que celle d'un PDF joint. */
  maxBytes: number;
  /** Caractères rendus au plus, commentaires, modifications et notes compris. */
  maxCharacters: number;
  /** Entrées de l'archive au plus. */
  maxEntries: number;
  /** Octets décompressés d'une entrée au plus. */
  maxEntryBytes: number;
  /** Octets décompressés au plus, toutes entrées lues confondues. */
  maxTotalBytes: number;
  /** Délai de la lecture complète, démarrage du processus compris. */
  timeoutMs: number;
  /** Mémoire résidente de l'enfant au-delà de laquelle il est tué. */
  maxMemoryBytes: number;
  maxConcurrent: number;
  maxWaiting: number;
  maxPerReader: number;
  maxWaitingInLanes: number;
};

/**
 * LES LIMITES CHOISIES.
 *
 * - 8 Mo : celle d'un PDF et d'une image (`MAX_OFFICE_BYTES`).
 * - 120 000 caractères : la même que pour un fichier texte ou un PDF, environ 30 000 jetons.
 * - 10 000 entrées : un document Word en compte quelques dizaines, une centaine avec beaucoup
 *   d'images ; au-delà, l'archive est faite pour occuper la lecture de son répertoire.
 * - 64 Mo décompressés, par entrée comme en tout : le XML d'un document de 300 pages pèse 5 à 10 Mo.
 *   Une archive de 8 Mo qui en annonce plus est une bombe, refusée à la borne par zlib.
 * - 20 s, 512 Mo : celles du PDF. 64 Mo de XML se lisent en une à deux secondes et en moins de
 *   300 Mo ; au-delà, c'est un document fait pour occuper la machine.
 * - 2 lectures à la fois, 16 en attente, une place par voie, 8 lectures par voie, 32 derrière les
 *   têtes de voie : celles du PDF, pour les mêmes raisons (`PDF_LIMITS`).
 */
export const OFFICE_LIMITS: Readonly<OfficeReaderLimits> = Object.freeze({
  maxBytes: MAX_OFFICE_BYTES,
  maxCharacters: MAX_EXTRACTED_CHARACTERS,
  maxEntries: 10_000,
  maxEntryBytes: 64 * 1024 * 1024,
  maxTotalBytes: 64 * 1024 * 1024,
  timeoutMs: 20_000,
  maxMemoryBytes: 512 * 1024 * 1024,
  maxConcurrent: 2,
  maxWaiting: 16,
  maxPerReader: MAX_ATTACHMENTS_PER_MESSAGE,
  maxWaitingInLanes: 32,
});

/** Le texte lu, avec ce qu'il faut pour dire au modèle ce qui manque. */
export type OfficeText = {
  /** Le document en Markdown, puis ses commentaires, modifications suivies et notes. */
  text: string;
  format: OfficeFormat;
  /**
   * `false` si tout a été lu ; sinon la part du corps lue, en pour cent (100 : les annexes
   * manquent), et, pour un classeur, la feuille et la cellule où la lecture s'est arrêtée. Quand la
   * place a manqué hors d'une cellule (entre deux feuilles, dans les fusions), `next` dit à la place
   * la feuille où reprendre, et sa première cellule à lire (#658).
   */
  truncated:
    | false
    | { readPercent: number; sheet?: OfficeSheetStop; next?: OfficeSheetStop };
  /**
   * Escouade (#658) : le départ demandé pour un classeur, avec le nombre de ses feuilles de valeurs.
   * Absent si la lecture part du début, ou si le fichier est un document.
   */
  start?: SheetStartRequest & { count: number };
  /**
   * Escouade (#1030) : le nombre de feuilles dont la lecture des valeurs s'est arrêtée à une cellule
   * en double ou hors d'ordre. Absent s'il n'y en a pas.
   */
  disordered?: number;
  /**
   * Escouade (#1077) : la restriction de modification d'un document Word, revérifiée
   * (`checkedRestriction`). Toujours présente pour un `.docx`, absente pour les autres formats, dont
   * la restriction n'est pas vérifiée.
   */
  restriction?: WordEditRestriction;
  /**
   * Escouade (#1434) : le texte de recherche d'un document Word, seulement quand l'appel le demande
   * (`searchText: true`) : partie par partie, le corps, tous les en-têtes et pieds de page, les
   * commentaires et les notes, texte masqué compris, sans marque, en deux vues (modifications
   * suivies acceptées, ou refusées). `complete` est faux si une vue a dépassé la limite de
   * caractères, ou si une partie manque ou ne se lit pas. `images` dit, partie par partie, si elle
   * porte une image ou un objet dont le texte ne se lit pas (#1444). Il ne sert qu'à chercher une
   * mention (`inventaire-lot.ts`) : il ne va jamais au modèle.
   */
  searchText?: OfficeSearchText;
};

/** Escouade (#1434) : les parties du texte de recherche, dans l'ordre où la mention y est cherchée. */
export const OFFICE_SEARCH_PARTS = [
  "body",
  "header",
  "footer",
  "comments",
  "notes",
] as const;
export type OfficeSearchPart = (typeof OFFICE_SEARCH_PARTS)[number];

/** Escouade (#1434) : le texte de recherche d'un document Word (voir `OfficeText`). */
export type OfficeSearchText = {
  complete: boolean;
  parts: Record<OfficeSearchPart, { accepted: string; original: string }>;
  /** Escouade (#1444) : les parties qui portent une image ou un objet dont le texte ne se lit pas. */
  images: Record<OfficeSearchPart, boolean>;
};

export type OfficeRefusal =
  | "too-large"
  | "not-office"
  | "legacy"
  | "encrypted"
  | "unzipped-too-large"
  | "malformed"
  | "timeout"
  | "memory"
  | "busy"
  | "failed"
  /** Escouade (#609) : l'enfant n'a pas pu s'isoler, il n'a rien lu (voir `PdfRefusal`). */
  | "unconfined";

export type OfficeExtraction =
  | { ok: true; value: OfficeText }
  | { ok: false; reason: OfficeRefusal };

const CHILD_SCRIPT = join(import.meta.dir, "office-text-child.ts");

const CHILD_REFUSALS: ReadonlySet<string> = new Set([
  "not-office",
  "legacy",
  "encrypted",
  "unzipped-too-large",
  "malformed",
  "unconfined",
]);

const FORMATS: ReadonlySet<string> = new Set(Object.keys(OFFICE_FORMAT_MIME));

/**
 * La sortie de l'enfant au plus : 6 octets par caractère échappé en JSON, plus l'enveloppe. Avec le
 * texte de recherche (#1434), ses deux vues s'ajoutent au texte, chacune sous la même limite.
 */
function outputCeiling(limits: OfficeReaderLimits, search: boolean): number {
  return limits.maxCharacters * 6 * (search ? 3 : 1) + 4096;
}

/**
 * Escouade (#1434) : le texte de recherche revérifié, ou `null` s'il ne tient pas : chaque partie
 * attendue, deux chaînes, et chaque vue, toutes parties confondues, sous la limite de caractères ;
 * pour chaque partie aussi, un booléen qui dit si elle porte une image (#1444).
 */
function searchTextOf(
  value: unknown,
  limits: OfficeReaderLimits,
): OfficeSearchText | null {
  if (typeof value !== "object" || value === null) return null;
  const { complete, parts, images } = value as Record<string, unknown>;
  if (typeof complete !== "boolean") return null;
  if (typeof parts !== "object" || parts === null) return null;
  if (typeof images !== "object" || images === null) return null;
  const checked = {} as OfficeSearchText["parts"];
  const withImages = {} as OfficeSearchText["images"];
  let accepted = 0;
  let original = 0;
  for (const part of OFFICE_SEARCH_PARTS) {
    const views = (parts as Record<string, unknown>)[part];
    if (typeof views !== "object" || views === null) return null;
    const { accepted: kept, original: before } = views as Record<
      string,
      unknown
    >;
    if (typeof kept !== "string" || typeof before !== "string") return null;
    accepted += kept.length;
    original += before.length;
    checked[part] = { accepted: kept, original: before };
    const image = (images as Record<string, unknown>)[part];
    if (typeof image !== "boolean") return null;
    withImages[part] = image;
  }
  if (accepted > limits.maxCharacters || original > limits.maxCharacters)
    return null;
  return { complete, parts: checked, images: withImages };
}

const MEMORY_POLL_MS = 50;

/**
 * Où l'enfant dit s'être arrêté dans un classeur, revérifié : des rangs entiers et une référence de
 * cellule, rien d'autre. La note de coupe les écrit hors de l'enveloppe des contenus non fiables :
 * jamais un nom de feuille, que le fichier choisit.
 */
function sheetStop(value: unknown): OfficeSheetStop | null {
  if (typeof value !== "object" || value === null) return null;
  const { index, count, cell } = value as Record<string, unknown>;
  if (
    typeof index !== "number" ||
    typeof count !== "number" ||
    !Number.isInteger(index) ||
    !Number.isInteger(count) ||
    index < 1 ||
    index > count ||
    count > 100_000 ||
    typeof cell !== "string" ||
    !/^[A-Z]{1,3}[1-9][0-9]{0,6}$/.test(cell)
  )
    return null;
  return { index, count, cell };
}

/** La réponse de l'enfant, revérifiée : rien n'en est cru sans être relu. */
function childAnswer(
  answer: unknown,
  limits: OfficeReaderLimits,
  start: SheetStartRequest | null,
  search: boolean,
): OfficeExtraction {
  if (typeof answer !== "object" || answer === null)
    return { ok: false, reason: "failed" };
  const reply = answer as Record<string, unknown>;
  if (reply.ok === false) {
    if (reply.reason === "unconfined") logUnconfinedReader("office");
    return typeof reply.reason === "string" && CHILD_REFUSALS.has(reply.reason)
      ? { ok: false, reason: reply.reason as OfficeRefusal }
      : { ok: false, reason: "failed" };
  }
  if (reply.ok !== true) return { ok: false, reason: "failed" };
  const { text, format, truncated } = reply;
  if (typeof text !== "string" || text.length > limits.maxCharacters)
    return { ok: false, reason: "failed" };
  if (typeof format !== "string" || !FORMATS.has(format))
    return { ok: false, reason: "failed" };
  let cut: OfficeText["truncated"];
  if (truncated === false) {
    cut = false;
  } else {
    const percent =
      typeof truncated === "object" && truncated !== null
        ? (truncated as Record<string, unknown>).readPercent
        : undefined;
    if (
      typeof percent !== "number" ||
      !Number.isInteger(percent) ||
      percent < 0 ||
      percent > 100
    )
      return { ok: false, reason: "failed" };
    cut = { readPercent: percent };
    const { sheet, next } = truncated as Record<string, unknown>;
    // Une coupe dans une cellule, ou une reprise hors d'une cellule : jamais les deux (#658).
    if (sheet !== undefined && next !== undefined)
      return { ok: false, reason: "failed" };
    if (sheet !== undefined) {
      const stop = sheetStop(sheet);
      if (stop === null) return { ok: false, reason: "failed" };
      cut.sheet = stop;
    }
    if (next !== undefined) {
      const resume = sheetStop(next);
      if (resume === null) return { ok: false, reason: "failed" };
      cut.next = resume;
    }
  }
  const value: OfficeText = {
    text: cleanText(text),
    format: format as OfficeFormat,
    truncated: cut,
  };
  // Escouade (#1077) : la restriction d'un document Word, revérifiée. Absente ou douteuse, elle
  // devient un doute, jamais « aucune » ; le texte, lui, reste lu.
  if (value.format === "docx")
    value.restriction = checkedRestriction(reply.restriction);
  // Escouade (#1434) : le texte de recherche n'est repris que s'il a été demandé, et seulement
  // d'un document Word. Demandé et absent, ou mal formé, la lecture échoue : rien n'en tient lieu.
  if (search && value.format === "docx") {
    const searchText = searchTextOf(reply.searchText, limits);
    if (searchText === null) return { ok: false, reason: "failed" };
    value.searchText = searchText;
  }
  // Le départ d'un classeur : le compte de ses feuilles, que la note répète, est un entier borné.
  if (start !== null && isSpreadsheet(value.format)) {
    const { sheets } = reply;
    if (
      typeof sheets !== "number" ||
      !Number.isInteger(sheets) ||
      sheets < 0 ||
      sheets > MAX_SHEETS
    )
      return { ok: false, reason: "failed" };
    value.start = { ...start, count: sheets };
  }
  // Escouade (#1030) : la note le répète hors de l'enveloppe, donc un entier borné et rien d'autre.
  if (reply.disordered !== undefined) {
    const { disordered } = reply;
    if (
      !isSpreadsheet(value.format) ||
      typeof disordered !== "number" ||
      !Number.isInteger(disordered) ||
      disordered < 1 ||
      disordered > MAX_SHEETS
    )
      return { ok: false, reason: "failed" };
    value.disordered = disordered;
  }
  return { ok: true, value };
}

/**
 * Lance un enfant sur un document et attend sa réponse, sous délai, plafond de mémoire et plafond
 * de sortie. `childScript` n'est un paramètre que pour les tests (un enfant qui ne répond pas, qui
 * gonfle, qui inonde sa sortie) : rien en production ne peut le changer.
 */
async function runChild(
  bytes: Uint8Array,
  limits: OfficeReaderLimits,
  childScript: string,
  start: SheetStartRequest | null,
  search: boolean,
): Promise<OfficeExtraction> {
  const child = Bun.spawn(
    [
      process.execPath,
      "--smol",
      "--no-env-file",
      "--no-install",
      childScript,
      JSON.stringify({
        maxCharacters: limits.maxCharacters,
        maxEntries: limits.maxEntries,
        maxEntryBytes: limits.maxEntryBytes,
        maxTotalBytes: limits.maxTotalBytes,
        ...(start === null ? {} : { start }),
        ...(search ? { search: true } : {}),
      }),
    ],
    {
      cwd: dirname(childScript),
      // Une seule variable, et aucune du serveur : voir `runChild` dans `pdf-text.ts`.
      env: { DO_NOT_TRACK: "1" },
      stdin: bytes,
      stdout: "pipe",
      stderr: "ignore",
    },
  );

  let killedFor: "timeout" | "memory" | "failed" | null = null;
  const kill = (reason: "timeout" | "memory" | "failed") => {
    if (killedFor === null) killedFor = reason;
    child.kill("SIGKILL");
  };

  const timer = setTimeout(() => kill("timeout"), limits.timeoutMs);
  let polling = false;
  const watchdog = setInterval(async () => {
    if (polling || killedFor !== null) return;
    polling = true;
    try {
      const resident = await residentBytes(child.pid);
      if (resident !== null && resident > limits.maxMemoryBytes) kill("memory");
    } finally {
      polling = false;
    }
  }, MEMORY_POLL_MS);

  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    const reader = child.stdout.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > outputCeiling(limits, search)) {
        kill("failed");
        break;
      }
      chunks.push(value);
    }
    await child.exited;
  } finally {
    clearTimeout(timer);
    clearInterval(watchdog);
    if (child.exitCode === null) child.kill("SIGKILL");
  }

  if (killedFor !== null) return { ok: false, reason: killedFor };
  if (child.exitCode !== 0) return { ok: false, reason: "failed" };
  try {
    return childAnswer(
      JSON.parse(Buffer.concat(chunks).toString("utf8")),
      limits,
      start,
      search,
    );
  } catch {
    return { ok: false, reason: "failed" };
  }
}

/**
 * Ce qu'un appelant peut resserrer pour un seul appel, jamais élargir : moins de caractères, pour
 * qu'un connecteur tienne dans un résultat d'outil. `reader` nomme la voie de la personne pour qui
 * on lit (son identifiant), comme pour le PDF. `start` (#658) fait lire un classeur à partir d'une
 * feuille et d'une cellule, avec le même plafond : il ne change que l'endroit où la lecture commence.
 */
export type OfficeReadOptions = {
  maxCharacters?: number;
  reader?: string;
  start?: SheetStartRequest;
  /**
   * Escouade (#1434) : rendre aussi le texte de recherche d'un document Word (`OfficeText`). Sans
   * effet sur le texte rendu, ni sur les autres formats.
   */
  searchText?: boolean;
};

export type OfficeExtractor = (
  bytes: Uint8Array,
  options?: OfficeReadOptions,
) => Promise<OfficeExtraction>;

/**
 * Un lecteur de documents avec sa propre file d'attente. La production n'en a qu'un,
 * `extractOfficeText` ; les tests en créent avec des limites resserrées. La file et les voies sont
 * celles de `createPdfExtractor`, lues de la même façon.
 */
export function createOfficeExtractor(
  overrides: Partial<OfficeReaderLimits> = {},
  childScript: string = CHILD_SCRIPT,
): OfficeExtractor {
  const limits: OfficeReaderLimits = { ...OFFICE_LIMITS, ...overrides };
  const queue = new PQueue({ concurrency: limits.maxConcurrent });
  const lanes = new Map<string, { pending: number; tail: Promise<unknown> }>();
  let waitingInLanes = 0;

  const enqueue = async (
    bytes: Uint8Array,
    call: OfficeReaderLimits,
    start: SheetStartRequest | null,
    search: boolean,
  ): Promise<OfficeExtraction> => {
    if (queue.size >= limits.maxWaiting) return { ok: false, reason: "busy" };
    // Toute erreur devient « failed » : un enfant qui ne se lance pas ne fait ni échouer le tour
    // qui relit un document de l'historique, ni répondre 500 à l'envoi.
    const outcome = await queue.add(async (): Promise<OfficeExtraction> => {
      try {
        return await runChild(bytes, call, childScript, start, search);
      } catch {
        return { ok: false, reason: "failed" };
      }
    });
    return outcome ?? { ok: false, reason: "failed" };
  };

  return async (bytes, options = {}) => {
    const asked = options.maxCharacters;
    const call: OfficeReaderLimits = {
      ...limits,
      maxCharacters:
        typeof asked === "number" && Number.isInteger(asked) && asked > 0
          ? Math.min(limits.maxCharacters, asked)
          : limits.maxCharacters,
    };
    // Le départ est revérifié ici, seule porte : l'enfant n'en reçoit jamais d'autre.
    let start: SheetStartRequest | null = null;
    if (options.start !== undefined) {
      start = sheetStart(options.start.index, options.start.cell);
      if (start === null) return { ok: false, reason: "failed" };
    }
    // Avant tout processus, et dans cet ordre : la taille, puis la signature. L'ancien format
    // binaire et l'enveloppe d'un document Office chiffré se reconnaissent à leurs premiers octets :
    // ils sont refusés ici, chacun avec sa raison (#1546), sans rien lancer.
    if (bytes.byteLength > limits.maxBytes)
      return { ok: false, reason: "too-large" };
    if (hasCompoundFileSignature(bytes))
      return { ok: false, reason: compoundFileRefusal(bytes) };
    if (!hasZipSignature(bytes)) return { ok: false, reason: "not-office" };

    const reader = options.reader;
    const search = options.searchText === true;
    if (reader === undefined) return enqueue(bytes, call, start, search);
    const lane = lanes.get(reader) ?? { pending: 0, tail: Promise.resolve() };
    if (lane.pending >= limits.maxPerReader)
      return { ok: false, reason: "busy" };
    const behind = lane.pending > 0;
    if (behind && waitingInLanes >= limits.maxWaitingInLanes)
      return { ok: false, reason: "busy" };
    lane.pending++;
    lanes.set(reader, lane);
    if (behind) waitingInLanes++;
    const turn = lane.tail.then(() => {
      if (behind) waitingInLanes--;
      return enqueue(bytes, call, start, search);
    });
    lane.tail = turn.catch(() => undefined);
    try {
      return await turn;
    } finally {
      lane.pending--;
      if (lane.pending === 0) lanes.delete(reader);
    }
  };
}

/** Le lecteur de documents du serveur. */
export const extractOfficeText: OfficeExtractor = createOfficeExtractor();

/**
 * Un fichier qui se dit document ou classeur, par son type annoncé ou par son nom :
 * c'est ce qui l'envoie à la lecture. La lecture décide ensuite, d'après le contenu.
 */
export function claimsToBeOffice(
  claimedType: string | undefined,
  name: string,
): boolean {
  return (
    (ACCEPTED_OFFICE_MIME as readonly string[]).includes(
      mediaTypeOf(claimedType ?? ""),
    ) || /\.(?:docx|odt|xlsx|ods|pptx|odp)$/i.test(name)
  );
}

/**
 * Escouade (#658) : un fichier qui se dit classeur Excel ou OpenDocument, par son type annoncé ou par
 * son nom. C'est ce qui admet `startSheet` et `startCell` avant le téléchargement : un texte, un PDF
 * ou un document Word ou OpenDocument est refusé avec eux, comme `startLine` hors d'un texte (#651).
 */
export function claimsToBeSpreadsheet(
  claimedType: string | undefined,
  name: string,
): boolean {
  const type = mediaTypeOf(claimedType ?? "");
  return (
    type === XLSX_MIME || type === ODS_MIME || /\.(?:xlsx|ods)$/i.test(name)
  );
}

/** Les types des anciens formats binaires, que l'on refuse en le disant. */
const LEGACY_MIME: ReadonlySet<string> = new Set([
  "application/msword",
  "application/vnd.ms-word",
  "application/vnd.ms-excel",
  "application/x-msexcel",
  // Escouade (#1407) : l'ancien PowerPoint (`.ppt`).
  "application/vnd.ms-powerpoint",
  "application/mspowerpoint",
]);

/** Un fichier qui se dit dans l'ancien format binaire de Word, d'Excel ou de PowerPoint (`.doc`, `.xls`, `.ppt`). */
export function claimsToBeLegacyOffice(
  claimedType: string | undefined,
  name: string,
): boolean {
  return (
    LEGACY_MIME.has(mediaTypeOf(claimedType ?? "")) ||
    /\.(?:doc|xls|ppt)$/i.test(name)
  );
}

/**
 * Escouade (#658) : ce qu'une lecture partie d'une feuille et d'une cellule n'a pas lu, avant son
 * départ. Null quand elle part du début (feuille 1, A1) : rien n'a été sauté.
 */
function startSentence(
  start: SheetStartRequest & { count: number },
): string | null {
  const { index, cell, count } = start;
  if (index > count) {
    const has =
      count === 0
        ? "il n'a aucune feuille de valeurs"
        : count === 1
          ? "il n'a qu'une feuille de valeurs"
          : `il n'a que ${count} feuilles de valeurs`;
    return `Classeur lu à partir de la feuille ${index}, cellule ${cell} : ${has}. Aucune valeur n'a été lue.`;
  }
  const at = cellParts(cell);
  const skipped: string[] = [];
  if (index === 2) skipped.push("la feuille 1");
  else if (index > 2) skipped.push(`les feuilles 1 à ${index - 1}`);
  if (at !== null && at.row === 2)
    skipped.push(`la ligne 1 de la feuille ${index}`);
  else if (at !== null && at.row > 2)
    skipped.push(`les lignes 1 à ${at.row - 1} de la feuille ${index}`);
  if (at !== null && at.letters !== "A")
    skipped.push(`les cellules à gauche de ${cell} sur sa ligne`);
  if (skipped.length === 0) return null;
  return `Classeur lu à partir de la feuille ${index} sur ${count}, cellule ${cell}, ligne par ligne. Ce qui précède n'a pas été lu dans cet appel : ${skipped.join(", ")}, ni leurs commentaires.`;
}

/** Escouade (#1030) : ce que dit la note quand des feuilles mal formées n'ont pas été lues jusqu'au bout. */
function disorderSentence(count: number): string {
  const sheets =
    count === 1
      ? "Une feuille mal formée n'a pas été lue"
      : `${count} feuilles mal formées n'ont pas été lues`;
  return `${sheets} jusqu'au bout : la lecture s'arrête à une cellule en double ou hors d'ordre, que le texte nomme. Aucune reprise ne lira la suite de ${count === 1 ? "cette feuille" : "ces feuilles"}.`;
}

/** Ce que dit la note d'un classeur coupé, sans ses crochets. */
function sheetCutSentence(
  truncated: Exclude<OfficeText["truncated"], false>,
  limits: OfficeCutNoteOptions,
  disordered: boolean,
): string {
  const { readPercent, sheet, next } = truncated;
  if (readPercent >= 100) {
    return `Classeur coupé : limite de ${limits.maxCharacters} caractères atteinte. ${disordered ? "Les autres valeurs" : "Toutes les valeurs"} ont été lues, mais pas tout ce qui les suit : la liste des cellules fusionnées, les commentaires ou la note sur le texte masqué peuvent manquer.`;
  }
  // La place a manqué hors d'une cellule (#658) : entre deux feuilles, ou dans les fusions de la
  // feuille d'avant. Aucune valeur n'est coupée, et la reprise est la feuille suivante.
  if (!sheet && next) {
    const at =
      next.cell === "A1"
        ? `avant la feuille ${next.index} sur ${next.count}`
        : `avant la cellule ${next.cell} de la feuille ${next.index} sur ${next.count}`;
    const unread =
      next.index < next.count
        ? `La feuille ${next.index} et les suivantes n'ont pas été lues`
        : `La feuille ${next.index} n'a pas été lue`;
    const merges =
      next.index > 1
        ? " La liste des cellules fusionnées de la feuille d'avant peut manquer."
        : "";
    const resume = limits.resumable
      ? ` Pour lire la suite : startSheet ${next.index} et startCell ${next.cell}.`
      : "";
    return `Classeur coupé : limite de ${limits.maxCharacters} caractères atteinte ${at}. ${unread}, ni les commentaires des cellules.${merges}${resume}`;
  }
  // La cellule de coupe est la dernière commencée : sa ligne finit le texte, coupée (ou réduite à
  // sa fin de ligne). Un montant coupé se lirait comme un montant entier : la note le dit (#658).
  const where = sheet
    ? `dans la feuille ${sheet.index} sur ${sheet.count}, à la cellule ${sheet.cell}. La ligne de cette cellule, en fin de texte, est coupée ou absente : sa valeur n'y est pas entière`
    : `vers ${readPercent} % du classeur`;
  const rest =
    sheet && sheet.index < sheet.count
      ? "La suite de cette feuille et les feuilles suivantes n'ont pas été lues"
      : "La suite n'a pas été lue";
  // Un outil qui sait lire la suite (#658) : la cellule de coupe est la dernière commencée, et la
  // lecture suivante la reprend depuis son début. Une valeur plus longue que la borne d'une valeur
  // y reste coupée, et le dit (`oneLineValue`) : la note ne promet donc pas une valeur entière.
  const resume =
    sheet && limits.resumable
      ? ` Pour lire la suite : startSheet ${sheet.index} et startCell ${sheet.cell}, la lecture reprend au début de cette cellule.`
      : "";
  return `Classeur coupé : limite de ${limits.maxCharacters} caractères atteinte ${where}. ${rest}, ni les commentaires des cellules.${resume}`;
}

/**
 * Les réglages de la note : le plafond de la lecture, et, pour un outil qui accepte `startSheet` et
 * `startCell` (#658), la façon d'en lire la suite. Une pièce jointe n'en a pas : sa note ne la dit pas.
 */
export type OfficeCutNoteOptions = Pick<OfficeReaderLimits, "maxCharacters"> & {
  resumable?: boolean;
};

/**
 * La note de coupe, ajoutée par l'appelant APRÈS l'enveloppe des contenus non fiables : elle vient
 * de nous, pas du document. Vide si tout a été lu depuis le début. Pour un classeur lu à partir d'une
 * feuille et d'une cellule (#658), elle dit aussi ce qui précède ce départ et n'a pas été lu. Pour un
 * document Word dont une restriction de modification est active (#1077), elle la dit, après la coupe.
 */
export function officeCutNote(
  read: OfficeText,
  limits: OfficeCutNoteOptions = OFFICE_LIMITS,
): string {
  if (isSpreadsheet(read.format)) return officeTextCutNote(read, limits);
  const rights =
    read.restriction === undefined ? "" : restrictionNote(read.restriction);
  return [officeTextCutNote(read, limits), rights]
    .filter((part) => part !== "")
    .join("\n\n");
}

/** La note de coupe seule, d'un classeur comme d'un document. Une feuille mal formée se dit (#1030). */
function officeTextCutNote(
  read: OfficeText,
  limits: OfficeCutNoteOptions,
): string {
  if (isSpreadsheet(read.format)) {
    const from = read.start ? startSentence(read.start) : null;
    // Un départ au-delà de la dernière feuille : rien n'a été lu, et c'est tout ce qu'il y a à dire.
    if (read.start && read.start.index > read.start.count) return `[${from}]`;
    const disorder = read.disordered ? disorderSentence(read.disordered) : null;
    const end =
      read.truncated !== false
        ? sheetCutSentence(read.truncated, limits, disorder !== null)
        : from !== null && disorder === null
          ? "Tout ce qui suit a été lu."
          : null;
    const said = [from, disorder, end].filter((part) => part !== null);
    return said.length === 0 ? "" : `[${said.join(" ")}]`;
  }
  if (read.truncated === false) return "";
  const { readPercent } = read.truncated;
  // Escouade (#1407) : une présentation se lit diapositive par diapositive, chacune avec ses notes et
  // ses commentaires ; la part lue se compte en diapositives.
  if (isPresentation(read.format)) {
    if (readPercent >= 100)
      return `[Présentation coupée : limite de ${limits.maxCharacters} caractères atteinte. Toutes les diapositives ont été lues, avec leurs notes et leurs commentaires ; seule la note de fin sur ce qui est masqué peut manquer.]`;
    return `[Présentation coupée : limite de ${limits.maxCharacters} caractères atteinte vers ${readPercent} % des diapositives. La suite n'a pas été lue, ni les notes de l'orateur et les commentaires des diapositives qui suivent.]`;
  }
  if (readPercent >= 100) {
    return `[Document coupé : limite de ${limits.maxCharacters} caractères atteinte. Le texte a été lu en entier, mais la fin de ses commentaires, modifications suivies ou notes manque.]`;
  }
  return `[Document coupé : limite de ${limits.maxCharacters} caractères atteinte vers ${readPercent} % du document. La suite n'a pas été lue, ni les commentaires, modifications suivies et notes qui suivent le texte.]`;
}

/**
 * Ce que le MODÈLE apprend quand un document venu d'un connecteur n'a pas été lu. Un constat, pas
 * une consigne, comme `pdfFileRefusal`. `name` est déjà nettoyé et échappé par l'appelant.
 */
export function officeFileRefusal(reason: OfficeRefusal, name: string): string {
  const unread = `${productName()} n'a pas lu « ${name} »`;
  const cause: Record<OfficeRefusal, string> = {
    "too-large": `${unread} : il dépasse la limite de ${Math.round(OFFICE_LIMITS.maxBytes / (1024 * 1024))} Mo pour un document.`,
    "not-office": `${unread} : ce n'est pas un document Word (.docx), un classeur Excel (.xlsx), une présentation PowerPoint (.pptx) ni un document, un classeur ou une présentation OpenDocument (.odt, .ods, .odp) lisible.`,
    legacy: `${unread} : il est dans un ancien format de Word ou d'Excel (.doc, .xls) ou de PowerPoint (.ppt), qui n'est pas lu, ou bien il est protégé par un mot de passe. Enregistré en .docx ou en .odt (un classeur en .xlsx ou en .ods, une présentation en .pptx ou en .odp), il pourrait l'être.`,
    encrypted: `${unread} : ce document est protégé par un mot de passe.`,
    "unzipped-too-large": `${unread} : une fois décompressé, il est trop volumineux pour être lu.`,
    malformed: `${unread} : ce document est endommagé ou mal formé.`,
    timeout: `${unread} : sa lecture a pris plus de ${Math.round(OFFICE_LIMITS.timeoutMs / 1000)} secondes et a été arrêtée.`,
    memory: `${unread} : sa lecture demandait trop de mémoire et a été arrêtée.`,
    busy: `${unread} pour l'instant : trop de documents étaient en cours de lecture. Un nouvel essai dans un instant peut aboutir.`,
    failed: `${unread} : sa lecture a échoué.`,
    unconfined: `${unread} : ce déploiement ne peut lire aucun document pour l'instant, faute d'isoler la lecture. Le fichier n'y est pour rien, et un nouvel essai ne changera rien tant qu'un administrateur ne l'a pas réglé.`,
  };
  return cause[reason];
}

/** Le code du catalogue (`shared/person-messages.ts`) de chaque raison, pour la personne. */
const OFFICE_REFUSAL_CODE = {
  "too-large": "attachment.office_too_large",
  "not-office": "attachment.office_not_office",
  legacy: "attachment.office_legacy",
  encrypted: "attachment.office_encrypted",
  "unzipped-too-large": "attachment.office_unzipped_too_large",
  malformed: "attachment.office_malformed",
  timeout: "attachment.office_timeout",
  memory: "attachment.office_memory",
  busy: "attachment.office_busy",
  failed: "attachment.office_failed",
  unconfined: "attachment.reader_unconfined",
} as const satisfies Record<OfficeRefusal, PersonMessageCode>;

/** La réponse d'erreur d'un document refusé à l'envoi : son code, le nom et la limite en cause. */
export function officeRefusalError(
  reason: OfficeRefusal,
  name: string,
): PersonError {
  switch (reason) {
    case "too-large":
      return personError(OFFICE_REFUSAL_CODE[reason], {
        name,
        limitBytes: OFFICE_LIMITS.maxBytes,
      });
    case "timeout":
      return personError(OFFICE_REFUSAL_CODE[reason], {
        name,
        limitSeconds: Math.round(OFFICE_LIMITS.timeoutMs / 1000),
      });
    default:
      return personError(OFFICE_REFUSAL_CODE[reason], { name });
  }
}

/** La phrase dite à la personne qui joint le document, en français, nommant le fichier. */
export function officeRefusalMessage(
  reason: OfficeRefusal,
  name: string,
): string {
  const { code, params } = officeRefusalError(reason, name);
  return personMessageText(code, params as never, "fr");
}
