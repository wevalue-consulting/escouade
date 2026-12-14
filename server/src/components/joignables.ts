// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { AgentProfileStore } from "../agents/profile-store";
import type { AgentActor } from "../agents/profile-types";

/**
 * Escouade (#631) : LES COLLÈGUES IA QU'UNE PERSONNE PEUT JOINDRE, pour les fonctions de données des
 * composants (`botActivity`, `recentRefusals`) sur une instance à services.
 *
 * Ces fonctions lisent le registre, et toute personne qui peut utiliser le collègue IA d'un composant
 * peut les appeler. Elles rendaient les noms des collègues IA de toute l'instance, des comptes et des
 * motifs de refus : ceux d'un collègue IA réservé à un autre service compris. Elles ne comptent plus
 * que les lignes des collègues IA que la personne peut joindre (spec 17, « Ce qu'on ajoute », 9).
 *
 * Joindre, c'est ce que décide la liste des collègues IA de la personne (`AgentProfileStore.list`) :
 * les publics, les siens, ceux qu'on lui a publiés ou attribués, masqués de sa liste compris. Un
 * administrateur les joint tous : il garde le registre. Lu à chaque appel, jamais gardé.
 */
export function botsJoignables(
  profiles: Pick<AgentProfileStore, "list">,
): (actor: AgentActor) => Promise<string[]> {
  return async (actor) => {
    const [visibles, masques] = await Promise.all([
      profiles.list(actor),
      profiles.list(actor, true),
    ]);
    return [...new Set([...visibles, ...masques].map((bot) => bot.id))];
  };
}
