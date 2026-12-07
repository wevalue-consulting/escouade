// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Spec 17 (« Cloisonnement entre services »), issue 11, question 17 (#633) : l'essai de la liste
 * d'adresses admises à la connexion (`SIGNIN_ALLOWED_EMAILS`), avec `TEST_DATABASE_URL`.
 *
 * A est du service « Finances », seul admis dans la liste avec l'administrateur. B est du service
 * « Ressources humaines », du même domaine, et le domaine est admis. Tous deux se connectent par le
 * même fournisseur d'identité, un faux ProConnect (`support/fake-proconnect.ts`).
 *
 * Chemins réels : Better Auth et ses crochets (`server/src/auth/index.ts`), le registre en base, la
 * liste des accès retirés (`people/store.ts`), et l'extension Recorder avec son garde
 * (`recorder/guard.ts`), câblés comme dans `index.ts`, à la manière de
 * `recorder-sign-out.integration.test.ts`. Un redémarrage est rejoué par une configuration relue
 * (`loadConfig`) et un serveur reconstruit sur la même base.
 *
 * L'essai de la spec fait relier l'extension avant la déconnexion. Or se déconnecter retire toutes
 * les extensions de la personne (`recorder-sign-out.integration.test.ts`) : un refus de l'extension
 * après coup ne dirait rien de la liste. L'extension est donc reliée depuis la session qui reste
 * ouverte, après la déconnexion de l'autre : seule la liste peut alors la refuser.
 *
 * Nommé à part de `cloisonnement-deux-services.integration.test.ts` (PR 615, #601, non fusionnée au
 * moment de l'écrire) : les deux fichiers se rejoignent quand l'un et l'autre sont dans `main`.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { RECORDER_EXTENSION_ID } from "@openbot/shared/recorder-extension";
import { SIGN_IN_REFUSAL_CODES } from "@openbot/shared/sign-in-refusals";
import { and, eq, like, sql } from "drizzle-orm";
import { createApp } from "../src/app";
import { createAuditStore } from "../src/audit";
import { createAuth } from "../src/auth";
import { createRoleRepository } from "../src/auth/guards";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import { auditEvents, revokedAccess, sessions, users } from "../src/db/schema";
import { createPeopleStore } from "../src/people/store";
import { createRecorderExtension } from "../src/recorder/wiring";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { SESSION_LIFETIME_MS, testEnvironment } from "./support/environment";
import {
  type FakeAgent,
  type FakeProConnect,
  startFakeProConnect,
} from "./support/fake-proconnect";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const tag = randomUUID().slice(0, 8);
const PROCONNECT_DOMAIN = `proconnect-cloison-${tag}.test`;
const CLIENT_ID = `client-${tag}`;
const CLIENT_SECRET = `secret-${tag}`;
const BASE = "http://127.0.0.1:7495";
const APP = "http://127.0.0.1:7496";
/** Le domaine du ministère : celui de A, de B et de l'administrateur, admis par la liste de domaines. */
const DOMAIN = `ministere-${tag}.test`;
const ADMIN = `admin@${DOMAIN}`;
const REFUSED_REASON = "email address not admitted by this deployment";

const agent = (name: string, siret: string): FakeAgent => ({
  sub: `sub-${name}-${tag}`,
  email: `${name}@${DOMAIN}`,
  given_name: name,
  usual_name: "Martin",
  siret,
  idp_id: "fi-ministere",
});
/** A, du service « Finances ». */
const financesA = agent("a-finances", "11000000000001");
/** B, du service « Ressources humaines », du même domaine. */
const rhB = agent("b-rh", "11000000000002");

/** La configuration lue au démarrage : `emails` absent, aucune liste d'adresses. */
const configWith = (emails?: string) =>
  loadConfig(
    testEnvironment({
      GOOGLE_OAUTH_CLIENT_ID: undefined,
      GOOGLE_OAUTH_CLIENT_SECRET: undefined,
      PROCONNECT_CLIENT_ID: CLIENT_ID,
      PROCONNECT_CLIENT_SECRET: CLIENT_SECRET,
      PROCONNECT_DOMAIN,
      BETTER_AUTH_URL: BASE,
      TRUSTED_ORIGINS: APP,
      INITIAL_ADMIN_EMAILS: ADMIN,
      SIGNIN_ALLOWED_EMAIL_DOMAINS: DOMAIN,
      SIGNIN_ALLOWED_EMAILS: emails,
    }),
  );

const auditStore = createAuditStore(database);
const roleRepository = createRoleRepository(database);
/** L'écran Personnes de l'administration, comme le câble `index.ts` : qui est retiré se lit ici. */
const people = createPeopleStore(database, [ADMIN]);

type Server = Awaited<ReturnType<typeof boot>>;

/**
 * Un serveur démarré sur cette configuration, câblé comme `index.ts` : l'authentification, puis
 * l'extension Recorder, que la fin d'une session atteint.
 */
async function boot(config: ReturnType<typeof loadConfig>) {
  const recorder = createRecorderExtension({
    config,
    database,
    organizationAuth: undefined,
    roleRepository,
    peopleStore: people,
    auditStore,
    sessionLifetimeMs: SESSION_LIFETIME_MS,
  });
  const auth = createAuth(
    config,
    database,
    (email) => people.isRevoked(email),
    auditStore,
    { signOutRecorders: (userId, ending) => recorder.signOut(userId, ending) },
  );
  await auth.$context;
  const args = new Array(createApp.length) as unknown as Parameters<
    typeof createApp
  >;
  args[0] = config;
  args[1] = auth as never;
  args[2] = roleRepository;
  args[12] = auditStore;
  args[33] = { recorder };
  return { auth, recorder, app: createApp(...args) };
}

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

let proconnect: FakeProConnect;
const realFetch = globalThis.fetch;

/**
 * Le navigateur clique sur ProConnect, la personne passe la mire, ProConnect la renvoie ici. Rend
 * le retour tel quel, et la page où il mène, avec le code d'un refus.
 */
async function signIn(server: Server, who: FakeAgent) {
  const jar = new Jar();
  const started = await server.auth.handler(
    new Request(`${BASE}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: APP },
      body: JSON.stringify({ provider: "proconnect", callbackURL: `${APP}/` }),
    }),
  );
  expect(started.status).toBe(200);
  jar.take(started);
  const { url } = (await started.json()) as { url: string };
  const authorization = new URL(url);
  const code = proconnect.authorize(
    who,
    authorization.searchParams.get("nonce") ?? "",
  );
  const back = await server.auth.handler(
    new Request(
      `${BASE}/api/auth/callback/proconnect?code=${encodeURIComponent(code)}&state=${encodeURIComponent(authorization.searchParams.get("state") ?? "")}`,
      { headers: { cookie: jar.header() } },
    ),
  );
  jar.take(back);
  const target = new URL(back.headers.get("location") ?? "", BASE);
  return {
    jar,
    status: back.status,
    page: `${target.origin}${target.pathname}`,
    error: target.searchParams.get("error"),
  };
}

const admitted = { status: 302, page: `${APP}/`, error: null };
const refusedByTheList = {
  status: 302,
  page: `${APP}/sign`,
  error: SIGN_IN_REFUSAL_CODES.emailAddressNotAdmitted,
};

/** La personne de cette session, ou rien : ce que voit l'application à chaque requête. */
async function sessionUser(server: Server, jar: Jar) {
  const response = await server.app.request(`${BASE}/api/auth/get-session`, {
    headers: { cookie: jar.header() },
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { user?: { email: string } } | null;
  return body?.user?.email ?? null;
}

async function signOut(server: Server, jar: Jar) {
  const response = await server.app.request(`${BASE}/api/auth/sign-out`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: APP,
      cookie: jar.header(),
    },
    body: JSON.stringify({ disableRedirect: true }),
  });
  expect(response.status).toBe(200);
}

/** Le navigateur relié à l'extension Recorder, comme l'extension se relie. */
async function connectRecorder(server: Server, userId: string) {
  const minted = await server.recorder.connections.mintCode(userId, "web");
  const made = await server.recorder.connections.exchange({
    code: minted?.code ?? "",
    label: "Firefox sur Linux",
    extensionId: RECORDER_EXTENSION_ID,
    installId: "a".repeat(32),
  });
  if (!made) throw new Error("l'extension est reliée");
  return made.token;
}

/** La requête suivante de l'extension : son statut, et la raison d'un refus. */
async function recorderAsks(server: Server, token: string) {
  const response = await server.app.request(`${BASE}/api/recorder/me`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const body = (await response.json().catch(() => ({}))) as {
    reason?: string;
  };
  return { status: response.status, reason: body.reason ?? null };
}

async function userIdOf(email: string) {
  const [row] = await database
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, email));
  return row?.id ?? null;
}

/** Les lignes `session.refused` de cette adresse, sans la date. */
const refusalsOf = (email: string) =>
  database
    .select({
      targetId: auditEvents.targetId,
      actorUserId: auditEvents.actorUserId,
      payload: auditEvents.payload,
    })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, "session.refused"),
        eq(sql<string>`${auditEvents.payload} ->> 'email'`, email),
      ),
    )
    .orderBy(auditEvents.createdAt);

beforeAll(async () => {
  proconnect = await startFakeProConnect({
    domain: PROCONNECT_DOMAIN,
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
  });
  // ProConnect à son adresse réelle, répondu ici ; rien d'autre ne sort. Installé avant le premier
  // `createAuth` : Better Auth lit la découverte dès qu'il s'initialise.
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request =
      input instanceof Request ? input : new Request(String(input), init);
    const answer = await proconnect.fetch(request);
    if (!answer)
      throw new Error(`sortie inattendue vers ${new URL(request.url).host}`);
    return answer;
  }) as typeof fetch;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  // Le registre ne s'efface pas : ses lignes restent, sous des adresses propres à ce passage.
  await database.delete(users).where(like(users.email, `%@${DOMAIN}`));
  await database
    .delete(revokedAccess)
    .where(like(revokedAccess.email, `%@${DOMAIN}`));
  await database.$client.end({ timeout: 5 });
});

describe("Escouade (#633) : sans liste d'adresses, rien ne change", () => {
  test("deux personnes du domaine se connectent, et l'extension de l'une répond", async () => {
    const server = await boot(configWith(undefined));
    const sansListeA = agent("sans-liste-a", "11000000000003");
    const sansListeB = agent("sans-liste-b", "11000000000004");

    const a = await signIn(server, sansListeA);
    const b = await signIn(server, sansListeB);
    expect({ status: a.status, page: a.page, error: a.error }).toEqual(
      admitted,
    );
    expect({ status: b.status, page: b.page, error: b.error }).toEqual(
      admitted,
    );
    expect(await sessionUser(server, b.jar)).toBe(sansListeB.email);

    const token = await connectRecorder(
      server,
      (await userIdOf(sansListeA.email)) ?? "",
    );
    expect(await recorderAsks(server, token)).toEqual({
      status: 200,
      reason: null,
    });
  });
});

describe("Escouade (#633) : l'essai à deux comptes de deux services, la liste d'adresses admises", () => {
  test("B n'est jamais admis ; A, admis puis retiré, ne se reconnecte plus, et son extension est refusée dès sa requête suivante", async () => {
    /* ---------- Premier démarrage : la liste nomme l'administrateur et A. */
    const first = await boot(configWith(`${ADMIN}, ${financesA.email}`));

    // B, du même domaine, par le même fournisseur : refusé, aucun compte, aucune session.
    const b = await signIn(first, rhB);
    expect({ status: b.status, page: b.page, error: b.error }).toEqual(
      refusedByTheList,
    );
    expect(await userIdOf(rhB.email)).toBeNull();
    expect(await sessionUser(first, b.jar)).toBeNull();
    expect(await refusalsOf(rhB.email)).toEqual([
      {
        targetId: null,
        actorUserId: null,
        payload: { email: rhB.email, reason: REFUSED_REASON },
      },
    ]);

    // A se connecte : une session qui restera ouverte (S1).
    const s1 = await signIn(first, financesA);
    expect({ status: s1.status, page: s1.page, error: s1.error }).toEqual(
      admitted,
    );
    const aId = await userIdOf(financesA.email);
    if (!aId) throw new Error("A a un compte");
    expect(await sessionUser(first, s1.jar)).toBe(financesA.email);

    // A se connecte ailleurs (S2), puis s'y déconnecte.
    const s2 = await signIn(first, financesA);
    expect(s2.status).toBe(302);
    await signOut(first, s2.jar);
    expect(await sessionUser(first, s2.jar)).toBeNull();

    // A relie l'extension Recorder depuis S1, restée ouverte.
    const recorder = await connectRecorder(first, aId);
    expect(await recorderAsks(first, recorder)).toEqual({
      status: 200,
      reason: null,
    });

    /* ---------- A est retiré de la liste, et le serveur redémarre. */
    const restarted = await boot(configWith(ADMIN));

    // L'extension est refusée dès sa requête suivante, par la liste seule : le même jeton répond
    // encore au serveur d'avant, qui nomme toujours A.
    expect(await recorderAsks(restarted, recorder)).toEqual({
      status: 401,
      reason: "removed",
    });
    expect(await recorderAsks(first, recorder)).toEqual({
      status: 200,
      reason: null,
    });

    // Sa connexion suivante est refusée par `session.create.before` (le compte existe déjà), et le
    // registre écrit `session.refused`.
    const again = await signIn(restarted, financesA);
    expect({
      status: again.status,
      page: again.page,
      error: again.error,
    }).toEqual(refusedByTheList);
    expect(await sessionUser(restarted, again.jar)).toBeNull();
    expect(await refusalsOf(financesA.email)).toEqual([
      {
        targetId: aId,
        actorUserId: aId,
        payload: { email: financesA.email, reason: REFUSED_REASON },
      },
    ]);

    // La session ouverte avant le retrait (S1) reste ouverte après le redémarrage.
    expect(await sessionUser(restarted, s1.jar)).toBe(financesA.email);

    // Le retrait de l'accès par un administrateur la ferme.
    await people.revoke(aId, `administrateur-${tag}`);
    expect(await sessionUser(restarted, s1.jar)).toBeNull();
    expect(
      await database
        .select({ id: sessions.id })
        .from(sessions)
        .where(eq(sessions.userId, aId)),
    ).toEqual([]);
    expect((await recorderAsks(restarted, recorder)).status).toBe(401);
  });
});
