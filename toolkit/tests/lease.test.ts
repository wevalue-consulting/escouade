import { describe, expect, test } from "bun:test";
import {
  isLockConflict,
  isThreadBusy,
  keepLease,
  LOCK_REFUSAL_CODES,
  LockLapsedError,
  lockRefusalCode,
  ThreadBusyError,
  ThreadLockLostError,
} from "../src/lease";

/** Another error carrying a status, as an HTTP client or an outage raises it. */
function statusError(status: number): Error {
  return Object.assign(new Error(`status ${status}`), { status });
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/*
 * Escouade (#106) : la plateforme locale refuse le verrou par `ThreadBusyError` (à la prise) et
 * `ThreadLockLostError` (au renouvellement). L'erreur `PlatformRequestError` du client d'Intelligence
 * n'est plus levée par rien, et n'est plus reconnue.
 */
describe("isLockConflict", () => {
  test("a lost lock, or one another run holds, belongs to somebody else", () => {
    expect(isLockConflict(new ThreadLockLostError("t"))).toBe(true);
    expect(isLockConflict(new ThreadBusyError("t"))).toBe(true);
  });

  test("nothing else is: another status, a network failure, the old Intelligence error", () => {
    for (const status of [401, 404, 409, 500, 503])
      expect(isLockConflict(statusError(status))).toBe(false);
    expect(isLockConflict(new TypeError("fetch failed"))).toBe(false);
    // Same name, same status, another class: the name alone is not enough.
    expect(
      isLockConflict(
        Object.assign(new Error("x"), {
          name: "ThreadLockLostError",
          status: 409,
        }),
      ),
    ).toBe(false);
    expect(
      isLockConflict(
        Object.assign(
          new Error(
            "Intelligence platform error 409: THREAD_LOCK_RENEWAL_FAILED",
          ),
          { name: "PlatformRequestError", status: 409 },
        ),
      ),
    ).toBe(false);
    expect(isLockConflict(undefined)).toBe(false);
  });
});

describe("isThreadBusy", () => {
  test("a lock refused because another run holds it is busy", () => {
    expect(isThreadBusy(new ThreadBusyError("t"))).toBe(true);
  });

  test("anything else is not: a lost renewal, another status, another class of the same name", () => {
    expect(isThreadBusy(new ThreadLockLostError("t"))).toBe(false);
    expect(isThreadBusy(statusError(409))).toBe(false);
    expect(isThreadBusy(new TypeError("fetch failed"))).toBe(false);
    // `agents/handoff-delivery.ts` has its own ThreadBusyError, which says something else.
    expect(
      isThreadBusy(Object.assign(new Error("x"), { name: "ThreadBusyError" })),
    ).toBe(false);
  });
});

/*
 * Escouade (#435) : le code stable d'un refus du verrou, que la raison d'un échec porte et que
 * `plainFailure` (`server/src/tasks/state.ts`) lit à la place du texte, passé en français avec #106.
 */
describe("lockRefusalCode", () => {
  test("each refusal has its code, by its class", () => {
    expect(lockRefusalCode(new ThreadBusyError("t"))).toBe("THREAD_BUSY");
    expect(lockRefusalCode(new ThreadLockLostError("t"))).toBe(
      "THREAD_LOCK_LOST",
    );
    expect(lockRefusalCode(new LockLapsedError(30_000))).toBe(
      "THREAD_LOCK_LAPSED",
    );
    expect([...LOCK_REFUSAL_CODES].sort()).toEqual([
      "THREAD_BUSY",
      "THREAD_LOCK_LAPSED",
      "THREAD_LOCK_LOST",
    ]);
  });

  test("anything else has none, whatever its name, code or text", () => {
    expect(
      lockRefusalCode(
        Object.assign(new Error("La conversation t est déjà en cours."), {
          name: "ThreadBusyError",
          code: "THREAD_BUSY",
        }),
      ),
    ).toBeUndefined();
    expect(lockRefusalCode(statusError(409))).toBeUndefined();
    expect(lockRefusalCode(new TypeError("fetch failed"))).toBeUndefined();
    expect(lockRefusalCode("THREAD_BUSY")).toBeUndefined();
    expect(lockRefusalCode(undefined)).toBeUndefined();
  });
});

describe("keepLease", () => {
  test("renews until stopped", async () => {
    let renewals = 0;
    const lease = keepLease({
      renew: async () => {
        renewals += 1;
      },
      everyMs: 2,
      lifetimeMs: 60_000,
      onLost: () => {
        throw new Error("not lost");
      },
    });
    await wait(20);
    lease.stop();
    const after = renewals;
    await wait(20);
    expect(after).toBeGreaterThan(1);
    expect(renewals).toBe(after);
  });

  test("a conflict stops the heartbeat and is reported once", async () => {
    const lost: unknown[] = [];
    let renewals = 0;
    keepLease({
      renew: async () => {
        renewals += 1;
        throw new ThreadLockLostError("t");
      },
      everyMs: 2,
      lifetimeMs: 60_000,
      onLost: (error) => lost.push(error),
    });
    await wait(30);
    expect(lost).toHaveLength(1);
    expect(renewals).toBe(1);
  });

  test("a renewal that merely failed is skipped, and the next one still runs", async () => {
    const lost: unknown[] = [];
    let renewals = 0;
    const lease = keepLease({
      renew: async () => {
        renewals += 1;
        throw renewals % 2 ? new TypeError("fetch failed") : statusError(503);
      },
      everyMs: 2,
      lifetimeMs: 60_000,
      onLost: (error) => lost.push(error),
    });
    await wait(30);
    lease.stop();
    expect(renewals).toBeGreaterThan(2);
    expect(lost).toEqual([]);
  });

  /*
   * The time limit, on a clock each renewal moves forward by 10ms, so how many renewals fit in the
   * lifetime is exact rather than a matter of how fast the machine is.
   */
  test("failures that outlast the lifetime lose the lock, once, whatever they were", async () => {
    let clock = 0;
    let renewals = 0;
    const lost: unknown[] = [];
    keepLease({
      renew: async () => {
        renewals += 1;
        clock += 10;
        throw statusError(503);
      },
      everyMs: 1,
      lifetimeMs: 35,
      now: () => clock,
      onLost: (error) => lost.push(error),
    });
    await wait(40);
    expect(lost).toHaveLength(1);
    expect(lost[0]).toBeInstanceOf(LockLapsedError);
    // Asked at 0, 10, 20 and 30; at 40 the lock has gone 40ms unrenewed, past 35 - 1.
    expect(renewals).toBe(4);
  });

  test("it gives up one interval before the lifetime, while the lock is still held", async () => {
    // The clock moves one interval per tick here, as it does for real.
    let clock = 0;
    let renewals = 0;
    const lostAt: number[] = [];
    keepLease({
      renew: async () => {
        renewals += 1;
        clock += 10;
        throw statusError(503);
      },
      everyMs: 10,
      lifetimeMs: 35,
      now: () => clock,
      onLost: () => lostAt.push(clock),
    });
    await wait(80);
    // Asked at 0, 10 and 20. At 30 the next tick would land at 40, past the 35ms lifetime, so it
    // stops now, at 30, with the lock still its own.
    expect(renewals).toBe(3);
    expect(lostAt).toEqual([30]);
  });

  test("a renewal that never settles still loses the lock when the lifetime passes", async () => {
    let clock = 0;
    const lost: unknown[] = [];
    keepLease({
      renew: () => {
        clock += 10;
        return new Promise(() => {});
      },
      everyMs: 1,
      lifetimeMs: 35,
      now: () => clock,
      onLost: (error) => lost.push(error),
    });
    await wait(40);
    expect(lost).toHaveLength(1);
    expect(lost[0]).toBeInstanceOf(LockLapsedError);
  });

  test("a success inside the lifetime starts it again, so occasional blips never lose the lock", async () => {
    let clock = 0;
    let renewals = 0;
    const lost: unknown[] = [];
    const lease = keepLease({
      renew: async () => {
        renewals += 1;
        clock += 10;
        // Two failures, then a success, over and over: never 35ms without a renewal landing.
        if (renewals % 3) throw new TypeError("fetch failed");
      },
      everyMs: 1,
      lifetimeMs: 35,
      now: () => clock,
      onLost: (error) => lost.push(error),
    });
    await wait(40);
    lease.stop();
    expect(renewals).toBeGreaterThan(6);
    expect(lost).toEqual([]);
  });
});
