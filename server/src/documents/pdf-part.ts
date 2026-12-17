// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1746) : la suite d'un long PDF lu par un connecteur, sur le modèle de celle d'un
 * document ou d'une présentation (#1547, `office-result.ts`).
 *
 * Un PDF se lit TOUJOURS avec la même limite, celle d'une pièce jointe (`MAX_EXTRACTED_CHARACTERS`,
 * 120 000 caractères), quel que soit le départ : son texte est alors le même à chaque appel, et la
 * part rendue (environ 19 000 caractères) y est découpée par `textPart`. Deux appels qui se suivent
 * ne laissent ni trou ni doublon. Avant, le PDF se lisait avec la limite d'un appel, et la note
 * disait « La suite du document n'a pas été lue » sans moyen de la lire.
 *
 * LA NOTE EST HORS DE L'ENVELOPPE, comme celle d'un document (#1547) : elle va dans
 * `McpCallResult.note`, et ne dit que des nombres calculés ici (caractères, pages lues par le
 * lecteur, plafonds), jamais un contenu du fichier. La note des pages sans texte (#1591), elle,
 * reste dans le texte, comme avant.
 */
import { MAX_EXTRACTED_CHARACTERS } from "@openbot/shared/attachments";
import { productName } from "@openbot/shared/product-name";
import type { McpCallResult } from "../plugins/mcp";
import { type TextPart, textPart } from "./office-result";
import { type PdfText, pdfCutNote } from "./pdf-text";

/**
 * Le paramètre `startCharacter` d'un outil qui lit aussi la suite d'un PDF. La même règle que
 * `TEXT_START_PROPERTIES`, PDF compris.
 */
export const TEXT_OR_PDF_START_PROPERTIES = {
  startCharacter: {
    type: "integer",
    description: `PDFs, and Word, OpenDocument or PowerPoint documents and presentations only (.pdf, .docx, .odt, .pptx, .odp): the character of the text to start reading from, 1 for the first. Defaults to 1. After a cut, give the character that the cut note names: reading goes on from there within the same limit per call, up to character ${MAX_EXTRACTED_CHARACTERS}. Refused for spreadsheets (use startSheet and startCell) and for any other file.`,
  },
} as const;

/**
 * Le refus de `startCharacter` pour un fichier qui n'est ni un PDF, ni un document, ni une
 * présentation (un texte, un classeur), avant tout téléchargement.
 */
export function textOrPdfStartRefusal(name: string): McpCallResult {
  return {
    text: `${productName()} n'a pas lu « ${name} » : startCharacter ne vaut que pour un PDF, ou un document ou une présentation Word, PowerPoint ou OpenDocument (.pdf, .docx, .odt, .pptx, .odp), et ce fichier n'en est pas un : il se lit sans lui. Un classeur se lit à partir d'une feuille et d'une cellule, avec startSheet et startCell.`,
    isError: true,
    truncated: false,
    definitive: true,
  };
}

/** Ce que le lecteur n'a pas lu au-delà de son plafond, dans une phrase. */
function ceilingWhere(
  read: Pick<PdfText, "pages" | "pagesRead" | "truncated">,
) {
  return read.truncated === "pages"
    ? `seules les ${read.pagesRead} premières pages sur ${read.pages} se lisent`
    : `la lecture s'arrête à ${MAX_EXTRACTED_CHARACTERS} caractères, la limite d'une pièce jointe, atteinte à la page ${read.pagesRead} sur ${read.pages}`;
}

/**
 * La note de coupe de la part d'un PDF : quels caractères ont été lus et d'où reprendre. Vide si
 * le PDF a été lu en entier depuis son début.
 */
export function pdfPartNote(
  read: Pick<PdfText, "pages" | "pagesRead" | "truncated">,
  part: TextPart,
  perCall: number,
): string {
  const sentences: string[] = [];
  if (part.to < part.from && part.from > 1)
    return read.truncated === false
      ? `[Ce PDF n'a que ${part.length} caractères de texte : rien n'a été lu à partir du caractère ${part.from}.]`
      : `[PDF coupé : ${ceilingWhere(read)}, soit ${part.length} caractères de texte : rien n'a été lu à partir du caractère ${part.from}. La suite du document ne peut pas être lue par cet outil.]`;
  if (part.from > 1)
    sentences.push(
      `PDF lu à partir du caractère ${part.from} de son texte : les caractères 1 à ${part.from - 1} n'ont pas été lus dans cet appel.`,
    );
  if (part.rest) {
    const size =
      read.truncated === false
        ? `qui en compte ${part.length}`
        : read.truncated === "pages"
          ? `qui en compte ${part.length} sur ses ${read.pagesRead} premières pages : seules celles-là, sur ${read.pages}, se lisent`
          : `qui dépasse ${MAX_EXTRACTED_CHARACTERS} caractères, la limite d'une pièce jointe : seuls les ${MAX_EXTRACTED_CHARACTERS} premiers se lisent, jusqu'à la page ${read.pagesRead} sur ${read.pages}`;
    sentences.push(
      `PDF coupé : limite de ${perCall} caractères par appel atteinte. Lu dans cet appel : les caractères ${part.from} à ${part.to} de son texte, ${size}. La suite n'a pas été lue dans cet appel. Pour lire la suite : startCharacter ${part.to + 1}.`,
    );
    return `[${sentences.join(" ")}]`;
  }
  if (read.truncated === false) {
    if (part.from === 1) return "";
    sentences.push(
      `Lu dans cet appel : les caractères ${part.from} à ${part.to}, le dernier de son texte. Tout ce qui suit le caractère ${part.from - 1} a été lu.`,
    );
    return `[${sentences.join(" ")}]`;
  }
  sentences.push(
    `PDF coupé : ${ceilingWhere(read)}. Lu dans cet appel : les caractères ${part.from} à ${part.to} de son texte. La suite du document ne peut pas être lue par cet outil.`,
  );
  return `[${sentences.join(" ")}]`;
}

/**
 * Le résultat d'un PDF lu avec la limite d'une pièce jointe, à partir du caractère `from` : la part
 * de l'appel, sous l'en-tête `head`, la note des pages sans texte dans le texte, la note de coupe
 * après l'enveloppe.
 */
export function pdfPartResult(
  read: PdfText,
  input: { head: string; from: number; perCall: number },
): McpCallResult {
  const { text, part } = textPart(
    read.text,
    input.from,
    read.truncated !== false,
    input.perCall,
  );
  // Les pages sans texte (#1591) : la note de toujours, sans la coupe, que dit la note d'après.
  const pagesNote = pdfCutNote({ ...read, truncated: false });
  const cut = pdfPartNote(read, part, input.perCall);
  return {
    text: [input.head, text, pagesNote]
      .filter((piece) => piece !== "")
      .join("\n\n"),
    isError: false,
    truncated: part.rest || part.ceiling,
    ...(cut === "" ? {} : { note: cut }),
  };
}
