// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { TurnTimedOutError } from "@openbot/toolkit/run-turn";

/**
 * Escouade (#150) : la raison avec laquelle le minuteur d'une consultation arrête le tour du
 * spécialiste. `run-turn.ts` la lit pour dire `timeout` à la télémétrie, et non `cancelled`.
 */
export const delaiDepasse = () =>
  new TurnTimedOutError("La consultation a dépassé son délai.");

/**
 * Un compteur par tour du navigateur. Le premier départ ouvre une période d'attente et le
 * dernier retour la clôt. Les consultations qui se chevauchent ont donc la même échéance.
 * L'horloge monotone fait foi, même quand la boucle d'événements retarde le minuteur.
 */
export function attenteConsultations(
  limiteMs: number,
  maintenant = () => performance.now(),
) {
  const arret = new AbortController();
  let actifs = 0;
  let reste = limiteMs;
  let fin = 0;
  let minuteur: ReturnType<typeof setTimeout> | undefined;

  const verifierAttente = (instant = maintenant()) => {
    if (actifs && instant >= fin && !arret.signal.aborted)
      arret.abort(
        new TurnTimedOutError("Délai commun des consultations écoulé."),
      );
  };
  const reveil = () => {
    verifierAttente();
    if (actifs && !arret.signal.aborted) {
      minuteur = setTimeout(reveil, Math.ceil(fin - maintenant()));
      minuteur.unref?.();
    }
  };

  return {
    commencer(delaiMs: number, individuel: AbortController) {
      const debut = maintenant();
      verifierAttente(debut);
      if (arret.signal.aborted) return;
      if (++actifs === 1) {
        fin = debut + reste;
        reveil();
      }
      const finIndividuelle = debut + delaiMs;
      return {
        signal: arret.signal,
        verifier() {
          const instant = maintenant();
          // Une réponse tardive peut aussi devancer le minuteur individuel, plus court.
          if (
            finIndividuelle < fin &&
            instant >= finIndividuelle &&
            !individuel.signal.aborted
          )
            individuel.abort(delaiDepasse());
          verifierAttente(instant);
        },
        // Le bloc « using » couvre aussi les exceptions pendant la préparation du tour.
        [Symbol.dispose]() {
          const instant = maintenant();
          verifierAttente(instant);
          if (--actifs === 0) {
            clearTimeout(minuteur);
            reste = Math.max(0, fin - instant);
          }
        },
      };
    },
  };
}
