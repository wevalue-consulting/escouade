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
import { DEFAULT_USER_PREFERENCES } from "@openbot/shared/user-preferences";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import {
  CHOICE_WORDS,
  InlineApproval,
} from "@/components/approvals/inline-approval";
import { ExampleApprovalCard } from "@/components/onboarding/approval-card-step";
import { appConfig } from "@/lib/generated/application-config";
import { navigationFor } from "@/lib/navigation";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as DecouvrirRoute } from "@/routes/_authed/decouvrir";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#85, spec 03 §5) : « Découvrir », dans le menu du compte, rejoue Bienvenue, « Vos
 * collègues IA » et la bulle de la première carte, sans rien changer : ni `approvalCardExplained`,
 * ni la conversation de départ, ni l'accueil lui-même. Tout est réel sous la frontière HTTP (la
 * route, l'assistant, les étapes, la bulle et la carte) ; seul `fetch` est simulé, et chaque requête
 * qui n'est pas une lecture est notée.
 *
 * C'EST LA DÉMONSTRATION ENREGISTRÉE DE LA PR : lancé avec `ESCOUADE_DEMO=1`, le premier test écrit
 * chaque étape et ce que la personne voit. Il tourne dans happy-dom, pas dans un vrai navigateur ; la
 * vérification axe de l'étape de la carte est dans `onboarding-window-buttons.test.tsx`. Les tests
 * tournent en anglais, comme ceux de l'app : le français est le premier texte de chaque `t()`.
 */

const PRODUCT = appConfig.brand.productName;

const demo = process.env.ESCOUADE_DEMO === "1";
function raconte(ligne: string) {
  if (demo) console.log(`[démonstration] ${ligne}`);
}

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** Ce que `GET /api/accueil` répond : le chef d'équipe d'abord, puis un spécialiste. */
const ACCUEIL = {
  collegues: [
    {
      id: "chef-equipe",
      name: "Team Lead",
      roleDescription: "Shares out the work.",
      avatarSeed: "tete-19",
    },
    {
      id: "courrier",
      name: "Mail",
      roleDescription: "Drafts replies to letters.",
      avatarSeed: "tete-01",
    },
  ],
  cible: "chef-equipe",
  propositions: [],
  retenues: [],
  generales: true,
  depart: ["chef-equipe"],
};

/** Une vraie demande en attente, pour la carte ouverte après « Découvrir ». */
const PENDING = {
  id: "r0",
  status: "pending",
  createdAt: "2026-12-05T10:00:00Z",
  action: {
    actorId: "person-1",
    botId: "chef-equipe",
    toolRef: "computer_write_file",
    effect: "write",
    scope: "workspace",
    threadId: "thread-r0",
    runId: "run-r0",
    toolCallId: "r0-call",
    actionDigest: "digest-r0",
    args: { path: "notes.md" },
    target: null,
    policy: {
      behaviour: "ask",
      source: "personal_rule",
      reason: "A rule asks before this kind of action.",
    },
  },
};

const originalFetch = globalThis.fetch;
const defaults = queryClient.getDefaultOptions();
/** Ce que le serveur garde : la bulle déjà vue ou non, et les demandes en attente. */
let explained: boolean;
let pending: unknown[];
/** Chaque requête qui n'est pas une lecture : il ne doit y en avoir aucune. */
let writes: string[];

beforeEach(() => {
  queryClient.clear();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retry: false },
    mutations: { ...defaults.mutations, retry: false },
  });
  explained = false;
  pending = [];
  writes = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = input instanceof Request ? input.url : String(input);
      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");
      if (method !== "GET") writes.push(`${method} ${path}`);
      if (path === "/api/me")
        return Response.json({
          user: {
            id: "person-1",
            email: "maya@example.com",
            name: "Maya",
            needsName: false,
            role: "user",
            onboarding: { step: 4, completedAt: "2026-12-01T00:00:00Z" },
          },
        });
      if (path === "/api/settings/preferences")
        return Response.json({
          preferences: {
            ...DEFAULT_USER_PREFERENCES,
            approvalCardExplained: explained,
            starterTourChannelId: "first-channel",
          },
        });
      if (path === "/api/accueil") return Response.json({ accueil: ACCUEIL });
      if (path === "/api/setup")
        return Response.json({
          checklist: { audience: "user", rows: [] },
        });
      if (path === "/api/approvals")
        return Response.json({
          enabled: false,
          rules: [],
          teamRules: [],
          questions: [],
          requests: pending,
        });
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  queryClient.clear();
  queryClient.setDefaultOptions(defaults);
});

/** La route `/decouvrir` sous une enveloppe vide, avec la page d'où l'on vient et la page d'accueil. */
function open(entries: string[]) {
  const rootRoute = createRootRouteWithContext<RouterContext>()({
    component: Outlet,
  });
  const authedRoute = createRoute({
    id: "/_authed",
    getParentRoute: () => rootRoute,
    component: Outlet,
  });
  const homeRoute = createRoute({
    path: "/",
    getParentRoute: () => authedRoute,
    component: () => <p>Home</p>,
  });
  const conversationRoute = createRoute({
    path: "/channel/first-channel",
    getParentRoute: () => authedRoute,
    component: () => <p>The conversation</p>,
  });
  const wired = (
    DecouvrirRoute as unknown as {
      update: (options: unknown) => typeof DecouvrirRoute;
    }
  ).update({
    id: "/decouvrir",
    path: "/decouvrir",
    getParentRoute: () => authedRoute,
  });
  const history = createMemoryHistory({ initialEntries: entries });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([homeRoute, conversationRoute, wired]),
    ]),
    history,
    context: { queryClient },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return Object.assign(view, { router });
}

const heading = (view: ReturnType<typeof render>, name: string) =>
  view.findByRole("heading", { name });
/** A footer button by name, once it can be pressed. */
const ready = async (view: ReturnType<typeof render>, name: string) => {
  const button = await view.findByRole("button", { name });
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  return button;
};
const bubbleOf = (view: ReturnType<typeof render>) =>
  view.queryByRole("note", { name: "How to answer this request" });
const ORDINARY = [
  CHOICE_WORDS.allow_once,
  CHOICE_WORDS.allow_conversation,
  CHOICE_WORDS.allow_always,
  CHOICE_WORDS.deny,
];

test("Découvrir is in the account menu, for everybody, in both editions", () => {
  for (const [role, edition] of [
    ["user", "team"],
    ["admin", "team"],
    ["admin", "personal"],
  ] as const) {
    const entry = navigationFor(role, edition).find(
      (item) => item.id === "decouvrir",
    );
    expect(entry).toMatchObject({
      label: "Discover",
      to: "/decouvrir",
      section: "account",
    });
  }
});

test("Découvrir replays Welcome, Your Bots and the first card's bubble, and writes nothing", async () => {
  // Depuis sa conversation de départ, déjà retenue, la bulle pas encore vue.
  const view = open(["/channel/first-channel"]);
  await view.findByText("The conversation");
  raconte(
    "Maya a fini l'accueil, a une conversation de départ et n'a pas encore vu la bulle de la carte.",
  );
  await view.router.navigate({ to: "/decouvrir" });
  raconte(`Menu du compte : « Discover » (« Découvrir »), vers /decouvrir.`);

  await heading(view, `Welcome to ${PRODUCT}`);
  raconte(
    `Étape 1 : « Welcome to ${PRODUCT} », avec la phrase sur le collègue IA et l'interrupteur « Vigilance renforcée ».`,
  );
  expect(view.getByText(/A Bot works for you/)).toBeTruthy();
  fireEvent.click(await ready(view, "Continue"));

  await heading(view, "Your Bots");
  const list = await view.findByRole("list", { name: "Your Bots" });
  const lignes = within(list)
    .getAllByRole("listitem")
    .map((item) => item.textContent ?? "");
  expect(lignes).toHaveLength(2);
  expect(lignes[0]).toContain("Team Lead");
  expect(lignes[0]).toContain("Shares out the work.");
  expect(lignes[1]).toContain("Mail");
  // Ici, le bouton continue : aucune conversation ne s'ouvre depuis « Découvrir ».
  expect(view.queryByRole("button", { name: "Message Team Lead" })).toBeNull();
  // Ni les cases pour garder des collègues dans la barre (#1055) : Découvrir n'épingle rien.
  expect(
    view.queryByRole("group", { name: "Keep in your sidebar" }),
  ).toBeNull();
  // Ni le groupe « à qui écrire » (#1556) : ici, les lignes ne se choisissent pas.
  expect(
    view.queryByRole("group", { name: "Choose who to message" }),
  ).toBeNull();
  expect(within(list).queryAllByRole("radio")).toHaveLength(0);
  raconte(
    "Étape 2 : « Your Bots », Team Lead (chef d'équipe) puis Mail, chacun avec son rôle ; le bouton dit « Continue », pas « Écrire à Team Lead ».",
  );
  fireEvent.click(await ready(view, "Continue"));

  await heading(view, "Answer an approval request");
  const bubble = await view.findByRole("note", {
    name: "How to answer this request",
  });
  const lines = within(bubble)
    .getAllByRole("listitem")
    .map((item) => item.textContent);
  expect(lines).toEqual(
    ORDINARY.map((words) => `${words.label}: ${words.description}`),
  );
  expect(bubble.textContent).toContain(`"Deny" has no consequence`);
  // Reliée aux choix de la carte, pour un lecteur d'écran.
  expect(
    view.container.querySelector(`[aria-describedby="${bubble.id}"]`),
  ).not.toBeNull();
  expect(view.getByText(/This card is an example/)).toBeTruthy();
  raconte(
    `Étape 3 : « Answer an approval request ». La bulle, au-dessus d'une carte d'exemple, explique ses quatre choix : ${ORDINARY.map((words) => `« ${words.label} »`).join(", ")}, et rappelle que « Deny » est sans conséquence.`,
  );

  // Échap rend le focus à la carte, sans cocher la première réponse.
  fireEvent.keyDown(
    within(bubble).getByRole("button", { name: "Close the explanation" }),
    { key: "Escape" },
  );
  await waitFor(() => expect(bubbleOf(view)).toBeNull());
  expect(document.activeElement?.getAttribute("aria-label")).toBe(
    CHOICE_WORDS.allow_once.label,
  );
  raconte("Échap ferme la bulle ; le focus revient sur « Allow once ».");

  // Répondre à la carte d'exemple la plie sur sa réponse, sans rien envoyer.
  expect(view.queryByRole("radio", { checked: true })).toBeNull();
  fireEvent.click(
    view.getByRole("radio", { name: CHOICE_WORDS.allow_once.label }),
  );
  fireEvent.click(
    view.getByRole("button", { name: CHOICE_WORDS.allow_once.label }),
  );
  // Sa marque et sa ligne de réponse disent toutes deux la réponse.
  expect(
    (await view.findAllByText(CHOICE_WORDS.allow_once.done)).length,
  ).toBeGreaterThan(0);
  raconte(
    `La carte d'exemple répondue se plie sur « ${CHOICE_WORDS.allow_once.done} » ; rien n'est envoyé.`,
  );

  fireEvent.click(await ready(view, "Done"));
  await view.findByText("The conversation");
  raconte("« Done » ramène à la conversation d'où Maya venait.");

  expect(writes).toEqual([]);
  raconte(
    "Requêtes d'écriture parties : aucune. Ni approvalCardExplained, ni la conversation de départ, ni l'étape de l'accueil ne changent.",
  );

  // La première vraie carte montre toujours sa bulle : « Découvrir » ne l'a pas prise.
  view.unmount();
  pending = [PENDING];
  queryClient.removeQueries({ queryKey: ["approvals"] });
  const card = render(
    <QueryClientProvider client={queryClient}>
      <InlineApproval fallback={null} approvalId="r0" />
    </QueryClientProvider>,
  );
  expect(
    await card.findByRole("note", { name: "How to answer this request" }),
  ).toBeTruthy();
  raconte(
    "Ensuite, la première vraie carte de Maya montre sa bulle, comme si « Découvrir » n'avait pas eu lieu.",
  );
});

test("answering the example card without closing its bubble takes the bubble away, as on a real card", async () => {
  const view = render(<ExampleApprovalCard />);
  expect(bubbleOf(view)).not.toBeNull();
  expect(view.queryByRole("radio", { checked: true })).toBeNull();
  fireEvent.click(
    view.getByRole("radio", { name: CHOICE_WORDS.allow_once.label }),
  );
  fireEvent.click(
    view.getByRole("button", { name: CHOICE_WORDS.allow_once.label }),
  );
  await waitFor(() => expect(bubbleOf(view)).toBeNull());
  expect(
    (await view.findAllByText(CHOICE_WORDS.allow_once.done)).length,
  ).toBeGreaterThan(0);
  expect(writes).toEqual([]);
});

test("Skip moves on at every step, and on the last one leaves; without a page behind, to the home page", async () => {
  explained = true;
  const view = open(["/decouvrir"]);
  await heading(view, `Welcome to ${PRODUCT}`);
  fireEvent.click(await ready(view, "Skip"));
  await heading(view, "Your Bots");
  fireEvent.click(await ready(view, "Skip"));
  await heading(view, "Answer an approval request");
  // Déjà vue sur une vraie carte : « Découvrir » la rejoue quand même.
  expect(bubbleOf(view)).not.toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Close the explanation" }));
  await waitFor(() => expect(bubbleOf(view)).toBeNull());
  fireEvent.click(await ready(view, "Skip"));
  await view.findByText("Home");
  expect(writes).toEqual([]);
});
