// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { type BaseEvent, EventType } from "@ag-ui/client";

/**
 * Le code du RUN_ERROR d'une réponse coupée à sa longueur maximale (#1575). Le tour le pose dans
 * `copilotkit/reponse-coupee.ts` ; ici, sans dépendre de CopilotKit, pour les chemins qui le lisent.
 */
export const REPONSE_COUPEE = "conversation.model_output_cut";

/**
 * Le RUN_ERROR d'une réponse coupée (#1575). Les chemins sans navigateur le lisent pour ne jamais
 * relancer le tour : la même demande serait coupée au même endroit, et chaque essai coûterait un
 * appel complet au modèle. Ils gardent la réponse partielle et cette phrase.
 */
export function estReponseCoupee(event: BaseEvent): boolean {
  return (
    event.type === EventType.RUN_ERROR &&
    (event as { code?: unknown }).code === REPONSE_COUPEE
  );
}
