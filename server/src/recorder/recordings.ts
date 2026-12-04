import type {
  RecordingRow,
  RecordingsPage,
} from "@openbot/shared/recorder-api";

export type TrajectorySummary = {
  trajectoryId: string;
  createdAt: string;
  firstEventAt: string | null;
  lastEventAt: string | null;
  eventCount: number;
  workflow: string | null;
  outcome: {
    phase: "started" | "succeeded" | "failed";
    reason: string | null;
  } | null;
};

/** Ce que la source des résumés répond : les résumés, ou pourquoi elle n'en donne pas. */
export type TrajectorySummaries =
  | { items: TrajectorySummary[] }
  | { unavailable: "unavailable" | "unreachable" };

/** How long after its last event a recording that has not ended still counts as being sent. */
const SENDING_WINDOW_MS = 10 * 60_000;

/**
 * How one recording ended, from its binding and what Intelligence says of it.
 *
 * A recording the person discarded or restarted is not one they made, so it has no row.
 */
export function toRow(
  binding: { trajectoryId: string; createdAt: Date },
  summary: TrajectorySummary | undefined,
  now: Date,
): RecordingRow | null {
  const id = binding.trajectoryId;
  if (!summary) {
    // Bound a moment ago, Intelligence may not have its first event yet.
    const fresh =
      now.getTime() - binding.createdAt.getTime() <= SENDING_WINDOW_MS;
    return {
      id,
      title: null,
      recordedAt: binding.createdAt.toISOString(),
      ended: fresh ? "sending" : "missing",
      reason: null,
    };
  }
  const { outcome } = summary;
  if (
    outcome?.phase === "failed" &&
    (outcome.reason === "discarded" || outcome.reason === "restarted")
  )
    return null;
  const recordedAt = summary.firstEventAt ?? binding.createdAt.toISOString();
  const row = { id, title: summary.workflow, recordedAt };
  if (outcome?.phase === "failed")
    return { ...row, ended: "stopped", reason: outcome.reason };
  if (outcome?.phase === "succeeded")
    return { ...row, ended: "succeeded", reason: null };
  const lastSeen = new Date(summary.lastEventAt ?? binding.createdAt);
  const recent = now.getTime() - lastSeen.getTime() <= SENDING_WINDOW_MS;
  return { ...row, ended: recent ? "sending" : "unknown", reason: null };
}

/**
 * A person's recordings: their page of bindings, each joined to what Intelligence says of it.
 * `isBoundTo` is declared here so the wiring passes it to the routes that check ownership.
 */
export function createRecordings(deps: {
  pageForUser: (
    userId: string,
    cursor: string | null,
    limit?: number,
  ) => Promise<{
    ids: { trajectoryId: string; createdAt: Date }[];
    nextCursor: string | null;
  }>;
  isBoundTo: (trajectoryId: string, userId: string) => Promise<boolean>;
  summaries: (ids: string[]) => Promise<TrajectorySummaries>;
  now?: () => Date;
}) {
  const now = deps.now ?? (() => new Date());
  return {
    async list(userId: string, cursor: string | null): Promise<RecordingsPage> {
      const { ids, nextCursor } = await deps.pageForUser(userId, cursor, 50);
      if (ids.length === 0) return { recordings: [], nextCursor };
      const result = await deps.summaries(ids.map((id) => id.trajectoryId));
      if ("unavailable" in result)
        return {
          recordings: [],
          // A later page keeps its cursor so Show more retries it; the first page has nothing to retry from.
          nextCursor: cursor,
          unavailable: result.unavailable,
        };
      const byId = new Map(
        result.items.map((item) => [item.trajectoryId, item]),
      );
      const at = now();
      const recordings = ids
        .flatMap((binding) => {
          const row = toRow(binding, byId.get(binding.trajectoryId), at);
          return row ? [row] : [];
        })
        /*
         * By when each was made. The page is cut by when OpenBot first heard of each recording (its binding), which for
         * one the Recorder held and sent later is minutes after it was made, so a page of bindings is not in that order.
         * The sort is stable: rows made at the same moment keep the page's own order.
         */
        .sort((a, b) => Date.parse(b.recordedAt) - Date.parse(a.recordedAt));
      return { recordings, nextCursor };
    },
  };
}
