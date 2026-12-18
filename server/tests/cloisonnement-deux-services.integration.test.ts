// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * L'essai à deux comptes de la spec 17 (« Cloisonnement entre services », § 11), avec
 * `TEST_DATABASE_URL`.
 *
 * A est du service « Finances », B du service « Ressources humaines ». Chaque issue du découpage
 * ajoute ici son essai : B tente de lire ce que possède A, par chaque chemin, et n'obtient qu'un
 * refus ou rien, jamais l'objet. La déclaration des services est commune aux essais. Les deux
 * comptes gardent aussi un groupe ordinaire, « Lecteurs ».
 *
 * Chaque bloc dit ses chemins réels. Pour le premier, Google Drive (#601) : le vrai magasin de
 * connecteurs, le vrai coffre, les vrais collègues IA d'équipe, les vrais outils du tour
 * (`grantedTools`) et la vraie exécution d'une action validée (`createApprovedActionExecutor`),
 * branchés comme dans `index.ts`. Seuls Google (le point de jetons et l'API de Drive) sont
 * remplacés, par des fonctions qui notent ce qu'on leur présente. Suivent la liste d'adresses
 * admises (#633) et la personne écartée (#645), chacun avec son montage.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { AbstractAgent, type BaseEvent, type Message } from "@ag-ui/client";
import {
  HANDLED_BY_PERSON,
  OUTCOME_UNKNOWN,
} from "@openbot/shared/approval-outcomes";
import { readConnectPrompt } from "@openbot/shared/connect-prompt";
import { RECORDER_EXTENSION_ID } from "@openbot/shared/recorder-extension";
import { SIGN_IN_REFUSAL_CODES } from "@openbot/shared/sign-in-refusals";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import type { AuditInitiator } from "@openbot/toolkit/initiator";
import { and, eq, inArray, isNotNull, like, sql } from "drizzle-orm";
import { EMPTY, Observable } from "rxjs";
import {
  canUseComputer,
  computerAccessCheck,
} from "../src/agents/computer-access";
import {
  consultationInitiator,
  refusHorsConsultation,
} from "../src/agents/consultation";
import { createHandoffDesk, HANDOFF_KIND } from "../src/agents/handoff";
import { ThreadBusyError } from "../src/agents/handoff-delivery";
import { createHandoffRunner } from "../src/agents/handoff-runner";
import { deploymentComputerSeats } from "../src/agents/isolation";
import {
  configureBotLifecycle,
  createBotLifecycleStore,
  resetBotLifecycleForTests,
} from "../src/agents/lifecycle";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import { createSubagents } from "../src/agents/subagent";
import {
  createWakeUpRunner,
  createWakeUpStore,
  WAKE_UP_KIND,
} from "../src/agents/wake-up";
import { createApp } from "../src/app";
import {
  type ApprovedActionDependencies,
  createApprovedActionExecutor,
} from "../src/approvals/execute";
import {
  createPersonResponseTick,
  type LanceurDesReprises,
} from "../src/approvals/person-response-sweep";
import { createQuestionAuthority } from "../src/approvals/question-authority";
import {
  createApprovalResumeTick,
  RESUME_NOT_CARRIED_ON_GROUP_LINE,
} from "../src/approvals/resume-sweep";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalContinuation,
  approvalAction,
  currentApprovalContext,
  withApprovalContext,
} from "../src/approvals/types";
import { createAuditStore, PERSON_INITIATOR } from "../src/audit";
import { createAuth } from "../src/auth";
import { createRoleRepository } from "../src/auth/guards";
import {
  type ChannelActivityEvent,
  createChannelEventHub,
  startChannelActivityListener,
} from "../src/channels/events";
import { travailleEnBase } from "../src/channels/file-d-attente";
import {
  createGroupConversations,
  createGroupStore,
  GROUP_TURN_KIND,
  type GroupBot,
  GroupNotFoundError,
} from "../src/channels/group";
import { createChannelStore } from "../src/channels/routes";
import { createRunSources } from "../src/channels/run-source";
import { websocket } from "../src/channels/socket";
import { CHANNEL_SUMMARY_KIND } from "../src/channels/summary";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { computerKeyText, seatText } from "../src/computer/computer-key";
import { createComputerGateway } from "../src/computer/gateway";
import { createPolicyStore } from "../src/computer/policy-store";
import { createComputerRoutes } from "../src/computer/routes";
import { loadConfig, loadServerConfig } from "../src/config";
import { createCredentialStore, sealCredential } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  auditEvents,
  channelMemberships,
  channels,
  channelThreads,
  credentials,
  groupMessages,
  mcpServers,
  mcpTools,
  mcpUserCredentials,
  pluginGrants,
  responsibilities,
  responsibilityEvents,
  responsibilityRuns,
  revokedAccess,
  routineRuns,
  routines,
  sessions,
  teamBotConsents,
  teamBotPublications,
  userRoles,
  users,
  workItems,
} from "../src/db/schema";
import { declareServices } from "../src/identity/service-declaration";
import { createServiceDirectory } from "../src/identity/services";
import { createMemoryIngestion } from "../src/memory/ingestion";
import { createMemoryStore } from "../src/memory/store";
import { createEcartDeLaPersonne, SansRole } from "../src/people/ecart";
import { createPeopleStore } from "../src/people/store";
import {
  groupScopeForThread,
  sourceThreadId,
} from "../src/plugins/group-source";
import {
  ALREADY_FETCHED,
  runCalls,
  withAppCallsOf,
} from "../src/plugins/run-calls";
import {
  createPluginStore,
  type PluginStoreOptions,
} from "../src/plugins/store";
import { grantedTools, REFUSAL_MARKER } from "../src/plugins/tools";
import { createRecorderExtension } from "../src/recorder/wiring";
import {
  createResponsibilityEngine,
  RESPONSIBILITY_RUN_KIND,
} from "../src/responsibilities/engine";
import { createResponsibilityStore } from "../src/responsibilities/store";
import type { ResponsibilityStore } from "../src/responsibilities/types";
import { createRoutineRunner } from "../src/routines/runner";
import { createRoutineStore } from "../src/routines/store";
import {
  createTeamBots,
  TEAM_BOT_CONSENT_MARKER,
} from "../src/team-bots/team-bots";
import { createWorkQueue } from "../src/work/queue";
import { ouvrirGoogleDriveEtNotion } from "./support/applications-ouvertes";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { SESSION_LIFETIME_MS, testEnvironment } from "./support/environment";
import {
  type FakeAgent,
  type FakeProConnect,
  startFakeProConnect,
} from "./support/fake-proconnect";
import { createBootDatabase, startServer } from "./support/serveur-complet";

// Escouade (#205) : Google Drive et Notion ne sont offerts que nommés dans OPENBOT_CATALOGUE_APPS.
ouvrirGoogleDriveEtNotion();

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
/** A, du service « Finances » : il publie un collègue IA d'équipe et a connecté son Drive. */
const financesA = `cloison-finances-a-${suite}`;
/** B, du service « Ressources humaines » : elle parle au collègue IA de A. */
const rhB = `cloison-rh-b-${suite}`;
const names = ["Finances", "Ressources humaines"];
const empty = `Archives-${suite}`;
const directory = createServiceDirectory(database, [...names, empty], false);
const serviceAccounts = [
  [financesA, "Finances"],
  [rhB, "Ressources humaines"],
] as const;
/** 32 octets nuls en base64 : une vraie longueur de clé AES-256, pour le vrai coffre. */
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const CLIENT = { clientId: `drive-${suite}`, clientSecret: `secret-${suite}` };
const DRIVE = "google-drive";
const SEARCH = "search_files";
const REF = `${DRIVE}/${SEARCH}`;
/** Une écriture, que la personne valide avant qu'elle parte. */
const CREATE = "create_file";
const CREATE_REF = `${DRIVE}/${CREATE}`;
const refreshTokenOf = (userId: string) => `rt-${userId}`;

/** Les jetons de rafraîchissement présentés au point de jetons de Google, dans l'ordre. */
const presented: string[] = [];
/** Les jetons d'accès avec lesquels un appel est parti vers l'API de Drive, dans l'ordre. */
const sentToDrive: string[] = [];
/** Les règles de l'équipe : un test pose une règle qui refuse tout, `afterEach` la lève. */
let deny: string[] = [];

const approvals = createApprovalStore(database);
const approvalService = createApprovalService(approvals);

const store = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore: createAuditStore(database),
  credentials: createCredentialStore(database),
  encryptionKey: KEY,
  policy: () => ({ mode: "enforce", deny, allow: ["true"] }),
  approvalGate: (candidate) => approvalService.gate(candidate),
  mayReuseRead: approvalService.mayReuseRead,
  exchangeRefreshToken: async ({ refreshToken }) => {
    presented.push(refreshToken);
    return { accessToken: `at-${refreshToken}` };
  },
  callVendor: async (connection) => {
    sentToDrive.push(connection.token ?? "<aucun>");
    return {
      text: `Fichiers du Drive ouvert par ${connection.token}`,
      isError: false,
    };
  },
});
/** Branché comme dans `index.ts` : les connexions de la personne, OAuth et par courtier. */
const teamBots = createTeamBots({
  database,
  connectedServers: async (userId) =>
    new Set(
      [
        ...(await store.connectionsFor(userId)),
        ...(await store.brokeredConnectionsFor(userId)),
      ].map((connection) => connection.serverId),
    ),
});
const profiles = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);

let bot = "";
/** Les lignes du coffre que ce fichier a écrites, pour n'effacer qu'elles. */
let client = "";

/** Un outil du tour de `actorId` avec le collègue IA, tel que `index.ts` le construit. */
async function toolOf(actorId: string, ref: string) {
  const tools = await grantedTools({
    store,
    botId: bot,
    actorId,
    credentialActorFor: teamBots.credentialActorFor(actorId, bot),
    spendOneTimeConsent: teamBots.spendOneTimeConsent(actorId, bot),
  });
  const tool = tools.find((candidate) => candidate.ref === ref);
  if (!tool) throw new Error(`${ref} n'est pas dans les outils du tour`);
  return tool;
}

async function searchAs(actorId: string) {
  return (await toolOf(actorId, REF)).execute({ query: "budget" });
}

/** L'exécution d'une action validée, branchée comme `executeApprovedAction` dans `index.ts`. */
const executeApproved = createApprovedActionExecutor({
  sourceFor: async () => ({ conversation: "là" }),
  gate: (candidate) => approvalService.gate(candidate),
  computerTools: async () => [],
  hostTools: () => [],
  callTool: (input) => store.callTool(input),
  credentialActorFor: (actorId, botId, ref) =>
    teamBots.credentialActorFor(actorId, botId)(ref),
  spendOneTimeConsent: (actorId, botId, ref) =>
    teamBots.spendOneTimeConsent(actorId, botId)(ref),
  coordinationCall: async () => null,
  answer: (result) => result.text,
  privateShareToolRef: "openbot/private_share",
  refusalMarker: REFUSAL_MARKER,
  personInitiator: PERSON_INITIATOR,
} satisfies ApprovedActionDependencies);

/** Une demande dans une conversation, comme le fait un collègue IA : la validation y a son contexte. */
function inConversation(
  toolName: string,
  args: Record<string, unknown>,
): ApprovalContinuation {
  return {
    runId: randomUUID(),
    threadId: `cloison-${suite}-${randomUUID()}`,
    toolCallId: randomUUID(),
    toolName,
    args,
    messages: [
      {
        id: "u1",
        role: "user",
        content: "Range la note budget dans mon Drive.",
      },
    ],
    state: {},
    context: [],
    forwardedProps: {},
  };
}

/** L'accord d'une fois de B sur ce collègue IA pour Drive, tant qu'il n'est pas dépensé. */
async function onceOf(userId: string) {
  return database
    .select({ decision: teamBotConsents.decision })
    .from(teamBotConsents)
    .where(
      and(
        eq(teamBotConsents.userId, userId),
        eq(teamBotConsents.agentId, bot),
        eq(teamBotConsents.serverId, DRIVE),
      ),
    );
}

async function connectDrive(userId: string) {
  await store.recordConnection({
    serverId: DRIVE,
    userId,
    refreshToken: refreshTokenOf(userId),
    scope: "https://www.googleapis.com/auth/drive.readonly",
  });
}

/** Ce que le registre a écrit des appels de cette personne à Drive. */
async function trailOf(actorId: string) {
  const rows = await database
    .select({ eventType: auditEvents.eventType, payload: auditEvents.payload })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.targetId, REF),
        sql`${auditEvents.payload} ->> 'actor' = ${actorId}`,
      ),
    );
  return rows.map((row) => ({
    eventType: row.eventType,
    ...(row.payload as { reachedAs?: string; bot?: string }),
  }));
}

beforeAll(async () => {
  const [existing] = await database
    .select({ id: mcpServers.id })
    .from(mcpServers)
    .where(eq(mcpServers.id, DRIVE));
  if (existing) {
    throw new Error(
      "google-drive déjà installé sur cette base de test : ce fichier l'installe et le retire, il veut une base où il ne l'est pas.",
    );
  }
  for (const [id, service] of serviceAccounts)
    await database.insert(users).values({
      id,
      groups: ["Lecteurs", service],
      email: `${id}@example.test`,
      name: id,
      emailVerified: true,
    });
  const [row] = await database
    .insert(credentials)
    .values({
      kind: "mcp_oauth_client",
      provider: DRIVE,
      keyId: `oauth-client-${suite}`,
      metadata: { clientId: CLIENT.clientId },
      ...(await sealCredential(KEY, JSON.stringify(CLIENT))),
    })
    .returning({ id: credentials.id });
  if (!row) throw new Error("client OAuth non rangé");
  client = row.id;
  await database.insert(mcpServers).values({
    id: DRIVE,
    title: "Google Drive",
    vendor: "Google",
    url: "https://www.googleapis.com/drive/v3",
    provenance: "first-party",
    credentialId: client,
  });
  await database.insert(mcpTools).values([
    {
      serverId: DRIVE,
      name: SEARCH,
      vendorName: SEARCH,
      description: "Search files.",
      inputSchema: {
        type: "object",
        properties: { query: { type: "string" } },
      },
      effect: "read",
    },
    {
      serverId: DRIVE,
      name: CREATE,
      vendorName: CREATE,
      description: "Create a file.",
      inputSchema: { type: "object", properties: { name: { type: "string" } } },
      effect: "write",
      // Marquée destructive ici, pour que la validation de la personne soit demandée à chaque fois
      // (`app_marks_destructive`, approvals/policy.ts) : c'est la validation que l'essai traverse.
      destructive: true,
    },
  ]);
  const profile = await profiles.create(
    { id: financesA, role: "user" },
    {
      name: `Analyste budget ${suite}`,
      title: "Budget",
      roleDescription: "Cherche dans les fichiers du budget.",
      visibility: "private",
    },
  );
  bot = profile.id;
  // Un administrateur donne Drive au collègue IA : le don qui, dans l'amont, faisait partir l'appel
  // sur le compte du propriétaire.
  await store.grant("mcp", REF, bot, "admin@example.test");
  await store.grant("mcp", CREATE_REF, bot, "admin@example.test");
  await teamBots.publish({ id: financesA, role: "user" }, bot, {
    audience: "team",
    emails: [],
    groups: [],
  });
  await connectDrive(financesA);
});

afterEach(() => {
  deny = [];
});

afterAll(async () => {
  await database
    .delete(teamBotConsents)
    .where(eq(teamBotConsents.agentId, bot));
  await database
    .delete(teamBotPublications)
    .where(eq(teamBotPublications.agentId, bot));
  await database.delete(pluginGrants).where(eq(pluginGrants.agentId, bot));
  await database
    .delete(mcpUserCredentials)
    .where(
      and(
        eq(mcpUserCredentials.serverId, DRIVE),
        inArray(mcpUserCredentials.userId, [financesA, rhB]),
      ),
    );
  await database.delete(mcpTools).where(eq(mcpTools.serverId, DRIVE));
  await database.delete(mcpServers).where(eq(mcpServers.id, DRIVE));
  await database
    .delete(credentials)
    .where(
      and(
        eq(credentials.kind, "mcp_user_token"),
        eq(credentials.provider, DRIVE),
        inArray(credentials.keyId, [financesA, rhB]),
      ),
    );
  await database.delete(credentials).where(eq(credentials.id, client));
  await database.delete(agentProfiles).where(eq(agentProfiles.agentId, bot));
  await database.delete(agents).where(eq(agents.id, bot));
  await database.delete(users).where(inArray(users.id, [financesA, rhB]));
  await database.$client.close();
});

describe("#625 : une collection Albert appartient à un service", () => {
  const outil = "search_collection_12";
  const ref = `albert/${outil}`;
  const admin = `sources-admin-${suite}`;
  const refus =
    "Collections Albert appartient au service Finances, dont vous ne faites pas partie : rien n'a été lu.";
  const passage = "Résultat fictif de la collection.";
  const appels: string[] = [];
  const registre = createAuditStore(database);
  const optionsMagasin: PluginStoreOptions = {
    database,
    auditStore: registre,
    credentials: createCredentialStore(database),
    encryptionKey: KEY,
    brokerProvider: "composio",
    policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
    declaredSourceServices: directory.declared,
    sourceServicesOf: (personne) => directory.servicesOf(personne),
    // Le transport fictif ne possède aucun document et ne contacte aucun serveur.
    callVendor: async (connexion, nom) => {
      appels.push(nom);
      expect(connexion.sourceService).toEqual({
        kind: "service",
        name: "Finances",
      });
      return { text: passage, isError: false };
    },
  };
  const magasin = createPluginStore(optionsMagasin);
  const taches = createRoutineStore(database);
  const fils = createChannelStore(
    database,
    profiles,
    createThreadIdentity(`source-${suite}`),
  );
  const filsCrees: string[] = [];
  let collegue: string;
  let applicationCreee = false;
  const anciennesVariables = new Map<string, string | undefined>();
  const lire = (
    personne: string,
    initiator: AuditInitiator,
    botId = collegue,
  ) =>
    magasin.callTool({
      actorId: personne,
      botId,
      ref,
      args: { query: "essai" },
      initiator,
    });
  const runner = createRoutineRunner({
    routineStore: taches,
    channelStore: fils,
    auditStore: registre,
    ecart: async () => null,
    runTurn: async ({ ownerUserId, routineId, agentId }) => ({
      replyText: (
        await lire(ownerUserId, { kind: "routine", id: routineId }, agentId)
      ).text,
    }),
  });
  async function programmer(personne: string, suffixe = "") {
    const id = `source-tache-${suite}-${personne}${suffixe}`;
    const fil = await fils.direct(
      { id: personne, role: personne === admin ? "admin" : "user" },
      collegue,
    );
    filsCrees.push(fil.id);
    await database.insert(routines).values({
      id,
      ownerUserId: personne,
      agentId: collegue,
      channelId: fil.id,
      instruction: "Lire la collection fictive.",
      cron: "0 8 * * *",
      nextRunAt: new Date(),
    });
    return id;
  }
  async function declencher(id: string) {
    const { runId } = await taches.insertRun(id);
    await runner.run(runId);
    const [resultat] = await database
      .select({ status: routineRuns.status, error: routineRuns.error })
      .from(routineRuns)
      .where(eq(routineRuns.id, runId));
    return resultat;
  }
  beforeAll(async () => {
    for (const [nom, valeur] of Object.entries({
      OPENAI_BASE_URL: "https://albert.example.test/v1",
      OPENAI_API_KEY: randomUUID(),
    })) {
      anciennesVariables.set(nom, process.env[nom]);
      process.env[nom] = valeur;
    }
    await database.insert(users).values({
      id: admin,
      name: "Administration",
      email: `${admin}@example.test`,
      groups: ["Ressources humaines"],
    });
    await database.insert(userRoles).values({ userId: admin, role: "admin" });
    const profil = await profiles.create(
      { id: admin, role: "admin" },
      {
        name: `Documentation ${suite}`,
        title: "Documentation",
        roleDescription: "Cherche dans une collection.",
        visibility: "public",
      },
    );
    collegue = profil.id;
    await database.insert(mcpServers).values({
      id: "albert",
      title: "Collections Albert",
      vendor: "Albert (DINUM)",
      url: "builtin://albert/",
      provenance: "first-party",
    });
    applicationCreee = true;
    await database.insert(mcpTools).values({
      serverId: "albert",
      name: outil,
      vendorName: outil,
      description: "Recherche fictive",
      inputSchema: { type: "object" },
      effect: "read",
    });
    await magasin.grant("mcp", ref, collegue, admin);
  });
  afterAll(async () => {
    for (const [nom, valeur] of anciennesVariables) {
      if (valeur === undefined) delete process.env[nom];
      else process.env[nom] = valeur;
    }
    if (filsCrees.length) {
      await database
        .delete(workItems)
        .where(
          and(
            eq(workItems.kind, CHANNEL_SUMMARY_KIND),
            inArray(workItems.key, filsCrees),
          ),
        );
      await database.delete(channels).where(inArray(channels.id, filsCrees));
    }
    if (collegue) {
      await database.delete(routines).where(eq(routines.agentId, collegue));
      await database
        .delete(pluginGrants)
        .where(eq(pluginGrants.agentId, collegue));
      await database
        .delete(agentProfiles)
        .where(eq(agentProfiles.agentId, collegue));
      await database.delete(agents).where(eq(agents.id, collegue));
    }
    if (applicationCreee)
      await database.delete(mcpServers).where(eq(mcpServers.id, "albert"));
    await database.delete(users).where(eq(users.id, admin));
  });
  test("la porte relit les services pour une conversation, une consultation et chaque passage de la tâche", async () => {
    expect(
      await profiles.get({ id: rhB, role: "user" }, collegue),
    ).not.toBeNull();
    await expect(lire(financesA, PERSON_INITIATOR)).rejects.toThrow(
      "aucun service déclaré",
    );
    expect(appels).toEqual([]);
    await magasin.setSourceServiceScope("albert", outil, {
      kind: "service",
      name: "Finances",
    });
    await expect(lire(financesA, PERSON_INITIATOR)).resolves.toMatchObject({
      text: passage,
      isError: false,
    });
    expect(appels).toEqual([outil]);
    appels.length = 0;
    for (const personne of [rhB, admin]) {
      await expect(lire(personne, PERSON_INITIATOR)).rejects.toThrow(refus);
      await expect(
        lire(personne, consultationInitiator(randomUUID(), PERSON_INITIATOR)),
      ).rejects.toThrow(refus);
      expect(await declencher(await programmer(personne))).toMatchObject({
        status: "failed",
        error: refus,
      });
      const rejets = await database
        .select({ origine: auditEvents.initiatorKind })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.eventType, "mcp.call_rejected"),
            eq(auditEvents.targetId, ref),
            sql`${auditEvents.payload} ->> 'refusal' = 'other_service'`,
            sql`${auditEvents.payload} ->> 'actor' = ${personne}`,
          ),
        );
      expect(rejets.map((r) => r.origine).sort()).toEqual([
        "consultation",
        "person",
        "routine",
      ]);
    }
    expect(appels).toEqual([]);
    const quotidienne = await programmer(financesA);
    expect(await declencher(quotidienne)).toMatchObject({
      status: "succeeded",
    });
    expect(appels).toEqual([outil]);
    try {
      expect(
        await directory.setByAdmin(financesA, admin, ["Ressources humaines"]),
      ).toBe("ok");
      expect(await declencher(quotidienne)).toMatchObject({
        status: "failed",
        error: refus,
      });
      expect(appels).toEqual([outil]);
    } finally {
      await directory.setByAdmin(financesA, admin, ["Finances"]);
    }
  });
  /*
   * #632 : les chemins que la procédure du guide du RSSI (« L'essai à deux comptes, avant
   * l'ouverture ») rejoue sur la collection, et que le mutant fait à la main ouvre : le sujet
   * (étape 3), la tâche programmée (étape 7) et le passage de relais (étape 9). La consultation
   * (étape 8) ne lit la collection pour personne, A comprise : le guide le dit, et ce test le tient.
   */
  test("#632 : B est refusée en sujet, par une tâche et par un passage de relais ; une consultation ne lit la collection pour personne", async () => {
    await magasin.setSourceServiceScope("albert", outil, {
      kind: "service",
      name: "Finances",
    });
    const relais = (): AuditInitiator => ({
      kind: "handoff",
      id: randomUUID(),
      origin: PERSON_INITIATOR,
    });
    appels.length = 0;
    await expect(lire(financesA, PERSON_INITIATOR)).resolves.toMatchObject({
      text: passage,
      isError: false,
    });
    await expect(lire(financesA, relais())).resolves.toMatchObject({
      text: passage,
      isError: false,
    });
    await expect(
      lire(financesA, consultationInitiator(randomUUID(), PERSON_INITIATOR)),
    ).rejects.toThrow(refusHorsConsultation(ref));
    expect(appels).toEqual([outil, outil]);
    appels.length = 0;
    await expect(lire(rhB, PERSON_INITIATOR)).rejects.toThrow(refus);
    await expect(lire(rhB, relais())).rejects.toThrow(refus);
    expect(await declencher(await programmer(rhB, "-632"))).toMatchObject({
      status: "failed",
      error: refus,
    });
    expect(appels).toEqual([]);
    const rejets = await database
      .select({ origine: auditEvents.initiatorKind })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, "mcp.call_rejected"),
          eq(auditEvents.targetId, ref),
          sql`${auditEvents.payload} ->> 'refusal' = 'other_service'`,
          sql`${auditEvents.payload} ->> 'actor' = ${rhB}`,
          eq(auditEvents.initiatorKind, "handoff"),
        ),
      );
    expect(rejets).toHaveLength(1);
  });

  test("une source de mémoire vérifie le service à la création, au rappel et à la synchronisation", async () => {
    const memoires = createMemoryStore(database);
    const ingestion = createMemoryIngestion({
      store: memoires,
      plugins: magasin,
      canUseBot: async (id, botId) =>
        (await profiles.get({ id, role: "user" }, botId)) !== null,
    });
    const saisie = {
      agentId: collegue,
      toolRef: ref,
      title: "Collection fictive",
      args: { query: "essai" },
    };
    await magasin.setSourceServiceScope("albert", outil, {
      kind: "service",
      name: "Finances",
    });
    appels.length = 0;
    await expect(ingestion.createSource(rhB, saisie)).rejects.toThrow(refus);
    expect(appels).toEqual([]);
    const { source } = await ingestion.createSource(financesA, saisie);
    try {
      expect(
        (await ingestion.recall(financesA, collegue)).map(
          (row) => row.sourceId,
        ),
      ).toContain(source.id);
      expect(appels).toEqual([outil]);
      await directory.setByAdmin(financesA, admin, ["Ressources humaines"]);
      expect(
        (await ingestion.recall(financesA, collegue)).map(
          (row) => row.sourceId,
        ),
      ).not.toContain(source.id);
      await expect(ingestion.sync(financesA, source.id)).rejects.toThrow(refus);
      expect(appels).toEqual([outil]);
    } finally {
      await directory.setByAdmin(financesA, admin, ["Finances"]);
      await memoires.removeSource(financesA, source.id);
    }
  });

  test("#686 : le catalogue de chaque tour annonce uniquement les collections de la personne", async () => {
    // Dans le catalogue Albert, le titre et la description de la collection figurent tous deux
    // dans la description de l'outil. Les libellés de cet essai sont entièrement fictifs.
    const collections = [
      {
        outil: "search_collection_21",
        titre: "Dossier Ambre",
        detail: "Prévisions pour le lot Aster.",
      },
      {
        outil: "search_collection_22",
        titre: "Dossier Turquoise",
        detail: "Calendrier des ateliers.",
      },
      {
        outil: "search_collection_23",
        titre: "Dossier Ivoire",
        detail: "Plan du centre fictif.",
      },
      {
        outil: "search_collection_24",
        titre: "Dossier Lilas",
        detail: "Fiche à classer.",
      },
    ] as const;
    const [finances, rh, commune, nonClassee] = collections;
    type Collection = (typeof collections)[number];
    const annonce = (c: Collection) => ({
      name: `mcp__albert__${c.outil}`,
      ref: `albert/${c.outil}`,
      description: `${c.titre}. ${c.detail}`,
    });
    const profil = await profiles.create(
      { id: admin, role: "admin" },
      {
        name: `Classement ${suite}`,
        title: "Catalogue d'essai",
        roleDescription: "Cherche dans les collections fictives.",
        visibility: "public",
      },
    );
    const verifier = async (
      actorId: string,
      attendues: readonly Collection[],
      store = magasin,
    ) => {
      const outils = await grantedTools({ store, botId: profil.id, actorId });
      expect(
        outils
          .map(({ name, ref, description }) => ({ name, ref, description }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      ).toEqual(attendues.map(annonce));
      // Le modèle reçoit aussi le schéma des arguments. Aucune mention d'une collection écartée
      // ne doit subsister sur une autre partie de l'offre.
      const offre = JSON.stringify(outils);
      for (const c of collections.filter((c) => !attendues.includes(c))) {
        expect(offre).not.toContain(c.titre);
        expect(offre).not.toContain(c.detail);
        expect(offre).not.toContain(c.outil);
      }
    };
    const historique = createPluginStore({
      ...optionsMagasin,
      declaredSourceServices: [],
    });
    const nombreAppels = appels.length;
    try {
      for (const id of [financesA, rhB])
        expect(
          await profiles.get({ id, role: "user" }, profil.id),
        ).not.toBeNull();
      await database.insert(mcpTools).values(
        collections.map((c) => ({
          serverId: "albert",
          name: c.outil,
          vendorName: c.outil,
          description: annonce(c).description,
          inputSchema: { type: "object" },
          effect: "read",
        })),
      );
      for (const c of collections)
        await magasin.grant("mcp", annonce(c).ref, profil.id, admin);
      await magasin.setSourceServiceScope("albert", finances.outil, {
        kind: "service",
        name: "Finances",
      });
      await magasin.setSourceServiceScope("albert", rh.outil, {
        kind: "service",
        name: "Ressources humaines",
      });
      await magasin.setSourceServiceScope("albert", commune.outil, {
        kind: "common",
      });
      await verifier(financesA, [finances, commune]);
      await verifier(rhB, [rh, commune]);
      // Le classement et l'appartenance changent séparément. Chaque appel construit un nouveau tour.
      await magasin.setSourceServiceScope("albert", nonClassee.outil, {
        kind: "service",
        name: "Ressources humaines",
      });
      await verifier(rhB, [rh, commune, nonClassee]);
      expect(
        await directory.setByAdmin(financesA, admin, ["Ressources humaines"]),
      ).toBe("ok");
      await verifier(financesA, [rh, commune, nonClassee]);
      await magasin.setSourceServiceScope("albert", rh.outil, {
        kind: "service",
        name: "Finances",
      });
      await verifier(rhB, [commune, nonClassee]);
      await magasin.setSourceServiceScope("albert", nonClassee.outil, null);
      expect(
        (await magasin.listSourceServiceScopes("albert")).sources,
      ).toContainEqual({
        toolName: nonClassee.outil,
        title: null,
        scope: null,
      });
      await verifier(rhB, collections, historique);
      expect(appels).toHaveLength(nombreAppels);
    } finally {
      await directory.setByAdmin(financesA, admin, ["Finances"]);
      await database
        .delete(pluginGrants)
        .where(eq(pluginGrants.agentId, profil.id));
      await database
        .delete(agentProfiles)
        .where(eq(agentProfiles.agentId, profil.id));
      await database.delete(agents).where(eq(agents.id, profil.id));
    }
  });
});

test("une instance à plusieurs personnes demande un choix explicite et le guide cite le refus", async () => {
  let message = "";
  try {
    declareServices(undefined, false);
  } catch (error) {
    message = (error as Error).message;
  }
  expect(message).toBe(
    "Plusieurs personnes peuvent se connecter. Déclarez leurs services dans OPENBOT_SERVICES, séparés par des virgules, ou écrivez OPENBOT_SERVICES=instance si toute l'instance forme un seul service.",
  );
  expect(() =>
    loadServerConfig(testEnvironment({ OPENBOT_SERVICES: " " })),
  ).toThrow(new Error(message));
  const guide = await Bun.file(
    new URL("../../docs/guide/administrateurs.md", import.meta.url),
  ).text();
  const citations = guide
    .split(/\r?\n\r?\n/)
    .filter((paragraphe) => paragraphe.startsWith("> "))
    .map((citation) =>
      citation.trimEnd().replace(/^> /gm, "").replace(/\r?\n/g, " "),
    );
  expect(citations).toContain(message);
  expect(
    loadServerConfig(testEnvironment({ OPENBOT_SERVICES: "instance" }))
      .services,
  ).toEqual([]);
  expect(declareServices(undefined, true)).toEqual([]);
  expect(declareServices("Finances, Ressources humaines", false)).toEqual(
    names,
  );
  expect(() => declareServices("instance,Finances", false)).toThrow();
});

test("la saisie manuelle reste ouverte quand l'autorité d'organisation remplace le serveur SCIM local", () => {
  const local = testEnvironment({
    OPENBOT_SERVICES: "Finances",
    SCIM_BEARER_TOKEN: crypto.randomUUID(),
  });
  expect(loadServerConfig(local).scimEnabled).toBe(true);
  expect(
    loadServerConfig({
      ...local,
      OPENBOT_ORGANIZATION_AUTH_URL: "https://autorite.example.test",
    }).scimEnabled,
  ).toBe(false);
  expect(
    loadServerConfig({ ...local, SCIM_BEARER_TOKEN: " " }).scimEnabled,
  ).toBe(false);
});

test("le serveur à plusieurs personnes démarre seulement après la déclaration", async () => {
  const dedicated = await createBootDatabase();
  const env = testEnvironment();
  const params = {
    databaseUrl: dedicated.url,
    modelPort: 1,
    extraEnv: {
      OPENBOT_SINGLE_USER: "false",
      GOOGLE_OAUTH_CLIENT_ID: env.GOOGLE_OAUTH_CLIENT_ID!,
      GOOGLE_OAUTH_CLIENT_SECRET: env.GOOGLE_OAUTH_CLIENT_SECRET!,
      INITIAL_ADMIN_EMAILS: env.INITIAL_ADMIN_EMAILS!,
      BETTER_AUTH_URL: env.BETTER_AUTH_URL!,
      BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET!,
      OPENBOT_SERVICES: "",
    },
  };
  try {
    await expect(startServer(params)).rejects.toThrow(
      "Déclarez leurs services dans OPENBOT_SERVICES",
    );
    const running = await startServer({
      ...params,
      extraEnv: { ...params.extraEnv, OPENBOT_SERVICES: "instance" },
    });
    try {
      expect(
        (await fetch(`http://127.0.0.1:${running.port}/health`)).status,
      ).toBe(200);
    } finally {
      await running.stop();
    }
  } finally {
    await dedicated.drop();
  }
}, 160_000);

test("seul l'administrateur change le service de B et l'appel suivant le relit", async () => {
  try {
    expect(await directory.servicesOf(financesA)).toEqual(["Finances"]);
    expect(await directory.servicesOf(rhB)).toEqual(["Ressources humaines"]);
    const people = createPeopleStore(database, [], undefined, directory);
    function app(id: string, role: "admin" | "user") {
      return createApp(
        loadConfig(testEnvironment()),
        {
          handler: () => new Response(null, { status: 204 }),
          api: {
            getSession: async () => ({
              user: {
                id,
                name: id,
                email: `${id}@example.test`,
                groups: ["Finances"],
              },
            }),
          },
        } as never,
        { rolesForUser: async () => [role] },
        ...(Array.from({ length: 14 }) as never[]),
        people as never,
      );
    }
    const member = app(rhB, "user");
    const admin = app(financesA, "admin");
    const path = `/api/admin/people/${rhB}/services`;
    const set = (app: ReturnType<typeof createApp>, services: string[]) =>
      app.request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ services }),
      });
    async function myServices() {
      const resp = await member.request("/api/me");
      expect(resp.status).toBe(200);
      return (await resp.json()).user.services;
    }
    expect(await myServices()).toEqual(["Ressources humaines"]);
    expect((await set(member, ["Finances"])).status).toBe(403);
    expect((await set(admin, ["Lecteurs"])).status).toBe(400);
    expect(await directory.servicesOf(rhB)).toEqual(["Ressources humaines"]);
    const managed = createServiceDirectory(database, names, true);
    expect(await managed.setByAdmin(rhB, financesA, ["Finances"])).toBe(
      "interdit",
    );
    expect(await directory.setByAdmin(financesA, financesA, [])).toBe(
      "interdit",
    );
    expect((await set(admin, ["Finances"])).status).toBe(200);
    expect(await myServices()).toEqual(["Finances"]);
    const [record] = await database
      .select()
      .from(users)
      .where(eq(users.id, rhB));
    expect(record.groups).toEqual(["Lecteurs", "Finances"]);
    const [entry] = await database
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.targetId, rhB),
          eq(auditEvents.eventType, "person.services_changed"),
        ),
      );
    expect(entry.actorUserId).toBe(financesA);
    expect(entry.eventType).toBe("person.services_changed");
    expect(entry.payload).toEqual({
      via: "administrateur",
      avant: ["Ressources humaines"],
      apres: ["Finances"],
    });
    expect((await set(admin, [])).status).toBe(200);
    expect(await myServices()).toEqual([]);
    const listing = await admin.request(
      `/api/admin/people?search=${financesA}`,
    );
    const page = await listing.json();
    expect(page.people.map((person: { id: string }) => person.id)).toEqual([
      financesA,
    ]);
    expect(page.directory.empty).toContain(empty);
    expect(page.directory.empty).not.toContain("Finances");
  } finally {
    for (const [id, service] of serviceAccounts) {
      await database
        .update(users)
        .set({ groups: ["Lecteurs", service] })
        .where(eq(users.id, id));
    }
  }
});

/*
 * Issue 2 de la spec, #601 : jamais le compte d'un autre. Dans l'amont, un collègue IA d'équipe
 * publié à qui un administrateur avait donné Google Drive lisait le Drive de son propriétaire pour
 * toute personne qui lui parlait.
 */
describe("Google Drive : un collègue IA d'équipe ne lit jamais avec le compte de son propriétaire", () => {
  test("A lit son Drive par son collègue IA : le montage marche", async () => {
    const before = sentToDrive.length;
    expect(await searchAs(financesA)).toContain(
      `at-${refreshTokenOf(financesA)}`,
    );
    expect(sentToDrive.slice(before)).toEqual([
      `at-${refreshTokenOf(financesA)}`,
    ]);
  });

  test("B parle au collègue IA de A : rien ne part sur le compte de A, et B est invitée à connecter le sien", async () => {
    const before = { presented: presented.length, sent: sentToDrive.length };
    const said = await searchAs(rhB);
    // Rien n'est parti chez Google : ni le jeton de A présenté, ni un appel à Drive.
    expect(presented.slice(before.presented)).toEqual([]);
    expect(sentToDrive.slice(before.sent)).toEqual([]);
    expect(said).not.toContain(refreshTokenOf(financesA));
    // Ce que le modèle lit : B n'a pas connecté son Drive, et la carte lui propose de le faire.
    expect(said).toStartWith(REFUSAL_MARKER);
    expect(
      readConnectPrompt(said.slice(REFUSAL_MARKER.length).trim()),
    ).toMatchObject({
      serverId: DRIVE,
      title: "Google Drive",
    });
    expect(said).toContain("You have not connected your Google Drive account");
    // Et la carte du connecteur, pour B : son compte à elle, à connecter.
    const card = await store.inspectApp({
      app: DRIVE,
      agentId: bot,
      userId: rhB,
      composioConfigured: false,
    });
    expect(card?.access).toMatchObject({
      state: "not_connected",
      accountHolder: "you",
    });
    // Le registre : l'appel de B a été tenté avec le compte de B, jamais avec celui de A.
    expect(await trailOf(rhB)).toEqual([
      expect.objectContaining({
        eventType: "mcp.call_failed",
        bot,
        reachedAs: rhB,
      }),
    ]);
  });

  test("B a connecté son Drive : le collègue IA lui demande son accord, puis lit le sien, jamais celui de A", async () => {
    await connectDrive(rhB);
    const before = { presented: presented.length, sent: sentToDrive.length };
    // Sans accord : la carte de l'accord, et rien ne part. Les outils du tour se construisent quand
    // même : c'est l'appel qui demande.
    const asked = await searchAs(rhB);
    expect(asked).toContain(TEAM_BOT_CONSENT_MARKER);
    expect(presented.slice(before.presented)).toEqual([]);
    expect(sentToDrive.slice(before.sent)).toEqual([]);

    // « Autoriser une fois » : l'accord n'est pas dépensé à la construction des outils, il sert à
    // l'appel, et l'appel part avec le compte de B.
    await teamBots.consent({ id: rhB, role: "user" }, bot, DRIVE, "allow_once");
    const read = await searchAs(rhB);
    expect(read).toContain(`at-${refreshTokenOf(rhB)}`);
    expect(presented.slice(before.presented)).toEqual([refreshTokenOf(rhB)]);
    expect(sentToDrive.slice(before.sent)).toEqual([
      `at-${refreshTokenOf(rhB)}`,
    ]);
    // L'accord d'une fois est dépensé : l'appel suivant redemande.
    expect(await searchAs(rhB)).toContain(TEAM_BOT_CONSENT_MARKER);

    // Le registre : l'appel de B est parti avec le compte de B, aucun avec celui de A.
    const trail = await trailOf(rhB);
    expect(
      trail.filter((row) => row.eventType === "mcp.call_succeeded"),
    ).toEqual([expect.objectContaining({ bot, reachedAs: rhB })]);
    expect(trail.filter((row) => row.reachedAs === financesA)).toEqual([]);
  });

  /*
   * Escouade (#601, revue de la PR 615) : l'accord « Autoriser une fois » n'est dépensé que par
   * l'appel qui part, après le don, la règle et la validation. Avant, il l'était dès que le compte
   * était lu : un appel refusé le dépensait, et une écriture validée ne pouvait jamais partir dessus.
   */
  test("« Autoriser une fois », puis une règle qui refuse : l'accord reste, et sert à l'appel une fois la règle levée", async () => {
    await teamBots.consent({ id: rhB, role: "user" }, bot, DRIVE, "allow_once");
    deny = ["true"];
    const before = { presented: presented.length, sent: sentToDrive.length };
    const refused = await searchAs(rhB);
    expect(refused).toStartWith(REFUSAL_MARKER);
    expect(refused).not.toContain(TEAM_BOT_CONSENT_MARKER);
    expect(presented.slice(before.presented)).toEqual([]);
    expect(sentToDrive.slice(before.sent)).toEqual([]);
    expect(await onceOf(rhB)).toEqual([{ decision: "once" }]);

    deny = [];
    expect(await searchAs(rhB)).toContain(`at-${refreshTokenOf(rhB)}`);
    expect(sentToDrive.slice(before.sent)).toEqual([
      `at-${refreshTokenOf(rhB)}`,
    ]);
    expect(await onceOf(rhB)).toEqual([]);
    expect(await searchAs(rhB)).toContain(TEAM_BOT_CONSENT_MARKER);
  });

  test("une écriture soumise à validation, validée, part avec « Autoriser une fois », sur le compte de B", async () => {
    await teamBots.consent({ id: rhB, role: "user" }, bot, DRIVE, "allow_once");
    const before = { presented: presented.length, sent: sentToDrive.length };
    const continuation = inConversation(`mcp__${DRIVE}__${CREATE}`, {
      name: "note-budget",
    });
    const create = await toolOf(rhB, CREATE_REF);
    const suspended = await withApprovalContext(continuation, () =>
      create.execute(continuation.args),
    ).then(
      () => null,
      (error: unknown) => error,
    );
    // La validation est demandée à B : rien ne part, et l'accord d'une fois reste.
    expect(suspended).toBeInstanceOf(HeadlessToolSuspension);
    expect(sentToDrive.slice(before.sent)).toEqual([]);
    expect(await onceOf(rhB)).toEqual([{ decision: "once" }]);

    const [request] = (await approvals.list(rhB)).filter(
      (row) => row.action.toolCallId === continuation.toolCallId,
    );
    if (!request) throw new Error("l'écriture n'a pas été soumise à B");
    expect(
      (await approvalService.decide(rhB, request.id, "allow_once")).status,
    ).toBe("approved");
    await approvalService.resume(rhB, request.id, {
      validate: (action) =>
        approvalService.validateReentry(action, () => executeApproved(action)),
      execute: (action) => executeApproved(action),
      continue: async () => undefined,
    });
    // Validée, elle part avec le compte de B, jamais celui de A, et dépense l'accord.
    expect(presented.slice(before.presented)).toEqual([refreshTokenOf(rhB)]);
    expect(sentToDrive.slice(before.sent)).toEqual([
      `at-${refreshTokenOf(rhB)}`,
    ]);
    expect(await onceOf(rhB)).toEqual([]);
  });

  test("#1197 : retirer le partage bloque la copie, la lecture en attente et la reprise déjà validée", async () => {
    const owner = { id: financesA, role: "user" } as const;
    const member = { id: rhB, role: "user" } as const;
    await teamBots.consent(member, bot, DRIVE, "allow_always");
    const calls = runCalls(1);
    const reader = await withAppCallsOf(calls, () => toolOf(rhB, REF));
    const read = (query: string) => reader.execute({ query });
    expect(await read("budget")).toContain(refreshTokenOf(rhB));
    expect(await read("budget")).toContain(ALREADY_FETCHED);
    const continuation = inConversation(`mcp__${DRIVE}__${CREATE}`, {
      name: "note",
    });
    const create = await toolOf(rhB, CREATE_REF);
    await expect(
      withApprovalContext(continuation, () =>
        create.execute(continuation.args),
      ),
    ).rejects.toThrow(HeadlessToolSuspension);
    const request = (await approvals.list(rhB)).find(
      (row) => row.action.toolCallId === continuation.toolCallId,
    );
    if (!request) throw new Error("validation absente");
    await approvalService.decide(rhB, request.id, "allow_once");
    const sent = sentToDrive.length;
    const opened = presented.length;
    const gate = Promise.withResolvers<void>();
    const block = calls.call(null, async () => {
      await gate.promise;
      return { text: "" };
    });
    try {
      const queued = read("factures");
      await teamBots.unpublish(owner, bot);
      gate.resolve();
      await block;
      for (const result of [
        await queued,
        await read("budget"),
        await read("bilan"),
      ]) {
        expect(result).toStartWith(REFUSAL_MARKER);
        expect(result).toContain("plus accès à ce collègue");
        expect(result).not.toContain(refreshTokenOf(rhB));
      }
      await approvalService.resume(rhB, request.id, {
        validate: (action) =>
          approvalService.validateReentry(action, () =>
            executeApproved(action),
          ),
        execute: (action) => executeApproved(action),
        continue: async () => undefined,
      });
      expect((await approvals.get(rhB, request.id)).result?.error).toContain(
        "plus accès à ce collègue",
      );
      expect(sentToDrive.slice(sent)).toEqual([]);
      expect(presented.slice(opened)).toEqual([]);
    } finally {
      gate.resolve();
      await teamBots.publish(owner, bot, {
        audience: "team",
        emails: [],
        groups: [],
      });
      await teamBots.consent(member, bot, DRIVE, "skip");
    }
  });

  test("un appel qui nommerait le compte de A pour B est refusé avant Google", async () => {
    const before = { presented: presented.length, sent: sentToDrive.length };
    const refused = await store
      .callTool({
        ref: REF,
        args: { query: "budget" },
        botId: bot,
        actorId: rhB,
        credentialActorId: financesA,
      })
      .then(
        () => "parti",
        (error: Error) => error.message,
      );
    expect(refused).toBe(
      "Google Drive only works with your own account, so nothing was done.",
    );
    expect(presented.slice(before.presented)).toEqual([]);
    expect(sentToDrive.slice(before.sent)).toEqual([]);
    expect(
      (await trailOf(rhB)).filter(
        (row) =>
          row.eventType === "mcp.call_rejected" &&
          (row as { refusal?: string }).refusal === "another_persons_account",
      ),
    ).toHaveLength(1);
  });
});

/*
 * Spec 17 (« Cloisonnement entre services »), issue 11, question 17 (#633) : l'essai de la liste
 * d'adresses admises à la connexion (`SIGNIN_ALLOWED_EMAILS`), avec `TEST_DATABASE_URL`.
 *
 * A est du service « Finances », seul admis dans la liste avec l'administrateur. B est du service
 * « Ressources humaines », du même domaine, et le domaine est admis. Tous deux se connectent par le
 * même fournisseur d'identité, un faux ProConnect (`support/fake-proconnect.ts`).
 *
 * Chemins réels : Better Auth et ses crochets (`server/src/auth/index.ts`), le registre en base, la
 * liste des accès retirés (`people/store.ts`), et l'extension Recorder avec son garde
 * (`recorder/guard.ts`), câblés comme dans `index.ts`, à la manière de
 * `recorder-sign-out.integration.test.ts`. Un redémarrage est rejoué par une configuration relue
 * (`loadConfig`) et un serveur reconstruit sur la même base.
 *
 * L'essai de la spec fait relier l'extension avant la déconnexion. Or se déconnecter retire toutes
 * les extensions de la personne (`recorder-sign-out.integration.test.ts`) : un refus de l'extension
 * après coup ne dirait rien de la liste. L'extension est donc reliée depuis la session qui reste
 * ouverte, après la déconnexion de l'autre : seule la liste peut alors la refuser.
 *
 * Rattaché à ce fichier par #645 : son montage (le faux ProConnect, le `fetch` qu'il remplace) est
 * propre à ce bloc, posé et retiré par ses `beforeAll` et `afterAll`.
 */
describe("Escouade (#633) : la liste d'adresses admises à la connexion", () => {
  const tag = randomUUID().slice(0, 8);
  const PROCONNECT_DOMAIN = `proconnect-cloison-${tag}.test`;
  const CLIENT_ID = `client-${tag}`;
  const CLIENT_SECRET = `secret-${tag}`;
  const BASE = "http://127.0.0.1:7495";
  const APP = "http://127.0.0.1:7496";
  /** Le domaine du ministère : celui de A, de B et de l'administrateur, admis par la liste de domaines. */
  const DOMAIN = `ministere-${tag}.test`;
  const ADMIN = `admin@${DOMAIN}`;
  const REFUSED_REASON = "email address not admitted by this deployment";

  const agent = (name: string, siret: string): FakeAgent => ({
    sub: `sub-${name}-${tag}`,
    email: `${name}@${DOMAIN}`,
    given_name: name,
    usual_name: "Martin",
    siret,
    idp_id: "fi-ministere",
  });
  /** A, du service « Finances ». */
  const financesA = agent("a-finances", "11000000000001");
  /** B, du service « Ressources humaines », du même domaine. */
  const rhB = agent("b-rh", "11000000000002");

  /** La configuration lue au démarrage : `emails` absent, aucune liste d'adresses. */
  const configWith = (emails?: string) =>
    loadConfig(
      testEnvironment({
        GOOGLE_OAUTH_CLIENT_ID: undefined,
        GOOGLE_OAUTH_CLIENT_SECRET: undefined,
        PROCONNECT_CLIENT_ID: CLIENT_ID,
        PROCONNECT_CLIENT_SECRET: CLIENT_SECRET,
        PROCONNECT_DOMAIN,
        BETTER_AUTH_URL: BASE,
        TRUSTED_ORIGINS: APP,
        INITIAL_ADMIN_EMAILS: ADMIN,
        SIGNIN_ALLOWED_EMAIL_DOMAINS: DOMAIN,
        SIGNIN_ALLOWED_EMAILS: emails,
      }),
    );

  const auditStore = createAuditStore(database);
  const roleRepository = createRoleRepository(database);
  /** L'écran Personnes de l'administration, comme le câble `index.ts` : qui est retiré se lit ici. */
  const people = createPeopleStore(database, [ADMIN]);

  type Server = Awaited<ReturnType<typeof boot>>;

  /**
   * Un serveur démarré sur cette configuration, câblé comme `index.ts` : l'authentification, puis
   * l'extension Recorder, que la fin d'une session atteint.
   */
  async function boot(config: ReturnType<typeof loadConfig>) {
    const recorder = createRecorderExtension({
      config,
      database,
      organizationAuth: undefined,
      roleRepository,
      peopleStore: people,
      auditStore,
      sessionLifetimeMs: SESSION_LIFETIME_MS,
    });
    const auth = createAuth(
      config,
      database,
      (email) => people.isRevoked(email),
      auditStore,
      {
        signOutRecorders: (userId, ending) => recorder.signOut(userId, ending),
      },
    );
    await auth.$context;
    const args = new Array(createApp.length) as unknown as Parameters<
      typeof createApp
    >;
    args[0] = config;
    args[1] = auth as never;
    args[2] = roleRepository;
    const hub = createChannelEventHub();
    args[10] = createChannelStore(
      database,
      profiles,
      createThreadIdentity(tag),
    );
    args[11] = hub;
    args[12] = auditStore;
    args[17] = people;
    args[33] = { recorder };
    return { auth, recorder, hub, app: createApp(...args) };
  }

  /** Un pot de cookies, comme le tient un navigateur. */
  class Jar {
    private cookies = new Map<string, string>();
    take(response: Response) {
      for (const line of response.headers.getSetCookie()) {
        const [pair] = line.split(";");
        const at = pair?.indexOf("=") ?? -1;
        if (!pair || at < 0) continue;
        const value = pair.slice(at + 1);
        if (value === "" || /max-age=0/i.test(line))
          this.cookies.delete(pair.slice(0, at));
        else this.cookies.set(pair.slice(0, at), value);
      }
    }
    header() {
      return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
  }

  let proconnect: FakeProConnect;
  const realFetch = globalThis.fetch;

  /**
   * Le navigateur clique sur ProConnect, la personne passe la mire, ProConnect la renvoie ici. Rend
   * le retour tel quel, et la page où il mène, avec le code d'un refus.
   */
  async function signIn(server: Server, who: FakeAgent) {
    const jar = new Jar();
    const started = await server.auth.handler(
      new Request(`${BASE}/api/auth/sign-in/social`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: APP },
        body: JSON.stringify({
          provider: "proconnect",
          callbackURL: `${APP}/`,
        }),
      }),
    );
    expect(started.status).toBe(200);
    jar.take(started);
    const { url } = (await started.json()) as { url: string };
    const authorization = new URL(url);
    const code = proconnect.authorize(
      who,
      authorization.searchParams.get("nonce") ?? "",
    );
    const back = await server.auth.handler(
      new Request(
        `${BASE}/api/auth/callback/proconnect?code=${encodeURIComponent(code)}&state=${encodeURIComponent(authorization.searchParams.get("state") ?? "")}`,
        { headers: { cookie: jar.header() } },
      ),
    );
    jar.take(back);
    const target = new URL(back.headers.get("location") ?? "", BASE);
    return {
      jar,
      status: back.status,
      page: `${target.origin}${target.pathname}`,
      error: target.searchParams.get("error"),
    };
  }

  const admitted = { status: 302, page: `${APP}/`, error: null };
  const refusedByTheList = {
    status: 302,
    page: `${APP}/sign`,
    error: SIGN_IN_REFUSAL_CODES.emailAddressNotAdmitted,
  };

  /** La personne de cette session, ou rien : ce que voit l'application à chaque requête. */
  async function sessionUser(server: Server, jar: Jar) {
    const response = await server.app.request(`${BASE}/api/auth/get-session`, {
      headers: { cookie: jar.header() },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { user?: { email: string } } | null;
    return body?.user?.email ?? null;
  }

  async function signOut(server: Server, jar: Jar) {
    const response = await server.app.request(`${BASE}/api/auth/sign-out`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: APP,
        cookie: jar.header(),
      },
      body: JSON.stringify({ disableRedirect: true }),
    });
    expect(response.status).toBe(200);
  }

  /** Le navigateur relié à l'extension Recorder, comme l'extension se relie. */
  async function connectRecorder(server: Server, userId: string) {
    const minted = await server.recorder.connections.mintCode(userId, "web");
    const made = await server.recorder.connections.exchange({
      code: minted?.code ?? "",
      label: "Firefox sur Linux",
      extensionId: RECORDER_EXTENSION_ID,
      installId: "a".repeat(32),
    });
    if (!made) throw new Error("l'extension est reliée");
    return made.token;
  }

  /** La requête suivante de l'extension : son statut, et la raison d'un refus. */
  async function recorderAsks(server: Server, token: string) {
    const response = await server.app.request(`${BASE}/api/recorder/me`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const body = (await response.json().catch(() => ({}))) as {
      reason?: string;
    };
    return { status: response.status, reason: body.reason ?? null };
  }

  async function userIdOf(email: string) {
    const [row] = await database
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email));
    return row?.id ?? null;
  }

  /** Les lignes `session.refused` de cette adresse, sans la date. */
  const refusalsOf = (email: string) =>
    database
      .select({
        targetId: auditEvents.targetId,
        actorUserId: auditEvents.actorUserId,
        payload: auditEvents.payload,
      })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, "session.refused"),
          eq(sql<string>`${auditEvents.payload} ->> 'email'`, email),
        ),
      )
      .orderBy(auditEvents.createdAt);

  beforeAll(async () => {
    proconnect = await startFakeProConnect({
      domain: PROCONNECT_DOMAIN,
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
    });
    // ProConnect à son adresse réelle, répondu ici ; rien d'autre ne sort. Installé avant le premier
    // `createAuth` : Better Auth lit la découverte dès qu'il s'initialise.
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const request =
        input instanceof Request ? input : new Request(String(input), init);
      const answer = await proconnect.fetch(request);
      if (!answer)
        throw new Error(`sortie inattendue vers ${new URL(request.url).host}`);
      return answer;
    }) as typeof fetch;
  });

  afterAll(async () => {
    globalThis.fetch = realFetch;
    // Le registre ne s'efface pas : ses lignes restent, sous des adresses propres à ce passage.
    await database.delete(users).where(like(users.email, `%@${DOMAIN}`));
    await database
      .delete(revokedAccess)
      .where(like(revokedAccess.email, `%@${DOMAIN}`));
  });

  // #1265 : le titre peut arriver après le retrait, y compris si le compte
  // a été rétabli entre-temps. La connexion ouverte reste liée à sa session.
  for (const retabli of [false, true]) {
    test(`#1265 : le titre différé arrive à B et ferme la connexion de A après retrait${retabli ? " puis rétablissement" : ""}`, async () => {
      const server = await boot(configWith());
      const a = agent(`canal-a-${retabli}`, "11000000000005");
      const b = agent(`canal-b-${retabli}`, "11000000000006");
      const sessionA = await signIn(server, a);
      const sessionB = await signIn(server, b);
      const idA = await userIdOf(a.email);
      const idB = await userIdOf(b.email);
      if (!idA || !idB) throw new Error("Deux comptes sont nécessaires.");
      const local = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        websocket,
        fetch: (request, serverBun) =>
          server.app.fetch(request, { server: serverBun }),
      });
      // Comme dans request-trust.integration.test.ts, Bun accepte les
      // en-têtes d'ouverture en plus des options du navigateur.
      const Socket = WebSocket as unknown as new (
        url: string,
        options: { headers: Record<string, string> },
      ) => WebSocket;
      const ouvrir = async (jar: Jar) => {
        const ws = new Socket(
          `ws://127.0.0.1:${local.port}/api/channels/events`,
          {
            headers: { origin: APP, cookie: jar.header() },
          },
        );
        const ouvert = Promise.withResolvers<void>();
        const fin = Promise.withResolvers<number>();
        const titre = Promise.withResolvers<string>();
        const recus: string[] = [];
        ws.onopen = () => ouvert.resolve();
        ws.onerror = () => ouvert.reject(new Error("Ouverture refusée."));
        ws.onclose = (event) => fin.resolve(event.code);
        ws.onmessage = (event) => {
          recus.push(String(event.data));
          titre.resolve(JSON.parse(String(event.data)).summary);
        };
        await ouvert.promise;
        return {
          recus,
          suivant: Promise.race([titre.promise, fin.promise]),
          fin: fin.promise,
        };
      };
      try {
        const filA = await ouvrir(sessionA.jar);
        const filB = await ouvrir(sessionB.jar);
        await people.revoke(idA, ADMIN);
        if (retabli) await people.restore(idA);
        expect(await sessionUser(server, sessionA.jar)).toBeNull();
        server.hub.deliver({
          channelId: tag,
          memberIds: [idA, idB],
          lastMessage: null,
          lastMessageAt: null,
          lastMessageAgentId: null,
          summary: "Comité du lundi",
        });
        expect(await filA.suivant).toBe(4401);
        expect(filA.recus).toEqual([]);
        expect(server.hub.connectionCount(idA)).toBe(0);
        expect(await filB.suivant).toBe("Comité du lundi");
        expect(server.hub.connectionCount(idB)).toBe(1);

        // Le rôle peut disparaître sans que la session de B soit supprimée.
        await database.delete(userRoles).where(eq(userRoles.userId, idB));
        expect(await sessionUser(server, sessionB.jar)).toBe(b.email);
        server.hub.resyncAll();
        expect(await filB.fin).toBe(4401);
        expect(filB.recus).toHaveLength(1);
      } finally {
        await local.stop(true);
      }
    });
  }

  describe("Escouade (#633) : sans liste d'adresses, rien ne change", () => {
    test("deux personnes du domaine se connectent, et l'extension de l'une répond", async () => {
      const server = await boot(configWith(undefined));
      const sansListeA = agent("sans-liste-a", "11000000000003");
      const sansListeB = agent("sans-liste-b", "11000000000004");

      const a = await signIn(server, sansListeA);
      const b = await signIn(server, sansListeB);
      expect({ status: a.status, page: a.page, error: a.error }).toEqual(
        admitted,
      );
      expect({ status: b.status, page: b.page, error: b.error }).toEqual(
        admitted,
      );
      expect(await sessionUser(server, b.jar)).toBe(sansListeB.email);

      const token = await connectRecorder(
        server,
        (await userIdOf(sansListeA.email)) ?? "",
      );
      expect(await recorderAsks(server, token)).toEqual({
        status: 200,
        reason: null,
      });
    });
  });

  describe("Escouade (#633) : l'essai à deux comptes de deux services, la liste d'adresses admises", () => {
    test("B n'est jamais admis ; A, admis puis retiré, ne se reconnecte plus, et son extension est refusée dès sa requête suivante", async () => {
      /* ---------- Premier démarrage : la liste nomme l'administrateur et A. */
      const first = await boot(configWith(`${ADMIN}, ${financesA.email}`));

      // B, du même domaine, par le même fournisseur : refusé, aucun compte, aucune session.
      const b = await signIn(first, rhB);
      expect({ status: b.status, page: b.page, error: b.error }).toEqual(
        refusedByTheList,
      );
      expect(await userIdOf(rhB.email)).toBeNull();
      expect(await sessionUser(first, b.jar)).toBeNull();
      expect(await refusalsOf(rhB.email)).toEqual([
        {
          targetId: null,
          actorUserId: null,
          payload: { email: rhB.email, reason: REFUSED_REASON },
        },
      ]);

      // A se connecte : une session qui restera ouverte (S1).
      const s1 = await signIn(first, financesA);
      expect({ status: s1.status, page: s1.page, error: s1.error }).toEqual(
        admitted,
      );
      const aId = await userIdOf(financesA.email);
      if (!aId) throw new Error("A a un compte");
      expect(await sessionUser(first, s1.jar)).toBe(financesA.email);

      // A se connecte ailleurs (S2), puis s'y déconnecte.
      const s2 = await signIn(first, financesA);
      expect(s2.status).toBe(302);
      await signOut(first, s2.jar);
      expect(await sessionUser(first, s2.jar)).toBeNull();

      // A relie l'extension Recorder depuis S1, restée ouverte.
      const recorder = await connectRecorder(first, aId);
      expect(await recorderAsks(first, recorder)).toEqual({
        status: 200,
        reason: null,
      });

      /* ---------- A est retiré de la liste, et le serveur redémarre. */
      const restarted = await boot(configWith(ADMIN));

      // L'extension est refusée dès sa requête suivante, par la liste seule : le même jeton répond
      // encore au serveur d'avant, qui nomme toujours A.
      expect(await recorderAsks(restarted, recorder)).toEqual({
        status: 401,
        reason: "removed",
      });
      expect(await recorderAsks(first, recorder)).toEqual({
        status: 200,
        reason: null,
      });

      // Sa connexion suivante est refusée par `session.create.before` (le compte existe déjà), et le
      // registre écrit `session.refused`.
      const again = await signIn(restarted, financesA);
      expect({
        status: again.status,
        page: again.page,
        error: again.error,
      }).toEqual(refusedByTheList);
      expect(await sessionUser(restarted, again.jar)).toBeNull();
      expect(await refusalsOf(financesA.email)).toEqual([
        {
          targetId: aId,
          actorUserId: aId,
          payload: { email: financesA.email, reason: REFUSED_REASON },
        },
      ]);

      // La session ouverte avant le retrait (S1) reste ouverte après le redémarrage.
      expect(await sessionUser(restarted, s1.jar)).toBe(financesA.email);

      // Le retrait de l'accès par un administrateur la ferme.
      await people.revoke(aId, `administrateur-${tag}`);
      expect(await sessionUser(restarted, s1.jar)).toBeNull();
      expect(
        await database
          .select({ id: sessions.id })
          .from(sessions)
          .where(eq(sessions.userId, aId)),
      ).toEqual([]);
      expect((await recorderAsks(restarted, recorder)).status).toBe(401);
    });
  });
});

/*
 * Issue 11 de la spec, suite de #633 : #645, une personne écartée n'agit plus par ses tâches
 * programmées. Le retrait de l'accès fermait ses sessions et refusait sa connexion suivante, mais ses
 * tâches programmées tournaient encore « en tant qu'elle », avec ses données et en son nom, et la
 * reprise d'une décision qu'elle avait prise aussi.
 *
 * Chemins réels : la route de l'administration qui retire l'accès (`app.ts`, le magasin des
 * personnes, le registre en base), la vérification telle que `index.ts` la câble (`people/ecart.ts`,
 * sur `people.find` et le rôle lu dans `user_roles`), le vrai lanceur des routines, le vrai magasin
 * des routines et des conversations, et la vraie boucle des reprises. Seul le modèle est remplacé :
 * un tour qui note pour qui il part.
 */
describe("#645 : une personne écartée, ses tâches programmées ne tournent plus en son nom", () => {
  const prefixe = `ecart-${suite}`;
  const ADMIN = {
    id: `${prefixe}-admin`,
    email: `${prefixe}-admin@example.test`,
    name: "Administratrice",
    image: null,
  };
  const personnes: string[] = [];
  const collegues: string[] = [];
  const demandes: string[] = [];

  const auditStore = createAuditStore(database);
  const roleRepository = createRoleRepository(database);
  /** Comme `index.ts` : le rôle relu à chaque fois, et une erreur sans rôle. */
  const actorFor = async (id: string): Promise<AgentActor> => {
    const roles = await roleRepository.rolesForUser(id);
    if (!roles.includes("admin") && !roles.includes("user"))
      throw new SansRole("A routine requires an authorized owner.");
    return { id, role: roles.includes("admin") ? "admin" : "user" };
  };
  const people = createPeopleStore(database, []);
  const ecart = createEcartDeLaPersonne({ people, actorFor });
  const routineStore = createRoutineStore(database);
  const channelStore = createChannelStore(
    database,
    profiles,
    createThreadIdentity(`deploiement-${prefixe}`),
  );
  const queue = createWorkQueue(database);

  /** Les tours partis, et pour qui. Aucun modèle n'est appelé. */
  let tours: string[] = [];
  const runner = createRoutineRunner({
    routineStore,
    channelStore,
    auditStore,
    ecart,
    runTurn: async (input) => {
      tours.push(input.ownerUserId);
      return { replyText: "Voici le point du matin." };
    },
  });

  /** L'écran Personnes de l'administration, par la vraie route. */
  const app = createApp(
    loadConfig(testEnvironment()),
    {
      handler: () => new Response(null, { status: 204 }),
      api: { getSession: async () => ({ user: ADMIN }) },
    } as never,
    { rolesForUser: async () => ["admin"] },
    ...(Array.from({ length: 9 }) as never[]),
    auditStore as never,
    ...(Array.from({ length: 4 }) as never[]),
    people as never,
  );
  const acces = (userId: string, revoked: boolean) =>
    app.request(`http://openbot.test/api/admin/people/${userId}/access`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ revoked }),
    });

  /** Une personne avec son rôle, son collègue IA, leur conversation et une routine en marche. */
  async function personne(nom: string) {
    const id = `${prefixe}-${nom}-${randomUUID().slice(0, 8)}`;
    const email = `${id}@example.test`;
    await database.insert(users).values({ id, email, name: nom });
    await database.insert(userRoles).values({ userId: id, role: "user" });
    personnes.push(id);
    const owner: AgentActor = { id, role: "user" };
    const collegue = await profiles.create(owner, {
      name: `Veille ${nom}`,
      title: "Veille",
      roleDescription: "Fait le point du matin.",
      visibility: "private",
    });
    collegues.push(collegue.id);
    const conversation = await channelStore.direct(owner, collegue.id);
    const routineId = `${id}-routine`;
    await database.insert(routines).values({
      id: routineId,
      ownerUserId: id,
      agentId: collegue.id,
      channelId: conversation.id,
      instruction: "Faire le point du matin.",
      cron: "0 8 * * *",
      nextRunAt: new Date(Date.now() + 86_400_000),
    });
    return { id, email, botId: collegue.id, conversation, routineId };
  }
  type Personne = Awaited<ReturnType<typeof personne>>;

  async function passage(runId: string) {
    const [row] = await database
      .select()
      .from(routineRuns)
      .where(eq(routineRuns.id, runId));
    return row;
  }

  async function enMarche(routineId: string) {
    const [row] = await database
      .select({ enabled: routines.enabled })
      .from(routines)
      .where(eq(routines.id, routineId));
    return row?.enabled;
  }

  /** Un passage de chacun, ouvert comme le balayage l'ouvre avant de le lancer, puis lancé. */
  async function passagesDe(
    a: Personne,
    b: Personne,
    avant?: () => Promise<void>,
  ) {
    const { runId: runA } = await routineStore.insertRun(a.routineId);
    const { runId: runB } = await routineStore.insertRun(b.routineId);
    await avant?.();
    tours = [];
    await runner.run(runA);
    await runner.run(runB);
    return { passageA: await passage(runA), passageB: await passage(runB) };
  }

  const RETIRE = "Its owner's access was removed, so the routine did not run.";
  /** Ce que dit ce qui attendait une décision, selon ce qu'est devenue l'action validée. */
  const PAS_FAITE =
    "The action was not done, and its owner's access was removed, so it did not carry on.";
  const FAITE =
    "The approved action was done, but its owner's access was removed, so it did not carry on after it.";
  const PEUT_ETRE =
    "The approved action may have been done, but its owner's access was removed, so it did not carry on after it. Check before doing it again.";
  const SANS_ROLE =
    "Its owner has no role on this deployment any more, so the routine did not run.";

  beforeAll(async () => {
    await database.insert(users).values({
      id: ADMIN.id,
      email: ADMIN.email,
      name: ADMIN.name,
    });
  });

  afterAll(async () => {
    const demandesFaites = demandes.length ? demandes : [""];
    await database
      .delete(workItems)
      .where(
        and(
          eq(workItems.kind, "approval.resume"),
          inArray(workItems.key, demandesFaites),
        ),
      );
    const leurs = await database
      .select({ id: channelMemberships.channelId })
      .from(channelMemberships)
      .where(inArray(channelMemberships.userId, personnes));
    if (leurs.length)
      await database.delete(channels).where(
        inArray(
          channels.id,
          leurs.map((row) => row.id),
        ),
      );
    await database.delete(revokedAccess).where(
      inArray(
        revokedAccess.email,
        personnes.map((id) => `${id}@example.test`),
      ),
    );
    await database
      .delete(users)
      .where(inArray(users.id, [...personnes, ADMIN.id]));
    if (collegues.length) {
      await database
        .delete(agentProfiles)
        .where(inArray(agentProfiles.agentId, collegues));
      await database.delete(agents).where(inArray(agents.id, collegues));
    }
  });

  test("essai à deux comptes : l'administrateur retire l'accès de A ; le passage suivant de A est sauté, sans tour, celui de B part", async () => {
    const a = await personne("a");
    const b = await personne("b");

    const { passageA, passageB } = await passagesDe(a, b, async () => {
      expect((await acces(a.id, true)).status).toBe(200);
    });

    // Aucun tour pour A ; celui de B part.
    expect(tours).toEqual([b.id]);
    expect(passageA).toMatchObject({ status: "skipped", error: RETIRE });
    expect(passageA?.finishedAt).not.toBeNull();
    expect(passageB).toMatchObject({ status: "succeeded", error: null });
    // Sauté, pas en échec : la règle des dix échecs ne le compte pas.
    expect(await routineStore.consecutiveFailures(a.routineId)).toBe(0);

    // Le retrait a mis en pause les tâches programmées de A, pas celles de B, et le registre le dit.
    expect(await enMarche(a.routineId)).toBe(false);
    expect(await enMarche(b.routineId)).toBe(true);
    const lignes = await database
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, "person.access_revoked"),
          eq(auditEvents.targetId, a.id),
        ),
      );
    expect(lignes.map((ligne) => ligne.payload)).toEqual([
      { email: a.email, routinesPaused: [a.routineId] },
    ]);
  });

  test("l'accès rendu, A remet sa tâche en marche lui-même, et son passage part de nouveau", async () => {
    const a = await personne("a");
    const b = await personne("b");
    expect((await acces(a.id, true)).status).toBe(200);
    expect((await acces(a.id, false)).status).toBe(200);
    // Rendre l'accès ne remet rien en marche : rien ne dit quelles routines le retrait a arrêtées.
    expect(await enMarche(a.routineId)).toBe(false);

    await routineStore.setEnabled(a.id, a.routineId, true);
    const { passageA, passageB } = await passagesDe(a, b);

    expect(tours).toEqual([a.id, b.id]);
    expect(passageA).toMatchObject({ status: "succeeded" });
    expect(passageB).toMatchObject({ status: "succeeded" });
  });

  test("retirée par l'annuaire (SCIM), sans pause : le passage de A est sauté quand même", async () => {
    const a = await personne("a");
    const b = await personne("b");
    // Ce qu'écrit l'annuaire (`auth/scim.ts`) : la liste des accès retirés, sans toucher aux routines.
    await database
      .insert(revokedAccess)
      .values({ email: a.email, revokedBy: "scim:directory" });
    expect(await enMarche(a.routineId)).toBe(true);

    const { passageA, passageB } = await passagesDe(a, b);

    expect(tours).toEqual([b.id]);
    expect(passageA).toMatchObject({ status: "skipped", error: RETIRE });
    expect(passageB).toMatchObject({ status: "succeeded" });
    expect(await routineStore.consecutiveFailures(a.routineId)).toBe(0);
  });

  /*
   * Revue de la PR 662 : une personne retirée avant cette version n'a pas eu ses tâches mises en
   * pause, et « Retirer » ne se refait pas sur sa ligne. Ses passages sont sautés quand même, comme
   * le dit le guide de l'administrateur, qui ne propose aucun geste pour les mettre en pause.
   */
  test("retirée avant cette version : ses tâches restent en marche, Retirer ne se refait pas, et chaque passage est sauté", async () => {
    const a = await personne("a");
    const b = await personne("b");
    // Le retrait d'avant #645 : la liste des accès retirés, sans pause.
    await database
      .insert(revokedAccess)
      .values({ email: a.email, revokedBy: ADMIN.id });

    expect((await acces(a.id, true)).status).toBe(200);
    expect(await enMarche(a.routineId)).toBe(true);
    const lignes = await database
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, "person.access_revoked"),
          eq(auditEvents.targetId, a.id),
        ),
      );
    expect(lignes).toEqual([]);

    const { passageA, passageB } = await passagesDe(a, b);

    expect(tours).toEqual([b.id]);
    expect(passageA).toMatchObject({ status: "skipped", error: RETIRE });
    expect(passageB).toMatchObject({ status: "succeeded" });
    expect(await routineStore.consecutiveFailures(a.routineId)).toBe(0);
  });

  test("sans rôle : le passage de A est sauté, sans tour", async () => {
    const a = await personne("a");
    const b = await personne("b");
    await database.delete(userRoles).where(eq(userRoles.userId, a.id));

    const { passageA, passageB } = await passagesDe(a, b);

    expect(tours).toEqual([b.id]);
    expect(passageA).toMatchObject({ status: "skipped", error: SANS_ROLE });
    expect(passageB).toMatchObject({ status: "succeeded" });
  });

  /*
   * La même chose pour une tâche qui attendait une validation au moment du retrait : la personne
   * avait décidé, la reprise était en file, et l'administrateur retire son accès avant qu'elle passe.
   */
  describe("une tâche de A qui attendait une validation au moment du retrait", () => {
    /** Une routine dont le passage attend une demande d'envoi, décidée « Autoriser une fois ». */
    async function enAttente(qui: Personne) {
      const request = await approvals.open(
        approvalAction({
          actorId: qui.id,
          botId: qui.botId,
          toolRef: "mail/send",
          effect: "send",
          scope: "*",
          args: { objet: "Le point du matin" },
          continuation: {
            runId: randomUUID(),
            threadId: qui.conversation.threadId,
            toolCallId: randomUUID(),
            toolName: "mail_send",
            args: {},
            messages: [],
            state: {},
            context: [],
            forwardedProps: {},
            initiator: { kind: "routine", id: qui.routineId },
          },
        }),
      );
      demandes.push(request.id);
      const routineRunId = `${qui.routineId}-run-${randomUUID().slice(0, 8)}`;
      await database.insert(routineRuns).values({
        id: routineRunId,
        routineId: qui.routineId,
        status: "waiting",
        waiting: { kind: "approval", approvalId: request.id },
        finishedAt: new Date(),
      });
      await approvalService.decide(qui.id, request.id, "allow_once");
      // Due avant tout ce qu'un autre fichier aurait laissé dans la même base.
      await database
        .update(workItems)
        .set({ runAt: new Date("1980-01-01T00:00:00Z") })
        .where(
          and(
            eq(workItems.kind, "approval.resume"),
            eq(workItems.key, request.id),
          ),
        );
      return { requestId: request.id, routineRunId };
    }

    /** La vraie boucle des reprises, avec une action et un tour qui notent pour qui ils partent. */
    function boucle(
      options: {
        pendantLAction?: (actorId: string) => Promise<void>;
        /** La vérification, si ce n'est pas celle d'`index.ts`. */
        ecart?: typeof ecart;
      } = {},
    ) {
      const actions: string[] = [];
      const reprises: string[] = [];
      /** Les lignes de groupe closes, comme `groupConversations` les reçoit. */
      const fermes: { approvalId: string; text: string }[] = [];
      const tick = createApprovalResumeTick({
        recordDeadlineLine: async () => {
          throw new Error(
            "Cette reprise ne doit pas produire d'avis de délai.",
          );
        },
        approvalQueue: queue,
        approvalOwner: `${prefixe}-replica`,
        approvalService,
        // Par le portail, comme l'outil réel : la relecture d'avant l'action s'y arrête, sans rien
        // noter (`reprise-coupee.integration.test.ts`).
        executeApprovedAction: async (action) => {
          await approvalService.gate({
            actorId: action.actorId,
            botId: action.botId,
            toolRef: action.toolRef,
            effect: action.effect,
            scope: action.scope,
            args: action.args,
            continuation: currentApprovalContext(),
          });
          actions.push(action.actorId);
          await options.pendantLAction?.(action.actorId);
          return "Envoyé.";
        },
        database,
        auditStore,
        responsibilityStore: {} as ResponsibilityStore,
        groupConversations: {
          continueWaiting: <T>(_approvalId: string, run: () => Promise<T>) =>
            run(),
          closeWaiting: async (approvalId: string, text: string) => {
            fermes.push({ approvalId, text });
            return false;
          },
        },
        approvalContinuationRunner: async (input) => {
          reprises.push(input.ownerUserId);
          return { replyText: "C'est envoyé." };
        },
        channelStore,
        actorFor,
        sourceForCoordinationRun:
          createRunSources(database).sourceForCoordinationRun,
        notify: async () => undefined,
        ecart: options.ecart ?? ecart,
      });
      return { tick, actions, reprises, fermes };
    }

    /** Fait passer la boucle jusqu'à ce que ces reprises soient finies. */
    async function jusquAuBout(tick: () => Promise<void>, cles: string[]) {
      for (let essai = 0; essai < 20; essai += 1) {
        const finies = await database
          .select({ key: workItems.key })
          .from(workItems)
          .where(
            and(
              eq(workItems.kind, "approval.resume"),
              inArray(workItems.key, cles),
              isNotNull(workItems.finishedAt),
            ),
          );
        if (finies.length === cles.length) return;
        await tick();
      }
      throw new Error("les reprises ne sont pas allées au bout");
    }

    test("la reprise de A ne fait ni l'action ni le tour, son passage est sauté ; celle de B part", async () => {
      const a = await personne("a");
      const b = await personne("b");
      const attenteA = await enAttente(a);
      const attenteB = await enAttente(b);
      expect((await acces(a.id, true)).status).toBe(200);

      const { tick, actions, reprises, fermes } = boucle();
      await jusquAuBout(tick, [attenteA.requestId, attenteB.requestId]);

      // Ni l'action validée de A, ni la suite de sa conversation ; celles de B partent.
      expect(actions).toEqual([b.id]);
      expect(reprises).toEqual([b.id]);
      expect(await passage(attenteA.routineRunId)).toMatchObject({
        status: "skipped",
        error: PAS_FAITE,
        waiting: null,
      });
      expect(await routineStore.consecutiveFailures(a.routineId)).toBe(0);
      expect(await passage(attenteB.routineRunId)).toMatchObject({
        status: "succeeded",
        waiting: null,
      });
      // La demande de A est close, avec la raison ; celle de B, avec ce que l'action a rendu.
      expect(await approvals.get(a.id, attenteA.requestId)).toMatchObject({
        status: "completed",
        result: {
          content:
            "Not carried out: the access of the person it belongs to was removed.",
        },
      });
      expect(await approvals.get(b.id, attenteB.requestId)).toMatchObject({
        status: "completed",
        result: { content: "Envoyé." },
      });

      // Une ligne de groupe qui attendait la décision de A serait close, sans dire pourquoi ; rien
      // pour B, dont la conversation reprend.
      expect(fermes).toEqual([
        {
          approvalId: attenteA.requestId,
          text: RESUME_NOT_CARRIED_ON_GROUP_LINE,
        },
      ]);

      // Un passage de plus : rien ne repart pour A.
      await tick();
      expect(actions).toEqual([b.id]);
      expect(reprises).toEqual([b.id]);
    }, 30_000);

    /** Un objectif de cette personne, dont le run attend une demande d'envoi, décidée. */
    async function objectifEnAttente(qui: Personne) {
      const objectifId = `${qui.id}-objectif`;
      await database.insert(responsibilities).values({
        id: objectifId,
        ownerUserId: qui.id,
        agentId: qui.botId,
        channelId: qui.conversation.id,
        threadId: qui.conversation.threadId,
        title: "Le point du matin",
        instruction: "Envoyer le point du matin.",
        successCriteria: "Le point est envoyé.",
      });
      const evenementId = `${objectifId}-evenement`;
      await database.insert(responsibilityEvents).values({
        id: evenementId,
        ownerUserId: qui.id,
        source: "manual",
        externalId: randomUUID(),
        type: "requested",
        payload: {},
      });
      const request = await approvals.open(
        approvalAction({
          actorId: qui.id,
          botId: qui.botId,
          toolRef: "mail/send",
          effect: "send",
          scope: "*",
          args: { objet: "Le point du matin" },
          continuation: {
            runId: randomUUID(),
            threadId: qui.conversation.threadId,
            toolCallId: randomUUID(),
            toolName: "mail_send",
            args: {},
            messages: [],
            state: {},
            context: [],
            forwardedProps: {},
            initiator: { kind: "responsibility", id: objectifId },
          },
        }),
      );
      demandes.push(request.id);
      const runId = `${objectifId}-run`;
      await database.insert(responsibilityRuns).values({
        id: runId,
        responsibilityId: objectifId,
        eventId: evenementId,
        status: "waiting",
        waiting: { kind: "approval", approvalId: request.id },
        continuation: {
          waiting: { kind: "approval", approvalId: request.id },
          response: null,
        },
      });
      await approvalService.decide(qui.id, request.id, "allow_once");
      await database
        .update(workItems)
        .set({ runAt: new Date("1980-01-01T00:00:00Z") })
        .where(
          and(
            eq(workItems.kind, "approval.resume"),
            eq(workItems.key, request.id),
          ),
        );
      return { requestId: request.id, runId };
    }

    test("l'objectif de A qui attendait une validation est sauté, sans être remis en file", async () => {
      const a = await personne("a");
      const { requestId, runId } = await objectifEnAttente(a);
      expect((await acces(a.id, true)).status).toBe(200);

      // `responsibilityStore` est vide : remettre l'objectif en file lèverait une erreur.
      const { tick, actions, reprises } = boucle();
      await jusquAuBout(tick, [requestId]);

      expect(actions).toEqual([]);
      expect(reprises).toEqual([]);
      const [run] = await database
        .select()
        .from(responsibilityRuns)
        .where(eq(responsibilityRuns.id, runId));
      expect(run).toMatchObject({
        status: "skipped",
        error: PAS_FAITE,
        waiting: null,
        continuation: null,
      });
      expect(run?.finishedAt).not.toBeNull();
    }, 30_000);

    test("retirée pendant l'action validée : l'action est faite, mais aucun tour ne part en son nom", async () => {
      const a = await personne("a");
      const attenteA = await enAttente(a);

      const { tick, actions, reprises, fermes } = boucle({
        // L'annuaire retire l'accès de A pendant que son action part.
        pendantLAction: async (actorId) => {
          if (actorId === a.id)
            await database
              .insert(revokedAccess)
              .values({ email: a.email, revokedBy: "scim:directory" });
        },
      });
      await jusquAuBout(tick, [attenteA.requestId]);

      expect(actions).toEqual([a.id]);
      expect(reprises).toEqual([]);
      expect(fermes).toEqual([
        {
          approvalId: attenteA.requestId,
          text: RESUME_NOT_CARRIED_ON_GROUP_LINE,
        },
      ]);
      // L'action est faite : la raison le dit, pour qu'elle ne soit pas refaite une fois l'accès
      // rendu (revue de la PR 662).
      expect(await passage(attenteA.routineRunId)).toMatchObject({
        status: "skipped",
        error: FAITE,
        waiting: null,
      });
      expect(await approvals.get(a.id, attenteA.requestId)).toMatchObject({
        status: "completed",
        result: { content: "Envoyé." },
      });
    }, 30_000);

    test("retirée pendant l'action validée d'un objectif : son run dit que l'action est faite", async () => {
      const a = await personne("a");
      const { requestId, runId } = await objectifEnAttente(a);

      const { tick, actions, reprises } = boucle({
        pendantLAction: async (actorId) => {
          if (actorId === a.id)
            await database
              .insert(revokedAccess)
              .values({ email: a.email, revokedBy: "scim:directory" });
        },
      });
      await jusquAuBout(tick, [requestId]);

      expect(actions).toEqual([a.id]);
      expect(reprises).toEqual([]);
      const [run] = await database
        .select()
        .from(responsibilityRuns)
        .where(eq(responsibilityRuns.id, runId));
      expect(run).toMatchObject({
        status: "skipped",
        error: FAITE,
        waiting: null,
        continuation: null,
      });
    }, 30_000);

    test("une action commencée sans résultat enregistré : la demande porte le résultat inconnu, le passage le dit", async () => {
      const a = await personne("a");
      const attenteA = await enAttente(a);
      // L'action a commencé (la demande est consommée), et son résultat n'a pas pu être enregistré.
      const demande = await approvals.get(a.id, attenteA.requestId);
      expect(
        await approvals.consume(
          a.id,
          attenteA.requestId,
          demande.action.actionDigest,
        ),
      ).toBeTruthy();
      expect((await acces(a.id, true)).status).toBe(200);

      const { tick, actions, reprises } = boucle();
      await jusquAuBout(tick, [attenteA.requestId]);

      expect(actions).toEqual([]);
      expect(reprises).toEqual([]);
      expect(await approvals.get(a.id, attenteA.requestId)).toMatchObject({
        status: "completed",
        result: { content: OUTCOME_UNKNOWN, error: OUTCOME_UNKNOWN },
      });
      expect(await passage(attenteA.routineRunId)).toMatchObject({
        status: "skipped",
        error: PEUT_ETRE,
        waiting: null,
      });
    }, 30_000);

    /*
     * Revue de la PR 662 : une panne de la vérification n'est pas une réponse. Rien n'est clos : la
     * reprise est rendue, la demande reste décidée, le passage attend encore ; le passage suivant
     * relit.
     */
    test("la vérification ne peut pas lire : rien n'est clos, et la reprise est retentée", async () => {
      const a = await personne("a");
      const attenteA = await enAttente(a);
      expect((await acces(a.id, true)).status).toBe(200);

      const { tick, actions, reprises } = boucle({
        ecart: async () => {
          throw new Error("la base ne répond pas");
        },
      });
      await tick();

      expect(actions).toEqual([]);
      expect(reprises).toEqual([]);
      expect(await approvals.get(a.id, attenteA.requestId)).toMatchObject({
        status: "approved",
        result: null,
      });
      expect(await passage(attenteA.routineRunId)).toMatchObject({
        status: "waiting",
        waiting: { kind: "approval", approvalId: attenteA.requestId },
      });
      const [reprise] = await database
        .select()
        .from(workItems)
        .where(
          and(
            eq(workItems.kind, "approval.resume"),
            eq(workItems.key, attenteA.requestId),
          ),
        );
      expect(reprise).toMatchObject({
        attempts: 1,
        finishedAt: null,
        claimedBy: null,
        lastError: "la base ne répond pas",
      });

      // La base revenue, la reprise suivante clôt pour de bon.
      await database
        .update(workItems)
        .set({ runAt: new Date("1980-01-01T00:00:00Z") })
        .where(
          and(
            eq(workItems.kind, "approval.resume"),
            eq(workItems.key, attenteA.requestId),
          ),
        );
      const suite = boucle();
      await jusquAuBout(suite.tick, [attenteA.requestId]);
      expect(suite.actions).toEqual([]);
      expect(await passage(attenteA.routineRunId)).toMatchObject({
        status: "skipped",
        error: PAS_FAITE,
      });
    }, 30_000);

    /*
     * Escouade (#663) : un serveur arrêté pendant la suite, après l'action validée, laisse la reprise
     * prise, son bail passé : elle est lue coupée, et jamais refaite. Puis l'accès de A est retiré.
     * Avant, le passage de sa routine finissait en échec, compté dans les dix ; il est sauté, et dit
     * que l'action a été faite. Celui de B finit en échec, comme avant.
     */
    test("#663 : la reprise coupée de A ne compte pas d'échec, son passage est sauté ; celle de B finit en échec, comme avant", async () => {
      const a = await personne("a");
      const b = await personne("b");
      const attenteA = await enAttente(a);
      const attenteB = await enAttente(b);
      for (const [qui, attente] of [
        [a, attenteA],
        [b, attenteB],
      ] as const) {
        const [prise] = await queue.claim({
          kind: "approval.resume",
          owner: `${prefixe}-arrete`,
          leaseMs: 60_000,
          only: sql`"work_items"."key" = ${attente.requestId}`,
        });
        if (!prise) throw new Error("La reprise n'est pas en file.");
        const demande = await approvals.get(qui.id, attente.requestId);
        expect(
          await approvals.consume(
            qui.id,
            attente.requestId,
            demande.action.actionDigest,
          ),
        ).toBe(true);
        await approvals.saveResult(qui.id, attente.requestId, {
          content: "Envoyé.",
        });
        await database
          .update(workItems)
          .set({
            leaseUntil: sql`now() - interval '1 second'`,
            updatedAt: sql`now() - interval '1 second'`,
            runAt: new Date("1980-01-01T00:00:00Z"),
          })
          .where(
            and(
              eq(workItems.kind, "approval.resume"),
              eq(workItems.key, attente.requestId),
            ),
          );
      }
      expect((await acces(a.id, true)).status).toBe(200);

      const { tick, actions, reprises, fermes } = boucle();
      await jusquAuBout(tick, [attenteA.requestId, attenteB.requestId]);

      // Coupée, jamais refaite : ni action ni tour, pour personne.
      expect(actions).toEqual([]);
      expect(reprises).toEqual([]);
      expect(await passage(attenteA.routineRunId)).toMatchObject({
        status: "skipped",
        error: FAITE,
        waiting: null,
      });
      expect(await routineStore.consecutiveFailures(a.routineId)).toBe(0);
      expect(await passage(attenteB.routineRunId)).toMatchObject({
        status: "failed",
        waiting: null,
      });
      expect(await routineStore.consecutiveFailures(b.routineId)).toBe(1);
      // La ligne d'un groupe qui attendait A prend la phrase neutre, pas celle de la coupure.
      expect(
        fermes.filter((ferme) => ferme.approvalId === attenteA.requestId),
      ).toEqual([
        {
          approvalId: attenteA.requestId,
          text: RESUME_NOT_CARRIED_ON_GROUP_LINE,
        },
      ]);
    }, 30_000);
  });
});

/*
 * Escouade (#663, suite de #645) : chaque autre chemin sans écran qui agit au nom de la personne.
 * Pour chacun, l'essai à deux comptes : A est écartée (accès retiré par la vraie route de
 * l'administration, ou plus de rôle), et son passage suivant ne fait partir aucun tour ; celui de B
 * part. Chaque chemin est branché comme dans `index.ts`, avec la vraie vérification
 * (`createEcartDeLaPersonne`), la vraie file et les vrais magasins. Seuls les tours du modèle sont
 * remplacés, par des fonctions qui notent pour qui ils partent.
 *
 * Le cas « sans rôle » de chaque chemin dit où est la vérification : `actorFor` lève sans rôle, et
 * une vérification placée après lui ne verrait jamais cette personne.
 */
describe("#663 : une personne écartée, ses objectifs, réveils, réponses, tours de groupe et sous-agents ne partent plus en son nom", () => {
  const prefixe = `ecart663-${suite}`;
  const ADMIN = {
    id: `${prefixe}-admin`,
    email: `${prefixe}-admin@example.test`,
    name: "Administratrice",
    image: null,
  };
  const personnes: string[] = [];
  const collegues: string[] = [];
  /** Les lignes de file que ce bloc a mises en file, par sorte, pour n'effacer qu'elles. */
  const cles: { kind: string; key: string }[] = [];
  /** Due avant tout ce qu'un autre fichier aurait laissé dans la même base. */
  const AUTREFOIS = new Date("1980-01-01T00:00:00Z");

  const auditStore = createAuditStore(database);
  const roleRepository = createRoleRepository(database);
  /** Comme `index.ts` : le rôle relu à chaque fois, et `SansRole` sans rôle. */
  const actorFor = async (id: string): Promise<AgentActor> => {
    const roles = await roleRepository.rolesForUser(id);
    if (!roles.includes("admin") && !roles.includes("user"))
      throw new SansRole("A routine requires an authorized owner.");
    return { id, role: roles.includes("admin") ? "admin" : "user" };
  };
  const people = createPeopleStore(database, []);
  const ecart = createEcartDeLaPersonne({ people, actorFor });
  const threadIdentity = createThreadIdentity(`deploiement-${prefixe}`);
  const channelStore = createChannelStore(database, profiles, threadIdentity);
  const queue = createWorkQueue(database);
  const { sourceForCoordinationRun } = createRunSources(database);

  /** L'écran Personnes de l'administration, par la vraie route. */
  const app = createApp(
    loadConfig(testEnvironment()),
    {
      handler: () => new Response(null, { status: 204 }),
      api: { getSession: async () => ({ user: ADMIN }) },
    } as never,
    { rolesForUser: async () => ["admin"] },
    ...(Array.from({ length: 9 }) as never[]),
    auditStore as never,
    ...(Array.from({ length: 4 }) as never[]),
    people as never,
  );

  /** Les deux façons d'être écartée, et le début de la raison que chacune laisse. */
  const FACONS = [
    {
      facon: "accès retiré par l'administrateur",
      cause: "Its owner's access was removed",
      ecarter: async (id: string) => {
        const reponse = await app.request(
          `http://openbot.test/api/admin/people/${id}/access`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ revoked: true }),
          },
        );
        expect(reponse.status).toBe(200);
      },
    },
    {
      facon: "plus de rôle",
      cause: "Its owner has no role on this deployment any more",
      ecarter: async (id: string) => {
        await database.delete(userRoles).where(eq(userRoles.userId, id));
      },
    },
  ] as const;

  /** Une personne avec son rôle, son collègue IA et leur conversation. */
  async function personne(nom: string) {
    const id = `${prefixe}-${nom}-${randomUUID().slice(0, 8)}`;
    await database
      .insert(users)
      .values({ id, email: `${id}@example.test`, name: nom });
    await database.insert(userRoles).values({ userId: id, role: "user" });
    personnes.push(id);
    const owner: AgentActor = { id, role: "user" };
    const collegue = await profiles.create(owner, {
      name: `Veille ${nom}`,
      title: "Veille",
      roleDescription: "Fait le point du matin.",
      visibility: "private",
    });
    collegues.push(collegue.id);
    const conversation = await channelStore.direct(owner, collegue.id);
    return { id, owner, botId: collegue.id, conversation };
  }
  type Personne = Awaited<ReturnType<typeof personne>>;

  /** Ce qui est en file pour ce bloc, mis en tête de file. */
  async function enTete(kind: string, key: string) {
    cles.push({ kind, key });
    await database
      .update(workItems)
      .set({ runAt: AUTREFOIS })
      .where(and(eq(workItems.kind, kind), eq(workItems.key, key)));
  }

  async function ligneDeFile(kind: string, key: string) {
    const [row] = await database
      .select()
      .from(workItems)
      .where(and(eq(workItems.kind, kind), eq(workItems.key, key)));
    return row;
  }

  /** Fait passer une boucle jusqu'à ce que ces lignes de file soient finies. */
  async function jusquAuBout(
    passe: () => Promise<unknown>,
    kind: string,
    keys: string[],
  ) {
    for (let essai = 0; essai < 20; essai += 1) {
      const finies = await database
        .select({ key: workItems.key })
        .from(workItems)
        .where(
          and(
            eq(workItems.kind, kind),
            inArray(workItems.key, keys),
            isNotNull(workItems.finishedAt),
          ),
        );
      if (finies.length === keys.length) return;
      await passe();
    }
    throw new Error(`les lignes ${kind} ne sont pas allées au bout`);
  }

  beforeAll(async () => {
    await database.insert(users).values({
      id: ADMIN.id,
      email: ADMIN.email,
      name: ADMIN.name,
    });
  });

  afterAll(async () => {
    for (const { kind, key } of cles)
      await database
        .delete(workItems)
        .where(and(eq(workItems.kind, kind), eq(workItems.key, key)));
    const leurs = await database
      .select({ id: channelMemberships.channelId })
      .from(channelMemberships)
      .where(inArray(channelMemberships.userId, personnes));
    if (leurs.length)
      await database.delete(channels).where(
        inArray(
          channels.id,
          leurs.map((row) => row.id),
        ),
      );
    await database.delete(revokedAccess).where(
      inArray(
        revokedAccess.email,
        personnes.map((id) => `${id}@example.test`),
      ),
    );
    await database
      .delete(users)
      .where(inArray(users.id, [...personnes, ADMIN.id]));
    if (collegues.length) {
      await database
        .delete(agentProfiles)
        .where(inArray(agentProfiles.agentId, collegues));
      await database.delete(agents).where(inArray(agents.id, collegues));
    }
  });

  describe("les objectifs et leurs déclencheurs", () => {
    /** Le vrai magasin des objectifs, avec la cible relue comme `index.ts` la relit. */
    const objectifs = createResponsibilityStore(database, {
      resolveTarget: async (ownerUserId, agentId, channelId) => {
        const actor = await actorFor(ownerUserId);
        const [collegue, conversation] = await Promise.all([
          profiles.get(actor, agentId),
          channelStore.get(actor, channelId),
        ]);
        return collegue &&
          conversation?.active &&
          conversation.agentIds.includes(agentId)
          ? { threadId: conversation.threadId }
          : null;
      },
      ecart,
    });
    let tours: string[] = [];
    const moteur = createResponsibilityEngine({
      store: objectifs,
      queue,
      runTurn: async (input) => {
        tours.push(input.ownerUserId);
        return { replyText: "Point fait." };
      },
    });

    /** Un objectif de la personne, qu'un évènement GitHub `push` réveille aussi. */
    async function objectif(qui: Personne) {
      return objectifs.create(qui.id, {
        agentId: qui.botId,
        channelId: qui.conversation.id,
        title: "Suivre les livraisons",
        instruction: "Faire le point des livraisons.",
        successCriteria: "Chaque livraison est signalée.",
        subscriptions: [{ source: "github", eventType: "push" }],
      });
    }

    async function run(runId: string) {
      const [row] = await database
        .select()
        .from(responsibilityRuns)
        .where(eq(responsibilityRuns.id, runId));
      return row;
    }

    /** Les runs de A et de B, mis en file par `evenement`, puis passés par le vrai moteur. */
    async function runsDe(
      a: Personne,
      b: Personne,
      evenement: (qui: Personne, but: string) => Promise<string[]>,
      avant: () => Promise<void>,
    ) {
      const butA = await objectif(a);
      const butB = await objectif(b);
      await avant();
      const [runA] = await evenement(a, butA.id);
      const [runB] = await evenement(b, butB.id);
      if (!runA || !runB) throw new Error("aucun run en file");
      await enTete(RESPONSIBILITY_RUN_KIND, runA);
      await enTete(RESPONSIBILITY_RUN_KIND, runB);
      tours = [];
      await jusquAuBout(
        () => moteur.dispatch({ owner: `${prefixe}-objectifs`, limit: 1 }),
        RESPONSIBILITY_RUN_KIND,
        [runA, runB],
      );
      return {
        runA: await run(runA),
        runB: await run(runB),
        // Seulement les tours de ce bloc : la file peut porter ceux d'un autre fichier.
        tours: tours.filter((id) => id === a.id || id === b.id),
      };
    }

    /** Exécuter maintenant : un évènement manuel qui nomme l'objectif. */
    const executerMaintenant = async (qui: Personne, but: string) =>
      (
        await moteur.ingest({
          ownerUserId: qui.id,
          responsibilityId: but,
          source: "manual",
          externalId: randomUUID(),
          type: "requested",
          payload: {},
        })
      ).runIds;
    /** Un déclencheur : un évènement GitHub `push`, que l'abonnement de l'objectif reçoit. */
    const declencheur = async (qui: Personne) =>
      (
        await moteur.ingest({
          ownerUserId: qui.id,
          source: "github",
          externalId: randomUUID(),
          type: "push",
          payload: { ref: "refs/heads/main" },
        })
      ).runIds;

    for (const { facon, cause, ecarter } of FACONS)
      for (const [nom, evenement] of [
        ["Exécuter maintenant", executerMaintenant],
        ["un déclencheur", declencheur],
      ] as const)
        test(`essai à deux comptes, ${facon}, ${nom} : le run de A est sauté, sans tour ; celui de B part`, async () => {
          const a = await personne("a");
          const b = await personne("b");

          const { runA, runB, tours } = await runsDe(a, b, evenement, () =>
            ecarter(a.id),
          );

          expect(tours).toEqual([b.id]);
          expect(runA).toMatchObject({
            status: "skipped",
            error: `${cause}, so the goal did not run.`,
          });
          expect(runA?.finishedAt).not.toBeNull();
          expect(runB).toMatchObject({
            status: "succeeded",
            replyText: "Point fait.",
          });
        });

    test("la vérification ne peut pas lire : le run est sauté, sans tour, avec sa raison", async () => {
      const a = await personne("a");
      const butA = await objectif(a);
      const enPanne = createResponsibilityStore(database, {
        resolveTarget: async () => {
          throw new Error(
            "La cible n'est pas lue quand la vérification lâche.",
          );
        },
        ecart: async () => {
          throw new Error("la base ne répond pas");
        },
      });
      const [runId] = await executerMaintenant(a, butA.id);
      if (!runId) throw new Error("aucun run en file");
      cles.push({ kind: RESPONSIBILITY_RUN_KIND, key: runId });

      expect(await enPanne.beginRun(runId)).toBeNull();
      expect(await run(runId)).toMatchObject({
        status: "skipped",
        error:
          "Its owner's access could not be checked, so the goal did not run.",
      });
    });
  });

  describe("les réveils", () => {
    /** Un jour ancien pour le magasin : les réveils de ce bloc sont dus avant tous les autres. */
    const autrefois = new Date(Date.UTC(1999, 0, 1));
    const reveils = createWakeUpStore(database, { now: () => autrefois });
    let tours: string[] = [];
    const boucle = createWakeUpRunner({
      queue,
      store: reveils,
      owner: `${prefixe}-reveils`,
      actorFor,
      channels: channelStore,
      runTurn: async (input) => {
        tours.push(input.ownerUserId);
        return { replyText: "Le build est passé." };
      },
      ecart,
    });

    async function reveilDe(qui: Personne) {
      const reveil = await reveils.schedule({
        ownerUserId: qui.id,
        agentId: qui.botId,
        reason: "Revoir le build.",
        dueAt: new Date(autrefois.getTime() + 5 * 60_000),
      });
      cles.push({ kind: WAKE_UP_KIND, key: reveil.id });
      return reveil.id;
    }

    const issue = async (qui: Personne, id: string) =>
      (await reveils.list(qui.id, qui.botId)).find((reveil) => reveil.id === id)
        ?.outcome;

    for (const { facon, cause, ecarter } of FACONS)
      test(`essai à deux comptes, ${facon} : le réveil de A est sauté, sans tour ; celui de B part`, async () => {
        const a = await personne("a");
        const b = await personne("b");
        const reveilA = await reveilDe(a);
        const reveilB = await reveilDe(b);
        await ecarter(a.id);

        tours = [];
        await jusquAuBout(() => boucle.sweep(), WAKE_UP_KIND, [
          reveilA,
          reveilB,
        ]);

        expect(tours.filter((id) => id === a.id || id === b.id)).toEqual([
          b.id,
        ]);
        expect(await issue(a, reveilA)).toMatchObject({
          status: "skipped",
          detail: `${cause}, so the follow-up did not run.`,
        });
        expect(await issue(b, reveilB)).toMatchObject({ status: "succeeded" });
      });

    test("la vérification ne peut pas lire : le réveil est sauté, sans tour, avec sa raison", async () => {
      const a = await personne("a");
      const reveilA = await reveilDe(a);
      const enPanne = createWakeUpRunner({
        queue,
        store: reveils,
        owner: `${prefixe}-reveils`,
        actorFor,
        channels: channelStore,
        runTurn: async () => {
          throw new Error("Aucun tour quand la vérification lâche.");
        },
        ecart: async () => {
          throw new Error("la base ne répond pas");
        },
      });

      await jusquAuBout(() => enPanne.sweep(), WAKE_UP_KIND, [reveilA]);

      expect(await issue(a, reveilA)).toMatchObject({
        status: "skipped",
        detail:
          "Its owner's access could not be checked, so the follow-up did not run.",
      });
    });
  });

  describe("les réponses aux questions", () => {
    /** Ce que la boucle a fait savoir hors de l'écran (Slack, téléphone), et à qui. */
    let ditAilleurs: string[] = [];
    let tours: string[] = [];
    const recordDeadlineLine = async () => {
      throw new Error("Cette réponse ne doit pas produire d'avis de délai.");
    };
    const reponses = createPersonResponseTick({
      recordDeadlineLine,
      approvalQueue: queue,
      personResponseOwner: `${prefixe}-reponses`,
      // Comme `index.ts` : la conversation de la question, et le collègue IA relu pour la personne.
      authoriseQuestion: createQuestionAuthority({
        sourceForCoordinationRun,
        botAvailable: async (actorId, botId) =>
          Boolean(await profiles.get(await actorFor(actorId), botId)),
      }),
      approvalContinuationRunner: (async (input: { ownerUserId: string }) => {
        tours.push(input.ownerUserId);
        return { replyText: "Je note : vendredi." };
      }) as unknown as LanceurDesReprises,
      // Lu seulement pour la question d'un objectif, ce que ces questions ne sont jamais.
      responsibilityStore: {} as ResponsibilityStore,
      responsibilityAnswerTurn: () => {
        throw new Error("Aucune question d'objectif ici.");
      },
      sourceForCoordinationRun,
      channelStore,
      actorFor,
      notify: async (scope) => {
        ditAilleurs.push(scope.ownerUserId);
      },
      auditStore,
      ecart,
    });

    /** La réponse de la personne à la question qu'une tâche programmée lui a posée, en file. */
    async function reponseDe(qui: Personne) {
      const key = `${prefixe}-reponse-${randomUUID()}`;
      await queue.offer({
        kind: "person.response",
        key,
        payload: {
          ownerUserId: qui.id,
          question: {
            actorId: qui.id,
            botId: qui.botId,
            threadId: qui.conversation.threadId,
            runId: randomUUID(),
            question: "Quelle date donner à Sam ?",
            mode: "completed_question",
            initiator: { kind: "routine", id: `${qui.id}-routine` },
          },
          response: "Vendredi.",
        },
      });
      await enTete("person.response", key);
      return key;
    }

    for (const { facon, ecarter } of FACONS)
      test(`essai à deux comptes, ${facon} : la réponse de A n'est pas reprise, sans tour ni avis ; celle de B part`, async () => {
        const a = await personne("a");
        const b = await personne("b");
        const reponseA = await reponseDe(a);
        const reponseB = await reponseDe(b);
        await ecarter(a.id);

        tours = [];
        ditAilleurs = [];
        await jusquAuBout(reponses, "person.response", [reponseA, reponseB]);

        expect(tours.filter((id) => id === a.id || id === b.id)).toEqual([
          b.id,
        ]);
        // Rien n'est dit à A, nulle part ; B reçoit la réponse de son collègue IA.
        expect(ditAilleurs.filter((id) => id === a.id)).toEqual([]);
        expect(ditAilleurs.filter((id) => id === b.id)).toEqual([b.id]);
        // Finie à son unique essai, sans échec : sa raison est sur la ligne, pour l'exploitant.
        expect(await ligneDeFile("person.response", reponseA)).toMatchObject({
          attempts: 1,
          lastError:
            facon === "plus de rôle"
              ? "The person who answered has no role on this deployment any more, so the answer was not picked up."
              : "The access of the person who answered was removed, so the answer was not picked up.",
        });
        expect(
          (await ligneDeFile("person.response", reponseB))?.lastError,
        ).toBeNull();
      });

    /**
     * Ce que laisse un serveur arrêté pendant le tour repris : la réponse prise à son unique essai,
     * jamais rendue, son bail passé. La boucle suivante la lit coupée (`cutOff`).
     */
    async function coupee(key: string) {
      const [prise] = await queue.claim({
        kind: "person.response",
        owner: `${prefixe}-arrete`,
        leaseMs: 60_000,
        only: sql`"work_items"."key" = ${key}`,
      });
      if (!prise) throw new Error("La réponse n'est pas en file.");
      await database
        .update(workItems)
        .set({ leaseUntil: sql`now() - interval '1 second'` })
        .where(
          and(eq(workItems.kind, "person.response"), eq(workItems.key, key)),
        );
    }

    /** L'aperçu d'une conversation, tel que sa liste le montre. */
    async function apercu(channelId: string) {
      const [row] = await database
        .select({
          source: channels.lastMessageSourceId,
          texte: channels.lastMessage,
        })
        .from(channels)
        .where(eq(channels.id, channelId));
      return row;
    }

    /*
     * Revue de la PR 676 : la reprise coupée d'une réponse écrivait son avis dans la conversation
     * avant toute vérification, au nom de la personne, et dans un groupe dans l'aperçu que tous les
     * membres lisent.
     */
    for (const { facon, ecarter } of FACONS)
      test(`essai à deux comptes, ${facon} : la reprise coupée de A ne dit rien, ni dans sa conversation ni ailleurs ; B lit l'avis de la coupure`, async () => {
        const a = await personne("a");
        const b = await personne("b");
        const reponseA = await reponseDe(a);
        const reponseB = await reponseDe(b);
        await coupee(reponseA);
        await coupee(reponseB);
        await ecarter(a.id);
        const avantA = await apercu(a.conversation.id);

        tours = [];
        ditAilleurs = [];
        // Une prise chacune : la coupure est lue, jamais refaite.
        await reponses();
        await reponses();

        expect(tours).toEqual([]);
        expect(ditAilleurs.filter((id) => id === a.id || id === b.id)).toEqual([
          b.id,
        ]);
        expect(await apercu(a.conversation.id)).toEqual(avantA);
        expect(await apercu(b.conversation.id)).toMatchObject({
          source: `person-response:${reponseB}:failed`,
        });
        // Rendues toutes les deux comme avant, avec la raison de la coupure, et plus jamais prises.
        for (const cle of [reponseA, reponseB])
          expect(await ligneDeFile("person.response", cle)).toMatchObject({
            attempts: 2,
            finishedAt: null,
            claimedBy: null,
            lastError:
              "The resumed turn was cut off partway through, by a restart or a crash, and is never run again.",
          });
      });

    test("la vérification ne peut pas lire : rien n'est repris ni dit, et la réponse attend, sans essai compté", async () => {
      const b = await personne("b");
      const reponseB = await reponseDe(b);
      await coupee(reponseB);
      const avantB = await apercu(b.conversation.id);
      const a = await personne("a");
      const reponseA = await reponseDe(a);
      const enPanne = createPersonResponseTick({
        recordDeadlineLine,
        approvalQueue: queue,
        personResponseOwner: `${prefixe}-reponses`,
        authoriseQuestion: async () => undefined,
        approvalContinuationRunner: (async () => {
          throw new Error("Aucun tour quand la vérification lâche.");
        }) as unknown as LanceurDesReprises,
        responsibilityStore: {} as ResponsibilityStore,
        responsibilityAnswerTurn: () => {
          throw new Error("Aucune question d'objectif ici.");
        },
        sourceForCoordinationRun,
        channelStore,
        actorFor,
        notify: async (scope) => {
          ditAilleurs.push(scope.ownerUserId);
        },
        auditStore,
        ecart: async () => {
          throw new Error("la base ne répond pas");
        },
      });
      ditAilleurs = [];

      await enPanne();
      await enPanne();
      expect(await apercu(b.conversation.id)).toEqual(avantB);
      expect(await ligneDeFile("person.response", reponseB)).toMatchObject({
        attempts: 2,
        claimedBy: null,
        lastError:
          "The resumed turn was cut off partway through, by a restart or a crash, and is never run again.",
      });
      expect(ditAilleurs).toEqual([]);
      expect(await ligneDeFile("person.response", reponseA)).toMatchObject({
        attempts: 0,
        finishedAt: null,
        claimedBy: null,
        lastError:
          "The access of the person who answered could not be checked, so the answer was not picked up yet.",
      });
    });
  });

  describe("#1264 : les relais en dehors du groupe", () => {
    const bureau = createHandoffDesk({
      queue,
      profiles,
      actorFor,
      auditStore,
      mayAddress: async () => true,
      caps: { maxDepth: 2, maxPerRun: 3 },
      servicesEnabled: true,
    });

    /** Vraie offre entre deux collègues privés de la même personne. */
    async function confier(qui: Personne) {
      const cible = await profiles.create(qui.owner, {
        name: "Lucie",
        title: "Suivi de dossier",
        roleDescription: "Retrouve les échéances.",
        visibility: "private",
      });
      collegues.push(cible.id);
      const runId = randomUUID();
      const resultat = await bureau.send({
        from: {
          actorId: qui.id,
          botId: qui.botId,
          threadId: qui.conversation.threadId,
          runId,
          depth: 0,
        },
        target: cible.id,
        envelope: { task: "Quelle échéance a été retenue ?" },
      });
      expect(resultat.ok).toBe(true);
      const [ligne] = await database
        .select({ key: workItems.key })
        .from(workItems)
        .where(
          and(
            eq(workItems.kind, HANDOFF_KIND),
            sql`${workItems.payload}->>'runId' = ${runId}`,
          ),
        );
      if (!ligne) throw new Error("Le relais n'est pas en file.");
      const { key } = ligne;
      for (const cle of [key, `relay:${key}`, `notice:${key}`])
        cles.push({ kind: HANDOFF_KIND, key: cle });
      return key;
    }

    /** Le passage s'arrête à la signature et à la remise. Aucun modèle externe. */
    function boucleRelais(
      ids: string[],
      verifier = ecart,
      avantRemise?: (id: string) => Promise<void>,
    ) {
      const signes: string[] = [];
      const remis: string[] = [];
      const signales: string[] = [];
      const boucle = createHandoffRunner({
        ecart: verifier,
        queue: {
          ...queue,
          claim: (options) =>
            queue.claim({
              ...options,
              only: inArray(
                sql<string>`"work_items"."payload"->>'actorId'`,
                ids,
              ),
            }),
        },
        owner: `${prefixe}-relais`,
        onSettled: async (travail) => {
          signales.push(travail.actorId);
        },
        auditStore,
        sign: (travail) => {
          signes.push(travail.actorId);
          return "signature";
        },
        delivery: {
          deliver: async ({ work }) => {
            await avantRemise?.(work.actorId);
            remis.push(work.actorId);
            return { answer: work.answerIn ? null : "Le 16 décembre." };
          },
        },
      });
      return { boucle, signes, remis, signales };
    }

    for (const { facon, ecarter } of FACONS)
      for (const retour of [false, true])
        test(`${facon} avant ${retour ? "le retour" : "le départ"} : seul le relais de B arrive`, async () => {
          const a = await personne("a");
          const b = await personne("b");
          const cleA = await confier(a);
          const cleB = await confier(b);
          const { boucle, signes, remis, signales } = boucleRelais([
            a.id,
            b.id,
          ]);
          if (retour) {
            // Les deux réponses sont déjà en file lorsque la personne perd son accès.
            await boucle.sweep();
            expect(remis.sort()).toEqual([a.id, b.id].sort());
            signes.length = 0;
            remis.length = 0;
            signales.length = 0;
          }
          await ecarter(a.id);
          const rapport = await boucle.sweep();
          expect(signes).toEqual([b.id]);
          expect(remis).toEqual([b.id]);
          expect(signales).toEqual([b.id]);
          const cle = retour ? `relay:${cleA}` : cleA;
          const raison =
            facon === "plus de rôle"
              ? "The person has no role on this deployment any more, so the handoff was stopped."
              : "The person's access was removed, so the handoff was stopped.";
          expect(rapport.skipped).toEqual([{ key: cle, reason: raison }]);
          const ligne = await ligneDeFile(HANDOFF_KIND, cle);
          expect(ligne?.finishedAt).toBeInstanceOf(Date);
          expect(ligne?.lastError).toBe(raison);
          expect(
            await ligneDeFile(HANDOFF_KIND, `notice:${cleA}`),
          ).toBeUndefined();
          if (!retour) {
            expect(
              await ligneDeFile(HANDOFF_KIND, `relay:${cleA}`),
            ).toBeUndefined();
            await boucle.sweep();
            expect(remis).toEqual([b.id, b.id]);
          }
          expect(
            (await ligneDeFile(HANDOFF_KIND, `relay:${cleB}`))?.finishedAt,
          ).toBeInstanceOf(Date);
          const refus = await database
            .select({ payload: auditEvents.payload })
            .from(auditEvents)
            .where(
              and(
                eq(auditEvents.actorUserId, a.id),
                eq(auditEvents.eventType, "agent.handoff_failed"),
              ),
            );
          expect(refus).toHaveLength(1);
          expect(refus[0]?.payload).toMatchObject({ final: true });
          expect(JSON.stringify(refus)).not.toContain("échéance");
        });

    test("la pause du collègue ne masque pas un retrait avant le retour", async () => {
      const a = await personne("a");
      const cle = await confier(a);
      const { boucle, signales } = boucleRelais([a.id]);
      await boucle.sweep();
      signales.length = 0;
      configureBotLifecycle({ database });
      try {
        await createBotLifecycleStore(database).pause(a.id, a.botId);
        await FACONS[0].ecarter(a.id);
        await boucle.sweep();
        expect(signales).toEqual([]);
        expect(
          (await ligneDeFile(HANDOFF_KIND, `relay:${cle}`))?.lastError,
        ).toContain("access was removed");
      } finally {
        resetBotLifecycleForTests();
      }
    });

    test("le verrou expire après le retrait de A : seul B reçoit un signal de fin", async () => {
      const a = await personne("a");
      const b = await personne("b");
      const cle = await confier(a);
      await confier(b);
      const { boucle, signales } = boucleRelais(
        [a.id, b.id],
        ecart,
        async (id) => {
          if (id !== a.id) return;
          await FACONS[0].ecarter(a.id);
          throw new ThreadBusyError("Le fil est occupé.");
        },
      );
      await boucle.sweep();
      expect(signales).toEqual([b.id]);
      expect((await ligneDeFile(HANDOFF_KIND, cle))?.claimedBy).toBeNull();
    });

    for (const panne of [false, true])
      test(`${panne ? "lecture impossible" : "accès retiré"} : ni activité ni liste des relais pour A, le fil se libère et B reçoit ses signaux`, async () => {
        const a = await personne("a");
        const b = await personne("b");
        await confier(a);
        const cleB = await confier(b);
        const canaux = createChannelStore(
          database,
          profiles,
          threadIdentity,
          [],
          async (id) => {
            if (panne && id === a.id) throw new Error("lecture impossible");
            return ecart(id);
          },
        );
        const hub = createChannelEventHub();
        const pourA: string[] = [];
        const pourB: ChannelActivityEvent[] = [];
        const fermerA = hub.register(a.id, (message) => pourA.push(message));
        const fermerB = hub.register(b.id, (message) =>
          pourB.push(JSON.parse(message)),
        );
        const ecoute = await startChannelActivityListener(
          testDatabaseUrl(),
          hub,
        );
        try {
          if (!panne) await FACONS[0].ecarter(a.id);
          // La fin du relais aller et le verrou au retour passent tous deux par signalBusy.
          // Même si la notification est interdite, la file doit voir chaque prise et libération.
          for (const {
            conversation: { threadId },
          } of [a, b]) {
            for (const occupe of [true, false]) {
              await canaux.signalBusy(threadId, occupe, "execution:retour");
              const [etat] = await database
                .select({ occupe: travailleEnBase })
                .from(channelThreads)
                .where(eq(channelThreads.threadId, threadId));
              expect(etat?.occupe).toBe(occupe);
            }
            await canaux.signalWork(threadId);
          }
          // Les NOTIFY de B, sur la même écoute, suivent tous ceux de A.
          const fin = Date.now() + 5000;
          while (pourB.length < 3 && Date.now() < fin) await Bun.sleep(20);
          expect(pourB.map((e) => e.busy)).toEqual([true, false, undefined]);
          for (const e of pourB)
            expect(e.work?.map((t) => t.key)).toEqual([cleB]);
          expect(pourA).toEqual([]);
        } finally {
          fermerA();
          fermerB();
          await ecoute.stop();
        }
      });

    test("lecture indisponible : ni tour ni avis, la remise reprend après vérification", async () => {
      const a = await personne("a");
      const cle = await confier(a);
      let panne = true;
      const { boucle, signes, remis, signales } = boucleRelais(
        [a.id],
        async (id) => {
          if (panne) throw new Error("lecture impossible");
          return ecart(id);
        },
      );
      await boucle.sweep();
      expect(signes).toEqual([]);
      expect(remis).toEqual([]);
      expect(signales).toEqual([]);
      expect(await ligneDeFile(HANDOFF_KIND, cle)).toMatchObject({
        attempts: 0,
        claimedBy: null,
        finishedAt: null,
        lastError:
          "The person's access could not be checked, so the handoff was postponed.",
      });
      expect(await ligneDeFile(HANDOFF_KIND, `notice:${cle}`)).toBeUndefined();
      panne = false;
      await enTete(HANDOFF_KIND, cle);
      await boucle.sweep();
      expect(remis).toEqual([a.id]);
      expect(signales).toEqual([a.id]);
    });
  });

  describe("les tours de groupe", () => {
    let tours: string[] = [];
    const creerGroupes = (pendantLeTour?: (id: string) => Promise<void>) =>
      createGroupConversations({
        store: createGroupStore(database, () => threadIdentity.mint()),
        queue,
        owner: `${prefixe}-groupes`,
        // Comme `index.ts` : les collègues IA du groupe que la personne peut encore utiliser.
        roster: async (ownerUserId, channelId) => {
          const actor = await actorFor(ownerUserId);
          const conversation = await channelStore.get(actor, channelId);
          if (!conversation || conversation.agentIds.length < 2) return null;
          const bots = [];
          for (const agentId of conversation.agentIds) {
            const profil = await profiles.get(actor, agentId);
            if (profil) bots.push({ id: agentId, name: profil.name });
          }
          return bots;
        },
        runTurn: async (input) => {
          tours.push(input.ownerUserId);
          await pendantLeTour?.(input.ownerUserId);
          return { replyText: "Voici ma part." };
        },
        caps: { maxDepth: 1, maxPerRun: 2 },
        mayAddress: async () => true,
        auditStore,
        createChannel: async (ownerUserId, agentIds) =>
          channelStore.create(await actorFor(ownerUserId), agentIds),
        progressEveryMs: 0,
        ecart,
      });
    const groupes = creerGroupes();

    /** Un groupe de la personne avec deux de ses collègues IA, et son message en file. */
    async function messageDe(qui: Personne) {
      const second = await profiles.create(qui.owner, {
        name: "Rédaction",
        title: "Rédaction",
        roleDescription: "Rédige.",
        visibility: "private",
      });
      collegues.push(second.id);
      const groupe = await groupes.create(qui.id, {
        agentIds: [qui.botId, second.id],
      });
      const id = `${prefixe}-message-${randomUUID()}`;
      await groupes.send(qui.id, groupe.id, { id, text: "Le point ?" });
      await enTete(GROUP_TURN_KIND, id);
      return id;
    }

    const reponsesDesCollegues = (message: string) =>
      database
        .select({
          id: groupMessages.id,
          status: groupMessages.status,
          text: groupMessages.text,
        })
        .from(groupMessages)
        .where(like(groupMessages.id, `${message}:%`));

    for (const { facon, ecarter } of FACONS) {
      const raison =
        facon === "plus de rôle"
          ? "The person this turn runs for has no role on this deployment any more, so no further Bot turn was started."
          : "The access of the person this turn runs for was removed, so no further Bot turn was started.";
      test(`essai à deux comptes, ${facon} : aucun collègue IA ne répond au message de A ; ceux de B répondent`, async () => {
        const a = await personne("a");
        const b = await personne("b");
        const messageA = await messageDe(a);
        const messageB = await messageDe(b);
        await ecarter(a.id);

        tours = [];
        await jusquAuBout(() => groupes.sweep(), GROUP_TURN_KIND, [
          messageA,
          messageB,
        ]);

        expect(tours.filter((id) => id === a.id || id === b.id)).toEqual([
          b.id,
          b.id,
        ]);
        // Rien dans la conversation de A, que ses membres lisent ; la raison est sur la ligne.
        expect(await reponsesDesCollegues(messageA)).toEqual([]);
        expect(await reponsesDesCollegues(messageB)).toHaveLength(2);
        expect(await ligneDeFile(GROUP_TURN_KIND, messageA)).toMatchObject({
          attempts: 1,
          lastError: raison,
        });
      });

      test(`essai à deux comptes, ${facon} pendant le premier tour de groupe : sa réponse reste, le second ne part pas, les deux de B partent`, async () => {
        const a = await personne("a");
        const b = await personne("b");
        const messageA = await messageDe(a);
        const messageB = await messageDe(b);
        const enCours = creerGroupes(async (id) => {
          if (id === a.id) await ecarter(a.id);
        });

        tours = [];
        await jusquAuBout(() => enCours.sweep(), GROUP_TURN_KIND, [
          messageA,
          messageB,
        ]);

        expect(tours.filter((id) => id === a.id)).toHaveLength(1);
        expect(tours.filter((id) => id === b.id)).toHaveLength(2);
        expect(await reponsesDesCollegues(messageA)).toEqual([
          {
            id: `${messageA}:${a.botId}`,
            status: "completed",
            text: "Voici ma part.",
          },
        ]);
        expect(await reponsesDesCollegues(messageB)).toHaveLength(2);
        expect(await ligneDeFile(GROUP_TURN_KIND, messageA)).toMatchObject({
          attempts: 1,
          lastError: raison,
        });
      });
    }

    test("la vérification ne peut pas lire : aucun collègue IA ne répond, et le tour est rendu pour être relu", async () => {
      const a = await personne("a");
      const messageA = await messageDe(a);
      const enPanne = createGroupConversations({
        store: createGroupStore(database, () => threadIdentity.mint()),
        queue,
        owner: `${prefixe}-groupes`,
        roster: async () => {
          throw new Error(
            "La liste n'est pas lue quand la vérification lâche.",
          );
        },
        runTurn: async () => {
          throw new Error("Aucun tour quand la vérification lâche.");
        },
        caps: { maxDepth: 1, maxPerRun: 2 },
        mayAddress: async () => true,
        auditStore,
        ecart: async () => {
          throw new Error("la base ne répond pas");
        },
      });

      await expect(enPanne.sweep()).rejects.toThrow("la base ne répond pas");

      expect(await reponsesDesCollegues(messageA)).toEqual([]);
      expect(await ligneDeFile(GROUP_TURN_KIND, messageA)).toMatchObject({
        attempts: 1,
        finishedAt: null,
        claimedBy: null,
        lastError: "la base ne répond pas",
      });
    });
  });

  describe("les sous-agents et les consultations", () => {
    let tours: string[] = [];
    class Silencieux extends AbstractAgent {
      run() {
        return EMPTY;
      }
    }
    const sousAgents = createSubagents({
      turn: {
        // L'admission note pour qui le tour part.
        admission: async (input) => {
          tours.push(input.ownerUserId);
          return input.signal ?? new AbortController().signal;
        },
        intelligence: {
          getOrCreateThread: async () => undefined,
          getThreadMessages: async () => ({ messages: [] }),
          ɵacquireThreadLock: async () => undefined,
          ɵrenewThreadLock: async () => undefined,
          ɵcleanupThreadLock: async () => undefined,
        } as never,
        runner: {
          run: (request: { agent: AbstractAgent }) =>
            new Observable<BaseEvent>((subscriber) => {
              request.agent.messages = [
                ...request.agent.messages,
                { id: randomUUID(), role: "assistant", content: "Trouvé." },
              ] as Message[];
              subscriber.complete();
            }),
          stop: async () => true,
        } as never,
      },
      buildAgentFor: async () => new Silencieux(),
      withdrawApprovals: async () => undefined,
      ecart,
    });

    /** Le collègue IA de la personne lance un sous-agent, pendant un tour déjà admis. */
    const lance = (qui: Personne) =>
      sousAgents
        .toolForRun({
          actorId: qui.id,
          botId: qui.botId,
          threadId: qui.conversation.threadId,
          initiator: PERSON_INITIATOR,
        })
        .execute({
          task: "Lire les trois derniers comptes rendus.",
          answer: "Les décisions prises.",
        });

    for (const { facon, ecarter } of FACONS)
      test(`essai à deux comptes, ${facon} : le sous-agent de A est refusé, sans tour ; celui de B part`, async () => {
        const a = await personne("a");
        const b = await personne("b");
        await ecarter(a.id);

        tours = [];
        const pourA = await lance(a);
        const pourB = await lance(b);

        expect(tours).toEqual([b.id]);
        expect(pourA).toBe(
          facon === "plus de rôle"
            ? `${REFUSAL_MARKER} No subagent was started: the person you work for has no role on this deployment any more. Stop here.`
            : `${REFUSAL_MARKER} No subagent was started: the access of the person you work for was removed. Stop here.`,
        );
        expect(JSON.parse(String(pourB))).toMatchObject({ answer: "Trouvé." });
      });

    test("la vérification ne peut pas lire : refusé, sans tour", async () => {
      const a = await personne("a");
      const enPanne = createSubagents({
        turn: {
          admission: async () => {
            throw new Error("Aucun tour quand la vérification lâche.");
          },
          intelligence: {} as never,
          runner: {} as never,
        },
        buildAgentFor: async () => new Silencieux(),
        withdrawApprovals: async () => undefined,
        ecart: async () => {
          throw new Error("la base ne répond pas");
        },
      });
      expect(
        await enPanne
          .toolForRun({
            actorId: a.id,
            botId: a.botId,
            threadId: a.conversation.threadId,
            initiator: PERSON_INITIATOR,
          })
          .execute({ task: "Lire.", answer: "Un résumé." }),
      ).toBe(
        `${REFUSAL_MARKER} No subagent was started: the access of the person you work for could not be checked. Stop here.`,
      );
    });
  });
});

describe("l'ordinateur de chaque personne sur une instance à services (#627)", () => {
  const a: AgentActor = { id: financesA, role: "user" };
  const b: AgentActor = { id: rhB, role: "user" };
  const services = directory.declared.length > 0;
  const acces = computerAccessCheck(profiles, services);
  const sieges = deploymentComputerSeats(
    database,
    { isolation: "per-person" },
    services,
  );
  const collegues: string[] = [];

  async function creer(visibility: "private" | "public") {
    const profil = await profiles.create(a, {
      name: `Ordinateur des finances ${suite}`,
      title: "Finances",
      roleDescription: "Classe les pièces des finances.",
      visibility,
      isolated: true,
    });
    collegues.push(profil.id);
    return profil.id;
  }

  afterEach(async () => {
    const ids = collegues.splice(0);
    if (!ids.length) return;
    await database
      .delete(agentProfiles)
      .where(inArray(agentProfiles.agentId, ids));
    await database.delete(agents).where(inArray(agents.id, ids));
  });

  // Le disque et le navigateur sont en mémoire. Chaque tour reçoit le siège choisi
  // en base, avec le profil et l'autorisation de la personne qui parle.
  function ordinateurs() {
    type ProfilDuPoste = { sites: Set<string>; fichiers: Set<string> };
    const profils = new Map<string, ProfilDuPoste>();
    return async (personne: AgentActor, id: string) => {
      if (!canUseComputer(await profiles.get(personne, id), personne, services))
        return null;
      const siege = await sieges.seatFor(id, personne.id);
      const cle = seatText(siege);
      let poste = profils.get(cle);
      if (!poste) {
        poste = { sites: new Set(), fichiers: new Set() };
        profils.set(cle, poste);
      }
      return { cle: siege.key, poste };
    };
  }

  const site = "https://finances.example.test";
  const fichier = "budget-fictif.txt";

  test.each(["privé puis publié", "public"] as const)(
    "%s : le tour de B a son propre navigateur et son propre dossier",
    async (cas) => {
      expect(await directory.servicesOf(a.id)).toEqual(["Finances"]);
      expect(await directory.servicesOf(b.id)).toEqual(["Ressources humaines"]);
      const prive = cas === "privé puis publié";
      const id = await creer(prive ? "private" : "public");
      const tour = ordinateurs();
      const avant = await tour(a, id);
      if (!avant) throw new Error("Le propriétaire doit avoir un ordinateur.");
      expect(avant.cle).toEqual(
        prive ? { kind: "bot", botId: id } : { kind: "person", personId: a.id },
      );
      avant.poste.sites.add(site);
      avant.poste.fichiers.add(fichier);
      if (prive)
        await teamBots.publish(a, id, {
          audience: "team",
          emails: [],
          groups: [],
        });
      const apres = await tour(a, id);
      if (!apres) throw new Error("Le propriétaire doit garder un ordinateur.");
      expect(apres.cle).toEqual({ kind: "person", personId: a.id });
      // Même ce que A ajoute après la publication reste sur son poste.
      apres.poste.sites.add(site);
      apres.poste.fichiers.add(fichier);
      const autre = await tour(b, id);
      expect(autre?.cle).toEqual({ kind: "person", personId: b.id });
      expect(autre?.poste.sites.has(site)).toBe(false);
      expect(autre?.poste.fichiers.has(fichier)).toBe(false);
      expect((await tour(a, id))?.poste).toEqual({
        sites: new Set([site]),
        fichiers: new Set([fichier]),
      });
    },
  );

  test("l'administrateur RH peut arrêter ou réinitialiser le poste privé de A sans ouvrir son écran", async () => {
    const admin: AgentActor = { id: rhB, role: "admin" };
    expect(await directory.servicesOf(admin.id)).toEqual([
      "Ressources humaines",
    ]);
    const id = await creer("private");
    const tour = ordinateurs();
    const proprietaire = await tour(a, id);
    if (!proprietaire)
      throw new Error("Le propriétaire doit avoir un ordinateur.");
    expect(proprietaire.cle).toEqual({ kind: "bot", botId: id });
    proprietaire.poste.sites.add(site);
    proprietaire.poste.fichiers.add(fichier);
    expect(await profiles.get(admin, id)).not.toBeNull();
    expect(await tour(admin, id)).toBeNull();
    expect((await sieges.seatFor(id, admin.id)).key).toEqual({
      kind: "person",
      personId: admin.id,
    });

    const interventions: string[] = [];
    const policy = createPolicyStore({
      mode: "enforce",
      deny: [],
      allow: ["true"],
    });
    const gateway = createComputerGateway({
      auditStore: { insert: async () => {} },
      seats: sieges,
      policy: () => undefined,
      provider: {
        name: "essai",
        isolation: "per-person",
        list: async () => [],
        locate: async () => {
          throw new Error("Aucun écran ne doit être ouvert.");
        },
        status: async () => {
          throw new Error(
            "L'écran doit être refusé avant la lecture de son état.",
          );
        },
        stop: async ({ key }) => {
          interventions.push(`arrêt ${computerKeyText(key)}`);
          return { wasRunning: true };
        },
        reset: async ({ key }) => {
          interventions.push(`réinitialisation ${computerKeyText(key)}`);
          return { cleared: true };
        },
      },
    });
    const routes = createComputerRoutes(
      gateway,
      policy,
      async (ctx, next) => {
        ctx.set("actor", { ...admin, email: `${admin.id}@example.test` });
        await next();
      },
      acces,
    );
    expect((await routes.request(`/${id}/screenshot`)).status).toBe(404);
    const computer = computerKeyText(proprietaire.cle);
    for (const action of ["stop", "reset"]) {
      const rep = await routes.request("/fleet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, computer }),
      });
      expect(rep.status).toBe(200);
    }
    expect(interventions).toEqual([
      `arrêt ${computer}`,
      `réinitialisation ${computer}`,
    ]);
  });
});

describe("#626 : les organisations Grist du service de la personne", () => {
  const origine = "https://grist.example.invalid";
  const finances = {
    service: "Finances",
    org: "org-finances",
    numero: 11,
    variable: "LASUITE_GRIST_CLE_FINANCES",
    document: "BudgetFictif",
    titre: "Exécution du budget",
    ligne: "Engagement fictif des finances",
  };
  const rh = {
    service: "Ressources humaines",
    org: "org-rh",
    numero: 22,
    variable: "LASUITE_GRIST_CLE_RH",
    document: "StageFictif",
    titre: "Accueil des stagiaires",
    ligne: "Stage fictif des ressources humaines",
  };
  const commune = {
    org: "org-commune",
    numero: 33,
    variable: "LASUITE_GRIST_CLE_COMMUNE",
    document: "JardinFictif",
    titre: "Jardin commun",
    ligne: "Parcelle fictive commune",
  };
  const espaces = [finances, rh, commune];
  const cleDe = new Map(espaces.map((espace) => [espace.org, randomUUID()]));
  const anciens = new Map<string, string | undefined>();
  const requetes: { compte: string; chemin: string }[] = [];
  let collegue: string;
  let applicationCreee = false;
  const annuaire = createServiceDirectory(database, names, false);
  const optionsGrist = {
    database,
    auditStore: createAuditStore(database),
    credentials: createCredentialStore(database),
    encryptionKey: KEY,
    brokerProvider: "composio" as const,
    policy: () => ({ mode: "enforce" as const, deny: [], allow: ["true"] }),
    declaredSourceServices: annuaire.declared,
    sourceServicesOf: (personne: string) => annuaire.servicesOf(personne),
  };
  const magasin = createPluginStore({
    ...optionsGrist,
    sourceGroupOfThread: groupScopeForThread(database, annuaire.declared),
  });
  const outils = ["list_documents", "read_records"];
  /**
   * #696 : les écritures arrivées au faux Grist, avec le compte qui les a faites. Un appel ne les
   * remet pas à zéro, contrairement à `requetes` : un essai les compte sur toute une carte.
   */
  const ecritures: { compte: string; chemin: string }[] = [];
  // Le transport de production appelle cette fonction en mémoire. Un mauvais compte obtient un
  // refus du faux et sa requête reste comptée. La trace désigne le compte sans garder de clé.
  const gristFictif: typeof fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const requete = new Request(input, init);
      const url = new URL(requete.url);
      // #696 : une écriture d'enregistrements est la seule autre requête admise.
      const ecriture = requete.method === "POST";
      if (url.origin !== origine || (requete.method !== "GET" && !ecriture))
        throw new Error("Requête inattendue du faux Grist.");
      const compte = espaces.find(
        (espace) =>
          requete.headers.get("authorization") ===
          `Bearer ${cleDe.get(espace.org)}`,
      );
      requetes.push({ compte: compte?.org ?? "inconnu", chemin: url.pathname });
      if (!compte) return new Response(null, { status: 403 });
      const { org, numero, document, titre, ligne } = compte;
      if (ecriture) {
        if (url.pathname !== `/api/docs/${document}/tables/Tableau/records`)
          throw new Error("Écriture inattendue du faux Grist.");
        const { records = [] } = (await requete.json()) as {
          records?: unknown[];
        };
        ecritures.push({ compte: org, chemin: url.pathname });
        return Response.json({
          records: records.map((_, rang) => ({ id: 2 + rang })),
        });
      }
      if (url.pathname === `/api/orgs/${org}/workspaces`)
        return Response.json([
          {
            name: "Dossier de test",
            orgDomain: org,
            docs: [{ id: document, name: titre }],
          },
        ]);
      if (url.pathname === `/api/orgs/${org}`)
        return Response.json({ id: numero, domain: org });
      if (url.pathname === `/api/docs/${document}`)
        return Response.json({
          id: document,
          access: "editors",
          workspace: { id: numero + 100, org: { id: numero } },
        });
      if (url.pathname === `/api/docs/${document}/tables`)
        return Response.json({
          tables: [
            {
              id: "Tableau",
              fields: { tableRef: 1 },
              columns: [
                {
                  id: "Libelle",
                  fields: { colRef: 2, type: "Text", isFormula: false },
                },
              ],
            },
          ],
        });
      if (url.pathname === `/api/docs/${document}/tables/Tableau/records`)
        return Response.json({
          records: [{ id: 1, fields: { Libelle: ligne } }],
        });
      return new Response(null, { status: 404 });
    },
    { preconnect: () => {} },
  );
  // Le remplacement dure le temps d'un appel, y compris si le magasin refuse.
  async function avecGristFictif<T>(operation: () => Promise<T>) {
    const fetchReel = globalThis.fetch;
    try {
      globalThis.fetch = gristFictif;
      requetes.length = 0;
      return await operation();
    } finally {
      globalThis.fetch = fetchReel;
    }
  }
  function appeler(
    personne: string,
    outil: string,
    args: Record<string, unknown> = {},
  ) {
    return avecGristFictif(() =>
      magasin.callTool({
        actorId: personne,
        botId: collegue,
        ref: `grist/${outil}`,
        args,
      }),
    );
  }
  const affecter = (personne: string, services: string[]) =>
    database
      .update(users)
      .set({ groups: ["Lecteurs", ...services] })
      .where(eq(users.id, personne));
  beforeAll(async () => {
    const config: Record<string, string | undefined> = {
      OPENBOT_SERVICES: names.join(","),
      LASUITE_GRIST_URL: origine,
      LASUITE_GRIST_ORG: undefined,
      LASUITE_GRIST_API_KEY: undefined,
      LASUITE_GRIST_SERVICES: JSON.stringify({
        services: [finances, rh].map((espace) => ({
          service: espace.service,
          organisation: espace.org,
          variableCle: espace.variable,
        })),
        commune: { organisation: commune.org, variableCle: commune.variable },
      }),
    };
    for (const espace of espaces)
      config[espace.variable] = cleDe.get(espace.org);
    for (const [nom, valeur] of Object.entries(config)) {
      anciens.set(nom, process.env[nom]);
      if (valeur === undefined) delete process.env[nom];
      else process.env[nom] = valeur;
    }
    const profil = await profiles.create(
      { id: financesA, role: "user" },
      {
        name: `Grist de test ${suite}`,
        title: "Tableaux",
        roleDescription: "Consulte les tableaux.",
        visibility: "public",
      },
    );
    collegue = profil.id;
    await database.insert(mcpServers).values({
      id: "grist",
      title: "Grist",
      vendor: "La Suite numérique",
      url: `${origine}/api`,
      provenance: "first-party",
    });
    applicationCreee = true;
    await database.insert(mcpTools).values(
      outils.map((name) => ({
        serverId: "grist",
        name,
        vendorName: name,
        inputSchema: { type: "object" },
        effect: "read" as const,
      })),
    );
    for (const outil of outils)
      await magasin.grant("mcp", `grist/${outil}`, collegue, financesA);
  });
  afterAll(async () => {
    for (const [nom, valeur] of anciens) {
      if (valeur === undefined) delete process.env[nom];
      else process.env[nom] = valeur;
    }
    if (collegue) await database.delete(agents).where(eq(agents.id, collegue));
    if (applicationCreee)
      await database.delete(mcpServers).where(eq(mcpServers.id, "grist"));
  });
  async function verifierListe(personne: string, attendus: typeof espaces) {
    const liste = await appeler(personne, "list_documents");
    expect(liste.isError).toBe(false);
    expect(
      requetes.map(({ compte, chemin }) => [compte, chemin]).sort(),
    ).toEqual(
      attendus
        .map((espace) => [espace.org, `/api/orgs/${espace.org}/workspaces`])
        .sort(),
    );
    const documentsParOrganisation = liste.text
      .split("Organisation Grist ")
      .slice(1)
      .map((bloc) => {
        const org = bloc.split("\n", 1)[0];
        const ids = Array.from(
          bloc.matchAll(/docId: ([A-Za-z0-9]+)/g),
          ([, id]) => id,
        );
        return [org, ...ids];
      });
    expect(documentsParOrganisation.sort()).toEqual(
      attendus.map((espace) => [espace.org, espace.document]).sort(),
    );
    for (const espace of espaces) {
      expect(liste.text.includes(espace.org)).toBe(attendus.includes(espace));
      expect(liste.text.includes(espace.titre)).toBe(attendus.includes(espace));
    }
  }
  async function verifierLecture(
    personne: string,
    espace: (typeof espaces)[number],
  ) {
    const lecture = await appeler(personne, "read_records", {
      docId: espace.document,
      tableId: "Tableau",
    });
    expect(lecture.isError).toBe(false);
    expect(lecture.text).toContain(espace.ligne);
    expect(requetes.filter((r) => r.chemin.startsWith("/api/docs/"))).toEqual([
      { compte: espace.org, chemin: `/api/docs/${espace.document}` },
      {
        compte: espace.org,
        chemin: `/api/docs/${espace.document}/tables/Tableau/records`,
      },
    ]);
  }
  test("#628 : le même collègue lit le tableau du service du groupe, même si A appartient aux deux", async () => {
    const fils = createThreadIdentity(`groupe-grist-${suite}`);
    const canaux = createChannelStore(
      database,
      profiles,
      fils,
      annuaire.declared,
    );
    const crees: string[] = [];
    const file = createWorkQueue(database);
    const demandes: string[] = [];
    const autre = await profiles.create(
      { id: financesA, role: "user" },
      {
        name: "Secrétariat de test",
        title: "Secrétariat",
        roleDescription: "Relit les comptes rendus.",
        visibility: "public",
      },
    );
    let tableau = finances.document;
    // Le modèle simulé liste les documents, puis lit celui demandé. Il ne fournit aucun service
    // ni aucun fil au connecteur : le tour doit porter à lui seul le service du groupe.
    const groupes = createGroupConversations({
      store: createGroupStore(database, () => fils.mint(), annuaire.declared),
      queue: file,
      owner: `groupe-grist-${suite}`,
      ecart: async () => null,
      auditStore: optionsGrist.auditStore,
      caps: { maxDepth: 1, maxPerRun: 2 },
      mayAddress: async () => false,
      roster: async (owner, id) => {
        const acteur: AgentActor = { id: owner, role: "user" };
        const canal = await canaux.get(acteur, id);
        if (!canal || canal.agentIds.length < 2) return null;
        const accessibles: GroupBot[] = [];
        for (const id of canal.agentIds) {
          const profil = await profiles.get(acteur, id);
          if (profil) accessibles.push(profil);
        }
        return accessibles;
      },
      createChannel: async (owner, agentIds, service) => {
        const canal = await canaux.create(
          { id: owner, role: "user" },
          agentIds,
          undefined,
          service,
        );
        crees.push(canal.id);
        return canal;
      },
      runTurn: async ({ ownerUserId, agentId, threadId }) => {
        // Si le raccord du tour disparaît, le modèle simulé s'arrête avant toute lecture.
        if (!threadId || sourceThreadId() !== threadId)
          throw new Error("Le modèle simulé n'a pas reçu le fil du groupe.");
        const outil = (name: string, args: Record<string, unknown> = {}) =>
          magasin.callTool({
            actorId: ownerUserId,
            botId: agentId,
            ref: `grist/${name}`,
            args,
          });
        const liste = await outil("list_documents");
        try {
          const lecture = await outil("read_records", {
            docId: tableau,
            tableId: "Tableau",
          });
          return { replyText: `${liste.text}\n${lecture.text}` };
        } catch (error) {
          if (
            !(error instanceof Error) ||
            !error.message.includes("Ce document n'est pas dans l'espace Grist")
          )
            throw error;
          return { replyText: `${liste.text}\n${error.message}` };
        }
      },
      progressEveryMs: 0,
    });
    async function demander(canal: string, espace: typeof finances) {
      tableau = espace.document;
      const id = randomUUID();
      demandes.push(id);
      await groupes.send(financesA, canal, {
        id,
        agentId: collegue,
        text: "Lire le tableau demandé.",
      });
      expect(await avecGristFictif(() => groupes.sweep())).toBe(true);
      const historique = await groupes.list(financesA, canal);
      const reponse = historique.messages.find(
        (message) => message.id === `${id}:${collegue}`,
      );
      expect(reponse?.status).toBe("completed");
      return reponse?.text ?? "";
    }
    try {
      await affecter(financesA, [finances.service, rh.service]);
      const agentIds = [collegue, autre.id];
      const groupeFinances = await groupes.create(financesA, {
        agentIds,
        service: finances.service,
      });
      const budget = await demander(groupeFinances.id, finances);
      expect(budget).toContain(finances.ligne);
      expect(budget).toContain(finances.titre);
      expect(budget).not.toContain(rh.titre);
      const email = `${rhB}@example.test`;
      await expect(
        groupes.addMember(financesA, groupeFinances.id, { email }),
      ).rejects.toThrow(
        `${email} ne fait pas partie du service Finances : elle ne peut pas rejoindre ce groupe.`,
      );
      await expect(groupes.list(rhB, groupeFinances.id)).rejects.toBeInstanceOf(
        GroupNotFoundError,
      );

      const groupeRH = await groupes.create(financesA, {
        agentIds,
        service: rh.service,
      });
      await groupes.addMember(financesA, groupeRH.id, { email });
      const accueil = await demander(groupeRH.id, rh);
      expect(accueil).toContain(rh.ligne);
      expect(accueil).toContain(rh.titre);
      expect(accueil).toContain(commune.titre);
      expect(accueil).not.toContain(finances.titre);
      expect(
        requetes
          .filter((r) => r.chemin.endsWith("/records"))
          .map((r) => r.compte),
      ).toEqual([rh.org]);

      const refuse = await demander(groupeRH.id, finances);
      expect(refuse).toContain("Ce document n'est pas dans l'espace Grist");
      expect(refuse).not.toContain(finances.ligne);
      expect(
        requetes.every(
          ({ compte, chemin }) =>
            compte !== finances.org && !chemin.startsWith("/api/docs/"),
        ),
      ).toBe(true);
      const historiqueB = await groupes.list(rhB, groupeRH.id);
      expect(historiqueB.service).toBe(rh.service);
      expect(
        historiqueB.messages.some((message) => message.text === accueil),
      ).toBe(true);
      expect(
        historiqueB.messages.some((message) =>
          message.text.includes(finances.ligne),
        ),
      ).toBe(false);
    } finally {
      await affecter(financesA, [finances.service]);
      if (demandes.length)
        await database
          .delete(workItems)
          .where(inArray(workItems.key, demandes));
      if (crees.length)
        await database.delete(channels).where(inArray(channels.id, crees));
      await database.delete(agents).where(eq(agents.id, autre.id));
    }
  });

  test("chaque service liste son organisation et la commune et lit avec le compte attendu", async () => {
    await verifierListe(financesA, [finances, commune]);
    await verifierLecture(financesA, finances);
    await verifierListe(rhB, [rh, commune]);
    await verifierLecture(rhB, rh);
    await verifierLecture(rhB, commune);
    await expect(
      appeler(rhB, "read_records", {
        docId: finances.document,
        tableId: "Tableau",
      }),
    ).rejects.toThrow("Ce document n'est pas dans l'espace Grist");
    expect(
      requetes.every(
        ({ compte }) => compte === rh.org || compte === commune.org,
      ),
    ).toBe(true);
    expect(requetes.some(({ chemin }) => chemin.startsWith("/api/docs/"))).toBe(
      false,
    );
  });
  test("la double affectation, puis le retrait d'un service, s'appliquent au même collègue public", async () => {
    try {
      await affecter(rhB, names);
      await verifierListe(rhB, [finances, rh, commune]);
      await verifierLecture(rhB, finances);
      await verifierLecture(rhB, rh);
      await affecter(rhB, []);
      await verifierListe(rhB, [commune]);
      await verifierLecture(rhB, commune);
    } finally {
      await affecter(rhB, ["Ressources humaines"]);
    }
  });
  test("une mémoire importée de la liste Grist suit les organisations de A au rappel et dans le contexte", async () => {
    const memoires = createMemoryStore(database);
    const ingestion = createMemoryIngestion({
      store: memoires,
      plugins: magasin,
      canUseBot: async (id, botId) =>
        (await profiles.get({ id, role: "user" }, botId)) !== null,
    });
    const { source } = await avecGristFictif(() =>
      ingestion.createSource(financesA, {
        agentId: collegue,
        toolRef: "grist/list_documents",
        title: "Liste des tableaux fictifs",
        args: {},
      }),
    );
    try {
      const avant = await avecGristFictif(() =>
        ingestion.sync(financesA, source.id),
      );
      expect(avant.imported).toBe(1);
      expect(requetes.map((r) => r.compte).sort()).toEqual(
        [finances.org, commune.org].sort(),
      );
      const souvenir = async () =>
        (await ingestion.recall(financesA, collegue)).find(
          (row) => row.sourceId === source.id,
        );
      expect((await avecGristFictif(souvenir))?.content).toContain(
        finances.titre,
      );
      expect(
        await avecGristFictif(() => ingestion.contextFor(financesA, collegue)),
      ).toContain(finances.titre);
      await affecter(financesA, ["Ressources humaines"]);
      expect(await avecGristFictif(souvenir)).toBeUndefined();
      expect(
        await avecGristFictif(() => ingestion.contextFor(financesA, collegue)),
      ).not.toContain(finances.titre);
      expect(requetes).toEqual([]);

      const apres = await avecGristFictif(() =>
        ingestion.sync(financesA, source.id),
      );
      expect(apres.imported).toBe(1);
      expect(requetes.map((r) => r.compte).sort()).toEqual(
        [rh.org, commune.org].sort(),
      );
      const contenu = (await avecGristFictif(souvenir))?.content;
      expect(contenu).toContain(rh.titre);
      expect(contenu).not.toContain(finances.titre);
      const contexte = await avecGristFictif(() =>
        ingestion.contextFor(financesA, collegue),
      );
      expect(contexte).toContain(rh.titre);
      expect(contexte).not.toContain(finances.titre);
    } finally {
      await affecter(financesA, ["Finances"]);
      await memoires.removeSource(financesA, source.id);
    }
  });
  test("une écriture revalide les organisations à la sortie de la carte, y compris pour un résultat déjà exécuté", async () => {
    const outil = "add_records";
    await database.insert(mcpTools).values({
      serverId: "grist",
      name: outil,
      vendorName: outil,
      inputSchema: {},
      effect: "write",
    });
    await magasin.grant("mcp", `grist/${outil}`, collegue, financesA);
    const derniereLecture = await appeler(financesA, "read_records", {
      docId: finances.document,
      tableId: "Tableau",
    });
    const preuve = derniereLecture.gristOrganizations;
    expect(preuve?.length).toBe(1);
    // #1129 : la personne garde accès à l'organisation commune après mutation.
    // Cet accès ne suffit pas pour rendre un reçu portant aussi sur les finances.
    const deuxOrganisations = await magasin.gristOrganizationsOf(financesA);
    expect(deuxOrganisations).toHaveLength(2);
    try {
      for (const { dejaExecute, retrait, partage } of [
        { dejaExecute: false, retrait: true },
        { dejaExecute: true, retrait: true },
        { dejaExecute: true, retrait: false },
        { dejaExecute: true, retrait: true, partage: true },
        { dejaExecute: true, retrait: false, partage: true },
      ]) {
        await affecter(financesA, [finances.service]);
        let cartes = 0;
        const avecCarte = createPluginStore({
          ...optionsGrist,
          approvalGate: async () => {
            cartes++;
            // Le retrait se produit après le précontrôle, juste avant la reprise.
            if (retrait) await affecter(financesA, [rh.service]);
            requetes.length = 0;
            return {
              ...(dejaExecute
                ? {
                    replay: {
                      text: "Écriture terminée.",
                      isError: false,
                      gristOrganizations: partage ? deuxOrganisations : preuve,
                    },
                  }
                : {}),
              complete: async () => {},
            };
          },
        });
        const args = {
          docId: finances.document,
          tableId: "Tableau",
          columns: ["Libelle"],
          rows: [["Essai"]],
        };
        const reprise = avecGristFictif(() =>
          withApprovalContext(
            inConversation(`mcp__grist__${outil}`, args),
            () =>
              avecCarte.callTool({
                ref: `grist/${outil}`,
                args,
                botId: collegue,
                actorId: financesA,
              }),
          ),
        );
        if (retrait)
          await expect(reprise).rejects.toThrow(
            dejaExecute
              ? "Les organisations Grist de ce résultat ne sont plus autorisées."
              : "Ce document n'est pas dans l'espace Grist",
          );
        else expect((await reprise).text).toBe("Écriture terminée.");
        expect(cartes).toBe(1);
        expect(requetes.map(({ compte, chemin }) => [compte, chemin])).toEqual(
          dejaExecute
            ? []
            : [rh, commune].map((espace) => [
                espace.org,
                `/api/orgs/${espace.org}/workspaces`,
              ]),
        );
      }
    } finally {
      await affecter(financesA, [finances.service]);
    }
  });
  /*
   * #696 (suite de la revue croisée de #693) : la vraie porte des validations, le vrai magasin et
   * les vrais outils du tour (`grantedTools`), sur le faux Grist, qui compte les écritures. La porte
   * est enveloppée pour que A puisse quitter les finances après le précontrôle, juste avant la
   * reprise, comme dans l'essai précédent.
   */
  test("#696 : une écriture que A reprend est dite faite par elle, jamais refusée ni rejouée ; une écriture validée part une fois et n'est rendue qu'à ses organisations", async () => {
    const outil = "add_records";
    const ref = `grist/${outil}`;
    await database
      .insert(mcpTools)
      .values({
        serverId: "grist",
        name: outil,
        vendorName: outil,
        inputSchema: {},
        effect: "write",
      })
      .onConflictDoNothing();
    await magasin.grant("mcp", ref, collegue, financesA);
    const args = {
      docId: finances.document,
      tableId: "Tableau",
      columns: ["Libelle"],
      rows: [["Essai"]],
    };
    const chemin = `/api/docs/${finances.document}/tables/Tableau/records`;
    /** Entre la porte et la reprise : le changement de service que la carte a pu voir passer. */
    let apresLaPorte: (() => Promise<unknown>) | undefined;
    const validationsGrist = createApprovalService(
      createApprovalStore(database, { servicesEnabled: true }),
      undefined,
      undefined,
      { gristOrganizationsOf: magasin.gristOrganizationsOf },
    );
    const avecCartes = createPluginStore({
      ...optionsGrist,
      approvalGate: async (candidat) => {
        const permis = await validationsGrist.gate(candidat);
        await apresLaPorte?.();
        return permis;
      },
    });
    /** Un tour de la conversation : l'outil tel que le collègue IA l'appelle, et ce qu'il en lit. */
    async function tour(
      continuation: ApprovalContinuation,
      quitteLesFinances = false,
    ) {
      const ajout = (
        await grantedTools({
          store: avecCartes,
          botId: collegue,
          actorId: financesA,
        })
      ).find((candidat) => candidat.ref === ref);
      if (!ajout) throw new Error(`${ref} n'est pas dans les outils du tour`);
      if (quitteLesFinances)
        apresLaPorte = () => affecter(financesA, [rh.service]);
      try {
        return await avecGristFictif(() =>
          withApprovalContext(continuation, () =>
            ajout.execute(continuation.args),
          ),
        );
      } finally {
        apresLaPorte = undefined;
        await affecter(financesA, [finances.service]);
      }
    }
    const demandes: string[] = [];
    /** La carte de l'écriture : le tour s'arrête sur elle, rien n'est écrit. */
    async function carte(continuation: ApprovalContinuation) {
      const arret = await tour(continuation).then(
        () => null,
        (error: unknown) => error,
      );
      if (!(arret instanceof HeadlessToolSuspension))
        throw new Error("l'écriture ne s'est pas arrêtée sur sa carte");
      const [demande] = (await approvals.list(financesA)).filter(
        (row) => row.action.toolCallId === continuation.toolCallId,
      );
      if (!demande) throw new Error("l'écriture n'a pas été soumise à A");
      demandes.push(demande.id);
      return { demande, attente: arret.waiting };
    }
    const lignesDeA = () =>
      database
        .select({
          id: auditEvents.id,
          eventType: auditEvents.eventType,
          payload: auditEvents.payload,
        })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.targetId, ref),
            sql`${auditEvents.payload} ->> 'actor' = ${financesA}`,
          ),
        );
    const avant = new Set((await lignesDeA()).map((row) => row.id));
    /** Ce que le registre a écrit de ces appels depuis le début de l'essai. */
    const registre = async () =>
      (await lignesDeA())
        .filter((row) => !avant.has(row.id))
        .map((row) =>
          `${row.eventType} ${(row.payload as { refusal?: string }).refusal ?? ""}`.trim(),
        )
        .sort();
    ecritures.length = 0;
    const regle = await validationsGrist.createRule(financesA, {
      botId: collegue,
      toolRef: ref,
      effect: "write",
      scope: "*",
      behaviour: "hand_off",
    });
    let regleEnPlace = true;
    try {
      // 1. A reprend l'écriture et la fait elle-même : en restant aux finances, puis en les quittant.
      for (const quitteLesFinances of [false, true]) {
        const continuation = inConversation(`mcp__grist__${outil}`, args);
        const { demande, attente } = await carte(continuation);
        expect(attente.handoff).toBe(true);
        expect(demande.action.policy?.behaviour).toBe("hand_off");
        await validationsGrist.decide(financesA, demande.id, "handled");
        // Au premier retour de la carte : la conversation lit la phrase de la reprise, sans enveloppe.
        expect(await tour(continuation, quitteLesFinances)).toBe(
          HANDLED_BY_PERSON,
        );
        // La reprise de la carte donne la même phrase à la conversation, sans rien exécuter.
        const suites: unknown[] = [];
        await validationsGrist.resume(financesA, demande.id, {
          validate: async () => {
            throw new Error("une reprise par la personne n'est pas revalidée");
          },
          execute: async () => {
            throw new Error("une reprise par la personne n'est pas exécutée");
          },
          continue: async ({ result }) => {
            suites.push(result);
          },
        });
        expect(suites).toEqual([{ content: HANDLED_BY_PERSON }]);
        // À la relecture de la carte, une fois sa reprise enregistrée.
        expect(await tour(continuation, quitteLesFinances)).toBe(
          HANDLED_BY_PERSON,
        );
        // Le registre garde la décision de A : « Fait par l'agent ».
        const decisions = await database
          .select({ payload: auditEvents.payload })
          .from(auditEvents)
          .where(
            and(
              eq(auditEvents.eventType, "approval.person_decided"),
              eq(auditEvents.targetId, demande.id),
            ),
          );
        expect(
          decisions.map(
            (row) => (row.payload as { decision?: string }).decision,
          ),
        ).toEqual(["handled"]);
      }
      // Rien n'est parti vers Grist, et le registre n'écrit ni refus de service ni écriture.
      expect(ecritures).toEqual([]);
      expect(await registre()).toEqual([]);

      // 2. Une écriture validée : elle part une fois, et n'est rendue qu'aux organisations de A.
      await validationsGrist.revoke(financesA, regle.id);
      regleEnPlace = false;
      const continuation = inConversation(`mcp__grist__${outil}`, args);
      const { demande, attente } = await carte(continuation);
      expect(attente.handoff).toBeUndefined();
      expect(ecritures).toEqual([]);
      await validationsGrist.decide(financesA, demande.id, "allow_once");
      const resultat = await tour(continuation);
      expect(resultat).toContain(
        `Added 1 record to table Tableau of document ${finances.document}: id 2.`,
      );
      expect(ecritures).toEqual([{ compte: finances.org, chemin }]);
      // Relue avec l'organisation toujours ouverte à A : rendue telle quelle, sans être refaite.
      expect(await tour(continuation)).toBe(resultat);
      // Relue après le départ de A des finances : refusée, toujours sans être refaite.
      const refus = await tour(continuation, true);
      expect(refus).toStartWith(REFUSAL_MARKER);
      expect(refus).toContain(
        "Les organisations Grist de ce résultat ne sont plus autorisées.",
      );
      expect(refus).not.toContain("Added 1 record");
      expect(ecritures).toEqual([{ compte: finances.org, chemin }]);
      expect(await registre()).toEqual([
        "mcp.call_rejected other_service",
        "mcp.call_succeeded",
      ]);
    } finally {
      if (regleEnPlace) await validationsGrist.revoke(financesA, regle.id);
      await database
        .delete(workItems)
        .where(
          and(
            eq(workItems.kind, "approval.resume"),
            inArray(workItems.key, demandes.length ? demandes : [""]),
          ),
        );
      await affecter(financesA, [finances.service]);
    }
  });
  /*
   * #696 (revue de la PR) : seule la phrase de la reprise dit une action faite par la personne. Un
   * autre rejeu en chaîne, comme le texte d'une écriture validée puis exécutée par la reprise de sa
   * carte, reste un résultat de l'application : il n'a pas d'organisations, et il est refusé pour son
   * service, même quand l'organisation de l'écriture reste ouverte à A.
   */
  test("#696 : un rejeu en chaîne autre que la phrase de la reprise n'est pas dit fait par la personne", async () => {
    const outil = "add_records";
    const ref = `grist/${outil}`;
    await database
      .insert(mcpTools)
      .values({
        serverId: "grist",
        name: outil,
        vendorName: outil,
        inputSchema: {},
        effect: "write",
      })
      .onConflictDoNothing();
    await magasin.grant("mcp", ref, collegue, financesA);
    const lignesDeA = () =>
      database
        .select({
          id: auditEvents.id,
          eventType: auditEvents.eventType,
          payload: auditEvents.payload,
        })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.targetId, ref),
            sql`${auditEvents.payload} ->> 'actor' = ${financesA}`,
          ),
        );
    const avant = new Set((await lignesDeA()).map((row) => row.id));
    await affecter(financesA, [finances.service]);
    ecritures.length = 0;
    let cartes = 0;
    const avecCarte = createPluginStore({
      ...optionsGrist,
      approvalGate: async () => {
        cartes++;
        requetes.length = 0;
        return { replay: "Écriture terminée.", complete: async () => {} };
      },
    });
    const args = {
      docId: finances.document,
      tableId: "Tableau",
      columns: ["Libelle"],
      rows: [["Essai"]],
    };
    const relecture = avecGristFictif(() =>
      withApprovalContext(inConversation(`mcp__grist__${outil}`, args), () =>
        avecCarte.callTool({
          ref,
          args,
          botId: collegue,
          actorId: financesA,
        }),
      ),
    );
    await expect(relecture).rejects.toThrow(
      "Les organisations Grist de ce résultat ne sont plus autorisées.",
    );
    expect(cartes).toBe(1);
    expect(requetes).toEqual([]);
    expect(ecritures).toEqual([]);
    const nouvelles = (await lignesDeA()).filter((row) => !avant.has(row.id));
    expect(
      nouvelles.map(
        (row) =>
          `${row.eventType} ${(row.payload as { refusal?: string }).refusal ?? ""}`,
      ),
    ).toEqual(["mcp.call_rejected other_service"]);
  });
});

/*
 * #629 : la mémoire et le changement de service (spec 17, « Ce qu'on ajoute », 7). Les modules
 * propres à cet essai sont chargés ici, avec lui.
 */
const { PersonalMemoryMiddleware, memoryTools } = await import(
  "../src/memory/tools"
);
const { createMemoryRuntime } = await import("../src/memory/runtime");
const { createMemoryRoutes } = await import("../src/memory/routes");
const { withSourceThread } = await import("../src/agents/source-thread");
const { EventType } = await import("@ag-ui/client");
const { lastValueFrom, of, toArray } = await import("rxjs");
type EntreeDuModele = import("@ag-ui/client").RunAgentInput;

describe("#629 : un fait observé n'est rendu que tant que la personne est de ses services", () => {
  const origine = "https://grist.example.invalid";
  const MONTANT = "48 250 euros";
  /** Un fait que A dicte elle-même : il est à elle, quel que soit son service. */
  const DICTE = `Je relis les notes de service le lundi ${suite}.`;
  const finances = {
    service: "Finances",
    org: "org-memoire-finances",
    numero: 41,
    variable: "LASUITE_GRIST_CLE_MEMOIRE_FINANCES",
    document: "CreditsFictifs",
    ligne: `Crédits de paiement fictifs : ${MONTANT}`,
  };
  const rh = {
    service: "Ressources humaines",
    org: "org-memoire-rh",
    numero: 42,
    variable: "LASUITE_GRIST_CLE_MEMOIRE_RH",
    document: "EffectifsFictifs",
    ligne: "Effectif fictif du service",
  };
  const espaces = [finances, rh];
  const cleDe = new Map(espaces.map((espace) => [espace.org, randomUUID()]));
  const anciens = new Map<string, string | undefined>();
  const lectures: { compte: string; chemin: string }[] = [];
  const annuaire = createServiceDirectory(database, names, false);
  /** Le magasin des applications, avec les services déclarés et relus à chaque appel. */
  const magasin = createPluginStore({
    database,
    auditStore: createAuditStore(database),
    credentials: createCredentialStore(database),
    encryptionKey: KEY,
    brokerProvider: "composio",
    policy: () => ({ mode: "enforce" as const, deny: [], allow: ["true"] }),
    declaredSourceServices: annuaire.declared,
    sourceServicesOf: (personne: string) => annuaire.servicesOf(personne),
    sourceGroupOfThread: groupScopeForThread(database, annuaire.declared),
  });
  // La mémoire branchée comme dans `index.ts` : le magasin de la mémoire lit les services du tour.
  const memoires = createMemoryStore(database, {
    servicesOfTurn: magasin.servicesOfTurn,
  });
  const ingestion = createMemoryIngestion({
    store: memoires,
    plugins: magasin,
    canUseBot: async (id, botId) =>
      (await profiles.get({ id, role: "user" }, botId)) !== null,
  });
  const charger = createMemoryRuntime({
    edition: "team",
    defaults: { botTurn: () => {} },
    ingestion,
  }).loadForActor;
  /** L'écran de la mémoire, par la vraie route, pour la personne connectée. */
  let connectee = financesA;
  const ecran = createMemoryRoutes(
    memoires,
    ingestion,
    async (context, next) => {
      context.set("actor", {
        id: connectee,
        email: `${connectee}@example.test`,
        role: "user",
      });
      await next();
    },
  );
  type Souvenir = { id: string; content: string; withheld: string | null };
  async function listeDe(personne: string): Promise<Souvenir[]> {
    connectee = personne;
    const reponse = await ecran.request("http://openbot.test/");
    expect(reponse.status).toBe(200);
    return ((await reponse.json()) as { memories: Souvenir[] }).memories;
  }

  // Le transport de Grist appelle cette fonction ; la trace désigne le compte sans garder de clé.
  const gristFictif: typeof fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const requete = new Request(input, init);
      const url = new URL(requete.url);
      if (url.origin !== origine || requete.method !== "GET")
        throw new Error("Requête inattendue du faux Grist.");
      const espace = espaces.find(
        (candidat) =>
          requete.headers.get("authorization") ===
          `Bearer ${cleDe.get(candidat.org)}`,
      );
      lectures.push({ compte: espace?.org ?? "inconnu", chemin: url.pathname });
      if (!espace) return new Response(null, { status: 403 });
      if (url.pathname === `/api/orgs/${espace.org}/workspaces`)
        return Response.json([
          {
            name: "Dossier de test",
            orgDomain: espace.org,
            docs: [{ id: espace.document, name: espace.document }],
          },
        ]);
      if (url.pathname === `/api/orgs/${espace.org}`)
        return Response.json({ id: espace.numero, domain: espace.org });
      if (url.pathname === `/api/docs/${espace.document}`)
        return Response.json({
          id: espace.document,
          workspace: { org: { id: espace.numero } },
        });
      if (
        url.pathname === `/api/docs/${espace.document}/tables/Tableau/records`
      )
        return Response.json({
          records: [{ id: 1, fields: { Libelle: espace.ligne } }],
        });
      return new Response(null, { status: 404 });
    },
    { preconnect: () => {} },
  );
  async function avecGristFictif<T>(operation: () => Promise<T>) {
    const fetchReel = globalThis.fetch;
    try {
      globalThis.fetch = gristFictif;
      lectures.length = 0;
      return await operation();
    } finally {
      globalThis.fetch = fetchReel;
    }
  }
  const affecter = (personne: string, services: string[]) =>
    database
      .update(users)
      .set({ groups: ["Lecteurs", ...services] })
      .where(eq(users.id, personne));

  let collegue = "";
  let conversation = "";
  const routine = `memoire-routine-${suite}`;

  /** Le modèle simulé : il note ce qu'il reçoit, et ne répond rien. */
  class Modele extends AbstractAgent {
    readonly recu: EntreeDuModele[] = [];
    run(input: EntreeDuModele) {
      this.recu.push(input);
      return of(
        {
          type: EventType.RUN_STARTED,
          runId: input.runId,
          threadId: input.threadId,
        },
        {
          type: EventType.RUN_FINISHED,
          runId: input.runId,
          threadId: input.threadId,
        },
      );
    }
  }

  /**
   * Ce que reçoit le modèle au début d'un tour de cette personne avec le collègue IA : la mémoire
   * passe par le même intergiciel que dans le résolveur d'agents, chargée par `loadForActor`.
   */
  async function promptDe(personne: string, fil = `memoire-${randomUUID()}`) {
    if (!charger) throw new Error("La mémoire n'est pas chargée dans un tour.");
    const load = charger(personne);
    return withSourceThread(fil, async () => {
      const modele = new Modele({ agentId: collegue });
      await lastValueFrom(
        new PersonalMemoryMiddleware(collegue, load)
          .run(
            {
              runId: randomUUID(),
              threadId: fil,
              messages: [
                {
                  id: "question",
                  role: "user",
                  content: "Où en est le budget ?",
                },
              ],
              context: [],
              tools: [],
              state: {},
              forwardedProps: {},
            },
            modele,
          )
          .pipe(toArray()),
      );
      const [entree] = modele.recu;
      if (!entree) throw new Error("Le modèle simulé n'a rien reçu.");
      return JSON.stringify({
        messages: entree.messages,
        context: entree.context,
      });
    });
  }

  /** Les outils de mémoire d'un tour de cette personne avec le collègue IA. */
  function outilsDe(personne: string) {
    const outils = memoryTools({
      store: memoires,
      ingestion,
      ownerUserId: personne,
      agentId: collegue,
    });
    const outil = (nom: string) => {
      const trouve = outils.find((candidat) => candidat.name === nom);
      if (!trouve) throw new Error(`${nom} n'est pas un outil de mémoire`);
      return trouve;
    };
    return {
      retenir: (content: string) =>
        outil("save_observed_memory").execute({ content, sourceApp: "Grist" }),
      dicter: (content: string) =>
        outil("remember_personal_fact").execute({ content }),
      rappeler: (search?: string) =>
        outil("recall_personal_memory").execute(search ? { search } : {}),
    };
  }

  /** La tâche programmée de A, tournée par le vrai exécutant : son tour reçoit le même prompt. */
  const passages = createRoutineStore(database);
  const promptsDesPassages: string[] = [];
  const executant = createRoutineRunner({
    routineStore: passages,
    channelStore: createChannelStore(
      database,
      profiles,
      createThreadIdentity(`memoire-${suite}`),
    ),
    auditStore: createAuditStore(database),
    ecart: async () => null,
    runTurn: async ({ ownerUserId, agentId, threadId }) => {
      if (agentId !== collegue)
        throw new Error("Un autre collègue IA a tourné.");
      promptsDesPassages.push(await promptDe(ownerUserId, threadId));
      return { replyText: "Le point du budget est fait." };
    },
  });
  async function passageDeA() {
    const { runId } = await passages.insertRun(routine);
    promptsDesPassages.length = 0;
    await executant.run(runId);
    const [passage] = await database
      .select({ status: routineRuns.status })
      .from(routineRuns)
      .where(eq(routineRuns.id, runId));
    expect(passage?.status).toBe("succeeded");
    expect(promptsDesPassages).toHaveLength(1);
    return promptsDesPassages[0] ?? "";
  }

  beforeAll(async () => {
    const config: Record<string, string | undefined> = {
      OPENBOT_SERVICES: names.join(","),
      LASUITE_GRIST_URL: origine,
      LASUITE_GRIST_ORG: undefined,
      LASUITE_GRIST_API_KEY: undefined,
      LASUITE_GRIST_SERVICES: JSON.stringify({
        services: espaces.map((espace) => ({
          service: espace.service,
          organisation: espace.org,
          variableCle: espace.variable,
        })),
      }),
    };
    for (const espace of espaces)
      config[espace.variable] = cleDe.get(espace.org);
    for (const [nom, valeur] of Object.entries(config)) {
      anciens.set(nom, process.env[nom]);
      if (valeur === undefined) delete process.env[nom];
      else process.env[nom] = valeur;
    }
    // Un collègue IA public, que A et B utilisent tous deux.
    const profil = await profiles.create(
      { id: financesA, role: "user" },
      {
        name: `Suivi budgétaire ${suite}`,
        title: "Budget",
        roleDescription: "Suit les crédits.",
        visibility: "public",
      },
    );
    collegue = profil.id;
    await database.insert(mcpServers).values({
      id: "grist",
      title: "Grist",
      vendor: "La Suite numérique",
      url: `${origine}/api`,
      provenance: "first-party",
    });
    await database.insert(mcpTools).values({
      serverId: "grist",
      name: "read_records",
      vendorName: "read_records",
      inputSchema: { type: "object" },
      effect: "read",
    });
    await magasin.grant("mcp", "grist/read_records", collegue, financesA);
    const canal = await createChannelStore(
      database,
      profiles,
      createThreadIdentity(`memoire-${suite}`),
    ).direct({ id: financesA, role: "user" }, collegue);
    conversation = canal.id;
    await database.insert(routines).values({
      id: routine,
      ownerUserId: financesA,
      agentId: collegue,
      channelId: conversation,
      instruction: "Faire le point du budget.",
      cron: "0 8 * * *",
      nextRunAt: new Date(Date.now() + 86_400_000),
    });
  });

  afterAll(async () => {
    for (const [nom, valeur] of anciens) {
      if (valeur === undefined) delete process.env[nom];
      else process.env[nom] = valeur;
    }
    await affecter(financesA, [finances.service]);
    await affecter(rhB, [rh.service]);
    // Le collègue IA emporte ses faits observés et la tâche programmée.
    if (collegue) await database.delete(agents).where(eq(agents.id, collegue));
    if (conversation)
      await database.delete(channels).where(eq(channels.id, conversation));
    await database.delete(mcpServers).where(eq(mcpServers.id, "grist"));
  });

  test("essai à deux comptes : le montant lu dans Grist des finances, retenu pour A, ne va jamais à B et quitte le prompt de A quand elle change de service", async () => {
    // Un tour de A : le collègue IA lit le tableau des finances, puis retient le montant lu.
    const retenu = await withSourceThread(
      `memoire-${randomUUID()}`,
      async () => {
        const lecture = await avecGristFictif(() =>
          magasin.callTool({
            actorId: financesA,
            botId: collegue,
            ref: "grist/read_records",
            args: { docId: finances.document, tableId: "Tableau" },
          }),
        );
        expect(lecture.text).toContain(MONTANT);
        expect(new Set(lectures.map((lecture) => lecture.compte))).toEqual(
          new Set([finances.org]),
        );
        const outils = outilsDe(financesA);
        await outils.dicter(DICTE);
        return JSON.parse(
          await outils.retenir(
            `Crédits de paiement des finances : ${MONTANT}.`,
          ),
        ) as { id: string; duplicate: boolean };
      },
    );
    expect(retenu.duplicate).toBe(false);

    // A, des finances : le fait est dans son prompt, son rappel et le tour de sa tâche programmée.
    expect(await promptDe(financesA)).toContain(MONTANT);
    expect(await outilsDe(financesA).rappeler("48 250")).toContain(MONTANT);
    expect(await passageDeA()).toContain(MONTANT);

    // B, des ressources humaines, avec le même collègue IA : ni prompt, ni rappel, ni liste.
    async function rienPourB() {
      expect(await promptDe(rhB)).not.toContain(MONTANT);
      expect(await outilsDe(rhB).rappeler()).not.toContain(MONTANT);
      expect(await outilsDe(rhB).rappeler("48 250")).not.toContain(MONTANT);
      expect(JSON.stringify(await listeDe(rhB))).not.toContain(MONTANT);
    }
    await rienPourB();
    // B rejoint aussi les finances : la mémoire de A reste à A.
    await affecter(rhB, [finances.service, rh.service]);
    await rienPourB();
    await affecter(rhB, [rh.service]);

    // A passe aux ressources humaines : le fait quitte son prompt, son rappel et sa tâche.
    await affecter(financesA, [rh.service]);
    const apres = await promptDe(financesA);
    expect(apres).not.toContain(MONTANT);
    expect(apres).toContain(DICTE);
    expect(await outilsDe(financesA).rappeler("48 250")).not.toContain(MONTANT);
    expect(await passageDeA()).not.toContain(MONTANT);
    await rienPourB();

    // L'écran de A le montre encore, marqué ; le fait dicté n'a pas de marque.
    const liste = await listeDe(financesA);
    expect(liste.find((souvenir) => souvenir.id === retenu.id)).toMatchObject({
      content: `Crédits de paiement des finances : ${MONTANT}.`,
      withheld: "left_service",
    });
    expect(
      liste.find((souvenir) => souvenir.content === DICTE)?.withheld,
    ).toBeNull();

    // Tant que : A revient aux finances, le fait revient.
    await affecter(financesA, [finances.service]);
    expect(await promptDe(financesA)).toContain(MONTANT);

    // A repart, et l'oublie depuis son écran : il ne revient plus, même aux finances.
    await affecter(financesA, [rh.service]);
    connectee = financesA;
    const oubli = await ecran.request(`http://openbot.test/${retenu.id}`, {
      method: "DELETE",
    });
    expect(oubli.status).toBe(204);
    expect(JSON.stringify(await listeDe(financesA))).not.toContain(MONTANT);
    await affecter(financesA, [finances.service]);
    expect(await promptDe(financesA)).not.toContain(MONTANT);
    expect(await passageDeA()).toContain(DICTE);
  });
});

/**
 * Escouade (#631) : le registre et l'administrateur, sur une instance à services.
 *
 * L'administrateur garde la configuration et le registre, mais ne lit plus ce qu'une personne confie
 * à ses propres collègues IA, ni les consignes de ses compétences, et une fonction de données d'un
 * composant ne compte que les collègues IA que la personne qui l'appelle peut joindre (spec 17,
 * question 12). Chemins réels : le bureau des relais, sa file, le registre et son lecteur, la route
 * `GET /api/admin/audit-events` (JSON et CSV), la route des applications, la route des composants,
 * branchées comme dans `app.ts` sur une configuration qui déclare les deux services.
 *
 * Les modules propres à ce bloc sont chargés dans son `beforeAll`, pour ne rien changer à l'en-tête
 * du fichier, que d'autres blocs complètent. Le registre est en ajout seul : ses lignes restent, et
 * chaque lecture est restreinte aux collègues IA de ce bloc.
 */
describe("#631 : le registre et l'administrateur, sur une instance à services", () => {
  let relais: typeof import("../src/agents/handoff");
  let registre: typeof import("../src/audit");
  let tables: typeof import("../src/db/schema");
  let composants: typeof import("../src/components/store");
  let joignables: typeof import("../src/components/joignables");
  let applications: typeof import("../src/plugins/routes");
  type AuditEvent = import("../src/audit").AuditEvent;
  type AuditEventInput = import("../src/audit").AuditEventInput;

  const tag = `631-${suite}`;
  /** Ce que A confie à ses collègues IA, et ce qu'une ligne écrite avant gardait. */
  const MONTANT = `${tag}-montant 48 213,57 euros`;
  const MONTANT_ANCIEN = `${tag}-ancien 12 904,10 euros`;
  /** Ce que la compétence de B nomme : un dossier des ressources humaines. */
  const DOSSIER = `${tag}-dossier disciplinaire de M. Exemple`;
  const MOTIF_FINANCES = `${tag}-motif budget réservé`;
  const MOTIF_ACCUEIL = `${tag}-motif accueil`;
  const MOTIF_B = `${tag}-motif de B`;
  const SKILL = `rh-${suite}`;
  /** Une compétence de l'instance, qu'aucune personne n'a écrite. */
  const COMMUNE = `commune-${suite}`;
  const COMPOSANT = `cloison-631-${suite}`;
  /** Un administrateur du service « Finances ». */
  const adminFinances = `cloison-admin-finances-${suite}`;
  const config = () =>
    loadServerConfig(testEnvironment({ OPENBOT_SERVICES: names.join(",") }));
  const A: AgentActor = { id: financesA, role: "user" };
  const B: AgentActor = { id: rhB, role: "user" };

  /** Deux collègues IA privés de A ; un troisième, privé et publié au seul service « Finances ». */
  let assistant = "";
  let analyste = "";
  let publie = "";
  /** Un collègue IA public de A, que B peut joindre. */
  let accueil = "";
  /** Le collègue IA privé de B. */
  let deB = "";
  const fils: string[] = [];

  async function collegue(
    owner: AgentActor,
    name: string,
    visibility: "private" | "public",
  ) {
    const profile = await profiles.create(owner, {
      name: `${name} ${suite}`,
      title: name,
      roleDescription: `${name}, pour l'essai.`,
      visibility,
    });
    return profile.id;
  }

  /** La session d'une personne, et son rôle, pour `createApp`. */
  function auth(id: string, groups: string[]) {
    return {
      handler: () => new Response(null, { status: 204 }),
      api: {
        getSession: async () => ({
          user: { id, name: id, email: `${id}@example.test`, groups },
        }),
      },
    } as never;
  }

  /** Le registre lu par l'administrateur, par la vraie route, en JSON puis en CSV. */
  async function lu(services: boolean) {
    const app = createApp(
      services ? config() : loadConfig(testEnvironment()),
      auth(adminFinances, ["Lecteurs", "Finances"]),
      { rolesForUser: async () => ["admin"] },
      registre.createAuditReader(database, { servicesEnabled: services }),
    );
    const bots = [assistant, accueil].join(",");
    const json = await app.request(
      `http://openbot.test/api/admin/audit-events?bot=${bots}&limit=100`,
    );
    expect(json.status).toBe(200);
    const csv = await app.request(
      `http://openbot.test/api/admin/audit-events?format=csv&bot=${bots}`,
    );
    expect(csv.status).toBe(200);
    return {
      events: ((await json.json()) as { events: AuditEvent[] }).events,
      csv: await csv.text(),
    };
  }

  beforeAll(async () => {
    relais = await import("../src/agents/handoff");
    registre = await import("../src/audit");
    tables = await import("../src/db/schema");
    composants = await import("../src/components/store");
    joignables = await import("../src/components/joignables");
    applications = await import("../src/plugins/routes");

    await database.insert(users).values({
      id: adminFinances,
      groups: ["Lecteurs", "Finances"],
      email: `${adminFinances}@example.test`,
      name: adminFinances,
      emailVerified: true,
    });
    assistant = await collegue(A, "Assistant", "private");
    analyste = await collegue(A, "Analyste", "private");
    publie = await collegue(A, "Trésorerie", "private");
    accueil = await collegue(A, "Accueil", "public");
    deB = await collegue(B, "Recrutement", "private");
    await teamBots.publish(A, publie, {
      audience: "people",
      emails: [],
      groups: ["Finances"],
    });
  });

  afterAll(async () => {
    const mine = [assistant, analyste, publie, accueil, deB].filter(Boolean);
    if (fils.length)
      await database
        .delete(workItems)
        .where(
          and(
            eq(workItems.kind, relais.HANDOFF_KIND),
            inArray(sql<string>`${workItems.payload} ->> 'threadId'`, fils),
          ),
        );
    if (tables) {
      await database
        .delete(tables.skills)
        .where(inArray(tables.skills.slug, [SKILL, COMMUNE]));
      await database
        .delete(tables.components)
        .where(eq(tables.components.name, COMPOSANT));
    }
    if (mine.length) {
      await database
        .delete(teamBotPublications)
        .where(inArray(teamBotPublications.agentId, mine));
      await database
        .delete(pluginGrants)
        .where(inArray(pluginGrants.agentId, mine));
      await database
        .delete(agentProfiles)
        .where(inArray(agentProfiles.agentId, mine));
      await database.delete(agents).where(inArray(agents.id, mine));
    }
    await database.delete(users).where(eq(users.id, adminFinances));
  });

  test("un relais entre collègues IA de A, privé ou depuis un collègue IA public, n'entre au registre que par sa longueur", async () => {
    const desk = relais.createHandoffDesk({
      queue: createWorkQueue(database),
      profiles,
      mayAddress: async () => true,
      actorFor: async (id) => ({ id, role: "user" }),
      auditStore: createAuditStore(database),
      caps: { maxDepth: 2, maxPerRun: 3 },
      servicesEnabled: true,
    });
    const envoyer = async (from: string, to: string) => {
      const threadId = `cloison-631-${randomUUID()}`;
      fils.push(threadId);
      const run = {
        botId: from,
        actorId: financesA,
        runId: randomUUID(),
        threadId,
        depth: 0,
      };
      // Escouade (#586) : la porte n'en garde pas non plus la raison du relecteur.
      expect(await desk.memePersonne?.(run, to)).toBe(false);
      return desk.send({
        from: run,
        target: to,
        envelope: { task: `Vérifie la subvention de ${MONTANT}.` },
      });
    };

    // Un collègue IA privé de A relaie à un autre collègue IA privé de A.
    expect((await envoyer(assistant, analyste)).ok).toBe(true);
    // A parle à un collègue IA public, qui relaie au collègue IA privé et publié de A.
    expect((await envoyer(accueil, publie)).ok).toBe(true);

    // En base : la longueur, jamais la tâche.
    const ecrites = await database
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, "agent.handoff_offered"),
          inArray(sql<string>`${auditEvents.payload} ->> 'bot'`, [
            assistant,
            accueil,
          ]),
        ),
      );
    expect(
      ecrites.map((row) => (row.payload as { to?: string }).to).sort(),
    ).toEqual([analyste, publie].sort());
    for (const row of ecrites) {
      expect(row.payload).toHaveProperty("characters");
      expect(row.payload).not.toHaveProperty("task");
    }
    expect(JSON.stringify(ecrites)).not.toContain(MONTANT);

    // Ni l'API du registre ni son export CSV ne rendent le montant.
    const { events, csv } = await lu(true);
    expect(
      events.filter((event) => event.eventType === "agent.handoff_offered"),
    ).toHaveLength(2);
    expect(JSON.stringify(events)).not.toContain(MONTANT);
    expect(csv).toContain(analyste);
    expect(csv).not.toContain(MONTANT);
  });

  test("une ligne de ce cas écrite avant, avec son texte, n'est rendue ni par l'API ni par l'export CSV ; en base, elle reste", async () => {
    const store = createAuditStore(database);
    const raison = `La personne demande de vérifier ${MONTANT_ANCIEN}.`;
    const anciennes = [
      // Le bureau des relais, entre deux collègues IA privés de A : la règle de #560 gardait la tâche.
      {
        eventType: "agent.handoff_offered",
        targetType: "agent",
        targetId: analyste,
        actorUserId: financesA,
        payload: {
          bot: assistant,
          from: assistant,
          to: analyste,
          run: randomUUID(),
          depth: 1,
          task: `Vérifie ${MONTANT_ANCIEN}.`,
        },
      },
      // Un groupe où A était seul avec ses collègues IA : la réponse relayée, avec sa marque (#587).
      {
        eventType: "agent.handoff_offered",
        targetType: "agent",
        targetId: publie,
        actorUserId: financesA,
        payload: {
          bot: accueil,
          from: accueil,
          to: publie,
          run: randomUUID(),
          depth: 1,
          task: `Le total est de ${MONTANT_ANCIEN}.`,
          group: `groupe-${tag}`,
          ownerOnly: true,
        },
      },
      // La porte, sur ce relais : la raison du relecteur, avec sa marque (#586).
      {
        eventType: "approval.evaluated",
        targetType: "approval",
        targetId: "bot/message_bot",
        actorUserId: financesA,
        payload: {
          decidedBy: "policy",
          bot: assistant,
          tool: "bot/message_bot",
          effect: "delegate",
          scope: "Analyste",
          outcome: {
            behaviour: "ask",
            source: "auto_review",
            reason: raison,
            review: {
              verdict: "needs_approval",
              preApproved: false,
              reason: raison,
              safety: "none",
            },
          },
          ownerOnly: true,
        },
      },
    ] as const;
    for (const ligne of anciennes)
      await store.insert(ligne as unknown as AuditEventInput);

    const { events, csv } = await lu(true);
    const relues = events.filter((event) =>
      Array.isArray(event.payload.withheld),
    );
    expect(relues.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(events)).not.toContain(MONTANT_ANCIEN);
    expect(csv).not.toContain(MONTANT_ANCIEN);

    // Le témoin : sans services, la règle de #560 et la marque de #587 les rendaient.
    const avant = await lu(false);
    expect(JSON.stringify(avant.events)).toContain(
      `Vérifie ${MONTANT_ANCIEN}.`,
    );
    expect(JSON.stringify(avant.events)).toContain(
      `Le total est de ${MONTANT_ANCIEN}.`,
    );
    expect(JSON.stringify(avant.events)).toContain(raison);

    // Rien n'est réécrit : la base garde chaque ligne entière.
    const enBase = await database
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(sql`${auditEvents.payload}::text like ${`%${MONTANT_ANCIEN}%`}`);
    expect(enBase).toHaveLength(3);
  });

  test("la compétence que B écrit à la main : un administrateur des finances en voit le titre, pas les consignes", async () => {
    const avecServices = createPluginStore({
      brokerProvider: "composio",
      database,
      auditStore: createAuditStore(database),
      credentials: createCredentialStore(database),
      encryptionKey: KEY,
      policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
      declaredSourceServices: names,
    });
    const routes = (
      magasin: ReturnType<typeof createPluginStore>,
      actor: { id: string; role: "admin" | "user" },
    ) =>
      applications.createPluginRoutes(
        magasin as never,
        async (context, next) => {
          context.set("actor", {
            ...actor,
            email: `${actor.id}@example.test`,
          } as never);
          await next();
        },
        async () => true,
      );
    const asB = routes(avecServices, { id: rhB, role: "user" });
    const asAdmin = routes(avecServices, { id: adminFinances, role: "admin" });
    const titre = `Entretiens ${suite}`;
    const resume = "Préparer un entretien annuel.";

    const ecrite = await asB.request("/skills", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: SKILL,
        title: titre,
        summary: resume,
        instructions: `Ouvre le ${DOSSIER} et résume-le.`,
        tools: [REF],
      }),
    });
    expect(ecrite.status).toBe(200);
    const donnee = await asB.request("/grants", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "skill", ref: SKILL, agentId: deB }),
    });
    expect(donnee.status).toBe(200);

    type Lue = {
      slug: string;
      title: string;
      summary: string;
      instructions: string;
      instructionsWithheld?: true;
      tools?: string[];
    };
    const deLaPage = async (app: ReturnType<typeof routes>, slug = SKILL) => {
      const reponse = await app.request("/");
      expect(reponse.status).toBe(200);
      const texte = await reponse.text();
      const { skills } = JSON.parse(texte) as { skills: Lue[] };
      return { texte, lue: skills.find((skill) => skill.slug === slug) };
    };
    const poser = (
      app: ReturnType<typeof routes>,
      slug: string,
      agentId: string,
    ) =>
      app.request("/grants", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "skill", ref: slug, agentId }),
      });
    const retirer = (
      app: ReturnType<typeof routes>,
      slug: string,
      agentId: string,
    ) =>
      app.request(
        `/grants?kind=skill&ref=${encodeURIComponent(slug)}&agentId=${encodeURIComponent(agentId)}`,
        { method: "DELETE" },
      );
    // Ce que le collègue IA tient, sans lecteur : depuis #775, un lecteur hors des services de B
    // ne verrait pas la compétence, posée ou non.
    const tenuePar = async (agentId: string) =>
      (await avecServices.listForAgent(agentId)).skills.map(
        (skill) => skill.slug,
      );

    // L'administrateur : le titre, le résumé et les outils déclarés, sans les consignes.
    const admin = await deLaPage(asAdmin);
    expect(admin.lue).toMatchObject({
      title: titre,
      summary: resume,
      instructions: "",
      instructionsWithheld: true,
      tools: [REF],
    });
    expect(admin.texte).not.toContain(DOSSIER);

    /*
     * Ni par ce que tient le collègue IA de B. Depuis #775, l'administrateur des finances n'y voit
     * même plus la compétence : il n'est pas des ressources humaines. Le titre sans les consignes,
     * pour une personne des services de B qui n'en est pas l'autrice : bloc « #775 ».
     */
    const tenue = await asAdmin.request(`/for/${deB}`);
    expect(tenue.status).toBe(200);
    const tenueTexte = await tenue.text();
    expect(tenueTexte).not.toContain(titre);
    expect(tenueTexte).not.toContain(DOSSIER);

    // B lit les siennes.
    const deB_ = await deLaPage(asB);
    expect(deB_.lue?.instructions).toBe(`Ouvre le ${DOSSIER} et résume-le.`);
    expect(await (await asB.request(`/for/${deB}`)).text()).toContain(DOSSIER);

    // Le témoin : sans services, l'administrateur lisait les consignes.
    const adminSansServices = routes(store, {
      id: adminFinances,
      role: "admin",
    });
    const sansServices = await deLaPage(adminSansServices);
    expect(sansServices.lue?.instructions).toBe(
      `Ouvre le ${DOSSIER} et résume-le.`,
    );

    /*
     * Ni par un collègue IA qu'il lance : l'administrateur ne pose la compétence de B sur aucun, ni
     * public, ni celui de B. Le tour de ce collègue IA lui rendrait les consignes qu'il ne lit pas.
     */
    for (const agentId of [accueil, deB]) {
      const posee = await poser(asAdmin, SKILL, agentId);
      expect(posee.status).toBe(403);
      expect(await posee.json()).toMatchObject({
        code: "skill.withheld_grant",
      });
    }
    expect(await tenuePar(accueil)).not.toContain(SKILL);
    // Le témoin : sans services, la même pose passait.
    expect((await poser(adminSansServices, SKILL, accueil)).status).toBe(200);
    expect(await tenuePar(accueil)).toContain(SKILL);
    // Et l'administrateur la retire, avec ou sans services.
    expect((await retirer(asAdmin, SKILL, accueil)).status).toBe(200);
    expect(await tenuePar(accueil)).not.toContain(SKILL);

    /*
     * Une compétence de l'instance, qu'aucune personne n'a écrite : rien n'est retenu. Ses consignes
     * sont rendues à l'administrateur comme à B, et l'administrateur la pose.
     */
    await avecServices.installSkill({
      slug: COMMUNE,
      title: `Accueil ${suite}`,
      summary: "Répondre aux questions d'accueil.",
      instructions: `Consigne commune ${tag}.`,
      ownerUserId: null,
      by: adminFinances,
    });
    for (const app of [asAdmin, asB]) {
      const commune = await deLaPage(app, COMMUNE);
      expect(commune.lue).toMatchObject({
        instructions: `Consigne commune ${tag}.`,
      });
      expect(Object.keys(commune.lue ?? {})).not.toContain(
        "instructionsWithheld",
      );
    }
    expect((await poser(asAdmin, COMMUNE, accueil)).status).toBe(200);
    expect(await tenuePar(accueil)).toContain(COMMUNE);
  });

  test("B appelle `botActivity` et `recentRefusals` : aucun collègue IA réservé aux finances", async () => {
    // B a masqué son collègue IA de sa liste : elle le joint toujours, et ses lignes comptent.
    await profiles.setHidden(B, deB, true);
    expect((await profiles.list(B)).map((bot) => bot.id)).not.toContain(deB);
    // Le collègue IA réservé aux finances, que B ne peut pas joindre ; ceux qu'elle peut joindre.
    expect(await profiles.get(B, publie)).toBeNull();
    expect(await profiles.get(B, accueil)).not.toBeNull();
    const siens = new Set(await joignables.botsJoignables(profiles)(B));
    expect(siens.has(publie)).toBe(false);
    expect(siens.has(accueil)).toBe(true);
    expect(siens.has(deB)).toBe(true);

    /*
     * Un mois chargé pour le collègue IA des finances : sans le filtre, il serait parmi les douze
     * premiers que rend `botActivity`, et l'essai le verrait. Cinquante lignes y suffisent sur une
     * base neuve : les autres essais n'y mettent des centaines de lignes que pour des collègues IA
     * qui n'existent pas, et que B ne joint donc pas ; vingt pour celui d'accueil, que B joint.
     * Vingt jours avant : hors de la semaine que comptent les autres essais du rapport d'activité
     * (`activity-report-counts`, `personal-activity-report`), sur la même base.
     */
    await database.execute(
      sql`insert into audit_events (event_type, target_type, target_id, payload, created_at)
          select 'computer.action_allowed', 'computer', ${publie},
                 jsonb_build_object('bot', ${publie}::text, 'action', 'computer_read'),
                 now() - interval '20 days'
          from generate_series(1, 50)`,
    );
    await database.execute(
      sql`insert into audit_events (event_type, target_type, target_id, payload, created_at)
          select 'computer.action_allowed', 'computer', ${accueil},
                 jsonb_build_object('bot', ${accueil}::text, 'action', 'computer_read'),
                 now() - interval '20 days'
          from generate_series(1, 20)`,
    );
    const refus = (bot: string, motif: string, n: number) =>
      database.execute(
        sql`insert into audit_events (event_type, target_type, target_id, payload)
            select 'bot.declined', 'agent', ${bot},
                   jsonb_build_object('bot', ${bot}::text, 'reason', ${motif}::text)
            from generate_series(1, ${n}::int)`,
      );
    await refus(accueil, MOTIF_ACCUEIL, 1);
    await refus(deB, MOTIF_B, 1);
    await refus(publie, MOTIF_FINANCES, 5);

    await database.insert(tables.components).values({
      name: COMPOSANT,
      title: "Activité",
      kind: "card",
      draftDescription: "Ce que les collègues IA ont fait.",
      publishedDescription: "Ce que les collègues IA ont fait.",
      published: true,
    });
    await database.insert(tables.componentFunctions).values(
      ["botActivity", "recentRefusals"].map((functionName) => ({
        componentName: COMPOSANT,
        functionName,
        grantedBy: "admin@example.test",
      })),
    );

    // Branchée comme dans `app.ts`, sur une configuration qui déclare les deux services.
    const app = createApp(
      config(),
      auth(rhB, ["Lecteurs", "Ressources humaines"]),
      { rolesForUser: async () => ["user"] },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      profiles,
      undefined,
      undefined,
      createAuditStore(database),
      composants.createComponentStore(database),
    );
    const appeler = async (fonction: string, args: Record<string, unknown>) => {
      const reponse = await app.request(
        `http://openbot.test/api/components/${COMPOSANT}/call`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            agentId: accueil,
            function: fonction,
            args,
            language: "fr",
          }),
        },
      );
      expect(reponse.status).toBe(200);
      const texte = await reponse.text();
      const corps = JSON.parse(texte) as {
        allowed: boolean;
        data: { rows: { bot: string | null }[] };
      };
      expect(corps.allowed).toBe(true);
      return { texte, bots: corps.data.rows.map((row) => row.bot) };
    };

    const activite = await appeler("botActivity", { days: 30 });
    expect(activite.bots).toContain(accueil);
    expect(activite.bots).not.toContain(publie);
    for (const bot of activite.bots) expect(siens.has(bot ?? "")).toBe(true);

    const refuses = await appeler("recentRefusals", { limit: 50 });
    expect(refuses.bots).toContain(accueil);
    expect(refuses.bots).toContain(deB);
    expect(refuses.bots).not.toContain(publie);
    expect(refuses.texte).not.toContain(MOTIF_FINANCES);
    for (const bot of refuses.bots) expect(siens.has(bot ?? "")).toBe(true);

    // Une personne qui ne joint aucun collègue IA ne lit aucune ligne, pas celles de toute l'instance.
    const seul = composants.createComponentStore(database);
    const activiteVide = (await seul.callFunction(
      "botActivity",
      { days: 30 },
      "fr",
      [],
    )) as { rows: unknown[] };
    expect(activiteVide.rows).toEqual([]);
    const refusVides = (await seul.callFunction(
      "recentRefusals",
      { limit: 50 },
      "fr",
      [],
    )) as { rows: unknown[] };
    expect(refusVides.rows).toEqual([]);
  });
});

/**
 * Escouade (#771) : les questions d'un collègue IA, au registre d'une instance à services.
 *
 * La règle des relais (#631) vaut pour une question (`ask_person`) : la ligne `agent.escalated` ne
 * garde que sa longueur, même quand seule la personne de la conversation la lit, et le lecteur du
 * registre retire le texte des lignes déjà écrites, même marquées `ownerOnly`. Chemins réels : les
 * outils de coordination branchés par `wireCoordination` sur la configuration (comme dans
 * `index.ts`), la vraie file des questions, le vrai registre et son lecteur, la route
 * `GET /api/admin/audit-events`, en JSON et en CSV. L'écran du registre (Administration → Registre)
 * ne lit ses lignes que par cette route (`auditEventsQueryOptions`, app/src/lib/audit/queries.ts) :
 * ce qu'elle ne rend pas, il ne l'a pas.
 *
 * B, du service « Ressources humaines », reçoit dans sa conversation la question de son propre
 * collègue IA, qui nomme un dossier de son service. Un administrateur du service « Finances » lit le
 * registre.
 */
describe("#771 : les questions d'un collègue IA, au registre d'une instance à services", () => {
  let coordinationWiring: typeof import("../src/agents/coordination-wiring");
  let escalation: typeof import("../src/agents/escalation");
  let registre: typeof import("../src/audit");
  type AuditEvent = import("../src/audit").AuditEvent;
  type AuditEventInput = import("../src/audit").AuditEventInput;

  const tag = `771-${suite}`;
  /** Ce que la question de son collègue IA reprend du travail de B : un dossier des RH. */
  const DOSSIER = `${tag}-dossier de reclassement de Mme Exemple`;
  /** Ce qu'une ligne écrite avant gardait. */
  const DOSSIER_ANCIEN = `${tag}-arrêt de M. Exemple`;
  /** Un administrateur du service « Finances ». */
  const adminFinances = `cloison-admin-finances-${tag}`;
  const B: AgentActor = { id: rhB, role: "user" };
  const avecServices = () =>
    loadServerConfig(testEnvironment({ OPENBOT_SERVICES: names.join(",") }));
  const sansServices = () => loadConfig(testEnvironment());

  /** Le collègue IA privé de B. */
  let deB = "";
  const conversation = `conversation-${tag}`;

  /** La session d'une personne, et son rôle, pour `createApp`. */
  function auth(id: string, groups: string[]) {
    return {
      handler: () => new Response(null, { status: 204 }),
      api: {
        getSession: async () => ({
          user: { id, name: id, email: `${id}@example.test`, groups },
        }),
      },
    } as never;
  }

  /** Le registre lu par l'administrateur des finances, par la vraie route, en JSON puis en CSV. */
  async function lu(services: boolean) {
    const app = createApp(
      services ? avecServices() : sansServices(),
      auth(adminFinances, ["Lecteurs", "Finances"]),
      { rolesForUser: async () => ["admin"] },
      registre.createAuditReader(database, { servicesEnabled: services }),
    );
    const json = await app.request(
      `http://openbot.test/api/admin/audit-events?bot=${deB}&limit=100`,
    );
    expect(json.status).toBe(200);
    const csv = await app.request(
      `http://openbot.test/api/admin/audit-events?format=csv&bot=${deB}`,
    );
    expect(csv.status).toBe(200);
    return {
      events: ((await json.json()) as { events: AuditEvent[] }).events,
      csv: await csv.text(),
    };
  }

  /**
   * Le collègue IA de B pose sa question dans la conversation de B, par `ask_person` tel que le run
   * le reçoit, sur une configuration avec ou sans services. Rend l'identifiant du run.
   */
  async function poser(config: ReturnType<typeof sansServices>) {
    const source = async () => ({ channelId: conversation, botId: deB });
    const { coordinationForActor } = coordinationWiring.wireCoordination({
      handoffDesk: {
        send: async () => ({ ok: false, refusal: "Aucun relais." }),
      } as never,
      config,
      approvalService,
      agentProfileStore: profiles,
      actorFor: async (id) => ({ id, role: "user" }),
      // Ni un canal ni un groupe : seule B lit la question.
      channelSourceForRun: async () => null,
      database,
      pluginStore: { botsReachableFrom: async () => [] } as never,
      bootAuditStore: createAuditStore(database),
      peopleStore: createPeopleStore(database, []),
      sourceForCoordinationRun: source,
      channelStore: { recordActivity: async () => undefined } as never,
      notify: async () => undefined,
    });
    const runId = randomUUID();
    const tools = await coordinationForActor(rhB)(deB, {
      threadId: `fil-${tag}-${runId}`,
      runId,
      messages: [],
      tools: [],
      context: [],
      state: {},
      forwardedProps: {},
    });
    const demander = tools.find(
      (tool) => tool.name === escalation.ESCALATE_TOOL,
    );
    if (!demander) throw new Error("le run de B n'a pas reçu ask_person");
    const dit = await demander.execute({
      question: `Faut-il transmettre le ${DOSSIER} ?`,
      why: `Le ${DOSSIER} n'est pas encore signé.`,
      parts: [
        {
          header: "Transmission",
          question: `Transmettre le ${DOSSIER} ?`,
          options: ["Oui", "Non"],
        },
      ],
    });
    expect(String(dit)).toStartWith(escalation.PUT_TO);
    return runId;
  }

  /** Les lignes que la question de ce run a écrites, en base. */
  async function enBase(runId: string) {
    return database
      .select({
        eventType: auditEvents.eventType,
        payload: auditEvents.payload,
      })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.targetId, deB),
          sql`${auditEvents.payload} ->> 'run' = ${runId}`,
        ),
      );
  }

  beforeAll(async () => {
    coordinationWiring = await import("../src/agents/coordination-wiring");
    escalation = await import("../src/agents/escalation");
    registre = await import("../src/audit");

    await database.insert(users).values({
      id: adminFinances,
      groups: ["Lecteurs", "Finances"],
      email: `${adminFinances}@example.test`,
      name: adminFinances,
      emailVerified: true,
    });
    deB = (
      await profiles.create(B, {
        name: `Dossiers ${suite}`,
        title: "Dossiers",
        roleDescription: "Dossiers, pour l'essai.",
        visibility: "private",
      })
    ).id;
  });

  afterAll(async () => {
    if (deB) {
      await database
        .delete(workItems)
        .where(
          and(
            eq(workItems.kind, "person.question"),
            sql`${workItems.payload} ->> 'botId' = ${deB}`,
          ),
        );
      await database
        .delete(agentProfiles)
        .where(eq(agentProfiles.agentId, deB));
      await database.delete(agents).where(eq(agents.id, deB));
    }
    await database.delete(users).where(eq(users.id, adminFinances));
  });

  test("la question du collègue IA de B, que B seule lit, n'entre au registre que par sa longueur", async () => {
    const runId = await poser(avecServices());

    // En base : la longueur, jamais la question, son pourquoi ni sa décision, et pas de marque.
    const ecrites = await enBase(runId);
    expect(ecrites.map((row) => row.eventType)).toEqual(["agent.escalated"]);
    expect(ecrites[0]?.payload).toHaveProperty("characters");
    expect(ecrites[0]?.payload).not.toHaveProperty("ownerOnly");
    expect(JSON.stringify(ecrites)).not.toContain(DOSSIER);

    // La question est bien partie vers B, entière : seul le registre ne la garde pas.
    const [posee] = await database
      .select({ payload: workItems.payload })
      .from(workItems)
      .where(
        and(
          eq(workItems.kind, "person.question"),
          sql`${workItems.payload} ->> 'runId' = ${runId}`,
        ),
      );
    expect(JSON.stringify(posee?.payload)).toContain(DOSSIER);

    // L'administrateur des finances ne lit le dossier ni par l'API, ni dans l'export CSV.
    const { events, csv } = await lu(true);
    const ligne = events.find((event) => event.payload.run === runId);
    expect(ligne?.eventType).toBe("agent.escalated");
    expect(JSON.stringify(events)).not.toContain(DOSSIER);
    expect(csv).toContain(runId);
    expect(csv).not.toContain(DOSSIER);
  });

  test("témoin sans services : la question que B seule lit garde son texte, avec la marque (#560)", async () => {
    const runId = await poser(sansServices());

    const ecrites = await enBase(runId);
    expect(ecrites).toHaveLength(1);
    expect(ecrites[0]?.payload).toMatchObject({
      question: `Faut-il transmettre le ${DOSSIER} ?`,
      ownerOnly: true,
    });
  });

  test("une question de B écrite avant, avec son texte et sa marque, n'est rendue ni par l'API ni par l'export CSV ; en base, elle reste", async () => {
    const store = createAuditStore(database);
    const anciennes = [
      // Posée à B seule : la règle de #560 gardait la question et son pourquoi, avec la marque.
      {
        eventType: "agent.escalated",
        targetType: "agent",
        targetId: deB,
        actorUserId: rhB,
        payload: {
          bot: deB,
          run: randomUUID(),
          question: `Faut-il classer le ${DOSSIER_ANCIEN} ?`,
          why: `Le ${DOSSIER_ANCIEN} est incomplet.`,
          reached: "the person in this conversation",
          ownerOnly: true,
        },
      },
      // La route est tombée : la ligne gardait la question et ce que la route avait levé.
      {
        eventType: "agent.escalation_failed",
        targetType: "agent",
        targetId: deB,
        actorUserId: rhB,
        payload: {
          bot: deB,
          run: randomUUID(),
          question: `Faut-il classer le ${DOSSIER_ANCIEN} ?`,
          reason: "That did not reach anybody: nobody could be asked just now.",
          failure: `File refusée pour le ${DOSSIER_ANCIEN}`,
          ownerOnly: true,
        },
      },
    ] as const;
    for (const ligne of anciennes)
      await store.insert(ligne as unknown as AuditEventInput);

    const { events, csv } = await lu(true);
    const relues = events.filter(
      (event) =>
        event.eventType.startsWith("agent.escalat") &&
        Array.isArray(event.payload.withheld),
    );
    expect(relues.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(events)).not.toContain(DOSSIER_ANCIEN);
    expect(csv).not.toContain(DOSSIER_ANCIEN);

    // Le témoin : sans services, la marque de #587 les rendait.
    const avant = await lu(false);
    expect(JSON.stringify(avant.events)).toContain(
      `Faut-il classer le ${DOSSIER_ANCIEN} ?`,
    );
    expect(JSON.stringify(avant.events)).toContain(
      `File refusée pour le ${DOSSIER_ANCIEN}`,
    );
    expect(avant.csv).toContain(DOSSIER_ANCIEN);

    // Rien n'est réécrit : la base garde chaque ligne entière.
    const gardees = await database
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(sql`${auditEvents.payload}::text like ${`%${DOSSIER_ANCIEN}%`}`);
    expect(gardees).toHaveLength(2);
  });
});

describe("#775 : la compétence de B ne passe pas aux finances par son collègue IA rendu public", () => {
  let applications: typeof import("../src/plugins/routes");
  let outils: typeof import("../src/plugins/tools");
  let choisie: typeof import("../src/plugins/picked-skill");
  let tables: typeof import("../src/db/schema");

  const tag = `775-${suite}`;
  /** Ce que la compétence de B nomme : un dossier des ressources humaines. */
  const DOSSIER = `${tag}-dossier de reclassement de Mme Exemple`;
  const SKILL = `entretiens-${suite}`;
  const TITRE = `Entretiens RH ${suite}`;
  /** Une compétence de l'instance, qu'aucune personne n'a écrite, posée sur le même collègue IA. */
  const COMMUNE = `accueil-${suite}`;
  const CONSIGNE_COMMUNE = `Consigne commune ${tag}.`;
  /** Un administrateur du service « Finances », et C, une collègue de B aux ressources humaines. */
  const adminFinances = `cloison-admin-finances-${tag}`;
  const rhC = `cloison-rh-c-${tag}`;
  const A: AgentActor = { id: financesA, role: "user" };
  const B: AgentActor = { id: rhB, role: "user" };
  const C: AgentActor = { id: rhC, role: "user" };
  const ADMIN: AgentActor = { id: adminFinances, role: "admin" };

  /** Les services branchés comme dans `index.ts` : déclarés, et relus à chaque appel. */
  const annuaire = createServiceDirectory(database, names, false);
  const magasin = createPluginStore({
    brokerProvider: "composio",
    database,
    auditStore: createAuditStore(database),
    credentials: createCredentialStore(database),
    encryptionKey: KEY,
    policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
    declaredSourceServices: annuaire.declared,
    sourceServicesOf: (personne: string) => annuaire.servicesOf(personne),
    sourceGroupOfThread: groupScopeForThread(database, annuaire.declared),
  });

  /** Le collègue IA privé de B, qui porte sa compétence. */
  let deB = "";

  /** Les routes des applications, pour une personne, avec la vraie règle d'accès aux collègues IA. */
  function routes(
    magasinDe: ReturnType<typeof createPluginStore>,
    actor: AgentActor,
  ) {
    return applications.createPluginRoutes(
      magasinDe as never,
      async (context, next) => {
        context.set("actor", {
          ...actor,
          email: `${actor.id}@example.test`,
        } as never);
        await next();
      },
      async (qui, agentId) => (await profiles.get(qui, agentId)) !== null,
    );
  }

  /**
   * Ce que reçoit le tour de cette personne avec le collègue IA de B quand son message choisit une
   * compétence : les compétences que `index.ts` lit pour le tour (`grantedSkills`), puis les
   * consignes que `copilot.ts` en tire (`pickedSkillGuidance`).
   */
  async function tour(
    actorId: string,
    commande: string,
    magasinDe: ReturnType<typeof createPluginStore> = magasin,
  ) {
    const tenues = await outils.grantedSkills({
      store: magasinDe,
      botId: deB,
      actorId,
    });
    const consignes = choisie.pickedSkillGuidance(
      {
        messages: [
          {
            id: "m1",
            role: "user",
            content: `/${commande} Prépare l'entretien de demain.`,
          },
        ],
        forwardedProps: {},
      },
      tenues,
    );
    return {
      commandes: tenues.map((competence) => competence.slug),
      texte: JSON.stringify(tenues),
      consignes,
    };
  }

  /** Le menu `/` de cette personne pour le collègue IA de B : `GET /api/plugins/for/:agentId`. */
  async function menu(actor: AgentActor) {
    const reponse = await routes(magasin, actor).request(`/for/${deB}`);
    expect(reponse.status).toBe(200);
    return reponse.text();
  }

  /** L'administrateur rend public le collègue IA de B, comme dans l'essai : `canManageAgent` l'accepte. */
  async function rendrePublic() {
    const avant = await profiles.get(ADMIN, deB);
    if (!avant)
      throw new Error("l'administrateur ne voit pas le collègue IA de B");
    if (avant.visibility === "public") return;
    const rendu = await profiles.update(ADMIN, deB, {
      name: avant.name,
      title: avant.title,
      roleDescription: avant.roleDescription,
      visibility: "public",
    });
    expect(rendu.visibility).toBe("public");
  }

  /**
   * Escouade (#922) : le routage de l'accueil (`POST /api/route`) de cette personne, par la vraie
   * app, avec le vrai magasin des collègues IA et le magasin des applications donnés à `createApp`
   * comme dans `index.ts`. Un message qui commence par `/<commande>` part avec sa commande
   * (`skillSlugs`) : seuls les collègues IA qui la tiennent pour cette personne sont candidats. Le
   * routeur simulé note les candidats et prend le premier.
   */
  async function routage(
    actor: AgentActor,
    commande: string,
    magasinDe: ReturnType<typeof createPluginStore> = magasin,
  ) {
    const candidats: string[][] = [];
    // createApp est positionnel : l'annuaire (9e), les plugins (15e) et le routeur (20e).
    const args = new Array(createApp.length) as unknown as Parameters<
      typeof createApp
    >;
    args[0] = loadConfig(testEnvironment());
    args[1] = {
      handler: () => new Response(null, { status: 204 }),
      api: {
        getSession: async () => ({
          user: {
            id: actor.id,
            name: actor.id,
            email: `${actor.id}@example.test`,
          },
        }),
      },
    } as never;
    args[2] = { rolesForUser: async () => [actor.role] };
    args[9] = profiles;
    args[14] = magasinDe;
    args[19] = {
      route: async (
        _texte: string,
        liste: readonly { id: string; name: string }[],
      ) => {
        candidats.push(liste.map((candidat) => candidat.id));
        return {
          agentId: liste[0]?.id ?? "",
          name: liste[0]?.name ?? "",
          reason: "le premier candidat",
          fallback: false,
          undecided: null,
        };
      },
    } as never;
    const reponse = await createApp(...args).request("/api/route", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: `/${commande} Prépare l'entretien de demain.`,
        skillSlugs: [commande],
      }),
    });
    return {
      status: reponse.status,
      corps: (await reponse.json()) as { agentId?: string; code?: string },
      candidats,
    };
  }

  beforeAll(async () => {
    applications = await import("../src/plugins/routes");
    outils = await import("../src/plugins/tools");
    choisie = await import("../src/plugins/picked-skill");
    tables = await import("../src/db/schema");

    for (const [id, groups] of [
      [adminFinances, ["Lecteurs", "Finances"]],
      [rhC, ["Lecteurs", "Ressources humaines"]],
    ] as const)
      await database.insert(users).values({
        id,
        groups: [...groups],
        email: `${id}@example.test`,
        name: id,
        emailVerified: true,
      });
    deB = (
      await profiles.create(B, {
        name: `Recrutement ${suite}`,
        title: "Recrutement",
        roleDescription: "Recrutement, pour l'essai.",
        visibility: "private",
      })
    ).id;

    // B écrit sa compétence et la pose sur son collègue IA, par les vraies routes.
    const asB = routes(magasin, B);
    const ecrite = await asB.request("/skills", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: SKILL,
        title: TITRE,
        summary: "Préparer un entretien.",
        instructions: `Ouvre le ${DOSSIER} et résume-le.`,
      }),
    });
    expect(ecrite.status).toBe(200);
    const posee = await asB.request("/grants", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "skill", ref: SKILL, agentId: deB }),
    });
    expect(posee.status).toBe(200);

    // Une compétence de l'instance, que l'administrateur pose sur le même collègue IA.
    await magasin.installSkill({
      slug: COMMUNE,
      title: `Accueil ${suite}`,
      summary: "Répondre aux questions d'accueil.",
      instructions: CONSIGNE_COMMUNE,
      ownerUserId: null,
      by: adminFinances,
    });
    const commune = await routes(magasin, ADMIN).request("/grants", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "skill", ref: COMMUNE, agentId: deB }),
    });
    expect(commune.status).toBe(200);
  });

  afterAll(async () => {
    if (tables)
      await database
        .delete(tables.skills)
        .where(inArray(tables.skills.slug, [SKILL, COMMUNE]));
    if (deB) {
      await database.delete(pluginGrants).where(eq(pluginGrants.agentId, deB));
      await database
        .delete(agentProfiles)
        .where(eq(agentProfiles.agentId, deB));
      await database.delete(agents).where(eq(agents.id, deB));
    }
    await database.delete(users).where(inArray(users.id, [adminFinances, rhC]));
  });

  test("essai à deux comptes : l'administrateur rend public le collègue IA de B ; A le joint, choisit la compétence, et son tour n'en reçoit rien", async () => {
    // A ne joint pas le collègue IA privé de B.
    expect(await profiles.get(A, deB)).toBeNull();

    // L'administrateur le rend public : `canManageAgent` accepte son rôle, et cela ne change pas.
    const avant = await profiles.get(ADMIN, deB);
    if (!avant)
      throw new Error("l'administrateur ne voit pas le collègue IA de B");
    const rendu = await profiles.update(ADMIN, deB, {
      name: avant.name,
      title: avant.title,
      roleDescription: avant.roleDescription,
      visibility: "public",
    });
    expect(rendu.visibility).toBe("public");
    expect(await profiles.get(A, deB)).not.toBeNull();

    // A choisit la compétence de B : son tour ne la tient pas, et n'en reçoit pas les consignes.
    const deA = await tour(financesA, SKILL);
    expect(deA.commandes).not.toContain(SKILL);
    expect(deA.consignes).toBeUndefined();
    expect(deA.texte).not.toContain(DOSSIER);
    expect(deA.texte).not.toContain(TITRE);
    // Son menu `/` ne la propose pas non plus.
    const menuDeA = await menu(A);
    expect(menuDeA).not.toContain(SKILL);
    expect(menuDeA).not.toContain(DOSSIER);

    // La compétence de l'instance, posée sur le même collègue IA, lui est donnée.
    expect(deA.commandes).toContain(COMMUNE);
    expect((await tour(financesA, COMMUNE)).consignes).toContain(
      CONSIGNE_COMMUNE,
    );

    // Ni à l'administrateur des finances, qui lance tout collègue IA : il n'est pas des RH.
    const deLAdmin = await tour(adminFinances, SKILL);
    expect(deLAdmin.consignes).toBeUndefined();
    expect(deLAdmin.texte).not.toContain(DOSSIER);
    expect(await menu(ADMIN)).not.toContain(DOSSIER);

    // B reçoit la sienne.
    expect((await tour(rhB, SKILL)).consignes).toContain(DOSSIER);

    /*
     * C, des ressources humaines comme B, joint le collègue IA public : son tour reçoit les
     * consignes. Son menu propose la compétence, sans les consignes : le navigateur ne les lit pas
     * (#631), le serveur les donne au tour.
     */
    expect(await profiles.get(C, deB)).not.toBeNull();
    expect((await tour(rhC, SKILL)).consignes).toContain(DOSSIER);
    const menuDeC = await menu(C);
    expect(menuDeC).toContain(TITRE);
    expect(menuDeC).not.toContain(DOSSIER);
  });

  test("les services sont relus à chaque tour : C passe aux finances, et ne reçoit plus la compétence de B", async () => {
    expect((await tour(rhC, SKILL)).consignes).toContain(DOSSIER);

    // De deux services, dont celui de B : elle la reçoit toujours.
    expect(
      await annuaire.setByAdmin(rhC, adminFinances, [
        "Finances",
        "Ressources humaines",
      ]),
    ).toBe("ok");
    expect((await tour(rhC, SKILL)).consignes).toContain(DOSSIER);

    // Des finances seulement : plus rien, dès le tour suivant.
    expect(await annuaire.setByAdmin(rhC, adminFinances, ["Finances"])).toBe(
      "ok",
    );
    const apres = await tour(rhC, SKILL);
    expect(apres.consignes).toBeUndefined();
    expect(apres.texte).not.toContain(DOSSIER);
  });

  test("témoin sans services : le tour de A recevait les consignes de B par le collègue IA rendu public", async () => {
    // `store` est le magasin du haut du fichier : aucun service déclaré.
    const deA = await tour(financesA, SKILL, store);
    expect(deA.commandes).toContain(SKILL);
    expect(deA.consignes).toContain(DOSSIER);
  });

  test("#922 : A tape `/<commande de B>` sur l'accueil : le routage ne choisit pas le collègue IA public de B pour elle", async () => {
    await rendrePublic();
    expect(
      await annuaire.setByAdmin(rhC, adminFinances, ["Ressources humaines"]),
    ).toBe("ok");

    // A, des finances : aucun collègue IA ne tient la commande pour elle, le routeur n'est pas appelé.
    const deA = await routage(A, SKILL);
    expect(deA.status).toBe(409);
    expect(deA.corps.code).toBe("routing.no_agent_for_skills");
    expect(deA.candidats).toEqual([]);
    // L'administrateur des finances non plus, bien qu'il joigne tous les collègues IA.
    const deLAdmin = await routage(ADMIN, SKILL);
    expect(deLAdmin.status).toBe(409);
    expect(deLAdmin.candidats).toEqual([]);

    // Ce n'est pas le collègue IA qui est écarté, c'est la commande : celle de l'instance l'y mène.
    const commune = await routage(A, COMMUNE);
    expect(commune.status).toBe(200);
    expect(commune.corps.agentId).toBe(deB);
    expect(commune.candidats).toEqual([[deB]]);

    // C, des ressources humaines comme B, et B elle-même : le collègue IA de B est choisi.
    for (const qui of [C, B]) {
      const routee = await routage(qui, SKILL);
      expect(routee.status).toBe(200);
      expect(routee.corps.agentId).toBe(deB);
      expect(routee.candidats).toEqual([[deB]]);
    }
  });

  test("#922 : témoin sans services, le routage menait A au collègue IA de B par sa commande", async () => {
    await rendrePublic();
    // `store` est le magasin du haut du fichier : aucun service déclaré.
    const deA = await routage(A, SKILL, store);
    expect(deA.status).toBe(200);
    expect(deA.corps.agentId).toBe(deB);
    expect(deA.candidats).toEqual([[deB]]);
  });

  test("#922 : dans un fil de groupe, le magasin lit le service du groupe, pas ceux de la personne", async () => {
    // C, des deux services : hors de tout groupe, elle reçoit la compétence de B.
    expect(
      await annuaire.setByAdmin(rhC, adminFinances, [
        "Finances",
        "Ressources humaines",
      ]),
    ).toBe("ok");
    /** Ce que le magasin rend à cette personne pour le collègue IA de B, dans ce fil s'il est donné. */
    async function tenues(actorId: string, fil?: string) {
      const lire = () => magasin.listForAgent(deB, actorId);
      const lues = fil ? await withSourceThread(fil, lire) : await lire();
      return lues.skills.map((competence) => competence.slug);
    }
    expect(await tenues(rhC)).toContain(SKILL);

    /*
     * Un groupe des finances, où C et A parlent au collègue IA de B, et un groupe des ressources
     * humaines, où C lui parle : le fil de chacune avec ce collègue IA, comme le groupe le pose.
     */
    const groupeFinances = `groupe-finances-${tag}`;
    const groupeRH = `groupe-rh-${tag}`;
    const fils = {
      cFinances: `fil-c-finances-${tag}`,
      aFinances: `fil-a-finances-${tag}`,
      cRH: `fil-c-rh-${tag}`,
    };
    try {
      await database.insert(channels).values([
        {
          id: groupeFinances,
          name: groupeFinances,
          description: "Groupe de l'essai.",
          service: "Finances",
        },
        {
          id: groupeRH,
          name: groupeRH,
          description: "Groupe de l'essai.",
          service: "Ressources humaines",
        },
      ]);
      await database.insert(channelMemberships).values([
        { channelId: groupeFinances, userId: rhC },
        { channelId: groupeFinances, userId: financesA },
        { channelId: groupeRH, userId: rhC },
      ]);
      await database.insert(tables.groupBotThreads).values([
        {
          ownerUserId: rhC,
          channelId: groupeFinances,
          agentId: deB,
          threadId: fils.cFinances,
        },
        {
          ownerUserId: financesA,
          channelId: groupeFinances,
          agentId: deB,
          threadId: fils.aFinances,
        },
        {
          ownerUserId: rhC,
          channelId: groupeRH,
          agentId: deB,
          threadId: fils.cRH,
        },
      ]);

      // Le groupe des finances : le tour est des finances seules. Ni C ni A ne reçoivent la
      // compétence de B, ni ses consignes ; celle de l'instance, si.
      for (const [qui, fil] of [
        [rhC, fils.cFinances],
        [financesA, fils.aFinances],
      ] as const) {
        const lues = await tenues(qui, fil);
        expect(lues).not.toContain(SKILL);
        expect(lues).toContain(COMMUNE);
        const auTour = await withSourceThread(fil, () => tour(qui, SKILL));
        expect(auTour.consignes).toBeUndefined();
        expect(auTour.texte).not.toContain(DOSSIER);
      }

      // Le groupe des ressources humaines : C la reçoit, consignes comprises.
      expect(await tenues(rhC, fils.cRH)).toContain(SKILL);
      expect(
        (await withSourceThread(fils.cRH, () => tour(rhC, SKILL))).consignes,
      ).toContain(DOSSIER);
    } finally {
      // Les adhésions et les fils partent avec leur groupe.
      await database
        .delete(channels)
        .where(inArray(channels.id, [groupeFinances, groupeRH]));
    }
  });
});

describe("#630 : une compétence partagée au service des finances", () => {
  let applications: typeof import("../src/plugins/routes");
  let outils: typeof import("../src/plugins/tools");
  let choisie: typeof import("../src/plugins/picked-skill");
  let tables: typeof import("../src/db/schema");
  let routesApprentissage: typeof import("../src/apprentissage/routes");
  let magasinApprentissage: typeof import("../src/apprentissage/store");
  let configApprentissage: typeof import("../src/apprentissage/config");
  let honoModule: typeof import("hono");

  const tag = `630-${suite}`;
  /** La compétence apprise de A, que l'administrateur partage au service des finances. */
  const SKILL = `ecarts-${suite}`;
  const TITRE = `Écarts budgétaires ${suite}`;
  /** Ce que ses consignes nomment : une donnée des finances. */
  const CONSIGNE = `${tag}-comparer le compte 6042 au budget voté de la direction`;
  /** Une seconde compétence de A, partagée commune. */
  const COMMUNE = `relances-${suite}`;
  const CONSIGNE_COMMUNE = `${tag}-consigne commune des relances`;
  /** Un administrateur des ressources humaines : il n'est pas des finances. */
  const adminRH = `cloison-admin-rh-${tag}`;
  const A: AgentActor = { id: financesA, role: "user" };
  const B: AgentActor = { id: rhB, role: "user" };
  const ADMIN: AgentActor = { id: adminRH, role: "admin" };

  /** Les services branchés comme dans `index.ts` : déclarés, et relus à chaque appel. */
  const annuaire = createServiceDirectory(database, names, false);
  const magasin = createPluginStore({
    brokerProvider: "composio",
    database,
    auditStore: createAuditStore(database),
    credentials: createCredentialStore(database),
    encryptionKey: KEY,
    policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
    declaredSourceServices: annuaire.declared,
    sourceServicesOf: (personne: string) => annuaire.servicesOf(personne),
    sourceGroupOfThread: groupScopeForThread(database, annuaire.declared),
  });

  /** Un collègue IA public, de l'administrateur : il sert chaque service. */
  let collegePublic = "";
  /** Le collègue IA privé de A : il sert les finances. */
  let deA = "";
  /** Le collègue IA privé de B : il ne sert que les ressources humaines. */
  let deB = "";
  /** Un collègue IA de l'administrateur, publié au groupe « Finances » : il sert les deux. */
  let publieAuxFinances = "";

  function routes(
    magasinDe: ReturnType<typeof createPluginStore>,
    actor: AgentActor,
  ) {
    return applications.createPluginRoutes(
      magasinDe as never,
      async (context, next) => {
        context.set("actor", {
          ...actor,
          email: `${actor.id}@example.test`,
        } as never);
        await next();
      },
      async (qui, agentId) => (await profiles.get(qui, agentId)) !== null,
    );
  }

  /** Les routes de l'apprentissage, branchées comme dans `index.ts`, avec les services déclarés. */
  function apprentissage(actor: AgentActor) {
    const config = configApprentissage.lireConfig({});
    const app = new honoModule.Hono();
    app.route(
      "/",
      routesApprentissage.apprentissageRoutes({
        requireUser: async (context, next) => {
          context.set("actor", {
            ...actor,
            email: `${actor.id}@example.test`,
          } as never);
          await next();
        },
        magasin: magasinApprentissage.creerMagasin(
          database,
          createAuditStore(database),
          config,
          annuaire.declared,
        ),
        config,
        partage: true,
      }),
    );
    return app;
  }

  const json = (corps: unknown) => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(corps),
  });

  /** A écrit sa compétence apprise, puis en demande le partage. Rend l'identifiant de la demande. */
  async function demander(slug: string, titre: string, consignes: string) {
    await database.insert(tables.skills).values({
      id: slug,
      slug,
      ownerUserId: financesA,
      title: titre,
      summary: "Une méthode apprise.",
      instructions: consignes,
      origin: "apprentissage",
    });
    const reponse = await apprentissage(A).request(
      "/partages",
      json({
        slug,
        titre,
        resume: "Une méthode apprise.",
        consignes,
        confirmation: true,
      }),
    );
    expect(reponse.status).toBe(201);
    return ((await reponse.json()) as { demande: { id: string } }).demande.id;
  }

  /** Ce que la page des applications rend à cette personne (`GET /api/plugins`). */
  async function page(
    actor: AgentActor,
    magasinDe: ReturnType<typeof createPluginStore> = magasin,
  ) {
    const reponse = await routes(magasinDe, actor).request("/");
    expect(reponse.status).toBe(200);
    const texte = await reponse.text();
    const { skills } = JSON.parse(texte) as {
      skills: {
        slug: string;
        instructions: string;
        instructionsWithheld?: true;
        service?: string;
      }[];
    };
    return { texte, lue: skills.find((skill) => skill.slug === SKILL) };
  }

  /** Ce que reçoit le tour de cette personne avec ce collègue IA quand elle choisit la compétence. */
  async function tour(
    actorId: string,
    botId: string,
    commande = SKILL,
    magasinDe: ReturnType<typeof createPluginStore> = magasin,
  ) {
    const tenues = await outils.grantedSkills({
      store: magasinDe,
      botId,
      actorId,
    });
    return {
      commandes: tenues.map((competence) => competence.slug),
      texte: JSON.stringify(tenues),
      consignes: choisie.pickedSkillGuidance(
        {
          messages: [
            {
              id: "m1",
              role: "user",
              content: `/${commande} Prépare la note du mois.`,
            },
          ],
          forwardedProps: {},
        },
        tenues,
      ),
    };
  }

  beforeAll(async () => {
    applications = await import("../src/plugins/routes");
    outils = await import("../src/plugins/tools");
    choisie = await import("../src/plugins/picked-skill");
    tables = await import("../src/db/schema");
    routesApprentissage = await import("../src/apprentissage/routes");
    magasinApprentissage = await import("../src/apprentissage/store");
    configApprentissage = await import("../src/apprentissage/config");
    honoModule = await import("hono");

    // A est des finances, B des ressources humaines, quoi qu'aient fait les essais d'avant.
    for (const [id, service] of serviceAccounts)
      await database
        .update(users)
        .set({ groups: ["Lecteurs", service] })
        .where(eq(users.id, id));
    await database.insert(users).values({
      id: adminRH,
      groups: ["Lecteurs", "Ressources humaines"],
      email: `${adminRH}@example.test`,
      name: adminRH,
      emailVerified: true,
    });

    const creer = async (
      actor: AgentActor,
      nom: string,
      visibility: "public" | "private",
    ) =>
      (
        await profiles.create(actor, {
          name: `${nom} ${suite}`,
          title: nom,
          roleDescription: `${nom}, pour l'essai.`,
          visibility,
        })
      ).id;
    collegePublic = await creer(ADMIN, "Accueil public", "public");
    deA = await creer(A, "Budget de A", "private");
    deB = await creer(B, "Recrutement de B", "private");
    publieAuxFinances = await creer(ADMIN, "Publié aux finances", "private");
    await database.insert(teamBotPublications).values({
      agentId: publieAuxFinances,
      publishedBy: adminRH,
      audience: "people",
    });
    await database.insert(tables.teamBotAudience).values({
      agentId: publieAuxFinances,
      kind: "group",
      value: "Finances",
    });
  });

  afterAll(async () => {
    if (tables) {
      await database
        .delete(tables.apprentissagePartages)
        .where(
          inArray(tables.apprentissagePartages.skillSlug, [SKILL, COMMUNE]),
        );
      await database
        .delete(tables.skills)
        .where(inArray(tables.skills.slug, [SKILL, COMMUNE]));
    }
    const bots = [collegePublic, deA, deB, publieAuxFinances].filter(Boolean);
    if (bots.length) {
      await database
        .delete(pluginGrants)
        .where(inArray(pluginGrants.agentId, bots));
      await database
        .delete(agentProfiles)
        .where(inArray(agentProfiles.agentId, bots));
      await database.delete(agents).where(inArray(agents.id, bots));
    }
    await database.delete(users).where(eq(users.id, adminRH));
  });

  test("à la validation : le service est exigé et déclaré, et la compétence ne s'accorde qu'aux collègues IA qui le servent", async () => {
    const demande = await demander(SKILL, TITRE, CONSIGNE);
    const valider = async (corps: Record<string, unknown>) => {
      const reponse = await apprentissage(ADMIN).request(
        `/admin/partages/${demande}/valider`,
        json(corps),
      );
      return {
        status: reponse.status,
        corps: (await reponse.json()) as {
          code?: string;
          params?: Record<string, string>;
        },
      };
    };
    const enBase = async () =>
      (
        await database
          .select({
            owner: tables.skills.ownerUserId,
            service: tables.skills.serviceName,
          })
          .from(tables.skills)
          .where(eq(tables.skills.slug, SKILL))
      )[0];

    // Les services à choisir, et les collègues IA qui servent chacun.
    const services = await apprentissage(ADMIN).request("/admin/services");
    expect(services.status).toBe(200);
    const { services: offerts } = (await services.json()) as {
      services: { nom: string; collegues: string[] }[];
    };
    expect(offerts.map((service) => service.nom)).toEqual(names);
    const servent = (nom: string) =>
      offerts.find((service) => service.nom === nom)?.collegues ?? [];
    for (const bot of [collegePublic, deA, publieAuxFinances])
      expect(servent("Finances")).toContain(bot);
    expect(servent("Finances")).not.toContain(deB);
    for (const bot of [collegePublic, deB, publieAuxFinances])
      expect(servent("Ressources humaines")).toContain(bot);
    expect(servent("Ressources humaines")).not.toContain(deA);
    // Personne d'autre que l'administrateur ne lit cette liste.
    expect((await apprentissage(A).request("/admin/services")).status).toBe(
      403,
    );

    // Sans service : refusée. Une compétence ne devient pas commune par oubli.
    const sansService = await valider({ collegues: [collegePublic] });
    expect(sansService.status).toBe(400);
    expect(sansService.corps.code).toBe("apprentissage.service_required");
    // Un service qui n'est pas déclaré : refusée.
    const inconnu = await valider({
      collegues: [collegePublic],
      service: "Archives",
    });
    expect(inconnu.status).toBe(400);
    expect(inconnu.corps.code).toBe("apprentissage.service_unknown");
    // Le collègue IA privé de B ne sert pas les finances : refusée, et rien n'est écrit.
    const horsService = await valider({
      collegues: [collegePublic, deB],
      service: "Finances",
    });
    expect(horsService.status).toBe(400);
    expect(horsService.corps.code).toBe("skill.service_not_served");
    expect(horsService.corps.params).toEqual({
      service: "Finances",
      bot: `Recrutement de B ${suite}`,
    });
    expect(await enBase()).toEqual({ owner: financesA, service: null });

    // Au service des finances, sur le collègue IA public et sur celui de A : validée.
    const validee = await valider({
      collegues: [collegePublic, deA],
      service: "Finances",
    });
    expect(validee.status).toBe(200);
    expect(await enBase()).toEqual({ owner: null, service: "Finances" });
    // Le registre note le service choisi avec la validation.
    const lignes = await database
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.targetId, SKILL),
          sql`${auditEvents.payload} ->> 'change' = 'apprentissage_partage_valide'`,
        ),
      );
    expect(lignes.map((ligne) => ligne.payload)).toEqual([
      expect.objectContaining({
        service: "Finances",
        bots: [collegePublic, deA],
      }),
    ]);
  });

  test("essai à deux comptes : B, des ressources humaines, ne lit le texte ni dans la page des applications, ni dans le prompt d'aucun de ses collègues IA", async () => {
    // A, des finances, lit la compétence et ses consignes, avec son service.
    const deLaPageDeA = await page(A);
    expect(deLaPageDeA.lue?.instructions).toBe(CONSIGNE);
    expect(deLaPageDeA.lue?.service).toBe("Finances");
    expect(deLaPageDeA.lue?.instructionsWithheld).toBeUndefined();
    // Son tour la reçoit, par le collègue IA public comme par le sien.
    for (const bot of [collegePublic, deA])
      expect((await tour(financesA, bot)).consignes).toContain(CONSIGNE);

    // B ne la voit pas dans la page des applications : ni sa commande, ni son titre, ni ses consignes.
    const deLaPageDeB = await page(B);
    expect(deLaPageDeB.lue).toBeUndefined();
    expect(deLaPageDeB.texte).not.toContain(SKILL);
    expect(deLaPageDeB.texte).not.toContain(TITRE);
    expect(deLaPageDeB.texte).not.toContain(CONSIGNE);

    // Aucun collègue IA que B joint ne la lui donne, le public compris ; son menu `/` non plus.
    const siens = [
      ...(await profiles.list(B)),
      ...(await profiles.list(B, true)),
    ].map((bot) => bot.id);
    expect(siens).toContain(collegePublic);
    for (const bot of siens) {
      const deB = await tour(rhB, bot);
      expect(deB.commandes).not.toContain(SKILL);
      expect(deB.texte).not.toContain(CONSIGNE);
      expect(deB.consignes).toBeUndefined();
    }
    const menu = await routes(magasin, B).request(`/for/${collegePublic}`);
    expect(menu.status).toBe(200);
    const menuDeB = await menu.text();
    expect(menuDeB).not.toContain(SKILL);
    expect(menuDeB).not.toContain(CONSIGNE);

    /*
     * L'administrateur des ressources humaines garde la configuration : il voit la compétence et son
     * service, pas ses consignes. Son tour ne les reçoit pas non plus.
     */
    const deLAdmin = await page(ADMIN);
    expect(deLAdmin.lue).toMatchObject({
      instructions: "",
      instructionsWithheld: true,
      service: "Finances",
    });
    expect(deLAdmin.texte).not.toContain(CONSIGNE);
    const tourDeLAdmin = await tour(adminRH, collegePublic);
    expect(tourDeLAdmin.consignes).toBeUndefined();
    expect(tourDeLAdmin.texte).not.toContain(CONSIGNE);
  });

  test("une lecture des services qui casse ne rend pas la compétence, même à A", async () => {
    const sansAnnuaire = createPluginStore({
      brokerProvider: "composio",
      database,
      auditStore: createAuditStore(database),
      credentials: createCredentialStore(database),
      encryptionKey: KEY,
      policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
      declaredSourceServices: annuaire.declared,
      sourceServicesOf: async () => {
        throw new Error("annuaire illisible");
      },
      sourceGroupOfThread: groupScopeForThread(database, annuaire.declared),
    });
    const deLaPageDeA = await page(A, sansAnnuaire);
    expect(deLaPageDeA.lue).toBeUndefined();
    expect(deLaPageDeA.texte).not.toContain(CONSIGNE);
    expect(
      (await tour(financesA, collegePublic, SKILL, sansAnnuaire)).texte,
    ).not.toContain(CONSIGNE);
  });

  test("l'accord : l'administrateur ne pose la compétence que sur un collègue IA qui sert les finances", async () => {
    const asAdmin = routes(magasin, ADMIN);
    const poser = (agentId: string) =>
      asAdmin.request("/grants", json({ kind: "skill", ref: SKILL, agentId }));
    // Le collègue IA privé de B : refusé, et rien n'est posé.
    const refuse = await poser(deB);
    expect(refuse.status).toBe(403);
    expect(await refuse.json()).toMatchObject({
      code: "skill.service_not_served",
      params: { service: "Finances", bot: `Recrutement de B ${suite}` },
    });
    const [poseSurB] = await database
      .select({ ref: pluginGrants.ref })
      .from(pluginGrants)
      .where(and(eq(pluginGrants.agentId, deB), eq(pluginGrants.ref, SKILL)));
    expect(poseSurB).toBeUndefined();

    // Publié au groupe « Finances » : accepté. Il la donne au tour de A, pas à celui de B.
    expect((await poser(publieAuxFinances)).status).toBe(200);
    expect((await tour(financesA, publieAuxFinances)).consignes).toContain(
      CONSIGNE,
    );
    expect((await tour(rhB, publieAuxFinances)).texte).not.toContain(CONSIGNE);
  });

  test("les services sont relus à chaque appel : B passe aux finances, puis revient aux ressources humaines", async () => {
    expect(
      await annuaire.setByAdmin(rhB, adminRH, [
        "Finances",
        "Ressources humaines",
      ]),
    ).toBe("ok");
    expect((await page(B)).lue?.instructions).toBe(CONSIGNE);
    expect((await tour(rhB, collegePublic)).consignes).toContain(CONSIGNE);

    expect(
      await annuaire.setByAdmin(rhB, adminRH, ["Ressources humaines"]),
    ).toBe("ok");
    expect((await page(B)).lue).toBeUndefined();
    expect((await tour(rhB, collegePublic)).texte).not.toContain(CONSIGNE);
  });

  test("une compétence partagée commune va à tout le monde, B compris", async () => {
    const demande = await demander(
      COMMUNE,
      `Relances ${suite}`,
      CONSIGNE_COMMUNE,
    );
    const reponse = await apprentissage(ADMIN).request(
      `/admin/partages/${demande}/valider`,
      json({ collegues: [collegePublic, deB], service: null }),
    );
    expect(reponse.status).toBe(200);
    expect((await tour(rhB, collegePublic, COMMUNE)).consignes).toContain(
      CONSIGNE_COMMUNE,
    );
    expect((await page(B)).texte).toContain(CONSIGNE_COMMUNE);
  });

  test("témoin sans services : B lisait le texte de la compétence des finances", async () => {
    // `store` est le magasin du haut du fichier : aucun service déclaré.
    expect((await page(B, store)).lue?.instructions).toBe(CONSIGNE);
    expect((await tour(rhB, collegePublic, SKILL, store)).consignes).toContain(
      CONSIGNE,
    );
  });
});
