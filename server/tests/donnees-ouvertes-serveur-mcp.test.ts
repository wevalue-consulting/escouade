// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#873, spec 29 §7) : l'entrée revue du serveur MCP officiel de data.gouv.fr.
 *
 * Fermée tant que l'exploitant ne nomme pas `donnees-ouvertes` dans `OPENBOT_PUBLIC_SOURCES` : ni
 * offerte, ni ajoutable, et une ligne déjà en base est refusée avec une phrase qui nomme la source
 * et la variable (le chemin réel de l'appel : `donnees-ouvertes-serveur-mcp.integration.test.ts`).
 * Ouverte, elle s'ajoute à l'adresse épinglée, et ses dix outils relus sont des lectures : aucune
 * carte de validation, même sous la Vigilance renforcée. Un outil que l'instance hébergée ajouterait
 * reste une écriture, quoi qu'elle en dise.
 *
 * L'environnement d'un déploiement est celui que l'exploitant a écrit, après
 * `applySovereignDefaults`, comme dans `applications-ouvertes-par-l-exploitant.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import {
  type CatalogueEntry,
  catalogueEntry,
  catalogueOffered,
  classifyTool,
  closedEntryRefusal,
  offeredCatalogue,
  PUBLIC_SOURCES,
  PUBLIC_SOURCES_VARIABLE,
  publicSourceRefusal,
  resolveServerUrl,
} from "../src/plugins/catalogue";
import { applySovereignDefaults } from "../src/sovereign-defaults";

const KEY = "datagouv-mcp";

/** Les dix outils de datagouv-mcp à la v1.0.3, relus dans son code (spec 29 §7). */
const OUTILS_RELUS = [
  "search_datasets",
  "search_organizations",
  "get_dataset_info",
  "list_dataset_resources",
  "get_resource_info",
  "query_resource_data",
  "search_dataservices",
  "get_dataservice_info",
  "get_dataservice_openapi_spec",
  "get_metrics",
];

const FERMEE =
  "data.gouv.fr (serveur MCP) est fermé sur ce déploiement : l'exploitant n'a pas nommé « donnees-ouvertes » dans OPENBOT_PUBLIC_SOURCES. Rien n'a été envoyé.";

/** L'environnement d'un déploiement où l'exploitant a écrit `written`, après les défauts. */
function deployment(
  written: Record<string, string> = {},
): Record<string, string | undefined> {
  const environment: Record<string, string | undefined> = { ...written };
  applySovereignDefaults(environment);
  return environment;
}

function entree(): CatalogueEntry {
  const entry = catalogueEntry(KEY);
  if (!entry) throw new Error(`${KEY} n'est pas dans le catalogue`);
  return entry;
}

const offerte = (written: Record<string, string> = {}) =>
  offeredCatalogue(deployment(written)).some((entry) => entry.key === KEY);

describe("l'entrée", () => {
  test("le serveur hébergé par l'équipe de data.gouv.fr, sans clé, sans outil d'écriture", () => {
    const entry = entree();
    expect(entry.host).toBe("https://mcp.data.gouv.fr");
    expect(entry.path).toBe("/mcp");
    expect(entry.auth).toEqual({ kind: "none" });
    expect(entry.transport).toBeUndefined();
    expect(entry.writeTools).toEqual([]);
    expect([...(entry.readTools ?? [])].sort()).toEqual(
      [...OUTILS_RELUS].sort(),
    );
  });

  test("la source qui l'ouvre est « donnees-ouvertes », par OPENBOT_PUBLIC_SOURCES", () => {
    expect(PUBLIC_SOURCES_VARIABLE).toBe("OPENBOT_PUBLIC_SOURCES");
    expect(PUBLIC_SOURCES.get(KEY)).toBe("donnees-ouvertes");
    // Toute entrée qu'ouvre une source publique est dans le catalogue.
    for (const key of PUBLIC_SOURCES.keys())
      expect(catalogueEntry(key)).not.toBeNull();
  });
});

describe("fermée sans la variable", () => {
  test("sans variable : ni offerte, ni ajoutable", () => {
    const environment = deployment();
    expect(catalogueOffered(entree(), environment)).toBe(false);
    expect(offerte()).toBe(false);
    expect(resolveServerUrl(KEY, undefined, environment)).toBeNull();
  });

  test("une variable vide, des espaces, ou un nom voisin n'ouvrent rien", () => {
    for (const value of [
      "",
      " , ",
      "datagouv",
      "datagouv-mcp",
      "donnees_ouvertes",
      "données-ouvertes",
      "donnees ouvertes",
      "legifrance",
    ])
      expect({
        value,
        offerte: offerte({ OPENBOT_PUBLIC_SOURCES: value }),
      }).toEqual({ value, offerte: false });
  });

  test("les autres variables d'ouverture ne l'ouvrent pas", () => {
    expect(
      offerte({
        OPENBOT_CATALOGUE_APPS: "datagouv-mcp,donnees-ouvertes",
        OPENBOT_WEB_RESEARCH_VENDORS: "data.gouv.fr,donnees-ouvertes",
      }),
    ).toBe(false);
  });

  test("une ligne déjà en base : l'administrateur et le modèle lisent la phrase qui nomme la source", () => {
    const environment = deployment();
    expect(closedEntryRefusal(entree(), environment, "model")).toBe(FERMEE);
    expect(closedEntryRefusal(entree(), environment, "admin")).toBe(FERMEE);
    expect(publicSourceRefusal(entree(), environment)).toBe(FERMEE);
  });

  test("la porte des sources publiques ne dit rien des autres entrées", () => {
    const environment = deployment();
    for (const key of ["notion", "exa", "searxng", "grist"])
      expect(publicSourceRefusal(catalogueEntry(key), environment)).toBeNull();
    expect(publicSourceRefusal(null, environment)).toBeNull();
  });
});

describe("ouverte par l'exploitant", () => {
  test("nommée, casse et espaces libres, parmi d'autres sources : offerte", () => {
    for (const value of [
      "donnees-ouvertes",
      " Donnees-Ouvertes ",
      "legifrance, donnees-ouvertes",
    ])
      expect({
        value,
        offerte: offerte({ OPENBOT_PUBLIC_SOURCES: value }),
      }).toEqual({ value, offerte: true });
  });

  test("elle s'ajoute à l'adresse épinglée du catalogue, jamais à celle de l'appelant", () => {
    const environment = deployment({
      OPENBOT_PUBLIC_SOURCES: "donnees-ouvertes",
    });
    expect(
      resolveServerUrl(KEY, "https://evil.example", environment)?.url,
    ).toBe("https://mcp.data.gouv.fr/mcp");
  });

  test("aucun refus : ni porte des sources publiques, ni entrée fermée", () => {
    const environment = deployment({
      OPENBOT_PUBLIC_SOURCES: "donnees-ouvertes",
    });
    expect(publicSourceRefusal(entree(), environment)).toBeNull();
    expect(closedEntryRefusal(entree(), environment)).toBeNull();
  });

  test("la variable n'ouvre rien d'autre", () => {
    const sans = offeredCatalogue(deployment()).map((entry) => entry.key);
    const avec = offeredCatalogue(
      deployment({ OPENBOT_PUBLIC_SOURCES: "donnees-ouvertes" }),
    ).map((entry) => entry.key);
    // L'entrée du serveur MCP officiel, et l'application « Données ouvertes » (#874) : un seul
    // interrupteur pour les deux voies vers les mêmes données.
    expect(avec.filter((key) => !sans.includes(key)).sort()).toEqual([
      KEY,
      "donnees-ouvertes",
    ]);
  });
});

describe("le classement de ses outils", () => {
  test("les dix outils relus sont des lectures", () => {
    for (const tool of OUTILS_RELUS)
      expect({ tool, effet: classifyTool(entree(), tool, true) }).toEqual({
        tool,
        effet: "read",
      });
  });

  test("un outil que l'instance ajouterait est une écriture, même s'il se dit en lecture", () => {
    // Le serveur hébergé marque ses outils `readOnlyHint` ; ce qu'il annonce de lui-même n'est pas cru.
    expect(classifyTool(entree(), "delete_dataset", true)).toBe("write");
    expect(classifyTool(entree(), "query_resource_data_v2", true, "read")).toBe(
      "write",
    );
  });

  test("un nom que le serveur n'a pas annoncé est une écriture, même relu", () => {
    expect(classifyTool(entree(), "search_datasets", false)).toBe("write");
  });
});
