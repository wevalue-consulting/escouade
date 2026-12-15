// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { and, eq, inArray } from "drizzle-orm";
import type { Database } from "../../db/client";
import { mcpTools, sourceServiceScopes } from "../../db/schema";
import { collectionIdOf, collectionNameOf } from "../albert-collections";
import { sourceGroup, sourceMemberships } from "../group-source";
import {
  decideSourceService,
  hiddenCollectionRefs,
  sourceServiceKey,
} from "../source-service";
import type { StoreContext } from "./context";
import { CatalogueEntryUnknownError } from "./model";

export type SourceServiceScope =
  | { kind: "common" }
  | { kind: "service"; name: string };

export class SourceServiceScopeError extends Error {}

function scopeFromRow(row: { serviceName: string | null }): SourceServiceScope {
  return row.serviceName === null
    ? { kind: "common" }
    : { kind: "service", name: row.serviceName };
}

function sourceIs(serverId: string, toolName: string | null) {
  return and(
    eq(sourceServiceScopes.serverId, serverId),
    eq(sourceServiceScopes.toolName, toolName ?? ""),
  );
}

export async function readSourceServiceScope(
  database: Database,
  serverId: string,
  toolName: string | null,
): Promise<SourceServiceScope | null> {
  const [row] = await database
    .select({ serviceName: sourceServiceScopes.serviceName })
    .from(sourceServiceScopes)
    .where(sourceIs(serverId, toolName));
  return row ? scopeFromRow(row) : null;
}

/** Lit le classement en une fois. Les appartenances sont fraîches à chaque offre. */
export async function hiddenAlbertRefs(
  { database, options }: StoreContext,
  actorId: string,
  refs: Iterable<string>,
): Promise<Set<string>> {
  return hiddenCollectionRefs(
    {
      declared: options.declaredSourceServices ?? [],
      servicesOf: (id) => sourceMemberships(options, id),
    },
    async (names) => {
      const rows = await database
        .select({
          name: sourceServiceScopes.toolName,
          serviceName: sourceServiceScopes.serviceName,
        })
        .from(sourceServiceScopes)
        .where(
          and(
            eq(sourceServiceScopes.serverId, "albert"),
            inArray(sourceServiceScopes.toolName, names),
          ),
        );
      return rows.map((row) => ({ name: row.name, scope: scopeFromRow(row) }));
    },
    actorId,
    refs,
  );
}

/** Les applications dont le groupe ne peut ni proposer les outils ni annoncer le nom. */
export async function hiddenSourceServers(
  context: StoreContext,
  actorId: string,
  ids: Iterable<string>,
): Promise<Set<string>> {
  const hidden = new Set<string>();
  const group = await sourceGroup(context.options, actorId);
  if (!group) return hidden;
  for (const id of new Set(ids)) {
    if (id === "albert") continue; // Le classement d'Albert porte sur chaque collection.
    const server = await context.requireServer(id).catch((error) => {
      if (error instanceof CatalogueEntryUnknownError) return null;
      throw error;
    });
    if (server) {
      const { row, app, access } = server;
      const decision = await decideSourceService(
        {
          declared: context.options.declaredSourceServices ?? [],
          servicesOf: async () => [group],
        },
        (server, tool) =>
          readSourceServiceScope(context.database, server, tool),
        {
          serverId: app?.id ?? row.id,
          actorId,
          title: row.title,
          toolName: "",
          access,
          accountMode: app?.accountMode ?? row.accountMode,
          authScheme: app?.authScheme ?? row.authScheme,
        },
      );
      if (decision.allowed) continue;
    }
    hidden.add(id);
  }
  return hidden;
}

export async function hiddenGrantedRefs(
  context: StoreContext,
  actorId: string,
  refs: string[],
): Promise<Set<string>> {
  const serverOf = (ref: string) => ref.split("/", 1)[0] ?? "";
  const hiddenServers = await hiddenSourceServers(
    context,
    actorId,
    refs.map(serverOf),
  );
  const hidden = await hiddenAlbertRefs(context, actorId, refs);
  if (hiddenServers.size)
    for (const ref of refs)
      if (hiddenServers.has(serverOf(ref))) hidden.add(ref);
  return hidden;
}

export function sourceScopeMethods({
  database,
  options,
  requireServer,
}: StoreContext) {
  const services = options.declaredSourceServices ?? [];

  /** Une collection Albert porte son nom (#687) ; une application se nomme par sa page. */
  async function sourcesOf(serverId: string): Promise<{
    id: string;
    sources: { toolName: string | null; title: string | null }[];
  }> {
    const { row, access, app } = await requireServer(serverId);
    const id = app?.id ?? row.id;
    const accountMode = app?.accountMode ?? row.accountMode;
    if (access.transport === "albert-collections") {
      const tools = await database
        .select({ name: mcpTools.name, description: mcpTools.description })
        .from(mcpTools)
        .where(eq(mcpTools.serverId, serverId))
        .orderBy(mcpTools.name);
      return {
        id,
        sources: tools.flatMap((tool) =>
          collectionIdOf(tool.name) === null
            ? []
            : [
                {
                  toolName: tool.name,
                  title: collectionNameOf(tool.name, tool.description),
                },
              ],
        ),
      };
    }
    const key = sourceServiceKey(
      access,
      accountMode,
      "",
      app?.authScheme ?? row.authScheme,
    );
    return {
      id,
      sources: key ? [{ toolName: key.toolName, title: null }] : [],
    };
  }

  return {
    getSourceServiceScope: (serverId: string, toolName: string | null) =>
      readSourceServiceScope(database, serverId, toolName),
    /**
     * Le classement tel qu'il est enregistré. Un service retiré de `OPENBOT_SERVICES` reste nommé
     * (#687) : l'écran le distingue d'une source jamais classée, la lecture reste refusée
     * (`decideSourceService`), et un nouvel enregistrement n'accepte qu'un service déclaré.
     */
    async listSourceServiceScopes(serverId: string) {
      const { id, sources } = await sourcesOf(serverId);
      const rows = await database
        .select()
        .from(sourceServiceScopes)
        .where(eq(sourceServiceScopes.serverId, id));
      const scopes = new Map(
        rows.map((row) => [row.toolName, scopeFromRow(row)]),
      );
      return {
        services,
        sources: sources.map(({ toolName, title }) => ({
          toolName,
          title,
          scope: scopes.get(toolName ?? "") ?? null,
        })),
      };
    },
    async setSourceServiceScope(
      serverId: string,
      toolName: string | null,
      scope: unknown,
    ) {
      const { id, sources } = await sourcesOf(serverId);
      if (!sources.some((source) => source.toolName === toolName))
        throw new SourceServiceScopeError(
          "Cette source ne peut pas être classée.",
        );
      if (scope === null) {
        await database
          .delete(sourceServiceScopes)
          .where(sourceIs(id, toolName));
        return;
      }
      let serviceName: string | null;
      if (
        typeof scope === "object" &&
        "kind" in scope &&
        scope.kind === "common" &&
        !("name" in scope)
      ) {
        serviceName = null;
      } else if (
        typeof scope === "object" &&
        "kind" in scope &&
        scope.kind === "service" &&
        "name" in scope &&
        typeof scope.name === "string" &&
        services.includes(scope.name)
      ) {
        serviceName = scope.name;
      } else {
        throw new SourceServiceScopeError(
          "Choisissez une source commune ou un service déclaré.",
        );
      }
      await database
        .insert(sourceServiceScopes)
        .values({ serverId: id, toolName: toolName ?? "", serviceName })
        .onConflictDoUpdate({
          target: [sourceServiceScopes.serverId, sourceServiceScopes.toolName],
          set: { serviceName },
        });
    },
  };
}
