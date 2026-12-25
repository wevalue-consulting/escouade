// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { onlineManager, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import { forgetOfflineOutbox } from "@/components/channels/composer/offline-outbox";
import { keepTurnAlive } from "@/lib/channels/mutations";
import {
  type AgentChannel,
  channelQueueQueryOptions,
} from "@/lib/channels/queries";
import { rememberHandoff } from "@/lib/computers/handoff";
import { setLocale } from "@/lib/i18n";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#2118) : une liaison qui meurt sans se fermer, pendant une réponse.
 *
 * Le serveur est joué à la frontière HTTP. {@link die} fait ce que fait une mise en veille : le flux
 * ouvert reste ouvert et ne dit plus jamais rien, pendant que le serveur finit la réponse. Le temps
 * est avancé d'un coup par {@link later}, comme au réveil.
 */

const NativeResponse = globalThis.Response;
const channel: AgentChannel = {
  id: "morte-channel",
  name: "Morte",
  agentIds: ["morte-bot"],
  threadId: "morte-thread",
  active: true,
  lastMessageAt: "2026-12-15T00:00:00.000Z",
};
const LONG = { timeout: 10_000 };
const STOP = { name: "Stop the Bot" };
/** Tout ce que #2117 et #2118 savent dire d'une liaison. */
const ANY_NOTICE =
  /connection was cut|isn't confirmed|message did arrive|didn't reach the server|couldn't be reached|didn't come through|Couldn't check/;
const NOT_CONFIRMED = /^The server couldn't be reached, so the stop isn't/;
const NOT_HEARD = /^The stop isn't confirmed yet,/;
const NOT_RECEIVED = /^Your message didn't reach the server before the stop\./;

type Stored = Record<string, unknown> & { id: string; role: string };
type Watcher = ReadableStreamDefaultController<Uint8Array>;
type Live = { input: RunAgentInput; events: unknown[]; watchers: Set<Watcher> };

const realNow = Date.now;
let originalFetch: typeof fetch;
const originalWarn = console.warn;
let ahead = 0;
let linked = true;
/** Le prochain envoi se perd : il n'atteint pas le serveur, et personne ne le dit. */
let swallowed = 0;
/** Le serveur prépare le tour : il ne l'a pas lancé, et n'a rien répondu. Rendu par {@link prepared}. */
let preparing = false;
let waitingToBegin: (() => void)[] = [];
let runs: RunAgentInput[] = [];
let stored: Stored[] = [];
let live: Live | null = null;
let connects = 0;
/** Le serveur prend son temps pour finir le tour qu'on lui dit d'arrêter. */
let endsLater = false;
let stops: { runId?: string }[] = [];
let ended = "past";
let opened: Watcher[] = [];
/** Le battement et la lecture de la file partent sur une liaison morte : seul leur délai les rend. */
let unanswered = false;

const bytes = (event: unknown) =>
  new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
const answerId = (input: RunAgentInput) => `reply-${input.runId}`;

function stream(events: unknown[], follow: Live | null) {
  let watcher: Watcher | undefined;
  return new NativeResponse(
    new ReadableStream<Uint8Array>({
      start(controller) {
        watcher = controller;
        for (const event of events) controller.enqueue(bytes(event));
        if (!follow) return controller.close();
        follow.watchers.add(controller);
        opened.push(controller);
      },
      // Le navigateur a lâché ce flux.
      cancel() {
        if (watcher) follow?.watchers.delete(watcher);
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function tell(chunk: Uint8Array) {
  for (const watcher of live?.watchers ?? [])
    try {
      watcher.enqueue(chunk);
    } catch {
      // Lâchée par le navigateur.
      live?.watchers.delete(watcher);
    }
}
function emit(event: unknown) {
  live?.events.push(event);
  tell(bytes(event));
}
function says(delta: string) {
  if (!live) throw new Error("No run is going");
  emit({
    type: "TEXT_MESSAGE_CONTENT",
    messageId: answerId(live.input),
    delta,
  });
}
function finish(outcome?: unknown) {
  const run = live;
  if (!run) throw new Error("No run is going");
  const { threadId, runId } = run.input;
  const messageId = answerId(run.input);
  const content = run.events
    .map((event) => (event as { delta?: string }).delta ?? "")
    .join("");
  emit({ type: "TEXT_MESSAGE_END", messageId });
  ended = runId;
  stored = [
    ...(run.input.messages as Stored[]),
    { id: messageId, role: "assistant", content },
  ];
  emit({
    type: "RUN_FINISHED",
    threadId,
    runId,
    ...(outcome ? { outcome } : {}),
  });
  for (const watcher of run.watchers)
    try {
      watcher.close();
    } catch {
      // Lâchée par le navigateur.
    }
  live = null;
}

function begin(input: RunAgentInput): Response {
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
  return stream([...live.events], live);
}

/** Les liaisons ouvertes meurent : plus rien n'en vient, et rien ne le dit. Les nouvelles passent. */
function die() {
  live?.watchers.clear();
}
/** Les tours préparés commencent. */
function prepared() {
  preparing = false;
  for (const starts of waitingToBegin.splice(0)) starts();
}
/** Le temps passe d'un coup, et la page revient sous les yeux de la personne. */
function later(seconds: number) {
  ahead += seconds * 1000;
  document.dispatchEvent(new Event("visibilitychange"));
}
function network(online: boolean) {
  linked = online;
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}
const pause = (ms: number) =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  Date.now = () => realNow() + ahead;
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
      const path = url.pathname;
      if (!linked) throw new TypeError("Failed to fetch");
      if (path === "/api/agents") return NativeResponse.json({ agents: [] });
      if (path === "/api/plugins/for/morte-bot")
        return NativeResponse.json({ skills: [], tools: [] });
      if (path === "/api/agents/morte-bot")
        return NativeResponse.json({
          agent: { id: "morte-bot", visibility: "public", canManage: true },
        });
      if (path === "/api/components/for-agent/morte-bot")
        return NativeResponse.json({ components: [] });
      if (path === "/api/admin/enterprise/me")
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (path.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { "morte-bot": { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (path.endsWith("/connect")) {
        connects++;
        const { threadId } = channel;
        const past = stored.length
          ? [
              {
                type: "RUN_STARTED",
                threadId,
                runId: ended,
                input: { messages: [] },
              },
              { type: "MESSAGES_SNAPSHOT", messages: stored },
              { type: "RUN_FINISHED", threadId, runId: ended },
            ]
          : [];
        return stream([...past, ...(live?.events ?? [])], live);
      }
      if (path.endsWith("/run")) {
        if (swallowed > 0) {
          swallowed--;
          return new Promise<Response>(() => undefined);
        }
        const input = RunAgentInputSchema.parse(await request().json());
        // La requête lâchée par le navigateur n'y change rien : le serveur lance le tour quand même.
        if (preparing)
          return new Promise<Response>((resolve) => {
            waitingToBegin.push(() => resolve(begin(input)));
          });
        return begin(input);
      }
      if (path.includes("/stop/")) {
        const body = await request().text();
        const asked = (body ? JSON.parse(body) : {}) as { runId?: string };
        stops.push(asked);
        const going =
          live !== null && (!asked.runId || asked.runId === live.input.runId);
        if (going && !endsLater) finish({ type: "cancelled" });
        return NativeResponse.json({ stopped: going });
      }
      if (unanswered && /\/(alive|queue)$/.test(path))
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          );
        });
      if (/\/api\/channels\/[^/]+\/(activity|busy)$/.test(path))
        return new NativeResponse(null, { status: 204 });
      // Le poste d'une tâche en pause : la personne a rendu la main.
      if (path.includes("/control"))
        return NativeResponse.json({
          holder: "bot",
          requested: false,
          request: { id: "handoff", status: "completed" },
        });
      if (path.endsWith("/snapshot"))
        return NativeResponse.json({ ok: true, snapshot: "La page" });
      if (path === "/api/voice/sessions")
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (/\/threads\/[^/]+\/messages$/.test(path))
        return NativeResponse.json({ messages: stored });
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
  for (const watcher of opened)
    try {
      watcher.close();
    } catch {
      // Déjà finie.
    }
  live = null;
  network(true);
  onlineManager.setOnline(true);
  await settleReactWork();
  forgetOfflineOutbox();
  sessionStorage.clear();
  queryClient.clear();
  ahead = 0;
  swallowed = 0;
  preparing = false;
  waitingToBegin = [];
  runs = [];
  stored = [];
  connects = 0;
  stops = [];
  endsLater = false;
  ended = "past";
  opened = [];
  unanswered = false;
  setLocale("en");
});
afterAll(async () => {
  await settleReactWork();
  Date.now = realNow;
  console.warn = originalWarn;
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function open(computerId?: string) {
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <ChannelChat
          channel={channel}
          runtimeAgentId="morte-bot"
          computerId={computerId}
        />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
type View = ReturnType<typeof open>;

const box = (view: View) => view.getByRole("textbox", { name: "Message" });
const words = (view: View) => (box(view).textContent ?? "").trim();
const working = (view: View) => view.queryByRole("button", STOP) !== null;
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
async function answering(view: View) {
  const user = await send(view, "Rédige la note");
  await waitFor(() => expect(live).not.toBeNull());
  act(() => says("Voici le début"));
  await view.findByText("Voici le début");
  return user;
}

/** Regarde tout ce que l'écran dit, à chaque changement, et pas seulement à la fin. */
function everSaid(view: View, what: RegExp) {
  let said = false;
  const look = () => {
    if (what.test(view.container.textContent ?? "")) said = true;
  };
  const observer = new MutationObserver(look);
  observer.observe(view.container, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  return () => {
    look();
    observer.disconnect();
    return said;
  };
}

test("after a sleep that killed the line, an answer finished meanwhile shows whole and the conversation is free", async () => {
  const view = open();
  await answering(view);
  const said = everSaid(view, ANY_NOTICE);
  act(die);
  says(" et la fin.");
  finish();
  act(() => later(20 * 60));
  await view.findByText("Voici le début et la fin.", {}, LONG);
  await waitFor(() => expect(working(view)).toBe(false), LONG);
  expect(said()).toBe(false);
  expect(bubbles(view, "Rédige la note")).toBe(1);
  expect(words(view)).toBe("");
  expect(runs).toHaveLength(1);
  expect(stops).toEqual([]);

  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(box(view), "Ajoute le budget");
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(runs).toHaveLength(2), LONG);
  expect(requests(runs[1])).toEqual(["Rédige la note", "Ajoute le budget"]);
  act(() => finish());
}, 20_000);

test("a turn still going after the line died is followed to its end, and can be stopped", async () => {
  const view = open();
  const user = await answering(view);
  const said = everSaid(view, ANY_NOTICE);
  act(die);
  says(", la suite");
  // Au réveil, un seul battement manqué suffit à poser la question.
  act(() => later(25));
  await view.findByText("Voici le début, la suite", {}, LONG);
  await waitFor(() => expect(live?.watchers.size).toBe(1), LONG);
  act(() => says(" en direct"));
  await view.findByText("Voici le début, la suite en direct");
  expect(working(view)).toBe(true);
  await user.click(view.getByRole("button", STOP));
  await waitFor(() => expect(working(view)).toBe(false), LONG);
  expect(live).toBeNull();
  expect(said()).toBe(false);
  expect(runs).toHaveLength(1);
}, 20_000);

test("a Bot that says nothing for minutes keeps its line, its turn and its words", async () => {
  const view = open();
  await answering(view);
  const said = everSaid(view, ANY_NOTICE);
  const line = [...(live?.watchers ?? [])][0];
  const before = connects;
  for (let minutes = 0; minutes < 3; minutes++) {
    act(() => later(5 * 60));
    // Au-delà de ce qu'il faut pour dire morte une liaison qui l'est.
    await pause(3000);
    expect(working(view)).toBe(true);
    expect(view.getByText("Voici le début")).toBeTruthy();
  }
  // Le serveur a bien été interrogé : le silence seul n'a rien décidé.
  expect(connects).toBeGreaterThan(before);
  expect(stops).toEqual([]);
  if (line) expect(live?.watchers.has(line)).toBe(true);
  act(() => {
    says(" et la fin.");
    finish();
  });
  await view.findByText("Voici le début et la fin.");
  await waitFor(() => expect(working(view)).toBe(false));
  expect(said()).toBe(false);
  expect(runs).toHaveLength(1);
}, 30_000);

test("a line that beats is not even asked about", async () => {
  const view = open();
  await answering(view);
  const before = connects;
  for (let beats = 0; beats < 4; beats++) {
    ahead += 15_000;
    act(() => tell(new TextEncoder().encode(": keep-alive\n\n")));
    await pause(50);
    act(() => later(1));
    await pause(50);
  }
  expect(connects).toBe(before);
  act(() => finish());
  await waitFor(() => expect(working(view)).toBe(false));
}, 20_000);

test("Stop gives the conversation back on a dead line, and asks the server for that run", async () => {
  const view = open();
  const user = await answering(view);
  const run = live?.input.runId;
  act(die);
  says(" et ce qui suit");
  await user.click(view.getByRole("button", STOP));
  await waitFor(() => expect(working(view)).toBe(false), { timeout: 2500 });
  expect(live).toBeNull();
  expect(new Set(stops.map(({ runId }) => runId))).toEqual(new Set([run]));
  // Ce qu'il avait écrit avant l'arrêt revient à l'écran.
  await view.findByText("Voici le début et ce qui suit", {}, LONG);
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
  expect(runs).toHaveLength(1);
}, 20_000);

test("Stop on a live line leaves it to end by itself", async () => {
  const view = open();
  const user = await answering(view);
  await user.click(view.getByRole("button", STOP));
  await waitFor(() => expect(working(view)).toBe(false));
  await pause(2000);
  expect(stops).toHaveLength(1);
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
}, 20_000);

test("Stop on a line that still speaks waits for the server to end the turn", async () => {
  endsLater = true;
  const view = open();
  const user = await answering(view);
  await user.click(view.getByRole("button", STOP));
  await pause(300);
  act(() => tell(new TextEncoder().encode(": keep-alive\n\n")));
  await pause(2000);
  expect(working(view)).toBe(true);
  expect(stops).toHaveLength(1);
  act(() => finish({ type: "cancelled" }));
  await waitFor(() => expect(working(view)).toBe(false));
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
}, 20_000);

test("Stop without the server gives the conversation back, says the stop is not confirmed, and asks until it is", async () => {
  const view = open();
  const user = await answering(view);
  const run = live?.input.runId;
  act(() => {
    die();
    network(false);
  });
  await user.click(view.getByRole("button", STOP));
  const notice = await view.findByTestId("transcript-stopped", {}, LONG);
  expect(notice.textContent).toMatch(NOT_CONFIRMED);
  expect(working(view)).toBe(false);
  expect(live).not.toBeNull();
  expect(stops).toEqual([]);

  act(() => network(true));
  await waitFor(() => expect(live).toBeNull(), LONG);
  expect(stops).toEqual([{ runId: run }]);
  await waitFor(
    () => expect(view.queryByTestId("transcript-stopped")).toBeNull(),
    LONG,
  );
}, 20_000);

test("a request stopped before it ever reached the server says so, and goes once with the next message", async () => {
  swallowed = 1;
  const view = open();
  const user = await send(view, "Rédige la note");
  await user.click(await view.findByRole("button", STOP));
  const notice = await view.findByTestId("transcript-stopped", {}, LONG);
  // Il prépare peut-être le tour : rien n'est affirmé avant deux minutes.
  expect(notice.textContent).toMatch(NOT_HEARD);
  await pause(4000);
  expect(view.getByTestId("transcript-stopped").textContent).toMatch(NOT_HEARD);
  act(() => later(121));
  await waitFor(
    () =>
      expect(view.getByTestId("transcript-stopped").textContent).toMatch(
        NOT_RECEIVED,
      ),
    LONG,
  );
  expect(runs).toHaveLength(0);
  await user.type(box(view), "Ajoute le budget");
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(runs).toHaveLength(1), LONG);
  expect(requests(runs[0])).toEqual(["Rédige la note", "Ajoute le budget"]);
  act(() => finish());
}, 20_000);

test("Stop while the server prepares the turn stops it once it starts, and never says the request didn't arrive", async () => {
  preparing = true;
  const view = open();
  const said = everSaid(view, /didn't reach the server/);
  const user = await send(view, "Rédige la note");
  await user.click(await view.findByRole("button", STOP));
  await waitFor(() => expect(working(view)).toBe(false), { timeout: 2500 });
  const notice = await view.findByTestId("transcript-stopped", {}, LONG);
  expect(notice.textContent).toMatch(NOT_HEARD);
  // Plus que les deux questions qui suffisaient à dire la demande perdue.
  await pause(4500);
  act(() => {
    prepared();
    says("Voici le début");
  });
  await waitFor(() => expect(live).toBeNull(), LONG);
  await view.findByText("Voici le début", {}, LONG);
  await waitFor(() =>
    expect(view.queryByTestId("transcript-stopped")).toBeNull(),
  );
  expect(said()).toBe(false);
  expect(runs).toHaveLength(1);
  expect(new Set(stops.map(({ runId }) => runId))).toEqual(
    new Set([runs[0]?.runId]),
  );
}, 20_000);

test("a turn that ran whole before the stop could reach it shows its answer", async () => {
  preparing = true;
  const view = open();
  const user = await send(view, "Rédige la note");
  await user.click(await view.findByRole("button", STOP));
  await view.findByTestId("transcript-stopped", {}, LONG);
  act(() => {
    prepared();
    says("La note entière.");
    finish();
  });
  await view.findByText("La note entière.", {}, LONG);
  await waitFor(() =>
    expect(view.queryByTestId("transcript-stopped")).toBeNull(),
  );
}, 20_000);

test("a turn stopped while it was prepared is still stopped after the person has written on, and says nothing over the new one", async () => {
  preparing = true;
  const view = open();
  const user = await send(view, "Rédige la note");
  await user.click(await view.findByRole("button", STOP));
  await view.findByTestId("transcript-stopped", {}, LONG);
  const [first] = waitingToBegin.splice(0);
  preparing = false;
  await user.type(box(view), "Ajoute le budget");
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(runs).toHaveLength(1), LONG);
  act(() => {
    says("Voici le budget.");
    finish();
  });
  await view.findByText("Voici le budget.", {}, LONG);
  // L'arrêt du premier est encore redemandé, sans rien écrire sur ce tour-ci.
  const said = everSaid(view, /isn't confirmed/);
  const asked = stops.length;
  await pause(2500);
  expect(stops.length).toBeGreaterThan(asked);
  expect(said()).toBe(false);
  act(() => first?.());
  expect(live).not.toBeNull();
  await waitFor(() => expect(live).toBeNull(), LONG);
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
}, 30_000);

test("the next message waits for the stopped turn to be over on the server", async () => {
  endsLater = true;
  const view = open();
  const user = await answering(view);
  act(die);
  await user.click(view.getByRole("button", STOP));
  await waitFor(() => expect(working(view)).toBe(false), { timeout: 2500 });
  await user.type(box(view), "Ajoute le budget");
  await user.click(view.getByRole("button", { name: "Send message" }));
  await pause(1000);
  expect(runs).toHaveLength(1);
  act(() => finish({ type: "cancelled" }));
  await waitFor(() => expect(runs).toHaveLength(2), LONG);
  act(() => finish());
}, 20_000);

/** La liaison est morte, et la reprise qui l'a remplacée suit la réponse. */
async function followed(view: View) {
  const user = await answering(view);
  act(die);
  says(", la suite");
  act(() => later(25));
  await view.findByText("Voici le début, la suite", {}, LONG);
  await waitFor(() => expect(live?.watchers.size).toBe(1), LONG);
  // La question posée à côté est finie : celle qui reste est la reprise.
  await pause(3000);
  expect(live?.watchers.size).toBe(1);
  return user;
}

test("a follow-up that goes silent in its turn is asked for again, without a word", async () => {
  const view = open();
  const said = everSaid(view, ANY_NOTICE);
  await followed(view);
  act(die);
  says(" et la fin.");
  finish();
  act(() => later(60));
  await view.findByText("Voici le début, la suite et la fin.", {}, LONG);
  await waitFor(() => expect(working(view)).toBe(false), LONG);
  expect(said()).toBe(false);
}, 30_000);

test("Stop on a follow-up that died gives the conversation back", async () => {
  const view = open();
  const user = await followed(view);
  act(die);
  await user.click(view.getByRole("button", STOP));
  await waitFor(() => expect(working(view)).toBe(false), { timeout: 3500 });
  await waitFor(() => expect(live).toBeNull(), LONG);
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
}, 30_000);

test("a task resumed after control is handed back is followed past a dead line", async () => {
  stored = [
    { id: "asked", role: "user", content: "Rédige la note" },
    {
      id: "helped",
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: "help",
          type: "function",
          function: {
            name: "computer_request_help",
            arguments: '{"reason":"Please sign in"}',
          },
        },
      ],
    },
  ];
  rememberHandoff("morte-poste", "handoff", "help");
  const view = open("morte-poste");
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(
    await view.findByRole("button", { name: "Resume task" }, LONG),
  );
  await waitFor(() => expect(live).not.toBeNull(), LONG);
  act(() => says("Voici le début"));
  await view.findByText("Voici le début");
  act(die);
  says(", la suite");
  act(() => later(60));
  await view.findByText("Voici le début, la suite", {}, LONG);
  expect(working(view)).toBe(true);
  act(() => {
    says(" et la fin.");
    finish();
  });
  await view.findByText("Voici le début, la suite et la fin.", {}, LONG);
  await waitFor(() => expect(working(view)).toBe(false), LONG);
  expect(runs).toHaveLength(1);
}, 30_000);

test("a request the server doesn't have yet is not said lost while it may be preparing the turn", async () => {
  swallowed = 1;
  const view = open();
  const said = everSaid(view, ANY_NOTICE);
  await send(view, "Rédige la note");
  await view.findByRole("button", STOP);
  act(() => later(60));
  await pause(5000);
  expect(connects).toBeGreaterThan(1);
  expect(working(view)).toBe(true);
  expect(said()).toBe(false);
}, 20_000);

test("a conversation opened on a turn already going follows it past a dead line", async () => {
  begin({
    threadId: channel.threadId,
    runId: "elsewhere",
    messages: [{ id: "asked", role: "user", content: "Rédige la note" }],
    tools: [],
    context: [],
    state: {},
    forwardedProps: {},
  });
  runs = [];
  says("Voici le début");
  const view = open();
  await view.findByText("Voici le début", {}, LONG);
  const said = everSaid(view, ANY_NOTICE);
  act(die);
  says(", la suite");
  act(() => later(60));
  await view.findByText("Voici le début, la suite", {}, LONG);
  expect(working(view)).toBe(true);
  act(() => {
    says(" et la fin.");
    finish();
  });
  await view.findByText("Voici le début, la suite et la fin.", {}, LONG);
  await waitFor(() => expect(working(view)).toBe(false), LONG);
  expect(said()).toBe(false);
  expect(runs).toHaveLength(0);
}, 30_000);

test("a beat of the turn or a read of the queue lost on a dead line gives up, so what waits for it goes", async () => {
  unanswered = true;
  const timeout = AbortSignal.timeout;
  const waits: number[] = [];
  AbortSignal.timeout = (ms) => {
    waits.push(ms);
    return timeout(5);
  };
  try {
    const read = queryClient.fetchQuery({
      ...channelQueueQueryOptions(channel.id),
      retry: false,
    });
    await expect(read).rejects.toThrow();
    await expect(keepTurnAlive(channel.id, "turn")).rejects.toThrow();
    expect(waits).toEqual([15_000, 10_000]);
  } finally {
    AbortSignal.timeout = timeout;
  }
});
