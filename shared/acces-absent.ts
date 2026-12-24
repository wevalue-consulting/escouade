// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * #2216 : la messagerie et l'agenda de l'organisation s'ouvrent avec un accès posé pour chaque personne,
 * hors de l'application. Sans lui, le connecteur refuse : ces phrases, écrites une seule fois, disent au
 * collègue IA quoi répondre, et le fil les reconnaît pour dire la même chose à la personne.
 */
export const ACCES_MESSAGERIE_ABSENT =
  "Cette personne n'a pas d'accès à la messagerie dans Escouade. Rien n'a été lu ni envoyé. Dites-lui de demander cet accès à l'administrateur, et ne réessayez pas : aucun autre outil ne l'ouvre.";
export const ACCES_AGENDA_ABSENT =
  "Cette personne n'a pas d'accès à l'agenda dans Escouade. Rien n'a été lu ni inscrit. Dites-lui de demander cet accès à l'administrateur, et ne réessayez pas : aucun autre outil ne l'ouvre.";

export type AccesAbsent = "messagerie" | "agenda";

/**
 * L'accès qui manque à la personne, d'après le résultat d'une étape. Le nom de l'outil est vérifié :
 * un autre connecteur qui rendrait ces mots ne fait rien dire à Escouade.
 */
export function accesAbsent(
  outil: string,
  resultat: string | undefined,
): AccesAbsent | undefined {
  if (!resultat) return;
  if (outil.startsWith("mcp__messagerie__"))
    return resultat.includes(ACCES_MESSAGERIE_ABSENT)
      ? "messagerie"
      : undefined;
  if (outil.startsWith("mcp__agenda__"))
    return resultat.includes(ACCES_AGENDA_ABSENT) ? "agenda" : undefined;
}
