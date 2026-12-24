// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  SignJWT,
  UnsecuredJWT,
} from "jose";
import {
  logoutState,
  noteProConnectSignIn,
  proconnectDiscoveryUrl,
  proconnectDisplayName,
  proconnectOAuthConfig,
  proconnectSignInAudit,
  readProConnectUserInfo,
} from "../src/auth/proconnect";
import { loadConfig } from "../src/config";
import { testEnvironment } from "./support/environment";

const domain = "fca.integ01.dev-agentconnect.fr";
const issuer = `https://${domain}/api/v2`;
const discovery = {
  issuer,
  jwks_uri: `${issuer}/jwks`,
  userinfo_endpoint: `${issuer}/userinfo`,
};

async function signer() {
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "ES256" };
  return { privateKey, keySet: createLocalJWKSet({ keys: [jwk] }) };
}

async function sign(
  privateKey: CryptoKey,
  claims: Record<string, unknown>,
  overrides: { iss?: string; aud?: string } = {},
) {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "ES256", kid: "k1" })
    .setIssuer(overrides.iss ?? issuer)
    .setAudience(overrides.aud ?? "client-1")
    .setIssuedAt()
    .setExpirationTime("2m")
    .sign(privateKey);
}

describe("ProConnect", () => {
  test("discovery sits under /api/v2", () => {
    expect(proconnectDiscoveryUrl(domain)).toBe(
      `${issuer}/.well-known/openid-configuration`,
    );
  });

  test("a signed userinfo JWT is verified and read", async () => {
    const { privateKey, keySet } = await signer();
    const token = await sign(privateKey, {
      sub: "agent-1",
      email: "Agent@Interieur.exemple.fr",
      given_name: "Camille",
      usual_name: "Martin",
      siret: "11000000000000",
    });
    const response = new Response(token, {
      headers: { "content-type": "application/jwt" },
    });
    const claims = await readProConnectUserInfo(
      response,
      discovery,
      "client-1",
      keySet,
    );
    expect(claims.sub).toBe("agent-1");
    expect(proconnectDisplayName(claims)).toBe("Camille Martin");
  });

  test("a userinfo JWT from another issuer is refused", async () => {
    const { privateKey, keySet } = await signer();
    const token = await sign(
      privateKey,
      { sub: "x", email: "x@example.org" },
      { iss: "https://evil.example/api/v2" },
    );
    const response = new Response(token, {
      headers: { "content-type": "application/jwt" },
    });
    await expect(
      readProConnectUserInfo(response, discovery, "client-1", keySet),
    ).rejects.toThrow();
  });

  test("a userinfo JWT for another client is refused", async () => {
    const { privateKey, keySet } = await signer();
    const token = await sign(
      privateKey,
      { sub: "x", email: "x@example.org" },
      { aud: "someone-else" },
    );
    const response = new Response(token, {
      headers: { "content-type": "application/jwt" },
    });
    await expect(
      readProConnectUserInfo(response, discovery, "client-1", keySet),
    ).rejects.toThrow();
  });

  test("the OAuth config asks for PKCE, verified id_tokens and the ACR level", () => {
    const config = proconnectOAuthConfig({
      clientId: "client-1",
      clientSecret: "secret",
      domain,
      scopes: ["openid", "email", "given_name", "usual_name"],
      acrValues: "eidas1",
      postLogoutRedirectUri: "https://escouade.test/sign",
    });
    expect(config.providerId).toBe("proconnect");
    expect(config.pkce).toBe(true);
    expect(config.requireIdTokenVerification).toBe(true);
    expect(config.authorizationUrlParams).toEqual({ acr_values: "eidas1" });
    expect(config.discoveryUrl).toBe(proconnectDiscoveryUrl(domain));
    // #4 : la déconnexion ramène sur la page de connexion de l'application.
    expect(config.postLogoutRedirectURI).toBe("https://escouade.test/sign");
    expect(config.disableProviderLogout).toBeUndefined();
  });

  test("getUserInfo maps a verified agent to an OpenBot user", async () => {
    let mismatches = 0;
    const fakeFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/.well-known/openid-configuration"))
        return Response.json(discovery);
      if (url === discovery.userinfo_endpoint)
        return new Response(
          JSON.stringify({
            sub: "agent-2",
            email: "Camille.Martin@finances.exemple.fr",
            given_name: "Camille",
            usual_name: "Martin",
            siret: "11000000000000",
          }),
          { headers: { "content-type": "application/json" } },
        );
      return new Response("not found", { status: 404 });
    }) as typeof fetch;
    const config = proconnectOAuthConfig(
      {
        clientId: "client-1",
        clientSecret: "secret",
        domain,
        scopes: ["openid", "email"],
        postLogoutRedirectUri: "https://escouade.test/sign",
      },
      fakeFetch,
      async () => {
        mismatches += 1;
      },
    );
    const idTokenFor = (sub?: string) =>
      new UnsecuredJWT(sub ? { sub } : {}).encode();
    const user = await config.getUserInfo?.({
      accessToken: "at",
      tokenType: "Bearer",
      idToken: idTokenFor("agent-2"),
    } as never);
    expect(user?.id).toBe("agent-2");
    // Better Auth 1.7 tient le compte par le `sub` du profil (#4).
    expect(user?.sub).toBe("agent-2");
    expect(user?.siret).toBe("11000000000000");
    expect(user?.email).toBe("camille.martin@finances.exemple.fr");
    expect(user?.name).toBe("Camille Martin");
    expect(user?.emailVerified).toBe(true);
    expect(mismatches).toBe(0);

    // #1335 : un autre `sub`, un id_token sans `sub`, illisible ou absent ne connecte personne.
    for (const idToken of [
      idTokenFor("agent-3"),
      idTokenFor("AGENT-2"),
      idTokenFor(),
      "illisible",
      undefined,
    ])
      expect(
        await config.getUserInfo?.({ accessToken: "at", idToken } as never),
      ).toBeNull();
    expect(mismatches).toBe(5);
  });

  test("the post-logout address is the app's sign-in page, as the guide has it declared (#4)", () => {
    const proconnect = (overrides: Record<string, string | undefined>) =>
      loadConfig(
        testEnvironment({
          PROCONNECT_CLIENT_ID: "client-1",
          PROCONNECT_CLIENT_SECRET: "secret",
          PROCONNECT_DOMAIN: domain,
          BETTER_AUTH_URL: "https://api.escouade.test/",
          ...overrides,
        }),
      ).auth?.proconnect?.postLogoutRedirectUri;
    // Sans autre adresse, l'application est servie avec l'API.
    expect(proconnect({})).toBe("https://api.escouade.test/sign");
    // Sinon, l'adresse de l'application, comme pour le reste du déploiement.
    expect(proconnect({ TRUSTED_ORIGINS: "https://escouade.test" })).toBe(
      "https://escouade.test/sign",
    );
    expect(
      proconnect({
        TRUSTED_ORIGINS: "https://escouade.test",
        OPENBOT_APP_URL: "https://app.escouade.test/",
      }),
    ).toBe("https://app.escouade.test/sign");
  });

  test("the sign-in audit carries siret and idp_id from ProConnect, for this request only (#4)", () => {
    const request = { context: {} };
    const other = { context: {} };
    noteProConnectSignIn(
      {
        method: "oauth",
        oauth: {
          providerId: "proconnect",
          profile: { siret: "11000000000000", idp_id: "fi-1", email: "a@b.c" },
        },
      },
      request,
    );
    expect(proconnectSignInAudit(request)).toEqual({
      siret: "11000000000000",
      idp_id: "fi-1",
    });
    expect(proconnectSignInAudit(other)).toEqual({});
    expect(proconnectSignInAudit(null)).toEqual({});

    // Une autre connexion que ProConnect n'apporte rien.
    const google = { context: {} };
    noteProConnectSignIn(
      {
        method: "oauth",
        oauth: { providerId: "google", profile: { siret: "x", idp_id: "y" } },
      },
      google,
    );
    expect(proconnectSignInAudit(google)).toEqual({});
  });

  test("each sign-out gets a fresh, unguessable state (#4)", () => {
    const states = new Set(Array.from({ length: 50 }, () => logoutState()));
    expect(states.size).toBe(50);
    for (const state of states) expect(state).toMatch(/^[A-Za-z0-9_-]{32}$/);
  });
});
