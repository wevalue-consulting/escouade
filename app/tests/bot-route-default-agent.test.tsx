import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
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
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { frontendApprovalSnapshot } from "@/lib/copilot/approval-context";
import { Route as BotRoute } from "@/routes/_authed/_app/bot";
import {
  botChatAgent,
  provideBotChatAgent,
} from "./bot-route-default-agent.fixture";

let originalRect: typeof HTMLElement.prototype.getBoundingClientRect;
beforeAll(() => {
  GlobalRegistrator.register();
  originalRect = HTMLElement.prototype.getBoundingClientRect;
  // The Bot's shared agent, for this file only: the files that follow get the real `useAgent`.
  provideBotChatAgent(true);
});

const originalFetch = global.fetch;

afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
  HTMLElement.prototype.getBoundingClientRect = originalRect;
});

afterAll(() => {
  provideBotChatAgent(false);
  GlobalRegistrator.unregister();
});

function agent(
  overrides: Partial<AgentProfile> & { id: string },
): AgentProfile {
  return {
    avatarSeed: "seed",
    builtIn: true,
    canManage: true,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
    hidden: false,
    pinned: false,
    mine: true,
    name: "Agent",
    roleDescription: "Role",
    systemOwned: false,
    title: "Title",
    visibility: "private",
    ...overrides,
  };
}

function queryClientWithAgents(agents: AgentProfile[]) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: Number.POSITIVE_INFINITY,
      },
    },
  });
  queryClient.setQueryData(agentKeys.list(false), agents);
  return queryClient;
}

function queryClientWithAgentsAndFetchedAgent(
  agents: AgentProfile[],
  agentId: string,
  response: Response,
) {
  global.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === `/api/agents/${agentId}`) return response.clone();
      throw new Error(`Unexpected fetch: ${url}`);
    },
    { preconnect: originalFetch.preconnect },
  );
  return queryClientWithAgents(agents);
}

function queryClientWithFailingAgents() {
  global.fetch = Object.assign(
    async () => new Response(null, { status: 500 }),
    { preconnect: originalFetch.preconnect },
  );
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
}

const rootRoute = createRootRoute({ component: Outlet });
const authedRoute = createRoute({
  id: "/_authed",
  getParentRoute: () => rootRoute,
  component: Outlet,
});
const appRoute = createRoute({
  id: "/_app",
  getParentRoute: () => authedRoute,
  component: Outlet,
});
type TestFileRouteWiring = Parameters<typeof BotRoute.update>[0] & {
  id: string;
  path: string;
  getParentRoute: () => typeof appRoute;
};

/*
 * TanStack's generated route tree wires file routes with update({ id, path, getParentRoute })
 * (app/src/routeTree.gen.ts), and the memory-router docs use an explicit test tree. The
 * createFileRoute update type exposed to tests does not include those generated wiring fields,
 * so this cast is confined to the file-route attachment point; the rendered component, router,
 * query data, and assertions stay typed.
 */
const testBotRoute = BotRoute.update({
  id: "/bot",
  path: "/bot",
  getParentRoute: () => appRoute,
} as TestFileRouteWiring);
const routeTree = rootRoute.addChildren([
  authedRoute.addChildren([appRoute.addChildren([testBotRoute])]),
]);

function renderBot(queryClient: QueryClient, initialEntry = "/bot") {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const GENERAL_ASSISTANT = agent({
  id: "general-assistant",
  name: "General Assistant",
  title: "Everyday work",
});

const PICKED_HARNESS = agent({
  builtIn: false,
  endpoint: "http://127.0.0.1:4201",
  id: "picked-harness",
  name: "LangGraph",
  title: "LangGraph",
});

test("/bot observes its Bot's runs, so a navigation the Bot asks for carries its conversation", async () => {
  type SnapshotContext = Parameters<typeof frontendApprovalSnapshot>[0];
  const call = {
    agent: botChatAgent,
    toolCall: {
      id: "call-nav",
      type: "function",
      function: {
        name: "computer_navigate",
        arguments: JSON.stringify({ url: "https://example.com" }),
      },
    },
  } as unknown as SnapshotContext;
  const view = renderBot(
    queryClientWithAgents([GENERAL_ASSISTANT]),
    "/bot?agent=general-assistant",
  );
  await view.findByTestId("copilot-chat");
  await waitFor(() => expect(botChatAgent.subscribers.length).toBe(1));
  for (const subscriber of botChatAgent.subscribers)
    subscriber.onRunInitialized?.({
      input: {
        threadId: botChatAgent.threadId,
        runId: "run-1",
        context: [],
        forwardedProps: {},
      },
      messages: [],
    });
  // What `conversationOf` in `computer-tools.tsx` joins to the navigation.
  expect(frontendApprovalSnapshot(call)).toMatchObject({
    threadId: "thread-bot",
    runId: "run-1",
    toolCallId: "call-nav",
    toolName: "computer_navigate",
    args: { url: "https://example.com" },
  });
  // Leaving the screen with no turn in flight lets the agent go.
  view.unmount();
  expect(botChatAgent.subscribers.length).toBe(0);
  expect(() => frontendApprovalSnapshot(call)).toThrow();
});

test("/bot defaults to the picked harness when this setup selected one", async () => {
  const view = renderBot(
    queryClientWithAgents([GENERAL_ASSISTANT, PICKED_HARNESS]),
  );

  expect(await view.findByRole("heading", { name: "LangGraph" })).toBeTruthy();
  expect(view.getByTestId("copilot-chat").dataset.agentId).toBe(
    "picked-harness",
  );
});

test("/bot with an empty agent query uses the normal default Bot", async () => {
  const view = renderBot(
    queryClientWithAgents([GENERAL_ASSISTANT, PICKED_HARNESS]),
    "/bot?agent=",
  );

  expect(await view.findByRole("heading", { name: "LangGraph" })).toBeTruthy();
  expect(view.getByTestId("copilot-chat").dataset.agentId).toBe(
    "picked-harness",
  );
  expect(view.queryByText('There\'s no Bot called "".')).toBeNull();
  expect(view.queryByText("There are no Bots yet.")).toBeNull();
});

test("/bot reports a failed initial roster load instead of claiming there are no Bots", async () => {
  const view = renderBot(queryClientWithFailingAgents());

  expect(
    await view.findByText("Couldn't load your Bots. Reload the page."),
  ).toBeTruthy();
  expect(view.queryByText("There are no Bots yet.")).toBeNull();
});

test("/bot preserves an explicit agent, including the built-in first agent", async () => {
  const view = renderBot(
    queryClientWithAgents([GENERAL_ASSISTANT, PICKED_HARNESS]),
    "/bot?agent=general-assistant",
  );

  expect(
    await view.findByRole("heading", { name: "General Assistant" }),
  ).toBeTruthy();
  expect(view.getByTestId("copilot-chat").dataset.agentId).toBe(
    "general-assistant",
  );
});

test("/bot preserves an explicit unknown agent as a clear missing-bot state", async () => {
  const view = renderBot(
    queryClientWithAgentsAndFetchedAgent(
      [GENERAL_ASSISTANT, PICKED_HARNESS],
      "missing-agent",
      new Response(null, { status: 404 }),
    ),
    "/bot?agent=missing-agent",
  );

  expect(
    await view.findByText('There\'s no Bot called "missing-agent".'),
  ).toBeTruthy();
  expect(view.queryByTestId("copilot-chat")).toBeNull();
});

test("/bot loads a hidden explicit agent from the detail endpoint", async () => {
  const hiddenBot = agent({
    hidden: true,
    id: "hidden-bot",
    name: "Hidden Bot",
    title: "Hidden Bot",
  });
  const view = renderBot(
    queryClientWithAgentsAndFetchedAgent(
      [GENERAL_ASSISTANT],
      "hidden-bot",
      Response.json({ agent: hiddenBot }),
    ),
    "/bot?agent=hidden-bot",
  );

  expect(await view.findByRole("heading", { name: "Hidden Bot" })).toBeTruthy();
  expect(view.getByTestId("copilot-chat").dataset.agentId).toBe("hidden-bot");
  expect(view.queryByText('There\'s no Bot called "hidden-bot".')).toBeNull();
});

test("/bot hidden lookup does not collide with the shared agent detail cache", async () => {
  const hiddenBot = agent({
    hidden: true,
    id: "hidden-bot",
    name: "Hidden Bot",
    title: "Hidden Bot",
  });
  const queryClient = queryClientWithAgentsAndFetchedAgent(
    [GENERAL_ASSISTANT],
    "hidden-bot",
    Response.json({ agent: hiddenBot }),
  );
  queryClient.setQueryData(agentKeys.detail("hidden-bot"), hiddenBot);
  const view = renderBot(queryClient, "/bot?agent=hidden-bot");

  expect(await view.findByRole("heading", { name: "Hidden Bot" })).toBeTruthy();
  expect(view.getByTestId("copilot-chat").dataset.agentId).toBe("hidden-bot");
  expect(view.queryByText('There\'s no Bot called "hidden-bot".')).toBeNull();
});

test("/bot reports an explicit agent detail load failure", async () => {
  const view = renderBot(
    queryClientWithAgentsAndFetchedAgent(
      [GENERAL_ASSISTANT],
      "error-bot",
      Response.json({ error: "detail exploded" }, { status: 500 }),
    ),
    "/bot?agent=error-bot",
  );

  expect((await view.findByRole("alert")).textContent).toBe(
    "Couldn't load this Bot. Reload the page.",
  );
  expect(view.queryByTestId("copilot-chat")).toBeNull();
});

test("/bot still falls back to the first agent when no picked harness exists", async () => {
  const otherAgent = agent({ id: "researcher", name: "Researcher" });
  const view = renderBot(
    queryClientWithAgents([GENERAL_ASSISTANT, otherAgent]),
  );

  expect(
    await view.findByRole("heading", { name: "General Assistant" }),
  ).toBeTruthy();
  expect(view.getByTestId("copilot-chat").dataset.agentId).toBe(
    "general-assistant",
  );
});

test("/bot opens a live Computer sidebar with ownership controls and preserves the chat", async () => {
  HTMLElement.prototype.getBoundingClientRect = () =>
    new DOMRect(0, 0, 1200, 800);
  global.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/control"))
        return Response.json({
          holder: "bot",
          since: "2026-09-26",
          requested: false,
          transitioning: false,
          resumeSnapshotRequired: false,
          recoveryRequired: false,
        });
      return Response.json({ error: "No frame yet" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  const view = renderBot(
    queryClientWithAgents([GENERAL_ASSISTANT, PICKED_HARNESS]),
    "/bot?agent=general-assistant",
  );
  const toggle = await view.findByRole("button", { name: "Open Computer" });
  await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
  // Taking control is offered inside the Computer, never beside the header's icon.
  expect(view.queryByRole("button", { name: "Take control" })).toBeNull();
  const chat = view.getByTestId("copilot-chat");
  fireEvent.change(view.getByRole("textbox", { name: "Chat draft" }), {
    target: { value: "Keep this conversation" },
  });
  fireEvent.click(toggle);
  const sidebarElement = await view.findByRole("region", {
    name: "Computer sidebar",
  });
  const sidebar = within(sidebarElement);
  expect(
    sidebar
      .getByRole("button", { name: "Take control" })
      .hasAttribute("disabled"),
  ).toBe(false);
  expect(
    sidebar.getByRole("button", {
      name: "Open the Bot's screen full size",
    }),
  ).toBeTruthy();
  expect(sidebar.getByRole("heading", { name: "Activity" })).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Close Computer" }));
  // Poll a boolean: Bun serializes the entire Happy DOM tree when a pending
  // element is compared with null, starving the navigation this wait observes.
  await waitFor(() => expect(sidebarElement.isConnected).toBe(false));
  expect(view.getByTestId("copilot-chat")).toBe(chat);
  expect(chat.dataset.agentId).toBe("general-assistant");
  expect(view.getByDisplayValue("Keep this conversation")).toBeTruthy();
  expect(view.getByRole("button", { name: "Open Computer" })).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "New chat" }));
  await waitFor(() =>
    expect(view.getByTestId("copilot-chat").dataset.threadId).not.toBe(
      chat.dataset.threadId,
    ),
  );
  expect(view.getByTestId("copilot-chat").dataset.agentId).toBe(
    "general-assistant",
  );
});

test("un refus explicite laisse la conversation accessible et garde son écran fermé", async () => {
  const appelsPoste: string[] = [];
  global.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.includes("/computers/")) appelsPoste.push(path);
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect },
  );
  const bot = {
    ...GENERAL_ASSISTANT,
    visibility: "private" as const,
    canManage: true,
    canUseComputer: false,
  };
  const view = renderBot(
    queryClientWithAgents([bot]),
    "/bot?agent=general-assistant&watch=true",
  );
  expect(
    await view.findByRole("heading", { name: "General Assistant" }),
  ).toBeTruthy();
  const reason = view.getByRole("button", {
    name: "Computer unavailable",
    description: "You don't have access to this Bot's computer.",
  });
  const user = userEvent.setup({ document });
  view.getByRole("button", { name: "New chat" }).focus();
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(reason);
  await user.keyboard("{Enter}[Space]");
  await user.click(reason);
  expect(view.queryByRole("region", { name: "Computer sidebar" })).toBeNull();
  expect(appelsPoste).toEqual([]);
});

/*
 * Escouade (#1481) : sans ordinateur sur le déploiement (`sansOrdinateur`, #1469), la page du
 * collègue IA ne propose ni le bouton de l'ordinateur, ni de lui faire ouvrir une page, ni le
 * panneau, même avec `?watch`. Le droit de la personne (`canUseComputer`) n'y change rien.
 */
test("sans ordinateur sur le déploiement, la page n'invite ni à ouvrir une page ni à regarder l'ordinateur", async () => {
  const appelsPoste: string[] = [];
  global.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const path = String(input);
      if (path.includes("/computers/")) appelsPoste.push(path);
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect },
  );
  const bot = {
    ...GENERAL_ASSISTANT,
    visibility: "private" as const,
    canManage: true,
    canUseComputer: true,
    sansOrdinateur: true,
  };
  const view = renderBot(
    queryClientWithAgents([bot]),
    "/bot?agent=general-assistant&watch=true",
  );
  expect(
    await view.findByRole("heading", { name: "General Assistant" }),
  ).toBeTruthy();
  expect(view.getByRole("button", { name: "New chat" })).toBeTruthy();
  for (const name of [
    "Open Computer",
    "Close Computer",
    "Computer unavailable",
  ])
    expect(view.queryByRole("button", { name })).toBeNull();
  expect(
    view.queryByText("Ask it to open a page and watch it work."),
  ).toBeNull();
  expect(view.queryByRole("region", { name: "Computer sidebar" })).toBeNull();
  expect(appelsPoste).toEqual([]);
});

test("/bot?watch=true restores the live Computer panel on reload", async () => {
  HTMLElement.prototype.getBoundingClientRect = () =>
    new DOMRect(0, 0, 1200, 800);
  global.fetch = Object.assign(
    async () =>
      Response.json({
        holder: "bot",
        since: "2026-09-26",
        requested: false,
        transitioning: false,
        resumeSnapshotRequired: false,
        recoveryRequired: false,
      }),
    { preconnect: originalFetch.preconnect },
  );
  const view = renderBot(
    queryClientWithAgents([
      {
        ...GENERAL_ASSISTANT,
        mine: false,
        canManage: false,
        canUseComputer: true,
      },
    ]),
    "/bot?agent=general-assistant&watch=true",
  );
  const sidebar = within(
    await view.findByRole("region", { name: "Computer sidebar" }),
  );
  await waitFor(() =>
    expect(
      sidebar
        .getByRole("button", { name: "Take control" })
        .hasAttribute("disabled"),
    ).toBe(false),
  );
  expect(view.getByTestId("copilot-chat").dataset.agentId).toBe(
    "general-assistant",
  );
});
