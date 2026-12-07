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
import {
  exchangeRefreshTokenOverHttp,
  revokeTokenOverHttp,
} from "../src/plugins/plugin-store/model";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { startFakeLaSuite } from "./support/fake-lasuite";

/**
 * #75 : le jeton Docs d'une personne est révoqué chez le fournisseur d'identité (RFC 7009) quand
 * Escouade cesse de le détenir, si l'exploitant a écrit `LASUITE_OIDC_REVOCATION_URL`.
 *
 * Deux chemins d'administrateur retirent un jeton Docs, éprouvés ici : une personne retirée
 * d'Escouade (`retireConnectionsFor`) et le connecteur retiré (`removeServer`). Le troisième, la
 * personne qui se déconnecte elle-même (#75), l'est dans `deconnexion-personne.integration.test.ts`,
 * contre le même faux fournisseur. Ce qui est réel : la configuration lue dans
 * l'environnement, le coffre chiffré, l'appel HTTP de révocation, le registre. Ce qui est simulé : le
 * fournisseur d'identité, qui tient ses jetons de rafraîchissement et oublie ceux qu'on révoque.
 *
 * Ce fichier retire le connecteur Docs : il veut une base où Docs n'est pas déjà installé, ce qui
 * est le cas de chaque part de la CI et d'une base de test neuve.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const ENCRYPTION_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const serverId = "lasuite-docs";
const suite = randomUUID().slice(0, 8);
const aliceId = `revoke_alice_${suite}`;
const brunoId = `revoke_bruno_${suite}`;
const carlaId = `revoke_carla_${suite}`;
const danId = `revoke_dan_${suite}`;
const emmaId = `revoke_emma_${suite}`;
const people = [aliceId, brunoId, carlaId, danId, emmaId];
const ADMIN = `revoke_admin_${suite}`;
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
/** Les jetons de rafraîchissement remis à chacun, tels que le coffre les détient. */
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

async function liveVaultRowsOf(userId: string) {
  return database
    .select({ id: credentials.id, revokedAt: credentials.revokedAt })
    .from(credentials)
    .where(
      and(
        eq(credentials.kind, "mcp_user_token"),
        eq(credentials.provider, serverId),
        eq(credentials.keyId, userId),
      ),
    )
    .then((rows) => rows.filter((row) => row.revokedAt === null));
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
  const configuration = {
    ...fake.environment(),
    LASUITE_OIDC_REVOCATION_URL: fake.revocationUrl,
  };
  for (const [key, value] of Object.entries(configuration)) {
    environmentBefore[key] = process.env[key];
    process.env[key] = value;
  }

  const [existing] = await database
    .select({ id: mcpServers.id })
    .from(mcpServers)
    .where(eq(mcpServers.id, serverId));
  if (existing) {
    throw new Error(
      "Docs est déjà installé sur cette base de test : ce fichier retire le connecteur, il veut une base où il ne l'est pas.",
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
    title: "Docs",
    vendor: "La Suite numérique",
    url: "https://docs.ailleurs.example/external_api/v1.0",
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

describe("une personne retirée d'Escouade", () => {
  test("son jeton est révoqué chez le fournisseur, une fois, et le registre le dit", async () => {
    await connect(aliceId, "alice");
    expect(fake.refreshTokenLive(issued.get(aliceId) ?? "")).toBe(true);

    await store.retireConnectionsFor(aliceId, ADMIN);

    const sent = sentFor(aliceId);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.get("token_type_hint")).toBe("refresh_token");
    expect(sent[0]?.get("client_id")).toBe(CLIENT.clientId);
    expect(sent[0]?.get("client_secret")).toBe(CLIENT.clientSecret);
    // Le fournisseur ne le renouvellera plus, et le coffre ne le détient plus.
    expect(fake.refreshTokenLive(issued.get(aliceId) ?? "")).toBe(false);
    expect(await liveVaultRowsOf(aliceId)).toEqual([]);

    const [row] = await disconnectionsOf(aliceId);
    expect(row).toMatchObject({
      reason: "person_removed",
      server: serverId,
      vendorRevocationRequested: true,
    });
    expect(row).not.toHaveProperty("revocationFailure");
  });

  test("un refus du fournisseur ne bloque pas le retrait, et le registre dit lequel", async () => {
    await connect(brunoId, "bruno");
    fake.failRevocationWith(503);
    try {
      await store.retireConnectionsFor(brunoId, ADMIN);
    } finally {
      fake.failRevocationWith(null);
    }

    expect(sentFor(brunoId)).toHaveLength(1);
    // Escouade ne le détient plus, mais le fournisseur le renouvellerait encore : le registre ne
    // prétend pas le contraire.
    expect(await liveVaultRowsOf(brunoId)).toEqual([]);
    expect(fake.refreshTokenLive(issued.get(brunoId) ?? "")).toBe(true);
    const [row] = await disconnectionsOf(brunoId);
    expect(row).toMatchObject({
      reason: "person_removed",
      vendorRevocationRequested: false,
      revocationFailure: "status_503",
    });
  });

  test("sans LASUITE_OIDC_REVOCATION_URL, rien ne part chez le fournisseur", async () => {
    await connect(carlaId, "carla");
    const before = fake.revocationRequests.length;
    const revocationUrl = process.env.LASUITE_OIDC_REVOCATION_URL;
    delete process.env.LASUITE_OIDC_REVOCATION_URL;
    try {
      await store.retireConnectionsFor(carlaId, ADMIN);
    } finally {
      process.env.LASUITE_OIDC_REVOCATION_URL = revocationUrl;
    }

    expect(fake.revocationRequests).toHaveLength(before);
    expect(await liveVaultRowsOf(carlaId)).toEqual([]);
    expect(fake.refreshTokenLive(issued.get(carlaId) ?? "")).toBe(true);
    const [row] = await disconnectionsOf(carlaId);
    expect(row).toMatchObject({ vendorRevocationRequested: false });
    expect(row).not.toHaveProperty("revocationFailure");
  });
});

describe("le connecteur Docs retiré par un administrateur", () => {
  test("le jeton de chaque personne est révoqué, avec le client lu avant qu'il ne soit retiré", async () => {
    await connect(danId, "dan");
    await connect(emmaId, "emma");

    await store.removeServer(serverId, ADMIN);

    for (const userId of [danId, emmaId]) {
      const sent = sentFor(userId);
      expect(sent).toHaveLength(1);
      expect(sent[0]?.get("client_id")).toBe(CLIENT.clientId);
      expect(sent[0]?.get("client_secret")).toBe(CLIENT.clientSecret);
      expect(fake.refreshTokenLive(issued.get(userId) ?? "")).toBe(false);
      expect(await liveVaultRowsOf(userId)).toEqual([]);
      const [row] = await disconnectionsOf(userId);
      expect(row).toMatchObject({
        reason: "mcp_server_removed",
        vendorRevocationRequested: true,
      });
    }
  });
});

describe("le registre", () => {
  test("ne porte ni un jeton ni le secret du client", async () => {
    const rows = await database
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, "mcp.account_disconnected"),
          inArray(sql<string>`${auditEvents.payload} ->> 'owner'`, people),
        ),
      );
    expect(rows).toHaveLength(people.length);
    const written = JSON.stringify(rows);
    for (const token of issued.values()) expect(written).not.toContain(token);
    expect(written).not.toContain(CLIENT.clientSecret);
    expect(written).not.toContain("refresh-");
  });
});

describe("l'appel de révocation", () => {
  test("une redirection est un échec, et elle n'est pas suivie", async () => {
    const followed: string[] = [];
    const elsewhere = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(request) {
        followed.push(request.url);
        return new Response(null, { status: 200 });
      },
    });
    const redirecting = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        return new Response(null, {
          status: 307,
          headers: { location: `http://127.0.0.1:${elsewhere.port}/revoke` },
        });
      },
    });
    try {
      const answer = await revokeTokenOverHttp({
        revocationUrl: `http://127.0.0.1:${redirecting.port}/revoke`,
        client: CLIENT,
        token: "refresh-quelquun-1",
        tokenTypeHint: "refresh_token",
      });
      expect(answer).toEqual({ ok: false, failure: "redirect" });
      expect(followed).toEqual([]);
    } finally {
      redirecting.stop(true);
      elsewhere.stop(true);
    }
  });

  test("seul un 200 vaut révocation", async () => {
    const answering = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch() {
        return new Response(null, { status: 204 });
      },
    });
    try {
      expect(
        await revokeTokenOverHttp({
          revocationUrl: `http://127.0.0.1:${answering.port}/revoke`,
          client: CLIENT,
          token: "refresh-quelquun-2",
          tokenTypeHint: "refresh_token",
        }),
      ).toEqual({ ok: false, failure: "status_204" });
    } finally {
      answering.stop(true);
    }
  });
});
