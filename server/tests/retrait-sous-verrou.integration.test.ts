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
import { Hono, type MiddlewareHandler } from "hono";
import { createApp } from "../src/app";
import { type AuditStore, createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { loadConfig } from "../src/config";
import {
  createCredentialAdminService,
  createCredentialStore,
  credentialNamesReader,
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
import { createPluginRoutes } from "../src/plugins/routes";
import { createPluginStore, type PluginStore } from "../src/plugins/store";
import { ouvrirGoogleDriveEtNotion } from "./support/applications-ouvertes";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

// Escouade (#205) : Google Drive et Notion ne sont offerts que nommés dans OPENBOT_CATALOGUE_APPS.
ouvrirGoogleDriveEtNotion();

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
 * #522 : les suites de la PR 513 (#494).
 *
 * - Point 1 : un registre qui échoue au milieu d'un retrait (d'une personne ou d'un connecteur)
 *   n'arrête plus la boucle. Les accès suivants sont révoqués quand même, la réponse compte ce que
 *   le registre n'a pas pu inscrire (`notRecorded`), et le journal du serveur garde chaque ligne
 *   manquée, sans jeton ni adresse.
 * - Point 2 : la révocation générique du coffre (un identifiant qui n'est pas le jeton d'une
 *   personne) répond 200 quand son registre échoue, avec `notRecorded`, au lieu de 500. Le jeton
 *   d'une personne le dit de même.
 * - Point 4 : le retrait d'un connecteur pendant la déconnexion de la personne attend le verrou,
 *   puis trouve le jeton révoqué (`held: false`) : rien n'est présenté une seconde fois.
 *
 * Ce fichier ajoute puis retire Google Drive et Notion : il veut une base où ils ne sont pas déjà
 * installés, ce qui est le cas de chaque part de la CI et d'une base de test neuve. Les tests de
 * #494 retirent Notion ; ceux de #522 retirent Google Drive, et le remettent avant (`installed`).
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
const eveId = `verrou_eve_${suite}`;
const fayId = `verrou_fay_${suite}`;
const gusId = `verrou_gus_${suite}`;
const halId = `verrou_hal_${suite}`;
const ivyId = `verrou_ivy_${suite}`;
const jonId = `verrou_jon_${suite}`;
const people = [
  anaId,
  benId,
  cleoId,
  danId,
  eveId,
  fayId,
  gusId,
  halId,
  ivyId,
  jonId,
];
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
/** #522 : la révocation chez Google attend ceci, quand le test le pose. */
let googleGate: Promise<void> | null = null;
let googleEntered = false;

/** Les connexions nommées des retraits, fermées avec le reste. */
const namedDatabases: ReturnType<typeof createDatabase>[] = [];

/** Le coffre que le magasin reçoit : le vrai, ou un double qui refuse une révocation. */
type Vault = ReturnType<typeof createCredentialStore>;

function storeOver(
  over = database,
  auditStore: AuditStore = createAuditStore(over),
  vault: Vault = createCredentialStore(over),
): PluginStore {
  return createPluginStore({
    brokerProvider: "composio",
    database: over,
    auditStore,
    credentials: vault,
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

/** Ce que Google a reçu à son point de révocation pour cette personne. */
const googleRevocationsOf = (userId: string) =>
  sent
    .filter(
      (request) =>
        request.url === GOOGLE_REVOKE &&
        request.form.token === tokenOf("google-drive", userId),
    )
    .map((request) => request.form.token);

/** #522 : Google Drive, remis en place s'il a été retiré par un test précédent. */
async function installed(serverId: "google-drive") {
  await database
    .insert(mcpServers)
    .values({
      id: serverId,
      title: "Google Drive",
      vendor: "Google",
      url: "https://www.googleapis.com/drive/v3",
      provenance: "first-party",
    })
    .onConflictDoNothing();
}

/** #522 : les routes des connecteurs, un administrateur connecté (retirer un connecteur). */
function adminRoutes(over: PluginStore) {
  const session: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", {
      id: ADMIN,
      email: `${ADMIN}@example.test`,
      role: "admin",
    } as never);
    await next();
  };
  return new Hono().route(
    "/api/plugins",
    createPluginRoutes(over, session, async () => true),
  );
}

/** #522 : un registre qui refuse les `count` premières lignes de ce genre, puis écrit. */
function failingFirst(eventType: string, count = 1): AuditStore {
  const real = createAuditStore(database);
  let refused = 0;
  return {
    insert: async (event) => {
      if (event.eventType === eventType && refused < count) {
        refused += 1;
        throw new Error("le registre est indisponible");
      }
      await real.insert(event);
    },
  };
}

/**
 * Revue de la PR 541 : un coffre qui refuse de révoquer cet identifiant, et révoque les autres.
 * `revokeHeldTokenUnderLock` y passe par `credentials.revoke(id, transaction)`, et le retrait d'un
 * connecteur y révoque l'identifiant du connecteur lui-même.
 */
function vaultFailingOn(credentialId: string): Vault {
  const real = createCredentialStore(database);
  return {
    ...real,
    revoke: async (id, executor) => {
      if (id === credentialId) throw new Error("le coffre est indisponible");
      return real.revoke(id, executor);
    },
  };
}

/** #522 : ce que `console.error` a écrit pendant `run`, et ce que `run` a rendu. */
async function errorsDuring<T>(run: () => T | Promise<T>) {
  const logged: string[] = [];
  const spy = spyOn(console, "error").mockImplementation((line: unknown) => {
    logged.push(String(line));
  });
  try {
    return { result: await run(), logged };
  } finally {
    spy.mockRestore();
  }
}

/** L'application entière, un administrateur connecté : la route d'Identifiants › Révoquer. */
function adminApp(
  over: PluginStore,
  credentialAudit: AuditStore = createAuditStore(database),
) {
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
    credentialAudit,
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
    if (url === GOOGLE_REVOKE && googleGate) {
      googleEntered = true;
      await googleGate;
    }
    return new Response(null, { status: 200 });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  exchangeGate = null;
  exchangeEntered = false;
  revocationGate = null;
  revocationEntered = false;
  googleGate = null;
  googleEntered = false;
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
      // #522 : et le registre qui n'a pas pu l'inscrire, dit à part.
      notRecorded: true,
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

describe("#522, point 4 : le retrait d'un connecteur pendant la déconnexion de la personne", () => {
  test("le retrait attend le verrou, puis trouve le jeton révoqué : une seule révocation, une seule ligne au registre", async () => {
    await installed("google-drive");
    await connect("google-drive", halId);
    const { remover, applicationName } = namedStore("retrait_connecteur_deco");
    let release = () => {};
    googleGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const disconnecting = store.disconnectOwnConnection({
      serverId: "google-drive",
      userId: halId,
    });
    let removing: Promise<unknown> = Promise.resolve();
    let first: string | null = null;
    try {
      expect(await firstOf({ révocation: () => googleEntered })).toBe(
        "révocation",
      );
      removing = remover.removeServer("google-drive", ADMIN).then(
        (result) => result,
        (error: unknown) => error,
      );
      // Sans le verrou, le retrait lit le jeton et le présente à son tour chez Google.
      first = await firstOf({
        "seconde révocation": () => googleRevocationsOf(halId).length > 1,
        verrou: () => blockedOn(applicationName),
      });
    } finally {
      release();
      googleGate = null;
      await disconnecting;
    }

    // Le retrait a attendu la déconnexion, puis trouvé le jeton révoqué (`held: false`) : il n'en
    // dit rien de plus, ni chez Google, ni au registre.
    expect(first).toBe("verrou");
    expect(await removing).toEqual({});
    expect(googleRevocationsOf(halId)).toHaveLength(1);
    const rows = await disconnectionsOf(halId, "google-drive");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.payload).toMatchObject({
      reason: "self",
      vendorRevocationRequested: true,
    });
  });
});

describe("#522, point 1 : un registre qui échoue n'arrête plus le retrait", () => {
  test("retirer une personne : le registre refuse une ligne, l'autre accès est retiré quand même, et le retrait le compte", async () => {
    await installed("google-drive");
    await connect("google-drive", eveId);
    // Un second accès de la même personne : sa messagerie, rangée sous le même genre.
    const mailbox = await createCredentialStore(database).create({
      kind: "mcp_user_token",
      provider: "messagerie",
      keyId: eveId,
      metadata: {},
      ...(await sealCredential(ENCRYPTION_KEY, `imap-${suite}`)),
    });

    const { result, logged } = await errorsDuring(() =>
      storeOver(
        database,
        failingFirst("mcp.account_disconnected"),
      ).retireConnectionsFor(eveId, ADMIN),
    );

    // Les deux accès sont retirés, l'un sans ligne au registre, et le retrait le dit.
    expect(result).toEqual({ retired: 2, notRecorded: 1 });
    expect(googleRevocationsOf(eveId)).toEqual([
      tokenOf("google-drive", eveId),
    ]);
    expect(await liveVaultRows("google-drive", eveId)).toEqual([]);
    const [stillLive] = await database
      .select({ revokedAt: credentials.revokedAt })
      .from(credentials)
      .where(eq(credentials.id, mailbox.id));
    expect(stillLive?.revokedAt).not.toBeNull();
    const recorded = [
      ...(await disconnectionsOf(eveId, "google-drive")),
      ...(await disconnectionsOf(eveId, "messagerie")),
    ];
    expect(recorded).toHaveLength(1);
    // Le journal du serveur garde la ligne manquée : qui, quoi ; ni jeton ni adresse.
    const lines = logged.filter((entry) =>
      entry.includes("connector-retire-not-recorded"),
    );
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
      type: "connector-retire-not-recorded",
      event: "mcp.account_disconnected",
      payload: { owner: eveId, reason: "person_removed", actor: ADMIN },
    });
    const written = logged.join("\n");
    expect(written).not.toContain(tokenOf("google-drive", eveId));
    expect(written).not.toContain(`imap-${suite}`);
    expect(written).not.toContain("googleapis");
  });

  test("retirer le connecteur : le registre refuse la première personne, la suivante est retirée quand même, et la route le compte", async () => {
    await installed("google-drive");
    await connect("google-drive", fayId);
    await connect("google-drive", gusId);

    const { result: response, logged } = await errorsDuring(() =>
      adminRoutes(
        storeOver(database, failingFirst("mcp.account_disconnected")),
      ).request("/api/plugins/servers/google-drive", { method: "DELETE" }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, notRecorded: 1 });
    // Les deux personnes : révoquées chez Google et au coffre, et le connecteur est retiré.
    expect(googleRevocationsOf(fayId)).toEqual([
      tokenOf("google-drive", fayId),
    ]);
    expect(googleRevocationsOf(gusId)).toEqual([
      tokenOf("google-drive", gusId),
    ]);
    expect(await liveVaultRows("google-drive", fayId)).toEqual([]);
    expect(await liveVaultRows("google-drive", gusId)).toEqual([]);
    expect(
      await database
        .select({ id: mcpServers.id })
        .from(mcpServers)
        .where(eq(mcpServers.id, "google-drive")),
    ).toEqual([]);
    const recorded = [
      ...(await disconnectionsOf(fayId, "google-drive")),
      ...(await disconnectionsOf(gusId, "google-drive")),
    ];
    expect(recorded).toHaveLength(1);
    const lines = logged.filter((entry) =>
      entry.includes("connector-removal-not-recorded"),
    );
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
      type: "connector-removal-not-recorded",
      event: "mcp.account_disconnected",
      target: "google-drive",
      payload: { reason: "mcp_server_removed" },
    });
    const written = logged.join("\n");
    expect(written).not.toContain(tokenOf("google-drive", fayId));
    expect(written).not.toContain(tokenOf("google-drive", gusId));
    expect(written).not.toContain("googleapis");
    // Revue de la PR 541 : ni l'adresse de l'administrateur, que la route passe au retrait et que
    // le registre garde.
    expect(written).not.toContain(`${ADMIN}@`);
  });
});

describe("Revue de la PR 541 : seule l'inscription au registre est rattrapée, pas une panne du coffre", () => {
  test("retirer une personne : le coffre qui échoue fait échouer le retrait, qui ne compte pas de registre manqué", async () => {
    await installed("google-drive");
    await connect("google-drive", ivyId);
    const [held] = await liveVaultRows("google-drive", ivyId);

    await expect(
      storeOver(
        database,
        createAuditStore(database),
        vaultFailingOn(held?.id ?? ""),
      ).retireConnectionsFor(ivyId, ADMIN),
    ).rejects.toThrow("le coffre est indisponible");

    // Le jeton est encore au coffre : un second retrait le trouvera. Rien n'est dit retiré.
    expect(await liveVaultRows("google-drive", ivyId)).toHaveLength(1);
    expect(await disconnectionsOf(ivyId, "google-drive")).toEqual([]);
  });

  test("retirer le connecteur : le coffre qui échoue sur un jeton fait échouer le retrait, et le connecteur reste", async () => {
    await installed("google-drive");
    await connect("google-drive", jonId);
    const [held] = await liveVaultRows("google-drive", jonId);

    const { result: response } = await errorsDuring(() =>
      adminRoutes(
        storeOver(
          database,
          createAuditStore(database),
          vaultFailingOn(held?.id ?? ""),
        ),
      ).request("/api/plugins/servers/google-drive", { method: "DELETE" }),
    );

    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(await response.json()).not.toHaveProperty("notRecorded");
    expect(await liveVaultRows("google-drive", jonId)).toHaveLength(1);
    expect(await disconnectionsOf(jonId, "google-drive")).toEqual([]);
    expect(
      await database
        .select({ id: mcpServers.id })
        .from(mcpServers)
        .where(eq(mcpServers.id, "google-drive")),
    ).toEqual([{ id: "google-drive" }]);
  });

  test("retirer le connecteur : le coffre qui échoue sur l'identifiant du connecteur fait échouer le retrait, et le connecteur reste", async () => {
    await installed("google-drive");
    const own = await createCredentialStore(database).create({
      kind: "mcp",
      provider: "google-drive",
      keyId: `google-drive-${suite}`,
      metadata: {},
      ...(await sealCredential(ENCRYPTION_KEY, `cle-${suite}`)),
    });
    await database
      .update(mcpServers)
      .set({ credentialId: own.id })
      .where(eq(mcpServers.id, "google-drive"));

    try {
      const { result: response } = await errorsDuring(() =>
        adminRoutes(
          storeOver(
            database,
            createAuditStore(database),
            vaultFailingOn(own.id),
          ),
        ).request("/api/plugins/servers/google-drive", { method: "DELETE" }),
      );

      expect(response.status).toBeGreaterThanOrEqual(500);
      expect(await response.json()).not.toHaveProperty("notRecorded");
      const [stillOwn] = await database
        .select({ revokedAt: credentials.revokedAt })
        .from(credentials)
        .where(eq(credentials.id, own.id));
      expect(stillOwn?.revokedAt).toBeNull();
      expect(
        await database
          .select({ credentialId: mcpServers.credentialId })
          .from(mcpServers)
          .where(eq(mcpServers.id, "google-drive")),
      ).toEqual([{ credentialId: own.id }]);
    } finally {
      await database
        .update(mcpServers)
        .set({ credentialId: null })
        .where(eq(mcpServers.id, "google-drive"));
      await database.delete(credentials).where(eq(credentials.id, own.id));
    }
  });
});

describe("#522, point 2 : la révocation générique dont le registre échoue", () => {
  test("l'identifiant est révoqué et la route le dit, avec le registre en échec à part, au lieu d'un 500", async () => {
    const key = await createCredentialStore(database).create({
      kind: "connector",
      provider: `verrou-cle-${suite}`,
      keyId: `verrou-cle-${suite}`,
      metadata: {},
      ...(await sealCredential(ENCRYPTION_KEY, `cle-secrete-${suite}`)),
    });
    try {
      const { result: response, logged } = await errorsDuring(() =>
        adminApp(store, failingFirst("credential.revoked")).request(
          `http://openbot.test/api/admin/credentials/${key.id}/revoke`,
          {
            method: "POST",
          },
        ),
      );

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        credential: { id: key.id },
        notRecorded: true,
      });
      const [row] = await database
        .select({ revokedAt: credentials.revokedAt })
        .from(credentials)
        .where(eq(credentials.id, key.id));
      expect(row?.revokedAt).not.toBeNull();
      expect(await revocationsOf(key.id)).toEqual([]);
      const line = logged.find((entry) =>
        entry.includes("credential-revoke-not-recorded"),
      );
      expect(JSON.parse(line ?? "{}")).toMatchObject({
        type: "credential-revoke-not-recorded",
        credential: key.id,
        actor: ADMIN,
      });
      expect(logged.join("\n")).not.toContain(`cle-secrete-${suite}`);
    } finally {
      await database.delete(credentials).where(eq(credentials.id, key.id));
    }
  });
});

describe("#522, point 6 : la page Identifiants nomme le connecteur et la personne", () => {
  test("le titre du connecteur et le nom de la personne, ou son adresse, et rien d'autre", async () => {
    await installed("google-drive");
    const unnamed = `verrou_sans_nom_${suite}`;
    await database
      .insert(users)
      .values({
        id: unnamed,
        email: `${unnamed}@example.test`,
        name: null,
        emailVerified: true,
      })
      .onConflictDoNothing();
    try {
      const base = { metadata: {}, revokedAt: null };
      const rows = [
        {
          ...base,
          id: "a",
          kind: "mcp_user_token" as const,
          provider: "google-drive",
          keyId: anaId,
        },
        {
          ...base,
          id: "b",
          kind: "mcp_user_token" as const,
          provider: "google-drive",
          keyId: unnamed,
        },
        // Ni connecteur ni personne : la clé d'un modèle reste telle quelle.
        {
          ...base,
          id: "c",
          kind: "model" as const,
          provider: "albert",
          keyId: anaId,
        },
        // Un connecteur retiré, une personne effacée : rien à nommer, la page garde les clés.
        {
          ...base,
          id: "d",
          kind: "mcp_user_token" as const,
          provider: `retire-${suite}`,
          keyId: `efface-${suite}`,
        },
      ];

      const listed = await createCredentialAdminService(
        ENCRYPTION_KEY,
        { ...createCredentialStore(database), list: async () => rows },
        createAuditStore(database),
        {},
        credentialNamesReader(database),
      ).list();

      expect(listed).toEqual([
        { ...rows[0], providerName: "Google Drive", ownerName: anaId },
        {
          ...rows[1],
          providerName: "Google Drive",
          ownerName: `${unnamed}@example.test`,
        },
        rows[2],
        rows[3],
      ]);
    } finally {
      await database.delete(users).where(eq(users.id, unnamed));
    }
  });
});
