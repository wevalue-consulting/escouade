// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import {
  consultationInitiator,
  refusHorsConsultation,
} from "../src/agents/consultation";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import { createAuditStore } from "../src/audit";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agents,
  approvalRequests,
  auditEvents,
  mcpServers,
  mcpTools,
  pluginGrants,
  users,
} from "../src/db/schema";
import { catalogueEntry } from "../src/plugins/catalogue";
import { createPluginStore, PluginRefusedError } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { SERVICE_KEY, startFakeGrist } from "./support/fake-grist";

/**
 * Escouade (#82) : un spécialiste consulté lit dans Grist, l'application à clé de service servie par
 * Escouade (spec 05, #88), et n'y écrit pas (spec 01, section 3). Une consultation n'exige pas le
 * compte de la personne : l'entrée de Grist nomme ses lectures, `reviewedRead` les admet. Ses deux
 * écritures, que Grist soumet toujours à la personne, sont refusées avant : ni carte, ni requête.
 *
 * Ce qui est réel : la configuration Grist lue dans l'environnement, le transport `grist`, la porte
 * de chaque appel du magasin, la porte d'approbation et sa base, le registre. Ce qui est simulé :
 * Grist (`support/fake-grist.ts`), comme dans `grist-connection.integration.test.ts`.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const ENCRYPTION_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const serverId = "grist";
const suite = randomUUID().slice(0, 8);
const botId = `cons_grist_bot_${suite}`;
const personne = `cons_grist_personne_${suite}`;
const TOOLS = [
  "list_documents",
  "list_tables",
  "read_records",
  "add_records",
  "update_records",
] as const;

const fake = startFakeGrist({
  orgs: [{ id: 7, domain: "escouade", member: true }],
  documents: [
    {
      id: "Suivi1",
      name: "Suivi des subventions",
      org: "escouade",
      workspace: "Pilotage",
      tables: [
        {
          id: "Dossiers",
          columns: [{ id: "Commune" }, { id: "Statut", type: "Choice" }],
          records: [
            { id: 1, fields: { Commune: "Saint-Martin", Statut: "Ouvert" } },
          ],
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
  // Tout permis par la règle : seule la porte de la consultation peut refuser.
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
  approvalGate: (candidate) => service.gate(candidate),
  // Aucun `callVendor` : le transport est celui que le registre choisit pour l'entrée.
});

const environmentBefore: Record<string, string | undefined> = {};
let serverExisted = false;
const initiator = consultationInitiator(randomUUID(), { kind: "person" });

const call = (toolName: string, args: Record<string, unknown>) =>
  store.callTool({
    ref: `${serverId}/${toolName}`,
    args,
    botId,
    actorId: personne,
    initiator,
  });

beforeAll(async () => {
  for (const [key, value] of Object.entries(CONFIGURATION)) {
    environmentBefore[key] = process.env[key];
    process.env[key] = value;
  }
  await database
    .insert(agents)
    .values({ id: botId, name: botId, type: "built_in", configuration: {} })
    .onConflictDoNothing();
  // La personne n'a aucun compte au coffre : Grist lit avec la clé du compte de service.
  await database
    .insert(users)
    .values({
      id: personne,
      email: `${personne}@example.test`,
      name: personne,
      emailVerified: true,
    })
    .onConflictDoNothing();

  const [existing] = await database
    .select({ id: mcpServers.id })
    .from(mcpServers)
    .where(eq(mcpServers.id, serverId));
  serverExisted = existing !== undefined;
  if (serverExisted) {
    throw new Error(
      "cette base a déjà une application grist : la suite ne la modifie pas",
    );
  }
  await database.insert(mcpServers).values({
    id: serverId,
    title: "Grist",
    vendor: "La Suite numérique",
    url: "https://grist.ailleurs.example/api",
    provenance: "first-party",
  });
  const entry = catalogueEntry(serverId);
  if (!entry) throw new Error("grist is not in the catalogue");
  for (const name of TOOLS) {
    await database.insert(mcpTools).values({
      serverId,
      name,
      vendorName: name,
      description: name,
      inputSchema: {},
      effect: entry.writeTools.includes(name) ? "write" : "read",
    });
    await database
      .insert(pluginGrants)
      .values({ kind: "mcp", ref: `${serverId}/${name}`, agentId: botId })
      .onConflictDoNothing();
  }
  // La Vigilance renforcée désactivée : une écriture de Grist demande quand même, sauf ici.
  await service.setPreferences(personne, { enabled: false });
});

afterAll(async () => {
  for (const [key, value] of Object.entries(environmentBefore)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await database.delete(pluginGrants).where(eq(pluginGrants.agentId, botId));
  if (!serverExisted) {
    await database.delete(mcpTools).where(eq(mcpTools.serverId, serverId));
    await database.delete(mcpServers).where(eq(mcpServers.id, serverId));
  }
  await database
    .delete(approvalRequests)
    .where(eq(approvalRequests.ownerUserId, personne));
  await database.delete(agents).where(eq(agents.id, botId));
  await database.delete(users).where(inArray(users.id, [personne]));
  // Le pool fermé en dernier, après les requêtes de nettoyage (`database-pool-closing.test.ts`).
  await database.$client.close();
  fake.stop();
  expect(fake.forbiddenRequests).toEqual([]);
  for (const request of fake.requests) {
    expect(request.authorization).toBe(`Bearer ${SERVICE_KEY}`);
  }
});

describe("Grist, pour un spécialiste consulté", () => {
  test("il lit l'espace réservé avec la clé du compte de service, sans compte de la personne", async () => {
    const documents = await call("list_documents", {});
    expect(documents.isError).toBe(false);
    expect(documents.text).toContain("docId: Suivi1");

    const read = await call("read_records", {
      docId: "Suivi1",
      tableId: "Dossiers",
    });
    expect(read.isError).toBe(false);
    expect(read.text).toContain("Saint-Martin");
    expect(fake.requests.length).toBeGreaterThan(0);
  });

  test("ses écritures sont refusées avant la carte et avant Grist, et inscrites au registre", async () => {
    const before = fake.requests.length;
    for (const [toolName, args] of [
      [
        "add_records",
        {
          docId: "Suivi1",
          tableId: "Dossiers",
          columns: ["Commune", "Statut"],
          rows: [["Lefèvre", "Ouvert"]],
        },
      ],
      [
        "update_records",
        {
          docId: "Suivi1",
          tableId: "Dossiers",
          columns: ["Statut"],
          rows: [[1, "Clos"]],
        },
      ],
    ] as const) {
      const outil = `${serverId}/${toolName}`;
      const error = await call(toolName, args).catch(
        (caught: unknown) => caught,
      );
      expect(error).toBeInstanceOf(PluginRefusedError);
      expect((error as Error).message).toBe(refusHorsConsultation(outil));
      const [rejet] = await database
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.eventType, "mcp.call_rejected"),
            eq(auditEvents.targetId, outil),
            eq(auditEvents.initiatorId, initiator.id),
          ),
        );
      expect(rejet).toMatchObject({
        initiatorKind: "consultation",
        payload: expect.objectContaining({
          refusal: "consultation_not_a_read",
        }),
      });
    }
    // Rien n'est parti chez Grist, pas même la vérification du document avant la carte.
    expect(fake.requests.slice(before)).toEqual([]);
    // Aucune carte : la personne n'a rien à valider.
    expect(
      await database
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.ownerUserId, personne)),
    ).toEqual([]);
  });
});
