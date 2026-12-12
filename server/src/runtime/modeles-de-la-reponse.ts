// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#308) : les modèles qui ont servi la réponse, dans un événement du flux d'un collègue IA
 * distant, dans l'ordre où il les donne, ou aucun. Chacun est rendu tel quel, sans fournisseur ajouté
 * ni retiré.
 *
 * Deux places seulement :
 * - l'usage que le collègue IA déclare à la fin de son tour, en AG-UI : le champ `model` de chaque
 *   entrée de `usage` sur `RUN_FINISHED` ou `RUN_ERROR` (#352 : toutes, pas seulement la première).
 *   Le champ `provider` voisin n'y est pas recollé ;
 * - l'événement de son fournisseur, dans un `RAW` : son champ `model`
 *   (Chat Completions, la forme d'Albert et des passerelles compatibles OpenAI), celui de `response`
 *   pour un `response.*` (Responses d'OpenAI), ou celui de `message` pour un `message_start`
 *   (Messages d'Anthropic).
 *
 * Un `"model"` ailleurs (l'argument d'un outil, l'état du collègue IA, un événement `CUSTOM`, l'entrée
 * d'un outil dans un `RAW`) ne dit pas qui a répondu : il n'est pas lu.
 * Le flux actif ne relaie que le nom reconnu dans un `RAW` (#1175). La porte
 * doit le lire de la même façon avant de vérifier la liste des modèles.
 */
export function modelesDeLaReponse(evenement: unknown): string[] {
  const objet = (valeur: unknown): Record<string, unknown> | undefined =>
    valeur && typeof valeur === "object" && !Array.isArray(valeur)
      ? (valeur as Record<string, unknown>)
      : undefined;
  const nom = (valeur: unknown): string | undefined =>
    typeof valeur === "string" && valeur.length > 0 && valeur.length <= 200
      ? valeur
      : undefined;
  const ag = objet(evenement);
  if (ag?.type === "RUN_FINISHED" || ag?.type === "RUN_ERROR") {
    const usage = Array.isArray(ag.usage) ? ag.usage : [];
    return usage.flatMap((entree) => {
      const modele = nom(objet(entree)?.model);
      return modele ? [modele] : [];
    });
  }
  if (ag?.type !== "RAW") return [];
  const fournisseur = objet(ag.event);
  if (!fournisseur) return [];
  const type = fournisseur.type;
  const modele =
    nom(fournisseur.model) ??
    (typeof type === "string" && type.startsWith("response.")
      ? nom(objet(fournisseur.response)?.model)
      : undefined) ??
    (type === "message_start"
      ? nom(objet(fournisseur.message)?.model)
      : undefined);
  return modele ? [modele] : [];
}
