// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#909, troisième lot) : les Recorders suivent la règle de #549
 * (`server/src/trace-obligatoire.ts`).
 *
 * LE REGISTRE EN PANNE. Un déclencheur posé pour ce fichier sur `audit_events` refuse toute ligne
 * qui nomme l'une des personnes « en panne », tirées au hasard : comme auteur (`actor_user_id`, le
 * champ `actor`), ou comme titulaire d'un Recorder arrivé au bout de sa durée (le champ `owner` de
 * `recorder.revoked`, ligne écrite au nom de l'instance). Les autres suites, et les autres
 * personnes, écrivent comme avant. Pour `REMPLACEE`, il ne refuse que ses lignes
 * `recorder.revoked` : la connexion nouvelle s'inscrit, celle qu'elle remplace non. Il vérifie aussi,
 * pour `TEMOIN`, que la ligne `recorder.connected` voit la connexion qu'elle nomme : elle s'écrit
 * après elle. Qu'elle soit sur la même transaction, c'est le refus des personnes en panne qui le
 * prouve : il défait la connexion. Il est retiré à la fin.
 *
 * Les connexions des personnes en panne sont faites par un magasin sans registre, comme si elles
 * dataient d'avant la panne. Puis, à travers les vraies routes et le câblage d'index.ts
 * (`auditFor: createAuditStore`) :
 * - **changement** : connecter un Recorder (`recorder.connected`), avec la connexion qu'il remplace
 *   (la même copie qui se connecte de nouveau, `recorder.revoked`, raison `replaced`) : 503
 *   `audit.write_failed`, et rien n'a changé, le code de connexion compris ;
 * - **geste d'arrêt** : couper l'accès d'un Recorder (le déconnecter depuis les Réglages, le Recorder
 *   qui se déconnecte lui-même, la fin de la connexion de la personne à OpenBot, le balayage des
 *   connexions arrivées au bout, le retrait de la personne, l'authentification unique rendue
 *   obligatoire) : le geste est fait, la réponse le dit, et la ligne manquée part au journal du
 *   serveur (`recorder-audit-write-failed`), sans la requête ; le retrait d'une personne la compte
 *   dans `notRecorded`.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { RECORDER_EXTENSION_ID } from "@openbot/shared/recorder-extension";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import {
  type EnterpriseControls,
  installEnterpriseControls,
} from "../src/admin/controls";
import { createEnterpriseAdminRoutes } from "../src/admin/routes";
import { createApp } from "../src/app";
import { createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import {
  auditEvents,
  enterpriseSettings,
  revokedAccess,
  sessions,
  ssoProviders,
} from "../src/db/schema";
import {
  recorderConnectCodes,
  recorderConnections,
} from "../src/db/schema/recorder";
import { retireOwnedAccounts } from "../src/identity/retire";
import { createPeopleStore } from "../src/people/store";
import { createRecorderConnectionStore } from "../src/recorder/connections";
import { createRecorderExtension } from "../src/recorder/wiring";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { SESSION_LIFETIME_MS, testEnvironment } from "./support/environment";
import { removePeople, seedPeople } from "./support/people";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const auditStore = createAuditStore(database);
const suffixe = randomUUID().replaceAll("-", "").slice(0, 12);
/** L'administratrice dont le registre refuse toute ligne. */
const ADMIN = `test909c-panne-admin-${suffixe}`;
/** Une personne qui tient des Recorders, et les déconnecte ou se déconnecte d'OpenBot. */
const TENANTE = `test909c-panne-tenante-${suffixe}`;
/** Une personne dont un Recorder arrive au bout de sa durée. */
const EXPIREE = `test909c-panne-expiree-${suffixe}`;
/** Une personne retirée par l'administratrice, qui tient un Recorder. */
const PARTANTE = `test909c-panne-partante-${suffixe}`;
/** Une personne sans authentification unique, qui tient un Recorder. */
const SANS_SSO = `test909c-panne-sans-sso-${suffixe}`;
/** Une personne qui connecte un Recorder. */
const CONNECTANTE = `test909c-panne-connectante-${suffixe}`;
/** Une personne dont seule la ligne de la connexion remplacée est refusée. */
const REMPLACEE = `test909c-remplacee-${suffixe}`;
/** Une personne dont la ligne de la connexion doit voir la connexion qu'elle nomme. */
const TEMOIN = `test909c-temoin-${suffixe}`;
const EN_PANNE = [ADMIN, TENANTE, EXPIREE, PARTANTE, SANS_SSO, CONNECTANTE];
const PERSONNES = [...EN_PANNE, REMPLACEE, TEMOIN];
const FONCTION = `test909c_registre_${suffixe}`;
const CODE = "audit.write_failed";
const ORIGINE = `chrome-extension://${RECORDER_EXTENSION_ID}`;
const SESSION = `test909c-session-${suffixe}`;
/** Un fournisseur d'identité : l'authentification unique ne s'exige pas sans. */
const FOURNISSEUR = `test909c-fournisseur-${suffixe}`;

const courriel = (id: string) => `${id}@example.invalid`;
const copie = (chiffre: string) => chiffre.repeat(32);
const enPanne = `array[${EN_PANNE.map((id) => `'${id}'`).join(", ")}]::text[]`;

const config = loadConfig(testEnvironment());
const roleRepository = {
  rolesForUser: async (id: string) =>
    id === ADMIN ? ["admin" as const] : ["user" as const],
};
/** Le câblage du Recorder tel qu'index.ts le fait : les lignes d'une connexion sur le vrai registre. */
const recorder = createRecorderExtension({
  config,
  database,
  organizationAuth: undefined,
  roleRepository,
  peopleStore: { isRevoked: async () => false },
  auditStore,
  sessionLifetimeMs: SESSION_LIFETIME_MS,
  auditFor: (executor) => createAuditStore(executor),
});
/** Des connexions faites sans registre : comme avant la panne. */
const sansRegistre = createRecorderConnectionStore(database);

/** Le magasin des personnes tel qu'index.ts le construit, avec ses Recorders retirés avec elle. */
const peopleStore = createPeopleStore(database, [], (userId) =>
  retireOwnedAccounts({
    plugins: async () => ({ retired: 0 }),
    identities: async () => ({ retired: 0 }),
    recorders: () => recorder.signOut(userId, "person_removed"),
  }),
);

let controls: EnterpriseControls;
let reglageAvant: (typeof enterpriseSettings.$inferSelect)[] = [];

beforeAll(async () => {
  await seedPeople(database, PERSONNES);
  reglageAvant = await database
    .select()
    .from(enterpriseSettings)
    .where(eq(enterpriseSettings.key, "sso_required"));
  await database.execute(
    sql.raw(`
      create function public.${FONCTION}() returns trigger language plpgsql as $f$
      begin
        if new.actor_user_id = any(${enPanne})
           or new.payload->>'actor' = any(${enPanne})
           or new.payload->>'owner' = any(${enPanne}) then
          raise exception 'registre en panne (test #909)';
        end if;
        if new.actor_user_id = '${REMPLACEE}' and new.event_type = 'recorder.revoked' then
          raise exception 'registre en panne (test #909)';
        end if;
        if new.actor_user_id = '${TEMOIN}' and new.event_type = 'recorder.connected'
           and not exists (select 1 from public.recorder_connections
                           where id = new.target_id and revoked_at is null) then
          raise exception 'trace écrite hors de la transaction de la connexion (test #909)';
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
    initialAdminEmails: [],
    // Comme index.ts les passe.
    recorders: {
      holders: () => recorder.connections.holders(),
      signOut: (userId, ending) => recorder.signOut(userId, ending),
    },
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
  // Le réglage tel que ce fichier l'a trouvé.
  await database
    .delete(enterpriseSettings)
    .where(eq(enterpriseSettings.key, "sso_required"));
  for (const row of reglageAvant)
    await database.insert(enterpriseSettings).values(row);
  await database.delete(ssoProviders).where(eq(ssoProviders.id, FOURNISSEUR));
  await database
    .delete(revokedAccess)
    .where(inArray(revokedAccess.email, PERSONNES.map(courriel)));
  await removePeople(database, PERSONNES);
  await database.$client.end({ timeout: 5 });
});

/** L'app d'OpenBot, avec ses routes du Recorder, connectée sous `qui` par un faux témoin de session. */
function appFor(qui: string) {
  const args = new Array(createApp.length) as unknown as Parameters<
    typeof createApp
  >;
  args[0] = config;
  args[1] = {
    handler: () => new Response(null, { status: 204 }),
    api: {
      getSession: async () => ({
        user: { id: qui, email: courriel(qui), name: qui },
      }),
    },
  } as never;
  args[2] = roleRepository;
  args[12] = auditStore;
  args[17] = peopleStore;
  args[33] = { recorder };
  const app = createApp(...args);
  return async (
    path: string,
    init: { method?: string; json?: unknown; headers?: Record<string, string> },
  ): Promise<Response> =>
    app.request(`http://escouade.test${path}`, {
      method: init.method ?? "GET",
      headers: {
        ...(init.json === undefined
          ? {}
          : { "content-type": "application/json" }),
        ...init.headers,
      },
      ...(init.json === undefined ? {} : { body: JSON.stringify(init.json) }),
    });
}

/** Les routes de l'administration, comme app.ts les monte, sous l'administratrice en panne. */
function administration() {
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", {
      id: ADMIN,
      email: courriel(ADMIN),
      name: ADMIN,
      role: "admin",
    } as never);
    await next();
  };
  const app = new Hono<{ Variables: AppVariables }>();
  app.route("/api/admin/enterprise", createEnterpriseAdminRoutes(requireUser));
  return app;
}

/** Une connexion faite sans registre, comme le Recorder la fait. */
async function connecter(userId: string, installId: string) {
  const minted = await sansRegistre.mintCode(userId, "web");
  const made = await sansRegistre.exchange({
    code: minted!.code,
    label: "Chrome",
    extensionId: RECORDER_EXTENSION_ID,
    installId,
  });
  if (!made) throw new Error("la connexion n'a pas été faite");
  return made;
}

/** Le Recorder qui finit de se connecter, avec le code que la personne lui a donné. */
async function echanger(code: string, installId: string) {
  return appFor(TEMOIN)("/api/recorder/connections", {
    method: "POST",
    headers: { origin: ORIGINE },
    json: { code, label: "Chrome", installId },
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

/** Les connexions vivantes de cette personne : non révoquées. */
async function vivantes(userId: string) {
  const rows = await database
    .select({ id: recorderConnections.id })
    .from(recorderConnections)
    .where(
      and(
        eq(recorderConnections.userId, userId),
        isNull(recorderConnections.revokedAt),
      ),
    );
  return rows.map((row) => row.id).sort();
}

/** Le journal dit la ligne manquée de cette connexion, sans la requête. */
function ligneManquee(journalise: string, connectionId: string) {
  expect(journalise).toContain("recorder-audit-write-failed");
  expect(journalise).toContain("recorder.revoked");
  expect(journalise).toContain(connectionId);
  expect(journalise).not.toContain("insert into");
}

describe("connecter un Recorder, registre en panne : un changement", () => {
  test("la connexion n'est pas faite : 503, et le code de connexion sert encore", async () => {
    const minted = await recorder.connections.mintCode(CONNECTANTE, "web");
    const reponse = await echanger(minted!.code, copie("9"));
    await refuse(reponse);
    expect(await vivantes(CONNECTANTE)).toEqual([]);
    // Rien n'a changé, le code compris : le registre revenu, le même code connecte.
    expect(
      await database
        .select({ userId: recorderConnectCodes.userId })
        .from(recorderConnectCodes)
        .where(eq(recorderConnectCodes.userId, CONNECTANTE)),
    ).toEqual([{ userId: CONNECTANTE }]);
  });

  test("la même copie qui se connecte de nouveau, sans la ligne de la connexion qu'elle remplace : 503, et l'ancienne tient", async () => {
    const ancienne = await connecter(REMPLACEE, copie("8"));
    const minted = await recorder.connections.mintCode(REMPLACEE, "web");
    const reponse = await echanger(minted!.code, copie("8"));
    await refuse(reponse);
    expect(await vivantes(REMPLACEE)).toEqual([ancienne.connection.id]);
    expect((await recorder.connections.resolve(ancienne.token))?.userId).toBe(
      REMPLACEE,
    );
  });

  test("registre en marche, la ligne de la connexion voit la connexion qu'elle nomme", async () => {
    const minted = await recorder.connections.mintCode(TEMOIN, "web");
    const reponse = await echanger(minted!.code, copie("7"));
    expect(reponse.status).toBe(201);
    const made = (await reponse.json()) as { connection: { id: string } };
    expect(
      await database
        .select({ actorUserId: auditEvents.actorUserId })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.eventType, "recorder.connected"),
            eq(auditEvents.targetId, made.connection.id),
          ),
        ),
    ).toEqual([{ actorUserId: TEMOIN }]);
  });
});

describe("couper l'accès d'un Recorder, registre en panne : un geste d'arrêt", () => {
  test("le déconnecter depuis les Réglages : fait, 204, et la ligne manquée au journal", async () => {
    const made = await connecter(TENANTE, copie("1"));
    const { resultat, lignes } = await journal(() =>
      appFor(TENANTE)(`/api/recorder/connections/${made.connection.id}`, {
        method: "DELETE",
      }),
    );
    expect(resultat.status).toBe(204);
    expect(await recorder.connections.resolve(made.token)).toBeNull();
    expect(await vivantes(TENANTE)).toEqual([]);
    ligneManquee(lignes, made.connection.id);
  });

  test("le Recorder qui se déconnecte lui-même : fait, 204, et la ligne manquée au journal", async () => {
    const made = await connecter(TENANTE, copie("2"));
    const { resultat, lignes } = await journal(() =>
      appFor(TENANTE)("/api/recorder/connections/current", {
        method: "DELETE",
        headers: { authorization: `Bearer ${made.token}` },
      }),
    );
    expect(resultat.status).toBe(204);
    expect(await recorder.connections.resolve(made.token)).toBeNull();
    ligneManquee(lignes, made.connection.id);
  });

  test("la fin de sa connexion à OpenBot : tous ses Recorders finissent, et leurs lignes manquées sont comptées", async () => {
    const chrome = await connecter(TENANTE, copie("3"));
    const edge = await connecter(TENANTE, copie("4"));
    // Un code demandé avant, et pas encore servi.
    await sansRegistre.mintCode(TENANTE, "web");
    const { resultat, lignes } = await journal(() =>
      recorder.signOut(TENANTE, "/sign-out"),
    );
    expect(resultat).toEqual({ notRecorded: 2 });
    expect(await vivantes(TENANTE)).toEqual([]);
    expect(
      await database
        .select({ userId: recorderConnectCodes.userId })
        .from(recorderConnectCodes)
        .where(eq(recorderConnectCodes.userId, TENANTE)),
    ).toEqual([]);
    ligneManquee(lignes, chrome.connection.id);
    ligneManquee(lignes, edge.connection.id);
    expect(lignes).not.toContain("recorder-sign-out-failed");
  });

  test("le balayage des connexions arrivées au bout : finies, et la ligne manquée au journal", async () => {
    const made = await connecter(EXPIREE, copie("5"));
    const HEURE = 60 * 60_000;
    // Deux heures plus tard, pour une connexion qui dure une heure sans servir.
    const balai = createRecorderConnectionStore(database, {
      now: () => new Date(Date.now() + 2 * HEURE),
      lifetime: { kind: "idle", ms: HEURE },
      auditFor: (executor) => createAuditStore(executor),
    });
    const { resultat, lignes } = await journal(() => balai.expire());
    expect(resultat).toBeGreaterThanOrEqual(1);
    expect(await vivantes(EXPIREE)).toEqual([]);
    ligneManquee(lignes, made.connection.id);
  });

  test("retirer une personne qui tient un Recorder : faite jusqu'au bout, 200, et ses lignes manquées comptées", async () => {
    const made = await connecter(PARTANTE, copie("6"));
    const { resultat, lignes } = await journal(() =>
      appFor(ADMIN)(`/api/admin/people/${PARTANTE}/access`, {
        method: "POST",
        json: { revoked: true },
      }),
    );
    expect(resultat.status).toBe(200);
    const corps = (await resultat.json()) as {
      person: { revoked: boolean };
      notRecorded?: number;
    };
    expect(corps.person.revoked).toBe(true);
    // La sienne (`person.access_revoked`) et celle de son Recorder, dites à l'administratrice.
    expect(corps.notRecorded).toBe(2);
    expect(await vivantes(PARTANTE)).toEqual([]);
    ligneManquee(lignes, made.connection.id);
  });

  test("rendre l'authentification unique obligatoire : les Recorders finissent avec les sessions, 200", async () => {
    const made = await connecter(SANS_SSO, copie("a"));
    await database.insert(ssoProviders).values({
      id: FOURNISSEUR,
      issuer: "https://idp.test909c.invalid",
      providerId: FOURNISSEUR,
      domain: `${FOURNISSEUR}.invalid`,
    });
    await database.insert(sessions).values({
      id: SESSION,
      userId: SANS_SSO,
      token: randomUUID(),
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const { resultat, lignes } = await journal(async () =>
      administration().request("/api/admin/enterprise/settings/ssoRequired", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: true }),
      }),
    );
    expect(resultat.status).toBe(200);
    expect(await vivantes(SANS_SSO)).toEqual([]);
    expect(
      await database
        .select({ id: sessions.id })
        .from(sessions)
        .where(eq(sessions.id, SESSION)),
    ).toEqual([]);
    ligneManquee(lignes, made.connection.id);
  });
});
