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
import { from, lastValueFrom, mergeMap, of, toArray } from "rxjs";
import { createDatabase } from "../src/db/client";
import { localThreadRuns, localThreads } from "../src/db/schema/threads";
import { serverRunnerView } from "../src/runtime/local-thread-platform";
import {
  PostgresAgentRunner,
  type TourDuNavigateur,
} from "../src/runtime/postgres-agent-runner";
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

  test("un avis sur un fil effacé en base ne signale pas une panne d'écriture", async () => {
    const erreurs: unknown[] = [];
    const target = await PostgresAgentRunner.create({
      database,
      onWriteError: (error) => erreurs.push(error),
    });
    runners.push(target);
    const threadId = `t-${randomUUID()}`;
    const owner = `u-${randomUUID()}`;
    await ask(target, threadId, owner, "Quel jour ?", "Vendredi.");
    await target.ensureLoaded(threadId);
    // Un autre réplica efface le fil que ce processus a encore en mémoire.
    await database.delete(localThreads).where(eq(localThreads.id, threadId));
    expect(ɵGLOBAL_STORE.peek(threadId)?.ownerId).toBe(owner);
    await expect(
      target.recordDeadlineLine({
        ownerUserId: owner,
        threadId,
        agentId: "echo",
        id: `approval:${randomUUID()}:deadline`,
        text: "Le délai a expiré.",
      }),
    ).rejects.toThrow("introuvable");
    await target.flush();
    expect(erreurs).toEqual([]);
  });

  test("l'avis de délai s'ajoute une seule fois au fil de sa personne, sans nouveau run", async () => {
    const first = await runner();
    const owner = `u-${randomUUID()}`;
    const stranger = `u-${randomUUID()}`;
    const threadId = `t-${randomUUID()}`;
    const elsewhere = `t-${randomUUID()}`;
    const runId = await ask(first, threadId, owner, "Quel jour ?", "Vendredi.");
    await ask(first, elsewhere, stranger, "Où ?", "Ici.");
    const initial = first.getThreadMessages(threadId, { ownerId: owner });
    const other = first.getThreadMessages(elsewhere, { ownerId: stranger });
    const line = {
      ownerUserId: owner,
      threadId,
      agentId: "echo",
      id: `person-response:${randomUUID()}:deadline`,
      text: "Le délai a expiré.",
    };
    const expected = [
      ...initial,
      { id: line.id, role: "assistant" as const, content: line.text },
    ];
    const second = await runner();
    await Promise.all([
      first.recordDeadlineLine(line),
      second.recordDeadlineLine(line),
    ]);
    second.dispose();
    expect(first.getThreadMessages(threadId, { ownerId: owner })).toEqual(
      expected,
    );
    expect(first.getThreadMessages(threadId, { ownerId: stranger })).toEqual(
      [],
    );
    await expect(
      first.recordDeadlineLine({ ...line, threadId: elsewhere }),
    ).rejects.toThrow("introuvable");
    const absent = `t-${randomUUID()}`;
    await expect(
      first.recordDeadlineLine({ ...line, threadId: absent }),
    ).rejects.toThrow("introuvable");
    expect(await first.ensureLoaded(absent)).toBe("absent");
    expect(first.getThreadMessages(elsewhere, { ownerId: stranger })).toEqual(
      other,
    );
    const runs = await database
      .select()
      .from(localThreadRuns)
      .where(eq(localThreadRuns.threadId, threadId));
    expect(runs.map((r) => r.runId)).toEqual([runId]);
    first.dispose();
    forgetMemory([threadId, elsewhere]);
    const restarted = await runner();
    expect(restarted.getThreadMessages(threadId, { ownerId: owner })).toEqual(
      expected,
    );
    expect(
      restarted.getThreadMessages(elsewhere, { ownerId: stranger }),
    ).toEqual(other);
  });

  test("un tour de la page est annoncé une fois, sans les avis ; un tour du serveur ne l'est pas (#2202)", async () => {
    const target = await runner();
    const vus: TourDuNavigateur[] = [];
    target.auxToursDuNavigateur(async (tour) => {
      // Annoncé après l'écriture : la réponse est déjà relisible.
      const [fil] = await database
        .select({ messages: localThreads.messages })
        .from(localThreads)
        .where(eq(localThreads.id, tour.threadId));
      expect(JSON.stringify(fil?.messages)).toContain("Voilà.");
      vus.push(tour);
    });
    const owner = `u-${randomUUID()}`;
    const threadId = `t-${randomUUID()}`;
    await ask(target, threadId, owner, "Avant ?", "Voilà.");
    expect(vus).toHaveLength(1);
    vus.length = 0;
    const demande = {
      id: randomUUID(),
      role: "user" as const,
      content: "Prêt ?",
    };
    const tour = (agent: EchoAgent) => ({
      threadId,
      ownerId: owner,
      agent,
      input: {
        runId: randomUUID(),
        threadId,
        messages: [demande],
        context: [],
        tools: [],
        state: {},
        forwardedProps: {},
      },
    });
    const agent = new EchoAgent("Voilà.");
    agent.messages = [demande];
    const release = Promise.withResolvers<void>();
    const echo = agent.run.bind(agent);
    agent.run = (input) =>
      from(release.promise).pipe(mergeMap(() => echo(input)));
    const fini = lastValueFrom(
      target.run(tour(agent) as never).pipe(toArray()),
    );
    // Un avis du serveur arrivé pendant le tour s'annonce lui-même : ce n'est pas la réponse.
    await target.recordDeadlineLine({
      ownerUserId: owner,
      threadId,
      agentId: "echo",
      id: `avis-${randomUUID()}`,
      text: "Le délai a expiré.",
    });
    release.resolve();
    await fini;
    await target.flush();
    expect(vus).toHaveLength(1);
    expect(vus[0]).toMatchObject({
      threadId,
      ownerId: owner,
      agentId: "echo",
      arrete: false,
      enEchec: false,
    });
    expect([...(vus[0]?.recus ?? [])]).toEqual([demande.id]);
    expect(vus[0]?.messages.map(({ content }) => content)).toEqual([
      "Prêt ?",
      "Voilà.",
    ]);

    // Une tâche programmée, un relais, une reprise : qui les lance dit déjà leur fin.
    const programme = new EchoAgent("Fait à l'heure dite.");
    programme.messages = [demande];
    await new Promise<void>((resolve, reject) =>
      serverRunnerView(target as never)
        .run(tour(programme) as never)
        .subscribe({ next() {}, error: reject, complete: resolve }),
    );
    await target.flush();
    await target.ensureLoaded(threadId);
    expect(
      JSON.stringify(target.getThreadMessages(threadId, { ownerId: owner })),
    ).toContain("Fait à l'heure dite.");
    expect(vus).toHaveLength(1);
  });

  test("l'instantané tardif du tour en cours conserve l'avis et les autres messages", async () => {
    const first = await runner();
    const owner = `u-${randomUUID()}`;
    const threadId = `t-${randomUUID()}`;
    await ask(
      first,
      threadId,
      owner,
      "Question précédente",
      "Première réponse",
    );
    const scope = { ownerId: owner };
    const prior = first.getThreadMessages(threadId, scope);
    const agent = new EchoAgent("Derniers mots du tour");
    const release = Promise.withResolvers<void>();
    const echo = agent.run.bind(agent);
    agent.run = (input) =>
      from(release.promise).pipe(mergeMap(() => echo(input)));
    const question = {
      id: randomUUID(),
      role: "user" as const,
      content: "Suite",
    };
    agent.messages = [question];
    const finished = lastValueFrom(
      first
        .run({
          threadId,
          ownerId: owner,
          agent,
          input: {
            runId: randomUUID(),
            threadId,
            messages: [question],
            context: [],
            tools: [],
            state: {},
            forwardedProps: {},
          },
        } as never)
        .pipe(toArray()),
    );
    const notice = {
      id: `avis-${randomUUID()}`,
      role: "assistant" as const,
      content: "Le délai a expiré.",
    };
    try {
      expect(ɵGLOBAL_STORE.peek(threadId)?.isRunning).toBe(true);
      await first.recordDeadlineLine({
        ownerUserId: owner,
        threadId,
        agentId: "echo",
        id: notice.id,
        text: notice.content,
      });
      expect(first.getThreadMessages(threadId, scope)).toEqual([
        ...prior,
        notice,
      ]);
      expect(ɵGLOBAL_STORE.peek(threadId)?.historicRuns).toHaveLength(1);
      expect(first.getThreadMessages(threadId)).toEqual([]);
      expect(
        first.getThreadMessages(threadId, { ownerId: "autre-personne" }),
      ).toEqual([]);
    } finally {
      release.resolve();
      await finished;
      await first.flush();
    }
    const expected = [
      ...prior,
      question,
      expect.objectContaining({
        role: "assistant",
        content: "Derniers mots du tour",
      }),
      notice,
    ];
    const messages = first.getThreadMessages(threadId, scope);
    expect(messages).toEqual(expected);
    expect(ɵGLOBAL_STORE.peek(threadId)?.approxMessagesSnapshotBytes).toBe(
      JSON.stringify(messages).length,
    );
    first.dispose();
    forgetMemory([threadId]);
    expect((await runner()).getThreadMessages(threadId, scope)).toEqual(
      expected,
    );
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
