// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { TurnRunner } from "@openbot/toolkit/run-turn";
import { inArray, like, sql } from "drizzle-orm";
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
  groupMessages,
  users,
  workItems,
} from "../src/db/schema";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Escouade (#1927) : le début d'un groupe de plus de 200 lignes se lit par pages, par la même porte
 * que la fin, et le contexte d'un collègue IA ne s'en allonge pas.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const threadIdentity = createThreadIdentity("test-deployment");
const channelStore = createChannelStore(database, profileStore, threadIdentity);
const store = createGroupStore(database, () => threadIdentity.mint());
const prefix = `groupe-debut-${randomUUID()}`;
const createdUsers: string[] = [];
const createdAgents: string[] = [];
const createdChannels: string[] = [];

let owner: AgentActor;
let other: AgentActor;
let bots: string[] = [];
let group = "";
let calls: Parameters<TurnRunner>[0][] = [];

afterEach(async () => {
  await database.delete(workItems).where(like(workItems.key, `${prefix}%`));
  const made = createdChannels.splice(0);
  await database
    .delete(channelThreads)
    .where(inArray(channelThreads.channelId, made));
  await database.delete(channels).where(inArray(channels.id, made));
  const ids = createdAgents.splice(0);
  await database
    .delete(agentProfiles)
    .where(inArray(agentProfiles.agentId, ids));
  await database.delete(agents).where(inArray(agents.id, ids));
  await database.delete(users).where(inArray(users.id, createdUsers.splice(0)));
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

const conversations = createGroupConversations({
  ecart: async () => null,
  store,
  queue: createWorkQueue(database),
  owner: `${prefix}-replica`,
  roster: async (ownerUserId, channelId) => {
    const actor: AgentActor = { id: ownerUserId, role: "user" };
    const channel = await channelStore.get(actor, channelId);
    return (
      channel?.agentIds.map((id) => ({ id, name: `Bot ${id.slice(0, 6)}` })) ??
      null
    );
  },
  runTurn: async (input) => {
    calls.push(input);
    return { replyText: "Fait." };
  },
  caps: { maxDepth: 1, maxPerRun: 2 },
  mayAddress: async () => true,
  auditStore: { insert: async () => {} },
  progressEveryMs: 0,
  privateShare: { check: async () => null, list: async () => [] } as never,
});

async function get(actor: AgentActor, channel: string, before?: string) {
  const routes = createGroupRoutes(conversations, async (context, next) => {
    context.set("actor", { id: actor.id } as never);
    await next();
  });
  const response = await routes.request(
    `/${channel}${before === undefined ? "" : `?before=${encodeURIComponent(before)}`}`,
  );
  return {
    status: response.status,
    body: (await response.json()) as {
      older: boolean;
      code?: string;
      messages: Record<string, unknown>[];
    },
  };
}

/** Un groupe à lui, avec un second membre au besoin. */
async function newGroup() {
  const channel = await channelStore.create(owner, bots);
  createdChannels.push(channel.id);
  return channel.id;
}
beforeEach(async () => {
  calls = [];
  owner = await person();
  other = await person();
  bots = [];
  for (const name of ["Ada", "Grace"]) {
    const profile = await profileStore.create(owner, {
      name,
      title: "Tester",
      roleDescription: "Answer briefly.",
      visibility: "private",
    });
    createdAgents.push(profile.id);
    bots.push(profile.id);
  }
  group = await newGroup();
});

const lineId = (index: number, channel = group) =>
  `${prefix}:${channel}:${String(index).padStart(4, "0")}`;

/** `count` lignes, à `microseconds` d'écart. */
async function write(count: number, microseconds: number, channel = group) {
  await database.insert(groupMessages).values(
    Array.from({ length: count }, (_, index) => ({
      id: lineId(index, channel),
      channelId: channel,
      ownerUserId: owner.id,
      text: `ligne ${lineId(index, channel)}`,
      createdAt: sql`timestamptz '2026-12-01 08:00:00+00' + ${index * microseconds} * interval '1 microsecond'`,
    })),
  );
}

async function readAll(between?: () => Promise<void>) {
  const pages: string[][] = [];
  let before: string | undefined;
  for (;;) {
    const { status, body } = await get(owner, group, before);
    expect(status).toBe(200);
    const ids = body.messages.map(({ id }) => String(id));
    pages.unshift(ids);
    if (!body.older) return pages;
    before = ids[0];
    await between?.();
  }
}

for (const [what, microseconds] of [
  ["à une seconde d'écart", 1_000_000],
  // Une date en JavaScript s'arrête à la milliseconde : ces lignes y ont la même.
  ["à une microseconde d'écart", 1],
  // La base ne les départage que par leur identifiant.
  ["de la même microseconde", 0],
] as const)
  test(`450 lignes ${what} se lisent page par page, sans perte ni doublon`, async () => {
    await write(450, microseconds);
    const pages = await readAll();
    expect(pages.map((page) => page.length)).toEqual([50, 200, 200]);
    expect(pages.flat()).toEqual(
      Array.from({ length: 450 }, (_, index) => lineId(index)),
    );
  });

test("200 lignes tiennent en une page, qui ne dit pas qu'il en reste", async () => {
  await write(200, 1);
  const { body } = await get(owner, group);
  expect(body.messages).toHaveLength(200);
  expect(body.older).toBe(false);
  expect((await get(owner, group, lineId(0))).body).toMatchObject({
    messages: [],
    older: false,
  });
});

test("un message arrivé entre deux pages ne décale pas la suivante", async () => {
  await write(450, 1);
  let arrived = 0;
  const pages = await readAll(async () => {
    await database.insert(groupMessages).values({
      id: `${prefix}:arrive:${arrived++}`,
      channelId: group,
      ownerUserId: owner.id,
      text: "entre deux pages",
    });
  });
  expect(arrived).toBe(2);
  expect(pages.flat()).toEqual(
    Array.from({ length: 450 }, (_, index) => lineId(index)),
  );
});

test("une personne qui n'est pas, ou n'est plus, membre ne lit aucune page", async () => {
  await write(250, 1);
  const refused = { status: 404, body: { code: "group.not_found" } };
  expect(await get(other, group)).toMatchObject(refused);
  expect(await get(other, group, lineId(60))).toMatchObject(refused);
  // Le refus est le même pour un repère qui n'existe pas : il ne dit rien des lignes du groupe.
  expect(await get(other, group, "inconnue")).toMatchObject(refused);

  await conversations.addMember(owner.id, group, {
    email: `${other.id}@example.test`,
  });
  // La personne ajoutée lit le début, écrit avant son arrivée.
  const joined = await get(other, group, lineId(50));
  expect(joined.body.messages).toHaveLength(50);
  expect(joined.body.messages[0]).toMatchObject({ id: lineId(0) });

  await conversations.removeMember(owner.id, group, other.id);
  expect(await get(other, group, lineId(50))).toMatchObject(refused);
});

test("un repère d'un autre groupe est refusé comme un repère inconnu", async () => {
  await write(10, 1);
  const elsewhere = await newGroup();
  await write(10, 1, elsewhere);
  // Les lignes plus anciennes d'un autre groupe ne se mêlent pas à la page.
  const page = await get(owner, group, lineId(5));
  expect(page.body.messages.map(({ id }) => id)).toEqual(
    Array.from({ length: 5 }, (_, index) => lineId(index)),
  );
  const foreign = await get(owner, group, lineId(5, elsewhere));
  const unknown = await get(owner, group, "inconnue");
  expect(foreign).toMatchObject({
    status: 400,
    body: { code: "group.line_unknown" },
  });
  expect(foreign).toEqual(unknown);
  for (const bad of ["", "a\0b", "x".repeat(501)])
    expect(await get(owner, group, bad)).toMatchObject({
      status: 400,
      body: { code: "request.invalid" },
    });
});

test("une page plus ancienne est mise en forme par la même règle que la première", async () => {
  await conversations.addMember(owner.id, group, {
    email: `${other.id}@example.test`,
  });
  const [ada] = bots;
  const old = (id: string, more: Partial<typeof groupMessages.$inferInsert>) =>
    ({
      id: `${prefix}:vieux:${id}`,
      channelId: group,
      ownerUserId: owner.id,
      agentId: ada,
      text: "brouillon",
      createdAt: new Date("2026-11-01T08:00:00Z"),
      ...more,
    }) as const;
  await database.insert(groupMessages).values([
    old("a", { status: "running" }),
    old("b", {
      status: "waiting",
      text: "",
      details: {
        message: "Valider l'envoi.",
        privateShare: { text: "retenu" },
      },
    }),
    old("c", { status: "completed", details: { textes: [{ id: "T1" }] } }),
  ]);
  const vues: Record<string, unknown>[][] = [];
  for (const actor of [owner, other]) {
    const first = await get(actor, group);
    // Les mêmes lignes, désormais au-delà de la première page.
    vues.push(first.body.messages);
  }
  await write(200, 1);
  for (const [index, actor] of [owner, other].entries()) {
    const { body } = await get(actor, group, lineId(0));
    expect(body.messages).toEqual(vues[index] as never);
    expect(JSON.stringify(body)).not.toContain("retenu");
  }
  expect(vues.map((messages) => messages[0]?.text)).toEqual(["brouillon", ""]);
  expect(vues[1]?.[1]).toMatchObject({ reason: "Valider l'envoi." });
  expect(vues[1]?.[2]).toMatchObject({ textes: [{ id: "T1" }] });
});

test("le contexte d'un collègue IA reste celui des 200 dernières lignes, pages lues ou non", async () => {
  await write(450, 1);
  const context = await store.list(group);
  expect(context.map(({ id }) => id)).toEqual(
    Array.from({ length: 200 }, (_, index) => lineId(250 + index)),
  );
  await readAll();
  expect(await store.list(group)).toEqual(context);

  await conversations.send(owner.id, group, {
    id: `${prefix}:question`,
    text: "Et ensuite ?",
    agentId: bots[0],
  });
  expect(await conversations.sweep()).toBe(true);
  const read = [
    ...String(calls[0]?.userMessage?.content).matchAll(/:(\d{4})\b/g),
  ].map(([, index]) => Number(index));
  // Les 40 dernières lignes écrites, comme avant : ici la question et 39 lignes.
  expect(read).toEqual(Array.from({ length: 39 }, (_, index) => 411 + index));
});
