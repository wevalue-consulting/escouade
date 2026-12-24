// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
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
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type BotLook, BotLookProvider } from "@/components/agents/bot-look";
import { AppSidebar } from "@/components/app-sidebar/app-sidebar";
import { SidebarShell } from "@/components/layout/sidebar-shell";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setLocale } from "@/lib/i18n";
import {
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_WIDTH_STORAGE_PREFIX,
} from "@/lib/sidebar";
import { Route as ChannelNewRoute } from "@/routes/_authed/_app/channel/new";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#2193) : « Nouveau message » et sa barre de gauche, pour qui ne voit pas l'écran ou n'a pas de
 * souris. L'écran a un titre, ses champs ont un libellé écrit et relié, le champ « À : » montre qu'il a le
 * focus, la largeur de la barre se règle au clavier, et le bouton du compte est du HTML valide.
 *
 * La vraie page et la vraie barre, en français ; seul le réseau est simulé.
 */
const greffe = {
  id: "greffe",
  name: "Greffe",
  title: "Secrétariat du conseil",
  roleDescription: "Prépare les actes.",
  avatarSeed: "tete-02",
  visibility: "private",
  endpoint: null,
  builtIn: true,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: true,
  mine: true,
} as AgentProfile;
const LARGEUR = `${SIDEBAR_WIDTH_STORAGE_PREFIX}app`;

class SansReseau extends EventTarget {
  static readonly OPEN = 1;
  readyState = 0;
  close() {}
  send() {}
}
const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;
let client: QueryClient;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setLocale("fr");
  globalThis.WebSocket = SansReseau as unknown as typeof WebSocket;
  globalThis.fetch = Object.assign(
    async () => Response.json({ error: "non servi" }, { status: 404 }),
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  client.clear();
  window.localStorage.clear();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalWebSocket;
  setLocale("en");
  GlobalRegistrator.unregister();
});

async function dessiner(adresse = "/channel/new", allure: BotLook = "orb") {
  client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  client.setQueryData(agentKeys.list(false), [greffe]);
  client.setQueryData(deploymentKeys.capabilities(), { edition: "team" });
  client.setQueryData(authKeys.currentUser(), {
    id: "moi",
    name: "Maya Chen",
    email: "moi@exemple.test",
    role: "user",
    onboarding: null,
  });
  const racine = createRootRoute({ component: Outlet });
  const authed = createRoute({
    id: "/_authed",
    getParentRoute: () => racine,
    component: Outlet,
  });
  const app = createRoute({
    id: "/_app",
    getParentRoute: () => authed,
    component: () => (
      <SidebarShell name="app" width="340px">
        <AppSidebar />
        <main>
          <Outlet />
        </main>
      </SidebarShell>
    ),
  });
  const nouvelle = ChannelNewRoute.update({
    id: "/channel/new",
    path: "/channel/new",
    getParentRoute: () => app,
  } as Parameters<typeof ChannelNewRoute.update>[0]);
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [adresse] }),
    routeTree: racine.addChildren([
      authed.addChildren([app.addChildren([nouvelle])]),
    ]),
  });
  const vue = render(
    <QueryClientProvider client={client}>
      <CopilotKitProvider enableInspector={false} runtimeUrl="/api/copilotkit">
        <BotLookProvider value={allure}>
          <RouterProvider router={router as never} />
        </BotLookProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  const ecran = within(await vue.findByRole("main", { hidden: true }));
  await ecran.findByText("À :");
  return { vue, ecran, personne: userEvent.setup({ document }) };
}

/** Les titres qu'un lecteur d'écran trouve : ceux que rien ne cache. */
const titres = (ecran: Awaited<ReturnType<typeof dessiner>>["ecran"]) =>
  ecran
    .queryAllByRole("heading", { level: 1 })
    .map((titre) => titre.textContent);

test("l'écran a un seul titre : le sien, puis celui du collègue IA choisi", async () => {
  const { vue, ecran } = await dessiner();
  // La liste ouverte à l'arrivée ne cache pas le titre.
  await vue.findByRole("listbox");
  expect(titres(ecran)).toEqual(["Nouveau message"]);
  cleanup();
  const choisi = await dessiner("/channel/new?agent=greffe");
  await waitFor(() => expect(titres(choisi.ecran)).toEqual(["Greffe"]));
  cleanup();
  // Une présentation qui n'est pas dessinée ne laisse pas l'écran sans titre.
  const sansTete = await dessiner("/channel/new?agent=greffe", "face");
  expect(titres(sansTete.ecran)).toEqual(["Nouveau message"]);
});

test("« À : » nomme son champ, liste ouverte ou non, et le champ montre son focus", async () => {
  const { vue, ecran, personne } = await dessiner();
  const nomme = () => {
    const champ = ecran.getByRole<HTMLInputElement>("combobox", {
      name: "À :",
    });
    const [libelle] = champ.labels ?? [];
    // Un navigateur ne lit pas un libellé caché, même relié.
    expect(libelle?.closest('[aria-hidden="true"]')).toBe(null);
    return champ;
  };
  // À l'arrivée, la liste est ouverte et le reste de l'écran caché aux lecteurs d'écran.
  await vue.findByRole("listbox");
  expect(nomme().getAttribute("aria-expanded")).toBe("true");
  const cadre =
    nomme().closest('[data-slot="combobox-chips"]')?.className ?? "";
  expect(cadre).toMatch(/focus-within:ring-[1-9]/);
  expect(cadre).toContain("focus-within:ring-ring");
  await personne.type(nomme(), "gre");
  nomme();
  await personne.keyboard("{Escape}");
  await waitFor(() =>
    expect(nomme().getAttribute("aria-expanded")).toBe("false"),
  );
});

test("le libellé de la recherche reste écrit pendant la saisie", async () => {
  const { vue, personne } = await dessiner();
  const champ = vue.getByRole("searchbox", {
    hidden: true,
  }) as HTMLInputElement;
  await personne.type(champ, "greffe");
  expect(champ.value).toBe("greffe");
  const [libelle] = champ.labels ?? [];
  expect(libelle?.textContent).toBe("Rechercher");
  // Le nom lu commence par le libellé écrit.
  expect(champ.getAttribute("aria-label")).toStartWith("Rechercher ");
});

test("la largeur de la barre se règle au clavier, entre ses bornes, et reste au rechargement", async () => {
  const { vue, personne } = await dessiner();
  const bord = () =>
    vue.getByRole("separator", {
      hidden: true,
      name: "Largeur de la barre latérale",
    });
  const largeur = () => Number(bord().getAttribute("aria-valuenow"));
  const cadre = () =>
    vue.container
      .querySelector<HTMLElement>('[data-slot="sidebar-wrapper"]')
      ?.style.getPropertyValue("--sidebar-width");
  expect(bord().tabIndex).toBe(0);
  expect(largeur()).toBe(340);
  act(() => bord().focus());
  await personne.keyboard("{ArrowRight}");
  expect(largeur()).toBe(356);
  expect(cadre()).toBe("356px");
  expect(window.localStorage.getItem(LARGEUR)).toBe("356");
  await personne.keyboard("{ArrowLeft}{ArrowLeft}");
  expect(largeur()).toBe(324);
  await personne.keyboard("{End}{ArrowRight}");
  expect(largeur()).toBe(SIDEBAR_MAX_WIDTH);
  await personne.keyboard("{Home}{ArrowLeft}");
  expect(largeur()).toBe(SIDEBAR_MIN_WIDTH);
  expect(bord().getAttribute("aria-valuemin")).toBe(String(SIDEBAR_MIN_WIDTH));
  // Une flèche avec Ctrl, ⌘ ou Alt est un raccourci du navigateur ou du système.
  await personne.keyboard("{Alt>}{ArrowRight}{/Alt}");
  expect(largeur()).toBe(SIDEBAR_MIN_WIDTH);

  // Entrée masque la barre ; son bord, replié, n'est plus qu'un bouton pour la souris.
  await personne.keyboard("{Enter}");
  expect(vue.queryByRole("separator", { hidden: true, name: /Largeur/ })).toBe(
    null,
  );
  const replie = vue.container.querySelector<HTMLElement>(
    '[data-slot="sidebar-rail"]',
  );
  expect(replie?.tabIndex).toBe(-1);
  expect(replie?.getAttribute("aria-label")).toBe(
    "Afficher ou masquer la barre latérale",
  );
  await personne.keyboard("{Enter}");
  expect(largeur()).toBe(SIDEBAR_MIN_WIDTH);
  cleanup();
  await dessiner();
  expect(window.localStorage.getItem(LARGEUR)).toBe(String(SIDEBAR_MIN_WIDTH));
});

test("élargie, la barre se rétrécit : le nom du compte, long ou court, ne la retient pas", async () => {
  // Sans mise en page ici : le nom demande 312 pixels, les libellés de la barre 230.
  const style = document.createElement("style");
  style.textContent = ".flex-1 { flex-grow: 1; }";
  document.head.append(style);
  const avant = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "scrollWidth",
  );
  Object.defineProperty(Element.prototype, "scrollWidth", {
    configurable: true,
    get(this: HTMLElement) {
      if (!this.closest('[data-sidebar="menu-button"]')) return 0;
      return this.classList.contains("flex-1") ? 312 : 115;
    },
  });
  try {
    const { vue, personne } = await dessiner();
    const bord = vue.getByRole("separator", {
      hidden: true,
      name: "Largeur de la barre latérale",
    });
    act(() => bord.focus());
    await personne.keyboard("{ArrowLeft}");
    expect(bord.getAttribute("aria-valuenow")).toBe("324");
    await personne.keyboard("{Home}");
    // Deux enfants de 115 pixels, et un pixel d'arrondi chacun : l'icône et le libellé d'une ligne de navigation.
    expect(bord.getAttribute("aria-valuenow")).toBe("232");
    expect(bord.getAttribute("aria-valuemin")).toBe("232");
  } finally {
    if (avant) Object.defineProperty(Element.prototype, "scrollWidth", avant);
    else Reflect.deleteProperty(Element.prototype, "scrollWidth");
    style.remove();
  }
});

test("aucun bouton de l'écran ne contient de bloc interdit : le bouton du compte aussi", async () => {
  const { vue } = await dessiner();
  const compte = vue.getByRole("button", { hidden: true, name: /Maya Chen/ });
  expect(compte.textContent).toContain("MC");
  const fautes = [...vue.container.querySelectorAll("button div, button p")];
  expect(fautes.map((element) => element.outerHTML)).toEqual([]);
});
