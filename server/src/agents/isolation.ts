/**
 * Isolated Bots: a Bot with a computer of its own instead of its owner's.
 *
 * By default every Bot a person uses runs on that person's one computer. An owner may tick Isolated
 * when making a Bot, which gives it a computer keyed by the Bot, kept between runs, and shared by
 * everyone who uses that Bot. Two things can stand between the tick and the computer, and this module
 * is where both are answered, so the screen, the write path and the run path never disagree:
 *
 * - The deployment. Only a provider that makes computers can make one more (the Docker or Podman
 *   supervisor). The one shared computer cannot.
 * - The "Isolated Bots" switch (`isolatedComputers`), which an administrator can turn off for
 *   everybody or allow only for chosen groups or roles. Withdrawing it does not untick anything: the
 *   owner's Bots run on their shared computer from the next run, and giving the switch back restores
 *   them, which is why the flag and the verdict are two different facts.
 *
 * Escouade (#605) : un collègue IA privé que son propriétaire a publié (pour l'équipe, des personnes
 * ou des groupes) ne garde son ordinateur à lui que pour son propriétaire. Cet ordinateur porte les
 * sites où le propriétaire s'est connecté : toute autre personne pour qui il agit, administrateur
 * compris, prend son propre ordinateur. Un collègue IA public garde l'ordinateur que tous partagent,
 * comme l'écran le dit (spec 17, issue 5).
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
export type IsolationOffReason = "deployment" | "admin";

export type IsolationState = {
  /** Whether its next run gets the computer of its own. */
  isolationActive: boolean;
  /**
   * Why not, for a Bot that asked for one and is not getting it. Null when it is, and when it never
   * asked. `deployment` wins over `admin`: with no way to make a second computer, the switch is moot.
   */
  isolationOffReason: IsolationOffReason | null;
};

/**
 * The verdict for one Bot, given what the deployment can do and whether its owner holds the switch.
 *
 * The owner's switch, not the viewer's: isolation is the owner's choice about their Bot, and a person
 * using somebody's public Bot neither grants nor withdraws it. A Bot with no owner (one whose owner
 * was removed) is never isolated, because nobody holds the switch for it.
 */
export function isolationState(
  agent: { isolated: boolean; ownerUserId: string | null },
  deploymentAvailable: boolean,
  ownerMayIsolate: boolean,
): IsolationState {
  if (!agent.isolated)
    return { isolationActive: false, isolationOffReason: null };
  if (!deploymentAvailable) {
    return { isolationActive: false, isolationOffReason: "deployment" };
  }
  if (!agent.ownerUserId) {
    return { isolationActive: false, isolationOffReason: null };
  }
  return ownerMayIsolate
    ? { isolationActive: true, isolationOffReason: null }
    : { isolationActive: false, isolationOffReason: "admin" };
}

/**
 * Whether this Bot, acting for this person, runs on a computer of its own on its next run, as far as
 * the Bot and its owner decide it.
 *
 * For the computer key: an isolated Bot whose owner still holds the switch is keyed by the Bot, and
 * every other Bot by the person acting. Whether the deployment's provider can make a computer per key
 * is the provider's own answer and is not asked here. A Bot that does not exist, or was deleted, is
 * not isolated.
 *
 * Escouade (#605) : `personId` est la personne pour qui l'ordinateur agit, celle qui parle ou celle
 * d'un tour sans navigateur. Pour un collègue IA privé publié, la réponse n'est oui que pour son
 * propriétaire : toute autre personne prend son propre ordinateur, jamais celui qui porte les
 * sessions du propriétaire. La publication est relue à chaque appel, comme l'interrupteur.
 */
export async function runsIsolated(
  database: Pick<Database, "select">,
  botId: string,
  personId: string,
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
  if (
    row.published !== null &&
    row.visibility !== "public" &&
    personId !== row.ownerUserId
  )
    return false;
  return mayIsolate(row.ownerUserId);
}

/**
 * Escouade (#605, suite) : le résolveur de sièges du déploiement, celui que `index.ts` branche sur la
 * passerelle de l'ordinateur, et que l'essai à deux comptes appelle tel quel.
 *
 * Le verdict se demande pour la personne pour qui l'ordinateur agit (`seatFor(botId, personId)`),
 * jamais pour le propriétaire du collègue IA : sinon un administrateur qui parle à un collègue IA
 * « Isolé » publié retrouverait l'ordinateur, et les sessions, de son propriétaire. Un fournisseur
 * qui ne fait pas un ordinateur par collègue IA (l'ordinateur partagé) donne à chacun un siège pour
 * la personne.
 */
export function deploymentComputerSeats(
  database: Database,
  provider: Pick<ComputerProvider, "isolation">,
): ComputerSeatResolver {
  return createComputerSeatResolver({
    runsIsolated: (botId, personId) => runsIsolated(database, botId, personId),
    bot: botOwnership(database),
    canIsolate: provider.isolation === "per-person",
  });
}
