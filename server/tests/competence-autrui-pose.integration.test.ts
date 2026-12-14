// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { createAuditStore } from "../src/audit";
import type { ActionPolicy } from "../src/computer/policy";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  pluginGrants,
  skills,
  users,
} from "../src/db/schema";
import { createPluginRoutes } from "../src/plugins/routes";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Escouade (#631) : sur une instance à services, l'administrateur ne pose pas sur un collègue IA la
 * compétence qu'une autre personne a écrite.
 *
 * Il n'en lit pas les consignes (`consignesRetenues`, `plugin-store/skills.ts`). Posée sur un
 * collègue IA qu'il lance, elle les lui rendrait par le tour. La pose est donc refusée, comme celle
 * d'une compétence apprise (`enablementRefusal`, `plugins/route-groups/grants.ts`) ; le retrait
 * reste permis. Sans services, rien ne change. Chemins réels : la route des applications et le
 * magasin, sur la base.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const policy: ActionPolicy = { mode: "enforce", deny: [], allow: ["true"] };

function magasin(services: string[]) {
  return createPluginStore({
    brokerProvider: "composio",
    database,
    auditStore: createAuditStore(database),
    credentials: createCredentialStore(database),
    encryptionKey: "x".repeat(44),
    policy: () => policy,
    ...(services.length ? { declaredSourceServices: services } : {}),
  });
}
const avecServices = magasin(["Finances", "Ressources humaines"]);
const sansServices = magasin([]);

const suite = randomUUID().slice(0, 8);
const autrice = `pose-autrice-${suite}`;
const admin = `pose-admin-${suite}`;
/** Le collègue IA privé de l'autrice, et un collègue IA public de l'instance. */
const sien = `pose-sien-${suite}`;
const commun = `pose-commun-${suite}`;
const SIENNE = `pose-sienne-${suite}`;
const DE_L_INSTANCE = `pose-instance-${suite}`;
const CONSIGNES = `Consignes de l'autrice ${suite}.`;

beforeAll(async () => {
  for (const id of [autrice, admin]) {
    await database
      .insert(users)
      .values({ id, email: `${id}@example.test`, name: id })
      .onConflictDoNothing();
  }
  for (const [id, owner, visibility] of [
    [sien, autrice, "private"],
    [commun, null, "public"],
  ] as const) {
    await database
      .insert(agents)
      .values({ id, name: id, type: "remote_ag_ui", configuration: {} })
      .onConflictDoNothing();
    await database
      .insert(agentProfiles)
      .values({
        agentId: id,
        ownerUserId: owner,
        title: id,
        roleDescription: "Pour un essai.",
        avatarSeed: id,
        visibility,
      })
      .onConflictDoNothing();
  }
});

afterAll(async () => {
  await database
    .delete(skills)
    .where(inArray(skills.slug, [SIENNE, DE_L_INSTANCE]));
  await database.delete(agents).where(inArray(agents.id, [sien, commun]));
  await database.delete(users).where(inArray(users.id, [autrice, admin]));
  await database.$client.end({ timeout: 5 });
});

function routes(
  store: ReturnType<typeof createPluginStore>,
  actor: { id: string; role: "admin" | "user" },
) {
  return createPluginRoutes(
    store as never,
    async (context, next) => {
      context.set("actor", {
        ...actor,
        email: `${actor.id}@example.test`,
      } as never);
      await next();
    },
    async () => true,
  );
}
type Routes = ReturnType<typeof routes>;

const poser = (app: Routes, ref: string, agentId: string) =>
  app.request("/grants", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "skill", ref, agentId }),
  });
const retirer = (app: Routes, ref: string, agentId: string) =>
  app.request(`/grants?kind=skill&ref=${ref}&agentId=${agentId}`, {
    method: "DELETE",
  });
/** Les poses de cette compétence, en base. */
const posees = async (ref: string) =>
  (
    await database
      .select({ agentId: pluginGrants.agentId })
      .from(pluginGrants)
      .where(and(eq(pluginGrants.kind, "skill"), eq(pluginGrants.ref, ref)))
  )
    .map((row) => row.agentId)
    .sort();

describe("#631 : la compétence d'une autre personne, posée par l'administrateur", () => {
  test("sur une instance à services, la pose est refusée sur tout collègue IA ; le retrait passe", async () => {
    const asAutrice = routes(avecServices, { id: autrice, role: "user" });
    const asAdmin = routes(avecServices, { id: admin, role: "admin" });
    const ecrite = await asAutrice.request("/skills", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: SIENNE,
        title: "Entretiens",
        instructions: CONSIGNES,
      }),
    });
    expect(ecrite.status).toBe(200);
    // L'autrice la pose sur le sien.
    expect((await poser(asAutrice, SIENNE, sien)).status).toBe(200);

    for (const agentId of [commun, sien]) {
      const refusee = await poser(asAdmin, SIENNE, agentId);
      expect(refusee.status).toBe(403);
      expect(await refusee.json()).toEqual({
        error:
          "Another person wrote this skill. Only that person can offer it on a Bot.",
        code: "skill.withheld_grant",
        params: {},
      });
    }
    expect(await posees(SIENNE)).toEqual([sien]);
    // Le collègue IA public ne la tient pas : son tour ne rendrait pas les consignes.
    const tenue = await asAdmin.request(`/for/${commun}`);
    expect(await tenue.text()).not.toContain(SIENNE);

    // Retirer reste permis à l'administrateur.
    expect((await retirer(asAdmin, SIENNE, sien)).status).toBe(200);
    expect(await posees(SIENNE)).toEqual([]);
  });

  test("une compétence de l'instance, et sans services la même pose : rien ne change", async () => {
    const adminAvec = routes(avecServices, { id: admin, role: "admin" });
    const adminSans = routes(sansServices, { id: admin, role: "admin" });

    // Une compétence qu'aucune personne n'a écrite : rien n'est retenu, l'administrateur la pose.
    await avecServices.installSkill({
      slug: DE_L_INSTANCE,
      title: "Accueil",
      summary: "Répondre aux questions d'accueil.",
      instructions: "Consigne commune.",
      ownerUserId: null,
      by: admin,
    });
    expect((await poser(adminAvec, DE_L_INSTANCE, commun)).status).toBe(200);
    expect(await posees(DE_L_INSTANCE)).toEqual([commun]);

    // Sans services, l'administrateur pose la compétence de l'autrice, comme avant.
    expect((await poser(adminSans, SIENNE, commun)).status).toBe(200);
    expect(await posees(SIENNE)).toEqual([commun]);
    expect((await retirer(adminSans, SIENNE, commun)).status).toBe(200);
  });
});
