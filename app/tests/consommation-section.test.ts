// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { lignesConsommation } from "../src/components/admin/controls/consommation-section";
import type { ConsommationJetons } from "../src/lib/consommation/queries";
import { setLocale } from "../src/lib/i18n";

/**
 * Administration, Fournisseurs, « Consommation de jetons » (#69) : ce que l'administrateur lit, en
 * français, sans rien par personne.
 */

beforeAll(() => setLocale("fr"));
afterAll(() => setLocale("en"));

const nombre = (n: number) => n.toLocaleString("fr-FR");

const donnees = (plafond: number | null): ConsommationJetons => ({
  plafondJournalier: plafond,
  usageInconnu: "autoriser",
  jour: {
    executions: 12,
    inconnues: 1,
    jetonsEntree: 150_000,
    jetonsSortie: 20_000,
    personnes: 4,
    plusForte: 90_000,
    auPlafond: 1,
  },
  mois: {
    executions: 340,
    inconnues: 3,
    jetonsEntree: 2_000_000,
    jetonsSortie: 300_000,
  },
});

const valeur = (lignes: ReturnType<typeof lignesConsommation>, titre: string) =>
  lignes.find((ligne) => ligne.titre === titre)?.valeur;

describe("la consommation de jetons", () => {
  test("dit le plafond en vigueur, ou qu'il n'y en a pas", () => {
    expect(valeur(lignesConsommation(donnees(200_000)), "Plafond par personne")).toBe(
      `${nombre(200_000)} jetons sur 24 heures glissantes`,
    );
    expect(valeur(lignesConsommation(donnees(null)), "Plafond par personne")).toBe(
      "Aucun plafond",
    );
  });

  test("additionne l'entrée et la sortie, sur 24 heures et sur 30 jours", () => {
    const lignes = lignesConsommation(donnees(200_000));
    expect(valeur(lignes, "Ces 24 heures")).toBe(
      `${nombre(170_000)} jetons, 12 exécutions`,
    );
    expect(valeur(lignes, "Ces 30 jours")).toBe(
      `${nombre(2_300_000)} jetons, 340 exécutions`,
    );
  });

  test("montre la plus forte consommation et les personnes au plafond, sans nom", () => {
    expect(
      valeur(
        lignesConsommation(donnees(200_000)),
        "Plus forte consommation d'une personne",
      ),
    ).toBe(`${nombre(90_000)} jetons, 1 personne au plafond`);
    expect(
      valeur(
        lignesConsommation(donnees(null)),
        "Plus forte consommation d'une personne",
      ),
    ).toBe(`${nombre(90_000)} jetons`);
  });

  test("compte les exécutions sans mesure", () => {
    expect(
      valeur(
        lignesConsommation(donnees(null)),
        "Exécutions sans mesure, ces 30 jours",
      ),
    ).toBe("3");
  });
});
