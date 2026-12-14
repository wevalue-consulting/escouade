// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { personError } from "@openbot/shared/person-messages";
import {
  estUneReactionDuCollegue,
  MAX_REACTION_MESSAGE_ID,
  type MessageReactionWire,
  type ReactionDuCollegue,
} from "@openbot/shared/reactions";
import type { ReactionsDuCollegue } from "@openbot/toolkit/copilotkit/reactions";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../auth/guards";
import type { Database } from "../db/client";
import {
  channelAgents,
  channelMemberships,
  channels,
  channelThreads,
  messageReactions,
} from "../db/schema";
import { CHANNEL_ACTIVITY_TOPIC, type ChannelActivityEvent } from "./events";
import type { QueueThread } from "./file-d-attente";

/**
 * Escouade (#429, spec 14 §4) : les réactions d'un collègue IA sur les messages de la personne,
 * gardées en base (`message_reactions`).
 *
 * - **Posées par l'outil du collègue IA** (`react_to_message`, `toolkit/src/copilotkit/reactions.ts`),
 *   jamais par une route : une personne ne pose pas de réaction, elle les lit.
 * - **Dans une conversation de la personne avec ce collègue IA seul.** Le fil de l'exécution doit
 *   être celui de la personne (`channel_threads`), dans une conversation qui existe encore, dont elle
 *   est membre, où ce collègue IA est, et lui seul. Un groupe, un fil de travail (un sous-agent, une
 *   consultation) ou le fil d'une autre personne : rien n'est posé. C'est le même cercle que les
 *   messages remis entre deux pas (#428, `file-d-attente.ts`, `remiseEntreDeuxPas`).
 * - **Une par collègue IA et par message** : la nouvelle remplace l'ancienne, avec son heure.
 * - **Seule la personne à qui appartient le fil les lit**, par `GET /api/channels/:id/reactions` ;
 *   nommer la conversation d'un autre reçoit la même réponse qu'une conversation introuvable. Une
 *   réaction posée le lui dit sur ses onglets et ses appareils (`reactions: true`), et l'application
 *   relit la liste.
 * - **Pas de carte.** Une réaction ne sort pas d'Escouade et ne touche que la conversation même : elle
 *   ne passe pas par la passerelle des validations.
 *
 * Le message visé n'est pas cherché dans l'historique : c'est l'exécution qui le nomme, d'après ce
 * qu'elle a reçu, jamais le modèle. Le message qui lance un premier tour n'est écrit dans
 * l'historique qu'à la fin de l'exécution.
 */

export type ReactionsDeps = {
  database: Database;
  /** Le fil de cette personne dans cette conversation, ou rien (`FileDAttente.threadOf`). */
  threadOf: (actorId: string, channelId: string) => Promise<QueueThread | null>;
};

export type Reactions = ReturnType<typeof createReactions>;

export function createReactions(deps: ReactionsDeps) {
  const { database } = deps;

  /**
   * La conversation de ce fil, s'il est celui de cette personne dans une conversation qui existe
   * encore, dont elle est membre, avec ce collègue IA et lui seul. Sinon rien.
   */
  const conversationOf = async (
    actorId: string,
    agentId: string,
    threadId: string,
  ): Promise<string | null> => {
    const [found] = await database
      .select({ channelId: channelThreads.channelId })
      .from(channelThreads)
      .innerJoin(
        channels,
        and(
          eq(channels.id, channelThreads.channelId),
          isNull(channels.deletedAt),
        ),
      )
      .innerJoin(
        channelMemberships,
        and(
          eq(channelMemberships.channelId, channelThreads.channelId),
          eq(channelMemberships.userId, channelThreads.userId),
        ),
      )
      .innerJoin(
        channelAgents,
        and(
          eq(channelAgents.channelId, channelThreads.channelId),
          eq(channelAgents.agentId, agentId),
        ),
      )
      .where(
        and(
          eq(channelThreads.threadId, threadId),
          eq(channelThreads.userId, actorId),
          sql`(select count(*) from ${channelAgents} where ${channelAgents.channelId} = ${channelThreads.channelId}) = 1`,
        ),
      )
      .limit(1);
    return found?.channelId ?? null;
  };

  /** Dit au propriétaire du fil, sur ses onglets et ses appareils, qu'une réaction a été posée. */
  const announce = async (channelId: string, userId: string): Promise<void> => {
    const event: ChannelActivityEvent = {
      channelId,
      memberIds: [userId],
      lastMessage: null,
      lastMessageAt: null,
      lastMessageAgentId: null,
      reactions: true,
    };
    await database
      .execute(
        sql`select pg_notify(${CHANNEL_ACTIVITY_TOPIC}, ${JSON.stringify(event)})`,
      )
      .catch(() => undefined);
  };

  /**
   * Pose une réaction de ce collègue IA sur ce message du fil de cette personne, en remplaçant la
   * sienne. `"hors-conversation"` : le fil n'est pas celui d'une conversation de cette personne avec
   * ce collègue IA seul, et rien n'est posé.
   */
  const poser = async (
    actorId: string,
    agentId: string,
    cible: {
      threadId: string;
      messageId: string;
      reaction: ReactionDuCollegue;
    },
  ): Promise<"posee" | "hors-conversation"> => {
    // Ce que la contrainte de la base refuserait aussi : rien n'y part.
    if (
      !estUneReactionDuCollegue(cible.reaction) ||
      !cible.messageId ||
      cible.messageId.length > MAX_REACTION_MESSAGE_ID
    )
      throw new Error("This reaction can't be stored.");
    const channelId = await conversationOf(actorId, agentId, cible.threadId);
    if (channelId === null) return "hors-conversation";
    await database
      .insert(messageReactions)
      .values({
        threadId: cible.threadId,
        messageId: cible.messageId,
        agentId,
        reaction: cible.reaction,
      })
      .onConflictDoUpdate({
        target: [
          messageReactions.threadId,
          messageReactions.messageId,
          messageReactions.agentId,
        ],
        set: { reaction: cible.reaction, createdAt: sql`now()` },
      });
    await announce(channelId, actorId);
    return "posee";
  };

  return {
    poser,

    /**
     * Ce que le collègue IA `agentId` reçoit pour réagir dans un run de cette personne.
     * `surLeLanceur` : voir {@link ReactionsDuCollegue.surLeLanceur}.
     */
    pourLesRuns: (
      actorId: string,
      agentId: string,
      options: { surLeLanceur: boolean },
    ): ReactionsDuCollegue => ({
      surLeLanceur: options.surLeLanceur,
      poser: (cible) => poser(actorId, agentId, cible),
    }),

    /** Les réactions sur les messages de cette personne dans cette conversation, ou rien. */
    async list(
      actorId: string,
      channelId: string,
    ): Promise<MessageReactionWire[] | null> {
      const thread = await deps.threadOf(actorId, channelId);
      if (!thread) return null;
      const rows = await database
        .select()
        .from(messageReactions)
        .where(eq(messageReactions.threadId, thread.threadId))
        .orderBy(asc(messageReactions.createdAt));
      return rows.map((row) => ({
        messageId: row.messageId,
        agentId: row.agentId,
        reaction: row.reaction,
        createdAt: row.createdAt.toISOString(),
      }));
    },
  };
}

/**
 * `/api/channels/:channelId/reactions` : `GET`, les réactions des collègues IA sur les messages de la
 * personne dans cette conversation (`{ reactions }`).
 */
export function createReactionRoutes(
  reactions: Reactions,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("/:channelId/reactions", requireUser);
  routes.onError((error, context) => {
    console.error(
      JSON.stringify({
        type: "reactions-route-error",
        error: error instanceof Error ? error.name : "UnknownError",
      }),
    );
    return context.json(personError("request.failed"), 500);
  });

  routes.get("/:channelId/reactions", async (context) => {
    const found = await reactions.list(
      context.var.actor.id,
      context.req.param("channelId"),
    );
    if (found === null)
      return context.json(personError("conversation.not_found"), 404);
    return context.json({ reactions: found });
  });

  return routes;
}
