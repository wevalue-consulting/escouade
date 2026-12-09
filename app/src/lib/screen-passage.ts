// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#536) : le passage d'un écran à l'autre, par une transition de vue (View Transitions)
 * que le routeur ouvre lui-même (`defaultViewTransition`, dans router.tsx).
 *
 * Le type `passage` est ce que lisent les règles de styles.css : la page (le `<main>` du cadre) passe
 * en fondu croisé court, la barre latérale et le bandeau changent tout de suite.
 *
 * QUAND IL SE JOUE. Seulement quand le chemin change : un paramètre de l'adresse (l'étape de
 * l'accueil, un filtre, un panneau ouvert) ou un rechargement des données (`router.invalidate()`) ne
 * fait pas passer d'écran. Pas au premier affichage. Jamais quand le système demande de réduire les
 * animations : la page change d'un coup, comme avant.
 *
 * SANS LES TYPES DE TRANSITIONS DE VUE, RIEN. Le routeur ne sait choisir une navigation (le `false`
 * de `types`) que si le navigateur connaît `:active-view-transition-type()` (Chrome et Edge 125,
 * Safari 18.2, Firefox 147). Sans eux, il ouvrirait une transition de vue à chaque navigation, même
 * pour un paramètre de l'adresse. Ces navigateurs, comme ceux qui n'ont pas du tout de transitions de
 * vue (Firefox avant 144, Safari avant 18), passent d'un écran à l'autre d'un coup.
 */

/** Le type de transition de vue d'un passage d'écran. */
export const PASSAGE = "passage";

/** Ce que le routeur dit d'une navigation : la partie qui décide d'un passage. */
type LocationChange = {
  fromLocation?: unknown;
  pathChanged: boolean;
};

/** L'option `defaultViewTransition` du routeur. */
export type ScreenPassage =
  | false
  | { types: (change: LocationChange) => string[] | false };

/** Le passage d'une navigation, ou `false` pour la laisser instantanée. */
export function passageTypes(
  change: LocationChange,
  reducedMotion: boolean,
): string[] | false {
  if (change.fromLocation === undefined || !change.pathChanged) return false;
  if (reducedMotion) return false;
  return [PASSAGE];
}

/** Sans réponse du navigateur, on réduit : rien ne bouge. */
function reducedMotion(): boolean {
  return !window.matchMedia?.("(prefers-reduced-motion: no-preference)")
    .matches;
}

/** L'option du routeur : les passages, ou `false` si ce navigateur ne sait pas les choisir. */
export function screenPassage(): ScreenPassage {
  if (
    typeof document === "undefined" ||
    typeof document.startViewTransition !== "function" ||
    !globalThis.CSS?.supports?.("selector(:active-view-transition-type(a))")
  ) {
    return false;
  }
  // Lu à chaque navigation : la préférence peut changer pendant que la page est ouverte.
  return { types: (change) => passageTypes(change, reducedMotion()) };
}
