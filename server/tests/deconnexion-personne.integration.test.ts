// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  auditEvents,
  credentials,
  mcpServers,
  mcpUserCredentials,
  users,
} from "../src/db/schema";
import { disconnectRevocation } from "../src/plugins/account-check";
import { catalogueEntry } from "../src/plugins/catalogue";
import { exchangeRefreshTokenOverHttp } from "../src/plugins/plugin-store/model";
import { createPluginRoutes } from "../src/plugins/routes";
import { createPluginStore } from "../src/plugins/store";
import { ouvrirGoogleDriveEtNotion } from "./support/applications-ouvertes";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { startFakeLaSuite } from "./support/fake-lasuite";

// Escouade (#205) : Google Drive et Notion ne sont offerts que nommés dans OPENBOT_CATALOGUE_APPS.
ouvrirGoogleDriveEtNotion();

/**
 * #75 et #341 : une personne déconnecte elle-même son compte d'un connecteur OAuth personnel, par la
 * route `DELETE /api/plugins/connections/:id`. Le jeton est révoqué chez le fournisseur quand il le
 * permet, puis effacé du coffre, et le registre l'inscrit avec la personne pour auteur.
 *
 * Les règles du pilote, chacune tenue par un test :
 * - la route ne retire que le compte de la personne qui l'appelle, jamais celui d'une autre ;
 * - la révocation ne bloque jamais la déconnexion : un refus, un délai dépassé ou un fournisseur
 *   injoignable effacent quand même le jeton, et s'inscrivent au registre ; l'appel est borné ;
 * - Notion est révoqué à la déconnexion (la réserve de #364 ne vaut qu'à la reconnexion) ;
 * - Microsoft 365 n'a rien à révoquer ;
 * - le registre ne porte ni jeton, ni secret, ni adresse de révocation.
 *
 * Ce qui est réel : les routes, le magasin, le coffre chiffré, le registre, l'appel de révocation
 * jusqu'à `fetch`, et pour Docs un faux fournisseur d'identité qui oublie les jetons qu'on révoque.
 * Ce qui est simulé : Google et Notion, par `fetch`, qui note chaque demande et répond ce que le test
 * pose. Rien ne part du poste : toute autre adresse fait échouer l'appel.
 *
 * Ce fichier ajoute puis retire Docs, Google Drive, Notion et Microsoft 365 : il veut une base où ils
 * ne sont pas déjà installés, ce qui est le cas de chaque part de la CI et d'une base de test neuve.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const ENCRYPTION_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const suite = randomUUID().slice(0, 8);
const ADMIN = `deco_admin_${suite}`;
const aliceId = `deco_alice_${suite}`;
const brunoId = `deco_bruno_${suite}`;
const carlaId = `deco_carla_${suite}`;
const danId = `deco_dan_${suite}`;
const emmaId = `deco_emma_${suite}`;
const fannyId = `deco_fanny_${suite}`;
const ginaId = `deco_gina_${suite}`;
const hugoId = `deco_hugo_${suite}`;
const ivyId = `deco_ivy_${suite}`;
const julesId = `deco_jules_${suite}`;
const kimId = `deco_kim_${suite}`;
const lenaId = `deco_lena_${suite}`;
const miaId = `deco_mia_${suite}`;
const noaId = `deco_noa_${suite}`;
const people = [
  aliceId,
  brunoId,
  carlaId,
  danId,
  emmaId,
  fannyId,
  ginaId,
  hugoId,
  ivyId,
  julesId,
  kimId,
  lenaId,
  miaId,
  noaId,
];
const SERVERS = [
  "google-drive",
  "notion",
  "microsoft-365",
  "lasuite-docs",
  "lasuite-drive",
] as const;
/** Docs et Fichiers : leurs jetons viennent du faux fournisseur d'identité. */
const LA_SUITE: readonly string[] = ["lasuite-docs", "lasuite-drive"];
const GOOGLE_REVOKE = "https://oauth2.googleapis.com/revoke";
const NOTION_REVOKE = "https://mcp.notion.com/token";
/** Le client de Notion : enregistré par Escouade lui-même (RFC 7591), sans secret. */
const NOTION_CLIENT = { clientId: `notion-deco-${suite}`, clientSecret: "" };
/** Le client de Docs et de Fichiers, chez le fournisseur d'identité, avec son secret. */
const DOCS_CLIENT = {
  clientId: `escouade-deco-${suite}`,
  clientSecret: `secret-deco-${suite}`,
};

const fake = startFakeLaSuite({ documents: [] });
const realFetch = globalThis.fetch;

const store = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore: createAuditStore(database),
  credentials: createCredentialStore(database),
  encryptionKey: ENCRYPTION_KEY,
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
  exchangeRefreshToken: exchangeRefreshTokenOverHttp,
});

type Sent = {
  url: string;
  form: Record<string, string>;
  bounded: boolean;
  redirect: RequestRedirect | undefined;
};
/** Ce que Google et Notion ont reçu. */
const sent: Sent[] = [];
/** Comment Google et Notion répondent : un statut, ou une façon d'échouer. */
let answer: number | (() => Promise<never>) = 200;

/** Appelé quand le faux fournisseur d'identité a répondu à une révocation, s'il est posé. */
let afterLaSuiteRevocation: (() => void) | null = null;

/** Les jetons de rafraîchissement remis à chacun, tels que le coffre les détient. */
const issued = new Map<string, string>();

/** `session` : la session SSO du faux fournisseur d'identité où Docs ou Fichiers a été connecté. */
async function connect(serverId: string, userId: string, session?: string) {
  const refreshToken = LA_SUITE.includes(serverId)
    ? fake.issueRefreshToken(userId, session)
    : `rt-${serverId}-${userId}`;
  issued.set(`${serverId}/${userId}`, refreshToken);
  await store.recordConnection({
    serverId,
    userId,
    refreshToken,
    scope: "",
  });
}

const tokenOf = (serverId: string, userId: string) =>
  issued.get(`${serverId}/${userId}`) ?? "";

const sentFor = (serverId: string, userId: string) =>
  sent.filter((request) => request.form.token === tokenOf(serverId, userId));

/** Les routes, avec `userId` pour personne connectée : la seule façon de dire qui appelle. */
function routesAs(userId: string) {
  const session: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", {
      id: userId,
      email: `${userId}@example.test`,
      role: "user",
    } as never);
    await next();
  };
  return new Hono().route(
    "/api/plugins",
    createPluginRoutes(store, session, async () => true),
  );
}

async function disconnect(
  userId: string,
  serverId: string,
  init: { query?: string; body?: unknown } = {},
) {
  return routesAs(userId).request(
    `/api/plugins/connections/${serverId}${init.query ?? ""}`,
    {
      method: "DELETE",
      ...(init.body === undefined
        ? {}
        : {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(init.body),
          }),
    },
  );
}

async function liveVaultRows(serverId: string, userId: string) {
  return database
    .select({ id: credentials.id })
    .from(credentials)
    .where(
      and(
        eq(credentials.kind, "mcp_user_token"),
        eq(credentials.provider, serverId),
        eq(credentials.keyId, userId),
        isNull(credentials.revokedAt),
      ),
    );
}

async function pointers(serverId: string, userId: string) {
  return database
    .select({ credentialId: mcpUserCredentials.credentialId })
    .from(mcpUserCredentials)
    .where(
      and(
        eq(mcpUserCredentials.serverId, serverId),
        eq(mcpUserCredentials.userId, userId),
      ),
    );
}

async function disconnectionsOf(userId: string, serverId: string) {
  return database
    .select({
      actorUserId: auditEvents.actorUserId,
      payload: auditEvents.payload,
    })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, "mcp.account_disconnected"),
        eq(auditEvents.targetId, serverId),
        eq(sql<string>`${auditEvents.payload} ->> 'owner'`, userId),
      ),
    );
}

/** Ce qu'il reste à la personne à ce connecteur : rien dans le coffre, rien qui le désigne. */
async function expectNothingHeld(serverId: string, userId: string) {
  expect(await liveVaultRows(serverId, userId)).toEqual([]);
  expect(await pointers(serverId, userId)).toEqual([]);
}

const environmentBefore: Record<string, string | undefined> = {};

beforeAll(async () => {
  const configuration = {
    ...fake.environment(),
    // Fichiers sur l'origine du faux : seule sa configuration compte ici, pas son API.
    LASUITE_DRIVE_URL: fake.docsOrigin,
    LASUITE_OIDC_REVOCATION_URL: fake.revocationUrl,
  };
  for (const [key, value] of Object.entries(configuration)) {
    environmentBefore[key] = process.env[key];
    process.env[key] = value;
  }

  const existing = await database
    .select({ id: mcpServers.id })
    .from(mcpServers)
    .where(inArray(mcpServers.id, [...SERVERS]));
  if (existing.length > 0) {
    throw new Error(
      `${existing.map((row) => row.id).join(", ")} déjà installé sur cette base de test : ce fichier retire ces connecteurs, il veut une base où ils ne le sont pas.`,
    );
  }
  for (const id of [...people, ADMIN]) {
    await database
      .insert(users)
      .values({
        id,
        email: `${id}@example.test`,
        name: id,
        emailVerified: true,
      })
      .onConflictDoNothing();
  }
  await database.insert(mcpServers).values([
    {
      id: "google-drive",
      title: "Google Drive",
      vendor: "Google",
      url: "https://www.googleapis.com/drive/v3",
      provenance: "first-party",
    },
    {
      id: "notion",
      title: "Notion",
      vendor: "Notion",
      url: "https://mcp.notion.com/mcp",
      provenance: "first-party",
    },
    {
      id: "microsoft-365",
      title: "Microsoft 365",
      vendor: "Microsoft",
      url: "https://graph.microsoft.com/v1.0",
      provenance: "first-party",
    },
    {
      id: "lasuite-docs",
      title: "Docs",
      vendor: "La Suite numérique",
      url: "https://docs.ailleurs.example/external_api/v1.0",
      provenance: "first-party",
    },
    {
      id: "lasuite-drive",
      title: "Fichiers",
      vendor: "La Suite numérique",
      url: "https://fichiers.ailleurs.example/external_api/v1.0",
      provenance: "first-party",
    },
  ]);
  await store.registerOAuthClient({
    serverId: "notion",
    client: NOTION_CLIENT,
    by: ADMIN,
  });
  for (const serverId of LA_SUITE) {
    await store.registerOAuthClient({
      serverId,
      client: DOCS_CLIENT,
      by: ADMIN,
    });
  }

  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    /*
     * Le faux fournisseur d'identité de Docs est un vrai serveur, sur ce poste : son point de
     * révocation, et son point de jetons, où #464 éprouve l'autre connecteur de La Suite.
     */
    if (url.startsWith(fake.revocationUrl) || url.startsWith(fake.tokenUrl)) {
      const response = await realFetch(input as string, init);
      if (url.startsWith(fake.revocationUrl)) afterLaSuiteRevocation?.();
      return response;
    }
    if (url !== GOOGLE_REVOKE && url !== NOTION_REVOKE) {
      throw new Error(`Appel inattendu vers ${url}`);
    }
    sent.push({
      url,
      form: Object.fromEntries(new URLSearchParams(String(init?.body ?? ""))),
      bounded: init?.signal instanceof AbortSignal,
      redirect: init?.redirect,
    });
    if (typeof answer === "function") return answer();
    return new Response(null, { status: answer });
  }) as unknown as typeof fetch;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  for (const [key, value] of Object.entries(environmentBefore)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await database
    .delete(mcpUserCredentials)
    .where(inArray(mcpUserCredentials.userId, people));
  await database
    .update(mcpServers)
    .set({ credentialId: null })
    .where(inArray(mcpServers.id, [...SERVERS]));
  await database.delete(credentials).where(
    sql`(${credentials.kind} = 'mcp_user_token' AND ${inArray(credentials.keyId, people)})
        OR (${credentials.kind} = 'mcp_oauth_client'
            AND ${inArray(credentials.provider, ["notion", ...LA_SUITE])}
            AND ${credentials.metadata} ->> 'clientId'
              IN (${NOTION_CLIENT.clientId}, ${DOCS_CLIENT.clientId}))`,
  );
  await database.delete(mcpServers).where(inArray(mcpServers.id, [...SERVERS]));
  await database.delete(users).where(inArray(users.id, [...people, ADMIN]));
  await database.$client.close();
  fake.stop();
});

describe("la route ne retire que le compte de la personne qui l'appelle", () => {
  test("Alice se déconnecte de Google Drive : Bruno garde le sien, et Alice garde Notion", async () => {
    await connect("google-drive", aliceId);
    await connect("google-drive", brunoId);
    await connect("notion", aliceId);

    // Bruno nommé dans l'adresse et dans le corps : ni l'un ni l'autre n'est lu.
    const response = await disconnect(aliceId, "google-drive", {
      query: `?userId=${brunoId}&owner=${brunoId}`,
      body: { userId: brunoId, owner: brunoId },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      vendorRevocationRequested: true,
      disconnect: "revoked",
    });
    // Le jeton d'Alice seul est parti chez Google, et seul (ni indice, ni client, ni secret).
    expect(sentFor("google-drive", aliceId)).toEqual([
      {
        url: GOOGLE_REVOKE,
        form: { token: tokenOf("google-drive", aliceId) },
        bounded: true,
        redirect: "manual",
      },
    ]);
    expect(sentFor("google-drive", brunoId)).toEqual([]);
    await expectNothingHeld("google-drive", aliceId);

    // Bruno : son jeton vit au coffre, sa connexion est là, aucune ligne au registre.
    expect(await liveVaultRows("google-drive", brunoId)).toHaveLength(1);
    expect(await pointers("google-drive", brunoId)).toHaveLength(1);
    expect(await disconnectionsOf(brunoId, "google-drive")).toEqual([]);
    // Alice garde son autre connexion : la déconnexion est bornée au connecteur.
    expect(await liveVaultRows("notion", aliceId)).toHaveLength(1);
    expect(await pointers("notion", aliceId)).toHaveLength(1);

    // Le registre : Alice pour auteur et pour propriétaire, la raison propre à la personne.
    expect(await disconnectionsOf(aliceId, "google-drive")).toEqual([
      {
        actorUserId: aliceId,
        payload: {
          actor: aliceId,
          server: "google-drive",
          owner: aliceId,
          reason: "self",
          vendorRevocationRequested: true,
        },
      },
    ]);
  });

  test("Bruno ne peut pas retirer le compte Notion d'Alice : il n'en a pas, et rien ne bouge", async () => {
    const before = sent.length;

    const response = await disconnect(brunoId, "notion", {
      query: `?userId=${aliceId}`,
      body: { userId: aliceId },
    });

    expect(response.status).toBe(404);
    expect(sent).toHaveLength(before);
    expect(await liveVaultRows("notion", aliceId)).toHaveLength(1);
    expect(await pointers("notion", aliceId)).toHaveLength(1);
    expect(await disconnectionsOf(aliceId, "notion")).toEqual([]);
    expect(await disconnectionsOf(brunoId, "notion")).toEqual([]);
  });
});

describe("ce que chaque fournisseur reçoit", () => {
  test("Notion est révoqué à la déconnexion : le jeton, son indice et le client", async () => {
    const response = await disconnect(aliceId, "notion");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      vendorRevocationRequested: true,
      disconnect: "revoked",
    });
    expect(sentFor("notion", aliceId)).toEqual([
      {
        url: NOTION_REVOKE,
        form: {
          token: tokenOf("notion", aliceId),
          token_type_hint: "refresh_token",
          client_id: NOTION_CLIENT.clientId,
        },
        bounded: true,
        redirect: "manual",
      },
    ]);
    await expectNothingHeld("notion", aliceId);
    const [row] = await disconnectionsOf(aliceId, "notion");
    expect(row?.payload).toMatchObject({
      reason: "self",
      vendorRevocationRequested: true,
    });
  });

  test("Microsoft 365 : rien ne part, le jeton est effacé, et ce n'est pas un échec", async () => {
    await connect("microsoft-365", carlaId);
    const before = sent.length;

    const response = await disconnect(carlaId, "microsoft-365");

    expect(response.status).toBe(200);
    // La page dit à la personne de retirer son consentement chez Microsoft (« Mes applications »).
    expect(await response.json()).toEqual({
      vendorRevocationRequested: false,
      disconnect: "consent_page",
    });
    expect(sent).toHaveLength(before);
    await expectNothingHeld("microsoft-365", carlaId);
    const [row] = await disconnectionsOf(carlaId, "microsoft-365");
    expect(row?.payload).toEqual({
      actor: carlaId,
      server: "microsoft-365",
      owner: carlaId,
      reason: "self",
      vendorRevocationRequested: false,
    });
  });

  test("Docs : révoqué chez le faux fournisseur d'identité, qui ne le renouvelle plus", async () => {
    await connect("lasuite-docs", danId);
    expect(fake.refreshTokenLive(tokenOf("lasuite-docs", danId))).toBe(true);

    const response = await disconnect(danId, "lasuite-docs");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      vendorRevocationRequested: true,
      disconnect: "revoked_session",
    });
    const requests = fake.revocationRequests.filter(
      (form) => form.get("token") === tokenOf("lasuite-docs", danId),
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.get("token_type_hint")).toBe("refresh_token");
    expect(requests[0]?.get("client_id")).toBe(DOCS_CLIENT.clientId);
    expect(requests[0]?.get("client_secret")).toBe(DOCS_CLIENT.clientSecret);
    expect(fake.refreshTokenLive(tokenOf("lasuite-docs", danId))).toBe(false);
    await expectNothingHeld("lasuite-docs", danId);
    const [row] = await disconnectionsOf(danId, "lasuite-docs");
    expect(row).toEqual({
      actorUserId: danId,
      payload: {
        actor: danId,
        server: "lasuite-docs",
        owner: danId,
        reason: "self",
        vendorRevocationRequested: true,
      },
    });
  });

  test("Fichiers : révoqué de même chez le fournisseur d'identité", async () => {
    await connect("lasuite-drive", danId);

    const response = await disconnect(danId, "lasuite-drive");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      vendorRevocationRequested: true,
      disconnect: "revoked_session",
    });
    const requests = fake.revocationRequests.filter(
      (form) => form.get("token") === tokenOf("lasuite-drive", danId),
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.get("client_id")).toBe(DOCS_CLIENT.clientId);
    expect(fake.refreshTokenLive(tokenOf("lasuite-drive", danId))).toBe(false);
    await expectNothingHeld("lasuite-drive", danId);
    const [row] = await disconnectionsOf(danId, "lasuite-drive");
    expect(row?.payload).toMatchObject({
      reason: "self",
      vendorRevocationRequested: true,
    });
  });

  test("Docs sans LASUITE_OIDC_REVOCATION_URL : rien ne part, le jeton est effacé d'Escouade", async () => {
    await connect("lasuite-docs", emmaId);
    const before = fake.revocationRequests.length;
    const revocationUrl = process.env.LASUITE_OIDC_REVOCATION_URL;
    delete process.env.LASUITE_OIDC_REVOCATION_URL;
    let response: Response;
    try {
      response = await disconnect(emmaId, "lasuite-docs");
    } finally {
      process.env.LASUITE_OIDC_REVOCATION_URL = revocationUrl;
    }

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      vendorRevocationRequested: false,
      disconnect: "expires",
    });
    expect(fake.revocationRequests).toHaveLength(before);
    // Effacé d'Escouade, il vit encore chez le fournisseur jusqu'à son expiration.
    expect(fake.refreshTokenLive(tokenOf("lasuite-docs", emmaId))).toBe(true);
    await expectNothingHeld("lasuite-docs", emmaId);
    const [row] = await disconnectionsOf(emmaId, "lasuite-docs");
    expect(row?.payload).toMatchObject({ vendorRevocationRequested: false });
    expect(row?.payload).not.toHaveProperty("revocationFailure");
  });
});

describe("#464, point 5 : Docs et Fichiers connectés depuis la même session", () => {
  test("la déconnexion de Docs fait tomber Fichiers chez Keycloak : Escouade le voit, et le dit", async () => {
    await connect("lasuite-docs", ivyId, "sso-ivy");
    await connect("lasuite-drive", ivyId, "sso-ivy");

    const response = await disconnect(ivyId, "lasuite-docs");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      vendorRevocationRequested: true,
      disconnect: "revoked_session",
      alsoEnded: [{ key: "lasuite-drive", title: "Fichiers" }],
    });
    // Le faux fournisseur a retiré la session : Fichiers ne se renouvelle plus.
    expect(fake.refreshTokenLive(tokenOf("lasuite-drive", ivyId))).toBe(false);
    // Fichiers n'est plus affiché connecté : son jeton est révoqué au coffre, sa ligne dit retiré.
    expect(await liveVaultRows("lasuite-drive", ivyId)).toEqual([]);
    const listed = await store.connectionsFor(ivyId);
    expect(
      listed.find((connection) => connection.serverId === "lasuite-drive"),
    ).toMatchObject({ revoked: true });
    const [row] = await disconnectionsOf(ivyId, "lasuite-docs");
    expect(row?.payload).toMatchObject({
      reason: "self",
      vendorRevocationRequested: true,
      sessionSiblingsEnded: ["lasuite-drive"],
    });
  });

  test("depuis deux sessions, Fichiers reste connecté, et rien n'est dit de plus", async () => {
    await connect("lasuite-docs", julesId, "sso-jules-1");
    await connect("lasuite-drive", julesId, "sso-jules-2");

    const response = await disconnect(julesId, "lasuite-docs");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      vendorRevocationRequested: true,
      disconnect: "revoked_session",
    });
    // Éprouvé, il a répondu : son jeton a tourné, et la connexion tient.
    expect(await liveVaultRows("lasuite-drive", julesId)).toHaveLength(1);
    const [row] = await disconnectionsOf(julesId, "lasuite-docs");
    expect(row?.payload).not.toHaveProperty("sessionSiblingsEnded");
  });

  test("sans révocation acceptée, Fichiers n'est pas éprouvé", async () => {
    await connect("lasuite-docs", kimId, "sso-kim");
    await connect("lasuite-drive", kimId, "sso-kim");
    const tokenRequests = fake.tokenRequests.length;
    fake.failRevocationWith(503);
    let response: Response;
    try {
      response = await disconnect(kimId, "lasuite-docs");
    } finally {
      fake.failRevocationWith(null);
    }

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      vendorRevocationRequested: false,
      revocationFailure: "status_503",
      disconnect: "revoked_session",
    });
    expect(fake.tokenRequests).toHaveLength(tokenRequests);
    expect(await liveVaultRows("lasuite-drive", kimId)).toHaveLength(1);
  });

  /*
   * Revue de la PR 474 : l'épreuve vient après la validation du coffre et avant le registre. Une
   * lecture du coffre qui y échoue ne doit ni faire répondre « appuyez de nouveau » à une déconnexion
   * déjà faite, ni empêcher le registre de l'inscrire.
   */
  test("un coffre illisible à l'épreuve de Fichiers : la déconnexion de Docs tient, et le registre l'inscrit", async () => {
    await connect("lasuite-docs", lenaId, "sso-lena");
    await connect("lasuite-drive", lenaId, "sso-lena");
    const select = database.select.bind(database);
    let armed = false;
    let refused = 0;
    // La première lecture après la révocation acceptée, celle de l'épreuve, échoue ; une seule.
    const reads = spyOn(database, "select").mockImplementation(((
      ...args: Parameters<typeof select>
    ) => {
      if (armed) {
        armed = false;
        refused += 1;
        throw new Error("le coffre ne répond pas");
      }
      return select(...args);
    }) as never);
    const warned = spyOn(console, "warn").mockImplementation(() => {});
    const errored = spyOn(console, "error").mockImplementation(() => {});
    afterLaSuiteRevocation = () => {
      armed = true;
    };
    let response: Response;
    let logged: string;
    try {
      response = await disconnect(lenaId, "lasuite-docs");
    } finally {
      afterLaSuiteRevocation = null;
      reads.mockRestore();
      logged = JSON.stringify([...warned.mock.calls, ...errored.mock.calls]);
      warned.mockRestore();
      errored.mockRestore();
    }

    expect(refused).toBe(1);
    expect(response.status).toBe(200);
    // Rien n'est dit de Fichiers : l'épreuve n'a rien pu lire.
    expect(await response.json()).toEqual({
      vendorRevocationRequested: true,
      disconnect: "revoked_session",
    });
    await expectNothingHeld("lasuite-docs", lenaId);
    const [row] = await disconnectionsOf(lenaId, "lasuite-docs");
    expect(row?.payload).toMatchObject({
      reason: "self",
      vendorRevocationRequested: true,
    });
    expect(row?.payload).not.toHaveProperty("sessionSiblingsEnded");
    // Le journal dit que l'épreuve n'a pas eu lieu, sans jeton, secret ni adresse.
    expect(logged).toContain("oauth-session-sibling-unchecked");
    expect(logged).not.toContain("oauth-disconnect-failed");
    expect(logged).not.toContain(tokenOf("lasuite-docs", lenaId));
    expect(logged).not.toContain(tokenOf("lasuite-drive", lenaId));
    expect(logged).not.toContain(DOCS_CLIENT.clientSecret);
    expect(logged).not.toContain(fake.revocationUrl);
    expect(logged).not.toContain("127.0.0.1");
  });
});

/*
 * Escouade (#522, point 3) : la révocation par un administrateur (Identifiants › Révoquer) éprouve
 * l'autre connecteur de La Suite de la personne, comme sa propre déconnexion depuis #464.
 */
describe("#522, point 3 : un administrateur révoque Docs, connecté avec Fichiers", () => {
  async function adminRevokes(serverId: string, userId: string) {
    const [live] = await liveVaultRows(serverId, userId);
    const credentialId = live?.id ?? "";
    const outcome = await store.revokePersonTokenAsAdmin({
      credentialId,
      actorUserId: ADMIN,
    });
    const rows = await database
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, "credential.revoked"),
          eq(auditEvents.targetId, credentialId),
        ),
      );
    return { outcome, rows };
  }

  test("depuis la même session, Fichiers tombe avec : Escouade l'éprouve, et le dit", async () => {
    await connect("lasuite-docs", miaId, "sso-mia");
    await connect("lasuite-drive", miaId, "sso-mia");

    const { outcome, rows } = await adminRevokes("lasuite-docs", miaId);

    expect(outcome).toMatchObject({
      vendorRevocationRequested: true,
      disconnect: "revoked_session",
      alsoEnded: [{ key: "lasuite-drive", title: "Fichiers" }],
    });
    // Le faux fournisseur a retiré la session : Fichiers ne se renouvelle plus.
    expect(fake.refreshTokenLive(tokenOf("lasuite-drive", miaId))).toBe(false);
    // Éprouvé, il est révoqué au coffre : sa page le dit retiré.
    expect(await liveVaultRows("lasuite-drive", miaId)).toEqual([]);
    const listed = await store.connectionsFor(miaId);
    expect(
      listed.find((connection) => connection.serverId === "lasuite-drive"),
    ).toMatchObject({ revoked: true });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.payload).toMatchObject({
      owner: miaId,
      server: "lasuite-docs",
      vendorRevocationRequested: true,
      sessionSiblingsEnded: ["lasuite-drive"],
    });
  });

  test("depuis deux sessions, Fichiers reste connecté, et rien n'est dit de plus", async () => {
    await connect("lasuite-docs", noaId, "sso-noa-1");
    await connect("lasuite-drive", noaId, "sso-noa-2");

    const { outcome, rows } = await adminRevokes("lasuite-docs", noaId);

    expect(outcome).toMatchObject({
      vendorRevocationRequested: true,
      disconnect: "revoked_session",
    });
    expect(outcome).not.toHaveProperty("alsoEnded");
    // Éprouvé, il a répondu : son jeton a tourné, et la connexion tient.
    expect(await liveVaultRows("lasuite-drive", noaId)).toHaveLength(1);
    expect(rows[0]?.payload).not.toHaveProperty("sessionSiblingsEnded");
  });
});

describe("la révocation ne bloque jamais la déconnexion", () => {
  /** Déconnecte `userId` de `serverId` pendant que le fournisseur répond `failure`. */
  async function disconnectWhile(
    failure: number | (() => Promise<never>),
    serverId: string,
    userId: string,
  ) {
    await connect(serverId, userId);
    answer = failure;
    try {
      return await disconnect(userId, serverId);
    } finally {
      answer = 200;
    }
  }

  test("un refus (503) : le jeton est effacé quand même, et le registre dit l'échec", async () => {
    const response = await disconnectWhile(503, "google-drive", fannyId);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      vendorRevocationRequested: false,
      revocationFailure: "status_503",
      disconnect: "revoked",
    });
    expect(sentFor("google-drive", fannyId)).toHaveLength(1);
    await expectNothingHeld("google-drive", fannyId);
    const [row] = await disconnectionsOf(fannyId, "google-drive");
    expect(row?.payload).toMatchObject({
      reason: "self",
      vendorRevocationRequested: false,
      revocationFailure: "status_503",
    });
  });

  test("un fournisseur muet jusqu'au délai : timeout, le jeton est effacé quand même", async () => {
    // La raison d'un vrai `AbortSignal.timeout` échu, sans attendre les 10 s de la porte : que la
    // porte borne l'appel, c'est le `signal` que chaque demande porte (`bounded`).
    const expired = AbortSignal.timeout(1);
    await new Promise((resolve) =>
      expired.addEventListener("abort", resolve, { once: true }),
    );
    const response = await disconnectWhile(
      async () => {
        throw expired.reason;
      },
      "notion",
      fannyId,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      vendorRevocationRequested: false,
      revocationFailure: "timeout",
    });
    expect(sentFor("notion", fannyId)).toMatchObject([{ bounded: true }]);
    await expectNothingHeld("notion", fannyId);
    const [row] = await disconnectionsOf(fannyId, "notion");
    expect(row?.payload).toMatchObject({
      vendorRevocationRequested: false,
      revocationFailure: "timeout",
    });
  });

  test("un fournisseur injoignable : unreachable, le jeton est effacé quand même", async () => {
    const response = await disconnectWhile(
      async () => {
        throw new TypeError("fetch failed");
      },
      "google-drive",
      ginaId,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      vendorRevocationRequested: false,
      revocationFailure: "unreachable",
    });
    await expectNothingHeld("google-drive", ginaId);
    const [row] = await disconnectionsOf(ginaId, "google-drive");
    expect(row?.payload).toMatchObject({ revocationFailure: "unreachable" });
  });

  test("le fournisseur d'identité de Docs qui refuse : effacé d'Escouade, le registre le dit", async () => {
    await connect("lasuite-docs", ginaId);
    fake.failRevocationWith(503);
    let response: Response;
    try {
      response = await disconnect(ginaId, "lasuite-docs");
    } finally {
      fake.failRevocationWith(null);
    }

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      vendorRevocationRequested: false,
      revocationFailure: "status_503",
      disconnect: "revoked_session",
    });
    // Escouade ne le détient plus ; le fournisseur le renouvellerait encore, et le registre le dit.
    expect(fake.refreshTokenLive(tokenOf("lasuite-docs", ginaId))).toBe(true);
    await expectNothingHeld("lasuite-docs", ginaId);
    const [row] = await disconnectionsOf(ginaId, "lasuite-docs");
    expect(row?.payload).toMatchObject({
      vendorRevocationRequested: false,
      revocationFailure: "status_503",
    });
  });
});

describe("ce que la route refuse, et ce qu'elle n'écrit pas", () => {
  test("une seconde déconnexion ne trouve plus rien : 404, et une seule ligne au registre", async () => {
    await connect("notion", hugoId);
    expect((await disconnect(hugoId, "notion")).status).toBe(200);
    const before = sent.length;

    const again = await disconnect(hugoId, "notion");

    expect(again.status).toBe(404);
    expect((await again.json()).error).toBe(
      "That account isn't connected. Reload the page.",
    );
    expect(sent).toHaveLength(before);
    expect(await disconnectionsOf(hugoId, "notion")).toHaveLength(1);
  });

  test("une connexion dont le jeton est déjà révoqué au coffre est effacée, sans rien demander", async () => {
    await connect("google-drive", hugoId);
    const [live] = await liveVaultRows("google-drive", hugoId);
    await database
      .update(credentials)
      .set({ revokedAt: new Date() })
      .where(eq(credentials.id, live?.id ?? ""));
    const before = sent.length;

    const response = await disconnect(hugoId, "google-drive");

    // La page disait « Connecté » sur cette ligne : elle ne le dira plus.
    expect(response.status).toBe(200);
    expect(sent).toHaveLength(before);
    expect(await pointers("google-drive", hugoId)).toEqual([]);
    const [row] = await disconnectionsOf(hugoId, "google-drive");
    expect(row?.payload).toMatchObject({
      reason: "self",
      vendorRevocationRequested: false,
      // #464 : la raison pour laquelle rien n'a été demandé.
      revocationSkipped: "vault_revoked",
    });
    expect(row?.payload).not.toHaveProperty("revocationFailure");
  });

  test("une application qu'une personne ne connecte pas elle-même est refusée", async () => {
    for (const serverId of ["grist", "inconnue"]) {
      const response = await disconnect(hugoId, serverId);
      expect(response.status).toBe(400);
      expect((await response.json()).error).toBe(
        "That app doesn't connect this way.",
      );
    }
  });

  test("le registre ne porte ni jeton, ni secret, ni adresse de révocation", async () => {
    const rows = await database
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, "mcp.account_disconnected"),
          inArray(sql<string>`${auditEvents.payload} ->> 'owner'`, people),
        ),
      );
    expect(rows.length).toBeGreaterThanOrEqual(10);
    const written = JSON.stringify(rows);
    for (const token of issued.values()) expect(written).not.toContain(token);
    expect(written).not.toContain(DOCS_CLIENT.clientSecret);
    expect(written).not.toContain(NOTION_CLIENT.clientId);
    expect(written).not.toContain("googleapis");
    expect(written).not.toContain("mcp.notion.com");
    expect(written).not.toContain("/revoke");
    expect(written).not.toContain("127.0.0.1");
  });
});

describe("ce que la page dit avant de confirmer", () => {
  test("la liste des applications porte ce mot, jamais l'adresse de révocation", async () => {
    const response = await routesAs(hugoId).request("/api/plugins");
    expect(response.status).toBe(200);
    const body = await response.text();
    const { catalogue } = JSON.parse(body) as {
      catalogue: { key: string; disconnect?: string }[];
    };
    const said = (key: string) =>
      catalogue.find((entry) => entry.key === key)?.disconnect;
    expect(said("google-drive")).toBe("revoked");
    expect(said("notion")).toBe("revoked");
    expect(said("microsoft-365")).toBe("consent_page");
    expect(said("lasuite-docs")).toBe("revoked_session");
    expect(said("lasuite-drive")).toBe("revoked_session");
    expect(catalogue.find((entry) => entry.key === "grist")).not.toHaveProperty(
      "disconnect",
    );
    expect(body).not.toContain(fake.revocationUrl);
    expect(body).not.toContain(GOOGLE_REVOKE);
  });

  test("un mot par fournisseur, lu de la configuration pour Docs et Fichiers", () => {
    const of = (key: string, environment: Record<string, string>) => {
      const entry = catalogueEntry(key);
      if (!entry) throw new Error(`${key} absent du catalogue`);
      return disconnectRevocation(entry, environment);
    };
    const laSuite = {
      ...fake.environment(),
      LASUITE_DRIVE_URL: fake.docsOrigin,
    };
    const withRevocation = {
      ...laSuite,
      LASUITE_OIDC_REVOCATION_URL: fake.revocationUrl,
    };
    expect(of("google-drive", {})).toBe("revoked");
    expect(of("notion", {})).toBe("revoked");
    expect(of("microsoft-365", {})).toBe("consent_page");
    expect(of("lasuite-docs", withRevocation)).toBe("revoked_session");
    expect(of("lasuite-drive", withRevocation)).toBe("revoked_session");
    expect(of("lasuite-docs", laSuite)).toBe("expires");
    expect(of("lasuite-drive", laSuite)).toBe("expires");
    // Une application qui n'est pas un compte personnel : rien à dire.
    expect(of("grist", {})).toBeNull();
  });
});
