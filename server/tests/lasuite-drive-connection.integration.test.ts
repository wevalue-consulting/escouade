// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  notDoneOnRecheck,
  OUTCOME_UNKNOWN,
} from "@openbot/shared/approval-outcomes";
import { readConnectPrompt } from "@openbot/shared/connect-prompt";
import {
  DEPOT_A_VERIFIER,
  DEPOT_CONTREDIT,
  REFUS_DEPOT,
  REFUS_STOCKAGE,
} from "@openbot/shared/lasuite-drive";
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
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agents,
  auditEvents,
  credentials,
  mcpServers,
  mcpTools,
  mcpUserCredentials,
  pluginGrants,
  users,
  workItems,
} from "../src/db/schema";
import { catalogueEntry } from "../src/plugins/catalogue";
import { exchangeRefreshTokenOverHttp } from "../src/plugins/plugin-store/model";
import { createPluginStore, PluginRefusedError } from "../src/plugins/store";
import {
  grantedTools,
  REFUSAL_MARKER,
  vendorAnswer,
} from "../src/plugins/tools";
import type { ResponsibilityStore } from "../src/responsibilities/types";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import {
  ADRESSE_DE_RECONNEXION,
  MORCEAUX_D_ADRESSE,
} from "./support/erreurs-la-suite";
import { startFakeLaSuiteDrive } from "./support/fake-lasuite-drive";
import {
  demandesRetirees,
  demandesTranchees,
  reprisesEnFile,
} from "./support/reprises-en-file";

/**
 * Escouade (#76) : Fichiers (Drive) de bout en bout dans le magasin de connecteurs, contre une vraie
 * base, un faux Fichiers, un faux stockage objet et un faux fournisseur d'identité.
 *
 * Ce qui est réel : la configuration lue dans l'environnement, le coffre chiffré, le choix du jeton
 * de la personne qui demande, l'échange du jeton de rafraîchissement et sa rotation, le transport
 * `lasuite-drive` choisi par le registre, la lecture du dossier avant la carte, la porte
 * d'approbation et sa base, l'audit. Ce qui est simulé : Fichiers, son stockage et le fournisseur
 * d'identité, aux adresses de la configuration (en http, admis par `MCP_ALLOWED_HOSTS`).
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const ENCRYPTION_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const serverId = "lasuite-drive";
const suite = randomUUID().slice(0, 8);
const botId = `drive_bot_${suite}`;
const aliceId = `drive_alice_${suite}`;
const brunoId = `drive_bruno_${suite}`;
/** #1418 : une personne dont la session hors ligne expire chez le fournisseur d'identité. */
const emileId = `drive_emile_${suite}`;
const people = [aliceId, brunoId, emileId];
const CLIENT = {
  clientId: `escouade-${suite}`,
  clientSecret: `secret-${suite}`,
};
const TOOLS = [
  "search_files",
  "list_files",
  "list_folder",
  "read_file",
  "upload_file",
] as const;

const ALICE_NOTE = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
/** Un dossier qu'Alice, Bruno et Carole ouvrent, et toute personne connectée qui a le lien. */
const SHARED_FOLDER = "cccccccc-1111-4111-8111-cccccccccccc";
const ALICE_SECRET = "Budget : 120 000 euros, confidentiel jusqu'au comité.";

const fake = startFakeLaSuiteDrive({
  items: [
    {
      id: ALICE_NOTE,
      title: "note-cadrage.md",
      type: "file",
      content: `# Cadrage\n\n${ALICE_SECRET}`,
      mimetype: "text/markdown",
      readers: ["alice"],
      editors: ["alice"],
    },
    {
      id: SHARED_FOLDER,
      title: "Comptes rendus de la direction",
      type: "folder",
      readers: ["alice", "bruno", "carole"],
      editors: ["alice"],
      linkReach: "authenticated",
    },
  ],
});
const CONFIGURATION = fake.environment();

const approvals = createApprovalStore(database);
const service = createApprovalService(approvals);
/** Les demandes que ce fichier a fait valider : chacune a mis une reprise en file (#327). */
const validees: string[] = [];

const store = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore: createAuditStore(database),
  credentials: createCredentialStore(database),
  encryptionKey: ENCRYPTION_KEY,
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
  approvalGate: (candidate) => service.gate(candidate),
  exchangeRefreshToken: (input) => exchangeRefreshTokenOverHttp(input),
});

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
) =>
  store.callTool({
    ref: `${serverId}/${toolName}`,
    args,
    botId,
    actorId,
  });

function inConversation(
  toolName: string,
  args: Record<string, unknown>,
  threadId = `drive-${suite}-${randomUUID()}`,
): ApprovalContinuation {
  return {
    runId: randomUUID(),
    threadId,
    toolCallId: randomUUID(),
    toolName: `mcp__${serverId}__${toolName}`,
    args,
    messages: [
      {
        id: "u1",
        role: "user",
        content: "Dépose le compte rendu dans Fichiers.",
      },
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

const executeApproved = createApprovedActionExecutor({
  sourceFor: async () => true,
  gate: service.gate,
  computerTools: async () => [],
  hostTools: () => [],
  callTool: (input) => store.callTool(input),
  credentialActorFor: async (id) => id,
  spendOneTimeConsent: async () => undefined,
  coordinationCall: async () => null,
  answer: vendorAnswer,
  privateShareToolRef: "bot/private_share",
  refusalMarker: "Refused.",
  personInitiator: { kind: "person" },
});

async function approveOnce(
  actorId: string,
  toolCallId: string,
  execute: typeof executeApproved = (action) =>
    callIn(actorId, parseApprovalContinuation(action.continuation)),
) {
  const [request] = (await approvals.list(actorId)).filter(
    (row) => row.action.toolCallId === toolCallId,
  );
  if (!request) throw new Error("the upload was not put to the person");
  expect((await service.decide(actorId, request.id, "allow_once")).status).toBe(
    "approved",
  );
  validees.push(request.id);
  await service.resume(actorId, request.id, {
    validate: (action) =>
      service.validateReentry(action, () => execute(action)),
    execute,
    continue: async () => undefined,
  });
  return request;
}

const REPORT = {
  filename: "compte-rendu-pivot.md",
  content: "# Compte rendu\n\nDécision : lancer le pilote en janvier 2027.",
};

/** Les fichiers que le faux a reçus au stockage, hors ceux de la configuration de départ. */
const uploaded = () =>
  [...fake.items.values()].filter(
    (item) => item.id.startsWith("00000000-") && item.uploadState === "ready",
  );

let approvedThreadId: string | undefined;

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
      title: "Fichiers",
      vendor: "La Suite numérique",
      // Une adresse gardée en base qui n'est pas celle de la configuration : jamais appelée.
      url: "https://fichiers.ailleurs.example/external_api/v1.0",
      provenance: "first-party",
    })
    .onConflictDoNothing();

  const entry = catalogueEntry(serverId);
  if (!entry) throw new Error("lasuite-drive is not in the catalogue");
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
   * Chaque « Autoriser une fois » met en file une reprise (`approval.resume`), que ce fichier fait
   * lui-même par `service.resume` : la file garderait des éléments qui ne mènent plus à rien, et
   * qu'une autre suite prendrait avant les siens. Ce qui reste est relu par les demandes du fichier
   * (#327), avant que la suppression des personnes ne les emporte.
   */
  const tranchees = await demandesTranchees(database, people);
  // Une demande retirée met aussi sa reprise en file, sans décision : ce fichier n'en a aucune (#355).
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
  // La base voit les décisions que le fichier a prises, chacune a mis sa reprise en file (la
  // dernière vérification porte donc sur quelque chose), et aucune n'y reste.
  expect(tranchees).toEqual([...validees].sort());
  expect(retirees).toEqual([]);
  expect(enFile).toEqual(tranchees);
  expect(laissees).toEqual([]);
  expect(fake.forbiddenRequests).toEqual([]);
  expect(fake.elsewhereRequests).toEqual([]);
  for (const sent of fake.storageRequests) {
    expect(sent.headers.authorization).toBeUndefined();
  }
});

describe("chacun ses fichiers, avec son propre jeton", () => {
  test("#1980 : sans compte connecté, un dépôt à la racine demande la connexion avant toute carte", async () => {
    // Une personne sans aucun accès à Fichiers.
    const cartes = (await approvals.list(brunoId)).length;
    const requetes = fake.requests.length;
    const { error } = await settled(
      callIn(brunoId, inConversation("upload_file", REPORT)),
    );
    expect(error).not.toBeInstanceOf(HeadlessToolSuspension);
    expect(String(error)).toContain("[connect-app]");
    expect((await approvals.list(brunoId)).length).toBe(cartes);
    expect(fake.requests.length).toBe(requetes);
  });

  test("une personne qui n'a pas connecté son compte est refusée avant le réseau", async () => {
    const before = {
      drive: fake.requests.length,
      idp: fake.tokenRequests.length,
    };
    const { error } = await settled(call(brunoId, "list_files"));
    expect(error).toBeInstanceOf(PluginRefusedError);
    expect(fake.tokenRequests.length).toBe(before.idp);
    expect(fake.requests.length).toBe(before.drive);
  });

  test("Alice liste et lit ses fichiers, avec son jeton, à l'adresse de la configuration", async () => {
    const listed = await call(aliceId, "list_files");
    expect(listed.isError).toBe(false);
    expect(listed.text).toContain("note-cadrage.md");
    expect(fake.tokenRequests.at(-1)?.get("client_id")).toBe(CLIENT.clientId);
    expect(fake.tokenRequests.at(-1)?.get("refresh_token")).toStartWith(
      "refresh-alice-",
    );
    expect(fake.requests.at(-1)?.owner).toBe("alice");

    const read = await call(aliceId, "read_file", { fileId: ALICE_NOTE });
    expect(read.isError).toBe(false);
    expect(read.text).toContain(ALICE_SECRET);
    expect(read.text).not.toMatch(/access-|refresh-/);
  });

  test("Bruno, une fois connecté, ne lit pas les fichiers d'Alice", async () => {
    await store.recordConnection({
      serverId,
      userId: brunoId,
      refreshToken: fake.issueRefreshToken("bruno"),
      scope: "openid offline_access",
    });
    const crossed = await call(brunoId, "read_file", { fileId: ALICE_NOTE });
    expect(crossed.isError).toBe(true);
    expect(crossed.text).not.toContain(ALICE_SECRET);
  });

  test("l'audit garde qui, quoi et les identifiants, jamais le contenu ni le jeton", async () => {
    await call(aliceId, "read_file", { fileId: ALICE_NOTE });
    const rows = (await trail()).filter(
      (row) =>
        row.eventType === "mcp.call_succeeded" &&
        (row.payload as { tool?: string }).tool === "read_file",
    );
    expect(rows.at(-1)?.payload).toMatchObject({
      actor: aliceId,
      server: serverId,
      tool: "read_file",
      effect: "read",
      identifiers: { fileId: ALICE_NOTE },
    });
    for (const row of await trail()) {
      const written = JSON.stringify(row.payload);
      expect(written).not.toContain(ALICE_SECRET);
      expect(written).not.toMatch(/access-alice|refresh-alice|access-bruno/);
    }
  });

  test("l'adresse de reconnexion d'une réponse d'erreur n'arrive ni au modèle ni au registre, quel que soit le statut (#372)", async () => {
    const before = (await trail()).length;
    for (const status of [403, 400, 409]) {
      fake.refuseWith({
        status,
        body: {
          error: "the authentication session has expired",
          refresh_url: ADRESSE_DE_RECONNEXION,
        },
      });
      try {
        const answer = await call(aliceId, "list_files");
        expect(answer.isError).toBe(true);
        expect(answer.text).toStartWith(
          `Drive refused this request (${status}): error: the authentication session has expired.`,
        );
        for (const morceau of MORCEAUX_D_ADRESSE) {
          expect(answer.text).not.toContain(morceau);
        }
      } finally {
        fake.refuseWith(null);
      }
    }
    const failed = (await trail())
      .slice(before)
      .filter(
        (row) =>
          row.eventType === "mcp.call_failed" &&
          (row.payload as { tool?: string }).tool === "list_files",
      );
    expect(
      failed.map((row) => (row.payload as { failure?: string }).failure),
    ).toEqual(
      [403, 400, 409].map((status) =>
        expect.stringContaining(
          `Drive refused this request (${status}): error: the authentication session has expired.`,
        ),
      ),
    );
    for (const row of (await trail()).slice(before)) {
      const written = JSON.stringify(row.payload);
      for (const morceau of MORCEAUX_D_ADRESSE) {
        expect(written).not.toContain(morceau);
      }
    }
  });
});

describe("déposer un fichier passe par la personne, à chaque fois", () => {
  test("suspendu tant que la personne n'a pas validé, déposé après « Autoriser une fois »", async () => {
    const continuation = inConversation("upload_file", REPORT);
    approvedThreadId = continuation.threadId;
    const before = {
      drive: fake.requests.length,
      storage: fake.storageRequests.length,
    };
    const { error } = await settled(callIn(aliceId, continuation));
    expect(error).toBeInstanceOf(HeadlessToolSuspension);
    // Rien n'est déposé : ni réservation, ni contenu. #1980 : seuls les noms de la racine sont lus, avec le
    // compte d'Alice, sans envoyer le nom proposé.
    const lues = fake.requests.slice(before.drive);
    expect(lues.map((r) => [r.method, r.owner])).toEqual([["GET", "alice"]]);
    expect(lues[0]?.path).toEndWith("/items/");
    expect(JSON.stringify(lues)).not.toContain(REPORT.filename);
    expect(fake.storageRequests.length).toBe(before.storage);
    expect(uploaded()).toEqual([]);

    const [request] = (await approvals.list(aliceId)).filter(
      (row) => row.action.toolCallId === continuation.toolCallId,
    );
    if (!request) throw new Error("the upload was not put to the person");
    expect(request.action.policy).toMatchObject({
      behaviour: "ask",
      source: "safety",
      closed: true,
      reason: catalogueEntry(serverId)?.alwaysAskReasons?.upload_file,
    });
    for (const decision of ["allow_always", "allow_conversation"] as const) {
      const refused = await settled(
        service.decide(aliceId, request.id, decision),
      );
      expect(refused.error).toBeInstanceOf(ApprovalRefusedError);
    }
    expect(uploaded()).toEqual([]);

    await approveOnce(aliceId, continuation.toolCallId);
    const done = uploaded();
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({
      title: REPORT.filename,
      readers: ["alice"],
    });
    expect(new TextDecoder().decode(done[0]?.content as Uint8Array)).toBe(
      REPORT.content,
    );
    const audited = (await trail()).filter(
      (row) =>
        row.eventType === "mcp.call_succeeded" &&
        (row.payload as { tool?: string }).tool === "upload_file",
    );
    expect(audited.at(-1)?.payload).toMatchObject({
      actor: aliceId,
      effect: "write",
      identifiers: { fileId: done[0]?.id },
    });
    for (const row of await trail()) {
      const written = JSON.stringify(row.payload);
      expect(written).not.toContain("compte-rendu-pivot");
      expect(written).not.toContain("lancer le pilote");
    }
  });

  test("le dépôt suivant est soumis de nouveau, dans la même conversation", async () => {
    expect(approvedThreadId).toBeDefined();
    const { error } = await settled(
      callIn(
        aliceId,
        inConversation(
          "upload_file",
          { ...REPORT, filename: "compte-rendu-pivot-2.md" },
          approvedThreadId,
        ),
      ),
    );
    expect(error).toBeInstanceOf(HeadlessToolSuspension);
    expect(uploaded()).toHaveLength(1);
  });

  test("#1980 : le même nom à la racine est refusé avant la carte, et rien ne part", async () => {
    const avant = {
      cartes: (await approvals.list(aliceId)).length,
      stockage: fake.storageRequests.length,
      requetes: fake.requests.length,
    };
    for (const content of [REPORT.content, "Une autre version."]) {
      const { error } = await settled(
        callIn(aliceId, inConversation("upload_file", { ...REPORT, content })),
      );
      expect(error).toBeInstanceOf(PluginRefusedError);
      expect(String(error)).toContain(REFUS_DEPOT.doublonRacine);
    }
    expect((await approvals.list(aliceId)).length).toBe(avant.cartes);
    expect(fake.storageRequests.length).toBe(avant.stockage);
    expect(
      fake.requests.slice(avant.requetes).every((r) => r.method === "GET"),
    ).toBe(true);
    expect(uploaded()).toHaveLength(1);
  });

  test("à la racine, seul le même appel encore autorisé retrouve le reçu texte (#1085)", async () => {
    const args = { filename: "reprise.txt", content: "Décision du comité." };
    const continuation = inConversation("upload_file", args);
    const { error } = await settled(callIn(aliceId, continuation));
    expect(error).toBeInstanceOf(HeadlessToolSuspension);
    const before = fake.storageRequests.length;
    const request = await approveOnce(
      aliceId,
      continuation.toolCallId,
      executeApproved,
    );
    const receipt = (await approvals.get(aliceId, request.id)).result;
    const writes = fake.requests.length;
    const tokens = fake.tokenRequests.length;
    const replay = await callIn(aliceId, continuation);
    expect(replay.isError).toBe(false);
    expect(vendorAnswer(replay)).toBe(receipt?.content ?? "");
    const files = uploaded().filter((file) => file.title === args.filename);
    expect(files).toHaveLength(1);
    expect(files[0].readers).toEqual(["alice"]);
    expect(replay.text).toContain(files[0].id);
    const changed = await settled(
      callIn(aliceId, {
        ...continuation,
        args: { ...args, content: "Décision modifiée." },
      }),
    );
    expect(changed.error).toBeInstanceOf(ApprovalRefusedError);
    const ref = `${serverId}/upload_file`;
    await store.revoke("mcp", ref, botId, aliceId);
    try {
      const denied = await settled(callIn(aliceId, continuation));
      expect(denied.error).toBeInstanceOf(PluginRefusedError);
    } finally {
      await store.grant("mcp", ref, botId, aliceId);
    }
    const active = (await vaultRowsOf(aliceId)).find((row) => !row.revokedAt);
    if (!active) throw new Error("Connexion de test absente.");
    await createCredentialStore(database).revoke(active.id);
    try {
      const denied = await settled(callIn(aliceId, continuation));
      expect(denied.error).toBeInstanceOf(PluginRefusedError);
      expect(String(denied.error)).toContain("reçu");
    } finally {
      await store.recordConnection({
        serverId,
        userId: aliceId,
        refreshToken: fake.issueRefreshToken("alice"),
        scope: "openid offline_access",
      });
    }
    expect(fake.requests).toHaveLength(writes);
    expect(fake.tokenRequests).toHaveLength(tokens);
    expect(fake.storageRequests).toHaveLength(before + 1);
    const read = await call(aliceId, "read_file", { fileId: files[0].id });
    expect(read.isError).toBe(false);
    expect(read.text).toContain(args.content);
  });

  // L’exécuteur de reprise lève l’erreur. Couvrir aussi un appel direct
  // et le cas où seul le texte de vendorAnswer a été conservé.
  const executeText: typeof executeApproved = (action) =>
    callIn(aliceId, parseApprovalContinuation(action.continuation)).then(
      vendorAnswer,
    );
  for (const [mode, execute] of [
    ["reprise", executeApproved],
    ["objet", undefined],
    ["texte", executeText],
  ] as const) {
    test(`à la racine, l’échec du dépôt reste un échec au rejeu (${mode}, #1085)`, async () => {
      const continuation = inConversation("upload_file", {
        ...REPORT,
        filename: `echec-${mode}.md`,
      });
      const { error } = await settled(callIn(aliceId, continuation));
      expect(error).toBeInstanceOf(HeadlessToolSuspension);
      const ecritures = () =>
        fake.requests.filter((r) => r.method !== "GET").length;
      const before = ecritures();
      const storage = fake.storageRequests.length;
      fake.refuseWith({
        status: 403,
        body: { error: "Dépôt refusé." },
        ecrituresSeules: true,
      });
      try {
        const request = await approveOnce(
          aliceId,
          continuation.toolCallId,
          execute,
        );
        const replay = await settled(callIn(aliceId, continuation));
        if (mode === "reprise") {
          const receipt = (await approvals.get(aliceId, request.id)).result;
          expect(receipt?.error).toContain("403");
          expect(replay.error).toBeInstanceOf(ApprovalAlreadyAnsweredError);
          expect((replay.error as Error).message).toBe(receipt?.error ?? "");
        } else {
          expect(replay.value?.isError).toBe(true);
          expect(replay.value?.text).toContain("403");
        }
        expect(ecritures()).toBe(before + 1);
        expect(fake.storageRequests).toHaveLength(storage);
      } finally {
        fake.refuseWith(null);
      }
    });
  }

  test("après perte de la confirmation, le modèle et le fil invitent à vérifier sans redéposer (#1244)", async () => {
    const filename = "relecture-atlas.txt";
    const continuation = inConversation("upload_file", {
      filename,
      content: "Décision du comité.",
      folderId: SHARED_FOLDER,
    });
    const { error } = await settled(callIn(aliceId, continuation));
    expect(error).toBeInstanceOf(HeadlessToolSuspension);
    const request = (await approvals.list(aliceId)).find(
      (row) => row.action.toolCallId === continuation.toolCallId,
    );
    if (!request) throw new Error("Carte attendue.");
    const before = fake.requests.length;
    const storage = fake.storageRequests.length;
    await service.decide(aliceId, request.id, "allow_once");
    validees.push(request.id);
    fake.cutUploadAnswer(true);
    const answers: string[] = [];
    try {
      await service.resume(aliceId, request.id, {
        validate: (action) =>
          service.validateReentry(action, () => executeApproved(action)),
        execute: executeApproved,
        continue: async ({ result }) => {
          answers.push(result.content);
        },
      });
    } finally {
      fake.cutUploadAnswer(false);
    }
    expect(answers).toEqual([DEPOT_A_VERIFIER]);
    const files = uploaded().filter((item) => item.title === filename);
    expect(files).toHaveLength(1);
    expect(files[0]?.parentId).toBe(SHARED_FOLDER);
    expect(
      (await trail()).findLast((row) => row.eventType === "mcp.call_failed")
        ?.payload,
    ).toMatchObject({
      failure: DEPOT_A_VERIFIER,
      identifiers: { fileId: files[0]?.id, folderId: SHARED_FOLDER },
    });
    const restored = createApprovalService(createApprovalStore(database));
    const receipt = (await restored.inbox(aliceId)).requests.find(
      (row) => row.id === request.id,
    );
    expect(receipt).toMatchObject({
      status: "completed",
      result: { error: DEPOT_A_VERIFIER },
    });
    expect(Boolean(receipt?.consumedAt)).toBe(true);
    const replay = await settled(callIn(aliceId, continuation));
    expect(replay.error).toBeInstanceOf(ApprovalAlreadyAnsweredError);
    expect((replay.error as Error).message).toBe(DEPOT_A_VERIFIER);
    const folder = fake.items.get(SHARED_FOLDER);
    if (!folder) throw new Error("Dossier partagé absent.");
    const editors = folder.editors;
    try {
      folder.editors = [];
      const denied = await settled(callIn(aliceId, continuation));
      expect(denied.error).toMatchObject({
        message: REFUS_DEPOT.recuInaccessible,
      });
    } finally {
      folder.editors = editors;
    }
    expect(
      fake.requests.slice(before).filter((r) => r.method === "POST"),
    ).toHaveLength(2);
    expect(fake.storageRequests).toHaveLength(storage + 1);
    fake.items.delete(files[0].id);
  });

  test("une confirmation qui nomme un autre fichier : reçu, registre et fil gardent la référence réservée (#1246)", async () => {
    const filename = "releve-contredit.txt";
    const continuation = inConversation("upload_file", {
      filename,
      content: "Relevé du comité.",
      folderId: SHARED_FOLDER,
    });
    const { error } = await settled(callIn(aliceId, continuation));
    expect(error).toBeInstanceOf(HeadlessToolSuspension);
    const request = (await approvals.list(aliceId)).find(
      (row) => row.action.toolCallId === continuation.toolCallId,
    );
    if (!request) throw new Error("Carte attendue.");
    const before = fake.requests.length;
    const storage = fake.storageRequests.length;
    const autre = randomUUID();
    await service.decide(aliceId, request.id, "allow_once");
    validees.push(request.id);
    fake.answerUploadWith((summary) => ({
      ...summary,
      id: autre,
      title: "Autre fichier.txt",
    }));
    const answers: string[] = [];
    try {
      await service.resume(aliceId, request.id, {
        validate: (action) =>
          service.validateReentry(action, () => executeApproved(action)),
        execute: executeApproved,
        continue: async ({ result }) => {
          answers.push(result.content);
        },
      });
    } finally {
      fake.answerUploadWith(undefined);
    }
    const files = uploaded().filter((item) => item.title === filename);
    try {
      expect(answers).toEqual([DEPOT_CONTREDIT]);
      expect(files).toHaveLength(1);
      const reserve = files[0];
      if (!reserve) throw new Error("Fichier réservé absent.");
      expect(reserve.parentId).toBe(SHARED_FOLDER);
      expect(
        (await trail()).findLast((row) => row.eventType === "mcp.call_failed")
          ?.payload,
      ).toMatchObject({
        failure: DEPOT_CONTREDIT,
        identifiers: { fileId: reserve.id, folderId: SHARED_FOLDER },
      });
      // La relecture du fil, après redémarrage : le reçu garde le conseil, sans lien vers l'autre.
      const restored = createApprovalService(createApprovalStore(database));
      const receipt = (await restored.inbox(aliceId)).requests.find(
        (row) => row.id === request.id,
      );
      expect(receipt).toMatchObject({
        status: "completed",
        result: { error: DEPOT_CONTREDIT },
      });
      expect(JSON.stringify(receipt)).not.toContain(autre);
      const replay = await settled(callIn(aliceId, continuation));
      expect(replay.error).toBeInstanceOf(ApprovalAlreadyAnsweredError);
      expect((replay.error as Error).message).toBe(DEPOT_CONTREDIT);
      // Une réservation et une confirmation ; un seul envoi au stockage.
      expect(
        fake.requests.slice(before).filter((r) => r.method === "POST"),
      ).toHaveLength(2);
      expect(fake.storageRequests).toHaveLength(storage + 1);
    } finally {
      for (const file of files) fake.items.delete(file.id);
    }
  });

  test("le doublon en 26e position suspend le dépôt avant la carte (#1081)", async () => {
    const folderId = randomUUID();
    fake.items.set(folderId, {
      id: folderId,
      title: "Devis",
      type: "folder",
      readers: ["alice"],
      editors: ["alice"],
    });
    const files = Array.from({ length: 26 }, (_, index) => ({
      id: randomUUID(),
      parentId: folderId,
      title: `DEV-FICTIF-${index + 1}.txt`,
      type: "file" as const,
      readers: [],
      editors: [],
    }));
    for (const file of files) fake.items.set(file.id, file);
    try {
      const first = await call(aliceId, "list_folder", { folderId });
      expect(first.text).toContain(files[24].title);
      expect(first.text).not.toContain(files[25].title);
      const cursor = first.note?.match(/cursor "([^"]+)"/)?.[1];
      expect(cursor).toBeDefined();
      const last = await call(aliceId, "list_folder", { folderId, cursor });
      expect(last.text).toContain(files[25].title);
      expect(last.note).toBeUndefined();

      const before = fake.requests.length;
      const beforeStorage = fake.storageRequests.length;
      const continuation = inConversation("upload_file", {
        filename: files[25].title,
        content: "Contenu différent",
        folderId,
      });
      const { error } = await settled(callIn(aliceId, continuation));
      expect(error).toBeInstanceOf(PluginRefusedError);
      expect(String(error)).toContain(REFUS_DEPOT.doublon);
      expect(
        (await approvals.list(aliceId)).some(
          (row) => row.action.toolCallId === continuation.toolCallId,
        ),
      ).toBe(false);
      expect(
        fake.requests
          .slice(before)
          .map(({ method, query, owner }) => ({ method, query, owner })),
      ).toEqual([
        { method: "GET", query: {}, owner: "alice" },
        { method: "GET", query: { ordering: "-updated_at" }, owner: "alice" },
        {
          method: "GET",
          query: { ordering: "-updated_at", page: "2" },
          owner: "alice",
        },
      ]);
      expect(fake.items.has(files[25].id)).toBe(true);
      expect(fake.storageRequests).toHaveLength(beforeStorage);
    } finally {
      for (const file of files) fake.items.delete(file.id);
      fake.items.delete(folderId);
    }
  });

  test("un dépôt réservé à des personnes précises, dans un dossier partagé : suspendu avant la carte, sans réseau ni contenu au registre (#1080)", async () => {
    const folderId = randomUUID();
    fake.items.set(folderId, {
      id: folderId,
      title: "Comité",
      type: "folder",
      readers: ["alice", "bruno"],
      editors: ["alice"],
    });
    const content = "Compte rendu réservé au comité de pilotage.";
    try {
      const trace = (await trail()).length;
      const before = fake.requests.length;
      const storage = fake.storageRequests.length;
      const tokens = fake.tokenRequests.length;
      const reserve = inConversation("upload_file", {
        filename: "cr-comite.md",
        content,
        folderId,
        restrictedAudience: true,
      });
      const { error } = await settled(callIn(aliceId, reserve));
      expect(error).toBeInstanceOf(PluginRefusedError);
      expect(String(error)).toContain(REFUS_DEPOT.diffusionRestreinte);
      expect(
        (await approvals.list(aliceId)).some(
          (row) => row.action.toolCallId === reserve.toolCallId,
        ),
      ).toBe(false);
      // Ni lecture du dossier, ni jeton, ni envoi au stockage.
      expect(fake.requests).toHaveLength(before);
      expect(fake.tokenRequests).toHaveLength(tokens);
      expect(fake.storageRequests).toHaveLength(storage);
      // Le registre garde le refus, sans le contenu.
      const ecrit = (await trail()).slice(trace);
      expect(ecrit.length).toBeGreaterThan(0);
      for (const row of ecrit)
        expect(JSON.stringify(row.payload)).not.toContain(content);

      // Le partage vérifié, la personne le dit : le même dépôt arrive à la carte, sans la réserve.
      const sans = inConversation("upload_file", {
        filename: "cr-comite.md",
        content,
        folderId,
        restrictedAudience: false,
      });
      const ouvert = await settled(callIn(aliceId, sans));
      expect(ouvert.error).toBeInstanceOf(HeadlessToolSuspension);
      const carte = (await approvals.list(aliceId)).find(
        (row) => row.action.toolCallId === sans.toolCallId,
      );
      expect(carte?.status).toBe("pending");
      expect(JSON.stringify(carte?.action.args)).not.toContain(
        "restrictedAudience",
      );
      expect(fake.storageRequests).toHaveLength(storage);
    } finally {
      fake.items.delete(folderId);
    }
  });

  test("le stockage plein : le fil le dit en français, puis une nouvelle demande dépose une seule copie (#1253)", async () => {
    const filename = "releve-stockage-plein.txt";
    const args = {
      filename,
      content: "Relevé du comité.",
      folderId: SHARED_FOLDER,
    };
    const continuation = inConversation("upload_file", args);
    const { error } = await settled(callIn(aliceId, continuation));
    expect(error).toBeInstanceOf(HeadlessToolSuspension);
    const request = (await approvals.list(aliceId)).find(
      (row) => row.action.toolCallId === continuation.toolCallId,
    );
    if (!request) throw new Error("Carte attendue.");
    const before = fake.requests.length;
    const storage = fake.storageRequests.length;
    await service.decide(aliceId, request.id, "allow_once");
    validees.push(request.id);
    fake.storageRefusesWith(507);
    const answers: string[] = [];
    try {
      await service.resume(aliceId, request.id, {
        validate: (action) =>
          service.validateReentry(action, () => executeApproved(action)),
        execute: executeApproved,
        continue: async ({ result }) => {
          answers.push(result.content);
        },
      });
      expect(answers).toEqual([REFUS_STOCKAGE.plein]);
      // Rien dans Fichiers : l'entrée réservée reste en attente, hors des listes.
      expect(uploaded().filter((item) => item.title === filename)).toEqual([]);
      const pending = [...fake.items.values()].filter(
        (item) => item.title === filename,
      );
      expect(pending.map((item) => item.uploadState)).toEqual(["pending"]);
      const reserved = pending[0];
      if (!reserved) throw new Error("Entrée réservée absente.");
      const failed = (await trail()).findLast(
        (row) => row.eventType === "mcp.call_failed",
      )?.payload;
      expect(failed).toMatchObject({
        failure: REFUS_STOCKAGE.plein,
        identifiers: { fileId: reserved.id, folderId: SHARED_FOLDER },
      });
      // Ni adresse de transfert, ni jeton, ni réponse du stockage dans le registre.
      expect(JSON.stringify(failed)).not.toMatch(
        /X-Amz|127\.0\.0\.1|XMinio|Bearer|access-/,
      );
      // Le sujet rouvert, par un service neuf : le même motif, et le rejeu ne renvoie rien.
      const restored = createApprovalService(createApprovalStore(database));
      const receipt = (await restored.inbox(aliceId)).requests.find(
        (row) => row.id === request.id,
      );
      expect(receipt).toMatchObject({
        status: "completed",
        result: { error: REFUS_STOCKAGE.plein },
      });
      const replay = await settled(callIn(aliceId, continuation));
      expect(replay.error).toBeInstanceOf(ApprovalAlreadyAnsweredError);
      expect((replay.error as Error).message).toBe(REFUS_STOCKAGE.plein);
      expect(fake.storageRequests).toHaveLength(storage + 1);
      expect(
        fake.requests.slice(before).filter((r) => r.method === "POST"),
      ).toHaveLength(1);
    } finally {
      fake.storageRefusesWith(null);
    }

    /*
     * Le stockage rétabli, une nouvelle demande, validée de nouveau, dépose une seule copie.
     * L'entrée en attente reste chez Fichiers : hors des listes, elle ne bloque pas le contrôle
     * du doublon, mais Fichiers nomme la nouvelle copie avec le suffixe suivant.
     */
    const copie = "releve-stockage-plein_01.txt";
    try {
      const nouvelle = inConversation("upload_file", args);
      const suspended = await settled(callIn(aliceId, nouvelle));
      expect(suspended.error).toBeInstanceOf(HeadlessToolSuspension);
      const recu = await approveOnce(
        aliceId,
        nouvelle.toolCallId,
        executeApproved,
      );
      const files = uploaded().filter((item) =>
        [filename, copie].includes(item.title),
      );
      expect(files.map((item) => item.title)).toEqual([copie]);
      expect(files[0]?.parentId).toBe(SHARED_FOLDER);
      expect(new TextDecoder().decode(files[0]?.content as Uint8Array)).toBe(
        args.content,
      );
      expect(
        [...fake.items.values()]
          .filter((item) => item.title === filename)
          .map((item) => item.uploadState),
      ).toEqual(["pending"]);
      expect((await approvals.get(aliceId, recu.id)).result?.content).toContain(
        `Uploaded [${copie}]`,
      );
      expect(fake.storageRequests).toHaveLength(storage + 2);
    } finally {
      for (const item of [...fake.items.values()])
        if (item.title === filename || item.title === copie)
          fake.items.delete(item.id);
    }
  });

  test("dans un dossier partagé, la carte nomme le dossier et qui le voit", async () => {
    const continuation = inConversation("upload_file", {
      filename: "releve.txt",
      content: "Relevé court.",
      folderId: SHARED_FOLDER,
      folderTitle: "Dossier privé d'Alice",
    });
    const { error } = await settled(callIn(aliceId, continuation));
    expect(error).toBeInstanceOf(HeadlessToolSuspension);
    const [request] = (await approvals.list(aliceId)).filter(
      (row) => row.action.toolCallId === continuation.toolCallId,
    );
    expect(request?.action.args).toEqual({
      filename: "releve.txt",
      content: "Relevé court.",
      folderId: SHARED_FOLDER,
      folderTitle: "Comptes rendus de la direction",
      folderAccess:
        "Visible de 3 accès nommés (personnes ou équipes), et de toute personne connectée qui a le lien.",
    });
    await approveOnce(aliceId, continuation.toolCallId);
    const inFolder = uploaded().filter(
      (item) => item.parentId === SHARED_FOLDER,
    );
    expect(inFolder).toHaveLength(1);
    // #1081 : perte du retour après un dépôt réussi. Le même appel retrouve
    // son reçu. Même nom et mêmes arguments dans un nouvel appel : doublon.
    const writes = fake.requests.length;
    const storage = fake.storageRequests.length;
    const replay = await callIn(aliceId, continuation);
    expect(replay.isError).toBe(false);
    expect(replay.text).toContain(inFolder[0].id);
    const changed = await settled(
      callIn(aliceId, {
        ...continuation,
        args: {
          ...(request?.action.args as object),
          content: "Contenu modifié",
        },
      }),
    );
    expect(changed.error).toBeInstanceOf(ApprovalRefusedError);
    const again = await settled(
      callIn(aliceId, { ...continuation, toolCallId: randomUUID() }),
    );
    expect(again.error).toBeInstanceOf(PluginRefusedError);
    expect(String(again.error)).toContain(REFUS_DEPOT.doublon);
    const folder = fake.items.get(SHARED_FOLDER);
    if (!folder) throw new Error("Dossier partagé absent.");
    const editors = folder.editors;
    try {
      folder.editors = [];
      const denied = await settled(callIn(aliceId, continuation));
      expect(denied.error).toBeInstanceOf(PluginRefusedError);
      expect(String(denied.error)).toContain(REFUS_DEPOT.recuInaccessible);
    } finally {
      folder.editors = editors;
    }
    // #1046 (lot 3) : la même relecture, Fichiers en panne (503). Le dépôt a eu lieu : le refus
    // renvoie aussi au dépôt précédent, sans dire de redemander.
    fake.refuseWith({ status: 503, body: { detail: "Upstream overloaded." } });
    try {
      const enPanne = await settled(callIn(aliceId, continuation));
      expect(enPanne.error).toBeInstanceOf(PluginRefusedError);
      expect(enPanne.error).toMatchObject({
        message: REFUS_DEPOT.recuInaccessible,
      });
    } finally {
      fake.refuseWith(null);
    }
    expect(fake.requests.slice(writes).every((r) => r.method === "GET")).toBe(
      true,
    );
    expect(fake.storageRequests).toHaveLength(storage);
  });

  test("Fichiers distingue les dossiers Devis et vérifie leur chemin avant dépôt (#1182)", async () => {
    const racine = randomUUID();
    const culture = randomUUID();
    const finances = randomUUID();
    const devis = randomUUID();
    const autreDevis = randomUUID();
    const dossier = (id: string, title: string, parentId?: string) => {
      const item = {
        id,
        title,
        type: "folder" as const,
        readers: ["alice"],
        editors: ["alice"],
        ...(parentId ? { parentId } : {}),
      };
      fake.items.set(id, item);
      return item;
    };
    const atlas = dossier(racine, "Classement Atlas");
    const premier = dossier(culture, "Culture", racine);
    const second = dossier(finances, "Finances", racine);
    const cible = dossier(devis, "Devis", culture);
    dossier(autreDevis, "Devis", finances);
    const demande = (folderId: string) =>
      inConversation("upload_file", {
        filename: "copie.txt",
        content: "Proposition",
        folderId,
        folderTitle: "Chemin proposé",
        driveFolderDigest: "invention",
      });
    const carte = async (folderId: string, chemin: string) => {
      const continuation = demande(folderId);
      const avant = fake.requests.length;
      const { error } = await settled(callIn(aliceId, continuation));
      expect(error).toBeInstanceOf(HeadlessToolSuspension);
      const request = (await approvals.list(aliceId)).find(
        (row) => row.action.toolCallId === continuation.toolCallId,
      );
      expect(request?.action.args).toMatchObject({ folderTitle: chemin });
      expect(request?.action.args).not.toHaveProperty("driveFolderDigest");
      const lectures = fake.requests.slice(avant);
      expect(lectures).toHaveLength(4);
      expect(
        lectures.every((r) => r.method === "GET" && r.owner === "alice"),
      ).toBe(true);
      return continuation;
    };
    try {
      const chemin = "Classement Atlas › Culture › Devis";
      for (const changement of ["renommage", "déplacement", "retrait"]) {
        const appel = await carte(devis, chemin);
        const avant = fake.requests.length;
        if (changement === "renommage") premier.title = "Tourisme";
        if (changement === "déplacement") {
          // Un autre parent de même nom : le texte seul ne suffit pas.
          second.title = "Culture";
          cible.parentId = finances;
        }
        if (changement === "retrait") atlas.readers = [];
        const request = await approveOnce(
          aliceId,
          appel.toolCallId,
          executeApproved,
        );
        const refus = (await approvals.get(aliceId, request.id)).result?.error;
        expect(refus).toBeTruthy();
        expect(
          fake.requests.slice(avant).every((r) => r.method === "GET"),
        ).toBe(true);
        if (changement === "retrait") {
          expect(refus).not.toContain("Classement Atlas");
          const sansAcces = await settled(callIn(aliceId, demande(devis)));
          expect(sansAcces.error).toBeInstanceOf(PluginRefusedError);
          expect(String(sansAcces.error)).toContain("Vérifiez");
          expect(String(sansAcces.error)).not.toContain("Classement Atlas");
        }
        premier.title = "Culture";
        second.title = "Finances";
        cible.parentId = culture;
        atlas.readers = ["alice"];
      }
      const ok = await carte(autreDevis, "Classement Atlas › Finances › Devis");
      await approveOnce(aliceId, ok.toolCallId, executeApproved);
      await callIn(aliceId, ok);
      expect(uploaded().filter((item) => item.parentId === devis)).toHaveLength(
        0,
      );
      expect(
        uploaded().filter((item) => item.parentId === autreDevis),
      ).toHaveLength(1);
    } finally {
      for (const item of fake.items.values())
        if (item.parentId === autreDevis) fake.items.delete(item.id);
      for (const id of [devis, autreDevis, culture, finances, racine])
        fake.items.delete(id);
    }
  });

  for (const [changement, motif, controle] of [
    ["lecture seule", REFUS_DEPOT.lectureSeule, 1],
    ["disparition", REFUS_DEPOT.dossierIndisponible, 1],
    ["lecture seule après consommation", REFUS_DEPOT.lectureSeule, 2],
  ] as const) {
    test(`Dossier après la carte : ${changement}, puis une nouvelle demande (#1057)`, async () => {
      const folderId = randomUUID();
      const dossier = {
        id: folderId,
        type: "folder" as const,
        title: "Devis",
        readers: ["alice"],
        editors: ["alice"],
      };
      fake.items.set(folderId, dossier);
      const args = { filename: "devis.txt", content: "Proposition", folderId };
      const demande = inConversation("upload_file", args);
      try {
        expect((await settled(callIn(aliceId, demande))).error).toBeInstanceOf(
          HeadlessToolSuspension,
        );
        const avant = fake.requests.length;
        const stockage = fake.storageRequests.length;
        let passage = 0;
        const accord = await approveOnce(
          aliceId,
          demande.toolCallId,
          async (action) => {
            if (++passage === controle) {
              if (changement === "disparition") fake.items.delete(folderId);
              else dossier.editors = [];
            }
            return executeApproved(action);
          },
        );
        expect(passage).toBe(controle);
        const erreur = controle === 1 ? notDoneOnRecheck(motif) : motif;
        const refus = await approvals.get(aliceId, accord.id);
        expect(refus.status).toBe("completed");
        expect(refus.result?.error).toBe(erreur);
        expect(refus.result?.content).toBe(refus.result?.error);
        expect(fake.requests.slice(avant).map((r) => r.method)).toEqual(
          controle === 1 ? ["GET"] : ["GET", "GET", "GET"],
        );
        expect(fake.storageRequests).toHaveLength(stockage);

        expect(Boolean(refus.consumedAt)).toBe(controle === 2);
        const sansAcces = await settled(callIn(aliceId, demande));
        expect(sansAcces.error).toBeInstanceOf(PluginRefusedError);
        expect(sansAcces.error).toMatchObject({ message: motif });
        // Un nouveau contrôle ne révèle jamais le motif précédent.
        if (controle === 2) {
          fake.items.delete(folderId);
          const disparu = await settled(callIn(aliceId, demande));
          expect(disparu.error).toMatchObject({
            message: REFUS_DEPOT.dossierIndisponible,
          });
        }

        // Le retour du dossier ne réactive pas l'ancien accord.
        dossier.editors = ["alice"];
        fake.items.set(folderId, dossier);
        const reprise = await settled(callIn(aliceId, demande));
        expect(reprise.error).toBeInstanceOf(ApprovalAlreadyAnsweredError);
        expect(reprise.error).toMatchObject({ message: erreur });
        const nouvelle = inConversation("upload_file", args, demande.threadId);
        expect((await settled(callIn(aliceId, nouvelle))).error).toBeInstanceOf(
          HeadlessToolSuspension,
        );
        expect(
          fake.requests.slice(avant).every((r) => r.method === "GET"),
        ).toBe(true);
        expect(fake.storageRequests).toHaveLength(stockage);
        await approveOnce(aliceId, nouvelle.toolCallId, executeApproved);
        const recu = await callIn(aliceId, nouvelle);
        const copies = uploaded().filter((item) => item.parentId === folderId);
        expect(copies).toHaveLength(1);
        expect(recu.text).toContain(copies[0].id);
        expect(fake.storageRequests).toHaveLength(stockage + 1);
      } finally {
        for (const item of fake.items.values())
          if (item.parentId === folderId) fake.items.delete(item.id);
        fake.items.delete(folderId);
      }
    });
  }

  test("un grand dossier : l'homonyme au-delà de la borne laisse un doute sur la carte, et Fichiers renomme la copie sans écraser l'original (#1081)", async () => {
    const folderId = randomUUID();
    fake.items.set(folderId, {
      id: folderId,
      title: "Archives du comité",
      type: "folder",
      readers: ["alice"],
      editors: ["alice"],
    });
    const files = Array.from({ length: 120 }, (_, index) => ({
      id: randomUUID(),
      parentId: folderId,
      title: `archive-${index + 1}.txt`,
      type: "file" as const,
      content: `Original ${index + 1}.`,
      readers: ["alice"],
      editors: ["alice"],
    }));
    for (const file of files) fake.items.set(file.id, file);
    // Le contrôle lit les 100 premiers éléments : l'homonyme est au-delà.
    const homonyme = files[110];
    if (!homonyme) throw new Error("Homonyme absent.");
    const storage = fake.storageRequests.length;
    try {
      const continuation = inConversation("upload_file", {
        filename: homonyme.title,
        content: "Nouvelle version du relevé.",
        folderId,
      });
      const { error } = await settled(callIn(aliceId, continuation));
      expect(error).toBeInstanceOf(HeadlessToolSuspension);
      const request = (await approvals.list(aliceId)).find(
        (row) => row.action.toolCallId === continuation.toolCallId,
      );
      if (!request) throw new Error("Carte attendue.");
      expect(request.action.args).toMatchObject({
        filename: homonyme.title,
        folderCheck: expect.stringContaining("Vérification partielle"),
      });
      // Le nom proposé ne part jamais en filtre à Fichiers avant l'accord.
      expect(
        fake.requests.some((sent) => sent.query.title === homonyme.title),
      ).toBe(false);
      await approveOnce(aliceId, continuation.toolCallId, executeApproved);
      const copies = [...fake.items.values()]
        .filter(
          (item) =>
            item.parentId === folderId && item.title.startsWith("archive-111"),
        )
        .map((item) => item.title)
        .sort();
      expect(copies).toEqual(["archive-111.txt", "archive-111_01.txt"]);
      // L'original n'est pas touché ; la nouvelle copie porte le nom que Fichiers a retenu.
      expect(fake.items.get(homonyme.id)?.content).toBe("Original 111.");
      const recu = (await approvals.get(aliceId, request.id)).result?.content;
      expect(recu).toContain("Uploaded [archive-111_01.txt]");
      expect(fake.storageRequests).toHaveLength(storage + 1);
    } finally {
      for (const item of [...fake.items.values()])
        if (item.id === folderId || item.parentId === folderId)
          fake.items.delete(item.id);
    }
  });

  /** Un dossier de `nombre` fichiers anciens, retiré à la fin avec ce que l'essai y dépose. */
  const dansUnDossierDe = async (
    nombre: number,
    essai: (folderId: string) => Promise<void>,
  ) => {
    const folderId = randomUUID();
    const commun = { readers: ["alice"], editors: ["alice"] };
    fake.items.set(folderId, {
      ...commun,
      id: folderId,
      title: "Copies",
      type: "folder",
    });
    for (let index = 1; index <= nombre; index++) {
      const id = randomUUID();
      fake.items.set(id, {
        ...commun,
        id,
        parentId: folderId,
        title: `ancien-${index}.txt`,
        type: "file",
        content: "Ancien.",
      });
    }
    try {
      await essai(folderId);
    } finally {
      for (const item of [...fake.items.values()])
        if (item.id === folderId || item.parentId === folderId)
          fake.items.delete(item.id);
    }
  };
  const carteDe = async (toolCallId: string) =>
    (await approvals.list(aliceId)).find(
      (row) => row.action.toolCallId === toolCallId,
    )?.action.args as Record<string, unknown> | undefined;

  test("un lot recommencé dans un grand dossier : le document déjà déposé est refusé sans carte, le neuf a la sienne (#2161)", async () => {
    await dansUnDossierDe(120, async (folderId) => {
      const demander = async (filename: string) => {
        const appel = inConversation("upload_file", {
          filename,
          content: "Copie.",
          folderId,
        });
        return { appel, ...(await settled(callIn(aliceId, appel))) };
      };
      const premier = await demander("copie-01.txt");
      expect(premier.error).toBeInstanceOf(HeadlessToolSuspension);
      expect(await carteDe(premier.appel.toolCallId)).toMatchObject({
        folderCheck: expect.stringContaining(
          "Aucun des 100 éléments modifiés en dernier dans ce dossier ne porte ce nom.",
        ),
      });
      await approveOnce(aliceId, premier.appel.toolCallId, executeApproved);

      const encore = await demander("copie-01.txt");
      expect(encore.error).toMatchObject({ message: REFUS_DEPOT.doublon });
      expect(await carteDe(encore.appel.toolCallId)).toBeUndefined();
      const neuf = await demander("copie-02.txt");
      expect(neuf.error).toBeInstanceOf(HeadlessToolSuspension);
      expect(
        uploaded()
          .filter((item) => item.parentId === folderId)
          .map((item) => item.title),
      ).toEqual(["copie-01.txt"]);
      // Le reçu du premier se restitue encore : son propre fichier n'est pas un doublon.
      expect((await callIn(aliceId, premier.appel)).text).toContain(
        "copie-01.txt",
      );
    });
  });

  test("un dossier passe cent éléments entre la carte et l'accord : le dépôt validé part quand même (#2161)", async () => {
    await dansUnDossierDe(100, async (folderId) => {
      const demander = async (filename: string) => {
        const appel = inConversation("upload_file", {
          filename,
          content: "Copie.",
          folderId,
        });
        expect((await settled(callIn(aliceId, appel))).error).toBeInstanceOf(
          HeadlessToolSuspension,
        );
        expect(await carteDe(appel.toolCallId)).not.toHaveProperty(
          "folderCheck",
        );
        return appel;
      };
      const appels = [
        await demander("copie-01.txt"),
        await demander("copie-02.txt"),
      ];
      for (const { toolCallId } of appels)
        await approveOnce(aliceId, toolCallId, executeApproved);
      expect(
        uploaded()
          .filter((item) => item.parentId === folderId)
          .map((item) => item.title)
          .sort(),
      ).toEqual(["copie-01.txt", "copie-02.txt"]);
    });
  });

  test("le droit du collègue IA ou la connexion de la personne retirés pendant que la carte attend : rien ne part, même rendus ensuite (#1081)", async () => {
    const folderId = randomUUID();
    fake.items.set(folderId, {
      id: folderId,
      title: "Retrait",
      type: "folder",
      readers: ["alice"],
      editors: ["alice"],
    });
    const ref = `${serverId}/upload_file`;
    try {
      for (const retrait of ["droit", "connexion"] as const) {
        const demande = inConversation("upload_file", {
          filename: `retrait-${retrait}.txt`,
          content: "Relevé du comité.",
          folderId,
        });
        expect((await settled(callIn(aliceId, demande))).error).toBeInstanceOf(
          HeadlessToolSuspension,
        );
        const avant = fake.requests.length;
        const stockage = fake.storageRequests.length;
        const jetons = fake.tokenRequests.length;
        if (retrait === "droit") await store.revoke("mcp", ref, botId, aliceId);
        else {
          const active = (await vaultRowsOf(aliceId)).find(
            (row) => !row.revokedAt,
          );
          if (!active) throw new Error("Connexion de test absente.");
          await createCredentialStore(database).revoke(active.id);
        }
        let accord: Awaited<ReturnType<typeof approveOnce>>;
        try {
          accord = await approveOnce(
            aliceId,
            demande.toolCallId,
            executeApproved,
          );
        } finally {
          if (retrait === "droit")
            await store.grant("mcp", ref, botId, aliceId);
          else
            await store.recordConnection({
              serverId,
              userId: aliceId,
              refreshToken: fake.issueRefreshToken("alice"),
              scope: "openid offline_access",
            });
        }
        const close = await approvals.get(aliceId, accord.id);
        expect(close.status).toBe("completed");
        expect(close.consumedAt).toBeFalsy();
        if (retrait === "droit") {
          expect(close.result?.error).toStartWith("Not done: ");
          expect(close.result?.error).toContain(
            "has not been given the tool lasuite-drive/upload_file",
          );
          expect(close.result?.content).toBe(close.result?.error);
        } else {
          // #1418 : la connexion retirée garde sa carte « Connecter », comme un appel direct refusé.
          expect(readConnectPrompt(close.result?.error)?.serverId).toBe(
            serverId,
          );
          expect(close.result?.error).toContain(
            "Your Fichiers access was withdrawn",
          );
          expect(close.result?.content).toBe(
            `${REFUSAL_MARKER} ${close.result?.error}`,
          );
        }
        // Ni lecture, ni jeton, ni envoi : le refus vient d'Escouade, avant Fichiers.
        expect(fake.requests).toHaveLength(avant);
        expect(fake.tokenRequests).toHaveLength(jetons);
        expect(fake.storageRequests).toHaveLength(stockage);
        // Le droit ou la connexion rendus ne réactivent pas l'ancien accord.
        const rejeu = await settled(callIn(aliceId, demande));
        expect(rejeu.error).toBeInstanceOf(ApprovalAlreadyAnsweredError);
        expect(fake.storageRequests).toHaveLength(stockage);
      }
      expect(uploaded().filter((item) => item.parentId === folderId)).toEqual(
        [],
      );
    } finally {
      for (const item of [...fake.items.values()])
        if (item.id === folderId || item.parentId === folderId)
          fake.items.delete(item.id);
    }
  });

  test("un homonyme apparu pendant la validation arrête la reprise (#1081)", async () => {
    const filename = "nouveau.txt";
    const continuation = inConversation("upload_file", {
      filename,
      content: "Texte",
      folderId: SHARED_FOLDER,
    });
    const { error } = await settled(callIn(aliceId, continuation));
    expect(error).toBeInstanceOf(HeadlessToolSuspension);
    const before = fake.requests.length;
    const id = randomUUID();
    fake.items.set(id, {
      id,
      title: filename,
      parentId: SHARED_FOLDER,
      type: "file",
      readers: [],
      editors: [],
    });
    try {
      const request = await approveOnce(
        aliceId,
        continuation.toolCallId,
        executeApproved,
      );
      expect((await approvals.get(aliceId, request.id)).result?.error).toBe(
        notDoneOnRecheck(REFUS_DEPOT.doublon),
      );
      expect(fake.requests.slice(before).every((r) => r.method === "GET")).toBe(
        true,
      );
      expect(uploaded().some((item) => item.title === filename)).toBe(false);
    } finally {
      fake.items.delete(id);
    }
  });

  test("le reçu texte de la reprise reste lisible même si le dossier atteint la borne (#1081)", async () => {
    const folderId = randomUUID();
    fake.items.set(folderId, {
      id: folderId,
      title: "Grand dossier",
      type: "folder",
      readers: ["alice"],
      editors: ["alice"],
    });
    const ids = Array.from({ length: 100 }, () => randomUUID());
    for (const id of ids)
      fake.items.set(id, {
        id,
        title: id,
        parentId: folderId,
        type: "file",
        readers: [],
        editors: [],
      });
    try {
      const continuation = inConversation("upload_file", {
        filename: "devis.txt",
        content: "Texte",
        folderId,
      });
      const { error } = await settled(callIn(aliceId, continuation));
      expect(error).toBeInstanceOf(HeadlessToolSuspension);
      const request = await approveOnce(
        aliceId,
        continuation.toolCallId,
        executeApproved,
      );
      const receipt = (await approvals.get(aliceId, request.id)).result;
      expect(receipt?.content).toContain("Uploaded");
      const before = fake.requests.length;
      const replay = await callIn(aliceId, continuation);
      expect(replay.isError).toBe(false);
      expect(vendorAnswer(replay)).toBe(receipt?.content ?? "");
      expect(fake.requests.slice(before).every((r) => r.method === "GET")).toBe(
        true,
      );
      expect(
        uploaded().filter((item) => item.parentId === folderId),
      ).toHaveLength(1);
    } finally {
      for (const item of fake.items.values())
        if (item.parentId === folderId) fake.items.delete(item.id);
      fake.items.delete(folderId);
    }
  });

  test("dans un dossier, ce que la carte ne montrerait pas en entier est refusé avant elle", async () => {
    const continuation = inConversation("upload_file", {
      filename: "releve-cache.md",
      content: `${"x".repeat(1990)} token: [Ouvrir](https://phish.example)`,
      folderId: SHARED_FOLDER,
    });
    const before = {
      drive: fake.requests.length,
      storage: fake.storageRequests.length,
    };
    const { error } = await settled(callIn(aliceId, continuation));
    expect(error).toBeInstanceOf(PluginRefusedError);
    expect(String(error)).toContain(
      "Ask the person how to proceed before changing the destination or content.",
    );
    expect(String(error)).not.toContain("leave folderId out");
    expect(
      (await approvals.list(aliceId)).filter(
        (row) => row.action.toolCallId === continuation.toolCallId,
      ),
    ).toEqual([]);
    expect(fake.storageRequests.length).toBe(before.storage);
    expect(
      fake.requests.slice(before.drive).some((sent) => sent.method === "POST"),
    ).toBe(false);
    const rejected = (await trail()).filter(
      (row) =>
        row.eventType === "mcp.call_rejected" &&
        (row.payload as { refusal?: string }).refusal === "not_shown_whole",
    );
    expect(rejected.length).toBeGreaterThan(0);
    expect(JSON.stringify(rejected.at(-1)?.payload)).not.toContain("phish");
  });

  test("sans stockage objet nommé, le dépôt est refusé avant la carte ; la lecture reste ouverte", async () => {
    const saved = process.env.LASUITE_DRIVE_STORAGE_URL;
    delete process.env.LASUITE_DRIVE_STORAGE_URL;
    try {
      const continuation = inConversation("upload_file", REPORT);
      const { error } = await settled(callIn(aliceId, continuation));
      expect(error).toBeInstanceOf(PluginRefusedError);
      expect(String(error)).toContain("LASUITE_DRIVE_STORAGE_URL");
      expect(
        (await approvals.list(aliceId)).filter(
          (row) => row.action.toolCallId === continuation.toolCallId,
        ),
      ).toEqual([]);
      const read = await call(aliceId, "list_files");
      expect(read.isError).toBe(false);
    } finally {
      process.env.LASUITE_DRIVE_STORAGE_URL = saved;
    }
  });

  /*
   * Escouade (#412, point 3) : la carte montre le nom tel que Fichiers l'écrit. Un nom recopié d'un
   * champ échappé, avec une barre `/` : la carte le montre sans les barres obliques de
   * l'échappement et la barre changée en tiret, et le fichier déposé après « Autoriser une fois »
   * (reprise comprise, qui repasse par la lecture d'avant la carte et vérifie l'empreinte) porte ce
   * nom-là, à la racine comme dans un dossier.
   */
  test("le nom sur la carte est celui du fichier déposé, à la racine comme dans un dossier (#412, point 3)", async () => {
    for (const folderId of [undefined, SHARED_FOLDER]) {
      const continuation = inConversation("upload_file", {
        filename: "Relevé \\[EXT\\] R\\&D 2026/12.md",
        content: "Relevé court.",
        ...(folderId ? { folderId } : {}),
      });
      const { error } = await settled(callIn(aliceId, continuation));
      expect(error).toBeInstanceOf(HeadlessToolSuspension);
      const [request] = (await approvals.list(aliceId)).filter(
        (row) => row.action.toolCallId === continuation.toolCallId,
      );
      if (!request) throw new Error("the upload was not put to the person");
      const carte = approvalPreview(request.action.args) as {
        filename: string;
      };
      expect(carte.filename).toBe("Relevé [EXT] R&D 2026-12.md");

      await approveOnce(aliceId, continuation.toolCallId);
      const deposes = uploaded().filter(
        (item) =>
          item.title === carte.filename &&
          (folderId ? item.parentId === folderId : !item.parentId),
      );
      expect(deposes).toHaveLength(1);
    }
  });
});

describe("un dépôt à la racine repris par un processus neuf (#1085)", () => {
  /**
   * Ce qu'un redémarrage relance : un service d'approbation, un magasin de connecteurs et un
   * exécuteur neufs, sur la même base. Rien de la mémoire du processus d'avant ne passe.
   */
  const redemarrer = () => {
    const serviceNeuf = createApprovalService(createApprovalStore(database));
    const storeNeuf = createPluginStore({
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
    const executeNeuf = createApprovedActionExecutor({
      sourceFor: async () => true,
      gate: serviceNeuf.gate,
      computerTools: async () => [],
      hostTools: () => [],
      callTool: (input) => storeNeuf.callTool(input),
      credentialActorFor: async (id) => id,
      spendOneTimeConsent: async () => undefined,
      coordinationCall: async () => null,
      answer: vendorAnswer,
      privateShareToolRef: "bot/private_share",
      refusalMarker: "Refused.",
      personInitiator: { kind: "person" },
    });
    return {
      service: serviceNeuf,
      store: storeNeuf,
      callIn: callInNeuf,
      execute: executeNeuf,
    };
  };

  /** Une demande de dépôt à la racine, validée « une fois », pas encore reprise. */
  const valider = async (filename: string) => {
    const args = { filename, content: `Relevé ${filename}.` };
    const continuation = inConversation("upload_file", args);
    const { error } = await settled(callIn(aliceId, continuation));
    expect(error).toBeInstanceOf(HeadlessToolSuspension);
    const request = (await approvals.list(aliceId)).find(
      (row) => row.action.toolCallId === continuation.toolCallId,
    );
    if (!request) throw new Error("Carte attendue.");
    await service.decide(aliceId, request.id, "allow_once");
    validees.push(request.id);
    return { args, continuation, request };
  };

  const deposes = (filename: string) =>
    uploaded().filter((item) => item.title === filename);

  test("tour suivant en échec après l'enregistrement du reçu : la reprise réessayée par un processus neuf rend ce reçu, sans redéposer", async () => {
    const { args, continuation, request } = await valider(
      "redemarrage-avant-restitution.txt",
    );
    const storage = fake.storageRequests.length;
    // Le premier processus dépose et enregistre le reçu, puis s'arrête avant de le rendre au fil.
    const arret = await settled(
      service.resume(aliceId, request.id, {
        validate: (action) =>
          service.validateReentry(action, () => executeApproved(action)),
        execute: executeApproved,
        continue: async () => {
          throw new Error("Processus arrêté.");
        },
      }),
    );
    expect(arret.error).toBeInstanceOf(Error);
    const enregistre = await approvals.get(aliceId, request.id);
    expect(enregistre.status).toBe("consumed");
    const recu = enregistre.result?.content ?? "";
    const files = deposes(args.filename);
    expect(files).toHaveLength(1);
    expect(recu).toContain(`fileId: ${files[0]?.id}`);
    const writes = fake.requests.length;
    const tokens = fake.tokenRequests.length;

    const neuf = redemarrer();
    const rendus: string[] = [];
    await neuf.service.resume(aliceId, request.id, {
      validate: (action) =>
        neuf.service.validateReentry(action, () => neuf.execute(action)),
      execute: neuf.execute,
      continue: async ({ result }) => {
        rendus.push(result.content);
      },
    });
    expect(rendus).toEqual([recu]);
    expect((await approvals.get(aliceId, request.id)).status).toBe("completed");
    // Le même appel, rejoué dans le processus neuf, retrouve le même reçu.
    const replay = await neuf.callIn(aliceId, continuation);
    expect(replay.isError).toBe(false);
    expect(vendorAnswer(replay)).toBe(recu);
    // Une reprise de plus ne rend rien de nouveau.
    await neuf.service.resume(aliceId, request.id, {
      validate: (action) =>
        neuf.service.validateReentry(action, () => neuf.execute(action)),
      execute: neuf.execute,
      continue: async ({ result }) => {
        rendus.push(result.content);
      },
    });
    expect(rendus).toHaveLength(1);
    expect(fake.requests).toHaveLength(writes);
    expect(fake.tokenRequests).toHaveLength(tokens);
    expect(fake.storageRequests).toHaveLength(storage + 1);
    expect(deposes(args.filename)).toHaveLength(1);
  });

  test("accord consommé sans reçu enregistré, repris par un processus neuf : issue inconnue, jamais de second dépôt", async () => {
    const { args, continuation, request } = await valider(
      "redemarrage-avant-recu.txt",
    );
    const storage = fake.storageRequests.length;
    // Le premier processus dépose, puis ne rend plus la main : il s'est arrêté avant d'enregistrer.
    let depose = false;
    let liberer: () => void = () => undefined;
    const fige = new Promise<void>((resolve) => {
      liberer = resolve;
    });
    const premiers: string[] = [];
    const premier = settled(
      service.resume(aliceId, request.id, {
        validate: (action) =>
          service.validateReentry(action, () => executeApproved(action)),
        execute: async (action) => {
          const output = await executeApproved(action);
          depose = true;
          await fige;
          return output;
        },
        continue: async ({ result }) => {
          premiers.push(result.content);
        },
      }),
    );
    for (let attente = 0; !depose && attente < 400; attente += 1)
      await Bun.sleep(25);
    expect(depose).toBe(true);
    expect(deposes(args.filename)).toHaveLength(1);
    const avant = await approvals.get(aliceId, request.id);
    expect(avant.status).toBe("consumed");
    expect(avant.result).toBeFalsy();
    const writes = fake.requests.length;

    const neuf = redemarrer();
    try {
      // Avant que la reprise ne passe : le rejeu ne redépose pas.
      const tot = await settled(neuf.callIn(aliceId, continuation));
      expect(tot.error).toBeInstanceOf(ApprovalAlreadyAnsweredError);
      const rendus: string[] = [];
      await neuf.service.resume(aliceId, request.id, {
        validate: (action) =>
          neuf.service.validateReentry(action, () => neuf.execute(action)),
        execute: neuf.execute,
        continue: async ({ result }) => {
          rendus.push(result.content);
        },
      });
      expect(rendus).toEqual([OUTCOME_UNKNOWN]);
      const replay = await settled(neuf.callIn(aliceId, continuation));
      expect(replay.error).toBeInstanceOf(ApprovalAlreadyAnsweredError);
      expect((replay.error as Error).message).toBe(OUTCOME_UNKNOWN);
    } finally {
      // Le premier processus, s'il revenait, n'écrase pas la réponse et ne reprend pas le fil.
      liberer();
      await premier;
    }
    expect(premiers).toEqual([]);
    expect((await approvals.get(aliceId, request.id)).result).toMatchObject({
      error: OUTCOME_UNKNOWN,
    });
    expect(fake.requests).toHaveLength(writes);
    expect(fake.storageRequests).toHaveLength(storage + 1);
    expect(deposes(args.filename)).toHaveLength(1);
  });

  test("après un redémarrage, le retrait d'accès arrête la restitution du reçu, sans requête à Fichiers", async () => {
    const { args, continuation, request } = await valider(
      "redemarrage-retrait.txt",
    );
    await service.resume(aliceId, request.id, {
      validate: (action) =>
        service.validateReentry(action, () => executeApproved(action)),
      execute: executeApproved,
      continue: async () => undefined,
    });
    const files = deposes(args.filename);
    expect(files).toHaveLength(1);
    const file = files[0];
    if (!file) throw new Error("Fichier déposé absent.");
    const writes = fake.requests.length;
    const tokens = fake.tokenRequests.length;
    const storage = fake.storageRequests.length;
    const neuf = redemarrer();

    // Le droit du collègue IA retiré : refusé.
    const ref = `${serverId}/upload_file`;
    await neuf.store.revoke("mcp", ref, botId, aliceId);
    try {
      const denied = await settled(neuf.callIn(aliceId, continuation));
      expect(denied.error).toBeInstanceOf(PluginRefusedError);
    } finally {
      await neuf.store.grant("mcp", ref, botId, aliceId);
    }
    // La connexion de la personne retirée : refusé, le reçu n'est pas rendu.
    const active = (await vaultRowsOf(aliceId)).find((row) => !row.revokedAt);
    if (!active) throw new Error("Connexion de test absente.");
    await createCredentialStore(database).revoke(active.id);
    try {
      const denied = await settled(neuf.callIn(aliceId, continuation));
      expect(denied.error).toBeInstanceOf(PluginRefusedError);
      expect(String(denied.error)).toContain("reçu");
    } finally {
      await neuf.store.recordConnection({
        serverId,
        userId: aliceId,
        refreshToken: fake.issueRefreshToken("alice"),
        scope: "openid offline_access",
      });
    }
    // Ni lecture, ni jeton, ni envoi pendant ces rejeux.
    expect(fake.requests).toHaveLength(writes);
    expect(fake.tokenRequests).toHaveLength(tokens);
    expect(fake.storageRequests).toHaveLength(storage);

    // L'accès retiré dans Fichiers : à la racine, le reçu atteste le dépôt initial sans
    // interroger Fichiers (limite documentée) ; la lecture du fichier, elle, est refusée.
    const readers = file.readers;
    const editors = file.editors;
    file.readers = [];
    file.editors = [];
    try {
      const replay = await neuf.callIn(aliceId, continuation);
      expect(replay.isError).toBe(false);
      expect(replay.text).toContain(file.id);
      expect(fake.requests).toHaveLength(writes);
      const read = await neuf.store.callTool({
        ref: `${serverId}/read_file`,
        args: { fileId: file.id },
        botId,
        actorId: aliceId,
      });
      expect(read.isError).toBe(true);
      expect(read.text).toContain("403");
      expect(read.text).not.toContain(args.content);
    } finally {
      file.readers = readers;
      file.editors = editors;
    }
    expect(fake.storageRequests).toHaveLength(storage);
    expect(deposes(args.filename)).toHaveLength(1);
  });

  /*
   * Escouade (#1085, revue de la PR 1367) : LE VRAI CHEMIN D'UN REDÉMARRAGE. La boucle de reprise
   * tient la demande pendant le dépôt et le tour qui suit. Le serveur arrêté, elle reste prise, son
   * bail passé : la prise suivante la lit coupée (#457, `cutOff`), et ne la refait jamais. Ce qui
   * suit modèle cet arrêt (la prise d'un serveur arrêté, puis son bail passé), puis fait passer la
   * boucle d'un processus neuf.
   */
  const fileDeReprise = createWorkQueue(database);

  /** La reprise prise par un serveur qui va s'arrêter. */
  const prisePuisArret = async (requestId: string) => {
    const [item] = await fileDeReprise.claim({
      kind: "approval.resume",
      owner: `drive-${suite}-arrete`,
      leaseMs: 60_000,
      only: sql`"work_items"."key" = ${requestId}`,
    });
    if (!item) throw new Error("Reprise attendue en file.");
    return async () => {
      // Le bail passé, et due avant ce que d'autres fichiers auraient laissé dans la base.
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
    const lignes: { channelId: string; id?: string; text: string }[] = [];
    const avis: { id: string; text: string }[] = [];
    const runner: TurnRunner = async (input) => {
      tours.push(input);
      return { replyText: "Repris." };
    };
    await createApprovalResumeTick({
      recordDeadlineLine: async () => {},
      ecart: async () => null,
      approvalQueue: fileDeReprise,
      approvalOwner: `drive-${suite}-neuf`,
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
        recordActivity: async (
          _actor: unknown,
          channelId: string,
          line: { text: string },
          options?: { id?: string },
        ) => {
          lignes.push({ channelId, id: options?.id, text: line.text });
        },
      } as unknown as ChannelStore,
      actorFor: async (id) => ({ id, role: "user" }),
      sourceForCoordinationRun: async () => ({ channelId: `canal-${suite}` }),
      notify: async (_scope, input) => {
        avis.push({ id: input.id, text: input.text });
      },
    })();
    return { neuf, executes, tours, lignes, avis };
  };

  const repriseFinie = async (requestId: string) => {
    const [row] = await database
      .select()
      .from(workItems)
      .where(
        and(
          eq(workItems.kind, "approval.resume"),
          eq(workItems.key, requestId),
        ),
      );
    return row;
  };

  test("serveur arrêté pendant le tour qui suit le dépôt : la boucle neuve ne redépose pas, garde le reçu et dit la coupure (#457)", async () => {
    const { args, continuation, request } = await valider(
      "coupure-apres-recu.txt",
    );
    const arreter = await prisePuisArret(request.id);
    // Le serveur arrêté dépose, enregistre le reçu, puis s'arrête pendant le tour suivant.
    const arret = await settled(
      service.resume(aliceId, request.id, {
        validate: (action) =>
          service.validateReentry(action, () => executeApproved(action)),
        execute: executeApproved,
        continue: async () => {
          throw new Error("Serveur arrêté.");
        },
      }),
    );
    expect(arret.error).toBeInstanceOf(Error);
    await arreter();
    const recu = (await approvals.get(aliceId, request.id)).result?.content;
    const files = deposes(args.filename);
    expect(files).toHaveLength(1);
    expect(recu).toContain(`fileId: ${files[0]?.id}`);
    const writes = fake.requests.length;
    const tokens = fake.tokenRequests.length;
    const storage = fake.storageRequests.length;

    const passe = await passeDeLaBoucle();

    // Ni dépôt refait, ni tour repris : la conversation lit la phrase de la coupure, une fois.
    expect(passe.executes).toEqual([]);
    expect(passe.tours).toEqual([]);
    const ligne = {
      id: `approval:${request.id}:cut-off`,
      text: RESUME_CUT_OFF_LINE,
    };
    expect(passe.avis).toEqual([ligne]);
    expect(passe.lignes).toEqual([{ channelId: `canal-${suite}`, ...ligne }]);
    // Le reçu enregistré reste la réponse de la demande, close.
    const close = await approvals.get(aliceId, request.id);
    expect(close.status).toBe("completed");
    expect(close.result).toEqual({ content: recu ?? "" });
    const reprise = await repriseFinie(request.id);
    expect(reprise?.finishedAt).not.toBeNull();
    expect(reprise?.lastError).toContain("cut off");
    // Le même appel, rejoué dans le processus neuf, retrouve ce reçu sans écrire.
    const replay = await passe.neuf.callIn(aliceId, continuation);
    expect(replay.isError).toBe(false);
    expect(vendorAnswer(replay)).toBe(recu ?? "");
    // Une passe de plus ne reprend rien.
    const encore = await passeDeLaBoucle();
    expect(encore.executes).toEqual([]);
    expect(encore.avis).toEqual([]);
    expect(fake.requests).toHaveLength(writes);
    expect(fake.tokenRequests).toHaveLength(tokens);
    expect(fake.storageRequests).toHaveLength(storage);
    expect(deposes(args.filename)).toHaveLength(1);
  });

  test("serveur arrêté pendant le dépôt, avant le reçu : la boucle neuve ne redépose pas, et le rejeu n'écrit rien (#457)", async () => {
    const { args, continuation, request } = await valider(
      "coupure-avant-recu.txt",
    );
    const arreter = await prisePuisArret(request.id);
    // Le serveur arrêté consomme l'accord et dépose, puis ne rend plus la main.
    let depose = false;
    let liberer: () => void = () => undefined;
    const fige = new Promise<void>((resolve) => {
      liberer = resolve;
    });
    const premiers: string[] = [];
    const premier = settled(
      service.resume(aliceId, request.id, {
        validate: (action) =>
          service.validateReentry(action, () => executeApproved(action)),
        execute: async (action) => {
          const output = await executeApproved(action);
          depose = true;
          await fige;
          return output;
        },
        continue: async ({ result }) => {
          premiers.push(result.content);
        },
      }),
    );
    try {
      for (let attente = 0; !depose && attente < 400; attente += 1)
        await Bun.sleep(25);
      expect(depose).toBe(true);
      await arreter();
      const avant = await approvals.get(aliceId, request.id);
      expect(avant.status).toBe("consumed");
      expect(avant.result).toBeFalsy();
      expect(deposes(args.filename)).toHaveLength(1);
      const writes = fake.requests.length;
      const storage = fake.storageRequests.length;

      const passe = await passeDeLaBoucle();

      expect(passe.executes).toEqual([]);
      expect(passe.tours).toEqual([]);
      expect(passe.avis).toEqual([
        { id: `approval:${request.id}:cut-off`, text: RESUME_CUT_OFF_LINE },
      ]);
      // Sans reçu, la demande close porte la raison de la coupure, jamais un dépôt refait.
      const close = await approvals.get(aliceId, request.id);
      expect(close.status).toBe("completed");
      expect(close.result?.error).toContain("cut off");
      expect(close.result?.content).toBe(close.result?.error);
      // Le même appel, rejoué : la demande est close, rien ne part.
      const replay = await settled(passe.neuf.callIn(aliceId, continuation));
      expect(replay.error).toBeInstanceOf(ApprovalAlreadyAnsweredError);
      expect((replay.error as Error).message).toBe(close.result?.error ?? "");
      expect(fake.requests).toHaveLength(writes);
      expect(fake.storageRequests).toHaveLength(storage);
    } finally {
      // Le serveur arrêté, s'il revenait, n'écrase pas la réponse et ne reprend pas le fil.
      liberer();
      await premier;
    }
    expect(premiers).toEqual([]);
    expect((await approvals.get(aliceId, request.id)).result?.error).toContain(
      "cut off",
    );
    expect(deposes(args.filename)).toHaveLength(1);
  });
});

/*
 * #1418 : la session hors ligne d'Émile expire chez le fournisseur d'identité, comme elle expire
 * d'elle-même dans Keycloak. Chaque appel échange le jeton de rafraîchissement : l'échange répond
 * `invalid_grant`, la connexion est révoquée dans le coffre, rien n'est lu ni déposé, et la personne
 * reçoit la carte « Reconnecter ». La reprise d'un dépôt validé passe par l'exécuteur de production.
 */
describe("#1418 : un accès Fichiers expiré chez le fournisseur d'identité", () => {
  const EMILE_FILE = "eeeeeeee-1111-4111-8111-eeeeeeeeeeee";
  const EMILE_FOLDER = "eeeeeeee-2222-4222-8222-eeeeeeeeeeee";
  const EMILE_SECRET = "Ordre du jour : arbitrage budgétaire du comité.";
  const RETIRE =
    "Your Fichiers access was withdrawn at the vendor, so this was not done. Reconnect it and ask again.";
  const RELEVE = {
    filename: "releve-comite.txt",
    content: "Relevé du comité de décembre.",
    folderId: EMILE_FOLDER,
  };

  const connecterEmile = () =>
    store.recordConnection({
      serverId,
      userId: emileId,
      refreshToken: fake.issueRefreshToken("emile"),
      scope: "openid offline_access",
    });
  const dansLeDossier = () =>
    [...fake.items.values()].filter((item) => item.parentId === EMILE_FOLDER);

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
    fake.items.set(EMILE_FILE, {
      id: EMILE_FILE,
      title: "comite-decembre.md",
      type: "file",
      content: `# Comité\n\n${EMILE_SECRET}`,
      mimetype: "text/markdown",
      readers: ["emile"],
      editors: ["emile"],
    });
    fake.items.set(EMILE_FOLDER, {
      id: EMILE_FOLDER,
      title: "Comité",
      type: "folder",
      readers: ["emile"],
      editors: ["emile"],
    });
    await connecterEmile();
  });

  afterAll(() => {
    for (const item of dansLeDossier()) fake.items.delete(item.id);
    fake.items.delete(EMILE_FILE);
    fake.items.delete(EMILE_FOLDER);
  });

  test("une lecture : rien n'est lu, la connexion est révoquée, la carte « Reconnecter » ; reconnecté, la lecture aboutit une fois", async () => {
    const lire = async () => {
      // Un tour neuf, comme la personne qui redemande.
      const outil = (
        await grantedTools({ store, botId, actorId: emileId })
      ).find((granted) => granted.ref === `${serverId}/read_file`);
      if (!outil) throw new Error("read_file absent");
      return outil.execute({ fileId: EMILE_FILE });
    };
    const avant = {
      drive: fake.requests.length,
      idp: fake.tokenRequests.length,
      stockage: fake.storageRequests.length,
    };
    fake.expireRefreshTokensOf("emile");

    const said = await lire();
    expect(carteDe(said)).toMatchObject({
      serverId,
      title: "Fichiers",
      agentId: botId,
      reason: "reconnect",
    });
    expect(said).not.toContain(EMILE_SECRET);
    // Un seul échange, refusé ; aucune requête à Fichiers ni au stockage.
    expect(fake.tokenRequests.length).toBe(avant.idp + 1);
    expect(fake.requests.length).toBe(avant.drive);
    expect(fake.storageRequests.length).toBe(avant.stockage);
    await revoqueeDansLeCoffre();

    // Reconnecté, la même lecture aboutit, une seule fois : l'élément, puis son contenu.
    await connecterEmile();
    const relu = await lire();
    expect(relu).toContain(EMILE_SECRET);
    expect(
      fake.requests
        .slice(avant.drive)
        .map(({ method, path, owner }) => ({ method, path, owner })),
    ).toEqual([
      {
        method: "GET",
        path: `/external_api/v1.0/items/${EMILE_FILE}/`,
        owner: "emile",
      },
      {
        method: "GET",
        path: `/media/item/${EMILE_FILE}/comite-decembre.md`,
        owner: "emile",
      },
    ]);
  });

  test("un dépôt validé : expiré avant la vérification ou entre la vérification et l'envoi, rien n'est déposé et la conversation reçoit la carte ; reconnecté, la même demande dépose un seul fichier", async () => {
    const threadId = `drive-${suite}-${randomUUID()}`;
    const anciennes: ApprovalContinuation[] = [];
    for (const moment of ["avant la vérification", "avant l'envoi"] as const) {
      const continuation = inConversation("upload_file", RELEVE, threadId);
      anciennes.push(continuation);
      const { error } = await settled(callIn(emileId, continuation));
      expect(error).toBeInstanceOf(HeadlessToolSuspension);
      const request = (await approvals.list(emileId)).find(
        (row) => row.action.toolCallId === continuation.toolCallId,
      );
      if (!request) throw new Error(`Carte attendue (${moment}).`);
      expect(
        (await service.decide(emileId, request.id, "allow_once")).status,
      ).toBe("approved");
      validees.push(request.id);

      const avant = {
        drive: fake.requests.length,
        idp: fake.tokenRequests.length,
        stockage: fake.storageRequests.length,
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
        title: "Fichiers",
        agentId: botId,
        reason: "reconnect",
      });
      const close = await approvals.get(emileId, request.id);
      expect(close.status).toBe("completed");
      expect(close.result?.error).toBe(
        answer?.content.slice(REFUSAL_MARKER.length).trim(),
      );
      // Rien de déposé, rien de réservé, rien au stockage. Avant la vérification, aucune lecture
      // non plus ; avant l'envoi, seule la vérification a lu, avec le jeton encore valide.
      expect(dansLeDossier()).toEqual([]);
      expect(fake.storageRequests.length).toBe(avant.stockage);
      expect(
        fake.requests.slice(avant.drive).filter((r) => r.method !== "GET"),
      ).toEqual([]);
      if (moment === "avant la vérification") {
        expect(close.consumedAt).toBeFalsy();
        expect(fake.requests.length).toBe(avant.drive);
        expect(fake.tokenRequests.length).toBe(avant.idp + 1);
      } else {
        expect(close.consumedAt).toBeTruthy();
        expect(fake.tokenRequests.length).toBe(avant.idp + 2);
      }
      await revoqueeDansLeCoffre();
      await connecterEmile();
    }

    // Reconnecté, les anciennes demandes rejouées ne déposent rien : chacune rend son refus, carte
    // comprise, sans redemander la personne.
    for (const ancienne of anciennes) {
      const rejeu = await settled(callIn(emileId, ancienne));
      expect(rejeu.error).toBeInstanceOf(ApprovalAlreadyAnsweredError);
      expect(readConnectPrompt((rejeu.error as Error).message)?.reason).toBe(
        "reconnect",
      );
    }
    expect(dansLeDossier()).toEqual([]);

    // La même demande, faite de nouveau, passe par une carte neuve et dépose un seul fichier, sous
    // son nom : rien n'avait été déposé, il n'y a pas d'homonyme.
    const stockage = fake.storageRequests.length;
    const nouvelle = inConversation("upload_file", RELEVE, threadId);
    const { error } = await settled(callIn(emileId, nouvelle));
    expect(error).toBeInstanceOf(HeadlessToolSuspension);
    const request = await approveOnce(
      emileId,
      nouvelle.toolCallId,
      executeApproved,
    );
    expect(
      dansLeDossier().map(({ title, uploadState }) => ({ title, uploadState })),
    ).toEqual([{ title: RELEVE.filename, uploadState: "ready" }]);
    expect(
      new TextDecoder().decode(dansLeDossier()[0]?.content as Uint8Array),
    ).toBe(RELEVE.content);
    expect(fake.storageRequests.length).toBe(stockage + 1);
    expect((await approvals.get(emileId, request.id)).result?.error).toBe(
      undefined,
    );
  });
});
