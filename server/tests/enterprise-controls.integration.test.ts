import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { AbstractAgent } from "@ag-ui/client";
import {
  getCurrentDBAdapterAsyncLocalStorage,
  runWithTransaction,
} from "@better-auth/core/context";
import { createTurnRunner } from "@openbot/toolkit/run-turn";
import { and, eq, inArray, like } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { EMPTY } from "rxjs";
import {
  type EnterpriseControls,
  enterpriseControls,
  guardDeliveryStore,
  guardHostAccess,
  headlessTurnRefusal,
  installEnterpriseControls,
  recordHeadlessUsage,
} from "../src/admin/controls";
import { createEnterpriseGate } from "../src/admin/gate";
import { createEnterpriseAdminRoutes } from "../src/admin/routes";
import { fixSettings } from "../src/admin/settings-store";
import { createHandoffDelivery } from "../src/agents/handoff-delivery";
import {
  BotPausedError,
  configureBotLifecycle,
  resetBotLifecycleForTests,
} from "../src/agents/lifecycle";
import { serverTurnAdmission } from "../src/agents/turn-admission";
import { createApprovalResumeTick } from "../src/approvals/resume-sweep";
import { createApprovalService } from "../src/approvals/service";
import { createApprovalStore } from "../src/approvals/store";
import {
  type AuditTapEvent,
  addAuditTap,
  createAuditStore,
  recordAuditEvent,
} from "../src/audit";
import { createAuth } from "../src/auth";
import type { AppVariables } from "../src/auth/guards";
import { scimOptions } from "../src/auth/scim";
import { publicInternetRanges } from "../src/browser/egress";
import {
  createModelChoiceRoutes,
  createModelChoices,
} from "../src/channels/model-choice";
import type { ChannelStore } from "../src/channels/routes";
import { computerKeyText } from "../src/computer/computer-key";
import { pushEgressPolicies } from "../src/computer/policy-network";
import type { ComputerProvider } from "../src/computer/provider";
import type { DeploymentConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import {
  actionRecords,
  agentProfiles,
  agents,
  approvalRequests,
  auditEvents,
  botLifecycle,
  capabilitySettings,
  channelMemberships,
  channels,
  channelThreads,
  enterpriseSettings,
  modelUsage,
  networkPolicies,
  revokedAccess,
  routineRuns,
  routines,
  scimGroups,
  sessions,
  ssoProviders,
  teamBotPublications,
  users,
  workItems,
} from "../src/db/schema";
import {
  createHostAccessBroker,
  HostAccessRefusedError,
} from "../src/host-access/broker";
import { hostAccessTools } from "../src/host-access/tools";
import {
  createModelCatalogue,
  createModelRoutes,
} from "../src/model-catalogue";
import type { ResponsibilityStore } from "../src/responsibilities/types";
import { createTeamBots } from "../src/team-bots/team-bots";
import { createWorkQueue, type WorkQueue } from "../src/work/queue";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { jourDuReleve } from "./support/releves-de-modeles";

/**
 * The enterprise controls against a real PostgreSQL, through the same seams production uses: the
 * stores, the LISTEN/NOTIFY snapshot, the HTTP gate, the in-place store guards, and SCIM through
 * Better Auth's own handler. Needs a database at the current TS schema (TEST_DATABASE_URL).
 */
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const auditStore = createAuditStore(database);
const suite = randomUUID().slice(0, 8);
const admin = {
  id: `ent-admin-${suite}`,
  email: `ent-admin-${suite}@acme.test`,
};
const member = {
  id: `ent-member-${suite}`,
  email: `ent-member-${suite}@acme.test`,
};
const bot = `ent-bot-${suite}`;
/** Escouade (#54) : deux collègues IA distants, dont la porte ne connaît le modèle qu'après le flux. */
const remoteBot = `ent-remote-${suite}`;
const silentRemoteBot = `ent-remote-silent-${suite}`;
/** Escouade (#308) : un flux qui nomme d'autres « model » avant celui de sa réponse. */
const decoyRemoteBot = `ent-remote-decoy-${suite}`;
/**
 * Escouade (#308) : un flux qui déclare son modèle comme AG-UI le prévoit, dans l'usage de sa fin de
 * tour, avec son fournisseur dans un champ à part.
 */
const bareRemoteBot = `ent-remote-bare-${suite}`;
/** Escouade (#308) : deux réponses sans corps, l'une admise par le runtime, l'autre refusée. */
const emptyRemoteBot = `ent-remote-empty-${suite}`;
const refusedEmptyRemoteBot = `ent-remote-refused-${suite}`;
/** Escouade (#308) : deux collègues IA distants pour les tours sans navigateur. */
const headlessRemoteBot = `ent-remote-headless-${suite}`;
/** Escouade (#308) : un flux dont la dernière ligne, celle du modèle, ne finit par aucun saut de ligne. */
const tailRemoteBot = `ent-remote-tail-${suite}`;
const checkInRemoteBot = `ent-remote-check-in-${suite}`;
/**
 * Escouade (#308) : deux flux qui ne finissent pas. L'un est coupé par une erreur du collègue IA
 * après avoir nommé son modèle ; l'autre, qui n'en nomme aucun, est abandonné par le navigateur.
 */
const cutRemoteBot = `ent-remote-cut-${suite}`;
const droppedRemoteBot = `ent-remote-dropped-${suite}`;
/**
 * Escouade (#352) : deux tours sur plusieurs modèles, un listé puis un autre qui ne l'est pas. L'un
 * les déclare dans deux entrées de l'usage de sa fin de tour, l'autre dans deux événements `RAW`.
 */
const multiUsageRemoteBot = `ent-remote-multi-usage-${suite}`;
const multiRawRemoteBot = `ent-remote-multi-raw-${suite}`;
const REMOTE_BOTS = [
  remoteBot,
  silentRemoteBot,
  decoyRemoteBot,
  bareRemoteBot,
  emptyRemoteBot,
  refusedEmptyRemoteBot,
  headlessRemoteBot,
  checkInRemoteBot,
  tailRemoteBot,
  cutRemoteBot,
  droppedRemoteBot,
  multiUsageRemoteBot,
  multiRawRemoteBot,
];
const stopped: string[] = [];
const provider: ComputerProvider = {
  name: "fake",
  isolation: "per-person",
  locate: async () => "http://unused",
  status: async (seat) => ({ botId: seat.botId, state: "ready" }),
  stop: async (target) => {
    stopped.push(computerKeyText(target.key));
    return { wasRunning: true };
  },
  reset: async () => ({ cleared: false }),
  list: async () => [
    {
      key: { kind: "bot", botId: bot },
      status: "running",
      url: "",
      startedAt: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString(),
    },
  ],
};

let controls: EnterpriseControls;
const pickedModels = new Map<string, string>();

/** OpenAI's listing and models.dev as captured on 2026-11-05, as `model-choice.integration.test.ts` reads them. */
const FIXTURES = `${import.meta.dir}/fixtures/model-listings/`;
const openaiListing = await Bun.file(`${FIXTURES}openai-models.json`).json();
const modelsDev = await Bun.file(`${FIXTURES}models-dev-api.json`).json();

async function clean() {
  await database.delete(capabilitySettings);
  await database.delete(enterpriseSettings);
  await database.delete(networkPolicies);
  await database
    .delete(actionRecords)
    .where(like(actionRecords.botId, `ent-bot-${suite}%`));
  await database
    .delete(modelUsage)
    .where(like(modelUsage.agentId, `ent-%${suite}%`));
}

/** A Bot a person is recording in the browser of, as far as the controls are told (browser/bot-browser.ts). */
const recordingBot = `ent-recording-${suite}`;
const RECORDER_RULE = {
  type: "domain" as const,
  value: "openbot.acme.test",
  ports: "443",
};

beforeAll(async () => {
  await clean();
  await database.insert(users).values([
    { ...admin, name: "Admin" },
    { ...member, name: "Member", groups: ["sales"] },
  ]);
  await database.insert(agents).values([
    {
      id: bot,
      name: "Enterprise test Bot",
      type: "built_in",
      configuration: {},
    },
    // Escouade (#54) : leurs lignes ne portent aucun modèle, comme celle d'un vrai collègue distant.
    ...REMOTE_BOTS.map((id) => ({
      id,
      name: "Enterprise test remote Bot",
      type: "remote_ag_ui" as const,
      configuration: {},
    })),
  ]);
  await database.insert(agentProfiles).values({
    agentId: bot,
    ownerUserId: member.id,
    title: "Test",
    roleDescription: "Test",
    avatarSeed: "x",
    visibility: "private",
  });
  controls = await installEnterpriseControls({
    database,
    databaseUrl: testDatabaseUrl(),
    auditStore,
    provider,
    builtInModel: "openai/gpt-test",
    pickedModel: async (actorId, threadId) =>
      actorId === member.id ? pickedModels.get(threadId) : undefined,
    duringRecording: async (botId, policy) =>
      botId === recordingBot
        ? { ...policy, rules: [...policy.rules, RECORDER_RULE] }
        : policy,
    // Escouade (#112) : le SearXNG du déploiement, refusé à chaque collègue IA.
    env: { SEARXNG_URL: "http://searxng:8080" },
  });
});

afterAll(async () => {
  await controls?.stop();
  await clean();
  await database
    .delete(agents)
    .where(inArray(agents.id, [bot, ...REMOTE_BOTS]));
  await database
    .delete(revokedAccess)
    .where(like(revokedAccess.email, `%${suite}%`));
  await database
    .delete(scimGroups)
    .where(like(scimGroups.displayName, `%${suite}%`));
  await database.delete(users).where(like(users.email, `%${suite}%`));
  await database.$client.end({ timeout: 5 });
});

function appFor(actor: { id: string; email: string; role: "admin" | "user" }) {
  const app = new Hono<{ Variables: AppVariables }>();
  const requireUser = async (
    context: Parameters<Parameters<typeof app.use>[1]>[0],
    next: () => Promise<void>,
  ) => {
    context.set("actor", actor);
    await next();
  };
  app.use("/api/*", createEnterpriseGate(requireUser));
  app.route("/api/admin/enterprise", createEnterpriseAdminRoutes(requireUser));
  app.post("/api/delivery/slack/start", (context) =>
    context.json({ ok: true }),
  );
  app.patch("/api/agents/:id", (context) => context.json({ saved: true }));
  // Mounted the way app.ts mounts the CopilotKit runtime: a basePath sub-app that takes every path
  // under it. The runtime then matches a run by its TRAILING segments (fetch-router `matchSegments`:
  // `.../agent/<id>/run` anywhere under the base), so this stub answers whatever path reaches it.
  app.route(
    "/",
    new Hono().basePath("/api/copilotkit").all("*", (context) => {
      /*
       * Escouade (#352) : un run que le runtime refuse avant de lancer le collègue IA, intégré ou
       * distant, avec le corps qui dit pourquoi, comme `handleRunAgent` le fait pour un agent inconnu.
       */
      const refus = context.req.header("x-test-refus-du-runtime");
      if (refus)
        return context.json(
          { error: "Failed to run agent", message: refus },
          404,
        );
      // Escouade (#54) : un collègue IA distant répond par un flux, qui nomme son modèle ou non.
      const remote = REMOTE_STREAMS.find(([id]) =>
        context.req.path.includes(`/agent/${id}/`),
      );
      // Escouade (#308) : une réponse sans corps, admise (200) ou refusée (502) par le runtime.
      const empty = EMPTY_ANSWERS.find(([id]) =>
        context.req.path.includes(`/agent/${id}/`),
      );
      if (empty) return new Response(null, { status: empty[1] });
      // Escouade (#308) : un flux neuf à chaque run, qui ne finit pas.
      const unfinished = UNFINISHED_STREAMS.find(([id]) =>
        context.req.path.includes(`/agent/${id}/`),
      );
      if (unfinished)
        return new Response(unfinished[1](), {
          headers: { "content-type": "text/event-stream" },
        });
      // Escouade (#352) : un morceau par événement.
      const chunked = CHUNKED_STREAMS.find(([id]) =>
        context.req.path.includes(`/agent/${id}/`),
      );
      if (chunked)
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              for (const morceau of chunked[1])
                controller.enqueue(new TextEncoder().encode(morceau));
              controller.close();
            },
          }),
          { headers: { "content-type": "text/event-stream" } },
        );
      return remote
        ? new Response(remote[1], {
            headers: { "content-type": "text/event-stream" },
          })
        : context.json({ ran: true });
    }),
  );
  return app;
}

/** Ce que répondent les deux collègues IA distants : l'un nomme son modèle dans son flux, l'autre non. */
const REMOTE_STREAMS: [string, string][] = [
  [
    remoteBot,
    'data: {"type":"RUN_STARTED"}\n\ndata: {"type":"RAW","event":{"model":"openai/gpt-distant"}}\n\ndata: {"type":"TEXT_MESSAGE_CONTENT","delta":"Réponse du distant."}\n\ndata: {"type":"RUN_FINISHED"}\n\n',
  ],
  [
    silentRemoteBot,
    'data: {"type":"RUN_STARTED"}\n\ndata: {"type":"TEXT_MESSAGE_CONTENT","delta":"Réponse du distant muet."}\n\ndata: {"type":"RUN_FINISHED"}\n\n',
  ],
  /*
   * Escouade (#308) : avant le modèle de sa réponse, ce flux nomme un modèle de la liste dans son
   * état puis dans l'entrée d'un outil. Ni l'un ni l'autre n'a répondu.
   */
  [
    decoyRemoteBot,
    'data: {"type":"RUN_STARTED"}\n\ndata: {"type":"STATE_SNAPSHOT","snapshot":{"model":"openai/gpt-test"}}\n\ndata: {"type":"RAW","event":{"type":"content_block_start","content_block":{"type":"tool_use","name":"choisir","input":{"model":"openai/gpt-test"}}}}\n\ndata: {"type":"RAW","event":{"model":"openai/gpt-distant"}}\n\ndata: {"type":"TEXT_MESSAGE_CONTENT","delta":"Réponse du distant."}\n\ndata: {"type":"RUN_FINISHED"}\n\n',
  ],
  [
    bareRemoteBot,
    'data: {"type":"RUN_STARTED"}\n\ndata: {"type":"TEXT_MESSAGE_CONTENT","delta":"Réponse du distant."}\n\ndata: {"type":"RUN_FINISHED","usage":[{"provider":"openai","model":"gpt-distant-nu","inputTokens":5,"outputTokens":3}]}\n\n',
  ],
  [
    tailRemoteBot,
    'data: {"type":"RUN_STARTED"}\n\ndata: {"type":"TEXT_MESSAGE_CONTENT","delta":"Réponse du distant."}\n\ndata: {"type":"RUN_FINISHED","usage":[{"model":"gpt-fin"}]}',
  ],
  [
    multiUsageRemoteBot,
    'data: {"type":"RUN_STARTED"}\n\ndata: {"type":"TEXT_MESSAGE_CONTENT","delta":"Réponse du distant."}\n\ndata: {"type":"RUN_FINISHED","usage":[{"provider":"openai","model":"openai/gpt-test","inputTokens":5},{"provider":"openai","model":"openai/gpt-second","inputTokens":2}]}\n\n',
  ],
];

/**
 * Escouade (#352) : un flux servi événement par événement, un morceau chacun. Le second modèle arrive
 * dans un autre morceau que le premier, comme d'un vrai collègue IA qui parle au fil de l'eau.
 */
const CHUNKED_STREAMS: [string, string[]][] = [
  [
    multiRawRemoteBot,
    [
      'data: {"type":"RUN_STARTED"}\n\n',
      'data: {"type":"RAW","event":{"model":"openai/gpt-test"}}\n\n',
      'data: {"type":"TEXT_MESSAGE_CONTENT","delta":"Réponse du distant."}\n\n',
      'data: {"type":"RAW","event":{"model":"openai/gpt-second"}}\n\n',
      'data: {"type":"RUN_FINISHED"}\n\n',
    ],
  ],
];

/**
 * Escouade (#308) : les flux qui ne finissent pas. Le premier morceau passe ; ensuite, l'un lève une
 * erreur, l'autre attend jusqu'à ce que le lecteur l'abandonne. Les abandons reçus sont comptés.
 */
const sourcesAbandonnees: unknown[] = [];
const UNFINISHED_STREAMS: [string, () => ReadableStream<Uint8Array>][] = [
  [
    cutRemoteBot,
    () => {
      let morceaux = 0;
      return new ReadableStream<Uint8Array>({
        pull(controller) {
          morceaux += 1;
          if (morceaux > 1) throw new Error("Le collègue IA distant a coupé.");
          controller.enqueue(
            new TextEncoder().encode(
              'data: {"type":"RUN_STARTED"}\n\ndata: {"type":"RAW","event":{"model":"openai/gpt-coupe"}}\n\n',
            ),
          );
        },
      });
    },
  ],
  [
    droppedRemoteBot,
    () => {
      let morceaux = 0;
      let liberer: () => void = () => {};
      return new ReadableStream<Uint8Array>({
        pull(controller) {
          morceaux += 1;
          if (morceaux > 1)
            return new Promise<void>((resolve) => {
              liberer = resolve;
            });
          controller.enqueue(
            new TextEncoder().encode(
              'data: {"type":"RUN_STARTED"}\n\ndata: {"type":"TEXT_MESSAGE_CONTENT","delta":"Je cherche."}\n\n',
            ),
          );
        },
        cancel(raison) {
          sourcesAbandonnees.push(raison);
          liberer();
        },
      });
    },
  ],
];

/** Escouade (#308) : les collègues IA distants auxquels le runtime répond sans corps, et son statut. */
const EMPTY_ANSWERS: [string, number][] = [
  [emptyRemoteBot, 200],
  [refusedEmptyRemoteBot, 502],
];

const asAdmin = appFor({ ...admin, role: "admin" });
const asMember = appFor({ ...member, role: "user" });

const put = (
  app: Hono<{ Variables: AppVariables }>,
  path: string,
  body: unknown,
) =>
  app.request(path, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("capability switches", () => {
  test("only an administrator may change them, and the change is audited", async () => {
    expect(
      (
        await put(asMember, "/api/admin/enterprise/capabilities", {
          scopeKind: "organization",
          capability: "slackTeams",
          allowed: false,
        })
      ).status,
    ).toBe(403);
    const saved = await put(asAdmin, "/api/admin/enterprise/capabilities", {
      scopeKind: "organization",
      capability: "slackTeams",
      allowed: false,
    });
    expect(saved.status).toBe(200);
    const rows = await database
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, "capability.changed"),
          eq(auditEvents.actorUserId, admin.id),
        ),
      );
    expect(rows.length).toBeGreaterThan(0);
  });

  test("the HTTP gate refuses a member, and a group grant widens it", async () => {
    const refused = await asMember.request("/api/delivery/slack/start", {
      method: "POST",
    });
    expect(refused.status).toBe(403);
    expect((await refused.json()).capability).toBe("slackTeams");

    await put(asAdmin, "/api/admin/enterprise/capabilities", {
      scopeKind: "group",
      scopeId: "sales",
      capability: "slackTeams",
      allowed: true,
    });
    expect(
      (await asMember.request("/api/delivery/slack/start", { method: "POST" }))
        .status,
    ).toBe(200);
    const me = await (
      await asMember.request("/api/admin/enterprise/me")
    ).json();
    expect(me).toMatchObject({
      enforced: true,
      capabilities: { slackTeams: true },
    });
  });

  test("the store guard refuses a Slack link that never crosses the gate", async () => {
    await put(asAdmin, "/api/admin/enterprise/capabilities", {
      scopeKind: "group",
      scopeId: "sales",
      capability: "slackTeams",
      allowed: null,
    });
    const bound: string[] = [];
    const store = guardDeliveryStore(
      {
        bind: async (input: {
          ownerUserId: string;
          transport: string;
          realm: string;
          identity: string;
        }) => {
          bound.push(input.identity);
          return { id: randomUUID() };
        },
        removeBinding: async () => undefined,
      },
      auditStore,
      (message) => new Error(message),
    );
    await expect(
      store.bind({
        ownerUserId: member.id,
        transport: "slack",
        realm: "T1",
        identity: "U1",
      }),
    ).rejects.toThrow(/Slack and Teams/);
    await store.bind({
      ownerUserId: member.id,
      transport: "sms",
      realm: "+1",
      identity: "+1555",
    });
    expect(bound).toEqual(["+1555"]);
  });

  test("the snapshot follows NOTIFY, so the computer boundary sees a change at once", async () => {
    await put(asAdmin, "/api/admin/enterprise/capabilities", {
      scopeKind: "organization",
      capability: "cloudBrowser",
      allowed: false,
    });
    const current = controls.snapshot();
    expect(
      current?.rows.some(
        (row) => row.capability === "cloudBrowser" && row.allowed === false,
      ),
    ).toBe(true);
  });
});

/** Escouade (#54, #308) : ce que la porte relève d'un collègue IA distant, après son flux. */
const usageOf = (agentId: string) =>
  database
    .select({
      model: modelUsage.model,
      source: modelUsage.source,
      allowed: modelUsage.allowed,
    })
    .from(modelUsage)
    .where(eq(modelUsage.agentId, agentId));
const usageOfRun = (runId: string) =>
  database
    .select({ allowed: modelUsage.allowed })
    .from(modelUsage)
    .where(eq(modelUsage.runId, runId));
/** Escouade (#308) : les lignes d'un run, pour vérifier qu'il n'en a qu'une. */
const usageRowsOf = (runId: string) =>
  database
    .select({
      agentId: modelUsage.agentId,
      threadId: modelUsage.threadId,
      model: modelUsage.model,
      source: modelUsage.source,
      allowed: modelUsage.allowed,
    })
    .from(modelUsage)
    .where(eq(modelUsage.runId, runId));
const refusalsOf = async (agentId: string) =>
  (
    await database
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, "model.refused"),
          eq(auditEvents.targetId, agentId),
        ),
      )
  ).map(({ payload }) => {
    const { model, source } = payload as { model: string; source: string };
    return { model, source };
  });
/** Escouade (#352) : la note de chaque `model.refused` d'un collègue IA, qui dit comment son run a fini. */
const notesOf = async (agentId: string) =>
  (
    await database
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, "model.refused"),
          eq(auditEvents.targetId, agentId),
        ),
      )
  ).map(({ payload }) => (payload as { note?: string }).note);
// The rows are written once the stream has flushed, without holding the answer back.
const until = async <T>(read: () => Promise<T[]>, count: number) => {
  for (let attempt = 0; attempt < 100; attempt++) {
    const rows = await read();
    if (rows.length >= count) return rows;
    await Bun.sleep(20);
  }
  return read();
};
const runRemote = async (agentId: string, runId: string) => {
  const response = await asMember.request(
    `/api/copilotkit/agent/${agentId}/run`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ threadId: `t-${agentId}`, runId }),
    },
  );
  return { status: response.status, answer: await response.text() };
};

describe("models", () => {
  test("a built-in Bot on a model off the allowlist is refused and recorded", async () => {
    await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
      value: { enabled: true, models: ["anthropic/claude-test"] },
    });
    // Revue de la PR 360 : le refus de la porte elle-même est inscrit au registre, une fois.
    const configuredRefusals = async () =>
      (await refusalsOf(bot)).filter(
        (entry) =>
          entry.model === "openai/gpt-test" && entry.source === "configured",
      ).length;
    const before = await configuredRefusals();
    const refused = await asMember.request(`/api/copilotkit/agent/${bot}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ threadId: "t", runId: "r" }),
    });
    expect(refused.status).toBe(403);
    expect(await configuredRefusals()).toBe(before + 1);

    await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
      value: { enabled: true, models: ["openai/gpt-test"] },
    });
    const ran = await asMember.request(`/api/copilotkit/agent/${bot}/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ threadId: "t", runId: "r2" }),
    });
    expect(ran.status).toBe(200);
    expect(await configuredRefusals()).toBe(before + 1);
    const usage = await database
      .select()
      .from(modelUsage)
      .where(eq(modelUsage.agentId, bot));
    expect(usage.map((row) => [row.model, row.allowed]).sort()).toEqual([
      ["openai/gpt-test", false],
      ["openai/gpt-test", true],
    ]);
    const summary = await (
      await asAdmin.request("/api/admin/enterprise/models/usage")
    ).json();
    expect(
      summary.summary.some(
        (row: { model: string }) => row.model === "openai/gpt-test",
      ),
    ).toBe(true);
  });

  /*
   * Escouade (#54) : ce que le guide des administrateurs et l'écran Fournisseurs disent d'un
   * collègue IA distant. La liste activée ne l'arrête pas : il s'exécute et sa réponse arrive en
   * entier. Le modèle de sa réponse n'est relevé qu'à la fin du flux, comparé tel quel à la liste ;
   * hors liste, ou s'il n'en nomme aucun, le tour est compté hors liste et inscrit au registre
   * (`model.refused`).
   */
  test("a remote Bot runs whatever its model, and only after its answer is it counted off the list and audited", async () => {
    await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
      value: { enabled: true, models: ["openai/gpt-test"] },
    });

    // A model off the list: the run is not refused, and the whole answer arrives.
    const named = await runRemote(remoteBot, "r-remote-1");
    expect(named.status).toBe(200);
    expect(named.answer).toBe(
      REMOTE_STREAMS.find(([id]) => id === remoteBot)?.[1] ?? "",
    );
    expect(await until(() => usageOf(remoteBot), 1)).toEqual([
      { model: "openai/gpt-distant", source: "observed", allowed: false },
    ]);
    expect(await until(() => refusalsOf(remoteBot), 1)).toEqual([
      { model: "openai/gpt-distant", source: "observed" },
    ]);

    // A stream that names no model: run as well, then counted off the list as unknown.
    const silent = await runRemote(silentRemoteBot, "r-remote-2");
    expect(silent.status).toBe(200);
    expect(silent.answer).toContain("Réponse du distant muet.");
    expect(await until(() => usageOf(silentRemoteBot), 1)).toEqual([
      {
        model: `remote:${silentRemoteBot}`,
        source: "unknown",
        allowed: false,
      },
    ]);
    expect(await until(() => refusalsOf(silentRemoteBot), 1)).toEqual([
      { model: `remote:${silentRemoteBot}`, source: "unknown" },
    ]);

    // Listed under the exact name its stream gives, the same run is counted allowed, and not audited.
    await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
      value: {
        enabled: true,
        models: ["openai/gpt-test", "openai/gpt-distant"],
      },
    });
    expect((await runRemote(remoteBot, "r-remote-3")).status).toBe(200);
    /*
     * Escouade (#308) : la porte inscrit le registre avant la ligne d'utilisation. Une fois la ligne
     * de ce tour écrite, un `model.refused` en trop le serait déjà : on attend ce signal, pas une durée.
     */
    expect(await until(() => usageOfRun("r-remote-3"), 1)).toEqual([
      { allowed: true },
    ]);
    expect(await refusalsOf(remoteBot)).toHaveLength(1);
    // The list as the built-in Bot's test left it, for the tests that follow.
    await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
      value: { enabled: true, models: ["openai/gpt-test"] },
    });
  });

  /*
   * Escouade (#308) : la porte relevait le premier `"model"` du flux. Ici l'état du collègue IA puis
   * l'entrée d'un outil nomment un modèle de la liste avant celui de la réponse, qui n'y est pas.
   */
  test("a remote Bot is judged on the model of its answer, not on a model its state or a tool names first", async () => {
    await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
      value: { enabled: true, models: ["openai/gpt-test"] },
    });
    expect((await runRemote(decoyRemoteBot, "r-decoy-1")).status).toBe(200);
    expect(await until(() => usageOf(decoyRemoteBot), 1)).toEqual([
      { model: "openai/gpt-distant", source: "observed", allowed: false },
    ]);
    expect(await until(() => refusalsOf(decoyRemoteBot), 1)).toEqual([
      { model: "openai/gpt-distant", source: "observed" },
    ]);
  });

  /*
   * Escouade (#308) : un modèle sans fournisseur s'autorise par le nom exact que le flux donne. Le
   * fournisseur n'est jamais deviné, ni recollé depuis le champ `provider` de l'usage :
   * `openai/gpt-distant-nu` n'autorise pas `gpt-distant-nu`.
   */
  test("a remote Bot's model without a provider is allowed by that exact name, never by a longer one", async () => {
    await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
      value: {
        enabled: true,
        models: ["openai/gpt-test", "openai/gpt-distant-nu"],
      },
    });
    try {
      expect((await runRemote(bareRemoteBot, "r-bare-1")).status).toBe(200);
      expect(await until(() => usageOfRun("r-bare-1"), 1)).toEqual([
        { allowed: false },
      ]);
      expect(await refusalsOf(bareRemoteBot)).toEqual([
        { model: "gpt-distant-nu", source: "observed" },
      ]);

      await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
        value: { enabled: true, models: ["openai/gpt-test", "gpt-distant-nu"] },
      });
      expect((await runRemote(bareRemoteBot, "r-bare-2")).status).toBe(200);
      expect(await until(() => usageOfRun("r-bare-2"), 1)).toEqual([
        { allowed: true },
      ]);
      expect(await refusalsOf(bareRemoteBot)).toHaveLength(1);
    } finally {
      await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
        value: { enabled: true, models: ["openai/gpt-test"] },
      });
    }
  });

  /*
   * Escouade (#308), revue de la PR 320 : l'autre sens. Une liste de noms nus n'autorise pas le même
   * nom avec un fournisseur : ni le collègue IA intégré sur `openai/gpt-test`, ni le distant dont la
   * réponse dit `openai/gpt-distant`. Les intégrés restent jugés comme avant.
   */
  test("a list of names without a provider allows no model that has one, built-in or remote", async () => {
    await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
      value: { enabled: true, models: ["gpt-test", "gpt-distant"] },
    });
    try {
      const refused = await asMember.request(
        `/api/copilotkit/agent/${bot}/run`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ threadId: "t", runId: "r-nus-integre" }),
        },
      );
      expect(refused.status).toBe(403);
      // Sans navigateur, l'admission fait sa propre comparaison : la même règle.
      await expect(
        headlessTurnRefusal({
          ownerUserId: member.id,
          agentId: bot,
          threadId: `thread-${suite}`,
        }),
      ).resolves.toMatch(/isn't an allowed model/);

      const avant = (await refusalsOf(remoteBot)).length;
      expect((await runRemote(remoteBot, "r-nus-distant")).status).toBe(200);
      expect(await until(() => usageOfRun("r-nus-distant"), 1)).toEqual([
        { allowed: false },
      ]);
      const apres = await refusalsOf(remoteBot);
      expect(apres).toHaveLength(avant + 1);
      expect(apres).toContainEqual({
        model: "openai/gpt-distant",
        source: "observed",
      });
    } finally {
      await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
        value: { enabled: true, models: ["openai/gpt-test"] },
      });
    }
  });

  /*
   * Escouade (#308), revue de la PR 320 : la dernière ligne d'un flux qui finit sans saut de ligne
   * est lue à la fin du flux. C'est ici celle qui donne le modèle.
   */
  test("the last line of a stream that ends without a newline is read too", async () => {
    await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
      value: { enabled: true, models: ["openai/gpt-test", "gpt-fin"] },
    });
    try {
      expect((await runRemote(tailRemoteBot, "r-fin-1")).status).toBe(200);
      expect(await until(() => usageOf(tailRemoteBot), 1)).toEqual([
        { model: "gpt-fin", source: "observed", allowed: true },
      ]);
      expect(await refusalsOf(tailRemoteBot)).toEqual([]);
    } finally {
      await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
        value: { enabled: true, models: ["openai/gpt-test"] },
      });
    }
  });

  /*
   * Escouade (#308) : une réponse sans corps ne laissait aucune ligne. Admise, elle compte comme un
   * flux qui ne nomme aucun modèle ; refusée par le runtime, rien n'a tourné et rien n'est écrit.
   */
  test("a remote run answered without a body is counted as one that names no model, unless the runtime refused it", async () => {
    await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
      value: { enabled: true, models: ["openai/gpt-test"] },
    });
    expect((await runRemote(emptyRemoteBot, "r-empty-1")).status).toBe(200);
    expect(await until(() => usageOf(emptyRemoteBot), 1)).toEqual([
      { model: `remote:${emptyRemoteBot}`, source: "unknown", allowed: false },
    ]);
    expect(await refusalsOf(emptyRemoteBot)).toEqual([
      { model: `remote:${emptyRemoteBot}`, source: "unknown" },
    ]);
    // Escouade (#352) : sa note dit qu'il n'a pas eu de flux, pas qu'il en a rendu un.
    const [note] = await notesOf(emptyRemoteBot);
    expect(note).toMatch(/answered without a stream/);
    expect(note).not.toMatch(/after it streamed/);

    expect((await runRemote(refusedEmptyRemoteBot, "r-refused-1")).status).toBe(
      502,
    );
    expect(await usageOf(refusedEmptyRemoteBot)).toEqual([]);
    expect(await refusalsOf(refusedEmptyRemoteBot)).toEqual([]);
  });

  /*
   * Escouade (#352), restes de la PR 320 : un refus du runtime avec un corps qui dit pourquoi (un
   * agent inconnu, par exemple) passait par la lecture du flux d'un distant, et comptait un tour au
   * modèle inconnu, inscrit au registre ; un intégré y laissait une ligne autorisée. Rien n'a tourné :
   * ni l'un ni l'autre ne laisse rien. Le tour admis qui suit, lui, laisse sa ligne.
   */
  test("a run the runtime refused with a body that says why leaves nothing, built-in or remote", async () => {
    await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
      value: { enabled: true, models: ["openai/gpt-test"] },
    });
    const refusDuRuntime = (agentId: string, runId: string) =>
      asMember.request(`/api/copilotkit/agent/${agentId}/run`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-test-refus-du-runtime": "Agent not found.",
        },
        body: JSON.stringify({ threadId: `t-${agentId}`, runId }),
      });

    const avant = (await refusalsOf(silentRemoteBot)).length;
    const distant = await refusDuRuntime(silentRemoteBot, "r-runtime-distant");
    expect(distant.status).toBe(404);
    expect(await distant.json()).toMatchObject({
      error: "Failed to run agent",
    });
    const integre = await refusDuRuntime(bot, "r-runtime-integre");
    expect(integre.status).toBe(404);
    await integre.text();

    // Le tour admis suivant du même distant écrit sa ligne : un refus en trop le serait déjà.
    expect((await runRemote(silentRemoteBot, "r-runtime-apres")).status).toBe(
      200,
    );
    await until(() => usageRowsOf("r-runtime-apres"), 1);
    expect(await usageRowsOf("r-runtime-distant")).toEqual([]);
    expect(await usageRowsOf("r-runtime-integre")).toEqual([]);
    expect(await refusalsOf(silentRemoteBot)).toHaveLength(avant + 1);
  });

  /*
   * Escouade (#352), restes de la PR 320 : un tour sur plusieurs modèles n'était jugé que sur le
   * premier qu'il donne. Un modèle listé, puis un autre qui ne l'est pas, dans l'usage de sa fin de
   * tour ou dans deux événements `RAW` : le tour est compté hors liste sous le second, et inscrit au
   * registre. Tous listés, il est compté autorisé, sous le premier.
   */
  test("a remote run on several models is judged on each of them, and counted off the list under the first one off it", async () => {
    await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
      value: { enabled: true, models: ["openai/gpt-test"] },
    });
    try {
      for (const [agentId, runId] of [
        [multiUsageRemoteBot, "r-multi-usage-1"],
        [multiRawRemoteBot, "r-multi-raw-1"],
      ] as const) {
        expect((await runRemote(agentId, runId)).status).toBe(200);
        expect(await until(() => usageRowsOf(runId), 1)).toEqual([
          {
            agentId,
            threadId: `t-${agentId}`,
            model: "openai/gpt-second",
            source: "observed",
            allowed: false,
          },
        ]);
        expect(await refusalsOf(agentId)).toEqual([
          { model: "openai/gpt-second", source: "observed" },
        ]);
      }

      await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
        value: {
          enabled: true,
          models: ["openai/gpt-test", "openai/gpt-second"],
        },
      });
      for (const [agentId, runId] of [
        [multiUsageRemoteBot, "r-multi-usage-2"],
        [multiRawRemoteBot, "r-multi-raw-2"],
      ] as const) {
        expect((await runRemote(agentId, runId)).status).toBe(200);
        expect(await until(() => usageRowsOf(runId), 1)).toMatchObject([
          { model: "openai/gpt-test", source: "observed", allowed: true },
        ]);
        expect(await refusalsOf(agentId)).toHaveLength(1);
      }
    } finally {
      await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
        value: { enabled: true, models: ["openai/gpt-test"] },
      });
    }
  });

  /*
   * Escouade (#308), revue de la PR 320 : un flux qui ne finit pas n'atteignait jamais `flush()`, et
   * le tour ne laissait ni ligne ni entrée au registre. Coupé par une erreur, abandonné par le
   * navigateur ou fini, chaque run est relevé, une seule fois. Pour le vérifier sans attendre une
   * durée, chaque cas relance le même collègue IA : une fois la ligne du second run écrite, une
   * seconde ligne du premier le serait déjà.
   */
  describe("a remote run is recorded once, however its stream ends", () => {
    const runStream = (agentId: string, runId: string) =>
      asMember.request(`/api/copilotkit/agent/${agentId}/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ threadId: `t-${agentId}`, runId }),
      });

    test("cut by an error from the remote Bot, after it named its model", async () => {
      await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
        value: { enabled: true, models: ["openai/gpt-test"] },
      });
      const cut = async (runId: string) => {
        const response = await runStream(cutRemoteBot, runId);
        expect(response.status).toBe(200);
        await expect(response.text()).rejects.toThrow(/coupé/);
      };
      await cut("r-cut-1");
      expect(await until(() => usageRowsOf("r-cut-1"), 1)).toMatchObject([
        { model: "openai/gpt-coupe", source: "observed", allowed: false },
      ]);
      await cut("r-cut-2");
      await until(() => usageRowsOf("r-cut-2"), 1);
      expect(await usageRowsOf("r-cut-1")).toHaveLength(1);
      expect(await refusalsOf(cutRemoteBot)).toEqual([
        { model: "openai/gpt-coupe", source: "observed" },
        { model: "openai/gpt-coupe", source: "observed" },
      ]);
      // Escouade (#352) : la note dit que le flux a été coupé, pas qu'il est allé au bout.
      for (const note of await notesOf(cutRemoteBot)) {
        expect(note).toMatch(/stream was cut before it ended/);
        expect(note).not.toMatch(/after it streamed/);
      }
    });

    test("dropped by the browser before it named a model", async () => {
      await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
        value: { enabled: true, models: ["openai/gpt-test"] },
      });
      const drop = async (runId: string) => {
        const response = await runStream(droppedRemoteBot, runId);
        expect(response.status).toBe(200);
        const reader = response.body?.getReader();
        expect(
          new TextDecoder().decode((await reader?.read())?.value),
        ).toContain("Je cherche.");
        await reader?.cancel("La page a été fermée.");
      };
      const avant = sourcesAbandonnees.length;
      await drop("r-dropped-1");
      expect(await until(() => usageRowsOf("r-dropped-1"), 1)).toMatchObject([
        {
          model: `remote:${droppedRemoteBot}`,
          source: "unknown",
          allowed: false,
        },
      ]);
      // L'abandon remonte jusqu'au collègue IA : son flux n'est plus lu pour personne.
      expect(sourcesAbandonnees.length).toBe(avant + 1);
      await drop("r-dropped-2");
      await until(() => usageRowsOf("r-dropped-2"), 1);
      expect(await usageRowsOf("r-dropped-1")).toHaveLength(1);
      expect(await refusalsOf(droppedRemoteBot)).toEqual([
        { model: `remote:${droppedRemoteBot}`, source: "unknown" },
        { model: `remote:${droppedRemoteBot}`, source: "unknown" },
      ]);
      for (const note of await notesOf(droppedRemoteBot))
        expect(note).toMatch(/stream was cut before it ended/);
    });

    test("finished, read to its end", async () => {
      await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
        value: { enabled: true, models: ["openai/gpt-test"] },
      });
      const avant = (await refusalsOf(remoteBot)).length;
      expect((await runRemote(remoteBot, "r-fini-1")).status).toBe(200);
      expect(await until(() => usageRowsOf("r-fini-1"), 1)).toMatchObject([
        { model: "openai/gpt-distant", source: "observed", allowed: false },
      ]);
      expect((await runRemote(remoteBot, "r-fini-2")).status).toBe(200);
      await until(() => usageRowsOf("r-fini-2"), 1);
      expect(await usageRowsOf("r-fini-1")).toHaveLength(1);
      expect(await refusalsOf(remoteBot)).toHaveLength(avant + 2);
      // Escouade (#352) : lu jusqu'au bout, son run est relevé « after it streamed ».
      const notes = await notesOf(remoteBot);
      expect(notes).toHaveLength(avant + 2);
      for (const note of notes) expect(note).toMatch(/after it streamed/);
    });
  });

  /*
   * Escouade (#589) : avec `MODELES_EN_UE=exige`, l'écran n'enregistre pas une liste qui autorise un
   * modèle servi hors de l'Union européenne, ou dont le lieu est inconnu. Rien n'est enregistré, et
   * le refus porte son code du catalogue. Sans l'exigence, la même liste passe.
   */
  describe("Escouade : un déploiement qui exige l'Union européenne", () => {
    const env = () => controls.deps.env as Record<string, string | undefined>;
    const enregistree = async () =>
      (
        (await (await asAdmin.request("/api/admin/enterprise")).json()) as {
          settings: { modelAllowlist: { enabled: boolean; models: string[] } };
        }
      ).settings.modelAllowlist;

    test("refuse une liste qui autorise un modèle hors de l'Union européenne ou de lieu inconnu", async () => {
      await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
        value: { enabled: true, models: ["openai/gpt-test"] },
      });
      env().MODELES_EN_UE = "exige";
      env().OPENAI_BASE_URL = "https://albert.api.etalab.gouv.fr/v1";
      env().ANTHROPIC_BASE_URL = "https://api.anthropic.com";
      try {
        const refus = await put(
          asAdmin,
          "/api/admin/enterprise/settings/modelAllowlist",
          {
            value: {
              enabled: true,
              models: [
                "openai/gpt-test",
                "anthropic/claude-test",
                "gpt-distant-nu",
              ],
            },
          },
        );
        expect(refus.status).toBe(409);
        expect(await refus.json()).toMatchObject({
          code: "models.outside_eu",
          params: { models: "anthropic/claude-test, gpt-distant-nu", count: 2 },
        });
        expect(await enregistree()).toEqual({
          enabled: true,
          models: ["openai/gpt-test"],
        });

        // Le modèle d'Albert, servi dans l'Union européenne, passe.
        const admise = await put(
          asAdmin,
          "/api/admin/enterprise/settings/modelAllowlist",
          { value: { enabled: false, models: ["openai/gpt-test"] } },
        );
        expect(admise.status).toBe(200);
        expect(await enregistree()).toEqual({
          enabled: false,
          models: ["openai/gpt-test"],
        });
      } finally {
        delete env().MODELES_EN_UE;
        delete env().OPENAI_BASE_URL;
        delete env().ANTHROPIC_BASE_URL;
        await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
          value: { enabled: true, models: ["openai/gpt-test"] },
        });
      }
    });

    test("une seule entrée refusée suffit au refus", async () => {
      env().MODELES_EN_UE = "exige";
      env().OPENAI_BASE_URL = "https://albert.api.etalab.gouv.fr/v1";
      env().ANTHROPIC_BASE_URL = "https://api.anthropic.com";
      try {
        const refus = await put(
          asAdmin,
          "/api/admin/enterprise/settings/modelAllowlist",
          { value: { enabled: true, models: ["anthropic/claude-test"] } },
        );
        expect(refus.status).toBe(409);
        expect(await refus.json()).toMatchObject({
          code: "models.outside_eu",
          params: { models: "anthropic/claude-test", count: 1 },
        });
        expect(await enregistree()).toEqual({
          enabled: true,
          models: ["openai/gpt-test"],
        });
      } finally {
        delete env().MODELES_EN_UE;
        delete env().OPENAI_BASE_URL;
        delete env().ANTHROPIC_BASE_URL;
      }
    });

    test("seul un administrateur enregistre la liste, même admise", async () => {
      env().MODELES_EN_UE = "exige";
      env().OPENAI_BASE_URL = "https://albert.api.etalab.gouv.fr/v1";
      try {
        const refus = await put(
          asMember,
          "/api/admin/enterprise/settings/modelAllowlist",
          { value: { enabled: false, models: ["openai/gpt-test"] } },
        );
        expect(refus.status).toBe(403);
        expect(await enregistree()).toEqual({
          enabled: true,
          models: ["openai/gpt-test"],
        });
      } finally {
        delete env().MODELES_EN_UE;
        delete env().OPENAI_BASE_URL;
      }
    });

    test("sans l'exigence, la même liste s'enregistre", async () => {
      env().ANTHROPIC_BASE_URL = "https://api.anthropic.com";
      try {
        const response = await put(
          asAdmin,
          "/api/admin/enterprise/settings/modelAllowlist",
          {
            value: {
              enabled: true,
              models: ["openai/gpt-test", "anthropic/claude-test"],
            },
          },
        );
        expect(response.status).toBe(200);
      } finally {
        delete env().ANTHROPIC_BASE_URL;
        await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
          value: { enabled: true, models: ["openai/gpt-test"] },
        });
      }
    });
  });
});

describe("the gate cannot be stepped around", () => {
  const setCapability = (capability: string, allowed: boolean) =>
    put(asAdmin, "/api/admin/enterprise/capabilities", {
      scopeKind: "organization",
      capability,
      allowed,
    });

  test("a percent-encoded path is checked as the path the router serves", async () => {
    await setCapability("teamBots", false);
    try {
      const plain = await asMember.request(`/api/agents/${bot}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ visibility: "public" }),
      });
      expect(plain.status).toBe(403);
      const encoded = await asMember.request(`/api/%61gents/${bot}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ visibility: "public" }),
      });
      expect(encoded.status).toBe(403);
    } finally {
      await setCapability("teamBots", true);
    }
  });

  test("a run reached through extra leading segments is still a run", async () => {
    await setCapability("useBots", false);
    try {
      for (const path of [
        `/api/copilotkit/agent/${bot}/run`,
        `/api/copilotkit/x/agent/${bot}/run`,
        `/api/copilotkit/x/agent/${bot}/connect`,
        // Suggestions run the Bot's model too, with whatever messages the caller sends.
        `/api/copilotkit/agent/${bot}/suggest`,
        `/api/copilotkit/x/agent/${bot}/suggest`,
      ]) {
        const response = await asMember.request(path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ threadId: "t", runId: `r-${path.length}` }),
        });
        expect([path, response.status]).toEqual([path, 403]);
      }
    } finally {
      await setCapability("useBots", true);
    }
  });

  test("the model allowlist also governs a run reached through extra segments", async () => {
    await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
      value: { enabled: true, models: ["anthropic/claude-test"] },
    });
    try {
      for (const action of ["run", "suggest"]) {
        const response = await asMember.request(
          `/api/copilotkit/x/agent/${bot}/${action}`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ threadId: "t", runId: `r-extra-${action}` }),
          },
        );
        expect([action, response.status]).toEqual([action, 403]);
      }
    } finally {
      await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
        value: { enabled: false, models: [] },
      });
    }
  });
});

/*
 * Escouade (#29) : MODEL_ALLOWLIST fixe la liste au démarrage (index.ts appelle `fixSettings`). Ce
 * qu'elle fixe gouverne les runs comme une liste enregistrée, et l'écran ne peut plus l'écrire.
 */
describe("a model allowlist fixed by configuration", () => {
  test("it governs runs, shows as fixed, and the screen cannot change it", async () => {
    fixSettings({
      modelAllowlist: { enabled: true, models: ["anthropic/claude-test"] },
    });
    try {
      await controls.refresh();
      const read = await (
        await asAdmin.request("/api/admin/enterprise")
      ).json();
      expect(read.fixedSettings).toEqual(["modelAllowlist"]);
      expect(read.settings.modelAllowlist).toEqual({
        enabled: true,
        models: ["anthropic/claude-test"],
      });

      // The deployment's model is not on it: a run is refused, as with a saved list.
      const refused = await asMember.request(
        `/api/copilotkit/agent/${bot}/run`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ threadId: "t", runId: "r-fixed" }),
        },
      );
      expect(refused.status).toBe(403);
      await expect(headlessTurn(bot).run()).rejects.toThrow(
        /isn't an allowed model/,
      );

      // The screen cannot open it, and nothing is written for later.
      const changed = await put(
        asAdmin,
        "/api/admin/enterprise/settings/modelAllowlist",
        { value: { enabled: true, models: ["openai/gpt-test"] } },
      );
      expect(changed.status).toBe(409);
      expect((await changed.json()).error).toContain("MODEL_ALLOWLIST");
      const stored = await database
        .select()
        .from(enterpriseSettings)
        .where(eq(enterpriseSettings.key, "model_allowlist"));
      expect(
        stored.map((row) => (row.value as { value: unknown }).value),
      ).not.toContainEqual({ enabled: true, models: ["openai/gpt-test"] });

      // Other settings stay the screen's. A setting no other test reads back from the audit trail,
      // so this write cannot be mistaken for theirs.
      expect(
        (
          await put(
            asAdmin,
            "/api/admin/enterprise/settings/inactiveComputerDays",
            { value: 30 },
          )
        ).status,
      ).toBe(200);
    } finally {
      fixSettings({});
      await controls.refresh();
    }
    const read = await (await asAdmin.request("/api/admin/enterprise")).json();
    expect(read.fixedSettings).toEqual([]);
  });

  test("a model on the fixed list runs", async () => {
    fixSettings({
      modelAllowlist: { enabled: true, models: ["openai/gpt-test"] },
    });
    try {
      await controls.refresh();
      const ran = await asMember.request(`/api/copilotkit/agent/${bot}/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ threadId: "t", runId: "r-fixed-ok" }),
      });
      expect(ran.status).toBe(200);
    } finally {
      fixSettings({});
      await controls.refresh();
    }
  });

  /*
   * Escouade (#54) : le choix du modèle d'une conversation, par les routes que le navigateur appelle
   * (`GET /api/models`, `PUT /api/channels/:id/model`), avec un catalogue branché sur les contrôles
   * comme `index.ts` le branche. La liste enregistrée par l'écran autorise un autre modèle : c'est la
   * liste fixée qui décide.
   */
  test("a model off the fixed list is neither offered nor saved as a conversation's pick", async () => {
    const channelId = `ent-channel-${suite}`;
    await database
      .insert(channels)
      .values({ id: channelId, name: "Test", description: "test" });
    await database
      .insert(channelMemberships)
      .values({ channelId, userId: member.id });
    await database.insert(channelThreads).values({
      userId: member.id,
      channelId,
      threadId: `ent-thread-pick-${suite}`,
    });
    await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
      value: { enabled: true, models: ["openai/gpt-6-luna"] },
    });
    fixSettings({
      modelAllowlist: { enabled: true, models: ["openai/gpt-6-sol"] },
    });
    try {
      await controls.refresh();
      const model = { provider: "openai" as const, defaultModel: "gpt-5.5" };
      const catalogue = createModelCatalogue({
        model,
        apiKey: async () => "synthetic-key",
        environment: { OPENAI_BASE_URL: "https://api.openai.com/v1" },
        fetch: (async (url: string | URL | Request) =>
          Response.json(
            String(url) === "https://models.dev/api.json"
              ? modelsDev
              : openaiListing,
          )) as typeof fetch,
        allowlist: () =>
          enterpriseControls()?.snapshot()?.settings.modelAllowlist,
        now: jourDuReleve,
      });
      const signedIn: MiddlewareHandler<{ Variables: AppVariables }> = async (
        context,
        next,
      ) => {
        context.set("actor", {
          ...member,
          role: "user",
        } as AppVariables["actor"]);
        await next();
      };
      const offered = (await (
        await createModelRoutes(catalogue, signedIn).request("/")
      ).json()) as { models: { id: string }[] };
      const ids = offered.models.map((entry) => entry.id);
      expect(ids).toContain("gpt-6-sol");
      expect(ids).not.toContain("gpt-6-luna");

      const picks = createModelChoiceRoutes(
        createModelChoices({ database, model, catalogue }),
        signedIn,
      );
      const pick = (picked: string) =>
        picks.request(`/${channelId}/model`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: picked, effort: null }),
        });
      const saved = () =>
        database
          .select({ selection: channelThreads.modelSelection })
          .from(channelThreads)
          .where(eq(channelThreads.channelId, channelId));

      // Allowed by the list the screen saved, but not by the fixed one: refused, nothing written.
      expect((await pick("gpt-6-luna")).status).toBe(400);
      expect((await saved()).map((row) => row.selection)).toEqual([null]);

      expect((await pick("gpt-6-sol")).status).toBe(200);
      expect((await saved())[0]?.selection).toMatchObject({
        model: "gpt-6-sol",
      });
    } finally {
      fixSettings({});
      await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
        value: { enabled: false, models: [] },
      });
      await controls.refresh();
      await database.delete(channels).where(eq(channels.id, channelId));
    }
  });
});

class AnsweringAgent extends AbstractAgent {
  run() {
    return EMPTY;
  }
}

/**
 * The shared headless turn runner behind routines, Run now, responsibilities, follow-ups, group
 * turns, delivery conversations and Slack/Teams/SMS inbound. None of those cross the HTTP gate.
 */
function headlessTurn(agentId: string) {
  const ran: string[] = [];
  const intelligence = {
    getOrCreateThread: async () => ({ thread: { id: "t" }, created: false }),
    getThreadMessages: async () => ({ messages: [] }),
    ɵacquireThreadLock: async (params: {
      threadId: string;
      runId: string;
    }) => ({
      threadId: params.threadId,
      runId: params.runId,
      joinToken: "j",
    }),
    ɵrenewThreadLock: async () => ({ ttlSeconds: 20 }),
    ɵcleanupThreadLock: async () => undefined,
  };
  const runner = {
    run: (request: { agent: AbstractAgent }) => ({
      subscribe(observer: { complete: () => void }) {
        ran.push(agentId);
        request.agent.messages = [
          ...request.agent.messages,
          { id: "a1", role: "assistant", content: "Done." },
        ] as typeof request.agent.messages;
        observer.complete();
        return { unsubscribe: () => undefined };
      },
    }),
    stop: async () => true,
  };
  const runTurn = createTurnRunner({
    admission: serverTurnAdmission,
    // biome-ignore lint/suspicious/noExplicitAny: narrow structural fakes, on purpose.
    intelligence: intelligence as any,
    // biome-ignore lint/suspicious/noExplicitAny: narrow structural fakes, on purpose.
    runner: runner as any,
    buildAgentFor: async () => new AnsweringAgent({ agentId }),
  });
  return {
    ran,
    // Escouade (#308) : un run fixé, comme celui d'une livraison de messagerie, ou créé par le tour.
    run: (runId?: string) =>
      runTurn({
        ownerUserId: member.id,
        routineId: "routine-1",
        agentId,
        threadId: `thread-${suite}`,
        instruction: "Say done.",
        ...(runId ? { runId } : {}),
      }),
  };
}

describe("headless turns obey the same switches", () => {
  test("a member without Use Bots gets no unattended turn", async () => {
    await put(asAdmin, "/api/admin/enterprise/capabilities", {
      scopeKind: "organization",
      capability: "useBots",
      allowed: false,
    });
    try {
      const turn = headlessTurn(bot);
      // Escouade (#308) : refusé, le tour ne laisse aucune ligne d'utilisation, sous aucun run.
      const runId = `r-sans-use-bots-${suite}`;
      await expect(turn.run(runId)).rejects.toThrow(/Use Bots|use Bots|Bots/);
      expect(turn.ran).toEqual([]);
      expect(await usageRowsOf(runId)).toEqual([]);
      // Un distant non plus, dont l'admission n'aurait sinon rien refusé pour son modèle.
      const remote = `r-sans-use-bots-distant-${suite}`;
      await expect(headlessTurn(headlessRemoteBot).run(remote)).rejects.toThrow(
        /Bots/,
      );
      expect(await usageRowsOf(remote)).toEqual([]);
    } finally {
      await put(asAdmin, "/api/admin/enterprise/capabilities", {
        scopeKind: "organization",
        capability: "useBots",
        allowed: true,
      });
    }
  });

  /*
   * Escouade (#308), revue de la PR 347 : un collègue IA en pause ne tourne pas, et son tour refusé
   * ne laisse aucune ligne d'utilisation.
   */
  test("a paused Bot gets no unattended turn, and its refused turn leaves no usage row", async () => {
    configureBotLifecycle({ database });
    await database
      .insert(botLifecycle)
      .values({ ownerUserId: member.id, agentId: bot, pausedAt: new Date() });
    try {
      const turn = headlessTurn(bot);
      const runId = `r-en-pause-${suite}`;
      await expect(turn.run(runId)).rejects.toBeInstanceOf(BotPausedError);
      expect(turn.ran).toEqual([]);
      expect(await usageRowsOf(runId)).toEqual([]);
    } finally {
      await database
        .delete(botLifecycle)
        .where(
          and(
            eq(botLifecycle.ownerUserId, member.id),
            eq(botLifecycle.agentId, bot),
          ),
        );
      resetBotLifecycleForTests();
    }
  });

  test("a built-in Bot on a model off the allowlist gets no unattended turn", async () => {
    await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
      value: { enabled: true, models: ["anthropic/claude-test"] },
    });
    try {
      const turn = headlessTurn(bot);
      await expect(turn.run()).rejects.toThrow(/isn't an allowed model/);
      expect(turn.ran).toEqual([]);
    } finally {
      await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
        value: { enabled: false, models: [] },
      });
    }
    const allowed = headlessTurn(bot);
    await expect(allowed.run()).resolves.toMatchObject({ replyText: "Done." });
  });

  test("headless admission judges the conversation's pick instead of the default", async () => {
    await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
      value: { enabled: true, models: ["openai/gpt-picked"] },
    });
    pickedModels.set(`thread-${suite}`, "gpt-picked");
    try {
      const turn = headlessTurn(bot);
      await expect(turn.run()).resolves.toMatchObject({ replyText: "Done." });
      expect(turn.ran).toEqual([bot]);
      pickedModels.delete(`thread-${suite}`);
      await expect(headlessTurn(bot).run()).rejects.toThrow(
        /isn't an allowed model/,
      );
    } finally {
      pickedModels.clear();
      await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
        value: { enabled: false, models: [] },
      });
    }
  });

  test("a Bot-to-Bot hand-off meets the same switches", async () => {
    let ran = 0;
    const hop = createHandoffDelivery({
      ecart: async () => null,
      admission: serverTurnAdmission,
      deadlineMs: 5_000,
      agentFor: async () =>
        ({
          threadId: "",
          messages: [],
          setMessages() {},
        }) as unknown as AbstractAgent,
      history: async () => [],
      newRunId: () => `hop-${randomUUID()}`,
      mintThreadId: () => `hop-thread-${randomUUID()}`,
      lock: {
        acquire: async () => ({ runId: "platform-run" }),
        renew: async () => {},
        release: async () => {},
      },
      runner: {
        run: () => {
          ran += 1;
          return EMPTY;
        },
      },
    });
    const work = {
      fromBotId: "remote-bot",
      toBotId: bot,
      actorId: member.id,
      threadId: "thread",
      runId: "run",
      depth: 1,
      task: "check the numbers",
    };
    await put(asAdmin, "/api/admin/enterprise/capabilities", {
      scopeKind: "organization",
      capability: "useBots",
      allowed: false,
    });
    try {
      await expect(
        hop.deliver({ work, message: "m", shown: "s", assertion: "a" }),
      ).rejects.toThrow(/Bots/);
    } finally {
      await put(asAdmin, "/api/admin/enterprise/capabilities", {
        scopeKind: "organization",
        capability: "useBots",
        allowed: true,
      });
    }
    await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
      value: { enabled: true, models: ["anthropic/claude-test"] },
    });
    try {
      await expect(
        hop.deliver({ work, message: "m", shown: "s", assertion: "a" }),
      ).rejects.toThrow(/isn't an allowed model/);
    } finally {
      await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
        value: { enabled: false, models: [] },
      });
    }
    expect(ran).toBe(0);
  });

  /*
   * Escouade (#308) : sans navigateur, personne ne lit le flux d'un collègue IA distant. La liste ne
   * le refuse pas. Son admission ne refuse rien et n'écrit rien ; le tour admis, lui, laisse sa ligne,
   * au modèle inconnu, comptée hors liste et inscrite au registre dans la chaîne du tour.
   */
  test("a remote Bot gets its unattended turn whatever the list, and the admitted turn is counted off it in its chain", async () => {
    await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
      value: { enabled: true, models: ["anthropic/claude-test"] },
    });
    try {
      expect(
        await headlessTurnRefusal({
          ownerUserId: member.id,
          agentId: headlessRemoteBot,
          threadId: `thread-${suite}`,
        }),
      ).toBeNull();
      expect(await usageOf(headlessRemoteBot)).toEqual([]);
      expect(await refusalsOf(headlessRemoteBot)).toEqual([]);

      const turn = headlessTurn(headlessRemoteBot);
      await expect(
        turn.run(`r-headless-remote-${suite}`),
      ).resolves.toMatchObject({ replyText: "Done." });
      expect(turn.ran).toEqual([headlessRemoteBot]);
      expect(await usageRowsOf(`r-headless-remote-${suite}`)).toEqual([
        {
          agentId: headlessRemoteBot,
          threadId: `thread-${suite}`,
          model: `remote:${headlessRemoteBot}`,
          source: "unknown",
          allowed: false,
        },
      ]);
      expect(await refusalsOf(headlessRemoteBot)).toEqual([
        { model: `remote:${headlessRemoteBot}`, source: "unknown" },
      ]);
      const [entry] = await database
        .select({ payload: auditEvents.payload })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.eventType, "model.refused"),
            eq(auditEvents.targetId, headlessRemoteBot),
          ),
        );
      expect(entry?.payload).toMatchObject({ headless: true });
      expect(String(entry?.payload?.chaine)).toMatch(/^[0-9a-f-]{36}$/);

      // Un tour qui porte déjà sa chaîne (un relais, une reprise) : l'entrée nomme celle-là.
      const portee = randomUUID();
      await expect(
        serverTurnAdmission({
          ownerUserId: member.id,
          agentId: headlessRemoteBot,
          threadId: `thread-${suite}`,
          runId: `r-headless-remote-chaine-${suite}`,
          chain: portee,
        }),
      ).resolves.toMatchObject({ chain: portee });
      expect(
        await usageRowsOf(`r-headless-remote-chaine-${suite}`),
      ).toHaveLength(1);
      const entrees = await database
        .select({ payload: auditEvents.payload })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.eventType, "model.refused"),
            eq(auditEvents.targetId, headlessRemoteBot),
          ),
        );
      expect(entrees.map(({ payload }) => payload.chaine)).toContain(portee);
    } finally {
      await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
        value: { enabled: false, models: [] },
      });
    }
  });

  /*
   * Escouade (#308) : une ligne d'utilisation par tour admis sans navigateur, et une seule. Un tour
   * refusé garde la seule ligne refusée de son admission, sous son run. Chaque tentative qu'une file
   * relance est un tour : elle a la sienne, sous un run neuf, ou sous le même quand la file le garde
   * (une livraison de messagerie, un tour de groupe).
   */
  test("every headless turn leaves exactly one usage row, under its run, refused or admitted", async () => {
    await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
      value: { enabled: true, models: ["anthropic/claude-test"] },
    });
    try {
      const refusedRun = `r-headless-refused-${suite}`;
      await expect(headlessTurn(bot).run(refusedRun)).rejects.toThrow(
        /isn't an allowed model/,
      );
      expect(await usageRowsOf(refusedRun)).toEqual([
        {
          agentId: bot,
          threadId: `thread-${suite}`,
          model: "openai/gpt-test",
          source: "configured",
          allowed: false,
        },
      ]);
      // Revue de la PR 347 : l'entrée de ce refus nomme la chaîne du tour, ici celle qu'il portait.
      const portee = randomUUID();
      await expect(
        serverTurnAdmission({
          ownerUserId: member.id,
          agentId: bot,
          threadId: `thread-${suite}`,
          runId: `r-headless-refused-chaine-${suite}`,
          chain: portee,
        }),
      ).rejects.toThrow(/isn't an allowed model/);
      const refus = await database
        .select({ payload: auditEvents.payload })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.eventType, "model.refused"),
            eq(auditEvents.targetId, bot),
          ),
        );
      expect(refus.map(({ payload }) => payload.chaine)).toContain(portee);

      await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
        value: { enabled: true, models: ["openai/gpt-test"] },
      });
      const admittedRun = `r-headless-admitted-${suite}`;
      const admitted = headlessTurn(bot);
      await expect(admitted.run(admittedRun)).resolves.toMatchObject({
        replyText: "Done.",
      });
      expect(admitted.ran).toEqual([bot]);
      expect(await usageRowsOf(admittedRun)).toEqual([
        {
          agentId: bot,
          threadId: `thread-${suite}`,
          model: "openai/gpt-test",
          source: "configured",
          allowed: true,
        },
      ]);

      // Deux tentatives, chacune avec le run qu'elle crée : deux tours, une ligne chacun.
      const lignesDe = () =>
        database
          .select({ id: modelUsage.id, runId: modelUsage.runId })
          .from(modelUsage)
          .where(eq(modelUsage.agentId, bot));
      const avant = new Set((await lignesDe()).map((ligne) => ligne.id));
      const retried = headlessTurn(bot);
      await retried.run();
      await retried.run();
      const nouvelles = (await lignesDe()).filter(
        (ligne) => !avant.has(ligne.id),
      );
      expect(nouvelles).toHaveLength(2);
      const [premiere, seconde] = nouvelles.map((ligne) => ligne.runId);
      expect(premiere).toBeString();
      expect(seconde).toBeString();
      expect(premiere).not.toBe(seconde);

      // Deux tentatives sous le run que la file garde : une ligne chacune, sous ce même run.
      const garde = `r-headless-kept-${suite}`;
      await headlessTurn(bot).run(garde);
      await headlessTurn(bot).run(garde);
      expect(await usageRowsOf(garde)).toHaveLength(2);
    } finally {
      await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
        value: { enabled: false, models: [] },
      });
    }
  });

  /*
   * Escouade (#352) : un collègue IA intégré dont le modèle a quitté la liste entre une validation et
   * l'action validée. La boucle de reprise, telle que `index.ts` la construit, le refuse avant
   * l'action ; l'entrée de ce refus nomme la chaîne gardée avec la demande, comme le reste de la
   * reprise. La file est réduite à la seule reprise de ce test : une reprise laissée par un autre
   * fichier de la même base ne peut pas être prise à sa place.
   */
  test("the resume loop's refusal before an approved action is written in the request's chain", async () => {
    const chaine = randomUUID();
    const approvalId = `ent-approval-${suite}`;
    const runId = `r-approval-${suite}`;
    const threadId = `thread-approval-${suite}`;
    const toolCallId = `call-approval-${suite}`;
    await database.insert(approvalRequests).values({
      id: approvalId,
      ownerUserId: member.id,
      runId,
      toolCallId,
      actionDigest: "d",
      status: "approved",
      decision: "allow_once",
      action: {
        actorId: member.id,
        botId: bot,
        toolRef: "mail/send",
        effect: "send",
        scope: "once",
        args: {},
        runId,
        threadId,
        toolCallId,
        actionDigest: "d",
        chaine,
        continuation: {
          runId,
          threadId,
          toolCallId,
          toolName: "mail_send",
          args: {},
          messages: [],
          state: {},
          context: [],
          forwardedProps: {},
        },
      },
    });
    const executed: unknown[] = [];
    const finished: string[] = [];
    const approvalQueue = {
      claim: async () =>
        finished.length === 0
          ? [
              {
                kind: "approval.resume",
                key: approvalId,
                payload: { ownerUserId: member.id, approvalId },
                attempts: 1,
              },
            ]
          : [],
      finish: async ({ key }: { key: string }) => {
        finished.push(key);
        return true;
      },
      release: async () => undefined,
    } as unknown as WorkQueue;
    const tick = createApprovalResumeTick({
      recordDeadlineLine: async () => {},
      // Escouade (#645) : personne n'est écartée ici.
      ecart: async () => null,
      approvalQueue,
      approvalOwner: `ent-approval-owner-${suite}`,
      approvalService: createApprovalService(createApprovalStore(database)),
      executeApprovedAction: async (action) => {
        executed.push(action);
        return { content: "Sent." };
      },
      database,
      auditStore,
      // Rien de ce qui suit n'est lu : le refus finit la demande avant l'action et la reprise.
      responsibilityStore: {} as ResponsibilityStore,
      groupConversations: {
        continueWaiting: (_approvalId, run) => run(),
        closeWaiting: async () => false,
      },
      approvalContinuationRunner: async () => {
        throw new Error("A refused approval is never carried on.");
      },
      channelStore: {} as ChannelStore,
      actorFor: async () => {
        throw new Error("A refused approval tells no channel.");
      },
      sourceForCoordinationRun: async () => null,
      notify: async () => undefined,
    });
    await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
      value: { enabled: true, models: ["anthropic/claude-test"] },
    });
    try {
      await tick();
      expect(executed).toEqual([]);
      expect(finished).toEqual([approvalId]);
      const [saved] = await database
        .select({
          status: approvalRequests.status,
          result: approvalRequests.result,
        })
        .from(approvalRequests)
        .where(eq(approvalRequests.id, approvalId));
      expect(saved?.status).toBe("completed");
      expect(saved?.result?.error).toMatch(/isn't an allowed model/);
      const refus = await database
        .select({ payload: auditEvents.payload })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.eventType, "model.refused"),
            eq(auditEvents.targetId, bot),
          ),
        );
      expect(refus.filter(({ payload }) => payload.chaine === chaine)).toEqual([
        {
          payload: {
            model: "openai/gpt-test",
            source: "configured",
            headless: true,
            chaine,
          },
        },
      ]);
    } finally {
      await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
        value: { enabled: false, models: [] },
      });
      await database
        .delete(approvalRequests)
        .where(eq(approvalRequests.id, approvalId));
    }
  });

  /*
   * Escouade (#663) : le même refus, quand une tâche programmée attendait la validation, et un groupe
   * aussi. La reprise enregistre le refus sur la demande et la clôt, sans action ni suite : le
   * passage de la routine restait `waiting` pour toujours, et la ligne du groupe aussi. Le passage
   * finit en échec, avec le refus pour raison, comme un tour que la même vérification refuse à son
   * admission ; la ligne du groupe prend la phrase neutre.
   */
  async function refusDUneRoutineEnAttente(options: {
    /**
     * Un autre réplica enregistre son résultat juste avant celui-ci : le refus n'est pas le sien.
     * `clot` : il a aussi clos la demande.
     */
    autreReplica?: "enregistre" | "clot";
    interruption?: "résultat" | "clôture";
  }) {
    const cas = options.autreReplica ?? options.interruption ?? "seul";
    const approvalId = `ent-approval-routine-${cas}-${suite}`;
    const runId = `r-approval-routine-${suite}`;
    const threadId = `thread-approval-routine-${suite}`;
    const toolCallId = `call-approval-routine-${suite}`;
    const routineId = `ent-routine-${cas}-${suite}`;
    const routineRunId = `${routineId}-run`;
    await database.insert(routines).values({
      id: routineId,
      ownerUserId: member.id,
      agentId: bot,
      channelId: `ent-channel-${suite}`,
      instruction: "Envoyer le point du matin.",
      cron: "0 8 * * *",
      nextRunAt: new Date(Date.now() + 86_400_000),
    });
    await database.insert(routineRuns).values({
      id: routineRunId,
      routineId,
      status: "waiting",
      waiting: { kind: "approval", approvalId },
      finishedAt: new Date(),
    });
    await database.insert(approvalRequests).values({
      id: approvalId,
      ownerUserId: member.id,
      runId,
      toolCallId,
      actionDigest: "d",
      status: "approved",
      decision: "allow_once",
      action: {
        actorId: member.id,
        botId: bot,
        toolRef: "mail/send",
        effect: "send",
        scope: "once",
        args: {},
        runId,
        threadId,
        toolCallId,
        actionDigest: "d",
        continuation: {
          runId,
          threadId,
          toolCallId,
          toolName: "mail_send",
          args: {},
          messages: [],
          state: {},
          context: [],
          forwardedProps: {},
          initiator: { kind: "routine", id: routineId },
        },
      },
    });
    const closed: { approvalId: string; text: string }[] = [];
    const queue = createWorkQueue(database);
    const kind = "approval.resume";
    const key = and(eq(workItems.kind, kind), eq(workItems.key, approvalId));
    await queue.offer({
      kind,
      key: approvalId,
      payload: { ownerUserId: member.id, approvalId },
    });
    const store = createApprovalStore(database);
    const effets: string[] = [];
    const passer = (premier: boolean) =>
      createApprovalResumeTick({
        recordDeadlineLine: async () => {},
        approvalQueue: {
          ...queue,
          // Seule la demande du test peut être prise. En cas d'interruption,
          // le processus ne peut rendre le bail, le suivant le retrouve échu.
          claim: (input) =>
            queue.claim({ ...input, only: and(input.only, key) }),
          release: async () => false,
        },
        approvalOwner: `ent-approval-routine-owner-${premier}-${suite}`,
        approvalService: createApprovalService({
          ...store,
          saveResult: async (owner, id, result, status) => {
            if (options.autreReplica) {
              await store.saveResult(owner, id, { content: "Envoyé." });
              if (options.autreReplica === "clot")
                await store.finish(owner, id);
            }
            const saved = await store.saveResult(owner, id, result, status);
            if (premier && options.interruption === "résultat")
              throw new Error("Interruption après le résultat.");
            return saved;
          },
          finish: async (owner, id) => {
            await store.finish(owner, id);
            if (premier && options.interruption === "clôture")
              throw new Error("Interruption après la clôture.");
          },
        }),
        executeApprovedAction: async () => {
          effets.push("action");
          throw new Error("A refused approval is never carried out.");
        },
        database,
        auditStore,
        responsibilityStore: {} as ResponsibilityStore,
        groupConversations: {
          continueWaiting: (_approvalId, run) => run(),
          closeWaiting: async (id, text) => {
            closed.push({ approvalId: id, text });
            return true;
          },
        },
        approvalContinuationRunner: async () => {
          effets.push("tour");
          throw new Error("A refused approval is never carried on.");
        },
        channelStore: {} as ChannelStore,
        actorFor: async () => {
          throw new Error("A refused approval tells no channel.");
        },
        sourceForCoordinationRun: async () => null,
        notify: async () => {
          effets.push("remise");
        },
        // Escouade (#645) : personne n'est écartée ici.
        ecart: async () => null,
      })();
    await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
      value: { enabled: true, models: ["anthropic/claude-test"] },
    });
    try {
      await passer(true);
      if (options.interruption) {
        const saved = await store.get(member.id, approvalId);
        expect(saved.status).toBe(
          options.interruption === "clôture" ? "completed" : "approved",
        );
        expect(saved.result?.error).toMatch(/isn't an allowed model/);
        const [prise] = await database
          .update(workItems)
          .set({ leaseUntil: new Date(0) })
          .where(key)
          .returning();
        expect(prise?.finishedAt).toBeNull();
        expect(prise?.claimedBy).toBeTruthy();
        // L'administrateur a réautorisé le modèle. Le refus reste définitif.
        await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
          value: { enabled: false, models: [] },
        });
        await passer(false);
      }
      const [item] = await database.select().from(workItems).where(key);
      expect(item?.finishedAt).toBeTruthy();
      expect(item?.attempts).toBe(options.interruption ? 2 : 1);
      expect(effets).toEqual([]);
      const final = await store.get(member.id, approvalId);
      expect(final.status).toBe(
        options.autreReplica === "enregistre" ? "approved" : "completed",
      );
      if (options.autreReplica)
        expect(final.result).toEqual({ content: "Envoyé." });
      else expect(final.result?.error).toMatch(/isn't an allowed model/);
      const [passage] = await database
        .select()
        .from(routineRuns)
        .where(eq(routineRuns.id, routineRunId));
      return { passage, closed, approvalId };
    } finally {
      await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
        value: { enabled: false, models: [] },
      });
      await database.delete(workItems).where(key);
      await database
        .delete(approvalRequests)
        .where(eq(approvalRequests.id, approvalId));
      await database.delete(routines).where(eq(routines.id, routineId));
    }
  }

  for (const interruption of [undefined, "résultat", "clôture"] as const) {
    test(`le refus du déploiement clôt la routine et la ligne de groupe, ${interruption ? `coupure après ${interruption}` : "sans coupure"}`, async () => {
      const { passage, closed, approvalId } = await refusDUneRoutineEnAttente({
        interruption,
      });
      expect(passage).toMatchObject({ status: "failed", waiting: null });
      expect(passage?.error).toMatch(/isn't an allowed model/);
      expect(closed).toEqual([
        {
          approvalId,
          text: "I could not carry on after the decision on my request.",
        },
      ]);
    });
  }

  /*
   * Escouade (#663) : la reprise ne clôt la demande que si elle a pu enregistrer son refus. Un autre
   * réplica a enregistré autre chose avant elle : c'est lui qui poursuit, et rien n'est clos ici.
   */
  test("a refusal another replica beat to the request closes nothing that waited on it", async () => {
    const { passage, closed } = await refusDUneRoutineEnAttente({
      autreReplica: "enregistre",
    });
    expect(passage).toMatchObject({ status: "waiting" });
    expect(closed).toEqual([]);
  });

  /*
   * Escouade (#663, revue de la PR 676) : l'autre réplica a aussi clos la demande. Elle est
   * `completed`, mais son résultat n'est pas le refus : rien n'est clos ici non plus.
   */
  test("a request another replica completed with its own result closes nothing that waited on it", async () => {
    const { passage, closed } = await refusDUneRoutineEnAttente({
      autreReplica: "clot",
    });
    expect(passage).toMatchObject({ status: "waiting" });
    expect(closed).toEqual([]);
  });

  /*
   * Escouade (#308) : un relais. Le pas vers l'avant, qui fait répondre un autre collègue IA, et
   * l'avis d'échec, que le collègue IA qui a demandé formule, appellent un modèle : une ligne chacun,
   * sous le run du pas. La réponse qui revient est redite sans modèle : aucune ligne.
   */
  test("a relay hop that calls a model leaves one usage row under its run; an answer said back leaves none", async () => {
    const runs = [`hop-1-${suite}`, `hop-2-${suite}`, `hop-3-${suite}`];
    let minted = 0;
    const hop = createHandoffDelivery({
      ecart: async () => null,
      admission: serverTurnAdmission,
      deadlineMs: 5_000,
      agentFor: async () =>
        ({
          threadId: "",
          messages: [],
          setMessages() {},
        }) as unknown as AbstractAgent,
      history: async () => [],
      newRunId: () => runs[minted++] ?? randomUUID(),
      mintThreadId: () => `hop-thread-${randomUUID()}`,
      lock: {
        acquire: async (input: { runId: string }) => ({ runId: input.runId }),
        renew: async () => {},
        release: async () => {},
      },
      runner: { run: () => EMPTY },
    });
    const work = {
      fromBotId: headlessRemoteBot,
      toBotId: bot,
      actorId: member.id,
      threadId: `relay-thread-${suite}`,
      runId: `relay-run-${suite}`,
      depth: 1,
      task: "check the numbers",
    };
    // Vers l'avant : le collègue IA intégré répond, dans un fil à lui créé après l'admission.
    await hop
      .deliver({ work, message: "m", shown: "s", assertion: "a" })
      .catch(() => undefined);
    // Retour : la réponse du collègue IA interrogé, redite telle quelle.
    await hop
      .deliver({
        work: {
          ...work,
          fromBotId: bot,
          toBotId: headlessRemoteBot,
          answerIn: `relay-thread-${suite}`,
          answer: "Les chiffres sont justes.",
        },
        message: "m",
        assertion: "a",
      })
      .catch(() => undefined);
    // Retour : l'avis qu'il n'a pas répondu, que le collègue IA qui a demandé formule.
    await hop
      .deliver({
        work: {
          ...work,
          fromBotId: bot,
          toBotId: headlessRemoteBot,
          answerIn: `relay-thread-${suite}`,
        },
        message: "m",
        assertion: "a",
      })
      .catch(() => undefined);
    expect(await usageRowsOf(runs[0] as string)).toEqual([
      {
        agentId: bot,
        threadId: null,
        model: "openai/gpt-test",
        source: "configured",
        allowed: true,
      },
    ]);
    expect(await usageRowsOf(runs[1] as string)).toEqual([]);
    expect(await usageRowsOf(runs[2] as string)).toEqual([
      {
        agentId: headlessRemoteBot,
        threadId: `relay-thread-${suite}`,
        model: `remote:${headlessRemoteBot}`,
        source: "unknown",
        allowed: true,
      },
    ]);
  });

  /*
   * Escouade (#308) : le point de suivi d'un collègue IA distant, liste activée, laissait une ligne
   * hors liste sans rien au registre. Il y est inscrit comme le tour d'un distant du navigateur.
   */
  test("a remote Bot's check-in counted off the list is written to the audit log too", async () => {
    await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
      value: { enabled: true, models: ["openai/gpt-test"] },
    });
    try {
      await recordHeadlessUsage({
        ownerUserId: member.id,
        agentId: checkInRemoteBot,
        threadId: `check-in-thread-${suite}`,
        runId: `check-in-1-${suite}`,
      });
      expect(await usageOfRun(`check-in-1-${suite}`)).toEqual([
        { allowed: false },
      ]);
      expect(await refusalsOf(checkInRemoteBot)).toEqual([
        { model: `remote:${checkInRemoteBot}`, source: "unknown" },
      ]);
      const [entry] = await database
        .select({ payload: auditEvents.payload })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.eventType, "model.refused"),
            eq(auditEvents.targetId, checkInRemoteBot),
          ),
        );
      expect(entry?.payload).toMatchObject({ headless: true });

      // Without a list nothing is counted off it, and nothing is audited.
      await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
        value: { enabled: false, models: [] },
      });
      await recordHeadlessUsage({
        ownerUserId: member.id,
        agentId: checkInRemoteBot,
        threadId: `check-in-thread-${suite}`,
        runId: `check-in-2-${suite}`,
      });
      expect(await usageOfRun(`check-in-2-${suite}`)).toEqual([
        { allowed: true },
      ]);
      expect(await refusalsOf(checkInRemoteBot)).toHaveLength(1);
    } finally {
      await put(asAdmin, "/api/admin/enterprise/settings/modelAllowlist", {
        value: { enabled: false, models: [] },
      });
    }
  });
});

describe("Team Bots switch", () => {
  test("publishing to the team is refused while Team Bots is off", async () => {
    const teamBots = createTeamBots({
      database,
      connectedServers: async () => new Set<string>(),
    });
    await put(asAdmin, "/api/admin/enterprise/capabilities", {
      scopeKind: "organization",
      capability: "teamBots",
      allowed: false,
    });
    try {
      await expect(
        teamBots.publish({ id: member.id, role: "user" }, bot, {
          audience: "team",
          emails: [],
          groups: [],
        }),
      ).rejects.toThrow(/Team Bots/);
      const rows = await database
        .select()
        .from(teamBotPublications)
        .where(eq(teamBotPublications.agentId, bot));
      expect(rows).toEqual([]);
    } finally {
      await database
        .delete(teamBotPublications)
        .where(eq(teamBotPublications.agentId, bot));
      await put(asAdmin, "/api/admin/enterprise/capabilities", {
        scopeKind: "organization",
        capability: "teamBots",
        allowed: true,
      });
    }
  });
});

describe("SSO required", () => {
  test("turning it on through the admin route ends sessions made before it", async () => {
    const signedIn = {
      id: randomUUID(),
      userId: member.id,
      token: randomUUID(),
      expiresAt: new Date(Date.now() + 86_400_000),
    };
    await database.insert(sessions).values(signedIn);
    const providerId = `ent-idp-${suite}`;
    try {
      // With nothing to sign in through, requiring SSO is refused rather than locking people out.
      const refused = await put(
        asAdmin,
        "/api/admin/enterprise/settings/ssoRequired",
        { value: true },
      );
      expect(refused.status).toBe(409);
      expect(
        await database
          .select({ id: sessions.id })
          .from(sessions)
          .where(eq(sessions.id, signedIn.id)),
      ).toHaveLength(1);
      await database.insert(ssoProviders).values({
        id: providerId,
        issuer: "https://idp.acme.test",
        providerId,
        domain: "acme.test",
      });
      const response = await put(
        asAdmin,
        "/api/admin/enterprise/settings/ssoRequired",
        { value: true },
      );
      expect(response.status).toBe(200);
      expect(
        await database
          .select({ id: sessions.id })
          .from(sessions)
          .where(eq(sessions.id, signedIn.id)),
      ).toEqual([]);
      const [revoked] = await database
        .select({ payload: auditEvents.payload })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.eventType, "auth.sessions_revoked"),
            eq(auditEvents.actorUserId, admin.id),
          ),
        );
      expect(revoked?.payload).toMatchObject({ reason: "sso_required" });
    } finally {
      await database.delete(sessions).where(eq(sessions.id, signedIn.id));
      await put(asAdmin, "/api/admin/enterprise/settings/ssoRequired", {
        value: false,
      });
      await database
        .delete(ssoProviders)
        .where(eq(ssoProviders.id, providerId));
    }
  });
});

describe("network policy", () => {
  /*
   * Escouade (#176) : sans politique en base, défaut fermé. L'ordinateur reçoit, à la livraison, une
   * liste d'autorisation vide : il ne joint aucun site tant qu'un administrateur n'en ajoute pas.
   */
  test("sans politique en base, un ordinateur reçoit à la livraison une liste d'autorisation vide", async () => {
    await controls.refresh();
    const closed = {
      mode: "allowlist_only" as const,
      rules: [],
      refusedServices: ["searxng"],
    };
    expect(await controls.policyForBot(bot)).toEqual(closed);
    const delivered: unknown[] = [];
    const report = await pushEgressPolicies({
      provider: {
        isolation: "isolated",
        list: async () => [
          {
            key: { kind: "bot", botId: bot },
            botId: bot,
            status: "running",
            url: "http://computer.test:4100",
          },
        ],
      } as unknown as ComputerProvider,
      policyForBot: (botId) => controls.policyForBot(botId),
      fetchImpl: (async (_url: string, init: RequestInit) => {
        delivered.push(JSON.parse(String(init.body)).policy);
        return new Response(null, { status: 204 });
      }) as unknown as typeof fetch,
    });
    expect(report).toEqual({ pushed: [bot], failed: [] });
    expect(delivered).toEqual([closed]);
  });

  test("malformed rules are refused; a saved policy is audited and resolved per owner", async () => {
    expect(
      (
        await put(asAdmin, "/api/admin/enterprise/network", {
          scopeKind: "organization",
          mode: "allowlist_only",
          rules: [{ type: "domain", value: "not a domain" }],
        })
      ).status,
    ).toBe(400);
    await put(asAdmin, "/api/admin/enterprise/network", {
      scopeKind: "organization",
      mode: "allowlist_only",
      rules: [{ type: "domain", value: "example.com" }],
    });
    await put(asAdmin, "/api/admin/enterprise/network", {
      scopeKind: "group",
      scopeId: "sales",
      mode: "defaults_plus_allowlist",
      rules: [{ type: "cidr", value: "10.0.0.0/8", ports: "443" }],
    });
    // The Bot's owner is in `sales`, so the group policy applies.
    expect(await controls.policyForBot(bot)).toEqual({
      mode: "defaults_plus_allowlist",
      rules: [{ type: "cidr", value: "10.0.0.0/8", ports: "443" }],
      // Escouade (#112) : le SearXNG du déploiement, quelle que soit la politique.
      refusedServices: ["searxng"],
    });
  });

  test("Escouade (#112) : sous « tout autoriser », un collègue IA reçoit l'internet public, sauf sur un poste de développement", async () => {
    // Verrouillée, la politique de l'organisation passe avant celle du groupe `sales`.
    await put(asAdmin, "/api/admin/enterprise/network", {
      scopeKind: "organization",
      mode: "allow_all",
      rules: [{ type: "cidr", value: "10.0.0.0/8" }],
      locked: true,
    });
    try {
      expect(await controls.policyForBot(bot)).toEqual({
        mode: "allowlist_only",
        rules: publicInternetRanges().map((value) => ({
          type: "cidr",
          value,
        })),
        refusedServices: ["searxng"],
      });
      // AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS, lue à chaque poussée.
      controls.deps.allowPrivateHosts = true;
      expect(await controls.policyForBot(bot)).toEqual({
        mode: "allow_all",
        rules: [{ type: "cidr", value: "10.0.0.0/8" }],
        refusedServices: ["searxng"],
      });
    } finally {
      delete controls.deps.allowPrivateHosts;
      await put(asAdmin, "/api/admin/enterprise/network", {
        scopeKind: "organization",
        mode: "allowlist_only",
        rules: [{ type: "domain", value: "example.com" }],
      });
    }
  });

  test("a Bot someone records in is pushed its policy as the recording needs it, and other Bots theirs", async () => {
    // Every push of a Bot's policy reads this one function, the periodic push and the push on wake alike, so neither
    // can take the Recorder's way out away mid-recording.
    const quiet = await controls.policyForBot(`ent-quiet-${suite}`);
    expect(quiet.rules).not.toContainEqual(RECORDER_RULE);
    expect(await controls.policyForBot(recordingBot)).toEqual({
      ...quiet,
      rules: [...quiet.rules, RECORDER_RULE],
    });
  });
});

describe("offboarding", () => {
  test("terminating a member's computers stops their Bots and is audited", async () => {
    stopped.length = 0;
    const response = await asAdmin.request(
      `/api/admin/enterprise/people/${member.id}/terminate-computers`,
      { method: "POST" },
    );
    // Their own computer, which every Bot they used runs on, and the computer of the Bot they own,
    // which would be its own were it isolated.
    expect((await response.json()).stopped).toEqual([
      `person:${member.id}`,
      `bot:${bot}`,
    ]);
    expect(stopped).toEqual([`person:${member.id}`, `bot:${bot}`]);
    const [row] = await database
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, "computer.terminated"),
          eq(auditEvents.targetId, member.id),
        ),
      );
    expect(row?.actorUserId).toBe(admin.id);
  });

  test("the inactive sweep stops a computer idle past the window", async () => {
    stopped.length = 0;
    const result = await controls.terminateInactiveComputers();
    expect(result?.stopped).toEqual([`bot:${bot}`]);
  });
});

describe("action recording", () => {
  /*
   * Escouade (#594) : un enregistrement s'écrit sans que personne l'attende (`void
   * store.recordAction`, dans le crochet du registre de `installEnterpriseControls` comme dans
   * `guardHostAccess`). Les tests gardent la promesse de chaque écriture et l'attendent avant de
   * lire, au lieu d'un délai fixe. L'un et l'autre appellent `controls.store.recordAction` au
   * moment d'écrire : l'enveloppe les voit tous les deux.
   */
  const keepRecordWrites = () => {
    const recordAction = controls.store.recordAction;
    const writes: Promise<void>[] = [];
    controls.store.recordAction = (input) => {
      const written = recordAction(input);
      writes.push(written);
      return written;
    };
    return {
      writes,
      restore: () => {
        controls.store.recordAction = recordAction;
      },
    };
  };

  /** L'ordinateur de la personne, son dossier partagé et le bureau qui répond à chaque commande. */
  const localComputer = () => {
    const broker = guardHostAccess(
      createHostAccessBroker(),
      (message) => new HostAccessRefusedError(message),
    );
    const grantId = `ent-grant-${randomUUID()}`;
    broker.rememberGrant({
      id: grantId,
      botId: bot,
      actorId: admin.id,
      displayName: "Project",
      revoked: false,
    });
    broker.nextDesktopOperation();
    const tool = hostAccessTools({
      broker,
      botId: bot,
      actorId: admin.id,
      auditStore,
    }).find((candidate) => candidate.name === "host_run_command");
    return async (command: string) => {
      const answer = tool?.execute({ grantId, command });
      for (let attempt = 0; attempt < 50; attempt++) {
        const operation = broker.nextDesktopOperation()?.operations[0];
        if (operation) {
          broker.resolveDesktopOperation({
            operationId: operation.operationId,
            ok: true,
            result: { stdout: "" },
          });
          break;
        }
        await Bun.sleep(5);
      }
      await answer;
    };
  };

  test("off records nothing; on records the command scrubbed", async () => {
    const write = (command: string) =>
      recordAuditEvent(auditStore, {
        eventType: "computer.action_allowed",
        targetType: "computer",
        targetId: bot,
        actorUserId: member.id,
        payload: { bot, action: "computer_run_command", command },
      });
    /*
     * Le crochet décide pendant l'écriture de la ligne du registre, avant que `recordAuditEvent`
     * rende la main : une fois `write` revenu, ce qu'il aurait écrit est déjà dans `writes`.
     * « Coupé » se lit sur cette décision prise, et l'écriture « allumé » qui suit en est le témoin.
     */
    const { writes, restore } = keepRecordWrites();
    try {
      await write("echo off");
      expect(writes).toEqual([]);
      await put(asAdmin, "/api/admin/enterprise/settings/actionRecording", {
        value: true,
      });
      await write("curl -H 'Authorization: Bearer s3cr3t' https://x.test");
      expect(writes).toHaveLength(1);
      await Promise.all(writes);
    } finally {
      restore();
    }
    const rows = await database
      .select()
      .from(actionRecords)
      .where(inArray(actionRecords.botId, [bot]));
    expect(rows.map((row) => row.command)).toEqual([
      "curl -H 'Authorization: Bearer [REDACTED]' https://x.test",
    ]);
  });

  test("a command on the person's own computer is recorded once, as local", async () => {
    // Its Activity row is a computer action too now, which the recording tap reads; the guard
    // around the broker records it, so the tap must not record it a second time.
    await put(asAdmin, "/api/admin/enterprise/settings/actionRecording", {
      value: true,
    });
    const runLocally = localComputer();
    /*
     * Escouade (#594) : la porte attend la ligne d'Activité avec la réponse du bureau
     * (`Promise.all([queued, dispatched])` dans `callHost`), et la garde enregistre dès que la
     * porte a répondu. Une fois `answer` revenu, le crochet du registre a donc décidé, et la garde
     * a lancé son écriture. Celle-ci est le témoin : l'enveloppe la voit, elle verrait de même
     * celle du crochet. Une seule écriture : le crochet n'en a lancé aucune.
     */
    const { writes, restore } = keepRecordWrites();
    try {
      await runLocally("ls -la");
      expect(writes).toHaveLength(1);
      await Promise.all(writes);
    } finally {
      restore();
    }
    const rows = await database
      .select()
      .from(actionRecords)
      .where(
        and(
          eq(actionRecords.botId, bot),
          eq(actionRecords.toolName, "host/run_command"),
        ),
      );
    expect(rows.map((row) => [row.surface, row.outcome, row.command])).toEqual([
      ["local", "allowed", "ls -la"],
    ]);
  });

  /*
   * Escouade (#990) : `guardHostAccess` n'enregistre une commande de l'ordinateur de la personne que
   * si l'option est active. Elle décide avant de rendre la main : une fois la commande revenue, ce
   * qu'elle aurait écrit est déjà dans `writes`. La même garde, l'option active, en est le témoin.
   */
  test("Escouade (#990) : option coupée, une commande sur l'ordinateur de la personne n'est pas enregistrée", async () => {
    const setting = "/api/admin/enterprise/settings/actionRecording";
    const recorded = async () =>
      (
        await database
          .select({ command: actionRecords.command })
          .from(actionRecords)
          .where(
            and(
              eq(actionRecords.botId, bot),
              inArray(actionRecords.command, [
                "echo coupe-990",
                "echo active-990",
              ]),
            ),
          )
      ).map((row) => row.command);
    const runLocally = localComputer();
    const { writes, restore } = keepRecordWrites();
    try {
      await put(asAdmin, setting, { value: false });
      await runLocally("echo coupe-990");
      expect(writes).toEqual([]);
      expect(await recorded()).toEqual([]);

      await put(asAdmin, setting, { value: true });
      await runLocally("echo active-990");
      expect(writes).toHaveLength(1);
      await Promise.all(writes);
      expect(await recorded()).toEqual(["echo active-990"]);
    } finally {
      restore();
    }
  });
});

describe("OpenTelemetry export", () => {
  test("audit rows reach an OTLP/HTTP collector tagged with openbot.surface", async () => {
    const received: string[] = [];
    const collector = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        received.push(
          `${new URL(request.url).pathname} ${await request.text()}`,
        );
        return new Response("{}");
      },
    });
    const { createOtelEventExporter } = await import("../src/telemetry/otel");
    const exporter = createOtelEventExporter({
      OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `http://127.0.0.1:${collector.port}/v1/logs`,
    });
    expect(exporter).toBeDefined();
    const remove = addAuditTap((event) => exporter?.emit(event));
    await recordAuditEvent(auditStore, {
      eventType: "computer.action_refused",
      targetType: "computer",
      targetId: bot,
      payload: { bot, tool: "computer_navigate" },
    });
    remove();
    await exporter?.shutdown();
    collector.stop(true);
    expect(received.length).toBeGreaterThan(0);
    expect(received[0]).toContain("/v1/logs");
    expect(received.join("")).toContain("openbot.surface");
    expect(received.join("")).toContain("computer.action_refused");
  });
});

describe("SCIM 2.0 through Better Auth", () => {
  const token = `scim-${suite}-${randomUUID()}`;
  let auth: ReturnType<typeof createAuth>;
  const scimEmail = `ent-scim-${suite}@acme.test`;
  const serviceEvents: AuditTapEvent[] = [];
  let stopWatching: () => void;

  beforeAll(() => {
    stopWatching = addAuditTap((event) => {
      if (event.eventType === "person.services_changed")
        serviceEvents.push(event);
    });
    process.env.SCIM_BEARER_TOKEN = token;
    auth = createAuth(
      {
        services: [`engineering-${suite}`],
        auth: {
          baseUrl: "http://127.0.0.1:3000",
          secret: "x".repeat(40),
          trustedOrigins: [],
          initialAdminEmails: [],
          allowedEmailDomains: [],
          allowedEmails: [],
          google: { clientId: "id", clientSecret: "secret" },
        },
        keyEncryptionKey: Buffer.alloc(32, 7).toString("base64"),
      } as unknown as DeploymentConfig,
      database,
      async () => false,
      auditStore,
    );
  });
  afterAll(() => {
    stopWatching();
    delete process.env.SCIM_BEARER_TOKEN;
  });

  const scim = (method: string, path: string, body?: unknown, bearer = token) =>
    auth.handler(
      new Request(`http://127.0.0.1:3000/api/auth/scim/v2${path}`, {
        method,
        headers: {
          authorization: `Bearer ${bearer}`,
          "content-type": "application/scim+json",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    );

  test("a wrong token is refused", async () => {
    expect((await scim("GET", "/Users", undefined, "wrong")).status).toBe(401);
  });

  test("provision, group, deprovision, reprovision", async () => {
    const created = await scim("POST", "/Users", {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
      userName: scimEmail,
      externalId: `ext-${suite}`,
      name: { givenName: "Scim", familyName: "Person" },
      emails: [{ value: scimEmail, primary: true, type: "work" }],
      active: true,
    });
    const createdBody = await created.json();
    expect(created.status, JSON.stringify(createdBody)).toBe(201);
    const [person] = await database
      .select()
      .from(users)
      .where(eq(users.email, scimEmail));
    expect(person).toBeDefined();

    const group = await scim("POST", "/Groups", {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:Group"],
      displayName: `engineering-${suite}`,
      members: [{ value: createdBody.id }],
    });
    expect(group.status, await group.clone().text()).toBe(201);
    const [grouped] = await database
      .select()
      .from(users)
      .where(eq(users.email, scimEmail));
    expect(grouped?.groups).toEqual([`engineering-${suite}`]);
    const changes = () =>
      database
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.eventType, "person.services_changed"),
            eq(auditEvents.targetId, person.id),
          ),
        );
    const [persisted] = await changes();
    const forPerson = () =>
      serviceEvents.filter((event) => event.targetId === person.id);
    expect(persisted.payload).toEqual({
      via: "SCIM",
      avant: [],
      apres: [`engineering-${suite}`],
    });
    expect(forPerson()).toEqual([
      expect.objectContaining({
        id: persisted.id,
        createdAt: persisted.createdAt,
        payload: persisted.payload,
        initiatorKind: "deployment",
      }),
    ]);

    // Si l'annuaire annule après avoir écrit les groupes, le registre et sa diffusion suivent.
    const adapter = (await auth.$context).adapter;
    const projection = scimOptions({
      database,
      initialAdminEmails: [],
      services: [`engineering-${suite}`],
    })?.projection;
    if (!projection) throw new Error("Projection SCIM absente");
    await expect(
      runWithTransaction(adapter, async () => {
        const scope = (await getCurrentDBAdapterAsyncLocalStorage()).getStore();
        if (!scope?.isTransactionActive)
          throw new Error("Transaction SCIM absente");
        await projection.reconcileUser(
          {
            provisioningDomainId: suite,
            userId: person.id,
            active: true,
            sources: [],
            grants: [],
          },
          { database: scope.adapter },
        );
        throw new Error("Annulation de la transaction de test");
      }),
    ).rejects.toThrow("Annulation de la transaction de test");
    expect(await changes()).toHaveLength(1);
    expect(forPerson()).toHaveLength(1);
    const ordinary = await scim("POST", "/Groups", {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:Group"],
      displayName: `lecteurs-${suite}`,
      members: [{ value: createdBody.id }],
    });
    expect(ordinary.status, await ordinary.clone().text()).toBe(201);
    expect(forPerson()).toHaveLength(1);
    expect(await changes()).toHaveLength(1);

    const deactivated = await scim("PATCH", `/Users/${createdBody.id}`, {
      schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
      Operations: [{ op: "replace", path: "active", value: false }],
    });
    expect(deactivated.status, await deactivated.clone().text()).toBe(200);
    const [denied] = await database
      .select()
      .from(revokedAccess)
      .where(eq(revokedAccess.email, scimEmail));
    expect(denied?.revokedBy).toBe("scim:directory");

    await scim("PATCH", `/Users/${createdBody.id}`, {
      schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
      Operations: [{ op: "replace", path: "active", value: true }],
    });
    const after = await database
      .select()
      .from(revokedAccess)
      .where(eq(revokedAccess.email, scimEmail));
    expect(after).toEqual([]);
  }, 30_000);
});
