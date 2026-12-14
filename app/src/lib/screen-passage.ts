// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#536) : le passage d'un écran à l'autre, par une transition de vue (View Transitions)
 * que le routeur ouvre lui-même (`defaultViewTransition`, dans router.tsx).
 *
 * Le type `passage` est ce que lisent les règles de styles.css : l'écran entier passe en fondu croisé
 * court. Ce qui ne change pas (la barre de gauche, un avis, un menu ouvert) reste net, puisque le
 * fondu du navigateur rend à l'identique un pixel qui ne change pas.
 *
 * QUAND IL SE JOUE. Seulement quand le chemin change : un paramètre de l'adresse (l'étape de
 * l'accueil, un filtre, un panneau ouvert) ou un rechargement des données (`router.invalidate()`) ne
 * fait pas passer d'écran. Pas au premier affichage. Jamais quand le système demande de réduire les
 * animations : la page change d'un coup, comme avant.
 *
 * UN CLIC QUI SUIT UN GESTE DE LA SOURIS N'EST PAS PERDU. Pendant une transition de vue, le
 * navigateur envoie les clics posés sur la page à `<html>`, et `pointer-events: none` sur
 * `::view-transition` n'y change rien (Chrome 159). Alors la souris qui bouge coupe le passage
 * (`skipTransition()`) : la page est déjà la nouvelle, et le clic qui suit atteint son bouton. Mieux
 * vaut perdre un fondu qu'un clic. Reste un cas : un second clic posé aussitôt au même endroit, sans
 * bouger la souris (un double clic sur un lien), part encore à `<html>` pendant les 170 ms. Un
 * doigt, lui, ne bouge pas avant de toucher : sur un écran tactile, pas de passage du tout, la page
 * change d'un coup. Le clavier agit pendant le passage : le focus reste sur un élément de la page.
 *
 * LES NAVIGATEURS. Le routeur ne sait choisir une navigation (le `false` de `types`) que si le
 * navigateur connaît `:active-view-transition-type()` (Chrome et Edge 125, Safari 18.2, Firefox 147) ;
 * sans eux, il ouvrirait une transition de vue à chaque navigation, même pour un paramètre de
 * l'adresse. Couper un passage demande `document.activeViewTransition` (Chrome et Edge 142, Safari
 * 26.2, Firefox 147). Sans l'un ou l'autre, comme sans transitions de vue (Firefox avant 144, Safari
 * avant 18), la page passe d'un écran à l'autre d'un coup.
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

/** Ce que la personne et son appareil disent au moment de la navigation. */
type Device = {
  /** Le système demande de réduire les animations. */
  reducedMotion: boolean;
  /** Un écran tactile : un doigt touche sans bouger avant. */
  touch: boolean;
};

/** Le passage d'une navigation, ou `false` pour la laisser instantanée. */
export function passageTypes(
  change: LocationChange,
  device: Device,
): string[] | false {
  if (change.fromLocation === undefined || !change.pathChanged) return false;
  if (device.reducedMotion || device.touch) return false;
  return [PASSAGE];
}

/** Sans réponse du navigateur, on réduit : rien ne bouge. */
function device(): Device {
  return {
    reducedMotion: !window.matchMedia?.(
      "(prefers-reduced-motion: no-preference)",
    ).matches,
    touch: window.matchMedia?.("(any-pointer: coarse)").matches ?? true,
  };
}

/** La transition de vue en cours, telle que `document.activeViewTransition` la donne. */
type Active = {
  types?: { has(type: string): boolean };
  skipTransition(): void;
} | null;

/** Coupe le passage en cours, s'il y en a un : la souris bouge, un clic peut suivre. */
export function skipPassage(): void {
  const active = (document as unknown as { activeViewTransition?: Active })
    .activeViewTransition;
  if (active?.types?.has(PASSAGE)) active.skipTransition();
}

/** L'option du routeur : les passages, ou `false` si ce navigateur ne sait pas les choisir. */
export function screenPassage(): ScreenPassage {
  if (
    typeof document === "undefined" ||
    typeof document.startViewTransition !== "function" ||
    !("activeViewTransition" in document) ||
    !globalThis.CSS?.supports?.("selector(:active-view-transition-type(a))")
  ) {
    return false;
  }
  // En capture, avant tout autre écouteur ; passif, il ne retient pas le défilement.
  document.addEventListener("pointermove", skipPassage, {
    capture: true,
    passive: true,
  });
  // Lu à chaque navigation : la préférence et l'appareil peuvent changer pendant que la page est ouverte.
  return { types: (change) => passageTypes(change, device()) };
}
