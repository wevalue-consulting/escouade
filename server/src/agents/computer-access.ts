import { isPersonBrowserId } from "@openbot/shared/openbot-browser";
import { ownsPersonBrowser } from "../browser/person";
import type { AgentProfileStore } from "./profile-store";
import type { AgentActor } from "./profile-types";

export type ComputerAccessProfile = {
  visibility: string;
  ownerUserId: string | null;
  isolated?: boolean;
  published?: boolean;
};

/**
 * L'usage du poste se décide sur le profil que la personne a le droit de voir.
 * Sur une instance à services, un poste isolé privé reste réservé au propriétaire.
 * Pour un collègue coché et partagé, le résolveur choisit le poste de chaque personne.
 * L'instance historique conserve l'accès de l'administrateur.
 */
export function canUseComputer(
  profile: ComputerAccessProfile | null,
  actor: Pick<AgentActor, "id" | "role">,
  servicesEnabled = false,
): boolean {
  if (!profile) return false;
  // Le profil a déjà été lu pour cette personne. En mode services, les utilisateurs
  // admis à un collègue publié et coché travaillent chacun sur leur propre poste.
  if (
    servicesEnabled &&
    profile.isolated &&
    profile.visibility === "private" &&
    profile.ownerUserId !== null
  ) {
    return profile.ownerUserId === actor.id || profile.published === true;
  }
  return (
    actor.role === "admin" ||
    profile.visibility === "public" ||
    profile.ownerUserId === actor.id
  );
}

/**
 * Les routes du poste et l'écran en direct relisent le profil accessible à la personne.
 * Son navigateur personnel a sa propre identité et seul son propriétaire peut l'utiliser.
 */
export function computerAccessCheck(
  store: Pick<AgentProfileStore, "get">,
  servicesEnabled = false,
) {
  return async (actor: AgentActor, botId: string) =>
    isPersonBrowserId(botId)
      ? ownsPersonBrowser(actor, botId)
      : canUseComputer(
          await store.get(actor, botId).catch(() => null),
          actor,
          servicesEnabled,
        );
}
