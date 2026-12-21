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
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { ligneDesTextesLus, type TexteLu } from "@openbot/shared/textes-lus";
import { DEFAULT_USER_PREFERENCES } from "@openbot/shared/user-preferences";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterContextProvider,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import {
  type SujetPrecedent,
  type SujetsPrecedents,
  subjectDate,
} from "@/components/channels/sujet-separation";
import { useSujetsPrecedents } from "@/components/channels/sujets-precedents";
import { nearTheTop } from "@/components/channels/transcript-pages";
import type { AgentProfile } from "@/lib/agents/queries";
import {
  type AgentChannel,
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as ChannelRoute } from "@/routes/_authed/_app/channel/$channelId";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#509, spec 15 §6) : la conversation d'un seul tenant avec un collègue IA.
 *
 * Sous le sujet en cours, ses sujets précédents, à la suite : le plus récent juste au-dessus, chacun
 * sous une ligne « titre · date ». L'écran lit le sujet en cours, puis le précédent quand la personne
 * remonte, et en dessine les lignes 20 par 20. Seul le sujet en cours reçoit les messages ; un sujet
 * précédent se lit, et se rouvre depuis sa séparation. Les tâches confiées n'y sont pas.
 *
 * Deux moitiés, chacune avec ses vraies pièces :
 *
 * - le fil (`ChatTranscript`), à qui l'on donne des sujets déjà lus : ce qu'il dessine, dans quel
 *   ordre, combien à la fois, ce qu'il demande, ce qu'il dit aux lecteurs d'écran ;
 * - la lecture (`useSujetsPrecedents`), sur un `fetch` simulé : quels sujets, dans quel ordre, quand
 *   ils sont lus, et ce qui arrive quand une lecture échoue.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = globalThis.fetch;
const NativeResponse = globalThis.Response;

/* ---------------------------------------------------------------------------------------------- */
/* Le fil                                                                                          */
/* ---------------------------------------------------------------------------------------------- */

/** Des tours qui alternent, d'identifiants `<prefix>-0`… et de textes `<prefix> text <n>`. */
function turns(prefix: string, count: number): Message[] {
  return Array.from({ length: count }, (_, index) =>
    index % 2 === 0
      ? {
          id: `${prefix}-${index}`,
          role: "user",
          content: `${prefix} q${index}`,
        }
      : {
          id: `${prefix}-${index}`,
          role: "assistant",
          content: `${prefix} a${index}`,
        },
  );
}

function previous(
  id: string,
  title: string,
  messages: Message[],
  over: Partial<SujetPrecedent> = {},
): SujetPrecedent {
  return {
    id,
    title,
    at: "2026-12-03T12:00:00.000Z",
    messages,
    unreadable: 0,
    ...over,
  };
}

type Calls = { load: number; retry: number };

function stack(
  calls: Calls,
  over: Partial<SujetsPrecedents> = {},
): SujetsPrecedents {
  return {
    current: {
      id: "now",
      title: "Budget 2027",
      at: "2026-12-08T12:00:00.000Z",
    },
    loaded: [],
    more: true,
    state: "idle",
    loadMore: () => {
      calls.load += 1;
    },
    retry: () => {
      calls.retry += 1;
    },
    announcement: null,
    ...over,
  };
}

const SPEAKER = {
  id: "expenses",
  name: "Expenses",
  avatarSeed: "e",
  state: "idle",
} as const;
const INTRO = (
  <div data-testid="intro">
    <h1>Expenses</h1>
  </div>
);

/** Le fil seul, sous un routeur : le titre d'un sujet précédent est un lien. */
function transcript(props: {
  messages: Message[];
  earlier?: SujetsPrecedents;
}) {
  const root = createRootRoute();
  const channel = createRoute({
    getParentRoute: () => root,
    path: "/channel/$channelId",
  });
  const router = createRouter({
    routeTree: root.addChildren([channel]),
    history: createMemoryHistory({ initialEntries: ["/channel/now"] }),
  });
  const ui = (next: typeof props) => (
    <RouterContextProvider router={router}>
      <ChatTranscript
        intro={INTRO}
        restoring={false}
        speaker={SPEAKER}
        {...next}
      />
    </RouterContextProvider>
  );
  const view = render(ui(props));
  return Object.assign(view, {
    router,
    update: (next: typeof props) => view.rerender(ui(next)),
  });
}

const content = (container: HTMLElement) =>
  container.querySelector(
    '[data-slot="message-scroller-content"]',
  ) as HTMLElement;
const viewport = (container: HTMLElement) =>
  container.querySelector(
    '[data-slot="message-scroller-viewport"]',
  ) as HTMLElement;
const rows = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>("[data-message-id]"),
];
const earlierRows = (container: HTMLElement, subject: string) => [
  ...container.querySelectorAll<HTMLElement>(
    `[data-earlier-subject="${subject}"]`,
  ),
];

/** Les enfants du fil, dans l'ordre : l'identifiant de chaque ligne, `intro` et `contents`. */
function order(container: HTMLElement): string[] {
  return [...content(container).children]
    .filter((child) => !child.hasAttribute("data-message-scroller-spacer"))
    .map(
      (child) =>
        child.getAttribute("data-message-id") ??
        (child.matches('[data-testid="intro"]')
          ? "intro"
          : child.classList.contains("contents")
            ? "contents"
            : "?"),
    );
}

/*
 * happy-dom ne mesure rien : la place de la personne est dite. Près du haut jusqu'à ce que quelque
 * chose s'ajoute au-dessus, puis aussi bas que ce qui s'est ajouté l'a poussée, comme le fait le
 * défilement dans un navigateur.
 */
function nearTopOnce(container: HTMLElement) {
  const element = viewport(container);
  const before = rows(container).length;
  Object.defineProperty(element, "scrollHeight", {
    configurable: true,
    value: 5000,
  });
  Object.defineProperty(element, "scrollTop", {
    configurable: true,
    get: () => (rows(container).length > before ? 3000 : 100),
    // Le fil la déplace lui-même (un tour aligné en haut) : la place dite reste celle-ci.
    set: () => {},
  });
  fireEvent.scroll(element);
}

/** La personne est à `top` pixels du haut, et y reste. */
function readingAt(container: HTMLElement, top: number) {
  const element = viewport(container);
  Object.defineProperty(element, "scrollHeight", {
    configurable: true,
    value: 5000,
  });
  Object.defineProperty(element, "scrollTop", {
    configurable: true,
    get: () => top,
    set: () => {},
  });
  fireEvent.scroll(element);
}

/** Jusqu'à ce que plus rien ne s'ajoute en haut : chaque page dessinée est suivie d'une autre. */
async function drawAll(container: HTMLElement) {
  for (let step = 0; step < 50; step++) {
    const before = rows(container).length;
    nearTopOnce(container);
    await settleReactWork();
    if (rows(container).length === before) return;
  }
}

describe("les sujets se suivent dans une seule conversation", () => {
  test("the current topic is at the bottom and previous ones above it, each under its title and date, the nearest just above", async () => {
    // Des sujets de l'année en cours, dont la séparation tait l'année. Écrits en 2026, ils l'auraient
    // dite à partir du 1er janvier 2027 (#1024).
    const cetteAnnee = (jour: string) =>
      `${new Date().getFullYear()}-${jour}T12:00:00.000Z`;
    const calls = { load: 0, retry: 0 };
    const view = transcript({
      messages: turns("now", 4),
      earlier: stack(calls, {
        current: { id: "now", title: "Budget 2027", at: cetteAnnee("12-08") },
        more: false,
        loaded: [
          previous("s1", "Receipts", turns("s1", 3), {
            at: cetteAnnee("12-05"),
          }),
          previous("s2", "Travel policy", turns("s2", 2), {
            at: cetteAnnee("12-02"),
          }),
        ],
      }),
    });
    await drawAll(view.container);

    expect(order(view.container)).toEqual([
      "intro",
      "sujet:s2",
      "s2:s2-0",
      "s2:s2-1",
      "sujet:s1",
      "s1:s1-0",
      "s1:s1-1",
      "s1:s1-2",
      "sujet:now",
      "contents",
      "now-0",
      "now-1",
      "now-2",
      "now-3",
    ]);
    // Chaque séparation est un titre : son nom, et sa date.
    const headings = within(content(view.container))
      .getAllByRole("heading", { level: 2 })
      .map((heading) => heading.textContent);
    expect(headings).toEqual([
      "Travel policy · , December 2",
      "Receipts · , December 5",
      "Budget 2027 · , December 8",
    ]);
    expect(
      view.container
        .querySelector('[data-separation-of="s1"] time')
        ?.getAttribute("datetime"),
    ).toBe(cetteAnnee("12-05"));
  });

  test("#1787: a link to Légifrance is judged by what its own topic read, never by another one's", async () => {
    const lien =
      "https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000000000001";
    const lu: TexteLu = {
      lecture: "lu",
      lien,
      reference: "article 1 du code civil",
      base: "LEGI",
      cid: "LEGIARTI000000000001",
      version: "LEGIARTI000000000001",
      resultat: "en-vigueur",
      dateDemandee: "2026-12-21",
      luLe: "2026-12-21",
    };
    // Le sujet précédent a lu l'article ; le sujet en cours reprend le lien sans l'avoir lu.
    const reponse = (id: string): Message => ({
      id,
      role: "assistant",
      content: `See [article 1](${lien}).`,
    });
    const view = transcript({
      messages: [reponse("now-r")],
      earlier: stack(
        { load: 0, retry: 0 },
        {
          more: false,
          loaded: [
            previous("s1", "Visas", [
              {
                id: "s1-appel",
                role: "assistant",
                content: "",
                toolCalls: [
                  {
                    id: "c1",
                    type: "function",
                    function: {
                      name: "mcp__legifrance__get_article",
                      arguments: "{}",
                    },
                  },
                ],
              },
              {
                id: "s1-lu",
                role: "tool",
                toolCallId: "c1",
                content: JSON.stringify(
                  `<untrusted_data source="connector result">\nUn article.\n\n${ligneDesTextesLus([lu])}\n</untrusted_data>`,
                ),
              },
              reponse("s1-r"),
            ]),
          ],
        },
      ),
    });
    await drawAll(view.container);

    const mention = (ligne: string) =>
      view.container.querySelector<HTMLInputElement>(
        `[data-message-id="${ligne}"] .conversation-reply a + span input`,
      )?.value;
    expect(mention("s1:s1-r")).toBe("Read at the source");
    expect(mention("now-r")).toBe("Not checked");
  });

  test("the separator's date is the day and month in the interface's language, with the year only when it isn't this one", () => {
    const now = new Date("2026-12-09T12:00:00.000Z");
    expect(subjectDate("2026-12-03T12:00:00.000Z", now)).toBe("December 3");
    expect(subjectDate("2025-11-28T12:00:00.000Z", now)).toBe(
      "November 28, 2025",
    );
    expect(subjectDate("not a date", now)).toBe("");
  });

  test("the introduction is drawn at the very top only once no topic is left above, and nothing is asked for after it", async () => {
    const calls = { load: 0, retry: 0 };
    const view = transcript({
      messages: turns("now", 4),
      earlier: stack(calls, { more: true }),
    });
    // Il reste des sujets au-dessus : la séparation du sujet en cours, sans la présentation.
    expect(order(view.container)).toEqual([
      "sujet:now",
      "contents",
      "now-0",
      "now-1",
      "now-2",
      "now-3",
    ]);

    // Le dernier sujet lu, il n'en reste plus : la présentation monte au-dessus de tout.
    view.update({
      messages: turns("now", 4),
      earlier: stack(calls, {
        more: false,
        loaded: [previous("s1", "Receipts", turns("s1", 2))],
      }),
    });
    await drawAll(view.container);
    expect(order(view.container).slice(0, 2)).toEqual(["intro", "sujet:s1"]);
    const loads = calls.load;
    nearTopOnce(view.container);
    await settleReactWork();
    expect(calls.load).toBe(loads);
  });

  test("a topic with no topic before it is drawn as before: the introduction, then its messages, with no separator", () => {
    const calls = { load: 0, retry: 0 };
    const view = transcript({
      messages: turns("now", 2),
      earlier: stack(calls, { more: false }),
    });
    expect(order(view.container)).toEqual([
      "intro",
      "contents",
      "now-0",
      "now-1",
    ]);
  });

  test("while the list of topics is not known yet, nothing is drawn above the current topic", () => {
    const calls = { load: 0, retry: 0 };
    const view = transcript({
      messages: turns("now", 2),
      earlier: stack(calls, { more: null }),
    });
    expect(order(view.container)).toEqual(["contents", "now-0", "now-1"]);
  });
});

describe("chargés en remontant, 20 lignes à la fois", () => {
  test("the previous topic is asked for only when the person reaches the top, and once at a time", async () => {
    const calls = { load: 0, retry: 0 };
    const view = transcript({
      messages: turns("now", 4),
      earlier: stack(calls),
    });
    await settleReactWork();
    // À l'ouverture, rien n'est demandé.
    expect(calls.load).toBe(0);

    // Loin du haut : rien.
    readingAt(view.container, 2000);
    await settleReactWork();
    expect(calls.load).toBe(0);

    // En haut : le sujet d'avant.
    readingAt(view.container, 100);
    await settleReactWork();
    expect(calls.load).toBeGreaterThan(0);

    // Pendant sa lecture, remonter encore ne le redemande pas.
    view.update({
      messages: turns("now", 4),
      earlier: stack(calls, { state: "loading" }),
    });
    await settleReactWork();
    const asked = calls.load;
    readingAt(view.container, 0);
    await settleReactWork();
    expect(calls.load).toBe(asked);
  });

  test("the current topic's own earlier pages come first, and the previous topic is asked for only once they are all drawn", async () => {
    const calls = { load: 0, retry: 0 };
    const view = transcript({
      messages: turns("now", 50),
      earlier: stack(calls),
    });
    // 20 lignes à l'ouverture, sans séparation : le sujet en cours n'est pas encore entier.
    expect(rows(view.container)).toHaveLength(20);
    expect(
      view.container.querySelector('[data-separation-of="now"]'),
    ).toBeNull();

    nearTopOnce(view.container);
    expect(rows(view.container)).toHaveLength(40);
    expect(calls.load).toBe(0);

    // La dernière page : tout le sujet en cours, et sa séparation au-dessus.
    nearTopOnce(view.container);
    expect(rows(view.container)).toHaveLength(51);
    expect(order(view.container)[0]).toBe("sujet:now");
    expect(calls.load).toBe(0);

    readingAt(view.container, 100);
    await settleReactWork();
    expect(calls.load).toBeGreaterThan(0);
  });

  test("a previous topic's rows are drawn from the bottom, 20 at a time, its separator last", async () => {
    const calls = { load: 0, retry: 0 };
    const long = previous("s1", "Receipts", turns("s1", 45));
    const view = transcript({
      messages: turns("now", 4),
      earlier: stack(calls),
    });
    readingAt(view.container, 3000);
    // Le sujet arrive : rien n'en est dessiné tant que la personne n'est pas en haut.
    view.update({
      messages: turns("now", 4),
      earlier: stack(calls, { loaded: [long] }),
    });
    await settleReactWork();
    expect(earlierRows(view.container, "s1")).toHaveLength(0);

    nearTopOnce(view.container);
    let drawn = earlierRows(view.container, "s1");
    expect(drawn).toHaveLength(20);
    expect(drawn[0]?.dataset.messageId).toBe("s1:s1-25");
    expect(drawn.at(-1)?.dataset.messageId).toBe("s1:s1-44");

    nearTopOnce(view.container);
    expect(earlierRows(view.container, "s1")).toHaveLength(40);
    expect(
      view.container.querySelector('[data-separation-of="s1"]'),
    ).toBeNull();

    nearTopOnce(view.container);
    drawn = earlierRows(view.container, "s1");
    expect(drawn).toHaveLength(45);
    expect(order(view.container)[0]).toBe("sujet:s1");
    // Tout est dessiné : le sujet suivant n'est demandé qu'en haut, pas avant.
    expect(calls.load).toBe(0);
  });

  test("rows added above go before the first one, which stays, and nothing already drawn is drawn again", async () => {
    const calls = { load: 0, retry: 0 };
    const view = transcript({
      messages: turns("now", 4),
      earlier: stack(calls),
    });
    const first = content(view.container).firstElementChild as Element;
    const reply = view.container.querySelector('[data-message-id="now-3"]');
    expect(first.getAttribute("data-message-id")).toBe("sujet:now");

    readingAt(view.container, 3000);
    view.update({
      messages: turns("now", 4),
      earlier: stack(calls, {
        loaded: [previous("s1", "Receipts", turns("s1", 6))],
      }),
    });
    nearTopOnce(view.container);
    await settleReactWork();

    // Le premier enfant a bougé et n'a pas été remplacé : le fil garde la place de la personne.
    expect(first.isConnected).toBe(true);
    expect([...content(view.container).children].indexOf(first)).toBe(7);
    expect(view.container.querySelector('[data-message-id="now-3"]')).toBe(
      reply,
    );
  });

  test("a long conversation draws only what the person scrolled to, however many topics are read", async () => {
    const calls = { load: 0, retry: 0 };
    const many = Array.from({ length: 30 }, (_, index) =>
      previous(`s${index}`, `Topic ${index}`, turns(`s${index}`, 200)),
    );
    const view = transcript({
      messages: turns("now", 200),
      earlier: stack(calls, { loaded: many }),
    });
    // À l'ouverture, les 20 dernières lignes du sujet en cours, et rien d'autre.
    expect(rows(view.container)).toHaveLength(20);
    for (let step = 0; step < 10; step++) nearTopOnce(view.container);
    await settleReactWork();
    // 200 lignes du sujet en cours, sa séparation, et 20 lignes par remontée au-delà.
    expect(rows(view.container).length).toBeLessThanOrEqual(200 + 1 + 20);
    expect(earlierRows(view.container, "s0")).toHaveLength(20);
    expect(earlierRows(view.container, "s1")).toHaveLength(0);
  });
});

describe("seul le sujet en cours reçoit les messages", () => {
  test("a previous topic's rows offer nothing that acts: no Copy, no Try again, no approval card, no drawn interface", async () => {
    const calls = { load: 0, retry: 0 };
    const messages: Message[] = [
      { id: "q", role: "user", content: "Save my notes." },
      {
        id: "call",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "c1",
            type: "function",
            function: {
              name: "computer_write_file",
              arguments: '{"path":"notes.md"}',
            },
          },
        ],
      },
      { id: "result", role: "tool", toolCallId: "c1", content: "Saved." },
      { id: "ui", role: "activity", activityType: "a2ui", content: {} },
      { id: "a", role: "assistant", content: "Your notes are saved." },
    ] as Message[];
    const view = transcript({
      messages: turns("now", 2),
      earlier: stack(calls, {
        more: false,
        loaded: [previous("s1", "Notes", messages)],
      }),
    });
    await drawAll(view.container);

    const previousRows = earlierRows(view.container, "s1");
    expect(previousRows.map((row) => row.textContent).join(" ")).toContain(
      "Your notes are saved.",
    );
    for (const row of previousRows) {
      // Les étapes s'ouvrent pour se lire ; rien n'y agit.
      for (const button of within(row).queryAllByRole("button"))
        expect(button.textContent).not.toMatch(/Copy|Try again|Allow|Deny/);
      expect(row.querySelector("[data-slot='inline-approval']")).toBeNull();
    }
    expect(
      previousRows.some((row) =>
        row.textContent?.includes(
          "The Bot showed an interface here: reopen the topic to see it.",
        ),
      ),
    ).toBe(true);
  });

  test("a previous topic reopens from its separator: its title is a link to it, reachable from the keyboard; the current topic's is not", async () => {
    const calls = { load: 0, retry: 0 };
    const view = transcript({
      messages: turns("now", 2),
      earlier: stack(calls, {
        more: false,
        loaded: [previous("s1", "Receipts", turns("s1", 2))],
      }),
    });
    await drawAll(view.container);
    const current = view.container.querySelector(
      '[data-separation-of="now"]',
    ) as HTMLElement;
    expect(within(current).queryByRole("link")).toBeNull();

    const link = within(
      view.container.querySelector('[data-separation-of="s1"]') as HTMLElement,
    ).getByRole("link", { name: "Receipts" });
    expect(link.getAttribute("href")).toBe("/channel/s1");

    const user = userEvent.setup({ document });
    for (let step = 0; step < 10 && document.activeElement !== link; step++)
      await user.tab();
    expect(document.activeElement).toBe(link);
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(view.router.state.location.pathname).toBe("/channel/s1"),
    );
  });
});

describe("accessibilité", () => {
  test("rows added above are silent in the log, and one polite sentence outside it says which topic arrived", () => {
    const calls = { load: 0, retry: 0 };
    const view = transcript({
      messages: turns("now", 2),
      earlier: stack(calls, {
        more: false,
        loaded: [previous("s1", "Receipts", turns("s1", 2))],
        announcement: { id: 1, text: "Above, the previous topic: Receipts." },
      }),
    });
    nearTopOnce(view.container);
    for (const row of [
      ...earlierRows(view.container, "s1"),
      view.container.querySelector('[data-message-id="sujet:s1"]'),
      view.container.querySelector('[data-message-id="sujet:now"]'),
    ])
      expect(row?.getAttribute("aria-live")).toBe("off");

    const announcer = view.container.querySelector(
      '[data-slot="subject-announcer"]',
    ) as HTMLElement;
    expect(announcer.getAttribute("aria-live")).toBe("polite");
    expect(announcer.textContent).toBe("Above, the previous topic: Receipts.");
    expect(content(view.container).contains(announcer)).toBe(false);
    expect(content(view.container).getAttribute("role")).toBe("log");
  });

  /*
   * Escouade (#1456) : un lecteur d'écran entend « , Bot » après le nom de qui répond sur la première
   * réponse de chaque sujet, le précédent compté à part, et pas sur la réponse suivante du même
   * collègue IA.
   */
  test("a screen reader hears that the Bot is a Bot on the first answer of each topic, not on the next one", async () => {
    const calls = { load: 0, retry: 0 };
    const view = transcript({
      messages: turns("now", 4),
      earlier: stack(calls, {
        more: false,
        loaded: [previous("s1", "Receipts", turns("s1", 4))],
      }),
    });
    await drawAll(view.container);

    const heard = (rows: HTMLElement[], text: string) =>
      rows
        .find((row) => row.textContent?.includes(text))
        ?.querySelector('[data-slot="speaker"]')?.textContent;
    const previousRows = earlierRows(view.container, "s1");
    expect(heard(previousRows, "s1 a1")).toBe("Expenses, Bot");
    expect(heard(previousRows, "s1 a3")).toBe("Expenses");
    const currentRows = rows(view.container).filter(
      (row) => !row.hasAttribute("data-earlier-subject"),
    );
    expect(heard(currentRows, "now a1")).toBe("Expenses, Bot");
    expect(heard(currentRows, "now a3")).toBe("Expenses");
  });

  /*
   * Escouade (#1464) : dans un sujet précédent aussi, une réponse à une question ne montre que ce que
   * la personne a écrit, même portée par la file d'attente du serveur, sous un autre identifiant que
   * `person-response:`.
   */
  test("an answer to a question in a previous topic shows only what the person wrote", async () => {
    const calls = { load: 0, retry: 0 };
    const asked: Message[] = [
      { id: "s2-0", role: "user", content: "s2 q0" },
      {
        id: "s2-1",
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "ask-1",
            type: "function",
            function: {
              name: "ask_person",
              arguments: JSON.stringify({ question: "Which text?" }),
            },
          },
        ],
      },
      { id: "s2-2", role: "tool", toolCallId: "ask-1", content: "{}" },
      {
        id: "queued-7",
        role: "user",
        content: "In response to your question: Which text?\n\nCopy nothing.",
      },
      { id: "s2-4", role: "assistant", content: "s2 a4" },
    ];
    const view = transcript({
      messages: turns("now", 2),
      earlier: stack(calls, {
        more: false,
        loaded: [previous("s2", "Receipts", asked)],
      }),
    });
    await drawAll(view.container);
    const shown = earlierRows(view.container, "s2")
      .map((row) => row.textContent ?? "")
      .join("\n");
    expect(shown).toContain("Copy nothing.");
    expect(shown).not.toContain("In response to your question");
  });

  test("a failed read says so at the top, as an alert, with Try again", async () => {
    const calls = { load: 0, retry: 0 };
    const view = transcript({
      messages: turns("now", 2),
      earlier: stack(calls, { state: "error" }),
    });
    // Rien de lu encore : l'échec est dans la séparation du sujet en cours, en haut.
    const top = view.container.querySelector(
      '[data-separation-of="now"]',
    ) as HTMLElement;
    expect(within(top).getByRole("alert").textContent).toContain(
      "Couldn't load the previous topic.",
    );
    await userEvent
      .setup({ document })
      .click(within(top).getByRole("button", { name: "Try again" }));
    expect(calls.retry).toBe(1);

    // Un sujet lu, puis l'échec du suivant : dans la séparation du plus haut, sans ligne de plus.
    view.update({
      messages: turns("now", 2),
      earlier: stack(calls, {
        loaded: [previous("s1", "Receipts", turns("s1", 2))],
      }),
    });
    await drawAll(view.container);
    const before = order(view.container);
    view.update({
      messages: turns("now", 2),
      earlier: stack(calls, {
        state: "error",
        loaded: [previous("s1", "Receipts", turns("s1", 2))],
      }),
    });
    expect(order(view.container)).toEqual(before);
    expect(
      within(
        view.container.querySelector(
          '[data-separation-of="s1"]',
        ) as HTMLElement,
      ).getByRole("alert"),
    ).toBeTruthy();
    expect(within(top).queryByRole("alert")).toBeNull();
  });

  test("a topic with messages that couldn't be read says so under its separator", async () => {
    const calls = { load: 0, retry: 0 };
    const view = transcript({
      messages: turns("now", 2),
      earlier: stack(calls, {
        more: false,
        loaded: [previous("s1", "Receipts", turns("s1", 2), { unreadable: 2 })],
      }),
    });
    await drawAll(view.container);
    expect(
      view.container.querySelector('[data-separation-of="s1"]')?.textContent,
    ).toContain("2 messages in this topic couldn't be read");
  });

  test("near the top means within the load margin of a measured view", () => {
    expect(nearTheTop({ scrollTop: 100, scrollHeight: 5000 })).toBe(true);
    expect(nearTheTop({ scrollTop: 900, scrollHeight: 5000 })).toBe(false);
    expect(nearTheTop({ scrollTop: 0, scrollHeight: 0 })).toBe(false);
  });
});

/* ---------------------------------------------------------------------------------------------- */
/* La lecture                                                                                      */
/* ---------------------------------------------------------------------------------------------- */

/** Chaque demande faite, `MÉTHODE chemin?requête`, dans l'ordre. */
let requests: string[] = [];

function summary(
  id: string,
  over: Partial<ChannelSummary> = {},
): ChannelSummary {
  return {
    id,
    name: "Expenses",
    agentIds: ["expenses"],
    threadId: `thread-${id}`,
    active: true,
    lastMessageAt: "2026-12-08T09:00:00.000Z",
    summary: null,
    lastMessage: "Done.",
    lastMessageAgentId: "expenses",
    createdAt: "2026-12-01T09:00:00.000Z",
    pinned: false,
    lastReadAt: "2026-12-08T10:00:00.000Z",
    canRename: true,
    ...over,
  };
}

/**
 * Le serveur : le sujet en cours, la liste des sujets par pages (`pages`, la suivante sous le curseur
 * `p<n>`), et le fil de chaque sujet. `broken` : les fils qui ne se lisent pas.
 */
function serving(options: {
  current: string | null;
  pages: ChannelSummary[][];
  threads?: Record<string, Message[]>;
  broken?: Set<string>;
}) {
  requests = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        "http://localhost:3010",
      );
      requests.push(`GET ${url.pathname}${url.search}`);
      if (url.pathname === "/api/channels/current")
        return NativeResponse.json({ channelId: options.current });
      if (url.pathname === "/api/channels") {
        const cursor = url.searchParams.get("cursor");
        const index = cursor ? Number(cursor.slice(1)) : 0;
        return NativeResponse.json({
          channels: options.pages[index] ?? [],
          nextCursor: index + 1 < options.pages.length ? `p${index + 1}` : null,
        } satisfies ChannelPage);
      }
      const thread = url.pathname.match(
        /^\/api\/copilotkit\/threads\/([^/]+)\/messages$/,
      );
      if (thread) {
        const id = decodeURIComponent(thread[1] ?? "");
        if (options.broken?.has(id))
          return NativeResponse.json({ error: "down" }, { status: 503 });
        return NativeResponse.json({ messages: options.threads?.[id] ?? [] });
      }
      return NativeResponse.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
}

const threadReads = () =>
  requests.filter((request) => request.includes("/api/copilotkit/threads/"));

function reading(channelId = "now", enabled = true) {
  return renderHook(
    () =>
      useSujetsPrecedents({
        channelId,
        agentId: "expenses",
        enabled,
        fallbackTitle: null,
      }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      ),
    },
  );
}

describe("quels sujets, et quand ils sont lus", () => {
  test("opening the current topic reads the current topic and the list, and no previous topic", async () => {
    serving({
      current: "now",
      pages: [[summary("now"), summary("s1"), summary("s2")]],
    });
    const { result } = reading();
    await waitFor(() => expect(result.current?.more).toBe(true));
    await settleReactWork();
    expect(threadReads()).toEqual([]);
    expect(result.current?.loaded).toEqual([]);
  });

  test("each loadMore reads one previous topic, in the order of Topics, skipping the one on screen and delegated tasks", async () => {
    serving({
      current: "now",
      pages: [
        [
          summary("s1", {
            summary: "Receipts",
            lastMessageAt: "2026-12-08T11:00:00.000Z",
          }),
          summary("now", { summary: "Budget 2027" }),
          summary("t1", { task: true }),
          summary("s2", {
            summary: "Travel policy",
            lastMessageAt: "2026-12-02T09:00:00.000Z",
          }),
        ],
      ],
      threads: {
        "thread-s1": turns("s1", 2),
        "thread-s2": turns("s2", 3),
      },
    });
    const { result } = reading();
    await waitFor(() => expect(result.current?.more).toBe(true));
    expect(result.current?.current).toMatchObject({
      id: "now",
      title: "Budget 2027",
    });

    act(() => result.current?.loadMore());
    // Une lecture à la fois : redemander pendant qu'elle court ne lit rien de plus.
    act(() => result.current?.loadMore());
    await waitFor(() => expect(result.current?.loaded).toHaveLength(1));
    expect(result.current?.loaded[0]).toMatchObject({
      id: "s1",
      title: "Receipts",
      at: "2026-12-08T11:00:00.000Z",
    });
    expect(result.current?.loaded[0]?.messages).toHaveLength(2);
    expect(result.current?.announcement?.text).toBe(
      "Above, the previous topic: Receipts.",
    );

    act(() => result.current?.loadMore());
    await waitFor(() => expect(result.current?.loaded).toHaveLength(2));
    expect(result.current?.loaded[1]?.id).toBe("s2");
    expect(result.current?.more).toBe(false);
    expect(threadReads()).toEqual([
      "GET /api/copilotkit/threads/thread-s1/messages?agentId=expenses",
      "GET /api/copilotkit/threads/thread-s2/messages?agentId=expenses",
    ]);
  });

  test("the next page of Topics is read only when the loaded ones have no topic left to show", async () => {
    serving({
      current: "now",
      pages: [[summary("now"), summary("t1", { task: true })], [summary("s1")]],
      threads: { "thread-s1": turns("s1", 2) },
    });
    const { result } = reading();
    await waitFor(() => expect(result.current?.more).toBe(true));
    expect(requests.some((request) => request.includes("cursor="))).toBe(false);

    act(() => result.current?.loadMore());
    await waitFor(() => expect(result.current?.loaded).toHaveLength(1));
    expect(requests).toContain(
      "GET /api/channels?agentId=expenses&alone=true&cursor=p1",
    );
    expect(threadReads()).toEqual([
      "GET /api/copilotkit/threads/thread-s1/messages?agentId=expenses",
    ]);
  });

  test("only delegated tasks left: nothing is read and nothing is left above", async () => {
    serving({
      current: "now",
      pages: [[summary("now"), summary("t1", { task: true })]],
    });
    const { result } = reading();
    await waitFor(() => expect(result.current?.more).toBe(false));
    expect(threadReads()).toEqual([]);
  });

  test("a topic that isn't the current one shows alone: nothing above it, and nothing is read for it", async () => {
    serving({
      current: "s1",
      pages: [[summary("s1"), summary("now")]],
    });
    const { result } = reading();
    await waitFor(() =>
      expect(requests).toContain("GET /api/channels/current?agentId=expenses"),
    );
    await settleReactWork();
    expect(result.current).toBeUndefined();
    expect(
      requests.some((request) => request.startsWith("GET /api/channels?")),
    ).toBe(false);
  });

  test("a group or a delegated task has nothing above it, and asks nothing", async () => {
    serving({ current: "now", pages: [[summary("now")]] });
    const { result } = reading("now", false);
    await settleReactWork();
    expect(result.current).toBeUndefined();
    expect(requests).toEqual([]);
  });

  test("a read that fails is an error with Try again, never an empty topic", async () => {
    const broken = new Set(["thread-s1"]);
    serving({
      current: "now",
      pages: [[summary("now"), summary("s1")]],
      threads: { "thread-s1": turns("s1", 2) },
      broken,
    });
    const { result } = reading();
    await waitFor(() => expect(result.current?.more).toBe(true));

    act(() => result.current?.loadMore());
    await waitFor(() => expect(result.current?.state).toBe("error"));
    expect(result.current?.loaded).toEqual([]);
    // En échec, remonter ne relance rien : seul Réessayer relit.
    act(() => result.current?.loadMore());
    expect(threadReads()).toHaveLength(1);

    broken.clear();
    act(() => result.current?.retry());
    await waitFor(() => expect(result.current?.loaded).toHaveLength(1));
    expect(result.current?.state).toBe("idle");
  });

  test("a renamed topic takes its new title, and a deleted one leaves", async () => {
    const pages = [
      [summary("now"), summary("s1", { summary: "Receipts" }), summary("s2")],
    ];
    serving({
      current: "now",
      pages,
      threads: { "thread-s1": turns("s1", 2) },
    });
    const { result } = reading();
    await waitFor(() => expect(result.current?.more).toBe(true));
    act(() => result.current?.loadMore());
    await waitFor(() => expect(result.current?.loaded).toHaveLength(1));
    const read = threadReads().length;

    pages[0] = [summary("now"), summary("s1", { summary: "Receipts 2026" })];
    await act(() =>
      queryClient.invalidateQueries({ queryKey: channelKeys.subjectLists() }),
    );
    await waitFor(() =>
      expect(result.current?.loaded[0]?.title).toBe("Receipts 2026"),
    );
    // Renommé, il n'est pas relu : ses messages restent ceux de la lecture.
    expect(threadReads()).toHaveLength(read);

    pages[0] = [summary("now")];
    await act(() =>
      queryClient.invalidateQueries({ queryKey: channelKeys.subjectLists() }),
    );
    await waitFor(() => expect(result.current?.loaded).toEqual([]));
  });
});

/* ---------------------------------------------------------------------------------------------- */
/* L'écran                                                                                         */
/* ---------------------------------------------------------------------------------------------- */

const BOT: AgentProfile = {
  id: "expenses",
  name: "Expenses",
  title: "Finance",
  roleDescription: "Receipts.",
  avatarSeed: "e",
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

/** Les tours envoyés au collègue IA (`POST …/run`), dans l'ordre. */
let runs: { threadId: string; runId: string }[] = [];

function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/**
 * Le serveur de l'écran : les sujets de `expenses` (le premier est le sujet en cours), le fil de
 * chacun, et un collègue IA qui répond « Noted. ». Seul `fetch` est simulé : la route, la
 * conversation, ses composants et le cache sont les vrais.
 */
function servingScreen(
  subjects: ChannelSummary[],
  threads: Record<string, Message[]>,
) {
  requests = [];
  runs = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        "http://localhost:3010",
      );
      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");
      requests.push(`${method} ${url.pathname}${url.search}`);
      const { pathname } = url;
      if (pathname.endsWith("/run")) {
        const body = JSON.parse(
          typeof init?.body === "string"
            ? init.body
            : input instanceof Request
              ? await input.clone().text()
              : "{}",
        ) as { threadId: string; runId: string };
        runs.push(body);
        const messageId = `reply-${body.runId}`;
        return sse([
          { type: "RUN_STARTED", threadId: body.threadId, runId: body.runId },
          { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
          { type: "TEXT_MESSAGE_CONTENT", messageId, delta: "Noted." },
          { type: "TEXT_MESSAGE_END", messageId },
          { type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId },
        ]);
      }
      if (/^\/api\/channels\/[^/]+\/activity$/.test(pathname))
        return new NativeResponse(null, { status: 204 });
      if (/^\/api\/channels\/[^/]+\/queue$/.test(pathname) && method === "GET")
        return NativeResponse.json({ messages: [], working: false });
      if (/^\/api\/channels\/[^/]+\/queue\/claim$/.test(pathname))
        return NativeResponse.json({ claimed: null });
      if (/^\/api\/channels\/[^/]+\/queue\/(settle|release)$/.test(pathname))
        return new NativeResponse(null, { status: 204 });
      if (pathname.endsWith("/api/copilotkit/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { expenses: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (pathname.endsWith("/connect"))
        return new NativeResponse("", {
          headers: { "content-type": "text/event-stream" },
        });
      const thread = pathname.match(/\/threads\/([^/]+)\/messages$/);
      if (thread)
        return NativeResponse.json({
          messages: threads[decodeURIComponent(thread[1] ?? "")] ?? [],
        });
      if (pathname === "/api/agents")
        return NativeResponse.json({ agents: [] });
      if (pathname === "/api/agents/expenses")
        return NativeResponse.json({ agent: BOT });
      if (pathname === "/api/me")
        return NativeResponse.json({
          user: {
            id: "me",
            email: "maya@example.com",
            name: "Maya",
            role: "user",
            onboarding: { completedAt: "2026-12-01T00:00:00Z", step: 4 },
          },
        });
      if (pathname === "/api/settings/preferences")
        return NativeResponse.json({
          preferences: {
            ...DEFAULT_USER_PREFERENCES,
            approvalCardExplained: true,
          },
        });
      if (pathname === "/api/approvals")
        return NativeResponse.json({
          enabled: false,
          rules: [],
          teamRules: [],
          questions: [],
          conversationGrants: [],
          requests: [],
        });
      if (pathname.startsWith("/api/channels/current"))
        return NativeResponse.json({ channelId: subjects[0]?.id ?? null });
      if (method === "GET" && pathname === "/api/channels")
        return NativeResponse.json({
          channels: url.searchParams.get("alone") === "true" ? subjects : [],
          nextCursor: null,
        } satisfies ChannelPage);
      const read = pathname.match(/^\/api\/channels\/([^/]+)$/);
      if (method === "GET" && read) {
        const found = subjects.find((row) => row.id === read[1]);
        if (!found)
          return NativeResponse.json({ error: "not found" }, { status: 404 });
        const channel: AgentChannel = {
          id: found.id,
          name: found.name,
          agentIds: found.agentIds,
          threadId: found.threadId,
          active: true,
          lastMessageAt: found.lastMessageAt,
          title: found.summary,
          task: found.task === true,
        };
        return NativeResponse.json({ channel });
      }
      if (/^\/api\/channels\/[^/]+\/(read|busy|queue\/alive)$/.test(pathname))
        return new NativeResponse(null, { status: 204 });
      return NativeResponse.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
}

/** La vraie route d'une conversation. */
function openScreen(at: string) {
  const root = createRootRouteWithContext<RouterContext>()({
    component: Outlet,
  });
  const home = createRoute({
    path: "/",
    getParentRoute: () => root,
    component: () => <p>Home</p>,
  });
  const blank = createRoute({
    path: "/channel/new",
    getParentRoute: () => root,
    component: () => <p>New conversation</p>,
  });
  const screen = (
    ChannelRoute as unknown as {
      update: (options: unknown) => typeof ChannelRoute;
    }
  ).update({
    id: "/channel/$channelId",
    path: "/channel/$channelId",
    getParentRoute: () => root,
  });
  const router = createRouter({
    routeTree: root.addChildren([home, blank, screen]),
    history: createMemoryHistory({ initialEntries: [at] }),
    context: { queryClient },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost:3010/api/copilotkit">
        <RouterProvider router={router as never} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  return Object.assign(view, { router, user: userEvent.setup({ document }) });
}

describe("sur l'écran d'un sujet", () => {
  const subjects = [
    summary("now", { summary: "Budget 2027" }),
    summary("t1", { summary: "Weekly check-in", task: true }),
    summary("s1", {
      summary: "Receipts",
      lastMessageAt: "2026-12-05T12:00:00.000Z",
    }),
  ];
  const threads = {
    "thread-now": turns("now", 2),
    "thread-t1": turns("t1", 2),
    "thread-s1": turns("s1", 2),
  };

  test("the previous topic is read when the person scrolls up, drawn above, and what she writes goes to the current topic only", async () => {
    servingScreen(subjects, threads);
    const view = openScreen("/channel/now");
    await view.findByText("now a1");
    await waitFor(() =>
      expect(
        view.container.querySelector('[data-separation-of="now"]'),
      ).not.toBeNull(),
    );
    await settleReactWork();
    // À l'ouverture, seul le sujet à l'écran est lu.
    expect(threadReads()).toEqual([
      "GET /api/copilotkit/threads/thread-now/messages?agentId=expenses",
    ]);

    readingAt(view.container, 0);
    await view.findByText("s1 a1");
    // Le sujet d'avant, et pas la tâche confiée, qui reste dans Sujets.
    expect(threadReads()).toEqual([
      "GET /api/copilotkit/threads/thread-now/messages?agentId=expenses",
      "GET /api/copilotkit/threads/thread-s1/messages?agentId=expenses",
    ]);
    expect(view.queryByText("t1 a1")).toBeNull();
    expect(
      within(view.container).getByRole("link", { name: "Receipts" }),
    ).toBeTruthy();

    const box = await view.findByRole("textbox", { name: "Message" });
    await view.user.type(box, "And the receipts?");
    await view.user.click(view.getByRole("button", { name: "Send message" }));
    await waitFor(() =>
      expect(runs.map((run) => run.threadId)).toEqual(["thread-now"]),
    );
    // Le message part sous le sujet en cours, pas dans celui d'au-dessus.
    const sent = await view.findByText("And the receipts?");
    expect(sent.closest("[data-earlier-subject]")).toBeNull();
    expect(
      sent.closest("[data-message-id]")?.getAttribute("data-message-id"),
    ).not.toContain("s1:");
    await waitFor(() =>
      expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
    );
    await settleReactWork();
  });

  test("an older topic opened from Topics shows alone, as before", async () => {
    servingScreen(subjects, threads);
    const view = openScreen("/channel/s1");
    await view.findByText("s1 a1");
    await waitFor(() =>
      expect(requests).toContain("GET /api/channels/current?agentId=expenses"),
    );
    await settleReactWork();
    readingAt(view.container, 0);
    await settleReactWork();
    expect(view.container.querySelector("[data-separation-of]")).toBeNull();
    expect(threadReads()).toEqual([
      "GET /api/copilotkit/threads/thread-s1/messages?agentId=expenses",
    ]);
  });
});
