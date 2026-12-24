// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1403) : relire la suite d'un fichier TEXTE joint à la conversation, à partir d'une ligne.
 *
 * Une pièce texte jointe (une transcription SRT ou WebVTT, un texte, du Markdown, un CSV, du JSON)
 * est lue à l'envoi, et cette lecture est rejouée à chaque tour : elle s'arrête au plafond d'une
 * pièce jointe (`MAX_EXTRACTED_CHARACTERS`, 120 000 caractères). Un SRT de réunion en français
 * compte de 1 200 à 1 500 caractères par minute : un comité de deux heures perdait son dernier quart
 * ou son dernier tiers, décisions et actions de fin de séance comprises, et aucun outil ne lisait la
 * suite. Le chemin Docs, lui, lit une transcription par parties (`fromPassage`, #1314) : celui de
 * l'import le peut maintenant aussi (#1048).
 *
 * LA FORME LA PLUS SIMPLE. Le patron de `read_attached_spreadsheet` (#1316, `classeur-joint.ts`) :
 * un outil construit pour un tour, offert au tour dont les messages nomment une pièce jointe, dont
 * les octets ne viennent que de `load`, la fermeture du tour qui remet déjà les pièces au modèle.
 * Ni état gardé entre deux appels, ni écriture, ni table. Le texte lu est celui que la remise des
 * pièces donne au modèle (`decodeTextFile`, puis `cleanText`) : les numéros de ligne d'une lecture et
 * de l'autre se correspondent, puisque `cleanText` ne retire aucun saut de ligne.
 *
 * DES LIGNES ENTIÈRES, ET POUR UNE TRANSCRIPTION DES PASSAGES ENTIERS. La lecture rejouée à chaque
 * tour, quand le tour a l'outil, et chaque appel de l'outil s'arrêtent à la fin d'une ligne, et la
 * note dit la ligne où reprendre : la lecture suivante commence là, sans rien relire ni rien sauter.
 * Une transcription SRT ou WebVTT s'arrête de plus à la fin d'un passage (la ligne vide qui sépare
 * deux passages) : jamais entre un repère et son texte, ce qui ferait citer un passage sans son
 * repère. Une ligne plus longue que la place, seule, est coupée et la note le dit, comme les lectures
 * de Fichiers, de Microsoft 365 et de Google Drive (`plugins/text-lines.ts`).
 *
 * LE CONTRÔLE D'ACCÈS EST CELUI DU CHARGEMENT DES PIÈCES, comme pour un classeur : voir
 * `classeur-joint.ts`. `known`, les pièces que les messages du tour nomment, borne seulement ce que le
 * modèle peut demander. Une pièce refusée et un identifiant qui n'en nomme aucune donnent la même
 * réponse.
 */
import {
  classifyAttachment,
  MAX_EXTRACTED_CHARACTERS,
  SRT_MIME,
  VTT_MIME,
} from "@openbot/shared/attachments";
import { productName } from "@openbot/shared/product-name";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import type { AuditInitiator } from "@openbot/toolkit/initiator";
import { z } from "zod";
import { isConsultationInitiator } from "../agents/consultation";
import { cleanText } from "../documents/pdf-text";
import type { McpCallResult } from "../plugins/mcp";
import {
  decodeTextFile,
  START_LINE_SCHEMA,
  startLineOf,
  type TextEncodingRead,
  type TextLines,
  textLinesNote,
} from "../plugins/text-lines";
import { isProactiveInitiator } from "../proactive/initiator";
import { markUntrusted } from "../untrusted-content";
import {
  attachmentIdsIn,
  attachmentName,
  type StoredAttachment,
} from "./attachment-parts";
import { cutAtCodeUnits } from "./text";

/** Le nom de l'outil, tel que le modèle l'appelle et que la note d'une pièce jointe le cite. */
export const READ_ATTACHED_TEXT = "read_attached_text";

/**
 * Le plus de caractères qu'un appel lit : la place d'un résultat d'outil (`MAX_RESULT_CHARS` de
 * `plugins/mcp.ts`, 20 000), moins l'en-tête et la note qui l'accompagnent.
 */
export const ATTACHED_TEXT_READ_CHARACTERS = 19_000;

/**
 * Escouade (#2083) : jusqu'où le premier brouillon d'une transcription longue peut lire, en
 * caractères. Au-delà, il s'arrête et l'application le dit sous le brouillon.
 *
 * Un tour ordinaire a huit étapes : sept lectures et une réponse, soit environ 253 000 caractères.
 * Un export Teams de deux heures en compte de 250 000 à 370 000, parce qu'il écrit un identifiant, un
 * horaire et un nom pour chaque bout de phrase. 400 000 laisse passer cette réunion entière. Pas de
 * plafond plus haut : chaque lecture renvoie au modèle tout ce qu'il a déjà lu, et sa mémoire est
 * bornée.
 */
export const MAX_DRAFT_CHARACTERS = 400_000;

/** Ce qu'une lecture avance au moins : elle s'arrête à la fin d'un passage, un peu avant sa place. */
const DRAFT_READ_ADVANCE = 18_000;

/**
 * Escouade (#2083) : les étapes du premier brouillon d'une transcription, une par lecture de la suite,
 * une pour rédiger et une de marge : à la dernière étape, le serveur demande au modèle de dire ce qu'il
 * n'a pas fait, et un brouillon qui a tout lu n'a pas à l'entendre. `sizeBytes` majore le nombre de
 * caractères. Des passages tous très longs (plusieurs milliers de caractères) peuvent demander
 * plusieurs lectures de plus : l'application dit alors où la lecture s'arrête.
 */
export function draftSteps(sizeBytes: number): number {
  const suite =
    Math.min(sizeBytes, MAX_DRAFT_CHARACTERS) - MAX_EXTRACTED_CHARACTERS;
  return Math.max(0, Math.ceil(suite / DRAFT_READ_ADVANCE)) + 2;
}

const DESCRIPTION =
  "Read again a text file attached to this conversation, starting from a line: a meeting transcription (SRT or WebVTT), plain text, Markdown, CSV or JSON. Use it when the note after an attached file says it was cut, to read what follows before you answer about the whole file. Give the attachmentId and the startLine that note names. Each call reads about 19,000 characters, whole lines only (whole passages for a transcription), and says where to go on.";

/** Les paramètres, lâches : `startLineOf` et `load` revérifient tout. */
const PARAMETERS = z.object({
  attachmentId: z
    .string()
    .describe("The id of the attached file, as the note after it names it."),
  startLine: z
    .number()
    .int()
    .optional()
    .describe(START_LINE_SCHEMA.description),
});

/** La source que l'enveloppe des contenus non fiables nomme, comme pour la pièce jointe elle-même. */
const SOURCE = "text attachment";

/** Un refus : jamais relancé, puisque le même appel donnerait le même. */
const refusal = (text: string): McpCallResult => ({
  text,
  isError: true,
  truncated: false,
  definitive: true,
});

/** La même phrase pour une pièce absente, d'un autre sujet, d'un autre compte, ou jamais nommée. */
const UNKNOWN = `${productName()} n'a rien relu : aucune pièce jointe de cette conversation ne porte cet identifiant. Donnez celui que nomme la note qui suit le fichier joint.`;

/** Une transcription SRT ou WebVTT : ses lectures s'arrêtent à la fin d'un passage entier. */
export function isTranscriptMime(mimeType: string): boolean {
  return mimeType === SRT_MIME || mimeType === VTT_MIME;
}

/** Des lignes lues : la forme de `readLines`, pour la note commune (`textLinesNote`). */
export type AttachedLines = Extract<TextLines, { kind: "lines" }>;

function newlinesIn(text: string): number {
  let count = 0;
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1))
    count += 1;
  return count;
}

/** Le nombre de lignes d'un texte : une ligne vide après le dernier saut de ligne ne compte pas. */
function linesIn(text: string): number {
  if (text === "") return 0;
  return newlinesIn(text) + (text.endsWith("\n") ? 0 : 1);
}

/** Une ligne vide entre deux passages : elle peut porter des blancs, et le CR d'une fin CRLF. */
const BLANK_LINE = /\n[ \t\r]*(?=\n)/g;

/**
 * La fin du dernier passage entier d'une tranche de transcription : la position du saut de ligne
 * qui précède la dernière ligne vide, ou -1 s'il n'y en a pas.
 */
function endOfLastPassage(text: string): number {
  let end = -1;
  for (const found of text.matchAll(BLANK_LINE)) end = found.index ?? end;
  return end;
}

/**
 * Les lignes d'un texte à partir de `startLine`, tant qu'elles tiennent dans `maxCharacters` : la
 * règle de `readLines` (`plugins/text-lines.ts`), sur un texte déjà décodé et nettoyé. Une
 * transcription (`passages`) s'arrête de plus à la fin d'un passage entier, quand la tranche en
 * contient au moins un. `startLine` est un entier de 1 à `MAX_START_LINE`, vérifié par l'appelant.
 */
export function attachedLines(
  text: string,
  options: { startLine: number; maxCharacters: number; passages: boolean },
): AttachedLines | { kind: "beyond"; lines: number } {
  const { startLine, maxCharacters, passages } = options;
  let at = 0;
  for (let line = 1; line < startLine; line++) {
    const end = text.indexOf("\n", at);
    if (end === -1 || end + 1 >= text.length)
      return { kind: "beyond", lines: linesIn(text) };
    at = end + 1;
  }
  const rest = text.slice(at);
  const whole = rest.endsWith("\n") ? rest.slice(0, -1) : rest;
  if (whole.length <= maxCharacters) {
    return {
      kind: "lines",
      text: whole,
      firstLine: startLine,
      lastLine: whole === "" ? startLine - 1 : startLine + newlinesIn(whole),
      endCharacter: at + whole.length,
      more: false,
      lineCut: false,
    };
  }
  const lineEnd = whole.lastIndexOf("\n", maxCharacters);
  /*
   * La première ligne ne tient pas seule : son début, sans couper un caractère en deux. Une première
   * ligne VIDE (`lineEnd` à 0) tient, elle : la tranche s'arrête après elle, et la ligne trop longue
   * qui la suit se lit au prochain appel, sans relire son début (revue de la PR 1420).
   */
  if (lineEnd === -1) {
    const kept = cutAtCodeUnits(whole, maxCharacters);
    return {
      kind: "lines",
      text: kept,
      firstLine: startLine,
      lastLine: startLine,
      endCharacter: at + kept.length,
      more: true,
      lineCut: true,
    };
  }
  let kept = whole.slice(0, lineEnd);
  if (passages) {
    const passageEnd = endOfLastPassage(kept);
    if (passageEnd > 0) kept = kept.slice(0, passageEnd);
  }
  return {
    kind: "lines",
    text: kept,
    firstLine: startLine,
    lastLine: startLine + newlinesIn(kept),
    endCharacter: at + kept.length,
    more: true,
    lineCut: false,
  };
}

/** Le texte d'une pièce texte jointe, tel que la remise des pièces le donne au modèle. */
function attachedTextOf(bytes: Uint8Array): {
  text: string;
  encoding?: TextEncodingRead;
} {
  const decoded = decodeTextFile(bytes);
  if (decoded.kind !== "text") return { text: "" };
  const text = cleanText(decoded.text);
  return decoded.encoding ? { text, encoding: decoded.encoding } : { text };
}

/** L'appel qui lit la suite, tel que la note le cite : des nombres et un identifiant revérifié. */
function nextCall(id: string): (startLine: number) => string {
  return (startLine) =>
    `${READ_ATTACHED_TEXT} with attachmentId ${id.toLowerCase()} and startLine ${startLine}`;
}

/**
 * La lecture d'une pièce texte jointe, rejouée à chaque tour, quand ce tour a l'outil : coupée au
 * plafond d'une pièce jointe à la fin d'une ligne (d'un passage, pour une transcription), avec la
 * note qui dit comment lire la suite. Hors de l'enveloppe, comme toute note : rien que des nombres et
 * l'identifiant de la pièce, déjà chargée par `load`, donc de la forme d'un UUID. Elle commence par
 * `[attachment truncated`, comme la note d'avant. Un texte qui tient entier ne reçoit aucune note.
 *
 * `full` est le texte décodé et nettoyé (`extractDocumentText` de `attachment-parts.ts`).
 */
export function attachedTextCut(
  id: string,
  mimeType: string,
  full: string,
): { text: string; note?: string } {
  if (full.length <= MAX_EXTRACTED_CHARACTERS) return { text: full };
  const read = attachedLines(full, {
    startLine: 1,
    maxCharacters: MAX_EXTRACTED_CHARACTERS,
    passages: isTranscriptMime(mimeType),
  });
  if (read.kind !== "lines" || !read.more) return { text: full };
  const next = nextCall(id)(read.lastLine + 1);
  const total = linesIn(full);
  if (read.lineCut) {
    return {
      text: read.text,
      note: `[attachment truncated: line 1 is longer than ${MAX_EXTRACTED_CHARACTERS} characters, so only its first ${read.text.length} characters were read; the rest of that line cannot be read. The file has ${total} lines. To read on from the next line, call ${next}.]`,
    };
  }
  const what = isTranscriptMime(mimeType)
    ? "each passage whole"
    : "each one whole";
  return {
    text: read.text,
    note: `[attachment truncated: lines 1 to ${read.lastLine} of ${total} were read, ${what}, up to character ${read.endCharacter} of ${full.length}. The rest has not been read: read it before you answer about the whole file, and say so if you do not. To read the rest, call ${next}.]`,
  };
}

/**
 * Relit une pièce texte jointe, à partir d'une ligne. `load` est la fermeture du tour, déjà liée à
 * sa personne et à son fil ; `known`, les identifiants des pièces que les messages du tour nomment.
 */
export async function readAttachedText(input: {
  args: Record<string, unknown>;
  load: (id: string) => Promise<StoredAttachment | null>;
  known: ReadonlySet<string>;
}): Promise<McpCallResult> {
  const { args, load, known } = input;
  const asked =
    typeof args.attachmentId === "string"
      ? args.attachmentId.trim().toLowerCase()
      : "";
  // Une pièce que les messages du tour ne nomment pas n'est pas cherchée. `load` revérifie ensuite
  // la forme de l'identifiant, la personne et le sujet : c'est lui, la garde.
  if (!known.has(asked)) return refusal(UNKNOWN);
  const startLine = startLineOf(args.startLine);
  if (startLine === null)
    return refusal(
      "startLine doit être un entier de 1 à 10 000 000 : reprenez le numéro que donne la note précédente.",
    );
  const attachment = await load(asked);
  if (attachment === null) return refusal(UNKNOWN);
  const name = attachmentName(attachment.name);
  if (classifyAttachment(attachment.mimeType) !== "text") {
    return refusal(
      `${productName()} n'a pas relu « ${name} » : cet outil ne relit qu'un fichier texte joint (transcription SRT ou WebVTT, texte, Markdown, CSV, JSON), et cette pièce n'en est pas un. Son contenu est déjà dans la conversation, là où elle a été jointe.`,
    );
  }
  const { text, encoding } = attachedTextOf(attachment.bytes);
  const read = attachedLines(text, {
    startLine,
    maxCharacters: ATTACHED_TEXT_READ_CHARACTERS,
    passages: isTranscriptMime(attachment.mimeType),
  });
  if (read.kind === "beyond") {
    return refusal(
      `« ${name} » compte ${read.lines} ligne${read.lines > 1 ? "s" : ""} : il n'y a rien à lire à partir de la ligne ${startLine}. Tout le fichier a été lu.`,
    );
  }
  const lines: AttachedLines = encoding ? { ...read, encoding } : read;
  const note = textLinesNote(lines, nextCall(asked));
  const head =
    read.lastLine < read.firstLine
      ? `Fichier joint « ${name} » : rien à lire à partir de la ligne ${read.firstLine}.`
      : `Fichier joint « ${name} », lignes ${read.firstLine} à ${read.lastLine} sur ${linesIn(text)} :`;
  return {
    text: `${head}\n\n${read.text}`,
    isError: false,
    truncated: read.more,
    ...(note ? { note } : {}),
  };
}

/**
 * Ce que le modèle lit du résultat : le texte dans l'enveloppe des contenus non fiables, puis la note,
 * qui est de nous, après elle. Un refus est enveloppé aussi : il cite le nom du fichier, qu'un membre
 * a choisi.
 */
export function attachedTextAnswer(result: McpCallResult): string {
  if (result.isError)
    return `The attached file was not read:\n${markUntrusted(result.text, `${SOURCE} error`)}`;
  const answer = markUntrusted(result.text, SOURCE);
  return result.note ? `${answer}\n\n${result.note}` : answer;
}

/** Les pièces que nomment les messages de la personne, sous leur forme canonique (minuscules). */
function attachmentsNamedIn(messages: readonly unknown[]): Set<string> {
  const known = new Set<string>();
  for (const message of messages) {
    if (typeof message !== "object" || message === null) continue;
    const { role, content } = message as { role?: unknown; content?: unknown };
    if (role !== "user") continue;
    for (const id of attachmentIdsIn(content)) known.add(id.toLowerCase());
  }
  return known;
}

/**
 * L'outil de ce tour, ou aucun : une liste, pour qu'un appelant l'ajoute aux autres sans condition.
 * Aucun pour un spécialiste consulté ou un point de suivi, ni pour un tour dont les messages ne
 * nomment aucune pièce jointe : la règle de `attachedSpreadsheetTools`.
 */
export function attachedTextTools(run: {
  messages: readonly unknown[];
  /** Le fil du tour, passé à chaque chargement comme `inlineAttachments` le passe. */
  threadId: string;
  load: (id: string, threadId: string) => Promise<StoredAttachment | null>;
  initiator?: AuditInitiator;
}): GrantedTool[] {
  if (
    isConsultationInitiator(run.initiator) ||
    isProactiveInitiator(run.initiator)
  )
    return [];
  const known = attachmentsNamedIn(run.messages);
  if (known.size === 0) return [];
  const { threadId, load } = run;
  return [
    {
      name: READ_ATTACHED_TEXT,
      ref: `attachments/${READ_ATTACHED_TEXT}`,
      description: DESCRIPTION,
      parameters: PARAMETERS,
      execute: async (args) =>
        attachedTextAnswer(
          await readAttachedText({
            args:
              typeof args === "object" && args !== null
                ? (args as Record<string, unknown>)
                : {},
            load: (id) => load(id, threadId),
            known,
          }),
        ),
    },
  ];
}
