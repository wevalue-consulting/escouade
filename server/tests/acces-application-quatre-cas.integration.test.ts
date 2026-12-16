// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  CONNECT_APP_MARKER,
  readConnectPrompt,
} from "@openbot/shared/connect-prompt";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createAuditStore } from "../src/audit";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agents,
  appAccessRequests,
  credentials,
  mcpServers,
  mcpTools,
  mcpUserCredentials,
  pluginGrants,
  userRoles,
  users,
} from "../src/db/schema";
import { appAccessTools } from "../src/plugins/app-access-tool";
import { catalogueEntry } from "../src/plugins/catalogue";
import { exchangeRefreshTokenOverHttp } from "../src/plugins/plugin-store/model";
import { createServerPluginStore } from "../src/plugins/store";
import { grantedTools, REFUSAL_MARKER } from "../src/plugins/tools";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { startFakeLaSuite } from "./support/fake-lasuite";

/**
 * #1046, deuxième critère : quatre raisons pour lesquelles un collègue IA ne lit pas Docs, et pour
 * chacune ce que reçoit le modèle et ce que la carte propose à la personne.
 *
 * 1. Le compte à connecter : un refus avec la carte, sans motif (« connect »), état `not_connected`.
 * 2. La session expirée chez le fournisseur d'identité (`invalid_grant`) : la connexion est révoquée,
 *    un refus avec la carte « reconnect », état `reconnect`.
 * 3. L'application non accordée au collègue IA : la carte de `show_app_access`, état `not_granted`,
 *    la demande à un administrateur (`grant`), aucun don, aucune reconnexion proposée.
 * 4. Le service indisponible : le point de jetons du fournisseur d'identité répond 503. Ni refus, ni
 *    carte, ni révocation ; le modèle lit que le service est indisponible, que la connexion n'a pas
 *    changé et qu'il faut redemander plus tard, sans reconnexion. Le service revenu, la même lecture
 *    aboutit sans rien reconnecter.
 *
 * Ce qui est réel : la base, le coffre, l'échange du jeton par HTTP, le transport `lasuite-docs`,
 * l'état d'accès calculé par le magasin. Ce qui est simulé : Docs et son fournisseur d'identité.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const ENCRYPTION_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const serverId = "lasuite-docs";
const suite = randomUUID().slice(0, 8);
/** Le collègue IA à qui Docs est donné. */
const botId = `quatre_cas_bot_${suite}`;
/** Un collègue IA à qui personne n'a donné Docs. */
const sansDocsBotId = `quatre_cas_sans_docs_${suite}`;
/** N'a jamais connecté Docs. */
const nouveauId = `quatre_cas_nouveau_${suite}`;
/** A connecté Docs ; sa session hors ligne expire chez le fournisseur d'identité. */
const expireId = `quatre_cas_expire_${suite}`;
/** A connecté Docs ; le fournisseur d'identité tombe en panne. */
const panneId = `quatre_cas_panne_${suite}`;
const people = [nouveauId, expireId, panneId];
const bots = [botId, sansDocsBotId];
const CLIENT = {
  clientId: `escouade-quatre-cas-${suite}`,
  clientSecret: `secret-${suite}`,
};
const TOOLS = ["read_document", "list_recent_documents"] as const;

const NOTE = "dddddddd-1046-4046-8046-dddddddddddd";
const SECRET = "Ordre du jour : le budget du service, à relire avant jeudi.";

const fake = startFakeLaSuite({
  documents: [
    {
      id: NOTE,
      title: "Ordre du jour du comité",
      content: `# Comité\n\n${SECRET}`,
      readers: ["expire", "panne"],
      editors: [],
    },
  ],
});
const CONFIGURATION = fake.environment();

const store = createServerPluginStore({
  singleUser: false,
  brokerProvider: "composio",
  database,
  auditStore: createAuditStore(database),
  credentials: createCredentialStore(database),
  encryptionKey: ENCRYPTION_KEY,
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
  exchangeRefreshToken: exchangeRefreshTokenOverHttp,
});

const environmentBefore: Record<string, string | undefined> = {};
let serverExisted = false;
let clientBefore: string | null = null;

/** Ce que le collègue IA lit en appelant `read_document`, comme dans un tour. */
async function lire(actorId: string): Promise<string> {
  const outil = (await grantedTools({ store, botId, actorId })).find(
    (granted) => granted.ref === `${serverId}/read_document`,
  );
  if (!outil) throw new Error("read_document absent");
  return outil.execute({ documentId: NOTE });
}

/** L'état de Docs pour cette personne sur ce collègue IA, tel que la carte le lit. */
async function etat(actorId: string, agentId = botId) {
  const inspected = await store.inspectApp({
    app: serverId,
    agentId,
    userId: actorId,
    composioConfigured: false,
  });
  if (!inspected) throw new Error("Docs introuvable");
  return inspected.access;
}

async function coffreDe(userId: string) {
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

const connecter = (userId: string, owner: string) =>
  store.recordConnection({
    serverId,
    userId,
    refreshToken: fake.issueRefreshToken(owner),
    scope: "openid offline_access",
  });

beforeAll(async () => {
  for (const [key, value] of Object.entries(CONFIGURATION)) {
    environmentBefore[key] = process.env[key];
    process.env[key] = value;
  }
  environmentBefore.LASUITE_OIDC_SCOPES = process.env.LASUITE_OIDC_SCOPES;
  delete process.env.LASUITE_OIDC_SCOPES;

  for (const id of bots)
    await database
      .insert(agents)
      .values({ id, name: id, type: "remote_ag_ui", configuration: {} })
      .onConflictDoNothing();
  for (const id of people)
    await database
      .insert(users)
      .values({
        id,
        email: `${id}@example.test`,
        name: id,
        emailVerified: true,
      })
      .onConflictDoNothing();
  await database
    .insert(userRoles)
    .values(people.map((userId) => ({ userId, role: "user" as const })));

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
      title: "Docs",
      vendor: "La Suite numérique",
      url: "https://docs.ailleurs.example/external_api/v1.0",
      provenance: "first-party",
    })
    .onConflictDoNothing();
  const entry = catalogueEntry(serverId);
  if (!entry) throw new Error("lasuite-docs absent du catalogue");
  for (const name of TOOLS) {
    await database
      .insert(mcpTools)
      .values({
        serverId,
        name,
        vendorName: name,
        description: name,
        inputSchema: {},
        effect: "read",
      })
      .onConflictDoNothing();
    await database
      .insert(pluginGrants)
      .values({ kind: "mcp", ref: `${serverId}/${name}`, agentId: botId })
      .onConflictDoNothing();
  }

  await store.registerOAuthClient({ serverId, client: CLIENT, by: panneId });
  await connecter(expireId, "expire");
  await connecter(panneId, "panne");
});

afterAll(async () => {
  fake.failTokenWith(null);
  for (const [key, value] of Object.entries(environmentBefore)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await database
    .delete(mcpUserCredentials)
    .where(
      and(
        eq(mcpUserCredentials.serverId, serverId),
        inArray(mcpUserCredentials.userId, people),
      ),
    );
  await database
    .update(mcpServers)
    .set({ credentialId: null })
    .where(eq(mcpServers.id, serverId));
  const mine = [
    ...(await coffreDe(expireId)),
    ...(await coffreDe(panneId)),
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
    if (survivor)
      await database
        .update(mcpServers)
        .set({ credentialId: clientBefore })
        .where(eq(mcpServers.id, serverId));
  }
  await database
    .delete(appAccessRequests)
    .where(inArray(appAccessRequests.agentId, bots));
  await database
    .delete(pluginGrants)
    .where(inArray(pluginGrants.agentId, bots));
  if (!serverExisted) {
    await database.delete(mcpTools).where(eq(mcpTools.serverId, serverId));
    await database.delete(mcpServers).where(eq(mcpServers.id, serverId));
  }
  await database.delete(agents).where(inArray(agents.id, bots));
  await database.delete(users).where(inArray(users.id, people));
  // Le pool fermé en dernier, après les requêtes de nettoyage (`database-pool-closing.test.ts`).
  await database.$client.close();
  fake.stop();
});

describe("#1046 : quatre raisons de ne pas lire Docs, quatre actions", () => {
  test("1. compte à connecter : la carte « Connecter », sans échange ni lecture", async () => {
    const avant = {
      docs: fake.requests.length,
      idp: fake.tokenRequests.length,
    };
    const said = await lire(nouveauId);
    expect(said).toStartWith(`${REFUSAL_MARKER} ${CONNECT_APP_MARKER}`);
    const prompt = readConnectPrompt(said.slice(REFUSAL_MARKER.length).trim());
    if (!prompt) throw new Error("La carte manque au refus.");
    expect(prompt).toMatchObject({ serverId, title: "Docs", agentId: botId });
    // Sans motif : un refus qui ne dit rien de plus se lit « connect ».
    expect(prompt.reason).toBeUndefined();
    expect(prompt.message).toBe(
      "You have not connected your Docs account. Connect it and ask again.",
    );
    expect(fake.tokenRequests.length).toBe(avant.idp);
    expect(fake.requests.length).toBe(avant.docs);
    expect((await etat(nouveauId)).state).toBe("not_connected");
  });

  test("2. session expirée : la connexion est révoquée et la carte dit « Reconnecter »", async () => {
    fake.expireRefreshTokensOf("expire");
    const said = await lire(expireId);
    expect(said).toStartWith(`${REFUSAL_MARKER} ${CONNECT_APP_MARKER}`);
    const prompt = readConnectPrompt(said.slice(REFUSAL_MARKER.length).trim());
    expect(prompt).toMatchObject({
      serverId,
      title: "Docs",
      agentId: botId,
      reason: "reconnect",
    });
    expect(prompt?.message).toContain("Reconnect it and ask again.");
    expect(said).not.toContain(SECRET);
    const coffre = await coffreDe(expireId);
    expect(coffre.length).toBeGreaterThan(0);
    expect(coffre.filter((row) => !row.revokedAt)).toEqual([]);
    expect((await etat(expireId)).state).toBe("reconnect");
  });

  test("3. application non accordée : la carte demande l'accès à un administrateur, rien n'est donné, aucune reconnexion", async () => {
    const [outil] = appAccessTools({
      store,
      botId: sansDocsBotId,
      actorId: panneId,
      composioConfigured: false,
    });
    if (!outil) throw new Error("show_app_access absent");
    const said = await outil.execute({ app: "Docs" });
    // Pas un refus : la réponse ordinaire de l'outil, que la conversation dessine en carte.
    expect(said.startsWith(REFUSAL_MARKER)).toBe(false);
    const prompt = readConnectPrompt(said);
    expect(prompt).toMatchObject({
      serverId,
      title: "Docs",
      agentId: sansDocsBotId,
      reason: "access",
      blocked: true,
    });
    expect(prompt?.message).toContain("you have not been granted it");
    expect(prompt?.message).toContain(
      "lets them ask an administrator to grant it to you",
    );
    expect(prompt?.message.toLowerCase()).not.toContain("reconnect");
    expect(prompt?.message).not.toContain("Connect");

    // La personne a bien connecté Docs : ce n'est pas son compte qui manque.
    const access = await etat(panneId, sansDocsBotId);
    expect(access).toMatchObject({
      state: "not_granted",
      requestKind: "grant",
      granted: false,
      request: null,
    });
    // Montrer la carte ne donne rien et ne demande rien.
    expect(
      await database
        .select({ ref: pluginGrants.ref })
        .from(pluginGrants)
        .where(eq(pluginGrants.agentId, sansDocsBotId)),
    ).toEqual([]);
    expect(
      await database
        .select({ id: appAccessRequests.id })
        .from(appAccessRequests)
        .where(eq(appAccessRequests.agentId, sansDocsBotId)),
    ).toEqual([]);
  });

  test("4. service indisponible : ni refus, ni carte, ni révocation ; redemander plus tard suffit", async () => {
    const avant = {
      docs: fake.requests.length,
      idp: fake.tokenRequests.length,
    };
    fake.failTokenWith(503);
    let said: string;
    try {
      said = await lire(panneId);
    } finally {
      fake.failTokenWith(null);
    }
    // Un échec, pas un refus : la conversation ne le dessine pas comme une limite qui tient.
    expect(said).toStartWith("That tool could not be called");
    expect(said).not.toContain(REFUSAL_MARKER);
    expect(said).not.toContain(CONNECT_APP_MARKER);
    // Le service est dit indisponible, la connexion intacte, et l'action est d'attendre.
    expect(said).toContain("unavailable right now (503)");
    expect(said).toContain("The connection itself is unchanged");
    expect(said).toContain(
      "ask again in a few minutes, or ask an admin if it keeps happening",
    );
    expect(said).toContain("Reconnecting would not help");
    expect(said).not.toContain("would not renew");
    expect(said).not.toContain(SECRET);
    // Un seul échange, refusé ; aucune requête à Docs.
    expect(fake.tokenRequests.length).toBe(avant.idp + 1);
    expect(fake.requests.length).toBe(avant.docs);
    // Rien n'est révoqué : l'état reste « prêt », sans bouton à presser.
    const coffre = await coffreDe(panneId);
    expect(coffre.length).toBe(1);
    expect(coffre[0]?.revokedAt).toBeNull();
    expect((await etat(panneId)).state).toBe("ready");

    // Le service revenu, la même lecture aboutit, sans reconnexion.
    const relu = await lire(panneId);
    expect(relu).toContain(SECRET);
    expect(await coffreDe(panneId)).toHaveLength(1);
  });
});
