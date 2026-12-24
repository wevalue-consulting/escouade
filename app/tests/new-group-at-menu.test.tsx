import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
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
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type BotLook, BotLookProvider } from "@/components/agents/bot-look";
import { Composer } from "@/components/channels/composer";
import { GroupChat } from "@/components/channels/group-chat";
import { takeFirstMessage } from "@/components/channels/transcript-messages";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { followUpFor } from "@/lib/channels/follow-up";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { Route as ChannelNewRoute } from "@/routes/_authed/_app/channel/new";
import { settleReactWork } from "./settle-react-work";

/**
 * `@` IN A NEW CONVERSATION OFFERS THE BOTS IN TO:, BEFORE ANYTHING HAS BEEN SENT.
 *
 * FOUND ON WINDOWS: a new conversation with two Bots in To:, nothing sent yet, and `@` in the
 * composer said "No Bots in this conversation". The person could not address one of them in their
 * first message; only once the group existed did `@` list its Bots. The Bots in To: are who the
 * conversation is with, so they are who `@` offers, and a first message addressed to one goes to
 * that Bot only, as every later message in the group does.
 *
 * Everything above `fetch` is real: the `/channel/new` route, its To: picker, its composer and the
 * start sequence. `fetch` records what left the browser.
 */

const NativeResponse = globalThis.Response;

function agent(
  overrides: Partial<AgentProfile> & { id: string; name: string },
): AgentProfile {
  return {
    avatarSeed: overrides.id,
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
    roleDescription: "Role",
    systemOwned: false,
    title: "Title",
    visibility: "private",
    ...overrides,
  };
}

const CLAUDE = agent({ id: "claude-agent-sdk", name: "Claude Agent SDK" });
const ASSISTANT = agent({ id: "picked-harness", name: "Personal Assistant" });

/** Every write that left the browser, as `METHOD /path body`. */
let memberServices: readonly string[] | undefined;
let sent: { method: string; path: string; body: unknown }[] = [];
let originalFetch: typeof fetch;
let originalRect: typeof Range.prototype.getBoundingClientRect;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  /*
   * The `@` menu opens at the caret: prompt-area measures the caret's range and draws no menu for a
   * range with no box. happy-dom lays nothing out, so every range measures empty; a browser's caret
   * is a line tall. This is that line, and nothing else about layout is assumed.
   */
  originalRect = Range.prototype.getBoundingClientRect;
  const caret = { x: 8, y: 8, top: 8, left: 8, width: 1, height: 16 };
  Range.prototype.getBoundingClientRect = () =>
    ({ ...caret, right: 9, bottom: 24, toJSON: () => caret }) as DOMRect;
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
      "http://localhost",
    );
    const method =
      init?.method ?? (input instanceof Request ? input.method : "GET");
    if (method !== "GET")
      sent.push({
        method,
        path: url.pathname,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
    if (url.pathname === "/api/me")
      return NativeResponse.json({
        user: { id: "membre", role: "user", services: memberServices },
      });
    if (url.pathname === "/api/groups" && method === "POST")
      return NativeResponse.json(
        {
          channel: {
            id: "group-1",
            name: "Claude Agent SDK, Personal Assistant",
            agentIds: [CLAUDE.id, ASSISTANT.id],
            threadId: "group-thread",
            active: true,
            lastMessageAt: null,
          },
        },
        { status: 201 },
      );
    if (url.pathname === "/api/groups/group-1" && method === "POST")
      return new NativeResponse(null, { status: 202 });
    if (url.pathname === "/api/channels" && method === "POST")
      return NativeResponse.json(
        {
          channel: {
            id: "channel-1",
            name: "Claude Agent SDK",
            agentIds: [CLAUDE.id],
            threadId: "channel-thread",
            active: true,
            lastMessageAt: null,
          },
        },
        { status: 201 },
      );
    return NativeResponse.json({ error: "Not here." }, { status: 404 });
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  sent = [];
  memberServices = undefined;
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  Range.prototype.getBoundingClientRect = originalRect;
  GlobalRegistrator.unregister();
});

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
type TestFileRouteWiring = Parameters<typeof ChannelNewRoute.update>[0] & {
  id: string;
  path: string;
  getParentRoute: () => typeof appRoute;
};
const testChannelNewRoute = ChannelNewRoute.update({
  id: "/channel/new",
  path: "/channel/new",
  getParentRoute: () => appRoute,
} as TestFileRouteWiring);
/** Where a started conversation opens. Only that it was opened matters here. */
let waitForGroup = false;
const groupRoute = createRoute({
  path: "/group/$channelId",
  getParentRoute: () => appRoute,
  component: () => {
    const { channelId } = groupRoute.useParams();
    return (
      <>
        <p>The group</p>
        {waitForGroup ? (
          <GroupChat channelId={channelId} />
        ) : (
          <Composer groupId={channelId} />
        )}
      </>
    );
  },
});
const channelRoute = createRoute({
  path: "/channel/$channelId",
  getParentRoute: () => appRoute,
  component: () => (
    <>
      <p>The conversation</p>
      <Composer channelId="channel-1" />
    </>
  ),
});
const routeTree = rootRoute.addChildren([
  authedRoute.addChildren([
    appRoute.addChildren([testChannelNewRoute, groupRoute, channelRoute]),
  ]),
]);

/** The personal edition. A new conversation starts with nobody in To:, so each test picks its Bots. */
function renderNewConversation(agents: AgentProfile[], look: BotLook = "face") {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  queryClient.setQueryData(agentKeys.list(false), agents);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    localEvaluation: true,
    edition: "personal",
  } satisfies DeploymentCapabilities);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/channel/new"] }),
  });
  return Object.assign(
    render(
      <QueryClientProvider client={queryClient}>
        <BotLookProvider value={look}>
          <RouterProvider router={router} />
        </BotLookProvider>
      </QueryClientProvider>,
    ),
    { router, queryClient },
  );
}

type View = ReturnType<typeof renderNewConversation>;

/** Add a Bot to To:, as a person does: type its name in the field and pick it. */
async function addToTo(view: View, name: string) {
  await userEvent
    .setup({ document })
    .type(await view.findByRole("combobox", { hidden: true }), name);
  fireEvent.click(
    await view.findByRole("option", { hidden: true, name: new RegExp(name) }),
  );
  await view.findByRole("button", { hidden: true, name: `Remove ${name}` });
}

/** Type `@` in the composer and read the names the menu offers. */
async function namesOfferedByAt(view: View): Promise<string[]> {
  const editor = await view.findByRole("textbox", {
    hidden: true,
    name: "Message",
  });
  const user = userEvent.setup({ document });
  await user.click(editor);
  await user.keyboard("@");
  const menu = await view.findByRole("listbox", {
    hidden: true,
    name: "@ suggestions",
  });
  return [...menu.querySelectorAll('[role="option"]')].map(
    (option) => option.textContent ?? "",
  );
}

test("les destinataires déjà choisis suivent le classement actualisé sans perdre le brouillon (#1055)", async () => {
  const veille = (id: string, rangCatalogue: number) =>
    agent({ id, name: "Veille", rangCatalogue });
  const view = renderNewConversation([veille("a", 1), veille("b", 2)], "orb");
  const user = userEvent.setup({ document });
  const champ = await view.findByRole("combobox", { hidden: true });
  const premier = () =>
    view.findByRole("option", {
      hidden: true,
      name: /Veille \(catalogue 1\)/,
    });
  await user.type(champ, "Veille");
  await user.click(await premier());
  const message = () =>
    view.getByRole("textbox", { name: "Message", hidden: true });
  await user.type(message(), "Mon brouillon");

  view.queryClient.setQueryData(agentKeys.list(false), [
    veille("c", 1),
    veille("a", 2),
    veille("b", 3),
  ]);
  await user.type(champ, "Veille");
  await view.findByRole("option", {
    hidden: true,
    name: /Veille \(catalogue 3\)/,
  });
  const titre = view.getByRole("heading", {
    hidden: true,
    level: 1,
  }).textContent;
  await user.click(await premier());
  const commandes = await view.findAllByRole("button", {
    hidden: true,
    name: /^Remove Veille/,
  });
  expect(commandes.map((bouton) => bouton.getAttribute("aria-label"))).toEqual([
    "Remove Veille (catalogue 2)",
    "Remove Veille (catalogue 1)",
  ]);
  expect(titre).toBe("Veille (catalogue 2)");
  expect(view.router.state.location.search.agent).toBe("a");
  expect(message().textContent).toContain("Mon brouillon");
  expect(sent).toEqual([]);
});

test("@ in a new conversation with two Bots in To: offers both, and the first message goes to the one picked", async () => {
  const view = renderNewConversation([CLAUDE, ASSISTANT]);
  await addToTo(view, "Personal Assistant");
  await addToTo(view, "Claude Agent SDK");

  const offered = await namesOfferedByAt(view);
  expect(offered).toEqual([
    expect.stringContaining("Personal Assistant"),
    expect.stringContaining("Claude Agent SDK"),
  ]);
  expect(offered.join()).not.toContain("No Bots in this conversation");

  const user = userEvent.setup({ document });
  await user.keyboard("Claude");
  await user.click(
    await view.findByRole("option", {
      hidden: true,
      name: /Claude Agent SDK/,
    }),
  );
  await user.keyboard("hello{Enter}");

  // The group is made with both Bots, and its first message is addressed to the one picked.
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[0]).toEqual({
    method: "POST",
    path: "/api/groups",
    body: { agentIds: [ASSISTANT.id, CLAUDE.id] },
  });
  expect(sent[1]?.path).toBe("/api/groups/group-1");
  expect(sent[1]?.body).toMatchObject({
    agentId: CLAUDE.id,
    text: "@Claude Agent SDK hello",
  });
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe("/group/group-1"),
  );
});

test("a first message to a new group with no @ still goes to every Bot", async () => {
  const view = renderNewConversation([CLAUDE, ASSISTANT]);
  await addToTo(view, "Personal Assistant");
  await addToTo(view, "Claude Agent SDK");
  const editor = await view.findByRole("textbox", {
    hidden: true,
    name: "Message",
  });
  const user = userEvent.setup({ document });
  await user.click(editor);
  await user.keyboard("hello both{Enter}");

  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[1]?.body).toMatchObject({ agentId: null, text: "hello both" });
});

test("a Bot taken out of To: is no longer offered by @", async () => {
  const view = renderNewConversation([CLAUDE, ASSISTANT]);
  await addToTo(view, "Personal Assistant");
  await addToTo(view, "Claude Agent SDK");
  fireEvent.click(
    view.getByRole("button", {
      hidden: true,
      name: "Remove Personal Assistant",
    }),
  );
  await waitFor(() =>
    expect(
      view.queryByRole("button", {
        hidden: true,
        name: "Remove Personal Assistant",
      }),
    ).toBeNull(),
  );

  const offered = await namesOfferedByAt(view);
  expect(offered).toEqual([expect.stringContaining("Claude Agent SDK")]);
});

test("a new conversation with its one Bot picked offers that Bot to @, and sends to it alone", async () => {
  const view = renderNewConversation([CLAUDE]);
  await addToTo(view, "Claude Agent SDK");

  const offered = await namesOfferedByAt(view);
  expect(offered).toEqual([expect.stringContaining("Claude Agent SDK")]);

  const user = userEvent.setup({ document });
  await user.click(
    await view.findByRole("option", {
      hidden: true,
      name: /Claude Agent SDK/,
    }),
  );
  await user.keyboard("hello{Enter}");

  await waitFor(() =>
    expect(sent).toContainEqual({
      method: "POST",
      path: "/api/channels",
      body: { agentIds: [CLAUDE.id], writing: true },
    }),
  );
  expect(sent.some((write) => write.path.startsWith("/api/groups"))).toBe(
    false,
  );
});

test.each([{ services: ["Finances"] }, { services: ["Finances", "RH"] }])(
  "#628 : créer un groupe dans son service %s",
  async ({ services }) => {
    memberServices = services;
    const view = renderNewConversation([CLAUDE, ASSISTANT]);
    await addToTo(view, "Personal Assistant");
    await addToTo(view, "Claude Agent SDK");
    const user = userEvent.setup({ document });
    if (services.length === 1) {
      await view.findByText("Group service: Finances");
    } else {
      const select = await view.findByLabelText("Group service (required)");
      expect((select as HTMLSelectElement).value).toBe("");
      expect(
        view
          .getByRole("button", { hidden: true, name: "Send message" })
          .hasAttribute("disabled"),
      ).toBe(true);
      await user.selectOptions(select, "RH");
    }
    await user.click(
      await view.findByRole("textbox", { hidden: true, name: "Message" }),
    );
    await user.keyboard("Vérifier le budget{Enter}");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[0]?.body).toEqual({
      agentIds: [ASSISTANT.id, CLAUDE.id],
      service: services.at(-1),
    });
  },
);

test("#628 : sans service, la création du groupe reste fermée", async () => {
  memberServices = [];
  const view = renderNewConversation([CLAUDE, ASSISTANT]);
  await addToTo(view, "Personal Assistant");
  await addToTo(view, "Claude Agent SDK");
  await view.findByText("You must belong to a service to create a group.");
  expect(
    view
      .getByRole("button", { hidden: true, name: "Send message" })
      .hasAttribute("disabled"),
  ).toBe(true);
  expect(sent).toEqual([]);
});

for (const mode of ["sujet", "groupe", "groupe lent", "abandon"])
  test(`#1098 : la suite reste protégée à l'ouverture (${mode})`, async () => {
    const group = mode !== "sujet";
    waitForGroup = mode === "groupe lent" || mode === "abandon";
    const loaded = Promise.withResolvers<void>();
    const ready = Promise.withResolvers<void>();
    const message = Promise.withResolvers<void>();
    if (group) memberServices = ["Finances", "RH"];
    const fetchBefore = globalThis.fetch;
    const destination = group ? "/api/groups" : "/api/channels";
    globalThis.fetch = (async (input, init) => {
      const response = await fetchBefore(input, init);
      if (
        waitForGroup &&
        String(input) === "/api/groups/group-1" &&
        init?.method !== "POST"
      ) {
        await loaded.promise;
        return NativeResponse.json({
          bots: [CLAUDE, ASSISTANT],
          messages: [],
          service: "Finances",
        });
      }
      if (String(input) === destination && init?.method === "POST")
        await ready.promise;
      if (String(input) === "/api/groups/group-1" && init?.method === "POST")
        await message.promise;
      return response;
    }) as typeof fetch;
    const confirm = spyOn(window, "confirm").mockClear().mockReturnValue(false);
    try {
      const view = renderNewConversation([CLAUDE, ASSISTANT]);
      await addToTo(view, "Personal Assistant");
      if (group) await addToTo(view, "Claude Agent SDK");
      const user = userEvent.setup({ document });
      const service = group
        ? ((await view.findByLabelText(
            "Group service (required)",
          )) as HTMLSelectElement)
        : null;
      if (service) await user.selectOptions(service, "Finances");
      await user.click(
        await view.findByRole("textbox", { hidden: true, name: "Message" }),
      );
      await user.keyboard("premier{Enter}");
      await waitFor(() =>
        expect(sent.some((w) => w.path === destination)).toBe(true),
      );
      const destinataires = () =>
        view.getByRole("combobox", {
          hidden: true,
          name: "To:",
        }) as HTMLInputElement;
      expect(destinataires().disabled).toBe(true);
      if (service) {
        expect(service.disabled).toBe(true);
        await user.selectOptions(service, "RH");
        expect(service.value).toBe("Finances");
      }
      await user.click(view.getByRole("textbox", { name: "Message" }));
      await user.keyboard("suite");
      await waitFor(() =>
        expect(view.getByRole("textbox", { name: "Message" }).textContent).toBe(
          "suite",
        ),
      );
      ready.resolve();
      if (service) {
        await waitFor(() =>
          expect(sent.some((w) => w.path === "/api/groups/group-1")).toBe(true),
        );
        expect(service.disabled).toBe(true);
        expect(destinataires().disabled).toBe(true);
        expect(sent[0]?.body).toMatchObject({ service: "Finances" });
      }
      message.resolve();
      await waitFor(() =>
        expect(view.router.state.location.pathname).toBe(
          group ? "/group/group-1" : "/channel/channel-1",
        ),
      );
      expect(confirm).not.toHaveBeenCalled();
      expect(JSON.stringify(view.router.state.location.state)).not.toContain(
        "suite",
      );
      expect(JSON.stringify(sent)).not.toContain("suite");
      if (waitForGroup) {
        await settleReactWork();
        expect(view.queryByRole("textbox")).toBeNull();
        const warns = () =>
          !window.dispatchEvent(
            new Event("beforeunload", { cancelable: true }),
          );
        expect(warns()).toBe(true);
        expect(followUpFor("/group/group-1")).toBeDefined();
        void view.router.navigate({ to: "/channel/new" });
        await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
        expect(view.router.history.location.pathname).toBe("/group/group-1");
        expect(warns()).toBe(true);
        if (mode === "abandon") {
          confirm.mockReturnValue(true);
          await view.router.navigate({ to: "/channel/new" });
          expect(confirm).toHaveBeenCalledTimes(2);
          expect(followUpFor("/group/group-1")).toBeUndefined();
          expect(warns()).toBe(false);
          expect(
            (
              await view.findByRole("textbox", {
                name: "Message",
                hidden: true,
              })
            ).textContent,
          ).toBe("");
          return;
        }
        loaded.resolve();
      }
      const draft = await view.findByRole("textbox", { name: "Message" });
      expect(followUpFor("/group/group-1")).toBeUndefined();
      await waitFor(() => expect(draft.textContent).toBe("suite"));
      expect(
        view
          .getByRole("button", { name: "Send message" })
          .hasAttribute("disabled"),
      ).toBe(false);
      if (!group) {
        expect(takeFirstMessage("channel-1")?.text).toBe("premier");
        expect(takeFirstMessage("channel-1")).toBeNull();
      }
    } finally {
      waitForGroup = false;
      loaded.resolve();
      ready.resolve();
      message.resolve();
      confirm.mockRestore();
      globalThis.fetch = fetchBefore;
    }
  });

test("#1098 : Précédent puis création RH, le retour de Finances ne prend pas la suite", async () => {
  memberServices = ["Finances", "RH"];
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  let count = 0;
  const before = globalThis.fetch;
  globalThis.fetch = (async (input, init) => {
    const response = await before(input, init);
    if (init?.method !== "POST") return response;
    if (input === "/api/groups/group-2")
      return new NativeResponse(null, { status: 202 });
    if (input !== "/api/groups") return response;
    const id = ++count;
    await (id === 1 ? first : second).promise;
    const result = (await response.json()) as { channel: { id: string } };
    result.channel.id = `group-${id}`;
    return NativeResponse.json(result, { status: 201 });
  }) as typeof fetch;
  try {
    const view = renderNewConversation([ASSISTANT, CLAUDE]);
    const user = userEvent.setup({ document });
    const editor = () => view.getByRole("textbox", { name: "Message" });
    const send = async (service: string, order: number) => {
      await addToTo(view, "Claude Agent SDK");
      await user.selectOptions(
        await view.findByLabelText("Group service (required)"),
        service,
      );
      await user.click(editor());
      await user.keyboard(`pour ${service}{Enter}`);
      await waitFor(() => expect(count).toBe(order));
    };
    await addToTo(view, "Personal Assistant");
    await send("Finances", 1);
    await view.router.navigate({
      to: "/channel/$channelId",
      params: { channelId: "ailleurs" },
    });
    await view.findByText("The conversation");
    view.router.history.back();
    await view.findByRole("button", {
      name: "Remove Personal Assistant",
      hidden: true,
    });
    await send("RH", 2);
    await user.click(editor());
    await user.keyboard("suite RH");
    first.resolve();
    await waitFor(() =>
      expect(sent.some((w) => w.path === "/api/groups/group-1")).toBe(true),
    );
    await settleReactWork();
    expect(view.router.state.location.pathname).toBe("/channel/new");
    expect(editor().textContent).toBe("suite RH");
    second.resolve();
    await waitFor(() =>
      expect(view.router.state.location.pathname).toBe("/group/group-2"),
    );
    await waitFor(() => expect(editor().textContent).toBe("suite RH"));
    expect(JSON.stringify(sent)).not.toContain("suite RH");
  } finally {
    first.resolve();
    second.resolve();
    globalThis.fetch = before;
  }
});
