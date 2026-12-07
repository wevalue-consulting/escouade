// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { createApp } from "../src/app";
import { type AuditStore, createAuditStore } from "../src/audit";
import { loadConfig } from "../src/config";
import {
  createCredentialAdminService,
  createCredentialStore,
} from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agents,
  auditEvents,
  credentials,
  mcpServers,
  mcpTools,
  mcpUserCredentials,
  pluginGrants,
  users,
} from "../src/db/schema";
import { createPluginStore, type PluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

/**
 * #494 : les suites de la PR 474 (#464).
 *
 * - Point 1 : le retrait d'une personne et le retrait d'un connecteur révoquent le jeton de chaque
 *   personne sous le verrou de sa ligne du coffre, celui que prend le rafraîchissement, comme la
 *   déconnexion depuis #464. Un rafraîchissement déjà en cours finit d'abord : c'est le jeton qu'il
 *   vient d'écrire qui part au fournisseur, et non l'ancien, qui laisserait le nouveau valable.
 * - Point 2 : un registre qui échoue après la révocation par un administrateur (Identifiants ›
 *   Révoquer) ne fait plus répondre 500 : la révocation est faite au coffre, la route dit ce que le
 *   fournisseur a fait, et le journal du serveur dit l'échec du registre, sans jeton ni adresse.
 *
 * Ce qui est réel : les routes, le magasin, le coffre chiffré, le registre, les verrous de Postgres,
 * l'appel de révocation jusqu'à `fetch`. Ce qui est simulé : Google et Notion, par `fetch`, et le
 * point de jetons de Notion, injecté au magasin, qui fait tourner ses jetons à chaque échange.
 *
 * Ce fichier ajoute puis retire Google Drive et Notion : il veut une base où ils ne sont pas déjà
 * installés, ce qui est le cas de chaque part de la CI et d'une base de test neuve. Le dernier test
 * retire Notion lui-même.
 */

const databaseUrl = testDatabaseUrl();
const database = createDatabase(databaseUrl, TEST_POOL);
const ENCRYPTION_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const suite = randomUUID().slice(0, 8);
const ADMIN = `verrou_admin_${suite}`;
const anaId = `verrou_ana_${suite}`;
const benId = `verrou_ben_${suite}`;
const cleoId = `verrou_cleo_${suite}`;
const danId = `verrou_dan_${suite}`;
const people = [anaId, benId, cleoId, danId];
const SERVERS = ["google-drive", "notion"] as const;
const GOOGLE_REVOKE = "https://oauth2.googleapis.com/revoke";
const NOTION_REVOKE = "https://mcp.notion.com/token";
const NOTION_CLIENT = { clientId: `notion-verrou-${suite}`, clientSecret: "" };
const BOT = `verrou_bot_${suite}`;
const TOOL = `search_${suite}`;
const TOOL_REF = `notion/${TOOL}`;

const realFetch = globalThis.fetch;

type Sent = { url: string; form: Record<string, string> };
/** Ce que Google et Notion ont reçu à leur point de révocation. */
const sent: Sent[] = [];

/** L'échange de jetons de Notion attend ceci, quand le test le pose. */
let exchangeGate: Promise<void> | null = null;
let exchangeEntered = false;
/** La révocation chez Notion attend ceci, quand le test le pose. */
let revocationGate: Promise<void> | null = null;
let revocationEntered = false;

/** Les connexions nommées des retraits, fermées avec le reste. */
const namedDatabases: ReturnType<typeof createDatabase>[] = [];

function storeOver(
  over = database,
  auditStore: AuditStore = createAuditStore(over),
): PluginStore {
  return createPluginStore({
    brokerProvider: "composio",
    database: over,
    auditStore,
    credentials: createCredentialStore(over),
    encryptionKey: ENCRYPTION_KEY,
    policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
    callVendor: async () => ({
      text: "[fournisseur non joint]",
      isError: false,
    }),
    // Notion fait tourner ses jetons : chaque échange rend un jeton neuf.
    exchangeRefreshToken: async ({ refreshToken }) => {
      if (exchangeGate) {
        exchangeEntered = true;
        await exchangeGate;
      }
      return {
        accessToken: `at-${refreshToken}`,
        refreshToken: `${refreshToken}-tourné`,
      };
    },
  });
}

const store = storeOver();
const issued = new Map<string, string>();

async function connect(serverId: string, userId: string) {
  const refreshToken = `rt-${serverId}-${userId}-${randomUUID().slice(0, 4)}`;
  issued.set(`${serverId}/${userId}`, refreshToken);
  await store.recordConnection({ serverId, userId, refreshToken, scope: "" });
}

const tokenOf = (serverId: string, userId: string) =>
  issued.get(`${serverId}/${userId}`) ?? "";

/** Un magasin sur sa propre connexion, nommée, pour voir s'il attend un verrou. */
function namedStore(name: string) {
  const applicationName = `${name}_${suite}`;
  const url = new URL(databaseUrl);
  url.searchParams.set("application_name", applicationName);
  const named = createDatabase(url.toString(), TEST_POOL);
  namedDatabases.push(named);
  return { remover: storeOver(named), applicationName };
}

async function blockedOn(applicationName: string) {
  const blocked = await database.execute(sql`
    SELECT pid FROM pg_stat_activity
    WHERE application_name = ${applicationName}
      AND cardinality(pg_blocking_pids(pid)) > 0
    LIMIT 1
  `);
  return blocked.length > 0;
}

/** Ce qui arrive d'abord, sans attendre une durée : `null` si rien en 5 s. */
async function firstOf(
  conditions: Record<string, () => Promise<boolean> | boolean>,
) {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    for (const [name, condition] of Object.entries(conditions)) {
      if (await condition()) return name;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return null;
}

async function liveVaultRows(serverId: string, userId: string) {
  return database
    .select({ id: credentials.id })
    .from(credentials)
    .where(
      and(
        eq(credentials.kind, "mcp_user_token"),
        eq(credentials.provider, serverId),
        eq(credentials.keyId, userId),
        isNull(credentials.revokedAt),
      ),
    );
}

async function disconnectionsOf(userId: string, serverId: string) {
  return database
    .select({ payload: auditEvents.payload })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, "mcp.account_disconnected"),
        eq(auditEvents.targetId, serverId),
        eq(sql<string>`${auditEvents.payload} ->> 'owner'`, userId),
      ),
    );
}

async function revocationsOf(credentialId: string) {
  return database
    .select({ payload: auditEvents.payload })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, "credential.revoked"),
        eq(auditEvents.targetId, credentialId),
      ),
    );
}

/** Ce que Notion a reçu à son point de révocation pour cette personne, jeton tourné compris. */
const notionRevocationsOf = (userId: string) =>
  sent
    .filter(
      (request) =>
        request.url === NOTION_REVOKE &&
        request.form.token?.startsWith(tokenOf("notion", userId)),
    )
    .map((request) => request.form.token);

/** L'application entière, un administrateur connecté : la route d'Identifiants › Révoquer. */
function adminApp(over: PluginStore) {
  // `createApp` prend ses magasins par position : `credentialService` au 5e, `pluginStore` au 15e.
  const args = Array.from({ length: 15 }) as unknown as Parameters<
    typeof createApp
  >;
  args[0] = loadConfig(testEnvironment()) as never;
  args[1] = {
    handler: () => new Response(null, { status: 204 }),
    api: {
      getSession: async () => ({
        user: {
          id: ADMIN,
          email: `${ADMIN}@example.test`,
          name: ADMIN,
          image: null,
        },
      }),
    },
  } as never;
  args[2] = { rolesForUser: async () => ["admin"] } as never;
  args[4] = createCredentialAdminService(
    ENCRYPTION_KEY,
    createCredentialStore(database),
    createAuditStore(database),
  ) as never;
  args[14] = over as never;
  return createApp(...args);
}

/**
 * Le retrait (`withdraw`) lancé pendant qu'un rafraîchissement de `userId` tient la ligne du coffre
 * et attend chez Notion : ce qui arrive d'abord, la révocation de l'ancien jeton (sans le verrou) ou
 * le retrait qui attend le verrou (avec).
 */
async function withdrawDuringRefresh(
  userId: string,
  name: string,
  withdraw: (remover: PluginStore) => Promise<unknown>,
) {
  const { remover, applicationName } = namedStore(name);
  let release = () => {};
  exchangeGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calling = store
    .callTool({ ref: TOOL_REF, args: {}, botId: BOT, actorId: userId })
    .then(
      (result) => result,
      (error: unknown) => error,
    );
  let withdrawing: Promise<unknown> = Promise.resolve();
  let first: string | null = null;
  try {
    expect(await firstOf({ échange: () => exchangeEntered })).toBe("échange");
    withdrawing = withdraw(remover).then(
      (result) => result,
      (error: unknown) => error,
    );
    first = await firstOf({
      révocation: () => notionRevocationsOf(userId).length > 0,
      verrou: () => blockedOn(applicationName),
    });
  } finally {
    release();
    exchangeGate = null;
    await calling;
    await withdrawing;
  }
  return first;
}

beforeAll(async () => {
  const existing = await database
    .select({ id: mcpServers.id })
    .from(mcpServers)
    .where(inArray(mcpServers.id, [...SERVERS]));
  if (existing.length > 0) {
    throw new Error(
      `${existing.map((row) => row.id).join(", ")} déjà installé sur cette base de test : ce fichier retire ces connecteurs, il veut une base où ils ne le sont pas.`,
    );
  }
  for (const id of [...people, ADMIN]) {
    await database
      .insert(users)
      .values({
        id,
        email: `${id}@example.test`,
        name: id,
        emailVerified: true,
      })
      .onConflictDoNothing();
  }
  await database.insert(mcpServers).values([
    {
      id: "google-drive",
      title: "Google Drive",
      vendor: "Google",
      url: "https://www.googleapis.com/drive/v3",
      provenance: "first-party",
    },
    {
      id: "notion",
      title: "Notion",
      vendor: "Notion",
      url: "https://mcp.notion.com/mcp",
      provenance: "first-party",
    },
  ]);
  await store.registerOAuthClient({
    serverId: "notion",
    client: NOTION_CLIENT,
    by: ADMIN,
  });
  await database
    .insert(agents)
    .values({ id: BOT, name: BOT, type: "remote_ag_ui", configuration: {} })
    .onConflictDoNothing();
  await database.insert(mcpTools).values({
    serverId: "notion",
    name: TOOL,
    vendorName: TOOL,
    description: "Search pages.",
  });
  await store.grant("mcp", TOOL_REF, BOT, ADMIN);

  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url !== GOOGLE_REVOKE && url !== NOTION_REVOKE) {
      throw new Error(`Appel inattendu vers ${url}`);
    }
    sent.push({
      url,
      form: Object.fromEntries(new URLSearchParams(String(init?.body ?? ""))),
    });
    if (url === NOTION_REVOKE && revocationGate) {
      revocationEntered = true;
      await revocationGate;
    }
    return new Response(null, { status: 200 });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  exchangeGate = null;
  exchangeEntered = false;
  revocationGate = null;
  revocationEntered = false;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  await database
    .delete(pluginGrants)
    .where(and(eq(pluginGrants.ref, TOOL_REF), eq(pluginGrants.agentId, BOT)));
  await database
    .delete(mcpUserCredentials)
    .where(inArray(mcpUserCredentials.userId, people));
  await database
    .delete(credentials)
    .where(
      and(
        eq(credentials.kind, "mcp_user_token"),
        inArray(credentials.keyId, people),
      ),
    );
  // Le client de Notion est désigné par sa ligne de serveur : la désignation part avant lui.
  await database
    .update(mcpServers)
    .set({ credentialId: null })
    .where(inArray(mcpServers.id, [...SERVERS]));
  await database
    .delete(credentials)
    .where(
      and(
        eq(credentials.kind, "mcp_oauth_client"),
        eq(credentials.provider, "notion"),
        eq(
          sql<string>`${credentials.metadata} ->> 'clientId'`,
          NOTION_CLIENT.clientId,
        ),
      ),
    );
  await database
    .delete(mcpTools)
    .where(inArray(mcpTools.serverId, [...SERVERS]));
  await database.delete(mcpServers).where(inArray(mcpServers.id, [...SERVERS]));
  await database.delete(agents).where(eq(agents.id, BOT));
  await database.delete(users).where(inArray(users.id, [...people, ADMIN]));
  for (const named of namedDatabases) await named.$client.close();
  await database.$client.close();
});

describe("#494, point 2 : un registre qui échoue après la révocation par un administrateur", () => {
  test("la révocation est faite et dite, et le journal du serveur dit l'échec du registre", async () => {
    await connect("google-drive", cleoId);
    const [live] = await liveVaultRows("google-drive", cleoId);
    const id = live?.id ?? "";
    const real = createAuditStore(database);
    const failing: AuditStore = {
      insert: async (event) => {
        if (event.eventType === "credential.revoked")
          throw new Error("le registre est indisponible");
        await real.insert(event);
      },
    };
    const logged: string[] = [];
    const spy = spyOn(console, "error").mockImplementation((line: unknown) => {
      logged.push(String(line));
    });
    let response: Response;
    try {
      response = await adminApp(storeOver(database, failing)).request(
        `http://openbot.test/api/admin/credentials/${id}/revoke`,
        { method: "POST" },
      );
    } finally {
      spy.mockRestore();
    }

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      credential: { id },
      vendorRevocation: { vendorRevocationRequested: true },
      // Pour que la page Identifiants dise ce qui s'est passé chez Google (point 3).
      connector: {
        key: "google-drive",
        title: "Google Drive",
        vendor: "Google",
      },
      disconnect: "revoked",
    });
    // Faite : chez Google, puis au coffre.
    expect(
      sent.filter(
        (request) => request.form.token === tokenOf("google-drive", cleoId),
      ),
    ).toEqual([
      { url: GOOGLE_REVOKE, form: { token: tokenOf("google-drive", cleoId) } },
    ]);
    expect(await liveVaultRows("google-drive", cleoId)).toEqual([]);
    expect(await revocationsOf(id)).toEqual([]);
    // Le journal du serveur, seule trace : qui, quoi, ce que Google a répondu ; ni jeton ni adresse.
    const line = logged.find((entry) =>
      entry.includes("oauth-admin-revoke-not-recorded"),
    );
    expect(line).toBeDefined();
    expect(JSON.parse(line ?? "{}")).toMatchObject({
      type: "oauth-admin-revoke-not-recorded",
      credential: id,
      server: "google-drive",
      owner: cleoId,
      actor: ADMIN,
      vendorRevocationRequested: true,
    });
    const written = logged.join("\n");
    expect(written).not.toContain(tokenOf("google-drive", cleoId));
    expect(written).not.toContain("googleapis");
    expect(written).not.toContain("/revoke");
  });
});

describe("#494, point 1 : le retrait révoque sous le verrou du rafraîchissement", () => {
  test("retirer une personne pendant un rafraîchissement : le retrait attend, puis révoque le jeton tourné", async () => {
    await connect("notion", anaId);
    const before = tokenOf("notion", anaId);

    const first = await withdrawDuringRefresh(
      anaId,
      "retrait_personne",
      (remover) => remover.retireConnectionsFor(anaId, ADMIN),
    );

    expect(first).toBe("verrou");
    // Le seul jeton valable chez Notion est celui que le rafraîchissement vient d'écrire : c'est lui
    // qui est révoqué, et l'ancien n'a pas été présenté à sa place.
    expect(notionRevocationsOf(anaId)).toEqual([`${before}-tourné`]);
    expect(await liveVaultRows("notion", anaId)).toEqual([]);
    const [row] = await disconnectionsOf(anaId, "notion");
    expect(row?.payload).toMatchObject({
      reason: "person_removed",
      owner: anaId,
      vendorRevocationRequested: true,
    });
  });

  test("la personne se déconnecte pendant qu'on la retire : une seule révocation, une seule ligne au registre", async () => {
    await connect("notion", danId);
    const { remover, applicationName } = namedStore(
      "retrait_pendant_deconnexion",
    );
    let release = () => {};
    revocationGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const disconnecting = store.disconnectOwnConnection({
      serverId: "notion",
      userId: danId,
    });
    let retiring: Promise<unknown> = Promise.resolve();
    let first: string | null = null;
    try {
      expect(await firstOf({ révocation: () => revocationEntered })).toBe(
        "révocation",
      );
      retiring = remover.retireConnectionsFor(danId, ADMIN).then(
        (result) => result,
        (error: unknown) => error,
      );
      // Sans le verrou, le retrait lit le jeton et le présente à son tour chez Notion.
      first = await firstOf({
        "seconde révocation": () => notionRevocationsOf(danId).length > 1,
        verrou: () => blockedOn(applicationName),
      });
    } finally {
      release();
      revocationGate = null;
      await disconnecting;
    }

    // Le retrait a attendu la déconnexion, puis trouvé le jeton révoqué : il n'en dit rien de plus.
    expect(first).toBe("verrou");
    expect(await retiring).toEqual({ retired: 0 });
    expect(notionRevocationsOf(danId)).toHaveLength(1);
    const rows = await disconnectionsOf(danId, "notion");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.payload).toMatchObject({
      reason: "self",
      vendorRevocationRequested: true,
    });
  });

  test("retirer le connecteur pendant un rafraîchissement : le retrait attend, puis révoque le jeton tourné", async () => {
    await connect("notion", benId);
    const before = tokenOf("notion", benId);

    const first = await withdrawDuringRefresh(
      benId,
      "retrait_connecteur",
      (remover) => remover.removeServer("notion", ADMIN),
    );

    expect(first).toBe("verrou");
    expect(notionRevocationsOf(benId)).toEqual([`${before}-tourné`]);
    expect(await liveVaultRows("notion", benId)).toEqual([]);
    const [row] = await disconnectionsOf(benId, "notion");
    expect(row?.payload).toMatchObject({
      reason: "mcp_server_removed",
      owner: benId,
      vendorRevocationRequested: true,
    });
  });
});
