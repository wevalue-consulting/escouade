// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type RunAgentInput,
} from "@ag-ui/client";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import { SOUS_FIL_PROP } from "@openbot/shared/chaine";
import { SUBAGENT_TOOL, subagentThreadId } from "@openbot/shared/subagent";
import { createTurnRunner } from "@openbot/toolkit/run-turn";
import { and, eq, inArray, sql } from "drizzle-orm";
import { lastValueFrom, Observable, toArray } from "rxjs";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import { createSubagents } from "../src/agents/subagent";
import {
  createAuditStore,
  PERSON_INITIATOR,
  recordAuditEvent,
} from "../src/audit";
import { createChannelStore } from "../src/channels/routes";
import {
  purgeConversationSubthreads,
  linkedRunsQuery,
  purgingSubthreadsOnDelete,
  subagentGuard,
  subthreadsOfConversation,
} from "../src/channels/subthreads";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  auditEvents,
  channels,
  channelThreads,
  users,
} from "../src/db/schema";
import { groupBotThreads } from "../src/db/schema/group";
import { localThreadRuns, localThreads } from "../src/db/schema/threads";
import {
  createLocalThreadPlatform,
  serverRunnerView,
} from "../src/runtime/local-thread-platform";
import { PostgresAgentRunner } from "../src/runtime/postgres-agent-runner";
import { createProductTelemetry } from "../src/telemetry/product";
import { productHeadlessBoundary } from "../src/telemetry/product-boundaries";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Un Bot qui émet `before`, puis attend `gate` avant de répondre et de finir : un tour en cours. */
class GatedAgent extends AbstractAgent {
  constructor(
    private readonly gate: Promise<void>,
    private readonly before: Record<string, unknown>[] = [],
  ) {
    super({ agentId: "agent" });
  }
  run(input: RunAgentInput): Observable<BaseEvent> {
    return new Observable<BaseEvent>((subscriber) => {
      const ids = { threadId: input.threadId, runId: input.runId };
      subscriber.next({ type: EventType.RUN_STARTED, ...ids } as BaseEvent);
      for (const event of this.before) subscriber.next(event as BaseEvent);
      void this.gate.then(() => {
        const messageId = randomUUID();
        for (const event of [
          { type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant" },
          { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: "Fait." },
          { type: EventType.TEXT_MESSAGE_END, messageId },
          { type: EventType.RUN_FINISHED, ...ids },
        ])
          subscriber.next(event as BaseEvent);
        subscriber.complete();
      });
    });
  }
}

/** Lance un run sur le runner durable sans l'attendre ; la promesse résout à sa fin. */
function startRun(
  target: PostgresAgentRunner,
  threadId: string,
  ownerId: string,
  agent: AbstractAgent,
) {
  const userMessage = {
    id: randomUUID(),
    role: "user" as const,
    content: "Tâche.",
  };
  agent.messages = [userMessage];
  return lastValueFrom(
    target
      .run({
        threadId,
        ownerId,
        agent,
        input: {
          runId: randomUUID(),
          threadId,
          messages: [userMessage],
          context: [],
          tools: [],
          state: {},
          forwardedProps: {},
        },
      } as never)
      .pipe(toArray()),
  );
}

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const baseStore = createChannelStore(
  database,
  profileStore,
  createThreadIdentity("test-deployment"),
);
const auditStore = createAuditStore(database);

const prefix = `subthreads-${randomUUID()}`;
const createdUserIds: string[] = [];
const createdAgentIds: string[] = [];
const createdChannelIds: string[] = [];
const createdThreadIds: string[] = [];
const runners: PostgresAgentRunner[] = [];

afterEach(async () => {
  for (const runner of runners.splice(0)) runner.dispose();
  if (createdThreadIds.length > 0)
    await database
      .delete(localThreads)
      .where(inArray(localThreads.id, createdThreadIds.splice(0)));
  for (const channelId of createdChannelIds.splice(0)) {
    await database
      .delete(groupBotThreads)
      .where(eq(groupBotThreads.channelId, channelId));
    await database
      .delete(channelThreads)
      .where(eq(channelThreads.channelId, channelId));
    await database.delete(channels).where(eq(channels.id, channelId));
  }
  for (const agentId of createdAgentIds.splice(0)) {
    await database
      .delete(agentProfiles)
      .where(eq(agentProfiles.agentId, agentId));
    await database.delete(agents).where(eq(agents.id, agentId));
  }
  for (const userId of createdUserIds.splice(0)) {
    await database.delete(users).where(eq(users.id, userId));
  }
});

afterAll(async () => {
  await database.$client.close();
});

async function createUser(): Promise<AgentActor> {
  const id = `${prefix}-user-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: "Agent public" });
  createdUserIds.push(id);
  return { id, role: "user" };
}

async function createAgent(owner: AgentActor, name: string) {
  const profile = await profileStore.create(owner, {
    name,
    title: "Collègue",
    roleDescription: "Aide.",
    visibility: "private",
  });
  createdAgentIds.push(profile.id);
  return profile.id;
}

async function mappedThread(channelId: string, userId: string) {
  const [row] = await database
    .select({ threadId: channelThreads.threadId })
    .from(channelThreads)
    .where(
      and(
        eq(channelThreads.channelId, channelId),
        eq(channelThreads.userId, userId),
      ),
    );
  if (!row) throw new Error("pas de fil pour ce membre");
  return row.threadId;
}

/** Un fil en base, avec un run, comme le runner durable l'écrit. */
async function storeThread(
  id: string,
  ownerId: string,
  messages: unknown[],
  events: unknown[] = [],
): Promise<void> {
  const now = new Date();
  await database.insert(localThreads).values({
    id,
    ownerId,
    agentId: "agent",
    messages,
    createdAt: now,
    updatedAt: now,
  });
  await database.insert(localThreadRuns).values({
    threadId: id,
    runId: randomUUID(),
    agentId: "agent",
    parentRunId: null,
    events,
    createdAt: now,
  });
  createdThreadIds.push(id);
}

/** Les messages d'une conversation qui a lancé un sous-agent par l'appel `toolCallId`. */
function withSubagentCall(toolCallId: string, namedThreadId?: string) {
  return [
    { id: randomUUID(), role: "user", content: "Compare les trois dossiers." },
    {
      id: randomUUID(),
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: toolCallId,
          type: "function",
          function: {
            name: SUBAGENT_TOOL,
            arguments: JSON.stringify({ task: "Lire", answer: "Résumé" }),
          },
        },
      ],
    },
    {
      id: randomUUID(),
      role: "tool",
      toolCallId,
      content: JSON.stringify({
        answer: "Fait.",
        threadId: namedThreadId ?? "00000000-0000-8000-8000-000000000000",
        steps: 2,
      }),
    },
  ];
}

/**
 * Une conversation avec un sous-agent, son fil écrit en base et relu en mémoire. Renvoie le fil du
 * sous-agent.
 */
async function subagentIn(
  parentThreadId: string,
  ownerId: string,
): Promise<string> {
  const toolCallId = `call-${randomUUID()}`;
  const subThreadId = await subagentThreadId(parentThreadId, toolCallId);
  await storeThread(
    parentThreadId,
    ownerId,
    withSubagentCall(toolCallId, subThreadId),
  );
  await storeThread(subThreadId, ownerId, [
    { id: randomUUID(), role: "user", content: "Tâche : lire le dossier." },
    { id: randomUUID(), role: "assistant", content: "Le dossier dit…" },
  ]);
  return subThreadId;
}

async function runner() {
  const created = await PostgresAgentRunner.create({ database });
  runners.push(created);
  return created;
}

async function inBase(threadId: string) {
  const rows = await database
    .select({ id: localThreads.id })
    .from(localThreads)
    .where(eq(localThreads.id, threadId));
  const runs = await database
    .select({ id: localThreadRuns.runId })
    .from(localThreadRuns)
    .where(eq(localThreadRuns.threadId, threadId));
  return rows.length + runs.length > 0;
}

describe("supprimer une conversation supprime les fils de ses sous-agents", () => {
  test("le fil n'est plus lisible, ni en mémoire ni en base, même par son identifiant", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner, "Courrier");
    const store = purgingSubthreadsOnDelete(baseStore, { database });
    const channel = await store.create(owner, [agentId]);
    createdChannelIds.push(channel.id);
    const parent = await mappedThread(channel.id, owner.id);
    const sub = await subagentIn(parent, owner.id);

    const durable = await runner();
    const purging = purgingSubthreadsOnDelete(baseStore, {
      database,
      memory: durable,
    });
    expect(
      durable.getThreadMessages(sub, { ownerId: owner.id }).length,
    ).toBeGreaterThan(0);
    expect(
      (await subthreadsOfConversation({ database }, channel.id)).map(
        (thread) => thread.threadId,
      ),
    ).toEqual([sub]);

    expect(await purging.softDelete(owner, channel.id)).toBe(true);

    expect(durable.getThreadMessages(sub, { ownerId: owner.id })).toEqual([]);
    expect(ɵGLOBAL_STORE.peek(sub)).toBeUndefined();
    expect(await inBase(sub)).toBe(false);
    // L'identifiant reste à son propriétaire : personne d'autre ne peut le reprendre.
    expect(durable.isThreadAccessible(sub, { ownerId: "quelquun" })).toBe(
      false,
    );
    // Un redémarrage ne le fait pas revenir.
    await durable.hydrate();
    expect(ɵGLOBAL_STORE.peek(sub)).toBeUndefined();

    // La conversation elle-même garde son comportement : supprimée en douceur, son fil reste.
    const [row] = await database
      .select({ deletedAt: channels.deletedAt })
      .from(channels)
      .where(eq(channels.id, channel.id));
    expect(row?.deletedAt).not.toBeNull();
    expect(await inBase(parent)).toBe(true);
  });

  test("une répétition ne refait rien, et un refus ne purge rien", async () => {
    const owner = await createUser();
    const stranger = await createUser();
    const agentId = await createAgent(owner, "Veille");
    const channel = await baseStore.create(owner, [agentId]);
    createdChannelIds.push(channel.id);
    const sub = await subagentIn(
      await mappedThread(channel.id, owner.id),
      owner.id,
    );
    const durable = await runner();
    const calls = { peek: 0, forget: 0 };
    const store = purgingSubthreadsOnDelete(baseStore, {
      database,
      memory: {
        peekThread: (threadId) => {
          calls.peek += 1;
          return durable.peekThread(threadId);
        },
        forgetThreads: async (threadIds) => {
          calls.forget += 1;
          await durable.forgetThreads(threadIds);
        },
      },
    });

    await expect(store.softDelete(stranger, channel.id)).rejects.toThrow();
    expect(await inBase(sub)).toBe(true);
    expect(calls).toEqual({ peek: 0, forget: 0 });

    expect(await store.softDelete(owner, channel.id)).toBe(true);
    expect(calls.peek).toBeGreaterThan(0);
    expect(calls.forget).toBe(1);
    expect(await inBase(sub)).toBe(false);

    // Une deuxième suppression renvoie `false` et ne relance pas la purge.
    calls.peek = 0;
    calls.forget = 0;
    expect(await store.softDelete(owner, channel.id)).toBe(false);
    expect(calls).toEqual({ peek: 0, forget: 0 });
  });

  test("un fil d'une autre personne nommé dans un résultat reste", async () => {
    const owner = await createUser();
    const other = await createUser();
    const agentId = await createAgent(owner, "Subventions");
    const channel = await baseStore.create(owner, [agentId]);
    createdChannelIds.push(channel.id);
    const parent = await mappedThread(channel.id, owner.id);
    const foreign = randomUUID();
    await storeThread(foreign, other.id, [
      { id: randomUUID(), role: "user", content: "À moi." },
    ]);
    await storeThread(parent, owner.id, withSubagentCall("call-x", foreign));

    expect(await purgeConversationSubthreads({ database }, channel.id)).toEqual(
      [],
    );
    expect(await inBase(foreign)).toBe(true);
  });

  test("dans un canal de groupe, le fil de chaque collègue perd ses sous-agents", async () => {
    const owner = await createUser();
    const member = await createUser();
    const first = await createAgent(owner, "Courrier");
    const second = await createAgent(owner, "Veille");
    const channel = await baseStore.create(owner, [first, second]);
    createdChannelIds.push(channel.id);

    const subs: string[] = [];
    for (const [userId, agentId] of [
      [owner.id, first],
      [owner.id, second],
      [member.id, first],
    ] as const) {
      const threadId = randomUUID();
      await database.insert(groupBotThreads).values({
        ownerUserId: userId,
        channelId: channel.id,
        agentId,
        threadId,
      });
      subs.push(await subagentIn(threadId, userId));
    }

    const durable = await runner();
    for (const sub of subs) expect(ɵGLOBAL_STORE.peek(sub)).toBeDefined();
    const store = purgingSubthreadsOnDelete(baseStore, {
      database,
      memory: durable,
    });

    expect(await store.softDelete(owner, channel.id)).toBe(true);

    for (const sub of subs) {
      expect(ɵGLOBAL_STORE.peek(sub)).toBeUndefined();
      expect(await inBase(sub)).toBe(false);
    }
  });

  test("les entrées du registre restent", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner, "Courrier");
    const channel = await baseStore.create(owner, [agentId]);
    createdChannelIds.push(channel.id);
    const sub = await subagentIn(
      await mappedThread(channel.id, owner.id),
      owner.id,
    );
    await recordAuditEvent(auditStore, {
      eventType: "channel.deleted",
      targetType: "thread",
      targetId: sub,
      actorUserId: owner.id,
      payload: { note: "entrée posée par le test" },
    });

    const store = purgingSubthreadsOnDelete(baseStore, { database });
    expect(await store.softDelete(owner, channel.id)).toBe(true);
    expect(await inBase(sub)).toBe(false);

    const kept = await database
      .select({ id: auditEvents.id })
      .from(auditEvents)
      .where(eq(auditEvents.targetId, sub));
    expect(kept).toHaveLength(1);
  });

  test("un sous-agent en cours pendant la suppression ne laisse rien, ni en base ni en mémoire", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner, "Courrier");
    const channel = await baseStore.create(owner, [agentId]);
    createdChannelIds.push(channel.id);
    const parent = await mappedThread(channel.id, owner.id);
    const toolCallId = `call-${randomUUID()}`;
    const sub = await subagentThreadId(parent, toolCallId);
    createdThreadIds.push(parent, sub);
    const durable = await runner();

    // Le tour du collègue a lancé l'appel et attend son sous-agent ; rien n'est encore écrit.
    const parentGate = deferred();
    const parentRun = startRun(
      durable,
      parent,
      owner.id,
      new GatedAgent(parentGate.promise, [
        {
          type: EventType.TOOL_CALL_START,
          toolCallId,
          toolCallName: SUBAGENT_TOOL,
          parentMessageId: randomUUID(),
        },
        { type: EventType.TOOL_CALL_END, toolCallId },
      ]),
    );
    const subGate = deferred();
    const subRun = startRun(
      durable,
      sub,
      owner.id,
      new GatedAgent(subGate.promise),
    );
    expect(ɵGLOBAL_STORE.peek(sub)?.isRunning).toBe(true);
    expect(await inBase(parent)).toBe(false);

    const purging = purgingSubthreadsOnDelete(baseStore, {
      database,
      memory: durable,
    });
    expect(await purging.softDelete(owner, channel.id)).toBe(true);

    subGate.resolve();
    await subRun;
    parentGate.resolve();
    await parentRun;
    await durable.flush();

    expect(ɵGLOBAL_STORE.peek(sub)).toBeUndefined();
    expect(durable.getThreadMessages(sub, { ownerId: owner.id })).toEqual([]);
    expect(await inBase(sub)).toBe(false);
    await durable.hydrate();
    expect(ɵGLOBAL_STORE.peek(sub)).toBeUndefined();
  });

  test("un sous-agent que la purge ne voit pas perd son fil en finissant, et aucun ne se lance après", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner, "Veille");
    const channel = await baseStore.create(owner, [agentId]);
    createdChannelIds.push(channel.id);
    const parent = await mappedThread(channel.id, owner.id);
    const durable = await runner();
    const subGate = deferred();
    const subagents = createSubagents({
      turn: {
        admission: async () => new AbortController().signal,
        intelligence: createLocalThreadPlatform(durable),
        runner: serverRunnerView(durable),
        heartbeatMs: 60_000,
      },
      buildAgentFor: async () => new GatedAgent(subGate.promise),
      withdrawApprovals: async () => undefined,
      deletedConversations: subagentGuard({ database, memory: durable }),
    });
    const tool = subagents.toolForRun({
      actorId: owner.id,
      botId: agentId,
      threadId: parent,
      initiator: PERSON_INITIATOR,
    });
    const toolCallId = `call-${randomUUID()}`;
    const sub = await subagentThreadId(parent, toolCallId);
    createdThreadIds.push(sub);

    const answered = tool.execute?.(
      { task: "Lire le dossier.", answer: "Un résumé." },
      { toolCallId } as never,
    );
    while (!ɵGLOBAL_STORE.peek(sub)?.isRunning)
      await new Promise((resolve) => setTimeout(resolve, 5));

    // Le fil parent ne porte pas l'appel : la purge ne peut pas voir ce sous-agent.
    const purging = purgingSubthreadsOnDelete(baseStore, {
      database,
      memory: durable,
    });
    expect(await purging.softDelete(owner, channel.id)).toBe(true);
    expect(ɵGLOBAL_STORE.peek(sub)?.isRunning).toBe(true);

    subGate.resolve();
    const result = JSON.parse(String(await answered)) as { threadId: string };
    expect(result.threadId).toBe(sub);
    await durable.flush();

    expect(ɵGLOBAL_STORE.peek(sub)).toBeUndefined();
    expect(await inBase(sub)).toBe(false);
    await durable.hydrate();
    expect(ɵGLOBAL_STORE.peek(sub)).toBeUndefined();

    const refused = String(
      await tool.execute?.({ task: "Encore.", answer: "Un résumé." }, {
        toolCallId: `call-${randomUUID()}`,
      } as never),
    );
    expect(refused).toContain("has been deleted");
  });

  test("un fil d'une autre conversation nommé dans un résultat reste", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner, "Courrier");
    const deleted = await baseStore.create(owner, [agentId]);
    const other = await baseStore.create(owner, [agentId]);
    createdChannelIds.push(deleted.id, other.id);
    const otherThread = await mappedThread(other.id, owner.id);
    await storeThread(otherThread, owner.id, [
      { id: randomUUID(), role: "user", content: "Une autre conversation." },
    ]);
    await storeThread(
      await mappedThread(deleted.id, owner.id),
      owner.id,
      withSubagentCall("call-y", otherThread),
    );

    const store = purgingSubthreadsOnDelete(baseStore, { database });
    expect(await store.softDelete(owner, deleted.id)).toBe(true);
    expect(await inBase(otherThread)).toBe(true);
  });

  test("une purge qui échoue est signalée, et la suppression tient", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner, "Courrier");
    const channel = await baseStore.create(owner, [agentId]);
    createdChannelIds.push(channel.id);
    const sub = await subagentIn(
      await mappedThread(channel.id, owner.id),
      owner.id,
    );
    const errors: string[] = [];
    const store = purgingSubthreadsOnDelete(baseStore, {
      database,
      memory: {
        peekThread: () => undefined,
        forgetThreads: async () => {
          throw new Error("mémoire indisponible");
        },
      },
      onError: (error, channelId) =>
        errors.push(`${channelId}: ${(error as Error).message}`),
    });

    expect(await store.softDelete(owner, channel.id)).toBe(true);
    expect(errors).toEqual([`${channel.id}: mémoire indisponible`]);
    expect(await inBase(sub)).toBe(true);
  });

  test("un fil d'une autre personne, au préfixe du déploiement et en mémoire, reste à son propriétaire", async () => {
    const owner = await createUser();
    const other = await createUser();
    const mine = await baseStore.create(owner, [
      await createAgent(owner, "Courrier"),
    ]);
    const theirs = await baseStore.create(other, [
      await createAgent(other, "Veille"),
    ]);
    createdChannelIds.push(mine.id, theirs.id);
    // Le fil d'un sous-agent de l'autre personne porte le même préfixe de déploiement que le mien :
    // seul le contrôle de propriétaire l'écarte.
    const foreign = await subagentThreadId(
      await mappedThread(theirs.id, other.id),
      "call-o",
    );
    await storeThread(foreign, other.id, [
      { id: randomUUID(), role: "user", content: "À moi." },
    ]);
    const parent = await mappedThread(mine.id, owner.id);
    await storeThread(parent, owner.id, withSubagentCall("call-x", foreign));
    const durable = await runner();
    expect(ɵGLOBAL_STORE.peek(foreign)?.ownerId).toBe(other.id);
    expect(
      (await subthreadsOfConversation({ database }, mine.id)).map(
        (thread) => thread.threadId,
      ),
    ).toContain(foreign);

    const purging = purgingSubthreadsOnDelete(baseStore, {
      database,
      memory: durable,
    });
    expect(await purging.softDelete(owner, mine.id)).toBe(true);

    expect(ɵGLOBAL_STORE.peek(foreign)?.ownerId).toBe(other.id);
    expect(
      durable.getThreadMessages(foreign, { ownerId: other.id }).length,
    ).toBeGreaterThan(0);
    expect(await inBase(foreign)).toBe(true);
  });

  test("dans un canal de groupe, un sous-agent en cours perd son fil, et aucun ne se lance après", async () => {
    const owner = await createUser();
    const first = await createAgent(owner, "Courrier");
    const second = await createAgent(owner, "Veille");
    const channel = await baseStore.create(owner, [first, second]);
    createdChannelIds.push(channel.id);
    const groupThread = randomUUID();
    await database.insert(groupBotThreads).values({
      ownerUserId: owner.id,
      channelId: channel.id,
      agentId: first,
      threadId: groupThread,
    });
    const durable = await runner();
    const subGate = deferred();
    const subagents = createSubagents({
      turn: {
        admission: async () => new AbortController().signal,
        intelligence: createLocalThreadPlatform(durable),
        runner: serverRunnerView(durable),
        heartbeatMs: 60_000,
      },
      buildAgentFor: async () => new GatedAgent(subGate.promise),
      withdrawApprovals: async () => undefined,
      deletedConversations: subagentGuard({ database, memory: durable }),
    });
    const tool = subagents.toolForRun({
      actorId: owner.id,
      botId: first,
      threadId: groupThread,
      initiator: PERSON_INITIATOR,
    });
    const toolCallId = `call-${randomUUID()}`;
    const sub = await subagentThreadId(groupThread, toolCallId);
    createdThreadIds.push(sub, groupThread);

    const answered = tool.execute?.(
      { task: "Lire le dossier.", answer: "Un résumé." },
      { toolCallId } as never,
    );
    while (!ɵGLOBAL_STORE.peek(sub)?.isRunning)
      await new Promise((resolve) => setTimeout(resolve, 5));
    const purging = purgingSubthreadsOnDelete(baseStore, {
      database,
      memory: durable,
    });
    expect(await purging.softDelete(owner, channel.id)).toBe(true);
    subGate.resolve();
    await answered;
    await durable.flush();

    expect(ɵGLOBAL_STORE.peek(sub)).toBeUndefined();
    expect(await inBase(sub)).toBe(false);
    const refused = String(
      await tool.execute?.({ task: "Encore.", answer: "Un résumé." }, {
        toolCallId: `call-${randomUUID()}`,
      } as never),
    );
    expect(refused).toContain("has been deleted");
  });

  test("groupe : l'appel retiré de l'instantané par le tour suivant est retrouvé dans les runs passés", async () => {
    const owner = await createUser();
    const first = await createAgent(owner, "Courrier");
    const second = await createAgent(owner, "Veille");
    const channel = await baseStore.create(owner, [first, second]);
    createdChannelIds.push(channel.id);
    const groupThread = randomUUID();
    await database.insert(groupBotThreads).values({
      ownerUserId: owner.id,
      channelId: channel.id,
      agentId: first,
      threadId: groupThread,
    });
    // Le tour du collègue a été arrêté par son délai pendant son sous-agent : l'appel reste sans
    // résultat dans l'instantané, et le run arrêté a écrit ses événements.
    const toolCallId = `call-${randomUUID()}`;
    const messageId = randomUUID();
    await storeThread(
      groupThread,
      owner.id,
      [
        {
          id: randomUUID(),
          role: "user",
          content: "Compare les trois dossiers.",
        },
        {
          id: messageId,
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: toolCallId,
              type: "function",
              function: {
                name: SUBAGENT_TOOL,
                arguments: JSON.stringify({ task: "Lire", answer: "Résumé" }),
              },
            },
          ],
        },
      ],
      [
        { type: EventType.RUN_STARTED, threadId: groupThread, runId: "r1" },
        {
          type: EventType.TOOL_CALL_START,
          toolCallId,
          toolCallName: SUBAGENT_TOOL,
          parentMessageId: messageId,
        },
        { type: EventType.TOOL_CALL_END, toolCallId },
        { type: EventType.RUN_ERROR, message: "Run stopped by user" },
      ],
    );
    const sub = await subagentThreadId(groupThread, toolCallId);
    await storeThread(sub, owner.id, [
      { id: randomUUID(), role: "user", content: "Tâche : lire le dossier B." },
      { id: randomUUID(), role: "assistant", content: "Le dossier B dit…" },
    ]);
    const durable = await runner();

    // Le message suivant du groupe : un tour sans navigateur sur le même fil, qui retire l'appel
    // sans résultat et remplace l'instantané.
    const runTurn = createTurnRunner({
      admission: async () => new AbortController().signal,
      intelligence: createLocalThreadPlatform(durable),
      runner: serverRunnerView(durable),
      heartbeatMs: 60_000,
      buildAgentFor: async () => new GatedAgent(Promise.resolve()),
    });
    await runTurn({
      ownerUserId: owner.id,
      routineId: "groupe",
      agentId: first,
      threadId: groupThread,
      instruction: "Et le troisième ?",
      initiator: PERSON_INITIATOR,
    });
    await durable.flush();
    const [row] = await database
      .select({ messages: localThreads.messages })
      .from(localThreads)
      .where(eq(localThreads.id, groupThread));
    expect(JSON.stringify(row?.messages ?? [])).not.toContain(toolCallId);
    expect(ɵGLOBAL_STORE.peek(sub)).toBeDefined();

    const purging = purgingSubthreadsOnDelete(baseStore, {
      database,
      memory: durable,
    });
    expect(await purging.softDelete(owner, channel.id)).toBe(true);

    expect(ɵGLOBAL_STORE.peek(sub)).toBeUndefined();
    expect(await inBase(sub)).toBe(false);
    await durable.hydrate();
    expect(ɵGLOBAL_STORE.peek(sub)).toBeUndefined();
  });

  test("un sous-agent fini dont le tour parent n'a jamais été écrit est retrouvé par son lien", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner, "Chef");
    const channel = await baseStore.create(owner, [agentId]);
    createdChannelIds.push(channel.id);
    const parent = await mappedThread(channel.id, owner.id);
    // L'instantané du parent est celui du tour d'avant : le tour qui a lancé le sous-agent est coupé
    // par un redémarrage et n'écrit rien.
    await storeThread(parent, owner.id, [
      { id: randomUUID(), role: "user", content: "Bonjour." },
      { id: randomUUID(), role: "assistant", content: "Bonjour." },
    ]);
    const durable = await runner();
    /*
     * Escouade (#202) : la préparation du run par l'hôte, celle de la production
     * (`prepareProductRunInput`, `src/index.ts`). Sans elle, le test ne passe que par la branche de
     * l'outil qui pose le lien sans hôte.
     */
    const hote = productHeadlessBoundary(
      await createProductTelemetry({
        privacyKey: "synthetic-key",
        deploymentId: "deployment",
        send: async () => undefined,
      }),
    );
    let preparations = 0;
    const subagents = createSubagents({
      turn: {
        admission: async () => new AbortController().signal,
        intelligence: createLocalThreadPlatform(durable),
        runner: serverRunnerView(durable),
        heartbeatMs: 60_000,
        prepareRunInput: async (input, turn) => {
          preparations += 1;
          return hote(input, turn);
        },
      },
      buildAgentFor: async () => new GatedAgent(Promise.resolve()),
      withdrawApprovals: async () => undefined,
      deletedConversations: subagentGuard({ database, memory: durable }),
    });
    const toolCallId = `call-${randomUUID()}`;
    const sub = await subagentThreadId(parent, toolCallId);
    createdThreadIds.push(sub);
    const result = JSON.parse(
      String(
        await subagents
          .toolForRun({
            actorId: owner.id,
            botId: agentId,
            threadId: parent,
            initiator: PERSON_INITIATOR,
          })
          .execute?.({ task: "Lire le dossier.", answer: "Un résumé." }, {
            toolCallId,
          } as never),
      ),
    ) as { threadId: string };
    expect(result.threadId).toBe(sub);
    await durable.flush();
    expect(await inBase(sub)).toBe(true);
    // La préparation de l'hôte a tourné, et le run écrit porte le lien.
    expect(preparations).toBe(1);
    const [written] = await database
      .select({ events: localThreadRuns.events })
      .from(localThreadRuns)
      .where(eq(localThreadRuns.threadId, sub));
    const started = (
      written?.events as Record<string, unknown>[] | undefined
    )?.find((event) => event.type === EventType.RUN_STARTED) as
      | { input?: { forwardedProps?: Record<string, unknown> } }
      | undefined;
    expect(started?.input?.forwardedProps?.[SOUS_FIL_PROP]).toEqual({
      parent,
      appel: toolCallId,
    });
    // Le redémarrage : la mémoire est relue depuis la base.
    await durable.hydrate();
    expect(
      durable.getThreadMessages(sub, { ownerId: owner.id }).length,
    ).toBeGreaterThan(0);

    const purging = purgingSubthreadsOnDelete(baseStore, {
      database,
      memory: durable,
    });
    expect(await purging.softDelete(owner, channel.id)).toBe(true);

    expect(ɵGLOBAL_STORE.peek(sub)).toBeUndefined();
    expect(await inBase(sub)).toBe(false);
    await durable.hydrate();
    expect(ɵGLOBAL_STORE.peek(sub)).toBeUndefined();
  });

  test("la recherche des liens passe par l'index du parent (#202)", async () => {
    /*
     * Postgres ne prend un index d'expression que si la requête reprend son expression. Sur une
     * table presque vide, il préfère lire la table : on le lui interdit, le temps de la transaction,
     * pour voir s'il sait se servir de l'index.
     */
    const plan = await database.transaction(async (tx) => {
      await tx.execute(sql`set local enable_seqscan = off`);
      const rows = await tx.execute(
        sql`explain ${linkedRunsQuery(database, ["personne"], ["parent"])}`,
      );
      return (rows as unknown as { "QUERY PLAN": string }[])
        .map((row) => row["QUERY PLAN"])
        .join("\n");
    });
    expect(plan).toContain("local_thread_runs_sous_fil_parent_idx");
  });

  test("un lien qui ne correspond pas à son fil ne fait rien supprimer", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner, "Courrier");
    const channel = await baseStore.create(owner, [agentId]);
    createdChannelIds.push(channel.id);
    const parent = await mappedThread(channel.id, owner.id);
    await storeThread(parent, owner.id, [
      { id: randomUUID(), role: "user", content: "Bonjour." },
    ]);
    // Un autre fil de la même personne, dont le run prétend venir de cette conversation.
    const forged = randomUUID();
    await storeThread(
      forged,
      owner.id,
      [{ id: randomUUID(), role: "user", content: "Un autre travail." }],
      [
        {
          type: EventType.RUN_STARTED,
          threadId: forged,
          runId: "r1",
          input: {
            forwardedProps: {
              [SOUS_FIL_PROP]: { parent, appel: "call-forge" },
            },
          },
        },
      ],
    );

    expect(await subthreadsOfConversation({ database }, channel.id)).toEqual(
      [],
    );
    const store = purgingSubthreadsOnDelete(baseStore, { database });
    expect(await store.softDelete(owner, channel.id)).toBe(true);
    expect(await inBase(forged)).toBe(true);
  });

  test("l'effacement attend l'écriture du runner restée en file, puis supprime", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner, "Courrier");
    const channel = await baseStore.create(owner, [agentId]);
    createdChannelIds.push(channel.id);
    const parent = await mappedThread(channel.id, owner.id);
    const sub = await subagentThreadId(parent, "call-w");
    createdThreadIds.push(sub);
    const durable = await runner();

    // Une autre connexion insère le même identifiant sans valider : l'écriture du runner attend.
    const blockerDb = createDatabase(testDatabaseUrl(), { max: 1 });
    const holding = deferred();
    const release = deferred();
    const blocker = blockerDb
      .transaction(async (tx) => {
        await tx.insert(localThreads).values({
          id: sub,
          ownerId: owner.id,
          agentId: "agent",
          messages: [],
          createdAt: new Date(),
          updatedAt: new Date(),
        });
        holding.resolve();
        await release.promise;
        throw new Error("annulée");
      })
      .catch(() => undefined);
    await holding.promise;

    // Le sous-agent finit : le store accepte le run, son écriture part en file et attend.
    await startRun(durable, sub, owner.id, new GatedAgent(Promise.resolve()));
    expect(ɵGLOBAL_STORE.peek(sub)).toBeDefined();

    // L'outil efface le fil : la conversation a été supprimée entre-temps.
    let done = false;
    const discarding = subagentGuard({ database, memory: durable })
      .discard(owner.id, sub)
      .then(() => {
        done = true;
      });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(done).toBe(false);
    release.resolve();
    await blocker;
    await discarding;
    await durable.flush();
    await blockerDb.$client.close();

    expect(await inBase(sub)).toBe(false);
    expect(ɵGLOBAL_STORE.peek(sub)).toBeUndefined();
  });
});
