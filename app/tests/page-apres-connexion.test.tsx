// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  isRedirect,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import { signOutMutationOptions } from "@/lib/auth/mutations";
import { authKeys } from "@/lib/auth/queries";
import {
  keepReturnPage,
  pageInThisApp,
  RETURN_PAGE_LIFETIME_MS,
  recallTabAccount,
  sessionEndedOn,
  sessionJustEnded,
  signedOutBy,
  tabUsedBy,
  takeReturnPage,
} from "@/lib/auth/return-page";
import { watchSession } from "@/lib/auth/session-watch";
import { setLocale } from "@/lib/i18n";
import { Route as AuthedRoute } from "@/routes/_authed";
import { Route as SignRoute } from "@/routes/sign";

/**
 * Escouade (#2029) : une personne qui ouvre un lien sans session, ou dont la session prend fin, retrouve
 * sa page une fois connectée. La page ne vient jamais d'un lien, et ne mène jamais hors de l'application.
 */

const ORIGIN = "http://localhost:3010";
const PAGE = "/channel/channel_1?onglet=notes#suite";
const KEY = "escouade-page-a-retrouver";
const realFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register();
  (
    window as unknown as { happyDOM: { setURL(url: string): void } }
  ).happyDOM.setURL(`${ORIGIN}/`);
});
beforeEach(() => window.sessionStorage.clear());
afterEach(() => {
  cleanup();
  setLocale("en");
  setSystemTime();
  globalThis.fetch = realFetch;
});
afterAll(() => GlobalRegistrator.unregister());

/** La page ouverte dans l'onglet. */
const show = (path: string) => window.history.replaceState(null, "", path);

/** Les adresses qui mèneraient ailleurs, ou qui ne sont pas une page à retrouver. */
const REFUSED = [
  "https://ailleurs.test/channel/1",
  "//ailleurs.test/channel/1",
  "/\\ailleurs.test/channel/1",
  "/\t/ailleurs.test",
  "/..//ailleurs.test",
  "\\\\ailleurs.test",
  "javascript:alert(1)",
  "data:text/html,x",
  `${ORIGIN}/channel/1`,
  "channel/1",
  " /channel/1",
  "",
  "/",
  "/sign?error=x",
  "/channel/../sign",
  "/onboarding?step=2",
  "/api/auth/sign-out",
  "/start/abc",
  `/channel/${"x".repeat(3_000)}`,
  undefined,
  { path: "/channel/1" },
];

describe("la page gardée", () => {
  test.each(REFUSED)("%p n'est jamais une page où revenir", (path) => {
    expect(pageInThisApp(path)).toBeUndefined();
    // Ni à l'écriture, ni si quelqu'un l'écrit lui-même dans le stockage de l'onglet.
    keepReturnPage(String(path));
    expect(takeReturnPage("alice", "/")).toBeUndefined();
    window.sessionStorage.setItem(
      KEY,
      JSON.stringify({ path, ended: true, at: Date.now() }),
    );
    expect(takeReturnPage("alice", "/")).toBeUndefined();
  });

  test("un chemin de l'application garde ses paramètres et son ancre", () => {
    expect(pageInThisApp(PAGE)).toBe(PAGE);
  });

  test("elle sert une fois, à l'accueil seulement", () => {
    keepReturnPage(PAGE);
    expect(takeReturnPage("alice", "/")).toBe(PAGE);
    expect(takeReturnPage("alice", "/")).toBeUndefined();
    keepReturnPage(PAGE);
    expect(takeReturnPage("alice", "/settings")).toBeUndefined();
    expect(takeReturnPage("alice", "/")).toBeUndefined();
  });

  test("sur un poste partagé, la personne suivante n'y est pas menée", () => {
    show(PAGE);
    sessionEndedOn("alice");
    expect(takeReturnPage("bruno", "/")).toBeUndefined();
    show(PAGE);
    sessionEndedOn("alice");
    expect(takeReturnPage("alice", "/")).toBe(PAGE);
  });

  test("elle s'oublie après une heure, même redemandée entre-temps", () => {
    const start = Date.now();
    keepReturnPage(PAGE);
    setSystemTime(new Date(start + RETURN_PAGE_LIFETIME_MS / 2));
    keepReturnPage(PAGE);
    setSystemTime(new Date(start + RETURN_PAGE_LIFETIME_MS + 1_000));
    // Relue trop tard, par la page de connexion par exemple, elle quitte aussi le stockage.
    expect(sessionJustEnded()).toBe(false);
    expect(window.sessionStorage.getItem(KEY)).toBeNull();
    expect(takeReturnPage("alice", "/")).toBeUndefined();
  });

  test("une demande portée par l'accueil revient, l'accueil seul non", () => {
    keepReturnPage("/?ask=Bonjour");
    expect(takeReturnPage("alice", "/")).toBe("/?ask=Bonjour");
  });

  test("la garde et la fin de session se complètent, dans les deux ordres", () => {
    tabUsedBy("alice");
    keepReturnPage(PAGE);
    show("/sign");
    sessionEndedOn("alice");
    expect(sessionJustEnded()).toBe(true);
    expect(takeReturnPage("alice", "/")).toBe(PAGE);
    show(PAGE);
    sessionEndedOn("alice");
    keepReturnPage(PAGE);
    expect(sessionJustEnded()).toBe(true);
    expect(takeReturnPage("bruno", "/")).toBeUndefined();
  });
});

/** La garde de l'application, sur cette adresse ; rend la redirection, ou rien. */
async function guard(
  href: string,
  user: object | null,
  preload = false,
): Promise<{ to?: string; href?: string } | undefined> {
  const queryClient = new QueryClient();
  queryClient.setQueryData(authKeys.currentUser(), user);
  const beforeLoad = AuthedRoute.options.beforeLoad as unknown as (
    input: unknown,
  ) => Promise<void>;
  try {
    await beforeLoad({
      context: { queryClient },
      location: { href, pathname: new URL(href, ORIGIN).pathname },
      preload,
    });
  } catch (thrown) {
    // Une vraie erreur n'est pas une redirection.
    if (!isRedirect(thrown)) throw thrown;
    return thrown.options as { to?: string; href?: string };
  }
  return undefined;
}

const BRUNO = { id: "bruno", onboarding: null };
const ALICE = { id: "alice", onboarding: null };

describe("la garde de l'application", () => {
  test("un lien ouvert sans session se rouvre après la connexion", async () => {
    expect((await guard(PAGE, null))?.to).toBe("/sign");
    // La personne n'avait pas de session dans cet onglet : la page ne dit pas qu'elle a pris fin.
    expect(sessionJustEnded()).toBe(false);
    expect((await guard("/", ALICE))?.href).toBe(PAGE);
    expect(await guard("/", ALICE)).toBeUndefined();
  });

  test("page rechargée après la fin de session : elle le dit, et ne revient qu'à la même personne", async () => {
    // L'onglet a servi à Alice. Rechargé, il n'a plus que son stockage pour le savoir.
    await guard("/settings", ALICE);
    await guard(PAGE, null);
    expect(sessionJustEnded()).toBe(true);
    expect(await guard("/", BRUNO)).toBeUndefined();
    await guard("/settings", ALICE);
    await guard(PAGE, null);
    expect((await guard("/", ALICE))?.href).toBe(PAGE);
  });

  test("déconnexion voulue, puis Précédent : la personne suivante arrive à l'accueil", async () => {
    await guard(PAGE, ALICE);
    signedOutBy("alice");
    await guard(PAGE, null);
    expect(sessionJustEnded()).toBe(false);
    expect(await guard("/", BRUNO)).toBeUndefined();
  });

  test("la page d'une personne ne passe pas à la suivante, dont la session finit pendant l'accueil des nouveaux", async () => {
    const nouveau = {
      id: "bruno",
      onboarding: { completedAt: null, step: 1 },
    };
    await guard(PAGE, ALICE);
    await guard(PAGE, null);
    await guard("/onboarding", nouveau);
    show("/onboarding");
    sessionEndedOn("bruno");
    await guard("/onboarding", null);
    expect(sessionJustEnded()).toBe(true);
    expect(await guard("/", BRUNO)).toBeUndefined();
  });

  test("un préchargement ne garde rien et ne consomme rien", async () => {
    await guard(PAGE, null, true);
    expect(window.sessionStorage.getItem(KEY)).toBeNull();
    keepReturnPage(PAGE);
    expect(await guard("/", ALICE, true)).toBeUndefined();
    expect((await guard("/", ALICE))?.href).toBe(PAGE);
  });

  test("à la première connexion, l'accueil des nouveaux passe d'abord", async () => {
    await guard(PAGE, null);
    const nouvelle = {
      id: "alice",
      onboarding: { completedAt: null, step: 1 },
    };
    expect((await guard("/", nouvelle))?.to).toBe("/onboarding");
    expect(await guard("/onboarding", nouvelle)).toBeUndefined();
    expect((await guard("/", ALICE))?.href).toBe(PAGE);
  });
});

describe("la fin de session", () => {
  function watched() {
    const client = new QueryClient();
    client.setQueryData(authKeys.currentUser(), ALICE);
    show(PAGE);
    let left = 0;
    const stop = watchSession(client, () => {
      left += 1;
    });
    return { client, left: () => left, stop };
  }

  test("la session qui prend fin garde la page, pour la même personne", () => {
    const { client, left, stop } = watched();
    client.setQueryData(authKeys.currentUser(), null);
    stop();
    expect(left()).toBe(1);
    expect(sessionJustEnded()).toBe(true);
    expect(takeReturnPage("alice", "/")).toBe(PAGE);
  });

  test("une déconnexion dans un autre onglet est voulue", async () => {
    const { left, stop } = watched();
    const peer = new BroadcastChannel("escouade-session");
    peer.postMessage("signed-out");
    for (let n = 0; n < 50 && left() === 0; n++) await Bun.sleep(10);
    peer.close();
    stop();
    expect(left()).toBe(1);
    // Précédent, dans cet onglet, puis une autre personne.
    await guard(PAGE, null);
    expect(sessionJustEnded()).toBe(false);
    expect(await guard("/", BRUNO)).toBeUndefined();
  });

  test("un onglet resté sur la page de connexion sait encore à qui il était, stockage vidé compris", async () => {
    // La session d'Alice a pris fin ici ; la page de connexion est ouverte, sans compte.
    show(PAGE);
    sessionEndedOn("alice");
    show("/sign");
    // La page s'est rechargée : la mémoire du module est vide, seul le stockage de l'onglet reste.
    const kept = { ...window.sessionStorage };
    window.sessionStorage.clear();
    recallTabAccount();
    for (const [key, value] of Object.entries(kept))
      window.sessionStorage.setItem(key, value);
    const client = new QueryClient();
    client.setQueryData(authKeys.currentUser(), null);
    let left = 0;
    const stop = watchSession(client, () => {
      left += 1;
    });
    // Alice se reconnecte et se déconnecte dans un autre onglet : le navigateur vide le stockage.
    window.sessionStorage.clear();
    const peer = new BroadcastChannel("escouade-session");
    peer.postMessage("signed-out");
    for (let n = 0; n < 50 && window.sessionStorage.length === 0; n++)
      await Bun.sleep(10);
    peer.close();
    stop();
    expect(left).toBe(0);
    await guard(PAGE, null);
    expect(sessionJustEnded()).toBe(false);
    expect(await guard("/", BRUNO)).toBeUndefined();
  });

  test("un autre compte déjà connecté n'a rien perdu", () => {
    const { client, left, stop } = watched();
    client.setQueryData(authKeys.currentUser(), BRUNO);
    stop();
    expect(left()).toBe(1);
    expect(sessionJustEnded()).toBe(false);
    expect(takeReturnPage("bruno", "/")).toBeUndefined();
  });

  test("se déconnecter oublie la page, et retient de qui était l'onglet", async () => {
    keepReturnPage(PAGE);
    globalThis.fetch = Object.assign(
      async () => {
        // Ce que fait le navigateur de `Clear-Site-Data`, à la réponse de la déconnexion.
        window.sessionStorage.clear();
        return Response.json({});
      },
      { preconnect: realFetch.preconnect },
    );
    const client = new QueryClient();
    // Un 401 reçu pendant l'envoi a déjà retiré le compte du cache.
    tabUsedBy("alice");
    client.setQueryData(authKeys.currentUser(), null);
    await client
      .getMutationCache()
      .build(client, signOutMutationOptions(client))
      .execute();
    expect(window.sessionStorage.getItem(KEY)).toBeNull();
    await guard(PAGE, null);
    expect(sessionJustEnded()).toBe(false);
    expect(await guard("/", BRUNO)).toBeUndefined();
  });
});

describe("la page de connexion", () => {
  function open(entry = "/sign") {
    const queryClient = new QueryClient();
    queryClient.setQueryData(authKeys.providers(), {
      providers: ["proconnect"],
      sso: false,
      ssoRequired: false,
    });
    queryClient.setQueryData(authKeys.currentUser(), null);
    const root = createRootRoute();
    const sign = SignRoute.update({
      id: "/sign",
      path: "/sign",
      getParentRoute: () => root,
    } as never);
    const router = createRouter({
      routeTree: root.addChildren([sign]),
      context: { queryClient },
      history: createMemoryHistory({ initialEntries: [entry] }),
    } as never) as never;
    return render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
  }
  const ENDED = "Votre session a pris fin. Reconnectez-vous pour continuer.";

  test("elle dit que la session a pris fin", async () => {
    setLocale("fr");
    show(PAGE);
    sessionEndedOn("alice");
    expect((await open().findByRole("status")).textContent).toBe(ENDED);
  });

  test("elle n'en dit rien à qui n'avait pas de session, ni après une déconnexion", async () => {
    setLocale("fr");
    keepReturnPage(PAGE);
    const first = open();
    await first.findByRole("heading");
    expect(first.queryByRole("status")).toBeNull();
    cleanup();
    show(PAGE);
    sessionEndedOn("alice");
    signedOutBy("alice");
    const second = open();
    await second.findByRole("heading");
    expect(second.queryByRole("status")).toBeNull();
  });

  test("un refus au retour du fournisseur se lit seul", async () => {
    setLocale("fr");
    show(PAGE);
    sessionEndedOn("alice");
    const view = open("/sign?error=access_denied");
    await view.findByRole("alert");
    expect(view.queryByRole("status")).toBeNull();
  });
});
