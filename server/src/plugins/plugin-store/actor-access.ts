// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { and, eq, exists, inArray, isNull, sql } from "drizzle-orm";
import { DEV_ACTOR } from "../../auth/dev-actor";
import type { Database } from "../../db/client";
import { revokedAccess, userRoles, users } from "../../db/schema";

/**
 * #1196. Une seule lecture, y compris si le rôle est conservé après le retrait.
 * L'identité est celle de la personne du tour, jamais le compte du fournisseur.
 * Seul l'administrateur local peut ne pas avoir de ligne dans user_roles.
 */
export function connectorActorAccess(database: Database, singleUser: boolean) {
  return async (actorId: string): Promise<boolean> => {
    if (!actorId || (singleUser && actorId !== DEV_ACTOR.id)) return false;
    const [active] = await database
      .select({ id: users.id })
      .from(users)
      .leftJoin(
        revokedAccess,
        eq(revokedAccess.email, sql`lower(${users.email})`),
      )
      .where(
        and(
          eq(users.id, actorId),
          isNull(revokedAccess.email),
          singleUser
            ? undefined
            : exists(
                database
                  .select({ role: userRoles.role })
                  .from(userRoles)
                  .where(
                    and(
                      eq(userRoles.userId, users.id),
                      inArray(userRoles.role, ["user", "admin"]),
                    ),
                  ),
              ),
        ),
      )
      .limit(1);
    return !!active;
  };
}
