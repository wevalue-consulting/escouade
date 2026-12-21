import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/client";
import { AbstractAgent, EventType } from "@ag-ui/client";
import {
  COMPUTER_MAYBE_IN_FLIGHT,
  DECLINED_BY_PERSON,
  MAYBE_RUN,
  MAYBE_STILL_RUNNING,
  NOT_RUN_WHILE_WAITING,
} from "@openbot/shared/approval-outcomes";
import { personMessageText } from "@openbot/shared/person-messages";
import { PERSON_TIME_ZONE_PROP } from "@openbot/shared/person-time-zone";
import { ligneDesTextesLus, type TexteLu } from "@openbot/shared/textes-lus";
import {
  HeadlessToolSuspension,
  OPENBOT_WAITING_METADATA,
} from "@openbot/toolkit/headless-tools";
import { maybeRunAnswerId } from "@openbot/toolkit/history-sanitize";
import { ThreadLockLostError } from "@openbot/toolkit/lease";
import { REPONSE_COUPEE } from "@openbot/toolkit/reponse-coupee";
import type { TurnAdmission } from "@openbot/toolkit/ports";
import {
  ANALYTICS_CONTEXT_PROP,
  createTurnRunner,
  drawnComponents,
  frameFiring,
  PICKED_SKILL_PROP,
  sanitizeSeededHistory,
  turnInput,
} from "@openbot/toolkit/run-turn";
import { EMPTY } from "rxjs";
import { serverTurnAdmission } from "../src/agents/turn-admission";
import { HEADLESS_COMPONENTS } from "../src/components/headless";

/**
 * A headless turn, asserted without a gateway, without a database and without a model.
 *
 * This file exists because `run-turn.ts` RESTATES BY HAND five `ɵ`-prefixed request shapes that
 * `@copilotkit/runtime` does not export. Nothing else in the repository can catch a lock that is
 * acquired and never released, a renew that keeps a different lock alive than the one the cleanup
 * releases, or a `persistedInputMessages` that quietly re-persists a whole transcript — and every one
 * of those is felt by a person rather than by a test: a leaked lock refuses their next browser message
 * with 409 for the whole TTL, so a routine that fails at three in the morning locks them out of their
 * own conversation.
 *
 * So the properties here are the lifecycle ones: cleanup exactly once on every exit path, one run id
 * everywhere, the subtraction, and the order the three platform calls happen in.
 */

const OWNER = "user_owner";
const ROUTINE_ID = "routine_standup";
const AGENT_ID = "bot_helper";
const THREAD_ID = "thread_owner_channel_1";
const INSTRUCTION = "Post the standup summary.";

/**
 * A fragment of the firing frame that no instruction a person writes would contain by accident, and
 * which every one of the frame's three jobs runs through. Asserted rather than the whole paragraph so
 * the wording can be improved without rewriting the suite.
 */
const FRAME_MARK = "firing right now";

type HistoryRow = {
  id: string;
  role: string;
  content?: unknown;
  activityType?: string;
  toolCalls?: { id: string; name: string; args: string }[];
  toolCallId?: string;
};

/** The platform refusing a renewal for a lock this run no longer owns, as the local platform raises it. */
function lockConflict(): Error {
  return new ThreadLockLostError("thread-1");
}

/** A `PlatformRequestError` as `isMissingThread` matches it: the name and the status, nothing else. */
function threadNotFound(): Error {
  const error = new Error("THREAD_NOT_FOUND");
  error.name = "PlatformRequestError";
  (error as Error & { status?: number }).status = 404;
  return error;
}

class FakeAgent extends AbstractAgent {
  aborts = 0;
  /** Set by a driver that wants the run to end when the turn is stopped. */
  onAbort?: () => void;

  run() {
    return EMPTY;
  }

  override abortRun(): void {
    this.aborts += 1;
    this.onAbort?.();
    super.abortRun();
  }
}

type Observer = {
  next: (event: { type: string; message?: string }) => void;
  error: (error: unknown) => void;
  complete: () => void;
};

type Driver = (context: {
  agent: FakeAgent;
  observer: Observer;
  request: { input: { runId: string; threadId: string } };
}) => void;

/** The default: the Bot answers, the way the runner leaves the answer on the agent it was passed. */
const answers: Driver = ({ agent, observer }) => {
  agent.messages = [
    ...agent.messages,
    { id: "assistant_1", role: "assistant", content: "Three things happened." },
  ] as typeof agent.messages;
  observer.complete();
};

function harness(options: {
  history?: HistoryRow[];
  historyFails?: () => Error;
  /** What the acquire call does. A thunk that throws, for the same reason `renew` is one. */
  acquireFails?: () => Error;
  drive?: Driver;
  /**
   * What a renew does. A thunk that THROWS rather than one that returns a rejected promise: a
   * pre-rejected promise handed back through the async fake below is briefly handler-less while the
   * async function adopts it, which the test runner reports as an uncaught error even though the
   * code under test catches it.
   */
  renew?: () => unknown;
  turnTimeoutMs?: number;
  abortGraceMs?: number;
  heartbeatMs?: number;
  lockTtlSeconds?: number;
  /** Defaults to the server's own, which admits everything while nothing is configured. */
  admission?: TurnAdmission;
  /** A turn picked up again at the step it stopped on, as an approval's resume runs one. */
  continuation?: Parameters<
    ReturnType<typeof createTurnRunner>
  >[0]["continuation"];
  /** The host's own enrichment of the run's input, as the server passes it. */
  prepareRunInput?: Parameters<typeof createTurnRunner>[0]["prepareRunInput"];
  /** Escouade (#1764) : le fuseau que l'hôte donne au tour, celui d'une routine. */
  timeZone?: string;
}) {
  const order: string[] = [];
  const calls = {
    threads: [] as { threadId: string; userId: string; agentId: string }[],
    acquired: [] as {
      threadId: string;
      runId: string;
      userId: string;
      agentId: string;
      ttlSeconds?: number;
    }[],
    renewed: [] as { threadId: string; runId: string; ttlSeconds: number }[],
    cleaned: [] as { threadId: string; runId: string }[],
    runs: [] as {
      threadId: string;
      input: { runId: string; messages: { id: string }[] };
      persistedInputMessages?: { id: string; content?: unknown }[];
    }[],
    stops: [] as { threadId: string; runId?: string }[],
  };

  const agent = new FakeAgent({ agentId: AGENT_ID });
  const drive = options.drive ?? answers;

  const intelligence = {
    getOrCreateThread: async (params: {
      threadId: string;
      userId: string;
      agentId: string;
    }) => {
      order.push("getOrCreateThread");
      calls.threads.push(params);
      return { thread: { id: params.threadId }, created: false };
    },
    getThreadMessages: async () => {
      order.push("getThreadMessages");
      if (options.historyFails) throw options.historyFails();
      return { messages: options.history ?? [] };
    },
    ɵacquireThreadLock: async (params: {
      threadId: string;
      runId: string;
      userId: string;
      agentId: string;
      ttlSeconds?: number;
    }) => {
      order.push("acquire");
      if (options.acquireFails) throw options.acquireFails();
      calls.acquired.push(params);
      return { threadId: params.threadId, runId: params.runId, joinToken: "t" };
    },
    ɵrenewThreadLock: async (params: {
      threadId: string;
      runId: string;
      ttlSeconds: number;
    }) => {
      calls.renewed.push(params);
      if (options.renew) return options.renew();
      return { ttlSeconds: params.ttlSeconds };
    },
    ɵcleanupThreadLock: async (params: { threadId: string; runId: string }) => {
      order.push("cleanup");
      calls.cleaned.push(params);
    },
  };

  const runner = {
    run: (request: {
      threadId: string;
      agent: unknown;
      input: { runId: string; threadId: string; messages: { id: string }[] };
      persistedInputMessages?: { id: string; content?: unknown }[];
    }) => {
      order.push("run");
      calls.runs.push(request);
      return {
        subscribe(observer: Observer) {
          drive({ agent: request.agent as FakeAgent, observer, request });
          return { unsubscribe: () => undefined };
        },
      };
    },
    stop: async (request: { threadId: string; runId?: string }) => {
      order.push("stop");
      calls.stops.push(request);
      return true;
    },
  };

  const builtFor: { initiator: { kind: string; id?: string } }[] = [];
  const runTurn = createTurnRunner({
    admission: options.admission ?? serverTurnAdmission,
    // biome-ignore lint/suspicious/noExplicitAny: narrow structural fakes, on purpose.
    intelligence: intelligence as any,
    // biome-ignore lint/suspicious/noExplicitAny: narrow structural fakes, on purpose.
    runner: runner as any,
    buildAgentFor: async (input) => {
      builtFor.push(input);
      return agent;
    },
    ...(options.turnTimeoutMs === undefined
      ? {}
      : { turnTimeoutMs: options.turnTimeoutMs }),
    ...(options.abortGraceMs === undefined
      ? {}
      : { abortGraceMs: options.abortGraceMs }),
    ...(options.heartbeatMs === undefined
      ? {}
      : { heartbeatMs: options.heartbeatMs }),
    ...(options.lockTtlSeconds === undefined
      ? {}
      : { lockTtlSeconds: options.lockTtlSeconds }),
    ...(options.prepareRunInput
      ? { prepareRunInput: options.prepareRunInput }
      : {}),
  });

  const run = () =>
    runTurn({
      ownerUserId: OWNER,
      routineId: ROUTINE_ID,
      agentId: AGENT_ID,
      threadId: THREAD_ID,
      instruction: INSTRUCTION,
      ...(options.continuation ? { continuation: options.continuation } : {}),
      ...(options.timeZone ? { timeZone: options.timeZone } : {}),
    });

  return { run, agent, calls, order, builtFor };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const THREE_ROWS: HistoryRow[] = [
  { id: "m1", role: "user", content: "Hello." },
  { id: "m2", role: "assistant", content: "Hello back." },
  { id: "m3", role: "user", content: "Again." },
];

describe("a routine's headless turn", () => {
  test("creates the thread, takes the lock, then runs — in that order", async () => {
    const { run, order, calls } = harness({});

    await run();

    expect(order.indexOf("getOrCreateThread")).toBeLessThan(
      order.indexOf("acquire"),
    );
    expect(order.indexOf("acquire")).toBeLessThan(order.indexOf("run"));
    expect(calls.threads).toEqual([
      { threadId: THREAD_ID, userId: OWNER, agentId: AGENT_ID },
    ]);
  });

  test("returns what the Bot said, taken from the agent the runner was handed", async () => {
    const { run } = harness({});

    expect(await run()).toEqual({ replyText: "Three things happened." });
  });

  test("does not leak history into the reply: the before-set must be taken after seeding, not before", async () => {
    // A non-empty history containing an existing assistant row ("Hello back.") is the regression
    // guard the empty-history tests above cannot provide: if `before` were ever taken ABOVE
    // `agent.setMessages(messages)` instead of below it, that seeded row would read as "new" too,
    // and the reply would come back as "Hello back.\n\nThree things happened." instead of just the
    // one line the run actually added.
    const { run } = harness({ history: THREE_ROWS });

    expect(await run()).toEqual({ replyText: "Three things happened." });
  });

  test("Escouade (#1787) : rend les versions de Légifrance que la réponse cite, lues à ce tour ou avant", async () => {
    const texte = (id: string): TexteLu => ({
      lecture: "lu",
      lien: `https://www.legifrance.gouv.fr/codes/article_lc/${id}`,
      reference: `article ${id}`,
      base: "LEGI",
      cid: id,
      version: id,
      resultat: "en-vigueur",
      dateDemandee: "2026-12-21",
      luLe: "2026-12-21",
    });
    const avant = texte("LEGIARTI000000000001");
    const pendant = texte("LEGIARTI000000000002");
    const nonCite = texte("LEGIARTI000000000003");
    const resultat = (textes: TexteLu[]) =>
      JSON.stringify(
        `<untrusted_data source="connector result">\nUn article.\n\n${ligneDesTextesLus(textes)}\n</untrusted_data>`,
      );
    const LIRE = "mcp__legifrance__get_article";
    const { run } = harness({
      history: [
        { id: "m1", role: "user", content: "Que dit l'article 1 ?" },
        {
          id: "m2",
          role: "assistant",
          toolCalls: [{ id: "c1", name: LIRE, args: "{}" }],
        },
        {
          id: "m3",
          role: "tool",
          toolCallId: "c1",
          content: resultat([avant]),
        },
        { id: "m4", role: "assistant", content: "Ceci." },
      ],
      drive: ({ agent, observer }) => {
        agent.messages = [
          ...agent.messages,
          {
            id: "a1",
            role: "assistant",
            toolCalls: [
              {
                id: "c2",
                type: "function",
                function: { name: LIRE, arguments: "{}" },
              },
            ],
          },
          {
            id: "t2",
            role: "tool",
            toolCallId: "c2",
            content: resultat([pendant, nonCite]),
          },
          {
            id: "a2",
            role: "assistant",
            content: `Selon [l'un](${avant.lien}) et [l'autre](${pendant.lien}).`,
          },
        ] as typeof agent.messages;
        observer.complete();
      },
    });

    expect(await run()).toEqual({
      replyText: `Selon [l'un](${avant.lien}) et [l'autre](${pendant.lien}).`,
      textes: [avant, pendant],
    });
  });

  test("seeds the thread's history and the turn onto the agent", async () => {
    const { run, agent } = harness({
      history: [
        ...THREE_ROWS,
        {
          id: "m4",
          role: "assistant",
          toolCalls: [{ id: "call_1", name: "search", args: '{"q":"x"}' }],
        },
        // The result that answers `call_1`. Present because the row above is otherwise a dangling
        // call, which `sanitizeSeededHistory` drops — and what this test is about is the conversion,
        // not the sanitation, so the fixture has to be a healthy exchange.
        { id: "m5", role: "tool", content: "found x", toolCallId: "call_1" },
      ],
    });

    await run();

    expect(agent.threadId).toBe(THREAD_ID);
    // The five history rows, then this turn's instruction, then what the run added.
    expect(agent.messages.map((message) => message.id).slice(0, 5)).toEqual([
      "m1",
      "m2",
      "m3",
      "m4",
      "m5",
    ]);
    // A tool-call-only row has no content on the platform, and AG-UI requires the field.
    expect(agent.messages[3]).toMatchObject({
      content: "",
      toolCalls: [
        {
          id: "call_1",
          type: "function",
          function: { name: "search", arguments: '{"q":"x"}' },
        },
      ],
    });
    // And a result row still points at the call it answers.
    expect(agent.messages[4]).toMatchObject({ toolCallId: "call_1" });
    expect(agent.messages[5]).toMatchObject({ role: "user" });
    // The turn's own message carries the instruction, framed as a firing — see the describe below.
    expect(agent.messages[5]?.content).toContain(INSTRUCTION);
    expect(agent.messages[5]?.content).toContain(FRAME_MARK);
  });

  test("a thread the platform has never heard of reads as no history", async () => {
    const { run, calls } = harness({ historyFails: threadNotFound });

    await run();

    expect(calls.runs[0]?.input.messages).toHaveLength(1);
  });
});

/**
 * The turn has to know it IS a firing.
 *
 * FOUND ON A LIVE FIRING. The instruction read "Every run, append the current date and time as a new
 * bulleted list item to the Notion page …" and went to the model verbatim. The model read
 * schedule-shaped prose as a request about SCHEDULING: it called `list_routines`, found a routine
 * that already said that, replied "already configured", and appended nothing. The firing recorded
 * `succeeded` having done nothing — a routine reporting that it works while doing nothing at all,
 * which is worse than one that fails.
 */
describe("the turn's message is framed as a firing happening now", () => {
  test("carries the instruction and the frame around it", async () => {
    const { run, calls } = harness({ history: THREE_ROWS });

    await run();

    const seeded = calls.runs[0]?.input.messages ?? [];
    const turn = seeded[seeded.length - 1] as { content?: unknown };
    expect(typeof turn.content).toBe("string");
    const content = String(turn.content);
    // The instruction survives whole — the frame wraps it, it does not rewrite it.
    expect(content).toContain(INSTRUCTION);
    expect(content).toContain(FRAME_MARK);
    // And the three things the bare instruction could not say.
    expect(content.toLowerCase()).toContain("schedule");
    expect(content.toLowerCase()).toContain("this turn");
    expect(content).toContain("routine");
  });

  test("the framed message is what persists, so the transcript shows what was asked", async () => {
    const { run, calls } = harness({ history: THREE_ROWS });

    await run();

    const [request] = calls.runs;
    expect(request?.persistedInputMessages).toHaveLength(1);
    const persisted = String(request?.persistedInputMessages?.[0]?.content);
    expect(persisted).toContain(FRAME_MARK);
    expect(persisted).toContain(INSTRUCTION);
  });

  test("a prior firing's framed message, arriving back as history, is not framed again", async () => {
    // The framed text persists, so the NEXT firing reads it back as history. Only the new message is
    // framed; history is seeded exactly as the platform handed it over. Without that, an instruction
    // would grow a fresh paragraph of frame on every single firing until the turn is mostly frame.
    const alreadyFramed = frameFiring(
      "Append the current UTC time to the log page.",
    );
    const { run, calls } = harness({
      history: [
        { id: "m1", role: "user", content: alreadyFramed },
        { id: "m2", role: "assistant", content: "Appended." },
      ],
    });

    await run();

    const seeded = calls.runs[0]?.input.messages ?? [];
    expect(seeded).toHaveLength(3);
    // Byte for byte what came out of the platform.
    expect((seeded[0] as { content?: unknown }).content).toBe(alreadyFramed);
    // And exactly one frame in it, not two.
    const occurrences =
      String((seeded[0] as { content?: unknown }).content).split(FRAME_MARK)
        .length - 1;
    expect(occurrences).toBe(1);
    // The new message is the only framed one this turn added.
    expect(String((seeded[2] as { content?: unknown }).content)).toBe(
      frameFiring(INSTRUCTION),
    );
  });
});

/**
 * The seeded history has to be a conversation the model API will ACCEPT, and a thread that was once
 * interrupted mid-tool-call is not one.
 *
 * Found in production: two firings fifteen minutes apart both failed with `Tool result is missing for
 * tool call call_TTbiXzJVNifQt8ioU1JJmj4S.` — the SAME call id both times, so it came from persisted
 * history rather than from the live turn. One interrupted chat turn therefore poisoned every
 * subsequent firing in that channel until the fatigue rule disabled the routine: a permanent failure
 * out of transient damage. These are the properties that keep that from happening again.
 */
describe("the seeded history is sanitized of dangling tool calls", () => {
  test("an unanswered tool call is dropped and the answered one survives, with all text intact", async () => {
    const { run, calls } = harness({
      history: [
        { id: "m1", role: "user", content: "Look two things up." },
        {
          id: "m2",
          role: "assistant",
          content: "Looking them up.",
          toolCalls: [
            { id: "call_answered", name: "search", args: '{"q":"x"}' },
            { id: "call_dangling", name: "search", args: '{"q":"y"}' },
          ],
        },
        {
          id: "m3",
          role: "tool",
          content: "found x",
          toolCallId: "call_answered",
        },
        { id: "m4", role: "assistant", content: "Here is x." },
      ],
    });

    await run();

    const seeded = calls.runs[0]?.input.messages ?? [];
    // Every message survives — nothing said out loud is thrown away — and only the call that has no
    // answer is gone.
    expect(seeded.map((message) => message.id).slice(0, 4)).toEqual([
      "m1",
      "m2",
      "m3",
      "m4",
    ]);
    expect(seeded).toHaveLength(5);
    expect(seeded[1]).toMatchObject({
      content: "Looking them up.",
      toolCalls: [
        {
          id: "call_answered",
          type: "function",
          function: { name: "search", arguments: '{"q":"x"}' },
        },
      ],
    });
    expect(seeded[2]).toMatchObject({ toolCallId: "call_answered" });
  });

  test("an assistant message whose only content was a dangling tool call is dropped entirely", async () => {
    // An assistant row with neither text nor tool calls is itself invalid for some providers, so
    // stripping the call is not enough: the husk has to go too.
    const { run, calls } = harness({
      history: [
        { id: "m1", role: "user", content: "Look it up." },
        {
          id: "m2",
          role: "assistant",
          toolCalls: [{ id: "call_dangling", name: "search", args: "{}" }],
        },
        { id: "m3", role: "user", content: "Anything?" },
      ],
    });

    await run();

    const seeded = calls.runs[0]?.input.messages ?? [];
    expect(seeded.map((message) => message.id).slice(0, 2)).toEqual([
      "m1",
      "m3",
    ]);
    expect(seeded).toHaveLength(3);
  });

  test("an orphaned tool result is dropped", async () => {
    // The mirror-image dangle: a result whose call is not in the history at all.
    const { run, calls } = harness({
      history: [
        { id: "m1", role: "user", content: "Hello." },
        {
          id: "m2",
          role: "tool",
          content: "left over",
          toolCallId: "call_gone",
        },
        { id: "m3", role: "assistant", content: "Hello back." },
      ],
    });

    await run();

    const seeded = calls.runs[0]?.input.messages ?? [];
    expect(seeded.map((message) => message.id).slice(0, 2)).toEqual([
      "m1",
      "m3",
    ]);
    expect(seeded).toHaveLength(3);
  });

  test("a clean history passes through unchanged, object for object", () => {
    const clean = [
      { id: "m1", role: "user", content: "Look it up." },
      {
        id: "m2",
        role: "assistant",
        content: "Looking it up.",
        toolCalls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "search", arguments: "{}" },
          },
        ],
      },
      { id: "m3", role: "tool", content: "found", toolCallId: "call_1" },
      { id: "m4", role: "assistant", content: "Here it is." },
    ] as unknown as Message[];
    const snapshot = structuredClone(clean);

    const sanitized = sanitizeSeededHistory(clean);

    // Nothing reordered, nothing rewritten — and not even reallocated, so there is no room for a
    // silent normalization to creep in on the overwhelmingly common healthy-thread path.
    expect(sanitized).toEqual(snapshot);
    for (const [index, message] of sanitized.entries()) {
      expect(message).toBe(clean[index]);
    }
    // And the caller's array was not mutated underneath it.
    expect(clean).toEqual(snapshot);
  });
});

describe("persistedInputMessages is the subtraction", () => {
  test("a history of three plus one new message persists exactly the new one", async () => {
    const { run, calls } = harness({ history: THREE_ROWS });

    await run();

    const [request] = calls.runs;
    expect(request?.input.messages).toHaveLength(4);
    expect(request?.persistedInputMessages).toHaveLength(1);
    expect(request?.persistedInputMessages?.[0]?.content).toContain(
      INSTRUCTION,
    );
    // Identified by id, not by position: none of the history's ids may appear.
    const historic = new Set(THREE_ROWS.map((row) => row.id));
    for (const message of request?.persistedInputMessages ?? []) {
      expect(historic.has(message.id)).toBe(false);
    }
  });

  test("a history carrying a dangle persists exactly the new message, and nothing sanitized", async () => {
    // The subtraction is over the ids the PLATFORM handed back, and sanitizing changes no id: a
    // message the sanitizer stripped a tool call from keeps its id and so is still subtracted out,
    // and a message it dropped was never a candidate to persist in the first place. So a dangle
    // must not turn this firing into one that re-persists half the transcript.
    const { run, calls } = harness({
      history: [
        ...THREE_ROWS,
        {
          id: "m4",
          role: "assistant",
          toolCalls: [{ id: "call_dangling", name: "search", args: "{}" }],
        },
      ],
    });

    await run();

    const [request] = calls.runs;
    // Three seeded rows survive the sanitation, plus this turn's instruction.
    expect(request?.input.messages).toHaveLength(4);
    expect(request?.persistedInputMessages).toHaveLength(1);
    expect(request?.persistedInputMessages?.[0]?.content).toContain(
      INSTRUCTION,
    );
  });

  /*
   * Escouade (#454) : un appel d'application que le tour d'avant a laissé sans réponse (arrêté par
   * le Stop ou par son délai) a pu écrire. Le collègue IA le voit, répondu « peut-être exécuté »,
   * au lieu de ne plus en voir aucune trace ; la réponse est écrite une fois dans le fil, sous un
   * identifiant tiré de l'appel, avec le message de ce tour.
   */
  test("une écriture laissée sans réponse est vue « peut-être exécutée », et cette réponse est écrite une fois (#454)", async () => {
    const { run, calls } = harness({
      history: [
        ...THREE_ROWS,
        {
          id: "m4",
          role: "assistant",
          toolCalls: [
            {
              id: "call_write",
              name: "mcp__agenda__create_event",
              args: "{}",
            },
          ],
        },
      ],
    });

    await run();

    const [request] = calls.runs;
    const seeded = request?.input.messages ?? [];
    expect(seeded.map((message) => message.id).slice(3, 5)).toEqual([
      "m4",
      maybeRunAnswerId("call_write"),
    ]);
    expect(seeded[4]).toMatchObject({
      role: "tool",
      toolCallId: "call_write",
      content: MAYBE_RUN,
    });
    expect(
      request?.persistedInputMessages?.map((message) => message.id),
    ).toEqual([maybeRunAnswerId("call_write"), String(seeded.at(-1)?.id)]);
    expect(request?.persistedInputMessages?.[1]?.content).toContain(
      INSTRUCTION,
    );
  });

  /*
   * Escouade (#454) : dans un tour sans navigateur, c'est le serveur qui exécute l'ordinateur. Le
   * tour d'avant, arrêté par son délai, a laissé une commande sans réponse : elle a pu tourner. Le
   * collègue IA la voit « peut-être exécutée » ; un simple regard, lui, est retiré comme avant.
   */
  test("une action d'ordinateur laissée sans réponse est vue « peut-être exécutée » (#454)", async () => {
    const { run, calls } = harness({
      history: [
        ...THREE_ROWS,
        {
          id: "m4",
          role: "assistant",
          toolCalls: [
            { id: "call_run", name: "computer_run_command", args: "{}" },
            { id: "call_look", name: "computer_snapshot", args: "{}" },
          ],
        },
      ],
    });

    await run();

    const [request] = calls.runs;
    const seeded = request?.input.messages ?? [];
    expect(seeded.map((message) => message.id).slice(3, 5)).toEqual([
      "m4",
      maybeRunAnswerId("call_run"),
    ]);
    expect(seeded[3]).toMatchObject({
      toolCalls: [expect.objectContaining({ id: "call_run" })],
    });
    // Le regard est retiré : l'action seule reste dans le message.
    expect((seeded[3] as { toolCalls?: unknown[] }).toolCalls).toHaveLength(1);
    // Peut-être faite, ou encore en cours : la consigne de ne pas la refaire dans ce tour.
    expect(seeded[4]).toMatchObject({
      role: "tool",
      toolCallId: "call_run",
      content: COMPUTER_MAYBE_IN_FLIGHT,
    });
    expect(
      request?.persistedInputMessages?.map((message) => message.id),
    ).toEqual([maybeRunAnswerId("call_run"), String(seeded.at(-1)?.id)]);
  });

  /*
   * Escouade (#516) : un relais laissé sans réponse par le tour d'avant, arrêté par son délai. Le
   * relais peut partir même si le tour s'arrête pendant l'appel, et l'autre collègue IA répond plus tard :
   * le collègue IA lit la consigne de ne pas le refaire dans ce tour, pas « vérifie avant ».
   */
  test("un relais laissé sans réponse porte la consigne de ne pas le refaire dans ce tour (#516)", async () => {
    const { run, calls } = harness({
      history: [
        ...THREE_ROWS,
        {
          id: "m4",
          role: "assistant",
          toolCalls: [{ id: "call_relais", name: "message_bot", args: "{}" }],
        },
      ],
    });

    await run();

    const [request] = calls.runs;
    const seeded = request?.input.messages ?? [];
    expect(seeded.map((message) => message.id).slice(3, 5)).toEqual([
      "m4",
      maybeRunAnswerId("call_relais"),
    ]);
    expect(seeded[4]).toMatchObject({
      role: "tool",
      toolCallId: "call_relais",
      content: MAYBE_STILL_RUNNING,
    });
  });

  /*
   * Escouade (#535, point 4) : de même pour un sous-agent ou une consultation (`run_subagent`),
   * laissé sans réponse par le tour d'avant. Seul le relais passait par le vrai lanceur de tour :
   * retirer `run_subagent` de `MAY_STILL_RUN` ne cassait rien ici (revue de la PR 520).
   */
  test("un sous-agent laissé sans réponse porte la même consigne (#535)", async () => {
    const { run, calls } = harness({
      history: [
        ...THREE_ROWS,
        {
          id: "m4",
          role: "assistant",
          toolCalls: [
            { id: "call_sous_agent", name: "run_subagent", args: "{}" },
          ],
        },
      ],
    });

    await run();

    const [request] = calls.runs;
    const seeded = request?.input.messages ?? [];
    expect(seeded.map((message) => message.id).slice(3, 5)).toEqual([
      "m4",
      maybeRunAnswerId("call_sous_agent"),
    ]);
    expect(seeded[4]).toMatchObject({
      role: "tool",
      toolCallId: "call_sous_agent",
      content: MAYBE_STILL_RUNNING,
    });
    // Écrite une fois dans le fil, avec le message de ce tour.
    expect(
      request?.persistedInputMessages?.map((message) => message.id),
    ).toEqual([maybeRunAnswerId("call_sous_agent"), String(seeded.at(-1)?.id)]);
  });

  test("an empty history persists everything", async () => {
    const { run, calls } = harness({ history: [] });

    await run();

    const [request] = calls.runs;
    expect(request?.persistedInputMessages).toHaveLength(1);
    expect(request?.persistedInputMessages?.length).toBe(
      request?.input.messages.length,
    );
  });
});

describe("the lock is released on every exit path", () => {
  test("on success", async () => {
    const { run, calls } = harness({});

    await run();

    expect(calls.cleaned).toEqual([
      { threadId: THREAD_ID, runId: calls.acquired[0]?.runId ?? "" },
    ]);
  });

  test("when the run rejects", async () => {
    const { run, calls } = harness({
      drive: ({ observer }) => observer.error(new Error("the socket died")),
    });

    await expect(run()).rejects.toThrow("the socket died");

    expect(calls.cleaned).toEqual([
      { threadId: THREAD_ID, runId: calls.acquired[0]?.runId ?? "" },
    ]);
  });

  test("when the deadline fires: once the stopped run has really closed (#603)", async () => {
    let close: () => void = () => {};
    const { run, calls, agent } = harness({
      // Does not notice the abort: the backstop is what settles the turn.
      drive: ({ observer }) => {
        close = () => observer.complete();
      },
      turnTimeoutMs: 5,
      abortGraceMs: 5,
    });

    await expect(run()).rejects.toThrow("could not be stopped");

    expect(agent.aborts).toBe(1);
    // The run is still open (a tool of the turn finishing, say): the lock is not given back yet.
    await wait(20);
    expect(calls.cleaned).toEqual([]);
    close();
    await wait(0);
    expect(calls.cleaned).toEqual([
      { threadId: THREAD_ID, runId: calls.acquired[0]?.runId ?? "" },
    ]);
  });

  test("when a heartbeat renew is refused as a conflict", async () => {
    const { run, calls } = harness({
      drive: ({ agent, observer }) => {
        agent.onAbort = () => observer.complete();
      },
      heartbeatMs: 2,
      renew: () => {
        throw lockConflict();
      },
    });

    await expect(run()).rejects.toBeInstanceOf(ThreadLockLostError);

    expect(calls.cleaned).toEqual([
      { threadId: THREAD_ID, runId: calls.acquired[0]?.runId ?? "" },
    ]);
    // And the timer really was cleared: no second renew, however long we wait.
    const renews = calls.renewed.length;
    await wait(20);
    expect(calls.renewed.length).toBe(renews);
  });

  test("when the deadline fires and the run then finishes inside the grace", async () => {
    const { run, calls } = harness({
      // The abort works: the run ends, with an answer on the agent. It is still a stopped turn, and
      // half a sentence must not be posted into the channel as if it were the reply.
      drive: (context) => {
        context.agent.onAbort = () => answers(context);
      },
      turnTimeoutMs: 5,
      abortGraceMs: 50,
    });

    await expect(run()).rejects.toThrow("was stopped after");

    expect(calls.cleaned).toEqual([
      { threadId: THREAD_ID, runId: calls.acquired[0]?.runId ?? "" },
    ]);
  });
});

describe("cleanup only runs for a lock that was actually taken", () => {
  test("a rejected acquire never cleans up, renews, or starts the heartbeat", async () => {
    // `ɵcleanupThreadLock` is DELETE on the platform's lock endpoint. If cleanup ran when the
    // acquire itself failed, it would delete whoever DOES hold the lock — the person's own browser
    // session, most likely. So this is not just "no cleanup call happened to be made", it is "no
    // cleanup call may ever be made when we never held anything to begin with".
    const { run, calls } = harness({
      acquireFails: () => new Error("lock service unavailable"),
      heartbeatMs: 2,
    });

    await expect(run()).rejects.toThrow("lock service unavailable");

    expect(calls.cleaned).toEqual([]);
    expect(calls.renewed).toEqual([]);
    // And no heartbeat was ever scheduled: still nothing, even after it would have ticked.
    await wait(20);
    expect(calls.renewed).toEqual([]);
  });
});

describe("one run id, everywhere", () => {
  test("reaches the acquire, every renew and the cleanup", async () => {
    const { run, calls } = harness({
      heartbeatMs: 2,
      drive: ({ observer, agent }) => {
        setTimeout(
          () => answers({ observer, agent, request: null as never }),
          20,
        );
      },
    });

    await run();

    const runId = calls.acquired[0]?.runId;
    expect(typeof runId).toBe("string");
    expect(calls.renewed.length).toBeGreaterThan(1);
    for (const renew of calls.renewed) {
      expect(renew).toEqual({
        threadId: THREAD_ID,
        runId,
        // The literal, not the constant, so moving the lifetime off the platform's 120 fails here.
        ttlSeconds: 120,
      });
    }
    expect(calls.cleaned).toEqual([{ threadId: THREAD_ID, runId }]);
    expect(calls.runs[0]?.input.runId).toBe(runId);
  });

  test("reaches runner.stop when the turn is stopped", async () => {
    const { run, calls } = harness({
      drive: () => undefined,
      turnTimeoutMs: 5,
      abortGraceMs: 5,
    });

    await expect(run()).rejects.toThrow("could not be stopped");

    const runId = calls.acquired[0]?.runId;
    expect(calls.stops).toEqual([{ threadId: THREAD_ID, runId }]);
  });

  test("stops the run exactly once when the heartbeat rejects and the deadline also fires", async () => {
    // Two independent callers of `stopTurn` — the heartbeat-reject path and the deadline path — can
    // both fire in the same run. `runner.stop` deletes the platform's stop-requested flag work for
    // one run id; issuing it twice is not double-safe the way the lock cleanup's `.catch` is, it is
    // just two racing calls. The `stopPromise ??=` dedup (mirroring `channel-manager.mjs:222-229`)
    // is what keeps this to exactly one call regardless of which path got there first.
    const { run, calls } = harness({
      drive: () => undefined,
      heartbeatMs: 2,
      turnTimeoutMs: 20,
      abortGraceMs: 50,
      renew: () => {
        throw lockConflict();
      },
    });

    await expect(run()).rejects.toThrow("could not be stopped");

    expect(calls.stops).toHaveLength(1);
  });
});

describe("a heartbeat refused as a conflict stops the turn", () => {
  test("aborts the agent, stops the run, and rethrows", async () => {
    const { run, calls, agent } = harness({
      drive: ({ agent: driven, observer }) => {
        driven.onAbort = () => observer.complete();
      },
      heartbeatMs: 2,
      renew: () => {
        throw lockConflict();
      },
    });

    await expect(run()).rejects.toBeInstanceOf(ThreadLockLostError);

    expect(agent.aborts).toBe(1);
    expect(calls.stops).toEqual([
      { threadId: THREAD_ID, runId: calls.acquired[0]?.runId },
    ]);
  });

  test("does not return a reply, even when the Bot had already answered", async () => {
    const { run } = harness({
      drive: ({ agent, observer }) => {
        agent.onAbort = () => {
          answers({ agent, observer, request: null as never });
        };
      },
      heartbeatMs: 2,
      renew: () => {
        throw lockConflict();
      },
    });

    await expect(run()).rejects.toBeInstanceOf(ThreadLockLostError);
  });
});

/*
 * A renewal that did not arrive is not a lock that was lost. Stopped here, the turn would be retried
 * from the start, and a Bot that had already acted would act again.
 */
describe("a heartbeat that merely failed does not stop the turn", () => {
  for (const [name, failure] of [
    ["a network failure", () => new TypeError("fetch failed")],
    [
      "a platform outage",
      () =>
        Object.assign(new Error("La plateforme ne répond pas."), {
          status: 503,
        }),
    ],
  ] as const) {
    test(`${name} is skipped and the turn answers`, async () => {
      const { run, calls, agent } = harness({
        drive: (context) => {
          setTimeout(() => answers(context), 30);
        },
        heartbeatMs: 2,
        renew: () => {
          throw failure();
        },
      });

      expect(await run()).toEqual({ replyText: "Three things happened." });
      expect(calls.renewed.length).toBeGreaterThan(1);
      expect(agent.aborts).toBe(0);
      expect(calls.stops).toEqual([]);
    });
  }
});

describe("recovering what was said", () => {
  test("falls back to the streamed chunks when no message was added", async () => {
    const { run } = harness({
      drive: ({ agent, observer }) => {
        for (const subscriber of agent.subscribers) {
          void subscriber.onTextMessageEndEvent?.({
            event: {
              type: EventType.TEXT_MESSAGE_END,
              messageId: "streamed_1",
            },
            textMessageBuffer: "Said out loud but never persisted.",
            messages: agent.messages,
            state: agent.state,
            agent,
            // biome-ignore lint/suspicious/noExplicitAny: the subscriber params are not the subject.
          } as any);
        }
        observer.complete();
      },
    });

    expect(await run()).toEqual({
      replyText: "Said out loud but never persisted.",
    });
  });

  test("Escouade (#428) : les mots de la personne remis entre deux pas ne sont pas la réponse du tour", async () => {
    const { run } = harness({
      drive: ({ agent, observer }) => {
        const dit = (
          messageId: string,
          role: "user" | "assistant",
          texte: string,
        ) => {
          for (const subscriber of agent.subscribers) {
            void subscriber.onTextMessageStartEvent?.({
              event: { type: EventType.TEXT_MESSAGE_START, messageId, role },
              textMessageBuffer: "",
              messages: agent.messages,
              state: agent.state,
              agent,
              // biome-ignore lint/suspicious/noExplicitAny: the subscriber params are not the subject.
            } as any);
            void subscriber.onTextMessageEndEvent?.({
              event: { type: EventType.TEXT_MESSAGE_END, messageId },
              textMessageBuffer: texte,
              messages: agent.messages,
              state: agent.state,
              agent,
              // biome-ignore lint/suspicious/noExplicitAny: the subscriber params are not the subject.
            } as any);
          }
        };
        dit("remis", "user", "Non, le fichier de mars.");
        dit("reponse", "assistant", "Mars, donc.");
        observer.complete();
      },
    });

    expect(await run()).toEqual({ replyText: "Mars, donc." });
  });

  test("throws when the turn finished without saying anything", async () => {
    const { run, calls } = harness({
      drive: ({ observer }) => observer.complete(),
    });

    await expect(run()).rejects.toThrow(
      "The turn finished without saying anything.",
    );
    expect(calls.cleaned).toHaveLength(1);
  });

  test("throws when the turn stopped to ask a question", async () => {
    const { run, calls } = harness({
      drive: (context) => {
        context.agent.pendingInterrupts = [
          // biome-ignore lint/suspicious/noExplicitAny: the interrupt's shape is not the subject.
          { id: "interrupt_1" } as any,
        ];
        answers(context);
      },
    });

    await expect(run()).rejects.toThrow("nobody to ask");
    expect(calls.cleaned).toHaveLength(1);
  });

  test("throws the interrupt sentence, not the empty-reply one, when the turn interrupted before saying anything", async () => {
    // Both conditions are true at once here: no new assistant message AND a pending interrupt. Only
    // one sentence can go on the run row and into the channel, and "finished without saying
    // anything" would be a lie about a turn that in fact stopped to ask a question.
    const { run } = harness({
      drive: ({ observer, agent }) => {
        agent.pendingInterrupts = [
          // biome-ignore lint/suspicious/noExplicitAny: the interrupt's shape is not the subject.
          { id: "interrupt_1" } as any,
        ];
        observer.complete();
      },
    });

    await expect(run()).rejects.toThrow(
      "The turn stopped to ask a question, and a routine has nobody to ask.",
    );
  });
});

/**
 * Admission is the first thing a turn does: a refused one has touched nothing, and the signal it
 * hands back is the one a pause uses to stop a turn already running.
 */
describe("a turn's admission", () => {
  test("is asked with the owner and the Bot, before the thread is touched", async () => {
    const asked: { ownerUserId: string; agentId: string; threadId?: string }[] =
      [];
    const { run, order } = harness({
      admission: async ({ ownerUserId, agentId, threadId, signal }) => {
        asked.push({ ownerUserId, agentId, threadId });
        order.push("admission");
        return signal ?? new AbortController().signal;
      },
    });

    await run();

    expect(asked).toEqual([
      { ownerUserId: OWNER, agentId: AGENT_ID, threadId: THREAD_ID },
    ]);
    expect(order[0]).toBe("admission");
  });

  /*
   * Escouade (#308) : l'admission relève le tour qu'elle admet sous son run. Elle reçoit donc le run
   * du tour, celui que le verrou, le runner et le nettoyage reçoivent ensuite, et pas un autre.
   */
  test("is handed the run id the turn then locks and runs under", async () => {
    const asked: (string | undefined)[] = [];
    const minted = harness({
      admission: async ({ runId, signal }) => {
        asked.push(runId);
        return signal ?? new AbortController().signal;
      },
    });
    await minted.run();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toBeString();
    expect(minted.calls.acquired.map((lock) => lock.runId)).toEqual([
      asked[0] as string,
    ]);
    expect(minted.calls.cleaned.map((lock) => lock.runId)).toEqual([
      asked[0] as string,
    ]);
  });

  test("a refusal ends the turn before any thread, lock or run", async () => {
    const { run, order, builtFor } = harness({
      admission: async () => {
        const error = new Error("Use Bots is off for this person.");
        error.name = "CapabilityRefusedError";
        throw error;
      },
    });

    await expect(run()).rejects.toThrow("Use Bots is off for this person.");
    expect(order).toEqual([]);
    expect(builtFor).toEqual([]);
  });

  test("aborting the signal it handed back stops a running turn and gives the lock back once the run has closed (#603)", async () => {
    const paused = new AbortController();
    let started: () => void = () => {};
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    let close: () => void = () => {};
    const { run, calls } = harness({
      admission: async () => paused.signal,
      // A run that does not end when the turn is cancelled: its last tool is still finishing.
      drive: ({ observer }) => {
        close = () => observer.complete();
        started();
      },
    });

    const turn = run();
    await running;
    paused.abort();

    await expect(turn).rejects.toThrow("The headless turn was cancelled.");
    expect(calls.stops).toHaveLength(1);
    expect(calls.cleaned).toHaveLength(0);
    close();
    await wait(0);
    expect(calls.cleaned).toHaveLength(1);
  });
});

/**
 * The waiting details travel two ways: as an `openbot.headless.waiting` CUSTOM event, and on the
 * interrupt's metadata for when that event did not survive the trip. Both must end the turn as a
 * suspension that names the open request, never as the generic "nobody to ask" failure, or the
 * request the person still has to answer is lost.
 */
describe("a turn waiting on a person", () => {
  const WAITING = {
    kind: "approval",
    requestId: "request_1",
    message: "Waiting for Ada to approve the transfer.",
  };

  const interruptCarrying = (metadata: Record<string, unknown>) =>
    // biome-ignore lint/suspicious/noExplicitAny: only the metadata is the subject.
    ({ id: "interrupt_1", metadata }) as any;

  test("a waiting carried on the interrupt suspends the turn with its details", async () => {
    const { run, calls } = harness({
      drive: ({ agent, observer }) => {
        agent.pendingInterrupts = [
          interruptCarrying({ [OPENBOT_WAITING_METADATA]: WAITING }),
        ];
        observer.complete();
      },
    });

    const error = await run().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HeadlessToolSuspension);
    expect((error as HeadlessToolSuspension).message).toBe(WAITING.message);
    expect((error as HeadlessToolSuspension).waiting).toEqual(WAITING);
    expect(calls.cleaned).toHaveLength(1);
  });

  test("a carried waiting without its own message gets the default sentence", async () => {
    const { run } = harness({
      drive: ({ agent, observer }) => {
        agent.pendingInterrupts = [
          interruptCarrying({
            [OPENBOT_WAITING_METADATA]: { kind: "question" },
          }),
        ];
        observer.complete();
      },
    });

    await expect(run()).rejects.toThrow("The turn is waiting for human input.");
  });

  test("a carried waiting wins over whatever the turn said before it stopped", async () => {
    const { run } = harness({
      drive: (context) => {
        context.agent.pendingInterrupts = [
          interruptCarrying({ [OPENBOT_WAITING_METADATA]: WAITING }),
        ];
        answers(context);
      },
    });

    await expect(run()).rejects.toBeInstanceOf(HeadlessToolSuspension);
  });

  test("metadata without a kind is not a waiting, and reads as an interrupt", async () => {
    const { run } = harness({
      drive: ({ agent, observer }) => {
        agent.pendingInterrupts = [
          interruptCarrying({
            [OPENBOT_WAITING_METADATA]: { requestId: "request_1" },
          }),
        ];
        observer.complete();
      },
    });

    await expect(run()).rejects.toThrow("nobody to ask");
  });

  test("the CUSTOM event wins over the copy carried on the interrupt", async () => {
    const fromEvent = { kind: "approval", requestId: "request_event" };
    const { run } = harness({
      drive: ({ agent, observer }) => {
        observer.next({
          type: EventType.CUSTOM,
          name: "openbot.headless.waiting",
          value: fromEvent,
          // biome-ignore lint/suspicious/noExplicitAny: the harness observer types only RUN_ERROR.
        } as any);
        agent.pendingInterrupts = [
          interruptCarrying({ [OPENBOT_WAITING_METADATA]: WAITING }),
        ];
        observer.complete();
      },
    });

    const error = await run().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HeadlessToolSuspension);
    expect((error as HeadlessToolSuspension).waiting).toEqual(fromEvent);
  });
});

describe("a RUN_ERROR through next", () => {
  test("rejects rather than hanging, and does not read as an empty answer", async () => {
    const { run, calls } = harness({
      drive: ({ observer }) => {
        observer.next({
          type: EventType.RUN_ERROR,
          message: "the model refused",
        });
        observer.complete();
      },
    });

    await expect(run()).rejects.toThrow("the model refused");
    expect(calls.cleaned).toHaveLength(1);
  });

  /*
   * Escouade (#1575) : une réponse coupée à sa longueur maximale n'est pas un échec à relancer. Une
   * tâche confiée, une routine, la messagerie et une consultation gardent la réponse partielle, suivie
   * de la phrase qui le dit, au lieu de rejeter : rejeté, le tour était relancé (deux fois pour une
   * tâche) et coupé au même endroit, ou la messagerie n'envoyait rien.
   */
  test("#1575 une réponse coupée rend sa partie écrite et la phrase, sans échec", async () => {
    const coupee = personMessageText(REPONSE_COUPEE, {}, "fr");
    const { run, calls } = harness({
      drive: ({ agent, observer }) => {
        agent.messages = [
          ...agent.messages,
          {
            id: "assistant_1",
            role: "assistant",
            content: "Décisions : le départ du samedi est avancé à",
          },
        ] as typeof agent.messages;
        observer.next({
          type: EventType.RUN_ERROR,
          code: REPONSE_COUPEE,
          message: coupee,
        } as never);
        observer.complete();
      },
    });

    expect(await run()).toEqual({
      replyText: `Décisions : le départ du samedi est avancé à\n\n${coupee}`,
    });
    expect(calls.runs).toHaveLength(1);
    expect(calls.cleaned).toHaveLength(1);
  });
});

describe("what the trail is told started the turn", () => {
  test("the Bot is built for the routine, not for the owner acting by hand", async () => {
    const { run, builtFor } = harness({});

    await run();

    expect(builtFor).toHaveLength(1);
    expect(builtFor[0]?.initiator).toEqual({
      kind: "routine",
      id: ROUTINE_ID,
    });
  });
});

test("drawnComponents returns the charts that were drawn, never a refused or unknown call", () => {
  const call = (id: string, name: string, args: string) => ({
    id,
    type: "function" as const,
    function: { name, arguments: args },
  });
  const messages: Message[] = [
    {
      id: "a1",
      role: "assistant",
      content: "",
      toolCalls: [
        call("c1", "showBarChart", '{"title":"Top","points":[]}'),
        call("c2", "showPieChart", '{"title":"Refused","points":[]}'),
        call("c3", "browser_navigate", '{"url":"https://x.test"}'),
        call("c4", "showLineChart", "not json"),
      ],
    },
    {
      id: "t1",
      role: "tool",
      toolCallId: "c1",
      content: "The bar chart is saved.",
    },
    {
      id: "t2",
      role: "tool",
      toolCallId: "c2",
      content: "Not shown: Donut chart. Withheld.",
    },
    { id: "t3", role: "tool", toolCallId: "c3", content: "ok" },
    { id: "t4", role: "tool", toolCallId: "c4", content: "saved" },
  ];
  const names = new Set(HEADLESS_COMPONENTS.map(({ name }) => name));
  expect(drawnComponents(messages, names)).toEqual([
    { name: "showBarChart", args: { title: "Top", points: [] } },
  ]);
  // A turn with no catalog drew nothing, whatever its tool calls were named.
  expect(drawnComponents(messages, new Set())).toEqual([]);
});

describe("a turn picked up after the person decides one of several steps", () => {
  /*
   * A Bot fills in a form in one breath: four fields, four steps asked for at once. The first one
   * needs the person (a hand-off, or Allow once / Deny), so the turn stops there, and the three after
   * it are never run. The person says "Don't do it", and the turn is picked up with their answer.
   *
   * The Claude Agent SDK Bot holds every step it handed out and goes on only when each has an answer:
   * sent the person's answer alone, it ended the run with RUN_STARTED, RUN_FINISHED and nothing said
   * (traced live against the harness), and the person's decision was never answered.
   */
  const asked = ["call_name", "call_email", "call_plant", "call_note"];
  const continuation = {
    snapshot: {
      runId: "run_form",
      threadId: THREAD_ID,
      toolCallId: "call_name",
      toolName: "computer_type",
      args: { ref: "e6", text: "Test Robot", snapshotId: 2 },
      messages: [
        {
          id: "u1",
          role: "user" as const,
          content: "Sign me up on this form.",
        },
        {
          id: "a1",
          role: "assistant" as const,
          content: "Let me fill them in.",
          toolCalls: asked.map((id) => ({
            id,
            type: "function" as const,
            function: { name: "computer_type", arguments: "{}" },
          })),
        },
      ],
      state: {},
      context: [],
      forwardedProps: undefined,
    },
    result: { content: DECLINED_BY_PERSON, error: DECLINED_BY_PERSON },
    messageId: "approval:request_1",
  };
  /** The Bot as the Claude Agent SDK harness behaves: it answers once every step it asked for has an answer. */
  const waitsForEveryStep: Driver = ({ agent, observer, request }) => {
    const answered = new Set(
      (
        request.input as unknown as {
          messages: { role: string; toolCallId?: string }[];
        }
      ).messages.flatMap((message) =>
        message.role === "tool" && message.toolCallId
          ? [message.toolCallId]
          : [],
      ),
    );
    if (asked.every((id) => answered.has(id)))
      agent.messages = [
        ...agent.messages,
        {
          id: "assistant_reply",
          role: "assistant",
          content: "I didn't fill in the form, because you said no.",
        },
      ] as typeof agent.messages;
    observer.complete();
  };

  test("the Bot hears about every step it asked for, and answers the person", async () => {
    const { run, calls } = harness({
      continuation,
      drive: waitsForEveryStep,
    });

    expect(await run()).toEqual({
      replyText: "I didn't fill in the form, because you said no.",
    });
    const [first] = calls.runs;
    if (!first) throw new Error("The turn never ran.");
    const sent = first.input.messages as unknown as {
      id: string;
      role: string;
      toolCallId?: string;
      content?: unknown;
    }[];
    // The person's answer for the step that waited, and a plain "not run" for each step after it.
    expect(
      sent
        .filter((message) => message.role === "tool")
        .map((message) => [message.toolCallId, message.content]),
    ).toEqual([
      ["call_name", DECLINED_BY_PERSON],
      ["call_email", NOT_RUN_WHILE_WAITING],
      ["call_plant", NOT_RUN_WHILE_WAITING],
      ["call_note", NOT_RUN_WHILE_WAITING],
    ]);
    // The steps are kept with the conversation, so it reads them as not done, not as still going.
    expect(first.persistedInputMessages?.map((message) => message.id)).toEqual([
      "u1",
      "a1",
      "approval:request_1",
      "approval:request_1:call_email",
      "approval:request_1:call_plant",
      "approval:request_1:call_note",
    ]);
  });

  test("a step answered before the turn stopped keeps its own answer", async () => {
    const answeredFirst = {
      ...continuation,
      snapshot: {
        ...continuation.snapshot,
        toolCallId: "call_email",
        messages: [
          ...continuation.snapshot.messages,
          {
            id: "t1",
            role: "tool" as const,
            toolCallId: "call_name",
            content: '{"ok":true}',
          },
        ],
      },
    };
    const { run, calls } = harness({
      continuation: answeredFirst,
      drive: waitsForEveryStep,
    });

    await run();
    const [sent] = calls.runs;
    if (!sent) throw new Error("The turn never ran.");
    const results = (
      sent.input.messages as unknown as {
        role: string;
        toolCallId?: string;
        content?: unknown;
      }[]
    )
      .filter((message) => message.role === "tool")
      .map((message) => [message.toolCallId, message.content]);
    expect(results).toEqual([
      ["call_name", '{"ok":true}'],
      ["call_email", DECLINED_BY_PERSON],
      ["call_plant", NOT_RUN_WHILE_WAITING],
      ["call_note", NOT_RUN_WHILE_WAITING],
    ]);
  });

  /*
   * Escouade (#535, point 2) : un collègue IA intégré exécute les appels d'un même pas en même
   * temps. L'envoi s'arrête pour attendre la personne ; à côté, une écriture d'application, un relais,
   * une lecture et une action d'ordinateur. La validation native laisse finir les appels déjà partis
   * sans transmettre leurs réponses, et le middleware des outils du tour exécute encore l'action
   * d'ordinateur après l'interruption : sa réponse est dans la conversation, pas dans l'instantané.
   */
  const native = {
    ...continuation,
    snapshot: {
      ...continuation.snapshot,
      toolCallId: "call_send",
      toolName: "mcp__mail__send",
      messages: [
        continuation.snapshot.messages[0],
        {
          id: "a1",
          role: "assistant" as const,
          content: "",
          toolCalls: [
            ["call_send", "mcp__mail__send"],
            ["call_page", "mcp__notion__update_page"],
            ["call_relay", "message_bot"],
            ["call_goals", "list_goals"],
            ["call_click", "computer_click"],
          ].map(([id, name]) => ({
            id: String(id),
            type: "function" as const,
            function: { name: String(name), arguments: "{}" },
          })),
        },
      ],
    },
    result: { content: "Sent." },
  };
  /** The conversation as the run that stopped wrote it: the click's own answer is in it. */
  const stoppedOn: HistoryRow[] = [
    { id: "u1", role: "user", content: "Sign me up on this form." },
    {
      id: "a1",
      role: "assistant",
      toolCalls: native.snapshot.messages[1]?.toolCalls?.map((call) => ({
        id: call.id,
        name: call.function.name,
        args: "{}",
      })),
    },
    {
      id: "t-click",
      role: "tool",
      toolCallId: "call_click",
      content: '{"ok":true,"clicked":"Submit"}',
    },
  ];
  const resultsOf = (sent: unknown) =>
    (
      (sent as { input: { messages: unknown[] } }).input.messages as {
        id: string;
        role: string;
        toolCallId?: string;
        content?: unknown;
      }[]
    )
      .filter((message) => message.role === "tool")
      .map((message) => [message.toolCallId, message.id, message.content]);
  const answersEveryStep: Driver = ({ agent, observer }) => {
    agent.messages = [
      ...agent.messages,
      { id: "assistant_reply", role: "assistant", content: "Done." },
    ] as typeof agent.messages;
    observer.complete();
  };

  test("a step beside the waiting one that may have written reads « peut-être exécuté », and the click keeps its own answer (#535)", async () => {
    const { run, calls } = harness({
      continuation: native,
      history: stoppedOn,
      drive: answersEveryStep,
    });

    await run();
    const [sent] = calls.runs;
    if (!sent) throw new Error("The turn never ran.");
    expect(resultsOf(sent)).toEqual([
      ["call_send", "approval:request_1", "Sent."],
      ["call_page", maybeRunAnswerId("call_page"), MAYBE_RUN],
      ["call_relay", maybeRunAnswerId("call_relay"), MAYBE_STILL_RUNNING],
      ["call_goals", "approval:request_1:call_goals", NOT_RUN_WHILE_WAITING],
      ["call_click", "t-click", '{"ok":true,"clicked":"Submit"}'],
    ]);
    // The click's answer is already in the conversation: it is not written again.
    expect(
      sent.persistedInputMessages?.map((message) => message.id),
    ).not.toContain("t-click");
  });

  test("a « Not run » the conversation holds for a step that may have written is a guess, not its answer (#535)", async () => {
    const { run, calls } = harness({
      continuation: native,
      history: [
        ...stoppedOn,
        // A tab that held the call with no answer, and repaired it the old way.
        {
          id: "t-guess",
          role: "tool",
          toolCallId: "call_page",
          content: NOT_RUN_WHILE_WAITING,
        },
      ],
      drive: answersEveryStep,
    });

    await run();
    const [sent] = calls.runs;
    if (!sent) throw new Error("The turn never ran.");
    expect(resultsOf(sent)).toContainEqual([
      "call_page",
      maybeRunAnswerId("call_page"),
      MAYBE_RUN,
    ]);
  });
});

/*
 * Escouade (#106) : l'instantané d'une reprise écrit avant #31 peut porter le contexte d'analyse de
 * CopilotKit dans ses `forwardedProps`. Il n'atteint pas le Bot, même quand l'enrichissement de
 * l'hôte échoue, et le reste des `forwardedProps` passe.
 */
describe("the CopilotKit analytics context in a resumed run's props", () => {
  const snapshot = {
    runId: "run_old",
    threadId: THREAD_ID,
    toolCallId: "call_1",
    toolName: "computer_type",
    args: {},
    messages: [
      { id: "u1", role: "user" as const, content: "Fill the form." },
      {
        id: "a1",
        role: "assistant" as const,
        content: "",
        toolCalls: [
          {
            id: "call_1",
            type: "function" as const,
            function: { name: "computer_type", arguments: "{}" },
          },
        ],
      },
    ],
    state: {},
    context: [],
    forwardedProps: {
      [ANALYTICS_CONTEXT_PROP]: { distinctId: "someone", surface: "web" },
      kept: "yes",
    },
  };
  const continuation = {
    snapshot,
    result: { content: '{"ok":true}' },
    messageId: "approval:request_1",
  };

  test("turnInput drops it, with or without a picked skill, and keeps the rest", () => {
    const base = {
      threadId: THREAD_ID,
      runId: "run_new",
      messages: [],
      state: {},
      tools: [],
      continuation,
    };
    expect(turnInput(base).forwardedProps).toEqual({ kept: "yes" });
    expect(turnInput({ ...base, skill: "haiku" }).forwardedProps).toEqual({
      kept: "yes",
      [PICKED_SKILL_PROP]: "haiku",
    });
    // The snapshot itself is left as it was stored.
    expect(snapshot.forwardedProps).toHaveProperty(ANALYTICS_CONTEXT_PROP);
  });

  test("a run whose host enrichment fails does not carry it to the Bot", async () => {
    const { run, calls } = harness({
      continuation,
      prepareRunInput: async () => {
        throw new Error("enrichment failed");
      },
    });
    await run();
    const [sent] = calls.runs;
    if (!sent) throw new Error("The turn never ran.");
    const props = (sent.input as unknown as { forwardedProps?: unknown })
      .forwardedProps;
    // The rest passes, the turn's chain (#83) beside it.
    expect(props).toMatchObject({ kept: "yes" });
    expect(props).not.toHaveProperty(ANALYTICS_CONTEXT_PROP);
  });
});

/*
 * Escouade (#1764) : le fuseau que l'hôte donne au tour (celui d'une routine) arrive au collègue IA
 * dans les `forwardedProps`, sous la clé que pose le navigateur, et une reprise garde le sien.
 */
describe("#1764 : the time zone the host gives a headless turn", () => {
  const base = {
    threadId: THREAD_ID,
    runId: "run_new",
    messages: [],
    state: {},
    tools: [],
  };

  test("reaches the Bot under the browser's key", async () => {
    const { run, calls } = harness({ timeZone: "Europe/Paris" });
    await run();
    const [sent] = calls.runs;
    if (!sent) throw new Error("The turn never ran.");
    const props = (sent.input as unknown as { forwardedProps?: unknown })
      .forwardedProps;
    expect(props).toMatchObject({ [PERSON_TIME_ZONE_PROP]: "Europe/Paris" });
  });

  test("turnInput sets it beside the picked skill, and leaves the props alone without it", () => {
    expect(
      turnInput({ ...base, timeZone: "Europe/Paris" }).forwardedProps,
    ).toEqual({ [PERSON_TIME_ZONE_PROP]: "Europe/Paris" });
    expect(
      turnInput({ ...base, timeZone: "Europe/Paris", skill: "haiku" })
        .forwardedProps,
    ).toEqual({
      [PERSON_TIME_ZONE_PROP]: "Europe/Paris",
      [PICKED_SKILL_PROP]: "haiku",
    });
    expect(turnInput(base).forwardedProps).toBeUndefined();
  });

  test("a resume keeps the zone its snapshot was sent with", () => {
    const snapshot = {
      runId: "run_old",
      threadId: THREAD_ID,
      toolCallId: "call_1",
      toolName: "computer_type",
      args: {},
      messages: [],
      state: {},
      context: [],
      forwardedProps: { [PERSON_TIME_ZONE_PROP]: "America/New_York" },
    };
    expect(
      turnInput({
        ...base,
        timeZone: "Europe/Paris",
        continuation: {
          snapshot,
          result: { content: '{"ok":true}' },
          messageId: "approval:request_1",
        },
      }).forwardedProps,
    ).toEqual({ [PERSON_TIME_ZONE_PROP]: "America/New_York" });
  });
});
