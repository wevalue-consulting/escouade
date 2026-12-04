// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Comment le composeur dicte, et s'il a un micro (#110).
 *
 * - `recording` : le déploiement a un fournisseur de transcription (`TRANSCRIPTION_*`). Le composeur
 *   enregistre, le serveur transcrit. Ce mode l'emporte toujours.
 * - `live` : pas de fournisseur, mais le serveur permet la dictée du navigateur
 *   (`OPENBOT_BROWSER_DICTATION`, annoncée par /api/capabilities) et ce poste sait reconnaître la
 *   parole sur l'appareil. Les mots arrivent dans la zone de saisie pendant qu'on parle.
 * - `null` : ni l'un ni l'autre, et aucun micro.
 *
 * Fermé dans le doute : un serveur qui n'annonce pas `browserDictation: true` (réglage coupé, serveur
 * trop ancien, capacités illisibles) n'a pas de micro « live ». Dans un navigateur, il en faut encore
 * une réponse de `available()` qui promet la reconnaissance sur l'appareil : la langue y est, ou s'y
 * télécharge au clic. Ailleurs (`unavailable`, `unsupported`, réponse pas encore arrivée), pas de
 * micro. La fenêtre OpenBot Desktop reconnaît la parole sur l'appareil par l'app de bureau
 * (@/lib/desktop/speech) : le réglage seul en décide.
 */
import type { OnDeviceSpeech } from "@openbot/shared/on-device-speech";
import type { DeploymentCapabilities } from "@/lib/deployment/queries";
import type { LiveSource } from "./live";

export type DictationMode = "recording" | "live" | null;

/** Les réponses de `available()` qui promettent la reconnaissance sur l'appareil, au besoin après un téléchargement. */
const ON_DEVICE = new Set<OnDeviceSpeech | undefined>([
  "available",
  "downloadable",
  "downloading",
]);

export function dictationMode(
  capabilities:
    | Pick<DeploymentCapabilities, "transcription" | "browserDictation">
    | undefined,
  source: LiveSource | null,
  onDevice: OnDeviceSpeech | undefined,
): DictationMode {
  if (capabilities?.transcription === true) return "recording";
  if (capabilities?.browserDictation !== true || !source) return null;
  if (source.platform !== "browser") return "live";
  return ON_DEVICE.has(onDevice) ? "live" : null;
}
