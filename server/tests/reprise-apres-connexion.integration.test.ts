// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readConnectPrompt } from "@openbot/shared/connect-prompt";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalContinuation,
  parseApprovalContinuation,
  withApprovalContext,
} from "../src/approvals/types";
import { createAuditStore } from "../src/audit";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agents,
  credentials,
  mcpServers,
  mcpTools,
  mcpUserCredentials,
  pluginGrants,
  userRoles,
  users,
  workItems,
} from "../src/db/schema";
import { catalogueEntry } from "../src/plugins/catalogue";
import { exchangeRefreshTokenOverHttp } from "../src/plugins/plugin-store/model";
import {
  createServerPluginStore,
  PluginRefusedError,
} from "../src/plugins/store";
import { grantedTools, REFUSAL_MARKER } from "../src/plugins/tools";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { startFakeLaSuite } from "./support/fake-lasuite";
import {
  demandesRetirees,
  demandesTranchees,
  reprisesEnFile,
} from "./support/reprises-en-file";

/**
 * #1046, troisième critère du « Terminé quand » : après le retour de connexion, la demande reprend
 * dans le même sujet, les lectures autorisées partent une seule fois, et toute écriture reste soumise
 * à sa validation.
 *
 * Le parcours d'une première connexion à Docs, côté serveur. La personne n'a jamais connecté Docs.
 * Dans un premier tour, le collègue IA lit la liste de ses documents et tente une création : la
 * lecture rend la carte « Connecter », la création est refusée avant toute carte de validation, et
 * rien ne part chez Docs. La personne se connecte. Le navigateur renvoie la conversation par un tour
 * neuf, dans le même sujet (`app/src/lib/copilot/carry-on.ts`, essayé par
 * `app/tests/reprise-apres-connexion.test.tsx`) : la lecture part une fois, avec son jeton, et la
 * création attend la carte de la personne. Rien n'est créé avant « Autoriser une fois », et une seule
 * fois après.
 *
 * Ce qui est réel : la base, le coffre, l'échange du jeton par HTTP, le transport `lasuite-docs`, la
 * porte d'approbation et ses demandes. Ce qui est simulé : Docs et son fournisseur d'identité, et le
 * modèle, dont les appels sont faits ici dans l'ordre où il les ferait.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const ENCRYPTION_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const serverId = "lasuite-docs";
const suite = randomUUID().slice(0, 8);
const botId = `reprise_connexion_bot_${suite}`;
/** N'a jamais connecté Docs avant ce fichier. */
const fannyId = `reprise_connexion_fanny_${suite}`;
const people = [fannyId];
const CLIENT = {
  clientId: `escouade-reprise-${suite}`,
  clientSecret: `secret-${suite}`,
};
const TOOLS = ["list_recent_documents", "create_document"] as const;

const NOTE = "ffffffff-1046-4046-8046-ffffffffffff";
const NOTE_TITLE = "Relevé de décisions du comité";
const SYNTHESE = {
  title: "Synthèse des décisions",
  content: "# Synthèse\n\n1. Le budget est reconduit.",
};
/** Le sujet de la conversation où la demande a été faite. */
const threadId = `reprise-connexion-${suite}`;
const REQUEST = "Liste mes documents Docs récents, puis rédige une synthèse.";

const fake = startFakeLaSuite({
  documents: [
    {
      id: NOTE,
      title: NOTE_TITLE,
      content: "# Comité\n\nLe budget est reconduit.",
      readers: ["fanny"],
      editors: ["fanny"],
    },
  ],
});
const CONFIGURATION = fake.environment();

const approvals = createApprovalStore(database);
const service = createApprovalService(approvals, undefined, undefined, {
  docsOrigin: fake.docsOrigin,
});
/** Les demandes que ce fichier a fait trancher : chacune a mis une reprise en file (#327). */
const decisions: string[] = [];

const store = createServerPluginStore({
  singleUser: false,
  brokerProvider: "composio",
  database,
  auditStore: createAuditStore(database),
  credentials: createCredentialStore(database),
  encryptionKey: ENCRYPTION_KEY,
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
  approvalGate: (candidate) => service.gate(candidate),
  exchangeRefreshToken: exchangeRefreshTokenOverHttp,
});

const environmentBefore: Record<string, string | undefined> = {};
let serverExisted = false;
let clientBefore: string | null = null;

/** Un tour du collègue IA dans le sujet de la demande : son run, et un identifiant par appel. */
function tour() {
  const runId = randomUUID();
  return (toolName: string, args: Record<string, unknown>) =>
    ({
      runId,
      threadId,
      toolCallId: randomUUID(),
      toolName: `mcp__${serverId}__${toolName}`,
      args,
      messages: [{ id: "demande", role: "user", content: REQUEST }],
      state: {},
      context: [],
      forwardedProps: {},
    }) satisfies ApprovalContinuation;
}

/** L'appel tel que le tour le fait : l'outil donné au collègue IA, dans le contexte de son appel. */
async function appeler(continuation: ApprovalContinuation): Promise<string> {
  const name = continuation.toolName.split("__")[2];
  const outil = (await grantedTools({ store, botId, actorId: fannyId })).find(
    (granted) => granted.ref === `${serverId}/${name}`,
  );
  if (!outil) throw new Error(`${name} absent`);
  return withApprovalContext(continuation, () =>
    outil.execute(continuation.args as Record<string, unknown>),
  );
}

/** La création telle que le magasin la fait, pour lire son refus ou sa suspension. */
const creer = (continuation: ApprovalContinuation) =>
  withApprovalContext(continuation, () =>
    store.callTool({
      ref: `${serverId}/create_document`,
      args: continuation.args as Record<string, unknown>,
      botId,
      actorId: fannyId,
    }),
  );

const settled = <T>(promise: Promise<T>) =>
  promise.then(
    (value) => ({ value, error: undefined as unknown }),
    (error: unknown) => ({ value: undefined, error }),
  );

async function coffreDe(userId: string) {
  return database
    .select({ id: credentials.id })
    .from(credentials)
    .where(
      and(
        eq(credentials.kind, "mcp_user_token"),
        eq(credentials.provider, serverId),
        eq(credentials.keyId, userId),
      ),
    );
}

beforeAll(async () => {
  for (const [key, value] of Object.entries(CONFIGURATION)) {
    environmentBefore[key] = process.env[key];
    process.env[key] = value;
  }
  environmentBefore.LASUITE_OIDC_SCOPES = process.env.LASUITE_OIDC_SCOPES;
  delete process.env.LASUITE_OIDC_SCOPES;

  await database
    .insert(agents)
    .values({ id: botId, name: botId, type: "remote_ag_ui", configuration: {} })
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
        effect: entry.writeTools?.includes(name) ? "write" : "read",
      })
      .onConflictDoNothing();
    await database
      .insert(pluginGrants)
      .values({ kind: "mcp", ref: `${serverId}/${name}`, agentId: botId })
      .onConflictDoNothing();
  }
  await store.registerOAuthClient({ serverId, client: CLIENT, by: fannyId });
});

afterAll(async () => {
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
    ...(await coffreDe(fannyId)),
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
  await database.delete(pluginGrants).where(eq(pluginGrants.agentId, botId));
  if (!serverExisted) {
    await database.delete(mcpTools).where(eq(mcpTools.serverId, serverId));
    await database.delete(mcpServers).where(eq(mcpServers.id, serverId));
  }
  // Chaque décision a mis une reprise en file, que ce fichier fait lui-même : elle est retirée (#327).
  const tranchees = await demandesTranchees(database, people);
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
  await database.$client.close();
  fake.stop();
  expect(tranchees).toEqual([...decisions].sort());
  expect(retirees).toEqual([]);
  expect(enFile).toEqual(tranchees);
  expect(laissees).toEqual([]);
  // Ni partage, ni suppression, ni modification d'un document existant.
  expect(fake.forbiddenRequests).toEqual([]);
});

describe("#1046 · première connexion à Docs depuis la conversation", () => {
  test("avant la connexion : la carte « Connecter », rien chez Docs, aucune carte de validation", async () => {
    const avant = {
      docs: fake.requests.length,
      idp: fake.tokenRequests.length,
    };
    const premier = tour();

    const lu = await appeler(premier("list_recent_documents", {}));
    expect(lu).toStartWith(`${REFUSAL_MARKER} [connect-app]`);
    expect(
      readConnectPrompt(lu.slice(REFUSAL_MARKER.length).trim()),
    ).toMatchObject({ serverId, title: "Docs", agentId: botId });
    expect(lu).not.toContain(NOTE_TITLE);

    const creation = premier("create_document", SYNTHESE);
    const { error } = await settled(creer(creation));
    expect(error).toBeInstanceOf(PluginRefusedError);
    expect(String(error)).toContain("You have not connected your Docs account");

    // Rien n'est parti : ni vers Docs, ni vers son fournisseur d'identité, et aucune carte.
    expect(fake.requests.length).toBe(avant.docs);
    expect(fake.tokenRequests.length).toBe(avant.idp);
    expect(await approvals.list(fannyId)).toEqual([]);
    expect(fake.created).toEqual([]);
  });

  test("après la connexion, le tour repris dans le même sujet : la lecture part une fois, la création attend sa carte", async () => {
    await store.recordConnection({
      serverId,
      userId: fannyId,
      refreshToken: fake.issueRefreshToken("fanny"),
      scope: "openid offline_access",
    });
    const avant = fake.requests.length;
    const repris = tour();

    // La lecture autorisée : une seule requête chez Docs, avec le jeton de Fanny.
    const lu = await appeler(repris("list_recent_documents", {}));
    expect(lu).not.toStartWith(REFUSAL_MARKER);
    expect(lu).toContain(NOTE_TITLE);
    const lectures = fake.requests.slice(avant);
    expect(lectures.map(({ method, owner }) => ({ method, owner }))).toEqual([
      { method: "GET", owner: "fanny" },
    ]);

    // L'écriture : suspendue sur une carte de la personne, dans le sujet de la demande. Seule la
    // vérification du même titre lit avant la carte ; rien n'est écrit.
    const creation = repris("create_document", SYNTHESE);
    const { error } = await settled(creer(creation));
    expect(error).toBeInstanceOf(HeadlessToolSuspension);
    expect(
      fake.requests.slice(avant).filter((request) => request.method !== "GET"),
    ).toEqual([]);
    expect(fake.created).toEqual([]);
    const demandes = await approvals.list(fannyId);
    expect(demandes).toHaveLength(1);
    const [demande] = demandes;
    if (!demande) throw new Error("La création n'a pas été soumise.");
    expect(demande).toMatchObject({
      status: "pending",
      action: {
        threadId,
        toolCallId: creation.toolCallId,
        toolRef: `${serverId}/create_document`,
        policy: { behaviour: "ask", source: "safety", closed: true },
      },
    });

    // « Autoriser une fois » : le document est créé, une seule fois.
    const decided = await service.decide(fannyId, demande.id, "allow_once");
    decisions.push(demande.id);
    expect(decided.status).toBe("approved");
    await service.resume(fannyId, demande.id, {
      validate: (action) =>
        service.validateReentry(action, () =>
          creer(parseApprovalContinuation(action.continuation)),
        ),
      execute: (action) =>
        creer(parseApprovalContinuation(action.continuation)),
      continue: async () => undefined,
    });
    expect(fake.created).toHaveLength(1);
    expect(fake.created[0]).toMatchObject({
      owner: "fanny",
      content: SYNTHESE.content,
      parentId: null,
    });
    expect(
      fake.requests.slice(avant).filter((request) => request.method === "POST"),
    ).toHaveLength(1);
  });
});
