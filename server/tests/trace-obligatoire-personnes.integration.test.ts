// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#909, deuxième lot) : le rôle et l'accès d'une personne, ses comptes reliés et les
 * fournisseurs d'identité suivent la règle de #549 (`server/src/trace-obligatoire.ts`).
 *
 * LE REGISTRE EN PANNE. Un déclencheur posé pour ce fichier sur `audit_events` refuse toute ligne
 * dont l'auteur est l'administratrice `PANNE`, tirée au hasard, que l'auteur soit la colonne
 * `actor_user_id` ou le champ `actor` de la ligne (le retrait des comptes reliés d'une personne
 * retirée le met là) : les autres suites, et les autres personnes, écrivent comme avant. Il vérifie
 * aussi, pour l'administratrice `TEMOIN`, que la ligne d'un changement voit le changement qu'elle
 * nomme (le rôle posé, l'accès rendu) : elle s'écrit après lui. Qu'elle soit sur la même
 * transaction, c'est le refus de `PANNE` qui le prouve : il défait le changement. Il est retiré à
 * la fin.
 *
 * Pour chaque changement (nommer une personne administratrice, lui retirer ce rôle, lui rendre
 * l'accès) : 503 `audit.write_failed`, et rien n'a changé dans la base. Pour chaque geste d'arrêt
 * (retirer une personne avec ses comptes reliés, retirer un fournisseur d'identité, délier son propre
 * compte) : le geste est fait, la réponse le dit, et la ligne manquée part au journal du serveur,
 * sans la requête ; le retrait d'une personne compte ses lignes manquées (`notRecorded`).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { createApp } from "../src/app";
import { createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { createIdentityProviderStore } from "../src/auth/identity-provider-store";
import { setRole } from "../src/auth/roles";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import {
  auditEvents,
  identityLinks,
  revokedAccess,
  sessions,
  ssoProviders,
  userRoles,
} from "../src/db/schema";
import {
  retireIdentityLinks,
  retireOwnedAccounts,
} from "../src/identity/retire";
import { identityRoutes } from "../src/identity/routes";
import { createIdentityStore } from "../src/identity/store";
import { createPeopleStore } from "../src/people/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";
import { removePeople, seedPeople } from "./support/people";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const auditStore = createAuditStore(database);
const suffixe = randomUUID().replaceAll("-", "").slice(0, 12);
/** L'administratrice dont le registre refuse toute ligne. */
const PANNE = `test909b-panne-${suffixe}`;
/** L'administratrice dont les lignes doivent voir le changement qu'elles nomment. */
const TEMOIN = `test909b-temoin-${suffixe}`;
/** Les personnes dont on change le rôle ou l'accès. */
const MEMBRE = `test909b-membre-${suffixe}`;
const ADJOINTE = `test909b-adjointe-${suffixe}`;
const PARTANTE = `test909b-partante-${suffixe}`;
/** Une personne dont un Recorder ne finit pas : son retrait échoue en partie. */
const ENREGISTREUSE = `test909b-enregistreuse-${suffixe}`;
const FONCTION = `test909b_registre_${suffixe}`;
const FOURNISSEUR = `test909b-fournisseur-${suffixe}`;
const LIEN_DE_LA_PARTANTE = `test909b-lien-partante-${suffixe}`;
const LIEN_DE_L_ENREGISTREUSE = `test909b-lien-enregistreuse-${suffixe}`;
const LIEN_DE_PANNE = `test909b-lien-panne-${suffixe}`;
const CODE = "audit.write_failed";
const PERSONNES = [PANNE, TEMOIN, MEMBRE, ADJOINTE, PARTANTE, ENREGISTREUSE];

const courriel = (id: string) => `${id}@example.invalid`;

beforeAll(async () => {
  await seedPeople(database, PERSONNES);
  for (const id of [PANNE, TEMOIN, ADJOINTE])
    await setRole(database, id, "admin");
  for (const id of [MEMBRE, PARTANTE, ENREGISTREUSE])
    await setRole(database, id, "user");
  await database.execute(
    sql.raw(`
      create function public.${FONCTION}() returns trigger language plpgsql as $f$
      begin
        if new.actor_user_id = '${PANNE}' or new.payload->>'actor' = '${PANNE}' then
          raise exception 'registre en panne (test #909)';
        end if;
        if new.actor_user_id = '${TEMOIN}' and new.event_type = 'person.role_changed'
           and not exists (select 1 from public.user_roles
                           where user_id = new.target_id
                             and role::text = new.payload->>'to') then
          raise exception 'trace écrite hors de la transaction du rôle (test #909)';
        end if;
        if new.actor_user_id = '${TEMOIN}' and new.event_type = 'person.access_restored'
           and exists (select 1 from public.revoked_access r
                       join public.users u on r.email = lower(u.email)
                       where u.id = new.target_id) then
          raise exception 'trace écrite hors de la transaction de l''accès rendu (test #909)';
        end if;
        return new;
      end $f$;
      create trigger ${FONCTION} before insert on public.audit_events
        for each row execute function public.${FONCTION}();
    `),
  );
});

afterAll(async () => {
  await database.execute(
    sql.raw(`
      drop trigger if exists ${FONCTION} on public.audit_events;
      drop function if exists public.${FONCTION}();
    `),
  );
  await database
    .delete(revokedAccess)
    .where(
      sql`${revokedAccess.email} in (${sql.join(PERSONNES.map(courriel), sql`, `)})`,
    );
  await database
    .delete(identityLinks)
    .where(sql`${identityLinks.userId} in (${sql.join(PERSONNES, sql`, `)})`);
  await database
    .delete(ssoProviders)
    .where(eq(ssoProviders.providerId, FOURNISSEUR));
  await removePeople(database, PERSONNES);
  await database.$client.end({ timeout: 5 });
});

/**
 * Le magasin des personnes tel que index.ts le construit, avec ce qu'un retrait retire : aucun
 * connecteur ici, et les comptes reliés de la personne, par le même `retireIdentityLinks`.
 */
const magasinDesPersonnes = (
  recorders?: () => Promise<{ notRecorded?: number }>,
) =>
  createPeopleStore(database, [], (userId, by) =>
    retireOwnedAccounts({
      plugins: async () => ({ retired: 0 }),
      identities: () =>
        retireIdentityLinks(
          database,
          { revoke: async () => new Date() },
          (executor) => createAuditStore(executor),
          userId,
          by,
        ),
      ...(recorders ? { recorders } : {}),
    }),
  );
const peopleStore = magasinDesPersonnes();

/** L'app d'OpenBot, connectée sous `qui` par un faux témoin de session. */
function appFor(qui: string, personnes = peopleStore) {
  const args = new Array(createApp.length) as unknown as Parameters<
    typeof createApp
  >;
  args[0] = loadConfig(testEnvironment());
  args[1] = {
    handler: () => new Response(null, { status: 204 }),
    api: {
      getSession: async () => ({
        user: { id: qui, email: courriel(qui), name: qui },
      }),
    },
  } as never;
  args[2] = { rolesForUser: async () => ["admin" as const] };
  args[12] = auditStore;
  args[17] = personnes;
  args[18] = createIdentityProviderStore(database);
  const app = createApp(...args);
  return async (
    path: string,
    method: string,
    body?: unknown,
  ): Promise<Response> =>
    app.request(`http://escouade.test${path}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

/** Les routes des comptes reliés d'une personne, connectée sous `qui`. */
function liensFor(qui: string) {
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", {
      id: qui,
      email: courriel(qui),
      name: qui,
      role: "admin",
    } as never);
    await next();
  };
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/api/identity",
    identityRoutes(
      requireUser,
      createIdentityStore(database, { revoke: async () => new Date() }),
      auditStore,
    ),
  );
  return async (path: string, method: string): Promise<Response> =>
    app.request(`http://escouade.test/api/identity${path}`, { method });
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

async function estAdministratrice(id: string): Promise<boolean> {
  const rows = await database
    .select({ role: userRoles.role })
    .from(userRoles)
    .where(and(eq(userRoles.userId, id), eq(userRoles.role, "admin")));
  return rows.length > 0;
}

async function estRetiree(id: string): Promise<boolean> {
  const rows = await database
    .select({ email: revokedAccess.email })
    .from(revokedAccess)
    .where(eq(revokedAccess.email, courriel(id)));
  return rows.length > 0;
}

async function lignes(eventType: string, targetId: string) {
  return database
    .select({ actorUserId: auditEvents.actorUserId })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, eventType),
        eq(auditEvents.targetId, targetId),
      ),
    );
}

const lienSlack = (id: string, userId: string) => ({
  id,
  provider: "slack",
  realm: `T${suffixe}`,
  subject: `U-${id}`,
  userId,
  verifiedBy: "challenge" as const,
});

describe("le rôle d'une personne, registre en panne", () => {
  test("la nommer administratrice est un changement : 503, et elle ne l'est pas", async () => {
    const reponse = await appFor(PANNE)(
      `/api/admin/people/${MEMBRE}/role`,
      "POST",
      { role: "admin" },
    );
    await refuse(reponse);
    expect(await estAdministratrice(MEMBRE)).toBe(false);
  });

  /*
   * Les permissions se règlent par rôle : une permission fermée au seul rôle administrateur
   * s'ouvre à la personne qui redevient membre. Retirer ce rôle peut donc ouvrir, et reste un
   * changement (revue de la PR 1645).
   */
  test("lui retirer le rôle d'administrateur est un changement aussi : 503, et elle le reste", async () => {
    const reponse = await appFor(PANNE)(
      `/api/admin/people/${ADJOINTE}/role`,
      "POST",
      { role: "user" },
    );
    await refuse(reponse);
    expect(await estAdministratrice(ADJOINTE)).toBe(true);
  });

  test("registre en marche, la ligne du rôle voit le rôle qu'elle nomme", async () => {
    const reponse = await appFor(TEMOIN)(
      `/api/admin/people/${MEMBRE}/role`,
      "POST",
      { role: "admin" },
    );
    expect(reponse.status).toBe(200);
    expect(await estAdministratrice(MEMBRE)).toBe(true);
    expect(await lignes("person.role_changed", MEMBRE)).toEqual([
      { actorUserId: TEMOIN },
    ]);
    // Rendue telle qu'elle était, pour les cas suivants.
    await setRole(database, MEMBRE, "user");
  });
});

describe("l'accès d'une personne, registre en panne", () => {
  test("la retirer est un geste d'arrêt : faite jusqu'au bout, ses comptes reliés compris, les lignes manquées au journal", async () => {
    await database.insert(sessions).values({
      id: `${PARTANTE}-session`,
      userId: PARTANTE,
      token: randomUUID(),
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    await database
      .insert(identityLinks)
      .values(lienSlack(LIEN_DE_LA_PARTANTE, PARTANTE));

    const { resultat, lignes: journalise } = await journal(() =>
      appFor(PANNE)(`/api/admin/people/${PARTANTE}/access`, "POST", {
        revoked: true,
      }),
    );
    expect(resultat.status).toBe(200);
    const corps = (await resultat.json()) as {
      person: { revoked: boolean };
      notRecorded?: number;
    };
    expect(corps.person.revoked).toBe(true);
    // Les deux lignes manquées, la sienne et celle de son compte relié, dites à l'administrateur.
    expect(corps.notRecorded).toBe(2);
    expect(await estRetiree(PARTANTE)).toBe(true);
    expect(
      await database
        .select({ id: sessions.id })
        .from(sessions)
        .where(eq(sessions.userId, PARTANTE)),
    ).toEqual([]);
    // Le retrait est allé au bout : son compte Slack relié ne la trouve plus active.
    const [lien] = await database
      .select({ status: identityLinks.status })
      .from(identityLinks)
      .where(eq(identityLinks.id, LIEN_DE_LA_PARTANTE));
    expect(lien?.status).toBe("needs_reconnect");
    expect(journalise).toContain("admin-audit-write-failed");
    expect(journalise).toContain("person.access_revoked");
    expect(journalise).toContain("identity-audit-write-failed");
    expect(journalise).toContain("identity.link_retired");
    expect(journalise).not.toContain("insert into");
  });

  /*
   * Revue de la PR 1645 : quand une autre partie du retrait échoue (ici ses Recorders, que la base
   * refuse de finir ; depuis le troisième lot, un registre en panne ne les retient plus), la réponse
   * dit l'échec et compte quand même les lignes manquées, la sienne et celle de son compte relié
   * (#522, #559).
   */
  test("la retirer quand ses Recorders ne finissent pas : 500, et les lignes manquées comptées quand même", async () => {
    await database
      .insert(identityLinks)
      .values(lienSlack(LIEN_DE_L_ENREGISTREUSE, ENREGISTREUSE));
    const personnes = magasinDesPersonnes(async () => {
      throw new Error("the Recorder connections could not be ended");
    });
    const { resultat } = await journal(() =>
      appFor(PANNE, personnes)(
        `/api/admin/people/${ENREGISTREUSE}/access`,
        "POST",
        { revoked: true },
      ),
    );
    expect(resultat.status).toBe(500);
    expect(await resultat.json()).toMatchObject({
      code: "people.retire_failed",
      notRecorded: 2,
    });
    expect(await estRetiree(ENREGISTREUSE)).toBe(true);
    const [lien] = await database
      .select({ status: identityLinks.status })
      .from(identityLinks)
      .where(eq(identityLinks.id, LIEN_DE_L_ENREGISTREUSE));
    expect(lien?.status).toBe("needs_reconnect");
  });

  test("lui rendre l'accès est un changement : 503, et elle reste retirée", async () => {
    expect(await estRetiree(PARTANTE)).toBe(true);
    const reponse = await appFor(PANNE)(
      `/api/admin/people/${PARTANTE}/access`,
      "POST",
      { revoked: false },
    );
    await refuse(reponse);
    expect(await estRetiree(PARTANTE)).toBe(true);
  });

  test("registre en marche, la ligne de l'accès rendu voit l'accès rendu", async () => {
    const reponse = await appFor(TEMOIN)(
      `/api/admin/people/${PARTANTE}/access`,
      "POST",
      { revoked: false },
    );
    expect(reponse.status).toBe(200);
    expect(await estRetiree(PARTANTE)).toBe(false);
    expect(await lignes("person.access_restored", PARTANTE)).toEqual([
      { actorUserId: TEMOIN },
    ]);
  });
});

describe("un fournisseur d'identité, registre en panne", () => {
  test("le retirer est un geste d'arrêt : retiré, et la ligne manquée au journal", async () => {
    await database.insert(ssoProviders).values({
      id: FOURNISSEUR,
      issuer: "https://idp.test909b.invalid",
      providerId: FOURNISSEUR,
      domain: `${FOURNISSEUR}.invalid`,
    });
    const { resultat, lignes: journalise } = await journal(() =>
      appFor(PANNE)(`/api/admin/identity-providers/${FOURNISSEUR}`, "DELETE"),
    );
    expect(resultat.status).toBe(200);
    expect(await resultat.json()).toEqual({
      removed: true,
      linkedAccountsKept: 0,
    });
    expect(
      await database
        .select({ id: ssoProviders.id })
        .from(ssoProviders)
        .where(eq(ssoProviders.providerId, FOURNISSEUR)),
    ).toEqual([]);
    expect(journalise).toContain("admin-audit-write-failed");
    expect(journalise).toContain("identity_provider.removed");
    expect(journalise).not.toContain("insert into");
  });
});

describe("un compte relié, registre en panne", () => {
  test("le délier est un geste d'arrêt : délié, et la ligne manquée au journal", async () => {
    await database
      .insert(identityLinks)
      .values(lienSlack(LIEN_DE_PANNE, PANNE));
    const { resultat, lignes: journalise } = await journal(() =>
      liensFor(PANNE)(`/links/${LIEN_DE_PANNE}`, "DELETE"),
    );
    expect(resultat.status).toBe(204);
    expect(
      await database
        .select({ id: identityLinks.id })
        .from(identityLinks)
        .where(eq(identityLinks.id, LIEN_DE_PANNE)),
    ).toEqual([]);
    expect(journalise).toContain("identity-audit-write-failed");
    expect(journalise).toContain("identity.unlinked");
    expect(journalise).not.toContain("insert into");
  });
});
