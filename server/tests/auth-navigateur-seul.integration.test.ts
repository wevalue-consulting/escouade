// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { createApp } from "../src/app";
import { createAuth } from "../src/auth";
import { createRoleRepository } from "../src/auth/guards";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

/*
 * #183 (spec 09 §3) : l'authentification ne sert plus l'application de bureau ni l'application
 * mobile. Le plugin `electron` (échange de code pour `openbot-desktop`), la page `/api/auth/desktop`
 * et le plugin `expo` (cookie de session ajouté à une redirection vers `openbotmobile://`) sont
 * retirés. Ces tests le prouvent sur la vraie instance Better Auth, montée derrière le vrai serveur,
 * et prouvent que la connexion depuis le navigateur (Entra, Google, ProConnect) reste ouverte.
 */
const ORIGIN = "http://127.0.0.1:7481";
const PROCONNECT = "https://fca.integ01.dev-agentconnect.fr/api/v2";
/*
 * Better Auth lit la découverte de ProConnect à l'initialisation. Les tests ne sortent pas sur le
 * réseau : la découverte est servie ici, et tout autre appel sortant reste au garde du réseau.
 */
const realFetch = globalThis.fetch;
globalThis.fetch = Object.assign(
  async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input instanceof Request ? input.url : input) ===
    `${PROCONNECT}/.well-known/openid-configuration`
      ? Response.json({
          issuer: PROCONNECT,
          authorization_endpoint: `${PROCONNECT}/authorize`,
          token_endpoint: `${PROCONNECT}/token`,
          userinfo_endpoint: `${PROCONNECT}/userinfo`,
          jwks_uri: `${PROCONNECT}/jwks`,
          end_session_endpoint: `${PROCONNECT}/session/end`,
          id_token_signing_alg_values_supported: ["RS256"],
        })
      : realFetch(input, init),
  realFetch,
);
const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const environment = testEnvironment({
  BETTER_AUTH_URL: ORIGIN,
  MICROSOFT_OAUTH_CLIENT_ID: "entra-client-id",
  MICROSOFT_OAUTH_CLIENT_SECRET: "entra-client-secret",
  MICROSOFT_OAUTH_TENANT_ID: "contoso.onmicrosoft.com",
  PROCONNECT_CLIENT_ID: "proconnect-client-id",
  PROCONNECT_CLIENT_SECRET: "proconnect-client-secret",
  PROCONNECT_DOMAIN: "fca.integ01.dev-agentconnect.fr",
});

/** Le serveur comme `index.ts` le monte : la configuration, Better Auth, les rôles. */
function serveur() {
  const config = loadConfig(environment);
  const auth = createAuth(config, database);
  const args = new Array(createApp.length) as unknown as Parameters<
    typeof createApp
  >;
  args[0] = config;
  args[1] = auth;
  args[2] = createRoleRepository(database);
  return { auth, app: createApp(...args) };
}

const pluginIds = (auth: ReturnType<typeof createAuth>) =>
  (auth.options.plugins ?? []).map((plugin) => plugin.id);

afterEach(() => {
  delete process.env.EXPO_PROJECT_ID;
});
afterAll(async () => {
  globalThis.fetch = realFetch;
  await database.$client.end({ timeout: 5 });
});

describe("ce qui ne se connecte plus", () => {
  test("aucun plugin electron ni expo n'est enregistré, même avec EXPO_PROJECT_ID", async () => {
    const sans = serveur().auth;
    process.env.EXPO_PROJECT_ID = "0b6c3a0e-2a5e-4a4c-9d5a-2f3b8f0c1d2e";
    const avec = serveur().auth;
    for (const auth of [sans, avec]) {
      const ids = pluginIds(auth);
      expect(ids).not.toContain("electron");
      expect(ids).not.toContain("expo");
      // Le contrôle porte sur une liste réelle : la connexion du navigateur y est.
      expect(ids).toContain("generic-oauth");
    }
  });

  test("le schéma de l'application mobile n'est plus une origine de confiance", async () => {
    process.env.EXPO_PROJECT_ID = "0b6c3a0e-2a5e-4a4c-9d5a-2f3b8f0c1d2e";
    const context = (await serveur().auth.$context) as {
      isTrustedOrigin: (url: string) => boolean;
    };
    expect(context.isTrustedOrigin("openbotmobile://")).toBe(false);
    expect(context.isTrustedOrigin(ORIGIN)).toBe(true);
  });

  test("/api/auth/desktop répond 404, même avec des paramètres valides", async () => {
    const { app } = serveur();
    for (const provider of ["google", "microsoft", "proconnect"]) {
      const params = new URLSearchParams({
        provider,
        state: "fixture-state-long",
        code_challenge: "a".repeat(43),
        redirect_uri: "http://127.0.0.1:43123/organization-auth/callback",
      });
      const response = await app.request(
        `${ORIGIN}/api/auth/desktop?${params}`,
      );
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain("Sign in to OpenBot");
    }
  });

  test("l'échange de code du bureau répond 404", async () => {
    const { app } = serveur();
    for (const path of [
      "/api/auth/electron/transfer-user?client_id=openbot-desktop&state=fixture-state&code_challenge=" +
        "a".repeat(43),
      "/api/auth/electron/token",
      "/api/auth/electron/init-oauth-proxy",
    ]) {
      const response = await app.request(`${ORIGIN}${path}`, {
        method: "POST",
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: "{}",
      });
      expect(response.status).toBe(404);
    }
  });
});

describe("ce qui se connecte toujours", () => {
  test("la connexion Entra depuis le navigateur part vers Microsoft", async () => {
    const { app } = serveur();
    const response = await app.request(`${ORIGIN}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ provider: "microsoft", callbackURL: "/" }),
    });
    expect(response.status).toBe(200);
    const { url } = (await response.json()) as { url: string };
    const authorize = new URL(url);
    expect(authorize.origin).toBe("https://login.microsoftonline.com");
    expect(authorize.searchParams.get("client_id")).toBe("entra-client-id");
    expect(authorize.searchParams.get("redirect_uri")).toBe(
      `${ORIGIN}/api/auth/callback/microsoft`,
    );
  });

  test("la connexion Google depuis le navigateur part vers Google", async () => {
    const { app } = serveur();
    const response = await app.request(`${ORIGIN}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ provider: "google", callbackURL: "/" }),
    });
    expect(response.status).toBe(200);
    const { url } = (await response.json()) as { url: string };
    expect(new URL(url).origin).toBe("https://accounts.google.com");
  });

  test("la connexion ProConnect depuis le navigateur part vers ProConnect", async () => {
    const { app } = serveur();
    const response = await app.request(`${ORIGIN}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ provider: "proconnect", callbackURL: "/" }),
    });
    expect(response.status).toBe(200);
    const { url } = (await response.json()) as { url: string };
    const authorize = new URL(url);
    expect(`${authorize.origin}${authorize.pathname}`).toBe(
      `${PROCONNECT}/authorize`,
    );
    expect(authorize.searchParams.get("client_id")).toBe(
      "proconnect-client-id",
    );
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
  });
});
