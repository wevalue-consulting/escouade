// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { randomUUID } from "node:crypto";
import { exportJWK, generateKeyPair, type JWK, SignJWT } from "jose";

/**
 * Un faux ProConnect, pour les tests de la connexion et de la déconnexion (#4).
 *
 * Il répond à son adresse réelle (`https://<domaine>/api/v2/...`) par un `fetch` substitué : aucun
 * port, aucune sortie. Il suit la documentation des partenaires ProConnect sur ce qu'Escouade
 * utilise, et seulement là :
 * - la découverte OpenID, sous `/api/v2` ;
 * - le point de jetons : un code donné une fois, l'`id_token` signé (ES256) avec le `nonce` de la
 *   demande, l'émetteur et le client attendus ;
 * - le UserInfo en JWT signé (`application/jwt`), avec `siret` et `idp_id` ;
 * - `end_session_endpoint` publié, que le navigateur ouvre : le faux ne le sert pas, le test lit
 *   l'adresse que le serveur rend.
 *
 * Le test joue le navigateur et la mire : il lit l'URL d'autorisation, puis demande un code au faux
 * pour l'agent qui « se connecte » (`authorize`).
 *
 * Avec `userinfo: "json"`, il tient lieu d'un fournisseur OIDC ordinaire (Okta) : le UserInfo
 * répond du JSON, comme le lit le plugin OAuth générique de Better Auth.
 */

export type FakeAgent = {
  sub: string;
  email: string;
  given_name: string;
  usual_name: string;
  siret: string;
  idp_id: string;
};

export type FakeProConnect = {
  domain: string;
  issuer: string;
  endSessionEndpoint: string;
  /** Ce que la mire rend pour cet agent : un code à usage unique, lié au nonce de la demande. */
  authorize: (agent: FakeAgent, nonce: string) => string;
  /** Les `id_token` émis, dans l'ordre. */
  idTokens: string[];
  /** Combien de fois le point UserInfo a répondu un agent. */
  userinfoAnswers: () => number;
  /**
   * Publie un autre `end_session_endpoint` dans la découverte (#324), par exemple sur un autre hôte ;
   * sans argument, celui d'origine. Ne vaut que pour une instance de Better Auth créée après.
   */
  publishEndSessionEndpoint: (url?: string) => void;
  /**
   * Fait répondre au point UserInfo l'agent donné, quel que soit le jeton d'accès (#1335) : son `sub`
   * n'est alors plus celui de l'id_token. Sans argument, le UserInfo redevient celui de l'agent connecté.
   */
  answerUserinfoWith: (agent?: FakeAgent) => void;
  fetch: (request: Request) => Promise<Response> | null;
};

export async function startFakeProConnect(input: {
  domain: string;
  clientId: string;
  clientSecret: string;
  /** La forme du UserInfo : un JWT signé, comme ProConnect (par défaut), ou du JSON. */
  userinfo?: "jwt" | "json";
}): Promise<FakeProConnect> {
  const issuer = `https://${input.domain}/api/v2`;
  const { privateKey, publicKey } = await generateKeyPair("ES256");
  const kid = `cle-${randomUUID().slice(0, 8)}`;
  const jwk: JWK = {
    ...(await exportJWK(publicKey)),
    kid,
    alg: "ES256",
    use: "sig",
  };
  const codes = new Map<string, { agent: FakeAgent; nonce: string }>();
  const accessTokens = new Map<string, FakeAgent>();
  const idTokens: string[] = [];
  let userinfoAnswers = 0;
  let otherAgent: FakeAgent | undefined;
  const endSessionEndpoint = `${issuer}/session/end`;

  const discovery = {
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    userinfo_endpoint: `${issuer}/userinfo`,
    jwks_uri: `${issuer}/jwks`,
    end_session_endpoint: endSessionEndpoint,
    id_token_signing_alg_values_supported: ["ES256", "RS256"],
    userinfo_signing_alg_values_supported: ["ES256", "RS256"],
    response_types_supported: ["code"],
    scopes_supported: [
      "openid",
      "email",
      "given_name",
      "usual_name",
      "uid",
      "siret",
      "idp_id",
    ],
    token_endpoint_auth_methods_supported: [
      "client_secret_post",
      "client_secret_basic",
    ],
    code_challenge_methods_supported: ["S256"],
  };

  const sign = (claims: Record<string, unknown>) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "ES256", kid })
      .setIssuer(issuer)
      .setAudience(input.clientId)
      .setIssuedAt()
      .setExpirationTime("2m")
      .sign(privateKey);

  const clientAuthenticated = (request: Request, form: URLSearchParams) => {
    const basic = request.headers.get("authorization");
    if (basic?.startsWith("Basic ")) {
      const [id, secret] = Buffer.from(basic.slice(6), "base64")
        .toString()
        .split(":")
        .map(decodeURIComponent);
      return id === input.clientId && secret === input.clientSecret;
    }
    return (
      form.get("client_id") === input.clientId &&
      form.get("client_secret") === input.clientSecret
    );
  };

  async function token(request: Request): Promise<Response> {
    const form = new URLSearchParams(await request.text());
    if (!clientAuthenticated(request, form))
      return Response.json({ error: "invalid_client" }, { status: 401 });
    const granted = codes.get(form.get("code") ?? "");
    if (form.get("grant_type") !== "authorization_code" || !granted)
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    codes.delete(form.get("code") ?? "");
    const accessToken = `at-${randomUUID()}`;
    accessTokens.set(accessToken, granted.agent);
    const idToken = await sign({
      sub: granted.agent.sub,
      nonce: granted.nonce,
      acr: "eidas1",
      amr: ["pwd"],
      auth_time: Math.floor(Date.now() / 1000),
    });
    idTokens.push(idToken);
    return Response.json({
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: 60,
      id_token: idToken,
      scope: "openid email given_name usual_name uid siret idp_id",
    });
  }

  async function userinfo(request: Request): Promise<Response> {
    const bearer = request.headers
      .get("authorization")
      ?.replace(/^Bearer /, "");
    const connected = bearer ? accessTokens.get(bearer) : undefined;
    if (!connected) return new Response(null, { status: 401 });
    const agent = otherAgent ?? connected;
    userinfoAnswers += 1;
    if (input.userinfo === "json")
      return Response.json({
        ...agent,
        email_verified: true,
        name: `${agent.given_name} ${agent.usual_name}`,
      });
    return new Response(await sign({ ...agent, uid: agent.sub }), {
      headers: { "content-type": "application/jwt; charset=utf-8" },
    });
  }

  return {
    domain: input.domain,
    issuer,
    endSessionEndpoint,
    idTokens,
    userinfoAnswers: () => userinfoAnswers,
    publishEndSessionEndpoint: (url) => {
      discovery.end_session_endpoint = url ?? endSessionEndpoint;
    },
    answerUserinfoWith: (agent) => {
      otherAgent = agent;
    },
    authorize: (agent, nonce) => {
      const code = `code-${randomUUID()}`;
      codes.set(code, { agent, nonce });
      return code;
    },
    fetch: (request) => {
      const url = new URL(request.url);
      if (url.hostname !== input.domain) return null;
      switch (url.pathname) {
        case "/api/v2/.well-known/openid-configuration":
          return Promise.resolve(Response.json(discovery));
        case "/api/v2/jwks":
          return Promise.resolve(Response.json({ keys: [jwk] }));
        case "/api/v2/token":
          return token(request);
        case "/api/v2/userinfo":
          return userinfo(request);
        default:
          return Promise.resolve(new Response("not found", { status: 404 }));
      }
    },
  };
}
