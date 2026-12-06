// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createAuditStore } from "../src/audit";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  auditEvents,
  credentials,
  mcpServers,
  mcpUserCredentials,
  users,
} from "../src/db/schema";
import { exchangeRefreshTokenOverHttp } from "../src/plugins/plugin-store/model";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { startFakeLaSuite } from "./support/fake-lasuite";

/**
 * Escouade (#76) : le jeton Fichiers d'une personne est révoqué chez le fournisseur d'identité
 * (RFC 7009) quand Escouade cesse de le détenir, comme celui de Docs (#75) : Fichiers est derrière
 * le même fournisseur et la même `LASUITE_OIDC_REVOCATION_URL`.
 *
 * Fichiers seul est configuré ici, sans Docs : la révocation suit la configuration de Fichiers. Le
 * fournisseur d'identité simulé est celui du faux Docs, qui tient ses jetons de rafraîchissement et
 * oublie ceux qu'on révoque.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const ENCRYPTION_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const serverId = "lasuite-drive";
const suite = randomUUID().slice(0, 8);
const aliceId = `drive_revoke_alice_${suite}`;
const brunoId = `drive_revoke_bruno_${suite}`;
const carlaId = `drive_revoke_carla_${suite}`;
const people = [aliceId, brunoId, carlaId];
const ADMIN = `drive_revoke_admin_${suite}`;
const CLIENT = {
  clientId: `escouade-${suite}`,
  clientSecret: `secret-${suite}`,
};

const fake = startFakeLaSuite({ documents: [] });

const store = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore: createAuditStore(database),
  credentials: createCredentialStore(database),
  encryptionKey: ENCRYPTION_KEY,
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
  exchangeRefreshToken: exchangeRefreshTokenOverHttp,
});

const environmentBefore: Record<string, string | undefined> = {};
const issued = new Map<string, string>();

async function connect(userId: string, owner: string) {
  const refreshToken = fake.issueRefreshToken(owner);
  issued.set(userId, refreshToken);
  await store.recordConnection({
    serverId,
    userId,
    refreshToken,
    scope: "openid offline_access",
  });
}

async function disconnectionsOf(userId: string) {
  return database
    .select({ payload: auditEvents.payload })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, "mcp.account_disconnected"),
        eq(sql<string>`${auditEvents.payload} ->> 'owner'`, userId),
      ),
    )
    .then((rows) => rows.map((row) => row.payload as Record<string, unknown>));
}

const sentFor = (userId: string) =>
  fake.revocationRequests.filter(
    (form) => form.get("token") === issued.get(userId),
  );

beforeAll(async () => {
  const { LASUITE_DOCS_URL, ...identity } = fake.environment();
  const configuration: Record<string, string | undefined> = {
    ...identity,
    // Fichiers seul : l'origine du faux sert d'adresse ; aucun appel n'y part dans ce fichier.
    LASUITE_DRIVE_URL: LASUITE_DOCS_URL,
    LASUITE_DOCS_URL: undefined,
    LASUITE_OIDC_REVOCATION_URL: fake.revocationUrl,
  };
  for (const [key, value] of Object.entries(configuration)) {
    environmentBefore[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }

  const [existing] = await database
    .select({ id: mcpServers.id })
    .from(mcpServers)
    .where(eq(mcpServers.id, serverId));
  if (existing) {
    throw new Error(
      "Fichiers est déjà installé sur cette base de test : ce fichier retire le connecteur, il veut une base où il ne l'est pas.",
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
  await database.insert(mcpServers).values({
    id: serverId,
    title: "Fichiers",
    vendor: "La Suite numérique",
    url: "https://fichiers.ailleurs.example/external_api/v1.0",
    provenance: "first-party",
  });
  await store.registerOAuthClient({ serverId, client: CLIENT, by: ADMIN });
});

afterAll(async () => {
  for (const [key, value] of Object.entries(environmentBefore)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await database
    .delete(mcpUserCredentials)
    .where(inArray(mcpUserCredentials.userId, people));
  await database
    .update(mcpServers)
    .set({ credentialId: null })
    .where(eq(mcpServers.id, serverId));
  await database.delete(credentials).where(
    sql`(${credentials.kind} = 'mcp_user_token' AND ${inArray(credentials.keyId, people)})
        OR (${credentials.kind} = 'mcp_oauth_client' AND ${credentials.provider} = ${serverId}
            AND ${credentials.metadata} ->> 'clientId' = ${CLIENT.clientId})`,
  );
  await database.delete(mcpServers).where(eq(mcpServers.id, serverId));
  await database.delete(users).where(inArray(users.id, [...people, ADMIN]));
  await database.$client.close();
  fake.stop();
});

describe("Fichiers : le jeton d'une personne révoqué chez le fournisseur d'identité", () => {
  test("une personne retirée d'Escouade : révoqué une fois, et le registre le dit", async () => {
    await connect(aliceId, "alice");
    await store.retireConnectionsFor(aliceId, ADMIN);
    const sent = sentFor(aliceId);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.get("token_type_hint")).toBe("refresh_token");
    expect(sent[0]?.get("client_id")).toBe(CLIENT.clientId);
    expect(fake.refreshTokenLive(issued.get(aliceId) ?? "")).toBe(false);
    const [row] = await disconnectionsOf(aliceId);
    expect(row).toMatchObject({
      reason: "person_removed",
      server: serverId,
      vendorRevocationRequested: true,
    });
  });

  test("le connecteur retiré par un administrateur : chaque jeton révoqué, avec le client lu avant", async () => {
    await connect(brunoId, "bruno");
    await connect(carlaId, "carla");
    await store.removeServer(serverId, ADMIN);
    for (const userId of [brunoId, carlaId]) {
      const sent = sentFor(userId);
      expect(sent).toHaveLength(1);
      expect(sent[0]?.get("client_id")).toBe(CLIENT.clientId);
      expect(sent[0]?.get("client_secret")).toBe(CLIENT.clientSecret);
      expect(fake.refreshTokenLive(issued.get(userId) ?? "")).toBe(false);
      const [row] = await disconnectionsOf(userId);
      expect(row).toMatchObject({
        reason: "mcp_server_removed",
        vendorRevocationRequested: true,
      });
    }
  });
});
