// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { type PersonError, personError } from "@openbot/shared/person-messages";
import { and, count, eq, gt, isNull } from "drizzle-orm";
import type { Database } from "../db/client";
import {
  channelAgents,
  channelMemberships,
  channels,
  users,
} from "../db/schema/core";

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
/**
 * Escouade (#944) : pourquoi un groupe est en lecture seule, pour que l'écran le dise sans rien
 * promettre de faux.
 * - `service_retired` : son service n'est plus déclaré dans `OPENBOT_SERVICES`. Lecture seule pour
 *   tous, même pour qui en fait encore partie dans l'annuaire, tant qu'il n'est pas déclaré de nouveau ;
 * - `no_common_service` : ses membres n'avaient aucun service en commun au passage à plusieurs
 *   services. Lecture seule pour tous, pour toujours ;
 * - `left_service` : la personne qui lit ne fait plus partie du service du groupe (ou n'est pas
 *   membre du groupe, ce que `list()` refuse avant). Lecture seule pour elle seule.
 */
export type GroupReadOnlyReason =
  | "service_retired"
  | "no_common_service"
  | "left_service";
export type GroupScope = {
  service: string | null;
  readOnly: boolean;
  /** Seulement en lecture seule, et seulement quand la raison se dit à une personne. */
  readOnlyReason?: GroupReadOnlyReason;
};

export class GroupRefusedError extends Error {
  constructor(readonly body: PersonError) {
    super(body.error);
    this.name = "GroupRefusedError";
  }
}

/** À la création, le service et l'appartenance de la personne sont vérifiés dans la transaction du canal. */
export async function serviceForNewGroup(
  tx: Transaction,
  declared: readonly string[],
  actorId: string,
  selected?: string,
) {
  if (!declared.length) return null;
  if (selected && declared.includes(selected)) {
    const [person] = await tx
      .select({ groups: users.groups })
      .from(users)
      .where(eq(users.id, actorId))
      .for("share");
    if (person?.groups.includes(selected)) return selected;
  }
  throw new GroupRefusedError(personError("group.choose_service"));
}

/** Le service persiste, même si les personnes changent de service après la première lecture du groupe. */
export async function groupServiceScope(
  tx: Transaction,
  declared: readonly string[],
  channelId: string,
  actorId: string | null,
): Promise<GroupScope> {
  const ordinary = { service: null, readOnly: false };
  if (!declared.length) return ordinary;
  const [channel] = await tx
    .select({ service: channels.service })
    .from(channels)
    .where(and(eq(channels.id, channelId), isNull(channels.deletedAt)))
    .for("update");
  if (!channel) return { service: null, readOnly: true };
  let service = channel.service;
  if (service === null) {
    const [second] = await tx
      .select({ id: channelAgents.agentId })
      .from(channelAgents)
      .where(eq(channelAgents.channelId, channelId))
      .offset(1)
      .limit(1);
    if (!second) return ordinary;
    const people = await tx
      .select({ id: users.id, groups: users.groups })
      .from(channelMemberships)
      .innerJoin(users, eq(users.id, channelMemberships.userId))
      .where(eq(channelMemberships.channelId, channelId))
      .for("share");
    service = people.length
      ? (declared.find((name) =>
          people.every((person) => person.groups.includes(name)),
        ) ?? "")
      : "";
    await tx
      .update(channels)
      .set({ service })
      .where(eq(channels.id, channelId));
    if (!service)
      return {
        service: null,
        readOnly: true,
        readOnlyReason: "no_common_service",
      };
    // Le service trouvé est déclaré, et tous les membres en font partie.
    return people.some((person) => person.id === actorId)
      ? { service, readOnly: false }
      : { service, readOnly: true };
  }
  // Escouade (#944) : la raison suit le même ordre que la règle. Un service retiré l'emporte sur la
  // sortie du service : le groupe est alors en lecture seule pour tous, pas pour la seule personne.
  if (!service)
    return {
      service: null,
      readOnly: true,
      readOnlyReason: "no_common_service",
    };
  if (!declared.includes(service))
    return { service, readOnly: true, readOnlyReason: "service_retired" };
  if (!actorId) return { service, readOnly: true };
  const [actor] = await tx
    .select({ groups: users.groups })
    .from(channelMemberships)
    .innerJoin(users, eq(users.id, channelMemberships.userId))
    .where(
      and(
        eq(channelMemberships.channelId, channelId),
        eq(channelMemberships.userId, actorId),
      ),
    )
    .for("share");
  return actor?.groups.includes(service)
    ? { service, readOnly: false }
    : { service, readOnly: true, readOnlyReason: "left_service" };
}

/**
 * Fige l'affectation des anciens groupes au démarrage, avant qu'une personne puisse changer de service.
 * Les groupes déjà traités sortent de la sélection, même si plusieurs réplicas démarrent ensemble.
 */
export async function initializeGroupServices(
  database: Pick<Database, "select" | "transaction">,
  declared: readonly string[],
) {
  if (!declared.length) return;
  for (;;) {
    const groups = await database
      .select({ id: channels.id })
      .from(channels)
      .innerJoin(channelAgents, eq(channelAgents.channelId, channels.id))
      .where(and(isNull(channels.service), isNull(channels.deletedAt)))
      .groupBy(channels.id)
      .having(gt(count(), 1))
      .orderBy(channels.id)
      .limit(100);
    if (!groups.length) return;
    await database.transaction(async (tx) => {
      for (const { id } of groups)
        await groupServiceScope(tx, declared, id, null);
    });
  }
}

export async function requireWritableGroup(
  tx: Transaction,
  declared: readonly string[],
  channelId: string,
  actorId: string,
) {
  const scope = await groupServiceScope(tx, declared, channelId, actorId);
  if (scope.readOnly)
    throw new GroupRefusedError(personError("group.read_only"));
  return scope.service;
}
