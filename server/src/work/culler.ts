/**
 * When each running computer was last used, read from the audit trail.
 *
 * NOTHING HERE TOUCHES A BROWSER. Deciding whether a computer is idle by dialling it would wake the
 * computer, so every idle Bot anything asked about would come back up. Idleness is read from the
 * audit trail, which is a record of what a Bot did rather than a question put to the thing that
 * did it.
 *
 * Escouade (#321) : c'est ce qui reste du culler qui mettait en veille les ordinateurs inutilisés.
 * Ses deux moitiés, `offerIdleComputers` et `suspendClaimedComputers`, n'étaient lancées que par
 * `cull-idle-computers.ts`, qui ne tournait qu'avec les ordinateurs en `Sandbox`. Le script est
 * parti avec eux (#303) ; restées sans appelant, les deux moitiés partent ici. Les deux fonctions
 * gardées servent l'arrêt des ordinateurs inactifs (`admin/controls.ts`).
 */
import { and, inArray, like, sql } from "drizzle-orm";
import { type ComputerKey, computerKeyText } from "../computer/computer-key";
import type { Database } from "../db/client";
import { auditEvents } from "../db/schema";

/**
 * When each computer was last asked to do anything, keyed by `person:<id>` or `bot:<id>`.
 *
 * The audit trail is the source: every acting call writes a row before the computer is touched, so
 * "last used" is already recorded, server-side, and survives a restart. A computer that has never
 * acted has no row and reads as idle since it started, which is the answer wanted.
 *
 * BY COMPUTER, NOT BY BOT. A person's computer carries every Bot they use, so it is in use while any
 * of them is: grouping by Bot would stop it under one Bot because another had gone quiet.
 * Each row names its computer; a row from before computers were per person names only its Bot, and
 * that Bot had a computer of its own, which is what `bot:<id>` means.
 *
 * Exported for the inactive-computer stop in admin/controls.ts, its one caller.
 */
export async function lastUsedByComputer(
  database: Database,
  computers: string[],
): Promise<Map<string, Date>> {
  if (computers.length === 0) return new Map();
  /*
   * The computer is in the payload rather than in a column, so the grouping key is an expression.
   * Written through the query builder rather than as one raw string, because a list parameter has
   * to be bound as a list: handed to `= any($1)` as a JavaScript array it arrives as one opaque value
   * and the query fails rather than matching nothing, which at least says so.
   */
  const computer = sql<string>`coalesce(${auditEvents.payload}->>'computer', 'bot:' || (${auditEvents.payload}->>'bot'))`;
  const rows = await database
    .select({ computer, last: sql<string>`max(${auditEvents.createdAt})` })
    .from(auditEvents)
    .where(
      and(
        like(auditEvents.eventType, "computer.%"),
        inArray(computer, computers),
      ),
    )
    .groupBy(computer);

  return new Map(
    rows
      .filter((row) => row.computer)
      .map((row) => [row.computer, new Date(row.last)] as const),
  );
}

/**
 * The running computers, one entry each.
 *
 * The shared computer lists a person's seats on it rather than computers, so a person with three
 * Bots there would otherwise be three entries for the one thing that is stopped.
 */
export function runningComputers(
  computers: { key: ComputerKey; status: string; startedAt?: string }[],
): { key: ComputerKey; computer: string; startedAt?: string }[] {
  const seen = new Map<
    string,
    { key: ComputerKey; computer: string; startedAt?: string }
  >();
  for (const entry of computers) {
    if (entry.status !== "running") continue;
    const computer = computerKeyText(entry.key);
    const held = seen.get(computer);
    // The earliest start stands for the computer: it has been up at least that long.
    if (
      !held ||
      (entry.startedAt && (!held.startedAt || entry.startedAt < held.startedAt))
    ) {
      seen.set(computer, {
        key: entry.key,
        computer,
        ...(entry.startedAt ? { startedAt: entry.startedAt } : {}),
      });
    }
  }
  return [...seen.values()];
}
