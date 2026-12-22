// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  type BaseEvent,
  EventType,
  type Message,
  type RunAgentInput,
} from "@ag-ui/client";
import {
  PIECES_ECARTEES,
  type PiecesEcartees,
  PiecesTropLourdes,
} from "@openbot/shared/pieces-ecartees";
import {
  concatMap,
  defer,
  filter,
  from,
  type Observable,
  of,
  switchMap,
} from "rxjs";

/** L'historique d'un tour, pièces jointes résolues, et celles que ce tour n'envoie pas. */
export type HistoriquePret = {
  messages: Message[];
  ecartees?: PiecesEcartees;
};

/**
 * Le tour, avec l'évènement qui nomme les pièces écartées juste après son début : AG-UI refuse tout
 * évènement avant RUN_STARTED. Un évènement du même nom venu du tour lui-même est retiré : un collègue
 * IA distant ne peut pas dire à la personne qu'une pièce manque.
 */
function annonceLesPiecesEcartees(
  tour: Observable<BaseEvent>,
  ecartees: PiecesEcartees | undefined,
): Observable<BaseEvent> {
  let reste = ecartees;
  return tour.pipe(
    filter(
      (event) =>
        event.type !== EventType.CUSTOM ||
        (event as { name?: unknown }).name !== PIECES_ECARTEES,
    ),
    concatMap((event) => {
      if (event.type !== EventType.RUN_STARTED || !reste) return of(event);
      const value = reste;
      reste = undefined;
      return of(event, {
        type: EventType.CUSTOM,
        name: PIECES_ECARTEES,
        value,
      } as BaseEvent);
    }),
  );
}

/**
 * Escouade (#1838) : prépare les pièces jointes d'un tour, puis le lance, en disant à la personne ce
 * que le modèle ne reçoit pas. Le même chemin pour un collègue IA intégré et pour un distant.
 *
 * Un message trop lourd à lui seul finit le tour avant le modèle, par un RUN_ERROR qui porte le code
 * du catalogue. Levée telle quelle, l'erreur perdait son code en route, et le tour, sans début, n'en
 * gardait rien au rejeu du fil. Toute autre erreur garde son chemin.
 *
 * Différé : lire les pièces est un aller-retour en base, et rien ne part avant l'abonnement.
 */
export function lanceAvecLesPieces<P extends { ecartees?: PiecesEcartees }>(
  input: Pick<RunAgentInput, "threadId" | "runId">,
  preparer: () => Promise<P>,
  lancer: (pret: P) => Observable<BaseEvent>,
): Observable<BaseEvent> {
  return defer(() =>
    from(
      preparer().catch((error: unknown) => {
        if (error instanceof PiecesTropLourdes) return error;
        throw error;
      }),
    ).pipe(
      switchMap((pret) =>
        pret instanceof PiecesTropLourdes
          ? of(
              {
                type: EventType.RUN_STARTED,
                threadId: input.threadId,
                runId: input.runId,
              } as BaseEvent,
              {
                type: EventType.RUN_ERROR,
                message: pret.message,
                code: pret.code,
                // Dans `metadata` : le client AG-UI du runner retire tout champ hors protocole.
                metadata: { params: pret.params },
              } as BaseEvent,
            )
          : annonceLesPiecesEcartees(lancer(pret), pret.ecartees),
      ),
    ),
  );
}
