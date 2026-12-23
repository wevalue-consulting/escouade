// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#909, huitième lot) : la prise en main de l'ordinateur d'un collègue IA suit la règle de
 * #549 (`server/src/trace-obligatoire.ts`), selon l'arbitrage du pilote du 16 décembre 2026.
 *
 * LE CLASSEMENT.
 * - **Changements** : rendre la main au collègue IA (`computer.control_released`) et lui donner un
 *   secret (`computer.secret_supplied`). Leur état vit sur l'ordinateur, et ni l'un ni l'autre ne se
 *   défait : leur ligne s'écrit d'abord, sur une transaction tenue pendant l'appel à l'ordinateur et
 *   validée seulement s'il a réussi. Un refus du registre répond 503 `audit.write_failed` sans
 *   appeler l'ordinateur ; un appel que l'ordinateur refuse défait la ligne.
 * - **Constats** : demander de l'aide (`computer.help_requested`), l'annuler
 *   (`computer.help_cancelled`), demander un secret (`computer.secret_requested`). Faits même registre
 *   en panne, leur ligne au mieux, au journal du serveur si elle manque. La reprise d'une connexion à
 *   un site par la personne (`take-over`) est une demande d'aide : elle suit la même règle.
 * - **Prendre la main** (`computer.control_taken`, neuvième lot, arbitrage du pilote du 16/12, suite)
 *   est aussi un changement : la demande en attente a déjà arrêté le collègue IA, et la prise ouvre à
 *   la personne son navigateur (la saisie, l'enregistrement, l'effacement). Sa ligne s'écrit
 *   d'abord, de la même façon ; registre en panne, la route répond 503 sans appeler l'ordinateur, et
 *   le collègue IA reste arrêté sur sa demande. La ligne porte la raison de la demande, lue avant.
 *
 * LE REGISTRE EN PANNE. Un déclencheur posé pour ce fichier sur `audit_events` refuse toute ligne qui
 * nomme l'une des personnes « en panne » comme auteur (`actor_user_id`, ou le champ `actor`). Le
 * témoin écrit comme avant. Il est retiré à la fin.
 *
 * À travers les vraies routes des ordinateurs, la vraie passerelle, le vrai registre et le vrai
 * service des connexions, avec un ordinateur de remplacement qui note chaque appel.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { personError } from "@openbot/shared/person-messages";
import { and, eq, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import {
  type AuditEventInput,
  type AuditStore,
  createAuditStore,
} from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { createComputerGateway } from "../src/computer/gateway";
import type { PolicyStore } from "../src/computer/policy-store";
import type { ComputerProvider } from "../src/computer/provider";
import { createComputerRoutes } from "../src/computer/routes";
import { createDatabase } from "../src/db/client";
import { auditEvents } from "../src/db/schema";
import { createSignInRoutes } from "../src/passwords/routes";
import { createSignInService } from "../src/passwords/service";
import { createPasswordStore } from "../src/passwords/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { removePeople, seedPeople } from "./support/people";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const auditStore = createAuditStore(database);
const suffixe = randomUUID().replaceAll("-", "").slice(0, 12);
/** Demande de l'aide, l'annule, demande un secret : trois constats. */
const AIDE = `test909h-panne-aide-${suffixe}`;
/** Rend la main : un changement. */
const REND = `test909h-panne-rend-${suffixe}`;
/** Donne un secret : un changement. */
const SECRET = `test909h-panne-secret-${suffixe}`;
/** Prend la main : un changement (neuvième lot). */
const PREND = `test909i-panne-prend-${suffixe}`;
/** Reprend une connexion à un site à la main. */
const CONNEXION = `test909h-panne-connexion-${suffixe}`;
/** Une personne dont le registre écrit tout. */
const TEMOIN = `test909h-temoin-${suffixe}`;
const EN_PANNE = [AIDE, REND, SECRET, CONNEXION, PREND];
const PERSONNES = [...EN_PANNE, TEMOIN];
const FONCTION = `test909h_registre_${suffixe}`;
const enPanne = `array[${EN_PANNE.map((id) => `'${id}'`).join(", ")}]::text[]`;
/** Le collègue IA dont l'ordinateur fait ce qu'on lui demande. */
const BOT = `test909h-bot-${suffixe}`;
/** Celui dont l'ordinateur refuse de prendre ou de rendre la main, et de taper le secret (la demande n'est plus là). */
const BOT_REFUSE = `test909h-bot-refuse-${suffixe}`;
/** Celui dont l'ordinateur ne rend pas son état : la prise se fait quand même, sa ligne sans raison. */
const BOT_MUET = `test909i-bot-muet-${suffixe}`;
/** Escouade (#1872) : celui dont la page ne prend pas la valeur, et la raison que donne l'ordinateur. */
const BOT_NON_SAISI = `test1872-bot-non-saisi-${suffixe}`;
let nonSaisi: { secretNotEntered?: string } = {};
/** La raison de la demande que la personne prend : l'ordinateur la garde, la ligne de la prise la porte. */
const RAISON = "Le portail demande une double authentification.";
/** La valeur tapée : elle ne doit apparaître nulle part au registre. */
const VALEUR = `valeur-secrete-909h-${suffixe}`;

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
  (qui: string): MiddlewareHandler<{ Variables: AppVariables }> =>
  async (context, next) => {
    context.set("actor", {
      id: qui,
      email: `${qui}@example.invalid`,
      name: qui,
      role: "user",
    } as never);
    await next();
  };

// ---- L'ordinateur de remplacement ----------------------------------------------------------------

/** Chaque appel reçu par l'ordinateur : le chemin et le collègue IA. */
const appels: { chemin: string; bot: string }[] = [];
const appelsDe = (bot: string, chemin: string) =>
  appels.filter((appel) => appel.bot === bot && appel.chemin === chemin);

const etat = (holder: "bot" | "human", extra: Record<string, unknown> = {}) =>
  Response.json({
    holder,
    since: new Date().toISOString(),
    requested: false,
    resumeSnapshotRequired: holder === "bot",
    recoveryRequired: false,
    ...extra,
  });

/** L'ordinateur, comme `agent-computer/src/index.ts` répond à ces chemins. */
const ordinateur = (async (url: string, init?: RequestInit) => {
  const bot = new Headers(init?.headers).get("x-openbot-bot-id") ?? "";
  const chemin = new URL(url).pathname;
  appels.push({ chemin, bot });
  const corps = init?.body ? JSON.parse(String(init.body)) : {};
  // Escouade (#909, neuvième lot) : l'état, que la prise lit d'abord pour la raison de la demande.
  if (chemin === "/control" && (init?.method ?? "GET") === "GET")
    return bot === BOT_MUET
      ? Response.json({ error: "Internal error." }, { status: 500 })
      : etat("bot", {
          requested: true,
          reason: RAISON,
          request: { id: `demande-${bot}`, status: "waiting", reason: RAISON },
        });
  switch (chemin) {
    case "/control/request":
      return etat("bot", {
        requested: true,
        reason: corps.reason,
        request: { id: `demande-${bot}`, status: "waiting" },
      });
    case "/control/cancel":
      return etat("bot", {
        request: { id: corps.requestId, status: "cancelled" },
      });
    case "/control/secret":
      return etat("bot", { secretWanted: corps.label, secretRef: corps.ref });
    case "/control/take":
      if (bot === BOT_REFUSE)
        return Response.json(
          {
            error: "That request is no longer waiting for control.",
            controlRequestError: true,
          },
          { status: 409 },
        );
      return etat("human", {
        reason: RAISON,
        heldBy: corps.by,
        request: { id: corps.requestId, status: "taken", reason: RAISON },
      });
    case "/control/release":
      if (bot === BOT_REFUSE)
        return Response.json(
          {
            error: "That request is no longer held by a person.",
            controlRequestError: true,
          },
          { status: 409 },
        );
      return etat("bot", {
        request: { id: corps.requestId, status: "completed" },
      });
    case "/human/secret":
      if (bot === BOT_NON_SAISI)
        return Response.json(
          // Quoi que l'ordinateur écrive, et même s'il répétait ce qu'il a reçu.
          { error: `Message libre ${corps.text}`, ...nonSaisi },
          { status: 502 },
        );
      if (bot === BOT_REFUSE)
        return Response.json(
          { error: "Nothing is waiting for a secret." },
          { status: 409 },
        );
      return Response.json({
        supplied: true,
        characters: String(corps.text).length,
        url: "https://portail.exemple.fr/connexion",
      });
  }
  return Response.json({ error: "Not found." }, { status: 404 });
}) as typeof fetch;

const fournisseur: ComputerProvider = {
  name: "test",
  isolation: "per-person",
  locate: async () => "http://agent-computer:4100",
  status: async (seat) => ({ botId: seat.botId, state: "ready" }),
  stop: async () => ({ wasRunning: true }),
  reset: async () => ({ cleared: true }),
  list: async () => [],
};

const passerelleSur = (registre: AuditStore) =>
  createComputerGateway({
    provider: fournisseur,
    auditStore: registre,
    policy: () => undefined,
    fetchImpl: ordinateur,
  });
const passerelle = passerelleSur(auditStore);

function ordinateursDe(qui: string, gateway = passerelle) {
  const app = new Hono<{ Variables: AppVariables }>().route(
    "/api/computers",
    createComputerRoutes(
      gateway,
      {
        get: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
      } as unknown as PolicyStore,
      sous(qui),
      async () => true,
    ),
  );
  return (path: string, json: unknown) =>
    app.request(`http://escouade.test/api/computers${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(json),
    });
}

// ---- Les constats ---------------------------------------------------------------------------------

describe("constats : faits même registre en panne, leur ligne au mieux", () => {
  test("demander de l'aide pose la demande sur l'ordinateur et répond, sans ligne", async () => {
    const { resultat: reponse, ecrit } = await journal(() =>
      ordinateursDe(AIDE)(`/${BOT}/control/request`, {
        reason: "Le portail demande une connexion.",
        source: "manual",
      }),
    );
    // Avant : 500, pour une demande bel et bien posée, qui arrête déjà le collègue IA.
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toMatchObject({
      requested: true,
      request: { status: "waiting" },
    });
    expect(appelsDe(BOT, "/control/request").length).toBeGreaterThan(0);
    expect(await lignes(AIDE, "computer.help_requested")).toEqual([]);
    expect(ecrit).toContain("computer-audit-write-failed");
    expect(ecrit).toContain("computer.help_requested");
    expect(ecrit).not.toContain("insert into");
  });

  test("annuler la demande se fait, sans ligne", async () => {
    const { resultat: reponse, ecrit } = await journal(() =>
      ordinateursDe(AIDE)(`/${BOT}/control/cancel`, {
        requestId: `demande-${BOT}`,
      }),
    );
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toMatchObject({
      request: { status: "cancelled" },
    });
    expect(appelsDe(BOT, "/control/cancel").length).toBeGreaterThan(0);
    expect(await lignes(AIDE, "computer.help_cancelled")).toEqual([]);
    expect(ecrit).toContain("computer-audit-write-failed");
    expect(ecrit).not.toContain("insert into");
  });

  test("demander un secret pose la demande sur l'ordinateur, sans ligne", async () => {
    const { resultat: reponse, ecrit } = await journal(() =>
      ordinateursDe(AIDE)(`/${BOT}/control/secret`, {
        label: "le mot de passe du portail",
        ref: "e12",
        snapshotId: 3,
      }),
    );
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toMatchObject({
      secretWanted: "le mot de passe du portail",
    });
    expect(appelsDe(BOT, "/control/secret").length).toBeGreaterThan(0);
    expect(await lignes(AIDE, "computer.secret_requested")).toEqual([]);
    expect(ecrit).toContain("computer-audit-write-failed");
    expect(ecrit).not.toContain("insert into");
  });

  test("un collègue IA qui demande de l'aide dans un tour sans navigateur reçoit la demande", async () => {
    // Le chemin de l'outil `computer_request_help` (headless-tools.ts) : la passerelle, sans route.
    const { resultat: demande } = await journal(() =>
      passerelle.requestHelp(
        { botId: BOT, key: { kind: "person", personId: AIDE } },
        { id: AIDE, userId: AIDE, initiator: { kind: "routine", id: "r" } },
        "Le portail demande une connexion.",
        "appel-outil-1",
      ),
    );
    expect(demande).toMatchObject({ request: { status: "waiting" } });
  });

  test("le témoin : les trois lignes sont écrites", async () => {
    const ordinateurs = ordinateursDe(TEMOIN);
    expect(
      (
        await ordinateurs(`/${BOT}/control/request`, {
          reason: "Le portail demande une connexion.",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await ordinateurs(`/${BOT}/control/cancel`, {
          requestId: `demande-${BOT}`,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await ordinateurs(`/${BOT}/control/secret`, {
          label: "le mot de passe du portail",
          ref: "e12",
          snapshotId: 3,
        })
      ).status,
    ).toBe(200);
    expect(await lignes(TEMOIN, "computer.help_requested")).toMatchObject([
      {
        targetId: BOT,
        payload: { reason: "Le portail demande une connexion." },
      },
    ]);
    expect(await lignes(TEMOIN, "computer.help_cancelled")).toHaveLength(1);
    expect(await lignes(TEMOIN, "computer.secret_requested")).toMatchObject([
      { payload: { reason: "le mot de passe du portail (into e12)" } },
    ]);
  });
});

// ---- La reprise d'une connexion à un site -----------------------------------------------------------

describe("reprendre une connexion à la main : une demande d'aide, au mieux", () => {
  const store = createPasswordStore(database);
  const service = createSignInService({
    store,
    encryptionKey: Buffer.alloc(32, 9).toString("base64"),
    auditStore,
    gateway: passerelle,
  });
  const app = new Hono().route(
    "/api/sign-in-requests",
    createSignInRoutes(service, sous(CONNEXION), async () => true),
  );

  test("registre en panne, la demande passe à la main de la personne, et le collègue IA attend", async () => {
    const demande = await store.createRequest({
      id: randomUUID(),
      ownerUserId: CONNEXION,
      botId: BOT,
      origin: "https://portail.exemple.fr",
      reason: null,
      threadId: null,
      toolCallId: null,
      continuation: null,
      expiresAt: new Date(Date.now() + 10 * 60_000),
    });
    const avant = appelsDe(BOT, "/control/request").length;
    const { resultat: reponse, ecrit } = await journal(() =>
      app.request(
        `http://escouade.test/api/sign-in-requests/${demande.id}/take-over`,
        { method: "POST" },
      ),
    );
    // Avant : 500, la demande d'aide posée sur l'ordinateur et la demande de connexion restée ouverte.
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toMatchObject({ status: "taken_over" });
    expect(appelsDe(BOT, "/control/request").length).toBe(avant + 1);
    expect((await store.request(CONNEXION, demande.id))?.status).toBe(
      "taken_over",
    );
    expect(await lignes(CONNEXION, "computer.help_requested")).toEqual([]);
    expect(ecrit).toContain("computer-audit-write-failed");
  });
});

// ---- Les changements ------------------------------------------------------------------------------

describe("changements : la ligne d'abord, sur une transaction validée après l'ordinateur", () => {
  test("registre en panne, rendre la main répond 503 sans appeler l'ordinateur", async () => {
    const avant = appelsDe(BOT, "/control/release").length;
    const { resultat: reponse, ecrit } = await journal(() =>
      ordinateursDe(REND)(`/${BOT}/control/release`, {
        requestId: `demande-${BOT}`,
      }),
    );
    // Avant : l'ordinateur rendait la main au collègue IA, puis la route répondait 500.
    expect(reponse.status).toBe(503);
    expect(await reponse.json()).toMatchObject({ code: "audit.write_failed" });
    expect(appelsDe(BOT, "/control/release").length).toBe(avant);
    expect(await lignes(REND, "computer.control_released")).toEqual([]);
    expect(ecrit).toContain("changement-refuse-sans-trace");
    expect(ecrit).not.toContain("insert into");
  });

  test("registre en panne, donner un secret répond 503 sans rien taper", async () => {
    const avant = appelsDe(BOT, "/human/secret").length;
    const { resultat: reponse } = await journal(() =>
      ordinateursDe(SECRET)(`/${BOT}/human/secret`, { text: VALEUR }),
    );
    // Avant : le secret était tapé dans la page, puis la route répondait 500.
    expect(reponse.status).toBe(503);
    expect(await reponse.json()).toMatchObject({ code: "audit.write_failed" });
    expect(appelsDe(BOT, "/human/secret").length).toBe(avant);
    expect(await lignes(SECRET, "computer.secret_supplied")).toEqual([]);
  });

  test("registre en panne, prendre la main répond 503 sans donner la main", async () => {
    const avant = appelsDe(BOT, "/control/take").length;
    const { resultat: reponse, ecrit } = await journal(() =>
      ordinateursDe(PREND)(`/${BOT}/control/take`, {
        requestId: `demande-${BOT}`,
      }),
    );
    // Avant (neuvième lot) : l'ordinateur donnait la main à la personne, puis la route répondait 500.
    expect(reponse.status).toBe(503);
    expect(await reponse.json()).toMatchObject({ code: "audit.write_failed" });
    expect(appelsDe(BOT, "/control/take").length).toBe(avant);
    expect(await lignes(PREND, "computer.control_taken")).toEqual([]);
    expect(ecrit).toContain("changement-refuse-sans-trace");
    expect(ecrit).toContain("computer.control_taken");
    expect(ecrit).not.toContain("insert into");
  });

  test("le témoin prend la main : l'ordinateur la lui donne, et la ligne porte la raison de la demande", async () => {
    const avant = appelsDe(BOT, "/control/take").length;
    const reponse = await ordinateursDe(TEMOIN)(`/${BOT}/control/take`, {
      requestId: `demande-${BOT}`,
    });
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toMatchObject({
      holder: "human",
      heldBy: TEMOIN,
    });
    expect(appelsDe(BOT, "/control/take").length).toBe(avant + 1);
    expect(await lignes(TEMOIN, "computer.control_taken")).toMatchObject([
      {
        targetId: BOT,
        targetType: "computer",
        payload: { actor: TEMOIN, reason: RAISON },
      },
    ]);
  });

  test("l'ordinateur refuse la prise : la ligne est défaite avec l'appel", async () => {
    const reponse = await ordinateursDe(TEMOIN)(`/${BOT_REFUSE}/control/take`, {
      requestId: `demande-${BOT_REFUSE}`,
    });
    expect(reponse.status).toBe(409);
    expect(appelsDe(BOT_REFUSE, "/control/take").length).toBe(1);
    expect(
      (await lignes(TEMOIN, "computer.control_taken")).filter(
        (ligne) => ligne.targetId === BOT_REFUSE,
      ),
    ).toEqual([]);
  });

  test("l'état de l'ordinateur illisible : la prise se fait, sa ligne sans raison", async () => {
    const reponse = await ordinateursDe(TEMOIN)(`/${BOT_MUET}/control/take`, {
      requestId: `demande-${BOT_MUET}`,
    });
    expect(reponse.status).toBe(200);
    expect(appelsDe(BOT_MUET, "/control/take").length).toBe(1);
    const ecrites = (await lignes(TEMOIN, "computer.control_taken")).filter(
      (ligne) => ligne.targetId === BOT_MUET,
    );
    expect(ecrites).toHaveLength(1);
    expect(ecrites[0]?.payload).not.toHaveProperty("reason");
  });

  test("le témoin rend la main : l'ordinateur la rend, et la ligne est écrite", async () => {
    const reponse = await ordinateursDe(TEMOIN)(`/${BOT}/control/release`, {
      requestId: `demande-${BOT}`,
    });
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toMatchObject({ holder: "bot" });
    expect(appelsDe(BOT, "/control/release").length).toBeGreaterThan(0);
    expect(await lignes(TEMOIN, "computer.control_released")).toMatchObject([
      { targetId: BOT, targetType: "computer" },
    ]);
  });

  test("le témoin donne un secret : il est tapé, et la ligne en dit la longueur, jamais la valeur", async () => {
    const reponse = await ordinateursDe(TEMOIN)(`/${BOT}/human/secret`, {
      text: VALEUR,
    });
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toMatchObject({
      supplied: true,
      characters: VALEUR.length,
    });
    const ecrites = await lignes(TEMOIN, "computer.secret_supplied");
    expect(ecrites).toMatchObject([
      { payload: { reason: `${VALEUR.length} characters` } },
    ]);
    expect(JSON.stringify(ecrites)).not.toContain(VALEUR);
  });

  test("l'ordinateur refuse de rendre la main : la ligne est défaite avec l'appel", async () => {
    const reponse = await ordinateursDe(TEMOIN)(
      `/${BOT_REFUSE}/control/release`,
      { requestId: `demande-${BOT_REFUSE}` },
    );
    expect(reponse.status).toBe(409);
    expect(appelsDe(BOT_REFUSE, "/control/release").length).toBe(1);
    expect(
      (await lignes(TEMOIN, "computer.control_released")).filter(
        (ligne) => ligne.targetId === BOT_REFUSE,
      ),
    ).toEqual([]);
  });

  test("l'ordinateur refuse le secret : la ligne est défaite avec l'appel", async () => {
    const reponse = await ordinateursDe(TEMOIN)(`/${BOT_REFUSE}/human/secret`, {
      text: VALEUR,
    });
    expect(reponse.status).toBe(409);
    expect(appelsDe(BOT_REFUSE, "/human/secret").length).toBe(1);
    expect(
      (await lignes(TEMOIN, "computer.secret_supplied")).filter(
        (ligne) => ligne.targetId === BOT_REFUSE,
      ),
    ).toEqual([]);
  });

  test.each([
    ["field-gone", "computer.secret_field_gone"],
    ["field-refused", "computer.secret_field_refused"],
    ["not-waiting", "computer.secret_not_waiting"],
    ["unknown", "computer.secret_not_confirmed"],
    ["une raison d'une autre version", "computer.secret_not_confirmed"],
    [undefined, "computer.secret_not_confirmed"],
  ] as const)(
    "la page ne prend pas le secret (%s) : une phrase d'ici, et la valeur nulle part (#1872)",
    async (raison, code) => {
      nonSaisi = raison ? { secretNotEntered: raison } : {};
      const temoin = `Temoin-${crypto.randomUUID()}`;
      const consoles = (["log", "info", "warn", "error", "debug"] as const).map(
        (nom) => spyOn(console, nom),
      );
      let texte: string;
      let ecrit: string;
      try {
        const reponse = await ordinateursDe(TEMOIN)(
          `/${BOT_NON_SAISI}/human/secret`,
          { text: temoin },
        );
        expect(reponse.status).toBe(409);
        texte = await reponse.text();
      } finally {
        ecrit = JSON.stringify(consoles.map(({ mock }) => mock.calls));
        for (const espion of consoles) espion.mockRestore();
      }
      // Rien d'autre que le catalogue : ni « périmé », ni un mot de l'ordinateur.
      expect(JSON.parse(texte)).toEqual(personError(code));
      expect(`${texte}${ecrit}`).not.toContain(temoin);
      expect(
        (await lignes(TEMOIN, "computer.secret_supplied")).filter(
          (ligne) => ligne.targetId === BOT_NON_SAISI,
        ),
      ).toEqual([]);
      const tables = await database.execute<{ nom: string }>(
        sql`select table_name as nom from information_schema.tables
            where table_schema = 'public' and table_type = 'BASE TABLE'`,
      );
      expect(tables.length).toBeGreaterThan(50);
      for (const { nom } of tables) {
        const [trouvee] = await database.execute(
          sql`select 1 from ${sql.identifier(nom)} t where position(${temoin} in t::text) > 0 limit 1`,
        );
        expect(trouvee, nom).toBeUndefined();
      }
    },
  );

  test("sur un registre sans base, prendre la main écrit sa ligne avant l'appel, et un refus n'appelle pas l'ordinateur", async () => {
    const avant = appelsDe(BOT, "/control/take").length;
    /** Combien de prises l'ordinateur avait reçues quand la ligne s'est écrite. */
    const vues: number[] = [];
    const memoire: AuditStore = {
      insert: async (event) => {
        if (event.eventType === "computer.control_taken")
          vues.push(appelsDe(BOT, "/control/take").length);
      },
    };
    const prise = await ordinateursDe(
      `${TEMOIN}-memoire-prise`,
      passerelleSur(memoire),
    )(`/${BOT}/control/take`, { requestId: `demande-${BOT}` });
    expect(prise.status).toBe(200);
    expect(vues).toEqual([avant]);
    expect(appelsDe(BOT, "/control/take").length).toBe(avant + 1);
    const refuse: AuditStore = {
      insert: async (event) => {
        if (event.eventType === "computer.control_taken")
          throw new Error("registre de test en panne");
      },
    };
    const { resultat: reponse } = await journal(() =>
      ordinateursDe(`${TEMOIN}-memoire-prise`, passerelleSur(refuse))(
        `/${BOT}/control/take`,
        { requestId: `demande-${BOT}` },
      ),
    );
    expect(reponse.status).toBe(503);
    expect(appelsDe(BOT, "/control/take").length).toBe(avant + 1);
  });

  test("sur un registre sans base, la ligne s'écrit aussi avant l'appel, et un refus n'appelle pas l'ordinateur", async () => {
    const ecrites: AuditEventInput[] = [];
    const refuse: AuditStore = {
      insert: async (event) => {
        if (event.eventType === "computer.control_released")
          throw new Error("registre de test en panne");
        ecrites.push(event);
      },
    };
    const qui = `${TEMOIN}-memoire`;
    const sansBase = ordinateursDe(qui, passerelleSur(refuse));
    const avant = appelsDe(BOT, "/control/release").length;
    const { resultat: reponse } = await journal(() =>
      sansBase(`/${BOT}/control/release`, { requestId: `demande-${BOT}` }),
    );
    expect(reponse.status).toBe(503);
    expect(appelsDe(BOT, "/control/release").length).toBe(avant);
    const secret = await sansBase(`/${BOT}/human/secret`, { text: VALEUR });
    expect(secret.status).toBe(200);
    expect(ecrites.map((event) => event.eventType)).toEqual([
      "computer.secret_supplied",
    ]);
  });
});
