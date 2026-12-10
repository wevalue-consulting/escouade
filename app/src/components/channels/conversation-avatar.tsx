// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { ColleagueState } from "@/components/agents/colleague-face";
import { ChannelAvatar } from "@/components/channels/avatar";
import {
  attendSaReponse,
  type ConversationTurn,
  etatDevantSaQuestion,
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
 * - a fini : 30 secondes après la fin du travail, une fois la boîte relue sans carte pour lui ; pas
 *   s'il attend votre réponse à sa question (#787) : il est alors au repos, comme en groupe.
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
  size,
  ...conversation
}: ConversationColleague & { size: number }) {
  const state = useConversationColleague(conversation);
  return (
    <div className="contents" data-colleague-live="">
      <ChannelAvatar
        participantIds={conversation.agentIds}
        size={size}
        state={state}
      />
    </div>
  );
}

/** Ce qu'il faut savoir d'une conversation pour dire où en est son collègue IA. */
export type ConversationColleague = {
  /** Absente tant que la conversation n'existe pas : ni sa ligne ni son `work` ne comptent. */
  channelId?: string;
  agentIds: string[];
  /** Absent tant que la conversation n'est pas chargée. */
  threadId?: string | undefined;
  work?: readonly ChannelWork[] | undefined;
  /** Ce que `ChannelChat` a dit de son tour, ou `null` s'il n'a encore rien dit. */
  turn: ConversationTurn | null;
};

/**
 * L'état du collègue IA d'une conversation : celui que montrent la tête de l'en-tête
 * (`ConversationAvatar`) et, depuis #540, la tête de sa réponse en cours dans le fil
 * (`LiveSpeaker`). Un seul calcul pour les deux : pendant un relais ou une tâche programmée dont il
 * attend la réponse, ou pendant qu'il lit la réponse de la personne à sa question, les deux disent
 * « au travail », comme la ligne sous le fil (`ChannelWorkRows`, « lit votre réponse… »).
 *
 * Un tour arrêté sans réponse (`turn.stopped`) n'a rien fini : au repos plutôt que « a fini ».
 * L'arrêt ne vaut que pour la fin de ce tour : un relais ou une tâche programmée qui commence
 * ensuite, puis finit, dit « a fini » (`suiteDeLArret`).
 *
 * Escouade (#787) : un tour qui finit sur une question n'a rien fini non plus. Tant que la question
 * attend la personne dans cette conversation (`attendSaReponse`, lue dans la boîte que la fin du tour
 * fait relire), la tête est au repos plutôt que « a fini », comme celle d'une ligne de groupe.
 */
export function useConversationColleague({
  channelId,
  agentIds,
  threadId,
  work,
  turn,
}: ConversationColleague): ColleagueState {
  const waiting = useQuery({
    ...approvalInboxOptions(),
    refetchInterval: false,
    select: waitingKeys,
  }).data;
  const attend =
    useQuery({
      ...approvalInboxOptions(),
      refetchInterval: false,
      select: (inbox) => attendSaReponse(inbox, channelId, agentIds),
    }).data ?? false;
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
  const ours =
    turn !== null && (channelId === undefined || turn.channelId === channelId)
      ? turn
      : null;
  const working =
    (ours?.working ?? false) || row.working || (work?.length ?? 0) > 0;
  const state = useColleagueState({
    waiting:
      threadId !== undefined && waitingIn(waiting ?? [], threadId, agentIds),
    working,
    thinking: ours?.thinking ?? false,
    busy: row.busy,
  });
  // Lu pendant le rendu, comme la mémoire de la tête : pas une image de trop avec l'ancien arrêt.
  const [arret, setArret] = useState<Arret>("aucun");
  const suivant = suiteDeLArret(arret, ours?.stopped ?? false, working);
  if (suivant !== arret) setArret(suivant);
  const arrete = suivant === "tour" || suivant === "fini";
  return etatDevantSaQuestion(
    arrete && state === "done" ? "idle" : state,
    attend,
  );
}

/**
 * Où en est l'arrêt d'un tour, d'un rendu à l'autre :
 *
 * - `aucun` : le dernier tour ne s'est pas arrêté ;
 * - `tour` : il s'est arrêté, et le travail de ce tour n'a pas encore cessé ;
 * - `fini` : ce travail a cessé, rien n'a repris depuis : la tête est au repos, pas « a fini » ;
 * - `use` : un travail a repris depuis (un relais, une tâche programmée) : sa fin dit « a fini ».
 *
 * Le tour suivant de la conversation remet l'arrêt à `aucun`.
 */
export type Arret = "aucun" | "tour" | "fini" | "use";

export function suiteDeLArret(
  arret: Arret,
  stopped: boolean,
  working: boolean,
): Arret {
  if (!stopped) return "aucun";
  if (arret === "aucun") return working ? "tour" : "fini";
  if (arret === "tour" && !working) return "fini";
  if (arret === "fini" && working) return "use";
  return arret;
}
