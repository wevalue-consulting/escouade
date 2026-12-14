// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#879, spec 29 question 8) : l'entrée du serveur MCP officiel de data.gouv.fr (#873) est
 * retirée du catalogue. L'application « Données ouvertes » (#874) est le seul chemin vers ces données,
 * derrière le même interrupteur : `donnees-ouvertes` dans `OPENBOT_PUBLIC_SOURCES`.
 *
 * Ce fichier tient l'entrée retirée, et la porte des sources publiques, que tenait l'entrée retirée,
 * pour l'entrée qui reste : fermée sans la variable, ni ouverte par un nom voisin ou une autre
 * variable, une ligne fermée refusée avec la phrase qui nomme la source, et la variable n'ouvre
 * qu'elle. Une ligne du serveur retiré restée en base : `donnees-ouvertes-serveur-mcp.integration.test.ts`.
 *
 * L'environnement d'un déploiement est celui que l'exploitant a écrit, après
 * `applySovereignDefaults`, comme dans `applications-ouvertes-par-l-exploitant.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import {
  type CatalogueEntry,
  catalogueEntry,
  catalogueOffered,
  closedEntryRefusal,
  offeredCatalogue,
  PUBLIC_SOURCES,
  PUBLIC_SOURCES_VARIABLE,
  publicSourceRefusal,
  resolveServerUrl,
} from "../src/plugins/catalogue";
import { applySovereignDefaults } from "../src/sovereign-defaults";

/** L'entrée qui reste, l'application « Données ouvertes ». */
const KEY = "donnees-ouvertes";
/** L'entrée retirée par #879. */
const RETIREE = "datagouv-mcp";

const FERMEE =
  "Données ouvertes est fermé sur ce déploiement : l'exploitant n'a pas nommé « donnees-ouvertes » dans OPENBOT_PUBLIC_SOURCES. Rien n'a été envoyé.";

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

const offerte = (written: Record<string, string> = {}, key = KEY) =>
  offeredCatalogue(deployment(written)).some((entry) => entry.key === key);

describe("l'entrée du serveur MCP officiel est retirée (#879)", () => {
  test("elle n'est plus au catalogue, ni parmi les sources publiques", () => {
    expect(catalogueEntry(RETIREE)).toBeNull();
    expect(PUBLIC_SOURCES.has(RETIREE)).toBe(false);
    expect([...PUBLIC_SOURCES.entries()]).toEqual([[KEY, "donnees-ouvertes"]]);
    // Toute entrée qu'ouvre une source publique est dans le catalogue.
    for (const key of PUBLIC_SOURCES.keys())
      expect(catalogueEntry(key)).not.toBeNull();
  });

  test("la source ouverte ne l'offre pas", () => {
    expect(
      offerte({ OPENBOT_PUBLIC_SOURCES: "donnees-ouvertes" }, RETIREE),
    ).toBe(false);
    expect(
      publicSourceRefusal(catalogueEntry(RETIREE), deployment()),
    ).toBeNull();
  });
});

describe("la porte des sources publiques, fermée sans la variable", () => {
  test("sans variable : ni offerte, ni ajoutable", () => {
    const environment = deployment();
    expect(PUBLIC_SOURCES_VARIABLE).toBe("OPENBOT_PUBLIC_SOURCES");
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

describe("la porte des sources publiques, ouverte par l'exploitant", () => {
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
    ).toBe("builtin://donnees-ouvertes");
  });

  test("aucun refus : ni porte des sources publiques, ni entrée fermée", () => {
    const environment = deployment({
      OPENBOT_PUBLIC_SOURCES: "donnees-ouvertes",
    });
    expect(publicSourceRefusal(entree(), environment)).toBeNull();
    expect(closedEntryRefusal(entree(), environment)).toBeNull();
  });

  test("la variable n'ouvre que l'application « Données ouvertes »", () => {
    const sans = offeredCatalogue(deployment()).map((entry) => entry.key);
    const avec = offeredCatalogue(
      deployment({ OPENBOT_PUBLIC_SOURCES: "donnees-ouvertes" }),
    ).map((entry) => entry.key);
    expect(avec.filter((key) => !sans.includes(key))).toEqual([KEY]);
  });
});
