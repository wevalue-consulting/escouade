// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { isDeepStrictEqual } from "node:util";
import { and, eq, exists, isNull } from "drizzle-orm";
import { sourceThreadId } from "../../agents/source-thread";
import {
  type ApprovalCandidate,
  currentApprovalContext,
} from "../../approvals/types";
import type { AuditInitiator } from "../../audit";
import { evaluateActionPolicy } from "../../computer/policy";
import {
  credentials,
  mcpTools,
  mcpUserCredentials,
  pluginGrants,
  vendorNameOf,
} from "../../db/schema";
import { inCheckInTask } from "../../tasks/check-in-thread";
import { closedEntryRefusal } from "../catalogue";
import { pendantLaSession } from "../pendant-la-session";
import type { AccountMode } from "../shared-accounts";
import type { decideSourceService } from "../source-service";
import { accountBook, type PinnedAccount } from "./accounts";
import { appCallPolicyContext } from "./call-policy";
import type { StoreContext } from "./context";
import type { PluginKind } from "./model";

/** Même définition du droit et de l'outil au départ et à chaque nouvelle remise. */
export const grantOf = (kind: PluginKind, ref: string, agentId: string) =>
  and(
    eq(pluginGrants.kind, kind),
    eq(pluginGrants.ref, ref),
    eq(pluginGrants.agentId, agentId),
  );

export const advertisedTool = {
  name: mcpTools.name,
  vendorName: vendorNameOf(),
  // Escouade (#887) : relue par une confirmation de lecture, qui en garde l'empreinte.
  description: mcpTools.description,
  inputSchema: mcpTools.inputSchema,
  effect: mcpTools.effect,
  destructive: mcpTools.destructive,
  unclassified: mcpTools.unclassified,
  declaredRead: mcpTools.declaredRead,
  version: mcpTools.version,
};

type Read = {
  ref: string;
  initiator?: AuditInitiator;
  server: Awaited<ReturnType<StoreContext["requireServer"]>>;
  tool: { name: string };
  candidate: ApprovalCandidate;
  gatedMode: AccountMode | null;
  pinned: PinnedAccount | null;
  namedAccount: unknown;
  vendorUserId?: string;
  connectedAt?: Date;
  oauthCredentialId?: string;
  oauthScope?: string;
  scopeFor: (
    server: Read["server"],
    tool: string,
    actor: string,
  ) => ReturnType<typeof decideSourceService>;
};

/**
 * #1193. Le magasin sait sur quel compte la première lecture est partie.
 * Garder ses références, jamais le jeton. L'appel qui redemande le contenu
 * fournit sa propre continuation, même lorsqu'il attendait la première réponse.
 */
export function localReadCheck(context: StoreContext, read: Read) {
  const { database, options, broker, brokerProvider } = context;
  const { ref, server, tool, candidate, gatedMode, initiator } = read;
  const { actorId, botId } = candidate;
  const { row, access, app } = server;
  // Ces droits ne se vérifient que chez le tiers. Une demande explicite suivra
  // le circuit ordinaire, sans sonde préalable ni indication de réessai.
  if (
    access.credential === "person-entra" ||
    (access.credential === "brokered" &&
      broker &&
      !broker.grantIsLocal &&
      access.transport === brokerProvider)
  )
    return undefined;
  return async () => {
    const current = await context.requireServer(row.id);
    if (
      closedEntryRefusal(current.entry) ||
      current.row.url !== row.url ||
      current.row.credentialId !== row.credentialId ||
      current.row.provenance !== row.provenance ||
      !isDeepStrictEqual(current.access, access) ||
      !isDeepStrictEqual(current.app, app)
    )
      return false;
    const continuation = currentApprovalContext();
    if (
      current.entry?.sessionOnly &&
      !pendantLaSession(
        initiator,
        await inCheckInTask(
          database,
          actorId,
          sourceThreadId(),
          continuation?.threadId,
        ),
      )
    )
      return false;
    const source = await read.scopeFor(current, tool.name, actorId);
    if (!source.allowed || source.scope) return false;
    if (access.credential === "brokered") {
      if (!access.toolkit || !app) return false;
      if (gatedMode === "shared") {
        const verdict = await options.sharedUse?.({
          checkOnly: true,
          botId,
          serverId: app.id,
          title: row.title,
          actorId,
          ...(initiator ? { initiator } : {}),
        });
        if (!verdict?.allowed) return false;
      } else {
        const person = await context.personAccountOf(actorId);
        if (person.holder !== "person") return false;
        const chosen = await accountBook(context).pick({
          toolkit: access.toolkit,
          title: row.title,
          account: person,
          named: read.namedAccount,
          localOnly: true,
        });
        if (!isDeepStrictEqual(chosen, read.pinned)) return false;
      }
      // Pour ce seul type d'accès, la résolution relit la connexion locale
      // sans ouvrir de secret ni interroger le courtier.
      const connection = await context.connectionTokenFor(
        row,
        current.entry,
        actorId,
        access,
        gatedMode,
      );
      if (
        connection.vendorUserId !== read.vendorUserId ||
        connection.connectedAt?.getTime() !== read.connectedAt?.getTime()
      )
        return false;
    }
    if (
      !evaluateActionPolicy(
        options.policy(),
        appCallPolicyContext({
          ref,
          actorId,
          botId,
          effect: "read",
          ...(initiator ? { initiator } : {}),
        }),
      ).forward
    )
      return false;
    if (
      options.approvalGate &&
      !(await options.mayReuseRead?.({ ...candidate, continuation }))
    )
      return false;

    // Un dernier instantané SQL pour le droit du collègue, la définition de
    // l'outil et les deux références OAuth. Ne lire aucune valeur du coffre.
    const { oauthCredentialId, oauthScope } = read;
    if (
      access.credential === "person-oauth" &&
      (!oauthCredentialId || oauthScope === undefined)
    )
      return false;
    const [stillGranted] = await database
      .select(advertisedTool)
      .from(mcpTools)
      .innerJoin(pluginGrants, grantOf("mcp", ref, botId))
      .where(
        and(
          eq(mcpTools.serverId, row.id),
          eq(mcpTools.name, tool.name),
          row.credentialId
            ? exists(
                database
                  .select({ id: credentials.id })
                  .from(credentials)
                  .where(
                    and(
                      eq(credentials.id, row.credentialId),
                      isNull(credentials.revokedAt),
                    ),
                  ),
              )
            : undefined,
          oauthCredentialId && oauthScope !== undefined
            ? exists(
                database
                  .select({ id: credentials.id })
                  .from(mcpUserCredentials)
                  .innerJoin(
                    credentials,
                    eq(credentials.id, mcpUserCredentials.credentialId),
                  )
                  .where(
                    and(
                      eq(mcpUserCredentials.serverId, row.id),
                      eq(mcpUserCredentials.userId, actorId),
                      eq(mcpUserCredentials.scope, oauthScope),
                      eq(credentials.id, oauthCredentialId),
                      isNull(credentials.revokedAt),
                    ),
                  ),
              )
            : undefined,
        ),
      )
      .limit(1);
    return isDeepStrictEqual(stillGranted, tool);
  };
}
