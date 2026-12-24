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
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { forgetOfflineOutbox } from "@/components/channels/composer/offline-outbox";
import { GroupChat } from "@/components/channels/group-chat";
import { type GroupMessage, groupKeys } from "@/lib/groups";
import {
  followWindow,
  type GroupHistory,
  prependPage,
  unfinishedMarks,
} from "@/lib/groups-history";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#1927) : l'écran d'un groupe de plus de 200 lignes dit que son début n'est pas affiché, et
 * le charge page par page, sans perdre ni doubler une ligne et sans déplacer la lecture. Le serveur est
 * joué à la frontière HTTP, avec la même pagination (`groupe-debut.integration.test.ts` le tient).
 */

const CHANNEL = "group-long";
const BOT = "errand-helper";
const NOTICE = "The start of this conversation isn't shown.";
const MORE = "Load older messages";
const LINE = 10;

let all: GroupMessage[] = [];
let asked: string[] = [];
let readable = true;
/** Le refus de la prochaine page plus ancienne. */
let refusal: { status: number; body: unknown } | undefined;
let held: Promise<void> = Promise.resolve();
/** L'ancrage du navigateur, à la dernière mesure d'une ligne. */
let anchorWhenMeasured: string | undefined;
let originalFetch: typeof fetch;
const restore: (() => void)[] = [];

function line(index: number, more: Partial<GroupMessage> = {}): GroupMessage {
  return {
    id: `m-${index}`,
    channelId: CHANNEL,
    ownerUserId: "me",
    agentId: null,
    text: `line ${index}.`,
    status: "completed",
    createdAt: "2026-12-01T08:00:00.000Z",
    ...more,
  };
}
const many = (count: number, from = 0) =>
  Array.from({ length: count }, (_, index) => line(from + index));

function stub(target: object, name: string, descriptor: PropertyDescriptor) {
  const before = Object.getOwnPropertyDescriptor(target, name);
  Object.defineProperty(target, name, { configurable: true, ...descriptor });
  restore.push(() => {
    if (before) Object.defineProperty(target, name, before);
    else Reflect.deleteProperty(target, name);
  });
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  // happy-dom ne mesure rien : chaque ligne fait 10 px, et le haut du fil 40 px tant qu'il dit qu'il reste du plus ancien.
  const heading = () =>
    document.querySelector('[data-slot="older-messages"]') ? 40 : 0;
  stub(HTMLElement.prototype, "scrollHeight", {
    get: () => heading() + drawnElements().length * LINE,
  });
  stub(HTMLElement.prototype, "getBoundingClientRect", {
    value(this: HTMLElement) {
      const at = drawnElements().indexOf(this);
      if (at >= 0) anchorWhenMeasured = viewport()?.style.overflowAnchor;
      const top =
        at < 0 ? 0 : heading() + at * LINE - (viewport()?.scrollTop ?? 0);
      return new DOMRect(0, top, 100, LINE);
    },
  });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === "/api/me")
      return Response.json({
        user: { id: "me", role: "user", email: "me@example.test" },
      });
    if (url.pathname === "/api/agents") return Response.json({ agents: [] });
    if (url.pathname === "/api/approvals")
      return Response.json({
        enabled: true,
        requests: [],
        rules: [],
        teamRules: [],
        questions: [],
      });
    if (url.pathname !== `/api/groups/${CHANNEL}`)
      return Response.json({}, { status: 404 });
    const before = url.searchParams.get("before");
    if (before !== null) {
      asked.push(before);
      await held;
      if (refusal) return Response.json(refusal.body, refusal);
    }
    if (!readable)
      return Response.json({ error: "Not found" }, { status: 404 });
    const end =
      before === null ? all.length : all.findIndex(({ id }) => id === before);
    const start = Math.max(0, end - 200);
    return Response.json({
      service: null,
      bots: [{ id: BOT, name: "Errand Helper" }],
      people: [],
      messages: all.slice(start, end),
      older: start > 0,
    });
  }) as typeof fetch;
});
beforeEach(() => {
  all = [];
  asked = [];
  readable = true;
  refusal = undefined;
  held = Promise.resolve();
});
afterEach(() => cleanup());
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  for (const undo of restore.splice(0)) undo();
  GlobalRegistrator.unregister();
});

const viewport = () =>
  document.querySelector<HTMLElement>("[data-transcript-column]")
    ?.parentElement;
/** Les lignes du fil, dans l'ordre : leur élément, celui que mesure l'écran. */
const drawnElements = () =>
  [
    ...document.querySelectorAll<HTMLElement>("[data-transcript-column] > *"),
  ].filter((element) => /line \d+\./.test(element.textContent ?? ""));
const drawn = () =>
  drawnElements().map((element) =>
    Number(element.textContent?.match(/line (\d+)\./)?.[1]),
  );
const range = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => from + index);

async function open() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <GroupChat channelId={CHANNEL} />
    </QueryClientProvider>,
  );
  await view.findByText(`line ${all.length - 1}.`);
  return {
    queryClient,
    view,
    user: userEvent.setup({ document }),
    more: () => view.getByRole("button", { name: MORE }),
    /** La relecture d'un tour en cours, ou d'un évènement. */
    reread: () =>
      act(() =>
        queryClient.invalidateQueries({ queryKey: groupKeys.detail(CHANNEL) }),
      ),
  };
}

test("le début se charge page par page, la lecture ne bouge pas, et rien ne reste à dire une fois au début", async () => {
  all = many(450);
  const { view, user, more } = await open();
  expect(drawn()).toEqual(range(250, 450));
  // L'ouverture arrive en bas, comme avant.
  expect(viewport()?.scrollTop).toBe(viewport()?.scrollHeight);
  expect(view.getByText(NOTICE)).toBeTruthy();
  const announcer = view.container.querySelector(
    '[data-slot="older-announcer"]',
  );
  expect(announcer?.getAttribute("aria-live")).toBe("polite");
  expect(announcer?.textContent).toBe("");

  const element = viewport() as HTMLElement;
  element.scrollTop = 15;
  element.dispatchEvent(new Event("scroll"));
  const first = view.getByText("line 250.");
  const place = () =>
    drawnElements()
      .find((row) => row.contains(first))
      ?.getBoundingClientRect().top;
  const top = place();
  await user.click(more());
  await waitFor(() => expect(drawn()).toEqual(range(50, 450)));
  // Suspendu : le navigateur ne corrige pas une seconde fois.
  expect(anchorWhenMeasured).toBe("none");
  expect(place()).toBe(top as number);
  expect(element.scrollTop).toBe(15 + 200 * LINE);
  await waitFor(() =>
    expect(announcer?.textContent?.trim()).toBe("Older messages loaded: 200."),
  );
  // Il en reste : le bouton est encore là, avec le focus.
  expect(document.activeElement === more()).toBe(true);

  const wasFirst = view.getByText("line 50.");
  await user.keyboard("{Enter}");
  await waitFor(() => expect(drawn()).toEqual(range(0, 450)));
  // Les 40 px du haut du fil ont disparu : la ligne lue n'a toujours pas bougé.
  expect(place()).toBe(top as number);
  expect(view.queryByText(NOTICE)).toBeNull();
  expect(view.queryByRole("button", { name: MORE })).toBeNull();
  expect(announcer?.textContent).toContain(
    "You're at the start of the conversation.",
  );
  // Le bouton est parti : le focus est resté dans la conversation, à la première ligne d'avant.
  expect(document.activeElement?.contains(wasFirst)).toBe(true);
  expect(document.activeElement === document.body).toBe(false);
  expect(asked).toEqual(["m-250", "m-50"]);
  await settleReactWork();
  await waitFor(() => expect(element.style.overflowAnchor).toBe(""));
});

test("200 lignes ou moins : rien à dire", async () => {
  all = many(200);
  const { view } = await open();
  expect(drawn()).toHaveLength(200);
  expect(view.queryByText(NOTICE)).toBeNull();
  expect(view.queryByRole("button", { name: MORE })).toBeNull();
});

for (const loaded of [false, true])
  test(`les lignes que la fenêtre ne rend plus restent, une seule fois (du plus ancien chargé : ${loaded})`, async () => {
    all = many(450);
    const { view, user, more, reread } = await open();
    if (loaded) {
      await user.click(more());
      await waitFor(() => expect(drawn()).toHaveLength(400));
    }
    const from = loaded ? 50 : 250;
    for (const to of [451, 453, 520]) {
      all = many(to);
      await reread();
      await waitFor(() => expect(drawn()).toEqual(range(from, to)));
    }
    // La page suivante part de la première ligne affichée, pas de celle de la fenêtre.
    await user.click(more());
    await waitFor(() =>
      expect(drawn()).toEqual(range(Math.max(0, from - 200), 520)),
    );
    expect(view.queryByText(NOTICE) !== null).toBe(!loaded);
  });

test("un groupe de 200 lignes qui grandit n'a pas perdu son début", async () => {
  all = many(200);
  const { view, reread } = await open();
  all = many(210);
  await reread();
  await waitFor(() => expect(drawn()).toEqual(range(0, 210)));
  // La fenêtre a glissé, et le début est toujours à l'écran.
  expect(view.queryByText(NOTICE)).toBeNull();
});

test("un message arrivé pendant le chargement d'une page n'en perd aucune ligne", async () => {
  all = many(450);
  const { user, more, reread } = await open();
  const pending = Promise.withResolvers<void>();
  held = pending.promise;
  await user.click(more());
  all = many(460);
  await reread();
  await waitFor(() => expect(drawn()).toEqual(range(250, 460)));
  pending.resolve();
  await waitFor(() => expect(drawn()).toEqual(range(50, 460)));
});

test("sans ligne commune avec la nouvelle fenêtre, le plus ancien est jeté, et l'écran le dit", async () => {
  all = many(300);
  const { view, user, more, reread } = await open();
  await user.click(more());
  await waitFor(() => expect(drawn()).toEqual(range(0, 300)));
  expect(view.queryByText(NOTICE)).toBeNull();
  all = many(700);
  await reread();
  await waitFor(() => expect(drawn()).toEqual(range(500, 700)));
  expect(view.getByText(NOTICE)).toBeTruthy();
  await user.click(more());
  await waitFor(() => expect(drawn()).toEqual(range(300, 700)));
});

test("un chargement qui échoue est dit et se retente ; deux appuis n'en font qu'un", async () => {
  all = many(450);
  const { view, user, more } = await open();
  refusal = { status: 500, body: {} };
  const pending = Promise.withResolvers<void>();
  held = pending.promise;
  await user.click(more());
  const loading = await view.findByRole("button", {
    name: "Loading older messages…",
  });
  expect(loading.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement === loading).toBe(true);
  await user.click(loading);
  pending.resolve();
  expect((await view.findByRole("alert")).textContent).toBe(
    "Couldn't load older messages.",
  );
  expect(asked).toHaveLength(1);
  expect(drawn()).toEqual(range(250, 450));

  refusal = undefined;
  const retry = view.getByRole("button", { name: "Try again" });
  expect(document.activeElement === retry).toBe(true);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(drawn()).toEqual(range(50, 450)));
  expect(view.queryByRole("alert")).toBeNull();
  expect(view.getByText(NOTICE)).toBeTruthy();
});

test("une ligne repère disparue fait repartir de la fin de la conversation", async () => {
  all = many(450);
  const { view, user, more, reread } = await open();
  await user.click(more());
  await waitFor(() => expect(drawn()).toHaveLength(400));
  refusal = {
    status: 400,
    body: { code: "group.line_unknown", error: "gone" },
  };
  await user.click(more());
  expect((await view.findByRole("alert")).textContent).toContain(
    "Those older messages were not found.",
  );
  await waitFor(() => expect(drawn()).toEqual(range(250, 450)));
  refusal = undefined;
  await reread();
  await user.click(view.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(drawn()).toEqual(range(50, 450)));
});

test("#1276 : retirée du groupe, la personne ne garde aucune page, et n'en retrouve aucune", async () => {
  all = many(450);
  const { view, user, more } = await open();
  await user.click(more());
  await waitFor(() => expect(drawn()).toHaveLength(400));
  readable = false;
  // Le refus vient de la page demandée : le groupe entier est relu, et masqué.
  await user.click(more());
  await view.findByText("This group is unavailable.");
  expect(drawn()).toEqual([]);
  readable = true;
  await user.click(view.getByRole("button", { name: "Reload conversation" }));
  await waitFor(() => expect(drawn()).toEqual(range(250, 450)));
});

test("#1098 : une page arrivée après la déconnexion ne s'affiche pas, et le cache n'en garde rien", async () => {
  all = many(450);
  const { queryClient, view, user, more } = await open();
  await user.click(more());
  await waitFor(() => expect(drawn()).toHaveLength(400));
  const pending = Promise.withResolvers<void>();
  held = pending.promise;
  await user.click(more());
  act(forgetOfflineOutbox);
  pending.resolve();
  await settleReactWork();
  expect(drawn()).toEqual([]);
  view.unmount();
  await waitFor(() =>
    expect(
      JSON.stringify(
        queryClient
          .getQueryCache()
          .getAll()
          .map(({ state }) => state.data),
      ),
    ).not.toContain('"line 60."'),
  );
});

test("une réponse sortie de la fenêtre avant d'être finie se relit jusqu'à sa fin", async () => {
  all = many(300);
  all[100] = line(100, { agentId: BOT, status: "running", text: "line 100." });
  const { view, reread, queryClient } = await open();
  all = [...all, ...many(5, 300)];
  await reread();
  await waitFor(() => expect(drawn()).toEqual(range(100, 305)));
  await waitFor(() => expect(asked).toEqual(["m-101"]));
  // Sans attendre un évènement : à ce rythme aussi.
  expect(
    queryClient
      .getQueryCache()
      .find({ queryKey: [...groupKeys.detail(CHANNEL), "before", "m-101"] })
      ?.observers[0]?.options.refetchInterval,
  ).toBe(10_000);
  all[100] = line(100, { agentId: BOT, text: "line 100. Done at last." });
  await reread();
  await view.findByText("line 100. Done at last.");
  await settleReactWork();
  // Finie : plus rien ne la relit.
  const reads = asked.length;
  await reread();
  expect(asked).toHaveLength(reads);
  expect(drawn()).toEqual(range(100, 305));
});

test("#1276 : le refus d'une ligne gardée relue masque tout le groupe", async () => {
  all = many(300);
  all[100] = line(100, { status: "waiting" });
  const { view, reread, queryClient } = await open();
  all = [...all, ...many(5, 300)];
  await reread();
  await waitFor(() => expect(asked).toEqual(["m-101"]));
  readable = false;
  await act(() =>
    queryClient.refetchQueries({
      queryKey: [...groupKeys.detail(CHANNEL), "before"],
    }),
  );
  await view.findByText("This group is unavailable.");
  expect(drawn()).toEqual([]);
});

test("les repères des lignes gardées à relire : un par page, jamais pour une ligne finie", () => {
  const kept = many(500);
  for (const index of [10, 250, 260, 499])
    kept[index] = line(index, { status: "waiting" });
  kept[300] = line(300, { status: "failed" });
  const history: GroupHistory = {
    kept,
    window: many(200, 500),
    older: false,
  };
  // De 300 à 499, puis de 61 à 260, puis de 0 à 10.
  expect(unfinishedMarks(history)).toEqual(["m-500", "m-261", "m-11"]);
  expect(unfinishedMarks({ ...history, kept: [] })).toEqual([]);
  expect(unfinishedMarks(null)).toEqual([]);
});

test("une page demandée depuis une ligne qui n'est plus la première est écartée", () => {
  const history = followWindow(null, { messages: many(200, 500), older: true });
  const page = { messages: many(200, 50), older: true };
  expect(prependPage(history, "m-250", page)).toBe(history);
  expect(prependPage(null, "m-250", page)).toBeNull();
});

test("une fenêtre qui dit être au début ne laisse rien devant elle", () => {
  const history: GroupHistory = {
    kept: many(50),
    window: many(200, 50),
    older: false,
  };
  expect(
    followWindow(history, { messages: many(10, 100), older: false }),
  ).toEqual({ kept: [], window: many(10, 100), older: false });
});
