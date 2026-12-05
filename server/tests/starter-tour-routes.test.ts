import { expect, spyOn, test } from "bun:test";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { type ChannelStore, createChannelRoutes } from "../src/channels/routes";

function fixture(
  failCreate = false,
  failClaim = false,
  depart?: (actor: {
    id: string;
    role: "admin" | "user";
  }) => Promise<readonly string[]>,
) {
  const claims: [string, string][] = [];
  const channel = {
    id: "new-channel",
    name: "Starter",
    agentIds: ["picked-harness"],
    threadId: "thread",
    active: true,
    lastMessageAt: null,
  };
  const store = {
    async create(_actor: unknown, agentIds: string[]) {
      if (failCreate) throw new Error("create failed");
      return { ...channel, agentIds };
    },
    async get() {
      return channel;
    },
    async workIn() {
      return new Map();
    },
  } as unknown as ChannelStore;
  const app = new Hono<{ Variables: AppVariables }>().route(
    "/",
    createChannelRoutes(
      store,
      async (context, next) => {
        context.set("actor", {
          id: "alice",
          email: "alice@example.com",
          role: "user",
        });
        await next();
      },
      undefined,
      undefined,
      {
        async claimStarterTour(userId, channelId) {
          if (failClaim) throw new Error("claim failed");
          claims.push([userId, channelId]);
        },
      },
      depart,
    ),
  );
  return { app, claims };
}

function create(agentIds: readonly string[]) {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agentIds }),
  };
}

test.each(["picked-harness", "personal-assistant"])(
  "new single starter %s claims for the authenticated account",
  async (id) => {
    const { app, claims } = fixture();
    expect((await app.request("/", create([id]))).status).toBe(201);
    expect(claims).toEqual([["alice", "new-channel"]]);
  },
);

test.each([
  { ids: ["other"] },
  { ids: ["picked-harness", "personal-assistant"] },
  { ids: ["picked-harness", "other"] },
])("unrelated and group conversations do not claim: %j", async ({ ids }) => {
  const { app, claims } = fixture();
  expect((await app.request("/", create(ids))).status).toBe(201);
  expect(claims).toEqual([]);
});

test("reading an existing starter conversation does not consume the tour", async () => {
  const { app, claims } = fixture();
  expect((await app.request("/old-channel")).status).toBe(200);
  expect(claims).toEqual([]);
});

test("failed creation cannot consume the tour", async () => {
  const { app, claims } = fixture(true);
  expect((await app.request("/", create(["picked-harness"]))).status).toBe(500);
  expect(claims).toEqual([]);
});

test("a claim failure is logged without reporting successful creation as failed", async () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    const { app } = fixture(false, true);
    expect((await app.request("/", create(["picked-harness"]))).status).toBe(
      201,
    );
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("starter-tour-claim-failed"),
    );
  } finally {
    log.mockRestore();
  }
});

/*
 * Escouade (#84, spec 03 §3) : la première conversation seule avec un collègue qui porte une
 * proposition retenue pour cette personne (ou, sans proposition retenue, avec le collègue du bouton
 * de « Vos collègues IA ») devient sa conversation de départ. Les deux collègues intégrés gardent
 * leur place.
 */
test("a single conversation with a colleague the server names for this person claims the tour", async () => {
  const asked: unknown[] = [];
  const { app, claims } = fixture(false, false, async (actor) => {
    asked.push(actor);
    return ["subventions"];
  });
  expect((await app.request("/", create(["subventions"]))).status).toBe(201);
  expect(claims).toEqual([["alice", "new-channel"]]);
  expect(asked).toEqual([{ id: "alice", role: "user" }]);
});

// Avec un paquet, les deux collègues intégrés ne comptent que si le serveur les nomme (sans paquet).
test("a colleague the server does not name, a group, or a built-in it leaves out, does not claim", async () => {
  const depart = async () => ["subventions"];
  for (const ids of [
    ["courrier"],
    ["subventions", "courrier"],
    ["personal-assistant"],
    ["picked-harness"],
  ]) {
    const { app, claims } = fixture(false, false, depart);
    expect((await app.request("/", create(ids))).status).toBe(201);
    expect(claims).toEqual([]);
  }
  const { app, claims } = fixture(false, false, async () => [
    "personal-assistant",
    "picked-harness",
  ]);
  expect((await app.request("/", create(["personal-assistant"]))).status).toBe(
    201,
  );
  expect(claims).toEqual([["alice", "new-channel"]]);
});

test("a failure naming the colleagues is logged like a claim failure, and creation still succeeds", async () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    const { app, claims } = fixture(false, false, async () => {
      throw new Error("accueil down");
    });
    expect((await app.request("/", create(["subventions"]))).status).toBe(201);
    expect(claims).toEqual([]);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("starter-tour-claim-failed"),
    );
  } finally {
    log.mockRestore();
  }
});
