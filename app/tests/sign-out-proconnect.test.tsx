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
import { QueryClientProvider, useMutation } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useNavigate,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  forgetOfflineOutbox,
  leaveOffline,
  outboxSession,
  waitingIn,
} from "@/components/channels/composer/offline-outbox";
import {
  providerLogoutUrl,
  signOutMutationOptions,
} from "@/lib/auth/mutations";
import { queryClient } from "@/query-client";
import { SKIN_STORAGE_KEY } from "@/skins/store";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#4) : se déconnecter quand on est arrivé par ProConnect ferme aussi la session ProConnect.
 *
 * Le serveur ferme la session d'ici et répond l'adresse de `end_session_endpoint` (Better Auth, avec
 * `disableRedirect`) ; l'application y envoie le navigateur, et ProConnect le ramène sur la page de
 * connexion. Sans adresse, rien ne change : l'application va à la page de connexion elle-même.
 */

const PROCONNECT_LOGOUT =
  "https://proconnect.test/api/v2/session/end?id_token_hint=eyJ.jeton.signe&post_logout_redirect_uri=https%3A%2F%2Fescouade.test%2Fsign&state=abc";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** Comment le serveur répond à la prochaine déconnexion, et ce que l'application lui a envoyé. */
let answer: () => Response;
const sent: unknown[] = [];
const originalFetch = global.fetch;
beforeEach(() => {
  queryClient.clear();
  sent.length = 0;
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (!String(input).endsWith("/api/auth/sign-out"))
        return new Response(null, { status: 404 });
      sent.push(init?.body ? JSON.parse(String(init.body)) : null);
      return answer();
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  global.fetch = originalFetch;
});

/**
 * Le bouton des menus : la mutation commune, puis la page de connexion, comme les habillages.
 * `departureMs` : le délai donné au départ chez le fournisseur ; `thenSign` : aller ensuite à la page
 * de connexion (sinon le bouton reste affiché, pour voir s'il revient).
 */
function draw(
  leave: (url: string) => void,
  {
    departureMs,
    thenSign = true,
  }: { departureMs?: number; thenSign?: boolean } = {},
) {
  function SignOutButton() {
    const signOut = useMutation(
      signOutMutationOptions(queryClient, leave, departureMs),
    );
    const navigate = useNavigate();
    return (
      <button
        type="button"
        disabled={signOut.isPending}
        onClick={async () => {
          await signOut.mutateAsync();
          if (thenSign) await navigate({ to: "/sign" });
        }}
      >
        Se déconnecter
      </button>
    );
  }
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/",
        component: SignOutButton,
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/sign",
        component: () => <p>Se connecter</p>,
      }),
    ]),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, router };
}

test("arrivé par ProConnect : le navigateur part vers sa déconnexion, et l'application ne navigue pas d'ici là", async () => {
  answer = () =>
    Response.json({ success: true, url: PROCONNECT_LOGOUT, redirect: false });
  window.localStorage.setItem(SKIN_STORAGE_KEY, "openmuse");
  const left: string[] = [];
  const { view, router } = draw((url) => left.push(url), { departureMs: 250 });
  const button = await view.findByRole("button", { name: "Se déconnecter" });
  await userEvent.click(button);

  await waitFor(() => expect(left).toEqual([PROCONNECT_LOGOUT]));
  // L'adresse vient dans la réponse, pas dans un en-tête Location.
  expect(sent).toEqual([{ disableRedirect: true }]);
  // L'habillage de cette personne est oublié avant le départ, comme à toute déconnexion.
  expect(window.localStorage.getItem(SKIN_STORAGE_KEY)).toBeNull();
  // La page s'en va : la déconnexion reste en cours, rien ne navigue vers /sign dans l'application.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(router.state.location.pathname).toBe("/");
  expect(button.hasAttribute("disabled")).toBe(true);
  // Laisser finir la tentative partagée avant le menu du test suivant.
  await waitFor(() => expect(router.state.location.pathname).toBe("/sign"));
});

test("si la page ne part pas, le bouton revient au bout du délai (#324)", async () => {
  answer = () =>
    Response.json({ success: true, url: PROCONNECT_LOGOUT, redirect: false });
  const left: string[] = [];
  // Un départ bloqué : `leave` est appelé, la page reste.
  const { view } = draw((url) => left.push(url), {
    departureMs: 80,
    thenSign: false,
  });
  const button = await view.findByRole("button", { name: "Se déconnecter" });
  await userEvent.click(button);
  await waitFor(() => expect(left).toEqual([PROCONNECT_LOGOUT]));
  // Le départ a sa chance d'abord.
  expect(button.hasAttribute("disabled")).toBe(true);
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  expect(left).toEqual([PROCONNECT_LOGOUT]);
});

test("si la page ne part pas, la déconnexion se termine comme sans fournisseur : l'application va à la page de connexion (#324)", async () => {
  answer = () =>
    Response.json({ success: true, url: PROCONNECT_LOGOUT, redirect: false });
  const { view, router } = draw(() => {}, { departureMs: 80 });
  await userEvent.click(
    await view.findByRole("button", { name: "Se déconnecter" }),
  );
  await waitFor(() => expect(router.state.location.pathname).toBe("/sign"));
});

test("sans adresse du fournisseur, l'application va elle-même à la page de connexion", async () => {
  answer = () => Response.json({ success: true });
  const left: string[] = [];
  const { view, router } = draw((url) => left.push(url));
  await userEvent.click(
    await view.findByRole("button", { name: "Se déconnecter" }),
  );
  await waitFor(() => expect(router.state.location.pathname).toBe("/sign"));
  expect(left).toEqual([]);
});

test("la déconnexion oublie les messages écrits hors ligne qui attendent dans l'onglet (#555)", async () => {
  answer = () => Response.json({ success: true });
  // Retenu après un envoi raté : rien ne l'enverrait d'ici là, mais il resterait en mémoire.
  leaveOffline(
    "conversation-hors-ligne",
    [{ id: "m1", text: "Note du comité", commandIds: [], attachments: [] }],
    async () => [],
    true,
    outboxSession(),
  );
  expect(waitingIn("conversation-hors-ligne")).toBeDefined();
  const { view, router } = draw(() => {});
  await userEvent.click(
    await view.findByRole("button", { name: "Se déconnecter" }),
  );
  await waitFor(() => expect(router.state.location.pathname).toBe("/sign"));
  expect(waitingIn("conversation-hors-ligne")).toBeUndefined();
  forgetOfflineOutbox();
});

test("seule une adresse https est suivie", () => {
  expect(providerLogoutUrl({ url: PROCONNECT_LOGOUT })).toBe(PROCONNECT_LOGOUT);
  expect(providerLogoutUrl({ url: "javascript:alert(1)" })).toBeUndefined();
  expect(
    providerLogoutUrl({ url: "http://proconnect.test/api/v2/session/end" }),
  ).toBeUndefined();
  expect(providerLogoutUrl({ url: "pas une adresse" })).toBeUndefined();
  expect(providerLogoutUrl({ success: true })).toBeUndefined();
  expect(providerLogoutUrl(null)).toBeUndefined();
});

test("par défaut, le départ remplace la page de l'application dans l'historique", async () => {
  const replaced: string[] = [];
  const realReplace = window.location.replace;
  Object.defineProperty(window.location, "replace", {
    configurable: true,
    value: (url: string) => replaced.push(url),
  });
  try {
    answer = () => Response.json({ success: true, url: PROCONNECT_LOGOUT });
    const options = signOutMutationOptions(queryClient, undefined, 0);
    await options.mutationFn?.(undefined as never, undefined as never);
    expect(replaced).toEqual([PROCONNECT_LOGOUT]);
  } finally {
    Object.defineProperty(window.location, "replace", {
      configurable: true,
      value: realReplace,
    });
  }
});
