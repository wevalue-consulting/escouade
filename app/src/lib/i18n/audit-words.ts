// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import {
  appToolsWords as appToolsWordsIn,
  auditActionWords as auditActionWordsIn,
  auditChangeWords as auditChangeWordsIn,
  auditEventWords as auditEventWordsIn,
  auditRoutingReasonWords as auditRoutingReasonWordsIn,
  auditTypeWords as auditTypeWordsIn,
  dataWords as dataWordsIn,
} from "@openbot/shared/audit-words";
import { locale } from "./index";

/**
 * Escouade (#189) : les mots du registre d'audit (« Enregistrer un fichier », « Actions de
 * l'ordinateur, autorisées »), dans la langue de l'interface. `shared/audit-words.ts` les dit en
 * anglais par défaut, pour le serveur ; l'interface passe toujours par ici, et jamais directement par
 * `shared`, ce que vérifie `app/tests/interface-en-francais-imports.test.ts`.
 *
 * La langue est lue à chaque appel, pas au chargement du module : un test qui passe l'interface en
 * français après l'avoir importée lit le français.
 */

/** Ce qu'une ligne a fait, par l'action qu'elle enregistre. Voir `auditActionWords`. */
export function auditActionWords(action: string): string {
  return auditActionWordsIn(action, locale());
}

/** Ce qu'une ligne de configuration a modifié, ou undefined. Voir `auditChangeWords`. */
export function auditChangeWords(
  payload: Record<string, unknown>,
): string | undefined {
  return auditChangeWordsIn(payload, locale());
}

/** Un événement du registre en mots : la colonne Action. Voir `auditEventWords`. */
export function auditEventWords(eventType: string): string {
  return auditEventWordsIn(eventType, locale());
}

/** Un type d'événement comme le nomme un filtre. Voir `auditTypeWords`. */
export function auditTypeWords(type: string): string {
  return auditTypeWordsIn(type, locale());
}

/** Les données qu'un composant a reçues ou lues. Voir `dataWords`. */
export function dataWords(functions: readonly string[]): string {
  return dataWordsIn(functions, locale());
}

/** Les outils d'une application, avec l'application. Voir `appToolsWords`. */
export function appToolsWords(refs: readonly string[]): string {
  return appToolsWordsIn(refs, locale());
}

/** Pourquoi une conversation est allée à ce collègue IA. Voir `auditRoutingReasonWords`. */
export function auditRoutingReasonWords(reason: string): string {
  return auditRoutingReasonWordsIn(reason, locale());
}
