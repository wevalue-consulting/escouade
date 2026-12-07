// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { extractOfficeText } from "../src/documents/office-text";

test("les chiffres et les adresses du guide concordent avec la maquette des deux budgets primitifs", async () => {
  const dossier = new URL("../../docs/guide/", import.meta.url);
  const fichier = Bun.file(
    new URL("exemples/preparation-budgetaire/maquette.xlsx", dossier),
  );
  const lu = await extractOfficeText(
    new Uint8Array(await fichier.arrayBuffer()),
  );
  if (!lu.ok) throw new Error(`Lecture de la maquette refusée : ${lu.reason}`);
  expect(lu.value).toMatchObject({ format: "xlsx", truncated: false });
  const cellules = new Map<string, string>();
  for (const ligne of lu.value.text.split("\n")) {
    const cellule = /^(\w+![A-F]\d+) = (.+)$/.exec(ligne);
    if (cellule) cellules.set(cellule[1], cellule[2]);
  }
  function nombre(adresse: string): number {
    const valeur = cellules.get(adresse);
    const n = Number(valeur?.split(" ")[0]);
    if (!Number.isFinite(n)) throw new Error(`Nombre attendu en ${adresse}`);
    return n;
  }
  for (const feuille of ["Fonctionnement", "Investissement"]) {
    expect(cellules.get(`${feuille}!C5`)).toBe("« BP 2025 (€) »");
    expect(cellules.get(`${feuille}!D5`)).toBe("« BP 2026 (€) »");
    for (const colonne of ["C", "D"]) {
      const valeur = (ligne: number) => nombre(`${feuille}!${colonne}${ligne}`);
      expect(valeur(9)).toBe(valeur(6) + valeur(7) + valeur(8));
      if (feuille !== "Investissement" || colonne !== "D")
        expect(valeur(11)).toBe(valeur(9) + valeur(10));
    }
  }

  const guide = await Bun.file(
    new URL("preparation-budgetaire.md", dossier),
  ).text();
  const lignesDuGuide = guide.split("\n");
  function ligneDuGuide(libelle: string): string {
    const ligne = lignesDuGuide.find((l) => l.startsWith(`| ${libelle} |`));
    if (!ligne)
      throw new Error(`Ligne absente du tableau de contrôle : ${libelle}`);
    return ligne;
  }
  const euros = (n: number) =>
    new Intl.NumberFormat("fr-FR").format(n).replaceAll("\u202F", " ");
  const signe = (n: number) => (n < 0 ? "−" : "+") + euros(Math.abs(n));
  for (const [libelle, feuille, ligne] of [
    ["Fonctionnement, total", "Fonctionnement", 11],
    ["Entretien", "Fonctionnement", 7],
    ["Investissement, total des équipements", "Investissement", 9],
    ["Équipement numérique", "Investissement", 8],
  ] as const) {
    const avant = nombre(`${feuille}!C${ligne}`);
    const apres = nombre(`${feuille}!D${ligne}`);
    const ecart = apres - avant;
    const reference = ligneDuGuide(libelle);
    expect(reference).toContain(`${euros(avant)} € (\`${feuille}!C${ligne}\`)`);
    expect(reference).toContain(`${euros(apres)} € (\`${feuille}!D${ligne}\`)`);
    expect(nombre(`${feuille}!E${ligne}`)).toBe(ecart);
    expect(reference).toContain(`${signe(ecart)} €`);
    const taux = `${feuille}!F${ligne}`;
    if (avant === 0) {
      expect(cellules.get(taux)).toStartWith("« n.a. » (formule");
      expect(reference).toContain("taux non calculable");
    } else {
      expect(nombre(taux)).toBeCloseTo(ecart / avant, 10);
      expect(reference).toContain(`${signe((100 * ecart) / avant)} %`);
    }
  }

  const capital = ligneDuGuide("Remboursement du capital");
  expect(capital).toContain(
    `${euros(nombre("Investissement!C10"))} € (\`Investissement!C10\`)`,
  );
  expect(capital).toContain(
    "À vérifier (`Investissement!D10`, vide) | À vérifier",
  );
  expect(cellules.has("Investissement!D10")).toBe(false);
  for (const cellule of ["E10", "F10", "D11", "E11", "F11"]) {
    expect(cellules.get(`Investissement!${cellule}`)).toStartWith(
      "« à vérifier » (formule",
    );
  }
});
