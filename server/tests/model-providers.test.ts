import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { LLMock } from "@copilotkit/aimock";
import { z } from "zod";
import {
  normalizeModelBaseUrls,
  resolveRuntimeAgents,
  runtimeModelForEnvironment,
} from "../src/copilot";
import {
  credentialPlace,
  encryptSecret,
  resolveModelApiKey,
} from "../src/credentials";
import { ModelAddressMissingError } from "../src/model-address";
import {
  anthropicMessagesUrl,
  createModelCompleter,
  ModelNotConfiguredError,
  routingModelFor,
} from "../src/routing/model";
import { validateTenantPackage } from "../src/tenant-package";

const encryptionKey = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
/** Escouade (#175) : une clé Anthropic ne sert qu'avec l'adresse de son fournisseur. */
const ANTHROPIC_ADDRESS = "https://anthropic.example/v1";
const originalEnvironment = {
  OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
  ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL,
};
afterEach(() => {
  for (const [key, value] of Object.entries(originalEnvironment)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const packageModel = {
  provider: "openai" as const,
  defaultModel: "gpt-5.6-terra",
};
const anthropicModel = {
  provider: "anthropic" as const,
  defaultModel: "claude-sonnet-4-5",
};

describe("deployment API-key provider selection", () => {
  test("normalizes optional SDK base URLs and native selector URLs", () => {
    const environment = { OPENAI_BASE_URL: "", ANTHROPIC_BASE_URL: "  " };
    normalizeModelBaseUrls(environment);
    expect(environment).toEqual({});
    const custom = {
      OPENAI_BASE_URL: " https://openai.example/v1 ",
      ANTHROPIC_BASE_URL: " https://anthropic.example/v1 ",
    };
    normalizeModelBaseUrls(custom);
    expect(custom).toEqual({
      OPENAI_BASE_URL: "https://openai.example/v1",
      ANTHROPIC_BASE_URL: "https://anthropic.example/v1",
    });
    for (const [base, expected] of [
      ["https://gateway.example", "https://gateway.example/v1"],
      ["https://gateway.example/proxy", "https://gateway.example/proxy/v1"],
      [" https://gateway.example/proxy/ ", "https://gateway.example/proxy/v1"],
      ["https://gateway.example/proxy/v1/", "https://gateway.example/proxy/v1"],
      // Escouade (#486) : Anthropic n'a que `/v1`, que le SDK d'`agent-langgraph` écrit en dur. Un
      // autre segment final fait partie de la racine, ici comme dans le harnais.
      ["https://gateway.example/v2/", "https://gateway.example/v2/v1"],
    ]) {
      const environment = { ANTHROPIC_BASE_URL: base };
      normalizeModelBaseUrls(environment);
      expect(environment.ANTHROPIC_BASE_URL).toBe(expected);
      expect(anthropicMessagesUrl(environment)).toBe(`${expected}/messages`);
      normalizeModelBaseUrls(environment);
      expect(environment.ANTHROPIC_BASE_URL).toBe(expected);
    }
    // Escouade (#175) : plus d'adresse par défaut ; sans adresse, l'appel est refusé.
    for (const value of [undefined, "", "  "]) {
      expect(() => anthropicMessagesUrl({ ANTHROPIC_BASE_URL: value })).toThrow(
        "ANTHROPIC_BASE_URL n'est pas écrite",
      );
    }
    for (const value of [
      "https://gateway.example",
      "https://gateway.example/v1",
      " https://gateway.example/v1/ ",
    ]) {
      expect(anthropicMessagesUrl({ ANTHROPIC_BASE_URL: value })).toBe(
        "https://gateway.example/v1/messages",
      );
    }
  });

  test("accepts an Anthropic tenant package without changing its credential reference", () => {
    const result = validateTenantPackage({
      brand: "tenant: { id: provider-test, product_name: Provider Test }",
      agents: "agents: []",
      channels: "channels: []",
      model:
        "model: { provider: anthropic, credential_secret_ref: primary-model, default_model: claude-sonnet-4-5 }",
      knowledge: "sources: []",
      themeCss: "",
    });
    expect(result.model).toEqual({
      ...anthropicModel,
      credentialSecretRef: "primary-model",
    });
  });

  test("the desktop Anthropic choice overrides the OpenAI package model", () => {
    expect(
      runtimeModelForEnvironment(packageModel, {
        BOT_PROVIDER: " anthropic ",
        BOT_MODEL: " claude-sonnet-4-5 ",
        OPENAI_BASE_URL: "",
      }),
    ).toEqual({ ...anthropicModel, pinned: true });
    expect(
      runtimeModelForEnvironment(packageModel, {
        BOT_PROVIDER: "anthropic",
        BOT_MODEL: "",
      }),
    ).toEqual({ provider: "anthropic", defaultModel: "claude-sonnet-5-5" });
  });

  test("an unset choice preserves the package while an empty desktop provider selects OpenAI", () => {
    expect(runtimeModelForEnvironment(anthropicModel, {})).toEqual(
      anthropicModel,
    );
    expect(
      runtimeModelForEnvironment(anthropicModel, {
        BOT_PROVIDER: "",
        BOT_MODEL: "",
      }),
    ).toEqual(packageModel);
    // A model named on its own is the operator's, on OpenAI's own API too.
    expect(
      runtimeModelForEnvironment(packageModel, {
        BOT_MODEL: "named-model",
      }),
    ).toEqual({ ...packageModel, defaultModel: "named-model", pinned: true });
    expect(
      runtimeModelForEnvironment(packageModel, {
        BOT_PROVIDER: "openai",
        BOT_MODEL: "local-model",
        OPENAI_BASE_URL: "http://localhost:11434/v1",
      }),
    ).toEqual({
      provider: "openai",
      defaultModel: "local-model",
      pinned: true,
    });
  });

  test("credentials stay provider-scoped and a rotated stored key is read on the next call", async () => {
    // Escouade (#357) : chiffrée pour la ligne du coffre que la lecture rend.
    const here = credentialPlace("stored-model-credential");
    let encryptedValue = await encryptSecret(
      encryptionKey,
      "stored-anthropic-one",
      here,
    );
    const asked: unknown[] = [];
    const resolve = () =>
      resolveModelApiKey({
        encryptionKey,
        provider: "anthropic",
        keyId: "primary-model",
        reader: {
          readModelSecret: async (input) => {
            asked.push(input);
            return { id: "stored-model-credential", encryptedValue };
          },
        },
        environment: {
          ANTHROPIC_BASE_URL: ANTHROPIC_ADDRESS,
          OPENAI_API_KEY: "wrong-provider",
          ANTHROPIC_API_KEY: "environment-anthropic",
        },
      });
    expect(await resolve()).toBe("stored-anthropic-one");
    encryptedValue = await encryptSecret(
      encryptionKey,
      "stored-anthropic-two",
      here,
    );
    expect(await resolve()).toBe("stored-anthropic-two");
    expect(asked).toEqual(
      Array(2).fill({ provider: "anthropic", keyId: "primary-model" }),
    );
    const noStored = {
      encryptionKey,
      provider: "anthropic" as const,
      keyId: "primary-model",
      reader: { readModelSecret: async () => null },
    };
    expect(
      await resolveModelApiKey({
        ...noStored,
        environment: {
          ANTHROPIC_BASE_URL: ANTHROPIC_ADDRESS,
          OPENAI_API_KEY: "wrong-provider",
          ANTHROPIC_API_KEY: " synthetic-anthropic ",
        },
      }),
    ).toBe("synthetic-anthropic");
    expect(
      await resolveModelApiKey({
        ...noStored,
        environment: { OPENAI_API_KEY: "wrong-provider" },
      }),
    ).toBeNull();
    await expect(
      resolveModelApiKey({
        ...noStored,
        reader: {
          readModelSecret: async () => ({
            id: "stored-model-credential",
            encryptedValue: "corrupt",
          }),
        },
        environment: {
          ANTHROPIC_BASE_URL: ANTHROPIC_ADDRESS,
          ANTHROPIC_API_KEY: "must-not-fallback",
        },
      }),
    ).rejects.toThrow("Credential envelope is invalid");
  });

  /*
   * Escouade (#175) : seconde barrière derrière le refus du démarrage. Sans l'adresse du
   * fournisseur, aucune clé n'est rendue, ni celle du coffre ni celle de l'environnement, et le refus
   * dit quoi écrire. Sans clé du tout, rien à refuser : `null`.
   */
  test("no key is handed out without its provider's address", async () => {
    const here = credentialPlace("stored-model-credential");
    const encryptedValue = await encryptSecret(encryptionKey, "stored", here);
    const stored = {
      readModelSecret: async () => ({
        id: "stored-model-credential",
        encryptedValue,
      }),
    };
    const nothing = { readModelSecret: async () => null };
    for (const provider of ["openai", "anthropic"] as const) {
      const variable =
        provider === "openai" ? "OPENAI_BASE_URL" : "ANTHROPIC_BASE_URL";
      const key =
        provider === "openai" ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY";
      for (const blank of [{}, { [variable]: "  " }]) {
        const vault = resolveModelApiKey({
          encryptionKey,
          provider,
          keyId: "primary-model",
          reader: stored,
          environment: blank,
        });
        await expect(vault).rejects.toBeInstanceOf(ModelAddressMissingError);
        await expect(vault).rejects.toThrow(
          `Une clé de modèle est enregistrée dans Administration > Identifiants, mais ${variable} n'est pas écrite : Escouade ne s'en sert pas. Écrivez l'adresse du fournisseur dans ${variable}, puis redémarrez Escouade.`,
        );
        await expect(
          resolveModelApiKey({
            encryptionKey,
            provider,
            keyId: "primary-model",
            reader: nothing,
            environment: { ...blank, [key]: "environment-key" },
          }),
        ).rejects.toThrow(`${key} est posée, mais pas ${variable}`);
        expect(
          await resolveModelApiKey({
            encryptionKey,
            provider,
            keyId: "primary-model",
            reader: nothing,
            environment: blank,
          }),
        ).toBeNull();
      }
    }
  });
});

test.each([
  { suffix: "", prefix: "" },
  { suffix: "/proxy", prefix: "/proxy" },
  { suffix: "/v1", prefix: "" },
  { suffix: "/proxy/v1/", prefix: "/proxy" },
])(
  "Anthropic built-ins execute tools with a rotated key and base suffix '$suffix'",
  async ({ suffix, prefix }) => {
    const mock = new LLMock();
    const executed: unknown[] = [];
    const keys: (string | null)[] = [];
    const paths: string[] = [];
    let proxy: ReturnType<typeof Bun.serve> | undefined;
    try {
      const base = await mock.start();
      proxy = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          keys.push(request.headers.get("x-api-key"));
          const path = new URL(request.url).pathname;
          paths.push(path);
          return fetch(`${base}${path.slice(prefix.length)}`, {
            method: "POST",
            headers: request.headers,
            body: await request.text(),
          });
        },
      });
      process.env.ANTHROPIC_BASE_URL = `${proxy.url.origin}${suffix}`;
      normalizeModelBaseUrls();
      process.env.OPENAI_BASE_URL = base;
      mock.on({ hasToolResult: true }, { content: "The balance is 42." });
      mock.onMessage(/balance/, {
        toolCalls: [
          {
            id: "balance-call",
            name: "read_balance",
            arguments: { account: "demo" },
          },
        ],
      });
      const model = runtimeModelForEnvironment(packageModel, {
        BOT_PROVIDER: "anthropic",
        BOT_MODEL: "claude-sonnet-4-5",
      });
      const here = credentialPlace("stored-model-credential");
      let encryptedValue = await encryptSecret(
        encryptionKey,
        "stored-anthropic-one",
        here,
      );
      const resolve = () =>
        resolveModelApiKey({
          encryptionKey,
          provider: model.provider,
          keyId: "primary-model",
          // Escouade (#175) : la clé du coffre ne sert qu'avec l'adresse écrite plus haut.
          environment: process.env,
          reader: {
            readModelSecret: async () => ({
              id: "stored-model-credential",
              encryptedValue,
            }),
          },
        });
      for (const key of ["stored-anthropic-one", "stored-anthropic-two"]) {
        encryptedValue = await encryptSecret(encryptionKey, key, here);
        const agents = await resolveRuntimeAgents(
          async () => [
            {
              id: "general-assistant",
              name: "General Assistant",
              type: "built_in",
              systemPrompt: "Answer using the granted balance tool.",
            },
          ],
          model,
          resolve,
          undefined,
          async () => [
            {
              name: "read_balance",
              ref: "bank/read_balance",
              description: "Read the balance.",
              parameters: z.object({ account: z.string() }),
              execute: async (args) => {
                executed.push(args);
                return "42";
              },
            },
          ],
        );
        const agent = agents["general-assistant"]?.clone();
        if (!agent) throw new Error("The built-in agent was not constructed");
        agent.addMessage({
          id: "request",
          role: "user",
          content: "Read my balance.",
        });
        await agent.runAgent();
        expect(agent.messages.at(-1)).toMatchObject({
          role: "assistant",
          content: "The balance is 42.",
        });
      }
      expect(executed).toEqual([{ account: "demo" }, { account: "demo" }]);
      const requests = mock.getRequests();
      expect(requests).toHaveLength(4);
      expect(requests.map((entry) => entry.path)).toEqual(
        Array(4).fill("/v1/messages"),
      );
      expect(paths).toEqual(Array(4).fill(`${prefix}/v1/messages`));
      expect(keys).toEqual([
        "stored-anthropic-one",
        "stored-anthropic-one",
        "stored-anthropic-two",
        "stored-anthropic-two",
      ]);
      expect(
        requests.every((entry) => entry.body?.model === "claude-sonnet-4-5"),
      ).toBe(true);
      expect(requests[1]?.body?.messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ role: "tool", content: "42" }),
        ]),
      );
    } finally {
      await proxy?.stop(true);
      await mock.stop();
    }
  },
);

/*
 * Escouade (#175) : une clé de modèle au coffre sans l'adresse de son fournisseur est ignorée. Le
 * roster se construit, et le tour d'un collègue IA intégré est refusé avec le texte prévu, sans
 * qu'aucune requête ne parte.
 */
test.each([
  { provider: "openai" as const, defaultModel: "gpt-5.6-terra" },
  { provider: "anthropic" as const, defaultModel: "claude-sonnet-4-5" },
])(
  "a stored $provider key without its address: every built-in turn is refused, nothing is sent",
  async (model) => {
    const variable =
      model.provider === "openai" ? "OPENAI_BASE_URL" : "ANTHROPIC_BASE_URL";
    const sent: string[] = [];
    const interception = spyOn(globalThis, "fetch").mockImplementation(((
      input: string | URL | Request,
    ) => {
      sent.push(String(input instanceof Request ? input.url : input));
      return Promise.resolve(new Response("{}"));
    }) as typeof fetch);
    try {
      process.env.ANTHROPIC_BASE_URL = "";
      process.env.OPENAI_BASE_URL = "";
      normalizeModelBaseUrls();
      const here = credentialPlace("stored-model-credential");
      const encryptedValue = await encryptSecret(encryptionKey, "stored", here);
      const agents = await resolveRuntimeAgents(
        async () => [
          {
            id: "general-assistant",
            name: "General Assistant",
            type: "built_in",
            systemPrompt: "Answer simply.",
          },
        ],
        model,
        () =>
          resolveModelApiKey({
            encryptionKey,
            provider: model.provider,
            keyId: "primary-model",
            environment: process.env,
            reader: {
              readModelSecret: async () => ({
                id: "stored-model-credential",
                encryptedValue,
              }),
            },
          }),
      );
      const agent = agents["general-assistant"]?.clone();
      if (!agent) throw new Error("The built-in agent was not constructed");
      agent.addMessage({ id: "request", role: "user", content: "Hello" });
      const failure = await agent.runAgent().then(
        () => null,
        (error: Error) => error.message,
      );
      expect(failure).toBe(
        `Une clé de modèle est enregistrée dans Administration > Identifiants, mais ${variable} n'est pas écrite : Escouade ne s'en sert pas. Écrivez l'adresse du fournisseur dans ${variable}, puis redémarrez Escouade.`,
      );
      expect(sent).toEqual([]);
    } finally {
      interception.mockRestore();
    }
  },
);

test.each([
  {
    provider: "anthropic" as const,
    defaultModel: "claude-sonnet-4-5",
    expectedUrl: "https://api.anthropic.com/v1/messages",
  },
  {
    provider: "openai" as const,
    defaultModel: "gpt-5.6-terra",
    expectedUrl: "https://api.openai.com/v1/responses",
  },
])(
  "blank base URLs reach the official $provider endpoint through the real SDK",
  async ({ expectedUrl, ...model }) => {
    const mock = new LLMock();
    const originalFetch = globalThis.fetch;
    const urls: string[] = [];
    const keys: (string | null)[] = [];
    let interception:
      | ReturnType<typeof spyOn<typeof globalThis, "fetch">>
      | undefined;
    try {
      const base = await mock.start();
      mock.onMessage("Hello", { content: "Hello back." });
      process.env.ANTHROPIC_BASE_URL = "";
      process.env.OPENAI_BASE_URL = "";
      normalizeModelBaseUrls();
      // Keep the SDK's request intact while redirecting only its transport to local fake HTTP.
      interception = spyOn(globalThis, "fetch").mockImplementation(
        (input, init) => {
          const request = new Request(input, init);
          urls.push(request.url);
          keys.push(
            request.headers.get(
              model.provider === "anthropic" ? "x-api-key" : "authorization",
            ),
          );
          return originalFetch(`${base}${new URL(request.url).pathname}`, {
            method: request.method,
            headers: request.headers,
            body: request.body,
          });
        },
      );
      const agents = await resolveRuntimeAgents(
        async () => [
          {
            id: "general-assistant",
            name: "General Assistant",
            type: "built_in",
            systemPrompt: "Answer simply.",
          },
        ],
        model,
        async () => "synthetic-key",
      );
      const agent = agents["general-assistant"]?.clone();
      if (!agent) throw new Error("The built-in agent was not constructed");
      agent.addMessage({ id: "request", role: "user", content: "Hello" });
      await agent.runAgent();
      expect(agent.messages.at(-1)).toMatchObject({
        role: "assistant",
        content: "Hello back.",
      });
      expect(urls).toEqual([expectedUrl]);
      expect(keys).toEqual([
        model.provider === "anthropic"
          ? "synthetic-key"
          : "Bearer synthetic-key",
      ]);
    } finally {
      interception?.mockRestore();
      await mock.stop();
    }
  },
);

test("the production selector speaks native Anthropic and rereads its key", async () => {
  const seen: {
    path: string;
    key: string | null;
    authorization: string | null;
    version: string | null;
    body: Record<string, unknown>;
  }[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      seen.push({
        path: new URL(request.url).pathname,
        key: request.headers.get("x-api-key"),
        authorization: request.headers.get("authorization"),
        version: request.headers.get("anthropic-version"),
        body: await request.json(),
      });
      return Response.json({
        content: [
          { type: "thinking", thinking: "private" },
          { type: "text", text: '{"skills":' },
          { type: "text", text: '["bank"]}' },
        ],
      });
    },
  });
  try {
    process.env.ANTHROPIC_BASE_URL = `${server.url.origin}/v1/`;
    process.env.OPENAI_BASE_URL = `${server.url.origin}/v1`;
    let key = "synthetic-one";
    const complete = createModelCompleter({
      model: anthropicModel,
      resolveApiKey: async () => key,
    });
    expect(await complete("Choose bank tools; return JSON.")).toBe(
      '{"skills":["bank"]}',
    );
    key = "synthetic-two";
    expect(await complete("Choose bank tools; return JSON.")).toBe(
      '{"skills":["bank"]}',
    );
    expect(seen.map((entry) => entry.key)).toEqual([
      "synthetic-one",
      "synthetic-two",
    ]);
    for (const entry of seen) {
      expect(entry.path).toBe("/v1/messages");
      expect(entry.authorization).toBeNull();
      expect(entry.version).toBe("2023-06-01");
      expect(entry.body).toMatchObject({
        model: "claude-sonnet-4-5",
        max_tokens: expect.any(Number),
        messages: [
          { role: "user", content: "Choose bank tools; return JSON." },
        ],
      });
      expect(entry.body).not.toHaveProperty("response_format");
      expect(entry.body).not.toHaveProperty("temperature");
    }
  } finally {
    await server.stop(true);
  }
});

async function bounded<T>(promise: Promise<T>, boundary: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Fixture ${boundary} timed out`)),
          1500,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

test("cancelling an Anthropic selector closes its in-flight HTTP request", async () => {
  const entered = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      await request.text();
      request.signal.addEventListener("abort", () => closed.resolve(), {
        once: true,
      });
      entered.resolve();
      await release.promise;
      return Response.json({ content: [{ type: "text", text: "late reply" }] });
    },
  });
  try {
    process.env.ANTHROPIC_BASE_URL = server.url.origin;
    process.env.OPENAI_BASE_URL = server.url.origin;
    const controller = new AbortController();
    const complete = createModelCompleter({
      model: anthropicModel,
      resolveApiKey: async () => "synthetic-key",
    });
    const run = complete("Choose tools.", controller.signal);
    const outcome = run.then(
      () => ({ rejected: false }),
      () => ({ rejected: true }),
    );
    await bounded(entered.promise, "request arrival");
    controller.abort();
    expect(await bounded(outcome, "fetch abort")).toEqual({ rejected: true });
    await bounded(closed.promise, "server abort");
  } finally {
    release.resolve();
    await server.stop(true);
  }
}, 5000);

describe("the router's fast model", () => {
  // Escouade (#175) : plus de petit modèle deviné, ni sans adresse ni derrière une passerelle.
  test("guesses no model, with or without an address", () => {
    expect(routingModelFor(anthropicModel, {})).toBeUndefined();
    expect(routingModelFor(packageModel, {})).toBeUndefined();
    expect(
      routingModelFor(packageModel, { OPENAI_BASE_URL: "https://gw/v1" }),
    ).toBeUndefined();
    expect(
      routingModelFor(anthropicModel, { ANTHROPIC_BASE_URL: "https://gw" }),
    ).toBeUndefined();
    expect(
      routingModelFor(anthropicModel, { OPENAI_BASE_URL: "https://gw/v1" }),
    ).toBeUndefined();
  });

  test("ROUTER_MODEL wins everywhere, a gateway included; blank is unset", () => {
    expect(
      routingModelFor(packageModel, {
        ROUTER_MODEL: " gw/small ",
        OPENAI_BASE_URL: "https://gw/v1",
      }),
    ).toBe("gw/small");
    expect(
      routingModelFor(packageModel, { ROUTER_MODEL: "  " }),
    ).toBeUndefined();
  });

  test("asks the fast model first and the deployment's model only when it is refused", async () => {
    const asked: string[] = [];
    let refuse = false;
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        const body = (await request.json()) as { model: string };
        asked.push(body.model);
        if (refuse && body.model === "gpt-6-luna")
          return Response.json({ error: "no access" }, { status: 404 });
        return Response.json({
          choices: [{ message: { content: `{"from":"${body.model}"}` } }],
        });
      },
    });
    try {
      process.env.OPENAI_BASE_URL = `${server.url.origin}/v1`;
      const complete = createModelCompleter({
        model: packageModel,
        resolveApiKey: async () => "synthetic-key",
        fastModel: "gpt-6-luna",
      });
      expect(await complete("Pick one.")).toBe('{"from":"gpt-6-luna"}');
      expect(asked).toEqual(["gpt-6-luna"]);

      asked.length = 0;
      refuse = true;
      expect(await complete("Pick one.")).toBe('{"from":"gpt-5.6-terra"}');
      expect(asked).toEqual(["gpt-6-luna", "gpt-5.6-terra"]);
    } finally {
      await server.stop(true);
    }
  });

  test("a fast model given as a function is asked for on every call, so the allowlist applies at once", async () => {
    const asked: string[] = [];
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        const { model } = (await request.json()) as { model: string };
        asked.push(model);
        return Response.json({
          choices: [{ message: { content: `{"from":"${model}"}` } }],
        });
      },
    });
    try {
      process.env.OPENAI_BASE_URL = `${server.url.origin}/v1`;
      let allowed = true;
      const complete = createModelCompleter({
        model: packageModel,
        resolveApiKey: async () => "synthetic-key",
        fastModel: () => (allowed ? "gpt-6-luna" : undefined),
      });
      await complete("Pick one.");
      allowed = false;
      await complete("Pick one.");
      expect(asked).toEqual(["gpt-6-luna", packageModel.defaultModel]);
    } finally {
      await server.stop(true);
    }
  });

  test("a fast model that is the deployment's own is asked once", async () => {
    const asked: string[] = [];
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        asked.push(((await request.json()) as { model: string }).model);
        return Response.json({ error: "down" }, { status: 500 });
      },
    });
    try {
      process.env.OPENAI_BASE_URL = `${server.url.origin}/v1`;
      const complete = createModelCompleter({
        model: packageModel,
        resolveApiKey: async () => "synthetic-key",
        fastModel: packageModel.defaultModel,
      });
      await expect(complete("Pick one.")).rejects.toThrow(
        "router model answered 500",
      );
      expect(asked).toEqual([packageModel.defaultModel]);
    } finally {
      await server.stop(true);
    }
  });
});

describe("an answer held to a schema", () => {
  const schema = {
    name: "boundary_rule",
    schema: {
      type: "object",
      properties: { rule: { type: "string" } },
      required: ["rule"],
      additionalProperties: false,
    },
  };

  test("Anthropic is asked through output_config.format, with the caller's output cap", async () => {
    const bodies: Record<string, unknown>[] = [];
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        bodies.push((await request.json()) as Record<string, unknown>);
        return Response.json({
          content: [{ type: "text", text: '{"rule":"true"}' }],
        });
      },
    });
    try {
      process.env.ANTHROPIC_BASE_URL = server.url.origin;
      const complete = createModelCompleter({
        model: anthropicModel,
        resolveApiKey: async () => "synthetic-key",
        maxTokens: 16_000,
      });
      expect(await complete("Write it.", undefined, { schema })).toBe(
        '{"rule":"true"}',
      );
      expect(bodies[0]).toMatchObject({
        max_tokens: 16_000,
        output_config: {
          format: { type: "json_schema", schema: schema.schema },
        },
      });
      expect(bodies[0]).not.toHaveProperty("response_format");
    } finally {
      await server.stop(true);
    }
  });

  test("a model that refuses the schema with a 400 is asked once more without it", async () => {
    const bodies: Record<string, unknown>[] = [];
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(request) {
        const body = (await request.json()) as Record<string, unknown>;
        bodies.push(body);
        const format = (body.response_format as { type?: string }).type;
        return format === "json_schema"
          ? Response.json(
              { error: { message: "response_format json_schema unsupported" } },
              { status: 400 },
            )
          : Response.json({
              choices: [{ message: { content: '{"rule":"true"}' } }],
            });
      },
    });
    try {
      process.env.OPENAI_BASE_URL = `${server.url.origin}/v1`;
      const complete = createModelCompleter({
        model: packageModel,
        resolveApiKey: async () => "synthetic-key",
      });
      expect(await complete("Write it.", undefined, { schema })).toBe(
        '{"rule":"true"}',
      );
      expect(bodies.map((body) => body.response_format)).toEqual([
        {
          type: "json_schema",
          json_schema: {
            name: "boundary_rule",
            schema: schema.schema,
            strict: true,
          },
        },
        { type: "json_object" },
      ]);
    } finally {
      await server.stop(true);
    }
  });

  test("no key and no plan is its own error, so a caller can say a model is needed", async () => {
    const complete = createModelCompleter({
      model: packageModel,
      resolveApiKey: async () => null,
    });
    await expect(complete("Write it.")).rejects.toBeInstanceOf(
      ModelNotConfiguredError,
    );
  });
});
