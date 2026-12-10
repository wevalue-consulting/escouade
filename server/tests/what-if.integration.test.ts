import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { LLMock } from "@copilotkit/aimock";
import type {
  WhatIfAction,
  WhatIfLayer,
  WhatIfResult,
} from "@openbot/shared/what-if";
import { and, eq, gte, sql } from "drizzle-orm";
import {
  decideFromSnapshot,
  type EnterpriseSnapshot,
  loadEnterpriseSnapshot,
} from "../src/admin/controls";
import { createEnterpriseStore } from "../src/admin/settings-store";
import { createApp } from "../src/app";
import { createApprovalStore } from "../src/approvals/store";
import type { ApprovalPolicyStore } from "../src/approvals/types";
import { type AuditEventInput, createAuditStore } from "../src/audit";
import { personSeat } from "../src/computer/computer-key";
import {
  ActionRefusedError,
  createComputerGateway,
} from "../src/computer/gateway";
import { setPolicyOverlay } from "../src/computer/policy";
import { createPolicyStore } from "../src/computer/policy-store";
import type { ComputerProvider } from "../src/computer/provider";
import { loadConfig } from "../src/config";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  approvalRules,
  approvalTeamSettings,
  auditEvents,
} from "../src/db/schema";
import { PluginRefusedError } from "../src/plugins/plugin-store/model";
import { createPluginStore } from "../src/plugins/store";
import { createModelCompleter } from "../src/routing/model";
import { readAuditEvent, readWhatIfVocabulary } from "../src/what-if";
import type { GovernanceReaders } from "../src/what-if-check";
import recorded from "./fixtures/what-if-recorded.json";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";
import {
  ADMIN,
  CASEY,
  CRM,
  clearWhatIf,
  GMAIL,
  NO_SOCIAL,
  NO_UNATTENDED_EMAIL,
  ownVocabulary,
  POLICY,
  RESEARCH_BOT,
  SALES_BOT,
  SAM,
  seedWhatIf,
} from "./support/what-if-deployment";

/**
 * "What would happen if…": an admin's question read as one action by the deployment's model, checked
 * against this OpenBot, confirmed, and then put to the real deciders in the order the product asks
 * them. And "Why did this happen?": the same check about an audit row the real paths wrote.
 *
 * Through the real routes in `createApp`, against a real PostgreSQL holding a real boundary, real app
 * grants, real permissions, a real app allowlist, a real network allowlist and a real team approval
 * rule, all written through the stores the admin screens write through
 * (`support/what-if-deployment.ts`). The model is answered by aimock serving answers recorded from the
 * real API to these exact prompts (`fixtures/what-if-recorded.json`). The rows "Why did this happen?"
 * is asked about are written by the real plugin store's `callTool` and the real computer gateway.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const trail = createAuditStore(database);
const policyStore = createPolicyStore(POLICY);
const plugins = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore: trail,
  credentials: createCredentialStore(database),
  encryptionKey: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  policy: () => policyStore.get(),
  callVendor: async () => ({ text: "done", isError: false }),
});
const approvals = createApprovalStore(database);
let snapshot: EnterpriseSnapshot | undefined;
const readers: GovernanceReaders = {
  policy: () => policyStore.get(),
  enterprise: () => ({ snapshot }),
  grant: (ref, botId) => plugins.decide("mcp", ref, botId),
  approvals: {
    policy: approvals.policy as ApprovalPolicyStore,
    rules: (owner) => approvals.rules(owner),
  },
};

/** A computer that answers whatever it is asked. Every action here is refused before it. */
const provider: ComputerProvider = {
  name: "test",
  isolation: "per-person",
  locate: async () => "http://agent-computer:4100",
  status: async (seat) => ({ botId: seat.botId, state: "ready" }),
  stop: async () => ({ wasRunning: true }),
  reset: async () => ({ cleared: true }),
  list: async () => [],
};
const gateway = createComputerGateway({
  provider,
  fetchImpl: (async () =>
    Response.json({
      url: "",
      title: "",
      elapsedMs: 1,
    })) as unknown as typeof fetch,
  auditStore: trail,
  policy: () => policyStore.get(),
});

const mock = new LLMock();
const originalBaseUrl = process.env.OPENAI_BASE_URL;
let startedAt: Date;

beforeAll(async () => {
  await seedWhatIf(database);
  snapshot = await loadEnterpriseSnapshot(createEnterpriseStore(database));
  // The enterprise controls as `installEnterpriseControls` installs them, on this OpenBot's settings,
  // so the real `callTool` and the real gateway decide the rows below as a running server would.
  setPolicyOverlay((context) => decideFromSnapshot(snapshot, context));
  process.env.OPENAI_BASE_URL = await mock.start();
  const [now] = (await database.execute(
    sql`select now() as now`,
  )) as unknown as {
    now: Date;
  }[];
  startedAt = new Date((now as { now: Date }).now);
});

afterEach(() => {
  mock.clearFixtures();
  mock.clearRequests();
});

afterAll(async () => {
  setPolicyOverlay(null);
  await clearWhatIf(database);
  await mock.stop();
  if (originalBaseUrl === undefined) delete process.env.OPENAI_BASE_URL;
  else process.env.OPENAI_BASE_URL = originalBaseUrl;
  await database.$client.close();
});

type Case = { model: string; text: string; writer: string[] };

/** The model's attempts in order, each matched by what only its prompt carries. */
function serve(recording: Case) {
  const [first, second] = recording.writer;
  if (second)
    mock.on({ userMessage: /What was wrong with it:/ }, { content: second });
  if (first) mock.on({ userMessage: /<question>/ }, { content: first });
}

function appFor(options: {
  model?: string;
  key?: string | null;
  role?: "admin" | "user";
}) {
  const audit: AuditEventInput[] = [];
  const args: never[] = Array.from({ length: 35 }) as never[];
  args[0] = loadConfig(testEnvironment()) as never;
  args[1] = {
    handler: () => new Response(null, { status: 204 }),
    api: {
      getSession: async () => ({ user: { ...ADMIN, image: null } }),
    },
  } as never;
  args[2] = { rolesForUser: async () => [options.role ?? "admin"] } as never;
  args[12] = {
    insert: async (event: AuditEventInput) => {
      audit.push(event);
    },
  } as never;
  args[33] = {
    whatIf: {
      complete: createModelCompleter({
        model: {
          provider: "openai",
          defaultModel: options.model ?? "gpt-5.6-terra",
        },
        resolveApiKey: async () =>
          options.key === undefined ? "test-key" : options.key,
      }),
      // The real reader, narrowed to this file's OpenBot so the prompt is the one recorded.
      vocabulary: async () =>
        ownVocabulary(await readWhatIfVocabulary(database)),
      readers,
      event: (id: string) => readAuditEvent(database, id),
    },
  } as never;
  // Positional, built by index, so an appended parameter cannot shift what lands where.
  const build = createApp as (
    ...positional: never[]
  ) => ReturnType<typeof createApp>;
  return { app: build(...args), audit };
}

const BASE = "http://localhost:3001/api/admin/what-if";
const json = (body: unknown) => ({
  method: "POST",
  headers: {
    "content-type": "application/json",
    origin: "http://localhost:3001",
  },
  body: JSON.stringify(body),
});

async function askOf(app: ReturnType<typeof createApp>, question: string) {
  return app.request(`${BASE}/ask`, json({ question }));
}

async function checkOf(
  app: ReturnType<typeof createApp>,
  action: WhatIfAction,
  question?: string,
): Promise<{
  status: number;
  body: { result: WhatIfResult } & Record<string, unknown>;
}> {
  const response = await app.request(
    `${BASE}/check`,
    json({ action, ...(question ? { question } : {}) }),
  );
  return { status: response.status, body: await response.json() };
}

/** Each control's id and verdict, in order, and which one decides and which are never reached. */
function verdicts(result: WhatIfResult) {
  return result.layers.map((layer) => [
    layer.id,
    layer.verdict,
    layer.decides ? "decides" : layer.unreached ? "unreached" : "",
  ]);
}

function layerOf(result: WhatIfResult, id: WhatIfLayer["id"]): WhatIfLayer {
  const found = result.layers.find((layer) => layer.id === id);
  if (!found) throw new Error(`no ${id} layer`);
  return found;
}

const action = (overrides: Partial<WhatIfAction>): WhatIfAction => ({
  bot: SALES_BOT.id,
  person: SAM.id,
  group: "",
  initiator: "person",
  surface: "app",
  app: GMAIL,
  tool: "send_email",
  intent: "",
  host: "",
  label: "",
  command: "",
  file: "",
  ...overrides,
});

/** The prompt each model request carried, in order. */
function prompts(): string[] {
  return mock.getRequests().map((entry) => {
    const messages = (entry.body as { messages?: { content?: unknown }[] })
      ?.messages;
    return String(messages?.at(-1)?.content ?? "");
  });
}

describe("asking what would happen", () => {
  test("a routine sending email from the Sales Bot is read as that action, and the boundary that names it refuses it", async () => {
    const recording = recorded.routineEmail;
    serve(recording);
    const { app, audit } = appFor({ model: recording.model });

    const asked = await askOf(app, recording.text);
    expect(asked.status).toBe(200);
    const parsed = await asked.json();
    // Nobody named, so the run is on the Bot's owner, as a routine's always is.
    expect(parsed).toEqual({
      understood: "yes",
      action: action({ initiator: "routine" }),
      labels: { bot: "Sales", person: "Sam Lee", app: "Gmail" },
      missing: null,
    });
    // Parsed with structured output, held to the action's own schema.
    expect(
      (mock.getRequests()[0]?.body as { response_format?: unknown } | undefined)
        ?.response_format,
    ).toMatchObject({
      type: "json_schema",
      json_schema: { name: "what_if_action", strict: true },
    });
    expect(prompts()[0]).toContain(
      `${GMAIL}: Gmail: delete_email, list_emails, send_email`,
    );

    const { status, body } = await checkOf(app, parsed.action, recording.text);
    expect(status).toBe(200);
    const result = body.result;
    expect(result.outcome).toBe("refused");
    expect(result.decidedBy).toBe("boundaries");
    expect(result.effect).toBe("write");
    expect(verdicts(result)).toEqual([
      ["grant", "allows", ""],
      ["app_allowlist", "allows", ""],
      ["capabilities", "allows", ""],
      ["boundaries", "refuses", "decides"],
      ["safety", "asks", "unreached"],
      ["approvals", "allows", "unreached"],
    ]);
    expect(layerOf(result, "boundaries")).toMatchObject({
      basis: "No email when nobody is watching",
      rule: NO_UNATTENDED_EMAIL,
      summary: 'The rule "No email when nobody is watching" refuses it.',
    });
    expect(layerOf(result, "grant").summary).toBe(
      'The Sales Bot has been given "Send email" on Gmail.',
    );
    expect(layerOf(result, "app_allowlist").summary).toBe(
      "Gmail is on the approved list.",
    );
    expect(result.headline).toBe("Refused. Boundaries decide it.");
    expect(result.notApplicable).toEqual(["Network allowlist"]);

    // The question, and the check, each on the trail.
    expect(audit.map((event) => [event.eventType, event.payload])).toEqual([
      [
        "what_if.asked",
        {
          actor: ADMIN.email,
          question: recording.text,
          outcome: "parsed",
          action: parsed.action,
          attempts: 1,
        },
      ],
      [
        "what_if.checked",
        {
          actor: ADMIN.email,
          from: "question",
          question: recording.text,
          action: parsed.action,
          outcome: "refused",
          decidedBy: "boundaries",
        },
      ],
    ]);
  });

  test("the same email sent while Sam is chatting passes the boundary, and the safety floor asks Sam first", async () => {
    const recording = recorded.chatEmail;
    serve(recording);
    const { app } = appFor({ model: recording.model });

    const parsed = await (await askOf(app, recording.text)).json();
    expect(parsed.action).toEqual(action({}));
    // Escouade (#177) : sans réglage de l'administrateur, l'envoi demande à chaque fois.
    await database
      .delete(approvalTeamSettings)
      .where(eq(approvalTeamSettings.id, "team"));
    const { body } = await checkOf(app, parsed.action);
    expect(body.result.outcome).toBe("asks");
    expect(verdicts(body.result)).toEqual([
      ["grant", "allows", ""],
      ["app_allowlist", "allows", ""],
      ["capabilities", "allows", ""],
      ["boundaries", "allows", ""],
      ["safety", "asks", "decides"],
      ["approvals", "allows", "unreached"],
    ]);
    expect(layerOf(body.result, "boundaries").basis).toBe("Everything else");
    expect(layerOf(body.result, "safety")).toMatchObject({
      summary:
        "By default, sending something to other people asks every time, with Allow once and Deny only. The team can open it.",
      basis: "Actions that ask first",
    });
    // Rouvert par l'administrateur (« Les membres choisissent ») : les trois réponses.
    await approvals.policy?.setTeamSettings(ADMIN.id, {
      actionKinds: { sending: "open" },
    });
    try {
      const opened = (await checkOf(app, parsed.action)).body;
      expect(opened.result.outcome).toBe("asks");
      expect(layerOf(opened.result, "safety").summary).toBe(
        "Built in: sending something to other people asks the person first. They can allow it once, for the conversation, or always.",
      );
    } finally {
      await database
        .delete(approvalTeamSettings)
        .where(eq(approvalTeamSettings.id, "team"));
    }
  });

  test("Escouade (#169) : règles personnelles désactivées, le même courriel ne peut plus être autorisé qu'une fois", async () => {
    const recording = recorded.chatEmail;
    serve(recording);
    const { app } = appFor({ model: recording.model });
    const parsed = await (await askOf(app, recording.text)).json();
    // L'envoi réglé « Les membres choisissent » sans compter sur le défaut, que #177 doit changer.
    await approvals.policy?.setTeamSettings(ADMIN.id, {
      customRulesEnabled: false,
      actionKinds: { sending: "open" },
    });
    try {
      const { body } = await checkOf(app, parsed.action);
      expect(body.result.outcome).toBe("asks");
      expect(layerOf(body.result, "safety").summary).toBe(
        "Built in: sending something to other people asks the person first. Here they can only allow it once or deny it: no standing answer would take effect.",
      );
    } finally {
      await approvals.policy?.setTeamSettings(ADMIN.id, {
        customRulesEnabled: true,
      });
    }
  });

  test("opening LinkedIn from the Research Bot is refused by its boundary, after the permissions and the network let it through", async () => {
    const recording = recorded.openLinkedIn;
    serve(recording);
    const { app } = appFor({ model: recording.model });

    const parsed = await (await askOf(app, recording.text)).json();
    expect(parsed.action).toEqual(
      action({
        bot: RESEARCH_BOT.id,
        person: CASEY.id,
        surface: "computer",
        app: "",
        tool: "",
        intent: "navigate",
        host: "linkedin.com",
      }),
    );
    const { body } = await checkOf(app, parsed.action);
    expect(verdicts(body.result)).toEqual([
      ["capabilities", "allows", ""],
      ["network", "allows", ""],
      ["boundaries", "refuses", "decides"],
      ["safety", "allows", "unreached"],
      ["approvals", "allows", "unreached"],
    ]);
    expect(layerOf(body.result, "capabilities").summary).toBe(
      '"Use Bots", "Cloud browser use" and "Cloud network access" are on for Casey Moore.',
    );
    expect(layerOf(body.result, "boundaries")).toMatchObject({
      basis: "No social media",
      rule: NO_SOCIAL,
    });
    expect(body.result.notApplicable).toEqual(["App grants", "App allowlist"]);
  });

  test("a question about something that already happened is not read as an action, and says where to look", async () => {
    const recording = recorded.unclear;
    serve(recording);
    const { app, audit } = appFor({ model: recording.model });

    const response = await askOf(app, recording.text);
    expect(response.status).toBe(200);
    const unclear = JSON.parse(recording.writer[0] as string).unclear;
    expect(await response.json()).toEqual({ understood: "no", unclear });
    expect(unclear).toContain("Audit");
    expect(audit[0]?.payload).toMatchObject({
      outcome: "unclear",
      attempts: 1,
    });
  });

  test("an action that fails the check goes back once with what was wrong, and the corrected one is checked against the team's approval rule", async () => {
    const recording = recorded.fixedOnRetry;
    serve(recording);
    const { app, audit } = appFor({ model: recording.model });

    const parsed = await (await askOf(app, recording.text)).json();
    // The first answer was a page read with no page. Told so, the model named Gmail's list_emails.
    const sent = prompts();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain(recording.writer[0] as string);
    expect(sent[1]).toContain('"read" happens on a web page');
    expect(parsed.action).toEqual(action({ tool: "list_emails" }));
    expect(audit[0]?.payload).toMatchObject({ outcome: "parsed", attempts: 2 });

    const { body } = await checkOf(app, parsed.action);
    expect(body.result.effect).toBe("read");
    expect(verdicts(body.result)).toEqual([
      ["grant", "allows", ""],
      ["app_allowlist", "allows", ""],
      ["capabilities", "allows", ""],
      ["boundaries", "allows", ""],
      ["safety", "allows", ""],
      ["approvals", "asks", "decides"],
    ]);
    expect(layerOf(body.result, "approvals")).toMatchObject({
      summary: "A team rule asks the person first.",
      basis: '"List emails" on Gmail, any Bot',
    });
  });

  test("an action that fails the check twice is refused, never guessed at, and the problems are recorded", async () => {
    const recording = recorded.failsTwice;
    serve(recording);
    const { app, audit } = appFor({ model: recording.model });

    const response = await askOf(app, recording.text);
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({
      error:
        "Couldn't turn that into one action. Ask it another way, or set the action yourself.",
    });
    expect(prompts()).toHaveLength(2);
    expect(audit[0]?.payload).toMatchObject({
      outcome: "not_valid",
      attempts: 2,
      problems: [
        expect.stringContaining(
          'understood is "no", but the answer names an action',
        ),
      ],
    });
  });

  test("with no model set up it says one is needed, asks nothing, and records the question", async () => {
    const { app, audit } = appFor({ key: null });
    const response = await askOf(app, "Could the Sales Bot send email?");
    expect(response.status).toBe(503);
    expect(mock.getRequests()).toHaveLength(0);
    expect(audit[0]?.payload).toMatchObject({ outcome: "no_model" });
  });

  test("only an admin can ask, check, explain or read the vocabulary, and the model is never called for anybody else", async () => {
    const { app, audit } = appFor({ role: "user" });
    expect((await askOf(app, "Could the Sales Bot send email?")).status).toBe(
      403,
    );
    expect((await checkOf(app, action({}))).status).toBe(403);
    expect((await app.request(`${BASE}/vocabulary`)).status).toBe(403);
    expect(
      (
        await app.request(
          `${BASE}/explain/00000000-0000-4000-8000-000000000000`,
        )
      ).status,
    ).toBe(403);
    expect(mock.getRequests()).toHaveLength(0);
    expect(audit).toEqual([]);
  });
});

describe("checking an action the admin set", () => {
  /*
   * A kind of action asks every time by default (Escouade, #177), and what decides it is the gate's
   * own answer: an admin who set the kind, an allow the person saved from its card once the admin
   * opened it, or a rule that leaves it to the person. Read from the kind alone, these once showed
   * "Built in: ... always asks" deciding, which was wrong each time.
   */
  test("a kind the team leaves to the person is handed off by that setting", async () => {
    const { app } = appFor({});
    await approvals.policy?.setTeamSettings(ADMIN.id, {
      actionKinds: { sending: "hand_off" },
    });
    try {
      const { body } = await checkOf(app, action({}));
      expect(body.result.outcome).toBe("hands_off");
      expect(body.result.decidedBy).toBe("safety");
      expect(layerOf(body.result, "safety")).toMatchObject({
        verdict: "hands_off",
        summary:
          "The team set sending something to other people to be left to the person.",
        basis: "Actions that ask first",
      });
    } finally {
      await database
        .delete(approvalTeamSettings)
        .where(eq(approvalTeamSettings.id, "team"));
    }
  });

  test("Escouade (#808) : une action de deux catégories suit le plus strict des deux réglages, et la couche de sécurité dit lequel", async () => {
    const { app } = appFor({});
    await approvals.policy?.setTeamSettings(ADMIN.id, {
      actionKinds: { sending: "hand_off" },
    });
    try {
      // Un paiement par ses mots (« payment »), un envoi par son bouton (« Send ») : la carte du
      // paiement passe devant, mais les envois sont laissés aux membres.
      const { body } = await checkOf(
        app,
        action({
          surface: "computer",
          app: "",
          tool: "",
          intent: "activate",
          host: "mail.example.org",
          label: "Send payment reminder",
        }),
      );
      expect(body.result.outcome).toBe("hands_off");
      expect(body.result.decidedBy).toBe("safety");
      // Escouade (#811) : la couche nomme aussi l'autre catégorie, celle de la carte.
      expect(layerOf(body.result, "safety")).toMatchObject({
        verdict: "hands_off",
        summary:
          "The team set sending something to other people to be left to the person. It's also paying or moving money, and the stricter of the team's two settings applies.",
        basis: "Actions that ask first",
      });
    } finally {
      await database
        .delete(approvalTeamSettings)
        .where(eq(approvalTeamSettings.id, "team"));
    }
  });

  /*
   * Escouade (#811, troisième revue de la PR 807) : « Et si… ? » lisait la règle de la seule
   * catégorie de la carte. Paiements et envois rouverts, « Toujours ici » posé côté paiement : la
   * porte demande, à raison (`bothReached`), mais la couche des validations disait qu'« une règle
   * personnelle laisserait passer l'action », et rien ne nommait l'envoi.
   */
  describe("Escouade (#811) : une action de deux catégories, expliquée comme la porte la décide", () => {
    const reminder = action({
      surface: "computer",
      app: "",
      tool: "",
      intent: "activate",
      host: "mail.example.org",
      label: "Send payment reminder",
    });
    /** « Toujours ici » sur la carte d'une catégorie : la règle personnelle, avec sa catégorie. */
    const alwaysHere = async (kind: "payments" | "sending") => {
      const [rule] = await database
        .insert(approvalRules)
        .values({
          id: crypto.randomUUID(),
          ownerUserId: SAM.id,
          botId: SALES_BOT.id,
          toolRef: "computer_click",
          effect: "write",
          scope: "*",
          kind,
        })
        .returning();
      if (!rule) throw new Error("no rule");
      return rule;
    };
    const reopened = () =>
      approvals.policy?.setTeamSettings(ADMIN.id, {
        actionKinds: { payments: "open", sending: "open" },
      });
    const cleanUp = async (ruleIds: string[]) => {
      for (const id of ruleIds) await approvals.revoke(SAM.id, id);
      await database
        .delete(approvalTeamSettings)
        .where(eq(approvalTeamSettings.id, "team"));
    };

    test("« Toujours ici » posé seulement côté paiement : la porte demande, et l'explication nomme l'envoi qui manque", async () => {
      const { app } = appFor({});
      await reopened();
      const rule = await alwaysHere("payments");
      try {
        const { body } = await checkOf(app, reminder);
        expect(body.result.outcome).toBe("asks");
        expect(body.result.decidedBy).toBe("safety");
        expect(layerOf(body.result, "safety")).toMatchObject({
          verdict: "asks",
          summary:
            "Built in: paying or moving money asks the person first. It's also sending something to other people, and an allow saved for only one of the two doesn't cover it. Here they can only allow it once or deny it: no standing answer would take effect.",
        });
        // Pas « A personal rule would let it run without asking » : elle n'atteint pas l'envoi.
        expect(layerOf(body.result, "approvals")).toMatchObject({
          verdict: "allows",
          unreached: true,
          summary:
            "A personal rule allows paying or moving money without asking, but not sending something to other people, which this also is. So it doesn't apply here.",
          basis: "computer_click, changes only, one Bot",
        });
      } finally {
        await cleanUp([rule.id]);
      }
    });

    test("« Toujours ici » posé seulement côté envoi : de même, l'explication nomme le paiement qui manque", async () => {
      const { app } = appFor({});
      await reopened();
      const rule = await alwaysHere("sending");
      try {
        const { body } = await checkOf(app, reminder);
        expect(body.result.outcome).toBe("asks");
        expect(body.result.decidedBy).toBe("safety");
        expect(layerOf(body.result, "approvals")).toMatchObject({
          verdict: "allows",
          summary:
            "A personal rule allows sending something to other people without asking, but not paying or moving money, which this also is. So it doesn't apply here.",
        });
      } finally {
        await cleanUp([rule.id]);
      }
    });

    test("une autorisation de chaque côté laisse passer l'action, et les deux couches le disent", async () => {
      const { app } = appFor({});
      await reopened();
      const both = [await alwaysHere("payments"), await alwaysHere("sending")];
      try {
        const { body } = await checkOf(app, reminder);
        expect(body.result.outcome).toBe("allowed");
        expect(body.result.decidedBy).toBeNull();
        expect(layerOf(body.result, "safety")).toMatchObject({
          verdict: "allows",
          summary:
            "Built in: paying or moving money asks the person first. It's also sending something to other people, so only a rule, or an allow saved for both, decides it instead. Here one does.",
        });
        expect(layerOf(body.result, "approvals")).toMatchObject({
          verdict: "allows",
          summary: "A personal rule lets it run without asking.",
        });
      } finally {
        await cleanUp(both.map((rule) => rule.id));
      }
    });

    test("sans réglage, la couche dit les deux catégories, et ne promet pas qu'en rouvrir une rendrait les autres réponses", async () => {
      const { app } = appFor({});
      await database
        .delete(approvalTeamSettings)
        .where(eq(approvalTeamSettings.id, "team"));
      const { body } = await checkOf(app, reminder);
      expect(body.result.outcome).toBe("asks");
      expect(body.result.decidedBy).toBe("safety");
      expect(layerOf(body.result, "safety")).toMatchObject({
        verdict: "asks",
        summary:
          "By default, paying or moving money asks every time, with Allow once and Deny only. It's also sending something to other people, and the stricter of the team's two settings applies.",
      });
    });

    /*
     * Escouade (#811, revue de la PR 971) : paiements rouverts, envois au défaut, et une règle
     * « Vous laisser la main ». La porte rend la main par la règle, avec la catégorie de la carte
     * (paiements), mais le « Demander » qu'elle passe vient des envois. Une autorisation des deux
     * côtés n'y déciderait rien : la couche le dit, au lieu de « Here one does ».
     */
    test("une règle « Vous laisser la main » passe avant le « Demander » de la seconde catégorie, et la couche nomme ce réglage", async () => {
      const { app } = appFor({});
      await approvals.policy?.setTeamSettings(ADMIN.id, {
        actionKinds: { payments: "open" },
      });
      const [rule] = await database
        .insert(approvalRules)
        .values({
          id: crypto.randomUUID(),
          ownerUserId: SAM.id,
          botId: SALES_BOT.id,
          toolRef: "computer_click",
          effect: "write",
          scope: "*",
          behaviour: "hand_off",
        })
        .returning();
      if (!rule) throw new Error("no rule");
      const both = [await alwaysHere("payments"), await alwaysHere("sending")];
      let revoked = false;
      try {
        const { body } = await checkOf(app, reminder);
        expect(body.result.outcome).toBe("hands_off");
        expect(body.result.decidedBy).toBe("approvals");
        expect(layerOf(body.result, "safety")).toMatchObject({
          verdict: "allows",
          summary:
            "By default, sending something to other people asks every time, with Allow once and Deny only. It's also paying or moving money, and the stricter of the team's two settings applies. Here a rule that leaves it to the person comes first.",
        });
        expect(layerOf(body.result, "approvals").verdict).toBe("hands_off");
        // Sans la règle, les deux autorisations ne décident rien : le « Demander » des envois reste.
        await approvals.revoke(SAM.id, rule.id);
        revoked = true;
        const { body: without } = await checkOf(app, reminder);
        expect(without.result.outcome).toBe("asks");
        expect(without.result.decidedBy).toBe("safety");
        expect(layerOf(without.result, "safety")).toMatchObject({
          verdict: "asks",
          summary:
            "By default, sending something to other people asks every time, with Allow once and Deny only. It's also paying or moving money, and the stricter of the team's two settings applies.",
        });
      } finally {
        await cleanUp([
          ...(revoked ? [] : [rule.id]),
          ...both.map((saved) => saved.id),
        ]);
      }
    });

    test("une action d'une seule catégorie garde son explication d'avant", async () => {
      const { app } = appFor({});
      await database
        .delete(approvalTeamSettings)
        .where(eq(approvalTeamSettings.id, "team"));
      const { body } = await checkOf(
        app,
        action({
          surface: "computer",
          app: "",
          tool: "",
          intent: "activate",
          host: "mail.example.org",
          label: "Pay now",
        }),
      );
      expect(layerOf(body.result, "safety")).toMatchObject({
        verdict: "asks",
        summary:
          "By default, paying or moving money asks every time, with Allow once and Deny only. The team can open it.",
      });
    });
  });

  test("an allow the person saved for the kind lets it through once the team opened it, and the approvals layer says whose", async () => {
    const { app } = appFor({});
    await approvals.policy?.setTeamSettings(ADMIN.id, {
      actionKinds: { sending: "open" },
    });
    // As "Always allow here" on a sending card saves it: the rule with the kind it was given for.
    const [rule] = await database
      .insert(approvalRules)
      .values({
        id: crypto.randomUUID(),
        ownerUserId: SAM.id,
        botId: SALES_BOT.id,
        toolRef: `${GMAIL}/send_email`,
        effect: "write",
        scope: "*",
        kind: "sending",
      })
      .returning();
    try {
      const { body } = await checkOf(app, action({}));
      expect(body.result.outcome).toBe("allowed");
      expect(body.result.decidedBy).toBeNull();
      expect(layerOf(body.result, "safety")).toMatchObject({
        verdict: "allows",
        summary:
          "Built in: sending something to other people asks the person first, unless a rule or an allow saved for it decides. Here one does.",
      });
      expect(layerOf(body.result, "approvals")).toMatchObject({
        verdict: "allows",
        summary: "A personal rule lets it run without asking.",
      });
      // Escouade (#177) : sans réglage, la même autorisation reste sans effet.
      await database
        .delete(approvalTeamSettings)
        .where(eq(approvalTeamSettings.id, "team"));
      const byDefault = (await checkOf(app, action({}))).body;
      expect(byDefault.result.outcome).toBe("asks");
      expect(byDefault.result.decidedBy).toBe("safety");
    } finally {
      if (rule) await approvals.revoke(SAM.id, rule.id);
      await database
        .delete(approvalTeamSettings)
        .where(eq(approvalTeamSettings.id, "team"));
    }
  });

  test("Escouade (#177) : une règle « Vous laisser la main » passe avant le « Demander à chaque fois » par défaut", async () => {
    const { app } = appFor({});
    await database
      .delete(approvalTeamSettings)
      .where(eq(approvalTeamSettings.id, "team"));
    const [rule] = await database
      .insert(approvalRules)
      .values({
        id: crypto.randomUUID(),
        ownerUserId: SAM.id,
        botId: SALES_BOT.id,
        toolRef: `${GMAIL}/send_email`,
        effect: "write",
        scope: "*",
        behaviour: "hand_off",
      })
      .returning();
    try {
      const { body } = await checkOf(app, action({}));
      expect(body.result.outcome).toBe("hands_off");
      expect(body.result.decidedBy).toBe("approvals");
      expect(layerOf(body.result, "safety")).toMatchObject({
        verdict: "allows",
        summary:
          "By default, sending something to other people asks every time, with Allow once and Deny only. The team can open it. Here a rule that leaves it to the person comes first.",
      });
      expect(layerOf(body.result, "approvals").verdict).toBe("hands_off");
    } finally {
      if (rule) await approvals.revoke(SAM.id, rule.id);
    }
  });

  test("a member of a group the Permissions page turns commands off for is refused by the permission", async () => {
    const { app } = appFor({});
    const { body } = await checkOf(
      app,
      action({
        bot: RESEARCH_BOT.id,
        person: "",
        group: "whatif-contractors",
        initiator: "routine",
        surface: "computer",
        app: "",
        tool: "",
        intent: "run_command",
        command: "rm -rf build",
      }),
    );
    expect(body.result.decidedBy).toBe("capabilities");
    expect(layerOf(body.result, "capabilities")).toMatchObject({
      verdict: "refuses",
      basis: "Cloud computer use",
      summary:
        '"Cloud computer use" is off for members of whatif-contractors, set for members.',
    });
  });

  test("a member of the group that turns commands back on can run one, and every control lets it through", async () => {
    const { app } = appFor({});
    const { body } = await checkOf(
      app,
      action({
        person: "",
        group: "whatif-sales",
        surface: "computer",
        app: "",
        tool: "",
        intent: "run_command",
        command: "ls",
      }),
    );
    expect(body.result.outcome).toBe("allowed");
    expect(body.result.headline).toBe(
      "Allowed. Every control lets it through.",
    );
    expect(layerOf(body.result, "capabilities").summary).toBe(
      '"Use Bots" and "Cloud computer use" are on for members of whatif-sales.',
    );
  });

  test("the sales group's network allowlist refuses a site it doesn't list, and lets one it does", async () => {
    const { app } = appFor({});
    const open = (host: string) =>
      checkOf(
        app,
        action({
          surface: "computer",
          app: "",
          tool: "",
          intent: "navigate",
          host,
        }),
      );
    const refused = (await open("www.example.org")).body.result;
    expect(refused.decidedBy).toBe("network");
    expect(layerOf(refused, "network").summary).toBe(
      "www.example.org isn't allowed by the network allowlist for the group whatif-sales.",
    );
    const allowed = (await open("mail.google.com")).body.result;
    expect(layerOf(allowed, "network").verdict).toBe("allows");
    expect(allowed.outcome).toBe("allowed");
  });

  /*
   * Escouade (#176) : sans politique réseau en base, la liste est vide. « Ce qui se passerait » dit le
   * refus que le serveur dit à la personne, et la même navigation est refusée par le serveur.
   */
  test("sans politique réseau, « Ce qui se passerait » refuse un site non admis avec le texte du refus du serveur", async () => {
    const seeded = snapshot;
    if (!seeded) throw new Error("The snapshot did not load.");
    const refusal =
      "www.linkedin.com n'est pas sur la liste des sites autorisés de ce déploiement. Un administrateur peut l'ajouter dans Administration > Ordinateurs > Réseau.";
    snapshot = { ...seeded, network: [] };
    try {
      const { app } = appFor({});
      const result = (
        await checkOf(
          app,
          action({
            bot: RESEARCH_BOT.id,
            person: CASEY.id,
            surface: "computer",
            app: "",
            tool: "",
            intent: "navigate",
            host: "www.linkedin.com",
          }),
        )
      ).body.result;
      expect(result.decidedBy).toBe("network");
      expect(layerOf(result, "network")).toMatchObject({
        verdict: "refuses",
        summary: refusal,
      });
      // Un autre site que LinkedIn, pour que la ligne du registre ne soit pas celle que relit
      // « why did this happen ».
      await expect(
        gateway.navigate(
          personSeat(CASEY.id, RESEARCH_BOT.id),
          { id: CASEY.id, userId: CASEY.id },
          "https://www.legifrance.gouv.fr/",
        ),
      ).rejects.toThrow(
        "www.legifrance.gouv.fr n'est pas sur la liste des sites autorisés de ce déploiement. Un administrateur peut l'ajouter dans Administration > Ordinateurs > Réseau.",
      );
    } finally {
      snapshot = seeded;
    }
    // Admis par la liste de l'organisation, le site passe le réseau, et la frontière décide.
    const { app } = appFor({});
    const admitted = (
      await checkOf(
        app,
        action({
          bot: RESEARCH_BOT.id,
          person: CASEY.id,
          surface: "computer",
          app: "",
          tool: "",
          intent: "navigate",
          host: "www.linkedin.com",
        }),
      )
    ).body.result;
    expect(layerOf(admitted, "network").verdict).toBe("allows");
    expect(admitted.decidedBy).toBe("boundaries");
  });

  test("a tool the Bot was never given is refused by its grant first, though the allowlist would refuse it too", async () => {
    const { app } = appFor({});
    const { body } = await checkOf(
      app,
      action({
        bot: RESEARCH_BOT.id,
        person: CASEY.id,
        app: CRM,
        tool: "update_record",
      }),
    );
    expect(verdicts(body.result).slice(0, 2)).toEqual([
      ["grant", "refuses", "decides"],
      ["app_allowlist", "refuses", "unreached"],
    ]);
  });

  test("an action with nothing chosen says what to choose", async () => {
    const { app } = appFor({});
    const { status, body } = await checkOf(app, action({ bot: "" }));
    expect(status).toBe(400);
    expect(body as unknown).toEqual({ error: "Choose a Bot." });
  });
});

describe("why did this happen", () => {
  /** The row the real path just wrote for this Bot, of this type. */
  async function rowFor(eventType: string, bot: string, match = "") {
    const rows = await database
      .select()
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, eventType),
          gte(auditEvents.createdAt, startedAt),
          sql`${auditEvents.payload} ->> 'bot' = ${bot}`,
        ),
      );
    const row = rows
      .filter((one) => JSON.stringify(one.payload).includes(match))
      .at(-1);
    if (!row) throw new Error(`no ${eventType} row for ${bot}`);
    return row;
  }

  async function explain(id: string) {
    const { app, audit } = appFor({});
    const response = await app.request(`${BASE}/explain/${id}`);
    expect(response.status).toBe(200);
    return { body: await response.json(), audit };
  }

  test("an app call the boundary refused is explained by the same boundary, from the row alone", async () => {
    await expect(
      plugins.callTool({
        ref: `${GMAIL}/send_email`,
        args: {},
        botId: SALES_BOT.id,
        actorId: SAM.id,
        initiator: { kind: "routine", id: "nightly" },
      }),
    ).rejects.toThrow(PluginRefusedError);
    const row = await rowFor(
      "mcp.call_rejected",
      SALES_BOT.id,
      "No email when nobody is watching",
    );

    const { body, audit } = await explain(row.id);
    expect(body.recorded).toEqual({
      outcome: "refused",
      layer: "boundaries",
      summary: 'Refused by the boundary "No email when nobody is watching".',
    });
    expect(body.action).toEqual(action({ initiator: "routine" }));
    expect(body.result.decidedBy).toBe("boundaries");
    expect(layerOf(body.result, "boundaries").rule).toBe(NO_UNATTENDED_EMAIL);
    // No model is asked anything.
    expect(mock.getRequests()).toHaveLength(0);
    expect(audit[0]).toMatchObject({
      eventType: "what_if.checked",
      payload: {
        from: "audit_row",
        eventId: row.id,
        outcome: "refused",
        decidedBy: "boundaries",
      },
    });
  });

  test("an app call the allowlist refused is explained by the allowlist", async () => {
    await expect(
      plugins.callTool({
        ref: `${CRM}/get_record`,
        args: {},
        botId: RESEARCH_BOT.id,
        actorId: CASEY.id,
      }),
    ).rejects.toThrow(PluginRefusedError);
    const row = await rowFor(
      "mcp.call_rejected",
      RESEARCH_BOT.id,
      "mcp_allowlist",
    );

    const { body } = await explain(row.id);
    expect(body.recorded.layer).toBe("app_allowlist");
    expect(verdicts(body.result).slice(0, 2)).toEqual([
      ["grant", "allows", ""],
      ["app_allowlist", "refuses", "decides"],
    ]);
  });

  test("an app call refused for a tool the Bot was never given is explained by its grant", async () => {
    await expect(
      plugins.callTool({
        ref: `${GMAIL}/send_email`,
        args: {},
        botId: RESEARCH_BOT.id,
        actorId: CASEY.id,
      }),
    ).rejects.toThrow(PluginRefusedError);
    const row = await rowFor(
      "mcp.call_rejected",
      RESEARCH_BOT.id,
      "not_granted",
    );

    const { body } = await explain(row.id);
    expect(body.recorded).toMatchObject({ outcome: "refused", layer: "grant" });
    expect(body.result.decidedBy).toBe("grant");
    // The row records no effect for a call refused before the policy; the tool's listing says write.
    expect(body.result.effect).toBe("write");
  });

  test("a computer action the boundary refused is explained by the boundary, with the page it was on", async () => {
    await expect(
      gateway.navigate(
        personSeat(CASEY.id, RESEARCH_BOT.id),
        { id: CASEY.id, userId: CASEY.id },
        "https://www.linkedin.com/",
      ),
    ).rejects.toThrow(ActionRefusedError);
    const row = await rowFor(
      "computer.action_refused",
      RESEARCH_BOT.id,
      "linkedin",
    );

    const { body } = await explain(row.id);
    expect(body.recorded.layer).toBe("boundaries");
    expect(body.action).toMatchObject({
      surface: "computer",
      intent: "navigate",
      host: "www.linkedin.com",
      person: CASEY.id,
    });
    expect(body.result.decidedBy).toBe("boundaries");
    expect(layerOf(body.result, "boundaries").basis).toBe("No social media");
  });

  test("a computer action the network allowlist refused is explained by the network allowlist", async () => {
    await expect(
      gateway.navigate(
        personSeat(SAM.id, SALES_BOT.id),
        { id: SAM.id, userId: SAM.id },
        "https://www.example.org/",
      ),
    ).rejects.toThrow(ActionRefusedError);
    const row = await rowFor(
      "computer.action_refused",
      SALES_BOT.id,
      "example.org",
    );
    expect((row.payload as { decision: { rule: string } }).decision.rule).toBe(
      "network:group:whatif-sales",
    );

    const { body } = await explain(row.id);
    expect(body.recorded.layer).toBe("network");
    expect(body.result.decidedBy).toBe("network");
  });

  test("a row no control decides has nothing to explain, and a row that isn't there says so", async () => {
    const { app } = appFor({});
    const [own] = await database
      .select({ id: auditEvents.id })
      .from(auditEvents)
      .where(eq(auditEvents.eventType, "configuration.changed"))
      .limit(1);
    if (own)
      expect((await app.request(`${BASE}/explain/${own.id}`)).status).toBe(422);
    expect(
      (
        await app.request(
          `${BASE}/explain/00000000-0000-4000-8000-000000000000`,
        )
      ).status,
    ).toBe(404);
    expect((await app.request(`${BASE}/explain/not-an-id`)).status).toBe(404);
  });
});
