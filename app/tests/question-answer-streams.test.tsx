import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  type InfiniteData,
  MutationObserver,
  onlineManager,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BotsNavBadge } from "@/components/bot-profile/attention";
import { ChannelChat } from "@/components/channels/channel-chat";
import {
  forgetOfflineOutbox,
  giveBackFailedSend,
  outboxSession,
} from "@/components/channels/composer/offline-outbox";
import type { ConversationTurn } from "@/lib/agents/colleague-state";
import { approvalsKey } from "@/lib/approvals";
import { signOutMutationOptions } from "@/lib/auth/mutations";
import { authKeys, currentUserQueryOptions } from "@/lib/auth/queries";
import { watchSession } from "@/lib/auth/session-watch";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { applyChannelEvent } from "@/lib/channels/use-channel-events";
import { queryClient } from "@/query-client";

/**
 * The Bot asked the person a question in their conversation ("Which city?"), and they answered it
 * there ("Chicago"). The Bot's work on that answer streams in the conversation as it happens, and
 * Stop stops it, like any turn.
 *
 * It used to be handed to the server to resume out of sight: the screen said "reading your answer"
 * for as long as the whole turn took, with no steps and no Stop, and then drew every step at once.
 *
 * The runtime and the approvals routes are played at the HTTP boundary, the way they behave
 * (`server/tests/question-answer-in-conversation.integration.test.ts` holds the server to its half).
 * Everything above it is the real provider, the real ChannelChat and the real transcript.
 */

type ChannelCache = InfiniteData<ChannelPage>;
const NativeResponse = globalThis.Response;
const BOT = "picked-harness";
const channel: AgentChannel = {
  id: "weekend-channel",
  name: "Personal Assistant",
  agentIds: [BOT],
  threadId: "weekend-thread",
  active: true,
  lastMessageAt: "2026-11-06T00:00:00.000Z",
};
const QUESTION = "Which city should I look for weekend plans in?";
const ASKED: Message[] = [
  { id: "person", role: "user", content: "Find weekend plans" },
  {
    id: "asks",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "ask-call",
        type: "function",
        function: {
          name: "ask_person",
          arguments: JSON.stringify({ question: QUESTION }),
        },
      },
    ],
  },
  {
    id: "asked",
    role: "tool",
    toolCallId: "ask-call",
    content:
      "Put to the person in the source conversation; the question is saved awaiting their reply",
  },
];
const WORKING = "Looking up what's on in Chicago this weekend";
const PUT_TO_PERSON =
  "Put to the person in the source conversation; the question is saved awaiting their reply";

let originalFetch: typeof fetch;
/** Whether the question is waiting on the person, as the server's inbox and badge count it. */
let open = true;
/** The thread's stored messages, as a reload reads them. */
let history: Message[] = ASKED;
/** The next run asks the question (and saves it, as the server does) rather than working. */
let nextRunAsks = false;
let answers: unknown[] = [];
let runs: RunAgentInput[] = [];
let stopRequests: string[] = [];
let finishRun: ((failure?: boolean) => void) | null = null;
let appendReply: ((delta: string) => void) | undefined;
let activity: string[] = [];
/**
 * Escouade (#435) : the server carries the answer on itself, as it does for a question a routine or
 * a goal asked, whatever the screen says about the conversation.
 */
let serverCarriesOn = false;
let signOutResponse: (() => Promise<Response>) | undefined;
let answerResponse: Promise<Response> | undefined;
let questionnaire = false;
let replaced = false;
function replaceQuestion() {
  replaced = true;
  queryClient.setQueryData(approvalsKey, {
    requests: [],
    questions: [replacement()],
  });
}
function replacement() {
  return {
    id: "q-2",
    channelId: channel.id,
    threadId: channel.threadId,
    botId: BOT,
    question: "Prénom ?",
    parts: questionnaire
      ? [{ header: "Prénom", question: "Quel prénom ?" }]
      : undefined,
    createdAt: "2026-12-10T00:00:00Z",
  };
}

function frames(events: unknown[]) {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
}

/**
 * A run that asks the person, as the Bot's first turn does. The call streams first; the server saves
 * the question when it carries the call out, a moment later, and the run then ends on its result.
 */
function asks(input: RunAgentInput): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      controller.enqueue(
        encoder.encode(
          frames([
            {
              type: "RUN_STARTED",
              threadId: input.threadId,
              runId: input.runId,
            },
            {
              type: "TOOL_CALL_START",
              toolCallId: "ask-call",
              toolCallName: "ask_person",
              parentMessageId: "asks",
            },
            {
              type: "TOOL_CALL_ARGS",
              toolCallId: "ask-call",
              delta: JSON.stringify({ question: QUESTION }),
            },
            { type: "TOOL_CALL_END", toolCallId: "ask-call" },
          ]),
        ),
      );
      setTimeout(() => {
        open = true;
        controller.enqueue(
          encoder.encode(
            frames([
              {
                type: "TOOL_CALL_RESULT",
                messageId: "asked",
                toolCallId: "ask-call",
                content: PUT_TO_PERSON,
                role: "tool",
              },
              {
                type: "RUN_FINISHED",
                threadId: input.threadId,
                runId: input.runId,
              },
            ]),
          ),
        );
        controller.close();
      }, 200);
    },
  });
  return new NativeResponse(body, {
    headers: { "content-type": "text/event-stream" },
  });
}

/** A run that streams the start of its work and waits, as a Bot still working does. */
function run(input: RunAgentInput): Response {
  if (nextRunAsks) {
    nextRunAsks = false;
    return asks(input);
  }
  runs.push(input);
  const messageId = `reply-${input.runId}`;
  const opening = [
    { type: "RUN_STARTED", threadId: input.threadId, runId: input.runId },
    { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId, delta: WORKING },
  ];
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      controller.enqueue(encoder.encode(frames(opening)));
      appendReply = (delta) => {
        controller.enqueue(
          encoder.encode(
            frames([{ type: "TEXT_MESSAGE_CONTENT", messageId, delta }]),
          ),
        );
      };
      finishRun = (failure = false) => {
        finishRun = null;
        controller.enqueue(
          encoder.encode(
            frames([
              { type: "TEXT_MESSAGE_END", messageId },
              failure
                ? { type: "RUN_ERROR", message: "Échec du tour précédent" }
                : {
                    type: "RUN_FINISHED",
                    threadId: input.threadId,
                    runId: input.runId,
                    outcome: { type: "cancelled" },
                  },
            ]),
          ),
        );
        controller.close();
      };
    },
  });
  return new NativeResponse(body, {
    headers: { "content-type": "text/event-stream" },
  });
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const request = () =>
        input instanceof Request ? input : new Request(url, init);
      if (url.pathname === "/api/me")
        return NativeResponse.json({
          user: { id: "bob", email: "bob@example.test" },
        });
      if (url.pathname === `/api/channels/${channel.id}/activity`) {
        const body = (await request().json()) as { text: string };
        activity.push(body.text);
        return new NativeResponse(null, { status: 204 });
      }
      if (url.pathname === "/api/auth/sign-out" && signOutResponse)
        return signOutResponse();
      if (url.pathname === "/api/agents")
        return NativeResponse.json({ agents: [] });
      if (url.pathname === `/api/plugins/for/${BOT}`)
        return NativeResponse.json({ skills: [], tools: [] });
      if (url.pathname === `/api/agents/${BOT}`)
        return NativeResponse.json({
          agent: { id: BOT, visibility: "public", canManage: true },
        });
      if (url.pathname === `/api/components/for-agent/${BOT}`)
        return NativeResponse.json({ components: [] });
      if (url.pathname === "/api/bots/attention")
        return NativeResponse.json({
          lastPingId: null,
          bots: [
            {
              agentId: BOT,
              name: channel.name,
              questions: open ? 1 : 0,
              approvals: 0,
              handoffs: 0,
              unread: 0,
              paused: false,
              notify: "none",
              items: 0,
              tasks: { needsInput: 0, ready: 0, failed: 0 },
            },
          ],
        });
      if (url.pathname === "/api/admin/enterprise/me")
        return NativeResponse.json({ capabilities: {}, enforced: false });
      // The question the Bot is waiting on, in this conversation, until it is answered.
      if (url.pathname === "/api/approvals")
        return NativeResponse.json({
          enabled: true,
          requests: [],
          rules: [],
          teamRules: [],
          questions: replaced
            ? [replacement()]
            : open
              ? [
                  {
                    id: "q-1",
                    botId: BOT,
                    conversationBotId: BOT,
                    threadId: channel.threadId,
                    channelId: channel.id,
                    question: QUESTION,
                    parts: questionnaire
                      ? [{ header: "Ville", question: "Ville ?" }]
                      : undefined,
                    createdAt: "2026-11-06T00:00:00.000Z",
                  },
                ]
              : [],
        });
      /*
       * As the server answers it: a question the person's own turn asked, answered in its
       * conversation, is closed and left to that conversation to run. Anything else is queued.
       */
      if (url.pathname === "/api/approvals/questions/q-2/respond") {
        answers.push(await request().json());
        return NativeResponse.json({ error: "Refus" }, { status: 409 });
      }
      if (url.pathname === "/api/approvals/questions/q-1/respond") {
        const body = (await request().json()) as { inConversation?: boolean };
        answers.push(body);
        if (answerResponse) return answerResponse;
        open = false;
        return NativeResponse.json(
          body.inConversation === true && !serverCarriesOn
            ? { id: "q-1", continueHere: true }
            : { id: "q-1", queued: true },
        );
      }
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { [BOT]: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect"))
        return new NativeResponse(frames([]), {
          headers: { "content-type": "text/event-stream" },
        });
      if (url.pathname.endsWith("/run"))
        return run(RunAgentInputSchema.parse(await request().json()));
      const stop = url.pathname.match(/\/agent\/[^/]+\/stop\/([^/]+)$/);
      if (stop) {
        stopRequests.push(decodeURIComponent(stop[1] ?? ""));
        finishRun?.();
        return NativeResponse.json({ stopped: true });
      }
      if (/\/api\/channels\/[^/]+\/(activity|busy)$/.test(url.pathname))
        return new NativeResponse(null, { status: 204 });
      if (url.pathname === "/api/voice/sessions")
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname))
        return NativeResponse.json({ messages: history });
      throw new Error(`Unexpected fixture request: ${url.pathname}`);
    },
    {
      preconnect() {
        throw new Error("Unexpected fixture preconnect");
      },
    },
  );
});
/*
 * A fresh cache before each case as well as after it. The cache is the app's own module, shared with
 * every test file bun walks into this process first, and one of those can leave a read of the inbox
 * in flight that never settles: a new screen then waits on that read rather than making its own, and
 * never learns the Bot asked anything. That is how this file failed in CI, where the walk order
 * differs from a Mac's.
 */
beforeEach(() => {
  queryClient.clear();
});
afterEach(() => {
  cleanup();
  forgetOfflineOutbox();
  queryClient.clear();
  open = true;
  history = ASKED;
  nextRunAsks = false;
  answers = [];
  runs = [];
  stopRequests = [];
  finishRun = null;
  appendReply = undefined;
  activity = [];
  serverCarriesOn = false;
  signOutResponse = undefined;
  answerResponse = undefined;
  questionnaire = false;
  replaced = false;
  onlineManager.setOnline(true);
});
afterAll(() => {
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** Escouade (#540) : ce que la conversation dit de son tour à la tête de l'en-tête. */
let turns: ConversationTurn[] = [];

function conversation() {
  turns = [];
  queryClient.setQueryData(channelKeys.detail(channel.id), channel);
  queryClient.setQueryData<ChannelCache>(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            ...channel,
            summary: null,
            lastMessage: null,
            lastMessageAgentId: null,
            createdAt: "2026-11-06T00:00:00.000Z",
            pinned: false,
            lastReadAt: null,
          },
        ],
        nextCursor: null,
      },
    ],
    pageParams: [""],
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <BotsNavBadge />
        <ChannelChat
          channel={channel}
          onTurn={(turn) => turns.push(turn)}
          runtimeAgentId={BOT}
        />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

test("the Bot's work on an answer streams in the conversation, and Stop stops it", async () => {
  const view = conversation();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  // The Bot is waiting on the person, and says so above the composer.
  await view.findByRole("region", {
    name: `${channel.name} is waiting on your answer`,
  });
  await view.findByText("Find weekend plans");

  await user.type(
    await view.findByRole("textbox", { name: "Message" }),
    "Chicago",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));

  await waitFor(() => expect(answers).toMatchObject([{ response: "Chicago" }]));
  // The answer is this conversation's next turn, run here, with the question it answers.
  await waitFor(() => expect(runs).toHaveLength(1));
  expect(answers).toEqual([{ response: "Chicago", inConversation: true }]);
  expect(runs[0]?.threadId).toBe(channel.threadId);
  expect(runs[0]?.messages.at(-1)).toEqual({
    id: "person-response:q-1",
    role: "user",
    content: `In response to your question: ${QUESTION}\n\nChicago`,
  });

  // Its work shows while it is happening, not all at once at the end, and it can be stopped.
  await view.findByText(WORKING);
  expect(view.getByText("Chicago")).toBeTruthy();
  expect(view.queryByText(/is reading your answer/)).toBeNull();
  await user.click(await view.findByRole("button", { name: "Stop the Bot" }));
  await waitFor(() => expect(stopRequests).toEqual([channel.threadId]));
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
  );
  // The question is answered: the notice is gone, and nothing else was sent.
  await waitFor(() =>
    expect(
      view.queryByRole("region", {
        name: `${channel.name} is waiting on your answer`,
      }),
    ).toBeNull(),
  );
  expect(runs).toHaveLength(1);
});

/*
 * The person answered the moment the Bot asked, before the inbox that lists the question was read
 * again, and then stopped the turn their answer started. Their answer went as a plain message, so the
 * question stayed open: once the inbox and the badge were read again, the card asked for an answer
 * already given and the sidebar said a Bot still needed them.
 */
test("an answer given the moment the Bot asks closes the question, even when its turn is stopped", async () => {
  open = false;
  history = [];
  nextRunAsks = true;
  const view = conversation();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  const box = await view.findByRole("textbox", { name: "Message" });
  await user.type(box, "Find weekend plans");
  await user.click(view.getByRole("button", { name: "Send message" }));
  // The Bot asks, and its run ends on the question.
  await waitFor(() => expect(open).toBe(true));
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
  );
  // The badge's own poll comes round and counts it.
  await queryClient.invalidateQueries({ queryKey: botLifecycleKeys.attention });
  await view.findByRole("img", { name: "1 thing needs you" });

  // Straight away.
  await user.type(view.getByRole("textbox", { name: "Message" }), "Chicago");
  await user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(runs).toHaveLength(1));
  expect(runs[0]?.messages.at(-1)?.id).toBe("person-response:q-1");
  await view.findByText(WORKING);
  await user.click(await view.findByRole("button", { name: "Stop the Bot" }));
  await waitFor(() => expect(stopRequests).toEqual([channel.threadId]));

  // Answered, though the turn it started was stopped: nothing asks again, and nothing counts it.
  expect(answers).toEqual([{ response: "Chicago", inConversation: true }]);
  expect(open).toBe(false);
  // The badge goes now, not on its next poll.
  await waitFor(() =>
    expect(view.queryByRole("img", { name: /needs? you/ })).toBeNull(),
  );
  // And everything read again still says so.
  await queryClient.refetchQueries();
  expect(
    view.queryByRole("region", {
      name: `${channel.name} is waiting on your answer`,
    }),
  ).toBeNull();
  expect(view.queryByRole("img", { name: /needs? you/ })).toBeNull();
});

/*
 * Escouade (#435) : an answer the server carries on reads "reading your answer" until the Bot says
 * where it stands. When the server cannot pick it up, it says so as the conversation's last line,
 * which the conversation list announces, and nothing lands in the transcript: the screen kept
 * saying the Bot was reading the answer until it was reloaded.
 */
test("an answer the server carries on is read until the Bot says where it stands, even when nothing lands in the transcript", async () => {
  serverCarriesOn = true;
  const view = conversation();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await view.findByRole("region", {
    name: `${channel.name} is waiting on your answer`,
  });
  await view.findByText("Find weekend plans");

  await user.type(
    await view.findByRole("textbox", { name: "Message" }),
    "Chicago",
  );
  await user.click(view.getByRole("button", { name: "Send message" }));

  await waitFor(() => expect(answers).toMatchObject([{ response: "Chicago" }]));
  await view.findByText(/is reading your answer/);
  expect(runs).toHaveLength(0);
  // Escouade (#540) : il lit la réponse, au travail, et la tête de l'en-tête le dit comme la ligne.
  expect(turns.at(-1)).toMatchObject({ working: true, thinking: false });

  // The server could not pick it up: the Bot's line, announced, and the transcript unchanged.
  await act(async () => {
    queryClient.setQueryData<ChannelCache>(channelKeys.list(), (cache) => {
      if (!cache) throw new Error("No conversation list");
      const patched = applyChannelEvent(cache, {
        channelId: channel.id,
        lastMessage:
          "I couldn't pick up your answer (a service didn't answer), so please send it again.",
        lastMessageAgentId: BOT,
        lastMessageAt: "2026-11-06T00:05:00.000Z",
      });
      if (patched === "unknown") throw new Error("The conversation is gone");
      return patched;
    });
  });

  await waitFor(() =>
    expect(view.queryByText(/is reading your answer/)).toBeNull(),
  );
  expect(view.getByText("Chicago")).toBeTruthy();
  expect(runs).toHaveLength(0);
  expect(turns.at(-1)?.working).toBe(false);
});

/*
 * Escouade (#1464) : une réponse que la file d'attente du serveur a portée (#1113, #1131) est gardée
 * sous l'identifiant du message mis en file, pas sous `person-response:`. Relue au chargement, elle
 * ne montrait pas que ce que la personne avait écrit : « In response to your question: », la
 * question, puis sa réponse.
 */
test("une réponse portée par la file du serveur, relue au chargement, ne montre que ce que la personne a écrit", async () => {
  open = false;
  history = [
    ...ASKED,
    {
      id: "file-9",
      role: "user",
      content: `In response to your question: ${QUESTION}\n\nChicago`,
    },
    { id: "reply", role: "assistant", content: "Chicago it is." },
  ];
  const view = conversation();
  await view.findByText("Chicago it is.");
  expect(view.getByText("Chicago")).toBeTruthy();
  expect(view.queryByText(/In response to your question/)).toBeNull();
});

test("une réponse libre non envoyée dans le fil devient inaccessible à la déconnexion", async () => {
  const view = conversation();
  const user = userEvent.setup({ document });
  await view.findByRole("region", { name: /waiting on your answer/ });
  await user.type(
    await view.findByRole("textbox", { name: "Message" }),
    "Paris",
  );
  const send = view.getByRole("button", { name: "Send message" });
  signOutResponse = async () => NativeResponse.json({});
  await act(async () => {
    await new MutationObserver(
      queryClient,
      signOutMutationOptions(queryClient),
    ).mutate();
  });
  expect(view.queryByRole("textbox")).toBeNull();
  expect(view.queryByRole("button", { name: "Dismiss question" })).toBeNull();
  await user.click(send);
  expect(answers).toEqual([]);
  expect(runs).toEqual([]);
});

// #1101 : l'application est encore affichée quand la déconnexion locale se termine.
test.each([
  [true, true],
  [false, true],
  [true, false],
])(
  "réponse individuelle en pause pendant la déconnexion (questionnaire : %s, réussite : %s)",
  async (parts, accepted) => {
    questionnaire = parts;
    serverCarriesOn = true;
    const view = conversation();
    const user = userEvent.setup({ document });
    await view.findByText("Find weekend plans");
    await user.type(
      await view.findByRole("textbox", { name: parts ? /Ville/ : "Message" }),
      "Testville",
    );
    const closing = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    signOutResponse = () => {
      started.resolve();
      return closing.promise;
    };
    let departed = false;
    const ending = new MutationObserver(
      queryClient,
      signOutMutationOptions(
        queryClient,
        () => {
          departed = true;
        },
        250,
      ),
    ).mutate();
    await started.promise;
    act(() => onlineManager.setOnline(false));
    await user.click(
      view.getByRole("button", {
        name: parts ? "Send answer" : "Send message",
      }),
    );
    await waitFor(() =>
      expect(
        queryClient
          .getMutationCache()
          .getAll()
          .some(
            (m) =>
              m.state.isPaused &&
              (m.state.variables as { response?: string })?.response?.includes(
                "Testville",
              ),
          ),
      ).toBe(true),
    );
    if (accepted) {
      closing.resolve(NativeResponse.json({ url: "https://sso.test/end" }));
      await waitFor(() => expect(departed).toBe(true));
    } else {
      closing.resolve(NativeResponse.json({}, { status: 503 }));
      await expect(ending).rejects.toThrow();
    }
    if (parts) view.unmount();
    await act(async () => {
      onlineManager.setOnline(true);
      await queryClient.resumePausedMutations();
      if (accepted) await ending;
    });
    expect(answers).toEqual(
      accepted ? [] : [{ response: "Ville: Testville", inConversation: true }],
    );
    expect(runs).toEqual([]);
  },
);

test.each([true, false])(
  "une réponse déjà envoyée revient après déconnexion (suite dans le fil : %s)",
  async (continueHere) => {
    const view = conversation();
    const user = userEvent.setup({ document });
    await view.findByRole("region", { name: /waiting on your answer/ });
    await view.findByText("Find weekend plans");
    const late = Promise.withResolvers<Response>();
    answerResponse = late.promise;
    await user.type(
      await view.findByRole("textbox", { name: "Message" }),
      "Testville",
    );
    await user.click(view.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(answers).toHaveLength(1));
    signOutResponse = () =>
      Promise.resolve(NativeResponse.json({ success: true }));
    await act(async () => {
      await new MutationObserver(
        queryClient,
        signOutMutationOptions(queryClient),
      ).mutate();
      late.resolve(NativeResponse.json({ id: "q-1", continueHere }));
    });
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(answers).toHaveLength(1);
    expect(queryClient.getQueryState(approvalsKey)?.isInvalidated).toBe(false);
    expect(view.queryByText("Testville")).toBeNull();
    expect(view.queryByText(/is reading your answer/)).toBeNull();
    expect(runs).toEqual([]);
  },
);

test.each([
  [true, false],
  [false, false],
  [true, true],
  [false, true],
])(
  "la fin du tour d'Alice ne publie aucune activité sous Bob après un nouveau rendu (hors ligne : %s, écran retiré : %s)",
  async (offline, disposer) => {
    const key = authKeys.currentUser();
    queryClient.setQueryData(key, { id: "alice", email: "alice@example.test" });
    const departures: string[] = [];
    const view = conversation();
    const stop = watchSession(queryClient, () => {
      departures.push("sign");
      if (disposer) view.unmount();
    });
    try {
      const user = userEvent.setup({ document });
      await view.findByRole("region", { name: /waiting on your answer/ });
      await view.findByText("Find weekend plans");
      await user.type(
        await view.findByRole("textbox", { name: "Message" }),
        "Chicago",
      );
      await user.click(view.getByRole("button", { name: "Send message" }));
      await view.findByText(WORKING);
      expect(activity).toEqual(["Chicago"]);

      const reading = Promise.withResolvers<void>();
      const body = Promise.withResolvers<unknown>();
      const response = new NativeResponse();
      response.json = () => {
        reading.resolve();
        return body.promise;
      };
      signOutResponse = async () => response;
      await act(async () => {
        const ending = new MutationObserver(
          queryClient,
          signOutMutationOptions(queryClient),
        ).mutate();
        await reading.promise;
        await queryClient.fetchQuery({
          ...currentUserQueryOptions(),
          staleTime: 0,
        });
        body.resolve({});
        await expect(ending).rejects.toThrow();
      });
      expect(departures).toEqual(["sign"]);
      if (disposer) {
        expect(view.queryByRole("textbox")).toBeNull();
        expect(view.queryByText("Chicago")).toBeNull();
      }
      expect(queryClient.getQueryData<{ id: string }>(key)?.id).toBe("bob");

      // Le fragment force le rendu qui remplace les options de la mutation.
      const extra = " for Alice";
      await act(async () => appendReply?.(extra));
      if (!disposer) await view.findByText(WORKING + extra);
      await act(async () => {
        if (offline) onlineManager.setOnline(false);
        finishRun?.(disposer && offline);
      });
      if (!disposer)
        await waitFor(() => expect(turns.at(-1)?.working).toBe(false));
      const paused = queryClient
        .getMutationCache()
        .findAll({ predicate: (m) => m.state.isPaused });
      await act(async () => {
        onlineManager.setOnline(true);
        await queryClient.resumePausedMutations();
      });
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      expect(activity).toEqual(["Chicago"]);
      expect(paused).toHaveLength(0);
      if (disposer) {
        expect(view.queryByRole("textbox")).toBeNull();
        expect(view.container.textContent).toBe("");
      }
    } finally {
      stop();
    }
  },
);

test.each([true, false])(
  "#1125 : un refus tardif dans le fil ne mélange pas deux réponses (formulaire : %s)",
  async (parts) => {
    questionnaire = parts;
    const view = conversation();
    const user = userEvent.setup({ document });
    await view.findByRole("region", { name: /waiting on your answer/ });
    const late = Promise.withResolvers<Response>();
    answerResponse = late.promise;
    const target = parts ? /Ville/ : "Message";
    await user.type(
      await view.findByRole("textbox", { name: target }),
      "Paris",
    );
    await user.keyboard("{Enter}");
    await waitFor(() => expect(answers).toHaveLength(1));
    expect(answers[0]).toMatchObject({
      response: parts ? "Ville: Paris" : "Paris",
    });
    act(replaceQuestion);
    await view.findByText("Prénom ?");
    const next = await view.findByRole("textbox", {
      name: parts ? /Prénom/ : "Message",
    });
    const read = () =>
      parts ? (next as HTMLInputElement).value : next.textContent;
    expect(read()).toBe("");
    await user.type(next, "Ada");
    late.resolve(
      NativeResponse.json({ error: "Ville déjà fermée" }, { status: 409 }),
    );
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    if (!parts) {
      await user.click(await view.findByText(/View unsent text/));
      expect(view.getByText("Paris")).toBeTruthy();
      await user.click(
        view.getByRole("button", { name: "Discard unsent text" }),
      );
    }
    expect(view.queryByText("Ville déjà fermée")).toBeNull();
    expect(read()).toBe("Ada");
    expect(answers).toHaveLength(1);
    expect(runs).toEqual([]);
  },
);

test("#1125 : Annuler et Rétablir restent propres à la question affichée", async () => {
  const view = conversation();
  const user = userEvent.setup({ document });
  await view.findByRole("region", { name: /waiting on your answer/ });
  const field = () => view.getByRole("textbox", { name: "Message" });
  const undo = (shiftKey = false) =>
    fireEvent.keyDown(field(), { key: "z", metaKey: true, shiftKey });
  await user.type(field(), "Paris");
  await Bun.sleep(600);
  await user.keyboard(" 75000");
  undo();
  expect(field().textContent).toBe("Paris");

  // Un Rétablir attend dans l'ancienne question.
  act(replaceQuestion);
  await view.findByText("Prénom ?");
  expect(document.activeElement === field()).toBe(true);
  undo(true);
  expect(field().textContent).toBe("");
  await user.click(view.getByText(/View unsent text/));
  await user.click(view.getByRole("button", { name: "Discard unsent text" }));
  field().focus();
  undo();
  expect(field().textContent).toBe("");
  await user.keyboard("{Enter}");
  expect(answers).toEqual([]);

  await user.type(field(), "Ada");
  await act(async () =>
    queryClient.invalidateQueries({ queryKey: approvalsKey }),
  );
  undo();
  expect(field().textContent).toBe("");
  undo(true);
  expect(field().textContent).toBe("Ada");
  expect(answers).toEqual([]);
  expect(runs).toEqual([]);
});

function changeNetwork() {
  const previous = Object.getOwnPropertyDescriptor(navigator, "onLine");
  const network = (online: boolean) => {
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      value: online,
    });
    window.dispatchEvent(new Event(online ? "online" : "offline"));
    onlineManager.setOnline(online);
  };
  return {
    network,
    restore() {
      act(() => network(true));
      if (previous) Object.defineProperty(navigator, "onLine", previous);
      else Reflect.deleteProperty(navigator, "onLine");
    },
  };
}

test.each(["visible", "relue", "absente"])(
  "#1125 : suite hors ligne après validation du formulaire (nouvelle question %s)",
  async (next) => {
    questionnaire = true;
    serverCarriesOn = true;
    const view = conversation();
    const user = userEvent.setup({ document });
    await view.findByText("Find weekend plans");
    const field = () => view.getByRole("textbox", { name: "Message" });
    const city = await view.findByRole("textbox", { name: /Ville/ });
    await user.type(field(), "Paris");
    await user.type(city, "Nice");
    await user.click(view.getByRole("button", { name: "Send answer" }));
    await waitFor(() => expect(city.isConnected).toBe(false));
    await user.click(await view.findByText(/View unsent text/));
    expect(view.getByText("Paris")).toBeTruthy();
    expect(field().textContent).toBe("");
    const first = { response: "Ville: Nice", inConversation: true };
    expect(answers).toEqual([first]);
    const { network, restore } = changeNetwork();
    try {
      act(() => network(false));
      await user.click(field());
      await user.keyboard("{Enter}");
      expect(
        view.queryByRole("button", { name: "Remove queued message: Paris" }),
      ).toBeNull();
      if (next === "visible") {
        act(replaceQuestion);
        await view.findByRole("textbox", { name: /Prénom/ });
      } else if (next === "relue") {
        replaced = true;
      } else {
        await user.type(field(), "Merci{Enter}");
        await view.findByRole("button", {
          name: "Remove queued message: Merci",
        });
      }
      await act(async () => {
        network(true);
        await queryClient.resumePausedMutations();
      });
      if (next === "absente") {
        await waitFor(() => expect(runs).toHaveLength(1));
        await act(async () => finishRun?.());
        expect(runs[0]?.messages.at(-1)?.content).toBe("Merci");
        expect(view.getByText("Paris")).toBeTruthy();
        expect(answers).toEqual([first]);
        return;
      }
      const name = await view.findByRole("textbox", { name: /Prénom/ });
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      expect(answers).toEqual([first]);
      expect(runs).toEqual([]);
      expect(field().textContent).toBe("");
      expect(name).toMatchObject({ value: "" });
      expect(view.getByText("Paris")).toBeTruthy();
      await user.type(name, "Ada");
      expect(answers).toEqual([first]);
      await user.click(view.getByRole("button", { name: "Send answer" }));
      await waitFor(() =>
        expect(answers).toEqual([
          first,
          { response: "Prénom: Ada", inConversation: true },
        ]),
      );
      expect(runs).toEqual([]);
    } finally {
      restore();
    }
  },
);

test.each(["avant", "après"])(
  "#1125 : retrait de la réponse remplacée %s le retour du réseau",
  async (order) => {
    const view = conversation();
    const user = userEvent.setup({ document });
    await view.findByRole("region", { name: /waiting on your answer/ });
    await view.findByText("Find weekend plans");
    const field = () => view.getByRole("textbox", { name: "Message" });
    const { network, restore } = changeNetwork();
    try {
      act(() => network(false));
      await user.type(field(), "Paris{Enter}");
      await waitFor(() => expect(field().textContent).toBe(""));
      expect(answers).toEqual([]);

      act(replaceQuestion);
      await view.findByText("Prénom ?");
      await user.type(field(), "Ada{Enter}");
      await view.findByText(/waiting answer belongs to another question/);
      expect(field().textContent).toBe("Ada");
      const remove = async () => {
        await user.click(
          await view.findByRole("button", {
            name: "Remove queued message: Paris",
          }),
        );
        expect(
          view.queryByText(/waiting answer belongs to another question/),
        ).toBeNull();
        await user.click(view.getByRole("button", { name: "Send message" }));
      };
      if (order === "avant") {
        await remove();
        await view.findByText("Ada");
        expect(answers).toEqual([]);
      }
      await act(async () => {
        network(true);
        await queryClient.resumePausedMutations();
      });
      if (order === "après") {
        await view.findByText(/waiting answer belongs to another question/);
        expect(answers).toEqual([]);
        expect(field().textContent).toBe("Ada");
        await remove();
      }
      await waitFor(() =>
        expect(answers).toEqual([{ response: "Ada", inConversation: true }]),
      );
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      await act(async () => {
        network(false);
        network(true);
        await queryClient.resumePausedMutations();
      });
      expect(answers).toHaveLength(1);
      expect(runs).toEqual([]);
    } finally {
      restore();
    }
  },
);

test.each(["réseau", "reprise", "relecture"])(
  "#1127 : le message local ordinaire ne répond pas à la nouvelle question (%s)",
  async (mode) => {
    open = false;
    if (mode !== "relecture") history = ASKED.slice(0, 1);
    const text = "Ancien message";
    if (mode !== "réseau")
      giveBackFailedSend(
        channel.id,
        [{ id: "local", text, attachments: [], commandIds: [] }],
        async () => [],
        outboxSession(),
      );
    const { network, restore } = changeNetwork();
    try {
      const view = conversation();
      const user = userEvent.setup({ document });
      const field = () => view.getByRole("textbox", { name: "Message" });
      await view.findByText("Find weekend plans");
      if (mode === "réseau") {
        act(() => network(false));
        await user.type(field(), `${text}{Enter}`);
      }
      await view.findByText(text);
      if (mode === "relecture") {
        // La boîte de réception locale ne connaît pas encore la nouvelle question.
        replaced = true;
      } else {
        act(replaceQuestion);
        await view.findByText("Prénom ?");
      }
      if (mode === "réseau") {
        await act(async () => {
          network(true);
          await queryClient.resumePausedMutations();
        });
      } else {
        if (mode === "reprise") {
          await user.type(field(), "Ada{Enter}");
          expect(field().textContent).toBe("Ada");
          expect(answers).toEqual([]);
          expect(runs).toEqual([]);
        }
        await user.click(
          await view.findByRole("button", {
            name: "Send messages from this tab",
          }),
        );
      }
      await waitFor(() =>
        expect(runs.length + answers.length).toBeGreaterThan(0),
      );
      expect(answers).toEqual([]);
      expect(runs).toHaveLength(1);
      expect(runs[0]?.threadId).toBe(channel.threadId);
      expect(runs[0]?.messages.at(-1)?.content).toBe(text);
      await act(async () => finishRun?.());
      if (mode === "reprise") {
        expect(field().textContent).toBe("Ada");
        await user.type(field(), "{Enter}");
        await waitFor(() =>
          expect(answers).toEqual([{ response: "Ada", inConversation: true }]),
        );
      }
    } finally {
      restore();
    }
  },
);

test("#1127 : une restitution tardive passe devant la réponse locale sans s'y joindre", async () => {
  const view = conversation();
  const user = userEvent.setup({ document });
  await view.findByRole("region", { name: /waiting on your answer/ });
  await view.findByText("Find weekend plans");
  const { network, restore } = changeNetwork();
  try {
    act(() => network(false));
    await user.type(
      view.getByRole("textbox", { name: "Message" }),
      "Paris{Enter}",
    );
    await view.findByText("Paris");
    act(() =>
      giveBackFailedSend(
        channel.id,
        [
          {
            id: "ancien",
            text: "Ancien message",
            attachments: [],
            commandIds: [],
          },
        ],
        async () => [],
        outboxSession(),
      ),
    );
    await act(async () => {
      network(true);
      await queryClient.resumePausedMutations();
    });
    const retry = () =>
      view.findByRole("button", { name: "Send messages from this tab" });
    await user.click(await retry());
    await waitFor(() => expect(runs).toHaveLength(1));
    expect(answers).toEqual([]);
    expect(runs[0]?.messages.at(-1)?.content).toBe("Ancien message");
    await act(async () => finishRun?.());
    await user.click(await retry());
    await waitFor(() =>
      expect(answers).toEqual([{ response: "Paris", inConversation: true }]),
    );
    await waitFor(() => expect(runs).toHaveLength(2));
    await act(async () => finishRun?.());
  } finally {
    restore();
  }
});
