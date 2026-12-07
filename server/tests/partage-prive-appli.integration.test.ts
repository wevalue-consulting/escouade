// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#458) : un envoi par application connectée que le contrôle du partage privé dit déjà
 * parti, sur un « Autoriser une fois » du propriétaire, ne repart pas, et ce n'est pas un refus : le
 * registre n'inscrit aucune ligne `mcp.call_rejected`, qui se lirait « refusé » pour un contenu parti.
 *
 * Réels : le magasin des applications (`callTool`) et le registre. Simulés : le contrôle du partage
 * privé, qui rend son verdict, et le transport vers l'application, qui compte ce qu'on lui confie.
 */
import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { createAuditStore } from "../src/audit";
import { createDatabase } from "../src/db/client";
import { agents, auditEvents, mcpServers, mcpTools } from "../src/db/schema";
import type { ConnectedAppBroker } from "../src/plugins/broker";
import { useComposioClient } from "../src/plugins/composio";
import { createPluginStore } from "../src/plugins/store";
import type { PrivateShareVerdict } from "../src/proactive/private-share";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
afterAll(async () => {
  await database.$client.close();
});
const suite = randomUUID().slice(0, 8);
const app = `slack-${suite}`;
const bot = `bot-${suite}`;
const owner = `owner-${suite}`;
const TOOL = "SLACK_SEND_MESSAGE";
const ref = `${app}/${TOOL}`;

const broker: ConnectedAppBroker = {
  authorizations: null,
  authProviderOf: async () => null,
  grantsFor: async () => [],
  listApps: async () => [],
  ensureAuthConfig: async () => "standing",
  deleteAuthConfig: async () => {},
  authorize: async () => ({
    redirectUrl: "https://vendor.example/consent",
    authorizationId: null,
  }),
  isConnected: async () => true,
  revoke: async () => true,
  connectionFields: async () => [],
  connectWithFields: async () => ({ accountId: "ca_1" }),
  revokeAccount: async () => {},
  accountName: async () => "owner",
  // Le compte est tenu chez le fournisseur : l'appel atteint le transport sans ligne de connexion.
  grantIsLocal: false,
};

/** Ce que le transport a reçu. */
const envoyes: unknown[] = [];
const verdicts: PrivateShareVerdict[] = [];

const store = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore: createAuditStore(database),
  credentials: {} as never,
  encryptionKey: "x".repeat(44),
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
  broker,
  deploymentId: `escouade-${suite}`,
  privateShareCheck: async () => {
    const verdict = verdicts.shift();
    if (!verdict) throw new Error("aucun verdict prévu");
    return verdict;
  },
});

async function clean() {
  await database.delete(mcpServers).where(eq(mcpServers.id, app));
  await database.delete(agents).where(eq(agents.id, bot));
}

beforeEach(async () => {
  await clean();
  envoyes.length = 0;
  verdicts.length = 0;
  useComposioClient({
    listActions: async () => [],
    execute: async (input) => {
      envoyes.push(input);
      return { successful: true, data: {}, error: null } as never;
    },
  });
  await database
    .insert(agents)
    .values({ id: bot, name: "Helper", type: "built_in", configuration: {} });
  await database.insert(mcpServers).values({
    id: app,
    title: "Slack",
    vendor: "Composio",
    url: `composio://${app}`,
    provenance: "composio",
    authScheme: "OAUTH2",
    accountMode: "personal",
  });
  await database.insert(mcpTools).values({
    serverId: app,
    name: TOOL,
    vendorName: TOOL,
    description: "Send a message.",
    effect: "write",
    version: "1",
  });
  await store.grant("mcp", ref, bot, `${owner}@example.test`);
});
afterEach(async () => {
  useComposioClient(null);
  await clean();
});

const envoi = () =>
  store.callTool({
    ref,
    args: { channel: "C458", text: "Les notes privées." },
    botId: bot,
    actorId: owner,
  });

async function refusInscrits() {
  return database
    .select({ payload: auditEvents.payload })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, "mcp.call_rejected"),
        eq(auditEvents.targetId, ref),
      ),
    );
}

test("un envoi déjà parti sur l'accord du propriétaire ne repart pas, et le registre n'y lit aucun refus", async () => {
  // Témoin : accordé, il part.
  verdicts.push({ status: "allowed", reason: "You allowed this share." });
  expect((await envoi()).isError).toBe(false);
  expect(envoyes).toHaveLength(1);

  const deja = "This was already shared once, with the owner's permission.";
  verdicts.push({ status: "sent", message: deja });
  await expect(envoi()).rejects.toThrow(deja);
  expect(envoyes).toHaveLength(1);
  expect(await refusInscrits()).toEqual([]);

  // Témoin : refusé, il ne part pas, et le registre l'inscrit.
  verdicts.push({
    status: "denied",
    message: "You declined sharing this with them. It was not sent.",
  });
  await expect(envoi()).rejects.toThrow("You declined");
  expect(envoyes).toHaveLength(1);
  expect(
    (await refusInscrits()).map(
      (row) => (row.payload as { refusal?: string }).refusal,
    ),
  ).toEqual(["private_share_denied"]);
});
