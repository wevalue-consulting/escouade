// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#879, spec 29 question 8) : l'entrée du serveur MCP officiel de data.gouv.fr (#873) est
 * retirée du catalogue ; l'application « Données ouvertes » (#874) est le seul chemin vers ces données.
 *
 * Une instance qui avait ajouté ce serveur garde sa ligne (`first-party`, `datagouv-mcp`), ses outils
 * et leurs accords. Ce fichier tient ce que devient cette ligne après la mise à jour : l'appel d'un de
 * ses outils est refusé sans rien envoyer, même source ouverte ; la relecture de ses outils n'envoie
 * rien ; le collègue IA qui en tenait les outils démarre encore, l'outil toujours dans sa liste ;
 * l'écran des applications la liste encore ; et l'administrateur la retire, avec ses outils et leurs
 * accords.
 *
 * Chemins réels : le vrai magasin de connecteurs et la vraie table d'audit. Seul le fournisseur est
 * remplacé, par une fonction qui note chaque appel.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createAuditStore } from "../src/audit";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import { agents, mcpServers, mcpTools, pluginGrants } from "../src/db/schema";
import {
  catalogueEntry,
  PUBLIC_SOURCES_VARIABLE,
} from "../src/plugins/catalogue";
import { CatalogueEntryUnknownError } from "../src/plugins/plugin-store/model";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const auditStore = createAuditStore(database);
const prefix = `donnees-ouvertes-${randomUUID()}`;
const BOT = `${prefix}-bot`;
const ACTOR = `${prefix}-person`;
const APP = "datagouv-mcp";
const TOOL = "search_datasets";
const MOTS = "subventions versées aux associations";
const REFUS = "datagouv-mcp is not a server this deployment will connect to.";

const vendorCalls: string[] = [];
const plugins = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore,
  credentials: createCredentialStore(database),
  encryptionKey: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
  callVendor: async (target) => {
    vendorCalls.push(target.url);
    return { text: "Jeux trouvés : 3", isError: false };
  },
});

const before = process.env[PUBLIC_SOURCES_VARIABLE];
function restore() {
  if (before === undefined) delete process.env[PUBLIC_SOURCES_VARIABLE];
  else process.env[PUBLIC_SOURCES_VARIABLE] = before;
}

/** La ligne telle que l'a laissée une instance qui avait ajouté le serveur avant #879. */
async function ligneRestee() {
  await database.delete(mcpServers).where(eq(mcpServers.id, APP));
  await database.insert(mcpServers).values({
    id: APP,
    title: "data.gouv.fr (serveur MCP)",
    vendor: "data.gouv.fr",
    url: "https://mcp.data.gouv.fr/mcp",
    provenance: "first-party",
  });
  await database.insert(mcpTools).values({
    serverId: APP,
    name: TOOL,
    vendorName: TOOL,
    inputSchema: {},
    effect: "read",
  });
  await database
    .insert(pluginGrants)
    .values({ kind: "mcp", ref: `${APP}/${TOOL}`, agentId: BOT });
}

beforeAll(async () => {
  await database
    .insert(agents)
    .values({ id: BOT, name: BOT, type: "built_in", configuration: {} });
  await ligneRestee();
});

afterEach(() => {
  restore();
  vendorCalls.length = 0;
});

afterAll(async () => {
  await database.delete(mcpServers).where(eq(mcpServers.id, APP));
  await database.delete(agents).where(eq(agents.id, BOT));
  await database.$client.close();
});

const call = () =>
  plugins.callTool({
    ref: `${APP}/${TOOL}`,
    args: { query: MOTS },
    botId: BOT,
    actorId: ACTOR,
  });

const echec = <T>(promise: Promise<T>) =>
  promise.then(
    () => null,
    (error: unknown) => error,
  );

describe("une ligne du serveur MCP de data.gouv.fr restée en base", () => {
  test("l'entrée n'est plus au catalogue", () => {
    expect(catalogueEntry(APP)).toBeNull();
  });

  test("l'appel d'un outil est refusé, source ouverte ou non, et rien ne part chez data.gouv.fr", async () => {
    for (const ouverte of [false, true]) {
      if (ouverte) process.env[PUBLIC_SOURCES_VARIABLE] = "donnees-ouvertes";
      else delete process.env[PUBLIC_SOURCES_VARIABLE];
      const error = await echec(call());
      expect(error).toBeInstanceOf(CatalogueEntryUnknownError);
      expect((error as Error).message).toBe(REFUS);
    }
    expect(vendorCalls).toEqual([]);
  });

  test("la relecture de ses outils n'envoie rien", async () => {
    process.env[PUBLIC_SOURCES_VARIABLE] = "donnees-ouvertes";
    const asked: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL | Request) => {
      asked.push(String(url instanceof Request ? url.url : url));
      throw new Error("aucun appel réseau n'était attendu");
    }) as unknown as typeof fetch;
    let error: unknown;
    try {
      error = await echec(plugins.refreshTools(APP, ACTOR));
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(error).toBeInstanceOf(CatalogueEntryUnknownError);
    expect(asked).toEqual([]);
    expect(vendorCalls).toEqual([]);
  });

  test("le collègue IA qui en tenait les outils démarre encore : l'outil reste dans sa liste jusqu'au retrait, et son appel est refusé", async () => {
    const { tools } = await plugins.listForAgent(BOT);
    expect(tools.map((tool) => tool.ref)).toEqual([`${APP}/${TOOL}`]);
  });

  test("l'écran des applications la liste encore, puis l'administrateur la retire, avec ses outils et leurs accords", async () => {
    const ligne = (await plugins.listServers()).find(
      (server) => server.id === APP,
    );
    expect(ligne).toMatchObject({
      title: "data.gouv.fr (serveur MCP)",
      provenance: "first-party",
    });
    // Ce que la route de retrait lit avant de retirer (`DELETE /servers/:id`) répond encore.
    expect(await plugins.serverAddress(APP)).toMatchObject({
      accountMode: null,
    });
    await plugins.removeServer(APP, "admin@example.test");
    const restants = {
      lignes: await database
        .select()
        .from(mcpServers)
        .where(eq(mcpServers.id, APP)),
      outils: await database
        .select()
        .from(mcpTools)
        .where(eq(mcpTools.serverId, APP)),
      accords: await database
        .select()
        .from(pluginGrants)
        .where(eq(pluginGrants.ref, `${APP}/${TOOL}`)),
    };
    expect(restants).toEqual({ lignes: [], outils: [], accords: [] });
    expect(vendorCalls).toEqual([]);
  });
});
