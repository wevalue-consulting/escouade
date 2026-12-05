// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { TrajectoryGrant } from "@openbot/shared/recorder-api";

/**
 * Escouade (#32) : un enregistrement n'a pas de destination.
 *
 * Le Recorder envoyait chaque enregistrement dans l'espace Learning de la personne, chez CopilotKit
 * Intelligence : il demandait une passe de capture à OpenBot (`/api/copilotkit/trajectory/<id>/connect`),
 * puis envoyait les événements à la passerelle qu'elle nommait. Learning et Intelligence sont retirés
 * d'Escouade, et la route de la passe avec eux. Donc :
 * - Record est refusé, avec {@link NO_RECORDING_DESTINATION}, avant que rien ne soit capturé
 *   (`background/recording.ts`) ;
 * - le document hors écran ne demande plus de passe à personne : un enregistrement déjà gardé dans ce
 *   navigateur, d'avant cette version, est mis de côté avec ses événements, sans être envoyé, et la
 *   personne peut l'effacer (`offscreen/index.ts`).
 *
 * Le transport vers une passerelle (`offscreen/streamer.ts`, `offscreen/phoenix-session.ts`) reste dans
 * le code, sans destination en production : le retirer, ou lui en donner une, est la suite de #32
 * (#139).
 *
 * Seul un test peut rallumer l'enregistrement, en passant sa propre destination aux fabriques
 * (`installRecording({ recordingHasDestination })`, `createOffscreenController({ destination })`) :
 * rien de ce que lit l'extension (stockage, politique gérée, message, page) ne le peut.
 */

/** Why Record is refused, in the Recorder's own words (the extension is not translated). */
export const NO_RECORDING_DESTINATION =
  "Recording is off: this deployment keeps no recordings, so nothing is recorded.";

/** Why a recording kept in this browser from before is not sent: it stays here until the person discards it. */
export const KEPT_WITHOUT_DESTINATION =
  "Not sent: this deployment keeps no recordings. It stays in this browser until you discard it.";

/** Whether a recording has somewhere to go. Never, in this build: see the comment above. */
export function recordingHasDestination(): boolean {
  return false;
}

/** Where a recording's events would go: a capture pass for one trajectory, asked as the connected person. */
export type CaptureDestination = (
  target: { openbotUrl: string; token: string },
  trajectoryId: string,
) => Promise<TrajectoryGrant>;
