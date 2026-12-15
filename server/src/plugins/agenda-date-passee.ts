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
 * Le contrôle se fait avant la carte (`readBeforeApproval` de `caldav.ts` et de `microsoft-graph.ts`),
 * pas à l'écriture : une entrée CalDAV déjà inscrite et rejouée après sa fin se relit, sans doublon
 * ni refus.
 */

/** Vrai quand l'entrée est finie à l'instant `maintenant` (millisecondes). */
export const entreeFinie = (fin: number, maintenant: number): boolean =>
  fin <= maintenant;

/**
 * Le refus, pour le modèle. `fin` et `maintenant` sont déjà écrits à l'heure de l'agenda ou de la
 * personne (`2026-12-21T09:30+01:00`).
 */
export const refusDatePassee = (fin: string, maintenant: string): string =>
  `Cette entrée finirait le ${fin}, avant l'heure qu'il est (${maintenant}) : elle serait inscrite dans le passé. Rien n'a été inscrit ni soumis. Vérifiez la date avec la personne, le jour et l'année : si l'échéance est déjà passée, dites-le-lui et demandez-lui la date à inscrire, sans en choisir une vous-même.`;
