/** Durable, request-scoped browser handoff shared by the computer, API, and app. */
export type HandoffStatus =
  | "waiting"
  | "taken"
  | "completed"
  | "cancelled"
  | "expired"
  | "interrupted";
export type HandoffSource =
  | "model"
  | "cloudflare"
  | "visible-challenge"
  | "manual";
export type HandoffRequest = {
  id: string;
  toolCallId?: string;
  reason: string;
  source: HandoffSource;
  status: HandoffStatus;
  createdAt: string;
  updatedAt: string;
  expiresAt?: string;
  finishedAt?: string;
  /**
   * Escouade (#1868) : la personne qui a rendu la main ou annulé la demande. Le serveur l'envoie
   * toujours : un travail en attente ne reprend que si c'est la sienne.
   */
  finishedBy?: string;
  interruption?: string;
  /**
   * The page the request was raised on, so a browser that comes back blank can be sent there again
   * before a person is asked to solve it. http(s) only; absent when the page was blank.
   */
  url?: string;
  /**
   * Set only on a request a restart interrupted while it still holds its page: the one case a later
   * request may reopen that page. A stop or reset clears it, and so does the help TTL running out.
   */
  keepsPage?: boolean;
};
/**
 * Escouade (#1872) : pourquoi la valeur qu'une personne a donnée n'est pas dans le champ. Le champ n'est
 * plus sur la page ; il y est, mais ne l'a pas prise (lecture seule, désactivé, recouvert, d'une autre sorte) ; ou le
 * navigateur n'a pas répondu, et rien ne dit que la valeur y est.
 */
export type SecretProblem = "field-gone" | "field-refused" | "unknown";
/**
 * Escouade (#1868) : ce qu'est devenue la dernière demande de secret. Jamais la valeur, ni sa longueur.
 * Gardée en mémoire seulement : la page qui l'attendait ne survit pas non plus à un redémarrage.
 */
export type SecretRequestState = {
  id: string;
  /** `taken` : une personne a pris la main au lieu de remplir le champ ; la suite est `requestId`. */
  status: "waiting" | "supplied" | "taken" | "expired" | "closed" | "failed";
  /** Qui l'a donné. */
  by?: string;
  requestId?: string;
  /** Escouade (#1872) : avec `failed`, la valeur donnée n'est pas dans le champ. */
  problem?: SecretProblem;
};
export type ComputerControlState = {
  holder: "bot" | "human";
  since: string;
  requested: boolean;
  reason?: string;
  request?: HandoffRequest;
  transitioning: boolean;
  resumeSnapshotRequired: boolean;
  /** A person had the page when the computer stopped, so they must check it before the Bot acts. */
  recoveryRequired: boolean;
  secretWanted?: string;
  secretRef?: string;
  secretSnapshotId?: number;
  secretRequest?: SecretRequestState;
  /**
   * Escouade (#1868) : ajouté par le serveur, jamais par l'ordinateur. L'appel d'outil dont il relance
   * lui-même le tour (une tâche programmée, un objectif, un groupe, et depuis #1871 une tâche confiée ou
   * une conversation à deux menée sans onglet) : l'application ne le relance pas en plus. L'appel, et non
   * la demande : un tour lancé depuis un onglet peut attendre la même demande qu'une tâche, et lui, le
   * serveur ne le relance pas.
   */
  resumedByServer?: string;
  /**
   * The user id of the person holding the wheel, while `holder` is `human` and they took it with `by`. Recording in a
   * Bot's browser and its bar are theirs alone (`shared/bot-browser.ts`).
   */
  heldBy?: string;
};
/**
 * Who asked for the wheel, of the two that can ask through `/control/request`: the Bot, stuck and asking a person to
 * step in (`model`, the default), or a person taking the wheel themselves (`manual`), whose reason is the app's own
 * words for asking rather than anything the Bot needs. The computer records the challenges it detects itself.
 */
export type RequestHelpSource = Extract<HandoffSource, "model" | "manual">;
export type RequestHelpInput = {
  reason: string;
  toolCallId?: string;
  source?: RequestHelpSource;
};
export type ControlRequestInput = {
  requestId: string;
  /**
   * The user id of the person asking. On a take it is kept as `heldBy`; on a release or a cancel, as the request's
   * `finishedBy` (Escouade, #1868). The server always sends it.
   */
  by?: string;
};
export type BrowserChallenge = {
  kind: "cloudflare" | "visible-challenge";
  reason: string;
  requestId: string;
};
