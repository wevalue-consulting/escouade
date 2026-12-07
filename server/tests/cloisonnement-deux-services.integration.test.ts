// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * L'essai à deux comptes de la spec 17 (« Cloisonnement entre services », § 11), avec
 * `TEST_DATABASE_URL`.
 *
 * A est du service « Finances », B du service « Ressources humaines ». Chaque issue du découpage
 * ajoute ici son essai : B tente de lire ce que possède A, par chaque chemin, et n'obtient qu'un
 * refus ou rien, jamais l'objet. La notion de service n'existe pas encore dans le produit (issue 1
 * de la spec) : les deux comptes sont deux personnes de la même instance, ce qui est le cas le plus
 * large.
 *
 * Chemins réels : le vrai magasin de connecteurs, le vrai coffre, les vrais collègues IA d'équipe et
 * les vrais outils du tour (`grantedTools`, branché comme dans `index.ts`). Seuls Google (le point
 * de jetons et l'API de Drive) sont remplacés, par des fonctions qui notent ce qu'on leur présente.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readConnectPrompt } from "@openbot/shared/connect-prompt";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createAgentProfileStore } from "../src/agents/profile-store";
import { createAuditStore } from "../src/audit";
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
import { createPluginStore } from "../src/plugins/store";
import { grantedTools, REFUSAL_MARKER } from "../src/plugins/tools";
import {
  createTeamBots,
  TEAM_BOT_CONSENT_MARKER,
} from "../src/team-bots/team-bots";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
/** A, du service « Finances » : il publie un collègue IA d'équipe et a connecté son Drive. */
const financesA = `cloison-finances-a-${suite}`;
/** B, du service « Ressources humaines » : elle parle au collègue IA de A. */
const rhB = `cloison-rh-b-${suite}`;
/** 32 octets nuls en base64 : une vraie longueur de clé AES-256, pour le vrai coffre. */
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const CLIENT = { clientId: `drive-${suite}`, clientSecret: `secret-${suite}` };
const DRIVE = "google-drive";
const SEARCH = "search_files";
const REF = `${DRIVE}/${SEARCH}`;
const refreshTokenOf = (userId: string) => `rt-${userId}`;

/** Les jetons de rafraîchissement présentés au point de jetons de Google, dans l'ordre. */
const presented: string[] = [];
/** Les jetons d'accès avec lesquels un appel est parti vers l'API de Drive, dans l'ordre. */
const sentToDrive: string[] = [];

const store = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore: createAuditStore(database),
  credentials: createCredentialStore(database),
  encryptionKey: KEY,
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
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

/** Les outils du tour de `actorId` avec le collègue IA, tels que `index.ts` les construit. */
async function searchAs(actorId: string) {
  const tools = await grantedTools({
    store,
    botId: bot,
    actorId,
    credentialActorFor: teamBots.credentialActorFor(actorId, bot),
  });
  const search = tools.find((tool) => tool.ref === REF);
  if (!search)
    throw new Error("search_files n'est pas dans les outils du tour");
  const result = await search.execute({ query: "budget" });
  return typeof result === "string" ? result : result.text;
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
  for (const id of [financesA, rhB])
    await database.insert(users).values({
      id,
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
  await database.insert(mcpTools).values({
    serverId: DRIVE,
    name: SEARCH,
    vendorName: SEARCH,
    description: "Search files.",
    inputSchema: { type: "object", properties: { query: { type: "string" } } },
    effect: "read",
  });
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
  await teamBots.publish({ id: financesA, role: "user" }, bot, {
    audience: "team",
    emails: [],
    groups: [],
  });
  await connectDrive(financesA);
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
