// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, like, sql } from "drizzle-orm";
import { createApprovalQuestions } from "../src/approvals/questions";
import { createFileDAttente } from "../src/channels/file-d-attente";
import {
  answersFromQueue,
  channelBotOf,
  createFileServeur,
  type FileServeurDeps,
  MAX_SERVER_ATTEMPTS,
  type QueueTurn,
} from "../src/channels/file-d-attente-serveur";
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
  users,
  workItems,
} from "../src/db/schema";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * Escouade (#427) : le serveur prend les messages que personne n'a pris, 30 secondes après la fin du
 * tour, une seule fois même à deux balayages ; il les rend quand le tour échoue ; ils répondent à la
 * question sur laquelle le tour a fini ; et ce qui reste d'un onglet fermé s'efface ou revient.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `file-serveur-${randomUUID()}`;
const createdUsers: string[] = [];
const createdChannels: string[] = [];
const createdAgents: string[] = [];
const createdThreads: string[] = [];

afterEach(async () => {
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
      turnStartedAt: null,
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
    log: () => undefined,
    ...overrides,
  });
  return { drain, file, turns };
}

const queued = async (threadId: string) =>
  database
    .select()
    .from(queuedMessages)
    .where(eq(queuedMessages.threadId, threadId))
    .orderBy(queuedMessages.createdAt);

const words = (threadId: string, text: string) => ({
  threadId,
  text,
  commandIds: [],
  attachmentIds: [],
});

describe("le serveur prend ce que personne n'a pris", () => {
  test("30 secondes après la fin du tour, pas avant, en un seul tour, et la ligne s'efface", async () => {
    const c = await conversation();
    const { drain, file, turns } = serveur();
    await file.add(c.userId, c.channelId, words(c.threadId, "Premier"));
    await file.add(c.userId, c.channelId, words(c.threadId, "Second"));

    await endedAgo(c.threadId, 10);
    expect(await drain.pass()).toBe(0);
    expect(turns).toEqual([]);

    await endedAgo(c.threadId, 31);
    expect(await drain.pass()).toBe(1);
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
    expect(await busyHere.drain.pass()).toBe(0);
    // Un tour a commencé et n'a pas fini, sur un autre réplica ou entre deux exécutions.
    await database
      .update(channelThreads)
      .set({ turnStartedAt: sql`now()` })
      .where(eq(channelThreads.threadId, c.threadId));
    const elsewhere = serveur();
    expect(await elsewhere.drain.pass()).toBe(0);
    expect(elsewhere.turns).toEqual([]);
  });

  test("deux balayages en même temps : un seul tour", async () => {
    const c = await conversation();
    const first = serveur();
    const second = serveur();
    await first.file.add(c.userId, c.channelId, words(c.threadId, "Une fois"));
    await endedAgo(c.threadId, 31);
    await Promise.all([first.drain.pass(), second.drain.pass()]);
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
    await drain.pass();
    const back = await queued(c.threadId);
    expect(
      back.map((row) => [row.text, row.state, row.serverAttempts]),
    ).toEqual([
      ["Un", "pending", 1],
      ["Deux", "pending", 1],
    ]);
    for (let n = 1; n < MAX_SERVER_ATTEMPTS + 2; n++) await drain.pass();
    expect((await queued(c.threadId)).map((row) => row.serverAttempts)).toEqual(
      [MAX_SERVER_ATTEMPTS, MAX_SERVER_ATTEMPTS],
    );
    // Toujours affichés, et la personne les prend elle-même.
    expect((await file.list(c.userId, c.channelId)).messages).toHaveLength(2);
    expect(await file.claim(c.userId, c.channelId)).not.toBeNull();
  });

  test("un tour refusé parce qu'un autre tourne ne compte pas comme un essai", async () => {
    const c = await conversation();
    const busy = new Error("La conversation est déjà en cours.");
    busy.name = "ThreadBusyError";
    const { drain, file } = serveur({
      runTurn: async () => {
        throw busy;
      },
    });
    await file.add(c.userId, c.channelId, words(c.threadId, "Plus tard"));
    await endedAgo(c.threadId, 31);
    await drain.pass();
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
    const { drain, file, turns } = serveur({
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
    await endedAgo(c.threadId, 31);
    await drain.pass();
    expect(turns[0]?.content).toEqual([
      { type: "text", text: "/resumer Lis ceci" },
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
    await drain.pass();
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

  test("une question du tour de la personne : close, et les messages partent comme sa réponse", async () => {
    const c = await conversation();
    const key = await question(c, { kind: "person" });
    const { drain, file, turns } = serveur(
      answersFromQueue(
        createApprovalQuestions(database, async () => undefined),
      ),
    );
    await file.add(c.userId, c.channelId, words(c.threadId, "Le second"));
    await endedAgo(c.threadId, 31);
    await drain.pass();
    expect(turns).toHaveLength(1);
    expect(turns[0]?.content).toBe(
      "In response to your question: Quel dossier ?\n\nLe second",
    );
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
    expect(await drain.pass()).toBe(1);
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
    await database
      .update(channelThreads)
      .set({ turnStartedAt: sql`now()` })
      .where(eq(channelThreads.threadId, c.threadId));
    await serveur().drain.tidy();
    expect((await queued(c.threadId))[0]?.state).toBe("sent");
  });
});
