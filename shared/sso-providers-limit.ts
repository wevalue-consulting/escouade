// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#469) : combien de fournisseurs d'identité un même administrateur peut enregistrer.
 *
 * Le plugin SSO de Better Auth compte les fournisseurs que l'administrateur qui en ajoute un a
 * lui-même enregistrés, et refuse au-delà de `providersLimit` (10 par défaut). Le serveur pose ce
 * nombre explicitement (`server/src/auth/index.ts`), pour que la phrase de l'écran d'administration
 * dise le bon.
 */
export const SSO_PROVIDERS_LIMIT = 10;

/**
 * La réponse de ce refus : un 403 `{ message }`, sans code, dans Better Auth 1.7.1
 * (`@better-auth/sso/dist/index.mjs`, l. 3349). L'écran d'administration reconnaît ce texte pour le
 * dire en français ; sans lui, l'administrateur ne lisait que « Impossible de modifier ce
 * fournisseur d'identité ». `server/tests/sso-config-chiffree.integration.test.ts` mesure la vraie
 * réponse : une montée de version qui change ce texte y échoue, au lieu de rendre le refus muet.
 */
export const SSO_PROVIDERS_LIMIT_MESSAGE =
  "You have reached the maximum number of SSO providers";
