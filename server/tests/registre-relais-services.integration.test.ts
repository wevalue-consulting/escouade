// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#631) : sur une instance à services, la ligne d'un relais de groupe ne garde pas la
 * réponse relayée, même quand la personne est seule dans le groupe avec ses collègues IA privés.
 *
 * Depuis #560, ce cas gardait la réponse relayée, avec la marque `ownerOnly` (#587) qui la garde à la
 * lecture. Sur une instance à services, l'administrateur garde le registre mais ne lit plus ce
 * qu'une personne confie à ses propres collègues IA (spec 17, question 12) : la ligne n'a que le
 * nombre de caractères, et pas la marque. Le témoin sans services garde le comportement d'avant.
 *
 * Réels : les conversations de groupe, leur file, les magasins des groupes, des canaux et des profils,
 * sur la vraie base. Simulés : le tour d'un collègue IA (sa réponse) et le registre (en mémoire).
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray, like } from "drizzle-orm";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import type { AuditEventInput } from "../src/audit";
import {
  createGroupConversations,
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

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const threadIdentity = createThreadIdentity("test-deployment");
const channelStore = createChannelStore(database, profileStore, threadIdentity);
const prefix = `relais-631-${randomUUID()}`;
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
    .values({ id, email: `${id}@example.test`, name: "Relais 631" });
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

/** Le montant que la personne confie à ses collègues IA, repris dans la réponse relayée. */
const MONTANT = `${randomUUID()} euros`;

/**
 * La personne seule dans un groupe avec ses deux collègues IA privés ; le premier passe la main au
 * second en citant le montant. Rend ce que le registre a reçu.
 */
async function relaisDeGroupe(servicesEnabled: boolean | undefined) {
  const owner = await person();
  const premier = await bot(owner, "Ada");
  const second = await bot(owner, "Grace");
  const [a = "", g = ""] = [premier, second].sort();
  const nomDe = new Map([
    [premier, "Ada"],
    [second, "Grace"],
  ]);
  const channel = await channelStore.create(owner, [a, g]);
  createdChannels.push(channel.id);
  const audit: AuditEventInput[] = [];
  const conversations = createGroupConversations({
    ecart: async () => null,
    store: createGroupStore(database, () => threadIdentity.mint()),
    queue: createWorkQueue(database),
    owner: `${prefix}-replica`,
    roster: async (ownerUserId, channelId) => {
      const actor: AgentActor = { id: ownerUserId, role: "user" };
      const found = await channelStore.get(actor, channelId);
      if (!found || found.agentIds.length < 2) return null;
      const bots = [];
      for (const agentId of found.agentIds) {
        const profile = await profileStore.get(actor, agentId);
        if (profile)
          bots.push({
            id: agentId,
            name: profile.name,
            ownerUserId: profile.ownerUserId,
            visibility: profile.visibility,
          });
      }
      return bots;
    },
    runTurn: async (input) => ({
      replyText:
        input.agentId === a && input.initiator?.kind !== "handoff"
          ? `Le montant est de ${MONTANT}. @${nomDe.get(g)} peux-tu vérifier ?`
          : "Vérifié.",
    }),
    caps: { maxDepth: 1, maxPerRun: 2 },
    mayAddress: async () => true,
    auditStore: {
      insert: async (event) => {
        audit.push(event);
      },
    },
    ...(servicesEnabled === undefined ? {} : { servicesEnabled }),
    progressEveryMs: 0,
  });

  await conversations.send(owner.id, channel.id, {
    id: `${prefix}-${randomUUID()}`,
    text: "Prépare la note",
  });
  for (let i = 0; i < 10 && (await conversations.sweep()); i++) {}

  const relais = audit.filter(
    (event) => event.eventType === "agent.handoff_offered",
  );
  expect(relais).toHaveLength(1);
  return { relais: relais[0], audit, from: a, to: g, channel: channel.id };
}

describe("un relais de groupe, sur une instance à services (#631)", () => {
  test("la personne seule avec ses collègues IA privés : le nombre de caractères, sans la réponse ni la marque", async () => {
    const { relais, audit, from, to, channel } = await relaisDeGroupe(true);

    expect(relais?.payload).toEqual({
      bot: from,
      from,
      to,
      run: expect.any(String),
      depth: 1,
      characters: expect.any(Number),
      group: channel,
    });
    expect(JSON.stringify(audit)).not.toContain(MONTANT);
  });

  test.each([
    ["sans services", false],
    ["sans le dire", undefined],
  ])(
    "témoin %s : la réponse relayée reste, avec la marque (#560, #587)",
    async (_cas, servicesEnabled) => {
      const { relais } = await relaisDeGroupe(servicesEnabled);

      expect(relais?.payload).toMatchObject({ ownerOnly: true });
      expect(String(relais?.payload.task)).toContain(MONTANT);
    },
  );
});
