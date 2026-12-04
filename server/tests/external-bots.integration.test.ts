// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { UnavailableAgent } from "@openbot/toolkit/copilotkit/agents";
import { and, eq, inArray, like } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import {
  EXTERNAL_ENDPOINT_NOT_ADMIN,
  EXTERNAL_ENDPOINT_OWNER_NOT_ADMIN,
  endpointForRecord,
  isExternalEndpoint,
  mayRunExternalBot,
  ownerRoleOf,
} from "../src/agents/external-endpoint";
import { createAgentProfileStore } from "../src/agents/profile-store";
import { createAgentRoutes } from "../src/agents/routes";
import {
  createRuntimeAgentLoader,
  recordExternalRunRefusal,
} from "../src/agents/runtime-agents";
import { createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  auditEvents,
  deploymentPackages,
  userRoles,
  users,
} from "../src/db/schema";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/**
 * Collègues IA à adresse externe réservés aux administrateurs, contre un vrai PostgreSQL.
 *
 * Les promesses (voir `server/src/agents/external-endpoint.ts`) : un non-administrateur ne peut ni
 * créer, ni repointer, ni dupliquer, ni essayer un collègue IA à adresse externe, et chaque refus
 * est au registre ; un administrateur le peut, et son collègue IA externe publié sert à tous ; au
 * lancement, un collègue IA externe ne part que si son propriétaire est administrateur maintenant
 * ou s'il vient du paquet de l'exploitant, quelle que soit la façon dont la ligne est arrivée en
 * base ; et le collègue IA d'un non-administrateur sans adresse, celui de tout le monde, part
 * toujours.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const managedEndpoint = new URL("https://managed.example.test/ag-ui");
const store = createAgentProfileStore(database, managedEndpoint);
const auditStore = createAuditStore(database);
const suite = randomUUID().slice(0, 8);
const outside = "https://agent.example.com/ag-ui";
// Le harnais choisi à l'installation (`PICKED_HARNESS_IMAGE`) : le déploiement le fait tourner
// lui-même, il n'est donc pas externe, ni pour les routes ni pour le chargeur.
const pickedHarness = new URL("https://harness.example.com/ag-ui");

const launchRefusals: { agentId: string; endpoint: string }[] = [];
const loadAgents = createRuntimeAgentLoader(
  database,
  undefined,
  { endpoint: managedEndpoint, token: "managed-token", alsoRun: pickedHarness },
  ({ agentId, endpoint }) => launchRefusals.push({ agentId, endpoint }),
);

const admin = {
  id: `ext-admin-${suite}`,
  email: `ext-admin-${suite}@example.test`,
  role: "admin" as const,
};
const member = {
  id: `ext-member-${suite}`,
  email: `ext-member-${suite}@example.test`,
  role: "user" as const,
};
const colleague = {
  id: `ext-colleague-${suite}`,
  email: `ext-colleague-${suite}@example.test`,
  role: "user" as const,
};
type Actor = typeof admin | typeof member | typeof colleague;
let packageId: string | undefined;

beforeAll(async () => {
  for (const person of [admin, member, colleague]) {
    await database
      .insert(users)
      .values({ id: person.id, email: person.email, name: person.id });
    await database
      .insert(userRoles)
      .values({ userId: person.id, role: person.role });
  }
});

afterAll(async () => {
  const made = await database
    .select({ id: agentProfiles.agentId })
    .from(agentProfiles)
    .where(
      inArray(agentProfiles.ownerUserId, [admin.id, member.id, colleague.id]),
    );
  const ids = [
    ...made.map((row) => row.id),
    ...(
      await database
        .select({ id: agents.id })
        .from(agents)
        .where(like(agents.id, `ext-${suite}%`))
    ).map((row) => row.id),
  ];
  if (ids.length) await database.delete(agents).where(inArray(agents.id, ids));
  if (packageId) {
    await database
      .delete(deploymentPackages)
      .where(eq(deploymentPackages.id, packageId));
  }
  // Les lignes du registre sont en ajout seul et restent, comme celles des autres suites.
  await database.delete(users).where(like(users.email, `%${suite}%`));
  await database.$client.end({ timeout: 5 });
});

function appFor(actor: Actor, routesStore = store) {
  const app = new Hono<{ Variables: AppVariables }>();
  const requireUser: MiddlewareHandler<{ Variables: AppVariables }> = async (
    context,
    next,
  ) => {
    context.set("actor", actor);
    await next();
  };
  app.route(
    "/api/agents",
    createAgentRoutes(
      routesStore,
      requireUser,
      false,
      auditStore,
      new Set(),
      undefined,
      true,
      managedEndpoint.toString(),
      undefined,
      { token: "managed-token", endpoints: [managedEndpoint, pickedHarness] },
    ),
  );
  return app;
}

const call = (
  actor: Actor,
  method: string,
  path: string,
  body?: unknown,
  routesStore = store,
) =>
  appFor(actor, routesStore).request(`http://openbot.test${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const form = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  title: "",
  roleDescription: "Répond aux questions de l'équipe.",
  visibility: "private",
  ...extra,
});

async function createBot(actor: Actor, body: Record<string, unknown>) {
  const response = await call(actor, "POST", "/api/agents", body);
  expect(response.status).toBe(201);
  return ((await response.json()) as { agent: { id: string } }).agent;
}

async function refusals(actorId: string, attempted: string) {
  const rows = await database
    .select()
    .from(auditEvents)
    .where(
      and(
        eq(auditEvents.eventType, "bot.external_endpoint_refused"),
        eq(auditEvents.actorUserId, actorId),
      ),
    );
  return rows.filter(
    (row) => (row.payload as { attempted?: unknown }).attempted === attempted,
  );
}

async function storedEndpoint(agentId: string) {
  const [row] = await database
    .select({ configuration: agents.configuration })
    .from(agents)
    .where(eq(agents.id, agentId));
  return (row?.configuration as { endpoint?: string } | undefined)?.endpoint;
}

async function registered(actor: Actor, agentId: string) {
  return (await loadAgents(actor)).find((agent) => agent.id === agentId);
}

describe("la règle", () => {
  test("externe = présente et pas une adresse du déploiement", () => {
    expect(isExternalEndpoint(outside, [managedEndpoint])).toBe(true);
    expect(
      isExternalEndpoint(managedEndpoint.toString(), [managedEndpoint]),
    ).toBe(false);
    // La création écrit l'adresse du collègue IA intégré telle que `URL` l'écrit ; la barre finale
    // ne la rend pas externe.
    expect(
      isExternalEndpoint(`${managedEndpoint.toString()}/`, [managedEndpoint]),
    ).toBe(false);
    expect(isExternalEndpoint("", [managedEndpoint])).toBe(false);
    expect(isExternalEndpoint(null, [managedEndpoint])).toBe(false);
    // Sans collègue IA intégré, toute adresse est externe.
    expect(isExternalEndpoint(outside, [undefined])).toBe(true);
  });

  test("le registre garde l'adresse sans identifiants ni chaîne de requête", () => {
    expect(
      endpointForRecord(
        "https://user:secret@agent.example.com/ag-ui?api_key=k#x",
      ),
    ).toBe("https://agent.example.com/ag-ui");
    expect(endpointForRecord(" pas une adresse ")).toBe("pas une adresse");
  });

  test("en mode mono-utilisateur, le propriétaire est administrateur", () => {
    expect(ownerRoleOf({ userId: "p", adminRow: false }, true)).toBe("admin");
    expect(ownerRoleOf({ userId: "p", adminRow: false }, false)).toBe("user");
    expect(ownerRoleOf({ userId: "p", adminRow: true }, false)).toBe("admin");
    expect(ownerRoleOf({ userId: null, adminRow: false }, true)).toBe(null);
  });

  test("fermée par défaut au lancement", () => {
    expect(mayRunExternalBot(null)).toBe(false);
    expect(mayRunExternalBot({ ownerRole: null, fromPackage: false })).toBe(
      false,
    );
    expect(mayRunExternalBot({ ownerRole: "user", fromPackage: false })).toBe(
      false,
    );
    expect(mayRunExternalBot({ ownerRole: "admin", fromPackage: false })).toBe(
      true,
    );
    expect(mayRunExternalBot({ ownerRole: null, fromPackage: true })).toBe(
      true,
    );
  });
});

describe("un non-administrateur", () => {
  test("ne crée pas de collègue IA externe, lit pourquoi en français, et le refus est au registre", async () => {
    const before = await refusals(member.id, "create");
    const response = await call(
      member,
      "POST",
      "/api/agents",
      form(`Externe ${suite}`, { endpoint: outside }),
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: EXTERNAL_ENDPOINT_NOT_ADMIN,
      refusal: "external_endpoint",
    });
    const made = await database
      .select({ id: agentProfiles.agentId })
      .from(agentProfiles)
      .innerJoin(agents, eq(agents.id, agentProfiles.agentId))
      .where(
        and(
          eq(agentProfiles.ownerUserId, member.id),
          eq(agents.name, `Externe ${suite}`),
        ),
      );
    expect(made).toEqual([]);
    const after = await refusals(member.id, "create");
    expect(after.length).toBe(before.length + 1);
    expect(after.at(-1)?.payload).toMatchObject({
      reason: "not_admin",
      attempted: "create",
      endpoint: outside,
    });
  });

  test("crée toujours un collègue IA sans adresse, et il part au lancement", async () => {
    const bot = await createBot(member, form(`Interne ${suite}`));
    // Écrit à l'adresse du collègue IA intégré : la règle ne doit pas le prendre pour externe.
    expect(await storedEndpoint(bot.id)).toBe(managedEndpoint.toString());
    const agent = await registered(member, bot.id);
    expect(agent?.type).toBe("remote_ag_ui");
  });

  test("crée un collègue IA sur le harnais choisi à l'installation, et il part au lancement", async () => {
    const bot = await createBot(
      member,
      form(`Harnais ${suite}`, { endpoint: pickedHarness.toString() }),
    );
    expect(await storedEndpoint(bot.id)).toBe(pickedHarness.toString());
    const agent = await registered(member, bot.id);
    expect(agent?.type).toBe("remote_ag_ui");
  });

  test("ne repointe pas son collègue IA vers une adresse externe", async () => {
    const bot = await createBot(member, form(`Repointé ${suite}`));
    const before = await refusals(member.id, "update");
    const response = await call(
      member,
      "PATCH",
      `/api/agents/${bot.id}`,
      form(`Repointé ${suite}`, { endpoint: outside }),
    );
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: string }).error).toBe(
      EXTERNAL_ENDPOINT_NOT_ADMIN,
    );
    expect(await storedEndpoint(bot.id)).toBe(managedEndpoint.toString());
    expect((await refusals(member.id, "update")).length).toBe(
      before.length + 1,
    );
  });

  test("ne duplique pas le collègue IA externe qu'un administrateur a publié", async () => {
    const shared = await createBot(
      admin,
      form(`Publié ${suite}`, { endpoint: outside, visibility: "public" }),
    );
    const before = await refusals(member.id, "duplicate");
    const response = await call(
      member,
      "POST",
      `/api/agents/${shared.id}/duplicate`,
    );
    expect(response.status).toBe(403);
    expect((await refusals(member.id, "duplicate")).length).toBe(
      before.length + 1,
    );
    const copies = await database
      .select({ id: agentProfiles.agentId })
      .from(agentProfiles)
      .innerJoin(agents, eq(agents.id, agentProfiles.agentId))
      .where(
        and(
          eq(agentProfiles.ownerUserId, member.id),
          eq(agents.name, `Publié ${suite}`),
        ),
      );
    expect(copies).toEqual([]);
  });

  // Qu'aucune requête ne parte, `agent-on-this-machine.test.ts` le montre avec un agent qui écoute.
  test("n'essaie pas une adresse externe : 403, et le refus est au registre", async () => {
    const before = await refusals(member.id, "test");
    const response = await call(member, "POST", "/api/agents/test-connection", {
      endpoint: outside,
    });
    expect(response.status).toBe(403);
    expect((await refusals(member.id, "test")).length).toBe(before.length + 1);
  });

  test("une coquille à l'essai de connexion donne la vraie raison, sans refus au registre", async () => {
    const before = await refusals(member.id, "test");
    const response = await call(member, "POST", "/api/agents/test-connection", {
      endpoint: "htp://agent.example.com/ag-ui",
    });
    expect(response.status).toBe(200);
    expect(((await response.json()) as { ok: boolean }).ok).toBe(false);
    expect((await refusals(member.id, "test")).length).toBe(before.length);
  });
});

describe("un administrateur", () => {
  test("crée un collègue IA externe, le publie, et il part pour tout le monde", async () => {
    const bot = await createBot(
      admin,
      form(`Admin externe ${suite}`, {
        endpoint: outside,
        visibility: "public",
      }),
    );
    expect(await storedEndpoint(bot.id)).toBe(outside);
    for (const actor of [admin, member, colleague]) {
      const agent = await registered(actor, bot.id);
      expect(agent?.type).toBe("remote_ag_ui");
    }
  });

  test("duplique un collègue IA externe, et la copie part", async () => {
    const bot = await createBot(
      admin,
      form(`Source ${suite}`, { endpoint: outside }),
    );
    const response = await call(
      admin,
      "POST",
      `/api/agents/${bot.id}/duplicate`,
    );
    expect(response.status).toBe(201);
    const copy = ((await response.json()) as { agent: { id: string } }).agent;
    expect((await registered(admin, copy.id))?.type).toBe("remote_ag_ui");
  });

  test("ne pose pas d'adresse externe sur le collègue IA d'un non-administrateur", async () => {
    const bot = await createBot(member, form(`À autrui ${suite}`));
    const before = await refusals(admin.id, "update");
    const response = await call(
      admin,
      "PATCH",
      `/api/agents/${bot.id}`,
      form(`À autrui ${suite}`, { endpoint: outside }),
    );
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: string }).error).toBe(
      EXTERNAL_ENDPOINT_OWNER_NOT_ADMIN,
    );
    expect(await storedEndpoint(bot.id)).toBe(managedEndpoint.toString());
    const after = await refusals(admin.id, "update");
    expect(after.length).toBe(before.length + 1);
    expect(after.at(-1)?.payload).toMatchObject({ reason: "owner_not_admin" });
  });

  test("repointe son propre collègue IA vers une adresse externe", async () => {
    const bot = await createBot(admin, form(`Le sien ${suite}`));
    const response = await call(
      admin,
      "PATCH",
      `/api/agents/${bot.id}`,
      form(`Le sien ${suite}`, { endpoint: outside }),
    );
    expect(response.status).toBe(200);
    expect(await storedEndpoint(bot.id)).toBe(outside);
  });
});

describe("au lancement, quelle que soit l'origine de la ligne", () => {
  /** Une ligne écrite sans passer par les routes : ancienne donnée, import, écriture directe. */
  async function insertExternal(
    ownerUserId: string | null,
    options: {
      packageId?: string;
      type?: "remote_ag_ui" | "remote_mastra";
      endpoint?: string;
    } = {},
  ) {
    const id = `ext-${suite}-${randomUUID().slice(0, 8)}`;
    await database.insert(agents).values({
      id,
      name: `Ancien ${id}`,
      type: options.type ?? "remote_ag_ui",
      configuration: { endpoint: options.endpoint ?? outside },
      ...(options.packageId ? { packageId: options.packageId } : {}),
    });
    await database.insert(agentProfiles).values({
      agentId: id,
      ownerUserId,
      title: "",
      roleDescription: "Ancien collègue IA externe.",
      avatarSeed: id,
      visibility: "public",
    });
    return id;
  }

  test("l'ancien collègue IA externe d'un non-administrateur est refusé, en français, et le lancement va au registre", async () => {
    const id = await insertExternal(member.id);
    for (const actor of [member, admin]) {
      const agent = await registered(actor, id);
      expect(agent?.type).toBe("unavailable");
      if (agent?.type !== "unavailable") throw new Error("not refused");
      expect(agent.reason).toContain("ne peut pas être lancé");
      expect(agent.reason).toContain("administrateur");
    }
    const agent = await registered(member, id);
    if (agent?.type !== "unavailable") throw new Error("not refused");
    // Chargé n'est pas lancé : rien au registre tant que personne ne le lance.
    expect(launchRefusals.filter((row) => row.agentId === id)).toEqual([]);
    const runtime = new UnavailableAgent(agent).clone();
    expect(() => runtime.run()).toThrow(agent.reason);
    expect(launchRefusals.filter((row) => row.agentId === id)).toEqual([
      { agentId: id, endpoint: outside },
    ]);
  });

  /*
   * Le registre tel que le serveur le branche (`recordExternalRunRefusal`, `index.ts`), et non un
   * rappel du test : une ligne par lancement, l'adresse sans secret, l'auteur sauf le compte local.
   */
  test("par le branchement du serveur, chaque lancement refusé est au registre", async () => {
    const localAccount = colleague.id;
    const production = createRuntimeAgentLoader(
      database,
      undefined,
      {
        endpoint: managedEndpoint,
        token: "managed-token",
        alsoRun: pickedHarness,
      },
      recordExternalRunRefusal(auditStore, localAccount),
    );
    const id = await insertExternal(member.id, {
      endpoint: "https://user:secret@agent.example.com/ag-ui?token=abc",
    });
    const launched = async () =>
      (
        await database
          .select()
          .from(auditEvents)
          .where(
            and(
              eq(auditEvents.eventType, "bot.external_endpoint_refused"),
              eq(auditEvents.targetId, id),
            ),
          )
      ).map((row) => ({
        targetType: row.targetType,
        actorUserId: row.actorUserId,
        payload: row.payload,
      }));
    for (const actor of [member, colleague]) {
      const agent = (await production(actor)).find((one) => one.id === id);
      if (agent?.type !== "unavailable") throw new Error("not refused");
      expect(() => new UnavailableAgent(agent).clone().run()).toThrow(
        agent.reason,
      );
    }
    // L'écriture ne bloque pas le refus : on l'attend en relisant la base.
    let rows = await launched();
    for (let tries = 0; rows.length < 2 && tries < 100; tries += 1) {
      await Bun.sleep(20);
      rows = await launched();
    }
    const of = (actorId: string) => ({
      targetType: "agent",
      actorUserId: actorId === localAccount ? null : actorId,
      payload: {
        bot: id,
        actor: actorId,
        reason: "owner_not_admin",
        attempted: "run",
        endpoint: "https://agent.example.com/ag-ui",
      },
    });
    expect(rows).toHaveLength(2);
    expect(rows).toContainEqual(of(member.id));
    expect(rows).toContainEqual(of(colleague.id));
  });

  test("son propriétaire peut encore le renommer sans le repointer, et il reste refusé", async () => {
    const id = await insertExternal(member.id);
    await database
      .update(agentProfiles)
      .set({ visibility: "private" })
      .where(eq(agentProfiles.agentId, id));
    const response = await call(
      member,
      "PATCH",
      `/api/agents/${id}`,
      form("Renommé", { endpoint: outside }),
    );
    expect(response.status).toBe(200);
    expect((await registered(member, id))?.type).toBe("unavailable");
  });

  test("un collègue IA externe Mastra d'un non-administrateur est refusé aussi", async () => {
    const id = await insertExternal(member.id, { type: "remote_mastra" });
    expect((await registered(member, id))?.type).toBe("unavailable");
  });

  test("un collègue IA externe sans propriétaire ni paquet est refusé", async () => {
    const id = await insertExternal(null);
    expect((await registered(admin, id))?.type).toBe("unavailable");
  });

  test("celui du paquet de l'exploitant part", async () => {
    const [deploymentPackage] = await database
      .insert(deploymentPackages)
      .values({
        tenantId: `ext-tenant-${suite}`,
        sourcePath: "test/external-bots",
        checksum: randomUUID(),
      })
      .returning();
    packageId = deploymentPackage?.id;
    const id = await insertExternal(null, { packageId });
    expect((await registered(member, id))?.type).toBe("remote_ag_ui");
  });

  test("l'administrateur qui perd son rôle voit ses collègues IA externes refusés au lancement suivant", async () => {
    const demoted = {
      id: `ext-demoted-${suite}`,
      email: `ext-demoted-${suite}@example.test`,
      role: "admin" as const,
    };
    await database
      .insert(users)
      .values({ id: demoted.id, email: demoted.email, name: demoted.id });
    await database
      .insert(userRoles)
      .values({ userId: demoted.id, role: "admin" });
    const id = await insertExternal(demoted.id);
    expect((await registered(admin, id))?.type).toBe("remote_ag_ui");
    await database
      .delete(userRoles)
      .where(
        and(eq(userRoles.userId, demoted.id), eq(userRoles.role, "admin")),
      );
    await database
      .insert(userRoles)
      .values({ userId: demoted.id, role: "user" });
    expect((await registered(admin, id))?.type).toBe("unavailable");
    await database.delete(agents).where(eq(agents.id, id));
  });
});

/**
 * Le mode mono-utilisateur (`OPENBOT_SINGLE_USER`, celui de `.env.example`) : la seule personne est
 * un administrateur sans ligne dans `user_roles` (`auth/dev-actor.ts`). Ses collègues IA externes
 * partent, et elle peut les repointer ; hors de ce mode, la même ligne serait refusée.
 */
describe("en mode mono-utilisateur", () => {
  const solo = {
    id: `ext-solo-${suite}`,
    email: `ext-solo-${suite}@example.test`,
    role: "admin" as const,
  };
  const soloStore = createAgentProfileStore(
    database,
    managedEndpoint,
    undefined,
    { singleUser: true },
  );
  const soloLoader = createRuntimeAgentLoader(
    database,
    undefined,
    {
      endpoint: managedEndpoint,
      token: "managed-token",
      alsoRun: pickedHarness,
    },
    undefined,
    { singleUser: true },
  );
  const made: string[] = [];

  beforeAll(async () => {
    await database
      .insert(users)
      .values({ id: solo.id, email: solo.email, name: solo.id });
  });
  afterAll(async () => {
    if (made.length)
      await database.delete(agents).where(inArray(agents.id, made));
  });

  test("la seule personne lance et repointe son collègue IA externe ; hors de ce mode, elle serait refusée", async () => {
    const created = await call(
      solo,
      "POST",
      "/api/agents",
      form(`Solo ${suite}`, { endpoint: outside }),
      soloStore,
    );
    expect(created.status).toBe(201);
    const bot = ((await created.json()) as { agent: { id: string } }).agent;
    made.push(bot.id);
    const loaded = (await soloLoader(solo)).find(
      (agent) => agent.id === bot.id,
    );
    expect(loaded?.type).toBe("remote_ag_ui");
    const repointed = await call(
      solo,
      "PATCH",
      `/api/agents/${bot.id}`,
      form(`Solo ${suite}`, { endpoint: "https://other.example.com/ag-ui" }),
      soloStore,
    );
    expect(repointed.status).toBe(200);

    // En équipe, sans ligne de rôle, la même personne n'est pas administrateur.
    expect((await registered(solo, bot.id))?.type).toBe("unavailable");
    const refused = await call(
      solo,
      "PATCH",
      `/api/agents/${bot.id}`,
      form(`Solo ${suite}`, { endpoint: outside }),
    );
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: string }).error).toBe(
      EXTERNAL_ENDPOINT_OWNER_NOT_ADMIN,
    );
  });
});
