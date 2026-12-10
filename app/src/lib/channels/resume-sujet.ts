// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#507) : le lecteur du résumé porté au sujet, réexporté de l'endroit où il est déclaré.
 *
 * Le serveur écrit le message depuis `shared/`, et l'écran le reconnaît par la même déclaration :
 * changer l'en-tête change les deux côtés à la fois. Ce fichier garde les imports du navigateur
 * sous `@/`, comme `routine-firing.ts`.
 */
export {
  CARRIED_SUMMARY_ID_PREFIX,
  type CarriedSummaryWire,
  carriedSummaryId,
  isCarriedSummary,
  readCarriedSummary,
} from "@openbot/shared/resume-sujet";
