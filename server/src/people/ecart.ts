// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { AgentActor } from "../agents/profile-types";
import type { PeopleStore } from "./store";

/**
 * Escouade (#645, spec 17, suite de #633) : UNE PERSONNE ÉCARTÉE N'AGIT PLUS, MÊME SANS ÉCRAN.
 *
 * Le retrait de l'accès ferme ses sessions et refuse sa connexion suivante (`people/store.ts`,
 * `revoke`, ou l'annuaire par SCIM, `auth/scim.ts`). Une tâche programmée, elle, agit « en tant
 * que » la personne, sans session : elle tournait encore, avec ses données et en son nom. Elle lit
 * donc ceci avant d'agir, en base, au moment même, jamais d'après une copie.
 *
 * La même lecture que les réponses par les canaux de remise (`delivery/scope.ts`) :
 * - la personne, par `people.find`, qui lit `revoked_access` ; absente, elle est écartée aussi ;
 * - son rôle, par `actorFor`, celui que le tour lui-même lit (`index.ts`) : il lève une erreur
 *   quand la personne n'en a plus. Toute erreur compte comme « pas de rôle », comme dans
 *   l'accord de connexion (`passwords/grants.ts`) : la vérification échoue fermée.
 */
export type Ecart = "person_removed" | "no_role";

export type EcartDeLaPersonne = (userId: string) => Promise<Ecart | null>;

export function createEcartDeLaPersonne(deps: {
  people: Pick<PeopleStore, "find">;
  actorFor: (userId: string) => Promise<AgentActor>;
}): EcartDeLaPersonne {
  return async (userId) => {
    const person = await deps.people.find(userId);
    if (!person || person.revoked) return "person_removed";
    try {
      await deps.actorFor(userId);
    } catch {
      return "no_role";
    }
    return null;
  };
}

/**
 * Escouade (#645) : la raison d'un passage sauté, sur la ligne du passage (`routine_runs.error`),
 * que la page des tâches programmées montre. Le style de `BOT_PAUSED_REASON`.
 */
export function passageSauteParce(ecart: Ecart): string {
  return ecart === "person_removed"
    ? "Its owner's access was removed, so the routine did not run."
    : "Its owner has no role on this deployment any more, so the routine did not run.";
}

/**
 * Escouade (#645) : la raison d'une décision close sans rien faire, enregistrée sur la demande
 * comme son résultat. Ni l'action ni la suite de la conversation ne sont parties.
 */
export function repriseFermeeParce(ecart: Ecart): string {
  return ecart === "person_removed"
    ? "Not carried out: the access of the person it belongs to was removed."
    : "Not carried out: the person it belongs to has no role on this deployment any more.";
}
