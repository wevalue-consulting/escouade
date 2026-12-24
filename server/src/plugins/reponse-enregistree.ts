// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { CONNECTOR_ERROR_PREFIX } from "../approvals/outside-content";
import { isMarkedUntrusted, UNTRUSTED_TAG } from "../untrusted-content";

const FIN = `\n</${UNTRUSTED_TAG}>`;

/**
 * Escouade (#950) : la réponse d'une application relue de la carte que la reprise a exécutée.
 *
 * La reprise enregistre le texte que `vendorAnswer` (`./tools.ts`) a rendu au collègue IA, pas l'objet
 * du connecteur. Rendu tel quel par `callTool`, ce texte faisait lever `vendorAnswer`, qui attend un
 * objet : le collègue IA lisait une erreur pour une action déjà faite. L'objet est retrouvé ici, pour
 * que `vendorAnswer` rende le même texte : l'enveloppe, l'erreur annoncée, et la note du connecteur,
 * écrite après l'enveloppe. Seule l'enveloppe exacte fait foi (`isMarkedUntrusted`) ; tout autre texte
 * est rendu comme un résultat à envelopper, jamais comme une phrase du produit.
 */
export function reponseEnregistree(texte: string): {
  text: string;
  isError: boolean;
  note?: string;
} {
  const isError = texte.startsWith(CONNECTOR_ERROR_PREFIX);
  const corps = isError ? texte.slice(CONNECTOR_ERROR_PREFIX.length) : texte;
  const fin = corps.indexOf(FIN);
  const enveloppe = fin === -1 ? corps : corps.slice(0, fin + FIN.length);
  const suite = corps.slice(enveloppe.length);
  const source = isError ? "connector error" : "connector result";
  if (
    !isMarkedUntrusted(enveloppe, source) ||
    (suite !== "" && !suite.startsWith("\n\n"))
  )
    return { text: texte, isError: false };
  return {
    text: enveloppe,
    isError,
    ...(suite ? { note: suite.slice(2) } : {}),
  };
}
