// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#909, quatrième lot) : l'ordinateur suit la règle de #549
 * (`server/src/trace-obligatoire.ts`).
 *
 * LE REGISTRE EN PANNE. Un déclencheur posé pour ce fichier sur `audit_events` refuse toute ligne
 * qui nomme l'une des personnes « en panne », tirées au hasard, comme auteur (`actor_user_id`, ou le
 * champ `actor`). Les autres suites, et les témoins, écrivent comme avant. Il est retiré à la fin.
 *
 * À travers les vraies routes (le navigateur d'une personne, les ordinateurs des collègues IA, les
 * dossiers de l'ordinateur d'une personne), la vraie passerelle des ordinateurs et le vrai magasin
 * des connexions du Recorder, avec des ordinateurs et un bureau de remplacement :
 * - **gestes d'arrêt** : effacer son navigateur, effacer celui d'un collègue IA, arrêter un
 *   ordinateur, le remettre à zéro (par la personne, ou par un administrateur depuis la liste),
 *   retirer un dossier, arrêter l'accès aux dossiers. Le geste est fait, la réponse le dit, et
 *   compte les lignes manquées (`notRecorded`) ; elles partent au journal du serveur, sans la
 *   requête. Effacer un navigateur finit sa connexion du Recorder ; remettre à zéro un ordinateur,
 *   ou effacer le navigateur d'un collègue IA, efface les captures de ses pages ;
 * - **changement** : donner un dossier à un collègue IA. Refusé par le registre, le dossier est
 *   retiré aussitôt, et la route répond 503 `audit.write_failed`.
 *
 * Les routes des dossiers ne sont plus montées dans Escouade depuis #181 : ce fichier les monte
 * lui-même, pour tenir leur code jusqu'à son retrait avec le bureau.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { BrowserState } from "@openbot/shared/openbot-browser";
import { RECORDER_EXTENSION_ID } from "@openbot/shared/recorder-extension";
import { and, eq, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { personBrowserId, personBrowserInstallId } from "../src/browser/person";
import { createBrowserRoutes } from "../src/browser/routes";
import {
  botSeat,
  computerKeyText,
  personSeat,
  seatText,
} from "../src/computer/computer-key";
import { createComputerGateway } from "../src/computer/gateway";
import type { PageFrameStore } from "../src/computer/page-frames";
import type { PolicyStore } from "../src/computer/policy-store";
import type { ComputerProvider } from "../src/computer/provider";
import { createComputerRoutes } from "../src/computer/routes";
import {
  createInMemorySnapshotStore,
  type SnapshotStore,
} from "../src/computer/snapshot-store";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import { auditEvents } from "../src/db/schema";
import { recorderConnections } from "../src/db/schema/recorder";
import { createHostAccessBroker } from "../src/host-access/broker";
import { createHostAccessRoutes } from "../src/host-access/routes";
import { createRecorderConnectionStore } from "../src/recorder/connections";
import { createRecorderExtension } from "../src/recorder/wiring";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { SESSION_LIFETIME_MS, testEnvironment } from "./support/environment";
import { removePeople, seedPeople } from "./support/people";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const auditStore = createAuditStore(database);
const suffixe = randomUUID().replaceAll("-", "").slice(0, 12);
/** Une personne qui efface son navigateur fermé, qui tient une connexion du Recorder. */
const EFFACEUSE = `test909d-panne-effaceuse-${suffixe}`;
/** Une personne qui efface son navigateur ouvert : il s'ouvre de nouveau, sans registre. */
const ROUVREUSE = `test909d-panne-rouvreuse-${suffixe}`;
/** Une personne qui arrête et remet à zéro l'ordinateur d'un collègue IA, et efface son navigateur. */
const ARRETEUSE = `test909d-panne-arreteuse-${suffixe}`;
/** L'administratrice qui arrête et remet à zéro un ordinateur depuis la liste. */
const ADMIN = `test909d-panne-admin-${suffixe}`;
/** Une personne qui ouvre son navigateur : connecter son Recorder est un changement (troisième lot). */
const OUVREUSE = `test909d-panne-ouvreuse-${suffixe}`;
/** Une personne qui donne des dossiers à un collègue IA, en retire et arrête leur accès. */
const DOSSIERS = `test909d-panne-dossiers-${suffixe}`;
/** Une personne dont le registre écrit tout : ce que la panne retient, le témoin l'inscrit. */
const TEMOIN = `test909d-temoin-${suffixe}`;
const EN_PANNE = [EFFACEUSE, ROUVREUSE, ARRETEUSE, ADMIN, OUVREUSE, DOSSIERS];
const PERSONNES = [...EN_PANNE, TEMOIN];
const FONCTION = `test909d_registre_${suffixe}`;
const BOT = `test909d-bot-${suffixe}`;
const enPanne = `array[${EN_PANNE.map((id) => `'${id}'`).join(", ")}]::text[]`;
const courriel = (id: string) => `${id}@example.invalid`;

beforeAll(async () => {
  await seedPeople(database, PERSONNES);
  await database.execute(
    sql.raw(`
      create function public.${FONCTION}() returns trigger language plpgsql as $f$
      begin
        if new.actor_user_id = any(${enPanne})
           or new.payload->>'actor' = any(${enPanne}) then
          raise exception 'registre en panne (test #909)';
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

/** Les lignes du registre que `qui` a écrites, de ce type. */
const lignes = (qui: string, eventType: string) =>
  database
    .select()
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.actorUserId, qui),
        eq(auditEvents.eventType, eventType),
      ),
    );

/** Ce que le serveur écrit au journal d'erreurs pendant `travail`. */
async function journal<T>(
  travail: () => T | Promise<T>,
): Promise<{ resultat: Awaited<T>; ecrit: string }> {
  const lignesDuJournal: string[] = [];
  const error = console.error;
  console.error = (...parts: unknown[]) => {
    lignesDuJournal.push(parts.map(String).join(" "));
  };
  try {
    return { resultat: await travail(), ecrit: lignesDuJournal.join("\n") };
  } finally {
    console.error = error;
  }
}

/** La personne connectée, comme `requireUser` la pose. */
const sous =
  (
    qui: string,
    role: "user" | "admin" = "user",
  ): MiddlewareHandler<{
    Variables: AppVariables;
  }> =>
  async (context, next) => {
    context.set("actor", {
      id: qui,
      email: courriel(qui),
      name: qui,
      role,
    } as never);
    await next();
  };

// ---- Le navigateur d'une personne ----------------------------------------------------------------

const config = loadConfig(testEnvironment());
/** Le câblage du Recorder tel qu'index.ts le fait : les lignes d'une connexion sur le vrai registre. */
const recorder = createRecorderExtension({
  config,
  database,
  organizationAuth: undefined,
  roleRepository: { rolesForUser: async () => ["user" as const] },
  peopleStore: { isRevoked: async () => false },
  auditStore,
  sessionLifetimeMs: SESSION_LIFETIME_MS,
  auditFor: (executor) => createAuditStore(executor),
});
/** Des connexions faites sans registre : comme avant la panne. */
const sansRegistre = createRecorderConnectionStore(database);

const FERME: BrowserState = { open: false, tabs: [] };
const OUVERT: BrowserState = {
  open: true,
  browser: "chromium",
  window: "screen",
  tabs: [{ id: "t1", url: "about:blank", title: "New Tab", active: true }],
};
/** L'état de chaque navigateur sur l'ordinateur de remplacement, par son identifiant. */
const navigateurs = new Map<string, BrowserState>();
/** Ce que l'ordinateur a effacé, et ouvert. */
const effaces: string[] = [];
const ouverts: string[] = [];

/** L'ordinateur d'une personne, comme le contrat le décrit (shared/openbot-browser.ts) : l'état, l'effacement. */
const ordinateurDeLaPersonne = (async (url: string, init?: RequestInit) => {
  const id = new Headers(init?.headers).get("x-openbot-bot-id") ?? "";
  switch (new URL(url).pathname) {
    case "/browser/state":
      return Response.json(navigateurs.get(id) ?? FERME);
    case "/browser/clear":
      effaces.push(id);
      navigateurs.delete(id);
      return Response.json(FERME);
    case "/browser/open":
      ouverts.push(id);
      navigateurs.set(id, OUVERT);
      return Response.json(OUVERT);
  }
  return Response.json({ error: "Not found." }, { status: 404 });
}) as typeof fetch;

function navigateurDe(qui: string) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/api/browser",
    createBrowserRoutes({
      requireUser: sous(qui),
      computers: {
        shows: "screen",
        locate: async () => "http://127.0.0.1:7999",
        tokenFor: () => undefined,
        running: async () => true,
      },
      recorder,
      openbotUrl: () => "https://escouade.example.test",
      auditStore,
      fetchImpl: ordinateurDeLaPersonne,
    }),
  );
  return (chemin: "/clear" | "/open" = "/clear") =>
    app.request(`http://escouade.test/api/browser${chemin}`, {
      method: "POST",
    });
}

/** La connexion que le navigateur de `qui` tient, faite sans registre, comme avant la panne. */
async function connexionDuNavigateur(qui: string) {
  const minted = await sansRegistre.mintCode(qui, "openbot-browser");
  const made = await sansRegistre.exchange({
    code: minted!.code,
    label: "Escouade",
    extensionId: RECORDER_EXTENSION_ID,
    installId: personBrowserInstallId(personBrowserId(qui)),
  });
  if (!made) throw new Error("la connexion n'a pas été faite");
  return made.connection.id;
}

const vivantes = (qui: string) =>
  database
    .select({ id: recorderConnections.id })
    .from(recorderConnections)
    .where(
      and(
        eq(recorderConnections.userId, qui),
        sql`${recorderConnections.revokedAt} is null`,
      ),
    );

// ---- Les ordinateurs des collègues IA -------------------------------------------------------------

/** Ce que l'ordinateur de remplacement a fait, et les captures effacées, par ce sous quoi elles sont rangées. */
const faits: string[] = [];
const capturesEffacees: string[] = [];
const cadresEffaces: string[] = [];

const fournisseur: ComputerProvider = {
  name: "test",
  isolation: "per-person",
  locate: async () => "http://agent-computer:4100",
  status: async (seat) => ({ botId: seat.botId, state: "ready" }),
  stop: async (target) => {
    faits.push(`stop:${target.botId ?? computerKeyText(target.key)}`);
    return { wasRunning: true };
  },
  reset: async (target) => {
    faits.push(`reset:${target.botId ?? computerKeyText(target.key)}`);
    return { cleared: true };
  },
  list: async () => [],
};
const snapshots: SnapshotStore = {
  ...createInMemorySnapshotStore(),
  clear: async (filedUnder: string) => {
    capturesEffacees.push(filedUnder);
  },
};
const passerelle = createComputerGateway({
  provider: fournisseur,
  auditStore,
  policy: () => undefined,
  fetchImpl: (async (url: string) => {
    switch (new URL(url).pathname) {
      case "/computers/stop":
        faits.push("seat-stop");
        return Response.json({ wasRunning: true });
      case "/computers/reset":
        faits.push("seat-reset");
        return Response.json({ reset: true });
    }
    return Response.json({ error: "Not found." }, { status: 404 });
  }) as typeof fetch,
  snapshots,
  pageFrames: {
    clear: async (filedUnder: string) => {
      cadresEffaces.push(filedUnder);
    },
  } as unknown as PageFrameStore,
});

function ordinateursDe(qui: string, role: "user" | "admin" = "user") {
  const routes = createComputerRoutes(
    passerelle,
    {
      get: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
    } as unknown as PolicyStore,
    sous(qui, role),
    async () => true,
  );
  const app = new Hono<{ Variables: AppVariables }>().route(
    "/api/computers",
    routes,
  );
  return (path: string, json?: unknown) =>
    app.request(`http://escouade.test/api/computers${path}`, {
      method: "POST",
      ...(json === undefined
        ? {}
        : {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(json),
          }),
    });
}

// ---- Les dossiers de l'ordinateur d'une personne --------------------------------------------------

function dossiersDe(qui: string) {
  const broker = createHostAccessBroker();
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/api/host-access",
    createHostAccessRoutes({
      broker,
      desktopToken: "jeton-du-bureau",
      requireUser: sous(qui),
      canUseBot: async () => true,
      auditStore,
      botName: async () => "Le collègue IA",
    }),
  );
  const bureau = { authorization: "Bearer jeton-du-bureau" };
  const appel = (path: string, init: RequestInit = {}) =>
    app.request(`http://escouade.test/api/host-access${path}`, init);
  return {
    broker,
    appel,
    /** La personne choisit un dossier dans le bureau, qui le donne au collègue IA. */
    async donner(grantId: string, displayName: string) {
      broker.nextDesktopOperation();
      const demande = appel("/grants", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ botId: BOT }),
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      const bail = await (
        await appel("/desktop/next", { headers: bureau })
      ).json();
      await appel("/desktop/result", {
        method: "POST",
        headers: { ...bureau, "content-type": "application/json" },
        body: JSON.stringify({
          operationId: bail.operations[0].operationId,
          ok: true,
          grant: { grantId, displayName },
        }),
      });
      return demande;
    },
  };
}

describe("gestes d'arrêt : faits même registre en panne, et comptés", () => {
  test("effacer son navigateur fermé le fait, finit sa connexion du Recorder et compte les deux lignes manquées", async () => {
    const connexion = await connexionDuNavigateur(EFFACEUSE);
    const { resultat: reponse, ecrit } = await journal(() =>
      navigateurDe(EFFACEUSE)(),
    );
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toMatchObject({
      open: false,
      notRecorded: 2,
    });
    expect(effaces).toContain(personBrowserId(EFFACEUSE));
    // Son jeton était dans le profil effacé : la connexion est finie.
    expect(await vivantes(EFFACEUSE)).toEqual([]);
    expect(await lignes(EFFACEUSE, "computer.browser_cleared")).toEqual([]);
    expect(ecrit).toContain("computer-audit-write-failed");
    expect(ecrit).toContain("recorder-audit-write-failed");
    expect(ecrit).toContain(connexion);
    expect(ecrit).not.toContain("insert into");
  });

  test("effacer son navigateur ouvert le fait ; sans registre, il ne s'ouvre pas de nouveau, et le dit fermé", async () => {
    await connexionDuNavigateur(ROUVREUSE);
    navigateurs.set(personBrowserId(ROUVREUSE), OUVERT);
    const avant = ouverts.length;
    const { resultat: reponse } = await journal(() =>
      navigateurDe(ROUVREUSE)(),
    );
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toMatchObject({
      open: false,
      notRecorded: 2,
    });
    expect(effaces).toContain(personBrowserId(ROUVREUSE));
    // Connecter un Recorder est un changement (troisième lot) : refusé, rien n'est ouvert, et aucune connexion ne tient.
    expect(ouverts.length).toBe(avant);
    expect(await vivantes(ROUVREUSE)).toEqual([]);
  });

  test("le témoin efface le sien : les deux lignes sont écrites, et rien n'est compté", async () => {
    const connexion = await connexionDuNavigateur(TEMOIN);
    const reponse = await navigateurDe(TEMOIN)();
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).not.toHaveProperty("notRecorded");
    expect(await lignes(TEMOIN, "computer.browser_cleared")).toMatchObject([
      { targetId: personBrowserId(TEMOIN), targetType: "computer" },
    ]);
    expect(
      (await lignes(TEMOIN, "recorder.revoked")).filter(
        (ligne) => ligne.targetId === connexion,
      ),
    ).toMatchObject([{ payload: { reason: "cleared" } }]);
  });

  test("arrêter l'ordinateur d'un collègue IA le fait, et compte la ligne manquée", async () => {
    const { resultat: reponse, ecrit } = await journal(() =>
      ordinateursDe(ARRETEUSE)(`/${BOT}/computers/stop`),
    );
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toEqual({ wasRunning: true, notRecorded: 1 });
    expect(faits.at(-1)).toBe("seat-stop");
    expect(await lignes(ARRETEUSE, "computer.stopped")).toEqual([]);
    expect(ecrit).toContain("computer-audit-write-failed");
  });

  test("remettre à zéro l'ordinateur d'un collègue IA le fait, efface les captures de ses pages, et compte la ligne manquée", async () => {
    const siege = seatText(personSeat(ARRETEUSE, BOT));
    const reponse = (
      await journal(() => ordinateursDe(ARRETEUSE)(`/${BOT}/computers/reset`))
    ).resultat;
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toEqual({ cleared: true, notRecorded: 1 });
    expect(faits.at(-1)).toBe("seat-reset");
    // Avant, la ligne refusée sautait ces effacements : les captures des pages connectées restaient lisibles.
    expect(capturesEffacees).toEqual(expect.arrayContaining([siege, BOT]));
    expect(cadresEffaces).toEqual(expect.arrayContaining([siege, BOT]));
    expect(await lignes(ARRETEUSE, "computer.reset")).toEqual([]);
  });

  test("effacer le navigateur d'un collègue IA efface les captures de ses pages, et compte la ligne manquée", async () => {
    const siege = botSeat(`${BOT}-navigateur`);
    const { resultat } = await journal(() =>
      passerelle.browserCleared(siege, { id: ARRETEUSE, userId: ARRETEUSE }),
    );
    expect(resultat).toEqual({ notRecorded: 1 });
    expect(capturesEffacees).toContain(seatText(siege));
    expect(cadresEffaces).toContain(seatText(siege));
    expect(await lignes(ARRETEUSE, "computer.browser_cleared")).toEqual([]);
  });

  test("depuis la liste, l'administratrice arrête et remet à zéro un ordinateur, et chaque réponse compte sa ligne manquée", async () => {
    const liste = ordinateursDe(ADMIN, "admin");
    const cible = `${BOT}-isole`;
    const arret = (
      await journal(() =>
        liste("/fleet", { action: "stop", computer: `bot:${cible}` }),
      )
    ).resultat;
    expect(arret.status).toBe(200);
    expect(await arret.json()).toEqual({ wasRunning: true, notRecorded: 1 });
    expect(faits.at(-1)).toBe(`stop:bot:${cible}`);
    const remise = (
      await journal(() =>
        liste("/fleet", { action: "reset", computer: `bot:${cible}` }),
      )
    ).resultat;
    expect(remise.status).toBe(200);
    expect(await remise.json()).toEqual({ cleared: true, notRecorded: 1 });
    expect(faits.at(-1)).toBe(`reset:bot:${cible}`);
    expect(capturesEffacees).toContain(`bot:${cible}`);
    expect(await lignes(ADMIN, "computer.stopped")).toEqual([]);
    expect(await lignes(ADMIN, "computer.reset")).toEqual([]);
  });

  test("le témoin arrête et remet à zéro : les lignes sont écrites, et rien n'est compté", async () => {
    const ordinateurs = ordinateursDe(TEMOIN);
    const arret = await ordinateurs(`/${BOT}/computers/stop`);
    expect(await arret.json()).toEqual({ wasRunning: true });
    const remise = await ordinateurs(`/${BOT}/computers/reset`);
    expect(await remise.json()).toEqual({ cleared: true });
    expect(
      await passerelle.browserCleared(botSeat(BOT), {
        id: TEMOIN,
        userId: TEMOIN,
      }),
    ).toEqual({});
    expect(await lignes(TEMOIN, "computer.stopped")).toHaveLength(1);
    expect(await lignes(TEMOIN, "computer.reset")).toHaveLength(1);
    expect(await lignes(TEMOIN, "computer.browser_cleared")).toHaveLength(2);
  });

  test("retirer un dossier, puis arrêter l'accès aux dossiers, se font, et chaque réponse compte sa ligne manquée", async () => {
    const { broker, appel } = dossiersDe(DOSSIERS);
    // Donnés avant la panne.
    for (const id of ["dossier-1", "dossier-2"])
      broker.rememberGrant({
        id,
        botId: BOT,
        actorId: DOSSIERS,
        displayName: id,
        revoked: false,
      });
    const { resultat: retrait, ecrit } = await journal(() =>
      appel("/grants/dossier-1", { method: "DELETE" }),
    );
    // Avant : 404, avec le message de la base, pour un dossier bel et bien retiré.
    expect(retrait.status).toBe(200);
    expect(await retrait.json()).toEqual({ ok: true, notRecorded: 1 });
    expect(ecrit).toContain("host-access-audit-write-failed");
    const arret = (await journal(() => appel("/stop", { method: "POST" })))
      .resultat;
    // Avant : 500, pour un accès arrêté.
    expect(arret.status).toBe(200);
    expect(await arret.json()).toEqual({ ok: true, notRecorded: 1 });
    expect(
      broker.statusFor(DOSSIERS).grants.map((grant) => grant.revoked),
    ).toEqual([true, true]);
    expect(await lignes(DOSSIERS, "configuration.changed")).toEqual([]);
  });
});

describe("changement : écrit avec sa trace, ou pas du tout", () => {
  // Le troisième lot de #909 le tenait par `browser-routes.integration.test.ts`, que le banc ne lance pas.
  test("ouvrir son navigateur, registre en panne, répond 503 : son Recorder n'est pas connecté, et rien ne s'ouvre", async () => {
    const avant = ouverts.length;
    const reponse = (await journal(() => navigateurDe(OUVREUSE)("/open")))
      .resultat;
    expect(reponse.status).toBe(503);
    expect(await reponse.json()).toMatchObject({ code: "audit.write_failed" });
    expect(ouverts.length).toBe(avant);
    expect(await vivantes(OUVREUSE)).toEqual([]);
  });

  test("donner un dossier à un collègue IA, registre en panne, répond 503 et le retire aussitôt", async () => {
    const { broker, donner } = dossiersDe(DOSSIERS);
    const { resultat: demande, ecrit } = await journal(async () =>
      donner("dossier-refuse", "Projet"),
    );
    const reponse = await demande;
    expect(reponse.status).toBe(503);
    expect(await reponse.json()).toMatchObject({ code: "audit.write_failed" });
    expect(broker.statusFor(DOSSIERS).grants).toMatchObject([
      { id: "dossier-refuse", revoked: true },
    ]);
    // Le collègue IA ne l'atteint pas.
    await expect(
      broker.callHost({
        kind: "list_files",
        botId: BOT,
        actorId: DOSSIERS,
        grantId: "dossier-refuse",
      }),
    ).rejects.toThrow("no longer available");
    expect(ecrit).toContain("changement-refuse-sans-trace");
    expect(ecrit).not.toContain("insert into");
  });

  test("le témoin donne un dossier, puis le retire : les deux lignes sont écrites", async () => {
    const { broker, donner, appel } = dossiersDe(TEMOIN);
    const reponse = await (await donner("dossier-temoin", "Rapports")).json();
    expect(reponse).toMatchObject({ grant: { id: "dossier-temoin" } });
    expect(broker.statusFor(TEMOIN).grants).toMatchObject([
      { id: "dossier-temoin", revoked: false },
    ]);
    const retrait = await appel("/grants/dossier-temoin", { method: "DELETE" });
    expect(await retrait.json()).toEqual({ ok: true });
    expect(
      (await lignes(TEMOIN, "configuration.changed")).map(
        (ligne) => (ligne.payload as { change?: string }).change,
      ),
    ).toEqual(
      expect.arrayContaining(["host_folder_granted", "host_folder_revoked"]),
    );
  });
});
