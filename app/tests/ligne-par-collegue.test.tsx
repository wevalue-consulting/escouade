// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  MutationObserver,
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
  useParams,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { ConversationActions } from "@/components/channels/conversation-actions";
import { SidebarProvider } from "@/components/ui/sidebar";
import { setAgentHiddenMutationOptions } from "@/lib/agents/mutations";
import { agentKeys } from "@/lib/agents/queries";
import { type ApprovalInboxData, approvalInboxOptions } from "@/lib/approvals";
import { authKeys } from "@/lib/auth/queries";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { browserKeys } from "@/lib/browser/queries";
import { useMarkOpenChannelRead } from "@/lib/channels/mark-read";
import { markChannelReadMutationOptions } from "@/lib/channels/mutations";
import {
  type ChannelSummary,
  type ColleagueRow,
  channelKeys,
  colleaguesQueryOptions,
} from "@/lib/channels/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setLocale } from "@/lib/i18n";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { settleReactWork } from "./settle-react-work";

/*
 * Escouade (#506, spec 15 §3, « Terminé quand », issue 2) : la barre de gauche, une ligne par
 * collègue IA, à l'écran. Ce que le serveur calcule (qui a une ligne, l'épingle, l'attente, le
 * travail, les non-lus) est testé sur une vraie base dans
 * `server/tests/ligne-par-collegue.integration.test.ts` ; ici, ce que la ligne en montre, où mène le
 * clic, son menu, la recherche, l'état vide et la mise à jour en direct.
 */

/** Un socket que le test fait parler, comme `/api/channels/events`. */
class ServerSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static opened: ServerSocket[] = [];
  readyState = 1;
  onclose: unknown = null;
  onerror: unknown = null;
  onmessage: unknown = null;
  onopen: unknown = null;
  constructor() {
    super();
    ServerSocket.opened.push(this);
  }
  close() {}
  send() {}
  say(event: unknown) {
    const handler = this.onmessage as ((message: MessageEvent) => void) | null;
    handler?.(new MessageEvent("message", { data: JSON.stringify(event) }));
  }
}

type Call = { method: string; url: string; body: unknown };
const calls: Call[] = [];
let answer: (call: Call) => Response | undefined;
const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;
const clients: QueryClient[] = [];

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.WebSocket = ServerSocket as unknown as typeof WebSocket;
});
beforeEach(() => {
  calls.length = 0;
  ServerSocket.opened = [];
  answer = () => undefined;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = {
        method: init?.method ?? "GET",
        url: String(input),
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      };
      calls.push(call);
      return (
        answer(call) ?? Response.json({ error: "not served" }, { status: 404 })
      );
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  for (const client of clients) client.clear();
  clients.length = 0;
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

function colleague(
  agentId: string,
  more: Partial<ColleagueRow> = {},
): ColleagueRow {
  return {
    agentId,
    name: agentId === "courrier" ? "Courrier" : "Veille",
    active: true,
    pinned: false,
    assigned: false,
    currentChannelId: `sujet-${agentId}`,
    title: `Sujet de ${agentId}`,
    lastMessageAt: "2026-12-08T09:00:00.000Z",
    unread: [],
    working: false,
    waiting: false,
    ...more,
  };
}

function group(id: string, more: Partial<ChannelSummary> = {}): ChannelSummary {
  return {
    id,
    name: "Courrier, Veille",
    agentIds: ["courrier", "veille"],
    threadId: `fil-${id}`,
    active: true,
    lastMessageAt: null,
    summary: `Groupe ${id}`,
    lastMessage: null,
    lastMessageAgentId: null,
    createdAt: "2026-12-05T09:00:00.000Z",
    pinned: false,
    lastReadAt: null,
    canRename: true,
    ...more,
  };
}

function newClient() {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  clients.push(client);
  client.setQueryData(agentKeys.list(false), [
    { id: "courrier", name: "Courrier", avatarSeed: "tete-02" },
    { id: "veille", name: "Veille", avatarSeed: "tete-03" },
  ]);
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    localEvaluation: false,
    edition: "team",
  });
  client.setQueryData(authKeys.currentUser(), {
    id: "maya",
    name: "Maya Chen",
    email: "maya@example.com",
    role: "user",
    onboarding: null,
  });
  client.setQueryData(userPreferencesQueryOptions("maya").queryKey, {
    messageListEmphasis: "thread",
    approvalCardExplained: true,
    narration: null,
    skin: "openbot",
    proactive: "on",
  });
  client.setQueryDefaults(botLifecycleKeys.attention, {
    staleTime: Number.POSITIVE_INFINITY,
    refetchInterval: false,
  });
  client.setQueryData(botLifecycleKeys.attention, {
    bots: [],
    lastPingId: null,
  });
  client.setQueryData(browserKeys.state, {
    available: false,
    computerId: "",
    open: false,
    tabs: [],
  });
  client.setQueryData(approvalInboxOptions().queryKey, {
    enabled: true,
    requests: [],
    questions: [],
  } as unknown as ApprovalInboxData);
  return client;
}

/**
 * `rows` absent, ou `groups` à `null` : la barre, ou sa section Groupes, n'a encore rien lu, et sa
 * première lecture part au montage.
 */
function renderSidebar(
  rows: ColleagueRow[] | undefined,
  groups: ChannelSummary[] | null = [],
  start = "/",
  channelPage: () => ReactNode = () => null,
) {
  const client = newClient();
  if (rows) client.setQueryData(channelKeys.colleagues(), rows);
  if (groups)
    client.setQueryData(channelKeys.groups(), {
      pages: [{ channels: groups, nextCursor: null }],
      pageParams: [""],
    });
  const root = createRootRoute({
    component: () => (
      <SidebarProvider>
        <AppSidebar />
        <Outlet />
      </SidebarProvider>
    ),
  });
  // Les adresses où mène la barre, pour que `channelId` se lise comme dans l'application.
  const page = (path: string, component: () => ReactNode = () => null) =>
    createRoute({ getParentRoute: () => root, path, component });
  const router = createRouter({
    routeTree: root.addChildren([
      page("/"),
      page("/channel/$channelId", channelPage),
      page("/group/$channelId"),
      page("/bots/$agentId/conversation"),
      page("/bots/$agentId"),
      page("/bots"),
    ]),
    history: createMemoryHistory({ initialEntries: [start] }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });
  /** La ligne d'un collègue IA : le lien qui porte son sujet en cours. */
  const row = async (agentId: string) => {
    const title = await view.findByText(`Sujet de ${agentId}`);
    const link = title.closest("a");
    if (!link) throw new Error(`pas de ligne pour ${agentId}`);
    return link as HTMLElement;
  };
  const stateOf = async (agentId: string) =>
    (await row(agentId))
      .querySelector("[data-colleague-state]")
      ?.getAttribute("data-colleague-state");
  return { client, view, router, user, row, stateOf };
}

/** Une réponse du faux serveur, rendue `ms` plus tard. */
function later(response: Response, ms: number): Response {
  return new Promise((resolve) =>
    setTimeout(() => resolve(response), ms),
  ) as unknown as Response;
}

/** La page d'un sujet ouvert, qui le marque lu comme celle de l'application. */
function OpenSubject() {
  const { channelId } = useParams({ strict: false }) as { channelId: string };
  useMarkOpenChannelRead(channelId);
  return null;
}

/** La liste des conversations, que la page d'un sujet lit pour savoir s'il est lu. */
function subjectRoster(lastMessageAt: string, lastReadAt: string) {
  return {
    pages: [
      {
        channels: [
          {
            ...group("sujet-courrier"),
            name: "Courrier",
            agentIds: ["courrier"],
            summary: "Sujet de courrier",
            lastMessageAt,
            lastMessageAgentId: "courrier",
            lastReadAt,
          },
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  };
}

describe("deux sections", () => {
  test("Conversations, une ligne par collègue IA, puis Groupes, chacune sous son titre", async () => {
    const { view } = renderSidebar(
      [colleague("courrier"), colleague("veille")],
      [group("g1")],
    );
    const conversations = await view.findByRole("region", {
      name: "Conversations",
    });
    expect(
      within(conversations)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual(["/bots/courrier/conversation", "/bots/veille/conversation"]);
    const groups = view.getByRole("region", { name: "Groups" });
    expect(
      within(groups)
        .getByRole("link", { name: /Groupe g1/ })
        .getAttribute("href"),
    ).toBe("/group/g1");
    expect(view.getByRole("heading", { name: "Conversations" }).tagName).toBe(
      "H2",
    );
    // « Collègues IA » reste l'entrée du pied de barre vers /bots.
    expect(view.getByRole("link", { name: /^Bots/ }).getAttribute("href")).toBe(
      "/bots",
    );
  });

  test("la seconde ligne dit le titre du sujet en cours, ou ce qui en tient lieu", async () => {
    const { view } = renderSidebar([
      colleague("courrier", { title: null }),
      colleague("veille", { currentChannelId: null, title: null }),
    ]);
    expect(await view.findByText("Topic with no messages")).toBeTruthy();
    expect(view.getByText("No topic yet")).toBeTruthy();
  });

  test("sans collègue IA ni groupe, l'état vide le dit et mène aux collègues IA", async () => {
    const { view } = renderSidebar([]);
    expect(
      await view.findByText("You haven't talked to any Bot yet"),
    ).toBeTruthy();
    expect(
      view.getByRole("link", { name: "See the Bots" }).getAttribute("href"),
    ).toBe("/bots");
  });

  test("avec des groupes seulement, pas d'état vide : la section Groupes", async () => {
    const { view } = renderSidebar([], [group("g1")]);
    expect(
      (await view.findByRole("link", { name: /Groupe g1/ })).getAttribute(
        "href",
      ),
    ).toBe("/group/g1");
    expect(view.queryByText("You haven't talked to any Bot yet")).toBeNull();
    expect(view.queryByRole("region", { name: "Conversations" })).toBeNull();
  });

  test("le bouton + s'appelle « Nouveau message » et mène à /channel/new", async () => {
    const { view } = renderSidebar([colleague("courrier")]);
    const button = await view.findByRole("button", { name: "New message" });
    expect(button.getAttribute("href")).toBe("/channel/new");
  });
});

/*
 * Escouade (#1456) : la tête dit à qui la voit qu'il s'agit d'un collègue IA ; sa ligne le dit à un
 * lecteur d'écran, après son nom (« Courrier, Bot » en anglais, « Courrier, collègue IA » en
 * français). Celle d'un groupe porte le nom du groupe, et ne le dit pas.
 */
describe("#1456 : un lecteur d'écran entend qu'un collègue IA en est un", () => {
  test("la ligne d'un collègue IA le dit après son nom ; celle d'un groupe, non", async () => {
    const { view } = renderSidebar(
      [colleague("courrier"), colleague("veille")],
      [group("g1")],
    );
    const conversations = await view.findByRole("region", {
      name: "Conversations",
    });
    expect(
      within(conversations).getByRole("link", { name: /Courrier ?, Bot/ }),
    ).toBeTruthy();
    expect(
      within(conversations).getByRole("link", { name: /Veille ?, Bot/ }),
    ).toBeTruthy();
    const groupe = within(
      view.getByRole("region", { name: "Groups" }),
    ).getByRole("link", { name: /Groupe g1/ });
    expect(groupe.querySelector('[data-slot="colleague-kind"]')).toBeNull();
  });

  test("dans la recherche : un collègue IA et un sujet le disent, un groupe non", async () => {
    answer = (call) =>
      call.url.startsWith("/api/channels/search")
        ? Response.json({
            colleagues: [colleague("veille")],
            channels: [
              {
                ...group("ancien"),
                name: "Courrier",
                agentIds: ["courrier"],
                summary: "Budget de l'été",
              },
              { ...group("g2"), summary: "Budget commun" },
            ],
            more: false,
          })
        : undefined;
    const { view, user } = renderSidebar([colleague("courrier")]);
    await user.type(
      await view.findByRole("searchbox", {
        name: "Search Bots, by name or role, topics and groups",
      }),
      "budget",
    );
    expect(
      await view.findByRole("link", { name: /Veille ?, Bot.*Sujet de veille/ }),
    ).toBeTruthy();
    expect(
      view.getByRole("link", { name: /Courrier ?, Bot.*Budget de l'été/ }),
    ).toBeTruthy();
    const groupe = view.getByRole("link", { name: /Budget commun/ });
    expect(groupe.querySelector('[data-slot="colleague-kind"]')).toBeNull();
  });
});

describe("ce que dit la ligne", () => {
  test("il travaille si l'un de ses sujets travaille, il attend si une validation attend dans l'un d'eux", async () => {
    const { row, stateOf } = renderSidebar([
      colleague("courrier", { working: true }),
      colleague("veille", { waiting: true }),
    ]);
    expect(await stateOf("courrier")).toBe("working");
    expect((await row("courrier")).textContent).toContain("Working");
    expect(await stateOf("veille")).toBe("waiting");
    expect((await row("veille")).textContent).toContain(
      "Waiting for your approval",
    );
  });

  /** Une question ouverte de la boîte, posée par Courrier dans cette conversation. */
  const questionIn = (channelId: string) => ({
    id: "q-1",
    botId: "courrier",
    threadId: `fil-${channelId}`,
    channelId,
    question: "Quelle adresse ?",
    createdAt: "2026-12-08T10:00:00.000Z",
  });
  /** La boîte des validations, relue après la fin du travail. */
  const reread = (client: QueryClient, questions: object[]) =>
    act(() => {
      client.setQueryData(
        approvalInboxOptions().queryKey,
        { enabled: true, requests: [], questions } as never,
        { updatedAt: Date.now() + 1000 },
      );
    });

  test("un tour qui finit sur une question : la ligne du collègue IA est au repos, pas « a fini » (#960)", async () => {
    const { client, stateOf } = renderSidebar(
      [
        colleague("courrier", { working: true }),
        colleague("veille", { working: true }),
      ],
      [group("g1")],
    );
    expect(await stateOf("courrier")).toBe("working");
    act(() => {
      client.setQueryData(channelKeys.colleagues(), [
        colleague("courrier"),
        colleague("veille"),
      ]);
    });
    reread(client, [questionIn("sujet-courrier")]);
    await waitFor(async () => expect(await stateOf("veille")).toBe("done"));
    expect(await stateOf("courrier")).toBe("idle");
    // La question posée dans un groupe est celle de la ligne du groupe.
    reread(client, [questionIn("g1")]);
    await waitFor(async () => expect(await stateOf("courrier")).toBe("done"));
  });

  test("un tour qui finit sur une question : la ligne du groupe est au repos, pas « a fini » (#960)", async () => {
    const { client, view } = renderSidebar(
      [],
      [group("g1", { busy: true }), group("g2", { busy: true })],
    );
    const stateOf = (id: string) =>
      view
        .getByText(`Groupe ${id}`)
        .closest("a")
        // Le marqueur d'un groupe, posé sur ses visages ; absent au repos.
        ?.querySelector(".colleague-marker[data-colleague-state]")
        ?.getAttribute("data-colleague-state") ?? "idle";
    await view.findByText("Groupe g1");
    expect(stateOf("g1")).toBe("working");
    act(() => {
      client.setQueryData(channelKeys.groups(), {
        pages: [
          {
            channels: [
              group("g1", { busy: false }),
              group("g2", { busy: false }),
            ],
            nextCursor: null,
          },
        ],
        pageParams: [""],
      });
    });
    reread(client, [questionIn("g1")]);
    await waitFor(() => expect(stateOf("g2")).toBe("done"));
    expect(stateOf("g1")).toBe("idle");
  });

  test("le point des non-lus, dit et pas seulement montré, sauf pour le sujet à l'écran", async () => {
    const { row } = renderSidebar(
      [
        colleague("courrier", { unread: ["sujet-courrier"] }),
        colleague("veille", { unread: ["autre-sujet"] }),
      ],
      [],
      "/channel/sujet-courrier",
    );
    expect((await row("courrier")).textContent).not.toContain("Unread");
    expect((await row("veille")).textContent).toContain("Unread");
  });

  test("le clic ouvre le sujet en cours, par l'adresse du collègue IA", async () => {
    const { row, user, router } = renderSidebar([colleague("courrier")]);
    await user.click(await row("courrier"));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        "/bots/courrier/conversation",
      ),
    );
  });

  test("la ligne du collègue IA de la conversation à l'écran est marquée comme la page courante", async () => {
    const { client, row } = renderSidebar(
      [colleague("courrier"), colleague("veille")],
      [],
      "/channel/ancien-sujet",
    );
    act(() => {
      client.setQueryData(channelKeys.detail("ancien-sujet"), {
        id: "ancien-sujet",
        name: "Courrier",
        agentIds: ["courrier"],
        threadId: "fil",
        active: true,
        lastMessageAt: null,
      });
    });
    await waitFor(async () =>
      expect((await row("courrier")).getAttribute("aria-current")).toBe("page"),
    );
    expect((await row("veille")).getAttribute("aria-current")).toBeNull();
  });

  test("un groupe à l'écran ne marque la ligne d'aucun de ses collègues IA", async () => {
    const { client, view, row } = renderSidebar(
      [colleague("courrier"), colleague("veille")],
      [group("g1")],
      "/group/g1",
    );
    act(() => {
      client.setQueryData(channelKeys.detail("g1"), {
        id: "g1",
        name: "Courrier, Veille",
        agentIds: ["courrier", "veille"],
        threadId: "fil-g1",
        active: true,
        lastMessageAt: null,
      });
    });
    await view.findByRole("link", { name: /Groupe g1/ });
    await settleReactWork();
    expect((await row("courrier")).getAttribute("aria-current")).toBeNull();
    expect((await row("veille")).getAttribute("aria-current")).toBeNull();
  });
});

describe("le clic droit et les épingles", () => {
  test("Épingler, Nouveau sujet, Voir le profil ; Épingler épingle le collègue IA", async () => {
    answer = (call) =>
      call.method === "PUT"
        ? Response.json({ pinned: true })
        : call.url === "/api/channels/colleagues"
          ? Response.json({
              colleagues: [colleague("courrier", { pinned: true })],
            })
          : undefined;
    const { view, row } = renderSidebar([colleague("courrier")]);
    fireEvent.contextMenu(await row("courrier"), { button: 2 });
    await view.findByRole("menuitem", { name: "Pin" });
    expect(view.getByRole("menuitem", { name: "New topic" })).toBeTruthy();
    expect(view.getByRole("menuitem", { name: "View profile" })).toBeTruthy();
    fireEvent.click(view.getByRole("menuitem", { name: "Pin" }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "PUT",
        url: "/api/channels/colleagues/courrier/pin",
        body: { pinned: true },
      }),
    );
    // La barre se relit : la ligne épinglée remonte, et son menu dit Désépingler.
    fireEvent.contextMenu(await row("courrier"), { button: 2 });
    expect(await view.findByRole("menuitem", { name: "Unpin" })).toBeTruthy();
  });

  test("épingler depuis la barre fait relire Collègues IA et les profils, qui disent la même épingle", async () => {
    answer = (call) =>
      call.method === "PUT" ? Response.json({ pinned: true }) : undefined;
    const { client, view, row } = renderSidebar([colleague("courrier")]);
    client.setQueryData(agentKeys.detail("courrier"), { id: "courrier" });
    fireEvent.contextMenu(await row("courrier"), { button: 2 });
    fireEvent.click(await view.findByRole("menuitem", { name: "Pin" }));
    await waitFor(() =>
      expect(
        client.getQueryState(agentKeys.detail("courrier"))?.isInvalidated,
      ).toBe(true),
    );
  });

  test("une épingle refusée le dit sous la ligne, et dit quoi faire", async () => {
    answer = (call) =>
      call.method === "PUT" ? new Response(null, { status: 502 }) : undefined;
    const { view, row } = renderSidebar([colleague("courrier")]);
    fireEvent.contextMenu(await row("courrier"), { button: 2 });
    fireEvent.click(await view.findByRole("menuitem", { name: "Pin" }));
    expect((await view.findByRole("alert")).textContent).toBe(
      "Couldn't pin this Bot. Try again.",
    );
  });

  test("Désépingler une ligne épinglée ; une ligne assignée ne se désépingle pas", async () => {
    answer = (call) =>
      call.method === "PUT" ? Response.json({ pinned: false }) : undefined;
    const { view, row } = renderSidebar([
      colleague("courrier", { pinned: true }),
      colleague("veille", { pinned: true, assigned: true }),
    ]);
    fireEvent.contextMenu(await row("veille"), { button: 2 });
    await view.findByRole("menuitem", { name: "New topic" });
    expect(view.queryByRole("menuitem", { name: "Unpin" })).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await waitFor(() =>
      expect(view.queryByRole("menuitem", { name: "New topic" })).toBeNull(),
    );
    fireEvent.contextMenu(await row("courrier"), { button: 2 });
    fireEvent.click(await view.findByRole("menuitem", { name: "Unpin" }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "PUT",
        url: "/api/channels/colleagues/courrier/pin",
        body: { pinned: false },
      }),
    );
  });

  test("Nouveau sujet ouvre une page blanche avec ce collègue IA, Voir le profil sa page", async () => {
    const { view, row, router } = renderSidebar([colleague("courrier")]);
    fireEvent.contextMenu(await row("courrier"), { button: 2 });
    fireEvent.click(await view.findByRole("menuitem", { name: "New topic" }));
    await waitFor(() =>
      expect(router.state.location.href).toBe("/channel/new?agent=courrier"),
    );
    fireEvent.contextMenu(await row("courrier"), { button: 2 });
    fireEvent.click(
      await view.findByRole("menuitem", { name: "View profile" }),
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/bots/courrier"),
    );
  });

  test("un collègue IA supprimé n'offre ni Nouveau sujet ni son profil", async () => {
    const { view, row } = renderSidebar([
      colleague("courrier", { active: false, pinned: true }),
    ]);
    fireEvent.contextMenu(await row("courrier"), { button: 2 });
    await view.findByRole("menuitem", { name: "Unpin" });
    expect(view.queryByRole("menuitem", { name: "New topic" })).toBeNull();
    expect(view.queryByRole("menuitem", { name: "View profile" })).toBeNull();
  });

  test("dans le panneau d'un sujet, Épingler épingle le collègue IA et le nomme", async () => {
    answer = (call) =>
      call.method === "PUT" ? Response.json({ pinned: true }) : undefined;
    const client = newClient();
    client.setQueryData(channelKeys.colleagues(), [colleague("courrier")]);
    const view = render(
      <QueryClientProvider client={client}>
        <ConversationActions
          channelId="sujet-courrier"
          colleague={{ agentId: "courrier", name: "Courrier" }}
          leave={async () => {}}
          name="Le courrier du jour"
          subject
        />
      </QueryClientProvider>,
    );
    fireEvent.click(await view.findByRole("button", { name: "Pin Courrier" }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "PUT",
        url: "/api/channels/colleagues/courrier/pin",
        body: { pinned: true },
      }),
    );
    expect(calls.some((call) => call.url.endsWith("/sujet-courrier/pin"))).toBe(
      false,
    );
  });
});

test("dans le panneau d'un sujet, un collègue IA assigné ne se désépingle pas", async () => {
  const client = newClient();
  client.setQueryData(channelKeys.colleagues(), [
    colleague("courrier", { pinned: true, assigned: true }),
  ]);
  const view = render(
    <QueryClientProvider client={client}>
      <ConversationActions
        channelId="sujet-courrier"
        colleague={{ agentId: "courrier", name: "Courrier" }}
        leave={async () => {}}
        name="Le courrier du jour"
        subject
      />
    </QueryClientProvider>,
  );
  expect(await view.findByRole("button", { name: /Delete/ })).toBeTruthy();
  expect(view.queryByRole("button", { name: /Unpin/ })).toBeNull();
});

test("dans le panneau d'un sujet, un collègue IA masqué, sans ligne, se désépingle d'après son profil", async () => {
  answer = (call) =>
    call.method === "PUT" ? Response.json({ pinned: false }) : undefined;
  const client = newClient();
  client.setQueryData(channelKeys.colleagues(), []);
  const view = render(
    <QueryClientProvider client={client}>
      <ConversationActions
        channelId="sujet-courrier"
        colleague={{ agentId: "courrier", name: "Courrier", pinned: true }}
        leave={async () => {}}
        name="Le courrier du jour"
        subject
      />
    </QueryClientProvider>,
  );
  fireEvent.click(await view.findByRole("button", { name: "Unpin Courrier" }));
  await waitFor(() =>
    expect(calls).toContainEqual({
      method: "PUT",
      url: "/api/channels/colleagues/courrier/pin",
      body: { pinned: false },
    }),
  );
});

test("dans le panneau d'un sujet, le bouton d'épingle attend la barre avant de lire le profil", async () => {
  // La barre ne répond pas : son collègue IA a peut-être une ligne qui dit autre chose que le profil.
  answer = (call) =>
    call.url === "/api/channels/colleagues"
      ? (new Promise(() => {}) as unknown as Response)
      : undefined;
  const client = newClient();
  const view = render(
    <QueryClientProvider client={client}>
      <ConversationActions
        channelId="sujet-courrier"
        colleague={{ agentId: "courrier", name: "Courrier", pinned: true }}
        leave={async () => {}}
        name="Le courrier du jour"
        subject
      />
    </QueryClientProvider>,
  );
  const button = (await view.findByRole("button", {
    name: /pin Courrier/i,
  })) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  expect(view.queryByRole("button", { name: "Unpin Courrier" })).toBeNull();
});

test("dans le panneau d'un sujet, la ligne passe avant le profil : épinglée par un sujet, elle se désépingle (#790)", async () => {
  // Un sujet épinglé avant #506 épingle la ligne ; le profil, lui, n'est pas épinglé.
  const client = newClient();
  client.setQueryData(channelKeys.colleagues(), [
    colleague("courrier", { pinned: true }),
  ]);
  const view = render(
    <QueryClientProvider client={client}>
      <ConversationActions
        channelId="sujet-courrier"
        colleague={{ agentId: "courrier", name: "Courrier", pinned: false }}
        leave={async () => {}}
        name="Le courrier du jour"
        subject
      />
    </QueryClientProvider>,
  );
  expect(
    await view.findByRole("button", { name: "Unpin Courrier" }),
  ).toBeTruthy();
  expect(view.queryByRole("button", { name: "Pin Courrier" })).toBeNull();
});

test("dans le panneau d'un sujet, un collègue IA masqué et assigné ne se désépingle pas", async () => {
  const client = newClient();
  client.setQueryData(channelKeys.colleagues(), []);
  const view = render(
    <QueryClientProvider client={client}>
      <ConversationActions
        channelId="sujet-courrier"
        colleague={{
          agentId: "courrier",
          name: "Courrier",
          pinned: true,
          assigned: true,
        }}
        leave={async () => {}}
        name="Le courrier du jour"
        subject
      />
    </QueryClientProvider>,
  );
  expect(await view.findByRole("button", { name: /Delete/ })).toBeTruthy();
  expect(view.queryByRole("button", { name: /Unpin/ })).toBeNull();
});

describe("les échecs de lecture", () => {
  test("la barre et la section Groupes disent leur échec, et quoi faire", async () => {
    answer = (call) =>
      call.url === "/api/channels/colleagues" ||
      call.url.startsWith("/api/channels?kind=group")
        ? new Response(null, { status: 502 })
        : undefined;
    const { view } = renderSidebar(undefined, null);
    await waitFor(() =>
      expect(
        view.getAllByRole("alert").map((alert) => alert.textContent),
      ).toEqual([
        "Couldn't load your conversations. Reload the page.",
        "Couldn't load your groups. Reload the page.",
      ]),
    );
  });
});

describe("la recherche, sur le serveur", () => {
  test("#1055 : même nom, deux liens distincts, même repère dans les sujets et la recherche", async () => {
    const rows = [colleague("veille"), colleague("installee")];
    const sujet = group("ancien", {
      name: "Veille",
      agentIds: ["installee"],
      summary: "Compte rendu Atlas",
    });
    answer = ({ url }) =>
      url.startsWith("/api/channels/search")
        ? Response.json({
            colleagues: rows,
            channels: [
              sujet,
              group("groupe", {
                name: "Veille",
                agentIds: ["installee", "veille"],
              }),
            ],
            more: false,
          })
        : undefined;
    const { client, view, user, row } = renderSidebar(rows);
    const installee = {
      id: "installee",
      name: "Veille",
      avatarSeed: "tete-04",
    };
    expect((await row("installee")).textContent).not.toContain("catalogue");
    client.setQueryData(agentKeys.list(), [
      { ...installee, rangCatalogue: 0 },
      { id: "veille", name: "Veille" },
    ]);
    const nom = "Veille (catalogue)";
    expect(
      (await view.findByText(nom)).closest("a")?.getAttribute("href"),
    ).toBe("/bots/installee/conversation");
    expect((await row("veille")).textContent).not.toContain("catalogue");
    await user.type(
      await view.findByRole("searchbox", {
        name: "Search Bots, by name or role, topics and groups",
      }),
      "veille",
    );
    const lienSujet = await view.findByRole("link", {
      name: /Compte rendu Atlas/,
    });
    expect(lienSujet.getAttribute("href")).toBe("/channel/ancien");
    expect(within(lienSujet).getByTitle(nom)).toBeTruthy();
    expect(
      view.getByRole("link", { name: /Groupe groupe/ }).textContent,
    ).not.toContain("catalogue");
    expect(view.getAllByText(nom)).toHaveLength(2);
    expect(
      calls.filter(({ url }) => url.startsWith("/api/agents")),
    ).toHaveLength(0);

    // Les deux liens suivent le rang des seuls profils visibles, pas l'ordre des résultats.
    client.setQueryData(agentKeys.list(), [
      { ...installee, rangCatalogue: 2 },
      { id: "veille", name: "Veille", rangCatalogue: 1 },
    ]);
    await waitFor(() =>
      expect(view.getAllByText("Veille (catalogue 2)")).toHaveLength(2),
    );
    expect(
      view.getByText("Veille (catalogue 1)").closest("a")?.getAttribute("href"),
    ).toBe("/bots/veille/conversation");
    client.setQueryData(agentKeys.list(), [installee]);
    await waitFor(() => expect(view.queryByText(/catalogue/)).toBeNull());
  });

  test("#1055 : une relecture refusée ne maintient pas la mention du catalogue", async () => {
    const { client, view } = renderSidebar([colleague("veille")]);
    client.setQueryData(agentKeys.list(), [
      { id: "veille", name: "Veille", rangCatalogue: 0 },
    ]);
    expect(await view.findByText("Veille (catalogue)")).toBeTruthy();
    await client.invalidateQueries({ queryKey: agentKeys.list() });
    await waitFor(() => expect(view.queryByText(/catalogue/)).toBeNull());
    expect(view.getByText("Veille")).toBeTruthy();
  });

  test("trouve au-delà des lignes chargées, et un résultat mène au sujet ou au groupe trouvé", async () => {
    answer = (call) =>
      call.url.startsWith("/api/channels/search")
        ? Response.json({
            colleagues: [colleague("veille")],
            channels: [
              {
                ...group("ancien"),
                agentIds: ["courrier"],
                summary: "Budget de l'été",
              },
              { ...group("g2"), summary: "Budget commun" },
            ],
            more: false,
          })
        : undefined;
    const { view, user, router } = renderSidebar([colleague("courrier")]);
    await user.type(
      await view.findByRole("searchbox", {
        name: "Search Bots, by name or role, topics and groups",
      }),
      "budget",
    );
    const found = await view.findByRole("link", { name: /Budget de l'été/ });
    // Une seule demande, quand la frappe s'arrête : ni une par lettre, ni une à vide.
    expect(
      calls
        .map((call) => call.url)
        .filter((url) => url.startsWith("/api/channels/search")),
    ).toEqual(["/api/channels/search?q=budget"]);
    expect(found.getAttribute("href")).toBe("/channel/ancien");
    expect(
      view.getByRole("link", { name: /Budget commun/ }).getAttribute("href"),
    ).toBe("/group/g2");
    expect(
      view.getByRole("link", { name: /Sujet de veille/ }).getAttribute("href"),
    ).toBe("/bots/veille/conversation");
    // Le nombre de résultats est dit au lecteur d'écran, sans voler le focus.
    expect(view.getByText("3 results.").getAttribute("aria-live")).toBe(
      "polite",
    );
    await user.click(found);
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/channel/ancien"),
    );
  });

  test("pendant la frappe, le compte de la recherche d'avant n'est pas redit", async () => {
    answer = (call) =>
      call.url.startsWith("/api/channels/search")
        ? Response.json({
            colleagues: [],
            channels: [{ ...group("g2"), summary: "Budget commun" }],
            more: false,
          })
        : undefined;
    const { view, user } = renderSidebar([colleague("courrier")]);
    const field = await view.findByRole("searchbox", {
      name: "Search Bots, by name or role, topics and groups",
    });
    await user.type(field, "budget");
    expect(await view.findByText("1 result.")).toBeTruthy();
    // Une lettre de plus : la frappe n'est pas arrêtée, la région vivante se tait.
    await user.type(field, "s");
    expect(view.queryByText("1 result.")).toBeNull();
  });

  test("le champ ne prend pas plus de 200 caractères, la borne du serveur", async () => {
    const { view } = renderSidebar([colleague("courrier")]);
    const field = await view.findByRole("searchbox", {
      name: "Search Bots, by name or role, topics and groups",
    });
    expect(field.getAttribute("maxlength")).toBe("200");
  });

  test("rien ne correspond : la barre le dit et redit le texte cherché", async () => {
    answer = (call) =>
      call.url.startsWith("/api/channels/search")
        ? Response.json({ colleagues: [], channels: [], more: false })
        : undefined;
    const { view, user } = renderSidebar([colleague("courrier")]);
    await user.type(
      await view.findByRole("searchbox", {
        name: "Search Bots, by name or role, topics and groups",
      }),
      "zzz",
    );
    expect(await view.findByText("No results for “zzz”")).toBeTruthy();
    expect(
      view.getByText(
        "No Bot has this text in its name or role, and no topic or group in its title or first words.",
      ),
    ).toBeTruthy();
    // #1557 : la recherche porte aussi sur les collègues IA, le titre ne parle pas que de conversations.
    expect(view.queryByText(/conversation/i)).toBeNull();
  });

  test("rien ne correspond, en français : un titre qui couvre les collègues IA, les sujets et les groupes (#1557)", async () => {
    setLocale("fr");
    try {
      answer = (call) =>
        call.url.startsWith("/api/channels/search")
          ? Response.json({ colleagues: [], channels: [], more: false })
          : undefined;
      const { view, user } = renderSidebar([colleague("courrier")]);
      await user.type(
        await view.findByRole("searchbox", {
          name: "Rechercher un collègue IA, par son nom ou son rôle, un sujet ou un groupe",
        }),
        "juriste",
      );
      expect(
        await view.findByText("Aucun résultat pour « juriste »"),
      ).toBeTruthy();
      expect(
        view.getByText(
          "Aucun collègue IA n'a ce texte dans son nom ou son rôle, ni aucun sujet ni aucun groupe dans son titre ou ses premiers mots.",
        ),
      ).toBeTruthy();
      expect(view.getByText("Aucun résultat.")).toBeTruthy();
      expect(view.queryByText(/Aucune conversation/)).toBeNull();
    } finally {
      setLocale("en");
    }
  });

  test("l'état vide n'apparaît qu'avec la réponse, ni pendant la frappe ni pendant la recherche (#790)", async () => {
    let respond: (response: Response) => void = () => {};
    answer = (call) =>
      call.url.startsWith("/api/channels/search")
        ? (new Promise<Response>((resolve) => {
            respond = resolve;
          }) as unknown as Response)
        : undefined;
    const { view, user } = renderSidebar([colleague("courrier")]);
    await user.type(
      await view.findByRole("searchbox", {
        name: "Search Bots, by name or role, topics and groups",
      }),
      "zzz",
    );
    // La frappe n'est pas encore arrêtée : rien n'est parti.
    expect(view.queryByText("No results for “zzz”")).toBeNull();
    // La recherche est partie, sa réponse pas encore arrivée.
    await waitFor(() =>
      expect(
        calls.some((call) => call.url.startsWith("/api/channels/search")),
      ).toBe(true),
    );
    await settleReactWork();
    expect(view.queryByText("No results for “zzz”")).toBeNull();
    act(() =>
      respond(Response.json({ colleagues: [], channels: [], more: false })),
    );
    expect(await view.findByText("No results for “zzz”")).toBeTruthy();
  });

  test("une recherche qui échoue le dit, et dit quoi faire", async () => {
    answer = (call) =>
      call.url.startsWith("/api/channels/search")
        ? new Response(null, { status: 502 })
        : undefined;
    const { view, user } = renderSidebar([colleague("courrier")]);
    await user.type(
      await view.findByRole("searchbox", {
        name: "Search Bots, by name or role, topics and groups",
      }),
      "budget",
    );
    expect((await view.findByRole("alert")).textContent).toBe(
      "The search didn't go through. Try again.",
    );
  });
});

describe("en direct", () => {
  test("une activité dans un sujet met sa ligne à jour sans recharger", async () => {
    let rows = [colleague("courrier")];
    answer = (call) =>
      call.url === "/api/channels/colleagues"
        ? Response.json({ colleagues: rows })
        : undefined;
    const { row } = renderSidebar(rows);
    expect((await row("courrier")).textContent).not.toContain("Unread");
    rows = [colleague("courrier", { unread: ["vieux-sujet"], working: true })];
    act(() =>
      ServerSocket.opened[0]?.say({
        channelId: "vieux-sujet",
        lastMessage: "Voici le point.",
        lastMessageAt: "2026-12-08T10:00:00.000Z",
        lastMessageAgentId: "courrier",
      }),
    );
    await waitFor(async () =>
      expect((await row("courrier")).textContent).toContain("Unread"),
    );
    expect((await row("courrier")).textContent).toContain("Working");
  });

  test("ouvrir un sujet non lu éteint le point de la ligne sans attendre le serveur", async () => {
    // Le serveur ne répond jamais : seul le patch du cache peut éteindre le point.
    answer = (call) =>
      call.method === "PUT" && call.url.endsWith("/read")
        ? (new Promise(() => {}) as unknown as Response)
        : undefined;
    const { client, view, row } = renderSidebar(
      [colleague("courrier", { unread: ["vieux-sujet"] })],
      [
        group("g1", {
          lastMessage: "Bonjour à tous.",
          lastMessageAt: "2026-12-08T10:00:00.000Z",
          lastMessageAgentId: "veille",
        }),
      ],
    );
    expect((await row("courrier")).textContent).toContain("Unread");
    const groupRow = await view.findByRole("link", { name: /Groupe g1/ });
    expect(groupRow.textContent).toContain("Unread");
    act(() => {
      void new MutationObserver(
        client,
        markChannelReadMutationOptions(client),
      ).mutate("vieux-sujet");
    });
    await waitFor(async () =>
      expect((await row("courrier")).textContent).not.toContain("Unread"),
    );
    act(() => {
      void new MutationObserver(
        client,
        markChannelReadMutationOptions(client),
      ).mutate("g1");
    });
    await waitFor(() =>
      expect(
        view.getByRole("link", { name: /Groupe g1/ }).textContent,
      ).not.toContain("Unread"),
    );
    expect(calls.map((call) => call.url)).not.toContain(
      "/api/channels/colleagues",
    );
  });

  test("lu, le dernier non-lu d'un collègue IA masqué fait relire la barre, qui perd sa ligne", async () => {
    answer = (call) =>
      call.method === "PUT" && call.url.endsWith("/read")
        ? new Response(null, { status: 204 })
        : call.url === "/api/channels/colleagues"
          ? Response.json({ colleagues: [colleague("veille")] })
          : undefined;
    const { client, view, row } = renderSidebar([
      colleague("courrier", { unread: ["vieux-sujet"] }),
      colleague("veille"),
    ]);
    await row("courrier");
    await act(() =>
      new MutationObserver(
        client,
        markChannelReadMutationOptions(client),
      ).mutate("vieux-sujet"),
    );
    await waitFor(() =>
      expect(view.queryByText("Sujet de courrier")).toBeNull(),
    );
  });

  test("une relecture de la barre partie avant le marquage lu ne rallume pas le point", async () => {
    /*
     * Le faux serveur : le sujet est lu dès que son marquage arrive, et la barre dit ses non-lus au
     * moment où la requête arrive, mais répond 50 ms plus tard.
     */
    const lastMessageAt = "2026-12-08T10:00:00.000Z";
    let lastReadAt = "2026-12-08T09:00:00.000Z";
    answer = (call) => {
      if (
        call.method === "PUT" &&
        call.url === "/api/channels/sujet-courrier/read"
      ) {
        lastReadAt = lastMessageAt;
        return new Response(null, { status: 204 });
      }
      if (call.url !== "/api/channels/colleagues") return undefined;
      const unread = lastReadAt < lastMessageAt ? ["sujet-courrier"] : [];
      return later(
        Response.json({ colleagues: [colleague("courrier", { unread })] }),
        50,
      );
    };
    const { client, router, row } = renderSidebar(
      [colleague("courrier")],
      [],
      "/channel/sujet-courrier",
      OpenSubject,
    );
    client.setQueryData(
      channelKeys.list(),
      subjectRoster("2026-12-08T09:00:00.000Z", "2026-12-08T09:00:00.000Z"),
    );
    await row("courrier");
    // Le collègue IA écrit dans le sujet ouvert : la barre se relit, puis le sujet se marque lu.
    act(() =>
      ServerSocket.opened[0]?.say({
        channelId: "sujet-courrier",
        lastMessage: "Voici le point.",
        lastMessageAt,
        lastMessageAgentId: "courrier",
      }),
    );
    await waitFor(() => expect(lastReadAt).toBe(lastMessageAt));
    await waitFor(() => {
      expect(client.isMutating()).toBe(0);
      expect(client.isFetching()).toBe(0);
    });
    const urls = calls.map((call) => call.url);
    // La course : la première relecture de la barre est partie avant le marquage.
    expect(urls.indexOf("/api/channels/colleagues")).toBeLessThan(
      urls.indexOf("/api/channels/sujet-courrier/read"),
    );
    await act(() => router.navigate({ to: "/" }));
    expect((await row("courrier")).textContent).not.toContain("Unread");
  });

  test("un marquage lu qui aboutit pendant la première lecture de la barre ne laisse pas le point", async () => {
    /*
     * La personne arrive sur un sujet non lu : la barre n'a encore rien lu. Le faux serveur ne
     * marque le sujet lu qu'une fois la première lecture de la barre arrivée, qui le dit non lu et
     * répond 50 ms plus tard : le marquage aboutit pendant qu'elle est en vol.
     */
    const lastMessageAt = "2026-12-08T10:00:00.000Z";
    let lastReadAt = "2026-12-08T09:00:00.000Z";
    let barAsked: () => void = () => {};
    const barArrived = new Promise<void>((resolve) => {
      barAsked = resolve;
    });
    answer = (call) => {
      if (
        call.method === "PUT" &&
        call.url === "/api/channels/sujet-courrier/read"
      )
        return barArrived.then(() => {
          lastReadAt = lastMessageAt;
          return new Response(null, { status: 204 });
        }) as unknown as Response;
      if (call.url !== "/api/channels/colleagues") return undefined;
      const unread = lastReadAt < lastMessageAt ? ["sujet-courrier"] : [];
      barAsked();
      return later(
        Response.json({ colleagues: [colleague("courrier", { unread })] }),
        50,
      );
    };
    const { client, router, row } = renderSidebar(
      undefined,
      [],
      "/channel/sujet-courrier",
      OpenSubject,
    );
    client.setQueryData(
      channelKeys.list(),
      subjectRoster(lastMessageAt, "2026-12-08T09:00:00.000Z"),
    );
    await waitFor(() => expect(lastReadAt).toBe(lastMessageAt));
    await waitFor(() => {
      expect(client.isMutating()).toBe(0);
      expect(client.isFetching()).toBe(0);
    });
    await act(() => router.navigate({ to: "/" }));
    expect((await row("courrier")).textContent).not.toContain("Unread");
  });

  test("un évènement arrivé pendant la première lecture de la barre n'est pas perdu", async () => {
    // Le faux serveur dit les non-lus au moment où la lecture arrive, et répond 50 ms plus tard.
    let unread: string[] = [];
    answer = (call) =>
      call.url === "/api/channels/colleagues"
        ? later(
            Response.json({
              colleagues: [colleague("courrier", { unread: [...unread] })],
            }),
            50,
          )
        : undefined;
    const { client, row } = renderSidebar(undefined);
    await waitFor(() =>
      expect(calls.map((call) => call.url)).toContain(
        "/api/channels/colleagues",
      ),
    );
    // Le collègue IA écrit pendant que la première lecture est en vol.
    unread = ["vieux-sujet"];
    act(() =>
      ServerSocket.opened[0]?.say({
        channelId: "vieux-sujet",
        lastMessage: "Voici le point.",
        lastMessageAt: "2026-12-08T10:00:00.000Z",
        lastMessageAgentId: "courrier",
      }),
    );
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect((await row("courrier")).textContent).toContain("Unread");
  });

  test("masquer un collègue IA dans Collègues IA relit la barre", async () => {
    answer = (call) =>
      call.method === "POST"
        ? new Response(null, { status: 204 })
        : call.url === "/api/channels/colleagues"
          ? Response.json({ colleagues: [colleague("veille")] })
          : undefined;
    const { client, view, row } = renderSidebar([
      colleague("courrier"),
      colleague("veille"),
    ]);
    await row("courrier");
    await act(() =>
      new MutationObserver(
        client,
        setAgentHiddenMutationOptions(client),
      ).mutate({ agentId: "courrier", hidden: true }),
    );
    await waitFor(() =>
      expect(view.queryByText("Sujet de courrier")).toBeNull(),
    );
  });

  test("une carte qui arrive dans la boîte des validations fait relire la barre, pas sa première lecture", async () => {
    answer = (call) =>
      call.url === "/api/channels/colleagues"
        ? Response.json({
            colleagues: [colleague("courrier", { waiting: true })],
          })
        : undefined;
    const { client, stateOf } = renderSidebar([colleague("courrier")]);
    expect(await stateOf("courrier")).toBe("idle");
    await settleReactWork();
    expect(calls.map((call) => call.url)).not.toContain(
      "/api/channels/colleagues",
    );
    act(() => {
      client.setQueryData(approvalInboxOptions().queryKey, {
        enabled: true,
        requests: [
          {
            status: "pending",
            action: { botId: "courrier", threadId: "fil-sujet-courrier" },
          },
        ],
        questions: [],
      } as unknown as ApprovalInboxData);
    });
    await waitFor(async () =>
      expect(await stateOf("courrier")).toBe("waiting"),
    );
    expect(calls.map((call) => call.url)).toContain("/api/channels/colleagues");
  });

  test("un message dans un groupe qu'elle ne tient pas relit la section Groupes, pas un message d'un sujet connu", async () => {
    answer = (call) =>
      call.url === "/api/channels/colleagues"
        ? Response.json({ colleagues: [colleague("courrier")] })
        : call.url === "/api/channels?kind=group"
          ? Response.json({ channels: [group("g1")], nextCursor: null })
          : undefined;
    const { view, row } = renderSidebar([colleague("courrier")]);
    await row("courrier");
    const groupReads = () =>
      calls.filter((call) => call.url.startsWith("/api/channels?kind=group"))
        .length;
    act(() =>
      ServerSocket.opened[0]?.say({
        channelId: "sujet-courrier",
        lastMessage: "Voici le point.",
        lastMessageAt: "2026-12-08T10:00:00.000Z",
        lastMessageAgentId: "courrier",
      }),
    );
    await settleReactWork();
    expect(groupReads()).toBe(0);
    act(() =>
      ServerSocket.opened[0]?.say({
        channelId: "g1",
        lastMessage: "Bonjour à tous.",
        lastMessageAt: "2026-12-08T10:01:00.000Z",
        lastMessageAgentId: "veille",
      }),
    );
    expect(await view.findByRole("link", { name: /Groupe g1/ })).toBeTruthy();
    expect(groupReads()).toBe(1);
  });

  test("une épingle posée sur un groupe qu'elle ne tient pas relit la section Groupes (#790)", async () => {
    answer = (call) =>
      call.url === "/api/channels/colleagues"
        ? Response.json({ colleagues: [colleague("courrier")] })
        : call.url === "/api/channels?kind=group"
          ? Response.json({
              channels: [group("g1", { pinned: true })],
              nextCursor: null,
            })
          : undefined;
    const { view, row } = renderSidebar([colleague("courrier")]);
    await row("courrier");
    // Épinglé dans un autre onglet : l'évènement ne porte que l'épingle, pas de message.
    act(() =>
      ServerSocket.opened[0]?.say({
        channelId: "g1",
        lastMessage: null,
        lastMessageAt: null,
        lastMessageAgentId: null,
        pinned: true,
      }),
    );
    expect(await view.findByRole("link", { name: /Groupe g1/ })).toBeTruthy();
    expect(
      calls.filter((call) => call.url.startsWith("/api/channels?kind=group")),
    ).toHaveLength(1);
  });

  test("une carte arrivée pendant la première lecture de la barre n'est pas perdue (#790)", async () => {
    // Le faux serveur dit l'attente au moment où la lecture arrive, et répond 50 ms plus tard.
    let waiting = false;
    answer = (call) =>
      call.url === "/api/channels/colleagues"
        ? later(
            Response.json({ colleagues: [colleague("courrier", { waiting })] }),
            50,
          )
        : undefined;
    const { client, stateOf } = renderSidebar(undefined);
    await waitFor(() =>
      expect(calls.map((call) => call.url)).toContain(
        "/api/channels/colleagues",
      ),
    );
    // La carte arrive pendant que la première lecture est en vol.
    waiting = true;
    act(() => {
      client.setQueryData(approvalInboxOptions().queryKey, {
        enabled: true,
        requests: [
          {
            status: "pending",
            action: { botId: "courrier", threadId: "fil-sujet-courrier" },
          },
        ],
        questions: [],
      } as unknown as ApprovalInboxData);
    });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(await stateOf("courrier")).toBe("waiting");
  });

  test("masquer un collègue IA pendant la première lecture de la barre la relit (#790)", async () => {
    let hidden = false;
    answer = (call) => {
      if (call.method === "POST") {
        hidden = true;
        return new Response(null, { status: 204 });
      }
      if (call.url !== "/api/channels/colleagues") return undefined;
      const rows = hidden
        ? [colleague("veille")]
        : [colleague("courrier"), colleague("veille")];
      return later(Response.json({ colleagues: rows }), 50);
    };
    const { client, view } = renderSidebar(undefined);
    await waitFor(() =>
      expect(calls.map((call) => call.url)).toContain(
        "/api/channels/colleagues",
      ),
    );
    await act(() =>
      new MutationObserver(
        client,
        setAgentHiddenMutationOptions(client),
      ).mutate({ agentId: "courrier", hidden: true }),
    );
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(await view.findByText("Sujet de veille")).toBeTruthy();
    expect(view.queryByText("Sujet de courrier")).toBeNull();
  });

  test("tant qu'un collègue IA travaille, la barre se relit toutes les 15 secondes", () => {
    const interval = colleaguesQueryOptions().refetchInterval as (query: {
      state: { data: ColleagueRow[] | undefined };
    }) => number | false;
    expect(
      interval({ state: { data: [colleague("courrier", { working: true })] } }),
    ).toBe(15_000);
    expect(interval({ state: { data: [colleague("courrier")] } })).toBe(false);
  });

  test("à la fin d'un travail, la boîte des validations est relue encore une fois, après la barre", async () => {
    answer = (call) =>
      call.url === "/api/channels/colleagues"
        ? Response.json({ colleagues: [colleague("courrier")] })
        : call.url === "/api/approvals"
          ? Response.json({ enabled: true, requests: [], questions: [] })
          : undefined;
    const { row } = renderSidebar([colleague("courrier", { working: true })]);
    await row("courrier");
    act(() =>
      ServerSocket.opened[0]?.say({
        channelId: "sujet-courrier",
        lastMessage: "Voici le point.",
        lastMessageAt: "2026-12-08T10:00:00.000Z",
        lastMessageAgentId: "courrier",
        busy: false,
      }),
    );
    await waitFor(() =>
      expect(
        calls.filter((call) => call.url === "/api/approvals"),
      ).toHaveLength(2),
    );
    const urls = calls.map((call) => call.url);
    expect(urls.lastIndexOf("/api/approvals")).toBeGreaterThan(
      urls.indexOf("/api/channels/colleagues"),
    );
  });

  test("une conversation que la liste ne tient pas ne fait pas relire la recherche ouverte", async () => {
    answer = (call) =>
      call.url.startsWith("/api/channels/search")
        ? Response.json({
            colleagues: [],
            channels: [{ ...group("g2"), summary: "Budget commun" }],
            more: false,
          })
        : call.url === "/api/channels/colleagues"
          ? Response.json({ colleagues: [colleague("courrier")] })
          : undefined;
    const { client, view, user } = renderSidebar([colleague("courrier")]);
    // La liste des conversations, que la page d'une conversation garde en cache.
    client.setQueryData(channelKeys.list(), {
      pages: [{ channels: [], nextCursor: null }],
      pageParams: [""],
    });
    await user.type(
      await view.findByRole("searchbox", {
        name: "Search Bots, by name or role, topics and groups",
      }),
      "budget",
    );
    await view.findByRole("link", { name: /Budget commun/ });
    act(() =>
      ServerSocket.opened[0]?.say({
        channelId: "inconnue",
        lastMessage: "Bonjour.",
        lastMessageAt: "2026-12-08T10:00:00.000Z",
        lastMessageAgentId: "courrier",
      }),
    );
    await settleReactWork();
    expect(
      calls.filter((call) => call.url.startsWith("/api/channels/search")),
    ).toHaveLength(1);
  });

  test("un évènement de la file seule ne fait pas relire la barre", async () => {
    answer = (call) =>
      call.url === "/api/channels/colleagues"
        ? Response.json({ colleagues: [colleague("courrier")] })
        : undefined;
    const { row } = renderSidebar([colleague("courrier")]);
    await row("courrier");
    act(() =>
      ServerSocket.opened[0]?.say({
        channelId: "sujet-courrier",
        lastMessage: null,
        lastMessageAt: null,
        lastMessageAgentId: null,
        queue: true,
      }),
    );
    await settleReactWork();
    expect(calls.map((call) => call.url)).not.toContain(
      "/api/channels/colleagues",
    );
  });
});
