// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#909) : les réglages d'administration écrivent leur trace dans la transaction qui les
 * enregistre (`server/src/trace-obligatoire.ts`), comme les changements de #549.
 *
 * LE REGISTRE EN PANNE. Un déclencheur posé pour ce fichier sur `audit_events` refuse toute ligne
 * dont l'auteur est l'administratrice `PANNE`, tirée au hasard : les autres suites, et les autres
 * personnes, écrivent comme avant. Il vérifie aussi, pour l'administratrice `TEMOIN`, que la ligne
 * `capability.changed` voit l'interrupteur qu'elle nomme : elle s'écrit après lui, pas avant. Qu'elle
 * soit sur la même transaction, c'est le refus de `PANNE` qui le prouve : il défait l'interrupteur.
 * Il est retiré à la fin.
 *
 * Pour chaque changement (ouvrir une permission, retirer l'interrupteur d'un rôle, un lot qui ouvre,
 * un réglage, une politique réseau posée ou retirée, rendre l'authentification unique facultative) :
 * 503 `audit.write_failed`, et rien n'a changé dans la base. Pour chaque geste d'arrêt (fermer une
 * permission, retirer l'accord d'un groupe, un lot qui ne fait que fermer, rendre l'authentification
 * unique obligatoire, avec la fin des sessions ouvertes autrement) : le geste est fait, la réponse
 * le dit, et la ligne manquée part au journal du serveur.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { createCapabilityChangeRoutes } from "../src/admin/capability-translate";
import {
  type EnterpriseControls,
  installEnterpriseControls,
} from "../src/admin/controls";
import { createEnterpriseAdminRoutes } from "../src/admin/routes";
import { createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import {
  auditEvents,
  capabilitySettings,
  enterpriseSettings,
  networkPolicies,
  sessions,
  ssoProviders,
} from "../src/db/schema";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { removePeople, seedPeople } from "./support/people";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const auditStore = createAuditStore(database);
const suffixe = randomUUID().replaceAll("-", "").slice(0, 12);
/** L'administratrice dont le registre refuse toute ligne. */
const PANNE = `test909-panne-${suffixe}`;
/** L'administratrice dont la ligne `capability.changed` doit voir l'interrupteur avant sa validation. */
const TEMOIN = `test909-temoin-${suffixe}`;
const FONCTION = `test909_registre_${suffixe}`;
/** Un groupe à ce fichier : ses interrupteurs et sa politique réseau ne couvrent personne d'autre. */
const GROUPE = `test909-groupe-${suffixe}`;
const CODE = "audit.write_failed";

const panne = { id: PANNE, email: `${PANNE}@example.invalid`, role: "admin" };
const temoin = {
  id: TEMOIN,
  email: `${TEMOIN}@example.invalid`,
  role: "admin",
};

/**
 * Les deux lignes que ce fichier touche hors de son groupe, rendues telles qu'il les a trouvées : un
 * interrupteur du rôle « membre » et le réglage des ordinateurs inactifs.
 */
const ROLE = { scopeKind: "role" as const, scopeId: "user" };
let interrupteurAvant:
  | { capability: string; allowed: boolean; updatedBy: string | null }[]
  | undefined;
let reglageAvant: (typeof enterpriseSettings.$inferSelect)[] = [];
/** Rendre l'authentification unique obligatoire demande un fournisseur : celui de ce fichier. */
const FOURNISSEUR = `test909-fournisseur-${suffixe}`;
/** Une session ouverte sans authentification unique, que l'obligation doit finir. */
const SESSION = randomUUID();

let controls: EnterpriseControls;

beforeAll(async () => {
  await seedPeople(database, [PANNE, TEMOIN]);
  // Le groupe de ce fichier existe pour un lot de permissions, qui ne nomme qu'un groupe connu.
  await database.execute(
    sql`update users set groups = array[${GROUPE}]::text[] where id = ${PANNE}`,
  );
  interrupteurAvant = await database
    .select({
      capability: capabilitySettings.capability,
      allowed: capabilitySettings.allowed,
      updatedBy: capabilitySettings.updatedBy,
    })
    .from(capabilitySettings)
    .where(
      and(
        eq(capabilitySettings.scopeKind, ROLE.scopeKind),
        eq(capabilitySettings.scopeId, ROLE.scopeId),
      ),
    );
  reglageAvant = await database
    .select()
    .from(enterpriseSettings)
    .where(
      inArray(enterpriseSettings.key, [
        "inactive_computer_days",
        "sso_required",
      ]),
    );
  await database.execute(
    sql.raw(`
      create function public.${FONCTION}() returns trigger language plpgsql as $f$
      begin
        if new.actor_user_id = '${PANNE}' then
          raise exception 'registre en panne (test #909)';
        end if;
        if new.actor_user_id = '${TEMOIN}' and new.event_type = 'capability.changed'
           and not exists (select 1 from public.capability_settings
                           where scope_id = '${GROUPE}' and capability = new.target_id
                             and updated_by = '${temoin.email}') then
          raise exception 'trace écrite hors de la transaction du changement (test #909)';
        end if;
        return new;
      end $f$;
      create trigger ${FONCTION} before insert on public.audit_events
        for each row execute function public.${FONCTION}();
    `),
  );
  controls = await installEnterpriseControls({
    database,
    databaseUrl: testDatabaseUrl(),
    auditStore,
  });
});

afterAll(async () => {
  await controls?.stop();
  await database.execute(
    sql.raw(`
      drop trigger if exists ${FONCTION} on public.audit_events;
      drop function if exists public.${FONCTION}();
    `),
  );
  await database
    .delete(capabilitySettings)
    .where(eq(capabilitySettings.scopeId, GROUPE));
  await database
    .delete(networkPolicies)
    .where(eq(networkPolicies.scopeId, GROUPE));
  // Le rôle « membre » et le réglage, tels que ce fichier les a trouvés.
  await database
    .delete(capabilitySettings)
    .where(
      and(
        eq(capabilitySettings.scopeKind, ROLE.scopeKind),
        eq(capabilitySettings.scopeId, ROLE.scopeId),
      ),
    );
  for (const row of interrupteurAvant ?? [])
    await database.insert(capabilitySettings).values({ ...ROLE, ...row });
  await database
    .delete(enterpriseSettings)
    .where(
      inArray(enterpriseSettings.key, [
        "inactive_computer_days",
        "sso_required",
      ]),
    );
  for (const row of reglageAvant)
    await database.insert(enterpriseSettings).values(row);
  await database.delete(ssoProviders).where(eq(ssoProviders.id, FOURNISSEUR));
  await database.delete(sessions).where(eq(sessions.id, SESSION));
  await removePeople(database, [PANNE, TEMOIN]);
  await database.$client.end({ timeout: 5 });
});

function appFor(actor: typeof panne) {
  const app = new Hono<{ Variables: AppVariables }>();
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", actor as never);
    await next();
  };
  app.route(
    "/api/admin/enterprise/capabilities",
    createCapabilityChangeRoutes({ requireUser }),
  );
  app.route("/api/admin/enterprise", createEnterpriseAdminRoutes(requireUser));
  return async (
    path: string,
    method: string,
    body?: unknown,
  ): Promise<Response> =>
    app.request(`http://escouade.test/api/admin/enterprise${path}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

/** Ce que le serveur écrit à son journal pendant `geste`. */
async function journal<T>(
  geste: () => Promise<T>,
): Promise<{ resultat: T; lignes: string }> {
  const lignes: string[] = [];
  const avant = console.error;
  console.error = (...args: unknown[]) => {
    lignes.push(args.map(String).join(" "));
  };
  try {
    return { resultat: await geste(), lignes: lignes.join("\n") };
  } finally {
    console.error = avant;
  }
}

async function refuse(reponse: Response) {
  expect(reponse.status).toBe(503);
  const corps = (await reponse.json()) as { code?: string; error?: string };
  expect(corps.code).toBe(CODE);
  expect(corps.error).toContain("audit trail couldn't record it");
}

async function interrupteur(
  scope: { scopeKind: "organization" | "role" | "group"; scopeId: string },
  capability: string,
): Promise<boolean | undefined> {
  const [row] = await database
    .select({ allowed: capabilitySettings.allowed })
    .from(capabilitySettings)
    .where(
      and(
        eq(capabilitySettings.scopeKind, scope.scopeKind),
        eq(capabilitySettings.scopeId, scope.scopeId),
        eq(capabilitySettings.capability, capability),
      ),
    );
  return row?.allowed;
}

const groupe = { scopeKind: "group" as const, scopeId: GROUPE };

describe("une permission, registre en panne", () => {
  test("l'ouvrir est un changement : 503, et l'interrupteur n'est pas posé", async () => {
    const reponse = await appFor(panne)("/capabilities", "PUT", {
      ...groupe,
      capability: "teamBots",
      allowed: true,
    });
    await refuse(reponse);
    expect(await interrupteur(groupe, "teamBots")).toBeUndefined();
  });

  test("la fermer est un geste d'arrêt : faite, et la ligne manquée au journal", async () => {
    const { resultat, lignes } = await journal(() =>
      appFor(panne)("/capabilities", "PUT", {
        ...groupe,
        capability: "slackTeams",
        allowed: false,
      }),
    );
    expect(resultat.status).toBe(200);
    expect(await interrupteur(groupe, "slackTeams")).toBe(false);
    expect(lignes).toContain("admin-audit-write-failed");
    expect(lignes).toContain("capability.changed");
    expect(lignes).not.toContain("insert into");
  });

  test("retirer l'accord d'un groupe est un geste d'arrêt : fait, et la ligne manquée au journal", async () => {
    // Posé par la témoin, registre en marche ; sa ligne voit l'interrupteur qu'elle nomme.
    const pose = await appFor(temoin)("/capabilities", "PUT", {
      ...groupe,
      capability: "cloudBrowser",
      allowed: true,
    });
    expect(pose.status).toBe(200);
    const [ligne] = await database
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.actorUserId, TEMOIN),
          eq(auditEvents.eventType, "capability.changed"),
          eq(auditEvents.targetId, "cloudBrowser"),
        ),
      );
    expect(ligne?.payload).toMatchObject({ scopeId: GROUPE, allowed: true });

    // Un groupe ne fait qu'élargir : retirer son interrupteur ne peut que fermer.
    const { resultat, lignes } = await journal(() =>
      appFor(panne)("/capabilities", "PUT", {
        ...groupe,
        capability: "cloudBrowser",
        allowed: null,
      }),
    );
    expect(resultat.status).toBe(200);
    expect(await interrupteur(groupe, "cloudBrowser")).toBeUndefined();
    expect(lignes).toContain("admin-audit-write-failed");
    expect(lignes).not.toContain("insert into");
  });

  test("retirer l'interrupteur d'un rôle est un changement : 503, et il reste", async () => {
    // Posé à la main : le niveau du dessous (l'organisation, ou le défaut) pourrait l'ouvrir.
    await database
      .insert(capabilitySettings)
      .values({ ...ROLE, capability: "cloudNetwork", allowed: false })
      .onConflictDoUpdate({
        target: [
          capabilitySettings.scopeKind,
          capabilitySettings.scopeId,
          capabilitySettings.capability,
        ],
        set: { allowed: false },
      });

    const reponse = await appFor(panne)("/capabilities", "PUT", {
      ...ROLE,
      capability: "cloudNetwork",
      allowed: null,
    });
    await refuse(reponse);
    expect(await interrupteur(ROLE, "cloudNetwork")).toBe(false);
  });

  test("un lot qui ouvre est refusé entier : rien n'est enregistré, pas même ce qui fermait", async () => {
    const reponse = await appFor(panne)("/capabilities/batch", "POST", {
      changes: [
        { ...ROLE, capability: "proactive", allowed: false },
        { ...ROLE, capability: "teamBots", allowed: true },
      ],
    });
    await refuse(reponse);
    expect(await interrupteur(ROLE, "proactive")).toBe(
      interrupteurAvant?.find((row) => row.capability === "proactive")?.allowed,
    );
    expect(await interrupteur(ROLE, "teamBots")).toBe(
      interrupteurAvant?.find((row) => row.capability === "teamBots")?.allowed,
    );
  });

  test("un lot qui ne fait que fermer est un geste d'arrêt : fait, la ligne manquée au journal", async () => {
    // L'accord d'un groupe, posé à la main : le lot le retire, ce qui ne peut que fermer.
    await database
      .insert(capabilitySettings)
      .values({ ...groupe, capability: "passwordManager", allowed: true });
    const { resultat, lignes } = await journal(() =>
      appFor(panne)("/capabilities/batch", "POST", {
        changes: [
          { ...ROLE, capability: "proactive", allowed: false },
          { ...groupe, capability: "passwordManager", allowed: null },
        ],
      }),
    );
    expect(resultat.status).toBe(200);
    expect(await interrupteur(ROLE, "proactive")).toBe(false);
    expect(await interrupteur(groupe, "passwordManager")).toBeUndefined();
    expect(lignes).toContain("admin-audit-write-failed");
    expect(lignes).not.toContain("insert into");
  });
});

describe("un réglage, registre en panne", () => {
  test("le changer est refusé : 503, et le réglage reste ce qu'il était", async () => {
    const avant = (await controls.store.settings()).inactiveComputerDays;
    const reponse = await appFor(panne)(
      "/settings/inactiveComputerDays",
      "PUT",
      { value: avant === 41 ? 42 : 41 },
    );
    await refuse(reponse);
    expect((await controls.store.settings()).inactiveComputerDays).toBe(avant);
  });
});

describe("une politique réseau, registre en panne", () => {
  test("la poser est refusé : 503, et rien n'est posé", async () => {
    const reponse = await appFor(panne)("/network", "PUT", {
      ...groupe,
      mode: "allow_all",
      rules: [],
    });
    await refuse(reponse);
    const poses = await database
      .select()
      .from(networkPolicies)
      .where(eq(networkPolicies.scopeId, GROUPE));
    expect(poses).toEqual([]);
  });

  test("la retirer est refusé : 503, et elle reste", async () => {
    const pose = await appFor(temoin)("/network", "PUT", {
      ...groupe,
      mode: "allowlist_only",
      rules: [],
    });
    expect(pose.status).toBe(200);

    const reponse = await appFor(panne)(
      `/network/group?group=${encodeURIComponent(GROUPE)}`,
      "DELETE",
    );
    await refuse(reponse);
    const restees = await database
      .select({ mode: networkPolicies.mode })
      .from(networkPolicies)
      .where(eq(networkPolicies.scopeId, GROUPE));
    expect(restees).toEqual([{ mode: "allowlist_only" }]);
  });
});

/*
 * En dernier : l'obligation finit toutes les sessions ouvertes sans authentification unique. Le
 * réglage est rendu tel que ce fichier l'a trouvé, et son fournisseur retiré.
 */
describe("l'authentification unique, registre en panne", () => {
  test("la rendre obligatoire est un geste d'arrêt : faite, les sessions finies, les lignes manquées au journal", async () => {
    await database.insert(ssoProviders).values({
      id: FOURNISSEUR,
      issuer: "https://idp.test909.invalid",
      providerId: FOURNISSEUR,
      domain: `${FOURNISSEUR}.invalid`,
    });
    await database.insert(sessions).values({
      id: SESSION,
      userId: TEMOIN,
      token: randomUUID(),
      expiresAt: new Date(Date.now() + 86_400_000),
    });

    const { resultat, lignes } = await journal(() =>
      appFor(panne)("/settings/ssoRequired", "PUT", { value: true }),
    );

    expect(resultat.status).toBe(200);
    expect((await controls.store.settings()).ssoRequired).toBe(true);
    const restees = await database
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.id, SESSION));
    expect(restees).toEqual([]);
    expect(lignes).toContain("admin-audit-write-failed");
    expect(lignes).toContain("enterprise.setting_changed");
    expect(lignes).toContain("auth.sessions_revoked");
    expect(lignes).not.toContain("insert into");
  });

  test("la rendre facultative est un changement : 503, et elle reste obligatoire", async () => {
    // Obligatoire avant, posée à la main : ce cas ne dépend pas du précédent.
    await controls.store.setSetting("ssoRequired", true, temoin.email);
    const reponse = await appFor(panne)("/settings/ssoRequired", "PUT", {
      value: false,
    });
    await refuse(reponse);
    expect((await controls.store.settings()).ssoRequired).toBe(true);
  });
});
