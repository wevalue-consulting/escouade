// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import {
  proconnectDiscoveryUrl,
  proconnectDisplayName,
  proconnectOAuthConfig,
  readProConnectUserInfo,
} from "../src/auth/proconnect";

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
      email: "Agent@Interieur.gouv.fr",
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
    });
    expect(config.providerId).toBe("proconnect");
    expect(config.pkce).toBe(true);
    expect(config.requireIdTokenVerification).toBe(true);
    expect(config.authorizationUrlParams).toEqual({ acr_values: "eidas1" });
    expect(config.discoveryUrl).toBe(proconnectDiscoveryUrl(domain));
  });

  test("getUserInfo maps a verified agent to an OpenBot user", async () => {
    const fakeFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/.well-known/openid-configuration"))
        return Response.json(discovery);
      if (url === discovery.userinfo_endpoint)
        return new Response(
          JSON.stringify({
            sub: "agent-2",
            email: "Camille.Martin@finances.gouv.fr",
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
      },
      fakeFetch,
    );
    const user = await config.getUserInfo?.({
      accessToken: "at",
      tokenType: "Bearer",
    } as never);
    expect(user?.id).toBe("agent-2");
    expect(user?.email).toBe("camille.martin@finances.gouv.fr");
    expect(user?.name).toBe("Camille Martin");
    expect(user?.emailVerified).toBe(true);
  });
});
