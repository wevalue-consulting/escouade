import { describe, expect, spyOn, test } from "bun:test";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import { RetirementNotRecordedError } from "../src/identity/retire";
import type { PeopleStore, Person } from "../src/people/store";
import { testEnvironment } from "./support/environment";

/**
 * Who may change who can get in.
 *
 * The rules worth pinning are the refusals, because each of them stops a deployment reaching a state
 * with nobody able to administer it, and none of them is obvious from the route's shape.
 */
const ADMIN = {
  id: "admin-1",
  email: "admin@openbot.test",
  name: "An Administrator",
  image: null,
};

function person(overrides: Partial<Person> = {}): Person {
  return {
    id: "u1",
    email: "member@openbot.test",
    name: "A Member",
    image: null,
    role: "user",
    providers: ["google"],
    lastSignedInAt: null,
    revoked: false,
    configuredAdmin: false,
    ...overrides,
  };
}

function appWith(
  people: Person[],
  role: "admin" | "user" = "admin",
  /**
   * #522 : ce que le retrait rend, quand le registre n'a pas pu en inscrire une partie. #559 : une
   * erreur, que le retrait lève.
   */
  retirement: { notRecorded?: number } | Error = {},
): {
  request: (path: string, init?: RequestInit) => Promise<Response>;
  calls: string[];
} {
  const calls: string[] = [];
  const store: PeopleStore = {
    // One page, and no next one: what a small deployment answers. The paging itself is covered
    // against a real database in people-paging.integration.test.ts.
    list: async () => ({ people, nextCursor: null }),
    find: async (userId) => people.find((entry) => entry.id === userId),
    setRole: async (userId, next) => {
      calls.push(`setRole:${userId}:${next}`);
    },
    revoke: async (userId, by) => {
      calls.push(`revoke:${userId}:${by}`);
      // Escouade (#645) : aucune tâche programmée à mettre en pause ici.
      return { routinesPaused: [] };
    },
    retireOwned: async (userId, by) => {
      calls.push(`retireOwned:${userId}:${by}`);
      if (retirement instanceof Error) throw retirement;
      return retirement;
    },
    restore: async (userId) => {
      calls.push(`restore:${userId}`);
    },
    isRevoked: async () => false,
  };

  const app = createApp(
    loadConfig(testEnvironment()),
    {
      handler: () => new Response(null, { status: 204 }),
      api: { getSession: async () => ({ user: ADMIN }) },
    } as never,
    { rolesForUser: async () => [role] },
    /*
     * Positions 4-17 are the other stores; `store` is 18, peopleStore.
     *
     * Fourteen, not fifteen. This arrived from main written against a signature that still had
     * `connectorService`, which the knowledge lane removed along with the connector it served — so
     * the count is one shorter here. Every parameter from 4 on is optional, so getting it wrong is a
     * silent type-check pass: the store lands in `ssoProviderCount`, the people routes see no store,
     * and every test below fails with a 503 that says nothing about why.
     */
    ...(Array.from({ length: 14 }) as never[]),
    store as never,
  );

  return {
    request: (path, init) => app.request(`http://openbot.test${path}`, init),
    calls,
  };
}

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

describe("people routes", () => {
  test("lists everybody for an administrator", async () => {
    const { request } = appWith([person()]);

    const response = await request("/api/admin/people");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      people: [person()],
      nextCursor: null,
    });
  });

  // A plain user reading the list would learn every colleague's address and when they last signed
  // in, which is not theirs to have.
  test("refuses the list to somebody who is not an administrator", async () => {
    const { request } = appWith([person()], "user");

    expect((await request("/api/admin/people")).status).toBe(403);
  });

  test("promotes somebody", async () => {
    const { request, calls } = appWith([person()]);

    const response = await request(
      "/api/admin/people/u1/role",
      json({ role: "admin" }),
    );

    expect(response.status).toBe(200);
    expect(calls).toEqual(["setRole:u1:admin"]);
  });

  /**
   * The configured floor wins over the screen.
   *
   * Somebody named in `INITIAL_ADMIN_EMAILS` is promoted again at their next sign-in whatever this
   * route writes, so allowing the demotion would produce a screen that lies until they come back.
   */
  test("refuses to demote somebody the configuration names", async () => {
    const { request, calls } = appWith([person({ configuredAdmin: true })]);

    const response = await request(
      "/api/admin/people/u1/role",
      json({ role: "user" }),
    );

    expect(response.status).toBe(409);
    expect(await response.text()).toContain("INITIAL_ADMIN_EMAILS");
    expect(calls).toEqual([]);
  });

  test("refuses to remove somebody the configuration names", async () => {
    const { request, calls } = appWith([person({ configuredAdmin: true })]);

    const response = await request(
      "/api/admin/people/u1/access",
      json({ revoked: true }),
    );

    expect(response.status).toBe(409);
    expect(calls).toEqual([]);
  });

  // Both of these lock the person doing it out of the screen that would undo it, and on a
  // deployment with one administrator that is the whole deployment.
  test("refuses to let somebody demote themselves", async () => {
    const { request, calls } = appWith([
      person({ id: ADMIN.id, email: ADMIN.email, role: "admin" }),
    ]);

    const response = await request(
      `/api/admin/people/${ADMIN.id}/role`,
      json({ role: "user" }),
    );

    expect(response.status).toBe(409);
    expect(calls).toEqual([]);
  });

  test("refuses to let somebody remove their own access", async () => {
    const { request, calls } = appWith([
      person({ id: ADMIN.id, email: ADMIN.email, role: "admin" }),
    ]);

    const response = await request(
      `/api/admin/people/${ADMIN.id}/access`,
      json({ revoked: true }),
    );

    expect(response.status).toBe(409);
    expect(calls).toEqual([]);
  });

  test("removes and restores access", async () => {
    const { request, calls } = appWith([person()]);

    await request("/api/admin/people/u1/access", json({ revoked: true }));

    expect(calls).toEqual([
      `revoke:u1:${ADMIN.id}`,
      `retireOwned:u1:${ADMIN.id}`,
    ]);
  });

  test("#522 : a removal whose audit log missed some steps says so beside the person", async () => {
    const { request } = appWith([person()], "admin", { notRecorded: 2 });

    const response = await request(
      "/api/admin/people/u1/access",
      json({ revoked: true }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      person: { id: "u1" },
      notRecorded: 2,
    });
  });

  test("#522 : a fully recorded removal says nothing more", async () => {
    const { request } = appWith([person()]);

    const response = await request(
      "/api/admin/people/u1/access",
      json({ revoked: true }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).not.toHaveProperty("notRecorded");
  });

  /*
   * #559 : une autre partie du retrait a échoué, et le retrait des connecteurs, allé au bout, a
   * manqué des lignes au registre. La réponse dit l'échec, et compte à part ce que le registre a
   * manqué ; le journal du serveur garde l'un et l'autre.
   */
  test("#559 : a removal that failed in part says so, and still counts what the audit log missed", async () => {
    const failure = new RetirementNotRecordedError(new Error("vault down"), 2);
    const { request, calls } = appWith([person()], "admin", failure);
    const logged: string[] = [];
    const spy = spyOn(console, "error").mockImplementation((line: unknown) => {
      logged.push(String(line));
    });

    let response: Response;
    try {
      response = await request(
        "/api/admin/people/u1/access",
        json({ revoked: true }),
      );
    } finally {
      spy.mockRestore();
    }

    expect(calls).toEqual([
      `revoke:u1:${ADMIN.id}`,
      `retireOwned:u1:${ADMIN.id}`,
    ]);
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body).toMatchObject({
      code: "people.retire_failed",
      notRecorded: 2,
    });
    // Rien n'est dit fait : ni la personne, comme d'un retrait réussi.
    expect(body).not.toHaveProperty("person");
    const lines = logged.filter((line) =>
      line.includes("person-retire-failed"),
    );
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({
      type: "person-retire-failed",
      userId: "u1",
      notRecorded: 2,
    });
    expect(lines[0]).toContain("vault down");
  });

  test("#559 : a removal that failed with nothing missed by the audit log says the failure alone", async () => {
    const { request } = appWith(
      [person()],
      "admin",
      new Error("composio: 503 Service Unavailable"),
    );
    const spy = spyOn(console, "error").mockImplementation(() => {});

    let response: Response;
    try {
      response = await request(
        "/api/admin/people/u1/access",
        json({ revoked: true }),
      );
    } finally {
      spy.mockRestore();
    }

    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body).toMatchObject({ code: "people.retire_failed" });
    expect(body).not.toHaveProperty("notRecorded");
  });

  test("restores access for somebody already removed", async () => {
    const { request, calls } = appWith([person({ revoked: true })]);

    await request("/api/admin/people/u1/access", json({ revoked: false }));

    expect(calls).toEqual(["restore:u1"]);
  });

  test("refuses a role that is not one of the two", async () => {
    const { request, calls } = appWith([person()]);

    const response = await request(
      "/api/admin/people/u1/role",
      json({ role: "owner" }),
    );

    expect(response.status).toBe(400);
    expect(calls).toEqual([]);
  });

  test("answers 404 for somebody who is not here", async () => {
    const { request } = appWith([]);

    const response = await request(
      "/api/admin/people/nobody/role",
      json({ role: "admin" }),
    );

    expect(response.status).toBe(404);
  });

  /*
   * Absent store answers 503, not an empty list. "Nobody has signed in" and "this deployment cannot
   * tell you" are different answers, and an administrator deciding who has access needs to know
   * which one they are reading.
   */
  test("says so when people are not available at all", async () => {
    const app = createApp(
      loadConfig(testEnvironment()),
      {
        handler: () => new Response(null, { status: 204 }),
        api: { getSession: async () => ({ user: ADMIN }) },
      } as never,
      { rolesForUser: async () => ["admin"] },
    );

    const response = await app.request("http://openbot.test/api/admin/people");

    expect(response.status).toBe(503);
  });
});
