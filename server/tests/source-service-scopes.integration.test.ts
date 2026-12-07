// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomInt, randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { createAuditStore } from "../src/audit";
import { createRequireUser } from "../src/auth/guards";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import { mcpServers, mcpTools, sourceServiceScopes } from "../src/db/schema";
import { createPluginRoutes } from "../src/plugins/routes";
import { createPluginStore } from "../src/plugins/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const services = ["Finances", "Ressources humaines"];
const identifiant = `source-service-${randomUUID()}`;
const debut = randomInt(100_000_000, 900_000_000);
const collections = [
  `search_collection_${debut}`,
  `search_collection_${debut + 1}`,
];
const store = createPluginStore({
  database,
  declaredSourceServices: services,
  auditStore: createAuditStore(database),
  credentials: createCredentialStore(database),
  brokerProvider: "composio",
  encryptionKey: "x".repeat(44),
  policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
});
function requete(id: string, role: "admin" | "user", body?: unknown) {
  const requireUser = createRequireUser(
    {
      handler: () => new Response(),
      api: {
        getSession: async () => ({
          user: { id: role, email: `${role}@example.invalid` },
        }),
      },
    },
    { rolesForUser: async () => [role] },
  );
  const app = createPluginRoutes(store, requireUser, async () => false);
  return app.request(`/servers/${id}/source-services`, {
    method: body === undefined ? "GET" : "PUT",
    ...(body === undefined
      ? {}
      : {
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
}
let albertCree = false;
beforeAll(async () => {
  await database.insert(mcpServers).values({
    id: identifiant,
    title: "Source fictive",
    vendor: "Exemple",
    provenance: "custom",
    url: "https://source.example.invalid",
  });
  const inserted = await database
    .insert(mcpServers)
    .values({
      id: "albert",
      title: "Collections Albert",
      vendor: "Albert (DINUM)",
      url: "builtin://albert/",
    })
    .onConflictDoNothing()
    .returning({ id: mcpServers.id });
  albertCree = inserted.length > 0;
  await database
    .insert(mcpTools)
    .values(collections.map((name) => ({ serverId: "albert", name })));
});
afterAll(async () => {
  try {
    await database
      .delete(sourceServiceScopes)
      .where(
        and(
          eq(sourceServiceScopes.serverId, "albert"),
          inArray(sourceServiceScopes.toolName, collections),
        ),
      );
    await database
      .delete(mcpTools)
      .where(
        and(
          eq(mcpTools.serverId, "albert"),
          inArray(mcpTools.name, collections),
        ),
      );
    await database
      .delete(mcpServers)
      .where(
        inArray(
          mcpServers.id,
          albertCree ? [identifiant, "albert"] : [identifiant],
        ),
      );
  } finally {
    await database.$client.close();
  }
});

test("l'administrateur classe une application dans un service déclaré, commune ou sans périmètre", async () => {
  const etat = (scope: unknown) => ({
    services,
    sources: [{ toolName: null, scope }],
  });
  const finances = { kind: "service", name: "Finances" } as const;
  const commun = { kind: "common" } as const;
  expect(await (await requete(identifiant, "admin")).json()).toEqual(
    etat(null),
  );
  for (const scope of [finances, commun, null]) {
    const reponse = await requete(identifiant, "admin", {
      toolName: null,
      scope,
    });
    expect(reponse.status).toBe(200);
    expect(await reponse.json()).toEqual(etat(scope));
    expect(await store.getSourceServiceScope(identifiant, null)).toEqual(scope);
  }
  await store.setSourceServiceScope(identifiant, null, finances);
  for (const body of [
    { toolName: null, scope: { kind: "service", name: "Service inconnu" } },
    { toolName: null, scope: { kind: "common", name: "Finances" } },
    { toolName: "outil", scope: commun },
    { toolName: null },
  ]) {
    expect((await requete(identifiant, "admin", body)).status).toBe(400);
  }
  expect((await requete(identifiant, "user")).status).toBe(403);
  expect(
    (await requete(identifiant, "user", { toolName: null, scope: null }))
      .status,
  ).toBe(403);
  expect(await store.getSourceServiceScope(identifiant, null)).toEqual(
    finances,
  );
});

test("une collection garde son périmètre après redécouverte, indépendamment des autres collections", async () => {
  const [une, deux] = collections;
  if (!une || !deux) throw new Error("Deux collections sont requises.");
  const scope = { kind: "service", name: "Finances" } as const;
  const reponse = await requete("albert", "admin", { toolName: une, scope });
  expect(reponse.status).toBe(200);
  const classement = await reponse.json();
  expect(classement.sources).toContainEqual({ toolName: une, scope });
  expect(classement.sources).toContainEqual({ toolName: deux, scope: null });
  expect(
    (
      await requete("albert", "admin", {
        toolName: null,
        scope: { kind: "common" },
      })
    ).status,
  ).toBe(400);
  expect(await store.getSourceServiceScope("albert", null)).toBeNull();
  await database
    .delete(mcpTools)
    .where(and(eq(mcpTools.serverId, "albert"), eq(mcpTools.name, une)));
  expect(
    (await requete("albert", "admin", { toolName: une, scope: null })).status,
  ).toBe(400);
  await database.insert(mcpTools).values({ serverId: "albert", name: une });
  const apres = await (await requete("albert", "admin")).json();
  expect(await store.getSourceServiceScope("albert", une)).toEqual(scope);
  expect(apres.sources).toContainEqual({ toolName: une, scope });
  expect(apres.sources).toContainEqual({ toolName: deux, scope: null });
});
