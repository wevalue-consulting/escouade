// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/core";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { type InfiniteData, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import { ConversationView } from "@/components/channels/conversation-view";
import {
  type AgentChannel,
  type ChannelPage,
  channelKeys,
} from "@/lib/channels/queries";
import { useConversation } from "@/lib/copilot/conversation";
import {
  actedAfterRequest,
  actedSinceLastRequest,
  lastRequestIndex,
  untilLastRequest,
} from "@/lib/copilot/retry-request";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#527) : une panne du modèle se relance d'un clic, sans retaper la demande.
 *
 * Le runtime est joué à la frontière HTTP, comme dans `channel-failed-run-restore.test.tsx` : `/run`
 * déroule le run prévu et garde ce qu'il a reçu. Tout ce qui est au-dessus est réel : le fournisseur
 * CopilotKit, `ChannelChat`, la vue, le fil et la zone de saisie.
 */

type ChannelCache = InfiniteData<ChannelPage>;
const NativeResponse = globalThis.Response;
const channel: AgentChannel = {
  id: "retry-channel",
  name: "Retry",
  agentIds: ["retry-bot"],
  threadId: "retry-thread",
  active: true,
  lastMessageAt: "2026-12-07T00:00:00.000Z",
};
/** What the server writes when the model provider answers 503 (`shared/provider-refusal.ts`). */
const PROVIDER_DOWN =
  "Your model provider is having problems right now. Wait a few minutes, then try again.";
const ANSWER = "Here is the note for the committee.";

type RunPlan =
  | { kind: "fails"; message: string }
  /** The Bot acts (a tool call, then its result), then the provider fails. */
  | { kind: "acts"; message: string; result: boolean }
  /** The Bot acts (a tool call, then its result), then answers. */
  | { kind: "actsThenAnswers"; text: string }
  /**
   * The Bot acts on the server, which stores the call and its result, but this screen never sees
   * them: the stream only says the provider failed (a network cut, a broken stream).
   */
  | { kind: "actsUnseen"; message: string }
  | { kind: "answers"; text: string }
  | { kind: "half"; text: string; message: string }
  /**
   * The server refuses the run (#599): a run of this turn it kept going acted, and finished between
   * the retry's read of the stored thread and the retry's arrival. Its step is stored now, unless the
   * stored thread can no longer be read.
   */
  | { kind: "refusedRedo"; unreadable?: boolean };

let originalFetch: typeof fetch;
let plans: RunPlan[] = [];
/** What each `/run` received, in order. */
let runs: RunAgentInput[] = [];
/**
 * The thread the server has stored, or null when it cannot be read. Each run stores what the runtime
 * stores once it has emitted an event: the messages it received, then what the Bot wrote, whole or in
 * part. A run that failed is stored with its request.
 */
let stored: unknown[] | null = [];

function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function run(input: RunAgentInput): Response {
  runs.push(input);
  const plan = plans.shift();
  if (!plan) throw new Error("A run nobody planned for");
  const started = {
    type: "RUN_STARTED",
    threadId: input.threadId,
    runId: input.runId,
  };
  const messageId = `reply-${input.runId}`;
  if (plan.kind === "refusedRedo") {
    const toolCallId = `call-${input.runId}`;
    stored = plan.unreadable
      ? null
      : [
          ...input.messages,
          {
            id: `acts-${input.runId}`,
            role: "assistant",
            toolCalls: [
              {
                id: toolCallId,
                type: "function",
                function: {
                  name: "add_records",
                  arguments: '{"table":"Dossiers"}',
                },
              },
            ],
          },
          {
            id: `result-${input.runId}`,
            role: "tool",
            toolCallId,
            content: '{"added":1}',
          },
        ];
    // What `PostgresAgentRunner.run` sends instead of running: the refusal alone, with its code.
    return sse([
      {
        type: "RUN_ERROR",
        message:
          "The Bot already acted during this turn, and running it again would repeat what it did. Write to it to carry on.",
        code: "conversation.retry_would_redo",
      },
    ]);
  }
  if (plan.kind === "fails") stored = [...input.messages];
  if (plan.kind === "half" || plan.kind === "answers")
    stored = [
      ...input.messages,
      { id: messageId, role: "assistant", content: plan.text },
    ];
  // Its step is left out of the stored thread on purpose: the retry's own guard is then alone at stake.
  if (plan.kind === "acts") stored = [...input.messages];
  if (plan.kind === "actsUnseen") {
    const toolCallId = `call-${input.runId}`;
    stored = [
      ...input.messages,
      {
        id: `acts-${input.runId}`,
        role: "assistant",
        toolCalls: [
          {
            id: toolCallId,
            type: "function",
            function: {
              name: "add_records",
              arguments: '{"table":"Dossiers"}',
            },
          },
        ],
      },
      {
        id: `result-${input.runId}`,
        role: "tool",
        toolCallId,
        content: '{"added":1}',
      },
    ];
    return sse([
      started,
      { type: "RUN_ERROR", message: plan.message, code: "agent_error" },
    ]);
  }
  if (plan.kind === "fails")
    return sse([
      started,
      { type: "RUN_ERROR", message: plan.message, code: "agent_error" },
    ]);
  if (plan.kind === "actsThenAnswers") {
    const toolCallId = `call-${input.runId}`;
    stored = [
      ...input.messages,
      {
        id: `acts-${input.runId}`,
        role: "assistant",
        toolCalls: [
          {
            id: toolCallId,
            type: "function",
            function: {
              name: "add_records",
              arguments: '{"table":"Dossiers"}',
            },
          },
        ],
      },
      {
        id: `result-${input.runId}`,
        role: "tool",
        toolCallId,
        content: '{"added":1}',
      },
      { id: messageId, role: "assistant", content: plan.text },
    ];
    return sse([
      started,
      {
        type: "TOOL_CALL_START",
        toolCallId,
        toolCallName: "add_records",
        parentMessageId: `acts-${input.runId}`,
      },
      { type: "TOOL_CALL_ARGS", toolCallId, delta: '{"table":"Dossiers"}' },
      { type: "TOOL_CALL_END", toolCallId },
      {
        type: "TOOL_CALL_RESULT",
        messageId: `result-${input.runId}`,
        toolCallId,
        content: '{"added":1}',
        role: "tool",
      },
      { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId, delta: plan.text },
      { type: "TEXT_MESSAGE_END", messageId },
      { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
    ]);
  }
  if (plan.kind === "acts") {
    const toolCallId = `call-${input.runId}`;
    return sse([
      started,
      {
        type: "TOOL_CALL_START",
        toolCallId,
        toolCallName: "add_records",
        parentMessageId: `acts-${input.runId}`,
      },
      { type: "TOOL_CALL_ARGS", toolCallId, delta: '{"table":"Dossiers"}' },
      { type: "TOOL_CALL_END", toolCallId },
      ...(plan.result
        ? [
            {
              type: "TOOL_CALL_RESULT",
              messageId: `result-${input.runId}`,
              toolCallId,
              content: '{"added":1}',
              role: "tool",
            },
          ]
        : []),
      { type: "RUN_ERROR", message: plan.message, code: "agent_error" },
    ]);
  }
  if (plan.kind === "half")
    // The start of an answer, then the provider fails part way.
    return sse([
      started,
      { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId, delta: plan.text },
      { type: "TEXT_MESSAGE_END", messageId },
      { type: "RUN_ERROR", message: plan.message, code: "agent_error" },
    ]);
  return sse([
    started,
    { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId, delta: plan.text },
    { type: "TEXT_MESSAGE_END", messageId },
    { type: "RUN_FINISHED", threadId: input.threadId, runId: input.runId },
  ]);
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
      if (url.pathname === "/api/agents")
        return NativeResponse.json({ agents: [] });
      if (url.pathname === "/api/plugins/for/retry-bot")
        return NativeResponse.json({ skills: [], tools: [] });
      if (url.pathname === "/api/agents/retry-bot")
        return NativeResponse.json({
          agent: { id: "retry-bot", visibility: "public", canManage: true },
        });
      if (url.pathname === "/api/components/for-agent/retry-bot")
        return NativeResponse.json({ components: [] });
      if (url.pathname === "/api/admin/enterprise/me")
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { "retry-bot": { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      // A new conversation: nothing to replay.
      if (url.pathname.endsWith("/connect")) return sse([]);
      if (url.pathname.endsWith("/run"))
        return run(RunAgentInputSchema.parse(await request().json()));
      if (/\/api\/channels\/[^/]+\/(activity|busy)$/.test(url.pathname))
        return new NativeResponse(null, { status: 204 });
      if (url.pathname === "/api/voice/sessions")
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (/\/threads\/[^/]+\/messages$/.test(url.pathname))
        return stored === null
          ? NativeResponse.json({}, { status: 503 })
          : NativeResponse.json({ messages: stored });
      return NativeResponse.json({}, { status: 404 });
    },
    {
      preconnect() {
        throw new Error("Unexpected fixture preconnect");
      },
    },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  plans = [];
  runs = [];
  stored = [];
  retryFromThread = undefined;
  network(true);
});

/** The network drops or comes back, as the browser says so. */
function network(online: boolean) {
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    get: () => online,
  });
  window.dispatchEvent(new Event(online ? "online" : "offline"));
}
afterAll(() => {
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** `useConversation().retry`, as a component drawn in the thread reads it. */
let retryFromThread: (() => void) | undefined;

/** The card of the Bot's `add_records` call, drawn in the thread: it holds on to the retry. */
function RecordsCard() {
  retryFromThread = useConversation()?.retry;
  return <span>Records card</span>;
}
const CARDS = [{ name: "add_records", render: RecordsCard }];

function open() {
  queryClient.setQueryData<ChannelCache>(channelKeys.list(), {
    pages: [
      {
        channels: [
          {
            ...channel,
            summary: null,
            lastMessage: null,
            lastMessageAgentId: null,
            createdAt: "2026-12-07T00:00:00.000Z",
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
      <CopilotKitProvider
        renderToolCalls={CARDS}
        runtimeUrl="http://localhost/api/copilotkit"
      >
        <ChannelChat channel={channel} runtimeAgentId="retry-bot" />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

async function send(view: ReturnType<typeof open>, text: string) {
  const user = userEvent.setup({ document: view.container.ownerDocument });
  const box = await view.findByRole("textbox", { name: "Message" });
  await user.type(box, text);
  await user.click(view.getByRole("button", { name: "Send message" }));
  return user;
}

/** The person's requests a run carried, by their words. */
function requests(input: RunAgentInput | undefined) {
  return (input?.messages ?? [])
    .filter((message) => message.role === "user")
    .map((message) => message.content);
}

test("a model failure offers Retry, which runs the same request once, without retyping it", async () => {
  plans = [
    { kind: "fails", message: PROVIDER_DOWN },
    { kind: "answers", text: ANSWER },
  ];
  const view = open();
  await send(view, "Draft the committee note");

  // The sentence keeps its words, and a button sits beside it, not inside it.
  const stopped = await view.findByTestId("transcript-stopped");
  expect(stopped.textContent).toBe(PROVIDER_DOWN);
  const retry = await view.findByRole("button", { name: "Retry" });
  expect(stopped.contains(retry)).toBe(false);
  expect(runs).toHaveLength(1);

  // Reachable from the keyboard: a real button, in the tab order.
  expect(retry.tagName).toBe("BUTTON");
  expect(retry.tabIndex).toBe(0);

  // Pressed twice in a row: the first press starts the turn, the second finds it going.
  act(() => {
    retry.click();
    retry.click();
  });
  await view.findByText(ANSWER);
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Stop the Bot" })).toBeNull(),
  );
  expect(runs).toHaveLength(2);

  // The same request, once: not retyped, not added a second time.
  expect(requests(runs[1])).toEqual(["Draft the committee note"]);
  const firstRequest = runs[0]?.messages.find(
    (message) => message.role === "user",
  );
  const retried = runs[1]?.messages.at(-1);
  expect(retried?.role).toBe("user");
  expect(retried?.id).toBe(firstRequest?.id);

  // The failure is over, and so is its button. Retry is now under the answer instead (#529).
  expect(view.queryByTestId("transcript-stopped")).toBeNull();
  const actions = await view.findByRole("group", { name: "Answer actions" });
  expect(view.getAllByRole("button", { name: "Retry" })).toEqual([
    within(actions).getByRole("button", { name: "Retry" }),
  ]);
  // The caret went somewhere sensible: the composer, where the person carries on.
  expect(view.container.ownerDocument.activeElement).toBe(
    view.getByRole("textbox", { name: "Message" }),
  );
});

test("an answer offers Retry under it, which asks for another answer to the same request (#529)", async () => {
  plans = [
    { kind: "answers", text: ANSWER },
    { kind: "answers", text: "A second take on the note." },
  ];
  const view = open();
  await send(view, "Draft the committee note");
  await view.findByText(ANSWER);
  const actions = await view.findByRole("group", { name: "Answer actions" });
  // No failure, so nothing under the transcript: the button belongs to the answer.
  expect(view.queryByTestId("transcript-stopped")).toBeNull();

  act(() => within(actions).getByRole("button", { name: "Retry" }).click());
  await view.findByText("A second take on the note.");
  // The same request, sent again without the answer it replaces, once.
  expect(runs).toHaveLength(2);
  expect(runs[1]?.messages.map((message) => message.role)).toEqual(["user"]);
  expect(requests(runs[1])).toEqual(["Draft the committee note"]);
  await waitFor(() => expect(view.queryByText(ANSWER)).toBeNull());
  // The new answer is the last one, with its own actions.
  expect(
    await view.findAllByRole("group", { name: "Answer actions" }),
  ).toHaveLength(1);
});

test("an answer given after the Bot acted can be copied, and offers no Retry (#529, #527)", async () => {
  plans = [{ kind: "actsThenAnswers", text: ANSWER }];
  const view = open();
  await send(view, "Add the file to the Grist table");
  await view.findByText(ANSWER);
  const actions = await view.findByRole("group", { name: "Answer actions" });
  expect(within(actions).getByRole("button", { name: "Copy" })).toBeTruthy();
  // Retrying would cut the step it took from the thread, and could make it write twice.
  expect(view.queryByRole("button", { name: "Retry" })).toBeNull();
});

for (const result of [true, false])
  test(`no Retry once the Bot has acted in the failed turn (${result ? "a call and its result" : "a call whose result never came"})`, async () => {
    plans = [{ kind: "acts", message: PROVIDER_DOWN, result }];
    const view = open();
    await send(view, "Add the file to the Grist table");
    const stopped = await view.findByTestId("transcript-stopped");
    expect(stopped.textContent).toBe(PROVIDER_DOWN);
    // The reason stays, alone: retrying would cut the step from the thread and could write twice.
    await settleReactWork();
    expect(view.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(runs).toHaveLength(1);
  });

test("a Retry the thread's own component asks for after the Bot acted sends nothing", async () => {
  // The stored thread says nothing of the step here, so only the retry's own guard is at stake.
  plans = [
    { kind: "acts", message: PROVIDER_DOWN, result: true },
    { kind: "answers", text: ANSWER },
  ];
  const view = open();
  await send(view, "Add the file to the Grist table");
  await view.findByText("Records card");
  await view.findByTestId("transcript-stopped");
  expect(retryFromThread).toBeDefined();
  act(() => retryFromThread?.());
  await settleReactWork();
  expect(runs).toHaveLength(1);
  expect(view.queryByText(ANSWER)).toBeNull();
});

test("Retry reads the stored thread first: when the server acted unseen, nothing is sent, and the step is shown", async () => {
  plans = [
    { kind: "actsUnseen", message: PROVIDER_DOWN },
    { kind: "answers", text: ANSWER },
  ];
  const view = open();
  await send(view, "Add the file to the Grist table");
  // This screen saw only the failure, so it offers Retry.
  const retry = await view.findByRole("button", { name: "Retry" });
  expect(view.queryByText("Records card")).toBeNull();

  act(() => retry.click());
  await waitFor(() =>
    expect(view.getByTestId("transcript-stopped").textContent).toBe(
      "The Bot already acted during this turn, and Retry would do it again. What it did is now shown. Write to it to carry on.",
    ),
  );
  await settleReactWork();
  // No second run: it would have cut the stored step from the thread, then done it again.
  expect(runs).toHaveLength(1);
  expect(view.queryByRole("button", { name: "Retry" })).toBeNull();
  // What the server did is on screen now.
  expect(await view.findByText("Records card")).toBeTruthy();
});

test("a Retry the server refuses, the Bot having acted since the stored thread was read, shows the step and offers no Retry (#599)", async () => {
  plans = [{ kind: "fails", message: PROVIDER_DOWN }, { kind: "refusedRedo" }];
  const view = open();
  await send(view, "Add the file to the Grist table");
  const retry = await view.findByRole("button", { name: "Retry" });

  // The stored thread holds the request alone, so the retry leaves; the server refuses it on arrival.
  act(() => retry.click());
  await waitFor(() =>
    expect(view.getByTestId("transcript-stopped").textContent).toBe(
      "The Bot already acted during this turn, and Retry would do it again. What it did is now shown. Write to it to carry on.",
    ),
  );
  await settleReactWork();
  expect(runs).toHaveLength(2);
  expect(view.queryByRole("button", { name: "Retry" })).toBeNull();
  // What the server did is on screen, read back from the stored thread.
  expect(await view.findByText("Records card")).toBeTruthy();
});

test("a Retry the server refuses says so in its words when the stored thread cannot be read, still with no Retry (#599)", async () => {
  plans = [
    { kind: "fails", message: PROVIDER_DOWN },
    { kind: "refusedRedo", unreadable: true },
  ];
  const view = open();
  await send(view, "Add the file to the Grist table");
  const retry = await view.findByRole("button", { name: "Retry" });

  act(() => retry.click());
  await waitFor(() =>
    expect(view.getByTestId("transcript-stopped").textContent).toBe(
      "The Bot already acted during this turn, and running it again would repeat what it did. Write to it to carry on.",
    ),
  );
  await settleReactWork();
  expect(runs).toHaveLength(2);
  expect(view.queryByRole("button", { name: "Retry" })).toBeNull();
});

test("Retry sends nothing when the stored thread cannot be read, and says why", async () => {
  plans = [
    { kind: "fails", message: PROVIDER_DOWN },
    { kind: "answers", text: ANSWER },
  ];
  const view = open();
  await send(view, "Draft the committee note");
  const retry = await view.findByRole("button", { name: "Retry" });
  stored = null;

  act(() => retry.click());
  await waitFor(() =>
    expect(view.getByTestId("transcript-stopped").textContent).toBe(
      "Couldn't check what the Bot already did, and Retry could do it again. Write to it to carry on.",
    ),
  );
  await settleReactWork();
  expect(runs).toHaveLength(1);
  expect(view.queryByRole("button", { name: "Retry" })).toBeNull();
});

test("Retry replaces a half-written answer instead of carrying on after it", async () => {
  plans = [
    { kind: "half", text: "Here is the no", message: PROVIDER_DOWN },
    { kind: "answers", text: ANSWER },
  ];
  const view = open();
  await send(view, "Draft the committee note");
  await view.findByText("Here is the no");
  const retry = await view.findByRole("button", { name: "Retry" });

  act(() => retry.click());
  await view.findByText(ANSWER);
  // Sent from the request, with the half answer left out: the server replaces what followed it.
  expect(runs[1]?.messages.map((message) => message.role)).toEqual(["user"]);
  await waitFor(() => expect(view.queryByText("Here is the no")).toBeNull());
});

test("a Retry that fails again says so again, with Retry still there", async () => {
  plans = [
    { kind: "fails", message: PROVIDER_DOWN },
    { kind: "fails", message: PROVIDER_DOWN },
  ];
  const view = open();
  await send(view, "Draft the committee note");
  act(() => {
    view.getByRole("button", { name: "Retry" }).click();
  });
  await waitFor(() => expect(runs).toHaveLength(2));
  const stopped = await view.findByTestId("transcript-stopped");
  expect(stopped.textContent).toBe(PROVIDER_DOWN);
  expect(await view.findByRole("button", { name: "Retry" })).toBeTruthy();
  expect(requests(runs[1])).toEqual(["Draft the committee note"]);
});

test("Retry is not offered offline, where it would fail at once, and comes back with the network", async () => {
  const retried: string[] = [];
  const view = render(
    <ConversationView
      messages={[{ id: "u1", role: "user", content: "Draft the note" }]}
      onRetry={() => retried.push("u1")}
      onSubmit={() => {}}
      queueWhileBusy
      stopped={PROVIDER_DOWN}
    />,
  );
  expect(view.getByRole("button", { name: "Retry" })).toBeTruthy();
  act(() => network(false));
  expect(view.queryByRole("button", { name: "Retry" })).toBeNull();
  // The reason stays: only the button waits for the network.
  expect(view.getByTestId("transcript-stopped").textContent).toBe(
    PROVIDER_DOWN,
  );
  act(() => network(true));
  act(() => view.getByRole("button", { name: "Retry" }).click());
  expect(retried).toEqual(["u1"]);
});

test("what counts as having acted since the last request: a tool call or its result, after it", () => {
  const request: Message = { id: "u2", role: "user", content: "Second" };
  const call: Message = {
    id: "a2",
    role: "assistant",
    toolCalls: [
      {
        id: "c1",
        type: "function",
        function: { name: "add_records", arguments: "{}" },
      },
    ],
  };
  const result: Message = {
    id: "t1",
    role: "tool",
    toolCallId: "c1",
    content: "{}",
  };
  const half: Message = { id: "a3", role: "assistant", content: "Half" };
  const earlier: Message[] = [
    { id: "u1", role: "user", content: "First" },
    call,
    result,
  ];
  // Steps of an earlier turn do not count: only what follows the last request.
  expect(actedSinceLastRequest([...earlier, request])).toBe(false);
  expect(actedSinceLastRequest([...earlier, request, half])).toBe(false);
  expect(actedSinceLastRequest([...earlier, request, call])).toBe(true);
  expect(actedSinceLastRequest([...earlier, request, call, result])).toBe(true);
  expect(actedSinceLastRequest([])).toBe(false);
});

test("what counts as having acted after a given request, in the stored thread", () => {
  const thread: Message[] = [
    { id: "u1", role: "user", content: "First" },
    {
      id: "a1",
      role: "assistant",
      toolCalls: [
        {
          id: "c1",
          type: "function",
          function: { name: "add_records", arguments: "{}" },
        },
      ],
    },
    { id: "u2", role: "user", content: "Second" },
  ];
  // An earlier turn's step is not after this request.
  expect(actedAfterRequest(thread, "u2")).toBe(false);
  expect(actedAfterRequest(thread, "u1")).toBe(true);
  // A result alone counts: a result can be stored before its call (`repair-history.ts`).
  const alone: Message[] = [
    { id: "u3", role: "user", content: "Third" },
    { id: "t9", role: "tool", toolCallId: "c9", content: "{}" },
  ];
  expect(actedAfterRequest(alone, "u3")).toBe(true);
  expect(actedSinceLastRequest(alone)).toBe(true);
  // Only words after the request: a half-written answer, which Retry replaces.
  const words: Message = {
    id: "a2",
    role: "assistant",
    content: "Here is the no",
  };
  expect(actedAfterRequest([...thread, words], "u2")).toBe(false);
  // A request the stored thread does not hold yet has nothing after it there.
  expect(actedAfterRequest(thread, "u9")).toBe(false);
});

test("what Retry runs again: the thread up to the person's last request", () => {
  const thread: Message[] = [
    { id: "u1", role: "user", content: "First" },
    { id: "a1", role: "assistant", content: "Answer" },
    { id: "u2", role: "user", content: "Second" },
    { id: "a2", role: "assistant", content: "Half" },
  ];
  expect(lastRequestIndex(thread)).toBe(2);
  expect(untilLastRequest(thread)?.map((message) => message.id)).toEqual([
    "u1",
    "a1",
    "u2",
  ]);
  // Nothing after the request: the same array, so there is nothing to cut.
  const ending = thread.slice(0, 3);
  expect(untilLastRequest(ending)).toBe(ending);
  // No request at all: nothing to run again.
  expect(untilLastRequest([thread[1] as Message])).toBeNull();
  expect(lastRequestIndex([])).toBe(-1);
});
