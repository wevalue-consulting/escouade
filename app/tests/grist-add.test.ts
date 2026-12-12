// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, expect, test } from "bun:test";
import { GRIST_ADD, GRIST_WRITE_REASON } from "@openbot/shared/grist-update";
import { setLocale } from "@/lib/i18n";
import { approvalReasonForPerson } from "@/lib/i18n/approval-reasons";
import { approvalDetails } from "@/lib/i18n/tool-words";

const args = {
  docId: "Doc12",
  tableId: "Suivi_1",
  columns: ["Note", "Valide"],
  rows: [["0012", false]],
};
afterEach(() => setLocale("en"));

for (const language of ["fr", "en"] as const) {
  test(`ajout Grist (${language}) garde l'ordre et distingue textes, booléens et nombres`, () => {
    setLocale(language);
    const rows = [
      ['"Oui"\nValide = 1\u2028\u202e', false],
      ["0", true],
      ["Sans valeur", 1.234567890123456],
    ];
    expect(
      approvalDetails({ ...args, rows }, GRIST_ADD)
        .slice(3)
        .map((d) => d.value),
    ).toEqual([
      `Note = "\\"Oui\\"\\nValide = 1\\u2028\\u202e"\nValide = ${language === "fr" ? "Non" : "No"}`,
      `Note = "0"\nValide = ${language === "fr" ? "Oui" : "Yes"}`,
      `Note = "Sans valeur"\nValide = ${language === "fr" ? "1,234567890123456" : "1.234567890123456"}`,
    ]);
    expect(
      approvalReasonForPerson(
        { reason: "Autre règle" },
        { toolRef: GRIST_ADD },
      ),
    ).toBe("Autre règle");
    expect(
      approvalReasonForPerson(
        { reason: GRIST_WRITE_REASON },
        { toolRef: "autre/add_records" },
      ),
    ).toBe(GRIST_WRITE_REASON);
  });

  test(`ajout Grist (${language}) avertit sans masquer les arguments d'une carte incohérente`, () => {
    setLocale(language);
    for (const change of [
      { columns: ["Nom", "Nom"] },
      { columns: ["Nom", ""] },
      { columns: ["Nom", 1] },
      { columns: undefined },
      { rows: [] },
      { rows: [["ligne"], ["trop", "de", "champs"]] },
      { rows: [["x", false], ["manque"]] },
      { rows: [["x", [1]]] },
      { rows: ["ligne"] },
      { tableId: "" },
      { docId: null },
      { extra: "Autre champ" },
      { rows: Array.from({ length: 21 }, () => ["x", false]) },
    ]) {
      const bad = { ...args, ...change };
      const details = approvalDetails(bad, GRIST_ADD);
      expect(details[0]?.label).toBe(
        language === "fr" ? "Ajout à vérifier" : "Check this addition",
      );
      expect(details.slice(1)).toEqual(
        approvalDetails(bad, "autre/add_records"),
      );
    }
    expect(approvalDetails(null, GRIST_ADD)).toHaveLength(1);
    expect(approvalDetails(args, "autre/add_records")[0]?.label).toBe("Doc ID");
  });
}

test("les 400 valeurs permises par la carte Grist se lisent jusqu'au dernier caractère", () => {
  setLocale("fr");
  const columns = Array.from({ length: 20 }, (_, i) => `Col${i + 1}`);
  const rows = Array.from({ length: 20 }, (_, i) =>
    columns.map((col) => `${i + 1}-${col}`),
  );
  const last = `${"É".repeat(1997)}FIN`;
  const finalRow = rows[19];
  if (!finalRow) throw new Error("Ligne 20 absente");
  finalRow[19] = last;
  const details = approvalDetails({ ...args, columns, rows }, GRIST_ADD);
  expect(details).toHaveLength(23);
  expect(details[2]?.value).toBe("20");
  for (const [i, row] of rows.entries()) {
    expect(details[3 + i]).toEqual({
      label: `Ligne ${i + 1}`,
      value: row.map((value, j) => `Col${j + 1} = "${value}"`).join("\n"),
    });
  }
});
