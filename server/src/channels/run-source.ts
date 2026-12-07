// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { and, eq, isNull } from "drizzle-orm";
import type { RunAssertion } from "../agents/callback-token";
import type { Database } from "../db/client";
import {
  channelAgents,
  channelMemberships,
  channels,
  channelThreads,
} from "../db/schema";
import { groupSourceForRun } from "./group";

/**
 * La conversation d'un run : le fil d'une conversation directe, ou celui d'un collègue IA dans une
 * conversation de groupe.
 *
 * Escouade (#512) : sorti d'`index.ts` tel quel, pour que les tests des reprises lisent la même
 * recherche que le serveur, et non une copie simplifiée. Les rappels de coordination
 * (`message_bot`, `ask_person`), l'exécution d'une action validée et les boucles des reprises
 * (réponses et validations) cherchent tous ainsi.
 */
export function createRunSources(database: Database) {
  /**
   * Le fil d'une conversation directe : la personne du run encore membre d'une conversation qui
   * existe, et le collègue IA du run dans cette conversation, sauf pour un relais signé, dont la
   * preuve porte l'autorité d'un autre collègue IA.
   */
  const channelSourceForRun = async (run: RunAssertion) => {
    if (!run.threadId) return null;
    const sources = await database
      .select({ channelId: channels.id, botId: channelAgents.agentId })
      .from(channelThreads)
      .innerJoin(channels, eq(channels.id, channelThreads.channelId))
      .innerJoin(
        channelMemberships,
        and(
          eq(channelMemberships.channelId, channels.id),
          eq(channelMemberships.userId, run.actorId),
        ),
      )
      .innerJoin(channelAgents, eq(channelAgents.channelId, channels.id))
      .where(
        and(
          eq(channelThreads.threadId, run.threadId),
          eq(channelThreads.userId, run.actorId),
          isNull(channels.deletedAt),
        ),
      );
    return (
      sources.find((source) => source.botId === run.botId) ??
      (run.handoff ? (sources[0] ?? null) : null)
    );
  };

  /*
   * A run's source conversation: a channel's own thread, or a Bot's thread in a group conversation.
   * The group lookup applies the same live-membership and own-Bot checks. See channels/group.ts.
   */
  const sourceForCoordinationRun = async (run: RunAssertion) =>
    (await channelSourceForRun(run)) ?? groupSourceForRun(database, run);

  return { channelSourceForRun, sourceForCoordinationRun };
}
