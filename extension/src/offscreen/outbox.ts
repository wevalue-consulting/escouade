import {
  type CapturedEvent,
  EVENT_BUDGET_BYTES,
  type JsonValue,
  MAX_EVENT_BYTES,
  MAX_TIMESTAMP_MS,
  sanitiseForIntelligence,
  trimEvent,
} from "@openbot/shared/recorder-masking";
import { openRecorderDatabase, requestToPromise, tx } from "../shared/database";

export type OutboxEvent = {
  trajectoryId: string;
  seq: number;
  event: CapturedEvent & { value: Record<string, JsonValue> };
  bytes: number;
};

/** One trajectory's own record in the meta store. */
export type TrajectoryMeta = {
  recordingId: string;
  title: string;
  pushed: number;
  outcomeQueued: boolean;
  droppedPending: number;
  stopped: boolean;
  /** Rollover: the trajectory this one continues in. Only an earlier version rolled a long recording over. */
  next?: string;
  /** Only an earlier version set it: every event of this trajectory had left the browser, so nothing of it is kept. */
  closed?: boolean;
};

type StoredEvent = OutboxEvent["event"];

const MAX_NAME_CODE_POINTS = 200;

const isRecord = (value: unknown): value is Record<string, JsonValue> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const byteLength = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value)).length;

const sanitise = (event: StoredEvent): StoredEvent =>
  sanitiseForIntelligence(
    event as unknown as JsonValue,
  ) as unknown as StoredEvent;

/**
 * An event in the form the outbox keeps, as every version of the Recorder kept it: the value wrapped with its seq, the
 * name cut to 200 code points, an impossible timestamp replaced, an oversize event trimmed, and sanitising last, so no
 * NUL and no lone surrogate is stored. Null: still too large, so it is not kept.
 */
export function prepareOutboxEvent(
  event: CapturedEvent,
  seq: number,
  queuedAt: number,
): { event: StoredEvent; bytes: number } | null {
  const original = event.value;
  const fields =
    isRecord(original) && !Object.hasOwn(original, "seq")
      ? original
      : { data: original };
  const timestamp =
    typeof event.timestamp === "number" &&
    event.timestamp > 0 &&
    event.timestamp <= MAX_TIMESTAMP_MS
      ? event.timestamp
      : queuedAt;
  let stored = sanitise({
    type: "CUSTOM",
    name: Array.from(event.name).slice(0, MAX_NAME_CODE_POINTS).join(""),
    timestamp,
    value: { ...fields, seq },
  });
  if (byteLength(stored) > MAX_EVENT_BYTES) {
    const trimmed = trimEvent(stored, EVENT_BUDGET_BYTES).event;
    const value = isRecord(trimmed.value)
      ? trimmed.value
      : { data: trimmed.value };
    stored = { ...trimmed, value: { ...value, seq } };
    if (byteLength(stored) > MAX_EVENT_BYTES) return null;
  }
  stored = sanitise(stored);
  return { event: stored, bytes: byteLength(stored) };
}

/** The meta key prefix a trajectory's own record lives under; `trajectories()` counts these as well as stored events. */
export const TRAJECTORY_META_PREFIX = "trajectory:";

export const trajectoryMetaKey = (trajectoryId: string) =>
  `${TRAJECTORY_META_PREFIX}${trajectoryId}`;

/** Where the meta store notes that a trajectory took a held step (by its key, steps.ts `Pending.key`): kept until the
 * trajectory's records go, so a step the service worker sends again after a restart or a quit is never stored twice. */
const stepKeyPrefix = (trajectoryId: string) => `step:${trajectoryId}:`;
const stepRange = (trajectoryId: string) =>
  IDBKeyRange.bound(
    stepKeyPrefix(trajectoryId),
    `${stepKeyPrefix(trajectoryId)}\uffff`,
  );

export type Outbox = {
  /** Stores the event; with `stepKey`, notes in the same transaction that its trajectory took that held step. */
  put(item: OutboxEvent, stepKey?: string): Promise<void>;
  /** Whether any of these trajectories took the held step with this key. */
  hasStep(trajectoryIds: readonly string[], stepKey: string): Promise<boolean>;
  oldest(
    trajectoryId: string,
    maxEvents: number,
    maxBytes: number,
  ): Promise<OutboxEvent[]>;
  remove(trajectoryId: string, seqs: number[]): Promise<void>;
  count(trajectoryId: string): Promise<number>;
  clear(trajectoryId: string): Promise<void>;
  /** Every trajectory with events or meta. */
  trajectories(): Promise<string[]>;
  getMeta<T>(key: string): Promise<T | undefined>;
  setMeta<T>(key: string, value: T): Promise<void>;
};

const trajectoryRange = (trajectoryId: string) =>
  IDBKeyRange.bound([trajectoryId, -Infinity], [trajectoryId, Infinity]);

/**
 * Where a recording is kept in this browser (keeper.ts), in the shared Recorder database ("events" and "meta"; the
 * schema lives in database.ts). `put` uses IndexedDB `add`, so a reused [trajectoryId, seq] rejects instead of
 * replacing an event.
 */
export async function openOutbox(databaseName?: string): Promise<Outbox> {
  const db = await openRecorderDatabase(databaseName);
  return {
    put: (item, stepKey) =>
      tx(db, ["events", "meta"], "readwrite", (t) => {
        t.objectStore("events").add(item);
        if (stepKey !== undefined)
          t.objectStore("meta").put(
            true,
            `${stepKeyPrefix(item.trajectoryId)}${stepKey}`,
          );
      }),

    hasStep: (trajectoryIds, stepKey) =>
      tx(db, ["meta"], "readonly", async (t) => {
        const meta = t.objectStore("meta");
        for (const trajectoryId of trajectoryIds) {
          const found = await requestToPromise(
            meta.count(`${stepKeyPrefix(trajectoryId)}${stepKey}`),
          );
          if (found > 0) return true;
        }
        return false;
      }),

    oldest: (trajectoryId, maxEvents, maxBytes) =>
      tx(
        db,
        ["events"],
        "readonly",
        (t) =>
          new Promise<OutboxEvent[]>((resolve, reject) => {
            const found: OutboxEvent[] = [];
            let bytes = 0;
            const request = t
              .objectStore("events")
              .openCursor(trajectoryRange(trajectoryId));
            request.onerror = () =>
              reject(request.error ?? new Error("The outbox read failed."));
            request.onsuccess = () => {
              const cursor = request.result;
              if (!cursor) return resolve(found);
              const next = cursor.value as OutboxEvent;
              // A lone event larger than the byte limit still goes out by itself, so it cannot stall the queue.
              if (
                found.length >= maxEvents ||
                (found.length > 0 && bytes + next.bytes > maxBytes)
              ) {
                return resolve(found);
              }
              found.push(next);
              bytes += next.bytes;
              cursor.continue();
            };
          }),
      ),

    remove: (trajectoryId, seqs) =>
      tx(db, ["events"], "readwrite", (t) => {
        const store = t.objectStore("events");
        for (const seq of seqs) store.delete([trajectoryId, seq]);
      }),

    count: (trajectoryId) =>
      tx(db, ["events"], "readonly", (t) =>
        requestToPromise(
          t.objectStore("events").count(trajectoryRange(trajectoryId)),
        ),
      ),

    clear: (trajectoryId) =>
      tx(db, ["events", "meta"], "readwrite", (t) => {
        t.objectStore("events").delete(trajectoryRange(trajectoryId));
        t.objectStore("meta").delete(trajectoryMetaKey(trajectoryId));
        t.objectStore("meta").delete(stepRange(trajectoryId));
      }),

    trajectories: () =>
      tx(db, ["events", "meta"], "readonly", async (t) => {
        const ids = new Set<string>();
        const eventKeys = await requestToPromise(
          t.objectStore("events").getAllKeys(),
        );
        for (const key of eventKeys) ids.add((key as [string, number])[0]);
        const metaKeys = await requestToPromise(
          t
            .objectStore("meta")
            .getAllKeys(
              IDBKeyRange.bound(
                TRAJECTORY_META_PREFIX,
                `${TRAJECTORY_META_PREFIX}\uffff`,
              ),
            ),
        );
        for (const key of metaKeys) {
          ids.add(String(key).slice(TRAJECTORY_META_PREFIX.length));
        }
        return [...ids];
      }),

    getMeta: <T>(key: string) =>
      tx(db, ["meta"], "readonly", (t) =>
        requestToPromise(t.objectStore("meta").get(key)),
      ) as Promise<T | undefined>,

    setMeta: (key, value) =>
      tx(db, ["meta"], "readwrite", (t) => {
        t.objectStore("meta").put(value, key);
      }),
  };
}
