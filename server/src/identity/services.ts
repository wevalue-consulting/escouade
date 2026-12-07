// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { eq, sql } from "drizzle-orm";
import { createAuditStore, recordAuditEvent } from "../audit";
import type { Database } from "../db/client";
import { users } from "../db/schema";
import { declaredMembership } from "./service-declaration";

export function createServiceDirectory(
  database: Database,
  declared: string[],
  scim: boolean,
) {
  return {
    declared,
    scim,
    async servicesOf(userId: string) {
      const [person] = await database
        .select({ groups: users.groups })
        .from(users)
        .where(eq(users.id, userId));
      return person ? declaredMembership(declared, person.groups) : [];
    },
    async emptyServices() {
      const present = await database
        .selectDistinct({ name: sql<string>`unnest(${users.groups})` })
        .from(users);
      const names = new Set(present.map((row) => row.name));
      return declared.filter((name) => !names.has(name));
    },
    async setByAdmin(userId: string, actorId: string, selection: unknown) {
      if (scim || userId === actorId || declared.length === 0)
        return "interdit" as const;
      if (
        !Array.isArray(selection) ||
        !selection.every(
          (name) => typeof name === "string" && declared.includes(name),
        )
      )
        return "invalide" as const;
      const after = declaredMembership(declared, selection);
      return database.transaction(async (tx) => {
        const [person] = await tx
          .select({ groups: users.groups })
          .from(users)
          .where(eq(users.id, userId))
          .for("update");
        if (!person) return "absent" as const;
        const before = declaredMembership(declared, person.groups);
        if (
          before.length === after.length &&
          before.every((name, i) => after[i] === name)
        )
          return "ok" as const;
        const groups = [
          ...person.groups.filter((name) => !declared.includes(name)),
          ...after,
        ];
        await tx.update(users).set({ groups }).where(eq(users.id, userId));
        await recordAuditEvent(createAuditStore(tx as unknown as Database), {
          eventType: "person.services_changed",
          targetType: "person",
          targetId: userId,
          actorUserId: actorId,
          payload: { via: "administrateur", avant: before, apres: after },
        });
        return "ok" as const;
      });
    },
  };
}

export type ServiceDirectory = ReturnType<typeof createServiceDirectory>;
