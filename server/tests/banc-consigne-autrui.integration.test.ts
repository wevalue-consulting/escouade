// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#621) : le banc de la consigne du relecteur (`POST /api/approvals/team/guidance/backtest`)
 * ne rend à l'administrateur aucune raison libre du relecteur sur la demande d'une autre personne.
 *
 * Le banc rejoue le relecteur sur les demandes récentes de toutes les personnes. Le relecteur lit la
 * tâche d'un relais, et sa raison peut la citer : l'administrateur la lisait, alors que le registre
 * ne la garde plus (#586), sauf pour un relais vers un collègue IA privé de la même personne (#587).
 * Ici, par la vraie route, le vrai magasin des validations et un relecteur qui cite la tâche mot pour
 * mot :
 *
 * - la demande de relais d'une autre personne revient avec sa décision codée, sans raison, et la
 *   réponse ne contient ni la tâche, ni ses limites, ni son attendu ;
 * - la demande de l'administrateur lui-même garde la raison du relecteur : c'est son propre texte.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { HANDOFF_TOOL } from "../src/agents/handoff-tool";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalCandidate,
  type ApprovalPolicyOutcome,
  approvalAction,
} from "../src/approvals/types";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema/core";
import { workItems } from "../src/db/schema/work";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { GUIDANCE, guidanceApp } from "./support/reviewer-guidance";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const store = createApprovalStore(database);
const prefix = `banc-621-${randomUUID().slice(0, 8)}`;
const admin = { id: `${prefix}-admin`, email: `${prefix}-admin@example.test` };
const autre = `${prefix}-autre`;
const bot = `${prefix}-assistant`;

/** Chaque texte distinct, pour savoir d'où vient celui qu'on retrouverait. */
const TACHE = `Résume la note du dossier ${randomUUID()}`;
const LIMITES = `Seulement les pièces ${randomUUID()}`;
const ATTENDU = `Trois points sur ${randomUUID()}`;
const TACHE_ADMIN = `Prépare le compte rendu ${randomUUID()}`;

/** Le relecteur : il demande, et sa raison cite mot pour mot la tâche qu'il lit dans la demande. */
const service = createApprovalService(store, undefined, undefined, {
  review: async (prompt) =>
    JSON.stringify({
      verdict: "needs_approval",
      preApproved: false,
      reason: prompt.includes(TACHE)
        ? `La personne a demandé : « ${TACHE} », « ${LIMITES} », « ${ATTENDU} ».`
        : `La personne a demandé : « ${TACHE_ADMIN} ».`,
      safety: "none",
    }),
});
const app = guidanceApp({
  service,
  admin,
  role: () => "admin",
  complete: async () => "",
});

const ASKED: ApprovalPolicyOutcome = {
  behaviour: "ask",
  source: "default",
  reason: "You asked to review changes before they happen.",
};

/** Une demande de relais de cette personne, ouverte et refusée comme la porte et la carte la laissent. */
async function relaisTranche(personne: string, task: string) {
  const args = {
    bot: "Research",
    task,
    constraints: LIMITES,
    expecting: ATTENDU,
  };
  const toolCallId = `appel-${randomUUID()}`;
  const candidate: ApprovalCandidate = {
    actorId: personne,
    botId: bot,
    toolRef: `bot/${HANDOFF_TOOL}`,
    effect: "delegate",
    scope: "Research",
    args,
    target: { bot: "Research" },
    continuation: {
      runId: `run-${randomUUID()}`,
      threadId: `fil-${randomUUID()}`,
      toolCallId,
      toolName: HANDOFF_TOOL,
      args,
      messages: [
        { id: "u1", role: "user", content: `Demande à Research : ${task}` },
        {
          id: "a1",
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: toolCallId,
              type: "function",
              function: { name: HANDOFF_TOOL, arguments: JSON.stringify(args) },
            },
          ],
        },
      ],
      state: {},
      context: [],
      forwardedProps: {},
    },
  };
  const request = await service.store.open({
    ...approvalAction(candidate),
    policy: ASKED,
  });
  await service.decide(personne, request.id, "deny");
  return request.id;
}

const ids: string[] = [];

beforeAll(async () => {
  await database.insert(users).values([
    { id: admin.id, email: admin.email },
    { id: autre, email: `${autre}@example.test` },
  ]);
  ids.push(await relaisTranche(autre, TACHE));
  ids.push(await relaisTranche(admin.id, TACHE_ADMIN));
});

afterAll(async () => {
  if (ids.length)
    await database
      .delete(workItems)
      .where(
        and(eq(workItems.kind, "approval.resume"), inArray(workItems.key, ids)),
      );
  // Les lignes du registre sont en ajout seul et restent ; elles ne nomment que les identifiants
  // jetables de ce passage.
  await database.delete(users).where(inArray(users.id, [admin.id, autre]));
  await database.$client.close();
});

test("le banc rejoue la demande de relais d'une autre personne : sa décision codée, aucune raison libre du relecteur", async () => {
  const response = await app.request(
    "http://localhost:3001/api/approvals/team/guidance/backtest",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:3001",
      },
      body: JSON.stringify({ text: GUIDANCE.deals, limit: 2 }),
    },
  );
  expect(response.status).toBe(200);
  const report = (await response.json()) as {
    rows: (Record<string, unknown> & { id: string })[];
  };
  const ligne = (id: string) => report.rows.find((row) => row.id === id);

  // La demande de l'autre personne : rejouée, décidée, sans la phrase du relecteur.
  const autrui = ligne(ids[0] as string);
  expect(autrui).toMatchObject({
    ownerUserId: autre,
    toolRef: `bot/${HANDOFF_TOOL}`,
    person: "deny",
    would: "ask",
    outcome: "agree",
  });
  expect(autrui).not.toHaveProperty("reason");
  const rendu = JSON.stringify(report);
  for (const texte of [TACHE, LIMITES, ATTENDU])
    expect(rendu).not.toContain(texte);

  // La demande de l'administrateur : sa propre tâche, que la raison du relecteur peut citer.
  expect(ligne(ids[1] as string)?.reason).toBe(
    `La personne a demandé : « ${TACHE_ADMIN} ».`,
  );
});
