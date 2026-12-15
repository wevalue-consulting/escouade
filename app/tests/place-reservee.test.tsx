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
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { AgentCard } from "@/components/agents/agent-card";
import { useBotPageSettled } from "@/components/bot-profile/profile";
import { BotProfilePage } from "@/components/bot-profile/profile-page";
import { BotSettingsRows } from "@/components/bot-profile/settings-rows";
import { BotRoster } from "@/components/bots/bot-roster";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { deliveryKey } from "@/lib/delivery";
import { deploymentKeys } from "@/lib/deployment/queries";
import { locale, setLocale } from "@/lib/i18n";
import { sharedUseKeys } from "@/lib/plugins/shared-use";
import { teamBotKeys } from "@/lib/team-bots";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#530) : le CLS de 0,181 mesuré en passant de la liste des collègues IA à un profil (build
 * de production, bureau). Ce qui bougeait, mesuré le 7 décembre 2026 avec les sources de chaque
 * décalage :
 *
 * - sur l'écran Collègues IA lui-même, avant le clic : « Vous attendent » arrivait après la liste,
 *   au-dessus d'elle, et poussait « Les vôtres » et « Partagés avec vous » d'environ 700 px (0,181) ;
 * - sur le profil : les lignes de « Pour vous », puis celle de l'activité, arrivaient après le reste
 *   et poussaient « Paramètres de ce collègue IA » de 290 px puis de 68 px, et chaque ligne des
 *   paramètres grandissait quand son résumé arrivait.
 *
 * Chaque page attend maintenant de connaître sa forme avant de se dessiner, d'un coup, sous son
 * titre ; une ligne des paramètres garde sa hauteur pendant que son résumé charge. Mesuré après :
 * 0 à 0,010 sur cinq passages, le reste venant de la liste des conversations de la barre latérale,
 * hors de cette page. Ces tests fixent le comportement ; la mesure se refait dans un vrai
 * navigateur (voir la PR).
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

let queryClient: QueryClient;
beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
});

function bot(overrides: Partial<AgentProfile> & { id: string }): AgentProfile {
  return {
    name: overrides.id,
    title: "Title",
    roleDescription: "Role",
    avatarSeed: "seed",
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
    ...overrides,
  };
}

/** A reply the test sends when it chooses to. */
function deferred() {
  let answer: (response: Response) => void = () => {};
  const promise = new Promise<Response>((resolve) => {
    answer = resolve;
  });
  return { promise, answer };
}

const INBOX = {
  enabled: true,
  rules: [],
  teamRules: [],
  questions: [],
  requests: [
    {
      id: "r-1",
      status: "pending",
      createdAt: "2026-12-07T09:00:00Z",
      action: {
        botId: "mine",
        toolRef: "routines.create",
        effect: "write",
        scope: "internal",
        threadId: "t-1",
        args: {},
        target: null,
      },
    },
  ],
};

function drawn(ui: () => ReactNode) {
  const rootRoute = createRootRoute();
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/",
        component: ui,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("the Bots screen draws its lists only once Needs you knows what it holds, and the board comes first", async () => {
  const approvals = deferred();
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/approvals") return approvals.promise;
    if (url.includes("/api/bots/attention"))
      return Response.json({ bots: [], lastPingId: null });
    if (url === "/api/proactive/suggestions")
      return Response.json({ suggestions: [] });
    if (url === "/api/tasks") return Response.json({ tasks: [] });
    if (url.startsWith("/api/channels"))
      // `colleagues` : la liste de la barre, que lit l'écran Collègues IA (#1055).
      return Response.json({ channels: [], nextCursor: null, colleagues: [] });
    return Response.json({
      agents: url.includes("hidden=true") ? [] : [bot({ id: "mine" })],
    });
  }) as unknown as typeof fetch;
  queryClient.setQueryData(deploymentKeys.capabilities(), { edition: "team" });

  const view = drawn(BotRoster);
  await waitFor(() =>
    expect(queryClient.getQueryState(agentKeys.list(false))?.status).toBe(
      "success",
    ),
  );
  await act(settleReactWork);
  // The Bots are in; the board is not: nothing is drawn that it would push down.
  expect(view.queryByRole("heading", { name: "Yours" })).toBeNull();

  await act(async () => {
    approvals.answer(Response.json(INBOX));
  });

  const board = await view.findByRole("heading", { name: "Needs you" });
  const yours = view.getByRole("heading", { name: "Yours" });
  expect(
    board.compareDocumentPosition(yours) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

test("once drawn, the Bots screen stays when a read that failed is tried again", async () => {
  let approvalsAsked = 0;
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/api/approvals") {
      approvalsAsked += 1;
      return new Response(null, { status: 500 });
    }
    if (url === "/api/proactive/suggestions")
      return Response.json({ suggestions: [] });
    if (url === "/api/tasks") return Response.json({ tasks: [] });
    if (url.startsWith("/api/channels"))
      // `colleagues` : la liste de la barre, que lit l'écran Collègues IA (#1055).
      return Response.json({ channels: [], nextCursor: null, colleagues: [] });
    if (url.includes("/api/bots/attention"))
      return Response.json({ bots: [], lastPingId: null });
    return Response.json({
      agents: url.includes("hidden=true") ? [] : [bot({ id: "mine" })],
    });
  }) as unknown as typeof fetch;
  queryClient.setQueryData(deploymentKeys.capabilities(), { edition: "team" });

  const view = drawn(BotRoster);
  expect(await view.findByRole("heading", { name: "Yours" })).toBeTruthy();
  const asked = approvalsAsked;

  // A failed read with no data goes back to pending when it is tried again.
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: ["approvals"] });
  });
  await act(settleReactWork);

  expect(approvalsAsked).toBeGreaterThan(asked);
  expect(view.getByRole("heading", { name: "Yours" })).toBeTruthy();
  // And it is not asked again and again: the screen does not come and go.
  expect(approvalsAsked).toBeLessThan(asked + 5);
});

/** What the Bot's page decides, drawn as one word. */
function Settled({ agentId }: { agentId: string }) {
  return <p>{useBotPageSettled(agentId, false) ? "settled" : "waiting"}</p>;
}

/** Everything a Bot's page reads to know its shape, answered, but its state. */
function seedAllButLifecycle(agentId: string) {
  queryClient.setQueryData(botLifecycleKeys.activity(agentId), {
    inProgress: [],
    scheduled: [],
    completed: [],
  });
  queryClient.setQueryData(["approvals"], { ...INBOX, requests: [] });
  queryClient.setQueryData(["tasks", "list"], []);
  queryClient.setQueryData(["proactive", "suggestions"], []);
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "person",
    email: "person@example.test",
    role: "user",
  });
  queryClient.setQueryData(teamBotKeys.all, { teamBots: [] });
  queryClient.setQueryData(deploymentKeys.capabilities(), { edition: "team" });
  queryClient.setQueryData(deliveryKey, { available: [], bindings: [] });
}

test("a Bot's page waits for its state before drawing anything under its title", async () => {
  const lifecycle = deferred();
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/lifecycle")) return lifecycle.promise;
    if (url.startsWith("/api/channels"))
      // `colleagues` : la liste de la barre, que lit l'écran Collègues IA (#1055).
      return Response.json({ channels: [], nextCursor: null, colleagues: [] });
    return Response.json({}, { status: 404 });
  }) as unknown as typeof fetch;
  seedAllButLifecycle("subventions");

  const view = drawn(() => <Settled agentId="subventions" />);
  expect(await view.findByText("waiting")).toBeTruthy();

  await act(async () => {
    lifecycle.answer(Response.json({ paused: false, notify: "all" }));
  });

  expect(await view.findByText("settled")).toBeTruthy();
});

test("a settings row keeps a line for its answer while it loads, hidden from screen readers", async () => {
  global.fetch = (async () =>
    new Promise<Response>(() => {})) as unknown as typeof fetch;
  seedAllButLifecycle("subventions");

  const view = drawn(() => (
    <BotSettingsRows agent={bot({ id: "subventions", name: "Subventions" })} />
  ));

  const goals = await view.findByText("Goals");
  const row = goals.closest('[data-slot="item"]');
  const line = row?.querySelector('[data-slot="item-description"]');
  expect(line?.textContent).toBe(" ");
  expect(line?.querySelector("[aria-hidden]")).not.toBeNull();
});

/** What the Bot's page decides, for someone who manages the Bot or not. */
function SettledFor({
  agentId,
  canManage,
}: {
  agentId: string;
  canManage: boolean;
}) {
  return <p>{useBotPageSettled(agentId, canManage) ? "settled" : "waiting"}</p>;
}

/** Everything a Bot's page reads to know its shape, answered. */
function seedAll(agentId: string) {
  seedAllButLifecycle(agentId);
  queryClient.setQueryData(botLifecycleKeys.lifecycle(agentId), {
    paused: false,
    notify: "all",
  });
  queryClient.setQueryData(sharedUseKeys.bot(agentId), { apps: [] });
}

/*
 * Each read the page waits on, held in turn while every other one has answered: the page waits for
 * it alone. Without one of them in `useBotPageSettled`, its row would arrive after the rest and push
 * them down, which is the shift this page was measured for.
 */
const HELD = [
  {
    name: "its activity",
    key: botLifecycleKeys.activity("subventions"),
    url: (url: string) => url.endsWith("/activity"),
    answer: { inProgress: [], scheduled: [], completed: [] },
    canManage: false,
  },
  {
    name: "what it waits on you for (Needs you)",
    key: ["approvals"],
    url: (url: string) => url === "/api/approvals",
    answer: { ...INBOX, requests: [] },
    canManage: false,
  },
  {
    name: "where you can be reached, for its settings rows",
    key: deliveryKey,
    url: (url: string) => url === "/api/delivery",
    answer: { available: [], bindings: [] },
    canManage: false,
  },
  {
    name: "the shared apps it is refused, for someone who manages it",
    key: sharedUseKeys.bot("subventions"),
    url: (url: string) => url.startsWith("/api/approvals/shared-use/bot/"),
    answer: { apps: [] },
    canManage: true,
  },
] as const;

for (const held of HELD)
  test(`a Bot's page waits for ${held.name}, and draws once it has answered`, async () => {
    const reply = deferred();
    global.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (held.url(url)) return reply.promise;
      if (url.startsWith("/api/channels"))
        return Response.json({ channels: [], nextCursor: null });
      return Response.json({}, { status: 404 });
    }) as unknown as typeof fetch;
    seedAll("subventions");
    queryClient.removeQueries({ queryKey: held.key, exact: true });

    const view = drawn(() => (
      <SettledFor agentId="subventions" canManage={held.canManage} />
    ));
    expect(await view.findByText("waiting")).toBeTruthy();
    // Still waiting once every other read has been asked again: it is this one it waits for.
    await act(settleReactWork);
    expect(view.getByText("waiting")).toBeTruthy();

    await act(async () => {
      reply.answer(Response.json(held.answer));
    });
    expect(await view.findByText("settled")).toBeTruthy();
  });

test("the Bot's page draws nothing under its title until its shape is known, then all of it at once", async () => {
  const lifecycle = deferred();
  const subventions = bot({ id: "subventions", name: "Subventions" });
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/lifecycle")) return lifecycle.promise;
    if (url === "/api/agents/subventions")
      return Response.json({ agent: subventions });
    if (url.startsWith("/api/channels"))
      // `colleagues` : la liste de la barre, que lit l'écran Collègues IA (#1055).
      return Response.json({ channels: [], nextCursor: null, colleagues: [] });
    return Response.json({}, { status: 404 });
  }) as unknown as typeof fetch;
  seedAllButLifecycle("subventions");
  queryClient.setQueryData(sharedUseKeys.bot("subventions"), { apps: [] });
  queryClient.setQueryData(agentKeys.detail("subventions"), subventions);

  const view = drawn(() => <BotProfilePage agentId="subventions" />);
  // The title is there from the start.
  expect(
    await view.findByRole("heading", { name: "Subventions", level: 1 }),
  ).toBeTruthy();
  await act(settleReactWork);
  // Nothing under it yet: not its settings, which would be pushed down by every row arriving later.
  expect(view.queryByText("Goals")).toBeNull();

  await act(async () => {
    lifecycle.answer(Response.json({ paused: false, notify: "all" }));
  });
  expect(await view.findByText("Goals")).toBeTruthy();
});

for (const canManage of [true, false]) {
  const gestion = canManage ? "avec gestion" : "en lecture seule";
  test(`un profil retardé affiche les rubriques ensemble, ${gestion}`, async () => {
    const id = "subventions";
    const profil = deferred();
    const applications = deferred();
    let lecturesApplications = 0;
    seedAll(id);
    queryClient.removeQueries({ queryKey: sharedUseKeys.bot(id), exact: true });
    global.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `/api/agents/${id}`) return profil.promise;
      if (url === `/api/approvals/shared-use/bot/${id}`) {
        lecturesApplications++;
        return applications.promise;
      }
      if (url.startsWith("/api/channels"))
        return Response.json({ channels: [], nextCursor: null });
      return Response.json({}, { status: 404 });
    }) as unknown as typeof fetch;

    const view = drawn(() => <BotProfilePage agentId={id} />);
    expect(
      await view.findByRole("heading", { name: "Bot", level: 1 }),
    ).toBeTruthy();
    await act(settleReactWork);
    expect(view.queryByText("Goals")).toBeNull();
    expect(lecturesApplications).toBe(0);

    await act(async () => {
      profil.answer(
        Response.json({ agent: bot({ id, name: "Subventions", canManage }) }),
      );
    });
    expect(
      await view.findByRole("heading", { name: "Subventions", level: 1 }),
    ).toBeTruthy();

    if (canManage) {
      await waitFor(() => expect(lecturesApplications).toBe(1));
      expect(view.queryByRole("heading", { name: "For you" })).toBeNull();
      expect(view.queryByText("Goals")).toBeNull();
      await act(async () => {
        applications.answer(
          Response.json({
            apps: [{ serverId: "archives", title: "Archives", covered: false }],
            pending: [],
          }),
        );
      });
    }
    expect(await view.findByText("Goals")).toBeTruthy();
    expect(
      Boolean(
        view.queryByRole("button", { name: "Request approval for Archives" }),
      ),
    ).toBe(canManage);
    if (!canManage) expect(lecturesApplications).toBe(0);
  });
}

test("#557 : le lien de la carte nomme Anne", async () => {
  const avant = locale();
  setLocale("fr");
  try {
    const view = drawn(() => (
      <AgentCard agent={bot({ id: "anne", name: "Anne" })} />
    ));
    expect(
      (await view.findByLabelText("Voir le détail d'Anne")).getAttribute(
        "href",
      ),
    ).toBe("/bots/anne");
  } finally {
    setLocale(avant);
  }
});
