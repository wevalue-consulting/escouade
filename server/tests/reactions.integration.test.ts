// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { Message } from "@ag-ui/client";
import type { BuiltInAgentConfiguration } from "@copilotkit/runtime/v2";
import { personError } from "@openbot/shared/person-messages";
import { REACT_TO_MESSAGE_TOOL } from "@openbot/shared/reactions";
import { QUEUED_MESSAGE_NOTICE_WITH_REACTION } from "@openbot/shared/run-notices";
import { BuiltInAgentWithSaneHistory } from "@openbot/toolkit/copilotkit/agents";
import { parametersFor } from "@openbot/toolkit/granted-tool";
import { and, eq, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import postgres from "postgres";
import { lastValueFrom, toArray } from "rxjs";
import type { AppVariables } from "../src/auth/guards";
import {
  CHANNEL_ACTIVITY_TOPIC,
  type ChannelActivityEvent,
} from "../src/channels/events";
import { createFileDAttente } from "../src/channels/file-d-attente";
import {
  createReactionRoutes,
  createReactions,
} from "../src/channels/reactions";
import { createDatabase } from "../src/db/client";
import {
  agents,
  approvalRequests,
  channelAgents,
  channelMemberships,
  channels,
  channelThreads,
  localThreads,
  messageReactions,
  users,
} from "../src/db/schema";
import { PostgresAgentRunner } from "../src/runtime/postgres-agent-runner";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * Escouade (#429, spec 14 §4) : ce que seule la base prouve des réactions du collègue IA. Une par
 * collègue IA et par message, la nouvelle remplace l'ancienne ; seulement dans une conversation de
 * la personne avec ce collègue IA seul ; une liste fixe, que la base tient aussi ; effacées avec la
 * conversation ; la personne est prévenue, elle seule, et les relit par sa route. Et, par le vrai
 * runner, le collègue IA réagit au message remis entre deux pas, sans carte.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const prefix = `reactions-${randomUUID()}`;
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
    .values({ id, email: `${id}@exemple.test`, name: "Réactions" });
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

/** Une conversation avec ces collègues IA (un, par défaut), et un fil par membre. */
async function conversation(members: string[], bots = 1) {
  const channelId = `${prefix}-channel-${randomUUID()}`;
  await database
    .insert(channels)
    .values({ id: channelId, name: "Test", description: "test" });
  createdChannels.push(channelId);
  const agentIds: string[] = [];
  for (let index = 0; index < bots; index++) {
    const agentId = await bot();
    agentIds.push(agentId);
    await database.insert(channelAgents).values({ channelId, agentId });
  }
  const threads: Record<string, string> = {};
  for (const userId of members) {
    const threadId = `${prefix}-thread-${randomUUID()}`;
    await database.insert(channelMemberships).values({ channelId, userId });
    await database
      .insert(channelThreads)
      .values({ userId, channelId, threadId });
    threads[userId] = threadId;
  }
  return { channelId, threads, agentId: agentIds[0] as string, agentIds };
}

function reactions() {
  const file = createFileDAttente({ database });
  return createReactions({ database, threadOf: file.threadOf });
}

const stored = async (threadId: string) =>
  database
    .select()
    .from(messageReactions)
    .where(eq(messageReactions.threadId, threadId));

/**
 * Les avis de réaction reçus pendant `faire` : à qui, pour quelle conversation. NOTIFY suit l'ordre
 * des commits : la barrière arrivée, tout ce qui la précède l'est aussi.
 */
async function annonces(
  faire: () => Promise<void>,
): Promise<{ channelId: string; memberIds: string[] }[]> {
  const listener = postgres(testDatabaseUrl(), { max: 1 });
  const barrier = `reactions-barrier-${randomUUID()}`;
  const drained = Promise.withResolvers<void>();
  const recues: { channelId: string; memberIds: string[] }[] = [];
  try {
    await listener.listen(CHANNEL_ACTIVITY_TOPIC, (payload) => {
      if (payload === barrier) return drained.resolve();
      const event = JSON.parse(payload) as ChannelActivityEvent;
      if (event.reactions && event.channelId.startsWith(prefix))
        recues.push({ channelId: event.channelId, memberIds: event.memberIds });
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

describe("une réaction posée", () => {
  test("une par collègue IA et par message : la nouvelle remplace l'ancienne, avec son heure ; un autre message a la sienne", async () => {
    const owner = await person();
    const { threads, agentId } = await conversation([owner]);
    const fil = threads[owner] as string;
    const pour = reactions().pourLesRuns(owner, agentId, {
      surLeLanceur: true,
    });

    expect(
      await pour.poser({ threadId: fil, messageId: "m1", reaction: "on_it" }),
    ).toBe("posee");
    const [avant] = await stored(fil);
    expect(avant?.reaction).toBe("on_it");

    expect(
      await pour.poser({ threadId: fil, messageId: "m1", reaction: "done" }),
    ).toBe("posee");
    const apres = await stored(fil);
    expect(apres.map((row) => [row.messageId, row.reaction])).toEqual([
      ["m1", "done"],
    ]);
    expect(apres[0]?.createdAt.getTime()).toBeGreaterThanOrEqual(
      avant?.createdAt.getTime() ?? Number.POSITIVE_INFINITY,
    );

    await pour.poser({ threadId: fil, messageId: "m2", reaction: "thanks" });
    expect(
      (await stored(fil))
        .map((row) => `${row.messageId}:${row.reaction}`)
        .sort(),
    ).toEqual(["m1:done", "m2:thanks"]);
  });

  test("la personne est prévenue, elle seule, sur la conversation : un autre membre n'est pas nommé", async () => {
    const owner = await person();
    // Un autre membre de la même conversation, avec son propre fil : il ne reçoit rien.
    const other = await person();
    const { channelId, threads, agentId } = await conversation([owner, other]);
    const recues = await annonces(async () => {
      await reactions()
        .pourLesRuns(owner, agentId, { surLeLanceur: true })
        .poser({
          threadId: threads[owner] as string,
          messageId: "m1",
          reaction: "ok",
        });
    });
    expect(recues).toEqual([{ channelId, memberIds: [owner] }]);
  });
});

describe("hors d'une conversation de la personne avec ce collègue IA seul, rien n'est posé", () => {
  test("le fil d'une autre personne", async () => {
    const owner = await person();
    const autre = await person();
    const { threads, agentId } = await conversation([owner, autre]);
    const recues = await annonces(async () => {
      expect(
        await reactions()
          .pourLesRuns(autre, agentId, { surLeLanceur: true })
          .poser({
            threadId: threads[owner] as string,
            messageId: "m1",
            reaction: "ok",
          }),
      ).toBe("hors-conversation");
    });
    expect(recues).toEqual([]);
    expect(await stored(threads[owner] as string)).toEqual([]);
  });

  test("une conversation de groupe", async () => {
    const owner = await person();
    const { threads, agentIds } = await conversation([owner], 2);
    for (const agentId of agentIds)
      expect(
        await reactions()
          .pourLesRuns(owner, agentId, { surLeLanceur: true })
          .poser({
            threadId: threads[owner] as string,
            messageId: "m1",
            reaction: "ok",
          }),
      ).toBe("hors-conversation");
    expect(await stored(threads[owner] as string)).toEqual([]);
  });

  test("un collègue IA qui n'est pas celui de la conversation, ou un fil qui n'est pas celui d'une conversation", async () => {
    const owner = await person();
    const { threads } = await conversation([owner]);
    const autreBot = await bot();
    const pour = reactions().pourLesRuns(owner, autreBot, {
      surLeLanceur: true,
    });
    expect(
      await pour.poser({
        threadId: threads[owner] as string,
        messageId: "m1",
        reaction: "ok",
      }),
    ).toBe("hors-conversation");
    expect(
      await pour.poser({
        threadId: `sous-agent:${randomUUID()}`,
        messageId: "m1",
        reaction: "ok",
      }),
    ).toBe("hors-conversation");
  });

  test("une conversation supprimée", async () => {
    const owner = await person();
    const { channelId, threads, agentId } = await conversation([owner]);
    await database
      .update(channels)
      .set({ deletedAt: new Date() })
      .where(eq(channels.id, channelId));
    expect(
      await reactions()
        .pourLesRuns(owner, agentId, { surLeLanceur: true })
        .poser({
          threadId: threads[owner] as string,
          messageId: "m1",
          reaction: "ok",
        }),
    ).toBe("hors-conversation");
  });

  test("une conversation dont la personne n'est plus membre, même si son fil reste", async () => {
    const owner = await person();
    const other = await person();
    const { channelId, threads, agentId } = await conversation([owner, other]);
    const threadId = threads[owner] as string;
    // Seule son appartenance part : son fil, la conversation, le collègue IA et un autre membre
    // restent.
    await database
      .delete(channelMemberships)
      .where(
        and(
          eq(channelMemberships.channelId, channelId),
          eq(channelMemberships.userId, owner),
        ),
      );
    expect(
      await database
        .select({ threadId: channelThreads.threadId })
        .from(channelThreads)
        .where(eq(channelThreads.threadId, threadId)),
    ).toEqual([{ threadId }]);
    expect(
      await reactions()
        .pourLesRuns(owner, agentId, { surLeLanceur: true })
        .poser({ threadId, messageId: "m1", reaction: "ok" }),
    ).toBe("hors-conversation");
    expect(await stored(threadId)).toEqual([]);
  });
});

describe("la liste fixe et la base", () => {
  test("ni 👀, ni un émoji libre, ni un identifiant trop long : refusés avant la base, et par elle", async () => {
    const owner = await person();
    const { threads, agentId } = await conversation([owner]);
    const fil = threads[owner] as string;
    const pour = reactions().pourLesRuns(owner, agentId, {
      surLeLanceur: true,
    });
    for (const cible of [
      { messageId: "m1", reaction: "read" },
      { messageId: "m1", reaction: "👀" },
      { messageId: "x".repeat(257), reaction: "ok" },
    ])
      await expect(
        pour.poser({ threadId: fil, ...cible } as never),
      ).rejects.toThrow();
    for (const valeurs of [
      { messageId: "m1", reaction: "read" },
      { messageId: "x".repeat(257), reaction: "ok" },
    ])
      await expect(
        database
          .insert(messageReactions)
          .values({ threadId: fil, agentId, ...valeurs } as never)
          .execute(),
      ).rejects.toThrow();
    expect(await stored(fil)).toEqual([]);
  });

  test("effacées avec la conversation", async () => {
    const owner = await person();
    const { channelId, threads, agentId } = await conversation([owner]);
    const fil = threads[owner] as string;
    await reactions()
      .pourLesRuns(owner, agentId, { surLeLanceur: true })
      .poser({ threadId: fil, messageId: "m1", reaction: "ok" });
    expect(await stored(fil)).toHaveLength(1);
    await database.delete(channels).where(eq(channels.id, channelId));
    expect(await stored(fil)).toEqual([]);
  });
});

describe("la route", () => {
  function app(actorId: string) {
    const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
      context,
      next,
    ) => {
      context.set("actor", {
        id: actorId,
        email: `${actorId}@exemple.test`,
        role: "user",
      } as never);
      await next();
    };
    const routes = new Hono<{ Variables: AppVariables }>();
    routes.route(
      "/api/channels",
      createReactionRoutes(reactions(), requireUser),
    );
    return routes;
  }

  test("la personne lit les réactions sur ses messages ; une autre, la même réponse qu'une conversation introuvable", async () => {
    const owner = await person();
    const autre = await person();
    const { channelId, threads, agentId } = await conversation([owner, autre]);
    // Un groupe de personnes avec un collègue IA : chacune a son fil, et ses réactions.
    await reactions()
      .pourLesRuns(owner, agentId, { surLeLanceur: true })
      .poser({
        threadId: threads[owner] as string,
        messageId: "m1",
        reaction: "thanks",
      });

    const lue = await app(owner).request(
      `/api/channels/${channelId}/reactions`,
    );
    expect(lue.status).toBe(200);
    const body = (await lue.json()) as {
      reactions: { messageId: string; agentId: string; reaction: string }[];
    };
    expect(
      body.reactions.map(({ messageId, agentId: by, reaction }) => ({
        messageId,
        agentId: by,
        reaction,
      })),
    ).toEqual([{ messageId: "m1", agentId, reaction: "thanks" }]);

    const voisine = await app(autre).request(
      `/api/channels/${channelId}/reactions`,
    );
    expect(voisine.status).toBe(200);
    expect(await voisine.json()).toEqual({ reactions: [] });

    const etrangere = await app(await person()).request(
      `/api/channels/${channelId}/reactions`,
    );
    expect(etrangere.status).toBe(404);
    expect(await etrangere.json()).toEqual(
      personError("conversation.not_found"),
    );
  });
});

const usage = {
  inputTokens: {
    total: 1,
    noCache: 1,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

/** Pas 1 : chercher (la personne écrit pendant ce pas) ; pas 2 : réagir et chercher ; puis répondre. */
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
      const appel = (toolCallId: string, toolName: string, input = {}) => ({
        type: "tool-call",
        toolCallId,
        toolName,
        input: JSON.stringify(input),
      });
      const parts =
        pas <= 2
          ? [
              { type: "stream-start", warnings: [] },
              ...(pas === 1
                ? [appel("appel-1", "search")]
                : [
                    appel("reaction-2", REACT_TO_MESSAGE_TOOL, {
                      reaction: "ok",
                    }),
                    appel("appel-2", "search"),
                  ]),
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
  test("écrit pendant le pas 1, le message reçoit la réaction posée au pas 2, sous l'identifiant qu'il a dans la conversation, sans carte", async () => {
    const owner = await person();
    const { channelId, threads, agentId } = await conversation([owner]);
    const fil = threads[owner] as string;
    createdThreads.push(fil);
    const file = createFileDAttente({ database });
    let ecrit: string | undefined;
    const prompts: unknown[][] = [];
    const configuration = {
      model: modele(prompts, async () => {
        ecrit = (
          await file.add(owner, channelId, {
            threadId: fil,
            text: "Non, celui de mars.",
            commandIds: [],
            attachmentIds: [],
          })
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
      reactions: reactions().pourLesRuns(owner, agentId, {
        surLeLanceur: true,
      }),
    });
    const question: Message = {
      id: randomUUID(),
      role: "user",
      content: "Lis le fichier.",
    };
    agent.threadId = fil;
    agent.messages = [question];
    const runner = await PostgresAgentRunner.create({ database });
    runners.push(runner);
    const events = await lastValueFrom(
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

    expect(JSON.stringify(prompts[1])).toContain(
      JSON.stringify(QUEUED_MESSAGE_NOTICE_WITH_REACTION).slice(1, -1),
    );
    // La réaction est sur le message remis, sous l'identifiant qu'il a dans l'historique.
    const [enregistre] = await database
      .select({ messages: localThreads.messages })
      .from(localThreads)
      .where(eq(localThreads.id, fil));
    const remis = ((enregistre?.messages ?? []) as Message[]).find(
      (message) =>
        message.role === "user" && message.content === "Non, celui de mars.",
    );
    expect(remis?.id).toBe(ecrit as string);
    expect(
      (await stored(fil)).map((row) => [
        row.messageId,
        row.agentId,
        row.reaction,
      ]),
    ).toEqual([[ecrit as string, agentId, "ok"]]);

    // Sans carte : aucune validation demandée, et l'exécution finit sur sa réponse.
    expect(
      await database
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.ownerUserId, owner)),
    ).toEqual([]);
    expect(String(events.at(-1)?.type)).toBe("RUN_FINISHED");
    expect(
      events.some(
        (event) =>
          String(event.type) === "CUSTOM" &&
          (event as { name?: string }).name === "openbot.headless.waiting",
      ),
    ).toBe(false);
  });
});
