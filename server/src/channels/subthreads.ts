// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  readSubagentResult,
  SUBAGENT_TOOL,
  subagentThreadId,
} from "@openbot/shared/subagent";
import { and, eq, inArray } from "drizzle-orm";
import type { Database } from "../db/client";
import { intelligenceChannelMappings } from "../db/schema/core";
import { groupBotThreads } from "../db/schema/group";
import { localThreads } from "../db/schema/threads";
import type { ChannelStore } from "./routes";

/**
 * Les fils de sous-agent et de consultation d'une conversation, et leur suppression avec elle.
 *
 * Un sous-agent, et une consultation qui passe par le même outil (`run_subagent`), tourne dans un fil
 * à lui, dont l'identifiant est dérivé de la conversation et de l'appel (`subagentThreadId`). Rien ne
 * le rattache à la conversation en base : on le retrouve sans migration, en relisant les messages de
 * chaque fil de la conversation. Chaque appel `run_subagent` donne son fil ; le résultat de l'appel le
 * nomme aussi, ce qui couvre un appel dont l'identifiant n'était pas connu au lancement.
 *
 * Les fils d'une conversation : celui de chaque membre (`intelligence_channel_mappings`) et, dans un
 * canal de groupe, celui de chaque collègue pour chaque membre (`group_bot_threads`).
 *
 * On ne supprime qu'un fil du même propriétaire que le fil qui l'a lancé : un sous-agent tourne
 * comme la personne de la conversation. Un identifiant lu dans un résultat ne peut donc pas faire
 * supprimer le fil d'une autre personne.
 *
 * La conversation elle-même n'est pas touchée (suppression douce, `softDelete`), ni le registre
 * d'audit, qui garde ses entrées. La purge des comptes jetables (#125) appelle la même fonction.
 */

/** Ce que la purge demande au runner durable (`PostgresAgentRunner`), absent hors de ce mode. */
export type SubthreadMemory = {
  /** Les messages et le propriétaire d'un fil tenu en mémoire. */
  peekThread(
    threadId: string,
  ): { ownerId: string; messages: unknown[] } | undefined;
  /** Retire des fils de la mémoire et attend leurs écritures en file. */
  forgetThreads(threadIds: readonly string[]): Promise<void>;
};

export type SubthreadPurgeOptions = {
  database: Database;
  memory?: SubthreadMemory;
};

/** Les identifiants d'appel `run_subagent` et les fils nommés par leurs résultats, dans des messages. */
function subagentCallsIn(messages: readonly unknown[]): {
  toolCallIds: string[];
  namedThreadIds: string[];
} {
  const toolCallIds: string[] = [];
  const namedThreadIds: string[] = [];
  const subagentCalls = new Set<string>();
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    const record = message as Record<string, unknown>;
    if (record.role === "assistant" && Array.isArray(record.toolCalls)) {
      for (const call of record.toolCalls) {
        if (!call || typeof call !== "object") continue;
        const { id, function: fn } = call as {
          id?: unknown;
          function?: { name?: unknown };
        };
        if (typeof id === "string" && fn?.name === SUBAGENT_TOOL) {
          toolCallIds.push(id);
          subagentCalls.add(id);
        }
      }
    }
  }
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    const record = message as Record<string, unknown>;
    if (
      record.role !== "tool" ||
      typeof record.toolCallId !== "string" ||
      !subagentCalls.has(record.toolCallId) ||
      typeof record.content !== "string"
    )
      continue;
    const result = readSubagentResult(record.content);
    if (result) namedThreadIds.push(result.threadId);
  }
  return { toolCallIds, namedThreadIds };
}

/** Les fils d'une conversation : un par membre, et un par membre et par collègue dans un groupe. */
export async function conversationThreadsOf(
  database: Database,
  channelId: string,
): Promise<{ threadId: string; ownerId: string }[]> {
  const [mapped, grouped] = await Promise.all([
    database
      .select({
        threadId: intelligenceChannelMappings.threadId,
        ownerId: intelligenceChannelMappings.userId,
      })
      .from(intelligenceChannelMappings)
      .where(eq(intelligenceChannelMappings.channelId, channelId)),
    database
      .select({
        threadId: groupBotThreads.threadId,
        ownerId: groupBotThreads.ownerUserId,
      })
      .from(groupBotThreads)
      .where(eq(groupBotThreads.channelId, channelId)),
  ]);
  const seen = new Map<string, string>();
  for (const thread of [...mapped, ...grouped])
    if (!seen.has(thread.threadId)) seen.set(thread.threadId, thread.ownerId);
  return [...seen].map(([threadId, ownerId]) => ({ threadId, ownerId }));
}

/**
 * Les fils de sous-agent et de consultation d'une conversation, chacun avec le propriétaire du fil
 * qui l'a lancé. Lus dans la base et, plus frais, dans la mémoire du runner.
 */
export async function subthreadsOfConversation(
  options: SubthreadPurgeOptions,
  channelId: string,
): Promise<{ threadId: string; ownerId: string }[]> {
  const { database, memory } = options;
  const parents = await conversationThreadsOf(database, channelId);
  if (parents.length === 0) return [];
  const stored = await database
    .select({
      id: localThreads.id,
      ownerId: localThreads.ownerId,
      messages: localThreads.messages,
    })
    .from(localThreads)
    .where(
      inArray(
        localThreads.id,
        parents.map((parent) => parent.threadId),
      ),
    );
  const storedById = new Map(stored.map((row) => [row.id, row]));
  const found = new Map<string, string>();
  for (const parent of parents) {
    const row = storedById.get(parent.threadId);
    const live = memory?.peekThread(parent.threadId);
    const ownerId = row?.ownerId ?? live?.ownerId ?? parent.ownerId;
    const { toolCallIds, namedThreadIds } = subagentCallsIn([
      ...(row?.messages ?? []),
      ...(live?.messages ?? []),
    ]);
    const derived = await Promise.all(
      toolCallIds.map((toolCallId) =>
        subagentThreadId(parent.threadId, toolCallId),
      ),
    );
    for (const threadId of [...derived, ...namedThreadIds])
      if (threadId !== parent.threadId && !found.has(threadId))
        found.set(threadId, ownerId);
  }
  return [...found].map(([threadId, ownerId]) => ({ threadId, ownerId }));
}

/**
 * Supprime du stockage des conversations les fils de sous-agent et de consultation d'une
 * conversation : de la mémoire du runner, puis de `local_threads` (leurs runs suivent par cascade).
 * Renvoie les fils supprimés.
 */
export async function purgeConversationSubthreads(
  options: SubthreadPurgeOptions,
  channelId: string,
): Promise<string[]> {
  const { database, memory } = options;
  const candidates = await subthreadsOfConversation(options, channelId);
  if (candidates.length === 0) return [];
  const stored = await database
    .select({ id: localThreads.id, ownerId: localThreads.ownerId })
    .from(localThreads)
    .where(
      inArray(
        localThreads.id,
        candidates.map((candidate) => candidate.threadId),
      ),
    );
  const storedOwner = new Map(stored.map((row) => [row.id, row.ownerId]));
  const purged = candidates.filter(({ threadId, ownerId }) => {
    const inBase = storedOwner.get(threadId);
    const inMemory = memory?.peekThread(threadId)?.ownerId;
    if (inBase === undefined && inMemory === undefined) return false;
    return (
      (inBase === undefined || inBase === ownerId) &&
      (inMemory === undefined || inMemory === ownerId)
    );
  });
  if (purged.length === 0) return [];
  const ids = purged.map((thread) => thread.threadId);
  await memory?.forgetThreads(ids);
  for (const { threadId, ownerId } of purged) {
    await database
      .delete(localThreads)
      .where(
        and(eq(localThreads.id, threadId), eq(localThreads.ownerId, ownerId)),
      );
  }
  return ids;
}

/**
 * Le stockage des conversations, dont la suppression emporte les fils de sous-agent et de
 * consultation. Seulement quand l'appel a vraiment supprimé : une répétition ne refait rien.
 *
 * Une purge qui échoue ne fait pas échouer la suppression, déjà faite : elle est signalée.
 */
export function purgingSubthreadsOnDelete(
  store: ChannelStore,
  options: SubthreadPurgeOptions & {
    onError?: (error: unknown, channelId: string) => void;
  },
): ChannelStore {
  const onError =
    options.onError ??
    ((error, channelId) =>
      console.error(
        JSON.stringify({
          type: "subthread-purge-failed",
          channelId,
          error: String(error),
        }),
      ));
  return {
    ...store,
    async softDelete(actor, channelId, discardFailedStart) {
      const deleted = await store.softDelete(
        actor,
        channelId,
        discardFailedStart,
      );
      if (deleted) {
        try {
          await purgeConversationSubthreads(options, channelId);
        } catch (error) {
          onError(error, channelId);
        }
      }
      return deleted;
    },
  };
}
