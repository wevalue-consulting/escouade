// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#909, cinquième lot) : les clés d'accès du coffre et les consignes d'une personne suivent
 * la règle de #549 (`server/src/trace-obligatoire.ts`).
 *
 * LE REGISTRE EN PANNE. Un déclencheur posé pour ce fichier sur `audit_events` refuse toute ligne
 * dont l'auteur est la personne `PANNE`, tirée au hasard, et les seules lignes `credential.created`
 * et `credential.rotated` de la personne `PARTIELLE` : les autres suites, et les autres personnes,
 * écrivent comme avant. Il vérifie aussi, pour la personne `TEMOIN`, que la ligne d'un changement
 * voit le changement qu'elle nomme (la clé posée, la clé remplacée et sa remplaçante, les consignes
 * enregistrées ou effacées) : elle s'écrit après lui. Qu'elle soit sur la même transaction, c'est
 * le refus de `PANNE` qui le prouve : il défait le changement. Il est retiré à la fin.
 *
 * Pour chaque changement (poser une clé, la remplacer, enregistrer ou effacer ses consignes) : 503
 * `audit.write_failed`, et rien n'a changé dans la base. Une rotation que le coffre refuse reste un
 * refus (404, 409) quand sa ligne `credential.rotation_refused` ne s'écrit pas : la ligne manquée part
 * au journal du serveur, sans la requête.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { createApp } from "../src/app";
import { createAuditStore } from "../src/audit";
import { loadConfig } from "../src/config";
import {
  type CredentialKind,
  createCredentialAdminService,
  createCredentialStore,
} from "../src/credentials";
import { createDatabase } from "../src/db/client";
import { auditEvents, credentials, userInstructions } from "../src/db/schema";
import {
  COFFRE_MESSAGERIE,
  poserAccesMessagerie,
} from "../src/plugins/messagerie-coffre";
import { TraceRefuseeError } from "../src/trace-obligatoire";
import { createUserInstructionsStore } from "../src/user-instructions";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";
import { removePeople, seedPeople } from "./support/people";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const auditStore = createAuditStore(database);
const cle = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const coffre = createCredentialStore(database);
const suffixe = randomUUID().replaceAll("-", "").slice(0, 12);
/** La personne dont le registre refuse toute ligne. */
const PANNE = `test909e-panne-${suffixe}`;
/** La personne dont le registre ne refuse que la pose et le remplacement d'une clé. */
const PARTIELLE = `test909e-partielle-${suffixe}`;
/** La personne dont les lignes doivent voir le changement qu'elles nomment. */
const TEMOIN = `test909e-temoin-${suffixe}`;
const FONCTION = `test909e_registre_${suffixe}`;
const FOURNISSEUR = `test909e-${suffixe}`;
/** La personne dont l'accès à la messagerie est posé par le script. */
const MESSAGERIE = `test909e-messagerie-${suffixe}`;
const CODE = "audit.write_failed";
const PERSONNES = [PANNE, PARTIELLE, TEMOIN];

const courriel = (id: string) => `${id}@example.invalid`;

beforeAll(async () => {
  await seedPeople(database, PERSONNES);
  await database.execute(
    sql.raw(`
      create function public.${FONCTION}() returns trigger language plpgsql as $f$
      begin
        if new.actor_user_id = '${PANNE}' or new.payload->>'actor' = '${PANNE}' then
          raise exception 'registre en panne (test #909)';
        end if;
        if new.actor_user_id = '${PARTIELLE}'
           and new.event_type in ('credential.created', 'credential.rotated') then
          raise exception 'registre en panne pour les clés (test #909)';
        end if;
        if new.actor_user_id = '${TEMOIN}' and new.event_type = 'credential.created'
           and not exists (select 1 from public.credentials
                           where id::text = new.target_id and revoked_at is null) then
          raise exception 'trace écrite hors de la transaction de la clé (test #909)';
        end if;
        if new.actor_user_id = '${TEMOIN}' and new.event_type = 'credential.rotated'
           and not (exists (select 1 from public.credentials
                            where id::text = new.target_id and revoked_at is null)
                    and exists (select 1 from public.credentials
                                where id::text = new.payload->>'previousCredentialId'
                                  and revoked_at is not null)) then
          raise exception 'trace écrite hors de la transaction du remplacement (test #909)';
        end if;
        if new.actor_user_id = '${TEMOIN}' and new.event_type = 'configuration.changed'
           and new.target_type = 'user_instructions'
           and not (case new.payload->>'change'
                      when 'instructions_saved' then exists (
                        select 1 from public.user_instructions
                        where user_id = new.target_id
                          and length(instructions) = (new.payload->>'characters')::int)
                      else not exists (
                        select 1 from public.user_instructions where user_id = new.target_id)
                    end) then
          raise exception 'trace écrite hors de la transaction des consignes (test #909)';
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
    .delete(credentials)
    .where(
      or(
        eq(credentials.provider, FOURNISSEUR),
        and(
          eq(credentials.provider, COFFRE_MESSAGERIE.provider),
          eq(credentials.keyId, MESSAGERIE),
        ),
      ),
    );
  await removePeople(database, PERSONNES);
  await database.$client.end({ timeout: 5 });
});

/** L'app d'OpenBot, connectée sous `qui` par un faux témoin de session, avec le vrai coffre. */
function appFor(qui: string) {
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
  args[4] = createCredentialAdminService(cle, coffre, auditStore);
  args[12] = auditStore;
  args[24] = createUserInstructionsStore(database);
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

/** Une clé de connecteur, à poser par la route : `connector` n'attend aucune adresse de modèle. */
const uneCle = (keyId: string, plaintext = `secret-${randomUUID()}`) => ({
  kind: "connector" as CredentialKind,
  provider: FOURNISSEUR,
  keyId,
  metadata: { label: keyId },
  plaintext,
});

/** Les lignes du coffre pour cette clé, vivantes ou non. */
async function lignesDuCoffre(keyId: string) {
  return database
    .select({ id: credentials.id, revokedAt: credentials.revokedAt })
    .from(credentials)
    .where(
      and(eq(credentials.provider, FOURNISSEUR), eq(credentials.keyId, keyId)),
    );
}

async function vivante(keyId: string) {
  const [ligne] = await database
    .select({ id: credentials.id })
    .from(credentials)
    .where(
      and(
        eq(credentials.provider, FOURNISSEUR),
        eq(credentials.keyId, keyId),
        isNull(credentials.revokedAt),
      ),
    );
  return ligne?.id ?? null;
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

async function poser(qui: string, keyId: string) {
  return appFor(qui)("/api/admin/credentials", "POST", uneCle(keyId));
}

describe("poser une clé d'accès", () => {
  test("registre en panne, c'est un changement : 503, et le coffre n'a pas la clé", async () => {
    const keyId = `pose-panne-${suffixe}`;
    await refuse(await poser(PANNE, keyId));
    expect(await lignesDuCoffre(keyId)).toEqual([]);
  });

  test("registre en marche, la ligne voit la clé qu'elle nomme", async () => {
    const keyId = `pose-temoin-${suffixe}`;
    const reponse = await poser(TEMOIN, keyId);
    expect(reponse.status).toBe(201);
    const { credential } = (await reponse.json()) as {
      credential: { id: string };
    };
    expect(await vivante(keyId)).toBe(credential.id);
    expect(await lignes("credential.created", credential.id)).toEqual([
      { actorUserId: TEMOIN },
    ]);
  });

  /*
   * Une clé posée pour une clé qui en a déjà une la remplace (`createCredential`) : la page
   * Identifiants n'a pas d'autre moyen de remplacer une clé de modèle.
   */
  test("en remplacer une par la même route, registre en panne : 503, et l'ancienne reste seule vivante", async () => {
    const keyId = `remplace-panne-${suffixe}`;
    expect((await poser(TEMOIN, keyId)).status).toBe(201);
    const avant = await vivante(keyId);

    await refuse(await poser(PANNE, keyId));
    expect(await vivante(keyId)).toBe(avant);
    expect(await lignesDuCoffre(keyId)).toHaveLength(1);
  });
});

describe("remplacer une clé d'accès", () => {
  async function remplacer(qui: string, id: string, keyId: string) {
    return appFor(qui)(
      `/api/admin/credentials/${id}/rotate`,
      "POST",
      uneCle(keyId),
    );
  }

  test("registre en panne, c'est un changement : 503, l'ancienne reste vivante, aucune remplaçante", async () => {
    const keyId = `rotation-panne-${suffixe}`;
    expect((await poser(TEMOIN, keyId)).status).toBe(201);
    const avant = await vivante(keyId);
    if (!avant) throw new Error("la clé n'a pas été posée");

    await refuse(await remplacer(PANNE, avant, keyId));
    expect(await vivante(keyId)).toBe(avant);
    expect(await lignesDuCoffre(keyId)).toHaveLength(1);
  });

  test("registre en marche, la ligne voit la remplaçante vivante et l'ancienne révoquée", async () => {
    const keyId = `rotation-temoin-${suffixe}`;
    expect((await poser(TEMOIN, keyId)).status).toBe(201);
    const avant = await vivante(keyId);
    if (!avant) throw new Error("la clé n'a pas été posée");

    const reponse = await remplacer(TEMOIN, avant, keyId);
    expect(reponse.status).toBe(200);
    const { credential } = (await reponse.json()) as {
      credential: { id: string };
    };
    expect(await vivante(keyId)).toBe(credential.id);
    expect(await lignes("credential.rotated", credential.id)).toEqual([
      { actorUserId: TEMOIN },
    ]);
  });

  /*
   * La ligne du remplacement refusée par le registre n'est pas un refus du coffre : elle ne
   * s'inscrit pas comme `credential.rotation_refused`, qui dirait une rotation visant une mauvaise
   * clé.
   */
  test("un refus du registre n'est pas inscrit comme une rotation refusée par le coffre", async () => {
    const keyId = `rotation-partielle-${suffixe}`;
    expect((await poser(TEMOIN, keyId)).status).toBe(201);
    const avant = await vivante(keyId);
    if (!avant) throw new Error("la clé n'a pas été posée");

    await refuse(await remplacer(PARTIELLE, avant, keyId));
    expect(await vivante(keyId)).toBe(avant);
    expect(await lignes("credential.rotation_refused", avant)).toEqual([]);
  });

  test("une rotation que le coffre refuse reste un refus quand sa ligne ne s'écrit pas : 404, la ligne manquée au journal", async () => {
    const inconnue = randomUUID();
    const { resultat, lignes: journalise } = await journal(() =>
      remplacer(PANNE, inconnue, `rotation-inconnue-${suffixe}`),
    );
    expect(resultat.status).toBe(404);
    expect(((await resultat.json()) as { error?: string }).error).toBe(
      "Previous credential was not found",
    );
    expect(journalise).toContain("credential-audit-write-failed");
    expect(journalise).toContain("credential.rotation_refused");
    expect(journalise).toContain(inconnue);
    expect(journalise).not.toContain("insert into");
  });

  test("une rotation refusée sur une clé déjà révoquée : 409, pas 500", async () => {
    const keyId = `rotation-revoquee-${suffixe}`;
    expect((await poser(TEMOIN, keyId)).status).toBe(201);
    const avant = await vivante(keyId);
    if (!avant) throw new Error("la clé n'a pas été posée");
    await coffre.revoke(avant);

    const { resultat } = await journal(() => remplacer(PANNE, avant, keyId));
    expect(resultat.status).toBe(409);
    expect(await lignesDuCoffre(keyId)).toHaveLength(1);
  });
});

describe("l'accès d'une personne à sa messagerie, posé par le script", () => {
  test("registre en panne, l'accès n'est pas posé, et le script reçoit le refus du registre", async () => {
    const service = { encryptionKey: cle, store: coffre, auditStore };
    const personne = MESSAGERIE;
    await expect(
      poserAccesMessagerie(
        service,
        personne,
        {
          identifiant: "agent@example.invalid",
          motDePasse: `mot-${randomUUID()}`,
          adresse: "agent@example.invalid",
        },
        PANNE,
      ),
    ).rejects.toBeInstanceOf(TraceRefuseeError);
    expect(
      await coffre.findLiveByKey({ ...COFFRE_MESSAGERIE, keyId: personne }),
    ).toBeNull();
  });
});

describe("les consignes d'une personne", () => {
  async function consignes(qui: string, instructions: string) {
    return appFor(qui)("/api/settings/instructions", "PUT", { instructions });
  }

  async function lues(qui: string) {
    const [ligne] = await database
      .select({ instructions: userInstructions.instructions })
      .from(userInstructions)
      .where(eq(userInstructions.userId, qui));
    return ligne?.instructions ?? null;
  }

  test("registre en panne, les enregistrer est un changement : 503, et elles restent comme avant", async () => {
    await database
      .insert(userInstructions)
      .values({ userId: PANNE, instructions: "Réponds en français." });

    await refuse(await consignes(PANNE, "Réponds en anglais."));
    expect(await lues(PANNE)).toBe("Réponds en français.");
  });

  test("registre en panne, les effacer est un changement aussi : 503, et elles restent", async () => {
    await refuse(await consignes(PANNE, ""));
    expect(await lues(PANNE)).toBe("Réponds en français.");
  });

  test("registre en marche, la ligne voit les consignes enregistrées, puis effacées", async () => {
    const enregistrees = await consignes(TEMOIN, "Tutoie-moi.");
    expect(enregistrees.status).toBe(200);
    expect(await lues(TEMOIN)).toBe("Tutoie-moi.");

    const effacees = await consignes(TEMOIN, "");
    expect(effacees.status).toBe(200);
    expect(await lues(TEMOIN)).toBeNull();

    expect(await lignes("configuration.changed", TEMOIN)).toEqual([
      { actorUserId: TEMOIN },
      { actorUserId: TEMOIN },
    ]);
  });
});
