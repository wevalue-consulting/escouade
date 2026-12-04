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
import { appConfig } from "@/lib/generated/application-config";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as OnboardingRoute } from "@/routes/_authed/onboarding";
import { settleReactWork } from "./settle-react-work";

/** Le nom du produit vient du paquet de déploiement (Escouade par défaut). */
const PRODUCT = appConfig.brand.productName;

/**
 * Where somebody is in onboarding lives in the address: `?step=<id>`. A reload stays on the step,
 * browser Back walks back one, and every move is saved, so arriving without a step opens the one
 * they were on. There are two steps at most: Welcome, and the name, which is left out once the name
 * is known. The last step's button is the way out: it completes onboarding, plays its finish and
 * opens the app.
 *
 * Escouade : l'étape « Réserver une démonstration » de l'amont (OpenBot for Business, calendrier
 * Calendly intégré) est retirée (#25), y compris pour une personne qui essaie Escouade seule
 * (`localEvaluation`). Aucune étape ne charge de ressource hors du déploiement.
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

const originalFetch = globalThis.fetch;
let saved: number;
let saves: number[];
let completed: boolean;
let completeFail: boolean;
let named: string | null;
/**
 * What `/api/capabilities` says: true for somebody trying it alone (single-user mode), the only
 * person the retired demo step was ever shown to. The route no longer asks.
 */
let localEvaluation: boolean;
/** What `GET /api/setup` answers. */
let checklist: { audience: string; rows: unknown[] };
/** Ask before making changes, as `GET /api/approvals` says it, and every change asked for. */
let askFirst: boolean;
let askFirstChanges: unknown[];
/** Every address the page fetched, as it asked for it. */
let requested: string[];
const defaults = queryClient.getDefaultOptions();

beforeEach(() => {
  // Another file's screens may have cached the signed-in person in the app's one query client.
  queryClient.clear();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retry: false },
    mutations: { ...defaults.mutations, retry: false },
  });
  saved = 0;
  saves = [];
  completed = false;
  completeFail = false;
  named = null;
  localEvaluation = false;
  checklist = {
    audience: "admin",
    rows: [{ ...NO_COMPUTER, status: "ready", ready: true }],
  };
  askFirst = false;
  askFirstChanges = [];
  requested = [];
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
        return Response.json({ localEvaluation });
      if (path.startsWith("/api/agents"))
        return Response.json({ agents: [BOT] });
      if (path === "/api/setup") return Response.json({ checklist });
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
      authedRoute.addChildren([homeRoute, wired]),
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

test("Continue adds a step to the address and to history, and saves it", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, `Welcome to ${PRODUCT}`);

  fireEvent.click(await continueButton(view));

  await heading(view, "What should we call you?");
  expect(searchOf(view).step).toBe("name");
  expect(view.history.length).toBe(2);
  await waitFor(() => expect(saves).toContain(3));
});

test("an organization's person has two steps: Welcome, then the name", async () => {
  const view = open("/onboarding?step=welcome");
  await heading(view, `Welcome to ${PRODUCT}`);

  expect(stepNames(await openSteps(view))).toEqual([
    `Welcome to ${PRODUCT}`,
    "What should we call you?",
  ]);
});

// #25 : l'amont ajoutait ici « Réserver une démonstration », et seulement pour cette personne-là.
test("somebody trying it alone has the same two steps, and is never offered a demo", async () => {
  localEvaluation = true;
  const view = open("/onboarding?step=welcome");
  await heading(view, `Welcome to ${PRODUCT}`);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));

  expect(view.getByRole("progressbar").getAttribute("aria-valuemax")).toBe("2");
  expect(stepNames(await openSteps(view))).toEqual([
    `Welcome to ${PRODUCT}`,
    "What should we call you?",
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
      "2",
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
    if (searchOf(view).step === "name") break;
    const step = searchOf(view).step;
    fireEvent.click(await continueButton(view));
    await waitFor(() => expect(searchOf(view).step).not.toBe(step));
  }
  expect(seen).toEqual([`Welcome to ${PRODUCT}`, "What should we call you?"]);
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
    "Require your approval for every change to your apps, websites, and files, including routine edits and updates.",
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
test("Get started on the name step saves the name, finishes, plays the orb's finish, then opens the app", async () => {
  const view = open("/onboarding?step=name");
  await heading(view, "What should we call you?");
  // The frame's primary is the name form's Get started, not a Continue.
  expect(view.queryByRole("button", { name: "Continue" })).toBeNull();
  // Under the orb: on a phone the picture comes first.
  expect(
    view.container.querySelector("[data-onboarding-demo]")?.className,
  ).toContain("row-start-2");

  await userEvent.setup({ document }).type(view.getByLabelText("Name"), "Maya");
  fireEvent.click(view.getByRole("button", { name: "Get started" }));

  await waitFor(() =>
    expect(
      view.container.querySelector(
        '[data-onboarding-finish] [data-state="done"]',
      ),
    ).not.toBeNull(),
  );
  expect(named).toBe("Maya");
  expect(completed).toBe(true);
  expect(view.queryByText("Home")).toBeNull();
  // While the orb finishes, the button says what has happened.
  expect(
    view.getByRole("button", { name: "All set" }).hasAttribute("data-done"),
  ).toBe(true);
  await waitFor(() => expect(view.getByText("Home")).toBeTruthy(), {
    timeout: 3000,
  });
});

/*
 * L'ÉTAPE RETIRÉE NE REVIENT PAS (#25). Elle portait le numéro 2 et l'identifiant `selfhost` : une
 * adresse gardée ou une place enregistrée avant son retrait ouvre Welcome, et rien ne réécrit 2.
 */

test.each([
  ["in the address", "/onboarding?step=selfhost", 0],
  ["saved", "/onboarding", 2],
])(
  "the retired demo step %s opens Welcome, even for somebody trying it alone, and is never saved again",
  async (_label, path, stored) => {
    localEvaluation = true;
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

test.each([
  ["an organization's person", false],
  ["somebody trying it alone", true],
])(
  "%s whose name is known sees only Welcome, and Get started opens the app",
  async (_who, alone) => {
    named = "Maya";
    localEvaluation = alone;
    const view = open("/onboarding?step=welcome");
    await heading(view, `Welcome to ${PRODUCT}`);

    const start = await ready(view, "Get started");
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(footerButtons(view)).toEqual(["Get started"]);
    // One step: nothing to say where somebody is.
    expect(view.container.querySelector("[data-onboarding-steps]")).toBeNull();
    expect(view.queryByRole("progressbar")).toBeNull();
    expect(view.queryByRole("button", { name: "Continue" })).toBeNull();
    expectNoDemoStep(view);

    fireEvent.click(start);

    await waitFor(() => expect(completed).toBe(true));
    await waitFor(() => expect(view.getByText("Home")).toBeTruthy(), {
      timeout: 3000,
    });
    expect(view.router.state.location.pathname).toBe("/");
  },
);

test("a name step in the address, once the name is known, opens the last step there is", async () => {
  named = "Maya";
  const view = open("/onboarding?step=name");

  expect(await heading(view, `Welcome to ${PRODUCT}`)).toBeTruthy();
  await waitFor(() => expect(searchOf(view).step).toBe("welcome"));
  expect(
    view.queryByRole("heading", { name: "What should we call you?" }),
  ).toBe(null);
});

test("a completion that fails on the last step says so, stays, and can be pressed again", async () => {
  named = "Maya";
  completeFail = true;
  const view = open("/onboarding?step=welcome");
  await heading(view, `Welcome to ${PRODUCT}`);

  fireEvent.click(await ready(view, "Get started"));

  expect(
    (
      await view.findByText("Couldn't finish setting up. Try again.")
    ).getAttribute("role"),
  ).toBe("alert");
  expect(completed).toBe(false);
  expect(view.queryByText("Home")).toBeNull();

  completeFail = false;
  fireEvent.click(await ready(view, "Get started"));
  await waitFor(() => expect(view.getByText("Home")).toBeTruthy(), {
    timeout: 3000,
  });
});

/*
 * RIEN HORS DU DÉPLOIEMENT (#25). L'accueil de l'amont intégrait le calendrier de réservation d'un
 * tiers (Calendly) et renvoyait vers la page commerciale de l'éditeur d'origine. Aucune page de
 * l'accueil ne charge plus de ressource venue d'ailleurs : ni dans ce qu'elle dessine, ni dans ce
 * qu'elle demande au réseau, ni dans le code qu'elle exécute.
 */

test.each([
  ["an organization's person", false],
  ["somebody trying it alone", true],
])(
  "for %s, no step of onboarding loads anything from outside the deployment",
  async (_who, alone) => {
    localEvaluation = alone;
    const view = open("/onboarding?step=welcome");
    await heading(view, `Welcome to ${PRODUCT}`);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expectNothingOutside();

    fireEvent.click(await continueButton(view));
    await heading(view, "What should we call you?");
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expectNothingOutside();
    // Something was asked of the deployment, so the check on requests is not empty-handed.
    expect(requested).toContain("/api/me");
  },
);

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
 * paquets (`react`, `motion`…) ne sont pas lus : le test du rendu ci-dessus les couvre.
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
