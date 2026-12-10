/**
 * The app's motion vocabulary, in one place.
 *
 * These values were written out by hand in `detail-panel.tsx` and again in `app-sidebar.tsx`, and
 * the transcript would have been a third copy. Motion that is meant to read as one hand cannot be
 * three sets of magic numbers that happen to agree today.
 *
 * Escouade (#536) : le mouvement « Signature ». Ce sont les jetons de theme.css (`@theme static`),
 * en secondes et en pixels pour `motion` ; les règles CSS lisent les jetons eux-mêmes.
 * app/tests/mouvement-signature.test.tsx vérifie que les deux disent la même chose.
 */

/**
 * La courbe calme (`--ease-calm`). Strong ease-out: the browser's built-in curve is too weak to read
 * as deliberate.
 */
export const EASE_OUT = [0.23, 1, 0.32, 1] as const;

/**
 * How long something takes to arrive (`--duration-enter`).
 *
 * Entrances are the one place a curve is watched closely, and anything past ~250ms starts reading
 * as the interface thinking rather than responding.
 */
export const ENTRANCE_SECONDS = 0.17;

/** Combien monte ce qui entre (`--rise-enter`). */
export const ENTRANCE_RISE_PX = 6;

/**
 * Combien de temps met ce qui sort à s'effacer (`--duration-leave`) : plus vite que ce qui entre,
 * pour que l'ancien et le nouveau ne se lisent pas ensemble.
 */
export const LEAVE_SECONDS = 0.1;
