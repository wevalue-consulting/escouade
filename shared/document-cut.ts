// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  ACCEPTED_PDF_MIME,
  DOCX_MIME,
  ODP_MIME,
  ODT_MIME,
  PPTX_MIME,
} from "./attachments";

/**
 * Escouade (#2124) : où s'est arrêtée la lecture d'un PDF, d'un document ou d'une présentation joints,
 * pour la personne. Un classeur a le sien (`spreadsheet-cut.ts`). Rien que des nombres : ni un nom, ni
 * un mot du fichier.
 */
export const DOCUMENT_CUT_HEADER = "X-Escouade-Document-Cut";

/** Une suite de pages : la première, la dernière. */
export type PageRun = readonly [first: number, last: number];

export type DocumentCut =
  | {
      kind: "pdf";
      /** La dernière page lue. En dessous de `pages`, ou à `cut`, la suite manque. */
      read: number;
      pages: number;
      cut: boolean;
      /** Les pages lues sans texte, et le compte de celles qui ne sont pas nommées. */
      empty: readonly PageRun[];
      more: number;
    }
  | {
      kind: "document" | "slides";
      /** La part lue, en pour cent. À 100, seules les annexes d'un document manquent. */
      percent: number;
    };

/** Au plus tant de suites de pages nommées : au-delà, la tuile les compte. */
const MAX_RUNS = 5;
const PDF =
  /^pdf:(\d{1,6})\/(\d{1,6})(!?)(?:;([\d,-]{1,80})(?:\+(\d{1,6}))?)?$/;
const AUTRE = /^(document|slides):(\d{1,3})$/;

/** Le type rangé que décrit chaque sorte d'arrêt : une valeur d'un autre type ne se dit pas. */
const TYPES: Record<DocumentCut["kind"], readonly string[]> = {
  pdf: [ACCEPTED_PDF_MIME],
  document: [DOCX_MIME, ODT_MIME],
  slides: [PPTX_MIME, ODP_MIME],
};

/** L'arrêt d'un PDF, ou null si toutes ses pages ont été lues et ont donné du texte. */
export function pdfCut(read: {
  pages: number;
  pagesRead: number;
  truncated: false | "pages" | "characters";
  pagesWithoutText?: readonly number[];
}): string | null {
  const runs: [number, number][] = [];
  for (const page of read.pagesWithoutText ?? []) {
    const run = runs.at(-1);
    if (run && page === run[1] + 1) run[1] = page;
    else runs.push([page, page]);
  }
  const cut = read.truncated !== false;
  if (!cut && runs.length === 0) return null;
  const more = runs
    .slice(MAX_RUNS)
    .reduce((total, [first, last]) => total + last - first + 1, 0);
  const named = runs
    .slice(0, MAX_RUNS)
    .map(([first, last]) => (first === last ? first : `${first}-${last}`));
  return `pdf:${read.pagesRead}/${read.pages}${cut ? "!" : ""}${named.length ? `;${named}` : ""}${more ? `+${more}` : ""}`;
}

/** L'arrêt écrit par le serveur pour un fichier de ce type, ou undefined s'il ne se lit pas. */
export function readDocumentCut(
  value: unknown,
  mimeType: string,
): DocumentCut | undefined {
  if (typeof value !== "string") return;
  const cut = readPdf(value) ?? readOther(value);
  return cut && TYPES[cut.kind].includes(mimeType) ? cut : undefined;
}

function readOther(value: string): DocumentCut | undefined {
  const [, kind, percent] = AUTRE.exec(value) ?? [];
  if (kind !== "document" && kind !== "slides") return;
  return Number(percent) <= 100
    ? { kind, percent: Number(percent) }
    : undefined;
}

function readPdf(value: string): DocumentCut | undefined {
  const match = PDF.exec(value);
  if (!match) return;
  const [, read, pages, cut, list, more] = match;
  const empty: PageRun[] = [];
  let previous = 0;
  for (const run of list?.split(",") ?? []) {
    const [, first, last = first] = /^(\d+)(?:-(\d+))?$/.exec(run) ?? [];
    // Des pages en ordre croissant, parmi celles qui ont été lues.
    if (!first || Number(first) <= previous) return;
    if (Number(last) < Number(first) || Number(last) > Number(read)) return;
    previous = Number(last);
    empty.push([Number(first), previous]);
  }
  if (Number(read) > Number(pages) || (!cut && empty.length === 0)) return;
  return {
    kind: "pdf",
    read: Number(read),
    pages: Number(pages),
    cut: cut === "!",
    empty,
    more: Number(more ?? 0),
  };
}
