// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, beforeEach, spyOn } from "bun:test";
import { CALME_AVANT_TOUCHES_MS } from "@/components/decisions/decision-card";

/**
 * Escouade (#2191) : une demande de validation n'écoute les touches de la page qu'après une seconde
 * de calme. Les essais d'un fichier qui appelle cette fonction tapent aussitôt la carte dessinée :
 * leur horloge avance de cette seconde à chaque lecture. Le délai, lui, est tenu par
 * `conversation-clavier-rgaa.test.tsx`.
 */
export function horlogePressee(): void {
  let espion: { mockRestore: () => void } | undefined;
  beforeEach(() => {
    const vraie = Date.now.bind(Date);
    let avance = 0;
    espion = spyOn(Date, "now").mockImplementation(() => {
      avance += CALME_AVANT_TOUCHES_MS;
      return vraie() + avance;
    });
  });
  afterEach(() => espion?.mockRestore());
}
