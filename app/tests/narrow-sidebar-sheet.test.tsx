import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { SidebarProvider } from "@/components/ui/sidebar";
import { agentKeys } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { browserKeys } from "@/lib/browser/queries";
import {
  type ChannelSummary,
  type ColleagueRow,
  channelKeys,
} from "@/lib/channels/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { appConfig } from "@/lib/generated/application-config";
import { AppHotkeys } from "@/lib/hotkeys/app-hotkeys";
import { ariaKeyshortcuts, getHotkey } from "@/lib/hotkeys/hotkeys";
import { oublierLaRecherche } from "@/lib/hotkeys/recherche-barre";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { settleReactWork } from "./settle-react-work";

/*
 * In a narrow window (under 768px) the sidebar is a sheet over the page. Picking a conversation in
 * it opened that conversation behind the sheet, and the sheet stayed open until the person clicked
 * outside it, so it looked as if nothing had happened. Every way out of the sheet to a page closes
 * it; typing in its search box and opening its menus does not.
 */

class OfflineWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  onclose = null;
  onerror = null;
  onmessage = null;
  onopen = null;
  close() {}
  send() {}
}

const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;
const clients: QueryClient[] = [];

beforeAll(() => {
  // The width of the Windows window this was found in.
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 520,
    height: 840,
  });
  globalThis.WebSocket = OfflineWebSocket as unknown as typeof WebSocket;
});
beforeEach(() => {
  globalThis.fetch = Object.assign(
    async () => Response.json({ error: "not served" }, { status: 404 }),
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  oublierLaRecherche();
  for (const client of clients) client.clear();
  clients.length = 0;
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

/** Escouade (#506) : une ligne par collègue IA, son sujet en cours en seconde ligne. */
function colleague(agentId: string, title: string): ColleagueRow {
  return {
    agentId,
    name: "Personal Assistant",
    active: true,
    pinned: false,
    assigned: false,
    currentChannelId: `sujet-${agentId}`,
    title,
    lastMessageAt: "2026-11-08T14:00:00Z",
    unread: [],
    working: false,
    waiting: false,
  };
}

function conversation(id: string, summary: string): ChannelSummary {
  return {
    id,
    name: "Personal Assistant, Research",
    agentIds: ["assistant", "research"],
    threadId: id,
    active: true,
    lastMessageAt: "2026-11-08T14:00:00Z",
    summary,
    lastMessage: null,
    lastMessageAgentId: null,
    createdAt: "2026-11-08T13:00:00Z",
    pinned: false,
    lastReadAt: "2026-11-08T14:00:00Z",
  };
}

function renderNarrowApp(start = "/group/models") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  clients.push(queryClient);
  // The personal edition, as on the Windows install.
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    localEvaluation: true,
    edition: "personal",
  });
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "dana",
    name: "Dana Fresh",
    email: "dana@example.com",
    role: "admin",
    onboarding: null,
  });
  queryClient.setQueryData(userPreferencesQueryOptions("dana").queryKey, {
    messageListEmphasis: "thread",
    approvalCardExplained: false,
    narration: null,
    skin: "openbot",
    proactive: "on",
  });
  queryClient.setQueryData(agentKeys.list(false), []);
  queryClient.setQueryDefaults(botLifecycleKeys.attention, {
    staleTime: Number.POSITIVE_INFINITY,
    refetchInterval: false,
  });
  queryClient.setQueryData(botLifecycleKeys.attention, {
    bots: [],
    lastPingId: null,
  });
  // OpenBot can run a browser here: Teach a Bot would be in the sidebar if a recording had somewhere to go.
  queryClient.setQueryDefaults(browserKeys.state, { refetchInterval: false });
  queryClient.setQueryData(browserKeys.state, {
    available: true,
    computerId: "",
    open: false,
    tabs: [],
  });
  // Escouade (#506) : la ligne d'un collègue IA, et un groupe, ouvert.
  queryClient.setQueryData(channelKeys.colleagues(), [
    colleague("assistant", "Hacker News Top Stories"),
  ]);
  queryClient.setQueryData(channelKeys.groups(), {
    pages: [
      {
        channels: [conversation("models", "AI Model and Agent Framework")],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
  const shell = () => (
    <SidebarProvider>
      <AppSidebar />
      {/* The page's own Show sidebar button, which is how a narrow window opens the sheet. */}
      <SidebarToggle />
    </SidebarProvider>
  );
  /*
   * Escouade (#1449) : comme dans l'application, chaque mise en page monte sa propre barre, et les
   * réglages n'ont pas celle de l'application. Les raccourcis, eux, valent pour toutes.
   */
  const root = createRootRoute({
    component: () => (
      <>
        <AppHotkeys />
        <Outlet />
      </>
    ),
  });
  const app = createRoute({
    getParentRoute: () => root,
    id: "app",
    component: shell,
  });
  const pages = [
    "/",
    "/group/$channelId",
    "/bots",
    "/connections",
    "/channel/new",
  ].map((path) =>
    createRoute({ getParentRoute: () => app, path, component: () => null }),
  );
  const settings = createRoute({
    getParentRoute: () => root,
    path: "/settings",
    component: () => <p>Settings</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([app.addChildren(pages), settings]),
    history: createMemoryHistory({ initialEntries: [start] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });
  return {
    view,
    user,
    router,
    /** Opens the sheet as a person does, and answers with it. */
    async openSheet() {
      await user.click(
        await view.findByRole("button", { name: "Show sidebar" }),
      );
      return view.findByRole("dialog", { name: "Sidebar" });
    },
    async sheetCloses() {
      // `hidden`, because a dialog opened over the sheet hides it from the accessibility tree
      // without closing it.
      await waitFor(() =>
        expect(
          view.queryByRole("dialog", { name: "Sidebar", hidden: true }),
        ).toBeNull(),
      );
    },
  };
}

test.each([
  [
    "a Bot's row",
    "link",
    /Hacker News Top Stories/,
    "/bots/assistant/conversation",
  ],
  [
    "the conversation already open",
    "link",
    /AI Model and Agent Framework/,
    "/group/models",
  ],
  ["Bots", "link", /^Bots/, "/bots"],
  ["Connections", "link", /^Connections/, "/connections"],
  // A link drawn as a button: it still goes somewhere.
  ["New message", "button", /^New message$/, "/channel/new"],
] as const)(
  "picking %s in the narrow sheet closes it and opens the page",
  async (_label, role, name, path) => {
    const app = renderNarrowApp();
    const sheet = await app.openSheet();
    await app.user.click(await within(sheet).findByRole(role, { name }));
    await app.sheetCloses();
    expect(app.router.state.location.pathname).toBe(path);
  },
);

test("sur mobile, la marque apparaît dans le volet de navigation ouvert", async () => {
  const app = renderNarrowApp();
  await app.view.findByRole("button", { name: "Show sidebar" });
  expect(
    app.view.queryByRole("link", { name: appConfig.brand.productName }),
  ).toBeNull();
  const sheet = await app.openSheet();
  const home = within(sheet).getByRole("link", {
    name: appConfig.brand.productName,
  });
  expect(home.getAttribute("href")).toBe("/");
  expect(home.closest("[data-sidebar=header]")).toBeTruthy();
  expect(home.querySelector("[data-logo=escouade]")).toBeTruthy();
  expect(
    within(sheet).getByRole("button", { name: /Dana Fresh/ }),
  ).toBeTruthy();
});

test("tant qu'un enregistrement n'a pas de destination, la barre latérale n'offre pas « Teach a Bot », même là où un navigateur peut tourner", async () => {
  const app = renderNarrowApp();
  const sheet = await app.openSheet();
  await within(sheet).findByRole("link", { name: /^Bots/ });
  expect(within(sheet).queryByRole("link", { name: /Teach a Bot/ })).toBeNull();
  expect(
    within(sheet).queryByRole("link", { name: /Former un collègue IA/ }),
  ).toBeNull();
});

test("Settings in the account menu closes the sheet and opens Settings", async () => {
  const app = renderNarrowApp();
  const sheet = await app.openSheet();
  await app.user.click(
    within(sheet).getByRole("button", { name: /Dana Fresh/ }),
  );
  // The menu opens over the sheet; opening it leaves the sheet where it is.
  const menu = await app.view.findByRole("menu");
  expect(app.view.getByRole("dialog", { name: "Sidebar" })).toBeTruthy();
  await app.user.click(
    within(menu).getByRole("menuitem", { name: "Settings" }),
  );
  await app.sheetCloses();
  expect(app.router.state.location.pathname).toBe("/settings");
});

test("searching the sheet keeps it open", async () => {
  const app = renderNarrowApp();
  const sheet = await app.openSheet();
  await app.user.type(
    within(sheet).getByRole("searchbox", {
      name: "Search Bots, by name or role, topics and groups",
    }),
    "hacker",
  );
  expect(app.view.getByRole("dialog", { name: "Sidebar" })).toBeTruthy();
  expect(
    within(sheet).getByRole("searchbox", {
      name: "Search Bots, by name or role, topics and groups",
    }),
  ).toHaveProperty("value", "hacker");
  expect(app.router.state.location.pathname).toBe("/group/models");
});

/** Ctrl, or ⌘ where the app reads the platform as a Mac: the key the search shortcut takes here. */
const MOD = ariaKeyshortcuts(getHotkey("search").combo).split("+")[0];

test("Ctrl/⌘+K opens the narrow sheet with the focus in its search, not on its first link (#1449)", async () => {
  const app = renderNarrowApp();
  await app.view.findByRole("button", { name: "Show sidebar" });
  expect(app.view.queryByRole("dialog", { name: "Sidebar" })).toBeNull();

  await app.user.keyboard(`{${MOD}>}k{/${MOD}}`);

  const sheet = await app.view.findByRole("dialog", { name: "Sidebar" });
  const field = within(sheet).getByRole("searchbox", {
    name: "Search Bots, by name or role, topics and groups",
  });
  await waitFor(() => expect(document.activeElement).toBe(field));
  // The sheet stays open, on the page it was opened over.
  expect(app.router.state.location.pathname).toBe("/group/models");

  // Opened by its button, it puts the focus where it always did, not in the search.
  await app.user.keyboard("{Escape}");
  await app.sheetCloses();
  const again = await app.openSheet();
  await settleReactWork();
  expect(document.activeElement).not.toBe(
    within(again).getByRole("searchbox", {
      name: "Search Bots, by name or role, topics and groups",
    }),
  );
});

test("Ctrl/⌘+K from Settings, which has no app sidebar, opens the home page's sheet with the focus in its search (#1449)", async () => {
  const app = renderNarrowApp("/settings");
  await app.view.findByText("Settings");

  await app.user.keyboard(`{${MOD}>}k{/${MOD}}`);

  await waitFor(() => expect(app.router.state.location.pathname).toBe("/"));
  // The new sidebar starts out believing the window is wide: the request still opens the sheet.
  const sheet = await app.view.findByRole("dialog", { name: "Sidebar" });
  const field = within(sheet).getByRole("searchbox", {
    name: "Search Bots, by name or role, topics and groups",
  });
  await waitFor(() => expect(document.activeElement).toBe(field));
});
