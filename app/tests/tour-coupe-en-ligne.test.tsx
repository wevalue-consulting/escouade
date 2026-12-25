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
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import { forgetOfflineOutbox } from "@/components/channels/composer/offline-outbox";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { setLocale } from "@/lib/i18n";
import { queryClient } from "@/query-client";

/**
 * Escouade (#1625) : un tour coupé en route, le navigateur se croyant en ligne, ne montre jamais le
 * texte brut du navigateur sous le message.
 *
 * Deux coupures : le serveur ne répond pas du tout (`fetch` lève avant le début du tour), ou le flux
 * de la réponse s'interrompt au milieu (la lecture du corps lève). Chaque navigateur a ses mots pour
 * l'une et l'autre. Le runtime est joué à la frontière HTTP, comme dans
 * `reessayer-panne-modele.test.tsx` : tout ce qui est au-dessus est réel, le fournisseur CopilotKit,
 * `ChannelChat`, la vue, le fil et la zone de saisie.
 */

type ChannelCache = InfiniteData<ChannelPage>;
const NativeResponse = globalThis.Response;
const channel: AgentChannel = {
  id: "cut-channel",
  name: "Cut",
  agentIds: ["cut-bot"],
  threadId: "cut-thread",
  active: true,
  lastMessageAt: "2026-12-15T00:00:00.000Z",
};
const REQUEST = "Draft the committee note";
const PART = "The note starts";
const ANSWER = "Here is the note for the committee.";
/** What the turn says once the server has answered: it never had the request (#2117). */
const NOT_RECEIVED =
  "Your message didn't reach the server. If it's back in the message box, it's in front of anything you wrote since, so read it over before you send.";
/** The server has the request, and its answer stopped part way. */
const PART_MISSING =
  "Part of this answer didn't come through. Open the conversation again, or ask the Bot to carry on.";
/** Until the server answers, nobody knows whether the request arrived. */
const NOT_KNOWN_YET =
  "The connection was cut. Your message may already have arrived, so don't send it again. This will be checked as soon as the server answers.";
/** The server is asked twice, three seconds apart, before a request is said not to have arrived. */
const ASKED_TWICE = { timeout: 10_000 };

type RunPlan =
  /** The server cannot be reached: `fetch` itself fails, before any event. */
  | { kind: "unreachable"; said: string }
  /** The run starts and its answer begins, then the stream breaks. */
  | { kind: "cut"; said: string; offline?: boolean }
  | { kind: "answers"; text: string };

let originalFetch: typeof fetch;
let plans: RunPlan[] = [];
/** What each `/run` that reached the server received, in order. */
let runs: RunAgentInput[] = [];
let stored: unknown[] = [];
let warned: unknown[][] = [];
/** Breaks the stream of the run that was cut part way, once its start has arrived. */
let breakLink: (() => void) | undefined;
const originalWarn = console.warn;

function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function run(input: RunAgentInput): Response {
  const plan = plans.shift();
  if (!plan) throw new Error("A run nobody planned for");
  if (plan.kind === "unreachable") throw new TypeError(plan.said);
  runs.push(input);
  const messageId = `reply-${input.runId}`;
  const started = {
    type: "RUN_STARTED",
    threadId: input.threadId,
    runId: input.runId,
  };
  if (plan.kind === "answers") {
    stored = [
      ...input.messages,
      { id: messageId, role: "assistant", content: plan.text },
    ];
    return sse([
      started,
      { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId, delta: plan.text },
      { type: "TEXT_MESSAGE_END", messageId },
      { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
    ]);
  }
  stored = [...input.messages];
  const head = [
    started,
    { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId, delta: PART },
  ]
    .map((event) => `data: ${JSON.stringify(event)}\n\n`)
    .join("");
  // The link breaks when the test says so, once the start of the answer is on screen, and not on a
  // clock (#1661). A stream that errors throws away what it still holds, and the client applies
  // each event it has read one after the other, asynchronously, while an error from the stream
  // overtakes those still waiting: a cut timed 20 ms after the start was sent, on a loaded
  // machine, lost that start before it reached the screen, and the test with it.
  return new NativeResponse(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(head));
        breakLink = () => {
          breakLink = undefined;
          if (plan.offline) network(false);
          controller.error(new TypeError(plan.said));
        };
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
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
      if (url.pathname === "/api/agents")
        return NativeResponse.json({ agents: [] });
      if (url.pathname === "/api/plugins/for/cut-bot")
        return NativeResponse.json({ skills: [], tools: [] });
      if (url.pathname === "/api/agents/cut-bot")
        return NativeResponse.json({
          agent: { id: "cut-bot", visibility: "public", canManage: true },
        });
      if (url.pathname === "/api/components/for-agent/cut-bot")
        return NativeResponse.json({ components: [] });
      if (url.pathname === "/api/admin/enterprise/me")
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { "cut-bot": { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      // A new conversation: nothing to replay.
      if (url.pathname.endsWith("/connect")) return sse([]);
      if (url.pathname.endsWith("/run"))
        return run(RunAgentInputSchema.parse(await request().json()));
      if (/\/api\/channels\/[^/]+\/(activity|busy)$/.test(url.pathname))
        return new NativeResponse(null, { status: 204 });
      if (url.pathname === "/api/voice/sessions")
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname))
        return NativeResponse.json({ messages: stored });
      return NativeResponse.json({}, { status: 404 });
    },
    {
      preconnect() {
        throw new Error("Unexpected fixture preconnect");
      },
    },
  );
  console.warn = (...args: unknown[]) => {
    warned.push(args);
  };
});
afterEach(() => {
  network(true);
  // TanStack Query may have stopped listening when the offline turn ended: it is told directly.
  onlineManager.setOnline(true);
  cleanup();
  forgetOfflineOutbox();
  queryClient.clear();
  plans = [];
  runs = [];
  stored = [];
  warned = [];
  breakLink = undefined;
  setLocale("en");
});
afterAll(() => {
  console.warn = originalWarn;
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** The network drops or comes back, as the browser says so. */
function network(online: boolean) {
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}

function open() {
  queryClient.setQueryData<ChannelCache>(channelKeys.list(), {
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
        <ChannelChat channel={channel} runtimeAgentId="cut-bot" />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

async function send(view: ReturnType<typeof open>, text: string) {
  const user = userEvent.setup({ document: view.container.ownerDocument });
  const box = await view.findByRole("textbox", { name: "Message" });
  await user.type(box, text);
  await user.click(view.getByRole("button", { name: "Send message" }));
}

/** The start of the answer reaches the screen, then the link breaks. */
async function cutOnceStarted(view: ReturnType<typeof open>) {
  await view.findByText(PART);
  if (!breakLink) throw new Error("No run is waiting to be cut");
  breakLink();
}

/** The person's requests a run carried, by their words. */
function requests(input: RunAgentInput | undefined) {
  return (input?.messages ?? [])
    .filter((message) => message.role === "user")
    .map((message) => message.content);
}

// What Chrome and Edge, Firefox and Safari say when the server cannot be reached at all.
for (const said of [
  "Failed to fetch",
  "NetworkError when attempting to fetch resource.",
  "Load failed",
]) {
  test(`online, a server that cannot be reached says so in words, not "${said}"`, async () => {
    plans = [
      { kind: "unreachable", said },
      { kind: "answers", text: ANSWER },
    ];
    const view = open();
    await send(view, REQUEST);

    const stopped = await view.findByTestId(
      "transcript-stopped",
      {},
      ASKED_TWICE,
    );
    expect(stopped.textContent).toBe(NOT_RECEIVED);
    expect(view.container.textContent).not.toContain(said);
    // The browser's own words go to the console, for whoever is looking for the cause.
    expect(warned).toContainEqual(["The turn was cut off on its way.", said]);
    // The words come back to the box, as for any turn that did not happen.
    await waitFor(() =>
      expect(view.getByRole("textbox", { name: "Message" }).textContent).toBe(
        REQUEST,
      ),
    );
    expect(runs).toHaveLength(0);

    // « Réessayer » runs the same request, once.
    view.getByRole("button", { name: "Retry" }).click();
    await view.findByText(ANSWER);
    expect(runs).toHaveLength(1);
    expect(requests(runs[0])).toEqual([REQUEST]);
    expect(view.queryByTestId("transcript-stopped")).toBeNull();
  }, 20_000);
}

// What Chrome and Edge, Firefox and Safari say when a response's stream breaks part way.
for (const said of [
  "network error",
  "Error in input stream",
  "The network connection was lost.",
]) {
  test(`online, a stream cut part way says so in words, not "${said}"`, async () => {
    plans = [
      { kind: "cut", said },
      { kind: "answers", text: ANSWER },
    ];
    const view = open();
    await send(view, REQUEST);
    await cutOnceStarted(view);

    const stopped = await view.findByTestId("transcript-stopped");
    expect(stopped.textContent).toBe(PART_MISSING);
    // The server has the request: its words stay out of the box, where Send would run it again.
    expect(view.getByRole("textbox", { name: "Message" }).textContent).toBe("");
    expect(view.container.textContent).not.toContain(said);
    // The start of the answer that did arrive stays on screen, under the request.
    expect(view.getByText(PART)).toBeTruthy();

    // « Réessayer » replaces it with a whole answer, from the same request, sent once.
    view.getByRole("button", { name: "Retry" }).click();
    await view.findByText(ANSWER);
    expect(runs).toHaveLength(2);
    expect(requests(runs[1])).toEqual([REQUEST]);
    expect(view.queryByText(PART)).toBeNull();
  });
}

test("offline, a stream cut part way does not say whether the message arrived", async () => {
  plans = [{ kind: "cut", said: "Error in input stream", offline: true }];
  const view = open();
  await send(view, REQUEST);
  await cutOnceStarted(view);
  await view.findByText(NOT_KNOWN_YET);
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
  expect(view.getByRole("textbox", { name: "Message" }).textContent).toBe("");
});

test("in French, the sentence is in French", async () => {
  setLocale("fr");
  plans = [{ kind: "unreachable", said: "Failed to fetch" }];
  const view = open();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  const box = await view.findByRole("textbox", { name: "Message" });
  await user.type(box, "Rédige la note");
  await user.click(view.getByRole("button", { name: "Envoyer le message" }));
  await view.findByText(
    "La connexion a été coupée. Votre message est peut-être déjà arrivé : ne le renvoyez pas. La vérification se fera dès que le serveur répondra.",
  );
  const stopped = await view.findByTestId(
    "transcript-stopped",
    {},
    ASKED_TWICE,
  );
  expect(stopped.textContent).toBe(
    "Votre message n'est pas arrivé au serveur. S'il est revenu dans la zone de saisie, il est placé devant ce que vous avez écrit depuis : relisez avant d'envoyer.",
  );
}, 20_000);
