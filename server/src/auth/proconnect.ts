// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { randomBytes } from "node:crypto";
import type { GenericOAuthConfig } from "better-auth/plugins";
import {
  createRemoteJWKSet,
  decodeJwt,
  decodeProtectedHeader,
  jwtVerify,
} from "jose";
import type { ProConnectAuthConfig } from "../config";

/**
 * ProConnect (DINUM) comme fournisseur d'identité, par le plugin OAuth générique de Better Auth.
 *
 * Ce qui diffère d'un OIDC ordinaire, et pourquoi ce module existe :
 * - le point UserInfo de ProConnect répond un JWT signé (`application/jwt`) si un algorithme de
 *   signature a été choisi pour le client, du JSON sinon (#4). Le JWT est vérifié ici contre le JWKS
 *   publié par la découverte, avec l'émetteur attendu, avant qu'un seul champ soit lu. Un client
 *   réglé en `HS256` ne passe donc pas, ni pour le UserInfo ni pour l'id_token : le guide fait
 *   choisir `ES256` ou `RS256` ;
 * - le nom d'usage est `usual_name`, pas `family_name` ;
 * - `siret` et `idp_id` disent pour quelle structure et par quel fournisseur d'identité l'agent est
 *   arrivé : ils sont écrits dans la ligne `session.signed_in` du registre (#4, voir
 *   `noteProConnectSignIn`) ;
 * - la déconnexion ferme aussi la session ProConnect : le navigateur est envoyé vers
 *   `end_session_endpoint` avec `id_token_hint`, `post_logout_redirect_uri` et un `state` tiré au
 *   hasard, tous trois exigés par ProConnect (#4, voir `logoutState`).
 *
 * Le jeton d'identité, lui, est vérifié par Better Auth (signature, émetteur, audience, nonce) :
 * `requireIdTokenVerification` refuse une connexion dont l'id_token ne passe pas. Better Auth le garde
 * ensuite dans la ligne `accounts` de l'agent (`id_token`), mise à jour à chaque connexion, et c'est
 * de là que sa route de déconnexion le reprend pour `id_token_hint`. Il ne passe jamais par un
 * journal ni par le registre ; il ne sort que dans l'adresse de déconnexion, que le navigateur ouvre.
 *
 * Le `sub` du UserInfo doit être celui de cet id_token (OpenID Connect Core 1.0, § 5.3.2). Better Auth
 * ne le compare pas : `getUserInfo` le fait ici, avant qu'un champ du UserInfo serve (#1335).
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

/**
 * Le `sub` de l'id_token de cette connexion. Better Auth en a déjà vérifié la signature, l'émetteur,
 * l'audience et le nonce quand il appelle `getUserInfo` : le lire suffit. Rien si l'id_token manque ou
 * ne se lit pas.
 */
function idTokenSubject(idToken: string | undefined): string | undefined {
  if (!idToken) return undefined;
  try {
    return decodeJwt(idToken).sub;
  } catch {
    return undefined;
  }
}

/**
 * `onSubjectMismatch` : appelé quand une connexion est refusée parce que le UserInfo n'est pas celui de
 * la personne de l'id_token (#1335). Il ne reçoit rien de l'une ni de l'autre.
 */
export function proconnectOAuthConfig(
  config: ProConnectAuthConfig,
  fetchImpl: typeof fetch = fetch,
  onSubjectMismatch: () => Promise<void> = async () => undefined,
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
    // L'adresse de retour après la déconnexion. `end_session_endpoint` vient de la découverte.
    postLogoutRedirectURI: config.postLogoutRedirectUri,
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
      if (!claims.sub) return null;
      if (claims.sub !== idTokenSubject(tokens.idToken)) {
        await onSubjectMismatch();
        return null;
      }
      if (!claims.email) return null;
      return {
        /*
         * Better Auth 1.7 tient le compte d'un fournisseur OIDC par le `sub` de ce profil : sans lui,
         * le retour de ProConnect finissait sur `unable_to_get_user_info` (#4).
         */
        sub: claims.sub,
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

/** Ce qu'une connexion ProConnect apporte à sa ligne `session.signed_in` du registre (#4). */
export type ProConnectSignIn = { siret?: string; idp_id?: string };

/*
 * Le `siret` et l'`idp_id` d'une connexion, le temps de la requête qui revient de ProConnect.
 *
 * Better Auth ne garde du profil que les champs déclarés sur la personne, et ces deux-là n'en sont
 * pas : les y ajouter demanderait deux colonnes. Le profil passe en revanche par `validateUserInfo`,
 * et la ligne du registre s'écrit à la création de la session, dans la même requête. Better Auth
 * donne aux deux le même objet de contexte (`ctx.context`), propre à cette requête : il sert de clé.
 * Deux connexions simultanées ne se mélangent donc pas, et une WeakMap ne garde rien au-delà de la
 * requête, même pour une connexion refusée entre les deux.
 */
const signIns = new WeakMap<object, ProConnectSignIn>();

type EndpointContext = { context?: unknown } | null | undefined;

function requestKey(endpoint: EndpointContext): object | undefined {
  const key = endpoint?.context;
  return key && typeof key === "object" ? key : undefined;
}

/** Retient le `siret` et l'`idp_id` d'une connexion ProConnect, depuis `validateUserInfo`. */
export function noteProConnectSignIn(
  source: {
    method: string;
    oauth?: { providerId: string; profile?: Record<string, unknown> };
  },
  endpoint: EndpointContext,
): void {
  if (source.method !== "oauth") return;
  if (source.oauth?.providerId !== PROCONNECT_PROVIDER_ID) return;
  const key = requestKey(endpoint);
  if (!key) return;
  const profile = source.oauth.profile ?? {};
  signIns.set(key, {
    ...(typeof profile.siret === "string" ? { siret: profile.siret } : {}),
    ...(typeof profile.idp_id === "string" ? { idp_id: profile.idp_id } : {}),
  });
}

/** Ce que la connexion de cette requête apporte à `session.signed_in` : rien hors ProConnect. */
export function proconnectSignInAudit(
  endpoint: EndpointContext,
): ProConnectSignIn {
  const key = requestKey(endpoint);
  return (key && signIns.get(key)) || {};
}

/**
 * Le `state` d'une déconnexion : ProConnect l'exige, et le renvoie tel quel sur l'adresse de retour.
 *
 * Tiré au hasard par le serveur à chaque déconnexion, jamais repris du navigateur. Il n'est pas
 * vérifié au retour, et c'est voulu : la session d'ici est fermée avant le départ vers ProConnect, la
 * page d'arrivée (`/sign`) n'agit pas, et il ne reste donc rien qu'un retour forgé pourrait déclencher.
 */
export function logoutState(): string {
  return randomBytes(24).toString("base64url");
}
