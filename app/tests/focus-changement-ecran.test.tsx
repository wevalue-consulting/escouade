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
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  redirect,
  useNavigate,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CapabilitiesShell } from "@/components/capabilities/capabilities-shell";
import { Composer } from "@/components/channels/composer/composer";
import { PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { agentKeys } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { channelKeys } from "@/lib/channels/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import {
  type Arrival,
  afterRelease,
  arrival,
  departureFrom,
  focusArrival,
  followScreenChanges,
  RELEASE_MS,
} from "@/lib/screen-focus";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { Route as AppFrame } from "@/routes/_authed/_app";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#832) : d'un écran à l'autre, le focus va au titre du nouvel écran, qu'un lecteur d'écran
 * annonce, sauf quand la personne travaille dans l'écran (un filtre, un onglet), au premier
 * affichage, et quand l'écran prend le focus lui-même (un champ, la zone de message).
 *
 * Le cadre est le vrai (`_app.tsx` : la barre de gauche de l'application, `SidebarInset`), et les
 * onglets de Capacités les vrais (`CapabilitiesShell`) ; la conversation est la vraie zone de message
 * (`Composer`, `autoFocus`), comme `ConversationView` la monte. Le routeur suit les changements
 * d'écran comme celui de l'application (`followScreenChanges`, voir `router.test.ts`). Le vrai
 * navigateur, avec le passage d'écran et ce qu'en lit l'arbre d'accessibilité :
 * `mouvement-signature-navigateur.test.tsx`.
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
const stops: (() => void)[] = [];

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
  for (const stop of stops) stop();
  stops.length = 0;
  for (const client of clients) client.clear();
  clients.length = 0;
  globalThis.fetch = originalFetch;
  document.body.innerHTML = "";
});
afterAll(async () => {
  await settleReactWork();
  globalThis.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

/** Un écran de liste, avec son filtre : un paramètre de l'adresse. */
function BotsScreen() {
  const navigate = useNavigate();
  return (
    <PageShell
      action={
        <Button
          onClick={() =>
            void navigate({ to: ".", search: { filtre: "actifs" } } as never)
          }
          type="button"
          variant="outline"
        >
          Active only
        </Button>
      }
      title="Bots"
    >
      <Button type="button">Open the first Bot</Button>
    </PageShell>
  );
}

function renderApp(path: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  clients.push(queryClient);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    localEvaluation: false,
    edition: "team",
  });
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "maya",
    name: "Maya Chen",
    email: "maya@example.com",
    role: "user",
    onboarding: null,
  });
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
  queryClient.setQueryData(botLifecycleKeys.attention, {
    bots: [],
    lastPingId: null,
  });
  queryClient.setQueryData(channelKeys.list(), {
    pages: [{ channels: [], nextCursor: null }],
    pageParams: [""],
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
  const capabilities = createRoute({
    path: "capabilities",
    getParentRoute: () => app,
    component: Outlet,
  });
  const router = createRouter({
    routeTree: root.addChildren([
      authed.addChildren([
        app.addChildren([
          // Un écran sans titre de `PageShell`.
          createRoute({
            path: "/",
            getParentRoute: () => app,
            component: () => (
              <div>
                <p>Good morning</p>
                <Button type="button">Start</Button>
              </div>
            ),
          }),
          createRoute({
            path: "bots",
            getParentRoute: () => app,
            component: BotsScreen,
          }),
          createRoute({
            path: "routines",
            getParentRoute: () => app,
            component: () => (
              <PageShell title="Routines">
                <Button type="button">New routine</Button>
              </PageShell>
            ),
          }),
          // Un écran qui prend le focus au montage : son premier champ.
          createRoute({
            path: "connections",
            getParentRoute: () => app,
            component: () => (
              <PageShell title="Connections">
                {/* biome-ignore lint/a11y/noAutofocus: l'écran prend le focus lui-même, c'est le cas éprouvé. */}
                <input aria-label="Search apps" autoFocus />
              </PageShell>
            ),
          }),
          capabilities.addChildren([
            createRoute({
              path: "/",
              getParentRoute: () => capabilities,
              beforeLoad: () => {
                throw redirect({ to: "/capabilities/skills", replace: true });
              },
            }),
            createRoute({
              path: "skills",
              getParentRoute: () => capabilities,
              component: () => (
                <CapabilitiesShell>
                  <p>Skills body</p>
                </CapabilitiesShell>
              ),
            }),
            createRoute({
              path: "memory",
              getParentRoute: () => capabilities,
              component: () => (
                <CapabilitiesShell>
                  <p>Memory body</p>
                </CapabilitiesShell>
              ),
            }),
          ]),
          // Une conversation : la zone de message prend le focus, comme `ConversationView` la monte.
          createRoute({
            path: "channel/new",
            getParentRoute: () => app,
            component: () => (
              <div className="flex flex-col">
                <p>Write to a Bot</p>
                <Composer autoFocus channelId="new" onSubmit={() => {}} />
              </div>
            ),
          }),
        ]),
        // Hors du cadre de l'application, avec un autre cadre : le menu du compte y mène.
        createRoute({
          path: "settings",
          getParentRoute: () => authed,
          component: () => (
            <main>
              <PageShell title="Settings">
                <Button type="button">Theme</Button>
              </PageShell>
            </main>
          ),
        }),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  stops.push(followScreenChanges(router));
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { view, router, user: userEvent.setup({ document }) };
}

/** Le lien de la barre de gauche vers cette adresse. */
function sidebarLink(href: string): HTMLElement {
  const link = document.querySelector<HTMLElement>(
    `[data-slot="sidebar"] a[href="${href}"]`,
  );
  if (!link) throw new Error(`no sidebar link to ${href}`);
  return link;
}

/** Le titre de l'écran, quand il est là. */
async function title(name: string): Promise<HTMLElement> {
  return waitFor(() => {
    const heading = document.querySelector<HTMLElement>(
      'main h1[data-slot="page-title"]',
    );
    if (heading?.textContent !== name) throw new Error(`no title ${name}`);
    return heading;
  });
}

/** Le cadre de l'écran. */
function frame(): HTMLElement {
  const main = document.querySelector<HTMLElement>(
    '[data-slot="sidebar-inset"]',
  );
  if (!main) throw new Error("no main");
  return main;
}

describe("d'un écran à l'autre, le focus va au titre du nouvel écran (#832)", () => {
  test("un clic sur une ligne de la barre de gauche met le focus sur le titre du nouvel écran, qu'un lecteur d'écran annonce", async () => {
    const { view, user } = renderApp("/");
    await view.findByText("Good morning");
    await user.click(sidebarLink("/bots"));
    const heading = await title("Bots");
    await waitFor(() => expect(document.activeElement).toBe(heading));
    // Ce qu'annonce un lecteur d'écran : l'élément qui a le focus, un titre de niveau 1 et son nom.
    expect(view.getByRole("heading", { level: 1, name: "Bots" })).toBe(heading);
    expect(heading.closest("main")).toBe(frame());
  });

  test("au clavier, Tab suivant mène au contenu du nouvel écran, et le titre reste hors de l'ordre de Tab", async () => {
    const { view, user } = renderApp("/");
    await view.findByText("Good morning");
    sidebarLink("/routines").focus();
    await user.keyboard("{Enter}");
    const heading = await title("Routines");
    await waitFor(() => expect(document.activeElement).toBe(heading));
    await user.tab();
    expect(document.activeElement).toBe(
      view.getByRole("button", { name: "New routine" }),
    );
    // Focalisable par script seulement, pour de bon : pas un arrêt de Tab.
    expect(heading.getAttribute("tabindex")).toBe("-1");
  });

  test("un changement de filtre ne déplace pas le focus, ni des données relues", async () => {
    const { view, router, user } = renderApp("/");
    await view.findByText("Good morning");
    await user.click(sidebarLink("/bots"));
    await title("Bots");
    const filter = view.getByRole("button", { name: "Active only" });
    await user.click(filter);
    await waitFor(() =>
      expect(router.state.location.search).toEqual({ filtre: "actifs" }),
    );
    await settleReactWork();
    expect(document.activeElement).toBe(filter);
    await router.invalidate();
    await settleReactWork();
    expect(document.activeElement).toBe(filter);
  });

  test("au premier affichage, le focus reste où le navigateur l'a mis", async () => {
    renderApp("/bots");
    await title("Bots");
    await settleReactWork();
    expect(document.activeElement).toBe(document.body);
  });

  test("un écran sans titre : le focus va à son cadre, focalisable le temps de l'avoir", async () => {
    const { view, user } = renderApp("/bots");
    await title("Bots");
    expect(frame().hasAttribute("tabindex")).toBe(false);
    sidebarLink("/").focus();
    await user.keyboard("{Enter}");
    await view.findByText("Good morning");
    await waitFor(() => expect(document.activeElement).toBe(frame()));
    expect(frame().getAttribute("tabindex")).toBe("-1");
    await user.tab();
    expect(document.activeElement).toBe(
      view.getByRole("button", { name: "Start" }),
    );
    // Un clic dans la page ne lui rendra pas le focus.
    expect(frame().hasAttribute("tabindex")).toBe(false);
  });

  test("le bouton Retour du navigateur, depuis le cadre d'un écran sans titre : le focus va au titre de l'écran d'avant", async () => {
    const { view, router, user } = renderApp("/bots");
    await title("Bots");
    sidebarLink("/").focus();
    await user.keyboard("{Enter}");
    await view.findByText("Good morning");
    await waitFor(() => expect(document.activeElement).toBe(frame()));
    // Le cadre reste d'un écran à l'autre : avoir le focus ne fait pas de lui un élément de l'écran.
    router.history.back();
    const heading = await title("Bots");
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  test("un écran qui prend le focus au montage le garde : son premier champ", async () => {
    const { view, user } = renderApp("/");
    await view.findByText("Good morning");
    await user.click(sidebarLink("/connections"));
    await title("Connections");
    await settleReactWork();
    expect(document.activeElement).toBe(
      view.getByRole("textbox", { name: "Search apps" }),
    );
  });

  test("une conversation garde sa logique : la zone de message prend le focus", async () => {
    const { view, user } = renderApp("/bots");
    await title("Bots");
    await user.click(sidebarLink("/channel/new"));
    await view.findByText("Write to a Bot");
    await waitFor(() =>
      expect(
        document.activeElement?.closest("[contenteditable]") ??
          document.activeElement?.querySelector("[contenteditable]"),
      ).toBeTruthy(),
    );
    await settleReactWork();
    expect(frame().contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(frame());
  });

  test("un onglet de l'écran : le focus passe à l'onglet du nouvel écran, pas au titre", async () => {
    const { view, user } = renderApp("/bots");
    await title("Bots");
    await user.click(sidebarLink("/capabilities"));
    const heading = await title("Capabilities");
    await view.findByText("Skills body");
    await waitFor(() => expect(document.activeElement).toBe(heading));
    // Les onglets sont des liens dessinés en boutons (`role="button"`), dans le `<nav>` de l'écran.
    const tab = view.getByRole("button", { name: "Memory" });
    expect(tab.closest("nav")?.getAttribute("aria-label")).toBe("Capabilities");
    await user.click(tab);
    await view.findByText("Memory body");
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("href")).toBe(
        "/capabilities/memory",
      ),
    );
    // L'onglet du nouvel écran : celui d'avant est parti avec son écran.
    expect(tab.isConnected).toBe(false);
    expect(document.activeElement?.closest("nav")).toBeTruthy();
  });

  test("le menu du compte : une fois fermé, le focus va au titre de l'écran qu'il a ouvert", async () => {
    const { view, user } = renderApp("/bots");
    await title("Bots");
    await user.click(view.getByRole("button", { name: /Maya Chen/ }));
    const menu = await view.findByRole("menu");
    await user.click(
      [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (item) => item.textContent?.trim() === "Settings",
      ) as HTMLElement,
    );
    const heading = await title("Settings");
    await waitFor(() => expect(document.activeElement).toBe(heading), {
      timeout: RELEASE_MS + 500,
    });
  });
});

describe("les règles, une à une", () => {
  const change = { fromLocation: { pathname: "/a" }, pathChanged: true };

  /**
   * Le focus va à cet élément. Par identité : `toEqual` sur un élément de happy-dom écrit, quand il
   * échoue, tout son document (des gigaoctets, qui arrêtent le banc de mutants).
   */
  const goesTo = (next: Arrival, element: Element | null) =>
    element !== null && "to" in next && next.to === element;

  function page(html: string) {
    document.body.innerHTML = html;
    return document;
  }

  test("un paramètre de l'adresse ou le premier affichage : le focus reste", () => {
    const doc = page(
      '<nav><a href="/b">B</a></nav><main><h1 data-slot="page-title" tabindex="-1">B</h1></main>',
    );
    const link = doc.querySelector("a");
    expect(
      arrival({ ...change, pathChanged: false }, { tab: null }, link, doc),
    ).toEqual({ stay: true });
    expect(
      arrival(
        { fromLocation: undefined, pathChanged: true },
        { tab: null },
        link,
        doc,
      ),
    ).toEqual({ stay: true });
    expect(
      goesTo(
        arrival(change, { tab: null }, link, doc),
        doc.querySelector("h1"),
      ),
    ).toBe(true);
  });

  test("un menu ou une fenêtre ouverts gardent le focus", () => {
    const doc = page(
      '<div role="menu"><a href="/b" role="menuitem">B</a></div><div role="dialog"><button>Close</button></div><main><h1 data-slot="page-title" tabindex="-1">B</h1></main>',
    );
    const item = doc.querySelector('[role="menuitem"]');
    expect(arrival(change, { tab: null }, item, doc)).toEqual({
      heldBy: doc.querySelector('[role="menu"]') as Element,
    });
    const close = doc.querySelector("button");
    expect(arrival(change, { tab: null }, close, doc)).toEqual({
      heldBy: doc.querySelector('[role="dialog"]') as Element,
    });
  });

  test("seul un lien d'un `<nav>` de l'écran est un onglet", () => {
    const doc = page(
      '<nav><a href="/side">Side</a></nav><main><nav><a href="/tab">Tab</a></nav><a href="/row">Row</a></main>',
    );
    const main = doc.querySelector("main");
    const [side, tab, row] = [...doc.querySelectorAll("a")];
    expect(departureFrom(side, main)).toEqual({ tab: null });
    expect(departureFrom(tab, main)).toEqual({ tab: "/tab" });
    expect(departureFrom(row, main)).toEqual({ tab: null });
  });

  test("un lien de l'écran parti avec lui, sans jumeau dans un onglet : le focus va au titre", () => {
    const doc = page(
      '<main><a href="/tab">Not a tab</a><h1 data-slot="page-title" tabindex="-1">B</h1></main>',
    );
    expect(
      goesTo(
        arrival(change, { tab: "/tab" }, doc.body, doc),
        doc.querySelector("h1"),
      ),
    ).toBe(true);
  });

  test("un cadre qui refuse le focus ne reste pas focalisable", () => {
    const doc = page("<main><p>B</p></main>");
    const main = doc.querySelector("main") as HTMLElement;
    main.focus = () => {};
    focusArrival(main);
    expect(main.hasAttribute("tabindex")).toBe(false);
  });

  test("un écran qui dessine lui-même son `h1` : le focus y va ; pas à un titre écrit dans une conversation, ni à celui du panneau de détails (#976)", () => {
    const doc = page(
      '<main><div data-slot="detail-pane"><h1>In the side pane</h1></div><div role="log"><h1>Said in the chat</h1></div><h1 data-streamdown="heading-1">Written by a Bot</h1><h1 id="own">Good morning</h1></main>',
    );
    const own = doc.querySelector("#own") as HTMLElement;
    expect(goesTo(arrival(change, { tab: null }, doc.body, doc), own)).toBe(
      true,
    );
    // Focalisable le temps d'avoir le focus, comme le cadre.
    focusArrival(own);
    expect(doc.activeElement).toBe(own);
    expect(own.getAttribute("tabindex")).toBe("-1");
    own.blur();
    expect(own.hasAttribute("tabindex")).toBe(false);
    own.remove();
    expect(
      goesTo(
        arrival(change, { tab: null }, doc.body, doc),
        doc.querySelector("main"),
      ),
    ).toBe(true);
  });

  test("changer de fenêtre ne fait pas perdre le focus au cadre (#976)", () => {
    const doc = page("<main><p>B</p></main><button>Out</button>");
    const main = doc.querySelector("main") as HTMLElement;
    const hasFocus = doc.hasFocus;
    try {
      // Ce que fait le navigateur : un `blur`, puis l'élément reste celui de la page.
      const leave = () => {
        doc.hasFocus = () => false;
        main.dispatchEvent(new FocusEvent("blur"));
      };
      const comeBack = () => {
        doc.hasFocus = () => true;
        window.dispatchEvent(new FocusEvent("focus"));
      };
      focusArrival(main);
      leave();
      expect(main.getAttribute("tabindex")).toBe("-1");
      comeBack();
      expect(main.getAttribute("tabindex")).toBe("-1");
      expect(doc.activeElement).toBe(main);
      // Le focus quitte le cadre dans la page : il ne reste pas focalisable.
      (doc.querySelector("button") as HTMLElement).focus();
      expect(main.hasAttribute("tabindex")).toBe(false);

      // Le focus est allé ailleurs pendant l'absence, sans que le cadre l'apprenne.
      focusArrival(main);
      leave();
      Object.defineProperty(doc, "activeElement", {
        configurable: true,
        get: () => doc.querySelector("button"),
      });
      comeBack();
      expect(main.hasAttribute("tabindex")).toBe(false);
    } finally {
      doc.hasFocus = hasFocus;
      Reflect.deleteProperty(doc, "activeElement");
    }
  });

  test("un paramètre qui change pendant qu'un menu se ferme n'arrête pas l'attente (#976)", async () => {
    const doc = page(
      '<div role="menu"><a href="/b" role="menuitem" tabindex="-1">B</a></div><main><h1 data-slot="page-title" tabindex="-1">B</h1></main>',
    );
    const listeners = new Map<string, (change: unknown) => void>();
    const router = {
      subscribe: (event: string, listener: (change: unknown) => void) => {
        listeners.set(event, listener);
        return () => listeners.delete(event);
      },
    } as unknown as Parameters<typeof followScreenChanges>[0];
    stops.push(followScreenChanges(router, doc));
    (doc.querySelector('[role="menuitem"]') as HTMLElement).focus();
    listeners.get("onRendered")?.(change);
    // Le menu a encore le focus : on attend. Un filtre change, sans changer d'écran.
    listeners.get("onRendered")?.({ ...change, pathChanged: false });
    (doc.querySelector('[role="menu"]') as HTMLElement).remove();
    await waitFor(() =>
      expect(doc.activeElement).toBe(doc.querySelector("h1")),
    );
  });

  test("un menu qui perd le focus en se fermant : il va au titre ; rendu à un élément du nouvel écran, il y reste ; rendu hors de l'écran, il va au titre", async () => {
    const doc = page(
      '<button id="trigger">Account</button><div role="menu"><a href="/b" role="menuitem" tabindex="-1">B</a></div><main><h1 data-slot="page-title" tabindex="-1">B</h1></main>',
    );
    const menu = doc.querySelector('[role="menu"]') as HTMLElement;
    const item = doc.querySelector('[role="menuitem"]') as HTMLElement;
    item.focus();
    stops.push(afterRelease(menu, doc));
    await new Promise((done) => setTimeout(done, 50));
    // Encore ouvert : il garde le focus.
    expect(doc.activeElement).toBe(item);
    menu.remove();
    await waitFor(() =>
      expect(doc.activeElement).toBe(doc.querySelector("h1")),
    );

    /** Un menu se ferme et rend le focus à ce bouton. Rend l'élément qui a le focus ensuite. */
    const handBack = async (html: string) => {
      const again = page(
        `${html}<div role="menu"><a href="/b" role="menuitem" tabindex="-1">B</a></div>`,
      );
      const second = again.querySelector('[role="menu"]') as HTMLElement;
      (again.querySelector('[role="menuitem"]') as HTMLElement).focus();
      stops.push(afterRelease(second, again));
      (again.querySelector("#trigger") as HTMLElement).focus();
      second.remove();
      await new Promise((done) => setTimeout(done, 100));
      return again.activeElement?.id;
    };
    const heading =
      '<h1 id="title" data-slot="page-title" tabindex="-1">B</h1>';
    const button = '<button id="trigger">More</button>';
    expect(await handBack(`<main>${heading}${button}</main>`)).toBe("trigger");
    // Une autre fenêtre, ouverte par-dessus, garde le focus aussi.
    expect(
      await handBack(
        `<main>${heading}</main><div role="dialog">${button}</div>`,
      ),
    ).toBe("trigger");
    // La ligne de la barre de gauche dont on a ouvert le menu : hors du nouvel écran (#976).
    expect(await handBack(`${button}<main>${heading}</main>`)).toBe("title");
  });
});
