// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  setSystemTime,
  spyOn,
  test,
} from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { createAgentProfileStore } from "../src/agents/profile-store";
import { ALWAYS_ASK_REASON } from "../src/approvals/always-ask";
import { createApprovedActionExecutor } from "../src/approvals/execute";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalContinuation,
  ApprovalRefusedError,
  approvalPreview,
  parseApprovalContinuation,
  withApprovalContext,
} from "../src/approvals/types";
import { createAuditStore } from "../src/audit";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  auditEvents,
  credentials,
  mcpServers,
  mcpTools,
  mcpUserCredentials,
  pluginGrants,
  teamBotConsents,
  teamBotPublications,
  users,
  workItems,
} from "../src/db/schema";
import { catalogueEntry } from "../src/plugins/catalogue";
import * as microsoftGraph from "../src/plugins/microsoft-graph";
import { exchangeRefreshTokenOverHttp } from "../src/plugins/plugin-store/model";
import { createPluginStore, PluginRefusedError } from "../src/plugins/store";
import { grantedTools, vendorAnswer } from "../src/plugins/tools";
import {
  createTeamBots,
  TEAM_BOT_CONSENT_MARKER,
} from "../src/team-bots/team-bots";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { startFakeMicrosoft } from "./support/fake-microsoft";
import {
  demandesRetirees,
  demandesTranchees,
  reprisesEnFile,
} from "./support/reprises-en-file";

/**
 * Microsoft 365 de bout en bout dans le magasin de connecteurs, contre une vraie base et un faux
 * Microsoft (Graph et Entra) qui tourne sur la machine.
 *
 * Ce qui est réel : le coffre chiffré, le choix du jeton de la personne qui demande, l'échange du
 * jeton de rafraîchissement par HTTP et sa rotation, l'adaptateur Graph, la porte d'approbation et sa
 * base, l'audit. Ce qui est simulé : les deux hôtes de Microsoft, dont les adresses sont remplacées
 * au dernier moment, après avoir vérifié que le code allait bien vers `login.microsoftonline.com`
 * et `graph.microsoft.com`.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const ENCRYPTION_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const TENANT = "8f3c1a2b-4d5e-4f60-9a7b-0c1d2e3f4a5b";
const serverId = "microsoft-365";
const suite = randomUUID().slice(0, 8);
const botId = `m365_bot_${suite}`;
const aliceId = `m365_alice_${suite}`;
const brunoId = `m365_bruno_${suite}`;
const camilleId = `m365_camille_${suite}`;
const people = [aliceId, brunoId, camilleId];
const CLIENT = { clientId: `client-${suite}`, clientSecret: `secret-${suite}` };
const TOOLS = [
  "list_recent_mail",
  "read_mail",
  "list_events",
  "create_draft",
  "create_event",
  "save_file_to_computer",
] as const;

const ALICE_SECRET_LINE = "Le budget 2027 reste confidentiel jusqu'au comité.";
const nomBudget = "budget-vote-2026.csv";
const budget = await Bun.file(
  new URL(
    `../../docs/guide/exemples/execution-budget/${nomBudget}`,
    import.meta.url,
  ),
).bytes();
const fichier = { driveId: "b!Finances", itemId: "01BUDGET" };
const routine = { kind: "routine" as const, id: `routine-budget-${suite}` };
const disque = new Map<string, Uint8Array>();
const fake = startFakeMicrosoft({
  eventWebLink: (id) =>
    `https://outlook.office365.com/owa/?itemid=${encodeURIComponent(id)}&exvsurl=1&path=/calendar/item`,
  mailboxes: {
    alice: {
      messages: [
        {
          id: "AAMkAlice-1=",
          subject: "Budget 2027",
          from: "direction@example.test",
          to: ["alice@example.test"],
          body: ALICE_SECRET_LINE,
          receivedDateTime: "2026-12-02T08:00:00Z",
          folderId: "inbox-alice",
        },
      ],
      events: [
        {
          id: "cal-deja-la",
          subject: "Comité déjà prévu",
          start: "2030-12-10T09:00:00Z",
          end: "2030-12-10T10:00:00Z",
        },
      ],
      files: [
        { ...fichier, name: nomBudget, mimeType: "text/csv", content: budget },
      ],
    },
    camille: {
      messages: [],
      files: [],
      events: [
        {
          id: "cal-1",
          subject: "Bilan de Camille",
          start: "2026-12-08T10:00:00Z",
          end: "2026-12-08T11:00:00Z",
        },
      ],
    },
    bruno: {
      messages: [
        {
          id: "AAMkBruno-1=",
          subject: "Planning des congés",
          from: "rh@example.test",
          to: ["bruno@example.test"],
          body: "Merci de poser vos congés avant vendredi.",
          receivedDateTime: "2026-12-02T09:00:00Z",
          folderId: "inbox-bruno",
        },
      ],
      events: [],
      files: [],
    },
  },
});

/** Les adresses d'échange que le code a demandées, avant qu'on les tourne vers le faux Entra. */
const tokenUrls: string[] = [];

const approvals = createApprovalStore(database);
const service = createApprovalService(approvals);

const store = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore: createAuditStore(database),
  credentials: createCredentialStore(database),
  encryptionKey: ENCRYPTION_KEY,
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
  approvalGate: (candidate) => service.gate(candidate),
  mayReadForApproval: service.mayReadForApproval,
  prepareComputerFile: async (appel) => {
    expect(appel).toMatchObject({
      actorId: aliceId,
      botId,
      initiator: routine,
    });
    return async (name, bytes) => {
      const path = `/workspace/${name}`;
      disque.set(path, bytes);
      return {
        path,
        size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      };
    };
  },
  // Le vrai adaptateur, vers le faux Graph : seule l'adresse change.
  callVendor: (connection, toolName, args) => {
    expect(connection.url).toBe("https://graph.microsoft.com/v1.0");
    return microsoftGraph.callTool(
      { ...connection, url: fake.graphUrl },
      toolName,
      args,
    );
  },
  // Le vrai échange HTTP, vers le faux Entra : seule l'adresse change.
  exchangeRefreshToken: (input) => {
    tokenUrls.push(input.tokenUrl);
    return exchangeRefreshTokenOverHttp({ ...input, tokenUrl: fake.tokenUrl });
  },
});

/** Les serveurs où chacun a connecté son propre compte, lus comme `index.ts` les lit. */
const teamBots = createTeamBots({
  database,
  connectedServers: async (userId) =>
    new Set(
      (await store.connectionsFor(userId)).map(
        (connection) => connection.serverId,
      ),
    ),
});
const profiles = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const teamBotIds: string[] = [];

let tenantBefore: string | undefined;
let serverExisted = false;
let clientBefore: string | null = null;

/** Ce que la base garde pour une personne : ses lignes de coffre, révoquées comprises. */
async function vaultRowsOf(userId: string) {
  return database
    .select({ id: credentials.id, revokedAt: credentials.revokedAt })
    .from(credentials)
    .where(
      and(
        eq(credentials.kind, "mcp_user_token"),
        eq(credentials.provider, serverId),
        eq(credentials.keyId, userId),
      ),
    );
}

async function trail() {
  return database
    .select({ eventType: auditEvents.eventType, payload: auditEvents.payload })
    .from(auditEvents)
    .where(eq(sql<string>`${auditEvents.payload} ->> 'bot'`, botId))
    .orderBy(asc(auditEvents.createdAt));
}

const call = (
  actorId: string,
  toolName: string,
  args: Record<string, unknown> = {},
  extra: { credentialActorId?: string } = {},
) =>
  store.callTool({
    ref: `${serverId}/${toolName}`,
    args,
    botId,
    actorId,
    ...extra,
  });

/** Un appel dans une conversation, comme le fait un Bot : la porte d'approbation y a son contexte. */
function inConversation(
  toolName: string,
  args: Record<string, unknown>,
): ApprovalContinuation {
  return {
    runId: randomUUID(),
    threadId: `m365-${suite}-${randomUUID()}`,
    toolCallId: randomUUID(),
    toolName: `mcp__${serverId}__${toolName}`,
    args,
    messages: [
      { id: "u1", role: "user", content: "Cale un point budget mardi à 9 h." },
    ],
    state: {},
    context: [],
    forwardedProps: {},
  };
}

const callIn = (actorId: string, continuation: ApprovalContinuation) =>
  withApprovalContext(continuation, () =>
    call(
      actorId,
      continuation.toolName.split("__")[2] ?? "",
      continuation.args as Record<string, unknown>,
    ),
  );

const settled = <T>(promise: Promise<T>) =>
  promise.then(
    (value) => ({ value, error: undefined as unknown }),
    (error: unknown) => ({ value: undefined, error }),
  );

/** #1658 : une invitation dont la fin est passée est refusée avant la carte ; celle-ci est à venir. */
const INVITATION = {
  subject: "Point budget",
  start: "2030-12-09T09:00:00Z",
  end: "2030-12-09T09:30:00Z",
  attendees: ["directrice@example.test"],
};

/*
 * #2138 : la lecture d'avant la carte passe par l'adaptateur lui-même, à l'adresse de Graph. Seule
 * l'adresse change, comme pour `callVendor` : rien ne sort des tests.
 */
const fetchDOrigine = globalThis.fetch;
const GRAPH = "https://graph.microsoft.com/v1.0";

beforeAll(async () => {
  globalThis.fetch = Object.assign(
    (input: string | URL | Request, init?: RequestInit) => {
      const adresse = input instanceof Request ? input.url : String(input);
      return adresse.startsWith(GRAPH)
        ? fetchDOrigine(`${fake.graphUrl}${adresse.slice(GRAPH.length)}`, init)
        : fetchDOrigine(input, init);
    },
    { preconnect: fetchDOrigine.preconnect },
  );
  tenantBefore = process.env.MICROSOFT_365_TENANT_ID;
  process.env.MICROSOFT_365_TENANT_ID = TENANT;

  await database
    .insert(agents)
    .values({ id: botId, name: botId, type: "remote_ag_ui", configuration: {} })
    .onConflictDoNothing();
  for (const id of people) {
    await database
      .insert(users)
      .values({
        id,
        email: `${id}@example.test`,
        name: id,
        emailVerified: true,
      })
      .onConflictDoNothing();
  }

  const [existing] = await database
    .select({ id: mcpServers.id, credentialId: mcpServers.credentialId })
    .from(mcpServers)
    .where(eq(mcpServers.id, serverId));
  serverExisted = existing !== undefined;
  clientBefore = existing?.credentialId ?? null;
  await database
    .insert(mcpServers)
    .values({
      id: serverId,
      title: "Microsoft 365",
      vendor: "Microsoft",
      url: "https://graph.microsoft.com/v1.0",
      provenance: "first-party",
    })
    .onConflictDoNothing();

  const entry = catalogueEntry(serverId);
  if (!entry) throw new Error("microsoft-365 is not in the catalogue");
  for (const name of TOOLS) {
    await database
      .insert(mcpTools)
      .values({
        serverId,
        name,
        vendorName: name,
        description: name,
        inputSchema: {},
        effect: entry.writeTools?.includes(name) ? "write" : "read",
      })
      .onConflictDoNothing();
    await database
      .insert(pluginGrants)
      .values({ kind: "mcp", ref: `${serverId}/${name}`, agentId: botId })
      .onConflictDoNothing();
  }

  await store.registerOAuthClient({ serverId, client: CLIENT, by: aliceId });
  await store.recordConnection({
    serverId,
    userId: aliceId,
    refreshToken: fake.issueRefreshToken("alice"),
    scope:
      "offline_access Mail.Read Mail.ReadWrite Calendars.ReadWrite Files.Read.All",
  });
});

afterAll(async () => {
  globalThis.fetch = fetchDOrigine;
  if (tenantBefore === undefined) delete process.env.MICROSOFT_365_TENANT_ID;
  else process.env.MICROSOFT_365_TENANT_ID = tenantBefore;

  await database
    .delete(mcpUserCredentials)
    .where(
      and(
        eq(mcpUserCredentials.serverId, serverId),
        inArray(mcpUserCredentials.userId, people),
      ),
    );
  // Le pointeur vers le client d'abord : la clé étrangère refuse de supprimer ce qu'il nomme.
  await database
    .update(mcpServers)
    .set({ credentialId: null })
    .where(eq(mcpServers.id, serverId));
  const mine = [
    ...(await vaultRowsOf(aliceId)),
    ...(await vaultRowsOf(brunoId)),
    ...(await vaultRowsOf(camilleId)),
    ...(await database
      .select({ id: credentials.id })
      .from(credentials)
      .where(
        and(
          eq(credentials.kind, "mcp_oauth_client"),
          eq(credentials.provider, serverId),
          sql`${credentials.metadata} ->> 'clientId' = ${CLIENT.clientId}`,
        ),
      )),
  ].map((row) => row.id);
  if (mine.length)
    await database.delete(credentials).where(inArray(credentials.id, mine));
  if (clientBefore) {
    const [survivor] = await database
      .select({ id: credentials.id })
      .from(credentials)
      .where(eq(credentials.id, clientBefore));
    if (survivor) {
      await database
        .update(mcpServers)
        .set({ credentialId: clientBefore })
        .where(eq(mcpServers.id, serverId));
    }
  }
  await database
    .delete(teamBotConsents)
    .where(inArray(teamBotConsents.userId, people));
  if (teamBotIds.length) {
    await database
      .delete(teamBotPublications)
      .where(inArray(teamBotPublications.agentId, teamBotIds));
    await database
      .delete(pluginGrants)
      .where(inArray(pluginGrants.agentId, teamBotIds));
    await database
      .delete(agentProfiles)
      .where(inArray(agentProfiles.agentId, teamBotIds));
    await database.delete(agents).where(inArray(agents.id, teamBotIds));
  }
  await database.delete(pluginGrants).where(eq(pluginGrants.agentId, botId));
  if (!serverExisted) {
    await database.delete(mcpTools).where(eq(mcpTools.serverId, serverId));
    await database.delete(mcpServers).where(eq(mcpServers.id, serverId));
  }
  /*
   * Escouade (#371) : « Autoriser une fois » met en file une reprise (`approval.resume`), que ce
   * fichier fait lui-même par `service.resume`. Laissée, elle restait dans la file sans sa demande, et
   * la boucle de reprise d'une autre suite la prenait avant les siennes (`tasks.integration.test.ts`).
   * Relue par les demandes du fichier, avant que la suppression des personnes ne les emporte (#327).
   */
  const tranchees = await demandesTranchees(database, people);
  // Un retrait met aussi une reprise en file, sans décision (#355) : le fichier n'en fait aucun.
  const retirees = await demandesRetirees(database, people);
  const enFile = await reprisesEnFile(database, tranchees);
  await database
    .delete(workItems)
    .where(
      and(
        eq(workItems.kind, "approval.resume"),
        inArray(sql<string>`${workItems.payload} ->> 'ownerUserId'`, people),
      ),
    );
  const laissees = await reprisesEnFile(database, tranchees);
  await database.delete(agents).where(eq(agents.id, botId));
  await database.delete(users).where(inArray(users.id, people));
  // Le pool fermé en dernier, après les requêtes de nettoyage (`database-pool-closing.test.ts`).
  await database.$client.close();
  fake.stop();
  /*
   * Toutes les vérifications à la fois (#375) : un échec n'en cache pas un autre.
   * - La décision du fichier a mis sa reprise en file (la vérification porte donc sur quelque
   *   chose), et aucune n'y reste.
   * - Aucun test n'a envoyé quoi que ce soit, par aucun chemin.
   */
  expect({
    decisions: tranchees.length > 0,
    retirees,
    enFile,
    laissees,
    envois: fake.sendingRequests(),
  }).toEqual({
    decisions: true,
    retirees: [],
    enFile: tranchees,
    laissees: [],
    envois: [],
  });
});

describe("chacun sa boîte, avec son propre jeton", () => {
  test("une personne qui n'a pas connecté son compte est refusée avant le réseau", async () => {
    const before = {
      graph: fake.requests.length,
      entra: fake.tokenRequests.length,
    };
    const { error } = await settled(call(brunoId, "list_recent_mail"));
    expect(error).toBeInstanceOf(PluginRefusedError);
    // Ni le jeton d'Alice, ni celui du déploiement : rien n'est parti.
    expect(fake.tokenRequests.length).toBe(before.entra);
    expect(fake.requests.length).toBe(before.graph);
  });

  test("#1044 : même agenda sans connexion, puis changement de droits, révocation et reconnexion", async () => {
    const ref = `${serverId}/list_events`;
    const start = "2026-12-07T08:00:00Z";
    const end = "2026-12-12T18:00:00Z";
    let depenses = 0;
    async function tour() {
      const outils = await grantedTools({
        store,
        botId,
        actorId: camilleId,
        credentialActorFor: async () => camilleId,
        spendOneTimeConsent: async () => {
          depenses++;
        },
      });
      const lecture = outils.find((outil) => outil.ref === ref);
      if (!lecture) throw new Error("Lecture de l'agenda absente");
      return lecture;
    }
    const avant = (await trail()).length;
    const graph = fake.requests.length;
    const entra = fake.tokenRequests.length;
    const agenda = await tour();
    const [premier, second] = await Promise.all([
      agenda.execute({ start, end }),
      agenda.execute({ end, start }),
    ]);
    expect(premier).toStartWith("Refused. [connect-app]");
    expect(second).toStartWith("Refused. La connexion");
    expect(second).not.toContain("[connect-app]");
    expect(await agenda.execute({ start, end })).toBe(second);
    expect(depenses).toBe(1);
    const refus = (await trail())
      .slice(avant)
      .filter((ligne) => ligne.eventType === "mcp.call_rejected");
    expect(refus).toHaveLength(2);
    for (const ligne of refus)
      expect(ligne.payload).toMatchObject({
        actor: camilleId,
        tool: "list_events",
        refusal: "connection_unchanged",
        decision: { carriedOut: false },
      });
    // Les autres demandes et un tour neuf ont leur propre carte.
    expect(
      await agenda.execute({ start, end: "2026-12-10T18:00:00Z" }),
    ).toStartWith("Refused. [connect-app]");
    expect(await (await tour()).execute({ start, end })).toStartWith(
      "Refused. [connect-app]",
    );
    const contexte = inConversation("list_events", { start, end });
    const dansLeTour = (runId: string) =>
      withApprovalContext(
        { ...contexte, runId, toolCallId: randomUUID() },
        () => agenda.execute({ start, end }),
      );
    expect(await dansLeTour(contexte.runId)).toStartWith(
      "Refused. [connect-app]",
    );
    expect(await dansLeTour(contexte.runId)).toBe(second);
    expect(await dansLeTour(randomUUID())).toStartWith(
      "Refused. [connect-app]",
    );
    await store.revoke("mcp", ref, botId, aliceId);
    try {
      expect(await agenda.execute({ start, end })).toContain(
        "has not been given",
      );
    } finally {
      await store.grant("mcp", ref, botId, aliceId);
    }
    expect(await agenda.execute({ start, end })).toStartWith(
      "Refused. [connect-app]",
    );
    const connecter = () =>
      store.recordConnection({
        serverId,
        userId: camilleId,
        refreshToken: fake.issueRefreshToken("camille"),
        scope: "offline_access Calendars.ReadWrite",
      });
    await connecter();
    const [jeton] = await vaultRowsOf(camilleId);
    if (!jeton) throw new Error("Connexion de test absente");
    await createCredentialStore(database).revoke(jeton.id);
    // Le premier refus était une absence. Un retrait est un autre motif.
    expect(await agenda.execute({ start, end })).toContain(
      "access was withdrawn",
    );
    const depensees = depenses;
    expect(await agenda.execute({ start, end })).toBe(second);
    expect(depenses).toBe(depensees);
    expect(fake.requests.length).toBe(graph);
    expect(fake.tokenRequests.length).toBe(entra);
    await connecter();
    expect(await agenda.execute({ start, end })).toContain("Bilan de Camille");
    expect(fake.tokenRequests.length).toBe(entra + 1);
    expect(fake.requests.slice(graph).map((requete) => requete.owner)).toEqual([
      "camille",
    ]);
    expect(depenses).toBe(depensees + 1);
    expect(JSON.stringify((await trail()).slice(avant))).not.toContain(
      "Bilan de Camille",
    );
  });

  test("#1044 : un 403 de Graph bloque seulement la même lecture, sur la même connexion et dans le même tour", async () => {
    const ref = `${serverId}/list_events`;
    const start = "2026-12-07T08:00:00Z";
    const end = "2026-12-12T18:00:00Z";
    let depenses = 0;
    async function agendaDe(actorId: string) {
      const outils = await grantedTools({
        store,
        botId,
        actorId,
        credentialActorFor: async () => actorId,
        spendOneTimeConsent: async () => {
          depenses++;
        },
      });
      const lecture = outils.find((outil) => outil.ref === ref);
      if (!lecture) throw new Error("Lecture de l'agenda absente");
      return lecture;
    }
    const connecter = () =>
      store.recordConnection({
        serverId,
        userId: camilleId,
        refreshToken: fake.issueRefreshToken("camille"),
        scope: "offline_access Calendars.ReadWrite",
      });
    await connecter();
    const avant = (await trail()).length;
    const graph = fake.requests.length;
    const entra = fake.tokenRequests.length;
    const agenda = await agendaDe(camilleId);
    const contexte = inConversation("list_events", { start, end });
    const lire = (args = { start, end }, runId = contexte.runId) =>
      withApprovalContext(
        { ...contexte, args, runId, toolCallId: randomUUID() },
        () => agenda.execute(args),
      );
    const memePeriode = {
      start: "2026-12-07T09:00:00+01:00",
      end: "2026-12-12T13:00:00-05:00",
    };
    // Le texte peut faire croire à une panne. Seul le statut HTTP fait foi.
    fake.answerCalendarWith({ status: 403, message: "Service Unavailable" });
    try {
      const [premier, second, simultane] = await Promise.all([
        lire(),
        lire({ end, start }),
        lire(memePeriode),
      ]);
      expect(premier).toContain("(403)");
      expect(second).toStartWith("Refused. Microsoft 365");
      expect(second).not.toContain("Service Unavailable");
      expect(simultane).toBe(second);
      expect(await lire({ start: memePeriode.start, end })).toBe(second);
      expect(await lire()).toBe(second);
      expect(depenses).toBe(1);
      expect(fake.requests.length).toBe(graph + 1);
      expect(fake.tokenRequests.length).toBe(entra + 1);
      const lignes = (await trail()).slice(avant);
      expect(lignes.map((ligne) => ligne.eventType)).toEqual([
        "mcp.call_failed",
        "mcp.call_rejected",
        "mcp.call_rejected",
        "mcp.call_rejected",
        "mcp.call_rejected",
      ]);
      for (const ligne of lignes.slice(1))
        expect(ligne.payload).toMatchObject({
          actor: camilleId,
          tool: "list_events",
          refusal: "calendar_access_denied",
          decision: { carriedOut: false },
        });
      await store.revoke("mcp", ref, botId, aliceId);
      try {
        expect(await lire()).toContain("has not been given");
      } finally {
        await store.grant("mcp", ref, botId, aliceId);
      }
      expect(await lire()).toBe(second);
      expect(await lire({ start, end: "2026-12-10T18:00:00Z" })).toContain(
        "(403)",
      );
      expect(await lire({ start, end }, randomUUID())).toContain("(403)");
      expect(await (await agendaDe(aliceId)).execute({ start, end })).toContain(
        "(403)",
      );
      expect(fake.requests.length).toBe(graph + 4);
      expect(fake.tokenRequests.length).toBe(entra + 4);
      expect(depenses).toBe(4);
    } finally {
      fake.answerCalendarWith();
    }
    await connecter();
    expect(await lire()).toContain("Bilan de Camille");
    expect(fake.requests.length).toBe(graph + 5);
    expect(fake.tokenRequests.length).toBe(entra + 5);
    expect(depenses).toBe(5);
    // Seul le refus de Graph est commun à ces deux formes. Un succès ne doit
    // pas court-circuiter les droits d'une demande écrite autrement.
    await store.revoke("mcp", ref, botId, aliceId);
    try {
      expect(await lire(memePeriode)).toContain("has not been given");
    } finally {
      await store.grant("mcp", ref, botId, aliceId);
    }
    expect(await lire(memePeriode)).toContain("Bilan de Camille");
    expect(await lire({ start: "invalide", end })).toContain(
      "start and end must be ISO 8601",
    );
    expect(fake.requests.length).toBe(graph + 6);
  });

  test("#1044 : le délai de l’agenda ne se paie qu’une fois par période, connexion et tour", async () => {
    const ref = `${serverId}/list_events`;
    const args = { start: "2026-12-07T08:00:00Z", end: "2026-12-12T18:00:00Z" };
    const contexte = inConversation("list_events", args);
    let depenses = 0;
    const outils = await grantedTools({
      store,
      botId,
      actorId: aliceId,
      credentialActorFor: async () => aliceId,
      spendOneTimeConsent: async () => {
        depenses++;
      },
    });
    const agenda = outils.find((outil) => outil.ref === ref);
    if (!agenda) throw new Error("Lecture de l'agenda absente");
    const lire = (periode = args, runId = contexte.runId) =>
      withApprovalContext(
        { ...contexte, args: periode, runId, toolCallId: randomUUID() },
        () => agenda.execute(periode),
      );
    const avant = (await trail()).length;
    const graph = fake.requests.length;
    const entra = fake.tokenRequests.length;
    // Déclencher le délai de Graph dès l’arrivée du GET local, sans
    // raccourcir le délai du jeton ni attendre 30 secondes sur la machine.
    const delai = new AbortController();
    const timeout = AbortSignal.timeout;
    const horloge = spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
      ms === 30_000 ? delai.signal : timeout(ms),
    );
    fake.answerCalendarWith(() => {
      delai.abort(new DOMException("Délai", "TimeoutError"));
      return new Response(null, { status: 504 });
    });
    try {
      const [premier, second] = await Promise.all([
        lire(),
        lire({ ...args, start: "2026-12-07T09:00:00+01:00" }),
      ]);
      expect(premier).toContain("délai de lecture");
      expect(premier).toContain("Propose une trame");
      expect(second).toContain("déjà dépassé le délai");
      expect(second).not.toContain("a déjà refusé");
      expect(await lire()).toBe(second);
      expect(depenses).toBe(1);
      expect(fake.requests.length).toBe(graph + 1);
      expect(fake.tokenRequests.length).toBe(entra + 1);
      const lignes = (await trail()).slice(avant);
      expect(lignes.map((ligne) => ligne.eventType)).toEqual([
        "mcp.call_failed",
        "mcp.call_rejected",
        "mcp.call_rejected",
      ]);
      for (const ligne of lignes.slice(1))
        expect(ligne.payload).toMatchObject({
          refusal: "calendar_timeout",
          decision: { carriedOut: false },
        });
    } finally {
      fake.answerCalendarWith();
      horloge.mockRestore();
    }
    await store.revoke("mcp", ref, botId, aliceId);
    try {
      expect(await lire()).toContain("has not been given");
    } finally {
      await store.grant("mcp", ref, botId, aliceId);
    }
    expect(await lire({ ...args, end: "2026-12-10T18:00:00Z" })).toContain(
      'source="connector result"',
    );
    // Autre tour sur la même période. Sa lecture réussie ne doit pas
    // servir au contrôle de reconnexion ci-dessous (autre écriture ISO).
    expect(
      await lire({ ...args, end: "2026-12-12T19:00:00+01:00" }, randomUUID()),
    ).toContain('source="connector result"');
    expect(await lire()).toContain("déjà dépassé le délai");
    await store.recordConnection({
      serverId,
      userId: aliceId,
      refreshToken: fake.issueRefreshToken("alice"),
      scope:
        "offline_access Mail.Read Mail.ReadWrite Calendars.ReadWrite Files.Read.All",
    });
    expect(await lire()).toContain('source="connector result"');
    expect(fake.requests.length).toBe(graph + 4);
    expect(fake.tokenRequests.length).toBe(entra + 4);
  });

  test("#1044 : une erreur temporaire qui cite un 403 ne bloque pas la lecture suivante", async () => {
    const outils = await grantedTools({ store, botId, actorId: aliceId });
    const lecture = outils.find(
      (outil) => outil.ref === `${serverId}/list_events`,
    );
    if (!lecture) throw new Error("Lecture de l'agenda absente");
    const args = { start: "2026-12-07T08:00:00Z", end: "2026-12-12T18:00:00Z" };
    const avant = fake.tokenRequests.length;
    fake.answerCalendarWith({
      status: 503,
      message: "Délai de lecture dépassé, accès refusé (403).",
    });
    try {
      expect(await lecture.execute(args)).toContain("(503)");
    } finally {
      fake.answerCalendarWith();
    }
    expect(await lecture.execute(args)).toContain('source="connector result"');
    expect(fake.tokenRequests.length).toBe(avant + 2);
  });

  test("Alice lit sa boîte, avec son jeton, par l'annuaire configuré", async () => {
    const result = await call(aliceId, "list_recent_mail");
    expect(result.isError).toBe(false);
    expect(result.text).toContain("Budget 2027");
    expect(result.text).not.toContain("Planning des congés");
    expect(tokenUrls.at(-1)).toBe(
      `https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`,
    );
    const exchange = fake.tokenRequests.at(-1);
    expect(exchange?.get("client_id")).toBe(CLIENT.clientId);
    expect(exchange?.get("refresh_token")).toStartWith("refresh-alice-");
    expect(fake.requests.at(-1)?.owner).toBe("alice");
    // Le jeton ne revient jamais au modèle.
    expect(result.text).not.toMatch(/access-|refresh-/);
  });

  test("Bruno, une fois connecté, lit la sienne et jamais celle d'Alice", async () => {
    await store.recordConnection({
      serverId,
      userId: brunoId,
      refreshToken: fake.issueRefreshToken("bruno"),
      scope: "offline_access Mail.Read",
    });
    const result = await call(brunoId, "list_recent_mail");
    expect(result.text).toContain("Planning des congés");
    expect(result.text).not.toContain("Budget 2027");
    expect(fake.tokenRequests.at(-1)?.get("refresh_token")).toStartWith(
      "refresh-bruno-",
    );

    // Le message d'Alice, demandé par Bruno avec son propre jeton : Graph ne le trouve pas.
    const crossed = await call(brunoId, "read_mail", {
      messageId: "AAMkAlice-1=",
    });
    expect(crossed.isError).toBe(true);
    expect(crossed.text).not.toContain(ALICE_SECRET_LINE);
  });

  test("le jeton de rafraîchissement tourne, et le nouveau est gardé chiffré", async () => {
    const first = await call(aliceId, "list_recent_mail");
    const presentedFirst = fake.tokenRequests.at(-1)?.get("refresh_token");
    const second = await call(aliceId, "list_recent_mail");
    const presentedSecond = fake.tokenRequests.at(-1)?.get("refresh_token");
    // Le faux Entra oublie le jeton présenté : le second appel ne passe que si le coffre a gardé
    // celui que le premier échange a rendu.
    expect(first.isError).toBe(false);
    expect(second.isError).toBe(false);
    expect(presentedSecond).not.toBe(presentedFirst);
    // Une seule ligne vivante pour Alice, et elle est chiffrée : aucun jeton en clair dans la base.
    expect(
      (await vaultRowsOf(aliceId)).filter((row) => row.revokedAt === null),
    ).toHaveLength(1);
    const [stored] = await database
      .select({ value: credentials.encryptedValue })
      .from(credentials)
      .where(
        and(
          eq(credentials.kind, "mcp_user_token"),
          eq(credentials.provider, serverId),
          eq(credentials.keyId, aliceId),
        ),
      );
    expect(String(stored?.value)).not.toContain("refresh-alice-");
  });

  test("un appel qui nommerait le compte d'une autre personne est refusé avant le réseau", async () => {
    // Ce que ferait un Bot d'équipe publié, s'il prenait le compte de son propriétaire.
    const before = {
      graph: fake.requests.length,
      entra: fake.tokenRequests.length,
    };
    const { error } = await settled(
      call(brunoId, "list_recent_mail", {}, { credentialActorId: aliceId }),
    );
    expect(error).toBeInstanceOf(PluginRefusedError);
    expect((error as Error).message).toContain(
      "only works with your own account",
    );
    expect(fake.tokenRequests.length).toBe(before.entra);
    expect(fake.requests.length).toBe(before.graph);
    const refused = (await trail()).filter(
      (row) =>
        (row.payload as { refusal?: string }).refusal ===
        "another_persons_account",
    );
    expect(refused).toHaveLength(1);
    expect(refused[0]?.payload).toMatchObject({
      actor: brunoId,
      tool: "list_recent_mail",
    });
  });

  test("sans annuaire nommé, le connecteur refuse avant le réseau plutôt que d'appeler /common", async () => {
    const before = fake.tokenRequests.length;
    process.env.MICROSOFT_365_TENANT_ID = "common";
    try {
      const { error } = await settled(call(aliceId, "list_recent_mail"));
      expect(error).toBeInstanceOf(PluginRefusedError);
      expect((error as Error).message).toContain("isn't set up yet");
    } finally {
      process.env.MICROSOFT_365_TENANT_ID = TENANT;
    }
    expect(fake.tokenRequests.length).toBe(before);
  });

  test("l'audit garde qui, quoi et les identifiants, jamais le contenu ni le jeton", async () => {
    const result = await call(aliceId, "read_mail", {
      messageId: "AAMkAlice-1=",
    });
    expect(result.text).toContain(ALICE_SECRET_LINE);
    const rows = (await trail()).filter(
      (row) =>
        row.eventType === "mcp.call_succeeded" &&
        (row.payload as { tool?: string }).tool === "read_mail",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.payload).toMatchObject({
      actor: aliceId,
      reachedAs: aliceId,
      server: serverId,
      tool: "read_mail",
      effect: "read",
      identifiers: { messageId: "AAMkAlice-1=", folderId: "inbox-alice" },
    });
    for (const row of await trail()) {
      const written = JSON.stringify(row.payload);
      expect(written).not.toContain(ALICE_SECRET_LINE);
      expect(written).not.toContain("Budget 2027");
      expect(written).not.toMatch(
        /access-alice|refresh-alice|access-bruno|refresh-bruno/,
      );
    }
  });
});

/*
 * Escouade (#472) : le refus que Microsoft 365 rapporte arrive au registre (`failure` de
 * `mcp.call_failed`) tel que le modèle le lit. La phrase de Graph y suit la règle du détail d'une
 * erreur à la source (`graph()`), et le registre ne la repasse pas : un connecteur d'Escouade a déjà
 * échappé ce qu'il recopie (`reportedFailureForTheTrail`).
 */
describe("le refus que Microsoft 365 rapporte, au registre (#472)", () => {
  const refusDeGraph = async (phrase: string) => {
    fake.answerNotFoundWith(phrase);
    const avant = (await trail()).length;
    try {
      const result = await call(aliceId, "read_mail", {
        messageId: "AAMkInconnu=",
      });
      const failed = (await trail())
        .slice(avant)
        .filter((row) => row.eventType === "mcp.call_failed");
      return { result, failed };
    } finally {
      fake.answerNotFoundWith(undefined);
    }
  };

  test("une phrase qui porte une adresse : ni le modèle ni le registre ne la lisent", async () => {
    const { result, failed } = await refusDeGraph(
      "Access denied. Grant consent at https://consentement.exemple.test/adminconsent?client_id=client-de-l-adresse then retry.",
    );
    // Le code de Graph suit le statut, et rend la cause sans l'adresse (#519).
    const dit = "Microsoft 365 refused this request (404, ErrorItemNotFound).";
    expect(result).toMatchObject({ isError: true, text: dit });
    expect(failed.map((row) => row.payload)).toEqual([
      expect.objectContaining({ failure: dit }),
    ]);
    expect(JSON.stringify(failed)).not.toContain("client-de-l-adresse");
  });

  test("une phrase sans adresse : le registre la garde telle que le modèle la lit, échappée une seule fois", async () => {
    const { result, failed } = await refusDeGraph("Item [Budget] not found.");
    const dit =
      "Microsoft 365 refused this request (404, ErrorItemNotFound): Item \\[Budget\\] not found.";
    expect(result).toMatchObject({ isError: true, text: dit });
    expect(failed.map((row) => row.payload)).toEqual([
      expect.objectContaining({ failure: dit }),
    ]);
  });
});

describe("un Bot d'équipe ne prête jamais la boîte de son propriétaire", () => {
  test("un collègue passe par son propre compte, avec son accord, jamais par celui du propriétaire", async () => {
    // Alice crée le Bot, un administrateur lui donne Microsoft 365, Alice le publie à l'équipe.
    // Alice et Bruno ont tous deux connecté leur compte.
    const { id: teamBot } = await profiles.create(
      { id: aliceId, role: "user" },
      {
        name: `Assistant ${suite}`,
        title: "Assistant",
        roleDescription: "Prépare les réunions.",
        visibility: "private",
      },
    );
    teamBotIds.push(teamBot);
    const ref = `${serverId}/list_recent_mail`;
    await database
      .insert(pluginGrants)
      .values({ kind: "mcp", ref, agentId: teamBot });
    await teamBots.publish({ id: aliceId, role: "user" }, teamBot, {
      audience: "team",
      emails: [],
      groups: [],
    });

    // Sans son accord, Bruno se voit demander de prêter SON compte : jamais celui d'Alice.
    const asked = await settled(
      teamBots.credentialActorFor(brunoId, teamBot)(ref),
    );
    expect(asked.error).toBeInstanceOf(PluginRefusedError);
    expect((asked.error as Error).message).toStartWith(TEAM_BOT_CONSENT_MARKER);
    expect(
      await (await teamBots.unaskedOwnAccount(brunoId, teamBot))?.(ref),
    ).toBe(false);

    await teamBots.consent(
      { id: brunoId, role: "user" },
      teamBot,
      serverId,
      "allow_always",
    );
    expect(await teamBots.credentialActorFor(brunoId, teamBot)(ref)).toBe(
      brunoId,
    );
    expect(
      await (await teamBots.unaskedOwnAccount(brunoId, teamBot))?.(ref),
    ).toBe(true);
    // Alice, elle, passe par le sien, comme sur n'importe quel Bot à elle.
    expect(await teamBots.credentialActorFor(aliceId, teamBot)(ref)).toBe(
      aliceId,
    );

    // La fiche du connecteur dit la même chose à Bruno : c'est son compte.
    const inspected = await store.inspectApp({
      app: serverId,
      agentId: teamBot,
      userId: brunoId,
      composioConfigured: false,
    });
    expect(inspected?.access.accountHolder).toBe("you");

    // Et l'appel lit la boîte de Bruno.
    const result = await store.callTool({
      ref,
      args: {},
      botId: teamBot,
      actorId: brunoId,
      credentialActorId: await teamBots.credentialActorFor(
        brunoId,
        teamBot,
      )(ref),
    });
    expect(result.text).toContain("Planning des congés");
    expect(result.text).not.toContain("Budget 2027");
  });
});

test("une tâche programmée dépose le fichier de sa connexion directe et le registre identifie la source", async () => {
  const nom = "save_file_to_computer";
  const ref = `${serverId}/${nom}`;
  const offerts = () =>
    grantedTools({ store, botId, actorId: aliceId, initiator: routine });
  const outil = (await offerts()).find((outil) => outil.ref === ref);
  if (!outil)
    throw new Error(
      "Le dépôt Microsoft 365 manque parmi les outils de la tâche.",
    );
  const contexte = {
    ...inConversation(nom, fichier),
    initiator: routine,
    messages: [],
  };
  const recu = {
    path: `/workspace/${nomBudget}`,
    size: budget.length,
    sha256: createHash("sha256").update(budget).digest("hex"),
  };
  const avant = fake.requests.length;
  const resultat = await withApprovalContext(contexte, () =>
    outil.execute(fichier),
  );
  expect(resultat).toBe(
    vendorAnswer({ isError: false, text: JSON.stringify(recu) }),
  );
  expect(disque.get(recu.path)).toEqual(budget);
  expect(fake.requests.slice(avant).map((r) => r.owner)).toEqual([
    "alice",
    "alice",
  ]);
  const lignes = await database
    .select()
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.targetId, ref),
        eq(auditEvents.eventType, "mcp.call_succeeded"),
        eq(auditEvents.initiatorId, routine.id),
      ),
    );
  expect(lignes).toHaveLength(1);
  expect(lignes[0]).toMatchObject({
    initiatorKind: "routine",
    payload: {
      actor: aliceId,
      bot: botId,
      tool: nom,
      effect: "write",
      identifiers: { file: "b!Finances/01BUDGET" },
    },
  });
  expect(JSON.stringify(lignes)).not.toContain("Total voté");
  await database
    .delete(pluginGrants)
    .where(and(eq(pluginGrants.ref, ref), eq(pluginGrants.agentId, botId)));
  try {
    expect((await offerts()).map((outil) => outil.ref)).not.toContain(ref);
  } finally {
    await database
      .insert(pluginGrants)
      .values({ kind: "mcp", ref, agentId: botId });
  }
});

describe("l'invitation passe par la personne, à chaque fois", () => {
  test("une invitation aux horaires tronqués est refusée avant la carte et avant tout échange de jeton", async () => {
    const before = {
      graph: fake.requests.length,
      entra: fake.tokenRequests.length,
    };
    const continuation = inConversation("create_event", {
      ...INVITATION,
      start: "2026-12-08T00:00:00.100Z",
      end: "2026-12-08T00:00:00.900Z",
    });
    const { error } = await settled(callIn(aliceId, continuation));
    expect(error).toBeInstanceOf(PluginRefusedError);
    expect(String(error)).toContain("whole seconds");
    expect(
      (await approvals.list(aliceId)).filter(
        (row) => row.action.toolCallId === continuation.toolCallId,
      ),
    ).toEqual([]);
    expect(fake.requests.length).toBe(before.graph);
    expect(fake.tokenRequests.length).toBe(before.entra);
  });

  test("refusée tant que la personne n'a pas validé, envoyée après « Autoriser une fois »", async () => {
    const continuation = inConversation("create_event", INVITATION);
    const before = {
      graph: fake.requests.length,
      entra: fake.tokenRequests.length,
    };
    const { error } = await settled(callIn(aliceId, continuation));
    expect(error).toBeInstanceOf(HeadlessToolSuspension);
    // Rien n'est écrit. #2138 : une seule requête avant la carte, la lecture de l'agenda de la
    // personne sur le créneau demandé, pour ne pas inscrire deux fois le même événement.
    expect(fake.tokenRequests.length).toBeLessThanOrEqual(before.entra + 1);
    expect(fake.requests.slice(before.graph)).toEqual([
      expect.objectContaining({
        method: "GET",
        path: "/me/calendarView",
        owner: "alice",
      }),
    ]);
    expect(fake.createdEvents).toEqual([]);

    const [request] = (await approvals.list(aliceId)).filter(
      (row) => row.action.toolCallId === continuation.toolCallId,
    );
    if (!request) throw new Error("the invitation was not put to the person");
    expect(request.action.policy).toMatchObject({
      behaviour: "ask",
      source: "safety",
      kind: "sending",
      closed: true,
      reason: ALWAYS_ASK_REASON,
    });

    // Ni « Toujours autoriser » ni « Pour cette conversation » : la base les refuse.
    for (const decision of ["allow_always", "allow_conversation"] as const) {
      const refused = await settled(
        service.decide(aliceId, request.id, decision),
      );
      expect(refused.error).toBeInstanceOf(ApprovalRefusedError);
    }
    expect(fake.createdEvents).toEqual([]);

    expect(
      (await service.decide(aliceId, request.id, "allow_once")).status,
    ).toBe("approved");
    await service.resume(aliceId, request.id, {
      validate: (action) =>
        service.validateReentry(action, () =>
          callIn(aliceId, parseApprovalContinuation(action.continuation)),
        ),
      execute: (action) =>
        callIn(aliceId, parseApprovalContinuation(action.continuation)),
      continue: async () => undefined,
    });
    expect(fake.createdEvents).toHaveLength(1);
    expect(fake.createdEvents[0]?.owner).toBe("alice");
    expect(approvalPreview(request.action.args)).toMatchObject({
      start: INVITATION.start,
      end: INVITATION.end,
    });
    expect(fake.createdEvents[0]?.body).toMatchObject({
      start: { dateTime: "2030-12-09T09:00:00", timeZone: "UTC" },
      end: { dateTime: "2030-12-09T09:30:00", timeZone: "UTC" },
      subject: "Point budget",
    });
  });

  /*
   * Escouade (#104) : l'aperçu des validations coupe une liste au-delà de vingt éléments, alors que
   * le connecteur admet cinquante adresses. Une invitation que la carte d'Escouade ne montrerait pas
   * en entier est refusée avant elle : la personne ne valide jamais une liste d'invités coupée.
   */
  test("vingt invités arrivent sur la carte ; au-delà, l'invitation est refusée avant elle", async () => {
    const guests = (count: number) =>
      Array.from({ length: count }, (_, i) => `invite${i}@example.test`);
    const twenty = inConversation("create_event", {
      ...INVITATION,
      attendees: guests(20),
    });
    expect((await settled(callIn(aliceId, twenty))).error).toBeInstanceOf(
      HeadlessToolSuspension,
    );

    const before = {
      graph: fake.requests.length,
      entra: fake.tokenRequests.length,
    };
    for (const args of [
      { ...INVITATION, attendees: guests(21) },
      // Avec des invités, le texte de l'invitation part chez eux : coupé, il serait validé sans être lu.
      { ...INVITATION, body: "x".repeat(2001) },
    ]) {
      const continuation = inConversation("create_event", args);
      const { error } = await settled(callIn(aliceId, continuation));
      expect(error).toBeInstanceOf(PluginRefusedError);
      expect(String(error)).toContain("Refused before asking the person");
      expect(
        (await approvals.list(aliceId)).filter(
          (row) => row.action.toolCallId === continuation.toolCallId,
        ),
      ).toEqual([]);
    }
    expect(fake.requests.length).toBe(before.graph);
    expect(fake.tokenRequests.length).toBe(before.entra);
    expect(
      (await trail()).filter(
        (row) =>
          row.eventType === "mcp.call_rejected" &&
          (row.payload as { refusal?: string }).refusal === "not_shown_whole",
      ),
    ).toHaveLength(2);

    // Sans invités, l'événement ne part chez personne : un long texte reste soumis, pas refusé.
    for (const attendees of [undefined, []]) {
      const { error } = await settled(
        callIn(
          aliceId,
          inConversation("create_event", {
            ...INVITATION,
            attendees,
            body: "x".repeat(2001),
          }),
        ),
      );
      expect(error).toBeInstanceOf(HeadlessToolSuspension);
    }
    expect(fake.createdEvents).toHaveLength(1);
  });

  test("l'invitation suivante est soumise de nouveau, même après une validation", async () => {
    const { error } = await settled(
      callIn(aliceId, inConversation("create_event", INVITATION)),
    );
    expect(error).toBeInstanceOf(HeadlessToolSuspension);
    expect(fake.createdEvents).toHaveLength(1);
  });

  test("sans « Demander avant les modifications », le brouillon passe et l'invitation reste soumise", async () => {
    await service.setPreferences(aliceId, { enabled: false });
    const drafted = await callIn(
      aliceId,
      inConversation("create_draft", {
        to: ["directrice@example.test"],
        subject: "Point budget",
        body: "Bonjour, je vous propose mardi 9 h.",
      }),
    );
    expect(drafted.isError).toBe(false);
    expect(fake.drafts.at(-1)?.owner).toBe("alice");

    const { error } = await settled(
      callIn(aliceId, inConversation("create_event", INVITATION)),
    );
    expect(error).toBeInstanceOf(HeadlessToolSuspension);
    expect(fake.createdEvents).toHaveLength(1);
  });
  test("#2138, un événement déjà dans l'agenda est refusé avant la carte, sauf un second demandé", async () => {
    const dejaLa = {
      subject: "Comité déjà prévu",
      start: "2030-12-10T09:00:00Z",
      end: "2030-12-10T10:00:00Z",
      attendees: ["directrice@example.test"],
    };
    const cartes = async (toolCallId: string) =>
      (await approvals.list(aliceId)).filter(
        (row) => row.action.toolCallId === toolCallId,
      );
    const premier = inConversation("create_event", dejaLa);
    const refus = await settled(callIn(aliceId, premier));
    expect(refus.error).toBeInstanceOf(PluginRefusedError);
    expect(String(refus.error)).toContain("est déjà dans l'agenda Outlook");
    expect(await cartes(premier.toolCallId)).toEqual([]);

    const second = inConversation("create_event", {
      ...dejaLa,
      duplicateAccepted: true,
    });
    expect((await settled(callIn(aliceId, second))).error).toBeInstanceOf(
      HeadlessToolSuspension,
    );
    expect(await cartes(second.toolCallId)).toHaveLength(1);
    expect(fake.createdEvents).toHaveLength(1);

    // Un collègue IA qui n'a pas le droit de lire l'agenda n'en apprend rien : la carte vient.
    const lecture = and(
      eq(pluginGrants.ref, "microsoft-365/list_events"),
      eq(pluginGrants.agentId, botId),
    );
    const retires = await database
      .delete(pluginGrants)
      .where(lecture)
      .returning();
    expect(retires).toHaveLength(1);
    try {
      const avant = fake.requests.length;
      const sansDroit = inConversation("create_event", dejaLa);
      expect((await settled(callIn(aliceId, sansDroit))).error).toBeInstanceOf(
        HeadlessToolSuspension,
      );
      expect(await cartes(sansDroit.toolCallId)).toHaveLength(1);
      expect(fake.requests.length).toBe(avant);
    } finally {
      await database.insert(pluginGrants).values(retires);
    }
  });

  // #1270. Les deux chemins d'exécution gardent la preuve sur la seule carte
  // de la personne, même si le serveur reprend après l'écriture du résultat.
  for (const mode of ["direct", "reprise"] as const) {
    test(`#1270, un créneau personnel relu sans deuxième écriture (${mode})`, async () => {
      const before = fake.createdEvents.length;
      const turn = inConversation("create_event", {
        ...INVITATION,
        attendees: [],
      });
      expect((await settled(callIn(aliceId, turn))).error).toBeInstanceOf(
        HeadlessToolSuspension,
      );
      const card = (await approvals.list(aliceId)).find(
        (row) => row.action.toolCallId === turn.toolCallId,
      );
      if (!card) throw new Error("Créneau non soumis.");
      await service.decide(aliceId, card.id, "allow_once");
      expect(fake.createdEvents.length).toBe(before);
      const execute = createApprovedActionExecutor({
        sourceFor: async () => ({ channelId: "test" }),
        gate: (candidate) => service.gate(candidate),
        computerTools: async () => [],
        hostTools: () => [],
        callTool: (input) => store.callTool(input),
        answer: vendorAnswer,
        privateShareToolRef: "openbot/private_share",
        refusalMarker: "REFUSED:",
        personInitiator: { kind: "person" },
        coordinationCall: async () => null,
        credentialActorFor: async (id) => id,
        spendOneTimeConsent: async () => {},
      });
      if (mode === "direct") {
        const first = await callIn(aliceId, turn);
        expect(first.isError).toBe(false);
        expect((await callIn(aliceId, turn)).text).toBe(first.text);
      } else {
        const resume = () =>
          service.resume(aliceId, card.id, {
            validate: (action) =>
              service.validateReentry(action, () => execute(action)),
            execute,
            continue: async ({ result }) => {
              expect(result.content).toContain("Event created");
              expect(result.content).not.toContain('"host":');
            },
          });
        await resume();
        await resume();
        // L'appel initial peut aussi revenir après la reprise du serveur.
        const replay = await callIn(aliceId, turn);
        expect(replay.isError).toBe(false);
        expect(vendorAnswer(replay)).toContain("Event created");
      }
      const restored = createApprovalService(createApprovalStore(database));
      const find = async (owner: string) =>
        (await restored.inbox(owner)).requests.find(
          (row) => row.id === card.id,
        );
      expect(await find(brunoId)).toBeUndefined();
      expect(await find(aliceId)).toMatchObject({
        status: "completed",
        result: {
          event: {
            id: fake.createdEvents[before]?.id,
            host: "outlook.office365.com",
          },
        },
      });
      expect(fake.createdEvents.slice(before).map((row) => row.owner)).toEqual([
        "alice",
      ]);
    });
  }

  /*
   * #1658 (revue de la PR 1664) : `readBeforeApproval` repasse à chaque appel, avant la porte. Une
   * invitation déjà faite, rejouée après sa fin, n'est pas refusée pour sa date : la porte rend ce
   * qui a été fait. Validée avant la fin et reprise après, elle est refusée après l'accord.
   */
  describe("une fin passée depuis (#1658)", () => {
    const APRES_LA_FIN = new Date("2030-12-09T10:00:00Z");
    afterEach(() => setSystemTime());

    test("#1270 rejoué après la fin : le reçu, pas un refus, et une seule écriture", async () => {
      const before = fake.createdEvents.length;
      const turn = inConversation("create_event", {
        ...INVITATION,
        attendees: [],
      });
      expect((await settled(callIn(aliceId, turn))).error).toBeInstanceOf(
        HeadlessToolSuspension,
      );
      const card = (await approvals.list(aliceId)).find(
        (row) => row.action.toolCallId === turn.toolCallId,
      );
      if (!card) throw new Error("Créneau non soumis.");
      await service.decide(aliceId, card.id, "allow_once");
      const first = await callIn(aliceId, turn);
      expect(first.isError).toBe(false);
      const refusAvant = (await trail()).filter(
        (row) => row.eventType === "mcp.call_rejected",
      ).length;
      setSystemTime(APRES_LA_FIN);
      const replay = await callIn(aliceId, turn);
      expect(replay.text).toBe(first.text);
      expect(fake.createdEvents.length).toBe(before + 1);
      expect(
        (await trail()).filter((row) => row.eventType === "mcp.call_rejected")
          .length,
      ).toBe(refusAvant);
    });

    test("refusée avant la fin, rejouée après : le refus de la personne, pas le refus de date", async () => {
      const before = fake.createdEvents.length;
      const turn = inConversation("create_event", {
        ...INVITATION,
        attendees: [],
      });
      expect((await settled(callIn(aliceId, turn))).error).toBeInstanceOf(
        HeadlessToolSuspension,
      );
      const card = (await approvals.list(aliceId)).find(
        (row) => row.action.toolCallId === turn.toolCallId,
      );
      if (!card) throw new Error("Créneau non soumis.");
      await service.decide(aliceId, card.id, "deny");
      const refusDeDate = async () =>
        (await trail()).filter(
          (row) =>
            row.eventType === "mcp.call_rejected" &&
            ["before_approval_read", "after_approval_read"].includes(
              String((row.payload as { refusal?: string }).refusal),
            ),
        ).length;
      const avantRefus = await refusDeDate();
      setSystemTime(APRES_LA_FIN);
      const rejoue = await settled(callIn(aliceId, turn));
      const texte =
        rejoue.error instanceof Error
          ? rejoue.error.message
          : JSON.stringify(rejoue.value);
      expect(texte).toContain("The person declined this action");
      expect(texte).not.toContain("Cette entrée finit le");
      expect(await refusDeDate()).toBe(avantRefus);
      expect(fake.createdEvents.length).toBe(before);
    });

    test("validée avant la fin, reprise après : refusée après l'accord, rien n'est écrit", async () => {
      const before = fake.createdEvents.length;
      const turn = inConversation("create_event", {
        ...INVITATION,
        attendees: [],
      });
      expect((await settled(callIn(aliceId, turn))).error).toBeInstanceOf(
        HeadlessToolSuspension,
      );
      const card = (await approvals.list(aliceId)).find(
        (row) => row.action.toolCallId === turn.toolCallId,
      );
      if (!card) throw new Error("Créneau non soumis.");
      await service.decide(aliceId, card.id, "allow_once");
      setSystemTime(APRES_LA_FIN);
      const { error } = await settled(callIn(aliceId, turn));
      expect(error).toBeInstanceOf(PluginRefusedError);
      expect((error as Error).message).toContain(
        "Cette entrée finit le 2030-12-09T09:30Z et il est 2030-12-09T10:00Z",
      );
      expect((error as Error).message).toContain(
        "L'accord donné sur la carte ne suffit plus",
      );
      expect((error as Error).message).not.toContain("ni soumis");
      expect(fake.createdEvents.length).toBe(before);
      const refus = (await trail()).filter(
        (row) =>
          row.eventType === "mcp.call_rejected" &&
          (row.payload as { refusal?: string }).refusal ===
            "after_approval_read",
      );
      expect(refus.length).toBeGreaterThan(0);
    });
  });
});

/*
 * #367, point 6, revue de la PR 384 : la carte montre le brouillon tel qu'il s'écrira. Une règle
 * d'Alice soumet `create_draft` à la carte, pour le collègue IA de ce test seulement. Les barres
 * obliques recopiées d'un champ échappé sont retirées avant la carte (`readBeforeApproval`), y
 * compris celle d'un chemin `C:\Users\<nom>` que le modèle écrit lui-même : la personne le voit sur
 * la carte, et Graph reçoit exactement ce qu'elle a validé.
 */
describe("un brouillon soumis : la carte montre ce que Graph reçoit (#367, point 6)", () => {
  test("le sujet et le corps de la carte sont ceux du brouillon écrit, barres obliques retirées avant elle", async () => {
    // Un collègue IA à lui, à qui seul la règle s'applique ; retiré à la fin (ses droits avec lui).
    const botCarte = `${botId}_carte`;
    await database
      .insert(agents)
      .values({
        id: botCarte,
        name: botCarte,
        type: "remote_ag_ui",
        configuration: {},
      })
      .onConflictDoNothing();
    await database
      .insert(pluginGrants)
      .values({
        kind: "mcp",
        ref: `${serverId}/create_draft`,
        agentId: botCarte,
      })
      .onConflictDoNothing();
    await service.createRule(aliceId, {
      botId: botCarte,
      toolRef: `${serverId}/create_draft`,
      effect: "*",
      scope: "*",
      behaviour: "ask",
    });
    const appel = (continuation: ApprovalContinuation) =>
      withApprovalContext(continuation, () =>
        store.callTool({
          ref: `${serverId}/create_draft`,
          args: continuation.args as Record<string, unknown>,
          botId: botCarte,
          actorId: aliceId,
        }),
      );
    try {
      const continuation = inConversation("create_draft", {
        to: ["directrice@example.test"],
        subject: "Re: \\[EXT\\] Budget R\\&D \\<v2>",
        body: "Le fichier est dans C:\\Users\\<votre nom>\\Documents, et sur \\\\serveur\\partage.",
      });
      const avant = fake.drafts.length;
      const { error } = await settled(appel(continuation));
      expect(error).toBeInstanceOf(HeadlessToolSuspension);
      expect(fake.drafts.length).toBe(avant);
      const [request] = (await approvals.list(aliceId)).filter(
        (row) => row.action.toolCallId === continuation.toolCallId,
      );
      if (!request)
        throw new Error("le brouillon n'a pas été soumis à la personne");
      // Ce que la carte montre : l'aperçu des arguments que la porte a reçus.
      const carte = approvalPreview(request.action.args) as {
        to: string[];
        subject: string;
        body: string;
      };
      expect(carte).toEqual({
        to: ["directrice@example.test"],
        subject: "Re: [EXT] Budget R&D <v2>",
        body: "Le fichier est dans C:\\Users<votre nom>\\Documents, et sur \\\\serveur\\partage.",
      });

      expect(
        (await service.decide(aliceId, request.id, "allow_once")).status,
      ).toBe("approved");
      await service.resume(aliceId, request.id, {
        validate: (action) =>
          service.validateReentry(action, () =>
            appel(parseApprovalContinuation(action.continuation)),
          ),
        execute: (action) =>
          appel(parseApprovalContinuation(action.continuation)),
        continue: async () => undefined,
      });
      expect(fake.drafts).toHaveLength(avant + 1);
      expect(fake.drafts.at(-1)?.owner).toBe("alice");
      expect(fake.drafts.at(-1)?.body).toMatchObject({
        subject: carte.subject,
        body: { contentType: "Text", content: carte.body },
      });
    } finally {
      await database.delete(agents).where(eq(agents.id, botCarte));
    }
  });
});
