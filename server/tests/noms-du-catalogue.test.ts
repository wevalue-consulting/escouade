// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1390) : le fil, le journal et les cartes nomment une application du catalogue comme
 * l'administration, par le `title` de son entrée. Le navigateur ne lit pas le catalogue : il en lit la
 * copie, `shared/noms-du-catalogue.ts`. Ce test tient la copie à jour.
 */
import { describe, expect, test } from "bun:test";
import { NOMS_DU_CATALOGUE } from "@openbot/shared/noms-du-catalogue";
import { connectorName, readToolName } from "@openbot/shared/tool-name";
import { CATALOGUE } from "../src/plugins/catalogue";

describe("les noms du catalogue, dans le fil", () => {
  test("chaque entrée du catalogue a son nom, le même, et aucun nom n'est en trop", () => {
    expect(new Map(CATALOGUE.map((entry) => [entry.key, entry.title]))).toEqual(
      new Map(NOMS_DU_CATALOGUE),
    );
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
