import { describe, expect, test } from "bun:test";
import { createApp } from "../src/app";
import type { AuditEventInput, AuditStore } from "../src/audit";
import type { IdentityProviderStore } from "../src/auth/identity-provider-store";
import { loadConfig } from "../src/config";
import { testEnvironment } from "./support/environment";

const ADMIN = { id: "admin", email: "admin@openbot.test" };

function app(role = "admin") {
  const rows: AuditEventInput[] = [];
  const auditStore: AuditStore = {
    insert: async (event) => void rows.push(event),
  };
  const hono = createApp(
    loadConfig(testEnvironment()),
    {
      /*
       * Reads the body, as the real sign-in library does. A handler that leaves the stream
       * untouched hides the ordering this depends on: a clone taken after the handler has run is of
       * a consumed request, and the row would name no provider.
       */
      handler: async (request: Request) => {
        await request.json().catch(() => null);
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
      api: { getSession: async () => ({ user: ADMIN }) },
    } as never,
    { rolesForUser: async () => [role] },
    // Positions 4-12 are the other stores; auditStore is 13.
    ...(Array.from({ length: 9 }) as never[]),
    auditStore as never,
  );
  return { rows, hono };
}

const REGISTER_BODY = {
  providerId: "acme",
  issuer: "https://login.acme.test",
  domain: "acme.test",
};

describe("the trail says how an identity provider came to exist", () => {
  test("records the registration of an identity provider", async () => {
    const { rows, hono } = app();
    const response = await hono.request("/api/auth/sso/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(REGISTER_BODY),
    });
    expect(response.status).toBe(200);
    expect(rows.map((row) => row.eventType)).toContain(
      "identity_provider.registered",
    );
  });

  test("names who registered it and which provider", async () => {
    const { rows, hono } = app();
    await hono.request("/api/auth/sso/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(REGISTER_BODY),
    });
    const row = rows.find(
      (candidate) => candidate.eventType === "identity_provider.registered",
    );
    expect(row?.targetId).toBe("acme");
    expect(row?.actorUserId).toBe("admin");
  });

  test("records a removal made through the library's own endpoint", async () => {
    const { rows, hono } = app();
    await hono.request("/api/auth/sso/delete-provider", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ providerId: "acme" }),
    });
    expect(rows.map((row) => row.eventType)).toContain(
      "identity_provider.removed",
    );
  });

  test("Escouade (#357) : records an update made through /sso/update-provider, by the names of what changed and never the secret", async () => {
    const { rows, hono } = app();
    const response = await hono.request("/api/auth/sso/update-provider", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        providerId: "acme",
        domain: "acme.test",
        oidcConfig: {
          clientSecret: "le-secret-client-357",
          tokenEndpoint: "https://login.acme.test/token",
          // Une clé que la route ne connaît pas : son nom pourrait être n'importe quel texte.
          "cle-inventee-357": true,
        },
        "champ-invente-357": "valeur-inventee-357",
      }),
    });
    expect(response.status).toBe(200);
    const row = rows.find(
      (candidate) => candidate.eventType === "identity_provider.updated",
    );
    expect(row).toMatchObject({
      targetType: "identity_provider",
      targetId: "acme",
      actorUserId: "admin",
      payload: {
        providerId: "acme",
        by: ADMIN.email,
        changed: [
          "domain",
          "oidcConfig.clientSecret",
          "oidcConfig.tokenEndpoint",
        ],
      },
    });
    const trail = JSON.stringify(rows);
    expect(trail).not.toContain("le-secret-client-357");
    expect(trail).not.toContain("invente");
  });

  test("writes nothing when the library refuses the change", async () => {
    const rows: AuditEventInput[] = [];
    const hono = createApp(
      loadConfig(testEnvironment()),
      {
        handler: async (request: Request) => {
          await request.json().catch(() => null);
          return new Response("no", { status: 400 });
        },
        api: { getSession: async () => ({ user: ADMIN }) },
      } as never,
      { rolesForUser: async () => ["admin"] },
      ...(Array.from({ length: 9 }) as never[]),
      { insert: async (event) => void rows.push(event) } as never,
    );
    await hono.request("/api/auth/sso/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(REGISTER_BODY),
    });
    expect(rows).toEqual([]);
  });

  /*
   * Escouade (#909) : retirer un fournisseur est un geste d'arrêt. Par le point d'entrée de la
   * bibliothèque comme par l'écran des administrateurs, il tient quand le registre refuse sa ligne :
   * la réponse est celle de la bibliothèque, et la ligne manquée part au journal du serveur.
   */
  test("Escouade (#909) : a removal through the library's own endpoint stands when the trail refuses its row", async () => {
    const hono = createApp(
      loadConfig(testEnvironment()),
      {
        handler: async (request: Request) => {
          await request.json().catch(() => null);
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        },
        api: { getSession: async () => ({ user: ADMIN }) },
      } as never,
      { rolesForUser: async () => ["admin"] },
      ...(Array.from({ length: 9 }) as never[]),
      {
        insert: async () => {
          throw new Error("the audit trail is unavailable");
        },
      } as never,
    );
    const logged: string[] = [];
    const before = console.error;
    console.error = (...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    };
    let response: Response;
    try {
      response = await hono.request("/api/auth/sso/delete-provider", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ providerId: "acme" }),
      });
    } finally {
      console.error = before;
    }
    expect(response.status).toBe(200);
    expect(logged.join("\n")).toContain("admin-audit-write-failed");
    expect(logged.join("\n")).toContain("identity_provider.removed");
  });

  test("writes nothing when a non-administrator is refused", async () => {
    const { rows, hono } = app("user");
    const response = await hono.request("/api/auth/sso/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(REGISTER_BODY),
    });
    expect(response.status).toBe(403);
    expect(rows).toEqual([]);
  });
});

describe("Escouade (#459) : removing a provider through the admin screen says what it keeps", () => {
  function appWithProviders(linked: number | (() => Promise<number>)) {
    const rows: AuditEventInput[] = [];
    const removed: string[] = [];
    const providers: IdentityProviderStore = {
      list: async () => [],
      remove: async (providerId: string) => {
        removed.push(providerId);
        return true;
      },
      linkedAccounts: async () =>
        typeof linked === "number" ? linked : linked(),
    };
    const hono = createApp(
      loadConfig(testEnvironment()),
      {
        handler: async () => new Response("{}", { status: 200 }),
        api: { getSession: async () => ({ user: ADMIN }) },
      } as never,
      { rolesForUser: async () => ["admin"] },
      // Positions 4-12 are the other stores; auditStore is 13.
      ...(Array.from({ length: 9 }) as never[]),
      {
        insert: async (event: AuditEventInput) => void rows.push(event),
      } as never,
      // Positions 14-18 (components to people); the identity providers are 19. A wrong position
      // answers 503 here, which the status check below catches.
      ...(Array.from({ length: 5 }) as never[]),
      providers as never,
    );
    return { rows, removed, hono };
  }

  test("answers and records how many people's accounts stay linked to the identifier", async () => {
    const { rows, removed, hono } = appWithProviders(3);
    const response = await hono.request("/api/admin/identity-providers/acme", {
      method: "DELETE",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      removed: true,
      linkedAccountsKept: 3,
    });
    expect(removed).toEqual(["acme"]);
    expect(
      rows.find((row) => row.eventType === "identity_provider.removed"),
    ).toMatchObject({
      targetType: "identity_provider",
      targetId: "acme",
      actorUserId: ADMIN.id,
      payload: { removedBy: ADMIN.email, linkedAccountsKept: 3 },
    });
  });

  test("Escouade (#469, revue de la PR 462) : compte avant de retirer, et un comptage qui échoue ne retire rien et n'inscrit rien", async () => {
    const { rows, removed, hono } = appWithProviders(async () => {
      throw new Error("comptage impossible");
    });
    const response = await hono.request("/api/admin/identity-providers/acme", {
      method: "DELETE",
    });
    expect(response.status).toBe(500);
    // Le fournisseur est encore là : l'administrateur peut recommencer, et le registre ne manque
    // aucun retrait.
    expect(removed).toEqual([]);
    expect(
      rows.filter((row) => row.eventType === "identity_provider.removed"),
    ).toEqual([]);
  });
});
