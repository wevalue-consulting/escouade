// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  GRIST_UPDATE,
  GRIST_UPDATE_TOOL,
  type GristUpdateOutcome,
} from "@openbot/shared/grist-update";
import type { ApprovalAction, ApprovalRecord } from "./types";

// #1095 : seul le transport marque sa relecture réussie. Ni le JSON du
// fournisseur, ni les arguments, ni le texte d'un outil ne portent ce symbole.
// Il suit la réponse dans le processus et disparaît à la sérialisation.
const confirmation = Symbol("Grist update verified");

export function confirmedUpdate<T extends object>(answer: T) {
  return { ...answer, [confirmation]: true };
}

export function isConfirmedUpdate(
  answer: unknown,
): answer is { [confirmation]: true } {
  return (
    typeof answer === "object" &&
    answer !== null &&
    Object.hasOwn(answer, confirmation) &&
    confirmation in answer &&
    answer[confirmation] === true
  );
}

/** L'exécuteur a enveloppé la réponse destinée au modèle. Un appel direct garde
 * son objet complet pour le rejeu, même quand sa relecture a réussi. */
export function confirmedContent(output: unknown): string | undefined {
  if (
    isConfirmedUpdate(output) &&
    "content" in output &&
    typeof output.content === "string"
  )
    return output.content;
}

export function updateResult(
  action: ApprovalAction,
  outcome: GristUpdateOutcome,
) {
  const call = action.continuation;
  return action.toolRef === GRIST_UPDATE &&
    action.scope === "grist" &&
    action.effect === "write" &&
    call?.toolName === GRIST_UPDATE_TOOL &&
    call.threadId === action.threadId &&
    call.runId === action.runId &&
    call.toolCallId === action.toolCallId
    ? { gristUpdate: outcome }
    : {};
}

// Un accord, une ancienne réponse sans marque et une interruption
// n'attestent jamais à eux seuls que Grist a effectué la modification.
export function reviewedUpdate(request: ApprovalRecord) {
  const { action, result, decision } = request;
  if (
    action.toolRef !== GRIST_UPDATE ||
    action.actorId !== request.ownerUserId ||
    decision !== "allow_once" ||
    !result
  )
    return {};
  const outcome = result.gristUpdate;
  if (
    outcome === "confirmed" &&
    result.error === undefined &&
    request.consumedAt &&
    (request.status === "consumed" || request.status === "completed")
  )
    return updateResult(action, outcome);
  if (
    result.error &&
    (outcome === "blocked" || outcome === "conflict" || outcome === "unmatched")
  )
    return updateResult(action, outcome);
  return updateResult(action, "uncertain");
}
