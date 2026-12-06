// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import { createAuditStore } from "../src/audit";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agents,
  auditEvents,
  mcpServers,
  mcpTools,
  pluginGrants,
  users,
} from "../src/db/schema";
import { createPluginStore, PluginRefusedError } from "../src/plugins/store";
import { grantedTools } from "../src/plugins/tools";
import { isMarkedUntrusted } from "../src/untrusted-content";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { ALBERT_KEY, startFakeAlbert } from "./support/fake-albert";

/**
 * Les collections Albert de bout en bout dans le magasin de connecteurs, contre une vraie base et un
 * faux Albert qui tourne sur la machine (#11).
 *
 * Ce qui est réel : l'adresse et la clé lues dans l'environnement (celles des modèles), l'ajout de
 * l'application par un administrateur, le listage chez Albert qui fait un outil par collection du
 * compte, l'accord d'une collection à un collègue IA (`plugin_grants`), la porte du magasin qui
 * refuse un outil non accordé avant tout appel, l'audit. Ce qui est simulé : Albert, à l'adresse de
 * `OPENAI_BASE_URL` (en http, admis par `MCP_ALLOWED_HOSTS` comme pour la pile de test locale).
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const ENCRYPTION_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const serverId = "albert";
const suite = randomUUID().slice(0, 8);
/** Le collègue IA à qui l'administrateur accorde la collection 1, et à lui seul. */
const documentalisteId = `albert_documentaliste_${suite}`;
/** Un autre collègue IA, à qui rien n'est accordé. */
const autreId = `albert_autre_${suite}`;
const aliceId = `albert_alice_${suite}`;
const ADMIN = `admin_${suite}@example.test`;

const fake = startFakeAlbert({
  collections: [
    {
      id: 1,
      name: "Notes de service",
      owner: 7,
      visibility: "private",
    },
    { id: 2, name: "Marchés publics", owner: 7, visibility: "private" },
    {
      id: 3,
      name: "Fiches publiques d'un autre compte",
      owner: 8,
      visibility: "public",
    },
  ],
  documents: [
    {
      id: 11,
      name: "Note 2026-14 télétravail.pdf",
      collectionId: 1,
      chunks: [
        {
          id: 1,
          content:
            "Le télétravail est ouvert trois jours par semaine aux agents de la direction.",
        },
      ],
    },
    {
      id: 12,
      name: "CCAP nettoyage des locaux",
      collectionId: 2,
      chunks: [
        {
          id: 2,
          content:
            "Le télétravail ne concerne pas le marché de nettoyage des locaux.",
        },
      ],
    },
  ],
});
const CONFIGURATION = fake.environment();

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
  // Aucun `callVendor` : le transport est celui que le registre choisit pour l'entrée.
});

const environmentBefore: Record<string, string | undefined> = {};

const call = (botId: string, collection: number, query: string) =>
  store.callTool({
    ref: `${serverId}/search_collection_${collection}`,
    args: { query },
    botId,
    actorId: aliceId,
  });

const settled = <T>(promise: Promise<T>) =>
  promise.then(
    (value) => ({ value, error: undefined as unknown }),
    (error: unknown) => ({ value: undefined, error }),
  );

/** Les recherches reçues par le faux Albert pour une collection. */
const searchesOf = (collection: number) =>
  fake
    .searches()
    .filter((request) =>
      JSON.stringify(
        (request.body as { collection_ids?: unknown })?.collection_ids,
      ).includes(String(collection)),
    );

async function trail(botId: string) {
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
  const [existing] = await database
    .select({ id: mcpServers.id })
    .from(mcpServers)
    .where(eq(mcpServers.id, serverId));
  if (existing) {
    throw new Error(
      "cette base a déjà une application albert : la suite ne la modifie pas",
    );
  }
  await database
    .insert(agents)
    .values([
      {
        id: documentalisteId,
        name: documentalisteId,
        type: "remote_ag_ui",
        configuration: {},
      },
      { id: autreId, name: autreId, type: "remote_ag_ui", configuration: {} },
    ])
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
  await service.setPreferences(aliceId, { enabled: false });
});

afterAll(async () => {
  for (const [key, value] of Object.entries(environmentBefore)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await database
    .delete(pluginGrants)
    .where(eq(pluginGrants.agentId, documentalisteId));
  await database.delete(pluginGrants).where(eq(pluginGrants.agentId, autreId));
  await database.delete(mcpTools).where(eq(mcpTools.serverId, serverId));
  await database.delete(mcpServers).where(eq(mcpServers.id, serverId));
  await database.delete(agents).where(eq(agents.id, documentalisteId));
  await database.delete(agents).where(eq(agents.id, autreId));
  await database.delete(users).where(eq(users.id, aliceId));
  // Le pool fermé en dernier, après les requêtes de nettoyage (`database-pool-closing.test.ts`).
  await database.$client.close();
  fake.stop();
  expect(fake.forbiddenRequests).toEqual([]);
  // Chaque requête est partie avec la clé des modèles, celle de la configuration.
  for (const request of fake.requests)
    expect(request.authorization).toBe(`Bearer ${ALBERT_KEY}`);
});

describe("un administrateur ajoute les collections Albert", () => {
  test("rien ne part chez Albert avant l'ajout ; l'ajout fait un outil par collection du compte", async () => {
    expect(fake.requests).toEqual([]);
    await store.addServer({ key: serverId, by: ADMIN });
    const tools = await database
      .select({ name: mcpTools.name, effect: mcpTools.effect })
      .from(mcpTools)
      .where(eq(mcpTools.serverId, serverId))
      .orderBy(asc(mcpTools.name));
    // La collection publique d'un autre compte n'est pas un outil.
    expect(tools).toEqual([
      { name: "search_collection_1", effect: "read" },
      { name: "search_collection_2", effect: "read" },
    ]);
    // Ajoutée, l'application n'est accordée à personne : rien n'est cherché.
    expect(fake.searches()).toEqual([]);
    expect(
      await database
        .select()
        .from(pluginGrants)
        .where(
          and(
            eq(pluginGrants.kind, "mcp"),
            sql`${pluginGrants.ref} like ${`${serverId}/%`}`,
          ),
        ),
    ).toEqual([]);
  });

  test("seul un administrateur peut accorder une collection : le propriétaire d'un collègue IA ne le peut pas", async () => {
    const inspected = await store.inspectApp({
      app: serverId,
      agentId: documentalisteId,
      userId: aliceId,
      composioConfigured: false,
    });
    expect(inspected?.access.ownerGrants).toBe("admin");
  });
});

describe("un collègue IA ne cherche que dans les collections qui lui sont accordées", () => {
  test("sans accord, rien : la collection 1 est refusée au documentaliste, et rien ne part", async () => {
    const { error } = await settled(
      call(documentalisteId, 1, "Combien de jours de télétravail ?"),
    );
    expect(error).toBeInstanceOf(PluginRefusedError);
    expect(fake.searches()).toEqual([]);
  });

  test("la collection 1 accordée au documentaliste : il trouve le passage et le document à citer", async () => {
    await store.grant(
      "mcp",
      `${serverId}/search_collection_1`,
      documentalisteId,
      ADMIN,
      "admin",
    );
    const result = await call(
      documentalisteId,
      1,
      "Combien de jours de télétravail par semaine ?",
    );
    expect(result.isError).toBe(false);
    expect(result.text).toContain("Note 2026-14 télétravail.pdf");
    expect(result.text).toContain("trois jours par semaine");
    expect(searchesOf(1)).toHaveLength(1);
    expect(searchesOf(1)[0]?.body).toMatchObject({ collection_ids: [1] });

    const events = await trail(documentalisteId);
    const succeeded = events.filter(
      (event) => event.eventType === "mcp.call_succeeded",
    );
    expect(succeeded.length).toBeGreaterThan(0);
    const payload = JSON.stringify(succeeded.at(-1)?.payload);
    // L'audit garde la collection et le document, jamais la question.
    expect(payload).toContain('"collection":"1"');
    expect(payload).toContain('"11"');
    expect(payload).not.toContain("jours de télétravail");
  });

  test("le modèle reçoit les passages dans l'enveloppe des contenus extérieurs, posée par vendorAnswer à sa porte, pas par le magasin", async () => {
    const question = "Combien de jours de télétravail par semaine ?";
    // Le magasin rend le texte du transport tel quel : du JSON, sans enveloppe.
    const fromStore = await call(documentalisteId, 1, question);
    expect(isMarkedUntrusted(fromStore.text)).toBe(false);
    expect(JSON.parse(fromStore.text).results[0].document).toBe(
      "Note 2026-14 télétravail.pdf",
    );

    // La porte du modèle, celle d'un collègue IA qui tourne sur le serveur : `grantedTools`.
    const tools = await grantedTools({
      store,
      botId: documentalisteId,
      actorId: aliceId,
    });
    const tool = tools.find(
      (granted) => granted.ref === `${serverId}/search_collection_1`,
    );
    expect(tool).toBeDefined();
    const read = (await tool?.execute({ query: question })) ?? "";
    // Marqué comme un contenu extérieur, tel que `isMarkedUntrusted` reconnaît l'enveloppe, et sans
    // en figer la forme : la balise et ses attributs restent à `untrusted-content.ts` (#229, #330).
    // `isMarkedUntrusted` exige une enveloppe d'un seul tenant : le texte du magasin, qu'elle
    // contient, est donc dedans, passage compris.
    expect(isMarkedUntrusted(read, "connector result")).toBe(true);
    expect(read).not.toBe(fromStore.text);
    expect(read).toContain(fromStore.text);
    expect(fromStore.text).toContain("trois jours par semaine");
  });

  test("la collection 2, non accordée : refusée avant tout appel, rien n'est cherché chez Albert", async () => {
    const before = fake.requests.length;
    const { error } = await settled(
      call(documentalisteId, 2, "Le télétravail et le marché de nettoyage"),
    );
    expect(error).toBeInstanceOf(PluginRefusedError);
    expect(fake.requests.length).toBe(before);
    expect(searchesOf(2)).toEqual([]);

    const rejected = (await trail(documentalisteId)).filter(
      (event) => event.eventType === "mcp.call_rejected",
    );
    expect(rejected.at(-1)?.payload).toMatchObject({
      tool: "search_collection_2",
      refusal: "not_granted",
    });
  });

  test("un autre collègue IA n'a pas la collection 1 accordée au documentaliste", async () => {
    const before = fake.requests.length;
    const { error } = await settled(
      call(autreId, 1, "Combien de jours de télétravail ?"),
    );
    expect(error).toBeInstanceOf(PluginRefusedError);
    expect(fake.requests.length).toBe(before);
  });

  test("l'accord retiré : la collection est de nouveau refusée", async () => {
    await store.revoke(
      "mcp",
      `${serverId}/search_collection_1`,
      documentalisteId,
      ADMIN,
    );
    const before = fake.requests.length;
    const { error } = await settled(
      call(documentalisteId, 1, "Combien de jours de télétravail ?"),
    );
    expect(error).toBeInstanceOf(PluginRefusedError);
    expect(fake.requests.length).toBe(before);
  });
});
