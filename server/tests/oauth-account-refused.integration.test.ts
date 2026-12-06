// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createAuditStore } from "../src/audit";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import { auditEvents, credentials, users } from "../src/db/schema";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * #74 : ce que le retour d'un consentement lit et écrit dans la vraie base quand il compare le compte
 * rendu à la personne d'Escouade. L'adresse vient de `users` ; un refus va au registre, sans
 * l'adresse de l'autre compte ni aucun jeton, et rien n'entre dans le coffre.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const brunoId = `account_bruno_${suite}`;
const nobodyId = `account_nobody_${suite}`;
const serverId = `account-server-${suite}`;

const store = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore: createAuditStore(database),
  credentials: createCredentialStore(database),
  encryptionKey: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
});

beforeAll(async () => {
  await database.insert(users).values({
    id: brunoId,
    email: `bruno.${suite}@ministere.example`,
    name: brunoId,
    emailVerified: true,
  });
});

afterAll(async () => {
  // Le registre ne s'efface pas : ses lignes restent, sous un connecteur propre à ce passage.
  await database.delete(users).where(inArray(users.id, [brunoId]));
  await database.$client.close();
});

describe("le retour d'un consentement et la base", () => {
  test("l'adresse comparée est celle de la personne dans users, ou rien", async () => {
    expect(await store.connectingPersonEmail(brunoId)).toBe(
      `bruno.${suite}@ministere.example`,
    );
    expect(await store.connectingPersonEmail(nobodyId)).toBeNull();
  });

  test("un refus est inscrit au registre, avec qui, quoi et pourquoi, et rien d'autre", async () => {
    await store.recordAccountRefused({
      serverId,
      userId: brunoId,
      reason: "another_account",
    });
    const rows = await database
      .select({
        targetType: auditEvents.targetType,
        payload: auditEvents.payload,
      })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, "mcp.account_refused"),
          eq(auditEvents.targetId, serverId),
        ),
      );
    expect(rows).toEqual([
      {
        targetType: "mcp_server",
        payload: {
          actor: brunoId,
          server: serverId,
          reason: "another_account",
        },
      },
    ]);
    // Rien n'entre dans le coffre pour ce connecteur.
    const vault = await database
      .select({ id: credentials.id })
      .from(credentials)
      .where(sql`${credentials.provider} = ${serverId}`);
    expect(vault).toEqual([]);
  });
});

/**
 * #313 : le jeton d'un consentement refusé, révoqué chez le fournisseur, et ce que le registre en
 * garde. Google Drive sert d'exemple : son point de révocation est épinglé dans le catalogue, et le
 * faux `fetch` y répond ce que le test pose. Ses lignes du registre sont retrouvées par la personne,
 * propre à ce passage.
 */
describe("la révocation du jeton refusé et le registre", () => {
  const REFRESH_TOKEN = `rt-refusé-${suite}`;
  const CLIENT = { clientId: "escouade", clientSecret: `secret-${suite}` };

  async function revokeWith(
    serverIdToRevoke: string,
    answer: () => Response,
  ): Promise<{ outcome: unknown; sent: string[] }> {
    const sent: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: unknown) => {
      sent.push(String(input));
      return answer();
    }) as unknown as typeof fetch;
    try {
      const outcome = await store.revokeRefusedGrant({
        serverId: serverIdToRevoke,
        userId: brunoId,
        refreshToken: REFRESH_TOKEN,
        client: CLIENT,
      });
      return { outcome, sent };
    } finally {
      globalThis.fetch = realFetch;
    }
  }

  async function rowsOf(eventType: string, target: string) {
    return database
      .select({
        targetType: auditEvents.targetType,
        payload: auditEvents.payload,
      })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, eventType),
          eq(auditEvents.targetId, target),
          eq(sql<string>`${auditEvents.payload} ->> 'actor'`, brunoId),
        ),
      );
  }

  test("révoqué : le registre le dit, sans le jeton ni le client", async () => {
    const { outcome, sent } = await revokeWith(
      "google-drive",
      () => new Response(null, { status: 200 }),
    );
    expect(outcome).toEqual({ revoked: true });
    expect(sent).toEqual(["https://oauth2.googleapis.com/revoke"]);
    const rows = await rowsOf("mcp.refused_grant_revoked", "google-drive");
    expect(rows).toEqual([
      {
        targetType: "mcp_server",
        payload: { actor: brunoId, server: "google-drive" },
      },
    ]);
    expect(await rowsOf("mcp.refused_grant_left_live", "google-drive")).toEqual(
      [],
    );
  });

  test("un refus du fournisseur : le jeton reste valable chez lui, et le registre dit pourquoi", async () => {
    const { outcome } = await revokeWith(
      "google-drive",
      () => new Response('{"error":"invalid_token"}', { status: 400 }),
    );
    expect(outcome).toEqual({ revoked: false, why: "status_400" });
    const rows = await rowsOf("mcp.refused_grant_left_live", "google-drive");
    expect(rows).toEqual([
      {
        targetType: "mcp_server",
        payload: { actor: brunoId, server: "google-drive", why: "status_400" },
      },
    ]);
    // Ni le jeton, ni le secret du client, ni la réponse du fournisseur.
    const written = JSON.stringify(rows);
    expect(written).not.toContain(REFRESH_TOKEN);
    expect(written).not.toContain(CLIENT.clientSecret);
    expect(written).not.toContain("invalid_token");
  });

  test("sans point de révocation : rien ne part, et le registre le dit", async () => {
    // Un connecteur hors du catalogue n'a pas de point de révocation connu d'Escouade.
    const { outcome, sent } = await revokeWith(
      serverId,
      () => new Response(null, { status: 200 }),
    );
    expect(outcome).toEqual({ revoked: false, why: "no_revocation_url" });
    expect(sent).toEqual([]);
    expect(await rowsOf("mcp.refused_grant_left_live", serverId)).toEqual([
      {
        targetType: "mcp_server",
        payload: { actor: brunoId, server: serverId, why: "no_revocation_url" },
      },
    ]);
  });
});
