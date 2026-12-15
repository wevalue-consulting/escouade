// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { createHash } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  type Capability,
  type CapabilityRow,
  resolveCapability,
} from "../admin/capabilities";
import { canUseComputer } from "../agents/computer-access";
import type { AgentActor } from "../agents/profile-types";
import type { AuditEventInput } from "../audit";
import type { ComputerSeat } from "../computer/computer-key";
import type { Database } from "../db/client";
import {
  agentProfiles,
  agents,
  revokedAccess,
  userRoles,
  users,
} from "../db/schema";
import { savedLoginGrants } from "../db/schema/passwords";
import { teamBotPublications } from "../db/schema/team-bots";
import { hasTeamBotPublication } from "../team-bots/access";

/**
 * L'accord de connexion (spec 13, §3 à §5 ; issue #225) : ce que le serveur vérifie avant de remplir
 * un identifiant enregistré sans formulaire, et avant de proposer la case du formulaire.
 *
 * Le service (`service.ts`) tient le déroulé ; ce module tient les règles qui ne dépendent pas de la
 * demande : les fournisseurs d'identité connus, l'empreinte d'un collègue IA, et la vérification du
 * collègue IA, de la personne et du navigateur (conditions 5 et 7, agents externes, question 14).
 *
 * Aucun secret ne passe ici : ni nom d'utilisateur, ni mot de passe.
 */

/** Trois connexions par accord en 24 heures au plus (condition 4). Au-delà, le formulaire s'ouvre. */
export const GRANT_DAILY_LIMIT = 3;
export const GRANT_DAILY_WINDOW_MS = 24 * 60 * 60_000;
/** Une redemande du même site moins de dix minutes après une connexion par accord le suspend. */
export const GRANT_REASK_WINDOW_MS = 10 * 60_000;
/** Un accord sans usage ni confirmation depuis 90 jours est suspendu (question 7). */
export const GRANT_IDLE_LIMIT_MS = 90 * 24 * 60 * 60_000;

/**
 * Pourquoi un accord ne sert pas, ou ne peut pas être donné. Le registre note la première raison
 * (`computer.sign_in_requested`, champ `grantNotUsed`), pour compter au pilote ce qui gêne.
 */
export type GrantRefusal =
  /** La demande vient de la conversation ouverte : l'accord ne sert que sans navigateur (question 3). */
  | "open_chat"
  /** Sans conversation jointe, la condition 8 ne peut pas être jugée. */
  | "no_conversation"
  | "http"
  | "identity_provider"
  /** Deux accords de cette personne à ce collègue IA pour ce site (condition 3). */
  | "two_grants"
  | "suspended"
  | "open_request"
  | "daily_limit"
  /** Une autre tentative avec cet accord est en cours, ou il vient d'être suspendu (réservation refusée). */
  | "attempt_in_progress"
  | "asked_again"
  | "idle_90_days"
  | "password_manager_closed"
  | "capability_closed"
  /** Question 14 : pas d'accord sur l'ordinateur partagé (fournisseur `shared`). */
  | "shared_computer"
  /** Le navigateur n'est pas qu'à la personne (condition 5). */
  | "browser_shared"
  | "bot_changed"
  | "external_bot"
  | "bot_gone"
  | "no_access"
  | "person_removed"
  | "outside_content"
  /** Le serveur n'a pas la fonction branchée (pas de base, scripts). */
  | "unavailable";

/**
 * Les fournisseurs d'identité connus (question 9), par origine exacte. Un accord sur l'un d'eux
 * ouvrirait toutes les applications qui s'y fient, alors que la case dit « sur <site> » : ces sites
 * restent au formulaire. Complété par l'origine du fournisseur d'identité de l'instance
 * (`instanceIdentityProviderOrigins`).
 */
export const KNOWN_IDENTITY_PROVIDER_ORIGINS: readonly string[] = [
  // Microsoft Entra ID et comptes Microsoft.
  "https://login.microsoftonline.com",
  "https://login.microsoft.com",
  "https://login.live.com",
  "https://login.windows.net",
  "https://account.live.com",
  // Google.
  "https://accounts.google.com",
  // Apple.
  "https://appleid.apple.com",
  "https://idmsa.apple.com",
  // ProConnect (ex-AgentConnect), production et intégration, Internet et RIE.
  "https://auth.agentconnect.gouv.fr",
  "https://auth.proconnect.gouv.fr",
  "https://identite.proconnect.gouv.fr",
  "https://fca.integ01.dev-agentconnect.fr",
  "https://proconnect.gouv.fr",
  // FranceConnect.
  "https://app.franceconnect.gouv.fr",
  "https://franceconnect.gouv.fr",
];

/**
 * Les hôtes d'un fournisseur d'identité hébergé, dont chaque client a son sous-domaine (Okta,
 * Auth0, OneLogin, Ping, Entra External ID). Un sous-domaine de l'un d'eux compte.
 */
const IDENTITY_PROVIDER_HOST_SUFFIXES: readonly string[] = [
  ".okta.com",
  ".oktapreview.com",
  ".okta-emea.com",
  ".auth0.com",
  ".onelogin.com",
  ".pingidentity.com",
  ".pingone.com",
  ".pingone.eu",
  ".ciamlogin.com",
  ".b2clogin.com",
];

/** L'origine du fournisseur d'identité de l'instance : ProConnect par son domaine, Okta par son émetteur. */
export function instanceIdentityProviderOrigins(auth: {
  proconnect?: { domain: string } | undefined;
  okta?: { issuer: string } | undefined;
}): string[] {
  const origins: string[] = [];
  const add = (value: string) => {
    try {
      origins.push(
        new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`)
          .origin,
      );
    } catch {}
  };
  if (auth.proconnect?.domain) add(auth.proconnect.domain);
  if (auth.okta?.issuer) add(auth.okta.issuer);
  return origins;
}

export function isIdentityProviderOrigin(
  origin: string,
  extra: readonly string[] = [],
): boolean {
  if (KNOWN_IDENTITY_PROVIDER_ORIGINS.includes(origin)) return true;
  if (extra.includes(origin)) return true;
  let host: string;
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch {
    // Illisible : traité comme un fournisseur, donc sans accord.
    return true;
  }
  return IDENTITY_PROVIDER_HOST_SUFFIXES.some((suffix) =>
    host.endsWith(suffix),
  );
}

/** JSON aux clés triées, pour qu'une même définition donne toujours la même empreinte. */
function canonical(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
    .join(",")}}`;
}

/** Ce qui fait un collègue IA, pour l'accord (§4). `updated_at` n'en est pas : le paquet le remet à jour sans changement. */
export type GrantBotDefinition = {
  type: string;
  name: string;
  configuration: unknown;
  override: unknown;
  title: string;
  roleDescription: string;
  visibility: string;
  isolated: boolean;
};

/**
 * L'empreinte de la définition d'un collègue IA (§4) : type, nom, configuration et `override`
 * (table `agents`), titre, rôle, visibilité et isolation (`agent_profiles`). Une empreinte différente
 * de celle de la dernière confirmation suspend l'accord.
 */
export function botFingerprint(definition: GrantBotDefinition): string {
  return createHash("sha256")
    .update(
      canonical({
        type: definition.type,
        name: definition.name,
        configuration: definition.configuration ?? null,
        override: definition.override ?? null,
        title: definition.title,
        roleDescription: definition.roleDescription,
        visibility: definition.visibility,
        isolated: definition.isolated,
      }),
    )
    .digest("hex");
}

/** Le verdict sur le collègue IA, la personne et le navigateur. */
export type GrantBotVerdict =
  | { ok: true; botName: string; fingerprint: string }
  | {
      ok: false;
      reason: Extract<
        GrantRefusal,
        | "shared_computer"
        | "browser_shared"
        | "external_bot"
        | "bot_gone"
        | "no_access"
        | "person_removed"
      >;
      botName?: string;
    };

export type GrantBotCheck = (
  ownerUserId: string,
  botId: string,
) => Promise<GrantBotVerdict>;

/**
 * La vérification du collègue IA, lue en base à chaque usage :
 *
 * - le collègue IA existe et n'est pas supprimé (`agent_profiles.deleted_at`, une suppression douce) ;
 * - ce n'est pas un agent externe (`remote_ag_ui`, `remote_mastra`), qui décide lui-même de ses
 *   appels d'outils ;
 * - la personne n'est pas retirée de l'instance (`revoked_access`), a encore un rôle, peut encore
 *   utiliser ce collègue IA et son ordinateur ;
 * - l'ordinateur n'est qu'à elle : jamais l'ordinateur partagé (question 14, tranchée le 7 décembre
 *   2026) ; son siège sur son ordinateur à elle, ou un collègue IA isolé, privé, dont elle est
 *   propriétaire et qui n'est pas publié pour l'équipe (condition 5).
 *
 * L'empreinte rendue est comparée par le service à celle de l'accord (condition 7).
 */
export function createGrantBotCheck(deps: {
  database: Database;
  /** `computerProvider.isolation === "per-person"` : le superviseur, ou le bac à sable. */
  perPersonComputer: boolean;
  servicesEnabled?: boolean;
  seatFor(botId: string, personId: string): Promise<ComputerSeat>;
  actorFor(personId: string): Promise<AgentActor>;
  canUseBot(actor: AgentActor, botId: string): Promise<boolean>;
}): GrantBotCheck {
  const { database } = deps;
  return async (ownerUserId, botId) => {
    const [bot] = await database
      .select({
        type: agents.type,
        name: agents.name,
        configuration: agents.configuration,
        override: agents.override,
        title: agentProfiles.title,
        roleDescription: agentProfiles.roleDescription,
        visibility: agentProfiles.visibility,
        isolated: agentProfiles.isolated,
        published: hasTeamBotPublication(agentProfiles.agentId),
        ownerUserId: agentProfiles.ownerUserId,
        deletedAt: agentProfiles.deletedAt,
      })
      .from(agents)
      .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
      .where(eq(agents.id, botId))
      .limit(1);
    if (!bot || bot.deletedAt) return { ok: false, reason: "bot_gone" };
    const botName = bot.title || bot.name;
    if (bot.type !== "built_in")
      return { ok: false, reason: "external_bot", botName };
    const [person] = await database
      .select({ email: users.email })
      .from(users)
      .where(eq(users.id, ownerUserId))
      .limit(1);
    if (!person) return { ok: false, reason: "person_removed", botName };
    const [revoked] = await database
      .select({ email: revokedAccess.email })
      .from(revokedAccess)
      .where(eq(revokedAccess.email, person.email.trim().toLowerCase()))
      .limit(1);
    if (revoked) return { ok: false, reason: "person_removed", botName };
    let actor: AgentActor;
    try {
      actor = await deps.actorFor(ownerUserId);
    } catch {
      return { ok: false, reason: "person_removed", botName };
    }
    if (
      !(await deps.canUseBot(actor, botId).catch(() => false)) ||
      !canUseComputer(bot, actor, deps.servicesEnabled)
    )
      return { ok: false, reason: "no_access", botName };
    if (!deps.perPersonComputer)
      return { ok: false, reason: "shared_computer", botName };
    const seat = await deps.seatFor(botId, ownerUserId);
    if (seat.key.kind === "person") {
      if (seat.key.personId !== ownerUserId)
        return { ok: false, reason: "browser_shared", botName };
    } else {
      const [published] = await database
        .select({ agentId: teamBotPublications.agentId })
        .from(teamBotPublications)
        .where(eq(teamBotPublications.agentId, botId))
        .limit(1);
      if (
        bot.visibility !== "private" ||
        bot.ownerUserId !== ownerUserId ||
        published
      )
        return { ok: false, reason: "browser_shared", botName };
    }
    return {
      ok: true,
      botName,
      fingerprint: botFingerprint({
        type: bot.type,
        name: bot.name,
        configuration: bot.configuration,
        override: bot.override,
        title: bot.title,
        roleDescription: bot.roleDescription,
        visibility: bot.visibility,
        isolated: bot.isolated,
      }),
    };
  };
}

/**
 * Escouade (#231, spec 13 §6) : le nom de chaque collègue IA d'une liste d'accords, pour l'écran
 * Mots de passe. Le titre du profil, sinon le nom, comme `createGrantBotCheck`. Un collègue IA
 * supprimé (suppression douce) n'a pas de nom : l'écran le dit supprimé, et l'accord reste à retirer.
 */
export function createGrantBotNames(database: Database) {
  return async (botIds: readonly string[]): Promise<Map<string, string>> => {
    const names = new Map<string, string>();
    if (botIds.length === 0) return names;
    const rows = await database
      .select({
        id: agents.id,
        name: agents.name,
        title: agentProfiles.title,
      })
      .from(agents)
      .innerJoin(agentProfiles, eq(agentProfiles.agentId, agents.id))
      .where(
        and(
          inArray(agents.id, [...new Set(botIds)]),
          isNull(agentProfiles.deletedAt),
        ),
      );
    for (const row of rows) names.set(row.id, row.title || row.name);
    return names;
  };
}

/** Les deux capacités dont dépend l'accord (§5). */
export const GRANT_CAPABILITIES: readonly Capability[] = [
  "passwordManager",
  "savedLoginGrants",
];

/**
 * La fermeture d'une capacité suspend les accords des personnes concernées (§5, question 10). La
 * rouvrir ne les rétablit pas : chacun reprend à la prochaine connexion par le formulaire, case
 * cochée.
 *
 * Appelée dans la transaction qui écrit les interrupteurs (`admin/settings-store.ts`), avec les
 * lignes telles qu'elles sont après l'écriture : chaque personne qui a un accord actif est résolue
 * comme `resolveCapability` la résout, et ses accords sont suspendus si l'une des deux capacités est
 * fermée pour elle. Un changement de groupe ou de rôle n'est pas vu ici ; il l'est au remplissage,
 * qui lit les capacités et suspend l'accord s'il en trouve une fermée.
 */
export async function suspendGrantsOfClosedCapabilities(
  tx: Pick<Database, "select" | "selectDistinct" | "update">,
  rows: readonly CapabilityRow[],
): Promise<{ ownerUserId: string; grants: string[] }[]> {
  const owners = await tx
    .selectDistinct({
      ownerUserId: savedLoginGrants.ownerUserId,
      groups: users.groups,
    })
    .from(savedLoginGrants)
    .innerJoin(users, eq(users.id, savedLoginGrants.ownerUserId))
    .where(isNull(savedLoginGrants.suspendedAt));
  if (owners.length === 0) return [];
  const admins = new Set(
    (
      await tx
        .select({ userId: userRoles.userId })
        .from(userRoles)
        .where(eq(userRoles.role, "admin"))
    ).map((row) => row.userId),
  );
  const suspended: { ownerUserId: string; grants: string[] }[] = [];
  for (const owner of owners) {
    const member = {
      role: admins.has(owner.ownerUserId)
        ? ("admin" as const)
        : ("user" as const),
      groups: owner.groups ?? [],
    };
    const closed = GRANT_CAPABILITIES.some(
      (capability) => !resolveCapability(rows, member, capability).allowed,
    );
    if (!closed) continue;
    const grants = await tx
      .update(savedLoginGrants)
      .set({
        suspendedAt: sql`now()`,
        suspendedReason: "capability_closed",
      })
      .where(
        and(
          eq(savedLoginGrants.ownerUserId, owner.ownerUserId),
          isNull(savedLoginGrants.suspendedAt),
        ),
      )
      .returning({ id: savedLoginGrants.id });
    if (grants.length)
      suspended.push({
        ownerUserId: owner.ownerUserId,
        grants: grants.map((grant) => grant.id),
      });
  }
  return suspended;
}

/**
 * Les lignes d'une suspension par fermeture de capacité, un rang par accord, avec sa raison.
 * Escouade (#909) : la route du changement de permission les écrit, dans sa transaction quand elle
 * ouvre, après elle au mieux quand elle ne fait que fermer (`admin/routes.ts`).
 */
export function grantSuspensionEvents(
  suspended: readonly { ownerUserId: string; grants: readonly string[] }[],
  actorUserId: string,
): AuditEventInput[] {
  return suspended.flatMap((owner) =>
    owner.grants.map((grant) => ({
      eventType: "password.grant_suspended" as const,
      targetType: "password",
      targetId: grant,
      actorUserId,
      payload: {
        grant,
        owner: owner.ownerUserId,
        reason: "capability_closed",
      },
    })),
  );
}
