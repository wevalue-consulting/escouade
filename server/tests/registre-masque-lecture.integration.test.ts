// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { createApprovalRoutes } from "../src/approvals/routes";
import { backtestApprovalRules } from "../src/approvals/rule-backtest";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalAction,
  type ApprovalContinuation,
  parseApprovalContinuation,
} from "../src/approvals/types";
import {
  type AuditEventInput,
  auditEventsToCsv,
  createAuditReader,
  createAuditStore,
  readAuditExportRows,
} from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { dataFunction } from "../src/components/functions";
import { botSeat } from "../src/computer/computer-key";
import { createComputerGateway } from "../src/computer/gateway";
import { createHeadlessComputerTools } from "../src/computer/headless-tools";
import { createDatabase } from "../src/db/client";
import {
  approvalConversationGrants,
  approvalRequests,
} from "../src/db/schema/approvals";
import { auditEvents, users } from "../src/db/schema/core";
import { workItems } from "../src/db/schema/work";
import { readAuditEvent } from "../src/what-if";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Escouade (#818, suite de #803) : sur la vraie base, aucune ligne du registre, ancienne ou nouvelle,
 * ne montre en clair un secret que la carte masque.
 *
 * - Des lignes écrites telles que les versions d'avant #794, #803 et #818 les écrivaient (page,
 *   fichier, commande, dossier, nom de l'élément, portée, message d'erreur, raison d'un refus en
 *   clair), insérées sans masque : le lecteur du registre, son export CSV, « Ce qui se passerait » et
 *   le rapport des refus d'un composant les rendent masquées. La base, elle, n'est pas réécrite.
 * - Une écriture dans un dossier dont le nom porte une clé, devant la vraie porte, son vrai magasin
 *   et le vrai registre, « Demander avant les changements » allumé : les lignes de la porte gardent
 *   la portée masquée en base, comme le retrait d'un accord donné pour la conversation ; la demande et
 *   l'accord gardent la portée entière, qui est leur clé. L'essai d'une règle sur ces lignes et ces
 *   demandes les rapproche et nomme la portée masquée.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `registre-masque-${randomUUID()}`;
const owner = `${prefix}-personne`;
const store = createApprovalStore(database);
const reader = createAuditReader(database);
const trail = createAuditStore(database);
const written: string[] = [];

const PAGE = "https://intranet.example.org/rapports?token=zz818integration";
const PAGE_MASQUEE =
  "https://intranet.example.org/rapports?token=[private value]";
const DOSSIER = "exports/api_key=zz818dossier";
const DOSSIER_MASQUE = "exports/api_key=[private value]";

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
  auditStore: trail,
  policy: () => ({ mode: "enforce", allow: ["true"], deny: [] }),
  approvalGate: (candidate) => service.gate(candidate),
  fetchImpl: (async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === "/files/write") {
      const body = JSON.parse(String(init?.body ?? "{}")) as { path: string };
      written.push(body.path);
      return Response.json({ path: body.path, bytes: 2, appended: false });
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

/** L'appel du collègue IA : écrire le rapport dans un dossier dont le nom porte une clé. */
function ecriture(): ApprovalContinuation {
  const toolCallId = randomUUID();
  const args = {
    path: `${DOSSIER}/rapport.csv`,
    contents: "trimestre;total\n",
  };
  return {
    runId: randomUUID(),
    threadId: `${prefix}-fil-${randomUUID()}`,
    toolCallId,
    toolName: "computer_write_file",
    args,
    messages: [
      { id: "u1", role: "user", content: "Écris le rapport." },
      {
        id: "a1",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: toolCallId,
            type: "function",
            function: {
              name: "computer_write_file",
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

/** L'écriture demandée, sa carte ouverte, et la personne qui répond. */
async function ecritureRepondue(bot: string, decision: "allow_once" | "deny") {
  const pending = await post(`/computer/${bot}`, ecriture());
  expect(pending.status).toBe(202);
  const { approvalId } = (await pending.json()) as { approvalId: string };
  expect(
    (await post(`/${approvalId}/decision`, { decision })).status,
  ).toBeLessThan(300);
  await service.resume(owner, approvalId, {
    validate: (action) =>
      service.validateReentry(action, () => execute(action)),
    execute,
    continue: async () => {},
  });
  return approvalId;
}

/** Les lignes de ce collègue IA, lues en base telles qu'elles y sont, sans le lecteur du registre. */
async function enBase(bot: string) {
  return database
    .select({ eventType: auditEvents.eventType, payload: auditEvents.payload })
    .from(auditEvents)
    .where(eq(sql<string>`${auditEvents.payload} ->> 'bot'`, bot))
    .orderBy(asc(auditEvents.createdAt));
}

/** Une ligne écrite telle qu'une version d'avant l'écrivait, sans masque, et son identifiant. */
async function ligneDAvant(event: AuditEventInput): Promise<string> {
  await trail.insert(event);
  const [row] = await database
    .select({ id: auditEvents.id })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.actorUserId, owner),
        eq(auditEvents.eventType, event.eventType),
        eq(
          sql<string>`${auditEvents.payload} ->> 'marque'`,
          String(event.payload.marque),
        ),
      ),
    );
  if (!row) throw new Error("la ligne d'avant n'est pas en base");
  return row.id;
}

beforeAll(async () => {
  await database
    .insert(users)
    .values({ id: owner, email: `${owner}@example.test` });
  // « Demander avant les changements » : une écriture demande.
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

describe("les lignes écrites avant, lues par le registre (#818)", () => {
  const bot = `${prefix}-avant`;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    ids.porte = await ligneDAvant({
      eventType: "approval.evaluated",
      targetType: "approval",
      targetId: "computer_write_file",
      actorUserId: owner,
      payload: {
        marque: "porte",
        decidedBy: "policy",
        bot,
        tool: "computer_write_file",
        effect: "write",
        scope: DOSSIER,
        file: `${DOSSIER}/rapport.csv`,
        page: PAGE,
        outcome: { behaviour: "ask", source: "default", reason: "Ask." },
      },
    });
    ids.action = await ligneDAvant({
      eventType: "computer.action_failed",
      targetType: "computer",
      targetId: bot,
      actorUserId: owner,
      payload: {
        marque: "action",
        action: "computer_click",
        bot,
        page: PAGE,
        ref: "e1",
        element: { role: "button", name: "Copier token: zz818nom" },
        failure: `Could not open ${PAGE}`,
        decision: { allowed: true, mode: "enforce", source: "policy" },
      },
    });
    ids.dossier = await ligneDAvant({
      eventType: "computer.action_refused",
      targetType: "host_access",
      targetId: "grant-818",
      actorUserId: owner,
      payload: {
        marque: "dossier",
        action: "host/run_command",
        bot,
        folder: "Coffre secret=zz818coffre",
        file: "notes/token=zz818chemin.txt",
        command: 'curl -H "Authorization: Bearer zz818porteur" https://x',
        reason: "Refusé : notes/token=zz818chemin.txt",
      },
    });
    ids.accord = await ligneDAvant({
      eventType: "approval.rule_changed",
      targetType: "approval_rule",
      targetId: `${prefix}-accord-avant`,
      actorUserId: owner,
      payload: {
        marque: "accord",
        change: "revoked",
        layer: "conversation",
        rule: {
          botId: bot,
          toolRef: "computer_write_file",
          effect: "write",
          scope: DOSSIER,
        },
      },
    });
  });

  test("en base, elles gardent le secret : rien n'est réécrit", async () => {
    const rows = await database
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(inArray(auditEvents.id, Object.values(ids)));
    expect(rows).toHaveLength(4);
    for (const row of rows) expect(JSON.stringify(row)).toContain("zz818");
  });

  test("l'API du registre les rend masquées, champ par champ", async () => {
    const { events } = await reader.list({ actorUserId: owner, limit: 50 });
    const lue = (id: string | undefined) =>
      events.find((event) => event.id === id)?.payload;

    expect(lue(ids.porte)).toMatchObject({
      scope: DOSSIER_MASQUE,
      file: DOSSIER_MASQUE,
      page: PAGE_MASQUEE,
    });
    expect(lue(ids.action)).toMatchObject({
      page: PAGE_MASQUEE,
      element: { name: "Copier token: [private value]" },
      failure: `Could not open ${PAGE_MASQUEE}`,
    });
    expect(lue(ids.dossier)).toMatchObject({
      folder: "Coffre secret=[private value]",
      file: "notes/token=[private value]",
      command: 'curl -H "Authorization: Bearer [private value] https://x',
      reason: "Refusé : notes/token=[private value]",
    });
    expect(lue(ids.accord)).toMatchObject({ rule: { scope: DOSSIER_MASQUE } });
    expect(JSON.stringify(events)).not.toContain("zz818");
  });

  test("l'export CSV aussi", async () => {
    const { events } = await readAuditExportRows(reader, {
      actorUserId: owner,
      limit: 50,
    });
    expect(events.length).toBeGreaterThanOrEqual(4);
    expect(auditEventsToCsv(events)).not.toContain("zz818");
  });

  test("« Ce qui se passerait » sur une ligne d'avant la lit masquée", async () => {
    const event = await readAuditEvent(database, ids.action ?? "");
    expect(event?.payload).toMatchObject({
      page: PAGE_MASQUEE,
      failure: `Could not open ${PAGE_MASQUEE}`,
    });
    expect(JSON.stringify(event)).not.toContain("zz818");
  });

  test("le rapport des refus d'un composant rend la raison masquée", async () => {
    const refusals = dataFunction("recentRefusals");
    if (!refusals) throw new Error("recentRefusals n'existe plus");
    const report = (await refusals.run(
      database,
      { limit: 50 },
      { language: "fr", bots: [bot] },
    )) as { rows: { reason: string | null }[] };

    expect(report.rows.map((row) => row.reason)).toEqual([
      "Refusé : notes/token=[private value]",
    ]);
  });
});

describe("une écriture dans un dossier dont le nom porte une clé, devant la vraie porte (#818)", () => {
  test("les lignes de la porte gardent la portée masquée en base ; la demande, entière", async () => {
    const bot = `${prefix}-porte`;
    const approvalId = await ecritureRepondue(bot, "allow_once");
    expect(written).toContain(`${DOSSIER}/rapport.csv`);

    const rows = await enBase(bot);
    expect(rows.map((row) => row.eventType)).toEqual([
      "approval.evaluated",
      "approval.person_decided",
      "computer.action_allowed",
    ]);
    for (const row of rows.slice(0, 2))
      expect(row.payload).toMatchObject({
        scope: DOSSIER_MASQUE,
        file: DOSSIER_MASQUE,
      });
    expect(JSON.stringify(rows)).not.toContain("zz818");

    // La demande garde l'action entière, portée comprise : c'est la clé de ses accords.
    const [request] = await database
      .select({ action: approvalRequests.action })
      .from(approvalRequests)
      .where(eq(approvalRequests.id, approvalId));
    expect((request?.action as { scope?: string } | undefined)?.scope).toBe(
      DOSSIER,
    );

    // Relues par le registre, sans double masque.
    const { events } = await reader.list({ bot, limit: 50 });
    expect(events).toHaveLength(3);
    expect(JSON.stringify(events)).not.toContain("zz818");
    expect(JSON.stringify(events)).not.toContain("value] value]");
  });

  test("le retrait d'un accord pour la conversation garde la portée masquée en base ; l'accord, entière", async () => {
    const bot = `${prefix}-accord`;
    const approvalId = await ecritureRepondue(bot, "allow_once");
    const grantId = `${prefix}-accord-${randomUUID()}`;
    await database.insert(approvalConversationGrants).values({
      id: grantId,
      ownerUserId: owner,
      threadId: `${prefix}-fil-accord`,
      approvalId,
      botId: bot,
      toolRef: "computer_write_file",
      effect: "write",
      scope: DOSSIER,
    });
    await store.policy?.revokeConversationGrant?.(owner, grantId);

    const [row] = await database
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, "approval.rule_changed"),
          eq(auditEvents.targetId, grantId),
        ),
      );
    expect(row?.payload).toMatchObject({
      change: "revoked",
      layer: "conversation",
      rule: { scope: DOSSIER_MASQUE },
    });
    expect(JSON.stringify(row)).not.toContain("zz818");
    const [grant] = await database
      .select({ scope: approvalConversationGrants.scope })
      .from(approvalConversationGrants)
      .where(eq(approvalConversationGrants.id, grantId));
    expect(grant?.scope).toBe(DOSSIER);
  });

  test("l'essai d'une règle sur ces lignes et ces demandes les rapproche, et nomme la portée masquée", async () => {
    const bot = `${prefix}-rejeu`;
    await ecritureRepondue(bot, "allow_once");
    await ecritureRepondue(bot, "deny");

    const [evaluated, requests] = await Promise.all([
      reader.list({ limit: 100, eventType: "approval.evaluated", bot }),
      store.policy?.recentRequests?.(200) ?? [],
    ]);
    const report = backtestApprovalRules(
      [
        {
          botId: bot,
          toolRef: "computer_write_file",
          effect: "*",
          scope: "exports/*",
          behaviour: "allow",
        },
      ],
      evaluated.events,
      requests,
    );

    // Deux écritures, chacune une fois : la ligne et sa demande rapprochées. Sans le rapprochement,
    // chacune compterait deux fois, sa ligne et sa demande.
    expect(report).toMatchObject({
      matched: 2,
      removedAsks: 2,
      removedDenied: 1,
    });
    expect(report.changes.map((change) => change.scope)).toEqual([
      DOSSIER_MASQUE,
      DOSSIER_MASQUE,
    ]);
    expect(JSON.stringify(report)).not.toContain("zz818");
  });
});
