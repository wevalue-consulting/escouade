// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { ServerAccess } from "./access";
import { schemeKind } from "./broker";
import type { SourceServiceScope } from "./plugin-store/source-scopes";

/** Chaque collection Albert se classe séparément. Les autres comptes d'instance se classent par application. */
export function sourceServiceKey(
  access: ServerAccess,
  accountMode: string | null | undefined,
  toolName: string,
  authScheme?: string | null,
): { toolName: string | null } | null {
  if (access.reachedAs !== "deployment") return null;
  if (access.transport === "albert-collections") return { toolName };
  if (
    access.credential === "deployment-token" ||
    (access.credential === "brokered" &&
      accountMode === "shared" &&
      schemeKind(authScheme ?? null) !== "none")
  )
    return { toolName: null };
  return null;
}

type SourceAccess =
  | { allowed: true; scope: SourceServiceScope | null }
  | { allowed: false; reason: string };

export async function decideSourceService(
  directory: {
    declared: readonly string[];
    servicesOf(actorId: string): Promise<readonly string[]>;
  },
  getScope: (
    serverId: string,
    toolName: string | null,
  ) => Promise<SourceServiceScope | null>,
  input: {
    serverId: string;
    toolName: string;
    title: string;
    access: ServerAccess;
    accountMode?: string | null;
    authScheme?: string | null;
    actorId: string;
  },
): Promise<SourceAccess> {
  const key = sourceServiceKey(
    input.access,
    input.accountMode,
    input.toolName,
    input.authScheme,
  );
  if (!directory.declared.length || !key) return { allowed: true, scope: null };
  const scope = await getScope(input.serverId, key.toolName);
  if (scope?.kind === "common") return { allowed: true, scope };
  if (!scope || !directory.declared.includes(scope.name))
    return {
      allowed: false,
      reason: `${input.title} n'est rattachée à aucun service déclaré et n'est pas commune. Rien n'a été lu.`,
    };
  if (
    input.actorId &&
    (await directory.servicesOf(input.actorId)).includes(scope.name)
  )
    return { allowed: true, scope };
  return {
    allowed: false,
    reason: `${input.title} appartient au service ${scope.name}, dont vous ne faites pas partie : rien n'a été lu.`,
  };
}
