// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#1449) : le raccourci de la recherche (Ctrl/⌘+K) et la barre de gauche qui la porte.
 *
 * Le raccourci s'écoute une seule fois, pour toute l'application connectée (`AppHotkeys`). La
 * recherche n'existe que là où la barre de l'application est montée, pas dans les réglages ni
 * dans l'administration, qui ont leur propre barre. La demande passe donc par ici :
 * - la barre montée la prend tout de suite ;
 * - sinon, elle attend la barre, que le raccourci fait monter en menant à l'accueil. Si la
 *   navigation n'y arrive pas, l'appelant l'abandonne.
 *
 * Une seule barre à la fois : la dernière montée reçoit les demandes.
 */

type Focus = () => void;

let barre: Focus | null = null;
let enAttente = false;

/**
 * La barre prend les demandes de recherche. Une demande faite avant qu'elle soit montée, depuis
 * une page sans elle, lui arrive tout de suite. Rend de quoi se retirer.
 */
export function recevoirLaRecherche(focus: Focus): () => void {
  barre = focus;
  if (enAttente) {
    enAttente = false;
    focus();
  }
  return () => {
    if (barre === focus) barre = null;
  };
}

/** Demande la recherche à la barre montée. Rend `false` s'il n'y en a pas : rien n'attend. */
export function demanderLaRecherche(): boolean {
  if (!barre) return false;
  barre();
  return true;
}

/** La prochaine barre montée prendra la recherche : l'appelant mène à une page qui la porte. */
export function attendreLaRecherche(): void {
  enAttente = true;
}

/** La navigation n'a pas mené à la barre : la demande tombe. */
export function abandonnerLaRecherche(): void {
  enAttente = false;
}

/** Pour les tests : aucune barre, aucune demande en attente. */
export function oublierLaRecherche(): void {
  barre = null;
  enAttente = false;
}
