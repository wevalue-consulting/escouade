// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { type RefObject, useLayoutEffect } from "react";
import { markdownTranslations } from "@/lib/markdown";

/**
 * Escouade (#2194) : « Copier le tableau » et « Télécharger le tableau » disent s'ils sont ouverts.
 *
 * Chacun ouvre une liste de formats juste après lui, et Streamdown (2.6.0) n'en dit rien : un lecteur
 * d'écran entendait un bouton, puis rien (RGAA 7.1). D'où `aria-expanded`, tenu à jour en regardant
 * si la liste est là. Échap la ferme et rend le focus au bouton ; un format choisi au clavier aussi,
 * au lieu de le perdre avec la liste. Au passage, `size` part des images de ces boutons : ce n'est pas
 * un attribut de `<svg>` (RGAA 8.2).
 */
function decrireLesMenus(enveloppe: Element): () => void {
  const { copyTable, downloadTable } = markdownTranslations();
  const boutons = () =>
    [...enveloppe.querySelectorAll("button")].filter(
      (bouton) => bouton.title === copyTable || bouton.title === downloadTable,
    );
  const ouvert = (bouton: Element) => bouton.nextElementSibling !== null;
  const decrire = () => {
    for (const bouton of boutons())
      bouton.setAttribute("aria-expanded", String(ouvert(bouton)));
    for (const image of enveloppe.querySelectorAll("button > svg[size]"))
      image.removeAttribute("size");
  };
  decrire();
  const observateur = new MutationObserver(decrire);
  observateur.observe(enveloppe, { childList: true, subtree: true });

  const auClavier = (event: Event) => {
    if ((event as KeyboardEvent).key !== "Escape") return;
    const bouton = boutons().find(ouvert);
    if (!bouton) return;
    // La liste seulement : le plein écran, dessous, reste ouvert.
    event.stopPropagation();
    event.preventDefault();
    bouton.click();
    bouton.focus();
  };
  const auChoix = (event: Event) => {
    // Une souris ne donne pas le focus à un bouton de la page : `detail` vaut 0 au clavier.
    if ((event as MouseEvent).detail !== 0) return;
    const format = (event.target as Element).closest("button");
    const bouton = boutons().find(
      (candidat) =>
        candidat !== format && candidat.nextElementSibling?.contains(format),
    );
    if (!bouton) return;
    const rendre = new MutationObserver(() => {
      if (ouvert(bouton)) return;
      rendre.disconnect();
      if (document.activeElement === document.body) bouton.focus();
    });
    rendre.observe(enveloppe, { childList: true, subtree: true });
  };
  enveloppe.addEventListener("keydown", auClavier);
  enveloppe.addEventListener("click", auChoix);
  return () => {
    observateur.disconnect();
    enveloppe.removeEventListener("keydown", auClavier);
    enveloppe.removeEventListener("click", auChoix);
  };
}

/** Pour le tableau de cet en-tête, dans la réponse comme en plein écran. */
export function useMenusDuTableau(entete: RefObject<Element | null>): void {
  useLayoutEffect(() => {
    const enveloppe = entete.current?.closest(
      '[data-streamdown="table-wrapper"]',
    );
    return enveloppe ? decrireLesMenus(enveloppe) : undefined;
  }, [entete]);
}
