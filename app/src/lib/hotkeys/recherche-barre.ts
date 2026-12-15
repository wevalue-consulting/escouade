// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#1449) : le raccourci de la recherche (Ctrl/⌘+K) et la barre de gauche qui la porte.
 *
 * Le raccourci s'écoute une seule fois, pour toute l'application connectée (`AppHotkeys`). La
 * recherche n'existe que là où la barre de l'application est montée, pas dans les réglages ni
 * dans l'administration, qui ont leur propre barre. La demande passe donc par ici :
 * - la barre montée la prend tout de suite ;
 * - sinon, elle attend la barre, que le raccourci fait monter en menant à l'accueil.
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

/**
 * Demande la recherche. Rend `true` si la barre l'a prise ; `false` si elle l'attend, et
 * l'appelant mène alors à une page qui la porte. Avec `seulementSiMontee`, une demande sans barre
 * n'attend pas : l'appelant ne mènera nulle part.
 */
export function demanderLaRecherche({
  seulementSiMontee = false,
}: {
  seulementSiMontee?: boolean;
} = {}): boolean {
  if (barre) {
    barre();
    return true;
  }
  if (!seulementSiMontee) enAttente = true;
  return false;
}

/** Pour les tests : aucune barre, aucune demande en attente. */
export function oublierLaRecherche(): void {
  barre = null;
  enAttente = false;
}
