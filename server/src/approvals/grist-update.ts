// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  GRIST_ADD,
  GRIST_UPDATE,
  GRIST_UPDATE_TOOL,
  type GristUpdateOutcome,
} from "@openbot/shared/grist-update";
import { gristFor } from "../plugins/catalogue";
import { gristOrganizationId } from "../plugins/grist-config";
import { confirmedAdditionIds, verifiedAddScope } from "./grist-add";
import type {
  ApprovalAction,
  ApprovalCandidate,
  ApprovalRecord,
} from "./types";

export const GRIST_RECEIPT_UNAVAILABLE =
  "Le reçu Grist est indisponible. Ne relance pas la modification. Demande à la personne de vérifier la ligne dans Grist.";

export type GristOrganizationsOf = (
  ownerUserId: string,
  threadId: string,
) => Promise<readonly string[] | null>;

// Même avec une origine et une organisation inchangées, la carte d'un
// autre mode n'est plus vérifiable. Les identifiants sont fournis par le magasin.
export function gristModeChanged(
  previous: ApprovalAction,
  current: ApprovalCandidate,
) {
  return (
    previous.toolRef === GRIST_UPDATE &&
    current.toolRef === GRIST_UPDATE &&
    (previous.gristOrganizationId === undefined) !==
      (current.gristOrganizationId === undefined)
  );
}

// #1175 : la confirmation du mode d'origine (#1137) couvre les demandes
// encore en cours, qui empêchent la bascule. Les décisions déjà traitées
// peuvent en revanche provenir de n'importe quel mode, même si le serveur
// n'en a enregistré qu'un seul. Ne jamais leur attribuer le mode actuel.
export function unverifiedGristHistory(
  status: ApprovalRecord["status"],
  source: { gristInstance?: unknown; gristOrganizationId?: unknown },
) {
  if (status !== "completed" && status !== "denied") return false;
  const { gristInstance, gristOrganizationId } = source;
  if (gristInstance != null)
    return gristInstance !== true || gristOrganizationId != null;
  return typeof gristOrganizationId !== "string" || !gristOrganizationId;
}

// Le périmètre de la carte lie déjà l'organisation à l'action, mais son
// empreinte seule ne permet pas de retrouver cette organisation à la lecture.
// Un seul contrôle par fil pour cette lecture de la boîte, jamais entre deux lectures.
export function gristAccess(
  ownerUserId: string,
  organizationsOf?: GristOrganizationsOf,
) {
  const byThread = new Map<string, ReturnType<GristOrganizationsOf>>();
  return async (action: ApprovalAction, status: ApprovalRecord["status"]) => {
    // Une attente close par l'exploitant n'est jamais une carte du mode
    // instance, même si elle ne porte pas d'organisation vérifiable.
    if (action.gristClosedByOperator !== undefined) return false;
    if (action.toolRef !== GRIST_UPDATE && action.toolRef !== GRIST_ADD)
      return true;
    const add = verifiedAddScope(action);
    if (
      action.toolRef === GRIST_ADD
        ? !add
        : unverifiedGristHistory(status, action)
    )
      return false;
    const thread = action.sourceThreadId ?? action.threadId;
    if (action.actorId !== ownerUserId || !thread) return false;
    let lookup = byThread.get(thread);
    if (!lookup && organizationsOf) {
      // Un groupe devenu inaccessible ferme sa carte, sans bloquer les autres.
      lookup = organizationsOf(ownerUserId, thread).catch(() => []);
      byThread.set(thread, lookup);
    }
    const current = lookup ? await lookup : null;
    if (add) {
      if (current !== null)
        return add.mode === "services" && current.includes(add.organizationId);
      const instance = gristFor();
      return (
        add.mode === "instance" &&
        !!instance &&
        gristOrganizationId(instance) === add.organizationId
      );
    }
    const organization = action.gristOrganizationId;
    // null désigne une instance sans services. En mode services, les
    // anciennes cartes sans organisation vérifiable restent privées.
    return current === null
      ? organization === undefined
      : !!organization && current.includes(organization);
  };
}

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
    (isConfirmedUpdate(output) || confirmedAdditionIds(output)) &&
    output !== null &&
    typeof output === "object" &&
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
