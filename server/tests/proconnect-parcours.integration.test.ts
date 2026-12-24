// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { decryptOAuthToken, setTokenUtil } from "better-auth/oauth2";
import { and, eq, inArray, like } from "drizzle-orm";
import { decodeJwt } from "jose";
import { createAuditStore } from "../src/audit";
import { createAuth, SIGN_OUT_CLEAR_SITE_DATA } from "../src/auth";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import { accounts, auditEvents, sessions, users } from "../src/db/schema";
import { createServiceDirectory } from "../src/identity/services";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";
import {
  type FakeAgent,
  type FakeProConnect,
  startFakeProConnect,
} from "./support/fake-proconnect";

/**
 * ProConnect de bout en bout, contre un faux ProConnect (#4) : la connexion par le chemin de
 * l'application (`/sign-in/social`, puis le retour sur `/callback/proconnect`), l'audit de la
 * connexion, et la déconnexion, qui renvoie le navigateur vers `end_session_endpoint`.
 *
 * Ce que l'essai réel en intégration reste seul à dire (point 4 de l'issue) : le format exact du
 * UserInfo de ProConnect, qu'il accepte l'adresse de retour déclarée, et qu'il ferme sa session
 * avec un id_token_hint expiré, ou sans lui avec `client_id`.
 *
 * Un Okta est configuré à côté, lui aussi faux, avec un UserInfo en JSON : sa connexion et sa
 * déconnexion doivent rester ce qu'elles étaient avant #4.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const tag = randomUUID().slice(0, 8);
const DOMAIN = `proconnect-${tag}.test`;
const CLIENT_ID = `client-${tag}`;
const CLIENT_SECRET = `secret-${tag}`;
const BASE = "http://127.0.0.1:7490";
const APP = "http://127.0.0.1:7491";
/** Un Okta configuré à côté, qui publie lui aussi une déconnexion : elle ne doit pas être suivie. */
const OKTA_DOMAIN = `okta-${tag}.test`;

const config = loadConfig(
  testEnvironment({
    GOOGLE_OAUTH_CLIENT_ID: undefined,
    GOOGLE_OAUTH_CLIENT_SECRET: undefined,
    PROCONNECT_CLIENT_ID: CLIENT_ID,
    PROCONNECT_CLIENT_SECRET: CLIENT_SECRET,
    PROCONNECT_DOMAIN: DOMAIN,
    OKTA_OAUTH_CLIENT_ID: `okta-${CLIENT_ID}`,
    OKTA_OAUTH_CLIENT_SECRET: `okta-${CLIENT_SECRET}`,
    OKTA_OAUTH_ISSUER: `https://${OKTA_DOMAIN}/api/v2`,
    BETTER_AUTH_URL: BASE,
    TRUSTED_ORIGINS: APP,
    INITIAL_ADMIN_EMAILS: `admin-${tag}@interieur.test`,
  }),
);
const auditStore = createAuditStore(database);

let proconnect: FakeProConnect;
let okta: FakeProConnect;
let auth: ReturnType<typeof createAuth>;
const realFetch = globalThis.fetch;

/** Tout ce que le serveur écrit sur la console pendant les parcours, pour y chercher l'id_token. */
const printed: string[] = [];
const consoleMethods = ["log", "info", "warn", "error", "debug"] as const;
const realConsole = Object.fromEntries(
  consoleMethods.map((name) => [name, console[name]]),
) as Record<(typeof consoleMethods)[number], (...args: unknown[]) => void>;

const agent = (name: string, siret: string, idp: string): FakeAgent => ({
  sub: `sub-${name}-${tag}`,
  email: `${name}-${tag}@interieur.test`,
  given_name: name,
  usual_name: "Martin",
  siret,
  idp_id: idp,
});

/** Un pot de cookies, comme le tient un navigateur. */
class Jar {
  private cookies = new Map<string, string>();
  take(response: Response) {
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const at = pair?.indexOf("=") ?? -1;
      if (!pair || at < 0) continue;
      const value = pair.slice(at + 1);
      if (value === "" || /max-age=0/i.test(line))
        this.cookies.delete(pair.slice(0, at));
      else this.cookies.set(pair.slice(0, at), value);
    }
  }
  header() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
  }
}

/**
 * Le navigateur clique sur le fournisseur (ProConnect sauf mention), la personne passe la mire, le
 * fournisseur la renvoie ici. Rend la réponse du retour, que la connexion ait abouti ou non.
 */
async function returnFromProvider(
  who: FakeAgent,
  provider: "proconnect" | "okta" = "proconnect",
  via: ReturnType<typeof createAuth> = auth,
) {
  const fake = provider === "okta" ? okta : proconnect;
  const jar = new Jar();
  const started = await via.handler(
    new Request(`${BASE}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: APP },
      body: JSON.stringify({ provider, callbackURL: `${APP}/` }),
    }),
  );
  expect(started.status).toBe(200);
  jar.take(started);
  const { url } = (await started.json()) as { url: string };
  const authorization = new URL(url);
  expect(`${authorization.origin}${authorization.pathname}`).toBe(
    `${fake.issuer}/authorize`,
  );
  const state = authorization.searchParams.get("state") ?? "";
  const nonce = authorization.searchParams.get("nonce") ?? "";
  const code = fake.authorize(who, nonce);

  const back = await via.handler(
    new Request(
      `${BASE}/api/auth/callback/${provider}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
      { headers: { cookie: jar.header() } },
    ),
  );
  expect(back.status).toBe(302);
  jar.take(back);
  return { fake, jar, authorization, started, back };
}

/** La même connexion, qui doit aboutir. */
async function signIn(
  who: FakeAgent,
  provider: "proconnect" | "okta" = "proconnect",
  via: ReturnType<typeof createAuth> = auth,
) {
  const { fake, jar, authorization, started, back } = await returnFromProvider(
    who,
    provider,
    via,
  );
  expect(back.headers.get("location")).toBe(`${APP}/`);
  const [row] = await database
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, who.email));
  if (!row) throw new Error(`${who.email} est connecté`);
  return {
    jar,
    authorization,
    userId: row.id,
    idToken: fake.idTokens.at(-1) ?? "",
    /** Les en-têtes du départ (`/sign-in/social`) et du retour (`/callback/<fournisseur>`). */
    headers: { started: started.headers, back: back.headers },
  };
}

function signOutResponse(
  jar: Jar,
  sent: Record<string, unknown> = {},
  via: ReturnType<typeof createAuth> = auth,
) {
  return via.handler(
    new Request(`${BASE}/api/auth/sign-out`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: APP,
        cookie: jar.header(),
      },
      body: JSON.stringify({ disableRedirect: true, ...sent }),
    }),
  );
}

async function signOut(jar: Jar, sent: Record<string, unknown> = {}) {
  const response = await signOutResponse(jar, sent);
  expect(response.status).toBe(200);
  return (await response.json()) as {
    success: boolean;
    url?: string;
    redirect?: boolean;
  };
}

/** La colonne `id_token` du compte ProConnect, telle que la base la garde. */
async function storedIdToken(userId: string) {
  const [account] = await database
    .select({ idToken: accounts.idToken })
    .from(accounts)
    .where(
      and(eq(accounts.userId, userId), eq(accounts.providerId, "proconnect")),
    );
  return account?.idToken ?? null;
}

/** Le contexte de Better Auth, tel que ses fonctions de jetons le prennent. */
const tokenContext = async () =>
  (await auth.$context) as unknown as Parameters<typeof decryptOAuthToken>[1];

const signedInRows = (userId: string) =>
  database
    .select({ payload: auditEvents.payload })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, "session.signed_in"),
        eq(auditEvents.targetId, userId),
      ),
    )
    .orderBy(auditEvents.createdAt);

beforeAll(async () => {
  proconnect = await startFakeProConnect({
    domain: DOMAIN,
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
  });
  okta = await startFakeProConnect({
    domain: OKTA_DOMAIN,
    clientId: `okta-${CLIENT_ID}`,
    clientSecret: `okta-${CLIENT_SECRET}`,
    userinfo: "json",
  });
  // ProConnect et Okta à leur adresse réelle, répondus ici ; rien d'autre ne sort. Installé avant
  // `createAuth` : Better Auth lit les découvertes dès qu'il s'initialise.
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request =
      input instanceof Request ? input : new Request(String(input), init);
    const answer =
      (await proconnect.fetch(request)) ?? (await okta.fetch(request));
    if (!answer)
      throw new Error(`sortie inattendue vers ${new URL(request.url).host}`);
    return answer;
  }) as typeof fetch;
  for (const name of consoleMethods)
    console[name] = (...args: unknown[]) => {
      printed.push(
        args
          .map((arg) => (typeof arg === "string" ? arg : Bun.inspect(arg)))
          .join(" "),
      );
    };
  auth = createAuth(config, database, undefined, auditStore);
  await auth.$context;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  for (const name of consoleMethods) console[name] = realConsole[name];
  await database
    .delete(users)
    .where(like(users.email, `%-${tag}@interieur.test`));
  await database.$client.end({ timeout: 5 });
});

describe("ProConnect, de la connexion à la déconnexion (#4)", () => {
  test("la connexion part de l'application et revient sur l'adresse de retour déclarée", async () => {
    const camille = agent("camille", "11000000000001", "fi-interieur");
    const { authorization } = await signIn(camille);
    // L'adresse que le guide fait déclarer à ProConnect, au caractère près.
    expect(authorization.searchParams.get("redirect_uri")).toBe(
      `${BASE}/api/auth/callback/proconnect`,
    );
    expect(authorization.searchParams.get("code_challenge_method")).toBe(
      "S256",
    );
    expect(authorization.searchParams.get("nonce")).toBeTruthy();
  });

  test("une nouvelle connexion conserve le service inscrit en base malgré les groupes du fournisseur", async () => {
    const who = {
      ...agent("service", "11000000000002", "fi-fictif"),
      groups: ["Finances"],
    };
    const { userId } = await signIn(who);
    await database
      .update(users)
      .set({ groups: ["Ressources humaines"] })
      .where(eq(users.id, userId));
    await signIn(who);
    const [person] = await database
      .select({ groups: users.groups })
      .from(users)
      .where(eq(users.id, userId));
    expect(person.groups).toEqual(["Ressources humaines"]);
  });

  test("la modification du profil conserve le service inscrit en base", async () => {
    const service = "Archives";
    const directory = createServiceDirectory(database, [service], false);
    const { jar, userId } = await signIn(
      agent("profil", "11000000000002", "fi-fictif"),
    );
    await database
      .update(users)
      .set({ groups: [service] })
      .where(eq(users.id, userId));

    const response = await auth.handler(
      new Request(`${BASE}/api/auth/update-user`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: APP,
          cookie: jar.header(),
        },
        body: JSON.stringify({ groups: [] }),
      }),
    );
    const [person] = await database
      .select({ groups: users.groups })
      .from(users)
      .where(eq(users.id, userId));
    expect(person.groups).toEqual([service]);
    expect(await directory.servicesOf(userId)).toEqual([service]);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "FIELD_NOT_ALLOWED" });
  });

  test("l'audit de la connexion porte le siret et l'idp_id de l'agent, connexion par connexion", async () => {
    const dominique = agent("dominique", "11000000000002", "fi-finances");
    const { userId, jar } = await signIn(dominique);
    expect((await signedInRows(userId)).map((row) => row.payload)).toEqual([
      {
        email: dominique.email,
        siret: "11000000000002",
        idp_id: "fi-finances",
      },
    ]);

    // Revenu pour une autre structure, par un autre fournisseur d'identité : la ligne dit lesquels.
    await signOut(jar);
    await signIn({ ...dominique, siret: "11000000000099", idp_id: "fi-autre" });
    expect((await signedInRows(userId)).map((row) => row.payload)).toEqual([
      {
        email: dominique.email,
        siret: "11000000000002",
        idp_id: "fi-finances",
      },
      {
        email: dominique.email,
        siret: "11000000000099",
        idp_id: "fi-autre",
      },
    ]);
  });

  test("deux connexions en même temps gardent chacune leur siret", async () => {
    const people = [
      agent("eva", "11000000000003", "fi-eva"),
      agent("farid", "11000000000004", "fi-farid"),
      agent("gaelle", "11000000000005", "fi-gaelle"),
    ];
    const signedIn = await Promise.all(people.map((who) => signIn(who)));
    for (const [index, who] of people.entries()) {
      const rows = await signedInRows(signedIn[index]?.userId ?? "");
      expect(rows.map((row) => row.payload)).toEqual([
        { email: who.email, siret: who.siret, idp_id: who.idp_id },
      ]);
    }
  });

  test("l'id_token de la connexion est gardé chiffré, à la première connexion comme aux suivantes (#324)", async () => {
    const hugo = agent("hugo", "11000000000006", "fi-hugo");
    // La première crée le compte (dans une transaction de Better Auth), la seconde le met à jour.
    const first = await signIn(hugo);
    const firstStored = await storedIdToken(first.userId);
    await signOut(first.jar);
    const second = await signIn(hugo);
    const secondStored = await storedIdToken(second.userId);

    for (const [stored, idToken] of [
      [firstStored, first.idToken],
      [secondStored, second.idToken],
    ] as const) {
      expect(idToken).toBeTruthy();
      expect(stored).toBeTruthy();
      // Aucune des trois parties du JWT n'est lisible dans la colonne.
      for (const part of idToken.split("."))
        expect(stored ?? "").not.toContain(part);
      // Chiffré comme les jetons d'accès et de rafraîchissement : la même fonction le relit.
      expect(await decryptOAuthToken(stored ?? "", await tokenContext())).toBe(
        idToken,
      );
    }
    expect(secondStored).not.toBe(firstStored);
  });

  test("avec SCIM, où Better Auth crée le compte dans une vraie transaction, l'id_token est aussi chiffré (#324)", async () => {
    process.env.SCIM_BEARER_TOKEN = `scim-${tag}`;
    let withScim: ReturnType<typeof createAuth>;
    try {
      withScim = createAuth(config, database, undefined, auditStore);
      await withScim.$context;
    } finally {
      delete process.env.SCIM_BEARER_TOKEN;
    }
    const { userId, idToken } = await signIn(
      agent("rose", "11000000000016", "fi-rose"),
      "proconnect",
      withScim,
    );
    const stored = await storedIdToken(userId);
    expect(stored).not.toContain(".");
    expect(await decryptOAuthToken(stored ?? "", await tokenContext())).toBe(
      idToken,
    );
  });

  test("un id_token resté en clair, écrit avant le chiffrement, sert encore à la déconnexion (#324)", async () => {
    const { jar, userId, idToken } = await signIn(
      agent("olga", "11000000000014", "fi-olga"),
    );
    // La ligne telle qu'une version d'avant l'a laissée : écrite en clair, sans Better Auth.
    await database
      .update(accounts)
      .set({ idToken })
      .where(
        and(eq(accounts.userId, userId), eq(accounts.providerId, "proconnect")),
      );
    expect(await storedIdToken(userId)).toBe(idToken);
    const logout = new URL((await signOut(jar)).url ?? "");
    expect(logout.searchParams.get("id_token_hint")).toBe(idToken);
  });

  test("un id_token que BETTER_AUTH_SECRET ne sait plus lire est laissé de côté : la déconnexion part sans id_token_hint (#324)", async () => {
    const { jar, userId, idToken } = await signIn(
      agent("paul", "11000000000015", "fi-paul"),
    );
    // Chiffré par un autre secret, comme après un changement de BETTER_AUTH_SECRET.
    const otherSecret = (await setTokenUtil(idToken, {
      options: { account: { encryptOAuthTokens: true } },
      secretConfig: `un-autre-secret-de-test-${tag}`,
    } as unknown as Parameters<typeof setTokenUtil>[1])) as string;
    await database
      .update(accounts)
      .set({ idToken: otherSecret })
      .where(
        and(eq(accounts.userId, userId), eq(accounts.providerId, "proconnect")),
      );
    const logout = new URL((await signOut(jar)).url ?? "");
    expect(`${logout.origin}${logout.pathname}`).toBe(
      proconnect.endSessionEndpoint,
    );
    expect(logout.searchParams.get("id_token_hint")).toBeNull();
    expect(logout.searchParams.get("post_logout_redirect_uri")).toBe(
      `${APP}/sign`,
    );
    expect(
      printed.filter((line) => line.includes("id-token-decrypt-failed")),
    ).not.toEqual([]);
    expect(
      printed.filter(
        (line) => line.includes(otherSecret) || line.includes(idToken),
      ),
    ).toEqual([]);
  });

  test("sans id_token gardé, la déconnexion part quand même chez ProConnect, sans id_token_hint mais avec client_id (#4)", async () => {
    const { jar, userId } = await signIn(
      agent("quentin", "11000000000021", "fi-quentin"),
    );
    // Le compte ProConnect sans id_token : la colonne vide.
    await database
      .update(accounts)
      .set({ idToken: null })
      .where(
        and(eq(accounts.userId, userId), eq(accounts.providerId, "proconnect")),
      );
    expect(await storedIdToken(userId)).toBeNull();
    const logout = new URL((await signOut(jar)).url ?? "");
    expect(`${logout.origin}${logout.pathname}`).toBe(
      proconnect.endSessionEndpoint,
    );
    expect(logout.searchParams.get("id_token_hint")).toBeNull();
    // Par lui que ProConnect reconnaît Escouade quand l'id_token ne peut être fourni (sa
    // documentation). Better Auth l'envoie à chaque déconnexion, avec ou sans id_token.
    expect(logout.searchParams.get("client_id")).toBe(CLIENT_ID);
    // `state` et `post_logout_redirect_uri` restent : ProConnect les exige.
    expect(logout.searchParams.get("post_logout_redirect_uri")).toBe(
      `${APP}/sign`,
    );
    expect(logout.searchParams.get("state")).toMatch(/^[A-Za-z0-9_-]{32}$/);
    // La session d'ici est fermée, avec ou sans id_token.
    const left = await database
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.userId, userId));
    expect(left).toEqual([]);
  });

  test("un id_token expiré part tel quel en id_token_hint, une heure après son exp (#4)", async () => {
    const { jar, idToken } = await signIn(
      agent("salome", "11000000000022", "fi-salome"),
    );
    const { exp } = decodeJwt(idToken);
    if (typeof exp !== "number") throw new Error("l'id_token porte son exp");
    /*
     * Une heure après l'expiration. La déconnexion OIDC (RP-Initiated Logout 1.0, § 2) recommande
     * au fournisseur (SHOULD) d'accepter un id_token_hint même passé son `exp`, tant que la session
     * y est en cours ou récente : l'écarter ici, ou exiger un jeton frais, ferait partir presque
     * toute déconnexion sans lui.
     */
    setSystemTime(new Date((exp + 3600) * 1000));
    try {
      expect(Date.now() / 1000).toBeGreaterThan(exp);
      const logout = new URL((await signOut(jar)).url ?? "");
      expect(`${logout.origin}${logout.pathname}`).toBe(
        proconnect.endSessionEndpoint,
      );
      expect(logout.searchParams.get("id_token_hint")).toBe(idToken);
      expect(logout.searchParams.get("client_id")).toBe(CLIENT_ID);
      expect(logout.searchParams.get("post_logout_redirect_uri")).toBe(
        `${APP}/sign`,
      );
    } finally {
      setSystemTime();
    }
  });

  test("la déconnexion ferme la session ici et renvoie vers ProConnect avec id_token_hint, post_logout_redirect_uri et un state neuf", async () => {
    const ines = agent("ines", "11000000000007", "fi-ines");
    const first = await signIn(ines);
    const answer = await signOut(first.jar);
    expect(answer.success).toBe(true);
    expect(answer.redirect).toBe(false);
    const logout = new URL(answer.url ?? "");
    expect(`${logout.origin}${logout.pathname}`).toBe(
      proconnect.endSessionEndpoint,
    );
    expect(logout.searchParams.get("id_token_hint")).toBe(first.idToken);
    // L'adresse de l'application, page de connexion : celle que le guide fait déclarer.
    expect(logout.searchParams.get("post_logout_redirect_uri")).toBe(
      `${APP}/sign`,
    );
    const state = logout.searchParams.get("state") ?? "";
    expect(state.length).toBeGreaterThanOrEqual(22);

    // La session d'ici est fermée avant le départ vers ProConnect.
    const left = await database
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.userId, first.userId));
    expect(left).toEqual([]);

    // Un state neuf à chaque déconnexion, tiré par le serveur : celui qu'enverrait le navigateur ne
    // passe pas.
    const second = await signIn(ines);
    const again = new URL(
      (await signOut(second.jar, { state: "choisi-par-le-navigateur" })).url ??
        "",
    );
    expect(again.searchParams.get("state")).toBeTruthy();
    expect(again.searchParams.get("state")).not.toBe(state);
    expect(again.searchParams.get("state")).not.toBe(
      "choisi-par-le-navigateur",
    );
    expect(again.searchParams.get("id_token_hint")).toBe(second.idToken);
  });

  test("l'adresse de retour reste celle de la configuration, quel que soit le callbackURL envoyé", async () => {
    const karim = agent("karim", "11000000000009", "fi-karim");
    for (const sent of [`${APP}/ailleurs`, "/api/auth/autre"]) {
      const { jar } = await signIn(karim);
      const answer = await signOut(jar, { callbackURL: sent });
      const logout = new URL(answer.url ?? "");
      expect(`${logout.origin}${logout.pathname}`).toBe(
        proconnect.endSessionEndpoint,
      );
      expect(logout.searchParams.get("post_logout_redirect_uri")).toBe(
        `${APP}/sign`,
      );
    }
  });

  test("un UserInfo d'une autre personne que celle de l'id_token ne connecte personne (#1335)", async () => {
    // La victime a déjà un compte : c'est lui que le UserInfo ouvrirait. L'inconnue n'en a pas.
    const victime = agent("victime", "11000000000009", "fi-interieur");
    const inconnue = agent("inconnue", "11000000000009", "fi-interieur");
    const connectee = agent("connectee", "11000000000009", "fi-interieur");
    const { userId } = await signIn(victime);
    const refusals = () =>
      database
        .select({
          id: auditEvents.id,
          targetId: auditEvents.targetId,
          payload: auditEvents.payload,
        })
        .from(auditEvents)
        .where(eq(auditEvents.eventType, "session.refused"));
    const known = new Set((await refusals()).map((row) => row.id));
    const linesBefore = printed.length;

    for (const autre of [victime, inconnue]) {
      proconnect.answerUserinfoWith(autre);
      try {
        const { back, jar } = await returnFromProvider(connectee);
        const location = new URL(back.headers.get("location") ?? "");
        expect(`${location.origin}${location.pathname}`).toBe(`${APP}/sign`);
        expect(location.searchParams.get("error")).toBe(
          "unable_to_get_user_info",
        );
        expect(jar.header()).not.toContain("session_token");
      } finally {
        proconnect.answerUserinfoWith();
      }
    }

    // Aucun compte créé, aucune session de plus pour la victime.
    expect(
      await database
        .select({ id: users.id })
        .from(users)
        .where(inArray(users.email, [connectee.email, inconnue.email])),
    ).toEqual([]);
    expect(
      await database
        .select({ id: sessions.id })
        .from(sessions)
        .where(eq(sessions.userId, userId)),
    ).toHaveLength(1);

    // Le registre dit le refus, sans rien de l'une ni de l'autre ; le journal non plus.
    const written = (await refusals()).filter((row) => !known.has(row.id));
    const line = {
      targetId: null,
      payload: {
        provider: "proconnect",
        reason: "the UserInfo subject is not the one in the id_token",
      },
    };
    expect(
      written.map(({ targetId, payload }) => ({ targetId, payload })),
    ).toEqual([line, line]);
    const said = printed.slice(linesBefore).join("\n");
    for (const who of [victime, inconnue, connectee]) {
      expect(said).not.toContain(who.sub);
      expect(said).not.toContain(who.email);
    }

    // La même personne, quand les deux réponses s'accordent, se connecte.
    await signIn(connectee);
  });

  test("l'id_token n'est ni journalisé ni inscrit au registre", async () => {
    const jules = agent("jules", "11000000000008", "fi-jules");
    const { jar, userId, idToken } = await signIn(jules);
    await signOut(jar);
    expect(idToken).toBeTruthy();
    expect(printed.filter((line) => line.includes(idToken))).toEqual([]);
    const ids = (
      await database
        .select({ id: users.id })
        .from(users)
        .where(like(users.email, `%-${tag}@interieur.test`))
    ).map((row) => row.id);
    const rows = await database
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(inArray(auditEvents.targetId, [userId, ...ids]));
    expect(rows.length).toBeGreaterThan(0);
    for (const token of proconnect.idTokens)
      expect(
        rows.filter((row) => JSON.stringify(row.payload).includes(token)),
      ).toEqual([]);
  });

  test("Okta ne change pas : sa déconnexion ne mène pas chez Okta, celle de ProConnect si", async () => {
    type Provider = {
      id: string;
      createEndSessionURL?: (data: {
        idToken?: string;
        state?: string;
      }) => Promise<URL | null>;
    };
    const providers = (
      (await auth.$context) as unknown as { socialProviders: Provider[] }
    ).socialProviders;
    const endSession = (id: string) =>
      providers
        .find((provider) => provider.id === id)
        ?.createEndSessionURL?.({ idToken: "jeton", state: "etat" });
    // Okta publie une déconnexion (le faux la donne dans sa découverte) : elle n'est pas suivie.
    expect(await endSession("okta")).toBeNull();
    expect(String(await endSession("proconnect"))).toStartWith(
      proconnect.endSessionEndpoint,
    );
  });

  test("par Okta, la connexion n'inscrit que l'adresse au registre, et la déconnexion ne mène nulle part", async () => {
    // Le UserInfo d'Okta porte ici un siret et un idp_id : seuls ceux de ProConnect sont inscrits.
    const lea = agent("lea", "11000000000010", "fi-lea");
    const answered = okta.userinfoAnswers();
    const { jar, userId } = await signIn(lea, "okta");
    // Le profil est venu du UserInfo en JSON, pas de l'id_token (qui ne porte pas l'adresse).
    expect(okta.userinfoAnswers()).toBe(answered + 1);
    const [account] = await database
      .select({ providerId: accounts.providerId })
      .from(accounts)
      .where(eq(accounts.userId, userId));
    expect(account?.providerId).toBe("okta");
    expect(
      (await signedInRows(userId)).map((row) => row.payload),
    ).toStrictEqual([{ email: lea.email }]);

    const answer = await signOut(jar);
    expect(answer).toStrictEqual({ success: true });
    const left = await database
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.userId, userId));
    expect(left).toEqual([]);
  });

  test("/get-access-token et /refresh-token sont fermés au navigateur : la personne connectée n'y reprend pas ses jetons (#324)", async () => {
    const { jar, userId, idToken } = await signIn(
      agent("nadia", "11000000000017", "fi-nadia"),
    );
    const [account] = await database
      .select({ id: accounts.id })
      .from(accounts)
      .where(
        and(eq(accounts.userId, userId), eq(accounts.providerId, "proconnect")),
      );
    const ask = (path: string) =>
      auth.handler(
        new Request(`${BASE}/api/auth${path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: APP,
            cookie: jar.header(),
          },
          body: JSON.stringify({ accountId: account?.id }),
        }),
      );
    for (const route of ["get-access-token", "refresh-token"]) {
      const response = await ask(`/${route}`);
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain(idToken);
      // Les autres écritures de la même adresse ne passent pas non plus.
      const encoded = route.replace("-", "%2D");
      for (const variant of [
        `/${route}/`,
        `//${route}`,
        `/${route}//`,
        `/${encoded}`,
        `/${route.toUpperCase()}`,
        `/./${route}`,
      ]) {
        const answer = await ask(variant);
        const body = await answer.text();
        expect({ variant, status: answer.status }).toEqual({
          variant,
          status: 404,
        });
        expect(body).not.toContain(idToken);
      }
    }
    // Le serveur, lui, les garde (`auth.api.*`), et y lit l'id_token en clair.
    const tokens = await auth.api.getAccessToken({
      body: { accountId: account?.id ?? "", userId },
    });
    expect(tokens.idToken).toBe(idToken);
  });

  test("/account-info est fermée au navigateur : la personne connectée n'y fait pas appeler son fournisseur (#345)", async () => {
    /*
     * La route rafraîchit le jeton d'accès et appelle le UserInfo du fournisseur, à la demande de la
     * personne connectée. Par Okta, dont le UserInfo est en JSON : le faux compte ses réponses.
     */
    const { jar, userId } = await signIn(
      agent("yanis", "11000000000020", "fi-yanis"),
      "okta",
    );
    const [account] = await database
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "okta")));
    const answered = okta.userinfoAnswers();
    /*
     * Les deux écritures de l'adresse qui répondent 200 sans la fermeture (mesuré, revue de la PR
     * 351) : `/./account-info` est ramenée à `/account-info` par `URL`. Les autres (barre finale,
     * double barre, `%2D`, majuscules) répondent 404 de toute façon : le routeur de Better Auth ne
     * les reconnaît pas, elles ne prouveraient rien.
     */
    for (const path of ["/account-info", "/./account-info"]) {
      const answer = await auth.handler(
        new Request(
          `${BASE}/api/auth${path}?accountId=${encodeURIComponent(account?.id ?? "")}`,
          { headers: { origin: APP, cookie: jar.header() } },
        ),
      );
      expect({ path, status: answer.status }).toEqual({ path, status: 404 });
    }
    expect(okta.userinfoAnswers()).toBe(answered);
  });

  test("la déconnexion demande au navigateur d'oublier le cache et le stockage de l'application, pas les cookies du domaine (#324)", async () => {
    expect(SIGN_OUT_CLEAR_SITE_DATA).toBe('"cache", "storage"');
    for (const provider of ["proconnect", "okta"] as const) {
      const { jar, headers } = await signIn(
        agent(`sacha-${provider}`, "11000000000018", "fi-sacha"),
        provider,
      );
      /*
       * Sur la seule déconnexion. Ailleurs, l'en-tête viderait le navigateur à chaque réponse :
       * `/get-session` répond à chaque chargement de l'application.
       */
      expect(headers.started.get("clear-site-data")).toBeNull();
      expect(headers.back.get("clear-site-data")).toBeNull();
      const session = await auth.handler(
        new Request(`${BASE}/api/auth/get-session`, {
          headers: { origin: APP, cookie: jar.header() },
        }),
      );
      expect(session.status).toBe(200);
      expect(
        ((await session.json()) as { user?: { email?: string } } | null)?.user
          ?.email,
      ).toBe(`sacha-${provider}-${tag}@interieur.test`);
      expect(session.headers.get("clear-site-data")).toBeNull();

      const response = await signOutResponse(jar);
      expect(response.status).toBe(200);
      expect(response.headers.get("clear-site-data")).toBe(
        '"cache", "storage"',
      );
    }
    // Une déconnexion sans session (cookie déjà parti) est acceptée, et le porte aussi.
    const alreadyOut = await signOutResponse(new Jar());
    expect(alreadyOut.status).toBe(200);
    expect(alreadyOut.headers.get("clear-site-data")).toBe(
      '"cache", "storage"',
    );
  });

  test("une déconnexion refusée (les Recorders n'ont pas pu être arrêtés) ne fait rien oublier au navigateur (#324)", async () => {
    const refusing = createAuth(config, database, undefined, auditStore, {
      signOutRecorders: async () => {
        throw new Error("Recorders injoignables");
      },
    });
    await refusing.$context;
    const { jar, userId } = await signIn(
      agent("tom", "11000000000019", "fi-tom"),
      "proconnect",
      refusing,
    );
    const response = await signOutResponse(jar, {}, refusing);
    expect(response.status).toBe(503);
    expect(response.headers.get("clear-site-data")).toBeNull();
    // La personne reste connectée : sa session est toujours là.
    const left = await database
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.userId, userId));
    expect(left.length).toBe(1);
  });
});

describe("la déconnexion suit le fournisseur de la session (#324, point 1)", () => {
  /** Le fournisseur écrit sur chaque session de la personne. */
  const sessionProviders = async (userId: string) =>
    (
      await database
        .select({ provider: sessions.signInProvider })
        .from(sessions)
        .where(eq(sessions.userId, userId))
    ).map((row) => row.provider);

  /** Les comptes de la personne, par fournisseur. */
  const accountProviders = async (userId: string) =>
    (
      await database
        .select({ providerId: accounts.providerId })
        .from(accounts)
        .where(eq(accounts.userId, userId))
    )
      .map((row) => row.providerId)
      .sort();

  /** Une personne liée à ProConnect puis, par la même adresse, à Okta. */
  async function linkedToBoth(name: string, siret: string) {
    const who = agent(name, siret, `fi-${name}`);
    const byProConnect = await signIn(who);
    await signOut(byProConnect.jar);
    const byOkta = await signIn(who, "okta");
    expect(byOkta.userId).toBe(byProConnect.userId);
    expect(await accountProviders(byOkta.userId)).toEqual([
      "okta",
      "proconnect",
    ]);
    return { who, userId: byOkta.userId, okta: byOkta };
  }

  test("chaque session retient le fournisseur qui l'a ouverte", async () => {
    const {
      who,
      userId,
      okta: byOkta,
    } = await linkedToBoth("ulysse", "11000000000021");
    expect(await sessionProviders(userId)).toEqual(["okta"]);
    await signOut(byOkta.jar);
    await signIn(who);
    expect(await sessionProviders(userId)).toEqual(["proconnect"]);
  });

  test("liée à ProConnect et à Okta, connectée par Okta, la personne ne part pas chez ProConnect", async () => {
    const {
      who,
      userId,
      okta: byOkta,
    } = await linkedToBoth("victor", "11000000000022");
    // Ce que l'application envoie (`disableRedirect`) : une déconnexion sans fournisseur.
    const response = await signOutResponse(byOkta.jar);
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("clear-site-data")).toBe('"cache", "storage"');
    expect(await response.json()).toStrictEqual({ success: true });
    expect(await sessionProviders(userId)).toEqual([]);

    // Sans `disableRedirect`, Better Auth aurait posé `Location` vers ProConnect : il est retiré.
    const again = await signIn(who, "okta");
    const redirected = await auth.handler(
      new Request(`${BASE}/api/auth/sign-out`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: APP,
          cookie: again.jar.header(),
        },
        body: JSON.stringify({}),
      }),
    );
    expect(redirected.status).toBe(200);
    expect(redirected.headers.get("location")).toBeNull();
    expect(await redirected.json()).toStrictEqual({ success: true });
    expect(await sessionProviders(userId)).toEqual([]);
  });

  test("la même personne, connectée par ProConnect, part chez ProConnect avec son id_token", async () => {
    const { who } = await linkedToBoth("wanda", "11000000000023");
    const byProConnect = await signIn(who);
    const answer = await signOut(byProConnect.jar);
    const logout = new URL(answer.url ?? "");
    expect(`${logout.origin}${logout.pathname}`).toBe(
      proconnect.endSessionEndpoint,
    );
    expect(logout.searchParams.get("id_token_hint")).toBe(byProConnect.idToken);

    // Sans `disableRedirect`, le départ passe par `Location`, comme avant.
    const again = await signIn(who);
    const redirected = await auth.handler(
      new Request(`${BASE}/api/auth/sign-out`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: APP,
          cookie: again.jar.header(),
        },
        body: JSON.stringify({}),
      }),
    );
    expect(redirected.headers.get("location") ?? "").toStartWith(
      proconnect.endSessionEndpoint,
    );
  });

  test("deux sessions ouvertes, une par fournisseur : chacune se déconnecte selon le sien", async () => {
    const {
      who,
      userId,
      okta: byOkta,
    } = await linkedToBoth("xavier", "11000000000024");
    const byProConnect = await signIn(who);
    expect((await sessionProviders(userId)).sort()).toEqual([
      "okta",
      "proconnect",
    ]);
    // La session Okta d'abord : le compte ProConnect vient d'être mis à jour, Better Auth le
    // prendrait en premier.
    expect(await signOut(byOkta.jar)).toStrictEqual({ success: true });
    expect(await sessionProviders(userId)).toEqual(["proconnect"]);
    const answer = await signOut(byProConnect.jar);
    expect(answer.url ?? "").toStartWith(proconnect.endSessionEndpoint);
    expect(await sessionProviders(userId)).toEqual([]);
  });

  test("une session à la colonne vide, ouverte avant la migration, se déconnecte comme avant : chez ProConnect", async () => {
    /*
     * Le choix le plus sûr quand on ne sait pas : partir à tort coûte un détour par ProConnect ; ne
     * pas partir à tort laisse, sur un poste partagé, une session ProConnect ouverte à la personne
     * suivante (sign-in-provider.ts, `followProviderLogout`).
     */
    const { userId, okta: byOkta } = await linkedToBoth(
      "yvonne",
      "11000000000025",
    );
    await database
      .update(sessions)
      .set({ signInProvider: null })
      .where(eq(sessions.userId, userId));
    expect(await sessionProviders(userId)).toEqual([null]);
    const answer = await signOut(byOkta.jar);
    expect(answer.url ?? "").toStartWith(proconnect.endSessionEndpoint);
  });

  test("une adresse de déconnexion publiée hors de l'hôte de ProConnect n'est pas suivie, et le journal le dit sans l'id_token", async () => {
    /*
     * Un ProConnect dont la découverte mettrait `end_session_endpoint` sur un autre hôte que
     * `PROCONNECT_DOMAIN` (vérifié identique sur Internet, pas sur le RIE) : la session ProConnect
     * n'y part pas, et l'exploitant le voit au journal. Better Auth lit la découverte à sa création.
     */
    const elsewhere = `https://deconnexion-${tag}.test`;
    proconnect.publishEndSessionEndpoint(`${elsewhere}/session/end`);
    let other: ReturnType<typeof createAuth>;
    try {
      other = createAuth(config, database, undefined, auditStore);
      await other.$context;
    } finally {
      proconnect.publishEndSessionEndpoint();
    }
    const { jar, userId, idToken } = await signIn(
      agent("adele", "11000000000027", "fi-adele"),
      "proconnect",
      other,
    );
    expect(await sessionProviders(userId)).toEqual(["proconnect"]);
    const before = printed.length;
    const response = await signOutResponse(jar, {}, other);
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(await response.json()).toStrictEqual({ success: true });
    const lines = printed.slice(before);
    expect(
      lines.filter(
        (line) =>
          line.includes("provider-logout-outside-proconnect") &&
          line.includes(elsewhere) &&
          line.includes(`https://${DOMAIN}`),
      ),
    ).toHaveLength(1);
    expect(lines.filter((line) => line.includes(idToken))).toEqual([]);
    expect(await sessionProviders(userId)).toEqual([]);
  });

  test("une session ouverte par un autre fournisseur ne laisse rien au journal : ce n'est pas une anomalie", async () => {
    const { okta: byOkta } = await linkedToBoth("bruno", "11000000000028");
    const before = printed.length;
    expect(await signOut(byOkta.jar)).toStrictEqual({ success: true });
    expect(
      printed
        .slice(before)
        .filter((line) => line.includes("provider-logout-outside-proconnect")),
    ).toEqual([]);
  });

  test("/update-session ne change pas le fournisseur de la session", async () => {
    const { userId, okta: byOkta } = await linkedToBoth(
      "zoe",
      "11000000000026",
    );
    const response = await auth.handler(
      new Request(`${BASE}/api/auth/update-session`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: APP,
          cookie: byOkta.jar.header(),
        },
        body: JSON.stringify({ signInProvider: "proconnect" }),
      }),
    );
    expect(response.status).toBe(400);
    expect(await sessionProviders(userId)).toEqual(["okta"]);
    expect(await signOut(byOkta.jar)).toStrictEqual({ success: true });
  });
});

describe("les fournisseurs qui partent chez eux à la déconnexion (#324)", () => {
  /*
   * Better Auth 1.7.1 envoie le navigateur vers la déconnexion du fournisseur dès que celui-ci a une
   * `createEndSessionURL` qui rend une adresse : aujourd'hui, ProConnect seul. Une montée de version
   * qui en donnerait une à Google ou à Microsoft, ou un Okta sans `disableProviderLogout`, enverrait
   * les personnes chez eux à la déconnexion. Ce test fixe la liste.
   */
  test("Google, Microsoft (Entra), Okta et ProConnect configurés : seul ProConnect rend une adresse de déconnexion", async () => {
    const everyProvider = createAuth(
      loadConfig(
        testEnvironment({
          GOOGLE_OAUTH_CLIENT_ID: `google-${CLIENT_ID}`,
          GOOGLE_OAUTH_CLIENT_SECRET: `google-${CLIENT_SECRET}`,
          MICROSOFT_OAUTH_CLIENT_ID: `microsoft-${CLIENT_ID}`,
          MICROSOFT_OAUTH_CLIENT_SECRET: `microsoft-${CLIENT_SECRET}`,
          MICROSOFT_OAUTH_TENANT_ID: "00000000-0000-4000-8000-000000000324",
          PROCONNECT_CLIENT_ID: CLIENT_ID,
          PROCONNECT_CLIENT_SECRET: CLIENT_SECRET,
          PROCONNECT_DOMAIN: DOMAIN,
          OKTA_OAUTH_CLIENT_ID: `okta-${CLIENT_ID}`,
          OKTA_OAUTH_CLIENT_SECRET: `okta-${CLIENT_SECRET}`,
          OKTA_OAUTH_ISSUER: `https://${OKTA_DOMAIN}/api/v2`,
          BETTER_AUTH_URL: BASE,
          TRUSTED_ORIGINS: APP,
          INITIAL_ADMIN_EMAILS: `admin-${tag}@interieur.test`,
        }),
      ),
      database,
      undefined,
      auditStore,
    );
    type Provider = {
      id: string;
      createEndSessionURL?: (data: {
        idToken?: string;
        postLogoutRedirectURI?: string;
        state?: string;
      }) => Promise<URL | null> | URL | null;
    };
    const providers = (
      (await everyProvider.$context) as unknown as {
        socialProviders: Provider[];
      }
    ).socialProviders;
    expect(providers.map((provider) => provider.id).sort()).toEqual([
      "google",
      "microsoft",
      "okta",
      "proconnect",
    ]);
    const leaving: string[] = [];
    for (const provider of providers) {
      const url = await provider.createEndSessionURL?.({
        idToken: "jeton",
        postLogoutRedirectURI: `${APP}/sign`,
        state: "etat",
      });
      if (url) leaving.push(provider.id);
    }
    expect(leaving).toEqual(["proconnect"]);
  });
});
