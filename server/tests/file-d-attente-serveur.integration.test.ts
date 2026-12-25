// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { TAB_TURN_WINDOW_MS } from "@openbot/shared/file-d-attente";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { ThreadBusyError } from "@openbot/toolkit/lease";
import {
  EmptyTurnError,
  TurnStoppedError,
  TurnTimedOutError,
} from "@openbot/toolkit/run-turn";
import { and, eq, like, sql } from "drizzle-orm";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { LanceurDesReprises } from "../src/approvals/person-response-sweep";
import { createApprovalQuestions } from "../src/approvals/questions";
import { createRoleRepository } from "../src/auth/guards";
import {
  ABANDONED_TURN_MS,
  createFileDAttente,
  forgetTurn,
  MAX_SERVER_ATTEMPTS,
  recordTurnState,
} from "../src/channels/file-d-attente";
import {
  answersFromQueue,
  channelBotOf,
  createFileServeur,
  type FileServeurDeps,
  LostClaim,
  type QueueTurn,
  queueTurn,
  remainingTurnMs,
  reserveQueuedTurn,
} from "../src/channels/file-d-attente-serveur";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agents,
  attachments,
  channelAgents,
  channelMemberships,
  channels,
  channelThreads,
  localThreads,
  queuedMessages,
  revokedAccess,
  userRoles,
  users,
  workItems,
} from "../src/db/schema";
import { createEcartDeLaPersonne, SansRole } from "../src/people/ecart";
import { createPeopleStore } from "../src/people/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * Escouade (#427) : le serveur prend les messages que personne n'a pris, 30 secondes après la fin du
 * tour (ou la fin de la fenêtre d'un onglet disparu), une seule fois même à deux balayages ; un tour
 * qui a eu lieu ne repart pas, quelle qu'en soit l'issue ; il les rend quand le tour échoue avant
 * d'entrer dans le fil ; ils répondent à la question sur laquelle le tour a fini ; rien ne part au
 * nom d'une personne écartée ; et ce qui reste d'un onglet fermé s'efface ou revient.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const store = createChannelStore(
  database,
  createAgentProfileStore(
    database,
    new URL("https://managed.example.test/ag-ui"),
  ),
  createThreadIdentity("test-deployment"),
);
const prefix = `file-serveur-${randomUUID()}`;
const createdUsers: string[] = [];
const createdChannels: string[] = [];
const createdAgents: string[] = [];
const createdThreads: string[] = [];

afterEach(async () => {
  await database
    .delete(revokedAccess)
    .where(like(revokedAccess.email, `${prefix}%`));
  await database.delete(workItems).where(like(workItems.key, `${prefix}%`));
  for (const threadId of createdThreads.splice(0))
    await database.delete(localThreads).where(eq(localThreads.id, threadId));
  for (const channelId of createdChannels.splice(0))
    await database.delete(channels).where(eq(channels.id, channelId));
  for (const agentId of createdAgents.splice(0))
    await database.delete(agents).where(eq(agents.id, agentId));
  for (const userId of createdUsers.splice(0))
    await database.delete(users).where(eq(users.id, userId));
});

afterAll(async () => {
  await database.$client.close();
});

async function conversation(type: "built_in" | "remote_ag_ui" = "built_in") {
  const userId = `${prefix}-user-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id: userId, email: `${userId}@exemple.test`, name: "File" });
  createdUsers.push(userId);
  const agentId = `${prefix}-bot-${randomUUID()}`;
  await database
    .insert(agents)
    .values({ id: agentId, name: "Démarches", type, configuration: {} });
  createdAgents.push(agentId);
  const channelId = `${prefix}-channel-${randomUUID()}`;
  await database
    .insert(channels)
    .values({ id: channelId, name: "Test", description: "test" });
  createdChannels.push(channelId);
  await database.insert(channelAgents).values({ channelId, agentId });
  const threadId = `${prefix}-thread-${randomUUID()}`;
  await database.insert(channelMemberships).values({ channelId, userId });
  await database.insert(channelThreads).values({ userId, channelId, threadId });
  await database.insert(localThreads).values({
    id: threadId,
    ownerId: userId,
    agentId,
    messages: [],
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  createdThreads.push(threadId);
  return { userId, agentId, channelId, threadId };
}

/**
 * Le tour fini il y a `seconds` secondes, et les messages arrivés avant. Leur heure recule d'autant,
 * sans changer leur ordre d'arrivée.
 */
async function endedAgo(threadId: string, seconds: number) {
  await database
    .update(channelThreads)
    .set({
      workingTurns: {},
      workingUntil: null,
      turnEndedAt: sql`now() - make_interval(secs => ${seconds})`,
    })
    .where(eq(channelThreads.threadId, threadId));
  await database
    .update(queuedMessages)
    .set({
      createdAt: sql`${queuedMessages.createdAt} - make_interval(secs => ${seconds + 60})`,
    })
    .where(eq(queuedMessages.threadId, threadId));
}

function serveur(overrides: Partial<FileServeurDeps> = {}) {
  const turns: QueueTurn[] = [];
  const file = createFileDAttente({ database });
  const drain = createFileServeur({
    database,
    file,
    running: () => false,
    agentOf: channelBotOf(database),
    openQuestion: async () => null,
    answer: async () => "resumed",
    runTurn: async (turn) => {
      turns.push(turn);
    },
    ecart: async () => null,
    log: () => undefined,
    ...overrides,
  });
  return { drain, file, turns };
}

/** Un passage, et la fin des tours qu'il a lancés : le passage ne les attend pas. */
async function passe(
  drain: ReturnType<typeof serveur>["drain"],
): Promise<number> {
  const started = await drain.pass();
  await drain.idle();
  return started;
}

/** Attend qu'une condition tienne, une seconde au plus. */
async function until(condition: () => boolean) {
  for (let n = 0; n < 200 && !condition(); n++)
    await new Promise((resolve) => setTimeout(resolve, 5));
}

/**
 * Le vrai tour de la file (`queueTurn`), dont le lanceur écrit le message dans l'historique du fil,
 * comme un tour qui a commencé, puis finit sur `error`.
 */
function entersThenEnds(error: Error) {
  const said: string[] = [];
  const runTurn = queueTurn({
    channels: {
      ...store,
      recordActivity: async (actor, channelId, activity, source) => {
        await store.recordActivity(actor, channelId, activity, source);
        said.push(activity.text ?? "");
      },
    },
    forgetTurn: (threadId, turn) => forgetTurn(database, threadId, turn),
    actorFor: async (id) => ({ id, role: "user" }) as never,
    runner: (async (input: {
      threadId: string;
      userMessage: { id: string; content: unknown };
    }) => {
      await database
        .update(localThreads)
        .set({
          messages: [
            {
              id: input.userMessage.id,
              role: "user",
              content: input.userMessage.content,
            },
          ],
        })
        .where(eq(localThreads.id, input.threadId));
      throw error;
    }) as unknown as LanceurDesReprises,
  });
  return { runTurn, said };
}

const queued = async (threadId: string) =>
  database
    .select()
    .from(queuedMessages)
    .where(eq(queuedMessages.threadId, threadId))
    .orderBy(queuedMessages.arrival);

const words = (threadId: string, text: string) => ({
  threadId,
  text,
  commandIds: [],
  attachmentIds: [],
});

/** Le second processus attend effectivement le verrou de cette transaction. */
async function waitsForLock(tx: Pick<typeof database, "execute">) {
  const until = Date.now() + 2000;
  while (Date.now() < until) {
    const waiting = await tx.execute(sql`
      select pid from pg_locks
      where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))
    `);
    if (waiting.length) return true;
    await Bun.sleep(10);
  }
  return false;
}

/** Vraie activité et vrai signal de travail. Seul l'appel du modèle est compté. */
function lancement(before: () => Promise<void> = async () => {}) {
  const started: string[] = [];
  const received: unknown[] = [];
  const runTurn = queueTurn({
    channels: store,
    forgetTurn: (threadId, turn) => forgetTurn(database, threadId, turn),
    actorFor: async (id) => {
      await before();
      return { id, role: "user" };
    },
    runner: (async ({ userMessage }) => {
      started.push(userMessage!.id);
      received.push(userMessage!.content);
      return { replyText: "" };
    }) as LanceurDesReprises,
  });
  return { started, received, runTurn };
}

describe("#1144 : les droits au départ de la file", () => {
  const people = createPeopleStore(database, []);
  const ecart = createEcartDeLaPersonne({
    people,
    actorFor: async (id, connection = database) => {
      const [role] = await createRoleRepository(connection).rolesForUser(id);
      if (!role) throw new SansRole();
      return { id, role };
    },
  });
  async function compte() {
    const c = await conversation();
    await database
      .update(users)
      .set({ groups: ["service-test"] })
      .where(eq(users.id, c.userId));
    await people.setRole(c.userId, "user");
    const file = createFileDAttente({ database });
    await file.add(c.userId, c.channelId, words(c.threadId, "Un message"));
    await endedAgo(c.threadId, 31);
    return c;
  }

  for (const reason of ["retrait", "dernier rôle"] as const) {
    test(`pendant l’attente PostgreSQL : ${reason}, l’autre personne du service peut toujours partir`, async () => {
      const c = await compte();
      const { runTurn, started } = lancement();
      const { drain } = serveur({ ecart, runTurn });
      let blocked = false;
      await database.transaction(async (tx) => {
        if (reason === "retrait") {
          await tx
            .select()
            .from(channels)
            .where(eq(channels.id, c.channelId))
            .for("no key update");
        } else {
          await tx.delete(userRoles).where(eq(userRoles.userId, c.userId));
        }
        expect(await drain.pass()).toBe(1);
        blocked = await waitsForLock(tx);
        if (reason === "retrait")
          await tx
            .insert(revokedAccess)
            .values({ email: `${c.userId}@exemple.test`, revokedBy: "test" });
      });
      await drain.idle();
      expect(blocked).toBe(true);
      expect(started).toEqual([]);
      const [channel] = await database
        .select()
        .from(channels)
        .where(eq(channels.id, c.channelId));
      expect(channel).toMatchObject({
        lastMessage: null,
        lastMessageSourceId: null,
        opening: null,
      });
      const [thread] = await database
        .select()
        .from(channelThreads)
        .where(eq(channelThreads.threadId, c.threadId));
      expect(thread?.workingTurns).toEqual({});
      expect(await queued(c.threadId)).toMatchObject([
        {
          state: "pending",
          messageId: null,
          serverAttempts: MAX_SERVER_ATTEMPTS,
        },
      ]);
      const other = await compte();
      expect(await passe(drain)).toBe(1);
      expect(started).toHaveLength(1);
      expect(await queued(other.threadId)).toEqual([]);
      expect(await queued(c.threadId)).toHaveLength(1);
    });
  }

  test("retrait après réservation mais avant validation : l’activité entière est annulée", async () => {
    const c = await compte();
    const first = lancement();
    const { drain } = serveur({
      ecart,
      runTurn: (turn) =>
        first.runTurn({
          ...turn,
          reserve: async (tx, name) => {
            await turn.reserve(tx, name);
            await people.revoke(c.userId, "test");
          },
        }),
    });
    await passe(drain);
    expect(first.started).toEqual([]);
    const [channel] = await database
      .select()
      .from(channels)
      .where(eq(channels.id, c.channelId));
    expect(channel).toMatchObject({
      lastMessage: null,
      lastMessageSourceId: null,
      opening: null,
    });
    expect(await queued(c.threadId)).toMatchObject([
      { state: "pending", serverAttempts: MAX_SERVER_ATTEMPTS },
    ]);
  });

  test("le rôle manque déjà au retour de la résolution de l’identité", async () => {
    const c = await compte();
    const first = lancement(async () => {
      await database.delete(userRoles).where(eq(userRoles.userId, c.userId));
      throw new SansRole();
    });
    const { drain } = serveur({ ecart, runTurn: first.runTurn });
    await passe(drain);
    expect(first.started).toEqual([]);
    expect(await queued(c.threadId)).toMatchObject([
      { state: "pending", serverAttempts: MAX_SERVER_ATTEMPTS },
    ]);
  });

  test("retrait après le commit de l’activité : aucun lancement et le fil est libéré", async () => {
    const c = await compte();
    const first = lancement();
    const { drain } = serveur({
      ecart,
      runTurn: (turn) =>
        first.runTurn({
          ...turn,
          remainingMs: async (name) => {
            const ms = await turn.remainingMs(name);
            await people.revoke(c.userId, "test");
            return ms;
          },
        }),
    });
    await passe(drain);
    expect(first.started).toEqual([]);
    const [thread] = await database
      .select()
      .from(channelThreads)
      .where(eq(channelThreads.threadId, c.threadId));
    expect(thread?.workingTurns).toEqual({});
    expect(await queued(c.threadId)).toMatchObject([
      { state: "pending", serverAttempts: MAX_SERVER_ATTEMPTS },
    ]);
  });

  test("une panne dans la transaction rend la prise sans essai, le prochain passage la reprend", async () => {
    const c = await compte();
    const first = lancement();
    const { drain } = serveur({
      ecart: async (id, connection) => {
        if (connection) throw new Error("Lecture indisponible");
        return ecart(id);
      },
      runTurn: first.runTurn,
    });
    await passe(drain);
    expect(first.started).toEqual([]);
    expect(await queued(c.threadId)).toMatchObject([
      { state: "pending", serverAttempts: 0 },
    ]);
    const next = serveur({ ecart, runTurn: first.runTurn });
    await passe(next.drain);
    expect(first.started).toHaveLength(1);
    expect(await queued(c.threadId)).toEqual([]);
  });

  test("une prise interrompue attend la personne si son rôle a disparu", async () => {
    const c = await compte();
    const first = lancement();
    const { file, drain } = serveur({ ecart, runTurn: first.runTurn });
    expect(await file.take(c, { server: true })).not.toBeNull();
    await database
      .update(queuedMessages)
      .set({ claimedAt: sql`now() - interval '3 minutes'` })
      .where(eq(queuedMessages.threadId, c.threadId));
    await database.delete(userRoles).where(eq(userRoles.userId, c.userId));
    expect(await passe(drain)).toBe(0);
    await people.setRole(c.userId, "user");
    expect(await passe(drain)).toBe(0);
    expect(first.started).toEqual([]);
    expect(await queued(c.threadId)).toMatchObject([
      { state: "pending", serverAttempts: MAX_SERVER_ATTEMPTS },
    ]);
  });

  test("un retrait pendant la recherche d’une question n’envoie pas la réponse", async () => {
    const c = await compte();
    let answered = false;
    const { drain } = serveur({
      ecart,
      openQuestion: async () => {
        await people.revoke(c.userId, "test");
        return { id: "question", question: "Votre choix ?" };
      },
      answer: async () => {
        answered = true;
        return "resumed";
      },
    });
    await passe(drain);
    expect(answered).toBe(false);
    expect(await queued(c.threadId)).toMatchObject([
      {
        state: "pending",
        requiresConfirmation: true,
        serverAttempts: MAX_SERVER_ATTEMPTS,
      },
    ]);
  });
});

describe("#1139 : le départ du tour appartient à la prise", () => {
  test("un second balayage a déjà repris les mots pendant la vérification des droits", async () => {
    const c = await conversation();
    const other = lancement();
    const next = serveur({ runTurn: other.runTurn });
    const first = lancement(async () => {
      await database
        .update(queuedMessages)
        .set({ claimedAt: sql`now() - interval '3 minutes'` })
        .where(eq(queuedMessages.threadId, c.threadId));
      await passe(next.drain);
    });
    const { file, drain } = serveur({ runTurn: first.runTurn });
    await file.add(c.userId, c.channelId, words(c.threadId, "Une fois"));
    await endedAgo(c.threadId, 31);
    await passe(drain);
    expect(other.started).toHaveLength(1);
    expect(first.started).toEqual([]);
    const [channel] = await database
      .select()
      .from(channels)
      .where(eq(channels.id, c.channelId));
    expect(channel?.lastMessageSourceId).toBe(
      `queue-input:${other.started[0]}`,
    );
    expect(await queued(c.threadId)).toEqual([]);
  });

  for (const cas of [
    "expirée",
    "incomplète",
    "déjà inscrite",
    "fil occupé",
    "accès retiré",
  ] as const) {
    test(`aucune annonce et aucun départ avant le lanceur (${cas})`, async () => {
      const c = await conversation();
      const { runTurn, started } = lancement(async () => {
        const [row] = await queued(c.threadId);
        if (!row?.messageId) throw new Error("Prise absente");
        switch (cas) {
          case "expirée":
            await database
              .update(queuedMessages)
              .set({ claimedAt: sql`now() - interval '3 minutes'` })
              .where(eq(queuedMessages.threadId, c.threadId));
            break;
          case "incomplète":
            await database
              .delete(queuedMessages)
              .where(eq(queuedMessages.id, row.id));
            break;
          case "déjà inscrite":
            await database
              .update(localThreads)
              .set({
                messages: [
                  { id: row.messageId, role: "user", content: "Un\nDeux" },
                ],
              })
              .where(eq(localThreads.id, c.threadId));
            break;
          case "fil occupé":
            await recordTurnState(database, c.threadId, true, "onglet:t1");
            break;
          case "accès retiré":
            await database
              .delete(channelMemberships)
              .where(eq(channelMemberships.channelId, c.channelId));
            break;
        }
      });
      const { file, drain } = serveur({ runTurn });
      for (const text of ["Un", "Deux"])
        await file.add(c.userId, c.channelId, words(c.threadId, text));
      await endedAgo(c.threadId, 31);
      expect(await passe(drain)).toBe(1);
      expect(started).toEqual([]);
      const [channel] = await database
        .select()
        .from(channels)
        .where(eq(channels.id, c.channelId));
      expect(channel?.lastMessageSourceId).toBeNull();
      const [thread] = await database
        .select()
        .from(channelThreads)
        .where(eq(channelThreads.threadId, c.threadId));
      expect(Object.keys(thread!.workingTurns)).toEqual(
        cas === "fil occupé" ? ["onglet:t1"] : [],
      );
      const rows = await queued(c.threadId);
      expect(rows).toHaveLength(cas === "incomplète" ? 1 : 2);
      for (const row of rows) {
        expect(row.state).toBe(
          cas === "fil occupé" || cas === "accès retiré" ? "pending" : "sent",
        );
        expect(row.serverAttempts).toBe(cas === "accès retiré" ? 1 : 0);
      }
    });
  }

  for (const delay of [
    "activité brève",
    "fenêtre insuffisante",
    "tour expiré",
    "déjà repris",
  ] as const) {
    test(`activité lente après réservation : ${delay}, un seul lancement`, async () => {
      const c = await conversation();
      const other = lancement();
      const next = serveur({ runTurn: other.runTurn });
      const started: string[] = [];
      const runTurn = queueTurn({
        channels: {
          ...store,
          recordActivity: async (actor, channelId, activity, source) => {
            const start = source?.startTurn;
            if (!source || !start) throw new Error("Réservation attendue");
            await store.recordActivity(actor, channelId, activity, {
              ...source,
              startTurn: {
                ...start,
                reserve: async (tx) => {
                  await start.reserve(tx);
                  // Il reste neuf minutes, cinq minutes (sans le délai
                  // d'arrêt) ou le tour est périmé depuis une minute.
                  const seconds =
                    delay === "activité brève"
                      ? 60
                      : delay === "fenêtre insuffisante"
                        ? 300
                        : ABANDONED_TURN_MS / 1000 + 60;
                  const elapsed = sql`make_interval(secs => ${seconds})`;
                  await tx
                    .update(queuedMessages)
                    .set({
                      claimedAt: sql`${queuedMessages.claimedAt} - ${elapsed}`,
                    })
                    .where(eq(queuedMessages.threadId, c.threadId));
                  const until = sql`${channelThreads.workingUntil} - ${elapsed}`;
                  await tx
                    .update(channelThreads)
                    .set({
                      workingUntil: until,
                      workingTurns: sql`(select jsonb_object_agg(key, ${until}) from jsonb_each(${channelThreads.workingTurns}))`,
                    })
                    .where(eq(channelThreads.threadId, c.threadId));
                },
              },
            });
            if (delay === "déjà repris") await passe(next.drain);
          },
        },
        forgetTurn: (id, name) => forgetTurn(database, id, name),
        actorFor: async (id) => ({ id, role: "user" }),
        runner: (async ({ userMessage }) => {
          started.push(userMessage!.id);
          await passe(next.drain);
          return { replyText: "" };
        }) as LanceurDesReprises,
      });
      const { drain, file } = serveur({ runTurn });
      await file.add(c.userId, c.channelId, words(c.threadId, "Une fois"));
      await endedAgo(c.threadId, 31);
      await passe(drain);
      if (delay === "activité brève") {
        expect(started).toHaveLength(1);
        expect(other.started).toEqual([]);
        expect(await queued(c.threadId)).toEqual([]);
        return;
      }
      expect([...started, ...other.started]).toHaveLength(
        delay === "déjà repris" ? 1 : 0,
      );
      expect(started).toEqual([]);
      if (delay === "fenêtre insuffisante") {
        expect(await passe(next.drain)).toBe(0);
        await endedAgo(c.threadId, 31);
      }
      await passe(next.drain);
      expect(other.started).toHaveLength(1);
      expect(await queued(c.threadId)).toEqual([]);
    });
  }

  test("interruption pendant la préparation : aucune réponse, la saisie repart à sa place", async () => {
    const c = await conversation();
    const stop = new AbortController();
    const runTurn = queueTurn({
      channels: store,
      forgetTurn: (id, name) => forgetTurn(database, id, name),
      actorFor: async (id) => ({ id, role: "user" }),
      runner: (async ({ signal }) => {
        stop.abort();
        signal?.throwIfAborted();
        return { replyText: "Succès inattendu" };
      }) as LanceurDesReprises,
    });
    const { file, drain } = serveur({ runTurn });
    const row = await file.add(
      c.userId,
      c.channelId,
      words(c.threadId, "Une fois"),
    );
    await endedAgo(c.threadId, 31);
    await drain.pass(stop.signal);
    await drain.idle();
    expect(await queued(c.threadId)).toMatchObject([
      { id: row.id, state: "pending", serverAttempts: 1 },
    ]);
    const [channel] = await database
      .select()
      .from(channels)
      .where(eq(channels.id, c.channelId));
    expect(channel?.lastMessage).toBe("Une fois");
    expect(channel?.lastMessageAgentId).toBeNull();
    await endedAgo(c.threadId, 31);
    const next = lancement();
    await passe(serveur({ runTurn: next.runTurn }).drain);
    expect(next.received).toEqual(["Une fois"]);
    expect(await queued(c.threadId)).toEqual([]);
  });

  async function unePrise() {
    const c = await conversation();
    const { file, drain } = serveur();
    const row = await file.add(
      c.userId,
      c.channelId,
      words(c.threadId, "Une fois"),
    );
    const claim = await file.take(c, { server: true });
    if (!claim) throw new Error("Prise absente");
    const turn: QueueTurn = {
      ownerUserId: c.userId,
      channelId: c.channelId,
      threadId: c.threadId,
      agentId: c.agentId,
      messageId: claim.messageId,
      reserve: (tx, name) => reserveQueuedTurn(tx, c, claim, false, name),
      checkAccess: async () => {},
      remainingMs: (name) =>
        remainingTurnMs(database, c, claim.messageId, name),
      text: row.text,
      content: row.text,
    };
    return { c, turn, drain };
  }

  test("la restitution gagne le verrou des lignes, l'ancien départ attend puis abandonne", async () => {
    const { c, turn } = await unePrise();
    const first = lancement();
    const next = randomUUID();
    let done: Promise<unknown> | undefined;
    let blocked = false;
    await database.transaction(async (tx) => {
      await tx
        .update(queuedMessages)
        .set({ state: "pending", messageId: null, claimedAt: null })
        .where(eq(queuedMessages.threadId, c.threadId));
      done = first.runTurn(turn).catch((error) => error);
      blocked = await waitsForLock(tx);
      await tx
        .update(queuedMessages)
        .set({
          state: "sent",
          messageId: next,
          claimedAt: sql`clock_timestamp()`,
        })
        .where(eq(queuedMessages.threadId, c.threadId));
    });
    expect(await done).toBeInstanceOf(LostClaim);
    expect(blocked).toBe(true);
    expect(first.started).toEqual([]);
    expect((await queued(c.threadId))[0]?.messageId).toBe(next);
    const [channel] = await database
      .select()
      .from(channels)
      .where(eq(channels.id, c.channelId));
    expect(channel?.lastMessage).toBeNull();
  });

  test("expiration pendant l'attente du verrou, le ménage peut toujours rendre la prise", async () => {
    const { c, turn, drain } = await unePrise();
    const first = lancement();
    let done: Promise<unknown> | undefined;
    let blocked = false;
    await database.transaction(async (tx) => {
      await tx
        .select()
        .from(queuedMessages)
        .where(eq(queuedMessages.threadId, c.threadId))
        .for("update");
      done = first.runTurn(turn).catch((error) => error);
      blocked = await waitsForLock(tx);
      // L'échéance tombe après le début de la transaction du lanceur, avant sa libération.
      await tx
        .update(queuedMessages)
        .set({ claimedAt: sql`clock_timestamp() - interval '2 minutes'` })
        .where(eq(queuedMessages.threadId, c.threadId));
    });
    expect(await done).toBeInstanceOf(LostClaim);
    expect(blocked).toBe(true);
    expect(first.started).toEqual([]);
    expect(await queued(c.threadId)).toMatchObject([
      { state: "sent", serverAttempts: 0 },
    ]);
    await drain.tidy();
    expect(await queued(c.threadId)).toMatchObject([
      { state: "pending", serverAttempts: 0 },
    ]);
  });

  for (const delay of ["court", "plus de deux minutes"] as const) {
    test(`le ménage attend le départ et respecte le fil au travail (délai ${delay})`, async () => {
      const { c, turn, drain } = await unePrise();
      const claim = eq(queuedMessages.messageId, turn.messageId);
      const old = sql`clock_timestamp() - interval '3 minutes'`;
      // Le ménage verra une ancienne prise et un fil libre jusqu'au commit.
      await database
        .update(queuedMessages)
        .set({ claimedAt: old })
        .where(claim);
      let sweep: Promise<void> | undefined;
      let blocked = false;
      await database.transaction(async (tx) => {
        await tx
          .update(queuedMessages)
          .set({ claimedAt: sql`clock_timestamp() - interval '1 minute'` })
          .where(claim);
        await turn.reserve(tx, `file:${turn.messageId}`);
        const [row] = await tx
          .select({
            renewed: sql<boolean>`${queuedMessages.claimedAt} >= now()`,
          })
          .from(queuedMessages)
          .where(claim);
        expect(row?.renewed).toBe(true);
        // Une activité lente peut retarder le commit au-delà de l'échéance
        // renouvelée. Seule l'inscription du tour protège alors la prise.
        if (delay === "plus de deux minutes")
          await tx.update(queuedMessages).set({ claimedAt: old }).where(claim);
        sweep = drain.tidy();
        blocked = await waitsForLock(tx);
      });
      await sweep;
      expect(blocked).toBe(true);
      expect(await queued(c.threadId)).toMatchObject([
        { state: "sent", messageId: turn.messageId },
      ]);
      const [thread] = await database
        .select()
        .from(channelThreads)
        .where(eq(channelThreads.threadId, c.threadId));
      expect(Object.keys(thread!.workingTurns)).toEqual([
        `file:${turn.messageId}`,
      ]);
      // Arrêt avant le lanceur. La prise redevient disponible à la fin de la fenêtre.
      await database
        .update(queuedMessages)
        .set({ claimedAt: old })
        .where(claim);
      await drain.tidy();
      expect((await queued(c.threadId))[0]?.state).toBe("sent");
      await endedAgo(c.threadId, 31);
      await drain.tidy();
      expect((await queued(c.threadId))[0]?.state).toBe("pending");
    });
  }
});

describe("le serveur prend ce que personne n'a pris", () => {
  test("30 secondes après la fin du tour, pas avant, en un seul tour, et la ligne s'efface", async () => {
    const c = await conversation();
    const { drain, file, turns } = serveur();
    await file.add(c.userId, c.channelId, words(c.threadId, "Premier"));
    await file.add(c.userId, c.channelId, words(c.threadId, "Second"));

    await endedAgo(c.threadId, 10);
    expect(await passe(drain)).toBe(0);
    expect(turns).toEqual([]);

    await endedAgo(c.threadId, 31);
    expect(await passe(drain)).toBe(1);
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({
      ownerUserId: c.userId,
      agentId: c.agentId,
      threadId: c.threadId,
      text: "Premier\nSecond",
      content: "Premier\nSecond",
    });
    expect(await queued(c.threadId)).toEqual([]);
  });

  test("pas pendant un tour : ni pendant une exécution, ni entre deux", async () => {
    const c = await conversation();
    await createFileDAttente({ database }).add(
      c.userId,
      c.channelId,
      words(c.threadId, "Attends"),
    );
    await endedAgo(c.threadId, 120);
    // Une exécution tourne dans ce processus.
    const busyHere = serveur({ running: () => true });
    expect(await passe(busyHere.drain)).toBe(0);
    // Un tour a commencé et n'a pas fini, sur un autre réplica ou entre deux exécutions.
    await recordTurnState(database, c.threadId, true, "routine:r1");
    const elsewhere = serveur();
    expect(await passe(elsewhere.drain)).toBe(0);
    expect(elsewhere.turns).toEqual([]);
  });

  test("un fil remis au travail entre le choix et la prise n'est pas pris", async () => {
    const c = await conversation();
    const { drain, file } = serveur();
    await file.add(c.userId, c.channelId, words(c.threadId, "Pas encore"));
    await endedAgo(c.threadId, 31);
    const thread = (await drain.due()).find(
      (due) => due.threadId === c.threadId,
    );
    expect(thread).toBeDefined();
    // Un tour part, sur ce réplica ou un autre, avant que le serveur ne prenne.
    await recordTurnState(database, c.threadId, true, "routine:r1");
    expect(
      await file.take(thread as NonNullable<typeof thread>, { server: true }),
    ).toBeNull();
    expect((await queued(c.threadId))[0]?.state).toBe("pending");
  });

  test("un onglet fermé en plein tour : la file part 30 secondes après la fin de sa fenêtre, sans « a fini »", async () => {
    const c = await conversation();
    const { drain, file, turns } = serveur();
    await recordTurnState(
      database,
      c.threadId,
      true,
      "onglet:t1",
      TAB_TURN_WINDOW_MS,
    );
    await file.add(c.userId, c.channelId, words(c.threadId, "Pendant"));
    await database
      .update(queuedMessages)
      .set({
        createdAt: sql`${queuedMessages.createdAt} - interval '10 minutes'`,
      })
      .where(eq(queuedMessages.threadId, c.threadId));
    // La fenêtre est ouverte : le tour de l'onglet tient la file.
    expect(await passe(drain)).toBe(0);
    // Plus de battement : la fenêtre est passée depuis 10 secondes. Un onglet rechargé a encore la main.
    const windowEnded = (seconds: number) =>
      database
        .update(channelThreads)
        .set({
          workingTurns: sql`jsonb_build_object('onglet:t1', to_jsonb(now() - make_interval(secs => ${seconds})))`,
          workingUntil: sql`now() - make_interval(secs => ${seconds})`,
        })
        .where(eq(channelThreads.threadId, c.threadId));
    await windowEnded(10);
    expect(await passe(drain)).toBe(0);
    await windowEnded(31);
    expect(await passe(drain)).toBe(1);
    expect(turns.map((turn) => turn.text)).toEqual(["Pendant"]);
  });

  test("un long tour ne retient pas les autres fils : le passage n'attend pas les tours", async () => {
    const first = await conversation();
    const second = await conversation();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const running: string[] = [];
    const { drain, file } = serveur({
      runTurn: async (turn) => {
        running.push(turn.threadId);
        await gate;
      },
    });
    await file.add(first.userId, first.channelId, words(first.threadId, "A"));
    await file.add(
      second.userId,
      second.channelId,
      words(second.threadId, "B"),
    );
    await endedAgo(first.threadId, 31);
    await endedAgo(second.threadId, 31);
    expect(await drain.pass()).toBe(2);
    await until(() => running.length === 2);
    expect([...running].sort()).toEqual(
      [first.threadId, second.threadId].sort(),
    );
    release();
    await drain.idle();
    expect(await queued(first.threadId)).toEqual([]);
    expect(await queued(second.threadId)).toEqual([]);
  });

  test("l'arrêt du serveur : le tour lancé le reçoit, et le passage ne lance plus rien", async () => {
    const first = await conversation();
    const second = await conversation();
    const stop = new AbortController();
    const { drain, file, turns } = serveur();
    await file.add(
      first.userId,
      first.channelId,
      words(first.threadId, "Avant"),
    );
    await endedAgo(first.threadId, 31);
    await drain.pass(stop.signal);
    await drain.idle();
    const launched = turns.find((turn) => turn.threadId === first.threadId);
    expect(launched?.signal).toBe(stop.signal);
    stop.abort();
    await file.add(
      second.userId,
      second.channelId,
      words(second.threadId, "Après"),
    );
    await endedAgo(second.threadId, 31);
    expect(await drain.pass(stop.signal)).toBe(0);
    expect((await queued(second.threadId)).map((row) => row.state)).toEqual([
      "pending",
    ]);
  });

  test("un tour du serveur refusé par le verrou pendant le tour d'un onglet ne libère pas la file", async () => {
    const c = await conversation();
    const { drain, file, turns } = serveur();
    await file.add(c.userId, c.channelId, words(c.threadId, "Pendant"));
    await endedAgo(c.threadId, 31);
    // L'onglet gagne le verrou d'exécution après la réservation du travail.
    const refused = queueTurn({
      channels: store,
      forgetTurn: (threadId, turn) => forgetTurn(database, threadId, turn),
      actorFor: async (id) => ({ id, role: "user" }),
      runner: (async () => {
        await recordTurnState(
          database,
          c.threadId,
          true,
          "onglet:t1",
          TAB_TURN_WINDOW_MS,
        );
        throw new ThreadBusyError(c.threadId);
      }) as unknown as LanceurDesReprises,
    });
    await passe(serveur({ runTurn: refused }).drain);
    const [thread] = await database
      .select()
      .from(channelThreads)
      .where(eq(channelThreads.threadId, c.threadId));
    expect(Object.keys(thread!.workingTurns)).toEqual(["onglet:t1"]);
    expect((await queued(c.threadId))[0]?.serverAttempts).toBe(0);
    // Une livraison refusée de même, qui dit « a fini » en partant.
    await recordTurnState(database, c.threadId, true, "livraison:r1");
    await recordTurnState(database, c.threadId, false, "livraison:r1");
    // Le tour de l'onglet tient toujours la file : rien ne part au milieu de lui.
    expect(await passe(drain)).toBe(0);
    expect(turns).toEqual([]);
    expect((await queued(c.threadId)).map((row) => row.state)).toEqual([
      "pending",
    ]);
    // Il finit : la file part 30 secondes après.
    await recordTurnState(database, c.threadId, false, "onglet:t1");
    await endedAgo(c.threadId, 31);
    expect(await passe(drain)).toBe(1);
    expect(turns.map((turn) => turn.text)).toEqual(["Pendant"]);
  });

  test("deux balayages en même temps : un seul tour", async () => {
    const c = await conversation();
    const first = serveur();
    const second = serveur();
    await first.file.add(c.userId, c.channelId, words(c.threadId, "Une fois"));
    await endedAgo(c.threadId, 31);
    await Promise.all([passe(first.drain), passe(second.drain)]);
    expect(first.turns.length + second.turns.length).toBe(1);
  });

  test("un tour qui échoue les rend à la file, à leur place ; après trois essais, il ne les reprend plus", async () => {
    const c = await conversation();
    const { drain, file } = serveur({
      runTurn: async () => {
        throw new Error("Le budget de ce mois est atteint.");
      },
    });
    await file.add(c.userId, c.channelId, words(c.threadId, "Un"));
    await file.add(c.userId, c.channelId, words(c.threadId, "Deux"));
    await endedAgo(c.threadId, 31);
    await passe(drain);
    const back = await queued(c.threadId);
    expect(
      back.map((row) => [row.text, row.state, row.serverAttempts]),
    ).toEqual([
      ["Un", "pending", 1],
      ["Deux", "pending", 1],
    ]);
    for (let n = 1; n < MAX_SERVER_ATTEMPTS + 2; n++) await passe(drain);
    expect((await queued(c.threadId)).map((row) => row.serverAttempts)).toEqual(
      [MAX_SERVER_ATTEMPTS, MAX_SERVER_ATTEMPTS],
    );
    // Un message arrivé ensuite ne part pas avant eux : le serveur ne prend plus rien de ce fil.
    await file.add(c.userId, c.channelId, words(c.threadId, "Trois"));
    await endedAgo(c.threadId, 31);
    expect(await passe(drain)).toBe(0);
    // Toujours affichés, et la personne les prend elle-même, dans l'ordre.
    expect((await file.list(c.userId, c.channelId)).messages).toHaveLength(3);
    expect(
      (await file.claim(c.userId, c.channelId))?.messages.map(
        (message) => message.text,
      ),
    ).toEqual(["Un", "Deux", "Trois"]);
  });

  test.each([
    [
      "une validation demandée",
      new HeadlessToolSuspension("J'attends votre validation.", {
        kind: "approval",
        requestId: "a1",
      }),
    ],
    [
      "une question",
      new Error(
        "The turn stopped to ask a question, and a routine has nobody to ask.",
      ),
    ],
    ["un arrêt", new TurnStoppedError("The turn was stopped.", "person")],
    [
      "une échéance",
      new TurnTimedOutError("The routine's turn was stopped after 300s."),
    ],
    ["un tour vide", new EmptyTurnError()],
    [
      "une erreur du modèle après le départ",
      new Error("Le fournisseur ne répond pas."),
    ],
  ])(
    "un tour fini sur %s a eu lieu : la file s'efface, et rien ne repart",
    async (_issue, error) => {
      const c = await conversation();
      const { runTurn, said } = entersThenEnds(error);
      const { drain, file } = serveur({ runTurn });
      await file.add(c.userId, c.channelId, words(c.threadId, "Fais-le"));
      await endedAgo(c.threadId, 31);
      expect(await passe(drain)).toBe(1);
      expect(await queued(c.threadId)).toEqual([]);
      // Une validation demandée est dite dans la conversation, comme pour les autres tours sans navigateur.
      expect(said.includes(error.message)).toBe(
        error instanceof HeadlessToolSuspension,
      );
      await endedAgo(c.threadId, 31);
      expect(await passe(drain)).toBe(0);
    },
  );

  test("une personne écartée : rien ne part en son nom, et ses messages l'attendent", async () => {
    const c = await conversation();
    const { drain, file, turns } = serveur({
      ecart: async () => "person_removed",
    });
    await file.add(c.userId, c.channelId, words(c.threadId, "Encore moi"));
    await endedAgo(c.threadId, 31);
    expect(await passe(drain)).toBe(0);
    expect(turns).toEqual([]);
    expect(
      (await queued(c.threadId)).map((row) => [row.state, row.serverAttempts]),
    ).toEqual([["pending", MAX_SERVER_ATTEMPTS]]);
  });

  test("une vérification de la personne illisible ne laisse rien partir, et le passage suivant relit", async () => {
    const c = await conversation();
    const { drain, file, turns } = serveur({
      ecart: async () => {
        throw new Error("La base ne répond pas.");
      },
    });
    await file.add(c.userId, c.channelId, words(c.threadId, "Plus tard"));
    await endedAgo(c.threadId, 31);
    expect(await passe(drain)).toBe(0);
    expect(turns).toEqual([]);
    expect((await queued(c.threadId))[0]?.serverAttempts).toBe(0);
  });

  test("un tour refusé parce qu'un autre tourne ne compte pas comme un essai", async () => {
    const c = await conversation();
    const { drain, file } = serveur({
      runTurn: async (turn) => {
        throw new ThreadBusyError(turn.threadId);
      },
    });
    await file.add(c.userId, c.channelId, words(c.threadId, "Plus tard"));
    await endedAgo(c.threadId, 31);
    await passe(drain);
    expect((await queued(c.threadId))[0]?.serverAttempts).toBe(0);
  });

  test("les pièces jointes et les compétences / partent avec le message", async () => {
    const c = await conversation();
    const [note] = await database
      .insert(attachments)
      .values({
        channelId: c.channelId,
        uploadedBy: c.userId,
        name: "note.pdf",
        mimeType: "application/pdf",
        sizeBytes: 3,
        bytes: Buffer.from("abc"),
      })
      .returning({ id: attachments.id });
    const { runTurn, received } = lancement();
    const { drain, file } = serveur({
      runTurn,
      // Une question attend, mais une réponse est faite de mots seuls.
      openQuestion: async () => ({ id: "q", question: "Lequel ?" }),
      answer: async () => {
        throw new Error("pas une réponse");
      },
    });
    await file.add(c.userId, c.channelId, {
      threadId: c.threadId,
      text: "/resumer Lis ceci",
      commandIds: ["resumer"],
      attachmentIds: [note?.id as string],
    });
    await file.add(c.userId, c.channelId, words(c.threadId, "Merci"));
    await endedAgo(c.threadId, 31);
    await passe(drain);
    expect(received).toHaveLength(1);
    expect(received[0]).toEqual([
      { type: "text", text: "/resumer Lis ceci\nMerci" },
      {
        type: "document",
        source: { type: "url", value: `/api/attachments/${note?.id}` },
        metadata: { attachmentId: note?.id, filename: "note.pdf" },
      },
    ]);
  });

  test("un collègue IA externe les reçoit après son tour, par le même tour", async () => {
    const c = await conversation("remote_ag_ui");
    const { drain, file, turns } = serveur();
    await file.add(c.userId, c.channelId, words(c.threadId, "Pour l'externe"));
    await endedAgo(c.threadId, 31);
    await passe(drain);
    expect(turns.map((turn) => turn.agentId)).toEqual([c.agentId]);
  });
});

describe("après un tour fini sur une question", () => {
  async function question(
    c: Awaited<ReturnType<typeof conversation>>,
    initiator: { kind: "person" } | { kind: "routine"; id: string },
  ) {
    const key = `${prefix}-question-${randomUUID()}`;
    await database.insert(workItems).values({
      kind: "person.question",
      key,
      payload: {
        actorId: c.userId,
        botId: c.agentId,
        threadId: c.threadId,
        channelId: c.channelId,
        runId: randomUUID(),
        question: "Quel dossier ?",
        mode: "completed_question",
        initiator,
      },
    });
    return key;
  }

  for (const cas of [
    "avant expiration",
    "après expiration",
    "mémoire",
    "restitution",
  ] as const) {
    test(`#1124 : réponse inscrite sans accusé de la prise, rien à renvoyer (${cas})`, async () => {
      const c = await conversation();
      const key = await question(c, { kind: "person" });
      const answerId = `person-response:${key}`;
      const file = createFileDAttente({ database });
      await file.add(c.userId, c.channelId, words(c.threadId, "Le second"));
      await file.add(c.userId, c.channelId, words(c.threadId, "Merci\ufffd"));
      const claim = await file.claim(c.userId, c.channelId);
      if (!claim) throw new Error("Prise absente");
      const questions = createApprovalQuestions(
        database,
        async () => undefined,
      );
      expect(
        // Escouade (#1928) : la file garde « � » pour ce que la personne a collé.
        await questions.respond(c.userId, key, "Le second\nMerci\u0000", {
          inConversation: true,
          queueMessageId: claim.messageId,
        }),
      ).toEqual({ id: key, continueHere: true });
      if (cas !== "mémoire")
        await database
          .update(localThreads)
          .set({
            messages: [
              { id: answerId, role: "user", content: "Le second\nMerci" },
            ],
          })
          .where(eq(localThreads.id, c.threadId));
      // Sans /settle, un autre onglet et un autre processus relisent la base.
      const other = createFileDAttente({
        database,
        inMemory: (thread, id) =>
          cas === "mémoire" && thread === c.threadId && id === answerId,
      });
      if (cas === "restitution")
        await other.release(c.userId, c.channelId, claim.messageId);
      else {
        if (cas !== "avant expiration")
          await database
            .update(queuedMessages)
            .set({ claimedAt: sql`now() - interval '3 minutes'` })
            .where(eq(queuedMessages.threadId, c.threadId));
        await serveur({ file: other }).drain.tidy();
      }
      expect((await other.list(c.userId, c.channelId)).messages).toEqual([]);
      expect(await queued(c.threadId)).toEqual([]);
    });
  }

  test("#1124 : le mauvais fil ou d'autres mots ne ferment pas la question et ne consomment pas la prise", async () => {
    const c = await conversation();
    const other = await conversation();
    const key = await question(c, { kind: "routine", id: "r1" });
    const questions = createApprovalQuestions(database, async () => undefined);
    for (const target of [other, c]) {
      const file = createFileDAttente({ database });
      await file.add(
        target.userId,
        target.channelId,
        words(target.threadId, "Le second"),
      );
      const claim = await file.claim(target.userId, target.channelId);
      if (!claim) throw new Error("Prise absente");
      await expect(
        questions.respond(
          c.userId,
          key,
          target === other ? "Le second" : "Le premier",
          {
            inConversation: true,
            queueMessageId: claim.messageId,
          },
        ),
      ).rejects.toThrow();
      expect((await questions.list(c.userId)).map((q) => q.id)).toContain(key);
      expect((await queued(target.threadId)).map((row) => row.text)).toEqual([
        "Le second",
      ]);
    }
  });

  test("#1124 : la correspondance est propre à une prise, y compris si une ancienne réponse arrive en retard", async () => {
    const c = await conversation();
    const key = await question(c, { kind: "person" });
    const questions = createApprovalQuestions(database, async () => undefined);
    const file = createFileDAttente({ database });
    await file.add(c.userId, c.channelId, words(c.threadId, "Le second"));
    const claim = await file.claim(c.userId, c.channelId);
    if (!claim) throw new Error("Prise absente");
    await questions.respond(c.userId, key, "Le second", {
      inConversation: true,
      queueMessageId: claim.messageId,
    });
    const next = await question(c, { kind: "person" });
    await expect(
      questions.respond(c.userId, next, "Le second", {
        inConversation: true,
        queueMessageId: claim.messageId,
      }),
    ).rejects.toThrow();
    await file.release(c.userId, c.channelId, claim.messageId);
    await file.add(c.userId, c.channelId, words(c.threadId, "Autre précision"));
    const { confirmation } = await file.list(c.userId, c.channelId);
    expect(confirmation).toBeDefined();
    const again = await file.claim(c.userId, c.channelId, confirmation);
    if (!again) throw new Error("Prise absente");
    await database
      .update(localThreads)
      .set({
        messages: [
          { id: `person-response:${key}`, role: "user", content: "Le second" },
        ],
      })
      .where(eq(localThreads.id, c.threadId));
    await serveur().drain.tidy();
    await file.release(c.userId, c.channelId, again.messageId);
    expect(
      (await file.list(c.userId, c.channelId)).messages.map((m) => m.text),
    ).toEqual(["Le second", "Autre précision"]);
  });

  test("#1124 : la réponse reçue par la routine survit à la perte de l'accusé sans repartir", async () => {
    const c = await conversation();
    const key = await question(c, { kind: "routine", id: "r1" });
    const file = createFileDAttente({ database });
    await file.add(c.userId, c.channelId, words(c.threadId, "Le second"));
    const claim = await file.claim(c.userId, c.channelId);
    if (!claim) throw new Error("Prise absente");
    const questions = createApprovalQuestions(database, async () => undefined);
    expect(
      await questions.respond(c.userId, key, "Le second", {
        inConversation: true,
        queueMessageId: claim.messageId,
      }),
    ).toEqual({ id: key, queued: true });
    await file.release(c.userId, c.channelId, claim.messageId);
    expect(await queued(c.threadId)).toEqual([]);
    const [response] = await database
      .select()
      .from(workItems)
      .where(
        and(eq(workItems.kind, "person.response"), eq(workItems.key, key)),
      );
    expect(response?.payload).toMatchObject({ response: "Le second" });
  });

  const replies = (key: string) =>
    database
      .select({ payload: workItems.payload })
      .from(workItems)
      .where(
        and(eq(workItems.kind, "person.response"), eq(workItems.key, key)),
      );

  test("#1144 et #1131 : une panne juste avant la réponse attend la confirmation sans compter d’essai", async () => {
    const c = await conversation();
    const key = await question(c, { kind: "routine", id: "r1" });
    const questions = createApprovalQuestions(database, async () => {});
    const answers = answersFromQueue(questions);
    let failNextRead = false;
    const { file, turns, drain } = serveur({
      ...answers,
      openQuestion: async (thread) => {
        const found = await answers.openQuestion(thread);
        failNextRead = true;
        return found;
      },
      ecart: async () => {
        if (failNextRead) {
          failNextRead = false;
          throw new Error("Lecture des droits indisponible");
        }
        return null;
      },
    });
    const row = await file.add(
      c.userId,
      c.channelId,
      words(c.threadId, "Le second"),
    );
    await endedAgo(c.threadId, 31);
    expect(await passe(drain)).toBe(1);
    expect(failNextRead).toBe(false);
    // Au retour de la lecture, le serveur reprend automatiquement un tour
    // ordinaire. Une réponse exige toujours une confirmation, même dans l'onglet.
    expect(await passe(drain)).toBe(0);
    expect(turns).toEqual([]);
    expect(await replies(key)).toEqual([]);
    expect((await questions.list(c.userId)).map((q) => q.id)).toContain(key);
    expect(await queued(c.threadId)).toMatchObject([
      {
        id: row.id,
        state: "pending",
        messageId: null,
        requiresConfirmation: true,
        serverAttempts: 0,
      },
    ]);
    expect(await file.claim(c.userId, c.channelId)).toBeNull();
    const { confirmation } = await file.list(c.userId, c.channelId);
    expect(confirmation).toBeDefined();
    const claim = await file.claim(c.userId, c.channelId, confirmation);
    expect(claim?.messages).toMatchObject([{ id: row.id, text: "Le second" }]);
  });

  for (const stop of ["resumed", "here", "history"] as const) {
    test(`#1131 : arrêt du processus avant nettoyage de la prise (${stop})`, async () => {
      const c = await conversation();
      const key = await question(
        c,
        stop === "resumed" ? { kind: "routine", id: "r1" } : { kind: "person" },
      );
      const questions = createApprovalQuestions(database, async () => {});
      const { file, turns, drain } = serveur(answersFromQueue(questions));
      await file.add(c.userId, c.channelId, words(c.threadId, "Le second"));
      await file.add(c.userId, c.channelId, words(c.threadId, "Merci"));
      await endedAgo(c.threadId, 31);
      const child = Bun.spawn(
        [
          process.execPath,
          "--no-env-file",
          `${import.meta.dir}/fixtures/file-d-attente-arret.ts`,
          stop,
          c.threadId,
        ],
        { env: { TEST_DATABASE_URL: testDatabaseUrl() }, stderr: "inherit" },
      );
      expect(await child.exited).toBe(0);
      expect(await questions.list(c.userId)).toEqual([]);
      const held = await queued(c.threadId);
      if (stop === "resumed") {
        expect(held).toEqual([]);
        expect(await replies(key)).toMatchObject([
          { payload: { response: "Le second\nMerci" } },
        ]);
      } else {
        expect(await replies(key)).toEqual([]);
        expect(held).toHaveLength(2);
        expect(held[0]?.messageId).toBeTruthy();
        expect(held[0]?.answerMessageId).toBe(held[0]?.messageId);
      }
      await database
        .update(queuedMessages)
        .set({ claimedAt: sql`now() - interval '3 minutes'` })
        .where(eq(queuedMessages.threadId, c.threadId));
      expect(await passe(drain)).toBe(0);
      expect(turns).toEqual([]);
      if (stop !== "here") {
        expect(await queued(c.threadId)).toEqual([]);
        return;
      }
      // La question a été fermée mais aucun tour n'a reçu les mots.
      const waiting = await file.list(c.userId, c.channelId);
      expect(waiting.messages.map((m) => m.text)).toEqual([
        "Le second",
        "Merci",
      ]);
      expect(waiting.confirmation).toBeDefined();
      expect(await file.claim(c.userId, c.channelId)).toBeNull();
      const next = await file.claim(
        c.userId,
        c.channelId,
        waiting.confirmation,
      );
      if (!next || !held[0]?.messageId) throw new Error("Prise absente");
      await file.release(c.userId, c.channelId, held[0].messageId);
      expect((await queued(c.threadId)).map((row) => row.messageId)).toEqual([
        next.messageId,
        next.messageId,
      ]);
    });
  }

  test("#1131 : le balayage ne rend pas une prise renouvelée pendant la restitution", async () => {
    const c = await conversation();
    const key = await question(c, { kind: "person" });
    const answers = answersFromQueue(
      createApprovalQuestions(database, async () => {}),
    );
    const { file, drain } = serveur(answers);
    await file.add(c.userId, c.channelId, words(c.threadId, "Le second"));
    const claim = await file.take(c, { server: true });
    if (!claim) throw new Error("Prise absente");
    expect(
      await answers.answer(
        c,
        { id: key, question: "Quel dossier ?" },
        "Le second",
        claim.messageId,
      ),
    ).toBe("here");
    await database
      .update(queuedMessages)
      .set({ claimedAt: sql`now() - interval '3 minutes'` })
      .where(eq(queuedMessages.messageId, claim.messageId));

    // La prolongation du premier serveur n'est pas encore visible. Le second
    // voit une prise périmée puis attend le verrou au moment de la rendre.
    let sweep: Promise<void> | undefined;
    let blocked = false;
    await database.transaction(async (tx) => {
      await tx
        .update(queuedMessages)
        .set({ claimedAt: sql`now()` })
        .where(eq(queuedMessages.messageId, claim.messageId));
      sweep = drain.tidy();
      blocked = await waitsForLock(tx);
    });
    await sweep;
    expect(blocked).toBe(true);
    expect(await queued(c.threadId)).toMatchObject([
      {
        state: "sent",
        messageId: claim.messageId,
        answerMessageId: claim.messageId,
      },
    ]);
    await database
      .update(localThreads)
      .set({
        messages: [{ id: claim.messageId, role: "user", content: "Le second" }],
      })
      .where(eq(localThreads.id, c.threadId));
    await drain.tidy();
    expect(await queued(c.threadId)).toEqual([]);
  });

  test("#1131 : une prise remplacée avant le retour de la réponse ne lance pas de tour", async () => {
    const c = await conversation();
    await question(c, { kind: "person" });
    const answers = answersFromQueue(
      createApprovalQuestions(database, async () => {}),
    );
    const other = serveur();
    let nextId: string | undefined;
    const { file, turns, drain } = serveur({
      ...answers,
      answer: async (...args) => {
        const result = await answers.answer(...args);
        await database
          .update(queuedMessages)
          .set({ claimedAt: sql`now() - interval '3 minutes'` })
          .where(eq(queuedMessages.threadId, c.threadId));
        await other.drain.tidy();
        const { confirmation } = await other.file.list(c.userId, c.channelId);
        nextId = (await other.file.claim(c.userId, c.channelId, confirmation))
          ?.messageId;
        return result;
      },
    });
    await file.add(c.userId, c.channelId, words(c.threadId, "Le second"));
    await endedAgo(c.threadId, 31);
    expect(await passe(drain)).toBe(1);
    if (!nextId) throw new Error("Nouvelle prise absente");
    expect(turns).toEqual([]);
    expect((await queued(c.threadId)).map((row) => row.messageId)).toEqual([
      nextId,
    ]);
  });

  test("#1139 : la réponse dans le fil reste à confirmer si la prise expire après l'accusé", async () => {
    const c = await conversation();
    await question(c, { kind: "person" });
    const { runTurn, started } = lancement(async () => {
      await database
        .update(queuedMessages)
        .set({ claimedAt: sql`now() - interval '3 minutes'` })
        .where(eq(queuedMessages.threadId, c.threadId));
    });
    const { drain, file } = serveur({
      ...answersFromQueue(
        createApprovalQuestions(database, async () => undefined),
      ),
      runTurn,
    });
    await file.add(c.userId, c.channelId, words(c.threadId, "Le second"));
    await endedAgo(c.threadId, 31);
    await passe(drain);
    expect(started).toEqual([]);
    expect(await passe(drain)).toBe(0);
    expect(await queued(c.threadId)).toMatchObject([
      { state: "pending", requiresConfirmation: true, serverAttempts: 0 },
    ]);
  });

  test("#1131 : accusé perdu après validation, pas de tour de secours", async () => {
    const c = await conversation();
    const key = await question(c, { kind: "routine", id: "r1" });
    const answers = answersFromQueue(
      createApprovalQuestions(database, async () => {}),
    );
    const { file, turns, drain } = serveur({
      ...answers,
      answer: async (...args) => {
        await answers.answer(...args);
        throw new Error("Accusé perdu");
      },
    });
    await file.add(c.userId, c.channelId, words(c.threadId, "Le second"));
    await endedAgo(c.threadId, 31);
    expect(await passe(drain)).toBe(1);
    expect(await passe(drain)).toBe(0);
    expect(turns).toEqual([]);
    expect(await queued(c.threadId)).toEqual([]);
    expect(await replies(key)).toMatchObject([
      { payload: { response: "Le second" } },
    ]);
  });

  for (const reason of [
    "droits",
    "réponse concurrente",
    "conflit de travail",
    "prise restituée",
  ] as const) {
    test(`#1131 : la saisie refusée reste à confirmer (${reason})`, async () => {
      const c = await conversation();
      const key = await question(c, { kind: "routine", id: "r1" });
      const other = createApprovalQuestions(database, async () => {});
      const questions = createApprovalQuestions(database, async () => {
        if (reason === "droits") throw new Error("Accès retiré");
        if (reason === "réponse concurrente")
          await other.respond(c.userId, key, "Le premier");
        if (reason === "conflit de travail")
          await database.insert(workItems).values({
            kind: "person.response",
            key,
            payload: { response: "Le premier" },
          });
        if (reason === "prise restituée") {
          await database
            .update(queuedMessages)
            .set({ claimedAt: sql`now() - interval '3 minutes'` })
            .where(eq(queuedMessages.threadId, c.threadId));
          await serveur().drain.tidy();
        }
      });
      const { file, turns, drain } = serveur(answersFromQueue(questions));
      await file.add(c.userId, c.channelId, words(c.threadId, "Le second"));
      await endedAgo(c.threadId, 31);
      expect(await passe(drain)).toBe(1);
      expect(await passe(drain)).toBe(0);
      expect(turns).toEqual([]);
      const waiting = await file.list(c.userId, c.channelId);
      expect(waiting.messages.map((m) => m.text)).toEqual(["Le second"]);
      expect(waiting.confirmation).toBeDefined();
      expect(await file.claim(c.userId, c.channelId)).toBeNull();
      expect((await questions.list(c.userId)).map((q) => q.id)).toEqual(
        reason === "réponse concurrente" ? [] : [key],
      );
      if (reason === "réponse concurrente" || reason === "conflit de travail")
        expect(await replies(key)).toMatchObject([
          { payload: { response: "Le premier" } },
        ]);
      else expect(await replies(key)).toEqual([]);
    });
  }

  test("une question du tour de la personne : close, et les messages partent comme sa réponse", async () => {
    const c = await conversation();
    const key = await question(c, { kind: "person" });
    const { runTurn, received } = lancement();
    const { drain, file } = serveur({
      ...answersFromQueue(
        createApprovalQuestions(database, async () => undefined),
      ),
      runTurn,
    });
    await file.add(c.userId, c.channelId, words(c.threadId, "Le second"));
    await endedAgo(c.threadId, 31);
    await passe(drain);
    expect(received).toEqual([
      "In response to your question: Quel dossier ?\n\nLe second",
    ]);
    const [closed] = await database
      .select({ finishedAt: workItems.finishedAt })
      .from(workItems)
      .where(eq(workItems.key, key));
    expect(closed?.finishedAt).not.toBeNull();
  });

  test("une question d'une routine : la boucle des réponses reprend son tour avec les messages", async () => {
    const c = await conversation();
    const key = await question(c, { kind: "routine", id: "routine-1" });
    const { drain, file, turns } = serveur(
      answersFromQueue(
        createApprovalQuestions(database, async () => undefined),
      ),
    );
    await file.add(c.userId, c.channelId, words(c.threadId, "Le premier"));
    await endedAgo(c.threadId, 31);
    expect(await passe(drain)).toBe(1);
    expect(turns).toEqual([]);
    const [response] = await database
      .select({ payload: workItems.payload })
      .from(workItems)
      .where(
        and(eq(workItems.kind, "person.response"), eq(workItems.key, key)),
      );
    expect(
      (response?.payload as { response?: string } | undefined)?.response,
    ).toBe("Le premier");
    expect(await queued(c.threadId)).toEqual([]);
  });
});

describe("ce qui reste d'un onglet fermé", () => {
  test("une prise dont le message est dans l'historique s'efface ; une prise jamais partie revient", async () => {
    const c = await conversation();
    const file = createFileDAttente({ database });
    await file.add(c.userId, c.channelId, words(c.threadId, "Parti"));
    const gone = await file.claim(c.userId, c.channelId);
    await database
      .update(localThreads)
      .set({
        messages: [{ id: gone?.messageId, role: "user", content: "Parti" }],
      })
      .where(eq(localThreads.id, c.threadId));
    await file.add(c.userId, c.channelId, words(c.threadId, "Jamais parti"));
    await file.claim(c.userId, c.channelId);
    await database
      .update(queuedMessages)
      .set({ claimedAt: sql`now() - interval '3 minutes'` })
      .where(eq(queuedMessages.threadId, c.threadId));

    await serveur().drain.tidy();
    expect(
      (await queued(c.threadId)).map((row) => [row.text, row.state]),
    ).toEqual([["Jamais parti", "pending"]]);
  });

  test("une prise d'un tour encore en cours reste prise", async () => {
    const c = await conversation();
    const file = createFileDAttente({ database });
    await file.add(c.userId, c.channelId, words(c.threadId, "En cours"));
    await file.claim(c.userId, c.channelId);
    await database
      .update(queuedMessages)
      .set({ claimedAt: sql`now() - interval '3 minutes'` })
      .where(eq(queuedMessages.threadId, c.threadId));
    // Le battement de l'onglet tient son tour au travail, au-delà de la durée d'une prise oubliée.
    await recordTurnState(
      database,
      c.threadId,
      true,
      "onglet:t1",
      TAB_TURN_WINDOW_MS,
    );
    await serveur().drain.tidy();
    expect((await queued(c.threadId))[0]?.state).toBe("sent");
  });

  test("onglet fermé, son run continue ici : la prise reste prise, puis s'efface quand le message est dans le fil", async () => {
    const c = await conversation();
    const file = createFileDAttente({ database });
    await file.add(c.userId, c.channelId, words(c.threadId, "Toujours là"));
    const claimed = await file.claim(c.userId, c.channelId);
    await database
      .update(queuedMessages)
      .set({ claimedAt: sql`now() - interval '3 minutes'` })
      .where(eq(queuedMessages.threadId, c.threadId));
    // Plus de battement, mais le run tourne dans ce processus.
    await serveur({
      running: (threadId) => threadId === c.threadId,
    }).drain.tidy();
    expect((await queued(c.threadId))[0]?.state).toBe("sent");
    // Fini : son message est dans la mémoire du runner, pas encore en base.
    const ended = createFileDAttente({
      database,
      inMemory: (threadId, messageId) =>
        threadId === c.threadId && messageId === claimed?.messageId,
    });
    await serveur({ file: ended }).drain.tidy();
    expect(await queued(c.threadId)).toEqual([]);
  });

  for (const state of ["sent", "read"] as const)
    test(`Escouade (#2151) : tour gardé en mémoire faute de base, la ligne d'un message « ${state} » reste jusqu'à son écriture`, async () => {
      const c = await conversation();
      const file = createFileDAttente({ database, inMemory: () => true });
      await file.add(c.userId, c.channelId, words(c.threadId, "À garder"));
      await file.claim(c.userId, c.channelId);
      await database
        .update(queuedMessages)
        .set({ state, claimedAt: sql`now() - interval '3 minutes'` })
        .where(eq(queuedMessages.threadId, c.threadId));
      await serveur({ file, enRetard: () => true }).drain.tidy();
      expect(await queued(c.threadId)).toMatchObject([{ state }]);
      await serveur({ file, enRetard: () => false }).drain.tidy();
      expect(await queued(c.threadId)).toEqual([]);
    });
});
