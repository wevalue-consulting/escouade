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
 * `isError`, comme pour un PDF. Le résultat entier, en-tête compris, passe ensuite dans l'enveloppe
 * des contenus non fiables (`plugins/tools.ts`), comme tout résultat de connecteur.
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
 */
import { MAX_OFFICE_BYTES } from "@openbot/shared/attachments";
import { productName } from "@openbot/shared/product-name";
import { MAX_RESULT_CHARS, type McpCallResult } from "../plugins/mcp";
import {
  extractOfficeText,
  isSpreadsheet,
  OFFICE_FORMAT_LABEL,
  type OfficeExtractor,
  officeCutNote,
  officeFileRefusal,
  type SheetStartRequest,
  sheetStart,
} from "./office-text";

/** Caractères lus au plus pour un résultat d'outil : la place d'un résultat, moins l'en-tête et la note. */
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
 * Les octets d'un téléchargement, ou `null` dès qu'ils dépassent `maxBytes` : la suite n'est pas
 * téléchargée. La taille annoncée par le service a pu être vérifiée avant ; c'est le corps reçu qui
 * compte.
 */
export async function readBytesAtMost(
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
 * Le refus d'un document qu'un connecteur ne lit pas faute de personne : le lecteur lit pour
 * quelqu'un, dans sa voie, comme pour un PDF.
 */
export function officeWithoutReader(name: string): string {
  return `${productName()} n'a pas lu « ${name} » : la lecture d'un document se fait pour une personne, et cet appel n'en nomme aucune.`;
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
  extract?: OfficeExtractor;
}): Promise<McpCallResult> {
  const { response, head, name, reader, source, start } = input;
  let bytes: Uint8Array | null;
  try {
    bytes = await readBytesAtMost(response, MAX_OFFICE_BYTES);
  } catch {
    return refusal(
      `${productName()} n'a pas lu « ${name} » : son téléchargement depuis ${source} n'a pas abouti.`,
    );
  }
  if (bytes === null) return refusal(officeFileRefusal("too-large", name));
  const read = await (input.extract ?? extractOfficeText)(bytes, {
    maxCharacters: OFFICE_RESULT_CHARACTERS,
    reader,
    ...(start === undefined ? {} : { start }),
  });
  if (!read.ok) return refusal(officeFileRefusal(read.reason, name));
  const label = OFFICE_FORMAT_LABEL[read.value.format];
  // Un fichier qui se disait classeur et qui est un document (son contenu le dit) se lit depuis son
  // début : un départ demandé pour lui est dit ignoré. Celui qui se dit document est refusé avant.
  const ignored =
    start !== undefined && !isSpreadsheet(read.value.format)
      ? "[startSheet et startCell ne valent que pour un classeur : ce document a été lu depuis son début.]"
      : "";
  const cut = officeCutNote(read.value, {
    maxCharacters: OFFICE_RESULT_CHARACTERS,
    resumable: true,
  });
  // Hors de l'enveloppe, après elle (`McpCallResult.note`) : rien que des nombres, des rangs et des
  // références de cellule revérifiés.
  const note = [cut, ignored].filter((part) => part !== "").join("\n\n");
  // Vide : aucun texte, ou aucune valeur après le départ, que la note dit alors.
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
