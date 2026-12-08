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
 * d'ordre des octets retirée, un octet mal formé remplacé.
 *
 * La mémoire reste bornée comme dans `readOpening` : les lignes d'avant le départ sont comptées,
 * jamais gardées, et la lecture s'arrête dès que la place est dépassée ; le reste du corps n'est
 * pas téléchargé. Les lignes d'avant le départ, elles, se téléchargent : le délai de la requête
 * borne ce parcours.
 */
import { cutAtCodeUnits } from "../channels/text";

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
    }
  /** Le départ est après la fin du fichier, qui compte `lines` lignes. */
  | { kind: "beyond"; lines: number };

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
  const decoder = new TextDecoder();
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
      const chunk = done
        ? decoder.decode()
        : decoder.decode(value, { stream: true });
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
        return linesCut(text, startLine, skipped, maxCharacters);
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
  return linesAtEnd(text, startLine, skipped, maxCharacters);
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
 */
export function textLinesNote(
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
