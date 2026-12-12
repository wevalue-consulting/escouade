// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { and, eq, inArray } from "drizzle-orm";
import type { Database } from "../db/client";
import { channelThreads } from "../db/schema/core";
import { botTasks } from "../db/schema/tasks";

/** La tâche garde son fil pendant les reprises et quand la personne y répond. */
export async function inCheckInTask(
  database: Database,
  owner: string,
  ...candidates: (string | undefined)[]
): Promise<boolean> {
  const threads = [
    ...new Set(candidates.filter((id): id is string => id !== undefined)),
  ];
  if (!threads.length) return false;
  const [row] = await database
    .select({ id: botTasks.id })
    .from(botTasks)
    .innerJoin(
      channelThreads,
      and(
        eq(channelThreads.channelId, botTasks.channelId),
        eq(channelThreads.userId, owner),
      ),
    )
    .where(
      and(
        eq(botTasks.ownerUserId, owner),
        eq(botTasks.origin, "check_in"),
        inArray(channelThreads.threadId, threads),
      ),
    )
    .limit(1);
  return Boolean(row);
}
