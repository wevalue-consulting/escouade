// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#205) : une ligne Notion déjà en base n'appelle pas Notion tant que l'exploitant ne l'a
 * pas nommé dans `OPENBOT_CATALOGUE_APPS`.
 *
 * Une telle ligne existe sur une instance qui s'en servait avant la version qui ferme Notion. Elle
 * reste affichée, mais l'appel d'un de ses outils est refusé avant le coffre, la règle et la
 * validation, et la relecture de ses outils est refusée avant tout appel réseau. Google Drive passe
 * par les mêmes portes ; la phrase de chacun est tenue par
 * `applications-ouvertes-par-l-exploitant.test.ts`.
 *
 * #996 : une ligne ajoutée par adresse sur l'hôte de Notion, avant que l'ajout par adresse ne le
 * refuse, n'a pas d'entrée au catalogue. Elle est fermée de la même façon, à l'appel comme à la
 * relecture.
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
import { CATALOGUE_APPS_VARIABLE } from "../src/plugins/catalogue";
import { PluginRefusedError } from "../src/plugins/plugin-store/model";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const auditStore = createAuditStore(database);
const prefix = `applications-ouvertes-${randomUUID()}`;
const BOT = `${prefix}-bot`;
const ACTOR = `${prefix}-person`;
const APP = "notion";
const TOOL = "notion-search";
// #996 : la même adresse, ajoutée à la main avant la règle, sous un autre nom.
const CUSTOM = `${prefix}-notion-par-adresse`;
const CLOSED =
  "Notion est fermé sur ce déploiement : l'exploitant ne l'a pas nommé dans OPENBOT_CATALOGUE_APPS. Rien n'a été envoyé.";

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
    return { text: "pages", isError: false };
  },
});

const before = process.env[CATALOGUE_APPS_VARIABLE];
function restore() {
  if (before === undefined) delete process.env[CATALOGUE_APPS_VARIABLE];
  else process.env[CATALOGUE_APPS_VARIABLE] = before;
}

beforeAll(async () => {
  await database.delete(mcpServers).where(eq(mcpServers.id, APP));
  await database.insert(mcpServers).values({
    id: APP,
    title: "Notion",
    vendor: "Notion",
    url: "https://mcp.notion.com/mcp",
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
    .insert(agents)
    .values({ id: BOT, name: BOT, type: "built_in", configuration: {} });
  await database
    .insert(pluginGrants)
    .values({ kind: "mcp", ref: `${APP}/${TOOL}`, agentId: BOT });
  await database.insert(mcpServers).values({
    id: CUSTOM,
    title: "Notion (ancien)",
    vendor: "Notion",
    url: "https://mcp.notion.com/mcp",
    provenance: "custom",
  });
  await database.insert(mcpTools).values({
    serverId: CUSTOM,
    name: TOOL,
    vendorName: TOOL,
    inputSchema: {},
    effect: "read",
  });
  await database
    .insert(pluginGrants)
    .values({ kind: "mcp", ref: `${CUSTOM}/${TOOL}`, agentId: BOT });
});

afterEach(() => {
  restore();
  vendorCalls.length = 0;
});

afterAll(async () => {
  await database.delete(mcpServers).where(eq(mcpServers.id, APP));
  await database.delete(mcpServers).where(eq(mcpServers.id, CUSTOM));
  await database.delete(agents).where(eq(agents.id, BOT));
  await database.$client.close();
});

const call = (server: string = APP) =>
  plugins.callTool({
    ref: `${server}/${TOOL}`,
    args: { query: "procédures" },
    botId: BOT,
    actorId: ACTOR,
  });

async function refusals(server: string = APP): Promise<(string | undefined)[]> {
  const rows = await database
    .select()
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, "mcp.call_rejected"),
        sql`${auditEvents.payload} ->> 'bot' = ${BOT}`,
        sql`${auditEvents.payload} ->> 'server' = ${server}`,
      ),
    );
  return rows.map((row) => (row.payload as { refusal?: string }).refusal);
}

describe("l'appel d'un outil", () => {
  test("fermé : refusé avec la phrase, noté au registre, et rien ne part chez Notion", async () => {
    delete process.env[CATALOGUE_APPS_VARIABLE];
    const error = await call().then(
      () => null,
      (error: unknown) => error,
    );
    expect(error).toBeInstanceOf(PluginRefusedError);
    expect((error as Error).message).toBe(CLOSED);
    expect(vendorCalls).toEqual([]);
    expect(await refusals()).toEqual(["vendor_closed"]);
  });

  test("nommé par l'exploitant : la porte ne refuse plus, l'appel va jusqu'au compte de la personne", async () => {
    process.env[CATALOGUE_APPS_VARIABLE] = "notion";
    const error = await call().then(
      () => null,
      (error: unknown) => error,
    );
    // La personne n'a pas connecté son compte : refusé plus loin, pas par la porte de l'exploitant.
    expect(String((error as Error | null)?.message)).not.toContain(
      CATALOGUE_APPS_VARIABLE,
    );
    expect(await refusals()).toEqual(["vendor_closed"]);
  });
});

describe("une ligne ajoutée par adresse sur l'hôte de Notion (#996)", () => {
  test("fermé : l'appel est refusé avec la phrase de Notion, noté au registre, et rien ne part", async () => {
    delete process.env[CATALOGUE_APPS_VARIABLE];
    const error = await call(CUSTOM).then(
      () => null,
      (error: unknown) => error,
    );
    expect(error).toBeInstanceOf(PluginRefusedError);
    expect((error as Error).message).toBe(CLOSED);
    expect(vendorCalls).toEqual([]);
    expect(await refusals(CUSTOM)).toEqual(["vendor_closed"]);
  });

  test("fermé : la relecture ne part pas non plus, et l'administrateur lit la phrase", async () => {
    delete process.env[CATALOGUE_APPS_VARIABLE];
    const asked: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL | Request) => {
      asked.push(String(url instanceof Request ? url.url : url));
      throw new Error("aucun appel réseau n'était attendu");
    }) as unknown as typeof fetch;
    try {
      await plugins.refreshTools(CUSTOM, ACTOR);
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(asked).toEqual([]);
    const [server] = await database
      .select({ lastError: mcpServers.lastError })
      .from(mcpServers)
      .where(eq(mcpServers.id, CUSTOM));
    expect(server?.lastError).toBe(CLOSED);
  });
});

describe("la relecture de ses outils", () => {
  async function refreshNoting(): Promise<string[]> {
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
    return asked;
  }

  test("fermée : rien ne part sur le réseau, l'administrateur lit la phrase, les outils restent", async () => {
    delete process.env[CATALOGUE_APPS_VARIABLE];
    expect(await refreshNoting()).toEqual([]);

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
