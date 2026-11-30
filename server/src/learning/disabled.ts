import type { LearningSpaceState } from "@openbot/shared/recorder-api";
import type { PersonalLearningSpaces } from "./personal-space";
import { personalLearningContainerId } from "./personal-space";

/**
 * Automatic Learning quand il n'y a pas de CopilotKit Intelligence (`THREAD_STORE=postgres`).
 *
 * Learning vit entièrement dans Intelligence : conteneurs, propositions de Skills, revue. Sans
 * Intelligence, il est désactivé, sans erreur au démarrage et sans aucun appel réseau. Une
 * réécriture locale éventuelle viendra plus tard (plan de retrait, lot 3).
 */

export class LearningUnavailableError extends Error {
  readonly status = 503;
  constructor() {
    super(
      "Automatic Learning demande CopilotKit Intelligence, et ce déploiement tient ses conversations lui-même (THREAD_STORE=postgres).",
    );
    this.name = "LearningUnavailableError";
  }
}

/** Pour une fermeture qui ne doit jamais être appelée quand Learning est désactivé. */
export function learningUnavailable(): never {
  throw new LearningUnavailableError();
}

/**
 * Les espaces Learning personnels, désactivés : personne n'en a (`unassigned`, l'état que le
 * Recorder connaît déjà pour « Automatic Learning est coupé »), aucune capture n'en rejoint, et
 * rien n'est créé.
 */
export function disabledPersonalLearningSpaces(): PersonalLearningSpaces {
  const off: LearningSpaceState = { state: "unassigned", containerId: null };
  return {
    containerFor: personalLearningContainerId,
    state: async () => off,
    kick: () => {},
  };
}
