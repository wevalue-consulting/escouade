// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  type AbstractAgent,
  type BaseEvent,
  Middleware,
  type RunAgentInput,
} from "@ag-ui/client";
import {
  catchError,
  concatWith,
  defer,
  EMPTY,
  type Observable,
  throwError,
} from "rxjs";

/**
 * Escouade (#322) : un middleware AG-UI qui ne perd pas les derniers événements d'un tour en erreur.
 *
 * LA PERTE. `runNextWithState` d'`@ag-ui/client` 1.0.2 fait passer chaque événement par un
 * `concatMap(async …)`, avec un `setTimeout(0)` par événement. Quand la source se termine en erreur,
 * `concatMap` transmet l'erreur aussitôt, et les événements encore en file sont abandonnés. Un
 * fournisseur qui envoie deux morceaux puis une erreur d'un seul bloc : le runtime les rend tous, puis
 * son RUN_ERROR, puis l'erreur, sans rendre la main à la boucle d'événements entre deux. Les morceaux
 * et le RUN_ERROR se perdaient, et la personne ne lisait que le RUN_ERROR que le runner fabrique avec
 * le message de l'erreur (mesuré dans #322). Avec 300 ms entre le dernier morceau et l'erreur, rien ne
 * se perdait : chaque `setTimeout` avait le temps de passer.
 *
 * LA CORRECTION. L'erreur de la source est retenue jusqu'à ce que la file soit vide, puis rendue
 * telle quelle, le même objet. C'est la règle qu'`@ag-ui/client` applique déjà à son propre
 * `runAgent` (`applyBeforeSourceError`), mais pas à `runNextWithState`. Le calcul des messages et de
 * l'état reste celui de la bibliothèque.
 *
 * DÉPENDANCE. `runNextWithState` appelle `this.runNext` pendant son propre appel, et c'est là que
 * l'erreur est retenue. Une montée d'`@ag-ui/client` qui changerait cet ordre ramènerait la perte, sans
 * rien casser d'autre : `server/tests/raisonnement-en-flux.test.ts`,
 * `toolkit/tests/middleware-sans-perte.test.ts` et `toolkit/tests/headless-tools-sans-perte.test.ts`
 * la verraient.
 *
 * QUI L'EMPLOIE. La validation native d'un collègue IA intégré (`native-approval.ts`, #322) et les
 * outils qu'Escouade répond sans navigateur (`headless-tools.ts`, #344).
 */
export abstract class MiddlewareSansPerte extends Middleware {
  /** L'appel de `runNextWithState` en cours, le temps que la bibliothèque appelle `runNext`. */
  #retenue: { erreur?: { valeur: unknown } } | undefined;

  protected override runNext(
    input: RunAgentInput,
    next: AbstractAgent,
  ): Observable<BaseEvent> {
    const retenue = this.#retenue;
    const evenements = super.runNext(input, next);
    if (!retenue) return evenements;
    return evenements.pipe(
      catchError((valeur: unknown) => {
        retenue.erreur = { valeur };
        return EMPTY;
      }),
    );
  }

  protected override runNextWithState(
    input: RunAgentInput,
    next: AbstractAgent,
  ) {
    const retenue: { erreur?: { valeur: unknown } } = {};
    this.#retenue = retenue;
    // Le type rendu est celui de la bibliothèque, qui ne l'exporte pas : il est déduit.
    const suivis = (() => {
      try {
        return super.runNextWithState(input, next);
      } finally {
        this.#retenue = undefined;
      }
    })();
    return suivis.pipe(
      concatWith(
        defer(() => {
          const erreur = retenue.erreur;
          return erreur ? throwError(() => erreur.valeur) : EMPTY;
        }),
      ),
    );
  }
}
