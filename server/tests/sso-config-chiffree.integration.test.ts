// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { SIGN_IN_REFUSAL_CODES } from "@openbot/shared/sign-in-refusals";
import {
  SSO_PROVIDERS_LIMIT,
  SSO_PROVIDERS_LIMIT_MESSAGE,
} from "@openbot/shared/sso-providers-limit";
import { eq, like, sql } from "drizzle-orm";
import type { AuditEventInput } from "../src/audit";
import { createAuth } from "../src/auth";
import {
  ACCOUNT_ISSUER_CONFLICT,
  ACCOUNT_ISSUER_CONFLICT_MESSAGE,
  forgetUserCreatedByThisRequest,
  noteCreatingUser,
} from "../src/auth/account-issuer";
import { ssoConfigPlace } from "../src/auth/encrypt-sso-config";
import { createIdentityProviderStore } from "../src/auth/identity-provider-store";
import { PROCONNECT_PROVIDER_ID } from "../src/auth/proconnect";
import { loadConfig } from "../src/config";
import {
  credentialPlace,
  decryptSecret,
  encryptSecret,
} from "../src/credentials";
import { createDatabase } from "../src/db/client";
import { accounts, sessions, ssoProviders, users } from "../src/db/schema";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { legacyEnvelope, legacyOpen } from "./support/enveloppe-v1";
import { testEnvironment } from "./support/environment";
import {
  type FakeAgent,
  type FakeProConnect,
  startFakeProConnect,
} from "./support/fake-proconnect";

/**
 * Escouade (#345) : la configuration d'un fournisseur SSO enregistré (`sso_providers.oidc_config`,
 * `saml_config`), secret client compris, reste chiffrée par `KEY_ENCRYPTION_KEY` quel que soit le
 * chemin qui l'écrit, et se relit en clair quel que soit le chemin qui la lit.
 *
 * Le chiffrement est posé sur l'adaptateur de Better Auth (`encrypt-sso-config.ts`). Or plusieurs
 * routes du plugin SSO lisent et écrivent la table dans une transaction (`runWithTransaction`), qui
 * passe à son rappel un adaptateur interne : `/sso/update-provider`, `/sso/delete-provider` et le
 * retour d'une connexion (`/sso/callback/<fournisseur>`, qui verrouille la ligne avant de lier le
 * compte). Ces routes sont jouées ici par `auth.handler`, comme le navigateur, avec et sans SCIM :
 * sans SCIM, la transaction de Better Auth rend l'adaptateur interne tel quel ; avec SCIM, elle en
 * construit un neuf sur la transaction Postgres. Après chaque écriture, la ligne est lue en brut.
 *
 * Le fournisseur d'entreprise est le faux OIDC de `fake-proconnect` (UserInfo en JSON). Son point de
 * jetons vérifie le secret client : une connexion qui aboutit prouve que le serveur a lu le bon.
 *
 * Escouade (#445) : ces connexions vérifient aussi ce que la session retient de son fournisseur
 * (`sessions.sign_in_provider`, #324) : `sso-oidc:<id>` ou `sso-saml:<id>`, jamais l'identifiant nu.
 * Un fournisseur SSO enregistré sous l'identifiant `proconnect` ne fait donc pas passer sa session
 * pour une session ProConnect à la déconnexion.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const tag = randomUUID().slice(0, 8);
const BASE = "http://127.0.0.1:7492";
const APP = "http://127.0.0.1:7493";
/** Le ProConnect qui connecte l'administrateur : les routes SSO demandent une session. */
const PROCONNECT_DOMAIN = `proconnect-sso-${tag}.test`;
const PROCONNECT_CLIENT_ID = `client-${tag}`;
const PROCONNECT_CLIENT_SECRET = `secret-${tag}`;

const MODES = [
  { name: "sans SCIM", key: "simple", scim: false },
  { name: "avec SCIM (vraie transaction Postgres)", key: "scim", scim: true },
] as const;
type Mode = (typeof MODES)[number];

/** Les fournisseurs d'entreprise de chaque mode : un enregistré par la route, deux posés en base. */
const SCENARIOS = [
  "enregistre",
  "en-clair",
  "abime",
  "cle-changee",
  // Escouade (#357) : une configuration chiffrée avant que l'enveloppe soit liée à sa place, et une
  // ligne où l'on a recopié l'enveloppe d'ailleurs.
  "v1",
  "deplacee",
  // Escouade (#363) : une configuration de version 1 mise à jour par /sso/update-provider.
  "v1-maj",
  // Escouade (#445) : un fournisseur SSO enregistré sous l'identifiant `proconnect`.
  "homonyme-proconnect",
  // Escouade (#459) : un fournisseur retiré puis réenregistré sous le même identifiant, avec un
  // autre émetteur.
  "reenregistre-avant",
  "reenregistre-apres",
] as const;
type Scenario = (typeof SCENARIOS)[number];
const idpDomain = (mode: Mode, scenario: Scenario) =>
  `idp-${scenario}-${mode.key}-${tag}.test`;

const config = loadConfig(
  testEnvironment({
    GOOGLE_OAUTH_CLIENT_ID: undefined,
    GOOGLE_OAUTH_CLIENT_SECRET: undefined,
    PROCONNECT_CLIENT_ID,
    PROCONNECT_CLIENT_SECRET,
    PROCONNECT_DOMAIN,
    BETTER_AUTH_URL: BASE,
    // Le plugin SSO n'accepte les adresses d'un fournisseur (découverte, jetons) que d'une origine admise.
    TRUSTED_ORIGINS: [
      APP,
      ...MODES.flatMap((mode) =>
        SCENARIOS.map((scenario) => `https://${idpDomain(mode, scenario)}`),
      ),
    ].join(","),
    INITIAL_ADMIN_EMAILS: `admin-${tag}@interieur.test`,
  }),
);
const KEY = config.keyEncryptionKey;

const realFetch = globalThis.fetch;
const fakes: FakeProConnect[] = [];
let proconnect: FakeProConnect;
/** Une instance par mode ; la session de l'administrateur vaut pour les deux (même base, même secret). */
const auths = new Map<Mode["key"], ReturnType<typeof createAuth>>();
/** Escouade (#459) : ce que chaque instance inscrit au registre. */
const trails = new Map<Mode["key"], AuditEventInput[]>();
/** Escouade (#469) : les adresses dont un administrateur a retiré l'accès. Vide sauf dans ses tests. */
const revoked = new Set<string>();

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

const admin: FakeAgent = {
  sub: `sub-admin-${tag}`,
  email: `admin-${tag}@interieur.test`,
  given_name: "Admin",
  usual_name: "Martin",
  siret: "11000000000001",
  idp_id: "fi-interieur",
};
let adminJar = new Jar();

const person = (name: string, domain: string): FakeAgent => ({
  sub: `sub-${name}-${tag}`,
  email: `${name}-${tag}@${domain}`,
  given_name: name,
  usual_name: "Durand",
  siret: "11000000000002",
  idp_id: "fi-entreprise",
});

/** La personne revient d'un fournisseur OIDC : le test joue le navigateur et la mire. */
async function browse(
  via: ReturnType<typeof createAuth>,
  start: { path: string; body: Record<string, unknown> },
  fake: FakeProConnect,
  who: FakeAgent,
  callback: string,
) {
  const jar = new Jar();
  const started = await via.handler(
    new Request(`${BASE}/api/auth${start.path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: APP },
      body: JSON.stringify({ ...start.body, callbackURL: `${APP}/` }),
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
  const code = fake.authorize(
    who,
    authorization.searchParams.get("nonce") ?? "",
  );
  const back = await via.handler(
    new Request(
      `${BASE}/api/auth${callback}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
      { headers: { cookie: jar.header() } },
    ),
  );
  jar.take(back);
  return { back, jar };
}

/** Connexion par un fournisseur SSO enregistré, jusqu'à la session ouverte ici. */
async function signInSso(
  via: ReturnType<typeof createAuth>,
  providerId: string,
  fake: FakeProConnect,
  who: FakeAgent,
) {
  const { back, jar } = await browse(
    via,
    { path: "/sign-in/sso", body: { providerId } },
    fake,
    who,
    `/sso/callback/${providerId}`,
  );
  // Un refus du plugin revient aussi en 302, vers une adresse d'erreur : la cible compte.
  expect({
    status: back.status,
    location: back.headers.get("location"),
  }).toEqual({ status: 302, location: `${APP}/` });
  const session = await via.handler(
    new Request(`${BASE}/api/auth/get-session`, {
      headers: { cookie: jar.header() },
    }),
  );
  expect(session.status).toBe(200);
  const body = (await session.json()) as { user?: { email?: string } } | null;
  expect(body?.user?.email).toBe(who.email);
  return jar;
}

/** Une route du plugin SSO, appelée par l'administrateur connecté. */
function asAdmin(
  via: ReturnType<typeof createAuth>,
  path: string,
  body: Record<string, unknown>,
) {
  return via.handler(
    new Request(`${BASE}/api/auth${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: APP,
        cookie: adminJar.header(),
      },
      body: JSON.stringify(body),
    }),
  );
}

/** Escouade (#445) : le fournisseur écrit sur chaque session de la personne (#324). */
async function sessionProviders(email: string) {
  const rows = await database
    .select({ provider: sessions.signInProvider })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(users.email, email));
  return rows.map((row) => row.provider);
}

/** La ligne telle que la base la garde, sans passer par Better Auth. */
async function rawRow(providerId: string) {
  const [row] = await database
    .select({
      domain: ssoProviders.domain,
      oidcConfig: ssoProviders.oidcConfig,
      samlConfig: ssoProviders.samlConfig,
    })
    .from(ssoProviders)
    .where(eq(ssoProviders.providerId, providerId));
  return row;
}

/**
 * Une enveloppe de `encryptSecret`, et rien d'autre : ni configuration en clair à côté, ni texte.
 * Escouade (#357) : liée à sa place, donc de version 2.
 */
function sealed(value: string | null | undefined): boolean {
  if (!value) return false;
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    return (
      Object.keys(parsed).sort().join(",") === "ciphertext,iv,version" &&
      parsed.version === 2
    );
  } catch {
    return false;
  }
}

/** Escouade (#357) : la configuration lue à sa place, la colonne du fournisseur nommé. */
async function opened(
  value: string | null | undefined,
  providerId: string,
  field: "oidcConfig" | "samlConfig" = "oidcConfig",
) {
  return JSON.parse(
    await decryptSecret(KEY, value ?? "", ssoConfigPlace(field, providerId)),
  ) as Record<string, unknown>;
}

/**
 * Escouade (#357, point 6) : un faux fournisseur SAML qui signe ses assertions.
 *
 * Sa clé et son certificat sont tirés à l'exécution par `openssl`, comme dans
 * `responsibility-triggers.test.ts` : aucune clé privée n'est rangée dans le dépôt. samlify est celui
 * que charge le plugin SSO (`@better-auth/sso`) ; il n'est pas une dépendance du serveur, et seul ce
 * test s'en sert, pour écrire la réponse que l'ACS lit.
 */
type SamlifyEntity = object;
type Samlify = {
  IdentityProvider(options: Record<string, unknown>): SamlifyEntity & {
    createLoginResponse(
      sp: SamlifyEntity,
      requestInfo: { extract: { request: { id: string } } },
      binding: "post",
      user: { email: string },
    ): Promise<{ id: string; context: string }>;
  };
  ServiceProvider(options: Record<string, unknown>): SamlifyEntity;
};
const samlify = createRequire(import.meta.resolve("@better-auth/sso"))(
  "samlify",
) as Samlify;
const SAML_POST = "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST";
const SAML_REDIRECT = "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect";
const samlKeys = mkdtempSync(join(tmpdir(), "escouade-saml-357-"));
function samlKeyPair(name: string) {
  spawnSync("openssl", [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-keyout",
    join(samlKeys, `${name}.key.pem`),
    "-out",
    join(samlKeys, `${name}.cert.pem`),
    "-subj",
    `/CN=${name}`,
  ]);
  return {
    key: readFileSync(join(samlKeys, `${name}.key.pem`), "utf8"),
    cert: readFileSync(join(samlKeys, `${name}.cert.pem`), "utf8"),
  };
}
/** Le fournisseur enregistré ici, et un autre dont la clé n'y est pas connue. */
const SAML_IDP = samlKeyPair("faux-fournisseur-saml");
const SAML_STRANGER = samlKeyPair("autre-fournisseur-saml");

/** La configuration OIDC que `/sso/register` écrit pour ce faux, découverte faite. */
function oidcConfigFor(fake: FakeProConnect, clientId: string, secret: string) {
  return {
    issuer: fake.issuer,
    clientId,
    clientSecret: secret,
    authorizationEndpoint: `${fake.issuer}/authorize`,
    tokenEndpoint: `${fake.issuer}/token`,
    tokenEndpointAuthentication: "client_secret_post",
    jwksEndpoint: `${fake.issuer}/jwks`,
    discoveryEndpoint: `${fake.issuer}/.well-known/openid-configuration`,
    userInfoEndpoint: `${fake.issuer}/userinfo`,
    overrideUserInfo: false,
  };
}

/*
 * Escouade (#363) : ce fichier tourne à la version d'écriture du serveur (ENVELOPE_WRITE_VERSION, la
 * version 2), sans réglage : `sealed()` l'exige de chaque configuration écrite. Les entrées de
 * version 1 y sont voulues, et posées en base par l'ancien code (`legacyEnvelope`) : ce que garde une
 * installation passée par v0.2.11, ou une sauvegarde (scénarios `v1`, `v1-maj`, `abime`, et les
 * enveloppes recopiées).
 */
beforeAll(async () => {
  proconnect = await startFakeProConnect({
    domain: PROCONNECT_DOMAIN,
    clientId: PROCONNECT_CLIENT_ID,
    clientSecret: PROCONNECT_CLIENT_SECRET,
  });
  // Tous les faux à leur adresse, répondus ici ; rien d'autre ne sort.
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request =
      input instanceof Request ? input : new Request(String(input), init);
    for (const fake of [proconnect, ...fakes]) {
      const answer = await fake.fetch(request);
      if (answer) return answer;
    }
    throw new Error(`sortie inattendue vers ${new URL(request.url).host}`);
  }) as typeof fetch;
  for (const mode of MODES) {
    if (mode.scim) process.env.SCIM_BEARER_TOKEN = `scim-${tag}`;
    try {
      const trail: AuditEventInput[] = [];
      trails.set(mode.key, trail);
      const auth = createAuth(
        config,
        database,
        async (email) => revoked.has(email),
        { insert: async (event) => void trail.push(event) },
      );
      await auth.$context;
      auths.set(mode.key, auth);
    } finally {
      delete process.env.SCIM_BEARER_TOKEN;
    }
  }
  const signedIn = await browse(
    auths.get("simple") as ReturnType<typeof createAuth>,
    { path: "/sign-in/social", body: { provider: "proconnect" } },
    proconnect,
    admin,
    "/callback/proconnect",
  );
  expect(signedIn.back.status).toBe(302);
  adminJar = signedIn.jar;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  rmSync(samlKeys, { recursive: true, force: true });
  await database
    .delete(ssoProviders)
    .where(like(ssoProviders.providerId, `%-${tag}`));
  await database.delete(users).where(like(users.email, `%-${tag}@%`));
  await database.$client.end({ timeout: 5 });
});

/**
 * Escouade (#510) : le délai du test de course, et celui de l'attente qu'il contient.
 *
 * L'attente doit finir bien avant le test, comme dans `attachment-routes.test.ts` : avec 10 s
 * d'attente sous les 5 s que `bun test` donne par défaut à un test, le test était arrêté avant que
 * `waitUntilBlocked` puisse dire quelle session n'avait jamais attendu.
 */
const RACE_TEST_TIMEOUT_MS = 20_000;
const BLOCKED_DEADLINE_MS = RACE_TEST_TIMEOUT_MS / 3;

/**
 * Escouade (#469) : attend que la session nommée attende le verrou d'une autre transaction, comme
 * `attachment-routes.test.ts` : `pg_blocking_pids` le dit, plutôt qu'une pause qui parierait sur la
 * vitesse de la machine. Rend faux si l'appel a fini sans jamais attendre.
 */
async function waitUntilBlocked(
  applicationName: string,
  settled: () => boolean,
): Promise<boolean> {
  const deadline = Date.now() + BLOCKED_DEADLINE_MS;
  while (Date.now() < deadline) {
    const blocked = await database.execute(sql`
      select pid from pg_stat_activity
      where application_name = ${applicationName}
        and cardinality(pg_blocking_pids(pid)) > 0
      limit 1
    `);
    if (blocked.length > 0) return true;
    if (settled()) return false;
    await Bun.sleep(10);
  }
  throw new Error(`la session ${applicationName} n'a jamais attendu de verrou`);
}

for (const mode of MODES) {
  describe(`configuration d'un fournisseur SSO, ${mode.name} (#345)`, () => {
    const via = () => auths.get(mode.key) as ReturnType<typeof createAuth>;
    const providerId = `entreprise-${mode.key}-${tag}`;
    const domain = idpDomain(mode, "enregistre");
    const clientId = `client-${mode.key}-${tag}`;
    const firstSecret = `premier-secret-${mode.key}-${tag}`;
    const secondSecret = `second-secret-${mode.key}-${tag}`;
    /** Le faux relit `clientSecret` à chaque appel : changer ce champ, c'est changer le secret chez lui. */
    const idpInput = {
      domain,
      clientId,
      clientSecret: firstSecret,
      userinfo: "json" as const,
    };
    let idp: FakeProConnect;

    beforeAll(async () => {
      idp = await startFakeProConnect(idpInput);
      fakes.push(idp);
    });

    test("/sso/register : la configuration OIDC est chiffrée en base, secret client compris", async () => {
      const response = await asAdmin(via(), "/sso/register", {
        providerId,
        issuer: idp.issuer,
        domain,
        oidcConfig: {
          clientId,
          clientSecret: firstSecret,
          discoveryEndpoint: `${idp.issuer}/.well-known/openid-configuration`,
        },
      });
      // La réponse rend la configuration à l'administrateur qui vient de la saisir : c'est la colonne
      // qui doit être chiffrée (voir `encrypt-sso-config.ts`).
      expect(response.status).toBe(200);
      const row = await rawRow(providerId);
      expect(row?.oidcConfig).not.toContain(firstSecret);
      expect(sealed(row?.oidcConfig)).toBe(true);
      expect((await opened(row?.oidcConfig, providerId)).clientSecret).toBe(
        firstSecret,
      );
    });

    test("la connexion par ce fournisseur aboutit : le retour lit la configuration dans sa transaction", async () => {
      await signInSso(via(), providerId, idp, person("lea", domain));
    });

    test("Escouade (#445) : la session ouverte par ce fournisseur retient `sso-oidc:<id>`", async () => {
      const mila = person("mila", domain);
      await signInSso(via(), providerId, idp, mila);
      expect(await sessionProviders(mila.email)).toEqual([
        `sso-oidc:${providerId}`,
      ]);
    });

    test("/sso/update-provider : le nouveau secret client est chiffré, et c'est lui qui sert ensuite", async () => {
      const response = await asAdmin(via(), "/sso/update-provider", {
        providerId,
        oidcConfig: { clientSecret: secondSecret },
      });
      // La ligne brute d'abord, telle que la base la garde après la mise à jour : c'est elle que
      // l'ancien chemin écrivait en clair, même quand la réponse était une erreur.
      const row = await rawRow(providerId);
      expect(row?.oidcConfig).not.toContain(secondSecret);
      expect(row?.oidcConfig).not.toContain(firstSecret);
      expect(sealed(row?.oidcConfig)).toBe(true);
      expect(response.status).toBe(200);
      const config = await opened(row?.oidcConfig, providerId);
      expect(config.clientSecret).toBe(secondSecret);
      // Le reste de la configuration est gardé : la mise à jour ne change que ce qu'elle nomme.
      expect(config.clientId).toBe(clientId);
      expect(config.tokenEndpoint).toBe(`${idp.issuer}/token`);

      // Le fournisseur ne connaît plus que le nouveau secret : la connexion suivante s'en sert.
      idpInput.clientSecret = secondSecret;
      await signInSso(via(), providerId, idp, person("noe", domain));
    });

    test("/sso/update-provider du seul domaine laisse la configuration chiffrée telle quelle", async () => {
      const before = await rawRow(providerId);
      const moved = `ailleurs-${mode.key}-${tag}.test`;
      const response = await asAdmin(via(), "/sso/update-provider", {
        providerId,
        domain: moved,
      });
      expect(response.status).toBe(200);
      const row = await rawRow(providerId);
      expect(row?.domain).toBe(moved);
      expect(row?.oidcConfig).toBe(before?.oidcConfig ?? "");
    });

    test("la déconnexion d'une personne venue par un fournisseur SSO ne l'envoie pas chez lui (#345, point 4)", async () => {
      /*
       * Le faux publie un `end_session_endpoint`, et ProConnect, configuré sur la même instance, a
       * une déconnexion : ni l'un ni l'autre ne doit être suivi. Better Auth 1.7.1 ne cherche une
       * adresse de déconnexion que parmi `socialProviders`, où les fournisseurs SSO ne sont pas.
       */
      const jar = await signInSso(
        via(),
        providerId,
        idp,
        person("ines", domain),
      );
      const response = await via().handler(
        new Request(`${BASE}/api/auth/sign-out`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: APP,
            cookie: jar.header(),
          },
          body: JSON.stringify({ disableRedirect: true }),
        }),
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        success: boolean;
        url?: string;
      };
      expect(body).toEqual({ success: true });
      const context = (await via().$context) as unknown as {
        socialProviders: { id: string }[];
      };
      expect(context.socialProviders.map((p) => p.id)).not.toContain(
        providerId,
      );
    });

    test("Escouade (#445) : un fournisseur SSO enregistré sous l'identifiant `proconnect` ne passe pas pour ProConnect, et sa session ne part pas chez ProConnect", async () => {
      const homonymDomain = idpDomain(mode, "homonyme-proconnect");
      const clientId = `client-homonyme-${mode.key}-${tag}`;
      const secret = `secret-homonyme-${mode.key}-${tag}`;
      const fake = await startFakeProConnect({
        domain: homonymDomain,
        clientId,
        clientSecret: secret,
        userinfo: "json",
      });
      fakes.push(fake);
      /*
       * Better Auth 1.7.1 refuse ce nom à `/sso/register` tant que ProConnect est configuré : il est
       * réservé aux fournisseurs OAuth. La ligne peut venir d'avant la configuration de ProConnect,
       * d'une sauvegarde ou d'une écriture directe ; elle est posée ici en base, chiffrée comme la
       * route l'écrirait, puis retirée par son `id`.
       */
      const refused = await asAdmin(via(), "/sso/register", {
        providerId: PROCONNECT_PROVIDER_ID,
        issuer: fake.issuer,
        domain: homonymDomain,
        oidcConfig: {
          clientId,
          clientSecret: secret,
          discoveryEndpoint: `${fake.issuer}/.well-known/openid-configuration`,
        },
      });
      expect(refused.status).toBe(422);
      const rowId = randomUUID();
      await database.insert(ssoProviders).values({
        id: rowId,
        providerId: PROCONNECT_PROVIDER_ID,
        issuer: fake.issuer,
        domain: homonymDomain,
        oidcConfig: await encryptSecret(
          KEY,
          JSON.stringify(oidcConfigFor(fake, clientId, secret)),
          ssoConfigPlace("oidcConfig", PROCONNECT_PROVIDER_ID),
        ),
      });
      try {
        // Une personne par mode : son compte `proconnect` est unique par `sub`.
        const pia = person(`pia-${mode.key}`, homonymDomain);
        const jar = await signInSso(via(), PROCONNECT_PROVIDER_ID, fake, pia);
        /*
         * Le piège : le compte que ce fournisseur ouvre porte l'identifiant `proconnect`, celui de
         * ProConnect. Better Auth cherche l'adresse de déconnexion par cet identifiant : il la
         * demande à ProConnect, avec l'id_token de ce fournisseur-ci.
         */
        const [row] = await database
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, pia.email));
        const linked = await database
          .select({ providerId: accounts.providerId })
          .from(accounts)
          .where(eq(accounts.userId, row?.id ?? ""));
        expect(linked).toEqual([{ providerId: PROCONNECT_PROVIDER_ID }]);
        // La session dit d'où elle vient : `sso-oidc:proconnect`, pas `proconnect`.
        expect(await sessionProviders(pia.email)).toEqual([
          `sso-oidc:${PROCONNECT_PROVIDER_ID}`,
        ]);

        const signOut = (cookie: string, body: Record<string, unknown>) =>
          via().handler(
            new Request(`${BASE}/api/auth/sign-out`, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                origin: APP,
                cookie,
              },
              body: JSON.stringify(body),
            }),
          );
        // Ce qu'envoie l'application (`disableRedirect`) : une déconnexion sans fournisseur.
        const response = await signOut(jar.header(), { disableRedirect: true });
        expect(response.status).toBe(200);
        expect(response.headers.get("location")).toBeNull();
        expect(await response.json()).toStrictEqual({ success: true });
        expect(await sessionProviders(pia.email)).toEqual([]);

        // Sans `disableRedirect` non plus : pas de `Location` vers ProConnect.
        const again = await signInSso(via(), PROCONNECT_PROVIDER_ID, fake, pia);
        const redirected = await signOut(again.header(), {});
        expect(redirected.status).toBe(200);
        expect(redirected.headers.get("location")).toBeNull();
        expect(await redirected.json()).toStrictEqual({ success: true });

        /*
         * Témoin : la même session, si sa colonne disait `proconnect` (l'identifiant sans le
         * préfixe), partirait chez ProConnect avec l'id_token de ce fournisseur-ci. Seul le préfixe
         * la retient.
         */
        const witness = await signInSso(
          via(),
          PROCONNECT_PROVIDER_ID,
          fake,
          pia,
        );
        await database
          .update(sessions)
          .set({ signInProvider: PROCONNECT_PROVIDER_ID })
          .where(eq(sessions.userId, row?.id ?? ""));
        const followed = await signOut(witness.header(), {
          disableRedirect: true,
        });
        const { url } = (await followed.json()) as { url?: string };
        const logout = new URL(url ?? "");
        expect(`${logout.origin}${logout.pathname}`).toBe(
          proconnect.endSessionEndpoint,
        );
        expect(logout.searchParams.get("id_token_hint")).toBe(
          fake.idTokens.at(-1) ?? "",
        );
      } finally {
        await database.delete(ssoProviders).where(eq(ssoProviders.id, rowId));
      }
    });

    test("Escouade (#459) : retiré par l'écran d'administration puis réenregistré sous le même identifiant avec un autre émetteur, le fournisseur rend une identité qu'un ancien compte porte : la connexion est refusée par un code, sans 500, et ne laisse personne sans compte", async () => {
      const id = `reenregistre-${mode.key}-${tag}`;
      const mailDomain = `reenregistre-${mode.key}-${tag}.test`;
      const before = await startFakeProConnect({
        domain: idpDomain(mode, "reenregistre-avant"),
        clientId: `client-avant-${id}`,
        clientSecret: `secret-avant-${id}`,
        userinfo: "json",
      });
      const after = await startFakeProConnect({
        domain: idpDomain(mode, "reenregistre-apres"),
        clientId: `client-apres-${id}`,
        clientSecret: `secret-apres-${id}`,
        userinfo: "json",
      });
      fakes.push(before, after);
      const register = (fake: FakeProConnect, which: string) =>
        asAdmin(via(), "/sso/register", {
          providerId: id,
          issuer: fake.issuer,
          domain: mailDomain,
          oidcConfig: {
            clientId: `client-${which}-${id}`,
            clientSecret: `secret-${which}-${id}`,
            discoveryEndpoint: `${fake.issuer}/.well-known/openid-configuration`,
          },
        });
      /** La personne de cette adresse et ses comptes, lus en base. */
      const stored = async (email: string) => {
        const people = await database
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, email));
        const linked = await database
          .select({ issuer: accounts.issuer, accountId: accounts.accountId })
          .from(accounts)
          .innerJoin(users, eq(users.id, accounts.userId))
          .where(eq(users.email, email));
        return { people: people.length, linked };
      };
      /** Un retour par le nouvel émetteur : la réponse telle quelle, refus compris. */
      const attempt = async (who: FakeAgent) => {
        const { back } = await browse(
          via(),
          { path: "/sign-in/sso", body: { providerId: id } },
          after,
          who,
          `/sso/callback/${id}`,
        );
        const location = back.headers.get("location") ?? "";
        const target = location ? new URL(location) : undefined;
        return {
          status: back.status,
          page: target ? `${target.origin}${target.pathname}` : undefined,
          error: target?.searchParams.get("error"),
          description: target?.searchParams.get("error_description"),
        };
      };

      const store = createIdentityProviderStore(database);
      expect((await register(before, "avant")).status).toBe(200);
      try {
        const rea = person(`rea-${mode.key}`, mailDomain);
        const reb = person(`reb-${mode.key}`, mailDomain);
        const reaJar = await signInSso(via(), id, before, rea);
        await signInSso(via(), id, before, reb);

        // Le retrait de l'écran d'administration garde les comptes, et dit combien.
        expect(await store.remove(id)).toBe(true);
        expect(await store.linkedAccounts(id)).toBe(2);
        // Il ne ferme pas non plus les sessions déjà ouvertes par ce fournisseur (guide de
        // l'administrateur, « Retirer ou réenregistrer un fournisseur d'identité »).
        const still = await via().handler(
          new Request(`${BASE}/api/auth/get-session`, {
            headers: { cookie: reaJar.header() },
          }),
        );
        expect(
          ((await still.json()) as { user?: { email?: string } } | null)?.user
            ?.email,
        ).toBe(rea.email);
        expect((await register(after, "apres")).status).toBe(200);

        /*
         * Le défaut mesuré : le nouvel émetteur rend l'identité de `reb`, pour une autre adresse (la
         * personne a changé d'adresse, ou c'est une autre personne d'un autre annuaire). Avant : sans
         * SCIM, `unable to create user` et une personne restée sans compte ; avec SCIM, un 500.
         */
        const trailBefore = trails.get(mode.key)?.length ?? 0;
        const moved = {
          ...reb,
          email: `reb-nouvelle-${mode.key}-${tag}@${mailDomain}`,
        };
        expect(await attempt(moved)).toEqual({
          status: 302,
          page: `${APP}/sign`,
          error: ACCOUNT_ISSUER_CONFLICT,
          description: ACCOUNT_ISSUER_CONFLICT_MESSAGE,
        });
        expect(await stored(moved.email)).toEqual({ people: 0, linked: [] });
        // L'ancien compte de `reb` n'est pas touché.
        expect(await stored(reb.email)).toEqual({
          people: 1,
          linked: [{ issuer: before.issuer, accountId: reb.sub }],
        });
        // Le refus est au registre, avec les deux émetteurs.
        expect(trails.get(mode.key)?.slice(trailBefore)).toEqual([
          {
            eventType: "session.refused",
            targetType: "person",
            payload: {
              email: moved.email,
              provider: id,
              issuer: after.issuer,
              heldBy: before.issuer,
              personRemoved: !mode.scim,
              reason:
                "another issuer already holds this identifier under the same provider id",
            },
          },
        ]);

        /*
         * Écarté par la mesure : la même personne (même adresse, même identité) est refusée
         * « account not linked », que les anciens comptes soient là ou non. Better Auth ne lie pas un
         * compte existant sur la parole d'un fournisseur SSO (ni `trustEmailVerified`, ni domaine
         * vérifié) : c'est la règle que le guide du RSSI donne pour `/sso/delete-provider`.
         */
        const notLinked = {
          status: 302,
          page: `${APP}/sign`,
          error: "account not linked",
          description: null,
        };
        expect(await attempt(rea)).toEqual(notLinked);
        expect((await stored(rea.email)).linked).toEqual([
          { issuer: before.issuer, accountId: rea.sub },
        ]);

        // Une personne nouvelle, d'une identité que personne ne tient, entre par le nouvel émetteur.
        await signInSso(
          via(),
          id,
          after,
          person(`rec-${mode.key}`, mailDomain),
        );
        // La même identité chez un autre fournisseur ne compte pas : seul l'identifiant de ce
        // fournisseur-ci est tenu par un autre émetteur.
        const elsewhere = await browse(
          via(),
          { path: "/sign-in/social", body: { provider: "proconnect" } },
          proconnect,
          { ...reb, email: `reb-proconnect-${mode.key}-${tag}@interieur.test` },
          "/callback/proconnect",
        );
        expect({
          status: elsewhere.back.status,
          location: elsewhere.back.headers.get("location"),
        }).toEqual({ status: 302, location: `${APP}/` });

        /*
         * Témoin : les comptes de l'ancien émetteur retirés (ce que fait `/sso/delete-provider`), la
         * même personne est toujours refusée. Retirer les comptes au retrait ne rendrait donc l'accès
         * à personne, et casserait le réenregistrement avec le même émetteur (changement de clé, plus
         * bas).
         */
        await database
          .delete(accounts)
          .where(eq(accounts.issuer, before.issuer));
        expect(await attempt(rea)).toEqual(notLinked);
      } finally {
        // Retiré à la fin : Better Auth limite à 10 les fournisseurs enregistrés par un même
        // administrateur, et les tests suivants en enregistrent encore.
        await store.remove(id);
      }
    });

    test("Escouade (#459) : une personne déjà là, rattachée par ProConnect à une identité qu'un ancien compte `proconnect` d'un autre émetteur tient déjà, est refusée sans être touchée, et l'autre personne non plus", async () => {
      /*
       * Le chemin du rattachement : ProConnect atteste l'adresse, et Better Auth rattache une identité
       * qu'il ne connaît pas à la personne de même adresse. L'ancien compte vient d'un autre
       * émetteur sous le même identifiant (`proconnect`), comme après un changement de
       * `PROCONNECT_DOMAIN` ou d'`OKTA_ISSUER`. Le refus ne doit retirer que la personne créée par la
       * requête : ici, aucune. Retirer par l'id seul supprimerait la personne et tout ce qu'elle a.
       */
      const OLD_ISSUER = `https://ancien-proconnect-${mode.key}-${tag}.test/api/v2`;
      const signInProConnect = (who: FakeAgent) =>
        browse(
          via(),
          { path: "/sign-in/social", body: { provider: "proconnect" } },
          proconnect,
          who,
          "/callback/proconnect",
        );
      const linkedTo = async (email: string) => {
        const people = await database
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, email));
        const linked = await database
          .select({
            providerId: accounts.providerId,
            issuer: accounts.issuer,
            accountId: accounts.accountId,
          })
          .from(accounts)
          .innerJoin(users, eq(users.id, accounts.userId))
          .where(eq(users.email, email));
        return { people: people.length, linked };
      };
      const pierre = person(`pierre-${mode.key}`, "interieur.test");
      const quentin = person(`quentin-${mode.key}`, "interieur.test");

      // Quentin a un compte `proconnect` de l'ancien émetteur ; Pierre, un compte de l'actuel.
      expect((await signInProConnect(quentin)).back.status).toBe(302);
      await database
        .update(accounts)
        .set({ issuer: OLD_ISSUER })
        .where(eq(accounts.accountId, quentin.sub));
      expect((await signInProConnect(pierre)).back.status).toBe(302);
      const pierreBefore = await linkedTo(pierre.email);
      expect(pierreBefore).toEqual({
        people: 1,
        linked: [
          {
            providerId: PROCONNECT_PROVIDER_ID,
            issuer: proconnect.issuer,
            accountId: pierre.sub,
          },
        ],
      });
      const quentinBefore = await linkedTo(quentin.email);

      /*
       * Pierre revient avec l'identité de l'ancien compte de Quentin : refusé, et ni l'un ni
       * l'autre n'est touché. Puis l'ancien compte sans émetteur (une réplique d'avant la colonne) :
       * même refus, `heldBy` vide.
       */
      for (const heldBy of [OLD_ISSUER, null]) {
        await database
          .update(accounts)
          .set({ issuer: heldBy })
          .where(eq(accounts.accountId, quentin.sub));
        const trailBefore = trails.get(mode.key)?.length ?? 0;
        const { back } = await signInProConnect({
          ...pierre,
          sub: quentin.sub,
        });
        const location = new URL(back.headers.get("location") ?? "", BASE);
        expect({
          heldBy,
          status: back.status,
          error: location.searchParams.get("error"),
        }).toEqual({ heldBy, status: 302, error: ACCOUNT_ISSUER_CONFLICT });
        expect(await linkedTo(pierre.email)).toEqual(pierreBefore);
        expect(await linkedTo(quentin.email)).toEqual({
          people: 1,
          linked: quentinBefore.linked.map((account) => ({
            ...account,
            issuer: heldBy,
          })),
        });
        expect(
          trails
            .get(mode.key)
            ?.slice(trailBefore)
            .filter((event) => event.eventType === "session.refused"),
        ).toEqual([
          {
            eventType: "session.refused",
            targetType: "person",
            payload: {
              email: pierre.email,
              provider: PROCONNECT_PROVIDER_ID,
              issuer: proconnect.issuer,
              heldBy,
              personRemoved: false,
              reason:
                "another issuer already holds this identifier under the same provider id",
            },
          },
        ]);
      }
    });

    test("Escouade (#469) : une personne dont l'accès est retiré revient à la page de connexion avec son code, nouvelle ou déjà là, par un fournisseur SSO comme par ProConnect, et non plus en JSON", async () => {
      /** Le refus tel que le navigateur le suit : la page de connexion de l'application et le code. */
      const refusal = (back: Response) => {
        const location = back.headers.get("location") ?? "";
        const target = location ? new URL(location) : undefined;
        return {
          status: back.status,
          page: target ? `${target.origin}${target.pathname}` : undefined,
          error: target?.searchParams.get("error"),
        };
      };
      const expected = {
        status: 302,
        page: `${APP}/sign`,
        error: SIGN_IN_REFUSAL_CODES.accessRemoved,
      };
      const viaSso = (who: FakeAgent) =>
        browse(
          via(),
          { path: "/sign-in/sso", body: { providerId } },
          idp,
          who,
          `/sso/callback/${providerId}`,
        );
      const viaProConnect = (who: FakeAgent) =>
        browse(
          via(),
          { path: "/sign-in/social", body: { provider: "proconnect" } },
          proconnect,
          who,
          "/callback/proconnect",
        );
      const people = async (email: string) =>
        (
          await database
            .select({ id: users.id })
            .from(users)
            .where(eq(users.email, email))
        ).length;

      // Déjà là : elle s'est connectée une fois, puis son accès est retiré (`session.create.before`).
      const olga = person(`olga-${mode.key}`, idpDomain(mode, "enregistre"));
      await signInSso(via(), providerId, idp, olga);
      // Nouvelles : jamais venues (`user.create.before`), par un fournisseur SSO et par ProConnect.
      const paul = person(`paul-${mode.key}`, idpDomain(mode, "enregistre"));
      const prune = person(`prune-${mode.key}`, "interieur.test");
      for (const who of [olga, paul, prune]) revoked.add(who.email);
      try {
        expect(refusal((await viaSso(olga)).back)).toEqual(expected);
        expect(refusal((await viaSso(paul)).back)).toEqual(expected);
        expect(refusal((await viaProConnect(prune)).back)).toEqual(expected);
        // Le refus ne laisse personne : ni les deux nouvelles, ni une session de plus pour Olga.
        expect(await people(paul.email)).toBe(0);
        expect(await people(prune.email)).toBe(0);
        expect(await sessionProviders(olga.email)).toEqual([
          `sso-oidc:${providerId}`,
        ]);
      } finally {
        for (const who of [olga, paul, prune]) revoked.delete(who.email);
      }
    });

    test("Escouade (#510) : refusée avec une adresse de refus qui garde son handle, la personne revient à la page de connexion avec le handle et le code, par un fournisseur SSO comme par ProConnect", async () => {
      // Ce que la page de connexion envoie quand elle a un handle (`signPageUrlFor`).
      const errorCallbackURL = `${APP}/sign?flow_id=${encodeURIComponent("f 1/2")}`;
      const back = (response: Response) => {
        const target = new URL(response.headers.get("location") ?? "", BASE);
        return {
          status: response.status,
          page: `${target.origin}${target.pathname}`,
          flow: target.searchParams.get("flow_id"),
          error: target.searchParams.get("error"),
        };
      };
      const expected = {
        status: 302,
        page: `${APP}/sign`,
        flow: "f 1/2",
        error: SIGN_IN_REFUSAL_CODES.accessRemoved,
      };
      const quentin = person(
        `quentin-${mode.key}`,
        idpDomain(mode, "enregistre"),
      );
      const rose = person(`rose-${mode.key}`, "interieur.test");
      for (const who of [quentin, rose]) revoked.add(who.email);
      try {
        const viaSso = await browse(
          via(),
          { path: "/sign-in/sso", body: { providerId, errorCallbackURL } },
          idp,
          quentin,
          `/sso/callback/${providerId}`,
        );
        expect(back(viaSso.back)).toEqual(expected);
        const viaProConnect = await browse(
          via(),
          {
            path: "/sign-in/social",
            body: { provider: "proconnect", errorCallbackURL },
          },
          proconnect,
          rose,
          "/callback/proconnect",
        );
        expect(back(viaProConnect.back)).toEqual(expected);
      } finally {
        for (const who of [quentin, rose]) revoked.delete(who.email);
      }
    });

    test("SAML : /sso/register puis /sso/update-provider gardent la configuration chiffrée, clé privée comprise", async () => {
      const samlId = `saml-${mode.key}-${tag}`;
      const privateKey = `-----BEGIN PRIVATE KEY-----cle-${mode.key}-${tag}-----END PRIVATE KEY-----`;
      const registered = await asAdmin(via(), "/sso/register", {
        providerId: samlId,
        issuer: `${BASE}/saml/${samlId}`,
        domain: `saml-${mode.key}-${tag}.test`,
        samlConfig: {
          entryPoint: `https://saml-${tag}.test/sso`,
          cert: `certificat-${mode.key}-${tag}`,
          idpMetadata: { entityID: `https://saml-${tag}.test/entite` },
          privateKey,
        },
      });
      expect(registered.status).toBe(200);
      let row = await rawRow(samlId);
      expect(sealed(row?.samlConfig)).toBe(true);
      expect(row?.samlConfig).not.toContain(privateKey);

      const updated = await asAdmin(via(), "/sso/update-provider", {
        providerId: samlId,
        samlConfig: { entryPoint: `https://saml-${tag}.test/sso-2` },
      });
      expect(updated.status).toBe(200);
      row = await rawRow(samlId);
      expect(row?.samlConfig).not.toContain(privateKey);
      expect(sealed(row?.samlConfig)).toBe(true);
      const config = await opened(row?.samlConfig, samlId, "samlConfig");
      expect(config.entryPoint).toBe(`https://saml-${tag}.test/sso-2`);
      expect(config.privateKey).toBe(privateKey);
      expect(config.cert).toBe(`certificat-${mode.key}-${tag}`);

      const removed = await asAdmin(via(), "/sso/delete-provider", {
        providerId: samlId,
      });
      expect(removed.status).toBe(200);
      expect(await rawRow(samlId)).toBeUndefined();
    });

    test("Escouade (#357, point 6) : SAML de bout en bout, l'assertion signée du fournisseur, vérifiée par l'ACS avec la configuration liée à sa place, ouvre la session ; signée d'une autre clé, elle est refusée", async () => {
      const samlId = `saml-bout-${mode.key}-${tag}`;
      const samlDomain = `saml-bout-${mode.key}-${tag}.test`;
      const spEntity = `${BASE}/saml/${samlId}`;
      const acs = `${BASE}/api/auth/sso/saml2/sp/acs/${samlId}`;
      const idpEntity = `https://${samlDomain}/entite`;
      const entryPoint = `https://${samlDomain}/sso`;
      const registered = await asAdmin(via(), "/sso/register", {
        providerId: samlId,
        issuer: spEntity,
        domain: samlDomain,
        samlConfig: {
          entryPoint,
          cert: SAML_IDP.cert,
          idpMetadata: { entityID: idpEntity },
          wantAssertionsSigned: true,
        },
      });
      expect(registered.status).toBe(200);
      const row = await rawRow(samlId);
      expect(sealed(row?.samlConfig)).toBe(true);
      expect((await opened(row?.samlConfig, samlId, "samlConfig")).cert).toBe(
        SAML_IDP.cert,
      );

      /** La personne part d'ici, et revient à l'ACS avec la réponse signée par `signer`. */
      const signIn = async (
        who: FakeAgent,
        signer: { key: string; cert: string },
        errorCallbackURL?: string,
      ) => {
        const jar = new Jar();
        const started = await via().handler(
          new Request(`${BASE}/api/auth/sign-in/sso`, {
            method: "POST",
            headers: { "content-type": "application/json", origin: APP },
            body: JSON.stringify({
              providerId: samlId,
              callbackURL: `${APP}/`,
              ...(errorCallbackURL ? { errorCallbackURL } : {}),
            }),
          }),
        );
        expect(started.status).toBe(200);
        jar.take(started);
        const { url } = (await started.json()) as { url: string };
        const redirect = new URL(url);
        expect(`${redirect.origin}${redirect.pathname}`).toBe(entryPoint);
        // L'id de l'AuthnRequest, que la réponse reprend (InResponseTo) : la connexion part d'ici.
        const authnRequest = inflateRawSync(
          Buffer.from(redirect.searchParams.get("SAMLRequest") ?? "", "base64"),
        ).toString("utf8");
        const requestId = authnRequest.match(/\sID="([^"]+)"/)?.[1] ?? "";
        expect(requestId).not.toBe("");

        const idp = samlify.IdentityProvider({
          entityID: idpEntity,
          privateKey: signer.key,
          signingCert: signer.cert,
          singleSignOnService: [
            { Binding: SAML_REDIRECT, Location: entryPoint },
          ],
        });
        const sp = samlify.ServiceProvider({
          entityID: spEntity,
          assertionConsumerService: [{ Binding: SAML_POST, Location: acs }],
          wantAssertionsSigned: true,
        });
        const { context: SAMLResponse } = await idp.createLoginResponse(
          sp,
          { extract: { request: { id: requestId } } },
          "post",
          { email: who.email },
        );
        const back = await via().handler(
          new Request(acs, {
            method: "POST",
            headers: {
              "content-type": "application/x-www-form-urlencoded",
              cookie: jar.header(),
            },
            body: new URLSearchParams({
              SAMLResponse,
              RelayState: redirect.searchParams.get("RelayState") ?? "",
            }),
          }),
        );
        jar.take(back);
        const session = await via().handler(
          new Request(`${BASE}/api/auth/get-session`, {
            headers: { cookie: jar.header() },
          }),
        );
        const body = (await session.json()) as {
          user?: { email?: string };
        } | null;
        return {
          status: back.status,
          location: back.headers.get("location"),
          email: body?.user?.email ?? null,
        };
      };

      const salome = person("salome", samlDomain);
      expect(await signIn(salome, SAML_IDP)).toEqual({
        status: 302,
        location: `${APP}/`,
        email: salome.email,
      });
      // Escouade (#445) : la session retient `sso-saml:<id>` (#324).
      expect(await sessionProviders(salome.email)).toEqual([
        `sso-saml:${samlId}`,
      ]);
      // Après le passage de l'ACS, la ligne est toujours une enveloppe liée à sa place.
      expect(sealed((await rawRow(samlId))?.samlConfig)).toBe(true);

      // Signée par une clé que la configuration ne connaît pas : aucune session.
      const intrus = person("intrus", samlDomain);
      const refused = await signIn(intrus, SAML_STRANGER);
      expect(refused.email).toBeNull();
      expect(refused.status).not.toBe(200);
      expect(refused.location ?? "").not.toBe(`${APP}/`);

      // Escouade (#469) : par l'ACS aussi, une personne dont l'accès est retiré revient à la page de
      // connexion de l'application avec son code, sans session.
      const sacha = person("sacha", samlDomain);
      revoked.add(sacha.email);
      try {
        const removed = await signIn(sacha, SAML_IDP);
        const target = new URL(removed.location ?? "", BASE);
        expect({
          status: removed.status,
          page: `${target.origin}${target.pathname}`,
          error: target.searchParams.get("error"),
          email: removed.email,
        }).toEqual({
          status: 302,
          page: `${APP}/sign`,
          error: SIGN_IN_REFUSAL_CODES.accessRemoved,
          email: null,
        });
      } finally {
        revoked.delete(sacha.email);
      }

      // Escouade (#510) : avec une adresse de refus qui garde son handle, l'ACS y revient, handle et
      // code compris. Cette adresse passe par `getSafeRedirectUrl`, qui la contrôle même en test.
      const simon = person("simon", samlDomain);
      revoked.add(simon.email);
      try {
        const removed = await signIn(
          simon,
          SAML_IDP,
          `${APP}/sign?flow_id=${encodeURIComponent("f 1/2")}`,
        );
        const target = new URL(removed.location ?? "", BASE);
        expect({
          status: removed.status,
          page: `${target.origin}${target.pathname}`,
          flow: target.searchParams.get("flow_id"),
          error: target.searchParams.get("error"),
          email: removed.email,
        }).toEqual({
          status: 302,
          page: `${APP}/sign`,
          flow: "f 1/2",
          error: SIGN_IN_REFUSAL_CODES.accessRemoved,
          email: null,
        });
      } finally {
        revoked.delete(simon.email);
      }
    });

    test("/sso/delete-provider retire la ligne, et le fournisseur réenregistré ne rattache pas une personne à son compte existant, même s'il atteste son adresse", async () => {
      const lea = person("lea", domain);
      const [before] = await database
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, lea.email));
      expect(before?.id).toBeString();

      const response = await asAdmin(via(), "/sso/delete-provider", {
        providerId,
      });
      expect(response.status).toBe(200);
      expect(await rawRow(providerId)).toBeUndefined();

      // Ce que dit le guide du RSSI : cette voie supprime aussi le compte lié à ce fournisseur, et le
      // plugin SSO ne croit pas l'`email_verified` du fournisseur (le faux répond `true`). Léa,
      // qui a déjà un compte ici, est refusée à sa connexion suivante.
      const again = await asAdmin(via(), "/sso/register", {
        providerId,
        issuer: idp.issuer,
        domain,
        oidcConfig: {
          clientId,
          clientSecret: idpInput.clientSecret,
          discoveryEndpoint: `${idp.issuer}/.well-known/openid-configuration`,
        },
      });
      expect(again.status).toBe(200);
      const { back, jar } = await browse(
        via(),
        { path: "/sign-in/sso", body: { providerId } },
        idp,
        lea,
        `/sso/callback/${providerId}`,
      );
      expect(back.status).toBe(302);
      expect(
        new URL(back.headers.get("location") ?? "", BASE).searchParams.get(
          "error",
        ),
      ).toBe("account not linked");
      const session = await via().handler(
        new Request(`${BASE}/api/auth/get-session`, {
          headers: { cookie: jar.header() },
        }),
      );
      expect(await session.json()).toBeNull();
      // Le compte reste, intact : la personne ne le retrouve simplement pas par ce fournisseur.
      const people = await database
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, lea.email));
      expect(people).toEqual([{ id: before?.id ?? "" }]);
    });

    test("une configuration restée en clair se lit, sert à la connexion, et la connexion suivante la chiffre", async () => {
      const id = `en-clair-${mode.key}-${tag}`;
      const plainDomain = idpDomain(mode, "en-clair");
      const secret = `secret-en-clair-${mode.key}-${tag}`;
      const fake = await startFakeProConnect({
        domain: plainDomain,
        clientId: `client-${id}`,
        clientSecret: secret,
        userinfo: "json",
      });
      fakes.push(fake);
      // Écrite avant le chiffrement, ou par un chemin qui le contournait : la ligne en clair.
      const plain = JSON.stringify(oidcConfigFor(fake, `client-${id}`, secret));
      await database.insert(ssoProviders).values({
        id: randomUUID(),
        providerId: id,
        issuer: fake.issuer,
        domain: plainDomain,
        oidcConfig: plain,
      });
      const ali = person("ali", plainDomain);

      // Une personne nouvelle, puis la même qui revient sur la ligne remise en clair : sur une
      // installation en service, ce sont surtout des comptes déjà liés qui se connectent.
      for (const turn of ["première connexion", "retour"]) {
        if (turn === "retour") {
          await database
            .update(ssoProviders)
            .set({ oidcConfig: plain })
            .where(eq(ssoProviders.providerId, id));
        }
        await signInSso(via(), id, fake, ali);
        const row = await rawRow(id);
        expect({ turn, clear: row?.oidcConfig?.includes(secret) }).toEqual({
          turn,
          clear: false,
        });
        expect(sealed(row?.oidcConfig)).toBe(true);
        expect((await opened(row?.oidcConfig, id)).clientSecret).toBe(secret);
      }
    });

    test("après un changement de KEY_ENCRYPTION_KEY : retiré par l'écran d'administration puis réenregistré sous le même identifiant, le fournisseur retrouve les comptes de ses personnes", async () => {
      // La marche que donne le guide du RSSI.
      const id = `cle-changee-${mode.key}-${tag}`;
      const keyDomain = idpDomain(mode, "cle-changee");
      const secret = `secret-cle-changee-${mode.key}-${tag}`;
      const fake = await startFakeProConnect({
        domain: keyDomain,
        clientId: `client-${id}`,
        clientSecret: secret,
        userinfo: "json",
      });
      fakes.push(fake);
      const register = () =>
        asAdmin(via(), "/sso/register", {
          providerId: id,
          issuer: fake.issuer,
          domain: keyDomain,
          oidcConfig: {
            clientId: `client-${id}`,
            clientSecret: secret,
            discoveryEndpoint: `${fake.issuer}/.well-known/openid-configuration`,
          },
        });
      expect((await register()).status).toBe(200);
      const zoe = person("zoe", keyDomain);
      await signInSso(via(), id, fake, zoe);
      const [before] = await database
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, zoe.email));

      // La clé a changé : la configuration, chiffrée par l'ancienne, ne se lit plus.
      await database
        .update(ssoProviders)
        .set({
          oidcConfig: await encryptSecret(
            "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=",
            JSON.stringify(oidcConfigFor(fake, `client-${id}`, secret)),
            ssoConfigPlace("oidcConfig", id),
          ),
        })
        .where(eq(ssoProviders.providerId, id));
      // Réenregistrer tel quel est refusé : l'identifiant est pris.
      expect((await register()).status).toBe(422);

      // Retiré par l'écran d'administration (la ligne seule), puis enregistré de nouveau.
      expect(await createIdentityProviderStore(database).remove(id)).toBe(true);
      expect((await register()).status).toBe(200);
      await signInSso(via(), id, fake, zoe);
      const people = await database
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, zoe.email));
      expect(people).toEqual([{ id: before?.id ?? "" }]);
    });

    test("une configuration restée en clair d'un fournisseur par lequel personne ne se connecte : /sso/update-provider de son domaine inchangé la chiffre", async () => {
      // Le remède que donne le guide du RSSI, par l'administrateur qui a enregistré le fournisseur
      // (Better Auth refuse cette route à tout autre).
      const id = `sans-connexion-${mode.key}-${tag}`;
      const quietDomain = `sans-connexion-${mode.key}-${tag}.test`;
      const secret = `secret-sans-connexion-${mode.key}-${tag}`;
      const [registrant] = await database
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, admin.email));
      await database.insert(ssoProviders).values({
        id: randomUUID(),
        providerId: id,
        issuer: `https://${quietDomain}/api/v2`,
        domain: quietDomain,
        userId: registrant?.id ?? null,
        oidcConfig: JSON.stringify({
          issuer: `https://${quietDomain}/api/v2`,
          clientId: `client-${id}`,
          clientSecret: secret,
          tokenEndpoint: `https://${quietDomain}/api/v2/token`,
        }),
      });

      const response = await asAdmin(via(), "/sso/update-provider", {
        providerId: id,
        domain: quietDomain,
      });

      expect(response.status).toBe(200);
      const row = await rawRow(id);
      expect(row?.oidcConfig).not.toContain(secret);
      expect(sealed(row?.oidcConfig)).toBe(true);
      expect((await opened(row?.oidcConfig, id)).clientSecret).toBe(secret);
    });

    test("une configuration abîmée par l'ancien /sso/update-provider se lit comme la mise à jour voulue, et la connexion suivante la chiffre", async () => {
      const id = `abime-${mode.key}-${tag}`;
      const damagedDomain = idpDomain(mode, "abime");
      const oldSecret = `ancien-secret-${mode.key}-${tag}`;
      const newSecret = `nouveau-secret-${mode.key}-${tag}`;
      const fake = await startFakeProConnect({
        domain: damagedDomain,
        clientId: `client-${id}`,
        clientSecret: newSecret,
        userinfo: "json",
      });
      fakes.push(fake);
      /*
       * Ce que l'ancien chemin écrivait (#345), relevé sur la ligne brute avant la correction :
       * `/sso/update-provider` lisait l'enveloppe chiffrée dans sa transaction, la prenait pour la
       * configuration, y fusionnait la mise à jour (`mergeOIDCConfig` de `@better-auth/sso` 1.7.1)
       * et écrivait le tout sans le chiffrer, dans cet ordre de clés. Le nouveau secret est en
       * clair, à côté de l'ancienne configuration chiffrée.
       */
      // L'ancien chemin date d'avant #357 : l'enveloppe qu'il écrasait était de version 1.
      const envelope = JSON.parse(
        await legacyEnvelope(
          KEY,
          JSON.stringify(oidcConfigFor(fake, `client-${id}`, oldSecret)),
        ),
      ) as Record<string, unknown>;
      const damaged = JSON.stringify({
        ...envelope,
        clientSecret: newSecret,
        pkce: true,
        issuer: fake.issuer,
      });
      await database.insert(ssoProviders).values({
        id: randomUUID(),
        providerId: id,
        issuer: fake.issuer,
        domain: damagedDomain,
        oidcConfig: damaged,
      });

      const sami = person("sami", damagedDomain);

      // Le fournisseur n'accepte que le nouveau secret : la connexion prouve qu'il a été lu. Une
      // personne nouvelle, puis la même qui revient sur la ligne remise dans sa forme abîmée.
      for (const turn of ["première connexion", "retour"]) {
        if (turn === "retour") {
          await database
            .update(ssoProviders)
            .set({ oidcConfig: damaged })
            .where(eq(ssoProviders.providerId, id));
        }
        await signInSso(via(), id, fake, sami);
        const row = await rawRow(id);
        expect({ turn, clear: row?.oidcConfig?.includes(newSecret) }).toEqual({
          turn,
          clear: false,
        });
        expect(sealed(row?.oidcConfig)).toBe(true);
        const config = await opened(row?.oidcConfig, id);
        expect(config.clientSecret).toBe(newSecret);
        expect(config.clientId).toBe(`client-${id}`);
        expect(config.tokenEndpoint).toBe(`${fake.issuer}/token`);
      }
    });

    test("Escouade (#363) : une configuration de version 1 passe en version 2 par /sso/update-provider, du seul domaine comme d'un nouveau secret, et la connexion suivante aboutit", async () => {
      // Le remède sans connexion du guide, et la mise à jour d'un secret, sur une ligne restée en
      // version 1 : Better Auth ne laisse cette route qu'à l'administrateur qui a enregistré le
      // fournisseur.
      const id = `v1-maj-${mode.key}-${tag}`;
      const domain = idpDomain(mode, "v1-maj");
      const clientId = `client-${id}`;
      const first = `premier-${id}`;
      const second = `second-${id}`;
      // Le faux relit `clientSecret` à chaque appel.
      const input = {
        domain,
        clientId,
        clientSecret: first,
        userinfo: "json" as const,
      };
      const fake = await startFakeProConnect(input);
      fakes.push(fake);
      const [registrant] = await database
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, admin.email));
      // Ce que garde une installation passée par v0.2.11 : l'enveloppe de version 1, sans place.
      const v1 = await legacyEnvelope(
        KEY,
        JSON.stringify(oidcConfigFor(fake, clientId, first)),
      );
      await database.insert(ssoProviders).values({
        id: randomUUID(),
        providerId: id,
        issuer: fake.issuer,
        domain,
        userId: registrant?.id ?? null,
        oidcConfig: v1,
      });

      // Le seul domaine, inchangé : l'écriture ne nomme pas la configuration (`sealLeftovers`).
      const moved = await asAdmin(via(), "/sso/update-provider", {
        providerId: id,
        domain,
      });
      expect(moved.status).toBe(200);
      let row = await rawRow(id);
      expect(sealed(row?.oidcConfig)).toBe(true);
      expect((await opened(row?.oidcConfig, id)).clientSecret).toBe(first);

      // Remise en version 1, puis un nouveau secret : l'écriture nomme la configuration.
      await database
        .update(ssoProviders)
        .set({ oidcConfig: v1 })
        .where(eq(ssoProviders.providerId, id));
      const updated = await asAdmin(via(), "/sso/update-provider", {
        providerId: id,
        oidcConfig: { clientSecret: second },
      });
      expect(updated.status).toBe(200);
      row = await rawRow(id);
      expect(row?.oidcConfig).not.toContain(second);
      expect(sealed(row?.oidcConfig)).toBe(true);
      const config = await opened(row?.oidcConfig, id);
      expect(config.clientSecret).toBe(second);
      expect(config.clientId).toBe(clientId);
      // L'image d'avant #357 ne la lit plus : revenir plus loin que v0.2.11 demande une sauvegarde.
      await expect(legacyOpen(KEY, row?.oidcConfig ?? "")).rejects.toThrow(
        "Credential envelope is invalid",
      );

      input.clientSecret = second;
      const written = row?.oidcConfig;
      await signInSso(via(), id, fake, person("vera", domain));
      // Déjà en version 2 : le verrou de la connexion la laisse telle quelle.
      expect((await rawRow(id))?.oidcConfig).toBe(written ?? "");
    });

    test("Escouade (#363) : un objet du coffre à l'ancien format, recopié dans saml_config, passe la garde de forme, mais le plugin le refuse sans le citer", async () => {
      // Ce que dit le guide du RSSI : pour SAML, la garde ne demande qu'un objet JSON. Deux valeurs
      // du coffre rangées en objet, à l'ancien format, qui se déchiffrent donc sans place.
      const samlId = `saml-coffre-v1-${mode.key}-${tag}`;
      const clientSecret = `SECRET-CLIENT-CONNECTEUR-${mode.key}-${tag}`;
      const accessToken = `jetongithub${mode.key}${tag}`;
      await database.insert(ssoProviders).values({
        id: randomUUID(),
        providerId: samlId,
        issuer: `${BASE}/saml/${samlId}`,
        domain: `saml-coffre-v1-${mode.key}-${tag}.test`,
        samlConfig: await legacyEnvelope(KEY, "{}"),
      });
      const objects = {
        // Le client OAuth d'un connecteur (`mcp_oauth_client`).
        "client-oauth-connecteur": { clientId: `client-${tag}`, clientSecret },
        // Le jeton d'une liaison GitHub (`github-user-token`, `JSON.stringify(tokens)`).
        "jeton-github": {
          access_token: accessToken,
          token_type: "bearer",
          scope: "repo",
        },
      };
      for (const [name, object] of Object.entries(objects)) {
        await database
          .update(ssoProviders)
          .set({
            samlConfig: await legacyEnvelope(KEY, JSON.stringify(object)),
          })
          .where(eq(ssoProviders.providerId, samlId));

        const lines: string[] = [];
        const methods = ["error", "warn", "info", "log", "debug"] as const;
        const real = methods.map((method) => console[method]);
        for (const method of methods) {
          console[method] = (...args: unknown[]) => {
            lines.push(
              args
                .map((arg) =>
                  arg instanceof Error
                    ? `${arg.name}: ${arg.message} ${arg.stack ?? ""}`
                    : typeof arg === "string"
                      ? arg
                      : JSON.stringify(arg),
                )
                .join(" "),
            );
          };
        }
        let response: Response;
        let body: string;
        try {
          response = await via().handler(
            new Request(`${BASE}/api/auth/sign-in/sso`, {
              method: "POST",
              headers: { "content-type": "application/json", origin: APP },
              body: JSON.stringify({
                providerId: samlId,
                callbackURL: `${APP}/`,
              }),
            }),
          );
          body = await response.text();
        } finally {
          methods.forEach((method, index) => {
            console[method] = real[index] as (typeof console)[typeof method];
          });
        }

        const said = `${lines.join("\n")}\n${body}`;
        expect({ name, status: response.status }).toEqual({
          name,
          status: 400,
        });
        expect({
          name,
          leaked: said.includes(clientSecret) || said.includes(accessToken),
        }).toEqual({ name, leaked: false });
      }
    });

    test("Escouade (#357) : une configuration chiffrée avant #357 se lit, sert à la connexion, et la connexion suivante la rechiffre pour sa place", async () => {
      const id = `v1-${mode.key}-${tag}`;
      const v1Domain = idpDomain(mode, "v1");
      const secret = `secret-v1-${mode.key}-${tag}`;
      const fake = await startFakeProConnect({
        domain: v1Domain,
        clientId: `client-${id}`,
        clientSecret: secret,
        userinfo: "json",
      });
      fakes.push(fake);
      // Ce que garde une installation en service : l'enveloppe d'avant #357, sans place.
      const v1 = await legacyEnvelope(
        KEY,
        JSON.stringify(oidcConfigFor(fake, `client-${id}`, secret)),
      );
      await database.insert(ssoProviders).values({
        id: randomUUID(),
        providerId: id,
        issuer: fake.issuer,
        domain: v1Domain,
        oidcConfig: v1,
      });

      await signInSso(via(), id, fake, person("yan", v1Domain));

      const row = await rawRow(id);
      expect(sealed(row?.oidcConfig)).toBe(true);
      expect((await opened(row?.oidcConfig, id)).clientSecret).toBe(secret);
      // Liée à ce fournisseur : sous un autre identifiant, elle ne se lit plus.
      await expect(
        decryptSecret(
          KEY,
          row?.oidcConfig ?? "",
          ssoConfigPlace("oidcConfig", `autre-${id}`),
        ),
      ).rejects.toThrow();
    });

    test("Escouade (#357) : une enveloppe recopiée d'une autre ligne, ou d'un autre secret, n'est pas déchiffrée, et rien de déchiffré n'arrive au journal", async () => {
      const victim = `deplacee-${mode.key}-${tag}`;
      const victimDomain = idpDomain(mode, "deplacee");
      const fake = await startFakeProConnect({
        domain: victimDomain,
        clientId: `client-${victim}`,
        clientSecret: `secret-${victim}`,
        userinfo: "json",
      });
      fakes.push(fake);
      await database.insert(ssoProviders).values({
        id: randomUUID(),
        providerId: victim,
        issuer: fake.issuer,
        domain: victimDomain,
        oidcConfig: JSON.stringify(
          oidcConfigFor(fake, `client-${victim}`, `secret-${victim}`),
        ),
      });
      const otherSecret = `SECRET-AUTRE-LIGNE-${mode.key}-${tag}`;
      const vaultToken = `jetonducoffre${mode.key}${tag}`;
      const transplants = {
        // La configuration d'un autre fournisseur, chiffrée pour sa ligne à lui.
        "autre-ligne": await encryptSecret(
          KEY,
          JSON.stringify(
            oidcConfigFor(fake, `client-autre-${tag}`, otherSecret),
          ),
          ssoConfigPlace("oidcConfig", `autre-${victim}`),
        ),
        // La même, chiffrée pour l'autre colonne de cette ligne.
        "autre-colonne": await encryptSecret(
          KEY,
          JSON.stringify(
            oidcConfigFor(fake, `client-autre-${tag}`, otherSecret),
          ),
          ssoConfigPlace("samlConfig", victim),
        ),
        // Un jeton du coffre, chiffré pour sa ligne de `credentials`.
        "jeton-du-coffre": await encryptSecret(
          KEY,
          vaultToken,
          credentialPlace(randomUUID()),
        ),
        // Un jeton du coffre d'avant #357, sans place : il se déchiffre encore, mais n'est pas une
        // configuration, et ne doit pas arriver au plugin, qui citerait son texte.
        "jeton-du-coffre-v1": await legacyEnvelope(KEY, vaultToken),
      };

      for (const [name, transplant] of Object.entries(transplants)) {
        await database
          .update(ssoProviders)
          .set({ oidcConfig: transplant })
          .where(eq(ssoProviders.providerId, victim));

        const lines: string[] = [];
        const methods = ["error", "warn", "info", "log", "debug"] as const;
        const real = methods.map((method) => console[method]);
        for (const method of methods) {
          console[method] = (...args: unknown[]) => {
            lines.push(
              args
                .map((arg) =>
                  arg instanceof Error
                    ? `${arg.name}: ${arg.message} ${arg.stack ?? ""}`
                    : typeof arg === "string"
                      ? arg
                      : JSON.stringify(arg),
                )
                .join(" "),
            );
          };
        }
        let response: Response;
        let body: string;
        try {
          // Une simple demande de connexion par ce fournisseur, sans session.
          response = await via().handler(
            new Request(`${BASE}/api/auth/sign-in/sso`, {
              method: "POST",
              headers: { "content-type": "application/json", origin: APP },
              body: JSON.stringify({
                providerId: victim,
                callbackURL: `${APP}/`,
              }),
            }),
          );
          body = await response.text();
        } finally {
          methods.forEach((method, index) => {
            console[method] = real[index] as (typeof console)[typeof method];
          });
        }

        const journal = lines.join("\n");
        expect({ name, refused: response.status !== 200 }).toEqual({
          name,
          refused: true,
        });
        expect({ name, leaked: journal.includes(otherSecret) }).toEqual({
          name,
          leaked: false,
        });
        expect({ name, leaked: journal.includes(vaultToken) }).toEqual({
          name,
          leaked: false,
        });
        expect({ name, leaked: body.includes(vaultToken) }).toEqual({
          name,
          leaked: false,
        });
        expect({
          name,
          said: journal.includes('"type":"sso-config-decrypt-failed"'),
        }).toEqual({ name, said: true });
      }
    });
  });
}

describe("Escouade (#469) : les refus de la connexion reviennent à la page de connexion avec leur code", () => {
  test("une adresse d'un domaine non admis, nouvelle ou déjà là, revient à la page de connexion avec `email_domain_not_admitted`", async () => {
    // Une instance qui n'admet que le domaine de l'administrateur.
    const restricted = createAuth(
      loadConfig(
        testEnvironment({
          GOOGLE_OAUTH_CLIENT_ID: undefined,
          GOOGLE_OAUTH_CLIENT_SECRET: undefined,
          PROCONNECT_CLIENT_ID,
          PROCONNECT_CLIENT_SECRET,
          PROCONNECT_DOMAIN,
          BETTER_AUTH_URL: BASE,
          TRUSTED_ORIGINS: APP,
          INITIAL_ADMIN_EMAILS: admin.email,
          SIGNIN_ALLOWED_EMAIL_DOMAINS: "interieur.test",
        }),
      ),
      database,
    );
    await restricted.$context;
    const viaProConnect = (
      auth: ReturnType<typeof createAuth>,
      who: FakeAgent,
    ) =>
      browse(
        auth,
        { path: "/sign-in/social", body: { provider: "proconnect" } },
        proconnect,
        who,
        "/callback/proconnect",
      );
    const refusal = (back: Response) => {
      const target = new URL(back.headers.get("location") ?? "", BASE);
      return {
        status: back.status,
        page: `${target.origin}${target.pathname}`,
        error: target.searchParams.get("error"),
      };
    };
    const expected = {
      status: 302,
      page: `${APP}/sign`,
      error: SIGN_IN_REFUSAL_CODES.emailDomainNotAdmitted,
    };

    // Nouvelle (`user.create.before`) : refusée, et rien n'est écrit.
    const nina = person("nina", `ailleurs-${tag}.test`);
    expect(refusal((await viaProConnect(restricted, nina)).back)).toEqual(
      expected,
    );
    expect(
      await database.select().from(users).where(eq(users.email, nina.email)),
    ).toEqual([]);

    // Déjà là (`session.create.before`) : venue avant que le domaine soit restreint.
    const omar = person("omar", `ailleurs-${tag}.test`);
    const before = await viaProConnect(
      auths.get("simple") as ReturnType<typeof createAuth>,
      omar,
    );
    expect(before.back.headers.get("location")).toBe(`${APP}/`);
    expect(refusal((await viaProConnect(restricted, omar)).back)).toEqual(
      expected,
    );
  });

  test("la personne qu'une connexion refusée avait créée reste si un compte lui est déjà rattaché, et n'est retirée que sans compte (revue de la PR 462)", async () => {
    /*
     * Sans SCIM, une autre connexion de la même adresse attestée a pu se rattacher à la personne
     * entre sa création et le refus : elle lui a écrit un compte. Cette personne reste, avec lui.
     */
    const endpoint = { context: {} };
    const email = `fenetre-${tag}@interieur.test`;
    const id = randomUUID();
    await database.insert(users).values({ id, email, emailVerified: true });
    noteCreatingUser(endpoint, email);
    await database.insert(accounts).values({
      id: randomUUID(),
      accountId: `sub-fenetre-${tag}`,
      providerId: "google",
      issuer: "https://accounts.google.com",
      userId: id,
    });
    expect(await forgetUserCreatedByThisRequest(database, endpoint, id)).toBe(
      false,
    );
    expect(
      await database
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, id)),
    ).toEqual([{ id }]);

    // Sans compte, elle est bien retirée : c'est le cas de la connexion refusée seule.
    await database.delete(accounts).where(eq(accounts.userId, id));
    expect(await forgetUserCreatedByThisRequest(database, endpoint, id)).toBe(
      true,
    );
    expect(
      await database
        .select({ id: users.id })
        .from(users)
        .where(eq(users.id, id)),
    ).toEqual([]);
  });

  test(
    "sans SCIM, un compte en cours d'écriture pour cette personne fait attendre son retrait, qui le voit validé : la personne et le compte restent (revue de la PR 484)",
    async () => {
      /*
       * Le scénario de la revue, sans dépendre du hasard. Une transaction écrit un compte à la
       * personne et reste ouverte. Le retrait part sur une connexion nommée, et `pg_blocking_pids`
       * confirme qu'il attend ce compte. Puis la transaction valide. En une seule instruction, le
       * `not exists` lisait l'instantané d'avant l'attente : la personne partait, et son compte avec
       * elle (`ON DELETE CASCADE`).
       */
      const endpoint = { context: {} };
      const email = `course-${tag}@interieur.test`;
      const id = randomUUID();
      const accountRow = randomUUID();
      await database.insert(users).values({ id, email, emailVerified: true });
      noteCreatingUser(endpoint, email);

      const applicationName = `oubli_course_${tag}`;
      const named = new URL(testDatabaseUrl());
      named.searchParams.set("application_name", applicationName);
      const racing = createDatabase(named.toString(), { max: 1 });

      let release = () => {};
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let written = () => {};
      const accountWritten = new Promise<void>((resolve) => {
        written = resolve;
      });
      const writer = database.transaction(async (transaction) => {
        await transaction.insert(accounts).values({
          id: accountRow,
          accountId: `sub-course-${tag}`,
          providerId: "google",
          issuer: "https://accounts.google.com",
          userId: id,
        });
        written();
        await released;
      });
      let forgetting: Promise<boolean> | undefined;
      try {
        await accountWritten;
        let settled = false;
        forgetting = forgetUserCreatedByThisRequest(
          racing,
          endpoint,
          id,
        ).finally(() => {
          settled = true;
        });
        // Le retrait attend bien ce compte : Postgres le dit, pas une pause.
        expect(await waitUntilBlocked(applicationName, () => settled)).toBe(
          true,
        );
        release();
        await writer;
        expect(await forgetting).toBe(false);
        expect(
          await database
            .select({ id: users.id })
            .from(users)
            .where(eq(users.id, id)),
        ).toEqual([{ id }]);
        expect(
          await database
            .select({ id: accounts.id })
            .from(accounts)
            .where(eq(accounts.userId, id)),
        ).toEqual([{ id: accountRow }]);
      } finally {
        release();
        await writer.catch(() => {});
        await forgetting?.catch(() => {});
        await racing.$client.end({ timeout: 5 });
        await database.delete(users).where(eq(users.id, id));
      }
    },
    RACE_TEST_TIMEOUT_MS,
  );

  test("un administrateur enregistre au plus `SSO_PROVIDERS_LIMIT` fournisseurs, et le suivant est refusé par la phrase que l'écran d'administration reconnaît", async () => {
    const auth = auths.get("simple") as ReturnType<typeof createAuth>;
    /*
     * Le plugin compte les fournisseurs de la personne qui enregistre. Une personne neuve part de
     * zéro, quoi que les tests précédents aient laissé à l'administrateur : la limite se mesure
     * exactement. La garde qui réserve l'enregistrement aux administrateurs est celle de
     * l'application (`app.ts`), hors de ce test.
     */
    const { jar } = await browse(
      auth,
      { path: "/sign-in/social", body: { provider: "proconnect" } },
      proconnect,
      person("gaelle", "interieur.test"),
      "/callback/proconnect",
    );
    const call = (path: string, body: Record<string, unknown>) =>
      auth.handler(
        new Request(`${BASE}/api/auth${path}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: APP,
            cookie: jar.header(),
          },
          body: JSON.stringify(body),
        }),
      );
    const added: string[] = [];
    const register = (n: number) => {
      const id = `limite-${n}-${tag}`;
      return call("/sso/register", {
        providerId: id,
        issuer: `${BASE}/saml/${id}`,
        domain: `${id}.test`,
        samlConfig: {
          entryPoint: `https://${id}.test/sso`,
          cert: SAML_IDP.cert,
          idpMetadata: { entityID: `https://${id}.test/entite` },
        },
      });
    };
    try {
      for (let n = 0; n < SSO_PROVIDERS_LIMIT; n++) {
        const response = await register(n);
        expect(response.status).toBe(200);
        added.push(`limite-${n}-${tag}`);
      }
      const refused = await register(SSO_PROVIDERS_LIMIT);
      expect({
        status: refused.status,
        body: await refused.json(),
      }).toEqual({
        status: 403,
        body: { message: SSO_PROVIDERS_LIMIT_MESSAGE },
      });
    } finally {
      for (const providerId of added)
        await call("/sso/delete-provider", { providerId });
    }
  });
});
