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
import { and, eq, inArray, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { outcomeOf } from "../../app/src/lib/audit/outcome";
import { createApp } from "../src/app";
import { type AuditStore, createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { loadConfig } from "../src/config";
import {
  createCredentialAdminService,
  createCredentialStore,
  sealCredential,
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
import { catalogueEntry } from "../src/plugins/catalogue";
import { createPluginRoutes } from "../src/plugins/routes";
import { createPluginStore, type PluginStore } from "../src/plugins/store";
import { ouvrirGoogleDriveEtNotion } from "./support/applications-ouvertes";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

// Escouade (#205) : Google Drive et Notion ne sont offerts que nommés dans OPENBOT_CATALOGUE_APPS.
ouvrirGoogleDriveEtNotion();

/**
 * #464 : les suites de la PR 455 (#75, #341), relevées par sa revue d'agent.
 *
 * - Point 1 : un registre qui échoue après l'effacement ne fait plus dire « impossible » à la
 *   page : la personne est déconnectée, la route répond ce que le fournisseur a fait, et l'échec du
 *   registre est écrit au journal du serveur.
 * - Point 2 : un administrateur qui révoque au coffre le jeton d'une personne pour un connecteur
 *   OAuth (Identifiants › Révoquer) le fait d'abord révoquer chez le fournisseur, avec la même règle
 *   que la déconnexion ; le registre dit ce qu'a répondu le fournisseur. La déconnexion qui suit dit
 *   pourquoi elle n'a rien demandé (`revocationSkipped`).
 * - Point 3 : la déconnexion révoque sous le verrou de la ligne du coffre que prend le
 *   rafraîchissement : un rafraîchissement qui tombe pendant la révocation attend, puis trouve le
 *   jeton révoqué. Il ne peut plus en écrire un nouveau qui resterait valable chez le fournisseur.
 *
 * Ce qui est réel : les routes, le magasin, le coffre chiffré, le registre, les verrous de Postgres,
 * l'appel de révocation jusqu'à `fetch`. Ce qui est simulé : Google et Notion, par `fetch`, et le
 * point de jetons de Notion, injecté au magasin.
 *
 * Ce fichier ajoute puis retire Google Drive et Notion : il veut une base où ils ne sont pas déjà
 * installés, ce qui est le cas de chaque part de la CI et d'une base de test neuve.
 */

const databaseUrl = testDatabaseUrl();
const database = createDatabase(databaseUrl, TEST_POOL);
const ENCRYPTION_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const suite = randomUUID().slice(0, 8);
const ADMIN = `suite_admin_${suite}`;
const aliceId = `suite_alice_${suite}`;
const brunoId = `suite_bruno_${suite}`;
const carlaId = `suite_carla_${suite}`;
const danId = `suite_dan_${suite}`;
const emmaId = `suite_emma_${suite}`;
const people = [aliceId, brunoId, carlaId, danId, emmaId];
const SERVERS = ["google-drive", "notion"] as const;
const GOOGLE_REVOKE = "https://oauth2.googleapis.com/revoke";
const NOTION_REVOKE = "https://mcp.notion.com/token";
const NOTION_CLIENT = { clientId: `notion-suite-${suite}`, clientSecret: "" };
const BOT = `suite_bot_${suite}`;
const TOOL = `search_${suite}`;
const TOOL_REF = `notion/${TOOL}`;
/**
 * Une messagerie range aussi ses accès sous `mcp_user_token`, avec la clé `messagerie`
 * (`plugins/messagerie-coffre.ts`) : une clé du catalogue, mais pas d'un connecteur OAuth. Une clé
 * hors du catalogue est l'autre cas que la garde de `revokePersonTokenAsAdmin` écarte. Ni l'une ni
 * l'autre n'a rien à révoquer chez un fournisseur (revue de la PR 513 : la clé inventée seule ne
 * couvrait que la clause « absent du catalogue »).
 */
const MAILBOX_PROVIDER = "messagerie";
const OFF_CATALOGUE_PROVIDER = `hors-catalogue-${suite}`;

const realFetch = globalThis.fetch;

type Sent = { url: string; form: Record<string, string> };
/** Ce que Google et Notion ont reçu à leur point de révocation. */
const sent: Sent[] = [];
/** Comment Google et Notion répondent. */
let answer = 200;
/** Point 3 : la révocation chez Notion attend ceci, quand le test le pose. */
let revocationGate: Promise<void> | null = null;
let revocationEntered = false;

/** Les échanges de jetons de Notion, tels que le rafraîchissement les a présentés. */
const exchanges: string[] = [];
/** Les appels qui sont partis chez Notion avec un jeton d'accès. */
const calls: string[] = [];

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
    callVendor: async (connection) => {
      calls.push(connection.token ?? "<aucun>");
      return { text: "[fournisseur non joint]", isError: false };
    },
    // Notion fait tourner ses jetons : chaque échange rend un jeton neuf.
    exchangeRefreshToken: async ({ refreshToken }) => {
      exchanges.push(refreshToken);
      return {
        accessToken: `at-${refreshToken}`,
        refreshToken: `${refreshToken}-tourné`,
      };
    },
  });
}

const store = storeOver();
/** Point 3 : la connexion nommée du rafraîchissement, fermée avec le reste. */
let namedDatabase: ReturnType<typeof createDatabase> | undefined;
const issued = new Map<string, string>();

async function connect(serverId: string, userId: string) {
  const refreshToken = `rt-${serverId}-${userId}-${randomUUID().slice(0, 4)}`;
  issued.set(`${serverId}/${userId}`, refreshToken);
  await store.recordConnection({ serverId, userId, refreshToken, scope: "" });
}

const tokenOf = (serverId: string, userId: string) =>
  issued.get(`${serverId}/${userId}`) ?? "";

/** Les routes des connecteurs, avec `userId` pour personne connectée. */
function routesAs(userId: string, over: PluginStore = store) {
  const session: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", {
      id: userId,
      email: `${userId}@example.test`,
      role: "user",
    } as never);
    await next();
  };
  return new Hono().route(
    "/api/plugins",
    createPluginRoutes(over, session, async () => true),
  );
}

async function disconnect(
  userId: string,
  serverId: string,
  over: PluginStore = store,
) {
  return routesAs(userId, over).request(
    `/api/plugins/connections/${serverId}`,
    {
      method: "DELETE",
    },
  );
}

/** L'application entière, un administrateur connecté : la route d'Identifiants › Révoquer. */
function adminApp() {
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
  args[14] = store as never;
  return createApp(...args);
}

async function adminRevokes(credentialId: string) {
  return adminApp().request(
    `http://openbot.test/api/admin/credentials/${credentialId}/revoke`,
    { method: "POST" },
  );
}

async function vaultRows(serverId: string, userId: string) {
  return database
    .select({ id: credentials.id, revokedAt: credentials.revokedAt })
    .from(credentials)
    .where(
      and(
        eq(credentials.kind, "mcp_user_token"),
        eq(credentials.provider, serverId),
        eq(credentials.keyId, userId),
      ),
    );
}

async function liveVaultRows(serverId: string, userId: string) {
  return (await vaultRows(serverId, userId)).filter(
    (row) => row.revokedAt === null,
  );
}

async function pointers(serverId: string, userId: string) {
  return database
    .select({ credentialId: mcpUserCredentials.credentialId })
    .from(mcpUserCredentials)
    .where(
      and(
        eq(mcpUserCredentials.serverId, serverId),
        eq(mcpUserCredentials.userId, userId),
      ),
    );
}

async function disconnectionsOf(userId: string, serverId: string) {
  return database
    .select({
      actorUserId: auditEvents.actorUserId,
      payload: auditEvents.payload,
    })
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
    .select({
      eventType: auditEvents.eventType,
      actorUserId: auditEvents.actorUserId,
      payload: auditEvents.payload,
    })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, "credential.revoked"),
        eq(auditEvents.targetId, credentialId),
      ),
    );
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
    return new Response(null, { status: answer });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  answer = 200;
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
  await namedDatabase?.$client.close();
  await database.$client.close();
});

describe("#464, point 1 : un registre qui échoue ne défait pas la déconnexion", () => {
  test("la route répond ce que le fournisseur a fait, et le journal du serveur dit l'échec du registre", async () => {
    await connect("google-drive", aliceId);
    const real = createAuditStore(database);
    const failing: AuditStore = {
      insert: async (event) => {
        if (event.eventType === "mcp.account_disconnected")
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
      response = await disconnect(
        aliceId,
        "google-drive",
        storeOver(database, failing),
      );
    } finally {
      spy.mockRestore();
    }

    // Déconnectée : la page le dit, et un second essai n'est pas nécessaire.
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      vendorRevocationRequested: true,
      disconnect: "revoked",
    });
    expect(await liveVaultRows("google-drive", aliceId)).toEqual([]);
    expect(await pointers("google-drive", aliceId)).toEqual([]);
    expect(sent.map((request) => request.form.token)).toContain(
      tokenOf("google-drive", aliceId),
    );
    // Aucune ligne n'a pu s'écrire ; le journal du serveur la remplace, sans le jeton.
    expect(await disconnectionsOf(aliceId, "google-drive")).toEqual([]);
    const line = logged
      .map((entry) => JSON.parse(entry) as Record<string, unknown>)
      .find((entry) => entry.type === "oauth-disconnect-not-recorded");
    expect(line).toMatchObject({
      server: "google-drive",
      owner: aliceId,
      vendorRevocationRequested: true,
      error: "le registre est indisponible",
    });
    expect(logged.join("\n")).not.toContain(tokenOf("google-drive", aliceId));
    expect(logged.join("\n")).not.toContain(GOOGLE_REVOKE);
  });

  test("deux déconnexions simultanées : l'une répond 200, l'autre 404, et une seule ligne au registre", async () => {
    await connect("notion", aliceId);

    const responses = await Promise.all([
      disconnect(aliceId, "notion"),
      disconnect(aliceId, "notion"),
    ]);

    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 404,
    ]);
    expect(await disconnectionsOf(aliceId, "notion")).toHaveLength(1);
    expect(await liveVaultRows("notion", aliceId)).toEqual([]);
    expect(await pointers("notion", aliceId)).toEqual([]);
    // Un seul appel chez Notion : la seconde a attendu le verrou, puis n'a plus rien trouvé.
    expect(
      sent.filter(
        (request) => request.form.token === tokenOf("notion", aliceId),
      ),
    ).toHaveLength(1);
  });
});

describe("#464, point 2 : un administrateur révoque au coffre le jeton d'une personne", () => {
  test("le jeton est d'abord révoqué chez le fournisseur, et le registre le dit", async () => {
    await connect("google-drive", brunoId);
    const [live] = await liveVaultRows("google-drive", brunoId);
    const id = live?.id ?? "";

    const response = await adminRevokes(id);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      credential: { id },
      vendorRevocation: { vendorRevocationRequested: true },
    });
    expect(
      sent.filter(
        (request) => request.form.token === tokenOf("google-drive", brunoId),
      ),
    ).toEqual([
      {
        url: GOOGLE_REVOKE,
        form: { token: tokenOf("google-drive", brunoId) },
      },
    ]);
    expect(await liveVaultRows("google-drive", brunoId)).toEqual([]);
    // La ligne de la personne reste : sa page lit un accès retiré, et propose de reconnecter.
    expect(await pointers("google-drive", brunoId)).toEqual([
      { credentialId: id },
    ]);
    const rows = await revocationsOf(id);
    expect(rows).toEqual([
      {
        eventType: "credential.revoked",
        actorUserId: ADMIN,
        payload: {
          kind: "mcp_user_token",
          server: "google-drive",
          owner: brunoId,
          vendorRevocationRequested: true,
        },
      },
    ]);
    expect(outcomeOf(rows[0] as never)).toBe("allowed");
  });

  test("la déconnexion qui suit efface la ligne, sans rien demander, et dit pourquoi", async () => {
    const before = sent.length;

    const response = await disconnect(brunoId, "google-drive");

    expect(response.status).toBe(200);
    expect(sent).toHaveLength(before);
    expect(await pointers("google-drive", brunoId)).toEqual([]);
    const [row] = await disconnectionsOf(brunoId, "google-drive");
    expect(row?.payload).toMatchObject({
      reason: "self",
      vendorRevocationRequested: false,
      revocationSkipped: "vault_revoked",
    });
    expect(row?.payload).not.toHaveProperty("revocationFailure");
  });

  test("un refus du fournisseur ne bloque pas la révocation au coffre, et le registre la dit « Non abouti »", async () => {
    await connect("notion", carlaId);
    const [live] = await liveVaultRows("notion", carlaId);
    const id = live?.id ?? "";
    answer = 503;

    const response = await adminRevokes(id);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      vendorRevocation: {
        vendorRevocationRequested: false,
        revocationFailure: "status_503",
      },
    });
    expect(await liveVaultRows("notion", carlaId)).toEqual([]);
    const rows = await revocationsOf(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.payload).toEqual({
      kind: "mcp_user_token",
      server: "notion",
      owner: carlaId,
      vendorRevocationRequested: false,
      revocationFailure: "status_503",
    });
    expect(outcomeOf(rows[0] as never)).toBe("did-not-happen");
    expect(JSON.stringify(rows)).not.toContain(tokenOf("notion", carlaId));
    expect(JSON.stringify(rows)).not.toContain(NOTION_REVOKE);
  });

  for (const [said, provider, inCatalogue] of [
    [
      "l'accès d'une messagerie, rangé sous le même genre, ne part chez personne",
      MAILBOX_PROVIDER,
      "person-vault",
    ],
    [
      "un accès sous une clé hors du catalogue, rangé sous le même genre, ne part chez personne",
      OFF_CATALOGUE_PROVIDER,
      undefined,
    ],
  ] as const)
    test(said, async () => {
      // Ce que la garde voit : une clé du catalogue qui n'est pas OAuth, ou aucune entrée.
      expect(catalogueEntry(provider)?.auth.kind).toBe(inCatalogue);
      const stored = await createCredentialStore(database).create({
        kind: "mcp_user_token",
        provider,
        keyId: danId,
        metadata: {},
        ...(await sealCredential(ENCRYPTION_KEY, "mot-de-passe-imap")),
      });
      const before = sent.length;

      const response = await adminRevokes(stored.id);

      expect(response.status).toBe(200);
      const body = await response.json();
      // La révocation générique : ni demande au fournisseur, ni connecteur OAuth à nommer.
      expect(body.vendorRevocation).toBeUndefined();
      expect(body.connector).toBeUndefined();
      expect(body.disconnect).toBeUndefined();
      expect(sent).toHaveLength(before);
      const rows = await revocationsOf(stored.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.payload).not.toHaveProperty("revocationFailure");
      expect(outcomeOf(rows[0] as never)).toBe("allowed");
      await database.delete(credentials).where(eq(credentials.id, stored.id));
    });

  test("un second clic sur Révoquer répond 404, sans rien demander au fournisseur", async () => {
    await connect("google-drive", danId);
    const [live] = await liveVaultRows("google-drive", danId);
    const id = live?.id ?? "";
    expect((await adminRevokes(id)).status).toBe(200);
    const before = sent.length;

    const again = await adminRevokes(id);

    expect(again.status).toBe(404);
    expect(sent).toHaveLength(before);
    expect(await revocationsOf(id)).toHaveLength(1);
  });
});

describe("#464, point 3 : un rafraîchissement pendant la révocation", () => {
  test("attend le verrou de la ligne, puis trouve le jeton révoqué : rien n'est échangé ni tourné", async () => {
    await connect("notion", emmaId);
    const token = tokenOf("notion", emmaId);
    exchanges.length = 0;
    calls.length = 0;
    // Le rafraîchissement passe par sa propre connexion, nommée, pour voir s'il attend un verrou.
    const applicationName = `deconnexion_course_${suite}`;
    const namedUrl = new URL(databaseUrl);
    namedUrl.searchParams.set("application_name", applicationName);
    namedDatabase = createDatabase(namedUrl.toString(), TEST_POOL);
    const refreshing = storeOver(namedDatabase);
    let release!: () => void;
    revocationGate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const disconnecting = store.disconnectOwnConnection({
      serverId: "notion",
      userId: emmaId,
    });
    expect(await firstOf({ révocation: () => revocationEntered })).toBe(
      "révocation",
    );
    const calling = refreshing
      .callTool({ ref: TOOL_REF, args: {}, botId: BOT, actorId: emmaId })
      .then(
        (result) => result,
        (error: unknown) => error,
      );

    // Sans le verrou, l'échange part pendant que la révocation attend ; avec, il attend le verrou.
    const first = await firstOf({
      échange: () => exchanges.length > 0,
      verrou: async () => {
        const blocked = await database.execute(sql`
          SELECT pid FROM pg_stat_activity
          WHERE application_name = ${applicationName}
            AND cardinality(pg_blocking_pids(pid)) > 0
          LIMIT 1
        `);
        return blocked.length > 0;
      },
    });
    release();
    const outcome = await disconnecting;
    await calling;

    expect(first).toBe("verrou");
    expect(outcome).toEqual({
      disconnected: true,
      vendorRevocationRequested: true,
    });
    // Le jeton révoqué chez Notion est le seul qui ait existé : aucun autre n'a été échangé.
    expect(
      sent.filter((request) => request.url === NOTION_REVOKE).at(-1)?.form
        .token,
    ).toBe(token);
    expect(exchanges).toEqual([]);
    expect(calls).toEqual([]);
    expect(await liveVaultRows("notion", emmaId)).toEqual([]);
    expect(await pointers("notion", emmaId)).toEqual([]);
  });
});
