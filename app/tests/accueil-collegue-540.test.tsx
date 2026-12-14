// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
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
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BotLookProvider } from "@/components/agents/bot-look";
import {
  AMORCES_MONTREES,
  amorcesDuCollegue,
} from "@/components/starter-tour/amorces";
import type { Accueil } from "@/lib/accueil/queries";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setLocale } from "@/lib/i18n";
import { Route as ChannelNewRoute } from "@/routes/_authed/_app/channel/new";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#540, F3) : l'accueil d'une conversation neuve avec un collègue IA. Sa tête (96 px), son
 * nom, ce qu'il fait, et les amorces que le serveur a retenues pour lui et pour la personne
 * (`GET /api/accueil`), sans celles que la visite de départ montre déjà au-dessus de la saisie. Un
 * clic envoie l'amorce, comme si elle avait été écrite. Rien n'est inventé : sans amorce retenue
 * pour lui, l'accueil s'arrête à sa présentation.
 *
 * La vraie page `/channel/new`, en français ; seul `fetch` est simulé, comme le serveur y répond.
 */

const GREFFE = "greffe";
const AUTRE = "subventions";

const amorce = (agentId: string, title: string, message: string) => ({
  agentId,
  title,
  message,
});
/** Les deux premières du greffe sont aussi dans la visite de départ, avec une d'un autre collègue. */
const VISITE = [
  amorce(GREFFE, "Lire le registre", "Lisez le registre des délibérations."),
  amorce(AUTRE, "Lire le tableau", "Lisez le tableau des subventions."),
  amorce(GREFFE, "Résumer un texte", "Résumez un texte collé."),
];
const PROPRES = [
  amorce(GREFFE, "Préparer un extrait", "Préparez l'extrait du 3 mars."),
  amorce(GREFFE, "Lister les échéances", "Listez les échéances du mois."),
  amorce(GREFFE, "Vérifier un quorum", "Vérifiez le quorum de jeudi."),
  amorce(GREFFE, "Relire un arrêté", "Relisez l'arrêté sur le marché."),
  amorce(GREFFE, "Classer les pièces", "Classez les pièces du dossier."),
];

function accueil(overrides: Partial<Accueil> = {}): Accueil {
  return {
    collegues: [
      {
        id: GREFFE,
        name: "Greffe",
        roleDescription: "Prépare les actes.",
        avatarSeed: "tete-02",
      },
      {
        id: AUTRE,
        name: "Subventions",
        roleDescription: "Suit les dossiers.",
        avatarSeed: "tete-04",
      },
    ],
    cible: GREFFE,
    propositions: VISITE,
    retenues: [VISITE[0], VISITE[2], ...PROPRES, VISITE[1]].filter(
      (one): one is (typeof VISITE)[number] => one !== undefined,
    ),
    generales: false,
    depart: [GREFFE, AUTRE],
    ...overrides,
  };
}

describe("les amorces d'un collègue IA", () => {
  test("les siennes, sans celles que la visite montre déjà, quatre au plus", () => {
    expect(amorcesDuCollegue(accueil(), GREFFE, VISITE)).toEqual(
      PROPRES.slice(0, AMORCES_MONTREES),
    );
    expect(AMORCES_MONTREES).toBe(4);
  });

  test("la visite finie, les siennes depuis la première", () => {
    expect(amorcesDuCollegue(accueil(), GREFFE, [])).toEqual([
      VISITE[0],
      VISITE[2],
      PROPRES[0],
      PROPRES[1],
    ]);
  });

  test("rien pour les tâches générales, ni pour un collègue sans amorce retenue", () => {
    expect(amorcesDuCollegue(accueil({ generales: true }), GREFFE, [])).toEqual(
      [],
    );
    expect(amorcesDuCollegue(accueil(), "inconnu", [])).toEqual([]);
  });
});

const greffe: AgentProfile = {
  id: GREFFE,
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
};

/** Un second collègue IA, pour former un groupe. */
const subventions: AgentProfile = {
  ...greffe,
  id: AUTRE,
  name: "Subventions",
  title: "Dossiers de subvention",
  roleDescription: "Suit les dossiers.",
  avatarSeed: "tete-04",
};

let servi: Accueil = accueil();
/** Combien de fois la page a lu `/api/accueil`. */
let accueilLus = 0;
/** Les préférences de la personne, telles que le serveur les garde. */
let preferences: Record<string, unknown> = {};
let routes: { text?: string; agentId?: string }[] = [];
let creations: { agentIds?: string[] }[] = [];

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setLocale("fr");
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");
      if (url.pathname === "/api/me")
        return Response.json({
          user: { id: "moi", email: "moi@exemple.test", role: "user" },
        });
      if (url.pathname === "/api/settings/preferences")
        return Response.json({ preferences });
      if (url.pathname === "/api/accueil") {
        accueilLus += 1;
        return Response.json({ accueil: servi });
      }
      if (url.pathname === "/api/agents")
        return Response.json({ agents: [greffe, subventions] });
      if (url.pathname === `/api/agents/${GREFFE}`)
        return Response.json({ agent: greffe });
      if (url.pathname === `/api/agents/${AUTRE}`)
        return Response.json({ agent: subventions });
      if (url.pathname === "/api/route" && method === "POST") {
        routes.push(JSON.parse(String(init?.body)));
        return Response.json({ agentId: GREFFE, reason: "choisi" });
      }
      // La conversation se crée : la réponse n'arrive pas, la page reste sur l'envoi.
      if (url.pathname === "/api/channels" && method === "POST") {
        creations.push(JSON.parse(String(init?.body)));
        return new Promise<Response>(() => {});
      }
      if (url.pathname === "/api/channels")
        return Response.json({ channels: [], nextCursor: null });
      return Response.json({ error: "non servi" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  servi = accueil();
  accueilLus = 0;
  preferences = {};
  routes = [];
  creations = [];
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  setLocale("en");
  GlobalRegistrator.unregister();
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
  component: Outlet,
});
type Cablage = Parameters<typeof ChannelNewRoute.update>[0] & {
  id: string;
  path: string;
  getParentRoute: () => typeof app;
};
const nouvelle = ChannelNewRoute.update({
  id: "/channel/new",
  path: "/channel/new",
  getParentRoute: () => app,
} as Cablage);
const arbre = racine.addChildren([
  authed.addChildren([
    app.addChildren([
      nouvelle,
      createRoute({
        path: "/channel/$channelId",
        getParentRoute: () => app,
        component: () => null,
      }),
    ]),
  ]),
]);

/** `/channel/new?agent=greffe`, sous l'apparence par défaut, où un collègue IA se présente. */
function dessiner() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData(agentKeys.list(false), [greffe, subventions]);
  queryClient.setQueryData(deploymentKeys.capabilities(), { edition: "team" });
  const router = createRouter({
    routeTree: arbre,
    history: createMemoryHistory({
      initialEntries: [`/channel/new?agent=${GREFFE}`],
    }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <BotLookProvider value="orb">
          <RouterProvider router={router as never} />
        </BotLookProvider>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

describe("l'accueil d'une conversation neuve", () => {
  test("sa tête, son nom, ce qu'il fait, et ses amorces : un clic envoie", async () => {
    const view = dessiner();
    const nom = await view.findByRole("heading", { name: "Greffe", level: 1 });
    const intro = nom.closest(
      '[data-slot="conversation-intro"]',
    ) as HTMLElement;
    const face = intro.querySelector("[data-colleague-state]") as HTMLElement;
    expect(face.style.width).toBe("96px");
    expect(
      within(intro).getByText("Secrétariat du conseil · Prépare les actes."),
    ).toBeTruthy();

    // Ses amorces, sous sa présentation : pas celles de la visite de départ, au-dessus de la saisie.
    const section = await within(intro).findByRole("region", {
      name: "Pour commencer",
    });
    const boutons = within(section).getAllByRole("button");
    expect(boutons.map((bouton) => bouton.textContent)).toEqual(
      PROPRES.slice(0, 4).map(({ title, message }) => `${title}${message}`),
    );
    expect(
      await view.findByRole("region", { name: "Tâches de démarrage" }),
    ).toBeTruthy();

    // Un clic l'envoie au greffe, comme si elle avait été écrite.
    fireEvent.click(boutons[1] as HTMLElement);
    await waitFor(() =>
      expect(creations).toEqual([
        expect.objectContaining({ agentIds: [GREFFE] }),
      ]),
    );
    expect(routes).toEqual([
      expect.objectContaining({
        text: PROPRES[1]?.message,
        agentId: GREFFE,
      }),
    ]);
    // Le message est parti : les amorces s'effacent, la présentation reste au-dessus de lui.
    await waitFor(() =>
      expect(view.queryByRole("region", { name: "Pour commencer" })).toBeNull(),
    );
    expect(
      view.getByRole("heading", { name: "Greffe", level: 1 }),
    ).toBeTruthy();
    expect(view.getAllByText(PROPRES[1]?.message ?? "")).toHaveLength(1);
  });

  test("la visite de départ faite ailleurs : ses amorces reviennent dans l'accueil", async () => {
    preferences = { starterTourChannelId: "conversation-de-depart" };
    const view = dessiner();
    const section = await view.findByRole("region", {
      name: "Pour commencer",
    });
    expect(
      within(section)
        .getAllByRole("button")
        .map((bouton) => bouton.textContent),
    ).toEqual(
      [VISITE[0], VISITE[2], PROPRES[0], PROPRES[1]].map(
        (one) => `${one?.title}${one?.message}`,
      ),
    );
    expect(
      view.queryByRole("region", { name: "Tâches de démarrage" }),
    ).toBeNull();
  });

  test("deux clics de suite n'envoient qu'une amorce", async () => {
    const view = dessiner();
    const section = await view.findByRole("region", {
      name: "Pour commencer",
    });
    const [premiere, seconde] = within(section).getAllByRole("button");
    act(() => {
      premiere?.click();
      seconde?.click();
    });
    await waitFor(() => expect(creations).toHaveLength(1));
    await settleReactWork();
    expect(routes).toEqual([
      expect.objectContaining({ text: PROPRES[0]?.message }),
    ]);
    expect(creations).toHaveLength(1);
  });

  test("sans amorce retenue pour lui, l'accueil s'arrête à sa présentation", async () => {
    /*
     * Ce que le serveur rend quand il ne retient rien : les trois tâches générales, adressées au
     * collègue IA de départ, dans `propositions` comme dans `retenues` (`server/src/accueil`). La
     * visite de départ a déjà eu lieu dans une autre conversation : elle ne les montre pas.
     */
    const generales = [
      amorce(
        GREFFE,
        "Faire la synthèse d'un document",
        "Je vais joindre un document.",
      ),
      amorce(GREFFE, "Reformuler un courrier", "Je vais coller un texte."),
      amorce(
        GREFFE,
        "Extraire les dates d'un texte",
        "Je vais coller un texte daté.",
      ),
    ];
    servi = accueil({
      generales: true,
      propositions: generales,
      retenues: generales,
      depart: [GREFFE],
    });
    preferences = { starterTourChannelId: "conversation-de-depart" };
    const view = dessiner();
    await view.findByRole("heading", { name: "Greffe", level: 1 });
    await waitFor(() => expect(accueilLus).toBeGreaterThan(0));
    await settleReactWork();
    expect(
      view.queryByRole("region", { name: "Tâches de démarrage" }),
    ).toBeNull();
    expect(view.queryByRole("region", { name: "Pour commencer" })).toBeNull();
    expect(
      view.queryByRole("button", { name: /Reformuler un courrier/ }),
    ).toBeNull();
  });

  test("un groupe n'a pas d'accueil : ni tête ni amorces d'un seul collègue IA", async () => {
    const view = dessiner();
    await within(
      await view.findByRole("region", { name: "Pour commencer" }),
    ).findAllByRole("button");

    // Un second collègue IA rejoint le premier dans À : : c'est un groupe.
    await userEvent
      .setup({ document })
      .type(await view.findByRole("combobox", { hidden: true }), "Subventions");
    fireEvent.click(
      await view.findByRole("option", { hidden: true, name: /Subventions/ }),
    );
    await view.findByRole("button", {
      hidden: true,
      name: "Retirer Subventions",
    });

    await waitFor(() =>
      expect(
        view.container.querySelector('[data-slot="conversation-intro"]'),
      ).toBeNull(),
    );
    expect(view.queryByRole("region", { name: "Pour commencer" })).toBeNull();
    expect(
      view.queryByRole("heading", { name: "Greffe", level: 1 }),
    ).toBeNull();
  });
});
