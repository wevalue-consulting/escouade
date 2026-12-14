// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { AsyncLocalStorage } from "node:async_hooks";
import type { ApprovalAction } from "../approvals/types";

type Tour = Pick<ApprovalAction, "actorId" | "botId" | "runId" | "threadId">;

/** Le serveur établit cette portée uniquement au lancement du spécialiste. Elle suit aussi
 * les appels en cours après son arrêt, sans garder de registre des tours terminés. */
export const consultationEnCours = new AsyncLocalStorage<
  Tour & { retrait: string }
>();

/** Ni les propriétés du client ni l'initiateur déclaré dans une continuation ne suffisent. */
export function retraitDeConsultation(action: Tour): string | undefined {
  const tour = consultationEnCours.getStore();
  if (
    tour &&
    tour.actorId === action.actorId &&
    tour.botId === action.botId &&
    tour.runId === action.runId &&
    tour.threadId === action.threadId
  )
    return tour.retrait;
}
