// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#873, spec 29 §7) : une ligne du serveur MCP de data.gouv.fr déjà en base n'appelle pas
 * data.gouv.fr tant que l'exploitant n'a pas nommé `donnees-ouvertes` dans `OPENBOT_PUBLIC_SOURCES`.
 *
 * L'appel d'un de ses outils est refusé avant le coffre, la règle et la validation, et noté au
 * registre ; la relecture de ses outils est refusée avant tout appel réseau. Ouverte, une recherche
 * part vers l'adresse épinglée, classée en lecture (donc sans carte de validation) alors que le serveur
 * n'a rien dit de son effet, et le registre ne garde pas les mots cherchés. La phrase et le classement
 * de chaque outil sont tenus par `donnees-ouvertes-serveur-mcp.test.ts`.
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
import { and, eq, sql } from "drizzle-orm";
import { createAuditStore } from "../src/audit";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agents,
  auditEvents,
  mcpServers,
  mcpTools,
  pluginGrants,
} from "../src/db/schema";
import { PUBLIC_SOURCES_VARIABLE } from "../src/plugins/catalogue";
import { PluginRefusedError } from "../src/plugins/plugin-store/model";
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
const CLOSED =
  "data.gouv.fr (serveur MCP) est fermé sur ce déploiement : l'exploitant n'a pas nommé « donnees-ouvertes » dans OPENBOT_PUBLIC_SOURCES. Rien n'a été envoyé.";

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

beforeAll(async () => {
  await database.delete(mcpServers).where(eq(mcpServers.id, APP));
  await database.insert(mcpServers).values({
    id: APP,
    title: "data.gouv.fr (serveur MCP)",
    vendor: "data.gouv.fr",
    // Une autre adresse que celle du catalogue : l'appel part quand même vers l'adresse épinglée.
    url: "https://ailleurs.example/mcp",
    provenance: "first-party",
  });
  await database.insert(mcpTools).values({
    serverId: APP,
    name: TOOL,
    vendorName: TOOL,
    inputSchema: {},
    effect: null,
  });
  await database
    .insert(agents)
    .values({ id: BOT, name: BOT, type: "built_in", configuration: {} });
  await database
    .insert(pluginGrants)
    .values({ kind: "mcp", ref: `${APP}/${TOOL}`, agentId: BOT });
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

async function trail(eventType: string) {
  return database
    .select()
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, eventType),
        sql`${auditEvents.payload} ->> 'bot' = ${BOT}`,
      ),
    );
}

describe("l'appel d'un outil", () => {
  test("fermé : refusé avec la phrase, noté au registre, et rien ne part chez data.gouv.fr", async () => {
    delete process.env[PUBLIC_SOURCES_VARIABLE];
    const error = await call().then(
      () => null,
      (error: unknown) => error,
    );
    expect(error).toBeInstanceOf(PluginRefusedError);
    expect((error as Error).message).toBe(CLOSED);
    expect(vendorCalls).toEqual([]);
    const refusals = (await trail("mcp.call_rejected")).map(
      (row) => (row.payload as { refusal?: string }).refusal,
    );
    expect(refusals).toEqual(["vendor_closed"]);
  });

  test("ouvert : la recherche part vers l'adresse épinglée du catalogue, pas celle de la ligne, en lecture, et le registre ne garde pas les mots", async () => {
    process.env[PUBLIC_SOURCES_VARIABLE] = "donnees-ouvertes";
    const result = await call();
    expect(result.text).toContain("Jeux trouvés : 3");
    expect(vendorCalls).toEqual(["https://mcp.data.gouv.fr/mcp"]);

    const succeeded = await trail("mcp.call_succeeded");
    expect(succeeded.length).toBe(1);
    const [row] = succeeded;
    expect(row?.targetId).toBe(`${APP}/${TOOL}`);
    expect(row?.payload).toMatchObject({ effect: "read" });
    expect(JSON.stringify(row)).not.toContain(MOTS);
  });
});

describe("la relecture de ses outils", () => {
  test("fermée : rien ne part sur le réseau, l'administrateur lit la phrase, les outils restent", async () => {
    delete process.env[PUBLIC_SOURCES_VARIABLE];
    const asked: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL | Request) => {
      asked.push(String(url instanceof Request ? url.url : url));
      throw new Error("aucun appel réseau n'était attendu");
    }) as unknown as typeof fetch;
    try {
      await plugins.refreshTools(APP, ACTOR);
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(asked).toEqual([]);

    const [server] = await database
      .select({ lastError: mcpServers.lastError })
      .from(mcpServers)
      .where(eq(mcpServers.id, APP));
    expect(server?.lastError).toBe(CLOSED);

    const tools = await database
      .select({ name: mcpTools.name })
      .from(mcpTools)
      .where(eq(mcpTools.serverId, APP));
    expect(tools.map((tool) => tool.name)).toEqual([TOOL]);
  });
});
