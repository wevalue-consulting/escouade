// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { TurnRunner } from "@openbot/toolkit/run-turn";
import { eq, inArray, like } from "drizzle-orm";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import {
  createGroupConversations,
  createGroupRoutes,
  createGroupStore,
} from "../src/channels/group";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  channels,
  channelThreads,
  users,
  workItems,
} from "../src/db/schema";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Escouade (#425, spec 14 §5) : dans une conversation de groupe, un message envoyé pendant qu'un
 * collègue IA travaille est accepté, attend, et passe au tour suivant.
 *
 * L'application laisse désormais envoyer pendant un tour (`group-chat.tsx`) et montre le message
 * « En attente » jusqu'à ce que son tour commence. Ce test tient la promesse côté serveur : la route
 * l'accepte pendant le tour (202), le tour en cours ne le lit pas (il a lu la conversation à son
 * début), et le tour suivant, le sien, le lit et y répond, une seule fois. Rien du serveur ne change
 * dans #425 : la file existait (`send`, `submitGroupTurn`, `sweep`).
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const threadIdentity = createThreadIdentity("test-deployment");
const channelStore = createChannelStore(database, profileStore, threadIdentity);
const prefix = `groupe-pendant-${randomUUID()}`;
const createdUsers: string[] = [];
const createdAgents: string[] = [];
const createdChannels: string[] = [];

afterEach(async () => {
  await database.delete(workItems).where(like(workItems.key, `${prefix}%`));
  for (const id of createdChannels.splice(0)) {
    await database
      .delete(channelThreads)
      .where(eq(channelThreads.channelId, id));
    await database.delete(channels).where(eq(channels.id, id));
  }
  if (createdAgents.length) {
    const ids = createdAgents.splice(0);
    await database
      .delete(agentProfiles)
      .where(inArray(agentProfiles.agentId, ids));
    await database.delete(agents).where(inArray(agents.id, ids));
  }
  for (const id of createdUsers.splice(0))
    await database.delete(users).where(eq(users.id, id));
});
afterAll(async () => {
  await database.$client.close();
});

async function person(): Promise<AgentActor> {
  const id = `${prefix}-user-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: "Group Test" });
  createdUsers.push(id);
  return { id, role: "user" };
}
async function bot(owner: AgentActor, name: string) {
  const profile = await profileStore.create(owner, {
    name,
    title: "Tester",
    roleDescription: "Answer briefly.",
    visibility: "private",
  });
  createdAgents.push(profile.id);
  return profile.id;
}

/** The group service as production wires it, with the Bots' turns played by `runTurn`. */
function service(runTurn: TurnRunner) {
  return createGroupConversations({
    ecart: async () => null,
    store: createGroupStore(database, () => threadIdentity.mint()),
    queue: createWorkQueue(database),
    owner: `${prefix}-replica`,
    roster: async (ownerUserId, channelId) => {
      const actor: AgentActor = { id: ownerUserId, role: "user" };
      const channel = await channelStore.get(actor, channelId);
      if (!channel || channel.agentIds.length < 2) return null;
      const bots = [];
      for (const agentId of channel.agentIds) {
        const profile = await profileStore.get(actor, agentId);
        if (profile) bots.push({ id: agentId, name: profile.name });
      }
      return bots;
    },
    runTurn,
    caps: { maxDepth: 1, maxPerRun: 2 },
    mayAddress: async () => true,
    auditStore: { insert: async () => {} },
    progressEveryMs: 0,
  });
}

describe("Escouade (#425) : écrire dans un groupe pendant qu'un collègue IA travaille", () => {
  test("le message envoyé pendant le tour est accepté, attend, et passe au tour suivant, une seule fois", async () => {
    const owner = await person();
    const ada = await bot(owner, "Ada");
    const grace = await bot(owner, "Grace");
    const channel = await channelStore.create(owner, [ada, grace]);
    createdChannels.push(channel.id);

    let entered = () => {};
    const inTurn = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const calls: Parameters<TurnRunner>[0][] = [];
    const conversations = service(async (input) => {
      calls.push(input);
      if (calls.length === 1) {
        // Ada is at work on the first message until the test lets her finish.
        entered();
        await held;
        return { replyText: "I am looking at the opening hours." };
      }
      return { replyText: "Understood: not the market." };
    });
    const routes = createGroupRoutes(conversations, async (context, next) => {
      context.set("actor", { id: owner.id } as never);
      await next();
    });

    const first = `${prefix}-m1`;
    const during = `${prefix}-m2`;
    const correction = "Not the market, it is closed on Saturdays.";
    await conversations.send(owner.id, channel.id, {
      id: first,
      text: "Plan Saturday's errands.",
      agentId: ada,
    });
    const turn = conversations.sweep();
    await inTurn;

    // Pendant le tour : accepté et mis en file, comme l'application l'envoie.
    const response = await routes.request(`/${channel.id}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: during, text: correction, agentId: ada }),
    });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ id: during, queued: true });

    let { messages } = await conversations.list(owner.id, channel.id);
    expect(messages.map((row) => [row.id, row.agentId, row.status])).toEqual([
      [first, null, "completed"],
      [`${first}:${ada}`, ada, "running"],
      [during, null, "completed"],
    ]);
    // Le tour en cours a lu la conversation à son début : le message n'y est pas.
    expect(String(calls[0]?.userMessage?.content)).not.toContain(correction);

    release();
    expect(await turn).toBe(true);
    // Le tour en cours fini, le message n'a toujours aucune réponse : il attend le sien.
    expect(calls).toHaveLength(1);
    ({ messages } = await conversations.list(owner.id, channel.id));
    expect(messages.some((row) => row.id.startsWith(`${during}:`))).toBe(false);

    // Le tour suivant est le sien : Ada le lit et y répond.
    expect(await conversations.sweep()).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.agentId).toBe(ada);
    expect(calls[1]?.instruction).toContain(correction);
    ({ messages } = await conversations.list(owner.id, channel.id));
    expect(
      messages.map((row) => [row.id, row.agentId, row.status, row.text]),
    ).toEqual([
      [first, null, "completed", "Plan Saturday's errands."],
      [
        `${first}:${ada}`,
        ada,
        "completed",
        "I am looking at the opening hours.",
      ],
      [during, null, "completed", correction],
      [`${during}:${ada}`, ada, "completed", "Understood: not the market."],
    ]);

    // Une seule fois : il ne reste aucun tour en file.
    expect(await conversations.sweep()).toBe(false);
    expect(calls).toHaveLength(2);
  });
});
