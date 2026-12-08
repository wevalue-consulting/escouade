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
import type { ReactNode } from "react";
import {
  ColleagueFace,
  type ColleagueState,
} from "@/components/agents/colleague-face";
import { VOICE_CHAT_ACTIVITY } from "@/lib/voice/archive";
import { useConversationColleague } from "./conversation-avatar";
import type { TranscriptItem } from "./tool-activity";

/** La taille de la tête devant une réponse. */
export const SPEAKER_FACE = 28;

/** Le collègue IA d'une conversation en tête-à-tête, tel que la personne le connaît. */
export type TranscriptSpeaker = {
  id: string;
  name: string;
  /** La graine de sa tête ; son identifiant s'il n'en a pas. */
  avatarSeed: string;
  /**
   * Où il en est, tel que l'écran de la conversation le calcule pour la tête de l'en-tête
   * (`useConversationColleague`) : son tour, mais aussi un relais ou une tâche programmée dont il
   * attend la réponse, et la réponse de la personne qu'il lit. Absent quand la conversation n'existe
   * pas encore : le fil le calcule alors de son propre tour, par le même calcul.
   */
  state?: ColleagueState;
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

type LiveSpeakerProps = {
  speaker: TranscriptSpeaker;
  busy: boolean;
  toolOpen: boolean;
  threadId?: string | undefined;
  stopped?: boolean;
};

/**
 * La tête de la réponse en cours, ou de la dernière : elle suit le collègue IA de la conversation,
 * comme la tête de l'en-tête et par le même calcul (`useConversationColleague`) :
 *
 * - une validation l'attend dans ce fil : il attend ;
 * - son tour est en cours : il travaille quand un appel d'outil attend son résultat, et réfléchit
 *   sinon ; un relais ou une tâche programmée dont il attend la réponse, ou la réponse de la
 *   personne qu'il lit : il travaille aussi ;
 * - le travail vient de finir : « a fini » pendant 30 secondes, une fois la boîte relue sans carte
 *   pour lui, puis au repos. Pas pour un tour qui s'est arrêté sans réponse : il n'a rien fini.
 *
 * L'écran de la conversation donne l'état (`speaker.state`). Sans lui, une conversation qui n'existe
 * pas encore, le fil le calcule de son propre tour (`busy`, `toolOpen`, `stopped`).
 */
export function LiveSpeaker(props: LiveSpeakerProps) {
  const { speaker } = props;
  if (speaker.state === undefined) return <OwnTurnSpeaker {...props} />;
  return (
    <SpeakerHeader
      name={speaker.name}
      seed={speaker.avatarSeed}
      state={speaker.state}
    />
  );
}

/** La tête d'un fil dont l'écran ne dit pas l'état : celui de son propre tour, même calcul. */
function OwnTurnSpeaker({
  speaker,
  busy,
  toolOpen,
  threadId,
  stopped = false,
}: LiveSpeakerProps) {
  const state = useConversationColleague({
    agentIds: [speaker.id],
    threadId,
    turn: {
      channelId: "",
      working: busy,
      thinking: busy && !toolOpen,
      stopped,
    },
  });
  return (
    <SpeakerHeader
      name={speaker.name}
      seed={speaker.avatarSeed}
      state={state}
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
