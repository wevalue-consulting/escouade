// Les verdicts de la passe de capture et leurs phrases. Escouade (#32) : plus rien ne demande de passe
// à OpenBot (la route est retirée avec Learning) ; le transport qui en recevait une reste, sans
// destination en production (shared/destination.ts). Les phrases restent aussi : un enregistrement
// gardé dans ce navigateur par une version d'avant porte encore l'une d'elles, que le popup affiche.

/** The table's verdicts for the pass stage (rows 1-23a). Every one keeps every queued event; signed-out keeps them for the
 * person who recorded them until they connect this browser again (Decision 19). */
export type GrantVerdict =
  | { kind: "retry"; reason: string; retryAfterMs?: number }
  | { kind: "hold"; code: string; hint: string } // stop (hold): keep events, try again every 5 minutes
  | { kind: "park"; code: string; hint: string } // stop (park): keep events, try again at the next browser start
  | { kind: "proxy"; hint: string } // keep events, take a fresh pass within seconds a few times, then hold
  | { kind: "signed-out"; reason: "revoked" | "removed" | "organization" };

export class GrantError extends Error {
  constructor(readonly verdict: GrantVerdict) {
    super(verdict.kind);
    this.name = "GrantError";
  }
}

/** Fixed sentences per code, never the server's text. `<status>` is replaced with the HTTP status. */
export const PASS_HINTS: Record<string, string> = {
  INVALID_REQUEST:
    "Learning capture is off: the Recorder sent OpenBot's backend a request it could not read.",
  FORBIDDEN:
    "Learning capture is off: your OpenBot account has no role that may record.",
  NOT_FOUND:
    "Learning capture is off: OpenBot says this recording belongs to another person.",
  IDENTITY_REQUIRED:
    "Learning capture is paused: OpenBot could not tell its backend who you are.",
  INTELLIGENCE_RUNTIME_REQUIRED:
    "Learning capture is off: this OpenBot is not connected to its backend.",
  INVALID_GRANT:
    "Learning capture is paused: OpenBot's backend answered the capture pass in a form the Recorder cannot use.",
  REFUSED:
    "Learning capture is paused: OpenBot's backend refused the capture pass (<status>).",
  TRAJECTORIES_UNAVAILABLE:
    "Learning capture is off: Product Trajectories are turned off in OpenBot's backend (FF_LEARNING_TRAJECTORIES).",
  TRAJECTORIES_NOT_ENABLED:
    "Learning capture is paused: OpenBot's backend says this organization's licence does not include Product Trajectories, that its billing is blocked, or that it could not check right now.",
  VALIDATION_ERROR:
    "Learning capture is off: OpenBot's backend refused the recording's request.",
  TRAJECTORY_APP_USER_CONFLICT:
    "Learning capture is off: OpenBot's backend already holds this recording for someone else.",
  LEARNING_CONTAINER_NOT_FOUND:
    "Learning capture is paused: OpenBot's backend could not find your Learning space.",
  UNAUTHORIZED: "Learning capture is paused: OpenBot refused the capture pass.",
  GATEWAY_NOT_ALLOWED:
    "Learning capture is off: the capture pass pointed at a backend address your organization does not allow.",
  PROXY_AUTHENTICATION:
    "Learning capture is paused: this browser's network proxy has not let the capture pass through yet (407).",
  UNKNOWN_ANSWER:
    "Learning capture is paused: the capture pass got an answer the Recorder does not know (<status>).",
};
