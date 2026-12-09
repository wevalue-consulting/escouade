// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { SECRET_HIDDEN_ON_CARD } from "../src/approvals/always-ask";
import { createApprovalRoutes } from "../src/approvals/routes";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import type { ApprovalContinuation } from "../src/approvals/types";
import { createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { botSeat } from "../src/computer/computer-key";
import { createComputerGateway } from "../src/computer/gateway";
import { createHeadlessComputerTools } from "../src/computer/headless-tools";
import type { PolicyStore } from "../src/computer/policy-store";
import { createComputerRoutes } from "../src/computer/routes";
import { createDatabase } from "../src/db/client";
import { auditEvents, users } from "../src/db/schema/core";
import { workItems } from "../src/db/schema/work";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Escouade (#794, suite de #721) : une adresse ou une commande de l'ordinateur des collègues IA dont
 * la carte masquerait un secret, devant la vraie porte des validations, son vrai magasin et le vrai
 * registre.
 *
 * La personne a demandé qu'on lui demande : « Demander avant les changements » pour la commande, et
 * une règle « Demander » pour les navigations. Avant ce refus, la carte s'ouvrait, masquait le secret,
 * et « Autoriser une fois » le faisait partir en clair. Maintenant, rien n'atteint l'ordinateur, aucune
 * carte ne s'ouvre, et la ligne du registre, en base, garde l'adresse ou la commande masquées. Sans
 * secret, la carte s'ouvre comme avant.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `secret-adresse-commande-${randomUUID()}`;
const owner = `${prefix}-personne`;
const store = createApprovalStore(database);
const reached: string[] = [];

const gateway = createComputerGateway({
  provider: {
    name: "test",
    isolation: "per-person",
    locate: async () => "http://agent-computer:4100",
    status: async (seat) => ({ botId: seat.botId, state: "ready" }),
    list: async () => [],
    stop: async () => ({ wasRunning: true }),
    reset: async () => ({ cleared: true }),
  },
  auditStore: createAuditStore(database),
  policy: () => ({ mode: "enforce", allow: ["true"], deny: [] }),
  approvalGate: (candidate) => service.gate(candidate),
  fetchImpl: (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    const body = typeof init?.body === "string" ? init.body : "";
    reached.push(`${path} ${body}`.trim());
    if (path === "/navigate")
      return Response.json({
        url: (JSON.parse(body) as { url: string }).url,
        title: "Rapport",
        text: "",
        truncated: false,
        elapsedMs: 1,
      });
    if (path === "/exec")
      return Response.json({
        stdout: "",
        stderr: "",
        exitCode: 0,
        timedOut: false,
        truncated: false,
        elapsedMs: 1,
      });
    return Response.json({ error: `Unexpected ${path}` }, { status: 404 });
  }) as unknown as typeof fetch,
});

const run = (snapshot: ApprovalContinuation, botId: string) => {
  const tool = createHeadlessComputerTools({
    gateway,
    seat: botSeat(botId),
    actor: { id: owner, userId: owner, initiator: { kind: "person" } },
  }).find((candidate) => candidate.definition.name === snapshot.toolName);
  if (!tool) throw new Error("no tool");
  return tool.execute(snapshot.args, {
    toolCallId: snapshot.toolCallId,
    signal: new AbortController().signal,
  });
};
const service = createApprovalService(store, undefined, (_actor, bot, snap) =>
  run(snap, bot),
);

const asOwner: MiddlewareHandler<{ Variables: AppVariables }> = async (
  context,
  next,
) => {
  context.set("actor", {
    id: owner,
    email: `${owner}@example.test`,
    role: "user",
  });
  await next();
};

/** La conversation de la personne : l'appel du collègue IA, porté à la route des validations. */
const approvals = new Hono<{ Variables: AppVariables }>();
approvals.route("/api/approvals", createApprovalRoutes(service, asOwner));
const inConversation = (bot: string, toolName: string, args: unknown) => {
  const toolCallId = randomUUID();
  const continuation: ApprovalContinuation = {
    runId: randomUUID(),
    threadId: `${prefix}-fil-${randomUUID()}`,
    toolCallId,
    toolName,
    args: args as Record<string, unknown>,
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
            function: { name: toolName, arguments: JSON.stringify(args) },
          },
        ],
      },
    ],
    state: {},
    context: [],
    forwardedProps: {},
  };
  return approvals.request(`/api/approvals/computer/${bot}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(continuation),
  });
};

/** Sans conversation : la route directe de l'ordinateur. */
const computer = createComputerRoutes(
  gateway,
  {} as PolicyStore,
  asOwner,
  async () => true,
);
const direct = (bot: string, path: string, body: unknown) =>
  computer.request(`http://openbot.test/${bot}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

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
  // Une règle « Demander » pour les navigations, qui sinon passent sans carte.
  await store.policy?.createRule(owner, {
    botId: "*",
    toolRef: "computer_navigate",
    effect: "*",
    scope: "*",
    behaviour: "ask",
  });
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

describe("une adresse ou une commande qui cache un secret, devant la vraie porte (#794)", () => {
  test("une commande qui porte un jeton est refusée avant la carte que la personne avait demandée : rien n'est lancé, et le registre la garde masquée", async () => {
    const bot = `${prefix}-commande`;
    reached.length = 0;
    const before = (await store.list(owner)).length;
    const response = await inConversation(bot, "computer_run_command", {
      command:
        'curl -H "Authorization: Bearer zz794integration" https://api.example.org/rapport',
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: SECRET_HIDDEN_ON_CARD,
    });
    expect(reached).toEqual([]);
    expect(await store.list(owner)).toHaveLength(before);
    const rows = await trailFor(bot);
    expect(rows).toEqual([
      {
        eventType: "computer.action_refused",
        payload: expect.objectContaining({
          action: "computer_run_command",
          command:
            'curl -H "Authorization: Bearer [private value] https://api.example.org/rapport',
          refusal: "secret_hidden_on_card",
          reason: SECRET_HIDDEN_ON_CARD,
        }),
      },
    ]);
    expect(JSON.stringify(rows)).not.toContain("zz794");
  });

  test("la même commande sans jeton ouvre sa carte, comme avant", async () => {
    const bot = `${prefix}-commande-propre`;
    reached.length = 0;
    const response = await inConversation(bot, "computer_run_command", {
      command: "curl -s https://api.example.org/rapport",
    });

    expect(response.status).toBe(202);
    const { approvalId } = (await response.json()) as { approvalId: string };
    expect(approvalId).toEqual(expect.any(String));
    expect(reached).toEqual([]);
    expect((await trailFor(bot)).map((row) => row.eventType)).toEqual([
      "approval.evaluated",
    ]);
  });

  test("une adresse qui porte un jeton est refusée avant la carte que la règle demandait : rien n'est ouvert, et le registre la garde masquée", async () => {
    const bot = `${prefix}-adresse`;
    reached.length = 0;
    const before = (await store.list(owner)).length;
    const response = await inConversation(bot, "computer_navigate", {
      url: "https://api.example.org/rapport?token=zz794integration",
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: SECRET_HIDDEN_ON_CARD,
    });
    expect(reached).toEqual([]);
    expect(await store.list(owner)).toHaveLength(before);
    const rows = await trailFor(bot);
    expect(rows).toEqual([
      {
        eventType: "computer.action_refused",
        payload: expect.objectContaining({
          action: "computer_navigate",
          page: "https://api.example.org/rapport?token=[private value]",
          refusal: "secret_hidden_on_card",
        }),
      },
    ]);
    expect(JSON.stringify(rows)).not.toContain("zz794");
  });

  test("la même adresse sans jeton ouvre sa carte, comme avant", async () => {
    const bot = `${prefix}-adresse-propre`;
    reached.length = 0;
    const response = await inConversation(bot, "computer_navigate", {
      url: "https://api.example.org/rapport?trimestre=4",
    });

    expect(response.status).toBe(202);
    expect(reached).toEqual([]);
    expect((await trailFor(bot)).map((row) => row.eventType)).toEqual([
      "approval.evaluated",
    ]);
  });

  test("sans conversation, par la route directe, l'une et l'autre sont refusées (403) : rien n'est ouvert ni lancé", async () => {
    for (const [path, body] of [
      ["/navigate", { url: "https://api.example.org/x?api_key=zz794direct" }],
      ["/exec", { command: "API_KEY=zz794direct python3 export.py" }],
    ] as const) {
      const bot = `${prefix}-direct-${path.slice(1)}`;
      reached.length = 0;
      const response = await direct(bot, path, body);

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        error: SECRET_HIDDEN_ON_CARD,
      });
      expect(reached).toEqual([]);
      const rows = await trailFor(bot);
      expect(rows.map((row) => row.eventType)).toEqual([
        "computer.action_refused",
      ]);
      expect(JSON.stringify(rows)).not.toContain("zz794");
    }
  });
});
