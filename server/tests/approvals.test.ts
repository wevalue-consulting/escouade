import { expect, test } from "bun:test";
import type { AbstractAgent } from "@ag-ui/client";
import { LLMock } from "@copilotkit/aimock";
import { GRIST_UPDATE, GRIST_UPDATE_TOOL } from "@openbot/shared/grist-update";
import { readSubagentResult } from "@openbot/shared/subagent";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import type { RunnerLike } from "@openbot/toolkit/run-turn";
import { Observable } from "rxjs";
import { z } from "zod";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { sourceThreadId, withSourceThread } from "../src/agents/source-thread";
import { createSubagents } from "../src/agents/subagent";
import { eventOf, reviewedEvent, withEvent } from "../src/approvals/event";
import { GRIST_RECEIPT_UNAVAILABLE } from "../src/approvals/grist-update";
import { createApprovalRoutes } from "../src/approvals/routes";
import * as serviceModule from "../src/approvals/service";
import {
  type ApprovalAction,
  ApprovalNotFoundError,
  type ApprovalRecord,
  ApprovalRefusedError,
  type ApprovalStore,
  approvalAction,
  approvalPreview,
  withApprovalContext,
} from "../src/approvals/types";
import { botSeat } from "../src/computer/computer-key";
import { createComputerGateway } from "../src/computer/gateway";
import { createHostAccessBroker } from "../src/host-access/broker";
import { CatalogueEntryUnknownError } from "../src/plugins/store";
import { markUntrusted } from "../src/untrusted-content";

const context = {
  runId: "run",
  threadId: "thread",
  toolCallId: "call",
  toolName: "computer_click",
  args: { ref: "e1", snapshotId: 7 },
  messages: [],
  state: {},
  context: [],
  forwardedProps: {},
};
const candidate = {
  actorId: "owner",
  botId: "bot",
  toolRef: "computer_click",
  effect: "write",
  scope: "example.com",
  args: context.args,
  target: { ref: "e1", snapshotId: 7, name: "Submit" },
  continuation: context,
};

function storeFixture() {
  const records = new Map<string, ApprovalRecord>();
  const rules: {
    id: string;
    ownerUserId: string;
    botId: string;
    toolRef: string;
    effect: string;
    scope: string;
    revokedAt: Date | null;
    createdAt: Date;
  }[] = [];
  let enabled = true;
  const require = (owner: string, id: string) => {
    const row = records.get(id);
    if (!row || row.ownerUserId !== owner) throw new ApprovalNotFoundError();
    return row;
  };
  const store: ApprovalStore = {
    enabled: async () => enabled,
    setEnabled: async (_owner, value) => {
      enabled = value;
    },
    open: async (action: ApprovalAction) => {
      const prior = [...records.values()].find(
        (row) =>
          row.ownerUserId === action.actorId &&
          row.action.runId === action.runId &&
          row.action.toolCallId === action.toolCallId,
      );
      if (prior) {
        if (prior.action.actionDigest !== action.actionDigest)
          throw new ApprovalRefusedError("The approved action has changed.");
        return structuredClone(prior);
      }
      const rule = rules.find(
        (rule) =>
          rule.ownerUserId === action.actorId &&
          rule.botId === action.botId &&
          rule.toolRef === action.toolRef &&
          rule.effect === action.effect &&
          rule.scope === action.scope &&
          !rule.revokedAt,
      );
      const row: ApprovalRecord = {
        id: crypto.randomUUID(),
        ownerUserId: action.actorId,
        action: structuredClone(action),
        status: rule ? "approved" : "pending",
        decision: rule ? "allow_always" : null,
        result: null,
        createdAt: new Date(),
        decidedAt: rule ? new Date() : null,
        consumedAt: null,
        completedAt: null,
      };
      records.set(row.id, row);
      return structuredClone(row);
    },
    get: async (owner, id) => structuredClone(require(owner, id)),
    list: async (owner) =>
      [...records.values()]
        .filter((row) => row.ownerUserId === owner)
        .map((row) => structuredClone(row)),
    decide: async (owner, id, decision) => {
      const row = require(owner, id);
      if (row.status !== "pending")
        throw new ApprovalRefusedError("This request was already decided.");
      row.decision = decision;
      row.status = decision === "deny" ? "denied" : "approved";
      row.decidedAt = new Date();
      if (decision === "allow_always")
        rules.push({
          id: crypto.randomUUID(),
          ownerUserId: owner,
          botId: row.action.botId,
          toolRef: row.action.toolRef,
          effect: row.action.effect,
          scope: row.action.scope,
          revokedAt: null,
          createdAt: new Date(),
        });
      return structuredClone(row);
    },
    consume: async (owner, id, digest) => {
      const row = require(owner, id);
      if (row.action.actionDigest !== digest)
        throw new ApprovalRefusedError("The approved action has changed.");
      if (row.status !== "approved" || row.result !== null) return false;
      if (
        row.decision === "allow_always" &&
        !rules.some(
          (rule) =>
            !rule.revokedAt &&
            rule.toolRef === row.action.toolRef &&
            rule.scope === row.action.scope,
        )
      )
        return false;
      row.status = "consumed";
      row.consumedAt = new Date();
      return true;
    },
    saveResult: async (owner, id, result, expectedStatus) => {
      const row = require(owner, id);
      if (row.result || (expectedStatus && row.status !== expectedStatus))
        return false;
      row.result = result;
      return true;
    },
    finish: async (owner, id) => {
      require(owner, id).status = "completed";
      require(owner, id).completedAt = new Date();
    },
    rules: async (owner) =>
      structuredClone(rules.filter((rule) => rule.ownerUserId === owner)),
    revoke: async (owner, id) => {
      const rule = rules.find(
        (rule) => rule.id === id && rule.ownerUserId === owner,
      );
      if (!rule) throw new ApprovalNotFoundError();
      rule.revokedAt = new Date();
      return {};
    },
  };
  return store;
}

/** A real built-in child makes two calls, with the second approval transaction held before commit. */
async function subagentApprovalFixture(turnTimeoutMs?: number) {
  const store = storeFixture();
  const bothStarted = Promise.withResolvers<void>();
  const releaseLate = Promise.withResolvers<void>();
  const lateCommitted = Promise.withResolvers<void>();
  const waiting = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  const trace: string[] = [];
  const parameters = z.object({ text: z.string() });
  const open = store.open;
  let started = 0;
  let child: AbstractAgent | undefined;
  store.open = async (action) => {
    const { text } = parameters.parse(action.args);
    trace.push(`open:${text}`);
    if (++started === 2) bothStarted.resolve();
    await bothStarted.promise;
    if (text === "second") await releaseLate.promise;
    const row = await open(action);
    trace.push(`commit:${text}`);
    if (text === "second") lateCommitted.resolve();
    return row;
  };
  const service = serviceModule.createApprovalService(store);
  const llm = new LLMock({ host: "127.0.0.1", port: 0 });
  llm.on({ predicate: () => true }, () => ({
    toolCalls: ["first", "second"].map((text) => ({
      name: "post_note",
      arguments: JSON.stringify({ text }),
    })),
  }));
  const originalBase = process.env.OPENAI_BASE_URL;
  process.env.OPENAI_BASE_URL = `${await llm.start()}/v1`;
  const resolver = createActorAgentResolver({
    loadAgents: async () => [
      {
        id: "bot",
        name: "Notes",
        type: "built_in",
        systemPrompt: "Post notes.",
      },
    ],
    model: { provider: "openai", defaultModel: "gpt-5.5" },
    resolveModelApiKey: async () => "test-key",
    loadToolsForActor: () => async () => [
      {
        name: "post_note",
        ref: "notes/post",
        description: "Post a note.",
        parameters,
        execute: async (args) => {
          try {
            await service.gate({
              actorId: "owner",
              botId: "bot",
              toolRef: "notes/post",
              effect: "write",
              scope: "team",
              args,
            });
          } catch (error) {
            if (error instanceof HeadlessToolSuspension) waiting.resolve();
            throw error;
          }
          throw new Error("The unapproved note must not be posted.");
        },
      },
    ],
  });
  const runner: RunnerLike = {
    run: ({ agent, input }) =>
      new Observable((observer) => {
        agent
          .runAgent(input, {
            onEvent: ({ event }) => observer.next(event),
          })
          .then(
            () => observer.complete(),
            (error) => observer.error(error),
          );
      }),
    stop: async () => {
      trace.push("stop");
      stopped.resolve();
      return true;
    },
  };
  const subagents = createSubagents({
    turn: {
      admission: async ({ signal }) => signal ?? new AbortController().signal,
      intelligence: {
        getOrCreateThread: async () => undefined,
        getThreadMessages: async () => ({ messages: [] }),
        ɵacquireThreadLock: async () => undefined,
        ɵrenewThreadLock: async () => undefined,
        ɵcleanupThreadLock: async () => undefined,
      },
      runner,
      ...(turnTimeoutMs === undefined
        ? {}
        : { turnTimeoutMs, abortGraceMs: 50 }),
    },
    buildAgentFor: async ({ ownerUserId, agentId, initiator }) => {
      child = await resolver.resolveAgentForActor(
        { id: ownerUserId, role: "user" },
        agentId,
        {
          initiator,
          subagent: true,
        },
      );
      return child;
    },
    withdrawApprovals: async (owner, runId) => {
      trace.push("withdraw");
      const pending = (await store.list(owner)).filter(
        (row) => row.status === "pending" && row.action.runId === runId,
      );
      for (const row of pending) await store.decide(owner, row.id, "deny");
    },
    // Escouade (#663) : personne n'est écartée ici.
    ecart: async () => null,
  });
  return {
    store,
    trace,
    waiting: waiting.promise,
    stopped: stopped.promise,
    releaseLate: () => releaseLate.resolve(),
    abortChild: () => {
      if (!child) throw new Error("The child has not started.");
      child.abortRun();
    },
    run: (signal?: AbortSignal) =>
      subagents
        .toolForRun({
          actorId: "owner",
          botId: "bot",
          threadId: "conversation",
          initiator: { kind: "person" },
        })
        .execute(
          { task: "Post the first and second notes.", answer: "Done." },
          { toolCallId: "subtask", ...(signal ? { signal } : {}) },
        ),
    async [Symbol.asyncDispose]() {
      releaseLate.resolve();
      if (started === 2) await lateCommitted.promise;
      await llm.stop();
      if (originalBase === undefined) delete process.env.OPENAI_BASE_URL;
      else process.env.OPENAI_BASE_URL = originalBase;
    },
  };
}

test("a subagent withdraws approvals only after its concurrent native calls finish opening them", async () => {
  await using fixture = await subagentApprovalFixture();
  const turn = fixture.run();
  await fixture.waiting;
  // Drain the already-queued completion microtasks before releasing the transaction. No wall-clock
  // delay: the old implementation finishes and withdraws the first row in this event-loop turn.
  await new Promise<void>((resolve) => setImmediate(resolve));
  fixture.releaseLate();
  const result = readSubagentResult(await turn);
  expect(result && "handedBack" in result).toBe(true);
  const rows = await fixture.store.list("owner");
  expect(rows).toHaveLength(2);
  expect(rows.map((row) => row.status)).toEqual(["denied", "denied"]);
  expect(fixture.trace.indexOf("withdraw")).toBeGreaterThan(
    fixture.trace.indexOf("commit:second"),
  );
});

test("aborting a parent still stops a child while another approval call is held", async () => {
  await using fixture = await subagentApprovalFixture();
  const controller = new AbortController();
  const turn = fixture.run(controller.signal);
  const outcome = turn.catch((error: unknown) => error);
  await fixture.waiting;
  controller.abort();
  expect(await outcome).toMatchObject({
    message: "The headless turn was cancelled.",
  });
  await fixture.stopped;
});

test("a child's deadline still stops a suspended turn with another approval call held", async () => {
  await using fixture = await subagentApprovalFixture(1000);
  const turn = fixture.run();
  await fixture.waiting;
  const result = readSubagentResult(await turn);
  expect(result && "error" in result && result.error).toContain(
    "turn was stopped after 1s",
  );
  await fixture.stopped;
});

test("directly stopping a child interrupts its approval drain before the deadline", async () => {
  await using fixture = await subagentApprovalFixture(1000);
  const turn = fixture.run();
  await fixture.waiting;
  // The first suspension's catch has run before Stop reaches the provider's teardown.
  await new Promise<void>((resolve) => setImmediate(resolve));
  fixture.abortChild();
  const result = readSubagentResult(await turn);
  expect(result && "error" in result).toBe(true);
  expect(fixture.trace).not.toContain("stop");
});

test("#1270, seul un reçu du bon appel Outlook consommé est affichable", () => {
  const event = {
    host: "outlook.office365.com",
    id: "event-camille-1",
  } as const;
  const output = withEvent({ text: "Event created.", isError: false }, event);
  const stored = { content: output.text, event: eventOf(output) };
  const args = { subject: "Point budget", attendees: [] };
  const card: ApprovalRecord = {
    id: "card",
    ownerUserId: "owner",
    decision: "allow_once",
    status: "completed",
    createdAt: new Date(),
    decidedAt: new Date(),
    consumedAt: new Date(),
    completedAt: new Date(),
    result: stored,
    action: approvalAction({
      ...candidate,
      args,
      toolRef: "microsoft-365/create_event",
      scope: "microsoft-365",
      target: { serverId: "microsoft-365", toolName: "create_event" },
      continuation: {
        ...context,
        args,
        toolName: "mcp__microsoft-365__create_event",
      },
    }),
  };
  expect(reviewedEvent(card)).toEqual(event);
  const reference = { id: event.id };
  expect(
    reviewedEvent({ ...card, result: { ...stored, event: reference } }),
  ).toEqual(reference);
  expect(reviewedEvent({ ...card, status: "approved" })).toBeUndefined();
  expect(reviewedEvent({ ...card, ownerUserId: "other" })).toBeUndefined();
  expect(reviewedEvent({ ...card, consumedAt: null })).toBeUndefined();
  expect(reviewedEvent({ ...card, decision: "deny" })).toBeUndefined();
  expect(
    reviewedEvent({ ...card, result: { ...stored, error: "incertain" } }),
  ).toBeUndefined();
  expect(
    reviewedEvent({ ...card, result: { content: JSON.stringify(stored) } }),
  ).toBeUndefined();
  for (const change of [
    { toolRef: "other" },
    { scope: "other" },
    { effect: "read" },
    { runId: "other" },
    { threadId: "other" },
    { toolCallId: "other" },
  ]) {
    expect(
      reviewedEvent({ ...card, action: { ...card.action, ...change } }),
    ).toBeUndefined();
  }
  expect(eventOf(JSON.parse(JSON.stringify(output)))).toBeUndefined();
  expect(eventOf({ event })).toBeUndefined();
  expect(eventOf(withEvent({ isError: true }, event))).toBeUndefined();
});

test("personal approval forwards the exact side effect once and continues its original AG-UI tool result after service restart", async () => {
  expect(typeof serviceModule.createApprovalService).toBe("function");
  const store = storeFixture();
  const service = serviceModule.createApprovalService(store);
  await expect(service.gate(candidate)).rejects.toMatchObject({
    name: "HeadlessToolSuspension",
  });
  const [row] = await store.list("owner");
  if (!row) throw new Error("missing request");
  await expect(
    service.decide("intruder", row.id, "allow_once"),
  ).rejects.toThrow();
  await service.decide("owner", row.id, "allow_once");
  const restarted = serviceModule.createApprovalService(store);
  let effects = 0;
  const continued: unknown[] = [];
  const dependencies = {
    validate: async () => approvalAction(candidate),
    execute: async () => {
      effects += 1;
      return "clicked";
    },
    continue: async (value: unknown) => {
      continued.push(value);
    },
  };
  await restarted.resume("owner", row.id, dependencies);
  await restarted.resume("owner", row.id, dependencies);
  expect(effects).toBe(1);
  expect(continued).toHaveLength(1);
  expect(continued[0]).toMatchObject({
    continuation: { runId: "run", threadId: "thread", toolCallId: "call" },
    result: { content: "clicked" },
  });
});

test("une validation du sous-agent retrouve le fil source à chaque étape de la reprise", async () => {
  const store = storeFixture();
  const service = serviceModule.createApprovalService(store);
  await expect(
    withSourceThread("groupe", () => service.gate(candidate)),
  ).rejects.toMatchObject({ name: "HeadlessToolSuspension" });
  const [row] = await store.list("owner");
  if (!row) throw new Error("Validation absente");
  expect(row.action.sourceThreadId).toBe("groupe");
  await service.decide("owner", row.id, "allow_once");
  const steps: string[] = [];
  const step = (name: string) => {
    steps.push(name);
    expect(sourceThreadId()).toBe("groupe");
  };
  await serviceModule.createApprovalService(store).resume("owner", row.id, {
    refusal: async () => {
      step("porte");
      return null;
    },
    validate: async () => {
      step("validation");
      return approvalAction(candidate);
    },
    execute: async () => {
      step("exécution");
      return "terminé";
    },
    continue: async () => {
      step("reprise");
    },
  });
  expect(steps).toEqual(["porte", "validation", "exécution", "reprise"]);
});

test("current authority and a changed resolved target defeat an earlier approval", async () => {
  const store = storeFixture();
  const service = serviceModule.createApprovalService(store);
  await expect(service.gate(candidate)).rejects.toThrow();
  const [row] = await store.list("owner");
  if (!row) throw new Error("missing request");
  await service.decide("owner", row.id, "allow_once");
  let effects = 0;
  await expect(
    service.resume("owner", row.id, {
      validate: async () => {
        throw new Error("grant revoked");
      },
      execute: async () => {
        effects += 1;
      },
      continue: async () => undefined,
    }),
  ).rejects.toThrow("grant revoked");
  // A changed target is not retried: the Bot is told, and nothing is done.
  const continued: { result: { error?: string } }[] = [];
  await service.resume("owner", row.id, {
    validate: async () =>
      approvalAction({
        ...candidate,
        target: { ref: "e1", name: "Delete", snapshotId: 8 },
      }),
    execute: async () => {
      effects += 1;
    },
    continue: async (input) => {
      continued.push(input);
    },
  });
  expect(continued[0]?.result.error).toContain("changed");
  expect(effects).toBe(0);
});

test("always is scoped and revocable, while deny stays durable", async () => {
  const store = storeFixture();
  const service = serviceModule.createApprovalService(store);
  await expect(service.gate(candidate)).rejects.toThrow();
  const [row] = await store.list("owner");
  if (!row) throw new Error("missing request");
  await service.decide("owner", row.id, "allow_always");
  await service.gate({
    ...candidate,
    continuation: { ...context, runId: "new-run", toolCallId: "new-call" },
  });
  const [rule] = await store.rules("owner");
  if (!rule) throw new Error("missing rule");
  await service.revoke("owner", rule.id);
  await expect(
    service.gate({
      ...candidate,
      continuation: { ...context, runId: "third-run" },
    }),
  ).rejects.toThrow();
  const pending = (await store.list("owner")).find(
    (request) => request.status === "pending",
  );
  if (!pending) throw new Error("missing pending");
  await service.decide("owner", pending.id, "deny");
  await expect(
    service.gate({
      ...candidate,
      continuation: { ...context, runId: "third-run" },
    }),
  ).rejects.toThrow("declined");
});

test("computer policy runs before personal approval and simultaneous once requests forward only one real command", async () => {
  const store = storeFixture();
  const service = serviceModule.createApprovalService(store);
  let forwards = 0;
  let denied = false;
  const gateway = createComputerGateway({
    provider: {
      name: "test",
      isolation: "per-person",
      locate: async () => "http://computer:4100",
      status: async (seat) => ({ botId: seat.botId, state: "ready" }),
      list: async () => [],
      stop: async () => ({ wasRunning: true }),
      reset: async () => ({ cleared: true }),
    },
    policy: () => ({
      mode: "enforce",
      allow: ["true"],
      deny: denied ? ["true"] : [],
    }),
    auditStore: { insert: async () => undefined },
    approvalGate: service.gate,
    fetchImpl: async () => {
      forwards += 1;
      return Response.json({
        command: "pwd",
        exitCode: 0,
        stdout: "workspace",
        stderr: "",
        elapsedMs: 1,
        timedOut: false,
        truncated: false,
      });
    },
  });
  const invoke = () =>
    withApprovalContext(
      {
        ...context,
        toolName: "computer_run_command",
        args: { command: "pwd" },
      },
      () =>
        gateway.runCommand(
          botSeat("bot"),
          { id: "owner", userId: "owner" },
          { command: "pwd" },
        ),
    );
  await expect(invoke()).rejects.toMatchObject({
    name: "HeadlessToolSuspension",
  });
  expect(forwards).toBe(0);
  const [row] = await store.list("owner");
  if (!row) throw new Error("missing approval");
  await service.decide("owner", row.id, "allow_once");
  const outcomes = await Promise.allSettled([invoke(), invoke()]);
  expect(
    outcomes.filter((outcome) => outcome.status === "fulfilled"),
  ).toHaveLength(1);
  expect(forwards).toBe(1);
  const stored = await store.get("owner", row.id);
  const validated = await service.validateReentry(stored.action, invoke);
  expect(validated.actionDigest).toBe(stored.action.actionDigest);
  expect(forwards).toBe(1);
  denied = true;
  await expect(
    withApprovalContext({ ...context, runId: "other" }, () =>
      gateway.runCommand(botSeat("bot"), { id: "owner" }, { command: "pwd" }),
    ),
  ).rejects.toThrow();
  expect(await store.list("owner")).toHaveLength(1);
});

test("native host approval queues one operation, replays its saved result, and respects revoked grants", async () => {
  const store = storeFixture();
  const service = serviceModule.createApprovalService(store);
  const broker = createHostAccessBroker(Date.now, {
    approvalGate: service.gate,
  });
  broker.nextDesktopOperation();
  broker.rememberGrant({
    id: "folder",
    actorId: "owner",
    botId: "bot",
    displayName: "Project",
    revoked: false,
  });
  const args = {
    kind: "write_file" as const,
    botId: "bot",
    actorId: "owner",
    grantId: "folder",
    relativePath: "notes.txt",
    content: "private file",
  };
  const invoke = () =>
    withApprovalContext({ ...context, toolName: "host_write_file", args }, () =>
      broker.callHost(args),
    );
  await expect(invoke()).rejects.toMatchObject({
    name: "HeadlessToolSuspension",
  });
  expect(broker.statusFor("owner").pending).toHaveLength(0);
  const [row] = await store.list("owner");
  if (!row) throw new Error("missing request");
  await service.decide("owner", row.id, "allow_once");
  const running = invoke();
  for (
    let attempt = 0;
    attempt < 20 && broker.statusFor("owner").pending.length === 0;
    attempt += 1
  )
    await Bun.sleep(1);
  const operation = broker.nextDesktopOperation()?.operations[0];
  if (!operation) throw new Error("missing operation");
  broker.resolveDesktopOperation({
    operationId: operation.operationId,
    ok: true,
    result: { saved: true },
  });
  await expect(running).resolves.toEqual({ saved: true });
  await expect(invoke()).resolves.toEqual({ saved: true });
  expect(broker.statusFor("owner").pending).toHaveLength(0);
  broker.revokeGrant("folder", "owner");
  await expect(invoke()).rejects.toThrow("no longer available");
});

test("owner inbox exposes sanitized context and rejects another owner's decisions", async () => {
  const store = storeFixture();
  const service = serviceModule.createApprovalService(store);
  await expect(
    service.gate({
      ...candidate,
      args: {
        token: "secret-value",
        content: "private-body",
        command: "API_TOKEN=credential echo ok",
      },
    }),
  ).rejects.toThrow();
  const routesFor = (owner: string) =>
    createApprovalRoutes(service, async (ctx, next) => {
      ctx.set("actor", {
        id: owner,
        email: `${owner}@example.com`,
        role: "user",
      });
      await next();
    });
  const own = routesFor("owner");
  const other = routesFor("intruder");
  const response = await own.request("/");
  expect(response.status).toBe(200);
  const body = await response.text();
  expect(body).not.toContain("secret-value");
  // The owner approves the body, so the owner's own inbox shows it; secrets stay hidden.
  expect(body).toContain("private-body");
  expect(body).not.toContain("credential");
  expect(body).not.toContain("continuation");
  const [row] = await store.list("owner");
  if (!row) throw new Error("missing request");
  const result = await other.request(`/${row.id}/decision`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ decision: "allow_once" }),
  });
  expect(result.status).toBe(404);
  expect((await store.get("owner", row.id)).status).toBe("pending");
  expect(await (await other.request("/")).json()).toMatchObject({
    requests: [],
    rules: [],
  });
});

for (const [serverId, toolName, origin, parent, path] of [
  [
    "lasuite-docs",
    "create_document",
    "https://docs.atlas.test",
    "parent",
    "/docs/",
  ],
  [
    "lasuite-drive",
    "upload_file",
    "https://fichiers.atlas.test",
    "folder",
    "/explorer/items/",
  ],
] as const) {
  test(`#1049 · ${serverId} propose la destination résolue de chaque homonyme avant décision uniquement`, async () => {
    const store = storeFixture();
    const service = serviceModule.createApprovalService(
      store,
      undefined,
      undefined,
      {
        docsOrigin: "https://docs.atlas.test",
        driveOrigin: "https://fichiers.atlas.test",
      },
    );
    const target = {
      serverId,
      toolName,
      url: `${origin}/external_api/v1.0`,
      effect: "write",
    };
    const content = `${"x".repeat(2_000)}Fin du compte rendu`;
    const open = async (
      id: unknown,
      destination: unknown = target,
      resolved = true,
    ) => {
      const args = {
        title: "Compte rendu",
        content,
        [`${parent}Id`]: id,
        ...(resolved
          ? {
              [`${parent}Title`]: "Comité",
              [`${parent}Access`]: "Deux personnes",
            }
          : {}),
      };
      return store.open(
        approvalAction({
          ...candidate,
          scope: serverId,
          toolRef: `${serverId}/${toolName}`,
          args,
          target: destination,
          continuation: {
            ...context,
            toolCallId: crypto.randomUUID(),
            args: { ...args, suiteDestinationUrl: "https://autre.test/" },
          },
        }),
      );
    };
    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    const a = await open(first);
    const b = await open(second);
    // Racine, ancienne demande sans lecture, faux identifiant, autre API.
    const root = await open(null);
    await open(first, target, false);
    await open(`${first}/../${second}`);
    await open(first, null);
    await open(first, {
      ...target,
      url: "https://ancien.test/external_api/v1.0",
    });
    await open(first, { ...target, url: `${target.url}?token=secret` });
    await open(first, { ...target, toolName: "read_file" });
    await open(first, { ...target, serverId: "autre" });

    const liens = async (s = service) =>
      (await s.inbox("owner")).requests.flatMap(({ id, action }) =>
        action.suiteDestinationUrl ? [[id, action.suiteDestinationUrl]] : [],
      );
    // #1284. Le lien du parent reste celui de la carte. Seule la création
    // Docs sous parent montre le texte long, jamais Fichiers ni la racine.
    const cards = (await service.inbox("owner")).requests;
    expect(cards.find(({ id }) => id === a.id)?.action.args).toEqual(
      serverId === "lasuite-docs"
        ? a.action.args
        : approvalPreview(a.action.args),
    );
    expect(cards.find(({ id }) => id === root.id)?.action.args).toEqual(
      approvalPreview(root.action.args),
    );
    expect(await liens()).toEqual([
      [a.id, `${origin}${path}${first}/`],
      [b.id, `${origin}${path}${second}/`],
    ]);
    expect(await liens(serviceModule.createApprovalService(store))).toEqual([]);
    expect((await service.inbox("intruder")).requests).toEqual([]);
    expect((await store.get("owner", a.id)).action).toEqual(a.action);
    await store.decide("owner", a.id, "deny");
    await store.decide("owner", b.id, "allow_once");
    expect(await liens()).toEqual([]);
  });
}

test("#1282 · seule une création Docs confirmée sur l’instance actuelle reçoit son origine", async () => {
  const store = storeFixture();
  const origin = "https://docs.atlas.test";
  const service = (docsOrigin?: string) =>
    serviceModule.createApprovalService(store, undefined, undefined, {
      docsOrigin,
    });
  const target = {
    serverId: "lasuite-docs",
    toolName: "create_document",
    url: `${origin}/external_api/v1.0`,
    effect: "write",
  };
  const row = await store.open(
    approvalAction({
      ...candidate,
      scope: target.serverId,
      toolRef: "lasuite-docs/create_document",
      args: { parentId: crypto.randomUUID() },
      target,
      continuation: { ...context, args: { docsOrigin: "https://autre.test" } },
    }),
  );
  const receipt = async (instance = service(origin)) =>
    (await instance.inbox("owner")).requests[0];
  expect((await receipt())?.action).not.toHaveProperty("docsOrigin");
  await store.decide("owner", row.id, "allow_once");
  await store.consume("owner", row.id, row.action.actionDigest);
  const success = { content: "Contenu privé du reçu" };
  await store.saveResult("owner", row.id, success);
  expect((await receipt())?.action).not.toHaveProperty("docsOrigin");
  await store.finish("owner", row.id);
  const confirmed = await receipt();
  expect(confirmed?.action.docsOrigin).toBe(origin);
  expect(JSON.stringify(confirmed)).not.toContain(success.content);
  expect(JSON.stringify(confirmed)).not.toContain("https://autre.test");
  expect((await receipt(service()))?.action).not.toHaveProperty("docsOrigin");
  expect(
    (await receipt(service("https://nouvelle.atlas.test")))?.action,
  ).not.toHaveProperty("docsOrigin");
  expect((await service(origin).inbox("intruder")).requests).toEqual([]);

  const completed = await store.get("owner", row.id);
  const { action } = completed;
  // La racine n'a pas de parent à résoudre.
  store.list = async () => [{ ...completed, action: { ...action, args: {} } }];
  expect((await receipt())?.action.docsOrigin).toBe(origin);
  // Chaque incohérence suffit, même si les autres traces du succès subsistent.
  const changes: Partial<ApprovalRecord>[] = [
    { decision: null },
    { decision: "deny" },
    { decision: "handled" },
    { decision: "allow_always" },
    { decision: "allow_conversation" },
    { consumedAt: null },
    { result: null },
    { result: { ...success, error: "Échec" } },
    { result: { ...success, deploymentRefusal: true } },
    { action: { ...action, effect: "read" } },
    { action: { ...action, scope: "autre" } },
    { action: { ...action, toolRef: "lasuite-docs/read_document" } },
    ...[
      { ...target, url: `${target.url}?autre` },
      { ...target, effect: "read" },
      { ...target, toolName: "read_document" },
      { ...target, serverId: "lasuite-drive" },
    ].map((target) => ({ action: { ...action, target } })),
  ];
  store.list = async () =>
    changes.map((change) => ({ ...completed, ...change }));
  const { requests } = await service(origin).inbox("owner");
  expect(requests).toHaveLength(changes.length);
  for (const request of requests)
    expect(request.action).not.toHaveProperty("docsOrigin");
});

test.each(["messagerie/send_mail", "messagerie/create_draft"])(
  "#1286 · %s lie l'adresse à la décision et permet de refuser une ancienne carte",
  async (toolRef) => {
    const store = storeFixture();
    const service = serviceModule.createApprovalService(store);
    const action = {
      ...candidate,
      toolRef,
      scope: "messagerie",
      continuation: context,
    };
    const first = approvalAction({ ...action, mailSender: "A@ministere.test" });
    const other = approvalAction({ ...action, mailSender: "a@ministere.test" });
    expect(first.actionDigest).not.toBe(other.actionDigest);
    const legacy = await store.open(approvalAction(action));
    expect(
      (await service.inbox("owner")).requests[0]?.action,
    ).not.toHaveProperty("mailSender");
    await expect(
      service.decide("owner", legacy.id, "allow_once"),
    ).rejects.toThrow();
    expect((await service.decide("owner", legacy.id, "deny")).status).toBe(
      "denied",
    );
  },
);

test("lien Docs sur la carte de courriel : corps seul, avant la coupe, sans divulguer le lien", async () => {
  const store = storeFixture();
  const origin = "https://docs.atlas.test";
  const path = "/docs/38d0e636-d756-438b-9888-d9ba1cd21b97/";
  const link = origin + path;
  const service = serviceModule.createApprovalService(
    store,
    undefined,
    undefined,
    { docsOrigin: origin },
  );
  const open = async (toolRef: string, args: Record<string, unknown>) =>
    store.open(
      approvalAction({
        ...candidate,
        toolRef,
        args,
        target: null,
        continuation: { ...context, toolCallId: crypto.randomUUID(), args },
      }),
    );
  const draft = "messagerie/create_draft";
  const long = await open(draft, {
    to: ["ines@atlas.test"],
    cc: ["marc@atlas.test"],
    body: `${"x".repeat(2200)} ${link}?token=confidentiel`,
  });
  const first = await service.inbox("owner");
  expect(first.requests[0]?.action).toMatchObject({
    linksToDocs: true,
    args: { to: ["ines@atlas.test"], cc: ["marc@atlas.test"] },
  });
  expect(JSON.stringify(first)).not.toContain(origin);
  expect(JSON.stringify(first)).not.toContain("confidentiel");
  expect(await service.inbox("owner")).toEqual(first);
  expect((await service.inbox("intruder")).requests).toEqual([]);
  expect((await store.get("owner", long.id)).action).toEqual(long.action);
  const unconfigured = serviceModule.createApprovalService(store);
  expect(
    (await unconfigured.inbox("owner")).requests[0]?.action,
  ).not.toHaveProperty("linksToDocs");
  await store.decide("owner", long.id, "deny");
  const reply = await open("microsoft-365/create_draft", {
    replyToMessageId: "AB12",
    body: `Lire (${link}#titre).`,
  });
  const send = await open("messagerie/send_mail", {
    body: `Voir https://DOCS.atlas.test:443${path}?page=2`,
  });
  const nbsp = await open(draft, { body: `Voir\u00a0${link}\u00a0ici` });
  const narrow = await open(draft, { body: `Voir\u202f${link}\u202fici` });
  await open("another/create_draft", { body: link });
  await open(draft, {
    subject: link,
    to: [link],
    cc: [link],
    linksToDocs: true,
    body: "Bonjour",
  });
  for (const body of [
    null,
    { url: link },
    `http://docs.atlas.test${path}`,
    `https://docs.atlas.test.evil.test${path}`,
    `${origin}:8443${path}`,
    `https://user@docs.atlas.test${path}`,
    `${link}autre`,
    `${origin}/docs/invalide/`,
    "https://[",
    `https://autre.test/?url=${link}`,
    `texte${link}`,
    "https://autre.test/ ".repeat(1001) + link,
    "https://autre.test/\u202f".repeat(1001) + link,
  ])
    await open(draft, { body });
  const { requests } = await service.inbox("owner");
  expect(requests.filter((r) => r.action.linksToDocs).map((r) => r.id)).toEqual(
    [reply.id, send.id, nbsp.id, narrow.id],
  );
});

test.each(["messagerie", "microsoft-365"])(
  "#1151 · seul le titulaire du brouillon enregistré dans %s garde le rappel Docs",
  async (scope) => {
    const store = storeFixture();
    const origin = "https://docs.atlas.test";
    const inbox = (docsOrigin = origin, owner = "owner") =>
      serviceModule
        .createApprovalService(store, undefined, undefined, { docsOrigin })
        .inbox(owner);
    const args = {
      body: `${"x".repeat(2200)} ${origin}/docs/${crypto.randomUUID()}/`,
    };
    const continuation = {
      ...context,
      toolName: `mcp__${scope}__create_draft`,
      args,
    };
    const row = await store.open(
      approvalAction({
        ...candidate,
        scope,
        toolRef: `${scope}/create_draft`,
        args,
        continuation,
        target: null,
      }),
    );
    const card = async () => (await inbox()).requests[0];
    expect((await card())?.action.linksToDocs).toBe(true);
    await store.decide("owner", row.id, "allow_once");
    expect((await card())?.action).not.toHaveProperty("linksToDocs");
    await store.consume("owner", row.id, row.action.actionDigest);
    const text = "Identifiant privé du brouillon";
    const success = { content: markUntrusted(text, "connector result") };
    await store.saveResult("owner", row.id, success);
    expect((await card())?.action).not.toHaveProperty("linksToDocs");
    await store.finish("owner", row.id);
    const receipt = await card();
    expect(receipt?.action.linksToDocs).toBe(true);
    // #1309. Les anciens reçus gardent le rappel sans nouvelle attestation.
    expect(receipt?.result).not.toHaveProperty("draftSaved");
    expect(await card()).toEqual(receipt);
    expect((await inbox(origin, "intruder")).requests).toEqual([]);
    // Changer d'instance retire le seul booléen, sans dévoiler le lien
    // hors aperçu ni le contenu du reçu.
    const other = (await inbox("https://autre.test")).requests[0];
    expect(receipt).toEqual({
      ...other,
      action: { ...other?.action, linksToDocs: true },
    });
    expect(JSON.stringify(receipt)).not.toContain(origin);
    expect(JSON.stringify(receipt)).not.toContain(text);

    const completed = await store.get("owner", row.id);
    const { action } = completed;
    const direct = (isError: boolean) => ({
      content: JSON.stringify({ text, isError }),
    });
    const changes: Partial<ApprovalRecord>[] = [
      { decision: "deny" },
      { decision: "handled" },
      { consumedAt: null },
      { ownerUserId: "other" },
      { result: null },
      { result: { ...success, error: "Échec" } },
      { result: { ...success, deploymentRefusal: true } },
      { result: { content: text } },
      { result: { content: markUntrusted(text, "connector error") } },
      { result: direct(true) },
      { action: { ...action, actorId: "other" } },
      { action: { ...action, scope: "other" } },
      { action: { ...action, threadId: "other" } },
      { action: { ...action, toolCallId: "other" } },
      { action: { ...action, toolRef: "messagerie/send_mail" } },
    ];
    store.list = async () => [
      { ...completed, decision: "allow_always", result: direct(false) },
      { ...completed, decision: "allow_conversation" },
      ...changes.map((change) => {
        const row = { ...completed, ...change };
        if (row.result) row.result = { ...row.result, draftSaved: true };
        return row;
      }),
    ];
    const { requests } = await inbox();
    expect(requests.map((r) => r.action.linksToDocs)).toEqual([
      true,
      true,
      ...changes.map(() => undefined),
    ]);
    for (const request of requests) {
      expect(request.result ?? {}).not.toHaveProperty("draftSaved");
    }
  },
);

test.each(["messagerie", "microsoft-365"])(
  "#1309 · reçu privé pour %s, sans déduire le succès d'un accord ou d'un texte",
  async (scope) => {
    const origin = "https://docs.atlas.test";
    const body = `${origin}/docs/${crypto.randomUUID()}/`;
    const text = "Identifiant privé";
    const success = { text, isError: false };
    const error = { text: JSON.stringify({ draftSaved: true }), isError: true };
    for (const [direct, output, saved, link] of [
      [false, markUntrusted(text, "connector result"), true, true],
      [false, markUntrusted(text, "connector error"), false, true],
      [false, JSON.stringify(success), false, false],
      [true, success, true, false],
      [true, error, false, true],
    ] as const) {
      const store = storeFixture();
      const service = () =>
        serviceModule.createApprovalService(store, undefined, undefined, {
          docsOrigin: origin,
        });
      const args = { body: link ? body : "Sans lien" };
      const draft = {
        ...candidate,
        scope,
        toolRef: `${scope}/create_draft`,
        args,
        continuation: {
          ...context,
          toolName: `mcp__${scope}__create_draft`,
          args,
        },
        target: null,
      };
      const row = await store.open(approvalAction(draft));
      await store.decide("owner", row.id, "allow_once");
      if (direct) {
        const grant = await service().gate(draft);
        if (!grant) throw new Error("Accord absent");
        await grant.complete(output);
      } else {
        await service().resume("owner", row.id, {
          validate: async () => row.action,
          execute: async () => output,
          continue: async ({ result }) => {
            expect(result).not.toHaveProperty("draftSaved");
          },
        });
      }
      const [receipt] = (await service().inbox("owner")).requests;
      expect(receipt?.status).toBe("completed");
      if (saved) expect(receipt?.result).toHaveProperty("draftSaved", true);
      else expect(receipt?.result).not.toHaveProperty("draftSaved");
      expect(receipt?.action.linksToDocs).toBe(
        link && saved ? true : undefined,
      );
      expect(JSON.stringify(receipt)).not.toContain(text);
      expect((await service().inbox("other")).requests).toEqual([]);
    }
  },
);

test("la boîte et la fin des reprises Grist exigent l'organisation exacte, y compris pour les anciennes cartes", async () => {
  const store = storeFixture();
  const open = (toolCallId: string, gristOrganizationId?: string) =>
    store.open(
      approvalAction({
        ...candidate,
        toolRef: GRIST_UPDATE,
        scope: "grist",
        gristOrganizationId,
        continuation: { ...context, toolName: GRIST_UPDATE_TOOL, toolCallId },
      }),
    );
  const visible = await open("accessible", "pilotage");
  const other = await open("autre", "finances");
  await open("ancienne");
  await store.decide("owner", other.id, "allow_once");
  await store.consume("owner", other.id, other.action.actionDigest);
  await store.saveResult("owner", other.id, {
    content: "reçu réservé aux finances",
    gristUpdate: "confirmed",
  });

  const reads: string[] = [];
  const service = serviceModule.createApprovalService(
    store,
    undefined,
    undefined,
    {
      gristOrganizationsOf: async (owner, thread) => {
        reads.push(`${owner}/${thread}`);
        return ["pilotage"];
      },
    },
  );
  const { requests } = await service.inbox("owner");
  expect(requests.map((request) => request.id)).toEqual([visible.id]);
  expect(reads).toEqual(["owner/thread"]);
  await service.abandon("owner", other.id, "interruption", {
    continue: async ({ result }) => {
      expect(result).toEqual({
        content: GRIST_RECEIPT_UNAVAILABLE,
        error: GRIST_RECEIPT_UNAVAILABLE,
      });
    },
  });
  expect(reads).toEqual(["owner/thread", "owner/thread"]);
  expect((await store.get("owner", other.id)).result?.gristUpdate).toBe(
    "confirmed",
  );
});

test("an approved action whose re-check refuses tells the Bot and continues the conversation", async () => {
  const store = storeFixture();
  const service = serviceModule.createApprovalService(store);
  await expect(service.gate(candidate)).rejects.toThrow();
  const [row] = await store.list("owner");
  if (!row) throw new Error("missing request");
  await service.decide("owner", row.id, "allow_once");
  let effects = 0;
  const continued: { result: { content: string; error?: string } }[] = [];
  await service.resume("owner", row.id, {
    validate: async () => {
      throw new ApprovalRefusedError(
        "That computer tool is no longer available.",
      );
    },
    execute: async () => {
      effects += 1;
    },
    continue: async (input) => {
      continued.push(input);
    },
  });
  expect(effects).toBe(0);
  expect(continued).toHaveLength(1);
  expect(continued[0]?.result.error).toContain(
    "That computer tool is no longer available.",
  );
  expect((await store.get("owner", row.id)).status).toBe("completed");
});

test("an approved action whose target changed tells the Bot and continues the conversation", async () => {
  const store = storeFixture();
  const service = serviceModule.createApprovalService(store);
  await expect(service.gate(candidate)).rejects.toThrow();
  const [row] = await store.list("owner");
  if (!row) throw new Error("missing request");
  await service.decide("owner", row.id, "allow_once");
  let effects = 0;
  const continued: { result: { content: string; error?: string } }[] = [];
  await service.resume("owner", row.id, {
    validate: async () =>
      approvalAction({
        ...candidate,
        target: { ref: "e1", name: "Delete", snapshotId: 8 },
      }),
    execute: async () => {
      effects += 1;
    },
    continue: async (input) => {
      continued.push(input);
    },
  });
  expect(effects).toBe(0);
  expect(continued[0]?.result.error).toContain("changed");
  expect((await store.get("owner", row.id)).status).toBe("completed");
});

test("an always-allowed action whose rule was revoked before it ran tells the Bot and continues", async () => {
  const store = storeFixture();
  const service = serviceModule.createApprovalService(store);
  await expect(service.gate(candidate)).rejects.toThrow();
  const [row] = await store.list("owner");
  if (!row) throw new Error("missing request");
  await service.decide("owner", row.id, "allow_always");
  const [rule] = await store.rules("owner");
  if (!rule) throw new Error("missing rule");
  await service.revoke("owner", rule.id);
  let effects = 0;
  const continued: { result: { content: string; error?: string } }[] = [];
  await service.resume("owner", row.id, {
    validate: async (action) => action,
    execute: async () => {
      effects += 1;
    },
    continue: async (input) => {
      continued.push(input);
    },
  });
  expect(effects).toBe(0);
  expect(continued).toHaveLength(1);
  expect(continued[0]?.result.error).toBeDefined();
  expect((await store.get("owner", row.id)).status).toBe("completed");
});

test("an approval preview shows what will be typed, written or sent, and still hides secrets", async () => {
  const { approvalPreview } = await import("../src/approvals/types");
  const { approvalFields } = await import("../src/delivery/opentag");
  // computer_type, file writes, and a chat message: the payload is the thing being approved.
  expect(
    approvalPreview({ ref: "e4", text: "transfer $5,000 to acct 991" }),
  ).toEqual({
    ref: "e4",
    text: "transfer $5,000 to acct 991",
  });
  expect(
    approvalPreview({ path: "notes.md", content: "rm -rf ~" }),
  ).toMatchObject({
    content: "rm -rf ~",
  });
  expect(
    approvalFields(
      approvalPreview({ channel: "C1", text: "We are shipping today" }),
    ),
  ).toContainEqual({ label: "Text", value: "We are shipping today" });
  // Secrets stay hidden by key and inside values.
  expect(
    approvalPreview({
      password: "hunter2",
      apiToken: "abc",
      note: "token=xyz1",
    }),
  ).toEqual({
    password: "[private value]",
    apiToken: "[private value]",
    note: "token=[private value]",
  });
});

test("an approval preview cuts a long value between characters, not inside an emoji", async () => {
  const { approvalPreview } = await import("../src/approvals/types");
  const { approvalFields } = await import("../src/delivery/opentag");
  const hasLoneSurrogate = (text: string) =>
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(
      text,
    );
  // Each cut lands between the two halves of the emoji that follows the letters.
  const long = `${"a".repeat(1998)}😀${"b".repeat(100)}`;
  const preview = approvalPreview(long) as string;
  expect(hasLoneSurrogate(preview)).toBe(false);
  expect(preview).toBe(`${"a".repeat(1998)}…`);

  const field = approvalFields({
    text: `${"a".repeat(298)}😀${"b".repeat(10)}`,
  });
  expect(hasLoneSurrogate(field[0]?.value ?? "")).toBe(false);
  expect(field[0]?.value).toBe(`${"a".repeat(298)}…`);
});

test("an approved action interrupted before its result was saved continues the conversation once, without repeating", async () => {
  const store = storeFixture();
  const service = serviceModule.createApprovalService(store);
  await expect(service.gate(candidate)).rejects.toThrow();
  const [row] = await store.list("owner");
  if (!row) throw new Error("missing request");
  await service.decide("owner", row.id, "allow_once");
  // The process that took it started the action and stopped before saving what happened.
  expect(await store.consume("owner", row.id, row.action.actionDigest)).toBe(
    true,
  );
  let effects = 0;
  const continued: { result: { content: string; error?: string } }[] = [];
  const dependencies = {
    validate: async (action: ApprovalAction) => action,
    execute: async () => {
      effects += 1;
    },
    continue: async (input: {
      result: { content: string; error?: string };
    }) => {
      continued.push(input);
    },
  };
  // Two replicas pick it up: the Bot hears once that the outcome is unknown, and nothing reruns.
  await Promise.all([
    service.resume("owner", row.id, dependencies),
    service.resume("owner", row.id, dependencies),
  ]);
  expect(effects).toBe(0);
  expect(continued).toHaveLength(1);
  expect(continued[0]?.result.error).toContain("outcome is unknown");
  expect((await store.get("owner", row.id)).status).toBe("completed");
});

test("an approved action the deployment no longer allows is not carried out, and is final", async () => {
  const store = storeFixture();
  const service = serviceModule.createApprovalService(store);
  await expect(service.gate(candidate)).rejects.toThrow();
  const [row] = await store.list("owner");
  if (!row) throw new Error("missing request");
  await service.decide("owner", row.id, "allow_once");
  let effects = 0;
  const continued: unknown[] = [];
  await service.resume("owner", row.id, {
    refusal: async () => "Use Bots is turned off for you.",
    validate: async (action: ApprovalAction) => action,
    execute: async () => {
      effects += 1;
    },
    continue: async (input: unknown) => {
      continued.push(input);
    },
  });
  // Checked before the action: with Use Bots off nothing runs, and the Bot cannot answer either.
  expect(effects).toBe(0);
  expect(continued).toEqual([]);
  const stored = await store.get("owner", row.id);
  expect(stored.status).toBe("completed");
  expect(stored.result?.error).toContain("Use Bots is turned off");
});

test("un refus de déploiement ne clôt pas un accord pris pendant la vérification", async () => {
  const store = storeFixture();
  const service = serviceModule.createApprovalService(store);
  await expect(service.gate(candidate)).rejects.toThrow();
  const [row] = await store.list("owner");
  if (!row) throw new Error("missing request");
  await service.decide("owner", row.id, "allow_once");
  const unexpected = async () => {
    throw new Error("La reprise doit laisser la main à l'appel en cours.");
  };
  await service.resume("owner", row.id, {
    refusal: async () => {
      expect(
        await store.consume("owner", row.id, row.action.actionDigest),
      ).toBe(true);
      return "Use Bots is turned off for you.";
    },
    validate: unexpected,
    execute: unexpected,
    continue: unexpected,
  });
  const stored = await store.get("owner", row.id);
  expect(stored.status).toBe("consumed");
  expect(stored.result).toBeNull();
});

test("a permanent failure during the re-check is an answer for the Bot, not a retry", async () => {
  const store = storeFixture();
  const service = serviceModule.createApprovalService(store);
  await expect(service.gate(candidate)).rejects.toThrow();
  const [row] = await store.list("owner");
  if (!row) throw new Error("missing request");
  await service.decide("owner", row.id, "allow_once");
  const continued: { result: { error?: string } }[] = [];
  await service.resume("owner", row.id, {
    // A saved argument that no longer parses: the same on every try.
    validate: async () => {
      z.object({ url: z.string() }).parse({ url: 7 });
      throw new Error("unreachable");
    },
    execute: async () => undefined,
    continue: async (input: { result: { error?: string } }) => {
      continued.push(input);
    },
  });
  expect(continued).toHaveLength(1);
  expect(continued[0]?.result.error).toContain("Not done");
});

test("an approved action that ran out of tries tells the Bot once, across replicas", async () => {
  const store = storeFixture();
  const service = serviceModule.createApprovalService(store);
  await expect(service.gate(candidate)).rejects.toThrow();
  const [row] = await store.list("owner");
  if (!row) throw new Error("missing request");
  await service.decide("owner", row.id, "allow_once");
  const continued: { result: { error?: string } }[] = [];
  const dependencies = {
    validate: async (action: ApprovalAction) => action,
    execute: async () => undefined,
    continue: async (input: { result: { error?: string } }) => {
      continued.push(input);
    },
  };
  await Promise.all([
    service.abandon(
      "owner",
      row.id,
      "the platform was unreachable",
      dependencies,
    ),
    service.abandon(
      "owner",
      row.id,
      "the platform was unreachable",
      dependencies,
    ),
  ]);
  expect(continued).toHaveLength(1);
  expect(continued[0]?.result.error).toContain("could not be carried out");
  expect((await store.get("owner", row.id)).status).toBe("completed");
});

test("après consommation de l'accord, l'abandon signale un résultat inconnu", async () => {
  const store = storeFixture();
  const service = serviceModule.createApprovalService(store);
  await expect(service.gate(candidate)).rejects.toThrow();
  const [row] = await store.list("owner");
  if (!row) throw new Error("missing request");
  await service.decide("owner", row.id, "allow_once");
  expect(await store.consume("owner", row.id, row.action.actionDigest)).toBe(
    true,
  );
  const continued: unknown[] = [];
  await service.abandon("owner", row.id, "the platform was unreachable", {
    continue: async ({ result }) => {
      continued.push(result);
    },
  });
  const stored = await store.get("owner", row.id);
  expect(stored.status).toBe("completed");
  expect(stored.result?.error).toBe(serviceModule.OUTCOME_UNKNOWN);
  expect(continued).toEqual([stored.result]);
});

test.each([
  [
    "a connector removed after approval",
    () => new CatalogueEntryUnknownError("gmail"),
  ],
  [
    "a private-share check waiting again",
    () =>
      new HeadlessToolSuspension("Waiting for your decision.", {
        kind: "approval",
        approvalId: "share-1",
      }),
  ],
])("%s is an answer for the Bot, not a retry", async (_name, failure) => {
  const store = storeFixture();
  const service = serviceModule.createApprovalService(store);
  await expect(service.gate(candidate)).rejects.toThrow();
  const [row] = await store.list("owner");
  if (!row) throw new Error("missing request");
  await service.decide("owner", row.id, "allow_once");
  const continued: { result: { error?: string } }[] = [];
  await service.resume("owner", row.id, {
    validate: async () => {
      throw failure();
    },
    execute: async () => undefined,
    continue: async (input: { result: { error?: string } }) => {
      continued.push(input);
    },
  });
  expect(continued).toHaveLength(1);
  expect(continued[0]?.result.error).toContain("Not done");
});

test("a request body that is not JSON answers 400, not a 500 with the parser's message", async () => {
  const routes = createApprovalRoutes(
    {} as serviceModule.ApprovalService,
    async (ctx, next) => {
      ctx.set("actor", {
        id: "owner",
        email: "owner@example.com",
        role: "user",
      });
      await next();
    },
  );
  for (const [method, path] of [
    ["PATCH", "/preferences"],
    ["POST", "/rules"],
  ]) {
    const response = await routes.request(path, { method, body: "{oops" });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: "Supply a valid request.",
      code: "request.invalid",
      params: {},
    });
  }
});

test("la boîte des validations rend le rangement Notion et la reprise vérifie son nom", async () => {
  const store = storeFixture();
  const service = serviceModule.createApprovalService(store);
  const write = {
    ...candidate,
    toolRef: "notion/notion-create-pages",
    scope: "notion",
    notionDestination: { kind: "database" as const, title: "Comptes rendus" },
  };
  await store.open(approvalAction(write));
  const [record] = (await service.inbox("owner")).requests;
  expect(record?.action.notionDestination).toEqual(write.notionDestination);
  expect(
    approvalAction({ ...write, notionDestination: { kind: "unknown" } })
      .actionDigest,
  ).not.toBe(approvalAction(write).actionDigest);
});

/*
 * #650 : la reprise d'un déplacement ou d'une copie de page Notion relit la destination. Si elle a
 * changé depuis l'accord (une autre page, un autre titre), l'empreinte n'est plus la même : l'action
 * est refusée, et rien ne part. La même destination passe.
 */
test.each([
  [
    "notion/notion-move-pages",
    {
      page_or_database_ids: ["0123456789abcdef0123456789abcdef"],
      new_parent: { page_id: "fedcba98-7654-3210-abcd-0123456789ab" },
    },
    { kind: "page" as const, title: "Équipe" },
    { kind: "page" as const, title: "Public" },
  ],
  [
    "notion/notion-duplicate-page",
    { page_id: "fedcba98-7654-3210-abcd-0123456789ab" },
    { kind: "copy" as const, title: "Budget" },
    { kind: "unknown" as const },
  ],
])(
  "%s : une destination changée entre l'accord et la reprise est refusée",
  async (toolRef, args, approved, changed) => {
    const store = storeFixture();
    const service = serviceModule.createApprovalService(store);
    const write = {
      ...candidate,
      toolRef,
      scope: "notion",
      args,
      target: null,
      notionDestination: approved,
    };
    await expect(service.gate(write)).rejects.toMatchObject({
      name: "HeadlessToolSuspension",
    });
    const [row] = await store.list("owner");
    if (!row) throw new Error("missing request");
    expect(row.action.notionDestination).toEqual(approved);
    await service.decide("owner", row.id, "allow_once");
    await expect(
      service.gate({ ...write, notionDestination: changed }),
    ).rejects.toThrow("The approved action has changed.");
    const allowed = await service.gate(write);
    expect(typeof allowed?.complete).toBe("function");
  },
);

test("la reprise remet au modèle la seule modification Grist autorisée sans exposer celle d'un autre service", async () => {
  for (const autorise of [true, false]) {
    const store = storeFixture();
    const appel = (id: string, valeur: string) => ({
      id,
      role: "assistant" as const,
      toolCalls: [
        {
          id,
          type: "function" as const,
          function: {
            name: GRIST_UPDATE_TOOL,
            arguments: JSON.stringify({ docId: valeur }),
          },
        },
      ],
    });
    const action = approvalAction({
      ...candidate,
      toolRef: GRIST_UPDATE,
      scope: "grist",
      gristOrganizationId: "RH",
      continuation: {
        ...context,
        toolName: GRIST_UPDATE_TOOL,
        args: { docId: "doc-actuel" },
        messages: [
          { id: "personne", role: "user", content: "Ma demande" },
          appel("autre", "doc-précédent"),
          {
            id: "réponse",
            role: "tool",
            toolCallId: "autre",
            content: "reçu-précédent",
          },
          appel(context.toolCallId, "doc-actuel"),
        ],
      },
    });
    const { id } = await store.open(action);
    await store.decide("owner", id, "allow_once");
    await store.consume("owner", id, action.actionDigest);
    await store.saveResult("owner", id, {
      content: "reçu-actuel",
      gristUpdate: "confirmed",
    });
    const service = serviceModule.createApprovalService(
      store,
      undefined,
      undefined,
      {
        gristOrganizationsOf: async () => (autorise ? ["RH"] : ["Autre"]),
      },
    );
    const interdit = async (): Promise<never> => {
      throw new Error("Un reçu enregistré ne se rejoue pas");
    };
    const suites: string[] = [];
    await service.resume("owner", id, {
      validate: interdit,
      execute: interdit,
      continue: async (suite) => {
        suites.push(JSON.stringify(suite));
      },
    });
    expect(suites).toHaveLength(1);
    expect(suites[0]).toContain("Ma demande");
    expect(suites[0]).not.toContain("doc-précédent");
    expect(suites[0]).not.toContain("reçu-précédent");
    expect(suites[0]?.includes("doc-actuel")).toBe(autorise);
    expect(suites[0]?.includes("reçu-actuel")).toBe(autorise);
    const saved = await store.get("owner", id);
    expect(saved.action).toEqual(action);
    expect(saved.result?.content).toBe("reçu-actuel");
  }
});

/*
 * #1151 : la carte d'un courriel qui cite un document Docs de l'instance demande l'accès de chacun
 * de ses destinataires. Seulement à sa titulaire, et seulement tant qu'il y a une diffusion à
 * décider : carte en attente, ou brouillon enregistré.
 */
test("#1151 · l'accès des destinataires aux documents Docs cités, sur la seule carte de sa titulaire", async () => {
  const store = storeFixture();
  const origin = "https://docs.atlas.test";
  const premier = "38d0e636-d756-438b-9888-d9ba1cd21b97";
  const second = "48d0e636-d756-438b-9888-d9ba1cd21b97";
  const service = serviceModule.createApprovalService(
    store,
    undefined,
    undefined,
    { docsOrigin: origin },
  );
  const open = async (toolRef: string, args: Record<string, unknown>) =>
    store.open(
      approvalAction({
        ...candidate,
        toolRef,
        scope: toolRef.split("/")[0] ?? "",
        args,
        target: null,
        continuation: { ...context, toolCallId: crypto.randomUUID(), args },
      }),
    );
  const corps = `Compte rendu : ${origin}/docs/${premier}/ et l'annexe ${origin}/docs/${second}/, rappel ${origin}/docs/${premier}/`;
  const brouillon = await open("messagerie/create_draft", {
    to: ["ines@atlas.test", "Marc <marc@atlas.test>"],
    cc: ["ines@atlas.test", "zoe@atlas.test"],
    subject: "CR",
    body: corps,
  });
  const sansLien = await open("messagerie/create_draft", {
    to: ["ines@atlas.test"],
    body: "Bonjour",
  });
  const reponse = await open("microsoft-365/create_draft", {
    replyToMessageId: "AB12",
    to: ["ines@atlas.test"],
    cc: ["zoe@atlas.test"],
    body: corps,
  });
  const neuf = await open("microsoft-365/create_draft", {
    replyToMessageId: null,
    to: ["ines@atlas.test"],
    body: corps,
  });
  const lus: unknown[] = [];
  const routesFor = (
    owner: string,
    accesDocs?: Parameters<typeof createApprovalRoutes>[2],
  ) =>
    createApprovalRoutes(
      service,
      async (ctx, next) => {
        ctx.set("actor", {
          id: owner,
          email: `${owner}@example.com`,
          role: "user",
        });
        await next();
      },
      accesDocs,
    );
  const lu = (owner = "owner") =>
    routesFor(owner, async (input) => {
      lus.push(input);
      return new Map([
        ["ines@atlas.test", "confirme"],
        ["Marc <marc@atlas.test>", "aucun"],
      ]);
    });
  const reponseHttp = await lu().request(`/${brouillon.id}/acces-docs`);
  expect(reponseHttp.status).toBe(200);
  expect(reponseHttp.headers.get("cache-control")).toContain("no-store");
  expect(await reponseHttp.json()).toEqual({
    destinataires: [
      { adresse: "ines@atlas.test", acces: "confirme" },
      { adresse: "Marc <marc@atlas.test>", acces: "aucun" },
      { adresse: "zoe@atlas.test", acces: "inconnu" },
    ],
    incomplet: false,
  });
  expect(lus).toEqual([
    {
      actorId: "owner",
      documentIds: [premier, second],
      adresses: ["ines@atlas.test", "Marc <marc@atlas.test>", "zoe@atlas.test"],
      signal: expect.any(AbortSignal),
    },
  ]);
  // Sans le magasin de Docs (instance sans Docs), chacun reste inconnu, sans rien lire.
  expect(
    await (
      await routesFor("owner").request(`/${brouillon.id}/acces-docs`)
    ).json(),
  ).toMatchObject({
    destinataires: [
      { acces: "inconnu" },
      { acces: "inconnu" },
      { acces: "inconnu" },
    ],
  });
  /*
   * Une réponse Outlook ne part qu'à l'expéditeur du message d'origine (`createReply` ignore `to`
   * et `cc`) : aucune adresse n'est comparée, rien n'est lu chez Docs (`lus` reste à un appel), et
   * la carte dit que les destinataires n'ont pas été vérifiés.
   */
  expect(
    await (await lu().request(`/${reponse.id}/acces-docs`)).json(),
  ).toEqual({ destinataires: [], incomplet: true });
  expect(await service.docsAVerifier("owner", reponse.id)).toEqual({
    documentIds: [premier, second],
    adresses: [],
    incomplet: true,
  });
  // `replyToMessageId: null` est un message neuf, comme pour le connecteur.
  expect(await service.docsAVerifier("owner", neuf.id)).toEqual({
    documentIds: [premier, second],
    adresses: ["ines@atlas.test"],
    incomplet: false,
  });
  expect(await service.docsAVerifier("owner", sansLien.id)).toBeNull();
  expect(
    (await lu("intruder").request(`/${brouillon.id}/acces-docs`)).status,
  ).toBe(404);
  // Refusée, la carte n'a plus de diffusion à décider.
  await store.decide("owner", brouillon.id, "deny");
  expect(
    await (await lu().request(`/${brouillon.id}/acces-docs`)).json(),
  ).toEqual({ destinataires: [], incomplet: false });
  expect(lus).toHaveLength(1);
});

test("#1151 · au-delà de cinq documents ou de vingt destinataires, la carte dit que la vérification est partielle", async () => {
  const store = storeFixture();
  const origin = "https://docs.atlas.test";
  const service = serviceModule.createApprovalService(
    store,
    undefined,
    undefined,
    { docsOrigin: origin },
  );
  const id = (n: number) =>
    `${String(n).padStart(8, "0")}-d756-438b-9888-d9ba1cd21b97`;
  const args = {
    to: Array.from({ length: 22 }, (_, n) => `p${n}@atlas.test`),
    body: Array.from({ length: 6 }, (_, n) => `${origin}/docs/${id(n)}/`).join(
      " ",
    ),
  };
  const request = await store.open(
    approvalAction({
      ...candidate,
      toolRef: "messagerie/send_mail",
      scope: "messagerie",
      args,
      target: null,
      continuation: { ...context, toolCallId: crypto.randomUUID(), args },
    }),
  );
  const cible = await service.docsAVerifier("owner", request.id);
  expect(cible?.documentIds).toHaveLength(serviceModule.MAX_DOCUMENTS_VERIFIES);
  expect(cible?.adresses).toHaveLength(
    serviceModule.MAX_DESTINATAIRES_VERIFIES,
  );
  expect(cible?.incomplet).toBe(true);
});
