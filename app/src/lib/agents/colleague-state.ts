// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#86, spec 07, §2) : l'état d'un collègue IA, tiré des signaux que le navigateur a déjà.
 *
 * Rien ne s'ajoute au serveur, qui ne connaît que les relais et les routines (`ChannelWork`). La
 * table « état ← signal » de la spec, ligne par ligne :
 *
 * | État | Dans la conversation | Dans la barre latérale |
 * |---|---|---|
 * | attend une validation | une carte en attente de `GET /api/approvals` avec le `botId` du collègue et le `threadId` de la conversation | idem, pour la conversation de la ligne |
 * | au travail | le tour en cours (`turnsInFlight`) ou repris par le serveur (`carryingOn`) | le drapeau `busy`, ou une entrée de `work` qui nomme le collègue |
 * | réfléchit | même marqueur ; animation `thinking` sans appel d'outil en cours, `working` pendant un appel | même marqueur |
 * | a fini | le dernier signal « au travail » vient de s'éteindre sans carte en attente : 30 secondes | idem |
 *
 * Ordre quand plusieurs valent : attend une validation, puis au travail, puis a fini. « A fini » se
 * calcule ici et ne se garde pas : après un rechargement, le collègue est au repos.
 *
 * Chaque règle est une fonction pure, testée sans écran ; `useColleagueState` n'y ajoute que le
 * minuteur des 30 secondes.
 */
import type { Message } from "@ag-ui/core";
import { useEffect, useState } from "react";
import type { ColleagueState } from "@/components/agents/colleague-face";
import type { ApprovalInboxData } from "@/lib/approvals";
import type { ChannelWork } from "@/lib/channels/queries";
import { unansweredToolCalls } from "@/lib/copilot/repair-history";

/** Combien de temps « a fini » s'affiche avant le retour au repos (spec 07, question 2). */
export const DONE_MS = 30_000;

/** Les signaux d'un collègue à un instant donné. */
export type ColleagueSignals = {
  /** Une carte attend la validation de la personne. */
  waiting: boolean;
  /** Il travaille : un tour, une reprise après validation, un relais, une routine. */
  working: boolean;
  /** Au travail sans appel d'outil en cours : l'animation `thinking`, même marqueur. */
  thinking?: boolean;
};

/**
 * L'état montré : attend une validation, puis au travail (ou réfléchit), puis a fini tant que
 * `doneUntil` n'est pas passé, puis au repos.
 */
export function shownState(
  signals: ColleagueSignals,
  doneUntil: number | null,
  now: number,
): ColleagueState {
  if (signals.waiting) return "waiting";
  if (signals.working) return signals.thinking ? "thinking" : "working";
  if (doneUntil !== null && now < doneUntil) return "done";
  return "idle";
}

/**
 * Jusqu'à quand « a fini » vaut, après un changement de signaux.
 *
 * Le dernier signal « au travail » vient de s'éteindre sans carte en attente : 30 secondes à partir
 * de maintenant. Un collègue qui se remet au travail, ou qu'une carte arrête, n'a pas fini. Une carte
 * validée sans reprise du travail ne fait pas « a fini » : il n'était pas au travail juste avant.
 */
export function doneUntilAfter(
  before: ColleagueSignals,
  after: ColleagueSignals,
  doneUntil: number | null,
  now: number,
  doneMs = DONE_MS,
): number | null {
  if (after.waiting || after.working) return null;
  if (before.working) return now + doneMs;
  return doneUntil;
}

/**
 * L'état d'un collègue d'après ses signaux, avec « a fini » pendant `doneMs` après la fin du travail.
 *
 * Le changement est lu pendant le rendu, pas dans un effet : sinon la tête passerait une image au
 * repos entre « au travail » et « a fini ». Un composant qui change de collègue se remonte (`key`),
 * pour ne pas hériter du « a fini » d'un autre.
 */
export function useColleagueState(
  signals: ColleagueSignals,
  doneMs = DONE_MS,
): ColleagueState {
  const { waiting, working } = signals;
  const [seen, setSeen] = useState({ waiting, working });
  const [doneUntil, setDoneUntil] = useState<number | null>(null);
  let until = doneUntil;
  if (seen.waiting !== waiting || seen.working !== working) {
    until = doneUntilAfter(seen, signals, doneUntil, Date.now(), doneMs);
    setSeen({ waiting, working });
    setDoneUntil(until);
  }
  useEffect(() => {
    if (doneUntil === null) return;
    const timer = setTimeout(
      () => setDoneUntil(null),
      Math.max(0, doneUntil - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [doneUntil]);
  return shownState(signals, until, Date.now());
}

/** Entre la conversation et le collègue dans une clé : aucun identifiant n'a de saut de ligne. */
const SEPARATOR = "\n";

/** La clé d'un collègue dans une conversation. */
export function waitingKey(threadId: string, botId: string): string {
  return `${threadId}${SEPARATOR}${botId}`;
}

/**
 * Les collègues qu'une carte en attente arrête, conversation par conversation : les clés
 * `waitingKey` des demandes `pending` de la boîte des validations, triées.
 *
 * Un tableau trié de chaînes plutôt qu'un ensemble, pour que React Query garde la même référence
 * tant que rien ne change (partage structurel) et qu'une ligne mémorisée ne se redessine pas. Les
 * questions de la boîte n'y sont pas : la spec parle d'une validation, et une question n'en est pas
 * une.
 */
export function waitingKeys(inbox: ApprovalInboxData | undefined): string[] {
  const keys = new Set<string>();
  for (const request of inbox?.requests ?? [])
    if (request.status === "pending")
      keys.add(waitingKey(request.action.threadId, request.action.botId));
  return [...keys].sort();
}

/**
 * Les collègues qui viennent de passer à « attend votre validation » : ceux d'une clé qui n'y était
 * pas, chacun une fois, dans l'ordre des clés. Ce que l'annonce dit (`ColleagueAnnouncer`).
 */
export function newlyWaiting(
  before: readonly string[],
  after: readonly string[],
): string[] {
  const bots = new Set<string>();
  for (const key of after)
    if (!before.includes(key)) bots.add(key.slice(key.indexOf(SEPARATOR) + 1));
  return [...bots];
}

/** Une carte attend la validation de la personne pour l'un de ces collègues, dans cette conversation. */
export function waitingIn(
  keys: readonly string[],
  threadId: string,
  botIds: readonly string[],
): boolean {
  return botIds.some((botId) => keys.includes(waitingKey(threadId, botId)));
}

/**
 * Au travail, vu de la barre latérale : le drapeau `busy` de la conversation, ou une entrée de
 * `work` (relais, routine) qui nomme l'un de ses collègues.
 */
export function workingInRow(channel: {
  busy?: boolean;
  work?: readonly ChannelWork[];
  agentIds: readonly string[];
}): boolean {
  return (
    (channel.busy ?? false) ||
    (channel.work ?? []).some((entry) => channel.agentIds.includes(entry.botId))
  );
}

/**
 * Un appel d'outil du tour en cours attend encore son résultat : les appels écrits depuis le dernier
 * message de la personne, auxquels rien n'a encore répondu. Un appel resté sans réponse dans un tour
 * plus ancien ne compte pas : il ne dit rien du tour qui tourne.
 */
export function toolCallOpen(messages: ReadonlyArray<Message>): boolean {
  let start = 0;
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]?.role === "user") {
      start = index + 1;
      break;
    }
  }
  return unansweredToolCalls(messages.slice(start)).size > 0;
}

/** Ce que la conversation dit de son tour à l'en-tête, pour la tête de son collègue IA. */
export type ConversationTurn = {
  channelId: string;
  working: boolean;
  thinking: boolean;
};

/**
 * Au travail et réfléchit, vus de la conversation : le tour de la conversation est en cours dans ce
 * navigateur (`turnsInFlight`), ou repris par le serveur après une validation (`carryingOn`). Pendant
 * le tour, `thinking` tant qu'aucun appel d'outil n'attend son résultat.
 */
export function conversationTurn({
  turnsInFlight,
  carryingOn,
  messages,
}: {
  turnsInFlight: number;
  carryingOn: boolean;
  messages: ReadonlyArray<Message>;
}): { working: boolean; thinking: boolean } {
  const working = turnsInFlight > 0 || carryingOn;
  return { working, thinking: working && !toolCallOpen(messages) };
}
