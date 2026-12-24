// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * #2172 : aucun outil ne modifie ni ne supprime un brouillon de courriel, dans la messagerie comme dans
 * Outlook. Corriger un compte rendu déjà mis en brouillon en ajoute donc un second, de même objet, et la
 * personne peut envoyer l'ancien. Dit sur l'étape, comme l'ancienne entrée d'un agenda (#2016).
 */
export const ANCIEN_BROUILLON_RESTE =
  "Si ce brouillon en remplace un autre, l'ancien reste dans vos brouillons : supprimez-le vous-même.";
export const OLD_DRAFT_STAYS =
  "If this draft replaces another one, the old one stays in your drafts. Delete it yourself.";

/** La même limite, pour le modèle, dans la description de chaque outil qui enregistre un brouillon. */
export const NO_DRAFT_CHANGE =
  "It only adds: no tool here can change or delete a draft that already exists. When a new draft replaces an earlier one, tell the person that the old draft stays in their drafts and that they must delete it themselves, with its subject.";
