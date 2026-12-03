// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { GenericOAuthConfig } from "better-auth/plugins";
import { createRemoteJWKSet, decodeProtectedHeader, jwtVerify } from "jose";
import type { ProConnectAuthConfig } from "../config";

/**
 * ProConnect (DINUM) comme fournisseur d'identité, par le plugin OAuth générique de Better Auth.
 *
 * Ce qui diffère d'un OIDC ordinaire, et pourquoi ce module existe :
 * - le point UserInfo de ProConnect répond un JWT signé (`application/jwt`), pas du JSON. Il est
 *   vérifié ici contre le JWKS publié par la découverte, avec l'émetteur attendu, avant qu'un seul
 *   champ soit lu ; un JSON simple est accepté aussi, pour un environnement qui en renverrait ;
 * - le nom d'usage est `usual_name`, pas `family_name` ;
 * - `siret` et `idp_id` disent pour quelle structure et par quel fournisseur d'identité l'agent est
 *   arrivé : on les garde dans le profil pour l'audit et les règles d'accès.
 *
 * Le jeton d'identité, lui, est vérifié par Better Auth (signature, émetteur, audience, nonce) :
 * `requireIdTokenVerification` refuse une connexion dont l'id_token ne passe pas.
 */
export const PROCONNECT_PROVIDER_ID = "proconnect";

type Discovery = {
  issuer: string;
  jwks_uri: string;
  userinfo_endpoint: string;
  end_session_endpoint?: string;
};

export function proconnectIssuerBase(domain: string): string {
  return `https://${domain}/api/v2`;
}

export function proconnectDiscoveryUrl(domain: string): string {
  return `${proconnectIssuerBase(domain)}/.well-known/openid-configuration`;
}

/** Ce que ProConnect renvoie sur l'agent, une fois vérifié. */
export type ProConnectClaims = {
  sub: string;
  email?: string;
  given_name?: string;
  usual_name?: string;
  uid?: string;
  siret?: string;
  idp_id?: string;
  organization_label?: string;
  phone_number?: string;
};

export function proconnectDisplayName(claims: ProConnectClaims): string {
  const name = [claims.given_name, claims.usual_name]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(" ");
  return name || claims.email || claims.sub;
}

/**
 * Lit la réponse UserInfo : un JWT signé vérifié contre le JWKS, ou un JSON.
 *
 * `fetchImpl` et `keySet` sont injectables pour les tests.
 */
export async function readProConnectUserInfo(
  response: Response,
  discovery: Discovery,
  clientId: string,
  keySet: Parameters<typeof jwtVerify>[1] = createRemoteJWKSet(
    new URL(discovery.jwks_uri),
  ),
): Promise<ProConnectClaims> {
  const contentType = response.headers.get("content-type") ?? "";
  const body = await response.text();
  if (contentType.includes("application/json")) {
    return JSON.parse(body) as ProConnectClaims;
  }
  const token = body.trim();
  // Une forme JWS compacte, sinon on refuse plutôt que de deviner.
  decodeProtectedHeader(token);
  const { payload } = await jwtVerify(token, keySet, {
    issuer: discovery.issuer,
    audience: clientId,
  });
  return payload as unknown as ProConnectClaims;
}

async function loadDiscovery(
  domain: string,
  fetchImpl: typeof fetch,
): Promise<Discovery> {
  const response = await fetchImpl(proconnectDiscoveryUrl(domain), {
    headers: { accept: "application/json" },
  });
  if (!response.ok) {
    throw new Error(
      `ProConnect discovery answered ${response.status} at ${proconnectDiscoveryUrl(domain)}`,
    );
  }
  const discovery = (await response.json()) as Discovery;
  if (!discovery.jwks_uri || !discovery.userinfo_endpoint) {
    throw new Error(
      "ProConnect discovery has no jwks_uri or userinfo_endpoint",
    );
  }
  return discovery;
}

export function proconnectOAuthConfig(
  config: ProConnectAuthConfig,
  fetchImpl: typeof fetch = fetch,
): GenericOAuthConfig {
  let discovery: Promise<Discovery> | undefined;
  const discover = () => {
    discovery ??= loadDiscovery(config.domain, fetchImpl).catch((error) => {
      // Un échec n'est pas mémorisé : la connexion suivante redemande.
      discovery = undefined;
      throw error;
    });
    return discovery;
  };

  return {
    providerId: PROCONNECT_PROVIDER_ID,
    name: "ProConnect",
    discoveryUrl: proconnectDiscoveryUrl(config.domain),
    clientId: config.clientId,
    clientSecret: config.clientSecret,
    scopes: config.scopes,
    pkce: true,
    requireIdTokenVerification: true,
    ...(config.acrValues
      ? { authorizationUrlParams: { acr_values: config.acrValues } }
      : {}),
    getUserInfo: async (tokens) => {
      if (!tokens.accessToken) return null;
      const found = await discover();
      const response = await fetchImpl(found.userinfo_endpoint, {
        headers: { authorization: `Bearer ${tokens.accessToken}` },
      });
      if (!response.ok) return null;
      const claims = await readProConnectUserInfo(
        response,
        found,
        config.clientId,
      );
      if (!claims.sub || !claims.email) return null;
      return {
        id: claims.sub,
        email: claims.email.toLowerCase(),
        // ProConnect n'atteste l'adresse que par le fournisseur d'identité de l'agent ; elle est
        // tenue pour vérifiée, comme le fait la DINUM pour ses propres services.
        emailVerified: true,
        name: proconnectDisplayName(claims),
        siret: claims.siret,
        idp_id: claims.idp_id,
        uid: claims.uid,
      };
    },
  };
}
