// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#909, septième lot) : les mots de passe suivent la règle de #549
 * (`server/src/trace-obligatoire.ts`).
 *
 * LE CLASSEMENT. Une demande de connexion, enregistrer un identifiant et donner un accord ouvrent :
 * leur ligne s'écrit sur leur transaction, ou rien n'a lieu. Supprimer un identifiant, retirer ou
 * suspendre un accord, annuler une demande sont des gestes d'arrêt, faits même registre en panne,
 * leur ligne manquée comptée (`notRecorded`). Une connexion faite, un code demandé, un échec sur
 * l'ordinateur sont des constats de ce que le site a déjà fait : leur ligne au mieux.
 *
 * LE REGISTRE EN PANNE. Un déclencheur posé pour ce fichier sur `audit_events` refuse toute ligne de
 * la personne `PANNE`, les seules lignes `password.saved` et `password.grant_added` de `PARTIELLE`,
 * la seule `password.grant_added` d'`ACCORD`, et la seule `password.grant_suspended` de `SUSPENSION`.
 * Pour `TEMOIN`, il vérifie que la ligne d'un changement voit le changement qu'elle nomme : elle
 * s'écrit après lui. Qu'elle soit sur la même transaction, c'est le refus de `PANNE` qui le prouve :
 * il défait le changement. Il est retiré à la fin.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { personSeat } from "../src/computer/computer-key";
import { encryptSecret } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import { auditEvents } from "../src/db/schema";
import {
  savedLoginGrants,
  savedLogins,
  signInRequests,
} from "../src/db/schema/passwords";
import {
  createPasswordRoutes,
  createSignInRoutes,
} from "../src/passwords/routes";
import { createSignInService, savedLoginPlace } from "../src/passwords/service";
import { createPasswordStore } from "../src/passwords/store";
import type { SignInRequestRecord } from "../src/passwords/types";
import { TraceRefuseeError } from "../src/trace-obligatoire";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { removePeople, seedPeople } from "./support/people";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const auditStore = createAuditStore(database);
const store = createPasswordStore(database);
const suffixe = randomUUID().replaceAll("-", "").slice(0, 12);
/** La personne dont le registre refuse toute ligne. */
const PANNE = `test909g-panne-${suffixe}`;
/** Le registre ne refuse que l'identifiant enregistré et l'accord. */
const PARTIELLE = `test909g-partielle-${suffixe}`;
/** Le registre ne refuse que l'accord. */
const ACCORD = `test909g-accord-${suffixe}`;
/** Le registre ne refuse que la suspension d'un accord. */
const SUSPENSION = `test909g-suspension-${suffixe}`;
/** La personne dont les lignes doivent voir le changement qu'elles nomment. */
const TEMOIN = `test909g-temoin-${suffixe}`;
const PERSONNES = [PANNE, PARTIELLE, ACCORD, SUSPENSION, TEMOIN];
const FONCTION = `test909g_mdp_${suffixe}`;
const CLE = Buffer.alloc(32, 7).toString("base64");
const BOT = `test909g-bot-${suffixe}`;
const SITE = "https://portail.exemple.fr";
/** Un site dont l'ordinateur dit que l'identifiant n'a pas pris. */
const SITE_QUI_REFUSE = "https://refus.exemple.fr";
const EMPREINTE = "empreinte-909g";
const MOT_DE_PASSE = "mot-de-passe-de-test-909g";

const tapes: string[] = [];
const reprises: SignInRequestRecord[] = [];
const empreinte = { valeur: EMPREINTE };

const service = createSignInService({
  store,
  encryptionKey: CLE,
  auditStore,
  gateway: {
    seatFor: async (botId, personId) => personSeat(personId, botId),
    signIn: async (_seat, input) => {
      tapes.push(input.origin);
      return {
        submitted: true,
        passwordFieldVisible: input.origin === SITE_QUI_REFUSE,
        codeRequested: false,
        url: `${input.origin}/accueil`,
      };
    },
    signInCode: async () => {
      throw new Error("pas de code dans cet essai");
    },
    requestHelp: async () => {
      throw new Error("pas de prise en main dans cet essai");
    },
  },
  onResolved: async (request) => void reprises.push(request),
  grants: {
    enabled: async () => true,
    checkBot: async () => ({
      ok: true,
      botName: "Collègue d'essai",
      fingerprint: empreinte.valeur,
    }),
  },
});

beforeAll(async () => {
  await seedPeople(database, PERSONNES);
  await database.execute(
    sql.raw(`
      create function public.${FONCTION}() returns trigger language plpgsql as $f$
      begin
        if new.actor_user_id = '${PANNE}' then
          raise exception 'registre en panne (test #909)';
        end if;
        if new.actor_user_id = '${PARTIELLE}'
           and new.event_type in ('password.saved', 'password.grant_added') then
          raise exception 'registre en panne pour les mots de passe (test #909)';
        end if;
        if new.actor_user_id = '${ACCORD}' and new.event_type = 'password.grant_added' then
          raise exception 'registre en panne pour les accords (test #909)';
        end if;
        if new.actor_user_id = '${SUSPENSION}'
           and new.event_type = 'password.grant_suspended' then
          raise exception 'registre en panne pour les suspensions (test #909)';
        end if;
        if new.actor_user_id = '${TEMOIN}' and new.event_type = 'computer.sign_in_requested'
           and not exists (select 1 from public.sign_in_requests
                           where id = new.payload->>'request') then
          raise exception 'trace écrite hors de la transaction de la demande (test #909)';
        end if;
        if new.actor_user_id = '${TEMOIN}' and new.event_type = 'password.saved'
           and not exists (select 1 from public.saved_logins where id = new.target_id) then
          raise exception 'trace écrite hors de la transaction de l''identifiant (test #909)';
        end if;
        if new.actor_user_id = '${TEMOIN}' and new.event_type = 'password.grant_added'
           and not exists (select 1 from public.saved_login_grants
                           where id = new.target_id and suspended_at is null) then
          raise exception 'trace écrite hors de la transaction de l''accord (test #909)';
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
  await removePeople(database, PERSONNES);
  await database.$client.end({ timeout: 5 });
});

function as(qui: string): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (context, next) => {
    context.set("actor", {
      id: qui,
      email: `${qui}@example.invalid`,
    } as never);
    await next();
  };
}

/** Les routes du formulaire et de la page Mots de passe, connectées sous `qui`. */
function appFor(qui: string) {
  const app = new Hono()
    .route(
      "/api/sign-in-requests",
      createSignInRoutes(service, as(qui), async () => true),
    )
    .route("/api/passwords", createPasswordRoutes(service, as(qui)));
  return (path: string, method = "GET", body?: unknown) =>
    app.request(`http://escouade.test${path}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

/** Ce que le serveur écrit à son journal pendant `geste`. */
async function journal<T>(
  geste: () => T | Promise<T>,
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
  expect(corps.code).toBe("audit.write_failed");
  expect(corps.error).toContain("audit trail couldn't record it");
}

const demandes = (qui: string) =>
  database
    .select({ id: signInRequests.id, status: signInRequests.status })
    .from(signInRequests)
    .where(eq(signInRequests.ownerUserId, qui));

const identifiants = (qui: string) =>
  database
    .select({ id: savedLogins.id })
    .from(savedLogins)
    .where(eq(savedLogins.ownerUserId, qui));

const accords = (qui: string) =>
  database
    .select({
      id: savedLoginGrants.id,
      suspendedAt: savedLoginGrants.suspendedAt,
      attemptUntil: savedLoginGrants.attemptUntil,
    })
    .from(savedLoginGrants)
    .where(eq(savedLoginGrants.ownerUserId, qui));

async function lignes(eventType: string, qui: string) {
  return database
    .select({ targetId: auditEvents.targetId })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, eventType),
        eq(auditEvents.actorUserId, qui),
      ),
    );
}

/** Une demande posée sans passer par le service, pour un geste d'une personne au registre en panne. */
async function demandeSansLigne(qui: string, site = SITE) {
  return store.createRequest({
    id: randomUUID(),
    ownerUserId: qui,
    botId: BOT,
    origin: site,
    reason: null,
    threadId: null,
    toolCallId: null,
    continuation: null,
    expiresAt: new Date(Date.now() + 10 * 60_000),
  });
}

/** Un identifiant et son accord, posés sans ligne. */
async function identifiantEtAccord(qui: string) {
  const username = `agent-${randomUUID().slice(0, 6)}@exemple.fr`;
  const login = await store.saveLogin({
    ownerUserId: qui,
    origin: SITE,
    username,
    encryptedPassword: await encryptSecret(
      CLE,
      MOT_DE_PASSE,
      savedLoginPlace(qui, SITE, username),
    ),
  });
  const { grant } = await store.confirmGrant({
    ownerUserId: qui,
    loginId: login.id,
    botId: BOT,
    botFingerprint: EMPREINTE,
  });
  return { login, grant };
}

/** Un tour sans navigateur qui demande la connexion : le seul chemin où l'accord sert. */
const demandeSansNavigateur = (qui: string) =>
  service.request({
    ownerUserId: qui,
    botId: BOT,
    site: SITE,
    actor: {
      id: qui,
      userId: qui,
      initiator: { kind: "routine" as const, id: "routine-909g" },
    },
    unattended: true,
    conversation: {
      messages: [{ id: "u1", role: "user", content: "Relève le tableau." }],
      initiator: { kind: "routine", id: "routine-909g" },
    },
  });

describe("les changements, écrits avec leur trace", () => {
  test("demander une connexion, registre en panne : 503, et aucune demande", async () => {
    await refuse(
      await appFor(PANNE)("/api/sign-in-requests", "POST", {
        botId: BOT,
        site: SITE,
      }),
    );
    expect(await demandes(PANNE)).toEqual([]);
  });

  test("demander une connexion, registre en marche : la ligne voit la demande", async () => {
    const reponse = await appFor(TEMOIN)("/api/sign-in-requests", "POST", {
      botId: BOT,
      site: SITE,
    });
    expect(reponse.status).toBe(201);
    const { id } = (await reponse.json()) as { id: string };
    expect((await demandes(TEMOIN)).map((row) => row.id)).toContain(id);
    expect(await lignes("computer.sign_in_requested", TEMOIN)).toContainEqual({
      targetId: BOT,
    });
  });

  test("par l'accord, registre en panne : rien n'est tapé, et la réservation est rendue", async () => {
    const { grant } = await identifiantEtAccord(PANNE);
    tapes.length = 0;
    await expect(demandeSansNavigateur(PANNE)).rejects.toBeInstanceOf(
      TraceRefuseeError,
    );
    expect(tapes).toEqual([]);
    expect(await demandes(PANNE)).toEqual([]);
    const [apres] = (await accords(PANNE)).filter((row) => row.id === grant.id);
    expect(apres?.attemptUntil).toBeNull();
  });

  test("enregistrer l'identifiant, registre en panne : connecté, 503, rien n'est enregistré, et le tour reprend", async () => {
    const demande = await demandeSansLigne(PARTIELLE);
    reprises.length = 0;
    const reponse = await appFor(PARTIELLE)(
      `/api/sign-in-requests/${demande.id}/submit`,
      "POST",
      { username: "agent@exemple.fr", password: MOT_DE_PASSE, save: true },
    );
    expect(reponse.status).toBe(503);
    const { error } = (await reponse.json()) as { error: string };
    expect(error).toContain("You are signed in");
    expect(error).toContain("audit trail couldn't record it");
    expect(await identifiants(PARTIELLE)).toEqual([]);
    const [apres] = (await demandes(PARTIELLE)).filter(
      (row) => row.id === demande.id,
    );
    expect(apres?.status).toBe("signed_in");
    expect(reprises.map((request) => request.id)).toEqual([demande.id]);
  });

  test("donner l'accord, registre en panne : connecté, l'identifiant enregistré, l'accord non, et le tour reprend", async () => {
    const demande = await demandeSansLigne(ACCORD);
    reprises.length = 0;
    const reponse = await appFor(ACCORD)(
      `/api/sign-in-requests/${demande.id}/submit`,
      "POST",
      {
        username: "agent@exemple.fr",
        password: MOT_DE_PASSE,
        save: true,
        grant: true,
      },
    );
    expect(reponse.status).toBe(503);
    const { error } = (await reponse.json()) as { error: string };
    expect(error).toContain("wasn't allowed to sign in without asking");
    expect(await identifiants(ACCORD)).toHaveLength(1);
    expect(await accords(ACCORD)).toEqual([]);
    expect(reprises.map((request) => request.id)).toEqual([demande.id]);
  });

  test("enregistrer l'identifiant et donner l'accord, registre en marche : les lignes voient ce qu'elles nomment", async () => {
    const demande = await demandeSansLigne(TEMOIN);
    const reponse = await appFor(TEMOIN)(
      `/api/sign-in-requests/${demande.id}/submit`,
      "POST",
      {
        username: "temoin@exemple.fr",
        password: MOT_DE_PASSE,
        save: true,
        grant: true,
      },
    );
    expect(reponse.status).toBe(200);
    const [identifiant] = await identifiants(TEMOIN);
    const [accord] = await accords(TEMOIN);
    expect(await lignes("password.saved", TEMOIN)).toEqual([
      { targetId: identifiant?.id ?? "" },
    ]);
    expect(await lignes("password.grant_added", TEMOIN)).toEqual([
      { targetId: accord?.id ?? "" },
    ]);
  });
});

describe("les gestes d'arrêt, faits registre en panne", () => {
  test("retirer un accord : retiré, 200, et la ligne manquée comptée", async () => {
    const { grant } = await identifiantEtAccord(PANNE);
    const { resultat, lignes: journalDuServeur } = await journal(() =>
      appFor(PANNE)(`/api/passwords/grants/${grant.id}`, "DELETE"),
    );
    expect(resultat.status).toBe(200);
    expect(await resultat.json()).toEqual({ deleted: true, notRecorded: 1 });
    expect((await accords(PANNE)).filter((row) => row.id === grant.id)).toEqual(
      [],
    );
    expect(journalDuServeur).toContain("password-audit-write-failed");
    expect(journalDuServeur).not.toContain("insert into");
  });

  test("supprimer un identifiant et son accord : supprimés, et les deux lignes manquées comptées", async () => {
    const { login } = await identifiantEtAccord(PANNE);
    const { resultat } = await journal(() =>
      appFor(PANNE)(`/api/passwords/${login.id}`, "DELETE"),
    );
    expect(resultat.status).toBe(200);
    expect(await resultat.json()).toEqual({ deleted: true, notRecorded: 2 });
    expect(
      (await identifiants(PANNE)).filter((row) => row.id === login.id),
    ).toEqual([]);
  });

  test("annuler une demande : annulée, le tour reprend, et la ligne manquée comptée", async () => {
    const demande = await demandeSansLigne(PANNE);
    reprises.length = 0;
    const { resultat } = await journal(() =>
      appFor(PANNE)(`/api/sign-in-requests/${demande.id}/cancel`, "POST"),
    );
    expect(resultat.status).toBe(200);
    expect(await resultat.json()).toMatchObject({
      status: "cancelled",
      notRecorded: 1,
    });
    expect(reprises.map((request) => request.id)).toEqual([demande.id]);
  });

  test("suspendre un accord : suspendu, et la demande s'ouvre quand même", async () => {
    const { grant } = await identifiantEtAccord(SUSPENSION);
    // Le collègue IA a changé depuis l'accord : il est suspendu, le formulaire s'ouvre.
    empreinte.valeur = "empreinte-changee";
    try {
      const { resultat: demande, lignes: journalDuServeur } = await journal(
        () => demandeSansNavigateur(SUSPENSION),
      );
      expect(demande.status).toBe("pending");
      expect(journalDuServeur).toContain("password-audit-write-failed");
    } finally {
      empreinte.valeur = EMPREINTE;
    }
    const [apres] = (await accords(SUSPENSION)).filter(
      (row) => row.id === grant.id,
    );
    expect(apres?.suspendedAt).not.toBeNull();
  });
});

describe("les constats de ce que le site a fait, au mieux", () => {
  test("une connexion faite, registre en panne : connectée, 200, et le tour reprend", async () => {
    const demande = await demandeSansLigne(PANNE);
    reprises.length = 0;
    const { resultat, lignes: journalDuServeur } = await journal(() =>
      appFor(PANNE)(`/api/sign-in-requests/${demande.id}/submit`, "POST", {
        password: MOT_DE_PASSE,
      }),
    );
    expect(resultat.status).toBe(200);
    expect(await resultat.json()).toMatchObject({ status: "signed_in" });
    expect(reprises.map((request) => request.id)).toEqual([demande.id]);
    expect(journalDuServeur).toContain("password-audit-write-failed");
  });

  test("un identifiant que le site ne prend pas, registre en panne : le refus reste un refus (409)", async () => {
    const demande = await demandeSansLigne(PANNE, SITE_QUI_REFUSE);
    const { resultat } = await journal(() =>
      appFor(PANNE)(`/api/sign-in-requests/${demande.id}/submit`, "POST", {
        password: MOT_DE_PASSE,
      }),
    );
    expect(resultat.status).toBe(409);
    const [apres] = (await demandes(PANNE)).filter(
      (row) => row.id === demande.id,
    );
    expect(apres?.status).toBe("pending");
  });
});
