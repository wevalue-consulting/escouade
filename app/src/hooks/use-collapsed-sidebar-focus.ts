// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { useLayoutEffect, useRef } from "react";
import {
  focusArrival,
  focusLost,
  HOLDS_FOCUS,
  screenTarget,
} from "@/lib/screen-focus";

/** Le bouton qui affiche la barre de gauche (`SidebarToggle`). */
export const SHOWS_SIDEBAR = "[data-sidebar-toggle]";

/**
 * Ce qui prend le focus au dépli : le premier lien ou bouton de la barre que Tab atteint. Pas un
 * champ : sa prise de focus ouvrirait un clavier ou une liste. Ni le rail, hors de l'ordre de Tab.
 */
const TAKES_FOCUS =
  'a[href]:not([tabindex="-1"]), button:not(:disabled, [tabindex="-1"])';

/**
 * Escouade (#2033) : au repli de la barre de gauche, le focus qui y était va au bouton qui l'affiche.
 *
 * Repliée, la barre est inerte : le navigateur retire le focus à ce qu'elle contient, et le laisse au
 * `body`. L'effet passe avant, dès que la page est à jour : le bouton vient d'y être dessiné. Un focus
 * qui était ailleurs ne bouge pas.
 *
 * Un menu ou une fenêtre ouverts gardent le focus. S'ils viennent de la barre, ils le lui rendraient
 * en se fermant, et il serait perdu : il va alors au bouton.
 *
 * AU DÉPLI, ce bouton disparaît. S'il avait le focus, le focus entre dans la barre, sans défilement :
 * elle est encore en route vers l'écran. Sinon il ne bouge pas.
 */
export function useCollapsedSidebarFocus(
  bar: HTMLElement | null,
  collapsed: boolean,
): void {
  const fromButton = useRef(false);
  /*
   * Le ménage d'un effet passe pendant que React change la page, la barre avant l'écran qui la suit :
   * le bouton y est encore, avec son focus. L'effet, lui, passe après.
   */
  useLayoutEffect(() => {
    if (!bar) return;
    const doc = bar.ownerDocument;
    if (collapsed)
      return () => {
        fromButton.current = doc.activeElement?.matches(SHOWS_SIDEBAR) ?? false;
      };
    if (fromButton.current)
      bar
        .querySelector<HTMLElement>(TAKES_FOCUS)
        ?.focus({ preventScroll: true });
    fromButton.current = false;
  }, [bar, collapsed]);

  useLayoutEffect(() => {
    if (!collapsed || !bar) return;
    const doc = bar.ownerDocument;
    const active = doc.activeElement;
    if (bar.contains(active)) {
      focusShowsSidebar(doc);
      return;
    }
    const holder = active?.closest(HOLDS_FOCUS);
    if (!holder) return;
    let frame = 0;
    const closing = new MutationObserver(() => {
      if (holder.isConnected) return;
      closing.disconnect();
      // Une image plus tard : ce qui se ferme a rendu le focus, s'il a pu.
      frame = requestAnimationFrame(() => {
        if (focusLost(doc.activeElement, doc)) focusShowsSidebar(doc);
      });
    });
    closing.observe(doc.body, { childList: true, subtree: true });
    return () => {
      closing.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [bar, collapsed]);
}

/** Au bouton qui affiche la barre, ou à l'écran s'il n'en dessine pas. */
function focusShowsSidebar(doc: Document): void {
  const target =
    doc.querySelector<HTMLElement>(SHOWS_SIDEBAR) ?? screenTarget(doc);
  if (target) focusArrival(target);
}
