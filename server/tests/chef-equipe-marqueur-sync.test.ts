// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { droitsDuPaquetMethods } from "../src/agents/droits-du-paquet";
import { createAgentProfileStore } from "../src/agents/profile-store";
import { createApp } from "../src/app";
import { createAuditStore } from "../src/audit";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import { agents, deploymentPackages, pluginGrants } from "../src/db/schema";
import { createPluginStore } from "../src/plugins/store";
import {
  type LoadedTenantPackage,
  synchronizeTenantPackage,
} from "../src/tenant-package";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

/*
 * Escouade (#81, spec 16) : l'origine des droits `bot` d'un collègue IA, par les vrais magasins et la
 * synchronisation du paquet. Le marqueur de chef d'équipe est retiré : sa route n'existe plus, et la
 * page d'un collègue n'en dit rien. Le fichier garde son nom, celui que cite le banc
 * `mutants-chef-equipe.ts`.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const team = droitsDuPaquetMethods(database);
const createdAgentIds: string[] = [];
const createdTenantIds: string[] = [];

afterEach(async () => {
  const ids = createdAgentIds.splice(0);
  if (ids.length > 0)
    await database.delete(agents).where(inArray(agents.id, ids));
  const tenants = createdTenantIds.splice(0);
  if (tenants.length > 0) {
    await database
      .delete(deploymentPackages)
      .where(inArray(deploymentPackages.tenantId, tenants));
  }
});

afterAll(async () => {
  await database.$client.close();
});

type Agent = LoadedTenantPackage["agents"][number];

function agent(id: string, overrides: Partial<Agent> = {}): Agent {
  return {
    id,
    name: id,
    title: "Collègue",
    roleDescription: "Aide.",
    type: "built_in",
    configuration: { systemPrompt: "Aide." },
    skills: [],
    ...overrides,
  };
}

/** Un paquet à trois collègues : un chef qui peut solliciter `a`, et deux spécialistes `a` et `b`. */
function packaged() {
  const suffix = randomUUID().slice(0, 8);
  const ids = { chef: `chef-${suffix}`, a: `a-${suffix}`, b: `b-${suffix}` };
  createdAgentIds.push(ids.chef, ids.a, ids.b);
  const tenantId = randomUUID();
  createdTenantIds.push(tenantId);
  const loaded: LoadedTenantPackage = {
    tenantId,
    formerTenantIds: [],
    productName: "Escouade",
    stylesheet: null,
    agents: [agent(ids.chef, { canAsk: [ids.a] }), agent(ids.a), agent(ids.b)],
    omittedAgentIds: [],
    channels: [],
    model: {
      provider: "openai",
      credentialSecretRef: "openai-key",
      defaultModel: "gpt-5.6-terra",
    },
    knowledgeSources: [],
    skills: [],
    themeCss: "",
    sourcePath: `/test/${randomUUID()}`,
    checksum: randomUUID(),
  };
  return { ids, loaded };
}

async function configurationOf(agentId: string) {
  const [row] = await database
    .select({ configuration: agents.configuration })
    .from(agents)
    .where(eq(agents.id, agentId));
  return row?.configuration;
}

describe("les droits `bot` qui viennent du paquet", () => {
  test("seuls ceux que le paquet déclare, pas ceux d'un administrateur", async () => {
    const { ids, loaded } = packaged();
    await synchronizeTenantPackage(database, loaded);
    await database.insert(pluginGrants).values({
      kind: "bot",
      ref: ids.b,
      agentId: ids.chef,
      grantedBy: "un-administrateur",
    });
    // Un droit de compétence du paquet n'est pas un droit `bot`.
    await database.insert(pluginGrants).values({
      kind: "skill",
      ref: `competence-${randomUUID()}`,
      agentId: ids.chef,
      grantedBy: "tenant-package",
    });
    expect(await team.packageBotGrants(ids.chef)).toEqual([ids.a]);
    expect(await team.packageBotGrants(ids.a)).toEqual([]);
  });
});

describe("le câblage de `createApp`", () => {
  /*
   * Les vrais magasins, branchés comme en service : le magasin des collègues en 10e position, celui
   * des plugins en 15e (voir `plugin-routes.integration.test.ts`). Les tests ci-dessus passent
   * `team` à la main ; seul celui-ci prouve que `app.ts` le donne à la page d'un collègue.
   */
  function served() {
    const config = loadConfig(testEnvironment());
    return createApp(
      config,
      {
        handler: () => new Response(null, { status: 204 }),
        api: {
          getSession: async () => ({
            user: {
              id: "admin-81-app",
              email: "admin-app@escouade.test",
              name: "Administratrice",
              image: null,
            },
          }),
        },
      } as never,
      { rolesForUser: async () => ["admin"] },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      createAgentProfileStore(database, config.managedAgent?.endpoint),
      undefined,
      undefined,
      undefined,
      undefined,
      createPluginStore({
        brokerProvider: "composio",
        database,
        auditStore: createAuditStore(database),
        // Jamais appelés : ni la page d'un collègue ni le marqueur ne touchent à un secret.
        credentials: {
          readSecret: async () => {
            throw new Error("ce test ne lit pas de secret");
          },
          create: async () => {
            throw new Error("ce test n'écrit pas de secret");
          },
          revoke: async () => {
            throw new Error("ce test ne révoque pas de secret");
          },
        } as never,
        encryptionKey: "x".repeat(44),
        policy: () => ({ mode: "enforce", deny: [], allow: ["true"] }),
      }),
    );
  }

  test("la page d'un collègue lit les droits du paquet, sans marqueur ; la route du marqueur n'existe plus", async () => {
    const { ids, loaded } = packaged();
    await synchronizeTenantPackage(database, loaded);
    const app = served();

    const page = await app.request(
      `http://escouade.test/api/agents/${ids.chef}/handoff`,
    );
    expect(page.status).toBe(200);
    const { handoff } = (await page.json()) as {
      handoff: Record<string, unknown>;
    };
    expect(handoff).not.toHaveProperty("teamLead");
    expect(handoff.fromPackage).toEqual([ids.a]);

    const marked = await app.request(
      `http://escouade.test/api/agents/${ids.a}/team-lead`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ teamLead: true }),
      },
    );
    expect(marked.status).toBe(404);
    expect(await configurationOf(ids.a)).toEqual({ systemPrompt: "Aide." });
  });
});
