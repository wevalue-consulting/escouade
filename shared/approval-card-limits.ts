// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#485, suite de #232) : ce que la carte de validation montre au plus, en nombre
 * d'éléments et en niveaux d'imbrication. Une seule source pour l'aperçu de la carte
 * (`approvalPreview`, `server/src/approvals/types.ts`), qui coupe au-delà, et pour les refus qui le
 * disent au collègue IA et à la personne : celui d'un envoi reconnu que sa carte ne montrerait pas en
 * entier (`CUT_ON_CARD`, `./approval-outcomes.ts`), celui d'un appel toujours soumis
 * (`notShownWholeRefusal`, `server/src/approvals/always-ask.ts`) et celui d'un partage privé
 * (`server/src/proactive/private-share.ts`). Changer une limite ici la change partout à la fois.
 *
 * La longueur d'un texte a sa propre limite (`APPROVAL_PREVIEW_CHARS`), que la carte d'un envoi
 * reconnu ne garde pas : elle montre ses textes en entier dans Escouade.
 */

/**
 * Les champs d'un objet, ou les éléments d'une liste, que la carte montre au plus. Au-delà, ils n'y
 * figurent pas : un 21e destinataire, par exemple.
 */
export const APPROVAL_CARD_ENTRIES = 20;

/**
 * Les niveaux d'imbrication que la carte montre au plus. Ce qui est imbriqué plus profond y est
 * remplacé par « … ».
 */
export const APPROVAL_CARD_DEPTH = 4;
