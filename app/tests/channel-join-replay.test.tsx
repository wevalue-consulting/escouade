import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { CopilotKitProvider, useCopilotKit } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { attachmentUrl, VTT_MIME } from "@openbot/shared/attachments";
import { MINUTES_REQUEST_FR } from "@openbot/shared/meeting-minutes";
import {
  type InfiniteData,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { ChannelChat } from "@/components/channels/channel-chat";
import { stashSentFirstMessage } from "@/components/channels/transcript-messages";
import {
  forgetOfflineOutbox,
  waitingIn,
} from "@/components/channels/composer/offline-outbox";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import {
  applyChannelEvent,
  followChannelWork,
  followSubjects,
} from "@/lib/channels/use-channel-events";
import { forgetHandoff } from "@/lib/computers/handoff";
import { queryClient } from "@/query-client";
import { Route as ChannelRoute } from "@/routes/_authed/_app/channel/$channelId";
import {
  ASKED_SO_FAR,
  ASKED_TEXT,
  ASKING_TEXT,
  askPersonReplayEnd,
  askPersonReplayStart,
  askPersonStored,
} from "./ask-person-replay.fixture";
import {
  ANSWER_TEXT,
  ANSWERED_EARLY,
  answerOf,
  LOOKUPS,
  lookupsReplayEnd,
  lookupsReplayStart,
  lookupsStored,
} from "./parallel-lookups.fixture";

/*
 * Opening a conversation joins its thread, and the join replays the thread onto the screen. A Bot's
 * reply must come out of that once, and whole.
 *
 * The real provider, ChannelChat, its history reader and the AG-UI reducer, joining through the
 * Intelligence gateway's realtime protocol as OpenBot does in every edition: a REST `/connect` for
 * credentials, then a Phoenix channel that sends the thread's events, `replay_complete`, and
 * `stream_idle` once no turn is running. Only that gateway and the HTTP boundary are stand-ins, and
 * what the gateway sends is a real captured turn (see the fixture).
 */

type ChannelCache = InfiniteData<ChannelPage>;
type Frame = [string | null, string | null, string, string, unknown];
const NativeResponse = globalThis.Response;
const NativeWebSocket = globalThis.WebSocket;
const channel: AgentChannel = {
  id: "join-replay-channel",
  name: "Join replay",
  agentIds: ["join-bot"],
  threadId: "join-replay-thread",
  active: true,
  lastMessageAt: "2026-11-08T00:00:01.000Z",
};
const TOPIC = `thread:${channel.threadId}`;
const PIECE = attachmentUrl("11b84cec-bd3b-41fd-a506-994a95d73db1");

/**
 * What the gateway does once the browser has joined the thread: send, wait, and say it is idle.
 * Told which join this is, counting from 1 in each test.
 */
type Script = (
  send: (event: string, payload: unknown) => void,
  join: number,
) => Promise<void>;

let originalFetch: typeof fetch;
let gateway: ReturnType<typeof Bun.serve>;
let script: Script = async () => {};
let joins = 0;
let history: () => Response;
let historyReads = 0;
let lecture = 200;
let detailHeld: Promise<void> | undefined;
let runs = 0;
const originalRow = {
  id: "word1",
  text: "Mardi",
  commandIds: [],
  attachments: [],
  state: "pending",
};
let queueState: "empty" | "pending" | "sent" | undefined;
const claims: unknown[] = [];
const additions: unknown[] = [];
let serverWorking = false;
let nextQuestion = false;
let releases = 0;
let claimHeld: Promise<void> | undefined;
let lastWords: unknown;
let runHeld: Promise<void> | undefined;
const answers: unknown[] = [];
let question: Promise<void> | undefined;
let outcome: "continueHere" | "queued" | undefined;
let questionnaire = false;
let voiceHeld: Promise<void> | undefined;
let activities = 0;
let starts = 0;
const refused = "The answer was refused.";
const initialProfile = {
  id: "join-bot",
  visibility: "public" as const,
  canManage: true,
  canUseComputer: true,
};
let profile: Pick<
  AgentProfile,
  "id" | "visibility" | "canManage" | "canUseComputer"
> = initialProfile;
const appelsPoste: string[] = [];
let collegues: unknown[] = [];
let attenteProfil: Promise<void> | null = null;
let core: ReturnType<typeof useCopilotKit>["copilotkit"] | undefined;

function CoreProbe() {
  core = useCopilotKit().copilotkit;
  return null;
}

/** The gateway's replay of `events`, each with the durable id the gateway stamps on it. */
function sending(
  send: (event: string, payload: unknown) => void,
  events: unknown[],
  from = 0,
) {
  for (const [index, event] of events.entries()) {
    send("ag_ui_event", {
      ...(event as Record<string, unknown>),
      metadata: { cpki_event_id: `event-${from + index}` },
    });
  }
}

beforeAll(() => {
  // The app's query client is one module for the whole run: a file before this one can leave the
  // signed-in person in it, without the email the call widget reads. Start as this file does alone.
  queryClient.clear();
  gateway = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, server) {
      return server.upgrade(request, { data: undefined })
        ? undefined
        : new NativeResponse("upgrade failed", { status: 400 });
    },
    websocket: {
      message(socket, message) {
        const [joinRef, ref, topic, event] = JSON.parse(
          String(message),
        ) as Frame;
        const send = (name: string, payload: unknown) => {
          if (socket.readyState === 1)
            socket.send(JSON.stringify([joinRef, null, TOPIC, name, payload]));
        };
        socket.send(
          JSON.stringify([
            joinRef,
            ref,
            topic,
            "phx_reply",
            { status: "ok", response: {} },
          ]),
        );
        if (event === "phx_join" && topic === TOPIC) {
          joins += 1;
          void script(send, joins);
        }
      },
    },
  });
  GlobalRegistrator.register({ url: "http://localhost/" });
  // Phoenix opens a real socket to the stand-in gateway.
  globalThis.WebSocket = NativeWebSocket;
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
      if (url.pathname.startsWith("/api/computers/join-bot/")) {
        appelsPoste.push(url.pathname);
        return NativeResponse.json({
          holder: "bot",
          requested: false,
          request: {
            id: "relais-fictif",
            toolCallId: "aide-fictive",
            status: "completed",
          },
        });
      }
      if (url.pathname === "/api/agents")
        return NativeResponse.json({ agents: collegues });
      if (init?.method === "HEAD" && url.pathname === PIECE)
        return new NativeResponse(null, {
          headers: { "Content-Type": VTT_MIME },
        });
      if (url.pathname === "/api/plugins/for/join-bot")
        return NativeResponse.json({
          skills: [{ slug: "tally", title: "tally", summary: "Compter" }],
          tools: [],
        });
      if (url.pathname === "/api/agents/join-bot") {
        await attenteProfil;
        return NativeResponse.json({ agent: profile });
      }
      if (url.pathname === "/api/components/for-agent/join-bot")
        return NativeResponse.json({ components: [] });
      if (url.pathname === "/api/admin/enterprise/me")
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (
        queueState &&
        url.pathname.endsWith("/queue") &&
        init?.method === "POST"
      ) {
        additions.push(JSON.parse(String(init.body)));
        queueState = "pending";
        return NativeResponse.json({ message: originalRow });
      }
      if (queueState && url.pathname.endsWith("/queue"))
        return NativeResponse.json({
          messages: queueState === "pending" ? [originalRow] : [],
          working: serverWorking,
          ...(queueState === "pending" &&
            releases && { confirmation: originalRow.id }),
        });
      if (init?.method === "DELETE" && url.pathname.endsWith("/queue/word1")) {
        queueState = "empty";
        return new NativeResponse(null, { status: 204 });
      }
      if (url.pathname.endsWith("/queue/claim")) {
        claims.push(JSON.parse(String(init?.body)));
        if (queueState !== "pending")
          return NativeResponse.json({ claimed: null });
        queueState = "sent";
        await claimHeld;
        return NativeResponse.json({
          claimed: {
            messageId: `claim${claims.length}`,
            messages: [{ ...originalRow, state: "sent" }],
          },
        });
      }
      if (url.pathname.endsWith("/queue/release")) {
        releases++;
        queueState = "pending";
        return new NativeResponse(null, { status: 204 });
      }
      if (url.pathname === "/api/approvals")
        return NativeResponse.json({
          enabled: true,
          requests: [],
          rules: [],
          teamRules: [],
          questions:
            question || nextQuestion
              ? [
                  {
                    id: nextQuestion ? "q2" : "q",
                    botId: "join-bot",
                    conversationBotId: "join-bot",
                    threadId: channel.threadId,
                    channelId: channel.id,
                    question: nextQuestion ? "Prénom ?" : "Quelle date ?",
                    parts:
                      questionnaire && !nextQuestion
                        ? [{ header: "Date", question: "Quel jour ?" }]
                        : undefined,
                    createdAt: "2026-12-08T09:00:00.000Z",
                  },
                ]
              : [],
        });
      if (url.pathname === "/api/approvals/questions/q2/respond") {
        answers.push(JSON.parse(String(init?.body)));
        return NativeResponse.json({ id: "q2", queued: true });
      }
      if (url.pathname === "/api/approvals/questions/q/respond") {
        answers.push(JSON.parse(String(init?.body)));
        await question;
        if (outcome) {
          question = undefined;
          return NativeResponse.json({ id: "q", [outcome]: true });
        }
        return NativeResponse.json({ error: refused }, { status: 503 });
      }
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { "join-bot": { description: "Fixture", capabilities: {} } },
          mode: "intelligence",
          intelligence: { wsUrl: `ws://127.0.0.1:${gateway.port}/client` },
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/agent/join-bot/connect"))
        return NativeResponse.json({
          threadId: channel.threadId,
          runId: null,
          joinToken: "join-token",
          realtime: {
            clientUrl: `ws://127.0.0.1:${gateway.port}/client`,
            topic: TOPIC,
          },
        });
      if (url.pathname.endsWith("/activity")) activities++;
      if (url.pathname.endsWith("/busy") && JSON.parse(String(init?.body)).busy)
        starts++;
      if (/\/api\/channels\/[^/]+\/(activity|busy)$/.test(url.pathname))
        return new NativeResponse(null, { status: 204 });
      if (url.pathname === "/api/voice/sessions") {
        await voiceHeld;
        return NativeResponse.json({ sessions: [], nextCursor: null });
      }
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname)) {
        historyReads += 1;
        return history();
      }
      // The conversation's own page, for the test that goes through the router.
      if (url.pathname === `/api/channels/${channel.id}`) {
        await detailHeld;
        return lecture === 200
          ? NativeResponse.json({ channel })
          : new NativeResponse(null, { status: lecture });
      }
      if (url.pathname.endsWith("/run")) {
        runs++;
        lastWords = JSON.parse(String(init?.body)).messages.at(-1)?.content;
        await runHeld;
        return NativeResponse.json({ error: refused }, { status: 503 });
      }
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
  // La file d’une réponse écrite hors ligne survit au démontage de la route.
  forgetOfflineOutbox();
  queryClient.clear();
  historyReads = 0;
  lecture = 200;
  detailHeld = undefined;
  runs = 0;
  claims.length = 0;
  additions.length = 0;
  serverWorking = false;
  nextQuestion = false;
  releases = 0;
  claimHeld = undefined;
  queueState = undefined;
  lastWords = undefined;
  runHeld = undefined;
  answers.length = 0;
  question = undefined;
  outcome = undefined;
  questionnaire = false;
  voiceHeld = undefined;
  activities = 0;
  starts = 0;
  appelsPoste.length = 0;
  attenteProfil = null;
  forgetHandoff("join-bot", "relais-fictif");
  profile = initialProfile;
  collegues = [];
  joins = 0;
  joinHeld = null;
});
afterAll(() => {
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
  gateway.stop(true);
});

/** The roster, holding this conversation with the Bot's latest activity in it. */
function roster(at: string, text: string) {
  const summary: ChannelSummary = {
    ...channel,
    summary: null,
    lastMessage: text,
    lastMessageAgentId: "join-bot",
    lastMessageAt: at,
    createdAt: "2026-11-08T00:00:00.000Z",
    pinned: false,
    lastReadAt: null,
  };
  queryClient.setQueryData<ChannelCache>(channelKeys.list(), {
    pages: [{ channels: [summary], nextCursor: null }],
    pageParams: [""],
  });
}

/** The roster hears of a new turn by the Bot, as its socket patches the list. */
async function announce(at: string, text: string) {
  await act(async () => {
    queryClient.setQueryData<ChannelCache>(channelKeys.list(), (cache) => {
      if (!cache) throw new Error("No channel cache");
      const patched = applyChannelEvent(cache, {
        channelId: channel.id,
        lastMessage: text,
        lastMessageAgentId: "join-bot",
        lastMessageAt: at,
      });
      if (patched === "unknown") throw new Error("Channel missing from cache");
      return patched;
    });
  });
}

/**
 * Where the join is held: after it has emptied the transcript to rebuild it and before its replay
 * starts. That span is the gateway's client being set up, and a history read can land in it; here
 * CopilotKit's own "a run is starting" notice, which the join awaits in that span, holds it open.
 */
let joinHeld: Promise<void> | null = null;
let joinReached: () => void = () => {};

function HoldJoin() {
  const { copilotkit } = useCopilotKit();
  useEffect(() => {
    const subscription = copilotkit.subscribe({
      onAgentRunStarted: async () => {
        if (!joinHeld) return;
        joinReached();
        await joinHeld;
      },
    });
    return () => subscription.unsubscribe();
  }, [copilotkit]);
  return null;
}

function opened() {
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <CoreProbe />
        <HoldJoin />
        <ChannelChat channel={channel} runtimeAgentId="join-bot" />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

/** How many times `text` is on screen. */
function shown(container: HTMLElement, text: string): number {
  return (container.textContent ?? "").split(text).length - 1;
}

const sleep = (milliseconds: number) =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));

test("a reply is shown once when the roster announces its turn while the conversation is joining", async () => {
  let release: () => void = () => {};
  joinHeld = new Promise((resolve) => {
    release = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    joinReached = resolve;
  });
  // The turn is over: the gateway replays it whole and says the thread is idle.
  const turn = [
    ...askPersonReplayStart(channel.threadId),
    ...askPersonReplayEnd(channel.threadId),
  ];
  script = async (send) => {
    sending(send, turn);
    send("replay_complete", { latestEventId: `event-${turn.length - 1}` });
    send("stream_idle", { latestEventId: `event-${turn.length - 1}` });
  };
  // And the store holds it whole.
  history = () => NativeResponse.json({ messages: askPersonStored("asked") });
  roster("2026-11-08T00:00:01.000Z", "Ask me which colour of apple");

  const view = opened();
  await act(() => reached);
  // The Bot's question lands in the roster while the conversation is still joining its thread.
  await announce(
    "2026-11-08T00:00:02.000Z",
    "A question needs your answer: Which colour of apple do you prefer?",
  );
  await sleep(300);
  joinHeld = null;
  await act(async () => release());

  await waitFor(
    () => expect(shown(view.container, ASKED_TEXT)).toBeGreaterThanOrEqual(1),
    { timeout: 4000 },
  );
  await sleep(300);
  // What the Bot said, as the conversation holds it and as the screen draws it: each reply once.
  expect(
    core
      ?.getAgent(`channel:${channel.id}`)
      ?.messages.filter((message) => message.role === "assistant")
      .map((message) => message.content),
  ).toEqual([ASKING_TEXT, ASKED_TEXT]);
  expect(shown(view.container, ASKING_TEXT)).toBe(1);
  expect(shown(view.container, ASKED_TEXT)).toBe(1);
  expect(historyReads).toBeGreaterThan(0);
});

test("a reply still being written when the conversation is opened arrives whole", async () => {
  // The gateway replays the turn so far, then carries the rest of the reply live as the Bot writes
  // it, later than the join's deadline, and says the thread is idle once the turn is over.
  const start = askPersonReplayStart(channel.threadId);
  const end = askPersonReplayEnd(channel.threadId);
  script = async (send) => {
    sending(send, start);
    send("replay_complete", { latestEventId: `event-${start.length - 1}` });
    await new Promise((resolve) => setTimeout(resolve, 2500));
    sending(send, end, start.length);
    send("stream_idle", {
      latestEventId: `event-${start.length + end.length - 1}`,
    });
  };
  // The store, read meanwhile, holds the reply as far as it has got.
  history = () =>
    NativeResponse.json({ messages: askPersonStored("asked", ASKED_SO_FAR) });
  roster("2026-11-08T00:00:01.000Z", "Ask me which colour of apple");

  const view = opened();
  await view.findByText(ASKED_SO_FAR, undefined, { timeout: 4000 });
  await view.findByText(ASKED_TEXT, undefined, { timeout: 6000 });
  expect(shown(view.container, ASKING_TEXT)).toBe(1);
  expect(shown(view.container, ASKED_TEXT)).toBe(1);
}, 15_000);

/*
 * The conversation's real route, under the app's layout ids, beside a home page to leave it for.
 * TanStack's generated tree wires a file route with update({ id, path, getParentRoute })
 * (app/src/routeTree.gen.ts); the update type tests see leaves those fields out, hence the cast.
 */
const rootRoute = createRootRoute({ component: Outlet });
const authedRoute = createRoute({
  id: "/_authed",
  getParentRoute: () => rootRoute,
  component: Outlet,
});
const appRoute = createRoute({
  id: "/_app",
  getParentRoute: () => authedRoute,
  component: Outlet,
});
const homeRoute = createRoute({
  path: "/",
  getParentRoute: () => appRoute,
  component: () => <p>Home page</p>,
});
const conversationRoute = ChannelRoute.update({
  id: "/channel/$channelId",
  path: "/channel/$channelId",
  getParentRoute: () => appRoute,
} as Parameters<typeof ChannelRoute.update>[0] & {
  id: string;
  path: string;
  getParentRoute: () => typeof appRoute;
});

function drawConversation(search = "", provider = queryClient) {
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        appRoute.addChildren([homeRoute, conversationRoute]),
      ]),
    ]),
    history: createMemoryHistory({
      initialEntries: [`/channel/${channel.id}${search}`],
    }),
  });
  const view = render(
    <QueryClientProvider client={provider}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <CoreProbe />
        <HoldJoin />
        <RouterProvider router={router as never} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  return { router, view };
}

async function sujetOuvert() {
  script = async (send) => {
    send("replay_complete", { latestEventId: null });
    send("stream_idle", { latestEventId: null });
  };
  const precedent = "Compte rendu confidentiel";
  history = () =>
    NativeResponse.json({
      messages: [{ id: "ancien", role: "user", content: precedent }],
    });
  const { view, router } = drawConversation();
  const user = userEvent.setup({ document });
  await view.findByText(precedent);
  const field = view.getByRole("textbox", { name: "Message" });
  const masquer = async (status: number) => {
    lecture = status;
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: channelKeys.detail(channel.id),
      });
    });
    await view.findByRole("alert");
    expect(view.queryByRole("textbox")).toBeNull();
    expect(view.queryByText(precedent)).toBeNull();
    expect(view.queryByText(channel.name)).toBeNull();
    expect(view.queryByText("Quelle date ?")).toBeNull();
    await user.keyboard("1{Enter}");
  };
  const reessayer = async () => {
    lecture = 200;
    await user.click(view.getByRole("button", { name: "Reload conversation" }));
    await view.findByText(precedent);
    return view.getByRole("textbox", { name: "Message" });
  };
  return { view, user, field, masquer, reessayer, router };
}

function signalActivite(busy: boolean) {
  followChannelWork(queryClient, {
    channelId: channel.id,
    lastMessage: null,
    lastMessageAt: null,
    lastMessageAgentId: null,
    busy,
    work: busy
      ? [
          {
            kind: "handoff",
            key: "hop-1",
            botId: "ana",
            botName: "Ana",
            since: "2026-10-26T10:00:00.000Z",
          },
        ]
      : [],
  });
}

test("#1111 : la fin du travail ne relance pas la file locale après un refus de lecture", async () => {
  const pending = Promise.withResolvers<void>();
  runHeld = pending.promise;
  try {
    const { view, user, field, masquer } = await sujetOuvert();
    await user.type(field, "Brouillon initial{Enter}");
    await waitFor(() => expect(runs).toBe(1));
    await user.type(field, "Correction en file{Enter}");
    await view.findByText("Correction en file");
    await masquer(403);
    pending.resolve();
    await waitFor(() => expect(field.textContent).toBe("Brouillon initial"));
    await act(async () => {
      signalActivite(false);
    });
    expect(view.queryByRole("textbox")).toBeNull();
    expect(view.queryByText("Compte rendu confidentiel")).toBeNull();
    expect(
      queryClient.getQueryState(channelKeys.detail(channel.id))?.status,
    ).toBe("error");
    expect(runs).toBe(1);
  } finally {
    pending.resolve();
  }
});

for (const status of [503, 403])
  test(`#1106 : brouillon protégé et sujet masqué après une relecture ${status}`, async () => {
    const { view, user, field, masquer, reessayer } = await sujetOuvert();
    await user.type(field, "Brouillon privé");
    await masquer(status);
    await act(async () => {
      signalActivite(true);
    });
    expect(
      queryClient.getQueryState(channelKeys.detail(channel.id))?.status,
    ).toBe("error");
    expect(view.queryByRole("textbox")).toBeNull();
    expect(
      window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
    ).toBe(false);
    const again = await reessayer();
    expect(again.textContent).toBe("Brouillon privé");
    expect(again).toBe(field);
    expect(joins).toBe(1);
    expect(runs).toBe(0);
  });

test("#1106 : message refusé pendant une erreur de relecture, sans nouvel envoi", async () => {
  const pending = Promise.withResolvers<void>();
  runHeld = pending.promise;
  try {
    const { view, user, field, masquer, reessayer } = await sujetOuvert();
    await user.type(field, "Relire le bilan{Enter}");
    await waitFor(() => expect(runs).toBe(1));
    expect(field.textContent).toBe("");
    await masquer(503);
    pending.resolve();
    await waitFor(() => expect(field.textContent).toBe("Relire le bilan"));
    const again = await reessayer();
    expect(again).toBe(field);
    expect(again.textContent).toBe("Relire le bilan");
    expect(await view.findByTestId("transcript-stopped")).toBeTruthy();
    expect(runs).toBe(1);
    expect(joins).toBe(1);
  } finally {
    pending.resolve();
  }
});

test("#1106 : réponse refusée après la relecture 503, sans effacer la suite", async () => {
  const pending = Promise.withResolvers<void>();
  question = pending.promise;
  try {
    const { view, user, field, masquer, reessayer } = await sujetOuvert();
    await view.findByText("Quelle date ?");
    await user.type(field, "Mercredi{Enter}");
    await waitFor(() => expect(answers).toHaveLength(1));
    expect(field.textContent).toBe("");
    await user.type(field, "matin");
    await masquer(503);
    pending.resolve();
    await waitFor(() => expect(field.textContent).toBe("Mercredi matin"));
    const again = await reessayer();
    expect(again).toBe(field);
    expect(again.textContent).toBe("Mercredi matin");
    expect(await view.findByText(refused)).toBeTruthy();
    expect(answers).toEqual([{ response: "Mercredi", inConversation: true }]);
    expect(runs).toBe(0);
    expect(joins).toBe(1);
  } finally {
    pending.resolve();
  }
});

for (const status of [403, 503])
  test(`#1113 : question fermée pendant une relecture ${status}, reprise par la personne seule`, async () => {
    const pending = Promise.withResolvers<void>();
    question = pending.promise;
    outcome = "continueHere";
    try {
      const { view, user, field, masquer, reessayer } = await sujetOuvert();
      await view.findByText("Quelle date ?");
      await user.type(field, "Mercredi{Enter}");
      await waitFor(() => expect(answers).toHaveLength(1));
      await user.type(field, "matin");
      await masquer(status);
      pending.resolve();
      await waitFor(() => expect(field.textContent).toBe("Mercredi matin"));
      expect([runs, activities, starts]).toEqual([0, 0, 0]);
      await act(async () => signalActivite(false));
      const again = await reessayer();
      expect(again.textContent).toBe("Mercredi matin");
      expect(view.queryByText("Quelle date ?")).toBeNull();
      expect(
        await view.findByText(
          status === 403
            ? /question is closed.*access was denied/i
            : /question is closed.*couldn't be loaded/i,
        ),
      ).toBeTruthy();
      expect(runs).toBe(0);
      await user.click(view.getByRole("button", { name: "Send message" }));
      await waitFor(() => expect(runs).toBe(1));
      expect(lastWords).toBe("Mercredi matin");
      expect(answers).toEqual([{ response: "Mercredi", inConversation: true }]);
      expect(view.queryByText(/question is closed/i)).toBeNull();
    } finally {
      pending.resolve();
    }
  });

for (const source of ["Message", "Date"] as const) {
  test(`#1138 : quitter pendant la réponse de ${source} après un refus de lecture demande confirmation`, async () => {
    const pending = Promise.withResolvers<void>();
    question = pending.promise;
    questionnaire = source === "Date";
    outcome = "continueHere";
    const previous = window.confirm;
    const warnings: string[] = [];
    window.confirm = (text) => {
      warnings.push(String(text));
      return false;
    };
    try {
      const { view, router, user, field, masquer, reessayer } =
        await sujetOuvert();
      await view.findByText("Quelle date ?");
      if (questionnaire) {
        await user.type(
          await view.findByRole("textbox", { name: /Date/ }),
          "Samedi",
        );
        await user.click(view.getByRole("button", { name: "Send answer" }));
      } else {
        await user.type(field, "Samedi{Enter}");
      }
      await waitFor(() => expect(answers).toHaveLength(1));
      await masquer(403);
      expect(
        window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
      ).toBe(false);
      await act(async () => router.history.push("/"));
      expect(warnings).toHaveLength(1);
      expect(view.queryByText("Home page")).toBeNull();
      pending.resolve();
      await waitFor(() => expect(field.textContent).toContain("Samedi"));
      const again = await reessayer();
      expect(again.textContent).toContain("Samedi");
      expect(answers).toHaveLength(1);
      expect([runs, activities, starts]).toEqual([0, 0, 0]);
    } finally {
      pending.resolve();
      window.confirm = previous;
    }
  });
}

for (const reprise of [
  "deuxième invalidation",
  "nouvel essai automatique",
  "rechargement manuel",
]) {
  test(`#1113 : un 403 reste valable pour la réponse en cours après ${reprise}`, async () => {
    const pending = Promise.withResolvers<void>();
    const read = Promise.withResolvers<void>();
    question = pending.promise;
    outcome = "continueHere";
    try {
      const { view, user, field, masquer, reessayer } = await sujetOuvert();
      await view.findByText("Quelle date ?");
      await user.type(field, "Mercredi{Enter}");
      await waitFor(() => expect(answers).toHaveLength(1));
      await user.type(field, "matin");
      const key = channelKeys.detail(channel.id);
      const refreshed = () =>
        expect(queryClient.getQueryState(key)).toMatchObject({
          status: "success",
          fetchStatus: "idle",
          fetchFailureReason: null,
        });
      if (reprise === "rechargement manuel") {
        await masquer(403);
        await reessayer();
      } else {
        const rename = () =>
          followSubjects(queryClient, {
            channelId: channel.id,
            lastMessage: null,
            lastMessageAt: null,
            lastMessageAgentId: null,
            summary: "Sujet",
          });
        lecture = 403;
        rename();
        // TanStack conserve le premier échec en attendant de réessayer.
        await waitFor(() =>
          expect(
            queryClient.getQueryState(key)?.fetchFailureReason,
          ).toMatchObject({ status: 403 }),
        );
        lecture = 200;
        if (reprise === "deuxième invalidation") {
          detailHeld = read.promise;
          rename();
          // Une seconde invalidation efface déjà l'erreur, avant même le nouveau GET.
          expect(queryClient.getQueryState(key)).toMatchObject({
            status: "success",
            fetchStatus: "fetching",
            fetchFailureReason: null,
          });
        } else {
          await waitFor(refreshed, { timeout: 3000 });
        }
      }
      pending.resolve();
      await waitFor(() => expect(field.textContent).toBe("Mercredi matin"));
      expect([runs, activities, starts]).toEqual([0, 0, 0]);
      expect(
        await view.findByText(/question is closed.*access was denied/i),
      ).toBeTruthy();
      read.resolve();
      await waitFor(refreshed);
      expect(runs).toBe(0);
      await user.click(view.getByRole("button", { name: "Send message" }));
      await waitFor(() => expect(runs).toBe(1));
      expect(lastWords).toBe("Mercredi matin");
      expect(answers).toHaveLength(1);
    } finally {
      pending.resolve();
      read.resolve();
    }
  });
}

for (const status of [403, 503]) {
  test(`#1126 : la lecture échoue (${status}) pendant le contexte vocal d'un envoi ordinaire`, async () => {
    const voice = Promise.withResolvers<void>();
    try {
      const { view, user, field, masquer, reessayer } = await sujetOuvert();
      voiceHeld = voice.promise;
      queryClient.removeQueries({ queryKey: ["voice-sessions", channel.id] });
      await user.type(field, "Version confidentielle{Enter}");
      await waitFor(() => expect(starts).toBe(1));
      await masquer(status);
      expect(
        window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
      ).toBe(false);
      if (status === 403) await reessayer();
      voice.resolve();
      await waitFor(() =>
        expect(field.textContent).toBe("Version confidentielle"),
      );
      if (status !== 403) await reessayer();
      expect([runs, activities]).toEqual([0, 0]);
      expect(answers).toHaveLength(0);
      await user.click(view.getByRole("button", { name: "Send message" }));
      await waitFor(() => expect(runs).toBe(1));
      expect(lastWords).toBe("Version confidentielle");
    } finally {
      voice.resolve();
    }
  });
}

test("#1126 : une commande reste un envoi ordinaire quand une question est visible", async () => {
  question = Promise.resolve();
  const voice = Promise.withResolvers<void>();
  const rect = Object.getOwnPropertyDescriptor(
    Range.prototype,
    "getBoundingClientRect",
  );
  try {
    const { view, user, field, masquer, reessayer } = await sujetOuvert();
    await view.findByText("Quelle date ?");
    voiceHeld = voice.promise;
    queryClient.removeQueries({ queryKey: ["voice-sessions", channel.id] });
    // Happy DOM ne place pas le menu des compétences au niveau du curseur.
    Range.prototype.getBoundingClientRect = () => new DOMRect(8, 8, 1, 16);
    await user.click(field);
    await user.keyboard("/tally");
    await user.click(await view.findByRole("option", { name: /tally/ }));
    await user.keyboard(" Mon envoi{Enter}");
    await waitFor(() => expect(starts).toBe(1));
    await masquer(403);
    expect(
      window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
    ).toBe(false);
    await reessayer();
    voice.resolve();
    await waitFor(() => expect(field.textContent).toContain("Mon envoi"));
    expect([runs, activities, answers.length]).toEqual([0, 0, 0]);
  } finally {
    voice.resolve();
    if (rect)
      Object.defineProperty(Range.prototype, "getBoundingClientRect", rect);
    else Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
  }
});

test("#1113 : le refus peut suivre la fermeture, pendant le chargement du contexte vocal", async () => {
  const voice = Promise.withResolvers<void>();
  question = Promise.resolve();
  outcome = "continueHere";
  try {
    const { view, user, field, masquer, reessayer } = await sujetOuvert();
    await view.findByText("Quelle date ?");
    voiceHeld = voice.promise;
    queryClient.removeQueries({ queryKey: ["voice-sessions", channel.id] });
    await user.type(field, "Jeudi{Enter}");
    await waitFor(() => expect(starts).toBe(1));
    await masquer(403);
    await reessayer();
    voice.resolve();
    await waitFor(() => expect(field.textContent).toBe("Jeudi"));
    expect(view.queryByText("Quelle date ?")).toBeNull();
    expect([runs, activities]).toEqual([0, 0]);
    expect(answers).toHaveLength(1);
  } finally {
    voice.resolve();
  }
});

test("#1113 : en file, seule la personne peut renvoyer la réponse depuis un autre onglet", async () => {
  const pending = Promise.withResolvers<void>();
  const holdClaim = Promise.withResolvers<void>();
  const holdVoice = Promise.withResolvers<void>();
  question = pending.promise;
  outcome = "continueHere";
  queueState = "empty";
  const other = new QueryClient({
    defaultOptions: queryClient.getDefaultOptions(),
  });
  try {
    const { view, user } = await sujetOuvert();
    await view.findByText("Quelle date ?");
    const second = drawConversation("", other);
    const otherView = within(second.view.container);
    await otherView.findByText("Quelle date ?");
    const staleInbox = other.getQueryData(["approvals"]);
    const refresh = async (client: QueryClient) => {
      await client.invalidateQueries({ queryKey: ["approvals"] });
      await client.invalidateQueries({
        queryKey: channelKeys.queue(channel.id),
      });
    };
    const read = async (status: number) => {
      lecture = status;
      await act(async () => {
        await Promise.all(
          [queryClient, other].map((client) =>
            client.invalidateQueries({
              queryKey: channelKeys.detail(channel.id),
            }),
          ),
        );
      });
    };
    queueState = "pending";
    await act(async () => {
      await refresh(queryClient);
    });
    await waitFor(() =>
      expect(answers).toEqual([
        { response: "Mardi", inConversation: true, queueMessageId: "claim1" },
      ]),
    );
    await read(403);
    await waitFor(() =>
      expect(
        document.querySelectorAll('[role="alert"]').length,
      ).toBeGreaterThanOrEqual(2),
    );
    pending.resolve();
    await waitFor(() => expect(releases).toBe(1));
    await act(async () => {
      await refresh(other);
    });
    await read(200);
    const button = await otherView.findByRole("button", {
      name: "Send waiting messages",
    });
    await act(async () => {
      await Promise.all([refresh(queryClient), refresh(other)]);
    });
    expect(otherView.getByText("Mardi")).toBeTruthy();
    expect(
      otherView.getByText(/Your answer is still waiting.*regular message/i),
    ).toBeTruthy();
    expect(claims).toEqual([{}]);
    expect([runs, starts]).toEqual([0, 0]);
    // Refus pendant la prise, déjà levé quand la réponse revient.
    claimHeld = holdClaim.promise;
    await user.click(button);
    await waitFor(() => expect(claims).toHaveLength(2));
    await read(403);
    await read(200);
    holdClaim.resolve();
    await waitFor(() => expect(releases).toBe(2));
    expect([runs, activities, starts]).toEqual([0, 0, 0]);
    // Refus pendant la préparation de la remise, après la prise.
    voiceHeld = holdVoice.promise;
    for (const client of [queryClient, other])
      client.removeQueries({ queryKey: ["voice-sessions", channel.id] });
    const sendWaiting = () =>
      otherView.findByRole("button", { name: "Send waiting messages" });
    await user.click(await sendWaiting());
    await waitFor(() => expect(starts).toBe(1));
    await read(403);
    await otherView.findByRole("alert");
    holdVoice.resolve();
    await waitFor(() => expect(releases).toBe(3));
    expect([runs, activities]).toEqual([0, 0]);
    await read(200);
    await sendWaiting();
    expect(claims).toHaveLength(3);
    expect(answers).toHaveLength(1);
    // Une ancienne lecture des questions peut arriver après celle de la file.
    act(() => {
      other.setQueryData(["approvals"], staleInbox);
    });
    await otherView.findByText("Quelle date ?");
    await user.click(await sendWaiting());
    // Le transport de test refuse ce tour. La restitution reste elle aussi manuelle.
    await waitFor(() => expect(releases).toBe(4));
    await act(async () => {
      await refresh(queryClient);
    });
    expect(claims).toEqual([
      {},
      ...Array(3).fill({ confirmation: originalRow.id }),
    ]);
    expect(runs).toBe(1);
    expect(lastWords).toBe("Mardi");
    expect(otherView.queryByText("Quelle date ?")).toBeNull();
    expect(answers).toHaveLength(1);
  } finally {
    pending.resolve();
    holdClaim.resolve();
    holdVoice.resolve();
    other.clear();
  }
}, 15000);

test("#1125 : la reprise volontaire de #1113 découvre une autre question juste avant l'envoi", async () => {
  const pending = Promise.withResolvers<void>();
  question = pending.promise;
  outcome = "continueHere";
  try {
    const { view, user, field, masquer, reessayer } = await sujetOuvert();
    await view.findByText("Quelle date ?");
    await user.type(field, "Mardi{Enter}");
    await waitFor(() => expect(answers).toHaveLength(1));
    await masquer(403);
    pending.resolve();
    await waitFor(() => expect(field.textContent).toBe("Mardi"));
    expect((await reessayer()).textContent).toBe("Mardi");
    nextQuestion = true;
    await user.click(view.getByRole("button", { name: "Send message" }));
    await view.findByText("Prénom ?");
    await user.click(await view.findByText(/View unsent text/));
    expect(view.getByText("Mardi")).toBeTruthy();
    expect(view.getByRole("textbox", { name: "Message" }).textContent).toBe("");
    expect(answers).toEqual([{ response: "Mardi", inConversation: true }]);
    expect(runs).toBe(0);
  } finally {
    pending.resolve();
  }
});

test("#1125 : la fermeture locale ne transmet pas le brouillon à la file serveur", async () => {
  const pending = Promise.withResolvers<void>();
  question = pending.promise;
  outcome = "queued";
  questionnaire = true;
  queueState = "empty";
  try {
    const { view, user, field } = await sujetOuvert();
    const date = await view.findByRole("textbox", { name: /Date/ });
    await user.type(field, "Mardi");
    await user.type(date, "Lundi");
    await user.click(view.getByRole("button", { name: "Send answer" }));
    await waitFor(() => expect(answers).toHaveLength(1));
    await user.click(field);
    await user.keyboard("{Enter}");
    expect(field.textContent).toBe("Mardi");
    expect(answers).toHaveLength(1);
    serverWorking = true;
    const refresh = () =>
      queryClient.invalidateQueries({
        queryKey: channelKeys.queue(channel.id),
      });
    await act(async () => {
      await refresh();
      pending.resolve();
    });
    await waitFor(() => expect(date.isConnected).toBe(false));
    const message = () => view.getByRole("textbox", { name: "Message" });
    await user.click(message());
    await user.keyboard("{Enter}");
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    nextQuestion = true;
    await act(async () =>
      queryClient.invalidateQueries({ queryKey: ["approvals"] }),
    );
    await view.findByText("Prénom ?");
    serverWorking = false;
    await act(refresh);
    expect(answers).toEqual([
      { response: "Date: Lundi", inConversation: true },
    ]);
    expect(additions).toEqual([]);
    expect(claims).toEqual([]);
    expect(message().textContent).toBe("");
    await user.click(view.getByText(/View unsent text/));
    expect(view.getByText("Mardi")).toBeTruthy();
    expect(runs).toBe(0);
  } finally {
    pending.resolve();
  }
});

test("#1113 : après une relecture réussie et un 503, seul le questionnaire conserve la réponse", async () => {
  const pending = Promise.withResolvers<void>();
  question = pending.promise;
  questionnaire = true;
  try {
    const { view, user, field, masquer, reessayer } = await sujetOuvert();
    const form = await view.findByRole("textbox", {
      name: /Date/,
    });
    await user.type(form, "Samedi");
    await user.click(view.getByRole("button", { name: "Send answer" }));
    await waitFor(() => expect(answers).toHaveLength(1));
    await user.type(field, "soir");
    lecture = 403;
    followSubjects(queryClient, {
      channelId: channel.id,
      lastMessage: null,
      lastMessageAt: null,
      lastMessageAgentId: null,
      summary: "Sujet",
    });
    await waitFor(() =>
      expect(
        queryClient.getQueryState(channelKeys.detail(channel.id))
          ?.fetchFailureReason,
      ).toMatchObject({ status: 403 }),
    );
    lecture = 200;
    await waitFor(
      () =>
        expect(
          queryClient.getQueryState(channelKeys.detail(channel.id))
            ?.fetchStatus,
        ).toBe("idle"),
      { timeout: 3000 },
    );
    pending.resolve();
    await view.findAllByText(refused);
    expect(form).toMatchObject({ value: "Samedi" });
    expect(field.textContent).toBe("soir");
    outcome = "queued";
    await user.click(view.getByRole("button", { name: "Send answer" }));
    await waitFor(() =>
      expect(view.queryByRole("textbox", { name: /Date/ })).toBeNull(),
    );
    await user.click(await view.findByText(/View unsent text/));
    expect(view.getByText("soir")).toBeTruthy();
    await masquer(403);
    expect((await reessayer()).textContent).toBe("");
    expect(view.getByText("soir")).toBeTruthy();
    expect(answers).toHaveLength(2);
    expect(runs).toBe(0);
  } finally {
    pending.resolve();
  }
}, 10000);

test("#1113 : après le 503, un second refus de lecture rend la réponse au brouillon une seule fois", async () => {
  const pending = Promise.withResolvers<void>();
  question = pending.promise;
  questionnaire = true;
  try {
    const { view, user, field, reessayer, masquer } = await sujetOuvert();
    const form = await view.findByRole("textbox", { name: /Date/ });
    await user.type(form, "Samedi");
    await user.click(view.getByRole("button", { name: "Send answer" }));
    await waitFor(() => expect(answers).toHaveLength(1));
    await user.type(field, "soir");
    lecture = 403;
    followSubjects(queryClient, {
      channelId: channel.id,
      lastMessage: null,
      lastMessageAt: null,
      lastMessageAgentId: null,
      summary: "Sujet",
    });
    await waitFor(() =>
      expect(
        queryClient.getQueryState(channelKeys.detail(channel.id))
          ?.fetchFailureReason,
      ).toMatchObject({ status: 403 }),
    );
    pending.resolve();
    await view.findAllByText(refused);
    expect(form).toMatchObject({ value: "Samedi" });
    expect(field.textContent).toBe("soir");
    await view.findByRole(
      "button",
      { name: "Reload conversation" },
      { timeout: 3000 },
    );
    expect((await reessayer()).textContent).toBe("Date: Samedi soir");
    await masquer(403);
    expect((await reessayer()).textContent).toBe("Date: Samedi soir");
    expect(answers).toHaveLength(1);
    expect(runs).toBe(0);
  } finally {
    pending.resolve();
  }
}, 10000);

test("#1113 : si le formulaire a disparu au moment du 503, la réponse revient devant le brouillon", async () => {
  const pending = Promise.withResolvers<void>();
  question = pending.promise;
  questionnaire = true;
  try {
    const { view, user, field, masquer, reessayer } = await sujetOuvert();
    await user.type(
      await view.findByRole("textbox", { name: /Date/ }),
      "Samedi",
    );
    await user.click(view.getByRole("button", { name: "Send answer" }));
    await waitFor(() => expect(answers).toHaveLength(1));
    await user.type(field, "soir");
    await masquer(403);
    pending.resolve();
    await waitFor(() => expect(field.textContent).toBe("Date: Samedi soir"));
    expect((await reessayer()).textContent).toBe("Date: Samedi soir");
    expect(answers).toHaveLength(1);
    expect(runs).toBe(0);
  } finally {
    pending.resolve();
  }
});

test("#1113 : le questionnaire fermé rend lui aussi les mots si le sujet devient inactif", async () => {
  const pending = Promise.withResolvers<void>();
  question = pending.promise;
  outcome = "continueHere";
  questionnaire = true;
  try {
    const { view, user, field } = await sujetOuvert();
    await user.type(
      await view.findByRole("textbox", { name: /Date/ }),
      "Samedi",
    );
    await user.click(view.getByRole("button", { name: "Send answer" }));
    await waitFor(() => expect(answers).toHaveLength(1));
    await user.type(field, "soir");
    await act(async () => {
      queryClient.setQueryData(channelKeys.detail(channel.id), {
        ...channel,
        active: false,
      });
      pending.resolve();
    });
    await waitFor(() => expect(field.textContent).toBe("Date: Samedi soir"));
    expect(view.getByText(/question is closed/i)).toBeTruthy();
    expect([runs, activities, starts]).toEqual([0, 0, 0]);
  } finally {
    pending.resolve();
  }
});

test("#1113 : une réponse encore en pause ne ferme pas la question sur un fil devenu inactif", async () => {
  question = Promise.resolve();
  outcome = "continueHere";
  try {
    const { view, user, field } = await sujetOuvert();
    await view.findByText("Quelle date ?");
    act(() => onlineManager.setOnline(false));
    await user.type(field, "Dimanche{Enter}");
    await waitFor(() =>
      expect(
        queryClient
          .getMutationCache()
          .getAll()
          .some((m) => m.state.isPaused),
      ).toBe(true),
    );
    await act(async () => {
      queryClient.setQueryData(channelKeys.detail(channel.id), {
        ...channel,
        active: false,
      });
      queryClient.setQueryData(channelKeys.detail(channel.id), channel);
      onlineManager.setOnline(true);
      await queryClient.resumePausedMutations();
    });
    await waitFor(() => expect(field.textContent).toBe("Dimanche"));
    expect(answers).toHaveLength(0);
    expect([runs, activities, starts]).toEqual([0, 0, 0]);
    expect(view.queryByText(/question is closed/i)).toBeNull();
  } finally {
    onlineManager.setOnline(true);
  }
});

test("#1113 : une réponse déjà en file sur le serveur ne repart pas au retour de l'accès", async () => {
  const pending = Promise.withResolvers<void>();
  question = pending.promise;
  outcome = "queued";
  try {
    const { view, user, field, masquer, reessayer } = await sujetOuvert();
    await view.findByText("Quelle date ?");
    await user.type(field, "Vendredi{Enter}");
    await waitFor(() => expect(answers).toHaveLength(1));
    await masquer(403);
    pending.resolve();
    await waitFor(() => expect(question).toBeUndefined());
    const again = await reessayer();
    expect(again.textContent).toBe("");
    expect(await view.findByText("Vendredi")).toBeTruthy();
    expect(view.queryByText(/question is closed/i)).toBeNull();
    expect([runs, activities, starts]).toEqual([0, 0, 0]);
  } finally {
    pending.resolve();
  }
});

test.each(["sur place", "après navigation", "retour tardif hors du fil"])(
  "#1113 : une réponse partie au retour du réseau reste en attente après un refus de lecture (%s)",
  async (where) => {
    const pending = Promise.withResolvers<void>();
    question = pending.promise;
    outcome = "continueHere";
    const previous = window.confirm;
    let confirmations = 0;
    window.confirm = () => {
      confirmations++;
      return true;
    };
    function network(online: boolean) {
      Object.defineProperty(window.navigator, "onLine", {
        configurable: true,
        get: () => online,
      });
      window.dispatchEvent(new Event(online ? "online" : "offline"));
    }
    try {
      const { view, user, field, masquer, reessayer, router } =
        await sujetOuvert();
      await view.findByText("Quelle date ?");
      await act(async () => network(false));
      await user.type(field, "Mardi{Enter}");
      await view.findByText("Mardi");
      expect(answers).toHaveLength(0);
      await act(async () => network(true));
      await waitFor(() => expect(answers).toHaveLength(1));
      await masquer(403);
      const leave = async () => {
        await act(() => router.navigate({ to: "/" }));
        await view.findByText("Home page");
      };
      if (where === "retour tardif hors du fil") {
        await leave();
        pending.resolve();
        await waitFor(() => expect(waitingIn(channel.id)?.held).toBe(true));
        lecture = 200;
      } else {
        pending.resolve();
        await waitFor(() =>
          expect(view.container.textContent).toContain(
            "The question is closed",
          ),
        );
        await reessayer();
        if (where === "après navigation") await leave();
      }
      if (where !== "sur place") {
        await act(async () => router.history.back());
        await view.findByText("Compte rendu confidentiel");
        await waitFor(() => expect(joins).toBe(2));
      }
      expect(confirmations).toBe(where === "retour tardif hors du fil" ? 1 : 0);
      expect(await view.findByText("Mardi")).toBeTruthy();
      expect(
        view.queryByText(/waiting answer belongs to another question/),
      ).toBeNull();
      await act(async () => {
        signalActivite(false);
        network(false);
        network(true);
      });
      expect([runs, activities, starts]).toEqual([0, 0, 0]);
      expect(answers).toHaveLength(1);
      await user.type(
        view.getByRole("textbox", { name: "Message" }),
        "matin{Enter}",
      );
      await waitFor(() => expect(runs).toBe(1));
      expect(lastWords).toBe("Mardi\nmatin");
      expect(answers).toHaveLength(1);
    } finally {
      window.confirm = previous;
      pending.resolve();
      network(true);
    }
  },
);

test("#1125 : rouvrir le fil après un refus ne renvoie pas la réponse hors ligne", async () => {
  question = Promise.resolve();
  const network = (online: boolean) => {
    Object.defineProperty(window.navigator, "onLine", {
      configurable: true,
      value: online,
    });
    window.dispatchEvent(new Event(online ? "online" : "offline"));
  };
  try {
    const { view, user, field, router } = await sujetOuvert();
    await view.findByText("Quelle date ?");
    await act(async () => network(false));
    await user.type(field, "Mardi{Enter}");
    await view.findByText("Mardi");
    await act(async () => network(true));
    await view.findByText(refused);
    expect(answers).toHaveLength(1);
    await act(() => router.navigate({ to: "/" }));
    await view.findByText("Home page");
    await act(async () => router.history.back());
    await view.findByText("Compte rendu confidentiel");
    await waitFor(() => expect(joins).toBe(2));
    await view.findByText("Mardi");
    await act(async () => {
      network(false);
      network(true);
    });
    expect(answers).toHaveLength(1);
    expect(runs).toBe(0);
    outcome = "queued";
    await user.type(
      view.getByRole("textbox", { name: "Message" }),
      "matin{Enter}",
    );
    await waitFor(() => expect(answers).toHaveLength(2));
    expect(answers[1]).toMatchObject({ response: "Mardi\nmatin" });
    expect(runs).toBe(0);
  } finally {
    network(true);
  }
});

test("#1113 : quitter un sujet encore accessible n'interrompt pas la réponse", async () => {
  const pending = Promise.withResolvers<void>();
  question = pending.promise;
  outcome = "continueHere";
  const previous = window.confirm;
  let confirmations = 0;
  window.confirm = () => {
    confirmations++;
    return true;
  };
  try {
    const { view, router, user, field } = await sujetOuvert();
    await view.findByText("Quelle date ?");
    await user.type(field, "Lundi{Enter}");
    await waitFor(() => expect(answers).toHaveLength(1));
    await act(() => router.navigate({ to: "/" }));
    await view.findByText("Home page");
    expect(confirmations).toBe(1);
    pending.resolve();
    await waitFor(() => expect(runs).toBe(1));
    expect(lastWords).toBe(
      "In response to your question: Quelle date ?\n\nLundi",
    );
    expect(answers).toHaveLength(1);
  } finally {
    pending.resolve();
    window.confirm = previous;
  }
});

test("#1106 : le brouillon masqué ne passe pas à la session suivante", async () => {
  const { user, field, masquer, reessayer } = await sujetOuvert();
  await user.type(field, "Brouillon privé");
  await masquer(503);
  forgetOfflineOutbox();
  const again = await reessayer();
  expect(again.textContent).toBe("");
  expect(again).not.toBe(field);
  expect(runs).toBe(0);
});

test("la conversation garde le volet fermé quand le profil refuse le poste, même avec watch", async () => {
  script = async (send) => {
    send("replay_complete", { latestEventId: null });
    send("stream_idle", { latestEventId: null });
  };
  history = () => NativeResponse.json({ messages: [] });
  queryClient.setQueryData(channelKeys.detail(channel.id), channel);
  const rights = {
    visibility: "private" as const,
    canManage: true,
    canUseComputer: false,
  };
  const id = "join-bot";
  profile = { id, ...rights };
  queryClient.setQueryData(agentKeys.detail(id), profile);
  const { view } = drawConversation("?watch=true");
  const button = await view.findByRole("button", {
    name: "Computer unavailable",
    description: "You don't have access to this Bot's computer.",
  });
  const reader = view.getByText(
    "You don't have access to this Bot's computer.",
  );
  expect(button.getAttribute("aria-describedby")).toBe(reader.id);
  expect(reader.checkVisibility()).toBe(true);
  expect(button.getAttribute("aria-disabled")).toBe("true");
  const user = userEvent.setup({ document });
  const settings = view.getByRole("button", {
    name: "This conversation's Bot",
  });
  settings.focus();
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(button);
  await user.keyboard("{Enter}[Space]");
  await user.click(button);
  expect(view.queryByRole("region", { name: "Computer sidebar" })).toBeNull();
  // Le droit du poste change, le fil et son URL restent les mêmes.
  profile = {
    id,
    visibility: "private",
    canManage: false,
    canUseComputer: true,
  };
  await act(() => {
    queryClient.setQueryData(agentKeys.detail(id), profile);
  });
  expect(
    await view.findByRole("region", { name: "Computer sidebar" }),
  ).toBeTruthy();
});

test("la reprise du relais suit le droit du poste dans le fil, même pour un ancien profil", async () => {
  script = async (send) => {
    send("replay_complete", { latestEventId: null });
    send("stream_idle", { latestEventId: null });
  };
  history = () =>
    NativeResponse.json({
      messages: [
        {
          id: "demande",
          role: "user",
          content: "Préparer le compte rendu fictif.",
        },
        {
          id: "relais",
          role: "assistant",
          toolCalls: [
            {
              id: "aide-fictive",
              type: "function",
              function: {
                name: "computer_request_help",
                arguments: '{"reason":"Vérifier le compte rendu."}',
              },
            },
          ],
        },
      ],
    });
  queryClient.setQueryData(channelKeys.detail(channel.id), channel);
  profile = { ...initialProfile, canUseComputer: false };
  const changerDroit = () =>
    act(() => {
      queryClient.setQueryData(agentKeys.detail(profile.id), profile);
    });
  let rendreProfil!: () => void;
  attenteProfil = new Promise<void>((resolve) => {
    rendreProfil = resolve;
  });
  const { view } = drawConversation();
  await view.findByText("Préparer le compte rendu fictif.");
  expect(
    view.queryByRole("button", { name: "Computer unavailable" }),
  ).toBeNull();
  expect(appelsPoste).toEqual([]);

  rendreProfil();
  await view.findByRole("button", { name: "Computer unavailable" });
  await new Promise((resolve) => setTimeout(resolve, 1100));
  expect(appelsPoste).toEqual([]);
  expect(view.queryByRole("button", { name: "Resume task" })).toBeNull();

  // Le serveur historique ne donnait pas de droit explicite pour ce collègue public.
  profile = { id: profile.id, visibility: "public", canManage: false };
  await changerDroit();
  expect(await view.findByRole("button", { name: "Resume task" })).toBeTruthy();
  expect(appelsPoste).toContain("/api/computers/join-bot/control");

  profile = { ...profile, canUseComputer: false };
  await changerDroit();
  await view.findByRole("button", { name: "Computer unavailable" });
  expect(view.queryByRole("button", { name: "Resume task" })).toBeNull();
  const avant = appelsPoste.length;
  // Au-delà du délai de relecture du relais, le poste reste au repos.
  await new Promise((resolve) => setTimeout(resolve, 1100));
  expect(appelsPoste).toHaveLength(avant);
});

test("a reply is shown once and whole after leaving its conversation and coming back while the Bot answers", async () => {
  const start = askPersonReplayStart(channel.threadId);
  const end = askPersonReplayEnd(channel.threadId);
  script = async (send, join) => {
    // Each join replays the turn so far. The first is left while the Bot is still answering; the
    // second carries the rest of the reply, later than the join's deadline.
    sending(send, start);
    send("replay_complete", { latestEventId: `event-${start.length - 1}` });
    if (join === 1) return;
    await new Promise((resolve) => setTimeout(resolve, 2500));
    sending(send, end, start.length);
    send("stream_idle", {
      latestEventId: `event-${start.length + end.length - 1}`,
    });
  };
  // The store, read meanwhile, holds the reply as far as it has got.
  history = () =>
    NativeResponse.json({ messages: askPersonStored("asked", ASKED_SO_FAR) });
  roster("2026-11-08T00:00:01.000Z", "Ask me which colour of apple");
  queryClient.setQueryData(channelKeys.detail(channel.id), channel);

  const { router, view } = drawConversation();
  await view.findByText(ASKED_SO_FAR, undefined, { timeout: 4000 });

  // The person goes elsewhere in the app while the Bot is still answering, and comes back.
  await act(() => router.navigate({ to: "/" }));
  await view.findByText("Home page");
  let release: () => void = () => {};
  joinHeld = new Promise((resolve) => {
    release = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    joinReached = resolve;
  });
  await act(async () => router.history.back());
  await act(() => reached);
  // The Bot's question lands in the roster while the conversation is joining again.
  await announce(
    "2026-11-08T00:00:02.000Z",
    "A question needs your answer: Which colour of apple do you prefer?",
  );
  await sleep(300);
  joinHeld = null;
  await act(async () => release());

  await waitFor(
    () => expect(shown(view.container, ASKED_TEXT)).toBeGreaterThanOrEqual(1),
    { timeout: 6000 },
  );
  await sleep(300);
  expect(
    core
      ?.getAgent(`channel:${channel.id}`)
      ?.messages.filter((message) => message.role === "assistant")
      .map((message) => message.content),
  ).toEqual([ASKING_TEXT, ASKED_TEXT]);
  expect(shown(view.container, ASKING_TEXT)).toBe(1);
  expect(shown(view.container, ASKED_TEXT)).toBe(1);
}, 20_000);

test("the answers a step was still waiting on reach a conversation opened part way through it", async () => {
  // 20 lookups sent in one step, 11 answered and 9 still running. The gateway replays that later
  // than the join's deadline, as a busy one does, then carries the 9 answers and the Bot's reply
  // live, and says the thread is idle once the turn is over.
  const start = lookupsReplayStart(channel.threadId);
  const end = lookupsReplayEnd(channel.threadId);
  script = async (send) => {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    sending(send, start);
    send("replay_complete", { latestEventId: `event-${start.length - 1}` });
    await new Promise((resolve) => setTimeout(resolve, 500));
    sending(send, end, start.length);
    send("stream_idle", {
      latestEventId: `event-${start.length + end.length - 1}`,
    });
  };
  // The store, read on opening, holds the answers that were in by then.
  history = () =>
    NativeResponse.json({ messages: lookupsStored("asked", ANSWERED_EARLY) });
  // And the roster says the Bot is working in this conversation.
  roster("2026-11-08T00:00:01.000Z", "Planning the cycle");
  queryClient.setQueryData<ChannelCache>(channelKeys.list(), (cache) =>
    cache
      ? {
          ...cache,
          pages: cache.pages.map((page) => ({
            ...page,
            channels: page.channels.map((row) => ({ ...row, busy: true })),
          })),
        }
      : cache,
  );

  const view = opened();
  await view.findByText(ANSWER_TEXT, undefined, { timeout: 6000 });
  // Every lookup has its own answer in the conversation, none of them made up.
  const answers = new Map(
    (core?.getAgent(`channel:${channel.id}`)?.messages ?? []).flatMap(
      (message) =>
        message.role === "tool"
          ? [[message.toolCallId, String(message.content)] as const]
          : [],
    ),
  );
  expect(LOOKUPS.map((lookup) => answers.get(lookup.id))).toEqual(
    LOOKUPS.map((_, index) => answerOf(index)),
  );
}, 15_000);

test("#1833 : la mention d'un homonyme du catalogue ouvre bien un premier compte rendu", async () => {
  script = async (send) => {
    send("replay_complete", { latestEventId: null });
    send("stream_idle", { latestEventId: null });
  };
  // L'écran affiche « Courrier (catalogue) » ; la mention, elle, écrit « Courrier ».
  collegues = [{ ...initialProfile, name: "Courrier", rangCatalogue: 0 }];
  history = () =>
    NativeResponse.json({
      messages: [
        {
          id: "demande",
          role: "user",
          content: [
            { type: "text", text: `@Courrier ${MINUTES_REQUEST_FR}` },
            {
              type: "document",
              source: { type: "url", value: PIECE },
              metadata: { filename: "littoral.vtt" },
            },
          ],
        },
        {
          id: "brouillon",
          role: "assistant",
          content: "Diffusion : Idriss et Paul.",
        },
      ],
    });
  queryClient.setQueryData(channelKeys.detail(channel.id), channel);
  const { view } = drawConversation();
  await view.findAllByText("Courrier (catalogue)");
  expect(
    await view.findByText(/^Before sending, check who may receive/),
  ).toBeTruthy();
});

/**
 * Escouade (#2130) : le premier message envoyé avec une pièce est dans la file du serveur, et part de
 * là. Ouvre le sujet comme après cet envoi, fil vide, et relève chaque nombre d'exemplaires affichés.
 */
function ouvrirApresEnvoi() {
  queueState = "pending";
  history = () => NativeResponse.json({ messages: [] });
  script = async (send) =>
    sending(send, [
      { type: "RUN_STARTED", threadId: channel.threadId, runId: "vide" },
      { type: "RUN_FINISHED", threadId: channel.threadId, runId: "vide" },
    ]);
  stashSentFirstMessage(channel.id, originalRow.text);
  const view = opened();
  const releves = new Set([shown(view.container, originalRow.text)]);
  const observateur = new MutationObserver(() =>
    releves.add(shown(view.container, originalRow.text)),
  );
  observateur.observe(view.container, { childList: true, subtree: true });
  return { view, releves, observateur };
}

test("#2130 : le premier message, en file puis pris, n'est jamais ni absent ni en double, et part une fois", async () => {
  const prise = Promise.withResolvers<void>();
  const tour = Promise.withResolvers<void>();
  claimHeld = prise.promise;
  runHeld = tour.promise;
  const { view, releves, observateur } = ouvrirApresEnvoi();
  try {
    await waitFor(() => expect(claims).toHaveLength(1), { timeout: 4000 });
    await sleep(50);
    prise.resolve();
    await waitFor(() => expect(runs).toBe(1), { timeout: 4000 });
    await sleep(50);
    expect(lastWords).toBe(originalRow.text);
    expect(shown(view.container, originalRow.text)).toBe(1);
    expect([...releves]).toEqual([1]);
    expect(claims).toHaveLength(1);
  } finally {
    observateur.disconnect();
    prise.resolve();
    tour.resolve();
  }
});

test("#2130 : retiré de la file, le premier message quitte l'écran et ne part pas", async () => {
  // Le serveur dit le fil au travail : la ligne attend, et la personne peut la retirer.
  serverWorking = true;
  const { view, releves, observateur } = ouvrirApresEnvoi();
  try {
    const user = userEvent.setup({ document });
    const retirer = await view.findByRole("button", { name: /Remove/ });
    expect([...releves]).toEqual([1]);
    await user.click(retirer);
    await waitFor(() =>
      expect(shown(view.container, originalRow.text)).toBe(0),
    );
    await sleep(100);
    expect(shown(view.container, originalRow.text)).toBe(0);
    expect(claims).toHaveLength(0);
    expect(runs).toBe(0);
  } finally {
    observateur.disconnect();
  }
});
