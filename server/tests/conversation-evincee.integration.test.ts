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
import {
  ThreadAccessDeniedError,
  ɵGLOBAL_STORE,
  ɵINMEMORY_DEFAULTS,
} from "@copilotkit/runtime/v2";
import {
  MAYBE_RUN,
  maybeRun,
  WITHDRAWN_APPROVALS_OFF,
  WITHDRAWN_RULE_ALLOWS,
} from "@openbot/shared/approval-outcomes";
import {
  GRIST_ADD_TOOL,
  GRIST_UPDATE_TOOL,
} from "@openbot/shared/grist-update";
import { count, eq, inArray } from "drizzle-orm";
import { lastValueFrom, of, toArray } from "rxjs";
import { lecteurDesModeles } from "../src/admin/gate";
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
  serverRunnerView,
} from "../src/runtime/local-thread-platform";
import {
  cutsActions,
  evictionLine,
  keepHistory,
  PostgresAgentRunner,
  regenerateCut,
  UNREAD_THREAD,
  writtenHistory,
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
/** Le dernier message de chaque run que le Bot factice a reçu, dans l'ordre : ce qu'il a fait. */
const heard: string[] = [];
let dernierHistorique: RunAgentInput["messages"] = [];
let dernierEtat: RunAgentInput["state"];
let dernieresReprises: RunAgentInput["resume"];
const reponsesEnAttente = new Map<
  string,
  (input: RunAgentInput) => unknown[]
>();

/** Un Bot AG-UI factice : il répond « Reçu : » suivi du dernier message. */
beforeAll(() => {
  bot = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const input = (await request.json()) as RunAgentInput;
      dernierHistorique = input.messages;
      dernierEtat = input.state;
      dernieresReprises = input.resume;
      const last = input.messages.at(-1);
      const said = last && typeof last.content === "string" ? last.content : "";
      heard.push(said);
      const messageId = randomUUID();
      const call = `call-${input.runId}`;
      const events = [
        { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
        // « Agis » : le Bot appelle un outil, et en a le résultat avant de répondre (#599).
        ...(said === "Agis"
          ? [
              {
                type: "TOOL_CALL_START",
                toolCallId: call,
                toolCallName: "noter",
                parentMessageId: `caller-${input.runId}`,
              },
              { type: "TOOL_CALL_ARGS", toolCallId: call, delta: "{}" },
              { type: "TOOL_CALL_END", toolCallId: call },
              {
                type: "TOOL_CALL_RESULT",
                messageId: `result-${input.runId}`,
                toolCallId: call,
                content: "Noté.",
              },
            ]
          : []),
        // « Dessine » : le Bot dessine une interface, un message `activity` (#259).
        ...(said === "Dessine"
          ? [
              {
                type: "ACTIVITY_SNAPSHOT",
                messageId: `surface-${input.runId}`,
                activityType: "generative-ui-surface",
                content: { operations: [] },
              },
            ]
          : []),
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
        (reponsesEnAttente.get(input.threadId)?.(input) ?? events)
          .map((event) => `data: ${JSON.stringify(event)}\n\n`)
          .join(""),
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
  state: RunAgentInput["state"] = {},
  resume?: RunAgentInput["resume"],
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
        state,
        resume,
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

/** Le tour de chaque run en mémoire (« Tour 2 »…), lu dans ses événements. */
const turnsOf = (runs: { events: unknown[] }[]) =>
  runs.map((run) => JSON.stringify(run.events).match(/Tour \d+/)?.[0]);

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
    // Les trois derniers runs, dans l'ordre, et non les trois premiers (#242 : `desc` du `LATERAL`).
    expect(turnsOf(latest?.historicRuns ?? [])).toEqual([
      "Tour 2",
      "Tour 3",
      "Tour 4",
    ]);
    // La relecture d'une conversation évincée lit aussi ses derniers runs (`desc` de `#load`).
    expect(await restarted.ensureLoaded(ids[0] as string)).toBe("loaded");
    expect(
      turnsOf(ɵGLOBAL_STORE.peek(ids[0] as string)?.historicRuns ?? []),
    ).toEqual(["Tour 2", "Tour 3", "Tour 4"]);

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
    expect(await Promise.all([first, second])).toEqual(["loaded", "loaded"]);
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
    expect(await loading).toBe("absent");
    expect(ɵGLOBAL_STORE.peek(threadId)).toBeUndefined();
    // Et une relecture lancée après la purge, avant que la base ne soit vidée, non plus.
    expect(await runner.ensureLoaded(threadId)).toBe("absent");
    expect(ɵGLOBAL_STORE.peek(threadId)).toBeUndefined();
    await forget([threadId]);
  }, 30_000);
});

describe("writtenHistory et regenerateCut (#259)", () => {
  const m = (id: string, role = "user") => ({ id, role, content: id });
  const browser = (...ids: string[]) => ({ ids, mayCut: true });
  const base = [m("u1"), m("a1", "assistant"), m("u2"), m("a2", "assistant")];

  test("un envoi (un message nouveau) ne coupe rien : la fin absente de l'écran reste", () => {
    expect(regenerateCut(base, browser("u1", "a1", "u3"))).toBeUndefined();
    expect(
      writtenHistory(
        base,
        [m("u1"), m("a1", "assistant"), m("u3")],
        browser("u1", "a1", "u3"),
      ),
    ).toEqual([...base, m("u3")]);
  });

  test("un message absent du milieu ou du début reste à sa place", () => {
    const next = [m("u1"), m("u2"), m("a2", "assistant"), m("u3")];
    expect(writtenHistory(base, next, browser("u1", "u2", "a2", "u3"))).toEqual(
      [...base, m("u3")],
    );
    expect(writtenHistory(base, [m("u3")], browser("u3"))).toEqual([
      ...base,
      m("u3"),
    ]);
  });

  test("« Régénérer » coupe après le dernier message renvoyé, pas le premier : un trou d'avant reste", () => {
    expect(regenerateCut(base, browser("u1", "u2"))).toBe(2);
    expect(
      writtenHistory(
        base,
        [m("u1"), m("u2"), m("a2bis", "assistant")],
        browser("u1", "u2"),
      ),
    ).toEqual([
      m("u1"),
      m("a1", "assistant"),
      m("u2"),
      m("a2bis", "assistant"),
    ]);
    // Sans trou, la liste régénérée s'écrit telle quelle.
    const regenerated = [
      m("u1"),
      m("a1", "assistant"),
      m("u2"),
      m("a2bis", "assistant"),
    ];
    expect(writtenHistory(base, regenerated, browser("u1", "a1", "u2"))).toBe(
      regenerated,
    );
  });

  test("ni un tour du serveur, ni une reprise, ni un run vide, ni un run inconnu ne coupent", () => {
    const late = [m("u1"), m("a1", "assistant"), m("r", "assistant")];
    expect(
      regenerateCut(base, { ids: ["u1", "a1"], mayCut: false }),
    ).toBeUndefined();
    expect(regenerateCut(base, browser())).toBeUndefined();
    expect(
      writtenHistory(base, late, { ids: ["u1", "a1"], mayCut: false }),
    ).toEqual([...base, m("r", "assistant")]);
    expect(writtenHistory(base, late)).toEqual([...base, m("r", "assistant")]);
  });

  test("une coupe qui retirerait un appel d'outil ou son résultat retire une étape faite, pas une phrase (#599)", () => {
    const caller = {
      id: "c1",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "call-1",
          type: "function",
          function: { name: "noter", arguments: "{}" },
        },
      ],
    };
    const result = {
      id: "r1",
      role: "tool",
      toolCallId: "call-1",
      content: "Noté.",
    };
    const acted = [m("u1"), caller, result, m("a1", "assistant")];
    // « Réessayer » repart de la demande : l'appel et son résultat seraient coupés.
    expect(cutsActions(acted, browser("u1"))).toBe(true);
    // Le résultat seul, sans son appel : une étape faite aussi.
    expect(cutsActions([m("u1"), result], browser("u1"))).toBe(true);
    // « Régénérer » la dernière phrase, après le résultat : les étapes restent.
    expect(cutsActions(acted, browser("u1", "c1", "r1"))).toBe(false);
    // Rien que des phrases après la demande.
    expect(cutsActions(base, browser("u1", "a1", "u2"))).toBe(false);
    // Un envoi, une reprise, un tour du serveur : rien n'est coupé, rien n'est refusé.
    expect(cutsActions(acted, browser("u1", "u2"))).toBe(false);
    expect(cutsActions(acted, { ids: ["u1"], mayCut: false })).toBe(false);
  });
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

  const caller = (id: string, ...calls: string[]) => ({
    id,
    role: "assistant",
    content: "",
    toolCalls: calls.map((call) => ({
      id: call,
      type: "function",
      function: { name: "outil", arguments: "{}" },
    })),
  });
  const result = (id: string, call: string) => ({
    id,
    role: "tool",
    toolCallId: call,
    content: id,
  });
  const drawn = (id: string) => ({
    id,
    role: "activity",
    activityType: "generative-ui-surface",
    content: {},
  });

  test("un résultat d'outil nouveau se place après son appel et les résultats qui le suivent (#259)", () => {
    const base = [
      m("u1"),
      caller("a", "x", "y"),
      result("rx", "x"),
      drawn("d"),
      m("u2"),
    ];
    const next = [
      m("u1"),
      caller("a", "x", "y"),
      result("rx", "x"),
      result("ry", "y"),
      m("u2"),
      m("u3"),
    ];
    expect(keepHistory(base, next)).toEqual([
      m("u1"),
      caller("a", "x", "y"),
      result("rx", "x"),
      result("ry", "y"),
      drawn("d"),
      m("u2"),
      m("u3"),
    ]);
  });

  /** Un résultat d'outil de ce contenu. */
  const answer = (id: string, call: string, content: unknown) => ({
    id,
    role: "tool",
    toolCallId: call,
    content,
  });
  const forwarded = "Forwarded to client";
  const reconnecting = JSON.stringify({ ok: false, reconnecting: true });
  const notRunYet =
    "Not run: no result came back for this call before the conversation moved on. Run it again if you still need it, or say in your answer that you could not get it.";

  test("une attente de transport que l'instantané a remplacée par la réponse disparaît (#259)", () => {
    for (const waiting of [
      forwarded,
      JSON.stringify(forwarded),
      reconnecting,
      JSON.stringify({ ok: false, snapshotRequired: true }),
    ]) {
      const base = [
        m("u1"),
        caller("a", "x"),
        answer("attente", "x", waiting),
        m("u2"),
      ];
      const next = [
        m("u1"),
        caller("a", "x"),
        answer("reponse", "x", '{"ok":true}'),
      ];
      expect(keepHistory(base, next)).toEqual([
        m("u1"),
        caller("a", "x"),
        answer("reponse", "x", '{"ok":true}'),
        m("u2"),
      ]);
    }
  });

  test("un vrai résultat ne cède ni à « non exécuté », ni à une attente, ni à un autre résultat (#259)", () => {
    for (const real of ['{"ok":true}', { lignes: [1, 2] }, "Trois dossiers."])
      for (const offered of [notRunYet, forwarded, reconnecting, "Autre."]) {
        const base = [
          m("u1"),
          caller("a", "x"),
          answer("vrai", "x", real),
          m("u2"),
        ];
        const next = [
          m("u1"),
          caller("a", "x"),
          answer("nouveau", "x", offered),
          m("u3"),
        ];
        expect(keepHistory(base, next)).toEqual([
          m("u1"),
          caller("a", "x"),
          answer("vrai", "x", real),
          m("u2"),
          m("u3"),
        ]);
      }
  });

  test("« non exécuté » cède au vrai résultat, pas à une attente (#259)", () => {
    const base = [
      m("u1"),
      caller("a", "x"),
      answer("nr", "x", notRunYet),
      m("u2"),
    ];
    expect(
      keepHistory(base, [m("u1"), caller("a", "x"), answer("r", "x", "Fait.")]),
    ).toEqual([m("u1"), caller("a", "x"), answer("r", "x", "Fait."), m("u2")]);
    expect(
      keepHistory(base, [
        m("u1"),
        caller("a", "x"),
        answer("p", "x", forwarded),
        m("u3"),
      ]),
    ).toEqual([...base, m("u3")]);
  });

  /*
   * #423 : l'app répond « peut-être exécuté » à un appel d'application resté sans résultat qui a pu
   * écrire (une validation encore en attente quand la personne a écrit autre chose, par exemple).
   * Accordée plus tard, l'action part, et la suite du serveur apporte son vrai résultat : il doit
   * remplacer « peut-être exécuté », comme il remplace « non exécuté ».
   */
  test("« peut-être exécuté » cède au vrai résultat, pas à une attente (#423)", () => {
    const base = [
      m("u1"),
      caller("a", "x"),
      answer("pe", "x", MAYBE_RUN),
      m("u2"),
    ];
    expect(
      keepHistory(base, [m("u1"), caller("a", "x"), answer("r", "x", "Fait.")]),
    ).toEqual([m("u1"), caller("a", "x"), answer("r", "x", "Fait."), m("u2")]);
    expect(
      keepHistory(base, [
        m("u1"),
        caller("a", "x"),
        answer("p", "x", forwarded),
        m("u3"),
      ]),
    ).toEqual([...base, m("u3")]);
  });

  test("un vrai résultat ne cède pas à « peut-être exécuté » (#423)", () => {
    const base = [
      m("u1"),
      caller("a", "x"),
      answer("vrai", "x", "Invitation créée."),
      m("u2"),
    ];
    expect(
      keepHistory(base, [
        m("u1"),
        caller("a", "x"),
        answer("pe", "x", MAYBE_RUN),
        m("u3"),
      ]),
    ).toEqual([...base, m("u3")]);
  });

  /*
   * #516 : une demande retirée pendant qu'elle attendait la personne n'a rien exécuté. Un autre tour
   * de la même conversation, passé pendant l'attente, a pu écrire « peut-être exécuté » pour son appel
   * (`sanitizeSeededHistory`, #454). La reprise du retrait apporte ce qui s'est passé : sa réponse
   * remplace le « peut-être », et, écrite d'abord, elle reste. Au rang 1, à égalité avec le « peut-être »,
   * la base gardait le sien : le fil disait « peut-être fait » d'une action qui n'avait pas eu lieu.
   */
  test("une demande retirée remplace le « peut-être exécuté » écrit pendant l'attente, et reste (#516)", () => {
    for (const retrait of [WITHDRAWN_APPROVALS_OFF, WITHDRAWN_RULE_ALLOWS]) {
      const peutEtre = [
        m("u1"),
        caller("a", "x"),
        answer("maybe-run:x", "x", MAYBE_RUN),
        m("u2"),
      ];
      expect(
        keepHistory(peutEtre, [
          m("u1"),
          caller("a", "x"),
          answer("retrait", "x", retrait),
        ]),
      ).toEqual([
        m("u1"),
        caller("a", "x"),
        answer("retrait", "x", retrait),
        m("u2"),
      ]);
      const retire = [
        m("u1"),
        caller("a", "x"),
        answer("retrait", "x", retrait),
        m("u2"),
      ];
      expect(
        keepHistory(retire, [
          m("u1"),
          caller("a", "x"),
          answer("maybe-run:x", "x", MAYBE_RUN),
          m("u3"),
        ]),
      ).toEqual([...retire, m("u3")]);
    }
  });

  test("un vrai résultat ne cède pas à une demande retirée, ni un « non exécuté » à elle (#516)", () => {
    const vrai = [
      m("u1"),
      caller("a", "x"),
      answer("vrai", "x", "Invitation créée."),
      m("u2"),
    ];
    expect(
      keepHistory(vrai, [
        m("u1"),
        caller("a", "x"),
        answer("retrait", "x", WITHDRAWN_RULE_ALLOWS),
        m("u3"),
      ]),
    ).toEqual([...vrai, m("u3")]);
    // La réparation de l'app (« non exécuté », une supposition) ne remplace pas le retrait.
    const retire = [
      m("u1"),
      caller("a", "x"),
      answer("retrait", "x", WITHDRAWN_APPROVALS_OFF),
      m("u2"),
    ];
    expect(
      keepHistory(retire, [
        m("u1"),
        caller("a", "x"),
        answer("nr", "x", notRunYet),
        m("u3"),
      ]),
    ).toEqual([...retire, m("u3")]);
  });

  /*
   * #454 : « peut-être exécuté » est reconnu à sa marque (`MAYBE_RUN_HEAD`), pas à sa phrase. Une
   * phrase réécrite un jour, ou celle d'une action d'ordinateur arrêtée en route, reste provisoire :
   * le vrai résultat la remplace encore. Comparée au texte exact, elle devenait un vrai résultat
   * (rang 2), que plus rien ne remplaçait.
   */
  test("une phrase « peut-être exécuté » réécrite cède encore au vrai résultat (#454)", () => {
    const reecrite = maybeRun(
      "the call left before the conversation moved on, and it may have reached the app.",
    );
    expect(reecrite).not.toBe(MAYBE_RUN);
    const base = [m("u1"), caller("a", "x"), answer("pe", "x", reecrite)];
    expect(
      keepHistory(base, [m("u1"), caller("a", "x"), answer("r", "x", "Fait.")]),
    ).toEqual([m("u1"), caller("a", "x"), answer("r", "x", "Fait.")]);
  });

  /*
   * #454 : la phrase telle que la v0.2.12 l'a écrite en base (#423), copiée ici en toutes lettres et
   * non importée : si `MAYBE_RUN` ou sa marque changent, les conversations déjà gardées la portent
   * encore, et elle doit rester provisoire.
   */
  test("un « peut-être exécuté » écrit par la v0.2.12 cède encore au vrai résultat (#454)", () => {
    const v0212 =
      "Maybe run: no result came back for this call, but it may have been carried out, for instance if the turn was stopped after the call was sent. Check whether it happened before running it again, or say in your answer that you do not know whether it was done.";
    const base = [m("u1"), caller("a", "x"), answer("pe", "x", v0212)];
    expect(
      keepHistory(base, [m("u1"), caller("a", "x"), answer("r", "x", "Fait.")]),
    ).toEqual([m("u1"), caller("a", "x"), answer("r", "x", "Fait.")]);
  });

  test("un résultat dont l'appel est nouveau suit l'ordre de l'instantané (#259)", () => {
    expect(
      keepHistory(
        [m("u1"), drawn("d")],
        [m("u1"), caller("a", "y"), result("ry", "y"), m("fin")],
      ),
    ).toEqual([
      m("u1"),
      drawn("d"),
      caller("a", "y"),
      result("ry", "y"),
      m("fin"),
    ]);
  });
});

/**
 * La base du test, dont on règle les lectures : en panne (chaque lecture et chaque écriture lèvent),
 * ou lente (chaque lecture attend qu'on la laisse finir). Le runner n'en voit pas d'autre.
 */
function unsteady() {
  let down = false;
  let gate: Promise<void> | undefined;
  const failure = () => new Error("La base ne répond pas.");
  /** Une requête Drizzle dont le résultat attend `wait`, à travers toute la chaîne de ses appels. */
  const slowed = <T extends object>(value: T, wait: Promise<void>): T =>
    new Proxy(value, {
      get(target, property) {
        const member = Reflect.get(target, property, target);
        if (typeof member !== "function") return member;
        if (property === "then")
          return (
            resolve?: (value: unknown) => unknown,
            reject?: (error: unknown) => unknown,
          ) => wait.then(() => member.call(target, resolve, reject));
        return (...args: unknown[]) => {
          const result = member.apply(target, args);
          return typeof result === "object" && result !== null
            ? slowed(result, wait)
            : result;
        };
      },
    });
  const base = new Proxy(database, {
    get(target, property, receiver) {
      if (property === "select")
        return (...args: Parameters<typeof database.select>) => {
          if (down) throw failure();
          const query = target.select(...args);
          return gate ? slowed(query, gate) : query;
        };
      if (property === "transaction")
        return (...args: Parameters<typeof database.transaction>) =>
          down ? Promise.reject(failure()) : target.transaction(...args);
      const value = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return {
    database: base,
    down: () => {
      down = true;
    },
    up: () => {
      down = false;
    },
    /** Rend les lectures lentes ; rend de quoi les laisser finir. */
    slow: () => {
      let release = () => {};
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return () => {
        gate = undefined;
        release();
      };
    },
  };
}

/** Une requête au runtime telle quelle : son statut et son corps. */
async function call(handler: Handler, path: string, body?: unknown) {
  const response = await handler.fetch(
    new Request(
      `http://127.0.0.1/api/copilotkit/${path}`,
      body === undefined
        ? {}
        : {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "text/event-stream",
            },
            body: JSON.stringify(body),
          },
    ),
  );
  return { status: response.status, body: await response.text() };
}

/** La route des messages, statut compris : `screen` lit une erreur comme une conversation vide. */
const messagesRoute = (handler: Handler, threadId: string) =>
  call(
    handler,
    `threads/${encodeURIComponent(threadId)}/messages?agentId=echo`,
  );

/** Un run qui envoie exactement ces messages, comme « Régénérer » renvoie la liste coupée. */
const runWith = (handler: Handler, threadId: string, messages: unknown[]) =>
  call(handler, "agent/echo/run", {
    threadId,
    runId: `run-${randomUUID()}`,
    state: {},
    messages,
    tools: [],
    context: [],
    forwardedProps: {},
  });

/** La reprise du flux, que l'app lance en ouvrant une conversation (`join-thread.ts`). */
const connect = (handler: Handler, threadId: string) =>
  call(handler, "agent/echo/connect", {
    threadId,
    runId: `run-${randomUUID()}`,
    state: {},
    messages: [],
    tools: [],
    context: [],
    forwardedProps: {},
  });

/** Une conversation de deux tours en base, que la mémoire a évincée. */
async function twoTurnsEvicted(handler: Handler, runner: PostgresAgentRunner) {
  const threadId = `t-${randomUUID()}`;
  await say(handler, threadId, "Un");
  await runner.flush();
  await say(handler, threadId, "Deux", await screen(handler, threadId));
  await runner.flush();
  expect(contents(await stored(threadId))).toEqual([
    "Un",
    "Reçu : Un",
    "Deux",
    "Reçu : Deux",
  ]);
  ɵGLOBAL_STORE.clear();
  return threadId;
}

describe("une relecture échouée ou lente ne raccourcit pas l'historique (#242)", () => {
  test("panne brève : la relecture échoue, la route des messages répond 503, et le run d'après la panne garde tout l'historique", async () => {
    const failed: string[] = [];
    const base = unsteady();
    const runner = new PostgresAgentRunner({
      database: base.database,
      maxThreads: 2,
      onReadError: (_error, threadId) => failed.push(threadId),
    });
    runners.push(runner);
    const runtime = mount(runner, { id: `u-${randomUUID()}` });
    const threadId = await twoTurnsEvicted(runtime.handler, runner);

    // La base tombe le temps d'une relecture. L'app n'a rien à montrer.
    base.down();
    const during = await messagesRoute(runtime.handler, threadId);
    base.up();
    expect(failed).toEqual([threadId]);

    // La base revient. L'écran, resté vide, envoie le seul nouveau message.
    const after = await say(runtime.handler, threadId, "Trois", []);
    expect(after.body).toContain("Reçu : Trois");
    await runner.flush();
    const whole = [
      "Un",
      "Reçu : Un",
      "Deux",
      "Reçu : Deux",
      "Trois",
      "Reçu : Trois",
    ];
    expect(contents(await stored(threadId))).toEqual(whole);
    // La mémoire, qui n'avait que ce tour, est relue entière à la lecture suivante.
    expect(contents(await screen(runtime.handler, threadId))).toEqual(whole);

    // Et la route des messages a dit la panne, au lieu de répondre « vide » (`{messages: []}`, que
    // l'app lit comme une conversation chargée).
    expect(during.status).toBe(503);
    expect(JSON.parse(during.body)).toEqual({
      error: UNREAD_THREAD,
      code: "thread_unavailable",
    });
  }, 30_000);

  test("relecture lente : l'app a renoncé à l'attendre, la relecture finit côté serveur, et le message suivant garde tout l'historique", async () => {
    const base = unsteady();
    const runner = new PostgresAgentRunner({
      database: base.database,
      maxThreads: 2,
    });
    runners.push(runner);
    const runtime = mount(runner, { id: `u-${randomUUID()}` });
    const threadId = await twoTurnsEvicted(runtime.handler, runner);

    // La relecture dépasse le délai de l'app (1,5 s, `THREAD_MESSAGES_DEADLINE_MS`) : l'écran reste
    // vide, avec son avis. Côté serveur, elle finit quand même et remet la conversation en mémoire.
    const release = base.slow();
    const late = screen(runtime.handler, threadId);
    await Bun.sleep(30);
    expect(ɵGLOBAL_STORE.peek(threadId)).toBeUndefined();
    release();
    await late;
    expect(ɵGLOBAL_STORE.peek(threadId)).toBeDefined();

    // Le message suivant part de l'écran vide.
    await say(runtime.handler, threadId, "Trois", []);
    await runner.flush();
    expect(contents(await stored(threadId))).toEqual([
      "Un",
      "Reçu : Un",
      "Deux",
      "Reçu : Deux",
      "Trois",
      "Reçu : Trois",
    ]);
  }, 30_000);

  test("pendant une panne, un run et une reprise du flux répondent 503 et rien n'est écrit, même pour une conversation neuve", async () => {
    const base = unsteady();
    const runner = new PostgresAgentRunner({
      database: base.database,
      maxThreads: 2,
      onReadError: () => {},
    });
    runners.push(runner);
    const runtime = mount(runner, { id: `u-${randomUUID()}` });
    const threadId = await twoTurnsEvicted(runtime.handler, runner);
    const fresh = `t-${randomUUID()}`;

    base.down();
    const run = await say(runtime.handler, threadId, "Pendant la panne", []);
    const resumed = await connect(runtime.handler, threadId);
    // La lecture qui échoue ne distingue pas une conversation absente d'une conversation présente.
    const newcomer = await say(runtime.handler, fresh, "Bonjour");
    base.up();
    expect(run.status).toBe(503);
    expect(JSON.parse(run.body)).toEqual({
      error: UNREAD_THREAD,
      code: "thread_unavailable",
    });
    expect(resumed.status).toBe(503);
    expect(newcomer.status).toBe(503);
    await runner.flush();
    expect(ɵGLOBAL_STORE.peek(threadId)).toBeUndefined();
    expect(contents(await stored(threadId))).toEqual([
      "Un",
      "Reçu : Un",
      "Deux",
      "Reçu : Deux",
    ]);
    expect(await stored(fresh)).toEqual([]);
  }, 30_000);

  test("la reprise du flux d'une conversation évincée la relit en base et rejoue ses tours", async () => {
    const runner = new PostgresAgentRunner({ database, maxThreads: 2 });
    runners.push(runner);
    const runtime = mount(runner, { id: `u-${randomUUID()}` });
    const threadId = await twoTurnsEvicted(runtime.handler, runner);

    const resumed = await connect(runtime.handler, threadId);
    expect(resumed.status).toBe(200);
    expect(resumed.body).toContain("Reçu : Un");
    expect(resumed.body).toContain("Reçu : Deux");
    expect(ɵGLOBAL_STORE.peek(threadId)).toBeDefined();
  }, 30_000);

  test("les événements et l'état d'une conversation évincée sont relus en base avant d'être servis", async () => {
    const runner = new PostgresAgentRunner({ database, maxThreads: 2 });
    runners.push(runner);
    const runtime = mount(runner, { id: `u-${randomUUID()}` });
    const threadId = await twoTurnsEvicted(runtime.handler, runner);
    const route = (what: string) =>
      call(
        runtime.handler,
        `threads/${encodeURIComponent(threadId)}/${what}?agentId=echo`,
      );

    const events = await route("events");
    expect(events.status).toBe(200);
    expect(events.body).toContain("Reçu : Deux");
    expect(ɵGLOBAL_STORE.peek(threadId)).toBeDefined();

    ɵGLOBAL_STORE.clear();
    const state = await route("state");
    expect(state.status).toBe(200);
    expect(ɵGLOBAL_STORE.peek(threadId)).toBeDefined();
  }, 30_000);

  test("un écran qui n'a que la fin de la conversation ne raccourcit pas la base", async () => {
    const runner = new PostgresAgentRunner({ database, maxThreads: 2 });
    runners.push(runner);
    const runtime = mount(runner, { id: `u-${randomUUID()}` });
    const threadId = await twoTurnsEvicted(runtime.handler, runner);

    const tail = (await screen(runtime.handler, threadId)).slice(2);
    expect(contents(tail)).toEqual(["Deux", "Reçu : Deux"]);
    await say(runtime.handler, threadId, "Trois", tail);
    await runner.flush();
    expect(contents(await stored(threadId))).toEqual([
      "Un",
      "Reçu : Un",
      "Deux",
      "Reçu : Deux",
      "Trois",
      "Reçu : Trois",
    ]);
  }, 30_000);

  test("« Régénérer » sur une conversation relue : la liste coupée en fin est écrite telle quelle", async () => {
    const runner = new PostgresAgentRunner({ database, maxThreads: 2 });
    runners.push(runner);
    const runtime = mount(runner, { id: `u-${randomUUID()}` });
    const threadId = await twoTurnsEvicted(runtime.handler, runner);
    const before = await stored(threadId);

    // Relue en base, puis la dernière réponse régénérée : l'écran renvoie tout, sauf elle.
    const shown = await screen(runtime.handler, threadId);
    const again = await runWith(runtime.handler, threadId, shown.slice(0, -1));
    expect(again.body).toContain("Reçu : Deux");
    await runner.flush();
    const after = await stored(threadId);
    expect(contents(after)).toEqual(["Un", "Reçu : Un", "Deux", "Reçu : Deux"]);
    expect(after.slice(0, 3).map((message) => message.id)).toEqual(
      before.slice(0, 3).map((message) => message.id),
    );
    expect(after[3]?.id).not.toBe(before[3]?.id);
  }, 30_000);
});

/**
 * Un run lancé sur le runner avec exactement ces messages, sans en ajouter : la forme d'un
 * « Régénérer », d'une reprise (`resume`), ou d'un tour du serveur qui relit l'historique.
 */
async function runAsIs(
  run: (request: never) => { subscribe: (observer: never) => unknown },
  threadId: string,
  messages: unknown[],
  input: Record<string, unknown> = {},
  ownerId?: string,
) {
  const agent = new EchoAgent();
  agent.messages = messages as RunAgentInput["messages"];
  const runId = randomUUID();
  await new Promise<void>((resolve, reject) => {
    run({
      threadId,
      ...(ownerId ? { ownerId } : {}),
      agent,
      input: {
        runId,
        threadId,
        messages: agent.messages,
        context: [],
        tools: [],
        state: {},
        forwardedProps: {},
        ...input,
      },
    } as never).subscribe({
      next: () => {},
      error: reject,
      complete: resolve,
    } as never);
  });
}

describe("un instantané qui omet des messages de la base ne les efface pas (#259)", () => {
  test("un tour que l'app n'a pas su lire, et qu'elle a donc retiré de l'écran, reste en base", async () => {
    const runner = new PostgresAgentRunner({ database, maxThreads: 2 });
    runners.push(runner);
    const runtime = mount(runner, { id: `u-${randomUUID()}` });
    const threadId = await twoTurnsEvicted(runtime.handler, runner);

    // L'app écarte un tour qu'elle ne sait pas lire (`readableTurns`) : l'écran ne l'a pas, le run
    // suivant non plus.
    const shown = await screen(runtime.handler, threadId);
    const withoutUnreadable = shown.filter((_, index) => index !== 1);
    expect(contents(withoutUnreadable)).toEqual(["Un", "Deux", "Reçu : Deux"]);
    await say(runtime.handler, threadId, "Trois", withoutUnreadable);
    await runner.flush();
    expect(contents(await stored(threadId))).toEqual([
      "Un",
      "Reçu : Un",
      "Deux",
      "Reçu : Deux",
      "Trois",
      "Reçu : Trois",
    ]);
  }, 30_000);

  test("une interface dessinée, que le client AG-UI retire de chaque run, reste en base", async () => {
    const runner = new PostgresAgentRunner({ database, maxThreads: 2 });
    runners.push(runner);
    const runtime = mount(runner, { id: `u-${randomUUID()}` });
    const threadId = `t-${randomUUID()}`;
    await say(runtime.handler, threadId, "Dessine");
    await runner.flush();
    const drawn = (await stored(threadId)).find(
      (message) => (message as { role?: unknown }).role === "activity",
    );
    // Le Bot a bien dessiné : la base tient le message `activity`.
    expect(drawn).toBeDefined();
    if (!drawn) throw new Error("Le Bot n'a rien dessiné.");

    // Le run suivant, tel que le client AG-UI le prépare à partir de l'écran : sans l'interface.
    const client = new EchoAgent();
    client.threadId = threadId;
    client.messages = (await screen(
      runtime.handler,
      threadId,
    )) as RunAgentInput["messages"];
    expect(client.messages.map((message) => message.id)).toContain(drawn.id);
    const prepared = (
      client as unknown as {
        prepareRunAgentInput: (parameters: { runId: string }) => RunAgentInput;
      }
    ).prepareRunAgentInput({ runId: randomUUID() });
    expect(prepared.messages.map((message) => message.id)).not.toContain(
      drawn.id,
    );
    await say(runtime.handler, threadId, "Merci", prepared.messages);
    await runner.flush();

    const after = await stored(threadId);
    expect(after.map((message) => message.id)).toContain(drawn.id);
    expect(
      contents(after).filter((content) => typeof content === "string"),
    ).toEqual(["Dessine", "Reçu : Dessine", "Merci", "Reçu : Merci"]);
  }, 30_000);

  test("un écran en retard, qui n'a pas les derniers tours, ne les efface pas en envoyant un message", async () => {
    const runner = new PostgresAgentRunner({ database, maxThreads: 2 });
    runners.push(runner);
    const runtime = mount(runner, { id: `u-${randomUUID()}` });
    const threadId = await twoTurnsEvicted(runtime.handler, runner);

    const late = (await screen(runtime.handler, threadId)).slice(0, 2);
    await say(runtime.handler, threadId, "Trois", late);
    await runner.flush();
    expect(contents(await stored(threadId))).toEqual([
      "Un",
      "Reçu : Un",
      "Deux",
      "Reçu : Deux",
      "Trois",
      "Reçu : Trois",
    ]);
  }, 30_000);

  test("« Régénérer » depuis un écran qui a un trou : le trou reste en base, seule la réponse régénérée change", async () => {
    const runner = new PostgresAgentRunner({ database, maxThreads: 2 });
    runners.push(runner);
    const runtime = mount(runner, { id: `u-${randomUUID()}` });
    const threadId = await twoTurnsEvicted(runtime.handler, runner);
    const before = await stored(threadId);

    // L'écran n'a pas « Reçu : Un » (illisible), et régénère la dernière réponse.
    const shown = await screen(runtime.handler, threadId);
    const again = await runWith(runtime.handler, threadId, [
      shown[0],
      shown[2],
    ]);
    expect(again.body).toContain("Reçu : Deux");
    await runner.flush();
    const after = await stored(threadId);
    expect(contents(after)).toEqual(["Un", "Reçu : Un", "Deux", "Reçu : Deux"]);
    expect(after.slice(0, 3).map((message) => message.id)).toEqual(
      before.slice(0, 3).map((message) => message.id),
    );
    expect(after[3]?.id).not.toBe(before[3]?.id);
  }, 30_000);

  test("un tour du serveur sans nouveau message, sur une liste en retard, ne coupe rien", async () => {
    const runner = new PostgresAgentRunner({ database, maxThreads: 2 });
    runners.push(runner);
    const runtime = mount(runner, { id: `u-${randomUUID()}` });
    const threadId = await twoTurnsEvicted(runtime.handler, runner);
    const late = (await screen(runtime.handler, threadId)).slice(0, 2);

    // Le tour relit la conversation (le verrou ou `loadThread` le font), puis part de sa liste.
    expect(await runner.ensureLoaded(threadId)).toBe("loaded");
    const view = serverRunnerView(runner);
    await runAsIs(view.run.bind(view) as never, threadId, late);
    await runner.flush();
    expect(contents(await stored(threadId))).toEqual([
      "Un",
      "Reçu : Un",
      "Deux",
      "Reçu : Deux",
      "Reçu : Reçu : Un",
    ]);
  }, 30_000);

  test("un « Régénérer » sur une mémoire non relue ne coupe rien : la mémoire ne tient pas la base", async () => {
    const runner = new PostgresAgentRunner({ database, maxThreads: 2 });
    runners.push(runner);
    const owner = { id: `u-${randomUUID()}` };
    const runtime = mount(runner, owner);
    const threadId = await twoTurnsEvicted(runtime.handler, runner);
    const shown = await screen(runtime.handler, threadId);

    // Évincée de nouveau, et le run part sans relecture (une éviction entre la relecture du crochet
    // et le run) : la mémoire n'a que ce run, rien n'est coupé.
    ɵGLOBAL_STORE.clear();
    await runAsIs(
      runner.run.bind(runner) as never,
      threadId,
      shown.slice(0, -1),
      {},
      owner.id,
    );
    await runner.flush();
    expect(contents(await stored(threadId))).toEqual([
      "Un",
      "Reçu : Un",
      "Deux",
      "Reçu : Deux",
      "Reçu : Deux",
    ]);
  }, 30_000);

  test("une reprise (`resume`) sans nouveau message, sur une liste en retard, ne coupe rien", async () => {
    const runner = new PostgresAgentRunner({ database, maxThreads: 2 });
    runners.push(runner);
    const owner = { id: `u-${randomUUID()}` };
    const runtime = mount(runner, owner);
    const threadId = await twoTurnsEvicted(runtime.handler, runner);
    const late = (await screen(runtime.handler, threadId)).slice(0, 2);

    await runAsIs(
      runner.run.bind(runner) as never,
      threadId,
      late,
      { resume: [{ interruptId: "i-1", status: "resolved", payload: {} }] },
      owner.id,
    );
    await runner.flush();
    expect(contents(await stored(threadId))).toEqual([
      "Un",
      "Reçu : Un",
      "Deux",
      "Reçu : Deux",
      "Reçu : Reçu : Un",
    ]);
  }, 30_000);

  /** Une conversation en base qui a appelé un outil (`call`), relue comme après un rechargement. */
  async function withToolCall(runner: PostgresAgentRunner, prior: unknown[]) {
    const ownerId = `u-${randomUUID()}`;
    const threadId = `t-${randomUUID()}`;
    await runDirect(runner, threadId, ownerId, "Et ensuite ?", prior);
    ɵGLOBAL_STORE.clear();
    expect(await runner.ensureLoaded(threadId)).toBe("loaded");
    return { ownerId, threadId, before: await stored(threadId) };
  }

  function toolCallMessages(call: string) {
    return {
      asked: { id: randomUUID(), role: "user", content: "Ouvre le site." },
      caller: {
        id: randomUUID(),
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: call,
            type: "function",
            function: { name: "computer_request_help", arguments: "{}" },
          },
        ],
      },
      drawn: {
        id: randomUUID(),
        role: "activity",
        activityType: "generative-ui-surface",
        content: { operations: [] },
      },
    };
  }

  test("une reprise de relais remplace l'attente à sa place, même avec une interface que l'écran ne renvoie pas", async () => {
    const runner = new PostgresAgentRunner({ database, maxThreads: 2 });
    runners.push(runner);
    const call = `call-${randomUUID()}`;
    const { asked, caller, drawn } = toolCallMessages(call);
    const waiting = {
      id: randomUUID(),
      role: "tool",
      toolCallId: call,
      content: JSON.stringify({ ok: false, reconnecting: true }),
    };
    const { ownerId, threadId, before } = await withToolCall(runner, [
      asked,
      caller,
      waiting,
      drawn,
    ]);
    expect(before.map((message) => message.id).slice(0, 4)).toEqual([
      asked.id,
      caller.id,
      waiting.id,
      drawn.id,
    ]);

    // `handoff-resume.ts` : l'attente retirée, le vrai résultat juste après l'appel ; le client
    // AG-UI ne renvoie pas l'interface dessinée.
    const answer = {
      id: randomUUID(),
      role: "tool",
      toolCallId: call,
      content: JSON.stringify({ ok: true }),
    };
    const sent: unknown[] = before.filter(
      (message) => message.id !== waiting.id && message.id !== drawn.id,
    );
    sent.splice(2, 0, answer);
    await runAsIs(
      runner.run.bind(runner) as never,
      threadId,
      sent,
      {},
      ownerId,
    );
    await runner.flush();
    const after = await stored(threadId);
    expect(after.map((message) => message.id)).toEqual([
      asked.id,
      caller.id,
      answer.id,
      drawn.id,
      before[4]?.id,
      before[5]?.id,
      after[6]?.id,
    ]);
  }, 30_000);

  test("la réparation d'un appel resté sans résultat se place après l'appel, pas après le nouveau message", async () => {
    const runner = new PostgresAgentRunner({ database, maxThreads: 2 });
    runners.push(runner);
    const call = `call-${randomUUID()}`;
    const { asked, caller, drawn } = toolCallMessages(call);
    const { ownerId, threadId, before } = await withToolCall(runner, [
      asked,
      caller,
      drawn,
    ]);

    // `channel-chat.tsx` : le nouveau message, puis `repairUnansweredToolCalls` répond à l'appel
    // juste après lui.
    const repair = {
      id: randomUUID(),
      role: "tool",
      toolCallId: call,
      content: "Not run: no result came back for this call.",
    };
    const typed = { id: randomUUID(), role: "user", content: "Et alors ?" };
    const sent: unknown[] = before.filter((message) => message.id !== drawn.id);
    sent.splice(2, 0, repair);
    sent.push(typed);
    await runAsIs(
      runner.run.bind(runner) as never,
      threadId,
      sent,
      {},
      ownerId,
    );
    await runner.flush();
    const after = await stored(threadId);
    expect(after.map((message) => message.id)).toEqual([
      asked.id,
      caller.id,
      repair.id,
      drawn.id,
      before[3]?.id,
      before[4]?.id,
      typed.id,
      after[7]?.id,
    ]);
    expect(after).toHaveLength(8);
  }, 30_000);

  const NOT_RUN =
    "Not run: no result came back for this call before the conversation moved on. Run it again if you still need it, or say in your answer that you could not get it.";

  test("S2 : un résultat que l'app ne sait pas lire reste en base, et le « non exécuté » de l'app n'y entre pas", async () => {
    const runner = new PostgresAgentRunner({ database, maxThreads: 2 });
    runners.push(runner);
    const call = `call-${randomUUID()}`;
    const { asked, caller } = toolCallMessages(call);
    const unreadable = {
      id: randomUUID(),
      role: "tool",
      toolCallId: call,
      content: { lignes: [1, 2, 3] },
    };
    const { ownerId, threadId, before } = await withToolCall(runner, [
      asked,
      caller,
      unreadable,
    ]);
    expect(before.map((message) => message.id).slice(0, 3)).toEqual([
      asked.id,
      caller.id,
      unreadable.id,
    ]);

    // L'app écarte le résultat qu'elle ne sait pas lire (`readableTurns`), et
    // `repairUnansweredToolCalls` répond à l'appel par « non exécuté » avant le nouveau message.
    const repair = {
      id: randomUUID(),
      role: "tool",
      toolCallId: call,
      content: NOT_RUN,
    };
    const typed = { id: randomUUID(), role: "user", content: "Et alors ?" };
    const sent: unknown[] = before.filter(
      (message) => message.id !== unreadable.id,
    );
    sent.splice(2, 0, repair);
    sent.push(typed);
    await runAsIs(
      runner.run.bind(runner) as never,
      threadId,
      sent,
      {},
      ownerId,
    );
    await runner.flush();
    const after = await stored(threadId);
    expect(after.map((message) => message.id)).toEqual([
      asked.id,
      caller.id,
      unreadable.id,
      before[3]?.id,
      before[4]?.id,
      typed.id,
      after[6]?.id,
    ]);
    expect(after[2]?.content).toEqual({ lignes: [1, 2, 3] });
    expect(after).toHaveLength(7);
  }, 30_000);

  test("S1 : un onglet en retard qui tient encore l'attente n'efface pas la réponse de la reprise", async () => {
    const runner = new PostgresAgentRunner({ database, maxThreads: 2 });
    runners.push(runner);
    const call = `call-${randomUUID()}`;
    const { asked, caller } = toolCallMessages(call);
    // La reprise faite dans un onglet : la base tient la réponse, et ce qui a suivi.
    const resumed = {
      id: randomUUID(),
      role: "tool",
      toolCallId: call,
      content: JSON.stringify({ ok: true }),
    };
    const { ownerId, threadId, before } = await withToolCall(runner, [
      asked,
      caller,
      resumed,
    ]);

    // L'autre onglet tient encore l'attente, que `withoutWaitingPlaceholders` ne retire pas, et la
    // personne y écrit.
    const waiting = {
      id: randomUUID(),
      role: "tool",
      toolCallId: call,
      content: "Forwarded to client",
    };
    const typed = { id: randomUUID(), role: "user", content: "Tu y es ?" };
    await runAsIs(
      runner.run.bind(runner) as never,
      threadId,
      [before[0], before[1], waiting, typed],
      {},
      ownerId,
    );
    await runner.flush();
    const after = await stored(threadId);
    expect(after.map((message) => message.id)).toEqual([
      asked.id,
      caller.id,
      resumed.id,
      before[3]?.id,
      before[4]?.id,
      typed.id,
      after[6]?.id,
    ]);
    expect(after).toHaveLength(7);
  }, 30_000);

  test("la suite d'une étape retenue remplace le « non exécuté » que l'app avait mis par le vrai résultat", async () => {
    const runner = new PostgresAgentRunner({ database, maxThreads: 2 });
    runners.push(runner);
    const call = `call-${randomUUID()}`;
    const { asked, caller } = toolCallMessages(call);
    // L'étape attend la personne ; elle écrit entre-temps, et l'app répond à l'appel par « non
    // exécuté » (`repairUnansweredToolCalls`).
    const repair = {
      id: randomUUID(),
      role: "tool",
      toolCallId: call,
      content: NOT_RUN,
    };
    const { threadId, before } = await withToolCall(runner, [
      asked,
      caller,
      repair,
    ]);

    // La personne accepte : la suite du serveur part de l'instantané où le tour s'était arrêté, plus
    // la réponse de l'étape (`turnMessages`).
    const done = {
      id: randomUUID(),
      role: "tool",
      toolCallId: call,
      content: JSON.stringify({ ok: true, saved: "rapport.pdf" }),
    };
    const view = serverRunnerView(runner);
    await runAsIs(view.run.bind(view) as never, threadId, [
      before[0],
      before[1],
      done,
    ]);
    await runner.flush();
    const after = await stored(threadId);
    expect(after.map((message) => message.id)).toEqual([
      asked.id,
      caller.id,
      done.id,
      before[3]?.id,
      before[4]?.id,
      after[5]?.id,
    ]);
    expect(after).toHaveLength(6);
  }, 30_000);
});

describe("« Réessayer » et « Régénérer » après une action du collègue IA (#599)", () => {
  /** Un tour où le Bot a appelé un outil et en a eu le résultat, écrit en base. */
  async function actedTurn(handler: Handler, runner: PostgresAgentRunner) {
    const threadId = `t-${randomUUID()}`;
    await say(handler, threadId, "Agis");
    await runner.flush();
    const before = await stored(threadId);
    expect(
      before.map((message) => (message as { role?: unknown }).role),
    ).toEqual(["user", "assistant", "tool", "assistant"]);
    return { threadId, before, shown: await screen(handler, threadId) };
  }

  test("une relance qui couperait l'action est refusée avec son code : rien n'est coupé, et le Bot ne refait rien", async () => {
    const runner = new PostgresAgentRunner({ database, maxThreads: 2 });
    runners.push(runner);
    const runtime = mount(runner, { id: `u-${randomUUID()}` });
    const { threadId, before, shown } = await actedTurn(
      runtime.handler,
      runner,
    );
    const heardBefore = heard.length;

    // « Réessayer » : l'écran renvoie la conversation jusqu'à la demande, sans rien après.
    const again = await runWith(runtime.handler, threadId, shown.slice(0, 1));
    expect(again.status).toBe(200);
    expect(again.body).toContain('"type":"RUN_ERROR"');
    expect(again.body).toContain('"code":"conversation.retry_would_redo"');
    expect(again.body).not.toContain("RUN_STARTED");
    expect(heard).toHaveLength(heardBefore);

    await runner.flush();
    expect(await stored(threadId)).toEqual(before);
    expect(await screen(runtime.handler, threadId)).toEqual(shown);
  }, 30_000);

  test("« Régénérer » la phrase qui suit l'action garde l'action, et le Bot répond de nouveau", async () => {
    const runner = new PostgresAgentRunner({ database, maxThreads: 2 });
    runners.push(runner);
    const runtime = mount(runner, { id: `u-${randomUUID()}` });
    const { threadId, before } = await actedTurn(runtime.handler, runner);
    const heardBefore = heard.length;

    // La demande, l'appel et son résultat, dans la forme AG-UI que l'app renvoie (la route des
    // messages sert les appels dans la sienne, que `thread-messages.ts` convertit).
    const again = await runWith(runtime.handler, threadId, before.slice(0, 3));
    expect(again.body).toContain("Reçu : Noté.");
    expect(heard).toHaveLength(heardBefore + 1);
    await runner.flush();
    const after = await stored(threadId);
    expect(after).toHaveLength(4);
    expect(after.slice(0, 3)).toEqual(before.slice(0, 3));
    expect(after[3]?.id).not.toBe(before[3]?.id);
    expect(after[3]?.content).toBe("Reçu : Noté.");
  }, 30_000);

  test("pendant un run, une relance reçoit le refus du runtime, pas celui-ci", async () => {
    const runner = new PostgresAgentRunner({ database, maxThreads: 2 });
    runners.push(runner);
    const runtime = mount(runner, { id: `u-${randomUUID()}` });
    const { threadId, before, shown } = await actedTurn(
      runtime.handler,
      runner,
    );
    const store = ɵGLOBAL_STORE.peek(threadId);
    if (!store) throw new Error("La conversation n'est pas en mémoire.");
    const heardBefore = heard.length;

    // Un run tourne encore : le runtime le dit lui-même (`onConcurrentRun` vaut `throw`).
    store.isRunning = true;
    try {
      const again = await runWith(runtime.handler, threadId, shown.slice(0, 1));
      expect(again.body).not.toContain("retry_would_redo");
      expect(again.body.toLowerCase()).toContain("already running");
    } finally {
      store.isRunning = false;
    }
    expect(heard).toHaveLength(heardBefore);
    await runner.flush();
    expect(await stored(threadId)).toEqual(before);
  }, 30_000);

  test("une autre personne qui relance ce tour reçoit le refus du runtime, qui ne dit rien de la conversation", async () => {
    const runner = new PostgresAgentRunner({ database, maxThreads: 2 });
    runners.push(runner);
    const owner = mount(runner, { id: `u-${randomUUID()}` });
    const { threadId, before, shown } = await actedTurn(owner.handler, runner);
    const stranger = mount(runner, { id: `u-${randomUUID()}` });
    const heardBefore = heard.length;

    const again = await runWith(stranger.handler, threadId, shown.slice(0, 1));
    expect(again.status).not.toBe(200);
    expect(again.body).not.toContain("retry_would_redo");

    // Le runner seul, sans la route : son propre contrôle refuse aussi, avant la garde.
    const refused = await runAsIs(
      runner.run.bind(runner) as never,
      threadId,
      shown.slice(0, 1),
      {},
      `u-${randomUUID()}`,
    ).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(ThreadAccessDeniedError);

    expect(heard).toHaveLength(heardBefore);
    await runner.flush();
    expect(await stored(threadId)).toEqual(before);
  }, 30_000);
});

// #308, #352, #1175. La porte relève les modèles sur le flux HTTP du tour,
// après la projection des événements du fournisseur par le runner.
test("le contrôle du tour voit le modèle hors liste avant celui de fin de tour, sans aucune copie brute", async () => {
  const runner = new PostgresAgentRunner({ database, maxThreads: 2 });
  runners.push(runner);
  const threadId = randomUUID();
  const { handler } = mount(runner, { id: randomUUID() });
  const prive = "contenu-prive-du-fournisseur";
  reponsesEnAttente.set(threadId, ({ runId }) => [
    { type: "RUN_STARTED", threadId, runId },
    {
      type: "RAW",
      event: { model: "hors-liste", choices: [{ delta: prive }] },
    },
    {
      type: "RAW",
      event: {
        type: "response.completed",
        response: { model: "deuxieme", output: prive },
      },
    },
    {
      type: "RAW",
      event: {
        type: "message_start",
        message: { model: "troisieme", content: prive },
      },
    },
    {
      type: "RAW",
      event: {
        type: "content_block_start",
        content_block: {
          type: "tool_use",
          input: { model: "leurre", text: prive },
        },
      },
    },
    {
      type: "RUN_FINISHED",
      threadId,
      runId,
      usage: [{ model: "autorise", inputTokens: 41, outputTokens: 20 }],
    },
  ]);
  try {
    const tour = await say(handler, threadId, "Examine le dossier.");
    expect(tour.status).toBe(200);
    expect(tour.body).not.toContain(prive);
    expect(tour.body).not.toContain("leurre");
    expect(lecteurDesModeles()(tour.body)).toEqual([
      "hors-liste",
      "deuxieme",
      "troisieme",
      "autorise",
    ]);
    await runner.flush();
    resetStore();
    // Les relectures ne repassent pas par le contrôle du tour.
    for (const lecture of [
      await call(handler, `threads/${threadId}/events?agentId=echo`),
      await connect(handler, threadId),
    ]) {
      expect(lecture.status).toBe(200);
      expect(lecture.body).toContain("RUN_FINISHED");
      expect(lecture.body).not.toContain(prive);
      expect(lecture.body).not.toContain("hors-liste");
    }
  } finally {
    reponsesEnAttente.delete(threadId);
    await runner.flush();
    await forget([threadId]);
  }
});

async function verifierCycleGrist(
  nom: typeof GRIST_ADD_TOOL | typeof GRIST_UPDATE_TOOL,
) {
  const runner = new PostgresAgentRunner({ database, maxThreads: 2 });
  runners.push(runner);
  const threadId = randomUUID();
  const ownerId = randomUUID();
  const { handler } = mount(runner, { id: ownerId });
  const toolCallId = randomUUID();
  const args = JSON.stringify({
    docId: "prive-doc",
    tableId: "prive-table",
    columns: ["prive-colonne"],
    ...(nom === GRIST_ADD_TOOL
      ? { rows: [["prive-valeur"]] }
      : { updates: [{ id: 1, values: ["prive-valeur"] }] }),
  });
  const demande = {
    id: randomUUID(),
    role: "user",
    content: "Ma demande initiale, document Atlas.",
  };
  const appel = {
    id: randomUUID(),
    role: "assistant",
    toolCalls: [
      {
        id: toolCallId,
        type: "function",
        function: { name: nom, arguments: args },
      },
    ],
  };
  const resultat = {
    id: randomUUID(),
    role: "tool",
    toolCallId,
    content: "prive-recu",
  };
  const reprise = [
    {
      interruptId: toolCallId,
      status: "resolved" as const,
      payload: resultat.content,
    },
  ];
  // Le premier tour s'interrompt. L'attente native est dupliquée dans
  // CUSTOM et RUN_FINISHED, indépendamment du flux de l'outil lui-même.
  reponsesEnAttente.set(threadId, (input) => {
    const { runId } = input;
    const value = {
      kind: "approval",
      message: "Attente",
      requestId: "prive-demande",
      continuation: {
        threadId,
        runId,
        toolName: nom,
        toolCallId,
        state: {},
        context: [],
        forwardedProps: {},
        args: JSON.parse(args),
        messages: [demande, appel],
      },
    };
    return [
      { type: "RUN_STARTED", threadId, runId },
      {
        type: "TOOL_CALL_START",
        toolCallName: nom,
        toolCallId,
        parentMessageId: appel.id,
      },
      { type: "TOOL_CALL_ARGS", toolCallId, delta: args },
      { type: "TOOL_CALL_END", toolCallId },
      { type: "CUSTOM", name: "openbot.headless.waiting", value },
      {
        type: "RUN_FINISHED",
        threadId,
        runId,
        outcome: {
          type: "interrupt",
          interrupts: [
            {
              id: toolCallId,
              reason: "human_input",
              metadata: { openbotWaiting: value },
            },
          ],
        },
      },
    ];
  });
  const preuves = async () =>
    (
      await database
        .select({ events: localThreadRuns.events })
        .from(localThreadRuns)
        .where(eq(localThreadRuns.threadId, threadId))
        .orderBy(localThreadRuns.createdAt)
    ).map((row) => row.events);
  try {
    const premier = await say(handler, threadId, demande.content);
    reponsesEnAttente.delete(threadId);
    expect(premier.status).toBe(200);
    expect(premier.body).toContain("openbotWaiting");
    expect(premier.body).not.toContain("prive-");
    await runner.flush();
    const conversation = await stored(threadId);
    expect(JSON.stringify(conversation)).toContain("prive-doc");
    // La carte est encore en attente. L'onglet reconnecté ne doit pas recevoir
    // sa copie privée, pas même dans la réponse à l'interruption.
    const attente = await screen(handler, threadId);
    expect(JSON.stringify(attente)).toContain(nom);
    expect(JSON.stringify(attente)).not.toContain("prive-");
    for (const lecture of [
      await call(handler, `threads/${threadId}/events?agentId=echo`),
      await connect(handler, threadId),
    ]) {
      expect(lecture.status).toBe(200);
      expect(lecture.body).toContain("openbotWaiting");
      expect(lecture.body).not.toContain("prive-");
    }
    expect(await stored(threadId)).toEqual(conversation);
    // Le deuxième tour est celui du serveur, avec le reçu déjà enregistré.
    const vue = serverRunnerView(runner);
    await runAsIs(
      vue.run.bind(vue) as never,
      threadId,
      [
        ...conversation,
        resultat,
        { id: randomUUID(), role: "assistant", content: "Terminé." },
      ],
      { resume: reprise },
    );
    await runner.flush();
    const avant = await preuves();
    expect(avant).toHaveLength(2);
    expect(JSON.stringify(avant[0])).toContain("prive-demande");
    expect(JSON.stringify(avant[1])).toContain('"payload":"prive-recu"');
    const messages = await stored(threadId);
    expect(JSON.stringify(messages)).toContain("prive-recu");

    // Une éviction force la relecture depuis les preuves brutes, comme au redémarrage.
    resetStore();
    const shown = await screen(handler, threadId);
    expect(JSON.stringify(shown)).not.toContain("prive-");
    expect(shown[0]).toEqual(conversation[0]);
    expect(shown[1]).toMatchObject({
      role: "assistant",
      toolCalls: [{ id: toolCallId, name: nom, args: "{}" }],
    });
    for (const lecture of [
      await call(handler, `threads/${threadId}/events?agentId=echo`),
      await connect(handler, threadId),
    ]) {
      expect(lecture.status).toBe(200);
      expect(lecture.body).toContain(nom);
      expect(lecture.body).toContain("openbotWaiting");
      expect(lecture.body).not.toContain("prive-");
    }
    const autre = mount(runner, { id: randomUUID() });
    expect(await screen(autre.handler, threadId)).toEqual([]);
    expect((await connect(autre.handler, threadId)).body).not.toContain(
      demande.content,
    );
    expect(await stored(threadId)).toEqual(messages);
    expect(ɵGLOBAL_STORE.peek(threadId)?.messagesSnapshot).toEqual(
      messages as RunAgentInput["messages"],
    );

    // Un ancien onglet renvoie les valeurs brutes. Ni l'écho HTTP ni le modèle ne les reçoivent.
    const suite = await say(
      handler,
      threadId,
      "La suite",
      messages,
      { messages },
      reprise,
    );
    expect(suite.status).toBe(200);
    expect(suite.body).toContain("Reçu : La suite");
    expect(suite.body).not.toContain("prive-");
    expect(dernieresReprises ?? []).toEqual([]);
    expect(JSON.stringify(dernierHistorique)).not.toContain("prive-");
    expect(JSON.stringify(dernierEtat)).not.toContain("prive-");
    expect(JSON.stringify(dernierEtat)).toContain(demande.content);
    expect(JSON.stringify(dernierHistorique)).toContain(demande.content);
    await runner.flush();
    expect((await stored(threadId)).slice(0, messages.length)).toEqual(
      messages,
    );
    expect((await preuves()).slice(0, 2)).toEqual(avant);
  } finally {
    reponsesEnAttente.delete(threadId);
    await runner.flush();
    await forget([threadId]);
  }
}

for (const nom of [GRIST_UPDATE_TOOL, GRIST_ADD_TOOL] as const)
  test(
    `Grist ${nom} : relire le fil et son interruption sans arguments ni reçu bruts, puis le poursuivre sans perdre les preuves`,
    () => verifierCycleGrist(nom),
    30000,
  );
