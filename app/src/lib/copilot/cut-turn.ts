// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { Message } from "@ag-ui/core";
import type { AbstractAgent } from "@copilotkit/react-core/v2";
import type { RefusalPlace } from "@openbot/shared/provider-refusal";
import { tryClient } from "@/lib/client";
import { t } from "@/lib/i18n";
import { isOnline } from "@/lib/online";
import { followLastRun } from "./stopped-turn";
import {
  SILENCE_MS as LINE_SILENCE_MS,
  type Line,
  listenToLines,
} from "./stream-line";

/**
 * Escouade (#2117) : ce que le serveur a reçu d'un tour dont la liaison a été coupée.
 *
 * Le navigateur ne sait pas si la demande est arrivée avant la coupure. Le serveur, si : il finit le
 * tour sans cet écran. La lecture des messages ne suffit pas, car elle ne rend que les tours finis :
 * une demande en cours n'y est pas. La reprise du fil (`agent/connect`), la même qu'à l'ouverture
 * d'une conversation, rejoue les tours finis, puis le tour en cours avec la demande qui l'a lancé, et
 * le suit jusqu'à sa fin. La demande s'y reconnaît à son identifiant, jamais à son texte. Une relance
 * (« Réessayer ») garde celui de la demande, déjà enregistrée : elle se reconnaît au `runId` de son run,
 * que la reprise rejoue, tour fini compris.
 *
 * SUR UNE COPIE DE L'AGENT. La reprise vide d'abord les messages de l'agent qui la fait : sur celui de
 * l'écran, la conversation disparaîtrait un instant, avec la demande si le serveur ne l'a pas.
 */

/** Une reprise ouverte qui ne dit rien pendant ce temps est abandonnée, puis redemandée. */
const SILENCE_MS = 10_000;
/** À quel rythme une reprise en cours regarde si l'écran l'attend encore. */
const WATCH_MS = 500;
/** Les attentes entre deux questions au serveur. La dernière se répète. */
const ASK_AGAIN_MS = [500, 1000, 2000, 3000];
/** Hors ligne, rien n'est demandé : seul le retour du réseau change la suite. */
const OFFLINE_MS = 1000;
/**
 * Une demande absente l'est deux fois, à cet écart. Arrivée juste avant la coupure, elle n'est dans
 * le fil qu'une fois le tour préparé.
 */
export const ABSENT_AGAIN_MS = 3000;

/**
 * Combien de réponses en erreur avant de renoncer à vérifier. Une liaison coupée n'en est pas une :
 * rien n'a répondu, l'attente continue.
 *
 * - {@link AWAY} : ce que répond un proxy pendant que le serveur redémarre, ou un serveur dont la base
 *   n'est pas prête. Une question toutes les 3 s : environ 3 min, plus qu'une mise à jour ordinaire
 *   (une à deux minutes).
 * - Toute autre erreur (404, 500) ne passe pas avec le temps : 5 réponses, une dizaine de secondes.
 */
const AWAY = new Set([429, 502, 503, 504]);
export const MAX_AWAY = 60;
export const MAX_REFUSED = 5;

/** Compte les réponses en erreur du serveur, jusqu'à une vérification entière. */
export function refusals() {
  let away = 0;
  let refused = 0;
  return {
    add: (status: number) => {
      if (AWAY.has(status)) away++;
      else refused++;
    },
    clear: () => {
      away = 0;
      refused = 0;
    },
    tooMany: () => away >= MAX_AWAY || refused >= MAX_REFUSED,
  };
}

export type CutNotice = "asking" | "following";

export function cutNotice(notice: CutNotice): string {
  return notice === "asking"
    ? t(
        "La connexion a été coupée. Votre message est peut-être déjà arrivé : ne le renvoyez pas. La vérification se fera dès que le serveur répondra.",
        "The connection was cut. Your message may already have arrived, so don't send it again. This will be checked as soon as the server answers.",
      )
    : t(
        "Votre message est bien arrivé. La réponse continue et s'affiche ici.",
        "Your message did arrive. The answer is carrying on and shows here.",
      );
}

/** Le serveur n'a pas la demande, et rien ne dit qu'il l'ait jamais eue. */
export const notReceived = () =>
  t(
    "Votre message n'est pas arrivé au serveur. S'il est revenu dans la zone de saisie, il est placé devant ce que vous avez écrit depuis : relisez avant d'envoyer.",
    "Your message didn't reach the server. If it's back in the message box, it's in front of anything you wrote since, so read it over before you send.",
  );

/** Le serveur avait commencé à répondre, et n'a plus rien : arrêté pendant le tour. */
export const notKept = () =>
  t(
    "Le serveur n'a gardé ni votre message ni la réponse. Ce que le collègue IA avait commencé est peut-être déjà fait : vérifiez avant de renvoyer votre message.",
    "The server kept neither your message nor the answer. What the Bot had started may already be done, so check before you send your message again.",
  );

/** La relance n'est jamais arrivée : l'ancienne réponse, s'il y en a une, est toujours celle du fil. */
export const retryNotReceived = () =>
  t(
    "Votre nouvelle tentative n'est pas arrivée au serveur : rien n'a changé dans la conversation. Réessayez.",
    "Your retry didn't reach the server, so nothing changed in the conversation. Try again.",
  );

/** La relance avait commencé, et le serveur n'en a plus rien. */
export const retryNotKept = () =>
  t(
    "Le serveur n'a pas gardé la nouvelle réponse. Ce que le collègue IA avait commencé est peut-être déjà fait : vérifiez avant de réessayer.",
    "The server didn't keep the new answer. What the Bot had started may already be done, so check before you try again.",
  );

/** Le serveur répond, mais par des erreurs. `onlyHere` : les mots ne sont plus qu'à l'écran. */
export const notChecked = (onlyHere: boolean) =>
  onlyHere
    ? t(
        "Impossible de vérifier si votre message est arrivé : c'est possible. Copiez-le ici, puis rechargez la conversation pour le voir. S'il n'y est pas, il n'est enregistré nulle part ailleurs.",
        "Couldn't check whether your message arrived. It may have. Copy it from here, then reload the conversation to see. If it isn't there, it isn't saved anywhere else.",
      )
    : t(
        "Impossible de vérifier si votre message est arrivé : c'est possible. Rechargez la conversation pour le voir.",
        "Couldn't check whether your message arrived. It may have. Reload the conversation to see.",
      );

/** Escouade (#2118) : arrêté sur une liaison morte, sans que le serveur ait pu le confirmer. */
export const stopNotConfirmed = () =>
  t(
    "Le serveur n'a pas pu être joint : l'arrêt n'est pas confirmé, et le collègue IA travaille peut-être encore. L'arrêt lui sera redemandé dès que le serveur répondra.",
    "The server couldn't be reached, so the stop isn't confirmed and the Bot may still be working. The stop will be asked for again as soon as the server answers.",
  );

/** Escouade (#2118) : arrêté avant que le serveur n'ait lancé le tour, qu'il lancera peut-être. */
export const stopNotYetHeard = () =>
  t(
    "L'arrêt n'est pas encore confirmé : le serveur prépare peut-être encore la réponse. L'arrêt lui est redemandé tant que le collègue IA peut commencer.",
    "The stop isn't confirmed yet, because the server may still be preparing the answer. The stop keeps being asked for as long as the Bot may still start.",
  );

/** Escouade (#2118) : arrêté avant que la demande n'atteigne le serveur. */
export const stoppedNotReceived = () =>
  t(
    "Votre message n'est pas arrivé au serveur avant l'arrêt. Il partira avec votre prochain message, ou si vous réessayez.",
    "Your message didn't reach the server before the stop. It will go with your next message, or if you try again.",
  );

/** Au-delà, l'arrêt demandé est tenu pour perdu, et redemandé. */
const STOP_ANSWER_MS = 4_000;

/**
 * Escouade (#2118) : demande au serveur d'arrêter ce run. Le run est nommé : redemandé plus tard,
 * l'arrêt n'atteint jamais le tour suivant.
 *
 * - `true` : il l'arrête.
 * - `false` : ce run ne tourne pas. Fini, déjà en train de s'arrêter, ou PAS ENCORE COMMENCÉ : le
 *   serveur le lancera alors quand même, et seul l'appelant sait lequel est possible.
 * - `null` : il n'a pas répondu, ou par une panne passagère.
 */
export async function stopOnServer(
  agentId: string,
  threadId: string,
  runId: string | null,
): Promise<boolean | null> {
  try {
    const response = await tryClient(
      `/api/copilotkit/agent/${encodeURIComponent(agentId)}/stop/${encodeURIComponent(threadId)}`,
      {
        method: "POST",
        body: runId === null ? {} : { runId },
        signal: AbortSignal.timeout(STOP_ANSWER_MS),
      },
    );
    if (response.status >= 500 || response.status === 429) return null;
    const said: unknown = await response.json().catch(() => null);
    return (said as { stopped?: unknown } | null)?.stopped === true;
  } catch {
    return null;
  }
}

/** Attend avant la question suivante au serveur. Le retour du réseau n'attend pas. */
export async function beforeAskingAgain(asked: number): Promise<void> {
  const delayMs = isOnline()
    ? (ASK_AGAIN_MS[Math.min(asked, ASK_AGAIN_MS.length) - 1] ?? 0)
    : OFFLINE_MS;
  await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      window.removeEventListener("online", done);
      resolve();
    };
    const timer = setTimeout(done, delayMs);
    window.addEventListener("online", done);
  });
}

export type ServerTurn = {
  /** La demande, ou sa relance, est dans le fil du serveur, tour en cours compris. */
  received: boolean;
  /** La demande et ce que ce tour a répondu, sans la réponse qu'une relance remplace. */
  messages: Message[];
  /** Pourquoi le dernier tour du fil a échoué, ou null. */
  failure: string | null;
  /** Le dernier tour s'est arrêté sur une décision de la personne. */
  waiting: boolean;
};

/**
 * Demande au serveur ce qu'il a de cette demande, et suit sa réponse jusqu'au bout si elle continue.
 * `null` quand il n'a pas pu le dire, ou que plus personne n'attend.
 */
export async function askWhatServerHas({
  agent,
  requestId,
  runId,
  again,
  place,
  onFollowing,
  onRefused,
  onSilent,
  abandoned,
}: {
  agent: AbstractAgent;
  requestId: string;
  /** Le premier run du tour, sous l'identifiant que ce navigateur lui a donné. */
  runId: string | null;
  /** Une relance : sa demande était déjà dans le fil, seul son run dit si elle est arrivée. */
  again: boolean;
  place: RefusalPlace;
  /** La demande et ce qui la suit, à chaque changement, tant que le tour continue. */
  onFollowing: (messages: Message[]) => void;
  /** Le serveur a répondu par une erreur, et laquelle. */
  onRefused: (status: number) => void;
  /** Escouade (#2118) : la reprise elle-même s'est tue. À redemander, sans que rien soit perdu. */
  onSilent?: () => void;
  /** `heardAt` : quand la reprise a reçu quelque chose pour la dernière fois. */
  abandoned: (heardAt: number) => boolean;
}): Promise<ServerTurn | null> {
  const copy = agent.clone() as AbstractAgent;
  const lastRun = followLastRun(copy, place);
  let heard = false;
  let broken = false;
  let waiting = false;
  let status: number | undefined;
  /** Ce que la reprise portait quand le run de ce tour a commencé, une fois qu'il est vu. */
  let before: Set<string> | null = null;
  const received = () =>
    again
      ? before !== null
      : copy.messages.some((message) => message.id === requestId);
  const ofThisTurn = (messages: readonly Message[]) =>
    messages
      .slice(messages.findIndex((message) => message.id === requestId))
      .filter(({ id }) => id === requestId || !before?.has(id));
  const failed = (error: unknown) => {
    broken = true;
    const said = (error as { status?: unknown } | undefined)?.status;
    if (typeof said === "number") status = said;
  };
  const give = () => {
    broken = true;
    void copy.detachActiveRun().catch(() => undefined);
  };
  const subscription = copy.subscribe({
    onEvent: () => {
      heard = true;
    },
    onRunStartedEvent: ({ event, messages }) => {
      waiting = false;
      if (before === null && runId !== null && isRun(event, runId))
        before = new Set(messages.map(({ id }) => id));
    },
    onRunFinishedEvent: ({ event }) => {
      waiting =
        (event as { outcome?: { type?: unknown } }).outcome?.type ===
        "interrupt";
    },
    onRunFailed: ({ error }) => failed(error),
    onMessagesChanged: ({ messages }) => {
      if (
        lastRun.running() &&
        (!again || before !== null) &&
        messages.some((message) => message.id === requestId)
      )
        onFollowing(ofThisTurn(messages));
    },
  });
  const silence = setTimeout(() => {
    if (!heard) give();
  }, SILENCE_MS);
  let heardAt = Date.now();
  let line: Line | null = null;
  const deaf = listenToLines(copy, (opened) => {
    line = opened;
  });
  const release = () => line?.cut();
  const watch = setInterval(() => {
    heardAt = line?.heardAt ?? heardAt;
    if (abandoned(heardAt)) give();
    // Une reprise meurt sans se fermer, comme la réponse qu'elle remplace.
    else if (heard && Date.now() - heardAt >= LINE_SILENCE_MS) {
      onSilent?.();
      give();
    }
  }, WATCH_MS);
  try {
    await copy.connectAgent();
  } catch (error) {
    failed(error);
  } finally {
    clearTimeout(silence);
    clearInterval(watch);
    deaf();
    subscription.unsubscribe();
    lastRun.stop();
    // Détachée, la reprise garderait sa liaison ouverte : le client AG-UI ne la lâche pas, et le
    // navigateur n'en ouvre que six par serveur en HTTP/1.1.
    release();
  }
  if (status !== undefined) onRefused(status);
  // Un tour commencé dont la fin n'est pas venue : la reprise a été coupée à son tour.
  if (broken || lastRun.running()) return null;
  return {
    received: received(),
    messages: received() ? ofThisTurn(copy.messages) : [],
    failure: lastRun.failure(),
    waiting,
  };
}

/**
 * Ce run rejoué est-il celui que ce navigateur a lancé ? Un collègue IA distant peut annoncer un autre
 * `runId` : le serveur joint alors la demande reçue, qui porte le nôtre. Un tour qu'un arrêt a coupé
 * peut le porter derrière un préfixe (#2012).
 */
function isRun(event: { runId?: string; input?: unknown }, runId: string) {
  const asked = (event.input as { runId?: unknown } | undefined)?.runId;
  return [event.runId, asked].some(
    (id) =>
      typeof id === "string" && (id === runId || id.endsWith(`:${runId}`)),
  );
}
