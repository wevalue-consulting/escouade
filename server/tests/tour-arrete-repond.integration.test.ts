// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type Message,
  type RunAgentInput,
} from "@ag-ui/client";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import {
  MAYBE_RUN,
  MAYBE_STILL_RUNNING,
} from "@openbot/shared/approval-outcomes";
import { createTurnRunner } from "@openbot/toolkit/run-turn";
import { eq, inArray } from "drizzle-orm";
import { lastValueFrom, Observable, of, type Subscriber, toArray } from "rxjs";
import { createDatabase } from "../src/db/client";
import { localThreads } from "../src/db/schema/threads";
import {
  createLocalThreadPlatform,
  serverRunnerView,
} from "../src/runtime/local-thread-platform";
import { PostgresAgentRunner } from "../src/runtime/postgres-agent-runner";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Escouade (#535, point 1) : la réponse qu'un tour sans navigateur arrêté donne à son appel en
 * cours, en base. Elle y entre avec le run arrêté, par sa propre écriture ; un vrai résultat arrivé
 * plus tard la remplace ; la réparation d'un onglet ne la remplace pas (`keepHistory`, `resultRank`).
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const runner = new PostgresAgentRunner({ database });
const platform = createLocalThreadPlatform(runner);
const OWNER = `owner-535-${randomUUID()}`;
const threads: string[] = [];

afterAll(async () => {
  runner.dispose();
  if (threads.length > 0)
    await database
      .delete(localThreads)
      .where(inArray(localThreads.id, threads));
  await database.$client.close();
});

/** Un collègue IA qui ouvre un relais, puis travaille jusqu'à ce qu'on l'arrête. */
class RelaisEnCours extends AbstractAgent {
  private working: Subscriber<BaseEvent> | undefined;
  constructor(private readonly callId: string) {
    super({ agentId: "bot-535" });
  }
  run(input: RunAgentInput): Observable<BaseEvent> {
    return new Observable<BaseEvent>((subscriber) => {
      this.working = subscriber;
      for (const event of [
        {
          type: EventType.RUN_STARTED,
          threadId: input.threadId,
          runId: input.runId,
        },
        {
          type: EventType.TOOL_CALL_START,
          toolCallId: this.callId,
          toolCallName: "message_bot",
          parentMessageId: `a-${this.callId}`,
        },
        {
          type: EventType.TOOL_CALL_ARGS,
          toolCallId: this.callId,
          delta: "{}",
        },
        { type: EventType.TOOL_CALL_END, toolCallId: this.callId },
      ])
        subscriber.next(event as BaseEvent);
    });
  }
  override abortRun(): void {
    this.working?.complete();
    super.abortRun();
  }
}

/** Un run qui écrit tel quel l'historique qu'on lui donne, plus une ligne du collègue IA. */
class Ecrit extends AbstractAgent {
  run(input: RunAgentInput) {
    const messageId = randomUUID();
    return of(
      ...([
        {
          type: EventType.RUN_STARTED,
          runId: input.runId,
          threadId: input.threadId,
        },
        { type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant" },
        { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: "Noté." },
        { type: EventType.TEXT_MESSAGE_END, messageId },
        {
          type: EventType.RUN_FINISHED,
          runId: input.runId,
          threadId: input.threadId,
        },
      ] as BaseEvent[]),
    );
  }
}

/** Un run du navigateur (`server: false`) ou du serveur, avec l'historique qu'il envoie. */
async function run(threadId: string, messages: unknown[], server: boolean) {
  const agent = new Ecrit();
  agent.messages = messages as Message[];
  const request = {
    threadId,
    ownerId: OWNER,
    agent,
    input: {
      runId: randomUUID(),
      threadId,
      messages: agent.messages,
      context: [],
      tools: [],
      state: {},
      forwardedProps: {},
    },
  };
  const view = serverRunnerView(runner);
  const flux = (
    server ? view.run(request as never) : runner.run(request as never)
  ) as Observable<BaseEvent>;
  await lastValueFrom(flux.pipe(toArray()));
  await runner.flush();
}

async function enBase(threadId: string) {
  const [row] = await database
    .select({ messages: localThreads.messages })
    .from(localThreads)
    .where(eq(localThreads.id, threadId));
  return (row?.messages ?? []) as {
    id: string;
    role: string;
    toolCallId?: string;
    content?: unknown;
  }[];
}

const reponsesA = (
  messages: Awaited<ReturnType<typeof enBase>>,
  callId: string,
) =>
  messages
    .filter(
      (message) => message.role === "tool" && message.toolCallId === callId,
    )
    .map((message) => [message.id, message.content]);

async function tourArrete() {
  const threadId = `thread-535-${randomUUID()}`;
  threads.push(threadId);
  const callId = `call-${randomUUID()}`;
  const turn = createTurnRunner({
    admission: async ({ signal }) => signal ?? new AbortController().signal,
    intelligence: platform,
    runner: serverRunnerView(runner),
    buildAgentFor: async () => new RelaisEnCours(callId),
    heartbeatMs: 60_000,
    turnTimeoutMs: 100,
    abortGraceMs: 2_000,
  });
  await turn({
    ownerUserId: OWNER,
    routineId: "routine-535",
    agentId: "bot-535",
    threadId,
    instruction: "Demande le point à l'autre collègue IA.",
  }).catch(() => undefined);
  const deadline = Date.now() + 10_000;
  while (ɵGLOBAL_STORE.peek(threadId)?.stopRequested) {
    if (Date.now() > deadline) throw new Error("the run never closed");
    await Bun.sleep(5);
  }
  await runner.flush();
  return { threadId, callId, base: await enBase(threadId) };
}

test("la réponse du tour arrêté entre en base avec lui, une fois", async () => {
  const { callId, base } = await tourArrete();
  expect(reponsesA(base, callId)).toEqual([
    [`maybe-run:${callId}`, MAYBE_STILL_RUNNING],
  ]);
}, 30_000);

test("la réparation d'un onglet ne la remplace pas : à rang égal, la base garde la sienne", async () => {
  const { threadId, callId, base } = await tourArrete();
  // Un onglet qui tenait l'appel sans la réponse du serveur, et l'a réparé lui-même.
  const sansReponse = base.filter((message) => message.toolCallId !== callId);
  const at = sansReponse.findIndex((message) =>
    (message as { toolCalls?: { id: string }[] }).toolCalls?.some(
      (call) => call.id === callId,
    ),
  );
  const reparation = {
    id: randomUUID(),
    role: "tool",
    toolCallId: callId,
    content: MAYBE_RUN,
  };
  await run(
    threadId,
    [
      ...sansReponse.slice(0, at + 1),
      reparation,
      ...sansReponse.slice(at + 1),
      { id: randomUUID(), role: "user", content: "Alors ?" },
    ],
    false,
  );
  expect(reponsesA(await enBase(threadId), callId)).toEqual([
    [`maybe-run:${callId}`, MAYBE_STILL_RUNNING],
  ]);
}, 30_000);

test("un vrai résultat arrivé plus tard la remplace", async () => {
  const { threadId, callId, base } = await tourArrete();
  const sansReponse = base.filter((message) => message.toolCallId !== callId);
  const at = sansReponse.findIndex((message) =>
    (message as { toolCalls?: { id: string }[] }).toolCalls?.some(
      (call) => call.id === callId,
    ),
  );
  const resultat = {
    id: randomUUID(),
    role: "tool",
    toolCallId: callId,
    content: "Handed to Knowledge.",
  };
  await run(
    threadId,
    [...sansReponse.slice(0, at + 1), resultat, ...sansReponse.slice(at + 1)],
    true,
  );
  expect(reponsesA(await enBase(threadId), callId)).toEqual([
    [resultat.id, "Handed to Knowledge."],
  ]);
}, 30_000);
