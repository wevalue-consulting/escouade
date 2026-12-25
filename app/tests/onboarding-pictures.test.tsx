import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { DEMO_BEAT_MS } from "@/components/onboarding/demo-stage";
import { ComputerDemo } from "@/components/onboarding/demos/computer-demo";
import { IntroReel } from "@/components/onboarding/demos/intro-reel";
import { TeamDemo } from "@/components/onboarding/demos/team-demo";
import {
  CHARACTER_MS,
  WELCOME_REQUEST,
  WelcomeDemo,
  WelcomeScene,
} from "@/components/onboarding/demos/welcome-demo";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { settleReactWork } from "./settle-react-work";

/**
 * Onboarding's pictures are pictures, and look it: nothing inside can be reached or hovered, their
 * colours are muted, and what they draw of a control is not the app's own button. Welcome plays
 * three of them in turn as one reel, and leaves the Bot computer's out where there is none.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** The team picture reads the Bots, so it gets a client that already holds the list, empty by default. */
function withQueries(children: ReactNode, agents: AgentProfile[] = []) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(agentKeys.list(false), agents);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const PICTURES: Array<[string, () => ReactNode]> = [
  ["The Welcome", () => <WelcomeDemo />],
  ["The Bot computer", () => <ComputerDemo />],
  ["The team", () => <TeamDemo />],
];

for (const [name, picture] of PICTURES) {
  test(`${name} picture is inert, muted, and offers nothing to press or hover`, () => {
    const view = render(withQueries(picture()));

    const image = view.getByRole("img");
    const drawn = image.firstElementChild as HTMLElement;
    expect(drawn.hasAttribute("inert")).toBe(true);
    expect(drawn.className).toContain("pointer-events-none");
    expect(drawn.className).toContain("saturate-75");
    expect(
      drawn.querySelectorAll("button, a, input, textarea, [tabindex]"),
    ).toHaveLength(0);
    // No hover state, and no fill of the app's own primary button.
    for (const element of drawn.querySelectorAll("*")) {
      const classes = element.getAttribute("class") ?? "";
      expect(classes).not.toContain("hover:");
      expect(classes).not.toMatch(/(^|\s)bg-primary(\s|$)/);
    }
  });
}

/** The scenes the reel plays, read from its dots, one a scene. */
const dots = (view: ReturnType<typeof render>) =>
  view.container.querySelectorAll("[data-intro-reel] > [aria-hidden] > span");

test("the intro reel plays three scenes, starting with the welcome, captioned in words", () => {
  const view = render(withQueries(<IntroReel />));

  expect(dots(view)).toHaveLength(3);
  const scene = view.container.querySelector("[data-scene]");
  expect(scene?.getAttribute("data-scene")).toBe("welcome");
  expect(
    view.getByText(
      "Ask in plain words. A Bot does the work and tells you when it's done.",
    ),
  ).toBeTruthy();
  // A picture and its caption: nothing in the reel to press.
  expect(
    view.container.querySelectorAll("button, a, input, textarea, [tabindex]"),
  ).toHaveLength(0);
});

test("without a Bot computer, the intro reel plays two scenes", () => {
  const view = render(withQueries(<IntroReel computer={false} />));

  expect(dots(view)).toHaveLength(2);
  expect(view.container.querySelector('[data-scene="computer"]')).toBeNull();
});

/*
 * Escouade (#184, spec 10 §2) : les images de l'accueil dessinent des têtes de collègues IA, et plus
 * l'orbe d'OpenBot. Décoratives : leur conteneur est caché aux lecteurs d'écran, l'image dit ce
 * qu'elle montre.
 */

/** Les têtes qu'une image dessine. */
const faces = (view: ReturnType<typeof render>) =>
  Array.from(view.container.querySelectorAll<HTMLElement>("[data-demo-face]"));
const stateOf = (face: HTMLElement) =>
  face
    .querySelector("[data-colleague-state]")
    ?.getAttribute("data-colleague-state");

/** Une tête décorative de collègue IA, et aucune orbe. */
function expectDecorativeFaces(view: ReturnType<typeof render>) {
  for (const face of faces(view)) {
    expect(face.getAttribute("aria-hidden")).toBe("true");
    expect(face.querySelector("svg.colleague-face")).not.toBeNull();
  }
  expect(view.container.querySelector(".agent-orb")).toBeNull();
}

test("Bienvenue dessine la tête des démonstrations : au repos, réfléchit, a fini", () => {
  const view = render(withQueries(<WelcomeDemo />));
  expect(faces(view)).toHaveLength(1);
  expect(faces(view)[0]?.getAttribute("data-demo-face")).toBe("tete-06");
  expectDecorativeFaces(view);
  cleanup();

  for (const [beat, state] of [
    [0, "idle"],
    [1, "thinking"],
    [2, "done"],
  ] as const) {
    const scene = render(
      <WelcomeScene beat={beat} playing={false} reduced={false} />,
    );
    const [face] = faces(scene);
    expect(face?.getAttribute("data-demo-face")).toBe("tete-06");
    expect(face && stateOf(face)).toBe(state);
    cleanup();
  }
});

test("l'ordinateur dessine la tête des démonstrations, au travail", () => {
  const view = render(withQueries(<ComputerDemo />));
  expect(faces(view)).toHaveLength(1);
  const [face] = faces(view);
  expect(face?.getAttribute("data-demo-face")).toBe("tete-06");
  expect(face && stateOf(face)).toBe("working");
  expectDecorativeFaces(view);
});

/** Un collègue IA partagé par quelqu'un d'autre, tel que la liste le donne. */
function shared(id: string, name: string, avatarSeed: string): AgentProfile {
  // Seuls ces champs comptent pour l'image ; le reste de la fiche n'est pas lu.
  const agent: Partial<AgentProfile> = {
    id,
    name,
    title: "",
    avatarSeed,
    visibility: "public",
    mine: false,
  };
  return agent as AgentProfile;
}

const TEAM = [
  shared("courrier", "Courrier", "tete-02"),
  shared("veille", "Veille", "tete-03"),
  shared("subventions", "Subventions", "tete-04"),
  shared("chef-equipe", "Chef d'équipe", "tete-19"),
];

test("l'équipe dessine la tête de chaque collègue IA, dans l'ordre de la liste, sans pastille du béret", () => {
  const view = render(withQueries(<TeamDemo />, TEAM));
  const cards = Array.from(
    view.container.querySelectorAll<HTMLElement>("[data-team-card]"),
  );
  // Escouade (spec 16) : plus de tri ; quatre collègues partagés, les trois premiers de la liste.
  expect(cards.map((card) => card.getAttribute("data-team-card"))).toEqual([
    "courrier",
    "veille",
    "subventions",
  ]);
  expect(
    faces(view).map((face) => face.getAttribute("data-demo-face")),
  ).toEqual(["tete-02", "tete-03", "tete-04"]);
  expectDecorativeFaces(view);
  expect(view.container.querySelector('[data-mark="team-lead"]')).toBeNull();
});

test("l'équipe met au travail un collègue à la fois, et tous au repos quand l'image ne joue pas", () => {
  const view = render(withQueries(<TeamDemo />, TEAM));
  const states = () => faces(view).map(stateOf);
  // L'image joue : le collègue de ce temps est au travail, les autres au repos.
  expect(states()).toEqual(["working", "idle", "idle"]);

  const hidden = Object.getOwnPropertyDescriptor(Document.prototype, "hidden");
  try {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => true,
    });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(states()).toEqual(["idle", "idle", "idle"]);
  } finally {
    Reflect.deleteProperty(document, "hidden");
    if (hidden) Object.defineProperty(Document.prototype, "hidden", hidden);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
  }
});

test("sans collègue partagé, l'équipe montre trois exemples, sans pastille du béret", () => {
  const view = render(withQueries(<TeamDemo />));
  expect(faces(view)).toHaveLength(3);
  expectDecorativeFaces(view);
  expect(view.container.querySelector('[data-mark="team-lead"]')).toBeNull();
});

/** Escouade (#2231) : un travail d'agent public, et non un restaurant à trouver. */
test("the welcome shows public-service work, typed whole before it is handed off", () => {
  expect(WELCOME_REQUEST).toBe(
    "Draft the minutes of this morning's department meeting.",
  );
  const view = render(<WelcomeScene beat={2} playing reduced={false} />);
  expect(view.getByText("Minutes ready to review")).toBeTruthy();
  const source = readFileSync(
    new URL(
      "../src/components/onboarding/demos/welcome-demo.tsx",
      import.meta.url,
    ),
    "utf8",
  );
  const francais = /WELCOME_REQUEST = t\(\s*"([^"]+)"/.exec(source)?.[1] ?? "";
  expect(francais).toContain("compte rendu de la réunion de service");
  expect(source).toContain('t("Compte rendu prêt à relire"');
  for (const texte of [francais, WELCOME_REQUEST])
    expect(texte.length * CHARACTER_MS).toBeLessThan(DEMO_BEAT_MS);
});
