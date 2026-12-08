// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  MAX_QUEUED_PER_THREAD,
  TAB_TURN_WINDOW_MS,
} from "@openbot/shared/file-d-attente";
import { eq, inArray, sql } from "drizzle-orm";
import { cullStagedAttachments } from "../scripts/cull-staged-attachments";
import {
  createFileDAttente,
  MAX_SERVER_ATTEMPTS,
  QueueRefusedError,
  recordTurnState,
} from "../src/channels/file-d-attente";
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
} from "../src/db/schema";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * Escouade (#427) : ce que seule la base prouve de la file des messages écrits pendant un tour. Le
 * fil d'un autre membre, la limite tenue entre deux ajouts simultanés, la prise conditionnelle qui
 * ne part qu'une fois, ce qui s'efface et ce qui reste.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `file-d-attente-${randomUUID()}`;
const createdUsers: string[] = [];
const createdChannels: string[] = [];
const createdAgents: string[] = [];

const createdThreads: string[] = [];

afterEach(async () => {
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

async function person() {
  const id = `${prefix}-user-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@exemple.test`, name: "File" });
  createdUsers.push(id);
  return id;
}

async function bot() {
  const id = `${prefix}-bot-${randomUUID()}`;
  await database
    .insert(agents)
    .values({ id, name: "Démarches", type: "built_in", configuration: {} });
  createdAgents.push(id);
  return id;
}

/** Une conversation avec un collègue IA, et un fil par membre. */
async function conversation(members: string[], bots = 1) {
  const channelId = `${prefix}-channel-${randomUUID()}`;
  await database
    .insert(channels)
    .values({ id: channelId, name: "Test", description: "test" });
  createdChannels.push(channelId);
  for (let n = 0; n < bots; n++)
    await database
      .insert(channelAgents)
      .values({ channelId, agentId: await bot() });
  const threads: Record<string, string> = {};
  for (const userId of members) {
    const threadId = `${prefix}-thread-${randomUUID()}`;
    await database.insert(channelMemberships).values({ channelId, userId });
    await database
      .insert(channelThreads)
      .values({ userId, channelId, threadId });
    threads[userId] = threadId;
  }
  return { channelId, threads };
}

async function upload(channelId: string, userId: string, name = "note.txt") {
  const [row] = await database
    .insert(attachments)
    .values({
      channelId,
      uploadedBy: userId,
      name,
      mimeType: "text/plain",
      sizeBytes: 3,
      bytes: Buffer.from("abc"),
    })
    .returning({ id: attachments.id });
  if (!row) throw new Error("upload");
  return row.id;
}

const input = (
  threadId: string,
  text: string,
  extra: { commandIds?: string[]; attachmentIds?: string[] } = {},
) => ({
  threadId,
  text,
  commandIds: extra.commandIds ?? [],
  attachmentIds: extra.attachmentIds ?? [],
});

/** L'historique enregistré du fil, avec ces messages : un tour qui y est entré. */
async function history(threadId: string, ownerId: string, ids: string[]) {
  await database.insert(localThreads).values({
    id: threadId,
    ownerId,
    agentId: "bot",
    messages: ids.map((id) => ({ id, role: "user", content: "Parti" })),
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  createdThreads.push(threadId);
}

const rows = async (threadId: string) =>
  database
    .select()
    .from(queuedMessages)
    .where(eq(queuedMessages.threadId, threadId))
    .orderBy(queuedMessages.createdAt);

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof QueueRefusedError)
      return { status: error.status, code: error.body.code };
    throw error;
  }
  throw new Error("accepté");
}

describe("la file des messages, en base", () => {
  test("accepte un message pendant un tour du serveur, et entre deux exécutions", async () => {
    const owner = await person();
    const { channelId, threads } = await conversation([owner]);
    const threadId = threads[owner] as string;
    let running = true;
    const file = createFileDAttente({ database, running: () => running });

    // Un tour du serveur tourne (verrou en mémoire), et la base le sait.
    await recordTurnState(database, threadId, true);
    await file.add(owner, channelId, input(threadId, "Pendant le tour"));
    expect((await file.list(owner, channelId)).working).toBe(true);
    // Il ne prend rien tant que l'exécution tourne.
    expect(await file.claim(owner, channelId)).toBeNull();

    // Entre deux exécutions : plus de verrou, mais le tour n'a pas fini.
    running = false;
    expect((await file.list(owner, channelId)).working).toBe(true);
    await file.add(owner, channelId, input(threadId, "Entre deux"));
    // Ni l'onglet ni un autre réplica ne les prend avant la fin du tour.
    expect(await file.claim(owner, channelId)).toBeNull();

    await recordTurnState(database, threadId, false);
    const listed = await file.list(owner, channelId);
    expect(listed.working).toBe(false);
    expect(listed.messages.map((message) => message.text)).toEqual([
      "Pendant le tour",
      "Entre deux",
    ]);
  });

  test("un autre membre de la conversation et une autre personne sont refusés", async () => {
    const owner = await person();
    const member = await person();
    const stranger = await person();
    const { channelId, threads } = await conversation([owner, member]);
    const ownerThread = threads[owner] as string;
    const file = createFileDAttente({ database });

    // Le membre nomme le fil du propriétaire : la même réponse qu'une conversation introuvable.
    expect(
      await refusal(
        file.add(member, channelId, input(ownerThread, "Moi aussi")),
      ),
    ).toEqual({ status: 404, code: "conversation.not_found" });
    // Une personne qui n'en est pas membre ne lit ni n'écrit.
    expect(
      await refusal(file.add(stranger, channelId, input(ownerThread, "Hop"))),
    ).toEqual({ status: 404, code: "conversation.not_found" });
    expect(await refusal(file.list(stranger, channelId))).toEqual({
      status: 404,
      code: "conversation.not_found",
    });

    // Le message du propriétaire reste à lui : le membre ne le voit, ne le retire ni ne le prend.
    const mine = await file.add(owner, channelId, input(ownerThread, "À moi"));
    expect((await file.list(member, channelId)).messages).toEqual([]);
    expect(await refusal(file.remove(member, channelId, mine.id))).toEqual({
      status: 404,
      code: "queue.not_found",
    });
    expect(await file.claim(member, channelId)).toBeNull();
    expect((await file.list(owner, channelId)).messages).toHaveLength(1);
  });

  test("survit au rechargement : un autre appareil relit la même file", async () => {
    const owner = await person();
    const { channelId, threads } = await conversation([owner]);
    const threadId = threads[owner] as string;
    await createFileDAttente({ database }).add(
      owner,
      channelId,
      input(threadId, "Gardé"),
    );
    // Un autre processus, sans rien en mémoire : la file est en base.
    const elsewhere = createFileDAttente({ database });
    expect(
      (await elsewhere.list(owner, channelId)).messages.map((m) => m.text),
    ).toEqual(["Gardé"]);
  });

  test("dix messages en attente au plus par fil, même envoyés en même temps", async () => {
    const owner = await person();
    const { channelId, threads } = await conversation([owner]);
    const threadId = threads[owner] as string;
    const file = createFileDAttente({ database });
    const results = await Promise.allSettled(
      Array.from({ length: MAX_QUEUED_PER_THREAD + 3 }, (_, n) =>
        file.add(owner, channelId, input(threadId, `Message ${n}`)),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(
      MAX_QUEUED_PER_THREAD,
    );
    const refused = results.flatMap((r) =>
      r.status === "rejected" ? [r.reason] : [],
    );
    expect(refused).toHaveLength(3);
    for (const reason of refused) {
      expect(reason).toBeInstanceOf(QueueRefusedError);
      expect((reason as QueueRefusedError).body.code).toBe("queue.full");
    }
    // Une fois pris, la place se libère.
    expect(await file.claim(owner, channelId)).not.toBeNull();
    await file.add(owner, channelId, input(threadId, "Après la prise"));
  });

  test("une conversation de groupe a sa propre file", async () => {
    const owner = await person();
    const { channelId, threads } = await conversation([owner], 2);
    const file = createFileDAttente({ database });
    expect(
      await refusal(
        file.add(owner, channelId, input(threads[owner] as string, "Hop")),
      ),
    ).toEqual({ status: 400, code: "request.invalid" });
  });

  test("les pièces jointes et les compétences / sont gardées et partent avec le message", async () => {
    const owner = await person();
    const other = await person();
    const { channelId, threads } = await conversation([owner, other]);
    const threadId = threads[owner] as string;
    const file = createFileDAttente({ database });
    const note = await upload(channelId, owner, "note.txt");
    const notMine = await upload(channelId, other, "autre.txt");

    // La pièce jointe d'un autre ne se glisse pas dans la file.
    expect(
      await refusal(
        file.add(
          owner,
          channelId,
          input(threadId, "x", { attachmentIds: [notMine] }),
        ),
      ),
    ).toEqual({ status: 404, code: "attachment.not_found" });

    await file.add(
      owner,
      channelId,
      input(threadId, "Lis ceci", {
        commandIds: ["resumer"],
        attachmentIds: [note],
      }),
    );
    // Une pièce jointe déjà dans la file n'y entre pas une seconde fois.
    expect(
      await refusal(
        file.add(
          owner,
          channelId,
          input(threadId, "", { attachmentIds: [note] }),
        ),
      ),
    ).toEqual({ status: 404, code: "attachment.not_found" });

    const listed = await file.list(owner, channelId);
    expect(listed.messages[0]?.commandIds).toEqual(["resumer"]);
    expect(listed.messages[0]?.attachments).toEqual([
      { id: note, name: "note.txt", mimeType: "text/plain", sizeBytes: 3 },
    ]);
    const claimed = await file.claim(owner, channelId);
    expect(claimed?.messages[0]?.commandIds).toEqual(["resumer"]);
    expect(claimed?.messages[0]?.attachments.map((a) => a.id)).toEqual([note]);
  });

  test("Retirer le retire tant qu'il attend, avec ses pièces jointes ; plus après la prise", async () => {
    const owner = await person();
    const { channelId, threads } = await conversation([owner]);
    const threadId = threads[owner] as string;
    const file = createFileDAttente({ database });
    const note = await upload(channelId, owner);
    const withFile = await file.add(
      owner,
      channelId,
      input(threadId, "Avec une pièce", { attachmentIds: [note] }),
    );
    await file.remove(owner, channelId, withFile.id);
    expect((await file.list(owner, channelId)).messages).toEqual([]);
    expect(
      await database
        .select({ id: attachments.id })
        .from(attachments)
        .where(eq(attachments.id, note)),
    ).toEqual([]);

    const taken = await file.add(owner, channelId, input(threadId, "Parti"));
    await file.claim(owner, channelId);
    expect(await refusal(file.remove(owner, channelId, taken.id))).toEqual({
      status: 409,
      code: "queue.already_sent",
    });
  });

  test("les messages non remis partent en un seul tour, une seule fois, même avec deux onglets", async () => {
    const owner = await person();
    const { channelId, threads } = await conversation([owner]);
    const threadId = threads[owner] as string;
    const file = createFileDAttente({ database });
    for (const text of ["Un", "Deux", "Trois"])
      await file.add(owner, channelId, input(threadId, text));

    const [first, second] = await Promise.all([
      file.claim(owner, channelId),
      file.claim(owner, channelId),
    ]);
    const claims = [first, second].filter((claim) => claim !== null);
    expect(claims).toHaveLength(1);
    // Dans l'ordre d'arrivée, sous un seul identifiant de message.
    expect(claims[0]?.messages.map((message) => message.text)).toEqual([
      "Un",
      "Deux",
      "Trois",
    ]);
    expect(await file.claim(owner, channelId)).toBeNull();
  });

  test("un tour qui échoue les rend à la file, à leur place ; un message arrivé entre-temps les suit", async () => {
    const owner = await person();
    const { channelId, threads } = await conversation([owner]);
    const threadId = threads[owner] as string;
    const file = createFileDAttente({ database });
    await file.add(owner, channelId, input(threadId, "Premier"));
    await file.add(owner, channelId, input(threadId, "Deuxième"));
    const claimed = await file.claim(owner, channelId);
    await file.add(owner, channelId, input(threadId, "Arrivé pendant le tour"));
    await file.release(owner, channelId, claimed?.messageId as string);

    // Rendus par l'onglet, ils attendent la personne : le serveur ne les reprend pas.
    expect(
      (await rows(threadId)).map((row) => [row.text, row.serverAttempts]),
    ).toEqual([
      ["Premier", MAX_SERVER_ATTEMPTS],
      ["Deuxième", MAX_SERVER_ATTEMPTS],
      ["Arrivé pendant le tour", 0],
    ]);
    expect(
      await file.take({ channelId, threadId, userId: owner }, { server: true }),
    ).toBeNull();
    // La personne, elle, les reprend tous, dans l'ordre.
    const again = await file.claim(owner, channelId);
    expect(again?.messages.map((message) => message.text)).toEqual([
      "Premier",
      "Deuxième",
      "Arrivé pendant le tour",
    ]);
  });

  test("un envoi raté dont le message est entré dans le fil : la prise s'efface, rien ne repart", async () => {
    const owner = await person();
    const { channelId, threads } = await conversation([owner]);
    const threadId = threads[owner] as string;
    const file = createFileDAttente({ database });
    await file.add(owner, channelId, input(threadId, "Parti, puis raté"));
    const claimed = await file.claim(owner, channelId);
    // Le run a commencé, puis a échoué : le message est dans l'historique.
    await history(threadId, owner, [claimed?.messageId as string]);
    await file.release(owner, channelId, claimed?.messageId as string);
    expect(await rows(threadId)).toEqual([]);
  });

  test("le battement garde au travail le tour d'un onglet, et ne remet pas au travail un tour fini", async () => {
    const owner = await person();
    const { channelId, threads } = await conversation([owner]);
    const threadId = threads[owner] as string;
    const file = createFileDAttente({ database });
    const workingFor = async () => {
      const [row] = await database
        .select({
          longer: sql<boolean>`${channelThreads.workingUntil} > now() + interval '1 minute'`,
          until: channelThreads.workingUntil,
        })
        .from(channelThreads)
        .where(eq(channelThreads.threadId, threadId));
      return row;
    };
    await recordTurnState(database, threadId, true, TAB_TURN_WINDOW_MS);
    // Le dernier battement est presque passé.
    await database
      .update(channelThreads)
      .set({ workingUntil: sql`now() + interval '5 seconds'` })
      .where(eq(channelThreads.threadId, threadId));
    expect((await workingFor())?.longer).toBe(false);
    await file.alive(owner, channelId);
    expect((await workingFor())?.longer).toBe(true);
    // « A fini » est arrivé ; un battement en route ne remet pas le fil au travail.
    await recordTurnState(database, threadId, false);
    await file.alive(owner, channelId);
    expect((await workingFor())?.until).toBeNull();
    expect((await file.list(owner, channelId)).working).toBe(false);
  });

  test("un onglet fermé en plein tour ne retient la file que le temps de sa fenêtre", async () => {
    const owner = await person();
    const { channelId, threads } = await conversation([owner]);
    const threadId = threads[owner] as string;
    const file = createFileDAttente({ database });
    await recordTurnState(database, threadId, true, TAB_TURN_WINDOW_MS);
    await file.add(owner, channelId, input(threadId, "Écrit pendant le tour"));
    expect((await file.list(owner, channelId)).working).toBe(true);
    expect(await file.claim(owner, channelId)).toBeNull();
    // Plus de battement depuis la fenêtre : l'onglet a disparu sans dire « a fini ».
    await database
      .update(channelThreads)
      .set({ workingUntil: sql`now() - interval '1 second'` })
      .where(eq(channelThreads.threadId, threadId));
    expect((await file.list(owner, channelId)).working).toBe(false);
    // L'onglet rechargé les prend.
    expect(
      (await file.claim(owner, channelId))?.messages.map(
        (message) => message.text,
      ),
    ).toEqual(["Écrit pendant le tour"]);
  });

  test("les pièces jointes d'un message en attente survivent au nettoyage des pièces jointes jamais envoyées", async () => {
    const owner = await person();
    const { channelId, threads } = await conversation([owner]);
    const threadId = threads[owner] as string;
    const kept = await upload(channelId, owner, "gardee.txt");
    const forgotten = await upload(channelId, owner, "oubliee.txt");
    await createFileDAttente({ database }).add(
      owner,
      channelId,
      input(threadId, "Avec un fichier", { attachmentIds: [kept] }),
    );
    await database
      .update(attachments)
      .set({ createdAt: sql`now() - interval '2 days'` })
      .where(inArray(attachments.id, [kept, forgotten]));
    await cullStagedAttachments(database, { olderThanHours: 24 });
    const left = await database
      .select({ id: attachments.id })
      .from(attachments)
      .where(inArray(attachments.id, [kept, forgotten]));
    expect(left.map((row) => row.id)).toEqual([kept]);
  });

  test("une ligne s'efface quand son texte est dans l'historique", async () => {
    const owner = await person();
    const { channelId, threads } = await conversation([owner]);
    const threadId = threads[owner] as string;
    const file = createFileDAttente({ database });
    await file.add(
      owner,
      channelId,
      input(threadId, "Bientôt dans l'historique"),
    );
    const claimed = await file.claim(owner, channelId);
    await file.settle(owner, channelId, claimed?.messageId as string);
    expect(
      await database
        .select({ id: queuedMessages.id })
        .from(queuedMessages)
        .where(eq(queuedMessages.threadId, threadId)),
    ).toEqual([]);
  });

  test("elle suit la conversation : supprimée avec elle", async () => {
    const owner = await person();
    const { channelId, threads } = await conversation([owner]);
    const threadId = threads[owner] as string;
    await createFileDAttente({ database }).add(
      owner,
      channelId,
      input(threadId, "Oublié avec elle"),
    );
    await database.delete(channels).where(eq(channels.id, channelId));
    expect(
      await database
        .select({ id: queuedMessages.id })
        .from(queuedMessages)
        .where(eq(queuedMessages.threadId, threadId)),
    ).toEqual([]);
  });
});
