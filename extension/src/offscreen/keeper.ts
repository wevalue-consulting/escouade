// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type {
  CapturedEvent,
  JsonValue,
} from "@openbot/shared/recorder-masking";
import {
  type Outbox,
  prepareOutboxEvent,
  type TrajectoryMeta,
  trajectoryMetaKey,
} from "./outbox";

/**
 * Escouade (#139) : un enregistrement est gardé dans ce navigateur, et rien ne l'envoie.
 *
 * Avant #32, le document hors écran envoyait chaque enregistrement à la passerelle d'Intelligence
 * (`streamer.ts`, retiré par #139 avec la passe de capture qui lui donnait sa destination). Un
 * enregistrement n'a plus de destination (`shared/destination.ts`) : ce module écrit ses événements
 * dans la base du Recorder (`outbox.ts`), au format des versions d'avant, et dit qu'ils sont gardés
 * (`onKept`). Ils y restent jusqu'à ce que la personne les efface, ou que le service worker les efface
 * (`expireWaiting`, `background/recording.ts`).
 *
 * Un enregistrement fait par une version d'avant se rouvre de la même façon (`resume`), avec les
 * trajectoires qui le continuaient (`next`). Aucune trajectoire nouvelle ne s'ajoute : seule la
 * passerelle plafonnait une trajectoire.
 */

/** A recording whose events are kept here, and how many. */
export type KeptReport = { recordingId: string; events: number };

/** What the live recording's status says of its events: none goes anywhere, so every one is pending. */
export type KeeperStatus = {
  trajectoryId: string;
  pending: number;
  /** Events too large to keep even trimmed. */
  dropped: number;
};

export type KeeperSession = {
  trajectoryId: string;
  title: string;
  recordingId: string;
  version: string;
  /** Reopen what is kept of this trajectory and of the ones it continues in. */
  resume?: boolean;
  /** For offscreen.recover: a recording with nothing left is not written again. */
  recover?: boolean;
  /** A new recording: when Record began. Its `recording.started` and started outcome are stamped then, so they come
   * before (in time as in seq) every event it records. */
  startedAt?: number;
};

export type KeeperDeps = {
  outbox: Outbox;
  sequencer: { next(): number };
  status(update: KeeperStatus): void;
  /** When the recording stops (a recovered one included) or Start over replaces it, and when asked again (`report`). */
  onKept(report: KeptReport): void;
  now?: () => number;
};

export type Keeper = {
  /** `stepKey`: a held step's key (steps.ts): one this recording's trajectories already took is not stored again. */
  push(event: CapturedEvent, stepKey?: string): void;
  /** Start over: the current trajectory gets `recording.restarted` naming the new one and a failed outcome with reason
   * `restarted`, and the new one's `recording.started` names the one it replaced. Resolves once the switch is stored. */
  rotate(next: {
    recordingId: string;
    trajectoryId: string;
    title: string;
    /** When Start over began: the new trajectory's start events are stamped then. */
    startedAt?: number;
  }): Promise<void>;
  /** Stores `outcome` last, unless one is already stored. `kept`: whether anything of the recording is still here. */
  stop(
    outcome: "succeeded" | "failed",
    extra?: Record<string, JsonValue>,
  ): Promise<{ trajectoryIds: string[]; kept: boolean }>;
  /** Says again what it keeps of `recordingId` (`onKept`), once what it is storing now is stored: for a service worker
   * that asks for a recording this keeper already holds (a recover while the document still keeps it). */
  report(recordingId: string): Promise<void>;
  /** Nothing more is stored, and every trajectory it holds leaves the outbox. */
  discard(): Promise<void>;
};

type Lane = {
  id: string;
  meta: TrajectoryMeta;
  pending: number;
  /** Nothing of it is kept, and no record of it is written. */
  forgotten: boolean;
};

const freshMeta = (recordingId: string, title: string): TrajectoryMeta => ({
  recordingId,
  title,
  pushed: 0,
  outcomeQueued: false,
  droppedPending: 0,
  stopped: false,
});

/** Opens the keeping of one recording: a new one, or the trajectories an earlier document or version kept for it. */
export async function createKeeper(
  session: KeeperSession,
  deps: KeeperDeps,
): Promise<Keeper> {
  if (!session.title.trim()) {
    throw new Error("A recording needs a title.");
  }
  const now = deps.now ?? Date.now;
  const { outbox } = deps;
  const lanes: Lane[] = [];
  let recordingId = session.recordingId;
  let dropped = 0;
  let discarded = false;
  let chain: Promise<void> = Promise.resolve();

  const lanesOf = (recording: string) =>
    lanes.filter((lane) => lane.meta.recordingId === recording);
  const currentLane = (): Lane => {
    const own = lanesOf(recordingId);
    return own[own.length - 1];
  };
  const keptOf = (recording: string) =>
    lanesOf(recording).filter((lane) => !lane.meta.closed && !lane.forgotten);

  /** Writes the lane's meta as it is now; a failed write is reported and the in-memory meta stays authoritative. */
  const persist = (lane: Lane): Promise<void> =>
    lane.forgotten
      ? Promise.resolve()
      : outbox.setMeta(trajectoryMetaKey(lane.id), lane.meta).catch((error) => {
          console.error(
            "Recorder: a trajectory's meta could not be saved",
            error,
          );
        });

  /** Runs outbox writes one at a time, in push order; a failure is reported and later work still runs. */
  const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
    const run = chain.then(work);
    chain = run.then(
      () => undefined,
      (error) => {
        console.error("Recorder: an event could not be kept", error);
      },
    );
    return run;
  };

  const emitStatus = () => {
    deps.status({
      trajectoryId: currentLane().id,
      pending: lanesOf(recordingId).reduce(
        (sum, lane) => sum + lane.pending,
        0,
      ),
      dropped,
    });
  };

  const reportKept = (recording: string) => {
    const kept = keptOf(recording);
    if (kept.length === 0) return;
    deps.onKept({
      recordingId: recording,
      events: kept.reduce((sum, lane) => sum + lane.pending, 0),
    });
  };

  /** Assigns the event the next seq and keeps it in the lane, with the held step's key it carries. */
  const queue = async (
    lane: Lane,
    event: CapturedEvent,
    stepKey?: string,
  ): Promise<void> => {
    const seq = deps.sequencer.next();
    const prepared = prepareOutboxEvent(event, seq, now());
    if (!prepared) {
      lane.meta.droppedPending += 1;
      dropped += 1;
      await persist(lane);
      emitStatus();
      return;
    }
    await outbox.put(
      {
        trajectoryId: lane.id,
        seq,
        event: prepared.event,
        bytes: prepared.bytes,
      },
      stepKey,
    );
    lane.pending += 1;
    lane.meta.pushed += 1;
    await persist(lane);
  };

  const custom = (
    name: string,
    value: Record<string, JsonValue>,
    at: number = now(),
  ): CapturedEvent => ({
    type: "CUSTOM",
    name,
    timestamp: at,
    value,
  });

  /** A new trajectory's first events, stamped when its recording began (never later than now, never in the future).
   * After Start over they name the trajectory it replaced. */
  const begin = async (
    lane: Lane,
    startedAt: number | undefined,
    previousTrajectoryId?: string,
  ) => {
    const at = Math.min(startedAt ?? now(), now());
    await queue(
      lane,
      custom(
        "recording.started",
        {
          recordingId: lane.meta.recordingId,
          source: "openbot-recorder",
          version: session.version,
          ...(previousTrajectoryId === undefined
            ? {}
            : { previousTrajectoryId }),
        },
        at,
      ),
    );
    await queue(
      lane,
      custom("outcome", { workflow: lane.meta.title, phase: "started" }, at),
    );
  };

  const queueLive = async (event: CapturedEvent, stepKey?: string) => {
    // A step stored before a restart or a quit, sent again from the held steps the service worker kept: stored once.
    if (
      stepKey !== undefined &&
      (await outbox.hasStep(
        lanes.map((lane) => lane.id),
        stepKey,
      ))
    )
      return;
    const lane = currentLane();
    if (lane.meta.closed) {
      console.error(
        "Recorder: an event arrived for a recording that keeps nothing",
        event.name,
      );
      return;
    }
    await queue(lane, event, stepKey);
  };

  // Open the trajectory, or reopen it and the ones it continues in.
  const first = session.resume
    ? await outbox.getMeta<TrajectoryMeta>(
        trajectoryMetaKey(session.trajectoryId),
      )
    : undefined;
  if (first) {
    let id: string | undefined = session.trajectoryId;
    let meta: TrajectoryMeta | undefined = first;
    while (id !== undefined && meta) {
      lanes.push({
        id,
        meta,
        pending: await outbox.count(id),
        forgotten: false,
      });
      id = meta.next;
      meta =
        id === undefined
          ? undefined
          : await outbox.getMeta<TrajectoryMeta>(trajectoryMetaKey(id));
    }
  } else if (
    session.recover &&
    (await outbox.count(session.trajectoryId)) === 0
  ) {
    // A recording with neither a record nor an event left: nothing is kept of it, and no record is written back.
    lanes.push({
      id: session.trajectoryId,
      meta: {
        ...freshMeta(session.recordingId, session.title),
        stopped: true,
        outcomeQueued: true,
        closed: true,
      },
      pending: 0,
      forgotten: true,
    });
  } else {
    const lane: Lane = {
      id: session.trajectoryId,
      meta: freshMeta(session.recordingId, session.title),
      pending: 0,
      forgotten: false,
    };
    lanes.push(lane);
    void enqueue(async () => {
      await persist(lane);
      await begin(lane, session.startedAt);
    }).catch(() => undefined);
  }
  emitStatus();

  return {
    push(event, stepKey) {
      if (discarded) return;
      void enqueue(() => queueLive(event, stepKey)).catch(() => undefined);
    },

    rotate(next) {
      if (!next.title.trim()) {
        return Promise.reject(new Error("A recording needs a title."));
      }
      return enqueue(async () => {
        const old = currentLane();
        if (!old.meta.outcomeQueued && !old.meta.closed) {
          // Ended by Start over, linked to the trajectory that takes over.
          await queue(
            old,
            custom("recording.restarted", {
              nextTrajectoryId: next.trajectoryId,
              nextRecordingId: next.recordingId,
            }),
          );
          await queue(
            old,
            custom("outcome", {
              workflow: old.meta.title,
              phase: "failed",
              reason: "restarted",
            }),
          );
          old.meta.outcomeQueued = true;
        }
        old.meta.stopped = true;
        await persist(old);
        reportKept(old.meta.recordingId);
        recordingId = next.recordingId;
        const lane: Lane = {
          id: next.trajectoryId,
          meta: freshMeta(next.recordingId, next.title),
          pending: 0,
          forgotten: false,
        };
        lanes.push(lane);
        await persist(lane);
        await begin(lane, next.startedAt, old.id);
        emitStatus();
      });
    },

    stop(outcome, extra) {
      return enqueue(async () => {
        const lane = currentLane();
        if (!lane.meta.outcomeQueued && !lane.meta.closed) {
          await queue(
            lane,
            custom("outcome", {
              workflow: lane.meta.title,
              phase: outcome,
              ...extra,
            }),
          );
          lane.meta.outcomeQueued = true;
        }
        lane.meta.stopped = true;
        await persist(lane);
        reportKept(recordingId);
        return {
          trajectoryIds: lanesOf(recordingId).map((own) => own.id),
          kept: keptOf(recordingId).length > 0,
        };
      });
    },

    report(recording) {
      return enqueue(async () => reportKept(recording));
    },

    async discard() {
      discarded = true;
      await chain;
      for (const lane of lanes) {
        lane.forgotten = true;
        await outbox.clear(lane.id);
      }
    },
  };
}
