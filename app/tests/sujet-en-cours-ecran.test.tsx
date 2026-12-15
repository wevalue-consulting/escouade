// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { QueuedMessageWire } from "@openbot/shared/file-d-attente";
import { DEFAULT_USER_PREFERENCES } from "@openbot/shared/user-preferences";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AgentProfile } from "@/lib/agents/queries";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import {
  type ChannelActivityEvent,
  followSubjects,
  useChannelEvents,
} from "@/lib/channels/use-channel-events";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as ChannelRoute } from "@/routes/_authed/_app/channel/$channelId";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#505, spec 15 §2) : l'écran d'un sujet, la vraie route `/channel/$channelId`.
 *
 * Ce que la route passe à ce qu'elle dessine, et que les tests des pièces seules ne voient pas :
 *
 * - un sujet ouvert est marqué lu où qu'il ait été ouvert, Sujets compris, et le point de **Sujets**
 *   comme le « Non lu » de sa ligne s'éteignent sans relire la liste (le parcours de la revue de la
 *   PR 761 : s1 non lu, ouvert depuis s2, puis retour à s2) ;
 * - une réponse lue à l'écran n'allume pas le point quand la personne passe à un autre sujet ;
 * - par la WebSocket, une réponse arrivée dans un autre sujet allume le point, et un nom donné au
 *   sujet à l'écran fait relire son titre dans l'en-tête (#781) ;
 * - les cartes de validation disent « Pour ce sujet » dans un sujet, et jamais dans la conversation
 *   d'une tâche confiée ; le panneau dit « Ce sujet » ou « Cette conversation » de même.
 *
 * Seuls `fetch` et la WebSocket sont simulés : la route, le fournisseur de la conversation, les
 * composants et le cache sont les vrais.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  queryClient.clear();
  waiting = [];
  asking = null;
  responses = [];
  voiceOn = false;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = globalThis.fetch;
const NativeResponse = globalThis.Response;
/** Chaque demande faite, `MÉTHODE chemin?requête`, dans l'ordre. */
let requests: string[] = [];
/** Ce que l'écran a rapporté au serveur (`POST …/activity`), dans l'ordre. */
let reported: { channelId: string; body: Record<string, unknown> }[] = [];
/** Ce qui attend sur le serveur, écrit pendant un tour : l'onglet le prend d'un coup. */
let waiting: QueuedMessageWire[] = [];
/** La question du collègue IA qui attend la personne dans cette conversation, ou rien. */
let asking: { channelId: string; threadId: string } | null = null;
/** Les réponses envoyées à cette question, dans l'ordre. */
let responses: Record<string, unknown>[] = [];
/** Le service vocal est branché sur ce déploiement. */
let voiceOn = false;
const QUESTION = "Which year should the budget cover?";

function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** Un tour du collègue IA, tel que le serveur le diffuse : il répond, et finit. */
function answers(input: { threadId: string; runId: string }) {
  const messageId = `reply-${input.runId}`;
  return sse([
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId, delta: "Noted." },
    { type: "TEXT_MESSAGE_END", messageId },
    { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
  ]);
}

const BOT: AgentProfile = {
  id: "expenses",
  name: "Expenses",
  title: "Finance",
  roleDescription: "Receipts.",
  avatarSeed: "e",
  visibility: "private",
  endpoint: null,
  builtIn: true,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: true,
  mine: true,
};

function subject(
  id: string,
  over: Partial<ChannelSummary> = {},
): ChannelSummary {
  return {
    id,
    name: "Expenses",
    agentIds: ["expenses"],
    threadId: `thread-${id}`,
    active: true,
    lastMessageAt: "2026-12-08T09:00:00.000Z",
    summary: null,
    lastMessage: "Done.",
    lastMessageAgentId: "expenses",
    createdAt: "2026-12-01T09:00:00.000Z",
    pinned: false,
    lastReadAt: "2026-12-08T10:00:00.000Z",
    canRename: true,
    ...over,
  };
}

/** Une demande en attente dans ce fil, comme `GET /api/approvals` la rend. */
function inbox(threadId: string | null) {
  return {
    enabled: false,
    rules: [],
    teamRules: [],
    questions: asking
      ? [
          {
            id: "q-1",
            botId: "expenses",
            conversationBotId: "expenses",
            ...asking,
            question: QUESTION,
            createdAt: "2026-12-08T09:00:00Z",
          },
        ]
      : [],
    conversationGrants: [],
    requests: threadId
      ? [
          {
            id: "r0",
            status: "pending",
            createdAt: "2026-12-08T09:00:00Z",
            action: {
              actorId: "me",
              botId: "expenses",
              toolRef: "computer_write_file",
              effect: "write",
              scope: "workspace",
              threadId,
              runId: "run-1",
              toolCallId: "r0-call",
              actionDigest: "digest-1",
              args: { path: "notes.md" },
              target: null,
              policy: {
                behaviour: "ask",
                source: "personal_rule",
                reason: "A rule asks before this kind of action.",
              },
            },
          },
        ]
      : [],
  };
}

/**
 * Le serveur de ces tests : les sujets de `expenses`, une barre de gauche qui ne les tient pas (ils
 * sont plus loin que ses pages chargées), et une demande en attente dans le fil `waitingIn`.
 */
function serving(subjects: ChannelSummary[], waitingIn: string | null = null) {
  requests = [];
  reported = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        "http://localhost:3010",
      );
      const path = `${url.pathname}${url.search}`;
      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");
      requests.push(`${method} ${path}`);
      const { pathname } = url;
      const body = async () =>
        JSON.parse(
          typeof init?.body === "string"
            ? init.body
            : input instanceof Request
              ? await input.clone().text()
              : "{}",
        ) as Record<string, unknown>;
      if (pathname.endsWith("/run"))
        return answers((await body()) as { threadId: string; runId: string });
      const activity = pathname.match(/^\/api\/channels\/([^/]+)\/activity$/);
      if (activity) {
        reported.push({ channelId: activity[1] ?? "", body: await body() });
        return new NativeResponse(null, { status: 204 });
      }
      if (/^\/api\/channels\/[^/]+\/queue$/.test(pathname) && method === "GET")
        return NativeResponse.json({ messages: waiting, working: false });
      if (/^\/api\/channels\/[^/]+\/queue\/claim$/.test(pathname)) {
        const taken = waiting;
        waiting = [];
        return NativeResponse.json({
          claimed: taken.length
            ? { messageId: "prise-1", messages: taken }
            : null,
        });
      }
      if (/^\/api\/channels\/[^/]+\/queue\/(settle|release)$/.test(pathname))
        return new NativeResponse(null, { status: 204 });
      // Le fournisseur de la conversation : ce collègue IA, et un fil sans rien.
      if (pathname.endsWith("/api/copilotkit/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { expenses: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (pathname.endsWith("/connect"))
        return new NativeResponse("", {
          headers: { "content-type": "text/event-stream" },
        });
      if (/\/threads\/[^/]+\/messages$/.test(pathname))
        return NativeResponse.json({ messages: [] });
      if (pathname === "/api/agents")
        return NativeResponse.json({ agents: [] });
      if (pathname === "/api/agents/expenses")
        return NativeResponse.json({ agent: BOT });
      if (pathname === "/api/me")
        return NativeResponse.json({
          user: {
            id: "me",
            email: "maya@example.com",
            name: "Maya",
            role: "user",
            onboarding: { completedAt: "2026-12-01T00:00:00Z", step: 4 },
          },
        });
      if (pathname === "/api/settings/preferences")
        return NativeResponse.json({
          preferences: {
            ...DEFAULT_USER_PREFERENCES,
            approvalCardExplained: true,
          },
        });
      if (pathname === "/api/approvals")
        return NativeResponse.json(inbox(waitingIn));
      // Comme le serveur : une réponse donnée dans la conversation, à l'arrêt, y continue.
      if (pathname === "/api/approvals/questions/q-1/respond") {
        const answer = await body();
        responses.push(answer);
        asking = null;
        return NativeResponse.json(
          answer.inConversation === true
            ? { id: "q-1", continueHere: true }
            : { id: "q-1", queued: true },
        );
      }
      // Le service vocal, quand il est branché : un appel WebRTC, sans conversation vocale passée.
      if (voiceOn && pathname === "/api/capabilities")
        return NativeResponse.json({ voice: true });
      if (voiceOn && pathname === "/api/voice/sessions" && method === "GET")
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (voiceOn && pathname === "/api/voice/config")
        return NativeResponse.json({ transport: "webrtc" });
      if (voiceOn && pathname === "/api/voice/calls")
        return NativeResponse.json({ transport: "webrtc", sdp: "v=0" });
      if (pathname.startsWith("/api/channels/current"))
        return NativeResponse.json({ channelId: subjects[0]?.id ?? null });
      if (method === "GET" && pathname === "/api/channels")
        return NativeResponse.json({
          channels: url.searchParams.get("alone") === "true" ? subjects : [],
          nextCursor: null,
        } satisfies ChannelPage);
      const read = pathname.match(/^\/api\/channels\/([^/]+)$/);
      if (method === "GET" && read) {
        const found = subjects.find((row) => row.id === read[1]);
        if (!found)
          return NativeResponse.json({ error: "not found" }, { status: 404 });
        const channel: AgentChannel = {
          id: found.id,
          name: found.name,
          agentIds: found.agentIds,
          threadId: found.threadId,
          active: true,
          lastMessageAt: found.lastMessageAt,
          title: found.summary,
          task: found.task === true,
        };
        return NativeResponse.json({ channel });
      }
      if (/^\/api\/channels\/[^/]+\/(read|busy|queue\/alive)$/.test(pathname))
        return new NativeResponse(null, { status: 204 });
      return NativeResponse.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
}

/**
 * La racine de l'application tient la WebSocket des conversations (`useChannelEvents`, monté par
 * la barre de gauche) : `events` la branche ici aussi, sur la socket simulée du test.
 */
function WithEvents() {
  useChannelEvents();
  return <Outlet />;
}

/** La vraie route d'une conversation, sous une racine qui sait l'accueil et `/channel/new`. */
function openScreen(at: string, { events = false } = {}) {
  const root = createRootRouteWithContext<RouterContext>()({
    component: events ? WithEvents : Outlet,
  });
  const home = createRoute({
    path: "/",
    getParentRoute: () => root,
    component: () => <p>Home</p>,
  });
  const blank = createRoute({
    path: "/channel/new",
    getParentRoute: () => root,
    component: () => <p>New conversation</p>,
  });
  const screen = (
    ChannelRoute as unknown as {
      update: (options: unknown) => typeof ChannelRoute;
    }
  ).update({
    id: "/channel/$channelId",
    path: "/channel/$channelId",
    getParentRoute: () => root,
  });
  const router = createRouter({
    routeTree: root.addChildren([home, blank, screen]),
    history: createMemoryHistory({ initialEntries: [at] }),
    context: { queryClient },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost:3010/api/copilotkit">
        <RouterProvider router={router as never} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  return Object.assign(view, { router, user: userEvent.setup({ document }) });
}

const SUBJECT_LIST = "GET /api/channels?agentId=expenses&alone=true";
const DOT = "Topics, another topic has an unread message";

const topicsButton = (view: ReturnType<typeof openScreen>) =>
  view.findByRole("button", { name: /^Topics/ });

async function openTopics(view: ReturnType<typeof openScreen>) {
  await view.user.click(await topicsButton(view));
  await view.findByRole("heading", { name: "Topics" });
  return view.container.ownerDocument.body;
}

const rowOf = (body: HTMLElement, id: string) => {
  const found = body.querySelector<HTMLElement>(`[data-subject="${id}"]`);
  if (!found) throw new Error(`no row ${id}`);
  return found;
};

async function topicsSays(view: ReturnType<typeof openScreen>, label: string) {
  await waitFor(async () =>
    expect((await topicsButton(view)).getAttribute("aria-label")).toBe(label),
  );
}

describe("un sujet ouvert est marqué lu, où qu'il ait été ouvert", () => {
  test("a topic opened from Topics is marked read, and the dot and its Unread go off back on the other topic, with no reload", async () => {
    /*
     * Le serveur de ce test rend toujours s1 non lu, même relu après la lecture : seul ce que
     * l'écran corrige dans son cache peut éteindre le point. Sans quoi une relecture de la liste,
     * quand Sujets revient après le chargement de s1, pourrait le faire à sa place, selon l'ordre où
     * les réponses arrivent.
     */
    serving([
      subject("s1", {
        summary: "Budget 2027",
        lastReadAt: "2026-11-30T09:00:00.000Z",
      }),
      subject("s2", {
        summary: "Receipts",
        lastMessageAt: "2026-12-07T09:00:00.000Z",
      }),
    ]);
    const view = openScreen("/channel/s2");
    await topicsSays(view, DOT);

    // La personne ouvre s1 depuis Sujets : s1 n'est pas dans les pages chargées de la barre.
    let body = await openTopics(view);
    await view.user.click(within(rowOf(body, "s1")).getByRole("link"));
    await waitFor(() =>
      expect(requests).toContain("PUT /api/channels/s1/read"),
    );
    expect(view.router.state.location.pathname).toBe("/channel/s1");

    // Puis revient à s2, par Sujets encore.
    body = await openTopics(view);
    await view.user.click(within(rowOf(body, "s2")).getByRole("link"));
    await waitFor(() =>
      expect(view.router.state.location.pathname).toBe("/channel/s2"),
    );
    await topicsSays(view, "Topics");
    body = await openTopics(view);
    expect(rowOf(body, "s1").textContent).not.toContain("Unread");
    expect(
      view.container.querySelector('[data-slot="subjects-unread"]'),
    ).toBeNull();
  });

  test("a reply read on screen doesn't light the dot when the person moves to another topic", async () => {
    serving([
      subject("s1", { summary: "Budget 2027" }),
      subject("s2", {
        summary: "Receipts",
        lastMessageAt: "2026-12-07T09:00:00.000Z",
      }),
    ]);
    // s2, puis s1 depuis Sujets : les deux sujets sont lus, et l'écran les connaît.
    const view = openScreen("/channel/s2");
    await topicsSays(view, "Topics");
    const body = await openTopics(view);
    await view.user.click(within(rowOf(body, "s1")).getByRole("link"));
    await topicsSays(view, "Topics");
    expect(view.router.state.location.pathname).toBe("/channel/s1");
    // Sujets, revenu une fois s1 chargé, a relu la liste : la relecture est finie.
    await waitFor(() =>
      expect(
        queryClient.isFetching({ queryKey: channelKeys.subjectLists() }),
      ).toBe(0),
    );
    await settleReactWork();

    // Le collègue IA répond dans le sujet à l'écran : l'évènement avance sa ligne dans la liste.
    act(() =>
      followSubjects(queryClient, {
        channelId: "s1",
        lastMessage: "Here is the budget.",
        lastMessageAt: new Date(Date.now() + 60_000).toISOString(),
        lastMessageAgentId: "expenses",
      }),
    );
    await waitFor(() =>
      expect(requests).toContain("PUT /api/channels/s1/read"),
    );

    // La personne l'a lue à l'écran, puis passe à s2 : rien n'est relu, et le point reste éteint.
    const reads = requests.filter((request) => request === SUBJECT_LIST).length;
    await view.user.click(
      within(rowOf(await openTopics(view), "s2")).getByRole("link"),
    );
    await waitFor(() =>
      expect(view.router.state.location.pathname).toBe("/channel/s2"),
    );
    await settleReactWork();
    await topicsSays(view, "Topics");
    expect(
      view.container.querySelector('[data-slot="subjects-unread"]'),
    ).toBeNull();
    expect(requests.filter((request) => request === SUBJECT_LIST)).toHaveLength(
      reads,
    );
  });
});

/*
 * LA WEBSOCKET. Les tests plus haut appellent `followSubjects` eux-mêmes ; ici, l'évènement passe par la
 * socket des conversations, que `useChannelEvents` écoute, comme dans l'application. Sans ce
 * branchement, le point de Sujets ne s'allumait qu'au chargement de la liste, et l'en-tête ne relisait
 * pas le titre du sujet (revue de la PR 761, #781).
 */
describe("ce que la WebSocket fait à l'écran d'un sujet", () => {
  /** La socket des conversations, côté navigateur : le serveur y dit ce qui arrive. */
  class ServerSocket {
    static opened: ServerSocket[] = [];
    readyState = 1;
    onopen: ((event: Event) => void) | null = null;
    onclose: ((event: CloseEvent) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    onmessage: ((event: MessageEvent) => void) | null = null;
    constructor(readonly url: string | URL) {
      ServerSocket.opened.push(this);
    }
    close() {}
    send() {}
    says(event: ChannelActivityEvent & { memberIds: string[] }) {
      this.onmessage?.(
        new MessageEvent("message", { data: JSON.stringify(event) }),
      );
    }
  }
  const NativeSocket = globalThis.WebSocket;
  beforeAll(() => {
    globalThis.WebSocket = ServerSocket as unknown as typeof WebSocket;
  });
  afterEach(() => {
    ServerSocket.opened = [];
  });
  afterAll(() => {
    globalThis.WebSocket = NativeSocket;
  });

  /** L'écran de s1, la socket ouverte et la liste des sujets lue : ce qui arrive ensuite vient d'elle. */
  async function openWithSocket(subjects: ChannelSummary[]) {
    serving(subjects);
    const view = openScreen("/channel/s1", { events: true });
    await topicsSays(view, "Topics");
    await waitFor(() => expect(ServerSocket.opened).toHaveLength(1));
    await waitFor(() =>
      expect(
        queryClient.isFetching({ queryKey: channelKeys.subjectLists() }),
      ).toBe(0),
    );
    await settleReactWork();
    return { view, socket: ServerSocket.opened[0] as ServerSocket };
  }

  test("a reply that arrives in another topic lights the Topics dot, with no reload", async () => {
    const { view, socket } = await openWithSocket([
      subject("s1", { summary: "Budget 2027" }),
      subject("s2", {
        summary: "Receipts",
        lastMessageAt: "2026-12-07T09:00:00.000Z",
      }),
    ]);
    const reads = requests.filter((request) => request === SUBJECT_LIST).length;

    // Le collègue IA répond dans s2, pendant que la personne lit s1.
    act(() =>
      socket.says({
        channelId: "s2",
        memberIds: ["me"],
        lastMessage: "Here are the receipts.",
        lastMessageAt: new Date(Date.now() + 60_000).toISOString(),
        lastMessageAgentId: "expenses",
      }),
    );

    await topicsSays(view, DOT);
    // Allumé par l'évènement lui-même : la liste n'a pas été relue, et le serveur la dit toujours lue.
    expect(requests.filter((request) => request === SUBJECT_LIST)).toHaveLength(
      reads,
    );
  });

  test("a name given to the topic on screen is read again into the header", async () => {
    const shown = subject("s1", { summary: "Budget 2027" });
    const { view, socket } = await openWithSocket([shown]);
    const title = () =>
      view.container.querySelector('[data-slot="subject-title"]')?.textContent;
    await waitFor(() => expect(title()).toContain("Budget 2027"));

    // Renommé dans un autre onglet : le serveur le garde, et le dit par la socket.
    shown.summary = "Budget 2028";
    act(() =>
      socket.says({
        channelId: "s1",
        memberIds: ["me"],
        lastMessage: null,
        lastMessageAt: null,
        lastMessageAgentId: null,
        summary: "Budget 2028",
      }),
    );

    await waitFor(() => expect(title()).toContain("Budget 2028"));
  });
});

describe("les mots de l'écran : un sujet, ou la conversation d'une tâche confiée", () => {
  const choices = (view: ReturnType<typeof openScreen>) =>
    within(view.container.ownerDocument.body)
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("aria-label"));

  test("in a topic, the card says Allow for this topic, the panel This topic, and the header its title", async () => {
    serving([subject("s1", { summary: "Budget 2027" })], "thread-s1");
    const view = openScreen("/channel/s1?settings=true");
    const page = within(view.container.ownerDocument.body);

    await page.findAllByRole("radio");
    expect(choices(view)).toContain("Allow for this topic");
    expect(choices(view)).not.toContain("Allow for this conversation");
    expect(
      await page.findByRole("heading", { name: "This topic" }),
    ).toBeTruthy();
    expect(page.getByRole("button", { name: "Delete topic…" })).toBeTruthy();
    expect(
      view.container.querySelector('[data-slot="subject-title"]')?.textContent,
    ).toContain("Budget 2027");
  });

  /*
   * Escouade (#1456) : la tête de l'en-tête est cachée aux lecteurs d'écran ; le nom écrit à côté dit
   * à leur place qu'il s'agit d'un collègue IA, avant le titre du sujet.
   */
  test("the header says its Bot is a Bot, after its name and before the topic's title", async () => {
    serving([subject("s1", { summary: "Budget 2027" })]);
    const view = openScreen("/channel/s1");
    const header = () =>
      view.container.querySelector('[data-slot="conversation-header"]');
    await waitFor(() =>
      expect(
        header()?.querySelector('[data-slot="subject-title"]')?.textContent,
      ).toContain("Budget 2027"),
    );
    const name = within(header() as HTMLElement).getByText(BOT.name);
    expect(name.textContent).toBe(`${BOT.name}, Bot · Budget 2027`);
    expect(
      name.querySelector('[data-slot="colleague-kind"]')?.className,
    ).toContain("sr-only");
  });

  test("in a topic, the panel's Delete topic… names it by its title, not by its Bot", async () => {
    serving([subject("s1", { summary: "Budget 2027" })]);
    const view = openScreen("/channel/s1?settings=true");
    const page = within(view.container.ownerDocument.body);

    await view.user.click(
      await page.findByRole("button", { name: "Delete topic…" }),
    );

    expect(
      await page.findByRole("heading", { name: "Delete Budget 2027?" }),
    ).toBeTruthy();
    expect(
      page.queryByRole("heading", { name: "Delete Expenses?" }),
    ).toBeNull();
    expect(
      page.getByText("It disappears from your topics, with its messages."),
    ).toBeTruthy();
  });

  test("in an assigned task's conversation, never Allow for this topic, and the panel keeps This conversation", async () => {
    serving(
      [subject("s3", { summary: "Weekly check-in", task: true })],
      "thread-s3",
    );
    const view = openScreen("/channel/s3?settings=true");
    const page = within(view.container.ownerDocument.body);

    await page.findAllByRole("radio");
    expect(choices(view)).toContain("Allow for this conversation");
    expect(choices(view)).not.toContain("Allow for this topic");
    expect(
      await page.findByRole("heading", { name: "This conversation" }),
    ).toBeTruthy();
    expect(
      page.getByRole("button", { name: "Delete conversation…" }),
    ).toBeTruthy();
  });
});

/*
 * LA FILE ET LE SUJET EN COURS. Un message écrit pendant un tour est mis en attente sur le serveur,
 * qui pose alors le sujet en cours (`server/tests/file-d-attente.test.ts`). Quand l'onglet le prend
 * et l'envoie, il le rapporte comme tel : le serveur ne reprend pas le pointeur, que la personne a
 * peut-être déplacé depuis, en écrivant dans un autre onglet
 * (`server/tests/sujet-en-cours.integration.test.ts`).
 */
describe("un message pris dans la file", () => {
  /*
   * Escouade (#781) : chaque attente de ces deux tests court jusqu'au bout d'un tour, de la prise de
   * la file à la fin de la réponse. Sous la charge de toute la suite de l'application, la seconde par
   * défaut de `waitFor` a été dépassée ; cinq secondes, et vingt pour le test entier, qui en enchaîne
   * plusieurs, comme dans `starter-tour-route.test.tsx`.
   */
  const TURN = { timeout: 5000 };
  const WHOLE_TEST = 20_000;

  test(
    "is reported as queued when the tab sends it; a message typed now is not",
    async () => {
      waiting = [
        {
          id: "q1",
          text: "Where is the invoice?",
          commandIds: [],
          attachments: [],
          state: "pending",
          createdAt: "2026-12-08T10:00:00.000Z",
        },
      ];
      serving([subject("s1", { summary: "Budget 2027" })]);
      const view = openScreen("/channel/s1");

      await waitFor(
        () =>
          expect(reported.map((report) => report.body.text)).toContain(
            "Where is the invoice?",
          ),
        TURN,
      );
      expect(
        reported.find((report) => report.body.text === "Where is the invoice?"),
      ).toMatchObject({
        channelId: "s1",
        body: { agentId: null, queued: true },
      });
      await waitFor(
        () => expect(requests).toContain("POST /api/channels/s1/queue/settle"),
        TURN,
      );
      await waitFor(
        () =>
          expect(
            view.queryByRole("button", { name: "Stop the Bot" }),
          ).toBeNull(),
        TURN,
      );
      // La file a changé : le serveur le dit par la WebSocket, et l'écran la relit, vide.
      await act(() =>
        queryClient.invalidateQueries({ queryKey: channelKeys.queue("s1") }),
      );

      const box = await view.findByRole("textbox", { name: "Message" }, TURN);
      await view.user.type(box, "And the receipts?");
      await view.user.click(view.getByRole("button", { name: "Send message" }));

      await waitFor(
        () =>
          expect(reported.map((report) => report.body.text)).toContain(
            "And the receipts?",
          ),
        TURN,
      );
      const typed = reported.find(
        (report) => report.body.text === "And the receipts?",
      );
      expect(typed?.body.agentId).toBeNull();
      expect(typed?.body).not.toHaveProperty("queued");
      await waitFor(
        () =>
          expect(
            view.queryByRole("button", { name: "Stop the Bot" }),
          ).toBeNull(),
        TURN,
      );
      await settleReactWork();
    },
    WHOLE_TEST,
  );

  test(
    "an answer to the Bot's question, taken from the queue, is reported as queued too",
    async () => {
      asking = { channelId: "s1", threadId: "thread-s1" };
      serving([subject("s1", { summary: "Budget 2027" })]);
      const view = openScreen("/channel/s1");
      // La question est à l'écran : ce qui part maintenant y répond.
      await view.findByText(QUESTION, {}, TURN);

      // Écrite pendant un tour, la réponse attendait sur le serveur ; l'onglet la prend.
      waiting = [
        {
          id: "q1",
          text: "2027, please.",
          commandIds: [],
          attachments: [],
          state: "pending",
          createdAt: "2026-12-08T10:00:00.000Z",
        },
      ];
      await act(() =>
        queryClient.invalidateQueries({ queryKey: channelKeys.queue("s1") }),
      );

      await waitFor(
        () =>
          expect(responses).toEqual([
            {
              response: "2027, please.",
              inConversation: true,
              queueMessageId: "prise-1",
            },
          ]),
        TURN,
      );
      await waitFor(
        () =>
          expect(reported.map((report) => report.body.text)).toContain(
            "2027, please.",
          ),
        TURN,
      );
      expect(
        reported.find((report) => report.body.text === "2027, please."),
      ).toMatchObject({
        channelId: "s1",
        body: { agentId: null, queued: true },
      });
      await waitFor(
        () =>
          expect(
            view.queryByRole("button", { name: "Stop the Bot" }),
          ).toBeNull(),
        TURN,
      );
      await settleReactWork();
    },
    WHOLE_TEST,
  );
});

/*
 * LA VOIX. Une demande dite pendant un appel passe par l'outil `ask_agent` du service vocal, que
 * l'écran envoie comme un message de la personne (`say`) : il la rapporte comme dite à l'instant,
 * sans `queued`, et le serveur fait de ce sujet le sujet en cours
 * (`server/tests/sujet-en-cours.integration.test.ts`). C'est voulu : la personne parle dans ce sujet.
 *
 * Le navigateur n'a ni micro ni WebRTC ici : un faux pair tient le canal des évènements de l'appel,
 * par lequel le service vocal demande `ask_agent`.
 */
describe("une demande dite pendant un appel vocal", () => {
  type Events = {
    readyState: string;
    onopen: (() => void) | null;
    onmessage: ((event: { data: string }) => void) | null;
    onerror: (() => void) | null;
    onclose: (() => void) | null;
    send(data: string): void;
    close(): void;
  };
  const saidToCall: Record<string, unknown>[] = [];
  let events: Events | undefined;
  class FakePeer {
    connectionState = "new";
    ontrack = null;
    onconnectionstatechange = null;
    addTrack() {}
    createDataChannel() {
      events = {
        readyState: "connecting",
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send: (data) => saidToCall.push(JSON.parse(data)),
        close: () => {
          if (events) events.readyState = "closed";
        },
      };
      return events;
    }
    async createOffer() {
      return { type: "offer", sdp: "v=0" };
    }
    async setLocalDescription() {}
    async setRemoteDescription() {
      if (!events) return;
      events.readyState = "open";
      events.onopen?.();
    }
    close() {}
  }
  const microphone = { getTracks: () => [], getAudioTracks: () => [] };
  const had = {
    peer: Object.getOwnPropertyDescriptor(globalThis, "RTCPeerConnection"),
    devices: Object.getOwnPropertyDescriptor(navigator, "mediaDevices"),
  };

  beforeAll(() => {
    Object.defineProperty(globalThis, "RTCPeerConnection", {
      configurable: true,
      writable: true,
      value: FakePeer,
    });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: async () => microphone },
    });
  });
  afterAll(() => {
    if (had.peer)
      Object.defineProperty(globalThis, "RTCPeerConnection", had.peer);
    else Reflect.deleteProperty(globalThis, "RTCPeerConnection");
    if (had.devices)
      Object.defineProperty(navigator, "mediaDevices", had.devices);
    else Reflect.deleteProperty(navigator, "mediaDevices");
  });

  test("is reported as the person's own message, not queued: it moves the current topic here", async () => {
    voiceOn = true;
    serving([subject("s1", { summary: "Budget 2027" })]);
    const view = openScreen("/channel/s1");

    await view.user.click(
      await view.findByRole("button", { name: "Start voice call" }),
    );
    await waitFor(() => expect(events?.readyState).toBe("open"));
    await waitFor(() => expect(events?.onmessage).toBeFunction());

    // Le service vocal demande au collègue IA ce que la personne vient de dire.
    act(() =>
      events?.onmessage?.({
        data: JSON.stringify({
          type: "response.function_call_arguments.done",
          call_id: "call-1",
          name: "ask_agent",
          arguments: JSON.stringify({ request: "What's left in the budget?" }),
        }),
      }),
    );

    await waitFor(() =>
      expect(reported.map((report) => report.body.text)).toContain(
        "What's left in the budget?",
      ),
    );
    const said = reported.find(
      (report) => report.body.text === "What's left in the budget?",
    );
    expect(said).toMatchObject({ channelId: "s1", body: { agentId: null } });
    expect(said?.body).not.toHaveProperty("queued");
    // La réponse du collègue IA revient à l'appel.
    await waitFor(() =>
      expect(saidToCall).toContainEqual({
        type: "conversation.item.create",
        item: {
          type: "function_call_output",
          call_id: "call-1",
          output: JSON.stringify({ answer: "Noted." }),
        },
      }),
    );
    await waitFor(() =>
      expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
    );
    await settleReactWork();
  });
});
