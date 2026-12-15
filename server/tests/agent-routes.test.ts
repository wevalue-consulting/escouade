import { describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import {
  AgentNotFoundError,
  AgentNotManageableError,
  type AgentProfileStore,
  ProtectedAgentError,
} from "../src/agents/profile-store";
import type {
  AgentProfile,
  CreateAgentInput,
} from "../src/agents/profile-types";
import { createAgentRoutes, parseAgentInput } from "../src/agents/routes";
import { createApp } from "../src/app";
import type { AppVariables, AuthenticatedActor } from "../src/auth/guards";
import { loadConfig } from "../src/config";
import type { SharedUseStore } from "../src/plugins/shared-use-store";
import { testEnvironment } from "./support/environment";

const actor = {
  id: "user-1",
  email: "member@openbot.test",
  role: "user",
} as const;

const validInput: CreateAgentInput = {
  name: "Expense Manager",
  title: "Finance Operations",
  roleDescription:
    "Review receipts, categorize expenses, and prepare reimbursement reports.",
  visibility: "private",
};

function profile(overrides: Partial<AgentProfile> = {}): AgentProfile {
  return {
    id: "agent-1",
    name: validInput.name,
    title: validInput.title,
    roleDescription: validInput.roleDescription,
    avatarSeed: "expense-manager",
    visibility: validInput.visibility,
    ownerUserId: actor.id,
    systemOwned: false,
    hidden: false,
    pinned: false,
    deletedAt: null,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    ...overrides,
  };
}

type StoreCall = [method: keyof AgentProfileStore, ...arguments_: unknown[]];

function fakeStore(
  overrides: Partial<AgentProfileStore> = {},
): AgentProfileStore & { calls: StoreCall[] } {
  const calls: StoreCall[] = [];
  const base: AgentProfileStore = {
    async list(receivedActor, hidden) {
      calls.push(["list", receivedActor, hidden]);
      return [profile()];
    },
    async get(receivedActor, id) {
      calls.push(["get", receivedActor, id]);
      return profile({ id });
    },
    async getWithin(_executor, receivedActor, id) {
      calls.push(["getWithin", receivedActor, id]);
      return profile({ id });
    },
    async create(receivedActor, input) {
      calls.push(["create", receivedActor, input]);
      return profile({ ...input });
    },
    async update(receivedActor, id, input) {
      calls.push(["update", receivedActor, id, input]);
      return profile({ id, ...input });
    },
    async duplicate(receivedActor, id) {
      calls.push(["duplicate", receivedActor, id]);
      return profile({ id: `${id}-copy`, visibility: "private" });
    },
    async setHidden(receivedActor, id, hidden) {
      calls.push(["setHidden", receivedActor, id, hidden]);
    },
    async setPinned(receivedActor, id, pinned) {
      calls.push(["setPinned", receivedActor, id, pinned]);
    },
    async softDelete(receivedActor, id) {
      calls.push(["softDelete", receivedActor, id]);
    },
    async externalHolder(id) {
      calls.push(["externalHolder", id]);
      return { ownerRole: "admin", fromPackage: false };
    },
    // Escouade : le faux magasin complet, pour que `server/tests` se vérifie sans ligne dans
    // `typecheck-baseline.txt`. Aucune route testée ici ne s'en sert.
    async issueCallbackToken(receivedActor, id) {
      calls.push(["issueCallbackToken", receivedActor, id]);
      return "callback-token";
    },
    async revokeCallbackToken(receivedActor, id) {
      calls.push(["revokeCallbackToken", receivedActor, id]);
    },
    async agentForCallbackToken(hash) {
      calls.push(["agentForCallbackToken", hash]);
      return null;
    },
  };

  return Object.assign(base, overrides, { calls });
}

const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
  context,
  next,
) => {
  context.set("actor", actor);
  await next();
};

function appFor(
  store: AgentProfileStore,
  middleware: MiddlewareHandler<{ Variables: AppVariables }> = requireUser,
) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.route("/", createAgentRoutes(store, middleware));
  return app;
}

async function json(response: Response) {
  return response.json();
}

describe("agent input parser", () => {
  test.each([[null], [[]], ["input"], [42], [true]])(
    "rejects a non-object root: %p",
    (input) => {
      expect(parseAgentInput(input)).toEqual({
        ok: false,
        error: "Agent input must be a JSON object.",
      });
    },
  );

  test.each([
    ["name", undefined, "Name must be text between 1 and 80 characters."],
    ["name", 12, "Name must be text between 1 and 80 characters."],
    ["name", "   ", "Name must be text between 1 and 80 characters."],
    ["name", "n".repeat(81), "Name must be text between 1 and 80 characters."],
    ["title", undefined, "Title must be text of 120 characters or fewer."],
    ["title", false, "Title must be text of 120 characters or fewer."],
    [
      "title",
      "t".repeat(121),
      "Title must be text of 120 characters or fewer.",
    ],
    [
      "roleDescription",
      undefined,
      "What it does must be text between 1 and 1000 characters.",
    ],
    [
      "roleDescription",
      {},
      "What it does must be text between 1 and 1000 characters.",
    ],
    [
      "roleDescription",
      "   ",
      "What it does must be text between 1 and 1000 characters.",
    ],
    [
      "roleDescription",
      "r".repeat(1001),
      "What it does must be text between 1 and 1000 characters.",
    ],
    ["visibility", undefined, "Visibility must be public or private."],
    ["visibility", 1, "Visibility must be public or private."],
    ["visibility", "   ", "Visibility must be public or private."],
    ["visibility", "friends", "Visibility must be public or private."],
  ])("rejects invalid %s values", (field, value, error) => {
    expect(parseAgentInput({ ...validInput, [field]: value })).toEqual({
      ok: false,
      error,
    });
  });

  test.each([
    ["name", "n", "n"],
    ["name", ` ${"n".repeat(80)} `, "n".repeat(80)],
    ["title", "", ""],
    ["title", "\n\t", ""],
    ["title", "t", "t"],
    ["title", ` ${"t".repeat(120)} `, "t".repeat(120)],
    ["roleDescription", "r", "r"],
    ["roleDescription", ` ${"r".repeat(1000)} `, "r".repeat(1000)],
    ["visibility", " public ", "public"],
    ["visibility", " private ", "private"],
  ])("accepts and trims boundary %s values", (field, value, trimmed) => {
    const result = parseAgentInput({ ...validInput, [field]: value });

    expect(result).toEqual({
      ok: true,
      value: { ...validInput, [field]: trimmed },
    });
  });

  test("trims every accepted field and ignores forged fields", () => {
    expect(
      parseAgentInput({
        name: "  Expense Manager  ",
        title: "  Finance Operations  ",
        roleDescription: "  Reviews receipts.  ",
        visibility: " private ",
        id: "forged-agent",
        ownerUserId: "attacker",
        // Escouade : la tête choisie est un vrai champ, validé (tete-NN ou graine courte).
        avatarSeed: "tete-05",
        deletedAt: "now",
        systemOwned: true,
        // `endpoint` is a real field for BYO-agent; validation protects it rather than refusing it
        // as a forged field. See agent-endpoint.test.ts.
        endpoint: "https://agents.example.com/ag-ui",
      }),
    ).toEqual({
      ok: true,
      value: {
        name: "Expense Manager",
        title: "Finance Operations",
        roleDescription: "Reviews receipts.",
        visibility: "private",
        endpoint: "https://agents.example.com/ag-ui",
        avatarSeed: "tete-05",
      },
    });
  });
});

describe("la tête de Dr Éclosion (#851)", () => {
  test("ne se choisit pas : demandée, elle est ignorée comme une graine absente", () => {
    expect(
      parseAgentInput({ ...validInput, avatarSeed: "savant-fou" }),
    ).toEqual({ ok: true, value: validInput });
    // Une autre graine passe toujours, même voisine.
    expect(
      parseAgentInput({ ...validInput, avatarSeed: "Savant-Fou" }),
    ).toEqual({ ok: true, value: { ...validInput, avatarSeed: "Savant-Fou" } });
  });

  test("ni la création ni la modification ne la donnent", async () => {
    const store = fakeStore();
    const admin = { ...actor, role: "admin" } as const;
    const app = appFor(store, async (context, next) => {
      context.set("actor", admin);
      await next();
    });
    for (const [path, method] of [
      ["/", "POST"],
      ["/agent-1", "PATCH"],
    ] as const) {
      const response = await app.request(`http://openbot.test${path}`, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...validInput, avatarSeed: "savant-fou" }),
      });
      expect(response.status).toBe(method === "POST" ? 201 : 200);
    }
    const written = store.calls.filter(
      ([name]) => name === "create" || name === "update",
    );
    expect(written).toHaveLength(2);
    for (const call of written) {
      expect(call.at(-1)).toMatchObject(validInput);
      expect(call.at(-1)).not.toHaveProperty("avatarSeed");
    }
  });
});

describe("agent lifecycle routes", () => {
  test("attaches authentication middleware to every route before calling the store", async () => {
    const store = fakeStore();
    const denied: MiddlewareHandler<{ Variables: AppVariables }> = (context) =>
      Promise.resolve(context.json({ error: "denied" }, 401));
    const app = appFor(store, denied);
    const requests: [string, RequestInit?][] = [
      ["/"],
      ["/agent-1"],
      ["/", { method: "POST", body: JSON.stringify(validInput) }],
      ["/agent-1", { method: "PATCH", body: JSON.stringify(validInput) }],
      ["/agent-1/duplicate", { method: "POST" }],
      ["/agent-1/hide", { method: "POST" }],
      ["/agent-1/unhide", { method: "POST" }],
      ["/agent-1", { method: "DELETE" }],
    ];

    for (const [path, init] of requests) {
      const response = await app.request(`http://openbot.test${path}`, init);
      expect(response.status).toBe(401);
    }
    expect(store.calls).toEqual([]);
  });

  test("uses only the authenticated context actor and parses hidden as exact true", async () => {
    const store = fakeStore();
    const app = appFor(store);

    for (const query of [
      "",
      "?hidden=false",
      "?hidden=True",
      "?hidden=1",
      "?hidden=true",
    ]) {
      expect((await app.request(`http://openbot.test/${query}`)).status).toBe(
        200,
      );
    }

    expect(store.calls).toEqual([
      ["list", actor, false],
      ["list", actor, false],
      ["list", actor, false],
      ["list", actor, false],
      ["list", actor, true],
    ]);
  });

  test("serves every lifecycle route with its contract status and store operation", async () => {
    const store = fakeStore();
    const app = appFor(store);

    const list = await app.request("http://openbot.test/");
    const detail = await app.request("http://openbot.test/agent-1");
    const created = await app.request("http://openbot.test/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validInput),
    });
    const updated = await app.request("http://openbot.test/agent-1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validInput),
    });
    const duplicated = await app.request(
      "http://openbot.test/agent-1/duplicate",
      {
        method: "POST",
      },
    );
    const hidden = await app.request("http://openbot.test/agent-1/hide", {
      method: "POST",
    });
    const unhidden = await app.request("http://openbot.test/agent-1/unhide", {
      method: "POST",
    });
    const pinned = await app.request("http://openbot.test/agent-1/pin", {
      method: "POST",
    });
    const unpinned = await app.request("http://openbot.test/agent-1/unpin", {
      method: "POST",
    });
    const deleted = await app.request("http://openbot.test/agent-1", {
      method: "DELETE",
    });

    expect(list.status).toBe(200);
    expect(detail.status).toBe(200);
    expect(created.status).toBe(201);
    expect(updated.status).toBe(200);
    expect(duplicated.status).toBe(201);
    expect(hidden.status).toBe(204);
    expect(unhidden.status).toBe(204);
    expect(pinned.status).toBe(204);
    expect(unpinned.status).toBe(204);
    expect(deleted.status).toBe(204);
    expect(store.calls).toEqual([
      ["list", actor, false],
      ["get", actor, "agent-1"],
      /*
       * `create` carries a system prompt and `update` does not, and that difference is the point.
       * This input names no endpoint, so on a deployment with no Bot in the box the coworker runs
       * here on its own role description rather than being refused — the form calls the endpoint
       * optional and it now is. `update` is deliberately untouched: changing an existing Bot's type
       * is a different act and must not happen through the edit path.
       *
       * The other create in this file passes an endpoint and correctly gets no prompt.
       */
      [
        "create",
        actor,
        { ...validInput, systemPrompt: validInput.roleDescription },
      ],
      // Escouade (#549) : rendre privé lit l'avant, pour faire d'abord le retrait d'accès s'il était public.
      ["get", actor, "agent-1"],
      ["update", actor, "agent-1", validInput],
      // Escouade : un non-administrateur ne copie pas un collègue IA externe, la route lit l'original.
      ["get", actor, "agent-1"],
      ["duplicate", actor, "agent-1"],
      ["setHidden", actor, "agent-1", true],
      ["setHidden", actor, "agent-1", false],
      ["setPinned", actor, "agent-1", true],
      ["setPinned", actor, "agent-1", false],
      ["softDelete", actor, "agent-1"],
    ]);
  });

  /*
   * Escouade (#1469) : sans ordinateur sur le déploiement, le profil le dit, et l'écran ne propose
   * plus d'outil d'ordinateur. Avec un ordinateur, ou sans rien dire, le profil reste celui d'avant.
   */
  test.each([
    { computer: false, attendu: true },
    { computer: true, attendu: undefined },
    { computer: undefined, attendu: undefined },
  ])(
    "le profil dit s'il n'y a pas d'ordinateur ici (%o)",
    async ({ computer, attendu }) => {
      const store = fakeStore({
        async list() {
          return [profile()];
        },
        async get() {
          return profile();
        },
      });
      const app = new Hono<{ Variables: AppVariables }>();
      app.route(
        "/",
        createAgentRoutes(
          store,
          requireUser,
          false,
          undefined,
          new Set(),
          undefined,
          true,
          undefined,
          undefined,
          undefined,
          { available: false, ...(computer === undefined ? {} : { computer }) },
        ),
      );
      const liste = await json(await app.request("http://openbot.test/"));
      const un = await json(await app.request("http://openbot.test/agent-1"));
      for (const agent of [liste.agents[0], un.agent]) {
        expect(agent.sansOrdinateur).toBe(attendu);
        expect("sansOrdinateur" in agent).toBe(attendu !== undefined);
        // Le droit de la personne sur le poste ne change pas.
        expect(agent.canUseComputer).toBe(true);
      }
    },
  );

  test("projects exact DTO fields and computes permissions for the authenticated actor", async () => {
    const store = fakeStore({
      async list() {
        return [
          profile(),
          profile({ id: "agent-2", ownerUserId: "user-2" }),
          profile({
            id: "system-agent",
            ownerUserId: null,
            systemOwned: true,
            visibility: "public",
          }),
        ];
      },
    });

    const response = await appFor(store).request("http://openbot.test/");

    expect(await json(response)).toEqual({
      agents: [
        {
          id: "agent-1",
          name: validInput.name,
          title: validInput.title,
          roleDescription: validInput.roleDescription,
          avatarSeed: "expense-manager",
          assignedToMe: false,
          visibility: "private",
          hidden: false,
          pinned: false,
          systemOwned: false,
          canManage: true,
          canUseComputer: true,
          mine: true,
          builtIn: false,
          endpoint: null,
          runsOnOpenBotModel: true,
          keyFromOpenBot: false,
          outilsDansLeServeur: true,
          hasAuth: false,
          hasCallbackToken: false,
          isolated: false,
          isolationActive: false,
          isolationOffReason: null,
        },
        {
          id: "agent-2",
          name: validInput.name,
          title: validInput.title,
          roleDescription: validInput.roleDescription,
          avatarSeed: "expense-manager",
          assignedToMe: false,
          visibility: "private",
          hidden: false,
          pinned: false,
          systemOwned: false,
          canManage: false,
          canUseComputer: false,
          mine: false,
          builtIn: false,
          endpoint: null,
          runsOnOpenBotModel: true,
          keyFromOpenBot: false,
          outilsDansLeServeur: true,
          hasAuth: false,
          hasCallbackToken: false,
          isolated: false,
          isolationActive: false,
          isolationOffReason: null,
        },
        {
          id: "system-agent",
          name: validInput.name,
          title: validInput.title,
          roleDescription: validInput.roleDescription,
          avatarSeed: "expense-manager",
          assignedToMe: false,
          visibility: "public",
          hidden: false,
          pinned: false,
          systemOwned: true,
          canManage: false,
          canUseComputer: true,
          mine: false,
          builtIn: false,
          endpoint: null,
          runsOnOpenBotModel: true,
          keyFromOpenBot: false,
          outilsDansLeServeur: true,
          hasAuth: false,
          hasCallbackToken: false,
          isolated: false,
          isolationActive: false,
          isolationOffReason: null,
        },
      ],
    });
  });

  /*
   * Escouade (#1487) : le profil dit si les outils du collègue IA s'appellent dans le serveur même,
   * par le moteur natif, sans rappel ni jeton. Vrai sans adresse seulement : le collègue IA que ce
   * déploiement fait tourner à une adresse rappelle le serveur, comme un agent externe, même s'il
   * reçoit la clé du déploiement à chaque tour (`keyFromOpenBot`).
   */
  test("le profil dit si les outils s'appellent dans le serveur même", async () => {
    const MANAGED = "http://agent-langgraph:4201/ag-ui";
    const store = fakeStore({
      async list() {
        return [
          profile({ id: "ici", endpoint: null }),
          profile({ id: "gere", endpoint: MANAGED }),
          profile({
            id: "externe",
            endpoint: "https://agent.example.test/ag-ui",
          }),
        ];
      },
    });
    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/",
      createAgentRoutes(
        store,
        requireUser,
        false,
        undefined,
        new Set(),
        undefined,
        true,
        MANAGED,
        undefined,
        { token: "jeton-du-deploiement", endpoints: [new URL(MANAGED)] },
      ),
    );
    const body = (await json(await app.request("http://openbot.test/"))) as {
      agents: {
        id: string;
        outilsDansLeServeur: boolean;
        keyFromOpenBot: boolean;
        builtIn: boolean;
      }[];
    };
    expect(
      body.agents.map(
        ({ id, outilsDansLeServeur, keyFromOpenBot, builtIn }) => ({
          id,
          outilsDansLeServeur,
          keyFromOpenBot,
          builtIn,
        }),
      ),
    ).toEqual([
      {
        id: "ici",
        outilsDansLeServeur: true,
        keyFromOpenBot: false,
        builtIn: false,
      },
      {
        id: "gere",
        outilsDansLeServeur: false,
        keyFromOpenBot: true,
        builtIn: true,
      },
      {
        id: "externe",
        outilsDansLeServeur: false,
        keyFromOpenBot: false,
        builtIn: false,
      },
    ]);
  });

  test("separates ownership from permission for an administrator", async () => {
    const administrator: AuthenticatedActor = {
      id: "admin-1",
      email: "admin@openbot.test",
      role: "admin",
    };
    const requireAdministrator: MiddlewareHandler<{
      Variables: AppVariables;
    }> = async (context, next) => {
      context.set("actor", administrator);
      await next();
    };
    const store = fakeStore({
      async list() {
        return [
          profile({ id: "theirs", ownerUserId: "user-1" }),
          profile({ id: "ours", ownerUserId: administrator.id }),
        ];
      },
    });

    const body = (await json(
      await appFor(store, requireAdministrator).request("http://openbot.test/"),
    )) as { agents: { id: string; canManage: boolean; mine: boolean }[] };

    // An administrator may manage everybody's coworkers but only created their own. A roster that
    // split on `canManage` would file somebody else's private coworker under theirs.
    expect(body.agents).toEqual([
      expect.objectContaining({ id: "theirs", canManage: true, mine: false }),
      expect.objectContaining({ id: "ours", canManage: true, mine: true }),
    ]);
  });

  test.each(["", " \n\t "])(
    "persists an empty title for create and update: %p",
    async (title) => {
      const store = fakeStore();
      const app = appFor(store);
      for (const [path, method] of [
        ["/", "POST"],
        ["/agent-1", "PATCH"],
      ] as const) {
        const response = await app.request(`http://openbot.test${path}`, {
          method,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...validInput, title }),
        });
        expect(response.status).toBe(method === "POST" ? 201 : 200);
      }
      const expected = {
        ...validInput,
        title: "",
        auth: undefined,
        endpoint: undefined,
      };
      expect(store.calls).toEqual([
        [
          "create",
          actor,
          { ...expected, systemPrompt: validInput.roleDescription },
        ],
        // Escouade (#549) : rendre privé lit l'avant, pour faire d'abord le retrait d'accès s'il était public.
        ["get", actor, "agent-1"],
        ["update", actor, "agent-1", expected],
      ]);
    },
  );

  test("never forwards forged create or update fields", async () => {
    const store = fakeStore();
    // Escouade : une adresse externe est réservée aux administrateurs (external-bots.integration.test.ts).
    const admin = { ...actor, role: "admin" } as const;
    const app = appFor(store, async (context, next) => {
      context.set("actor", admin);
      await next();
    });
    const body = {
      name: "  Expense Manager  ",
      title: "  Finance Operations  ",
      roleDescription: `  ${validInput.roleDescription}  `,
      visibility: " private ",
      id: "forged-agent",
      ownerUserId: "attacker",
      // Escouade : la tête choisie est un vrai champ, comme l'adresse.
      avatarSeed: "tete-05",
      deletedAt: "now",
      systemOwned: true,
      // A real field now, not a forged one; the rest of this list still is.
      endpoint: "https://agents.example.com/ag-ui",
    };

    for (const [path, method] of [
      ["/", "POST"],
      ["/agent-1", "PATCH"],
    ] as const) {
      const response = await app.request(`http://openbot.test${path}`, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(method === "POST" ? 201 : 200);
    }

    // The endpoint reaches the store because it is a real field; everything else forged does not.
    const expected = {
      ...validInput,
      endpoint: "https://agents.example.com/ag-ui",
      avatarSeed: "tete-05",
    };
    expect(store.calls).toEqual([
      ["create", admin, expected],
      // Repointer vers une adresse externe : la route lit l'adresse actuelle et le propriétaire.
      ["get", admin, "agent-1"],
      ["externalHolder", "agent-1"],
      // Escouade (#549) : rendre privé lit l'avant, pour faire d'abord le retrait d'accès s'il était public.
      ["get", admin, "agent-1"],
      ["update", admin, "agent-1", expected],
    ]);
  });

  test.each([
    ["POST", "/"],
    ["PATCH", "/agent-1"],
  ])("requires a valid full JSON object for %s %s", async (method, path) => {
    const store = fakeStore();
    const app = appFor(store);
    const malformed = await app.request(`http://openbot.test${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: "{",
    });
    const partial = await app.request(`http://openbot.test${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Only a name" }),
    });

    expect(malformed.status).toBe(400);
    expect(await json(malformed)).toEqual({
      error: "Agent input must be a JSON object.",
    });
    expect(partial.status).toBe(400);
    expect(await json(partial)).toEqual({
      error: "Title must be text of 120 characters or fewer.",
    });
    expect(store.calls).toEqual([]);
  });

  test("returns 404 when get returns null", async () => {
    const store = fakeStore({ get: async () => null });

    const response = await appFor(store).request("http://openbot.test/missing");

    expect(response.status).toBe(404);
    expect(await json(response)).toEqual({ error: "Couldn't find that Bot." });
  });

  test.each([
    [new AgentNotFoundError("agent-1"), 404, "Couldn't find that Bot."],
    [new AgentNotManageableError("agent-1"), 403, "You can't manage this Bot."],
    [
      new ProtectedAgentError("agent-1"),
      403,
      "This Bot is built in and can't be changed.",
    ],
  ])("maps known store errors", async (error, status, message) => {
    const store = fakeStore({
      update: async () => {
        throw error;
      },
    });

    const response = await appFor(store).request(
      "http://openbot.test/agent-1",
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(validInput),
      },
    );

    expect(response.status).toBe(status);
    expect(await json(response)).toEqual({ error: message });
  });

  test("rethrows unexpected errors to the outer Hono error handler", async () => {
    const store = fakeStore({
      duplicate: async () => {
        throw new Error("database disconnected");
      },
    });
    const app = appFor(store);
    app.onError((error, context) =>
      context.json({ sentinel: error.message }, 599),
    );

    const response = await app.request(
      "http://openbot.test/agent-1/duplicate",
      {
        method: "POST",
      },
    );

    expect(response.status).toBe(599);
    expect(await json(response)).toEqual({ sentinel: "database disconnected" });
  });
});

describe("agent route composition", () => {
  test("mounts the store behind createApp authentication with the derived actor", async () => {
    const store = fakeStore();
    let session: {
      user: { id: string; email: string; name: string; image: string };
    } | null = null;
    const app = createApp(
      loadConfig(testEnvironment()),
      {
        handler: () => new Response(null, { status: 204 }),
        api: { getSession: async () => session },
      },
      { rolesForUser: async () => ["user"] },
      /*
       * Positions 4-9: auditReader, credentialService, packageStatusReader, copilotHandler,
       * computerGateway, computerPolicy. `store` is position 10, agentProfileStore.
       *
       * Six placeholders, down from seven on both sides of the merge that produced this. Each side
       * had removed one parameter — `connectorService` here, `computerClient` on main — so both runs
       * were seven long and textually identical, and only the comment conflicted. Taking either
       * side's run would have left `store` one slot too far along, in `channelEvents`, where nothing
       * would have complained: every parameter from 4 on is optional, so a misplaced argument is a
       * silent pass and the assertions below would fail for no visible reason.
       */
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      store,
    );

    const unauthenticated = await app.request("http://openbot.test/api/agents");
    expect(unauthenticated.status).toBe(401);
    expect(store.calls).toEqual([]);

    session = {
      user: {
        id: actor.id,
        email: actor.email,
        name: "OpenBot Member",
        image: "https://example.test/member.png",
      },
    };
    const authenticated = await app.request("http://openbot.test/api/agents");

    expect(authenticated.status).toBe(200);
    expect(store.calls).toEqual([
      [
        "list",
        {
          ...actor,
          name: "OpenBot Member",
          image: "https://example.test/member.png",
        },
        false,
      ],
    ]);
  });

  /*
   * Escouade (#1469) : `createApp` dit au profil si le déploiement a un ordinateur, d'après sa
   * configuration (`AGENT_COMPUTER_URL` ou `COMPUTER_SUPERVISOR_URL`).
   */
  test.each([
    { ordinateur: undefined, sansOrdinateur: true },
    { ordinateur: "http://127.0.0.1:7000", sansOrdinateur: undefined },
  ])(
    "le profil suit l'ordinateur de la configuration (%o)",
    async ({ ordinateur, sansOrdinateur }) => {
      const store = fakeStore({
        async list() {
          return [profile()];
        },
      });
      const app = createApp(
        loadConfig(
          testEnvironment({
            AGENT_COMPUTER_URL: ordinateur,
            // Un seul ordinateur partagé, accepté ici comme sur un poste de développement.
            OPENBOT_SHARED_COMPUTER: ordinateur ? "true" : undefined,
          }),
        ),
        {
          handler: () => new Response(null, { status: 204 }),
          api: {
            getSession: async () => ({
              user: {
                id: actor.id,
                email: actor.email,
                name: "OpenBot Member",
                image: "https://example.test/member.png",
              },
            }),
          },
        },
        { rolesForUser: async () => ["user"] },
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        store,
      );
      const response = await app.request("http://openbot.test/api/agents");
      expect(response.status).toBe(200);
      const [agent] = (await json(response)).agents;
      expect(agent.sansOrdinateur).toBe(sansOrdinateur);
    },
  );

  test("leaves agent routes unmounted when createApp has no store", async () => {
    const app = createApp(loadConfig(testEnvironment()));

    const response = await app.request("http://openbot.test/api/agents");

    expect(response.status).toBe(404);
  });
});

/*
 * The screen that grants one Bot the right to address another reads this, so what it renders is
 * decided here rather than in the browser: whether the capability is on at all, and whether the
 * person looking may change any of it.
 */
describe("which Bots a Bot may hand work to", () => {
  const admin = {
    id: "admin-1",
    email: "a@openbot.test",
    role: "admin",
  } as const;

  function appWith(
    handoff: Parameters<typeof createAgentRoutes>[5],
    who: { id: string; email: string; role: "admin" | "user" } = admin,
  ) {
    const app = new Hono<{ Variables: AppVariables }>();
    const asWho: MiddlewareHandler<{ Variables: AppVariables }> = async (
      context,
      next,
    ) => {
      context.set("actor", who);
      await next();
    };
    app.route(
      "/",
      createAgentRoutes(
        fakeStore(),
        asWho,
        false,
        undefined,
        new Set(),
        handoff,
      ),
    );
    return app;
  }

  test("reports the grants and that an administrator may change them", async () => {
    const app = appWith({
      enabled: true,
      reachableFrom: async () => ["knowledge"],
    });

    const body = (await json(
      await app.request("/general-assistant/handoff"),
    )) as {
      handoff: { enabled: boolean; canGrant: boolean; reachable: string[] };
    };

    expect(body.handoff).toEqual({
      enabled: true,
      canGrant: true,
      reachable: ["knowledge"],
      // No canHandOn reader was wired, and a Bot nothing can vouch for is not offered grants.
      grantable: false,
      // Escouade (#81) : no team reader either, so nothing comes from the package. Spec 16 : no team lead.
      fromPackage: [],
    });
  });

  test("somebody who is not an administrator may read it and not change it", async () => {
    const app = appWith(
      { enabled: true, reachableFrom: async () => ["knowledge"] },
      actor,
    );

    const body = (await json(
      await app.request("/general-assistant/handoff"),
    )) as {
      handoff: { canGrant: boolean };
    };

    expect(body.handoff.canGrant).toBe(false);
  });

  /*
   * A deployment with the caps at zero, or with no plugin store to read a grant from, has the
   * capability switched off. Reported rather than left to the screen to infer, because a switch
   * wired to nothing is the thing this says out loud.
   */
  test("says the capability is off when nothing can grant it", async () => {
    const app = appWith(undefined);

    const body = (await json(
      await app.request("/general-assistant/handoff"),
    )) as {
      handoff: { enabled: boolean; reachable: string[] };
    };

    expect(body.handoff.enabled).toBe(false);
    expect(body.handoff.reachable).toEqual([]);
  });

  test("a Bot the person may not see is not found, rather than described", async () => {
    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/",
      createAgentRoutes(
        fakeStore({
          async get() {
            return null;
          },
        }),
        requireUser,
        false,
        undefined,
        new Set(),
        { enabled: true, reachableFrom: async () => ["knowledge"] },
      ),
    );

    const response = await app.request("/somebody-elses/handoff");

    expect(response.status).toBe(404);
  });
});

/*
 * Publishing is the owner's call, but a wider audience can outrun what an administrator approved
 * for a shared account this Bot already holds. A non-admin owner who makes their Bot public is
 * told what that gap is here, rather than finding out on the first call a stranger makes that the
 * approval does not cover.
 */
test("agents: making a Bot public that uses a shared app says what needs approval", async () => {
  const store = fakeStore();
  const sharedUse = {
    shortfall: async () => [{ serverId: "gh", title: "Team GitHub" }],
  } as unknown as SharedUseStore;
  const app = new Hono<{ Variables: AppVariables }>();
  app.route(
    "/",
    createAgentRoutes(
      store,
      requireUser,
      false,
      undefined,
      new Set(),
      undefined,
      false,
      undefined,
      sharedUse,
    ),
  );

  const response = await app.request("http://openbot.test/agent-1", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...validInput, visibility: "public" }),
  });

  const body = (await json(response)) as {
    sharedApps: { needsApproval: { serverId: string; title: string }[] };
  };
  expect(body.sharedApps.needsApproval).toEqual([
    { serverId: "gh", title: "Team GitHub" },
  ]);
});

describe("Escouade (#98) : les deux couches des consignes d'un collègue du catalogue", () => {
  const catalogue = {
    entryId: "veille-juridique",
    version: 2,
    ficheInstructions: "Tu fais la veille.",
    addedInstructions: "Cite la source.",
  };

  test("le lecteur prend chaque couche à part, rognée ; la fiche ne peut pas être vide, la couche ajoutée oui", () => {
    const lu = parseAgentInput({
      ...validInput,
      ficheInstructions: "  Tu fais la veille.  ",
      addedInstructions: "  Cite la source. ",
    });
    if (!lu.ok) throw new Error("Les deux couches auraient dû être lues.");
    expect(lu.value.ficheInstructions).toBe("Tu fais la veille.");
    expect(lu.value.addedInstructions).toBe("Cite la source.");
    expect(lu.value.name).toBe(validInput.name);
    const sansRien = parseAgentInput(validInput);
    if (!sansRien.ok) throw new Error("L'entrée valide aurait dû être lue.");
    expect("ficheInstructions" in sansRien.value).toBe(false);
    expect("addedInstructions" in sansRien.value).toBe(false);
    const videe = parseAgentInput({ ...validInput, addedInstructions: "  " });
    if (!videe.ok)
      throw new Error("Une couche ajoutée vide aurait dû être lue.");
    expect(videe.value.addedInstructions).toBe("");
    expect("ficheInstructions" in videe.value).toBe(false);
    for (const ficheInstructions of ["", "   ", 42, null, "x".repeat(20_001)])
      expect(parseAgentInput({ ...validInput, ficheInstructions }).ok).toBe(
        false,
      );
    for (const addedInstructions of [42, null, ["x"], "x".repeat(20_001)])
      expect(parseAgentInput({ ...validInput, addedInstructions }).ok).toBe(
        false,
      );
  });

  test("la fiche et ses consignes ne sont montrées qu'à qui peut gérer le collègue", async () => {
    const store = fakeStore({
      async get(_actor, id) {
        return profile({
          id,
          ownerUserId: null,
          visibility: "public",
          catalogue,
        });
      },
    });
    const admin: MiddlewareHandler<{ Variables: AppVariables }> = async (
      context,
      next,
    ) => {
      context.set("actor", { ...actor, role: "admin" });
      await next();
    };
    const vuParUnAdministrateur = (await json(
      await appFor(store, admin).request("http://openbot.test/agent-1"),
    )) as { agent: { canManage: boolean; catalogue?: unknown } };
    expect(vuParUnAdministrateur.agent).toMatchObject({
      canManage: true,
      catalogue,
    });
    const vuParUnePersonne = (await json(
      await appFor(store).request("http://openbot.test/agent-1"),
    )) as { agent: { canManage: boolean; catalogue?: unknown } };
    expect(vuParUnePersonne.agent.canManage).toBe(false);
    expect(vuParUnePersonne.agent).not.toHaveProperty("catalogue");
  });
});
