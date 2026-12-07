// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, eq, inArray } from "drizzle-orm";
import { createActivityStore } from "../src/activity/activity";
import { createApprovalService, TASK_ASKS } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalCandidate,
  approvalAction,
  withApprovalContext,
} from "../src/approvals/types";
import { createDatabase } from "../src/db/client";
import {
  approvalRequests,
  approvalTeamRules,
} from "../src/db/schema/approvals";
import { users } from "../src/db/schema/core";
import { workItems } from "../src/db/schema/work";
import { setEdition } from "../src/edition";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Escouade (#255, spec 11 §1) : ce que le navigateur reçoit d'une carte, par la vraie porte, le vrai
 * magasin et la vraie base : la raison anglaise d'avant, mot pour mot, et à côté son identifiant
 * (`reasonId`) et ce qui la suit (`reasonMore`). Sans eux, la carte française ne peut que montrer
 * l'anglais. `publicApproval` (approvals/service.ts) recopie la politique champ par champ.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `raisons-carte-${randomUUID()}`;
const owner = `${prefix}-agent`;
const admin = `${prefix}-administrateur`;
// Les collègues IA de ce fichier seulement : la règle d'équipe ne touche aucun autre test.
const ruled = `${prefix}-collegue-regle`;
const tasked = `${prefix}-collegue-tache`;
const teamRuleIds: string[] = [];
const store = createApprovalStore(database);
const service = createApprovalService(store);

/** Une modification ordinaire dans Grist : ni envoi, ni suppression, ni partage, ni paiement. */
const action = (botId: string): ApprovalCandidate => ({
  actorId: owner,
  botId,
  toolRef: "composio-grist/GRIST_CREATE_LABEL",
  effect: "write",
  scope: "composio-grist",
  args: { name: "Subventions" },
});

const context = (toolCallId: string) => ({
  runId: randomUUID(),
  threadId: `${prefix}-fil-${randomUUID()}`,
  toolCallId,
  toolName: "composio-grist/GRIST_CREATE_LABEL",
  args: { name: "Subventions" },
  messages: [
    { id: "u1", role: "user" as const, content: "Range le classeur." },
  ],
  state: {},
  context: [],
  forwardedProps: {},
});

/** La carte que la porte ouvre, telle que le navigateur la lit (`inbox`). */
async function shown(via: typeof service, botId: string) {
  const toolCallId = randomUUID();
  await withApprovalContext(context(toolCallId), () =>
    via.gate(action(botId)),
  ).then(
    () => {
      throw new Error("L'action est passée sans carte.");
    },
    (error: unknown) => {
      if (!(error instanceof HeadlessToolSuspension)) throw error;
    },
  );
  const card = (await service.inbox(owner)).requests.find(
    (request) => request.action.toolCallId === toolCallId,
  );
  if (!card) throw new Error("La porte a suspendu sans demande.");
  return card;
}

beforeAll(async () => {
  setEdition("team");
  await database.insert(users).values([
    { id: owner, email: `${owner}@example.test` },
    { id: admin, email: `${admin}@example.test` },
  ]);
});

afterAll(async () => {
  if (teamRuleIds.length)
    await database
      .delete(approvalTeamRules)
      .where(inArray(approvalTeamRules.id, teamRuleIds));
  const asked = await database
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(eq(approvalRequests.ownerUserId, owner));
  if (asked.length)
    await database.delete(workItems).where(
      and(
        eq(workItems.kind, "approval.resume"),
        inArray(
          workItems.key,
          asked.map((request) => request.id),
        ),
      ),
    );
  await database
    .delete(approvalRequests)
    .where(eq(approvalRequests.ownerUserId, owner));
  await database.delete(users).where(inArray(users.id, [owner, admin]));
  await database.$client.close();
});

test("la carte d'une règle qui demande arrive au navigateur avec l'identifiant de sa raison", async () => {
  const rule = await service.createTeamRule(admin, {
    botId: ruled,
    toolRef: "composio-grist/*",
    effect: "*",
    scope: "*",
    behaviour: "ask",
  });
  teamRuleIds.push(rule.id);
  expect((await shown(service, ruled)).action.policy).toMatchObject({
    behaviour: "ask",
    source: "team_rule",
    reason: "A rule asks before this kind of action.",
    reasonId: "rule_asks",
  });
});

test("la carte d'une tâche lancée depuis un point de suivi aussi", async () => {
  // La conversation est celle d'une tâche : la porte demande avant chaque modification.
  const inTask = createApprovalService({
    ...store,
    asksEveryChange: async () => true,
  });
  expect((await shown(inTask, tasked)).action.policy).toMatchObject({
    behaviour: "ask",
    source: "task",
    reason: TASK_ASKS,
    reasonId: "task_asks",
  });
});

test("ce qui suit la raison (les sites qu'autoriser ouvrira) arrive aussi, à part", async () => {
  const toolCallId = randomUUID();
  const sites =
    "Cette action porte une adresse vers outil.exemple.net, un site pas encore ouvert ici. Cette action vous est soumise.";
  await withApprovalContext(context(toolCallId), () =>
    store.open({
      ...approvalAction(action(tasked)),
      policy: {
        behaviour: "ask",
        source: "safety",
        kind: "sending",
        closed: true,
        reason: `Sending something to other people asks you every time. ${sites}`,
        reasonId: "kind_asks_every_time",
        reasonMore: sites,
      },
    }),
  );
  const card = (await service.inbox(owner)).requests.find(
    (request) => request.action.toolCallId === toolCallId,
  );
  expect(card?.action.policy).toMatchObject({
    kind: "sending",
    reason: `Sending something to other people asks you every time. ${sites}`,
    reasonId: "kind_asks_every_time",
    reasonMore: sites,
  });
});

/*
 * Escouade (#470) : la ligne de la même demande dans l'activité du collègue IA reçoit ce que reçoit
 * sa carte, pour s'écrire en français : l'action, sa cible passée par le même aperçu, sa raison et
 * son identifiant. Le titre et le détail anglais d'avant ne changent pas.
 */
test("la ligne de l'activité reçoit ce que reçoit la carte, à côté de son anglais d'avant", async () => {
  const toolCallId = randomUUID();
  const botId = `${prefix}-collegue-activite`;
  const sites =
    "Cette action porte une adresse vers outil.exemple.net, un site pas encore ouvert ici. Cette action vous est soumise.";
  const reason = `Sending something to other people asks you every time. ${sites}`;
  await withApprovalContext(context(toolCallId), () =>
    store.open({
      ...approvalAction({
        ...action(botId),
        account: "dana@travail.exemple",
        target: {
          label: "Subventions",
          note: "x".repeat(5_000),
          token: "valeur-de-test",
        },
      }),
      policy: {
        behaviour: "ask",
        source: "safety",
        kind: "sending",
        closed: true,
        reason,
        reasonId: "kind_asks_every_time",
        reasonMore: sites,
      },
    }),
  );
  const card = (await service.inbox(owner)).requests.find(
    (request) => request.action.toolCallId === toolCallId,
  );
  if (!card) throw new Error("Aucune carte.");
  const rows = (await createActivityStore(database).forBot(owner, botId))
    .inProgress;
  expect(rows).toHaveLength(1);
  const [row] = rows;
  expect(row).toMatchObject({
    kind: "approval",
    title: "Create label from dana@travail.exemple on Grist",
    detail: reason,
  });
  // La forme exacte du champ : rien de plus que ce qu'il faut pour écrire la ligne, ni les
  // arguments, ni la reprise, ni qui l'a demandée.
  expect(row?.approval).toEqual({
    action: {
      toolRef: card.action.toolRef,
      scope: card.action.scope,
      target: card.action.target,
      account: "dana@travail.exemple",
    },
    policy: {
      reason,
      reasonId: "kind_asks_every_time",
      reasonMore: sites,
      kind: "sending",
    },
  });
  // La cible passe par l'aperçu de la carte : rien de plus long que ce qu'elle montre, et une clé
  // de secret masquée comme sur la carte.
  const target = row?.approval?.action.target as Record<string, unknown>;
  expect(JSON.stringify(target)).not.toContain("x".repeat(5_000));
  expect(target.token).toBe("[private value]");
});
