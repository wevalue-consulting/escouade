// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { Message } from "@ag-ui/core";
import type { AbstractAgent } from "@copilotkit/react-core/v2";
import type { RefusalPlace } from "@openbot/shared/provider-refusal";
import { isOnline } from "@/lib/online";
import {
  ABSENT_AGAIN_MS,
  askWhatServerHas,
  beforeAskingAgain,
} from "./cut-turn";
import { afterMs } from "./join-thread";
import { lastRequestIndex } from "./retry-request";
import {
  type Line,
  listenToLines,
  SILENCE_AFTER_WAKE_MS,
  SILENCE_MS,
} from "./stream-line";

/**
 * Escouade (#2118) : une liaison qui meurt sans se fermer ne laisse plus la conversation « En cours ».
 *
 * UN SILENCE NE PROUVE RIEN. Un modèle réfléchit, un outil dure : le tour se tait, et il est vivant. Le
 * silence fait seulement poser la question au serveur, à côté, sur une autre requête et une copie de
 * l'agent (`askWhatServerHas`) : l'écran, le flux et le tour n'en savent rien. La liaison n'est dite
 * morte que si le serveur a dit quelque chose qui n'est pas arrivé par elle : la fin du tour, ou une
 * suite de la réponse. Le moindre octet sur elle, battement compris, abandonne la question.
 *
 * Alors seulement elle est coupée ici, et le tour prend le chemin d'une coupure ordinaire (#2117).
 */

/** À quel rythme le silence est mesuré. Un onglet caché est ralenti par le navigateur, sans dommage. */
const TICK_MS = 5_000;
/** Une minuterie en retard d'autant : l'appareil ou l'onglet dormait. */
const SLEPT_MS = 10_000;
/** Ce que le serveur a dit ailleurs doit arriver ici dans ce délai, sinon la liaison est morte. */
const LATE_MS = 2_000;
/**
 * Une demande que le serveur n'a pas, et à laquelle il n'a rien répondu : il prépare peut-être le tour.
 * Elle n'est dite perdue qu'après ce délai.
 */
export const NEVER_ARRIVED_MS = 120_000;
/** Après ces questions sans réponse, une seule toutes les {@link SLOWER_MS}. */
const QUICK_ASKS = 10;
const SLOWER_MS = 10_000;

export type LineWatch = {
  /** Le flux ouvert en ce moment, ou le dernier. */
  line: () => Line | null;
  /** Le dernier run de ce tour, sous le nom que le serveur connaît. */
  runId: () => string | null;
  /** Le serveur a la demande : il vient de le dire, et la liaison a été coupée pour cela. */
  known: () => boolean;
  /** La liaison était morte, et a été coupée ici : par cette veille, ou par « Arrêter ». */
  cut: () => boolean;
  stop: () => void;
};

export function watchLine({
  agent,
  joining = false,
  place,
}: {
  agent: AbstractAgent;
  /** Une jonction du fil, et non un envoi : ce navigateur n'a pas nommé le run qu'elle suit. */
  joining?: boolean;
  place: RefusalPlace;
}): LineWatch {
  let line: Line | null = null;
  let runId: string | null = null;
  let woke = false;
  let asking = false;
  let known = false;
  let stopped = false;
  let lastTick = Date.now();

  const ask = async (suspect: Line) => {
    asking = true;
    const since = suspect.heardAt;
    const over = () => stopped || suspect.closed || suspect.heardAt !== since;
    try {
      const verdict = await isDead({
        agent,
        line: suspect,
        runId: joining ? null : runId,
        place,
        over,
      });
      if (verdict === null || over()) return;
      known = verdict === "known";
      suspect.cut();
    } finally {
      asking = false;
    }
  };
  const look = () => {
    if (!line || line.closed || asking) return;
    const silent = Date.now() - line.heardAt;
    if (silent < TICK_MS) woke = false;
    if (silent >= (woke ? SILENCE_AFTER_WAKE_MS : SILENCE_MS)) void ask(line);
  };
  const tick = () => {
    const now = Date.now();
    if (now - lastTick >= TICK_MS + SLEPT_MS) woke = true;
    lastTick = now;
    look();
  };
  const wake = () => {
    if (document.visibilityState === "hidden") return;
    woke = true;
    look();
  };

  const deaf = listenToLines(agent, (opened) => {
    line = opened;
  });
  const subscription = agent.subscribe({
    onRunInitialized: ({ input }) => {
      if (!joining) runId = input.runId;
    },
    onRunStartedEvent: ({ event }) => {
      // Un collègue IA distant peut annoncer un autre nom : la demande jointe porte le nôtre.
      if (joining)
        runId =
          (event as { input?: { runId?: string } }).input?.runId ??
          event.runId ??
          null;
    },
  });
  const timer = setInterval(tick, TICK_MS);
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("pageshow", wake);
  window.addEventListener("online", wake);
  return {
    line: () => line,
    runId: () => runId,
    known: () => known,
    cut: () => line?.cutHere === true,
    stop: () => {
      stopped = true;
      deaf();
      subscription.unsubscribe();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("pageshow", wake);
      window.removeEventListener("online", wake);
    },
  };
}

/**
 * Demande au serveur jusqu'à ce que la liaison parle (`over`), ou qu'il soit prouvé qu'elle est morte :
 * `known` si le serveur a la demande, `unknown` sinon. `null` quand elle a parlé.
 */
async function isDead({
  agent,
  line,
  runId,
  place,
  over,
}: {
  agent: AbstractAgent;
  line: Line;
  runId: string | null;
  place: RefusalPlace;
  over: () => boolean;
}): Promise<"known" | "unknown" | null> {
  let absent = false;
  for (let asked = 1; !over(); asked++) {
    const requestId =
      agent.messages[lastRequestIndex(agent.messages)]?.id ?? "";
    let aheadSince: number | null = null;
    const late = () =>
      aheadSince !== null && Date.now() - aheadSince >= LATE_MS;
    const turn = isOnline()
      ? await askWhatServerHas({
          agent,
          requestId,
          runId,
          // Le run lui-même, et non la seule demande : un tour en compte plusieurs.
          again: runId !== null,
          place,
          onFollowing: (messages) => {
            if (aheadSince === null && saysMore(messages, agent.messages))
              aheadSince = Date.now();
          },
          onRefused: () => undefined,
          abandoned: () => over() || late(),
        })
      : null;
    if (over()) return null;
    if (late()) return "known";
    if (turn && (turn.received || runId === null)) {
      await afterMs(LATE_MS);
      return over() ? null : "known";
    }
    if (
      turn &&
      (line.answered || Date.now() - line.openedAt >= NEVER_ARRIVED_MS)
    ) {
      if (absent) return "unknown";
      absent = true;
      await afterMs(ABSENT_AGAIN_MS);
      continue;
    }
    absent = false;
    await beforeAskingAgain(asked);
    if (turn || asked > QUICK_ASKS) await afterMs(SLOWER_MS);
  }
  return null;
}

/**
 * Le serveur a-t-il dit quelque chose que l'écran n'a pas ? Les mots et les appels se comptent ; le
 * reste (résultat d'outil, carte) se reconnaît à son identifiant, car l'écran peut en tenir une autre
 * forme. Les messages de la personne n'en sont pas : un message lu entre deux pas vient d'ailleurs.
 */
export function saysMore(
  server: readonly Message[],
  screen: readonly Message[],
): boolean {
  const shown = new Map(screen.map((message) => [message.id, message]));
  return server.some((message) => {
    if (message.role === "user") return false;
    const here = shown.get(message.id);
    return !here || spoken(message) > spoken(here);
  });
}

function spoken(message: Message): number {
  if (message.role !== "assistant" && message.role !== "reasoning") return 0;
  const calls = "toolCalls" in message ? (message.toolCalls ?? []) : [];
  return (
    (typeof message.content === "string" ? message.content.length : 0) +
    calls.reduce(
      (sum, call) => sum + 1 + (call.function.arguments?.length ?? 0),
      0,
    )
  );
}
