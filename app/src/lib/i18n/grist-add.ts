// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { APPROVAL_CARD_ENTRIES } from "@openbot/shared/approval-card-limits";
import { locale, t } from "./index";

/** Sans carte accessible, le fil ne dit rien du résultat de l'ajout. */
export function unavailableGristAddition() {
  return t(
    "Ajout dans Grist, détails indisponibles",
    "Grist addition, details unavailable",
  );
}

function cellText(value: unknown): string | undefined {
  if (value === null) return t("Sans valeur", "No value");
  if (typeof value === "boolean")
    return value ? t("Oui", "Yes") : t("Non", "No");
  if (typeof value === "number" && Number.isFinite(value))
    return locale() === "fr" ? String(value).replace(".", ",") : String(value);
  // Les guillemets distinguent "" de null et "0" de 0. Une cellule ne
  // doit pas pouvoir introduire une autre colonne sur une nouvelle ligne.
  if (typeof value === "string")
    return JSON.stringify(value).replace(
      /[\u2028\u2029\u202a-\u202e\u2066-\u2069]/g,
      (c) => `\\u${c.charCodeAt(0).toString(16)}`,
    );
}

// #1163 : uniquement les arguments de la carte reçue. Le serveur a déjà
// contrôlé l'écriture et sa visibilité. Ne pas deviner une correspondance
// pour une ancienne carte ou masquer un champ inhabituel.
export function gristAddDetails(args: unknown) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return;
  const { docId, tableId, columns, rows } = args as Record<string, unknown>;
  if (
    Object.keys(args).length !== 4 ||
    typeof docId !== "string" ||
    !/^[A-Za-z0-9]{1,100}$/.test(docId) ||
    typeof tableId !== "string" ||
    !/^[A-Za-z][A-Za-z0-9_]{0,99}$/.test(tableId) ||
    !Array.isArray(columns) ||
    !columns.length ||
    columns.length > APPROVAL_CARD_ENTRIES ||
    new Set(columns).size !== columns.length ||
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length > APPROVAL_CARD_ENTRIES
  )
    return;
  for (const column of columns) {
    if (
      typeof column !== "string" ||
      !/^[A-Za-z][A-Za-z0-9_]{0,99}$/.test(column)
    )
      return;
  }

  const details = [
    { label: "Document", value: docId },
    { label: "Table", value: tableId },
    { label: t("Lignes à ajouter", "Rows to add"), value: String(rows.length) },
  ];
  for (const [index, row] of rows.entries()) {
    if (!Array.isArray(row) || row.length !== columns.length) return;
    const values: string[] = [];
    for (const [i, cell] of row.entries()) {
      const text = cellText(cell);
      if (text === undefined) return;
      values.push(`${columns[i]} = ${text}`);
    }
    details.push({
      label: t(`Ligne ${index + 1}`, `Row ${index + 1}`),
      value: values.join("\n"),
    });
  }
  return details;
}
