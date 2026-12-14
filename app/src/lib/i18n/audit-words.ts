// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import {
  AUDIT_EFFECT_WORDS,
  AUDIT_INTENT_WORDS,
  type AuditEffect,
  type AuditIntent,
} from "@openbot/shared/audit-filters";
import {
  appToolsWords as appToolsWordsIn,
  auditActionWords as auditActionWordsIn,
  auditChangeWords as auditChangeWordsIn,
  auditEventWords as auditEventWordsIn,
  auditRoutingReasonWords as auditRoutingReasonWordsIn,
  auditRowActionWords as auditRowActionWordsIn,
  auditTypeWords as auditTypeWordsIn,
  dataWords as dataWordsIn,
} from "@openbot/shared/audit-words";
import {
  AUDIT_EFFECT_WORDS_FR,
  AUDIT_INTENT_WORDS_FR,
} from "@openbot/shared/audit-words-fr";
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

export function auditIntentWords(intent: AuditIntent): string {
  const words = locale() === "fr" ? AUDIT_INTENT_WORDS_FR : AUDIT_INTENT_WORDS;
  return Object.hasOwn(words, intent) ? words[intent] : intent;
}

export function auditEffectWords(effect: AuditEffect): string {
  const words = locale() === "fr" ? AUDIT_EFFECT_WORDS_FR : AUDIT_EFFECT_WORDS;
  return Object.hasOwn(words, effect) ? words[effect] : effect;
}

/** Ce qu'une ligne a fait, par l'action qu'elle enregistre. Voir `auditActionWords`. */
export function auditActionWords(action: string): string {
  return auditActionWordsIn(action, locale());
}

/**
 * Ce qu'une ligne a fait, par son action, ou undefined quand elle se lit par son type (#573). Voir
 * `auditRowActionWords`.
 */
export function auditRowActionWords(
  action: string,
  eventType: string,
): string | undefined {
  return auditRowActionWordsIn(action, eventType, locale());
}

/** Ce qu'une ligne de configuration a modifié, ou undefined. Voir `auditChangeWords`. */
export function auditChangeWords(
  payload: Record<string, unknown>,
): string | undefined {
  return auditChangeWordsIn(payload, locale());
}

/**
 * Un événement du registre en mots : la colonne Action. `storedName` faux, dans Activité, un type
 * ancien se dit « Autre action » sans son code exact. Voir `auditEventWords`.
 */
export function auditEventWords(eventType: string, storedName = true): string {
  return auditEventWordsIn(eventType, locale(), storedName);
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
