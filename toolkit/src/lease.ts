/**
 * Keeping a thread's lock while a run works, shared by every turn that takes one.
 */

/*
 * Escouade (#106) : les deux refus du verrou de conversation, tels que les lève la plateforme locale
 * (`ThreadLocks`, `server/src/runtime/local-thread-platform.ts`). Ils remplacent l'erreur
 * `PlatformRequestError` du client d'Intelligence (409 `THREAD_LOCK_FAILED` à la prise, 409
 * `THREAD_LOCK_RENEWAL_FAILED` au renouvellement), que plus rien ne lève depuis #31. Tant que ce
 * fichier ne reconnaissait que celle-là, une conversation occupée faisait échouer un objectif au
 * lieu de le remettre en file, et un verrou perdu n'arrêtait le tour qu'à son expiration.
 *
 * Déclarées ici, pour être reconnues par leur classe et non par leur nom : `agents/handoff-delivery.ts`
 * a sa propre `ThreadBusyError`, qui ne dit pas la même chose.
 */

/**
 * Escouade (#435) : le code stable de chaque refus du verrou. Le texte d'un refus change : il est
 * passé de l'anglais d'Intelligence au français avec #106, et la règle de `plainFailure`
 * (`server/src/tasks/state.ts`) qui cherchait « lock » dans le texte ne les reconnaissait plus. Le
 * code, lui, ne change pas : c'est lui que porte la raison d'un échec (`failureReason`), et lui que
 * `plainFailure` lit, jamais la phrase.
 */
export const LOCK_REFUSAL_CODES = [
  "THREAD_BUSY",
  "THREAD_LOCK_LOST",
  "THREAD_LOCK_LAPSED",
] as const;
export type LockRefusalCode = (typeof LOCK_REFUSAL_CODES)[number];

/** Un autre run tient la conversation : rien n'a tourné, l'appelant peut réessayer plus tard. */
export class ThreadBusyError extends Error {
  readonly status = 409;
  readonly code: LockRefusalCode = "THREAD_BUSY";
  constructor(threadId: string) {
    super(`La conversation ${threadId} est déjà en cours.`);
    this.name = "ThreadBusyError";
  }
}

/** Le verrou n'est plus détenu par ce run : expiré, ou repris par un autre. */
export class ThreadLockLostError extends Error {
  readonly status = 409;
  readonly code: LockRefusalCode = "THREAD_LOCK_LOST";
  constructor(threadId: string) {
    super(`Le verrou de la conversation ${threadId} a été perdu.`);
    this.name = "ThreadLockLostError";
  }
}

/**
 * Whether a failed renewal means the lock now belongs to somebody else.
 *
 * The platform refuses a renewal for a lock this run no longer owns — expired, or taken by another
 * run — with {@link ThreadLockLostError}. That is the fast way to find out. It is not the only one:
 * `keepLease` also stops once renewals have failed for longer than the lock lives, whatever the
 * failures were.
 */
export function isLockConflict(error: unknown): boolean {
  return (
    error instanceof ThreadLockLostError || error instanceof ThreadBusyError
  );
}

/**
 * Whether a run could not take a conversation's lock because another run holds it, so nothing ran
 * and trying again later is safe.
 *
 * The platform refuses the acquire with {@link ThreadBusyError} while a run is going in that
 * conversation: a goal started from a conversation, by a Bot that is still writing its answer
 * there, is refused this way.
 */
export function isThreadBusy(error: unknown): boolean {
  return error instanceof ThreadBusyError;
}

/**
 * No renewal has succeeded for nearly as long as the lock lives, so it will have lapsed before the
 * next one could land, whatever the reason was.
 */
export class LockLapsedError extends Error {
  override name = "LockLapsedError";
  readonly code: LockRefusalCode = "THREAD_LOCK_LAPSED";
  constructor(lifetimeMs: number) {
    super(
      `The conversation's lock has not been renewed within its ${Math.round(lifetimeMs / 1000)}s lifetime, so it is lapsing and may be somebody else's.`,
    );
  }
}

/**
 * Escouade (#435) : le code d'un refus du verrou, reconnu par sa classe comme dans `isLockConflict`
 * et `isThreadBusy` ; rien pour toute autre erreur, même si elle porte l'un de ces noms ou codes.
 */
export function lockRefusalCode(error: unknown): LockRefusalCode | undefined {
  return error instanceof ThreadBusyError ||
    error instanceof ThreadLockLostError ||
    error instanceof LockLapsedError
    ? error.code
    : undefined;
}

/**
 * Renew a held lock every `everyMs` until stopped, and say when it is lost.
 *
 * Lost means one of two things, and either one stops the heartbeat and calls `onLost`, once:
 *
 * - A renewal is refused as a conflict ({@link isLockConflict}): somebody else holds it now.
 * - No renewal has succeeded for so long that the lock will have lapsed before the next tick:
 *   longer than `lifetimeMs - everyMs`, whatever the failures were — network errors, 5xx, 401, a
 *   request that never settles. Checked on each tick rather than when a renewal fails, because a
 *   renewal that hangs never fails. One interval short of the lifetime, so the turn stops while the
 *   lock is still its own rather than up to one interval after it has gone.
 *
 * Anything else is a renewal that did not land this time and is skipped; the next tick tries again.
 * That is the point of the lifetime: a blip shorter than it rides through, instead of stopping the
 * turn and having it re-run from the start. `lifetimeMs` counts from when this is called, which is
 * right after the lock was acquired with that lifetime.
 */
export function keepLease(input: {
  renew: () => Promise<unknown>;
  everyMs: number;
  lifetimeMs: number;
  onLost: (error: unknown) => void;
  /** The clock, for tests. */
  now?: () => number;
}): { stop: () => void } {
  const { renew, everyMs, lifetimeMs, onLost, now = Date.now } = input;
  // The last moment a tick can find the lock unrenewed and still stop before it lapses.
  const giveUpAfterMs = Math.max(lifetimeMs - everyMs, 0);
  let renewedAt = now();
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    if (heartbeat === undefined) return;
    clearInterval(heartbeat);
    heartbeat = undefined;
  };
  const lose = (error: unknown) => {
    if (heartbeat === undefined) return;
    stop();
    onLost(error);
  };
  heartbeat = setInterval(() => {
    if (now() - renewedAt > giveUpAfterMs) {
      lose(new LockLapsedError(lifetimeMs));
      return;
    }
    const asked = now();
    void renew().then(
      () => {
        // A renewal that lands late still only extends the lock from when it was asked for.
        if (heartbeat !== undefined) renewedAt = Math.max(renewedAt, asked);
      },
      (error: unknown) => {
        if (isLockConflict(error)) lose(error);
      },
    );
  }, everyMs);
  // So a heartbeat that is still pending cannot hold a one-shot process open.
  heartbeat.unref?.();
  return { stop };
}
