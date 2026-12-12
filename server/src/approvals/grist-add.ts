// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  GRIST_ADD,
  GRIST_ADD_TOOL,
  validAddedIds,
} from "@openbot/shared/grist-update";
import {
  type ApprovalAction,
  type ApprovalRecord,
  ApprovalRefusedError,
  type ApprovalResult,
  approvalAction,
} from "./types";

// Un ajout ancien ne prouve ni le mode ni le document de destination.
// Une valeur rapportée par le modèle, y compris dans les arguments, ne fait pas foi.
export function verifiedAddScope(action: ApprovalAction) {
  const scope = action.gristAddScope;
  const call = action.continuation;
  if (
    action.toolRef !== GRIST_ADD ||
    action.scope !== "grist" ||
    action.effect !== "write" ||
    call?.toolName !== GRIST_ADD_TOOL ||
    call.threadId !== action.threadId ||
    call.runId !== action.runId ||
    call.toolCallId !== action.toolCallId ||
    !scope ||
    (scope.mode !== "instance" && scope.mode !== "services") ||
    typeof scope.organizationId !== "string" ||
    !/^[a-f0-9]{64}$/.test(scope.organizationId) ||
    typeof scope.destinationId !== "string" ||
    !/^[a-f0-9]{64}$/.test(scope.destinationId)
  )
    return;
  try {
    if (approvalAction(action).actionDigest === action.actionDigest)
      return scope;
  } catch {
    // Une carte illisible ne bloque pas la consultation des autres demandes.
  }
}

// Seul le transport atteste les identifiants reçus en réponse au POST.
const addition = Symbol("Grist addition confirmed");

export function confirmedAddition<T extends object>(answer: T, ids: number[]) {
  return { ...answer, [addition]: ids };
}

export function confirmedAdditionIds(answer: unknown) {
  if (
    typeof answer === "object" &&
    answer !== null &&
    Object.hasOwn(answer, addition) &&
    addition in answer &&
    Array.isArray(answer[addition])
  )
    return answer[addition] as number[];
}

type Receipt = Pick<ApprovalResult, "gristAdd" | "gristAddedIds">;

function receipt(action: ApprovalAction, ids: unknown): Receipt {
  if (action.toolRef !== GRIST_ADD) return {};
  const rows = (action.args as { rows?: unknown } | null)?.rows;
  return Array.isArray(rows) && validAddedIds(ids, rows.length)
    ? { gristAdd: "confirmed", gristAddedIds: ids }
    : { gristAdd: "uncertain" };
}

export function additionResult(
  action: ApprovalAction,
  output: unknown,
): Receipt {
  if (
    action.toolRef === GRIST_ADD &&
    output instanceof ApprovalRefusedError &&
    output.gristWrite === "blocked"
  )
    return { gristAdd: "blocked" };
  return receipt(action, confirmedAdditionIds(output));
}

export function reviewedAddition(request: ApprovalRecord): Receipt {
  const { action, result, decision } = request;
  if (
    !result ||
    decision !== "allow_once" ||
    action.actorId !== request.ownerUserId ||
    !verifiedAddScope(action)
  )
    return {};
  // Le permis peut être consommé avant le dernier contrôle de service.
  if (result.gristAdd === "blocked" && result.error && !result.gristAddedIds)
    return { gristAdd: "blocked" };
  if (
    result.gristAdd === "confirmed" &&
    result.error === undefined &&
    request.consumedAt &&
    (request.status === "consumed" || request.status === "completed")
  )
    return receipt(action, result.gristAddedIds);
  return { gristAdd: "uncertain" };
}
