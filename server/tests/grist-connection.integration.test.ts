// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  GRIST_ADD_TOOL,
  GRIST_UPDATE_TOOL,
} from "@openbot/shared/grist-update";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { withSourceThread } from "../src/agents/source-thread";
import { createApprovedActionExecutor } from "../src/approvals/execute";
import { GRIST_RECEIPT_UNAVAILABLE } from "../src/approvals/grist-update";
import { createApprovalRoutes } from "../src/approvals/routes";
import {
  createApprovalService,
  OUTCOME_UNKNOWN,
} from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  ApprovalAlreadyAnsweredError,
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
  approvalRequests,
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
const replaced: string[] = [];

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
  // Les anciennes cartes Grist remplacées sont closes sans reprise du fil.
  const retirees = await demandesRetirees(database, [aliceId]);
  const enFile = await reprisesEnFile(database, [...tranchees, ...retirees]);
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
    retirees: replaced.sort(),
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

  function twoServices() {
    const variableCle = "LASUITE_GRIST_CLE_PILOTAGE";
    return {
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
  }

  for (const change of [
    "retrait",
    "indisponibilité",
    "autre service",
    "lecture seule",
    "reprise interne",
    "aucun",
  ] as const) {
    test(`#1129 : première remise après l'écriture et la clôture du permis, changement du service : ${change}`, async () => {
      const config = twoServices();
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
        const scopedService = createApprovalService(
          createApprovalStore(database, { servicesEnabled: true }),
          undefined,
          undefined,
          { gristOrganizationsOf: scoped.gristOrganizationsOf },
        );
        await scopedService.decide(aliceId, request.id, "allow_once");
        if (change === "reprise interne") {
          // La reprise doit enregistrer le vrai reçu avant de décider s'il
          // peut être remis au fil. Il doit rester relisible après le retour des droits.
          const execute = executorFor(scoped);
          let delivered: unknown;
          await scopedService.resume(aliceId, request.id, {
            validate: (action) =>
              scopedService.validateReentry(action, () => execute(action)),
            execute,
            continue: async ({ result }) => {
              delivered = result;
            },
          });
          expect(delivered).toEqual({
            content: GRIST_RECEIPT_UNAVAILABLE,
            error: GRIST_RECEIPT_UNAVAILABLE,
          });
          const saved = (await approvals.get(aliceId, request.id)).result;
          if (!saved) throw new Error("Reçu Grist absent après la reprise");
          expect(saved.error).toBeUndefined();
          expect(saved.gristUpdate).toBe("confirmed");
          expect(saved.content).toContain("Updated 1 record");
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

  test("une attente Grist close par l’exploitant ne relit pas la ligne au rejeu du même appel", async () => {
    const continuation = inConversation("update_records", update);
    await expect(callIn(continuation)).rejects.toBeInstanceOf(
      HeadlessToolSuspension,
    );
    const [request] = await cardsFor(continuation);
    if (!request) throw new Error("Carte absente");
    // Même état que la commande à l’arrêt, sans toucher au mode de la base de cette suite.
    await database
      .update(approvalRequests)
      .set({
        action: sql`${approvalRequests.action} || '{"gristClosedByOperator":true}'::jsonb`,
        status: "completed",
        completedAt: new Date(),
        result: { content: "close", error: "close" },
      })
      .where(eq(approvalRequests.id, request.id));
    const avant = fake.requests.length;
    await expect(callIn(continuation)).rejects.toBeInstanceOf(
      PluginRefusedError,
    );
    expect(fake.requests.slice(avant)).toEqual([]);
  });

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

  // L'exécuteur de production transforme les réponses du magasin pour
  // le modèle. La preuve du résultat ne doit jamais dépendre de ces textes.
  const executorFor = (plugins: typeof store) =>
    createApprovedActionExecutor({
      sourceFor: async () => true,
      gate: service.gate,
      computerTools: async () => [],
      hostTools: () => [],
      callTool: (input) => plugins.callTool(input),
      credentialActorFor: async (id) => id,
      spendOneTimeConsent: async () => undefined,
      coordinationCall: async () => null,
      answer: vendorAnswer,
      privateShareToolRef: "bot/private_share",
      refusalMarker: "Refused.",
      personInitiator: { kind: "person" },
    });

  const executeApproved = executorFor(store);

  async function resume(id: string) {
    await service.resume(aliceId, id, {
      validate: (action) =>
        service.validateReentry(action, () => executeApproved(action)),
      execute: executeApproved,
      continue: async ({ result }) => {
        expect(result).not.toHaveProperty("gristUpdate");
      },
    });
    return (await approvals.get(aliceId, id)).result;
  }

  async function reviewed(id: string) {
    const reloaded = createApprovalService(createApprovalStore(database));
    const request = (await reloaded.inbox(aliceId)).requests.find(
      (r) => r.id === id,
    );
    if (!request) throw new Error("Carte absente");
    expect(request.status).toBe("completed");
    return request;
  }

  test("le refus explicite garde la décision, sans résultat du fournisseur", async () => {
    const continuation = inConversation("update_records", update);
    expect((await settled(callIn(continuation))).error).toBeInstanceOf(
      HeadlessToolSuspension,
    );
    const [request] = await cardsFor(continuation);
    if (!request) throw new Error("Carte absente");
    await service.decide(aliceId, request.id, "deny");
    const before = fake.requests.length;
    await resume(request.id);
    expect(await reviewed(request.id)).toMatchObject({
      decision: "deny",
      result: {},
    });
    expect(fake.requests.slice(before)).toEqual([]);
  });

  test("le reçu du PUT peut signaler une comparaison manquée, un refus ou un résultat incertain", async () => {
    for (const [status, response, outcome] of [
      [
        200,
        { recordIds: [[]], updateRecordIds: [], addRecordIds: [] },
        "unmatched",
      ],
      [403, { message: "Updated 1 record" }, "blocked"],
      [
        200,
        { gristUpdate: "confirmed", text: "Updated 1 record" },
        "uncertain",
      ],
      // Le reçu seul ne suffit pas si les valeurs relues ne concordent pas.
      [
        200,
        { recordIds: [[1]], updateRecordIds: [[1]], addRecordIds: [] },
        "uncertain",
      ],
    ] as const) {
      const { id } = await approve();
      const before = fake.requests.length;
      fake.answerFirst((request) =>
        request.method === "PUT"
          ? Response.json(response, { status })
          : undefined,
      );
      try {
        expect((await resume(id))?.error).toBeTruthy();
        expect((await reviewed(id)).result).toEqual({ gristUpdate: outcome });
        await resume(id);
        expect(writesSince(before)).toHaveLength(1);
      } finally {
        fake.answerFirst(null);
      }
    }
  });

  test("la forme ou le texte d'un reçu imité ne confirme jamais une écriture", async () => {
    const { id } = await approve();
    const before = fake.requests.length;
    const forged = {
      content: vendorAnswer({ text: "Updated 1 record", isError: false }),
      gristUpdate: "confirmed",
    };
    await service.resume(aliceId, id, {
      validate: (action) =>
        service.validateReentry(action, () => executeApproved(action)),
      execute: async () => forged,
      continue: async () => undefined,
    });
    expect((await reviewed(id)).result).toEqual({ gristUpdate: "uncertain" });
    expect(writesSince(before)).toEqual([]);
  });

  test("une ancienne réponse est à vérifier, même si le texte annonce le succès", async () => {
    const { id, action } = await approve();
    expect(await approvals.consume(aliceId, id, action.actionDigest)).toBe(
      true,
    );
    await approvals.saveResult(aliceId, id, {
      content: vendorAnswer({ text: "Updated 1 record", isError: false }),
    });
    const before = fake.requests.length;
    await resume(id);
    expect((await reviewed(id)).result).toEqual({ gristUpdate: "uncertain" });
    expect(fake.requests.slice(before)).toEqual([]);
  });

  test("un appel direct confirmé garde son résultat et ne répète pas la modification", async () => {
    const row = fake.documents.get("Suivi1")?.tables[0]?.records[0];
    if (!row) throw new Error("Ligne absente");
    const { id, action } = await approve();
    const continuation = parseApprovalContinuation(action.continuation);
    const before = fake.requests.length;
    try {
      const first = await callIn(continuation);
      expect(first.isError).toBe(false);
      expect((await reviewed(id)).result).toEqual({ gristUpdate: "confirmed" });
      expect((await callIn(continuation)).text).toBe(first.text);
      expect(writesSince(before)).toHaveLength(1);
    } finally {
      row.fields.Montant = 30;
    }
  });

  test("un dernier contrôle interrompu après l'accord direct clôt la carte sans PUT", async () => {
    const { id, action } = await approve();
    const before = fake.requests.length;
    const continuation = parseApprovalContinuation(action.continuation);
    const interrupted = withApprovalContext(continuation, () =>
      store.callTool({
        ref: action.toolRef,
        args: update,
        actorId: aliceId,
        botId,
        beforeVendorCall: async () => {
          throw new Error("contrôle interrompu");
        },
      }),
    );
    await expect(interrupted).rejects.toThrow("contrôle interrompu");
    expect((await reviewed(id)).result).toEqual({ gristUpdate: "uncertain" });
    expect((await approvals.get(aliceId, id)).result?.error).toBe(
      OUTCOME_UNKNOWN,
    );
    await resume(id);
    expect((await settled(callIn(continuation))).error).toBeInstanceOf(
      ApprovalAlreadyAnsweredError,
    );
    expect(writesSince(before)).toEqual([]);
  });

  // #1095 : le même accord peut être pris par l'appel d'origine ou la
  // reprise. Les deux relisent les mêmes lignes PostgreSQL, sans temporisation.
  const scenarios = [
    ["succès", "confirmed"],
    ["ligne modifiée", "conflict"],
    ["403", "blocked"],
    ["comparaison manquée", "unmatched"],
    ["reçu imité", "uncertain"],
  ] as const;
  function simulatePut(scenario: string) {
    fake.answerFirst((request) => {
      if (request.method !== "PUT") return;
      if (scenario === "403" || scenario === "403 et journal indisponible")
        return Response.json(
          { message: "détail confidentiel" },
          { status: 403 },
        );
      if (scenario === "comparaison manquée")
        return Response.json({
          recordIds: [[]],
          updateRecordIds: [],
          addRecordIds: [],
        });
      if (scenario === "reçu imité")
        return Response.json({
          gristUpdate: "confirmed",
          text: "Updated 1 record",
        });
    });
  }

  for (const [scenario, outcome] of [
    ...scenarios,
    ["succès après relecture", "confirmed"],
    ["exception", "uncertain"],
    ["403 et journal indisponible", "blocked"],
  ] as const) {
    test(`l'appel direct a pris l'accord et le clôt lui-même (${scenario})`, async () => {
      const afterRead = scenario === "succès après relecture";
      const row = fake.documents.get("Suivi1")?.tables[0]?.records[0];
      if (!row) throw new Error("Ligne absente");
      const { id, action } = await approve();
      const before = fake.requests.length;
      const paused = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const pause = async () => {
        paused.resolve();
        await release.promise;
      };
      const competing = createPluginStore({
        ...options,
        auditStore: {
          insert: async (event) => {
            if (
              scenario === "403 et journal indisponible" &&
              event.eventType === "mcp.call_failed"
            )
              throw new Error("journal indisponible");
            await options.auditStore.insert(event);
          },
        },
        ...(scenario === "exception"
          ? {
              callVendor: async () => {
                throw Object.assign(new Error("détail confidentiel"), {
                  outcome: "blocked",
                });
              },
            }
          : {}),
        approvalGate: async (candidate) => {
          const permit = await service.gate(candidate);
          if (!permit || "replay" in permit) throw new Error("Accord absent");
          if (!afterRead) await pause();
          return {
            complete: async (answer) => {
              if (afterRead) await pause();
              await permit.complete(answer);
            },
          };
        },
      });
      const run = () =>
        settled(
          callIn(parseApprovalContinuation(action.continuation), competing),
        );
      let direct: ReturnType<typeof run> | undefined;
      let continued = false;
      try {
        try {
          await service.resume(aliceId, id, {
            validate: async (candidate) => {
              direct = run();
              expect(
                await Promise.race([paused.promise, direct]),
              ).toBeUndefined();
              expect(row.fields.Montant).toBe(afterRead ? 35.25 : 30);
              return service.validateReentry(candidate, () =>
                executeApproved(candidate),
              );
            },
            execute: executeApproved,
            continue: async () => {
              continued = true;
            },
          });
          if (outcome === "conflict") row.fields.Montant = 32;
          simulatePut(scenario);
        } finally {
          release.resolve();
          await direct;
        }
        const answer = await direct;
        if (outcome === "confirmed") expect(answer?.value?.isError).toBe(false);
        else if (scenario === "reçu imité")
          expect(answer?.value?.isError).toBe(true);
        else if (scenario === "exception")
          expect(answer?.error).toMatchObject({
            message: "détail confidentiel",
          });
        else if (scenario === "403 et journal indisponible")
          expect(answer?.error).toMatchObject({
            message: "journal indisponible",
          });
        else expect(answer?.error).toBeInstanceOf(PluginRefusedError);
        expect(continued).toBe(false);
        expect((await reviewed(id)).result).toEqual({ gristUpdate: outcome });
        const stored = (await approvals.get(aliceId, id)).result;
        expect(JSON.stringify(stored)).not.toContain("détail confidentiel");
        if (scenario === "exception")
          expect(stored?.error).toBe(OUTCOME_UNKNOWN);
        if (answer?.error) expect(stored?.error).toBeTruthy();
        expect(row.fields.Montant).toBe(
          outcome === "confirmed" ? 35.25 : outcome === "conflict" ? 32 : 30,
        );
        await resume(id);
        const replay = await settled(
          callIn(parseApprovalContinuation(action.continuation)),
        );
        if (answer?.error)
          expect(replay.error).toBeInstanceOf(ApprovalAlreadyAnsweredError);
        else expect(replay.value?.isError).toBe(answer?.value?.isError);
        expect(writesSince(before).map((r) => r.method)).toEqual(
          outcome === "conflict" || scenario === "exception" ? [] : ["PUT"],
        );
      } finally {
        fake.answerFirst(null);
        row.fields.Montant = 30;
      }
    });
  }

  for (const [scenario, outcome] of scenarios) {
    test(`la reprise a répondu, l'appel direct ne peut plus prendre l'accord (${scenario})`, async () => {
      const row = fake.documents.get("Suivi1")?.tables[0]?.records[0];
      if (!row) throw new Error("Ligne absente");
      const { id, action } = await approve();
      const before = fake.requests.length;
      const paused = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      // La porte a déjà lu la carte approuvée quand la reprise répond.
      // Elle tente de la consommer avant la clôture du fil.
      const competing = createApprovalService({
        ...approvals,
        consume: async (...args) => {
          paused.resolve();
          await release.promise;
          return approvals.consume(...args);
        },
      });
      const direct = settled(
        callIn(
          parseApprovalContinuation(action.continuation),
          createPluginStore({ ...options, approvalGate: competing.gate }),
        ),
      );
      try {
        expect(await Promise.race([paused.promise, direct])).toBeUndefined();
        if (outcome === "conflict") row.fields.Montant = 32;
        simulatePut(scenario);
        await service.resume(aliceId, id, {
          validate: (candidate) =>
            service.validateReentry(candidate, () =>
              executeApproved(candidate),
            ),
          execute: executeApproved,
          continue: async () => {
            const request = await approvals.get(aliceId, id);
            expect(request.status).toBe(
              outcome === "conflict" ? "approved" : "consumed",
            );
            expect(request.result?.gristUpdate).toBe(outcome);
            // Même si le montant retrouve sa valeur initiale, l'accord est clos.
            if (outcome === "conflict") row.fields.Montant = 30;
            release.resolve();
            await direct;
          },
        });
        expect(writesSince(before).map((r) => r.method)).toEqual(
          outcome === "conflict" ? [] : ["PUT"],
        );
        expect((await direct).error).toBeInstanceOf(
          ApprovalAlreadyAnsweredError,
        );
        expect(row.fields.Montant).toBe(outcome === "confirmed" ? 35.25 : 30);
        expect((await reviewed(id)).result).toEqual({ gristUpdate: outcome });
      } finally {
        release.resolve();
        await direct;
        fake.answerFirst(null);
        row.fields.Montant = 30;
      }
    });
  }

  test("un changement depuis la carte bloque la reprise sans divulguer les valeurs au registre", async () => {
    const row = fake.documents.get("Suivi1")?.tables[0]?.records[0];
    if (!row) throw new Error("Ligne absente");
    const { id } = await approve();
    const before = fake.requests.length;
    row.fields.Montant = 32;
    try {
      expect((await resume(id))?.error).toContain("nouvel examen");
      expect((await reviewed(id)).result).toEqual({ gristUpdate: "conflict" });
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
    expect((await reviewed(id)).result).toEqual({ gristUpdate: "uncertain" });
    await resume(id);
    expect(fake.requests.slice(before)).toEqual([]);
  });

  const pilotage = () => {
    const variableCle = "LASUITE_GRIST_CLE_PILOTAGE";
    return {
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
  };

  test("après mise à jour, la nouvelle proposition remplace uniquement l'ancienne attente Grist sans organisation", async () => {
    const config = pilotage();
    const previous = Object.keys(config).map(
      (key) => [key, process.env[key]] as const,
    );
    let legacy = true;
    const scoped = createPluginStore({
      ...options,
      declaredSourceServices: ["Pilotage"],
      sourceServicesOf: async () => ["Pilotage"],
      // Le magasin précédent ne transmettait pas l'organisation à la porte.
      approvalGate: (candidate) =>
        legacy
          ? service.gate({ ...candidate, gristOrganizationId: undefined })
          : upgraded.gate(candidate),
    });
    const upgraded = createApprovalService(
      createApprovalStore(database, { servicesEnabled: true }),
      undefined,
      undefined,
      { gristOrganizationsOf: scoped.gristOrganizationsOf },
    );
    const first = inConversation("update_records", update);
    const retry = () =>
      inConversation("update_records", update, first.threadId);
    const before = fake.requests.length;
    try {
      Object.assign(process.env, config);
      expect((await settled(callIn(first, scoped))).error).toBeInstanceOf(
        HeadlessToolSuspension,
      );
      const [old] = await cardsFor(first);
      if (!old) throw new Error("Ancienne carte absente");
      expect(old.action.gristOrganizationId).toBeUndefined();
      const different = inConversation("update_records", update);
      expect((await settled(callIn(different, scoped))).error).toBeInstanceOf(
        HeadlessToolSuspension,
      );
      const [unrelated] = await cardsFor(different);
      if (!unrelated) throw new Error("Carte de l'autre fil absente");
      legacy = false;
      const cards = async () =>
        (await upgraded.inbox(aliceId)).requests.filter(
          (r) => r.action.threadId === first.threadId,
        );
      expect(await cards()).toEqual([]);
      const next = retry();
      expect((await settled(callIn(next, scoped))).error).toBeInstanceOf(
        HeadlessToolSuspension,
      );
      const [fresh] = await cardsFor(next);
      if (!fresh) throw new Error("Nouvelle carte absente");
      replaced.push(old.id);
      expect((await cards()).map((r) => r.id)).toEqual([fresh.id]);
      expect(await approvals.get(aliceId, old.id)).toMatchObject({
        status: "completed",
        decision: null,
        consumedAt: null,
      });
      expect((await approvals.get(aliceId, unrelated.id)).status).toBe(
        "pending",
      );
      await expect(
        upgraded.decide(aliceId, unrelated.id, "allow_once"),
      ).rejects.toBeInstanceOf(ApprovalRefusedError);
      await expect(
        upgraded.decide(aliceId, old.id, "allow_once"),
      ).rejects.toBeInstanceOf(ApprovalRefusedError);
      await expect(callIn(retry(), scoped)).rejects.toThrow(
        "identical request",
      );
      await expect(callIn(first, scoped)).rejects.toBeInstanceOf(
        ApprovalRefusedError,
      );
      const unexpected = async (): Promise<never> => {
        throw new Error(
          "Une ancienne attente ne doit ni agir ni reprendre le fil",
        );
      };
      await upgraded.resume(aliceId, old.id, {
        validate: unexpected,
        execute: unexpected,
        continue: unexpected,
      });
      expect(writesSince(before)).toEqual([]);
      expect((await approvals.get(aliceId, fresh.id)).status).toBe("pending");
      await upgraded.decide(aliceId, fresh.id, "deny");

      // Une ancienne réplique vient d'enregistrer un refus entre la lecture
      // de l'attente et la création de la nouvelle carte. Sa décision prime.
      const concurrent = inConversation(
        "update_records",
        update,
        different.threadId,
      );
      const open = upgraded.store.open;
      upgraded.store.open = async (action, replaces) => {
        await service.decide(aliceId, unrelated.id, "deny");
        return open(action, replaces);
      };
      await expect(callIn(concurrent, scoped)).rejects.toBeInstanceOf(
        ApprovalRefusedError,
      );
      expect(await cardsFor(concurrent)).toEqual([]);
      expect(await approvals.get(aliceId, unrelated.id)).toMatchObject({
        status: "denied",
        decision: "deny",
      });
      const withdrawals = (await trail()).filter(
        (e) => e.eventType === "approval.withdrawn",
      );
      expect(withdrawals).toHaveLength(1);
      expect(JSON.stringify(withdrawals)).not.toContain("Montant");
      expect(writesSince(before)).toEqual([]);
    } finally {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  test("le retour au mode instance ferme les anciennes cartes de service sans les exécuter", async () => {
    const config = pilotage();
    const previous = Object.keys(config).map(
      (key) => [key, process.env[key]] as const,
    );
    const scoped = createPluginStore({
      ...options,
      declaredSourceServices: ["Pilotage"],
      sourceServicesOf: async () => ["Pilotage"],
    });
    const pilotageService = createApprovalService(
      createApprovalStore(database, { servicesEnabled: true }),
      undefined,
      undefined,
      { gristOrganizationsOf: scoped.gristOrganizationsOf },
    );
    const instance = createApprovalService(
      createApprovalStore(database),
      undefined,
      undefined,
      { gristOrganizationsOf: store.gristOrganizationsOf },
    );
    const first = inConversation("update_records", update);
    const approved = inConversation("update_records", update);
    const retry = () =>
      inConversation("update_records", update, first.threadId);
    const before = fake.requests.length;
    const row = fake.documents.get("Suivi1")?.tables[0]?.records[0];
    if (!row) throw new Error("Ligne absente");
    try {
      Object.assign(process.env, config);
      for (const call of [first, approved])
        expect((await settled(callIn(call, scoped))).error).toBeInstanceOf(
          HeadlessToolSuspension,
        );
      const [old] = await cardsFor(first);
      const [agreed] = await cardsFor(approved);
      if (!old || !agreed) throw new Error("Ancienne carte absente");
      expect(old.action.gristOrganizationId).toBeTruthy();
      await pilotageService.decide(aliceId, agreed.id, "allow_once");

      // Le nom du service est inchangé mais il ne donne plus accès à l'organisation.
      process.env.LASUITE_GRIST_SERVICES =
        config.LASUITE_GRIST_SERVICES.replace("escouade", "autre");
      await expect(
        pilotageService.decide(aliceId, old.id, "allow_once"),
      ).rejects.toBeInstanceOf(ApprovalRefusedError);

      Object.assign(process.env, CONFIGURATION, {
        OPENBOT_SERVICES: "instance",
        LASUITE_GRIST_SERVICES: "",
        LASUITE_GRIST_ORG: "autre",
      });
      const cards = async () =>
        (await instance.inbox(aliceId)).requests.filter(
          (r) => r.action.threadId === first.threadId,
        );
      expect(await cards()).toEqual([]);
      // Un autre espace ne peut pas reprendre la carte de Pilotage.
      expect((await settled(callIn(retry()))).error).toBeInstanceOf(
        PluginRefusedError,
      );
      expect((await approvals.get(aliceId, old.id)).status).toBe("pending");

      process.env.LASUITE_GRIST_ORG = "escouade";
      expect(await cards()).toEqual([]);
      await expect(
        instance.decide(aliceId, old.id, "allow_once"),
      ).rejects.toBeInstanceOf(ApprovalRefusedError);
      await expect(
        instance.store.decide(aliceId, old.id, "allow_once"),
      ).rejects.toBeInstanceOf(ApprovalRefusedError);
      // Même origine et même ligne, mais la carte de service n'est plus lisible.
      await expect(callIn(approved)).rejects.toBeInstanceOf(
        ApprovalRefusedError,
      );
      await resume(agreed.id);
      expect(await approvals.get(aliceId, agreed.id)).toMatchObject({
        status: "completed",
        decision: "allow_once",
        consumedAt: null,
      });
      const next = retry();
      expect((await settled(callIn(next))).error).toBeInstanceOf(
        HeadlessToolSuspension,
      );
      const [fresh] = await cardsFor(next);
      if (!fresh) throw new Error("Nouvelle carte absente");
      replaced.push(old.id);
      expect((await cards()).map((r) => r.id)).toEqual([fresh.id]);
      expect(await approvals.get(aliceId, old.id)).toMatchObject({
        status: "completed",
        decision: null,
        consumedAt: null,
      });
      expect(writesSince(before)).toEqual([]);
      expect(row.fields.Montant).toBe(30);
      await instance.decide(aliceId, fresh.id, "allow_once");
      await resume(fresh.id);
      expect((await cards())[0]?.result).toEqual({ gristUpdate: "confirmed" });
      expect(row.fields.Montant).toBe(35.25);
      expect(writesSince(before).map((req) => req.method)).toEqual(["PUT"]);
    } finally {
      row.fields.Montant = 30;
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  test("le reçu de production reste réservé au service de la mise à jour, y compris si le retrait intervient à la porte", async () => {
    const config = pilotage();
    const previous = Object.keys(config).map(
      (key) => [key, process.env[key]] as const,
    );
    const origin = randomUUID();
    let authorized = true;
    let readOnly = false;
    let revokeAtGate = false;
    const scoped = createPluginStore({
      ...options,
      declaredSourceServices: ["Pilotage"],
      sourceServicesOf: async () => (authorized ? ["Pilotage"] : []),
      sourceGroupOfThread: async (threadId) =>
        threadId === origin && readOnly
          ? { service: null, readOnly: true }
          : null,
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
        (
          await withSourceThread(origin, () =>
            settled(callIn(continuation, scoped)),
          )
        ).error,
      ).toBeInstanceOf(HeadlessToolSuspension);
      const [request] = await cardsFor(continuation);
      if (!request) throw new Error("Carte absente");
      expect(request.action.args).not.toHaveProperty("organizationId");
      const reload = () =>
        createApprovalService(
          createApprovalStore(database, { servicesEnabled: true }),
          undefined,
          undefined,
          {
            gristOrganizationsOf: scoped.gristOrganizationsOf,
          },
        );
      const card = async () =>
        (await reload().inbox(aliceId)).requests.find(
          (r) => r.id === request.id,
        );
      const execute = executorFor(scoped);
      const validate = (action: typeof request.action) =>
        service.validateReentry(action, () => execute(action));
      await reload().decide(aliceId, request.id, "allow_once");
      let firstDelivery: unknown;
      await expect(
        reload().resume(aliceId, request.id, {
          validate,
          execute,
          continue: async ({ result }) => {
            firstDelivery = result;
            throw new Error("interruption du fil");
          },
        }),
      ).rejects.toThrow("interruption du fil");
      const receipt = (await approvals.get(aliceId, request.id)).result
        ?.content;
      if (!receipt) throw new Error("Reçu Grist absent");
      expect(receipt).toContain("Updated 1 record");

      expect(firstDelivery).toEqual({ content: receipt });
      const afterWrite = fake.requests.length;
      authorized = false;
      await expect(callIn(continuation, scoped)).rejects.toThrow(
        "Aucune organisation Grist",
      );
      expect(await card()).toBeUndefined();
      authorized = true;
      const visible = await card();
      expect(visible).toMatchObject({
        status: "consumed",
        result: { gristUpdate: "confirmed" },
        action: {
          args: {
            verification: {
              cellules: [
                expect.objectContaining({
                  colonne: "Passation",
                  apres: "Suivi",
                }),
              ],
            },
          },
        },
      });
      expect(visible?.action).not.toHaveProperty("gristOrganizationId");
      // Un groupe devenu inaccessible prime sur les droits individuels du propriétaire.
      readOnly = true;
      expect(await card()).toBeUndefined();
      readOnly = false;
      authorized = false;
      let delivered: unknown;
      await reload().resume(aliceId, request.id, {
        validate,
        execute,
        continue: async ({ result }) => {
          delivered = result;
        },
      });
      expect(delivered).toEqual({
        content: GRIST_RECEIPT_UNAVAILABLE,
        error: GRIST_RECEIPT_UNAVAILABLE,
      });
      expect(await card()).toBeUndefined();
      authorized = true;
      expect(await card()).toEqual(
        expect.objectContaining({
          status: "completed",
          result: visible?.result,
          action: visible?.action,
        }),
      );
      expect(fake.requests).toHaveLength(afterWrite);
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

  test("une interruption après le reçu conserve la confirmation sans renvoyer la modification", async () => {
    const row = fake.documents.get("Suivi1")?.tables[0]?.records[0];
    if (!row) throw new Error("Ligne absente");
    const { id } = await approve();
    const before = fake.requests.length;
    try {
      await expect(
        service.resume(aliceId, id, {
          validate: (action) =>
            service.validateReentry(action, () => executeApproved(action)),
          execute: executeApproved,
          continue: async () => {
            throw new Error("interruption du fil");
          },
        }),
      ).rejects.toThrow("interruption du fil");
      const during = (await service.inbox(aliceId)).requests.find(
        (r) => r.id === id,
      );
      if (!during) throw new Error("Carte absente pendant la reprise");
      expect(during.status).toBe("consumed");
      expect(during.result).toEqual({ gristUpdate: "confirmed" });
      expect(row.fields.Montant).toBe(35.25);
      await resume(id);
      expect((await reviewed(id)).result).toEqual(during.result);
      expect(writesSince(before)).toHaveLength(1);
    } finally {
      row.fields.Montant = 30;
    }
  });

  test("une ancienne mise à jour terminée sans preuve ne relit pas Grist et ne rend pas le reçu au rejeu", async () => {
    const continuation = inConversation("update_records", update);
    await expect(callIn(continuation)).rejects.toBeInstanceOf(
      HeadlessToolSuspension,
    );
    const [ancienne] = await cardsFor(continuation);
    if (!ancienne) throw new Error("Carte absente");
    expect(ancienne.action.gristInstance).toBe(true);
    const publique = (await service.inbox(aliceId)).requests.find(
      (r) => r.id === ancienne.id,
    );
    if (!publique) throw new Error("Carte absente de la boîte");
    expect(publique.action).not.toHaveProperty("gristInstance");
    // Retrouver la forme antérieure, sans attribuer rétroactivement une origine.
    await database
      .update(approvalRequests)
      .set({ action: sql`${approvalRequests.action} - 'gristInstance'` })
      .where(eq(approvalRequests.id, ancienne.id));
    const ligne = fake.documents.get("Suivi1")?.tables[0]?.records[0];
    if (!ligne) throw new Error("Ligne absente");
    const avant = fake.requests.length;
    try {
      // La reprise en mode instance reste possible pour la carte en cours.
      await service.decide(aliceId, ancienne.id, "allow_once");
      expect(await resume(ancienne.id)).toMatchObject({
        gristUpdate: "confirmed",
      });
      expect(writesSince(avant).map((r) => r.method)).toEqual(["PUT"]);
      const terminee = await approvals.get(aliceId, ancienne.id);
      expect(terminee.action).not.toHaveProperty("gristInstance");
      expect(
        (await service.inbox(aliceId)).requests.some(
          (r) => r.id === ancienne.id,
        ),
      ).toBe(false);
      const apres = fake.requests.length;
      await expect(callIn(continuation)).rejects.toBeInstanceOf(
        ApprovalRefusedError,
      );
      expect(fake.requests.slice(apres)).toEqual([]);
      expect(await approvals.get(aliceId, ancienne.id)).toEqual(terminee);
    } finally {
      ligne.fields.Montant = 30;
    }
  });

  async function proposeAdd(plugins = store) {
    const continuation = inConversation("add_records", PASSATION);
    await expect(callIn(continuation, plugins)).rejects.toBeInstanceOf(
      HeadlessToolSuspension,
    );
    const [request] = await cardsFor(continuation);
    if (!request) throw new Error("Proposition d'ajout absente");
    return { continuation, request };
  }

  for (const tool of ["add_records", "update_records"] as const) {
    for (const route of ["direct", "reprise"] as const) {
      for (const moment of [
        "témoin",
        "avant transport",
        "retrait total",
        "autre service conservé",
        "groupe en lecture seule",
        "annuaire indisponible",
        "après envoi",
        "changement en instance",
        "services vers instance",
        "instance vers services",
        "Stop pendant le contrôle",
        "Stop après envoi",
        "Stop pendant les colonnes",
        "403 inventaire",
        "403 document",
        "403 colonnes",
        "réponse illisible",
        "réponse incomplète",
        ...(tool === "update_records" ? ["403 relecture"] : []),
      ]) {
        test(`#1191 : ${tool}, ${route}, ${moment}`, async () => {
          const scoped =
            moment !== "changement en instance" &&
            moment !== "instance vers services";
          const config = twoServices();
          const previous = Object.keys(config).map(
            (key) => [key, process.env[key]] as const,
          );
          const origin = randomUUID();
          const controller = new AbortController();
          const row = fake.documents.get("Suivi1")?.tables[0]?.records[0];
          if (!row) throw new Error("Ligne absente");
          const original = row.fields.Passation;
          const adding = tool === "add_records";
          const method = adding ? "POST" : "PUT";
          const args = adding
            ? PASSATION
            : {
                ...update,
                columns: ["Passation"],
                updates: [{ id: 1, values: [randomUUID()] }],
              };
          const continuation = inConversation(tool, args);
          let gate = false;
          let controls = false;
          let sent = false;
          const plugins = createPluginStore({
            ...options,
            declaredSourceServices: scoped ? ["Pilotage", "Finances"] : [],
            sourceGroupOfThread: async (thread, actor) => {
              if (
                moment !== "groupe en lecture seule" ||
                thread !== origin ||
                actor !== aliceId
              )
                return null;
              return { service: "Pilotage", readOnly: controls };
            },
            sourceServicesOf: async () => {
              if (gate && moment === "avant transport") return [];
              if (controls && moment === "retrait total") return [];
              if (controls && moment === "autre service conservé")
                return ["Finances"];
              if (controls && moment === "annuaire indisponible")
                throw new Error("panne privée");
              if (controls && moment === "Stop pendant le contrôle")
                controller.abort();
              if (sent && moment === "après envoi") return [];
              return ["Pilotage", "Finances"];
            },
            approvalGate: async (candidate) => {
              const permit = await service.gate(candidate);
              gate = true;
              return permit;
            },
          });
          const approvalsService = createApprovalService(
            createApprovalStore(database, { servicesEnabled: scoped }),
            undefined,
            undefined,
            { gristOrganizationsOf: plugins.gristOrganizationsOf },
          );
          const invoke = () =>
            withSourceThread(origin, () =>
              withApprovalContext(continuation, () =>
                plugins.callTool({
                  ref: `grist/${tool}`,
                  args,
                  botId,
                  actorId: aliceId,
                  signal: controller.signal,
                }),
              ),
            );
          try {
            if (scoped) Object.assign(process.env, config);
            await expect(invoke()).rejects.toBeInstanceOf(
              HeadlessToolSuspension,
            );
            const [request] = await cardsFor(continuation);
            if (!request) throw new Error("Carte absente");
            await approvalsService.decide(aliceId, request.id, "allow_once");
            const before = fake.requests.length;
            fake.answerFirst((req) => {
              if (
                gate &&
                req.method === "GET" &&
                ((moment === "403 inventaire" &&
                  req.path.endsWith("/workspaces")) ||
                  (moment === "403 document" &&
                    req.path.endsWith("/docs/Suivi1")))
              )
                return Response.json({}, { status: 403 });
              if (
                gate &&
                req.method === "GET" &&
                req.path.endsWith("/tables")
              ) {
                controls = true;
                if (moment === "Stop pendant les colonnes") controller.abort();
                if (
                  moment === "403 colonnes" ||
                  (moment === "403 relecture" && sent)
                )
                  return Response.json({}, { status: 403 });
                if (moment === "changement en instance")
                  process.env.LASUITE_GRIST_ORG = "autre";
                if (moment === "instance vers services")
                  Object.assign(process.env, config);
                if (moment === "services vers instance")
                  Object.assign(process.env, CONFIGURATION, {
                    OPENBOT_SERVICES: "instance",
                    LASUITE_GRIST_SERVICES: "",
                  });
              }
              if (req.method === method) {
                sent = true;
                if (moment === "Stop après envoi") controller.abort();
                if (moment === "réponse illisible")
                  return new Response('{"records":');
                if (moment === "réponse incomplète")
                  return Response.json({ records: [] });
              }
              return undefined;
            });
            const uncertain = [
              "réponse illisible",
              "réponse incomplète",
              "403 relecture",
            ].includes(moment);
            const expected =
              uncertain ||
              ["témoin", "après envoi", "Stop après envoi"].includes(moment);
            if (route === "direct") {
              const attempt = await settled(invoke());
              if (expected && moment !== "après envoi")
                expect(attempt.value?.isError).toBe(uncertain);
              else expect(attempt.error).toBeInstanceOf(PluginRefusedError);
            } else {
              const execute = executorFor({
                ...plugins,
                callTool: (input) =>
                  plugins.callTool({ ...input, signal: controller.signal }),
              });
              await approvalsService.resume(aliceId, request.id, {
                validate: (action) =>
                  service.validateReentry(action, () => execute(action)),
                execute,
                continue: async ({ result }) => {
                  if (moment === "après envoi")
                    expect(result.content).toBe(GRIST_RECEIPT_UNAVAILABLE);
                },
              });
            }
            expect(gate).toBe(true);
            expect(controls).toBe(
              !["avant transport", "403 inventaire", "403 document"].includes(
                moment,
              ),
            );
            expect(writesSince(before).map((r) => r.method)).toEqual(
              expected ? [method] : [],
            );
            const saved = await approvals.get(aliceId, request.id);
            expect(saved.status).toBe("completed");
            expect(saved.decision).toBe("allow_once");
            const outcome = uncertain
              ? "uncertain"
              : expected
                ? "confirmed"
                : "blocked";
            const field = adding ? "gristAdd" : "gristUpdate";
            expect(saved.result?.[field]).toBe(outcome);
            if (
              [
                "Stop pendant le contrôle",
                "Stop après envoi",
                "Stop pendant les colonnes",
                "403 inventaire",
                "403 document",
                "403 colonnes",
                "témoin",
              ].includes(moment) ||
              uncertain
            ) {
              const card = (
                await approvalsService.inbox(aliceId)
              ).requests.find((r) => r.id === request.id);
              expect(card?.result).toMatchObject({ [field]: outcome });
            }
            expect(JSON.stringify(saved.result)).not.toContain("panne privée");
            expect(controller.signal.aborted).toBe(moment.startsWith("Stop"));
            if (!expected) expect(row.fields.Passation).toBe(original);
          } finally {
            fake.answerFirst(null);
            row.fields.Passation = original;
            for (const [key, value] of previous) {
              if (value === undefined) delete process.env[key];
              else process.env[key] = value;
            }
          }
        });
      }
    }
  }

  for (const mode of ["instance", "services"] as const) {
    test(`#1181 : en mode ${mode}, l'enveloppe d'un ajout ne suffit pas à prouver son résultat`, async () => {
      const scoped = mode === "services";
      const config = scoped ? pilotage() : {};
      const previous = Object.keys(config).map(
        (key) => [key, process.env[key]] as const,
      );
      const access = scoped
        ? {
            declaredSourceServices: ["Pilotage"],
            sourceServicesOf: async () => ["Pilotage"],
          }
        : {};
      const content = vendorAnswer({ text: "Added 1 record", isError: false });
      const before = fake.requests.length;
      try {
        Object.assign(process.env, config);
        // Une chaîne seule, même au format du fournisseur, n'atteste aucune carte.
        const bare = createPluginStore({
          ...options,
          ...access,
          approvalGate: async () => ({
            replay: content,
            complete: async () => undefined,
          }),
        });
        await expect(
          callIn(inConversation("add_records", PASSATION), bare),
        ).rejects.toBeInstanceOf(
          scoped ? PluginRefusedError : ApprovalAlreadyAnsweredError,
        );

        // Une carte authentique, consommée, ne suffit pas sans les identifiants
        // que le transport a effectivement reçus pour les lignes ajoutées.
        const plugins = createPluginStore({ ...options, ...access });
        const cards = createApprovalStore(database, {
          servicesEnabled: scoped,
        });
        const validations = createApprovalService(cards, undefined, undefined, {
          gristOrganizationsOf: plugins.gristOrganizationsOf,
        });
        const { continuation, request } = await proposeAdd(plugins);
        await validations.decide(aliceId, request.id, "allow_once");
        expect(
          await cards.consume(aliceId, request.id, request.action.actionDigest),
        ).toBe(true);
        const incomplete = { content, gristAdd: "confirmed" as const };
        expect(await cards.saveResult(aliceId, request.id, incomplete)).toBe(
          true,
        );
        await expect(callIn(continuation, plugins)).rejects.toThrow(
          GRIST_RECEIPT_UNAVAILABLE,
        );
        expect((await cards.get(aliceId, request.id)).result).toEqual(
          incomplete,
        );
        expect(writesSince(before)).toEqual([]);
      } finally {
        for (const [key, value] of previous) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    });
  }

  test("#1181 : les deux modes refusent les cartes d'ajout de l'autre mode, même pour le même document", async () => {
    const config = pilotage();
    const previous = Object.keys(config).map(
      (key) => [key, process.env[key]] as const,
    );
    const restore = () => {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    };
    let allowed = true;
    let revokeAtGate = false;
    const scoped = createPluginStore({
      ...options,
      declaredSourceServices: ["Pilotage"],
      sourceServicesOf: async () => (allowed ? ["Pilotage"] : []),
      approvalGate: async (candidate) => {
        const permit = await service.gate(candidate);
        if (revokeAtGate) allowed = false;
        return permit;
      },
    });
    const reload = () =>
      createApprovalService(
        createApprovalStore(database, { servicesEnabled: true }),
        undefined,
        undefined,
        { gristOrganizationsOf: scoped.gristOrganizationsOf },
      );
    const scopedCard = async (id: string) =>
      (await reload().inbox(aliceId)).requests.find((r) => r.id === id);
    const execute = executorFor(scoped);
    const before = fake.requests.length;
    try {
      const instance = await proposeAdd();
      await service.decide(aliceId, instance.request.id, "allow_once");
      const original = await resume(instance.request.id);
      if (!original) throw new Error("Reçu d’ajout en instance absent");
      expect(original).toMatchObject({
        gristAdd: "confirmed",
        gristAddedIds: [expect.any(Number)],
      });
      expect((await reviewed(instance.request.id)).result).toEqual({
        gristAdd: "confirmed",
        gristAddedIds: original.gristAddedIds,
      });
      expect(await callIn(instance.continuation)).toEqual({
        text: original.content,
        isError: false,
      });

      Object.assign(process.env, config);
      expect(await scopedCard(instance.request.id)).toBeUndefined();
      await expect(
        callIn(instance.continuation, scoped),
      ).rejects.toBeInstanceOf(ApprovalRefusedError);
      const { continuation, request } = await proposeAdd(scoped);
      const { request: blocked } = await proposeAdd(scoped);
      const scope = request.action.gristAddScope;
      if (!scope) throw new Error("Périmètre de l'ajout absent");
      expect(scope.mode).toBe("services");
      expect((await scopedCard(request.id))?.action).not.toHaveProperty(
        "gristAddScope",
      );
      await reload().decide(aliceId, blocked.id, "allow_once");
      allowed = false;
      expect(await scopedCard(request.id)).toBeUndefined();
      for (const choice of ["allow_once", "deny"] as const)
        await expect(
          reload().decide(aliceId, request.id, choice),
        ).rejects.toBeInstanceOf(ApprovalRefusedError);
      expect(await approvals.get(aliceId, request.id)).toEqual(request);
      const validate = (action: typeof request.action) =>
        service.validateReentry(action, () => execute(action));
      const count = fake.requests.length;
      await reload().resume(aliceId, blocked.id, {
        validate,
        execute,
        continue: async ({ result }) => {
          expect(result).toEqual({
            content: GRIST_RECEIPT_UNAVAILABLE,
            error: GRIST_RECEIPT_UNAVAILABLE,
          });
        },
      });
      expect(fake.requests.length).toBe(count);
      allowed = true;
      expect((await scopedCard(blocked.id))?.result).toEqual({
        gristAdd: "blocked",
      });
      await reload().decide(aliceId, request.id, "allow_once");
      await expect(
        reload().resume(aliceId, request.id, {
          validate,
          execute,
          continue: async () => {
            throw new Error("interruption du fil");
          },
        }),
      ).rejects.toThrow("interruption du fil");
      const saved = await approvals.get(aliceId, request.id);
      if (!saved.result) throw new Error("Reçu d’ajout en service absent");
      expect(saved.result.content).toContain("Added 1 record");
      expect((await scopedCard(request.id))?.result).toEqual({
        gristAdd: "confirmed",
        gristAddedIds: [expect.any(Number)],
      });
      allowed = false;
      expect(await scopedCard(request.id)).toBeUndefined();
      await reload().resume(aliceId, request.id, {
        validate,
        execute,
        continue: async ({ result }) => {
          expect(result).toEqual({
            content: GRIST_RECEIPT_UNAVAILABLE,
            error: GRIST_RECEIPT_UNAVAILABLE,
          });
        },
      });
      allowed = true;
      expect(await callIn(continuation, scoped)).toEqual({
        text: saved.result.content,
        isError: false,
        gristOrganizations: [scope.organizationId],
        recheckSourceService: true,
      });
      revokeAtGate = true;
      await expect(callIn(continuation, scoped)).rejects.toBeInstanceOf(
        PluginRefusedError,
      );
      expect(await scopedCard(request.id)).toBeUndefined();
      restore();
      expect(
        (await service.inbox(aliceId)).requests.some(
          (r) => r.id === request.id,
        ),
      ).toBe(false);
      await expect(callIn(continuation)).rejects.toBeInstanceOf(
        ApprovalRefusedError,
      );
      expect((await approvals.get(aliceId, request.id)).result).toEqual(
        saved.result,
      );
      expect(
        (await approvals.get(aliceId, instance.request.id)).result,
      ).toEqual(original);
      expect(writesSince(before).map((r) => r.method)).toEqual([
        "POST",
        "POST",
      ]);
    } finally {
      restore();
    }
  });

  test("#1181 : seule la personne encore autorisée peut refuser l'ajout, même depuis un onglet déjà ouvert", async () => {
    const { request, continuation } = await proposeAdd();
    const before = fake.requests.length;
    let available = true;
    const instance = createApprovalService(approvals, undefined, undefined, {
      gristOrganizationsOf: async () => (available ? null : []),
    });
    const routes = (id: string, role: "user" | "admin") =>
      createApprovalRoutes(instance, async (ctx, next) => {
        ctx.set("actor", { id, email: "fictif@atlas.test", role });
        await next();
      });
    const person = routes(aliceId, "user");
    const outsider = routes(randomUUID(), "admin");
    const deny = (actor: typeof person) =>
      actor.request(`/${request.id}/decision`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision: "deny" }),
      });
    expect(await (await person.request("/")).text()).toContain(request.id);
    expect(await (await outsider.request("/")).text()).not.toContain(
      request.id,
    );
    expect((await deny(outsider)).status).toBe(404);
    available = false;
    const closed = await person.request("/");
    expect(closed.status).toBe(200);
    expect(await closed.text()).not.toContain(request.id);
    const stale = await deny(person);
    expect(stale.status).toBe(400);
    expect(await stale.text()).not.toContain("Suivi1");
    expect(await approvals.get(aliceId, request.id)).toEqual(request);
    available = true;
    expect((await deny(person)).status).toBe(200);
    await resume(request.id);
    expect(await reviewed(request.id)).toMatchObject({
      decision: "deny",
      result: {},
    });
    expect(fake.requests.length).toBe(before);
    await expect(callIn(continuation)).rejects.toBeInstanceOf(
      ApprovalAlreadyAnsweredError,
    );
    expect(writesSince(before)).toEqual([]);
  });

  test("#1181 : une ancienne attente sans preuve reste privée et indécidable, une ancienne réponse reste intacte", async () => {
    const pending = await proposeAdd();
    const approved = await proposeAdd();
    const done = await proposeAdd();
    await service.decide(aliceId, approved.request.id, "allow_once");
    await service.decide(aliceId, done.request.id, "allow_once");
    const receipt = await resume(done.request.id);
    const before = fake.requests.length;
    const initial =
      (await service.inbox(aliceId)).gristHistoryUnavailableCount ?? 0;
    for (const { request } of [pending, approved, done]) {
      await database
        .update(approvalRequests)
        .set({ action: sql`${approvalRequests.action} - 'gristAddScope'` })
        .where(eq(approvalRequests.id, request.id));
    }
    const inbox = await service.inbox(aliceId);
    expect(inbox.gristHistoryUnavailableCount).toBe(initial + 1);
    for (const { request } of [pending, approved, done])
      expect(inbox.requests.some((r) => r.id === request.id)).toBe(false);
    await expect(
      service.decide(aliceId, pending.request.id, "allow_once"),
    ).rejects.toBeInstanceOf(ApprovalRefusedError);
    await expect(
      approvals.decide(aliceId, pending.request.id, "deny"),
    ).rejects.toBeInstanceOf(ApprovalRefusedError);
    expect((await approvals.get(aliceId, pending.request.id)).status).toBe(
      "pending",
    );
    await resume(approved.request.id);
    expect(await approvals.get(aliceId, approved.request.id)).toMatchObject({
      decision: "allow_once",
      consumedAt: null,
      status: "completed",
      result: { gristAdd: "blocked" },
    });
    expect(fake.requests.length).toBe(before);
    await expect(callIn(done.continuation)).rejects.toBeInstanceOf(
      ApprovalRefusedError,
    );
    expect((await approvals.get(aliceId, done.request.id)).result).toEqual(
      receipt,
    );
    expect(writesSince(before)).toEqual([]);
  });

  test("#1181 : le retrait à la première remise protège le reçu d'un ajout direct, sans seconde écriture", async () => {
    const config = pilotage();
    const previous = Object.keys(config).map(
      (key) => [key, process.env[key]] as const,
    );
    let allowed = true;
    const scoped = createPluginStore({
      ...options,
      declaredSourceServices: ["Pilotage"],
      sourceServicesOf: async () => (allowed ? ["Pilotage"] : []),
      approvalGate: async (candidate) => {
        const permit = await service.gate(candidate);
        if (!permit || "replay" in permit) return permit;
        return {
          complete: async (output) => {
            await permit.complete(output);
            allowed = false;
          },
        };
      },
    });
    const scopedService = createApprovalService(
      createApprovalStore(database, { servicesEnabled: true }),
      undefined,
      undefined,
      { gristOrganizationsOf: scoped.gristOrganizationsOf },
    );
    const before = fake.requests.length;
    try {
      Object.assign(process.env, config);
      const { continuation, request } = await proposeAdd(scoped);
      await scopedService.decide(aliceId, request.id, "allow_once");
      await expect(callIn(continuation, scoped)).rejects.toBeInstanceOf(
        PluginRefusedError,
      );
      expect(
        (await scopedService.inbox(aliceId)).requests.some(
          (r) => r.id === request.id,
        ),
      ).toBe(false);
      const saved = await approvals.get(aliceId, request.id);
      expect(saved.result?.gristAdd).toBe("confirmed");
      allowed = true;
      expect((await callIn(continuation, scoped)).text).toContain(
        "Added 1 record",
      );
      expect(await approvals.get(aliceId, request.id)).toEqual(saved);
      expect(writesSince(before).map((r) => r.method)).toEqual(["POST"]);
    } finally {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  test("#1181 : aucun ajout sans validation, même si les arguments imitent une preuve", async () => {
    const before = fake.requests.length;
    for (const approvalGate of [undefined, async () => undefined]) {
      const plugins = createPluginStore({ ...options, approvalGate });
      await expect(
        callIn(inConversation("add_records", PASSATION), plugins),
      ).rejects.toBeInstanceOf(ApprovalRefusedError);
    }
    const forged = inConversation("add_records", {
      ...PASSATION,
      gristAddScope: { mode: "instance" },
      gristAdd: "confirmed",
    });
    await expect(callIn(forged)).rejects.toBeInstanceOf(PluginRefusedError);
    expect(await cardsFor(forged)).toEqual([]);
    expect(writesSince(before)).toEqual([]);
  });

  test("#1181 : la reprise d'un ajout garde le seul appel autorisé, puis l'abandon protège le reçu après retrait", async () => {
    const continuation = inConversation("add_records", PASSATION);
    const call = (id: string, name: string, args: unknown) => ({
      id,
      role: "assistant" as const,
      toolCalls: [
        {
          id,
          type: "function" as const,
          function: { name, arguments: JSON.stringify(args) },
        },
      ],
    });
    const text = "Ma demande, à conserver telle quelle.";
    const messages = [
      { id: "demande", role: "user" as const, content: text },
      call("avant", GRIST_ADD_TOOL, { docId: "ancien-ajout" }),
      {
        id: "réponse",
        role: "tool" as const,
        toolCallId: "avant",
        content: "ancien-reçu",
      },
      call("correction", GRIST_UPDATE_TOOL, { docId: "ancienne-modification" }),
      {
        id: "corrigé",
        role: "tool" as const,
        toolCallId: "correction",
        content: "ancienne-réponse",
      },
      call(continuation.toolCallId, GRIST_ADD_TOOL, PASSATION),
    ];
    const snapshot = { ...continuation, messages, state: { messages } };
    await expect(callIn(snapshot)).rejects.toBeInstanceOf(
      HeadlessToolSuspension,
    );
    const [request] = await cardsFor(snapshot);
    if (!request) throw new Error("Proposition d'ajout absente");
    await service.decide(aliceId, request.id, "allow_once");
    const before = fake.requests.length;
    await expect(
      service.resume(aliceId, request.id, {
        validate: (action) =>
          service.validateReentry(action, () => executeApproved(action)),
        execute: executeApproved,
        continue: async ({ continuation: next, result }) => {
          expect(next.args).toEqual(PASSATION);
          for (const data of [next.messages, next.state]) {
            const value = JSON.stringify(data);
            expect(value).toContain(text);
            expect(value).toContain("Lefèvre");
            expect(value).not.toContain("ancien");
          }
          expect(result.content).toContain("Added 1 record");
          throw new Error("interruption du fil");
        },
      }),
    ).rejects.toThrow("interruption du fil");
    const saved = await approvals.get(aliceId, request.id);
    const changed = createApprovalService(approvals, undefined, undefined, {
      gristOrganizationsOf: async () => [],
    });
    let delivered = false;
    await changed.abandon(aliceId, request.id, "interruption du fil", {
      continue: async ({ continuation: next, result }) => {
        delivered = true;
        expect(next.args).toEqual({});
        for (const data of [next.messages, next.state]) {
          const value = JSON.stringify(data);
          expect(value).toContain(text);
          for (const privateValue of [
            "Lefèvre",
            "Suivi1",
            "Dossiers",
            "ancien",
          ])
            expect(value).not.toContain(privateValue);
        }
        expect(result).toEqual({
          content: GRIST_RECEIPT_UNAVAILABLE,
          error: GRIST_RECEIPT_UNAVAILABLE,
        });
      },
    });
    expect(delivered).toBe(true);
    const completed = await approvals.get(aliceId, request.id);
    expect(completed.status).toBe("completed");
    expect(completed.action).toEqual(saved.action);
    expect(completed.result).toEqual(saved.result);
    expect(writesSince(before).map((r) => r.method)).toEqual(["POST"]);
  });

  test("#1181 : l'identité de la table est contrôlée jusque dans le transport juste avant le POST", async () => {
    let afterGate = false;
    const shifted = createPluginStore({
      ...options,
      approvalGate: async (candidate) => {
        const permit = await service.gate(candidate);
        afterGate = true;
        return permit;
      },
    });
    const { request, continuation } = await proposeAdd(shifted);
    await service.decide(aliceId, request.id, "allow_once");
    fake.answerFirst((req) =>
      afterGate && req.path.endsWith("/tables")
        ? Response.json({
            tables: [
              {
                id: "Dossiers",
                fields: { tableRef: 91 },
                columns: PASSATION.columns.map((id, i) => ({
                  id,
                  fields: { type: "Text", colRef: i + 1, isFormula: false },
                })),
              },
            ],
          })
        : undefined,
    );
    const before = fake.requests.length;
    try {
      await expect(callIn(continuation, shifted)).rejects.toBeInstanceOf(
        PluginRefusedError,
      );
      expect(writesSince(before)).toEqual([]);
      expect((await reviewed(request.id)).result).toEqual({
        gristAdd: "blocked",
      });
    } finally {
      fake.answerFirst(null);
    }
  });

  test("un double accord suivi de deux reprises n'envoie qu'un seul PUT", async () => {
    const { id } = await approve();
    expect(
      (await settled(service.decide(aliceId, id, "allow_once"))).error,
    ).toBeInstanceOf(ApprovalRefusedError);
    const before = fake.requests.length;
    const saved = await resume(id);
    expect(saved?.content).toContain("Updated 1 record");
    expect(saved?.content).not.toContain("gristUpdate");
    await resume(id);
    expect((await reviewed(id)).result).toEqual({ gristUpdate: "confirmed" });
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
