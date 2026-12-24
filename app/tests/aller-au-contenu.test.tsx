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
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AuthenticatedUser } from "@/lib/auth/queries";
import { SCREEN_ID, screenTarget } from "@/lib/screen-focus";
import { queryClient } from "@/query-client";
import { routeTree } from "@/routeTree.gen";
import { SKINS } from "@/skins/registry";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#1999) : les zones de la page (RGAA 12.6 et 12.7). Sur chaque écran, « Aller au contenu »
 * est le premier arrêt de Tab et mène au contenu, sans navigation ; un `<main>` et un seul ; les
 * liens de la barre de gauche sont dans une zone de navigation nommée.
 *
 * Les écrans sont les vrais, pris à l'arbre de routes de l'application. Le serveur ne répond qu'à ce
 * qui décide de l'écran ; le reste est refusé, et l'écran montre alors son erreur dans son cadre.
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

const maya: AuthenticatedUser = {
  id: "maya",
  name: "Maya Chen",
  email: "maya@example.com",
  role: "admin",
  onboarding: null,
};
const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;
const NativeResponse = globalThis.Response;
const wide = 1280;
let user: AuthenticatedUser | null = maya;

function serve(path: string): Response {
  const json = (body: unknown, status = 200) =>
    new NativeResponse(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  if (path === "/api/me")
    return user ? json({ user }) : json({ error: "signed out" }, 401);
  if (path === "/api/capabilities")
    return json({
      edition: "team",
      generativeUi: false,
      localEvaluation: false,
      authProviders: ["proconnect"],
    });
  if (path === "/api/copilotkit/info") return json({ agents: {} });
  if (path === "/api/agents") return json({ agents: [] });
  if (path === "/api/channels/colleagues") return json({ colleagues: [] });
  if (path === "/api/channels") return json({ channels: [], nextCursor: null });
  return json({ error: "not served" }, 404);
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.WebSocket = OfflineWebSocket as unknown as typeof WebSocket;
});
beforeEach(() => {
  user = maya;
  queryClient.clear();
  window.innerWidth = wide;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) =>
      serve(
        new URL(
          input instanceof Request ? input.url : String(input),
          "http://localhost/",
        ).pathname,
      ),
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(async () => {
  cleanup();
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

/** L'application à cette adresse, son écran dessiné. */
async function open(path: string) {
  const router = createRouter({
    routeTree,
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider context={{ queryClient }} router={router} />
    </QueryClientProvider>,
  );
  await waitFor(() => {
    if (router.state.status !== "idle" || !document.querySelector("h1"))
      throw new Error(`${path} not drawn`);
  });
  await settleReactWork();
  return { router, view, person: userEvent.setup({ document }) };
}

function onlyMain(): HTMLElement {
  const mains = document.querySelectorAll<HTMLElement>("main, [role=main]");
  expect(mains.length).toBe(1);
  return mains[0] as HTMLElement;
}

const SCREENS: [name: string, path: string, who: AuthenticatedUser | null][] = [
  ["l'application", "/bots", maya],
  ["les paramètres", "/settings", maya],
  ["l'administration", "/admin", maya],
  ["la connexion", "/sign", null],
  [
    "la première connexion",
    "/onboarding",
    { ...maya, onboarding: { step: 0, completedAt: null } },
  ],
  ["« Découvrir »", "/decouvrir", maya],
  ["la connexion demandée par un collègue IA", "/sign-in/demande", maya],
  ["une adresse inconnue", "/nulle-part", maya],
  ["une adresse inconnue de l'administration", "/admin/nulle-part", maya],
];

describe("« Aller au contenu », premier arrêt de Tab de chaque écran (#1999)", () => {
  test.each(SCREENS)("%s", async (_name, path, who) => {
    user = who;
    const { router, person } = await open(path);
    const main = onlyMain();

    await person.tab();
    const link = document.activeElement as HTMLAnchorElement;
    expect(link.tagName).toBe("A");
    expect(link.textContent).toBe("Skip to content");
    // L'adresse du lien est vraie : le `<main>` de l'écran.
    expect(link.getAttribute("href")).toBe(`#${SCREEN_ID}`);
    expect(document.getElementById(SCREEN_ID)).toBe(main);

    const before = { href: router.state.location.href, page: location.href };
    const entries = [router.history.length, window.history.length];
    await person.keyboard("{Enter}");
    // Là où va le focus à un changement d'écran : son titre, ou à défaut le `<main>`.
    const target = screenTarget(document);
    expect(target !== null && main.contains(target)).toBe(true);
    expect(document.activeElement).toBe(target);
    // Ni navigation, ni entrée d'historique.
    expect({
      href: router.state.location.href,
      page: location.href,
    }).toEqual(before);
    expect([router.history.length, window.history.length]).toEqual(entries);

    // Tab suivant est dans le contenu, quand l'écran a un contrôle.
    await person.tab();
    if (main.querySelector("a[href], button:not(:disabled)"))
      expect(main.contains(document.activeElement)).toBe(true);
  });

  test("un clic avec Ctrl, ⌘, Maj ou Alt reste au navigateur", async () => {
    await open("/bots");
    const link = document.querySelector<HTMLElement>('[data-slot="skip-link"]');
    if (!link) throw new Error("no skip link");
    // Au-dessus de la page, pour que rien ne suive le lien pour de bon.
    let left: boolean[] = [];
    const watch = (event: Event) => {
      left.push(event.defaultPrevented);
      event.preventDefault();
    };
    window.addEventListener("click", watch);
    for (const key of ["ctrlKey", "metaKey", "shiftKey", "altKey"])
      link.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          [key]: true,
        }),
      );
    expect(left).toEqual([false, false, false, false]);
    left = [];
    link.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
    expect(left).toEqual([true]);
    window.removeEventListener("click", watch);
  });

  test("une page déjà descendue remonte à son titre", async () => {
    const { person } = await open("/bots");
    const title = onlyMain().querySelector<HTMLElement>("h1") as HTMLElement;
    const asked: unknown[] = [];
    title.scrollIntoView = (options) => void asked.push(options);
    await person.tab();
    await person.keyboard("{Enter}");
    expect(asked).toEqual([{ block: "nearest" }]);
  });
});

describe("la barre de gauche est une zone de navigation nommée (#1999)", () => {
  test.each([
    ["l'application", "/bots", "Main navigation"],
    ["les paramètres", "/settings", "Settings"],
    ["l'administration", "/admin", "Admin"],
  ])("%s", async (_name, path, name) => {
    const { view } = await open(path);
    const bar = document.querySelector('[data-slot="sidebar"]') as HTMLElement;
    const nav = view.getByRole("navigation", { name });
    expect(bar.contains(nav)).toBe(true);
    const links = [...bar.querySelectorAll("a[href]")];
    expect(links.length).toBeGreaterThan(3);
    expect(links.filter((link) => !nav.contains(link))).toEqual([]);
    // Plusieurs zones de navigation : chacune a son nom.
    const names = [...document.querySelectorAll("nav")].map((each) =>
      each.getAttribute("aria-label"),
    );
    expect(names.every(Boolean)).toBe(true);
    expect(new Set(names).size).toBe(names.length);
  });

  test("sur un petit écran, le volet ouvert aussi", async () => {
    window.innerWidth = 390;
    const { view, person } = await open("/bots");
    expect(document.querySelector('[data-slot="sidebar"]')).toBeNull();
    await person.click(view.getByRole("button", { name: /sidebar/i }));
    const sheet = await view.findByRole("dialog");
    const nav = within(sheet).getByRole("navigation", {
      name: "Main navigation",
    });
    const links = [...sheet.querySelectorAll("a[href]")];
    expect(links.length).toBeGreaterThan(3);
    expect(links.every((link) => nav.contains(link))).toBe(true);
  });
});

describe("les habillages gardés dans le code, et la coquille d'attente (#1999)", () => {
  test.each(["opendots", "openduet", "openmuse"] as const)(
    "%s : un seul contenu principal, que le lien trouve",
    async (id) => {
      // Aucun réglage n'offre plus cet habillage (#182) : son cadre est mis à la place du nôtre.
      const shipped = SKINS.openbot.Frame;
      SKINS.openbot.Frame = SKINS[id].Frame;
      try {
        const { person } = await open("/bots");
        const main = onlyMain();
        expect(main.id).toBe(SCREEN_ID);
        await person.tab();
        await person.keyboard("{Enter}");
        expect(document.activeElement).toBe(main.querySelector("h1"));
      } finally {
        cleanup();
        SKINS.openbot.Frame = shipped;
      }
    },
  );

  test.each([
    ["dans le cadre de l'application", "/bots"],
    ["sans barre, à la première connexion", "/onboarding"],
  ])("tant que le compte se charge, %s", async (_name, path) => {
    // `/api/me` ne répond pas.
    globalThis.fetch = Object.assign(() => new Promise<Response>(() => {}), {
      preconnect: originalFetch.preconnect,
    });
    const router = createRouter({
      routeTree,
      context: { queryClient },
      history: createMemoryHistory({ initialEntries: [path] }),
    });
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider context={{ queryClient }} router={router} />
      </QueryClientProvider>,
    );
    await waitFor(
      () => {
        if (!document.querySelector("[data-pending-shell]"))
          throw new Error("no pending shell");
      },
      { timeout: 3000 },
    );
    expect(onlyMain().id).toBe(SCREEN_ID);
    // Une barre sans lien n'est pas une zone de navigation.
    expect(document.querySelector("nav")).toBeNull();
  });
});
