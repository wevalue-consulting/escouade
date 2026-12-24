import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider, useFrontendTool } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { TAB_TURN_HEARTBEAT_MS } from "@openbot/shared/file-d-attente";
import {
  PIECES_ECARTEES,
  type PiecesEcartees,
} from "@openbot/shared/pieces-ecartees";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import { setChannelBusy } from "@/lib/channels/mutations";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { queryClient } from "@/query-client";

/**
 * A conversation whose last run failed still says so after a reload.
 *
 * The failure arrives as a RUN_ERROR, an event, and the thread's stored messages hold only what was
 * said. So the red line under the person's message lived in the screen's memory: reload, or come
 * back later, and the message sat there unanswered with nothing to say why.
 *
 * The runtime keeps every run's events and replays them, run after run, when the conversation joins
 * its thread. That replay is where the failure is read back from. This fixture plays the runtime at
 * the HTTP boundary the way the runtime behaves: `/run` streams a run and records its events, and
 * `/connect` replays every recorded run back to back, as the runners do (the in-memory runner's
 * `connect`, and the Intelligence gateway's per-run replay). Everything above that boundary is the
 * real provider, the real ChannelChat and the real transcript.
 */

type ChannelCache = InfiniteData<ChannelPage>;
const NativeResponse = globalThis.Response;
const channel: AgentChannel = {
  id: "failed-run-channel",
  name: "Failed run",
  agentIds: ["failed-run-bot"],
  threadId: "failed-run-thread",
  active: true,
  lastMessageAt: "2026-11-06T00:00:00.000Z",
};
const other: AgentChannel = {
  ...channel,
  id: "other-channel",
  name: "Another conversation",
  threadId: "other-thread",
};
/** What the model provider said when it refused the key, word for word. */
const REJECTED = "invalid x-api-key";

/** How the next `/run` goes. A fresh one per test. */
type RunPlan =
  | { kind: "fails"; message: string }
  /** Escouade (#1838) : le tour refusé avant son début : un RUN_ERROR seul, et rien n'entre dans le fil. */
  | { kind: "too heavy"; message: string; params: object }
  | { kind: "calls"; tool: string }
  | { kind: "answers"; text: string; ecartees?: PiecesEcartees }
  | { kind: "stalls"; text: string }
  | { kind: "refused"; status: number; body: unknown }
  /** Escouade (#781) : la demande elle-même échoue, sans flux : le tour finit par `onRunFailed`. */
  | { kind: "throws"; message: string };

let originalFetch: typeof fetch;
let plans: RunPlan[] = [];
/** Every event the runtime has streamed for a thread, run after run: what `/connect` replays. */
let recorded = new Map<string, unknown[]>();
/** The thread's stored messages: what was said, and nothing about how a run ended. */
let stored = new Map<string, Message[]>();
/**
 * Escouade (#1838) : combien d'évènements `/connect` rejoue avant de se taire, flux ouvert, comme un
 * rejeu trop lent pour le délai de la jonction. Null : le rejeu entier.
 */
let replayStallsAfter: number | null = null;
let stopRequests: string[] = [];
/** Escouade (#427) : les battements reçus, par conversation (`/queue/alive`). */
let beatsHeard: string[] = [];
/** Escouade (#427) : les signaux du tour reçus, dans l'ordre, avec le nom du tour qu'ils disent. */
let turnSignalsHeard: { said: string; turn: unknown }[] = [];
/** Escouade (#2122) : ce que répond un « a fini », dans l'ordre ; ensuite, il est reçu. */
let finsPerdues: number[] = [];
/** Escouade (#2122) : chaque signal porte un délai, pour qu'un réseau muet ne le retienne pas. */
let delaisPoses: boolean[] = [];
/** The open stream of a stalled run, for the stop that ends it. */
let stalled: {
  input: RunAgentInput;
  messageId: string;
  finish: (events: unknown[]) => void;
} | null = null;

function frames(events: unknown[]) {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
}
function sse(events: unknown[]) {
  return new NativeResponse(frames(events), {
    headers: { "content-type": "text/event-stream" },
  });
}
function record(threadId: string, events: unknown[]) {
  recorded.set(threadId, [...(recorded.get(threadId) ?? []), ...events]);
}
function remember(threadId: string, messages: Message[]) {
  const known = stored.get(threadId) ?? [];
  const ids = new Set(known.map((message) => message.id));
  stored.set(threadId, [
    ...known,
    ...messages.filter((message) => !ids.has(message.id)),
  ]);
}

/** One run, as the runtime streams it and records it. */
function run(input: RunAgentInput): Response {
  const plan = plans.shift();
  if (!plan) throw new Error("A run nobody planned for");
  if (plan.kind === "throws") throw new Error(plan.message);
  if (plan.kind === "too heavy")
    return sse([
      {
        type: "RUN_ERROR",
        message: plan.message,
        code: "attachment.message_too_heavy",
        metadata: { params: plan.params },
      },
    ]);
  // Refused before it starts, as the runtime's hook refuses it: nothing streamed, nothing stored.
  if (plan.kind === "refused")
    return new NativeResponse(JSON.stringify(plan.body), {
      status: plan.status,
      headers: { "content-type": "application/json" },
    });
  const started = {
    type: "RUN_STARTED",
    threadId: input.threadId,
    runId: input.runId,
  };
  // The person's message is stored whatever the run comes to.
  remember(
    input.threadId,
    input.messages.filter((message) => message.role === "user"),
  );
  if (plan.kind === "calls") {
    // A step the browser carries out, as a Bot's run ends on one: the call, then RUN_FINISHED.
    const toolCallId = `call-${input.runId}`;
    const events = [
      started,
      {
        type: "TOOL_CALL_START",
        toolCallId,
        toolCallName: plan.tool,
        parentMessageId: `asks-${input.runId}`,
      },
      { type: "TOOL_CALL_ARGS", toolCallId, delta: "{}" },
      { type: "TOOL_CALL_END", toolCallId },
      { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
    ];
    record(input.threadId, events);
    return sse(events);
  }
  if (plan.kind === "fails") {
    const events = [
      started,
      {
        type: "RUN_ERROR",
        message: plan.message,
        code: "agent_error",
      },
    ];
    record(input.threadId, events);
    return sse(events);
  }
  const messageId = `reply-${input.runId}`;
  const reply = [
    { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId, delta: plan.text },
  ];
  if (plan.kind === "answers") {
    const events = [
      started,
      ...(plan.ecartees
        ? [{ type: "CUSTOM", name: PIECES_ECARTEES, value: plan.ecartees }]
        : []),
      ...reply,
      { type: "TEXT_MESSAGE_END", messageId },
      { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
    ];
    record(input.threadId, events);
    remember(input.threadId, [
      { id: messageId, role: "assistant", content: plan.text },
    ]);
    return sse(events);
  }
  // Stalls: streams the start of an answer and waits, as a Bot still thinking does.
  const opening = [started, ...reply];
  let close: (events: unknown[]) => void = () => {
    throw new Error("Stream not started");
  };
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      controller.enqueue(encoder.encode(frames(opening)));
      close = (events) => {
        controller.enqueue(encoder.encode(frames(events)));
        controller.close();
      };
    },
  });
  stalled = {
    input,
    messageId,
    finish: (events) => {
      record(input.threadId, [...opening, ...events]);
      remember(input.threadId, [
        { id: messageId, role: "assistant", content: plan.text },
      ]);
      close(events);
    },
  };
  return new NativeResponse(body, {
    headers: { "content-type": "text/event-stream" },
  });
}

beforeAll(() => {
  // At an origin, as a page is: a Stop is posted to a URL resolved against it.
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const request = () =>
        input instanceof Request ? input : new Request(url, init);
      if (url.pathname === "/api/agents")
        return NativeResponse.json({ agents: [] });
      if (url.pathname === "/api/plugins/for/failed-run-bot")
        return NativeResponse.json({ skills: [], tools: [] });
      if (url.pathname === "/api/agents/failed-run-bot")
        return NativeResponse.json({
          agent: {
            id: "failed-run-bot",
            visibility: "public",
            canManage: true,
          },
        });
      if (url.pathname === "/api/components/for-agent/failed-run-bot")
        return NativeResponse.json({ components: [] });
      if (url.pathname === "/api/admin/enterprise/me")
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: {
            "failed-run-bot": { description: "Fixture", capabilities: {} },
          },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect")) {
        const body = (await request().json()) as { threadId?: string };
        const replay = recorded.get(body.threadId ?? "") ?? [];
        if (replayStallsAfter === null) return sse(replay);
        const heard = frames(replay.slice(0, replayStallsAfter));
        return new NativeResponse(
          new ReadableStream({
            start: (stream) => stream.enqueue(new TextEncoder().encode(heard)),
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      }
      if (url.pathname.endsWith("/run"))
        return run(RunAgentInputSchema.parse(await request().json()));
      /*
       * A stop, as the runtime carries it out: the runner closes what the run left open and ends it
       * with RUN_FINISHED, outcome cancelled, never a RUN_ERROR (`finalizeRunEvents` in
       * @copilotkit/shared, with `stopRequested`).
       */
      const stop = url.pathname.match(/\/agent\/[^/]+\/stop\/([^/]+)$/);
      if (stop) {
        stopRequests.push(decodeURIComponent(stop[1] ?? ""));
        const open = stalled;
        stalled = null;
        open?.finish([
          { type: "TEXT_MESSAGE_END", messageId: open.messageId },
          {
            type: "RUN_FINISHED",
            threadId: open.input.threadId,
            runId: open.input.runId,
            outcome: { type: "cancelled" },
          },
        ]);
        return NativeResponse.json({ stopped: true });
      }
      if (/\/api\/channels\/[^/]+\/busy$/.test(url.pathname)) {
        const body = (await request().json()) as {
          busy: boolean;
          turn?: unknown;
        };
        delaisPoses.push(init?.signal instanceof AbortSignal);
        turnSignalsHeard.push({
          said: body.busy ? "travaille" : "a fini",
          turn: body.turn,
        });
        return new NativeResponse(null, {
          status: body.busy ? 204 : (finsPerdues.shift() ?? 204),
        });
      }
      if (/\/api\/channels\/[^/]+\/activity$/.test(url.pathname))
        return new NativeResponse(null, { status: 204 });
      const beat = url.pathname.match(
        /^\/api\/channels\/([^/]+)\/queue\/alive$/,
      );
      if (beat) {
        beatsHeard.push(decodeURIComponent(beat[1] ?? ""));
        const body = (await request().json()) as { turn?: unknown };
        turnSignalsHeard.push({ said: "bat", turn: body.turn });
        return new NativeResponse(null, { status: 204 });
      }
      if (url.pathname === "/api/voice/sessions")
        return NativeResponse.json({ sessions: [], nextCursor: null });
      const thread = url.pathname.match(/\/threads\/([^/]+)\/messages$/);
      if (thread)
        return NativeResponse.json({
          messages: stored.get(decodeURIComponent(thread[1] ?? "")) ?? [],
        });
      throw new Error(`Unexpected fixture request: ${url.pathname}`);
    },
    {
      preconnect() {
        throw new Error("Unexpected fixture preconnect");
      },
    },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  plans = [];
  recorded = new Map();
  stored = new Map();
  stopRequests = [];
  beatsHeard = [];
  turnSignalsHeard = [];
  finsPerdues = [];
  delaisPoses = [];
  replayStallsAfter = null;
  stalled = null;
  stepsRun = 0;
});
afterAll(() => {
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** A step the browser answers, as the computer's tools are: it runs here and the turn goes on. */
const STEP = "fixture_step";
let stepsRun = 0;
function BrowserStep() {
  useFrontendTool({
    name: STEP,
    description: "A step the browser carries out.",
    handler: async () => {
      stepsRun += 1;
      return { ok: false, reason: "The button is not on the page any more." };
    },
  });
  return null;
}

function conversation(selected: AgentChannel) {
  return (
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <BrowserStep />
        {/* Keyed as the channel route keys it, so another conversation is a fresh mount. */}
        <ChannelChat
          channel={selected}
          key={selected.id}
          runtimeAgentId="failed-run-bot"
        />
      </CopilotKitProvider>
    </QueryClientProvider>
  );
}
/** A page load: a fresh provider, so nothing is carried over from the last one but the server. */
function open(selected = channel) {
  queryClient.setQueryData<ChannelCache>(channelKeys.list(), {
    pages: [
      {
        channels: [channel, other].map((row) => ({
          ...row,
          summary: null,
          lastMessage: null,
          lastMessageAgentId: null,
          createdAt: "2026-11-06T00:00:00.000Z",
          pinned: false,
          lastReadAt: null,
        })),
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
  return render(conversation(selected));
}
async function send(view: ReturnType<typeof open>, text: string) {
  const user = userEvent.setup({ document: view.container.ownerDocument });
  const box = await view.findByRole("textbox", { name: "Message" });
  // Only what a failed send put back: emptying an empty editor breaks happy-dom's node list.
  if (box.textContent) await user.clear(box);
  await user.type(box, text);
  await user.click(view.getByRole("button", { name: "Send message" }));
  return user;
}
/** Settled: the history is in and the composer is open again. */
async function settled(view: ReturnType<typeof open>, said: string) {
  await view.findByText(said);
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
  );
}

test.each(["a reload", "coming back from another conversation"])(
  "a conversation whose last run failed shows that failure again after %s, as it did live",
  async (how) => {
    plans = [{ kind: "fails", message: REJECTED }];
    const live = open();
    await send(live, "Summarise my inbox");
    const shown = await live.findByTestId("transcript-stopped");
    expect(shown.textContent).toBe(REJECTED);
    const liveMarkup = shown.outerHTML;

    let back: ReturnType<typeof open>;
    if (how === "a reload") {
      live.unmount();
      back = open();
    } else {
      live.rerender(conversation(other));
      await waitFor(() =>
        expect(live.queryByTestId("transcript-stopped")).toBeNull(),
      );
      live.rerender(conversation(channel));
      back = live;
    }
    await settled(back, "Summarise my inbox");
    const restored = await back.findByTestId("transcript-stopped");
    // In its own words, in the same place, drawn the same way.
    expect(restored.textContent).toBe(REJECTED);
    expect(restored.outerHTML).toBe(liveMarkup);
  },
);

test("a failure that a later run answered is not shown after a reload", async () => {
  plans = [
    { kind: "fails", message: REJECTED },
    { kind: "answers", text: "Here is your inbox summary." },
  ];
  const live = open();
  await send(live, "Summarise my inbox");
  await live.findByTestId("transcript-stopped");
  await send(live, "Try again");
  await live.findByText("Here is your inbox summary.");
  expect(live.queryByTestId("transcript-stopped")).toBeNull();

  live.unmount();
  const back = open();
  await settled(back, "Here is your inbox summary.");
  // The replay has to be all the way in before its silence means anything.
  await waitFor(() => expect(back.queryByText("Try again")).not.toBeNull());
  expect(back.queryByTestId("transcript-stopped")).toBeNull();
  expect(back.queryByText(REJECTED)).toBeNull();
});

test("a run the person stopped is not shown as a failure, live or after a reload", async () => {
  plans = [{ kind: "stalls", text: "Reading your inbox" }];
  const live = open();
  const user = await send(live, "Summarise my inbox");
  await live.findByText("Reading your inbox");
  await user.click(await live.findByRole("button", { name: "Stop the Bot" }));
  await waitFor(() => expect(stopRequests).toEqual([channel.threadId]));
  await waitFor(() =>
    expect(live.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
  );
  expect(live.queryByTestId("transcript-stopped")).toBeNull();

  live.unmount();
  const back = open();
  await settled(back, "Summarise my inbox");
  await back.findByText("Reading your inbox");
  expect(back.queryByTestId("transcript-stopped")).toBeNull();
});

test("a turn that fails in a run after its browser steps says so, as one that fails at once does", async () => {
  // The Bot works through browser steps, each answered here and sent back in a run of its own, and
  // the run after the last of them fails. That turn used to end on its steps with nothing said.
  const OUT_OF_TIME = "The Claude query timed out after 300s.";
  plans = [
    { kind: "calls", tool: STEP },
    { kind: "calls", tool: STEP },
    { kind: "fails", message: OUT_OF_TIME },
  ];
  const live = open();
  await send(live, "Sign me up on the garden form");
  const shown = await live.findByTestId("transcript-stopped");
  expect(shown.textContent).toBe(OUT_OF_TIME);
  expect(stepsRun).toBe(2);
  await waitFor(() =>
    expect(live.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
  );
});

test("a run refused because the conversation could not be read back (#242) says so in the server's words, and nothing is stored", async () => {
  // `unreadThreadResponse` of server/src/runtime/postgres-agent-runner.ts, word for word.
  const UNREAD =
    "La conversation n'a pas pu être relue en base : votre message n'a pas été envoyé. Réessayez dans un instant.";
  plans = [
    {
      kind: "refused",
      status: 503,
      body: { error: UNREAD, code: "thread_unavailable" },
    },
  ];
  const live = open();
  await send(live, "Summarise my inbox");
  const shown = await live.findByTestId("transcript-stopped");
  expect(shown.textContent).toBe(UNREAD);
  expect(stored.get(channel.threadId) ?? []).toEqual([]);
  await waitFor(() =>
    expect(live.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
  );
  // The words go back in the box, to send again once the base answers.
  const box = live.getByRole("textbox", { name: "Message" });
  await waitFor(() => expect(box.textContent).toBe("Summarise my inbox"));
});

test("Escouade (#427) : a turn in flight beats every 30 seconds, so the server knows it is still working, and the beat stops with the turn", async () => {
  // The interval the turn opens, caught as it is opened; its beat is played rather than waited for.
  const beats: { run: () => void; handle: unknown }[] = [];
  const cleared: unknown[] = [];
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  globalThis.setInterval = ((run: () => void, ms?: number) => {
    const handle = realSetInterval(run, ms);
    if (ms === TAB_TURN_HEARTBEAT_MS) beats.push({ run, handle });
    return handle;
  }) as typeof setInterval;
  globalThis.clearInterval = ((
    handle?: Parameters<typeof clearInterval>[0],
  ) => {
    if (beats.some((beat) => beat.handle === handle)) cleared.push(handle);
    realClearInterval(handle);
  }) as typeof clearInterval;
  try {
    plans = [{ kind: "stalls", text: "Reading your inbox" }];
    const live = open();
    const user = await send(live, "Summarise my inbox");
    await live.findByText("Reading your inbox");
    expect(beats).toHaveLength(1);
    beats[0]?.run();
    await waitFor(() => expect(beatsHeard).toEqual([channel.id]));
    expect(cleared).toEqual([]);
    await user.click(await live.findByRole("button", { name: "Stop the Bot" }));
    // The turn is over: a closed tab would have gone quiet the same way, and the server stops waiting.
    await waitFor(() => expect(cleared).toEqual([beats[0]?.handle]));
    // « Travaille », the beat and « a fini » reach the server in that order, under one turn's name.
    await waitFor(() =>
      expect(turnSignalsHeard.map((signal) => signal.said)).toEqual([
        "travaille",
        "bat",
        "a fini",
      ]),
    );
    const named = new Set(turnSignalsHeard.map((signal) => signal.turn));
    expect(named.size).toBe(1);
    expect([...named][0]).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
  } finally {
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
  }
});

/*
 * Escouade (#505, spec 15 §2) : le refus « trop long » du fournisseur, dans un sujet, dit de commencer
 * un nouveau sujet ; dans la conversation d'une tâche confiée, il garde ses mots. Le serveur écrit
 * toujours la phrase d'une conversation, l'écran la redit pour un sujet, en direct comme au retour.
 */
const TOO_LONG =
  "Albert turned down the request because this conversation is too long for the model. Start a new conversation, then try again.";
test("Escouade (#2122) : the end of a turn the network lost is said again once it is back, under the same turn", async () => {
  // Un proxy dont le serveur est arrêté.
  finsPerdues = [502];
  plans = [{ kind: "answers", text: "Here is the summary." }];
  const view = open();
  await send(view, "Summarise the note");
  await settled(view, "Here is the summary.");
  const ends = () => turnSignalsHeard.filter(({ said }) => said === "a fini");
  await waitFor(() => expect(ends()).toHaveLength(1));
  window.dispatchEvent(new Event("online"));
  await waitFor(() => expect(ends()).toHaveLength(2));
  const turn = turnSignalsHeard[0]?.turn;
  expect(turn).toBeString();
  expect(ends().map((end) => end.turn)).toEqual([turn, turn]);
  // Reçue : le retour du réseau suivant ne redit rien.
  window.dispatchEvent(new Event("online"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(ends()).toHaveLength(2);
});

test("Escouade (#2122) : a refusal is an answer, a server that is down is not", async () => {
  finsPerdues = [502, 503, 404, 204];
  const received: boolean[] = [];
  for (let i = 0; i < 4; i += 1)
    received.push(
      await setChannelBusy({ channelId: channel.id, busy: false, turn: "t" }),
    );
  expect(received).toEqual([false, false, true, true]);
  expect(delaisPoses).toEqual([true, true, true, true]);
});

test.each([
  [
    "a topic",
    channel,
    "Albert turned down the request because this topic is too long for the model. Start a new topic, then try again.",
  ],
  ["an assigned task's conversation", { ...channel, task: true }, TOO_LONG],
] as const)(
  "Escouade (#505) : in %s, a turn refused as too long says what to start, live and after a reload",
  async (_label, selected, said) => {
    plans = [{ kind: "fails", message: TOO_LONG }];
    const live = open(selected);
    await send(live, "Summarise the whole year");
    expect((await live.findByTestId("transcript-stopped")).textContent).toBe(
      said,
    );

    live.unmount();
    const back = open(selected);
    await settled(back, "Summarise the whole year");
    expect((await back.findByTestId("transcript-stopped")).textContent).toBe(
      said,
    );
  },
);

/*
 * Escouade (#781) : le même refus, arrivé autrement. La demande du tour échoue avant tout flux, et
 * l'agent le dit par `onRunFailed`, pas par un RUN_ERROR : l'écran le redit pour un sujet de même.
 */
test.each([
  [
    "a topic",
    channel,
    "Albert turned down the request because this topic is too long for the model. Start a new topic, then try again.",
  ],
  ["an assigned task's conversation", { ...channel, task: true }, TOO_LONG],
] as const)(
  "Escouade (#781) : in %s, a too-long refusal that fails the run itself says what to start",
  async (_label, selected, said) => {
    plans = [{ kind: "throws", message: TOO_LONG }];
    const live = open(selected);
    await send(live, "Summarise the whole year");
    expect((await live.findByTestId("transcript-stopped")).textContent).toBe(
      said,
    );
  },
);

/*
 * Escouade (#505, spec 15 §2) : l'adresse d'un collègue IA supprimé ouvre son dernier sujet, en
 * lecture, comme une conversation d'aujourd'hui dans ce cas : ce qui s'y est dit se lit, et rien ne
 * s'y envoie.
 */
test("Escouade (#505) : the last topic with a deleted Bot opens to be read, and nothing can be sent", async () => {
  stored.set(channel.threadId, [
    { id: "asked", role: "user", content: "Where are the receipts?" },
    { id: "answered", role: "assistant", content: "In the shared folder." },
  ]);
  const view = open({ ...channel, active: false });

  expect(await view.findByText("In the shared folder.")).toBeTruthy();
  const box = await view.findByRole("textbox", { name: "Message" });
  await waitFor(() =>
    expect(
      box.getAttribute("contenteditable") === "false" ||
        box.hasAttribute("disabled") ||
        box.getAttribute("aria-disabled") === "true",
    ).toBe(true),
  );
  expect(
    (view.getByRole("button", { name: "Send message" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
});

/*
 * Escouade (#1838) : les pièces jointes que le tour n'a pas envoyées au collègue IA. Le serveur le dit
 * par un évènement au début du tour, et le rejoue avec le fil : la personne le lit au-dessus de la
 * zone de saisie, en direct comme au retour, une seule fois.
 */
const LIMITE = 32 * 1024 * 1024;
const PLAN_1: PiecesEcartees = {
  pieces: [{ nom: "plan-1.png", nombre: 1 }],
  total: 1,
  limitBytes: LIMITE,
};
/** La région de l'avis, montée avant son texte pour qu'un lecteur d'écran le lise. */
function avis(view: ReturnType<typeof open>): HTMLElement {
  const region = view.container.querySelector<HTMLElement>(
    '[data-slot="pieces-ecartees"]',
  );
  if (!region) throw new Error("La région de l'avis n'est pas montée.");
  expect(region.getAttribute("role")).toBe("status");
  return region;
}

test("Escouade (#1838) : the files a topic no longer sends are named above the composer, said once, still there after a reload, and gone when everything is sent again", async () => {
  const DIT =
    'This topic has more than 32 MB of attachments: the Bot no longer receives "plan-1.png". To discuss it, attach it again, or start a new topic with only the files you need.';
  plans = [
    { kind: "answers", text: "All received." },
    { kind: "answers", text: "First plan missing.", ecartees: PLAN_1 },
    { kind: "answers", text: "Still missing.", ecartees: { ...PLAN_1 } },
  ];
  const live = open();
  await send(live, "Here is a plan");
  await live.findByText("All received.");
  expect(avis(live).textContent).toBe("");

  await send(live, "And four more");
  await live.findByText("First plan missing.");
  await waitFor(() => expect(avis(live).textContent).toBe(DIT));

  // Same situation on the next turn: the region is not touched, so nothing is read out again.
  const touches: MutationRecord[] = [];
  const observer = new MutationObserver((records) => touches.push(...records));
  observer.observe(avis(live), {
    childList: true,
    characterData: true,
    subtree: true,
  });
  await send(live, "What does it show?");
  await live.findByText("Still missing.");
  await waitFor(() =>
    expect(live.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
  );
  observer.disconnect();
  expect(touches).toEqual([]);
  expect(avis(live).textContent).toBe(DIT);

  live.unmount();
  const back = open();
  await settled(back, "Still missing.");
  await waitFor(() => expect(avis(back).textContent).toBe(DIT));

  // While a turn runs, what the last one said still stands; only its end can take it away.
  plans = [{ kind: "stalls", text: "Everything fits now." }];
  await send(back, "Carry on");
  await back.findByText("Everything fits now.");
  expect(avis(back).textContent).toBe(DIT);
  const enCours = stalled;
  if (!enCours) throw new Error("The run is not open.");
  enCours.finish([
    { type: "TEXT_MESSAGE_END", messageId: enCours.messageId },
    {
      type: "RUN_FINISHED",
      threadId: enCours.input.threadId,
      runId: enCours.input.runId,
    },
  ]);
  await waitFor(() => expect(avis(back).textContent).toBe(""));
});

test("Escouade (#1838) : a message too heavy to send says so in the interface's language, gives its words back, and offers no retry", async () => {
  // The server's message is the French sentence; the code and its values say it in English here.
  const DIT =
    "This message's attachments come to more than 32 MB, the most one request can carry: \"lot-5.png\" doesn't fit. The Bot received nothing. Send your message again with fewer or smaller files, or split them across several messages.";
  plans = [
    {
      kind: "too heavy",
      message: "Les pièces jointes de ce message dépassent 32 Mo…",
      params: { name: "lot-5.png", limitBytes: LIMITE },
    },
  ];
  const live = open();
  await send(live, "Compare these");
  expect((await live.findByTestId("transcript-stopped")).textContent).toBe(DIT);
  // Retrying would send the same message, refused again, and empty the box its files came back to.
  expect(live.queryByRole("button", { name: "Retry" })).toBeNull();
  await waitFor(() =>
    expect(live.getByRole("textbox", { name: "Message" }).textContent).toBe(
      "Compare these",
    ),
  );
});

test("Escouade (#1838) : a replay cut short does not leave an older turn's missing files on screen", async () => {
  plans = [
    { kind: "answers", text: "First plan missing.", ecartees: PLAN_1 },
    { kind: "answers", text: "Everything fits now." },
  ];
  const live = open();
  await send(live, "Here are five plans");
  await live.findByText("First plan missing.");
  await waitFor(() => expect(avis(live).textContent).not.toBe(""));
  const firstRun = recorded.get(channel.threadId)?.length ?? 0;
  expect(firstRun).toBeGreaterThan(0);
  await send(live, "Start over");
  await live.findByText("Everything fits now.");
  await waitFor(() => expect(avis(live).textContent).toBe(""));

  // The join's deadline comes first: the replay stops between the two turns.
  live.unmount();
  replayStallsAfter = firstRun;
  const back = open();
  // The stored history is read once the join is over, 1.5 s after it began.
  await back.findByText("Everything fits now.", undefined, { timeout: 4_000 });
  await settled(back, "Everything fits now.");
  expect(avis(back).textContent).toBe("");
});
