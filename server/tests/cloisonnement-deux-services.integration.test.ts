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
 * Chemins réels : le vrai magasin de connecteurs, le vrai coffre, les vrais collègues IA d'équipe,
 * les vrais outils du tour (`grantedTools`) et la vraie exécution d'une action validée
 * (`createApprovedActionExecutor`), branchés comme dans `index.ts`. Seuls Google (le point de
 * jetons et l'API de Drive) sont remplacés, par des fonctions qui notent ce qu'on leur présente.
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
import { readConnectPrompt } from "@openbot/shared/connect-prompt";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createAgentProfileStore } from "../src/agents/profile-store";
import { createApp } from "../src/app";
import {
  type ApprovedActionDependencies,
  createApprovedActionExecutor,
} from "../src/approvals/execute";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalContinuation,
  withApprovalContext,
} from "../src/approvals/types";
import { createAuditStore, PERSON_INITIATOR } from "../src/audit";
import { loadConfig, loadServerConfig } from "../src/config";
import { createCredentialStore, sealCredential } from "../src/credentials";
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
} from "../src/db/schema";
import { declareServices } from "../src/identity/service-declaration";
import { createServiceDirectory } from "../src/identity/services";
import { createPeopleStore } from "../src/people/store";
import { createPluginStore } from "../src/plugins/store";
import { grantedTools, REFUSAL_MARKER } from "../src/plugins/tools";
import {
  createTeamBots,
  TEAM_BOT_CONSENT_MARKER,
} from "../src/team-bots/team-bots";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";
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
