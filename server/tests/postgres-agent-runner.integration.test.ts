// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type RunAgentInput,
} from "@ag-ui/client";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import { eq } from "drizzle-orm";
import { lastValueFrom, of, toArray } from "rxjs";
import { createDatabase } from "../src/db/client";
import { localThreadRuns, localThreads } from "../src/db/schema/threads";
import { PostgresAgentRunner } from "../src/runtime/postgres-agent-runner";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const runners: PostgresAgentRunner[] = [];

/** Un Bot qui répond une phrase fixe. */
class EchoAgent extends AbstractAgent {
  constructor(private readonly reply: string) {
    super({ agentId: "echo" });
  }
  run(input: RunAgentInput) {
    const messageId = randomUUID();
    const events: BaseEvent[] = [
      {
        type: EventType.RUN_STARTED,
        runId: input.runId,
        threadId: input.threadId,
      },
      { type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant" },
      { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: this.reply },
      { type: EventType.TEXT_MESSAGE_END, messageId },
      {
        type: EventType.RUN_FINISHED,
        runId: input.runId,
        threadId: input.threadId,
      },
    ] as BaseEvent[];
    return of(...events);
  }
}

async function runner() {
  const created = await PostgresAgentRunner.create({ database });
  runners.push(created);
  return created;
}

async function ask(
  target: PostgresAgentRunner,
  threadId: string,
  ownerId: string,
  text: string,
  reply: string,
) {
  const agent = new EchoAgent(reply);
  const userMessage = {
    id: randomUUID(),
    role: "user" as const,
    content: text,
  };
  agent.messages = [userMessage];
  const runId = randomUUID();
  await lastValueFrom(
    target
      .run({
        threadId,
        ownerId,
        agent,
        input: {
          runId,
          threadId,
          messages: [userMessage],
          context: [],
          tools: [],
          state: {},
          forwardedProps: {},
        },
      } as never)
      .pipe(toArray()),
  );
  await target.flush();
  return runId;
}

/** Ce qu'un redémarrage laisse : le store du processus vidé, la base intacte. */
function forgetMemory(threadIds: string[]) {
  for (const owner of new Set(
    threadIds.map((id) => ɵGLOBAL_STORE.peek(id)?.ownerId).filter(Boolean),
  )) {
    ɵGLOBAL_STORE.clear({ ownerId: owner as string });
  }
}

beforeEach(() => {
  for (const runner of runners.splice(0)) runner.dispose();
});

afterAll(async () => {
  for (const runner of runners.splice(0)) runner.dispose();
  await database.$client.close?.();
});

describe("PostgresAgentRunner", () => {
  test("un run terminé est écrit en base, messages et événements compris", async () => {
    const target = await runner();
    const threadId = `t-${randomUUID()}`;
    const owner = `u-${randomUUID()}`;
    const runId = await ask(
      target,
      threadId,
      owner,
      "Bonjour",
      "Bonjour Camille",
    );

    const [thread] = await database
      .select()
      .from(localThreads)
      .where(eq(localThreads.id, threadId));
    expect(thread?.ownerId).toBe(owner);
    expect(thread?.agentId).toBe("echo");
    const runs = await database
      .select()
      .from(localThreadRuns)
      .where(eq(localThreadRuns.threadId, threadId));
    expect(runs.map((run) => run.runId)).toEqual([runId]);
    const events = (runs[0]?.events ?? []) as BaseEvent[];
    expect(events.some((event) => event.type === EventType.RUN_FINISHED)).toBe(
      true,
    );
    expect(JSON.stringify(thread?.messages)).toContain("Bonjour Camille");
  });

  test("une conversation survit à un redémarrage, pour son seul propriétaire", async () => {
    const first = await runner();
    const threadId = `t-${randomUUID()}`;
    const owner = `u-${randomUUID()}`;
    await ask(first, threadId, owner, "Premier", "Réponse un");
    await ask(first, threadId, owner, "Second", "Réponse deux");
    first.dispose();

    forgetMemory([threadId]);
    expect(ɵGLOBAL_STORE.peek(threadId)).toBeUndefined();

    const restarted = await runner();
    const scope = { ownerId: owner } as never;
    const messages = restarted.getThreadMessages(threadId, scope);
    expect(JSON.stringify(messages)).toContain("Réponse deux");
    expect(restarted.listThreads(scope).map((thread) => thread.id)).toContain(
      threadId,
    );

    const stranger = { ownerId: `u-${randomUUID()}` } as never;
    expect(restarted.getThreadMessages(threadId, stranger)).toEqual([]);
    expect(restarted.isThreadAccessible(threadId, stranger)).toBe(false);
  });

  test("les runs d'un thread se suivent dans l'ordre après relecture", async () => {
    const first = await runner();
    const threadId = `t-${randomUUID()}`;
    const owner = `u-${randomUUID()}`;
    const one = await ask(first, threadId, owner, "Un", "R1");
    const two = await ask(first, threadId, owner, "Deux", "R2");
    first.dispose();
    forgetMemory([threadId]);

    await runner();
    const store = ɵGLOBAL_STORE.peek(threadId);
    expect(store?.historicRuns.map((run) => run.runId)).toEqual([one, two]);
  });

  test("effacer ses conversations les efface aussi en base", async () => {
    const target = await runner();
    const threadId = `t-${randomUUID()}`;
    const owner = `u-${randomUUID()}`;
    await ask(target, threadId, owner, "À effacer", "OK");
    target.clearThreads({ ownerId: owner } as never);
    await target.flush();
    const rows = await database
      .select()
      .from(localThreads)
      .where(eq(localThreads.id, threadId));
    expect(rows).toEqual([]);
  });

  test("une écriture qui échoue est signalée sans casser la conversation", async () => {
    const errors: string[] = [];
    const broken = {
      transaction: async () => {
        throw new Error("base indisponible");
      },
      select: () => ({
        from: () => ({ orderBy: () => ({ limit: async () => [] }) }),
      }),
    } as never;
    const target = await PostgresAgentRunner.create({
      database: broken,
      onWriteError: (_error, threadId) => errors.push(threadId),
    });
    runners.push(target);
    const threadId = `t-${randomUUID()}`;
    const owner = `u-${randomUUID()}`;
    await ask(target, threadId, owner, "Bonjour", "Toujours là");
    expect(errors).toContain(threadId);
    expect(
      JSON.stringify(
        target.getThreadMessages(threadId, { ownerId: owner } as never),
      ),
    ).toContain("Toujours là");
  });
});
