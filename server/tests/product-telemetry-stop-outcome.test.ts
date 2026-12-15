import { afterAll, beforeAll, expect, test } from "bun:test";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type RunAgentInput,
} from "@ag-ui/client";
import { LLMock } from "@copilotkit/aimock";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import type { LambdaSendOptions } from "@copilotkit/shared";
import { createTurnRunner } from "@openbot/toolkit/run-turn";
import { finalize, Observable, type Subscriber } from "rxjs";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { createAgentFetch } from "../src/agents/endpoint";
import { createHandoffDelivery } from "../src/agents/handoff-delivery";
import { createSubagents } from "../src/agents/subagent";
import { PERSON_INITIATOR } from "../src/audit";
import { loadConfig } from "../src/config";
import { mountCopilotRuntime, registeredAgentFromRow } from "../src/copilot";
import {
  createLocalThreadLock,
  createLocalThreadPlatform,
  serverRunnerView,
} from "../src/runtime/local-thread-platform";
import type { PostgresAgentRunner } from "../src/runtime/postgres-agent-runner";
import { createProductTelemetry } from "../src/telemetry/product";
import {
  productHandoffInput,
  productHeadlessBoundary,
} from "../src/telemetry/product-boundaries";
import { testEnvironment } from "./support/environment";
import { runnerSansBase, sseEvents } from "./support/runner-local";

/**
 * Fork souverain (lot 1) : l'export de la télémétrie produit est coupé, sans option pour le rallumer.
 * En amont, ces tests lisaient la fin d'une exécution dans l'événement `run_terminal` envoyé à
 * CopilotKit ; le fork n'en envoie plus, et ils attendaient en vain jusqu'à 5 s. Ils vérifient
 * désormais deux choses, avec OPENBOT_PRODUCT_TELEMETRY=1, qui allumait l'export en amont :
 * - le serveur sait toujours qu'il a arrêté une exécution, et pourquoi : `cancelled` pour un Stop,
 *   une pause ou une annulation, `timeout` pour le délai d'un tour ; rien pour un flux coupé ou un
 *   verrou perdu, qui ne sont pas des annulations ;
 * - rien ne quitte le déploiement : aucun événement n'est envoyé, ni au début, ni à la fin, ni à
 *   l'arrêt.
 *
 * Depuis le retrait d'Intelligence (#9), chaque exécution passe par le chemin local d'Escouade, sur
 * un seul runner durable (`PostgresAgentRunner`, sans base ici), branché comme index.ts le branche :
 * une exécution du navigateur par le handler que rend `mountCopilotRuntime`, en SSE ; un tour sans
 * navigateur et un passage de Bot à Bot par le même runner vu par `serverRunnerView`, avec le verrou
 * local (`local-thread-platform.ts`). Ces tours passent donc aussi par ce que le montage pose sur le
 * runner. Le Stop d'une personne arrive par la route d'arrêt du runtime, qui appelle `runner.stop`.
 * Models are stand-ins: a slow model for the built-in Bot, a Bot endpoint that drops its stream, and
 * a Bot that works until it is stopped.
 */

const sent: LambdaSendOptions[] = [];
let droppingBot: ReturnType<typeof Bun.serve>;
let model: LLMock;
const runtimeTelemetry = process.env.COPILOTKIT_TELEMETRY_DISABLED;
const modelBase = process.env.OPENAI_BASE_URL;

const ACTOR = "colleague";
const KEY = "synthetic-privacy-key";

/**
 * Le runner durable, un seul comme dans index.ts : le runtime y est monté une fois, pour les
 * exécutions du navigateur, et les tours lancés par le serveur (routines, sous-agents, passages de
 * Bot à Bot) l'appellent par `serverRunnerView`.
 */
const durableRunner = runnerSansBase();
const platform = createLocalThreadPlatform(durableRunner);
/** Le runtime monté sur ce runner au démarrage, et la télémétrie produit qu'il a reçue. */
let browser: { runtime: ReturnType<typeof mount>; product: Telemetry };

beforeAll(async () => {
  // The runtime's own telemetry goes nowhere from a test. OpenBot's is given its own env below.
  process.env.COPILOTKIT_TELEMETRY_DISABLED = "true";
  model = new LLMock();
  process.env.OPENAI_BASE_URL = `${await model.start()}/v1`;
  // Slow enough that a run is still answering when it is stopped.
  model.onMessage(
    /.*/,
    { content: "word ".repeat(200) },
    { latency: 50, chunkSize: 5 },
  );
  // A Bot whose stream ends partway, with no terminal event and nobody stopping it.
  droppingBot = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const input = (await request.json()) as RunAgentInput;
      const events = [
        { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
        { type: "TEXT_MESSAGE_START", messageId: "reply", role: "assistant" },
        { type: "TEXT_MESSAGE_CONTENT", messageId: "reply", delta: "Half" },
      ];
      return new Response(
        events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  // Monté une fois, avant tout tour, comme au démarrage du serveur.
  const product = await telemetry();
  browser = { runtime: mount(product, durableRunner), product };
});

afterAll(async () => {
  durableRunner.dispose();
  droppingBot.stop(true);
  await model.stop();
  if (runtimeTelemetry === undefined)
    delete process.env.COPILOTKIT_TELEMETRY_DISABLED;
  else process.env.COPILOTKIT_TELEMETRY_DISABLED = runtimeTelemetry;
  if (modelBase === undefined) delete process.env.OPENAI_BASE_URL;
  else process.env.OPENAI_BASE_URL = modelBase;
});

async function until(done: () => boolean, what: string) {
  const deadline = Date.now() + 10_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

/** Les arrêts que le serveur sait avoir causés. La première raison donnée l'emporte, comme en amont. */
const stops = new Map<string, "cancelled" | "timeout">();
/** Les exécutions dont le flux est terminé, vues par le middleware produit posé sur le Bot. */
const finished = new Set<string>();

/**
 * La télémétrie produit, avec l'accord qui allumait l'export en amont. Les arrêts que le serveur lui
 * signale et la fin de chaque exécution sont notés au passage ; tout ce qu'elle enverrait va dans
 * `sent`.
 */
async function telemetry() {
  const product = await createProductTelemetry({
    privacyKey: KEY,
    deploymentId: "dep_fixture_01",
    env: { OPENBOT_PRODUCT_TELEMETRY: "1", NODE_ENV: "test" },
    send: async (event) => {
      sent.push(event);
    },
  });
  const known = (runId: string, reason: "cancelled" | "timeout") => {
    if (!stops.has(runId)) stops.set(runId, reason);
  };
  return {
    ...product,
    markStopped: (runId: string, reason: "cancelled" | "timeout") => {
      known(runId, reason);
      product.markStopped(runId, reason);
    },
    stopKnown: async (
      actor: string,
      runId: string,
      reason: "cancelled" | "timeout",
    ) => {
      known(runId, reason);
      await product.stopKnown(actor, runId, reason);
    },
    middleware:
      (actor: string): ReturnType<typeof product.middleware> =>
      (input, next) =>
        product
          .middleware(actor)(input, next)
          .pipe(finalize(() => finished.add(input.runId))),
  };
}
type Telemetry = Awaited<ReturnType<typeof telemetry>>;

/**
 * Comment une exécution s'est terminée, une fois son flux fini : l'arrêt que le serveur connaît, et
 * ce qui est sorti du déploiement. Le flush attend ce que l'export amont différait d'un tour.
 */
async function ending(product: Telemetry, runId: string) {
  await until(() => finished.has(runId), `${runId}'s stream to end`);
  await product.flush();
  return { stop: stops.get(runId) ?? null, sent: [...sent] };
}

/* ------------------------------------------------------------------------------------------------
 * Browser runs, through the mounted runtime.
 * --------------------------------------------------------------------------------------------- */

function mount(product: Telemetry, runner: PostgresAgentRunner) {
  const builtIn = registeredAgentFromRow({
    id: "general-assistant",
    name: "General Assistant",
    type: "built_in",
    configuration: { systemPrompt: "Be helpful." },
    title: "Everyday Work",
    roleDescription: "Help with everyday work.",
  });
  const dropping = registeredAgentFromRow({
    id: "dropping",
    name: "Dropping",
    type: "remote_ag_ui",
    configuration: { endpoint: `http://127.0.0.1:${droppingBot.port}/ag-ui` },
    title: "Drops its stream",
    roleDescription: "Stop answering partway.",
  });
  if (!builtIn || !dropping) throw new Error("a Bot did not parse");
  return mountCopilotRuntime(
    loadConfig(testEnvironment()),
    createActorAgentResolver({
      productTelemetry: product,
      model: { provider: "openai", defaultModel: "gpt-test" },
      loadAgents: async () => [builtIn, dropping],
      resolveModelApiKey: async () => "model-key",
      agentFetch: createAgentFetch({ allowPrivateHosts: true }),
    }),
    async () => ({ id: ACTOR, name: "Colleague" }),
    async () => ({ id: ACTOR, role: "user" }),
    { productTelemetry: product, runner },
  );
}

/**
 * Une exécution du navigateur, par le runtime monté sur le runner durable. Le corps de la réponse ne
 * se ferme qu'à la fin du run : ses événements sont rendus comme une promesse, que le cas attend.
 * Dans un objet, pour que la fonction ne l'attende pas elle-même.
 */
async function browserRun(bot: string, runId: string) {
  const response = await browser.runtime.handler.fetch(
    new Request(`http://127.0.0.1/api/copilotkit/agent/${bot}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        threadId: `thread-${runId}`,
        runId,
        state: {},
        messages: [{ id: `ask-${runId}`, role: "user", content: "An essay." }],
        tools: [],
        context: [],
        forwardedProps: {},
      } satisfies RunAgentInput),
    }),
  );
  expect(response.status).toBe(200);
  return { events: sseEvents(response) };
}

test("le Stop d'une personne sur une exécution du navigateur est une annulation, et rien ne sort", async () => {
  const { runtime, product } = browser;
  const { events } = await browserRun("general-assistant", "run-browser-stop");
  await until(
    () =>
      ɵGLOBAL_STORE
        .peek("thread-run-browser-stop")
        ?.currentEvents?.some(
          (event) => event.type === EventType.TEXT_MESSAGE_CONTENT,
        ) ?? false,
    "the Bot to be answering",
  );
  // Le Stop du navigateur : la route d'arrêt du runtime, pour ce run.
  const stop = await runtime.handler.fetch(
    new Request(
      "http://127.0.0.1/api/copilotkit/agent/general-assistant/stop/thread-run-browser-stop",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runId: "run-browser-stop" }),
      },
    ),
  );
  expect(await stop.json()).toMatchObject({ stopped: true });
  await events;
  expect(await ending(product, "run-browser-stop")).toEqual({
    stop: "cancelled",
    sent: [],
  });
}, 15_000);

test("un flux du navigateur coupé sans fin ni arrêt n'est pas une annulation, et rien ne sort", async () => {
  const { product } = browser;
  const { events } = await browserRun("dropping", "run-dropped");
  await events;
  expect(await ending(product, "run-dropped")).toEqual({
    stop: null,
    sent: [],
  });
});

/* ------------------------------------------------------------------------------------------------
 * Tours sans navigateur et passages de Bot à Bot, sur le runner local et son verrou.
 * --------------------------------------------------------------------------------------------- */

/** A Bot that starts answering and works until it is stopped, ending its stream as it is aborted. */
class WorkingAgent extends AbstractAgent {
  static started: string[] = [];
  private working: Subscriber<BaseEvent> | undefined;
  run(input: RunAgentInput): Observable<BaseEvent> {
    return new Observable<BaseEvent>((subscriber) => {
      this.working = subscriber;
      WorkingAgent.started.push(input.runId);
      subscriber.next({
        type: EventType.RUN_STARTED,
        threadId: input.threadId,
        runId: input.runId,
      } as BaseEvent);
    });
  }
  override abortRun(): void {
    this.working?.complete();
    super.abortRun();
  }
}

/** The headless turn every routine, task and subagent runs, wired as index.ts wires it. */
function turnOptions(
  product: Telemetry,
  admission?: () => Promise<AbortSignal>,
) {
  return {
    prepareRunInput: productHeadlessBoundary(product),
    onKnownStop: product.stopKnown,
    // The turn's own signal, as the server's admission hands it back; a pause aborts a signal of its own.
    admission:
      admission ??
      (async ({ signal }: { signal?: AbortSignal }) =>
        signal ?? new AbortController().signal),
    intelligence: platform,
    runner: serverRunnerView(durableRunner),
    heartbeatMs: 20,
  };
}

/** The Bot, with OpenBot's product middleware on it as the resolver puts it on every Bot. */
function workingBot(product: Telemetry) {
  const agent = new WorkingAgent({ agentId: "bot_helper" });
  agent.use(product.middleware(ACTOR));
  return agent;
}

async function headlessTurn(
  product: Telemetry,
  runId: string,
  options: {
    signal?: AbortSignal;
    admission?: () => Promise<AbortSignal>;
    turnTimeoutMs?: number;
    lockTtlSeconds?: number;
  } = {},
) {
  return createTurnRunner({
    ...turnOptions(product, options.admission),
    buildAgentFor: async () => workingBot(product),
    ...(options.turnTimeoutMs ? { turnTimeoutMs: options.turnTimeoutMs } : {}),
    ...(options.lockTtlSeconds
      ? { lockTtlSeconds: options.lockTtlSeconds }
      : {}),
  })({
    ownerUserId: ACTOR,
    routineId: "routine_standup",
    agentId: "bot_helper",
    threadId: `thread-${runId}`,
    runId,
    instruction: "Post the standup summary.",
    telemetry: { trigger: "routine", rootTaskId: `routine-run-${runId}` },
    ...(options.signal ? { signal: options.signal } : {}),
  }).then(
    () => "finished",
    () => "ended",
  );
}

const started = (runId: string) => () => WorkingAgent.started.includes(runId);

/**
 * Le verrou de la conversation n'est plus à ce run, comme à son expiration : chaque renouvellement
 * est désormais refusé.
 *
 * Ce refus (`ThreadLockLostError`) est un conflit pour `keepLease` depuis #106 : le run s'arrête au
 * renouvellement suivant. Avant, `isLockConflict` n'attendait que l'erreur d'Intelligence, et le run
 * ne s'arrêtait qu'une fois la durée de son verrou écoulée ; les cas qui perdent leur verrou gardent
 * une durée courte, qui borne l'attente si la reconnaissance se perdait.
 */
function loseLock(threadId: string, runId: string) {
  durableRunner.locks.release({ threadId, runId });
}

test("un tour sans navigateur que son hôte annule est une annulation, et rien ne sort", async () => {
  const product = await telemetry();
  const cancel = new AbortController();
  const turn = headlessTurn(product, "run-cancel", { signal: cancel.signal });
  await until(started("run-cancel"), "the Bot to start");
  cancel.abort();
  await turn;
  expect(await ending(product, "run-cancel")).toEqual({
    stop: "cancelled",
    sent: [],
  });
});

test("un tour arrêté par la pause de son Bot est une annulation, et rien ne sort", async () => {
  const product = await telemetry();
  const pause = new AbortController();
  const turn = headlessTurn(product, "run-pause", {
    admission: async () => pause.signal,
  });
  await until(started("run-pause"), "the Bot to start");
  pause.abort();
  await turn;
  expect(await ending(product, "run-pause")).toEqual({
    stop: "cancelled",
    sent: [],
  });
});

test("un tour arrêté à son délai est un dépassement de délai, et rien ne sort", async () => {
  const product = await telemetry();
  await headlessTurn(product, "run-deadline", { turnTimeoutMs: 200 });
  expect(await ending(product, "run-deadline")).toEqual({
    stop: "timeout",
    sent: [],
  });
});

test("le Stop d'une personne sur le fil d'un tour sans navigateur est une annulation, et rien ne sort", async () => {
  const product = await telemetry();
  const turn = headlessTurn(product, "run-relayed");
  await until(started("run-relayed"), "the Bot to start");
  // Ce que fait la route d'arrêt du runtime une fois la personne reconnue (`handleStopAgent`).
  expect(
    await durableRunner.stop({
      threadId: "thread-run-relayed",
      runId: "run-relayed",
      ownerId: ACTOR,
    }),
  ).toBe(true);
  await turn;
  expect(await ending(product, "run-relayed")).toEqual({
    stop: "cancelled",
    sent: [],
  });
});

test("un tour qui perd son verrou n'est pas une annulation, et rien ne sort", async () => {
  const product = await telemetry();
  const turn = headlessTurn(product, "run-taken", { lockTtlSeconds: 1 });
  await until(started("run-taken"), "the Bot to start");
  loseLock("thread-run-taken", "run-taken");
  expect(await turn).toBe("ended");
  expect(await ending(product, "run-taken")).toEqual({ stop: null, sent: [] });
}, 15_000);

test("un arrêt qui descend jusqu'à un sous-agent l'annule aussi, et rien ne sort", async () => {
  const product = await telemetry();
  const subagents = createSubagents({
    turn: turnOptions(product),
    buildAgentFor: async () => workingBot(product),
    withdrawApprovals: async () => undefined,
    // Escouade (#663) : personne n'est écartée ici.
    ecart: async () => null,
  });
  const tool = subagents.toolForRun({
    actorId: ACTOR,
    botId: "bot_helper",
    threadId: "thread-parent",
    runId: "run-parent",
    initiator: PERSON_INITIATOR,
  });
  // The parent run's Stop reaches its tool call, and so the subagent it started, as its signal.
  const parentStop = new AbortController();
  const before = WorkingAgent.started.length;
  const call = Promise.resolve(
    tool.execute?.({ task: "Count the tickets.", answer: "A number." }, {
      toolCallId: "call-cascade",
      signal: parentStop.signal,
    } as never),
  ).then(
    () => "returned",
    () => "stopped",
  );
  await until(
    () => WorkingAgent.started.length > before,
    "the subagent to start",
  );
  const subagentRun = WorkingAgent.started.at(-1) ?? "";
  parentStop.abort();
  await call;
  expect(await ending(product, subagentRun)).toEqual({
    stop: "cancelled",
    sent: [],
  });
});

/*
 * Escouade (#150) : le minuteur d'une consultation, compté depuis son lancement, arrête le tour du
 * spécialiste par son signal. C'est un dépassement de délai, pas une annulation : le signal le dit
 * par sa raison. L'équipe est réduite à ce que la consultation lit, avec un délai court.
 */
test("une consultation arrêtée par son minuteur est un dépassement de délai, et rien ne sort", async () => {
  const product = await telemetry();
  const subagents = createSubagents({
    turn: turnOptions(product),
    buildAgentFor: async () => workingBot(product),
    withdrawApprovals: async () => undefined,
    consultation: {
      equipes: {
        consulte: async () => true,
        equipe: async () => ({
          chef: { id: "bot_lead", name: "Chef", integre: true },
          membres: [
            {
              id: "bot_helper",
              name: "Aide",
              role: "",
              distant: false,
              enPause: false,
            },
          ],
        }),
      },
      limites: { consultationTimeoutMs: 400, consultationMarginMs: 1_000 },
    },
    // Escouade (#663) : personne n'est écartée ici.
    ecart: async () => null,
  });
  const tool = subagents.toolForRun({
    actorId: ACTOR,
    botId: "bot_lead",
    threadId: "thread-lead",
    runId: "run-lead",
    initiator: PERSON_INITIATOR,
  });
  const before = WorkingAgent.started.length;
  const result = await tool.execute?.(
    {
      task: "Count the tickets.",
      answer: "A number.",
      colleague: "bot_helper",
    },
    { toolCallId: "call-consultation" } as never,
  );
  expect(WorkingAgent.started.length).toBeGreaterThan(before);
  expect(String(result)).toContain("n'a pas répondu à temps");
  const consultationRun = WorkingAgent.started.at(-1) ?? "";
  expect(await ending(product, consultationRun)).toEqual({
    stop: "timeout",
    sent: [],
  });
});

function hop(
  product: Telemetry,
  threadId: string,
  runId: string,
  options: { lockLifetimeMs?: number } = {},
) {
  const pause = new AbortController();
  const delivery = createHandoffDelivery({
    ecart: async () => null,
    admission: async () => pause.signal,
    prepareRunInput: (input, work) =>
      productHandoffInput(product, input, work.actorId, work.runId),
    onKnownStop: product.stopKnown,
    agentFor: async () => workingBot(product),
    history: async () => [],
    newRunId: () => runId,
    mintThreadId: () => threadId,
    lock: createLocalThreadLock({ locks: durableRunner.locks }),
    runner: serverRunnerView(durableRunner) as never,
    renewEveryMs: 20,
    ...(options.lockLifetimeMs
      ? { lockLifetimeMs: options.lockLifetimeMs }
      : {}),
  })
    .deliver({
      work: {
        fromBotId: "assistant",
        toBotId: "researcher",
        actorId: ACTOR,
        threadId: "thread-asking",
        runId: "run-asking",
        depth: 1,
        task: "find the outage window",
      },
      message: "m",
      shown: "s",
      assertion: "signed",
    })
    .then(
      () => "delivered",
      () => "ended",
    );
  return { delivery, pause };
}

test("un passage de Bot à Bot arrêté par une pause est une annulation, et rien ne sort", async () => {
  const product = await telemetry();
  const { delivery, pause } = hop(product, "thread-hop-pause", "run-hop-pause");
  await until(started("run-hop-pause"), "the Bot to start");
  pause.abort(new Error("The Bot was paused."));
  expect(await delivery).toBe("ended");
  expect(await ending(product, "run-hop-pause")).toEqual({
    stop: "cancelled",
    sent: [],
  });
});

test("un passage de Bot à Bot qui perd son verrou n'est pas une annulation, et rien ne sort", async () => {
  const product = await telemetry();
  const { delivery } = hop(product, "thread-hop-taken", "run-hop-taken", {
    lockLifetimeMs: 1_000,
  });
  await until(started("run-hop-taken"), "the Bot to start");
  loseLock("thread-hop-taken", "run-hop-taken");
  expect(await delivery).toBe("ended");
  expect(await ending(product, "run-hop-taken")).toEqual({
    stop: null,
    sent: [],
  });
}, 15_000);
