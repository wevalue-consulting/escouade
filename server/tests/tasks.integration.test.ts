import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type BaseEvent,
  EventType,
  HttpAgent,
  type Message,
  type RunAgentInput,
} from "@ag-ui/client";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { ThreadBusyError } from "@openbot/toolkit/lease";
import {
  type RunnerLike,
  TurnStoppedError,
  TurnTimedOutError,
} from "@openbot/toolkit/run-turn";
import { and, eq, inArray, sql } from "drizzle-orm";
import { Hono } from "hono";
import { Observable } from "rxjs";
import { createActivityStore } from "../src/activity/activity";
import { createBotLifecycleStore } from "../src/agents/lifecycle";
import { createBotLifecycleRoutes } from "../src/agents/lifecycle-routes";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import { serverTurnAdmission } from "../src/agents/turn-admission";
import {
  createDecisionWaits,
  DECISION_KIND,
} from "../src/approvals/decision-waits";
import {
  createPersonResponseTick,
  type LanceurDesReprises,
  lanceurDesReprises,
} from "../src/approvals/person-response-sweep";
import { createApprovalQuestions } from "../src/approvals/questions";
import { waitForReplyInTranscript } from "../src/approvals/reply-in-transcript";
import {
  createApprovalResumeTick,
  purgeSettledResumes,
  RESUME_GAVE_UP_LINE,
} from "../src/approvals/resume-sweep";
import { createApprovalRoutes } from "../src/approvals/routes";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import { currentApprovalContext } from "../src/approvals/types";
import { createAuditStore, PERSON_INITIATOR } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { forgetTurn, recordTurnState } from "../src/channels/file-d-attente";
import { createChannelStore } from "../src/channels/routes";
import { createRunSources } from "../src/channels/run-source";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  approvalRequests,
  approvalTeamRules,
  approvalTeamSettings,
  auditEvents,
  botTasks,
  channelAgents,
  channelMemberships,
  channels,
  channelThreads,
  proactiveSettings,
  proactiveSuggestions,
  users,
  workItems,
} from "../src/db/schema";
import { createOpenTagTransport } from "../src/delivery/opentag";
import { createDeliveryWebhookRoutes } from "../src/delivery/routes";
import { createDeliveryScopes } from "../src/delivery/scope";
import { createPeopleStore } from "../src/people/store";
import type { AttentionResponse } from "../src/proactive/contracts";
import { createProactiveStore } from "../src/proactive/store";
import type { ResponsibilityStore } from "../src/responsibilities/types";
import { ThreadNotFoundError } from "../src/runtime/local-thread-platform";
import { createTaskRoutes } from "../src/tasks/routes";
import { createTaskRunner } from "../src/tasks/runner";
import { PROACTIVE_TASK_KIND } from "../src/tasks/state";
import { createTaskStore } from "../src/tasks/store";
import { createTaskTurn } from "../src/tasks/turn";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { laisseEnFile } from "./support/reprises-en-file";

/**
 * Tasks through the paths a person's Start takes: the real stores, the real work queue, the real
 * turn runner and the real approval gate against PostgreSQL. The model is the only fake, a scripted
 * AG-UI agent that answers, calls a tool or errors as a real one would; the mail app it writes to is
 * a connector fake at the tool boundary, behind the same approval gate a granted app's call meets.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const channelStore = createChannelStore(
  database,
  profileStore,
  createThreadIdentity("test-deployment"),
);
const proactive = createProactiveStore(database);
const queue = createWorkQueue(database);
const approvalStore = createApprovalStore(database);
const approvalService = createApprovalService(approvalStore);
const taskStore = createTaskStore(database);
const prefix = `tasks-${randomUUID()}`;
const people: string[] = [];
const bots: string[] = [];

const actorFor = async (id: string): Promise<AgentActor> => ({
  id,
  role: "user",
});

/* ------------------------------------------------------------------------------------------------
 * The model: a scripted AG-UI agent, one script for the test running now.
 * ---------------------------------------------------------------------------------------------- */

const lifecycle = (input: RunAgentInput, body: BaseEvent[]) =>
  [
    {
      type: EventType.RUN_STARTED,
      threadId: input.threadId,
      runId: input.runId,
    },
    ...body,
    {
      type: EventType.RUN_FINISHED,
      threadId: input.threadId,
      runId: input.runId,
    },
  ] as BaseEvent[];
const reply = (input: RunAgentInput, text: string) =>
  lifecycle(input, [
    {
      type: EventType.TEXT_MESSAGE_START,
      messageId: "reply",
      role: "assistant",
    },
    { type: EventType.TEXT_MESSAGE_CONTENT, messageId: "reply", delta: text },
    { type: EventType.TEXT_MESSAGE_END, messageId: "reply" },
  ] as BaseEvent[]);
const callTool = (
  input: RunAgentInput,
  name: string,
  args: unknown,
  id = "call",
) =>
  lifecycle(input, [
    {
      type: EventType.TOOL_CALL_START,
      toolCallId: id,
      toolCallName: name,
      parentMessageId: `${id}-message`,
    },
    {
      type: EventType.TOOL_CALL_ARGS,
      toolCallId: id,
      delta: JSON.stringify(args),
    },
    { type: EventType.TOOL_CALL_END, toolCallId: id },
  ] as BaseEvent[]);
/** A provider that is down, as the runner hears it: the run starts and errors. */
const providerDown = (input: RunAgentInput) =>
  [
    {
      type: EventType.RUN_STARTED,
      threadId: input.threadId,
      runId: input.runId,
    },
    {
      type: EventType.RUN_ERROR,
      message: "The model provider is unavailable (503).",
    },
  ] as BaseEvent[];

let script: (input: RunAgentInput) => BaseEvent[] = (input) =>
  reply(input, "Done.");
const asked: RunAgentInput[] = [];
const persisted: Message[][] = [];
const initiators: unknown[] = [];

/**
 * What the platform keeps of a conversation, for the tests that read a thread back: each run's
 * persisted input, as Intelligence stores it. Off unless a test turns it on.
 */
const threads = new Map<string, Message[]>();
let keepThreads = false;

const runner: RunnerLike = {
  run: ({ agent, input, persistedInputMessages }) => {
    persisted.push(persistedInputMessages ?? []);
    if (keepThreads)
      threads.set(input.threadId, [
        ...(threads.get(input.threadId) ?? []),
        ...(persistedInputMessages ?? []),
      ]);
    return new Observable((subscriber) => {
      agent
        .runAgent(input, { onEvent: ({ event }) => subscriber.next(event) })
        .then(
          () => subscriber.complete(),
          (error) => subscriber.error(error),
        );
    });
  },
  stop: async () => true,
};

/* ------------------------------------------------------------------------------------------------
 * The mail app, at the tool boundary: every send meets the approval gate first.
 * ---------------------------------------------------------------------------------------------- */

const sent: unknown[] = [];
const read: unknown[] = [];
/**
 * A read meets the same gate, as every granted app's call does. The mail app is the person's own
 * connection and its server says this tool only reads, which the plugin store tells the gate as
 * `ownConnectionRead`: a read with that trust runs without asking, in a task as anywhere.
 */
async function readInbox(args: unknown, actorId: string, botId: string) {
  await approvalService.gate({
    actorId,
    botId,
    toolRef: "mail/list_messages",
    effect: "read",
    scope: "mail",
    args,
    continuation: currentApprovalContext(),
    ownConnectionRead: true,
  });
  read.push(args);
  return "Sam: can you send the spec by Friday?";
}
async function sendMessage(args: unknown, actorId: string, botId: string) {
  const approval = await approvalService.gate({
    actorId,
    botId,
    toolRef: "mail/send_message",
    effect: "write",
    scope: "mail",
    args,
    continuation: currentApprovalContext(),
  });
  if (approval && "replay" in approval) return approval.replay;
  sent.push(args);
  await approval?.complete("Sent.");
  return "Sent.";
}

/** The approval continuation runner, as index.ts builds it, with the model and the platform faked. */
/**
 * Escouade (#410) : les conversations qu'un autre tour tient, pour un test. Le verrou y est refusé
 * comme la plateforme locale le refuse (`ThreadBusyError`), avant que rien ne tourne.
 */
const busyThreads = new Set<string>();
/**
 * Escouade (#435) : toutes les conversations tenues par un autre tour, pour une tâche dont le fil
 * n'est connu qu'une fois lancée.
 */
let everyThreadBusy = false;

const runTurn = lanceurDesReprises({
  admission: serverTurnAdmission,
  intelligence: {
    getOrCreateThread: async () => undefined,
    getThreadMessages: async ({ threadId }) => ({
      messages: (threads.get(threadId) ?? []) as never[],
    }),
    ɵacquireThreadLock: async ({ threadId }) => {
      if (everyThreadBusy || busyThreads.has(threadId))
        throw new ThreadBusyError(threadId);
    },
    ɵrenewThreadLock: async () => undefined,
    ɵcleanupThreadLock: async () => undefined,
  },
  runner,
  buildAgentFor: async ({ initiator }) => {
    initiators.push(initiator);
    return new HttpAgent({
      agentId: "bot",
      url: "https://agent.example/ag-ui",
      fetch: async (_url, init) => {
        const input = JSON.parse(String(init?.body)) as RunAgentInput;
        asked.push(input);
        return new Response(
          script(input)
            .map((event) => `data: ${JSON.stringify(event)}\n\n`)
            .join(""),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    });
  },
  toolsForTurn: async ({ ownerUserId, agentId }) => [
    {
      definition: {
        name: "send_message",
        description: "Send an email.",
        parameters: {
          type: "object",
          properties: { to: { type: "string" }, body: { type: "string" } },
          required: ["to", "body"],
        },
      },
      execute: (args) => sendMessage(args, ownerUserId, agentId),
    },
    {
      definition: {
        name: "read_inbox",
        description: "Search the inbox.",
        parameters: {
          type: "object",
          properties: { query: { type: "string" } },
          required: ["query"],
        },
      },
      execute: (args) => readInbox(args, ownerUserId, agentId),
    },
  ],
});

/** Where a turn runs, by the rule index.ts's `deliveryScopeFor` uses. */
const scopeFor = async (
  ownerUserId: string,
  channelId: string,
  agentId: string,
) => {
  const actor = await actorFor(ownerUserId);
  const [channel, bot] = await Promise.all([
    channelStore.get(actor, channelId),
    profileStore.get(actor, agentId),
  ]);
  return channel?.active && bot && channel.agentIds.includes(agentId)
    ? { ownerUserId, channelId, agentId, threadId: channel.threadId }
    : null;
};

const tasks = createTaskRunner({
  database,
  store: taskStore,
  channels: channelStore,
  actorFor,
  queue,
  owner: `${prefix}-worker`,
  scopeFor,
  runTask: createTaskTurn({
    channels: channelStore,
    actorFor,
    runTurn,
    auditStore: createAuditStore(database),
  }),
  retryMs: 0,
  /*
   * Escouade (#457) : une attente de la conversation occupée, assez longue pour que sa minuterie ne
   * parte jamais pendant le fichier. Un test la rend due lui-même, puis passe le balayage.
   */
  busyRetry: { firstMs: 10 * 60_000, maxMs: 10 * 60_000, tries: 1 },
});

/**
 * Escouade (#512) : la conversation d'un run, par la recherche même du serveur
 * (`channels/run-source.ts`, celle d'`index.ts`) : le fil d'une conversation directe, la personne
 * encore membre et le collègue IA dans la conversation, ou le fil d'un groupe. Avant, ces tests la
 * remplaçaient par une lecture de `channel_threads` seule.
 */
const { sourceForCoordinationRun } = createRunSources(database);

/** The approval resume loop, as index.ts builds it, with whatever a test adds or swaps in. */
const resumeTick = (
  extra: Partial<Parameters<typeof createApprovalResumeTick>[0]> = {},
) =>
  createApprovalResumeTick({
    recordDeadlineLine: async () => {},
    // Escouade (#645) : personne n'est écartée ici.
    ecart: async () => null,
    approvalQueue: queue,
    approvalOwner: `${prefix}-approval`,
    approvalService,
    executeApprovedAction: (action) =>
      sendMessage(action.args, action.actorId, action.botId),
    database,
    auditStore: createAuditStore(database),
    // Read only for a responsibility's waiting run, which these turns never are.
    responsibilityStore: {} as ResponsibilityStore,
    // Not a group conversation: carried on as one Bot's, as the real one does for these.
    groupConversations: {
      continueWaiting: (_approvalId, run) => run(),
      closeWaiting: async () => false,
    },
    approvalContinuationRunner: runTurn,
    channelStore,
    actorFor,
    sourceForCoordinationRun,
    notify: async () => undefined,
    ...extra,
  });
const resumeApproval = resumeTick();

const app = new Hono<{ Variables: AppVariables }>();
app.route(
  "/api/tasks",
  createTaskRoutes(taskStore, tasks, async (context, next) => {
    const id = context.req.header("x-test-user") ?? "";
    context.set("actor", { id, email: `${id}@example.test`, role: "user" });
    await next();
  }),
);
const call = (user: string, path: string, method = "GET") =>
  app.request(`/api/tasks${path}`, {
    method,
    headers: { "x-test-user": user },
  });
app.route(
  "/api/approvals",
  createApprovalRoutes(approvalService, async (context, next) => {
    const id = context.req.header("x-test-user") ?? "";
    context.set("actor", { id, email: `${id}@example.test`, role: "user" });
    await next();
  }),
);
/** What the browser is told before it sends a Bot's look at a page straight to the computer. */
const asksEveryStep = async (user: string, threadId: string) =>
  (
    (await (
      await app.request(
        `/api/approvals/threads/${encodeURIComponent(threadId)}`,
        { headers: { "x-test-user": user } },
      )
    ).json()) as { asksEveryStep: boolean }
  ).asksEveryStep;

/* ------------------------------------------------------------------------------------------------
 * A person, their Bot, their own conversation with it, and an item a check-in raised.
 * ---------------------------------------------------------------------------------------------- */

async function person() {
  const id = `${prefix}-person-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: "Task Test Person" });
  people.push(id);
  return actorFor(id);
}

async function seed(
  item: { title?: string; detail?: string; sourceLink?: string } = {},
) {
  const owner = await person();
  const bot = await profileStore.create(owner, {
    name: "Assistant",
    title: "Research",
    roleDescription: "Find things out.",
    visibility: "private",
  });
  bots.push(bot.id);
  const own = await channelStore.direct(owner, bot.id);
  const settingId = randomUUID();
  await database.insert(proactiveSettings).values({
    id: settingId,
    ownerUserId: owner.id,
    agentId: bot.id,
    channelId: own.id,
    threadId: `${prefix}-check-ins-${randomUUID()}`,
  });
  const [raised] = await database
    .insert(proactiveSuggestions)
    .values({
      id: randomUUID(),
      ownerUserId: owner.id,
      agentId: bot.id,
      settingId,
      runId: `${prefix}-run`,
      title: item.title ?? "Reply to Sam about the spec",
      detail:
        item.detail ??
        "Sam asked for the spec by Friday.\n\nA short reply with the date would do.",
      sourceApp: "Gmail",
      sourceRef: "gmail/search",
      sourceLink: item.sourceLink ?? "https://mail.example.test/m/1",
    })
    .returning();
  if (!raised) throw new Error("No item.");
  return { owner, botId: bot.id, own, item: raised };
}

/** Start, as `POST /api/proactive/suggestions/:id/start` does it: the item once, then its task. */
async function start(owner: AgentActor, itemId: string) {
  const item = await proactive.resolveSuggestion(owner.id, itemId, "started");
  return tasks.startFromItem({ ownerUserId: owner.id, item });
}

async function conversation(channelId: string) {
  const [row] = await database
    .select()
    .from(channels)
    .where(eq(channels.id, channelId));
  return row;
}

/** Escouade (#457) : le tour d'une tâche, tel que la file le garde. */
async function taskTurn(taskId: string) {
  const [row] = await database
    .select()
    .from(workItems)
    .where(
      and(
        eq(workItems.kind, PROACTIVE_TASK_KIND),
        sql`${workItems.payload}->>'taskId' = ${taskId}`,
      ),
    );
  if (!row) throw new Error("The task's turn is not on the queue.");
  return row;
}

/** Escouade (#457) : le tour d'une tâche qui attend, rendu dû tout de suite. */
async function dueNow(taskId: string) {
  await database
    .update(workItems)
    .set({ runAt: sql`now()` })
    .where(
      and(
        eq(workItems.kind, PROACTIVE_TASK_KIND),
        sql`${workItems.payload}->>'taskId' = ${taskId}`,
      ),
    );
}

afterAll(async () => {
  await tasks.idle();
  const theirs = await database
    .select({ id: channelMemberships.channelId })
    .from(channelMemberships)
    .where(inArray(channelMemberships.userId, people));
  const approvals = await database
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(inArray(approvalRequests.ownerUserId, people));
  // Escouade (#375) : une question (`person.question`) et une carte (`person.decision`) portent leur
  // personne dans `actorId`, pas dans `ownerUserId` : la question finie d'un test restait en base.
  await database
    .delete(workItems)
    .where(
      sql`${workItems.payload}->>'ownerUserId' in ${people} or ${workItems.payload}->>'actorId' in ${people} or (${workItems.kind} = 'approval.resume' and ${workItems.key} in ${approvals.length ? approvals.map((row) => row.id) : [""]})`,
    );
  const laisses = await laisseEnFile(
    database,
    people,
    approvals.map((row) => row.id),
  );
  if (theirs.length)
    await database.delete(channels).where(
      inArray(
        channels.id,
        theirs.map((row) => row.id),
      ),
    );
  await database.delete(users).where(inArray(users.id, people));
  await database
    .delete(agentProfiles)
    .where(inArray(agentProfiles.agentId, bots));
  await database.delete(agents).where(inArray(agents.id, bots));
  await database.$client.close();
  // Rien des personnes du fichier ne reste dans la file, fini ou non.
  expect(laisses).toEqual([]);
});

describe("Start on an item", () => {
  test("opens one task in a new conversation with the Bot, where the ask runs as the person's own turn", async () => {
    const { owner, botId, own, item } = await seed();
    script = (input) =>
      reply(
        input,
        "I read Sam's email. Here is a reply that gives Friday as the date.\n\nShall I send it?",
      );
    const from = asked.length;

    const task = await start(owner, item.id);
    await tasks.idle();

    // A conversation of its own, with this Bot alone, and not the one the person chats in.
    expect(task.channelId).not.toBe(own.id);
    const roster = await database
      .select({ agentId: channelAgents.agentId })
      .from(channelAgents)
      .where(eq(channelAgents.channelId, task.channelId));
    expect(roster).toEqual([{ agentId: botId }]);
    const [row] = await database
      .select()
      .from(botTasks)
      .where(eq(botTasks.id, task.id));
    expect(row).toMatchObject({
      ownerUserId: owner.id,
      agentId: botId,
      channelId: task.channelId,
      suggestionId: item.id,
      title: "Reply to Sam about the spec",
      why: "Sam asked for the spec by Friday.",
      sourceApp: "Gmail",
      origin: "check_in",
    });

    // The ask is the person's message in that conversation, run as their turn.
    const ask =
      "Reply to Sam about the spec\n\nSam asked for the spec by Friday.\n\nA short reply with the date would do.\n\nSource: https://mail.example.test/m/1";
    expect(asked.length - from).toBe(1);
    expect(asked.at(-1)?.messages.at(-1)).toMatchObject({
      role: "user",
      content: ask,
    });
    expect(persisted.at(-1)).toEqual([
      { id: `task-${task.id}`, role: "user", content: ask },
    ]);
    expect(initiators.at(-1)).toEqual({ kind: "person" });
    expect(await conversation(task.channelId)).toMatchObject({
      lastMessage:
        "Here is a reply that gives Friday as the date. Shall I send it?",
      lastMessageAgentId: botId,
    });

    const listed = await taskStore.get(owner.id, task.id);
    expect(listed).toMatchObject({
      status: "ready_for_review",
      next: "Here is a reply that gives Friday as the date. Shall I send it?",
      failure: null,
    });

    // A second Start is refused, and opens nothing.
    await expect(start(owner, item.id)).rejects.toThrow(
      "already started or dismissed",
    );
    expect(asked.length - from).toBe(1);
    expect(
      await database
        .select({ id: botTasks.id })
        .from(botTasks)
        .where(eq(botTasks.ownerUserId, owner.id)),
    ).toHaveLength(1);

    // The person's own conversation with the Bot is still the one anything else finds, though the
    // task's is newer.
    expect((await channelStore.direct(owner, botId)).id).toBe(own.id);
    // And their list says which is the task's, so choosing where check-ins reach them leaves it out.
    const { channels: listedChannels } = await channelStore.list(owner);
    expect(
      Object.fromEntries(
        listedChannels.map((channel) => [channel.id, channel.task]),
      ),
    ).toEqual({ [own.id]: false, [task.channelId]: true });
  });

  test("started twice at once, an item opens one task and one conversation, and runs its turn once", async () => {
    const { owner, botId, item } = await seed();
    script = (input) => reply(input, "The reply to Sam is drafted.");
    const from = asked.length;

    const [first, second] = await Promise.all([
      tasks.startFromItem({ ownerUserId: owner.id, item }),
      tasks.startFromItem({ ownerUserId: owner.id, item }),
    ]);
    await tasks.idle();

    expect(second).toEqual(first);
    const conversations = await database
      .select({ id: channelAgents.channelId })
      .from(channelAgents)
      .innerJoin(
        channelMemberships,
        eq(channelMemberships.channelId, channelAgents.channelId),
      )
      .where(
        and(
          eq(channelAgents.agentId, botId),
          eq(channelMemberships.userId, owner.id),
        ),
      );
    // Their own conversation and the task's: the losing Start's conversation was rolled back.
    expect(conversations).toHaveLength(2);
    expect(asked.length - from).toBe(1);
  });
});

describe("where a task stands", () => {
  test("a turn that stops on an approval needs input, and deciding it carries the conversation on to ready for review", async () => {
    const { owner, item } = await seed();
    await approvalStore.setEnabled(owner.id, true);
    script = (input) =>
      input.messages.at(-1)?.role === "tool"
        ? reply(input, "I sent your reply to Sam.")
        : callTool(input, "send_message", {
            to: "sam@example.test",
            body: "Friday works for the spec.",
          });
    const before = sent.length;

    const task = await start(owner, item.id);
    await tasks.idle();

    const waiting = await taskStore.get(owner.id, task.id);
    expect(waiting.status).toBe("needs_input");
    expect(sent.length).toBe(before);
    expect(await conversation(task.channelId)).toMatchObject({
      lastMessage: "This action is waiting for your approval.",
    });
    // Stopping for the person is not failing: the turn is done, and is not run again.
    const [turn] = await database
      .select()
      .from(workItems)
      .where(
        and(
          eq(workItems.kind, PROACTIVE_TASK_KIND),
          eq(workItems.key, item.id),
        ),
      );
    expect(turn?.finishedAt).not.toBeNull();
    const [request] = await database
      .select()
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.ownerUserId, owner.id),
          eq(approvalRequests.status, "pending"),
        ),
      );
    if (!request) throw new Error("No approval was asked for.");
    expect(request.action.threadId).toBe(waiting.threadId ?? "");
    // Its next step is what it waits for, in the words of the approval card in its conversation.
    expect(waiting.next).toBe(
      "Waiting for your approval: send message on Mail",
    );
    // Still that, once the person has said something there, never their own words back to them.
    await channelStore.recordActivity(owner, task.channelId, {
      text: "Also copy Ana on it.",
      agentId: null,
      at: new Date(),
    });
    expect(await taskStore.get(owner.id, task.id)).toMatchObject({
      status: "needs_input",
      next: "Waiting for your approval: send message on Mail",
    });

    await approvalService.decide(owner.id, request.id, "allow_once");
    // Decided, and being carried out: nothing waits on the person now.
    expect((await taskStore.get(owner.id, task.id)).status).toBe("working");

    for (let tick = 0; tick < 10; tick += 1) {
      await resumeApproval();
      if (
        (await approvalStore.get(owner.id, request.id)).status === "completed"
      )
        break;
    }
    expect(sent.length).toBe(before + 1);
    expect(await taskStore.get(owner.id, task.id)).toMatchObject({
      status: "ready_for_review",
      next: "I sent your reply to Sam.",
    });
  });

  test("a task asks before every change though Ask before making changes is off, its reads of the person's own app run freely, and in the person's own conversation the send asks as every send does", async () => {
    const { owner, botId, own, item } = await seed();
    // Escouade (#177) : aucun réglage de l'équipe, l'envoi demande à chaque fois par défaut.
    await database
      .delete(approvalTeamSettings)
      .where(eq(approvalTeamSettings.id, "team"));
    // The deployment's default: off, and the person never turned it on.
    expect(await approvalStore.enabled(owner.id)).toBe(false);
    const toSam = {
      to: "sam@example.test",
      body: "Friday works for the spec.",
    };
    script = (input) => {
      const answered = input.messages.filter(
        (message) => message.role === "tool",
      ).length;
      return answered === 0
        ? callTool(input, "read_inbox", { query: "from:sam" }, "read")
        : answered === 1
          ? callTool(input, "send_message", toSam, "send")
          : reply(input, "I sent your reply to Sam.");
    };
    const [readBefore, sentBefore] = [read.length, sent.length];

    const task = await start(owner, item.id);
    await tasks.idle();
    // The read ran without asking; the send did not run, and waits for the person.
    expect(read.length).toBe(readBefore + 1);
    expect(sent.length).toBe(sentBefore);
    const waiting = await database
      .select()
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.ownerUserId, owner.id),
          eq(approvalRequests.status, "pending"),
        ),
      );
    // Escouade (#171, #177) : la carte de la tâche garde la fermeture de l'envoi, fermé par défaut.
    expect(waiting.map((request) => request.action.policy)).toEqual([
      {
        behaviour: "ask",
        source: "task",
        reason: "Tasks started from a check-in ask before every change.",
        reasonId: "task_asks",
        closed: true,
      },
    ]);
    expect(waiting[0]?.action).toMatchObject({
      toolRef: "mail/send_message",
      args: toSam,
    });
    expect(await taskStore.get(owner.id, task.id)).toMatchObject({
      status: "needs_input",
      next: "Waiting for your approval: send message on Mail",
    });
    // A standing rule would be ignored by the next task, so none is saved from one: once, or no.
    await expect(
      approvalService.decide(owner.id, waiting[0]?.id ?? "", "allow_always"),
    ).rejects.toThrow(
      "This action is set to ask every time. Allow it once, or deny it.",
    );
    await expect(
      approvalService.decide(
        owner.id,
        waiting[0]?.id ?? "",
        "allow_conversation",
      ),
    ).rejects.toThrow(
      "This action is set to ask every time. Allow it once, or deny it.",
    );
    expect(await approvalStore.rules(owner.id)).toEqual([]);
    expect(
      (await approvalStore.get(owner.id, waiting[0]?.id ?? "")).status,
    ).toBe("pending");

    // The same send in the person's own conversation with the Bot asks too, as every send to other
    // people does whatever the switch says: on the safety policy's floor, not as the task's.
    const asked = await runTurn({
      ownerUserId: owner.id,
      routineId: `${prefix}-own-${randomUUID()}`,
      agentId: botId,
      threadId: own.threadId,
      instruction: "Reply to Sam.",
      userMessage: { id: randomUUID(), role: "user", content: "Reply to Sam." },
      initiator: PERSON_INITIATOR,
    }).catch((error: unknown) => error);
    expect(asked).toBeInstanceOf(HeadlessToolSuspension);
    expect(sent.length).toBe(sentBefore);
    const pending = await database
      .select()
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.ownerUserId, owner.id),
          eq(approvalRequests.status, "pending"),
        ),
      );
    expect(
      pending.map((request) => request.action.policy?.source).sort(),
    ).toEqual(["safety", "task"]);
  });

  test("with Ask before making changes on, a task's send still waits as the task's: no Always allow, and switching it off or saving an allow rule leaves it waiting", async () => {
    const { owner, item } = await seed();
    // Même si l'administrateur a rouvert l'envoi, la vigilance garde la carte fermée (#810).
    await approvalService.setTeamSettings(owner.id, {
      actionKinds: { sending: "open" },
    });
    // The deployment's default for a person who turned it on: their own switch already asks.
    await approvalService.setPreferences(owner.id, { enabled: true });
    const toSam = { to: "sam@example.test", body: "Friday works." };
    script = (input) =>
      input.messages.some((message) => message.role === "tool")
        ? reply(input, "I sent your reply to Sam.")
        : callTool(input, "send_message", toSam, "send");
    const sentBefore = sent.length;

    await start(owner, item.id);
    await tasks.idle();
    expect(sent.length).toBe(sentBefore);
    const waiting = await database
      .select()
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.ownerUserId, owner.id),
          eq(approvalRequests.status, "pending"),
        ),
      );
    // The task's own reason, not the person's switch, so nothing that answers the switch reaches it.
    expect(waiting.map((request) => request.action.policy)).toEqual([
      {
        behaviour: "ask",
        source: "task",
        reason: "Tasks started from a check-in ask before every change.",
        reasonId: "task_asks",
        closed: true,
      },
    ]);
    const id = waiting[0]?.id ?? "";
    await expect(
      approvalService.decide(owner.id, id, "allow_always"),
    ).rejects.toThrow(
      "This action is set to ask every time. Allow it once, or deny it.",
    );
    expect(await approvalStore.rules(owner.id)).toEqual([]);

    // Turning the switch off withdraws what only the switch asked about; the task's send stays.
    await approvalService.setPreferences(owner.id, { enabled: false });
    expect((await approvalStore.get(owner.id, id)).status).toBe("pending");
    // So does a rule of their own that would allow the send anywhere else.
    await approvalService.createRule(owner.id, {
      botId: "*",
      toolRef: "mail/send_message",
      effect: "*",
      scope: "*",
      behaviour: "allow",
    });
    expect((await approvalStore.get(owner.id, id)).status).toBe("pending");
    expect(sent.length).toBe(sentBefore);
    await database
      .delete(approvalTeamSettings)
      .where(eq(approvalTeamSettings.id, "team"));
  });

  test("the browser is told a task's conversation asks before every step, and nobody else's does", async () => {
    const { owner, own, item } = await seed();
    script = (input) => reply(input, "Looked.");
    const task = await start(owner, item.id);
    await tasks.idle();
    const { threadId } = await taskStore.get(owner.id, task.id);
    if (!threadId) throw new Error("The task has no conversation.");

    expect(await asksEveryStep(owner.id, threadId)).toBe(true);
    // Their own conversation with the Bot asks as their switch says, not before every step.
    expect(await asksEveryStep(owner.id, own.threadId)).toBe(false);
    // Somebody else asking about this person's task learns nothing about it.
    const stranger = await person();
    expect(await asksEveryStep(stranger.id, threadId)).toBe(false);
  });

  /*
   * Escouade (#171) : la validation d'une tâche peut se répondre depuis une messagerie. La
   * conversation d'une tâche est une conversation ordinaire : la personne peut la lier à Slack, et la
   * carte qui y attend se décide alors depuis Slack (`decideFromCard`). Une carte fermée, ici par une
   * règle d'équipe qui demande (#132), ne s'y autorise que si elle montre toute l'action. Le drapeau
   * doit donc survivre à la carte de la tâche (`service.ts`), sinon ce contrôle ne joue pas.
   */
  test("la validation d'une tâche se décide depuis Slack, et une action fermée que la carte coupe ne s'y autorise pas", async () => {
    const { owner, botId, item } = await seed();
    const rule = await approvalService.createTeamRule(owner.id, {
      botId,
      toolRef: "mail/send_message",
      effect: "*",
      scope: "*",
      behaviour: "ask",
    });
    try {
      // Plus de 300 caractères : la carte Slack ne peut pas tout montrer.
      const long = {
        to: "sam@example.test",
        body: "Vendredi convient pour la spec. ".repeat(12),
      };
      script = (input) =>
        input.messages.some((message) => message.role === "tool")
          ? reply(input, "Je n'ai rien envoyé à Sam.")
          : callTool(input, "send_message", long, "send");
      const sentBefore = sent.length;
      const task = await start(owner, item.id);
      await tasks.idle();
      const [waiting] = await database
        .select()
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.ownerUserId, owner.id),
            eq(approvalRequests.status, "pending"),
          ),
        );
      if (!waiting) throw new Error("The task's send did not wait.");
      expect(waiting.action.policy).toMatchObject({
        behaviour: "ask",
        source: "task",
        closed: true,
      });

      // La conversation de la tâche se lie comme une autre, et la liaison tombe sur le fil où la
      // validation attend.
      const deliveryScopes = createDeliveryScopes({
        database,
        people: createPeopleStore(database, []),
        actorFor,
        channels: channelStore,
        bots: profileStore,
      });
      const scope = await deliveryScopes.scopeFor(
        owner.id,
        task.channelId,
        botId,
      );
      if (!scope) throw new Error("The task's conversation has no scope.");
      expect(scope.threadId).toBe(waiting.action.threadId);

      // Slack, par l'agent OpenTag et les vraies validations, comme index.ts le monte. La personne
      // y a lié la conversation de la tâche.
      const secret = "s".repeat(48);
      const binding = {
        ...scope,
        id: `${prefix}-liaison-${randomUUID()}`,
        transport: "slack" as const,
        realm: "T1",
        identity: "U1",
        address: "U1",
        mentionId: null,
        enabled: true,
        optedOutAt: null,
        createdAt: new Date(),
      };
      const slack = createDeliveryWebhookRoutes({
        router: {
          receive: async () => ({ queued: true }),
          converse: async () => {
            throw new Error("No turn runs from a card.");
          },
          notify: async () => {},
          smsOptOut: async () => 0,
        },
        store: {
          readChallenge: async () => null,
          consumeChallenge: async () => false,
          bind: async () => {
            throw new Error("Nothing is linked here.");
          },
          updateSmsStatus: async () => {},
          findBinding: async () => binding,
          botIdentity: async (agentId) => ({ agentId, name: "Assistant" }),
        },
        scopeFor: deliveryScopes.scopeFor,
        slack: createOpenTagTransport({ secret }),
        approvals: approvalService,
      });
      const click = async (value: { confirmed: boolean; always?: boolean }) => {
        const response = await slack.request("/opentag/agent", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${secret}`,
          },
          body: JSON.stringify({
            threadId: "opentag-thread",
            runId: randomUUID(),
            state: {},
            tools: [],
            messages: [],
            context: [],
            forwardedProps: {
              command: {
                resume: {
                  [waiting.id.replaceAll("-", "")]: {
                    ...value,
                    by: "slack:T1:U1",
                  },
                },
              },
            },
          }),
        });
        expect(response.status).toBe(200);
        return (await response.text())
          .split("\n\n")
          .filter((chunk) => chunk.startsWith("data: "))
          .map(
            (chunk) =>
              JSON.parse(chunk.slice(6)) as { type: string; delta?: string },
          )
          .filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
          .map((event) => event.delta)
          .join("");
      };

      // Autoriser depuis Slack : refusé, rien n'est décidé, l'envoi attend toujours.
      expect(await click({ confirmed: true })).toContain(
        "décidez dans Escouade",
      );
      expect((await approvalStore.get(owner.id, waiting.id)).status).toBe(
        "pending",
      );
      expect(sent.length).toBe(sentBefore);
      // Refuser depuis Slack, lui, décide : la carte de la tâche se répond bien de là.
      expect(await click({ confirmed: false })).toContain("Denied.");
      expect((await approvalStore.get(owner.id, waiting.id)).status).toBe(
        "denied",
      );
      // La tâche reprend sur ce refus, ici, pour que la reprise n'aille pas à un autre test.
      for (let tick = 0; tick < 10; tick += 1) {
        await resumeApproval();
        await tasks.idle();
        const { status } = await taskStore.get(owner.id, task.id);
        if (status !== "needs_input" && status !== "working") break;
      }
      expect(await taskStore.get(owner.id, task.id)).toMatchObject({
        status: "ready_for_review",
      });
      expect(sent.length).toBe(sentBefore);
    } finally {
      await database
        .delete(approvalTeamRules)
        .where(eq(approvalTeamRules.id, rule.id));
    }
  });

  test("a turn retried after a failure asks once: its conversation holds the ask once, and the model is sent it once", async () => {
    const { owner, item } = await seed();
    keepThreads = true;
    try {
      let down = 1;
      script = (input) =>
        down-- > 0
          ? providerDown(input)
          : reply(input, "The reply is drafted.");
      const from = asked.length;

      const task = await start(owner, item.id);
      await tasks.idle();

      // Run once, then once more after the provider failed, and that one finished.
      expect(asked.length - from).toBe(2);
      expect(await taskStore.get(owner.id, task.id)).toMatchObject({
        status: "ready_for_review",
      });
      const { threadId } = await taskStore.get(owner.id, task.id);
      const asks = (messages: Message[]) =>
        messages.filter((message) => message.role === "user");
      expect(asks(threads.get(threadId ?? "") ?? [])).toHaveLength(1);
      expect(asks(asked.at(-1)?.messages ?? [])).toHaveLength(1);
    } finally {
      keepThreads = false;
    }
  });

  test("a turn that fails twice reads failed, says so in its conversation, and Try again runs once however often it is pressed", async () => {
    const { owner, item } = await seed();
    script = providerDown;
    const from = asked.length;

    const task = await start(owner, item.id);
    await tasks.idle();

    // Run once, and once more after the throw: then it has failed.
    expect(asked.length - from).toBe(2);
    expect(await taskStore.get(owner.id, task.id)).toMatchObject({
      status: "failed",
      failure: "a service didn't answer",
    });
    expect(await conversation(task.channelId)).toMatchObject({
      lastMessage: "I couldn't finish this: a service didn't answer.",
    });
    expect(await (await call(owner.id, "")).json()).toMatchObject({
      tasks: [{ id: task.id, status: "failed" }],
    });

    script = (input) => reply(input, "The reply to Sam is drafted.");
    const pressed = await Promise.all([
      call(owner.id, `/${task.id}/again`, "POST"),
      call(owner.id, `/${task.id}/again`, "POST"),
    ]);
    await tasks.idle();
    expect(pressed.map((response) => response.status).sort()).toEqual([
      200, 409,
    ]);
    expect(asked.length - from).toBe(3);
    expect(await taskStore.get(owner.id, task.id)).toMatchObject({
      status: "ready_for_review",
      failure: null,
      next: "The reply to Sam is drafted.",
    });
    // Pressed again once it no longer failed, it is refused too.
    expect((await call(owner.id, `/${task.id}/again`, "POST")).status).toBe(
      409,
    );
  });

  /*
   * Escouade (#435) : #106 a écrit les refus du verrou en français, et `plainFailure` ne les
   * reconnaissait que par leur texte (« lock ») : une tâche refusée ainsi disait « something went
   * wrong during the run », dans la liste comme dans sa conversation. Ils sont reconnus par leur code.
   *
   * Escouade (#457) : et une conversation occupée ne dépense plus les runs de la tâche. Elle les
   * dépensait en dix secondes, sans que le modèle ait jamais été appelé ; elle attend maintenant,
   * comme la réponse à une question et le run d'un objectif, puis le dit si elle reste occupée.
   */
  test("une tâche dont la conversation reste occupée attend sans compter de run, puis dit pourquoi, par le code du refus du verrou", async () => {
    const { owner, item } = await seed();
    everyThreadBusy = true;
    try {
      const from = asked.length;

      const task = await start(owner, item.id);
      await tasks.idle();

      // Refusée avant que rien ne tourne : le modèle n'a pas été appelé, et aucun run n'est compté.
      expect(asked.length - from).toBe(0);
      const waiting = await taskTurn(task.id);
      expect(waiting).toMatchObject({
        attempts: 0,
        finishedAt: null,
        claimedBy: null,
      });
      expect(waiting.payload).toMatchObject({ busyRetries: 1 });
      expect(waiting.runAt.getTime()).toBeGreaterThan(Date.now() + 60_000);
      // La tâche travaille encore, et sa conversation ne dit aucun échec.
      expect(await taskStore.get(owner.id, task.id)).toMatchObject({
        status: "working",
        failure: null,
      });
      expect((await conversation(task.channelId))?.lastMessage).not.toContain(
        "I couldn't finish this",
      );

      // Toujours occupée au bout de ses attentes : ses deux runs, puis l'échec, dit. Le balayage
      // rend l'erreur du tour, pour que l'appelant la note.
      await dueNow(task.id);
      await tasks.sweep().catch(() => undefined);
      await tasks.idle();

      expect(asked.length - from).toBe(0);
      expect(await taskStore.get(owner.id, task.id)).toMatchObject({
        status: "failed",
        failure: "the conversation was busy with another reply",
      });
      expect(await conversation(task.channelId)).toMatchObject({
        lastMessage:
          "I couldn't finish this: the conversation was busy with another reply.",
      });
      // L'exploitant garde le message, précédé du code qui l'a fait reconnaître.
      const turn = await taskTurn(task.id);
      expect(turn.attempts).toBe(2);
      expect(turn.lastError).toStartWith("THREAD_BUSY: ");
    } finally {
      everyThreadBusy = false;
    }
  });

  test("une tâche dont la conversation est occupée attend qu'elle se libère, puis tourne avec ses deux runs entiers", async () => {
    const { owner, item } = await seed();
    script = (input) => reply(input, "The reply to Sam is drafted.");
    everyThreadBusy = true;
    const from = asked.length;
    let task: Awaited<ReturnType<typeof start>>;
    try {
      task = await start(owner, item.id);
      await tasks.idle();
      expect(asked.length - from).toBe(0);
      expect((await taskStore.get(owner.id, task.id)).status).toBe("working");
    } finally {
      everyThreadBusy = false;
    }

    // La conversation libre, le tour attendu tourne, à son premier run.
    await dueNow(task.id);
    await tasks.sweep();
    await tasks.idle();

    expect(asked.length - from).toBe(1);
    expect(await taskStore.get(owner.id, task.id)).toMatchObject({
      status: "ready_for_review",
      failure: null,
      next: "The reply to Sam is drafted.",
    });
    expect(await taskTurn(task.id)).toMatchObject({
      attempts: 1,
      finishedAt: expect.any(Date),
    });
  });

  test("un dernier run qui trouve la conversation occupée attend aussi, sans dire qu'il n'a pas pu finir", async () => {
    const { owner, item } = await seed();
    // Le premier run échoue, et pendant ce temps un autre tour prend la conversation.
    script = (input) => {
      everyThreadBusy = true;
      return providerDown(input);
    };
    const from = asked.length;
    let task: Awaited<ReturnType<typeof start>>;
    try {
      task = await start(owner, item.id);
      await tasks.idle();

      // Le second run, le dernier, est refusé : il attend, son run rendu, sans échec dit.
      expect(asked.length - from).toBe(1);
      expect(await taskTurn(task.id)).toMatchObject({
        attempts: 1,
        claimedBy: null,
        payload: expect.objectContaining({ busyRetries: 1 }),
      });
      expect(await taskStore.get(owner.id, task.id)).toMatchObject({
        status: "working",
        failure: null,
      });
      expect((await conversation(task.channelId))?.lastMessage).not.toContain(
        "I couldn't finish this",
      );
    } finally {
      everyThreadBusy = false;
    }

    // La conversation libre, son dernier run tourne.
    script = (input) => reply(input, "The reply to Sam is drafted.");
    await dueNow(task.id);
    await tasks.sweep();
    await tasks.idle();

    expect(asked.length - from).toBe(2);
    expect(await taskStore.get(owner.id, task.id)).toMatchObject({
      status: "ready_for_review",
      next: "The reply to Sam is drafted.",
    });
  });

  test("marked done reads resolved, and a turn accepted after it reopens it", async () => {
    const { owner, item } = await seed();
    script = providerDown;
    const task = await start(owner, item.id);
    await tasks.idle();
    expect((await taskStore.get(owner.id, task.id)).status).toBe("failed");

    // Done with it as it is: resolved, keeping why it failed for Reopen.
    const done = await (
      await call(owner.id, `/${task.id}/resolve`, "POST")
    ).json();
    expect(done.task).toMatchObject({
      status: "resolved",
      failure: "a service didn't answer",
    });
    expect(done.task.resolvedAt).not.toBeNull();
    expect((await taskStore.list(owner.id)).map((row) => row.id)).toEqual([
      task.id,
    ]);

    // Try again after it: a turn accepted after the "done" supersedes it.
    script = (input) => reply(input, "The reply to Sam is drafted.");
    await tasks.again(owner.id, task.id);
    await tasks.idle();
    expect(await taskStore.get(owner.id, task.id)).toMatchObject({
      status: "ready_for_review",
      resolvedAt: null,
    });
  });

  test("marked done while its Bot waits on a question reads done, and puts the question down", async () => {
    const { owner, botId, item } = await seed();
    script = (input) => reply(input, "Which launch date should I use?");
    const task = await start(owner, item.id);
    await tasks.idle();
    const questionKey = `${prefix}-question-${randomUUID()}`;
    await queue.offer({
      kind: "person.question",
      key: questionKey,
      payload: {
        actorId: owner.id,
        botId,
        channelId: task.channelId,
        threadId: (await taskStore.get(owner.id, task.id)).threadId,
        question: "Which launch date should I use?",
      },
    });
    expect((await taskStore.get(owner.id, task.id)).status).toBe("needs_input");

    const done = await (
      await call(owner.id, `/${task.id}/resolve`, "POST")
    ).json();
    expect(done.task.status).toBe("resolved");
    const [question] = await database
      .select({ finishedAt: workItems.finishedAt })
      .from(workItems)
      .where(
        and(
          eq(workItems.kind, "person.question"),
          eq(workItems.key, questionKey),
        ),
      );
    expect(question?.finishedAt).not.toBeNull();
  });

  test("marked done stays done when earlier work is said after it, and reopens when the person speaks there", async () => {
    const { owner, botId, item } = await seed();
    script = (input) => reply(input, "The reply to Sam is drafted.");
    const task = await start(owner, item.id);
    await tasks.idle();

    const resolved = await taskStore.resolve(owner.id, task.id);
    expect(resolved.status).toBe("resolved");
    /*
     * Escouade (#352) : « done » is stamped on the database's clock, a line on the server's. Each line
     * below is dated from the stamp itself, so it is said after it however far the database's clock
     * runs ahead (colima: tens of milliseconds). Read back to the millisecond, the stamp is never
     * later than the stored one, which keeps its microseconds: one millisecond after is after.
     */
    const doneAt = Date.parse(resolved.resolvedAt ?? "");
    expect(Number.isNaN(doneAt)).toBe(false);
    // The Bot carrying on work the person accepted before: its lines name their run.
    await channelStore.recordActivity(
      owner,
      task.channelId,
      {
        text: "I also saved the draft.",
        agentId: botId,
        at: new Date(doneAt + 1),
      },
      { id: `approval:${randomUUID()}` },
    );
    expect((await taskStore.get(owner.id, task.id)).status).toBe("resolved");

    // The person speaking in it, from the browser, which names no run.
    await channelStore.recordActivity(owner, task.channelId, {
      text: "Also copy Ana on it.",
      agentId: null,
      at: new Date(doneAt + 2),
    });
    // Reopened, and never their own words read back to them as where the task stands.
    expect(await taskStore.get(owner.id, task.id)).toMatchObject({
      status: "ready_for_review",
      resolvedAt: null,
      next: null,
    });

    // Reopen undoes a "done" by hand.
    await taskStore.resolve(owner.id, task.id);
    expect((await taskStore.reopen(owner.id, task.id)).status).toBe(
      "ready_for_review",
    );
  });

  test("ready for review shows the Bot's own outcome, not the source it cites under it", async () => {
    const { owner, item } = await seed();
    script = (input) =>
      reply(
        input,
        "I verified the request from Alex: Tuesday's 1:1 moved to 3pm.\n\nI couldn't send the confirmation because the reply was blocked.\nSource: Requests connector, request r-oneone.\n\n**Source:** Alex's request `r-oneone`, received 31 Oct.",
      );
    const task = await start(owner, item.id);
    await tasks.idle();

    expect(await taskStore.get(owner.id, task.id)).toMatchObject({
      status: "ready_for_review",
      next: "I couldn't send the confirmation because the reply was blocked.",
    });
  });

  test("another person's task is answered like no task", async () => {
    const { owner, botId, item } = await seed();
    script = (input) => reply(input, "The reply to Sam is drafted.");
    const task = await start(owner, item.id);
    await tasks.idle();
    const stranger = await person();

    for (const [path, method] of [
      [`/${task.id}`, "GET"],
      [`/${task.id}/resolve`, "POST"],
      [`/${task.id}/reopen`, "POST"],
      [`/${task.id}/again`, "POST"],
      [`/${randomUUID()}`, "GET"],
    ] as const) {
      const response = await call(stranger.id, path, method);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({
        error: "Couldn't find that task.",
      });
    }
    expect(await (await call(stranger.id, "")).json()).toEqual({
      tasks: [],
    });
    expect(await tasks.counts(stranger.id)).toEqual([]);
    // Untouched for its owner.
    expect(await tasks.counts(owner.id)).toEqual([
      { agentId: botId, needsInput: 0, ready: 1, failed: 0 },
    ]);
    expect((await taskStore.get(owner.id, task.id)).status).toBe(
      "ready_for_review",
    );
  });

  test("a task whose turn never reached the queue reads failed after a minute, and Try again runs its ask", async () => {
    const { owner, botId, item } = await seed();
    await proactive.resolveSuggestion(owner.id, item.id, "started");
    // The task committed, and the process stopped before its turn was queued.
    const opened = await channelStore.create(owner, [botId]);
    const id = randomUUID();
    await database.insert(botTasks).values({
      id,
      ownerUserId: owner.id,
      agentId: botId,
      channelId: opened.id,
      suggestionId: item.id,
      title: item.title,
      why: "Sam asked for the spec by Friday.",
      sourceApp: "Gmail",
      sourceLink: item.sourceLink,
      origin: "check_in",
      createdAt: new Date(Date.now() - 2 * 60_000),
    });
    expect(await taskStore.get(owner.id, id)).toMatchObject({
      status: "failed",
      failure: "it never started",
    });

    script = (input) => reply(input, "The reply to Sam is drafted.");
    const from = asked.length;
    await tasks.again(owner.id, id);
    await tasks.idle();
    expect(asked.length - from).toBe(1);
    expect(asked.at(-1)?.messages.at(-1)).toMatchObject({
      role: "user",
      content:
        "Reply to Sam about the spec\n\nSam asked for the spec by Friday.\n\nSource: https://mail.example.test/m/1",
    });
    expect((await taskStore.get(owner.id, id)).status).toBe("ready_for_review");
  });
});

/* ------------------------------------------------------------------------------------------------
 * The turn the server carries a conversation on in, once the person has decided its approval.
 * ---------------------------------------------------------------------------------------------- */

/** A task whose turn asked to send a reply and stopped for Allow once. */
async function waitingOnApproval(replyText: string) {
  const { owner, item } = await seed();
  await approvalStore.setEnabled(owner.id, true);
  script = (input) =>
    input.messages.at(-1)?.role === "tool"
      ? reply(input, replyText)
      : callTool(input, "send_message", {
          to: "sam@example.test",
          body: "Friday works for the spec.",
        });
  const task = await start(owner, item.id);
  await tasks.idle();
  const [request] = await database
    .select()
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.ownerUserId, owner.id),
        eq(approvalRequests.status, "pending"),
      ),
    );
  if (!request) throw new Error("No approval was asked for.");
  return { owner, task, request, threadId: request.action.threadId };
}

describe("carried on after the person decides", () => {
  /*
   * Found on the Mac: after Allow once, the turn that carried the conversation on reached a second
   * action that needed the person. Its request was opened and left pending, the conversation never
   * showed it, and the Bot answered anyway. The suspension was thrown out of the resume loop as a
   * failure, so the first decision was released and carried on again from the same place.
   */
  test("a carried-on turn that reaches another action needing the person stops there and asks, and the first decision is finished, not tried again", async () => {
    const { owner, task, request, threadId } = await waitingOnApproval(
      "I sent your reply to Sam.",
    );
    // Once the first send is answered, the Bot goes on to a second, which needs its own approval.
    script = (input) =>
      input.messages.filter((message) => message.role === "tool").length === 1
        ? callTool(
            input,
            "send_message",
            { to: "ana@example.test", body: "The spec is attached." },
            "call-second",
          )
        : reply(input, "I sent both replies.");
    const before = sent.length;

    await approvalService.decide(owner.id, request.id, "allow_once");
    await resumeApproval();

    // The first send happened; the second did not, and the Bot did not go on past it.
    expect(sent.length).toBe(before + 1);
    expect((await approvalStore.get(owner.id, request.id)).status).toBe(
      "completed",
    );
    const [resume] = await database
      .select()
      .from(workItems)
      .where(
        and(
          eq(workItems.kind, "approval.resume"),
          eq(workItems.key, request.id),
        ),
      );
    expect(resume?.finishedAt).not.toBeNull();
    // The second action waits on the person, in this conversation, where its card is drawn.
    const waiting = await database
      .select()
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.ownerUserId, owner.id),
          eq(approvalRequests.status, "pending"),
        ),
      );
    expect(waiting).toHaveLength(1);
    expect(waiting[0]?.action.threadId).toBe(threadId);
    expect(waiting[0]?.action.toolCallId).toBe("call-second");
    expect(await conversation(task.channelId)).toMatchObject({
      lastMessage: "This action is waiting for your approval.",
    });
    // The Bot was never run past the second send: no run of it was handed an answer to it.
    expect(
      asked.some(
        (input) =>
          input.threadId === threadId &&
          input.messages.some(
            (message) =>
              message.role === "tool" && message.toolCallId === "call-second",
          ),
      ),
    ).toBe(false);
  });

  /*
   * Found on the Mac: in a folder conversation the reply after Allow once read "...shared with" until
   * the conversation was opened again. The conversation reads its history when the channel says the
   * Bot replied, the platform's read of a thread can trail the run that wrote it, and a message the
   * browser already holds is never read twice. So the channel is told only once the stored history
   * holds the reply to its end.
   */
  test("the conversation is told the Bot replied only once its stored history holds the whole reply", async () => {
    const whole =
      "I saved the notes to your folder and shared them with Ana and the design team.";
    const { owner, task, request, threadId } = await waitingOnApproval(whole);
    // The platform's read, a beat behind the run: half the reply twice, then all of it.
    let reads = 0;
    let holdsWhole = false;
    /*
     * Escouade (#375) : le lecteur ne vérifie rien lui-même. `waitForReplyInTranscript` avale ses
     * erreurs, puisqu'une lecture qui échoue se refait : une assertion posée ici devenait un délai
     * de 5 s, sans dire pourquoi. Il note les fils qu'on lui fait lire, ne répond que pour celui du
     * test, et le test les vérifie après la boucle.
     */
    const lus: string[] = [];
    const transcript = async (input: { threadId: string }) => {
      lus.push(input.threadId);
      if (input.threadId !== threadId) return [];
      reads += 1;
      const said =
        reads < 3 ? whole.slice(0, whole.indexOf("with") + 4) : whole;
      holdsWhole = said === whole;
      return [{ role: "assistant", content: said }];
    };
    const told: boolean[] = [];
    const resume = resumeTick({
      channelStore: {
        ...channelStore,
        recordActivity: (
          ...args: Parameters<typeof channelStore.recordActivity>
        ) => {
          told.push(holdsWhole);
          return channelStore.recordActivity(...args);
        },
      },
      transcriptHolds: waitForReplyInTranscript({
        read: transcript,
        everyMs: 5,
        // Un fil qui n'est pas celui du test ne tient jamais la réponse : l'attente s'arrête vite.
        forMs: 1_000,
      }),
    });

    await approvalService.decide(owner.id, request.id, "allow_once");
    for (let tick = 0; tick < 10; tick += 1) {
      await resume();
      if (lus.some((lu) => lu !== threadId)) break;
      if (
        (await approvalStore.get(owner.id, request.id)).status === "completed"
      )
        break;
    }

    // Seul le fil de ce test a été lu : une autre reprise, prise avant la sienne, se dit ici.
    expect([...new Set(lus.filter((lu) => lu !== threadId))]).toEqual([]);
    // Told once, and only after the read that a refreshing conversation makes holds all of it.
    expect(told).toEqual([true]);
    expect(await conversation(task.channelId)).toMatchObject({
      lastMessage: whole,
    });
  });
});

describe("a turn queued by a Start from before tasks", () => {
  test("gets its task when it runs, and runs there, never in the person's own conversation", async () => {
    const { owner, own, item } = await seed();
    await proactive.resolveSuggestion(owner.id, item.id, "started");
    // As the Start before tasks queued it: the item's id, and nothing else.
    await queue.offer({
      kind: PROACTIVE_TASK_KIND,
      key: item.id,
      payload: { ownerUserId: owner.id, suggestionId: item.id },
    });
    script = (input) => reply(input, "The reply to Sam is drafted.");
    const from = asked.length;

    await tasks.sweep();
    await tasks.idle();

    const task = await taskStore.byItem(owner.id, item.id);
    if (!task) throw new Error("No task was opened.");
    expect(task.channelId).not.toBe(own.id);
    expect(asked.length - from).toBe(1);
    expect((await conversation(own.id))?.lastMessage).toBeNull();
    expect((await taskStore.get(owner.id, task.id)).status).toBe(
      "ready_for_review",
    );
  });

  test("that already failed once under the old one-try rule is not run again", async () => {
    const { owner, item } = await seed();
    await proactive.resolveSuggestion(owner.id, item.id, "started");
    await database.insert(workItems).values({
      kind: PROACTIVE_TASK_KIND,
      key: item.id,
      payload: { ownerUserId: owner.id, suggestionId: item.id },
      attempts: 1,
      lastError: "The model provider is unavailable (503).",
    });
    const from = asked.length;

    await tasks.sweep().catch(() => undefined);
    await tasks.idle();

    expect(asked.length - from).toBe(0);
    expect(await taskStore.byItem(owner.id, item.id)).toBeNull();
    const [left] = await database
      .select()
      .from(workItems)
      .where(
        and(
          eq(workItems.kind, PROACTIVE_TASK_KIND),
          eq(workItems.key, item.id),
        ),
      );
    expect(left).toMatchObject({
      attempts: 2,
      finishedAt: null,
      lastError: "This turn failed before it could be tried again.",
    });
  });
});

describe("what needs the person", () => {
  test("a task waiting on an approval and a question is counted once, as the task, never again as an approval or a question", async () => {
    const { owner, botId, own, item } = await seed();
    await approvalStore.setEnabled(owner.id, true);
    script = (input) =>
      input.messages.at(-1)?.role === "tool"
        ? reply(input, "I sent your reply to Sam.")
        : callTool(input, "send_message", {
            to: "sam@example.test",
            body: "Friday works for the spec.",
          });
    const task = await start(owner, item.id);
    await tasks.idle();
    const waiting = await taskStore.get(owner.id, task.id);
    expect(waiting.status).toBe("needs_input");
    const [request] = await database
      .select()
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.ownerUserId, owner.id),
          eq(approvalRequests.status, "pending"),
        ),
      );
    if (!request) throw new Error("No approval was asked for.");
    // The Bot also asked a question in the task's conversation...
    const questionKey = `${prefix}-question-${randomUUID()}`;
    await queue.offer({
      kind: "person.question",
      key: questionKey,
      payload: {
        actorId: owner.id,
        botId,
        channelId: task.channelId,
        threadId: waiting.threadId,
        question: "Which date works?",
      },
    });
    // Asked after the approval, the question is what it now waits for.
    expect((await taskStore.get(owner.id, task.id)).next).toBe(
      "Waiting for your answer: Which date works?",
    );
    // ...and an approval waits in the person's own conversation with it, which is no task's.
    await database.insert(approvalRequests).values({
      ...request,
      id: randomUUID(),
      runId: randomUUID(),
      action: { ...request.action, threadId: own.threadId },
    });

    const lifecycleRoutes = new Hono<{ Variables: AppVariables }>();
    lifecycleRoutes.route(
      "/api/bots",
      createBotLifecycleRoutes(
        {
          lifecycle: createBotLifecycleStore(database),
          reset: {} as never,
          activity: createActivityStore(database),
          wakeUps: {} as never,
          profiles: profileStore,
          tasks,
        },
        async (context, next) => {
          context.set("actor", {
            id: owner.id,
            email: `${owner.id}@example.test`,
            role: "user",
          });
          await next();
        },
      ),
    );
    try {
      const response = await lifecycleRoutes.request("/api/bots/attention");
      const { bots: rows } = (await response.json()) as AttentionResponse;
      const bot = rows.find((row) => row.agentId === botId);
      expect(bot).toMatchObject({
        approvals: 1,
        questions: 0,
        tasks: { needsInput: 1, ready: 0, failed: 0 },
      });
      // What a badge adds up: the task, and the approval in their own conversation.
      expect(
        (bot?.approvals ?? 0) +
          (bot?.questions ?? 0) +
          (bot?.tasks.needsInput ?? 0),
      ).toBe(2);
    } finally {
      await database
        .delete(workItems)
        .where(
          and(
            eq(workItems.kind, "person.question"),
            eq(workItems.key, questionKey),
          ),
        );
    }
  });

  test("a card its Bot asks with in a task's conversation is the task needing input, never a question too, and its notice opens there", async () => {
    const { owner, botId, item } = await seed();
    script = (input) => reply(input, "Here is a first draft.");
    const task = await start(owner, item.id);
    await tasks.idle();
    const before = await taskStore.get(owner.id, task.id);
    expect(before.status).not.toBe("needs_input");
    if (!before.threadId) throw new Error("The task has no thread.");
    // The run ended on a form the person has not filled in yet (approvals/decision-waits.ts).
    const toolCallId = `${prefix}-form-${randomUUID()}`;
    await createDecisionWaits(database).opened({
      threadId: before.threadId,
      runId: randomUUID(),
      botId,
      calls: [
        { toolCallId, toolName: "askForm", title: "Plan your next project" },
      ],
    });
    const waiting = await taskStore.get(owner.id, task.id);
    expect(waiting.status).toBe("needs_input");
    expect(waiting.next).toBe(
      "Waiting for your answer: Plan your next project",
    );

    const lifecycleRoutes = new Hono<{ Variables: AppVariables }>();
    lifecycleRoutes.route(
      "/api/bots",
      createBotLifecycleRoutes(
        {
          lifecycle: createBotLifecycleStore(database),
          reset: {} as never,
          activity: createActivityStore(database),
          wakeUps: {} as never,
          profiles: profileStore,
          tasks,
        },
        async (context, next) => {
          context.set("actor", {
            id: owner.id,
            email: `${owner.id}@example.test`,
            role: "user",
          });
          await next();
        },
      ),
    );
    try {
      const response = await lifecycleRoutes.request("/api/bots/attention");
      const { bots: rows } = (await response.json()) as AttentionResponse;
      expect(rows.find((row) => row.agentId === botId)).toMatchObject({
        questions: 0,
        approvals: 0,
        tasks: { needsInput: 1 },
        waitingIn: task.channelId,
      });
    } finally {
      await database
        .delete(workItems)
        .where(
          and(
            eq(workItems.kind, DECISION_KIND),
            eq(workItems.key, `${before.threadId}:${toolCallId}`),
          ),
        );
    }
  });
});

/* ------------------------------------------------------------------------------------------------
 * Escouade (#410) : la réponse d'une personne à une question de son collègue IA, reprise par la
 * boucle des réponses (`approvals/person-response-sweep.ts`), comme index.ts la construit. Une
 * réponse dont la reprise échouait restait en file à son unique essai, jamais finie : la tâche se
 * lisait « au travail » pour toujours (`tasks/state.ts` comptait jusqu'à cinq essais), et personne
 * ne disait à la personne que sa réponse n'avait pas été reprise.
 * ---------------------------------------------------------------------------------------------- */

const questions = createApprovalQuestions(database, async () => undefined);
/** Ce que la boucle des réponses a fait savoir hors de l'écran (Slack, téléphone). */
const toldElsewhere: { id: string; text: string; kind: string }[] = [];

/** La boucle des réponses, comme index.ts la construit, avec ce qu'un test y change. */
const answerTick = (
  extra: Partial<Parameters<typeof createPersonResponseTick>[0]> = {},
) =>
  createPersonResponseTick({
    recordDeadlineLine: async () => {},
    approvalQueue: queue,
    personResponseOwner: `${prefix}-person-response`,
    authoriseQuestion: async () => undefined,
    approvalContinuationRunner: runTurn,
    // Lu seulement pour la question d'un objectif, ce que ces questions ne sont jamais.
    responsibilityStore: {} as ResponsibilityStore,
    responsibilityAnswerTurn: () => runTurn,
    // La conversation de la question, par la recherche du serveur (#512).
    sourceForCoordinationRun,
    channelStore,
    actorFor,
    notify: async (_scope, input) => {
      toldElsewhere.push(input);
    },
    auditStore: createAuditStore(database),
    // Escouade (#663) : personne n'est écartée ici.
    ecart: async () => null,
    ...extra,
  });

/** Une tâche dont le collègue IA a posé une question, et la réponse que la personne vient d'y donner. */
async function answeredQuestion() {
  const { owner, botId, item } = await seed();
  script = (input) => reply(input, "Which date should I give Sam?");
  const task = await start(owner, item.id);
  await tasks.idle();
  const { threadId } = await taskStore.get(owner.id, task.id);
  if (!threadId) throw new Error("The task has no thread.");
  const key = `${prefix}-question-${randomUUID()}`;
  await queue.offer({
    kind: "person.question",
    key,
    payload: {
      actorId: owner.id,
      botId,
      threadId,
      runId: randomUUID(),
      channelId: task.channelId,
      question: "Which date should I give Sam?",
      mode: "completed_question",
    },
  });
  expect((await taskStore.get(owner.id, task.id)).status).toBe("needs_input");
  await questions.respond(owner.id, key, "Friday");
  // Sa réponse attend d'être reprise : la tâche travaille.
  expect((await taskStore.get(owner.id, task.id)).status).toBe("working");
  return { owner, botId, task, key, threadId };
}

/** La réponse en file, telle que la boucle l'a laissée. */
async function answerRow(key: string) {
  const [row] = await database
    .select()
    .from(workItems)
    .where(and(eq(workItems.kind, "person.response"), eq(workItems.key, key)));
  if (!row) throw new Error("The answer is not on the queue.");
  return row;
}

/** La ligne que le collègue IA écrit dans la conversation quand il n'a pas pu reprendre la réponse. */
const notPickedUp = (reason: string) =>
  `I couldn't pick up your answer (${reason}), so please send it again.`;

describe("#410 : la réponse à une question du collègue IA", () => {
  test("une reprise qui échoue est dite à la personne, et sa tâche n'est plus « au travail »", async () => {
    const { owner, botId, task, key } = await answeredQuestion();
    script = providerDown;
    const from = toldElsewhere.length;

    await answerTick()();

    const line = notPickedUp("a service didn't answer");
    const after = await taskStore.get(owner.id, task.id);
    expect(after.status).not.toBe("working");
    expect(after.next).toBe(line);
    // Dans la conversation, de la part du collègue IA, et là où la personne a pu répondre.
    expect(await conversation(task.channelId)).toMatchObject({
      lastMessage: line,
      lastMessageAgentId: botId,
      lastMessageSourceId: `person-response:${key}:failed`,
    });
    expect(toldElsewhere.slice(from)).toEqual([
      { id: `person-response:${key}:failed`, text: line, kind: "reply" },
    ]);
    // Arrêtée à son unique essai, avec sa raison pour l'exploitant, et jamais reprise de nouveau.
    const left = await answerRow(key);
    expect(left).toMatchObject({
      attempts: 1,
      finishedAt: null,
      claimedBy: null,
    });
    expect(left.lastError).not.toBeNull();
    const runs = asked.length;
    await answerTick()();
    expect(asked.length).toBe(runs);
  });

  /*
   * Escouade (#603) : le Stop d'une personne ne déclenche ni reprise ni avis d'échec.
   */
  test("#603 : un tour repris arrêté n'est ni relancé ni dit en échec, et le registre dit l'arrêt", async () => {
    const { owner, botId, task, key, threadId } = await answeredQuestion();
    const from = toldElsewhere.length;
    const said = await conversation(task.channelId);
    let tours = 0;
    let lignesDeDelai = 0;
    const stopped = answerTick({
      recordDeadlineLine: async () => {
        lignesDeDelai++;
      },
      // Un lanceur dont le tour finit arrêté : la marque de `lanceurDesReprises` n'existe qu'au
      // typage, et ce tour-ci n'a pas d'échéance à tenir.
      approvalContinuationRunner: (async () => {
        tours += 1;
        throw new TurnStoppedError("The turn was stopped.", "person");
      }) as unknown as LanceurDesReprises,
    });

    await stopped();

    expect(tours).toBe(1);
    // Rien de dit : ni « je n'ai pas pu reprendre », ni ailleurs.
    expect(toldElsewhere.slice(from)).toEqual([]);
    expect((await conversation(task.channelId))?.lastMessageSourceId).toBe(
      said?.lastMessageSourceId,
    );
    // Finie à son unique essai, et jamais reprise.
    expect(await answerRow(key)).toMatchObject({
      attempts: 1,
      finishedAt: expect.any(Date),
      lastError: null,
    });
    await stopped();
    expect(tours).toBe(1);
    expect(lignesDeDelai).toBe(0);
    expect((await taskStore.get(owner.id, task.id)).status).not.toBe("failed");
    const lignes = await database
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, "agent.turn_stopped"),
          eq(auditEvents.actorUserId, owner.id),
        ),
      );
    expect(lignes.map((ligne) => ligne.payload)).toEqual([
      {
        bot: botId,
        stoppedBy: "person",
        work: "question_response",
        thread: threadId,
        ref: key,
      },
    ]);
    // Une personne l'a fait : sans initiateur, comme tout geste d'une personne au registre.
    expect(lignes[0]?.initiatorKind).toBe("person");
  }, 30_000);

  test("#656 : le délai après une réponse est dit une fois, sans la reprendre", async () => {
    const { owner, botId, task, key, threadId } = await answeredQuestion();
    const avis =
      "J'ai reçu votre réponse. Le délai a expiré avant que je termine. Certaines actions ont pu aboutir.";
    const from = toldElsewhere.length;
    let tours = 0;
    const annonces: string[] = [];
    const lignes: unknown[] = [];
    const tick = answerTick({
      recordDeadlineLine: async (ligne) => {
        lignes.push(ligne);
      },
      approvalContinuationRunner: (async () => {
        tours++;
        throw new TurnTimedOutError("The turn reached its time limit.");
      }) as unknown as LanceurDesReprises,
      channelStore: {
        ...channelStore,
        recordActivity(...args) {
          annonces.push(args[2].text);
          return channelStore.recordActivity(...args);
        },
      },
    });

    await tick();
    await tick();

    expect(tours).toBe(1);
    expect(await answerRow(key)).toMatchObject({
      attempts: 2,
      finishedAt: expect.any(Date),
      lastError: null,
    });
    expect(annonces).toEqual([avis]);
    expect(lignes).toEqual([
      {
        ownerUserId: owner.id,
        threadId,
        agentId: botId,
        id: `person-response:${key}:deadline`,
        text: avis,
      },
    ]);
    expect(await conversation(task.channelId)).toMatchObject({
      lastMessage: avis,
      lastMessageAgentId: botId,
      lastMessageSourceId: `person-response:${key}:deadline`,
    });
    expect(toldElsewhere.slice(from)).toEqual([]);
  }, 30_000);

  test("#656 : après la suppression du fil, le premier essai clôt l'avis de délai et le signale une fois au journal", async () => {
    const { task, key } = await answeredQuestion();
    let tours = 0;
    let essaisAvis = 0;
    const tick = answerTick({
      approvalContinuationRunner: (async () => {
        tours++;
        throw new TurnTimedOutError("The turn reached its time limit.");
      }) as unknown as LanceurDesReprises,
      recordDeadlineLine: async ({ threadId }) => {
        essaisAvis++;
        throw new ThreadNotFoundError(threadId);
      },
    });

    await tick(); // La réponse a été reçue. L'avis est en file.
    const journal = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await tick();
      expect(await answerRow(key)).toMatchObject({
        finishedAt: expect.any(Date),
        claimedBy: null,
        lastError:
          "La conversation est introuvable. L'avis de délai est abandonné.",
      });
      await tick();
      expect(essaisAvis).toBe(1);
      expect(tours).toBe(1);
      expect(
        (await conversation(task.channelId))?.lastMessageSourceId,
      ).not.toBe(`person-response:${key}:deadline`);
      expect(journal).toHaveBeenCalledTimes(1);
      expect(JSON.parse(journal.mock.calls[0]![0])).toMatchObject({
        type: "person-response-deadline-thread-gone",
      });
    } finally {
      journal.mockRestore();
    }
  }, 30_000);

  /**
   * Escouade (#683) : une réponse dont le tour a atteint son délai, et dont l'avis n'a pas encore pu
   * s'écrire. `panne` rendue fausse rétablit l'écriture.
   */
  async function avisEnPanne(ageDeLaReponse: string) {
    const { task, key } = await answeredQuestion();
    const laReponse = and(
      eq(workItems.kind, "person.response"),
      eq(workItems.key, key),
    );
    await database
      .update(workItems)
      .set({ createdAt: sql`now() - ${ageDeLaReponse}::interval` })
      .where(laReponse);
    const etat = { panne: true, tours: 0, essais: 0, ecrites: [] as string[] };
    const tick = answerTick({
      approvalContinuationRunner: (async () => {
        etat.tours++;
        throw new TurnTimedOutError("The turn reached its time limit.");
      }) as unknown as LanceurDesReprises,
      recordDeadlineLine: async (ligne) => {
        etat.essais++;
        if (etat.panne) throw new Error("Écriture indisponible.");
        etat.ecrites.push(ligne.id);
      },
    });
    /** L'attente passée : l'avis est dû maintenant. */
    const rendreDu = () =>
      database.update(workItems).set({ runAt: sql`now()` }).where(laReponse);
    return { task, key, laReponse, etat, tick, rendreDu };
  }

  test("#683 : une réponse vieille de sept jours garde ses remises de l'avis, comptées depuis le délai", async () => {
    const { task, key, etat, tick, rendreDu } = await avisEnPanne("8 days");
    const id = `person-response:${key}:deadline`;
    await tick(); // Le tour atteint son délai.
    await tick(); // Première remise, en panne.
    expect(etat).toMatchObject({ tours: 1, essais: 1, ecrites: [] });

    etat.panne = false;
    await rendreDu();
    await tick();
    await tick();
    expect(etat).toEqual({ panne: false, tours: 1, essais: 2, ecrites: [id] });
    expect((await answerRow(key)).finishedAt).not.toBeNull();
    expect((await conversation(task.channelId))?.lastMessageSourceId).toBe(id);
  }, 30_000);

  test("#683 : sept jours après le délai, l'avis n'est plus remis, même si la réponse est plus récente", async () => {
    const { key, laReponse, etat, tick, rendreDu } =
      await avisEnPanne("1 minute");
    await tick();
    await tick();
    expect(etat).toMatchObject({ tours: 1, essais: 1 });
    const delaiVieuxDe = (age: string) =>
      database
        .update(workItems)
        .set({
          payload: sql`${workItems.payload} || jsonb_build_object('deadlineAt', now() - ${age}::interval)`,
        })
        .where(laReponse);

    // Juste avant la fin de la fenêtre : une remise de plus, encore en panne.
    await delaiVieuxDe("6 days 23 hours");
    await rendreDu();
    await tick();
    expect(etat.essais).toBe(2);

    // Juste après : plus rien, même l'écriture rétablie.
    etat.panne = false;
    await delaiVieuxDe("7 days 1 hour");
    await rendreDu();
    await tick();
    expect(etat).toEqual({ panne: false, tours: 1, essais: 2, ecrites: [] });
    expect((await answerRow(key)).finishedAt).toBeNull();
  }, 30_000);

  test("#683 : un avis mis en file avant l'heure du délai garde sa première remise, quel que soit son âge", async () => {
    const { key, laReponse, etat, tick, rendreDu } =
      await avisEnPanne("8 days");
    await tick();
    await database
      .update(workItems)
      .set({ payload: sql`${workItems.payload} - 'deadlineAt'` })
      .where(laReponse);
    await tick();
    expect(etat).toMatchObject({ tours: 1, essais: 1 });
    // Comme avant : après cette remise en échec, l'âge de la réponse compte.
    etat.panne = false;
    await rendreDu();
    await tick();
    expect(etat).toMatchObject({ tours: 1, essais: 1, ecrites: [] });
    expect((await answerRow(key)).finishedAt).toBeNull();
  }, 30_000);

  test("#684 : une panne à la remise de l'avis donne un seul diagnostic, qui dit qu'elle sera retentée", async () => {
    const { key, etat, tick, rendreDu } = await avisEnPanne("1 minute");
    await tick();
    const journal = spyOn(console, "error").mockImplementation(() => {});
    try {
      await tick();
      expect(journal).toHaveBeenCalledTimes(1);
      expect(JSON.parse(journal.mock.calls[0]![0])).toMatchObject({
        type: "person-response-deadline-retry",
        message:
          "L'avis de délai n'a pas pu être remis. Sa remise sera retentée.",
        error: "Écriture indisponible.",
      });
      etat.panne = false;
      await rendreDu();
      await tick();
      await tick();
      expect(journal).toHaveBeenCalledTimes(1);
    } finally {
      journal.mockRestore();
    }
    expect(etat).toEqual({
      panne: false,
      tours: 1,
      essais: 2,
      ecrites: [`person-response:${key}:deadline`],
    });
  }, 30_000);

  test("#656 : après une panne d'écriture du délai, seule la ligne de la conversation est reprise", async () => {
    const { task, key } = await answeredQuestion();
    const id = `person-response:${key}:deadline`;
    let tours = 0;
    const tentatives: string[] = [];
    const ecrites: string[] = [];
    const deps = {
      approvalContinuationRunner: (async () => {
        tours++;
        throw new TurnTimedOutError("The turn reached its time limit.");
      }) as unknown as LanceurDesReprises,
      recordDeadlineLine: async (ligne: { id: string }) => {
        tentatives.push(ligne.id);
        if (tentatives.length === 1) throw new Error("Écriture indisponible.");
        ecrites.push(ligne.id);
      },
    };
    await answerTick(deps)(); // Le tour finit. Seul l'avis reste à faire.
    await answerTick(deps)(); // Première écriture en échec.
    let row = await answerRow(key);
    expect(row.finishedAt).toBeNull();
    expect(row.claimedBy).toBeNull();
    expect(row.runAt.getTime()).toBeGreaterThan(row.updatedAt.getTime());
    expect((await conversation(task.channelId))?.lastMessageSourceId).not.toBe(
      id,
    );
    await answerTick(deps)();
    expect(tentatives).toEqual([id]);

    // Au passage suivant après le délai, deux réplicas peuvent lire la même file.
    await database
      .update(workItems)
      .set({ runAt: sql`now()` })
      .where(
        and(eq(workItems.kind, "person.response"), eq(workItems.key, key)),
      );
    await Promise.all(
      ["a", "b"].map((suffix) =>
        answerTick({
          ...deps,
          personResponseOwner: `${prefix}-avis-${suffix}`,
        })(),
      ),
    );
    await answerTick(deps)();
    row = await answerRow(key);
    expect(row.finishedAt).not.toBeNull();
    expect(tentatives).toEqual([id, id]);
    expect(ecrites).toEqual([id]);
    expect((await conversation(task.channelId))?.lastMessageSourceId).toBe(id);
    expect(tours).toBe(1);
  }, 30_000);

  test("une réponse laissée arrêtée par la boucle d'avant ne garde plus sa tâche « au travail »", async () => {
    const { owner, task, key } = await answeredQuestion();
    // Ce que la boucle laissait d'une reprise en échec : un essai, rendu, jamais fini.
    const before = `${prefix}-before-410`;
    const [item] = await queue.claim({
      kind: "person.response",
      owner: before,
      leaseMs: 60_000,
      maxAttempts: 1,
      only: sql`"work_items"."key" = ${key}`,
    });
    if (!item) throw new Error("The answer was not queued.");
    await queue.release({
      kind: item.kind,
      key,
      owner: before,
      delayMs: 0,
      reason: "The model provider is unavailable (503).",
    });

    expect((await taskStore.get(owner.id, task.id)).status).not.toBe("working");
  });

  test("un tour repris qui s'arrête sur une autre validation n'est pas un échec : la conversation dit ce qu'elle attend, et la réponse est finie", async () => {
    const { owner, task, key } = await answeredQuestion();
    await approvalStore.setEnabled(owner.id, true);
    script = (input) =>
      input.messages.at(-1)?.role === "tool"
        ? reply(input, "I told Sam it's Friday.")
        : callTool(input, "send_message", {
            to: "sam@example.test",
            body: "Friday works for the spec.",
          });
    const from = toldElsewhere.length;
    const before = sent.length;

    await answerTick()();

    // Rien d'envoyé : l'envoi attend la personne, dans la conversation de la tâche.
    expect(sent.length).toBe(before);
    const [request] = await database
      .select()
      .from(approvalRequests)
      .where(
        and(
          eq(approvalRequests.ownerUserId, owner.id),
          eq(approvalRequests.status, "pending"),
        ),
      );
    if (!request) throw new Error("No approval was asked for.");
    expect(await conversation(task.channelId)).toMatchObject({
      lastMessage: "This action is waiting for your approval.",
      lastMessageSourceId: `person-response:${key}:waiting`,
    });
    // Aucun échec dit à la personne, et la réponse est finie : la validation reprend la suite.
    expect(toldElsewhere.slice(from)).toEqual([]);
    expect((await answerRow(key)).finishedAt).not.toBeNull();
    expect((await taskStore.get(owner.id, task.id)).status).toBe("needs_input");

    await approvalService.decide(owner.id, request.id, "allow_once");
    await resumeApproval();

    expect(sent.length).toBe(before + 1);
    expect((await taskStore.get(owner.id, task.id)).status).not.toBe("working");
  });

  test("une conversation occupée n'est pas un échec : la réponse attend sans compter d'essai, puis la personne l'apprend si la conversation reste occupée", async () => {
    const { owner, task, key, threadId } = await answeredQuestion();
    // Le vrai lanceur de tours, dont la conversation est tenue par un autre tour.
    busyThreads.add(threadId);
    const tick = answerTick({
      busyRetry: { firstMs: 60_000, maxMs: 60_000, tries: 1 },
    });
    const from = toldElsewhere.length;
    const runs = asked.length;

    await tick();

    // Le modèle n'a pas été appelé : le verrou est refusé avant que rien ne tourne.
    expect(asked.length).toBe(runs);
    // Rendue sans essai compté, pour une minute plus tard : la tâche travaille encore.
    const waiting = await answerRow(key);
    expect(waiting).toMatchObject({
      attempts: 0,
      finishedAt: null,
      claimedBy: null,
    });
    expect(waiting.payload).toMatchObject({ busyRetries: 1 });
    expect(waiting.runAt.getTime()).toBeGreaterThan(Date.now() + 30_000);
    expect(toldElsewhere.slice(from)).toEqual([]);
    expect((await taskStore.get(owner.id, task.id)).status).toBe("working");

    // Toujours occupée au bout de ses attentes : la personne l'apprend.
    await database
      .update(workItems)
      .set({ runAt: sql`now()` })
      .where(
        and(eq(workItems.kind, "person.response"), eq(workItems.key, key)),
      );
    await tick();

    const line = notPickedUp("the conversation was busy with another reply");
    expect(await conversation(task.channelId)).toMatchObject({
      lastMessage: line,
      lastMessageSourceId: `person-response:${key}:failed`,
    });
    expect(toldElsewhere.slice(from)).toEqual([
      { id: `person-response:${key}:failed`, text: line, kind: "reply" },
    ]);
    expect((await taskStore.get(owner.id, task.id)).status).not.toBe("working");
    expect(asked.length).toBe(runs);
    busyThreads.delete(threadId);
  });

  test("une réponse reprise reste reprise, même si son annonce échoue ensuite", async () => {
    const { owner, task, key } = await answeredQuestion();
    script = (input) => reply(input, "Thanks, I'll tell Sam it's Friday.");
    const runs = asked.length;

    await answerTick({
      notify: async () => {
        throw new Error("The phone gateway is down.");
      },
    })();

    // Le tour a tourné une fois : la réponse est finie, sans échec dit à la personne.
    expect(asked.length).toBe(runs + 1);
    expect((await answerRow(key)).finishedAt).not.toBeNull();
    expect(await conversation(task.channelId)).toMatchObject({
      lastMessage: "Thanks, I'll tell Sam it's Friday.",
      lastMessageSourceId: `person-response:${key}`,
    });
    expect((await taskStore.get(owner.id, task.id)).status).not.toBe("working");
  });
});

/* ------------------------------------------------------------------------------------------------
 * Escouade (#435) : une reprise coupée par un redémarrage. La boucle prend la réponse, son serveur
 * s'arrête pendant le tour, et la ligne reste prise, à son unique essai, son bail passé : aucune
 * prise ne la reprenait, et personne n'était prévenu. Le tour coupé a pu agir (envoyer, écrire), et
 * rien ne dit s'il l'a fait : il n'est jamais refait, la personne l'apprend.
 * ---------------------------------------------------------------------------------------------- */

/** Ce que dit le collègue IA d'une reprise coupée. */
const CUT_OFF =
  "I was cut off partway through picking up your answer, so some of it may already be done: check before you send it again.";

/** Ce que laisse un serveur arrêté pendant la reprise : la réponse prise, jamais rendue, son bail passé. */
async function cutOffAnswer(key: string, claimedAgo = "1 second") {
  const stopped = `${prefix}-arrete-${randomUUID()}`;
  const [item] = await queue.claim({
    kind: "person.response",
    owner: stopped,
    leaseMs: 60_000,
    maxAttempts: 1,
    only: sql`"work_items"."key" = ${key}`,
  });
  if (!item) throw new Error("The answer was not queued.");
  await database
    .update(workItems)
    .set({
      leaseUntil: sql`now() - ${claimedAgo}::interval`,
      updatedAt: sql`now() - ${claimedAgo}::interval`,
    })
    .where(and(eq(workItems.kind, "person.response"), eq(workItems.key, key)));
  return stopped;
}

describe("#435 : une reprise coupée par un redémarrage", () => {
  test("n'est jamais refaite : la personne l'apprend une fois, même de deux réplicas, et sa tâche n'est plus « au travail »", async () => {
    const { owner, botId, task, key } = await answeredQuestion();
    await cutOffAnswer(key);
    script = (input) => reply(input, "Friday, then.");
    const runs = asked.length;
    const from = toldElsewhere.length;

    // Deux boucles à la fois, comme deux réplicas qui redémarrent, puis une de plus.
    await Promise.all([
      answerTick()(),
      answerTick({ personResponseOwner: `${prefix}-autre-replica` })(),
    ]);
    await answerTick()();

    // Le tour coupé n'est pas refait.
    expect(asked.length).toBe(runs);
    // La personne l'apprend, dans la conversation et là où elle a pu répondre, une seule fois.
    expect(await conversation(task.channelId)).toMatchObject({
      lastMessage: CUT_OFF,
      lastMessageAgentId: botId,
      lastMessageSourceId: `person-response:${key}:failed`,
    });
    expect(toldElsewhere.slice(from)).toEqual([
      { id: `person-response:${key}:failed`, text: CUT_OFF, kind: "reply" },
    ]);
    // Rendue, avec sa raison pour l'exploitant : plus rien ne la prend.
    const left = await answerRow(key);
    expect(left).toMatchObject({ finishedAt: null, claimedBy: null });
    expect(left.lastError).toContain("cut off");
    const after = await taskStore.get(owner.id, task.id);
    expect(after.status).not.toBe("working");
    expect(after.next).toBe(CUT_OFF);
  });

  test("une réponse dont la reprise a échoué n'est pas annoncée une seconde fois", async () => {
    const { key } = await answeredQuestion();
    script = providerDown;
    const from = toldElsewhere.length;

    await answerTick()();
    await answerTick()();

    // L'avis de l'échec, seul : la ligne rendue n'est pas prise pour une reprise coupée.
    expect(toldElsewhere.slice(from)).toEqual([
      {
        id: `person-response:${key}:failed`,
        text: notPickedUp("a service didn't answer"),
        kind: "reply",
      },
    ]);
  });

  test("une reprise coupée depuis plus de sept jours part avec la purge, sans avis tardif", async () => {
    const { task, key } = await answeredQuestion();
    await cutOffAnswer(key, "8 days");
    const said = await conversation(task.channelId);
    const from = toldElsewhere.length;

    await answerTick()();

    expect(toldElsewhere.slice(from)).toEqual([]);
    expect(await conversation(task.channelId)).toMatchObject({
      lastMessage: said?.lastMessage,
    });
    expect((await answerRow(key)).claimedBy).not.toBeNull();
  });
});

/* ------------------------------------------------------------------------------------------------
 * Escouade (#457) : une reprise de validation coupée par un redémarrage. La boucle prend la reprise,
 * fait l'action validée, enregistre son résultat, et son serveur s'arrête pendant le tour qui
 * reprend la conversation : la ligne reste prise, son bail passé. Reprise de nouveau, elle refaisait
 * ce tour depuis le même endroit ; à son cinquième essai, plus rien ne la prenait, et personne
 * n'était prévenu. Le tour coupé a pu agir, et rien ne dit jusqu'où : la reprise n'est jamais
 * refaite, la personne l'apprend. La même règle que les réponses (#435, plus haut).
 * ---------------------------------------------------------------------------------------------- */

/** Ce que dit le collègue IA d'une reprise de validation coupée. */
const RESUME_CUT_OFF =
  "I was cut off partway through carrying on after your decision, so some of it may already be done: check before you ask me again.";

/** La reprise d'une demande en file, telle que la boucle l'a laissée. */
async function resumeRow(approvalId: string) {
  const [row] = await database
    .select()
    .from(workItems)
    .where(
      and(eq(workItems.kind, "approval.resume"), eq(workItems.key, approvalId)),
    );
  if (!row) throw new Error("The resume is not on the queue.");
  return row;
}

/**
 * Ce que laisse un serveur arrêté pendant la reprise : la reprise prise, jamais rendue, son bail
 * passé. `during` dit où elle a été coupée : pendant le tour repris (par défaut), l'action validée
 * faite et son résultat enregistré ; pendant l'action, la demande consommée sans résultat ; ou avant
 * que rien ne parte. `attempts`, son essai d'alors.
 */
async function cutOffResume(
  owner: AgentActor,
  request: { id: string; actionDigest: string },
  {
    attempts,
    during = "turn",
  }: { attempts?: number; during?: "turn" | "action" | "nothing" } = {},
) {
  const [item] = await queue.claim({
    kind: "approval.resume",
    owner: `${prefix}-arrete-${randomUUID()}`,
    leaseMs: 60_000,
    only: sql`"work_items"."key" = ${request.id}`,
  });
  if (!item) throw new Error("The resume was not queued.");
  if (during !== "nothing")
    expect(
      await approvalStore.consume(owner.id, request.id, request.actionDigest),
    ).toBe(true);
  if (during === "turn")
    await approvalStore.saveResult(owner.id, request.id, { content: "Sent." });
  await database
    .update(workItems)
    .set({
      leaseUntil: sql`now() - interval '1 second'`,
      updatedAt: sql`now() - interval '1 second'`,
      ...(attempts === undefined ? {} : { attempts }),
    })
    .where(
      and(eq(workItems.kind, "approval.resume"), eq(workItems.key, request.id)),
    );
}

/** La boucle des reprises, qui note ce qu'elle fait savoir hors de l'écran (Slack, téléphone). */
const resumeTelling = (
  extra: Partial<Parameters<typeof createApprovalResumeTick>[0]> = {},
) =>
  resumeTick({
    notify: async (_scope, input) => {
      toldElsewhere.push(input);
    },
    ...extra,
  });

describe("#457 : une reprise de validation coupée par un redémarrage", () => {
  test("n'est jamais refaite : la personne l'apprend une fois, même de deux réplicas, et sa tâche n'est plus « au travail »", async () => {
    const { owner, task, request } = await waitingOnApproval(
      "I sent your reply to Sam.",
    );
    await approvalService.decide(owner.id, request.id, "allow_once");
    await cutOffResume(owner, request);
    const before = sent.length;
    const runs = asked.length;
    const from = toldElsewhere.length;

    // Deux boucles à la fois, comme deux réplicas qui redémarrent, puis une de plus.
    await Promise.all([
      resumeTelling()(),
      resumeTelling({ approvalOwner: `${prefix}-autre-replica` })(),
    ]);
    await resumeTelling()();

    // Ni l'action ni le tour coupé ne sont refaits.
    expect(sent.length).toBe(before);
    expect(asked.length).toBe(runs);
    // La personne l'apprend, dans la conversation et là où elle a pu décider, une seule fois.
    const said = await conversation(task.channelId);
    expect(said).toMatchObject({
      lastMessage: RESUME_CUT_OFF,
      lastMessageAgentId: request.action.botId,
      lastMessageSourceId: `approval:${request.id}:cut-off`,
    });
    expect(toldElsewhere.slice(from)).toEqual([
      {
        id: `approval:${request.id}:cut-off`,
        text: RESUME_CUT_OFF,
        kind: "reply",
      },
    ]);
    // Finie, avec sa raison pour l'exploitant : plus rien ne la prend. La demande est close, son
    // résultat gardé.
    const left = await resumeRow(request.id);
    expect(left).toMatchObject({ claimedBy: null, attempts: 2 });
    expect(left.finishedAt).not.toBeNull();
    expect(left.lastError).toContain("cut off");
    const closed = await approvalStore.get(owner.id, request.id);
    expect(closed.status).toBe("completed");
    expect(closed.result).toEqual({ content: "Sent." });
    const after = await taskStore.get(owner.id, task.id);
    expect(after.status).not.toBe("working");
    expect(after.next).toBe(RESUME_CUT_OFF);
  });

  test("coupée à son cinquième essai, elle est dite aussi, au lieu de rester prise pour toujours", async () => {
    const { owner, task, request } = await waitingOnApproval(
      "I sent your reply to Sam.",
    );
    await approvalService.decide(owner.id, request.id, "allow_once");
    await cutOffResume(owner, request, { attempts: 5 });
    const runs = asked.length;
    const from = toldElsewhere.length;

    await resumeTelling()();

    expect(asked.length).toBe(runs);
    expect(await conversation(task.channelId)).toMatchObject({
      lastMessage: RESUME_CUT_OFF,
      lastMessageSourceId: `approval:${request.id}:cut-off`,
    });
    expect(toldElsewhere.slice(from)).toHaveLength(1);
    expect((await resumeRow(request.id)).finishedAt).not.toBeNull();
    expect((await taskStore.get(owner.id, task.id)).status).not.toBe("working");
  });

  /*
   * Escouade (#457, revue de la PR 489) : coupée avant que rien ne parte, la reprise n'avait rien pu
   * faire. L'action ne part qu'une fois, après `consume`, et le tour seulement après `saveResult`.
   * Traitée comme coupée, la décision de la personne était perdue, et elle lisait qu'une partie
   * était peut-être faite, même après un refus. Elle reprend le chemin normal, sans avis.
   */
  test("coupée avant l'action, elle est reprise comme un premier essai : l'action est faite une fois, le tour repris, sans avis", async () => {
    const { owner, task, request } = await waitingOnApproval(
      "I sent your reply to Sam.",
    );
    await approvalService.decide(owner.id, request.id, "allow_once");
    await cutOffResume(owner, request, { during: "nothing" });
    const before = sent.length;
    const runs = asked.length;
    const from = toldElsewhere.length;

    await resumeTelling()();
    await resumeTelling()();

    expect(sent.length).toBe(before + 1);
    expect(asked.length).toBe(runs + 1);
    expect(await conversation(task.channelId)).toMatchObject({
      lastMessage: "I sent your reply to Sam.",
      lastMessageSourceId: `approval:${request.id}`,
    });
    expect(toldElsewhere.slice(from).map((told) => told.id)).not.toContain(
      `approval:${request.id}:cut-off`,
    );
    expect((await approvalStore.get(owner.id, request.id)).status).toBe(
      "completed",
    );
    const left = await resumeRow(request.id);
    expect(left.finishedAt).not.toBeNull();
    expect(left.lastError).toBeNull();
  });

  test("refusée puis coupée, elle est reprise avec le refus, sans avis", async () => {
    const { owner, task, request } = await waitingOnApproval(
      "Understood, I won't send it.",
    );
    await approvalService.decide(owner.id, request.id, "deny");
    await cutOffResume(owner, request, { during: "nothing" });
    const before = sent.length;
    const runs = asked.length;
    const from = toldElsewhere.length;

    await resumeTelling()();
    await resumeTelling()();

    // Rien d'envoyé, et le tour repris lit le refus de la personne.
    expect(sent.length).toBe(before);
    expect(asked.length).toBe(runs + 1);
    expect(
      asked
        .at(-1)
        ?.messages.some(
          (message) =>
            message.role === "tool" &&
            String(message.content).includes("declined"),
        ),
    ).toBe(true);
    expect(await conversation(task.channelId)).toMatchObject({
      lastMessage: "Understood, I won't send it.",
    });
    expect(toldElsewhere.slice(from).map((told) => told.id)).not.toContain(
      `approval:${request.id}:cut-off`,
    );
    expect((await approvalStore.get(owner.id, request.id)).status).toBe(
      "completed",
    );
  });

  test("coupée pendant l'action validée, elle n'est pas refaite : la conversation s'arrête, et la personne l'apprend", async () => {
    const { owner, task, request } = await waitingOnApproval(
      "I sent your reply to Sam.",
    );
    await approvalService.decide(owner.id, request.id, "allow_once");
    await cutOffResume(owner, request, { during: "action" });
    const before = sent.length;
    const runs = asked.length;
    const from = toldElsewhere.length;

    await resumeTelling()();

    // L'action a peut-être eu lieu : ni refaite, ni annoncée « inconnue » à un tour repris.
    expect(sent.length).toBe(before);
    expect(asked.length).toBe(runs);
    expect(await conversation(task.channelId)).toMatchObject({
      lastMessage: RESUME_CUT_OFF,
      lastMessageSourceId: `approval:${request.id}:cut-off`,
    });
    expect(toldElsewhere.slice(from)).toHaveLength(1);
    const closed = await approvalStore.get(owner.id, request.id);
    expect(closed.status).toBe("completed");
    expect(closed.result?.error).toContain("cut off");
  });

  test("une reprise rendue après un échec n'est pas prise pour coupée : elle est retentée, sans avis", async () => {
    const { owner, task, request } = await waitingOnApproval(
      "I sent your reply to Sam.",
    );
    await approvalService.decide(owner.id, request.id, "allow_once");
    // Le tour repris échoue une fois (le fournisseur du modèle), puis répond.
    let down = 1;
    script = (input) =>
      down-- > 0 ? providerDown(input) : reply(input, "I sent your reply.");
    const runs = asked.length;
    const from = toldElsewhere.length;

    await resumeTelling()();
    expect(await resumeRow(request.id)).toMatchObject({
      attempts: 1,
      claimedBy: null,
      finishedAt: null,
    });
    await database
      .update(workItems)
      .set({ runAt: sql`now()` })
      .where(
        and(
          eq(workItems.kind, "approval.resume"),
          eq(workItems.key, request.id),
        ),
      );
    await resumeTelling()();

    // Retentée comme avant : le tour a tourné deux fois, et la conversation dit sa réponse.
    expect(asked.length - runs).toBe(2);
    expect(toldElsewhere.slice(from).map((told) => told.id)).not.toContain(
      `approval:${request.id}:cut-off`,
    );
    expect((await conversation(task.channelId))?.lastMessage).toBe(
      "I sent your reply.",
    );
    expect((await resumeRow(request.id)).finishedAt).not.toBeNull();
  });
});

/* ------------------------------------------------------------------------------------------------
 * Escouade (#512) : les suites de la PR 489. Une reprise coupée de nouveau après son dernier essai,
 * ou laissée prise par une erreur, n'est plus perdue sans rien dire ; son bail tient tant qu'elle
 * tourne, sans fin ; une tâche qui attend sa conversation occupée ne la dérange plus ; et une seule
 * horloge décide si un tour suit le « fait » d'une tâche.
 * ---------------------------------------------------------------------------------------------- */

/** La reprise d'une demande, laissée prise et son bail passé, comme un serveur arrêté la laisse. */
async function leaseLapsed(approvalId: string) {
  await database
    .update(workItems)
    .set({ leaseUntil: sql`now() - interval '1 second'` })
    .where(
      and(eq(workItems.kind, "approval.resume"), eq(workItems.key, approvalId)),
    );
}

describe("#512 : une reprise de validation n'est jamais perdue sans rien dire", () => {
  test("coupée de nouveau après son dernier essai, avant l'action : rien n'est fait, et la personne l'apprend", async () => {
    const { owner, task, request } = await waitingOnApproval(
      "I sent your reply to Sam.",
    );
    await approvalService.decide(owner.id, request.id, "allow_once");
    // Coupée à son sixième essai, celui qu'a une reprise coupée à son cinquième.
    await cutOffResume(owner, request, { attempts: 6, during: "nothing" });
    const before = sent.length;
    const runs = asked.length;
    const from = toldElsewhere.length;

    await resumeTelling()();
    await resumeTelling()();

    // Ni l'action ni le tour : la reprise n'est plus refaite.
    expect(sent.length).toBe(before);
    expect(asked.length).toBe(runs);
    expect(await conversation(task.channelId)).toMatchObject({
      lastMessage: RESUME_GAVE_UP_LINE,
      lastMessageSourceId: `approval:${request.id}:gave-up`,
    });
    expect(toldElsewhere.slice(from)).toEqual([
      {
        id: `approval:${request.id}:gave-up`,
        text: RESUME_GAVE_UP_LINE,
        kind: "reply",
      },
    ]);
    const left = await resumeRow(request.id);
    expect(left).toMatchObject({ claimedBy: null, attempts: 7 });
    expect(left.finishedAt).not.toBeNull();
    const closed = await approvalStore.get(owner.id, request.id);
    expect(closed.status).toBe("completed");
    expect(closed.result?.error).toContain("before anything was done");
  });

  test("coupée de nouveau après son dernier essai, pendant le tour repris : jamais refaite, et la phrase de la coupure", async () => {
    const { owner, task, request } = await waitingOnApproval(
      "I sent your reply to Sam.",
    );
    await approvalService.decide(owner.id, request.id, "allow_once");
    await cutOffResume(owner, request, { attempts: 6 });
    const before = sent.length;
    const runs = asked.length;
    const from = toldElsewhere.length;

    await resumeTelling()();

    expect(sent.length).toBe(before);
    expect(asked.length).toBe(runs);
    expect(await conversation(task.channelId)).toMatchObject({
      lastMessage: RESUME_CUT_OFF,
      lastMessageSourceId: `approval:${request.id}:cut-off`,
    });
    expect(toldElsewhere.slice(from)).toHaveLength(1);
    expect((await approvalStore.get(owner.id, request.id)).result).toEqual({
      content: "Sent.",
    });
  });

  test("une erreur de base pendant la lecture d'une reprise coupée à son cinquième essai la laisse prise, puis la personne l'apprend", async () => {
    const { owner, task, request } = await waitingOnApproval(
      "I sent your reply to Sam.",
    );
    await approvalService.decide(owner.id, request.id, "allow_once");
    await cutOffResume(owner, request, { attempts: 5 });
    const runs = asked.length;
    const from = toldElsewhere.length;
    // La première lecture de la demande échoue, comme une base qui ne répond plus.
    let down = true;
    const failingOnce = {
      ...approvalService,
      store: {
        ...approvalService.store,
        get: (ownerUserId: string, approvalId: string) => {
          if (down) {
            down = false;
            return Promise.reject(new Error("The database did not answer."));
          }
          return approvalService.store.get(ownerUserId, approvalId);
        },
      },
    };

    await resumeTelling({ approvalService: failingOnce })();

    // Rien de dit, et la reprise reste prise, à son sixième essai.
    expect(toldElsewhere.slice(from)).toEqual([]);
    const held = await resumeRow(request.id);
    expect(held).toMatchObject({ attempts: 6, finishedAt: null });
    expect(held.claimedBy).not.toBeNull();

    // Son bail passé, elle est reprise, coupée, et dite : finie à son dernier recours.
    await leaseLapsed(request.id);
    await resumeTelling()();

    expect(asked.length).toBe(runs);
    expect(await conversation(task.channelId)).toMatchObject({
      lastMessage: RESUME_CUT_OFF,
      lastMessageSourceId: `approval:${request.id}:cut-off`,
    });
    expect(toldElsewhere.slice(from)).toHaveLength(1);
    expect((await resumeRow(request.id)).finishedAt).not.toBeNull();
  });

  test("un abandon qui échoue à son dernier essai la laisse prise, puis la personne l'apprend, l'action faite une seule fois", async () => {
    const { owner, task, request } = await waitingOnApproval(
      "I sent your reply to Sam.",
    );
    await approvalService.decide(owner.id, request.id, "allow_once");
    // À son dernier essai : la prochaine prise est la cinquième.
    await database
      .update(workItems)
      .set({ attempts: 4 })
      .where(
        and(
          eq(workItems.kind, "approval.resume"),
          eq(workItems.key, request.id),
        ),
      );
    const before = sent.length;
    const from = toldElsewhere.length;
    // Le tour repris échoue, et l'abandon, qui reprend la conversation pour le dire, aussi.
    const down: Parameters<
      typeof createApprovalResumeTick
    >[0]["approvalContinuationRunner"] = async () => {
      throw new Error("The model provider is unavailable (503).");
    };

    await resumeTelling({ approvalContinuationRunner: down })();

    expect(sent.length).toBe(before + 1);
    expect(toldElsewhere.slice(from)).toEqual([]);
    const held = await resumeRow(request.id);
    expect(held).toMatchObject({ attempts: 5, finishedAt: null });
    expect(held.claimedBy).not.toBeNull();

    await leaseLapsed(request.id);
    await resumeTelling()();

    // Son résultat enregistré, le tour a pu partir : jamais refaite, l'action faite une fois.
    expect(sent.length).toBe(before + 1);
    expect(await conversation(task.channelId)).toMatchObject({
      lastMessage: RESUME_CUT_OFF,
      lastMessageSourceId: `approval:${request.id}:cut-off`,
    });
    expect(toldElsewhere.slice(from)).toHaveLength(1);
    expect((await resumeRow(request.id)).finishedAt).not.toBeNull();
  });

  test("la purge ne retire pas une reprise encore prise, même après sept jours", async () => {
    const { owner, request } = await waitingOnApproval(
      "I sent your reply to Sam.",
    );
    await approvalService.decide(owner.id, request.id, "allow_once");
    await cutOffResume(owner, request, { attempts: 6 });
    await database
      .update(workItems)
      .set({ updatedAt: sql`now() - interval '8 days'` })
      .where(
        and(
          eq(workItems.kind, "approval.resume"),
          eq(workItems.key, request.id),
        ),
      );

    await purgeSettledResumes(queue);

    expect((await resumeRow(request.id)).finishedAt).toBeNull();
  });
});

describe("#512 : le bail d'une reprise tient tant qu'elle tourne, borné", () => {
  /**
   * Une action validée plus longue que le bail de la reprise. Lente une fois partie seulement : la
   * revérification qui la précède s'arrête à la porte, avant l'envoi (`validateReentry`).
   */
  const slowSend =
    (ms: number) =>
    async (action: { args: unknown; actorId: string; botId: string }) => {
      const sentNow = await sendMessage(
        action.args,
        action.actorId,
        action.botId,
      );
      await Bun.sleep(ms);
      return sentNow;
    };

  /**
   * La reprise de cette demande, due avant tout ce que d'autres tests ont laissé dans la même base :
   * chaque passage prend la plus ancienne d'abord, et l'autre réplique doit tomber sur elle.
   */
  async function dueFirst(approvalId: string) {
    await database
      .update(workItems)
      .set({ runAt: new Date("1980-01-01T00:00:00Z") })
      .where(
        and(
          eq(workItems.kind, "approval.resume"),
          eq(workItems.key, approvalId),
        ),
      );
  }

  /**
   * Une autre réplique, qui passe pendant que la première fait l'action, jusqu'à sa fin. Elle ne
   * passe qu'une fois la reprise prise par la première.
   */
  async function anotherReplicaWhile(
    approvalId: string,
    running: Promise<unknown>,
  ) {
    let done = false;
    void running.finally(() => {
      done = true;
    });
    while (!done && (await resumeRow(approvalId)).claimedBy === null)
      await Bun.sleep(10);
    const other = resumeTelling({
      approvalOwner: `${prefix}-autre-replica-${randomUUID()}`,
      resumeLeaseMs: 300,
    });
    while (!done) {
      await other();
      await Bun.sleep(50);
    }
    await running;
  }

  test("une action plus longue que le bail n'est pas prise pour coupée", async () => {
    const { owner, task, request } = await waitingOnApproval(
      "I sent your reply to Sam.",
    );
    await approvalService.decide(owner.id, request.id, "allow_once");
    await dueFirst(request.id);
    const before = sent.length;
    const from = toldElsewhere.length;

    await anotherReplicaWhile(
      request.id,
      resumeTelling({
        executeApprovedAction: slowSend(1_200),
        resumeLeaseMs: 300,
      })(),
    );

    expect(sent.length).toBe(before + 1);
    expect(toldElsewhere.slice(from).map((told) => told.id)).not.toContain(
      `approval:${request.id}:cut-off`,
    );
    expect((await conversation(task.channelId))?.lastMessage).toBe(
      "I sent your reply to Sam.",
    );
    const left = await resumeRow(request.id);
    expect(left.finishedAt).not.toBeNull();
    expect(left.lastError).toBeNull();
  });

  test("passé sa borne, le bail n'est plus renouvelé : la reprise est lue coupée, jamais refaite", async () => {
    const { owner, task, request } = await waitingOnApproval(
      "I sent your reply to Sam.",
    );
    await approvalService.decide(owner.id, request.id, "allow_once");
    await dueFirst(request.id);
    const before = sent.length;
    const runs = asked.length;
    const from = toldElsewhere.length;

    await anotherReplicaWhile(
      request.id,
      resumeTelling({
        executeApprovedAction: slowSend(2_000),
        resumeLeaseMs: 300,
        resumeRenewalMaxMs: 400,
      })(),
    );

    // L'action, partie, n'est faite qu'une fois ; l'autre réplique la lit coupée, sans tour.
    expect(sent.length).toBe(before + 1);
    expect(asked.length).toBe(runs);
    expect(await conversation(task.channelId)).toMatchObject({
      lastMessage: RESUME_CUT_OFF,
      lastMessageSourceId: `approval:${request.id}:cut-off`,
    });
    expect(
      toldElsewhere
        .slice(from)
        .filter((told) => told.id === `approval:${request.id}:cut-off`),
    ).toHaveLength(1);
  });
});

describe("#512 : une tâche qui attend sa conversation occupée ne la dérange pas", () => {
  test("sa demande n'est pas réécrite à chaque essai, et le point « au travail » de l'autre tour reste allumé", async () => {
    const { owner, botId, item } = await seed();
    const calls: string[] = [];
    const spied = createTaskRunner({
      database,
      store: taskStore,
      channels: channelStore,
      actorFor,
      queue,
      owner: `${prefix}-espion`,
      scopeFor,
      runTask: createTaskTurn({
        channels: {
          recordActivity: (actor, channelId, activity, source) => {
            calls.push(
              `${activity.agentId === null ? "demande" : "ligne"} : ${activity.text}`,
            );
            return channelStore.recordActivity(
              actor,
              channelId,
              activity,
              source,
            );
          },
          signalBusy: (threadId, busy, turn) => {
            calls.push(`au travail : ${busy}`);
            return channelStore.signalBusy(threadId, busy, turn);
          },
        },
        // Escouade (#427) : refusé, le tour retire sa seule échéance de la file des messages.
        forgetTurn: (threadId, turn) => {
          calls.push(`oublié : ${turn.split(":")[0]}`);
          return forgetTurn(database, threadId, turn);
        },
        actorFor,
        runTurn,
        auditStore: createAuditStore(database),
      }),
      retryMs: 0,
      busyRetry: { firstMs: 10 * 60_000, maxMs: 10 * 60_000, tries: 1 },
    });
    everyThreadBusy = true;
    try {
      const resolved = await proactive.resolveSuggestion(
        owner.id,
        item.id,
        "started",
      );
      const task = await spied.startFromItem({
        ownerUserId: owner.id,
        item: resolved,
      });
      await spied.idle();

      // Le premier essai écrit la demande, puis le verrou est refusé : le point reste à l'autre tour.
      expect(calls).toEqual([
        expect.stringMatching(/^demande : /),
        "au travail : true",
        "oublié : tache",
      ]);
      // Escouade (#427) : l'autre tour est celui d'un onglet, que la file des messages attend.
      const [thread] = await database
        .select({ threadId: channelThreads.threadId })
        .from(channelThreads)
        .where(eq(channelThreads.channelId, task.channelId));
      const threadId = thread?.threadId as string;
      await recordTurnState(database, threadId, true, "onglet:t1");
      const working = async () =>
        (
          await database
            .select({ turns: channelThreads.workingTurns })
            .from(channelThreads)
            .where(eq(channelThreads.threadId, threadId))
        )[0]?.turns;
      // L'autre tour répond pendant l'attente.
      await channelStore.recordActivity(
        await actorFor(owner.id),
        task.channelId,
        { text: "The other reply.", agentId: botId, at: new Date() },
        { id: `${prefix}-autre-tour-${randomUUID()}` },
      );
      calls.length = 0;

      await dueNow(task.id);
      await spied.sweep().catch(() => undefined);
      await spied.idle();

      // Ni la demande réécrite, ni le point éteint : seul l'échec, au bout des essais, est dit.
      expect(calls.filter((call) => call.startsWith("demande"))).toEqual([]);
      expect(calls).not.toContain("au travail : false");
      // Ni la file des messages libérée : le tour de l'onglet y est seul, toujours au travail.
      expect(calls).toContain("oublié : tache");
      expect(Object.keys((await working()) ?? {})).toEqual(["onglet:t1"]);
      expect(calls).toContain(
        "ligne : I couldn't finish this: the conversation was busy with another reply.",
      );
    } finally {
      everyThreadBusy = false;
    }
  });
});

describe("#512 : une seule horloge dit si un tour suit le « fait » d'une tâche", () => {
  test("un serveur en avance sur la base : un tour accepté juste après le « fait » rouvre quand même la tâche", async () => {
    const { owner, item } = await seed();
    script = providerDown;
    const task = await start(owner, item.id);
    await tasks.idle();
    expect((await taskStore.get(owner.id, task.id)).status).toBe("failed");
    // Sa dernière ligne, écrite par un serveur dont l'horloge a cinq secondes d'avance sur la base.
    await database
      .update(channels)
      .set({ lastMessageAt: sql`now() + interval '5 seconds'` })
      .where(eq(channels.id, task.channelId));

    const done = await (
      await call(owner.id, `/${task.id}/resolve`, "POST")
    ).json();
    expect(done.task.status).toBe("resolved");

    // Relancée tout de suite : son tour est accepté après le « fait », à l'heure de la base.
    script = (input) => reply(input, "The reply to Sam is drafted.");
    await tasks.again(owner.id, task.id);
    await tasks.idle();
    expect(await taskStore.get(owner.id, task.id)).toMatchObject({
      status: "ready_for_review",
      resolvedAt: null,
    });
  });

  test("faite il y a plus d'une semaine, puis un tour accepté : la liste la montre, par l'heure de la base", async () => {
    const { owner, item } = await seed();
    script = (input) => reply(input, "The reply to Sam is drafted.");
    const task = await start(owner, item.id);
    await tasks.idle();
    // Faite il y a huit jours, son « fait » poussé de dix secondes par une ligne d'un serveur en
    // avance, et un tour accepté cinq secondes après, à l'heure de la base.
    await database
      .update(botTasks)
      .set({
        resolvedAt: sql`now() - interval '8 days' + interval '10 seconds'`,
        updatedAt: sql`now() - interval '8 days'`,
      })
      .where(eq(botTasks.id, task.id));
    await database
      .update(workItems)
      .set({ createdAt: sql`now() - interval '8 days' + interval '5 seconds'` })
      .where(
        and(
          eq(workItems.kind, PROACTIVE_TASK_KIND),
          sql`${workItems.payload}->>'taskId' = ${task.id}`,
        ),
      );

    expect((await taskStore.list(owner.id)).map((row) => row.id)).toContain(
      task.id,
    );
  });
});
