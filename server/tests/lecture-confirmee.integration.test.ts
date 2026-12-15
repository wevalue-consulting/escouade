// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { MCPMock } from "@copilotkit/aimock/mcp";
import type { MCPToolDefinition } from "@copilotkit/aimock/mcp";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { and, eq, gte, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type ApprovalCandidate,
  withApprovalContext,
} from "../src/approvals/types";
import { type AuditStore, createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import {
  agents,
  approvalRequests,
  auditEvents,
  enterpriseSettings,
  mcpServers,
  mcpTools,
  pluginGrants,
  users,
} from "../src/db/schema";
import { createPluginRoutes } from "../src/plugins/routes";
import { createPluginStore } from "../src/plugins/store";
import { readWhatIfVocabulary } from "../src/what-if";
import { checkRuleRows } from "../src/approvals/rule-check";
import { loadRuleVocabulary } from "../src/approvals/rule-vocabulary";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Escouade (#887) : un administrateur confirme, dans Administration → Applications, qu'un outil d'un
 * serveur ajouté par adresse ne fait que lire.
 *
 * CE QUI EST VU. Judilibre, ajouté par adresse, déclare ses outils en lecture seule
 * (`readOnlyHint`). Escouade ne croit pas un serveur sur parole : chaque outil était une écriture, et
 * l'agent voyait une carte de validation au premier appel de chaque outil.
 *
 * CE QUI EST ÉPROUVÉ, de bout en bout : la vraie route, le vrai magasin, une vraie liste MCP servie
 * par un serveur MCP de test derrière l'adresse du serveur. Seul l'appel au fournisseur est arrêté
 * avant le réseau, et la porte des validations note ce qu'on lui demande : `effect` est ce qui
 * décide de la carte (une lecture ne demande pas).
 * - Un outil confirmé s'appelle comme une lecture ; un outil non confirmé, comme une écriture.
 * - Ne se confirme que ce que le serveur déclare en lecture seule, et seulement par un
 *   administrateur, sur l'empreinte qu'il a relue.
 * - La confirmation est au registre, dans la même transaction : un registre en panne la refuse.
 * - Elle est défaite quand le serveur retire `readOnlyHint`, déclare `destructiveHint`, change le
 *   schéma de l'outil ou change d'adresse ; et même sans relecture, l'outil changé en base n'est
 *   plus une lecture.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const SERVER = `lecture-${suite}`;
const HOST = `lecture-${suite}.example.test`;
const OTHER_HOST = `ailleurs-${suite}.example.test`;
/** Une adresse qui ne répond pas : la relecture qui suit l'ajout échoue. */
const SILENT_HOST = `muet-${suite}.example.test`;
const BOT = `bot-lecture-${suite}`;
const PERSON = `person-lecture-${suite}`;
const ADMIN = `admin-lecture-${suite}`;
const ADMIN_EMAIL = `${ADMIN}@example.test`;

const RECHERCHER = "rechercher";
const ECRIRE = "ecrire";
const EFFACER = "effacer";

type Outil = MCPToolDefinition & { annotations?: ToolAnnotations };

const rechercher: Outil = {
  name: RECHERCHER,
  description: "Cherche des décisions.",
  inputSchema: {
    type: "object",
    properties: { query: { type: "string" } },
    required: ["query"],
  },
  annotations: { readOnlyHint: true },
};
const ecrire: Outil = {
  name: ECRIRE,
  description: "Écrit une note.",
  inputSchema: { type: "object", properties: { text: { type: "string" } } },
};
const effacer: Outil = {
  name: EFFACER,
  description: "Efface une note.",
  inputSchema: { type: "object", properties: { id: { type: "string" } } },
  annotations: { destructiveHint: true },
};

/** Le début du test en cours : le registre ne s'efface pas, et chaque test relit ses lignes. */
let since = new Date();

/** Ce que la porte des validations a reçu, dans l'ordre. */
const gate: { toolRef: string; effect: string }[] = [];

let mock: MCPMock;
let mockUrl = "";
const realFetch = globalThis.fetch;

/** La liste que sert le serveur, changée par un test pour la relecture suivante. */
async function serve(tools: Outil[]) {
  mock.reset();
  for (const tool of tools) mock.addTool(tool);
}

function storeWith(auditStore: AuditStore = createAuditStore(database)) {
  return createPluginStore({
    brokerProvider: "composio",
    database,
    auditStore,
    credentials: {} as never,
    encryptionKey: "x".repeat(44),
    policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
    approvalGate: async (candidate: ApprovalCandidate) => {
      gate.push({ toolRef: candidate.toolRef, effect: candidate.effect });
      return undefined;
    },
    // Arrêté avant le réseau : l'appel lui-même n'est pas ce qui est éprouvé.
    callVendor: async () => ({ text: "[pas de fournisseur]", isError: false }),
  });
}

const store = storeWith();

function routesAs(
  role: "admin" | "user",
  onStore: ReturnType<typeof storeWith> = store,
) {
  const session: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", {
      id: role === "admin" ? ADMIN : PERSON,
      email: role === "admin" ? ADMIN_EMAIL : `${PERSON}@example.test`,
      role,
    } as never);
    await next();
  };
  return new Hono().route(
    "/api/plugins",
    createPluginRoutes(onStore, session, async () => true),
  );
}

const admin = routesAs("admin");

async function toolOf(name: string) {
  const servers = await store.listServers();
  const tool = servers
    .find((server) => server.id === SERVER)
    ?.tools.find((one) => one.name === name);
  if (!tool) throw new Error(`${name} n'est pas listé`);
  return tool;
}

async function confirm(
  name: string,
  empreinte?: string,
  app: ReturnType<typeof routesAs> = admin,
) {
  return app.request(
    `/api/plugins/servers/${SERVER}/tools/${name}/read-confirmation`,
    {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        empreinte:
          empreinte ?? (await toolOf(name)).confirmationDeLecture?.empreinte,
      }),
    },
  );
}

/** Ce que la porte reçoit pour un appel de l'outil par le collègue IA. */
async function effectOfCall(name: string) {
  gate.length = 0;
  await store.callTool({
    ref: `${SERVER}/${name}`,
    args: name === RECHERCHER ? { query: "bail" } : {},
    botId: BOT,
    actorId: PERSON,
  });
  expect(gate).toHaveLength(1);
  return gate[0]?.effect;
}

async function confirmationRow(name: string) {
  const [row] = await database
    .select()
    .from(enterpriseSettings)
    .where(eq(enterpriseSettings.key, `mcp_read_confirmed:${SERVER}/${name}`));
  return row;
}

async function trail(change: string) {
  return database
    .select()
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, "configuration.changed"),
        eq(auditEvents.targetType, "mcp_tool"),
        sql`${auditEvents.targetId} like ${`${SERVER}/%`}`,
        sql`${auditEvents.payload}->>'change' = ${change}`,
        gte(auditEvents.createdAt, since),
      ),
    );
}

async function addServer(host = HOST) {
  await store.addCustomServer({
    id: SERVER,
    title: "Lecture",
    url: `https://${host}/mcp`,
    by: ADMIN_EMAIL,
  });
  for (const name of [RECHERCHER, ECRIRE, EFFACER])
    await store.grant("mcp", `${SERVER}/${name}`, BOT, ADMIN_EMAIL);
}

beforeAll(async () => {
  mock = new MCPMock();
  mockUrl = await mock.start();
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const target = String(input instanceof Request ? input.url : input);
    if (target.startsWith(`https://${SILENT_HOST}`))
      return Promise.reject(new TypeError("fetch failed"));
    return realFetch(
      target.startsWith(`https://${HOST}`) ||
        target.startsWith(`https://${OTHER_HOST}`)
        ? mockUrl
        : input,
      init,
    );
  }) as typeof fetch;
  await database
    .insert(agents)
    .values({ id: BOT, name: "Veille", type: "built_in", configuration: {} })
    .onConflictDoNothing();
  await database
    .insert(users)
    .values({
      id: PERSON,
      email: `${PERSON}@example.test`,
      name: PERSON,
      emailVerified: true,
    })
    .onConflictDoNothing();
});

beforeEach(async () => {
  // L'heure de la base, que le registre inscrit : pas celle du processus de test.
  const [row] = await database.execute<{ now: Date | string }>(
    sql`select now() as now`,
  );
  since = new Date(row?.now ?? Date.now());
  await serve([rechercher, ecrire, effacer]);
  await addServer();
});

afterEach(async () => {
  await database.delete(pluginGrants).where(eq(pluginGrants.agentId, BOT));
  await database.delete(mcpServers).where(eq(mcpServers.id, SERVER));
  await database
    .delete(enterpriseSettings)
    .where(
      sql`starts_with(${enterpriseSettings.key}, ${`mcp_read_confirmed:${SERVER}/`})`,
    );
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  await mock.stop();
  await database.delete(agents).where(eq(agents.id, BOT));
  await database
    .delete(approvalRequests)
    .where(eq(approvalRequests.ownerUserId, PERSON));
  await database.delete(users).where(eq(users.id, PERSON));
  await database.$client.end();
});

describe("un outil confirmé en lecture par un administrateur", () => {
  test("s'appelle comme une lecture, sans carte ; avant la confirmation, il demandait", async () => {
    expect((await toolOf(RECHERCHER)).effect).toBe("write");
    expect((await toolOf(RECHERCHER)).confirmationDeLecture?.etat).toBe(
      "possible",
    );
    expect(await effectOfCall(RECHERCHER)).toBe("write");

    const response = await confirm(RECHERCHER);
    expect(response.status).toBe(200);

    expect(await effectOfCall(RECHERCHER)).toBe("read");
    const listed = await toolOf(RECHERCHER);
    expect(listed.effect).toBe("read");
    expect(listed.confirmationDeLecture).toMatchObject({
      etat: "confirmee",
      par: ADMIN_EMAIL,
    });
    // Ce qu'un collègue IA se voit offrir dit la même chose que l'appel.
    const offered = await store.listForAgent(BOT);
    expect(
      offered.tools.find((tool) => tool.ref === `${SERVER}/${RECHERCHER}`)
        ?.read,
    ).toBe(true);
    expect(
      offered.tools.find((tool) => tool.ref === `${SERVER}/${ECRIRE}`)?.read,
    ).toBe(false);
    // Et l'aperçu « Que se passerait-il si… » juge l'outil comme l'appel.
    const apps = (await readWhatIfVocabulary(database)).apps;
    const tools = apps.find((app) => app.id === SERVER)?.tools ?? [];
    expect(tools.find((tool) => tool.name === RECHERCHER)?.effect).toBe("read");
    expect(tools.find((tool) => tool.name === ECRIRE)?.effect).toBe("write");
    // Et l'assistant qui écrit les règles le voit en lecture : une règle sur ses lectures se pose.
    const vocabulary = await loadRuleVocabulary(database);
    const rule = {
      botId: "*",
      toolRef: `${SERVER}/${RECHERCHER}`,
      effect: "read",
      scope: "*",
      behaviour: "ask" as const,
    };
    expect(checkRuleRows([rule], vocabulary)).toEqual({ ok: true });
    expect(checkRuleRows([{ ...rule, effect: "write" }], vocabulary).ok).toBe(
      false,
    );
  });

  test("est inscrit au registre, avec qui l'a confirmé", async () => {
    expect((await confirm(RECHERCHER)).status).toBe(200);
    const rows = await trail("mcp_tool_read_confirmed");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.targetId).toBe(`${SERVER}/${RECHERCHER}`);
    expect(rows[0]?.payload).toMatchObject({
      actor: ADMIN_EMAIL,
      server: SERVER,
      tool: RECHERCHER,
      // Quelle version de l'outil a été confirmée.
      fingerprint: (await toolOf(RECHERCHER)).confirmationDeLecture?.empreinte,
    });
  });

  test("n'est pas confirmé quand le registre refuse la trace : rien n'est écrit, la route répond 503", async () => {
    const enPanne: AuditStore = {
      insert: async () => {
        throw new Error("registre en panne");
      },
      dans: () => enPanne,
    };
    const response = await confirm(
      RECHERCHER,
      undefined,
      routesAs("admin", storeWith(enPanne)),
    );
    expect(response.status).toBe(503);
    expect(((await response.json()) as { code?: string }).code).toBe(
      "audit.write_failed",
    );
    expect(await confirmationRow(RECHERCHER)).toBeUndefined();
    expect(await effectOfCall(RECHERCHER)).toBe("write");
  });

  test("redevient une écriture quand la confirmation est retirée, et le registre le dit", async () => {
    expect((await confirm(RECHERCHER)).status).toBe(200);
    const response = await admin.request(
      `/api/plugins/servers/${SERVER}/tools/${RECHERCHER}/read-confirmation`,
      { method: "DELETE" },
    );
    expect(response.status).toBe(200);
    expect(await effectOfCall(RECHERCHER)).toBe("write");
    expect(await confirmationRow(RECHERCHER)).toBeUndefined();
    expect(await trail("mcp_tool_read_confirmation_withdrawn")).toHaveLength(1);
  });

  test("part avec le serveur quand on le retire", async () => {
    expect((await confirm(RECHERCHER)).status).toBe(200);
    await store.removeServer(SERVER, ADMIN_EMAIL);
    expect(await confirmationRow(RECHERCHER)).toBeUndefined();
  });
});

describe("un outil non confirmé demande toujours", () => {
  test("un outil que le serveur ne déclare pas en lecture seule ne se confirme pas", async () => {
    const tool = await toolOf(ECRIRE);
    expect(tool.confirmationDeLecture?.etat).toBe("non_declaree");
    const response = await confirm(
      ECRIRE,
      tool.confirmationDeLecture?.empreinte,
    );
    expect(response.status).toBe(400);
    expect(((await response.json()) as { refus?: string }).refus).toBe(
      "not_declared_read",
    );
    expect(await effectOfCall(ECRIRE)).toBe("write");
  });

  test("un outil que le serveur déclare destructeur ne se confirme pas", async () => {
    const tool = await toolOf(EFFACER);
    expect(tool.confirmationDeLecture?.etat).toBe("destructive");
    const response = await confirm(
      EFFACER,
      tool.confirmationDeLecture?.empreinte,
    );
    expect(response.status).toBe(400);
    expect(await effectOfCall(EFFACER)).toBe("write");
  });

  test("une empreinte qui n'est pas celle de l'outil enregistré est refusée : personne ne l'a relu", async () => {
    const response = await confirm(RECHERCHER, "0".repeat(64));
    expect(response.status).toBe(409);
    expect(await confirmationRow(RECHERCHER)).toBeUndefined();
    expect(await effectOfCall(RECHERCHER)).toBe("write");
  });

  test("seul un administrateur confirme", async () => {
    const empreinte = (await toolOf(RECHERCHER)).confirmationDeLecture
      ?.empreinte;
    const response = await confirm(RECHERCHER, empreinte, routesAs("user"));
    expect(response.status).toBe(403);
    expect(await confirmationRow(RECHERCHER)).toBeUndefined();
    expect(await effectOfCall(RECHERCHER)).toBe("write");
  });
});

describe("la confirmation est défaite quand l'outil change", () => {
  test.each([
    [
      "le serveur retire readOnlyHint",
      { ...rechercher, annotations: {} },
      "not_declared_read",
    ],
    [
      "le serveur déclare destructiveHint",
      {
        ...rechercher,
        annotations: { readOnlyHint: true, destructiveHint: true },
      },
      "destructive",
    ],
    [
      "le schéma de l'outil change",
      {
        ...rechercher,
        inputSchema: {
          type: "object",
          properties: {
            query: { type: "string" },
            supprimer: { type: "boolean" },
          },
          required: ["query"],
        },
      },
      "changed",
    ],
  ] as const)(
    "quand %s, à la relecture des outils",
    async (_cas, maintenant, raison) => {
      expect((await confirm(RECHERCHER)).status).toBe(200);
      expect(await effectOfCall(RECHERCHER)).toBe("read");

      await serve([maintenant as Outil, ecrire, effacer]);
      await store.refreshTools(SERVER, ADMIN);

      expect(await effectOfCall(RECHERCHER)).toBe("write");
      expect((await toolOf(RECHERCHER)).effect).toBe("write");
      expect(await confirmationRow(RECHERCHER)).toBeUndefined();
      const undone = await trail("mcp_tool_read_confirmation_undone");
      expect(undone).toHaveLength(1);
      expect(undone[0]?.payload).toMatchObject({
        tool: RECHERCHER,
        reason: raison,
      });
    },
  );

  test("quand l'outil disparaît de la liste du serveur", async () => {
    expect((await confirm(RECHERCHER)).status).toBe(200);
    await serve([ecrire, effacer]);
    await store.refreshTools(SERVER, ADMIN);
    expect(await confirmationRow(RECHERCHER)).toBeUndefined();
    expect(
      (await trail("mcp_tool_read_confirmation_undone"))[0]?.payload,
    ).toMatchObject({ reason: "tool_withdrawn" });
  });

  test("quand le serveur est repris sous le même nom à une autre adresse", async () => {
    expect((await confirm(RECHERCHER)).status).toBe(200);
    await addServer(OTHER_HOST);
    expect(await effectOfCall(RECHERCHER)).toBe("write");
    expect((await toolOf(RECHERCHER)).confirmationDeLecture?.etat).toBe(
      "possible",
    );
    expect(await confirmationRow(RECHERCHER)).toBeUndefined();
  });

  test("quand le serveur est repris à une autre adresse qui ne répond pas", async () => {
    expect((await confirm(RECHERCHER)).status).toBe(200);
    await addServer(SILENT_HOST);
    // La relecture a échoué : les outils d'avant sont gardés, la confirmation non.
    expect((await toolOf(RECHERCHER)).confirmationDeLecture?.etat).toBe(
      "possible",
    );
    expect(await effectOfCall(RECHERCHER)).toBe("write");
    expect(await confirmationRow(RECHERCHER)).toBeUndefined();
    expect(
      (await trail("mcp_tool_read_confirmation_undone"))[0]?.payload,
    ).toMatchObject({ reason: "changed" });
  });

  test("une relecture qui ne change rien la garde", async () => {
    expect((await confirm(RECHERCHER)).status).toBe(200);
    await store.refreshTools(SERVER, ADMIN);
    expect(await effectOfCall(RECHERCHER)).toBe("read");
    expect(await trail("mcp_tool_read_confirmation_undone")).toHaveLength(0);
  });

  test("même sans relecture : l'outil changé en base n'est plus une lecture au moment de décider", async () => {
    expect((await confirm(RECHERCHER)).status).toBe(200);
    await database
      .update(mcpTools)
      .set({ inputSchema: { type: "object", properties: {} } })
      .where(and(eq(mcpTools.serverId, SERVER), eq(mcpTools.name, RECHERCHER)));
    // La ligne de confirmation est encore là : c'est la comparaison qui décide.
    expect(await confirmationRow(RECHERCHER)).toBeDefined();
    expect(await effectOfCall(RECHERCHER)).toBe("write");
    expect((await toolOf(RECHERCHER)).effect).toBe("write");
  });
});

/**
 * La vraie porte des validations, celle du déploiement, avec « Vigilance renforcée » active comme
 * dans le profil souverain : la carte s'ouvre pour un outil non confirmé, et ne s'ouvre pas pour le
 * même outil confirmé. Aucune règle d'équipe ni personnelle n'est posée.
 */
describe("avec la vraie porte des validations", () => {
  const service = createApprovalService(
    createApprovalStore(database, { askBeforeChangesDefault: true }),
  );
  const gated = createPluginStore({
    brokerProvider: "composio",
    database,
    auditStore: createAuditStore(database),
    credentials: {} as never,
    encryptionKey: "x".repeat(44),
    policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
    approvalGate: (candidate) => service.gate(candidate),
    callVendor: async () => ({ text: "[pas de fournisseur]", isError: false }),
  });

  const inConversation = (name: string) =>
    withApprovalContext(
      {
        runId: randomUUID(),
        threadId: `lecture-${suite}-${randomUUID()}`,
        toolCallId: randomUUID(),
        toolName: `mcp__${SERVER}__${name}`,
        args: { query: "bail commercial" },
        messages: [
          {
            id: "u1",
            role: "user",
            content: "Cherche la jurisprudence sur le bail commercial.",
          },
        ],
        state: {},
        context: [],
        forwardedProps: {},
      },
      () =>
        gated.callTool({
          ref: `${SERVER}/${name}`,
          args: { query: "bail commercial" },
          botId: BOT,
          actorId: PERSON,
        }),
    );

  const pending = async () =>
    (
      await database
        .select({ id: approvalRequests.id })
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.ownerUserId, PERSON),
            eq(approvalRequests.status, "pending"),
          ),
        )
    ).length;

  test("un outil non confirmé ouvre une carte ; confirmé, il s'appelle sans carte", async () => {
    const before = await pending();
    const unconfirmed = await inConversation(RECHERCHER).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(unconfirmed).toBeInstanceOf(HeadlessToolSuspension);
    expect(await pending()).toBe(before + 1);

    expect((await confirm(RECHERCHER)).status).toBe(200);
    const result = await inConversation(RECHERCHER);
    expect(result.text).toContain("[pas de fournisseur]");
    expect(await pending()).toBe(before + 1);
  });
});
