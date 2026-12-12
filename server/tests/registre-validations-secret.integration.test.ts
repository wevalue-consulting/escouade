// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { createApprovalRoutes } from "../src/approvals/routes";
import { backtestApprovalRules } from "../src/approvals/rule-backtest";
import {
  createApprovalService,
  DECLINED_BY_PERSON,
} from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalAction,
  type ApprovalContinuation,
  parseApprovalContinuation,
} from "../src/approvals/types";
import { createAuditReader, createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { botSeat } from "../src/computer/computer-key";
import { createComputerGateway } from "../src/computer/gateway";
import { createHeadlessComputerTools } from "../src/computer/headless-tools";
import type { SnapshotResult } from "../src/computer/schema";
import { createDatabase } from "../src/db/client";
import { auditEvents, users } from "../src/db/schema/core";
import { workItems } from "../src/db/schema/work";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { exporterLeRegistre } from "./support/export-du-registre";

/**
 * Escouade (#803, suite de #794) : un clic sur une page dont l'adresse porte un jeton, devant la
 * vraie porte des validations, son vrai magasin et le vrai registre en base.
 *
 * « Demander avant les changements » est allumé : le clic ouvre sa carte, la personne répond, et le
 * clic est fait ou refusé. Depuis #794, la ligne `computer.*` masquait le jeton de la page ; les
 * lignes `approval.evaluated` et `approval.person_decided` de la même action le gardaient en clair,
 * lisible au registre, à son export CSV et dans le rejeu des règles. Plus aucune ligne ne le garde.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `registre-secret-${randomUUID()}`;
const owner = `${prefix}-personne`;
const store = createApprovalStore(database);
const reader = createAuditReader(database);
const clicked: string[] = [];

const PAGE = "https://intranet.example.org/rapports?token=zz803integration";
const PAGE_MASQUEE =
  "https://intranet.example.org/rapports?token=[private value]";
const SNAPSHOT: SnapshotResult = {
  snapshotId: 4,
  url: PAGE,
  title: "Rapports",
  truncated: false,
  elements: [{ ref: "e1", role: "button", name: "Ajouter une ligne" }],
};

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
  fetchImpl: (async (url: string) => {
    const path = new URL(url).pathname;
    if (path === "/snapshot") return Response.json(SNAPSHOT);
    if (path === "/click") {
      clicked.push(path);
      return Response.json({ action: "click", url: PAGE, elapsedMs: 1 });
    }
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
const execute = (action: ApprovalAction) =>
  run(parseApprovalContinuation(action.continuation), action.botId);

const app = new Hono<{ Variables: AppVariables }>();
app.route(
  "/api/approvals",
  createApprovalRoutes(service, async (context, next) => {
    context.set("actor", {
      id: owner,
      email: `${owner}@example.test`,
      role: "user",
    });
    await next();
  }),
);
const post = (path: string, body: unknown) =>
  app.request(`/api/approvals${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/** L'appel du collègue IA dans la conversation de la personne : un clic sur « Ajouter une ligne ». */
function clic(): ApprovalContinuation {
  const toolCallId = randomUUID();
  const args = { ref: "e1", snapshotId: SNAPSHOT.snapshotId };
  return {
    runId: randomUUID(),
    threadId: `${prefix}-fil-${randomUUID()}`,
    toolCallId,
    toolName: "computer_click",
    args,
    messages: [
      { id: "u1", role: "user", content: "Ajoute une ligne au rapport." },
      {
        id: "a1",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: toolCallId,
            type: "function",
            function: {
              name: "computer_click",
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
}

const resume = async (id: string) => {
  const continued: { content: string; error?: string }[] = [];
  await service.resume(owner, id, {
    validate: (action) =>
      service.validateReentry(action, () => execute(action)),
    execute,
    continue: async ({ result }) => {
      continued.push(result);
    },
  });
  return continued;
};

/** Toutes les lignes que les actions et les décisions de ce collègue IA ont laissées, en base. */
async function trailFor(bot: string) {
  return database
    .select({ eventType: auditEvents.eventType, payload: auditEvents.payload })
    .from(auditEvents)
    .where(eq(sql<string>`${auditEvents.payload} ->> 'bot'`, bot))
    .orderBy(asc(auditEvents.createdAt));
}

/** Le clic demandé, sa carte ouverte, et la personne qui répond. */
async function clicRepondu(bot: string, decision: "allow_once" | "deny") {
  await gateway.snapshot(botSeat(bot));
  const pending = await post(`/computer/${bot}`, clic());
  expect(pending.status).toBe(202);
  const { approvalId } = (await pending.json()) as { approvalId: string };
  expect(
    (await post(`/${approvalId}/decision`, { decision })).status,
  ).toBeLessThan(300);
  return resume(approvalId);
}

beforeAll(async () => {
  await database
    .insert(users)
    .values({ id: owner, email: `${owner}@example.test` });
  // « Demander avant les changements » : un clic demande.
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

describe("un clic sur une page dont l'adresse porte un jeton, devant la vraie porte (#803)", () => {
  test("autorisé : aucune ligne du registre ne garde le jeton, ni l'export CSV, et chacune nomme la page masquée", async () => {
    const bot = `${prefix}-autorise`;
    clicked.length = 0;
    expect(await clicRepondu(bot, "allow_once")).toEqual([
      { content: expect.any(String) },
    ]);
    expect(clicked).toEqual(["/click"]);

    const rows = await trailFor(bot);
    expect(rows.map((row) => row.eventType)).toEqual([
      "approval.evaluated",
      "approval.person_decided",
      "computer.action_allowed",
    ]);
    for (const row of rows)
      expect((row.payload as { page?: string }).page).toBe(PAGE_MASQUEE);
    expect(JSON.stringify(rows)).not.toContain("zz803");

    // L'export du registre, par le lecteur que lit la route, avec le filtre du collègue IA.
    const { csv, rows: exportees } = await exporterLeRegistre(reader, {
      bot,
      limit: 50,
    });
    expect(exportees).toBe(3);
    expect(csv).not.toContain("zz803");
  });

  test("refusé : la décision et le refus ne gardent pas le jeton non plus", async () => {
    const bot = `${prefix}-refuse`;
    clicked.length = 0;
    expect(await clicRepondu(bot, "deny")).toEqual([
      { content: DECLINED_BY_PERSON, error: DECLINED_BY_PERSON },
    ]);
    expect(clicked).toEqual([]);

    const rows = await trailFor(bot);
    expect(rows.map((row) => row.eventType).sort()).toEqual([
      "approval.evaluated",
      "approval.person_decided",
      "computer.action_refused",
    ]);
    for (const row of rows)
      expect((row.payload as { page?: string }).page).toBe(PAGE_MASQUEE);
    expect(JSON.stringify(rows)).not.toContain("zz803");
  });

  test("le rejeu d'une règle sur ces lignes et ces demandes nomme la page masquée, et compte ces clics", async () => {
    const bot = `${prefix}-rejeu`;
    await clicRepondu(bot, "allow_once");
    await clicRepondu(bot, "deny");

    const [evaluated, requests] = await Promise.all([
      reader.list({ limit: 100, eventType: "approval.evaluated", bot }),
      store.policy?.recentRequests?.(200) ?? [],
    ]);
    const report = backtestApprovalRules(
      [
        {
          botId: bot,
          toolRef: "computer_click",
          effect: "*",
          scope: "*",
          behaviour: "allow",
        },
      ],
      evaluated.events,
      requests,
    );

    // Avec la vigilance, les deux demandes resteraient nécessaires, y compris celle refusée (#810).
    expect(report).toMatchObject({
      matched: 2,
      fixed: 2,
      removedAsks: 0,
      removedDenied: 0,
    });
    expect(report.changes.map((change) => change.person).sort()).toEqual([
      "allow_once",
      "deny",
    ]);
    expect(report.changes.map((change) => change.subject)).toEqual([
      { page: PAGE_MASQUEE },
      { page: PAGE_MASQUEE },
    ]);
    expect(JSON.stringify(report)).not.toContain("zz803");
  });
});
