// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  channelAgents,
  channelMemberships,
  channels,
  channelThreads,
  credentials,
  mcpServers,
  mcpUserCredentials,
  pluginGrants,
  threadDocsReads,
  users,
} from "../../db/schema";
import { declaredMembership } from "../../identity/service-declaration";
import { laSuiteFor } from "../catalogue";
import type { DocsReading } from "../lasuite-docs";
import type { callMethods } from "./calls";
import type { StoreContext } from "./context";

export const READ_DOCS = "lasuite-docs/read_document";
type Proof = (typeof threadDocsReads.$inferSelect)["readings"][number];
type Owner = { actorId: string; threadId: string };
export type ReviewDocs = {
  scope: string;
  receive: (result: DocsReading | undefined) => void;
};

// #1327. Une conversation privée, une personne et un seul collègue.
// L'empreinte lie aussi la lecture à la connexion, à l'instance et aux
// services d'origine, sans conserver d'identifiant du coffre ou de jeton.
export async function docsScope(
  { database, options }: StoreContext,
  { actorId, threadId }: Owner,
) {
  const instance = laSuiteFor();
  if (
    !instance ||
    !options.unaskedOwnAccount ||
    !(await options.actorAccess?.(actorId))
  )
    return;
  const [row] = await database
    .select({
      botId: channelAgents.agentId,
      credentialId: mcpUserCredentials.credentialId,
      client: mcpServers.credentialId,
      scope: mcpUserCredentials.scope,
      groups: users.groups,
    })
    .from(channelThreads)
    .innerJoin(users, eq(users.id, channelThreads.userId))
    .innerJoin(channels, eq(channels.id, channelThreads.channelId))
    .innerJoin(channelAgents, eq(channelAgents.channelId, channels.id))
    .innerJoin(
      pluginGrants,
      and(
        eq(pluginGrants.kind, "mcp"),
        eq(pluginGrants.ref, READ_DOCS),
        eq(pluginGrants.agentId, channelAgents.agentId),
      ),
    )
    .innerJoin(
      mcpUserCredentials,
      and(
        eq(mcpUserCredentials.serverId, "lasuite-docs"),
        eq(mcpUserCredentials.userId, users.id),
      ),
    )
    .innerJoin(mcpServers, eq(mcpServers.id, mcpUserCredentials.serverId))
    .innerJoin(credentials, eq(credentials.id, mcpUserCredentials.credentialId))
    .where(
      and(
        eq(channelThreads.threadId, threadId),
        eq(channelThreads.userId, actorId),
        isNull(channels.deletedAt),
        isNull(credentials.revokedAt),
        sql`(select array_agg(${channelMemberships.userId}) from ${channelMemberships}
           where ${channelMemberships.channelId} = ${channels.id}) = array[${actorId}]::text[]`,
        sql`(select count(*) from ${channelAgents} a where a.channel_id = ${channels.id}) = 1`,
      ),
    );
  if (!row) return;
  const permitted = await options.unaskedOwnAccount(actorId, row.botId);
  if (permitted && !(await permitted(READ_DOCS))) return;
  const declared = options.declaredSourceServices ?? [];
  const services = declared.length
    ? declaredMembership(declared, row.groups).sort()
    : null;
  if (services?.length === 0) return;
  const scope = createHash("sha256")
    .update(
      JSON.stringify([
        actorId,
        threadId,
        row.botId,
        row.credentialId,
        row.client,
        row.scope,
        services,
        instance.docsOrigin,
        instance.tokenUrl,
      ]),
    )
    .digest("hex");
  return { scope, botId: row.botId, credentialId: row.credentialId };
}

export async function saveDocsReading(
  { database }: StoreContext,
  threadId: string,
  proof: Proof,
) {
  if (!/^[\w.:-]{1,256}$/u.test(proof.toolCallId)) return;
  await database.transaction(async (tx) => {
    // Sérialiser aussi la première insertion si deux parties arrivent ensemble.
    const [thread] = await tx
      .select({ id: channelThreads.threadId })
      .from(channelThreads)
      .where(eq(channelThreads.threadId, threadId))
      .for("update");
    if (!thread) return;
    const [previous] = await tx
      .select()
      .from(threadDocsReads)
      .where(eq(threadDocsReads.threadId, threadId));
    const readings = previous?.readings ?? [];
    const conflict = readings.find((r) => r.toolCallId === proof.toolCallId);
    if (conflict) {
      // Un identifiant réemployé ne permet plus de choisir un passage.
      if (isDeepStrictEqual(conflict, proof)) return;
      conflict.scope = "";
    } else readings.push(proof);
    const bounded = readings.slice(-100);
    await tx
      .insert(threadDocsReads)
      .values({ threadId, readings: bounded })
      .onConflictDoUpdate({
        target: threadDocsReads.threadId,
        set: { readings: bounded },
      });
  });
}

export function docsTranscripts(
  context: StoreContext,
  calls: ReturnType<typeof callMethods>,
) {
  async function available(owner: Owner) {
    const current = await docsScope(context, owner);
    if (!current) return;
    const [saved] = await context.database
      .select()
      .from(threadDocsReads)
      .where(eq(threadDocsReads.threadId, owner.threadId));
    return {
      ...current,
      readings: (saved?.readings ?? []).filter(
        (r) => r.scope === current.scope,
      ),
    };
  }
  return {
    async list(owner: Owner) {
      const current = await available(owner);
      return (
        current?.readings.map(({ toolCallId, hasTimestamps }) => ({
          toolCallId,
          hasTimestamps: hasTimestamps === true,
        })) ?? []
      );
    },
    async open(owner: Owner, toolCallId: string, signal: AbortSignal) {
      const current = await available(owner);
      const proof = current?.readings.find((r) => r.toolCallId === toolCallId);
      if (!current || !proof || signal.aborted) return;
      // Relire le document entier via le connecteur, même si le passage de
      // départ n'existe plus. Une seule plage sera restituée à la personne.
      let fresh: DocsReading | undefined;
      const response = await calls.callTool({
        ...owner,
        botId: current.botId,
        signal,
        ref: READ_DOCS,
        args: { documentId: proof.documentId },
        reviewDocs: {
          scope: proof.scope,
          receive: (reading) => {
            fresh = reading;
          },
        },
      });
      if (response.isError || signal.aborted) return;
      const after = await available(owner);
      if (!after?.readings.some((r) => isDeepStrictEqual(r, proof))) return;
      if (!fresh || fresh.fingerprint !== proof.fingerprint)
        return "changed" as const;
      if (
        fresh.documentId !== proof.documentId ||
        proof.first < 1 ||
        proof.last < proof.first ||
        proof.last > fresh.passages.length
      )
        return;
      return {
        title: fresh.title,
        passages: fresh.passages
          .slice(proof.first - 1, proof.last)
          .map(({ speaker, time, text }, i) => ({
            number: proof.first + i,
            speaker,
            time,
            text,
          })),
      };
    },
  };
}
