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
import { OUTCOME_UNKNOWN } from "@openbot/shared/approval-outcomes";
import { readConnectPrompt } from "@openbot/shared/connect-prompt";
import { RECORDER_EXTENSION_ID } from "@openbot/shared/recorder-extension";
import { SIGN_IN_REFUSAL_CODES } from "@openbot/shared/sign-in-refusals";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, eq, inArray, isNotNull, like, sql } from "drizzle-orm";
import { EMPTY, Observable } from "rxjs";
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
  createGroupConversations,
  createGroupStore,
  GROUP_TURN_KIND,
} from "../src/channels/group";
import { createChannelStore } from "../src/channels/routes";
import { createRunSources } from "../src/channels/run-source";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { loadConfig, loadServerConfig } from "../src/config";
import { createCredentialStore, sealCredential } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  auditEvents,
  channelMemberships,
  channels,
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
import { createEcartDeLaPersonne, SansRole } from "../src/people/ecart";
import { createPeopleStore } from "../src/people/store";
import { createPluginStore } from "../src/plugins/store";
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
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { SESSION_LIFETIME_MS, testEnvironment } from "./support/environment";
import {
  type FakeAgent,
  type FakeProConnect,
  startFakeProConnect,
} from "./support/fake-proconnect";
import { createBootDatabase, startServer } from "./support/serveur-complet";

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
    args[12] = auditStore;
    args[33] = { recorder };
    return { auth, recorder, app: createApp(...args) };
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
    const reponses = createPersonResponseTick({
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
      const a = await personne("a");
      const reponseA = await reponseDe(a);
      const enPanne = createPersonResponseTick({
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

  describe("les tours de groupe", () => {
    let tours: string[] = [];
    const groupes = createGroupConversations({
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
        .select({ id: groupMessages.id })
        .from(groupMessages)
        .where(like(groupMessages.id, `${message}:%`));

    for (const { facon, ecarter } of FACONS)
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
          lastError:
            facon === "plus de rôle"
              ? "The person this turn runs for has no role on this deployment any more, so no Bot answered."
              : "The access of the person this turn runs for was removed, so no Bot answered.",
        });
      });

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
