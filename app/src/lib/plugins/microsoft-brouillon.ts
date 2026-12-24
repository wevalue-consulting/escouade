// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { ANCIEN_BROUILLON_RESTE } from "@openbot/shared/ancien-brouillon";
import { lireBrouillonOutlook } from "@openbot/shared/microsoft-brouillon";
import { locale } from "../i18n";
import { texteDuConnecteur } from "./messagerie-ecriture";

/**
 * #1543 : le résultat d'un brouillon enregistré par Microsoft 365, dit à la personne.
 *
 * Le connecteur écrit ce résultat pour le collègue IA, en anglais, avec une consigne (« the person
 * reviews and sends it from Outlook »). Sans carte de validation pour le dire à sa place, le fil
 * l'ouvrait tel quel. Ces phrases sont écrites une seule fois (`shared/microsoft-brouillon.ts`) ;
 * elles sont relues ici, forme exacte par forme exacte. Un autre texte n'est pas reconnu, et reste
 * montré tel quel. La ligne garde le lien vers Outlook que le connecteur a écrit, et ne dit rien de
 * plus que lui (#1309).
 */
export function brouillonOutlookPourPersonne(
  name: string,
  answer: string | undefined,
): string | undefined {
  if (
    !answer ||
    locale() !== "fr" ||
    name !== "mcp__microsoft-365__create_draft"
  )
    return;
  const lu = texteDuConnecteur(answer);
  if (!lu || lu.erreur) return;
  const brouillon = lireBrouillonOutlook(lu.texte);
  if (!brouillon) return;
  const quoi = brouillon.reponse ? "Brouillon de réponse" : "Brouillon";
  return `${quoi} enregistré dans vos brouillons Outlook${brouillon.lien ? ` : ${brouillon.lien}` : ""}. Il n'est pas envoyé : relisez-le et envoyez-le depuis Outlook. ${ANCIEN_BROUILLON_RESTE}`;
}
