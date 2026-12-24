// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  type InfiniteData,
  onlineManager,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import { forgetOfflineOutbox } from "@/components/channels/composer/offline-outbox";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { setLocale } from "@/lib/i18n";
import { MAX_AWAY, MAX_REFUSED, refusals } from "@/lib/copilot/cut-turn";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#2117) : une coupure en pleine réponse ne fait plus partir la demande deux fois.
 *
 * Le serveur finit la réponse sans l'écran. Il est joué à la frontière HTTP comme il répond vraiment :
 * `threads/messages` ne rend que les tours finis, et `agent/connect` rejoue le fil puis suit le tour en
 * cours, avec la demande qui l'a lancé. Tout ce qui est au-dessus est réel.
 */

const NativeResponse = globalThis.Response;
const channel: AgentChannel = {
  id: "coupure-channel",
  name: "Coupure",
  agentIds: ["coupure-bot"],
  threadId: "coupure-thread",
  active: true,
  lastMessageAt: "2026-12-15T00:00:00.000Z",
};
const NOT_KNOWN_YET = /^The connection was cut\./;
const FOLLOWING = /^Your message did arrive\./;
const NOT_RECEIVED = /^Your message didn't reach the server\./;
const NOT_KEPT = /^The server kept neither your message nor the answer\./;
const PART_MISSING = /^Part of this answer didn't come through\./;
const LONG = { timeout: 10_000 };

type Stored = Record<string, unknown> & { id: string; role: string };
/** A line of the server's queue: waiting, or taken under the id its message goes out with. */
type Waiting = { id: string; text: string; taken: string | null };
type Live = {
  input: RunAgentInput;
  events: unknown[];
  watchers: Set<ReadableStreamDefaultController<Uint8Array>>;
};

let originalFetch: typeof fetch;
const originalWarn = console.warn;
/** The network between this browser and the server. */
let linked = true;
/** What `/run` does with the next requests: lost on the way, or taken by the server. */
let lost = 0;
/** Lets a test end each run it did not write by hand. */
let answersAtOnce = false;
let runs: RunAgentInput[] = [];
let stored: Stored[] = [];
let live: Live | null = null;
let connects = 0;
/** The last run the server finished, by the id this browser gave it: the replay names it. */
let ended = "past";
/** The error the server answers with, by route, instead of what was asked. */
let refuses: { connect?: number; messages?: number; run?: number } = {};
/** What `connect` replays of the finished runs, when it is not the whole stored thread. */
let replayed: Stored[] | null = null;
/** The server's queue, or null when this deployment has none. */
let queue: Waiting[] | null = null;

const bytes = (event: unknown) =>
  new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
const answerId = (input: RunAgentInput) => `reply-${input.runId}`;

function stream(events: unknown[], follow: Live | null) {
  return new NativeResponse(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const event of events) controller.enqueue(bytes(event));
        if (follow) follow.watchers.add(controller);
        else controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** The server says one more thing in the run going, to whoever still listens. */
function emit(event: unknown) {
  live?.events.push(event);
  for (const watcher of live?.watchers ?? []) watcher.enqueue(bytes(event));
}

function says(delta: string) {
  if (!live) throw new Error("No run is going");
  emit({
    type: "TEXT_MESSAGE_CONTENT",
    messageId: answerId(live.input),
    delta,
  });
}

/** The run ends on the server, and only then is it in the thread's stored messages. */
function finish({ message, last }: { message?: Stored; last?: unknown } = {}) {
  const run = live;
  if (!run) throw new Error("No run is going");
  const messageId = answerId(run.input);
  const content = run.events
    .flatMap((event) => {
      const { type, delta } = event as { type: string; delta?: string };
      return type === "TEXT_MESSAGE_CONTENT" ? [delta] : [];
    })
    .join("");
  emit({ type: "TEXT_MESSAGE_END", messageId });
  ended = run.input.runId;
  stored = [
    ...(run.input.messages as Stored[]),
    message ?? { id: messageId, role: "assistant", content },
  ];
  emit(
    last ?? {
      type: "RUN_FINISHED",
      threadId: run.input.threadId,
      runId: run.input.runId,
    },
  );
  for (const watcher of run.watchers) watcher.close();
  live = null;
}

function run(input: RunAgentInput): Response {
  if (lost > 0) {
    lost--;
    throw new TypeError("Failed to fetch");
  }
  runs.push(input);
  live = { input, events: [], watchers: new Set() };
  live.events.push(
    {
      type: "RUN_STARTED",
      threadId: input.threadId,
      runId: input.runId,
      input,
    },
    {
      type: "TEXT_MESSAGE_START",
      messageId: answerId(input),
      role: "assistant",
    },
  );
  const response = stream([...live.events], live);
  if (answersAtOnce) {
    says(`Answer ${runs.length}.`);
    finish();
  }
  return response;
}

/** Every connection open now breaks, and no other passes until {@link restore}. */
function sever() {
  linked = false;
  for (const watcher of live?.watchers ?? [])
    watcher.error(new TypeError("network error"));
  live?.watchers.clear();
}
function restore() {
  linked = true;
}

/** The server's queue, as `file-d-attente.ts` keeps it: a line given back loses the id it went under. */
async function queueAnswers(route: string | undefined, request: () => Request) {
  const lines = queue ?? [];
  const wire = ({ id, text }: Waiting) => ({
    id,
    text,
    commandIds: [],
    attachments: [],
    state: "pending",
    createdAt: "2026-12-15T00:00:00.000Z",
  });
  if (route === "/claim") {
    const waiting = lines.filter((line) => line.taken === null);
    if (live || waiting.length === 0)
      return NativeResponse.json({ claimed: null });
    const messageId = crypto.randomUUID();
    for (const line of waiting) line.taken = messageId;
    return NativeResponse.json({
      claimed: { messageId, messages: waiting.map(wire) },
    });
  }
  if (route === "/release" || route === "/settle") {
    const { messageId } = (await request().json()) as { messageId: string };
    const known = [...stored, ...((live?.input.messages ?? []) as Stored[])];
    // In the thread, or said gone by the tab: its line goes. Otherwise it waits again, without the id.
    if (route === "/settle" || known.some(({ id }) => id === messageId))
      queue = lines.filter((line) => line.taken !== messageId);
    else
      for (const line of lines) if (line.taken === messageId) line.taken = null;
    return new NativeResponse(null, { status: 204 });
  }
  if (route) return new NativeResponse(null, { status: 204 });
  if (request().method === "POST") {
    const { text } = (await request().json()) as { text: string };
    const line = { id: crypto.randomUUID(), text, taken: null };
    lines.push(line);
    return NativeResponse.json({ message: wire(line) }, { status: 201 });
  }
  return NativeResponse.json({
    messages: lines.filter((line) => line.taken === null).map(wire),
    working: false,
  });
}

/** The network drops or comes back, as the browser says so. */
function network(online: boolean) {
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}

beforeAll(() => {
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
      if (!linked) throw new TypeError("Failed to fetch");
      if (url.pathname === "/api/agents")
        return NativeResponse.json({ agents: [] });
      if (url.pathname === "/api/plugins/for/coupure-bot")
        return NativeResponse.json({ skills: [], tools: [] });
      if (url.pathname === "/api/agents/coupure-bot")
        return NativeResponse.json({
          agent: { id: "coupure-bot", visibility: "public", canManage: true },
        });
      if (url.pathname === "/api/components/for-agent/coupure-bot")
        return NativeResponse.json({ components: [] });
      if (url.pathname === "/api/admin/enterprise/me")
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: {
            "coupure-bot": { description: "Fixture", capabilities: {} },
          },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect")) {
        connects++;
        if (refuses.connect)
          return NativeResponse.json({}, { status: refuses.connect });
        const past = stored.length
          ? [
              {
                type: "RUN_STARTED",
                threadId: channel.threadId,
                runId: ended,
                input: { messages: [] },
              },
              { type: "MESSAGES_SNAPSHOT", messages: replayed ?? stored },
              {
                type: "RUN_FINISHED",
                threadId: channel.threadId,
                runId: ended,
              },
            ]
          : [];
        return stream([...past, ...(live?.events ?? [])], live);
      }
      if (url.pathname.endsWith("/run") && refuses.run)
        return NativeResponse.json(
          { error: "The conversation couldn't be read." },
          { status: refuses.run },
        );
      if (url.pathname.endsWith("/run"))
        return run(RunAgentInputSchema.parse(await request().json()));
      const queued = /\/queue(\/\w+)?$/.exec(url.pathname);
      if (queued && queue) return queueAnswers(queued[1], request);
      if (/\/api\/channels\/[^/]+\/(activity|busy)$/.test(url.pathname))
        return new NativeResponse(null, { status: 204 });
      if (url.pathname === "/api/voice/sessions")
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname))
        return refuses.messages
          ? NativeResponse.json({}, { status: refuses.messages })
          : NativeResponse.json({ messages: stored });
      return NativeResponse.json({}, { status: 404 });
    },
    {
      preconnect() {
        throw new Error("Unexpected fixture preconnect");
      },
    },
  );
  console.warn = () => undefined;
});
afterEach(async () => {
  cleanup();
  for (const watcher of live?.watchers ?? []) watcher.close();
  live = null;
  network(true);
  // TanStack Query may have stopped listening when the offline turn ended: it is told directly.
  onlineManager.setOnline(true);
  linked = true;
  await settleReactWork();
  forgetOfflineOutbox();
  queryClient.clear();
  lost = 0;
  answersAtOnce = false;
  runs = [];
  stored = [];
  connects = 0;
  ended = "past";
  refuses = {};
  replayed = null;
  queue = null;
  setLocale("en");
});
afterAll(async () => {
  await settleReactWork();
  console.warn = originalWarn;
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function open() {
  queryClient.setQueryData<InfiniteData<ChannelPage>>(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            ...channel,
            summary: null,
            lastMessage: null,
            lastMessageAgentId: null,
            createdAt: "2026-12-15T00:00:00.000Z",
            pinned: false,
            lastReadAt: null,
          },
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ChannelChat channel={channel} runtimeAgentId="coupure-bot" />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
type View = ReturnType<typeof open>;

const box = (view: View) => view.getByRole("textbox", { name: "Message" });
const words = (view: View) => (box(view).textContent ?? "").trim();
/** How many of the person's messages on screen say these words. */
const bubbles = (view: View, said: string) =>
  Array.from(view.container.querySelectorAll("[data-message-id]")).filter(
    (row) => row.textContent?.includes(said),
  ).length;
const requests = (input: RunAgentInput | undefined) =>
  (input?.messages ?? [])
    .filter((message) => message.role === "user")
    .map((message) => message.content);

async function send(view: View, text: string) {
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(await view.findByRole("textbox", { name: "Message" }), text);
  await user.click(view.getByRole("button", { name: "Send message" }));
  return user;
}

/** A request the server has begun to answer, its first words on screen, then the link breaks. */
async function cutPartWay(view: View, text = "Rédige la note") {
  const user = await send(view, text);
  await waitFor(() => expect(live).not.toBeNull());
  act(() => says("Voici le début"));
  await view.findByText("Voici le début");
  act(sever);
  await view.findByText(NOT_KNOWN_YET);
  return user;
}

test("cut part way, the request stays out of the box, and the answer finishes on screen without a reload", async () => {
  const view = open();
  const user = await cutPartWay(view);
  expect(words(view)).toBe("");
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
  // Leaving now could lose the request: the page asks first, as it does for words still in the box.
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);
  // Nothing says the Bot works, and nothing offers to stop it: nobody knows yet.
  expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull();

  // The server goes on meanwhile. Its stored thread does not have the request until the run ends.
  says(", la suite");
  expect(stored).toEqual([]);
  act(restore);
  await view.findByText(FOLLOWING, {}, LONG);
  await view.findByText("Voici le début, la suite", {}, LONG);
  expect(view.getByRole("button", { name: "Stop the Bot" })).toBeTruthy();
  await user.type(box(view), "{Enter}");

  act(() => says(" et la fin."));
  await view.findByText("Voici le début, la suite et la fin.");
  act(() => finish());
  await waitFor(() => expect(view.queryByText(FOLLOWING)).toBeNull(), LONG);
  expect(view.getByText("Voici le début, la suite et la fin.")).toBeTruthy();
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
  expect(words(view)).toBe("");
  expect(bubbles(view, "Rédige la note")).toBe(1);
  expect(runs).toHaveLength(1);
}, 20_000);

test("an answer finished during the cut is on screen once the server answers", async () => {
  const view = open();
  await cutPartWay(view);
  says(" et la fin.");
  finish();
  act(restore);
  await view.findByText("Voici le début et la fin.", {}, LONG);
  await waitFor(() => expect(view.queryByText(NOT_KNOWN_YET)).toBeNull());
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
  expect(words(view)).toBe("");
  expect(runs).toHaveLength(1);
}, 20_000);

test("what the person writes during the cut stays as they wrote it, and goes on its own", async () => {
  const view = open();
  const user = await cutPartWay(view);
  await user.type(box(view), "Ajoute le budget");
  act(restore);
  await view.findByText(FOLLOWING, {}, LONG);
  expect(words(view)).toBe("Ajoute le budget");
  answersAtOnce = true;
  act(() => finish());
  await waitFor(() => expect(view.queryByText(FOLLOWING)).toBeNull(), LONG);
  await user.click(view.getByRole("button", { name: "Send message" }));
  await view.findByText("Answer 2.", {}, LONG);
  expect(requests(runs[1])).toEqual(["Rédige la note", "Ajoute le budget"]);
}, 20_000);

test("a request that never arrived comes back to the box, and is in the thread once when it goes again", async () => {
  lost = 1;
  const view = open();
  const user = await send(view, "Rédige la note");
  await view.findByText(NOT_KNOWN_YET);
  expect(words(view)).toBe("");
  const stopped = await view.findByTestId("transcript-stopped", {}, LONG);
  expect(stopped.textContent).toMatch(NOT_RECEIVED);
  await waitFor(() => expect(words(view)).toBe("Rédige la note"));
  expect(runs).toHaveLength(0);

  answersAtOnce = true;
  await user.click(view.getByRole("button", { name: "Send message" }));
  await view.findByText("Answer 1.");
  expect(requests(runs[0])).toEqual(["Rédige la note"]);
  expect(bubbles(view, "Rédige la note")).toBe(1);
}, 20_000);

test("the request is known by its id: the same words sent before do not stand for it", async () => {
  stored = [
    { id: "earlier", role: "user", content: "ok" },
    { id: "earlier-reply", role: "assistant", content: "C'est noté." },
  ];
  lost = 1;
  const view = open();
  await view.findByText("C'est noté.");
  await send(view, "ok");
  const stopped = await view.findByTestId("transcript-stopped", {}, LONG);
  expect(stopped.textContent).toMatch(NOT_RECEIVED);
  await waitFor(() => expect(words(view)).toBe("ok"));
}, 20_000);

test("a request the server had only just received is not said lost", async () => {
  lost = 1;
  const view = open();
  await send(view, "Rédige la note");
  await waitFor(() => expect(connects).toBeGreaterThan(1), LONG);
  // The run starts after the first look: the server was still preparing it.
  const messages = [
    { id: sentId(view, "Rédige la note"), role: "user", content: "x" },
  ];
  run({
    threadId: channel.threadId,
    runId: "late",
    messages,
  } as unknown as RunAgentInput);
  await view.findByText(FOLLOWING, {}, LONG);
  expect(words(view)).toBe("");
  act(() => {
    says("Voici la note.");
    finish();
  });
  await view.findByText("Voici la note.");
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
}, 20_000);

test("a server that stopped and kept nothing says what was started may be done", async () => {
  const view = open();
  await cutPartWay(view);
  live = null;
  act(restore);
  const stopped = await view.findByTestId("transcript-stopped", {}, LONG);
  expect(stopped.textContent).toMatch(NOT_KEPT);
  await waitFor(() => expect(words(view)).toBe("Rédige la note"));

  // Sent again, it takes the place of the one the server lost, and of the start of its answer.
  answersAtOnce = true;
  act(() => view.getByRole("button", { name: "Send message" }).click());
  await view.findByText("Answer 2.", {}, LONG);
  expect(requests(runs[1])).toEqual(["Rédige la note"]);
  expect(view.queryByText("Voici le début")).toBeNull();
}, 20_000);

test("a request the server lost after the Bot acted keeps what it did in front of the Bot", async () => {
  const view = open();
  await send(view, "Rédige la note");
  await waitFor(() => expect(live).not.toBeNull());
  act(() => {
    const call = { toolCallId: "call-1", parentMessageId: "step" };
    emit({
      type: "TOOL_CALL_START",
      ...call,
      toolCallName: "write_row",
    });
    emit({ type: "TOOL_CALL_ARGS", toolCallId: "call-1", delta: "{}" });
    emit({ type: "TOOL_CALL_END", toolCallId: "call-1" });
    says("C'est écrit.");
  });
  await view.findByText("C'est écrit.");
  act(sever);
  live = null;
  act(restore);
  await view.findByTestId("transcript-stopped", {}, LONG);
  await waitFor(() => expect(words(view)).toBe("Rédige la note"));
  answersAtOnce = true;
  act(() => view.getByRole("button", { name: "Send message" }).click());
  await waitFor(() => expect(runs).toHaveLength(2), LONG);
  expect(JSON.stringify(runs[1]?.messages)).toContain("write_row");
}, 20_000);

test("a server that kept the request and says itself the answer was interrupted is not contradicted", async () => {
  const view = open();
  await cutPartWay(view);
  // What a restart leaves with #2012: the request, and the Bot's own notice behind it, in the stored
  // thread alone. The run that was going left nothing to replay.
  replayed = [];
  stored = [
    ...((live as unknown as Live).input.messages as Stored[]),
    {
      id: "tour-coupe:1",
      role: "assistant",
      content: "Ma réponse a été interrompue par un arrêt du serveur.",
    },
  ];
  live = null;
  act(restore);
  await view.findByText(
    "Ma réponse a été interrompue par un arrêt du serveur.",
    {},
    LONG,
  );
  await waitFor(() => expect(view.queryByText(NOT_KNOWN_YET)).toBeNull());
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
  expect(words(view)).toBe("");
}, 20_000);

test("a run that failed on the server during the cut says why, and the request is not sent back to the box", async () => {
  const view = open();
  await cutPartWay(view);
  act(restore);
  await view.findByText(FOLLOWING, {}, LONG);
  act(() => finish({ last: { type: "RUN_ERROR", message: "Budget épuisé." } }));
  const stopped = await view.findByTestId("transcript-stopped", {}, LONG);
  expect(stopped.textContent).toBe("Budget épuisé.");
  expect(words(view)).toBe("");
}, 20_000);

test("a step nobody took during the cut is said, rather than left in silence", async () => {
  const view = open();
  await cutPartWay(view);
  finish({
    message: {
      id: "step",
      role: "assistant",
      toolCalls: [
        {
          id: "call-1",
          type: "function",
          function: { name: "browser_click", arguments: "{}" },
        },
      ],
    } as unknown as Stored,
  });
  act(restore);
  const stopped = await view.findByTestId("transcript-stopped", {}, LONG);
  expect(stopped.textContent).toMatch(PART_MISSING);
  expect(words(view)).toBe("");
}, 20_000);

for (const [how, end] of [
  [
    "breaks",
    (watcher: ReadableStreamDefaultController<Uint8Array>) =>
      watcher.error(new TypeError("network error")),
  ],
  [
    "is closed before the run ends",
    (watcher: ReadableStreamDefaultController<Uint8Array>) => watcher.close(),
  ],
] as const)
  test(`the answer is followed again when the link ${how} a second time`, async () => {
    const view = open();
    await cutPartWay(view);
    act(restore);
    await view.findByText(FOLLOWING, {}, LONG);
    const before = connects;
    act(() => {
      for (const watcher of live?.watchers ?? []) end(watcher);
      live?.watchers.clear();
    });
    says(" et la fin.");
    await waitFor(() => expect(connects).toBeGreaterThan(before), LONG);
    await view.findByText("Voici le début et la fin.", {}, LONG);
    expect(view.queryByTestId("transcript-stopped")).toBeNull();
    act(() => finish());
    await waitFor(() => expect(view.queryByText(FOLLOWING)).toBeNull(), LONG);
    expect(view.queryByTestId("transcript-stopped")).toBeNull();
    expect(words(view)).toBe("");
    expect(runs).toHaveLength(1);
  }, 20_000);

test("a request seen in the run going is received, even when the stored thread is late to show it", async () => {
  const view = open();
  await cutPartWay(view);
  act(restore);
  await view.findByText(FOLLOWING, {}, LONG);
  act(() => {
    finish();
    stored = [];
  });
  const stopped = await view.findByTestId("transcript-stopped", {}, LONG);
  expect(stopped.textContent).toMatch(PART_MISSING);
  expect(words(view)).toBe("");
}, 20_000);

test("Retry cut part way does not bring back the answer it replaces while the new one is written", async () => {
  stored = [
    { id: "asked", role: "user", content: "Rédige la note" },
    { id: "old-reply", role: "assistant", content: "Ancienne note." },
  ];
  const view = open();
  await view.findByText("Ancienne note.");
  const again = await view.findByRole("button", { name: "Retry" });
  act(() => again.click());
  await waitFor(() => expect(live).not.toBeNull());
  act(() => says("Nouvelle note"));
  await view.findByText("Nouvelle note");
  act(sever);
  act(restore);
  await view.findByText(FOLLOWING, {}, LONG);
  act(() => says(" entière."));
  await settleReactWork();
  expect(view.queryByText("Ancienne note.")).toBeNull();
  act(() => finish());
  await view.findByText("Nouvelle note entière.", {}, LONG);
  expect(view.queryByText("Ancienne note.")).toBeNull();
  expect(runs).toHaveLength(1);
}, 20_000);

/** A finished answer on screen, its request asked again. */
async function retryAnswered(view: View) {
  await view.findByText("Ancienne note.");
  const again = await view.findByRole("button", { name: "Retry" });
  act(() => again.click());
}
const ANSWERED: Stored[] = [
  { id: "asked", role: "user", content: "Rédige la note" },
  { id: "old-reply", role: "assistant", content: "Ancienne note." },
];

test("a Retry lost on its way says so, brings the old answer back, and can be tried again", async () => {
  stored = [...ANSWERED];
  const view = open();
  await view.findByText("Ancienne note.");
  lost = 1;
  await retryAnswered(view);
  const stopped = await view.findByTestId("transcript-stopped", {}, LONG);
  expect(stopped.textContent).toMatch(/^Your retry didn't reach the server/);
  await view.findByText("Ancienne note.");
  expect(words(view)).toBe("");
  expect(runs).toHaveLength(0);

  answersAtOnce = true;
  act(() => view.getByRole("button", { name: "Retry" }).click());
  await view.findByText("Answer 1.", {}, LONG);
  expect(view.queryByText("Ancienne note.")).toBeNull();
  expect(requests(runs[0])).toEqual(["Rédige la note"]);
}, 20_000);

test("a Retry whose answer finished during the cut shows the new answer alone", async () => {
  stored = [...ANSWERED];
  const view = open();
  await retryAnswered(view);
  await waitFor(() => expect(live).not.toBeNull());
  act(sever);
  says("Nouvelle note.");
  finish();
  act(restore);
  await view.findByText("Nouvelle note.", {}, LONG);
  await waitFor(() => expect(view.queryByText(NOT_KNOWN_YET)).toBeNull(), LONG);
  expect(view.queryByText("Ancienne note.")).toBeNull();
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
  expect(runs).toHaveLength(1);
}, 20_000);

test("a Retry the server lost by stopping says what was started may be done", async () => {
  stored = [...ANSWERED];
  const view = open();
  await retryAnswered(view);
  await waitFor(() => expect(live).not.toBeNull());
  act(() => says("Nouvelle"));
  await view.findByText("Nouvelle");
  act(sever);
  live = null;
  act(restore);
  const stopped = await view.findByTestId("transcript-stopped", {}, LONG);
  expect(stopped.textContent).toMatch(/^The server didn't keep the new answer/);
  await view.findByText("Ancienne note.");
  expect(view.queryByText("Nouvelle")).toBeNull();
  expect(words(view)).toBe("");
}, 20_000);

for (const status of [404, 500])
  test(`a server that keeps answering ${status} ends the check, and frees the conversation`, async () => {
    const view = open();
    const user = await cutPartWay(view);
    refuses = { connect: status };
    act(restore);
    const stopped = await view.findByTestId("transcript-stopped", {}, LONG);
    expect(stopped.textContent).toMatch(
      /^Couldn't check whether your message arrived\. It may have\. Copy it/,
    );
    // Its words are on screen, and not in the box, from where Enter would send them a second time.
    expect(words(view)).toBe("");
    expect(bubbles(view, "Rédige la note")).toBe(1);

    // The next message goes, and carries the request under its own id: never twice in the thread.
    const first = sentId(view, "Rédige la note");
    live = null;
    answersAtOnce = true;
    await user.type(box(view), "Ajoute le budget");
    await user.click(view.getByRole("button", { name: "Send message" }));
    await view.findByText("Answer 2.", {}, LONG);
    expect(requests(runs[1])).toEqual(["Rédige la note", "Ajoute le budget"]);
    expect(runs[1]?.messages[0]?.id).toBe(first);
  }, 20_000);

/** A message written during a turn, taken from the server's queue once the turn is over. */
async function queuedBehindATurn(view: View) {
  const user = await send(view, "Rédige la note");
  await waitFor(() => expect(live).not.toBeNull());
  act(() => says("Voici la note."));
  await view.findByText("Voici la note.");
  await user.type(box(view), "Ajoute le budget{Enter}");
  await waitFor(() => expect(queue).toHaveLength(1));
  return user;
}
const CHECK_GIVEN_UP = /^Couldn't check whether your message arrived/;

test("a queued message that never arrived is in the thread once when it goes again, the check given up", async () => {
  queue = [];
  const view = open();
  const user = await queuedBehindATurn(view);
  lost = 1;
  refuses = { connect: 404 };
  act(() => finish());
  const stopped = await view.findByTestId("transcript-stopped", {}, LONG);
  expect(stopped.textContent).toMatch(CHECK_GIVEN_UP);
  await waitFor(() => expect(queue?.[0]?.taken).toBeNull());
  expect(runs).toHaveLength(1);

  answersAtOnce = true;
  await user.type(box(view), "Et le planning{Enter}");
  await view.findByText("Answer 2.", {}, LONG);
  expect(requests(runs[1])).toEqual([
    "Rédige la note",
    "Ajoute le budget\nEt le planning",
  ]);
  expect(bubbles(view, "Ajoute le budget")).toBe(1);
}, 20_000);

test("a queued message that did arrive is neither lost nor sent again, the check given up", async () => {
  queue = [];
  const view = open();
  const user = await queuedBehindATurn(view);
  act(() => finish());
  await waitFor(() => expect(runs).toHaveLength(2), LONG);
  // The link breaks in the middle of a step: this screen holds half of its arguments.
  act(() => {
    emit({
      type: "TOOL_CALL_START",
      toolCallId: "call-1",
      parentMessageId: "step",
      toolCallName: "write_row",
    });
    emit({ type: "TOOL_CALL_ARGS", toolCallId: "call-1", delta: '{"row":' });
  });
  await settleReactWork();
  refuses = { connect: 404 };
  act(sever);
  act(restore);
  const stopped = await view.findByTestId("transcript-stopped", {}, LONG);
  expect(stopped.textContent).toMatch(CHECK_GIVEN_UP);
  await waitFor(() => expect(queue).toEqual([]));
  says("Budget ajouté.");
  finish();
  stored.splice(
    -1,
    0,
    {
      id: "step",
      role: "assistant",
      toolCalls: [
        {
          id: "call-1",
          type: "function",
          function: { name: "write_row", arguments: '{"row":7}' },
        },
      ],
    },
    { id: "step-result", role: "tool", toolCallId: "call-1", content: "ok" },
  );

  answersAtOnce = true;
  await user.type(box(view), "Et le planning{Enter}");
  await view.findByText("Answer 3.", {}, LONG);
  // The Bot is given the request and its answer, and the request once.
  expect(requests(runs[2])).toEqual([
    "Rédige la note",
    "Ajoute le budget",
    "Et le planning",
  ]);
  const given = JSON.stringify(runs[2]?.messages);
  expect(given).toContain("Budget ajouté.");
  expect(given).toContain(JSON.stringify('{"row":7}'));
  expect(bubbles(view, "Ajoute le budget")).toBe(1);
}, 20_000);

test("a queued message the server refused before its turn is in the thread once when it goes again", async () => {
  queue = [];
  const view = open();
  const user = await queuedBehindATurn(view);
  refuses = { run: 503 };
  act(() => finish());
  await view.findByTestId("transcript-stopped", {}, LONG);
  await waitFor(() => expect(queue?.[0]?.taken).toBeNull());
  refuses = {};
  answersAtOnce = true;
  await user.type(box(view), "Et le planning{Enter}");
  await view.findByText("Answer 2.", {}, LONG);
  expect(requests(runs[1])).toEqual([
    "Rédige la note",
    "Ajoute le budget\nEt le planning",
  ]);
}, 20_000);

test("a whole answer followed on screen needs no reading of the thread, which the server refuses", async () => {
  const view = open();
  await cutPartWay(view);
  refuses = { messages: 500 };
  act(restore);
  await view.findByText(FOLLOWING, {}, LONG);
  act(() => {
    says(" et la fin.");
    finish();
  });
  await waitFor(
    () =>
      expect(
        view.queryByText(/^(The connection was|Your message did)/),
      ).toBeNull(),
    LONG,
  );
  expect(view.getByText("Voici le début et la fin.")).toBeTruthy();
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
}, 20_000);

test("a restart has about three minutes, a lasting error a few answers", () => {
  const restart = refusals();
  // Asked every 3 seconds, an ordinary update of two minutes answers 502 or 503 forty times.
  for (let asked = 0; asked < 40; asked++) restart.add(asked % 2 ? 502 : 503);
  expect(restart.tooMany()).toBe(false);
  for (let asked = 40; asked < MAX_AWAY; asked++) restart.add(503);
  expect(restart.tooMany()).toBe(true);
  restart.clear();
  expect(restart.tooMany()).toBe(false);

  const gone = refusals();
  for (let asked = 1; asked < MAX_REFUSED; asked++) gone.add(404);
  expect(gone.tooMany()).toBe(false);
  gone.add(500);
  expect(gone.tooMany()).toBe(true);
});

test("offline, nothing is asked or claimed until the network is back", async () => {
  const view = open();
  await cutPartWay(view);
  const asked = connects;
  act(() => network(false));
  act(restore);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect(connects).toBe(asked);
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
  expect(words(view)).toBe("");
  act(() => network(true));
  await view.findByText(FOLLOWING, {}, LONG);
  act(() => finish());
  await waitFor(() => expect(view.queryByText(FOLLOWING)).toBeNull(), LONG);
  expect(runs).toHaveLength(1);
}, 20_000);

/** The id a message on screen went out under. */
function sentId(view: View, said: string) {
  const row = Array.from(
    view.container.querySelectorAll("[data-message-id]"),
  ).find((element) => element.textContent?.includes(said));
  const id = row?.getAttribute("data-message-id");
  if (!id) throw new Error("The message is not on screen");
  return id;
}
