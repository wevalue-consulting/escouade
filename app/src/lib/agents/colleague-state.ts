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
 * | attend une validation | une demande `pending` de `GET /api/approvals` avec le `botId` du collègue et le `threadId` de la conversation ; pas les questions | idem, pour la conversation de la ligne |
 * | au travail | le tour en cours (`turnsInFlight`), repris par le serveur (`carryingOn`) ou porté par la jonction du fil (`joinCarries`), ou ce que la barre latérale en sait : le `busy` et le `work` de sa ligne, le `work` de la conversation | le drapeau `busy` de la conversation, ou toute entrée de son `work` |
 * | réfléchit | même marqueur ; animation `thinking` sans appel d'outil en cours, `working` pendant un appel | même marqueur |
 * | a fini | le dernier signal « au travail » vient de s'éteindre, et la boîte a été relue depuis sans carte pour lui (12 secondes d'attente au plus) : 30 secondes ; pas pour un `busy` perdu (`ColleagueSignals.busy`) | idem |
 *
 * Ordre quand plusieurs valent : attend une validation, puis au travail, puis a fini. « A fini » se
 * calcule ici et ne se garde pas : après un rechargement, le collègue est au repos.
 *
 * Escouade (#787) : une question qui attend la réponse de la personne n'est ni une validation ni une
 * fin. Dans la conversation, en tête-à-tête comme en groupe, la tête de son collègue est alors au
 * repos plutôt que « a fini » (`attendSaReponse`, `etatDevantSaQuestion`). De même dans la barre
 * latérale (#960, `askingKeys`).
 *
 * « Sans carte en attente » se vérifie : la fin du travail arrive par le socket ou par le tour, la
 * carte qui l'a peut-être arrêté par la boîte des validations, qui est relue juste après
 * (`use-channel-events.ts`, et la fin d'un tour dans `channel-chat.tsx`). Entre les deux, le collègue
 * reste au travail ; il n'a fini qu'une fois la boîte relue sans carte pour lui.
 *
 * Chaque règle est une fonction pure, testée sans écran ; `useColleagueState` n'y ajoute que les
 * minuteurs.
 */
import type { Message } from "@ag-ui/core";
import { QueryClientContext, useQuery } from "@tanstack/react-query";
import { useContext, useEffect, useState } from "react";
import type { ColleagueState } from "@/components/agents/colleague-face";
import { type ApprovalInboxData, approvalInboxOptions } from "@/lib/approvals";
import type { ChannelWork } from "@/lib/channels/queries";
import { unansweredToolCalls } from "@/lib/copilot/repair-history";
import { queryClient } from "@/query-client";

/** Combien de temps « a fini » s'affiche avant le retour au repos (spec 07, question 2). */
export const DONE_MS = 30_000;

/**
 * Combien de temps on attend au plus la relecture de la boîte après la fin du travail. Plus que les
 * 10 secondes de son minuteur : une boîte qu'on ne peut plus relire ne laisse pas un collègue au
 * travail pour toujours.
 */
export const SETTLE_MS = 12_000;

/** Les signaux d'un collègue à un instant donné. */
export type ColleagueSignals = {
  /** Une carte attend la validation de la personne. */
  waiting: boolean;
  /** Il travaille : un tour, une reprise après validation, un relais, une routine. */
  working: boolean;
  /** Au travail sans appel d'outil en cours : l'animation `thinking`, même marqueur. */
  thinking?: boolean;
  /**
   * Quand la boîte des validations a été lue pour la dernière fois (`dataUpdatedAt`). Absent, la fin
   * du travail vaut « a fini » tout de suite. `useColleagueState` le lit lui-même.
   */
  checkedAt?: number;
  /**
   * Le drapeau `busy` de la ligne de la conversation, tel que la liste en cache le porte : vrai ou
   * faux quand le socket l'a écrit, absent quand rien ne l'a écrit ou que la liste a été relue
   * depuis. Le serveur ne l'écrit dans la liste qu'à vrai, pour une conversation qui a du `work`,
   * jamais à faux : le `busy` d'un tour est un moment, pas un fait. Un `busy` qui passe de vrai à
   * absent n'est donc pas une fin dite, mais le plus souvent un signal perdu par une relecture de la
   * liste ; dans le doute, le collègue revient au repos sans « a fini », comme avant les marqueurs.
   */
  busy?: boolean;
};

/** Ce que la tête retient d'un rendu à l'autre. */
export type ColleagueMemory = {
  waiting: boolean;
  working: boolean;
  /** Le `busy` du dernier rendu (`ColleagueSignals.busy`). */
  busy?: boolean;
  /** Le travail s'est arrêté à cet instant ; la boîte n'a pas encore été relue depuis. */
  stoppedAt: number | null;
  /** « A fini » jusqu'à cet instant. */
  doneUntil: number | null;
};

/** La mémoire d'une tête qui apparaît : rien n'a fini, rien n'est en suspens. */
export function freshMemory(signals: ColleagueSignals): ColleagueMemory {
  return {
    waiting: signals.waiting,
    working: signals.working,
    busy: signals.busy,
    stoppedAt: null,
    doneUntil: null,
  };
}

/**
 * La mémoire après de nouveaux signaux, ou le temps qui passe.
 *
 * - Au travail, ou une carte attend : rien n'a fini.
 * - Le travail vient de s'arrêter : on attend que la boîte soit relue (`stoppedAt`), ou « a fini »
 *   tout de suite si l'appelant ne sait pas quand elle l'a été. Un arrêt qui n'en est pas un (le
 *   `busy` perdu d'une liste relue) revient au repos.
 * - La boîte est relue sans carte pour lui, ou elle tarde plus de `settleMs` : « a fini » pendant
 *   `doneMs`. Une carte arrivée entre-temps fait « attend une validation » (premier cas).
 * - Une carte validée sans reprise du travail ne fait pas « a fini » : il n'était pas au travail.
 *
 * Appliquée deux fois de suite aux mêmes signaux, elle rend la même mémoire.
 */
export function nextMemory(
  memory: ColleagueMemory,
  signals: ColleagueSignals,
  now: number,
  doneMs = DONE_MS,
  settleMs = SETTLE_MS,
): ColleagueMemory {
  const { waiting, working, checkedAt } = signals;
  const seen = { waiting, working, busy: signals.busy };
  if (waiting || working) return { ...seen, stoppedAt: null, doneUntil: null };
  if (memory.working && memory.busy === true && signals.busy === undefined) {
    return { ...seen, stoppedAt: null, doneUntil: null };
  }
  if (memory.working) {
    return checkedAt === undefined
      ? { ...seen, stoppedAt: null, doneUntil: now + doneMs }
      : { ...seen, stoppedAt: now, doneUntil: null };
  }
  if (
    memory.stoppedAt !== null &&
    ((checkedAt !== undefined && checkedAt > memory.stoppedAt) ||
      now >= memory.stoppedAt + settleMs)
  ) {
    return { ...seen, stoppedAt: null, doneUntil: now + doneMs };
  }
  if (memory.doneUntil !== null && now >= memory.doneUntil) {
    return { ...seen, stoppedAt: memory.stoppedAt, doneUntil: null };
  }
  return { ...seen, stoppedAt: memory.stoppedAt, doneUntil: memory.doneUntil };
}

/**
 * L'état montré : attend une validation, puis au travail (ou réfléchit, ou en attendant la
 * relecture de la boîte), puis a fini tant que `doneUntil` n'est pas passé, puis au repos.
 */
export function shownState(
  signals: ColleagueSignals,
  memory: ColleagueMemory,
  now: number,
): ColleagueState {
  if (signals.waiting) return "waiting";
  if (signals.working) return signals.thinking ? "thinking" : "working";
  if (memory.stoppedAt !== null) return "working";
  if (memory.doneUntil !== null && now < memory.doneUntil) return "done";
  return "idle";
}

function sameMemory(a: ColleagueMemory, b: ColleagueMemory): boolean {
  return (
    a.waiting === b.waiting &&
    a.working === b.working &&
    a.busy === b.busy &&
    a.stoppedAt === b.stoppedAt &&
    a.doneUntil === b.doneUntil
  );
}

/**
 * L'état d'un collègue d'après ses signaux, avec « a fini » pendant `doneMs` après la fin du travail.
 *
 * Le changement est lu pendant le rendu, pas dans un effet : sinon la tête passerait une image au
 * repos entre « au travail » et « a fini ». Un minuteur réveille la tête à l'échéance suivante (fin
 * de l'attente de la boîte, fin de « a fini »). Un composant qui change de collègue se remonte
 * (`key`), pour ne pas hériter du « a fini » d'un autre.
 *
 * L'heure de lecture de la boîte vient du cache, sans jamais la relire d'ici (`enabled: false`) :
 * c'est l'annonce qui la relit, et la fin d'un travail qui la fait relire. La tête n'en suit les
 * relectures que pendant qu'elle les attend : une barre latérale de lignes au repos ne se redessine
 * pas à chaque lecture de la boîte.
 *
 * Escouade (#540) : `inbox: false` pour un collègue IA dont l'attente d'une validation se lit
 * ailleurs que dans la boîte (la ligne d'un groupe porte son statut `waiting`), ou qui n'en attend
 * jamais (un spécialiste consulté rend la main au lieu de demander) : « a fini » vient alors dès la
 * fin du travail, sans attendre une relecture de la boîte que rien ne déclencherait. La boîte est
 * lue par le client du contexte, ou celui de l'app : une ligne d'outil dessinée sans fournisseur de
 * requêtes, comme dans des tests, ne casse pas pour autant.
 */
export function useColleagueState(
  signals: ColleagueSignals,
  { doneMs = DONE_MS, settleMs = SETTLE_MS, inbox = true } = {},
): ColleagueState {
  const [memory, setMemory] = useState(() => freshMemory(signals));
  // Seulement pour redessiner la tête à l'échéance : la mémoire se recalcule alors au rendu.
  const [, setWakes] = useState(0);
  const settling =
    inbox &&
    (memory.stoppedAt !== null ||
      (memory.working && !signals.working && !signals.waiting));
  const readAt = useQuery(
    {
      ...approvalInboxOptions(),
      enabled: false,
      notifyOnChangeProps: settling ? ["dataUpdatedAt"] : [],
    },
    useContext(QueryClientContext) ?? queryClient,
  ).dataUpdatedAt;
  const read = {
    ...signals,
    checkedAt: inbox ? (signals.checkedAt ?? readAt) : signals.checkedAt,
  };
  const now = Date.now();
  let current = memory;
  const next = nextMemory(memory, read, now, doneMs, settleMs);
  if (!sameMemory(next, memory)) {
    current = next;
    setMemory(next);
  }
  const wakeAt =
    current.stoppedAt !== null
      ? current.stoppedAt + settleMs
      : current.doneUntil;
  useEffect(() => {
    if (wakeAt === null) return;
    let timer: ReturnType<typeof setTimeout>;
    // Réveillé un peu tôt, il se rendort pour le reste : sinon la tête resterait sur l'ancien état.
    const wake = () => {
      const left = wakeAt - Date.now();
      if (left > 0) timer = setTimeout(wake, left);
      else setWakes((count) => count + 1);
    };
    timer = setTimeout(wake, Math.max(0, wakeAt - Date.now()));
    return () => clearTimeout(timer);
  }, [wakeAt]);
  return shownState(read, current, now);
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
 * Escouade (#787) : l'un de ces collègues attend la réponse de la personne à une question, dans
 * cette conversation. Une question ouverte de la boîte, posée ici (`channelId`), par lui ou par un
 * collègue IA à qui il a passé le relais (`conversationBotId`, #698) : celle que la conversation
 * montre au-dessus de la saisie. Une conversation qui n'existe pas encore n'en a pas.
 */
export function attendSaReponse(
  inbox: ApprovalInboxData | undefined,
  channelId: string | undefined,
  botIds: readonly string[],
): boolean {
  if (channelId === undefined) return false;
  return (inbox?.questions ?? []).some(
    (question) =>
      question.channelId === channelId &&
      botIds.includes(question.conversationBotId ?? question.botId),
  );
}

/**
 * Escouade (#960) : les questions ouvertes de la boîte, pour toutes les lignes de la barre latérale :
 * qui attend une réponse, et dans quelle conversation (`waitingKey`, sur le `channelId`). La même
 * lecture que `attendSaReponse`, en tableau trié pour la même raison que `waitingKeys`. Une ligne de
 * groupe la lit par `waitingIn`.
 */
export function askingKeys(inbox: ApprovalInboxData | undefined): string[] {
  const keys = new Set<string>();
  for (const question of inbox?.questions ?? [])
    if (question.channelId !== undefined)
      keys.add(
        waitingKey(
          question.channelId,
          question.conversationBotId ?? question.botId,
        ),
      );
  return [...keys].sort();
}

/**
 * Escouade (#960) : ce collègue attend une réponse dans l'un de ses sujets, pour sa ligne de la barre
 * latérale, qui les réunit. Elle ne parle pas des groupes : une question posée dans l'un de ceux-ci
 * (`groupIds`) compte pour la ligne du groupe.
 */
export function asksInSubjects(
  keys: readonly string[],
  botId: string,
  groupIds: readonly string[],
): boolean {
  return keys.some((key) => {
    const cut = key.indexOf(SEPARATOR);
    return (
      key.slice(cut + 1) === botId && !groupIds.includes(key.slice(0, cut))
    );
  });
}

/**
 * Escouade (#787, spec 07 §2) : un collègue qui attend votre réponse à sa question n'a rien fini, et
 * il n'attend pas une validation : sa tête est au repos, en tête-à-tête comme en groupe. Seul « a
 * fini » cède ; au travail, ou devant une validation, il le reste.
 */
export function etatDevantSaQuestion(
  state: ColleagueState,
  attend: boolean,
): ColleagueState {
  return attend && state === "done" ? "idle" : state;
}

/**
 * Au travail, vu de la barre latérale : le drapeau `busy` de la conversation, tel que la liste le
 * rend. Le serveur le dit vrai dès que la conversation a du `work` (relais, routine), et le socket
 * le donne à part : les deux comptent, comme pour « En cours » à côté. Un relais nomme le collègue
 * interrogé, pas celui de la conversation, qui attend sa réponse : il est au travail lui aussi.
 */
export function workingInRow(channel: {
  busy?: boolean;
  work?: readonly ChannelWork[];
}): boolean {
  return (channel.busy ?? false) || (channel.work?.length ?? 0) > 0;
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
  /**
   * Escouade (#540) : le dernier tour s'est arrêté sans réponse, sur une erreur (une panne, un refus)
   * ou par la personne (« Arrêter le collègue IA ») : il n'a rien fini, sa tête revient au repos au
   * lieu de dire « a fini ». Pour la fin de ce tour seulement (`suiteDeLArret`).
   */
  stopped?: boolean;
};

/**
 * Au travail et réfléchit, vus de la conversation : le tour de la conversation est en cours dans ce
 * navigateur (`turnsInFlight`), repris par le serveur après une validation (`carryingOn`), ou porté
 * par la jonction du fil, qui rejoint un tour que le collègue n'a pas fini (`joinCarries`). Pendant
 * le tour, `thinking` tant qu'aucun appel d'outil n'attend son résultat.
 */
export function conversationTurn({
  turnsInFlight,
  carryingOn,
  joinCarries = false,
  messages,
}: {
  turnsInFlight: number;
  carryingOn: boolean;
  /**
   * La jonction du fil porte un tour en cours (`onAnswering` de `joinWithin`), jusqu'à sa fin. Pas
   * `agent.isRunning`, vrai aussi le temps de rejoindre un fil au repos.
   */
  joinCarries?: boolean;
  messages: ReadonlyArray<Message>;
}): { working: boolean; thinking: boolean } {
  const working = turnsInFlight > 0 || carryingOn || joinCarries;
  return { working, thinking: working && !toolCallOpen(messages) };
}
