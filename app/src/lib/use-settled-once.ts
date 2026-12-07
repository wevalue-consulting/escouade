// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { useState } from "react";

/**
 * Escouade (#530) : vrai dès que `now` l'a été une fois pour `key`, et le reste.
 *
 * POURQUOI. Une page qui attend que ses lectures aient répondu avant de se dessiner (pour ne rien
 * pousser en arrivant) ne doit pas se retirer quand l'une d'elles repart. Une lecture en échec, sans
 * donnée, repasse « en attente » dès qu'elle est relancée : par son intervalle, ou par un composant
 * qui s'y abonne en arrivant. Sans ce verrou, la page se dessinait, son contenu relançait la lecture
 * en échec, la page se retirait, et ainsi de suite.
 *
 * `key` remet le verrou à zéro : la page d'un autre collègue IA attend ses propres lectures.
 */
export function useSettledOnce(now: boolean, key = ""): boolean {
  const [settledFor, setSettledFor] = useState<string | null>(null);
  if (now && settledFor !== key) setSettledFor(key);
  return now || settledFor === key;
}
