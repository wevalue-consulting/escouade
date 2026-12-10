// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { SECRET_HIDDEN_ON_CARD } from "../src/approvals/always-ask";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalContinuation,
  type HostCommandPolicy,
  withApprovalContext,
} from "../src/approvals/types";
import { createAuditStore } from "../src/audit";
import { createDatabase } from "../src/db/client";
import { auditEvents, users } from "../src/db/schema/core";
import { workItems } from "../src/db/schema/work";
import {
  createHostAccessBroker,
  type HostAccessBroker,
} from "../src/host-access/broker";
import { hostAccessTools } from "../src/host-access/tools";
import { REFUSAL_MARKER } from "../src/plugins/tools";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Escouade (#800, suite de #794) : une commande sur l'ordinateur de la personne dont la carte
 * masquerait un secret, devant la vraie porte des validations, son vrai magasin et le vrai registre.
 *
 * La personne a demandé qu'on lui demande (« Demander avant les changements ») : une commande ouvre
 * sa carte. Avant ce refus, la carte masquait le jeton, et « Autoriser une fois » lançait la commande
 * avec le jeton en clair. Maintenant, rien ne part au bureau, aucune carte ne s'ouvre, et la ligne du
 * registre, en base, garde la commande masquée. Sans secret, la carte s'ouvre comme avant.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `commande-hote-secret-${randomUUID()}`;
const owner = `${prefix}-personne`;
const store = createApprovalStore(database);
const service = createApprovalService(store);
const auditStore = createAuditStore(database);

function brokerFor(bot: string, policy: HostCommandPolicy): HostAccessBroker {
  const broker = createHostAccessBroker(Date.now, {
    approvalGate: (candidate) => service.gate(candidate),
    commandPolicy: async () => policy,
  });
  broker.rememberGrant({
    id: `${bot}-dossier`,
    botId: bot,
    actorId: owner,
    displayName: "Rapports",
    revoked: false,
  });
  // Le bureau est là : la commande est offerte.
  broker.nextDesktopOperation();
  return broker;
}

/** L'appel du collègue IA, dans sa conversation, où la porte peut demander. */
function inConversation(
  broker: HostAccessBroker,
  bot: string,
  command: string,
): Promise<unknown> {
  const args = { grantId: `${bot}-dossier`, command };
  const tool = hostAccessTools({
    broker,
    botId: bot,
    actorId: owner,
    auditStore,
    initiator: { kind: "person" },
  }).find((candidate) => candidate.name === "host_run_command");
  if (!tool) throw new Error("host_run_command n'est pas offert");
  const toolCallId = randomUUID();
  const continuation: ApprovalContinuation = {
    runId: randomUUID(),
    threadId: `${prefix}-fil-${randomUUID()}`,
    toolCallId,
    toolName: "host_run_command",
    args,
    messages: [
      { id: "u1", role: "user", content: "Récupère le rapport" },
      {
        id: "a1",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: toolCallId,
            type: "function",
            function: {
              name: "host_run_command",
              arguments: JSON.stringify(args),
            },
          },
        ],
      },
    ],
    state: {},
    context: [],
    forwardedProps: {},
  };
  // Sans ce refus, l'appel attendrait le bureau : le test le dit tout de suite.
  return Promise.race([
    withApprovalContext(continuation, () => tool.execute(args)).catch(
      (error: unknown) => error,
    ),
    Bun.sleep(1_000).then(() => "en attente du bureau"),
  ]);
}

/** Toutes les lignes que les actions de ce collègue IA ont laissées au registre, en base. */
async function trailFor(bot: string) {
  return database
    .select({ eventType: auditEvents.eventType, payload: auditEvents.payload })
    .from(auditEvents)
    .where(eq(sql<string>`${auditEvents.payload} ->> 'bot'`, bot))
    .orderBy(asc(auditEvents.createdAt));
}

beforeAll(async () => {
  await database
    .insert(users)
    .values({ id: owner, email: `${owner}@example.test` });
  // « Demander avant les changements » : une commande demande.
  await store.setEnabled(owner, true);
});

afterAll(async () => {
  const ids = (await store.list(owner)).map((request) => request.id);
  if (ids.length)
    await database
      .delete(workItems)
      .where(
        and(eq(workItems.kind, "approval.resume"), inArray(workItems.key, ids)),
      );
  await database.delete(users).where(eq(users.id, owner));
  await database.$client.close();
});

describe("une commande sur l'ordinateur de la personne qui cache un secret, devant la vraie porte (#800)", () => {
  for (const policy of ["ask", "allow"] as const) {
    test(`réglage des commandes « ${policy} » : refusée avant la carte, rien ne part au bureau, et le registre la garde masquée`, async () => {
      const bot = `${prefix}-secret-${policy}`;
      const broker = brokerFor(bot, policy);
      const before = (await store.list(owner)).length;

      const answer = await inConversation(
        broker,
        bot,
        'curl -H "Authorization: Bearer zz800integration" https://api.example.org/rapport',
      );

      expect(answer).toBe(`${REFUSAL_MARKER} ${SECRET_HIDDEN_ON_CARD}`);
      expect(await store.list(owner)).toHaveLength(before);
      expect(broker.nextDesktopOperation()).toBeNull();
      const rows = await trailFor(bot);
      expect(rows).toEqual([
        {
          eventType: "computer.action_refused",
          payload: expect.objectContaining({
            action: "host/run_command",
            folder: "Rapports",
            command:
              'curl -H "Authorization: Bearer [private value] https://api.example.org/rapport',
            refusal: "secret_hidden_on_card",
          }),
        },
      ]);
      expect(JSON.stringify(rows)).not.toContain("zz800");
    });
  }

  test("la même commande sans jeton ouvre sa carte, comme avant", async () => {
    const bot = `${prefix}-propre`;
    const broker = brokerFor(bot, "ask");
    const before = (await store.list(owner)).length;

    const answer = await inConversation(
      broker,
      bot,
      "curl -s https://api.example.org/rapport",
    );

    expect(answer).toBeInstanceOf(HeadlessToolSuspension);
    const requests = await store.list(owner);
    expect(requests).toHaveLength(before + 1);
    expect(
      requests.find((request) => request.action.botId === bot),
    ).toMatchObject({
      status: "pending",
      action: {
        toolRef: "host/run_command",
        target: { command: "curl -s https://api.example.org/rapport" },
      },
    });
    expect(broker.nextDesktopOperation()).toBeNull();
    expect((await trailFor(bot)).map((row) => row.eventType)).toEqual([
      "approval.evaluated",
    ]);
  });
});
