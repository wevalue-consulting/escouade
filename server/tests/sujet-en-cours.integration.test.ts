// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import { createWakeUpRunner, type WakeUpStore } from "../src/agents/wake-up";
import type { AppVariables } from "../src/auth/guards";
import {
  createChannelRoutes,
  createChannelStore,
} from "../src/channels/routes";
import {
  currentSubject,
  markCurrentSubject,
} from "../src/channels/sujet-en-cours";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentPreferences,
  agentProfiles,
  agents,
  botTasks,
  channels,
  channelThreads,
  users,
} from "../src/db/schema";
import { createRoutineRoutes } from "../src/routines/routes";
import { createRoutineStore } from "../src/routines/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Escouade (#505, spec 15 §1, « Terminé quand », issue 1) : le sujet en cours d'une personne avec un
 * collègue IA, sur une vraie base.
 *
 * Le pointeur ne se pose que par un geste de la personne dans un sujet : un message, ou un sujet
 * créé pour y écrire. Jamais par un tour du serveur ni par la conversation qu'un formulaire de tâche
 * programmée crée, jamais sur une tâche confiée ni sur un groupe. Un pointeur vers
 * un sujet supprimé est ignoré ; sans pointeur, le plus récent sujet répond, sans qu'un sujet épinglé
 * passe devant. L'adresse (`GET /current`) et `direct()` lisent la même fonction. Un sujet défait
 * avant son premier envoi rend le pointeur d'avant (#781).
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

const prefix = `sujet-en-cours-${randomUUID()}`;
const createdUserIds: string[] = [];
const createdAgentIds: string[] = [];
const createdChannelIds: string[] = [];

/** La personne de la requête, posée par le test avant chaque appel. */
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
app.route(
  "/api/routines",
  createRoutineRoutes(createRoutineStore(database), requireUser),
);

afterEach(async () => {
  signedIn = undefined;
  const ids = createdChannelIds.splice(0);
  if (ids.length) {
    await database.delete(botTasks).where(inArray(botTasks.channelId, ids));
    await database
      .delete(channelThreads)
      .where(inArray(channelThreads.channelId, ids));
    await database.delete(channels).where(inArray(channels.id, ids));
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

async function createUser(): Promise<AgentActor> {
  const id = `${prefix}-user-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: "Agente" });
  createdUserIds.push(id);
  return { id, role: "user" };
}

async function createAgent(
  owner: AgentActor,
  name = "Albertine",
  visibility: "private" | "public" = "private",
) {
  const profile = await profileStore.create(owner, {
    name,
    title: "Courrier",
    roleDescription: "Répond au courrier.",
    visibility,
  });
  createdAgentIds.push(profile.id);
  return profile.id;
}

/** Une conversation que le serveur crée, sans geste de la personne : un relais, une relance. */
async function serverMade(owner: AgentActor, agentIds: string[]) {
  const channel = await store.create(owner, agentIds);
  createdChannelIds.push(channel.id);
  return channel;
}

/** La conversation d'une tâche confiée : la sienne, avec sa ligne `bot_tasks`. */
async function taskConversation(owner: AgentActor, agentId: string) {
  const channel = await serverMade(owner, [agentId]);
  await database.insert(botTasks).values({
    id: `${prefix}-task-${randomUUID()}`,
    ownerUserId: owner.id,
    agentId,
    channelId: channel.id,
    title: "Relire le rapport",
    origin: "check_in",
  });
  return channel;
}

/**
 * La personne crée un sujet pour y écrire, comme le fait le premier envoi de `/channel/new`
 * (`useStartChannel`, avec `writing`).
 */
async function personCreates(owner: AgentActor, agentIds: string[]) {
  signedIn = owner;
  const response = await app.request("/api/channels", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agentIds, writing: true }),
  });
  expect(response.status).toBe(201);
  const { channel } = (await response.json()) as {
    channel: { id: string; threadId: string };
  };
  createdChannelIds.push(channel.id);
  return channel;
}

/**
 * Escouade (#781) : la personne commence un sujet avec un modèle choisi, comme `useStartChannel`.
 * La création rend le pointeur qu'elle remplace ; le modèle ne s'enregistre pas, et l'application
 * défait le sujet en le rapportant (`discardFailedStart`).
 */
async function personStarts(owner: AgentActor, agentId: string) {
  signedIn = owner;
  const response = await app.request("/api/channels", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agentIds: [agentId], writing: true }),
  });
  expect(response.status).toBe(201);
  const started = (await response.json()) as {
    channel: { id: string };
    replacedSubject?: string | null;
  };
  createdChannelIds.push(started.channel.id);
  return { id: started.channel.id, replacedSubject: started.replacedSubject };
}

async function personDiscards(
  owner: AgentActor,
  channelId: string,
  replacedSubject?: string | null,
) {
  signedIn = owner;
  const search = new URLSearchParams({ discardFailedStart: "true" });
  if (replacedSubject) search.set("replacedSubject", replacedSubject);
  const response = await app.request(`/api/channels/${channelId}?${search}`, {
    method: "DELETE",
  });
  expect(response.status).toBe(204);
}

/** La personne écrit dans une conversation : son navigateur rapporte le message, `at` compris. */
async function personWrites(
  owner: AgentActor,
  channelId: string,
  at = new Date(),
) {
  signedIn = owner;
  const response = await app.request(`/api/channels/${channelId}/activity`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      text: "Où en est le courrier ?",
      agentId: null,
      at: at.toISOString(),
    }),
  });
  expect(response.status).toBe(204);
}

/**
 * Un message mis en attente pendant un tour, que l'onglet envoie quand le tour finit : son navigateur
 * le rapporte avec `queued`.
 */
async function tabSendsQueued(owner: AgentActor, channelId: string) {
  signedIn = owner;
  const response = await app.request(`/api/channels/${channelId}/activity`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      text: "Et la facture ?",
      agentId: null,
      at: new Date().toISOString(),
      queued: true,
    }),
  });
  expect(response.status).toBe(204);
}

/**
 * La personne programme une tâche dans « Une nouvelle conversation », comme son formulaire
 * (`createRoutineMutationOptions`) : la conversation est créée sans `writing` et nommée d'après la
 * tâche, puis la tâche est demandée. Refusée, le formulaire supprime la conversation qu'il a créée.
 */
async function personSchedules(
  owner: AgentActor,
  agentId: string,
  cron: string,
) {
  signedIn = owner;
  const json = { "content-type": "application/json" };
  const created = await app.request("/api/channels", {
    method: "POST",
    headers: json,
    body: JSON.stringify({ agentIds: [agentId] }),
  });
  expect(created.status).toBe(201);
  const { channel } = (await created.json()) as { channel: { id: string } };
  createdChannelIds.push(channel.id);
  const named = await app.request(`/api/channels/${channel.id}/title`, {
    method: "PUT",
    headers: json,
    body: JSON.stringify({ title: "Point du courrier du lundi" }),
  });
  expect(named.ok).toBe(true);
  const routine = await app.request("/api/routines", {
    method: "POST",
    headers: json,
    body: JSON.stringify({
      agentId,
      instruction: "Fais le point du courrier.",
      cron,
      timezone: "Europe/Paris",
      channelId: channel.id,
    }),
  });
  if (routine.status !== 201) {
    const removed = await app.request(`/api/channels/${channel.id}`, {
      method: "DELETE",
    });
    expect(removed.ok).toBe(true);
  }
  return { channelId: channel.id, accepted: routine.status === 201 };
}

/** Ce que lit l'adresse du collègue IA. */
async function address(owner: AgentActor, agentId: string) {
  signedIn = owner;
  const response = await app.request(
    `/api/channels/current?agentId=${encodeURIComponent(agentId)}`,
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as { channelId: string | null }).channelId;
}

async function pointerOf(owner: AgentActor, agentId: string) {
  const [row] = await database
    .select({
      channelId: agentPreferences.currentChannelId,
      at: agentPreferences.currentChannelAt,
    })
    .from(agentPreferences)
    .where(
      and(
        eq(agentPreferences.userId, owner.id),
        eq(agentPreferences.agentId, agentId),
      ),
    );
  return row;
}

/** Un message du serveur dans une conversation : il avance son heure, pas le sujet en cours. */
async function serverWrites(
  owner: AgentActor,
  channelId: string,
  agentId: string | null,
) {
  await store.recordActivity(owner, channelId, {
    text: agentId ? "Voici le point du matin." : "Consigne de la tâche",
    agentId,
    at: new Date(Date.now() + 1_000),
  });
}

/** `direct()` et l'adresse répondent la même chose : c'est la même fonction. */
async function sameAnswer(owner: AgentActor, agentId: string) {
  const fromAddress = await address(owner, agentId);
  const fromDirect = await store.direct(owner, agentId);
  createdChannelIds.push(fromDirect.id);
  expect(fromDirect.id).toBe(fromAddress as string);
  return fromAddress;
}

describe("le pointeur se pose par un geste de la personne dans un sujet", () => {
  test("créer un sujet, puis y écrire, le pose, à l'heure du serveur et pas à celle du navigateur", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner);

    const before = new Date(Date.now() - 1_000);
    const first = await personCreates(owner, [agentId]);
    expect(await pointerOf(owner, agentId)).toMatchObject({
      channelId: first.id,
    });

    // Un sujet que le serveur crée (une relance) est plus récent, et ne devient pas le sujet en cours.
    const later = await serverMade(owner, [agentId]);
    expect(await address(owner, agentId)).toBe(first.id);

    // Un navigateur dont l'horloge dit 2001 : l'heure du pointeur reste celle du serveur.
    await personWrites(owner, later.id, new Date("2001-01-01T00:00:00Z"));
    const pointer = await pointerOf(owner, agentId);
    expect(pointer?.channelId).toBe(later.id);
    expect(pointer?.at?.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(pointer?.at?.getTime()).toBeLessThanOrEqual(Date.now() + 1_000);

    await personWrites(owner, first.id);
    expect(await sameAnswer(owner, agentId)).toBe(first.id);
  });

  test("un message du serveur ne le déplace pas : tâche programmée, relais, relance, reprise", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner);
    const current = await personCreates(owner, [agentId]);
    const other = await personCreates(owner, [agentId]);
    await personWrites(owner, current.id);

    // Ce que tous les tours du serveur écrivent : la réponse du collègue IA, ou la consigne au nom de
    // la personne (une tâche programmée, un message d'une messagerie, une file reprise par le serveur).
    await serverWrites(owner, other.id, agentId);
    await serverWrites(owner, other.id, null);

    const [row] = await database
      .select({ at: channels.lastMessageAt })
      .from(channels)
      .where(eq(channels.id, other.id));
    expect(row?.at).not.toBeNull();
    expect((await pointerOf(owner, agentId))?.channelId).toBe(current.id);
    expect(await sameAnswer(owner, agentId)).toBe(current.id);
  });

  test("une réponse du collègue IA rapportée par le navigateur ne le déplace pas", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner);
    const current = await personCreates(owner, [agentId]);
    const other = await personCreates(owner, [agentId]);
    await personWrites(owner, current.id);

    signedIn = owner;
    const response = await app.request(`/api/channels/${other.id}/activity`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: "Le courrier est parti.",
        agentId,
        at: new Date().toISOString(),
      }),
    });
    expect(response.status).toBe(204);
    expect(await address(owner, agentId)).toBe(current.id);
  });

  test("un message mis en attente dans un onglet ne reprend pas le pointeur quand il part : il l'a posé quand la personne l'a écrit", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner);
    const first = await personCreates(owner, [agentId]);
    const second = await personCreates(owner, [agentId]);

    // Onglet 1, pendant un tour : le message part en file, et sa mise en attente pose le pointeur
    // (la route de la file appelle `markCurrentSubject`, `file-d-attente.test.ts`).
    expect(await markCurrentSubject(database, owner.id, first.id)).toBe(true);
    // Onglet 2 : la personne écrit dans un autre sujet.
    await personWrites(owner, second.id);
    expect((await pointerOf(owner, agentId))?.channelId).toBe(second.id);

    // Le tour de l'onglet 1 finit : il prend la file et envoie le message.
    await tabSendsQueued(owner, first.id);

    const [row] = await database
      .select({ lastMessage: channels.lastMessage })
      .from(channels)
      .where(eq(channels.id, first.id));
    expect(row?.lastMessage).toBe("Et la facture ?");
    expect((await pointerOf(owner, agentId))?.channelId).toBe(second.id);
    expect(await sameAnswer(owner, agentId)).toBe(second.id);
  });

  test("seul un message plus récent le déplace", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner);
    const current = await personCreates(owner, [agentId]);
    const other = await personCreates(owner, [agentId]);
    await personWrites(owner, current.id);
    // Un envoi plus récent, dont la transaction finirait avant celle-ci.
    await database
      .update(agentPreferences)
      .set({ currentChannelAt: sql`clock_timestamp() + interval '1 minute'` })
      .where(
        and(
          eq(agentPreferences.userId, owner.id),
          eq(agentPreferences.agentId, agentId),
        ),
      );

    expect(await markCurrentSubject(database, owner.id, other.id)).toBe(true);
    expect((await pointerOf(owner, agentId))?.channelId).toBe(current.id);
  });
});

/*
 * Une tâche programmée n'est pas un geste d'écriture : la personne ne parle pas dans sa conversation.
 * Spec 15 §1 : rien d'autre que son message ne déplace le sujet en cours, « ni une tâche programmée ».
 */
describe("une tâche programmée dans une nouvelle conversation ne le déplace pas", () => {
  test.each([
    ["acceptée", "0 9 * * 1", true],
    ["refusée, sa conversation supprimée", "pas un horaire", false],
  ] as const)("%s", async (_label, cron, accepted) => {
    const owner = await createUser();
    const agentId = await createAgent(owner);
    const current = await personCreates(owner, [agentId]);
    const other = await personCreates(owner, [agentId]);
    await personWrites(owner, current.id);
    // Une réponse rend l'autre sujet plus récent : sans le pointeur, le repli le prendrait.
    await serverWrites(owner, other.id, agentId);

    const routine = await personSchedules(owner, agentId, cron);

    expect(routine.accepted).toBe(accepted);
    expect((await pointerOf(owner, agentId))?.channelId).toBe(current.id);
    expect(await address(owner, agentId)).toBe(current.id);
    expect(await sameAnswer(owner, agentId)).toBe(current.id);
  });
});

describe("seulement sur un sujet", () => {
  test("écrire dans la conversation d'une tâche confiée ou dans un groupe ne le pose pas", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner);
    const helper = await createAgent(owner, "Basile");
    const current = await personCreates(owner, [agentId]);
    const task = await taskConversation(owner, agentId);
    const group = await serverMade(owner, [agentId, helper]);

    await personWrites(owner, task.id);
    await personWrites(owner, group.id);

    expect((await pointerOf(owner, agentId))?.channelId).toBe(current.id);
    expect(await pointerOf(owner, helper)).toBeUndefined();
    expect(await markCurrentSubject(database, owner.id, task.id)).toBe(false);
    expect(await markCurrentSubject(database, owner.id, group.id)).toBe(false);
    expect(await sameAnswer(owner, agentId)).toBe(current.id);
  });

  test("créer un groupe ne pose aucun pointeur", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner);
    const helper = await createAgent(owner, "Basile");

    await personCreates(owner, [agentId, helper]);

    expect(await pointerOf(owner, agentId)).toBeUndefined();
    expect(await pointerOf(owner, helper)).toBeUndefined();
  });

  test("une conversation d'une autre personne ne le pose pas", async () => {
    const owner = await createUser();
    const stranger = await createUser();
    const agentId = await createAgent(owner);
    const theirs = await personCreates(owner, [agentId]);

    expect(await markCurrentSubject(database, stranger.id, theirs.id)).toBe(
      false,
    );
    expect(await pointerOf(stranger, agentId)).toBeUndefined();
  });
});

describe("jamais la conversation d'une autre personne", () => {
  test("avec un collègue IA public : l'adresse, direct() et une relance de l'une ne rendent jamais le sujet de l'autre", async () => {
    const maya = await createUser();
    const sam = await createUser();
    const agentId = await createAgent(maya, "Albertine", "public");
    const mayas = await personCreates(maya, [agentId]);
    await personWrites(maya, mayas.id);

    // Sam n'a aucun sujet avec ce collègue IA : rien, pas celui de Maya.
    expect(await address(sam, agentId)).toBeNull();
    expect(await currentSubject(database, sam.id, agentId)).toBeNull();

    // Sa relance arrive dans un sujet neuf, à lui.
    const thread = await followUp(sam, agentId);
    expect(thread).not.toBe(mayas.threadId);
    const [mapped] = await database
      .select({
        channelId: channelThreads.channelId,
        userId: channelThreads.userId,
      })
      .from(channelThreads)
      .where(eq(channelThreads.threadId, thread));
    expect(mapped?.userId).toBe(sam.id);
    expect(mapped?.channelId).not.toBe(mayas.id);
    const sams = mapped?.channelId as string;
    expect(await sameAnswer(sam, agentId)).toBe(sams);

    // Le sujet de Maya, plus récent, ne passe pas devant celui de Sam, et l'inverse non plus.
    await personWrites(maya, mayas.id);
    expect(await sameAnswer(sam, agentId)).toBe(sams);
    expect(await sameAnswer(maya, agentId)).toBe(mayas.id);
  });

  test("un sujet plus ancien de la personne passe avant un plus récent d'une autre, sans pointeur", async () => {
    const maya = await createUser();
    const sam = await createUser();
    const agentId = await createAgent(maya, "Albertine", "public");
    const sams = await serverMade(sam, [agentId]);
    const mayas = await serverMade(maya, [agentId]);
    await serverWrites(maya, mayas.id, agentId);

    expect(await pointerOf(sam, agentId)).toBeUndefined();
    expect(await sameAnswer(sam, agentId)).toBe(sams.id);
    expect(await followUp(sam, agentId)).toBe(sams.threadId);
  });
});

describe("un pointeur vers un sujet supprimé est ignoré", () => {
  test("l'adresse et direct() appliquent le repli, et une relance n'arrive pas dans le sujet supprimé", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner);
    const fallback = await personCreates(owner, [agentId]);
    const current = await personCreates(owner, [agentId]);
    await personWrites(owner, current.id);
    expect(await address(owner, agentId)).toBe(current.id);

    signedIn = owner;
    const deleted = await app.request(`/api/channels/${current.id}`, {
      method: "DELETE",
    });
    expect(deleted.status).toBe(204);
    // Le pointeur est encore là : c'est sa lecture qui l'ignore.
    expect((await pointerOf(owner, agentId))?.channelId).toBe(current.id);

    expect(await sameAnswer(owner, agentId)).toBe(fallback.id);
    const relance = await followUp(owner, agentId);
    expect(relance).toBe(fallback.threadId);
  });

  test("sans autre sujet, l'adresse n'ouvre rien", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner);
    const current = await personCreates(owner, [agentId]);
    await personWrites(owner, current.id);
    await store.softDelete(owner, current.id);

    expect(await address(owner, agentId)).toBeNull();
  });
});

describe("un sujet défait avant son premier envoi rend le pointeur d'avant (#781)", () => {
  test("le sujet en cours redevient celui où la personne écrivait, pas le plus récent", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner);
    const writing = await personCreates(owner, [agentId]);
    await personWrites(owner, writing.id);
    // Plus récent, par un message du serveur : c'est lui que le repli prendrait.
    const recent = await serverMade(owner, [agentId]);
    await serverWrites(owner, recent.id, agentId);

    const started = await personStarts(owner, agentId);
    expect(started.replacedSubject).toBe(writing.id);
    expect(await address(owner, agentId)).toBe(started.id);
    const taken = await pointerOf(owner, agentId);

    await personDiscards(owner, started.id, started.replacedSubject);

    expect(await sameAnswer(owner, agentId)).toBe(writing.id);
    // Rendu, à l'heure de la création : un message plus ancien ne le déplace pas davantage.
    expect(await pointerOf(owner, agentId)).toEqual({
      channelId: writing.id,
      at: taken?.at ?? null,
    });
  });

  test("sans pointeur d'avant, ou s'il ne désigne pas un sujet de la personne, le repli répond", async () => {
    const owner = await createUser();
    const stranger = await createUser();
    const agentId = await createAgent(owner, "Albertine", "public");
    const recent = await serverMade(owner, [agentId]);
    await serverWrites(owner, recent.id, agentId);
    const theirs = await personCreates(stranger, [agentId]);

    // Aucun pointeur avant : la création le dit, et le défaire le vide.
    const first = await personStarts(owner, agentId);
    expect(first.replacedSubject).toBeNull();
    await personDiscards(owner, first.id, first.replacedSubject);
    expect((await pointerOf(owner, agentId))?.channelId).toBeNull();
    expect(await address(owner, agentId)).toBe(recent.id);

    // Un pointeur rapporté qui désigne le sujet d'une autre personne n'est jamais repris.
    const second = await personStarts(owner, agentId);
    await personDiscards(owner, second.id, theirs.id);
    expect((await pointerOf(owner, agentId))?.channelId).toBeNull();
    expect(await sameAnswer(owner, agentId)).toBe(recent.id);

    // Ni le sien avec un autre collègue IA.
    const otherAgent = await createAgent(owner, "Bertille");
    const withOther = await personCreates(owner, [otherAgent]);
    const third = await personStarts(owner, agentId);
    await personDiscards(owner, third.id, withOther.id);
    expect((await pointerOf(owner, agentId))?.channelId).toBeNull();
    expect(await address(owner, agentId)).toBe(recent.id);
  });

  /*
   * Escouade (#1019, revue de la PR 1015) : le pointeur ne se pose que sur un sujet, rendu compris.
   * Un groupe avec ce collègue IA, ou la conversation d'une tâche confiée avec lui, sont bien à la
   * personne et à ce collègue IA : seule la règle du sujet les écarte.
   */
  test("un groupe, ou la conversation d'une tâche confiée, rapportés comme pointeur d'avant, ne sont jamais repris", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner);
    const helper = await createAgent(owner, "Basile");
    const recent = await serverMade(owner, [agentId]);
    await serverWrites(owner, recent.id, agentId);
    const group = await personCreates(owner, [agentId, helper]);
    await personWrites(owner, group.id);
    const task = await taskConversation(owner, agentId);
    await personWrites(owner, task.id);

    const first = await personStarts(owner, agentId);
    await personDiscards(owner, first.id, group.id);
    expect((await pointerOf(owner, agentId))?.channelId).toBeNull();
    expect(await address(owner, agentId)).toBe(recent.id);

    const second = await personStarts(owner, agentId);
    await personDiscards(owner, second.id, task.id);
    expect((await pointerOf(owner, agentId))?.channelId).toBeNull();
    expect(await sameAnswer(owner, agentId)).toBe(recent.id);
  });

  test("un sujet supprimé depuis n'est pas repris", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner);
    const fallback = await personCreates(owner, [agentId]);
    const writing = await personCreates(owner, [agentId]);
    await personWrites(owner, writing.id);

    const started = await personStarts(owner, agentId);
    await store.softDelete(owner, writing.id);
    await personDiscards(owner, started.id, started.replacedSubject);

    expect((await pointerOf(owner, agentId))?.channelId).toBeNull();
    expect(await address(owner, agentId)).toBe(fallback.id);
  });

  test("un message écrit entre-temps dans un autre sujet garde le sien", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner);
    const writing = await personCreates(owner, [agentId]);
    const elsewhere = await personCreates(owner, [agentId]);
    await personWrites(owner, writing.id);

    const started = await personStarts(owner, agentId);
    // Depuis un autre onglet, pendant que le modèle choisi s'enregistrait.
    await personWrites(owner, elsewhere.id);
    await personDiscards(owner, started.id, started.replacedSubject);

    expect(await address(owner, agentId)).toBe(elsewhere.id);
  });

  test("une suppression ordinaire, ou celle d'un sujet qui a déjà un message, ne rend rien", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner);
    const writing = await personCreates(owner, [agentId]);
    await personWrites(owner, writing.id);

    const deleted = await personStarts(owner, agentId);
    signedIn = owner;
    expect(
      (
        await app.request(
          `/api/channels/${deleted.id}?replacedSubject=${writing.id}`,
          { method: "DELETE" },
        )
      ).status,
    ).toBe(204);
    expect((await pointerOf(owner, agentId))?.channelId).toBe(deleted.id);

    const answered = await personStarts(owner, agentId);
    await personWrites(owner, answered.id);
    await personDiscards(owner, answered.id, answered.replacedSubject);
    expect((await pointerOf(owner, agentId))?.channelId).toBe(answered.id);
  });
});

describe("sans pointeur, le sujet le plus récent", () => {
  test("hors tâches confiées, groupes et conversations supprimées, et un sujet épinglé plus ancien ne passe plus avant", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner);
    const helper = await createAgent(owner, "Basile");
    const pinned = await serverMade(owner, [agentId]);
    await store.setPinned(owner, pinned.id, true);
    const recent = await serverMade(owner, [agentId]);
    await taskConversation(owner, agentId);
    await serverMade(owner, [agentId, helper]);
    const gone = await serverMade(owner, [agentId]);
    await store.softDelete(owner, gone.id);
    // Un autre collègue IA, seul : pas le sujet de celui-ci.
    await serverMade(owner, [helper]);

    expect(await pointerOf(owner, agentId)).toBeUndefined();
    expect(await currentSubject(database, owner.id, agentId)).toBe(recent.id);
    expect(await sameAnswer(owner, agentId)).toBe(recent.id);
    // Rien n'est repris en base : la lecture n'écrit pas de pointeur.
    expect(await pointerOf(owner, agentId)).toBeUndefined();
  });

  test("le repli suit le dernier message, pas la création", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner);
    const older = await serverMade(owner, [agentId]);
    await serverMade(owner, [agentId]);
    await serverWrites(owner, older.id, agentId);

    expect(await sameAnswer(owner, agentId)).toBe(older.id);
  });

  test("sans aucun sujet, l'adresse ne crée rien", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner);

    expect(await address(owner, agentId)).toBeNull();
    const [count] = await database
      .select({ n: sql<number>`count(*)::int` })
      .from(channelThreads)
      .where(eq(channelThreads.userId, owner.id));
    expect(count?.n).toBe(0);
  });
});

describe("une relance sans conversation arrive dans le sujet en cours", () => {
  test("pas dans le plus récent, pas dans un épinglé", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner);
    const current = await personCreates(owner, [agentId]);
    const pinned = await personCreates(owner, [agentId]);
    await store.setPinned(owner, pinned.id, true);
    await personWrites(owner, current.id);
    const newest = await serverMade(owner, [agentId]);
    await serverWrites(owner, newest.id, agentId);

    expect(await followUp(owner, agentId)).toBe(current.threadId);
    // La relance a écrit dans le sujet : le pointeur, lui, n'a pas bougé.
    expect((await pointerOf(owner, agentId))?.channelId).toBe(current.id);
  });
});

describe("l'adresse d'un collègue IA supprimé", () => {
  test("ouvre encore son dernier sujet, à lire", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner);
    const current = await personCreates(owner, [agentId]);
    await personWrites(owner, current.id);
    await profileStore.softDelete(owner, agentId);

    expect(await address(owner, agentId)).toBe(current.id);
    expect((await store.get(owner, current.id))?.active).toBe(false);
  });
});

describe("la lecture d'une conversation, pour son en-tête", () => {
  test("dit le titre du sujet (son nom, sinon ses premiers mots) et s'il est celui d'une tâche confiée", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner);
    const subject = await personCreates(owner, [agentId]);
    expect(await store.get(owner, subject.id)).toMatchObject({
      title: null,
      task: false,
    });

    await personWrites(owner, subject.id);
    expect(await store.get(owner, subject.id)).toMatchObject({
      title: "Où en est le courrier ?",
    });

    await database
      .update(channels)
      .set({ title: "Courrier de décembre" })
      .where(eq(channels.id, subject.id));
    expect((await store.get(owner, subject.id))?.title).toBe(
      "Courrier de décembre",
    );

    const task = await taskConversation(owner, agentId);
    expect((await store.get(owner, task.id))?.task).toBe(true);
  });
});

describe("la liste des sujets d'un collègue IA", () => {
  test("ses conversations seul avec la personne, par récence, sans épinglées en tête, tâches confiées marquées", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner);
    const helper = await createAgent(owner, "Basile");
    const pinnedOld = await serverMade(owner, [agentId]);
    await store.setPinned(owner, pinnedOld.id, true);
    const middle = await serverMade(owner, [agentId]);
    const task = await taskConversation(owner, agentId);
    await serverMade(owner, [agentId, helper]);
    await serverMade(owner, [helper]);
    const gone = await serverMade(owner, [agentId]);
    await store.softDelete(owner, gone.id);

    signedIn = owner;
    const response = await app.request(
      `/api/channels?agentId=${encodeURIComponent(agentId)}&alone=true`,
    );
    expect(response.status).toBe(200);
    const page = (await response.json()) as {
      channels: { id: string; task: boolean; pinned: boolean }[];
      nextCursor: string | null;
    };
    expect(page.channels.map((channel) => channel.id)).toEqual([
      task.id,
      middle.id,
      pinnedOld.id,
    ]);
    expect(page.channels.map((channel) => channel.task)).toEqual([
      true,
      false,
      false,
    ]);
    expect(page.nextCursor).toBeNull();
  });

  test("se lit par pages, chaque sujet une fois", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner);
    const made: string[] = [];
    for (let index = 0; index < 5; index++)
      made.push((await serverMade(owner, [agentId])).id);
    await store.setPinned(owner, made[0] as string, true);

    signedIn = owner;
    const seen: string[] = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const response: Response = await app.request(
        `/api/channels?agentId=${encodeURIComponent(agentId)}&alone=true&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
      const page = (await response.json()) as {
        channels: { id: string }[];
        nextCursor: string | null;
      };
      seen.push(...page.channels.map((channel) => channel.id));
      cursor = page.nextCursor;
    }
    expect(seen).toEqual([...made].reverse());
  });

  test("refuse un filtre à moitié", async () => {
    const owner = await createUser();
    const agentId = await createAgent(owner);
    signedIn = owner;
    for (const query of [`agentId=${agentId}`, "alone=true"]) {
      const response = await app.request(`/api/channels?${query}`);
      expect(response.status).toBe(400);
    }
  });
});

/** Une relance sans conversation, par le vrai lanceur : le fil où son tour est parti. */
async function followUp(owner: AgentActor, agentId: string): Promise<string> {
  const threads: string[] = [];
  const now = new Date().toISOString();
  const runner = createWakeUpRunner({
    ecart: async () => null,
    queue: {
      claim: async () =>
        [
          {
            key: `${prefix}-relance-${randomUUID()}`,
            attempts: 1,
            payload: {
              ownerUserId: owner.id,
              agentId,
              reason: "Relancer le fournisseur",
              dueAt: now,
              scheduledAt: now,
            },
          },
        ] as never,
      finish: async () => true as never,
      purge: async () => 0 as never,
    },
    store: { settle: async () => undefined } as unknown as WakeUpStore,
    owner: "test",
    actorFor: async () => owner,
    channels: store,
    runTurn: async ({ threadId }) => {
      threads.push(threadId);
      return { replyText: "Le fournisseur a répondu." };
    },
  });
  const report = await runner.sweep();
  expect(report.ran).toHaveLength(1);
  const [thread] = threads;
  if (!thread) throw new Error("The follow-up ran nowhere.");
  // Le sujet où la relance est arrivée, à nettoyer s'il a été créé pour elle.
  const [mapped] = await database
    .select({ channelId: channelThreads.channelId })
    .from(channelThreads)
    .where(eq(channelThreads.threadId, thread));
  if (mapped && !createdChannelIds.includes(mapped.channelId))
    createdChannelIds.push(mapped.channelId);
  return thread;
}
