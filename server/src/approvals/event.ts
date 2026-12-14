// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  type EventReceipt,
  eventId,
  MICROSOFT_EVENT,
  outlookEventUrl,
} from "@openbot/shared/microsoft-event";
import type { ApprovalRecord } from "./types";

// #1270. Le texte d'un outil, même identique à la réponse de Graph, ne suffit pas.
const created = Symbol("Outlook event");

export function withEvent<T extends object>(
  value: T,
  receipt: EventReceipt | undefined,
) {
  return receipt ? Object.assign(value, { [created]: receipt }) : value;
}

export function eventOf(output: unknown): EventReceipt | undefined {
  if (
    output &&
    typeof output === "object" &&
    Object.hasOwn(output, created) &&
    created in output &&
    !("isError" in output && output.isError)
  )
    return output[created] as EventReceipt;
}

// Le résultat direct est conservé tel quel pour un rejeu. Lors d'une reprise,
// l'exécuteur a déjà préparé le texte du modèle, sans le reçu privé.
export function eventContent(output: unknown) {
  if (
    output &&
    typeof output === "object" &&
    "content" in output &&
    typeof output.content === "string" &&
    eventOf(output)
  )
    return output.content;
}

function forCall(request: ApprovalRecord, receipt: EventReceipt | undefined) {
  const { action } = request;
  const call = action.continuation;
  if (
    !receipt ||
    request.decision !== "allow_once" ||
    action.actorId !== request.ownerUserId ||
    action.toolRef !== MICROSOFT_EVENT ||
    action.scope !== "microsoft-365" ||
    action.effect !== "write" ||
    call?.toolName !== "mcp__microsoft-365__create_event" ||
    call.toolCallId !== action.toolCallId ||
    call.threadId !== action.threadId ||
    call.runId !== action.runId ||
    !eventId(receipt.id) ||
    (receipt.host !== undefined && !outlookEventUrl(receipt))
  )
    return;
  return receipt.host
    ? { id: receipt.id, host: receipt.host }
    : { id: receipt.id };
}

export function eventResult(request: ApprovalRecord, output: unknown) {
  const event = forCall(request, eventOf(output));
  return event ? { event } : {};
}

export function reviewedEvent(request: ApprovalRecord) {
  if (
    !request.consumedAt ||
    (request.status !== "consumed" && request.status !== "completed") ||
    !request.result ||
    request.result.error !== undefined ||
    request.result.deploymentRefusal
  )
    return;
  return forCall(request, request.result.event);
}
