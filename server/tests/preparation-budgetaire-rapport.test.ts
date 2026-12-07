// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { extractPdfText } from "../src/documents/pdf-text";

test("le rapport budgétaire de 2025 conserve la page de chaque constat", async () => {
  const rapport = Bun.file(
    new URL(
      "../../docs/guide/exemples/preparation-budgetaire/rapport-2025.pdf",
      import.meta.url,
    ),
  );
  const lu = await extractPdfText(new Uint8Array(await rapport.arrayBuffer()));
  if (!lu.ok) throw new Error(`Lecture du rapport refusée : ${lu.reason}`);
  expect(lu.value).toMatchObject({ pages: 2, pagesRead: 2, truncated: false });

  const pages = lu.value.text.split(/(?=^\[Page \d+ sur 2\]$)/m);
  expect(pages).toHaveLength(2);
  const collecte = "Les tournées de collecte ont été regroupées le mercredi.";
  const toiture =
    "La toiture de la médiathèque a été réceptionnée en novembre.";
  for (const [index, texte] of pages.entries()) {
    expect(texte).toStartWith(`[Page ${index + 1} sur 2]`);
    expect(texte.trimEnd()).toEndWith(`Page ${index + 1} sur 2`);
    expect(texte).toContain("Exercice 2025");
    expect(texte).toContain(index === 0 ? collecte : toiture);
    expect(texte).not.toContain(index === 0 ? toiture : collecte);
  }
});
