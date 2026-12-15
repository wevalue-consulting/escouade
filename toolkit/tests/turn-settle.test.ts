import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/client";
import { COMPUTER_MAYBE_IN_FLIGHT } from "@openbot/shared/approval-outcomes";
import {
  HeadlessToolSuspension,
  OPENBOT_WAITING_METADATA,
} from "../src/headless-tools";
import { maybeRunAnswerId } from "../src/history-sanitize";
import {
  settle,
  type TurnEvidence,
  TurnTimedOutError,
  turnInput,
  turnMessages,
} from "../src/run-turn";

/**
 * How a headless turn ends, decided without running one.
 *
 * `routine-run-turn.test.ts` drives every exit path through a real runner; this file pins the one
 * decision those paths feed, so a change to the order is a change to a table rather than a reading
 * of the runner's control flow.
 */

const REPLY: Message = {
  id: "assistant_1",
  role: "assistant",
  content: "Three things happened.",
};

function evidence(overrides: Partial<TurnEvidence> = {}): TurnEvidence {
  return {
    stopped: false,
    added: [],
    chunks: [],
    pendingInterrupts: [],
    componentNames: new Set(),
    ...overrides,
  };
}

const waiting = new HeadlessToolSuspension("Waiting for Ada.", {
  kind: "approval",
  requestId: "request_1",
});

const interrupt = (metadata?: Record<string, unknown>) =>
  ({ id: "interrupt_1", ...(metadata ? { metadata } : {}) }) as never;

describe("settle", () => {
  test("#1575 une réponse coupée se termine par la phrase qui le dit, après ce qu'elle a écrit", () => {
    expect(
      settle(evidence({ added: [REPLY], coupee: "La réponse s'arrête ici." })),
    ).toEqual({
      kind: "completed",
      replyText: "Three things happened.\n\nLa réponse s'arrête ici.",
      components: [],
    });
    // Rien d'écrit : rien à rendre, le tour reste vide.
    expect(settle(evidence({ coupee: "La réponse s'arrête ici." }))).toEqual({
      kind: "empty",
    });
  });

  test("a run that answered completes with what it said", () => {
    expect(settle(evidence({ added: [REPLY] }))).toEqual({
      kind: "completed",
      replyText: "Three things happened.",
      components: [],
    });
  });

  test("falls back to the streamed chunks when nothing was added", () => {
    expect(settle(evidence({ chunks: ["One.", "Two."] }))).toEqual({
      kind: "completed",
      replyText: "One.\n\nTwo.",
      components: [],
    });
  });

  test("nothing said and nothing pending is empty", () => {
    expect(settle(evidence())).toEqual({ kind: "empty" });
  });

  /*
   * Each row adds one condition that outranks everything below it, on top of evidence that would
   * otherwise settle as the row below. The order is the contract.
   */
  const failure = new Error("the model refused");
  const lost = new Error("lock lost");
  const backstop = new TurnTimedOutError("could not be stopped");
  const ladder: [string, TurnEvidence, string][] = [
    [
      "the deadline's backstop, already a stop, outranks everything (#603)",
      evidence({
        failed: { error: backstop },
        stoppedBySomebody: true,
        heartbeatError: lost,
        stopped: true,
        waiting,
        added: [REPLY],
      }),
      "failed",
    ],
    [
      "a person's stop outranks a failure, the deadline and a lost lock: it is not retried (#603)",
      evidence({
        stoppedBySomebody: true,
        failed: { error: failure },
        heartbeatError: lost,
        stopped: true,
        waiting,
        added: [REPLY],
      }),
      "stopped",
    ],
    [
      "the deadline outranks a failure the stop caused, and a lost lock (#603)",
      evidence({
        stopped: true,
        failed: { error: failure },
        heartbeatError: lost,
        waiting,
        added: [REPLY],
      }),
      "timedOut",
    ],
    [
      "a failure that escaped the run outranks a lost lock",
      evidence({
        failed: { error: failure },
        heartbeatError: lost,
        waiting,
        added: [REPLY],
      }),
      "failed",
    ],
    [
      "a lost lock outranks a waiting",
      evidence({ heartbeatError: lost, waiting, added: [REPLY] }),
      "lockLost",
    ],
    [
      "an announced waiting outranks a reply",
      evidence({ waiting, added: [REPLY] }),
      "suspended",
    ],
    [
      "a waiting carried on the interrupt outranks a reply",
      evidence({
        added: [REPLY],
        pendingInterrupts: [
          interrupt({ [OPENBOT_WAITING_METADATA]: { kind: "question" } }),
        ],
      }),
      "suspended",
    ],
    [
      "a bare interrupt outranks a reply",
      evidence({ added: [REPLY], pendingInterrupts: [interrupt()] }),
      "interrupted",
    ],
    [
      "a bare interrupt outranks saying nothing",
      evidence({ pendingInterrupts: [interrupt()] }),
      "interrupted",
    ],
  ];
  for (const [name, input, kind] of ladder) {
    test(name, () => {
      expect(settle(input).kind).toBe(kind);
    });
  }

  test("a failure keeps the exact value the run rejected with, even undefined", () => {
    expect(settle(evidence({ failed: { error: undefined } }))).toEqual({
      kind: "failed",
      error: undefined,
    });
  });

  test("the announced waiting wins over the copy carried on the interrupt", () => {
    const outcome = settle(
      evidence({
        waiting,
        pendingInterrupts: [
          interrupt({
            [OPENBOT_WAITING_METADATA]: {
              kind: "question",
              requestId: "other",
            },
          }),
        ],
      }),
    );
    expect(outcome).toEqual({ kind: "suspended", suspension: waiting });
  });

  test("a carried waiting without a kind is not a waiting", () => {
    expect(
      settle(
        evidence({
          pendingInterrupts: [
            interrupt({ [OPENBOT_WAITING_METADATA]: { requestId: "r" } }),
          ],
        }),
      ).kind,
    ).toBe("interrupted");
  });

  test("components are reported only by the names it was given", () => {
    const drew: Message[] = [
      {
        id: "a",
        role: "assistant",
        content: "Here.",
        toolCalls: [
          {
            id: "c1",
            type: "function",
            function: { name: "showBarChart", arguments: '{"title":"Top"}' },
          },
        ],
      },
      { id: "t", role: "tool", toolCallId: "c1", content: "saved" },
    ];
    expect(
      settle(
        evidence({ added: drew, componentNames: new Set(["showBarChart"]) }),
      ),
    ).toEqual({
      kind: "completed",
      replyText: "Here.",
      components: [{ name: "showBarChart", args: { title: "Top" } }],
    });
    expect(settle(evidence({ added: drew }))).toEqual({
      kind: "completed",
      replyText: "Here.",
      components: [],
    });
  });
});

describe("turnMessages", () => {
  const seeded: Message[] = [
    { id: "m1", role: "user", content: "Hello." },
    { id: "m2", role: "assistant", content: "Hello back." },
  ];
  const turn: Message = { id: "now", role: "user", content: "Again." };

  test("a fresh turn is the history plus its own message, and persists only that message", () => {
    const { messages, persistedInputMessages } = turnMessages({
      seeded,
      historicIds: new Set(["m1", "m2"]),
      turn,
    });
    expect(messages.map((message) => message.id)).toEqual(["m1", "m2", "now"]);
    expect(persistedInputMessages.map((message) => message.id)).toEqual([
      "now",
    ]);
  });

  test("a continuation is its snapshot plus the answer, and never the turn message", () => {
    const { messages, persistedInputMessages } = turnMessages({
      seeded,
      historicIds: new Set(["m1"]),
      turn,
      continuation: {
        snapshot: {
          runId: "run",
          threadId: "thread",
          toolCallId: "call_1",
          toolName: "send",
          args: {},
          messages: [
            { id: "m1", role: "user", content: "Send it." },
            {
              id: "a1",
              role: "assistant",
              content: "",
              toolCalls: [
                {
                  id: "call_1",
                  type: "function",
                  function: { name: "send", arguments: "{}" },
                },
              ],
            },
          ],
          state: {},
          context: [],
          forwardedProps: undefined,
        },
        result: { content: "approved" },
        messageId: "answer_1",
      },
    });
    expect(messages.map((message) => message.id)).toEqual([
      "m1",
      "a1",
      "answer_1",
    ]);
    expect(persistedInputMessages.map((message) => message.id)).toEqual([
      "a1",
      "answer_1",
    ]);
  });
});

describe("Escouade (#454) : turnMessages, une action d'ordinateur sans réponse", () => {
  test("dans l'instantané d'une reprise, une action restée sans réponse est « peut-être exécutée »", () => {
    const { messages, persistedInputMessages } = turnMessages({
      seeded: [],
      historicIds: new Set(["m1", "a0", "a1"]),
      turn: { id: "now", role: "user", content: "" },
      continuation: {
        snapshot: {
          runId: "run",
          threadId: "thread",
          toolCallId: "call_1",
          toolName: "send",
          args: {},
          messages: [
            { id: "m1", role: "user", content: "Envoie-le." },
            {
              id: "a0",
              role: "assistant",
              content: "",
              toolCalls: [
                {
                  id: "call_click",
                  type: "function",
                  function: { name: "computer_click", arguments: "{}" },
                },
              ],
            },
            {
              id: "a1",
              role: "assistant",
              content: "",
              toolCalls: [
                {
                  id: "call_1",
                  type: "function",
                  function: { name: "send", arguments: "{}" },
                },
              ],
            },
          ],
          state: {},
          context: [],
          forwardedProps: undefined,
        },
        result: { content: "approved" },
        messageId: "answer_1",
      },
    });
    expect(messages.map((message) => message.id)).toEqual([
      "m1",
      "a0",
      maybeRunAnswerId("call_click"),
      "a1",
      "answer_1",
    ]);
    expect(messages[2]).toMatchObject({
      role: "tool",
      toolCallId: "call_click",
      content: COMPUTER_MAYBE_IN_FLIGHT,
    });
    expect(persistedInputMessages.map((message) => message.id)).toEqual([
      maybeRunAnswerId("call_click"),
      "answer_1",
    ]);
  });
});

describe("turnInput", () => {
  const tools = [
    {
      definition: { name: "offered", description: "", parameters: {} },
      execute: async () => "",
    },
    {
      definition: { name: "refusal_only", description: "", parameters: {} },
      hidden: true,
      execute: async () => "",
    },
  ];

  test("offers only the tools that are not hidden, and resumes nothing on a fresh turn", () => {
    const input = turnInput({
      threadId: "thread",
      runId: "run",
      messages: [],
      state: {},
      tools,
    });
    expect(input.tools.map((tool) => tool.name)).toEqual(["offered"]);
    expect(input.context).toEqual([]);
    expect("resume" in input).toBe(false);
  });
});
