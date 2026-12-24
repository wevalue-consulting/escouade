// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#2038) : une lecture ou une page qui casse montre un écran de panne dans la langue de
 * l'interface, à la place de la page seule. « Réessayer » relit vraiment. Sans session, c'est la
 * connexion, jamais cet écran (#2029).
 *
 * Les routes sont les vraies (`routeTree`), avec l'écran que le routeur de l'application déclare ;
 * seul le serveur est simulé.
 */

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from "@tanstack/react-query";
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
} from "@testing-library/react";
import { setLocale } from "@/lib/i18n";
import { essaiDe, morceauManquant, reessayerPage } from "@/lib/reessayer-page";
import { screenTarget } from "@/lib/screen-focus";
import { router as appRouter } from "@/router";
import { routeTree } from "@/routeTree.gen";
import { Route as Routines } from "@/routes/_authed/_app/routines";
import { settleReactWork } from "./settle-react-work";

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

const SECRET = "secret-de-maya";
const TITRE = "Cette page n'a pas pu s'afficher";
const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;
const clients: QueryClient[] = [];
/** Le défaut du navigateur. Importé sans page, TanStack Query se croit sur un serveur et garde tout. */
const gcTime = 5 * 60 * 1000;
let silence: ReturnType<typeof spyOn>[] = [];

/** Ce que répond le serveur, changé en cours de test. */
let serveur: {
  me: number;
  /** L'attente avant de répondre, en millisecondes. */
  lent: number;
  agents: unknown;
  meLu: number;
};

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.WebSocket = OfflineWebSocket as unknown as typeof WebSocket;
});
beforeEach(() => {
  setLocale("fr");
  serveur = { me: 200, lent: 0, agents: [], meLu: 0 };
  // React écrit dans la console l'erreur qu'une frontière retient : c'est le détail, et c'est voulu.
  silence = [
    spyOn(console, "error").mockImplementation(() => {}),
    spyOn(console, "warn").mockImplementation(() => {}),
  ];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), "http://localhost/");
      if (pathname === "/api/me") {
        serveur.meLu++;
        if (serveur.lent) await Bun.sleep(serveur.lent);
        return serveur.me === 200
          ? Response.json({
              user: {
                id: "maya",
                name: "Maya Chen",
                email: "maya@example.test",
                role: "admin",
                onboarding: { completedAt: "2026-01-01T00:00:00Z" },
              },
            })
          : Response.json({ error: SECRET }, { status: serveur.me });
      }
      if (pathname === "/api/capabilities")
        return Response.json({ edition: "team" });
      if (pathname === "/api/agents") {
        if (serveur.lent) await Bun.sleep(serveur.lent);
        return Response.json({ agents: serveur.agents });
      }
      if (pathname === "/api/channels/colleagues")
        return Response.json({ colleagues: [] });
      if (pathname === "/api/channels")
        return Response.json({ channels: [], nextCursor: null });
      return Response.json({ error: "non servi" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(async () => {
  cleanup();
  for (const client of clients) client.clear();
  clients.length = 0;
  await settleReactWork();
  for (const spy of silence) spy.mockRestore();
  globalThis.fetch = originalFetch;
  reseau(true);
  // La page démontée, TanStack Query n'écoute plus : il resterait hors ligne pour les fichiers suivants.
  onlineManager.setOnline(true);
  document.body.innerHTML = "";
  setLocale("en");
});
afterAll(async () => {
  await settleReactWork();
  globalThis.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

function reseau(online: boolean) {
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    value: online,
  });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}

function ouvrir(path: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { gcTime, retry: false } },
  });
  clients.push(queryClient);
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [path] }),
    defaultErrorComponent: appRouter.options.defaultErrorComponent,
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  const panne = () => view.findByRole("heading", { level: 1, name: TITRE });
  return { panne, queryClient, router, view };
}

const reessayer = () =>
  [...document.querySelectorAll("button")].find(
    (button) => button.textContent === "Réessayer",
  ) as HTMLButtonElement;
const accueil = () =>
  [...document.querySelectorAll("a")].find(
    (link) => link.textContent === "Retour à l'accueil",
  ) as HTMLAnchorElement;
const dit = () =>
  document.querySelector("[data-page-en-panne] [role=status]")?.textContent;

/** Une zone principale et un titre, un seul de chaque, et rien de ce que le serveur a répondu. */
function bienFormee() {
  expect(document.querySelectorAll("main").length).toBe(1);
  expect(document.querySelectorAll("h1").length).toBe(1);
  expect(document.body.textContent).not.toContain(SECRET);
  expect(document.body.textContent).not.toContain("Something went wrong!");
}

describe("une panne du cadre", () => {
  test("`/api/me` en échec prend toute la page, sans rien du compte ni de l'erreur", async () => {
    serveur.me = 500;
    const { panne } = ouvrir("/admin/catalogue");
    const titre = await panne();
    bienFormee();
    expect(document.querySelector('[data-slot="sidebar"]')).toBeNull();
    expect(document.querySelector("main")?.id).toBe("contenu");
    expect(document.activeElement).toBe(titre);
    expect(dit()).toBe("");
  });

  test("Réessayer rouvre la même page, une fois le serveur revenu", async () => {
    serveur.me = 500;
    const { panne, router, view } = ouvrir("/admin/catalogue");
    await panne();
    const lu = serveur.meLu;
    fireEvent.click(reessayer());
    await waitFor(() =>
      expect(dit()).toBe("La page n'a toujours pas pu s'afficher."),
    );
    expect(serveur.meLu).toBeGreaterThan(lu);

    serveur.me = 200;
    fireEvent.click(reessayer());
    const titre = await view.findByRole(
      "heading",
      { level: 1, name: "Catalogue" },
      { timeout: 3000 },
    );
    expect(router.state.location.pathname).toBe("/admin/catalogue");
    // Le bouton est parti avec l'écran de panne : le focus va au titre de la page rouverte.
    await waitFor(() => expect(document.activeElement).toBe(titre));
  });

  test("Retour à l'accueil en sort aussi", async () => {
    serveur.me = 500;
    const { panne, router } = ouvrir("/admin/catalogue");
    await panne();
    serveur.me = 200;
    fireEvent.click(accueil());
    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    await waitFor(() =>
      expect(document.querySelector("h1")?.textContent).toContain("Maya"),
    );
  });

  test("même quand la page en panne est déjà l'accueil", async () => {
    serveur.me = 500;
    const { panne } = ouvrir("/");
    await panne();
    serveur.me = 200;
    fireEvent.click(accueil());
    await waitFor(
      () => expect(document.querySelector("h1")?.textContent).toContain("Maya"),
      { timeout: 3000 },
    );
  });

  test("Retour à l'accueil sans succès dit que la page ne s'affiche toujours pas", async () => {
    serveur.me = 500;
    const { panne, router } = ouvrir("/bots");
    await panne();
    expect(dit()).toBe("");
    fireEvent.click(accueil());
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/");
      expect(dit()).toBe("La page n'a toujours pas pu s'afficher.");
    });
  });

  test("l'échec ne se dit qu'une fois l'essai fini, jamais quand il réussit", async () => {
    for (const { bouton, depuis, me } of [
      { bouton: accueil, depuis: "/bots", me: 200 },
      { bouton: accueil, depuis: "/", me: 200 },
      { bouton: reessayer, depuis: "/bots", me: 200 },
      { bouton: accueil, depuis: "/bots", me: 500 },
      { bouton: reessayer, depuis: "/bots", me: 500 },
    ]) {
      serveur.me = 500;
      const { panne } = ouvrir(depuis);
      await panne();
      const dits: string[] = [];
      const noter = () => {
        const texte = dit();
        if (texte && texte !== dits.at(-1)) dits.push(texte);
      };
      const suivi = new MutationObserver(noter);
      suivi.observe(document.body, {
        childList: true,
        characterData: true,
        subtree: true,
      });
      serveur.me = me;
      serveur.lent = 300;
      const lu = serveur.meLu;
      fireEvent.click(bouton());
      if (me === 200)
        await waitFor(
          () =>
            expect(
              document.querySelector('[data-slot="sidebar"]'),
            ).not.toBeNull(),
          { timeout: 4000 },
        );
      else
        await waitFor(
          () => expect(dit()).toBe("La page n'a toujours pas pu s'afficher."),
          { timeout: 4000 },
        );
      noter();
      suivi.disconnect();
      expect(serveur.meLu).toBeGreaterThan(lu);
      expect(dits).toEqual([
        "Nouvel essai en cours…",
        ...(me === 200 ? [] : ["La page n'a toujours pas pu s'afficher."]),
      ]);
      serveur.lent = 0;
      cleanup();
    }
  }, 25_000);

  test("la page rétablie a le focus, par l'un ou l'autre bouton, même lente à revenir", async () => {
    for (const bouton of [reessayer, accueil]) {
      serveur.me = 500;
      const { panne } = ouvrir("/");
      const titre = await panne();
      await waitFor(() => expect(document.activeElement).toBe(titre));
      serveur.me = 200;
      serveur.lent = 300;
      act(() => bouton().focus());
      fireEvent.click(bouton());
      await waitFor(
        () => {
          expect(document.querySelector("[data-page-en-panne]")).toBeNull();
          const cible = screenTarget(document);
          expect(cible).not.toBeNull();
          expect(
            document.querySelector('[data-slot="sidebar"]'),
          ).not.toBeNull();
          expect(document.activeElement).toBe(cible);
        },
        { timeout: 4000 },
      );
      serveur.lent = 0;
      cleanup();
    }
  }, 15_000);

  test("en anglais, il parle anglais", async () => {
    setLocale("en");
    serveur.me = 500;
    const { view } = ouvrir("/bots");
    await view.findByRole("heading", {
      level: 1,
      name: "This page couldn't be displayed",
    });
    expect(view.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(view.getByRole("link", { name: "Back to home" })).toBeTruthy();
  });
});

describe("une page qui casse seule", () => {
  test("la barre de gauche reste, et l'écran prend la place du contenu", async () => {
    serveur.agents = { casse: SECRET };
    const { panne } = ouvrir("/bots");
    const titre = await panne();
    bienFormee();
    expect(document.querySelector('[data-slot="sidebar"]')).not.toBeNull();
    expect(titre.closest("main")?.dataset.slot).toBe("sidebar-inset");
  });

  test("une lecture faite avant d'ouvrir la page casse au même endroit, et se relit", async () => {
    // Aucune page du cadre ne laisse aujourd'hui casser cette lecture : celle-ci la lui ajoute.
    let casse = true;
    const options = Routines.options as { beforeLoad?: () => void };
    options.beforeLoad = () => {
      if (casse) throw new Error(SECRET);
    };
    try {
      const { panne, view } = ouvrir("/routines");
      const titre = await panne();
      bienFormee();
      expect(titre.closest("main")?.dataset.slot).toBe("sidebar-inset");
      casse = false;
      fireEvent.click(reessayer());
      await view.findByRole(
        "heading",
        { level: 1, name: "Tâches programmées" },
        { timeout: 3000 },
      );
    } finally {
      delete options.beforeLoad;
    }
  });

  test("l'adresse d'un collègue IA garde son propre écran", async () => {
    const { view } = ouvrir("/bots/d/conversation");
    await view.findByText(/Impossible de retrouver votre sujet en cours/);
    expect(document.querySelector("[data-page-en-panne]")).toBeNull();
  });

  test("Réessayer relit la donnée qui la faisait casser, au lieu de la reprendre du cache", async () => {
    serveur.agents = { casse: SECRET };
    const { panne, view } = ouvrir("/bots");
    await panne();
    serveur.agents = [];
    fireEvent.click(reessayer());
    await view.findByRole(
      "heading",
      { level: 1, name: "Collègues IA" },
      { timeout: 3000 },
    );
    expect(document.querySelector("[data-page-en-panne]")).toBeNull();
  });

  test("Retour à l'accueil attend la donnée fautive que la barre de gauche lit aussi", async () => {
    serveur.agents = { casse: SECRET };
    const { panne, router } = ouvrir("/bots");
    await panne();
    serveur.agents = [];
    serveur.lent = 200;
    fireEvent.click(accueil());
    await waitFor(
      () => {
        expect(router.state.location.pathname).toBe("/");
        expect(document.querySelector("h1")?.textContent).toContain("Maya");
      },
      { timeout: 4000 },
    );
    expect(document.querySelector("[data-page-en-panne]")).toBeNull();
  });
});

describe("sans session", () => {
  test("un 401 mène à la connexion, jamais à l'écran de panne", async () => {
    serveur.me = 401;
    const { router } = ouvrir("/bots");
    await waitFor(() => expect(router.state.location.pathname).toBe("/sign"));
    expect(document.querySelector("[data-page-en-panne]")).toBeNull();
  });

  test("une session finie pendant la panne aussi, au premier essai", async () => {
    serveur.me = 500;
    const { panne, router } = ouvrir("/bots");
    await panne();
    serveur.me = 401;
    fireEvent.click(reessayer());
    await waitFor(() => expect(router.state.location.pathname).toBe("/sign"));
    await waitFor(() =>
      expect(document.querySelector("[data-page-en-panne]")).toBeNull(),
    );
  });
});

test("hors ligne, l'écran le dit et aucun essai ne part", async () => {
  serveur.me = 500;
  const { panne, queryClient } = ouvrir("/bots");
  await panne();
  act(() => reseau(false));
  expect(dit()).toBe("Vous êtes hors ligne. Réessayez au retour du réseau.");
  expect(reessayer().getAttribute("aria-disabled")).toBe("true");
  const lu = serveur.meLu;
  fireEvent.click(reessayer());
  await settleReactWork();
  expect(serveur.meLu).toBe(lu);
  // L'accueil s'ouvre comme par un lien ordinaire, sans vider ce qu'il peut encore montrer.
  queryClient.setQueryData(["garde"], "encore là");
  fireEvent.click(accueil());
  await settleReactWork();
  expect(queryClient.getQueryData<string>(["garde"])).toBe("encore là");
  act(() => reseau(true));
  expect(dit()).toBe("");
  expect(reessayer().getAttribute("aria-disabled")).toBe("false");
});

describe("un essai", () => {
  /** Un routeur qui ne rend la main que quand le test le décide. */
  function routeurLent() {
    let finir = () => {};
    const fin = new Promise<void>((resolve) => {
      finir = resolve;
    });
    const compte = { invalidate: 0 };
    const router = {
      state: { location: { href: "/bots?x=1", pathname: "/bots" } },
      invalidate: () => {
        compte.invalidate++;
        return fin;
      },
    };
    return { compte, finir, router: router as never };
  }

  test("un second appui pendant l'essai ne lance rien de plus", async () => {
    const { compte, finir, router } = routeurLent();
    const client = new QueryClient();
    const premier = reessayerPage(router, client);
    await reessayerPage(router, client);
    await waitFor(() => expect(compte.invalidate).toBe(1));
    expect(essaiDe(router)?.fin).toBeNull();
    finir();
    await premier;
    expect(essaiDe(router)?.fin).toBeNumber();
    expect(compte.invalidate).toBe(1);
    await reessayerPage(router, client);
    expect(compte.invalidate).toBe(2);
  });

  test("il garde ce que l'application ne garde que là, et relit le reste", async () => {
    const { finir, router } = routeurLent();
    finir();
    const client = new QueryClient({ defaultOptions: { queries: { gcTime } } });
    clients.push(client);
    client.setQueryDefaults(["appel"], { gcTime: Number.POSITIVE_INFINITY });
    client.setQueryData(["appel"], "pas encore enregistré");
    client.setQueryData(["page"], "à relire");
    await reessayerPage(router, client);
    expect(client.getQueryData<string>(["appel"])).toBe(
      "pas encore enregistré",
    );
    expect(client.getQueryData(["page"])).toBeUndefined();
  });

  test("ce que le cadre affiche encore est relu sur place, sans être vidé", async () => {
    const { compte, finir, router } = routeurLent();
    finir();
    const client = new QueryClient({ defaultOptions: { queries: { gcTime } } });
    clients.push(client);
    let lectures = 0;
    const vus: unknown[] = [];
    const observer = new QueryObserver(client, {
      queryKey: ["barre"],
      queryFn: async () => ++lectures,
      staleTime: Number.POSITIVE_INFINITY,
      initialData: 0,
    });
    const arreter = observer.subscribe(() => {
      vus.push(client.getQueryData(["barre"]));
    });
    await reessayerPage(router, client);
    arreter();
    expect(client.getQueryData<number>(["barre"])).toBe(1);
    expect(vus).not.toContain(undefined);
    expect(compte.invalidate).toBe(1);
  });

  test("il n'a échoué que pour la page qu'il rouvrait", async () => {
    const { finir, router } = routeurLent();
    finir();
    await reessayerPage(router, new QueryClient());
    expect(essaiDe(router)?.fin).toBeNumber();
    (router as { state: { location: { href: string } } }).state.location.href =
      "/routines";
    expect(essaiDe(router)).toBeNull();
  });
});

describe("un morceau de l'interface manque, d'ordinaire après une mise à jour (#2068)", () => {
  const MORCEAU =
    "Failed to fetch dynamically imported module: http://localhost/assets/a.js";

  test("l'écran dit de recharger, ne recharge jamais seul, et son bouton recharge la page entière", async () => {
    const options = Routines.options as { beforeLoad?: () => void };
    let ouvertures = 0;
    options.beforeLoad = () => {
      ouvertures++;
      throw new TypeError(MORCEAU);
    };
    const recharge = spyOn(window.location, "reload").mockImplementation(
      () => {},
    );
    try {
      const { panne, view } = ouvrir("/routines");
      await panne();
      bienFormee();
      view.getByText(/L'interface a sans doute été mise à jour/);
      expect(document.body.textContent).not.toContain("assets/a.js");
      expect(reessayer()).toBeUndefined();
      await settleReactWork();
      expect(recharge).not.toHaveBeenCalled();

      const avant = ouvertures;
      const bouton = view.getByRole("button", { name: "Recharger la page" });
      fireEvent.click(bouton);
      await settleReactWork();
      expect(recharge).toHaveBeenCalledTimes(1);
      // Rouvrir l'écran n'y ferait rien. La personne peut aussi refuser de quitter la page : le
      // bouton reste prêt.
      expect(ouvertures).toBe(avant);
      expect(bouton.getAttribute("aria-disabled")).toBe("false");
      expect(dit()).toBe("");

      act(() => reseau(false));
      fireEvent.click(bouton);
      expect(recharge).toHaveBeenCalledTimes(1);
    } finally {
      recharge.mockRestore();
      delete options.beforeLoad;
    }
  });

  test("il se reconnaît aux mots de chaque navigateur, et à eux seuls", () => {
    for (const message of [
      MORCEAU,
      "error loading dynamically imported module: http://x/a.js",
      "Importing a module script failed.",
      "'text/html' is not a valid JavaScript MIME type.",
      "Unable to preload CSS for /assets/a.css",
    ])
      expect(morceauManquant(new TypeError(message))).toBe(true);
    for (const autre of [
      new TypeError("Failed to fetch"),
      new Error(SECRET),
      MORCEAU,
      undefined,
    ])
      expect(morceauManquant(autre)).toBe(false);
  });
});
