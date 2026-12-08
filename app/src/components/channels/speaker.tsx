// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#540) : qui répond, dans la conversation. La tête du collègue IA (28 px) et son nom,
 * devant chaque réponse, en tête-à-tête comme en groupe : le produit n'a plus qu'une grammaire. Avant,
 * une réponse en tête-à-tête n'avait ni tête ni nom, et le seul repère était l'en-tête ; en groupe,
 * chaque réponse avait les deux (audit de forme du 7 décembre, F2).
 *
 * La tête suit l'état du tour : elle réfléchit, travaille, attend une validation, puis a fini
 * (`useColleagueState`). Seule la réponse en cours la fait bouger ; celles d'avant sont au repos. Ses
 * mouvements s'arrêtent d'eux-mêmes au bout de 5 s au plus, comme partout hors de l'en-tête (#539).
 *
 * LA TÊTE EST CACHÉE AUX LECTEURS D'ÉCRAN, LE NOM NON. Le nom écrit à côté dit qui répond ; la tête
 * le redirait. Son état n'est pas lu ici : la conversation est un journal (`role="log"`), qui lit ce
 * qui y change, et un état relu à chaque appel d'outil couvrirait la réponse. « Réflexion… » (une
 * région `status`) et les lignes d'outil le disent déjà en mots.
 */

import { answeredBy } from "@openbot/shared/handoff-markers";
import { QueryClientContext, useQuery } from "@tanstack/react-query";
import { type ReactNode, useContext } from "react";
import {
  ColleagueFace,
  type ColleagueState,
} from "@/components/agents/colleague-face";
import {
  useColleagueState,
  waitingIn,
  waitingKeys,
} from "@/lib/agents/colleague-state";
import { approvalInboxOptions } from "@/lib/approvals";
import { VOICE_CHAT_ACTIVITY } from "@/lib/voice/archive";
import { queryClient } from "@/query-client";
import type { TranscriptItem } from "./tool-activity";

/** La taille de la tête devant une réponse. */
export const SPEAKER_FACE = 28;

/** Le collègue IA d'une conversation en tête-à-tête, tel que la personne le connaît. */
export type TranscriptSpeaker = {
  id: string;
  name: string;
  /** La graine de sa tête ; son identifiant s'il n'en a pas. */
  avatarSeed: string;
};

/**
 * La tête et le nom de qui répond, sur une ligne, au-dessus de sa réponse. `detail` suit le nom dans
 * le même texte (« · réponse de Budget », dans un groupe) : lus ensemble, d'un trait.
 */
export function SpeakerHeader({
  name,
  seed,
  state = "idle",
  detail,
}: {
  name: string;
  seed: string;
  state?: ColleagueState;
  detail?: ReactNode;
}) {
  return (
    <div
      className="flex min-w-0 items-center gap-2 text-sm"
      data-slot="speaker"
      data-speaker-state={state}
    >
      <span aria-hidden="true" className="flex shrink-0">
        <ColleagueFace
          name={name}
          seed={seed}
          size={SPEAKER_FACE}
          state={state}
        />
      </span>
      <span className="min-w-0 truncate font-medium text-foreground">
        {name}
        {detail}
      </span>
    </div>
  );
}

/**
 * La tête de la réponse en cours, ou de la dernière : elle suit le tour de la conversation.
 *
 * - une validation l'attend : la boîte, lue dans le cache sans être relue d'ici (l'annonce et
 *   l'en-tête la relisent), dit une demande pour lui dans ce fil ;
 * - le tour est en cours (`busy`) : il travaille quand un appel d'outil attend son résultat
 *   (`toolOpen`), et réfléchit sinon ;
 * - le tour vient de finir : « a fini » pendant 30 secondes, une fois la boîte relue sans carte pour
 *   lui, puis au repos. Pas pour un tour qui s'est arrêté sans réponse (`stopped`) : il n'a rien
 *   fini.
 *
 * Les mêmes règles que la tête de l'en-tête (`ConversationAvatar`), par le même calcul.
 */
export function LiveSpeaker({
  speaker,
  busy,
  toolOpen,
  threadId,
  stopped = false,
}: {
  speaker: TranscriptSpeaker;
  busy: boolean;
  toolOpen: boolean;
  threadId?: string | undefined;
  stopped?: boolean;
}) {
  const keys = useQuery(
    { ...approvalInboxOptions(), enabled: false, select: waitingKeys },
    useContext(QueryClientContext) ?? queryClient,
  ).data;
  const state = useColleagueState({
    waiting:
      threadId !== undefined && waitingIn(keys ?? [], threadId, [speaker.id]),
    working: busy,
    thinking: !toolOpen,
  });
  return (
    <SpeakerHeader
      name={speaker.name}
      seed={speaker.avatarSeed}
      state={stopped && state === "done" ? "idle" : state}
    />
  );
}

/**
 * Qui parle sur une ligne du fil :
 *
 * - `personne` : la personne (son message, ses fichiers), ou une tâche programmée qui se déclenche ;
 * - `collegue` : le collègue IA de la conversation (sa réponse, ses étapes, son raisonnement, ce
 *   qu'il dessine) ;
 * - `autre` : un autre collègue IA, qui répond à une question qu'il lui a posée. Sa ligne porte sa
 *   propre tête et son propre nom (`answeredBy`) ;
 * - `evenement` : un appel vocal, où l'on a parlé tous les deux.
 */
export type Voix = "personne" | "collegue" | "autre" | "evenement";

export function voixDe(item: TranscriptItem): Voix {
  switch (item.kind) {
    case "text":
      if (item.role === "user") return "personne";
      return answeredBy(item.id) ? "autre" : "collegue";
    case "attachments":
      return "personne";
    case "activity":
      return item.message.activityType === VOICE_CHAT_ACTIVITY
        ? "evenement"
        : "collegue";
    case "tool":
    case "tools":
    case "reasoning":
      return "collegue";
  }
}

/**
 * Les lignes où le collègue IA de la conversation prend la parole : la première de chaque suite de
 * ses lignes. Après la personne, un appel vocal ou la réponse d'un autre collègue IA, sa ligne
 * suivante dit de nouveau qui parle ; ses étapes et ses phrases d'une même réponse, non.
 */
export function prisesDeParole(items: readonly TranscriptItem[]): Set<string> {
  const ids = new Set<string>();
  let avant: Voix | null = null;
  for (const item of items) {
    const voix = voixDe(item);
    if (voix === "collegue" && avant !== "collegue") ids.add(item.id);
    avant = voix;
  }
  return ids;
}

/**
 * Un appel d'outil de ces lignes attend encore son résultat : le collègue IA travaille, il ne
 * réfléchit pas. Le pendant, sur les lignes du fil, de `toolCallOpen` (`colleague-state.ts`).
 */
export function outilOuvert(items: readonly TranscriptItem[]): boolean {
  return items.some((item) =>
    item.kind === "tools"
      ? item.steps.some((step) => step.result === undefined)
      : item.kind === "tool" && item.result === undefined,
  );
}
