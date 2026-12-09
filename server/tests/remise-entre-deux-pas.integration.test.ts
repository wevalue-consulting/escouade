// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { Message } from "@ag-ui/client";
import type { BuiltInAgentConfiguration } from "@copilotkit/runtime/v2";
import { QUEUED_MESSAGE_NOTICE } from "@openbot/shared/run-notices";
import { BuiltInAgentWithSaneHistory } from "@openbot/toolkit/copilotkit/agents";
import { parametersFor } from "@openbot/toolkit/granted-tool";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { lastValueFrom, toArray } from "rxjs";
import {
  CHANNEL_ACTIVITY_TOPIC,
  type ChannelActivityEvent,
} from "../src/channels/events";
import {
  createFileDAttente,
  MAX_SERVER_ATTEMPTS,
  QueueRefusedError,
  recordTurnState,
} from "../src/channels/file-d-attente";
import {
  channelBotOf,
  createFileServeur,
  type FileServeurDeps,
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
} from "../src/db/schema";
import { PostgresAgentRunner } from "../src/runtime/postgres-agent-runner";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * Escouade (#428, spec 14 §2) : ce que seule la base prouve de la remise entre deux pas. La file ne
 * rend que les messages de la personne, dans son fil, dans l'ordre, jusqu'au premier qui attend la
 * fin du tour ; « lu » ne se retire ni ne se prend ; rendu, il reprend sa place ; une fois le tour
 * fini, la ligne s'efface si le message est dans l'historique, et revient sinon. Et, par le vrai
 * runner, le message entre dans l'historique enregistré, à sa place.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `remise-${randomUUID()}`;
const createdUsers: string[] = [];
const createdChannels: string[] = [];
const createdAgents: string[] = [];
const createdThreads: string[] = [];
const runners: PostgresAgentRunner[] = [];

afterEach(async () => {
  for (const runner of runners.splice(0)) runner.dispose();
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
    .values({ id, email: `${id}@exemple.test`, name: "Remise" });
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
async function conversation(members: string[]) {
  const channelId = `${prefix}-channel-${randomUUID()}`;
  await database
    .insert(channels)
    .values({ id: channelId, name: "Test", description: "test" });
  createdChannels.push(channelId);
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

const words = (
  threadId: string,
  text: string,
  extra: { commandIds?: string[]; attachmentIds?: string[] } = {},
) => ({
  threadId,
  text,
  commandIds: extra.commandIds ?? [],
  attachmentIds: extra.attachmentIds ?? [],
});

const rows = async (threadId: string) =>
  database
    .select()
    .from(queuedMessages)
    .where(eq(queuedMessages.threadId, threadId))
    .orderBy(queuedMessages.arrival);

/**
 * Ce que la personne est prévenue que sa file a changé (👀 se pose ou s'enlève), pendant `faire` : les
 * conversations des avis de file reçus. NOTIFY suit l'ordre des commits : la barrière arrivée, tout
 * ce qui la précède l'est aussi.
 */
async function annonces(faire: () => Promise<void>): Promise<string[]> {
  const listener = postgres(testDatabaseUrl(), { max: 1 });
  const barrier = `remise-barrier-${randomUUID()}`;
  const drained = Promise.withResolvers<void>();
  const recues: string[] = [];
  try {
    await listener.listen(CHANNEL_ACTIVITY_TOPIC, (payload) => {
      if (payload === barrier) return drained.resolve();
      const event = JSON.parse(payload) as ChannelActivityEvent;
      if (event.queue) recues.push(event.channelId);
    });
    await faire();
    await database.execute(
      sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${barrier})`,
    );
    await drained.promise;
    return recues;
  } finally {
    await listener.end({ timeout: 1 });
  }
}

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

function serveur(overrides: Partial<FileServeurDeps> = {}) {
  const file = createFileDAttente({ database });
  return createFileServeur({
    database,
    file,
    running: () => false,
    agentOf: channelBotOf(database),
    openQuestion: async () => null,
    answer: async () => "resumed",
    runTurn: async () => {},
    ecart: async () => null,
    log: () => undefined,
    ...overrides,
  });
}

describe("la file, entre deux pas", () => {
  test("rend les messages de la personne, dans son fil, dans l'ordre ; « lu » ne se retire ni ne se prend ; rendu, il reprend sa place", async () => {
    const owner = await person();
    const member = await person();
    const { channelId, threads } = await conversation([owner, member]);
    const fil = threads[owner] as string;
    const file = createFileDAttente({ database });
    const premier = await file.add(owner, channelId, words(fil, "Mars"));
    const second = await file.add(owner, channelId, words(fil, "Et avril"));
    await file.add(
      member,
      channelId,
      words(threads[member] as string, "Le mien"),
    );

    const remise = file.remiseEntreDeuxPas(owner);
    expect(await remise.aRemettre(fil)).toEqual([
      { id: premier.id, text: "Mars" },
      { id: second.id, text: "Et avril" },
    ]);
    // Le fil d'un sous-agent, d'un autre membre : rien.
    expect(await remise.aRemettre(`${fil}:sous-agent`)).toEqual([]);
    expect(await remise.aRemettre(threads[member] as string)).toEqual([]);
    expect(await file.remiseEntreDeuxPas(member).aRemettre(fil)).toEqual([]);
    // Un autre membre ne prend pas les messages du propriétaire.
    expect(
      await file.remiseEntreDeuxPas(member).prendre(fil, [premier.id]),
    ).toEqual([]);

    expect(await remise.prendre(fil, [premier.id])).toEqual([premier.id]);
    // Une seule fois.
    expect(await remise.prendre(fil, [premier.id])).toEqual([]);
    const [lu] = await rows(fil);
    expect(lu?.state).toBe("read");
    expect(lu?.messageId).toBe(premier.id);
    // La personne le voit lu ; Retirer est refusé ; une prise de fin de tour ne le reprend pas.
    expect(
      (await file.list(owner, channelId)).messages.map((message) => [
        message.text,
        message.state,
      ]),
    ).toEqual([
      ["Mars", "read"],
      ["Et avril", "pending"],
    ]);
    expect(await refusal(file.remove(owner, channelId, premier.id))).toEqual({
      status: 409,
      code: "queue.already_sent",
    });
    expect(await remise.aRemettre(fil)).toEqual([
      { id: second.id, text: "Et avril" },
    ]);

    // Accepté par le fournisseur : la personne le voit lu (👀).
    expect(await annonces(() => remise.remis(fil))).toEqual([channelId]);

    // Rendu : en attente, avant celui qui est arrivé après lui, et la personne le voit.
    expect(await annonces(() => remise.rendre(fil, [premier.id]))).toEqual([
      channelId,
    ]);
    // Déjà rendu : rien ne change, rien n'est annoncé.
    expect(await annonces(() => remise.rendre(fil, [premier.id]))).toEqual([]);
    const apres = await rows(fil);
    expect(apres.map((row) => [row.text, row.state, row.messageId])).toEqual([
      ["Mars", "pending", null],
      ["Et avril", "pending", null],
    ]);
    const claimed = await file.claim(owner, channelId);
    expect(claimed?.messages.map((message) => message.text)).toEqual([
      "Mars",
      "Et avril",
    ]);
  });

  test("s'arrête au premier message qui attend la fin du tour : une pièce jointe, une compétence, des essais épuisés", async () => {
    const owner = await person();
    const { channelId, threads } = await conversation([owner]);
    const fil = threads[owner] as string;
    const file = createFileDAttente({ database });
    const [piece] = await database
      .insert(attachments)
      .values({
        channelId,
        uploadedBy: owner,
        name: "note.txt",
        mimeType: "text/plain",
        sizeBytes: 3,
        bytes: Buffer.from("abc"),
      })
      .returning({ id: attachments.id });
    const texte = await file.add(owner, channelId, words(fil, "Avant"));
    await file.add(
      owner,
      channelId,
      words(fil, "Avec la pièce", { attachmentIds: [piece?.id as string] }),
    );
    await file.add(owner, channelId, words(fil, "Après"));
    const remise = file.remiseEntreDeuxPas(owner);
    expect(await remise.aRemettre(fil)).toEqual([
      { id: texte.id, text: "Avant" },
    ]);

    // Une compétence choisie avec « / » attend aussi, et ceux qui la suivent avec elle.
    await database
      .delete(queuedMessages)
      .where(eq(queuedMessages.threadId, fil));
    await file.add(
      owner,
      channelId,
      words(fil, "/resume", { commandIds: ["resume"] }),
    );
    await file.add(owner, channelId, words(fil, "Après"));
    expect(await remise.aRemettre(fil)).toEqual([]);

    // Un message qui attend la personne (essais épuisés) n'est pas remis non plus.
    await database
      .delete(queuedMessages)
      .where(eq(queuedMessages.threadId, fil));
    await file.add(owner, channelId, words(fil, "Retenu"));
    await database
      .update(queuedMessages)
      .set({ serverAttempts: MAX_SERVER_ATTEMPTS })
      .where(eq(queuedMessages.threadId, fil));
    expect(await remise.aRemettre(fil)).toEqual([]);
  });

  test("rien en conversation de groupe (question 6)", async () => {
    const owner = await person();
    const { channelId, threads } = await conversation([owner]);
    const fil = threads[owner] as string;
    const file = createFileDAttente({ database });
    await file.add(owner, channelId, words(fil, "Seul"));
    await database
      .insert(channelAgents)
      .values({ channelId, agentId: await bot() });
    expect(await file.remiseEntreDeuxPas(owner).aRemettre(fil)).toEqual([]);
  });
});

describe("une fois le tour fini", () => {
  test("lu et dans l'historique : la ligne s'efface ; pas tant que le fil travaille ou qu'un run y tourne", async () => {
    const owner = await person();
    const { channelId, threads } = await conversation([owner]);
    const fil = threads[owner] as string;
    const file = createFileDAttente({ database });
    const message = await file.add(owner, channelId, words(fil, "Mars"));
    await file.remiseEntreDeuxPas(owner).prendre(fil, [message.id]);
    await database.insert(localThreads).values({
      id: fil,
      ownerId: owner,
      agentId: "bot",
      messages: [{ id: message.id, role: "user", content: "Mars" }],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    createdThreads.push(fil);

    // Le tour travaille encore : 👀 reste.
    await recordTurnState(database, fil, true, "onglet:t1");
    await serveur().tidy();
    expect((await rows(fil))[0]?.state).toBe("read");
    await recordTurnState(database, fil, false, "onglet:t1");
    // Un run de ce processus tourne encore dans ce fil : 👀 reste.
    await serveur({ running: (threadId) => threadId === fil }).tidy();
    expect((await rows(fil))[0]?.state).toBe("read");

    await serveur().tidy();
    expect(await rows(fil)).toEqual([]);
  });

  test("lu, absent de l'historique depuis plus de deux minutes, le fil arrêté : il revient en attente, à sa place", async () => {
    const owner = await person();
    const { channelId, threads } = await conversation([owner]);
    const fil = threads[owner] as string;
    const file = createFileDAttente({ database });
    const message = await file.add(owner, channelId, words(fil, "Perdu"));
    await file.add(owner, channelId, words(fil, "Ensuite"));
    await file.remiseEntreDeuxPas(owner).prendre(fil, [message.id]);

    // Récent : le runner n'a peut-être pas encore écrit.
    await serveur().tidy();
    expect((await rows(fil))[0]?.state).toBe("read");

    await database
      .update(queuedMessages)
      .set({ claimedAt: sql`now() - interval '3 minutes'` })
      .where(eq(queuedMessages.id, message.id));
    await serveur().tidy();
    expect((await rows(fil)).map((row) => [row.text, row.state])).toEqual([
      ["Perdu", "pending"],
      ["Ensuite", "pending"],
    ]);
  });
});

// Le modèle simulé : un appel d'outil au pas 1, une réponse au pas 2.
const usage = {
  inputTokens: {
    total: 1,
    noCache: 1,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

function modele(prompts: unknown[][], pendantLePas1: () => Promise<void>) {
  return {
    specificationVersion: "v3" as const,
    provider: "simule",
    modelId: "modele-simule",
    supportedUrls: {},
    doGenerate: async () => {
      throw new Error("Seulement en flux ici.");
    },
    doStream: async (options: { prompt: unknown[] }) => {
      prompts.push(options.prompt);
      const pas = prompts.length;
      if (pas === 1) await pendantLePas1();
      const parts =
        pas === 1
          ? [
              { type: "stream-start", warnings: [] },
              {
                type: "tool-call",
                toolCallId: "appel-1",
                toolName: "search",
                input: "{}",
              },
              {
                type: "finish",
                finishReason: { unified: "tool-calls", raw: "tool_calls" },
                usage,
              },
            ]
          : [
              { type: "stream-start", warnings: [] },
              { type: "text-start", id: "texte" },
              { type: "text-delta", id: "texte", delta: "Mars, donc." },
              { type: "text-end", id: "texte" },
              {
                type: "finish",
                finishReason: { unified: "stop", raw: "stop" },
                usage,
              },
            ];
      return {
        stream: new ReadableStream({
          start(controller) {
            for (const part of parts) controller.enqueue(part);
            controller.close();
          },
        }),
      };
    },
  };
}

describe("par le vrai runner", () => {
  test("écrit pendant le pas 1, il est dans le prompt du pas 2 et dans l'historique enregistré, à sa place ; une fois le tour fini, sa ligne s'efface", async () => {
    const owner = await person();
    const { channelId, threads } = await conversation([owner]);
    const fil = threads[owner] as string;
    createdThreads.push(fil);
    const file = createFileDAttente({ database });
    let ecrit: string | undefined;
    const prompts: unknown[][] = [];
    const configuration = {
      model: modele(prompts, async () => {
        ecrit = (
          await file.add(owner, channelId, words(fil, "Non, celui de mars."))
        ).id;
      }),
      prompt: "Travaille.",
      maxSteps: 8,
      tools: [
        {
          name: "search",
          description: "Chercher.",
          parameters: parametersFor({
            type: "object",
            properties: {},
          } as never),
          execute: async () => "Un résultat.",
        },
      ],
    } as unknown as BuiltInAgentConfiguration;
    const agent = new BuiltInAgentWithSaneHistory(configuration, {
      observe: (run) => run,
      remise: file.remiseEntreDeuxPas(owner),
    });
    const question: Message = {
      id: randomUUID(),
      role: "user",
      content: "Lis le fichier.",
    };
    // Comme le runtime le fait pour une requête : l'exécution a lieu dans le fil de la conversation.
    agent.threadId = fil;
    agent.messages = [question];
    const runner = await PostgresAgentRunner.create({ database });
    runners.push(runner);
    await lastValueFrom(
      runner
        .run({
          threadId: fil,
          ownerId: owner,
          agent,
          input: {
            runId: randomUUID(),
            threadId: fil,
            messages: [question],
            context: [],
            tools: [],
            state: {},
            forwardedProps: {},
          },
        } as never)
        .pipe(toArray()),
    );
    await runner.flush();

    expect(JSON.stringify(prompts[1])).toContain(QUEUED_MESSAGE_NOTICE);
    expect(JSON.stringify(prompts[1])).toContain("Non, celui de mars.");

    const [enregistre] = await database
      .select({ messages: localThreads.messages })
      .from(localThreads)
      .where(eq(localThreads.id, fil));
    const messages = (enregistre?.messages ?? []) as Message[];
    expect(
      messages.map((message) =>
        message.role === "tool"
          ? "tool"
          : message.role === "assistant" && message.toolCalls?.length
            ? "appel"
            : `${message.role}:${typeof message.content === "string" ? message.content : ""}`,
      ),
    ).toEqual([
      "user:Lis le fichier.",
      "appel",
      "tool",
      "user:Non, celui de mars.",
      "assistant:Mars, donc.",
    ]);
    expect(messages[3]?.id).toBe(ecrit as string);
    expect((await rows(fil))[0]?.state).toBe("read");

    // Le tour fini, le message dans l'historique : la ligne s'efface.
    await serveur().tidy();
    expect(await rows(fil)).toEqual([]);
  });
});
