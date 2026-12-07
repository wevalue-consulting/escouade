// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createAuditStore } from "../src/audit";
import { createCredentialStore } from "../src/credentials";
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

/**
 * #341 : le jeton Google Drive ou Notion d'une personne est révoqué chez le fournisseur quand
 * Escouade cesse de le détenir, comme celui de Docs et de Fichiers (#75).
 *
 * Avant, `revokeUrl` de ces deux entrées n'était lu que pour un consentement refusé : retirer une
 * personne ou le connecteur effaçait leurs jetons du coffre et les laissait valables chez Google et
 * chez Notion. La personne qui se déconnecte elle-même (#75) : `deconnexion-personne.integration.test.ts`.
 *
 * Ce qui est réel : le magasin, le coffre chiffré, le registre, l'appel de révocation jusqu'à
 * `fetch`. Ce qui est simulé : les fournisseurs, par `fetch`, qui note chaque demande et répond ce
 * que le test pose. Rien ne part du poste : toute autre adresse fait échouer l'appel.
 *
 * Ce fichier ajoute puis retire Google Drive, Notion et Microsoft 365 : il veut une base où ils ne
 * sont pas déjà installés, ce qui est le cas de chaque part de la CI et d'une base de test neuve.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const suite = randomUUID().slice(0, 8);
const ADMIN = `retrait_admin_${suite}`;
const aliceId = `retrait_alice_${suite}`;
const brunoId = `retrait_bruno_${suite}`;
const carlaId = `retrait_carla_${suite}`;
const danId = `retrait_dan_${suite}`;
const emmaId = `retrait_emma_${suite}`;
const fannyId = `retrait_fanny_${suite}`;
const ginaId = `retrait_gina_${suite}`;
// #364 : une personne qui ne s'est pas encore connectée à Notion.
const leaId = `retrait_lea_${suite}`;
const people = [
  aliceId,
  brunoId,
  carlaId,
  danId,
  emmaId,
  fannyId,
  ginaId,
  leaId,
];
const SERVERS = ["google-drive", "notion", "microsoft-365"] as const;
const GOOGLE_REVOKE = "https://oauth2.googleapis.com/revoke";
const NOTION_REVOKE = "https://mcp.notion.com/token";
/** Le client de Notion : enregistré par Escouade lui-même (RFC 7591), sans secret. */
const NOTION_CLIENT = { clientId: `notion-${suite}`, clientSecret: "" };
/** #364 : le client qui remplace le premier chez Notion. */
const NOTION_CLIENT_AFTER = {
  clientId: `notion-apres-${suite}`,
  clientSecret: "",
};
/** Un client Google, posé puis rendu illisible par un test : il ne doit pas compter. */
const GOOGLE_CLIENT = {
  clientId: `google-${suite}`,
  clientSecret: `secret-google-${suite}`,
};

const store = createPluginStore({
  brokerProvider: "composio",
  database,
  auditStore: createAuditStore(database),
  credentials: createCredentialStore(database),
  encryptionKey: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
});

type Sent = { url: string; form: Record<string, string> };
/** Ce que les fournisseurs ont reçu, et ce qu'ils répondent. */
const sent: Sent[] = [];
let answer = 200;
/** Les jetons que le fournisseur refuse (503), quoi que dise `answer`. */
const refused = new Set<string>();
const realFetch = globalThis.fetch;

/** Les jetons de rafraîchissement remis à chacun, tels que le coffre les détient. */
const issued = new Map<string, string>();

async function connect(serverId: string, userId: string) {
  const refreshToken = `rt-${serverId}-${userId}`;
  issued.set(`${serverId}/${userId}`, refreshToken);
  await store.recordConnection({
    serverId,
    userId,
    refreshToken,
    scope: "",
  });
}

const sentFor = (serverId: string, userId: string) =>
  sent.filter(
    (request) => request.form.token === issued.get(`${serverId}/${userId}`),
  );

async function disconnectionsOf(userId: string, serverId: string) {
  return database
    .select({ payload: auditEvents.payload })
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, "mcp.account_disconnected"),
        eq(auditEvents.targetId, serverId),
        eq(sql<string>`${auditEvents.payload} ->> 'owner'`, userId),
      ),
    )
    .then((rows) => rows.map((row) => row.payload as Record<string, unknown>));
}

async function liveVaultRowsOf(userId: string) {
  return database
    .select({ id: credentials.id })
    .from(credentials)
    .where(
      and(
        eq(credentials.kind, "mcp_user_token"),
        eq(credentials.keyId, userId),
        sql`${credentials.revokedAt} is null`,
      ),
    );
}

beforeAll(async () => {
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
  ]);
  // Pas de client Google : il ne part pas chez Google, et la révocation ne doit pas en dépendre.
  await store.registerOAuthClient({
    serverId: "notion",
    client: NOTION_CLIENT,
    by: ADMIN,
  });

  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url !== GOOGLE_REVOKE && url !== NOTION_REVOKE) {
      throw new Error(`Appel inattendu vers ${url}`);
    }
    expect(init?.redirect).toBe("manual");
    const form = Object.fromEntries(
      new URLSearchParams(String(init?.body ?? "")),
    );
    sent.push({ url, form });
    return new Response(null, {
      status: refused.has(form.token ?? "") ? 503 : answer,
    });
  }) as unknown as typeof fetch;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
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
            AND ${inArray(credentials.provider, ["notion", "google-drive"])}
            AND ${credentials.metadata} ->> 'clientId'
              IN (${NOTION_CLIENT.clientId}, ${NOTION_CLIENT_AFTER.clientId}, ${GOOGLE_CLIENT.clientId}))`,
  );
  await database.delete(mcpServers).where(inArray(mcpServers.id, [...SERVERS]));
  await database.delete(users).where(inArray(users.id, [...people, ADMIN]));
  await database.$client.close();
});

describe("une personne retirée d'Escouade", () => {
  test("son jeton Google est révoqué chez Google, le jeton seul, et le registre le dit", async () => {
    await connect("google-drive", aliceId);

    await store.retireConnectionsFor(aliceId, ADMIN);

    const requests = sentFor("google-drive", aliceId);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe(GOOGLE_REVOKE);
    // Ce que Google documente, et rien d'autre : ni indice, ni client, ni secret. Aucun client
    // Google n'est enregistré ici, et la révocation a lieu quand même.
    expect(requests[0]?.form).toEqual({
      token: issued.get(`google-drive/${aliceId}`) ?? "",
    });
    expect(await liveVaultRowsOf(aliceId)).toEqual([]);
    const [row] = await disconnectionsOf(aliceId, "google-drive");
    expect(row).toMatchObject({
      reason: "person_removed",
      vendorRevocationRequested: true,
    });
    expect(row).not.toHaveProperty("revocationFailure");
  });

  test("un client Google illisible n'empêche pas la révocation du jeton Google", async () => {
    // Le client ne part pas chez Google : il n'a pas à être lu. Lu, une valeur que le coffre ne
    // déchiffre plus ferait inscrire `unreadable`, et le jeton resterait valable chez Google.
    await store.registerOAuthClient({
      serverId: "google-drive",
      client: GOOGLE_CLIENT,
      by: ADMIN,
    });
    await database
      .update(credentials)
      .set({ encryptedValue: "plus-dechiffrable" })
      .where(
        and(
          eq(credentials.kind, "mcp_oauth_client"),
          eq(credentials.provider, "google-drive"),
          sql`${credentials.metadata} ->> 'clientId' = ${GOOGLE_CLIENT.clientId}`,
        ),
      );
    await connect("google-drive", fannyId);

    await store.retireConnectionsFor(fannyId, ADMIN);

    const requests = sentFor("google-drive", fannyId);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.form).toEqual({
      token: issued.get(`google-drive/${fannyId}`) ?? "",
    });
    const [row] = await disconnectionsOf(fannyId, "google-drive");
    expect(row).toMatchObject({
      reason: "person_removed",
      vendorRevocationRequested: true,
    });
    expect(row).not.toHaveProperty("revocationFailure");
  });

  test("son jeton Notion est révoqué chez Notion, avec le client d'Escouade, sans grant_type", async () => {
    await connect("notion", brunoId);

    await store.retireConnectionsFor(brunoId, ADMIN);

    const requests = sentFor("notion", brunoId);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe(NOTION_REVOKE);
    expect(requests[0]?.form).toEqual({
      token: issued.get(`notion/${brunoId}`) ?? "",
      token_type_hint: "refresh_token",
      client_id: NOTION_CLIENT.clientId,
    });
    const [row] = await disconnectionsOf(brunoId, "notion");
    expect(row).toMatchObject({
      reason: "person_removed",
      vendorRevocationRequested: true,
    });
  });

  test("un refus du fournisseur ne bloque pas le retrait, et le registre dit lequel", async () => {
    await connect("google-drive", carlaId);
    await connect("notion", carlaId);
    answer = 503;
    try {
      await store.retireConnectionsFor(carlaId, ADMIN);
    } finally {
      answer = 200;
    }

    expect(sentFor("google-drive", carlaId)).toHaveLength(1);
    expect(sentFor("notion", carlaId)).toHaveLength(1);
    // Escouade ne le détient plus, mais le fournisseur le renouvellerait encore : le registre ne
    // prétend pas le contraire.
    expect(await liveVaultRowsOf(carlaId)).toEqual([]);
    for (const serverId of ["google-drive", "notion"]) {
      const [row] = await disconnectionsOf(carlaId, serverId);
      expect(row).toMatchObject({
        reason: "person_removed",
        vendorRevocationRequested: false,
        revocationFailure: "status_503",
      });
    }
  });

  test("Microsoft 365 n'a pas de point de révocation : rien ne part, et rien n'est dit échoué", async () => {
    await connect("microsoft-365", danId);
    const before = sent.length;

    await store.retireConnectionsFor(danId, ADMIN);

    expect(sent).toHaveLength(before);
    expect(await liveVaultRowsOf(danId)).toEqual([]);
    const [row] = await disconnectionsOf(danId, "microsoft-365");
    expect(row).toMatchObject({ vendorRevocationRequested: false });
    expect(row).not.toHaveProperty("revocationFailure");
  });
});

describe("le connecteur retiré par un administrateur", () => {
  /**
   * Gina est connectée au connecteur retiré, et le fournisseur refuse la révocation de son jeton.
   * Le retrait va au bout quand même : le connecteur n'est plus là, Escouade ne détient plus le
   * jeton, et le registre dit que la révocation a échoué. Les révocations des autres personnes ont
   * abouti : l'échec de l'une n'arrête pas les autres.
   */
  async function expectRefusalDidNotBlock(serverId: string) {
    expect(sentFor(serverId, ginaId)).toHaveLength(1);
    expect(
      await database
        .select({ id: mcpServers.id })
        .from(mcpServers)
        .where(eq(mcpServers.id, serverId)),
    ).toEqual([]);
    expect(await liveVaultRowsOf(ginaId)).toEqual([]);
    const [row] = await disconnectionsOf(ginaId, serverId);
    expect(row).toMatchObject({
      reason: "mcp_server_removed",
      vendorRevocationRequested: false,
      revocationFailure: "status_503",
    });
  }

  test("Notion : le jeton de chaque personne est révoqué, avec le client lu avant qu'il ne soit retiré, et un refus ne bloque pas le retrait", async () => {
    await connect("notion", danId);
    await connect("notion", emmaId);
    await connect("notion", ginaId);
    refused.add(issued.get(`notion/${ginaId}`) ?? "");

    await store.removeServer("notion", ADMIN);

    for (const userId of [danId, emmaId]) {
      const requests = sentFor("notion", userId);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.form.client_id).toBe(NOTION_CLIENT.clientId);
      const [row] = await disconnectionsOf(userId, "notion");
      expect(row).toMatchObject({
        reason: "mcp_server_removed",
        vendorRevocationRequested: true,
      });
    }
    await expectRefusalDidNotBlock("notion");
  });

  test("Google Drive : le jeton de chaque personne est révoqué chez Google, et un refus ne bloque pas le retrait", async () => {
    await connect("google-drive", danId);
    await connect("google-drive", emmaId);
    await connect("google-drive", ginaId);
    refused.add(issued.get(`google-drive/${ginaId}`) ?? "");

    await store.removeServer("google-drive", ADMIN);

    for (const userId of [danId, emmaId]) {
      const requests = sentFor("google-drive", userId);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.url).toBe(GOOGLE_REVOKE);
      expect(Object.keys(requests[0]?.form ?? {})).toEqual(["token"]);
      const [row] = await disconnectionsOf(userId, "google-drive");
      expect(row).toMatchObject({
        reason: "mcp_server_removed",
        vendorRevocationRequested: true,
      });
    }
    await expectRefusalDidNotBlock("google-drive");
  });
});

describe("le registre", () => {
  test("ne porte ni un jeton ni le client", async () => {
    const rows = await database
      .select({ payload: auditEvents.payload })
      .from(auditEvents)
      .where(
        and(
          eq(auditEvents.eventType, "mcp.account_disconnected"),
          inArray(sql<string>`${auditEvents.payload} ->> 'owner'`, people),
        ),
      );
    expect(rows.length).toBeGreaterThan(0);
    const written = JSON.stringify(rows);
    for (const token of issued.values()) expect(written).not.toContain(token);
    expect(written).not.toContain(NOTION_CLIENT.clientId);
    expect(written).not.toContain(GOOGLE_CLIENT.clientSecret);
  });
});

/**
 * #364 : le point de révocation de Notion (celui de `workers-oauth-provider`) répond 200 même pour le
 * jeton d'un autre client, sans le révoquer. Escouade remplace parfois son client chez Notion : le
 * jeton rangé avant appartient à l'ancien client. Le retrait ne le dit donc révoqué que si le jeton
 * est celui du client d'aujourd'hui, lu dans le coffre ; sinon il dit le doute (`client_unverified`),
 * « Non abouti », dans la vue « Sans suite ».
 *
 * Après le retrait du connecteur Notion plus haut : il est remis ici, avec deux clients successifs.
 * Les dates des lignes du coffre sont reculées, pour qu'un changement de client ait eu lieu une heure
 * avant, et pas dans les dix minutes de marge d'un consentement en cours.
 */
describe("#364 : Notion ne dit révoqué que le jeton du client d'aujourd'hui", () => {
  const hours = (n: number) => new Date(Date.now() - n * 60 * 60_000);

  /** La ligne du coffre de ce client de Notion. */
  const clientRow = (clientId: string) =>
    and(
      eq(credentials.kind, "mcp_oauth_client"),
      eq(credentials.provider, "notion"),
      sql`${credentials.metadata} ->> 'clientId' = ${clientId}`,
    );
  /** La ligne du coffre du jeton Notion de cette personne. */
  const grantRow = (userId: string) =>
    and(
      eq(credentials.kind, "mcp_user_token"),
      eq(credentials.provider, "notion"),
      eq(credentials.keyId, userId),
    );

  test("un jeton rangé avant un changement de client : la révocation part, mais le registre dit le doute", async () => {
    await database
      .insert(mcpServers)
      .values({
        id: "notion",
        title: "Notion",
        vendor: "Notion",
        url: "https://mcp.notion.com/mcp",
        provenance: "first-party",
      })
      .onConflictDoNothing();
    await store.registerOAuthClient({
      serverId: "notion",
      client: NOTION_CLIENT,
      by: ADMIN,
    });
    const hana = aliceId;
    const ivan = fannyId;
    const lea = leaId;
    await connect("notion", hana);
    // Le client change : un client refusé, ou un administrateur qui en colle un autre.
    await store.registerOAuthClient({
      serverId: "notion",
      client: NOTION_CLIENT_AFTER,
      by: ADMIN,
    });
    await connect("notion", ivan);
    await connect("notion", lea);
    // Les dates : le premier client vivant jusqu'à il y a une heure, le jeton de Hana rangé il y a
    // deux heures (avec le premier client), celui d'Ivan maintenant (avec le second), celui de Léa
    // cinq minutes après le changement : dans la marge d'un consentement commencé avec l'ancien.
    await database
      .update(credentials)
      .set({ createdAt: hours(3), revokedAt: hours(1) })
      .where(clientRow(NOTION_CLIENT.clientId));
    await database
      .update(credentials)
      .set({ createdAt: hours(1) })
      .where(clientRow(NOTION_CLIENT_AFTER.clientId));
    await database
      .update(credentials)
      .set({ createdAt: hours(2) })
      .where(grantRow(hana));
    await database
      .update(credentials)
      .set({ createdAt: new Date(hours(1).getTime() + 5 * 60_000) })
      .where(grantRow(lea));

    await store.retireConnectionsFor(hana, ADMIN);
    await store.retireConnectionsFor(ivan, ADMIN);
    await store.retireConnectionsFor(lea, ADMIN);

    // La révocation part chez Notion dans les trois cas, avec le client d'aujourd'hui.
    for (const userId of [hana, ivan, lea]) {
      const requests = sentFor("notion", userId);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.form.client_id).toBe(NOTION_CLIENT_AFTER.clientId);
    }
    // Notion a répondu 200 aux deux. Seul le jeton d'Ivan est sûrement celui de ce client.
    const [doute] = await disconnectionsOf(hana, "notion");
    expect(doute).toMatchObject({
      reason: "person_removed",
      vendorRevocationRequested: false,
      revocationFailure: "client_unverified",
    });
    const [revoque] = await disconnectionsOf(ivan, "notion");
    expect(revoque).toMatchObject({
      reason: "person_removed",
      vendorRevocationRequested: true,
    });
    expect(revoque).not.toHaveProperty("revocationFailure");
    const [marge] = await disconnectionsOf(lea, "notion").then((rows) =>
      rows.filter((row) => row.reason === "person_removed"),
    );
    expect(marge).toMatchObject({
      vendorRevocationRequested: false,
      revocationFailure: "client_unverified",
    });
  });

  test("au retrait du connecteur, de même : le doute pour le jeton de l'ancien client", async () => {
    const jules = brunoId;
    const kim = carlaId;
    await connect("notion", jules);
    await connect("notion", kim);
    await database
      .update(credentials)
      .set({ createdAt: hours(2) })
      .where(grantRow(jules));

    await store.removeServer("notion", ADMIN);

    const [doute] = await disconnectionsOf(jules, "notion").then((rows) =>
      rows.filter((row) => row.reason === "mcp_server_removed"),
    );
    expect(doute).toMatchObject({
      vendorRevocationRequested: false,
      revocationFailure: "client_unverified",
    });
    const [revoque] = await disconnectionsOf(kim, "notion").then((rows) =>
      rows.filter((row) => row.reason === "mcp_server_removed"),
    );
    expect(revoque).toMatchObject({ vendorRevocationRequested: true });
  });
});
