// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#98, spec 02 §4) : les deux couches des consignes d'un collègue installé depuis le
 * catalogue.
 *
 * La couche de la fiche reste dans `configuration.systemPrompt`, là où sont les consignes de tout
 * collègue intégré ; une mise à jour de la fiche la remplace. La couche de l'administration va dans
 * `configuration.addedInstructions` ; une mise à jour la garde. Le prompt les assemble dans la
 * section « rôle » (`roleSection` de `copilot.ts`) : la fiche, puis les consignes ajoutées avec la
 * phrase qui suit, puis la portée du rôle.
 *
 * À part, pour que `copilot.ts` et `agents/profile-store.ts` la partagent sans s'importer l'un
 * l'autre.
 */

/** La phrase qui introduit les consignes ajoutées, écrite pour le modèle (spec 02 §4). */
export const CONSIGNES_AJOUTEES_INTRO =
  "Consignes ajoutées par l'administration de ce déploiement. Là où elles contredisent celles du dessus, elles l'emportent.";

/** Les consignes ajoutées, avec leur phrase d'introduction : ce qui suit la couche de la fiche. */
export function consignesAjoutees(addedInstructions: string): string {
  return `${CONSIGNES_AJOUTEES_INTRO}\n\n${addedInstructions}`;
}
