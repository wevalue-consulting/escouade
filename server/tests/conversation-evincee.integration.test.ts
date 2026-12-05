// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type RunAgentInput,
} from "@ag-ui/client";
import { ɵGLOBAL_STORE, ɵINMEMORY_DEFAULTS } from "@copilotkit/runtime/v2";
import { count, eq, inArray } from "drizzle-orm";
import { lastValueFrom, of, toArray } from "rxjs";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { createAgentFetch } from "../src/agents/endpoint";
import { createThreadReader } from "../src/channels/thread-status";
import { loadConfig } from "../src/config";
import { mountCopilotRuntime, registeredAgentFromRow } from "../src/copilot";
import { createDatabase } from "../src/db/client";
import { localThreadRuns, localThreads } from "../src/db/schema/threads";
import {
  createLocalThreadPlatform,
  getLocalThread,
} from "../src/runtime/local-thread-platform";
import {
  evictionLine,
  keepHistory,
  PostgresAgentRunner,
} from "../src/runtime/postgres-agent-runner";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

/**
 * #190 : une conversation que la mémoire bornée du runtime a évincée est relue en base avant d'être
 * servie, et un run qui démarre dessus ne raccourcit jamais son historique en base.
 *
 * Les bornes du store sont celles du processus entier (`ɵGLOBAL_STORE`) : chaque test les réduit,
 * vide le store, et les remet à celles du runtime en partant.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const runners: PostgresAgentRunner[] = [];
let bot: ReturnType<typeof Bun.serve>;

/** Un Bot AG-UI factice : il répond « Reçu : » suivi du dernier message. */
beforeAll(() => {
  bot = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const input = (await request.json()) as RunAgentInput;
      const last = input.messages.at(-1);
      const said = last && typeof last.content === "string" ? last.content : "";
      const messageId = randomUUID();
      const events = [
        { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
        { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
        {
          type: "TEXT_MESSAGE_CONTENT",
          messageId,
          delta: `Reçu : ${said}`,
        },
        { type: "TEXT_MESSAGE_END", messageId },
        { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
      ];
      return new Response(
        events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
});

function resetStore() {
  ɵGLOBAL_STORE.clear();
  ɵGLOBAL_STORE.setLimits(ɵINMEMORY_DEFAULTS);
  ɵGLOBAL_STORE.ɵsetOwnerRetention({});
}

beforeEach(() => {
  for (const runner of runners.splice(0)) runner.dispose();
  resetStore();
});

afterEach(() => {
  for (const runner of runners.splice(0)) runner.dispose();
  resetStore();
});

afterAll(async () => {
  bot.stop(true);
  await database.$client.close?.();
});

type Limits = { maxThreads?: number; maxRunsPerThread?: number };

function postgresEnvironment() {
  const environment = testEnvironment();
  for (const name of Object.keys(environment)) {
    if (name.includes("INTELLIGENCE") || name.startsWith("COPILOTKIT")) {
      delete environment[name];
    }
  }
  return environment;
}

async function durable(limits: Limits) {
  const runner = await PostgresAgentRunner.create({ database, ...limits });
  runners.push(runner);
  return runner;
}

/** Le runtime tel que le serveur le monte, pour une personne. */
function mount(runner: PostgresAgentRunner, person: { id: string }) {
  const row = registeredAgentFromRow({
    id: "echo",
    name: "Écho",
    type: "remote_ag_ui",
    configuration: { endpoint: `http://127.0.0.1:${bot.port}/` },
    title: "Répète.",
    roleDescription: "Répète.",
  });
  if (!row) throw new Error("le Bot n'a pas été lu");
  return mountCopilotRuntime(
    loadConfig(postgresEnvironment()),
    createActorAgentResolver({
      model: { provider: "openai", defaultModel: "unused" },
      loadAgents: async () => [row],
      resolveModelApiKey: async () => null,
      agentFetch: createAgentFetch({ allowPrivateHosts: true }),
    }),
    async () => ({ ...person, name: "Camille" }),
    async () => ({ id: person.id, role: "user" }),
    { runner },
  );
}

type Handler = { fetch: (request: Request) => Promise<Response> | Response };

/** Un message du navigateur, avec ce que l'écran montrait de la conversation. */
async function say(
  handler: Handler,
  threadId: string,
  text: string,
  prior: unknown[] = [],
) {
  const runId = `run-${randomUUID()}`;
  const response = await handler.fetch(
    new Request("http://127.0.0.1/api/copilotkit/agent/echo/run", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify({
        threadId,
        runId,
        state: {},
        messages: [
          ...(prior as RunAgentInput["messages"]),
          { id: `m-${runId}`, role: "user", content: text },
        ],
        tools: [],
        context: [],
        forwardedProps: {},
      } satisfies RunAgentInput),
    }),
  );
  return { status: response.status, body: await response.text() };
}

/** Ce que la route des messages rend au navigateur (`app/src/lib/copilot/thread-messages.ts`). */
async function screen(handler: Handler, threadId: string) {
  const response = await handler.fetch(
    new Request(
      `http://127.0.0.1/api/copilotkit/threads/${encodeURIComponent(threadId)}/messages?agentId=echo`,
    ),
  );
  if (!response.ok) return [];
  const body = (await response.json()) as { messages?: unknown[] };
  return body.messages ?? [];
}

async function stored(threadId: string) {
  const [row] = await database
    .select()
    .from(localThreads)
    .where(eq(localThreads.id, threadId));
  return (row?.messages ?? []) as { id: string; content?: unknown }[];
}

/**
 * Dans l'ordre donné, du plus ancien au plus récent, et plus récentes que toute autre conversation
 * de la base de test : ce que lit le démarrage.
 */
async function dated(threadIds: string[]) {
  const start = Date.now() + 60_000;
  for (const [index, id] of threadIds.entries()) {
    await database
      .update(localThreads)
      .set({ updatedAt: new Date(start + index * 60_000) })
      .where(eq(localThreads.id, id));
  }
}

/** Retire de la base de test des conversations datées dans le futur par `dated`. */
async function forget(threadIds: string[]) {
  await database
    .delete(localThreads)
    .where(inArray(localThreads.id, threadIds));
}

const contents = (messages: unknown[]) =>
  messages.map((message) => (message as { content?: unknown }).content);

/** Un Bot en mémoire, pour les runs lancés directement sur le runner. */
class EchoAgent extends AbstractAgent {
  constructor() {
    super({ agentId: "echo" });
  }
  run(input: RunAgentInput) {
    const messageId = randomUUID();
    const last = input.messages.at(-1);
    return of(
      ...([
        {
          type: EventType.RUN_STARTED,
          runId: input.runId,
          threadId: input.threadId,
        },
        { type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant" },
        {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId,
          delta: `Reçu : ${String(last?.content ?? "")}`,
        },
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

/** Un run lancé sur le runner sans passer par le runtime, avec l'historique qu'on lui donne. */
async function runDirect(
  runner: PostgresAgentRunner,
  threadId: string,
  ownerId: string,
  text: string,
  prior: unknown[] = [],
  options: { flush?: boolean } = {},
) {
  const agent = new EchoAgent();
  const message = { id: randomUUID(), role: "user" as const, content: text };
  agent.messages = [...(prior as RunAgentInput["messages"]), message];
  const runId = randomUUID();
  await lastValueFrom(
    runner
      .run({
        threadId,
        ownerId,
        agent,
        input: {
          runId,
          threadId,
          messages: agent.messages,
          context: [],
          tools: [],
          state: {},
          forwardedProps: {},
        },
      } as never)
      .pipe(toArray()),
  );
  if (options.flush !== false) await runner.flush();
}

describe("une conversation évincée de la mémoire", () => {
  test("bornes à deux conversations : la première, évincée, est servie entière et garde tout son historique", async () => {
    const runner = await durable({ maxThreads: 2 });
    const person = { id: `u-${randomUUID()}` };
    const runtime = mount(runner, person);
    const [first, second, third] = [1, 2, 3].map(() => `t-${randomUUID()}`);

    await say(runtime.handler, first, "Un");
    await runner.flush();
    await say(
      runtime.handler,
      first,
      "Deux",
      await screen(runtime.handler, first),
    );
    await say(runtime.handler, second, "Autre");
    await say(runtime.handler, third, "Encore une");
    await runner.flush();
    expect(ɵGLOBAL_STORE.peek(first)).toBeUndefined();
    expect((await stored(first)).length).toBe(4);

    // La route des messages la sert entière, comme `/api/threads`.
    const shown = await screen(runtime.handler, first);
    expect(contents(shown)).toEqual(["Un", "Reçu : Un", "Deux", "Reçu : Deux"]);
    ɵGLOBAL_STORE.clear();
    expect(
      await createThreadReader({ getThread: getLocalThread })(first, person.id),
    ).toBe("known");

    // Un nouveau message laisse en base tout l'historique, plus le nouveau tour.
    ɵGLOBAL_STORE.clear();
    await say(runtime.handler, second, "Pour évincer");
    await say(runtime.handler, third, "Encore");
    await runner.flush();
    expect(ɵGLOBAL_STORE.peek(first)).toBeUndefined();
    const again = await say(
      runtime.handler,
      first,
      "Trois",
      await screen(runtime.handler, first),
    );
    expect(again.body).toContain("Reçu : Trois");
    await runner.flush();
    expect(contents(await stored(first))).toEqual([
      "Un",
      "Reçu : Un",
      "Deux",
      "Reçu : Deux",
      "Trois",
      "Reçu : Trois",
    ]);

    // Une reprise après validation lit l'historique par la face plateforme : tout y est.
    ɵGLOBAL_STORE.clear();
    const platform = createLocalThreadPlatform(runner);
    const resumed = await platform.getThreadMessages({
      threadId: first,
      userId: person.id,
    });
    expect(resumed.messages.map((message) => message.content)).toEqual([
      "Un",
      "Reçu : Un",
      "Deux",
      "Reçu : Deux",
      "Trois",
      "Reçu : Trois",
    ]);
  }, 30_000);

  test("un run parti d'une mémoire vide ne raccourcit pas l'historique en base (la perte de l'étape 1)", async () => {
    const runner = await durable({ maxThreads: 2 });
    const owner = `u-${randomUUID()}`;
    const [first, second, third] = [1, 2, 3].map(() => `t-${randomUUID()}`);
    await runDirect(runner, first, owner, "Un");
    await runDirect(
      runner,
      first,
      owner,
      "Deux",
      runner.getThreadMessages(first, { ownerId: owner } as never),
    );
    await runDirect(runner, second, owner, "B");
    await runDirect(runner, third, owner, "C");
    expect(ɵGLOBAL_STORE.peek(first)).toBeUndefined();
    expect((await stored(first)).length).toBe(4);

    // Sans relecture, comme avant #190 : l'écran vide, le run part d'une mémoire vide.
    const empty = runner.getThreadMessages(first, { ownerId: owner } as never);
    expect(empty).toEqual([]);
    await runDirect(runner, first, owner, "Trois", empty);

    expect(contents(await stored(first))).toEqual([
      "Un",
      "Reçu : Un",
      "Deux",
      "Reçu : Deux",
      "Trois",
      "Reçu : Trois",
    ]);
    // La mémoire, qui n'avait que ce run, est relue entière à la lecture suivante.
    const runtime = mount(runner, { id: owner });
    expect(contents(await screen(runtime.handler, first))).toEqual([
      "Un",
      "Reçu : Un",
      "Deux",
      "Reçu : Deux",
      "Trois",
      "Reçu : Trois",
    ]);
  }, 30_000);

  test("après un redémarrage, la plus ancienne est servie à son propriétaire seul, même 24 heures après son éviction", async () => {
    const owner = { id: `u-${randomUUID()}` };
    const stranger = { id: `u-${randomUUID()}` };
    const first = await durable({ maxThreads: 2 });
    const ids = [1, 2, 3].map(() => `t-${randomUUID()}`);
    for (const id of ids) await runDirect(first, id, owner.id, `Dans ${id}`);
    await dated(ids);
    const oldest = ids[0] as string;

    // Redémarrage : la mémoire vidée, la base intacte ; le démarrage ne relit que les plus récentes.
    first.dispose();
    ɵGLOBAL_STORE.clear();
    let now = Date.now();
    ɵGLOBAL_STORE.ɵsetOwnerRetention({ now: () => now });
    const restarted = await durable({ maxThreads: 2 });
    expect(ɵGLOBAL_STORE.peek(oldest)).toBeUndefined();

    // Évincée une fois servie, puis 25 heures passent : le store a oublié son propriétaire.
    const own = mount(restarted, owner);
    expect(contents(await screen(own.handler, oldest))).toEqual([
      `Dans ${oldest}`,
      `Reçu : Dans ${oldest}`,
    ]);
    for (const id of [ids[1], ids[2]] as string[])
      await say(own.handler, id, "Suite", await screen(own.handler, id));
    await restarted.flush();
    expect(ɵGLOBAL_STORE.peek(oldest)).toBeUndefined();
    now += 25 * 60 * 60 * 1000;
    expect(ɵGLOBAL_STORE.ownerOf(oldest)).toBeUndefined();

    // Quelqu'un d'autre : ni l'écran, ni `/api/threads`, ni un run ne lui donnent la conversation.
    const other = mount(restarted, stranger);
    expect(await screen(other.handler, oldest)).toEqual([]);
    ɵGLOBAL_STORE.clear();
    expect(
      await createThreadReader({ getThread: getLocalThread })(
        oldest,
        stranger.id,
      ),
    ).toBe("unknown");
    ɵGLOBAL_STORE.clear();
    const intrusion = await say(other.handler, oldest, "C'est à moi");
    expect(intrusion.body).not.toContain("Reçu : C'est à moi");
    await restarted.flush();
    const [row] = await database
      .select()
      .from(localThreads)
      .where(eq(localThreads.id, oldest));
    expect(row?.ownerId).toBe(owner.id);
    expect(JSON.stringify(row?.messages)).not.toContain("C'est à moi");

    // Son propriétaire, lui, la retrouve entière.
    ɵGLOBAL_STORE.clear();
    expect(contents(await screen(own.handler, oldest))).toEqual([
      `Dans ${oldest}`,
      `Reçu : Dans ${oldest}`,
    ]);
    expect(ɵGLOBAL_STORE.ownerOf(oldest)).toBe(owner.id);
    await forget(ids);
  }, 30_000);

  test("chaque éviction écrit sa ligne de journal en français", async () => {
    // Sans relecture au démarrage : seules les conversations du test sont en mémoire.
    const runner = new PostgresAgentRunner({ database, maxThreads: 2 });
    runners.push(runner);
    const owner = `u-${randomUUID()}`;
    const ids = [1, 2, 3, 4].map(() => `t-${randomUUID()}`);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const id of ids) await runDirect(runner, id, owner, "Bonjour");
      const lines = warn.mock.calls
        .map((call) => String(call[0]))
        .filter((line) => line.startsWith("Conversation "));
      expect(lines).toEqual([
        evictionLine({
          threadId: ids[0] as string,
          inMemory: 2,
          bound: "maxThreads",
          limits: { maxThreads: 2, maxBytes: ɵINMEMORY_DEFAULTS.maxBytes },
        }),
        evictionLine({
          threadId: ids[1] as string,
          inMemory: 2,
          bound: "maxThreads",
          limits: { maxThreads: 2, maxBytes: ɵINMEMORY_DEFAULTS.maxBytes },
        }),
      ]);
      expect(lines[0]).toBe(
        `Conversation ${ids[0]} retirée de la mémoire du serveur : 2 conversations en mémoire, borne de 2 conversations atteinte. Elle reste en base et sera relue à sa prochaine lecture.`,
      );
      // Un effacement demandé n'est pas une éviction.
      runner.clearThreads({ ownerId: owner } as never);
      await runner.flush();
      expect(
        warn.mock.calls.filter((call) =>
          String(call[0]).startsWith("Conversation "),
        ),
      ).toHaveLength(2);
    } finally {
      warn.mockRestore();
    }
    expect(
      evictionLine({
        threadId: "t",
        inMemory: 999,
        bound: "maxBytes",
        limits: { maxThreads: 1000, maxBytes: 512 * 1024 ** 2 },
      }),
    ).toContain("999 conversations en mémoire, borne de 512 Mo atteinte");
  }, 30_000);

  test("trois conversations en base et une borne de deux : le démarrage lit au plus deux conversations et leurs runs", async () => {
    const first = await durable({ maxRunsPerThread: 3 });
    const owner = `u-${randomUUID()}`;
    const ids = [1, 2, 3].map(() => `t-${randomUUID()}`);
    for (const id of ids) {
      for (const turn of [1, 2, 3, 4]) {
        await runDirect(first, id, owner, `Tour ${turn}`);
      }
    }
    await dated(ids);
    first.dispose();
    ɵGLOBAL_STORE.clear();

    const restarted = new PostgresAgentRunner({
      database,
      maxThreads: 2,
      maxRunsPerThread: 3,
    });
    runners.push(restarted);
    const read = await restarted.hydrate();
    expect(read.threads).toBe(2);
    expect(read.runs).toBeLessThanOrEqual(2 * 3);
    expect(ɵGLOBAL_STORE.size).toBeLessThanOrEqual(2);
    expect(ɵGLOBAL_STORE.peek(ids[0] as string)).toBeUndefined();
    const latest = ɵGLOBAL_STORE.peek(ids[2] as string);
    expect(latest?.historicRuns).toHaveLength(3);

    // Une borne à zéro conversation : le démarrage ne lit rien.
    ɵGLOBAL_STORE.clear();
    const none = new PostgresAgentRunner({ database, maxThreads: 0 });
    runners.push(none);
    expect(await none.hydrate()).toEqual({ threads: 0, runs: 0 });
    await forget(ids);
  }, 30_000);

  test("une conversation de plus de 100 tours garde tout son historique en base et à l'écran", async () => {
    const runner = await durable({ maxThreads: 2 });
    const owner = { id: `u-${randomUUID()}` };
    const threadId = `t-${randomUUID()}`;
    const turns = 101;
    for (let turn = 1; turn <= turns; turn++) {
      await runDirect(
        runner,
        threadId,
        owner.id,
        `Tour ${turn}`,
        runner.getThreadMessages(threadId, { ownerId: owner.id } as never),
      );
    }
    expect(ɵGLOBAL_STORE.peek(threadId)?.historicRuns).toHaveLength(100);
    const [runs] = await database
      .select({ value: count() })
      .from(localThreadRuns)
      .where(eq(localThreadRuns.threadId, threadId));
    expect(runs?.value).toBe(turns);
    expect(await stored(threadId)).toHaveLength(turns * 2);

    const runtime = mount(runner, owner);
    expect(await screen(runtime.handler, threadId)).toHaveLength(turns * 2);
    // Évincée puis relue : toujours tout à l'écran, et les 100 derniers runs en mémoire.
    ɵGLOBAL_STORE.clear();
    const shown = await screen(runtime.handler, threadId);
    expect(shown).toHaveLength(turns * 2);
    expect(contents(shown).slice(0, 2)).toEqual(["Tour 1", "Reçu : Tour 1"]);
    expect(ɵGLOBAL_STORE.peek(threadId)?.historicRuns).toHaveLength(100);
  }, 60_000);
});

describe("les gardes de l'écriture et de la relecture", () => {
  test("un run d'une autre personne parti sans relecture n'écrit rien, et le propriétaire garde sa conversation", async () => {
    const refused: string[] = [];
    const runner = new PostgresAgentRunner({
      database,
      maxThreads: 2,
      onWriteError: (_error, threadId) => refused.push(threadId),
    });
    runners.push(runner);
    const owner = { id: `u-${randomUUID()}` };
    const stranger = { id: `u-${randomUUID()}` };
    const threadId = `t-${randomUUID()}`;
    await runDirect(runner, threadId, owner.id, "À moi");

    // Évincée, et le store a oublié son propriétaire : la relecture préalable a échoué, le run
    // de l'autre personne part directement sur le runner.
    ɵGLOBAL_STORE.clear();
    expect(ɵGLOBAL_STORE.ownerOf(threadId)).toBeUndefined();
    await runDirect(runner, threadId, stranger.id, "Je prends");

    expect(refused).toEqual([threadId]);
    const [row] = await database
      .select()
      .from(localThreads)
      .where(eq(localThreads.id, threadId));
    expect(row?.ownerId).toBe(owner.id);
    expect(contents(row?.messages ?? [])).toEqual(["À moi", "Reçu : À moi"]);
    const [runs] = await database
      .select({ value: count() })
      .from(localThreadRuns)
      .where(eq(localThreadRuns.threadId, threadId));
    expect(runs?.value).toBe(1);

    // La mémoire ne la tient plus au nom de l'autre : elle est relue pour son propriétaire.
    expect(ɵGLOBAL_STORE.peek(threadId)).toBeUndefined();
    expect(ɵGLOBAL_STORE.ownerOf(threadId)).toBe(owner.id);
    expect(runner.isThreadAccessible(threadId, stranger as never)).toBe(false);
    expect(
      await createThreadReader({ getThread: getLocalThread })(
        threadId,
        owner.id,
      ),
    ).toBe("known");
    expect(
      contents(await screen(mount(runner, owner).handler, threadId)),
    ).toEqual(["À moi", "Reçu : À moi"]);
    const platform = createLocalThreadPlatform(runner);
    expect(
      await platform.getOrCreateThread({
        threadId,
        userId: owner.id,
        agentId: "echo",
      }),
    ).toEqual({ thread: { id: threadId }, created: false });
    expect(
      await createThreadReader({ getThread: getLocalThread })(
        threadId,
        stranger.id,
      ),
    ).toBe("unknown");
  }, 30_000);

  test("une relecture attend l'écriture encore en file : aucun tour n'est perdu, et deux relectures n'en font qu'une", async () => {
    let blocked = false;
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let selects = 0;
    const gated = new Proxy(database, {
      get(target, property, receiver) {
        if (property === "transaction")
          return async (...args: Parameters<typeof database.transaction>) => {
            if (blocked) await gate;
            return target.transaction(...args);
          };
        if (property === "select")
          return (...args: Parameters<typeof database.select>) => {
            selects += 1;
            return target.select(...args);
          };
        const value = Reflect.get(target, property, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const runner = new PostgresAgentRunner({ database: gated, maxThreads: 2 });
    runners.push(runner);
    const owner = `u-${randomUUID()}`;
    const threadId = `t-${randomUUID()}`;
    await runDirect(runner, threadId, owner, "Un");

    // Le deuxième tour finit, mais son écriture reste en file ; puis la mémoire l'évince.
    blocked = true;
    await runDirect(
      runner,
      threadId,
      owner,
      "Deux",
      runner.getThreadMessages(threadId, { ownerId: owner } as never),
      { flush: false },
    );
    ɵGLOBAL_STORE.clear();
    selects = 0;
    const first = runner.ensureLoaded(threadId);
    const second = runner.ensureLoaded(threadId);
    await Bun.sleep(50);
    expect(selects).toBe(0);
    release();
    expect(await Promise.all([first, second])).toEqual([true, true]);
    // Une ligne de conversation, puis ses runs : une seule relecture pour les deux appels.
    expect(selects).toBe(2);

    const shown = runner.getThreadMessages(threadId, {
      ownerId: owner,
    } as never);
    expect(contents(shown)).toEqual(["Un", "Reçu : Un", "Deux", "Reçu : Deux"]);
    await runDirect(runner, threadId, owner, "Trois", shown);
    expect(contents(await stored(threadId))).toEqual([
      "Un",
      "Reçu : Un",
      "Deux",
      "Reçu : Deux",
      "Trois",
      "Reçu : Trois",
    ]);
  }, 30_000);

  test("un fil retiré pour être supprimé ne revient pas par une relecture en vol", async () => {
    const runner = new PostgresAgentRunner({ database, maxThreads: 2 });
    runners.push(runner);
    const owner = `u-${randomUUID()}`;
    const threadId = `t-${randomUUID()}`;
    await runDirect(runner, threadId, owner, "Fil de sous-agent");
    ɵGLOBAL_STORE.clear();

    // La relecture démarre, la purge passe avant la suppression en base.
    const loading = runner.ensureLoaded(threadId);
    await runner.forgetThreads([threadId]);
    expect(await loading).toBe(false);
    expect(ɵGLOBAL_STORE.peek(threadId)).toBeUndefined();
    // Et une relecture lancée après la purge, avant que la base ne soit vidée, non plus.
    expect(await runner.ensureLoaded(threadId)).toBe(false);
    expect(ɵGLOBAL_STORE.peek(threadId)).toBeUndefined();
    await forget([threadId]);
  }, 30_000);
});

describe("keepHistory", () => {
  const m = (id: string, content = id) => ({ id, role: "user", content });

  test("un instantané qui porte toute la base est écrit tel quel, même raccourci ailleurs", () => {
    expect(keepHistory([m("a"), m("b")], [m("a"), m("b"), m("c")])).toEqual([
      m("a"),
      m("b"),
      m("c"),
    ]);
  });

  test("un instantané qui a perdu la base la garde devant lui", () => {
    expect(keepHistory([m("a"), m("b")], [m("c"), m("d")])).toEqual([
      m("a"),
      m("b"),
      m("c"),
      m("d"),
    ]);
  });

  test("un message présent des deux côtés prend sa version la plus récente", () => {
    expect(keepHistory([m("a"), m("b")], [m("b", "B modifié")])).toEqual([
      m("a"),
      m("b", "B modifié"),
    ]);
  });
});
