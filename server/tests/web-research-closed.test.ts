// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade : la recherche sur le web public (Parallel, Exa, Firecrawl) est fermée par défaut.
 *
 * Ces fournisseurs sont hors de l'Union européenne. Sans `OPENBOT_WEB_RESEARCH_VENDORS`, aucun
 * n'est proposé à l'écran, aucun ne peut être ajouté, et l'édition personnelle n'ajoute plus
 * Parallel à son premier démarrage. Les autres connecteurs ne changent pas.
 */
import { describe, expect, test } from "bun:test";
import { setEdition } from "../src/edition";
import {
  CATALOGUE,
  offeredCatalogue,
  resolveServerUrl,
  WEB_RESEARCH_VENDORS,
} from "../src/plugins/catalogue";
import { ensurePersonalDefaultApps } from "../src/plugins/personal-defaults";

const RESEARCH_KEYS = [
  "parallel",
  "parallel-authenticated",
  "exa",
  "exa-authenticated",
  "firecrawl",
  "firecrawl-authenticated",
];

const keys = (environment: Record<string, string | undefined>) =>
  offeredCatalogue(environment).map((entry) => entry.key);

describe("le catalogue offert", () => {
  test("sans variable, aucun fournisseur de recherche web", () => {
    const offered = keys({});
    for (const key of RESEARCH_KEYS) expect(offered).not.toContain(key);
    // Le reste du catalogue est intact, SearXNG à part : il a sa propre variable, SEARXNG_URL (#41).
    // La messagerie aussi : elle a les siennes, MESSAGERIE_* (#5). Les collections Albert aussi :
    // elles attendent l'adresse et la clé des modèles, OPENAI_BASE_URL et OPENAI_API_KEY (#11).
    // Google Drive et Notion aussi : l'exploitant les nomme dans OPENBOT_CATALOGUE_APPS (#205).
    // L'agenda aussi : il attend AGENDA_CALDAV_URL (#1051). L'application « Données ouvertes » aussi :
    // l'exploitant nomme sa source dans OPENBOT_PUBLIC_SOURCES (#874). L'entrée du serveur MCP de
    // data.gouv.fr est retirée (#879). Légifrance aussi : son nom dans la même variable, et les clés
    // de PISTE (#1785).
    expect(offered).not.toContain("searxng");
    expect(offered).not.toContain("messagerie");
    expect(offered).not.toContain("agenda");
    expect(offered).not.toContain("albert");
    expect(offered).not.toContain("google-drive");
    expect(offered).not.toContain("notion");
    expect(offered).not.toContain("datagouv-mcp");
    expect(offered).not.toContain("donnees-ouvertes");
    expect(offered).not.toContain("legifrance");
    expect(offered.length).toBe(CATALOGUE.length - RESEARCH_KEYS.length - 8);
  });

  test("une variable vide n'ouvre rien", () => {
    expect(keys({ OPENBOT_WEB_RESEARCH_VENDORS: " , " })).toEqual(keys({}));
  });

  test("chaque fournisseur nommé est offert, avec et sans clé, et lui seul", () => {
    const offered = keys({ OPENBOT_WEB_RESEARCH_VENDORS: " Exa " });
    expect(offered).toContain("exa");
    expect(offered).toContain("exa-authenticated");
    expect(offered).not.toContain("parallel");
    expect(offered).not.toContain("firecrawl");
  });

  test("les trois fournisseurs sont ceux du catalogue", () => {
    const vendors = new Set(
      CATALOGUE.filter((entry) => RESEARCH_KEYS.includes(entry.key)).map(
        (entry) => entry.vendor.toLowerCase(),
      ),
    );
    expect([...vendors].sort()).toEqual([...WEB_RESEARCH_VENDORS].sort());
  });
});

describe("l'ajout d'un serveur", () => {
  test("une entrée fermée ne se résout pas, donc ne s'ajoute pas", () => {
    for (const key of RESEARCH_KEYS)
      expect(resolveServerUrl(key, undefined, {})).toBeNull();
  });

  test("une entrée ouverte se résout vers l'adresse épinglée", () => {
    expect(
      resolveServerUrl("parallel", undefined, {
        OPENBOT_WEB_RESEARCH_VENDORS: "parallel",
      })?.url,
    ).toBe("https://search.parallel.ai/mcp");
  });
});

describe("l'édition personnelle au premier démarrage", () => {
  test("n'ajoute pas Parallel et ne demande rien, tant qu'il n'est pas nommé", async () => {
    const before = process.env.OPENBOT_WEB_RESEARCH_VENDORS;
    delete process.env.OPENBOT_WEB_RESEARCH_VENDORS;
    const touched: string[] = [];
    setEdition("personal");
    try {
      const waiting = await ensurePersonalDefaultApps(
        {
          serverAddress: async (id) => {
            touched.push(`serverAddress:${id}`);
            return null;
          },
          addServer: async ({ key }) => {
            touched.push(`addServer:${key}`);
            return {};
          },
          refreshTools: async (id) => {
            touched.push(`refreshTools:${id}`);
            return { tools: 0 };
          },
        },
        { tools: async () => [] } as never,
        {
          added: async () => new Set(),
          remember: async (app) => {
            touched.push(`remember:${app}`);
          },
        },
      );
      expect(waiting).toEqual([]);
      expect(touched).toEqual([]);
    } finally {
      setEdition("team");
      if (before !== undefined)
        process.env.OPENBOT_WEB_RESEARCH_VENDORS = before;
    }
  });
});
