import { and, asc, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { recordAuditEvent } from "../../audit";
import { mcpServers, mcpTools, pluginGrants, skills } from "../../db/schema";
import { catalogueEntry, classifyTool } from "../catalogue";
import { competencesRetenuesAuTour } from "../competence-service";
import {
  type LectureConfirmeeEnregistree,
  lectureConfirmeeTient,
} from "../lecture-confirmee";
import type { StoreContext } from "./context";
import { lecturesEnregistrees } from "./lectures-confirmees";
import {
  type GrantedPlugins,
  grantTargetType,
  initiatedBy,
  type PluginKind,
  toolNameFor,
} from "./model";
import { hiddenGrantedRefs } from "./source-scopes";

/** Une source déjà choisie repasse ensuite la porte de service avec son motif de refus. */
export type GrantReader = string | { checkToolGrant: string };

/** Granting and revoking a server, skill or Bot on a Bot, and what a Bot holds. */
export function grantMethods(context: StoreContext) {
  const { database, auditStore, toolsDeclaredBy } = context;
  return {
    /**
     * Give a Bot one thing, as an administrator or — `as: "owner"` — as the Bot's owner giving it one
     * of their own apps. See `plugin_grants.granted_as` for what the difference decides.
     *
     * AN OWNER'S GRANT NEVER OVERWRITES AN ADMINISTRATOR'S. An administrator's grant of the same
     * action already stands for a reason the owner did not give, and turning it into the owner's
     * would also change whose account it uses. So the owner's insert does nothing on a conflict. An
     * administrator granting over an owner's row makes it theirs: that is an administrator deciding.
     */
    async grant(
      kind: PluginKind,
      ref: string,
      agentId: string,
      by: string,
      as: "admin" | "owner" = "admin",
    ): Promise<void> {
      const insert = database
        .insert(pluginGrants)
        .values({ kind, ref, agentId, grantedBy: by, grantedAs: as });
      if (as === "owner") {
        /*
         * Nothing written, nothing in the trail. A row already there is an administrator's grant
         * or the owner's own from before, and a `plugin_granted` row marked `owner` over an
         * administrator's grant would tell a reader the owner had given what an administrator did.
         */
        const written = await insert
          .onConflictDoNothing()
          .returning({ ref: pluginGrants.ref });
        if (written.length === 0) return;
      } else
        await insert.onConflictDoUpdate({
          target: [pluginGrants.kind, pluginGrants.ref, pluginGrants.agentId],
          set: { grantedBy: by, grantedAs: "admin", updatedAt: new Date() },
        });

      await recordAuditEvent(auditStore, {
        eventType: "configuration.changed",
        targetType: grantTargetType(kind),
        targetId: ref,
        ...initiatedBy(by),
        payload: {
          actor: by,
          change: "plugin_granted",
          kind,
          ref,
          bot: agentId,
          ...(as === "owner" ? { grantedAs: "owner" } : {}),
        },
      });
    },

    /**
     * Give a Bot several tools of one app at once, each as an administrator's grant, with ONE row on
     * the trail for all of them: `refs` in the payload, the app as the target.
     *
     * For what OpenBot gives every Bot by itself: Routines' tools at every start, and in the personal
     * edition every tool of an app. One row per tool filled Activity with twenty-one rows the day an
     * upgrade added seven goal tools to Routines on a computer with three Bots. One row per Bot says
     * what happened.
     */
    async grantTools(
      app: string,
      refs: string[],
      agentId: string,
      by: string,
    ): Promise<void> {
      if (refs.length === 0) return;
      await database
        .insert(pluginGrants)
        .values(
          refs.map((ref) => ({
            kind: "mcp",
            ref,
            agentId,
            grantedBy: by,
            grantedAs: "admin" as const,
          })),
        )
        .onConflictDoUpdate({
          target: [pluginGrants.kind, pluginGrants.ref, pluginGrants.agentId],
          set: { grantedBy: by, grantedAs: "admin", updatedAt: new Date() },
        });

      await recordAuditEvent(auditStore, {
        eventType: "configuration.changed",
        targetType: "mcp_server",
        targetId: app,
        ...initiatedBy(by),
        payload: {
          actor: by,
          change: "plugin_granted",
          kind: "mcp",
          app,
          refs,
          bot: agentId,
        },
      });
    },

    /**
     * Take back what the Bot's owner gave it on one app: every grant on these server rows that the
     * owner made, and none an administrator made. Answers the refs taken, each with its own trail
     * row, as {@link revoke} writes one.
     */
    async revokeOwnerGrants(
      serverIds: string[],
      agentId: string,
      by: string,
    ): Promise<string[]> {
      if (serverIds.length === 0) return [];
      const owned = and(
        eq(pluginGrants.kind, "mcp"),
        eq(pluginGrants.agentId, agentId),
        eq(pluginGrants.grantedAs, "owner"),
      );
      const refs = (
        await database
          .select({ ref: pluginGrants.ref })
          .from(pluginGrants)
          .where(owned)
      )
        .map((row) => row.ref)
        .filter((ref) => serverIds.includes(ref.split("/")[0] ?? ""));
      if (refs.length === 0) return [];
      await database
        .delete(pluginGrants)
        .where(and(owned, inArray(pluginGrants.ref, refs)));
      for (const ref of refs)
        await recordAuditEvent(auditStore, {
          eventType: "configuration.changed",
          targetType: grantTargetType("mcp"),
          targetId: ref,
          ...initiatedBy(by),
          payload: {
            actor: by,
            change: "plugin_revoked",
            kind: "mcp",
            ref,
            bot: agentId,
            grantedAs: "owner",
          },
        });
      return refs;
    },

    /**
     * One row for a change to a Bot's actions on one app saved together, beside the row each grant
     * and revoke writes for itself: who saved it, what was turned on and off, and, when the set was
     * chosen from a description, the sentence. See `plugin.grants_changed`.
     */
    async recordGrantsChanged(input: {
      app: string;
      agentId: string;
      by: string;
      actorUserId: string;
      added: string[];
      removed: string[];
      authoring?: { source: "english"; text: string };
    }): Promise<void> {
      await recordAuditEvent(auditStore, {
        eventType: "plugin.grants_changed",
        targetType: "mcp_server",
        targetId: input.app,
        actorUserId: input.actorUserId,
        payload: {
          actor: input.by,
          app: input.app,
          bot: input.agentId,
          added: input.added,
          removed: input.removed,
          ...(input.authoring ? { authoring: input.authoring } : {}),
        },
      });
    },

    async revoke(
      kind: PluginKind,
      ref: string,
      agentId: string,
      by: string,
    ): Promise<void> {
      await database
        .delete(pluginGrants)
        .where(
          and(
            eq(pluginGrants.kind, kind),
            eq(pluginGrants.ref, ref),
            eq(pluginGrants.agentId, agentId),
          ),
        );

      await recordAuditEvent(auditStore, {
        eventType: "configuration.changed",
        targetType: grantTargetType(kind),
        targetId: ref,
        ...initiatedBy(by),
        payload: {
          actor: by,
          change: "plugin_revoked",
          kind,
          ref,
          bot: agentId,
        },
      });
    },

    /** Everything one Bot may use. The runtime asks this and offers exactly what comes back. */
    async listForAgent(
      agentId: string,
      reader?: GrantReader,
    ): Promise<GrantedPlugins> {
      const held = await database
        .select()
        .from(pluginGrants)
        .where(eq(pluginGrants.agentId, agentId));
      if (held.length === 0) return { tools: [], skills: [] };

      const checking = typeof reader === "object" ? reader : undefined;
      const toolRefs = held
        .filter(
          (row) =>
            row.kind === "mcp" &&
            (!checking || row.ref === checking.checkToolGrant),
        )
        .map((row) => row.ref);
      const skillSlugs = held
        .filter((row) => row.kind === "skill" && !checking)
        .map((row) => row.ref);

      /*
       * Narrowed in the query to the servers this Bot is actually granted something from, the same way
       * `knownToolRefs` does it and for the same reason: a deployment aiming at a thousand tools should
       * not read all of them to offer a handful. This is the run-time path, so it ran on every run of
       * every Bot, selected every row in `mcp_tools`, and then discarded almost all of them here — and
       * it sits underneath tool selection, so its cost is paid before the narrowing that was added to
       * make large catalogues work.
       *
       * The exact ref is still matched below rather than in the query. Narrowing by server is a
       * predicate the composite primary key can use; naming every (server, tool) pair would be exact
       * and is not worth a clause per grant, because a server's own tool list is the bound on what
       * comes back.
       */
      const grantedServers = [
        ...new Set(toolRefs.map((ref) => ref.split("/")[0] ?? "")),
      ];
      const toolRows =
        grantedServers.length === 0
          ? []
          : await database
              .select()
              .from(mcpTools)
              .where(inArray(mcpTools.serverId, grantedServers))
              .orderBy(asc(mcpTools.name));
      // A set, so this is a lookup per row rather than a walk of the grants per row.
      const granted = new Set(toolRefs);
      /*
       * Escouade (#887) : les serveurs ajoutés par adresse parmi ceux-là, et les confirmations de
       * lecture, pour que `read` dise ici ce que `callTool` décide. Rien n'est lu sans un tel serveur.
       */
      const serveursParAdresse = new Map(
        grantedServers.length === 0
          ? []
          : (
              await database
                .select({
                  id: mcpServers.id,
                  url: mcpServers.url,
                  provenance: mcpServers.provenance,
                })
                .from(mcpServers)
                .where(
                  and(
                    inArray(mcpServers.id, grantedServers),
                    eq(mcpServers.provenance, "custom"),
                  ),
                )
            ).map((serveur) => [serveur.id, serveur]),
      );
      const confirmees =
        serveursParAdresse.size > 0
          ? await lecturesEnregistrees(database)
          : new Map<string, LectureConfirmeeEnregistree>();
      const grantedTools = toolRows
        .filter((row) => granted.has(`${row.serverId}/${row.name}`))
        .map((row) => {
          const ref = `${row.serverId}/${row.name}`;
          const entry = catalogueEntry(row.serverId);
          const serveur = serveursParAdresse.get(row.serverId);
          return {
            ref,
            toolName: toolNameFor(ref),
            description: row.description,
            inputSchema: row.inputSchema as Record<string, unknown>,
            destructive: row.destructive,
            // The same answer `callTool` gates the call on, so a read here is a read there.
            read:
              classifyTool(
                entry,
                row.name,
                true,
                row.effect,
                serveur !== undefined &&
                  lectureConfirmeeTient(
                    confirmees.get(ref),
                    entry,
                    serveur,
                    row,
                  ),
              ) === "read",
          };
        });

      const posees =
        skillSlugs.length === 0
          ? []
          : await database
              .select()
              .from(skills)
              .where(
                and(
                  inArray(skills.slug, skillSlugs),
                  /*
                   * Escouade : jamais une compétence apprise pas encore partagée, même si un accord
                   * la nomme. Aucune route n'en pose (`enablementRefusal`), mais un accord resté sur
                   * une commande, ou celui que l'édition personnelle pose d'office, la ferait lire
                   * ici par d'autres que sa propriétaire et servir dans leurs runs. Elle ne sert
                   * qu'à elle, par la livraison par personne (`docs/souverainete/apprentissage.md`).
                   */
                  or(
                    ne(skills.origin, "apprentissage"),
                    isNull(skills.ownerUserId),
                  ),
                ),
              );
      /*
       * Escouade (#775) : sur une instance à services, pas la compétence d'une autre personne quand
       * qui lit n'est pas de chacun de ses services (`competence-service.ts`). Ni son titre, ni ses
       * outils, ni ses consignes : le tour ne la reçoit pas, et le menu `/` ne la propose pas, puisque
       * `GET /api/plugins/for/:agentId` lit ici. Sans lecteur, la liste reste ce que le collègue IA
       * tient : ce n'est pas un tour.
       *
       * Escouade (#630) : ni une compétence partagée à un service dont le tour n'est pas. Les lignes
       * portent leur service (`skills.service_name`), que la règle lit.
       */
      const retenues =
        typeof reader === "string"
          ? await competencesRetenuesAuTour(context.options, reader, posees)
          : new Set<string>();
      const skillRows = posees.filter((row) => !retenues.has(row.slug));

      /*
       * What each skill says it needs, carried alongside rather than folded into `tools`.
       *
       * `tools` above is what this Bot may call, and nothing here may widen it. Selection, when it is
       * built, intersects the two; handing the runtime a union instead would make writing a skill a
       * way to grant a tool, which is the one thing this must never be.
       */
      const declared = await toolsDeclaredBy(skillRows.map((row) => row.id));

      const hidden = checking
        ? new Set<string>()
        : await hiddenGrantedRefs(
            context,
            typeof reader === "string" ? reader : "",
            [...toolRefs, ...Array.from(declared.values()).flat()],
          );
      return {
        tools: grantedTools.filter((tool) => !hidden.has(tool.ref)),
        skills: skillRows.map((row) => ({
          slug: row.slug,
          title: row.title,
          summary: row.summary,
          instructions: row.instructions,
          tools: (declared.get(row.id) ?? []).filter((ref) => !hidden.has(ref)),
        })),
      };
    },
  };
}
