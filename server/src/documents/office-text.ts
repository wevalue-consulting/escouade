// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#571) : lire le texte d'un document Word (`.docx`) ou OpenDocument (`.odt`), dans le
 * conteneur, sans rien envoyer nulle part.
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
 * processus enfant (`office-text-child.ts`) qui n'est pas un bac à sable du noyau. Il est :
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
  ODT_MIME,
} from "@openbot/shared/attachments";
import {
  type PersonError,
  type PersonMessageCode,
  personError,
  personMessageText,
} from "@openbot/shared/person-messages";
import { productName } from "@openbot/shared/product-name";
import PQueue from "p-queue";
import { cleanText, residentBytes } from "./pdf-text";
import { hasCompoundFileSignature, hasZipSignature } from "./zip-archive";

export type OfficeFormat = "docx" | "odt";

/** Le type MIME rangé pour chaque format, celui que la lecture a trouvé dans l'archive. */
export const OFFICE_FORMAT_MIME: Readonly<Record<OfficeFormat, string>> = {
  docx: DOCX_MIME,
  odt: ODT_MIME,
};

/** Comment le format se dit, au modèle comme à la personne. */
export const OFFICE_FORMAT_LABEL: Readonly<Record<OfficeFormat, string>> = {
  docx: "document Word",
  odt: "document OpenDocument",
};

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
  /** `false` si tout a été lu ; sinon la part du corps lue, en pour cent (100 : les annexes manquent). */
  truncated: false | { readPercent: number };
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
  | "failed";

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
]);

const FORMATS: ReadonlySet<string> = new Set(Object.keys(OFFICE_FORMAT_MIME));

/** La sortie de l'enfant au plus : 6 octets par caractère échappé en JSON, plus l'enveloppe. */
function outputCeiling(limits: OfficeReaderLimits): number {
  return limits.maxCharacters * 6 + 4096;
}

const MEMORY_POLL_MS = 50;

/** La réponse de l'enfant, revérifiée : rien n'en est cru sans être relu. */
function childAnswer(
  answer: unknown,
  limits: OfficeReaderLimits,
): OfficeExtraction {
  if (typeof answer !== "object" || answer === null)
    return { ok: false, reason: "failed" };
  const reply = answer as Record<string, unknown>;
  if (reply.ok === false) {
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
  }
  return {
    ok: true,
    value: {
      text: cleanText(text),
      format: format as OfficeFormat,
      truncated: cut,
    },
  };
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
      if (received > outputCeiling(limits)) {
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
    );
  } catch {
    return { ok: false, reason: "failed" };
  }
}

/**
 * Ce qu'un appelant peut resserrer pour un seul appel, jamais élargir : moins de caractères, pour
 * qu'un connecteur tienne dans un résultat d'outil. `reader` nomme la voie de la personne pour qui
 * on lit (son identifiant), comme pour le PDF.
 */
export type OfficeReadOptions = { maxCharacters?: number; reader?: string };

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
  ): Promise<OfficeExtraction> => {
    if (queue.size >= limits.maxWaiting) return { ok: false, reason: "busy" };
    // Toute erreur devient « failed » : un enfant qui ne se lance pas ne fait ni échouer le tour
    // qui relit un document de l'historique, ni répondre 500 à l'envoi.
    const outcome = await queue.add(async (): Promise<OfficeExtraction> => {
      try {
        return await runChild(bytes, call, childScript);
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
    // Avant tout processus, et dans cet ordre : la taille, puis la signature. L'ancien format
    // binaire (et l'enveloppe d'un document Office chiffré) se reconnaît à ses premiers octets : il
    // est refusé ici, avec sa raison, sans rien lancer.
    if (bytes.byteLength > limits.maxBytes)
      return { ok: false, reason: "too-large" };
    if (hasCompoundFileSignature(bytes)) return { ok: false, reason: "legacy" };
    if (!hasZipSignature(bytes)) return { ok: false, reason: "not-office" };

    const reader = options.reader;
    if (reader === undefined) return enqueue(bytes, call);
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
      return enqueue(bytes, call);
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
 * Un fichier qui se dit document de traitement de texte, par son type annoncé ou par son nom :
 * c'est ce qui l'envoie à la lecture. La lecture décide ensuite, d'après le contenu.
 */
export function claimsToBeOffice(
  claimedType: string | undefined,
  name: string,
): boolean {
  return (
    (ACCEPTED_OFFICE_MIME as readonly string[]).includes(
      mediaTypeOf(claimedType ?? ""),
    ) || /\.(?:docx|odt)$/i.test(name)
  );
}

/** Les types des anciens formats binaires, que l'on refuse en le disant. */
const LEGACY_MIME: ReadonlySet<string> = new Set([
  "application/msword",
  "application/vnd.ms-word",
  "application/vnd.ms-excel",
  "application/x-msexcel",
]);

/** Un fichier qui se dit dans l'ancien format binaire de Word ou d'Excel (`.doc`, `.xls`). */
export function claimsToBeLegacyOffice(
  claimedType: string | undefined,
  name: string,
): boolean {
  return (
    LEGACY_MIME.has(mediaTypeOf(claimedType ?? "")) ||
    /\.(?:doc|xls)$/i.test(name)
  );
}

/**
 * La note de coupe, ajoutée par l'appelant APRÈS l'enveloppe des contenus non fiables : elle vient
 * de nous, pas du document. Vide si tout a été lu.
 */
export function officeCutNote(
  read: OfficeText,
  limits: Pick<OfficeReaderLimits, "maxCharacters"> = OFFICE_LIMITS,
): string {
  if (read.truncated === false) return "";
  const { readPercent } = read.truncated;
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
    "not-office": `${unread} : ce n'est pas un document Word (.docx) ni un document OpenDocument texte (.odt) lisible.`,
    legacy: `${unread} : il est dans un ancien format de Word ou d'Excel (.doc, .xls), qui n'est pas lu, ou bien il est protégé par un mot de passe. Enregistré en .docx ou en .odt, il pourrait l'être.`,
    encrypted: `${unread} : ce document est protégé par un mot de passe.`,
    "unzipped-too-large": `${unread} : une fois décompressé, il est trop volumineux pour être lu.`,
    malformed: `${unread} : ce document est endommagé ou mal formé.`,
    timeout: `${unread} : sa lecture a pris plus de ${Math.round(OFFICE_LIMITS.timeoutMs / 1000)} secondes et a été arrêtée.`,
    memory: `${unread} : sa lecture demandait trop de mémoire et a été arrêtée.`,
    busy: `${unread} pour l'instant : trop de documents étaient en cours de lecture. Un nouvel essai dans un instant peut aboutir.`,
    failed: `${unread} : sa lecture a échoué.`,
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
