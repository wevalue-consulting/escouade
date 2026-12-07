// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  QUESTION_CLOSED,
  wireCoordination,
} from "../src/agents/coordination-wiring";
import { PUT_TO } from "../src/agents/escalation";
import { createApprovalQuestions } from "../src/approvals/questions";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import { workItems } from "../src/db/schema/work";
import { REFUSAL_MARKER } from "../src/plugins/tools";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

/**
 * Escouade (#410) : une question reposée à l'identique par le même run retombe sur sa clé
 * (`offer` répond `"already"`). Close (répondue ou écartée), plus rien ne l'attend : le modèle
 * s'entendait pourtant dire qu'elle attendait la personne, et la conversation l'annonçait de
 * nouveau. Le modèle lit maintenant qu'elle est close, rien n'est annoncé, et elle n'est pas
 * rouverte. Encore ouverte, elle attend bien la personne : rien ne change.
 *
 * Par l'outil qu'un run reçoit et la route qui garde la question pour sa personne, comme
 * `ask-person-free-text.integration.test.ts`.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `question-reposee-${randomUUID()}`;
const owner = `${prefix}-owner`;
const botId = `${prefix}-bot`;
const channelId = `${prefix}-channel`;
const questions = createApprovalQuestions(database, async () => undefined);

afterAll(async () => {
  // Les questions de la personne du fichier (`actorId`), et leurs réponses (`ownerUserId`).
  await database
    .delete(workItems)
    .where(
      and(
        inArray(workItems.kind, ["person.question", "person.response"]),
        sql`coalesce(${workItems.payload}->>'actorId', ${workItems.payload}->>'ownerUserId') = ${owner}`,
      ),
    );
  await database.$client.close();
});

/** L'outil `ask_person` d'un seul run, et ce que la route a annoncé à la personne. */
async function oneRun() {
  const announced: string[] = [];
  const source = async () => ({ channelId, botId });
  const { coordinationForActor } = wireCoordination({
    handoffDesk: {
      send: async () => ({ ok: false, refusal: "No Bot to hand to." }),
    } as never,
    config: loadConfig(testEnvironment()),
    approvalService: { store: {} } as never,
    agentProfileStore: {
      get: async () => ({ name: "General Assistant" }),
      list: async () => [],
    } as never,
    actorFor: async (id) => ({ id }) as never,
    channelSourceForRun: source,
    database,
    pluginStore: { botsReachableFrom: async () => [] } as never,
    bootAuditStore: { insert: async () => undefined } as never,
    peopleStore: { find: async () => ({ revoked: false }) } as never,
    sourceForCoordinationRun: source,
    channelStore: {
      recordActivity: async (
        _actor: unknown,
        _channel: string,
        activity: { text: string },
      ) => {
        announced.push(`activity:${activity.text}`);
      },
    } as never,
    notify: async (_scope, input) => {
      announced.push(`notify:${input.text}`);
    },
  });
  const threadId = `${prefix}-thread-${randomUUID()}`;
  const tools = await coordinationForActor(owner)(botId, {
    threadId,
    runId: randomUUID(),
    messages: [],
    tools: [],
    context: [],
    state: {},
    forwardedProps: {},
  });
  const askPerson = tools.find((tool) => tool.name === "ask_person");
  if (!askPerson) throw new Error("the run was not offered ask_person");
  const ask = async () =>
    String(
      await askPerson.execute({
        question: "Which date should I give Sam?",
        parts: [{ header: "Date", question: "Which date should I give Sam?" }],
      }),
    );
  /** La question gardée pour la personne, ouverte ou non. */
  const saved = async () => {
    const rows = await database
      .select()
      .from(workItems)
      .where(
        and(
          eq(workItems.kind, "person.question"),
          sql`${workItems.payload}->>'threadId' = ${threadId}`,
        ),
      );
    return rows;
  };
  return { ask, announced, saved };
}

describe("#410 : une question reposée par le même run", () => {
  test("encore ouverte, elle attend la personne : le modèle l'entend comme avant", async () => {
    const run = await oneRun();
    expect(await run.ask()).toStartWith(PUT_TO);
    expect(await run.ask()).toStartWith(PUT_TO);
    const rows = await run.saved();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.finishedAt).toBeNull();
  });

  test("répondue, elle n'attend plus rien : le modèle le lit, rien n'est annoncé, et elle n'est pas rouverte", async () => {
    const run = await oneRun();
    expect(await run.ask()).toStartWith(PUT_TO);
    const [question] = await run.saved();
    if (!question) throw new Error("the question was not saved");
    await questions.respond(owner, question.key, "Friday");
    const announced = run.announced.length;

    const said = await run.ask();

    // Un refus, dans les mots qui disent pourquoi : rien n'a été reposé à la personne.
    expect(said).not.toStartWith(PUT_TO);
    expect(said).toBe(`${REFUSAL_MARKER} ${QUESTION_CLOSED}`);
    expect(run.announced.slice(announced)).toEqual([]);
    const rows = await run.saved();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.finishedAt).not.toBeNull();
    // Sa réponse, une seule, reste celle que la personne a donnée.
    const responses = await database
      .select()
      .from(workItems)
      .where(
        and(
          eq(workItems.kind, "person.response"),
          eq(workItems.key, question.key),
        ),
      );
    expect(responses).toHaveLength(1);
    expect(responses[0]?.payload).toMatchObject({ response: "Friday" });
  });

  test("écartée, elle n'attend plus rien non plus", async () => {
    const run = await oneRun();
    expect(await run.ask()).toStartWith(PUT_TO);
    const [question] = await run.saved();
    if (!question) throw new Error("the question was not saved");
    await questions.dismiss(owner, question.key);

    expect(await run.ask()).toBe(`${REFUSAL_MARKER} ${QUESTION_CLOSED}`);
    expect((await run.saved())[0]?.finishedAt).not.toBeNull();
  });

  /*
   * Escouade (#435) : une question se ferme aussi avec sa tâche, quand la personne la marque faite
   * (`tasks/store.ts`). Le texte ne nommait que « répondue ou écartée ».
   */
  test("le refus nomme chaque façon dont une question se ferme, la tâche marquée faite comprise", () => {
    expect(QUESTION_CLOSED).toContain("They answered it");
    expect(QUESTION_CLOSED).toContain("set it aside");
    expect(QUESTION_CLOSED).toContain(
      "marked the task it was asked in as done",
    );
  });
});
