// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#651) : un fichier texte lu par tranches de lignes entières.
 *
 * Microsoft 365, Google Drive et Fichiers donnent la dernière ligne lue et proposent de
 * reprendre à la suivante. Si une seule ligne dépasse le plafond, la note signale qu'elle est
 * incomplète.
 *
 * Une ligne finit par un saut de ligne (LF) ; une fin CRLF compte pour une, son CR reste au bout de
 * la ligne. Le décodage est celui de `readOpening` et de `response.text()` : UTF-8, la marque
 * d'ordre des octets retirée, un octet mal formé remplacé. Escouade (#654) : un fichier qui n'est
 * pas de l'UTF-8 se lit en Windows-1252, et un classeur binaire n'est pas lu (`TextFileDecoder`).
 *
 * La mémoire reste bornée comme dans `readOpening` : les lignes d'avant le départ sont comptées,
 * jamais gardées, et la lecture s'arrête dès que la place est dépassée ; le reste du corps n'est
 * pas téléchargé. Les lignes d'avant le départ, elles, se téléchargent : le délai de la requête
 * borne ce parcours. Escouade (#1582) : un fichier composite, lui, se télécharge jusqu'à 8 Mo, pour
 * dire s'il est chiffré (`compoundReason`).
 */
import { MAX_OFFICE_BYTES } from "@openbot/shared/attachments";
import { codageUtf16 } from "@openbot/shared/codage-texte";
import { cutAtCodeUnits } from "../channels/text";
import { compoundFileRefusal } from "../documents/fichier-composite";
import { hasCompoundFileSignature } from "../documents/zip-archive";

/** Le plus grand numéro de ligne de départ admis. */
export const MAX_START_LINE = 10_000_000;

export const START_LINE_SCHEMA = {
  type: "integer",
  description:
    "Première ligne à lire dans un fichier texte. La lecture commence à la ligne 1 par défaut. Pour continuer, reprenez le numéro indiqué dans la note précédente.",
};

/**
 * Escouade (#651) : la ligne de départ demandée, ou null. Absente, c'est la première. Un
 * entier de 1 à `MAX_START_LINE`, ou le même écrit en chiffres : un modèle envoie parfois un
 * nombre en texte. Rien d'autre : ni signe, ni décimale, ni exposant.
 */
export function startLineOf(value: unknown): number | null {
  if (value === undefined || value === null) return 1;
  const number =
    typeof value === "string" && /^\d{1,8}$/.test(value)
      ? Number(value)
      : value;
  return typeof number === "number" &&
    Number.isInteger(number) &&
    number >= 1 &&
    number <= MAX_START_LINE
    ? number
    : null;
}

/**
 * Escouade (#654) : un `.csv` ou un `.txt` typé classeur Excel ancien se lit comme un texte. Chaque
 * connecteur l'ajoute à ses deux refus : l'ancien format (`claimsToBeLegacyOffice`) et le type qui
 * n'est pas du texte (`isTextual`). Son contenu décide ensuite (`readLines`). Escouade (#742) : la
 * règle vit dans `shared/attachments.ts`, que la zone de saisie lit aussi pour les pièces jointes.
 */
export { textFileUnderExcelType } from "@openbot/shared/attachments";

/** Ce que la lecture a donné. Les numéros de ligne et les positions comptent depuis le début du fichier. */
export type TextLines =
  | {
      kind: "lines";
      /** Les lignes lues, avec leurs fins de ligne entre elles, sans la dernière. */
      text: string;
      /** La première ligne lue : le départ demandé. */
      firstLine: number;
      /** La dernière ligne lue ; `firstLine - 1` quand il n'y a rien à lire (un fichier vide). */
      lastLine: number;
      /** Le nombre de caractères du fichier, depuis son début, jusqu'à la fin du texte lu. */
      endCharacter: number;
      /** Le fichier continue après le texte lu. */
      more: boolean;
      /**
       * La ligne `lastLine` tient à elle seule plus que la place donnée : seul son début est lu, et
       * la lecture suivante reprend à la ligne d'après. Toute autre lecture finit en fin de ligne.
       */
      lineCut: boolean;
      /**
       * Escouade (#654) : le fichier n'est pas de l'UTF-8 et a été lu en Windows-1252. Escouade
       * (#1685) : ou il commence par la marque d'ordre de l'UTF-16 et a été lu dans ce codage.
       */
      encoding?: TextEncodingRead;
    }
  /** Le départ est après la fin du fichier, qui compte `lines` lignes. */
  | { kind: "beyond"; lines: number }
  /**
   * Escouade (#654) : le fichier commence par la signature d'un fichier composite (D0 CF 11 E0) :
   * un classeur `.xls` ou un document `.doc`, même renommé, ou un document Office chiffré. Rien
   * n'en est lu.
   *
   * Escouade (#1582) : `reason` dit lequel (`compoundFileRefusal`). Le reste du fichier est
   * téléchargé, jusqu'à `MAX_OFFICE_BYTES`, pour en lire le répertoire, jamais décodé ni montré : un
   * document chiffré est `encrypted`, tout autre fichier composite, ou un fichier plus gros que ce
   * plafond, `legacy`, comme avant.
   */
  | { kind: "legacy-office"; reason: "encrypted" | "legacy" };

/**
 * Le codage d'un fichier lu, quand ce n'est pas l'UTF-8 : le Windows-1252 d'un premier caractère hors
 * ASCII qui n'est pas de l'UTF-8 (#654), ou l'UTF-16 d'une marque d'ordre (#1685).
 */
export type TextEncodingRead = "windows-1252" | "utf-16le" | "utf-16be";

/** Les octets de la signature d'un fichier composite (`hasCompoundFileSignature`). */
const SIGNATURE_BYTES = 8;

/**
 * Escouade (#654) : le décodage d'un fichier texte, morceau par morceau.
 *
 * UTF-8, comme `response.text()`, la marque d'ordre des octets retirée. Mais le codage se décide au
 * premier caractère hors ASCII : s'il n'est pas de l'UTF-8 valide, le fichier est un export en
 * Windows-1252 (« ANSI »), comme en produisent certains logiciels, et il est lu en entier dans ce
 * codage ; la note le dit au modèle (`textLinesNote`). Avant ce caractère, le fichier n'a que de
 * l'ASCII, qui se lit de même dans les deux codages : rien n'est relu, et la mémoire reste bornée.
 * Un fichier dont le premier caractère hors ASCII est de l'UTF-8 reste en UTF-8 : un octet mal
 * formé plus loin y est remplacé (U+FFFD), comme avant.
 *
 * Les huit premiers octets sont lus avant tout : la signature d'un fichier composite arrête la
 * lecture (`legacyOffice`), sans rien décoder.
 *
 * Escouade (#1685) : un fichier qui commence par la marque d'ordre de l'UTF-16 (`codageUtf16`, la
 * règle du navigateur) est lu en entier dans ce codage, marque retirée. Sans elle, jamais.
 */
class TextFileDecoder {
  /** Le fichier commence par la signature d'un fichier composite. */
  legacyOffice = false;
  /** Escouade (#1582) : les octets reçus quand la signature a été lue, début du fichier composite. */
  compoundStart: Uint8Array = new Uint8Array(0);
  /** Le codage choisi : null tant que tout ce qui a été lu est de l'ASCII. */
  private encoding: "utf-8" | TextEncodingRead | null = null;
  private signatureRead = false;
  /** Les octets en attente : le début du fichier avant sa signature, ou un caractère commencé. */
  private held = new Uint8Array(0);
  private readonly utf8 = new TextDecoder();
  private readonly windows1252 = new TextDecoder("windows-1252");
  private utf16: TextDecoder | null = null;

  /** Le codage lu, quand ce n'est pas l'UTF-8. */
  get encodingRead(): TextEncodingRead | undefined {
    return this.encoding === null || this.encoding === "utf-8"
      ? undefined
      : this.encoding;
  }

  /** Le texte d'un morceau du corps ; `done` à la fin du corps, sans morceau. */
  decode(value: Uint8Array | undefined, done: boolean): string {
    const bytes = joined(this.held, value);
    this.held = new Uint8Array(0);
    if (!this.signatureRead) {
      if (bytes.length < SIGNATURE_BYTES && !done) {
        this.held = bytes.slice();
        return "";
      }
      this.signatureRead = true;
      if (hasCompoundFileSignature(bytes)) {
        this.legacyOffice = true;
        this.compoundStart = bytes;
        return "";
      }
      const utf16 = codageUtf16(bytes);
      if (utf16) {
        this.encoding = utf16;
        this.utf16 = new TextDecoder(utf16);
      }
    }
    if (this.utf16) return this.utf16.decode(bytes, { stream: !done });
    if (this.encoding === null) {
      const at = firstNonAscii(bytes);
      if (at === -1) return this.utf8.decode(bytes, { stream: !done });
      const end = at + utf8SequenceLength(bytes[at] ?? 0);
      if (end > bytes.length && !done) {
        // Le caractère continue dans le morceau suivant : il l'attend.
        this.held = bytes.slice(at);
        return this.utf8.decode(bytes.subarray(0, at), { stream: true });
      }
      this.encoding = validUtf8(bytes.subarray(at, end))
        ? "utf-8"
        : "windows-1252";
    }
    const decoder = this.encoding === "utf-8" ? this.utf8 : this.windows1252;
    return decoder.decode(bytes, { stream: !done });
  }
}

function joined(held: Uint8Array, value: Uint8Array | undefined): Uint8Array {
  if (value === undefined) return held;
  if (held.length === 0) return value;
  const both = new Uint8Array(held.length + value.length);
  both.set(held);
  both.set(value, held.length);
  return both;
}

function firstNonAscii(bytes: Uint8Array): number {
  for (let at = 0; at < bytes.length; at++)
    if ((bytes[at] ?? 0) >= 0x80) return at;
  return -1;
}

/** La longueur d'un caractère UTF-8 d'après son premier octet ; 1 s'il n'en commence aucun. */
function utf8SequenceLength(lead: number): number {
  if (lead >= 0xc2 && lead <= 0xdf) return 2;
  if (lead >= 0xe0 && lead <= 0xef) return 3;
  if (lead >= 0xf0 && lead <= 0xf4) return 4;
  return 1;
}

function validUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/** Escouade (#742) : un fichier texte entier, décodé (`decodeTextFile`). */
export type DecodedTextFile =
  | {
      kind: "text";
      text: string;
      /** Le fichier n'est pas de l'UTF-8 : lu en Windows-1252, ou en UTF-16 (#1685). */
      encoding?: TextEncodingRead;
    }
  /** Le fichier commence par la signature d'un fichier composite : rien n'en est lu. */
  | { kind: "legacy-office" };

/**
 * Escouade (#742) : un fichier texte entier, décodé par la règle de `readLines` (`TextFileDecoder`),
 * en un seul morceau : la signature d'un fichier composite d'abord, puis le codage décidé au premier
 * caractère hors ASCII. Les pièces jointes de la conversation le lisent ainsi, à l'envoi pour les
 * accepter (`sniffMimeType`) et au tour pour les donner au modèle (`attachment-parts.ts`).
 */
export function decodeTextFile(bytes: Uint8Array): DecodedTextFile {
  const decoder = new TextFileDecoder();
  const text = decoder.decode(bytes, true);
  if (decoder.legacyOffice) return { kind: "legacy-office" };
  const encoding = decoder.encodingRead;
  return encoding ? { kind: "text", text, encoding } : { kind: "text", text };
}

/**
 * Les lignes d'un fichier à partir de `startLine`, tant qu'elles tiennent dans `maxCharacters`.
 *
 * `startLine` est un entier de 1 à {@link MAX_START_LINE}, vérifié par l'appelant.
 */
export async function readLines(
  response: Response,
  options: { startLine: number; maxCharacters: number },
): Promise<TextLines> {
  const { startLine } = options;
  const maxCharacters = Math.max(0, options.maxCharacters);
  // Sans corps, le fichier est vide : rien à lire, et aucune ligne après la première.
  if (!response.body)
    return startLine > 1
      ? { kind: "beyond", lines: 0 }
      : linesAtEnd("", startLine, 0);
  const reader = response.body.getReader();
  const decoder = new TextFileDecoder();
  /** Escouade (#654) : le codage, dit dans le résultat quand ce n'est pas l'UTF-8. */
  const decoded = (read: TextLines): TextLines =>
    read.kind === "lines" && decoder.encodingRead
      ? { ...read, encoding: decoder.encodingRead }
      : read;
  /** La ligne où en est la lecture. */
  let line = 1;
  /** Les caractères passés avant `startLine`. */
  let skipped = 0;
  /** Des caractères de la ligne `line` ont été passés (le parcours d'avant le départ). */
  let partial = false;
  /** Le texte depuis le début de `startLine`. */
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      const chunk = decoder.decode(value, done);
      if (decoder.legacyOffice)
        return {
          kind: "legacy-office",
          reason: await compoundReason(decoder.compoundStart, reader, done),
        };
      let at = 0;
      while (line < startLine && at < chunk.length) {
        const end = chunk.indexOf("\n", at);
        if (end === -1) {
          skipped += chunk.length - at;
          partial = true;
          at = chunk.length;
        } else {
          skipped += end + 1 - at;
          partial = false;
          at = end + 1;
          line += 1;
        }
      }
      if (line === startLine) text += chunk.slice(at);
      /*
       * Un caractère de plus que la place : le saut de ligne qui finit la dernière ligne lue. Au-delà,
       * le fichier continue après la coupe, à coup sûr : la note peut dire qu'il y a une suite.
       */
      if (text.length > maxCharacters + 1) {
        return decoded(linesCut(text, startLine, skipped, maxCharacters));
      }
      if (done) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (line < startLine)
    return { kind: "beyond", lines: partial ? line : line - 1 };
  // Le départ tombe juste après le dernier saut de ligne : il n'y a pas de ligne là.
  if (text === "" && startLine > 1)
    return { kind: "beyond", lines: startLine - 1 };
  return decoded(linesAtEnd(text, startLine, skipped, maxCharacters));
}

/**
 * Escouade (#1582) : la raison du refus d'un fichier composite lu comme un texte. Les octets déjà
 * reçus (`start`), puis la suite du corps jusqu'à `MAX_OFFICE_BYTES` au plus, le plafond d'un
 * document : un document Office chiffré est `encrypted`, tout autre `legacy`
 * (`compoundFileRefusal`). Au-delà du plafond, la suite n'est pas tirée et le fichier reste
 * `legacy`, comme avant. Rien n'est décodé ni montré.
 */
async function compoundReason(
  start: Uint8Array,
  reader: ReadableStreamDefaultReader<Uint8Array>,
  done: boolean,
): Promise<"encrypted" | "legacy"> {
  const chunks: Uint8Array[] = [start];
  let received = start.byteLength;
  for (let ended = done; !ended; ) {
    const next = await reader.read();
    ended = next.done;
    if (next.value === undefined) continue;
    received += next.value.byteLength;
    if (received > MAX_OFFICE_BYTES) return "legacy";
    chunks.push(next.value);
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return compoundFileRefusal(bytes);
}

/**
 * La fin du fichier atteinte : tout ce qui reste depuis le départ, sans son dernier saut de ligne,
 * s'il tient dans la place ; coupé sinon, d'un caractère au plus.
 */
function linesAtEnd(
  rest: string,
  startLine: number,
  skipped: number,
  maxCharacters = Number.POSITIVE_INFINITY,
): TextLines {
  const text = rest.endsWith("\n") ? rest.slice(0, -1) : rest;
  if (text.length > maxCharacters)
    return linesCut(text, startLine, skipped, maxCharacters);
  return {
    kind: "lines",
    text,
    firstLine: startLine,
    lastLine: rest === "" ? startLine - 1 : startLine + newlinesIn(text),
    endCharacter: skipped + text.length,
    more: false,
    lineCut: false,
  };
}

/**
 * Plus que la place : coupé à la fin de la dernière ligne qui y tient. Si la première ligne n'y
 * tient pas seule, son début est gardé, sans couper un caractère en deux.
 */
function linesCut(
  text: string,
  startLine: number,
  skipped: number,
  maxCharacters: number,
): TextLines {
  const end = text.lastIndexOf("\n", maxCharacters);
  if (end === -1) {
    const kept = cutAtCodeUnits(text, maxCharacters);
    return {
      kind: "lines",
      text: kept,
      firstLine: startLine,
      lastLine: startLine,
      endCharacter: skipped + kept.length,
      more: true,
      lineCut: true,
    };
  }
  const kept = text.slice(0, end);
  return {
    kind: "lines",
    text: kept,
    firstLine: startLine,
    lastLine: startLine + newlinesIn(kept),
    endCharacter: skipped + kept.length,
    more: true,
    lineCut: false,
  };
}

function newlinesIn(text: string): number {
  let count = 0;
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1))
    count += 1;
  return count;
}

/**
 * La note de lecture, posée par l'appelant APRÈS l'enveloppe des contenus extérieurs
 * (`McpCallResult.note`) : elle vient de nous, pas du fichier. Elle ne porte que des nombres et
 * l'appel qui lit la suite (`nextCall`, écrit par l'appelant avec des arguments déjà vérifiés),
 * jamais le nom du fichier ni rien de son texte.
 *
 * Une lecture coupée commence par `[truncated`, comme la note qu'elle remplace : la consigne de
 * `docs/guide/execution-budget.md` et son script reconnaissent une coupe à ce début. Vide quand le
 * fichier a été lu en entier depuis sa première ligne : rien à dire.
 *
 * Escouade (#654) : un fichier lu en Windows-1252 le dit après, par {@link WINDOWS_1252_NOTE}.
 */
export function textLinesNote(
  read: Extract<TextLines, { kind: "lines" }>,
  nextCall: (startLine: number) => string,
): string {
  const lines = linesNote(read, nextCall);
  if (read.encoding !== "windows-1252") return lines;
  return lines === "" ? WINDOWS_1252_NOTE : `${lines}\n${WINDOWS_1252_NOTE}`;
}

/**
 * Escouade (#654) : ce que la note dit d'un fichier lu en Windows-1252. Un constat, en anglais comme
 * les autres notes de ces outils, qui ne porte rien du fichier.
 */
export const WINDOWS_1252_NOTE =
  '[Encoding: this file is not valid UTF-8, so it was decoded as Windows-1252 ("ANSI"), as many Windows programs export, and converted. If a letter still looks wrong, the file uses another encoding.]';

/** La note des lignes lues, sans le codage. */
function linesNote(
  read: Extract<TextLines, { kind: "lines" }>,
  nextCall: (startLine: number) => string,
): string {
  const next = nextCall(read.lastLine + 1);
  if (read.lineCut) {
    return `[truncated: line ${read.lastLine} is longer than one call can read, so only its first ${read.text.length} characters were read (up to character ${read.endCharacter} of the file); the rest of that line cannot be read with this tool. To read on from the next line, call ${next}.]`;
  }
  if (read.more) {
    return `[truncated: lines ${read.firstLine} to ${read.lastLine} were read, each one whole, up to character ${read.endCharacter} of the file, which goes on. To read the rest, call ${next}.]`;
  }
  if (read.firstLine === 1) return "";
  return `[Lines ${read.firstLine} to ${read.lastLine} were read, each one whole: the file ends there.]`;
}
