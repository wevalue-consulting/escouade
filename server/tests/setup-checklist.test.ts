import {
  afterAll,
  beforeAll,
  describe,
  expect,
  jest,
  setSystemTime,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sectionOf } from "../../tests/support/guide-section";
import { reservePort } from "../../tests/support/reserved-port";
import { createApp } from "../src/app";
import { withPersonBrowsers } from "../src/browser/host";
import { withPolicyPushOnWake } from "../src/computer/policy-network";
import { createComputerProvider } from "../src/computer/provider";
import { loadConfig } from "../src/config";
import type { CredentialStatus } from "../src/credentials";
import type { ModelCheckOutcome } from "../src/model-availability-check";
import {
  ANSWER_KEPT_MS,
  createSetupSources,
  modelKeyOf,
  modelVerdict,
  RECHECK_INTERVAL_MS,
  type SetupChecklist,
  type SetupFacts,
  type SetupRow,
  type SetupSources,
  setupRows,
} from "../src/setup/checklist";
import {
  createComputerCheck,
  RELEASE_AFTER_MS,
} from "../src/setup/computer-check";
import { testEnvironment } from "./support/environment";

/**
 * The setup checklist onboarding's "Check your setup" step draws: one row for each thing the
 * deployment depends on.
 *
 * What is pinned here is what the screen promises. The rows follow the server's own configuration,
 * an admin is told how to close each gap, a member is told only that it works or that their admin
 * sets it up, and no response ever carries a secret, whoever asks.
 */

const PRODUCT = "OpenBot";

const READY: SetupFacts = {
  model: {
    provider: "openai",
    source: "environment",
    verdict: "available",
    model: "gpt-5.6-terra",
  },
  computer: true,
  computerStatus: "ready",
  apps: { configured: true, provider: "composio" },
  chat: true,
};

const UNSET: SetupFacts = {
  model: {
    provider: "openai",
    source: null,
    verdict: "not_checked",
    model: "gpt-5.6-terra",
  },
  computer: false,
  apps: { configured: false, provider: "composio" },
  chat: false,
};

/** Une réponse du fournisseur qui n'a pas pu être lue : la clé reste « pas encore vérifiée ». */
const UNREADABLE: ModelCheckOutcome = {
  kind: "warning",
  line: {
    type: "model-check-unreadable",
    provider: "openai",
    model: "gpt-5.6-terra",
    fix: "often temporary",
  },
};

const row = (rows: SetupRow[], id: SetupRow["id"]) => {
  const found = rows.find((candidate) => candidate.id === id);
  if (!found) throw new Error(`no ${id} row`);
  return found;
};

describe("setup rows", () => {
  test("everything set reads Ready, with nothing to fix", () => {
    const rows = setupRows(READY, { productName: PRODUCT, audience: "admin" });

    expect(rows.map((candidate) => candidate.id)).toEqual([
      "model",
      "computer",
      "apps",
      "chat",
    ]);
    for (const candidate of rows) {
      expect(candidate.status).toBe("ready");
      expect(candidate.ready).toBe(true);
      expect(candidate.fix).toBeNull();
    }
  });

  test("seul le modèle est requis", () => {
    const rows = setupRows(READY, { productName: PRODUCT, audience: "admin" });
    expect(
      rows.filter((candidate) => candidate.required).map((c) => c.id),
    ).toEqual(["model"]);
  });

  test("an admin is told what each gap costs and how to close it", () => {
    const rows = setupRows(UNSET, { productName: PRODUCT, audience: "admin" });

    const model = row(rows, "model");
    expect(model.ready).toBe(false);
    expect(model.detail).toBe("Without a model key, OpenBot can't answer.");
    expect(model.fix).toEqual({
      kind: "env",
      names: ["OPENAI_API_KEY"],
      guide: { page: "administrateurs", section: "Brancher Albert" },
      page: { label: "Credentials", path: "/admin/credentials" },
    });

    expect(row(rows, "computer").fix).toMatchObject({
      kind: "env",
      names: ["AGENT_COMPUTER_URL", "COMPUTER_TOKEN"],
      guide: { page: "configuration", section: "Postes et superviseur" },
    });
  });

  // Escouade (#185, spec 10 §4) : une aide nomme une section du guide, sans lien. Renommer la section
  // sans changer l'aide fait échouer ce test.
  test("each guide a fix names is a page of the documentation, with that section in it", () => {
    const guides = setupRows(UNSET, { productName: PRODUCT, audience: "admin" })
      .map((candidate) => candidate.fix)
      .flatMap((fix) =>
        fix && "guide" in fix && fix.guide ? [fix.guide] : [],
      );
    expect(guides.length).toBeGreaterThan(1);
    for (const guide of guides) expect(sectionOf(guide)).toBe(guide.section);
  });

  test("the personal edition is sent no guide: it has no admin, and the guide does not cover it", () => {
    const rows = setupRows(UNSET, {
      productName: PRODUCT,
      audience: "admin",
      edition: "personal",
    });
    expect(row(rows, "model").fix).toEqual({
      kind: "env",
      names: ["OPENAI_API_KEY"],
      page: { label: "Keys", path: "/settings/credentials" },
    });
    // Escouade (#248) : la ligne de l'ordinateur non plus. L'équipe garde la sienne (test plus haut).
    expect(row(rows, "computer").fix).toEqual({
      kind: "env",
      names: ["AGENT_COMPUTER_URL", "COMPUTER_TOKEN"],
    });
  });

  test("an Anthropic deployment names Anthropic's key", () => {
    const rows = setupRows(
      { ...UNSET, model: { ...UNSET.model, provider: "anthropic" } },
      { productName: PRODUCT, audience: "admin" },
    );
    expect(row(rows, "model").fix).toMatchObject({
      names: ["ANTHROPIC_API_KEY"],
    });
  });

  test("a member sees their admin sets it up, and no variable name", () => {
    const rows = setupRows(UNSET, {
      productName: PRODUCT,
      audience: "member",
    });

    for (const candidate of rows.filter((c) => c.scope === "deployment")) {
      if (candidate.ready) continue;
      expect(candidate.detail).toBe("Your admin sets this up.");
      expect(candidate.fix).toBeNull();
    }
    const body = JSON.stringify(rows);
    for (const name of [
      "OPENAI_API_KEY",
      "COMPOSIO_API_KEY",
      "OPENTAG_SHARED_SECRET",
      "AGENT_COMPUTER_URL",
      "/admin/",
    ]) {
      expect(body).not.toContain(name);
    }
  });

  test("a key the provider refused is a gap, named for what was refused", () => {
    const key = setupRows(
      { ...READY, model: { ...READY.model, verdict: "refused_key" } },
      { productName: PRODUCT, audience: "admin" },
    );
    expect(row(key, "model").status).toBe("needs_setup");
    expect(row(key, "model").detail).toBe(
      "OpenAI refused the model key, so OpenBot can't answer.",
    );

    const model = setupRows(
      { ...READY, model: { ...READY.model, verdict: "refused_model" } },
      { productName: PRODUCT, audience: "admin" },
    );
    expect(row(model, "model").detail).toBe(
      "The model key can't use gpt-5.6-terra, so OpenBot can't answer.",
    );
  });

  test("a key nobody asked the provider about is not checked, never Ready", () => {
    const unchecked = setupRows(
      { ...READY, model: { ...READY.model, verdict: "not_checked" } },
      { productName: PRODUCT, audience: "admin" },
    );
    expect(row(unchecked, "model")).toMatchObject({
      status: "not_checked",
      ready: false,
      detail:
        "The key is set but hasn't been checked. Check again to ask OpenAI.",
      fix: null,
    });

    const custom = setupRows(
      { ...READY, model: { ...READY.model, verdict: "cannot_check" } },
      { productName: PRODUCT, audience: "admin" },
    );
    expect(row(custom, "model")).toMatchObject({
      status: "not_checked",
      detail: "The key is set. OpenBot can't check a custom endpoint.",
    });

    const member = setupRows(
      { ...READY, model: { ...READY.model, verdict: "not_checked" } },
      { productName: PRODUCT, audience: "member" },
    );
    expect(row(member, "model")).toMatchObject({
      status: "not_checked",
      detail: "It's set up but hasn't been checked yet.",
      fix: null,
    });
  });
});

describe("what the provider's answer means for the key in use now", () => {
  const rejected = {
    kind: "warning" as const,
    line: {
      type: "model-credential-rejected" as const,
      provider: "openai" as const,
      model: "gpt-5.6-terra",
      status: 401,
      fix: "replace it",
    },
  };

  test("an answer about this key is its verdict", () => {
    expect(
      modelVerdict(
        { outcome: { kind: "available" }, stamp: "environment" },
        "environment",
      ),
    ).toBe("available");
    expect(
      modelVerdict({ outcome: rejected, stamp: "environment" }, "environment"),
    ).toBe("refused_key");
    expect(
      modelVerdict(
        { outcome: { kind: "skipped" }, stamp: "environment" },
        "environment",
      ),
    ).toBe("cannot_check");
  });

  test("an answer about another key, no answer, or an unreadable one is not checked", () => {
    expect(
      modelVerdict(
        { outcome: rejected, stamp: "environment" },
        "credential:credential-2",
      ),
    ).toBe("not_checked");
    expect(modelVerdict(undefined, "environment")).toBe("not_checked");
    expect(
      modelVerdict(
        {
          outcome: {
            kind: "warning",
            line: {
              type: "model-check-unreadable",
              provider: "openai",
              model: "gpt-5.6-terra",
              fix: "often temporary",
            },
          },
          stamp: "environment",
        },
        "environment",
      ),
    ).toBe("not_checked");
  });
});

describe("where the model key comes from", () => {
  const credential = (overrides: Partial<CredentialStatus> = {}) =>
    ({
      id: "credential-1",
      kind: "model",
      provider: "openai",
      keyId: "openai-api-key",
      metadata: {},
      revokedAt: null,
      ...overrides,
    }) satisfies CredentialStatus;
  const reader = (list: CredentialStatus[]) => ({ list: async () => list });
  const base = {
    plan: false,
    provider: "openai" as const,
    keyId: "openai-api-key",
  };

  test("a plan, then the vault, then the environment, as the runtime reads them", async () => {
    expect(
      (
        await modelKeyOf({
          ...base,
          plan: true,
          credentials: reader([]),
          environment: {},
        })
      ).source,
    ).toBe("plan");
    expect(
      (
        await modelKeyOf({
          ...base,
          credentials: reader([credential()]),
          environment: { OPENAI_API_KEY: "sk-set" },
        })
      ).source,
    ).toBe("credential");
    expect(
      (
        await modelKeyOf({
          ...base,
          credentials: reader([]),
          environment: { OPENAI_API_KEY: "sk-set" },
        })
      ).source,
    ).toBe("environment");
    expect(
      (
        await modelKeyOf({
          ...base,
          credentials: reader([]),
          environment: { OPENAI_API_KEY: "  " },
        })
      ).source,
    ).toBeNull();
  });

  test("the stamp names the one key, so a rotated vault key is a new key", async () => {
    expect(
      await modelKeyOf({
        ...base,
        credentials: reader([credential({ id: "credential-7" })]),
        environment: { OPENAI_API_KEY: "sk-set" },
      }),
    ).toEqual({ source: "credential", stamp: "credential:credential-7" });
    expect(
      await modelKeyOf({
        ...base,
        credentials: reader([]),
        environment: { OPENAI_API_KEY: "sk-set" },
      }),
    ).toEqual({ source: "environment", stamp: "environment" });
  });

  test("a revoked key, another provider's key and another key id do not count", async () => {
    expect(
      (
        await modelKeyOf({
          ...base,
          credentials: reader([
            credential({ revokedAt: new Date() }),
            credential({ provider: "anthropic" }),
            credential({ keyId: "something-else" }),
            credential({ kind: "connector" }),
          ]),
          environment: {},
        })
      ).source,
    ).toBeNull();
  });
});

/**
 * Every secret this server reads from its environment, each set to a value no row may contain. The
 * first two are no longer read (Intelligence is gone, #9): they stay so that one left in an old
 * environment still never shows.
 */
const SENTINELS = {
  INTELLIGENCE_API_KEY: "sentinel-intelligence-key-0f3a",
  COPILOTKIT_LICENSE_TOKEN: "sentinel-licence-token-91bc",
  OPENAI_API_KEY: "sentinel-openai-key-7d21",
  ANTHROPIC_API_KEY: "sentinel-anthropic-key-4e88",
  COMPOSIO_API_KEY: "sentinel-composio-key-2b6f",
  OPENTAG_SHARED_SECRET: "sentinel-opentag-secret-0123456789abcdef",
  COMPUTER_TOKEN: "sentinel-computer-token-5c90",
  SUPERVISOR_TOKEN: "sentinel-supervisor-token-a1d4",
  MANAGED_AGENT_TOKEN: "sentinel-managed-agent-token-66e2",
  GOOGLE_OAUTH_CLIENT_SECRET: "sentinel-google-secret-3f17",
  BETTER_AUTH_SECRET: "sentinel-better-auth-secret-long-enough-9a0b",
  AGENT_TOOL_TOKEN: "sentinel-agent-tool-token-8812",
  WORKER_SHARED_SECRET: "sentinel-worker-secret-c4e0",
};

/** One member and one admin, told apart by the roles the repository answers with. */
const PEOPLE = {
  member: {
    user: {
      id: "member-1",
      email: "member@openbot.test",
      name: "A Member",
      image: null,
    },
    roles: ["user"],
  },
  admin: {
    user: {
      id: "admin-1",
      email: "admin@openbot.test",
      name: "An Admin",
      image: null,
    },
    roles: ["admin"],
  },
} as const;

/**
 * The real route, mounted by `createApp`, with sources built from a real configuration. Only the
 * stores and the model provider are stand-ins.
 */
function appWith(input: {
  environment: Record<string, string | undefined>;
  who: keyof typeof PEOPLE;
  credentials?: CredentialStatus[];
  modelCheckAtBoot?: ModelCheckOutcome;
  /** What asking the provider again hears; counted in `checks`. */
  modelCheck?: () => ModelCheckOutcome;
  computer?: boolean;
  computerCheck?: () => Promise<"ready" | "needs_setup" | "not_checked">;
  apps?: boolean;
  chat?: boolean;
  signedIn?: boolean;
  /** Another app's sources, for a second reader of the same server. */
  setup?: SetupSources;
}) {
  // Escouade (#175) : une clé de modèle sans son adresse refuse le démarrage. La liste n'en lit pas
  // l'adresse : elle est écrite ici pour que la configuration se charge.
  const config = loadConfig(
    testEnvironment({
      OPENAI_BASE_URL: "https://modele.test/v1",
      ANTHROPIC_BASE_URL: "https://modele.test/v1",
      ...input.environment,
    }),
  );
  const person = PEOPLE[input.who];
  const counts = { checks: 0 };
  const setup =
    input.setup ??
    createSetupSources({
      productName: PRODUCT,
      config,
      environment: testEnvironment(input.environment),
      model: {
        provider: "openai",
        keyId: "openai-api-key",
        defaultModel: "gpt-5.6-terra",
        plan: false,
        check: async () => {
          counts.checks += 1;
          return input.modelCheck?.() ?? { kind: "available" };
        },
      },
      credentials: { list: async () => input.credentials ?? [] },
      ...(input.modelCheckAtBoot
        ? {
            modelCheckAtBoot: Promise.resolve({
              outcome: input.modelCheckAtBoot,
              stamp: "environment",
            }),
          }
        : {}),
      computer: input.computer ?? Boolean(config.computer),
      computerCheck: input.computerCheck ?? (async () => "ready"),
      apps: { configured: input.apps ?? false, provider: "composio" },
      chat: input.chat ?? false,
    });
  const app = createApp(
    config,
    {
      handler: () => new Response(null, { status: 204 }),
      api: {
        getSession: async () =>
          input.signedIn === false ? null : { user: person.user },
      },
    } as never,
    { rolesForUser: async () => [...person.roles] },
    /*
     * Positions 4-33 are the other stores; `coworker` is 34. Every parameter from 4 on is optional,
     * so a wrong count is a silent type-check pass: see onboarding-routes.test.ts.
     */
    ...(Array.from({ length: 30 }) as never[]),
    { setup } as never,
  );
  return Object.assign(app, { counts, setup });
}

/**
 * Lets every ask a read started in the background finish. The stand-ins answer at once, so one
 * turn of the event loop is enough.
 */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

async function checklistFrom(
  app: ReturnType<typeof appWith>,
  method: "GET" | "POST" = "GET",
) {
  const response = await app.request(
    method === "GET"
      ? "http://openbot.local/api/setup"
      : "http://openbot.local/api/setup/check",
    { method },
  );
  expect(response.status).toBe(200);
  const text = await response.text();
  return {
    text,
    checklist: (JSON.parse(text) as { checklist: SetupChecklist }).checklist,
  };
}

describe("GET /api/setup", () => {
  test("asks who is signed in", async () => {
    const app = appWith({ environment: {}, who: "member", signedIn: false });
    const response = await app.request("http://openbot.local/api/setup");
    expect(response.status).toBe(401);
  });

  test("set configuration reads Ready, row by row", async () => {
    const { checklist } = await checklistFrom(
      appWith({
        who: "admin",
        environment: { OPENAI_API_KEY: "sk-set" },
        modelCheckAtBoot: { kind: "available" },
        computer: true,
        apps: true,
        chat: true,
      }),
    );
    expect(checklist.audience).toBe("admin");
    expect(
      checklist.rows.filter((candidate) => !candidate.ready).map((c) => c.id),
    ).toEqual([]);
  });

  test("unset configuration reads Needs setup, with each fix", async () => {
    const { checklist } = await checklistFrom(
      appWith({
        who: "admin",
        environment: { OPENAI_API_KEY: undefined },
        computer: false,
      }),
    );
    const gaps = Object.fromEntries(
      checklist.rows
        .filter((candidate) => !candidate.ready)
        .map((candidate) => [candidate.id, candidate.fix?.kind ?? null]),
    );
    // Escouade (#182) : ni courtier ni Slack et Teams configurés, donc pas de ligne pour eux.
    expect(gaps).toEqual({
      model: "env",
      computer: "env",
    });
  });

  test("a key added since the boot check is not checked, and the next read has its answer", async () => {
    const app = appWith({
      who: "admin",
      environment: { OPENAI_API_KEY: "sk-set" },
      modelCheckAtBoot: { kind: "available" },
      credentials: [
        {
          id: "credential-9",
          kind: "model",
          provider: "openai",
          keyId: "openai-api-key",
          metadata: {},
          revokedAt: null,
        },
      ],
      modelCheck: () => ({
        kind: "warning",
        line: {
          type: "model-credential-rejected",
          provider: "openai",
          model: "gpt-5.6-terra",
          status: 401,
          fix: "replace it",
        },
      }),
    });

    const before = await checklistFrom(app);
    expect(row(before.checklist.rows, "model").status).toBe("not_checked");

    // The read asked about the new key for the one after it, without waiting for the answer.
    await settled();
    expect(app.counts.checks).toBe(1);
    const after = await checklistFrom(app);
    expect(row(after.checklist.rows, "model")).toMatchObject({
      status: "needs_setup",
      detail: "OpenAI refused the model key, so OpenBot can't answer.",
    });

    // Check again inside the interval is answered from that ask, with no second call out.
    expect(RECHECK_INTERVAL_MS).toBeGreaterThan(1000);
    await checklistFrom(app, "POST");
    expect(app.counts.checks).toBe(1);

    // And plain reads after it keep the answer.
    const read = await checklistFrom(app);
    expect(row(read.checklist.rows, "model").status).toBe("needs_setup");
  });

  test("Check again asks who is signed in", async () => {
    const app = appWith({ environment: {}, who: "member", signedIn: false });
    const response = await app.request("http://openbot.local/api/setup/check", {
      method: "POST",
    });
    expect(response.status).toBe(401);
  });

  test("the boot verdict on an environment key is repeated", async () => {
    const { checklist } = await checklistFrom(
      appWith({
        who: "admin",
        environment: { OPENAI_API_KEY: "sk-set" },
        modelCheckAtBoot: {
          kind: "warning",
          line: {
            type: "model-credential-rejected",
            provider: "openai",
            model: "gpt-5.6-terra",
            status: 401,
            fix: "replace it",
          },
        },
      }),
    );
    expect(row(checklist.rows, "model")).toMatchObject({
      ready: false,
      detail: "OpenAI refused the model key, so OpenBot can't answer.",
    });
  });

  test("a member is answered as a member, with no variable names", async () => {
    const { checklist, text } = await checklistFrom(
      appWith({
        who: "member",
        environment: { OPENAI_API_KEY: undefined },
      }),
    );
    expect(checklist.audience).toBe("member");
    expect(row(checklist.rows, "model")).toMatchObject({
      required: true,
      ready: false,
      detail: "Your admin sets this up.",
      fix: null,
    });
    expect(text).not.toMatch(/[A-Z]{3,}_[A-Z_]{3,}/);
  });

  test.each([
    ["an admin", "admin"],
    ["a member", "member"],
  ] as const)("no secret reaches %s, set or not", async (_label, who) => {
    for (const environment of [
      SENTINELS,
      { ...SENTINELS, OPENAI_API_KEY: undefined, COMPOSIO_API_KEY: undefined },
    ]) {
      const app = appWith({
        who,
        environment: {
          ...environment,
          AGENT_COMPUTER_URL: "http://localhost:4100",
          // Escouade (#180) : à plusieurs personnes, l'ordinateur partagé doit être accepté.
          OPENBOT_SHARED_COMPUTER: "true",
        },
        credentials: [
          {
            id: "credential-1",
            kind: "model",
            provider: "openai",
            keyId: "openai-api-key",
            metadata: { note: "statuses carry no secret" },
            revokedAt: null,
          },
        ],
        apps: true,
        chat: true,
      });
      // The plain read, and the answer after Check again asked both services.
      const text = [
        (await checklistFrom(app)).text,
        (await checklistFrom(app, "POST")).text,
      ].join("\n");
      for (const sentinel of Object.values(SENTINELS)) {
        expect(text).not.toContain(sentinel);
      }
      // Nor the halves a mask would leave: the first and last few characters of each.
      for (const sentinel of Object.values(SENTINELS)) {
        expect(text).not.toContain(sentinel.slice(-6));
      }
    }
  });
});

/*
 * The answers that need another service are kept between reads, and a read asks again for any
 * that failed or are old. Without that, a key refused days after boot still read Ready.
 */
describe("answers a read asks again for", () => {
  test("a failed answer is asked again, so the next read has the new one", async () => {
    // Au démarrage, la réponse du fournisseur n'a pas pu être lue ; la suivante dit que la clé marche.
    const app = appWith({
      who: "admin",
      environment: { OPENAI_API_KEY: "sk-set" },
      modelCheckAtBoot: UNREADABLE,
      modelCheck: () => ({ kind: "available" }),
    });
    const first = await checklistFrom(app);
    expect(row(first.checklist.rows, "model").status).toBe("not_checked");
    await settled();
    expect(app.counts.checks).toBe(1);
    const next = await checklistFrom(app);
    expect(row(next.checklist.rows, "model").status).toBe("ready");
  });

  test("an answer older than a few minutes is asked again, so a later failure shows", async () => {
    const app = appWith({
      who: "member",
      environment: { OPENAI_API_KEY: "sk-set" },
      modelCheckAtBoot: { kind: "available" },
      modelCheck: () => ({
        kind: "warning",
        line: {
          type: "model-credential-rejected",
          provider: "openai",
          model: "gpt-5.6-terra",
          status: 401,
          fix: "replace it",
        },
      }),
    });
    try {
      const fresh = await checklistFrom(app);
      await settled();
      expect(row(fresh.checklist.rows, "model").ready).toBe(true);
      // Working answers inside the window are served as they are.
      expect(app.counts.checks).toBe(0);

      setSystemTime(new Date(Date.now() + ANSWER_KEPT_MS + 1));
      const stale = await checklistFrom(app);
      expect(row(stale.checklist.rows, "model").ready).toBe(true);
      await settled();
      expect(app.counts.checks).toBe(1);
      const next = await checklistFrom(app);
      expect(row(next.checklist.rows, "model").status).toBe("needs_setup");
    } finally {
      setSystemTime();
    }
  });

  test("reads inside the interval share one ask, whoever reads", async () => {
    // Le fournisseur ne répond jamais lisiblement : chaque lecture voudrait redemander.
    const admin = appWith({
      who: "admin",
      environment: { OPENAI_API_KEY: "sk-set" },
      modelCheck: () => UNREADABLE,
    });
    const member = appWith({
      who: "member",
      environment: { OPENAI_API_KEY: "sk-set" },
      setup: admin.setup,
    });
    await checklistFrom(admin);
    await checklistFrom(member);
    await settled();
    await checklistFrom(member);
    await checklistFrom(admin);
    await settled();
    // Le démarrage n'appelle pas `check` : une seule demande pour toutes les lectures de l'intervalle.
    expect(admin.counts.checks).toBe(1);
  });

  test("a read never waits on an ask in flight", async () => {
    const slow = Promise.withResolvers<"ready">();
    let asked = 0;
    const app = appWith({
      who: "admin",
      // Une clé que le fournisseur n'a pas encore jugée au démarrage : c'est ce qui fait redemander
      // la première lecture.
      environment: { OPENAI_API_KEY: "sk-set" },
      computer: true,
      computerCheck: () => {
        asked += 1;
        return asked === 1 ? Promise.resolve("needs_setup") : slow.promise;
      },
    });
    const first = await checklistFrom(app);
    expect(row(first.checklist.rows, "computer").status).toBe("needs_setup");
    await settled();
    expect(asked).toBe(2);

    // The fleet is still answering: the read is given the last answer, at once.
    const during = await Promise.race([
      checklistFrom(app),
      new Promise<"waited">((resolve) => setTimeout(resolve, 1_000, "waited")),
    ]);
    expect(during).not.toBe("waited");
    if (during !== "waited")
      expect(row(during.checklist.rows, "computer").status).toBe("needs_setup");

    slow.resolve("ready");
    await settled();
    const after = await checklistFrom(app);
    expect(row(after.checklist.rows, "computer").status).toBe("ready");
  });
});

test("healthy sequential computer pushes keep their own deadlines in the checklist", async () => {
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const recheckStarted = Promise.withResolvers<void>();
  const replies = [
    Promise.withResolvers<Response>(),
    Promise.withResolvers<Response>(),
  ];
  const requested: string[] = [];
  let listings = 0;
  jest.useFakeTimers();
  try {
    const app = appWith({
      environment: { OPENAI_API_KEY: "sk-set" },
      who: "admin",
      // Le démarrage n'appelle pas `check` : le premier appel vient de « Check again », dont le
      // tour a déjà demandé aux ordinateurs.
      modelCheckAtBoot: { kind: "available" },
      modelCheck: () => {
        recheckStarted.resolve();
        return { kind: "available" };
      },
      computer: true,
      computerCheck: createComputerCheck({
        provider: {
          list: async () => {
            listings += 1;
            return [
              {
                key: { kind: "bot", botId: "one" },
                status: "running",
                url: "http://one.local",
              },
              {
                key: { kind: "bot", botId: "two" },
                status: "running",
                url: "http://two.local",
              },
              {
                key: { kind: "bot", botId: "sleeping" },
                status: "stopped",
                url: "http://sleep.local",
              },
            ];
          },
        },
        controls: () => ({
          policyForBot: async () => ({ mode: "allow_all", rules: [] }),
        }),
        fetchImpl: Object.assign(
          async (url: string | URL | Request) => {
            requested.push(String(url));
            const index = requested.length - 1;
            (index === 0 ? first : second).resolve();
            return replies[index]!.promise;
          },
          { preconnect() {} },
        ),
      }),
    });
    const answer = checklistFrom(app);
    await first.promise;
    const recheck = checklistFrom(app, "POST");
    await recheckStarted.promise;
    jest.advanceTimersByTime(3_000);
    replies[0]!.resolve(new Response(null, { status: 204 }));
    await second.promise;
    jest.advanceTimersByTime(3_000);
    replies[1]!.resolve(new Response(null, { status: 204 }));
    expect(row((await answer).checklist.rows, "computer").status).toBe("ready");
    expect(row((await recheck).checklist.rows, "computer").status).toBe(
      "ready",
    );
    expect(listings).toBe(1);
    expect(requested).toEqual([
      "http://one.local/egress-policy",
      "http://two.local/egress-policy",
    ]);
  } finally {
    for (const reply of replies) reply.resolve(new Response());
    jest.useRealTimers();
  }
});

test("a configured computer that refuses its policy is Needs setup, then recovers on recheck", async () => {
  let ready = false;
  const tokens: Array<string | null> = [];
  const app = appWith({
    environment: {},
    who: "admin",
    computer: true,
    computerCheck: createComputerCheck({
      provider: {
        list: async () => [
          {
            key: { kind: "bot", botId: "one" },
            status: "running",
            url: "http://one.local",
          },
        ],
      },
      controls: () => ({
        policyForBot: async () => ({ mode: "allow_all", rules: [] }),
      }),
      token: "configured-computer-token",
      fetchImpl: Object.assign(
        async (_url: string | URL | Request, init?: RequestInit) => {
          tokens.push(
            new Headers(init?.headers).get("x-openbot-computer-token"),
          );
          return new Response(null, { status: ready ? 204 : 401 });
        },
        { preconnect() {} },
      ),
    }),
  });
  const response = await app.request("/api/setup");
  const first = await response.json();
  expect(row(first.checklist.rows, "computer").status).toBe("needs_setup");
  // A refusal is a definite answer: the read does not ask again behind it.
  await settled();
  ready = true;
  // Check again inside the interval would be answered from that ask, so it comes after it.
  setSystemTime(new Date(Date.now() + RECHECK_INTERVAL_MS));
  try {
    const after = await app.request("/api/setup/check", {
      method: "POST",
    });
    expect(row((await after.json()).checklist.rows, "computer").status).toBe(
      "ready",
    );
  } finally {
    setSystemTime();
  }
  expect(tokens).toEqual([
    "configured-computer-token",
    "configured-computer-token",
  ]);
});

test("a person's computer is asked which Bots it carries, and each takes its own policy", async () => {
  const requested: string[] = [];
  const policies: string[] = [];
  const app = appWith({
    environment: {},
    who: "admin",
    computer: true,
    computerCheck: createComputerCheck({
      provider: {
        list: async () => [
          {
            key: { kind: "person", personId: "alice" },
            status: "running",
            url: "http://alice.local",
          },
        ],
      },
      controls: () => ({
        policyForBot: async (botId) => {
          policies.push(botId);
          return { mode: "allow_all", rules: [] };
        },
      }),
      fetchImpl: Object.assign(
        async (url: string | URL | Request) => {
          requested.push(String(url));
          return String(url).endsWith("/computers")
            ? Response.json({
                computers: [{ botId: "writer" }, { botId: "researcher" }],
              })
            : new Response(null, { status: 204 });
        },
        { preconnect() {} },
      ),
    }),
  });
  const answer = await app.request("/api/setup");
  expect(row((await answer.json()).checklist.rows, "computer").status).toBe(
    "ready",
  );
  expect(policies).toEqual(["writer", "researcher"]);
  expect(requested).toEqual([
    "http://alice.local/computers",
    "http://alice.local/egress-policy",
    "http://alice.local/egress-policy",
  ]);
});

test.each(["list", "policy", "push"] as const)(
  "a hung computer %s fails the checklist without stacking rechecks",
  async (stage) => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const calls: string[] = [];
    const enter = async (step: typeof stage) => {
      calls.push(step);
      if (step === stage) {
        started.resolve();
        await release.promise;
      }
    };
    jest.useFakeTimers();
    try {
      const app = appWith({
        environment: {},
        who: "admin",
        computer: true,
        computerCheck: createComputerCheck({
          provider: {
            list: async () => {
              await enter("list");
              return [
                {
                  key: { kind: "bot", botId: "one" },
                  status: "running",
                  url: "http://one.local",
                },
              ];
            },
          },
          controls: () => ({
            policyForBot: async () => {
              await enter("policy");
              return { mode: "allow_all", rules: [] };
            },
          }),
          fetchImpl: Object.assign(
            async () => {
              await enter("push");
              return new Response(null, { status: 204 });
            },
            { preconnect() {} },
          ),
        }),
      });
      await started.promise;
      jest.advanceTimersByTime(5_000);
      expect(
        row((await checklistFrom(app)).checklist.rows, "computer").status,
      ).toBe("needs_setup");
      expect(
        row((await checklistFrom(app, "POST")).checklist.rows, "computer")
          .status,
      ).toBe("needs_setup");
      expect(calls).toEqual(
        ["list", "policy", "push"].slice(
          0,
          ["list", "policy", "push"].indexOf(stage) + 1,
        ),
      );
    } finally {
      release.resolve();
      jest.useRealTimers();
    }
  },
);

test("a configured computer without a reachability verdict is not yet checked", () => {
  const { computerStatus: _, ...facts } = READY;
  expect(
    row(
      setupRows(facts, { productName: PRODUCT, audience: "admin" }),
      "computer",
    ).status,
  ).toBe("not_checked");
});

/*
 * The usual state of a set-up computer: none runs until a Bot first needs one. Told to set the
 * variables and restart, an admin would restart for something already set.
 */
test("a configured computer with none running says it is set up, and sends no restart", () => {
  const facts: SetupFacts = { ...READY, computerStatus: "not_checked" };
  expect(
    row(
      setupRows(facts, { productName: PRODUCT, audience: "admin" }),
      "computer",
    ),
  ).toMatchObject({
    status: "not_checked",
    detail: "It's set up. A computer starts when a Bot first needs one.",
    fix: { kind: "page", label: "Computers", path: "/admin/computers" },
  });
  expect(
    row(
      setupRows(facts, { productName: PRODUCT, audience: "member" }),
      "computer",
    ),
  ).toMatchObject({
    detail: "It's set up but hasn't been checked yet.",
    fix: null,
  });
});

/*
 * A definite refusal is not changed by asking again, so a read leaves it to Check again and to the
 * answer growing old. Otherwise every signed-in person's read, at most every ten seconds, started a
 * round at the provider and every running computer for an answer nobody could change.
 */
describe("answers a read does not ask again for", () => {
  test("une clé refusée et une politique refusée attendent « Check again »", async () => {
    let computers = 0;
    const app = appWith({
      who: "member",
      environment: { OPENAI_API_KEY: "sk-set" },
      modelCheckAtBoot: {
        kind: "warning",
        line: {
          type: "model-credential-rejected",
          provider: "openai",
          model: "gpt-5.6-terra",
          status: 401,
          fix: "replace it",
        },
      },
      computer: true,
      computerCheck: async () => {
        computers += 1;
        return "needs_setup";
      },
    });
    try {
      for (let read = 0; read < 3; read += 1) {
        const answer = await checklistFrom(app);
        expect(row(answer.checklist.rows, "model").status).toBe("needs_setup");
        expect(row(answer.checklist.rows, "computer").status).toBe(
          "needs_setup",
        );
        await settled();
        setSystemTime(new Date(Date.now() + RECHECK_INTERVAL_MS + 1));
      }
      // Boot's ask, and nothing a read started.
      expect([app.counts.checks, computers]).toEqual([0, 1]);

      // Check again still asks every one of them.
      await checklistFrom(app, "POST");
      expect([app.counts.checks, computers]).toEqual([1, 2]);
    } finally {
      setSystemTime();
    }
  });

  test("a slow round finishing after a later one leaves the later answer", async () => {
    const slow = Promise.withResolvers<
      "ready" | "needs_setup" | "not_checked"
    >();
    let asked = 0;
    const app = appWith({
      who: "admin",
      environment: {},
      computer: true,
      computerCheck: () => {
        asked += 1;
        // Boot answers at once; the first recheck hangs; the second refuses.
        if (asked === 1) return Promise.resolve("ready");
        if (asked === 2) return slow.promise;
        return Promise.resolve("needs_setup");
      },
    });
    try {
      const first = app.setup.recheck();
      setSystemTime(new Date(Date.now() + RECHECK_INTERVAL_MS + 1));
      await app.setup.recheck();
      expect(
        row((await checklistFrom(app)).checklist.rows, "computer").status,
      ).toBe("needs_setup");

      slow.resolve("ready");
      await first;
      expect(
        row((await checklistFrom(app)).checklist.rows, "computer").status,
      ).toBe("needs_setup");
    } finally {
      setSystemTime();
    }
  });
});

test("a computer list that never answers holds back the next check for a minute, not forever", async () => {
  jest.useFakeTimers();
  try {
    let listings = 0;
    const check = createComputerCheck({
      provider: {
        list: () => {
          listings += 1;
          // The first list hangs and never settles; the next one answers.
          return listings === 1 ? new Promise(() => {}) : Promise.resolve([]);
        },
      },
      controls: () => ({
        policyForBot: async () => ({ mode: "allow_all", rules: [] }),
      }),
    });
    const hung = check();
    hung.catch(() => {});
    jest.advanceTimersByTime(5_000);
    await expect(hung).rejects.toThrow("The computer check did not answer.");
    // Held while the list may still be working, so checks don't stack behind it.
    expect(check()).toBe(hung);
    jest.advanceTimersByTime(RELEASE_AFTER_MS);
    expect(await check()).toBe("not_checked");
    expect(listings).toBe(2);
  } finally {
    jest.useRealTimers();
  }
});

/** OpenBot Desktop's configuration: the personal edition, one person, nobody signing in. */
const PERSONAL = {
  GOOGLE_OAUTH_CLIENT_ID: undefined,
  GOOGLE_OAUTH_CLIENT_SECRET: undefined,
  BETTER_AUTH_SECRET: undefined,
  BETTER_AUTH_URL: undefined,
  INITIAL_ADMIN_EMAILS: undefined,
  OPENBOT_EDITION: "personal",
  OPENBOT_SINGLE_USER: "true",
  AGENT_COMPUTER_URL: "http://127.0.0.1:7000",
  OPENAI_API_KEY: "sk-set",
  // Escouade (#175) : une clé de modèle ne va pas sans l'adresse de son fournisseur.
  OPENAI_BASE_URL: "https://api.openai.com/v1",
};

describe("Slack and Teams on the personal edition", () => {
  /*
   * On the Mac, Settings › Setup in OpenBot Desktop said "Slack and Teams: Needs setup. Set
   * OPENTAG_SHARED_SECRET and OPENTAG_URL, then restart OpenBot", which nobody running the Desktop
   * app can do, and the sidebar counted it as "1 needs setup" for good.
   */
  test("the personal edition has no Slack and Teams row, and nothing names its variables", async () => {
    const { checklist, text } = await checklistFrom(
      appWith({
        who: "admin",
        environment: PERSONAL,
        modelCheckAtBoot: { kind: "available" },
        computer: true,
        apps: true,
        chat: false,
      }),
    );
    expect(checklist.rows.map((row) => row.id)).not.toContain("chat");
    expect(text).not.toContain("OPENTAG");
    expect(
      checklist.rows.filter((row) => row.status === "needs_setup"),
    ).toEqual([]);
  });

  test("the personal edition has no Slack and Teams row even once OpenTag is paired", () => {
    const rows = setupRows(READY, {
      productName: PRODUCT,
      audience: "admin",
      edition: "personal",
    });
    expect(rows.map((candidate) => candidate.id)).toEqual([
      "model",
      "computer",
      "apps",
    ]);
  });
});

/*
 * Escouade (#182, spec 09) : les applications d'un courtier (Composio, Arcade) et Slack et Teams
 * (OpenTag) ne sont pas retenus. Paramètres > Configuration n'en montre une ligne que si le
 * déploiement les a configurés : sans clé, ni ligne « à configurer », ni pastille dans la barre
 * latérale (elle compte les lignes à régler qui disent comment), ni lien vers la documentation de
 * l'amont. Configurée, la ligne revient, prête et sans lien.
 */
describe("Escouade : courtiers et Slack et Teams, seulement configurés", () => {
  /** Ce que compte la pastille de la barre latérale (`settings-sidebar.tsx`). */
  const toFix = (rows: SetupRow[]) =>
    rows
      .filter(
        (candidate) => candidate.status === "needs_setup" && candidate.fix,
      )
      .map((candidate) => candidate.id);

  test("sans courtier ni OpenTag, ni ligne, ni pastille, ni variable, ni lien vers l'amont", () => {
    for (const provider of ["composio", "arcade"] as const) {
      for (const audience of ["admin", "member"] as const) {
        const rows = setupRows(
          { ...UNSET, apps: { configured: false, provider } },
          { productName: PRODUCT, audience },
        );
        expect(rows.map((candidate) => candidate.id)).toEqual([
          "model",
          "computer",
        ]);
        const body = JSON.stringify(rows);
        for (const word of [
          "COMPOSIO_API_KEY",
          "ARCADE_API_KEY",
          "OPENTAG",
          "More apps",
          "Slack",
          "docs/plugins/",
          "slack-and-microsoft-teams",
        ]) {
          expect(body).not.toContain(word);
        }
      }
    }
    expect(
      toFix(setupRows(UNSET, { productName: PRODUCT, audience: "admin" })),
    ).toEqual(["model", "computer"]);
  });

  test("un courtier configuré a sa ligne, prête et sans lien ; Slack et Teams restent absents", () => {
    const rows = setupRows(
      { ...UNSET, apps: { configured: true, provider: "arcade" } },
      { productName: PRODUCT, audience: "admin" },
    );
    expect(rows.map((candidate) => candidate.id)).toEqual([
      "model",
      "computer",
      "apps",
    ]);
    expect(row(rows, "apps")).toMatchObject({
      status: "ready",
      ready: true,
      fix: null,
      detail: "People can connect more apps than the ones an admin adds.",
    });
    expect(toFix(rows)).toEqual(["model", "computer"]);
  });

  test("Slack et Teams configurés ont leur ligne, prête et sans lien ; pas celle du courtier", () => {
    const rows = setupRows(
      { ...UNSET, chat: true },
      { productName: PRODUCT, audience: "admin" },
    );
    expect(rows.map((candidate) => candidate.id)).toEqual([
      "model",
      "computer",
      "chat",
    ]);
    expect(row(rows, "chat")).toMatchObject({
      status: "ready",
      ready: true,
      fix: null,
      detail: "People can talk to OpenBot in Slack and Microsoft Teams.",
    });
  });

  test("la route suit les mêmes faits", async () => {
    const without = await checklistFrom(
      appWith({ who: "admin", environment: {}, apps: false, chat: false }),
    );
    expect(
      without.checklist.rows.map((candidate) => candidate.id),
    ).not.toContain("apps");
    expect(
      without.checklist.rows.map((candidate) => candidate.id),
    ).not.toContain("chat");
    expect(without.text).not.toContain("COMPOSIO_API_KEY");
    expect(without.text).not.toContain("OPENTAG");

    const configured = await checklistFrom(
      appWith({ who: "admin", environment: {}, apps: true, chat: true }),
    );
    expect(row(configured.checklist.rows, "apps").fix).toBeNull();
    expect(row(configured.checklist.rows, "chat").fix).toBeNull();
  });
});

/*
 * The personal edition's one computer, the real agent-computer, as OpenBot Desktop runs it. The
 * computer is always up; what starts and stops on it is each Bot's browser, which closes after it
 * sits idle. On Windows, after the Personal Assistant had browsed Google Maps, Settings › Setup said
 * "Bot computer: Not checked. It's set up. A computer starts when a Bot first needs one."
 */
describe("the personal edition's one computer", () => {
  const token = `computer-${randomUUID()}`;
  /** The seat a Bot used, as the computer keeps it once its browser has closed: a profile on disk. */
  const usedSeat = "dev-local-user~picked-harness";
  let base = "";
  let dir = "";
  let child: ReturnType<typeof Bun.spawn> | undefined;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "openbot-setup-computer-"));
    await Promise.all(
      ["profiles", "workspace", "recorder"].map((name) =>
        mkdir(join(dir, name)),
      ),
    );
    await mkdir(join(dir, "profiles", usedSeat));
    const port = await reservePort();
    base = `http://127.0.0.1:${port}`;
    child = Bun.spawn([process.execPath, "--no-env-file", "src/index.ts"], {
      cwd: fileURLToPath(new URL("../../agent-computer", import.meta.url)),
      env: {
        HOME: process.env.HOME,
        PATH: process.env.PATH,
        TMPDIR: tmpdir(),
        PORT: String(port),
        PROFILES_DIR: join(dir, "profiles"),
        WORKSPACE_DIR: join(dir, "workspace"),
        OPENBOT_RECORDER_DIR: join(dir, "recorder"),
        COMPUTER_BROWSER_BACKEND: "managed",
        COMPUTER_BROWSER_MODE: "headless",
        COMPUTER_TOKEN: token,
        COMPUTER_PERSON_ID: "personal",
        OPENBOT_EDITION: "personal",
      },
      stdout: "ignore",
      stderr: "ignore",
    });
    const deadline = Date.now() + 20_000;
    while (
      !(await fetch(`${base}/health`).then(
        (response) => response.ok,
        () => false,
      ))
    ) {
      if (Date.now() > deadline || child.exitCode !== null)
        throw new Error("The computer did not start.");
      await Bun.sleep(100);
    }
  });

  afterAll(async () => {
    child?.kill();
    await child?.exited;
    await rm(dir, { recursive: true, force: true });
  });

  /** The checklist over the computer provider the server builds from this configuration (index.ts). */
  function personalApp(serverToken: string) {
    const environment = {
      ...PERSONAL,
      AGENT_COMPUTER_URL: base,
      COMPUTER_TOKEN: serverToken,
    };
    const config = loadConfig(testEnvironment(environment));
    if (!config.computer) throw new Error("Expected the one computer.");
    const policyForBot = async () => ({
      mode: "allow_all" as const,
      rules: [],
    });
    const provider = withPolicyPushOnWake(
      withPersonBrowsers(
        createComputerProvider(config.computer),
        config.browser?.url,
        config.edition,
      ),
      { policyForBot, token: serverToken },
    );
    return appWith({
      who: "admin",
      environment,
      modelCheckAtBoot: { kind: "available" },
      computer: true,
      computerCheck: createComputerCheck({
        provider,
        controls: () => ({ policyForBot }),
        token: serverToken,
      }),
    });
  }

  test("a Bot used it and its browser has closed: the row is Ready, not waiting for a computer to start", async () => {
    // What the real computer says: the Bot's seat is there, and no browser is running on it.
    const listed = (await (
      await fetch(`${base}/computers`, {
        headers: { "x-openbot-computer-token": token },
      })
    ).json()) as { computers: { botId: string; running: boolean }[] };
    expect(listed.computers).toEqual([
      expect.objectContaining({ botId: "picked-harness", running: false }),
    ]);

    const { checklist } = await checklistFrom(personalApp(token));
    expect(row(checklist.rows, "computer")).toMatchObject({
      status: "ready",
      detail: "Bots can browse the web and work with files.",
    });
  });

  // A team deployment's computers are made per person. A stopped one would have to be woken to ask.
  test("a computer per person that is stopped is still not checked, and is not woken", async () => {
    const { checklist } = await checklistFrom(
      appWith({
        who: "admin",
        environment: {},
        computer: true,
        computerCheck: createComputerCheck({
          provider: {
            isolation: "per-person",
            list: async () => [
              {
                key: { kind: "person", personId: "alice" },
                status: "stopped",
                url: "http://alice.local",
              },
            ],
          },
          controls: () => ({
            policyForBot: async () => ({ mode: "allow_all", rules: [] }),
          }),
        }),
      }),
    );
    expect(row(checklist.rows, "computer")).toMatchObject({
      status: "not_checked",
      detail: "It's set up. A computer starts when a Bot first needs one.",
    });
  });

  test("a computer that refuses the server's token is not Ready", async () => {
    const { checklist } = await checklistFrom(personalApp("not-its-token"));
    expect(row(checklist.rows, "computer").status).toBe("needs_setup");
  });
});

/*
 * Escouade (#9) : le mode CopilotKit Intelligence est retiré et THREAD_STORE=postgres est le seul
 * mode. Ce n'est donc plus un cas à part : pour tout déploiement, équipe ou édition personnelle, la
 * checklist n'a aucune ligne « intelligence », aucun de ses textes ne nomme Intelligence, une licence
 * ou l'ancien titre « Backend », et une vérification ne rassemble que le modèle, l'ordinateur, les
 * applications et Slack et Teams.
 */
describe("aucune trace d'Intelligence, quel que soit le déploiement", () => {
  /** Ce qu'aucun texte de la checklist ne nomme plus : le service retiré, sa licence, son titre. */
  const MOTS_RETIRES = /intelligence|licen[cs]e|backend|back end/i;

  test("aucune ligne ni aucun texte de la checklist ne nomme Intelligence ou une licence", async () => {
    // Les lignes calculées, pour chaque lecteur et chaque édition, tout prêt comme tout à régler.
    for (const facts of [READY, UNSET]) {
      for (const audience of ["admin", "member"] as const) {
        for (const edition of ["team", "personal"] as const) {
          const rows = setupRows(facts, {
            productName: PRODUCT,
            audience,
            edition,
          });
          expect(rows.map((candidate): string => candidate.id)).not.toContain(
            "intelligence",
          );
          expect(JSON.stringify(rows)).not.toMatch(MOTS_RETIRES);
        }
      }
    }

    // La réponse de la route, en lecture simple et après « Check again ».
    const environments: Record<string, string | undefined>[] = [{}, PERSONAL];
    for (const environment of environments) {
      for (const who of ["admin", "member"] as const) {
        const app = appWith({ who, environment });
        for (const method of ["GET", "POST"] as const) {
          const { checklist, text } = await checklistFrom(app, method);
          expect(
            checklist.rows.map((candidate): string => candidate.id),
          ).not.toContain("intelligence");
          expect(text).not.toMatch(MOTS_RETIRES);
        }
        // Un tour de vérification ne rassemble que ces faits : rien n'est demandé à Intelligence.
        await app.setup.recheck();
        expect(Object.keys(await app.setup.facts()).sort()).toEqual([
          "apps",
          "chat",
          "computer",
          "computerStatus",
          "model",
        ]);
      }
    }
  });
});
