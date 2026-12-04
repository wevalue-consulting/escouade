// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { ɵGLOBAL_STORE } from "@copilotkit/runtime/v2";
import { SUBAGENT_TOOL, subagentThreadId } from "@openbot/shared/subagent";
import { and, eq, inArray } from "drizzle-orm";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import { createAuditStore, recordAuditEvent } from "../src/audit";
import { createChannelStore } from "../src/channels/routes";
import {
  purgeConversationSubthreads,
  purgingSubthreadsOnDelete,
  subthreadsOfConversation,
} from "../src/channels/subthreads";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  auditEvents,
  channels,
  intelligenceChannelMappings,
  users,
} from "../src/db/schema";
import { groupBotThreads } from "../src/db/schema/group";
import { localThreadRuns, localThreads } from "../src/db/schema/threads";
import { PostgresAgentRunner } from "../src/runtime/postgres-agent-runner";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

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
      .delete(intelligenceChannelMappings)
      .where(eq(intelligenceChannelMappings.channelId, channelId));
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
    .select({ threadId: intelligenceChannelMappings.threadId })
    .from(intelligenceChannelMappings)
    .where(
      and(
        eq(intelligenceChannelMappings.channelId, channelId),
        eq(intelligenceChannelMappings.userId, userId),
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
    events: [],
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
    const store = purgingSubthreadsOnDelete(baseStore, { database });

    await expect(store.softDelete(stranger, channel.id)).rejects.toThrow();
    expect(await inBase(sub)).toBe(true);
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
});
