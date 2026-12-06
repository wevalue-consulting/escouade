// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AppVariables } from "../src/auth/guards";
import {
  accountChecked,
  otherAccountUrlFor,
} from "../src/plugins/account-check";
import { CATALOGUE } from "../src/plugins/catalogue";
import {
  bindingCookieName,
  connectedAccountsUrlFor,
  sealConnectState,
} from "../src/plugins/oauth";
import { createPluginRoutes } from "../src/plugins/routes";

/**
 * #74 : au retour d'un consentement, le compte que le fournisseur a rendu doit être celui de la
 * personne d'Escouade qui a commencé le parcours. Sinon rien n'est rangé, le registre le dit, et la
 * personne est renvoyée vers une phrase qui dit quoi faire.
 *
 * Par la vraie route de retour, pour chaque connecteur vérifié (Docs seulement). Le magasin est
 * simulé ; le fournisseur aussi, par `fetch` : son point de jetons, et la lecture du compte que fait
 * le transport (`users/me/` pour Docs).
 */

const KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const APP = "https://app.example";
const FAILED = `${APP}/connections?connected=failed`;
const OTHER_ACCOUNT = `${APP}/connections?connected=other-account`;
const ACCESS_TOKEN = "at-de-ce-consentement";

const ENVIRONMENT: Record<string, string> = {
  LASUITE_DOCS_URL: "https://docs.example.test",
  LASUITE_OIDC_AUTHORIZATION_URL: "https://idp.example.test/realms/x/auth",
  LASUITE_OIDC_TOKEN_URL: "https://idp.example.test/realms/x/token",
  MICROSOFT_365_TENANT_ID: "contoso.onmicrosoft.com",
};
const environmentBefore: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const [key, value] of Object.entries(ENVIRONMENT)) {
    environmentBefore[key] = process.env[key];
    process.env[key] = value;
  }
});

afterAll(() => {
  for (const [key, value] of Object.entries(environmentBefore)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

type Recorded = { serverId: string; userId: string; refreshToken: string };
type Refused = { serverId: string; userId: string; reason: string };

function signedIn(): MiddlewareHandler<{ Variables: AppVariables }> {
  return async (context, next) => {
    context.set("actor", {
      id: "bruno",
      email: "bruno@ministere.example",
      role: "user",
    } as never);
    await next();
  };
}

function app(input: {
  recorded: Recorded[];
  refused: Refused[];
  /** L'adresse de la personne d'Escouade dans `users`. */
  personEmail?: string | null;
}) {
  const store = {
    brokerProvider: "composio" as const,
    serverAddress: async () => undefined,
    oauthClientFor: async () => ({ clientId: "escouade", clientSecret: "s" }),
    recordConnection: async (connection: Recorded) => {
      input.recorded.push(connection);
    },
    discoverToolsOnConnect: async () => null,
    connectingPersonEmail: async () =>
      input.personEmail === undefined
        ? "Bruno@Ministere.example "
        : input.personEmail,
    recordAccountRefused: async (refusal: Refused) => {
      input.refused.push(refusal);
    },
  };
  const routes = createPluginRoutes(
    store as never,
    signedIn(),
    async () => true,
    {
      publicUrl: "https://escouade.example",
      appUrl: APP,
      encryptionKey: KEY,
      personHasAccess: async () => true,
    },
  );
  return new Hono().route("/api/plugins", routes);
}

type Vendor = {
  /** Ce que le point de jetons rend en plus du jeton de rafraîchissement. */
  accessToken?: string | null;
  /** L'adresse que le fournisseur donne pour ce jeton ; null : il ne répond pas (500). */
  account: string | null;
};

/** Le fournisseur : son point de jetons et sa lecture du compte. Rend ce qui a été demandé. */
async function withVendor<T>(
  vendor: Vendor,
  run: () => Promise<T>,
): Promise<{ result: T; asked: { url: string; authorization: string }[] }> {
  const asked: { url: string; authorization: string }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const headers = new Headers(init?.headers);
    asked.push({ url, authorization: headers.get("authorization") ?? "" });
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    if (url.endsWith("/token")) {
      return json(200, {
        refresh_token: "rt-du-compte-rendu",
        scope: "openid",
        ...(vendor.accessToken === null
          ? {}
          : { access_token: vendor.accessToken ?? ACCESS_TOKEN }),
      });
    }
    if (vendor.account === null) return json(500, { error: "unavailable" });
    if (
      url.startsWith("https://docs.example.test/external_api/v1.0/users/me/")
    ) {
      return json(200, { id: "u-1", email: vendor.account, full_name: "X" });
    }
    return json(404, {});
  }) as unknown as typeof fetch;
  try {
    return { result: await run(), asked };
  } finally {
    globalThis.fetch = realFetch;
  }
}

async function comeBack(
  hono: Hono,
  serverId: string,
  vendor: Vendor,
): Promise<{
  location: string | null;
  asked: { url: string; authorization: string }[];
}> {
  const state = await sealConnectState(
    { userId: "bruno", serverId, verifier: "v".repeat(43), binding: "b-1" },
    KEY,
  );
  const { result, asked } = await withVendor(vendor, async () =>
    hono.request(
      `https://escouade.example/api/plugins/oauth/callback?code=c-1&state=${encodeURIComponent(state)}`,
      { headers: { cookie: `${bindingCookieName(serverId)}=b-1` } },
    ),
  );
  return { location: result.headers.get("location"), asked };
}

const CONNECTORS = [
  {
    serverId: "lasuite-docs",
    accountRead: "https://docs.example.test/external_api/v1.0/users/me/",
  },
] as const;

for (const { serverId, accountRead } of CONNECTORS) {
  describe(`${serverId} : le compte rendu est comparé à la personne d'Escouade`, () => {
    test("son propre compte est rangé, après une lecture du compte avec le jeton d'accès", async () => {
      const recorded: Recorded[] = [];
      const refused: Refused[] = [];
      const { location, asked } = await comeBack(
        app({ recorded, refused }),
        serverId,
        // Casse et espaces ne comptent pas.
        { account: "bruno@ministere.example" },
      );
      expect(location).toBe(`${APP}/connections/${serverId}`);
      expect(recorded).toEqual([
        expect.objectContaining({
          serverId,
          userId: "bruno",
          refreshToken: "rt-du-compte-rendu",
        }),
      ]);
      expect(refused).toEqual([]);
      const read = asked.filter((request) => request.url === accountRead);
      expect(read).toEqual([
        { url: accountRead, authorization: `Bearer ${ACCESS_TOKEN}` },
      ]);
      // Le jeton d'accès sert à cette lecture et n'est rangé nulle part.
      expect(JSON.stringify(recorded)).not.toContain(ACCESS_TOKEN);
    });

    test("le compte d'une autre personne est refusé : rien n'est rangé, le registre le dit", async () => {
      const recorded: Recorded[] = [];
      const refused: Refused[] = [];
      const { location } = await comeBack(
        app({ recorded, refused }),
        serverId,
        {
          account: "alice@ministere.example",
        },
      );
      expect(location).toBe(OTHER_ACCOUNT);
      expect(recorded).toEqual([]);
      expect(refused).toEqual([
        { serverId, userId: "bruno", reason: "another_account" },
      ]);
      // Ni l'adresse de l'autre compte ni un jeton ne vont au registre.
      expect(JSON.stringify(refused)).not.toContain("alice");
      expect(JSON.stringify(refused)).not.toContain("rt-");
      expect(JSON.stringify(refused)).not.toContain(ACCESS_TOKEN);
    });

    test("un fournisseur qui ne dit pas le compte fait refuser la connexion", async () => {
      const recorded: Recorded[] = [];
      const refused: Refused[] = [];
      const { location } = await comeBack(
        app({ recorded, refused }),
        serverId,
        {
          account: null,
        },
      );
      expect(location).toBe(FAILED);
      expect(recorded).toEqual([]);
      expect(refused).toEqual([
        { serverId, userId: "bruno", reason: "account_unknown" },
      ]);
    });

    test("sans jeton d'accès, rien n'est lu ni rangé", async () => {
      const recorded: Recorded[] = [];
      const refused: Refused[] = [];
      const { location, asked } = await comeBack(
        app({ recorded, refused }),
        serverId,
        { accessToken: null, account: "bruno@ministere.example" },
      );
      expect(location).toBe(FAILED);
      expect(recorded).toEqual([]);
      expect(refused).toEqual([
        { serverId, userId: "bruno", reason: "account_unknown" },
      ]);
      expect(asked.some((request) => request.url === accountRead)).toBe(false);
    });

    test("une personne d'Escouade sans adresse n'est pas rangée sans comparer", async () => {
      const recorded: Recorded[] = [];
      const refused: Refused[] = [];
      const { location } = await comeBack(
        app({ recorded, refused, personEmail: null }),
        serverId,
        { account: "bruno@ministere.example" },
      );
      expect(location).toBe(FAILED);
      expect(recorded).toEqual([]);
      expect(refused).toEqual([
        { serverId, userId: "bruno", reason: "account_unknown" },
      ]);
    });
  });
}

describe("les connecteurs par personne", () => {
  test("seuls Google Drive, Microsoft 365 et Notion ne sont pas vérifiés, et le guide RSSI dit pourquoi", () => {
    const unchecked = CATALOGUE.filter(
      (entry) => entry.auth.kind === "user-oauth" && !accountChecked(entry),
    ).map((entry) => entry.key);
    expect(unchecked.sort()).toEqual([
      "google-drive",
      "microsoft-365",
      "notion",
    ]);
  });

  test("Microsoft 365 n'est pas vérifié : le consentement est rangé sans lire le compte", async () => {
    // Tant que `User.Read` n'est pas décidé (#74), Graph ne dit pas le compte sans refuser à tort un
    // alias, un nom principal qui n'est pas l'adresse de la boîte, ou un compte sans boîte Exchange.
    const recorded: Recorded[] = [];
    const refused: Refused[] = [];
    const { location, asked } = await comeBack(
      app({ recorded, refused }),
      "microsoft-365",
      { account: "alice@ministere.example" },
    );
    expect(location).toBe(`${APP}/connections/microsoft-365`);
    expect(recorded).toEqual([
      expect.objectContaining({ serverId: "microsoft-365", userId: "bruno" }),
    ]);
    expect(refused).toEqual([]);
    // Seul le point de jetons est appelé : rien n'est lu chez Graph.
    expect(asked.map((request) => new URL(request.url).pathname)).toEqual([
      expect.stringMatching(/\/token$/),
    ]);
  });

  test("la page du refus est la page des échecs, avec son propre code", () => {
    expect(otherAccountUrlFor(APP)).toBe(OTHER_ACCOUNT);
    expect(otherAccountUrlFor(APP)).toBe(
      connectedAccountsUrlFor(APP, { failed: true }).replace(
        "connected=failed",
        "connected=other-account",
      ),
    );
  });
});
