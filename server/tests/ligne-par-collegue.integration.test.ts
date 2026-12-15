// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sql";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import postgres from "postgres";
import { HANDOFF_KIND } from "../src/agents/handoff";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import type { AuditEventInput } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import {
  CHANNEL_ACTIVITY_TOPIC,
  type ChannelActivityEvent,
} from "../src/channels/events";
import {
  createChannelRoutes,
  createChannelStore,
  searchedIn,
} from "../src/channels/routes";
import { currentSubject } from "../src/channels/sujet-en-cours";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import * as schema from "../src/db/schema";
import {
  agentPreferences,
  agentProfiles,
  agents,
  approvalRequests,
  channelAgents,
  channelMemberships,
  channels,
  channelThreads,
  users,
  workItems,
} from "../src/db/schema";
import { createTeamBots } from "../src/team-bots/team-bots";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Escouade (#506, spec 15 §3, « Terminé quand », issue 2) : une ligne par collègue IA dans la barre
 * de gauche, sur une vraie base, par ses routes : `GET /colleagues`, `PUT /colleagues/:agentId/pin`,
 * `GET /search` et `GET /?kind=group`. Les règles pures sont dans `ligne-par-collegue.test.ts`, l'écran
 * dans `app/tests/ligne-par-collegue.test.tsx`.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const store = createChannelStore(
  database,
  profileStore,
  createThreadIdentity("test-deployment"),
);
const teamBots = createTeamBots({
  database,
  connectedServers: async () => new Set(),
});

const prefix = `ligne-par-collegue-${randomUUID()}`;
const createdUserIds: string[] = [];
const createdAgentIds: string[] = [];
const createdChannelIds: string[] = [];

let signedIn: AgentActor | undefined;
const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
  context,
  next,
) => {
  if (!signedIn) throw new Error("No person signed in for this request.");
  context.set("actor", { ...signedIn, email: `${signedIn.id}@example.test` });
  await next();
};
const app = new Hono<{ Variables: AppVariables }>();
app.route("/api/channels", createChannelRoutes(store, requireUser));

/** Escouade (#790) : les mêmes routes, avec un registre qui garde chaque ligne qu'on lui donne. */
const audited: AuditEventInput[] = [];
const auditedApp = new Hono<{ Variables: AppVariables }>();
auditedApp.route(
  "/api/channels",
  createChannelRoutes(store, requireUser, undefined, {
    insert: async (event) => void audited.push(event),
  }),
);

afterEach(async () => {
  signedIn = undefined;
  audited.length = 0;
  const ids = createdChannelIds.splice(0);
  for (let start = 0; start < ids.length; start += 500) {
    const slice = ids.slice(start, start + 500);
    await database
      .delete(channelThreads)
      .where(inArray(channelThreads.channelId, slice));
    await database.delete(channels).where(inArray(channels.id, slice));
  }
  for (const agentId of createdAgentIds.splice(0)) {
    await database
      .delete(agentProfiles)
      .where(eq(agentProfiles.agentId, agentId));
    await database.delete(agents).where(eq(agents.id, agentId));
  }
  for (const userId of createdUserIds.splice(0))
    await database.delete(users).where(eq(users.id, userId));
});

afterAll(async () => {
  await database.$client.close();
});

async function createUser(
  role: AgentActor["role"] = "user",
  groups: string[] = [],
): Promise<AgentActor> {
  const id = `${prefix}-user-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: "Agente", groups });
  createdUserIds.push(id);
  return { id, role };
}

async function createAgent(
  owner: AgentActor,
  name = "Albertine",
  { title = "Courrier", roleDescription = "Répond au courrier." } = {},
) {
  const profile = await profileStore.create(owner, {
    name,
    title,
    roleDescription,
    visibility: "private",
  });
  createdAgentIds.push(profile.id);
  return profile.id;
}

/** Une conversation, plus récente que toutes celles d'avant : son heure de création suffit. */
async function conversation(owner: AgentActor, agentIds: string[]) {
  const channel = await store.create(owner, agentIds);
  createdChannelIds.push(channel.id);
  return channel;
}

/** Un message, de la personne (`agentId` nul) ou d'un collègue IA, à l'heure dite. */
async function said(
  owner: AgentActor,
  channelId: string,
  agentId: string | null,
  at = new Date(),
) {
  await store.recordActivity(owner, channelId, {
    text: agentId ? "Voici le point." : "Où en est le courrier ?",
    agentId,
    at,
  });
}

type Row = {
  agentId: string;
  name: string;
  active: boolean;
  pinned: boolean;
  assigned: boolean;
  currentChannelId: string | null;
  title: string | null;
  lastMessageAt: string | null;
  unread: string[];
  working: boolean;
  waiting: boolean;
};

async function bar(owner: AgentActor): Promise<Row[]> {
  signedIn = owner;
  const response = await app.request("/api/channels/colleagues");
  expect(response.status).toBe(200);
  return ((await response.json()) as { colleagues: Row[] }).colleagues;
}

async function rowOf(owner: AgentActor, agentId: string) {
  return (await bar(owner)).find((row) => row.agentId === agentId);
}

async function pin(
  owner: AgentActor,
  agentId: string,
  pinned: boolean,
  through = app,
) {
  signedIn = owner;
  return through.request(`/api/channels/colleagues/${agentId}/pin`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ pinned }),
  });
}

type Found = {
  colleagues: Row[];
  channels: { id: string; agentIds: string[] }[];
  more: boolean;
};

async function search(owner: AgentActor, q: string): Promise<Found> {
  signedIn = owner;
  const response = await app.request(
    `/api/channels/search?q=${encodeURIComponent(q)}`,
  );
  expect(response.status).toBe(200);
  return (await response.json()) as Found;
}

/**
 * Mille conversations d'un coup, sans passer par `create` : `count` sujets avec ce collègue IA,
 * du plus ancien au plus récent à partir de `from`.
 */
async function manySubjects(
  owner: AgentActor,
  agentId: string,
  count: number,
  from: Date,
) {
  const rows = Array.from({ length: count }, (_, index) => ({
    id: `channel_${randomUUID()}`,
    threadId: `${prefix}-thread-${randomUUID()}`,
    at: new Date(from.getTime() + index * 1_000),
  }));
  for (let start = 0; start < rows.length; start += 500) {
    const slice = rows.slice(start, start + 500);
    await database.insert(channels).values(
      slice.map((row) => ({
        id: row.id,
        name: "Albertine",
        description: "Private agent channel.",
        createdAt: row.at,
        lastMessage: "Voici le point.",
        lastMessageAt: row.at,
        lastMessageAgentId: agentId,
      })),
    );
    await database
      .insert(channelMemberships)
      .values(slice.map((row) => ({ channelId: row.id, userId: owner.id })));
    await database
      .insert(channelAgents)
      .values(slice.map((row) => ({ channelId: row.id, agentId })));
    await database.insert(channelThreads).values(
      slice.map((row) => ({
        channelId: row.id,
        userId: owner.id,
        threadId: row.threadId,
      })),
    );
  }
  createdChannelIds.push(...rows.map((row) => row.id));
  return rows;
}

describe("une ligne par collègue IA", () => {
  test("une ligne par collègue IA avec un sujet, les groupes à part", async () => {
    const owner = await createUser();
    const albertine = await createAgent(owner, "Albertine");
    const bastien = await createAgent(owner, "Bastien");
    await createAgent(owner, "Camille");
    const first = await conversation(owner, [albertine]);
    const second = await conversation(owner, [albertine]);
    await conversation(owner, [bastien]);
    const group = await conversation(owner, [albertine, bastien]);

    const rows = await bar(owner);
    // Camille, sans sujet ni épingle, n'a pas de ligne ; le groupe n'en fait pas une.
    expect(rows.map((row) => row.agentId)).toEqual([bastien, albertine]);
    expect(rows.find((row) => row.agentId === albertine)).toMatchObject({
      name: "Albertine",
      active: true,
      currentChannelId: second.id,
    });

    signedIn = owner;
    const groups = await app.request("/api/channels?kind=group");
    expect(groups.status).toBe(200);
    const { channels: listed } = (await groups.json()) as {
      channels: { id: string }[];
    };
    expect(listed.map((channel) => channel.id)).toEqual([group.id]);
    expect(listed.map((channel) => channel.id)).not.toContain(first.id);
  });

  test("le sujet en cours de la ligne est celui de la règle unique, et le clic y mène par l'adresse", async () => {
    const owner = await createUser();
    const albertine = await createAgent(owner);
    const old = await conversation(owner, [albertine]);
    await conversation(owner, [albertine]);
    await store.rename(owner, old.id, "Le courrier du jour");
    // La personne écrit dans l'ancien : il devient le sujet en cours.
    await store.markCurrentSubject(owner, old.id);

    const row = await rowOf(owner, albertine);
    expect(row?.currentChannelId).toBe(old.id);
    expect(row?.currentChannelId).toBe(
      await currentSubject(database, owner.id, albertine),
    );
    expect(row?.title).toBe("Le courrier du jour");

    // Sans nom donné, le titre est ses premiers mots, comme l'en-tête de la conversation.
    const bastien = await createAgent(owner, "Bastien");
    const unnamed = await conversation(owner, [bastien]);
    await said(owner, unnamed.id, null);
    expect((await rowOf(owner, bastien))?.title).toBe(
      "Où en est le courrier ?",
    );
  });

  test("un collègue IA dont le dernier sujet est au-delà de 50 conversations a sa ligne", async () => {
    const owner = await createUser();
    const albertine = await createAgent(owner, "Albertine");
    const bastien = await createAgent(owner, "Bastien");
    const lone = await conversation(owner, [albertine]);
    await manySubjects(owner, bastien, 60, new Date(Date.now() + 60_000));

    signedIn = owner;
    const page = await app.request("/api/channels");
    const { channels: firstPage } = (await page.json()) as {
      channels: { id: string }[];
    };
    expect(firstPage.map((channel) => channel.id)).not.toContain(lone.id);

    const row = await rowOf(owner, albertine);
    expect(row?.currentChannelId).toBe(lone.id);
  });

  test("un collègue IA masqué n'a de ligne qu'avec un non-lu", async () => {
    const owner = await createUser();
    const albertine = await createAgent(owner);
    const subject = await conversation(owner, [albertine]);
    await said(owner, subject.id, null);
    await profileStore.setHidden(owner, albertine, true);
    expect(await rowOf(owner, albertine)).toBeUndefined();

    await said(owner, subject.id, albertine, new Date(Date.now() + 1_000));
    // Masqué, il reste utilisable : sa ligne ne le lit pas comme supprimé.
    expect(await rowOf(owner, albertine)).toMatchObject({
      name: "Albertine",
      active: true,
      unread: [subject.id],
    });

    signedIn = owner;
    await app.request(`/api/channels/${subject.id}/read`, { method: "PUT" });
    expect(await rowOf(owner, albertine)).toBeUndefined();
  });

  test("un collègue IA supprimé que la personne avait masqué n'a de ligne qu'avec un non-lu", async () => {
    const owner = await createUser();
    const parti = await createAgent(owner, "Parti");
    const subject = await conversation(owner, [parti]);
    await said(owner, subject.id, null);
    await profileStore.setHidden(owner, parti, true);
    await profileStore.softDelete(owner, parti);
    expect(await rowOf(owner, parti)).toBeUndefined();

    await said(owner, subject.id, parti, new Date(Date.now() + 1_000));
    expect(await rowOf(owner, parti)).toMatchObject({
      name: "Parti",
      active: false,
      unread: [subject.id],
    });
  });

  test("un collègue IA épinglé ou assigné a sa ligne sans sujet ; supprimé, ses sujets la gardent", async () => {
    const owner = await createUser();
    const member = await createUser("user", ["support"]);
    const admin = await createUser("admin");
    const pinnedBot = await createAgent(member, "Épinglé");
    const assigned = await createAgent(owner, "Assigné");
    const deleted = await createAgent(member, "Parti");
    await teamBots.publish(owner, assigned, {
      audience: "people",
      emails: [],
      groups: ["support"],
    });
    await teamBots.assign(admin, assigned, "support");
    expect((await pin(member, pinnedBot, true)).status).toBe(200);
    const kept = await conversation(member, [deleted]);
    await profileStore.softDelete(member, deleted);

    const rows = await bar(member);
    expect(rows.find((row) => row.agentId === pinnedBot)).toMatchObject({
      pinned: true,
      currentChannelId: null,
    });
    expect(rows.find((row) => row.agentId === assigned)).toMatchObject({
      pinned: true,
      assigned: true,
    });
    expect(rows.find((row) => row.agentId === deleted)).toMatchObject({
      name: "Parti",
      active: false,
      currentChannelId: kept.id,
    });
  });
});

describe("un sujet supprimé ne compte nulle part", () => {
  test("ni pour la ligne, ni pour ses non-lus, son épingle, son heure ou le masquage", async () => {
    const owner = await createUser();
    const albertine = await createAgent(owner, "Albertine");
    const bastien = await createAgent(owner, "Bastien");
    const camille = await createAgent(owner, "Camille");
    const early = new Date(Date.now() + 1_000);
    const late = new Date(Date.now() + 2_000);

    // Son seul sujet, non lu, supprimé : plus de ligne.
    const only = await conversation(owner, [albertine]);
    await said(owner, only.id, albertine, early);
    // Un sujet gardé, lu ; un autre non lu, épinglé et plus récent, supprimé.
    const kept = await conversation(owner, [bastien]);
    await said(owner, kept.id, null, early);
    const gone = await conversation(owner, [bastien]);
    await said(owner, gone.id, bastien, late);
    await store.setPinned(owner, gone.id, true);
    // Masqué : son seul non-lu est dans un sujet supprimé.
    const quiet = await conversation(owner, [camille]);
    await said(owner, quiet.id, null, early);
    const unread = await conversation(owner, [camille]);
    await said(owner, unread.id, camille, late);
    await profileStore.setHidden(owner, camille, true);

    const before = await bar(owner);
    expect(before.map((row) => row.agentId).sort()).toEqual(
      [albertine, bastien, camille].sort(),
    );

    for (const channel of [only, gone, unread])
      await store.softDelete(owner, channel.id);
    const rows = await bar(owner);
    expect(rows.map((row) => row.agentId)).toEqual([bastien]);
    expect(rows[0]).toMatchObject({
      unread: [],
      pinned: false,
      currentChannelId: kept.id,
      lastMessageAt: early.toISOString(),
    });
  });
});

describe("ce que dit la ligne, tous sujets confondus", () => {
  test("il travaille si l'un de ses sujets a un tour en cours", async () => {
    const owner = await createUser();
    const albertine = await createAgent(owner);
    await conversation(owner, [albertine]);
    const busy = await conversation(owner, [albertine]);
    expect((await rowOf(owner, albertine))?.working).toBe(false);

    await database
      .update(channelThreads)
      .set({ workingUntil: sql`now() + interval '1 minute'` })
      .where(eq(channelThreads.channelId, busy.id));
    expect((await rowOf(owner, albertine))?.working).toBe(true);

    // Une échéance passée ne fait plus travailler : l'onglet fermé en plein tour.
    await database
      .update(channelThreads)
      .set({ workingUntil: sql`now() - interval '1 second'` })
      .where(eq(channelThreads.channelId, busy.id));
    expect((await rowOf(owner, albertine))?.working).toBe(false);

    // Un relais en cours dans l'un de ses sujets le fait travailler aussi.
    const key = `${prefix}-relais-${randomUUID()}`;
    await database.insert(workItems).values({
      kind: HANDOFF_KIND,
      key,
      payload: {
        fromBotId: albertine,
        toBotId: "ana",
        actorId: owner.id,
        threadId: busy.threadId,
        runId: "run-1",
        depth: 1,
        task: "trouver le créneau",
      },
    });
    try {
      expect((await rowOf(owner, albertine))?.working).toBe(true);
    } finally {
      await database.delete(workItems).where(eq(workItems.key, key));
    }
  });

  test("il attend si une validation attend dans l'un de ses sujets, pas dans un groupe", async () => {
    const owner = await createUser();
    const albertine = await createAgent(owner, "Albertine");
    const bastien = await createAgent(owner, "Bastien");
    await conversation(owner, [albertine]);
    const second = await conversation(owner, [albertine]);
    await conversation(owner, [bastien]);
    const group = await conversation(owner, [albertine, bastien]);
    const request = (
      id: string,
      botId: string,
      threadId: string,
      ownerId = owner.id,
    ) => ({
      id: `${prefix}-${id}-${randomUUID()}`,
      ownerUserId: ownerId,
      runId: `run-${id}`,
      toolCallId: `call-${id}`,
      actionDigest: `digest-${id}`,
      action: {
        actorId: ownerId,
        botId,
        toolRef: "mail/send",
        effect: "send" as const,
        scope: "once",
        args: {},
        runId: `run-${id}`,
        threadId,
        toolCallId: `call-${id}`,
        actionDigest: `digest-${id}`,
      },
    });
    // La carte d'une autre personne, même si elle nomme ce collègue IA et ce fil, n'est pas la sienne.
    const other = await createUser();
    await database
      .insert(approvalRequests)
      .values([
        request("autre", albertine, second.threadId, other.id),
      ] as never);
    expect((await rowOf(owner, albertine))?.waiting).toBe(false);

    await database
      .insert(approvalRequests)
      .values([
        request("sujet", albertine, second.threadId),
        request("groupe", bastien, group.threadId),
      ] as never);

    const rows = await bar(owner);
    expect(rows.find((row) => row.agentId === albertine)?.waiting).toBe(true);
    expect(rows.find((row) => row.agentId === bastien)?.waiting).toBe(false);

    // Validée, elle n'attend plus.
    await database
      .update(approvalRequests)
      .set({ status: "approved" })
      .where(eq(approvalRequests.ownerUserId, owner.id));
    expect((await rowOf(owner, albertine))?.waiting).toBe(false);
  });

  test("les non-lus et le dernier message de tous ses sujets ; la conversation d'une autre personne n'y entre pas", async () => {
    const owner = await createUser();
    const other = await createUser();
    const albertine = await createAgent(owner);
    const quiet = await conversation(owner, [albertine]);
    const loud = await conversation(owner, [albertine]);
    const early = new Date(Date.now() + 1_000);
    const late = new Date(Date.now() + 2_000);
    await said(owner, loud.id, albertine, early);
    await said(owner, quiet.id, null, late);

    const row = await rowOf(owner, albertine);
    expect(row?.unread).toEqual([loud.id]);
    expect(row?.lastMessageAt).toBe(late.toISOString());
    // Lu, le point s'éteint.
    signedIn = owner;
    await app.request(`/api/channels/${loud.id}/read`, { method: "PUT" });
    expect((await rowOf(owner, albertine))?.unread).toEqual([]);
    // L'autre personne n'a aucune ligne : ce ne sont pas ses conversations.
    expect(await bar(other)).toEqual([]);
  });
});

describe("les épingles (question 6)", () => {
  test("Désépingler retire l'épingle du collègue IA et celles de ses sujets, pas celles des autres", async () => {
    const owner = await createUser();
    const albertine = await createAgent(owner, "Albertine");
    const bastien = await createAgent(owner, "Bastien");
    const subject = await conversation(owner, [albertine]);
    const elsewhere = await conversation(owner, [bastien]);
    const group = await conversation(owner, [albertine, bastien]);
    for (const channel of [subject, elsewhere, group])
      await store.setPinned(owner, channel.id, true);
    // Une autre personne dans le même sujet, qui l'a épinglé : son épingle reste.
    const other = await createUser();
    await database.insert(channelMemberships).values({
      channelId: subject.id,
      userId: other.id,
      pinnedAt: new Date(),
    });
    expect((await pin(owner, albertine, true)).status).toBe(200);
    expect((await rowOf(owner, albertine))?.pinned).toBe(true);

    expect((await pin(owner, albertine, false)).status).toBe(200);
    expect((await rowOf(owner, albertine))?.pinned).toBe(false);
    const pins = await database
      .select({
        channelId: channelMemberships.channelId,
        pinnedAt: channelMemberships.pinnedAt,
      })
      .from(channelMemberships)
      .where(eq(channelMemberships.userId, owner.id));
    const pinnedIds = pins
      .filter((row) => row.pinnedAt !== null)
      .map((row) => row.channelId)
      .sort();
    expect(pinnedIds).toEqual([elsewhere.id, group.id].sort());
    const [theirs] = await database
      .select({ pinnedAt: channelMemberships.pinnedAt })
      .from(channelMemberships)
      .where(
        and(
          eq(channelMemberships.channelId, subject.id),
          eq(channelMemberships.userId, other.id),
        ),
      );
    expect(theirs?.pinnedAt).not.toBeNull();
    const [preference] = await database
      .select({ pinnedAt: agentPreferences.pinnedAt })
      .from(agentPreferences)
      .where(
        and(
          eq(agentPreferences.userId, owner.id),
          eq(agentPreferences.agentId, albertine),
        ),
      );
    expect(preference?.pinnedAt ?? null).toBeNull();
  });

  test("Désépingler annonce chaque sujet désépinglé à la personne seule, pour ses autres onglets", async () => {
    const owner = await createUser();
    const albertine = await createAgent(owner, "Albertine");
    const first = await conversation(owner, [albertine]);
    const second = await conversation(owner, [albertine]);
    const unpinned = await conversation(owner, [albertine]);
    for (const channel of [first, second])
      await store.setPinned(owner, channel.id, true);
    const ours = new Set([first.id, second.id, unpinned.id]);

    const listener = postgres(testDatabaseUrl(), { max: 1 });
    const barrier = `${prefix}-barriere-${randomUUID()}`;
    const drained = Promise.withResolvers<void>();
    const announced: ChannelActivityEvent[] = [];
    try {
      await listener.listen(CHANNEL_ACTIVITY_TOPIC, (payload) => {
        if (payload === barrier) return drained.resolve();
        const event = JSON.parse(payload) as ChannelActivityEvent;
        if (ours.has(event.channelId)) announced.push(event);
      });
      expect((await pin(owner, albertine, false)).status).toBe(200);
      // NOTIFY suit l'ordre des commits : la barrière arrivée, les annonces d'avant le sont aussi.
      await database.execute(
        sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${barrier})`,
      );
      await drained.promise;
    } finally {
      await listener.end({ timeout: 1 });
    }
    expect(announced.map((event) => event.channelId).sort()).toEqual(
      [first.id, second.id].sort(),
    );
    for (const event of announced)
      expect(event).toMatchObject({
        memberIds: [owner.id],
        pinned: false,
        lastMessageAt: null,
      });
  });

  test("un collègue IA assigné reste en tête après Désépingler", async () => {
    const owner = await createUser();
    const member = await createUser("user", ["support"]);
    const admin = await createUser("admin");
    const assigned = await createAgent(owner, "Assigné");
    await teamBots.publish(owner, assigned, {
      audience: "people",
      emails: [],
      groups: ["support"],
    });
    await teamBots.assign(admin, assigned, "support");
    expect((await pin(member, assigned, false)).status).toBe(200);
    expect((await rowOf(member, assigned))?.pinned).toBe(true);
  });

  test("on n'épingle pas un collègue IA qu'on ne peut pas utiliser", async () => {
    const owner = await createUser();
    const stranger = await createUser();
    const albertine = await createAgent(owner);
    expect((await pin(stranger, albertine, true)).status).toBe(404);
    expect(await bar(stranger)).toEqual([]);
  });

  test("un collègue IA qu'on ne voit pas, ou qui n'existe pas : 404 comme dans /bots, rien au registre (#790)", async () => {
    const owner = await createUser();
    const stranger = await createUser();
    // Budget, le collègue IA privé d'une autre, épinglé par elle : son épingle ne bouge pas.
    const budget = await createAgent(owner, "Budget");
    expect((await pin(owner, budget, true)).status).toBe(200);
    for (const agentId of [budget, `${prefix}-nimporte-quoi`])
      for (const pinned of [false, true]) {
        const response = await pin(stranger, agentId, pinned, auditedApp);
        expect(response.status).toBe(404);
        expect(await response.json()).toMatchObject({
          code: "agent.not_found",
        });
      }
    expect(audited).toEqual([]);
    expect((await rowOf(owner, budget))?.pinned).toBe(true);
  });

  test("le registre ne garde que les épingles qui changent quelque chose (#790)", async () => {
    const owner = await createUser();
    const albertine = await createAgent(owner, "Albertine");
    const through = async (pinned: boolean) =>
      (await pin(owner, albertine, pinned, auditedApp)).status;
    const pinnedAt = async () =>
      (
        await database
          .select({ pinnedAt: agentPreferences.pinnedAt })
          .from(agentPreferences)
          .where(
            and(
              eq(agentPreferences.userId, owner.id),
              eq(agentPreferences.agentId, albertine),
            ),
          )
      )[0]?.pinnedAt ?? null;

    // Rien n'est épinglé : désépingler répond comme avant, et n'inscrit rien.
    expect(await through(false)).toBe(200);
    expect(audited).toEqual([]);
    // Épingler deux fois : une ligne au registre, et l'heure de la première épingle reste.
    expect(await through(true)).toBe(200);
    const first = await pinnedAt();
    expect(first).not.toBeNull();
    expect(await through(true)).toBe(200);
    expect(await pinnedAt()).toEqual(first);
    // Désépingler deux fois : une ligne.
    expect(await through(false)).toBe(200);
    expect(await through(false)).toBe(200);
    expect(audited).toEqual([
      {
        eventType: "bot.pinned",
        targetType: "agent",
        targetId: albertine,
        actorUserId: owner.id,
        payload: { bot: albertine, actor: `${owner.id}@example.test` },
      },
      {
        eventType: "bot.unpinned",
        targetType: "agent",
        targetId: albertine,
        actorUserId: owner.id,
        payload: { bot: albertine, actor: `${owner.id}@example.test` },
      },
    ]);
  });

  test("un collègue IA supprimé dont un sujet est épinglé se désépingle et s'inscrit ; sans rien d'épinglé, il est introuvable (#790)", async () => {
    const owner = await createUser();
    const parti = await createAgent(owner, "Parti");
    const kept = await conversation(owner, [parti]);
    await store.setPinned(owner, kept.id, true);
    await profileStore.softDelete(owner, parti);
    expect((await rowOf(owner, parti))?.pinned).toBe(true);

    expect((await pin(owner, parti, false, auditedApp)).status).toBe(200);
    expect((await rowOf(owner, parti))?.pinned).toBe(false);
    expect(audited.map((event) => [event.eventType, event.targetId])).toEqual([
      ["bot.unpinned", parti],
    ]);
    // Plus rien d'épinglé, et la personne ne peut plus l'utiliser.
    expect((await pin(owner, parti, false, auditedApp)).status).toBe(404);
    expect(audited).toHaveLength(1);
  });
});

describe("la recherche, sur le serveur", () => {
  test("trouve un collègue IA par son nom, un sujet par son titre ou son résumé, un groupe par son titre, au-delà des lignes chargées", async () => {
    const owner = await createUser();
    const other = await createUser();
    const redaction = await createAgent(owner, "Rédaction");
    const bastien = await createAgent(owner, "Bastien");
    const titled = await conversation(owner, [bastien]);
    await store.rename(owner, titled.id, "Budget de l'été");
    const summarized = await conversation(owner, [bastien]);
    await database
      .update(channels)
      .set({ summary: "Préparer le budget des fêtes" })
      .where(eq(channels.id, summarized.id));
    const group = await conversation(owner, [redaction, bastien]);
    await store.rename(owner, group.id, "Budget commun");
    // Cinquante conversations plus récentes : les trouvées sont au-delà de la première page.
    const recent = await manySubjects(
      owner,
      redaction,
      60,
      new Date(Date.now() + 60_000),
    );
    await database
      .update(channels)
      .set({ summary: "Point du jour" })
      .where(
        inArray(
          channels.id,
          recent.map((row) => row.id),
        ),
      );
    // Celle d'une autre personne, et une supprimée, ne se trouvent pas.
    const strangerBot = await createAgent(other, "Budget");
    const foreign = await conversation(other, [strangerBot]);
    await store.rename(other, foreign.id, "Budget secret");
    const gone = await conversation(owner, [bastien]);
    await store.rename(owner, gone.id, "Budget supprimé");
    await store.softDelete(owner, gone.id);

    const byName = await search(owner, "redac");
    expect(byName.colleagues.map((row) => row.agentId)).toEqual([redaction]);

    const byTitle = await search(owner, "BUDGET");
    expect(byTitle.colleagues).toEqual([]);
    expect(byTitle.more).toBe(false);
    expect(byTitle.channels.map((channel) => channel.id).sort()).toEqual(
      [titled.id, summarized.id, group.id].sort(),
    );
    // Sans accents : « l'ete » trouve « l'été ».
    expect((await search(owner, "l'ete")).channels.map((c) => c.id)).toEqual([
      titled.id,
    ]);
    // Les plus récentes d'abord, sans qu'une épinglée passe devant.
    await store.setPinned(owner, titled.id, true);
    expect((await search(owner, "budget")).channels.map((c) => c.id)).toEqual([
      group.id,
      summarized.id,
      titled.id,
    ]);
    // Plus de cinquante : les cinquante plus récentes, et la barre invite à préciser.
    const many = await search(owner, "point du jour");
    expect(many.channels).toHaveLength(50);
    expect(many.more).toBe(true);
  });

  test("un collègue IA masqué se trouve par son nom, sans avoir de ligne", async () => {
    const owner = await createUser();
    const archives = await createAgent(owner, "Archives");
    const subject = await conversation(owner, [archives]);
    await said(owner, subject.id, null);
    await profileStore.setHidden(owner, archives, true);
    expect(await rowOf(owner, archives)).toBeUndefined();
    expect((await search(owner, "archi")).colleagues).toMatchObject([
      { agentId: archives, name: "Archives", active: true },
    ]);
  });

  test("un collègue IA sans sujet se trouve par un mot de son nom, sans qu'aucune conversation se crée (#1421)", async () => {
    const owner = await createUser();
    // Un nom propre au test : un collègue IA public laissé par un autre fichier ne s'y mêle pas.
    const word = `relecture${randomUUID().slice(0, 8)}`;
    const relecture = await createAgent(owner, `${word} de livrable`);
    const masque = await createAgent(owner, `${word} archivée`);
    await profileStore.setHidden(owner, masque, true);
    // La barre ne le montre pas : ni sujet, ni épingle.
    expect(await rowOf(owner, relecture)).toBeUndefined();

    const found = await search(owner, word.toUpperCase());
    expect(found.colleagues.map((row) => row.agentId).sort()).toEqual(
      [relecture, masque].sort(),
    );
    expect(
      found.colleagues.find((row) => row.agentId === relecture),
    ).toMatchObject({
      name: `${word} de livrable`,
      active: true,
      pinned: false,
      currentChannelId: null,
      title: null,
      lastMessageAt: null,
      unread: [],
    });
    // Chercher ne crée rien : le premier envoi crée le sujet, comme depuis la ligne de la barre.
    const memberships = await database
      .select({ channelId: channelMemberships.channelId })
      .from(channelMemberships)
      .where(eq(channelMemberships.userId, owner.id));
    expect(memberships).toEqual([]);
    expect(await rowOf(owner, relecture)).toBeUndefined();
  });

  test("la recherche garde les droits : un collègue IA dont le partage est retiré n'est plus trouvé (#1421)", async () => {
    const owner = await createUser();
    const member = await createUser("user", ["relecture"]);
    const stranger = await createUser();
    const admin = await createUser("admin");
    const word = `partage${randomUUID().slice(0, 8)}`;
    const shared = await createAgent(owner, `${word} commun`);
    const secret = await createAgent(owner, `${word} privé`);
    await teamBots.publish(owner, shared, {
      audience: "people",
      emails: [],
      groups: ["relecture"],
    });

    // Partagé avec son groupe, sans sujet : trouvé. Le privé d'une autre personne : jamais.
    expect(
      (await search(member, word)).colleagues.map((row) => row.agentId),
    ).toEqual([shared]);
    expect((await search(stranger, word)).colleagues).toEqual([]);

    // Le partage retiré, il n'est plus trouvé, tout de suite.
    await teamBots.unpublish(owner, shared);
    expect((await search(member, word)).colleagues).toEqual([]);

    // L'administrateur trouve ce que Collègues IA lui montre (`/bots`) : tous les collègues IA.
    expect(
      (await search(admin, word)).colleagues.map((row) => row.agentId).sort(),
    ).toEqual([shared, secret].sort());
    // Un collègue IA supprimé, sans sujet, n'est plus trouvé, même par l'administrateur.
    await profileStore.softDelete(owner, secret);
    expect(
      (await search(admin, word)).colleagues.map((row) => row.agentId),
    ).toEqual([shared]);
  });

  test("un collègue IA se trouve par un mot de son rôle, après ceux trouvés par leur nom, sans qu'aucune conversation se crée (#1448)", async () => {
    const owner = await createUser();
    // Un mot propre au test : un collègue IA public laissé par un autre fichier ne s'y mêle pas.
    const word = `publies${randomUUID().slice(0, 8)}`;
    const veille = await createAgent(owner, "Veille", {
      title: "Veille réglementaire",
      roleDescription: `Repère les textes ${word} qui concernent le service.`,
    });
    const named = await createAgent(owner, `Textes ${word}`);
    const masque = await createAgent(owner, "Archives", {
      roleDescription: `Range les textes ${word}\net leurs annexes.`,
    });
    await profileStore.setHidden(owner, masque, true);

    const found = await search(owner, `TEXTES ${word.toUpperCase()}`);
    const ids = found.colleagues.map((row) => row.agentId);
    // Le nom d'abord, puis les rôles, le masqué compris : chercher, c'est le demander.
    expect(ids[0]).toBe(named);
    expect(ids.slice(1).sort()).toEqual([veille, masque].sort());
    expect(
      found.colleagues.find((row) => row.agentId === veille),
    ).toMatchObject({
      name: "Veille",
      active: true,
      currentChannelId: null,
      title: null,
    });
    // Son sous-titre aussi, et un saut de ligne ne sépare pas deux mots du rôle.
    expect(
      (await search(owner, "veille reglementaire")).colleagues.map(
        (row) => row.agentId,
      ),
    ).toContain(veille);
    expect(
      (await search(owner, `${word} et leurs`)).colleagues.map(
        (row) => row.agentId,
      ),
    ).toEqual([masque]);
    // Le rôle ne part pas au navigateur, ni dans la recherche ni dans la barre.
    expect(found.colleagues.some((row) => "role" in row)).toBe(false);
    // Chercher ne crée rien : le premier envoi crée le sujet, comme depuis la ligne de la barre.
    const memberships = await database
      .select({ channelId: channelMemberships.channelId })
      .from(channelMemberships)
      .where(eq(channelMemberships.userId, owner.id));
    expect(memberships).toEqual([]);
    const subject = await conversation(owner, [veille]);
    await said(owner, subject.id, null);
    const row = await rowOf(owner, veille);
    expect(row).toBeDefined();
    expect(row && "role" in row).toBe(false);
  });

  test("la recherche par le rôle garde les droits : ni le privé d'une autre personne, ni un collègue IA dont le partage est retiré, même avec un sujet (#1448)", async () => {
    const owner = await createUser();
    const member = await createUser("user", ["relecture"]);
    const stranger = await createUser();
    const name = `relu${randomUUID().slice(0, 8)}`;
    const word = `livrable${randomUUID().slice(0, 8)}`;
    const shared = await createAgent(owner, `Relecture ${name}`, {
      roleDescription: `Relit chaque ${word} avant son envoi.`,
    });
    await teamBots.publish(owner, shared, {
      audience: "people",
      emails: [],
      groups: ["relecture"],
    });

    // Partagé avec son groupe : trouvé par son rôle. Le privé d'une autre personne : jamais.
    expect(
      (await search(member, word)).colleagues.map((row) => row.agentId),
    ).toEqual([shared]);
    expect((await search(stranger, word)).colleagues).toEqual([]);

    // Un sujet, puis le partage retiré : sa ligne reste, en lecture, et se trouve par son nom
    // (#1421), plus par son rôle.
    const subject = await conversation(member, [shared]);
    await said(member, subject.id, null);
    await teamBots.unpublish(owner, shared);
    expect((await search(member, word)).colleagues).toEqual([]);
    expect((await search(member, name)).colleagues).toMatchObject([
      { agentId: shared, active: false },
    ]);
  });

  test("un signe de la recherche se lit tel quel, et une recherche vide est refusée", async () => {
    const owner = await createUser();
    const albertine = await createAgent(owner);
    const percent = await conversation(owner, [albertine]);
    await store.rename(owner, percent.id, "Hausse de 5 %");
    const plain = await conversation(owner, [albertine]);
    await store.rename(owner, plain.id, "Hausse de 5 points");

    expect((await search(owner, "5 %")).channels.map((c) => c.id)).toEqual([
      percent.id,
    ]);
    signedIn = owner;
    expect((await app.request("/api/channels/search?q=%20")).status).toBe(400);
    // Un caractère de contrôle se lit comme une espace : ni erreur 500, ni refus.
    const controlled = await app.request("/api/channels/search?q=%00points");
    expect(controlled.status).toBe(200);
    expect(
      ((await controlled.json()) as Found).channels.map((c) => c.id),
    ).toEqual([plain.id]);
    expect((await app.request("/api/channels/search?q=%00%09")).status).toBe(
      400,
    );
    // Une marque diacritique seule, que les accents retirés laissent vide : pas le motif `%%`.
    const mark = await app.request(
      `/api/channels/search?q=${encodeURIComponent("\u0301")}`,
    );
    expect(mark.status).toBe(200);
    expect(((await mark.json()) as Found).channels).toEqual([]);
  });

  test("un signe du clavier, « ^ » ou « ` », se cherche tel quel, comme la base le garde", async () => {
    const owner = await createUser();
    const albertine = await createAgent(owner);
    const power = await conversation(owner, [albertine]);
    await store.rename(owner, power.id, "Calculer x^2");
    const plain = await conversation(owner, [albertine]);
    await store.rename(owner, plain.id, "Calculer x2");

    expect((await search(owner, "x^2")).channels.map((c) => c.id)).toEqual([
      power.id,
    ]);
    expect((await search(owner, "^")).channels.map((c) => c.id)).toEqual([
      power.id,
    ]);
  });

  test("Œ, Æ et Ÿ, le coréen, les signes japonais et un titre décomposé se trouvent (#790)", async () => {
    const owner = await createUser();
    const albertine = await createAgent(owner);
    const named = async (title: string) => {
      const subject = await conversation(owner, [albertine]);
      await store.rename(owner, subject.id, title);
      return subject.id;
    };
    const oeuvre = await named("Œuvre commune");
    const vitae = await named("CURRICULUM VITÆ");
    const hay = await named("Réunion à L'HAŸ-LES-ROSES");
    const hangeul = await named("한글 회의");
    const kana = await named("がんばる会議");
    // Collé sous sa forme décomposée (NFD) : « E » suivi de l'accent aigu.
    const decomposed = await named("Équipe de nuit");
    // Le coréen et le japonais aussi, décomposés.
    const decomposedKana = await named("がっこう de nuit");
    const ids = async (q: string) =>
      (await search(owner, q)).channels.map((channel) => channel.id);

    expect(await ids("œuvre")).toEqual([oeuvre]);
    expect(await ids("ŒUVRE")).toEqual([oeuvre]);
    expect(await ids("vitæ")).toEqual([vitae]);
    expect(await ids("hay")).toEqual([hay]);
    expect(await ids("haÿ")).toEqual([hay]);
    expect(await ids("한글")).toEqual([hangeul]);
    expect((await ids("が")).sort()).toEqual([kana, decomposedKana].sort());
    expect(await ids("がんばる")).toEqual([kana]);
    expect(await ids("équipe")).toEqual([decomposed]);
    expect(await ids("EQUIPE")).toEqual([decomposed]);
    // Tapé décomposé lui aussi.
    expect(await ids("équipe")).toEqual([decomposed]);
    expect(await ids("がっこう")).toEqual([decomposedKana]);
    // La marque japonaise compte : « か » seul ne trouve ni « が » ni « が » décomposé.
    expect(await ids("か")).toEqual([]);
  });

  test("Œ, Æ et Ÿ se trouvent sans casse sur une base en langue C, que `ilike` ne replie pas (#790)", async () => {
    const found = async (title: string, q: string) => {
      const [row] = await database.execute<{ found: boolean }>(
        sql`select ${searchedIn(q)(sql`${title}::text collate "C"`)} as found`,
      );
      return row?.found;
    };
    // La langue C ne replie que la casse des lettres ASCII.
    const [plainIlike] = await database.execute<{ found: boolean }>(
      sql`select ${"Œuvre"}::text collate "C" ilike '%œuvre%' as found`,
    );
    expect(plainIlike?.found).toBe(false);
    expect(await found("Œuvre commune", "œuvre")).toBe(true);
    expect(await found("œuvre commune", "ŒUVRE")).toBe(true);
    expect(await found("CURRICULUM VITÆ", "vitæ")).toBe(true);
    expect(await found("L'HAŸ-LES-ROSES", "hay")).toBe(true);
    expect(await found("ÉQUIPE", "équipe")).toBe(true);
    expect(await found("ÉQUIPE", "équipe")).toBe(true);
    expect(await found("Budget", "œuvre")).toBe(false);
  });

  test("un sujet sans nom ni résumé se trouve par ses premiers mots", async () => {
    const owner = await createUser();
    const albertine = await createAgent(owner);
    const unnamed = await conversation(owner, [albertine]);
    await said(owner, unnamed.id, null);
    expect(
      (await search(owner, "ou en est le courrier")).channels.map((c) => c.id),
    ).toEqual([unnamed.id]);
  });
});

/*
 * Escouade (#809) : la route reste rapide sur mille conversations, mesuré sans montre. Le plafond de
 * 200 ms d'avant dépendait de la charge de la machine (306 ms en CI, sur une PR sans rapport), et
 * sur un poste au repos il laissait passer les deux régressions qu'il devait arrêter (130 ms). Ce qui
 * rendrait la route lente sur mille conversations se lit sans montre : une requête par conversation
 * ou par collègue IA (N+1), ou une lecture refaite pour chaque conversation sans index qui la mène
 * à sa ligne, qui parcourt alors toute la table ou tout l'index mille fois. Le test compte donc les
 * requêtes que la route envoie, et lit le plan de chacune. Ni l'un ni l'autre ne dépend de la
 * machine. Une lecture faite une seule fois sur toute une table lui échappe : elle reste linéaire.
 */
describe("la mesure", () => {
  type Sent = { query: string; params: unknown[] };

  /**
   * La même route, sur une base qui note chaque requête envoyée. Même client, donc même base et
   * mêmes connexions : seul le relevé change.
   */
  function countedRoute() {
    const sent: Sent[] = [];
    const counted = drizzle({
      client: database.$client,
      schema,
      logger: {
        logQuery: (query, params) => void sent.push({ query, params }),
      },
    });
    const route = new Hono<{ Variables: AppVariables }>();
    route.route(
      "/api/channels",
      createChannelRoutes(
        createChannelStore(
          counted,
          createAgentProfileStore(
            counted,
            new URL("https://managed.example.test/ag-ui"),
          ),
          createThreadIdentity("test-deployment"),
        ),
        requireUser,
      ),
    );
    return async (owner: AgentActor) => {
      sent.length = 0;
      signedIn = owner;
      const started = performance.now();
      const response = await route.request("/api/channels/colleagues");
      const ms = performance.now() - started;
      expect(response.status).toBe(200);
      const { colleagues } = (await response.json()) as { colleagues: Row[] };
      return { rows: colleagues, statements: sent.splice(0), ms };
    };
  }

  /**
   * Les lectures que le plan de ces requêtes refait au moins `times` fois sans que leur index les
   * mène à leurs lignes : une lecture séquentielle, ou un parcours d'index dont la condition ne
   * porte pas sur la première colonne de l'index. Un index se descend par sa première colonne :
   * sans condition sur elle, chaque passage lit l'index entier (PostgreSQL 17, celui de la CI), ou
   * le parcourt par sauts (le skip scan de PostgreSQL 18), même avec une condition sur une autre
   * colonne. Vide quand chaque lecture refaite pour une conversation descend son index par sa
   * première colonne.
   *
   * Une lecture faite une seule fois n'est pas lue ici, même quand elle parcourt toute une table :
   * elle reste linéaire. Seule la lecture refaite pour chaque conversation rend la route
   * quadratique.
   *
   * Même sur mille lignes, Postgres peut préférer une lecture séquentielle. On coupe
   * `enable_seqscan` pour voir comment la requête se sert des index disponibles.
   * `explain analyze` exécute la requête dans une transaction qu'on annule ensuite.
   */
  async function unguidedRepeatedScans(statements: Sent[], times: number) {
    type Node = {
      "Node Type": string;
      "Relation Name"?: string;
      "Index Name"?: string;
      "Index Cond"?: string;
      "Actual Loops": number;
      Plans?: Node[];
    };
    const found: string[] = [];
    const connection = await database.$client.reserve();
    try {
      await connection.unsafe("begin");
      await connection.unsafe("set local enable_seqscan = off");
      // La première colonne de chaque index, écrite comme le plan l'écrit : `user_id`, ou
      // l'expression d'un index sur une expression.
      const leading = new Map(
        (
          (await connection.unsafe(
            `select c.relname as index, pg_get_indexdef(x.indexrelid, 1, true) as key
               from pg_index x join pg_class c on c.oid = x.indexrelid
              where pg_table_is_visible(x.indexrelid)`,
          )) as { index: string; key: string }[]
        ).map(({ index, key }) => [index, key]),
      );
      // Postgres écrit la colonne de l'index à gauche de chaque condition : `(user_id = …)`.
      const visit = (node: Node, query: string) => {
        const index = node["Index Name"];
        const key = index === undefined ? undefined : leading.get(index);
        const guided =
          key !== undefined && (node["Index Cond"] ?? "").includes(`(${key} `);
        if (
          node["Actual Loops"] >= times &&
          (node["Node Type"] === "Seq Scan" || (index !== undefined && !guided))
        )
          found.push(
            `${node["Node Type"]} ${index ?? node["Relation Name"]} × ${node["Actual Loops"]}, ${node["Index Cond"] ?? "sans condition"} : ${query.slice(0, 120)}`,
          );
        for (const child of node.Plans ?? []) visit(child, query);
      };
      for (const { query, params } of statements) {
        const [row] = await connection.unsafe(
          `explain (analyze, format json) ${query}`,
          params,
        );
        visit(
          (row as { "QUERY PLAN": [{ Plan: Node }] })["QUERY PLAN"][0].Plan,
          query,
        );
      }
    } finally {
      await connection.unsafe("rollback");
      connection.release();
    }
    return found;
  }

  test("la route par collègue IA lit mille conversations en autant de requêtes qu'une seule, et par un index pour chacune", async () => {
    const read = countedRoute();
    // La référence : une seule conversation, avec un seul collègue IA.
    const single = await createUser();
    await manySubjects(single, await createAgent(single), 1, new Date());
    // Mille conversations : cent avec chacun de dix collègues IA.
    const owner = await createUser();
    const bots = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        createAgent(owner, `Collègue ${index}`),
      ),
    );
    for (const agentId of bots)
      await manySubjects(owner, agentId, 100, new Date());

    // Si Postgres a analysé les tables vides entre deux tests, il peut parcourir un index
    // entier pour chacune des mille conversations (#1116). On actualise les statistiques
    // des quatre tables remplies par manySubjects avant de mesurer les deux lectures.
    await database.execute(
      sql`analyze ${channels}, ${channelAgents}, ${channelMemberships}, ${channelThreads}`,
    );
    const one = await read(single);
    const thousand = await read(owner);
    // Le temps se consigne pour qui suit la route ; il ne décide de rien.
    console.log(
      JSON.stringify({
        type: "mesure-ligne-par-collegue",
        conversations: 1000,
        requetes: thousand.statements.length,
        ms: Math.round(thousand.ms),
      }),
    );
    expect(one.rows).toHaveLength(1);
    expect(thousand.rows).toHaveLength(10);
    expect(thousand.rows.every((row) => row.unread.length === 100)).toBe(true);
    // Pas une requête de plus par conversation ni par collègue IA.
    expect(thousand.statements.length).toBe(one.statements.length);
    // Ce qui se relit pour chaque conversation descend son index par sa première colonne.
    expect(await unguidedRepeatedScans(thousand.statements, 1000)).toEqual([]);
  }, 60_000);
});
