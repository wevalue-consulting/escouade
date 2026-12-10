import { and, eq, isNotNull, isNull, or } from "drizzle-orm";
import { type AuditStore, recordAuditEvent } from "../audit";
import type { ManagedAgentConfig } from "../config";
import { type RegisteredAgent, registeredAgentFromRow } from "../copilot";
import type { CredentialSecretReader } from "../credentials";
import type { Database } from "../db/client";
import {
  agentProfiles,
  agents,
  channelAgents,
  channelMemberships,
  channels,
  userRoles,
} from "../db/schema";
import { teamBotAccess } from "../team-bots/access";
import { agentAuthHeaders, authFromConfiguration } from "./auth-header";
import {
  endpointForRecord,
  externalBotLaunchRefusal,
  isExternalEndpoint,
  mayRunExternalBot,
  ownerRoleOf,
} from "./external-endpoint";
import { isManagedEndpoint } from "./managed-endpoint";
import type { AgentActor } from "./profile-types";
import { reasonWithoutStatement } from "../db/query-failure";

/** Ce que le chargeur sait d'un lancement refusé : qui l'a lancé, quel collègue IA, vers où. */
export type ExternalRunRefusal = {
  actor: AgentActor;
  agentId: string;
  /** Déjà nettoyée pour le registre (`endpointForRecord`). */
  endpoint: string;
};

/**
 * Escouade : l'inscription au registre d'un lancement refusé, telle que le serveur la branche sur le
 * chargeur (`index.ts`), comme les refus de création. Jamais bloquante : le lancement est déjà refusé
 * quand elle tourne, et une écriture manquée est seulement journalisée.
 *
 * `localAccountId` : le compte de développement local, qui n'est pas toujours une ligne de `users`
 * et n'est donc pas inscrit comme auteur.
 */
export function recordExternalRunRefusal(
  auditStore: AuditStore,
  localAccountId: string,
): (refusal: ExternalRunRefusal) => void {
  return ({ actor, agentId, endpoint }) => {
    void recordAuditEvent(auditStore, {
      eventType: "bot.external_endpoint_refused",
      targetType: "agent",
      targetId: agentId,
      ...(actor.id !== localAccountId ? { actorUserId: actor.id } : {}),
      payload: {
        bot: agentId,
        actor: actor.id,
        reason: "owner_not_admin",
        attempted: "run",
        endpoint,
      },
    }).catch((error) => {
      // Escouade (#549) : la raison, sans la requête ni ses valeurs (l'adresse, la personne).
      console.error(
        "Could not record a refused external Bot run.",
        reasonWithoutStatement(error),
      );
    });
  };
}

/**
 * Read the agents one person may run, on every request.
 *
 * The filtering is in the query, not in JavaScript afterwards: a private coworker must never be
 * read into the process for an actor who cannot see it, and "we fetched it but did not show it" is
 * the shape most accidental disclosures take.
 */
export function createRuntimeAgentLoader(
  database: Database,
  /** Resolves a customer agent's key at load time. Absent means no agent can carry one. */
  vault?: { reader: CredentialSecretReader; encryptionKey: string },
  /** Secret for the deployment-managed Bot. Never sent to customer-owned endpoints. */
  managedAgent?: ManagedAgentConfig,
  /**
   * Inscrit au registre le lancement refusé d'un collègue IA à adresse externe (voir
   * `external-endpoint.ts`). Appelé quand le collègue IA est lancé, pas quand il est chargé : ce
   * chargeur tourne à chaque requête, et une ligne par requête noierait le registre.
   */
  onExternalRunRefused?: (refusal: ExternalRunRefusal) => void,
  /** `singleUser` : la seule personne est administrateur (voir `ownerRoleOf`). */
  options: { singleUser?: boolean } = {},
) {
  const ownEndpoints = [managedAgent?.endpoint, managedAgent?.alsoRun];
  const singleUser = options.singleUser === true;
  return async (actor: AgentActor): Promise<RegisteredAgent[]> => {
    const [active, tombstones] = await Promise.all([
      selectActiveAgents(database, actor),
      selectTombstoneAgents(database, actor),
    ]);

    // A row whose configuration cannot be understood is skipped rather than mounted as a broken
    // agent. Tombstones are appended after, and never overwrite a live agent of the same id.
    const registered = new Map<string, RegisteredAgent>();
    for (const row of active) {
      const agent = registeredAgentFromRow(row);
      if (!agent) continue;
      const isRemoteAgent =
        agent.type === "remote_ag_ui" || agent.type === "remote_mastra";
      /*
       * UN COLLÈGUE IA EXTERNE NE PART QUE SI SON PROPRIÉTAIRE EST ADMINISTRATEUR, MAINTENANT.
       *
       * Le seul endroit où une ligne devient un agent qu'on peut lancer : toutes les surfaces (une
       * conversation, une tâche programmée, un point de suivi, un passage de relais, Slack) passent
       * par ce chargeur. Refusé ici sans contacter l'adresse, qu'il ait été créé avant cette règle,
       * par un non-administrateur, ou écrit directement en base. Enregistré comme indisponible plutôt
       * que retiré : la personne qui lui parle lit pourquoi au lieu d'un collègue IA disparu.
       */
      if (
        isRemoteAgent &&
        isExternalEndpoint(agent.endpoint, ownEndpoints) &&
        !mayRunExternalBot({
          ownerRole: ownerRoleOf(
            { userId: row.ownerUserId, adminRow: row.ownerIsAdmin !== null },
            singleUser,
          ),
          fromPackage: row.packageId !== null,
        })
      ) {
        // Sans identifiants ni chaîne de requête : c'est ce que le registre en garde.
        const endpoint = endpointForRecord(agent.endpoint);
        registered.set(agent.id, {
          id: agent.id,
          name: agent.name,
          type: "unavailable",
          reason: externalBotLaunchRefusal(agent.name),
          ...(onExternalRunRefused
            ? {
                onRun: () =>
                  onExternalRunRefused({ actor, agentId: agent.id, endpoint }),
              }
            : {}),
        });
        continue;
      }
      // The key is resolved per load, rather than being cached on the row: revoking a
      // credential then takes effect on the next run rather than on the next restart.
      if (isRemoteAgent && vault) {
        const headers = await agentAuthHeaders({
          reader: vault.reader,
          encryptionKey: vault.encryptionKey,
          auth: authFromConfiguration(row.configuration),
        });
        if (headers) agent.headers = headers;
      }
      /*
       * Every endpoint this deployment runs gets the token, not just the first one.
       *
       * Matching a single endpoint left the harness picked during setup without it: registered,
       * addressable, routed to, and answering `401 unauthorised` to everything. Its container is
       * this deployment's own, started on a port this deployment chose with this token in its
       * environment, so it is the same relationship the Bot in the box has.
       */
      if (isRemoteAgent && managedAgent) {
        // Config parses URLs, while package rows retain their original spelling. Compare both
        // in canonical form so scheme/host case cannot silently drop the deployment token.
        const ours = isManagedEndpoint(agent.endpoint, [
          managedAgent.endpoint,
          managedAgent.alsoRun,
        ]);
        if (ours) {
          agent.headers = {
            ...agent.headers,
            "x-openbot-agent-token": managedAgent.token,
          };
        }
      }
      registered.set(agent.id, agent);
    }
    for (const row of tombstones) {
      if (registered.has(row.id)) continue;
      registered.set(row.id, {
        id: row.id,
        name: row.name,
        type: "unavailable",
        reason: `${row.name} has been deleted and can no longer run. Its conversations remain readable.`,
      });
    }

    return [...registered.values()];
  };
}

function selectActiveAgents(database: Database, actor: AgentActor) {
  return (
    database
      .select({
        id: agents.id,
        name: agents.name,
        type: agents.type,
        configuration: agents.configuration,
        title: agentProfiles.title,
        roleDescription: agentProfiles.roleDescription,
        // Qui le détient, pour la règle des adresses externes : voir `external-endpoint.ts`.
        ownerUserId: agentProfiles.ownerUserId,
        ownerIsAdmin: userRoles.role,
        packageId: agents.packageId,
      })
      .from(agents)
      .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
      // Le rôle comme le lit la garde des requêtes : administrateur dès qu'une ligne le dit.
      .leftJoin(
        userRoles,
        and(
          eq(userRoles.userId, agentProfiles.ownerUserId),
          eq(userRoles.role, "admin"),
        ),
      )
      .where(
        and(
          isNull(agentProfiles.deletedAt),
          actor.role === "admin"
            ? undefined
            : or(
                eq(agentProfiles.visibility, "public"),
                eq(agentProfiles.ownerUserId, actor.id),
                // The same Team Bot rule as the roster: see team-bots/access.ts.
                teamBotAccess(actor.id, agentProfiles.agentId),
              ),
        ),
      )
  );
}

/**
 * Deleted coworkers the caller still has history with.
 *
 * Registered so Intelligence can restore the thread the person is reading. Membership of a channel
 * the agent worked in is what authorizes this, not the profile's visibility, which is why deleting
 * a coworker leaves its conversations readable instead of erasing them.
 */
function selectTombstoneAgents(database: Database, actor: AgentActor) {
  return database
    .selectDistinct({ id: agents.id, name: agents.name })
    .from(agents)
    .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
    .innerJoin(channelAgents, eq(channelAgents.agentId, agents.id))
    .innerJoin(
      channels,
      and(eq(channels.id, channelAgents.channelId), isNull(channels.deletedAt)),
    )
    .innerJoin(
      channelMemberships,
      and(
        eq(channelMemberships.channelId, channelAgents.channelId),
        eq(channelMemberships.userId, actor.id),
      ),
    )
    .where(isNotNull(agentProfiles.deletedAt));
}
