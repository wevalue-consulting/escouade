import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { UserPreferences } from "@openbot/shared/user-preferences";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { signOutMutationOptions } from "@/lib/auth/mutations";
import { authKeys } from "@/lib/auth/queries";
import { userPreferencesQueryOptions } from "@/lib/settings/message-list";
import { queryClient } from "@/query-client";
import { Route as AppRoute } from "@/routes/_authed/_app";
import { Route as HomeRoute } from "@/routes/_authed/_app/index";
import { Route as ScreenRoute } from "@/routes/_authed/_app/s/$screen";
import { SkinAccountSync } from "@/skins/account-sync";
import { SKINS } from "@/skins/registry";
import {
  clearSkin,
  getSkinId,
  SKIN_STORAGE_KEY,
  setSkin,
  useSkinId,
} from "@/skins/store";
import { settleReactWork } from "./settle-react-work";

/*
 * The skin is saved on the person's account. These drive it the way a person does: a reload whose
 * cached skin is not the account's, signing out on a shared machine, and an old link to a screen
 * only a skin had. The API is a fake that answers in the shapes OpenBot's endpoints send; the store,
 * the sync and the routes are real.
 *
 * Escouade (#182, spec 09, question 2) : les habillages ne sont pas retenus. Paramètres ne propose
 * plus d'en choisir un, et un habillage gardé sur le compte ou dans ce navigateur se lit `openbot`.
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

type Sent = { method: string; path: string; body: unknown };

const alice = {
  id: "alice",
  name: "Alice Park",
  email: "alice@example.com",
  role: "user" as const,
  onboarding: null,
};

function preferences(skin: UserPreferences["skin"]): UserPreferences {
  return {
    messageListEmphasis: "thread",
    selfHostBannerDismissed: true,
    approvalCardExplained: false,
    narration: null,
    skin,
    proactive: "on",
  };
}

const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;
let sent: Sent[];
/** Answers keyed by `METHOD path`; anything else is a 404, as an unknown route is. */
let answers: Map<string, () => Promise<Response>>;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.WebSocket = OfflineWebSocket as unknown as typeof WebSocket;
});
beforeEach(() => {
  sent = [];
  answers = new Map();
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split("?")[0] ?? "";
      const method = init?.method ?? "GET";
      if (method !== "GET") {
        sent.push({
          method,
          path,
          body: init?.body ? JSON.parse(String(init.body)) : null,
        });
      }
      const answer = answers.get(`${method} ${path}`);
      if (answer) return answer();
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(async () => {
  cleanup();
  queryClient.clear();
  clearSkin();
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

function serve(key: string, body: unknown, status = 200) {
  answers.set(key, async () => Response.json(body, { status }));
}

function signedIn() {
  queryClient.setQueryData(authKeys.currentUser(), alice);
}

function cachedSkin() {
  return window.localStorage.getItem(SKIN_STORAGE_KEY);
}

function SkinProbe() {
  return <output aria-label="Drawn skin">{useSkinId()}</output>;
}

function renderSync() {
  return render(
    <QueryClientProvider client={queryClient}>
      <SkinAccountSync />
      <SkinProbe />
    </QueryClientProvider>,
  );
}

test("a skin kept on the account reads as the default, and the cache is rewritten", async () => {
  signedIn();
  // What a reload paints first: the cached skin, before the preferences have answered.
  setSkin("openmuse");
  const read = Promise.withResolvers<Response>();
  answers.set("GET /api/settings/preferences", () => read.promise);
  const view = renderSync();
  expect(view.getByLabelText("Drawn skin").textContent).toBe("openmuse");

  await act(async () => {
    read.resolve(Response.json({ preferences: preferences("opendots") }));
  });
  await waitFor(() =>
    expect(view.getByLabelText("Drawn skin").textContent).toBe("openbot"),
  );
  expect(document.documentElement.dataset.skin).toBeUndefined();
  // And the cache now holds the default, so the next reload paints no skin before the app loads.
  expect(cachedSkin()).toBe("openbot");
  // Reading the account saves nothing back to it: the choice stays there, unread.
  expect(sent).toEqual([]);
});

test("signing out forgets the cached skin, so the next person starts from the default", async () => {
  signedIn();
  setSkin("openduet");
  expect(cachedSkin()).toBe("openduet");
  serve("POST /api/auth/sign-out", { success: true });

  // The one sign-out every menu uses: OpenBot's sidebar and each skin's own.
  await queryClient
    .getMutationCache()
    .build(queryClient, signOutMutationOptions(queryClient))
    .execute(undefined);

  expect(cachedSkin()).toBeNull();
  expect(document.documentElement.dataset.skin).toBeUndefined();
  expect(getSkinId()).toBe("openbot");
  expect(queryClient.getQueryData(authKeys.currentUser())).toBeUndefined();
});

test("a sign-out the server refused keeps the skin", async () => {
  signedIn();
  setSkin("openduet");
  serve("POST /api/auth/sign-out", { error: "Try again" }, 500);

  await expect(
    queryClient
      .getMutationCache()
      .build(queryClient, signOutMutationOptions(queryClient))
      .execute(undefined),
  ).rejects.toThrow();
  expect(cachedSkin()).toBe("openduet");
  expect(getSkinId()).toBe("openduet");
});

/*
 * `_authed/_app` and `/s/$screen` exactly as the app registers them: the active skin's Frame around
 * the page, and its own screen at `/s/<key>`. The route ids match the file routes', so the screen
 * route's own `Route.useParams()` resolves here as it does in the app.
 */
function renderApp(path: string) {
  const root = createRootRoute({
    component: () => (
      <>
        <SkinAccountSync />
        <Outlet />
      </>
    ),
  });
  const authed = createRoute({
    id: "_authed",
    getParentRoute: () => root,
    component: Outlet,
  });
  const app = createRoute({
    id: "_app",
    getParentRoute: () => authed,
    component: AppRoute.options.component,
  });
  const home = createRoute({
    path: "/",
    getParentRoute: () => app,
    component: HomeRoute.options.component,
  });
  const screen = createRoute({
    path: "s/$screen",
    getParentRoute: () => app,
    component: ScreenRoute.options.component,
  });
  const router = createRouter({
    routeTree: root.addChildren([
      authed.addChildren([app.addChildren([home, screen])]),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router };
}

/** `/` mounts the rich-text composer; see `agent-roster-error.test.tsx` on why it needs headroom. */
const HOME = { timeout: 5000 };

test("a screen only a skin had sends an old link home, whatever skin the account keeps", async () => {
  const key = Object.keys(SKINS.openduet.screens ?? {})[0];
  if (!key) throw new Error("OpenDuet has no screen of its own");

  signedIn();
  queryClient.setQueryData(
    userPreferencesQueryOptions("alice").queryKey,
    preferences("openduet"),
  );
  serve("GET /api/agents", { agents: [] });
  serve("GET /api/channels", { channels: [], nextCursor: null });
  serve("GET /api/bots/attention", { bots: [], lastPingId: null });
  const { view, router } = renderApp(`/s/${key}`);

  await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  expect(getSkinId()).toBe("openbot");
  expect(document.querySelector("[data-openduet-frame]")).toBeNull();
  // Home, in the product's own frame, with something on it.
  expect(
    // Home draws its composer; its greeting is personal, so it is not what this waits for.
    await view.findByRole("textbox", { name: "Message" }, HOME),
  ).toBeTruthy();
});
