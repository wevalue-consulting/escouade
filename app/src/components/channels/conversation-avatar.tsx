// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { useQuery } from "@tanstack/react-query";
import { ChannelAvatar } from "@/components/channels/avatar";
import {
  type ConversationTurn,
  useColleagueState,
  waitingIn,
  waitingKeys,
} from "@/lib/agents/colleague-state";
import { approvalInboxOptions } from "@/lib/approvals";
import type { ChannelWork } from "@/lib/channels/queries";

/**
 * Escouade (#86, spec 07) : la tête du collègue IA dans l'en-tête de la conversation, avec son état.
 *
 * Selon la table « état ← signal » (`colleague-state.ts`) :
 *
 * - attend une validation : une carte en attente avec son `botId` et le `threadId` de la
 *   conversation ;
 * - au travail, ou réfléchit : le tour de la conversation, que `ChannelChat` décrit (`turn`), ou
 *   une entrée de `work` qui le nomme, comme dans la barre latérale : une tâche programmée qui
 *   tourne dans la conversation ouverte le montre au travail ici aussi ;
 * - a fini : 30 secondes après la fin du travail.
 *
 * L'appelant la remonte quand la conversation change (`key`), pour qu'un collègue n'hérite pas du
 * « a fini » d'un autre. Le tour d'une autre conversation est ignoré pour la même raison.
 *
 * La boîte des validations est relue par l'annonce (`ColleagueAnnouncer`) : pas de minuteur ici.
 */
export function ConversationAvatar({
  channelId,
  agentIds,
  threadId,
  work,
  turn,
  size,
}: {
  channelId: string;
  agentIds: string[];
  /** Absent tant que la conversation n'est pas chargée. */
  threadId?: string;
  work?: readonly ChannelWork[];
  /** Ce que `ChannelChat` a dit de son tour, ou `null` s'il n'a encore rien dit. */
  turn: ConversationTurn | null;
  size: number;
}) {
  const keys = useQuery({
    ...approvalInboxOptions(),
    refetchInterval: false,
    select: waitingKeys,
  }).data;
  const ours = turn?.channelId === channelId ? turn : null;
  const state = useColleagueState({
    waiting:
      threadId !== undefined && waitingIn(keys ?? [], threadId, agentIds),
    working:
      (ours?.working ?? false) ||
      (work ?? []).some((entry) => agentIds.includes(entry.botId)),
    thinking: ours?.thinking ?? false,
  });
  return <ChannelAvatar participantIds={agentIds} size={size} state={state} />;
}
