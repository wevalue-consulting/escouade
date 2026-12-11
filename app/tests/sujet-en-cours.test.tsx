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
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { DEFAULT_USER_PREFERENCES } from "@openbot/shared/user-preferences";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { ConversationAllowances } from "@/components/approvals/conversation-allowances";
import { InlineApproval } from "@/components/approvals/inline-approval";
import { BotProfile } from "@/components/bot-profile/profile";
import { ConversationActions } from "@/components/channels/conversation-actions";
import { SubjectHeaderActions } from "@/components/channels/subjects-menu";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { createChannelMutationOptions } from "@/lib/channels/mutations";
import {
  type ChannelPage,
  type ChannelSummary,
  channelKeys,
} from "@/lib/channels/queries";
import { useStartChannel } from "@/lib/channels/start";
import {
  isSubject,
  offersNewSubject,
  SujetContext,
} from "@/lib/channels/sujet";
import {
  type ChannelActivityEvent,
  followSubjects,
  subjectListAfter,
} from "@/lib/channels/use-channel-events";
import { stoppedReason } from "@/lib/copilot/stopped-turn";
import { setLocale } from "@/lib/i18n";
import { NEW_CONVERSATION } from "@/lib/routines/form";
import { createRoutineMutationOptions } from "@/lib/routines/mutations";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as ConversationRoute } from "@/routes/_authed/_app/bots.$agentId.conversation";
import { Route as HomeRoute } from "@/routes/_authed/_app/index";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#505, spec 15, issue 1) : le sujet en cours, vu de l'application.
 *
 * - L'adresse d'un collègue IA (`/bots/$agentId/conversation`) lit le sujet en cours sur le serveur, à
 *   chaque fois, et se remplace par lui, ou par `/channel/new?agent=` sans sujet. Elle ne crée rien.
 * - « Écrire à <Nom> » du profil et les cartes de l'accueil y mènent (la fin de la première connexion
 *   est dans `onboarding-route.test.tsx`, l'état vide de l'activité dans
 *   `bot-activity-empty.test.tsx`, « Demander à » qui mène toujours à `/channel/new` dans
 *   `demander-a-demonstration.test.tsx`).
 * - L'en-tête : Nouveau sujet, une page blanche, et Sujets, la liste par récence, avec le sujet en
 *   cours, les tâches confiées, l'ouverture, le renommage, la suppression et le point des non-lus.
 * - Les mots d'un sujet : « Ce sujet », « Supprimer le sujet… », « Pour ce sujet ». Ceux d'un groupe
 *   et d'une tâche confiée ne changent pas. Le refus « trop long » est dans
 *   `channel-failed-run-restore.test.tsx`, ses phrases dans `shared/provider-refusal.test.ts`.
 *
 * Seul `fetch` est simulé ; les routes, les composants et le cache sont les vrais.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = globalThis.fetch;
/** Chaque demande faite, `MÉTHODE chemin?requête`, dans l'ordre. */
let requests: string[] = [];
/** Le corps de chaque écriture, par `MÉTHODE chemin`. */
let bodies: Record<string, unknown> = {};

type Answer = (
  path: string,
  method: string,
) => Response | Promise<Response> | undefined;

function serving(answer: Answer) {
  requests = [];
  bodies = {};
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        "http://localhost:3010",
      );
      const path = `${url.pathname}${url.search}`;
      const method = init?.method ?? "GET";
      requests.push(`${method} ${path}`);
      if (typeof init?.body === "string")
        bodies[`${method} ${path}`] = JSON.parse(init.body);
      return (
        (await answer(path, method)) ??
        Response.json({ error: "not served" }, { status: 404 })
      );
    },
    { preconnect: originalFetch.preconnect },
  );
}
afterEach(() => {
  globalThis.fetch = originalFetch;
  queryClient.clear();
});

const freshClient = () =>
  new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });

/** La page d'un sujet, ou de `/channel/new`, telle que les tests la reconnaissent. */
function Shown() {
  const { channelId } = useParams({ strict: false }) as { channelId?: string };
  return <p>Subject {channelId}</p>;
}

/*
 * L'ADRESSE D'UN COLLÈGUE IA. La vraie route, branchée sous une racine qui porte le client de
 * requêtes comme celle de l'application.
 */
function openAddress(client: QueryClient) {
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
    validateSearch: (search: Record<string, unknown>) => ({
      agent: typeof search.agent === "string" ? search.agent : undefined,
    }),
    component: () => <p>New conversation</p>,
  });
  const subject = createRoute({
    path: "/channel/$channelId",
    getParentRoute: () => root,
    component: Shown,
  });
  const address = (
    ConversationRoute as unknown as {
      update: (options: unknown) => typeof ConversationRoute;
    }
  ).update({
    id: "/bots/$agentId/conversation",
    path: "/bots/$agentId/conversation",
    getParentRoute: () => root,
  });
  const history = createMemoryHistory({ initialEntries: ["/"] });
  const router = createRouter({
    routeTree: root.addChildren([home, blank, subject, address]),
    history,
    context: { queryClient: client },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  const go = (agentId: string) =>
    act(() =>
      router.navigate({
        to: "/bots/$agentId/conversation",
        params: { agentId },
      } as never),
    );
  return Object.assign(view, { router, history, go });
}

/** Le serveur qui dit le sujet en cours avec `expenses`, ou qu'il n'en a pas. */
function currentIs(read: () => string | null | Response) {
  serving((path) => {
    if (path.startsWith("/api/channels/current?")) {
      const said = read();
      return said instanceof Response
        ? said
        : Response.json({ channelId: said });
    }
    return undefined;
  });
}

describe("l'adresse d'un collègue IA", () => {
  test("opens the current topic in its place, reading it from the server, and creates nothing", async () => {
    currentIs(() => "s1");
    const view = openAddress(freshClient());
    await view.findByText("Home");

    await view.go("expenses");

    expect(await view.findByText("Subject s1")).toBeTruthy();
    expect(view.router.state.location.pathname).toBe("/channel/s1");
    expect(requests).toEqual(["GET /api/channels/current?agentId=expenses"]);
    // Remplacée : Retour mène à la page d'avant, pas à l'adresse qui renverrait au sujet.
    expect(view.history.length).toBe(2);
    act(() => view.history.back());
    expect(await view.findByText("Home")).toBeTruthy();
  });

  test("without a topic, it opens a blank page for this Bot, and still creates nothing", async () => {
    currentIs(() => null);
    const view = openAddress(freshClient());
    await view.findByText("Home");

    await view.go("expenses");

    expect(await view.findByText("New conversation")).toBeTruthy();
    expect(view.router.state.location.pathname).toBe("/channel/new");
    expect(view.router.state.location.search).toEqual({ agent: "expenses" });
    expect(requests.every((request) => request.startsWith("GET "))).toBe(true);
    expect(view.history.length).toBe(2);
  });

  test("reads the server every time, never an answer kept from before", async () => {
    let current = "s2";
    currentIs(() => current);
    const client = freshClient();
    // Une réponse fraîche d'il y a un instant, que la route ne doit pas croire.
    client.setQueryData(channelKeys.current("expenses"), "s1");
    const view = openAddress(client);
    await view.findByText("Home");

    await view.go("expenses");
    expect(await view.findByText("Subject s2")).toBeTruthy();

    // Écrit dans un autre sujet, ailleurs : l'adresse le suit.
    current = "s3";
    await act(() => view.router.navigate({ to: "/" }));
    await view.go("expenses");
    expect(await view.findByText("Subject s3")).toBeTruthy();
    expect(requests).toEqual([
      "GET /api/channels/current?agentId=expenses",
      "GET /api/channels/current?agentId=expenses",
    ]);
  });

  test("names the Bot in the request as an address part, whatever its id holds", async () => {
    currentIs(() => null);
    const view = openAddress(freshClient());
    await view.findByText("Home");

    await view.go("notes & co");

    await view.findByText("New conversation");
    expect(requests).toEqual([
      "GET /api/channels/current?agentId=notes%20%26%20co",
    ]);
    expect(view.router.state.location.search).toEqual({ agent: "notes & co" });
  });

  test("a server that doesn't answer is said, with Try again and New topic, and opens nothing in its place", async () => {
    let down = true;
    currentIs(() =>
      down ? Response.json({ error: "down" }, { status: 503 }) : "s1",
    );
    const view = openAddress(freshClient());
    await view.findByText("Home");

    await view.go("expenses");

    const alert = await view.findByRole("alert");
    expect(alert.textContent).toBe(
      "Couldn't find your current topic. Try again, or start a new topic.",
    );
    expect(view.router.state.location.pathname).toBe(
      "/bots/expenses/conversation",
    );
    expect(view.getByText("New topic").closest("a")?.getAttribute("href")).toBe(
      "/channel/new?agent=expenses",
    );
    expect(view.queryByText("New conversation")).toBeNull();

    down = false;
    await userEvent
      .setup({ document })
      .click(view.getByRole("button", { name: "Try again" }));
    expect(await view.findByText("Subject s1")).toBeTruthy();
  });
});

/*
 * CE QUI MÈNE À L'ADRESSE. « Écrire à <Nom> » du profil, et les cartes de l'accueil.
 */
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

function underRouter(node: ReactNode, client: QueryClient = freshClient()) {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => node }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

describe("ce qui mène à l'adresse", () => {
  test("Message <Bot> on the Bot's page leads to its address, to pick up the current topic", async () => {
    serving((path) =>
      path.endsWith("/lifecycle")
        ? Response.json({
            lifecycle: {
              agentId: "expenses",
              paused: false,
              pausedAt: null,
              notify: "all",
            },
          })
        : undefined,
    );
    const view = underRouter(<BotProfile agent={BOT} />);

    const link = (await view.findByText("Message Expenses")).closest("a");
    expect(link?.getAttribute("href")).toBe("/bots/expenses/conversation");
    expect(link?.textContent).toContain(
      "Pick up your current topic, or start one.",
    );
  });

  test("a Bot's card on Home leads to its address", async () => {
    serving(() => new Response(null, { status: 500 }));
    const client = freshClient();
    client.setQueryData(agentKeys.list(false), [
      {
        ...BOT,
        id: "shared-1",
        name: "Shared Agent",
        mine: false,
        visibility: "public",
      },
    ]);
    const view = underRouter(
      (() => {
        const Home = HomeRoute.options.component as () => ReactNode;
        return <Home />;
      })(),
      client,
    );

    const card = (
      await view.findByText("Shared Agent", {}, { timeout: 5000 })
    ).closest("a");
    expect(card?.getAttribute("href")).toBe("/bots/shared-1/conversation");
  });
});

/*
 * L'EN-TÊTE D'UN SUJET : Nouveau sujet et Sujets.
 */
function subject(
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
    // Lu après son dernier message : pas de non-lu, sauf où un test en pose un.
    lastReadAt: "2026-12-08T10:00:00.000Z",
    canRename: true,
    ...over,
  };
}

/** Du plus récent au plus ancien, comme le serveur les rend, épinglé compris. */
const SUBJECTS = [
  subject("s1", {
    summary: "Budget 2027",
    lastMessageAt: "2026-12-08T09:00:00.000Z",
  }),
  subject("s2", {
    summary: "Receipts",
    lastMessageAt: "2026-12-07T09:00:00.000Z",
  }),
  subject("s3", {
    summary: "Weekly check-in",
    task: true,
    pinned: true,
    lastMessageAt: "2026-12-01T09:00:00.000Z",
  }),
];

function servingSubjects(subjects: ChannelSummary[], current = "s1") {
  serving((path, method) => {
    if (path.startsWith("/api/channels/current?"))
      return Response.json({ channelId: current });
    if (method === "GET" && path.startsWith("/api/channels?"))
      return Response.json({
        channels: path.includes("alone=true") ? subjects : [],
        nextCursor: null,
      } satisfies ChannelPage);
    if (method === "PUT" && path.endsWith("/title"))
      return new Response(null, { status: 204 });
    if (method === "DELETE") return new Response(null, { status: 204 });
    return undefined;
  });
}

/** L'en-tête du sujet à l'écran, sous un routeur qui sait l'accueil, `/channel/new` et un sujet. */
function openHeader(shown: string, newSubject = true) {
  const root = createRootRoute({ component: Outlet });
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
  const page = createRoute({
    path: "/channel/$channelId",
    getParentRoute: () => root,
    component: function Header() {
      const { channelId } = useParams({ strict: false }) as {
        channelId: string;
      };
      return (
        <>
          <p>Subject {channelId}</p>
          <SubjectHeaderActions
            agentId="expenses"
            channelId={channelId}
            newSubject={newSubject}
          />
        </>
      );
    },
  });
  const router = createRouter({
    routeTree: root.addChildren([home, blank, page]),
    history: createMemoryHistory({ initialEntries: [`/channel/${shown}`] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return Object.assign(view, { router, user: userEvent.setup({ document }) });
}

const topicsButton = (view: ReturnType<typeof openHeader>) =>
  view.findByRole("button", { name: /^Topics/ });

async function openTopics(view: ReturnType<typeof openHeader>) {
  await view.user.click(await topicsButton(view));
  await view.findByText("Budget 2027");
  return view.container.ownerDocument.body;
}

const rowOf = (body: HTMLElement, id: string) => {
  const found = body.querySelector<HTMLElement>(`[data-subject="${id}"]`);
  if (!found) throw new Error(`no row ${id}`);
  return found;
};

describe("l'en-tête d'un sujet", () => {
  test("New topic leads to a blank page for this Bot: the first message makes the topic", async () => {
    servingSubjects(SUBJECTS);
    const view = openHeader("s2");

    const button = (await view.findByText("New topic")).closest("a");
    expect(button?.getAttribute("href")).toBe("/channel/new?agent=expenses");
    await view.user.click(button as HTMLElement);
    expect(await view.findByText("New conversation")).toBeTruthy();
    expect(requests.filter((request) => !request.startsWith("GET "))).toEqual(
      [],
    );
  });

  test("New topic isn't offered where the header says not to, and Topics still is", async () => {
    servingSubjects(SUBJECTS);
    const view = openHeader("s2", false);

    expect(await topicsButton(view)).toBeTruthy();
    expect(view.queryByText("New topic")).toBeNull();
  });

  test("Topics lists this Bot's topics as the server orders them, with the current one and assigned tasks marked", async () => {
    servingSubjects(SUBJECTS, "s1");
    const view = openHeader("s2");
    const body = await openTopics(view);

    expect(requests).toContain("GET /api/channels?agentId=expenses&alone=true");
    await waitFor(() =>
      expect(rowOf(body, "s1").textContent).toContain("Current topic"),
    );
    // Par récence : le sujet épinglé, plus ancien, reste à sa place.
    expect(
      [...body.querySelectorAll("[data-subject]")].map((row) =>
        row.getAttribute("data-subject"),
      ),
    ).toEqual(["s1", "s2", "s3"]);
    expect(rowOf(body, "s2").textContent).not.toContain("Current topic");
    // La conversation d'une tâche démarrée depuis un point de suivi : « Delegated task » en anglais,
    // « Tâche confiée » en français (test suivant). Un relais n'y est jamais (#740).
    expect(rowOf(body, "s3").textContent).toContain("Delegated task");
    expect(rowOf(body, "s1").textContent).not.toContain("Delegated task");
    // Le sujet à l'écran est dit comme tel.
    expect(
      within(rowOf(body, "s2")).getByRole("link").getAttribute("aria-current"),
    ).toBe("page");
    expect(
      within(rowOf(body, "s1")).getByRole("link").getAttribute("href"),
    ).toBe("/channel/s1");
  });

  /*
   * Escouade (#740) : « Tâche confiée » ne nomme que la tâche démarrée depuis un point de suivi.
   * L'activité d'un collègue IA appelle un relais « Passage de relais »
   * (`activite-passage-de-relais.test.tsx`) ; **Sujets** garde « Tâche confiée ».
   */
  test("en français, Sujets marque la conversation d'une tâche confiée « Tâche confiée »", async () => {
    setLocale("fr");
    try {
      servingSubjects(SUBJECTS, "s1");
      const view = openHeader("s2");
      await view.user.click(
        await view.findByRole("button", { name: /^Sujets/ }),
      );
      await view.findByText("Budget 2027");
      const body = view.container.ownerDocument.body;
      await waitFor(() =>
        expect(rowOf(body, "s3").textContent).toContain("Tâche confiée"),
      );
      expect(rowOf(body, "s1").textContent).not.toContain("Tâche confiée");
      expect(body.textContent).not.toContain("Passage de relais");
    } finally {
      setLocale("en");
    }
  });

  test("a topic opens from the list", async () => {
    servingSubjects(SUBJECTS);
    const view = openHeader("s2");
    const body = await openTopics(view);

    await view.user.click(within(rowOf(body, "s1")).getByRole("link"));

    expect(await view.findByText("Subject s1")).toBeTruthy();
    expect(view.router.state.location.pathname).toBe("/channel/s1");
  });

  test("a topic is renamed from the list", async () => {
    servingSubjects(SUBJECTS);
    const view = openHeader("s2");
    const body = await openTopics(view);

    await view.user.click(
      within(rowOf(body, "s1")).getByRole("button", {
        name: "Actions for Budget 2027",
      }),
    );
    await view.user.click(
      await view.findByRole("menuitem", { name: "Rename topic…" }),
    );
    const name = await view.findByRole("textbox", { name: "Name" });
    await view.user.clear(name);
    await view.user.type(name, "Budget 2028");
    await view.user.click(view.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(bodies["PUT /api/channels/s1/title"]).toEqual({
        title: "Budget 2028",
      }),
    );
  });

  test("another topic is deleted from the list, once confirmed, and the one on screen stays", async () => {
    servingSubjects(SUBJECTS);
    const view = openHeader("s2");
    const body = await openTopics(view);

    await view.user.click(
      within(rowOf(body, "s1")).getByRole("button", {
        name: "Actions for Budget 2027",
      }),
    );
    await view.user.click(
      await view.findByRole("menuitem", { name: "Delete topic…" }),
    );
    const dialog = await view.findByRole("dialog");
    expect(
      within(dialog).getByRole("heading", { name: "Delete Budget 2027?" }),
    ).toBeTruthy();
    // Un sujet n'a qu'une personne : la boîte ne parle pas des participants.
    expect(dialog.textContent).toContain(
      "It disappears from your topics, with its messages.",
    );
    expect(dialog.textContent).not.toContain("everyone");
    expect(requests).not.toContain("DELETE /api/channels/s1");
    await view.user.click(view.getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(requests).toContain("DELETE /api/channels/s1"));
    expect(view.router.state.location.pathname).toBe("/channel/s2");
  });

  test("deleting the topic on screen leaves it for Home first", async () => {
    servingSubjects(SUBJECTS);
    const view = openHeader("s2");
    const body = await openTopics(view);

    await view.user.click(
      within(rowOf(body, "s2")).getByRole("button", {
        name: "Actions for Receipts",
      }),
    );
    await view.user.click(
      await view.findByRole("menuitem", { name: "Delete topic…" }),
    );
    await view.user.click(await view.findByRole("button", { name: "Delete" }));

    await waitFor(() => expect(requests).toContain("DELETE /api/channels/s2"));
    expect(await view.findByText("Home")).toBeTruthy();
  });

  test("an assigned task's conversation keeps its words in the list", async () => {
    servingSubjects(SUBJECTS);
    const view = openHeader("s2");
    const body = await openTopics(view);

    await view.user.click(
      within(rowOf(body, "s3")).getByRole("button", {
        name: "Actions for Weekly check-in",
      }),
    );
    expect(
      await view.findByRole("menuitem", { name: "Delete conversation…" }),
    ).toBeTruthy();
    expect(
      view.getByRole("menuitem", { name: "Rename conversation…" }),
    ).toBeTruthy();
    expect(view.queryByRole("menuitem", { name: "Delete topic…" })).toBeNull();

    // Escouade (#781) : sa boîte de suppression aussi, jamais celle d'un sujet (choix 11 de la PR 761).
    await view.user.click(
      view.getByRole("menuitem", { name: "Delete conversation…" }),
    );
    const dialog = await view.findByRole("dialog");
    expect(dialog.textContent).toContain(
      "It disappears for everyone in the conversation.",
    );
    expect(dialog.textContent).not.toContain("your topics");
  });

  test("a topic with no message yet is said so in the list, not with the button's New topic", async () => {
    servingSubjects(
      [
        subject("s4", {
          lastMessage: null,
          lastMessageAgentId: null,
          lastMessageAt: null,
        }),
      ],
      "s4",
    );
    const view = openHeader("s2");
    await view.user.click(await topicsButton(view));
    const body = view.container.ownerDocument.body;

    await waitFor(() =>
      expect(rowOf(body, "s4").textContent).toContain("Topic with no messages"),
    );
    expect(rowOf(body, "s4").textContent).not.toContain("New topic");
    expect(
      within(rowOf(body, "s4")).getByRole("button", {
        name: "Actions for Topic with no messages",
      }),
    ).toBeTruthy();
  });

  test("with no topic yet, the list says so", async () => {
    servingSubjects([], "");
    const view = openHeader("s2");
    await view.user.click(await topicsButton(view));

    expect(await view.findByText("No topics yet.")).toBeTruthy();
  });

  test.each([
    ["the topic on screen", "s2", false],
    ["another topic", "s1", true],
    ["an assigned task's conversation", "s3", true],
  ] as const)(
    "Topics carries the dot when %s has an unread message: %p",
    async (_label, unread, dot) => {
      servingSubjects(
        SUBJECTS.map((row) =>
          row.id === unread
            ? { ...row, lastReadAt: "2026-11-30T09:00:00.000Z" }
            : row,
        ),
      );
      const view = openHeader("s2");

      await waitFor(() =>
        expect(requests).toContain(
          "GET /api/channels?agentId=expenses&alone=true",
        ),
      );
      await waitFor(async () =>
        expect((await topicsButton(view)).getAttribute("aria-label")).toBe(
          dot ? "Topics, another topic has an unread message" : "Topics",
        ),
      );
      await settleReactWork();
      expect(
        view.container.querySelector('[data-slot="subjects-unread"]') !== null,
      ).toBe(dot);
    },
  );
});

/*
 * UN SUJET, OU PAS. Un groupe et la conversation d'une tâche confiée gardent les mots d'une
 * conversation, et Nouveau sujet n'est pas proposé pour un collègue IA supprimé ou illisible.
 */
describe("ce qui est un sujet", () => {
  test.each([
    ["a conversation with one Bot", { agentIds: ["a"] }, true],
    ["an assigned task's conversation", { agentIds: ["a"], task: true }, false],
    ["a group", { agentIds: ["a", "b"] }, false],
  ] as const)("%s is a topic: %p", (_label, channel, expected) => {
    expect(isSubject({ ...channel, agentIds: [...channel.agentIds] })).toBe(
      expected,
    );
  });

  test.each([
    ["a topic with a Bot that can be read", ["a"], true, true, true],
    ["a topic whose Bot was deleted", ["a"], false, true, false],
    ["a topic whose Bot can't be read any more", ["a"], true, false, false],
    ["a group", ["a", "b"], true, true, false],
  ] as const)(
    "the header offers New topic on %s: %p",
    (_label, agentIds, active, readable, expected) => {
      expect(
        offersNewSubject({ agentIds: [...agentIds], active }, readable),
      ).toBe(expected);
    },
  );

  test("nothing loaded yet offers no New topic", () => {
    expect(offersNewSubject(undefined, true)).toBe(false);
  });
});

describe("les mots d'un sujet", () => {
  function drawActions(subjectWords?: boolean) {
    serving(() => Response.json({ channels: [], nextCursor: null }));
    return render(
      <QueryClientProvider client={freshClient()}>
        <ConversationActions
          channelId="c1"
          leave={async () => {}}
          name="Budget 2027"
          subject={subjectWords}
        />
      </QueryClientProvider>,
    );
  }

  test("the Bot panel says This topic and Delete topic… for a topic, and its dialog speaks of no one else", async () => {
    const view = drawActions(true);
    expect(
      await view.findByRole("heading", { name: "This topic" }),
    ).toBeTruthy();
    expect(view.queryByText("This conversation")).toBeNull();

    await userEvent
      .setup({ document })
      .click(view.getByRole("button", { name: "Delete topic…" }));
    const dialog = await view.findByRole("dialog");
    expect(dialog.textContent).toContain(
      "It disappears from your topics, with its messages.",
    );
    expect(dialog.textContent).not.toContain("everyone");
  });

  test("the Bot panel keeps This conversation for a group or an assigned task, and its dialog its participants", async () => {
    const view = drawActions();
    expect(
      await view.findByRole("heading", { name: "This conversation" }),
    ).toBeTruthy();

    await userEvent
      .setup({ document })
      .click(view.getByRole("button", { name: "Delete conversation…" }));
    expect((await view.findByRole("dialog")).textContent).toContain(
      "It disappears for everyone in the conversation.",
    );
  });

  /** Une demande en attente, comme `GET /api/approvals` la rend. */
  function servingApproval() {
    serving((path) => {
      if (path === "/api/me")
        return Response.json({
          user: {
            id: "me",
            email: "maya@example.com",
            name: "Maya",
            role: "user",
            onboarding: { completedAt: "2026-12-01T00:00:00Z", step: 4 },
          },
        });
      if (path === "/api/settings/preferences")
        return Response.json({
          preferences: {
            ...DEFAULT_USER_PREFERENCES,
            approvalCardExplained: true,
          },
        });
      if (path === "/api/approvals")
        return Response.json({
          enabled: false,
          rules: [],
          teamRules: [],
          questions: [],
          conversationGrants: [
            {
              id: "grant-1",
              threadId: "thread-1",
              toolRef: "composio-slack/SLACK_SEND_MESSAGE",
              scope: "composio-slack",
              kind: "sending",
              createdAt: "2026-12-08T09:00:00.000Z",
            },
          ],
          requests: [
            {
              id: "r0",
              status: "pending",
              createdAt: "2026-12-08T09:00:00Z",
              action: {
                actorId: "me",
                botId: "expenses",
                toolRef: "computer_write_file",
                effect: "write",
                scope: "workspace",
                threadId: "thread-1",
                runId: "run-1",
                toolCallId: "r0-call",
                actionDigest: "digest-1",
                args: { path: "notes.md" },
                target: null,
                policy: {
                  behaviour: "ask",
                  source: "personal_rule",
                  reason: "A rule asks before this kind of action.",
                },
              },
            },
          ],
        });
      return undefined;
    });
  }

  const choices = (view: ReturnType<typeof render>) =>
    view.getAllByRole("radio").map((radio) => radio.getAttribute("aria-label"));

  test.each([
    [
      "in a topic",
      true,
      "Allow for this topic",
      "Allowed in this topic",
      "Send message on Slack is allowed in this topic.",
    ],
    [
      "in a group or an assigned task",
      false,
      "Allow for this conversation",
      "Allowed in this conversation",
      "Send message on Slack is allowed in this conversation.",
    ],
  ] as const)(
    "an approval card %s offers %p, and says what it allowed there",
    async (_label, inSubject, choice, region, line) => {
      servingApproval();
      const view = render(
        <QueryClientProvider client={freshClient()}>
          <SujetContext.Provider value={inSubject}>
            <ConversationAllowances threadId="thread-1" />
            <InlineApproval fallback={null} toolCallId="r0-call" />
          </SujetContext.Provider>
        </QueryClientProvider>,
      );

      await view.findAllByRole("radio");
      expect(choices(view)).toEqual([
        "Allow once",
        choice,
        "Always allow here",
        "Deny",
      ]);
      const allowed = await view.findByRole("region", { name: region });
      expect(allowed.textContent).toContain(line);
    },
  );

  test("outside a topic's screen, the card keeps the conversation's words", async () => {
    servingApproval();
    const view = render(
      <QueryClientProvider client={freshClient()}>
        <InlineApproval fallback={null} toolCallId="r0-call" />
      </QueryClientProvider>,
    );
    await view.findAllByRole("radio");
    expect(choices(view)).toContain("Allow for this conversation");
    expect(choices(view)).not.toContain("Allow for this topic");
  });

  test("a turn refused as too long says what to start where it is read", () => {
    const said =
      "Albert turned down the request because this conversation is too long for the model. Start a new conversation, then try again.";
    expect(stoppedReason(said)).toBe(said);
    expect(stoppedReason(said, "conversation")).toBe(said);
    expect(stoppedReason(new Error(said), "subject")).toBe(
      "Albert turned down the request because this topic is too long for the model. Start a new topic, then try again.",
    );
    setLocale("fr");
    try {
      expect(stoppedReason(said, "subject")).toBe(
        "Albert a refusé la demande : ce sujet est trop long pour le modèle. Commencez un nouveau sujet, puis réessayez.",
      );
    } finally {
      setLocale("en");
    }
  });
});

/*
 * LA LISTE DES SUJETS SUIT LES ÉVÈNEMENTS, comme la barre : un message la remet dans l'ordre, une
 * suppression l'ôte, et un sujet qu'elle ne connaît pas la fait relire seulement s'il est de ce
 * collègue IA seul.
 */
describe("la liste des sujets suit les évènements", () => {
  const cache = (channels: ChannelSummary[]) => ({
    pages: [{ channels, nextCursor: null }],
    pageParams: [""],
  });
  const event = (
    channelId: string,
    over: Partial<ChannelActivityEvent> = {},
  ): ChannelActivityEvent => ({
    channelId,
    lastMessage: "New.",
    lastMessageAt: "2026-12-08T11:00:00.000Z",
    lastMessageAgentId: "expenses",
    ...over,
  });

  test("its key sits under the roster's, so whatever refreshes the roster refreshes it", () => {
    expect(channelKeys.subjects("expenses").slice(0, 2)).toEqual([
      ...channelKeys.list(),
    ]);
    expect(channelKeys.subjectLists()).toEqual(
      channelKeys.subjects("expenses").slice(0, 3) as never,
    );
  });

  test("a message moves its topic to the top, by recency only", () => {
    const data = cache(SUBJECTS);
    const after = subjectListAfter(data, event("s3"), undefined, "expenses");
    if (after === "refetch" || !after) throw new Error("not patched");
    expect(after.pages[0]?.channels.map((row) => row.id)).toEqual([
      "s3",
      "s1",
      "s2",
    ]);
  });

  test("a deleted topic leaves the list", () => {
    const after = subjectListAfter(
      cache(SUBJECTS),
      event("s1", { deleted: true }),
      undefined,
      "expenses",
    );
    if (after === "refetch" || !after) throw new Error("not patched");
    expect(after.pages[0]?.channels.map((row) => row.id)).toEqual(["s2", "s3"]);
  });

  test.each([
    ["a new topic with this Bot", ["expenses"], "refetch"],
    ["a conversation with another Bot", ["mail"], "kept"],
    ["a group with this Bot", ["expenses", "mail"], "kept"],
    ["a conversation the roster doesn't know either", null, "refetch"],
  ] as const)("%s: the list is %s", (_label, agentIds, fate) => {
    const data = cache(SUBJECTS);
    const roster = agentIds
      ? cache([...SUBJECTS, subject("s9", { agentIds: [...agentIds] })])
      : cache(SUBJECTS);
    const after = subjectListAfter(data, event("s9"), roster, "expenses");
    expect(
      after === "refetch" ? "refetch" : after === data ? "kept" : after,
    ).toBe(fate);
  });

  test("a list nobody opened stays unopened", () => {
    expect(
      subjectListAfter(undefined, event("s1"), undefined, "expenses"),
    ).toBeUndefined();
  });

  test.each([
    ["a new name", { summary: "Budget 2028" }, true],
    ["a person's first words", { opening: "Where is the budget?" }, true],
    ["an ordinary message", {}, false],
  ] as const)(
    "%s makes the header of that conversation read its title again: %p",
    (_label, over, reread) => {
      const client = freshClient();
      for (const id of ["s1", "s2"])
        client.setQueryData(channelKeys.detail(id), {
          id,
          name: "Expenses",
          agentIds: ["expenses"],
          threadId: `thread-${id}`,
          active: true,
          lastMessageAt: null,
          title: "Budget 2027",
        });
      client.setQueryData(channelKeys.subjects("expenses"), cache(SUBJECTS));

      followSubjects(client, event("s1", over));

      expect(
        client.getQueryState(channelKeys.detail("s1"))?.isInvalidated,
      ).toBe(reread);
      // Seulement la conversation renommée.
      expect(
        client.getQueryState(channelKeys.detail("s2"))?.isInvalidated,
      ).toBe(false);
    },
  );
});

/*
 * CE QUI CRÉE UN SUJET EN COURS. Seule une conversation que la personne commence pour y écrire le
 * dit au serveur (`writing`) ; celle d'une tâche programmée, créée par son formulaire, ne le dit pas.
 * Le serveur, lui, ne pose le pointeur que sur ce mot (`sujet-en-cours.integration.test.ts`).
 */
describe("ce qui crée le sujet en cours", () => {
  const created = () => bodies["POST /api/channels"];

  test("starting a conversation with a first message tells the server the person writes in it", async () => {
    serving((path, method) =>
      path === "/api/channels" && method === "POST"
        ? Response.json(
            {
              channel: {
                id: "s9",
                name: "Expenses",
                agentIds: ["expenses"],
                threadId: "thread-s9",
                active: true,
                lastMessageAt: null,
              },
            },
            { status: 201 },
          )
        : undefined,
    );
    const client = freshClient();

    await createChannelMutationOptions(client).mutationFn?.(["expenses"], {
      client,
      meta: undefined,
    });

    expect(created()).toEqual({ agentIds: ["expenses"], writing: true });
  });

  /*
   * Escouade (#781) : un sujet commencé avec un modèle choisi, que le serveur refuse d'enregistrer, est
   * défait avant son premier envoi. Le pointeur qu'il avait pris revient à celui que sa création a
   * remplacé : l'application rapporte ce que le serveur lui a rendu
   * (`sujet-en-cours.integration.test.ts` pour ce que la base en fait).
   */
  test.each([
    [
      "s1",
      "DELETE /api/channels/s9?discardFailedStart=true&replacedSubject=s1",
    ],
    [null, "DELETE /api/channels/s9?discardFailedStart=true"],
  ] as const)(
    "a topic undone because its model can't be saved gives back the current topic it replaced (%s)",
    async (replacedSubject, discarded) => {
      serving((path, method) => {
        if (path === "/api/channels" && method === "POST")
          return Response.json(
            {
              channel: {
                id: "s9",
                name: "Expenses",
                agentIds: ["expenses"],
                threadId: "thread-s9",
                active: true,
                lastMessageAt: null,
              },
              replacedSubject,
            },
            { status: 201 },
          );
        if (path === "/api/channels/s9/model")
          return Response.json(
            { error: "That model isn't available. Pick another one." },
            { status: 400 },
          );
        if (method === "DELETE") return new Response(null, { status: 204 });
        return undefined;
      });
      let failure: unknown;
      function Start() {
        const { start } = useStartChannel();
        return (
          <button
            onClick={() => {
              start("expenses", "Where is the budget?", {
                model: "gpt-4o",
                effort: null,
              }).catch((error: unknown) => {
                failure = error;
              });
            }}
            type="button"
          >
            Send
          </button>
        );
      }
      const view = underRouter(<Start />);
      await userEvent
        .setup({ document })
        .click(await view.findByRole("button", { name: "Send" }));

      await waitFor(() =>
        expect(
          requests.filter((request) => request.startsWith("DELETE")),
        ).toEqual([discarded]),
      );
      await waitFor(() =>
        expect(String(failure)).toContain("That model isn't available."),
      );
    },
  );

  test("a routine's new conversation doesn't: the topic the person was writing in stays current", async () => {
    serving((path, method) => {
      if (path === "/api/channels" && method === "POST")
        return Response.json({ channel: { id: "s9" } }, { status: 201 });
      if (path === "/api/channels/s9/title")
        return new Response(null, { status: 204 });
      if (path === "/api/routines")
        return Response.json({ id: "routine-1" }, { status: 201 });
      return undefined;
    });
    const client = freshClient();

    await createRoutineMutationOptions(client).mutationFn?.(
      {
        agentId: "expenses",
        instruction: "Send me the budget every Monday.",
        cron: "0 9 * * 1",
        timezone: "Europe/Paris",
        channelId: NEW_CONVERSATION,
      },
      { client, meta: undefined },
    );

    expect(created()).toEqual({ agentIds: ["expenses"] });
    expect(requests).toContain("POST /api/routines");
  });
});
