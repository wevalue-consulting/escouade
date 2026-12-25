// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#1998) : chaque écran a son titre de document, qui suit la navigation, et ce titre ne dit
 * rien d'un sujet, d'un groupe ou d'une personne : il reste dans l'historique du navigateur après la
 * déconnexion.
 */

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
  type AnyRoute,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { outboxSession } from "@/components/channels/composer/offline-outbox";
import { ScreenTitle } from "@/components/layout/screen-title";
import { agentKeys } from "@/lib/agents/queries";
import { signOutOnce } from "@/lib/auth/session-watch";
import { channelKeys } from "@/lib/channels/queries";
import { setLocale } from "@/lib/i18n";
import { PRODUCT } from "@/lib/product-name";
import { router as appRouter } from "@/router";
import { routeTree } from "@/routeTree.gen";
import { settleReactWork } from "./settle-react-work";

const originalFetch = globalThis.fetch;
const clients: QueryClient[] = [];
let requests: string[] = [];

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
beforeEach(() => {
  setLocale("fr");
  requests = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      requests.push(String(input));
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  document.title = "Écran d'avant";
});
afterEach(() => {
  cleanup();
  for (const client of clients) client.clear();
  clients.length = 0;
  globalThis.fetch = originalFetch;
  setLocale("en");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/**
 * L'identifiant vient de la clé, fixée à la création du routeur : un autre fichier d'essais qui monte
 * une de ces routes sous sa propre racine change `route.id`, et les routes sont partagées.
 */
const routes = Object.entries<AnyRoute>({ ...appRouter.routesById }).map(
  ([id, { children, options }]) => ({ id, children, options }),
);
const routeById = (id: string) => {
  const route = routes.find((candidate) => candidate.id === id);
  if (!route) throw new Error(`Route inconnue : ${id}`);
  return route;
};

/** Une route qui se dessine et n'en contient pas d'autre : un écran, pas un cadre ni un renvoi. */
const draws = (route: (typeof routes)[number]) =>
  !route.children &&
  Boolean(route.options.component || route.options.errorComponent);

/**
 * `/s/$screen` n'a pas de titre : les habillages qui ont ses écrans ne sont pas proposés
 * (`skins/store.ts`), et l'adresse mène toujours à l'accueil.
 */
const WITHOUT_TITLE = ["/_authed/_app/s/$screen"];

describe("toutes les routes", () => {
  test("chaque écran du routeur déclare son titre, dans les deux langues", () => {
    const screens = routes.filter(draws);
    expect(screens.length).toBeGreaterThan(70);
    const missing: string[] = [];
    for (const route of screens) {
      const ecran = route.options.staticData?.titre?.ecran;
      for (const locale of ["fr", "en"] as const) {
        setLocale(locale);
        if (!ecran?.().trim()) missing.push(`${route.id} (${locale})`);
      }
    }
    expect(missing).toEqual(
      WITHOUT_TITLE.flatMap((id) => [`${id} (fr)`, `${id} (en)`]),
    );
  });

  test("une page d'un collègue IA nomme lequel, une page d'administration jamais", () => {
    const conversations: Record<string, string | undefined> = {
      "/_authed/_app/bot": "agent",
      "/_authed/_app/channel/$channelId": "channelId",
    };
    for (const route of routes.filter(draws)) {
      const collegue = route.options.staticData?.titre?.collegue;
      const expected = route.id.startsWith("/_authed/_app/bots/$agentId/")
        ? "agentId"
        : conversations[route.id];
      expect(`${route.id} ${collegue}`).toBe(`${route.id} ${expected}`);
    }
  });
});

const agent = (id: string, name: string, rest = {}) => ({ id, name, ...rest });
const channel = (id: string, agentIds: string[]) => ({
  id,
  name: "Dossier Martin, nom gardé",
  title: "Expulsion de Mme Martin",
  agentIds,
  threadId: `thread-${id}`,
  active: true,
  lastMessageAt: null,
});

/** Les vraies déclarations de titre, sur des écrans vides : seul le titre se vérifie ici. */
function open(path: string, seed: (client: QueryClient) => void = () => {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  clients.push(queryClient);
  seed(queryClient);
  const root = createRootRoute({
    component: () => (
      <>
        <ScreenTitle />
        <Outlet />
      </>
    ),
    notFoundComponent: () => <p>introuvable</p>,
  });
  const screen = (
    path: string,
    id: string,
    options: { beforeLoad?: () => void } = {},
  ) =>
    createRoute({
      getParentRoute: () => root,
      path,
      staticData: routeById(id).options.staticData,
      component: () => <p>écran</p>,
      errorComponent: () => <p>erreur</p>,
      ...options,
    } as never) as AnyRoute;
  const router = createRouter({
    routeTree: root.addChildren([
      screen("/admin/catalogue", "/_authed/admin/catalogue"),
      screen("/admin/people", "/_authed/admin/people", {
        beforeLoad: () => {
          throw new Error("refusé");
        },
      }),
      screen("/channel/$channelId", "/_authed/_app/channel/$channelId"),
      screen("/group/$channelId", "/_authed/_app/group/$channelId"),
      screen("/bot", "/_authed/_app/bot"),
      screen("/bots/$agentId/memory", "/_authed/_app/bots/$agentId/memory"),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  const go = (to: string) =>
    act(() => router.navigate({ to } as never) as Promise<void>);
  return { go, queryClient, view };
}

const titled = (title: string) =>
  waitFor(() => expect(document.title).toBe(title));

const demarches = (client: QueryClient) => {
  client.setQueryData(agentKeys.detail("d"), agent("d", "Démarches") as never);
  client.setQueryData(channelKeys.detail("c1"), channel("c1", ["d"]));
};

describe("la navigation", () => {
  test("le titre suit l'écran, dans la langue de l'interface", async () => {
    const { go } = open("/admin/catalogue", demarches);
    await titled(`Catalogue · ${PRODUCT}`);
    await go("/bots/d/memory");
    await titled(`Mémoire · Démarches · ${PRODUCT}`);
    setLocale("en");
    await go("/group/g1");
    await titled(`Group · ${PRODUCT}`);
  });

  test("la page d'un collègue IA qu'on ne peut pas lire garde son nom d'écran", async () => {
    open("/bots/inconnu/memory", demarches);
    await titled(`Mémoire · ${PRODUCT}`);
  });

  test("un écran refusé ou en erreur prend son titre, pas celui d'avant", async () => {
    const { go, view } = open("/channel/c1", demarches);
    await titled(`Démarches · ${PRODUCT}`);
    await go("/admin/people");
    await view.findByText("erreur");
    await titled(`Personnes · ${PRODUCT}`);
  });

  test("une adresse inconnue s'intitule « Page introuvable »", async () => {
    const { go } = open("/channel/c1", demarches);
    await titled(`Démarches · ${PRODUCT}`);
    await go("/nulle-part");
    await titled(`Page introuvable · ${PRODUCT}`);
  });
});

describe("une conversation", () => {
  test("porte le nom de son collègue IA, jamais celui du sujet", async () => {
    open("/channel/c1", demarches);
    await titled(`Démarches · ${PRODUCT}`);
    // Lu dans ce que l'écran a déjà demandé, sans requête de plus.
    expect(requests).toEqual([]);
  });

  test("le nom arrive après la page, et suit un renommage", async () => {
    const { queryClient } = open("/channel/c1");
    await titled(`Conversation · ${PRODUCT}`);
    act(() =>
      queryClient.setQueryData(channelKeys.detail("c1"), channel("c1", ["d"])),
    );
    await settleReactWork();
    // Le sujet est lu, pas encore le collègue IA : rien du sujet ne le remplace.
    expect(document.title).toBe(`Conversation · ${PRODUCT}`);
    act(() => demarches(queryClient));
    await titled(`Démarches · ${PRODUCT}`);
    act(() => {
      queryClient.setQueryData(
        agentKeys.detail("d"),
        agent("d", "Courrier") as never,
      );
    });
    await titled(`Courrier · ${PRODUCT}`);
  });

  test("un homonyme du catalogue porte le même nom que dans l'interface", async () => {
    open("/channel/c1", (client) => {
      demarches(client);
      client.setQueryData(agentKeys.list(false), [
        agent("d", "Démarches", { rangCatalogue: 2 }),
      ] as never);
    });
    await titled(`Démarches (catalogue 2) · ${PRODUCT}`);
  });

  test("illisible, elle ne garde pas le nom resté en cache", async () => {
    const { queryClient } = open("/channel/c1", demarches);
    await titled(`Démarches · ${PRODUCT}`);
    await act(() =>
      queryClient
        .fetchQuery({
          queryKey: channelKeys.detail("c1"),
          staleTime: 0,
          queryFn: () => Promise.reject(new Error("refusé")),
        })
        .catch(() => {}),
    );
    await titled(`Conversation · ${PRODUCT}`);
  });

  test("avec un collègue IA devenu inaccessible, elle ne le nomme plus", async () => {
    const { queryClient } = open("/channel/c1", (client) => {
      demarches(client);
      client.setQueryData(agentKeys.list(false), [
        agent("d", "Démarches"),
      ] as never);
    });
    await titled(`Démarches · ${PRODUCT}`);
    await act(() =>
      queryClient
        .fetchQuery({
          queryKey: agentKeys.detail("d"),
          staleTime: 0,
          queryFn: () => Promise.reject(new Error("refusé")),
        })
        .catch(() => {}),
    );
    await titled(`Conversation · ${PRODUCT}`);
  });

  test("un groupe s'intitule « Groupe », même ouvert par l'adresse d'un sujet", async () => {
    const group = (client: QueryClient) => {
      demarches(client);
      client.setQueryData(channelKeys.detail("g1"), channel("g1", ["d", "e"]));
    };
    const { go } = open("/group/g1", group);
    await titled(`Groupe · ${PRODUCT}`);
    await go("/channel/g1");
    await titled(`Conversation · ${PRODUCT}`);
  });

  test("`/bot` nomme le collègue IA de l'adresse, sinon celui par défaut", async () => {
    const seed = (client: QueryClient) =>
      client.setQueryData(agentKeys.list(false), [
        agent("a", "Assistant général"),
        agent("d", "Démarches"),
      ] as never);
    open("/bot?agent=d", seed);
    await titled(`Démarches · ${PRODUCT}`);
    cleanup();
    open("/bot", seed);
    await titled(`Assistant général · ${PRODUCT}`);
  });
});

describe("la déconnexion", () => {
  test("dès qu'elle est acceptée, le titre ne nomme plus le collègue IA", async () => {
    const { queryClient } = open("/channel/c1", demarches);
    await titled(`Démarches · ${PRODUCT}`);
    let leave = () => {};
    const departure = signOutOnce(
      queryClient,
      outboxSession(),
      async ({ accept }) => {
        accept();
        await new Promise<void>((resolve) => {
          leave = resolve;
        });
      },
    );
    await titled(`Conversation · ${PRODUCT}`);
    await act(async () => {
      leave();
      await departure;
    });
  });

  test("l'application démontée ne laisse que le nom du produit", async () => {
    const { view } = open("/channel/c1", demarches);
    await titled(`Démarches · ${PRODUCT}`);
    view.unmount();
    expect(document.title).toBe(PRODUCT);
  });
});

test("la vraie racine de l'application écrit le titre", async () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(queryClient);
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: ["/nulle-part"] }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await titled(`Page introuvable · ${PRODUCT}`);
});
