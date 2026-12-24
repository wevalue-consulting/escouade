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
import { isEditable } from "@/lib/hotkeys/use-hotkey";
import { setLocale } from "@/lib/i18n";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { replyMarkdownComponents } from "@/lib/sources-lues";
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
/** Les préférences ne se chargent pas : le serveur répond une erreur. */
let unreadable = false;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});
beforeEach(() => {
  writes.length = 0;
  stored = undefined;
  unreadable = false;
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
        return unreadable
          ? Response.json({ error: "unavailable" }, { status: 503 })
          : Response.json({ preferences: preferences() });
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

/**
 * `loaded` : les préférences sont déjà là au montage. Sinon, elles arrivent du serveur après,
 * comme dans l'application, où les raccourcis s'écoutent dès `_authed`.
 */
function newClient(choice?: CharacterKeyShortcutsPreference, loaded = true) {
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
  if (!loaded) return client;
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

const LienDeReponse = replyMarkdownComponents.a;

/**
 * Les raccourcis de l'application, une page d'accueil, et celle du nouveau message. Avec
 * `withRow`, l'accueil porte l'interrupteur des réglages, sous les mêmes raccourcis ; avec
 * `withMention`, un champ et un lien d'une réponse vers Légifrance, donc sa mention.
 */
function renderShortcuts(
  choice?: CharacterKeyShortcutsPreference,
  { loaded = true, withRow = false, withMention = false } = {},
) {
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
    component: () => (
      <>
        <p>Home</p>
        {withRow ? <CharacterKeyShortcutsRow /> : null}
        {withMention ? (
          <>
            <input aria-label="Message" />
            <LienDeReponse href="https://www.legifrance.gouv.fr/codes/x">
              l'article
            </LienDeReponse>
          </>
        ) : null}
      </>
    ),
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
  const client = newClient(choice, loaded);
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return {
    view,
    router,
    client,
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

test("Maj+N répond aussi quand la mention d'un lien a le focus, et reste au champ où l'on écrit (#1796)", async () => {
  setLocale("fr");
  const app = renderShortcuts(undefined, { withMention: true });
  const user = userEvent.setup({ document });
  const champ = await app.view.findByRole("textbox", { name: "Message" });

  await user.click(champ);
  await user.keyboard("{Shift>}N{/Shift}");
  await settleReactWork();
  expect(champ).toHaveProperty("value", "N");
  expect(app.router.state.location.pathname).toBe("/");

  // La mention, atteinte au clavier après le champ et le lien.
  const mention = app.view.getByRole("button", { name: "Non vérifié" });
  await user.tab();
  await user.tab();
  expect(document.activeElement).toBe(mention);
  await user.keyboard("{Shift>}N{/Shift}");
  await waitFor(() =>
    expect(app.router.state.location.pathname).toBe("/channel/new"),
  );
});

test("un bouton n'est pas un champ de saisie, quel que soit son type ; tout autre champ le reste (#1796)", () => {
  const champ = (type: string) =>
    Object.assign(document.createElement("input"), { type });
  for (const type of ["button", "submit", "reset", "image"])
    expect([type, isEditable(champ(type))]).toEqual([type, false]);
  for (const type of ["text", "search", "email", "number", "date", "checkbox"])
    expect([type, isEditable(champ(type))]).toEqual([type, true]);
  for (const balise of ["textarea", "select"])
    expect(isEditable(document.createElement(balise))).toBe(true);
  for (const balise of ["button", "a", "p"])
    expect(isEditable(document.createElement(balise))).toBe(false);
});

test("coupés, Maj+N ne fait plus rien, et la touche suit son cours", async () => {
  const app = renderShortcuts("off");
  await app.view.findByText("Home");

  expect(app.press(SHIFT_N)).toBe(false);
  await settleReactWork();

  expect(app.router.state.location.pathname).toBe("/");
});

test("coupés sur le compte, Maj+N ne fait rien dès que les préférences arrivent, après le montage des raccourcis", async () => {
  const app = renderShortcuts("off", { loaded: false });
  await app.view.findByText("Home");
  await waitFor(() =>
    expect(
      app.client.getQueryData(userPreferencesQueryOptions("maya").queryKey)
        ?.characterKeyShortcuts,
    ).toBe("off"),
  );

  expect(app.press(SHIFT_N)).toBe(false);
  await settleReactWork();

  expect(app.router.state.location.pathname).toBe("/");
});

test("tant que les préférences ne se lisent pas, Maj+N marche, comme par défaut", async () => {
  unreadable = true;
  const app = renderShortcuts("off", { loaded: false });
  await app.view.findByText("Home");
  await settleReactWork();

  expect(app.press(SHIFT_N)).toBe(true);

  await waitFor(() =>
    expect(app.router.state.location.pathname).toBe("/channel/new"),
  );
});

test("l'interrupteur coupe Maj+N tout de suite, puis le remet, sans recharger la page", async () => {
  const app = renderShortcuts(undefined, { withRow: true });
  const toggle = await app.view.findByRole("switch", {
    name: "Single-key shortcuts",
  });
  const user = userEvent.setup({ document });

  await user.click(toggle);
  await waitFor(() =>
    expect(toggle.getAttribute("aria-checked")).toBe("false"),
  );
  act(() => toggle.blur());
  expect(app.press(SHIFT_N)).toBe(false);
  await settleReactWork();
  expect(app.router.state.location.pathname).toBe("/");

  await user.click(toggle);
  await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
  act(() => toggle.blur());
  expect(app.press(SHIFT_N)).toBe(true);
  await waitFor(() =>
    expect(app.router.state.location.pathname).toBe("/channel/new"),
  );
  expect(writes).toEqual([
    { characterKeyShortcuts: "off" },
    { characterKeyShortcuts: "on" },
  ]);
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
  // La ligne qui dit l'état est la description de l'interrupteur.
  const described = () =>
    document.getElementById(toggle.getAttribute("aria-describedby") ?? "")
      ?.textContent;
  const shift = MOD === "Meta" ? "⇧+N" : "Maj+N";
  expect(described()).toStartWith(
    `Activés (${shift}, et le numéro d'une réponse`,
  );
  expect(
    view.getByText(new RegExp(`^Activés \\(${shift.replace("+", "\\+")},`)),
  ).toBeTruthy();

  await userEvent.setup({ document }).click(toggle);

  await waitFor(() =>
    expect(toggle.getAttribute("aria-checked")).toBe("false"),
  );
  expect(writes).toEqual([{ characterKeyShortcuts: "off" }]);
  expect(described()).toBe(
    `Désactivés. Hors d'un champ, appuyer sur ${shift} ne fait plus rien. Pour répondre à un collègue IA au clavier, allez d'abord sur sa carte avec Tab.`,
  );
});

test("dans les réglages, des préférences illisibles se disent, et l'interrupteur attend", async () => {
  unreadable = true;
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => <CharacterKeyShortcutsRow />,
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const view = render(
    <QueryClientProvider client={newClient(undefined, false)}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );

  expect((await view.findByRole("alert")).textContent).toBe(
    "Couldn't load this choice. Reload the page.",
  );
  expect(
    view
      .getByRole("switch", { name: "Single-key shortcuts" })
      .hasAttribute("data-disabled"),
  ).toBe(true);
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
