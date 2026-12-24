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
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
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
import {
  Sidebar,
  SidebarContent,
  SidebarProvider,
} from "@/components/ui/sidebar";
import { ariaKeyshortcuts, getHotkey } from "@/lib/hotkeys/hotkeys";
import { oublierLaRecherche } from "@/lib/hotkeys/recherche-barre";
import { followScreenChanges } from "@/lib/screen-focus";
import { SIDEBAR_STORAGE_KEY } from "@/lib/sidebar";
import { queryClient } from "@/query-client";
import { routeTree } from "@/routeTree.gen";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#2033) : repliée, la barre de gauche sort de l'ordre de Tab et de l'arbre
 * d'accessibilité, et le focus qui y était va au bouton qui l'affiche. Dépliée, elle redevient
 * parcourable. Sur un petit écran, le volet prend le focus à l'ouverture et le rend à la fermeture.
 *
 * Les écrans sont les vrais, pris à l'arbre de routes. happy-dom porte l'attribut `inert` sans
 * l'appliquer : c'est l'attribut que ces tests lisent.
 */

class OfflineWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  close() {}
  send() {}
}

const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;
const NativeResponse = globalThis.Response;
const stops: (() => void)[] = [];

const SERVED: Record<string, unknown> = {
  "/api/me": {
    user: {
      id: "maya",
      name: "Maya Chen",
      email: "maya@example.com",
      role: "admin",
      onboarding: null,
    },
  },
  "/api/capabilities": {
    edition: "team",
    generativeUi: false,
    localEvaluation: false,
  },
  "/api/copilotkit/info": { agents: {} },
  "/api/agents": { agents: [] },
  "/api/channels/colleagues": { colleagues: [] },
  "/api/channels": { channels: [], nextCursor: null },
};

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.WebSocket = OfflineWebSocket as unknown as typeof WebSocket;
});
beforeEach(() => {
  queryClient.clear();
  window.innerWidth = 1280;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = input instanceof Request ? input.url : String(input);
      const body = SERVED[new URL(url, "http://localhost/").pathname];
      return new NativeResponse(
        JSON.stringify(body ?? { error: "not served" }),
        {
          status: body ? 200 : 404,
          headers: { "content-type": "application/json" },
        },
      );
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(async () => {
  cleanup();
  for (const stop of stops.splice(0)) stop();
  oublierLaRecherche();
  await settleReactWork();
  queryClient.clear();
  window.localStorage.clear();
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

async function open(path: string) {
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  stops.push(followScreenChanges(router));
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider context={{ queryClient }} router={router} />
    </QueryClientProvider>,
  );
  await waitFor(() => {
    if (router.state.status !== "idle" || !document.querySelector("h1"))
      throw new Error(`${path} not drawn`);
  });
  await settleReactWork();
  return { router, person: userEvent.setup({ document }) };
}

/** `screen` cherche le document à l'import, avant celui de ce fichier. */
const page = () => within(document.body);
const bar = () =>
  document.querySelector<HTMLElement>(
    '[data-slot="sidebar-container"]',
  ) as HTMLElement;
const links = () => [...bar().querySelectorAll<HTMLElement>("a[href]")];
/** Leurs adresses : un écart se lit, là où des éléments diraient toute la page. */
const addresses = () => links().map((link) => link.getAttribute("href") ?? "");
/** Ce qu'une touche Tab atteint dans la barre, hors d'une zone inerte : un lien par son adresse. */
const reachable = () =>
  [...bar().querySelectorAll<HTMLElement>("a[href], button, input, [tabindex]")]
    .filter((each) => each.tabIndex >= 0 && !each.closest("[inert]"))
    .map((each) => each.getAttribute("href") ?? each.tagName);
const rail = () =>
  document.querySelector<HTMLElement>(
    '[data-slot="sidebar-rail"]',
  ) as HTMLElement;
const shows = () => page().getByRole("button", { name: "Show sidebar" });

const FRAMES = [
  ["l'application", "/bots"],
  ["les paramètres", "/settings"],
  ["l'administration", "/admin"],
] as const;

describe("repliée, la barre sort de l'ordre de Tab (#2033)", () => {
  test.each(FRAMES)(
    "%s : au raccourci, le focus va au bouton, et la barre dépliée se parcourt",
    async (_name, path) => {
      const { person } = await open(path);
      expect(links().length).toBeGreaterThan(3);
      expect(reachable()).toEqual(expect.arrayContaining(addresses()));

      links()[1]?.focus();
      await person.keyboard("{Control>}b{/Control}");
      expect(reachable()).toEqual([]);
      expect(document.activeElement).toBe(shows());

      // Le bouton la déplie, au clavier, et disparaît : le focus entre dans la barre.
      const asked: unknown[] = [];
      const first = links()[0] as HTMLElement;
      const focus = first.focus.bind(first);
      first.focus = (options) => {
        asked.push(options);
        focus(options);
      };
      await person.keyboard("{Enter}");
      expect(document.activeElement).toBe(first);
      expect(asked).toEqual([{ preventScroll: true }]);
      expect(page().queryByRole("button", { name: "Show sidebar" })).toBeNull();
      expect(reachable()).toEqual(expect.arrayContaining(addresses()));
    },
  );

  test("repliée à une visite d'avant, elle l'est dès l'ouverture, et ne prend pas le focus", async () => {
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, "collapsed");
    await open("/bots");
    expect(links().length).toBeGreaterThan(3);
    expect(reachable()).toEqual([]);
    expect(document.activeElement).toBe(document.body);
  });

  test("le rail replie et déplie : il n'est jamais inerte", async () => {
    const { person } = await open("/bots");
    expect(bar().contains(rail())).toBe(true);
    links()[0]?.focus();
    await person.click(rail());
    expect(reachable()).toEqual([]);
    expect(document.activeElement).toBe(shows());
    expect(rail().closest("[inert]")).toBeNull();
    await person.click(rail());
    expect(reachable()).toEqual(expect.arrayContaining(addresses()));
    // Au dépli, le focus reste où il est.
    expect(document.activeElement).toBe(rail());
  });

  test("un focus ailleurs dans la page ne bouge pas", async () => {
    const { person } = await open("/bots");
    const title = document.querySelector<HTMLElement>("main h1") as HTMLElement;
    title.focus();
    await person.keyboard("{Control>}b{/Control}");
    expect(reachable()).toEqual([]);
    expect(document.activeElement).toBe(title);
  });

  test("dépliée par le raccourci, un focus ailleurs ou nulle part ne bouge pas", async () => {
    const { person } = await open("/bots");
    const title = document.querySelector<HTMLElement>("main h1") as HTMLElement;
    for (const at of [title, document.body]) {
      await person.keyboard("{Control>}b{/Control}");
      // Le bouton a eu le focus, puis l'a perdu.
      shows().focus();
      shows().blur();
      if (at === title) title.focus();
      await person.keyboard("{Control>}b{/Control}");
      expect(reachable()).toEqual(expect.arrayContaining(addresses()));
      expect(document.activeElement).toBe(at);
    }
  });

  test("une fenêtre rétrécie puis élargie après ce dépli ne reprend pas le focus", async () => {
    const { person } = await open("/bots");
    await person.keyboard("{Control>}b{/Control}");
    shows().focus();
    await person.keyboard("{Enter}");
    const title = document.querySelector<HTMLElement>("main h1") as HTMLElement;
    title.focus();
    const resize = (width: number) =>
      act(async () => {
        window.innerWidth = width;
        (
          window as unknown as {
            happyDOM: { setViewport: (size: { width: number }) => void };
          }
        ).happyDOM.setViewport({ width });
      });
    await resize(390);
    expect(bar()).toBeNull();
    await resize(1280);
    expect(links().length).toBeGreaterThan(3);
    expect(document.activeElement).toBe(title);
  });

  test("dépliée par le bouton, une barre qui commence par sa recherche ne l'ouvre pas", async () => {
    const { person } = await open("/bots");
    await person.keyboard("{Control>}b{/Control}");
    // Ce qui précède la recherche s'efface : elle devient le premier arrêt de Tab.
    bar().querySelector('[data-slot="sidebar-header"]')?.remove();
    const field = bar().querySelector("input");
    shows().focus();
    await person.keyboard("{Enter}");
    expect(document.activeElement).not.toBe(field);
    expect(document.activeElement?.closest("a, button")).toBeTruthy();
    expect(bar().contains(document.activeElement)).toBe(true);
  });

  test("un écran sans ce bouton : le focus va à l'écran", async () => {
    const { person } = await open("/bots");
    links()[0]?.focus();
    // Le bouton se dessine au repli : on lui ôte sa marque aussitôt, avant l'effet.
    const real = document.querySelector.bind(document);
    document.querySelector = ((selector: string) =>
      selector === "[data-sidebar-toggle]"
        ? null
        : real(selector)) as typeof document.querySelector;
    try {
      await person.keyboard("{Control>}b{/Control}");
    } finally {
      document.querySelector = real as typeof document.querySelector;
    }
    expect(document.activeElement).toBe(real("main h1"));
  });

  test.each([
    ["perdu en se fermant, il va au bouton", false],
    ["rendu à la page, il y reste", true],
  ])(
    "un menu ouvert depuis la barre garde le focus ; %s",
    async (_name, returned) => {
      const { person } = await open("/bots");
      await person.click(page().getByRole("button", { name: /Maya Chen/ }));
      const menu = await page().findByRole("menu");
      await waitFor(() =>
        expect(menu.contains(document.activeElement)).toBe(true),
      );
      await person.keyboard("{Control>}b{/Control}");
      // La page change pendant que le menu reste ouvert : rien ne bouge.
      document.body.append(document.createElement("i"));
      await new Promise((done) => setTimeout(done, 50));
      expect(menu.contains(document.activeElement)).toBe(true);
      // Le navigateur refuse le focus à un élément inerte ; happy-dom, non.
      const title = document.querySelector<HTMLElement>("main h1");
      for (const each of bar().querySelectorAll<HTMLElement>("button"))
        each.focus = () => void (returned && title?.focus());
      await person.keyboard("{Escape}");
      await waitFor(() => expect(menu.isConnected).toBe(false));
      await new Promise((done) => setTimeout(done, 50));
      expect(document.activeElement).toBe(returned ? title : shows());
    },
  );

  test("Ctrl/⌘+K la déplie et met le focus dans la recherche", async () => {
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, "collapsed");
    const { person } = await open("/bots");
    const mod = ariaKeyshortcuts(getHotkey("search").combo).split("+")[0];
    // Même depuis le bouton qui l'affiche.
    shows().focus();
    await person.keyboard(`{${mod}>}k{/${mod}}`);
    await waitFor(() =>
      expect(document.activeElement).toBe(page().getByRole("searchbox")),
    );
    expect(document.activeElement?.closest("[inert]")).toBeNull();
  });

  test("repliée en icônes, elle reste à l'écran et se parcourt", () => {
    render(
      <SidebarProvider defaultOpen={false}>
        <Sidebar collapsible="icon">
          <SidebarContent>
            <a href="/bots">Bots</a>
          </SidebarContent>
        </Sidebar>
      </SidebarProvider>,
    );
    expect(reachable()).toEqual(addresses());
    expect(links().length).toBe(1);
  });
});

describe("sur un petit écran, le volet prend le focus et le rend (#2033)", () => {
  async function openSheet() {
    window.innerWidth = 390;
    const app = await open("/bots");
    // Au clavier : le bouton a le focus.
    act(() => shows().focus());
    await app.person.keyboard("{Enter}");
    const sheet = await page().findByRole("dialog", { name: "Sidebar" });
    await waitFor(() =>
      expect(sheet.contains(document.activeElement)).toBe(true),
    );
    expect(sheet.querySelector("[inert]")).toBeNull();
    expect(sheet.contains(rail())).toBe(true);
    return { ...app, sheet };
  }

  test("Échap", async () => {
    const { person } = await openSheet();
    await person.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(shows()));
  });

  test("un clic au-dehors", async () => {
    await openSheet();
    // Sans la souris de user-event, qui ôte d'abord le focus au volet : un navigateur, lui, l'y laisse.
    const overlay = document.querySelector('[data-slot="sheet-overlay"]');
    fireEvent.pointerDown(overlay as Element);
    fireEvent.click(overlay as Element);
    await waitFor(() =>
      expect(page().queryByRole("dialog", { name: "Sidebar" })).toBeNull(),
    );
    await waitFor(() => expect(document.activeElement).toBe(shows()));
  });

  test("le choix d'un lien : au titre de l'écran ouvert (#832)", async () => {
    const { person, sheet, router } = await openSheet();
    await person.click(
      within(sheet).getByRole("link", { name: /^Connections/ }),
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/connections"),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        document.querySelector('main h1[data-slot="page-title"]'),
      ),
    );
    expect(document.activeElement?.textContent).toBe("Connections");
  });
});
