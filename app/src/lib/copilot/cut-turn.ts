// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { Message } from "@ag-ui/core";
import type { AbstractAgent } from "@copilotkit/react-core/v2";
import type { RefusalPlace } from "@openbot/shared/provider-refusal";
import { t } from "@/lib/i18n";
import { isOnline } from "@/lib/online";
import { followLastRun } from "./stopped-turn";

/**
 * Escouade (#2117) : ce que le serveur a reçu d'un tour dont la liaison a été coupée.
 *
 * Le navigateur ne sait pas si la demande est arrivée avant la coupure. Le serveur, si : il finit le
 * tour sans cet écran. La lecture des messages ne suffit pas, car elle ne rend que les tours finis :
 * une demande en cours n'y est pas. La reprise du fil (`agent/connect`), la même qu'à l'ouverture
 * d'une conversation, rejoue les tours finis, puis le tour en cours avec la demande qui l'a lancé, et
 * le suit jusqu'à sa fin. La demande s'y reconnaît à son identifiant, jamais à son texte.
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
  /** La demande est dans le fil du serveur, tour en cours compris. */
  received: boolean;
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
  place,
  onFollowing,
  abandoned,
}: {
  agent: AbstractAgent;
  requestId: string;
  place: RefusalPlace;
  /** La demande et ce qui la suit, à chaque changement, tant que le tour continue. */
  onFollowing: (messages: Message[]) => void;
  abandoned: () => boolean;
}): Promise<ServerTurn | null> {
  const copy = agent.clone() as AbstractAgent;
  const lastRun = followLastRun(copy, place);
  let heard = false;
  let broken = false;
  let waiting = false;
  const give = () => {
    broken = true;
    void copy.detachActiveRun().catch(() => undefined);
  };
  const subscription = copy.subscribe({
    onEvent: () => {
      heard = true;
    },
    onRunStartedEvent: () => {
      waiting = false;
    },
    onRunFinishedEvent: ({ event }) => {
      waiting =
        (event as { outcome?: { type?: unknown } }).outcome?.type ===
        "interrupt";
    },
    onRunFailed: () => {
      broken = true;
    },
    onMessagesChanged: ({ messages }) => {
      const at = messages.findIndex((message) => message.id === requestId);
      if (at !== -1 && lastRun.running()) onFollowing(messages.slice(at));
    },
  });
  const silence = setTimeout(() => {
    if (!heard) give();
  }, SILENCE_MS);
  const watch = setInterval(() => {
    if (abandoned()) give();
  }, WATCH_MS);
  try {
    await copy.connectAgent();
  } catch {
    broken = true;
  } finally {
    clearTimeout(silence);
    clearInterval(watch);
    subscription.unsubscribe();
    lastRun.stop();
  }
  // Un tour commencé dont la fin n'est pas venue : la reprise a été coupée à son tour.
  if (broken || lastRun.running()) return null;
  return {
    received: copy.messages.some((message) => message.id === requestId),
    failure: lastRun.failure(),
    waiting,
  };
}
