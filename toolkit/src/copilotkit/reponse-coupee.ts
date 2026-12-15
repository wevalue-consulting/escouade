// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { type BaseEvent, EventType } from "@ag-ui/client";
import { personMessageText } from "@openbot/shared/person-messages";
import { Observable } from "rxjs";

/** Le code du RUN_ERROR d'une réponse coupée à sa longueur maximale (#1575). */
export const REPONSE_COUPEE = "conversation.model_output_cut";

type Fin = BaseEvent & {
  metadata?: { finishReason?: unknown };
  outcome?: { type?: unknown };
  usage?: unknown;
};

/** Le tour finit sur une réponse que le fournisseur a arrêtée à sa longueur maximale. */
function coupee(event: BaseEvent): event is Fin {
  if (event.type !== EventType.RUN_FINISHED) return false;
  const fin = event as Fin;
  return (
    fin.metadata?.finishReason === "length" && fin.outcome?.type !== "interrupt"
  );
}

/**
 * Escouade (#1575) : une réponse que le fournisseur arrête à sa longueur maximale (`finish_reason`
 * « length ») finissait le tour par un RUN_FINISHED ordinaire, que rien ne lisait. La personne
 * voyait un brouillon arrêté au milieu d'une phrase, comme s'il était complet.
 *
 * Le RUN_FINISHED devient un RUN_ERROR qui porte un code du catalogue, comme le silence du modèle
 * (`silence-modele.ts`) : le texte déjà envoyé reste affiché, l'usage reste compté. Un tour arrêté
 * pour une question ou une validation n'est pas concerné.
 */
export function signaleLaReponseCoupee(
  source: Observable<BaseEvent>,
): Observable<BaseEvent> {
  return new Observable<BaseEvent>((sortie) => {
    const abonnement = source.subscribe({
      next: (event) => {
        if (!coupee(event)) {
          sortie.next(event);
          return;
        }
        sortie.next({
          type: EventType.RUN_ERROR,
          code: REPONSE_COUPEE,
          // Le rejeu du fil ne conserve que la phrase, sans le code.
          message: personMessageText(REPONSE_COUPEE, {}, "fr"),
          ...(event.usage !== undefined ? { usage: event.usage } : {}),
        } as BaseEvent);
      },
      complete: () => sortie.complete(),
      error: (error) => sortie.error(error),
    });
    return () => abonnement.unsubscribe();
  });
}
