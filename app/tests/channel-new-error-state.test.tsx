import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createBrowserHistory,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as NewBotSheetModule from "@/components/agents/new-bot-sheet";
import { takeFirstMessage } from "@/components/channels/transcript-messages";
import * as SidebarToggleModule from "@/components/layout/sidebar-toggle";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { listenBeforeRouter } from "@/lib/draft-navigation";
import { Route as ChannelNewRoute } from "@/routes/_authed/_app/channel/new";
import {
  NewBotCreationStub,
  SidebarToggleStub,
} from "./channel-new-error-state.fixture";
import { settleReactWork } from "./settle-react-work";

const NativeResponse = globalThis.Response;

beforeAll(() => GlobalRegistrator.register());

// The shared preload supplies the Vite-only marks module before importing the real sheet.
// Namespace spies can be restored; mock.module would leak these handoff stubs into later suites.
const realNewBotSheet = NewBotSheetModule.NewBotSheet;
const realSidebarToggle = SidebarToggleModule.SidebarToggle;
let restoreComponents = () => {};

beforeEach(() => {
  const newBotSheetSpy = spyOn(
    NewBotSheetModule,
    "NewBotSheet",
  ).mockImplementation(NewBotCreationStub);
  const sidebarToggleSpy = spyOn(
    SidebarToggleModule,
    "SidebarToggle",
  ).mockImplementation(SidebarToggleStub);
  restoreComponents = () => {
    newBotSheetSpy.mockRestore();
    sidebarToggleSpy.mockRestore();
  };
});

afterEach(() => {
  try {
    cleanup();
  } finally {
    restoreComponents();
    expect(NewBotSheetModule.NewBotSheet).toBe(realNewBotSheet);
    expect(SidebarToggleModule.SidebarToggle).toBe(realSidebarToggle);
  }
});

afterAll(async () => {
  await settleReactWork();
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

/** The roster, and which edition this is, as `/api/capabilities` says it. */
function queryClientWithEdition(
  agents: AgentProfile[],
  edition: DeploymentCapabilities["edition"],
) {
  const queryClient = queryClientWithAgents(agents);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    localEvaluation: edition === "personal",
    edition,
  } satisfies DeploymentCapabilities);
  return queryClient;
}

function queryClientWithFailingAgents() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClient.setQueryData(agentKeys.list(false), undefined);
  queryClient.setQueryDefaults(agentKeys.list(false), {
    queryFn: async () => {
      throw new Error("roster exploded");
    },
    retry: false,
  });
  return queryClient;
}

function queryClientWithHiddenDetail(
  agents: AgentProfile[],
  agentId: string,
  queryFn: () => Promise<AgentProfile>,
) {
  const queryClient = queryClientWithAgents(agents);
  queryClient.setQueryDefaults(agentKeys.detail(agentId), {
    queryFn,
    retry: false,
  });
  return queryClient;
}

/**
 * The page with the sidebar's + beside it, as the app draws them: a plain link to `/channel/new`
 * that sits outside the To: picker, so pressing it is an outside press the picker reacts to.
 */
function PlusBesidePage() {
  return (
    <>
      <Link aria-label="New conversation" to="/channel/new">
        +
      </Link>
      <Outlet />
    </>
  );
}

const rootRoute = createRootRoute({ component: PlusBesidePage });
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
const openedRoute = createRoute({
  path: "/channel/$channelId",
  getParentRoute: () => appRoute,
  component: () => <p>Topic opened</p>,
});
const routeTree = rootRoute.addChildren([
  authedRoute.addChildren([
    appRoute.addChildren([testChannelNewRoute, openedRoute]),
  ]),
]);

function renderChannelNew(
  queryClient: QueryClient,
  initialEntry = "/channel/new",
  history = createMemoryHistory({ initialEntries: [initialEntry] }),
) {
  const router = createRouter({
    routeTree,
    history,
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

/**
 * `hidden: true` BECAUSE THE OPEN PICKER MAKES THE PAGE INERT, not because the composer is missing.
 *
 * `/channel/new` opens the recipient combobox by default whenever no recipient is settled, and Base
 * UI marks everything outside its popup `data-base-ui-inert` while it is open — so the composer is
 * removed from the accessibility tree and the default role query cannot see it at all. That is the
 * real browser behaviour, and it only shows up in a test once `app/tests/preload.ts` has evaluated
 * Base UI against a DOM: without it the isomorphic layout effect is a no-op, the popup never mounts,
 * nothing is inert, and this query found the composer by accident.
 *
 * The assertion itself is unchanged and is still the property under test: `aria-disabled` says
 * whether the composer would take a message. Being behind an open picker is a second reason it
 * cannot be typed into, not a substitute for the first.
 */
async function expectMessageComposerDisabled(
  view: ReturnType<typeof render>,
  disabled: boolean,
) {
  const editor = await view.findByRole("textbox", {
    hidden: true,
    name: "Message",
  });
  await waitFor(() =>
    expect(editor.getAttribute("aria-disabled") === "true").toBe(disabled),
  );
}

const GENERAL_ASSISTANT = agent({
  id: "general-assistant",
  name: "General Assistant",
  title: "Everyday work",
});
/**
 * A team's Bots: more than one, so a new conversation starts with nobody in To: and asks. With
 * only one there is nobody to choose between, and it starts with that Bot picked.
 */
const SEVERAL_BOTS = [
  GENERAL_ASSISTANT,
  agent({ id: "research-assistant", name: "Research Assistant" }),
];

test("/channel/new reports a failed initial roster load", async () => {
  const view = renderChannelNew(queryClientWithFailingAgents());

  expect((await view.findByRole("alert")).textContent).toBe(
    "Couldn't load your Bots. Reload the page.",
  );
  expect(view.queryByText("No agents found.")).toBeNull();
  await expectMessageComposerDisabled(view, true);
});

test("/channel/new reports a failed URL-selected hidden detail load", async () => {
  const view = renderChannelNew(
    queryClientWithHiddenDetail([GENERAL_ASSISTANT], "hidden-bot", async () => {
      throw new Error("detail exploded");
    }),
    "/channel/new?agent=hidden-bot",
  );

  expect((await view.findByRole("alert")).textContent).toBe(
    "Couldn't load that Bot. Reload the page.",
  );
  expect(view.queryByText("No agents found.")).toBeNull();
  await expectMessageComposerDisabled(view, true);
});

test("/channel/new keeps a successful empty roster as an empty picker", async () => {
  const view = renderChannelNew(queryClientWithAgents([]));

  expect(view.queryByRole("alert")).toBeNull();
  await expectSendHeldForABot(view);
});

test("/channel/new in the team edition with several Bots leaves the To: field empty", async () => {
  const view = renderChannelNew(
    queryClientWithEdition(
      [
        agent({ id: "picked-harness", name: "Picked Harness" }),
        GENERAL_ASSISTANT,
      ],
      "team",
    ),
  );

  await expectSendHeldForABot(view);
  expect(
    view.queryByRole("button", { hidden: true, name: /^Remove / }),
  ).toBeNull();
});

test("/channel/new keeps a successful visible recipient enabled", async () => {
  const view = renderChannelNew(
    queryClientWithAgents([GENERAL_ASSISTANT]),
    "/channel/new?agent=general-assistant",
  );

  expect(view.queryByRole("alert")).toBeNull();
  await expectMessageComposerDisabled(view, false);
});

test("/channel/new ignores stale detail errors when the URL agent is listed", async () => {
  const queryClient = queryClientWithAgents([GENERAL_ASSISTANT]);
  await queryClient.prefetchQuery({
    queryKey: agentKeys.detail("general-assistant"),
    queryFn: async () => {
      throw new Error("stale detail exploded");
    },
    retry: false,
  });
  const view = renderChannelNew(
    queryClient,
    "/channel/new?agent=general-assistant",
  );

  expect(view.queryByRole("alert")).toBeNull();
  await expectMessageComposerDisabled(view, false);
});

test("/channel/new keeps a successful hidden URL recipient enabled", async () => {
  const hiddenBot = agent({
    hidden: true,
    id: "hidden-bot",
    name: "Hidden Bot",
    title: "Hidden Bot",
  });
  const queryClient = queryClientWithAgents([GENERAL_ASSISTANT]);
  queryClient.setQueryData(agentKeys.detail("hidden-bot"), hiddenBot);
  const view = renderChannelNew(queryClient, "/channel/new?agent=hidden-bot");

  expect(view.queryByRole("alert")).toBeNull();
  await expectMessageComposerDisabled(view, false);
});

test("/channel/new keeps a usable hidden detail when a background refetch fails", async () => {
  const hiddenBot = agent({
    hidden: true,
    id: "hidden-bot",
    name: "Hidden Bot",
    title: "Hidden Bot",
  });
  const queryClient = queryClientWithHiddenDetail(
    [GENERAL_ASSISTANT],
    "hidden-bot",
    async () => {
      throw new Error("background detail exploded");
    },
  );
  queryClient.setQueryData(agentKeys.detail("hidden-bot"), hiddenBot);
  const view = renderChannelNew(queryClient, "/channel/new?agent=hidden-bot");

  expect(view.queryByRole("alert")).toBeNull();
  await expectMessageComposerDisabled(view, false);
});

test("New Bot is a fixed action outside the auto-highlighted recipient options", async () => {
  const view = renderChannelNew(queryClientWithAgents(SEVERAL_BOTS));
  const create = await view.findByRole("button", {
    name: "New Bot Create a new Bot",
  });
  expect(view.queryByRole("option", { name: /New Bot/ })).toBeNull();
  expect(create.hasAttribute("data-highlighted")).toBe(false);
  const input = view.getByRole("combobox");
  await userEvent.setup({ document }).type(input, "no matching recipient");
  await view.findByText("No Bots found.");
  expect(
    view.getByRole("button", { name: "New Bot Create a new Bot" }),
  ).toBeTruthy();
  fireEvent.click(create);
  expect(await view.findByRole("dialog", { name: "New Bot" })).toBeTruthy();
});

// Escouade (#184, spec 10 §1) : l'entrée dessine le logo d'Escouade, décoratif, à la place de l'orbe.
test("New Bot draws the logo, hidden from screen readers, at the orb's size", async () => {
  const view = renderChannelNew(queryClientWithAgents(SEVERAL_BOTS));
  const create = await view.findByRole("button", {
    name: "New Bot Create a new Bot",
  });
  const logo = create.querySelector('svg[data-logo="escouade"]');
  expect(logo?.getAttribute("aria-hidden")).toBe("true");
  expect(logo?.getAttribute("width")).toBe("24");
  expect(create.querySelector(".agent-orb")).toBeNull();
});

test("creating a Bot preserves existing recipients and selects the created Bot", async () => {
  const query = queryClientWithAgents([GENERAL_ASSISTANT]);
  query.setQueryData(
    agentKeys.detail("created-bot"),
    agent({ id: "created-bot", name: "Created Bot" }),
  );
  const view = renderChannelNew(query, "/channel/new?agent=general-assistant");
  const input = await view.findByRole("combobox");
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.click(
    await view.findByRole("button", { name: "New Bot Create a new Bot" }),
  );
  fireEvent.click(await view.findByRole("button", { name: "Finish creation" }));
  await waitFor(() => {
    expect(
      view.getByRole("button", { name: "Remove General Assistant" }),
    ).toBeTruthy();
    expect(
      view.getByRole("button", { name: "Remove Created Bot" }),
    ).toBeTruthy();
  });
});

/** What the sidebar's + does: a plain link to `/channel/new`, no recipient, no state. */
async function pressPlus(view: ReturnType<typeof renderChannelNew>) {
  await view.router.navigate({ to: "/channel/new" });
}

async function typeDraft(
  text: string,
  view: ReturnType<typeof renderChannelNew>,
) {
  const editor = await view.findByRole("textbox", {
    hidden: true,
    name: "Message",
  });
  const user = userEvent.setup({ document });
  await user.click(editor);
  await user.keyboard(text);
  await waitFor(() => expect(editor.textContent).toBe(text));
}

test("+ while composing a new conversation with a Bot picked starts a fresh one", async () => {
  const view = renderChannelNew(queryClientWithAgents(SEVERAL_BOTS));
  // Picked in To:, as a person does, not handed over in the URL.
  await userEvent
    .setup({ document })
    .type(await view.findByRole("combobox"), "General");
  fireEvent.click(
    await view.findByRole("option", { name: /General Assistant/ }),
  );
  expect(
    await view.findByRole("button", { name: "Remove General Assistant" }),
  ).toBeTruthy();
  expect(view.router.state.location.search).toEqual({
    agent: "general-assistant",
  });
  await typeDraft("half a thought", view);

  const confirm = spyOn(window, "confirm").mockReturnValue(true);
  try {
    await pressPlus(view);
    expect(confirm).toHaveBeenCalledTimes(1);
  } finally {
    confirm.mockRestore();
  }

  // The URL names no Bot, so neither does the screen, and the half-written message is gone.
  expect(view.router.state.location.href).toBe("/channel/new");
  // And the caret is back in To:, where the new conversation starts, not left in the old message.
  await expectPickerOpenAndFocused(view);
  await waitFor(() =>
    expect(
      view.queryByRole("button", {
        hidden: true,
        name: "Remove General Assistant",
      }),
    ).toBeNull(),
  );
  expect(
    (view.getByRole("combobox", { hidden: true }) as HTMLInputElement)
      .placeholder,
  ).toBe("Choose a Bot…");
  const editor = await view.findByRole("textbox", {
    hidden: true,
    name: "Message",
  });
  expect(editor.textContent).toBe("");
  await expectSendHeldForABot(view);
});

test("picking and removing Bots keeps the conversation being written", async () => {
  const second = agent({ id: "second-bot", name: "Second Bot" });
  const view = renderChannelNew(
    queryClientWithAgents([GENERAL_ASSISTANT, second]),
    "/channel/new?agent=general-assistant",
  );
  await typeDraft("for both of you", view);
  const input = await view.findByRole("combobox", { hidden: true });
  await userEvent.setup({ document }).type(input, "Second");
  fireEvent.click(await view.findByRole("option", { name: /Second Bot/ }));
  await view.findByRole("button", { hidden: true, name: "Remove Second Bot" });
  fireEvent.click(
    view.getByRole("button", {
      hidden: true,
      name: "Remove General Assistant",
    }),
  );

  // The page's own navigation moved the first Bot in the URL; nothing was thrown away.
  await waitFor(() =>
    expect(view.router.state.location.search).toEqual({ agent: "second-bot" }),
  );
  expect(
    view.getByRole("button", { hidden: true, name: "Remove Second Bot" }),
  ).toBeTruthy();
  expect(
    (await view.findByRole("textbox", { hidden: true, name: "Message" }))
      .textContent,
  ).toBe("for both of you");
});

/** The To: picker is open and the caret is in it, ready for a Bot's name: what one + press gives. */
async function expectPickerOpenAndFocused(
  view: ReturnType<typeof renderChannelNew>,
) {
  await waitFor(() => {
    const input = view.getByRole("combobox", { hidden: true });
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(input);
    expect(
      view.getByRole("option", { hidden: true, name: /General Assistant/ }),
    ).toBeTruthy();
  });
}

/**
 * Writing before choosing anybody: the picker is put away first, as a person does by pressing
 * Escape or clicking past it, and then the message is typed into the composer.
 */
async function typeDraftToNobody(
  text: string,
  view: ReturnType<typeof renderChannelNew>,
) {
  const user = userEvent.setup({ document });
  await waitFor(() =>
    expect(
      view
        .getByRole("combobox", { hidden: true })
        .getAttribute("aria-expanded"),
    ).toBe("true"),
  );
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(
      view
        .getByRole("combobox", { hidden: true })
        .getAttribute("aria-expanded"),
    ).toBe("false"),
  );
  await typeDraft(text, view);
}

/**
 * Nobody is in To:, so nothing can be sent: the composer takes words, and Enter keeps them and asks
 * for a Bot rather than sending them anywhere.
 */
async function expectSendHeldForABot(
  view: ReturnType<typeof renderChannelNew>,
) {
  await expectMessageComposerDisabled(view, false);
  await typeDraftToNobody("for whoever", view);
  await userEvent.setup({ document }).keyboard("{Enter}");
  expect(await view.findByText("Choose a Bot first.")).toBeTruthy();
  expect(
    (await view.findByRole("textbox", { hidden: true, name: "Message" }))
      .textContent,
  ).toBe("for whoever");
}

function plusButton(view: ReturnType<typeof renderChannelNew>) {
  return view.getByLabelText("New conversation");
}

test("+ pressed twice fast opens the To: picker exactly as one press does", async () => {
  const view = renderChannelNew(queryClientWithAgents(SEVERAL_BOTS));
  await expectPickerOpenAndFocused(view);

  await userEvent.setup({ document }).dblClick(plusButton(view));

  await expectPickerOpenAndFocused(view);
});

test("+ pressed again after the screen has settled opens the To: picker again", async () => {
  const view = renderChannelNew(queryClientWithAgents(SEVERAL_BOTS));
  const user = userEvent.setup({ document });
  await expectPickerOpenAndFocused(view);
  await user.click(plusButton(view));
  await expectPickerOpenAndFocused(view);
  await settleReactWork();

  await user.click(plusButton(view));

  await expectPickerOpenAndFocused(view);
  expect(view.router.state.location.pathname).toBe("/channel/new");
});

test("+ while writing to nobody yet starts a fresh conversation", async () => {
  const view = renderChannelNew(queryClientWithAgents(SEVERAL_BOTS));
  await typeDraftToNobody("not for anyone yet", view);

  // #1098 : à adresse identique, la nouvelle composition remplacerait aussi le champ.
  const confirm = spyOn(window, "confirm")
    .mockReturnValueOnce(false)
    .mockReturnValue(true);
  const user = userEvent.setup({ document });
  try {
    await user.click(plusButton(view));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(
      view.getByRole("textbox", { hidden: true, name: "Message" }).textContent,
    ).toBe("not for anyone yet");
    await user.click(plusButton(view));
    expect(confirm).toHaveBeenCalledTimes(2);
  } finally {
    confirm.mockRestore();
  }

  await expectPickerOpenAndFocused(view);
  expect(
    (await view.findByRole("textbox", { hidden: true, name: "Message" }))
      .textContent,
  ).toBe("");
});

test("Enter with no Bot chosen keeps the message, says so, and opens the To: picker", async () => {
  const view = renderChannelNew(queryClientWithAgents(SEVERAL_BOTS));
  await typeDraftToNobody("hello there", view);

  await userEvent.setup({ document }).keyboard("{Enter}");

  const hint = await view.findByText("Choose a Bot first.");
  expect(hint.getAttribute("role")).toBe("status");
  // Inset to the composer's text, not flush with the column's edge.
  expect(hint.className).toContain("px-3.5");
  await expectPickerOpenAndFocused(view);
  const editor = await view.findByRole("textbox", {
    hidden: true,
    name: "Message",
  });
  expect(editor.textContent).toBe("hello there");

  // Answering the question clears it, and the message is still there to send.
  fireEvent.click(
    await view.findByRole("option", {
      hidden: true,
      name: /General Assistant/,
    }),
  );
  await view.findByRole("button", {
    hidden: true,
    name: "Remove General Assistant",
  });
  await waitFor(() =>
    expect(view.queryByText("Choose a Bot first.")).toBeNull(),
  );
  expect(editor.textContent).toBe("hello there");
  await waitFor(() => expect(document.activeElement).toBe(editor));
  await expectMessageComposerDisabled(view, false);
});

/*
 * + asks who the message is for: To: starts empty with the Bot menu open, in either edition and
 * however many Bots there are. A Bot picked on the person's behalf was one they had to notice and
 * remove. FOUND ON WINDOWS: a message typed with nobody in To: once went nowhere; the open menu
 * says from the start that a Bot is needed, and Enter with nobody picked asks again (above).
 */
test("+ in the personal edition opens To: empty with the Bot menu open, and picks nobody for the person", async () => {
  const errandHelper = agent({ id: "picked-harness", name: "Errand Helper" });
  const view = renderChannelNew(
    queryClientWithEdition([GENERAL_ASSISTANT, errandHelper], "personal"),
  );

  await expectPickerOpenAndFocused(view);
  expect(
    view.getByRole("option", { hidden: true, name: /Errand Helper/ }),
  ).toBeTruthy();
  expect(
    view.queryByRole("button", { hidden: true, name: /^Remove / }),
  ).toBeNull();
  expect(view.router.state.location.href).toBe("/channel/new");
});

test("+ with only one Bot still opens the menu with it, and the Bot picked there is the one Enter sends to", async () => {
  const created: unknown[] = [];
  const originalFetch = globalThis.fetch;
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
    if (url.pathname === "/api/channels" && init?.method === "POST") {
      created.push(JSON.parse(String(init.body)));
      return NativeResponse.json(
        {
          channel: {
            id: "assistant-channel",
            name: "General Assistant",
            agentIds: [GENERAL_ASSISTANT.id],
            threadId: "assistant-thread",
            active: true,
            lastMessageAt: null,
          },
        },
        { status: 201 },
      );
    }
    return NativeResponse.json({ error: "Not here." }, { status: 404 });
  }) as typeof fetch;
  try {
    const view = renderChannelNew(
      queryClientWithEdition([GENERAL_ASSISTANT], "team"),
    );
    await expectPickerOpenAndFocused(view);
    expect(
      view.queryByRole("button", { hidden: true, name: /^Remove / }),
    ).toBeNull();

    fireEvent.click(
      await view.findByRole("option", {
        hidden: true,
        name: /General Assistant/,
      }),
    );
    await view.findByRole("button", {
      hidden: true,
      name: "Remove General Assistant",
    });
    await typeDraft("what changed in the latest release?", view);
    await userEvent.setup({ document }).keyboard("{Enter}");

    await waitFor(() =>
      expect(created).toEqual([
        { agentIds: [GENERAL_ASSISTANT.id], writing: true },
      ]),
    );
    expect(view.queryByText("Choose a Bot first.")).toBeNull();
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("première pièce : choix local, retrait et changement de destinataire sans perdre le texte", async () => {
  const query = queryClientWithEdition(SEVERAL_BOTS, "team");
  query.setQueryData(authKeys.currentUser(), { id: "owner" });
  const view = renderChannelNew(query, "/channel/new?agent=general-assistant");
  await typeDraft("Summarise.", view);
  const input = await view.findByLabelText("File to attach");
  const file = new File(["Hello."], "meeting.txt", { type: "text/plain" });
  const user = userEvent.setup({ document });
  await user.upload(input, file);
  await user.click(await view.findByLabelText("Remove meeting.txt"));
  expect(view.queryByText("meeting.txt")).toBeNull();
  await user.upload(input, file);
  await view.findByText("meeting.txt");
  await user.type(await view.findByRole("combobox"), "Research");
  fireEvent.click(
    await view.findByRole("option", { name: /Research Assistant/ }),
  );
  await view.findByText(/Recipient or account changed/);
  expect(view.queryByText("meeting.txt")).toBeNull();
  expect(view.queryByLabelText("File to attach")).toBeNull();
  expect(
    view.getByRole("textbox", { hidden: true, name: "Message" }).textContent,
  ).toBe("Summarise.");
});

test("une réponse perdue garde le fichier, les mots et la clé de reprise du premier envoi", async () => {
  const original = globalThis.fetch;
  const posts: string[] = [];
  const sends: FormData[] = [];
  globalThis.fetch = (async (input, init) => {
    if (init?.method === "POST") {
      posts.push(String(input));
      if (String(input) === "/api/channels/first-message") {
        sends.push(init.body as FormData);
        if (sends.length === 1) throw new Error("offline");
        return NativeResponse.json({ channelId: "retrouve" });
      }
    }
    return NativeResponse.json({}, { status: 404 });
  }) as typeof fetch;
  try {
    const query = queryClientWithEdition(SEVERAL_BOTS, "personal");
    query.setQueryData(authKeys.currentUser(), { id: "owner" });
    const view = renderChannelNew(
      query,
      "/channel/new?agent=general-assistant",
    );
    await typeDraft("Summarise.", view);
    const user = userEvent.setup({ document });
    await user.upload(
      await view.findByLabelText("File to attach"),
      new File(["Hello."], "meeting.txt", { type: "text/plain" }),
    );
    await view.findByText("meeting.txt");
    expect(posts).toHaveLength(0);
    for (const n of [1, 2]) {
      await user.click(view.getByRole("textbox", { name: "Message" }));
      await user.keyboard("{Enter}");
      await waitFor(() => expect(sends).toHaveLength(n));
      if (n === 1) {
        await view.findByText(/Couldn't confirm/);
        expect(view.getByRole("textbox", { name: "Message" }).textContent).toBe(
          "Summarise.",
        );
        expect(view.getByText("meeting.txt")).toBeTruthy();
      }
      const request = sends[n - 1];
      expect(request.get("text")).toBe("Summarise.");
      expect(request.get("owner")).toBe("owner");
      expect(request.get("agentId")).toBe("general-assistant");
      expect((request.get("file") as File).name).toBe("meeting.txt");
    }
    await waitFor(() =>
      expect(view.router.state.location.pathname).toBe("/channel/retrouve"),
    );
    expect(posts).toHaveLength(2);
    expect(sends[0].get("requestId")).toBeTruthy();
    expect(sends[0].get("requestId")).toBe(sends[1].get("requestId"));
  } finally {
    globalThis.fetch = original;
  }
});

function reloadWarns() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

function delayFirstFile() {
  const original = globalThis.fetch;
  const pending = Promise.withResolvers<Response>();
  const sends: FormData[] = [];
  const topicReads: string[] = [];
  globalThis.fetch = (async (input, init) => {
    if (
      String(input) === "/api/channels/first-message" &&
      init?.method === "POST"
    ) {
      sends.push(init.body as FormData);
      if (sends.length === 1) return pending.promise;
      return NativeResponse.json({ channelId: "confirmed" });
    }
    // #2130 : la fiche du nouveau sujet se lit pendant que le message est encore à l'écran.
    if (String(input).endsWith("/api/channels/confirmed"))
      topicReads.push(window.location.pathname);
    return NativeResponse.json({}, { status: 404 });
  }) as typeof fetch;
  const query = queryClientWithEdition(SEVERAL_BOTS, "team");
  query.setQueryData(authKeys.currentUser(), { id: "owner" });
  // Donner une origine à l'historique pour que Retour change réellement de page.
  const { happyDOM } = window as unknown as {
    happyDOM: { setURL(url: string): void };
  };
  const originalURL = window.location.href;
  happyDOM.setURL("http://localhost/");
  listenBeforeRouter();
  const history = createBrowserHistory();
  history.push("/channel/prior");
  history.flush();
  const entry = "/channel/new?agent=general-assistant";
  history.push(entry, { newConversation: crypto.randomUUID() });
  history.flush();
  const view = renderChannelNew(query, entry, history);
  const user = userEvent.setup({ document });
  const send = async () =>
    user.click(await view.findByRole("button", { name: "Send message" }));
  const start = async (text: string) => {
    if (text) await typeDraft(text, view);
    await user.upload(
      await view.findByLabelText("File to attach"),
      new File(["Hello."], "meeting.txt", { type: "text/plain" }),
    );
    await view.findByText("meeting.txt");
    expect(reloadWarns()).toBe(true);
    await send();
    await view.findByText(/Checking and sending your file/);
  };
  return {
    query,
    history,
    view,
    pending,
    sends,
    topicReads,
    start,
    send,
    dispose: () => {
      globalThis.fetch = original;
      history.destroy();
      happyDOM.setURL(originalURL);
    },
  };
}

for (const text of ["", "Summarise."]) {
  test(`#1176 : pendant l'envoi de la pièce ${text ? "avec texte" : "seule"}, protéger le départ et reprendre après refus`, async () => {
    const { view, history, pending, start, send, sends, topicReads, dispose } =
      delayFirstFile();
    const confirm = spyOn(window, "confirm").mockReturnValue(false);
    try {
      await start(text);
      // #2130 : les mots restent à l'écran pendant l'envoi. Sans un mot, aucune bulle vide.
      const said = () =>
        view.container.querySelectorAll('[role="log"] [data-message-id]')
          .length;
      expect(said()).toBe(text ? 1 : 0);
      expect(reloadWarns()).toBe(true);
      await act(async () => history.push("/channel/other"));
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(confirm.mock.calls[0]?.[0]).toContain("being prepared");
      expect(history.location.pathname).toBe("/channel/new");
      await act(async () => window.history.back());
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(window.location.pathname).toBe("/channel/new");
      pending.resolve(NativeResponse.json({}, { status: 503 }));
      await view.findByText(/Couldn't confirm/);
      expect(view.getByRole("textbox", { name: "Message" }).textContent).toBe(
        text,
      );
      expect(said()).toBe(0);
      expect(view.getByText("meeting.txt")).toBeTruthy();
      expect(reloadWarns()).toBe(true);
      await send();
      await view.findByText("Topic opened");
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(reloadWarns()).toBe(false);
      expect(history.location.pathname).toBe("/channel/confirmed");
      expect(topicReads[0]).toBe("/channel/new");
      expect(sends).toHaveLength(2);
      expect(sends[0].get("requestId")).toBeTruthy();
      expect(sends[1].get("requestId")).toBe(sends[0].get("requestId"));
      expect(sends[1].get("text")).toBe(text);
      expect(takeFirstMessage("confirmed")).toEqual(
        text ? { text, alreadySent: true } : null,
      );
    } finally {
      confirm.mockRestore();
      dispose();
    }
  });
}

for (const status of [201, 503]) {
  test(`#1176 : réponse ${status} après changement de compte, sans sujet ni brouillon repris`, async () => {
    const { view, query, pending, start, history, sends, dispose } =
      delayFirstFile();
    try {
      await start("Private.");
      query.setQueryData(authKeys.currentUser(), { id: "other" });
      await act(async () => {
        pending.resolve(NativeResponse.json({ channelId: "old" }, { status }));
        await pending.promise;
      });
      await waitFor(() =>
        expect(view.queryByText(/Checking and sending your file/)).toBeNull(),
      );
      expect(history.location.pathname).toBe("/channel/new");
      expect(view.queryByText("meeting.txt")).toBeNull();
      expect(view.queryByText("Private.")).toBeNull();
      expect(takeFirstMessage("old")).toBeNull();
      expect(view.getByRole("textbox", { name: "Message" }).textContent).toBe(
        "",
      );
      expect(reloadWarns()).toBe(false);
      expect(sends).toHaveLength(1);
      expect(sends[0].get("owner")).toBe("owner");
    } finally {
      dispose();
    }
  });
}

for (const leave of [false, true]) {
  test(`#1176 : succès différé après décision de ${leave ? "quitter la page" : "rester sur la page"}`, async () => {
    const { view, start, history, pending, dispose } = delayFirstFile();
    const confirm = spyOn(window, "confirm").mockReturnValue(leave);
    try {
      await start("Summarise.");
      await act(async () => history.push("/channel/other"));
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(history.location.pathname).toBe(
        leave ? "/channel/other" : "/channel/new",
      );
      await act(async () => {
        pending.resolve(
          NativeResponse.json({ channelId: "confirmed" }, { status: 201 }),
        );
        await pending.promise;
      });
      await view.findByText("Topic opened");
      expect(history.location.pathname).toBe(
        leave ? "/channel/other" : "/channel/confirmed",
      );
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(reloadWarns()).toBe(false);
    } finally {
      confirm.mockRestore();
      dispose();
    }
  });
}
