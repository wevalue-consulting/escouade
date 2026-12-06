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
