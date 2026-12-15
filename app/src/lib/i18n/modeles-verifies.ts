// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { modeleVerifie } from "@openbot/shared/modeles-verifies";
import { PRODUCT } from "@/lib/product-name";
import { locale, t } from "./index";

/**
 * Escouade (#1063) : le nom et la ligne d'usage d'un modèle, dans la langue de l'interface, d'après
 * le registre des essais (`shared/modeles-verifies.ts`).
 *
 * Le nom est le nom propre du registre, sinon celui que donne le fournisseur. La ligne d'usage dit ce
 * que les essais montrent, ou qu'aucun essai n'a été fait ici : un modèle absent du registre n'est ni
 * bon ni mauvais, il n'a pas été vérifié.
 */

/** Le nom à montrer : le nom propre du registre, sinon le libellé du fournisseur. */
export function nomDuModele(model: { id: string; label: string }): string {
  return modeleVerifie(model.id)?.nom ?? model.label;
}

/** Ce que les essais disent de ce modèle, en une ligne. */
export function usageDuModele(id: string): string {
  const modele = modeleVerifie(id);
  if (modele) return locale() === "en" ? modele.usage.en : modele.usage.fr;
  return t(
    `Capacités non vérifiées dans ${PRODUCT}`,
    `Capabilities not checked in ${PRODUCT}`,
  );
}

/** Vrai pour un modèle que l'équipe a essayé : le registre a une entrée pour cet identifiant. */
export function modeleEssaye(id: string): boolean {
  return modeleVerifie(id) !== undefined;
}
