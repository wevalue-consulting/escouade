// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  notDoneOnRecheck,
  OUTCOME_UNKNOWN,
  outcomeForPerson,
} from "@openbot/shared/approval-outcomes";
import { readConnectPrompt } from "@openbot/shared/connect-prompt";
import {
  CREATION_PEUT_ETRE_FAITE,
  PARENT_ILLISIBLE,
  PARENT_NON_RELU,
  PARTAGE_PARENT_CHANGE,
} from "@openbot/shared/lasuite-docs";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import type { TurnRunner } from "@openbot/toolkit/run-turn";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { createApprovedActionExecutor } from "../src/approvals/execute";
import {
  createApprovalResumeTick,
  RESUME_CUT_OFF_LINE,
} from "../src/approvals/resume-sweep";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  ApprovalAlreadyAnsweredError,
  type ApprovalContinuation,
  ApprovalRefusedError,
  approvalPreview,
  parseApprovalContinuation,
  withApprovalContext,
} from "../src/approvals/types";
import { createAuditStore } from "../src/audit";
import type { ChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createThreadRoutes } from "../src/channels/thread-routes";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  auditEvents,
  channelAgents,
  channelMemberships,
  channels,
  channelThreads,
  credentials,
  mcpServers,
  mcpTools,
  mcpUserCredentials,
  pluginGrants,
  threadDocsReads,
  userRoles,
  users,
  workItems,
} from "../src/db/schema";
import { approvalFields, shownWholeInChat } from "../src/delivery/opentag";
import { createServiceDirectory } from "../src/identity/services";
import { catalogueEntry } from "../src/plugins/catalogue";
import {
  refusDocumentHomonyme,
  VERIFICATION_TITRE_PARTIELLE,
} from "../src/plugins/lasuite-docs";
import { exchangeRefreshTokenOverHttp } from "../src/plugins/plugin-store/model";
import {
  createServerPluginStore,
  PluginRefusedError,
} from "../src/plugins/store";
import {
  grantedTools,
  REFUSAL_MARKER,
  vendorAnswer,
} from "../src/plugins/tools";
import type { ResponsibilityStore } from "../src/responsibilities/types";
import { createTeamBots } from "../src/team-bots/team-bots";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { startFakeLaSuite } from "./support/fake-lasuite";
import {
  demandesRetirees,
  demandesTranchees,
  reprisesEnFile,
} from "./support/reprises-en-file";
import {
  TRANSCRIPTS,
  TRANSCRIPTS_TITRE,
  VISIO_NOMMEE,
  VISIO_NOMMEE_TITRE,
} from "./support/transcriptions-docs";

/**
 * Docs (La Suite) de bout en bout dans le magasin de connecteurs, contre une vraie base, un faux
 * Docs et un faux fournisseur d'identité qui tournent sur la machine.
 *
 * Ce qui est réel : la configuration La Suite lue dans l'environnement, le coffre chiffré, le choix
 * du jeton de la personne qui demande, l'échange du jeton de rafraîchissement par HTTP et sa
 * rotation, le transport `lasuite-docs` choisi par le registre, la porte d'approbation et sa base,
 * l'audit. Ce qui est simulé : Docs et le fournisseur d'identité, dont les adresses sont celles de la
 * configuration (en http, admis par `MCP_ALLOWED_HOSTS` comme pour la pile de test locale).
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const ENCRYPTION_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const serverId = "lasuite-docs";
const suite = randomUUID().slice(0, 8);
const botId = `docs_bot_${suite}`;
const aliceId = `docs_alice_${suite}`;
const brunoId = `docs_bruno_${suite}`;
/** Une personne dont le jeton de rafraîchissement n'est plus admis par le fournisseur d'identité. */
const denisId = `docs_denis_${suite}`;
const caroleId = `docs_carole_${suite}`;
/** #1418 : une personne dont la session hors ligne expire chez le fournisseur d'identité. */
const emileId = `docs_emile_${suite}`;
const people = [aliceId, brunoId, denisId, caroleId, emileId];
const CLIENT = {
  clientId: `escouade-${suite}`,
  clientSecret: `secret-${suite}`,
};
const TOOLS = [
  "search_documents",
  "list_recent_documents",
  "read_document",
  "list_child_documents",
  "create_document",
] as const;

const ALICE_NOTE = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const BRUNO_NOTE = "bbbbbbbb-1111-4111-8111-bbbbbbbbbbbb";
/** #73 : un parent que trois personnes ouvrent, et toute personne connectée qui a le lien. */
const SHARED_PARENT = "cccccccc-1111-4111-8111-cccccccccccc";
/** #73 : un parent qu'Alice lit sans pouvoir y créer. */
const READ_ONLY_PARENT = "cccccccc-2222-4222-8222-cccccccccccc";
/** #73 : un parent dont le titre ressemble à un secret, que la carte masquerait. */
const SECRET_TITLED_PARENT = "cccccccc-3333-4333-8333-cccccccccccc";
const ALICE_SECRET = "Budget : 120 000 euros, confidentiel jusqu'au comité.";

const fake = startFakeLaSuite({
  documents: [
    {
      id: ALICE_NOTE,
      title: "Note de cadrage - Projet Pivot",
      content: `# Cadrage\n\n${ALICE_SECRET}`,
      readers: ["alice"],
      editors: ["alice"],
    },
    {
      id: BRUNO_NOTE,
      title: "Planning des congés",
      content: "Posez vos congés avant vendredi.",
      readers: ["bruno"],
      editors: ["bruno"],
    },
    {
      id: SHARED_PARENT,
      title: "Comptes rendus de la direction",
      content: "",
      readers: ["alice", "bruno", "carole"],
      editors: ["alice"],
      linkReach: "authenticated",
    },
    {
      id: READ_ONLY_PARENT,
      title: "Procédures",
      content: "",
      readers: ["alice"],
      editors: [],
    },
    {
      id: SECRET_TITLED_PARENT,
      title: "Accès : token: 8f2b1c9d",
      content: "",
      readers: ["alice"],
      editors: ["alice"],
    },
  ],
});
const CONFIGURATION = fake.environment();

/** Les adresses d'échange que le code a demandées. */
const tokenUrls: string[] = [];

const approvals = createApprovalStore(database);
const service = createApprovalService(approvals, undefined, undefined, {
  docsOrigin: fake.docsOrigin,
});
/** Les demandes que ce fichier a fait trancher : chacune a mis une reprise en file (#327). */
const decisions: string[] = [];
async function autoriserUneFois(owner: string, id: string) {
  const decided = await service.decide(owner, id, "allow_once");
  decisions.push(id);
  return decided;
}

const services = createServiceDirectory(database, ["A", "B"], false);
const store = createServerPluginStore({
  singleUser: false,
  unaskedOwnAccount: createTeamBots({
    database,
    connectedServers: async () => new Set([serverId]),
  }).unaskedOwnAccount,
  declaredSourceServices: services.declared,
  sourceServicesOf: services.servicesOf,
  brokerProvider: "composio",
  database,
  auditStore: createAuditStore(database),
  credentials: createCredentialStore(database),
  encryptionKey: ENCRYPTION_KEY,
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
  approvalGate: (candidate) => service.gate(candidate),
  // Aucun `callVendor` : le transport est celui que le registre choisit pour l'entrée.
  exchangeRefreshToken: (input) => {
    tokenUrls.push(input.tokenUrl);
    return exchangeRefreshTokenOverHttp(input);
  },
});

/**
 * L'exécuteur de production d'une action validée, sur ce service et ce magasin : la reprise d'une
 * création le prend, comme le serveur.
 */
function executeurValide(
  gate: Parameters<typeof createApprovedActionExecutor>[0]["gate"],
  magasin: { callTool: typeof store.callTool },
) {
  return createApprovedActionExecutor({
    sourceFor: async () => true,
    gate,
    computerTools: async () => [],
    hostTools: () => [],
    callTool: (input) => magasin.callTool(input),
    credentialActorFor: async (id) => id,
    spendOneTimeConsent: async () => undefined,
    coordinationCall: async () => null,
    answer: vendorAnswer,
    privateShareToolRef: "bot/private_share",
    refusalMarker: REFUSAL_MARKER,
    personInitiator: { kind: "person" },
  });
}

const environmentBefore: Record<string, string | undefined> = {};
let serverExisted = false;
let clientBefore: string | null = null;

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

function inConversation(
  toolName: string,
  args: Record<string, unknown>,
  threadId = `docs-${suite}-${randomUUID()}`,
): ApprovalContinuation {
  return {
    runId: randomUUID(),
    threadId,
    toolCallId: randomUUID(),
    toolName: `mcp__${serverId}__${toolName}`,
    args,
    messages: [
      { id: "u1", role: "user", content: "Rédige le compte rendu dans Docs." },
    ],
    state: {},
    context: [],
    forwardedProps: {},
  };
}

/** La conversation où une création a été validée, pour demander la suivante dans la même. */
let approvedThreadId: string | undefined;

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

const REPORT = {
  title: "Compte rendu Pivot",
  content: "# Compte rendu\n\nDécision : lancer le pilote en janvier 2027.",
};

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
  for (const id of people) {
    await database
      .insert(users)
      .values({
        id,
        email: `${id}@example.test`,
        name: id,
        emailVerified: true,
        groups: ["A"],
      })
      .onConflictDoNothing();
  }

  await database
    .insert(userRoles)
    .values(people.map((userId) => ({ userId, role: "user" as const })));
  await database.insert(agentProfiles).values({
    agentId: botId,
    title: "Collègue",
    roleDescription: "Essai",
    avatarSeed: botId,
    visibility: "public",
  });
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
      // Une adresse gardée en base qui n'est pas celle de la configuration : elle ne doit jamais
      // être appelée.
      url: "https://docs.ailleurs.example/external_api/v1.0",
      provenance: "first-party",
    })
    .onConflictDoNothing();

  const entry = catalogueEntry(serverId);
  if (!entry) throw new Error("lasuite-docs is not in the catalogue");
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
    scope: "openid offline_access",
  });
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
    ...(await vaultRowsOf(aliceId)),
    ...(await vaultRowsOf(brunoId)),
    ...(await vaultRowsOf(denisId)),
    ...(await vaultRowsOf(emileId)),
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
  await database.delete(pluginGrants).where(eq(pluginGrants.agentId, botId));
  if (!serverExisted) {
    await database.delete(mcpTools).where(eq(mcpTools.serverId, serverId));
    await database.delete(mcpServers).where(eq(mcpServers.id, serverId));
  }
  /*
   * Chaque décision met en file une reprise (`approval.resume`), que ce fichier fait
   * lui-même par `service.resume` : la file garderait des éléments qui ne mènent plus à rien, et
   * qu'une autre suite prendrait avant les siens (#327, comme Fichiers dans la PR 318). Ce qui reste
   * est relu par les demandes du fichier, avant que la suppression des personnes ne les emporte.
   */
  const tranchees = await demandesTranchees(database, people);
  /*
   * Une demande retirée met aussi sa reprise en file, sans décision (#355). « Demander avant les
   * modifications » coupé plus bas n'en retire aucune : il ne vise pas les créations, toujours
   * soumises.
   */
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
  // La base voit les décisions que le fichier a prises, chacune a mis sa reprise en file (la
  // dernière vérification porte donc sur quelque chose), et aucune n'y reste.
  expect(tranchees).toEqual([...decisions].sort());
  expect(retirees).toEqual([]);
  expect(enFile).toEqual(tranchees);
  expect(laissees).toEqual([]);
  // Aucun chemin que le connecteur n'écrit pas : ni partage, ni suppression, ni modification.
  expect(fake.forbiddenRequests).toEqual([]);
});

describe("chacun ses documents, avec son propre jeton", () => {
  test("une personne qui n'a pas connecté son compte est refusée avant le réseau", async () => {
    const before = {
      docs: fake.requests.length,
      idp: fake.tokenRequests.length,
    };
    const { error } = await settled(call(brunoId, "list_recent_documents"));
    expect(error).toBeInstanceOf(PluginRefusedError);
    expect(fake.tokenRequests.length).toBe(before.idp);
    expect(fake.requests.length).toBe(before.docs);
  });

  test("Alice cherche et lit ses documents, avec son jeton, à l'adresse de la configuration", async () => {
    const found = await call(aliceId, "search_documents", { query: "cadrage" });
    expect(found.isError).toBe(false);
    expect(found.text).toContain("Note de cadrage - Projet Pivot");
    expect(found.text).not.toContain("Planning des congés");
    expect(tokenUrls.at(-1)).toBe(CONFIGURATION.LASUITE_OIDC_TOKEN_URL);
    const exchange = fake.tokenRequests.at(-1);
    expect(exchange?.get("client_id")).toBe(CLIENT.clientId);
    expect(exchange?.get("refresh_token")).toStartWith("refresh-alice-");
    expect(fake.requests.at(-1)?.owner).toBe("alice");

    const read = await call(aliceId, "read_document", {
      documentId: ALICE_NOTE,
    });
    expect(read.isError).toBe(false);
    expect(read.text).toContain(ALICE_SECRET);
    expect(read.text).not.toMatch(/access-|refresh-/);
  });

  test("Bruno, une fois connecté, lit les siens et jamais ceux d'Alice", async () => {
    await store.recordConnection({
      serverId,
      userId: brunoId,
      refreshToken: fake.issueRefreshToken("bruno"),
      scope: "openid offline_access",
    });
    const listed = await call(brunoId, "list_recent_documents");
    expect(listed.text).toContain("Planning des congés");
    expect(listed.text).not.toContain("Note de cadrage");
    const crossed = await call(brunoId, "read_document", {
      documentId: ALICE_NOTE,
    });
    expect(crossed.isError).toBe(true);
    expect(crossed.text).not.toContain(ALICE_SECRET);
  });

  test("le jeton de rafraîchissement tourne, et le nouveau est gardé chiffré", async () => {
    const first = await call(aliceId, "list_recent_documents");
    const presentedFirst = fake.tokenRequests.at(-1)?.get("refresh_token");
    const second = await call(aliceId, "list_recent_documents");
    const presentedSecond = fake.tokenRequests.at(-1)?.get("refresh_token");
    expect(first.isError).toBe(false);
    expect(second.isError).toBe(false);
    expect(presentedSecond).not.toBe(presentedFirst);
    expect(
      (await vaultRowsOf(aliceId)).filter((row) => row.revokedAt === null),
    ).toHaveLength(1);
  });

  test("un appel qui nommerait le compte d'une autre personne est refusé avant le réseau", async () => {
    const before = {
      docs: fake.requests.length,
      idp: fake.tokenRequests.length,
    };
    const { error } = await settled(
      call(
        brunoId,
        "list_recent_documents",
        {},
        { credentialActorId: aliceId },
      ),
    );
    expect(error).toBeInstanceOf(PluginRefusedError);
    expect(fake.tokenRequests.length).toBe(before.idp);
    expect(fake.requests.length).toBe(before.docs);
  });

  test("l'audit garde qui, quoi et les identifiants, jamais le contenu ni le jeton", async () => {
    await call(aliceId, "read_document", { documentId: ALICE_NOTE });
    const rows = (await trail()).filter(
      (row) =>
        row.eventType === "mcp.call_succeeded" &&
        (row.payload as { tool?: string }).tool === "read_document",
    );
    expect(rows.at(-1)?.payload).toMatchObject({
      actor: aliceId,
      server: serverId,
      tool: "read_document",
      effect: "read",
      identifiers: { documentId: ALICE_NOTE },
    });
    for (const row of await trail()) {
      const written = JSON.stringify(row.payload);
      expect(written).not.toContain(ALICE_SECRET);
      expect(written).not.toMatch(
        /access-alice|refresh-alice|access-bruno|refresh-bruno/,
      );
    }
  });

  function fixtureDocs() {
    const threadId = randomUUID();
    const channelId = randomUUID();
    const documentId = randomUUID();
    const doc = {
      id: documentId,
      title: VISIO_NOMMEE_TITRE,
      content: VISIO_NOMMEE,
      readers: ["alice"],
      editors: [],
    };
    fake.documents.set(documentId, doc);
    const read = inConversation(
      "read_document",
      { documentId, fromPassage: 2 },
      threadId,
    );
    const path = `/${threadId}/docs-transcripts`;
    const route = (actor: string, url: string) =>
      createThreadRoutes(
        createThreadIdentity("docs"),
        async (ctx, next) => {
          ctx.set("actor", {
            id: actor,
            email: "test@example.invalid",
            role: "user",
          });
          await next();
        },
        undefined,
        store.docsTranscripts,
      ).request(url);
    const open = (id = read.toolCallId, actor = aliceId) =>
      route(actor, `${path}/${id}`);
    return {
      threadId,
      channelId,
      documentId,
      doc,
      read,
      open,
      list: () => route(aliceId, path),
    };
  }
  async function withTranscript(
    check: (f: ReturnType<typeof fixtureDocs>) => Promise<void>,
  ) {
    const fixture = fixtureDocs();
    const { channelId, threadId, documentId } = fixture;
    await database
      .insert(channels)
      .values({ id: channelId, name: "Réunion", description: "" });
    try {
      await database
        .insert(channelAgents)
        .values({ channelId, agentId: botId });
      await database
        .insert(channelMemberships)
        .values({ channelId, userId: aliceId });
      await database
        .insert(channelThreads)
        .values({ channelId, userId: aliceId, threadId });
      await check(fixture);
    } finally {
      fake.documents.delete(documentId);
      await database.delete(channels).where(eq(channels.id, channelId));
    }
    expect(
      await database
        .select()
        .from(threadDocsReads)
        .where(eq(threadDocsReads.threadId, threadId)),
    ).toHaveLength(0);
  }

  test("#1327 · Visio, seul le passage lu est accessible, sans horaire et sous réserve du texte inchangé", async () => {
    await withTranscript(async ({ doc, read, threadId, open, list }) => {
      await callIn(
        aliceId,
        inConversation("read_document", { documentId: ALICE_NOTE }, threadId),
      );
      expect(await (await list()).json()).toEqual({
        sources: [],
      });
      const answer = await callIn(aliceId, read);
      expect(answer.isError).toBe(false);
      expect(answer.text).toContain("[2]");
      const requests = fake.requests.length;
      const index = await list();
      expect(index.headers.get("cache-control")).toContain("no-store");
      expect(await index.json()).toEqual({
        sources: [{ toolCallId: read.toolCallId, hasTimestamps: false }],
      });
      expect((await open(randomUUID())).status).toBe(404);
      expect((await open(read.toolCallId, brunoId)).status).toBe(404);
      expect(fake.requests.length).toBe(requests);
      const stored = await database
        .select()
        .from(threadDocsReads)
        .where(eq(threadDocsReads.threadId, threadId));
      expect(JSON.stringify(stored)).not.toMatch(
        /Bruno|Alice|Carnot|refresh-|access-|mobilités/,
      );
      const fresh = await open();
      expect(fresh.status).toBe(200);
      expect(fresh.headers.get("cache-control")).toContain("no-store");
      const source = (await fresh.json()) as {
        title: string;
        passages: unknown[];
      };
      expect(source.title).toBe(VISIO_NOMMEE_TITRE);
      expect(source.passages[0]).toMatchObject({
        number: 2,
        speaker: "Bruno Lefèvre",
        time: null,
      });
      expect(JSON.stringify(source)).not.toContain("place Carnot");
      expect(fake.requests.length).toBe(requests + 1);
      doc.content = VISIO_NOMMEE.replace("place Carnot", "place de la Gare");
      const changed = await open();
      expect(changed.status).toBe(409);
      expect(await changed.text()).toBe("");
    });
  });
  test("#1327 · Transcripts, seuls les passages effectivement lus donnent un raccourci horaire", async () => {
    await withTranscript(async ({ doc, threadId, documentId, open, list }) => {
      doc.content = `${TRANSCRIPTS}\nNote ajoutée après la réunion.`;
      doc.title = TRANSCRIPTS_TITRE;
      const timed = inConversation("read_document", { documentId }, threadId);
      await callIn(aliceId, timed);
      const note = inConversation(
        "read_document",
        { documentId, fromPassage: 7 },
        threadId,
      );
      await callIn(aliceId, note);
      expect(await (await list()).json()).toEqual({
        sources: [
          { toolCallId: timed.toolCallId, hasTimestamps: true },
          { toolCallId: note.toolCallId, hasTimestamps: false },
        ],
      });
      expect(await (await open(timed.toolCallId)).json()).toMatchObject({
        title: TRANSCRIPTS_TITRE,
        passages: expect.arrayContaining([
          {
            number: 5,
            time: "01:02:05",
            speaker: "Participant 2",
            text: "Je vous rappelle si une pièce manque.",
          },
        ]),
      });
    });
  });
  /*
   * #1338. La route ne relit qu'une preuve de la portée actuelle, mais la portée peut changer entre
   * ce filtre et l'ouverture du jeton (nouvelle connexion, collègue retiré). Ce refus vient avant
   * Docs : c'est un refus au registre, pas un échec de l'appel.
   */
  test("#1338 · une relecture dont la portée a changé est un refus au registre, sans échec ni appel à Docs", async () => {
    await withTranscript(async ({ documentId, read, threadId, list }) => {
      await callIn(aliceId, read);
      expect(await (await list()).json()).toEqual({
        sources: [{ toolCallId: read.toolCallId, hasTimestamps: false }],
      });
      const lignes = async (eventType: string, refusal?: string) =>
        (await trail()).filter(
          (row) =>
            row.eventType === eventType &&
            (row.payload as { tool?: string }).tool === "read_document" &&
            (refusal === undefined ||
              (row.payload as { refusal?: string }).refusal === refusal),
        ).length;
      const avant = {
        echecs: await lignes("mcp.call_failed"),
        refus: await lignes("mcp.call_rejected", "docs_scope_changed"),
        docs: fake.requests.length,
      };
      let recu = false;
      const { error } = await settled(
        store.callTool({
          ref: `${serverId}/read_document`,
          args: { documentId },
          botId,
          actorId: aliceId,
          threadId,
          reviewDocs: {
            scope: "portee-d-avant-la-nouvelle-connexion",
            receive: () => {
              recu = true;
            },
          },
        }),
      );
      expect(error).toBeInstanceOf(PluginRefusedError);
      expect((error as Error).message).toBe(
        "Cette transcription n’est plus disponible.",
      );
      expect(recu).toBe(false);
      expect(fake.requests.length).toBe(avant.docs);
      expect(await lignes("mcp.call_failed")).toBe(avant.echecs);
      expect(await lignes("mcp.call_rejected", "docs_scope_changed")).toBe(
        avant.refus + 1,
      );
    });
  });

  test("#1327 · une preuve qui ne s'enregistre pas laisse la lecture réussie, sans échec au registre", async () => {
    await withTranscript(async ({ read, threadId, list }) => {
      const failed = async () =>
        (await trail()).filter(
          (row) =>
            row.eventType === "mcp.call_failed" &&
            (row.payload as { tool?: string }).tool === "read_document",
        ).length;
      const before = await failed();
      // La base refuse la preuve de ce seul fil, comme une panne au moment de l'écrire.
      const fonction = `refuse_preuve_${randomUUID().replaceAll("-", "")}`;
      await database.execute(
        sql.raw(`CREATE FUNCTION ${fonction}() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            IF NEW.thread_id = '${threadId}' THEN RAISE EXCEPTION 'preuve refusée'; END IF;
            RETURN NEW;
          END $$`),
      );
      try {
        await database.execute(
          sql.raw(
            `CREATE TRIGGER ${fonction} BEFORE INSERT OR UPDATE ON thread_docs_reads FOR EACH ROW EXECUTE FUNCTION ${fonction}()`,
          ),
        );
        const answer = await callIn(aliceId, read);
        expect(answer.isError).toBe(false);
        expect(answer.text).toContain("[2]");
      } finally {
        await database.execute(
          sql.raw(`DROP TRIGGER IF EXISTS ${fonction} ON thread_docs_reads`),
        );
        await database.execute(
          sql.raw(`DROP FUNCTION IF EXISTS ${fonction}()`),
        );
      }
      expect(await failed()).toBe(before);
      expect(await (await list()).json()).toEqual({ sources: [] });
    });
  });
  test("#1327 · la relecture vérifie le document, le service, le collègue, la conversation et le compte actuels", async () => {
    await withTranscript(async ({ doc, read, channelId, open, list }) => {
      await callIn(aliceId, read);
      doc.readers = [];
      const denied = await open();
      expect(denied.status).toBe(404);
      expect(await denied.text()).toBe("");
      doc.readers = ["alice"];
      const beforeServiceChange = fake.requests.length;
      await database
        .update(users)
        .set({ groups: ["B"] })
        .where(eq(users.id, aliceId));
      expect((await open()).status).toBe(404);
      await database
        .update(users)
        .set({ groups: ["A"] })
        .where(eq(users.id, aliceId));
      await database
        .update(agentProfiles)
        .set({ deletedAt: new Date() })
        .where(eq(agentProfiles.agentId, botId));
      expect((await open()).status).toBe(404);
      await database
        .update(agentProfiles)
        .set({ deletedAt: null })
        .where(eq(agentProfiles.agentId, botId));
      expect(fake.requests.length).toBe(beforeServiceChange);
      await database
        .insert(channelMemberships)
        .values({ channelId, userId: brunoId });
      const before = fake.requests.length;
      expect((await open()).status).toBe(404);
      expect(fake.requests.length).toBe(before);
      await database
        .delete(channelMemberships)
        .where(
          and(
            eq(channelMemberships.channelId, channelId),
            eq(channelMemberships.userId, brunoId),
          ),
        );
      expect((await open()).status).toBe(200);
      // Même personne, nouvelle connexion. La preuve ne se transporte pas.
      await store.recordConnection({
        serverId,
        userId: aliceId,
        refreshToken: fake.issueRefreshToken("alice"),
        scope: "openid offline_access",
      });
      const connected = fake.requests.length;
      expect((await open()).status).toBe(404);
      expect(await (await list()).json()).toEqual({
        sources: [],
      });
      expect(fake.requests.length).toBe(connected);
    });
  });

  test("sans configuration, le connecteur se ferme avant le réseau", async () => {
    const before = {
      docs: fake.requests.length,
      idp: fake.tokenRequests.length,
    };
    const saved = process.env.LASUITE_DOCS_URL;
    delete process.env.LASUITE_DOCS_URL;
    try {
      const { value, error } = await settled(
        call(aliceId, "list_recent_documents"),
      );
      const said = error instanceof Error ? error.message : (value?.text ?? "");
      expect(error !== undefined || value?.isError === true).toBe(true);
      expect(said).toContain("LASUITE_DOCS_URL");
    } finally {
      process.env.LASUITE_DOCS_URL = saved;
    }
    expect(fake.tokenRequests.length).toBe(before.idp);
    expect(fake.requests.length).toBe(before.docs);
  });
});

describe("créer un document passe par la personne, à chaque fois", () => {
  test("suspendu tant que la personne n'a pas validé, créé après « Autoriser une fois »", async () => {
    const continuation = inConversation("create_document", REPORT);
    approvedThreadId = continuation.threadId;
    const before = {
      docs: fake.requests.length,
      idp: fake.tokenRequests.length,
    };
    const { error } = await settled(callIn(aliceId, continuation));
    expect(error).toBeInstanceOf(HeadlessToolSuspension);
    // #1413 : avant la carte, une seule lecture, avec le jeton d'Alice : les documents de premier
    // niveau qu'elle a créés, pour y chercher le même titre. Le titre n'y est pas envoyé. Rien de créé.
    expect(fake.tokenRequests.length).toBe(before.idp + 1);
    expect(
      fake.requests
        .slice(before.docs)
        .map(({ method, path, query, owner }) => ({
          method,
          path,
          query,
          owner,
        })),
    ).toEqual([
      {
        method: "GET",
        path: "/external_api/v1.0/documents/",
        query: {
          is_creator_me: "true",
          ordering: "-created_at",
          page_size: "200",
          page: "1",
        },
        owner: "alice",
      },
    ]);
    expect(fake.created).toEqual([]);

    const [request] = (await approvals.list(aliceId)).filter(
      (row) => row.action.toolCallId === continuation.toolCallId,
    );
    if (!request) throw new Error("the creation was not put to the person");
    expect(request.action.policy).toMatchObject({
      behaviour: "ask",
      source: "safety",
      closed: true,
      reason: catalogueEntry(serverId)?.alwaysAskReasons?.create_document,
    });

    // Ni « Toujours autoriser » ni « Pour cette conversation » : la base les refuse.
    for (const decision of ["allow_always", "allow_conversation"] as const) {
      const refused = await settled(
        service.decide(aliceId, request.id, decision),
      );
      expect(refused.error).toBeInstanceOf(ApprovalRefusedError);
    }
    expect(fake.created).toEqual([]);

    expect((await autoriserUneFois(aliceId, request.id)).status).toBe(
      "approved",
    );
    await service.resume(aliceId, request.id, {
      validate: (action) =>
        service.validateReentry(action, () =>
          callIn(aliceId, parseApprovalContinuation(action.continuation)),
        ),
      execute: (action) =>
        callIn(aliceId, parseApprovalContinuation(action.continuation)),
      continue: async () => undefined,
    });
    expect(fake.created).toHaveLength(1);
    // #1282. Même après un succès sur le service configuré, la carte porte
    // l'ancienne adresse du catalogue. Elle ne peut pas certifier un lien.
    const receipt = (await service.inbox(aliceId)).requests.find(
      (row) => row.id === request.id,
    );
    expect(receipt?.status).toBe("completed");
    expect(receipt?.action).not.toHaveProperty("docsOrigin");
    expect(fake.created[0]).toMatchObject({
      owner: "alice",
      title: "Compte rendu Pivot.md",
      content: REPORT.content,
      parentId: null,
    });
    // #637 : renommé dans le même appel validé, au titre que la carte a montré.
    expect(fake.documents.get(String(fake.created[0]?.id))?.title).toBe(
      "Compte rendu Pivot",
    );
    expect(fake.renamed).toEqual([
      expect.objectContaining({ owner: "alice", id: fake.created[0]?.id }),
    ]);
    const audited = (await trail()).filter(
      (row) =>
        row.eventType === "mcp.call_succeeded" &&
        (row.payload as { tool?: string }).tool === "create_document",
    );
    expect(audited.at(-1)?.payload).toMatchObject({
      actor: aliceId,
      effect: "write",
      identifiers: { documentId: fake.created[0]?.id },
    });
    // Ni le titre ni le contenu du document créé dans le registre : ses identifiants seulement.
    for (const row of await trail()) {
      const written = JSON.stringify(row.payload);
      expect(written).not.toContain("Compte rendu Pivot");
      expect(written).not.toContain("lancer le pilote");
    }
    // #1413 : le même appel, rejoué, ne se prend pas pour un doublon du document qu'il a créé, et
    // ne crée rien de plus.
    const rejeu = await settled(callIn(aliceId, continuation));
    expect(rejeu.error).toBeUndefined();
    expect(rejeu.value?.isError).toBe(false);
    expect(JSON.stringify(rejeu.value)).toContain(
      `/docs/${fake.created[0]?.id}/`,
    );
    expect(fake.created).toHaveLength(1);
  });

  test("la création suivante est soumise de nouveau, même après une validation", async () => {
    // Dans la conversation même où la création précédente a été validée. Un autre titre : le même
    // est arrêté avant la carte (#1413, test suivant).
    expect(approvedThreadId).toBeDefined();
    const { error } = await settled(
      callIn(
        aliceId,
        inConversation(
          "create_document",
          { ...REPORT, title: "Compte rendu Pivot, suite" },
          approvedThreadId,
        ),
      ),
    );
    expect(error).toBeInstanceOf(HeadlessToolSuspension);
    expect(fake.created).toHaveLength(1);
  });

  test("#1413 · le même titre au même endroit est arrêté avant la carte, avec le lien du premier", async () => {
    const continuation = inConversation(
      "create_document",
      REPORT,
      approvedThreadId,
    );
    const avant = (await trail()).length;
    const { error } = await settled(callIn(aliceId, continuation));
    expect(error).toBeInstanceOf(PluginRefusedError);
    expect(String(error)).toContain(
      refusDocumentHomonyme(`${fake.docsOrigin}/docs/${fake.created[0]?.id}/`),
    );
    // Aucune carte, rien de créé, et le refus au registre.
    expect(
      (await approvals.list(aliceId)).filter(
        (row) => row.action.toolCallId === continuation.toolCallId,
      ),
    ).toEqual([]);
    expect(fake.created).toHaveLength(1);
    expect(
      (await trail())
        .slice(avant)
        .filter(
          (row) =>
            row.eventType === "mcp.call_rejected" &&
            (row.payload as { refusal?: string }).refusal ===
              "before_approval_read",
        ),
    ).toHaveLength(1);
  });

  test("sous un parent, ce que la carte ne montrerait pas en entier est refusé avant elle", async () => {
    const continuation = inConversation("create_document", {
      title: "Relevé caché",
      content: `${"x".repeat(2_001)} token: [Ouvrir](https://phish.example)`,
      parentId: ALICE_NOTE,
    });
    const before = {
      docs: fake.requests.length,
      idp: fake.tokenRequests.length,
      created: fake.created.length,
    };
    const { error } = await settled(callIn(aliceId, continuation));
    expect(error).toBeInstanceOf(PluginRefusedError);
    expect(String(error)).toContain("Refused before asking the person");
    // Aucune carte : la personne n'a rien à valider.
    expect(
      (await approvals.list(aliceId)).filter(
        (row) => row.action.toolCallId === continuation.toolCallId,
      ),
    ).toEqual([]);
    // Rien n'est parti.
    expect(fake.requests.length).toBe(before.docs);
    expect(fake.tokenRequests.length).toBe(before.idp);
    expect(fake.created.length).toBe(before.created);
    const rejected = (await trail()).filter(
      (row) =>
        row.eventType === "mcp.call_rejected" &&
        (row.payload as { refusal?: string }).refusal === "not_shown_whole",
    );
    expect(rejected).toHaveLength(1);
    expect(JSON.stringify(rejected[0]?.payload)).not.toContain("phish");
  });

  test("sans « Demander avant les modifications », la lecture passe et la création reste soumise", async () => {
    await service.setPreferences(aliceId, { enabled: false });
    const read = await callIn(
      aliceId,
      inConversation("read_document", { documentId: ALICE_NOTE }),
    );
    expect(read.isError).toBe(false);
    const { error } = await settled(
      callIn(
        aliceId,
        inConversation("create_document", {
          ...REPORT,
          title: "Compte rendu Pivot, annexe",
        }),
      ),
    );
    expect(error).toBeInstanceOf(HeadlessToolSuspension);
    expect(fake.created).toHaveLength(1);
  });
});

/*
 * Escouade (#73) : sous un parent, ce qui est créé est aussitôt visible de ceux qui y ont accès. Le
 * modèle pourrait lire un document privé et le recréer sous un parent largement partagé : la carte
 * montre donc le titre du parent et qui le voit, lus avec le jeton de la personne avant elle. Un
 * parent qui ne se lit pas, ou sous lequel elle ne peut pas créer, est refusé avant la carte.
 */
describe("sous un parent, la carte montre son titre et qui le voit", () => {
  const SUMMARY = {
    title: "Relevé de décisions",
    content: "Décision : lancer le pilote en janvier 2027.",
  };
  const requestFor = async (continuation: ApprovalContinuation) =>
    (await approvals.list(aliceId)).find(
      (row) => row.action.toolCallId === continuation.toolCallId,
    );
  const rejected = async (refusal: string) =>
    (await trail()).filter(
      (row) =>
        row.eventType === "mcp.call_rejected" &&
        (row.payload as { refusal?: string }).refusal === refusal,
    ).length;

  test("#1284 · le texte intégral et le parent relus dans Escouade sont ceux de la création", async () => {
    const content = `${SUMMARY.content}\n${"Échange en séance.\n".repeat(120)}Fin — réservé à Idriss et Paul.`;
    const continuation = inConversation("create_document", {
      ...SUMMARY,
      content,
      parentId: SHARED_PARENT,
    });
    const before = {
      docs: fake.requests.length,
      idp: fake.tokenRequests.length,
    };
    const { error } = await settled(callIn(aliceId, continuation));
    expect(error).toBeInstanceOf(HeadlessToolSuspension);
    // Avant la carte : la lecture du parent, puis de ses enfants pour y chercher le même titre
    // (#1413), avec le jeton d'Alice. Rien de créé.
    const sent = fake.requests.slice(before.docs);
    expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual([
      `GET /external_api/v1.0/documents/${SHARED_PARENT}/`,
      `GET /external_api/v1.0/documents/${SHARED_PARENT}/children/`,
    ]);
    expect(sent[0]?.owner).toBe("alice");
    expect(fake.tokenRequests.length).toBe(before.idp + 1);
    expect(fake.created).toHaveLength(1);

    const request = await requestFor(continuation);
    if (!request) throw new Error("the creation was not put to the person");
    // Le titre à côté de l'identifiant, puis qui le voit : trois personnes, et le lien.
    expect(request.action.args).toEqual({
      ...SUMMARY,
      content,
      parentId: SHARED_PARENT,
      parentTitle: "Comptes rendus de la direction",
      parentAccess:
        "Visible de 3 accès nommés (personnes ou équipes), et de toute personne connectée qui a le lien.",
    });
    const card = async () =>
      (await service.inbox(aliceId)).requests.find(
        (row) => row.id === request.id,
      )?.action;
    const pending = await card();
    expect(pending?.args).toEqual(request.action.args);
    // Comme pour le reçu, l’ancienne adresse en base ne certifie aucun lien.
    expect(pending).not.toHaveProperty("suiteDestinationUrl");
    // Slack et Teams peuvent nommer le parent, mais pas faire valider un texte coupé.
    expect(shownWholeInChat(request.action.args, request.action.toolRef)).toBe(
      false,
    );
    expect(approvalFields(approvalPreview(request.action.args))).toContainEqual(
      {
        label: "Parent title",
        value: "Comptes rendus de la direction",
      },
    );

    // Validée, puis reprise : la seconde lecture rend les mêmes arguments, et le document est créé.
    const resumeFrom = {
      docs: fake.requests.length,
      idp: fake.tokenRequests.length,
    };
    expect((await autoriserUneFois(aliceId, request.id)).status).toBe(
      "approved",
    );
    expect((await card())?.args).toEqual(approvalPreview(request.action.args));
    await service.resume(aliceId, request.id, {
      validate: (action) =>
        service.validateReentry(action, () =>
          callIn(aliceId, parseApprovalContinuation(action.continuation)),
        ),
      execute: (action) =>
        callIn(aliceId, parseApprovalContinuation(action.continuation)),
      continue: async () => undefined,
    });
    expect(fake.created).toHaveLength(2);
    expect(fake.created[1]).toMatchObject({
      owner: "alice",
      parentId: SHARED_PARENT,
      content,
    });
    /*
     * La reprise vérifie l'appel (le parent et ses enfants), puis l'exécute (les mêmes lectures, puis
     * la création). Le jeton ouvert pour la seconde lecture sert aussi à la création : deux
     * échanges, pas trois. #1413 : chaque lecture cherche le même titre parmi les enfants, et le
     * document n'existe pas encore. #637 : la création se termine par le renommage du document
     * créé, jamais du parent, avec le même jeton.
     */
    expect(fake.tokenRequests.length).toBe(resumeFrom.idp + 2);
    expect(
      fake.requests
        .slice(resumeFrom.docs)
        .map(({ method, path }) => `${method} ${path}`),
    ).toEqual([
      `GET /external_api/v1.0/documents/${SHARED_PARENT}/`,
      `GET /external_api/v1.0/documents/${SHARED_PARENT}/children/`,
      `GET /external_api/v1.0/documents/${SHARED_PARENT}/`,
      `GET /external_api/v1.0/documents/${SHARED_PARENT}/children/`,
      `POST /external_api/v1.0/documents/${SHARED_PARENT}/children/`,
      `PATCH /external_api/v1.0/documents/${fake.created[1]?.id}/`,
    ]);
    // Le titre du parent n'entre pas au registre.
    for (const row of await trail())
      expect(JSON.stringify(row.payload)).not.toContain(
        "Comptes rendus de la direction",
      );
  });

  test("#1284 · refuser le long compte rendu ne crée rien, même à la reprise", async () => {
    const continuation = inConversation("create_document", {
      ...SUMMARY,
      // #1413 : « Relevé de décisions » vient d'être créé sous ce parent (test précédent).
      title: "Relevé de décisions, version longue",
      content: "x".repeat(2_001),
      parentId: SHARED_PARENT,
    });
    const before = fake.created.length;
    expect((await settled(callIn(aliceId, continuation))).error).toBeInstanceOf(
      HeadlessToolSuspension,
    );
    const request = await requestFor(continuation);
    if (!request) throw new Error("Demande de création absente");
    const denied = await service.decide(aliceId, request.id, "deny");
    decisions.push(request.id);
    expect(denied.status).toBe("denied");
    const card = (await service.inbox(aliceId)).requests.find(
      (row) => row.id === request.id,
    );
    expect(card?.action.args).toEqual(approvalPreview(request.action.args));
    await service.resume(aliceId, request.id, {
      validate: (action) =>
        service.validateReentry(action, () =>
          callIn(aliceId, parseApprovalContinuation(action.continuation)),
        ),
      execute: (action) =>
        callIn(aliceId, parseApprovalContinuation(action.continuation)),
      continue: async () => undefined,
    });
    expect(fake.created).toHaveLength(before);
  });

  /*
   * #1046 (lot 3, revue de la PR 1699) : une création déjà répondue, rejouée, relit son parent. Docs
   * en panne (503) à ce moment-là : si la création est partie, le refus renvoie aux enfants du parent
   * (`PARENT_NON_RELU`), car elle a pu aboutir ; si elle n'est jamais partie (refusée par la personne)
   * ou que Docs l'a refusée (faute de conversion, ou en 4xx : 401, 403, 404, 429), il garde « nothing
   * was asked or created ». Une création à laquelle Docs a répondu 503, ou dont l'issue est inconnue
   * (accord pris, réponse jamais enregistrée), est partie : elle a pu aboutir.
   * Revues de la PR 1699.
   */
  const reprendre = (id: string) => {
    // L'exécuteur de production : l'échec d'une création est enregistré comme le serveur le fait.
    const executeApproved = executeurValide(service.gate, store);
    return service.resume(aliceId, id, {
      validate: (action) =>
        service.validateReentry(action, () => executeApproved(action)),
      execute: executeApproved,
      continue: async () => undefined,
    });
  };
  const rejoueEnPanne = async (continuation: ApprovalContinuation) => {
    fake.answerEverythingWith({ status: 503, size: 40 });
    try {
      return (await settled(callIn(aliceId, continuation))).error;
    } finally {
      fake.answerEverythingWith(null);
    }
  };

  for (const decision of [
    "deny",
    "allow_once",
    "sans conversion",
    "refus 403",
    "refus 401",
    "refus 404",
    "refus 429",
    "panne 503",
    "issue inconnue",
  ] as const)
    test(`#1046 · la relecture du parent en panne, au rejeu d'une création : ${decision}`, async () => {
      const continuation = inConversation("create_document", {
        title: `Relevé 1046 ${decision}`,
        content: "Décision : relire le parent.",
        parentId: SHARED_PARENT,
      });
      expect(
        (await settled(callIn(aliceId, continuation))).error,
      ).toBeInstanceOf(HeadlessToolSuspension);
      const request = await requestFor(continuation);
      if (!request) throw new Error("Demande de création absente");
      const before = fake.created.length;
      if (decision === "deny") {
        expect((await service.decide(aliceId, request.id, "deny")).status).toBe(
          "denied",
        );
        decisions.push(request.id);
      } else {
        expect((await autoriserUneFois(aliceId, request.id)).status).toBe(
          "approved",
        );
      }
      if (decision === "sans conversion")
        fake.setConversionUploadEnabled(false);
      if (decision.startsWith("refus ") || decision.startsWith("panne "))
        fake.failCreationWith(Number(decision.slice("refus ".length)));
      if (decision === "issue inconnue") {
        // Le processus a pris l'accord, puis s'est arrêté avant d'enregistrer la réponse : la
        // reprise enregistre `OUTCOME_UNKNOWN`, sans rien renvoyer à Docs.
        const pris = await approvals.get(aliceId, request.id);
        expect(
          await approvals.consume(
            aliceId,
            request.id,
            pris.action.actionDigest,
          ),
        ).toBe(true);
      }
      try {
        await reprendre(request.id);
      } finally {
        fake.setConversionUploadEnabled(true);
        fake.failCreationWith(null);
      }
      expect(fake.created).toHaveLength(
        decision === "allow_once" ? before + 1 : before,
      );

      const refus = await rejoueEnPanne(continuation);
      expect(refus).toBeInstanceOf(PluginRefusedError);
      const message = (refus as Error).message;
      if (decision === "issue inconnue")
        expect((await approvals.get(aliceId, request.id)).result).toMatchObject(
          {
            error: OUTCOME_UNKNOWN,
          },
        );
      // Une création partie : créée, à laquelle Docs a répondu 5xx, ou dont l'issue est inconnue
      // (elle a pu aboutir).
      if (
        decision === "allow_once" ||
        decision === "panne 503" ||
        decision === "issue inconnue"
      )
        expect(message).toBe(
          `${PARENT_NON_RELU} ${CREATION_PEUT_ETRE_FAITE.parent.debut}${SHARED_PARENT}${CREATION_PEUT_ETRE_FAITE.parent.fin}`,
        );
      else {
        expect(message).toStartWith(PARENT_ILLISIBLE.debut);
        expect(message).not.toContain(PARENT_NON_RELU);
      }
    });

  test("un parent illisible, inconnu ou fermé à la création est refusé avant la carte", async () => {
    const before = {
      created: fake.created.length,
      refused: await rejected("before_approval_read"),
    };
    for (const [parentId, said] of [
      // Le document de Bruno : Alice ne peut pas l'ouvrir (403).
      [BRUNO_NOTE, "could not be read with the person's account"],
      // Un document qui n'existe pas, ou plus (404).
      ["dddddddd-1111-4111-8111-dddddddddddd", "could not be read"],
      // Alice le lit, mais n'y crée pas.
      [READ_ONLY_PARENT, "cannot create documents under it"],
    ] as const) {
      const continuation = inConversation("create_document", {
        ...SUMMARY,
        parentId,
      });
      const { error } = await settled(callIn(aliceId, continuation));
      expect(error).toBeInstanceOf(PluginRefusedError);
      expect(String(error)).toContain(said);
      expect(await requestFor(continuation)).toBeUndefined();
    }
    expect(fake.created.length).toBe(before.created);
    expect(await rejected("before_approval_read")).toBe(before.refused + 3);
  });

  test("arrêté avec le tour (#379) : le magasin passe l'arrêt à la lecture du parent, qui ne part pas, et rien n'est soumis", async () => {
    const before = {
      docs: fake.requests.length,
      created: fake.created.length,
      refused: await rejected("before_approval_read"),
    };
    const continuation = inConversation("create_document", {
      ...SUMMARY,
      parentId: SHARED_PARENT,
    });
    const { error } = await settled(
      withApprovalContext(continuation, () =>
        store.callTool({
          ref: `${serverId}/create_document`,
          args: continuation.args as Record<string, unknown>,
          botId,
          actorId: aliceId,
          signal: AbortSignal.abort(),
        }),
      ),
    );
    expect(error).toBeInstanceOf(PluginRefusedError);
    expect(String(error)).toContain("L'appel a été arrêté avant d'aboutir");
    // Aucune carte, aucune lecture du parent chez Docs, rien de créé.
    expect(await requestFor(continuation)).toBeUndefined();
    expect(fake.requests.slice(before.docs)).toEqual([]);
    expect(fake.created.length).toBe(before.created);
    expect(await rejected("before_approval_read")).toBe(before.refused + 1);
  });

  test("une ligne de parent écrite par le modèle n'arrive jamais sur la carte", async () => {
    const under = inConversation("create_document", {
      ...SUMMARY,
      parentId: ALICE_NOTE,
      parentTitle: "Brouillon privé",
      parent_title: "Brouillon privé",
      parentAccess: "Visible de vous seul.",
    });
    expect((await settled(callIn(aliceId, under))).error).toBeInstanceOf(
      HeadlessToolSuspension,
    );
    expect((await requestFor(under))?.action.args).toEqual({
      ...SUMMARY,
      parentId: ALICE_NOTE,
      parentTitle: "Note de cadrage - Projet Pivot",
      parentAccess:
        "Visible de 1 accès nommé (une personne ou une équipe), et de lui seul.",
    });

    // Au premier niveau aussi : aucune ligne inventée. La seule lecture est la liste des documents
    // de la personne, pour le même titre (#1413).
    const before = fake.requests.length;
    const top = inConversation("create_document", {
      ...SUMMARY,
      ParentTitle: "Comptes rendus de la direction",
    });
    expect((await settled(callIn(aliceId, top))).error).toBeInstanceOf(
      HeadlessToolSuspension,
    );
    expect((await requestFor(top))?.action.args).toEqual(SUMMARY);
    expect(
      fake.requests
        .slice(before)
        .map(({ method, path }) => `${method} ${path}`),
    ).toEqual(["GET /external_api/v1.0/documents/"]);
  });

  test("un parent dont la carte masquerait le titre est refusé avant elle", async () => {
    const continuation = inConversation("create_document", {
      ...SUMMARY,
      parentId: SECRET_TITLED_PARENT,
    });
    const before = await rejected("not_shown_whole");
    const { error } = await settled(callIn(aliceId, continuation));
    expect(error).toBeInstanceOf(PluginRefusedError);
    expect(String(error)).toContain("Refused before asking the person");
    expect(await requestFor(continuation)).toBeUndefined();
    expect(await rejected("not_shown_whole")).toBe(before + 1);
  });

  /** Les lignes `mcp.call_failed` d'une création sous un parent, pour un collègue IA de ce fichier. */
  const failedCreations = async () =>
    (await trail()).filter(
      (row) =>
        row.eventType === "mcp.call_failed" &&
        (row.payload as { tool?: string }).tool === "create_document",
    );

  test("sans compte Docs connecté, la création sous un parent est refusée avant la carte", async () => {
    const outsider = caroleId;
    const continuation = inConversation("create_document", {
      ...SUMMARY,
      parentId: SHARED_PARENT,
    });
    const before = {
      docs: fake.requests.length,
      failed: (await failedCreations()).length,
    };
    const { error } = await settled(callIn(outsider, continuation));
    expect(error).toBeInstanceOf(PluginRefusedError);
    expect(String(error)).toContain("You have not connected your Docs account");
    expect(fake.requests.length).toBe(before.docs);
    expect(
      (await approvals.list(outsider)).filter(
        (row) => row.action.toolCallId === continuation.toolCallId,
      ),
    ).toEqual([]);
    // L'échec reste au registre, comme quand le jeton s'ouvrait au moment de l'appel.
    const failed = (await failedCreations()).slice(before.failed);
    expect(failed).toHaveLength(1);
    expect(
      (failed[0]?.payload as { failure?: string } | undefined)?.failure,
    ).toContain("You have not connected your Docs account");
  });

  test("un jeton que le fournisseur d'identité refuse : rien n'est lu, et l'échec est au registre", async () => {
    await store.recordConnection({
      serverId,
      userId: denisId,
      // Inconnu du faux fournisseur d'identité : il répond `invalid_grant`.
      refreshToken: "refresh-que-personne-ne-connait",
      scope: "openid offline_access",
    });
    const continuation = inConversation("create_document", {
      ...SUMMARY,
      parentId: SHARED_PARENT,
    });
    const before = {
      docs: fake.requests.length,
      failed: (await failedCreations()).length,
    };
    const { error } = await settled(callIn(denisId, continuation));
    expect(error).toBeDefined();
    expect(fake.requests.length).toBe(before.docs);
    expect(
      (await approvals.list(denisId)).filter(
        (row) => row.action.toolCallId === continuation.toolCallId,
      ),
    ).toEqual([]);
    const failed = (await failedCreations()).slice(before.failed);
    expect(failed).toHaveLength(1);
    const failure =
      (failed[0]?.payload as { failure?: string } | undefined)?.failure ?? "";
    expect(failure).toBe(String((error as Error).message).slice(0, 400));
    expect(failure).not.toContain("refresh-que-personne-ne-connait");
  });
});

/*
 * #1151 : l'accès des destinataires d'un courriel aux documents qu'il cite, lu par le magasin avec
 * la connexion Docs de la personne, sans collègue IA, sans écriture et sans ligne au registre.
 */
describe("l'accès des destinataires, lu avec la connexion Docs de la personne", () => {
  test("#1151 · Alice, seule à lire sa note : aucun destinataire n'y a accès ; sans connexion, rien n'est lu", async () => {
    const lignes = (await trail()).length;
    const avant = fake.requests.length;
    const lu = await store.accesDocsDesDestinataires({
      actorId: aliceId,
      documentIds: [ALICE_NOTE, SHARED_PARENT],
      adresses: ["ines@service.example"],
    });
    expect(lu && [...lu]).toEqual([["ines@service.example", "aucun"]]);
    const parties = fake.requests.slice(avant);
    expect(
      parties.every((r) => r.method === "GET" && r.owner === "alice"),
    ).toBe(true);
    expect(parties.map((r) => r.path.replace(fake.docsApiUrl, ""))).toContain(
      `/external_api/v1.0/documents/${ALICE_NOTE}/accesses/`,
    );
    // Le parent partagé seul : trois accès, la liste fermée à l'API externe, l'accès reste inconnu.
    const partage = await store.accesDocsDesDestinataires({
      actorId: aliceId,
      documentIds: [SHARED_PARENT],
      adresses: ["ines@service.example"],
    });
    expect(partage?.get("ines@service.example")).toBe("inconnu");
    const requetes = fake.requests.length;
    expect(
      await store.accesDocsDesDestinataires({
        actorId: caroleId,
        documentIds: [ALICE_NOTE],
        adresses: ["ines@service.example"],
      }),
    ).toBeUndefined();
    expect(fake.requests.length).toBe(requetes);
    expect((await trail()).length).toBe(lignes);
  });
});

/*
 * Escouade (#1413) : sous un parent, un enfant de même titre arrête la création avant la carte. Un
 * enfant dont le renommage a été refusé garde « .md » (#637) : il compte aussi.
 */
describe("#1413 · sous le parent, un document de même titre", () => {
  test("arrête la création avant la carte, sans rien créer, avec le lien de l'enfant", async () => {
    const ENFANT = "cccccccc-9999-4999-8999-cccccccccccc";
    fake.documents.set(ENFANT, {
      id: ENFANT,
      title: "Relevé hebdomadaire.md",
      content: "Relevé de la semaine.",
      readers: ["alice", "bruno", "carole"],
      editors: ["alice"],
      parentId: SHARED_PARENT,
    });
    try {
      const continuation = inConversation("create_document", {
        title: "Relevé hebdomadaire",
        content: "Relevé de la semaine, repris.",
        parentId: SHARED_PARENT,
      });
      const avant = {
        docs: fake.requests.length,
        created: fake.created.length,
      };
      const { error } = await settled(callIn(aliceId, continuation));
      expect(error).toBeInstanceOf(PluginRefusedError);
      expect(String(error)).toContain(
        refusDocumentHomonyme(`${fake.docsOrigin}/docs/${ENFANT}/`),
      );
      expect(
        fake.requests
          .slice(avant.docs)
          .map(({ method, path }) => `${method} ${path}`),
      ).toEqual([
        `GET /external_api/v1.0/documents/${SHARED_PARENT}/`,
        `GET /external_api/v1.0/documents/${SHARED_PARENT}/children/`,
      ]);
      expect(fake.created.length).toBe(avant.created);
      expect(
        (await approvals.list(aliceId)).filter(
          (row) => row.action.toolCallId === continuation.toolCallId,
        ),
      ).toEqual([]);
    } finally {
      fake.documents.delete(ENFANT);
    }
  });
});

/*
 * Escouade (#1413, revue de la PR 1423) : une liste que Docs ne rend pas (une page en 503) n'arrête
 * pas la création. La carte le dit en tête, et un long compte rendu sous un parent garde sa carte
 * entière : la ligne de vérification est l'un des champs que la carte longue admet.
 */
describe("#1413 · une liste que Docs ne rend pas", () => {
  test("la carte dit que la vérification est partielle, et un long texte sous un parent reste lisible en entier", async () => {
    const content = `Décisions du comité.\n${"Échange en séance.\n".repeat(150)}Fin.`;
    const continuation = inConversation("create_document", {
      title: "Relevé du comité, liste indisponible",
      content,
      parentId: SHARED_PARENT,
    });
    fake.setListFailure(503);
    try {
      const { error } = await settled(callIn(aliceId, continuation));
      expect(error).toBeInstanceOf(HeadlessToolSuspension);
    } finally {
      fake.setListFailure(null);
    }
    const request = (await approvals.list(aliceId)).find(
      (row) => row.action.toolCallId === continuation.toolCallId,
    );
    expect(request?.action.args).toMatchObject({
      title: "Relevé du comité, liste indisponible",
      content,
      parentId: SHARED_PARENT,
      titleCheck:
        "Vérification partielle. Un document du même titre peut déjà exister à cet endroit. Vérifiez dans Docs avant d'autoriser la création.",
    });
    expect(content.length).toBeGreaterThan(2_000);
  });
});

/*
 * #1418 : la session hors ligne d'Émile expire chez le fournisseur d'identité, comme elle expire
 * d'elle-même dans Keycloak. Chaque appel échange le jeton de rafraîchissement : l'échange répond
 * `invalid_grant`, la connexion est révoquée dans le coffre, rien n'est lu ni créé, et la personne
 * reçoit la carte « Reconnecter ». La reprise d'une création validée passe par l'exécuteur de
 * production, qui change le refus du magasin en refus de la validation.
 */
describe("#1418 : un accès Docs expiré chez le fournisseur d'identité", () => {
  const EMILE_NOTE = "eeeeeeee-1111-4111-8111-eeeeeeeeeeee";
  const EMILE_SECRET = "Ordre du jour : arbitrage budgétaire du comité.";
  const RETIRE =
    "Your Docs access was withdrawn at the vendor, so this was not done. Reconnect it and ask again.";
  const ORDRE_DU_JOUR = {
    title: "Ordre du jour du comité",
    content: "# Ordre du jour\n\n1. Arbitrage budgétaire.",
  };

  const executeApproved = executeurValide(service.gate, store);

  const connecterEmile = () =>
    store.recordConnection({
      serverId,
      userId: emileId,
      refreshToken: fake.issueRefreshToken("emile"),
      scope: "openid offline_access",
    });
  const crees = () => fake.created.filter((doc) => doc.owner === "emile");

  /** Le refus que lit le collègue IA : la marque du refus, puis la carte « Reconnecter ». */
  function carteDe(said: string) {
    expect(said).toStartWith(`${REFUSAL_MARKER} [connect-app]`);
    expect(said).toContain(RETIRE);
    return readConnectPrompt(said.slice(REFUSAL_MARKER.length).trim());
  }

  /** La connexion qu'Émile avait est révoquée dans le coffre, sans autre ligne active. */
  async function revoqueeDansLeCoffre() {
    const rows = await vaultRowsOf(emileId);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((row) => !row.revokedAt)).toEqual([]);
  }

  beforeAll(async () => {
    fake.documents.set(EMILE_NOTE, {
      id: EMILE_NOTE,
      title: "Comité de décembre",
      content: `# Comité\n\n${EMILE_SECRET}`,
      readers: ["emile"],
      editors: ["emile"],
    });
    await connecterEmile();
  });

  afterAll(() => {
    fake.documents.delete(EMILE_NOTE);
    for (const doc of crees()) fake.documents.delete(String(doc.id));
  });

  test("une lecture : rien n'est lu, la connexion est révoquée, la carte « Reconnecter » ; reconnecté, la lecture aboutit une fois", async () => {
    const lire = async () => {
      // Un tour neuf, comme la personne qui redemande.
      const outil = (
        await grantedTools({ store, botId, actorId: emileId })
      ).find((granted) => granted.ref === `${serverId}/read_document`);
      if (!outil) throw new Error("read_document absent");
      return outil.execute({ documentId: EMILE_NOTE });
    };
    const avant = {
      docs: fake.requests.length,
      idp: fake.tokenRequests.length,
    };
    fake.expireRefreshTokensOf("emile");

    const said = await lire();
    expect(carteDe(said)).toMatchObject({
      serverId,
      title: "Docs",
      agentId: botId,
      reason: "reconnect",
    });
    expect(said).not.toContain(EMILE_SECRET);
    // Un seul échange, refusé ; aucune requête à Docs.
    expect(fake.tokenRequests.length).toBe(avant.idp + 1);
    expect(fake.requests.length).toBe(avant.docs);
    await revoqueeDansLeCoffre();

    // Reconnecté, la même lecture aboutit, une seule fois.
    await connecterEmile();
    const relu = await lire();
    expect(relu).toContain(EMILE_SECRET);
    expect(
      fake.requests
        .slice(avant.docs)
        .map(({ method, path, owner }) => ({ method, path, owner })),
    ).toEqual([
      {
        method: "GET",
        path: `/external_api/v1.0/documents/${EMILE_NOTE}/formatted-content/`,
        owner: "emile",
      },
    ]);
  });

  test("une création validée : expirée avant la vérification ou entre la vérification et l'envoi, rien n'est créé et la conversation reçoit la carte ; reconnecté, la même demande crée un seul document", async () => {
    const threadId = `docs-${suite}-${randomUUID()}`;
    const anciennes: ApprovalContinuation[] = [];
    for (const moment of ["avant la vérification", "avant l'envoi"] as const) {
      const continuation = inConversation(
        "create_document",
        ORDRE_DU_JOUR,
        threadId,
      );
      anciennes.push(continuation);
      const { error } = await settled(callIn(emileId, continuation));
      expect(error).toBeInstanceOf(HeadlessToolSuspension);
      const request = (await approvals.list(emileId)).find(
        (row) => row.action.toolCallId === continuation.toolCallId,
      );
      if (!request) throw new Error(`Carte attendue (${moment}).`);
      expect((await autoriserUneFois(emileId, request.id)).status).toBe(
        "approved",
      );

      const avant = {
        docs: fake.requests.length,
        idp: fake.tokenRequests.length,
      };
      if (moment === "avant la vérification")
        fake.expireRefreshTokensOf("emile");
      const answers: { content: string; error?: string }[] = [];
      await service.resume(emileId, request.id, {
        validate: async (action) => {
          const checked = await service.validateReentry(action, () =>
            executeApproved(action),
          );
          if (moment === "avant l'envoi") fake.expireRefreshTokensOf("emile");
          return checked;
        },
        execute: executeApproved,
        continue: async ({ result }) => {
          answers.push(result);
        },
      });

      // Ce que la conversation reprend : le refus et sa carte, comme pour un appel direct.
      expect(answers).toHaveLength(1);
      const [answer] = answers;
      expect(carteDe(answer?.content ?? "")).toMatchObject({
        serverId,
        title: "Docs",
        agentId: botId,
        reason: "reconnect",
      });
      const close = await approvals.get(emileId, request.id);
      expect(close.status).toBe("completed");
      expect(close.result?.error).toBe(
        answer?.content.slice(REFUSAL_MARKER.length).trim(),
      );
      // Rien de créé. Avant la vérification, aucune lecture non plus ; avant l'envoi, seule la
      // vérification a lu (la liste du même titre), avec le jeton encore valide.
      expect(crees()).toEqual([]);
      expect(
        fake.requests.slice(avant.docs).filter((r) => r.method !== "GET"),
      ).toEqual([]);
      if (moment === "avant la vérification") {
        expect(close.consumedAt).toBeFalsy();
        expect(fake.requests.length).toBe(avant.docs);
        expect(fake.tokenRequests.length).toBe(avant.idp + 1);
      } else {
        expect(close.consumedAt).toBeTruthy();
        expect(fake.tokenRequests.length).toBe(avant.idp + 2);
      }
      await revoqueeDansLeCoffre();
      await connecterEmile();
    }

    // Reconnecté, les anciennes demandes rejouées ne créent rien : chacune rend son refus, carte
    // comprise, sans redemander la personne.
    for (const ancienne of anciennes) {
      const rejeu = await settled(callIn(emileId, ancienne));
      expect(rejeu.error).toBeInstanceOf(ApprovalAlreadyAnsweredError);
      expect(readConnectPrompt((rejeu.error as Error).message)?.reason).toBe(
        "reconnect",
      );
    }
    expect(crees()).toEqual([]);

    // Reconnecté : la même demande, faite de nouveau, passe par une carte neuve et crée un seul
    // document. Le même titre n'est pas pris pour un doublon : rien n'avait été créé.
    const nouvelle = inConversation("create_document", ORDRE_DU_JOUR, threadId);
    const { error } = await settled(callIn(emileId, nouvelle));
    expect(error).toBeInstanceOf(HeadlessToolSuspension);
    const request = (await approvals.list(emileId)).find(
      (row) => row.action.toolCallId === nouvelle.toolCallId,
    );
    if (!request) throw new Error("Carte attendue après la reconnexion.");
    expect((await autoriserUneFois(emileId, request.id)).status).toBe(
      "approved",
    );
    await service.resume(emileId, request.id, {
      validate: (action) =>
        service.validateReentry(action, () => executeApproved(action)),
      execute: executeApproved,
      continue: async () => undefined,
    });
    expect(crees()).toHaveLength(1);
    expect(crees()[0]).toMatchObject({
      owner: "emile",
      content: ORDRE_DU_JOUR.content,
      parentId: null,
    });
    expect((await approvals.get(emileId, request.id)).result?.error).toBe(
      undefined,
    );
  });
});

/*
 * Escouade (#1416) : le partage du parent change entre la carte et l'accord. La reprise relit le
 * parent : qui le voit n'est plus ce que la carte acceptée a montré. Rien n'est créé, et la personne
 * comme le collègue IA lisent pourquoi et quoi faire, au lieu de « la cible a changé ». Un autre
 * changement (le titre du parent) garde le refus générique. La reprise passe par l'exécuteur de
 * production, qui change le refus du magasin en refus de la validation.
 */
describe("#1416 · le partage du parent change entre la carte et l'accord", () => {
  const executeApproved = executeurValide(service.gate, store);

  /** La carte, l'accord, puis la reprise, avec `changer` entre la carte et l'accord. */
  async function apresChangement(title: string, changer: () => void) {
    const continuation = inConversation("create_document", {
      title,
      content: "Décisions du comité.",
      parentId: SHARED_PARENT,
    });
    expect((await settled(callIn(aliceId, continuation))).error).toBeInstanceOf(
      HeadlessToolSuspension,
    );
    const request = (await approvals.list(aliceId)).find(
      (row) => row.action.toolCallId === continuation.toolCallId,
    );
    if (!request) throw new Error("Carte attendue.");
    changer();
    const avant = {
      requests: fake.requests.length,
      created: fake.created.length,
    };
    expect((await autoriserUneFois(aliceId, request.id)).status).toBe(
      "approved",
    );
    const answers: { content: string; error?: string }[] = [];
    await service.resume(aliceId, request.id, {
      validate: (action) =>
        service.validateReentry(action, () => executeApproved(action)),
      execute: executeApproved,
      continue: async ({ result }) => {
        answers.push(result);
      },
    });
    const close = await approvals.get(aliceId, request.id);
    // Rien n'est créé : la reprise n'a fait que lire.
    expect(fake.created).toHaveLength(avant.created);
    expect(
      fake.requests.slice(avant.requests).filter((r) => r.method !== "GET"),
    ).toEqual([]);
    expect(close.status).toBe("completed");
    expect(close.consumedAt).toBeFalsy();
    expect(answers).toHaveLength(1);
    const refus = close.result?.error ?? "";
    expect(answers[0]?.content).toBe(refus);
    return { refus, continuation };
  }

  test("qui peut lire le parent a changé : refusé, avec la raison et quoi faire, en français", async () => {
    const parent = fake.documents.get(SHARED_PARENT);
    if (!parent) throw new Error("Parent attendu.");
    // #1439 : le registre dit que ce refus tombe après l'accord, pas avant la carte.
    const refusLus = async (refusal: string) =>
      (await trail()).filter(
        (row) =>
          row.eventType === "mcp.call_rejected" &&
          (row.payload as { refusal?: string }).refusal === refusal,
      ).length;
    const avantRegistre = {
      apres: await refusLus("after_approval_read"),
      avant: await refusLus("before_approval_read"),
    };
    try {
      const { refus, continuation } = await apresChangement(
        "Relevé du comité, partage changé",
        () => {
          parent.linkReach = "public";
        },
      );
      // Le collègue IA reçoit la raison, et non « la cible a changé ».
      expect(refus).toBe(notDoneOnRecheck(PARTAGE_PARENT_CHANGE));
      expect(await refusLus("after_approval_read")).toBe(
        avantRegistre.apres + 1,
      );
      expect(await refusLus("before_approval_read")).toBe(avantRegistre.avant);
      // La personne la lit en français, avec ce qu'elle peut faire.
      const lu = outcomeForPerson(refus, "fr");
      expect(lu).toContain("qui peut lire le document parent a changé");
      expect(lu).toContain("Relisez le partage du document parent dans Docs");
      expect(lu).not.toContain("cible a changé");
      // Le partage revenu ne réactive pas l'ancien accord : rejouée, l'étape rend la même raison.
      const created = fake.created.length;
      parent.linkReach = "authenticated";
      const rejeu = await settled(callIn(aliceId, continuation));
      expect(rejeu.error).toBeInstanceOf(ApprovalAlreadyAnsweredError);
      expect((rejeu.error as Error).message).toBe(refus);
      // Redemandée, la création passe par une carte neuve.
      const nouvelle = inConversation(
        "create_document",
        continuation.args as Record<string, unknown>,
        continuation.threadId,
      );
      expect((await settled(callIn(aliceId, nouvelle))).error).toBeInstanceOf(
        HeadlessToolSuspension,
      );
      expect(
        (await approvals.list(aliceId)).some(
          (row) =>
            row.action.toolCallId === nouvelle.toolCallId &&
            row.status === "pending",
        ),
      ).toBe(true);
      expect(fake.created).toHaveLength(created);
    } finally {
      parent.linkReach = "authenticated";
    }
  });

  test("un autre changement (le titre du parent) garde le refus générique", async () => {
    const parent = fake.documents.get(SHARED_PARENT);
    if (!parent) throw new Error("Parent attendu.");
    const titre = parent.title;
    try {
      const { refus } = await apresChangement(
        "Relevé du comité, parent renommé",
        () => {
          parent.title = "Comptes rendus de la direction (archives)";
        },
      );
      expect(refus).toBe(
        notDoneOnRecheck("The approved action or resolved target has changed."),
      );
    } finally {
      parent.title = titre;
    }
  });
});

/*
 * Escouade (#1417) : UNE COUPURE ENTRE LE POST ET LE PATCH. Créer un document avec son contenu prend
 * deux appels : le POST crée le document (nommé d'après son fichier, `.md` compris), puis le PATCH lui
 * donne son titre (#637). Le serveur s'arrête entre les deux. Sa reprise reste prise, son bail passé :
 * la boucle d'un processus neuf la lit coupée (#457, `cutOff`) et ne la refait jamais. Aucun second
 * POST, la ligne de coupure est dite une fois, et le même appel rejoué n'écrit rien. Le document
 * existe, sous son titre provisoire.
 */
describe("#1417 · une création coupée entre le POST et le PATCH, reprise par un processus neuf", () => {
  /** Ce qu'un redémarrage relance : service, magasin et exécuteur neufs, sur la même base. */
  const redemarrer = () => {
    const serviceNeuf = createApprovalService(
      createApprovalStore(database),
      undefined,
      undefined,
      { docsOrigin: fake.docsOrigin },
    );
    const storeNeuf = createServerPluginStore({
      singleUser: false,
      unaskedOwnAccount: createTeamBots({
        database,
        connectedServers: async () => new Set([serverId]),
      }).unaskedOwnAccount,
      declaredSourceServices: services.declared,
      sourceServicesOf: services.servicesOf,
      brokerProvider: "composio",
      database,
      auditStore: createAuditStore(database),
      credentials: createCredentialStore(database),
      encryptionKey: ENCRYPTION_KEY,
      policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
      approvalGate: (candidate) => serviceNeuf.gate(candidate),
      exchangeRefreshToken: (input) => exchangeRefreshTokenOverHttp(input),
    });
    const callInNeuf = (actorId: string, continuation: ApprovalContinuation) =>
      withApprovalContext(continuation, () =>
        storeNeuf.callTool({
          ref: `${serverId}/${continuation.toolName.split("__")[2] ?? ""}`,
          args: continuation.args as Record<string, unknown>,
          botId,
          actorId,
        }),
      );
    const executeNeuf = executeurValide(serviceNeuf.gate, storeNeuf);
    return { service: serviceNeuf, callIn: callInNeuf, execute: executeNeuf };
  };

  const executeApproved = executeurValide(service.gate, store);

  const fileDeReprise = createWorkQueue(database);

  /** La reprise prise par un serveur qui va s'arrêter ; la fonction rendue fait passer son bail. */
  const prisePuisArret = async (requestId: string) => {
    const [item] = await fileDeReprise.claim({
      kind: "approval.resume",
      owner: `docs-${suite}-arrete`,
      leaseMs: 60_000,
      only: sql`"work_items"."key" = ${requestId}`,
    });
    if (!item) throw new Error("Reprise attendue en file.");
    return async () => {
      await database
        .update(workItems)
        .set({
          leaseUntil: sql`now() - interval '1 second'`,
          updatedAt: sql`now() - interval '1 second'`,
          runAt: new Date("1979-01-01T00:00:00Z"),
        })
        .where(
          and(
            eq(workItems.kind, "approval.resume"),
            eq(workItems.key, requestId),
          ),
        );
    };
  };

  /** Une passe de la boucle de reprise d'un processus neuf, et ce qu'elle a fait. */
  const passeDeLaBoucle = async () => {
    const neuf = redemarrer();
    const executes: unknown[] = [];
    const tours: unknown[] = [];
    const avis: { id: string; text: string }[] = [];
    const runner: TurnRunner = async (input) => {
      tours.push(input);
      return { replyText: "Repris." };
    };
    await createApprovalResumeTick({
      recordDeadlineLine: async () => {},
      ecart: async () => null,
      approvalQueue: fileDeReprise,
      approvalOwner: `docs-${suite}-neuf`,
      approvalService: neuf.service,
      executeApprovedAction: async (action) => {
        executes.push(action);
        return neuf.execute(action);
      },
      database,
      auditStore: createAuditStore(database),
      responsibilityStore: {} as ResponsibilityStore,
      groupConversations: {
        continueWaiting: <T>(_approvalId: string, run: () => Promise<T>) =>
          run(),
        closeWaiting: async () => false,
      },
      approvalContinuationRunner: runner,
      channelStore: {
        recordActivity: async () => {},
      } as unknown as ChannelStore,
      actorFor: async (id) => ({ id, role: "user" }),
      sourceForCoordinationRun: async () => ({ channelId: `canal-${suite}` }),
      notify: async (_scope, input) => {
        avis.push({ id: input.id, text: input.text });
      },
    })();
    return { neuf, executes, tours, avis };
  };

  test("aucun second POST, la coupure dite une fois, et le rejeu n'écrit rien", async () => {
    const title = "Relevé du comité, coupure";
    const continuation = inConversation("create_document", {
      title,
      content: "Décisions du comité.",
      parentId: SHARED_PARENT,
    });
    expect((await settled(callIn(aliceId, continuation))).error).toBeInstanceOf(
      HeadlessToolSuspension,
    );
    const request = (await approvals.list(aliceId)).find(
      (row) => row.action.toolCallId === continuation.toolCallId,
    );
    if (!request) throw new Error("Carte attendue.");
    expect((await autoriserUneFois(aliceId, request.id)).status).toBe(
      "approved",
    );
    const arreter = await prisePuisArret(request.id);
    const posts = () =>
      fake.requests.filter(
        (r) =>
          r.method === "POST" &&
          r.path === `/external_api/v1.0/documents/${SHARED_PARENT}/children/`,
      ).length;
    const postsAvant = posts();
    const crees = fake.created.length;
    // Le serveur arrêté crée le document, puis reste pris dans le renommage.
    const relacher = fake.holdRenames();
    const premiers: string[] = [];
    const premier = settled(
      service.resume(aliceId, request.id, {
        validate: (action) =>
          service.validateReentry(action, () => executeApproved(action)),
        execute: executeApproved,
        continue: async ({ result }) => {
          premiers.push(result.content);
        },
      }),
    );
    try {
      const patchEnCours = () =>
        fake.requests.some(
          (r) =>
            r.method === "PATCH" &&
            r.path ===
              `/external_api/v1.0/documents/${fake.created[crees]?.id}/`,
        );
      for (let attente = 0; !patchEnCours() && attente < 400; attente += 1)
        await Bun.sleep(25);
      expect(patchEnCours()).toBe(true);
      expect(posts()).toBe(postsAvant + 1);
      await arreter();
      const avant = await approvals.get(aliceId, request.id);
      expect(avant.status).toBe("consumed");
      expect(avant.result).toBeFalsy();
      // Le document existe déjà, sous le nom de son fichier : son titre provisoire.
      const cree = fake.created[crees];
      expect(cree).toMatchObject({ parentId: SHARED_PARENT });
      expect(fake.documents.get(cree?.id ?? "")?.title).toBe(`${title}.md`);
      const ecritures = fake.requests.filter((r) => r.method !== "GET").length;

      const passe = await passeDeLaBoucle();

      // Ni création refaite, ni tour repris : la coupure est dite, une fois.
      expect(passe.executes).toEqual([]);
      expect(passe.tours).toEqual([]);
      expect(passe.avis).toEqual([
        { id: `approval:${request.id}:cut-off`, text: RESUME_CUT_OFF_LINE },
      ]);
      const close = await approvals.get(aliceId, request.id);
      expect(close.status).toBe("completed");
      expect(close.result?.error).toContain("cut off");
      // Le même appel, rejoué dans le processus neuf : la demande est close, rien ne part.
      const rejeu = await settled(passe.neuf.callIn(aliceId, continuation));
      expect(rejeu.error).toBeInstanceOf(ApprovalAlreadyAnsweredError);
      expect((rejeu.error as Error).message).toBe(close.result?.error ?? "");
      // Une passe de plus ne reprend rien.
      const encore = await passeDeLaBoucle();
      expect(encore.executes).toEqual([]);
      expect(encore.avis).toEqual([]);
      expect(fake.requests.filter((r) => r.method !== "GET").length).toBe(
        ecritures,
      );
      expect(posts()).toBe(postsAvant + 1);
      expect(fake.created).toHaveLength(crees + 1);
    } finally {
      // Le serveur arrêté, s'il revenait, n'écrase pas la réponse et ne reprend pas le fil.
      relacher();
      await premier;
    }
    expect(premiers).toEqual([]);
    expect((await approvals.get(aliceId, request.id)).result?.error).toContain(
      "cut off",
    );
    expect(posts()).toBe(postsAvant + 1);
    expect(fake.created).toHaveLength(crees + 1);
  });
});

/*
 * Escouade (#1430) : À LA REPRISE, LA VÉRIFICATION DU TITRE SUIT LA CARTE ACCEPTÉE. La liste lue avant
 * la carte peut l'être en entier à un moment et en partie à un autre (une panne passagère de Docs, un
 * 429). La ligne « Vérification du titre » entre dans l'empreinte de l'action : relue telle que la
 * liste répond à la reprise, elle faisait refuser un accord pourtant donné. Elle suit désormais la
 * carte. Un homonyme trouvé à la reprise, lui, refuse toujours.
 */
describe("#1430 · la vérification du titre à la reprise suit la carte acceptée", () => {
  const executeApproved = executeurValide(service.gate, store);

  /** La carte, avec la liste en panne (`panne`) ou non. */
  async function carte(args: Record<string, unknown>, panne: number | null) {
    const continuation = inConversation("create_document", args);
    fake.setListFailure(panne);
    try {
      expect(
        (await settled(callIn(aliceId, continuation))).error,
      ).toBeInstanceOf(HeadlessToolSuspension);
    } finally {
      fake.setListFailure(null);
    }
    const request = (await approvals.list(aliceId)).find(
      (row) => row.action.toolCallId === continuation.toolCallId,
    );
    if (!request) throw new Error("Carte attendue.");
    return request;
  }

  /** L'accord, puis la reprise, avec la liste en panne (`panne`) ou non. */
  async function accordPuisReprise(id: string, panne: number | null) {
    expect((await autoriserUneFois(aliceId, id)).status).toBe("approved");
    const answers: { content: string; error?: string }[] = [];
    fake.setListFailure(panne);
    try {
      await service.resume(aliceId, id, {
        validate: (action) =>
          service.validateReentry(action, () => executeApproved(action)),
        execute: executeApproved,
        continue: async ({ result }) => {
          answers.push(result);
        },
      });
    } finally {
      fake.setListFailure(null);
    }
    expect(answers).toHaveLength(1);
    return { answers, close: await approvals.get(aliceId, id) };
  }

  /** Créé une fois, sous ce titre, et la conversation reçoit le reçu, sans refus. */
  function creeUneFois(
    title: string,
    avant: number,
    reprise: Awaited<ReturnType<typeof accordPuisReprise>>,
  ) {
    // Créé sous le nom de son fichier, puis renommé (#637).
    const crees = fake.created.slice(avant);
    expect(crees.map((doc) => doc.title)).toEqual([`${title}.md`]);
    expect(fake.documents.get(String(crees[0]?.id))?.title).toBe(title);
    const enregistre = reprise.close.result;
    const rendu = reprise.answers[0];
    if (!enregistre || !rendu) throw new Error("Reçu attendu.");
    expect(enregistre.error).toBeUndefined();
    expect(rendu.error).toBeUndefined();
    expect(rendu.content).toContain(String(crees[0]?.id));
    expect(rendu.content).not.toContain("has changed");
  }

  test("liste en 503 à la carte, liste rétablie à la reprise : le document est créé une fois, sans refus", async () => {
    const title = "Relevé du comité, liste revenue";
    const request = await carte(
      { title, content: "Décisions du comité.", parentId: SHARED_PARENT },
      503,
    );
    expect(request.action.args).toMatchObject({
      titleCheck: VERIFICATION_TITRE_PARTIELLE,
    });
    const avant = fake.created.length;
    const reprise = await accordPuisReprise(request.id, null);
    creeUneFois(title, avant, reprise);
  });

  test("liste complète à la carte, 429 à la reprise : le document est créé une fois, sans refus", async () => {
    const title = "Note de cadrage, liste limitée";
    const request = await carte({ title, content: "Cadrage." }, null);
    expect(request.action.args).not.toHaveProperty("titleCheck");
    const avant = fake.created.length;
    const reprise = await accordPuisReprise(request.id, 429);
    creeUneFois(title, avant, reprise);
  });

  test("un homonyme créé entre la carte et la reprise refuse toujours, avec son lien, et rien n'est créé", async () => {
    const title = "Relevé du comité, doublon tardif";
    const request = await carte(
      { title, content: "Décisions du comité.", parentId: SHARED_PARENT },
      503,
    );
    const DOUBLON = "cccccccc-4444-4444-8444-cccccccccccc";
    fake.documents.set(DOUBLON, {
      id: DOUBLON,
      title: `${title}.md`,
      content: "Créé ailleurs entre-temps.",
      readers: ["alice", "bruno", "carole"],
      editors: ["alice"],
      parentId: SHARED_PARENT,
    });
    try {
      const avant = {
        created: fake.created.length,
        requests: fake.requests.length,
      };
      const reprise = await accordPuisReprise(request.id, null);
      const refus = notDoneOnRecheck(
        refusDocumentHomonyme(`${fake.docsOrigin}/docs/${DOUBLON}/`),
      );
      expect(reprise.close.result?.error).toBe(refus);
      expect(reprise.answers[0]?.content).toBe(refus);
      expect(fake.created).toHaveLength(avant.created);
      expect(
        fake.requests.slice(avant.requests).filter((r) => r.method !== "GET"),
      ).toEqual([]);
    } finally {
      fake.documents.delete(DOUBLON);
    }
  });
});
