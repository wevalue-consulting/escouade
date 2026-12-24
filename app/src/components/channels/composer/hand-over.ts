// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { MAX_QUEUED_TEXT } from "@openbot/shared/file-d-attente";
import { failureCode } from "@/lib/client";
import type { QueuedMessage } from "./queue";

/**
 * Escouade (#2116) : remettre au serveur ce qui a été écrit hors ligne, dès le retour du réseau.
 *
 * Avant, le message attendait dans la page que la conversation soit libre, jusqu'à deux minutes, et un
 * rechargement le perdait. La file du serveur sait garder un message pendant qu'un tour tourne : il y
 * va tout de suite, un par un, dans l'ordre.
 *
 * UNE REMISE SANS RÉPONSE SE REFAIT, sous le même identifiant : la première a pu arriver, et sa réponse
 * se perdre. Le serveur ne garde qu'une fois un même identifiant (`file-d-attente.ts`). Tant qu'il n'a
 * pas répondu, le message reste à la page, et ne part par aucun autre chemin (`attemptOf`).
 *
 * UN REFUS NE SE REFAIT PAS : le serveur a répondu, il n'a pas le message, et la personne décide.
 */

/** Les attentes entre deux remises sans réponse. La dernière se répète. */
const AGAIN_MS = [1_000, 2_000, 5_000, 10_000];

/**
 * Les remises parties pour chaque message, tant qu'aucun refus ne dit que le serveur ne l'a pas. Une
 * remise acceptée y reste : une autre vue de la conversation peut encore tenir le même message.
 */
const attempts = new Map<string, Promise<void>>();

/** La dernière remise de ce message, si le serveur l'a peut-être. Ne lève jamais. */
export function attemptOf(id: string): Promise<void> | undefined {
  return attempts.get(id);
}

export function forgetAttempts(): void {
  attempts.clear();
}

/**
 * La file du serveur porte-t-elle ce message ? Une réponse à une question suit son propre chemin
 * (#1125), et un message plus long que la limite de la file part comme un envoi ordinaire.
 */
export function fitsServerQueue(message: QueuedMessage): boolean {
  return (
    message.questionId === undefined &&
    message.followUpTo === undefined &&
    message.text.length <= MAX_QUEUED_TEXT &&
    message.attachments.every(
      ({ metadata }) => typeof metadata?.attachmentId === "string",
    )
  );
}

/** Ce qu'un échec dit : à refaire (rien ne dit que c'est arrivé), file pleine, ou refusé. */
function verdict(error: unknown): "again" | "full" | "refused" {
  const status = (error as { status?: unknown } | null)?.status;
  if (
    typeof status !== "number" ||
    status >= 500 ||
    status === 408 ||
    status === 429
  )
    return "again";
  const code = failureCode(error);
  return code === "queue.full" || code === "queue.attachment_limit"
    ? "full"
    : "refused";
}

export type HandOverOwner = {
  /** Le premier message à remettre maintenant, et comment, ou rien. */
  next: () => { message: QueuedMessage; send: () => Promise<void> } | undefined;
  accepted: (message: QueuedMessage) => void;
  refused: (message: QueuedMessage, error: unknown) => void;
  /** La file du serveur est pleine : elle se videra. Rend vrai pour réessayer plus tard. */
  full: () => boolean;
};

export type HandOver = {
  /** Regarde s'il y a quelque chose à remettre. `now` : sans finir l'attente d'un essai raté. */
  wake: (now?: boolean) => void;
  stop: () => void;
};

/** Une remise à la fois pour ce détenteur, dans l'ordre de sa file. */
export function createHandOver(owner: HandOverOwner): HandOver {
  let busy = false;
  let stopped = false;
  let failures = 0;
  /** Le réseau est revenu pendant un essai qui datait d'avant : le suivant n'attend pas. */
  let hurry = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const later = () => {
    const delay = hurry
      ? 0
      : (AGAIN_MS[Math.min(failures, AGAIN_MS.length - 1)] ?? 0);
    failures = hurry ? 0 : failures + 1;
    timer = setTimeout(() => void pass(), delay);
  };

  const pass = async () => {
    if (busy || stopped) return;
    clearTimeout(timer);
    timer = undefined;
    busy = true;
    try {
      while (!stopped) {
        const due = owner.next();
        if (!due) return;
        const { message } = due;
        hurry = false;
        const sending = due.send();
        attempts.set(
          message.id,
          sending.catch(() => undefined),
        );
        try {
          await sending;
        } catch (error) {
          if (stopped) return;
          const said = verdict(error);
          if (said === "again") return later();
          attempts.delete(message.id);
          if (said === "refused") return owner.refused(message, error);
          if (owner.full()) later();
          return;
        }
        failures = 0;
        if (!stopped) owner.accepted(message);
      }
    } finally {
      busy = false;
    }
  };

  return {
    wake(now = false) {
      if (busy) hurry ||= now;
      else if (now || timer === undefined) {
        if (now) failures = 0;
        void pass();
      }
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
