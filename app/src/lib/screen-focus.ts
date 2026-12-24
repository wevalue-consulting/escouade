// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#832) : à chaque changement d'écran, le focus va au titre du nouvel écran, et un lecteur
 * d'écran l'annonce.
 *
 * LE DÉFAUT. Le routeur change l'écran sans toucher au focus. Après Entrée sur une ligne de la barre
 * de gauche, le focus restait sur ce lien : la personne au clavier retraversait toute la barre pour
 * atteindre l'écran ouvert, et un lecteur d'écran n'annonçait rien. Un lien de l'écran qui disparaît
 * laissait, lui, le focus au `body`.
 *
 * CE QUI LE CORRIGE. À la fin d'une navigation qui change de chemin (`onRendered` du routeur : le
 * nouvel écran est dans la page), le focus va au titre de l'écran, le `h1` de `PageShell`
 * (`data-slot="page-title"`, focalisable par script seulement : `tabIndex={-1}`). Sans ce titre, il
 * va au `<main>` du cadre, focalisable le temps d'avoir le focus (`tabindex="-1"`, retiré quand il le
 * perd : un clic dans la page ne doit pas le lui rendre). C'est la règle de Modern Web Guidance
 * (« same-document transitions », « Accessibility Routing ») : le focus va au titre ou au conteneur
 * de la vue, dès que la page est à jour. Le passage d'écran (#536) n'y change rien : `onRendered`
 * arrive pendant sa mise à jour, avant que le fondu ne joue, et le clavier agit déjà dans le nouvel
 * écran pendant le fondu.
 *
 * L'ANNONCE, C'EST LE FOCUS. Un lecteur d'écran lit l'élément qui reçoit le focus : « Paramètres,
 * titre de niveau 1 ». Pas de région `aria-live` en plus : elle redirait le même titre, et Modern Web
 * Guidance (accessibilité, « Live Regions ») les réserve à ce qui change sans navigation ni focus,
 * avec une seule région polie par page (celle de `ColleagueAnnouncer`).
 *
 * CE QUI GARDE LE FOCUS OÙ IL EST.
 * - Le premier affichage (le routeur n'a pas d'écran d'avant) : le focus reste où le navigateur l'a
 *   mis.
 * - Un paramètre de l'adresse (un filtre, une étape de l'accueil, un panneau), des données relues
 *   (`router.invalidate()`), une ancre : le chemin ne change pas.
 * - Le focus est déjà dans l'écran, sur un élément à lui : le contrôle qui a navigué et qui reste
 *   (un onglet dessiné par une route parente), ou le champ que le nouvel écran a pris au montage
 *   (`autoFocus`). Un écran qui place le focus plus tard, dans un effet (la zone de message d'une
 *   conversation), passe après : il le prend au titre ou au `<main>`, comme il le prenait avant.
 * - Un onglet que chaque écran redessine (`CapabilitiesTabs`) : le lien qui avait le focus, dans un
 *   `<nav>` de l'écran, est parti avec l'écran d'avant ; son jumeau du nouvel écran, à la même
 *   adresse, dans un `<nav>` aussi, reçoit le focus.
 * - Un menu, une fenêtre ou une liste ouverts gardent le focus. S'ils le perdent en se fermant (la
 *   barre de gauche d'un écran étroit est une feuille, qui rend le focus à un bouton de l'écran
 *   d'avant, parti avec lui), il va alors au titre. S'ils le rendent à un élément de la page, il y
 *   reste.
 *
 * LES NAVIGATEURS. `focus({ preventScroll: true })` (Chrome 64, Firefox 68, Safari 15), `closest` et
 * `requestAnimationFrame` : rien de plus récent que le plancher du dépôt (Chrome et Edge 139,
 * Firefox 121, Safari 17.4).
 */
import type { AnyRouter } from "@tanstack/react-router";

/** Ce que le routeur dit d'une navigation : la partie qui décide du focus. */
export type LocationChange = {
  fromLocation?: unknown;
  pathChanged: boolean;
};

/** D'où part une navigation : le lien d'un onglet de l'écran, s'il avait le focus. */
export type Departure = {
  /** L'adresse de ce lien (`href`), ou `null`. */
  tab: string | null;
};

/** Ce que fait le focus à la fin d'une navigation. */
export type Arrival =
  /** Il reste où il est. */
  | { stay: true }
  /** Il va à cet élément. */
  | { to: HTMLElement }
  /** Un menu ou une fenêtre l'ont : il ira au titre s'ils le perdent en se fermant. */
  | { heldBy: Element };

/**
 * L'identifiant du `<main>` de chaque écran, un seul par page : l'adresse du lien « Aller au
 * contenu » (#1999, `components/layout/skip-link.tsx`).
 */
export const SCREEN_ID = "contenu";

/** Le titre d'un écran, celui de `PageShell`. */
export const SCREEN_TITLE = 'h1[data-slot="page-title"]';

/**
 * Ce qui garde le focus quand il s'y trouve : un menu, une fenêtre, une liste ouverts. Les fenêtres
 * de Base UI, ses menus surgissants et la barre de gauche d'un écran étroit (une feuille) en sont.
 */
export const HOLDS_FOCUS =
  'dialog, [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

/**
 * Combien de temps un menu ou une fenêtre qui ont le focus à la fin d'une navigation ont pour le
 * rendre : leur sortie animée. Passé ce temps, ils sont restés ouverts, et le gardent.
 */
export const RELEASE_MS = 1000;

/** Le cadre de l'écran : le `<main>` (`SidebarInset`, ou celui d'un habillage). */
export function screenOf(doc: Document): HTMLElement | null {
  return doc.querySelector("main");
}

/** Le titre de l'écran, ou à défaut son cadre. */
export function screenTarget(doc: Document): HTMLElement | null {
  const screen = screenOf(doc);
  return (screen ?? doc).querySelector<HTMLElement>(SCREEN_TITLE) ?? screen;
}

/** Le lien de l'élément qui a le focus, s'il est dans un `<nav>` de l'écran : un onglet. */
export function departureFrom(
  active: Element | null,
  screen: Element | null,
): Departure {
  const link = active?.closest("a[href]");
  const nav = link?.closest("nav");
  if (!link || !nav || !screen?.contains(nav)) return { tab: null };
  return { tab: link.getAttribute("href") };
}

/** Le focus n'est nulle part : sur le `body`, ou sur un élément sorti de la page. */
export function focusLost(active: Element | null, doc: Document): boolean {
  return !active || active === doc.body || !active.isConnected;
}

/** Où va le focus à la fin d'une navigation. `active` est l'élément qui l'a maintenant. */
export function arrival(
  change: LocationChange,
  departure: Departure,
  active: Element | null,
  doc: Document,
): Arrival {
  if (change.fromLocation === undefined || !change.pathChanged)
    return { stay: true };
  const screen = screenOf(doc);
  // Déjà dans l'écran, sur un élément à lui : l'onglet resté, ou le champ pris au montage.
  if (screen && active && active !== screen && screen.contains(active))
    return { stay: true };
  const holder = focusLost(active, doc) ? null : active?.closest(HOLDS_FOCUS);
  if (holder) return { heldBy: holder };
  if (departure.tab !== null && screen) {
    for (const link of screen.querySelectorAll<HTMLElement>("nav a[href]"))
      if (link.getAttribute("href") === departure.tab) return { to: link };
  }
  const target = screenTarget(doc);
  return target ? { to: target } : { stay: true };
}

/**
 * Donne le focus à la cible, sans faire défiler la page. Un élément qui n'est pas focalisable (le
 * `<main>`) l'est le temps d'avoir le focus.
 */
export function focusArrival(target: HTMLElement): void {
  if (target.hasAttribute("tabindex") || target.tabIndex >= 0) {
    target.focus({ preventScroll: true });
    return;
  }
  const release = () => target.removeAttribute("tabindex");
  target.setAttribute("tabindex", "-1");
  target.focus({ preventScroll: true });
  // Refusé (une fenêtre modale rend le reste de la page inerte) : il ne reste pas focalisable.
  if (target.ownerDocument.activeElement !== target) release();
  else target.addEventListener("blur", release, { once: true });
}

/**
 * Attend, une image après l'autre et `RELEASE_MS` au plus, que `holder` rende le focus. S'il l'a
 * perdu, il va au titre de l'écran. Rend de quoi arrêter d'attendre.
 */
export function afterRelease(holder: Element, doc: Document): () => void {
  const view = doc.defaultView;
  if (!view) return () => {};
  const until = view.performance.now() + RELEASE_MS;
  let frame = 0;
  const check = () => {
    const active = doc.activeElement;
    if (
      !focusLost(active, doc) &&
      holder.isConnected &&
      holder.contains(active)
    ) {
      if (view.performance.now() < until)
        frame = view.requestAnimationFrame(check);
      return;
    }
    if (!focusLost(active, doc)) return;
    const target = screenTarget(doc);
    if (target) focusArrival(target);
  };
  frame = view.requestAnimationFrame(check);
  return () => view.cancelAnimationFrame(frame);
}

/**
 * Suit les changements d'écran de ce routeur. Rend de quoi arrêter. Le document n'est lu qu'à une
 * navigation : le routeur se crée aussi sans page (les tests de `router.test.ts`).
 */
export function followScreenChanges(
  router: Pick<AnyRouter, "subscribe">,
  page?: Document,
): () => void {
  let departure: Departure = { tab: null };
  let waiting = () => {};
  const offBefore = router.subscribe("onBeforeNavigate", () => {
    const doc = page ?? document;
    departure = departureFrom(doc.activeElement, screenOf(doc));
  });
  const offRendered = router.subscribe("onRendered", (change) => {
    const doc = page ?? document;
    const next = arrival(change, departure, doc.activeElement, doc);
    departure = { tab: null };
    // Un paramètre ou des données relues pendant qu'un menu se ferme ne l'empêchent pas de rendre
    // le focus au titre ; un nouvel écran, si.
    if ("stay" in next) return;
    waiting();
    waiting = () => {};
    if ("to" in next) focusArrival(next.to);
    else waiting = afterRelease(next.heldBy, doc);
  });
  return () => {
    offBefore();
    offRendered();
    waiting();
  };
}
