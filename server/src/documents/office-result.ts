// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#571) : un document Word ou OpenDocument lu par un connecteur, du téléchargement au
 * résultat d'outil. Le même chemin pour `read_file` de Microsoft 365, la lecture d'un fichier de
 * Fichiers (La Suite) et celle de Google Drive : chacun garde ses portes (l'hôte du téléchargement,
 * le jeton, la redirection), puis passe ici la réponse déjà reçue.
 *
 * Ce qui se fait ici, dans cet ordre :
 *  1. les octets sont lus jusqu'à `MAX_OFFICE_BYTES` au plus ; au-delà, la suite n'est pas
 *     téléchargée et le document est refusé comme trop gros ;
 *  2. ils passent par `extractOfficeText`, dans la voie de la personne (`reader`), le même lecteur
 *     isolé que pour une pièce jointe ;
 *  3. le texte doit tenir dans un résultat d'outil (`MAX_RESULT_CHARS`) : la lecture s'arrête
 *     avant, de quoi laisser la place à l'en-tête et à la note de coupe, et le dit.
 * Un refus devient une phrase en français pour le modèle (`officeFileRefusal`), rendue avec
 * `isError`, comme pour un PDF. Le texte du résultat, en-tête compris, passe ensuite dans l'enveloppe
 * des contenus non fiables (`plugins/tools.ts`), comme tout résultat de connecteur. La note de coupe,
 * elle, n'y est pas : elle suit l'enveloppe (plus bas, « LA NOTE EST HORS DE L'ENVELOPPE »).
 *
 * LA SUITE D'UN CLASSEUR (#658). Un grand classeur ne tient pas dans un résultat d'outil : la note
 * de coupe dit la feuille (par son rang) et la cellule où la lecture s'arrête. Les trois connecteurs
 * acceptent alors `startSheet` et `startCell` (`SHEET_START_PROPERTIES`), qui font relire le même
 * fichier à partir de cette cellule, avec le même plafond : chaque valeur garde son adresse
 * d'origine, et la note dit ce qui précède le départ et n'a pas été lu. C'est la forme la plus
 * simple qui tienne : ni nouvel outil, ni état gardé entre deux appels, ni plage à interpréter.
 * Chaque appel télécharge et relit le fichier ; il reste borné comme le premier (8 Mo, 20 s, environ
 * 19 000 caractères).
 *
 * LA NOTE EST HORS DE L'ENVELOPPE (#658, comme celle d'un fichier texte depuis #651). Elle va dans
 * `McpCallResult.note`, que `vendorAnswer` pose après l'enveloppe des contenus extérieurs : une
 * cellule du classeur ne peut donc pas l'imiter. Elle n'y met que des nombres, des rangs de feuille
 * et des références de cellule revérifiés par le serveur (`sheetStop`, `sheetStart`), et le
 * plafond : jamais un nom de feuille ni un contenu du fichier.
 *
 * LA SUITE D'UN DOCUMENT OU D'UNE PRÉSENTATION (#1547). Sur le même modèle : la note de coupe dit
 * jusqu'à quel caractère du texte rendu la lecture est allée, et le paramètre `startCharacter`
 * (`TEXT_START_PROPERTIES`) fait relire le même fichier à partir du caractère suivant. Un document
 * se lit TOUJOURS avec la même limite, celle d'une pièce jointe (`MAX_EXTRACTED_CHARACTERS`, 120 000
 * caractères), quel que soit le départ ; la part rendue (environ 19 000 caractères) est découpée
 * ensuite dans ce texte. Le rendu dépend de la limite (un tableau coupé a la largeur de ses seules
 * lignes gardées, des annexes peuvent manquer) : une limite qui suivrait le départ rendrait un texte
 * différent d'un appel à l'autre, et la reprise relirait ou sauterait des lignes (revue de la PR
 * 1563). Avec une seule limite, le texte est le même à chaque appel : deux appels qui se suivent ne
 * laissent ni trou ni doublon. Au-delà du plafond, rien ne se lit, et la note le dit. Une part coupée
 * finit à la dernière fin de ligne de sa seconde moitié, pour ne couper ni un mot ni une ligne de
 * tableau quand c'est possible ; le caractère de reprise en tient compte. Le connecteur dit si le
 * fichier se dit classeur (`claimsSpreadsheet`), pour choisir la limite avant la lecture ; un fichier
 * dont le contenu dément ce qu'il dit est relu une fois avec la bonne limite. La note ne dit que des
 * nombres calculés ici, jamais un contenu du fichier.
 */
import {
  MAX_EXTRACTED_CHARACTERS,
  MAX_OFFICE_BYTES,
} from "@openbot/shared/attachments";
import { readBytesAtMost } from "@openbot/shared/file-download";
import { productName } from "@openbot/shared/product-name";
import { MAX_RESULT_CHARS, type McpCallResult } from "../plugins/mcp";
import {
  claimsToBeOffice,
  claimsToBeSpreadsheet,
  extractOfficeText,
  isPresentation,
  isSpreadsheet,
  OFFICE_FORMAT_LABEL,
  type OfficeExtractor,
  type OfficeText,
  officeCutNote,
  officeFileRefusal,
  type SheetStartRequest,
  sheetStart,
} from "./office-text";
import { restrictionNote } from "./restriction-modification";

export { readBytesAtMost };

/**
 * Caractères lus au plus pour un résultat d'outil : la place d'un résultat, moins l'en-tête. La note,
 * hors du texte (#658), garde ainsi sa place dans le résultat que lit le modèle.
 */
export const OFFICE_RESULT_CHARACTERS = MAX_RESULT_CHARS - 1_000;

/**
 * Escouade (#658) : les deux paramètres d'un outil de lecture qui font lire un classeur à partir d'une
 * feuille et d'une cellule. Les mêmes pour `read_file` de Microsoft 365, `read_file` de Fichiers et
 * `read_file_content` de Google Drive.
 */
export const SHEET_START_PROPERTIES = {
  startSheet: {
    type: "integer",
    description:
      "Excel or OpenDocument spreadsheets only: the sheet to start reading from, by its rank among the sheets of values (1 for the first), as in the « Feuille 2 sur 3 » headings and the cut note. Defaults to 1. Refused for any other file, read without it.",
  },
  startCell: {
    type: "string",
    description:
      "Excel or OpenDocument spreadsheets only: the cell of that sheet to start reading from, like B85, without a sheet name. Reading goes on from that cell to the end of its row, then the rows below, then the next sheets, within the same limit; every value keeps its own sheet and cell. Defaults to A1. After a cut, give the sheet and cell that the cut note names.",
  },
} as const;

/**
 * Les paramètres `startSheet` et `startCell` d'un appel, revérifiés : aucun des deux, un départ, ou la
 * phrase qui dit au modèle ce qui ne va pas. Un rang écrit en chiffres (`"2"`) est admis ; l'autre
 * paramètre prend sa valeur par défaut (feuille 1, cellule A1).
 */
export function sheetStartArgument(
  args: Record<string, unknown>,
):
  | { ok: true; start: SheetStartRequest | undefined }
  | { ok: false; message: string } {
  const { startSheet, startCell } = args;
  if (
    (startSheet === undefined || startSheet === null) &&
    (startCell === undefined || startCell === null)
  )
    return { ok: true, start: undefined };
  const index =
    startSheet === undefined || startSheet === null
      ? 1
      : typeof startSheet === "string" && /^\d{1,6}$/.test(startSheet.trim())
        ? Number(startSheet.trim())
        : startSheet;
  const cell =
    startCell === undefined || startCell === null
      ? "A1"
      : typeof startCell === "string"
        ? startCell.trim().toUpperCase()
        : startCell;
  const start = sheetStart(index, cell);
  if (start === null) {
    return {
      ok: false,
      message:
        "startSheet doit être le rang d'une feuille, un entier à partir de 1 (celui des titres « Feuille 2 sur 3 » et de la note de coupe), et startCell une cellule de cette feuille, comme B85, sans nom de feuille.",
    };
  }
  return { ok: true, start };
}

/**
 * Un refus que les relances ne rejouent jamais (`definitive`, voir `plugins/transient.ts`), comme
 * celui d'un PDF (#111) : le même document relu donne le même refus, et un nom de fichier qui dit
 * « timeout » ne doit pas faire relancer trois lectures.
 */
const refusal = (text: string): McpCallResult => ({
  text,
  isError: true,
  truncated: false,
  definitive: true,
});

/**
 * Le refus d'un départ (`startSheet`, `startCell`) pour un fichier qui ne se dit pas classeur (texte,
 * PDF, document Word ou OpenDocument, voir `claimsToBeSpreadsheet`) : rien n'est téléchargé, et le
 * modèle sait comment relire le fichier.
 */
export function sheetStartRefusal(name: string): McpCallResult {
  return refusal(
    `${productName()} n'a pas lu « ${name} » : startSheet et startCell ne valent que pour un classeur Excel ou OpenDocument (.xlsx, .ods), et ce fichier n'en est pas un : il se lit sans eux.`,
  );
}

/**
 * Escouade (#1547) : le paramètre d'un outil de lecture qui fait lire un document ou une présentation
 * à partir d'un caractère de son texte. Le même pour `read_file` de Microsoft 365, `read_file` de
 * Fichiers et `read_file_content` de Google Drive.
 */
export const TEXT_START_PROPERTIES = {
  startCharacter: {
    type: "integer",
    description: `Word, OpenDocument or PowerPoint documents and presentations only (.docx, .odt, .pptx, .odp): the character of the document's text to start reading from, 1 for the first. Defaults to 1. After a cut, give the character that the cut note names: reading goes on from there within the same limit per call, up to character ${MAX_EXTRACTED_CHARACTERS}. Refused for spreadsheets (use startSheet and startCell) and for any other file.`,
  },
} as const;

/**
 * Le paramètre `startCharacter` d'un appel, revérifié : absent, un rang de caractère de 1 au plafond
 * d'une pièce jointe, ou la phrase qui dit au modèle ce qui ne va pas. Un rang écrit en chiffres
 * (`"19001"`) est admis.
 */
export function textStartArgument(
  args: Record<string, unknown>,
): { ok: true; start: number | undefined } | { ok: false; message: string } {
  const { startCharacter } = args;
  if (startCharacter === undefined || startCharacter === null)
    return { ok: true, start: undefined };
  const at =
    typeof startCharacter === "string" &&
    /^\d{1,6}$/.test(startCharacter.trim())
      ? Number(startCharacter.trim())
      : startCharacter;
  if (
    typeof at !== "number" ||
    !Number.isInteger(at) ||
    at < 1 ||
    at > MAX_EXTRACTED_CHARACTERS
  ) {
    return {
      ok: false,
      message: `startCharacter doit être un entier de 1 à ${MAX_EXTRACTED_CHARACTERS} : le caractère du texte du document où reprendre, celui que donne la note de coupe.`,
    };
  }
  return { ok: true, start: at };
}

/**
 * Escouade (#1547) : un fichier qui se dit document ou présentation Word, PowerPoint ou OpenDocument,
 * par son type annoncé ou par son nom, et pas classeur. C'est ce qui admet `startCharacter` avant le
 * téléchargement.
 */
export function claimsToBeOfficeText(
  claimedType: string | undefined,
  name: string,
): boolean {
  return (
    claimsToBeOffice(claimedType, name) &&
    !claimsToBeSpreadsheet(claimedType, name)
  );
}

/**
 * Le refus de `startCharacter` pour un fichier qui ne se dit pas document ni présentation (texte,
 * PDF, classeur), ou qui se révèle classeur à la lecture : rien n'est rendu, et le modèle sait
 * comment relire le fichier.
 */
export function textStartRefusal(name: string): McpCallResult {
  return refusal(
    `${productName()} n'a pas lu « ${name} » : startCharacter ne vaut que pour un document ou une présentation Word, PowerPoint ou OpenDocument (.docx, .odt, .pptx, .odp), et ce fichier n'en est pas un : il se lit sans lui. Un classeur se lit à partir d'une feuille et d'une cellule, avec startSheet et startCell.`,
  );
}

/**
 * Le refus d'un document qu'un connecteur ne lit pas faute de personne : le lecteur lit pour
 * quelqu'un, dans sa voie, comme pour un PDF.
 */
export function officeWithoutReader(name: string): string {
  return `${productName()} n'a pas lu « ${name} » : la lecture d'un document se fait pour une personne, et cet appel n'en nomme aucune.`;
}

/** Où commence et finit la part d'un document rendue par un appel (#1547), en caractères. */
export type TextPart = {
  /** Le premier caractère rendu, à partir de 1. */
  from: number;
  /** Le dernier caractère rendu ; `from - 1` si rien ne l'a été. */
  to: number;
  /** Le nombre de caractères du texte lu (au plus le plafond d'une pièce jointe). */
  length: number;
  /** Le texte lu continue après cette part : un autre appel la lira. */
  rest: boolean;
  /** La part va jusqu'au plafond d'une pièce jointe, et le document continue : rien ne se lira. */
  ceiling: boolean;
};

/**
 * Escouade (#1547) : la part du texte rendue par cet appel, à partir de `from` (1 pour le début), au
 * plus `perCall` caractères. `text` est le texte du document lu avec la limite d'une pièce jointe,
 * toujours la même ; `truncated` dit que le document continue au-delà. Une part suivie d'une autre
 * finit, si sa seconde moitié en a une, à sa dernière fin de ligne : la reprise commence au début de
 * la ligne suivante, sans couper un mot ni une ligne de tableau. Une paire de substitution n'est
 * jamais coupée.
 */
export function textPart(
  text: string,
  from: number,
  truncated: boolean,
  perCall: number = OFFICE_RESULT_CHARACTERS,
): { text: string; part: TextPart } {
  const start = Math.min(from - 1, text.length);
  let end = Math.min(text.length, start + perCall);
  if (end < text.length && end > start) {
    const last = text.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff) end--;
  }
  let part = text.slice(start, end);
  const rest = end < text.length;
  if (rest) {
    const line = part.lastIndexOf("\n");
    if (line >= part.length / 2) part = part.slice(0, line + 1);
  }
  return {
    text: part,
    part: {
      from,
      to: start + part.length,
      length: text.length,
      rest,
      ceiling: !rest && truncated,
    },
  };
}

/**
 * Escouade (#1547) : la note de coupe d'un document ou d'une présentation lus par un connecteur, qui
 * dit quels caractères ont été lus et d'où reprendre. Rien que des nombres calculés ici et les
 * plafonds : jamais un contenu du fichier. Vide si le document a été lu en entier depuis son début.
 */
export function documentPartNote(
  read: Pick<OfficeText, "format" | "truncated">,
  part: TextPart,
  perCall: number = OFFICE_RESULT_CHARACTERS,
): string {
  const slides = isPresentation(read.format);
  const sentences: string[] = [];
  if (part.from > 1)
    sentences.push(
      `${slides ? "Présentation lue" : "Document lu"} à partir du caractère ${part.from} de son texte : les caractères 1 à ${part.from - 1} n'ont pas été lus dans cet appel.`,
    );
  const cut = slides ? "Présentation coupée" : "Document coupé";
  if (part.rest) {
    // Le texte lu continue : la part s'arrête à la limite d'un appel, et la suite se lit.
    const size =
      read.truncated === false
        ? `qui en compte ${part.length}`
        : `qui dépasse ${MAX_EXTRACTED_CHARACTERS} caractères, la limite d'une pièce jointe : seuls les ${MAX_EXTRACTED_CHARACTERS} premiers se lisent`;
    sentences.push(
      `${cut} : limite de ${perCall} caractères par appel atteinte. Lu dans cet appel : les caractères ${part.from} à ${part.to} de son texte, ${size}. La suite n'a pas été lue dans cet appel. Pour lire la suite : startCharacter ${part.to + 1}.`,
    );
    return `[${sentences.join(" ")}]`;
  }
  if (read.truncated === false) {
    if (part.from === 1) return "";
    if (part.to < part.from)
      return `[${slides ? "Cette présentation" : "Ce document"} n'a que ${part.length} caractères de texte : rien n'a été lu à partir du caractère ${part.from}.]`;
    sentences.push(
      `Lu dans cet appel : les caractères ${part.from} à ${part.to}, le dernier de son texte. Tout ce qui suit le caractère ${part.from - 1} a été lu.`,
    );
    return `[${sentences.join(" ")}]`;
  }
  // Le plafond d'une pièce jointe : le document continue, mais rien ne se lira au-delà.
  const { readPercent } = read.truncated;
  const where = `la lecture s'arrête à ${MAX_EXTRACTED_CHARACTERS} caractères, la limite d'une pièce jointe, atteinte`;
  if (readPercent >= 100)
    sentences.push(
      slides
        ? `${cut} : ${where}. Toutes les diapositives ont été lues, avec leurs notes et leurs commentaires ; seule la note de fin sur ce qui est masqué peut manquer.`
        : `${cut} : ${where}. Le texte a été lu en entier, mais la fin de ses commentaires, modifications suivies ou notes manque.`,
    );
  else
    sentences.push(
      `${cut} : ${where} vers ${readPercent} % ${slides ? "des diapositives" : "du document"}.`,
    );
  sentences.push(
    `Lu dans cet appel : les caractères ${part.from} à ${part.to} de son texte.`,
  );
  const annexes = slides
    ? "ni les notes de l'orateur et les commentaires des diapositives qui suivent"
    : "ni les commentaires, modifications suivies et notes qui suivent le texte";
  sentences.push(
    `La suite ne peut pas être lue par cet outil${readPercent >= 100 ? "" : `, ${annexes}`}.`,
  );
  return `[${sentences.join(" ")}]`;
}

/**
 * Escouade (#1547) : le résultat d'un document ou d'une présentation, à partir de `from`, découpé
 * dans le texte lu avec la limite d'une pièce jointe. La note suit l'enveloppe, comme celle d'un
 * classeur.
 */
function documentToolResult(
  read: OfficeText,
  input: {
    head: string;
    label: string;
    from: number;
    /** Un départ de classeur était demandé : la note dit qu'il a été ignoré. */
    sheetIgnored: boolean;
  },
): McpCallResult {
  const { text, part } = textPart(
    read.text,
    input.from,
    read.truncated !== false,
  );
  const cut = documentPartNote(read, part);
  const rights =
    read.restriction === undefined ? "" : restrictionNote(read.restriction);
  // Un fichier qui se disait classeur et qui est un document (son contenu le dit) se lit depuis son
  // début : un départ de classeur demandé pour lui est dit ignoré. Celui qui se dit document est
  // refusé avant.
  const ignored = input.sheetIgnored
    ? "[startSheet et startCell ne valent que pour un classeur : ce document a été lu depuis son début.]"
    : "";
  // Hors de l'enveloppe, après elle (`McpCallResult.note`) : rien que des nombres revérifiés.
  const note = [cut, rights, ignored]
    .filter((piece) => piece !== "")
    .join("\n\n");
  // Vide : aucun texte. Après un départ, la note dit pourquoi ; depuis le début, le vide se dit.
  const body =
    text.trim() !== ""
      ? text
      : input.from > 1
        ? ""
        : "Ce document ne contient aucun texte.";
  return {
    text: [`${input.head}\n(${input.label})`, body]
      .filter((piece) => piece !== "")
      .join("\n\n"),
    isError: false,
    truncated: part.rest || part.ceiling,
    ...(note === "" ? {} : { note }),
  };
}

/**
 * Escouade (#2226) : un fichier de 0 octet. Le lecteur le disait « pas un document lisible », et la
 * personne cherchait un problème de format : il n'y a rien dedans.
 */
export function fichierVide(head: string): McpCallResult {
  return {
    text: `${head}\n\nCe fichier est vide (0 octet) : il ne contient rien à lire.`,
    isError: false,
    truncated: false,
  };
}

/**
 * Le texte d'un document téléchargé, ou une phrase qui dit au modèle pourquoi il n'y en a pas.
 * `head` ouvre le résultat (le nom, déjà échappé en tête de ligne, ou l'en-tête du connecteur) ;
 * `name` est le nom échappé pour une phrase ; `source` nomme le service, pour un téléchargement
 * qui n'aboutit pas.
 */
export async function officeToolResult(input: {
  response: Response;
  head: string;
  name: string;
  reader: string;
  source: string;
  /** Escouade (#658) : le départ d'un classeur, déjà revérifié par `sheetStartArgument`. */
  start?: SheetStartRequest;
  /**
   * Escouade (#1547) : le caractère de départ d'un document ou d'une présentation, déjà revérifié
   * par `textStartArgument`.
   */
  startCharacter?: number;
  /**
   * Escouade (#1547) : le fichier se dit classeur (`claimsToBeSpreadsheet`), par son type ou son
   * nom. Il choisit la limite de la lecture : celle d'un appel pour un classeur, celle d'une pièce
   * jointe pour un document, dont la part est découpée ensuite. Obligatoire : un appelant qui
   * l'oublierait ferait lire chaque classeur deux fois (revue de la PR 1563).
   */
  claimsSpreadsheet: boolean;
  extract?: OfficeExtractor;
}): Promise<McpCallResult> {
  const { response, head, name, reader, source, start } = input;
  const from = input.startCharacter ?? 1;
  let bytes: Uint8Array | null;
  try {
    bytes = await readBytesAtMost(response, MAX_OFFICE_BYTES);
  } catch {
    return refusal(
      `${productName()} n'a pas lu « ${name} » : son téléchargement depuis ${source} n'a pas abouti.`,
    );
  }
  if (bytes === null) return refusal(officeFileRefusal("too-large", name));
  if (bytes.byteLength === 0) return fichierVide(head);
  const extract = input.extract ?? extractOfficeText;
  const readAt = (maxCharacters: number) =>
    extract(bytes, {
      maxCharacters,
      reader,
      ...(start === undefined ? {} : { start }),
    });
  // Escouade (#1547) : un document se lit toujours avec la limite d'une pièce jointe, quel que soit
  // le départ, pour que son texte soit le même à chaque appel ; un classeur, avec celle d'un appel.
  const DOCUMENT_LIMIT = MAX_EXTRACTED_CHARACTERS;
  const limitFor = (spreadsheet: boolean) =>
    spreadsheet ? OFFICE_RESULT_CHARACTERS : DOCUMENT_LIMIT;
  const claimed = input.claimsSpreadsheet;
  let read = await readAt(limitFor(claimed));
  if (!read.ok) return refusal(officeFileRefusal(read.reason, name));
  const spreadsheet = isSpreadsheet(read.value.format);
  // Un fichier qui se disait classeur et qui est un document, ou l'inverse (son contenu le dit) :
  // un caractère de départ ne vaut rien pour un classeur, et le refus dit comment le relire ;
  // sinon, il est relu une fois, avec la limite de ce qu'il est.
  if (spreadsheet && input.startCharacter !== undefined)
    return textStartRefusal(name);
  if (spreadsheet !== claimed) {
    read = await readAt(limitFor(spreadsheet));
    if (!read.ok) return refusal(officeFileRefusal(read.reason, name));
    if (isSpreadsheet(read.value.format) !== spreadsheet)
      return refusal(officeFileRefusal("failed", name));
  }
  const label = OFFICE_FORMAT_LABEL[read.value.format];
  if (!spreadsheet)
    return documentToolResult(read.value, {
      head,
      label,
      from,
      sheetIgnored: start !== undefined,
    });
  const note = officeCutNote(read.value, {
    maxCharacters: OFFICE_RESULT_CHARACTERS,
    resumable: true,
  });
  // Vide : aucune valeur, ou aucune valeur après le départ, que la note dit alors.
  const body =
    read.value.text.trim() !== ""
      ? read.value.text
      : note === ""
        ? "Ce document ne contient aucun texte."
        : "";
  return {
    text: [`${head}\n(${label})`, body]
      .filter((part) => part !== "")
      .join("\n\n"),
    isError: false,
    truncated: read.value.truncated !== false,
    ...(note === "" ? {} : { note }),
  };
}
