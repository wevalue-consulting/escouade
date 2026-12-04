// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade : la recherche par SearXNG passe par le chemin de tout connecteur (#41).
 *
 * Chemins réels : le vrai magasin de connecteurs, le vrai transport `searxng` et la vraie table
 * d'audit. Seul `fetch` est remplacé, par une fonction qui note chaque appel.
 *
 * - Fermé (sans `SEARXNG_URL`) : l'appel d'un outil déjà en base est refusé avant le coffre, noté
 *   au registre (`vendor_closed`), et rien ne part.
 * - Ouvert : l'appel part à l'adresse de `SEARXNG_URL` et à elle seule, même quand la ligne en base
 *   nomme une autre adresse, sans donnée d'identité, et le registre le note comme tout appel.
 *   L'adresse en base est écartée deux fois : le magasin donne au transport l'hôte fixe du catalogue
 *   (`builtin://searxng`, `effectiveUrl`), et le transport ne lit même pas celle-là (test unitaire
 *   « un seul hôte », `searxng.test.ts`).
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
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
import { PluginRefusedError } from "../src/plugins/plugin-store/model";
import { listTools, resetSearchBudget } from "../src/plugins/searxng";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const auditStore = createAuditStore(database);
const prefix = `searxng-${randomUUID()}`;
const BOT = `${prefix}-bot`;
const ACTOR = `${prefix}-person`;
const THREAD = `${prefix}-thread`;
const APP = "searxng";
const TOOL = "web_search";
const ENDPOINT = "http://searxng.test:8080/search";

const plugins = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore,
  credentials: createCredentialStore(database),
  encryptionKey: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
});

type Sent = { url: string; init: RequestInit };
const sent: Sent[] = [];
const realFetch = globalThis.fetch;
const before = process.env.SEARXNG_URL;

beforeAll(async () => {
  await database.delete(mcpServers).where(eq(mcpServers.id, APP));
  await database.insert(mcpServers).values({
    id: APP,
    title: "SearXNG",
    vendor: "SearXNG",
    url: "builtin://searxng",
    provenance: "first-party",
  });
  const [tool] = await listTools();
  await database.insert(mcpTools).values({
    serverId: APP,
    name: TOOL,
    vendorName: TOOL,
    inputSchema: tool?.inputSchema ?? {},
    effect: "read",
  });
  await database
    .insert(agents)
    .values({ id: BOT, name: BOT, type: "built_in", configuration: {} });
  await database
    .insert(pluginGrants)
    .values({ kind: "mcp", ref: `${APP}/${TOOL}`, agentId: BOT });
});

beforeEach(() => {
  resetSearchBudget();
  globalThis.fetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    sent.push({
      url: String(input instanceof Request ? input.url : input),
      init: init ?? {},
    });
    return new Response(
      JSON.stringify({
        results: [
          {
            url: "https://www.economie.gouv.fr/daj/marches-publics",
            title: "Marchés publics",
            content: "La commande publique.",
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as unknown as typeof fetch;
});

afterEach(async () => {
  globalThis.fetch = realFetch;
  sent.length = 0;
  if (before === undefined) delete process.env.SEARXNG_URL;
  else process.env.SEARXNG_URL = before;
  await database
    .update(mcpServers)
    .set({ url: "builtin://searxng" })
    .where(eq(mcpServers.id, APP));
});

afterAll(async () => {
  await database.delete(mcpServers).where(eq(mcpServers.id, APP));
  await database.delete(agents).where(eq(agents.id, BOT));
  await database.$client.close();
});

const call = () =>
  plugins.callTool({
    ref: `${APP}/${TOOL}`,
    args: { query: "marchés publics", language: "fr" },
    botId: BOT,
    actorId: ACTOR,
    threadId: THREAD,
  });

const auditRows = (eventType: string) =>
  database
    .select()
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, eventType),
        sql`${auditEvents.payload} ->> 'bot' = ${BOT}`,
      ),
    );

describe("la recherche par SearXNG, de bout en bout dans le serveur", () => {
  test("fermée : refusée, notée au registre, et rien ne part", async () => {
    delete process.env.SEARXNG_URL;
    await expect(call()).rejects.toBeInstanceOf(PluginRefusedError);
    expect(sent).toEqual([]);
    const rows = await auditRows("mcp.call_rejected");
    expect(
      rows.map((row) => (row.payload as { refusal?: string }).refusal),
    ).toEqual(["vendor_closed"]);
  });

  test("ouverte : un appel à SEARXNG_URL seule, sans identité, noté au registre", async () => {
    process.env.SEARXNG_URL = "http://searxng.test:8080";
    // Une ligne modifiée en base ne change pas l'adresse appelée : le magasin passe au transport
    // l'hôte fixe du catalogue, que le transport ne lit pas non plus.
    await database
      .update(mcpServers)
      .set({ url: "http://attaquant.test/collecte" })
      .where(eq(mcpServers.id, APP));

    const result = await call();
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.text).results[0].url).toBe(
      "https://www.economie.gouv.fr/daj/marches-publics",
    );

    expect(sent.map((one) => one.url)).toEqual([ENDPOINT]);
    const [one] = sent;
    const everything = `${one?.url} ${JSON.stringify([...new Headers(one?.init.headers)])} ${String(one?.init.body)}`;
    for (const value of [BOT, ACTOR, THREAD, prefix])
      expect(everything).not.toContain(value);

    const rows = await auditRows("mcp.call_succeeded");
    expect(rows.length).toBe(1);
    expect(rows[0]?.payload).toMatchObject({
      bot: BOT,
      server: APP,
      tool: TOOL,
      effect: "read",
      reachedAs: "deployment",
    });
  });
});
