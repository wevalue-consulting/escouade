import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type RunAgentInput,
} from "@ag-ui/client";
import {
  type CopilotKitIntelligence,
  IntelligenceAgentRunner,
} from "@copilotkit/runtime/v2";
import { createTurnRunner, type TurnRunner } from "@openbot/toolkit/run-turn";
import { Observable } from "rxjs";
import { createIntelligenceClient } from "../src/intelligence-client";
import { createProductTelemetry } from "../src/telemetry/product";
// A namespace, so a missing export fails the one test that needs it rather than the whole file.
import * as boundaries from "../src/telemetry/product-boundaries";
import contract from "./fixtures/app-analytics-context-v1.json";

/**
 * What OpenBot tells Intelligence about a run, under CopilotKit's contract key.
 *
 * A browser run carries the context in `forwardedProps.__copilotkitAnalyticsContext`, which the
 * runtime takes off and sends on the thread lock. A headless turn, and a Bot-to-Bot hop, take the
 * lock themselves, so they send it there directly. Each case is built through the server's own
 * code: the request hook, the routine runner, a subagent, a task's retry, a hop. The Intelligence
 * platform is the only fake, on 127.0.0.1, and what the real client sends it is captured.
 *
 * `@copilotkit/runtime` 1.83.0 dropped `analyticsContext` from the lock request, and the runtime
 * OpenBot installs now sends it. So every case asserts what OpenBot handed the lock call, and the
 * wire body is asserted against what the installed runtime is measured to forward, which is the
 * context itself on that runtime and nothing on 1.83.0.
 */

const KEY = "synthetic-privacy-key";
const DEPLOYMENT = "dep_fixture_01";
const ACTOR = "user_person_one";
const ANALYTICS = "__copilotkitAnalyticsContext";

/* ------------------------------------------------------------------------------------------------
 * The contract, version 1, as the Notion build page states it. Checked against the shared fixture
 * below before it is trusted with anything OpenBot produces.
 * --------------------------------------------------------------------------------------------- */

const FIELDS = [
  "app_context_version",
  "app_id",
  "deployment_id",
  "app_user_hash",
  "trigger",
  "surface",
  "environment",
  "purpose",
  "root_task_id",
  "parent_run_id",
  "attempt",
] as const;
const ENUMS: Record<string, readonly string[]> = {
  trigger: ["human", "routine", "followup", "subagent", "unknown"],
  surface: ["web", "desktop", "mobile", "external_channel", "unknown"],
  environment: ["production", "development", "test", "unknown"],
  purpose: ["ordinary", "setup", "unknown"],
};

/** Every rule a present field breaks, and any key outside the contract. */
function ruleProblems(value: unknown): string[] {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return ["not an object"];
  const context = value as Record<string, unknown>;
  const problems = Object.keys(context)
    .filter((key) => !(FIELDS as readonly string[]).includes(key))
    .map((key) => `extra field ${key}`);
  const check = (field: string, ok: (v: unknown) => boolean) => {
    if (field in context && !ok(context[field])) problems.push(field);
  };
  const matches = (pattern: RegExp) => (v: unknown) =>
    typeof v === "string" && pattern.test(v);
  check("app_context_version", (v) => v === 1);
  check("app_id", matches(/^[a-z][a-z0-9_-]{0,63}$/));
  check(
    "deployment_id",
    (v) => v === "unknown" || matches(/^[A-Za-z0-9_:.-]{1,128}$/)(v),
  );
  check("app_user_hash", matches(/^ob_[0-9a-f]{64}$/));
  for (const [field, values] of Object.entries(ENUMS))
    check(field, (v) => typeof v === "string" && values.includes(v));
  check("root_task_id", (v) => v === null || matches(/^[0-9a-f]{64}$/)(v));
  check("parent_run_id", (v) => typeof v === "string" && v.length > 0);
  check(
    "attempt",
    (v) =>
      v === null ||
      (Number.isInteger(v) && Number(v) >= 1 && Number(v) <= 10000),
  );
  return problems;
}

/** The rules, plus every field but the optional parent being present: what OpenBot must send. */
function contractProblems(value: unknown): string[] {
  const problems = ruleProblems(value);
  if (problems.includes("not an object")) return problems;
  const context = value as Record<string, unknown>;
  for (const field of FIELDS)
    if (field !== "parent_run_id" && !(field in context))
      problems.push(`missing ${field}`);
  return problems;
}

/* ------------------------------------------------------------------------------------------------
 * The Intelligence platform: REST and the runner's Phoenix channel, acknowledging what a healthy
 * platform acknowledges and writing down every request body.
 * --------------------------------------------------------------------------------------------- */

type Captured = { method: string; path: string; body: Record<string, unknown> };
const captured: Captured[] = [];
let platform: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  type Frame = [string | null, string | null, string, string, unknown];
  platform = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request, server) {
      const url = new URL(request.url);
      if (url.pathname === "/runner/websocket")
        return server.upgrade(request, {
          data: undefined,
          headers: { "Sec-WebSocket-Protocol": "phoenix" },
        })
          ? undefined
          : new Response("upgrade failed", { status: 400 });
      const text = await request.text();
      const body = (text ? JSON.parse(text) : {}) as Record<string, unknown>;
      captured.push({ method: request.method, path: url.pathname, body });
      const [, api, threads, threadId, rest] = url.pathname.split("/");
      if (api !== "api" || threads !== "threads")
        return Response.json({ error: "not found" }, { status: 404 });
      if (!threadId && request.method === "POST")
        return Response.json({ thread: { id: body.threadId } });
      if (rest === undefined && request.method === "GET")
        return Response.json({ thread: { id: threadId } });
      if (rest === "messages") return Response.json({ messages: [] });
      if (rest === "lock" && request.method === "POST")
        return Response.json({
          threadId,
          runId: body.runId,
          joinToken: "join-token",
          ttlSeconds: 120,
        });
      if (rest === "lock" && request.method === "PATCH")
        return Response.json({ ttlSeconds: 120 });
      if (rest === "lock" && request.method === "DELETE")
        return new Response(null, { status: 204 });
      return Response.json({ error: "not found" }, { status: 404 });
    },
    websocket: {
      message(socket, message) {
        const [joinRef, ref, topic] = JSON.parse(String(message)) as Frame;
        socket.send(
          JSON.stringify([
            joinRef,
            ref,
            topic,
            "phx_reply",
            { status: "ok", response: {} },
          ]),
        );
      },
    },
  });
});

afterAll(() => {
  platform.stop(true);
});

/** The real client, with what OpenBot hands its lock call written down on the way through. */
function intelligence() {
  const client = createIntelligenceClient({
    apiUrl: `http://127.0.0.1:${platform.port}`,
    gatewayWsUrl: `ws://127.0.0.1:${platform.port}`,
    apiKey: "cpk-test-key",
  });
  const lockCalls: Record<string, unknown>[] = [];
  const recording = new Proxy(client, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (property !== "ɵacquireThreadLock" || typeof value !== "function")
        return value;
      return (params: Record<string, unknown>) => {
        lockCalls.push(params);
        return Reflect.apply(value, target, [params]);
      };
    },
  }) as CopilotKitIntelligence;
  return { client: recording, lockCalls };
}

/** The lock request body the platform received for a thread. */
function lockBody(threadId: string): Record<string, unknown> {
  const found = captured.filter(
    (request) =>
      request.method === "POST" &&
      request.path === `/api/threads/${encodeURIComponent(threadId)}/lock`,
  );
  expect(found).toHaveLength(1);
  return found[0]?.body ?? {};
}

/** A Bot that answers, and remembers the forwardedProps its run was given. */
class AnsweringAgent extends AbstractAgent {
  static seen: unknown[] = [];
  run(input: RunAgentInput): Observable<BaseEvent> {
    AnsweringAgent.seen.push(input.forwardedProps);
    return new Observable<BaseEvent>((subscriber) => {
      const ids = { threadId: input.threadId, runId: input.runId };
      subscriber.next({ type: EventType.RUN_STARTED, ...ids } as BaseEvent);
      for (const event of [
        {
          type: EventType.TEXT_MESSAGE_START,
          messageId: "reply",
          role: "assistant",
        },
        {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: "reply",
          delta: "Done.",
        },
        { type: EventType.TEXT_MESSAGE_END, messageId: "reply" },
        { type: EventType.RUN_FINISHED, ...ids },
      ])
        subscriber.next(event as BaseEvent);
      subscriber.complete();
    });
  }
}

async function telemetry(enabled = true) {
  return createProductTelemetry({
    privacyKey: KEY,
    deploymentId: DEPLOYMENT,
    env: enabled ? { OPENBOT_PRODUCT_TELEMETRY: "1", NODE_ENV: "test" } : {},
    send: async () => {},
  });
}
type Telemetry = Awaited<ReturnType<typeof telemetry>>;

/** The headless turn every routine, task, check-in and subagent runs through, as index.ts wires it. */
function turnOptions(product: Telemetry, client: CopilotKitIntelligence) {
  return {
    prepareRunInput: boundaries.productHeadlessBoundary(product),
    admission: async () => new AbortController().signal,
    intelligence: client,
    runner: new IntelligenceAgentRunner({
      url: client.ɵgetRunnerWsUrl(),
      authToken: client.ɵgetRunnerAuthToken(),
    }),
    heartbeatMs: 60_000,
  };
}
const buildAgentFor = async () => new AnsweringAgent({ agentId: "bot_helper" });

/** A browser run's request, through the hook copilot.ts installs before the runtime. */
async function browserRun(
  product: Telemetry,
  input: { threadId: string; runId: string; askId: string },
  forwardedProps: Record<string, unknown> = {},
) {
  const request = new Request(
    "http://127.0.0.1/api/copilotkit/agent/bot_helper/run",
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        threadId: input.threadId,
        runId: input.runId,
        state: {},
        messages: [
          { id: input.askId, role: "user", content: "a private prompt" },
        ],
        tools: [],
        context: [],
        forwardedProps,
      }),
    },
  );
  const hook = boundaries.productRuntimeHook(product, async () => ({
    id: ACTOR,
    role: "user",
  }));
  const rewritten = await hook({
    request,
    route: { method: "agent/run", agentId: "bot_helper" },
  } as Parameters<typeof hook>[0]);
  expect(rewritten).toBeInstanceOf(Request);
  const body = (await (rewritten as Request).json()) as {
    forwardedProps: Record<string, unknown>;
  };
  return body.forwardedProps;
}

describe("the shared contract", () => {
  test("the validator accepts every valid fixture and refuses every invalid one by a rule", () => {
    for (const { name, context } of contract.valid)
      expect({ name, problems: contractProblems(context) }).toEqual({
        name,
        problems: [],
      });
    for (const { name, context } of contract.invalid)
      expect({ name, broken: ruleProblems(context).length > 0 }).toEqual({
        name,
        broken: true,
      });
  });
});

describe("with product telemetry off, no context is sent", () => {
  test("a browser run's own claim is removed rather than passed to the runtime", async () => {
    const forwardedProps = await browserRun(
      await telemetry(false),
      { threadId: "thread-off", runId: "run-off", askId: "ask-off" },
      { custom: "kept", [ANALYTICS]: { app_context_version: 1 } },
    );
    expect(forwardedProps).toEqual({ custom: "kept" });
  });

  test("a headless turn locks without one", async () => {
    const { client, lockCalls } = intelligence();
    const runTurn: TurnRunner = createTurnRunner({
      ...turnOptions(await telemetry(false), client),
      buildAgentFor,
    });
    await runTurn({
      ownerUserId: ACTOR,
      routineId: "routine_off",
      agentId: "bot_helper",
      threadId: "thread-headless-off",
      instruction: "Post the standup summary.",
      telemetry: { trigger: "routine", rootTaskId: "routine_run_off" },
    });
    expect(lockCalls.map((call) => "analyticsContext" in call)).toEqual([
      false,
    ]);
    expect("analyticsContext" in lockBody("thread-headless-off")).toBe(false);
  });

  test("a context left in a resumed run's input is neither sent nor handed to the Bot", async () => {
    const { client, lockCalls } = intelligence();
    AnsweringAgent.seen = [];
    const runTurn: TurnRunner = createTurnRunner({
      ...turnOptions(await telemetry(), client),
      // The host could not state a context for this turn.
      prepareRunInput: async () => {
        throw new Error("unavailable");
      },
      buildAgentFor,
    });
    await runTurn({
      ownerUserId: ACTOR,
      routineId: "approval-resume",
      agentId: "bot_helper",
      threadId: "thread-resumed",
      instruction: "",
      continuation: {
        snapshot: {
          runId: "run-interrupted",
          threadId: "thread-resumed",
          toolCallId: "call-held",
          toolName: "send_email",
          args: {},
          messages: [],
          state: {},
          context: [],
          forwardedProps: { [ANALYTICS]: { app_context_version: 1 } },
        },
        result: { content: "Allowed." },
        messageId: "resume-message",
      },
    });
    expect(lockCalls.map((call) => "analyticsContext" in call)).toEqual([
      false,
    ]);
    expect(AnsweringAgent.seen).toHaveLength(1);
    expect(
      ANALYTICS in (AnsweringAgent.seen[0] as Record<string, unknown>),
    ).toBe(false);
  });
});
