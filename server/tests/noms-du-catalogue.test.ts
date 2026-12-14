// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1390) : le fil, le journal et les cartes nomment une application du catalogue comme
 * l'administration, par le `title` de son entrée. Le navigateur ne lit pas le catalogue : il en lit la
 * copie, `shared/noms-du-catalogue.ts`. Ce test tient la copie à jour. Une entrée retirée du
 * catalogue y garde son nom, pour les appels que les conversations ont gardés (`NOMS_RETIRES`, #879).
 */
import { describe, expect, test } from "bun:test";
import {
  NOMS_DU_CATALOGUE,
  NOMS_RETIRES,
} from "@openbot/shared/noms-du-catalogue";
import { connectorName, readToolName } from "@openbot/shared/tool-name";
import { CATALOGUE } from "../src/plugins/catalogue";

describe("les noms du catalogue, dans le fil", () => {
  test("chaque entrée du catalogue a son nom, le même, et aucun nom n'est en trop", () => {
    const presents = new Map(
      [...NOMS_DU_CATALOGUE].filter(([key]) => !NOMS_RETIRES.has(key)),
    );
    expect(new Map(CATALOGUE.map((entry) => [entry.key, entry.title]))).toEqual(
      presents,
    );
  });

  test("une entrée retirée n'est plus au catalogue, et garde son nom pour les fils (#879)", () => {
    const cles = new Set(CATALOGUE.map((entry) => entry.key));
    for (const key of NOMS_RETIRES.keys()) {
      expect({ key, auCatalogue: cles.has(key) }).toEqual({
        key,
        auCatalogue: false,
      });
      expect(NOMS_DU_CATALOGUE.has(key)).toBe(true);
    }
  });

  test("le fil dit le nom de l'administration, jamais la clé mise en mots", () => {
    for (const entry of CATALOGUE) {
      expect(connectorName(entry.key)).toBe(entry.title);
      if (entry.key !== "routines")
        expect(connectorName(entry.key, "fr")).toBe(entry.title);
    }
    expect(connectorName("donnees-ouvertes", "fr")).toBe("Données ouvertes");
    expect(connectorName("datagouv-mcp", "fr")).toBe(
      "data.gouv.fr (serveur MCP)",
    );
  });

  test("l'application du produit garde son nom français, celui de la navigation (#196)", () => {
    expect(connectorName("routines", "fr")).toBe("Tâches programmées");
    expect(connectorName("routines")).toBe("Routines");
  });

  test("la ligne d'un appel nomme l'application, et une clé hors du catalogue reste la clé", () => {
    expect(
      readToolName("mcp__donnees-ouvertes__query_table", false, "fr"),
    ).toMatchObject({ detail: "Données ouvertes" });
    expect(readToolName("mcp__datagouv-mcp__get_metrics")).toMatchObject({
      detail: "data.gouv.fr (serveur MCP)",
    });
    expect(readToolName("mcp__mon-serveur__get_metrics")).toMatchObject({
      detail: "mon-serveur",
    });
    expect(connectorName("mon-serveur")).toBe("Mon Serveur");
  });
});
