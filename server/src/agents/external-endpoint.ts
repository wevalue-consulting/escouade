// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Collègues IA à adresse externe : réservés aux administrateurs.
 *
 * Un collègue IA « externe » est un agent AG-UI qui tourne à une adresse choisie par une personne :
 * chaque conversation avec lui part vers cet hôte. Décision de Félix pour la v1 (2026-12-04) : seuls
 * les administrateurs en créent, en dupliquent, en repointent ou en essaient l'adresse, et seuls
 * ceux-là partent au lancement. Les autres collègues IA restent créables et partageables par tous.
 *
 * POURQUOI LE RÔLE ET PAS UNE CAPACITÉ PAR GROUPE. Une capacité (`admin/capabilities.ts`) a une
 * seule valeur par défaut pour tous les rôles, et une ligne de groupe ne peut qu'élargir : il
 * faudrait changer ce modèle pour dire « oui aux administrateurs, non aux autres », et un
 * administrateur pourrait ensuite ouvrir le flux à un groupe à l'écran, ce qui va au-delà de la
 * décision. Le rôle est déjà la règle des autres flux « sur décision d'un administrateur » du guide
 * RSSI (serveurs MCP publics, fournisseurs d'identité). Aucune variable ne rouvre ce flux : il n'y
 * a rien à oublier de régler, et « absent » vaut « fermé ».
 *
 * EXTERNE = TOUT CE QUI N'EST PAS L'AGENT DU DÉPLOIEMENT. Les adresses que le déploiement fait
 * tourner lui-même (le collègue IA intégré, le harnais choisi à l'installation) ne sont pas
 * externes. Toute autre adresse l'est, y compris un hôte privé nommé dans
 * `AGENT_ENDPOINT_ALLOWED_HOSTS` : l'exploitant y admet une adresse, mais c'est une personne qui y
 * envoie ses conversations, et cette personne doit alors être administrateur.
 *
 * LA RÈGLE DU LANCEMENT PORTE SUR LE PROPRIÉTAIRE, LU À CHAQUE CHARGEMENT. Un collègue IA externe
 * part si son propriétaire est administrateur au moment du lancement, ou s'il vient du paquet de
 * l'exploitant (`agents.package_id`). Un ancien collègue IA externe créé par un non-administrateur,
 * ou une ligne écrite directement en base, est donc refusé sans migration ; un administrateur qui
 * perd son rôle voit les siens refusés au lancement suivant. La personne qui parle au collègue IA
 * ne compte pas : un collègue IA externe publié par un administrateur sert à tout le monde.
 */
import { productName } from "@openbot/shared/product-name";
import { horsDu } from "./equipe";
import { isManagedEndpoint } from "./managed-endpoint";

/** Ce qui décide qu'un collègue IA externe peut partir : qui le détient, d'où il vient. */
export type ExternalHolder = {
  /** Rôle actuel du propriétaire, `null` sans propriétaire (paquet, ou personne supprimée). */
  ownerRole: string | null;
  /** Écrit par le paquet de l'exploitant (`agents.package_id`), donc décision de l'exploitant. */
  fromPackage: boolean;
};

/**
 * Si l'adresse d'un collègue IA est externe : présente, et pas une adresse que le déploiement fait
 * tourner lui-même. Une adresse illisible est externe : elle n'est pas la nôtre.
 */
export function isExternalEndpoint(
  endpoint: string | null | undefined,
  managedEndpoints: readonly (string | URL | undefined)[],
): boolean {
  if (typeof endpoint !== "string" || endpoint.trim() === "") return false;
  return !isManagedEndpoint(endpoint.trim(), managedEndpoints);
}

/** Qui peut créer, dupliquer, repointer ou essayer une adresse externe : un administrateur. */
export function mayChooseExternalEndpoint(
  role: string | null | undefined,
): boolean {
  return role === "admin";
}

/** Si un collègue IA externe peut partir, d'après qui le détient. Fermé par défaut. */
export function mayRunExternalBot(holder: ExternalHolder | null): boolean {
  if (!holder) return false;
  return holder.fromPackage || holder.ownerRole === "admin";
}

/**
 * Le rôle du propriétaire, tel que la règle le compte : `null` sans propriétaire, `"admin"` si une
 * ligne de `user_roles` le dit (comme la garde des requêtes, `auth/guards.ts`), `"user"` sinon.
 *
 * EN MODE MONO-UTILISATEUR (`OPENBOT_SINGLE_USER`), LE PROPRIÉTAIRE EST ADMINISTRATEUR. La seule
 * personne y est un administrateur sans ligne dans `user_roles` (`auth/dev-actor.ts`) : lire la
 * table seule refuserait au lancement ses propres collègues IA externes, qu'elle a pu créer. C'est
 * la règle qu'`actorFor` (`index.ts`) applique déjà au propriétaire d'une tâche programmée.
 */
export function ownerRoleOf(
  owner: { userId: string | null; adminRow: boolean },
  singleUser: boolean,
): "admin" | "user" | null {
  if (owner.userId === null) return null;
  return singleUser || owner.adminRow ? "admin" : "user";
}

/**
 * L'adresse telle que le registre la garde : l'origine et le chemin, sans identifiants (`user:pass@`)
 * ni chaîne de requête (`?api_key=`), qui peuvent porter un secret. Une adresse illisible n'est
 * gardée que sur ses 200 premiers caractères.
 */
export function endpointForRecord(endpoint: string): string {
  try {
    const url = new URL(endpoint.trim());
    return `${url.origin}${url.pathname}`;
  } catch {
    return endpoint.trim().slice(0, 200);
  }
}

/** Pourquoi un refus, pour le registre (`bot.external_endpoint_refused`, `payload.reason`). */
export type ExternalRefusalReason = "not_admin" | "owner_not_admin";

/**
 * Le refus qu'une personne lit quand elle n'est pas administrateur. Construit à l'appel, avec le nom
 * du produit du paquet (#193).
 */
export function externalEndpointNotAdmin(): string {
  return `Seul un administrateur peut relier un collègue IA à une adresse externe : ses conversations partiraient ${horsDu(productName())}. Créez un collègue IA sans adresse, ou demandez à un administrateur de le créer et de le partager.`;
}

/** Le refus qu'un administrateur lit quand le collègue IA appartient à quelqu'un d'autre. */
export const EXTERNAL_ENDPOINT_OWNER_NOT_ADMIN =
  "Ce collègue IA appartient à une personne qui n'est pas administrateur : son adresse ne peut pas être externe. Créez-en un à votre nom avec cette adresse, puis partagez-le.";

/** Ce que voit la personne qui lance un collègue IA externe refusé, à la place de sa réponse. */
export function externalBotLaunchRefusal(name: string): string {
  return `${name} ne peut pas être lancé : son adresse est externe et seul un collègue IA créé par un administrateur peut envoyer des conversations ${horsDu(productName())}. Demandez à un administrateur de le recréer à son nom.`;
}
