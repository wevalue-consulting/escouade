import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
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
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { LiveScreen } from "@/components/computer/live-screen";
import { SidebarProvider, useSidebar } from "@/components/ui/sidebar";
import { authKeys } from "@/lib/auth/queries";
import { AppHotkeys } from "@/lib/hotkeys/app-hotkeys";
import { ariaKeyshortcuts, getHotkey } from "@/lib/hotkeys/hotkeys";
import { recevoirLaRecherche } from "@/lib/hotkeys/recherche-barre";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";

/**
 * The app's own shortcuts while a person drives a Bot's browser.
 *
 * Every keystroke typed into the screen then belongs to the Bot's browser: LiveScreen forwards it and prevents its
 * default. The app's shortcuts listen on the same window, and they were bound first, when the signed-in app mounted, so
 * they saw each keystroke before LiveScreen did and acted on it as well. Typing a capital N into a page, "New York" in a
 * search box, started a new chat and took the person away from the Bot mid-word; Ctrl+B, bold in a document, showed or
 * hid the sidebar here as well.
 */

class SocketDouble {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static latest: SocketDouble | undefined;

  readyState = SocketDouble.OPEN;
  onopen: (() => void) | null = null;
  onmessage: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  readonly sent: Record<string, unknown>[] = [];

  constructor(_url: string) {
    SocketDouble.latest = this;
    queueMicrotask(() => this.onopen?.());
  }

  send(payload: string) {
    this.sent.push(JSON.parse(payload) as Record<string, unknown>);
  }

  close() {
    this.readyState = SocketDouble.CLOSED;
    this.onclose?.();
  }
}

let originalWebSocket: typeof WebSocket;

beforeAll(() => {
  GlobalRegistrator.register();
  originalWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = SocketDouble as unknown as typeof WebSocket;
});

afterEach(() => {
  cleanup();
  SocketDouble.latest = undefined;
});

afterAll(() => {
  globalThis.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

function SidebarState() {
  return <output>{useSidebar().open ? "open" : "closed"}</output>;
}

/** The signed-in shell's shortcuts and sidebar, around a conversation showing a Bot's screen. */
async function renderDriving(driving: boolean) {
  const rootRoute = createRootRoute({
    component: () => (
      <SidebarProvider>
        <AppHotkeys />
        <SidebarState />
        <Outlet />
      </SidebarProvider>
    ),
  });
  const conversation = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => (
      <LiveScreen computerId="shortcut-test" driving={driving} />
    ),
  });
  const newChat = createRoute({
    getParentRoute: () => rootRoute,
    path: "/channel/new",
    component: () => <p>New chat</p>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([conversation, newChat]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  // Escouade (#1467) : les raccourcis lisent les préférences de la personne (Maj+N se coupe).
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
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(view.container.querySelector("canvas")).not.toBeNull(),
  );
  if (driving) await waitFor(() => expect(SocketDouble.latest).toBeDefined());
  const canvas = view.container.querySelector("canvas") as HTMLCanvasElement;
  if (driving) {
    // The person clicked the screen to type into the page on it, which gives the screen the keyboard.
    await waitFor(() => expect(canvas.dataset.connected).toBe("true"));
    canvas.focus();
  }
  return {
    router,
    sidebar: () => view.container.querySelector("output")?.textContent,
    /** A keystroke where the browser sends one: at the screen while it has the focus, else at the body. */
    press(init: KeyboardEventInit) {
      act(() => {
        (document.activeElement ?? document.body).dispatchEvent(
          new KeyboardEvent("keydown", {
            ...init,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
    },
  };
}

test("a capital N typed into the Bot's browser goes to it, and does not start a new chat", async () => {
  const screen = await renderDriving(true);

  screen.press({ key: "N", code: "KeyN", keyCode: 78, shiftKey: true });
  await new Promise((resolve) => setTimeout(resolve, 50));

  expect(screen.router.state.location.pathname).toBe("/");
  expect(SocketDouble.latest?.sent).toEqual([
    {
      type: "key",
      event: "down",
      key: "N",
      code: "KeyN",
      text: "N",
      windowsVirtualKeyCode: 78,
      modifiers: 8,
    },
  ]);
});

test("Ctrl+B typed into the Bot's browser goes to it, and leaves the sidebar alone", async () => {
  const screen = await renderDriving(true);

  screen.press({ key: "b", code: "KeyB", keyCode: 66, ctrlKey: true });

  expect(screen.sidebar()).toBe("open");
  expect(SocketDouble.latest?.sent).toEqual([
    {
      type: "key",
      event: "down",
      key: "b",
      code: "KeyB",
      text: "b",
      windowsVirtualKeyCode: 66,
      modifiers: 2,
    },
  ]);
});

test("the same shortcuts still work while nobody is driving", async () => {
  const screen = await renderDriving(false);

  screen.press({ key: "b", code: "KeyB", keyCode: 66, ctrlKey: true });
  expect(screen.sidebar()).toBe("closed");

  screen.press({ key: "N", code: "KeyN", keyCode: 78, shiftKey: true });
  await waitFor(() =>
    expect(screen.router.state.location.pathname).toBe("/channel/new"),
  );
});

/** Ctrl, ou ⌘ là où l'application lit la plateforme comme un Mac : la touche de la recherche ici. */
const searchMod =
  ariaKeyshortcuts(getHotkey("search").combo).split("+")[0] === "Meta"
    ? { metaKey: true }
    : { ctrlKey: true };

test("Ctrl/⌘+K typed into the Bot's browser goes to it, and leaves the sidebar search alone (#1449)", async () => {
  let asked = 0;
  const leave = recevoirLaRecherche(() => {
    asked += 1;
  });
  try {
    const screen = await renderDriving(true);

    screen.press({ key: "k", code: "KeyK", keyCode: 75, ...searchMod });

    expect(asked).toBe(0);
    expect(SocketDouble.latest?.sent).toHaveLength(1);
    expect(SocketDouble.latest?.sent[0]).toMatchObject({
      type: "key",
      event: "down",
      key: "k",
      code: "KeyK",
    });
  } finally {
    leave();
  }
});

test("Ctrl/⌘+K still goes to the sidebar search while nobody is driving (#1449)", async () => {
  let asked = 0;
  const leave = recevoirLaRecherche(() => {
    asked += 1;
  });
  try {
    const screen = await renderDriving(false);

    screen.press({ key: "k", code: "KeyK", keyCode: 75, ...searchMod });

    expect(asked).toBe(1);
  } finally {
    leave();
  }
});
