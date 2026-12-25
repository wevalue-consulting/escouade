// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type ClaimWire,
  MAX_QUEUED_PER_THREAD,
  TAB_TURN_WINDOW_MS,
} from "@openbot/shared/file-d-attente";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { cullStagedAttachments } from "../scripts/cull-staged-attachments";
import { createApprovalQuestions } from "../src/approvals/questions";
import { createApprovalRoutes } from "../src/approvals/routes";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import type { AppVariables } from "../src/auth/guards";
import {
  AlreadyGoneError,
  createFileDAttente,
  createFileDAttenteRoutes,
  MAX_SERVER_ATTEMPTS,
  QUEUE_RECEIVED_KIND,
  QueueRefusedError,
  RECEIVED_KEPT_MS,
  recordTurnState,
} from "../src/channels/file-d-attente";
import { createFileServeur } from "../src/channels/file-d-attente-serveur";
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
import { workItems } from "../src/db/schema/work";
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

/**
 * Les échéances des tours de ce fil, déplacées à `seconds` secondes d'ici (dans le passé si
 * négatif) : comme si leurs derniers signes dataient d'autant.
 */
async function deadlinesIn(threadId: string, seconds: number) {
  await database
    .update(channelThreads)
    .set({
      workingTurns: sql`(select coalesce(jsonb_object_agg(tour.key, to_jsonb(now() + make_interval(secs => ${seconds}))), '{}'::jsonb) from jsonb_each(${channelThreads.workingTurns}) as tour)`,
      workingUntil: sql`case when ${channelThreads.workingUntil} is null then null else now() + make_interval(secs => ${seconds}) end`,
    })
    .where(eq(channelThreads.threadId, threadId));
}

/** Ce que la base garde de l'état « travaille » du fil. */
async function turnsOf(threadId: string) {
  const [row] = await database
    .select({
      turns: channelThreads.workingTurns,
      until: channelThreads.workingUntil,
      longer: sql<boolean>`${channelThreads.workingUntil} > now() + interval '1 minute'`,
      beyondTab: sql<boolean>`${channelThreads.workingUntil} > now() + make_interval(secs => ${TAB_TURN_WINDOW_MS / 1000})`,
    })
    .from(channelThreads)
    .where(eq(channelThreads.threadId, threadId));
  return row;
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
    .orderBy(queuedMessages.arrival);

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
    await recordTurnState(database, threadId, true, "routine:r1");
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

    await recordTurnState(database, threadId, false, "routine:r1");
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

  // #2116 : la page remet un message écrit hors ligne tant qu'elle n'a pas la réponse du serveur.
  describe("le même message remis deux fois", () => {
    afterEach(async () => {
      await database
        .delete(workItems)
        .where(
          and(
            eq(workItems.kind, QUEUE_RECEIVED_KIND),
            like(workItems.key, `${prefix}%`),
          ),
        );
    });
    const setup = async () => {
      const owner = await person();
      const { channelId, threads } = await conversation([owner]);
      const threadId = threads[owner] as string;
      const file = createFileDAttente({ database });
      const id = randomUUID();
      const add = (text = "Hors ligne", as: string = id) =>
        file.add(owner, channelId, { ...input(threadId, text), id: as });
      return { owner, channelId, threadId, file, id, add };
    };

    test("une seule ligne, sous l'identifiant de la page, même en même temps", async () => {
      const { threadId, id, add } = await setup();
      const answers = await Promise.all([add(), add(), add()]);
      expect(answers.map((message) => message.id)).toEqual([id, id, id]);
      expect((await rows(threadId)).map((row) => row.id)).toEqual([id]);
    });

    test("parti au collègue IA, puis sa ligne effacée : il ne revient pas", async () => {
      const { owner, channelId, threadId, file, add } = await setup();
      await add();
      const claimed = await file.claim(owner, channelId);
      expect((await add()).state).toBe("sent");
      await file.settle(owner, channelId, claimed?.messageId ?? "");
      await expect(add()).rejects.toBeInstanceOf(AlreadyGoneError);
      expect(await rows(threadId)).toHaveLength(0);
    });

    test("retiré d'un autre appareil : il ne revient pas", async () => {
      const { owner, channelId, threadId, file, id, add } = await setup();
      await add();
      await file.remove(owner, channelId, id);
      await expect(add()).rejects.toBeInstanceOf(AlreadyGoneError);
      expect(await rows(threadId)).toHaveLength(0);
    });

    test("un retrait se redemande, et une remise en retard ne le défait pas", async () => {
      const { owner, channelId, threadId, file, id, add } = await setup();
      const remove = () => file.remove(owner, channelId, id);
      // Jamais arrivé : dit une fois, puis tenu.
      expect((await refusal(remove())).code).toBe("queue.not_found");
      await expect(add()).rejects.toBeInstanceOf(AlreadyGoneError);
      await remove();
      expect(await rows(threadId)).toHaveLength(0);

      // Arrivé, retiré, et la réponse du retrait perdue : la seconde demande répond pareil.
      const second = randomUUID();
      await add("Second", second);
      await file.remove(owner, channelId, second);
      await file.remove(owner, channelId, second);

      // Au même instant : jamais une ligne qui reste.
      for (let n = 0; n < 5; n++) {
        const both = randomUUID();
        await Promise.allSettled([
          add("Ensemble", both),
          file.remove(owner, channelId, both),
        ]);
        expect(await rows(threadId)).toHaveLength(0);
      }
    });

    test("retirer un message parti, sa ligne effacée : le serveur dit qu'il est parti", async () => {
      const { owner, channelId, file, id, add } = await setup();
      await add();
      const claimed = await file.claim(owner, channelId);
      await file.settle(owner, channelId, claimed?.messageId ?? "");
      expect(await refusal(file.remove(owner, channelId, id))).toEqual({
        status: 409,
        code: "queue.already_sent",
      });
    });

    test("refusé par une file pleine, il peut revenir ; déjà dedans, il n'est pas refusé", async () => {
      const { owner, channelId, threadId, file, id, add } = await setup();
      const first = await add("Premier", randomUUID());
      for (let n = 1; n < MAX_QUEUED_PER_THREAD; n++)
        await file.add(owner, channelId, input(threadId, `Autre ${n}`));
      expect((await refusal(add())).code).toBe("queue.full");
      expect((await add("Premier", first.id)).id).toBe(first.id);
      await file.remove(owner, channelId, first.id);
      expect((await add()).id).toBe(id);
    });

    test("l'identifiant d'un message d'une autre personne est refusé, sans rien en dire", async () => {
      const { id, add } = await setup();
      await add();
      const other = await setup();
      expect((await refusal(other.add("Autre", id))).status).toBe(400);
      expect(await rows(other.threadId)).toHaveLength(0);
    });

    test("l'identifiant est gardé sans les mots, puis oublié", async () => {
      const { threadId, file, id, add } = await setup();
      await add();
      const kept = () =>
        database
          .select()
          .from(workItems)
          .where(eq(workItems.key, `${threadId}:${id}`));
      const [row] = await kept();
      expect(JSON.stringify(row)).not.toContain("Hors ligne");
      const { tidy } = createFileServeur({
        database,
        file,
      } as unknown as Parameters<typeof createFileServeur>[0]);
      const age = (ms: number) =>
        database
          .update(workItems)
          .set({
            finishedAt: sql`now() - make_interval(secs => ${ms / 1000})`,
          })
          .where(eq(workItems.key, `${threadId}:${id}`));
      await age(RECEIVED_KEPT_MS - 60_000);
      await tidy();
      expect(await kept()).toHaveLength(1);
      await age(RECEIVED_KEPT_MS + 60_000);
      await tidy();
      expect(await kept()).toHaveLength(0);
    });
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

  test("l'ordre d'arrivée tient dans une même milliseconde, quels que soient les identifiants", async () => {
    const owner = await person();
    const { channelId, threads } = await conversation([owner]);
    const threadId = threads[owner] as string;
    const file = createFileDAttente({ database });
    await file.add(owner, channelId, input(threadId, "Premier"));
    await file.add(owner, channelId, input(threadId, "Second"));
    // Écrits dans la même milliseconde, à 100 et 900 microsecondes, le second sous le plus petit
    // identifiant : relue à la milliseconde, l'heure les départageait par l'identifiant.
    const within = async (text: string, micros: number, id: string) =>
      database
        .update(queuedMessages)
        .set({
          id,
          createdAt: sql`date_trunc('milliseconds', now()) + make_interval(secs => ${micros / 1_000_000})`,
        })
        .where(
          and(
            eq(queuedMessages.threadId, threadId),
            eq(queuedMessages.text, text),
          ),
        );
    await within("Premier", 100, `ffffffff${randomUUID().slice(8)}`);
    await within("Second", 900, `00000000${randomUUID().slice(8)}`);
    const texts = (messages: readonly { text: string }[] | undefined) =>
      messages?.map((message) => message.text);
    expect(texts((await file.list(owner, channelId)).messages)).toEqual([
      "Premier",
      "Second",
    ]);
    expect(texts((await file.claim(owner, channelId))?.messages)).toEqual([
      "Premier",
      "Second",
    ]);
  });

  test("une prise ne compte pas ce qu'une autre a déjà pris : le message suivant part seul", async () => {
    const owner = await person();
    const { channelId, threads } = await conversation([owner]);
    const threadId = threads[owner] as string;
    const file = createFileDAttente({ database });
    for (let n = 1; n <= MAX_QUEUED_PER_THREAD; n++)
      await file.add(owner, channelId, input(threadId, `Pris ${n}`));
    expect((await file.claim(owner, channelId))?.messages).toHaveLength(
      MAX_QUEUED_PER_THREAD,
    );
    await file.add(owner, channelId, input(threadId, "Après"));
    expect(
      (await file.claim(owner, channelId))?.messages.map(
        (message) => message.text,
      ),
    ).toEqual(["Après"]);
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

  for (const reason of ["restitution", "expiration"] as const) {
    test(`#1113 : une réponse interrompue attend une confirmation après ${reason}, même dans un autre onglet`, async () => {
      const owner = await person();
      const { channelId, threads } = await conversation([owner]);
      const threadId = threads[owner] as string;
      const thread = { channelId, threadId, userId: owner };
      const file = createFileDAttente({ database });
      const asOwner: MiddlewareHandler<{ Variables: AppVariables }> = async (
        context,
        next,
      ) => {
        context.set("actor", {
          id: owner,
          email: `${owner}@exemple.test`,
          role: "user",
        });
        await next();
      };
      const approvals = createApprovalRoutes(
        createApprovalService(
          createApprovalStore(database),
          createApprovalQuestions(database, async () => undefined),
        ),
        asOwner,
      );
      const queue = createFileDAttenteRoutes(file, asOwner);
      const id = randomUUID();
      const post = (body: unknown) => ({
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const respond = (queueMessageId: string) =>
        approvals.request(
          `/questions/${id}/respond`,
          post({ response: "Mardi", inConversation: true, queueMessageId }),
        );
      const claimFromTab = async (confirmation?: string) => {
        const response = await queue.request(
          `/${channelId}/queue/claim`,
          post({ confirmation }),
        );
        expect(response.status).toBe(200);
        return ((await response.json()) as { claimed: ClaimWire | null })
          .claimed;
      };
      await database.insert(workItems).values({
        kind: "person.question",
        key: id,
        payload: {
          actorId: owner,
          botId: createdAgents.at(-1),
          threadId,
          channelId,
          runId: randomUUID(),
          mode: "completed_question",
          question: "Quel jour ?",
        },
      });
      try {
        const first = await file.add(
          owner,
          channelId,
          input(threadId, "Mardi"),
        );
        const claim = await file.claim(owner, channelId);
        if (!claim) throw new Error("Prise absente");
        // Une prise périmée ne doit pas refermer la question sans retenir la réponse.
        expect((await respond(randomUUID())).status).toBe(400);
        expect(await (await respond(claim.messageId)).json()).toEqual({
          id,
          continueHere: true,
        });
        if (reason === "restitution")
          await file.release(owner, channelId, claim.messageId);
        else await file.afterFailure(thread, claim.messageId, "same");
        expect((await rows(threadId))[0]?.serverAttempts).toBe(
          reason === "restitution" ? MAX_SERVER_ATTEMPTS : 0,
        );
        const waiting = await file.list(owner, channelId);
        expect(waiting.messages.map((m) => m.text)).toEqual(["Mardi"]);
        expect(waiting.confirmation).toBeDefined();
        expect(await claimFromTab()).toBeNull();
        expect(await file.take(thread, { server: true })).toBeNull();
        const between = file.remiseEntreDeuxPas(owner);
        expect(await between.aRemettre(threadId)).toEqual([]);
        expect(await between.prendre(threadId, [first.id])).toEqual([]);
        await file.add(owner, channelId, input(threadId, "matin"));
        expect(await claimFromTab(waiting.confirmation)).toBeNull();
        const { confirmation } = await file.list(owner, channelId);
        const confirm = () => claimFromTab(confirmation);
        const taken = (await Promise.all([confirm(), confirm()])).filter(
          Boolean,
        );
        expect(taken).toHaveLength(1);
        expect(taken[0]?.messages.map((m) => m.text)).toEqual([
          "Mardi",
          "matin",
        ]);
        await file.settle(owner, channelId, taken[0]?.messageId as string);
        expect(await rows(threadId)).toEqual([]);
      } finally {
        await database.delete(workItems).where(eq(workItems.key, id));
      }
    });
  }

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

  test("le battement garde au travail le tour d'un onglet, et le rétablit s'il a disparu", async () => {
    const owner = await person();
    const { channelId, threads } = await conversation([owner]);
    const threadId = threads[owner] as string;
    const file = createFileDAttente({ database });
    await recordTurnState(
      database,
      threadId,
      true,
      "onglet:t1",
      TAB_TURN_WINDOW_MS,
    );
    // Le dernier battement est presque passé.
    await deadlinesIn(threadId, 5);
    expect((await turnsOf(threadId))?.longer).toBe(false);
    await file.alive(owner, channelId, "onglet:t1");
    expect((await turnsOf(threadId))?.longer).toBe(true);
    // Son échéance a disparu, quoi qu'il lui soit arrivé : le battement suivant la rétablit.
    await database
      .update(channelThreads)
      .set({ workingTurns: {}, workingUntil: null })
      .where(eq(channelThreads.threadId, threadId));
    expect((await file.list(owner, channelId)).working).toBe(false);
    await file.alive(owner, channelId, "onglet:t1");
    expect((await file.list(owner, channelId)).working).toBe(true);
    // « A fini » de ce tour : il ne reste rien.
    await recordTurnState(database, threadId, false, "onglet:t1");
    expect(await turnsOf(threadId)).toMatchObject({ turns: {}, until: null });
    expect((await file.list(owner, channelId)).working).toBe(false);
  });

  test("un tour refusé par le verrou pendant le tour d'un onglet ne libère pas la file", async () => {
    const owner = await person();
    const { channelId, threads } = await conversation([owner]);
    const threadId = threads[owner] as string;
    const file = createFileDAttente({ database });
    await recordTurnState(
      database,
      threadId,
      true,
      "onglet:t1",
      TAB_TURN_WINDOW_MS,
    );
    await file.add(owner, channelId, input(threadId, "Pendant le tour"));
    // Une livraison, puis une tâche programmée, arrivent sur le fil : le verrou les refuse, et
    // chacune dit « a fini » en partant, comme le font leurs `finally`.
    for (const refused of ["livraison:r1", "routine:r2"]) {
      await recordTurnState(database, threadId, true, refused);
      await recordTurnState(database, threadId, false, refused);
    }
    expect((await file.list(owner, channelId)).working).toBe(true);
    expect(await file.claim(owner, channelId)).toBeNull();
    expect(Object.keys((await turnsOf(threadId))?.turns ?? {})).toEqual([
      "onglet:t1",
    ]);
    // Le tour de l'onglet finit : la file part.
    await recordTurnState(database, threadId, false, "onglet:t1");
    expect(
      (await file.claim(owner, channelId))?.messages.map(
        (message) => message.text,
      ),
    ).toEqual(["Pendant le tour"]);
  });

  test("« a fini » d'un onglet pendant un tour du serveur ne libère pas la file", async () => {
    const owner = await person();
    const { channelId, threads } = await conversation([owner]);
    const threadId = threads[owner] as string;
    const file = createFileDAttente({ database });
    await recordTurnState(database, threadId, true, "file:m1");
    await file.add(owner, channelId, input(threadId, "Pendant la tâche"));
    // Le tour de l'onglet, refusé par le verrou du tour du serveur, commence puis finit.
    await recordTurnState(
      database,
      threadId,
      true,
      "onglet:t1",
      TAB_TURN_WINDOW_MS,
    );
    await recordTurnState(database, threadId, false, "onglet:t1");
    expect((await file.list(owner, channelId)).working).toBe(true);
    expect(await file.claim(owner, channelId)).toBeNull();
    // L'échéance qui reste est celle du tour du serveur, pas la fenêtre de l'onglet.
    expect((await turnsOf(threadId))?.beyondTab).toBe(true);
  });

  test("une prise rendue ne fait pas dépasser un message : dix messages et huit pièces jointes, le reste au tour suivant", async () => {
    const owner = await person();
    const { channelId, threads } = await conversation([owner]);
    const threadId = threads[owner] as string;
    const file = createFileDAttente({ database });
    const texts = (claimed: { messages: { text: string }[] } | null) =>
      claimed?.messages.map((message) => message.text);
    // Dix messages pris, dix de plus écrits pendant leur tour, puis le tour échoue.
    for (let n = 1; n <= MAX_QUEUED_PER_THREAD; n++)
      await file.add(owner, channelId, input(threadId, `Avant ${n}`));
    const first = await file.claim(owner, channelId);
    for (let n = 1; n <= MAX_QUEUED_PER_THREAD; n++)
      await file.add(owner, channelId, input(threadId, `Pendant ${n}`));
    await file.release(owner, channelId, first?.messageId as string);
    const again = await file.claim(owner, channelId);
    expect(texts(again)).toEqual(texts(first));
    await file.settle(owner, channelId, again?.messageId as string);
    expect(texts(await file.claim(owner, channelId))).toEqual(
      Array.from(
        { length: MAX_QUEUED_PER_THREAD },
        (_, n) => `Pendant ${n + 1}`,
      ),
    );

    // Huit pièces jointes prises, huit de plus pendant le tour : un message n'en porte que huit.
    const other = await conversation([owner]);
    const otherThread = other.threads[owner] as string;
    const four = async () =>
      Promise.all(
        Array.from({ length: 4 }, (_, n) =>
          upload(other.channelId, owner, `piece-${n}.txt`),
        ),
      );
    await file.add(
      owner,
      other.channelId,
      input(otherThread, "A", { attachmentIds: await four() }),
    );
    await file.add(
      owner,
      other.channelId,
      input(otherThread, "B", { attachmentIds: await four() }),
    );
    const carried = await file.claim(owner, other.channelId);
    await file.add(
      owner,
      other.channelId,
      input(otherThread, "C", { attachmentIds: await four() }),
    );
    await file.add(
      owner,
      other.channelId,
      input(otherThread, "D", { attachmentIds: await four() }),
    );
    await file.release(owner, other.channelId, carried?.messageId as string);
    const joined = await file.claim(owner, other.channelId);
    expect(texts(joined)).toEqual(["A", "B"]);
    expect(
      joined?.messages.flatMap((message) => message.attachments),
    ).toHaveLength(8);
    await file.settle(owner, other.channelId, joined?.messageId as string);
    expect(texts(await file.claim(owner, other.channelId))).toEqual(["C", "D"]);
  });

  test("un onglet fermé en plein tour ne retient la file que le temps de sa fenêtre", async () => {
    const owner = await person();
    const { channelId, threads } = await conversation([owner]);
    const threadId = threads[owner] as string;
    const file = createFileDAttente({ database });
    await recordTurnState(
      database,
      threadId,
      true,
      "onglet:t1",
      TAB_TURN_WINDOW_MS,
    );
    await file.add(owner, channelId, input(threadId, "Écrit pendant le tour"));
    expect((await file.list(owner, channelId)).working).toBe(true);
    expect(await file.claim(owner, channelId)).toBeNull();
    // Plus de battement depuis la fenêtre : l'onglet a disparu sans dire « a fini ».
    await deadlinesIn(threadId, -1);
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
