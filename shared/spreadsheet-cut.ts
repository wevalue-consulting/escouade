// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

export const SPREADSHEET_CUT_HEADER = "X-Escouade-Spreadsheet-Cut";

export type SpreadsheetCut =
  | "values"
  | "notes"
  | { index: number; count: number; cell: string };

/** Un rang de feuille et une cellule A1, jamais un nom ou une valeur du classeur. */
export function readSpreadsheetCut(value: unknown): SpreadsheetCut | undefined {
  if (value === "values" || value === "notes") return value;
  if (typeof value !== "string") return;
  const match =
    /^([1-9]\d{0,5})\/([1-9]\d{0,5}):([A-Z]{1,3})([1-9]\d{0,6})$/.exec(value);
  if (!match) return;
  const [, position, total, column, row] = match;
  const index = Number(position);
  const count = Number(total);
  if (index > count || count > 100_000) return;
  // Le lecteur borne les cellules à XFD1048576 en Excel et en OpenDocument.
  if ((column.length === 3 && column > "XFD") || Number(row) > 1_048_576)
    return;
  return { index, count, cell: column + row };
}
