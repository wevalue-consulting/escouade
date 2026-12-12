// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import {
  createApprovalService,
  OUTCOME_UNKNOWN,
} from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalContinuation,
  ApprovalRefusedError,
  parseApprovalContinuation,
  withApprovalContext,
} from "../src/approvals/types";
import { createAuditStore } from "../src/audit";
import {
  createCredentialStore,
  credentialPlace,
  encryptSecret,
} from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agents,
  auditEvents,
  credentials,
  mcpServers,
  mcpTools,
  pluginGrants,
  users,
  workItems,
} from "../src/db/schema";
import { catalogueEntry, GRIST_WRITE_REASON } from "../src/plugins/catalogue";
import { GRIST_SECRET_REFUSAL } from "../src/plugins/grist";
import {
  createPluginStore,
  PluginRefusedError,
  type PluginStoreOptions,
} from "../src/plugins/store";
import { vendorAnswer } from "../src/plugins/tools";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { SERVICE_KEY, startFakeGrist } from "./support/fake-grist";
import {
  demandesRetirees,
  demandesTranchees,
  reprisesEnFile,
} from "./support/reprises-en-file";

/**
 * Grist de bout en bout dans le magasin de connecteurs, contre une vraie base et un faux Grist qui
 * tourne sur la machine (spec 05, « Ce qu'on ajoute », 1).
 *
 * Ce qui est réel : la configuration Grist lue dans l'environnement, le transport `grist` choisi par
 * le registre, le refus avant la carte (`refusalBeforeApproval`), la porte d'approbation et sa base,
 * l'audit. Ce qui est simulé : Grist, dont l'adresse est celle de la configuration (en http, admis
 * par `MCP_ALLOWED_HOSTS` comme pour la pile de test locale).
 *
 * La ligne de l'application en base porte une autre adresse et une clé du coffre : ni l'une ni
 * l'autre n'est jamais utilisée. Seules comptent l'adresse et la clé de la configuration.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const ENCRYPTION_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const serverId = "grist";
const suite = randomUUID().slice(0, 8);
const botId = `grist_bot_${suite}`;
const aliceId = `grist_alice_${suite}`;
const VAULT_TOKEN = `jeton-du-coffre-${suite}`;
const vaultCredentialId = randomUUID();
const TOOLS = [
  "list_documents",
  "list_tables",
  "read_records",
  "add_records",
  "update_records",
] as const;

const fake = startFakeGrist({
  orgs: [
    { id: 7, domain: "escouade", member: true },
    { id: 8, domain: "autre", member: false },
  ],
  documents: [
    {
      id: "Suivi1",
      name: "Suivi des dossiers",
      org: "escouade",
      workspace: "Pilotage",
      tables: [
        {
          id: "Dossiers",
          columns: [
            { id: "Nom" },
            { id: "Statut", type: "Choice" },
            { id: "Passation" },
            { id: "Montant", type: "Numeric" },
            {
              id: "Total",
              type: "Numeric",
              isFormula: true,
              formula: "len($Nom)",
            },
          ],
          records: [
            {
              id: 1,
              fields: {
                Nom: "Martin",
                Statut: "Ouvert",
                Passation: "",
                Montant: 30,
              },
            },
          ],
        },
      ],
    },
    {
      id: "Public2",
      name: "Annuaire public",
      org: "autre",
      workspace: "Public",
      public: true,
      tables: [
        {
          id: "Dossiers",
          columns: [{ id: "Nom" }],
          records: [{ id: 1, fields: { Nom: "Public" } }],
        },
      ],
    },
  ],
});
const CONFIGURATION = fake.environment();

const approvals = createApprovalStore(database);
const service = createApprovalService(approvals);

const options: PluginStoreOptions = {
  brokerProvider: "composio",
  database,
  auditStore: createAuditStore(database),
  credentials: createCredentialStore(database),
  encryptionKey: ENCRYPTION_KEY,
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
  approvalGate: (candidate) => service.gate(candidate),
  mayReadForApproval: service.mayReadForApproval,
  // Aucun `callVendor` : le transport est celui que le registre choisit pour l'entrée.
};
const store = createPluginStore(options);

const environmentBefore: Record<string, string | undefined> = {};
let serverExisted = false;

async function trail() {
  return database
    .select({ eventType: auditEvents.eventType, payload: auditEvents.payload })
    .from(auditEvents)
    .where(eq(sql<string>`${auditEvents.payload} ->> 'bot'`, botId))
    .orderBy(asc(auditEvents.createdAt));
}

const call = (
  toolName: string,
  args: Record<string, unknown> = {},
  plugins = store,
) =>
  plugins.callTool({
    ref: `${serverId}/${toolName}`,
    args,
    botId,
    actorId: aliceId,
  });

function inConversation(
  toolName: string,
  args: Record<string, unknown>,
  threadId = `grist-${suite}-${randomUUID()}`,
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
        content: "Ajoute la passation de Mme Martin dans le suivi.",
      },
    ],
    state: {},
    context: [],
    forwardedProps: {},
  };
}

const callIn = (continuation: ApprovalContinuation, plugins = store) =>
  withApprovalContext(continuation, () =>
    call(
      continuation.toolName.split("__")[2] ?? "",
      continuation.args as Record<string, unknown>,
      plugins,
    ),
  );

const settled = <T>(promise: Promise<T>) =>
  promise.then(
    (value) => ({ value, error: undefined as unknown }),
    (error: unknown) => ({ value: undefined, error }),
  );

const cardsFor = async (continuation: ApprovalContinuation) =>
  (await approvals.list(aliceId)).filter(
    (row) => row.action.toolCallId === continuation.toolCallId,
  );

const writesSince = (before: number) =>
  fake.requests.slice(before).filter((request) => request.method !== "GET");

/** Une écriture qui nomme la colonne « Passation », dont le nom contient « pass ». */
const PASSATION = {
  docId: "Suivi1",
  tableId: "Dossiers",
  columns: ["Nom", "Passation"],
  rows: [["Lefèvre", "Mme Martin, cheffe de bureau"]],
};

/** L'écriture validée, pour demander la suivante dans la même conversation. */
let approvedThreadId: string | undefined;

beforeAll(async () => {
  for (const [key, value] of Object.entries(CONFIGURATION)) {
    environmentBefore[key] = process.env[key];
    process.env[key] = value;
  }

  await database
    .insert(agents)
    .values({ id: botId, name: botId, type: "remote_ag_ui", configuration: {} })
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
  // Une clé au coffre, qu'un code qui la lirait enverrait : elle ne doit jamais partir.
  await database.insert(credentials).values({
    id: vaultCredentialId,
    kind: "mcp",
    provider: serverId,
    keyId: `mcp-${serverId}-${suite}`,
    encryptedValue: await encryptSecret(
      ENCRYPTION_KEY,
      VAULT_TOKEN,
      credentialPlace(vaultCredentialId),
    ),
    metadata: {},
  });
  await database.insert(mcpServers).values({
    id: serverId,
    title: "Grist",
    vendor: "La Suite numérique",
    // Une adresse gardée en base qui n'est pas celle de la configuration : jamais appelée.
    url: "https://grist.ailleurs.example/api",
    provenance: "first-party",
    credentialId: vaultCredentialId,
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
  // La Vigilance renforcée désactivée : son défaut, écrit ici pour qu'aucun réglage ne le cache.
  await service.setPreferences(aliceId, { enabled: false });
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
    .delete(credentials)
    .where(inArray(credentials.id, [vaultCredentialId]));
  /*
   * Escouade (#371) : chaque « Autoriser une fois » met en file une reprise (`approval.resume`), que
   * ce fichier fait lui-même par `service.resume`. Laissée, elle restait dans la file sans sa demande,
   * et la boucle de reprise d'une autre suite la prenait avant les siennes
   * (`tasks.integration.test.ts`). Relue par les demandes du fichier, avant que la suppression de la
   * personne ne les emporte (#327).
   */
  const tranchees = await demandesTranchees(database, [aliceId]);
  // Un retrait met aussi une reprise en file, sans décision (#355) : le fichier n'en fait aucun.
  const retirees = await demandesRetirees(database, [aliceId]);
  const enFile = await reprisesEnFile(database, tranchees);
  await database
    .delete(workItems)
    .where(
      and(
        eq(workItems.kind, "approval.resume"),
        eq(sql<string>`${workItems.payload} ->> 'ownerUserId'`, aliceId),
      ),
    );
  const laissees = await reprisesEnFile(database, tranchees);
  await database.delete(agents).where(eq(agents.id, botId));
  await database.delete(users).where(eq(users.id, aliceId));
  // Le pool fermé en dernier, après les requêtes de nettoyage (`database-pool-closing.test.ts`).
  await database.$client.close();
  fake.stop();
  /*
   * Toutes les vérifications à la fois (#375) : un échec n'en cache pas un autre.
   * - Les décisions du fichier ont mis leur reprise en file (la vérification porte donc sur quelque
   *   chose), et aucune n'y reste.
   * - Aucun chemin que l'application n'écrit pas : ni suppression, ni schéma.
   * - Chaque requête est partie avec la clé de la configuration, jamais celle du coffre.
   */
  expect({
    decisions: tranchees.length > 0,
    retirees,
    enFile,
    laissees,
    interdites: fake.forbiddenRequests,
    sansLaCleDeConfiguration: fake.requests.filter(
      (request) => request.authorization !== `Bearer ${SERVICE_KEY}`,
    ).length,
  }).toEqual({
    decisions: true,
    retirees: [],
    enFile: tranchees,
    laissees: [],
    interdites: [],
    sansLaCleDeConfiguration: 0,
  });
});

describe("lire, sans demander", () => {
  test("les documents, les tables et les enregistrements de l'espace réservé", async () => {
    const listed = await callIn(inConversation("list_documents", {}));
    expect(listed.isError).toBe(false);
    expect(listed.text).toContain("docId: Suivi1");
    expect(listed.text).not.toContain("Public2");

    const tables = await callIn(
      inConversation("list_tables", { docId: "Suivi1" }),
    );
    expect(tables.text).toContain(
      "- Total — type: Numeric — formula, never written",
    );

    const continuation = inConversation("read_records", {
      docId: "Suivi1",
      tableId: "Dossiers",
    });
    const read = await callIn(continuation);
    expect(read.isError).toBe(false);
    expect(read.text).toContain("Martin");
    // Aucune carte pour une lecture.
    expect(await cardsFor(continuation)).toEqual([]);
  });

  test("un document public d'une autre organisation : refusé, rien n'est lu", async () => {
    const before = fake.requests.length;
    const { error } = await settled(
      callIn(
        inConversation("read_records", {
          docId: "Public2",
          tableId: "Dossiers",
        }),
      ),
    );
    expect(error).toBeInstanceOf(PluginRefusedError);
    expect((error as Error).message).toBe(
      "Ce document n'est pas dans l'espace Grist d'Escouade. Rien n'a été lu ni écrit. N'utilise que les documents que donne list_documents.",
    );
    expect(
      fake.requests
        .slice(before)
        .filter((request) => request.path.includes("/records")),
    ).toEqual([]);
  });
});

/*
 * Escouade (#472) : le refus que Grist rapporte arrive au registre (`failure` de `mcp.call_failed`)
 * tel que le modèle le lit. Le détail y suit la règle du détail d'une erreur à la source
 * (`errorDetail`), et le registre ne la repasse pas : un connecteur d'Escouade a déjà échappé ce
 * qu'il recopie (`reportedFailureForTheTrail`).
 */
describe("le refus que Grist rapporte, au registre (#472)", () => {
  const refusDeGrist = async (said: string) => {
    fake.answerFirst((request) =>
      request.path === "/api/docs/Suivi1/tables/Dossiers/records"
        ? new Response(JSON.stringify({ error: said }), {
            status: 400,
            headers: { "content-type": "application/json" },
          })
        : undefined,
    );
    const avant = (await trail()).length;
    try {
      const result = await callIn(
        inConversation("read_records", {
          docId: "Suivi1",
          tableId: "Dossiers",
        }),
      );
      const failed = (await trail())
        .slice(avant)
        .filter((row) => row.eventType === "mcp.call_failed");
      return { result, failed };
    } finally {
      fake.answerFirst(null);
    }
  };

  test("un détail qui porte une adresse : ni le modèle ni le registre ne la lisent", async () => {
    const { result, failed } = await refusDeGrist(
      "Invalid column. See https://grist.exemple.test/help?jeton=jeton-de-l-adresse",
    );
    const dit = "Grist a refusé la requête (400). Rien n'a été lu.";
    expect(result).toMatchObject({ isError: true, text: dit });
    expect(failed.map((row) => row.payload)).toEqual([
      expect.objectContaining({ failure: dit }),
    ]);
    expect(JSON.stringify(failed)).not.toContain("jeton-de-l-adresse");
  });

  test("un détail sans adresse : le registre le garde tel que le modèle le lit, échappé une seule fois", async () => {
    const { result, failed } = await refusDeGrist('Invalid column "[Nom]"');
    const dit =
      'Grist a refusé la requête (400) : Invalid column "\\[Nom\\]". Rien n\'a été lu.';
    expect(result).toMatchObject({ isError: true, text: dit });
    expect(failed.map((row) => row.payload)).toEqual([
      expect.objectContaining({ failure: dit }),
    ]);
  });
});

describe("écrire passe par la personne, à chaque fois, Vigilance renforcée désactivée", () => {
  test("suspendue avec une carte fermée, écrite après « Autoriser une fois », colonne Passation comprise", async () => {
    const continuation = inConversation("add_records", PASSATION);
    approvedThreadId = continuation.threadId;
    const before = fake.requests.length;
    const { error } = await settled(callIn(continuation));
    expect(error).toBeInstanceOf(HeadlessToolSuspension);
    // Vérifiée auprès de Grist, rien d'écrit.
    expect(writesSince(before)).toEqual([]);

    const [request] = await cardsFor(continuation);
    if (!request)
      throw new Error("l'écriture n'a pas été soumise à la personne");
    expect(request.action.policy).toMatchObject({
      behaviour: "ask",
      source: "safety",
      closed: true,
      reason: GRIST_WRITE_REASON,
    });
    // La carte montre les arguments tels quels : le nom de colonne n'y est pas masqué.
    expect(request.action.args).toEqual(PASSATION);

    // Ni « Toujours autoriser » ni « Pour cette conversation » : la base les refuse.
    for (const decision of ["allow_always", "allow_conversation"] as const) {
      const refused = await settled(
        service.decide(aliceId, request.id, decision),
      );
      expect(refused.error).toBeInstanceOf(ApprovalRefusedError);
    }
    expect(writesSince(before)).toEqual([]);

    expect(
      (await service.decide(aliceId, request.id, "allow_once")).status,
    ).toBe("approved");
    await service.resume(aliceId, request.id, {
      validate: (action) =>
        service.validateReentry(action, () =>
          callIn(parseApprovalContinuation(action.continuation)),
        ),
      execute: (action) =>
        callIn(parseApprovalContinuation(action.continuation)),
      continue: async () => undefined,
    });
    const written = writesSince(before);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      method: "POST",
      path: "/api/docs/Suivi1/tables/Dossiers/records",
      body: {
        records: [
          {
            fields: {
              Nom: "Lefèvre",
              Passation: "Mme Martin, cheffe de bureau",
            },
          },
        ],
      },
    });

    // Le registre : qui, quel collègue IA, quel document, et la décision ; jamais le contenu.
    const rows = await trail();
    const succeeded = rows.filter(
      (row) =>
        row.eventType === "mcp.call_succeeded" &&
        (row.payload as { tool?: string }).tool === "add_records",
    );
    expect(succeeded.at(-1)?.payload).toMatchObject({
      actor: aliceId,
      bot: botId,
      server: serverId,
      tool: "add_records",
      effect: "write",
      reachedAs: "deployment",
      identifiers: { docId: "Suivi1", tableId: "Dossiers" },
    });
    expect(
      rows.some(
        (row) =>
          row.eventType === "approval.person_decided" &&
          (row.payload as { decision?: string; tool?: string }).decision ===
            "allow_once" &&
          (row.payload as { tool?: string }).tool === "grist/add_records",
      ),
    ).toBe(true);
    for (const row of rows) {
      const said = JSON.stringify(row.payload);
      expect(said).not.toContain("cheffe de bureau");
      expect(said).not.toContain(SERVICE_KEY);
      expect(said).not.toContain(VAULT_TOKEN);
    }
  });

  test("l'écriture suivante est soumise de nouveau, dans la même conversation", async () => {
    expect(approvedThreadId).toBeDefined();
    const before = fake.requests.length;
    const { error } = await settled(
      callIn(inConversation("add_records", PASSATION, approvedThreadId)),
    );
    expect(error).toBeInstanceOf(HeadlessToolSuspension);
    expect(writesSince(before)).toEqual([]);
  });

  test("une mise à jour aussi : suspendue, puis faite après « Autoriser une fois »", async () => {
    const continuation = inConversation("update_records", {
      docId: "Suivi1",
      tableId: "Dossiers",
      columns: ["Statut", "Passation"],
      updates: [{ id: 1, values: ["Clos", "M. Roux"] }],
    });
    const before = fake.requests.length;
    const { error } = await settled(callIn(continuation));
    expect(error).toBeInstanceOf(HeadlessToolSuspension);
    expect(writesSince(before)).toEqual([]);

    const [request] = await cardsFor(continuation);
    if (!request) throw new Error("la mise à jour n'a pas été soumise");
    expect(request.action.args).toMatchObject({
      verification: {
        cellules: [
          { colonne: "Statut", type: "Choice", avant: "Ouvert", apres: "Clos" },
          { colonne: "Passation", type: "Text", avant: "", apres: "M. Roux" },
        ],
      },
    });
    expect(JSON.stringify(request.action.args)).not.toContain("Martin");
    expect(request.action.policy).toMatchObject({
      behaviour: "ask",
      closed: true,
      reason: GRIST_WRITE_REASON,
    });
    expect(
      (await service.decide(aliceId, request.id, "allow_once")).status,
    ).toBe("approved");
    await service.resume(aliceId, request.id, {
      validate: (action) =>
        service.validateReentry(action, () =>
          callIn(parseApprovalContinuation(action.continuation)),
        ),
      execute: (action) =>
        callIn(parseApprovalContinuation(action.continuation)).then(
          vendorAnswer,
        ),
      continue: async () => undefined,
    });
    expect(writesSince(before)).toEqual([
      expect.objectContaining({
        method: "PUT",
        path: "/api/docs/Suivi1/tables/Dossiers/records",
        body: {
          records: [
            {
              require: { id: 1, Statut: "Ouvert", Passation: "" },
              fields: { Statut: "Clos", Passation: "M. Roux" },
            },
          ],
        },
      }),
    ]);
    expect(
      fake.documents
        .get("Suivi1")
        ?.tables.find((table) => table.id === "Dossiers")
        ?.records.find((record) => record.id === 1)?.fields,
    ).toMatchObject({ Nom: "Martin", Statut: "Clos", Passation: "M. Roux" });
    const receipt = (await approvals.get(aliceId, request.id)).result?.content;
    if (!receipt) throw new Error("Reçu Grist absent");
    expect(receipt).toContain("Updated 1 record");
    const replay = await callIn(continuation);
    expect(replay).toEqual({ text: receipt, isError: false });
    expect(vendorAnswer(replay)).toBe(receipt);
    expect(writesSince(before)).toHaveLength(1);
    const updated = (await trail()).filter(
      (row) =>
        row.eventType === "mcp.call_succeeded" &&
        (row.payload as { tool?: string }).tool === "update_records",
    );
    expect(updated.at(-1)?.payload).toMatchObject({
      actor: aliceId,
      effect: "write",
      identifiers: { docId: "Suivi1", tableId: "Dossiers", recordIds: ["1"] },
    });
  });
});

describe("refusé avant la carte : la personne ne valide jamais ce qui serait refusé", () => {
  const refusedBeforeCard = async (
    args: Record<string, unknown>,
    toolName = "add_records",
  ) => {
    const continuation = inConversation(toolName, args);
    const before = fake.requests.length;
    const { error } = await settled(callIn(continuation));
    expect(error).toBeInstanceOf(PluginRefusedError);
    expect(await cardsFor(continuation)).toEqual([]);
    expect(writesSince(before)).toEqual([]);
    return (error as Error).message;
  };

  test("plus de 20 enregistrements", async () => {
    expect(
      await refusedBeforeCard({
        docId: "Suivi1",
        tableId: "Dossiers",
        columns: ["Nom"],
        rows: Array.from({ length: 21 }, (_, index) => [`Dossier ${index}`]),
      }),
    ).toBe(
      "Au plus 20 enregistrements par écriture, pour que la personne les lise tous sur la carte. Rien n'a été écrit. Découpe l'écriture.",
    );
  });

  test("une colonne de formule", async () => {
    expect(
      await refusedBeforeCard({
        docId: "Suivi1",
        tableId: "Dossiers",
        columns: ["Nom", "Total"],
        rows: [["Lefèvre", 7]],
      }),
    ).toBe(
      "La colonne Total est calculée par une formule : un collègue IA n'y écrit pas. Rien n'a été écrit.",
    );
  });

  test("un document hors de l'espace réservé", async () => {
    expect(
      await refusedBeforeCard({
        docId: "Public2",
        tableId: "Dossiers",
        columns: ["Nom"],
        rows: [["Intrus"]],
      }),
    ).toBe(
      "Ce document n'est pas dans l'espace Grist d'Escouade. Rien n'a été lu ni écrit. N'utilise que les documents que donne list_documents.",
    );
  });

  /*
   * #144 : le refus pour secret est consigné comme sur les autres connecteurs, en
   * `sensitive_tool_arguments`, avec le chemin et la catégorie de l'inspection, jamais la valeur. Un
   * RSSI qui cherche au registre les refus pour secret trouve aussi ceux de Grist.
   */
  test("une colonne au nom de mot de passe : consignée en sensitive_tool_arguments", async () => {
    expect(
      await refusedBeforeCard(
        {
          docId: "Suivi1",
          tableId: "Dossiers",
          columns: ["Password"],
          updates: [{ id: 1, values: ["Valeur-Secrete-144"] }],
        },
        "update_records",
      ),
    ).toBe(GRIST_SECRET_REFUSAL);
    const rejected = (await trail()).filter(
      (row) =>
        row.eventType === "mcp.call_rejected" &&
        (row.payload as { refusal?: string }).refusal ===
          "sensitive_tool_arguments",
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0]?.payload).toMatchObject({
      actor: aliceId,
      bot: botId,
      tool: "update_records",
      decision: { carriedOut: false },
      contentInspection: {
        reason: "sensitive_content",
        findings: [
          {
            category: "credential_field",
            path: "$.records[0].fields.Password",
          },
        ],
      },
    });
    expect(JSON.stringify(rejected[0]?.payload)).not.toContain(
      "Valeur-Secrete-144",
    );
  });

  test("le registre dit le refus avant la carte, sans le contenu", async () => {
    const rejected = (await trail()).filter(
      (row) =>
        row.eventType === "mcp.call_rejected" &&
        (row.payload as { refusal?: string }).refusal === "before_approval",
    );
    expect(rejected).toHaveLength(3);
    for (const row of rejected) {
      expect(row.payload).toMatchObject({
        actor: aliceId,
        bot: botId,
        tool: "add_records",
        decision: { carriedOut: false },
      });
      expect(JSON.stringify(row.payload)).not.toContain("Intrus");
    }
  });
});

describe("reprise de la mise à jour Grist (#1093)", () => {
  const update = {
    docId: "Suivi1",
    tableId: "Dossiers",
    columns: ["Montant"],
    updates: [{ id: 1, values: [35.25] }],
  };

  for (const change of [
    "retrait",
    "indisponibilité",
    "autre service",
    "lecture seule",
    "reprise interne",
    "aucun",
  ] as const) {
    test(`#1129 : première remise après l'écriture et la clôture du permis, changement du service : ${change}`, async () => {
      const variableCle = "LASUITE_GRIST_CLE_PILOTAGE";
      const config = {
        OPENBOT_SERVICES: "Pilotage,Finances",
        LASUITE_GRIST_SERVICES: JSON.stringify({
          services: [
            { service: "Pilotage", organisation: "escouade", variableCle },
            {
              service: "Finances",
              organisation: "finances",
              variableCle: "LASUITE_GRIST_CLE_FINANCES",
            },
          ],
        }),
        [variableCle]: SERVICE_KEY,
        LASUITE_GRIST_CLE_FINANCES: `${SERVICE_KEY}01`,
        LASUITE_GRIST_ORG: "",
        LASUITE_GRIST_API_KEY: "",
      };
      const previous = Object.keys(config).map(
        (key) => [key, process.env[key]] as const,
      );
      let completed = false;
      let restored = false;
      const scoped = createPluginStore({
        ...options,
        declaredSourceServices: ["Pilotage", "Finances"],
        sourceGroupOfThread: async (thread, actor) => {
          if (change !== "autre service" && change !== "lecture seule")
            return null;
          if (thread !== continuation.threadId || actor !== aliceId)
            return null;
          // La personne conserve les deux services à titre individuel.
          const moved = completed && !restored;
          return {
            service:
              moved && change === "autre service" ? "Finances" : "Pilotage",
            readOnly: moved && change === "lecture seule",
          };
        },
        sourceServicesOf: async () => {
          if (
            change === "reprise interne" &&
            !restored &&
            writesSince(before).length > 0
          )
            return [];
          if (change === "autre service" || change === "lecture seule")
            return ["Pilotage", "Finances"];
          if (completed && !restored) {
            if (change === "retrait") return [];
            if (change === "indisponibilité")
              throw new Error("Annuaire momentanément inaccessible");
          }
          return ["Pilotage"];
        },
        approvalGate: async (candidate) => {
          const permit = await service.gate(candidate);
          if (!permit || "replay" in permit) return permit;
          return {
            complete: async (output) => {
              await permit.complete(output);
              completed = true;
            },
          };
        },
      });
      const continuation = inConversation("update_records", {
        ...update,
        columns: ["Passation"],
        updates: [{ id: 1, values: [`Suivi ${change}`] }],
      });
      const before = fake.requests.length;
      try {
        Object.assign(process.env, config);
        expect(
          (await settled(callIn(continuation, scoped))).error,
        ).toBeInstanceOf(HeadlessToolSuspension);
        const [request] = await cardsFor(continuation);
        if (!request) throw new Error("Carte absente");
        await service.decide(aliceId, request.id, "allow_once");
        if (change === "reprise interne") {
          // La reprise doit enregistrer le vrai reçu avant de décider s'il
          // peut être remis au fil. Il doit rester relisible après le retour des droits.
          await service.resume(aliceId, request.id, {
            validate: (action) =>
              service.validateReentry(action, () =>
                callIn(parseApprovalContinuation(action.continuation), scoped),
              ),
            execute: (action) =>
              callIn(
                parseApprovalContinuation(action.continuation),
                scoped,
              ).then(vendorAnswer),
            continue: async () => undefined,
          });
          const saved = (await approvals.get(aliceId, request.id)).result;
          expect(saved?.error).toBeUndefined();
          expect(saved?.content).toContain("Updated 1 record");
          restored = true;
          expect((await callIn(continuation, scoped)).text).toContain(
            "Updated 1 record",
          );
          expect(writesSince(before).map((r) => r.method)).toEqual(["PUT"]);
          return;
        }
        const start = (await trail()).length;
        const result = await settled(callIn(continuation, scoped));
        expect(completed).toBe(true);
        expect(
          (await approvals.get(aliceId, request.id)).result?.content,
        ).toContain("Updated 1 record");
        if (change === "aucun") {
          expect(result.value?.text).toContain("Updated 1 record");
        } else {
          expect(result.value).toBeUndefined();
          expect(result.error).toBeInstanceOf(PluginRefusedError);
          expect(String(result.error)).toContain("pas été remis");
          expect(String(result.error)).not.toContain("Updated");
        }
        const events = (await trail()).slice(start).map((e) => e.eventType);
        expect(
          events.filter((event) => event === "mcp.call_succeeded"),
        ).toHaveLength(1);
        expect(events).not.toContain("mcp.call_failed");
        if (change !== "aucun") expect(events).toContain("mcp.call_rejected");
        restored = true;
        const replay = await callIn(continuation, scoped);
        expect(replay.text).toContain("Updated 1 record");
        expect(writesSince(before).map((r) => r.method)).toEqual(["PUT"]);
      } finally {
        for (const [key, value] of previous) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    });
  }

  async function approve() {
    const continuation = inConversation("update_records", update);
    expect((await settled(callIn(continuation))).error).toBeInstanceOf(
      HeadlessToolSuspension,
    );
    const [request] = await cardsFor(continuation);
    if (!request) throw new Error("Carte absente");
    expect(request.action.args).toMatchObject({
      verification: {
        cellules: [
          { colonne: "Montant", type: "Numeric", avant: 30, apres: 35.25 },
        ],
      },
    });
    expect(request.action.continuation?.args).toEqual(update);
    return service.decide(aliceId, request.id, "allow_once");
  }

  // Comme approvals/execute.ts, un refus du magasin termine la reprise.
  async function execute(continuation: unknown) {
    try {
      return await callIn(parseApprovalContinuation(continuation));
    } catch (error) {
      if (error instanceof PluginRefusedError)
        throw new ApprovalRefusedError(error.message);
      throw error;
    }
  }

  async function resume(id: string) {
    await service.resume(aliceId, id, {
      validate: (action) =>
        service.validateReentry(action, () => execute(action.continuation)),
      execute: (action) => execute(action.continuation),
      continue: async () => undefined,
    });
    return (await approvals.get(aliceId, id)).result;
  }

  test("un changement depuis la carte bloque la reprise sans divulguer les valeurs au registre", async () => {
    const row = fake.documents.get("Suivi1")?.tables[0]?.records[0];
    if (!row) throw new Error("Ligne absente");
    const { id } = await approve();
    const before = fake.requests.length;
    row.fields.Montant = 32;
    try {
      expect((await resume(id))?.error).toContain("nouvel examen");
      expect(row.fields.Montant).toBe(32);
      expect(writesSince(before)).toEqual([]);
      const events = JSON.stringify(await trail());
      for (const value of ["35.25", "Montant", "Ouvert", "M. Roux"])
        expect(events).not.toContain(value);
    } finally {
      row.fields.Montant = 30;
    }
    await resume(id);
    expect(writesSince(before)).toEqual([]);
  });

  test("un autre fil, une cible différente ou une preuve du modèle n'utilisent pas l'accord", async () => {
    const { action } = await approve();
    const continuation = parseApprovalContinuation(action.continuation);
    const before = fake.requests.length;
    for (const changed of [
      { ...continuation, threadId: randomUUID() },
      {
        ...continuation,
        args: { ...update, updates: [{ id: 1, values: [37] }] },
      },
      { ...continuation, args: action.args },
    ]) {
      expect((await settled(callIn(changed))).error).toBeInstanceOf(
        PluginRefusedError,
      );
    }
    expect(writesSince(before)).toEqual([]);
  });

  test("le retrait du droit de lecture arrête la reprise avant toute requête", async () => {
    const { id } = await approve();
    const before = fake.requests.length;
    const ref = "grist/read_records";
    await database
      .delete(pluginGrants)
      .where(and(eq(pluginGrants.agentId, botId), eq(pluginGrants.ref, ref)));
    try {
      expect((await resume(id))?.error).toContain("lire la ligne");
      expect(fake.requests.slice(before)).toEqual([]);
    } finally {
      await database
        .insert(pluginGrants)
        .values({ agentId: botId, kind: "mcp", ref });
    }
  });

  test("une lecture soumise à accord ou réservée à la personne bloque aussi la carte de correction", async () => {
    for (const behaviour of ["hand_off", "ask"] as const) {
      const rule = await service.createRule(aliceId, {
        botId,
        toolRef: "grist/read_records",
        effect: "read",
        scope: "*",
        behaviour,
      });
      try {
        const before = fake.requests.length;
        const continuation = inConversation("update_records", update);
        const { error } = await settled(callIn(continuation));
        expect(error).toBeInstanceOf(PluginRefusedError);
        expect((error as Error).message).toContain("lire la ligne");
        expect(await cardsFor(continuation)).toEqual([]);
        expect(fake.requests.slice(before)).toEqual([]);
      } finally {
        await service.revoke(aliceId, rule.id);
      }
    }
  });

  test("la règle de lecture instaurée après accord reste prioritaire à la reprise", async () => {
    const { id } = await approve();
    const before = fake.requests.length;
    const rule = await service.createRule(aliceId, {
      botId,
      toolRef: "grist/read_records",
      effect: "read",
      scope: "*",
      behaviour: "hand_off",
    });
    try {
      expect((await resume(id))?.error).toContain("lire la ligne");
      expect(fake.requests.slice(before)).toEqual([]);
    } finally {
      await service.revoke(aliceId, rule.id);
    }
  });

  test("interruption après consommation de l'accord, aucune tentative supplémentaire", async () => {
    const { id, action } = await approve();
    expect(await approvals.consume(aliceId, id, action.actionDigest)).toBe(
      true,
    );
    const before = fake.requests.length;
    // La carte est consommée, mais aucun reçu n’est encore enregistré.
    // La ligne a pu changer avant que le serveur ne redémarre.
    const row = fake.documents.get("Suivi1")?.tables[0]?.records[0];
    if (!row) throw new Error("Ligne absente");
    row.fields.Montant = 35.25;
    try {
      const { error } = await settled(
        callIn(parseApprovalContinuation(action.continuation)),
      );
      expect((error as Error).message).toContain("Ne relance pas");
      expect((error as Error).message).not.toContain("Rien n'a été écrit");
      expect(row.fields.Montant).toBe(35.25);
      expect(fake.requests.slice(before)).toEqual([]);
    } finally {
      row.fields.Montant = 30;
    }
    expect((await resume(id))?.error).toBe(OUTCOME_UNKNOWN);
    await resume(id);
    expect(fake.requests.slice(before)).toEqual([]);
  });

  test("le reçu de production reste réservé au service de la mise à jour, y compris si le retrait intervient à la porte", async () => {
    const variableCle = "LASUITE_GRIST_CLE_PILOTAGE";
    const config = {
      OPENBOT_SERVICES: "Pilotage",
      LASUITE_GRIST_SERVICES: JSON.stringify({
        services: [
          { service: "Pilotage", organisation: "escouade", variableCle },
        ],
      }),
      [variableCle]: SERVICE_KEY,
      LASUITE_GRIST_ORG: "",
      LASUITE_GRIST_API_KEY: "",
    };
    const previous = Object.keys(config).map(
      (key) => [key, process.env[key]] as const,
    );
    let authorized = true;
    let revokeAtGate = false;
    const scoped = createPluginStore({
      ...options,
      declaredSourceServices: ["Pilotage"],
      sourceServicesOf: async () => (authorized ? ["Pilotage"] : []),
      approvalGate: async (candidate) => {
        const result = await service.gate(candidate);
        if (revokeAtGate) authorized = false;
        return result;
      },
    });
    const continuation = inConversation("update_records", {
      ...update,
      columns: ["Passation"],
      updates: [{ id: 1, values: ["Suivi"] }],
    });
    const before = fake.requests.length;
    try {
      Object.assign(process.env, config);
      expect(
        (await settled(callIn(continuation, scoped))).error,
      ).toBeInstanceOf(HeadlessToolSuspension);
      const [request] = await cardsFor(continuation);
      if (!request) throw new Error("Carte absente");
      expect(request.action.args).not.toHaveProperty("organizationId");
      await service.decide(aliceId, request.id, "allow_once");
      await service.resume(aliceId, request.id, {
        validate: (action) =>
          service.validateReentry(action, () =>
            callIn(parseApprovalContinuation(action.continuation), scoped),
          ),
        execute: (action) =>
          callIn(parseApprovalContinuation(action.continuation), scoped).then(
            vendorAnswer,
          ),
        continue: async () => undefined,
      });
      const receipt = (await approvals.get(aliceId, request.id)).result
        ?.content;
      if (!receipt) throw new Error("Reçu Grist absent");
      expect(receipt).toContain("Updated 1 record");
      const replay = await callIn(continuation, scoped);
      const gristOrganizations = await scoped.gristOrganizationsOf(aliceId);
      if (!gristOrganizations?.length)
        throw new Error("Organisation Grist absente");
      expect(replay).toEqual({
        text: receipt,
        isError: false,
        gristOrganizations,
        recheckSourceService: true,
      });
      revokeAtGate = true;
      await expect(callIn(continuation, scoped)).rejects.toThrow(
        "ne sont plus autorisées",
      );
      const after = fake.requests.length;
      await expect(callIn(continuation, scoped)).rejects.toThrow(
        "Aucune organisation Grist",
      );
      expect(fake.requests).toHaveLength(after);
      expect(writesSince(before).map((request) => request.method)).toEqual([
        "PUT",
      ]);
    } finally {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  test("après le PUT, ni le retrait de lecture ni une ligne absente ne justifient un nouvel envoi", async () => {
    const row = fake.documents.get("Suivi1")?.tables[0]?.records[0];
    if (!row) throw new Error("Ligne absente");
    const { id, action } = await approve();
    const continuation = parseApprovalContinuation(action.continuation);
    const before = fake.requests.length;
    try {
      await service.resume(aliceId, id, {
        validate: (next) =>
          service.validateReentry(next, () => execute(next.continuation)),
        execute: (next) => execute(next.continuation).then(vendorAnswer),
        continue: async () => undefined,
      });
      expect(row.fields.Montant).toBe(35.25);
      expect((await callIn(continuation)).text).toContain("Updated 1 record");
      // Un reçu inaccessible après une écriture confirmée ne doit pas faire
      // croire qu'il faut refaire la modification.
      const ref = "grist/read_records";
      const indisponible = async () => {
        const { error } = await settled(callIn(continuation));
        expect(error).toBeInstanceOf(PluginRefusedError);
        const message = (error as Error).message;
        expect(message).toContain("Ne relance pas");
        expect(message).not.toContain("Rien n'a été écrit");
        expect(message).not.toContain("Updated 1 record");
        expect(message).not.toContain("M. Roux");
      };
      await database
        .delete(pluginGrants)
        .where(and(eq(pluginGrants.agentId, botId), eq(pluginGrants.ref, ref)));
      try {
        const previous = fake.requests.length;
        await indisponible();
        expect(fake.requests).toHaveLength(previous);
      } finally {
        await database
          .insert(pluginGrants)
          .values({ agentId: botId, kind: "mcp", ref });
      }
      fake.answerFirst((req) =>
        req.path.endsWith("/records")
          ? Response.json({ records: [] })
          : undefined,
      );
      try {
        await indisponible();
      } finally {
        fake.answerFirst(null);
      }
      expect(writesSince(before).map((req) => req.method)).toEqual(["PUT"]);
    } finally {
      row.fields.Montant = 30;
    }
  });

  test("un double accord suivi de deux reprises n'envoie qu'un seul PUT", async () => {
    const { id } = await approve();
    expect(
      (await settled(service.decide(aliceId, id, "allow_once"))).error,
    ).toBeInstanceOf(ApprovalRefusedError);
    const before = fake.requests.length;
    await resume(id);
    await resume(id);
    expect(writesSince(before)).toEqual([
      expect.objectContaining({
        method: "PUT",
        body: {
          records: [
            { require: { id: 1, Montant: 30 }, fields: { Montant: 35.25 } },
          ],
        },
      }),
    ]);
  });
});

describe("fermé sans configuration", () => {
  test("l'état de l'application suit la configuration, pas la clé du coffre gardée sur la ligne", async () => {
    const state = async () =>
      (
        await store.appAccessForBot({
          userId: aliceId,
          agentId: botId,
          composioConfigured: false,
        })
      ).find((app) => app.key === serverId);
    expect(await state()).toMatchObject({
      account: "deployment",
      state: "ready",
      unavailable: null,
    });
    const saved = process.env.LASUITE_GRIST_ORG;
    delete process.env.LASUITE_GRIST_ORG;
    try {
      // La ligne porte une clé du coffre : elle ne rouvre rien.
      expect(await state()).toMatchObject({
        state: "disabled",
        unavailable: "token_missing",
      });
    } finally {
      process.env.LASUITE_GRIST_ORG = saved;
    }
  });

  test("le serveur démarre quand même : la mise à jour des outils au démarrage ne casse pas", async () => {
    const saved = process.env.LASUITE_GRIST_ORG;
    delete process.env.LASUITE_GRIST_ORG;
    const before = fake.requests.length;
    try {
      // Ce que le démarrage appelle (`ensureAlwaysOnApp`) : elle se termine, sans rien demander à Grist.
      await expect(store.refreshOwnListings()).resolves.toBeArray();
      const [row] = await database
        .select({ lastError: mcpServers.lastError })
        .from(mcpServers)
        .where(eq(mcpServers.id, serverId));
      // L'administrateur lit, sur la page de l'application, quoi poser.
      expect(row?.lastError).toBe(
        "Grist n'est pas configuré : posez LASUITE_GRIST_URL, LASUITE_GRIST_API_KEY et LASUITE_GRIST_ORG dans la configuration du serveur, puis redémarrez Escouade. LASUITE_GRIST_ORG n'est pas posée.",
      );
    } finally {
      process.env.LASUITE_GRIST_ORG = saved;
    }
    expect(fake.requests.length).toBe(before);
  });

  test("l'ajout de l'application, sans configuration, dit à l'administrateur quoi poser", async () => {
    const saved = process.env.LASUITE_GRIST_URL;
    delete process.env.LASUITE_GRIST_URL;
    try {
      const { error } = await settled(
        store.addServer({ key: serverId, by: `${aliceId}@example.test` }),
      );
      expect((error as Error | undefined)?.message).toBe(
        "Grist n'est pas configuré : posez LASUITE_GRIST_URL, LASUITE_GRIST_API_KEY et LASUITE_GRIST_ORG dans la configuration du serveur, puis redémarrez Escouade. LASUITE_GRIST_URL n'est pas posée.",
      );
    } finally {
      process.env.LASUITE_GRIST_URL = saved;
    }
  });

  test("chaque appel est refusé avant le réseau, avec la variable en cause", async () => {
    const before = fake.requests.length;
    const saved = process.env.LASUITE_GRIST_URL;
    delete process.env.LASUITE_GRIST_URL;
    try {
      for (const [toolName, args] of [
        ["list_documents", {}],
        ["add_records", PASSATION],
      ] as const) {
        const continuation = inConversation(toolName, args);
        const { error } = await settled(callIn(continuation));
        expect(error).toBeInstanceOf(PluginRefusedError);
        expect((error as Error).message).toBe(
          "Grist n'est pas configuré sur ce déploiement : LASUITE_GRIST_URL n'est pas posée. Rien n'a été envoyé à Grist.",
        );
        expect(await cardsFor(continuation)).toEqual([]);
      }
    } finally {
      process.env.LASUITE_GRIST_URL = saved;
    }
    expect(fake.requests.length).toBe(before);
    const closed = (await trail()).filter(
      (row) =>
        row.eventType === "mcp.call_rejected" &&
        (row.payload as { refusal?: string }).refusal === "vendor_closed",
    );
    expect(closed).toHaveLength(2);
  });

  test("une clé qui ne vaut rien ferme aussi, et n'est recopiée nulle part", async () => {
    const before = fake.requests.length;
    const saved = process.env.LASUITE_GRIST_API_KEY;
    process.env.LASUITE_GRIST_API_KEY = "cle avec espace";
    try {
      const { error } = await settled(call("list_documents"));
      expect(error).toBeInstanceOf(PluginRefusedError);
      expect((error as Error).message).toContain("LASUITE_GRIST_API_KEY");
      expect((error as Error).message).not.toContain("cle avec espace");
    } finally {
      process.env.LASUITE_GRIST_API_KEY = saved;
    }
    expect(fake.requests.length).toBe(before);
    expect(
      await database
        .select({ id: auditEvents.id })
        .from(auditEvents)
        .where(
          and(
            eq(sql<string>`${auditEvents.payload} ->> 'bot'`, botId),
            sql`${auditEvents.payload}::text like ${"%cle avec espace%"}`,
          ),
        ),
    ).toEqual([]);
  });
});
