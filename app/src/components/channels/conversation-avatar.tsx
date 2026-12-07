// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ChannelAvatar } from "@/components/channels/avatar";
import {
  type ConversationTurn,
  useColleagueState,
  waitingIn,
  waitingKeys,
  workingInRow,
} from "@/lib/agents/colleague-state";
import { approvalInboxOptions } from "@/lib/approvals";
import {
  type ChannelWork,
  channelListQueryOptions,
} from "@/lib/channels/queries";

/** Ce que la ligne de la conversation dit de son collègue, dans la liste en cache. */
type RowSignals = { working: boolean; busy?: boolean };

const NO_ROW: RowSignals = { working: false };

/**
 * Escouade (#86, spec 07) : la tête du collègue IA dans l'en-tête de la conversation, avec son état.
 *
 * Selon la table « état ← signal » (`colleague-state.ts`) :
 *
 * - attend une validation : une carte en attente avec son `botId` et le `threadId` de la
 *   conversation ;
 * - au travail, ou réfléchit : le tour de la conversation, que `ChannelChat` décrit (`turn`), ou
 *   ce que la barre latérale en dit : le `busy` et le `work` de sa ligne dans la liste en cache, et
 *   le `work` de la conversation. Une tâche programmée ou un relais dont il attend la réponse le
 *   montrent au travail ici aussi, comme un tour que ce montage n'a pas lancé (une conversation où
 *   l'on revient, un autre onglet, une livraison depuis la messagerie). Ce tour, la ligne le dit
 *   tant qu'elle garde son `busy` ; une relecture de la liste le lui fait perdre, celle que fait
 *   l'ouverture de la conversation comprise (`useMarkOpenChannelRead`). La jonction du fil le dit
 *   alors, une fois qu'elle sait qu'elle porte un tour en cours (`turn`, `joinCarries`) ;
 * - a fini : 30 secondes après la fin du travail, une fois la boîte relue sans carte pour lui.
 *
 * L'appelant la remonte quand la conversation change (`key`), pour qu'un collègue n'hérite pas du
 * « a fini » d'un autre. Le tour d'une autre conversation est ignoré pour la même raison.
 *
 * La boîte des validations est relue par l'annonce (`ColleagueAnnouncer`), et la liste par la barre
 * latérale : pas de minuteur ni de requête ici (`enabled: false`).
 *
 * Escouade (#539) : c'est la seule tête qui bouge tant que le collègue IA travaille, parce qu'elle
 * est l'indicateur d'état de la conversation ouverte (`data-colleague-live`, lu par `theme.css`).
 * Ailleurs, le mouvement s'arrête au bout de 5 s au plus (WCAG 2.2.2).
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
  const waiting = useQuery({
    ...approvalInboxOptions(),
    refetchInterval: false,
    select: waitingKeys,
  }).data;
  const row =
    useInfiniteQuery({
      ...channelListQueryOptions(),
      enabled: false,
      select: (data): RowSignals => {
        const found = data.pages
          .flatMap((page) => page.channels)
          .find((channel) => channel.id === channelId);
        return found
          ? { working: workingInRow(found), busy: found.busy }
          : NO_ROW;
      },
    }).data ?? NO_ROW;
  const ours = turn?.channelId === channelId ? turn : null;
  const state = useColleagueState({
    waiting:
      threadId !== undefined && waitingIn(waiting ?? [], threadId, agentIds),
    working: (ours?.working ?? false) || row.working || (work?.length ?? 0) > 0,
    thinking: ours?.thinking ?? false,
    busy: row.busy,
  });
  return (
    <div className="contents" data-colleague-live="">
      <ChannelAvatar participantIds={agentIds} size={size} state={state} />
    </div>
  );
}
