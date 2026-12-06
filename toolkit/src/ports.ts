import type { HeadlessTool } from "./headless-tools";
import type { AuditInitiator } from "./initiator";

/**
 * What the toolkit needs from its host, named so the turn code can be read without the server.
 *
 * Each port is the narrowest shape the turn code calls. The server supplies the implementations.
 */

/**
 * Whether a turn may start, and the signal that stops it if that changes while it runs.
 *
 * Throws to refuse: a paused Bot, or a person without "Use Bots" or on a model off the allowlist.
 * Resolves with a signal that aborts when the Bot is paused mid-turn, joined with the caller's own
 * signal when there is one.
 */
export type TurnAdmission = (input: {
  ownerUserId: string;
  agentId: string;
  /** The conversation whose saved model the host should judge. Absent uses the default. */
  threadId?: string;
  signal?: AbortSignal;
  /**
   * Ce tour poursuit un tour déjà admis : la reprise après une validation, le tour d'un sous-agent
   * pendant le tour qui l'a lancé, ou un pas de relais qui revient dans la conversation de la
   * personne. La pause et les capacités s'appliquent encore ; un budget de jetons, non : un tour en
   * cours n'est pas coupé (#69).
   */
  continuing?: boolean;
  /**
   * Escouade (#83) : la chaîne que ce tour porte déjà, quand il en hérite (une consultation, un
   * relais, une reprise après validation). L'admission ne crée l'identifiant que s'il n'y en a pas.
   */
  chain?: string;
  /**
   * Escouade (#308) : l'identifiant du run de ce tour, créé avant l'admission. L'hôte relève sous
   * lui le tour qu'il admet : une ligne d'utilisation, comme la porte HTTP en écrit une pour un run
   * du navigateur. Absent, le tour n'appelle aucun modèle (la réponse d'un relais, redite telle
   * quelle dans la conversation de la personne) : l'hôte n'en relève rien.
   */
  runId?: string;
}) => Promise<AbortSignal | AdmittedTurn>;

/**
 * Escouade (#83) : un tour admis, avec la chaîne de la demande à laquelle il appartient. Une
 * admission qui ne rend qu'un signal (un faux de test) laisse au tour la chaîne qu'il portait.
 */
export type AdmittedTurn = { signal: AbortSignal; chain?: string };

/** Le signal et la chaîne d'un tour admis, quelle que soit la forme que l'admission a rendue. */
export function admittedTurn(
  admitted: AbortSignal | AdmittedTurn,
  carried?: string,
): { signal: AbortSignal; chain?: string } {
  if (admitted instanceof AbortSignal)
    return { signal: admitted, ...(carried ? { chain: carried } : {}) };
  const chain = admitted.chain ?? carried;
  return { signal: admitted.signal, ...(chain ? { chain } : {}) };
}

/**
 * The display components a Bot can draw in a turn with no browser, so it can still answer with a
 * chart. The server's catalog is `headlessComponentCatalog` in components/headless.ts.
 */
export type ComponentCatalog = {
  /** Every component's tool name, so a turn can tell which of its tool calls drew one. */
  names: ReadonlySet<string>;
  /** The component tools this Bot is offered, decided as the browser would decide them. */
  toolsForTurn: (input: {
    agentId: string;
    ownerUserId: string;
    initiator: AuditInitiator;
  }) => Promise<HeadlessTool[]>;
};

/**
 * The conversation's run lock.
 *
 * ONE RUN AT A TIME PER CONVERSATION, taken before anything is streamed. The platform hands the lock
 * out through an ordinary authenticated call and hands back the token that proves it: a run that
 * skips this and starts streaming is refused, because it is claiming to be a run nobody was told
 * about. That is what every delivery did before this existed, and the refusal read like a platform
 * limitation rather than a missing step.
 *
 * Taken with `NX`, so a conversation somebody else is already running in refuses rather than queues.
 * That is the right answer and the hop simply waits its turn: it is released back to the queue and
 * tried again, which is a wait rather than a failure.
 */
export type ThreadLock = {
  /**
   * The run id the platform issued, or null when somebody else is running in this conversation.
   *
   * ITS OWN ID, NOT THE ONE ASKED FOR. That id is what the gateway checks every streamed event
   * against, so a run that used the local one would be claiming to be a run nobody was told about.
   */
  acquire: (input: {
    threadId: string;
    runId: string;
    userId: string;
    agentId: string;
  }) => Promise<{ runId: string } | null>;
  /** Keep it while the addressed Bot works. The lock expires on its own otherwise. */
  renew: (input: { threadId: string; runId: string }) => Promise<void>;
  /** Give it back, so the next run does not wait out the whole expiry. */
  release: (input: { threadId: string; runId: string }) => Promise<void>;
};
