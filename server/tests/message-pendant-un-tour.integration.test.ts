// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { ThreadBusyError } from "@openbot/toolkit/lease";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  createFileDAttente,
  recordTurnState,
} from "../src/channels/file-d-attente";
import { createDatabase } from "../src/db/client";
import {
  agents,
  channelAgents,
  channelMemberships,
  channels,
  channelThreads,
  users,
  workItems,
} from "../src/db/schema";
import { deliveryInbox, deliveryOutbox } from "../src/db/schema/delivery";
import {
  createDeliveryRouter,
  MAX_INBOUND_TURNS,
} from "../src/delivery/router";
import { createDeliveryStore } from "../src/delivery/store";
import type { DeliveryScope } from "../src/delivery/types";
import { createWorkQueue, DEFAULT_MAX_ATTEMPTS } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * Escouade (#430, spec 14 §6) : sur Slack ou Teams, un message envoyé pendant un tour est accusé tout
 * de suite, attend en file, et part dans un tour à lui quand la conversation est libre ; sa réponse
 * part par l'envoi après coup. Avec la base, la file des messages reçus, et l'état « travaille » que
 * lit la file des messages écrits pendant un tour (`FileDAttente.working`). Slack est simulé : son
 * transport note ce qui lui est envoyé.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const store = createDeliveryStore(database);
const queue = createWorkQueue(database);
const file = createFileDAttente({ database });
const prefix = `pendant-un-tour-${randomUUID()}`;
const createdUsers: string[] = [];
const createdChannels: string[] = [];
const createdAgents: string[] = [];

afterEach(async () => {
  const inbound = await database
    .select({ id: deliveryInbox.id })
    .from(deliveryInbox)
    .where(inArray(deliveryInbox.channelId, createdChannels));
  const outbound = await database
    .select({ id: deliveryOutbox.id })
    .from(deliveryOutbox)
    .where(inArray(deliveryOutbox.channelId, createdChannels));
  const keys = [...inbound, ...outbound].map((row) => row.id);
  if (keys.length > 0)
    await database.delete(workItems).where(inArray(workItems.key, keys));
  for (const channelId of createdChannels.splice(0))
    await database.delete(channels).where(eq(channels.id, channelId));
  for (const agentId of createdAgents.splice(0))
    await database.delete(agents).where(eq(agents.id, agentId));
  for (const userId of createdUsers.splice(0))
    await database.delete(users).where(eq(users.id, userId));
});

afterAll(async () => {
  await database.$client.end({ timeout: 5 });
});

/**
 * Une personne, son collègue IA, leur conversation, son fil, et son compte Slack ou Teams relié.
 * `owner` : une personne déjà créée, pour une seconde conversation à elle.
 */
async function conversation({
  owner,
  transport = "slack",
}: {
  owner?: string;
  transport?: "slack" | "teams";
} = {}) {
  const userId = owner ?? `${prefix}-user-${randomUUID()}`;
  if (!owner) {
    await database
      .insert(users)
      .values({ id: userId, email: `${userId}@exemple.test`, name: "Agnès" });
    createdUsers.push(userId);
  }
  const agentId = `${prefix}-bot-${randomUUID()}`;
  await database.insert(agents).values({
    id: agentId,
    name: "Démarches",
    type: "built_in",
    configuration: {},
  });
  createdAgents.push(agentId);
  const channelId = `${prefix}-channel-${randomUUID()}`;
  await database
    .insert(channels)
    .values({ id: channelId, name: "Démarches", description: "test" });
  createdChannels.push(channelId);
  await database.insert(channelAgents).values({ channelId, agentId });
  await database.insert(channelMemberships).values({ channelId, userId });
  const threadId = `${prefix}-thread-${randomUUID()}`;
  await database.insert(channelThreads).values({ userId, channelId, threadId });
  const scope: DeliveryScope = {
    ownerUserId: userId,
    channelId,
    agentId,
    threadId,
  };
  const identity = `U${randomUUID().slice(0, 8)}`;
  const realm = `T${randomUUID().slice(0, 8)}`;
  const binding = await store.bind({
    ...scope,
    transport,
    realm,
    identity,
    address: identity,
  });
  return { scope, realm, identity, transport, bindingId: binding.id };
}

type Conversation = Awaited<ReturnType<typeof conversation>>;

/**
 * Un réplica : le routeur, sa file, un faux Slack et un faux Teams. `turn` joue le tour du collègue
 * IA ; par défaut, il répond « Réponse à : » suivi du message.
 */
function replica(
  name: string,
  turn: (text: string) => Promise<{ replyText: string }> = async (text) => ({
    replyText: `Réponse à : ${text}`,
  }),
) {
  const ran: string[] = [];
  const slack: { address: string; text: string }[] = [];
  const teams: { address: string; text: string }[] = [];
  const router = createDeliveryRouter({
    store,
    queue,
    owner: `${prefix}-${name}`,
    authoriseScope: async () => true,
    scopeFor: async () => null,
    runTurn: async (input) => {
      ran.push(input.text);
      return turn(input.text);
    },
    // La file des messages écrits pendant un tour dit si la conversation travaille.
    threadBusy: (threadId) => file.working(threadId),
    providers: {
      slack: {
        send: async (input) => {
          slack.push({ address: input.address, text: input.text });
          return { id: `ts-${slack.length}`, status: "sent" };
        },
      },
      teams: {
        send: async (input) => {
          teams.push({ address: input.address, text: input.text });
          return { id: `teams-${teams.length}`, status: "sent" };
        },
      },
    },
    // Les préférences de la personne : toutes les réponses, partout.
    routeFor: async () => ({
      kind: "progress",
      notify: true,
      allows: () => true,
    }),
  });
  return { router, ran, slack, teams };
}

const send = (
  router: ReturnType<typeof createDeliveryRouter>,
  c: Conversation,
  text: string,
) =>
  router.converse({
    transport: c.transport,
    realm: c.realm,
    identity: c.identity,
    externalId: `event:${randomUUID()}`,
    text,
    signal: new AbortController().signal,
  });

/** Le tour de l'onglet de la personne, tel que la base le garde (`POST /busy`). */
const tabTurn = (c: Conversation, busy: boolean) =>
  recordTurnState(database, c.scope.threadId, busy, "onglet:t1");

/** Les messages reçus de cette conversation, dans l'ordre d'arrivée. */
const inbox = (c: Conversation) =>
  database
    .select({
      id: deliveryInbox.id,
      text: deliveryInbox.text,
      state: deliveryInbox.state,
    })
    .from(deliveryInbox)
    .where(eq(deliveryInbox.channelId, c.scope.channelId))
    .orderBy(asc(deliveryInbox.createdAt));

const workOf = async (key: string) =>
  (
    await database
      .select()
      .from(workItems)
      .where(
        and(eq(workItems.kind, "delivery.inbound"), eq(workItems.key, key)),
      )
  )[0];

/**
 * L'attente passée : chaque message est dû maintenant, sans attendre ses cinq secondes, et dans
 * l'ordre où il est arrivé. La file prend le plus ancien par `run_at` : remis tous à la même heure,
 * elle prendrait au hasard « deux » avant « un », et « deux », qui attend « un », repasserait à
 * chaque balayage sans que « un » parte jamais. En production, l'attente repousse « deux » de cinq
 * secondes, et « un » part au balayage suivant.
 */
const due = (c: Conversation) =>
  database
    .update(workItems)
    .set({
      runAt: sql`least(now(), (select ${deliveryInbox.createdAt} from ${deliveryInbox} where ${deliveryInbox.id} = ${workItems.key})) - interval '1 second'`,
    })
    .where(
      and(
        eq(workItems.kind, "delivery.inbound"),
        sql`${workItems.key} in (select ${deliveryInbox.id} from ${deliveryInbox} where ${deliveryInbox.channelId} = ${c.scope.channelId})`,
      ),
    );

/**
 * Balaie les messages reçus, puis les envois, assez de fois pour tout faire partir. Chaque passage
 * rend dû ce qui attendait : les attentes de cinq secondes ne ralentissent pas le test. Un tour en
 * échec lève depuis le balayage, comme en production ; le passage suivant continue.
 */
async function drain(
  router: ReturnType<typeof createDeliveryRouter>,
  c: Conversation,
) {
  for (let pass = 0; pass < 12; pass += 1) {
    await due(c);
    await router.sweep("delivery.inbound").catch(() => undefined);
    await router.sweep("delivery.outbound");
  }
}

describe("#430 : un message de Slack envoyé pendant un tour", () => {
  test("est accusé, attend la fin du tour sans compter d'essai, puis part dans un tour à lui, et sa réponse suit sur Slack", async () => {
    const c = await conversation();
    const { router, ran, slack } = replica("a");
    await tabTurn(c, true);

    const result = await send(router, c, "Plutôt le fichier de mars");
    expect(result).toMatchObject({ kind: "queued", replyHere: true });
    expect(ran).toEqual([]);
    const [row] = await inbox(c);
    expect(row).toMatchObject({ state: "queued" });
    expect(await workOf(row?.id ?? "")).toMatchObject({ attempts: 0 });

    // Le tour tourne encore : le message regarde, attend de nouveau, et l'attente ne compte pas.
    await due(c);
    await router.sweep("delivery.inbound");
    expect(ran).toEqual([]);
    expect(await workOf(row?.id ?? "")).toMatchObject({
      attempts: 0,
      finishedAt: null,
    });

    // Le tour de l'onglet a fini : le message part, et sa réponse avec.
    await tabTurn(c, false);
    await drain(router, c);
    expect(ran).toEqual(["Plutôt le fichier de mars"]);
    expect(await inbox(c)).toEqual([
      expect.objectContaining({ state: "sent" }),
    ]);
    expect(slack).toEqual([
      { address: c.identity, text: "Réponse à : Plutôt le fichier de mars" },
    ]);
    expect((await workOf(row?.id ?? ""))?.finishedAt).not.toBeNull();
  });

  test("plusieurs messages partent un par un, chacun dans son tour, dans l'ordre où ils sont arrivés", async () => {
    const c = await conversation();
    const a = replica("a");
    await tabTurn(c, true);
    for (const text of ["un", "deux", "trois"])
      expect(await send(a.router, c, text)).toMatchObject({ kind: "queued" });
    await tabTurn(c, false);

    // Le premier n'est dû que plus tard : les suivants, dus, ne passent pas devant lui.
    const [first] = await inbox(c);
    await due(c);
    await database
      .update(workItems)
      .set({ runAt: sql`now() + interval '1 hour'` })
      .where(eq(workItems.key, first?.id ?? ""));
    await a.router.sweep("delivery.inbound");
    await a.router.sweep("delivery.inbound");
    expect(a.ran).toEqual([]);

    // Pendant le tour du premier, sur un réplica, un autre réplica ne fait pas partir le suivant.
    const b = replica("b");
    const c1 = replica("c", async (text) => {
      await due(c);
      await b.router.sweep("delivery.inbound");
      await b.router.sweep("delivery.inbound");
      return { replyText: `Réponse à : ${text}` };
    });
    await database
      .update(workItems)
      .set({ runAt: sql`now() - interval '1 minute'` })
      .where(eq(workItems.key, first?.id ?? ""));
    await c1.router.sweep("delivery.inbound");
    expect(c1.ran).toEqual(["un"]);
    expect(b.ran).toEqual([]);

    await drain(a.router, c);
    expect([...c1.ran, ...a.ran]).toEqual(["un", "deux", "trois"]);
    expect(a.slack.map((sent) => sent.text)).toEqual([
      "Réponse à : un",
      "Réponse à : deux",
      "Réponse à : trois",
    ]);
  });

  test("derrière un message qui attend encore, un nouveau message attend aussi, même la conversation libre", async () => {
    const c = await conversation();
    const { router, ran } = replica("a");
    await tabTurn(c, true);
    await send(router, c, "un");
    await tabTurn(c, false);
    // Le premier n'est pas encore reparti : le second ne part pas en direct devant lui.
    expect(await send(router, c, "deux")).toMatchObject({ kind: "queued" });
    expect(ran).toEqual([]);
    await drain(router, c);
    expect(ran).toEqual(["un", "deux"]);
  });

  test("le tour qui le retenait échoue : le message part quand même après lui", async () => {
    const c = await conversation();
    const { router, ran, slack } = replica("a");
    await tabTurn(c, true);
    await send(router, c, "Plutôt le fichier de mars");
    // Le tour de l'onglet finit en erreur : l'onglet dit « a fini » comme pour un tour réussi.
    await tabTurn(c, false);
    await drain(router, c);
    expect(ran).toEqual(["Plutôt le fichier de mars"]);
    expect(slack).toHaveLength(1);
  });

  test("son propre tour échoue : la personne lit sur Slack que son message n'a pas eu de réponse", async () => {
    const c = await conversation();
    const { router, ran, slack } = replica("a", async () => {
      throw new Error("model down");
    });
    await tabTurn(c, true);
    await send(router, c, "Plutôt le fichier de mars");
    await tabTurn(c, false);
    await drain(router, c);
    // Un seul tour : un échec ne repart pas tout seul.
    expect(ran).toEqual(["Plutôt le fichier de mars"]);
    expect(await inbox(c)).toEqual([
      expect.objectContaining({ state: "failed" }),
    ]);
    expect(slack).toEqual([
      {
        address: c.identity,
        text: "Démarches n'a pas pu répondre au message que vous lui aviez écrit pendant qu'il travaillait. Ouvrez la conversation dans Escouade avant de le renvoyer.",
      },
    ]);
  });

  test("sur Teams aussi : accusé, attente, puis l'avis de son tour en échec arrive sur Teams", async () => {
    const c = await conversation({ transport: "teams" });
    const { router, ran, slack, teams } = replica("a", async () => {
      throw new Error("model down");
    });
    await tabTurn(c, true);
    expect(await send(router, c, "Plutôt le fichier de mars")).toMatchObject({
      kind: "queued",
      replyHere: true,
    });
    expect(ran).toEqual([]);
    await tabTurn(c, false);
    await drain(router, c);
    expect(ran).toEqual(["Plutôt le fichier de mars"]);
    expect(await inbox(c)).toEqual([
      expect.objectContaining({ state: "failed" }),
    ]);
    expect(teams).toEqual([
      {
        address: c.identity,
        text: "Démarches n'a pas pu répondre au message que vous lui aviez écrit pendant qu'il travaillait. Ouvrez la conversation dans Escouade avant de le renvoyer.",
      },
    ]);
    expect(slack).toEqual([]);
  });

  test("refusé par le verrou au dernier moment, il attend de nouveau sans compter d'essai", async () => {
    const c = await conversation();
    let refusals = 1;
    const { router, ran, slack } = replica("a", async (text) => {
      if (refusals > 0) {
        refusals -= 1;
        throw new ThreadBusyError(c.scope.threadId);
      }
      return { replyText: `Réponse à : ${text}` };
    });
    await tabTurn(c, true);
    await send(router, c, "Plutôt le fichier de mars");
    await tabTurn(c, false);
    await due(c);
    await router.sweep("delivery.inbound");
    const [row] = await inbox(c);
    expect(row).toMatchObject({ state: "queued" });
    expect(await workOf(row?.id ?? "")).toMatchObject({
      attempts: 0,
      finishedAt: null,
    });
    await drain(router, c);
    expect(ran).toEqual([
      "Plutôt le fichier de mars",
      "Plutôt le fichier de mars",
    ]);
    expect(slack).toHaveLength(1);
  });

  test("un redémarrage ne le perd pas : un autre processus le reprend, et sa réponse part", async () => {
    const c = await conversation();
    const before = replica("avant");
    await tabTurn(c, true);
    await send(before.router, c, "Plutôt le fichier de mars");
    // Le processus le prend, puis s'arrête sans le rendre : son bail court encore.
    const [row] = await inbox(c);
    await due(c);
    const [held] = await queue.claim({
      kind: "delivery.inbound",
      owner: `${prefix}-avant`,
      leaseMs: 60_000,
      only: sql`"work_items"."key" = ${row?.id ?? ""}`,
    });
    expect(held?.key).toBe(row?.id);
    await tabTurn(c, false);

    // Le processus d'après : le bail passé, il reprend le message, qui part, et sa réponse avec.
    const after = replica("apres");
    await database
      .update(workItems)
      .set({ leaseUntil: sql`now() - interval '1 second'` })
      .where(eq(workItems.key, row?.id ?? ""));
    await drain(after.router, c);
    expect(before.ran).toEqual([]);
    expect(after.ran).toEqual(["Plutôt le fichier de mars"]);
    expect(after.slack).toEqual([
      { address: c.identity, text: "Réponse à : Plutôt le fichier de mars" },
    ]);
  });
});

describe("#430 : la file des messages reçus, en base", () => {
  const record = (c: Conversation, scope: DeliveryScope, text: string) =>
    store.recordInbox({
      ...scope,
      bindingId: c.bindingId,
      source: "slack",
      realm: c.realm,
      externalId: `event:${randomUUID()}`,
      text,
    });

  test("seule une ligne en direct passe en attente, et une seule fois", async () => {
    const c = await conversation();
    const row = await record(c, c.scope, "un");
    expect(row?.state).toBe("running");
    expect(await store.waitInbox(row?.id ?? "")).toBe(true);
    expect(await store.waitInbox(row?.id ?? "")).toBe(false);
    expect(await workOf(row?.id ?? "")).toMatchObject({ attempts: 0 });
  });

  test("un message en direct, un message fini, un autre fil ne retiennent personne", async () => {
    const c = await conversation();
    // Une autre conversation de la même personne.
    const other = await conversation({ owner: c.scope.ownerUserId });
    // Un message en direct, sans travail dans la file : il ne retient pas le suivant.
    const live = await record(c, c.scope, "en direct");
    const next = await record(c, c.scope, "suivant");
    expect(await store.earlierWaiting(next?.id ?? "")).toBe(false);
    // Le même, mis en attente : il le retient.
    await store.waitInbox(live?.id ?? "");
    expect(await store.earlierWaiting(next?.id ?? "")).toBe(true);
    // Pas un message arrivé avant lui, ni un autre fil.
    expect(await store.earlierWaiting(live?.id ?? "")).toBe(false);
    const elsewhere = await record(other, other.scope, "ailleurs");
    expect(await store.earlierWaiting(elsewhere?.id ?? "")).toBe(false);
    // Son travail fini, il ne retient plus personne.
    await database
      .update(workItems)
      .set({ finishedAt: sql`now()` })
      .where(eq(workItems.key, live?.id ?? ""));
    expect(await store.earlierWaiting(next?.id ?? "")).toBe(false);
  });

  test("un message en échec, ou que la file a abandonné, ne retient pas les suivants", async () => {
    const c = await conversation();
    const first = await record(c, c.scope, "un");
    const next = await record(c, c.scope, "deux");
    await store.waitInbox(first?.id ?? "");
    expect(await store.earlierWaiting(next?.id ?? "")).toBe(true);
    // Son tour a échoué : la file le reprendra pour le clore, mais il ne repartira pas.
    await store.setInbox(first?.id ?? "", "failed", "model down");
    expect(await store.earlierWaiting(next?.id ?? "")).toBe(false);
    // Remis en attente, puis abandonné par la file : ses essais épuisés, son bail passé.
    await database
      .update(deliveryInbox)
      .set({ state: "queued" })
      .where(eq(deliveryInbox.id, first?.id ?? ""));
    expect(await store.earlierWaiting(next?.id ?? "")).toBe(true);
    await database
      .update(workItems)
      .set({
        attempts: DEFAULT_MAX_ATTEMPTS,
        leaseUntil: sql`now() - interval '1 second'`,
      })
      .where(eq(workItems.key, first?.id ?? ""));
    expect(await store.earlierWaiting(next?.id ?? "")).toBe(false);
    // Le même nombre d'essais, mais un processus le tient encore : il retient toujours.
    await database
      .update(workItems)
      .set({ leaseUntil: sql`now() + interval '1 minute'` })
      .where(eq(workItems.key, first?.id ?? ""));
    expect(await store.earlierWaiting(next?.id ?? "")).toBe(true);
  });

  test("deux messages de la même microseconde se rangent par leur identifiant, une seule fois", async () => {
    const c = await conversation();
    const first = await record(c, c.scope, "un");
    const second = await record(c, c.scope, "deux");
    await store.waitInbox(first?.id ?? "");
    await store.waitInbox(second?.id ?? "");
    await database
      .update(deliveryInbox)
      .set({ createdAt: sql`'2026-12-11T10:00:00.123456Z'::timestamptz` })
      .where(inArray(deliveryInbox.id, [first?.id ?? "", second?.id ?? ""]));
    const retenus = [
      await store.earlierWaiting(first?.id ?? ""),
      await store.earlierWaiting(second?.id ?? ""),
    ];
    // L'un attend l'autre, jamais les deux : aucun ne retient l'autre en boucle.
    expect(retenus.filter(Boolean)).toHaveLength(1);
  });
});

/*
 * Escouade (#1034) : une réplica fait tourner plusieurs messages reçus à la fois, chacun dans sa
 * conversation. Chaque tour du test attend qu'on le finisse : rien ne dépend d'une durée.
 */
describe("#1034 : plusieurs messages reçus à la fois, sur une même réplica", () => {
  /** Une réplica dont chaque tour attend son `finish`, et le balayage tel que le serveur le lance. */
  function slow() {
    const open = new Map<string, () => void>();
    const failures: unknown[] = [];
    const a = replica("a", async (text) => {
      await new Promise<void>((resolve) => open.set(text, resolve));
      if (text.startsWith("panne")) throw new Error("Panne du modèle");
      return { replyText: `Réponse à : ${text}` };
    });
    return {
      ...a,
      failures,
      pass: () =>
        a.router.sweepInbound((error) => {
          failures.push(error);
        }),
      finish: (text: string) => open.get(text)?.(),
    };
  }
  async function until(done: () => boolean | Promise<boolean>) {
    const limit = Date.now() + 5_000;
    while (!(await done())) {
      if (Date.now() > limit) throw new Error("Rien n'est arrivé en 5 s.");
      await Bun.sleep(5);
    }
  }
  /** Écrit pendant un tour de l'onglet, qui vient de finir : le message attend dans la file. */
  async function waiting(
    router: ReturnType<typeof createDeliveryRouter>,
    c: Conversation,
    ...texts: string[]
  ) {
    await tabTurn(c, true);
    for (const text of texts)
      expect(await send(router, c, text)).toMatchObject({ kind: "queued" });
    await tabTurn(c, false);
    await due(c);
  }
  const states = async (c: Conversation) =>
    (await inbox(c)).map((row) => row.state);

  test("le tour d'une personne ne retient pas le message d'une autre", async () => {
    const agnes = await conversation();
    const bruno = await conversation();
    const s = slow();
    await waiting(s.router, agnes, "Agnès");
    await s.pass();
    await until(() => s.ran.length === 1);

    // Le tour d'Agnès tourne encore : le message de Bruno part, et finit avant elle.
    await waiting(s.router, bruno, "Bruno");
    await s.pass();
    await until(() => s.ran.length === 2);
    expect(s.ran).toEqual(["Agnès", "Bruno"]);
    s.finish("Bruno");
    await until(async () => (await states(bruno))[0] === "sent");
    expect(await states(agnes)).toEqual(["running"]);

    s.finish("Agnès");
    await until(async () => (await states(agnes))[0] === "sent");
    expect(s.failures).toEqual([]);
  });

  test("dans une conversation, deux messages pris ensemble partent toujours l'un après l'autre", async () => {
    const c = await conversation();
    const s = slow();
    await waiting(s.router, c, "un", "deux");
    await s.pass();
    // « deux » a été pris avec « un », et rendu à la file sans compter d'essai.
    const [, second] = await inbox(c);
    await until(async () => {
      const work = await workOf(second?.id ?? "");
      return s.ran.length === 1 && work?.leaseUntil === null;
    });
    expect(await workOf(second?.id ?? "")).toMatchObject({
      attempts: 0,
      finishedAt: null,
    });
    await due(c);
    await s.pass();
    await until(
      async () => (await workOf(second?.id ?? ""))?.leaseUntil === null,
    );
    expect(s.ran).toEqual(["un"]);

    s.finish("un");
    await until(async () => (await states(c))[0] === "sent");
    await due(c);
    await s.pass();
    await until(() => s.ran.length === 2);
    s.finish("deux");
    await until(async () => (await states(c))[1] === "sent");
    expect(s.ran).toEqual(["un", "deux"]);
  });

  test("un bail passé pendant le tour (processus gelé) ne le relance pas, et sa réponse part", async () => {
    const c = await conversation();
    const s = slow();
    await waiting(s.router, c, "Bonjour");
    await s.pass();
    await until(() => s.ran.length === 1);
    const [row] = await inbox(c);
    await database
      .update(workItems)
      .set({ leaseUntil: sql`now() - interval '1 second'` })
      .where(eq(workItems.key, row?.id ?? ""));
    await s.pass();
    // Le bail est repris, et le message garde son état : rien ne le lit coupé.
    expect(
      (await workOf(row?.id ?? ""))?.leaseUntil?.getTime(),
    ).toBeGreaterThan(Date.now());
    await Bun.sleep(100);
    expect(await states(c)).toEqual(["running"]);

    s.finish("Bonjour");
    await until(async () => (await states(c))[0] === "sent");
    await s.router.sweep("delivery.outbound");
    expect(s.ran).toEqual(["Bonjour"]);
    expect(s.slack.map((sent) => sent.text)).toEqual(["Réponse à : Bonjour"]);
  });

  test("au plus quatre tours à la fois ; une place rendue, même par un échec, sert au suivant", async () => {
    const s = slow();
    const people: Conversation[] = [];
    for (let i = 0; i <= MAX_INBOUND_TURNS; i += 1) {
      const c = await conversation();
      people.push(c);
      await waiting(s.router, c, `panne ${i}`);
    }
    await s.pass();
    await until(() => s.ran.length === MAX_INBOUND_TURNS);
    await s.pass();
    // Le cinquième n'a pas été pris : son travail n'a ni bail, ni essai.
    const last = people.at(-1) as Conversation;
    const [row] = await inbox(last);
    expect(await workOf(row?.id ?? "")).toMatchObject({
      attempts: 0,
      leaseUntil: null,
    });
    expect(s.ran).toHaveLength(MAX_INBOUND_TURNS);

    const [first] = s.ran;
    s.finish(first ?? "");
    await until(() => s.failures.length === 1);
    await s.pass();
    await until(() => s.ran.length === MAX_INBOUND_TURNS + 1);
    for (const text of s.ran) s.finish(text);
    await until(() => s.failures.length === MAX_INBOUND_TURNS + 1);
  });
});
