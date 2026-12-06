// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { KEPT_FOR_PERSON_DAYS } from "./limits";

/**
 * Escouade (#32, #139) : un enregistrement n'a pas de destination.
 *
 * Le Recorder envoyait chaque enregistrement dans l'espace Learning de la personne, chez CopilotKit
 * Intelligence : il demandait une passe de capture à OpenBot (`/api/copilotkit/trajectory/<id>/connect`),
 * puis envoyait les événements à la passerelle qu'elle nommait. Learning et Intelligence sont retirés
 * d'Escouade, la route de la passe avec eux (#32), puis le transport vers la passerelle (#139). Donc :
 * - Record est refusé, avec {@link NO_RECORDING_DESTINATION}, avant que rien ne soit capturé
 *   (`background/recording.ts`) ;
 * - le document hors écran ne demande rien à personne et n'envoie rien : un enregistrement déjà gardé
 *   dans ce navigateur, d'avant cette version, y reste avec ses événements, et la personne peut
 *   l'effacer (`offscreen/keeper.ts`).
 *
 * Seul un test peut rallumer l'enregistrement, en passant sa propre réponse à la fabrique
 * (`installRecording({ recordingHasDestination })`) : rien de ce que lit l'extension (stockage,
 * politique gérée, message, page) ne le peut. L'enregistrement rallumé est gardé dans ce navigateur,
 * comme un enregistrement d'avant.
 */

/** Why Record is refused, in the Recorder's own words (the extension is not translated). */
export const NO_RECORDING_DESTINATION =
  "Recording is off: this deployment keeps no recordings, so nothing is recorded.";

/**
 * Why a recording kept in this browser is not sent. The person's own Disconnect deletes it with the rest; a connection
 * that ends otherwise (a sign-out, the organization) leaves it waiting for its person, deleted after
 * KEPT_FOR_PERSON_DAYS unless they connect again (`expireWaiting`, background/recording.ts).
 */
export const KEPT_WITHOUT_DESTINATION = `Not sent: this deployment keeps no recordings. It stays in this browser until you discard it or disconnect; if your connection ends otherwise, it is deleted after ${KEPT_FOR_PERSON_DAYS} days unless you connect again.`;

/** Whether a recording has somewhere to go. Never, in this build: see the comment above. */
export function recordingHasDestination(): boolean {
  return false;
}
