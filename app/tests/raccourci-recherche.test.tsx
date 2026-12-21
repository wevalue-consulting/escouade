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
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { SidebarProvider, useSidebar } from "@/components/ui/sidebar";
import { agentKeys } from "@/lib/agents/queries";
import { type ApprovalInboxData, approvalInboxOptions } from "@/lib/approvals";
import { authKeys } from "@/lib/auth/queries";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { browserKeys } from "@/lib/browser/queries";
import { channelKeys } from "@/lib/channels/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { AppHotkeys } from "@/lib/hotkeys/app-hotkeys";
import {
  ariaKeyshortcuts,
  formatHotkey,
  getHotkey,
  HOTKEYS,
} from "@/lib/hotkeys/hotkeys";
import {
  abandonnerLaRecherche,
  attendreLaRecherche,
  demanderLaRecherche,
  oublierLaRecherche,
  recevoirLaRecherche,
} from "@/lib/hotkeys/recherche-barre";
import { setLocale } from "@/lib/i18n";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { settleReactWork } from "./settle-react-work";

/*
 * Escouade (#1449) : la recherche de la barre de gauche s'atteint au clavier par un raccourci,
 * Ctrl/⌘+K, depuis toute page : depuis une page de l'application, sa zone de message comprise,
 * depuis les réglages, qui n'ont pas la barre, et barre repliée. Il n'écrit rien : il ne vole rien
 * à une saisie. Il ne quitte pas une page depuis l'un de ses champs, et laisse une composition
 * (IME) en paix. Le champ est dans une zone de
 * recherche (`<search>`), et son nom dit ce qu'il trouve. Le petit écran, où la barre est un
 * volet, est dans `narrow-sidebar-sheet.test.tsx`.
 */

const FIELD = "Search Bots, by name or role, topics and groups";
/** Ctrl, ou ⌘ là où l'application lit la plateforme comme un Mac : la touche du raccourci ici. */
const MOD = ariaKeyshortcuts(getHotkey("search").combo).split("+")[0];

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
  oublierLaRecherche();
  for (const client of clients) client.clear();
  clients.length = 0;
  globalThis.fetch = originalFetch;
  setLocale("en");
});
afterAll(async () => {
  await settleReactWork();
  globalThis.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

function newClient() {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  clients.push(client);
  client.setQueryData(agentKeys.list(false), []);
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
  client.setQueryDefaults(browserKeys.state, { refetchInterval: false });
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
  client.setQueryData(channelKeys.colleagues(), []);
  client.setQueryData(channelKeys.groups(), {
    pages: [{ channels: [], nextCursor: null }],
    pageParams: [""],
  });
  return client;
}

function SidebarState() {
  return <output>{useSidebar().open ? "open" : "closed"}</output>;
}

/**
 * Les raccourcis de l'application connectée, autour de deux sortes de pages : celles de
 * l'application, avec la barre de gauche, et les réglages, qui ont la leur, sans la recherche.
 * Comme `_authed`, une personne qui n'a pas fini son accueil y est renvoyée tant que
 * `accueil.enCours` vaut vrai.
 */
function renderApp(start = "/", accueil = { enCours: false }) {
  const root = createRootRoute({
    component: () => (
      <SidebarProvider>
        <AppHotkeys />
        <SidebarState />
        <Outlet />
      </SidebarProvider>
    ),
  });
  const app = createRoute({
    getParentRoute: () => root,
    id: "app",
    beforeLoad: () => {
      if (accueil.enCours) throw redirect({ to: "/onboarding" });
    },
    component: () => (
      <>
        <AppSidebar />
        <main>
          <Outlet />
        </main>
      </>
    ),
  });
  const home = createRoute({
    getParentRoute: () => app,
    path: "/",
    // Un champ de la page, où l'on écrit.
    component: () => <input aria-label="Message" />,
  });
  const settings = createRoute({
    getParentRoute: () => root,
    path: "/settings",
    /*
     * Un champ des réglages, qu'on n'a pas encore enregistré, et les contrôles de son formulaire.
     * Puis des contrôles hors de tout `<form>`, comme l'éditeur de limite de l'administration des
     * points de suivi : un bouton, écrit `<button>` ou `<input>`, et un interrupteur ou une case qui ne
     * sont pas des `<button>`.
     */
    component: () => (
      <>
        <p>Settings</p>
        <form>
          <input aria-label="Name" />
          <button aria-checked="false" role="switch" type="button">
            Notifications
          </button>
          <button type="submit">Save</button>
        </form>
        <div>
          <span aria-checked="false" role="switch" tabIndex={0}>
            Weekly digest
          </span>
          {/* biome-ignore lint/a11y/useSemanticElements: la case de base-ui porte le rôle, sans être un <input>. */}
          <span aria-checked="false" role="checkbox" tabIndex={0}>
            Daily limit
          </span>
          <button type="button">Apply</button>
          <input type="button" value="Preview" />
        </div>
      </>
    ),
  });
  const onboarding = createRoute({
    getParentRoute: () => root,
    path: "/onboarding",
    component: () => <p>Onboarding</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([
      app.addChildren([home]),
      settings,
      onboarding,
    ]),
    history: createMemoryHistory({ initialEntries: [start] }),
  });
  const view = render(
    <QueryClientProvider client={newClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });
  return {
    view,
    user,
    router,
    sidebar: () => view.container.querySelector("output")?.textContent,
    /** Le raccourci, là où la page a le focus ; rend s'il a été retenu pour la page. */
    press(key = "k", isComposing = false): boolean {
      const event = new KeyboardEvent("keydown", {
        key,
        code: `Key${key.toUpperCase()}`,
        ctrlKey: MOD === "Control",
        metaKey: MOD === "Meta",
        isComposing,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        (document.activeElement ?? document.body).dispatchEvent(event);
      });
      return event.defaultPrevented;
    },
  };
}

describe("le raccourci de la recherche, sur un grand écran (#1449)", () => {
  test("depuis une page de l'application, il met le focus dans la recherche, et garde la touche pour lui", async () => {
    const app = renderApp();
    const field = await app.view.findByRole("searchbox", { name: FIELD });
    expect(document.activeElement).toBe(document.body);

    // Ctrl+K a un sens pour le navigateur (sa propre recherche) : la page le garde.
    expect(app.press()).toBe(true);

    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(app.router.state.location.pathname).toBe("/");
  });

  test("le champ est dans une zone de recherche, et annonce son raccourci", async () => {
    const app = renderApp();
    const field = await app.view.findByRole("searchbox", { name: FIELD });
    // `<search>` : le repère que lisent les lecteurs d'écran (RGAA 12.6). happy-dom ne lui donne pas
    // son rôle ; le vrai navigateur, si (essai de la PR).
    expect(field.closest("search")).not.toBeNull();
    expect(field.getAttribute("aria-keyshortcuts")).toBe(`${MOD}+K`);
  });

  test("depuis la zone de message, où le focus est à l'ouverture d'un sujet, il mène aussi à la recherche, et le brouillon reste", async () => {
    const app = renderApp();
    const field = await app.view.findByRole("searchbox", { name: FIELD });
    const message = app.view.getByRole("textbox", { name: "Message" });
    await app.user.type(message, "Bonjour");
    expect(document.activeElement).toBe(message);

    expect(app.press()).toBe(true);

    await waitFor(() => expect(document.activeElement).toBe(field));
    expect(message).toHaveProperty("value", "Bonjour");
  });

  test("Maj+N, une majuscule, reste au champ où l'on écrit : seul un raccourci avec Ctrl/⌘ y passe", async () => {
    const app = renderApp();
    const message = await app.view.findByRole("textbox", { name: "Message" });
    await app.user.click(message);

    await app.user.keyboard("{Shift>}N{/Shift}");
    await settleReactWork();

    expect(message).toHaveProperty("value", "N");
    expect(app.router.state.location.pathname).toBe("/");
  });

  test("pendant une composition (IME), il ne fait rien", async () => {
    const app = renderApp();
    const field = await app.view.findByRole("searchbox", { name: FIELD });
    const message = app.view.getByRole("textbox", { name: "Message" });
    await app.user.click(message);

    expect(app.press("k", true)).toBe(false);
    await settleReactWork();

    expect(document.activeElement).toBe(message);
    expect(document.activeElement).not.toBe(field);
  });

  test("depuis l'accueil de première connexion, que la garde renvoie, aucune demande ne reste en attente", async () => {
    const accueil = { enCours: true };
    const app = renderApp("/onboarding", accueil);
    await app.view.findByText("Onboarding");
    expect(document.activeElement).toBe(document.body);

    app.press();
    // Le raccourci mène vers l'accueil, et la garde renvoie à la page de première connexion.
    await settleReactWork();
    await waitFor(() =>
      expect(app.router.state.location.pathname).toBe("/onboarding"),
    );
    await settleReactWork();

    // L'accueil fini, la première barre montée ne doit pas prendre une vieille demande.
    accueil.enCours = false;
    await act(() => app.router.navigate({ to: "/" }));
    const field = await app.view.findByRole("searchbox", { name: FIELD });
    await settleReactWork();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(document.activeElement).not.toBe(field);
  });

  test("depuis un bouton, un interrupteur ou une case des réglages, dans un formulaire ou hors de tout formulaire, il ne quitte pas la page", async () => {
    const app = renderApp("/settings");
    for (const control of [
      await app.view.findByRole("button", { name: "Save" }),
      app.view.getByRole("switch", { name: "Notifications" }),
      app.view.getByRole("button", { name: "Apply" }),
      app.view.getByRole("button", { name: "Preview" }),
      app.view.getByRole("switch", { name: "Weekly digest" }),
      app.view.getByRole("checkbox", { name: "Daily limit" }),
    ]) {
      act(() => control.focus());
      expect(document.activeElement).toBe(control);

      expect(app.press()).toBe(false);
      await settleReactWork();

      expect(app.router.state.location.pathname).toBe("/settings");
      expect(document.activeElement).toBe(control);
    }
  });

  test("depuis un champ des réglages, il ne quitte pas la page et laisse la touche au champ", async () => {
    const app = renderApp("/settings");
    const name = await app.view.findByRole("textbox", { name: "Name" });
    await app.user.type(name, "Maya");

    expect(app.press()).toBe(false);
    await settleReactWork();

    expect(app.router.state.location.pathname).toBe("/settings");
    expect(document.activeElement).toBe(name);
    // La demande n'est pas restée en attente : l'accueil, ouvert ensuite, ne prend pas le focus.
    await act(() => app.router.navigate({ to: "/" }));
    await app.view.findByRole("searchbox", { name: FIELD });
    await settleReactWork();
    expect(document.activeElement).not.toBe(
      app.view.getByRole("searchbox", { name: FIELD }),
    );
  });

  test("depuis les réglages, qui n'ont pas la barre, il mène à l'accueil et met le focus dans la recherche", async () => {
    const app = renderApp("/settings");
    await app.view.findByText("Settings");
    expect(app.view.queryByRole("searchbox", { name: FIELD })).toBeNull();

    app.press();

    await waitFor(() => expect(app.router.state.location.pathname).toBe("/"));
    const field = await app.view.findByRole("searchbox", { name: FIELD });
    await waitFor(() => expect(document.activeElement).toBe(field));
  });

  test("barre repliée, il la déplie d'abord", async () => {
    const app = renderApp();
    const field = await app.view.findByRole("searchbox", { name: FIELD });
    // Ctrl/⌘+B, le raccourci de la barre elle-même, la replie.
    app.press("b");
    expect(app.sidebar()).toBe("closed");

    app.press();

    await waitFor(() => expect(app.sidebar()).toBe("open"));
    await waitFor(() => expect(document.activeElement).toBe(field));
  });

  test("une autre lettre avec Ctrl/⌘, ou K seul, ne fait rien", async () => {
    const app = renderApp();
    const field = await app.view.findByRole("searchbox", { name: FIELD });
    app.press("j");
    await act(async () => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "k",
          code: "KeyK",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await settleReactWork();
    expect(document.activeElement).not.toBe(field);
  });
});

describe("le registre des raccourcis (#1449)", () => {
  test("chaque raccourci se dit en français et en anglais dans les réglages", () => {
    for (const hotkey of HOTKEYS) {
      expect(hotkey.label.fr).not.toBe("");
      expect(hotkey.label.en).not.toBe("");
      expect(hotkey.description.fr).not.toBe("");
      expect(hotkey.description.en).not.toBe("");
    }
    // Le glossaire : l'action du bouton +, « Nouveau message ».
    expect(getHotkey("new-chat").label.fr).toBe("Nouveau message");
    expect(getHotkey("search").label.fr).toBe("Rechercher");
  });

  test("la recherche prend Ctrl/⌘ et K", () => {
    expect(getHotkey("search").combo).toEqual({ key: "k", mod: true });
  });

  test("aucun nouveau raccourci à une seule touche, une majuscule comprise (RGAA 12.10)", () => {
    // « Nouveau message » (Maj+N) l'est, et la personne peut le couper (#1467).
    const single = HOTKEYS.filter(
      (hotkey) => !("mod" in hotkey.combo) && !("alt" in hotkey.combo),
    ).map((hotkey) => hotkey.id);
    expect(single).toEqual(["new-chat"]);
  });

  test("les touches, comme un clavier français les marque", () => {
    setLocale("fr");
    const shift = formatHotkey({ key: "n", shift: true });
    expect(shift).toEqual(MOD === "Meta" ? ["⇧", "N"] : ["Maj", "N"]);
    expect(formatHotkey(getHotkey("search").combo)).toEqual(
      MOD === "Meta" ? ["⌘", "K"] : ["Ctrl", "K"],
    );
  });

  test("une demande sans barre n'attend pas, sauf si l'appelant le dit", () => {
    let focused = 0;
    expect(demanderLaRecherche()).toBe(false);
    const retirer = recevoirLaRecherche(() => {
      focused += 1;
    });
    expect(focused).toBe(0);
    expect(demanderLaRecherche()).toBe(true);
    expect(focused).toBe(1);
    retirer();
    expect(demanderLaRecherche()).toBe(false);
    expect(focused).toBe(1);
  });

  test("une demande qui attend la barre ne lui arrive qu'une fois, et tombe si on l'abandonne", () => {
    let focused = 0;
    attendreLaRecherche();
    const retirer = recevoirLaRecherche(() => {
      focused += 1;
    });
    expect(focused).toBe(1);
    retirer();
    const encore = recevoirLaRecherche(() => {
      focused += 1;
    });
    expect(focused).toBe(1);
    encore();

    attendreLaRecherche();
    abandonnerLaRecherche();
    const plusTard = recevoirLaRecherche(() => {
      focused += 1;
    });
    expect(focused).toBe(1);
    plusTard();
  });
});
