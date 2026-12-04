import { describe, expect, test } from "bun:test";
import type {
  RecordingEnded,
  RecordingRow,
} from "@openbot/shared/recorder-api";
import {
  createRecordings,
  type TrajectorySummary,
  toRow,
} from "../src/recorder/recordings";

describe("toRow", () => {
  const now = new Date("2026-11-06T12:00:00.000Z");
  const binding = {
    trajectoryId: "t-1",
    createdAt: new Date("2026-11-06T09:00:00.000Z"),
  };
  const minutesAgo = (minutes: number) =>
    new Date(now.getTime() - minutes * 60_000).toISOString();
  const summary = (
    outcome: TrajectorySummary["outcome"],
    lastEventAt: string | null = null,
  ): TrajectorySummary => ({
    trajectoryId: "t-1",
    createdAt: "2026-11-06T09:00:00.000Z",
    firstEventAt: "2026-11-06T09:01:00.000Z",
    lastEventAt,
    eventCount: 3,
    workflow: "Refund an order",
    outcome,
  });
  const row = (
    ended: RecordingEnded,
    reason: string | null = null,
  ): RecordingRow => ({
    id: "t-1",
    title: "Refund an order",
    recordedAt: "2026-11-06T09:01:00.000Z",
    ended,
    reason,
  });

  test("succeeded", () => {
    expect(
      toRow(binding, summary({ phase: "succeeded", reason: null }), now),
    ).toEqual(row("succeeded"));
  });

  test("a discarded recording is hidden", () => {
    expect(
      toRow(binding, summary({ phase: "failed", reason: "discarded" }), now),
    ).toBeNull();
  });

  test("a restarted recording is hidden", () => {
    expect(
      toRow(binding, summary({ phase: "failed", reason: "restarted" }), now),
    ).toBeNull();
  });

  test("disconnected is stopped, with its reason", () => {
    expect(
      toRow(binding, summary({ phase: "failed", reason: "disconnected" }), now),
    ).toEqual(row("stopped", "disconnected"));
  });

  test("started 5 minutes ago is sending", () => {
    expect(
      toRow(
        binding,
        summary({ phase: "started", reason: null }, minutesAgo(5)),
        now,
      ),
    ).toEqual(row("sending"));
  });

  test("started 30 minutes ago is unknown", () => {
    expect(
      toRow(
        binding,
        summary({ phase: "started", reason: null }, minutesAgo(30)),
        now,
      ),
    ).toEqual(row("unknown"));
  });

  test("bound seconds ago with no summary yet is sending", () => {
    expect(
      toRow(
        { trajectoryId: "t-1", createdAt: new Date(now.getTime() - 30_000) },
        undefined,
        now,
      )?.ended,
    ).toBe("sending");
  });

  test("absent from Intelligence is missing, dated by the binding", () => {
    expect(toRow(binding, undefined, now)).toEqual({
      id: "t-1",
      title: null,
      recordedAt: "2026-11-06T09:00:00.000Z",
      ended: "missing",
      reason: null,
    });
  });
});

describe("createRecordings", () => {
  const now = new Date("2026-11-06T12:00:00.000Z");
  const bound = {
    trajectoryId: "t-1",
    createdAt: new Date("2026-11-06T09:00:00.000Z"),
  };
  const summary: TrajectorySummary = {
    trajectoryId: "t-1",
    createdAt: "2026-11-06T09:00:00.000Z",
    firstEventAt: "2026-11-06T09:01:00.000Z",
    lastEventAt: null,
    eventCount: 3,
    workflow: "Refund an order",
    outcome: { phase: "succeeded", reason: null },
  };
  type Summaries = Parameters<typeof createRecordings>[0]["summaries"];
  function build(
    ids: (typeof bound)[],
    result: Awaited<ReturnType<Summaries>>,
  ) {
    const asked: string[][] = [];
    const recordings = createRecordings({
      pageForUser: async () => ({ ids, nextCursor: "next" }),
      isBoundTo: async () => true,
      summaries: async (requested) => {
        asked.push(requested);
        return result;
      },
      now: () => now,
    });
    return { recordings, asked };
  }

  test("no recordings means no call to Intelligence", async () => {
    const { recordings, asked } = build([], { items: [] });
    expect(await recordings.list("u-1", null)).toEqual({
      recordings: [],
      nextCursor: "next",
    });
    expect(asked).toHaveLength(0);
  });

  test("a 404 from Intelligence says unavailable and still lists nothing", async () => {
    const { recordings } = build([bound], { unavailable: "unavailable" });
    expect(await recordings.list("u-1", null)).toEqual({
      recordings: [],
      nextCursor: null,
      unavailable: "unavailable",
    });
  });

  test("a later page that cannot be read keeps its cursor so it can be retried", async () => {
    const { recordings } = build([bound], { unavailable: "unreachable" });
    expect(await recordings.list("u-1", "c2")).toEqual({
      recordings: [],
      nextCursor: "c2",
      unavailable: "unreachable",
    });
  });

  test("a recording is joined to its summary by id", async () => {
    const { recordings, asked } = build([bound], { items: [summary] });
    const page = await recordings.list("u-1", null);
    expect(asked).toEqual([["t-1"]]);
    expect(page.nextCursor).toBe("next");
    expect(page.recordings).toEqual([
      {
        id: "t-1",
        title: "Refund an order",
        recordedAt: "2026-11-06T09:01:00.000Z",
        ended: "succeeded",
        reason: null,
      },
    ]);
  });

  test("recordings are listed by when they were made, not by when OpenBot first heard of them", async () => {
    // OpenBot Desktop, 2026-11-07: three recordings held by the Recorder reached OpenBot together minutes later, and
    // Teach a Bot listed them 8:46, 8:49, 8:41, in the order of those late bindings.
    const at = (minute: number) =>
      `2026-11-07T04:${String(minute).padStart(2, "0")}:00.000Z`;
    const late = new Date("2026-11-07T04:57:46.062Z");
    const made = [
      { trajectoryId: "t-46", minute: 46 },
      { trajectoryId: "t-49", minute: 49 },
      { trajectoryId: "t-41", minute: 41 },
    ];
    const { recordings } = build(
      made.map(({ trajectoryId }) => ({ trajectoryId, createdAt: late })),
      {
        items: made.map(({ trajectoryId, minute }) => ({
          ...summary,
          trajectoryId,
          createdAt: at(minute),
          firstEventAt: at(minute),
        })),
      },
    );
    const page = await recordings.list("u-1", null);
    expect(page.recordings.map((row) => row.recordedAt)).toEqual([
      at(49),
      at(46),
      at(41),
    ]);
  });

  test("a discarded recording is left out", async () => {
    const { recordings } = build([bound], {
      items: [
        { ...summary, outcome: { phase: "failed", reason: "discarded" } },
      ],
    });
    expect((await recordings.list("u-1", null)).recordings).toEqual([]);
  });
});
