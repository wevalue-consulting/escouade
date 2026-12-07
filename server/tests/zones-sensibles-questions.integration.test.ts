// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { personError } from "@openbot/shared/person-messages";
import { and, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { createQuestionAuthority } from "../src/approvals/question-authority";
import {
  ANSWER_LIMIT,
  createApprovalQuestions,
  type PersonQuestion,
} from "../src/approvals/questions";
import { createApprovalRoutes } from "../src/approvals/routes";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import type { AppVariables } from "../src/auth/guards";
import { createRunSources } from "../src/channels/run-source";
import { createDatabase } from "../src/db/client";
import { workItems } from "../src/db/schema/work";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Escouade (#196) : répondre à une question qui ne peut plus recevoir sa réponse.
 *
 * La personne répond, dans **Vous attendent** ou dans la conversation, à une question dont la
 * conversation a été retirée ou dont le collègue IA ne lui est plus accessible. La question reste
 * affichée, et recharger la page n'y change rien : la réponse dit pourquoi, par son code, au lieu de
 * « La demande n'a pas pu être traitée. Rechargez la page ». Le statut (400), le refus et `error`
 * (la phrase d'avant, mot pour mot) ne changent pas, et la question attend toujours.
 *
 * Par les vraies routes, le vrai magasin des questions et la règle du serveur
 * (`approvals/question-authority.ts`), sur PostgreSQL. La conversation d'un run se cherche comme le
 * serveur la cherche (`channels/run-source.ts`) ; seuls le fil d'une conversation encore là et le
 * collègue IA retiré sont joués.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `zones-questions-${randomUUID()}`;
const owner = `${prefix}-owner`;
/** The thread of a conversation that is still there; any other thread has none. */
const LIVE_THREAD = `${prefix}-live-thread`;
/** A Bot this person no longer has. */
const GONE_BOT = `${prefix}-gone-bot`;
const { sourceForCoordinationRun } = createRunSources(database);
const authorise = createQuestionAuthority({
  sourceForCoordinationRun: async (run) =>
    run.threadId === LIVE_THREAD
      ? { channelId: `${prefix}-live-channel` }
      : sourceForCoordinationRun(run),
  botAvailable: async (_actorId, botId) => botId !== GONE_BOT,
});
const questions = createApprovalQuestions(database, authorise);
const app = new Hono<{ Variables: AppVariables }>();
app.route(
  "/api/approvals",
  createApprovalRoutes(
    createApprovalService(createApprovalStore(database), questions),
    async (context, next) => {
      context.set("actor", {
        id: owner,
        email: `${owner}@exemple.test`,
        role: "user",
      });
      await next();
    },
  ),
);
const keys: string[] = [];

afterAll(async () => {
  if (keys.length)
    await database
      .delete(workItems)
      .where(
        and(
          inArray(workItems.kind, ["person.question", "person.response"]),
          inArray(workItems.key, keys),
        ),
      );
  await database.$client.close();
});

/** A question saved as the coordination tool saves it, waiting for this person. */
async function asked(over: Partial<PersonQuestion>) {
  const key = randomUUID();
  keys.push(key);
  const question: PersonQuestion = {
    actorId: owner,
    botId: `${prefix}-bot`,
    threadId: LIVE_THREAD,
    runId: randomUUID(),
    question: "Par quel quartier commencer ?",
    mode: "completed_question",
    ...over,
  };
  await database
    .insert(workItems)
    .values({ kind: "person.question", key, payload: question });
  return key;
}

function respond(key: string, response: string) {
  return app.request(`/api/approvals/questions/${key}/respond`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ response }),
  });
}

/** Still waiting in the list, and no answer queued for it. */
async function stillWaiting(key: string) {
  expect((await questions.list(owner)).some((entry) => entry.id === key)).toBe(
    true,
  );
  const answers = await database
    .select()
    .from(workItems)
    .where(and(eq(workItems.kind, "person.response"), eq(workItems.key, key)));
  expect(answers).toEqual([]);
}

describe("répondre à une question qui ne peut plus recevoir sa réponse", () => {
  test("le collègue IA n'est plus accessible : 400, approval.question_bot_unavailable, la phrase d'avant", async () => {
    const key = await asked({ botId: GONE_BOT });
    const response = await respond(key, "Le centre d'abord.");
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "That Bot is no longer available to you.",
      code: "approval.question_bot_unavailable",
      params: {},
    });
    await stillWaiting(key);
  });

  test("la conversation n'est plus là : 400, approval.question_conversation_unavailable, la phrase d'avant", async () => {
    const key = await asked({ threadId: `${prefix}-removed-thread` });
    const response = await respond(key, "Le centre d'abord.");
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "That conversation is no longer available to this Bot and person.",
      code: "approval.question_conversation_unavailable",
      params: {},
    });
    await stillWaiting(key);
  });

  test("la conversation de groupe n'est plus la sienne : 400, approval.question_source_changed, la phrase d'avant", async () => {
    const key = await asked({
      threadId: `${prefix}-removed-group-thread`,
      channelId: `${prefix}-removed-group`,
    });
    const response = await respond(key, "Le centre d'abord.");
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "The saved question source has changed.",
      code: "approval.question_source_changed",
      params: {},
    });
    await stillWaiting(key);
  });
});

describe("la longueur d'une réponse", () => {
  test("au-delà de la limite : 400 et approval.answer_too_long avec la limite, la question attend toujours", async () => {
    const key = await asked({});
    const response = await respond(key, "x".repeat(ANSWER_LIMIT + 1));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual(
      personError("approval.answer_too_long", { limit: ANSWER_LIMIT }),
    );
    await stillWaiting(key);
  });

  test("à la limite exactement, et sans compter les espaces autour : la réponse part", async () => {
    const key = await asked({});
    const response = await respond(key, `  ${"x".repeat(ANSWER_LIMIT)}  `);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: key, queued: true });
  });
});
