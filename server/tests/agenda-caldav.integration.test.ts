// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalContinuation,
  ApprovalRefusedError,
  parseApprovalContinuation,
  withApprovalContext,
  approvalPreview,
} from "../src/approvals/types";
import { createAuditStore } from "../src/audit";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agents,
  approvalRequests,
  auditEvents,
  credentials,
  mcpServers,
  mcpTools,
  pluginGrants,
  users,
  workItems,
} from "../src/db/schema";
import {
  COFFRE_AGENDA,
  installerCoffreAgenda,
  poserAccesAgenda,
} from "../src/plugins/agenda-coffre";
import { catalogueEntry, classifyTool } from "../src/plugins/catalogue";
import { createPluginStore, PluginRefusedError } from "../src/plugins/store";
import { agendasFictifs, demarrerCalDavDeTest } from "./support/caldav-de-test";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import {
  demandesRetirees,
  demandesTranchees,
  reprisesEnFile,
} from "./support/reprises-en-file";

/**
 * #1051 : l'agenda CalDAV de bout en bout dans le magasin de connecteurs, contre une vraie base et
 * un serveur CalDAV simulé dans le processus (`support/caldav-de-test.ts`).
 *
 * Ce qui est réel : l'entrée du catalogue ajoutée comme l'administrateur l'ajoute, le registre qui
 * choisit le transport `caldav`, le coffre (l'accès chiffré d'Alice), la lecture avant la carte, la
 * porte d'approbation et sa base, la reprise après « Autoriser une fois », l'audit. Ce qui est
 * simulé : le serveur d'agenda.
 *
 * Les cas de l'issue tenus ici : une lecture sans carte ; chaque écriture sur une carte fermée ; un
 * refus qui laisse l'agenda intact ; une reprise sans doublon ; un agenda en lecture seule refusé
 * avant la carte ; l'audit qui garde les références, jamais l'objet.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const ENCRYPTION_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const serverId = "agenda";
const suite = randomUUID().slice(0, 8);
const botId = `agenda_bot_${suite}`;
const aliceId = `agenda_alice_${suite}`;
const TOOLS = [
  "list_calendars",
  "list_events",
  "find_free_slots",
  "create_reminder",
  "create_invitation",
] as const;

const caldav = demarrerCalDavDeTest({ agendas: agendasFictifs() });
const CONFIGURATION = {
  AGENDA_CALDAV_URL: caldav.url,
  MCP_ALLOWED_HOSTS: [process.env.MCP_ALLOWED_HOSTS, "127.0.0.1"]
    .filter(Boolean)
    .join(","),
};

const auditStore = createAuditStore(database);
const credentialStore = createCredentialStore(database);
const approvals = createApprovalStore(database);
const service = createApprovalService(approvals);
const store = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore,
  credentials: credentialStore,
  encryptionKey: ENCRYPTION_KEY,
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
  approvalGate: (candidate) => service.gate(candidate),
});

const environmentBefore: Record<string, string | undefined> = {};

const call = (toolName: string, args: Record<string, unknown> = {}) =>
  store.callTool({
    ref: `${serverId}/${toolName}`,
    args,
    botId,
    actorId: aliceId,
  });

function inConversation(
  toolName: string,
  args: Record<string, unknown>,
): ApprovalContinuation {
  return {
    runId: randomUUID(),
    threadId: `agenda-${suite}-${randomUUID()}`,
    toolCallId: randomUUID(),
    toolName: `mcp__${serverId}__${toolName}`,
    args,
    messages: [
      { id: "u1", role: "user", content: "Note l'échéance du rapport." },
    ],
    state: {},
    context: [],
    forwardedProps: {},
  };
}

const callIn = (continuation: ApprovalContinuation) =>
  withApprovalContext(continuation, () =>
    call(
      continuation.toolName.split("__")[2] ?? "",
      continuation.args as Record<string, unknown>,
    ),
  );

const settled = <T>(promise: Promise<T>) =>
  promise.then(
    (value) => ({ value, error: undefined as unknown }),
    (error: unknown) => ({ value: undefined, error }),
  );

const cardsFor = async (continuation: ApprovalContinuation) =>
  (await approvals.list(aliceId)).filter(
    (row) => row.action.toolCallId === continuation.toolCallId,
  );

const resumeOnce = async (requestId: string) =>
  service.resume(aliceId, requestId, {
    validate: (action) =>
      service.validateReentry(action, () =>
        callIn(parseApprovalContinuation(action.continuation)),
      ),
    execute: (action) => callIn(parseApprovalContinuation(action.continuation)),
    continue: async () => undefined,
  });

const puts = () => caldav.requetes.filter((q) => q.methode === "PUT").length;
const travail = () => caldav.agendas.get("travail")?.objets.size ?? 0;

/** #1658 : une entrée dont la fin est passée est refusée avant la carte ; celle-ci est à venir. */
const RAPPEL = {
  calendar: "travail",
  title: "Rendre le rapport d'activité",
  start: "2030-12-16T09:00:00+01:00",
  end: "2030-12-16T09:30:00+01:00",
};

async function trail() {
  return database
    .select({ eventType: auditEvents.eventType, payload: auditEvents.payload })
    .from(auditEvents)
    .where(eq(sql<string>`${auditEvents.payload} ->> 'bot'`, botId))
    .orderBy(asc(auditEvents.createdAt));
}

beforeAll(async () => {
  for (const [key, value] of Object.entries(CONFIGURATION)) {
    environmentBefore[key] = process.env[key];
    process.env[key] = value;
  }
  installerCoffreAgenda({
    store: credentialStore,
    encryptionKey: ENCRYPTION_KEY,
  });
  await database
    .insert(agents)
    .values({ id: botId, name: botId, type: "remote_ag_ui", configuration: {} })
    .onConflictDoNothing();
  await database
    .insert(users)
    .values({
      id: aliceId,
      email: `${aliceId}@example.test`,
      name: aliceId,
      emailVerified: true,
    })
    .onConflictDoNothing();
  const [existing] = await database
    .select({ id: mcpServers.id })
    .from(mcpServers)
    .where(eq(mcpServers.id, serverId));
  if (existing)
    throw new Error(
      "cette base a déjà une application agenda : la suite ne la modifie pas",
    );
  await store.addServer({ key: serverId, by: "admin@example.test" });
  for (const name of TOOLS)
    await database
      .insert(pluginGrants)
      .values({ kind: "mcp", ref: `${serverId}/${name}`, agentId: botId })
      .onConflictDoNothing();
  await poserAccesAgenda(
    { encryptionKey: ENCRYPTION_KEY, store: credentialStore, auditStore },
    aliceId,
    {
      identifiant: "alice",
      motDePasse: "essai-alice",
      adresse: "alice@essai.example",
    },
  );
  await service.setPreferences(aliceId, { enabled: false });
});

afterAll(async () => {
  for (const [key, value] of Object.entries(environmentBefore)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  installerCoffreAgenda(null);
  await database.delete(pluginGrants).where(eq(pluginGrants.agentId, botId));
  await database.delete(mcpTools).where(eq(mcpTools.serverId, serverId));
  await database.delete(mcpServers).where(eq(mcpServers.id, serverId));
  await database
    .delete(credentials)
    .where(
      and(
        eq(credentials.provider, COFFRE_AGENDA.provider),
        eq(credentials.keyId, aliceId),
      ),
    );
  const tranchees = await demandesTranchees(database, [aliceId]);
  const retirees = await demandesRetirees(database, [aliceId]);
  await database
    .delete(workItems)
    .where(
      and(
        eq(workItems.kind, "approval.resume"),
        inArray(sql<string>`${workItems.payload} ->> 'ownerUserId'`, [aliceId]),
      ),
    );
  const laissees = await reprisesEnFile(database, tranchees);
  await database.delete(agents).where(eq(agents.id, botId));
  await database.delete(users).where(eq(users.id, aliceId));
  await database.$client.close();
  caldav.arreter();
  expect(tranchees).not.toEqual([]);
  expect(retirees).toEqual([]);
  expect(laissees).toEqual([]);
});

describe("l'agenda dans le magasin (#1051)", () => {
  test("ajouté par l'administrateur : cinq outils, trois lectures et deux écritures", async () => {
    const entree = catalogueEntry(serverId);
    if (!entree) throw new Error("l'agenda n'est pas dans le catalogue");
    const outils = await database
      .select({ name: mcpTools.name, effect: mcpTools.effect })
      .from(mcpTools)
      .where(eq(mcpTools.serverId, serverId))
      .orderBy(asc(mcpTools.name));
    // Aucune étiquette de fournisseur : l'effet est celui de l'entrée relue.
    expect(
      outils.map((o) => [o.name, classifyTool(entree, o.name, true, o.effect)]),
    ).toEqual([
      ["create_invitation", "write"],
      ["create_reminder", "write"],
      ["find_free_slots", "read"],
      ["list_calendars", "read"],
      ["list_events", "read"],
    ]);
  });

  test("une lecture passe sans carte, avec l'accès d'Alice tiré du coffre", async () => {
    const result = await call("list_calendars");
    expect(result.isError).toBe(false);
    expect(result.text).toContain("travail · Travail · read and write");
  });

  test("un rappel attend sa carte fermée ; refusé, l'agenda reste intact", async () => {
    const avantPuts = puts();
    const avantN = travail();
    const continuation = inConversation("create_reminder", RAPPEL);
    const { error } = await settled(callIn(continuation));
    expect(error).toBeInstanceOf(HeadlessToolSuspension);
    const [request] = await cardsFor(continuation);
    if (!request) throw new Error("le rappel n'a pas été soumis à la personne");
    expect(request.action.policy).toMatchObject({
      behaviour: "ask",
      source: "safety",
      closed: true,
      reason: catalogueEntry("agenda")?.alwaysAskReasons?.create_reminder,
    });
    expect(request.action.args).toEqual(RAPPEL);
    for (const decision of ["allow_always", "allow_conversation"] as const) {
      const refused = await settled(
        service.decide(aliceId, request.id, decision),
      );
      expect(refused.error).toBeInstanceOf(ApprovalRefusedError);
    }
    expect((await service.decide(aliceId, request.id, "deny")).status).toBe(
      "denied",
    );
    expect(puts()).toBe(avantPuts);
    expect(travail()).toBe(avantN);
  });

  test("« Autoriser une fois » : un seul dépôt, relu ; la même demande rejouée n'en fait aucun", async () => {
    const avantN = travail();
    const continuation = inConversation("create_reminder", RAPPEL);
    expect((await settled(callIn(continuation))).error).toBeInstanceOf(
      HeadlessToolSuspension,
    );
    const [request] = await cardsFor(continuation);
    if (!request) throw new Error("le rappel n'a pas été soumis à la personne");
    expect(
      (await service.decide(aliceId, request.id, "allow_once")).status,
    ).toBe("approved");
    await resumeOnce(request.id);
    expect(travail()).toBe(avantN + 1);
    const deposes = puts();

    // Une reprise : la même demande, dans une nouvelle conversation, après une coupure.
    const reprise = inConversation("create_reminder", RAPPEL);
    expect((await settled(callIn(reprise))).error).toBeInstanceOf(
      HeadlessToolSuspension,
    );
    const [carte] = await cardsFor(reprise);
    if (!carte) throw new Error("la reprise n'a pas été soumise à la personne");
    expect((await service.decide(aliceId, carte.id, "allow_once")).status).toBe(
      "approved",
    );
    await resumeOnce(carte.id);
    expect(puts()).toBe(deposes);
    expect(travail()).toBe(avantN + 1);

    // Le registre garde l'agenda et la référence, jamais l'objet du rappel.
    const reussis = (await trail()).filter(
      (row) =>
        row.eventType === "mcp.call_succeeded" &&
        (row.payload as { tool?: string }).tool === "create_reminder",
    );
    expect(reussis).toHaveLength(2);
    expect(reussis[0]?.payload).toMatchObject({
      actor: aliceId,
      effect: "write",
      identifiers: { calendar: "travail" },
    });
    expect(JSON.stringify(reussis)).not.toContain("rapport d'activité");
  });

  test("#1904 : un nom d'agenda que l'aperçu masquerait n'arrive pas à la carte, l'identifiant reste", async () => {
    const id = "7c1e5a90-2b1d-4f7e-8a3c-9d0e4b6f1a25";
    // Un nom qui ressemble à une clé : l'aperçu des validations le masque.
    const nom = "Bearer abcdefghijklmnopqrstuvwxyz0123456789";
    expect(approvalPreview(nom)).not.toBe(nom);
    caldav.agendas.set(id, {
      id,
      nom,
      ecriture: true,
      objets: new Map<string, string>(),
    });
    try {
      const args = {
        ...RAPPEL,
        calendar: id,
        start: "2030-12-19T14:00:00+01:00",
        end: "2030-12-19T14:30:00+01:00",
      };
      const continuation = inConversation("create_reminder", args);
      await settled(callIn(continuation));
      const [request] = await cardsFor(continuation);
      const carte = (await service.inbox(aliceId)).requests.find(
        (r) => r.id === request?.id,
      )?.action;
      expect(carte?.args).toEqual(args);
      expect(carte?.agendaNames).toEqual([]);
      expect(JSON.stringify(carte)).not.toContain(nom);
    } finally {
      caldav.agendas.delete(id);
    }
  });

  test("#1904 : la carte a le nom de l'agenda ; renommé après l'accord, l'inscription se fait dans le même", async () => {
    const id = "3f2a9c1e-7b54-4d08-9e6f-5c1d2ab3e471";
    const agenda = {
      id,
      nom: "Échéances du service",
      ecriture: true,
      objets: new Map<string, string>(),
    };
    caldav.agendas.set(id, agenda);
    try {
      const args = {
        ...RAPPEL,
        calendar: id,
        start: "2030-12-18T14:00:00+01:00",
        end: "2030-12-18T14:30:00+01:00",
      };
      const continuation = inConversation("create_reminder", args);
      expect((await settled(callIn(continuation))).error).toBeInstanceOf(
        HeadlessToolSuspension,
      );
      const [request] = await cardsFor(continuation);
      if (!request) throw new Error("le rappel n'a pas été soumis");
      const carte = async () =>
        (await service.inbox(aliceId)).requests.find((r) => r.id === request.id)
          ?.action;
      const montree = {
        args,
        agendaNames: [{ id, name: "Échéances du service" }],
      };
      expect(await carte()).toMatchObject(montree);
      expect(request.action.args).toEqual(args);

      await service.decide(aliceId, request.id, "allow_once");
      agenda.nom = "Archives";
      await resumeOnce(request.id);
      expect(agenda.objets.size).toBe(1);
      const [faite] = await cardsFor(continuation);
      expect(faite?.status).toBe("completed");
      if (!faite?.result) throw new Error("le rappel n'a pas de résultat");
      expect(faite.result.error).toBeUndefined();
      // Après la décision, la carte garde le nom que la personne a lu.
      expect(await carte()).toMatchObject(montree);
      // Le registre garde l'identifiant, jamais le nom.
      expect(JSON.stringify(await trail())).not.toContain(
        "Échéances du service",
      );
    } finally {
      caldav.agendas.delete(id);
    }
  });

  /*
   * #1658 (revue de la PR 1664) : `readBeforeApproval` repasse à chaque appel, avant la porte. Un
   * rappel déjà inscrit, rejoué après sa fin, rend son reçu ; validé avant la fin et repris après, il
   * est refusé après l'accord, et le registre le dit.
   */
  describe("une fin passée depuis (#1658)", () => {
    afterEach(() => setSystemTime());

    test("inscrit puis rejoué après la fin : le reçu, sans refus ni second dépôt", async () => {
      const rappel = {
        ...RAPPEL,
        title: "Relire la grille d'analyse",
        start: "2030-12-17T09:00:00+01:00",
        end: "2030-12-17T09:30:00+01:00",
      };
      const continuation = inConversation("create_reminder", rappel);
      expect((await settled(callIn(continuation))).error).toBeInstanceOf(
        HeadlessToolSuspension,
      );
      const [request] = await cardsFor(continuation);
      if (!request) throw new Error("le rappel n'a pas été soumis");
      await service.decide(aliceId, request.id, "allow_once");
      const first = await callIn(continuation);
      expect(first.isError).toBe(false);
      const deposes = puts();
      setSystemTime(new Date("2030-12-17T10:00:00+01:00"));
      const replay = await callIn(continuation);
      expect(replay.text).toBe(first.text);
      expect(puts()).toBe(deposes);
    });

    /*
     * Revue de la PR 1664 sur d2724f5 : une demande déjà tranchée par la personne (refusée, ou faite
     * par elle) laisse passer la porte, qui rend sa propre réponse, même après la fin de l'entrée.
     */
    for (const [decision, attendu, jour] of [
      ["deny", "The person declined this action", "19"],
      ["handled", "The person did this themselves", "20"],
    ] as const)
      test(`${decision} avant la fin, rejoué après : la réponse de la personne, pas le refus de date`, async () => {
        const rappel = {
          ...RAPPEL,
          title: `Rappel tranché (${decision})`,
          start: `2030-12-${jour}T09:00:00+01:00`,
          end: `2030-12-${jour}T09:30:00+01:00`,
        };
        const avantPuts = puts();
        const continuation = inConversation("create_reminder", rappel);
        expect((await settled(callIn(continuation))).error).toBeInstanceOf(
          HeadlessToolSuspension,
        );
        const [request] = await cardsFor(continuation);
        if (!request) throw new Error("le rappel n'a pas été soumis");
        if (decision === "deny")
          await service.decide(aliceId, request.id, decision);
        // Une écriture d'agenda n'est confiée à la personne que par une règle qui la lui remet :
        // la décision `handled` est posée telle que `decide` l'écrit pour une remise (#1658).
        else
          await database
            .update(approvalRequests)
            .set({
              status: "approved",
              decision: "handled",
              decidedAt: new Date(),
            })
            .where(eq(approvalRequests.id, request.id));
        const refusDeDate = async () =>
          (await trail()).filter(
            (row) =>
              row.eventType === "mcp.call_rejected" &&
              ["before_approval_read", "after_approval_read"].includes(
                String((row.payload as { refusal?: string }).refusal),
              ),
          ).length;
        const avantRefus = await refusDeDate();
        setSystemTime(new Date(`2030-12-${jour}T10:00:00+01:00`));
        const rejoue = await settled(callIn(continuation));
        const texte =
          rejoue.error instanceof Error
            ? rejoue.error.message
            : JSON.stringify(rejoue.value);
        expect(texte).toContain(attendu);
        expect(texte).not.toContain("Cette entrée finit le");
        expect(await refusDeDate()).toBe(avantRefus);
        expect(puts()).toBe(avantPuts);
      });

    test("validé avant la fin, repris après : refusé après l'accord, rien n'est écrit", async () => {
      const rappel = {
        ...RAPPEL,
        title: "Transmettre la grille",
        start: "2030-12-18T09:00:00+01:00",
        end: "2030-12-18T09:30:00+01:00",
      };
      const avantPuts = puts();
      const continuation = inConversation("create_reminder", rappel);
      expect((await settled(callIn(continuation))).error).toBeInstanceOf(
        HeadlessToolSuspension,
      );
      const [request] = await cardsFor(continuation);
      if (!request) throw new Error("le rappel n'a pas été soumis");
      await service.decide(aliceId, request.id, "allow_once");
      setSystemTime(new Date("2030-12-18T10:00:00+01:00"));
      const { error } = await settled(callIn(continuation));
      expect(error).toBeInstanceOf(PluginRefusedError);
      expect((error as Error).message).toContain(
        "Cette entrée finit le 2030-12-18T09:30+01:00 et il est 2030-12-18T10:00+01:00",
      );
      expect((error as Error).message).toContain(
        "L'accord donné sur la carte ne suffit plus",
      );
      expect((error as Error).message).not.toContain("ni soumis");
      expect(puts()).toBe(avantPuts);
      const refus = (await trail()).filter(
        (row) =>
          row.eventType === "mcp.call_rejected" &&
          (row.payload as { refusal?: string }).refusal ===
            "after_approval_read",
      );
      expect(refus.length).toBeGreaterThan(0);
    });
  });

  test("un agenda en lecture seule : refusé avant la carte, aucune carte, rien d'écrit", async () => {
    const avantPuts = puts();
    const continuation = inConversation("create_reminder", {
      ...RAPPEL,
      calendar: "service",
    });
    const { error } = await settled(callIn(continuation));
    expect(error).toBeInstanceOf(PluginRefusedError);
    expect((error as Error).message).toContain("read only");
    expect((error as Error).message).toContain("BEGIN:VCALENDAR");
    expect(await cardsFor(continuation)).toEqual([]);
    expect(puts()).toBe(avantPuts);
  });

  test("l'agenda retiré par l'administrateur : l'accès d'Alice est révoqué dans le coffre", async () => {
    const avant = await database
      .select({ revokedAt: credentials.revokedAt })
      .from(credentials)
      .where(
        and(
          eq(credentials.provider, COFFRE_AGENDA.provider),
          eq(credentials.keyId, aliceId),
        ),
      );
    expect(avant).toEqual([{ revokedAt: null }]);
    await store.removeServer(serverId, "admin@example.test");
    const apres = await database
      .select({ revokedAt: credentials.revokedAt })
      .from(credentials)
      .where(
        and(
          eq(credentials.provider, COFFRE_AGENDA.provider),
          eq(credentials.keyId, aliceId),
        ),
      );
    expect(apres).toHaveLength(1);
    expect(apres[0]?.revokedAt).toBeInstanceOf(Date);
  });
});
