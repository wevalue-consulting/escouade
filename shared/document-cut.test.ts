// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import {
  ACCEPTED_PDF_MIME,
  DOCX_MIME,
  ODP_MIME,
  ODT_MIME,
  PPTX_MIME,
  XLSX_MIME,
} from "./attachments";
import { pdfCut, readDocumentCut } from "./document-cut";

const lu = (value: unknown) => readDocumentCut(value, ACCEPTED_PDF_MIME);

test("un PDF lu en entier n'a pas d'arrêt ; coupé, il dit sa dernière page", () => {
  expect(pdfCut({ pages: 3, pagesRead: 3, truncated: false })).toBeNull();
  for (const truncated of ["characters", "pages"] as const)
    expect(lu(pdfCut({ pages: 200, pagesRead: 42, truncated }))).toEqual({
      kind: "pdf",
      read: 42,
      pages: 200,
      cut: true,
      empty: [],
      more: 0,
    });
  // La limite atteinte dans la dernière page : la fin de cette page manque quand même.
  expect(
    lu(pdfCut({ pages: 2, pagesRead: 2, truncated: "characters" })),
  ).toMatchObject({ read: 2, pages: 2, cut: true });
});

test("les pages sans texte se nomment par suites, cinq au plus, les autres se comptent", () => {
  const pdf = (pagesWithoutText: number[]) =>
    lu(
      pdfCut({ pages: 40, pagesRead: 40, truncated: false, pagesWithoutText }),
    );
  expect(pdf([2])).toMatchObject({ cut: false, empty: [[2, 2]], more: 0 });
  expect(pdf([2, 5, 6, 7])).toMatchObject({
    empty: [
      [2, 2],
      [5, 7],
    ],
  });
  expect(pdf([1, 3, 5, 7, 9, 11, 13, 14])).toMatchObject({
    empty: [
      [1, 1],
      [3, 3],
      [5, 5],
      [7, 7],
      [9, 9],
    ],
    more: 3,
  });
});

test("un arrêt incohérent, inconnu, ou d'un autre type de fichier ne se dit pas", () => {
  for (const value of [
    null,
    "values",
    "1/2:A60",
    "pdf:3/3",
    "pdf:4/3!",
    "pdf:3/4!;5",
    "pdf:9/9;3,2",
    "pdf:9/9;4-2",
    "pdf:9/9;-",
    "pdf:9/9;2,",
    "pdf:9/9!;2 <b>",
    "document:40",
  ])
    expect(lu(value)).toBeUndefined();
  for (const type of [DOCX_MIME, ODT_MIME]) {
    expect(readDocumentCut("document:40", type)).toEqual({
      kind: "document",
      percent: 40,
    });
    expect(readDocumentCut("document:101", type)).toBeUndefined();
    expect(readDocumentCut("slides:40", type)).toBeUndefined();
  }
  for (const type of [PPTX_MIME, ODP_MIME])
    expect(readDocumentCut("slides:40", type)).toEqual({
      kind: "slides",
      percent: 40,
    });
  expect(readDocumentCut("pdf:1/2!", XLSX_MIME)).toBeUndefined();
});
