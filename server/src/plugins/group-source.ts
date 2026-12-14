// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { eq } from "drizzle-orm";
import { sourceThreadId } from "../agents/source-thread";
import { currentApprovalContext } from "../approvals/types";
import { groupServiceScope, type GroupScope } from "../channels/group-service";
import type { Database } from "../db/client";
import { groupBotThreads } from "../db/schema/group";
import { PluginRefusedError } from "./plugin-store/model";

export {
  runInSourceThread,
  sourceThreadId,
  withSourceThread,
} from "../agents/source-thread";
export type SourceGroupReader = (
  threadId: string,
  actorId: string,
) => Promise<GroupScope | null>;

export function groupScopeForThread(
  database: Database,
  declared: readonly string[],
): SourceGroupReader {
  return async (threadId, actorId) =>
    database.transaction(async (tx) => {
      const [thread] = await tx
        .select({
          channelId: groupBotThreads.channelId,
          owner: groupBotThreads.ownerUserId,
        })
        .from(groupBotThreads)
        .where(eq(groupBotThreads.threadId, threadId))
        .limit(1);
      if (!thread) return null;
      if (thread.owner !== actorId) return { service: null, readOnly: true };
      return groupServiceScope(tx, declared, thread.channelId, actorId);
    });
}

type Directory = {
  declaredSourceServices?: readonly string[];
  sourceServicesOf?: (actorId: string) => Promise<readonly string[]>;
  sourceGroupOfThread?: SourceGroupReader;
};

export async function sourceGroup(
  options: Directory,
  actorId: string,
  threadId?: string,
): Promise<string | null> {
  const thread =
    sourceThreadId() ?? currentApprovalContext()?.threadId ?? threadId;
  if (
    !options.declaredSourceServices?.length ||
    !thread ||
    !options.sourceGroupOfThread
  )
    return null;
  const scope = await options.sourceGroupOfThread(thread, actorId);
  if (!scope) return null;
  if (
    scope.readOnly ||
    !scope.service ||
    !options.declaredSourceServices.includes(scope.service)
  ) {
    throw new PluginRefusedError(
      "Ce groupe est en lecture seule. Aucune source n'a été consultée.",
      null,
    );
  }
  return scope.service;
}

export async function sourceMemberships(
  options: Directory,
  actorId: string,
  threadId?: string,
): Promise<readonly string[]> {
  const service = await sourceGroup(options, actorId, threadId);
  if (service) return [service];
  return actorId ? ((await options.sourceServicesOf?.(actorId)) ?? []) : [];
}

/**
 * Escouade (#629) : les services du tour, relus à chaque appel. Dans un groupe, celui du groupe ;
 * sinon ceux de la personne. `null` sur une instance sans services déclarés.
 */
export async function turnServices(
  options: Directory,
  actorId: string,
): Promise<readonly string[] | null> {
  if (!options.declaredSourceServices?.length) return null;
  return sourceMemberships(options, actorId);
}
