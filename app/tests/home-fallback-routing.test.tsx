import "./home-fallback-routing.fixture";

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
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { takeFirstMessage } from "@/components/channels/transcript-messages";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import { takeFailedStart } from "@/lib/channels/pending-start";
import { pluginKeys } from "@/lib/plugins/queries";
import { Route as HomeRoute } from "@/routes/_authed/_app/index";

const NativeResponse = globalThis.Response;

beforeAll(() => {
  GlobalRegistrator.register();
  // prompt-area positions its skill menu at a caret with a non-empty box.
  Range.prototype.getBoundingClientRect = () => new DOMRect(8, 8, 1, 16);
});

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  cleanup();
  // A failed start waits in the tab for the next home page; each test is its own tab.
  takeFailedStart();
});

afterAll(() => GlobalRegistrator.unregister());

function agent(
  overrides: Partial<AgentProfile> & { id: string },
): AgentProfile {
  return {
    avatarSeed: "seed",
    builtIn: false,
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

function renderHome(queryClient: QueryClient, entry = "/") {
  // Home and the placeholder it opens on send, so a start that fails behind the placeholder comes
  // back to a freshly mounted home page, as it does in the app.
  const rootRoute = createRootRoute({ component: Outlet });
  const routeTree = rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      validateSearch: HomeRoute.options.validateSearch,
      component: HomeRoute.options.component,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/start/$startId",
      component: () => <p>Starting</p>,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/channel/$channelId",
      component: () => <p>Opened</p>,
    }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [entry] }),
  });
  return Object.assign(
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
    { router },
  );
}

async function submitHomeMessage(
  view: ReturnType<typeof renderHome>,
  text: string,
) {
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(await view.findByRole("textbox", { name: "Message" }), text);
  await user.click(await view.findByRole("button", { name: "Send message" }));
}

function installHomeRoutingFetch(options: {
  routeResponse: Response;
  starts: string[][];
}) {
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/route") return options.routeResponse.clone();
      if (url === "/api/channels") {
        const body = JSON.parse(String(init?.body)) as { agentIds: string[] };
        options.starts.push(body.agentIds);
        return Response.json({
          channel: {
            busy: false,
            id: `channel-${options.starts.length}`,
            lastMessage: null,
            lastMessageAt: null,
            participantIds: body.agentIds,
            pinned: false,
            threadId: `thread-${options.starts.length}`,
            title: null,
            unread: false,
          },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    },
    { preconnect: originalFetch.preconnect },
  );
}

// A link that hands over words (`/?ask=…`): a new conversation with them in the box.
test("/ starts the box with the words a link hands over, and sends them only when the person does", async () => {
  const own = agent({
    id: "own-public",
    mine: true,
    name: "Own Public",
    visibility: "public",
  });
  const starts: string[][] = [];
  installHomeRoutingFetch({
    routeResponse: Response.json({ error: "router down" }, { status: 503 }),
    starts,
  });
  const view = renderHome(
    queryClientWithAgents([own]),
    "/?ask=Find%20my%20meeting",
  );
  const box = await view.findByRole("textbox", { name: "Message" });
  await waitFor(() => expect(box.textContent).toBe("Find my meeting"));
  expect(starts).toEqual([]);
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(await view.findByRole("button", { name: "Send message" }));
  await waitFor(() => expect(starts).toEqual([["own-public"]]));
});

test("/ fallback routing matches the server default when route selection is unavailable", async () => {
  const ownPublic = agent({
    id: "own-public",
    mine: true,
    name: "Own Public",
    visibility: "public",
  });
  const sharedPublic = agent({
    id: "shared-public",
    mine: false,
    name: "Shared Public",
    visibility: "public",
  });
  const starts: string[][] = [];
  installHomeRoutingFetch({
    routeResponse: Response.json({ error: "router down" }, { status: 503 }),
    starts,
  });
  const view = renderHome(queryClientWithAgents([ownPublic, sharedPublic]));

  await submitHomeMessage(view, "hello");

  await waitFor(() => expect(starts).toEqual([["own-public"]]));
});

test("/ keeps a successful route decision ahead of the fallback", async () => {
  const ownPublic = agent({
    id: "own-public",
    mine: true,
    name: "Own Public",
    visibility: "public",
  });
  const sharedPublic = agent({
    id: "shared-public",
    mine: false,
    name: "Shared Public",
    visibility: "public",
  });
  const starts: string[][] = [];
  installHomeRoutingFetch({
    routeResponse: Response.json({
      agentId: "shared-public",
      fallback: false,
      name: "Shared Public",
      reason: "matched",
      viaMention: false,
    }),
    starts,
  });
  const view = renderHome(queryClientWithAgents([ownPublic, sharedPublic]));

  await submitHomeMessage(view, "hello");

  await waitFor(() => expect(starts).toEqual([["shared-public"]]));
});

for (const refusal of [
  {
    status: 409,
    body: {
      error: "More than one coworker matches that name.",
      names: ["Data Analyst", "Risk Analyst"],
    },
    message: "Data Analyst, Risk Analyst",
  },
]) {
  test(`routing refusal ${refusal.status} preserves the draft and shows the explanation without starting a fallback`, async () => {
    const starts: string[][] = [];
    installHomeRoutingFetch({
      routeResponse: Response.json(refusal.body, { status: refusal.status }),
      starts,
    });
    const view = renderHome(
      queryClientWithAgents([
        agent({ id: "default", name: "Default", visibility: "public" }),
      ]),
    );
    await submitHomeMessage(view, "ask analyst");
    await waitFor(() =>
      expect(view.getByRole("alert").textContent).toContain(refusal.message),
    );
    expect(starts).toEqual([]);
    expect(view.getByRole("textbox", { name: "Message" }).textContent).toBe(
      "ask analyst",
    );
  });
}

test("send opens the placeholder at once, before a Bot is picked or a channel made", async () => {
  const asked: string[] = [];
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      // Only the writes: the page's own reads (who is signed in, the roster) are not the start.
      if (init?.method === "POST")
        asked.push(typeof input === "string" ? input : input.toString());
      // Routing never answers: whatever is on screen got there without it.
      return new Promise<Response>(() => {});
    },
    { preconnect: originalFetch.preconnect },
  );
  const view = renderHome(
    queryClientWithAgents([
      agent({ id: "default", name: "Default", visibility: "public" }),
    ]),
  );

  await submitHomeMessage(view, "hello");

  expect(await view.findByText("Starting")).toBeTruthy();
  expect(asked).toEqual(["/api/route"]);
});

test("a start that fails after the person went back home shows its words and reason on that home page", async () => {
  // Routing answers only when told to, so the person can leave the placeholder before it does.
  let answer: (response: Response) => void = () => undefined;
  global.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/route")
        return new Promise<Response>((resolve) => {
          answer = resolve;
        });
      throw new Error(`Unexpected fetch: ${url}`);
    },
    { preconnect: originalFetch.preconnect },
  );
  const view = renderHome(
    queryClientWithAgents([
      agent({ id: "default", name: "Default", visibility: "public" }),
    ]),
  );

  await submitHomeMessage(view, "ask analyst");
  expect(await view.findByText("Starting")).toBeTruthy();
  // Home's own link, while the Bot is still being picked: a home page mounted before the failure.
  await view.router.navigate({ to: "/" });
  await view.findByRole("textbox", { name: "Message" });

  answer(
    Response.json(
      {
        error: "More than one coworker matches that name.",
        names: ["Data Analyst", "Risk Analyst"],
      },
      { status: 409 },
    ),
  );

  // Both, in one wait. The reason shows in the render that restores the start, and the words reach
  // the box after it, in PromptArea's own effect, which under load runs a task later.
  await waitFor(() => {
    expect(view.getByRole("alert").textContent).toContain(
      "Data Analyst, Risk Analyst",
    );
    expect(view.getByRole("textbox", { name: "Message" }).textContent).toBe(
      "ask analyst",
    );
  });
});

test("a start that fails while the person is writing something else on home leaves the box alone", async () => {
  let answer: (response: Response) => void = () => undefined;
  global.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/route")
        return new Promise<Response>((resolve) => {
          answer = resolve;
        });
      throw new Error(`Unexpected fetch: ${url}`);
    },
    { preconnect: originalFetch.preconnect },
  );
  const view = renderHome(
    queryClientWithAgents([
      agent({ id: "default", name: "Default", visibility: "public" }),
    ]),
  );

  await submitHomeMessage(view, "ask analyst");
  expect(await view.findByText("Starting")).toBeTruthy();
  await view.router.navigate({ to: "/" });
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    await view.findByRole("textbox", { name: "Message" }),
    "something new",
  );

  answer(
    Response.json(
      {
        error: "More than one coworker matches that name.",
        names: ["Data Analyst", "Risk Analyst"],
      },
      { status: 409 },
    ),
  );

  // Nothing to wait on but the failure itself; give it the turns it needs to land.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(view.getByRole("textbox", { name: "Message" }).textContent).toBe(
    "something new",
  );
  // Kept for the next home page, which is not this test's to open.
  expect(takeFailedStart()?.text).toBe("ask analyst");
});

for (const status of [409, 500]) {
  test(`skill routing failure ${status} preserves the message without starting an incompatible fallback`, async () => {
    const starts: string[][] = [];
    const requests: unknown[] = [];
    installHomeRoutingFetch({
      routeResponse: Response.json(
        { error: "Cannot route these skills" },
        { status },
      ),
      starts,
    });
    const installed = global.fetch;
    global.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        if (input === "/api/route")
          requests.push(JSON.parse(String(init?.body)));
        return installed(input, init);
      },
      { preconnect: originalFetch.preconnect },
    );
    const client = queryClientWithAgents([
      agent({ id: "default", name: "Default", visibility: "public" }),
    ]);
    client.setQueryData(pluginKeys.forAgent("default"), {
      tools: [],
      skills: [
        { slug: "first", title: "First skill", instructions: "Use first" },
      ],
    });
    const view = renderHome(client);
    const user = userEvent.setup({ document: view.container.ownerDocument });
    await user.click(await view.findByRole("textbox", { name: "Message" }));
    await user.keyboard("/first");
    await user.click(await view.findByRole("option", { name: /First skill/ }));
    await user.click(await view.findByRole("button", { name: "Send message" }));
    await waitFor(() =>
      expect(view.getByRole("alert").textContent).toContain(
        "Cannot route these skills",
      ),
    );
    expect(requests).toEqual([{ text: "/first", skillSlugs: ["first"] }]);
    expect(starts).toEqual([]);
    expect(
      view.getByRole("textbox", { name: "Message" }).textContent,
    ).toContain("/first");
  });
}

async function homeWithFile(
  respond: () => Promise<Response> = async () =>
    NativeResponse.json({ channelId: "topic" }),
) {
  const posts: string[] = [];
  const sends: FormData[] = [];
  const topicReads: string[] = [];
  global.fetch = (async (input, init) => {
    if (String(input).endsWith("/api/channels/topic"))
      topicReads.push(view.router.state.location.pathname);
    if (init?.method === "POST") {
      posts.push(String(input));
      if (String(input) === "/api/channels/first-message") {
        sends.push(init.body as FormData);
        return respond();
      }
    }
    return NativeResponse.json({}, { status: 404 });
  }) as typeof fetch;
  const alpha = agent({ id: "a", name: "Alpha", visibility: "public" });
  const query = queryClientWithAgents([
    alpha,
    agent({ id: "b", name: "Bravo" }),
  ]);
  query.setQueryData(authKeys.currentUser(), { id: "owner" });
  query.setQueryData(pluginKeys.forAgent("a"), {
    tools: [],
    skills: [
      { slug: "first", title: "First skill", instructions: "Use first" },
    ],
  });
  const view = renderHome(query);
  const user = userEvent.setup({ document });
  const box = await view.findByRole("textbox", { name: "Message" });
  const attach = async () => {
    await user.upload(
      await view.findByLabelText("File to attach"),
      new File(
        ["WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHello."],
        "meeting.vtt",
        { type: "text/vtt" },
      ),
    );
    await view.findByText("meeting.vtt");
    return view.findByRole("combobox", { name: "File recipient" });
  };
  const send = async () =>
    user.click(await view.findByRole("button", { name: "Send message" }));
  return {
    query,
    view,
    user,
    box,
    attach,
    send,
    alpha,
    posts,
    sends,
    topicReads,
  };
}

test("accueil avec pièce : choix obligatoire puis reprise du même envoi direct après une réponse perdue", async () => {
  let lost = true;
  const { view, user, box, attach, send, posts, sends, topicReads } =
    await homeWithFile(async () => {
      if (lost) {
        lost = false;
        throw new Error("offline");
      }
      return NativeResponse.json({ channelId: "topic" });
    });
  await user.type(box, "Summarise.");
  const recipient = await attach();
  await user.click(box);
  await user.keyboard("{Enter}");
  await view.findByText(/Choose the Bot to receive/);
  expect(document.activeElement).toBe(recipient);
  await user.selectOptions(recipient, "b");
  expect(posts).toEqual([]);
  expect(box.textContent).toBe("Summarise.");
  await send();
  await view.findByText(/Couldn't confirm/);
  expect(reloadWarns()).toBe(true);
  expect(box.textContent).toBe("Summarise.");
  expect(view.getByText("meeting.vtt")).toBeTruthy();
  await send();
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe("/channel/topic"),
  );
  // #2130 : la fiche est lue depuis l'accueil, et le sujet reçoit le message à montrer.
  expect(topicReads[0]).toBe("/");
  expect(takeFirstMessage("topic")).toEqual({
    text: "Summarise.",
    alreadySent: true,
  });
  expect(posts).toEqual([
    "/api/channels/first-message",
    "/api/channels/first-message",
  ]);
  expect(sends[0].get("requestId")).toBeTruthy();
  expect(sends[1].get("requestId")).toBe(sends[0].get("requestId"));
  for (const body of sends) {
    expect(body.get("owner")).toBe("owner");
    expect(body.get("text")).toBe("Summarise.");
    expect(body.get("agentId")).toBe("b");
    expect((body.get("file") as File).name).toBe("meeting.vtt");
  }
});

test("accueil : retrait du droit sans repli et suppression du brouillon au changement de compte", async () => {
  const { query, view, user, box, attach, send, alpha, posts } =
    await homeWithFile();
  await user.type(box, "Summarise.");
  const recipient = await attach();
  await user.selectOptions(recipient, "b");
  query.setQueryData(agentKeys.list(false), [alpha]);
  await view.findByText(/This Bot is no longer available/);
  query.setQueryData(agentKeys.list(false), [
    alpha,
    agent({ id: "b", name: "Bravo" }),
  ]);
  await view.findByRole("option", { name: /Bravo/ });
  expect((recipient as HTMLSelectElement).value).toBe("");
  await send();
  expect(posts).toEqual([]);
  expect(box.textContent).toBe("Summarise.");
  expect(view.getByText("meeting.vtt")).toBeTruthy();
  query.setQueryData(authKeys.currentUser(), { id: "other" });
  await waitFor(() => expect(view.queryByText("meeting.vtt")).toBeNull());
  expect(view.getByRole("textbox", { name: "Message" }).textContent).toBe("");
  expect(posts).toEqual([]);
});

test("accueil : une mention choisit le destinataire, un choix contradictoire ne transmet rien", async () => {
  const { view, user, box, attach, send, posts } = await homeWithFile();
  await user.click(box);
  await user.keyboard("@Bravo");
  await user.click(await view.findByRole("option", { name: /Bravo/ }));
  await user.keyboard("Summarise.");
  const recipient = await attach();
  expect((recipient as HTMLSelectElement).value).toBe("b");
  await user.selectOptions(recipient, "a");
  await send();
  await view.findByText(/Check the file recipient/);
  await user.click(await view.findByLabelText("Remove meeting.vtt"));
  expect(view.queryByText("meeting.vtt")).toBeNull();
  expect(box.textContent).toContain("Summarise.");
  expect(posts).toEqual([]);
});

test("accueil : une compétence ne redirige jamais la pièce vers un autre collègue", async () => {
  const { view, user, box, attach, send, posts, sends } = await homeWithFile();
  await user.click(box);
  await user.keyboard("/first");
  await user.click(await view.findByRole("option", { name: /First skill/ }));
  const recipient = await attach();
  await user.selectOptions(recipient, "b");
  await send();
  await view.findByText(/doesn't offer the selected skill/);
  expect(posts).toEqual([]);
  await user.selectOptions(recipient, "a");
  await send();
  await view.findByText("Opened");
  expect(posts).toEqual(["/api/channels/first-message"]);
  expect(sends[0].get("text")).toBe("/first");
  expect(sends[0].get("agentId")).toBe("a");
});

test("accueil : une réponse tardive n'ouvre pas le sujet dans le compte suivant", async () => {
  const pending = Promise.withResolvers<Response>();
  const { query, view, user, box, attach, send, posts } = await homeWithFile(
    () => pending.promise,
  );
  await user.type(box, "Summarise.");
  await user.selectOptions(await attach(), "b");
  await send();
  await view.findByText(/Checking and sending your file/);
  query.setQueryData(authKeys.currentUser(), { id: "other" });
  await waitFor(() =>
    expect(view.queryByText(/Checking and sending your file/)).toBeNull(),
  );
  pending.resolve(NativeResponse.json({ channelId: "old-account" }));
  await user.type(
    view.getByRole("textbox", { name: "Message" }),
    "Other request.",
  );
  expect(view.router.state.location.pathname).toBe("/");
  expect(view.getByRole("textbox", { name: "Message" }).textContent).toBe(
    "Other request.",
  );
  expect(posts).toEqual(["/api/channels/first-message"]);
});

function reloadWarns() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

for (const search of [{}, { ask: "other" }]) {
  test(`accueil : revenir sur / avec ${JSON.stringify(search)} pendant l'envoi ne recycle ni la pièce ni la clé`, async () => {
    const pending = Promise.withResolvers<Response>();
    let first = true;
    const { view, user, box, attach, send, sends } = await homeWithFile(
      async () => {
        if (first) {
          first = false;
          return pending.promise;
        }
        return NativeResponse.json({ channelId: "second" });
      },
    );
    await user.type(box, "First.");
    await user.selectOptions(await attach(), "b");
    await send();
    await view.findByText(/Checking and sending your file/);
    await act(async () => {
      await view.router.navigate({ to: "/", search });
    });
    pending.resolve(NativeResponse.json({ channelId: "first" }));
    await waitFor(() =>
      expect(view.queryByText(/Checking and sending your file/)).toBeNull(),
    );
    expect(view.queryByText("meeting.vtt")).toBeNull();
    expect(view.queryByRole("combobox", { name: "File recipient" })).toBeNull();
    expect(view.router.state.location.pathname).toBe("/");
    expect(
      (await view.findByRole("link", { name: "Open the topic" })).getAttribute(
        "href",
      ),
    ).toBe("/channel/first");
    expect(reloadWarns()).toBe(false);
    await user.type(box, "Second.");
    await user.selectOptions(await attach(), "a");
    await send();
    await view.findByText("Opened");
    expect(sends).toHaveLength(2);
    expect(sends[1].get("requestId")).toBeTruthy();
    expect(sends[1].get("requestId")).not.toBe(sends[0].get("requestId"));
    expect(sends[1].get("text")).toBe("Second.");
    expect(sends[1].get("agentId")).toBe("a");
  });
}

test("accueil : avertir jusqu'à confirmation de la pièce sans gêner l'ouverture du sujet", async () => {
  const pending = Promise.withResolvers<Response>();
  const { view, user, attach, send } = await homeWithFile(
    () => pending.promise,
  );
  await user.selectOptions(await attach(), "b");
  expect(reloadWarns()).toBe(true);
  await send();
  await view.findByText(/Checking and sending your file/);
  expect(reloadWarns()).toBe(true);
  pending.resolve(NativeResponse.json({ channelId: "confirmed" }));
  await view.findByText("Opened");
  expect(view.router.state.location.pathname).toBe("/channel/confirmed");
  expect(reloadWarns()).toBe(false);
});
