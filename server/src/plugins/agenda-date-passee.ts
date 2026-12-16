// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#1658) : une entrée d'agenda dont la fin est déjà passée n'arrive pas à la carte.
 *
 * Après la réunion (#1052), le modèle inscrit les échéances. Il se trompe d'année (« le 21 décembre »
 * écrit l'an passé) ou de semaine, ou reprend telle quelle une échéance que la réunion a déjà
 * dépassée : la personne validait un rappel qui ne sonnerait jamais, ou une invitation partie pour une
 * réunion finie. Une entrée en cours (début passé, fin à venir) passe.
 *
 * Le contrôle se fait dans `readBeforeApproval` (`caldav.ts`, `microsoft-graph.ts`), que l'appel
 * repasse à chaque fois, avant la porte des validations : un appel déjà tranché par la personne
 * (accepté et commencé, refusé, fait par elle) ou retiré (`answeredCall`) n'est jamais refusé pour
 * sa date, la porte rend ce qui a été fait ou la réponse de la personne ; une entrée
 * CalDAV déjà inscrite (`dejaLa`) se relit. Un appel validé et pas encore fait (`approvedCall`) dont
 * la fin est passée depuis est refusé après l'accord, et le refus le dit. Une réunion déjà tenue,
 * la personne l'inscrit elle-même : pas d'exception à ce refus sans décision.
 */

/** Vrai quand l'entrée est finie à l'instant `maintenant` (millisecondes). */
export const entreeFinie = (fin: number, maintenant: number): boolean =>
  fin <= maintenant;

/**
 * Le refus, pour le modèle. `fin` et `maintenant` sont déjà écrits à l'heure de l'agenda ou de la
 * personne (`2026-12-21T09:30+01:00`, les secondes quand il y en a). `apresAccord` : la carte avait
 * été validée avant la fin, et l'écriture reprend après elle.
 */
export const refusDatePassee = (
  fin: string,
  maintenant: string,
  apresAccord = false,
): string =>
  `Cette entrée finit le ${fin} et il est ${maintenant} : elle serait inscrite dans le passé. Rien n'a été inscrit.${apresAccord ? " L'accord donné sur la carte ne suffit plus : la fin de l'entrée est passée depuis." : ""} Cet outil n'inscrit pas d'entrée passée. Vérifiez la date avec la personne, le jour et l'année : si l'échéance est déjà passée, dites-le-lui et demandez-lui la date à inscrire, sans en choisir une vous-même ; pour garder trace d'une réunion déjà tenue, elle l'inscrit elle-même dans son agenda.`;
