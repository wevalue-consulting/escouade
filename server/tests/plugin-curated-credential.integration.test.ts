import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { createAuditStore } from "../src/audit";
import { createDatabase } from "../src/db/client";
import { credentials, mcpServers, mcpTools } from "../src/db/schema";
import {
  CATALOGUE,
  serverCredentialKind,
  WEB_RESEARCH_VENDORS,
} from "../src/plugins/catalogue";
import {
  CustomServerRefusedError,
  createPluginStore,
} from "../src/plugins/store";
import { ouvrirGoogleDriveEtNotion } from "./support/applications-ouvertes";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { legacyEnvelope } from "./support/enveloppe-v1";

// Escouade (#205) : Google Drive et Notion ne sont offerts que nommés dans OPENBOT_CATALOGUE_APPS.
ouvrirGoogleDriveEtNotion();

/**
 * Which credential a curated server is allowed to be pointed at.
 *
 * `addCustomServer` was given this rule and `addServer`, one function above it, was not: it takes the
 * same `credentialId` from the same administrator's request and stored it unread. The two paths are
 * a pair, and a guard on one of them is a guard on the path somebody happened to look at.
 *
 * What is reachable today is narrower than the custom case and worth stating rather than dressing
 * up. `mcp_servers.credential_id` is a real foreign key, so an id naming nothing is refused by the
 * database, and the one entry in the catalogue is `user-oauth`, whose client is registered through
 * `registerOAuthClient` and sent to a pinned vendor address. What is left is a credential of the
 * wrong kind being accepted and spent, a malformed id arriving as a database error where a refusal
 * belongs, and the whole hole reopening the moment a fork re-adds a `deployment-bearer` vendor,
 * which the catalogue's own comment invites.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);

const store = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore: createAuditStore(database),
  credentials: {
    readSecret: async () => null,
    create: async () => {
      throw new Error("this suite does not write credentials");
    },
    revoke: async () => {
      throw new Error("this suite does not revoke credentials");
    },
  },
  encryptionKey: "x".repeat(44),
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
});

/** The catalogue key under test. Real, because which credential it takes is a property of the entry. */
const serverId = "google-drive";
const suffix = randomUUID().slice(0, 8);
const deploymentCredentialId = randomUUID();
const personalCredentialId = randomUUID();
const oauthClientCredentialId = randomUUID();

/**
 * Whether this deployment already had the server, and what it pointed at.
 *
 * The id is a real catalogue key rather than a suite-scoped one, so on a database somebody is using
 * it is their configured server. It is removed only when this suite is what created it, and left
 * pointing where it pointed before when it is not.
 */
let existing: { credentialId: string | null } | null = null;

beforeAll(async () => {
  const [row] = await database
    .select({ credentialId: mcpServers.credentialId })
    .from(mcpServers)
    .where(eq(mcpServers.id, serverId));
  existing = row ?? null;

  // Jamais lue : une enveloppe quelconque, à l'ancien format qui se lit partout.
  const encrypted = await legacyEnvelope(`${"A".repeat(43)}=`, "not-read-here");
  await database.insert(credentials).values([
    {
      id: deploymentCredentialId,
      kind: "mcp",
      provider: serverId,
      keyId: `mcp-${serverId}-${suffix}`,
      encryptedValue: encrypted,
      metadata: {},
    },
    {
      id: oauthClientCredentialId,
      kind: "mcp_oauth_client",
      provider: serverId,
      keyId: `oauth-client-${serverId}-${suffix}`,
      encryptedValue: encrypted,
      metadata: {},
    },
    {
      id: personalCredentialId,
      kind: "mcp_user_token",
      provider: serverId,
      // For a user token the key is the person, which is what makes one pickable by name from the
      // administrator's own credential list.
      keyId: `user_someone_else_${suffix}`,
      encryptedValue: encrypted,
      metadata: {},
    },
  ]);
});

afterAll(async () => {
  if (existing) {
    await database
      .update(mcpServers)
      .set({ credentialId: existing.credentialId })
      .where(eq(mcpServers.id, serverId));
  } else {
    await database.delete(mcpTools).where(eq(mcpTools.serverId, serverId));
    await database.delete(mcpServers).where(eq(mcpServers.id, serverId));
  }
  await database
    .delete(credentials)
    .where(
      inArray(credentials.id, [
        deploymentCredentialId,
        oauthClientCredentialId,
        personalCredentialId,
      ]),
    );
});

describe("a curated server may only be pointed at its own kind of credential", () => {
  test("somebody else's connector token is refused, and nothing is written", async () => {
    await expect(
      store.addServer({
        key: serverId,
        credentialId: personalCredentialId,
        by: "admin@example.com",
      }),
    ).rejects.toBeInstanceOf(CustomServerRefusedError);

    // The refusal has to stop the write, not merely report on it: a row here is a pointer the next
    // refresh dereferences.
    const rows = await database
      .select({ id: mcpServers.id })
      .from(mcpServers)
      .where(eq(mcpServers.id, serverId));
    expect(rows).toHaveLength(existing ? 1 : 0);
  });

  test("a deployment token is refused for a vendor reached as the person asking", async () => {
    // The right kind for a shared-token server and the wrong thing entirely for this one. Drive is
    // answered with each person's own grant, and the deployment's OAuth client is registered through
    // its own call, so there is no credential for this path to be given at all.
    await expect(
      store.addServer({
        key: serverId,
        credentialId: deploymentCredentialId,
        by: "admin@example.com",
      }),
    ).rejects.toBeInstanceOf(CustomServerRefusedError);
  });

  test("a malformed credential id is a refusal rather than a database error", async () => {
    // `credentials.id` is a uuid column, so a value that is not one makes the query itself fail and
    // the administrator gets a 500 where a refusal belongs. The same was true of the custom path
    // before its shape check, and it is the reason that check reads the shape before the lookup.
    const refused = store
      .addServer({
        key: serverId,
        credentialId: "not-a-uuid",
        by: "admin@example.com",
      })
      .catch((error: Error) => error);
    expect(await refused).toBeInstanceOf(CustomServerRefusedError);
  });

  test("adding it again leaves the registered OAuth client where it was", async () => {
    /*
     * `registerOAuthClient` keeps the client it minted in this column, and adding the server again
     * to change an instance host says nothing about that client. Clearing it orphaned a credential
     * row that nothing revokes and told everybody who had connected that the deployment has no
     * client registered, and there is no way to hand it back through this call now that a
     * `user-oauth` entry refuses a credential id.
     */
    await store.addServer({ key: serverId, by: "admin@example.com" });
    await database
      .update(mcpServers)
      .set({ credentialId: oauthClientCredentialId })
      .where(eq(mcpServers.id, serverId));

    await store.addServer({ key: serverId, by: "admin@example.com" });

    const [row] = await database
      .select({ credentialId: mcpServers.credentialId })
      .from(mcpServers)
      .where(eq(mcpServers.id, serverId));
    expect(row?.credentialId).toBe(oauthClientCredentialId);

    // Put it back, so the case below reads the column this suite left rather than this one.
    await database
      .update(mcpServers)
      .set({ credentialId: null })
      .where(eq(mcpServers.id, serverId));
  });

  test("adding the server without a credential still works", async () => {
    // The case that must keep passing, so the refusals above are a rule and not a wall. This is also
    // how the admin screen adds this vendor: it sends no credential and registers the OAuth client
    // afterwards.
    const added = await store.addServer({
      key: serverId,
      by: "admin@example.com",
    });
    expect(added.id).toBe(serverId);

    const [row] = await database
      .select({ credentialId: mcpServers.credentialId })
      .from(mcpServers)
      .where(eq(mcpServers.id, serverId));
    expect(row?.credentialId).toBeNull();
  });
});

/**
 * Every entry the catalogue actually holds, asked the same question.
 *
 * The shared-token branch cannot be reached today: the catalogue is frozen in code and its one entry
 * is reached as the person asking. Rather than add a seam to this store so a test can invent an
 * entry, the check is written over whatever the catalogue contains, so the branch starts being
 * exercised the moment somebody re-adds one of the vendors that were taken out. That is the review
 * where it matters, and this is the test that will be sitting there when it happens.
 */
describe("every curated entry is asked which credential it takes", () => {
  test("the catalogue's own entries decide it, whatever they are", async () => {
    expect(CATALOGUE.length).toBeGreaterThan(0);
    // Escouade : la recherche web est fermée par défaut ; elle est ouverte ici pour que chaque
    // entrée soit jugée sur sa clé, et non refusée avant d'y arriver. SearXNG aussi (#41).
    // Docs et Fichiers (La Suite) et Grist n'existent que configurés : une configuration https, pour
    // la même raison.
    const opened: Record<string, string> = {
      OPENBOT_WEB_RESEARCH_VENDORS: WEB_RESEARCH_VENDORS.join(","),
      SEARXNG_URL: "http://searxng.test:8080",
      LASUITE_DOCS_URL: "https://docs.ministere.example",
      LASUITE_OIDC_AUTHORIZATION_URL:
        "https://auth.ministere.example/realms/agents/protocol/openid-connect/auth",
      LASUITE_OIDC_TOKEN_URL:
        "https://auth.ministere.example/realms/agents/protocol/openid-connect/token",
      // Escouade (#76) : Fichiers, derrière le même fournisseur d'identité.
      LASUITE_DRIVE_URL: "https://fichiers.ministere.example",
      LASUITE_GRIST_URL: "https://grist.ministere.example",
      LASUITE_GRIST_API_KEY: "0123456789abcdef0123456789abcdef01234567",
      LASUITE_GRIST_ORG: "escouade",
      // Escouade (#5) : la messagerie n'existe que configurée, elle aussi.
      MESSAGERIE_IMAP_URL: "imaps://imap.ministere.example",
      MESSAGERIE_SMTP_URL: "smtps://smtp.ministere.example",
      MESSAGERIE_DOMAINES: "ministere.example",
      // Escouade (#1051) : l'agenda n'existe que configuré, lui aussi.
      AGENDA_CALDAV_URL: "https://agenda.ministere.example/",
      // Escouade (#11) : les collections Albert n'existent qu'avec l'adresse et la clé des modèles.
      OPENAI_BASE_URL: "https://albert.ministere.example/v1",
      OPENAI_API_KEY: "cle-albert-de-test",
      // Escouade (#874) : l'application « Données ouvertes », ouverte par sa source publique (le serveur
      // MCP de data.gouv.fr, #873, est retiré par #879).
      OPENBOT_PUBLIC_SOURCES: "donnees-ouvertes,legifrance",
      // Escouade (#1785) : Légifrance demande aussi les clés de PISTE.
      PISTE_CLIENT_ID: "identifiant-de-test",
      PISTE_CLIENT_SECRET: "secret-de-test",
    };
    const before = Object.fromEntries(
      Object.keys(opened).map((name) => [name, process.env[name]]),
    );
    Object.assign(process.env, opened);
    try {
      await everyEntryAsked();
    } finally {
      for (const [name, value] of Object.entries(before)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });
});

async function everyEntryAsked() {
  for (const entry of CATALOGUE) {
    const kind = serverCredentialKind(entry);

    if (kind === null) {
      // Takes none from the caller, so any id is refused, including one of the right kind.
      await expect(
        store.addServer({
          key: entry.key,
          credentialId: deploymentCredentialId,
          by: "admin@example.com",
        }),
      ).rejects.toBeInstanceOf(CustomServerRefusedError);
      continue;
    }

    // A shared-token entry takes the deployment's token for that server and nothing else. The
    // fixture credential belongs to a different server, so it is refused on ownership, which is
    // the branch a wrong pointer would take.
    await expect(
      store.addServer({
        key: entry.key,
        credentialId: deploymentCredentialId,
        by: "admin@example.com",
      }),
    ).rejects.toBeInstanceOf(CustomServerRefusedError);
  }
}

afterAll(async () => {
  await database.$client.close();
});
