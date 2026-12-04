// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  readSubagentResult,
  SUBAGENT_TOOL,
  subagentThreadId,
} from "@openbot/shared/subagent";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import type { Database } from "../db/client";
import { channels, intelligenceChannelMappings } from "../db/schema/core";
import { groupBotThreads } from "../db/schema/group";
import { localThreads } from "../db/schema/threads";
import type { ChannelStore } from "./routes";

/**
 * Les fils de sous-agent et de consultation d'une conversation, et leur suppression avec elle.
 *
 * Un sous-agent, et une consultation qui passe par le même outil (`run_subagent`), tourne dans un fil
 * à lui, dont l'identifiant est dérivé de la conversation et de l'appel (`subagentThreadId`). Rien ne
 * le rattache à la conversation en base : on le retrouve sans migration, en relisant chaque fil de la
 * conversation. Chaque appel `run_subagent` donne son fil ; le résultat de l'appel le nomme aussi.
 * On lit les messages en base, et en mémoire ceux du run en cours et ses événements : un appel lancé
 * par un tour qui n'a pas fini n'est encore que là.
 *
 * Les fils d'une conversation : celui de chaque membre (`intelligence_channel_mappings`) et, dans un
 * canal de groupe, celui de chaque collègue pour chaque membre (`group_bot_threads`).
 *
 * Ce que la purge à la suppression ne peut pas voir, un sous-agent pas encore lancé ou dont le fil
 * n'est pas encore écrit, l'outil le rattrape (`agents/subagent.ts`, `deletedConversations`) : il
 * refuse de lancer un sous-agent dans une conversation supprimée, et efface le fil d'un sous-agent
 * qui finit après la suppression (`subagentGuard` ci-dessous).
 *
 * Garde-fous : on ne supprime qu'un fil du même propriétaire que le fil qui l'a lancé, jamais un fil
 * de conversation, et un fil nommé par un résultat doit porter le préfixe de son parent comme
 * `subagentThreadId` le lui donne. Un historique forgé ne fait donc supprimer ni le fil d'une autre
 * personne, ni une autre conversation.
 *
 * La conversation elle-même n'est pas touchée (suppression douce, `softDelete`), ni le registre
 * d'audit, qui garde ses entrées. La purge des comptes jetables (#125) appelle la même fonction.
 */

/** Ce que la purge demande au runner durable (`PostgresAgentRunner`), absent hors de ce mode. */
export type SubthreadMemory = {
  /** Un fil tenu en mémoire : propriétaire, messages, événements du run en cours. */
  peekThread(threadId: string):
    | {
        ownerId: string;
        messages: unknown[];
        currentEvents?: unknown[];
      }
    | undefined;
  /** Retire des fils de la mémoire et attend leurs écritures en file. */
  forgetThreads(threadIds: readonly string[]): Promise<void>;
};

export type SubthreadPurgeOptions = {
  database: Database;
  memory?: SubthreadMemory;
};

type Found = { toolCallIds: Set<string>; namedThreadIds: Set<string> };

/** Les appels `run_subagent` et les fils nommés par leurs résultats, dans des messages. */
function collectFromMessages(messages: readonly unknown[], found: Found) {
  const calls = new Set<string>();
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    const record = message as Record<string, unknown>;
    if (record.role !== "assistant" || !Array.isArray(record.toolCalls))
      continue;
    for (const call of record.toolCalls) {
      if (!call || typeof call !== "object") continue;
      const { id, function: fn } = call as {
        id?: unknown;
        function?: { name?: unknown };
      };
      if (typeof id === "string" && fn?.name === SUBAGENT_TOOL) {
        calls.add(id);
        found.toolCallIds.add(id);
      }
    }
  }
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    const record = message as Record<string, unknown>;
    if (
      record.role === "tool" &&
      typeof record.toolCallId === "string" &&
      calls.has(record.toolCallId) &&
      typeof record.content === "string"
    ) {
      const result = readSubagentResult(record.content);
      if (result) found.namedThreadIds.add(result.threadId);
    }
  }
}

/** Les mêmes, dans les événements AG-UI d'un run en cours. */
function collectFromEvents(events: readonly unknown[], found: Found) {
  const calls = new Set<string>();
  for (const event of events) {
    if (!event || typeof event !== "object") continue;
    const record = event as Record<string, unknown>;
    if (
      record.type === "TOOL_CALL_START" &&
      record.toolCallName === SUBAGENT_TOOL &&
      typeof record.toolCallId === "string"
    ) {
      calls.add(record.toolCallId);
      found.toolCallIds.add(record.toolCallId);
    }
  }
  for (const event of events) {
    if (!event || typeof event !== "object") continue;
    const record = event as Record<string, unknown>;
    if (
      record.type === "TOOL_CALL_RESULT" &&
      typeof record.toolCallId === "string" &&
      calls.has(record.toolCallId) &&
      typeof record.content === "string"
    ) {
      const result = readSubagentResult(record.content);
      if (result) found.namedThreadIds.add(result.threadId);
    }
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Les six premiers octets d'un UUID, que `subagentThreadId` reprend du parent. */
function prefixOf(threadId: string): string | null {
  return UUID.test(threadId)
    ? threadId.replaceAll("-", "").slice(0, 12).toLowerCase()
    : null;
}

/** Un fil nommé par un résultat ne compte que s'il porte le préfixe de son parent. */
function plausibleChild(parentThreadId: string, threadId: string): boolean {
  const parent = prefixOf(parentThreadId);
  if (parent === null) return true;
  return prefixOf(threadId) === parent;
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

/** Parmi ces fils, ceux qui sont des fils de conversation, de n'importe quelle conversation. */
async function conversationThreadsAmong(
  database: Database,
  threadIds: readonly string[],
): Promise<Set<string>> {
  if (threadIds.length === 0) return new Set();
  const [mapped, grouped] = await Promise.all([
    database
      .select({ threadId: intelligenceChannelMappings.threadId })
      .from(intelligenceChannelMappings)
      .where(inArray(intelligenceChannelMappings.threadId, [...threadIds])),
    database
      .select({ threadId: groupBotThreads.threadId })
      .from(groupBotThreads)
      .where(inArray(groupBotThreads.threadId, [...threadIds])),
  ]);
  return new Set([...mapped, ...grouped].map((row) => row.threadId));
}

/**
 * Les fils de sous-agent et de consultation d'une conversation, chacun avec le propriétaire du fil
 * qui l'a lancé.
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
    const calls: Found = { toolCallIds: new Set(), namedThreadIds: new Set() };
    collectFromMessages(
      [...(row?.messages ?? []), ...(live?.messages ?? [])],
      calls,
    );
    collectFromEvents(live?.currentEvents ?? [], calls);
    const derived = await Promise.all(
      [...calls.toolCallIds].map((toolCallId) =>
        subagentThreadId(parent.threadId, toolCallId),
      ),
    );
    const named = [...calls.namedThreadIds].filter((threadId) =>
      plausibleChild(parent.threadId, threadId),
    );
    for (const threadId of [...derived, ...named])
      if (!found.has(threadId)) found.set(threadId, ownerId);
  }
  const conversations = await conversationThreadsAmong(database, [
    ...found.keys(),
  ]);
  return [...found]
    .filter(([threadId]) => !conversations.has(threadId))
    .map(([threadId, ownerId]) => ({ threadId, ownerId }));
}

/**
 * Supprime des fils de sous-agent : de la mémoire du runner, puis de `local_threads` en une requête
 * (leurs runs suivent par cascade). Seuls ceux qui appartiennent à `ownerId` et ne sont pas des fils
 * de conversation. Renvoie les fils supprimés.
 *
 * Si la requête échoue après le retrait de la mémoire, les fils restent en base et reviendraient au
 * prochain démarrage ; l'erreur remonte à l'appelant, qui la journalise. Rien ne relance la purge en
 * v1.
 */
async function discardOwned(
  options: SubthreadPurgeOptions,
  threads: readonly { threadId: string; ownerId: string }[],
): Promise<string[]> {
  const { database, memory } = options;
  if (threads.length === 0) return [];
  const ids = threads.map((thread) => thread.threadId);
  const [stored, conversations] = await Promise.all([
    database
      .select({ id: localThreads.id, ownerId: localThreads.ownerId })
      .from(localThreads)
      .where(inArray(localThreads.id, ids)),
    conversationThreadsAmong(database, ids),
  ]);
  const storedOwner = new Map(stored.map((row) => [row.id, row.ownerId]));
  const kept = threads.filter(({ threadId, ownerId }) => {
    if (conversations.has(threadId)) return false;
    const inBase = storedOwner.get(threadId);
    const inMemory = memory?.peekThread(threadId)?.ownerId;
    if (inBase === undefined && inMemory === undefined) return false;
    return (
      (inBase === undefined || inBase === ownerId) &&
      (inMemory === undefined || inMemory === ownerId)
    );
  });
  if (kept.length === 0) return [];
  const keptIds = kept.map((thread) => thread.threadId);
  // D'abord la mémoire : plus rien ne sera écrit pour ces fils, puis la base.
  await memory?.forgetThreads(keptIds);
  const byOwner = new Map<string, string[]>();
  for (const { threadId, ownerId } of kept)
    byOwner.set(ownerId, [...(byOwner.get(ownerId) ?? []), threadId]);
  for (const [ownerId, threadIds] of byOwner)
    await database
      .delete(localThreads)
      .where(
        and(
          inArray(localThreads.id, threadIds),
          eq(localThreads.ownerId, ownerId),
        ),
      );
  return keptIds;
}

/**
 * Supprime du stockage des conversations les fils de sous-agent et de consultation d'une
 * conversation. Renvoie les fils supprimés.
 */
export async function purgeConversationSubthreads(
  options: SubthreadPurgeOptions,
  channelId: string,
): Promise<string[]> {
  return discardOwned(
    options,
    await subthreadsOfConversation(options, channelId),
  );
}

/** Le fil `threadId` est-il celui d'une conversation supprimée ? */
export async function conversationDeleted(
  database: Database,
  threadId: string,
): Promise<boolean> {
  const [mapped, grouped] = await Promise.all([
    database
      .select({ id: channels.id })
      .from(intelligenceChannelMappings)
      .innerJoin(
        channels,
        eq(channels.id, intelligenceChannelMappings.channelId),
      )
      .where(
        and(
          eq(intelligenceChannelMappings.threadId, threadId),
          isNotNull(channels.deletedAt),
        ),
      )
      .limit(1),
    database
      .select({ id: channels.id })
      .from(groupBotThreads)
      .innerJoin(channels, eq(channels.id, groupBotThreads.channelId))
      .where(
        and(
          eq(groupBotThreads.threadId, threadId),
          isNotNull(channels.deletedAt),
        ),
      )
      .limit(1),
  ]);
  return mapped.length + grouped.length > 0;
}

/**
 * Ce que l'outil `run_subagent` consulte (`deletedConversations` de `createSubagents`) : refuser
 * de lancer dans une conversation supprimée, et effacer le fil d'un sous-agent qui finit après.
 */
export function subagentGuard(options: SubthreadPurgeOptions) {
  return {
    deleted: (_ownerUserId: string, threadId: string) =>
      conversationDeleted(options.database, threadId),
    discard: async (ownerUserId: string, threadId: string) => {
      await discardOwned(options, [{ threadId, ownerId: ownerUserId }]);
    },
  };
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
