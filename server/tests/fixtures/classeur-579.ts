// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1316) : le classeur budgétaire fictif de l'essai de #579, reconstruit avec la recette de la
 * PR 660. Deux feuilles, Fonctionnement et Investissement, une ligne d'en-têtes, puis 1 200 opérations
 * de six colonnes : service (Voirie, Bâtiments, Administration et Écoles tour à tour), libellé
 * « Dépenses budgétées pour l'opération i + 1 », code `OP-` sur quatre chiffres, BP 2025
 * (1 200 + 7 × i), BP 2026 (1 270 + 6 × i), source « Maquette fictive ».
 *
 * Joint, il s'arrête à `Fonctionnement!E519` (120 000 caractères) ; lu par un outil, à
 * `Fonctionnement!B85` (19 000) : les cellules que dit le guide de préparation budgétaire. Aucune donnée
 * réelle.
 */
import { xlsx, xrow } from "./office";

const COLUMNS = ["A", "B", "C", "D", "E", "F"] as const;
const SERVICES = ["Voirie", "Bâtiments", "Administration", "Écoles"];
const TITLES = [
  "Service",
  "Libellé",
  "Code opération",
  "BP 2025",
  "BP 2026",
  "Source",
];

const text = (cell: string, value: string) =>
  `<c r="${cell}" t="inlineStr"><is><t>${value}</t></is></c>`;
const number = (cell: string, value: number) =>
  `<c r="${cell}"><v>${value}</v></c>`;

/** La valeur d'une cellule de données, telle que le modèle la lit (`Feuille!B12 = …`). */
export function valeur579(cell: string): string {
  const column = cell.charAt(0);
  const row = Number(cell.slice(1));
  if (row === 1) return `« ${TITLES[COLUMNS.indexOf(column as never)]} »`;
  const i = row - 2;
  switch (column) {
    case "A":
      return `« ${SERVICES[i % 4]} »`;
    case "B":
      return `« Dépenses budgétées pour l'opération ${i + 1} »`;
    case "C":
      return `« OP-${String(i + 1).padStart(4, "0")} »`;
    case "D":
      return String(1200 + 7 * i);
    case "E":
      return String(1270 + 6 * i);
    default:
      return "« Maquette fictive »";
  }
}

/** La ligne d'une cellule, telle que le modèle la lit. */
export const ligne579 = (sheet: string, cell: string) =>
  `${sheet}!${cell} = ${valeur579(cell)}`;

const sheet = (name: string) => ({
  name,
  rows: [
    xrow(1, TITLES.map((title, k) => text(`${COLUMNS[k]}1`, title)).join("")),
    ...Array.from({ length: 1_200 }, (_, i) => {
      const row = i + 2;
      return xrow(
        row,
        [
          text(`A${row}`, SERVICES[i % 4] ?? ""),
          text(`B${row}`, `Dépenses budgétées pour l'opération ${i + 1}`),
          text(`C${row}`, `OP-${String(i + 1).padStart(4, "0")}`),
          number(`D${row}`, 1200 + 7 * i),
          number(`E${row}`, 1270 + 6 * i),
          text(`F${row}`, "Maquette fictive"),
        ].join(""),
      );
    }),
  ].join(""),
});

export const CLASSEUR_579 = xlsx([
  sheet("Fonctionnement"),
  sheet("Investissement"),
]);
