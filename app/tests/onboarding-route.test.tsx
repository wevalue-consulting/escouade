import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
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
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Accueil } from "@/lib/accueil/queries";
import { appConfig } from "@/lib/generated/application-config";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as ConversationRoute } from "@/routes/_authed/_app/bots.$agentId.conversation";
import { Route as OnboardingRoute } from "@/routes/_authed/onboarding";
import { settleReactWork } from "./settle-react-work";

/** Le nom du produit vient du paquet de déploiement (Escouade par défaut). */
const PRODUCT = appConfig.brand.productName;

/**
 * Where somebody is in onboarding lives in the address: `?step=<id>`. A reload stays on the step,
 * browser Back walks back one, and every move is saved, so arriving without a step opens the one
 * they were on. The last step's button is the way out: it completes onboarding, plays its finish and
 * opens the app.
 *
 * Escouade (#84, spec 03) : trois étapes au plus, Bienvenue, le nom (laissé de côté quand il est
 * connu) et « Vos collègues IA », dont le bouton ouvre une conversation avec le collègue choisi. Chaque
 * étape a « Passer », qui n'écrit rien pour elle.
 *
 * Escouade : l'étape « Réserver une démonstration » de l'amont (OpenBot for Business, calendrier
 * Calendly intégré) est retirée (#25). Aucune étape ne charge de ressource hors du déploiement. Le
 * test porte sur la route de l'accueil seule : l'enveloppe de l'application (`index.html`, la route
 * racine `__root.tsx` et `_authed.tsx`, avec le fournisseur CopilotKit) n'est pas rendue, chacune
 * des deux routes étant remplacée par un `Outlet`.
 */

// Un cadre ne charge jamais son adresse : même si une régression en remettait un, aucun test ne sortirait.
beforeAll(() =>
  GlobalRegistrator.register({
    url: "http://localhost:3010",
    settings: { navigation: { disableChildFrameNavigation: true } },
  }),
);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const BOT = {
  id: "general",
  name: "General Assistant",
  title: "Everyday work",
  roleDescription: "",
  avatarSeed: "general",
  visibility: "private",
  endpoint: null,
  builtIn: true,
  hasAuth: false,
  mine: false,
};

/** A Bot computer row as the server sends it: none configured. */
const NO_COMPUTER = {
  id: "computer",
  scope: "deployment",
  title: "Bot computer",
  required: false,
  status: "needs_setup",
  ready: false,
  detail: "Your admin sets this up.",
  fix: null,
};

/** Ce que `GET /api/accueil` répond : le collègue « Chef d'équipe » d'abord, puis un spécialiste. */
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

const originalFetch = globalThis.fetch;
let accueil: Accueil;
let saved: number;
let saves: number[];
let completed: boolean;
let completeFail: boolean;
let named: string | null;
/** What `GET /api/setup` answers. */
let checklist: { audience: string; rows: unknown[] };
/** Ask before making changes, as `GET /api/approvals` says it, and every change asked for. */
let askFirst: boolean;
let askFirstChanges: unknown[];
/** Every address the page fetched, as it asked for it. */
let requested: string[];
/** Escouade (#1055) : les épingles posées depuis l'accueil, et si l'accueil était déjà terminé. */
let pins: { agentId: string; pinned: unknown; completed: boolean }[];
let pinFail: boolean;
const defaults = queryClient.getDefaultOptions();

beforeEach(() => {
  // Another file's screens may have cached the signed-in person in the app's one query client.
  queryClient.clear();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retry: false },
    mutations: { ...defaults.mutations, retry: false },
  });
  accueil = ACCUEIL;
  saved = 0;
  saves = [];
  completed = false;
  completeFail = false;
  named = null;
  checklist = {
    audience: "admin",
    rows: [{ ...NO_COMPUTER, status: "ready", ready: true }],
  };
  askFirst = false;
  askFirstChanges = [];
  requested = [];
  pins = [];
  pinFail = false;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = input instanceof Request ? input.url : String(input);
      requested.push(path);
      const method = init?.method ?? "GET";
      if (path === "/api/me")
        return Response.json({
          user: {
            id: "person-1",
            email: "maya@example.com",
            name: named ?? "maya@example.com",
            needsName: named === null,
            role: "admin",
            onboarding: {
              step: saved,
              completedAt: completed ? "2026-10-23T00:00:00Z" : null,
            },
          },
        });
      if (path === "/api/me/profile" && method === "PATCH") {
        named = (JSON.parse(String(init?.body)) as { name: string }).name;
        return Response.json({ profile: { name: named, needsName: false } });
      }
      if (path === "/api/me/onboarding" && method === "POST") {
        const body = JSON.parse(String(init?.body)) as {
          step?: number;
          completed?: boolean;
        };
        if (body.completed) {
          if (completeFail)
            return Response.json({ error: "down" }, { status: 503 });
          completed = true;
          return Response.json({
            onboarding: { step: saved, completedAt: "2026-10-23T00:00:00Z" },
          });
        }
        if (body.step === undefined) throw new Error("Missing onboarding step");
        saves.push(body.step);
        saved = body.step;
        return Response.json({
          onboarding: { step: saved, completedAt: null },
        });
      }
      if (path === "/api/capabilities")
        /*
         * La route ne le demande plus. Il répond comme pour une personne qui essaie Escouade seule
         * (mode mono-utilisateur), la seule à qui l'amont montrait l'étape retirée (#25) : si une
         * étape réservée à ce public revenait, chaque test de ce fichier la verrait. Les tests du
         * nombre et de la liste des étapes restent la preuve principale.
         */
        return Response.json({ localEvaluation: true });
      if (path.startsWith("/api/agents"))
        return Response.json({ agents: [BOT] });
      const epingle = /^\/api\/channels\/colleagues\/([^/]+)\/pin$/.exec(path);
      if (epingle && method === "PUT") {
        if (pinFail) return Response.json({ error: "down" }, { status: 503 });
        const { pinned } = JSON.parse(String(init?.body)) as {
          pinned: unknown;
        };
        pins.push({
          agentId: decodeURIComponent(epingle[1] ?? ""),
          pinned,
          completed,
        });
        return Response.json({ pinned });
      }
      // Escouade (#505) : une personne qui arrive n'a aucun sujet en cours.
      if (path.startsWith("/api/channels/current"))
        return Response.json({ channelId: null });
      if (path === "/api/setup") return Response.json({ checklist });
      if (path === "/api/accueil") return Response.json({ accueil });
      if (path === "/api/approvals")
        return Response.json({ enabled: askFirst, rules: [], pending: [] });
      if (path === "/api/approvals/preferences" && method === "PATCH") {
        const body = JSON.parse(String(init?.body)) as { enabled?: boolean };
        askFirstChanges.push(body);
        if (body.enabled !== undefined) askFirst = body.enabled;
        return Response.json({ enabled: askFirst });
      }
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

function open(path: string, given?: ReturnType<typeof createMemoryHistory>) {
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
  // Escouade (#84) : où mène le bouton de « Vos collègues IA ».
  const newConversationRoute = createRoute({
    path: "/channel/new",
    getParentRoute: () => authedRoute,
    validateSearch: (search: Record<string, unknown>) => ({
      agent: typeof search.agent === "string" ? search.agent : undefined,
    }),
    component: () => <p>New conversation</p>,
  });
  /*
   * Escouade (#505) : le bouton mène à l'adresse du collègue IA, la vraie route, qui lit le sujet en
   * cours et ouvre `/channel/new?agent=` quand il n'y en a pas, ce qui est le cas d'une personne qui
   * arrive.
   */
  const conversation = (
    ConversationRoute as unknown as {
      update: (options: unknown) => typeof ConversationRoute;
    }
  ).update({
    id: "/bots/$agentId/conversation",
    path: "/bots/$agentId/conversation",
    getParentRoute: () => authedRoute,
  });
  const wired = (
    OnboardingRoute as unknown as {
      update: (options: unknown) => typeof OnboardingRoute;
    }
  ).update({
    id: "/onboarding",
    path: "/onboarding",
    getParentRoute: () => authedRoute,
  });
  const history = given ?? createMemoryHistory({ initialEntries: [path] });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        homeRoute,
        newConversationRoute,
        conversation,
        wired,
      ]),
    ]),
    history,
    context: { queryClient },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return Object.assign(view, { router, history });
}

const heading = (view: ReturnType<typeof render>, name: string) =>
  view.findByRole("heading", { name });
const searchOf = (view: ReturnType<typeof open>) =>
  view.router.state.location.search as { step?: string };
/** The phone's Back, at the top left. The desktop's is the same button beside Continue. */
const back = (view: ReturnType<typeof render>) => {
  const found = view.container.querySelector<HTMLButtonElement>(
    '[data-onboarding-back="phone"]',
  );
  if (!found) throw new Error("no Back");
  return found;
};
/** The desktop's list of steps, opened from "Step N of M" above the heading. */
const openSteps = async (view: ReturnType<typeof render>) => {
  fireEvent.click(
    await waitFor(() => {
      const found = view.container.querySelector("[data-onboarding-steps]");
      if (!found) throw new Error("no step menu");
      return found as HTMLElement;
    }),
  );
  return view.findByRole("navigation", { name: "Onboarding steps" });
};
/** The names in the list of steps, without the marks' words. */
const stepNames = (list: HTMLElement) =>
  within(list)
    .getAllByRole("listitem")
    .map((item) =>
      item.textContent
        ?.replace(/^\d/, "")
        .replace(/, (done|not yet available)$/, ""),
    );
/** A footer button by name, once it can be pressed. */
const ready = async (view: ReturnType<typeof render>, name: string) => {
  const button = await view.findByRole("button", { name });
  await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
  return button;
};
const continueButton = (view: ReturnType<typeof render>) =>
  ready(view, "Continue");
/** « Passer », the real button in the footer. */
const skipButton = (view: ReturnType<typeof render>) => ready(view, "Skip");
/** The footer's buttons, in order. */
const footerButtons = (view: ReturnType<typeof render>) =>
  Array.from(view.container.querySelectorAll("footer button")).map(
    (button) => button.textContent,
  );
/** How many scenes the intro's reel plays, read from its dots. */
const reelScenes = (view: ReturnType<typeof render>) =>
  view.container.querySelectorAll("[data-intro-reel] > [aria-hidden] > span")
    .length;
/** Ce que l'amont offrait à une personne qui essayait seule : l'étape retirée et ses boutons (#25). */
const RETIRED_DEMO_STEP = [
  "OpenBot for Business",
  "Escouade pour les organisations",
];
const RETIRED_DEMO_BUTTONS = [
  "Book a demo",
  "Réserver une démonstration",
  "Book a call",
  "Réserver un appel",
];
/** Neither the retired step nor any of its buttons is on the page. */
const expectNoDemoStep = (view: ReturnType<typeof render>) => {
  for (const name of RETIRED_DEMO_STEP)
    expect(view.queryByRole("heading", { name })).toBeNull();
  for (const name of RETIRED_DEMO_BUTTONS)
    expect(view.queryByRole("button", { name })).toBeNull();
};

/** Attributes through which a page loads or opens an address. */
const ADDRESS_ATTRIBUTES = [
  "src",
  "srcset",
  "imagesrcset",
  "href",
  "xlink:href",
  "poster",
  "data",
  "action",
  "formaction",
  "background",
  "ping",
];
/** Whether an address leaves the deployment. One that can't be read counts as leaving. */
function leaves(address: string): boolean {
  try {
    const url = new URL(address, window.location.href);
    if (url.protocol === "data:" || url.protocol === "blob:") return false;
    return url.origin !== window.location.origin;
  } catch {
    return true;
  }
}
/**
 * Every address in the page that leaves the deployment: in an attribute that loads or opens one,
 * or in a `url()` or `@import` of an inline style or a `<style>`. Fragments (`#id`), `data:` and
 * `blob:` stay in the page.
 */
function addressesOutside(root: Element): string[] {
  const outside: string[] = [];
  const check = (value: string) => {
    const address = value.trim();
    if (!address || address.startsWith("#")) return;
    if (leaves(address)) outside.push(address);
  };
  const checkCss = (css: string) => {
    for (const match of css.matchAll(
      /url\(\s*["']?([^"')\s]+)|@import\s+["']([^"']+)["']/g,
    ))
      check(match[1] ?? match[2] ?? "");
  };
  for (const element of [root, ...root.querySelectorAll("*")]) {
    for (const name of ADDRESS_ATTRIBUTES) {
      const value = element.getAttribute(name);
      if (value === null) continue;
      if (name === "srcset" || name === "imagesrcset") {
        for (const candidate of value.split(","))
          check(candidate.trim().split(/\s+/)[0] ?? "");
      } else if (name === "ping") {
        for (const candidate of value.split(/\s+/)) check(candidate);
      } else check(value);
    }
    checkCss(element.getAttribute("style") ?? "");
    if (element.tagName === "STYLE") checkCss(element.textContent ?? "");
  }
  return outside;
}
/** Nothing on the page loads from outside the deployment, and nothing can embed another page. */
const expectNothingOutside = () => {
  expect(addressesOutside(document.documentElement)).toEqual([]);
  expect(
    document.querySelectorAll("iframe, frame, object, embed, portal").length,
  ).toBe(0);
  expect(requested.filter(leaves)).toEqual([]);
};

test("arriving without a step writes the first one into the address, in place", async () => {
  const view = open("/onboarding");

  await heading(view, `Welcome to ${PRODUCT}`);
  await waitFor(() => expect(searchOf(view).step).toBe("welcome"));
  // In place: nothing behind it to go Back to inside onboarding.
  expect(view.history.length).toBe(1);
});

// "Hand work to Bots" was read with "Hand" as a noun. "Give" can only be the verb.
test("Welcome says to give work to Bots in plain words", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, `Welcome to ${PRODUCT}`);
  expect(
    view.getByText(
      "Give work to Bots in plain words. They tell you when it's done.",
    ),
  ).toBeTruthy();
  expect(view.queryByText(/Hand work to Bots/)).toBeNull();
});

// Escouade (#84, spec 03 §1) : Bienvenue dit ce qu'est un collègue IA.
test("Welcome says what a Bot is", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, `Welcome to ${PRODUCT}`);
  expect(
    view.getByText(
      "A Bot works for you: it reads, searches and drafts in the apps it can use, and reports back.",
    ),
  ).toBeTruthy();
});

test("Continue adds a step to the address and to history, and saves it", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, `Welcome to ${PRODUCT}`);

  fireEvent.click(await continueButton(view));

  await heading(view, "What should we call you?");
  expect(searchOf(view).step).toBe("name");
  expect(view.history.length).toBe(2);
  await waitFor(() => expect(saves).toContain(3));
});

// #25 : l'amont ajoutait ici « Réserver une démonstration » pour une personne qui essayait seule.
test("there are three steps, Welcome, the name and Your Bots, and no demo is offered", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, `Welcome to ${PRODUCT}`);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));

  expect(view.getByRole("progressbar").getAttribute("aria-valuemax")).toBe("3");
  expect(stepNames(await openSteps(view))).toEqual([
    `Welcome to ${PRODUCT}`,
    "What should we call you?",
    "Your Bots",
  ]);
  expectNoDemoStep(view);

  fireEvent.keyDown(
    view.getByRole("navigation", { name: "Onboarding steps" }),
    { key: "Escape" },
  );
  fireEvent.click(await continueButton(view));
  expect(await heading(view, "What should we call you?")).toBeTruthy();
  expectNoDemoStep(view);
});

test("on every step, its name in the list of steps is its heading", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, `Welcome to ${PRODUCT}`);
  await waitFor(() =>
    expect(view.getByRole("progressbar").getAttribute("aria-valuemax")).toBe(
      "3",
    ),
  );

  const seen: string[] = [];
  for (;;) {
    const h1 = view.container.querySelector(
      `[data-step="${searchOf(view).step}"] h1`,
    );
    const list = await openSteps(view);
    const current = list.querySelector('[aria-current="step"]');
    expect(current?.textContent?.replace(/^\d/, "")).toBe(
      h1?.textContent ?? "",
    );
    seen.push(h1?.textContent ?? "");
    fireEvent.keyDown(list, { key: "Escape" });
    await waitFor(() =>
      expect(
        view.queryByRole("navigation", { name: "Onboarding steps" }),
      ).toBeNull(),
    );
    if (searchOf(view).step === "colleagues") break;
    const step = searchOf(view).step;
    // Skip, which moves on from every step but the last, name or no name.
    fireEvent.click(await skipButton(view));
    await waitFor(() => expect(searchOf(view).step).not.toBe(step));
  }
  expect(seen).toEqual([
    `Welcome to ${PRODUCT}`,
    "What should we call you?",
    "Your Bots",
  ]);
});

test("Welcome asks when Bots should ask, with Extra vigilant beside the words, not in the picture", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, `Welcome to ${PRODUCT}`);

  const permissions = view.getByRole("heading", {
    name: "Choose when Bots ask",
  });
  expect(permissions.tagName).toBe("H2");
  const ask = await view.findByRole("switch", {
    name: "Extra vigilant",
  });
  // A real control: with the words, and nowhere inside the inert illustration.
  expect(ask.closest("[data-onboarding-intro]")).not.toBeNull();
  expect(ask.closest("[data-onboarding-demo]")).toBeNull();
  expect(ask.closest("[inert]")).toBeNull();
  expect(
    view.container.querySelector("[data-onboarding-demo] [data-intro-reel]"),
  ).not.toBeNull();
});

/*
 * REPORTED ON 0.3.3: "Ask before making changes" read as if turning it off also stopped the asks for
 * deleting, sending, sharing and posting, and the sentence saying they always ask sat under the
 * switch where it was missed. What always asks is said first, above the switch, and the switch says
 * it adds routine changes on top (server/src/approvals/policy.ts: safety before the default).
 */
test("Welcome says what always asks before the switch, and the switch says what it adds, in a few lines", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, `Welcome to ${PRODUCT}`);

  const ask = await view.findByRole("switch", {
    name: "Extra vigilant",
  });
  const always = view.getByText(
    "Bots ask before they delete, send, share, post, or pay in your apps or on websites.",
  );
  // Above the switch in the reading order, not under it.
  expect(
    always.compareDocumentPosition(ask) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();

  // The switch says what it adds, in the words Settings → Approvals uses.
  const row = ask.closest("[data-slot='item']");
  expect(row?.textContent).toContain("Extra vigilant");
  expect(row?.textContent).toContain(
    "Require your approval for every change to your apps, websites, and files, even if a rule already allows it.",
  );

  const later = view.getByText("You can change this anytime in Settings.");
  expect(
    ask.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  // The detail stays in Settings, not on this step.
  expect(view.queryByText(/payments/)).toBeNull();
  expect(view.queryByText(/own workspace/)).toBeNull();
  expect(view.queryByText(/always wait for you/)).toBeNull();
});

test("switching Extra vigilant on Welcome saves it, and moves nothing on", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, `Welcome to ${PRODUCT}`);

  const ask = await view.findByRole("switch", {
    name: "Extra vigilant",
  });
  await waitFor(() => expect(ask.hasAttribute("data-disabled")).toBe(false));
  expect(ask.getAttribute("aria-checked")).toBe("false");

  fireEvent.click(ask);

  await waitFor(() => expect(askFirstChanges).toEqual([{ enabled: true }]));
  await waitFor(() =>
    expect(
      view
        .getByRole("switch", { name: "Extra vigilant" })
        .getAttribute("aria-checked"),
    ).toBe("true"),
  );
  expect(searchOf(view).step).toBe("welcome");
});

test("with a Bot computer, the intro plays all three scenes", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, `Welcome to ${PRODUCT}`);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));

  expect(reelScenes(view)).toBe(3);
});

test("without a Bot computer, the intro leaves the computer scene out", async () => {
  checklist = { audience: "member", rows: [NO_COMPUTER] };
  const view = open("/onboarding?step=welcome");
  await heading(view, `Welcome to ${PRODUCT}`);

  await waitFor(() => expect(reelScenes(view)).toBe(2));
  expect(view.container.querySelector('[data-scene="computer"]')).toBeNull();
});

test("Continue and Back start the new step's picture at the top of its pane", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, `Welcome to ${PRODUCT}`);
  const pane = () =>
    view.container.querySelector("[data-onboarding-demo]") as HTMLElement;
  pane().scrollTop = 120;

  fireEvent.click(await continueButton(view));

  const name = await heading(view, "What should we call you?");
  await waitFor(() => expect(document.activeElement).toBe(name));
  expect(pane().scrollTop).toBe(0);

  pane().scrollTop = 120;
  fireEvent.click(back(view));
  const welcome = await heading(view, `Welcome to ${PRODUCT}`);
  await waitFor(() => expect(document.activeElement).toBe(welcome));
  expect(pane().scrollTop).toBe(0);
});

test("browser Back goes to the step before, not out of onboarding", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, `Welcome to ${PRODUCT}`);
  fireEvent.click(await continueButton(view));
  await heading(view, "What should we call you?");

  await act(async () => view.history.back());

  expect(await heading(view, `Welcome to ${PRODUCT}`)).toBeTruthy();
  expect(searchOf(view).step).toBe("welcome");
});

test("Back after Continue returns through history, so Forward still works", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, `Welcome to ${PRODUCT}`);
  fireEvent.click(await continueButton(view));
  await heading(view, "What should we call you?");

  fireEvent.click(back(view));

  expect(await heading(view, `Welcome to ${PRODUCT}`)).toBeTruthy();
  expect(view.history.canGoBack()).toBe(false);
  await act(async () => view.history.forward());
  expect(await heading(view, "What should we call you?")).toBeTruthy();
});

test("Back on a step opened by reload replaces it with the step before", async () => {
  const view = open("/onboarding?step=name");
  await heading(view, "What should we call you?");

  fireEvent.click(back(view));

  expect(await heading(view, `Welcome to ${PRODUCT}`)).toBeTruthy();
  expect(searchOf(view).step).toBe("welcome");
  expect(view.history.length).toBe(1);
});

test("on a desktop, a step already passed can be picked from the list", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, `Welcome to ${PRODUCT}`);

  // Not seen yet, so only its name.
  const ahead = await openSteps(view);
  expect(
    within(ahead).queryByRole("button", { name: /What should we call you/ }),
  ).toBe(null);
  fireEvent.keyDown(ahead, { key: "Escape" });
  fireEvent.click(await continueButton(view));
  await heading(view, "What should we call you?");

  fireEvent.click(
    within(await openSteps(view)).getByRole("button", { name: /Welcome/ }),
  );

  expect(await heading(view, `Welcome to ${PRODUCT}`)).toBeTruthy();
  expect(searchOf(view).step).toBe("welcome");
  // It has seen the name step, so the list leads back to it.
  fireEvent.click(
    within(await openSteps(view)).getByRole("button", {
      name: /What should we call you/,
    }),
  );
  expect(await heading(view, "What should we call you?")).toBeTruthy();
});

test("a reload stays on the step in the address", async () => {
  const view = open("/onboarding?step=name");

  expect(await heading(view, "What should we call you?")).toBeTruthy();
  expect(searchOf(view).step).toBe("name");
});

test("arriving with no step opens the one the server saved", async () => {
  saved = 3;
  const view = open("/onboarding");

  expect(await heading(view, "What should we call you?")).toBeTruthy();
  await waitFor(() => expect(searchOf(view).step).toBe("name"));
});

test("a step that isn't one is ignored", async () => {
  const view = open("/onboarding?step=nonsense");

  expect(await heading(view, `Welcome to ${PRODUCT}`)).toBeTruthy();
  await waitFor(() => expect(searchOf(view).step).toBe("welcome"));
});

test("after a reload, Back still returns through history, not a second entry", async () => {
  const first = open("/onboarding?step=welcome");
  await heading(first, `Welcome to ${PRODUCT}`);
  fireEvent.click(await continueButton(first));
  await heading(first, "What should we call you?");
  const history = first.history;
  first.unmount();
  queryClient.clear();

  // The same history, a new page: what a reload keeps.
  const reloaded = open("/onboarding?step=name", history);
  await heading(reloaded, "What should we call you?");
  fireEvent.click(back(reloaded));

  expect(await heading(reloaded, `Welcome to ${PRODUCT}`)).toBeTruthy();
  expect(history.length).toBe(2);
  expect(history.canGoBack()).toBe(false);
});

// Saving the name makes it known: the name step stays until onboarding ends, never Welcome again.
test("Continue on the name step saves the name and moves on to Your Bots", async () => {
  const view = open("/onboarding?step=name");
  await heading(view, "What should we call you?");
  // Under the face: on a phone the picture comes first.
  expect(
    view.container.querySelector("[data-onboarding-demo]")?.className,
  ).toContain("row-start-2");

  await userEvent.setup({ document }).type(view.getByLabelText("Name"), "Maya");
  fireEvent.click(await continueButton(view));

  expect(await heading(view, "Your Bots")).toBeTruthy();
  expect(named).toBe("Maya");
  expect(completed).toBe(false);
  await waitFor(() => expect(saves).toContain(4));
});

/*
 * TROIS CLICS AU PLUS JUSQU'À LA CONVERSATION DE DÉPART (#84, spec 03 §2), deux quand le nom est
 * connu : chaque étape passée par son bouton, et le dernier ouvre une nouvelle conversation avec le
 * chef d'équipe. Le nom tapé n'est pas un clic.
 */
test("a new person reaches the starter conversation in three clicks, with the team lead", async () => {
  const view = open("/onboarding");
  await heading(view, `Welcome to ${PRODUCT}`);
  let clicks = 0;
  const click = async (name: string) => {
    fireEvent.click(await ready(view, name));
    clicks += 1;
  };

  await click("Continue");
  await heading(view, "What should we call you?");
  await userEvent.setup({ document }).type(view.getByLabelText("Name"), "Maya");
  await click("Continue");
  await heading(view, "Your Bots");
  await click("Message Team Lead");

  await waitFor(() => expect(view.getByText("New conversation")).toBeTruthy(), {
    timeout: 3000,
  });
  expect(clicks).toBe(3);
  expect(completed).toBe(true);
  expect(view.router.state.location.pathname).toBe("/channel/new");
  expect(view.router.state.location.search).toEqual({ agent: "chef-equipe" });
  // Escouade (#505) : par l'adresse du chef d'équipe, qui a cherché son sujet en cours et l'a remplacée.
  expect(requested).toContain("/api/channels/current?agentId=chef-equipe");
});

test("Your Bots shows the colleagues in the server's order, each with a face, a name and a role", async () => {
  const view = open("/onboarding?step=colleagues");
  await heading(view, "Your Bots");

  const list = await view.findByRole("list", { name: "Your Bots" });
  const rows = within(list).getAllByRole("listitem");
  expect(rows.map((row) => row.getAttribute("data-colleague"))).toEqual([
    "chef-equipe",
    "courrier",
  ]);
  // Escouade (spec 16) : plus d'étiquette « Chef d'équipe » ; la ligne dit le nom et le rôle.
  expect(rows[0]?.textContent).toBe("Team LeadShares out the work.");
  expect(rows[1]?.textContent).toBe("MailDrafts replies to letters.");
  for (const row of rows)
    expect(
      row.querySelector('[aria-hidden="true"] [role="img"]'),
    ).not.toBeNull();
  // Escouade (spec 16) : aucune tête ne porte plus la pastille du béret.
  expect(list.querySelector("[data-mark='team-lead']")).toBeNull();
  // Its button names who it opens a conversation with.
  expect(footerButtons(view)).toEqual(["Back", "Skip", "Message Team Lead"]);
});

test("the selected Bot is the one named on the button and opened on first use", async () => {
  accueil = {
    ...ACCUEIL,
    collegues: [
      ...ACCUEIL.collegues,
      ...["finance", "archives", "watch", "general-assistant", "records"].map(
        (id) => ({
          id,
          name: id === "general-assistant" ? "General Assistant" : id,
          roleDescription: `Role ${id}`,
          avatarSeed: id,
        }),
      ),
    ],
    propositions: [
      { agentId: "watch", title: "News", message: "Show the news" },
    ],
    generales: false,
  };
  const view = open("/onboarding?step=colleagues");
  const list = await view.findByRole("list", { name: "Your Bots" });
  expect(within(list).getAllByRole("radio")).toHaveLength(4);
  expect(within(list).getByText("watch")).toBeTruthy();
  expect(within(list).queryByText("archives")).toBeNull();

  const user = userEvent.setup({ document });
  await user.click(within(list).getByText("General Assistant"));
  expect(within(list).getByRole("radio", { checked: true })).toHaveProperty(
    "value",
    "general-assistant",
  );
  expect(completed).toBe(false);
  await user.click(await ready(view, "Message General Assistant"));
  await waitFor(() => expect(view.getByText("New conversation")).toBeTruthy(), {
    timeout: 3000,
  });
  expect(view.router.state.location.search).toEqual({
    agent: "general-assistant",
  });
  expect(requested).toContain(
    "/api/channels/current?agentId=general-assistant",
  );
  expect(requested).not.toContain("/api/channels/current?agentId=chef-equipe");
});

test("la Veille installée apparaît une seule fois dans la sélection et ouvre son propre sujet", async () => {
  const veille = {
    id: "veille",
    name: "Veille",
    roleDescription: "Textes publiés.",
    avatarSeed: "tete-03",
  };
  const id = "agent_42";
  const proposition = {
    agentId: id,
    title: "Synthétiser",
    message: "Faites une synthèse.",
  };
  accueil = {
    ...ACCUEIL,
    collegues: [
      ...ACCUEIL.collegues,
      { ...veille, id: "general-assistant", name: "General Assistant" },
      veille,
      { ...veille, id, catalogue: true, rangCatalogue: 0 },
    ],
    propositions: [proposition],
    retenues: [proposition],
    generales: false,
    depart: [id],
  };
  const view = open("/onboarding?step=colleagues");
  const list = await view.findByRole("list", { name: "Your Bots" });
  expect(within(list).getAllByRole("radio")).toHaveLength(4);
  expect(within(list).getByRole("radio", { checked: true })).toHaveProperty(
    "value",
    "chef-equipe",
  );
  expect(within(list).queryByText("Veille")).toBeNull();
  expect(within(list).getByText("Veille (catalogue)")).toBeTruthy();
  const user = userEvent.setup({ document });
  await user.click(await ready(view, "Show all 5 Bots"));
  await user.click(within(list).getByText("Veille"));
  await user.click(await ready(view, "Show fewer Bots"));
  expect(within(list).getByRole("radio", { checked: true })).toHaveProperty(
    "value",
    "veille",
  );
  expect(within(list).queryByText("Veille (catalogue)")).toBeNull();
  await user.click(await ready(view, "Show all 5 Bots"));
  await user.click(within(list).getByText("Veille (catalogue)"));
  await user.click(await ready(view, "Show fewer Bots"));
  expect(within(list).getByText("General Assistant")).toBeTruthy();
  expect(within(list).getByText("Team Lead")).toBeTruthy();
  await user.click(await ready(view, "Message Veille (catalogue)"));
  await waitFor(() =>
    expect(view.router.state.location.search).toEqual({ agent: id }),
  );
  expect(requested).toContain("/api/channels/current?agentId=agent_42");
  expect(requested).not.toContain("/api/channels/current?agentId=veille");
});

test("une installation visible garde sa place même sans proposition disponible", async () => {
  accueil = {
    ...ACCUEIL,
    collegues: [
      ...ACCUEIL.collegues,
      ...["general-assistant", "archives", "veille"].map((id) => ({
        id,
        name: id,
        avatarSeed: id,
        roleDescription: "",
      })),
      {
        id: "agent_7",
        name: "Suivi",
        avatarSeed: "suivi",
        roleDescription: "Dossiers",
        catalogue: true,
      },
    ],
  };
  const view = open("/onboarding?step=colleagues");
  const list = await view.findByRole("list", { name: "Your Bots" });
  expect(within(list).getAllByRole("radio")).toHaveLength(4);
  expect(within(list).getByText("Suivi")).toBeTruthy();
  expect(within(list).getByText("general-assistant")).toBeTruthy();
  expect(requested.some((path) => path.includes("/api/admin/catalogue"))).toBe(
    false,
  );
});

test("showing everyone and choosing by keyboard keeps that choice in the short list", async () => {
  accueil = {
    ...ACCUEIL,
    collegues: [
      ...ACCUEIL.collegues,
      ...["Alice", "Bruno", "Chloé"].map((name) => ({
        id: name,
        name,
        roleDescription: "",
        avatarSeed: name,
      })),
    ],
  };
  const view = open("/onboarding?step=colleagues");
  const user = userEvent.setup({ document });
  const more = await ready(view, "Show all 5 Bots");
  await user.click(more);
  const choice = view.getByRole("radio", { name: "Chloé" });
  choice.focus();
  await user.keyboard(" ");
  expect(await ready(view, "Message Chloé")).toBeTruthy();
  await user.click(more);
  expect(view.getAllByRole("radio")).toHaveLength(4);
  expect(view.getByRole("radio", { checked: true })).toHaveProperty(
    "value",
    "Chloé",
  );
  await user.click(await skipButton(view));
  await waitFor(() => expect(view.getByText("Home")).toBeTruthy(), {
    timeout: 3000,
  });
});

/*
 * « PASSER » À CHAQUE ÉTAPE, AVEC LE VRAI BOUTON (spec 03 §1) : il va à l'étape suivante sans rien
 * faire de ce qu'elle propose. Sur Bienvenue, aucune écriture des validations ; sur le nom, aucun
 * nom ; sur la dernière, l'accueil se termine sur la page d'accueil, sans conversation.
 */
test("Skip on Welcome moves on and writes nothing to approvals", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, `Welcome to ${PRODUCT}`);
  await view.findByRole("switch", { name: "Extra vigilant" });

  fireEvent.click(await skipButton(view));

  await heading(view, "What should we call you?");
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expect(askFirstChanges).toEqual([]);
  expect(askFirst).toBe(false);
});

test("Skip on the name step moves on without saving a name", async () => {
  const view = open("/onboarding?step=name");
  await heading(view, "What should we call you?");

  fireEvent.click(await skipButton(view));

  await heading(view, "Your Bots");
  expect(named).toBeNull();
  expect(requested).not.toContain("/api/me/profile");
});

test("Skip on Your Bots finishes onboarding and opens Home, without a conversation", async () => {
  const view = open("/onboarding?step=colleagues");
  await heading(view, "Your Bots");

  fireEvent.click(await skipButton(view));

  await waitFor(() => expect(view.getByText("Home")).toBeTruthy(), {
    timeout: 3000,
  });
  expect(completed).toBe(true);
  expect(view.router.state.location.pathname).toBe("/");
});

/*
 * GARDER DEUX OU TROIS COLLÈGUES (#1055). Sous la liste, un groupe de cases épingle les collègues
 * choisis dans la barre de gauche, trois au plus, quand la personne presse le bouton de l'étape, et
 * avant que l'accueil soit terminé. « Passer » n'épingle rien.
 */

const SEPT = {
  ...ACCUEIL,
  collegues: [
    ...ACCUEIL.collegues,
    ...["finance", "archives", "watch", "general-assistant", "records"].map(
      (id) => ({
        id,
        name: id === "general-assistant" ? "General Assistant" : id,
        roleDescription: `Role ${id}`,
        avatarSeed: id,
      }),
    ),
  ],
};

/*
 * Escouade (#1556) : le choix « à qui écrire » est un groupe de boutons radio nommé (RGAA 11.5 et
 * 11.6), comme les cases de la barre juste en dessous. Tous les radios de l'étape y sont, ceux de la
 * liste complète compris, et aucun n'est dans le groupe des cases.
 */
test("the Bot to message is chosen in a named group of radio buttons", async () => {
  accueil = SEPT;
  const view = open("/onboarding?step=colleagues");
  const choice = await view.findByRole("group", {
    name: "Choose who to message",
  });
  const keep = view.getByRole("group", { name: "Keep in your sidebar" });
  expect(within(choice).getAllByRole("radio")).toHaveLength(4);
  expect(view.getAllByRole("radio")).toHaveLength(4);
  expect(within(keep).queryAllByRole("radio")).toHaveLength(0);
  expect(within(choice).getByRole("radio", { checked: true })).toBeTruthy();
  // La légende est le premier enfant du groupe, sans quoi elle ne le nomme pas.
  expect(choice.tagName).toBe("FIELDSET");
  expect(choice.firstElementChild?.tagName).toBe("LEGEND");

  const user = userEvent.setup({ document });
  await user.click(await ready(view, "Show all 7 Bots"));
  expect(within(choice).getAllByRole("radio")).toHaveLength(7);
  expect(view.getAllByRole("radio")).toHaveLength(7);
});

test("Keep in your sidebar pins up to three Bots, before onboarding is finished", async () => {
  accueil = SEPT;
  const view = open("/onboarding?step=colleagues");
  const group = await view.findByRole("group", {
    name: "Keep in your sidebar",
  });
  // Rien n'est coché d'avance ; l'aide dit la limite et reste liée au groupe.
  const boxes = within(group).getAllByRole("checkbox");
  expect(boxes).toHaveLength(4);
  expect(boxes.filter((box) => (box as HTMLInputElement).checked)).toEqual([]);
  expect(view.getByText(/^3 Bots at most\./).id).toBe(
    group.getAttribute("aria-describedby") ?? "",
  );

  const user = userEvent.setup({ document });
  await user.click(within(group).getByLabelText("General Assistant"));
  await user.click(within(group).getByLabelText("Mail"));
  // Tout montrer garde les cases cochées et en ajoute.
  await user.click(view.getByRole("button", { name: "Show all 7 Bots" }));
  await user.click(within(group).getByLabelText("archives"));
  expect(
    within(group)
      .getAllByRole("checkbox")
      .filter((box) => !(box as HTMLInputElement).checked)
      .every((box) => (box as HTMLInputElement).disabled),
  ).toBe(true);
  expect(pins).toEqual([]);

  await user.click(await ready(view, "Message Team Lead"));
  await waitFor(() => expect(view.getByText("New conversation")).toBeTruthy(), {
    timeout: 3000,
  });
  expect(pins).toEqual([
    { agentId: "general-assistant", pinned: true, completed: false },
    { agentId: "courrier", pinned: true, completed: false },
    { agentId: "archives", pinned: true, completed: false },
  ]);
  expect(completed).toBe(true);
});

test("Skip on Your Bots pins nothing, even what was ticked", async () => {
  accueil = SEPT;
  const view = open("/onboarding?step=colleagues");
  const group = await view.findByRole("group", {
    name: "Keep in your sidebar",
  });
  fireEvent.click(within(group).getByLabelText("General Assistant"));
  fireEvent.click(await skipButton(view));
  await waitFor(() => expect(view.getByText("Home")).toBeTruthy(), {
    timeout: 3000,
  });
  expect(pins).toEqual([]);
});

test("a pin that fails says so, stays, does not finish, and can be pressed again", async () => {
  accueil = SEPT;
  pinFail = true;
  const view = open("/onboarding?step=colleagues");
  const group = await view.findByRole("group", {
    name: "Keep in your sidebar",
  });
  fireEvent.click(within(group).getByLabelText("General Assistant"));
  fireEvent.click(await ready(view, "Message Team Lead"));
  expect(
    (
      await view.findByText(
        "Couldn't keep these Bots in your sidebar. Try again, or skip: you can pin them later.",
      )
    ).getAttribute("role"),
  ).toBe("alert");
  expect(completed).toBe(false);

  pinFail = false;
  fireEvent.click(await ready(view, "Message Team Lead"));
  await waitFor(() => expect(view.getByText("New conversation")).toBeTruthy(), {
    timeout: 3000,
  });
  expect(pins).toEqual([
    { agentId: "general-assistant", pinned: true, completed: false },
  ]);
});

test("a ticked Bot stays in the group when the list is folded again", async () => {
  accueil = SEPT;
  const view = open("/onboarding?step=colleagues");
  const group = await view.findByRole("group", {
    name: "Keep in your sidebar",
  });
  // `archives` n'est pas dans la liste courte : on déplie, on coche, on replie.
  expect(within(group).queryByLabelText("archives")).toBeNull();
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: "Show all 7 Bots" }));
  await user.click(within(group).getByLabelText("archives"));
  await user.click(view.getByRole("button", { name: "Show fewer Bots" }));
  const archives = within(group).getByLabelText("archives") as HTMLInputElement;
  expect(archives.checked).toBe(true);
  // Les autres collègues hors de la liste courte, eux, sont repliés.
  expect(within(group).queryByLabelText("records")).toBeNull();
});

test("a pin that fails, then Skip: the pin's alert goes, and a failed finish says its own words", async () => {
  accueil = SEPT;
  pinFail = true;
  completeFail = true;
  const view = open("/onboarding?step=colleagues");
  const group = await view.findByRole("group", {
    name: "Keep in your sidebar",
  });
  fireEvent.click(within(group).getByLabelText("General Assistant"));
  fireEvent.click(await ready(view, "Message Team Lead"));
  await view.findByText(
    "Couldn't keep these Bots in your sidebar. Try again, or skip: you can pin them later.",
  );

  fireEvent.click(await skipButton(view));
  expect(
    (
      await view.findByText("Couldn't finish setting up. Try again.")
    ).getAttribute("role"),
  ).toBe("alert");
  expect(
    view.queryByText(
      "Couldn't keep these Bots in your sidebar. Try again, or skip: you can pin them later.",
    ),
  ).toBeNull();
  expect(completed).toBe(false);
  expect(pins).toEqual([]);

  // La fin réussit ensuite : aucune alerte périmée ne reste.
  completeFail = false;
  fireEvent.click(await skipButton(view));
  await waitFor(() => expect(view.getByText("Home")).toBeTruthy(), {
    timeout: 3000,
  });
  expect(view.queryByRole("alert")).toBeNull();
});

test("with a single Bot there is nothing to keep, and no group", async () => {
  accueil = { ...ACCUEIL, collegues: ACCUEIL.collegues.slice(0, 1) };
  const view = open("/onboarding?step=colleagues");
  await view.findByRole("list", { name: "Your Bots" });
  expect(
    view.queryByRole("group", { name: "Keep in your sidebar" }),
  ).toBeNull();
});

/*
 * L'ÉTAPE RETIRÉE NE REVIENT PAS (#25). Elle portait le numéro 2 et l'identifiant `selfhost` : une
 * adresse gardée ou une place enregistrée avant son retrait ouvre Welcome, et rien ne réécrit 2.
 */

test.each([
  ["in the address", "/onboarding?step=selfhost", 0],
  ["saved", "/onboarding", 2],
])(
  "the retired demo step %s opens Welcome, and is never saved again",
  async (_label, path, stored) => {
    saved = stored;
    const view = open(path);

    expect(await heading(view, `Welcome to ${PRODUCT}`)).toBeTruthy();
    await waitFor(() => expect(searchOf(view).step).toBe("welcome"));
    await waitFor(() => expect(saved).toBe(1));
    expect(saves).not.toContain(2);
    expectNoDemoStep(view);
  },
);

/*
 * A NAME ALREADY KNOWN IS NOT ASKED FOR. The name step leaves the list, and the last step left
 * finishes onboarding in its place.
 */

test("somebody whose name is known reaches the starter conversation in two clicks", async () => {
  named = "Maya";
  const view = open("/onboarding?step=welcome");
  await heading(view, `Welcome to ${PRODUCT}`);

  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expect(footerButtons(view)).toEqual(["Skip", "Continue"]);
  expect(view.getByRole("progressbar").getAttribute("aria-valuemax")).toBe("2");
  expectNoDemoStep(view);

  fireEvent.click(await continueButton(view));
  await heading(view, "Your Bots");
  fireEvent.click(await ready(view, "Message Team Lead"));

  await waitFor(() => expect(completed).toBe(true));
  await waitFor(() => expect(view.getByText("New conversation")).toBeTruthy(), {
    timeout: 3000,
  });
  expect(view.router.state.location.search).toEqual({ agent: "chef-equipe" });
});

test("a name step in the address, once the name is known, opens the last step there is", async () => {
  named = "Maya";
  const view = open("/onboarding?step=name");

  expect(await heading(view, "Your Bots")).toBeTruthy();
  await waitFor(() => expect(searchOf(view).step).toBe("colleagues"));
  expect(
    view.queryByRole("heading", { name: "What should we call you?" }),
  ).toBe(null);
});

test("a completion that fails on the last step says so, stays, and can be pressed again", async () => {
  named = "Maya";
  completeFail = true;
  const view = open("/onboarding?step=colleagues");
  await heading(view, "Your Bots");

  fireEvent.click(await ready(view, "Message Team Lead"));

  expect(
    (
      await view.findByText("Couldn't finish setting up. Try again.")
    ).getAttribute("role"),
  ).toBe("alert");
  expect(completed).toBe(false);
  expect(view.queryByText("Home")).toBeNull();

  completeFail = false;
  fireEvent.click(await ready(view, "Message Team Lead"));
  await waitFor(() => expect(view.getByText("New conversation")).toBeTruthy(), {
    timeout: 3000,
  });
});

/*
 * RIEN HORS DU DÉPLOIEMENT (#25). L'accueil de l'amont intégrait le calendrier de réservation d'un
 * tiers (Calendly) et renvoyait vers la page commerciale de l'éditeur d'origine. Les étapes de
 * l'accueil ne chargent plus de ressource venue d'ailleurs : ni dans ce qu'elles dessinent, ni dans
 * ce qu'elles demandent au réseau par `fetch`, ni dans le code de l'app qu'elles importent.
 * L'enveloppe de l'application (`index.html`, `__root.tsx`, `_authed.tsx`), commune à toutes les
 * pages, n'est pas rendue ici.
 */

test("no step of onboarding loads anything from outside the deployment", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, `Welcome to ${PRODUCT}`);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expectNothingOutside();

  fireEvent.click(await continueButton(view));
  await heading(view, "What should we call you?");
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expectNothingOutside();

  fireEvent.click(await skipButton(view));
  await heading(view, "Your Bots");
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expectNothingOutside();
  // Something was asked of the deployment, so the check on requests is not empty-handed.
  expect(requested).toContain("/api/me");
});

test("the check above sees an address outside the deployment, and an embedded page", () => {
  const probe = document.createElement("div");
  probe.innerHTML = [
    '<img src="/icons/escouade.svg">',
    '<img src="data:image/png;base64,AAAA">',
    '<a href="#main"></a>',
    '<img srcset="/a.png 1x, https://cdn.example.org/a.png 2x">',
    '<iframe src="https://calendly.com/d/x"></iframe>',
    '<span style="background-image: url(https://fonts.example.org/f.woff2)"></span>',
    '<style>@import "https://css.example.org/a.css"; .x { background: url(/local.png) }</style>',
    '<a href="/aide" ping="/stats https://track.example.org/p"></a>',
  ].join("");
  expect(addressesOutside(probe)).toEqual([
    "https://cdn.example.org/a.png",
    "https://calendly.com/d/x",
    "https://fonts.example.org/f.woff2",
    "https://css.example.org/a.css",
    "https://track.example.org/p",
  ]);
});

/**
 * Le code de l'accueil, et tout ce qu'il importe dans l'app : la route, puis chaque fichier de
 * `app/src` atteint par ses imports (`@/…` ou relatifs), et tout `components/onboarding`. Les
 * paquets (`react`, `motion`…) ne sont pas lus : le test du rendu ci-dessus voit ce qu'ils
 * dessinent et ce qu'ils demandent par `fetch`.
 */
function onboardingSources(): string[] {
  const src = join(import.meta.dir, "..", "src");
  const resolve = (from: string, specifier: string) => {
    const base = specifier.startsWith("@/")
      ? join(src, specifier.slice(2))
      : specifier.startsWith(".")
        ? join(dirname(from), specifier)
        : undefined;
    if (!base) return undefined;
    return [
      base,
      `${base}.ts`,
      `${base}.tsx`,
      join(base, "index.ts"),
      join(base, "index.tsx"),
    ].find(
      (candidate) => existsSync(candidate) && statSync(candidate).isFile(),
    );
  };
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    if (!/\.(ts|tsx)$/.test(file)) return;
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(
      /\bfrom\s+["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)|\bimport\s+["']([^"']+)["']/g,
    )) {
      const found = resolve(file, match[1] ?? match[2] ?? match[3] ?? "");
      if (found) visit(found);
    }
  };
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory)) {
      const path = join(directory, entry);
      if (statSync(path).isDirectory()) walk(path);
      else visit(path);
    }
  };
  visit(join(src, "routes", "_authed", "onboarding.tsx"));
  walk(join(src, "components", "onboarding"));
  return [...seen].map((file) => relative(src, file).replaceAll("\\", "/"));
}

/** Les seules adresses permises : les espaces de noms XML d'un SVG, qui ne se chargent pas. */
const XML_NAMESPACES = [
  "http://www.w3.org/2000/svg",
  "http://www.w3.org/1999/xlink",
];

/**
 * Les adresses absolues qu'un code source nomme, hors commentaires : un lien de documentation dans
 * un commentaire ne charge rien. Seuls les commentaires de bloc et les lignes qui commencent par
 * `//` sont retirés ; un commentaire en fin de ligne de code est lu, au risque d'un faux positif.
 */
function addressesInCode(text: string): string[] {
  const code = text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  return [...code.matchAll(/\b(?:https?|wss?):\/\/[^\s"'`)<>\\]+/g)]
    .map((match) => match[0])
    .filter(
      (address) =>
        !XML_NAMESPACES.some((allowed) => address.startsWith(allowed)),
    );
}

test("the code check reads code, not comments, and allows only SVG namespaces", () => {
  expect(
    addressesInCode(
      [
        "/** Voir https://docs.example.org/a. */",
        "// https://docs.example.org/b",
        '{/* <a href="https://docs.example.org/c"> */}',
        'const svg = "http://www.w3.org/2000/svg";',
        'const page = "https://calendly.com/d/x";',
        "const socket = `wss://live.example.org/s`;",
        "fetch('http://api.example.org/c'); // https://docs.example.org/d",
      ].join("\n"),
    ),
  ).toEqual([
    "https://calendly.com/d/x",
    "wss://live.example.org/s",
    "http://api.example.org/c",
    "https://docs.example.org/d",
  ]);
});

test("no code onboarding runs names an address outside the deployment", () => {
  const sources = onboardingSources();
  // The walk reached the steps and what they draw, so an empty answer means something.
  for (const file of [
    "routes/_authed/onboarding.tsx",
    "components/onboarding/onboarding-wizard.tsx",
    "components/onboarding/name-step.tsx",
    "components/onboarding/welcome-step.tsx",
    "components/onboarding/colleagues-step.tsx",
    "components/onboarding/demos/intro-reel.tsx",
    "lib/onboarding/mutations.ts",
  ])
    expect(sources).toContain(file);

  const src = join(import.meta.dir, "..", "src");
  const found: string[] = [];
  for (const file of sources)
    for (const address of addressesInCode(
      readFileSync(join(src, file), "utf8"),
    ))
      found.push(`${file}: ${address}`);
  expect(found).toEqual([]);
});
