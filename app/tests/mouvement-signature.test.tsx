// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render } from "@testing-library/react";
import { InlineApproval } from "@/components/approvals/inline-approval";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { StaggerItem } from "@/components/layout/stagger";
import {
  EASE_OUT,
  ENTRANCE_RISE_PX,
  ENTRANCE_SECONDS,
  LEAVE_SECONDS,
} from "@/lib/motion";
import {
  PASSAGE,
  passageTypes,
  screenPassage,
  skipPassage,
} from "@/lib/screen-passage";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#536) : le mouvement « Signature ». Un mouvement calme partout, et trois moments en
 * relief : la carte de validation qui arrive, le message envoyé qui monte, la réponse qui se termine.
 *
 * Ce que ce fichier tient sans navigateur : les jetons de theme.css et leur copie pour `motion`, les
 * règles de styles.css (toutes sous `prefers-reduced-motion: no-preference`, seulement l'opacité et
 * `translate`), le choix des passages d'écran, et quel élément prend quelle entrée. Ce qu'en fait un
 * vrai navigateur (les transitions qui partent, la transition de vue, rien sous mouvement réduit, un
 * CLS nul) : `mouvement-signature-navigateur.test.tsx`.
 */

const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");

type Block = { prelude: string; body: string; parents: string[] };

/** Chaque bloc sans bloc dedans, avec les en-têtes des blocs qui l'entourent. */
function blocks(css: string): Block[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const found: Block[] = [];
  const open: { prelude: string; from: number; nested: boolean }[] = [];
  let boundary = 0;
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (char === "{") {
      const parent = open.at(-1);
      if (parent) parent.nested = true;
      open.push({
        prelude: text.slice(boundary, at).trim(),
        from: at + 1,
        nested: false,
      });
      boundary = at + 1;
    } else if (char === "}") {
      const block = open.pop();
      if (block && !block.nested)
        found.push({
          prelude: block.prelude,
          body: text.slice(block.from, at).trim(),
          parents: open.map((outer) => outer.prelude),
        });
      boundary = at + 1;
    } else if (char === ";") {
      boundary = at + 1;
    }
  }
  return found;
}

function declarations(body: string): Map<string, string> {
  return new Map(
    [...body.matchAll(/([\w-]+)\s*:\s*([^;]+);?/g)].map((match) => [
      match[1],
      match[2].trim(),
    ]),
  );
}

const NO_PREFERENCE = "@media (prefers-reduced-motion: no-preference)";

const theme = read("../src/theme.css");
const styles = read("../src/styles.css");

const TOKENS = (() => {
  const block = blocks(theme).find(
    (found) => found.prelude === "@theme static",
  );
  if (!block) throw new Error("theme.css n'a pas de bloc `@theme static`");
  return declarations(block.body);
})();

const milliseconds = (token: string) => {
  const value = TOKENS.get(token);
  if (!value?.endsWith("ms")) throw new Error(`${token}: ${value}`);
  return Number(value.slice(0, -2));
};
const pixels = (token: string) => {
  const value = TOKENS.get(token);
  if (!value?.endsWith("px")) throw new Error(`${token}: ${value}`);
  return Number(value.slice(0, -2));
};

describe("les jetons de mouvement", () => {
  test("ce qui entre paraît en 160 à 180 ms et monte de 4 à 6 px, ce qui sort s'efface plus vite", () => {
    expect(milliseconds("--duration-enter")).toBeGreaterThanOrEqual(160);
    expect(milliseconds("--duration-enter")).toBeLessThanOrEqual(180);
    expect(pixels("--rise-enter")).toBeGreaterThanOrEqual(4);
    expect(pixels("--rise-enter")).toBeLessThanOrEqual(6);
    expect(milliseconds("--duration-leave")).toBeLessThan(
      milliseconds("--duration-enter"),
    );
  });

  test("le ressort est court, en `linear()`, et dépasse un peu avant de se poser", () => {
    expect(milliseconds("--duration-spring")).toBeGreaterThanOrEqual(420);
    expect(milliseconds("--duration-spring")).toBeLessThanOrEqual(500);
    const spring = TOKENS.get("--ease-spring") ?? "";
    expect(spring).toMatch(/^linear\(0,.*, 1\)$/);
    const stops = [...spring.matchAll(/(\d+(?:\.\d+)?)(?: \d+%)?/g)].map(
      (match) => Number(match[1]),
    );
    expect(Math.max(...stops)).toBeGreaterThan(1);
    expect(Math.max(...stops)).toBeLessThan(1.1);
  });

  test("les têtes des collègues IA prennent le même ressort", () => {
    const face = blocks(theme).find(
      (found) =>
        found.prelude === ".colleague-face" &&
        found.body.includes("--colleague-spring"),
    );
    expect(declarations(face?.body ?? "").get("--colleague-spring")).toBe(
      "var(--ease-spring)",
    );
  });

  test("`motion` reçoit les mêmes valeurs que les règles CSS", () => {
    expect(ENTRANCE_SECONDS * 1000).toBe(milliseconds("--duration-enter"));
    expect(LEAVE_SECONDS * 1000).toBe(milliseconds("--duration-leave"));
    expect(ENTRANCE_RISE_PX).toBe(pixels("--rise-enter"));
    expect(TOKENS.get("--ease-calm")).toBe(
      `cubic-bezier(${EASE_OUT.join(", ")})`,
    );
  });

  test("`:root` ne porte toujours que les jetons de shadcn : les jetons de mouvement sont des jetons de Tailwind", () => {
    const root = blocks(theme)
      .filter((found) => found.prelude === ":root")
      .flatMap((found) => [...declarations(found.body).keys()]);
    expect(root.filter((token) => /ease|duration|rise/.test(token))).toEqual(
      [],
    );
  });
});

describe("les règles de mouvement", () => {
  const motion = blocks(styles).filter(
    (found) =>
      /signature-|history-arrive|view-transition/.test(found.prelude) ||
      found.parents.some((parent) => parent === "@starting-style"),
  );

  test("tout ce qui fait bouger attend `prefers-reduced-motion: no-preference`", () => {
    const moving = motion.filter((found) => {
      const said = declarations(found.body);
      return (
        said.has("transition") ||
        (said.get("animation") ?? "none") !== "none" ||
        found.parents.includes("@starting-style") ||
        (said.get("animation-duration") ?? "0s") !== "0s"
      );
    });
    expect(moving.length).toBeGreaterThan(0);
    expect(
      moving.filter((found) => !found.parents.includes(NO_PREFERENCE)),
    ).toEqual([]);
  });

  test("seuls l'opacité et `translate` bougent", () => {
    for (const found of motion) {
      const transition = declarations(found.body).get("transition");
      if (!transition) continue;
      const animated = transition
        .split(",")
        .map((part) => part.trim().split(/\s+/)[0]);
      expect(animated.sort()).toEqual(["opacity", "translate"]);
    }
    for (const found of motion.filter((candidate) =>
      candidate.parents.includes("@starting-style"),
    ))
      expect([...declarations(found.body).keys()].sort()).toEqual([
        "opacity",
        "translate",
      ]);
    const arrive = blocks(styles).find(
      (found) =>
        found.prelude === "from" &&
        found.parents.includes("@keyframes history-arrive"),
    );
    expect([...declarations(arrive?.body ?? "").keys()].sort()).toEqual([
      "opacity",
      "translate",
    ]);
  });

  test("l'entrée calme et le ressort lisent les jetons", () => {
    const rule = (selector: string) =>
      declarations(
        motion.find(
          (found) =>
            found.prelude === selector &&
            !found.parents.includes("@starting-style"),
        )?.body ?? "",
      ).get("transition");
    expect(rule(".signature-enter")).toBe(
      "opacity var(--duration-enter) var(--ease-calm),\n      translate var(--duration-enter) var(--ease-calm)",
    );
    expect(rule(".signature-spring")).toBe(
      "opacity var(--duration-enter) var(--ease-calm),\n      translate var(--duration-spring) var(--ease-spring)",
    );
  });

  test("le décalage d'une ligne n'est lu que sous `no-preference` : sous mouvement réduit, rien n'attend", () => {
    // Posé en ligne, un `transition-delay` retarderait sous mouvement réduit tout changement de style de
    // la ligne : la transition n'y finit jamais, et la classe reste.
    const reading = blocks(styles).filter(
      (found) =>
        !found.prelude.startsWith("@") && found.body.includes("--enter-delay"),
    );
    expect(
      reading.map((found) => [
        found.prelude,
        found.parents.includes(NO_PREFERENCE),
        declarations(found.body).get("transition-delay"),
      ]),
    ).toEqual([[".signature-enter", true, "var(--enter-delay, 0ms)"]]);
  });

  test("le passage d'écran : un fondu croisé court de l'écran entier, aucun groupe à part, rien sous mouvement réduit", () => {
    const passage = ":root:active-view-transition-type(passage)";
    // Aucun élément n'a de groupe à lui : il serait dessiné au-dessus de tout le reste, et cacherait
    // pendant le fondu un avis ou un menu posé sur lui. Ni dans les feuilles, ni dans un composant.
    const src = new URL("../src/", import.meta.url).pathname;
    const named = [
      ...new Bun.Glob("**/*.{css,ts,tsx}").scanSync({ cwd: src }),
    ].filter((file) =>
      /view-transition-name|viewTransitionName/.test(read(`../src/${file}`)),
    );
    expect(named).toEqual([]);
    const group = motion.filter(
      (found) => found.prelude === `${passage}::view-transition-group(root)`,
    );
    const outside = group.find((found) => found.parents.length === 0);
    const inside = group.find((found) => found.parents.includes(NO_PREFERENCE));
    // Le groupe ne bouge pas ; l'ancien et le nouveau prennent sa durée et sa courbe.
    expect(declarations(outside?.body ?? "").get("animation-name")).toBe(
      "none",
    );
    expect(declarations(outside?.body ?? "").get("animation-duration")).toBe(
      "0s",
    );
    expect(declarations(inside?.body ?? "").get("animation-duration")).toBe(
      "var(--duration-enter)",
    );
    expect(
      declarations(inside?.body ?? "").get("animation-timing-function"),
    ).toBe("var(--ease-calm)");
  });
});

describe("le passage d'un écran à l'autre", () => {
  const from = { pathname: "/" };
  const mouse = { reducedMotion: false, touch: false };

  test("seulement quand le chemin change, jamais au premier affichage", () => {
    expect(passageTypes({ pathChanged: true }, mouse)).toBe(false);
    expect(
      passageTypes({ fromLocation: from, pathChanged: false }, mouse),
    ).toBe(false);
    expect(
      passageTypes({ fromLocation: from, pathChanged: true }, mouse),
    ).toEqual([PASSAGE]);
  });

  test("jamais quand le système demande de réduire les animations", () => {
    expect(
      passageTypes(
        { fromLocation: from, pathChanged: true },
        { ...mouse, reducedMotion: true },
      ),
    ).toBe(false);
  });

  test("jamais sur un écran tactile : un doigt touche sans bouger avant, son geste serait perdu", () => {
    expect(
      passageTypes(
        { fromLocation: from, pathChanged: true },
        { ...mouse, touch: true },
      ),
    ).toBe(false);
  });

  describe("selon le navigateur", () => {
    const stubs: { mockRestore(): void }[] = [];
    let css: PropertyDescriptor | undefined;
    beforeAll(() => {
      GlobalRegistrator.register({ url: "http://localhost/" });
      // happy-dom rend `CSS` par un accesseur, qui donne un objet neuf à chaque lecture.
      css = Object.getOwnPropertyDescriptor(globalThis, "CSS");
    });
    afterEach(() => {
      // happy-dom n'a pas de transitions de vue : les propriétés posées par `browser` sont les seules.
      Reflect.deleteProperty(document, "startViewTransition");
      Reflect.deleteProperty(document, "activeViewTransition");
      if (css) Object.defineProperty(globalThis, "CSS", css);
      for (const stub of stubs.splice(0)) stub.mockRestore();
    });
    afterAll(() => {
      GlobalRegistrator.unregister();
    });

    function browser({
      types = true,
      active = true,
      reduce = false,
      touch = false,
    } = {}) {
      Object.defineProperty(document, "startViewTransition", {
        configurable: true,
        value: () => ({}),
      });
      if (active)
        Object.defineProperty(document, "activeViewTransition", {
          configurable: true,
          writable: true,
          value: null,
        });
      Object.defineProperty(globalThis, "CSS", {
        configurable: true,
        value: {
          supports: (query: string) =>
            types && query === "selector(:active-view-transition-type(a))",
        },
      });
      for (const stub of stubs.splice(0)) stub.mockRestore();
      stubs.push(
        spyOn(window, "matchMedia").mockImplementation(
          (query: string) =>
            ({
              matches:
                query === "(prefers-reduced-motion: no-preference)"
                  ? !reduce
                  : query === "(any-pointer: coarse)"
                    ? touch
                    : false,
            }) as MediaQueryList,
        ),
      );
    }

    test("sans transitions de vue, la page change d'un coup", () => {
      expect("startViewTransition" in document).toBe(false);
      expect(screenPassage()).toBe(false);
    });

    test("sans leurs types, aussi : le routeur en ouvrirait une à chaque navigation", () => {
      browser({ types: false });
      expect(screenPassage()).toBe(false);
    });

    test("sans `document.activeViewTransition`, aussi : on ne saurait pas couper le passage pour un clic", () => {
      browser({ active: false });
      expect(screenPassage()).toBe(false);
    });

    test("avec eux, la préférence et l'appareil sont lus à chaque navigation", () => {
      browser();
      const option = screenPassage();
      if (option === false) throw new Error("pas de passage");
      expect(option.types({ fromLocation: from, pathChanged: true })).toEqual([
        PASSAGE,
      ]);
      browser({ reduce: true });
      expect(option.types({ fromLocation: from, pathChanged: true })).toBe(
        false,
      );
      browser({ touch: true });
      expect(option.types({ fromLocation: from, pathChanged: true })).toBe(
        false,
      );
    });

    test("la souris qui bouge coupe le passage, et seulement lui", () => {
      browser();
      const listening = spyOn(document, "addEventListener");
      stubs.push(listening);
      screenPassage();
      expect(
        listening.mock.calls.some(
          ([type, listener, options]) =>
            type === "pointermove" &&
            listener === skipPassage &&
            (options as AddEventListenerOptions).capture === true,
        ),
      ).toBe(true);
      const skipped: string[] = [];
      const transition = (type: string) => ({
        types: new Set([type]),
        skipTransition: () => skipped.push(type),
      });
      Object.assign(document, { activeViewTransition: transition("autre") });
      skipPassage();
      Object.assign(document, { activeViewTransition: transition(PASSAGE) });
      skipPassage();
      Object.assign(document, { activeViewTransition: null });
      skipPassage();
      expect(skipped).toEqual([PASSAGE]);
    });
  });
});

describe("qui prend quelle entrée", () => {
  beforeAll(() => {
    GlobalRegistrator.register({ url: "http://localhost/" });
  });
  afterEach(cleanup);
  afterAll(async () => {
    await settleReactWork();
    GlobalRegistrator.unregister();
  });

  const user = (id: string, text: string): Message => ({
    id,
    role: "user",
    content: text,
  });
  const bot = (id: string, text: string): Message => ({
    id,
    role: "assistant",
    content: text,
  });
  /** La fin d'une transition, comme le navigateur l'envoie (happy-dom n'y met pas `propertyName`). */
  const transitionEnd = (
    element: Element,
    { propertyName }: { propertyName: string },
  ) =>
    act(() => {
      const event = new Event("transitionend", { bubbles: true });
      Object.defineProperty(event, "propertyName", { value: propertyName });
      element.dispatchEvent(event);
    });
  const entry = (container: HTMLElement, id: string) =>
    container.querySelector(
      `[data-message-id="${id}"] [data-slot="message-arriving"]`,
    )?.className ?? "";

  test("le message envoyé monte au ressort, la réponse entre calmement, l'historique ne bouge pas", () => {
    const history = [user("u1", "one"), bot("a1", "two")];
    const view = render(
      <ChatTranscript messages={history} restoring={false} />,
    );
    view.rerender(
      <ChatTranscript
        busy
        messages={[...history, user("u2", "three")]}
        restoring={false}
      />,
    );
    view.rerender(
      <ChatTranscript
        busy
        messages={[...history, user("u2", "three"), bot("a2", "four")]}
        restoring={false}
      />,
    );
    expect(entry(view.container, "u1")).not.toMatch(/signature-/);
    expect(entry(view.container, "a1")).not.toMatch(/signature-/);
    expect(entry(view.container, "u2")).toContain("signature-spring");
    expect(entry(view.container, "a2")).toContain("signature-enter");
    expect(entry(view.container, "a2")).not.toContain("signature-spring");
  });

  test("la réponse qui se termine sous les yeux : ses actions arrivent au ressort", () => {
    const thread = [user("u1", "one"), bot("a1", "two")];
    const view = render(
      <ChatTranscript busy messages={thread} restoring={false} />,
    );
    expect(view.container.querySelector('[data-slot="answer-actions"]')).toBe(
      null,
    );
    view.rerender(<ChatTranscript messages={thread} restoring={false} />);
    expect(
      view.container.querySelector('[data-slot="answer-actions"]')?.className,
    ).toContain("signature-spring");
  });

  test("une réponse déjà finie à l'ouverture garde ses actions, sans mouvement", () => {
    const view = render(
      <ChatTranscript
        messages={[user("u1", "one"), bot("a1", "two")]}
        restoring={false}
      />,
    );
    const actions = view.container.querySelector(
      '[data-slot="answer-actions"]',
    );
    expect(actions).not.toBe(null);
    expect(actions?.className).not.toContain("signature-");
  });

  test("les lignes d'une liste entrent calmement, l'une après l'autre", () => {
    const view = render(
      [0, 1, 2, 20].map((index) => (
        <StaggerItem index={index} key={index}>
          {`row ${index}`}
        </StaggerItem>
      )),
    );
    const rows = [...view.container.children] as HTMLElement[];
    expect(rows.every((row) => row.classList.contains("signature-enter"))).toBe(
      true,
    );
    // Plafonnées à douze : une longue liste ne laisse pas son bas vide. Par une variable, que seule la
    // règle sous `no-preference` lit ; aucun délai en ligne.
    expect(
      rows.map((row) => row.style.getPropertyValue("--enter-delay")),
    ).toEqual(["", "40ms", "80ms", "480ms"]);
    expect(rows.map((row) => row.style.transitionDelay)).toEqual([
      "",
      "",
      "",
      "",
    ]);
  });

  test("une ligne n'entre qu'une fois : sa classe s'en va quand sa montée se termine, et une ligne déplacée ne rejoue rien", () => {
    const view = render(
      <StaggerItem index={2}>
        <button type="button">row</button>
      </StaggerItem>,
    );
    const row = view.container.firstElementChild as HTMLElement;
    // Le fondu finit avant la montée, et la transition d'un enfant remonte : ni l'un ni l'autre ne compte.
    transitionEnd(row, { propertyName: "opacity" });
    transitionEnd(view.getByRole("button"), {
      propertyName: "translate",
    });
    expect(row.classList.contains("signature-enter")).toBe(true);
    transitionEnd(row, { propertyName: "translate" });
    expect(row.classList.contains("signature-enter")).toBe(false);
    expect(row.style.getPropertyValue("--enter-delay")).toBe("");
  });

  test("un message n'entre qu'une fois, lui aussi", () => {
    const view = render(
      <ChatTranscript messages={[user("u1", "one")]} restoring={false} />,
    );
    view.rerender(
      <ChatTranscript
        busy
        messages={[user("u1", "one"), user("u2", "two")]}
        restoring={false}
      />,
    );
    const arriving = view.container.querySelector(
      '[data-message-id="u2"] [data-slot="message-arriving"]',
    ) as HTMLElement;
    expect(arriving.classList.contains("signature-spring")).toBe(true);
    transitionEnd(arriving, { propertyName: "translate" });
    expect(arriving.className).not.toMatch(/signature-/);
  });

  /** Une demande en attente pour l'appel `toolCallId`, créée à `createdAt`. */
  const pendingRequest = (toolCallId: string, createdAt: string) => ({
    id: `r-${toolCallId}`,
    status: "pending",
    createdAt,
    action: {
      actorId: "me",
      botId: "assistant",
      toolRef: "arcade-GoogleCalendar/CreateEvent",
      effect: "write",
      scope: "arcade-GoogleCalendar",
      threadId: "thread-1",
      runId: "run-1",
      toolCallId,
      actionDigest: `digest-${toolCallId}`,
      args: { summary: "Spec review" },
      target: {},
      policy: {
        behaviour: "ask",
        source: "safety",
        reason: "Sending something to other people asks you first.",
        kind: "sending",
      },
    },
  });

  /**
   * Les cartes d'un tour qui a appelé deux fois l'outil d'une application, tous deux en attente : le
   * fil replie les deux appels en une ligne, et `PendingApprovals` monte leurs cartes à côté, une
   * fois la boîte des validations lue. Elle répond 80 ms après l'ouverture du fil, comme au
   * rechargement, quand la barre de gauche n'a pas encore la boîte : l'heure de ses demandes est
   * lue au moment de la réponse (`createdAt`).
   */
  async function cardsReadLate(
    createdAt: () => string,
  ): Promise<HTMLElement[]> {
    const calls = ["call-a", "call-b"];
    const originalFetch = global.fetch;
    global.fetch = (async (input: RequestInfo | URL) => {
      if (String(input) !== "/api/approvals") return Response.json({});
      await new Promise((done) => setTimeout(done, 80));
      const at = createdAt();
      return Response.json({
        enabled: false,
        rules: [],
        teamRules: [],
        questions: [],
        requests: calls.map((id) => pendingRequest(id, at)),
      });
    }) as typeof fetch;
    try {
      const view = render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <CopilotKitProvider>
            <ChatTranscript
              threadId="thread-1"
              messages={[
                user("u1", "Invite Sam and Kim to the spec review."),
                {
                  id: "a1",
                  role: "assistant",
                  content: "",
                  toolCalls: calls.map((id) => ({
                    id,
                    type: "function",
                    function: {
                      name: "mcp__arcade-GoogleCalendar__CreateEvent",
                      arguments: JSON.stringify({ summary: "Spec review" }),
                    },
                  })),
                },
              ]}
              restoring={false}
            />
          </CopilotKitProvider>
        </QueryClientProvider>,
      );
      const cards = await view.findAllByRole(
        "region",
        { name: "Waiting for your approval" },
        { timeout: 2000 },
      );
      expect(cards.length).toBe(2);
      return cards;
    } finally {
      global.fetch = originalFetch;
    }
  }

  /** La carte de validation d'une demande en attente, montée seule. */
  async function approvalCard(): Promise<HTMLElement> {
    const originalFetch = global.fetch;
    global.fetch = (async (input: RequestInfo | URL) =>
      String(input) === "/api/approvals"
        ? Response.json({
            enabled: false,
            rules: [],
            teamRules: [],
            questions: [],
            requests: [
              {
                id: "r1",
                status: "pending",
                createdAt: "2026-12-09T09:00:00Z",
                action: {
                  actorId: "me",
                  botId: "assistant",
                  toolRef: "computer_click",
                  effect: "write",
                  scope: "example.com",
                  threadId: "thread-1",
                  runId: "run-1",
                  toolCallId: "call-1",
                  actionDigest: "digest-1",
                  args: { ref: "e12" },
                  target: null,
                  policy: {
                    behaviour: "ask",
                    source: "task",
                    reason: "Tasks ask before every change.",
                  },
                },
              },
            ],
          })
        : Response.json({})) as typeof fetch;
    try {
      const view = render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <InlineApproval fallback={null} approvalId="r1" />
        </QueryClientProvider>,
      );
      return await view.findByRole("region", {
        name: "Waiting for your approval",
      });
    } finally {
      global.fetch = originalFetch;
    }
  }

  test("la carte de validation arrive au ressort", async () => {
    const card = await approvalCard();
    expect(card.classList.contains("signature-spring")).toBe(true);
  });

  test("une demande d'avant l'ouverture, lue après coup sous une ligne repliée : sa carte ne rebondit pas", async () => {
    const cards = await cardsReadLate(() =>
      new Date(Date.now() - 60 * 60_000).toISOString(),
    );
    for (const card of cards)
      expect(card.className).not.toContain("signature-");
  });

  test("une demande créée pendant que la conversation est ouverte, lue de même : sa carte fait son ressort", async () => {
    const cards = await cardsReadLate(() => new Date().toISOString());
    for (const card of cards)
      expect(card.classList.contains("signature-spring")).toBe(true);
  });
});
