// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { CharacterKeyShortcutsPreference } from "@openbot/shared/user-preferences";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CharacterKeyShortcutsRow } from "@/components/settings/raccourcis-une-touche";
import { authKeys } from "@/lib/auth/queries";
import { AppHotkeys } from "@/lib/hotkeys/app-hotkeys";
import {
  ariaKeyshortcuts,
  getHotkey,
  HOTKEYS,
  type Hotkey,
} from "@/lib/hotkeys/hotkeys";
import {
  oublierLaRecherche,
  recevoirLaRecherche,
} from "@/lib/hotkeys/recherche-barre";
import { setLocale } from "@/lib/i18n";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { settleReactWork } from "./settle-react-work";

/*
 * Escouade (#1467) : Maj+N, « Nouveau message », est un raccourci à une seule touche au sens du
 * critère 12.10 du RGAA. La personne peut le couper dans Paramètres → Raccourcis clavier ; coupé,
 * Maj+N ne fait plus rien, et les raccourcis avec Ctrl ou ⌘ marchent toujours. Le choix suit son
 * compte (préférence `characterKeyShortcuts`), absent tant qu'elle n'a rien choisi : il marche.
 */

/** Ctrl, ou ⌘ là où l'application lit la plateforme comme un Mac. */
const MOD = ariaKeyshortcuts(getHotkey("search").combo).split("+")[0];

const originalFetch = globalThis.fetch;
const writes: unknown[] = [];
let stored: CharacterKeyShortcutsPreference | undefined;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});
beforeEach(() => {
  writes.length = 0;
  stored = undefined;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const preferences = () => ({
        messageListEmphasis: "thread",
        approvalCardExplained: false,
        narration: null,
        skin: "openbot",
        proactive: "on",
        ...(stored === undefined ? {} : { characterKeyShortcuts: stored }),
      });
      if (path === "/api/settings/preferences" && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        writes.push(body);
        stored = body.characterKeyShortcuts;
        return Response.json({ preferences: preferences() });
      }
      if (path === "/api/settings/preferences")
        return Response.json({ preferences: preferences() });
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  oublierLaRecherche();
  globalThis.fetch = originalFetch;
  setLocale("en");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function newClient(choice?: CharacterKeyShortcutsPreference) {
  stored = choice;
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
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
    approvalCardExplained: false,
    narration: null,
    skin: "openbot",
    proactive: "on",
    ...(choice === undefined ? {} : { characterKeyShortcuts: choice }),
  });
  return client;
}

/** Les raccourcis de l'application, une page d'accueil, et celle du nouveau message. */
function renderShortcuts(choice?: CharacterKeyShortcutsPreference) {
  const root = createRootRoute({
    component: () => (
      <>
        <AppHotkeys />
        <Outlet />
      </>
    ),
  });
  const home = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => <p>Home</p>,
  });
  const newChat = createRoute({
    getParentRoute: () => root,
    path: "/channel/new",
    component: () => <p>New message</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([home, newChat]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={newClient(choice)}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return {
    view,
    router,
    /** Une touche sur la page, hors de tout champ ; rend si la page l'a retenue. */
    press(init: KeyboardEventInit): boolean {
      const event = new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        ...init,
      });
      act(() => {
        document.body.dispatchEvent(event);
      });
      return event.defaultPrevented;
    },
  };
}

const SHIFT_N = { key: "N", code: "KeyN", shiftKey: true };

test("tant que la personne n'a rien choisi, Maj+N ouvre un nouveau message", async () => {
  const app = renderShortcuts();
  await app.view.findByText("Home");

  expect(app.press(SHIFT_N)).toBe(true);

  await waitFor(() =>
    expect(app.router.state.location.pathname).toBe("/channel/new"),
  );
});

test("coupés, Maj+N ne fait plus rien, et la touche suit son cours", async () => {
  const app = renderShortcuts("off");
  await app.view.findByText("Home");

  expect(app.press(SHIFT_N)).toBe(false);
  await settleReactWork();

  expect(app.router.state.location.pathname).toBe("/");
});

test("remis, Maj+N marche de nouveau", async () => {
  const app = renderShortcuts("on");
  await app.view.findByText("Home");

  expect(app.press(SHIFT_N)).toBe(true);

  await waitFor(() =>
    expect(app.router.state.location.pathname).toBe("/channel/new"),
  );
});

test("coupés, les raccourcis avec Ctrl ou ⌘ marchent toujours : Ctrl/⌘+K mène à la recherche", async () => {
  let asked = 0;
  const leave = recevoirLaRecherche(() => {
    asked += 1;
  });
  try {
    const app = renderShortcuts("off");
    await app.view.findByText("Home");

    expect(
      app.press({
        key: "k",
        code: "KeyK",
        ctrlKey: MOD === "Control",
        metaKey: MOD === "Meta",
      }),
    ).toBe(true);

    expect(asked).toBe(1);
  } finally {
    leave();
  }
});

test("chaque raccourci sans Ctrl, ⌘ ni Alt se coupe, et lui seul (RGAA 12.10)", () => {
  for (const hotkey of HOTKEYS as readonly Hotkey[]) {
    const single = !hotkey.combo.mod && !hotkey.combo.alt;
    expect([hotkey.id, hotkey.characterKey === true]).toEqual([
      hotkey.id,
      single,
    ]);
  }
});

async function drawRow(choice?: CharacterKeyShortcutsPreference) {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <CharacterKeyShortcutsRow />,
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return render(
    <QueryClientProvider client={newClient(choice)}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("dans les réglages, l'interrupteur coupe les raccourcis d'une seule touche, l'enregistre, et le dit", async () => {
  setLocale("fr");
  const view = await drawRow();
  const toggle = await view.findByRole("switch", {
    name: "Raccourcis d'une seule touche",
  });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  const shift = MOD === "Meta" ? "⇧+N" : "Maj+N";
  expect(
    view.getByText(new RegExp(`^Activés \\(${shift.replace("+", "\\+")}\\)`)),
  ).toBeTruthy();

  await userEvent.setup({ document }).click(toggle);

  await waitFor(() =>
    expect(toggle.getAttribute("aria-checked")).toBe("false"),
  );
  expect(writes).toEqual([{ characterKeyShortcuts: "off" }]);
  expect(
    view.getByText(`Désactivés : ${shift} ne fait plus rien hors d'un champ.`),
  ).toBeTruthy();
});

test("dans les réglages, un choix déjà fait se relit, et l'interrupteur le remet", async () => {
  const view = await drawRow("off");
  const toggle = await view.findByRole("switch", {
    name: "Single-key shortcuts",
  });
  expect(toggle.getAttribute("aria-checked")).toBe("false");

  await userEvent.setup({ document }).click(toggle);

  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
  expect(writes).toEqual([{ characterKeyShortcuts: "on" }]);
});
