// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * #2216 : la messagerie et l'agenda de l'organisation s'ouvrent avec un accès posé pour chaque personne,
 * hors de l'application. Sans lui, le connecteur refuse. Ces phrases, écrites une seule fois, disent au
 * collègue IA quoi répondre ; la personne lit les siennes (`accesAbsentPourPersonne`).
 */
export const ACCES_MESSAGERIE_ABSENT =
  "Cette personne n'a pas d'accès à la messagerie ici. Rien n'a été lu ni envoyé. Dites-lui de demander cet accès à l'administrateur, et ne réessayez pas : aucun autre outil ne l'ouvre.";
export const ACCES_AGENDA_ABSENT =
  "Cette personne n'a pas d'accès à l'agenda ici. Rien n'a été lu ni inscrit. Dites-lui de demander cet accès à l'administrateur, et ne réessayez pas : aucun autre outil ne l'ouvre.";

export type AccesAbsent = "messagerie" | "agenda";

/**
 * L'accès qui manque, d'après la raison d'un refus, sans sa marque. Le texte entier doit être la phrase
 * du connecteur : ce qu'un courriel ou un événement en cite, dans une lecture réussie, ne compte pas.
 */
export function accesAbsent(
  raison: string | undefined,
): AccesAbsent | undefined {
  return raison === ACCES_MESSAGERIE_ABSENT
    ? "messagerie"
    : raison === ACCES_AGENDA_ABSENT
      ? "agenda"
      : undefined;
}

/** Ce que lit la personne : pourquoi rien n'est fait, et à qui demander l'accès. */
export function accesAbsentPourPersonne(
  acces: AccesAbsent,
  langue: "fr" | "en",
): string {
  if (acces === "messagerie")
    return langue === "fr"
      ? "Vous n'avez pas d'accès à la messagerie ici. Demandez-le à l'administrateur. Rien n'a été lu ni envoyé."
      : "You don't have access to email here. Ask an admin for it. Nothing was read or sent.";
  return langue === "fr"
    ? "Vous n'avez pas d'accès à l'agenda ici. Demandez-le à l'administrateur. Rien n'a été lu ni inscrit."
    : "You don't have access to the calendar here. Ask an admin for it. Nothing was read or added.";
}
