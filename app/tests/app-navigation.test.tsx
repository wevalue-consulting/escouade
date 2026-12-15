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
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { agentKeys } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { channelKeys } from "@/lib/channels/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { appConfig } from "@/lib/generated/application-config";
import { type GroupConversation, groupKeys } from "@/lib/groups";
import { NAVIGATION, navigationFor } from "@/lib/navigation";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { Route as AppFrame } from "@/routes/_authed/_app";
import { Route as GroupPage } from "@/routes/_authed/_app/group/$channelId";
import { Route as AdminFrame } from "@/routes/_authed/admin/route";
import { Route as SettingsFrame } from "@/routes/_authed/settings/route";
import { settleReactWork } from "./settle-react-work";

/*
 * OpenBot's destinations live in one list (`lib/navigation.ts`) that the sidebar and every skin draw
 * from. This holds the sidebar to that list exactly: the same entries, in the same order, at the
 * same addresses, with Admin only for admins. A destination added to the list and not drawn, or
 * drawn here and not added to the list, fails.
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
  GlobalRegistrator.register({ url: "http://localhost/" });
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
  for (const client of clients) client.clear();
  clients.length = 0;
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

function renderSidebar(
  role: "admin" | "user",
  edition: "team" | "personal" = "team",
  /** Serve `/api/me` with this body instead of seeding the person, so the real read runs. */
  me?: Record<string, unknown>,
  path = "/",
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  clients.push(queryClient);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    localEvaluation: edition === "personal",
    edition,
  });
  const person = {
    id: "maya",
    name: "Maya Chen",
    email: "maya@example.com",
    role,
    onboarding: null,
  };
  if (me) {
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL) =>
        new URL(String(input), "http://localhost/").pathname === "/api/me"
          ? Response.json({ user: person, ...me })
          : Response.json({ error: "not served" }, { status: 404 }),
      { preconnect: originalFetch.preconnect },
    );
  } else {
    queryClient.setQueryData(authKeys.currentUser(), person);
  }
  queryClient.setQueryData(userPreferencesQueryOptions("maya").queryKey, {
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
  // One question waiting, so the Bots entry carries its badge.
  queryClient.setQueryData(botLifecycleKeys.attention, {
    bots: [
      {
        agentId: "expenses",
        name: "Expenses",
        questions: 1,
        approvals: 0,
        handoffs: 0,
        unread: 0,
        paused: false,
        notify: "all",
        items: 0,
        tasks: { needsInput: 0, ready: 0, failed: 0 },
      },
    ],
    lastPingId: null,
  });
  queryClient.setQueryData(channelKeys.list(), {
    pages: [{ channels: [], nextCursor: null }],
    pageParams: [""],
  });
  // Une seconde tentative comme dans l’application, sans attente dans le test.
  for (const key of [channelKeys.detail("guide"), groupKeys.detail("guide")])
    queryClient.setQueryDefaults(key, { retry: 1, retryDelay: 0 });
  queryClient.setQueryData(channelKeys.detail("guide"), {
    id: "guide",
    name: "Groupe du guide",
    agentIds: [],
  });
  queryClient.setQueryData(groupKeys.detail("guide"), {
    bots: [],
    people: [],
    messages: [],
  });
  const root = createRootRoute({ component: Outlet });
  const authed = createRoute({
    id: "_authed",
    getParentRoute: () => root,
    component: Outlet,
  });
  const app = createRoute({
    id: "_app",
    getParentRoute: () => authed,
    component: AppFrame.options.component,
  });
  const home = createRoute({
    path: "/",
    getParentRoute: () => app,
    component: () => null,
  });
  const group = createRoute({
    path: "group/$channelId",
    getParentRoute: () => app,
    component: GroupPage.options.component,
  });
  const admin = createRoute({
    path: "admin",
    getParentRoute: () => authed,
    component: AdminFrame.options.component,
  });
  const settings = createRoute({
    path: "settings",
    getParentRoute: () => authed,
    component: SettingsFrame.options.component,
  });
  const router = createRouter({
    routeTree: root.addChildren([
      authed.addChildren([app.addChildren([home, group]), admin, settings]),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { view, user: userEvent.setup({ document }), queryClient };
}

test("le groupe garde une seule barre au-dessus du fil et la marque dans le lien d'accueil", async () => {
  const { view } = renderSidebar("user", "team", undefined, "/group/guide");
  const title = await view.findByText("Groupe du guide");
  const panel = title.closest("[data-slot=sidebar-inset]");
  expect(
    panel?.querySelectorAll("[data-slot=conversation-header]").length,
  ).toBe(1);
  expect(title.closest("[data-slot=conversation-header]")).toBeTruthy();
  expect(view.container.querySelector("[data-slot=escouade-band]")).toBeNull();
  expect(
    view.container.querySelector("[data-slot=sidebar-wrapper] > header"),
  ).toBeNull();
  const brand = view.getByRole("link", { name: appConfig.brand.productName });
  expect(brand.closest("[data-sidebar=header]")).toBeTruthy();
  expect(brand.getAttribute("href")).toBe("/");
  expect(brand.querySelector("[data-logo=escouade]")).toBeTruthy();
  expect(brand.classList.contains("ring-sidebar-ring")).toBe(true);
  expect(brand.className).toContain("focus-visible:ring-");
  expect(view.getByRole("button", { name: /Maya Chen/ })).toBeTruthy();
});

// #1276. À la reconnexion, une seule des deux lectures est refusée.
// Le titre et la liste des membres proviennent de caches distincts.
async function openGroup() {
  const { queryClient, view, user } = renderSidebar(
    "user",
    "team",
    undefined,
    "/group/guide",
  );
  const queryKey = groupKeys.detail("guide");
  const channel = queryClient.getQueryData(channelKeys.detail("guide"));
  const group: GroupConversation = {
    bots: [{ id: "courrier", name: "Courrier" }],
    people: [
      { userId: "ada", name: "Ada", email: "ada@example.test", creator: true },
      {
        userId: "maya",
        name: "Maya Chen",
        email: "maya@example.com",
        creator: false,
      },
    ],
    messages: [
      {
        id: "m1",
        channelId: "guide",
        ownerUserId: "ada",
        agentId: null,
        createdAt: "2026-12-11T09:00:00Z",
        status: "completed",
        text: "Décision du comité",
      },
    ],
  };
  queryClient.setQueryData(queryKey, group);
  await view.findByText("Décision du comité");
  expect(view.getByText("Groupe du guide")).toBeTruthy();

  async function refresh(
    status: number,
    source: "groups" | "channels" = "groups",
  ) {
    let reads = 0;
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL) => {
        if (String(input) !== `/api/${source}/guide`)
          return Response.json({}, { status: 404 });
        reads++;
        if (status !== 200)
          return Response.json({ error: "Incident" }, { status });
        return Response.json(
          source === "groups" ? { ...group, readOnly: true } : { channel },
        );
      },
      { preconnect: originalFetch.preconnect },
    );
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: source === "groups" ? queryKey : channelKeys.detail("guide"),
      });
    });
    return reads;
  }
  return { view, user, refresh, queryClient };
}

test.each([
  [404, "groups"],
  [403, "groups"],
  [404, "channels"],
  [403, "channels"],
] as const)(
  "#1276 : un refus %i sur %s ferme la liste ouverte et retire le titre du seul groupe concerné",
  async (status, source) => {
    const { view, user, refresh } = await openGroup();
    await user.click(view.getByRole("button", { name: "2 people" }));
    await view.findByText("Ada");
    expect(view.getByRole("button", { name: "Leave this group" })).toBeTruthy();
    const reads = await refresh(status, source);
    await waitFor(() => expect(view.queryByText("Ada")).toBeNull());
    expect(reads).toBe(1);
    expect(view.queryByText("2 people")).toBeNull();
    expect(view.queryByText("Groupe du guide")).toBeNull();
    expect(view.queryByText("Décision du comité")).toBeNull();
    expect(view.queryByRole("dialog")).toBeNull();
    expect(
      view.getByText("This group is unavailable.").closest('[role="alert"]'),
    ).toBeTruthy();
    expect(view.getByRole("button", { name: /Maya Chen/ })).toBeTruthy();
    // Une lecture de nouveau autorisée ne doit pas rouvrir la liste des membres.
    if (source === "channels") {
      await refresh(200, "channels");
      expect(view.queryByText("Décision du comité")).toBeNull();
    }
    await refresh(200, "groups");
    await view.findByText("Décision du comité");
    expect(view.getByText("Groupe du guide")).toBeTruthy();
    expect(await view.findByRole("button", { name: "2 people" })).toBeTruthy();
    expect(view.queryByRole("dialog")).toBeNull();
  },
);

test.each(["channels", "groups"] as const)(
  "#1276 : sans titre en cache, Recharger attend les deux lectures (%s en premier)",
  async (first) => {
    const { queryClient, view, user } = await openGroup();
    const key = channelKeys.detail("guide");
    const channel = queryClient.getQueryData(key);
    const groupKey = groupKeys.detail("guide");
    const group = queryClient.getQueryData(groupKey);
    // Le fil était chargé. Le canal, lui, repart sans données et reçoit 404.
    await act(async () => {
      await queryClient.resetQueries({ queryKey: key });
    });
    await view.findByText("This group is unavailable.");
    expect(queryClient.getQueryData(key)).toBeUndefined();

    const title = Promise.withResolvers<Response>();
    const conversation = Promise.withResolvers<Response>();
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL) => {
        if (String(input) === "/api/channels/guide") return title.promise;
        if (String(input) === "/api/groups/guide") return conversation.promise;
        return Response.json({}, { status: 404 });
      },
      { preconnect: originalFetch.preconnect },
    );
    function hidden() {
      expect(view.queryByText("Décision du comité")).toBeNull();
      expect(view.queryByText("2 people")).toBeNull();
      expect(view.queryByRole("textbox", { name: "Message" })).toBeNull();
    }
    await user.click(view.getByRole("button", { name: "Reload conversation" }));
    expect(queryClient.isFetching({ queryKey: key })).toBe(1);
    hidden();
    const titleFirst = first === "channels";
    if (titleFirst) title.resolve(Response.json({ channel }));
    else conversation.resolve(Response.json(group));
    const pending = (queryKey: readonly string[]) =>
      queryClient.isFetching({ queryKey });
    await waitFor(() => expect(pending(titleFirst ? key : groupKey)).toBe(0));
    expect(pending(titleFirst ? groupKey : key)).toBe(1);
    hidden();
    if (titleFirst) {
      conversation.resolve(Response.json({}, { status: 403 }));
      await waitFor(() => expect(pending(groupKey)).toBe(0));
      await view.findByText("This group is unavailable.");
      hidden();
    } else {
      // Le dernier message est arrivé pendant que le fil était masqué.
      // Happy DOM ne calcule pas la hauteur du fil qui revient à l’écran.
      const proto = HTMLDivElement.prototype;
      const before = Object.getOwnPropertyDescriptor(proto, "scrollHeight");
      Object.defineProperty(proto, "scrollHeight", {
        configurable: true,
        get(this: HTMLDivElement) {
          return this.firstElementChild?.hasAttribute("data-transcript-column")
            ? 900
            : Reflect.get(HTMLElement.prototype, "scrollHeight", this);
        },
      });
      try {
        title.resolve(Response.json({ channel }));
        await view.findByText("Décision du comité");
        expect(await view.findByText("2 people")).toBeTruthy();
        const column = view.container.querySelector("[data-transcript-column]");
        expect(column?.parentElement?.scrollTop).toBe(900);
      } finally {
        if (before) Object.defineProperty(proto, "scrollHeight", before);
        else Reflect.deleteProperty(proto, "scrollHeight");
      }
    }
  },
);

test("#1276 : une panne puis la lecture seule conservent le brouillon et les membres autorisés", async () => {
  const { view, user, refresh } = await openGroup();
  const field = view.getByRole("textbox", { name: "Message" });
  await user.type(field, "Brouillon");
  expect(await refresh(503)).toBe(2);
  await view.findByRole("button", { name: "Reload conversation" });
  expect(field.isConnected).toBe(true);
  expect(field.textContent).toBe("Brouillon");
  await refresh(200);
  await view.findByText(/You can still read the conversation/);
  expect(field.textContent).toBe("Brouillon");
  expect(view.getByText("Décision du comité")).toBeTruthy();
  expect(view.getByText("Groupe du guide")).toBeTruthy();
  await user.click(view.getByRole("button", { name: "2 people" }));
  await view.findByText("Ada");
  expect(view.queryByRole("button", { name: "Leave this group" })).toBeNull();
});

test.each(["/admin", "/settings"])(
  "%s conserve le retour à l'accueil et l'identité de la personne",
  async (path) => {
    const { view } = renderSidebar(
      "admin",
      "team",
      {
        user: {
          id: "maya",
          name: "",
          email: "maya@example.com",
          role: "admin",
          onboarding: null,
        },
      },
      path,
    );
    const identity = await view.findByText("maya@example.com");
    expect(identity.closest("[data-sidebar=footer]")).toBeTruthy();
    const back = view.getByRole("link", {
      name: `Back to app · ${appConfig.brand.productName}`,
    });
    expect(back.getAttribute("href")).toBe("/");
    expect(back.closest("[data-sidebar=header]")).toBeTruthy();
    expect(back.querySelector("[data-logo=escouade]")).toBeTruthy();
    expect(
      view.container.querySelector("[data-slot=escouade-band]"),
    ).toBeNull();
  },
);

/** Label and address of every link in `root`, in document order. */
function links(root: HTMLElement) {
  return [...root.querySelectorAll("a[href]")].map((link) => ({
    label: link.textContent?.trim() ?? "",
    to: link.getAttribute("href"),
  }));
}

function expected(role: "admin" | "user", section: "primary" | "account") {
  return navigationFor(role)
    .filter((item) => item.section === section)
    .map((item) => ({ label: item.label, to: item.to }));
}

test.each(["user", "admin"] as const)(
  "the sidebar draws exactly the shared list for a %s",
  async (role) => {
    const { view, user } = renderSidebar(role);
    const footer = await waitFor(() => {
      const element = view.container.querySelector<HTMLElement>(
        '[data-sidebar="footer"]',
      );
      if (!element) throw new Error("No sidebar footer");
      return element;
    });
    expect(
      links(footer).map(({ label, to }) => ({
        label: label.replace(/\d+$/, ""),
        to,
      })),
    ).toEqual(expected(role, "primary"));
    // Scheduled work has its own place beside Bots, where somebody looking for it looks first.
    expect(
      within(footer)
        .getByRole("link", { name: "Routines" })
        .getAttribute("href"),
    ).toBe("/routines");
    // Bots keeps its count of what waits on the person, and only Bots has one.
    const badge = within(footer).getByRole("img", {
      name: "1 thing needs you",
    });
    expect(badge.closest("a")?.getAttribute("href")).toBe("/bots");

    await user.click(view.getByRole("button", { name: /Maya Chen/ }));
    const menu = await view.findByRole("menu");
    const items = within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent?.trim());
    expect(items).toEqual([
      ...expected(role, "account").map((item) => item.label),
      "Sign out",
    ]);
    expect(links(menu)).toEqual(expected(role, "account"));
  },
);

test("the running OpenBot version sits to the right of the person's name, in one row, from /api/me", async () => {
  const { view } = renderSidebar("user", "team", { version: "v0.3.1" });
  const version = await view.findByText("v0.3.1");
  const account = view.getByRole("button", { name: /Maya Chen/ });
  expect(account.contains(version)).toBe(true);
  // The name, then the version, side by side in one row that splits its width 80/20.
  const name = within(account).getByText("Maya Chen");
  expect(name.nextElementSibling).toBe(version);
  const row = name.parentElement;
  expect(row).toBe(version.parentElement);
  expect(row?.className).toContain("grid-cols-[4fr_1fr]");
  expect(version.className).toContain("text-right");
});

test.each([
  ["null", { version: null }],
  ["absent", {}],
])("no version line when the server has none (%s)", async (_label, me) => {
  const { view } = renderSidebar("user", "team", me);
  const account = await view.findByRole("button", { name: /Maya Chen/ });
  expect(
    view.container.ownerDocument.querySelector('[data-slot="openbot-version"]'),
  ).toBeNull();
  expect(account.textContent).not.toMatch(/v\d/);
});

test("Admin is in the list for admins only", () => {
  const ids = (role: string | undefined) =>
    navigationFor(role).map((item) => item.id);
  expect(ids("admin")).toEqual(NAVIGATION.map((item) => item.id));
  expect(ids("user")).not.toContain("admin");
  expect(ids(undefined)).not.toContain("admin");
  expect(ids("user")).toEqual([
    "bots",
    "routines",
    "capabilities",
    "connections",
    "settings",
    // Escouade (#85) : revoir l'accueil, pour tout le monde.
    "decouvrir",
  ]);
});

/*
 * Escouade (#84, spec 03 §6) : l'entrée « Escouade pour les organisations » (« OpenBot for
 * Business »), un dialogue de l'offre commerciale de l'amont à la place d'Administration, est retirée.
 */
test("the personal edition has no Admin or Capabilities, and nothing in Admin's place", () => {
  const personal = navigationFor("admin", "personal");
  expect(personal.some((item) => item.to === "/admin")).toBe(false);
  // Skills and Memory open from the Bots page instead.
  expect(personal.map((item) => item.id)).toEqual([
    "bots",
    "routines",
    "connections",
    "settings",
    "decouvrir",
  ]);
  // The team edition is unchanged.
  expect(navigationFor("admin")).toEqual(navigationFor("admin", "team"));
  expect(navigationFor("admin").map((item) => item.id)).toContain("admin");
});

test("in the personal edition the menu has no Admin and no commercial entry", async () => {
  const { view, user } = renderSidebar("admin", "personal");
  await user.click(await view.findByRole("button", { name: /Maya Chen/ }));
  const menu = await view.findByRole("menu");
  expect(within(menu).queryByRole("menuitem", { name: "Admin" })).toBeNull();
  for (const name of [
    "OpenBot for Business",
    "Escouade pour les organisations",
  ])
    expect(within(menu).queryByRole("menuitem", { name })).toBeNull();
  expect(within(menu).getByRole("menuitem", { name: "Settings" })).toBeTruthy();
});

test("a single-person install has no Sign out, because nobody signed in", async () => {
  // OpenBot Desktop: no identity provider, so Sign out could only ever fail with "No identity
  // provider is configured." and leave the person where they were.
  const { view, user } = renderSidebar("admin", "personal");
  await user.click(await view.findByRole("button", { name: /Maya Chen/ }));
  const menu = await view.findByRole("menu");
  expect(within(menu).queryByRole("menuitem", { name: "Sign out" })).toBeNull();
  expect(within(menu).getAllByRole("menuitem").length).toBeGreaterThan(0);
});
