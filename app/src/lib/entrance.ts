// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { type TransitionEvent, useState } from "react";

/**
 * Escouade (#536) : une entrée du mouvement « Signature » (`.signature-enter`, `.signature-spring`)
 * ne joue qu'une fois, au premier montage.
 *
 * POURQUOI. `@starting-style` rejoue chaque fois que l'élément est inséré dans la page. Or React,
 * quand une liste à clés change d'ordre, déplace les lignes en les retirant puis en les réinsérant
 * (`insertBefore`) : chaque ligne déplacée rejouerait son fondu et sa montée, ses enfants avec elle.
 * `motion` ne jouait son entrée qu'au montage ; celle-ci non plus.
 *
 * COMMENT. Quand la montée de l'élément lui-même (`translate`, la plus longue des deux, le ressort
 * compris) se termine, l'entrée est faite et sa classe s'en va : réinséré plus tard, il n'a plus
 * d'état de départ. Sous mouvement réduit, aucune transition ne joue et la classe reste, mais elle n'y
 * fait rien.
 */
export function useEntrance(): {
  /** L'entrée a joué : ne plus poser sa classe. */
  entered: boolean;
  /** À poser sur l'élément qui entre. */
  onTransitionEnd: (event: TransitionEvent<Element>) => void;
} {
  const [entered, setEntered] = useState(false);
  return {
    entered,
    onTransitionEnd: (event) => {
      // Une transition d'un enfant (un bouton survolé) remonte aussi jusqu'ici ; le fondu, plus
      // court que le ressort, finit avant la montée.
      if (
        event.target === event.currentTarget &&
        event.propertyName === "translate"
      )
        setEntered(true);
    },
  };
}
