// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, like } from "drizzle-orm";
import { SignJWT } from "jose";
import { createAuth } from "../src/auth";
import { DELAI_PHOTO_MS } from "../src/auth/photo-microsoft";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";
import { erreurDeFetch, HOTE_INTROUVABLE } from "./support/erreurs-reseau";

/**
 * Escouade (#2028) : la connexion par Microsoft Entra aboutit sans la photo de profil, que Microsoft
 * Graph soit injoignable, muet ou bavard sans fin. Le parcours est celui de l'application
 * (`/sign-in/social`, puis le retour sur `/callback/microsoft`), contre un Entra simulé. Graph passe
 * par un vrai serveur local : le silence et l'arrêt y sont ceux d'une vraie connexion.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const tag = randomUUID().slice(0, 8);
const TENANT = randomUUID();
const BASE = "http://127.0.0.1:7495";
const APP = "http://127.0.0.1:7496";
const JETON = `jeton-${tag}`;
const PHOTO = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const PHOTO_EN_LIGNE = `data:image/jpeg;base64,${Buffer.from(PHOTO).toString("base64")}`;

const auth = createAuth(
  loadConfig(
    testEnvironment({
      GOOGLE_OAUTH_CLIENT_ID: undefined,
      GOOGLE_OAUTH_CLIENT_SECRET: undefined,
      MICROSOFT_OAUTH_CLIENT_ID: randomUUID(),
      MICROSOFT_OAUTH_CLIENT_SECRET: "secret",
      MICROSOFT_OAUTH_TENANT_ID: TENANT,
      BETTER_AUTH_URL: BASE,
      TRUSTED_ORIGINS: APP,
    }),
  ),
  database,
);

type Graph =
  | "injoignable"
  | "muet"
  | "corps-muet"
  | "sans-fin"
  | "absente"
  | "photo";
let graph: Graph = "photo";
let personne = "";
const photosDemandees: (string | null)[] = [];
const sansFin = () =>
  new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(new Uint8Array(64 * 1024));
    },
  });
const fauxGraph = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 0,
  fetch(request) {
    photosDemandees.push(request.headers.get("authorization"));
    if (graph === "muet") return new Promise<Response>(() => undefined);
    if (graph === "corps-muet")
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(PHOTO);
          },
        }),
      );
    if (graph === "sans-fin") return new Response(sansFin());
    if (graph === "absente") return new Response("{}", { status: 404 });
    return new Response(PHOTO);
  },
});

const reel = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.host === "graph.microsoft.com") {
      if (graph === "injoignable") throw erreurDeFetch(HOTE_INTROUVABLE);
      return reel(new URL(url.pathname, fauxGraph.url), init);
    }
    if (url.host === "login.microsoftonline.com") {
      const email = `${personne}-${tag}@photo.test`;
      return Response.json({
        access_token: JETON,
        token_type: "Bearer",
        expires_in: 3600,
        id_token: await new SignJWT({
          oid: `oid-${personne}-${tag}`,
          tid: TENANT,
          email,
          email_verified: true,
          name: personne,
        })
          .setProtectedHeader({ alg: "HS256" })
          .setIssuer(`https://login.microsoftonline.com/${TENANT}/v2.0`)
          .setSubject(`sub-${personne}`)
          .setIssuedAt()
          .sign(new Uint8Array(32)),
      });
    }
    return reel(input, init);
  }) as unknown as typeof fetch;
});

const journal = spyOn(console, "error");
afterEach(() => {
  journal.mockClear();
  photosDemandees.length = 0;
});
afterAll(async () => {
  globalThis.fetch = reel;
  journal.mockRestore();
  await fauxGraph.stop(true);
  await database.delete(users).where(like(users.email, `%-${tag}@photo.test`));
  await database.$client.end({ timeout: 5 });
});

const cookies = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((ligne) => ligne.split(";")[0])
    .join("; ");

/** Une connexion entière ; rend la photo gardée et le temps du retour. */
async function connecter(nom: string, etat: Graph) {
  personne = nom;
  graph = etat;
  const depart = await auth.handler(
    new Request(`${BASE}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: APP },
      body: JSON.stringify({ provider: "microsoft", callbackURL: `${APP}/` }),
    }),
  );
  expect(depart.status).toBe(200);
  const { url } = (await depart.json()) as { url: string };
  const state = new URL(url).searchParams.get("state") ?? "";
  const debut = performance.now();
  const retour = await auth.handler(
    new Request(
      `${BASE}/api/auth/callback/microsoft?code=code&state=${encodeURIComponent(state)}`,
      { headers: { cookie: cookies(depart) } },
    ),
  );
  const duree = performance.now() - debut;
  expect(retour.status).toBe(302);
  expect(retour.headers.get("location")).toBe(`${APP}/`);
  // Connectée : la session est ouverte.
  const session = await auth.api.getSession({
    headers: new Headers({ cookie: cookies(retour) }),
  });
  expect(session?.user.email).toBe(`${nom}-${tag}@photo.test`);
  const [ligne] = await database
    .select({ image: users.image })
    .from(users)
    .where(eq(users.email, `${nom}-${tag}@photo.test`));
  return { image: ligne?.image ?? null, duree };
}

/** Les lignes du journal sur la photo, sans rien de la personne ni de son jeton. */
function lignesPhoto() {
  const ecrit = journal.mock.calls.map(([ligne]) => String(ligne));
  for (const ligne of ecrit) {
    expect(ligne).not.toContain(tag);
    expect(ligne).not.toContain(JETON);
  }
  return ecrit.filter((ligne) => ligne.includes("microsoft-photo-unavailable"));
}

test("Microsoft Graph injoignable : la personne entre, sans photo, et le journal le dit sans la nommer", async () => {
  expect((await connecter("ines", "injoignable")).image).toBeNull();
  expect(lignesPhoto()).toHaveLength(1);
  // La fois suivante aussi, sur un compte qui existe déjà.
  await connecter("ines", "injoignable");
});

test(
  "Microsoft Graph muet, avant sa réponse ou au milieu : la personne entre après un délai borné",
  async () => {
    for (const [nom, etat] of [
      ["marc", "muet"],
      ["lea", "corps-muet"],
    ] as const) {
      const { image, duree } = await connecter(nom, etat);
      expect(image).toBeNull();
      expect(duree).toBeGreaterThan(DELAI_PHOTO_MS / 2);
    }
    expect(lignesPhoto()).toHaveLength(2);
  },
  DELAI_PHOTO_MS * 10,
);

test("sans photo chez Microsoft, ou avec une réponse sans fin : la personne entre, et rien au journal", async () => {
  expect((await connecter("paul", "absente")).image).toBeNull();
  expect((await connecter("zoe", "sans-fin")).image).toBeNull();
  expect(lignesPhoto()).toHaveLength(0);
});

test("la photo que Microsoft rend est gardée, demandée avec le jeton de la personne", async () => {
  expect((await connecter("nour", "photo")).image).toBe(PHOTO_EN_LIGNE);
  expect(photosDemandees).toEqual([`Bearer ${JETON}`]);
});
