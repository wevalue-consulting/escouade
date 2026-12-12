// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { extractOfficeText, officeCutNote } from "../src/documents/office-text";
import { remboursements } from "./fixtures/remboursements";

test("les quatre dossiers du corrigé correspondent aux cellules du classeur lu", async () => {
  const lu = await extractOfficeText(remboursements());
  if (!lu.ok) throw new Error(lu.reason);
  expect(lu.value).toMatchObject({ format: "xlsx", truncated: false });
  const texte = lu.value.text;
  expect(texte).toContain("Archives!B6 = « 0012 »");
  expect(texte).toContain("Archives!D6 = 2025-03-04");
  expect(texte).toContain("Archives!E6 = 900");
  expect(texte).toContain("B2:F2");
  expect(texte).toContain("Dépôts!C10 = 4 (formule : =COUNTA(B6:B9))");
  const cellules = new Map(
    Array.from(
      texte.matchAll(/^Dépôts!([B-F]\d+) = (.+)$/gm),
      ([, adresse, valeur]) => [adresse, valeur] as const,
    ),
  );
  expect(cellules.get("D5")).toBe("« Date du dépôt »");
  expect(cellules.get("E5")).toBe("« Montant (€) »");
  expect(cellules.get("E6")).toBe("« 1 234,50 »");
  expect(cellules.has("F7")).toBe(false);
  expect(cellules.get("E8")).toBe("0");

  const guide = await Bun.file(
    new URL("../../docs/guide/remboursements-grist.md", import.meta.url),
  ).text();
  const lignes = guide
    .split("\n")
    .filter((l) => /^\| \d{4} \|/.test(l))
    .map((l) =>
      l
        .slice(1, -1)
        .split("|")
        .map((v) => v.trim()),
    );
  const [avant, ...corrige] = lignes;
  expect(avant).toEqual(["0007", "Île Verte", "2026-05-17", "30,00", ""]);
  expect(corrige).toHaveLength(4);
  expect(corrige.map((l) => l[0])).toEqual(["0012", "0007", "0100", "0024"]);
  let centimes = 0;
  for (const [
    index,
    [numero, antenne, jour, montant, note, decision],
  ] of corrige.entries()) {
    const n = index + 6;
    expect(cellules.get(`B${n}`)).toBe(`« ${numero} »`);
    expect(cellules.get(`C${n}`)).toBe(`« ${antenne} »`);
    expect(cellules.get(`D${n}`)).toBe(`${jour}T00:00:00.000Z`);
    expect(cellules.get(`F${n}`)).toBe(note ? `« ${note} »` : undefined);
    const euros = Number(montant.replaceAll(" ", "").replace(",", "."));
    expect(cellules.get(`E${n}`)).toBe(
      n === 6 ? `« ${montant} »` : String(euros),
    );
    expect(decision).toBe(
      numero === "0007" ? "Corriger 30,00 en 35,25" : "Ajouter",
    );
    centimes += Math.round(euros * 100);
  }
  expect(centimes).toBe(127970);
  expect(guide).toContain("1 279,70 €");
});

test("une lecture interrompue signale la coupure dès la première feuille", async () => {
  const limites = { maxCharacters: 630 };
  const lu = await extractOfficeText(remboursements(), limites);
  if (!lu.ok) throw new Error(lu.reason);
  expect(lu.value.truncated).toMatchObject({ sheet: { index: 1, count: 2 } });
  expect(officeCutNote(lu.value, limites)).toContain("Classeur coupé");
  expect(lu.value.text).not.toContain("Archives!B6");
});
