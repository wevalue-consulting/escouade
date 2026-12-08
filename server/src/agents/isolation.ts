/**
 * La case « Isolé » conserve le choix du propriétaire. Le superviseur et son droit
 * `isolatedComputers` déterminent si son collègue peut avoir un poste dédié.
 * Le retrait du droit prend effet au tour suivant et conserve la case cochée.
 *
 * Sur une instance à services, seul le propriétaire d'un collègue privé non publié
 * obtient ce poste dédié. Public ou publié, le collègue prend le poste de chaque
 * personne, y compris celui du propriétaire.
 *
 * Sur l'instance historique, un collègue coché et public conserve son poste dédié.
 * Le propriétaire d'un collègue coché, privé et publié conserve aussi son poste dédié.
 * Les autres personnes admises au collègue publié prennent leur propre poste (#605).
 */
import { eq } from "drizzle-orm";
import { DEFAULT_CAPABILITIES } from "../admin/capabilities";
import { enterpriseControls } from "../admin/controls";
import {
  botOwnership,
  type ComputerSeatResolver,
  createComputerSeatResolver,
} from "../computer/computer-key";
import type { ComputerProvider } from "../computer/provider";
import type { ComputerConfig } from "../config";
import type { Database } from "../db/client";
import { agentProfiles, teamBotPublications } from "../db/schema";

/** Whether this deployment's computers can give one Bot a computer of its own. */
export function deploymentCanIsolate(
  computer: Pick<ComputerConfig, "provider"> | undefined,
): boolean {
  return computer?.provider === "docker";
}

/**
 * Whether this person holds "Isolated Bots" right now.
 *
 * Read fresh, never from a snapshot, for the same reason every other asynchronous check in
 * `admin/controls.ts` is: a switch an administrator flipped a second ago counts. Without enterprise
 * controls installed (a script, a test that does not install them) the built-in default stands, which
 * is the product as it was. A switch that cannot be read refuses, as every other check does.
 */
export async function mayIsolate(userId: string): Promise<boolean> {
  const controls = enterpriseControls();
  if (!controls) return DEFAULT_CAPABILITIES.isolatedComputers;
  return controls
    .capabilityFor(userId, "isolatedComputers")
    .catch((error: unknown) => {
      // Refused, as every other unreadable switch is, but said: an isolated Bot then runs on the person's computer.
      console.warn(
        JSON.stringify({
          type: "isolation-capability-read-failed",
          userId,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      return false;
    });
}

/** Why an isolated Bot is running on a shared computer instead. */
export type IsolationOffReason = "deployment" | "admin" | "services";

export type IsolationState = {
  /** Whether its next run gets the computer of its own. */
  isolationActive: boolean;
  /**
   * Why not, for a Bot that asked for one and is not getting it. Null when it is, and when it never
   * asked. `deployment` wins over `admin`: with no way to make a second computer, the switch is moot.
   */
  isolationOffReason: IsolationOffReason | null;
};

/** Sur une instance à services, un collègue public ou publié prend toujours le poste de la personne. */
function personalSeats(
  agent: { visibility?: string; published?: boolean },
  servicesEnabled: boolean,
): boolean {
  return (
    servicesEnabled &&
    (agent.visibility === "public" || agent.published === true)
  );
}

/**
 * The verdict for one Bot, given what the deployment can do and whether its owner holds the switch.
 *
 * The owner's switch, not the viewer's: isolation is the owner's choice about their Bot, and a person
 * using somebody's public Bot neither grants nor withdraws it. A Bot with no owner (one whose owner
 * was removed) is never isolated, because nobody holds the switch for it.
 */
export function isolationState(
  agent: {
    isolated: boolean;
    ownerUserId: string | null;
    visibility?: string;
    published?: boolean;
  },
  deploymentAvailable: boolean,
  ownerMayIsolate: boolean,
  servicesEnabled = false,
): IsolationState {
  if (!agent.isolated)
    return { isolationActive: false, isolationOffReason: null };
  if (!deploymentAvailable) {
    return { isolationActive: false, isolationOffReason: "deployment" };
  }
  if (personalSeats(agent, servicesEnabled))
    return { isolationActive: false, isolationOffReason: "services" };
  if (!agent.ownerUserId) {
    return { isolationActive: false, isolationOffReason: null };
  }
  return ownerMayIsolate
    ? { isolationActive: true, isolationOffReason: null }
    : { isolationActive: false, isolationOffReason: "admin" };
}

/**
 * Relit la visibilité, la publication et le droit du propriétaire à chaque choix de siège.
 * `personId` est la personne pour qui le tour travaille, y compris pour un tour en arrière-plan.
 */
export async function runsIsolated(
  database: Pick<Database, "select">,
  botId: string,
  personId: string,
  servicesEnabled = false,
): Promise<boolean> {
  const [row] = await database
    .select({
      isolated: agentProfiles.isolated,
      ownerUserId: agentProfiles.ownerUserId,
      deletedAt: agentProfiles.deletedAt,
      visibility: agentProfiles.visibility,
      published: teamBotPublications.agentId,
    })
    .from(agentProfiles)
    .leftJoin(
      teamBotPublications,
      eq(teamBotPublications.agentId, agentProfiles.agentId),
    )
    .where(eq(agentProfiles.agentId, botId))
    .limit(1);
  if (!row || row.deletedAt || !row.isolated || !row.ownerUserId) return false;
  const published = row.published !== null;
  if (personalSeats({ visibility: row.visibility, published }, servicesEnabled))
    return false;
  // La publication peut avoir été retirée depuis la lecture du profil qui a admis la personne.
  if (
    personId !== row.ownerUserId &&
    (servicesEnabled || (published && row.visibility !== "public"))
  )
    return false;
  return mayIsolate(row.ownerUserId);
}

/** Le serveur et les essais à deux comptes utilisent ce même résolveur. */
export function deploymentComputerSeats(
  database: Database,
  provider: Pick<ComputerProvider, "isolation">,
  servicesEnabled = false,
): ComputerSeatResolver {
  return createComputerSeatResolver({
    runsIsolated: (botId, personId) =>
      runsIsolated(database, botId, personId, servicesEnabled),
    bot: botOwnership(database),
    canIsolate: provider.isolation === "per-person",
  });
}
