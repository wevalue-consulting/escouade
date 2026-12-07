// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import { createApp } from "../src/app";
import { loadConfig, loadServerConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import { auditEvents, users } from "../src/db/schema";
import { declareServices } from "../src/identity/service-declaration";
import { createServiceDirectory } from "../src/identity/services";
import { createPeopleStore } from "../src/people/store";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

import { createBootDatabase, startServer } from "./support/serveur-complet";

const db = createDatabase(testDatabaseUrl(), TEST_POOL);
const names = ["Finances", "Ressources humaines"];
const tag = crypto.randomUUID();
const empty = `Archives-${tag}`;
const directory = createServiceDirectory(db, [...names, empty], false);
const a = `a-${tag}`;
const b = `b-${tag}`;

afterAll(async () => {
  await db.delete(users).where(inArray(users.id, [a, b]));
  await db.$client.close();
});

test("une instance à plusieurs personnes demande un choix explicite", () => {
  let message: string | undefined;
  try {
    loadServerConfig(testEnvironment({ OPENBOT_SERVICES: " " }));
  } catch (error) {
    message = (error as Error).message;
  }
  expect(message).toBe(
    "Plusieurs personnes peuvent se connecter. Déclarez leurs services dans OPENBOT_SERVICES, séparés par des virgules, ou écrivez OPENBOT_SERVICES=instance si toute l'instance forme un seul service.",
  );
  expect(
    loadServerConfig(testEnvironment({ OPENBOT_SERVICES: "instance" }))
      .services,
  ).toEqual([]);
  expect(declareServices(undefined, true)).toEqual([]);
  expect(declareServices("Finances, Ressources humaines", false)).toEqual(
    names,
  );
  expect(() => declareServices("instance,Finances", false)).toThrow();
});

test("la saisie manuelle reste ouverte quand l'autorité d'organisation remplace le serveur SCIM local", () => {
  const local = testEnvironment({
    OPENBOT_SERVICES: "Finances",
    SCIM_BEARER_TOKEN: crypto.randomUUID(),
  });
  expect(loadServerConfig(local).scimEnabled).toBe(true);
  expect(
    loadServerConfig({
      ...local,
      OPENBOT_ORGANIZATION_AUTH_URL: "https://autorite.example.test",
    }).scimEnabled,
  ).toBe(false);
  expect(
    loadServerConfig({ ...local, SCIM_BEARER_TOKEN: " " }).scimEnabled,
  ).toBe(false);
});

test("le serveur à plusieurs personnes démarre seulement après la déclaration", async () => {
  const dedicated = await createBootDatabase();
  const env = testEnvironment();
  const params = {
    databaseUrl: dedicated.url,
    modelPort: 1,
    extraEnv: {
      OPENBOT_SINGLE_USER: "false",
      GOOGLE_OAUTH_CLIENT_ID: env.GOOGLE_OAUTH_CLIENT_ID!,
      GOOGLE_OAUTH_CLIENT_SECRET: env.GOOGLE_OAUTH_CLIENT_SECRET!,
      INITIAL_ADMIN_EMAILS: env.INITIAL_ADMIN_EMAILS!,
      BETTER_AUTH_URL: env.BETTER_AUTH_URL!,
      BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET!,
      OPENBOT_SERVICES: "",
    },
  };
  try {
    await expect(startServer(params)).rejects.toThrow(
      "Déclarez leurs services dans OPENBOT_SERVICES",
    );
    const running = await startServer({
      ...params,
      extraEnv: { ...params.extraEnv, OPENBOT_SERVICES: "instance" },
    });
    try {
      expect(
        (await fetch(`http://127.0.0.1:${running.port}/health`)).status,
      ).toBe(200);
    } finally {
      await running.stop();
    }
  } finally {
    await dedicated.drop();
  }
}, 160_000);

test("seul l'administrateur change le service de B et l'appel suivant le relit", async () => {
  for (const [id, service] of [
    [a, "Finances"],
    [b, "Ressources humaines"],
  ] as const) {
    await db.insert(users).values({
      id,
      name: id,
      email: `${id}@example.invalid`,
      groups: ["Lecteurs", service],
    });
  }
  expect(await directory.servicesOf(a)).toEqual(["Finances"]);
  expect(await directory.servicesOf(b)).toEqual(["Ressources humaines"]);
  const people = createPeopleStore(db, [], undefined, directory);
  function app(id: string, role: "admin" | "user") {
    return createApp(
      loadConfig(testEnvironment()),
      {
        handler: () => new Response(null, { status: 204 }),
        api: {
          getSession: async () => ({
            user: {
              id,
              name: id,
              email: `${id}@example.invalid`,
              groups: ["Finances"],
            },
          }),
        },
      } as never,
      { rolesForUser: async () => [role] },
      ...(Array.from({ length: 14 }) as never[]),
      people as never,
    );
  }
  const member = app(b, "user");
  const admin = app(a, "admin");
  const path = `/api/admin/people/${b}/services`;
  const set = (app: ReturnType<typeof createApp>, services: string[]) =>
    app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ services }),
    });
  async function myServices() {
    const resp = await member.request("/api/me");
    expect(resp.status).toBe(200);
    return (await resp.json()).user.services;
  }
  expect(await myServices()).toEqual(["Ressources humaines"]);
  expect((await set(member, ["Finances"])).status).toBe(403);
  expect((await set(admin, ["Lecteurs"])).status).toBe(400);
  expect(await directory.servicesOf(b)).toEqual(["Ressources humaines"]);
  const managed = createServiceDirectory(db, names, true);
  expect(await managed.setByAdmin(b, a, ["Finances"])).toBe("interdit");
  expect(await directory.setByAdmin(a, a, [])).toBe("interdit");
  expect((await set(admin, ["Finances"])).status).toBe(200);
  expect(await myServices()).toEqual(["Finances"]);
  const [record] = await db.select().from(users).where(eq(users.id, b));
  expect(record.groups).toEqual(["Lecteurs", "Finances"]);
  const [entry] = await db
    .select()
    .from(auditEvents)
    .where(eq(auditEvents.targetId, b));
  expect(entry.actorUserId).toBe(a);
  expect(entry.eventType).toBe("person.services_changed");
  expect(entry.payload).toEqual({
    via: "administrateur",
    avant: ["Ressources humaines"],
    apres: ["Finances"],
  });
  expect((await set(admin, [])).status).toBe(200);
  expect(await myServices()).toEqual([]);
  const listing = await admin.request(`/api/admin/people?search=${a}`);
  const page = await listing.json();
  expect(page.people.map((person: { id: string }) => person.id)).toEqual([a]);
  expect(page.directory.empty).toContain(empty);
  expect(page.directory.empty).not.toContain("Finances");
});
