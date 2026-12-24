// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { type RefObject, useLayoutEffect } from "react";

/** La fenêtre que Streamdown (2.6.0) pose dans `body` pour un tableau en plein écran. */
const PLEIN_ECRAN = '[data-streamdown="table-fullscreen"]';

/**
 * Escouade (#1828) : fait de ce plein écran une vraie fenêtre modale au clavier. Rend de quoi le défaire.
 *
 * LE DÉFAUT. Streamdown pose `role="dialog"` et `aria-modal`, mais laisse le focus au bouton qui a ouvert,
 * derrière ; il arrête les frappes parties de l'intérieur, Échap compris ; et Tab passe à la page cachée.
 *
 * CE QUI LE CORRIGE. Ce que `<dialog>` et `showModal()` feraient (Modern Web Guidance, `dialog`), que
 * Streamdown n'emploie pas :
 * - le reste de la page devient inerte (`inert` : Chrome 102, Firefox 112, Safari 15.5) : ni Tab, ni un
 *   lecteur d'écran n'y vont. Comme pour une fenêtre native, Tab peut passer par la barre du navigateur ;
 * - le focus va à la fenêtre, qui annonce son nom. Pas à un bouton : une touche Entrée tenue l'actionnerait ;
 * - Échap ferme d'où que vienne le focus, et ne ferme que ce plein écran : ni la bulle d'une validation, ni
 *   une fenêtre d'où le tableau a été ouvert. Une fenêtre ouverte par-dessus garde sa propre touche Échap ;
 * - à la fermeture, le focus revient à l'élément qui l'avait à l'ouverture : le bouton. Safari ne donne pas
 *   le focus à un bouton cliqué à la souris : il n'y a alors rien à rendre.
 */
export function tenirLePleinEcran(dialogue: HTMLElement): () => void {
  const page = dialogue.ownerDocument;
  const fenetre = page.defaultView;
  const avant = page.activeElement;

  dialogue.tabIndex = -1;
  dialogue.style.outline = "none";
  dialogue.focus({ preventScroll: true });
  const inertes = [...page.body.children].filter(
    (element): element is HTMLElement =>
      element !== dialogue &&
      "inert" in element &&
      !element.hasAttribute("inert"),
  );
  for (const element of inertes) element.setAttribute("inert", "");

  const auClavier = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    const cible = event.target;
    const dehors =
      cible instanceof Node &&
      cible !== page.body &&
      cible !== page.documentElement &&
      !dialogue.contains(cible);
    if (dehors) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    // Un clic sur le fond de la fenêtre la ferme : le seul geste de Streamdown qui parte d'elle.
    dialogue.click();
  };
  // En capture sur `window` : avant Streamdown, qui arrête la frappe, et avant les autres écouteurs.
  fenetre?.addEventListener("keydown", auClavier, true);

  return () => {
    fenetre?.removeEventListener("keydown", auClavier, true);
    for (const element of inertes) element.removeAttribute("inert");
    // Le focus est dans la fenêtre qui part, ou nulle part. Ailleurs, quelqu'un l'a pris : il y reste.
    const actif = page.activeElement;
    const perdu = !actif || actif === page.body || dialogue.contains(actif);
    if (perdu && avant instanceof HTMLElement && avant !== page.body)
      avant.focus({ preventScroll: true });
  };
}

/**
 * Tient le plein écran qui contient cet élément, tant qu'il est dessiné. Streamdown n'exporte pas ce plein
 * écran, mais y redessine l'en-tête du tableau, que l'application remplace : c'est lui qui l'appelle.
 */
export function usePleinEcranAuClavier(
  dedans: RefObject<HTMLElement | null>,
): void {
  useLayoutEffect(() => {
    const dialogue = dedans.current?.closest<HTMLElement>(PLEIN_ECRAN);
    if (dialogue) return tenirLePleinEcran(dialogue);
  }, [dedans]);
}
