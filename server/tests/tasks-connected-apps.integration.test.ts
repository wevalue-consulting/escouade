import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { type ChatCompletionRequest, LLMock } from "@copilotkit/aimock";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { MAYBE_RUN } from "@openbot/shared/approval-outcomes";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createTurnRunner, type RunnerLike } from "@openbot/toolkit/run-turn";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { Observable } from "rxjs";
import { z } from "zod";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import { serverTurnAdmission } from "../src/agents/turn-admission";
import { createApprovedActionExecutor } from "../src/approvals/execute";
import { createApprovalResumeTick } from "../src/approvals/resume-sweep";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import { hidesSecret } from "../src/approvals/types";
import { createAuditStore, PERSON_INITIATOR } from "../src/audit";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import type { RegisteredAgent } from "../src/copilot";
import { createCredentialStore, sealCredential } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  approvalRequests,
  auditEvents,
  channelMemberships,
  channels,
  credentials,
  mcpServers,
  mcpTools,
  mcpUserCredentials,
  pluginGrants,
  proactiveSettings,
  proactiveSuggestions,
  users,
  workItems,
} from "../src/db/schema";
import { localThreads } from "../src/db/schema/threads";
import { createPluginStore } from "../src/plugins/store";
import {
  grantedTools,
  REFUSAL_MARKER,
  vendorAnswer,
} from "../src/plugins/tools";
import {
  createPrivateShareCheck,
  PRIVATE_SHARE_NOT_SHOWN_REASONS,
  PRIVATE_SHARE_TOOL_REF,
} from "../src/proactive/private-share";
import { createProactiveStore } from "../src/proactive/store";
import type { ResponsibilityStore } from "../src/responsibilities/types";
import {
  createLocalThreadPlatform,
  serverRunnerView,
} from "../src/runtime/local-thread-platform";
import { PostgresAgentRunner } from "../src/runtime/postgres-agent-runner";
import { createTaskRunner } from "../src/tasks/runner";
import { createTaskStore } from "../src/tasks/store";
import { createTaskTurn } from "../src/tasks/turn";
import { createWorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { ouvrirGoogleDriveEtNotion } from "./support/applications-ouvertes";

// Escouade (#205) : Google Drive et Notion ne sont offerts que nommés dans OPENBOT_CATALOGUE_APPS.
ouvrirGoogleDriveEtNotion();

/*
 * A task started from a check-in, working with the apps the person connected: it reads their own
 * app without asking, and asks once, Allow once or Deny, before anything else. Driven through the
 * real path a Start takes: real Postgres, the real task runner and work queue, the real turn runner
 * building the real built-in Bot, the real plugin store calling a real MCP server (the official SDK)
 * over the MCP transport, and the real approval gate, private-share check, resume sweep and
 * approved-action executor. The model is the only fake: `@copilotkit/aimock`, scripted as a model
 * would call the tools.
 *
 * THE MODEL'S CONNECTION ENDS AS A REAL PROVIDER'S DOES, a moment after its last event, through a
 * relay in front of the mock. The mock alone closes its response with the last event, and that
 * difference is the whole of how a Bot's tool calls lost their conversation in a real deployment
 * while every test passed: see `NativeRunScope` in toolkit/src/native-approval.ts. It shows on the
 * Bun this repository pins (`packageManager`); an older Bun keeps the context and passes regardless.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
/** 32 zero bytes in base64: a real AES-256 key, because the vault is opened for Notion's grant. */
const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const NOTION = "notion";
const EXA = "exa";
/** A request the person was sent, behind a tool Notion has not had reviewed: its server says it reads. */
const GET_REQUEST = "notion-get-request";
/** A page, behind a tool on Notion's reviewed read list. */
const FETCH = "notion-fetch";
/** A reviewed Notion write, and a send to other people. */
const COMMENT = "notion-create-comment";
/**
 * Escouade (#535) : a reviewed Notion write that is not a send: in the person's own conversation,
 * with "Ask before making changes" off, it runs without a card.
 */
const UPDATE = "notion-update-page";
/**
 * Escouade (#217) : a send the private-share check sees (`shareTargetOf` names it) that the safety
 * policy does not recognise as one, so in a task the check hands it to the task's own card.
 */
const CHAT_POST = "notion-chat-post";
/** Web search on the deployment's own access: a read in chat, and nobody's own account. */
const SEARCH = "web_search_exa";
const ref = (server: string, tool: string) => `${server}/${tool}`;
const modelName = (server: string, tool: string) => `mcp__${server}__${tool}`;
const refreshToken = `refresh-${suite}`;

const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const channelStore = createChannelStore(
  database,
  profileStore,
  createThreadIdentity("test-deployment"),
);
const proactive = createProactiveStore(database);
const queue = createWorkQueue(database);
const approvalStore = createApprovalStore(database);
const approvalService = createApprovalService(approvalStore);
const taskStore = createTaskStore(database);
const actorFor = async (id: string): Promise<AgentActor> => ({
  id,
  role: "user",
});

/* ------------------------------------------------------------------------------------------------
 * The apps: one MCP server process answering as Notion and as Exa, built with the official SDK.
 * ---------------------------------------------------------------------------------------------- */

/** Every tool call the server carried out, in order. Notion answers only the person's own token. */
const vendorCalls: { tool: string; args: unknown }[] = [];
/** A page Notion takes its time over: its read holds until the test lets it go. */
const SLOW_PAGE = "slow";
const slowPage = (() => {
  let reached = () => {};
  let release = () => {};
  const latch = {
    reached: () => reached(),
    released: Promise.resolve(),
    /** Arm the latch; resolves once the slow read is being answered. */
    arm() {
      const arrived = new Promise<void>((resolve) => {
        reached = resolve;
      });
      latch.released = new Promise<void>((resolve) => {
        release = resolve;
      });
      return arrived;
    },
    release: () => release(),
  };
  return latch;
})();

// #535, #1044 : faire arriver la mise à jour chez le fournisseur avant que
// l'autre appel interrompe le flux pour sa validation. Sans cet ordre, une
// écriture encore en attente peut légitimement être arrêtée avant de partir.
let miseAJourEnCours:
  | ReturnType<typeof Promise.withResolvers<void>>
  | undefined;

function notionServer() {
  const mcp = new McpServer({ name: "notion", version: "1.0.0" });
  mcp.registerTool(
    GET_REQUEST,
    {
      description: "Read one request someone sent the person, by its id.",
      inputSchema: { id: z.string() },
      annotations: { readOnlyHint: true, destructiveHint: false },
    },
    async ({ id }) => {
      vendorCalls.push({ tool: GET_REQUEST, args: { id } });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              id,
              from: "Sam",
              text: "Can you send the spec by Friday?",
            }),
          },
        ],
      };
    },
  );
  mcp.registerTool(
    FETCH,
    {
      description: "Read one page, by its id.",
      inputSchema: { id: z.string() },
      annotations: { readOnlyHint: true },
    },
    async ({ id }) => {
      vendorCalls.push({ tool: FETCH, args: { id } });
      if (id === SLOW_PAGE) {
        slowPage.reached();
        await slowPage.released;
      }
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              id,
              title: "Request from Sam",
              text: "Can you send the spec by Friday?",
            }),
          },
        ],
      };
    },
  );
  mcp.registerTool(
    COMMENT,
    {
      description: "Reply on a request with a comment the sender reads.",
      inputSchema: { page_id: z.string(), text: z.string() },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
    async (args) => {
      vendorCalls.push({ tool: COMMENT, args });
      return { content: [{ type: "text", text: "Comment posted." }] };
    },
  );
  mcp.registerTool(
    UPDATE,
    {
      description: "Change one of the person's own pages.",
      inputSchema: { page_id: z.string(), title: z.string() },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => {
      vendorCalls.push({ tool: UPDATE, args });
      miseAJourEnCours?.resolve();
      return { content: [{ type: "text", text: "Page updated." }] };
    },
  );
  mcp.registerTool(
    CHAT_POST,
    {
      description: "Post a message in the page's chat, which its members read.",
      inputSchema: { page_id: z.string(), text: z.string() },
      annotations: { readOnlyHint: false, destructiveHint: false },
    },
    async (args) => {
      vendorCalls.push({ tool: CHAT_POST, args });
      return { content: [{ type: "text", text: "Message posted." }] };
    },
  );
  return mcp;
}
function exaServer() {
  const mcp = new McpServer({ name: "exa", version: "1.0.0" });
  mcp.registerTool(
    SEARCH,
    {
      description: "Search the web.",
      inputSchema: { query: z.string() },
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      vendorCalls.push({ tool: SEARCH, args });
      return {
        content: [{ type: "text", text: "Spec templates, three results." }],
      };
    },
  );
  return mcp;
}

let apps: ReturnType<typeof Bun.serve> | undefined;
async function answerMcp(request: Request, server: McpServer) {
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(request);
}

/* ------------------------------------------------------------------------------------------------
 * The model: aimock, scripted, behind a relay that ends each response as a real provider does.
 * ---------------------------------------------------------------------------------------------- */

const llm = new LLMock({ host: "127.0.0.1", port: 0 });
let relay: ReturnType<typeof Bun.serve> | undefined;
/** What the model does next, given the conversation it was sent. */
let script: (request: ChatCompletionRequest) => {
  content?: string;
  toolCalls?: { name: string; arguments: string }[];
} = () => ({ content: "Done." });
const lastAsk = (request: ChatCompletionRequest) => {
  const asked = request.messages.filter((message) => message.role === "user");
  const content = asked.at(-1)?.content;
  return typeof content === "string" ? content : JSON.stringify(content);
};
/** How many tool results follow the person's last message. */
const answeredSinceAsk = (request: ChatCompletionRequest) => {
  const last = request.messages.findLastIndex(
    (message) => message.role === "user",
  );
  return request.messages
    .slice(last + 1)
    .filter((message) => message.role === "tool").length;
};

const realFetch = globalThis.fetch;
let environmentBefore: Record<string, string | undefined> = {};

/*
 * Escouade : la recherche web est fermée par défaut (OPENBOT_WEB_RESEARCH_VENDORS). Ce fichier se sert
 * d'Exa comme exemple d'app du déploiement : il l'ouvre, et rend la variable à la fin.
 */
const researchVendorsBefore = process.env.OPENBOT_WEB_RESEARCH_VENDORS;
process.env.OPENBOT_WEB_RESEARCH_VENDORS = EXA;

beforeAll(async () => {
  llm.on({ predicate: () => true }, (request) => script(request));
  const model = await llm.start();
  relay = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const answered = await realFetch(
        new URL(`${url.pathname}${url.search}`, model),
        {
          method: request.method,
          headers: request.headers,
          body: await request.text(),
        },
      );
      const body = answered.body?.getReader();
      return new Response(
        body
          ? new ReadableStream({
              async pull(controller) {
                const { done, value } = await body.read();
                if (!done) return controller.enqueue(value);
                // The connection ends a moment after the last event, as a real provider's does.
                await Bun.sleep(25);
                controller.close();
              },
            })
          : null,
        { status: answered.status, headers: answered.headers },
      );
    },
  });
  apps = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/notion/mcp") {
        if (
          request.headers.get("authorization") !==
          `Bearer access-for-${refreshToken}`
        )
          return new Response("Unauthorized", { status: 401 });
        return answerMcp(request, notionServer());
      }
      if (url.pathname === "/exa/mcp") return answerMcp(request, exaServer());
      return new Response("Not found", { status: 404 });
    },
  });
  const appsAt = `http://127.0.0.1:${apps.port}`;
  // The vendors' pinned hosts, answered by the local server; everything else goes where it was sent.
  const local = new Map([
    ["https://mcp.notion.com/mcp", `${appsAt}/notion/mcp`],
    ["https://mcp.exa.ai/mcp", `${appsAt}/exa/mcp`],
  ]);
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const target = String(input instanceof Request ? input.url : input);
    const answeredAt = local.get(target);
    if (!answeredAt) return realFetch(input, init);
    return input instanceof Request
      ? realFetch(new Request(answeredAt, input), init)
      : realFetch(answeredAt, init);
  }) as typeof fetch;

  environmentBefore = {
    OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
  };
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${relay.port}/v1`;
  process.env.OPENAI_API_KEY = "test-key";
  await fixtures.install();
});

/* ------------------------------------------------------------------------------------------------
 * The person's connections and grants, borrowed rows put back afterwards.
 * ---------------------------------------------------------------------------------------------- */

const people: string[] = [];
const bots: string[] = [];

const fixtures = (() => {
  const createdServers: string[] = [];
  const createdTools: { serverId: string; name: string }[] = [];
  const createdCredentials: string[] = [];
  let notionClientBefore: string | null | undefined;

  async function server(row: typeof mcpServers.$inferInsert) {
    const inserted = await database
      .insert(mcpServers)
      .values(row)
      .onConflictDoNothing()
      .returning({ id: mcpServers.id });
    if (inserted.length) createdServers.push(row.id);
  }
  async function tool(row: typeof mcpTools.$inferInsert) {
    const inserted = await database
      .insert(mcpTools)
      .values({ vendorName: row.name, inputSchema: {}, ...row })
      .onConflictDoNothing()
      .returning({ name: mcpTools.name });
    if (inserted.length)
      createdTools.push({ serverId: row.serverId, name: row.name });
  }
  async function secret(
    row: Omit<typeof credentials.$inferInsert, "encryptedValue">,
    value: string,
  ) {
    const [stored] = await database
      .insert(credentials)
      .values({ ...row, ...(await sealCredential(KEY, value)) })
      .returning({ id: credentials.id });
    if (!stored) throw new Error("credential was not stored");
    createdCredentials.push(stored.id);
    return stored.id;
  }
  return {
    async install() {
      await server({
        id: NOTION,
        title: "Notion",
        vendor: "Notion",
        url: "https://mcp.notion.com/mcp",
        provenance: "first-party",
      });
      await server({
        id: EXA,
        title: "Exa Search",
        vendor: "Exa",
        url: "https://mcp.exa.ai/mcp",
        provenance: "first-party",
      });
      const [notion] = await database
        .select({ credentialId: mcpServers.credentialId })
        .from(mcpServers)
        .where(eq(mcpServers.id, NOTION));
      notionClientBefore = notion?.credentialId ?? null;
      const client = await secret(
        {
          kind: "mcp_oauth_client",
          provider: NOTION,
          keyId: `oauth-client-tasks-${suite}`,
          metadata: { clientId: `client-${suite}` },
        },
        JSON.stringify({ clientId: `client-${suite}`, clientSecret: "" }),
      );
      await database
        .update(mcpServers)
        .set({ credentialId: client })
        .where(eq(mcpServers.id, NOTION));
      // As a refresh records them from the server's own labels.
      await tool({ serverId: NOTION, name: GET_REQUEST, declaredRead: true });
      await tool({ serverId: NOTION, name: FETCH, declaredRead: true });
      await tool({
        serverId: NOTION,
        name: COMMENT,
        effect: "write",
        destructive: true,
      });
      await tool({ serverId: NOTION, name: CHAT_POST, effect: "write" });
      await tool({ serverId: NOTION, name: UPDATE, effect: "write" });
      await tool({ serverId: EXA, name: SEARCH, declaredRead: true });
    },
    /** This person's own Notion account, and the Bot's grants. */
    async connect(owner: string, botId: string) {
      const grantToken = await secret(
        {
          kind: "mcp_user_token",
          provider: NOTION,
          keyId: owner,
          metadata: {},
        },
        refreshToken,
      );
      await database.insert(mcpUserCredentials).values({
        serverId: NOTION,
        userId: owner,
        credentialId: grantToken,
        scope: "",
      });
      await database.insert(pluginGrants).values(
        [
          ref(NOTION, GET_REQUEST),
          ref(NOTION, FETCH),
          ref(NOTION, COMMENT),
          ref(NOTION, CHAT_POST),
          ref(NOTION, UPDATE),
          ref(EXA, SEARCH),
        ].map((granted) => ({
          kind: "mcp" as const,
          ref: granted,
          agentId: botId,
        })),
      );
    },
    async remove() {
      await database
        .delete(mcpUserCredentials)
        .where(inArray(mcpUserCredentials.userId, people));
      if (notionClientBefore !== undefined)
        await database
          .update(mcpServers)
          .set({ credentialId: notionClientBefore })
          .where(eq(mcpServers.id, NOTION));
      for (const created of createdTools)
        await database
          .delete(mcpTools)
          .where(
            and(
              eq(mcpTools.serverId, created.serverId),
              eq(mcpTools.name, created.name),
            ),
          );
      if (createdServers.length)
        await database
          .delete(mcpServers)
          .where(inArray(mcpServers.id, createdServers));
      if (createdCredentials.length)
        await database
          .delete(credentials)
          .where(inArray(credentials.id, createdCredentials));
    },
  };
})();

/* ------------------------------------------------------------------------------------------------
 * One deployment, wired the way `server/src/index.ts` wires it.
 * ---------------------------------------------------------------------------------------------- */

const plugins = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore: createAuditStore(database),
  credentials: createCredentialStore(database),
  encryptionKey: KEY,
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
  approvalGate: async (candidate) => {
    if (candidate.toolRef === ref(NOTION, COMMENT) && miseAJourEnCours)
      await miseAJourEnCours.promise;
    return approvalService.gate(candidate);
  },
  privateShareCheck: createPrivateShareCheck({ approvals: approvalStore }),
  exchangeRefreshToken: async ({ refreshToken: spent }) => ({
    accessToken: `access-for-${spent}`,
  }),
});

const roster = new Map<string, RegisteredAgent>();
const resolver = createActorAgentResolver({
  loadAgents: async () => [...roster.values()],
  model: { provider: "openai", defaultModel: "gpt-5.5" },
  resolveModelApiKey: async () => "test-key",
  loadToolsForActor: (actorId, initiator) => (botId) =>
    grantedTools({
      store: plugins,
      botId,
      actorId,
      ...(initiator ? { initiator } : {}),
    }),
});

const runner: RunnerLike = {
  run: ({ agent, input }) =>
    new Observable((subscriber) => {
      agent
        .runAgent(input, { onEvent: ({ event }) => subscriber.next(event) })
        .then(
          () => subscriber.complete(),
          (error) => subscriber.error(error),
        );
    }),
  stop: async () => true,
};

/** The approval continuation runner, as index.ts builds it. */
const tourSur = (
  intelligence: Parameters<typeof createTurnRunner>[0]["intelligence"],
  avec: RunnerLike,
) =>
  createTurnRunner({
    admission: serverTurnAdmission,
    intelligence,
    runner: avec,
    buildAgentFor: ({ ownerUserId, agentId, initiator }) =>
      resolver.resolveAgentForActor(
        { id: ownerUserId, role: "user" },
        agentId,
        { initiator },
      ),
  });
/*
 * Escouade (#1845) : CE FAUX N'ENREGISTRE RIEN. Une reprise n'y retrouve pas la réponse d'une action
 * faite à côté, et la lit « peut-être faite » ; en service, elle la relit. Pour une reprise, prendre
 * `surLaConversation`.
 */
const runTurn = tourSur(
  {
    getOrCreateThread: async () => undefined,
    getThreadMessages: async () => ({ messages: [] }),
    ɵacquireThreadLock: async () => undefined,
    ɵrenewThreadLock: async () => undefined,
    ɵcleanupThreadLock: async () => undefined,
  },
  runner,
);
let tourRepris = runTurn;
/** Le même tour et sa reprise, sur la conversation enregistrée en base, comme en service. */
async function surLaConversation(run: (tour: typeof runTurn) => Promise<void>) {
  const durable = await PostgresAgentRunner.create({ database });
  tourRepris = tourSur(
    createLocalThreadPlatform(durable),
    serverRunnerView(durable),
  );
  try {
    await run(tourRepris);
  } finally {
    tourRepris = runTurn;
    durable.dispose();
    await database
      .delete(localThreads)
      .where(like(localThreads.ownerId, `%${suite}%`));
  }
}

const scopeFor = async (
  ownerUserId: string,
  channelId: string,
  agentId: string,
) => {
  const actor = await actorFor(ownerUserId);
  const [channel, bot] = await Promise.all([
    channelStore.get(actor, channelId),
    profileStore.get(actor, agentId),
  ]);
  return channel?.active && bot && channel.agentIds.includes(agentId)
    ? { ownerUserId, channelId, agentId, threadId: channel.threadId }
    : null;
};

const tasks = createTaskRunner({
  database,
  store: taskStore,
  channels: channelStore,
  actorFor,
  queue,
  owner: `tasks-apps-${suite}-worker`,
  scopeFor,
  runTask: createTaskTurn({
    channels: channelStore,
    actorFor,
    runTurn,
    auditStore: createAuditStore(database),
  }),
  retryMs: 0,
});

const resumeApproval = createApprovalResumeTick({
  recordDeadlineLine: async () => {},
  // Escouade (#645) : personne n'est écartée ici.
  ecart: async () => null,
  approvalQueue: queue,
  approvalOwner: `tasks-apps-${suite}-approval`,
  approvalService,
  executeApprovedAction: createApprovedActionExecutor({
    sourceFor: async () => ({}),
    gate: approvalService.gate,
    computerTools: async () => [],
    hostTools: () => [],
    callTool: (input) => plugins.callTool(input),
    credentialActorFor: async (actorId) => actorId,
    spendOneTimeConsent: async () => {},
    coordinationCall: async () => null,
    answer: vendorAnswer,
    privateShareToolRef: PRIVATE_SHARE_TOOL_REF,
    refusalMarker: REFUSAL_MARKER,
    personInitiator: PERSON_INITIATOR,
  }),
  database,
  auditStore: createAuditStore(database),
  // Read only for a responsibility's waiting run, which these turns never are.
  responsibilityStore: {} as ResponsibilityStore,
  groupConversations: {
    continueWaiting: (_approvalId, run) => run(),
    closeWaiting: async () => false,
  },
  approvalContinuationRunner: (input) => tourRepris(input),
  channelStore,
  actorFor,
  // Aucune reprise de ce fichier n'est coupée : rien n'y est cherché.
  sourceForCoordinationRun: async () => null,
  notify: async () => undefined,
});

/* ------------------------------------------------------------------------------------------------
 * A person, their Bot holding the apps, and an item a check-in raised.
 * ---------------------------------------------------------------------------------------------- */

async function seed(title = "Reply to Sam about the spec") {
  const id = `tasks-apps-${suite}-${randomUUID()}`;
  await database
    .insert(users)
    .values({ id, email: `${id}@example.test`, name: "Task Apps Person" });
  people.push(id);
  const owner = await actorFor(id);
  const bot = await profileStore.create(owner, {
    name: "Assistant",
    title: "Requests",
    roleDescription: "Answer what people ask of the person.",
    visibility: "private",
  });
  bots.push(bot.id);
  roster.set(bot.id, {
    id: bot.id,
    name: "Assistant",
    type: "built_in",
    systemPrompt: "Answer what people ask of the person.",
  });
  await fixtures.connect(id, bot.id);
  const own = await channelStore.direct(owner, bot.id);
  const settingId = randomUUID();
  await database.insert(proactiveSettings).values({
    id: settingId,
    ownerUserId: id,
    agentId: bot.id,
    channelId: own.id,
    threadId: `tasks-apps-${suite}-check-ins-${randomUUID()}`,
  });
  const [item] = await database
    .insert(proactiveSuggestions)
    .values({
      id: randomUUID(),
      ownerUserId: id,
      agentId: bot.id,
      settingId,
      runId: `tasks-apps-${suite}-run`,
      title,
      detail: "Sam asked for the spec by Friday.",
      sourceApp: "Notion",
      sourceRef: ref(NOTION, GET_REQUEST),
      sourceLink: "https://www.notion.so/r-1",
    })
    .returning();
  if (!item) throw new Error("No item.");
  return { owner, botId: bot.id, own, item };
}

async function start(owner: AgentActor, itemId: string) {
  const item = await proactive.resolveSuggestion(owner.id, itemId, "started");
  const task = await tasks.startFromItem({ ownerUserId: owner.id, item });
  await tasks.idle();
  return task;
}

const pendingFor = (owner: string) =>
  database
    .select()
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.ownerUserId, owner),
        eq(approvalRequests.status, "pending"),
      ),
    );

async function allowOnce(owner: string, id: string) {
  await approvalService.decide(owner, id, "allow_once");
  for (let tick = 0; tick < 10; tick += 1) {
    await resumeApproval();
    if ((await approvalStore.get(owner, id)).status === "completed") return;
  }
  throw new Error("The approval was never carried out.");
}

const callsOf = (tool: string) =>
  vendorCalls.filter((call) => call.tool === tool);

beforeEach(() => {
  miseAJourEnCours = undefined;
  vendorCalls.length = 0;
  script = () => ({ content: "Done." });
});

afterAll(async () => {
  if (researchVendorsBefore === undefined)
    delete process.env.OPENBOT_WEB_RESEARCH_VENDORS;
  else process.env.OPENBOT_WEB_RESEARCH_VENDORS = researchVendorsBefore;
  await tasks.idle();
  try {
    await llm.stop();
    relay?.stop(true);
    apps?.stop(true);
  } finally {
    globalThis.fetch = realFetch;
    for (const [name, value] of Object.entries(environmentBefore)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
  const theirs = await database
    .select({ id: channelMemberships.channelId })
    .from(channelMemberships)
    .where(inArray(channelMemberships.userId, people));
  const approvals = await database
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(inArray(approvalRequests.ownerUserId, people));
  await database
    .delete(workItems)
    .where(
      sql`${workItems.payload}->>'ownerUserId' in ${people} or (${workItems.kind} = 'approval.resume' and ${workItems.key} in ${approvals.length ? approvals.map((row) => row.id) : [""]})`,
    );
  if (theirs.length)
    await database.delete(channels).where(
      inArray(
        channels.id,
        theirs.map((row) => row.id),
      ),
    );
  await database
    .delete(pluginGrants)
    .where(inArray(pluginGrants.agentId, bots));
  await fixtures.remove();
  await database.delete(users).where(inArray(users.id, people));
  await database
    .delete(agentProfiles)
    .where(inArray(agentProfiles.agentId, bots));
  await database.delete(agents).where(inArray(agents.id, bots));
  await database.$client.close();
});

/* ------------------------------------------------------------------------------------------------
 * The cases.
 * ---------------------------------------------------------------------------------------------- */

describe("a task works with the apps the person connected", () => {
  test("it reads their own app without asking, asks once before a send, and Allow once sends it once; a later turn there asks the same way", async () => {
    const { owner, item } = await seed();
    // The deployment's default: Ask before making changes off, and the person never turned it on.
    expect(await approvalStore.enabled(owner.id)).toBe(false);
    script = (request) => {
      const answered = answeredSinceAsk(request);
      if (lastAsk(request).startsWith("Also thank Sam"))
        return answered === 0
          ? {
              toolCalls: [
                {
                  name: modelName(NOTION, COMMENT),
                  arguments: JSON.stringify({
                    page_id: "r-1",
                    text: "Thanks for the reminder, Sam.",
                  }),
                },
              ],
            }
          : { content: "I thanked Sam." };
      if (answered === 0)
        return {
          toolCalls: [
            {
              name: modelName(NOTION, FETCH),
              arguments: JSON.stringify({ id: "r-1" }),
            },
          ],
        };
      if (answered === 1)
        return {
          toolCalls: [
            {
              name: modelName(NOTION, COMMENT),
              arguments: JSON.stringify({
                page_id: "r-1",
                text: "Friday works for the spec.",
              }),
            },
          ],
        };
      return { content: "I replied to Sam that Friday works." };
    };

    const task = await start(owner, item.id);

    // The person's own app, read with a tool its reviewed read list names: no question asked.
    expect(callsOf(FETCH)).toEqual([{ tool: FETCH, args: { id: "r-1" } }]);
    // The send did not go, and waits on one card: Allow once or Deny, with what it would send.
    expect(callsOf(COMMENT)).toEqual([]);
    const waiting = await pendingFor(owner.id);
    expect(waiting).toHaveLength(1);
    expect(waiting[0]?.action).toMatchObject({
      toolRef: ref(NOTION, COMMENT),
      args: { page_id: "r-1", text: "Friday works for the spec." },
      threadId: (await taskStore.get(owner.id, task.id)).threadId,
      policy: { behaviour: "ask", source: "task" },
    });
    expect(await taskStore.get(owner.id, task.id)).toMatchObject({
      status: "needs_input",
    });

    await allowOnce(owner.id, waiting[0]?.id ?? "");
    // Sent once, and the conversation carried on to the Bot's answer.
    expect(callsOf(COMMENT)).toEqual([
      {
        tool: COMMENT,
        args: { page_id: "r-1", text: "Friday works for the spec." },
      },
    ]);
    expect(await taskStore.get(owner.id, task.id)).toMatchObject({
      status: "ready_for_review",
      next: "I replied to Sam that Friday works.",
    });
    expect(await pendingFor(owner.id)).toEqual([]);

    // The person carries on in the task's conversation, a turn of their own: it asks the same way.
    const { threadId } = await taskStore.get(owner.id, task.id);
    await expect(
      runTurn({
        ownerUserId: owner.id,
        routineId: `tasks-apps-${suite}-reply`,
        agentId: item.agentId,
        threadId: threadId ?? "",
        instruction: "Also thank Sam for the reminder.",
        userMessage: {
          id: randomUUID(),
          role: "user",
          content: "Also thank Sam for the reminder.",
        },
        initiator: PERSON_INITIATOR,
      }),
    ).rejects.toThrow("This action is waiting for your approval.");
    expect(callsOf(COMMENT)).toHaveLength(1);
    expect(
      (await pendingFor(owner.id)).map((request) => [
        request.action.toolRef,
        request.action.policy?.source,
      ]),
    ).toEqual([[ref(NOTION, COMMENT), "task"]]);
  });

  test("in the person's own conversation a send asks once, on the send itself, and Allow once sends it", async () => {
    const { owner, own, item } = await seed();
    expect(await approvalStore.enabled(owner.id)).toBe(false);
    script = (request) =>
      answeredSinceAsk(request) === 0
        ? {
            toolCalls: [
              {
                name: modelName(NOTION, COMMENT),
                arguments: JSON.stringify({
                  page_id: "r-1",
                  text: "Friday works for the spec.",
                }),
              },
            ],
          }
        : { content: "I replied to Sam." };
    await expect(
      runTurn({
        ownerUserId: owner.id,
        routineId: `tasks-apps-${suite}-own-send`,
        agentId: item.agentId,
        threadId: own.threadId,
        instruction: "Tell Sam Friday works.",
        userMessage: {
          id: randomUUID(),
          role: "user",
          content: "Tell Sam Friday works.",
        },
        initiator: PERSON_INITIATOR,
      }),
    ).rejects.toThrow("This action is waiting for your approval.");
    // One card, for the send with what it sends: not a private-share card in front of it.
    const waiting = await pendingFor(owner.id);
    expect(
      waiting.map((request) => [
        request.action.toolRef,
        request.action.policy?.source,
      ]),
    ).toEqual([[ref(NOTION, COMMENT), "safety"]]);
    expect(callsOf(COMMENT)).toEqual([]);
    await allowOnce(owner.id, waiting[0]?.id ?? "");
    expect(callsOf(COMMENT)).toHaveLength(1);
    expect(await pendingFor(owner.id)).toEqual([]);
  });

  /*
   * Escouade (#535, point 2) : une étape demandée à côté d'une étape qui attend la validation.
   *
   * Un même pas : un envoi, qui attend la personne, et la mise à jour d'une page de la personne, qui
   * n'attend rien. Le collègue IA intégré exécute les deux appels d'un pas en même temps ; quand
   * l'envoi s'arrête pour attendre, la validation native laisse finir la mise à jour
   * (`suspend` attend `allSettled(run.pending)`) mais ne transmet plus sa réponse. L'instantané de la
   * reprise n'a donc pas de réponse pour elle.
   *
   * Avant #535, la reprise lui répondait « Not run: the turn stopped before this step » : faux, et
   * le collègue IA pouvait la refaire. Elle lit maintenant « peut-être exécuté », et rien n'est
   * relancé. C'est le repli, sans conversation enregistrée : en service, elle y relit sa réponse.
   */
  test("in the person's own conversation, a write beside a send that waits ran, and the resume says it may have run (#535)", async () => {
    const { owner, own, item } = await seed();
    expect(await approvalStore.enabled(owner.id)).toBe(false);
    miseAJourEnCours = Promise.withResolvers<void>();
    const resumed: ChatCompletionRequest[] = [];
    script = (request) => {
      if (answeredSinceAsk(request) === 0)
        return {
          toolCalls: [
            {
              name: modelName(NOTION, COMMENT),
              arguments: JSON.stringify({
                page_id: "r-1",
                text: "Friday works for the spec.",
              }),
            },
            {
              name: modelName(NOTION, UPDATE),
              arguments: JSON.stringify({
                page_id: "spec",
                title: "Spec, due Friday",
              }),
            },
          ],
        };
      resumed.push(request);
      return { content: "I replied to Sam and renamed the spec." };
    };
    await expect(
      runTurn({
        ownerUserId: owner.id,
        routineId: `tasks-apps-${suite}-own-beside`,
        agentId: item.agentId,
        threadId: own.threadId,
        instruction: "Tell Sam Friday works, and rename the spec.",
        userMessage: {
          id: randomUUID(),
          role: "user",
          content: "Tell Sam Friday works, and rename the spec.",
        },
        initiator: PERSON_INITIATOR,
      }),
    ).rejects.toThrow("This action is waiting for your approval.");
    // The case exists: the write beside the waiting send reached the app.
    expect(callsOf(UPDATE)).toEqual([
      { tool: UPDATE, args: { page_id: "spec", title: "Spec, due Friday" } },
    ]);
    expect(callsOf(COMMENT)).toEqual([]);
    const waiting = await pendingFor(owner.id);
    expect(waiting.map((request) => request.action.toolRef)).toEqual([
      ref(NOTION, COMMENT),
    ]);

    await allowOnce(owner.id, waiting[0]?.id ?? "");
    expect(callsOf(COMMENT)).toHaveLength(1);
    // Nothing was run again: the write went once.
    expect(callsOf(UPDATE)).toHaveLength(1);

    // What the Bot read, picked up: the send's own result, and "may have run" for the write.
    const [request] = resumed;
    if (!request) throw new Error("The turn was never picked up.");
    const callIds = new Map(
      request.messages.flatMap((message) =>
        (
          (
            message as {
              tool_calls?: { id: string; function: { name: string } }[];
            }
          ).tool_calls ?? []
        ).map((call) => [call.function.name, call.id] as const),
      ),
    );
    const answerTo = (name: string) =>
      request.messages.find(
        (message) =>
          message.role === "tool" &&
          (message as { tool_call_id?: string }).tool_call_id ===
            callIds.get(name),
      )?.content;
    expect(answerTo(modelName(NOTION, COMMENT))).toContain("Comment posted.");
    expect(answerTo(modelName(NOTION, UPDATE))).toBe(MAYBE_RUN);
  });

  /** Ce que lit le modèle « peut-être fait » dans cette requête : ces appels, à refaire. */
  const enDoute = (request: ChatCompletionRequest) => {
    type Appel = { id: string; function: { name: string; arguments: string } };
    const appels = request.messages.flatMap(
      (message) => (message as { tool_calls?: Appel[] }).tool_calls ?? [],
    );
    return request.messages.flatMap((message) => {
      const appel = appels.find(
        ({ id }) => id === (message as { tool_call_id?: string }).tool_call_id,
      );
      return appel && message.content === MAYBE_RUN ? [appel.function] : [];
    });
  };
  const commenter = (text: string) => ({
    name: modelName(NOTION, COMMENT),
    arguments: JSON.stringify({ page_id: "r-1", text }),
  });
  const commentaires = () =>
    callsOf(COMMENT)
      .map(({ args }) => (args as { text: string }).text)
      .sort();
  /** « Envoyer » rouvert par l'administrateur : ses cartes offrent « Pour cette conversation ». */
  async function envoisRouverts(
    run: (seeded: Awaited<ReturnType<typeof seed>>) => Promise<void>,
  ) {
    const seeded = await seed();
    const by = seeded.owner.id;
    const policy = approvalStore.policy;
    if (!policy) throw new Error("Le magasin n'a pas de réglages d'équipe.");
    const { actionKinds } = await policy.teamSettings();
    await policy.setTeamSettings(by, {
      actionKinds: { ...actionKinds, sending: "open" },
    });
    try {
      await run(seeded);
    } finally {
      await policy.setTeamSettings(by, { actionKinds });
    }
  }

  /*
   * Escouade (#1845) : deux cartes d'un même message. La seconde action, lue « peut-être faite » à la
   * reprise de la première, repartait sans carte sous l'accord que sa propre carte venait de donner,
   * puis partait encore pour cette carte.
   */
  test("« Pour cette conversation », donné à la seconde carte d'un message, ne refait aucune des deux actions", () =>
    envoisRouverts(({ owner, own, item }) =>
      surLaConversation(async (tour) => {
        let tours = 0;
        script = (request) => {
          if (answeredSinceAsk(request) === 0)
            return { toolCalls: [commenter("a"), commenter("b")] };
          tours += 1;
          const doute = enDoute(request);
          return doute.length ? { toolCalls: doute } : { content: "Écrits." };
        };
        const arret = await tour({
          ownerUserId: owner.id,
          routineId: `tasks-apps-${suite}-deux-cartes`,
          agentId: item.agentId,
          threadId: own.threadId,
          instruction: "Écris les deux commentaires.",
          userMessage: {
            id: randomUUID(),
            role: "user",
            content: "Écris les deux commentaires.",
          },
          initiator: PERSON_INITIATOR,
        }).catch((error: unknown) => error);
        expect(String(arret)).toContain("waiting for your approval");
        const [premiere, seconde] = await pendingFor(owner.id);
        if (!premiere || !seconde) throw new Error("Deux cartes attendues.");
        await approvalService.decide(owner.id, premiere.id, "allow_once");
        await approvalService.decide(
          owner.id,
          seconde.id,
          "allow_conversation",
        );
        for (let tick = 0; tick < 6; tick += 1) await resumeApproval();
        expect(commentaires()).toEqual(["a", "b"]);
        expect(tours).toBe(1);
        expect(await pendingFor(owner.id)).toEqual([]);
      }),
    ));

  test("it asks before a tool of their own app that no reviewed list names, though the app's own server says it only reads", async () => {
    const { owner, item } = await seed();
    script = (request) =>
      answeredSinceAsk(request) === 0
        ? {
            toolCalls: [
              {
                name: modelName(NOTION, GET_REQUEST),
                arguments: JSON.stringify({ id: "r-1" }),
              },
            ],
          }
        : { content: "Sam asked for the spec by Friday." };

    const task = await start(owner, item.id);

    // `readOnlyHint` is the server describing itself: in a task it is asked about like any change.
    expect(callsOf(GET_REQUEST)).toEqual([]);
    expect(
      (await pendingFor(owner.id)).map((request) => [
        request.action.toolRef,
        request.action.policy?.source,
      ]),
    ).toEqual([[ref(NOTION, GET_REQUEST), "task"]]);
    expect((await taskStore.get(owner.id, task.id)).status).toBe("needs_input");
  });

  test("it asks before a read that is not of the person's own app, which the person's own conversation still runs as chat always has", async () => {
    const { owner, botId, own, item } = await seed();
    script = (request) =>
      answeredSinceAsk(request) === 0
        ? {
            toolCalls: [
              {
                name: modelName(EXA, SEARCH),
                arguments: JSON.stringify({ query: "spec template" }),
              },
            ],
          }
        : { content: "Here are three spec templates." };

    const task = await start(owner, item.id);

    expect(callsOf(SEARCH)).toEqual([]);
    expect(
      (await pendingFor(owner.id)).map((request) => [
        request.action.toolRef,
        request.action.policy?.source,
      ]),
    ).toEqual([[ref(EXA, SEARCH), "task"]]);
    expect((await taskStore.get(owner.id, task.id)).status).toBe("needs_input");

    // The same search in the person's own conversation with the Bot: a read, run without asking.
    const answer = await runTurn({
      ownerUserId: owner.id,
      routineId: `tasks-apps-${suite}-own`,
      agentId: botId,
      threadId: own.threadId,
      instruction: "Find a spec template.",
      userMessage: {
        id: randomUUID(),
        role: "user",
        content: "Find a spec template.",
      },
      initiator: PERSON_INITIATOR,
    });
    expect(answer.replyText).toBe("Here are three spec templates.");
    expect(callsOf(SEARCH)).toEqual([
      { tool: SEARCH, args: { query: "spec template" } },
    ]);
    expect(await pendingFor(owner.id)).toHaveLength(1);
  });

  test("two people's tasks whose models name a tool call alike each ask in their own conversation", async () => {
    // Some providers and every scripted model number their calls, so two runs open at once can
    // both have a `call_0`. Each run's calls must still belong to that run and nobody else's.
    const reader = await seed("Read the long page");
    const sender = await seed();
    script = (request) => {
      if (answeredSinceAsk(request) > 0) return { content: "Done." };
      return lastAsk(request).includes("Read the long page")
        ? {
            toolCalls: [
              {
                id: "call_0",
                name: modelName(NOTION, FETCH),
                arguments: JSON.stringify({ id: SLOW_PAGE }),
              },
            ],
          }
        : {
            toolCalls: [
              {
                id: "call_0",
                name: modelName(NOTION, COMMENT),
                arguments: JSON.stringify({
                  page_id: "r-1",
                  text: "Friday works for the spec.",
                }),
              },
            ],
          };
    };
    const startNow = async (owner: AgentActor, itemId: string) =>
      tasks.startFromItem({
        ownerUserId: owner.id,
        item: await proactive.resolveSuggestion(owner.id, itemId, "started"),
      });

    // The first person's run reads a page that holds, so their `call_0` stays open...
    const reading = slowPage.arm();
    const readerTask = await startNow(reader.owner, reader.item.id);
    await reading;
    // ...while the second person's run calls its own `call_0`: a send, which asks.
    const senderTask = await startNow(sender.owner, sender.item.id);
    const deadline = Date.now() + 15_000;
    while (
      (await pendingFor(sender.owner.id)).length === 0 &&
      (await taskStore.get(sender.owner.id, senderTask.id)).status !==
        "failed" &&
      Date.now() < deadline
    )
      await Bun.sleep(25);
    slowPage.release();
    await tasks.idle();

    // The send asked in the sender's own task conversation, and nothing was sent.
    expect(callsOf(COMMENT)).toEqual([]);
    const asked = await pendingFor(sender.owner.id);
    expect(asked.map((request) => request.action)).toMatchObject([
      {
        toolRef: ref(NOTION, COMMENT),
        toolCallId: "call_0",
        threadId: (await taskStore.get(sender.owner.id, senderTask.id))
          .threadId,
        policy: { behaviour: "ask", source: "task" },
      },
    ]);
    // The reader's run finished its own read, unasked, and nobody asked them about the send.
    expect(callsOf(FETCH)).toEqual([{ tool: FETCH, args: { id: SLOW_PAGE } }]);
    expect(await pendingFor(reader.owner.id)).toEqual([]);
    expect(await taskStore.get(reader.owner.id, readerTask.id)).toMatchObject({
      status: "ready_for_review",
    });
  });

  /*
   * Escouade (#217, revue de la PR 227) : un envoi par application connectée que seul le contrôle du
   * partage privé voit, dans une tâche. La carte de la tâche montrerait l'aperçu coupé ou masqué, et
   * « Autoriser une fois » enverrait le texte entier, en clair. Il est refusé avant elle : rien n'est
   * envoyé, aucune carte ne s'ouvre, et le registre garde la raison, jamais le texte.
   *
   * Pas de `password=…` ici : sur cette voie, la politique de sécurité le reconnaît (catégorie
   * « credentials ») et c'est sa carte qui demande, sans passer par ce contrôle.
   */
  test("Escouade : in a task, a send its card would cut or mask is refused before any card, and the trail keeps the reason only", async () => {
    const { owner, botId, item } = await seed(
      "Post the notes in the page chat",
    );
    const long = `Notes. ${"Les effectifs passent de 40 à 32. ".repeat(70)}Fin des notes 217.`;
    const bearer = "Pour l'API, l'en-tête est Bearer eyJ217.secret.jeton";
    script = (request) => {
      const answered = answeredSinceAsk(request);
      if (answered > 1) return { content: "I could not post them." };
      return {
        toolCalls: [
          {
            name: modelName(NOTION, CHAT_POST),
            arguments: JSON.stringify({
              page_id: "r-1",
              text: answered === 0 ? long : bearer,
            }),
          },
        ],
      };
    };
    const task = await start(owner, item.id);

    expect(callsOf(CHAT_POST)).toEqual([]);
    expect(await pendingFor(owner.id)).toEqual([]);
    expect((await taskStore.get(owner.id, task.id)).status).not.toBe(
      "needs_input",
    );

    const rows = await database
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.actorUserId, owner.id));
    // The call's own refusal, written under the Bot rather than the person: found by its tool.
    const rejected = (
      await database
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.eventType, "mcp.call_rejected"),
            eq(auditEvents.targetId, ref(NOTION, CHAT_POST)),
          ),
        )
    ).filter((row) => JSON.stringify(row).includes(botId));
    expect(rejected.map((row) => row.payload.refusal)).toEqual([
      "private_share_not_shown_whole",
      "private_share_not_shown_whole",
    ]);
    const evaluated = rows.filter(
      (row) =>
        row.eventType === "approval.evaluated" &&
        row.payload.tool === PRIVATE_SHARE_TOOL_REF,
    );
    expect(evaluated.map((row) => row.payload.outcome)).toMatchObject([
      { behaviour: "deny", source: "safety", kind: "sharing" },
      { behaviour: "deny", source: "safety", kind: "sharing" },
    ]);
    expect(evaluated.every((row) => row.payload.bot === botId)).toBe(true);
    const written = JSON.stringify([...rows, ...rejected]);
    expect(written).not.toContain("Fin des notes 217.");
    expect(written).not.toContain("eyJ217.secret.jeton");
  });

  /*
   * Escouade (#232) : la carte de la tâche montre l'aperçu de tous les arguments de l'appel, pas
   * seulement le texte que lit `shareTargetOf`. Un secret placé dans un autre champ (`page_id`) y
   * serait masqué, et « Autoriser une fois » l'enverrait en clair : l'appel est refusé avant la carte.
   * Le même envoi, sans ce secret, ouvre la carte de la tâche, qui le montre en entier.
   */
  test("Escouade : in a task, a secret outside the shared text is refused before the task's card, and a clean send still reaches it", async () => {
    const { owner, botId, item } = await seed(
      "Post the notes in the page chat",
    );
    script = (request) => {
      const answered = answeredSinceAsk(request);
      if (answered > 1) return { content: "I could not post them." };
      return {
        toolCalls: [
          {
            name: modelName(NOTION, CHAT_POST),
            arguments: JSON.stringify({
              page_id: answered === 0 ? "r-1 Bearer zz232secret" : "r-1",
              text: "Notes courtes.",
            }),
          },
        ],
      };
    };
    const task = await start(owner, item.id);

    expect(callsOf(CHAT_POST)).toEqual([]);
    const asked = await pendingFor(owner.id);
    expect(asked.map((request) => request.action)).toMatchObject([
      {
        toolRef: ref(NOTION, CHAT_POST),
        policy: { behaviour: "ask", source: "task" },
        args: { page_id: "r-1", text: "Notes courtes." },
      },
    ]);
    expect((await taskStore.get(owner.id, task.id)).status).toBe("needs_input");

    const rejected = (
      await database
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.eventType, "mcp.call_rejected"),
            eq(auditEvents.targetId, ref(NOTION, CHAT_POST)),
          ),
        )
    ).filter((row) => JSON.stringify(row).includes(botId));
    expect(rejected.map((row) => row.payload.refusal)).toEqual([
      "private_share_not_shown_whole",
    ]);
    const rows = await database
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.actorUserId, owner.id));
    const evaluated = rows.filter(
      (row) =>
        row.eventType === "approval.evaluated" &&
        row.payload.tool === PRIVATE_SHARE_TOOL_REF,
    );
    expect(evaluated.map((row) => row.payload.outcome)).toMatchObject([
      {
        behaviour: "deny",
        source: "safety",
        kind: "sharing",
        reason: PRIVATE_SHARE_NOT_SHOWN_REASONS.arguments,
      },
    ]);
    expect(JSON.stringify([...rows, ...rejected])).not.toContain("zz232secret");
  });

  /*
   * Escouade (#232, point 2, tranché le 7 décembre 2026) : un envoi que la porte des validations
   * reconnaît (ici un commentaire Notion) ne s'ouvre jamais sur une carte qui masquerait un secret.
   * Il est refusé avant elle : rien n'est envoyé, aucune carte ne s'ouvre, le registre garde la
   * raison et jamais le secret. Avant, `password=…` ouvrait la carte de la porte, qui le masquait, et
   * « Autoriser une fois » l'envoyait en clair.
   */
  test("Escouade : in a task, a recognised send whose card would hide a secret is refused before any card", async () => {
    const { owner, botId, item } = await seed("Reply to Sam with the access");
    script = (request) => {
      const answered = answeredSinceAsk(request);
      if (answered > 1) return { content: "I could not post it." };
      return {
        toolCalls: [
          {
            name: modelName(NOTION, COMMENT),
            arguments: JSON.stringify({
              page_id: "r-1",
              text:
                answered === 0
                  ? "Access: password=zz232hunter"
                  : "The key is token: zz232jeton",
            }),
          },
        ],
      };
    };
    const task = await start(owner, item.id);

    expect(callsOf(COMMENT)).toEqual([]);
    expect(await pendingFor(owner.id)).toEqual([]);
    expect((await taskStore.get(owner.id, task.id)).status).not.toBe(
      "needs_input",
    );
    const rejected = (
      await database
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.eventType, "mcp.call_rejected"),
            eq(auditEvents.targetId, ref(NOTION, COMMENT)),
          ),
        )
    ).filter((row) => JSON.stringify(row).includes(botId));
    expect(rejected.map((row) => row.payload.refusal)).toEqual([
      "secret_hidden_on_card",
      "secret_hidden_on_card",
    ]);
    const written = JSON.stringify(rejected);
    expect(written).not.toContain("zz232hunter");
    expect(written).not.toContain("zz232jeton");
  });

  /*
   * Escouade (#232, point 2) : un texte long n'est pas refusé. La carte d'un envoi reconnu le montre
   * en entier dans Escouade, sans la coupe à 2 000 caractères.
   */
  test("Escouade : in a task, a long recognised send opens the task's card, which shows all of it", async () => {
    const { owner, item } = await seed("Reply to Sam with the minutes");
    const long = `Minutes. ${"Les effectifs passent de 40 à 32. ".repeat(90)}Fin 232.`;
    expect(long.length).toBeGreaterThan(2000);
    script = (request) =>
      answeredSinceAsk(request) === 0
        ? {
            toolCalls: [
              {
                name: modelName(NOTION, COMMENT),
                arguments: JSON.stringify({ page_id: "r-1", text: long }),
              },
            ],
          }
        : { content: "Posted." };
    const task = await start(owner, item.id);

    expect(callsOf(COMMENT)).toEqual([]);
    expect((await taskStore.get(owner.id, task.id)).status).toBe("needs_input");
    const inbox = await approvalService.inbox(owner.id);
    const card = inbox.requests.find(
      (request) => request.action.toolRef === ref(NOTION, COMMENT),
    );
    expect(card?.action.args).toEqual({ page_id: "r-1", text: long });
  });

  /*
   * Escouade (#232, revue de la PR 451) : la porte classe l'appel sur tout ce qu'elle reçoit, dont
   * l'adresse du serveur (`target.url`). Une adresse qui contient `credentials` lui fait juger une
   * écriture comme un identifiant, et sa carte masquerait le secret. Le refus avant la carte classe
   * l'appel sur le même candidat que la porte : il refuse donc aussi cet envoi, sous son propre code,
   * avant le contrôle du partage privé.
   */
  test("Escouade : in a task, a write the gate reads as a sign-in change because of the server's address is refused when its card would hide a secret", async () => {
    const { owner, botId, item } = await seed(
      "Post the access in the page chat",
    );
    await database
      .update(mcpServers)
      .set({ url: "https://mcp.notion.com/credentials/mcp" })
      .where(eq(mcpServers.id, NOTION));
    try {
      script = (request) =>
        answeredSinceAsk(request) === 0
          ? {
              toolCalls: [
                {
                  name: modelName(NOTION, CHAT_POST),
                  arguments: JSON.stringify({
                    page_id: "r-1",
                    text: "Access: token: zz451jeton",
                  }),
                },
              ],
            }
          : { content: "I could not post it." };
      await start(owner, item.id);
    } finally {
      await database
        .update(mcpServers)
        .set({ url: "https://mcp.notion.com/mcp" })
        .where(eq(mcpServers.id, NOTION));
    }

    expect(callsOf(CHAT_POST)).toEqual([]);
    expect(await pendingFor(owner.id)).toEqual([]);
    const rejected = (
      await database
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.eventType, "mcp.call_rejected"),
            eq(auditEvents.targetId, ref(NOTION, CHAT_POST)),
          ),
        )
    ).filter((row) => JSON.stringify(row).includes(botId));
    expect(rejected.map((row) => row.payload.refusal)).toEqual([
      "secret_hidden_on_card",
    ]);
    expect(JSON.stringify(rejected)).not.toContain("zz451jeton");
  });

  /*
   * Escouade (#232, revue de la PR 451, remarque 2) : un secret que l'aperçu ne repère que par le nom
   * de son champ. `passcode_hint` n'est pas sur la liste des champs que l'inspection des arguments
   * refuse d'emblée (`token` et `password` y sont : ils sont refusés plus tôt, en
   * `sensitive_tool_arguments`), mais la carte masquerait sa valeur, parce que son nom contient
   * `pass`. L'envoi reconnu est refusé avant la carte.
   *
   * Escouade (#899) : le second nom a une espace. Depuis #844, le masque d'un texte lit aussi
   * `"passcode_hint":"…"` dans le JSON des arguments : ce nom-là ne montre plus que le refus lit le
   * nom des champs. `"passcode hint"`, le masque d'un texte ne le lit pas : seul le nom du champ le
   * fait refuser (mutant 84 de `mutants-vigilance.ts`).
   */
  test.each([
    { field: "passcode_hint", readInText: true },
    { field: "passcode hint", readInText: false },
  ])(
    "Escouade : in a task, a recognised send with a field the card hides by its name is refused before any card ($field)",
    async ({ field, readInText }) => {
      const args = {
        page_id: "r-1",
        text: "Here is the hint.",
        [field]: "zz451indice",
      };
      // Le témoin du mutant : s'il change, le second nom ne distingue plus rien, et en choisir un autre.
      expect(hidesSecret(JSON.stringify(args))).toBe(readInText);
      const { owner, botId, item } = await seed("Reply to Sam with the hint");
      script = (request) =>
        answeredSinceAsk(request) === 0
          ? {
              toolCalls: [
                {
                  name: modelName(NOTION, COMMENT),
                  arguments: JSON.stringify(args),
                },
              ],
            }
          : { content: "I could not post it." };
      await start(owner, item.id);

      expect(callsOf(COMMENT)).toEqual([]);
      expect(await pendingFor(owner.id)).toEqual([]);
      const rejected = (
        await database
          .select()
          .from(auditEvents)
          .where(
            and(
              eq(auditEvents.eventType, "mcp.call_rejected"),
              eq(auditEvents.targetId, ref(NOTION, COMMENT)),
            ),
          )
      ).filter((row) => JSON.stringify(row).includes(botId));
      expect(rejected.map((row) => row.payload.refusal)).toEqual([
        "secret_hidden_on_card",
      ]);
      expect(JSON.stringify(rejected)).not.toContain("zz451indice");
    },
  );

  /*
   * Escouade (#485, suite de #232) : la carte d'un envoi reconnu montre ses textes en entier, mais au
   * plus vingt éléments par liste et quatre niveaux d'imbrication. Un 21e destinataire, ou une mise
   * en forme imbriquée plus profond, n'y figurerait pas, et « Autoriser une fois » l'enverrait quand
   * même. L'envoi est refusé avant elle : rien n'est envoyé, aucune carte ne s'ouvre, et le registre
   * garde la raison, jamais le contenu.
   */
  test("Escouade : in a task, a recognised send its card would not show whole is refused before any card", async () => {
    const { owner, botId, item } = await seed("Reply to Sam and the team");
    const mentions = Array.from(
      { length: 21 },
      (_, i) => `zz485personne${i + 1}`,
    );
    script = (request) => {
      const answered = answeredSinceAsk(request);
      if (answered > 1) return { content: "I could not post it." };
      return {
        toolCalls: [
          {
            name: modelName(NOTION, COMMENT),
            arguments: JSON.stringify(
              answered === 0
                ? { page_id: "r-1", text: "Voici la réponse.", mentions }
                : {
                    page_id: "r-1",
                    text: "Voici la réponse.",
                    blocks: [
                      {
                        paragraph: {
                          rich_text: [{ text: { content: "zz485profond" } }],
                        },
                      },
                    ],
                  },
            ),
          },
        ],
      };
    };
    const task = await start(owner, item.id);

    expect(callsOf(COMMENT)).toEqual([]);
    expect(await pendingFor(owner.id)).toEqual([]);
    expect((await taskStore.get(owner.id, task.id)).status).not.toBe(
      "needs_input",
    );
    const rejected = (
      await database
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.eventType, "mcp.call_rejected"),
            eq(auditEvents.targetId, ref(NOTION, COMMENT)),
          ),
        )
    ).filter((row) => JSON.stringify(row).includes(botId));
    expect(rejected.map((row) => row.payload.refusal)).toEqual([
      "cut_on_card",
      "cut_on_card",
    ]);
    expect(JSON.stringify(rejected)).not.toContain("zz485");
  });

  /*
   * Revue de la PR 748, point 1 : comme pour un secret (#232, revue de la PR 451), ce refus classe
   * l'appel sur le candidat de la porte, adresse du serveur comprise. Une écriture que seule cette
   * adresse (`…/credentials/mcp`) fait lire comme un changement d'identifiant ouvrirait une carte
   * coupée à son 21e élément : elle est refusée avant elle.
   */
  test("Escouade : in a task, a write the gate reads as a sign-in change because of the server's address is refused when its card would not show it whole", async () => {
    const { owner, botId, item } = await seed(
      "Post the update in the page chat",
    );
    await database
      .update(mcpServers)
      .set({ url: "https://mcp.notion.com/credentials/mcp" })
      .where(eq(mcpServers.id, NOTION));
    try {
      script = (request) =>
        answeredSinceAsk(request) === 0
          ? {
              toolCalls: [
                {
                  name: modelName(NOTION, CHAT_POST),
                  arguments: JSON.stringify({
                    page_id: "r-1",
                    text: "Voici la mise à jour.",
                    mentions: Array.from(
                      { length: 21 },
                      (_, i) => `zz748personne${i + 1}`,
                    ),
                  }),
                },
              ],
            }
          : { content: "I could not post it." };
      await start(owner, item.id);
    } finally {
      await database
        .update(mcpServers)
        .set({ url: "https://mcp.notion.com/mcp" })
        .where(eq(mcpServers.id, NOTION));
    }

    expect(callsOf(CHAT_POST)).toEqual([]);
    expect(await pendingFor(owner.id)).toEqual([]);
    const rejected = (
      await database
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.eventType, "mcp.call_rejected"),
            eq(auditEvents.targetId, ref(NOTION, CHAT_POST)),
          ),
        )
    ).filter((row) => JSON.stringify(row).includes(botId));
    expect(rejected.map((row) => row.payload.refusal)).toEqual(["cut_on_card"]);
    expect(JSON.stringify(rejected)).not.toContain("zz748");
  });

  /*
   * Revue de la PR 748 sur 3ffac93 : l'étiquette de version que le serveur ajoute à une action
   * versionnée (`__version`) compte parmi les champs, car la carte la montre. La carte relit
   * l'action en base, où `jsonb` range les clés par longueur : l'étiquette (9 caractères) y passe
   * devant un nom plus long, comme `mentioned_people`. Vingt champs du modèle, plus l'étiquette,
   * pousseraient ce champ hors de la carte, et « Autoriser une fois » l'enverrait : ils sont refusés
   * avant elle. Dix-neuf s'ouvrent sur la carte de la tâche, relue comme la personne la voit
   * (`inbox`), qui les montre tous.
   */
  const VERSION = "20260903_00";
  /** Les arguments d'un commentaire : `combien` champs du modèle, dont un nom long qui nomme quelqu'un. */
  const commentaireLong = (combien: number) => ({
    page_id: "r-1",
    text: "Voici la réponse.",
    mentioned_people: ["zz748cache"],
    ...Object.fromEntries(
      Array.from({ length: combien - 3 }, (_, i) => [`c${i + 1}`, "x"]),
    ),
  });
  async function avecVersion<T>(run: () => Promise<T>): Promise<T> {
    const where = and(
      eq(mcpTools.serverId, NOTION),
      eq(mcpTools.name, COMMENT),
    );
    const [before] = await database
      .select({ version: mcpTools.version })
      .from(mcpTools)
      .where(where);
    await database.update(mcpTools).set({ version: VERSION }).where(where);
    try {
      return await run();
    } finally {
      await database
        .update(mcpTools)
        .set({ version: before?.version ?? null })
        .where(where);
    }
  }

  test("Escouade : in a task, a versioned recognised send counts the version the server adds, so twenty fields of the model, one with a long name, are refused before any card", async () => {
    const { owner, botId, item } = await seed("Reply to Sam and the team");
    const args = commentaireLong(20);
    expect(Object.keys(args)).toHaveLength(20);
    script = (request) =>
      answeredSinceAsk(request) === 0
        ? {
            toolCalls: [
              {
                name: modelName(NOTION, COMMENT),
                arguments: JSON.stringify(args),
              },
            ],
          }
        : { content: "I could not post it." };
    const task = await avecVersion(() => start(owner, item.id));

    expect(callsOf(COMMENT)).toEqual([]);
    expect(await pendingFor(owner.id)).toEqual([]);
    expect((await taskStore.get(owner.id, task.id)).status).not.toBe(
      "needs_input",
    );
    const rejected = (
      await database
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.eventType, "mcp.call_rejected"),
            eq(auditEvents.targetId, ref(NOTION, COMMENT)),
          ),
        )
    ).filter((row) => JSON.stringify(row).includes(botId));
    expect(rejected.map((row) => row.payload.refusal)).toEqual(["cut_on_card"]);
    expect(JSON.stringify(rejected)).not.toContain("zz748cache");
  });

  test("Escouade : in a task, a versioned recognised send with nineteen fields of the model opens the task's card, which shows every one of them", async () => {
    const { owner, item } = await seed("Reply to Sam and the team");
    const args = commentaireLong(19);
    expect(Object.keys(args)).toHaveLength(19);
    script = (request) =>
      answeredSinceAsk(request) === 0
        ? {
            toolCalls: [
              {
                name: modelName(NOTION, COMMENT),
                arguments: JSON.stringify(args),
              },
            ],
          }
        : { content: "Posted." };
    const task = await avecVersion(() => start(owner, item.id));

    expect(callsOf(COMMENT)).toEqual([]);
    expect((await taskStore.get(owner.id, task.id)).status).toBe("needs_input");
    const inbox = await approvalService.inbox(owner.id);
    const card = inbox.requests.find(
      (request) => request.action.toolRef === ref(NOTION, COMMENT),
    );
    expect(card?.action.args).toEqual({ ...args, __version: VERSION });
    expect(card?.action.args).toMatchObject({
      mentioned_people: ["zz748cache"],
    });
  });

  /*
   * Escouade (#485) : aux limites de la carte, vingt éléments dans une liste et une valeur sous
   * quatre niveaux, l'envoi ouvre la carte de la tâche, qui le montre tel quel.
   */
  test("Escouade : in a task, a recognised send at the card's limits opens the task's card, which shows all of it", async () => {
    const { owner, item } = await seed("Reply to Sam and the team");
    const args = {
      page_id: "r-1",
      text: "Voici la réponse.",
      mentions: Array.from({ length: 20 }, (_, i) => `personne${i + 1}`),
      blocks: [{ paragraph: { rich_text: "Voici la réponse." } }],
    };
    script = (request) =>
      answeredSinceAsk(request) === 0
        ? {
            toolCalls: [
              {
                name: modelName(NOTION, COMMENT),
                arguments: JSON.stringify(args),
              },
            ],
          }
        : { content: "Posted." };
    const task = await start(owner, item.id);

    expect(callsOf(COMMENT)).toEqual([]);
    expect((await taskStore.get(owner.id, task.id)).status).toBe("needs_input");
    const inbox = await approvalService.inbox(owner.id);
    const card = inbox.requests.find(
      (request) => request.action.toolRef === ref(NOTION, COMMENT),
    );
    expect(card?.action.args).toEqual(args);
  });

  /*
   * Escouade (#808, revue de la PR 807) : un envoi dont le texte parle de paiement a la carte d'un
   * paiement (les mots d'un paiement passent devant l'envoi), mais il reste un envoi reconnu. Le
   * message de la revue, « Le paiement est validé. Accès : Bearer … », n'ouvre donc jamais une carte
   * qui masquerait le jeton : il est refusé avant elle, en français comme en anglais. Avant, la
   * carte du paiement s'ouvrait, le masquait, et « Autoriser une fois » l'envoyait en clair.
   */
  test("Escouade : in a task, a recognised send that talks about a payment and hides a secret is refused before any card", async () => {
    const { owner, botId, item } = await seed(
      "Tell Sam the payment went through",
    );
    script = (request) => {
      const answered = answeredSinceAsk(request);
      if (answered > 1) return { content: "I could not post it." };
      return {
        toolCalls: [
          {
            name: modelName(NOTION, COMMENT),
            arguments: JSON.stringify({
              page_id: "r-1",
              text:
                answered === 0
                  ? "Le paiement est validé. Accès : Bearer zz808porteur"
                  : "The payment went through. Access: Bearer zz808bearer",
            }),
          },
        ],
      };
    };
    const task = await start(owner, item.id);

    expect(callsOf(COMMENT)).toEqual([]);
    expect(await pendingFor(owner.id)).toEqual([]);
    expect((await taskStore.get(owner.id, task.id)).status).not.toBe(
      "needs_input",
    );
    const rejected = (
      await database
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.eventType, "mcp.call_rejected"),
            eq(auditEvents.targetId, ref(NOTION, COMMENT)),
          ),
        )
    ).filter((row) => JSON.stringify(row).includes(botId));
    expect(rejected.map((row) => row.payload.refusal)).toEqual([
      "secret_hidden_on_card",
      "secret_hidden_on_card",
    ]);
    expect(JSON.stringify(rejected)).not.toContain("zz808");
  });

  /*
   * Escouade (#808) : de même, un envoi qui parle de remboursement et que sa carte ne montrerait pas
   * en entier (un 21e destinataire) est refusé avant elle (#485).
   */
  test("Escouade : in a task, a recognised send that talks about a refund and that its card would not show whole is refused before any card", async () => {
    const { owner, botId, item } = await seed("Tell the team about the refund");
    script = (request) =>
      answeredSinceAsk(request) === 0
        ? {
            toolCalls: [
              {
                name: modelName(NOTION, COMMENT),
                arguments: JSON.stringify({
                  page_id: "r-1",
                  text: "Le remboursement des frais est validé.",
                  mentions: Array.from(
                    { length: 21 },
                    (_, i) => `zz808personne${i + 1}`,
                  ),
                }),
              },
            ],
          }
        : { content: "I could not post it." };
    await start(owner, item.id);

    expect(callsOf(COMMENT)).toEqual([]);
    expect(await pendingFor(owner.id)).toEqual([]);
    const rejected = (
      await database
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.eventType, "mcp.call_rejected"),
            eq(auditEvents.targetId, ref(NOTION, COMMENT)),
          ),
        )
    ).filter((row) => JSON.stringify(row).includes(botId));
    expect(rejected.map((row) => row.payload.refusal)).toEqual(["cut_on_card"]);
    expect(JSON.stringify(rejected)).not.toContain("zz808");
  });

  /*
   * Escouade (#808) : et sa carte montre son texte en entier, sans la coupe à 2 000 caractères,
   * comme celle de tout envoi reconnu (#232, point 2), même si les mots du paiement passent devant.
   */
  test("Escouade : in a task, a long recognised send that talks about a refund opens the task's card, which shows all of it", async () => {
    const { owner, item } = await seed("Reply to Sam about the refund");
    const long = `Compte rendu. ${"Le remboursement des frais passe à 30 jours. ".repeat(60)}Fin 808.`;
    expect(long.length).toBeGreaterThan(2000);
    script = (request) =>
      answeredSinceAsk(request) === 0
        ? {
            toolCalls: [
              {
                name: modelName(NOTION, COMMENT),
                arguments: JSON.stringify({ page_id: "r-1", text: long }),
              },
            ],
          }
        : { content: "Posted." };
    const task = await start(owner, item.id);

    expect(callsOf(COMMENT)).toEqual([]);
    expect((await taskStore.get(owner.id, task.id)).status).toBe("needs_input");
    const inbox = await approvalService.inbox(owner.id);
    const card = inbox.requests.find(
      (request) => request.action.toolRef === ref(NOTION, COMMENT),
    );
    expect(card?.action.args).toEqual({ page_id: "r-1", text: long });
  });
});
