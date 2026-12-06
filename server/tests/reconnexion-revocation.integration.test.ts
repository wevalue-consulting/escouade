// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { DID_NOT_HAPPEN_VIEW } from "../../app/src/lib/audit/outcome";
import {
  type AuditEventType,
  auditQueryFromUrl,
  createAuditReader,
  createAuditStore,
  recordAuditEvent,
} from "../src/audit";
import {
  createCredentialStore,
  credentialPlace,
  decryptSecret,
} from "../src/credentials";
import { createDatabase } from "../src/db/client";
import {
  auditEvents,
  credentials,
  mcpServers,
  mcpUserCredentials,
  users,
} from "../src/db/schema";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { legacyEnvelope } from "./support/enveloppe-v1";

/**
 * #354 : une reconnexion remplace l'ancien jeton de rafraîchissement dans le coffre ; chez le
 * fournisseur, il restait valable. Il est maintenant révoqué, une fois le nouveau rangé, quand cela
 * ne coupe pas la nouvelle connexion, avec la même règle que le retrait d'une personne : un échec est
 * inscrit au registre, rien n'est bloqué.
 *
 * - Notion : JAMAIS, tant que ce n'est pas vérifié contre le vrai Notion (arbitrage du pilote) : la
 *   ligne `mcp.replaced_grant_kept` le dit (`reach_unverified`).
 * - Google Drive : JAMAIS. Google retirerait tout l'accès du compte au projet, la nouvelle connexion
 *   comprise : aucune demande ne part, et la ligne de la connexion dit pourquoi (`same_grant`).
 * - Docs et Fichiers (Keycloak) : révoqué seulement quand les deux jetons viennent de deux sessions
 *   SSO distinctes (`sid`) ; la même session les ferait tomber ensemble. Et jamais quand l'autre
 *   connecteur (Fichiers pour Docs) a été connecté depuis la session de l'ancien jeton : il tomberait
 *   avec lui.
 * - Microsoft 365 : pas de point de révocation, rien ne part, et ce n'est pas un échec.
 *
 * Ce qui est réel : le magasin, le coffre chiffré, le registre, la révocation jusqu'à `fetch`. Ce
 * qui est simulé : les fournisseurs, par `fetch`, qui note chaque demande et répond ce que le test
 * pose ; toute autre adresse fait échouer l'appel. Le retour, qui lance le règlement sans l'attendre,
 * est tenu par `oauth-callback-account.test.ts` ; ici, le test l'attend, pour en lire l'issue.
 *
 * Ce fichier ajoute puis retire Google Drive, Notion, Microsoft 365, Docs et Fichiers : il veut une
 * base où ils ne sont pas déjà installés, ce qui est le cas de chaque part de la CI et d'une base de
 * test neuve.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const ENCRYPTION_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
const suite = randomUUID().slice(0, 8);
const SERVERS = [
  "google-drive",
  "notion",
  "microsoft-365",
  "lasuite-docs",
  "lasuite-drive",
] as const;
const GOOGLE_REVOKE = "https://oauth2.googleapis.com/revoke";
const NOTION_REVOKE = "https://mcp.notion.com/token";
const IDP_REVOKE = "https://idp.example.test/realms/x/revoke";
const CLIENT = { clientId: `escouade-${suite}`, clientSecret: `s-${suite}` };
/** Le client de Notion : enregistré par Escouade lui-même (RFC 7591), sans secret. */
const NOTION_CLIENT = { clientId: `notion-${suite}`, clientSecret: "" };
const ENVIRONMENT: Record<string, string> = {
  LASUITE_DOCS_URL: "https://docs.example.test",
  LASUITE_DRIVE_URL: "https://fichiers.example.test",
  LASUITE_OIDC_AUTHORIZATION_URL: "https://idp.example.test/realms/x/auth",
  LASUITE_OIDC_TOKEN_URL: "https://idp.example.test/realms/x/token",
  LASUITE_OIDC_REVOCATION_URL: IDP_REVOKE,
  MICROSOFT_365_TENANT_ID: "contoso.onmicrosoft.com",
};
const environmentBefore: Record<string, string | undefined> = {};

const store = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore: createAuditStore(database),
  credentials: createCredentialStore(database),
  encryptionKey: ENCRYPTION_KEY,
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
});

type Sent = { url: string; form: Record<string, string> };
/** Ce que les fournisseurs ont reçu. */
const sent: Sent[] = [];
/** Ce qu'ils répondent à la révocation. */
let answer = 200;
const realFetch = globalThis.fetch;
const people: string[] = [];

/** Une personne neuve : chaque test a la sienne, donc ses propres lignes au registre. */
async function person(): Promise<string> {
  const id = `reconnexion_${suite}_${people.length}`;
  people.push(id);
  await database
    .insert(users)
    .values({
      id,
      email: `${id}@example.test`,
      name: id,
      emailVerified: true,
    })
    .onConflictDoNothing();
  return id;
}

/** Un jeton de Keycloak : un JWT dont seul le `sid` compte ici. */
function keycloakToken(sid: string, jti: string): string {
  const part = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "HS512" })}.${part({ typ: "Offline", sid, jti })}.signature`;
}

/**
 * Ce que fait le retour : ranger le nouveau jeton, puis régler l'ancien. Le retour ne l'attend pas ;
 * le test l'attend, pour lire ce qu'il a fait.
 */
async function connect(serverId: string, userId: string, refreshToken: string) {
  const { replacedGrant } = await store.recordConnection({
    serverId,
    userId,
    refreshToken,
    scope: "",
  });
  if (replacedGrant)
    await store.settleReplacedGrant({
      serverId,
      userId,
      replacedGrant,
      client: serverId === "notion" ? NOTION_CLIENT : CLIENT,
    });
  return replacedGrant;
}

async function rowsOf(userId: string, eventType: string) {
  return database
    .select({ payload: auditEvents.payload })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, eventType),
        eq(sql<string>`${auditEvents.payload} ->> 'actor'`, userId),
      ),
    )
    .orderBy(desc(auditEvents.createdAt))
    .then((rows) => rows.map((row) => row.payload as Record<string, unknown>));
}

/** Le jeton que la connexion de cette personne présente aujourd'hui. */
async function liveTokenOf(userId: string, serverId: string) {
  const [row] = await database
    .select({ id: credentials.id, encryptedValue: credentials.encryptedValue })
    .from(credentials)
    .where(
      and(
        eq(credentials.kind, "mcp_user_token"),
        eq(credentials.provider, serverId),
        eq(credentials.keyId, userId),
        isNull(credentials.revokedAt),
      ),
    );
  // Escouade (#357) : lue à sa place, la ligne d'où elle vient.
  return row
    ? decryptSecret(ENCRYPTION_KEY, row.encryptedValue, credentialPlace(row.id))
    : null;
}

beforeAll(async () => {
  for (const [key, value] of Object.entries(ENVIRONMENT)) {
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
      url: "https://docs.example.test/external_api/v1.0",
      provenance: "first-party",
    },
    {
      id: "lasuite-drive",
      title: "Fichiers",
      vendor: "La Suite numérique",
      url: "https://fichiers.example.test/external_api/v1.0",
      provenance: "first-party",
    },
  ]);

  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url !== GOOGLE_REVOKE && url !== NOTION_REVOKE && url !== IDP_REVOKE) {
      throw new Error(`Appel inattendu vers ${url}`);
    }
    expect(init?.redirect).toBe("manual");
    sent.push({
      url,
      form: Object.fromEntries(new URLSearchParams(String(init?.body ?? ""))),
    });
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
    .delete(credentials)
    .where(
      and(
        eq(credentials.kind, "mcp_user_token"),
        inArray(credentials.keyId, people),
      ),
    );
  await database.delete(mcpServers).where(inArray(mcpServers.id, [...SERVERS]));
  await database.delete(users).where(inArray(users.id, people));
  await database.$client.close();
});

/** Ce qui est parti chez les fournisseurs pendant `run`. */
async function sentDuring(run: () => Promise<unknown>): Promise<Sent[]> {
  const before = sent.length;
  await run();
  return sent.slice(before);
}

/*
 * Arbitrage du pilote : que révoquer l'ancien jeton de Notion ne coupe pas la nouvelle connexion est
 * déduit de `workers-oauth-provider`, pas vérifié contre le vrai Notion. Si c'était faux, chaque
 * reconnexion couperait la connexion qu'elle vient de faire : le cas incertain ne révoque pas.
 */
describe("#354 : Notion, aucune révocation à la reconnexion tant que ce n'est pas vérifié", () => {
  test("une reconnexion n'envoie rien chez Notion, et le registre dit l'ancien jeton laissé en place, voulu", async () => {
    const bruno = await person();
    // Une première connexion n'a rien à régler.
    expect(
      await sentDuring(() => connect("notion", bruno, "rt-notion-1")),
    ).toEqual([]);
    const [first] = await rowsOf(bruno, "mcp.account_connected");
    expect(first).toMatchObject({ reconnected: false });
    expect(first).not.toHaveProperty("previousGrant");

    expect(
      await sentDuring(() => connect("notion", bruno, "rt-notion-2")),
    ).toEqual([]);
    expect(await liveTokenOf(bruno, "notion")).toBe("rt-notion-2");
    const [again] = await rowsOf(bruno, "mcp.account_connected");
    expect(again).toMatchObject({
      reconnected: true,
      previousGrant: "reach_unverified",
    });
    expect(await rowsOf(bruno, "mcp.replaced_grant_kept")).toEqual([
      expect.objectContaining({ why: "reach_unverified", server: "notion" }),
    ]);
    expect(await rowsOf(bruno, "mcp.replaced_grant_revoked")).toEqual([]);
    expect(await rowsOf(bruno, "mcp.replaced_grant_left_live")).toEqual([]);
    // Ni le jeton ni le client au registre.
    const trail = JSON.stringify([
      ...(await rowsOf(bruno, "mcp.account_connected")),
      ...(await rowsOf(bruno, "mcp.replaced_grant_kept")),
    ]);
    expect(trail).not.toContain("rt-notion");
    expect(trail).not.toContain(NOTION_CLIENT.clientId);
  });

  test("une révocation refusée est inscrite, et la nouvelle connexion tient", async () => {
    // Docs, depuis deux sessions distinctes : le seul connecteur qu'une reconnexion révoque.
    const carla = await person();
    const nouveau = keycloakToken("session-carla-2", "2");
    await connect("lasuite-docs", carla, keycloakToken("session-carla-1", "1"));
    answer = 503;
    try {
      await connect("lasuite-docs", carla, nouveau);
    } finally {
      answer = 200;
    }
    expect(await liveTokenOf(carla, "lasuite-docs")).toBe(nouveau);
    expect(await rowsOf(carla, "mcp.replaced_grant_left_live")).toEqual([
      expect.objectContaining({ why: "status_503", server: "lasuite-docs" }),
    ]);
    expect(await rowsOf(carla, "mcp.replaced_grant_revoked")).toEqual([]);
  });

  test("le même jeton rendu deux fois n'est pas révoqué : c'est celui de la connexion", async () => {
    const dan = await person();
    await connect("notion", dan, "rt-dan");
    expect(await sentDuring(() => connect("notion", dan, "rt-dan"))).toEqual(
      [],
    );
    expect(await liveTokenOf(dan, "notion")).toBe("rt-dan");
    const [row] = await rowsOf(dan, "mcp.account_connected");
    expect(row).toMatchObject({
      reconnected: true,
      previousGrant: "same_token",
    });
  });

  test("un ancien jeton qui ne se déchiffre plus n'est pas révoqué, et le registre le dit", async () => {
    const emma = await person();
    await connect("notion", emma, "rt-emma-1");
    await database
      .update(credentials)
      .set({ encryptedValue: "pas-une-enveloppe" })
      .where(
        and(
          eq(credentials.kind, "mcp_user_token"),
          eq(credentials.keyId, emma),
          isNull(credentials.revokedAt),
        ),
      );
    expect(
      await sentDuring(() => connect("notion", emma, "rt-emma-2")),
    ).toEqual([]);
    expect(await liveTokenOf(emma, "notion")).toBe("rt-emma-2");
    expect(await rowsOf(emma, "mcp.replaced_grant_left_live")).toEqual([
      expect.objectContaining({ why: "unreadable" }),
    ]);
  });
});

describe("#354 : Google Drive, aucune révocation à la reconnexion", () => {
  test("une reconnexion Google n'envoie aucune révocation : elle couperait la nouvelle connexion", async () => {
    const fanny = await person();
    await connect("google-drive", fanny, "rt-google-1");
    const requests = await sentDuring(() =>
      connect("google-drive", fanny, "rt-google-2"),
    );
    expect(requests).toEqual([]);
    expect(await liveTokenOf(fanny, "google-drive")).toBe("rt-google-2");
    const [row] = await rowsOf(fanny, "mcp.account_connected");
    expect(row).toMatchObject({
      reconnected: true,
      previousGrant: "same_grant",
    });
    // L'ancien jeton suit la nouvelle connexion : rien n'est « Non abouti ».
    expect(await rowsOf(fanny, "mcp.replaced_grant_left_live")).toEqual([]);
  });
});

describe("#354 : Docs, révoqué seulement depuis une autre session SSO", () => {
  test("deux sessions distinctes : l'ancien jeton est révoqué chez le fournisseur d'identité", async () => {
    const gina = await person();
    const before = keycloakToken("session-a", "1");
    const now = keycloakToken("session-b", "2");
    await connect("lasuite-docs", gina, before);
    const requests = await sentDuring(() => connect("lasuite-docs", gina, now));
    expect(requests).toEqual([
      {
        url: IDP_REVOKE,
        form: expect.objectContaining({
          token: before,
          token_type_hint: "refresh_token",
        }),
      },
    ]);
    expect(await liveTokenOf(gina, "lasuite-docs")).toBe(now);
    expect(await rowsOf(gina, "mcp.replaced_grant_revoked")).toHaveLength(1);
    const [row] = await rowsOf(gina, "mcp.account_connected");
    expect(row).toMatchObject({ previousGrant: "revocation_requested" });
    // Ni le jeton ni le client au registre.
    const trail = JSON.stringify([
      ...(await rowsOf(gina, "mcp.account_connected")),
      ...(await rowsOf(gina, "mcp.replaced_grant_revoked")),
    ]);
    expect(trail).not.toContain(before);
    expect(trail).not.toContain(now);
    expect(trail).not.toContain(CLIENT.clientId);
    expect(trail).not.toContain(CLIENT.clientSecret);
  });

  test("la même session : aucune révocation, elle ferait tomber le nouveau jeton", async () => {
    const hugo = await person();
    await connect("lasuite-docs", hugo, keycloakToken("session-c", "1"));
    expect(
      await sentDuring(() =>
        connect("lasuite-docs", hugo, keycloakToken("session-c", "2")),
      ),
    ).toEqual([]);
    const [row] = await rowsOf(hugo, "mcp.account_connected");
    expect(row).toMatchObject({
      reconnected: true,
      previousGrant: "same_session",
    });
    expect(await rowsOf(hugo, "mcp.replaced_grant_left_live")).toEqual([]);
  });

  test("une session qui ne se lit pas : aucune révocation, et le registre dit le jeton laissé en place, voulu", async () => {
    const ines = await person();
    await connect("lasuite-docs", ines, "jeton-opaque-1");
    expect(
      await sentDuring(() =>
        connect("lasuite-docs", ines, keycloakToken("session-d", "2")),
      ),
    ).toEqual([]);
    expect(await rowsOf(ines, "mcp.replaced_grant_kept")).toEqual([
      expect.objectContaining({ why: "session_unknown" }),
    ]);
    expect(await rowsOf(ines, "mcp.replaced_grant_left_live")).toEqual([]);
  });

  test("Fichiers connecté depuis la session de l'ancien jeton : aucune révocation, Fichiers tient, et le registre le dit", async () => {
    const kim = await person();
    const fichiers = keycloakToken("session-e", "2");
    await connect("lasuite-docs", kim, keycloakToken("session-e", "1"));
    await connect("lasuite-drive", kim, fichiers);
    expect(
      await sentDuring(() =>
        connect("lasuite-docs", kim, keycloakToken("session-f", "3")),
      ),
    ).toEqual([]);
    expect(await liveTokenOf(kim, "lasuite-drive")).toBe(fichiers);
    const [row] = await rowsOf(kim, "mcp.account_connected");
    expect(row).toMatchObject({
      server: "lasuite-docs",
      reconnected: true,
      previousGrant: "shared_session",
    });
    // L'ancien jeton Docs tombera avec Fichiers, pas avec Docs : laissé en place, voulu.
    expect(await rowsOf(kim, "mcp.replaced_grant_kept")).toEqual([
      expect.objectContaining({
        why: "shared_session",
        server: "lasuite-docs",
      }),
    ]);
    expect(await rowsOf(kim, "mcp.replaced_grant_left_live")).toEqual([]);
  });

  test("Fichiers connecté depuis une autre session : l'ancien jeton Docs est révoqué", async () => {
    const lou = await person();
    const before = keycloakToken("session-g", "1");
    await connect("lasuite-docs", lou, before);
    await connect("lasuite-drive", lou, keycloakToken("session-h", "2"));
    expect(
      await sentDuring(() =>
        connect("lasuite-docs", lou, keycloakToken("session-i", "3")),
      ),
    ).toEqual([
      {
        url: IDP_REVOKE,
        form: expect.objectContaining({ token: before }),
      },
    ]);
    expect(await rowsOf(lou, "mcp.replaced_grant_revoked")).toHaveLength(1);
  });
});

describe("#354 : Microsoft 365, sans point de révocation", () => {
  test("rien ne part, et ce n'est pas un échec, comme au retrait", async () => {
    const jade = await person();
    await connect("microsoft-365", jade, "rt-ms-1");
    expect(
      await sentDuring(() => connect("microsoft-365", jade, "rt-ms-2")),
    ).toEqual([]);
    const [row] = await rowsOf(jade, "mcp.account_connected");
    expect(row).toMatchObject({
      reconnected: true,
      previousGrant: "no_revocation_url",
    });
    expect(await rowsOf(jade, "mcp.replaced_grant_left_live")).toEqual([]);
  });
});

/**
 * #354, arbitrage du pilote : la vue « Sans suite » ne montre que ce qu'un administrateur peut
 * traiter. Une révocation tentée qui a échoué y est ; un ancien jeton laissé en place par
 * construction (ProConnect, dont aucun jeton ne dit sa session, en écrirait un à chaque reconnexion
 * de Docs) reste au registre, mais pas dans la vue. Lu par le vrai lecteur du registre, avec la
 * requête de la vue telle que la page l'envoie (`DID_NOT_HAPPEN_VIEW`).
 */
describe("#354, arbitrage du pilote : « Sans suite » ne montre que ce qui est à traiter", () => {
  const reader = createAuditReader(database);

  /** Les lignes de cette personne que rend la vue « Sans suite », pour ce connecteur. */
  async function inView(userId: string, serverId: string) {
    const page = await reader.list(
      auditQueryFromUrl(
        new URL(
          `http://localhost/api/admin/audit-events${DID_NOT_HAPPEN_VIEW}&targetId=${serverId}&limit=100`,
        ),
      ),
    );
    return page.events
      .filter((event) => event.payload?.actor === userId)
      .map((event) => event.eventType);
  }

  test("une session qui ne se lit pas n'y est pas, une révocation refusée y est", async () => {
    const noe = await person();
    await connect("lasuite-docs", noe, "jeton-opaque-1");
    await connect("lasuite-docs", noe, "jeton-opaque-2");
    expect(await rowsOf(noe, "mcp.replaced_grant_kept")).toEqual([
      expect.objectContaining({ why: "session_unknown" }),
    ]);
    expect(await inView(noe, "lasuite-docs")).toEqual([]);

    const olga = await person();
    await connect("lasuite-docs", olga, keycloakToken("session-olga-1", "1"));
    answer = 503;
    try {
      await connect("lasuite-docs", olga, keycloakToken("session-olga-2", "2"));
    } finally {
      answer = 200;
    }
    expect(await inView(olga, "lasuite-docs")).toEqual([
      "mcp.replaced_grant_left_live",
    ]);
  });
});

/**
 * Escouade (#357) : la révocation lit l'enveloppe de l'ancien jeton à sa place, la ligne d'où elle
 * vient, et non celle du nouveau. En version 2, celle qui s'écrit depuis #363
 * (ENVELOPE_WRITE_VERSION), sans réglage, comme tous les tests de ce fichier.
 */
describe("Escouade (#357) : en version 2, l'ancien jeton se lit à sa ligne", () => {
  /** L'enveloppe du jeton vivant de cette personne pour Docs, telle que la base la garde. */
  async function liveEnvelopeOf(userId: string) {
    const [row] = await database
      .select({ encryptedValue: credentials.encryptedValue })
      .from(credentials)
      .where(
        and(
          eq(credentials.kind, "mcp_user_token"),
          eq(credentials.provider, "lasuite-docs"),
          eq(credentials.keyId, userId),
          isNull(credentials.revokedAt),
        ),
      );
    return row?.encryptedValue ?? "";
  }

  test("l'ancien jeton, chiffré pour sa ligne, est lu et révoqué", async () => {
    const hugo = await person();
    const before = keycloakToken("session-hugo-a", "1");
    const now = keycloakToken("session-hugo-b", "2");
    await connect("lasuite-docs", hugo, before);
    expect(JSON.parse(await liveEnvelopeOf(hugo)).version).toBe(2);

    const requests = await sentDuring(() => connect("lasuite-docs", hugo, now));
    expect(requests).toEqual([
      {
        url: IDP_REVOKE,
        form: expect.objectContaining({
          token: before,
          token_type_hint: "refresh_token",
        }),
      },
    ]);
    expect(await liveTokenOf(hugo, "lasuite-docs")).toBe(now);
  });

  test("l'enveloppe du jeton d'une autre personne, recopiée dans la ligne de l'ancien jeton, n'est pas déchiffrée : rien n'est révoqué, et le registre le dit", async () => {
    const ines = await person();
    const autre = await person();
    await connect("lasuite-docs", ines, keycloakToken("session-ines-a", "1"));
    const theirs = keycloakToken("session-autre", "1");
    await connect("lasuite-docs", autre, theirs);
    // Une écriture directe en base, sans la clé : le jeton de l'autre personne dans la ligne d'ines.
    await database
      .update(credentials)
      .set({ encryptedValue: await liveEnvelopeOf(autre) })
      .where(
        and(
          eq(credentials.kind, "mcp_user_token"),
          eq(credentials.provider, "lasuite-docs"),
          eq(credentials.keyId, ines),
          isNull(credentials.revokedAt),
        ),
      );

    // Lu, il viendrait d'une autre session SSO, et serait révoqué : la connexion de l'autre tomberait.
    expect(
      await sentDuring(() =>
        connect("lasuite-docs", ines, keycloakToken("session-ines-b", "2")),
      ),
    ).toEqual([]);
    expect(await rowsOf(ines, "mcp.replaced_grant_left_live")).toEqual([
      expect.objectContaining({ why: "unreadable" }),
    ]);
    expect(await liveTokenOf(autre, "lasuite-docs")).toBe(theirs);
  });

  test("Escouade (#363) : un ancien jeton de version 1, rangé avant #363, est lu et révoqué, et le nouveau est en version 2", async () => {
    const lina = await person();
    const before = keycloakToken("session-lina-a", "1");
    const now = keycloakToken("session-lina-b", "2");
    await connect("lasuite-docs", lina, before);
    // Ce que garde une installation passée par v0.2.11 : le même jeton, en version 1, sans place.
    await database
      .update(credentials)
      .set({ encryptedValue: await legacyEnvelope(ENCRYPTION_KEY, before) })
      .where(
        and(
          eq(credentials.kind, "mcp_user_token"),
          eq(credentials.provider, "lasuite-docs"),
          eq(credentials.keyId, lina),
          isNull(credentials.revokedAt),
        ),
      );
    expect(JSON.parse(await liveEnvelopeOf(lina)).version).toBe(1);

    const requests = await sentDuring(() => connect("lasuite-docs", lina, now));
    expect(requests).toEqual([
      {
        url: IDP_REVOKE,
        form: expect.objectContaining({
          token: before,
          token_type_hint: "refresh_token",
        }),
      },
    ]);
    expect(await liveTokenOf(lina, "lasuite-docs")).toBe(now);
    expect(JSON.parse(await liveEnvelopeOf(lina)).version).toBe(2);
  });
});

/**
 * #364 : une révocation demandée à une reconnexion, interrompue avant d'avoir écrit son issue (un
 * serveur arrêté entre le rangement et la révocation), ne laissait que la ligne de la connexion
 * (`previousGrant: revocation_requested`). Le balayage (`settleUnfinishedRevocations`, lancé toutes les
 * cinq minutes par `index.ts`) la dit sans issue connue : `mcp.replaced_grant_unsettled`, dans la vue
 * « Sans suite ». Ici, le « serveur arrêté » est un retour qui range la connexion et ne règle pas
 * l'ancien jeton.
 */
/** Escouade (#394) : le plus long qu'attend chaque étape du test du verrou, sous son délai (20 s). */
const ATTENTE_MS = 4_000;
const FINI = "fini";

/**
 * Escouade (#394) : `FINI` si la promesse aboutit avant {@link ATTENTE_MS}, sinon `sinon`, qui dit
 * ce qui attend encore. Une promesse rejetée remonte telle quelle.
 */
async function dansLeDelai(
  promesse: Promise<unknown>,
  sinon: string,
): Promise<string> {
  let minuterie: ReturnType<typeof setTimeout> | undefined;
  const delai = new Promise<string>((resolve) => {
    minuterie = setTimeout(() => resolve(sinon), ATTENTE_MS);
  });
  try {
    return await Promise.race([promesse.then(() => FINI), delai]);
  } finally {
    clearTimeout(minuterie);
  }
}

describe("#364 : une révocation interrompue est dite sans issue connue", () => {
  const reader = createAuditReader(database);

  async function inView(userId: string, serverId: string) {
    const page = await reader.list(
      auditQueryFromUrl(
        new URL(
          `http://localhost/api/admin/audit-events${DID_NOT_HAPPEN_VIEW}&targetId=${serverId}&limit=100`,
        ),
      ),
    );
    return page.events
      .filter((event) => event.payload?.actor === userId)
      .map((event) => event.eventType);
  }

  test("la connexion et l'issue d'une révocation portent le même règlement", async () => {
    const pia = await person();
    await connect("lasuite-docs", pia, keycloakToken("session-pia-1", "1"));
    await connect("lasuite-docs", pia, keycloakToken("session-pia-2", "2"));
    const [connected] = await rowsOf(pia, "mcp.account_connected");
    const [revoked] = await rowsOf(pia, "mcp.replaced_grant_revoked");
    expect(connected).toMatchObject({ previousGrant: "revocation_requested" });
    expect(connected?.settlement).toEqual(expect.any(String));
    expect(revoked?.settlement).toBe(connected?.settlement as string);
  });

  test("interrompue : une ligne sans issue connue, une seule, dans « Sans suite » ; réglée : rien", async () => {
    // Réglée : la révocation a eu lieu, son issue est au registre.
    const quentin = await person();
    await connect("lasuite-docs", quentin, keycloakToken("session-q-1", "1"));
    await connect("lasuite-docs", quentin, keycloakToken("session-q-2", "2"));
    // Interrompue : la connexion est rangée, la révocation n'a jamais été réglée.
    const rose = await person();
    await connect("lasuite-docs", rose, keycloakToken("session-r-1", "1"));
    const { replacedGrant } = await store.recordConnection({
      serverId: "lasuite-docs",
      userId: rose,
      refreshToken: keycloakToken("session-r-2", "2"),
      scope: "",
    });
    expect(replacedGrant).toMatchObject({ revoke: true });
    expect(await inView(rose, "lasuite-docs")).toEqual([]);

    // Trop récente : une révocation peut encore être en cours, sur ce serveur ou un autre.
    await store.settleUnfinishedRevocations({ olderThanMs: 60 * 60_000 });
    expect(await rowsOf(rose, "mcp.replaced_grant_unsettled")).toEqual([]);

    await store.settleUnfinishedRevocations({ olderThanMs: 0 });
    const [connected] = await rowsOf(rose, "mcp.account_connected");
    expect(await rowsOf(rose, "mcp.replaced_grant_unsettled")).toEqual([
      expect.objectContaining({
        actor: rose,
        server: "lasuite-docs",
        why: "interrupted",
        settlement: connected?.settlement,
        connectedAt: expect.any(String),
      }),
    ]);
    expect(await inView(rose, "lasuite-docs")).toEqual([
      "mcp.replaced_grant_unsettled",
    ]);
    // Réglée, la reconnexion de Quentin n'a rien de plus.
    expect(await rowsOf(quentin, "mcp.replaced_grant_unsettled")).toEqual([]);

    // Une seule fois, même balayée de nouveau (une autre réplique, le passage suivant).
    await store.settleUnfinishedRevocations({ olderThanMs: 0 });
    expect(await rowsOf(rose, "mcp.replaced_grant_unsettled")).toHaveLength(1);
  });

  test("une ligne d'avant #364, sans règlement, est appariée à l'issue qui la suit", async () => {
    const auditStore = createAuditStore(database);
    const avant = (eventType: AuditEventType, payload: object) =>
      recordAuditEvent(auditStore, {
        eventType,
        targetType: "mcp_server",
        targetId: "lasuite-docs",
        payload: { server: "lasuite-docs", ...payload },
      });
    // Réglée : la connexion, puis son issue.
    const sam = await person();
    await avant("mcp.account_connected", {
      actor: sam,
      previousGrant: "revocation_requested",
    });
    await avant("mcp.replaced_grant_revoked", { actor: sam });
    // Interrompue : la connexion seule, il y a une heure. Le balayage la voit bien après les dix
    // minutes où une issue sans règlement compterait : seule la ligne qu'il écrit la dit réglée.
    const tom = await person();
    await database.insert(auditEvents).values({
      eventType: "mcp.account_connected",
      targetType: "mcp_server",
      targetId: "lasuite-docs",
      payload: {
        actor: tom,
        server: "lasuite-docs",
        previousGrant: "revocation_requested",
      },
      createdAt: new Date(Date.now() - 60 * 60_000),
    });

    await store.settleUnfinishedRevocations({ olderThanMs: 0 });
    expect(await rowsOf(sam, "mcp.replaced_grant_unsettled")).toEqual([]);
    expect(await rowsOf(tom, "mcp.replaced_grant_unsettled")).toEqual([
      expect.objectContaining({
        why: "interrupted",
        connection: expect.any(String),
      }),
    ]);
    await store.settleUnfinishedRevocations({ olderThanMs: 0 });
    expect(await rowsOf(tom, "mcp.replaced_grant_unsettled")).toHaveLength(1);
  });

  /*
   * Revue de la PR 382 : le verrou entre répliques n'était tenu par aucun test. Chaque réplique a sa
   * propre connexion à la base. Pour que le test ne dépende pas du hasard, une autre connexion tient
   * la table du registre en `SHARE` : les lectures passent, les écritures attendent. Sans le verrou,
   * chaque réplique lit donc « sans issue » avant que la première n'écrive, et toutes écrivent ; avec
   * lui, une seule lit pendant que les autres attendent le verrou, et la suivante voit ce qu'elle a
   * écrit. On ne relâche la table qu'une fois chaque réplique bloquée, sur l'un ou sur l'autre.
   *
   * Escouade (#394) : chaque attente est bornée bien en deçà du délai du test, et dit ce qu'elle
   * attendait quand elle échoue. Un verrou cassé (jamais rendu, ou demandé hors de la transaction)
   * faisait attendre le test jusqu'au délai de bun, qui ne disait que « timed out ». Les connexions
   * sont fermées avant d'attendre les balayages : une réplique encore bloquée ne retient plus la
   * fin du test.
   */
  test("plusieurs serveurs balaient en même temps : une seule ligne par connexion", async () => {
    const interrompues: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const id = await person();
      await connect("lasuite-docs", id, keycloakToken(`session-${id}-1`, "1"));
      await store.recordConnection({
        serverId: "lasuite-docs",
        userId: id,
        refreshToken: keycloakToken(`session-${id}-2`, "2"),
        scope: "",
      });
      interrompues.push(id);
    }

    const REPLIQUES = 3;
    const pools = Array.from({ length: REPLIQUES }, () =>
      createDatabase(testDatabaseUrl(), { max: 1 }),
    );
    const holder = createDatabase(testDatabaseUrl(), { max: 1 });
    let release = () => {};
    const pending: Promise<unknown>[] = [];
    try {
      const replicas = pools.map((pool) =>
        createPluginStore({
          brokerProvider: "composio",
          database: pool,
          auditStore: createAuditStore(pool),
          credentials: createCredentialStore(pool),
          encryptionKey: ENCRYPTION_KEY,
          policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
        }),
      );
      // Une connexion par réplique (`max: 1`) : son processus serveur est celui de son balayage.
      const pids = await Promise.all(
        pools.map(async (pool) => {
          const [row] = await pool.execute<{ pid: number }>(
            sql`select pg_backend_pid() as pid`,
          );
          return Number(row?.pid);
        }),
      );

      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      let tableHeld = () => {};
      const held = new Promise<void>((resolve) => {
        tableHeld = resolve;
      });
      const holding = holder.transaction(async (transaction) => {
        await transaction.execute(sql`lock table ${auditEvents} in share mode`);
        tableHeld();
        await released;
      });
      pending.push(holding);
      expect(
        await dansLeDelai(held, "la table du registre n'a pas pu être tenue"),
      ).toBe(FINI);

      const sweeps = replicas.map((replica) =>
        replica.settleUnfinishedRevocations({ olderThanMs: 0 }),
      );
      pending.push(...sweeps);
      const blocked = async () => {
        const [row] = await database.execute<{ waiting: number }>(
          sql`select count(*)::int as waiting from pg_locks
              where not granted and pid in (${sql.join(
                pids.map((pid) => sql`${pid}`),
                sql`, `,
              )})`,
        );
        return Number(row?.waiting);
      };
      const deadline = Date.now() + ATTENTE_MS;
      while ((await blocked()) < REPLIQUES && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 20));
      // Le nombre de répliques bloquées sur un verrou, et non « timed out ».
      expect(await blocked()).toBe(REPLIQUES);

      release();
      expect(
        await dansLeDelai(
          Promise.all([holding, ...sweeps]),
          "un balayage attend encore, la table relâchée",
        ),
      ).toBe(FINI);

      for (const id of interrompues)
        expect(await rowsOf(id, "mcp.replaced_grant_unsettled")).toHaveLength(
          1,
        );
    } finally {
      release();
      /*
       * Les balayages encore en cours sont pris en charge AVANT les fermetures, qui les font échouer :
       * pris après, leur rejet était « non géré », et bun imputait l'échec du test à `Connection
       * closed` au lieu de son vrai message (revue de la PR 396).
       */
      const settled = Promise.allSettled(pending);
      /*
       * Fermées ensuite, et sans attendre plus d'une seconde leurs requêtes : `close()` seul attend
       * qu'elles finissent, et celle d'une réplique bloquée sur un verrou jamais rendu ne finit pas.
       */
      await Promise.allSettled(
        [...pools, holder].map((pool) => pool.$client.close({ timeout: 1 })),
      );
      await settled;
    }
  }, 20_000);
});
