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
import { followSubjects } from "@/lib/channels/use-channel-events";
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
 * - les cartes de validation disent « Pour ce sujet » dans un sujet, et jamais dans la conversation
 *   d'une tâche confiée ; le panneau dit « Ce sujet » ou « Cette conversation » de même.
 *
 * Seul `fetch` est simulé : la route, le fournisseur de la conversation, les composants et le cache
 * sont les vrais.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  queryClient.clear();
  waiting = [];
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
    questions: [],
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

/** La vraie route d'une conversation, sous une racine qui sait l'accueil et `/channel/new`. */
function openScreen(at: string) {
  const root = createRootRouteWithContext<RouterContext>()({
    component: Outlet,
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
  test("is reported as queued when the tab sends it; a message typed now is not", async () => {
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

    await waitFor(() =>
      expect(reported.map((report) => report.body.text)).toContain(
        "Where is the invoice?",
      ),
    );
    expect(
      reported.find((report) => report.body.text === "Where is the invoice?"),
    ).toMatchObject({
      channelId: "s1",
      body: { agentId: null, queued: true },
    });
    await waitFor(() =>
      expect(requests).toContain("POST /api/channels/s1/queue/settle"),
    );
    await waitFor(() =>
      expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
    );
    // La file a changé : le serveur le dit par la WebSocket, et l'écran la relit, vide.
    await act(() =>
      queryClient.invalidateQueries({ queryKey: channelKeys.queue("s1") }),
    );

    const box = await view.findByRole("textbox", { name: "Message" });
    await view.user.type(box, "And the receipts?");
    await view.user.click(view.getByRole("button", { name: "Send message" }));

    await waitFor(() =>
      expect(reported.map((report) => report.body.text)).toContain(
        "And the receipts?",
      ),
    );
    const typed = reported.find(
      (report) => report.body.text === "And the receipts?",
    );
    expect(typed?.body.agentId).toBeNull();
    expect(typed?.body).not.toHaveProperty("queued");
    await waitFor(() =>
      expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
    );
    await settleReactWork();
  });
});
