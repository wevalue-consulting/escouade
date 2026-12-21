// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { ServerAccess } from "./access";
import { schemeKind } from "./broker";
import type { SourceServiceScope } from "./plugin-store/source-scopes";

/**
 * Chaque collection Albert se classe séparément. Les autres comptes d'instance se classent par application.
 *
 * Escouade (#1785, spec 25 question 10) : Légifrance aussi, bien que sa clé soit dans la configuration
 * (`credential: "none"`) et qu'elle ne rende que des données publiques : aucune exception à la spec 17.
 */
export function sourceServiceKey(
  access: ServerAccess,
  accountMode: string | null | undefined,
  toolName: string,
  authScheme?: string | null,
): { toolName: string | null } | null {
  if (access.reachedAs !== "deployment") return null;
  if (access.transport === "albert-collections") return { toolName };
  if (access.transport === "legifrance") return { toolName: null };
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

type ServiceDirectory = {
  declared: readonly string[];
  servicesOf(actorId: string): Promise<readonly string[]>;
};

export async function decideSourceService(
  directory: ServiceDirectory,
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
  return decideClassifiedSource(directory, scope, input);
}

/** La même décision sert à présenter une collection et à autoriser sa lecture. */
async function decideClassifiedSource(
  directory: ServiceDirectory,
  scope: SourceServiceScope | null,
  input: { title: string; actorId: string },
): Promise<SourceAccess> {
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

/** Seules les références Albert demandent un classement. Une offre ne garde aucun droit en cache. */
export async function hiddenCollectionRefs(
  directory: ServiceDirectory,
  readScopes: (
    names: string[],
  ) => Promise<{ name: string; scope: SourceServiceScope }[]>,
  actorId: string,
  refs: Iterable<string>,
): Promise<Set<string>> {
  const hidden = new Set<string>();
  if (!directory.declared.length) return hidden;
  for (const ref of refs) {
    if (ref.startsWith("albert/")) hidden.add(ref);
  }
  if (!hidden.size) return hidden;

  const names = Array.from(hidden, (ref) => ref.slice("albert/".length));
  const rows = await readScopes(names).catch((error) => {
    console.warn(
      JSON.stringify({
        type: "catalogue-albert-classement-illisible",
        erreur: error instanceof Error ? error.name : typeof error,
      }),
    );
    return [];
  });
  let memberships: Promise<readonly string[]> | undefined;
  const current = {
    declared: directory.declared,
    servicesOf: (id: string) =>
      (memberships ??= directory.servicesOf(id).catch(() => [])),
  };
  for (const row of rows) {
    const decision = await decideClassifiedSource(current, row.scope, {
      title: "Cette collection",
      actorId,
    });
    if (decision.allowed) hidden.delete(`albert/${row.name}`);
  }
  return hidden;
}
