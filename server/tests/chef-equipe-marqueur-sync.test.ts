// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import {
  type AgentProfileStore,
  createAgentProfileStore,
} from "../src/agents/profile-store";
import { createAgentRoutes } from "../src/agents/routes";
import { TeamLeadRefusedError, teamLeadMethods } from "../src/agents/team-lead";
import { createApp } from "../src/app";
import { createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { loadConfig } from "../src/config";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  auditEvents,
  deploymentPackages,
  pluginGrants,
} from "../src/db/schema";
import { createPluginStore } from "../src/plugins/store";
import {
  type LoadedTenantPackage,
  synchronizeTenantPackage,
} from "../src/tenant-package";
import { TEST_POOL, testDatabaseUrl } from "./support/database";
import { testEnvironment } from "./support/environment";

/*
 * Escouade (#81) : le marqueur posé ou retiré à l'écran, par la vraie écriture (`setTeamLead`), puis
 * le redémarrage (`synchronizeTenantPackage`). Le paquet l'emporte sur ce qu'il déclare, l'écran
 * ajoute : ce que l'écran pose reste, ce que le paquet déclare ne se retire pas à l'écran.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const team = teamLeadMethods(database);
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

/** Un paquet à trois collègues : un chef déclaré, et deux spécialistes `a` et `b` qui ne le sont pas. */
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
    agents: [
      agent(ids.chef, { teamLead: true, canAsk: [ids.a] }),
      agent(ids.a),
      agent(ids.b),
    ],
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

/** Un redémarrage : la même synchronisation, avec un paquet relu. */
const restart = (loaded: LoadedTenantPackage) =>
  synchronizeTenantPackage(database, { ...loaded, checksum: randomUUID() });

function withAgents(
  loaded: LoadedTenantPackage,
  change: (agent: Agent) => Agent,
): LoadedTenantPackage {
  return { ...loaded, agents: loaded.agents.map(change) };
}

async function configurationOf(agentId: string) {
  const [row] = await database
    .select({ configuration: agents.configuration })
    .from(agents)
    .where(eq(agents.id, agentId));
  return row?.configuration;
}

async function refusalOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error instanceof TeamLeadRefusedError) return error.reason;
    throw error;
  }
  return "aucun refus";
}

describe("le marqueur posé à l'écran et le redémarrage", () => {
  test("marqueur posé à l'écran sur un collègue du paquet qui ne le déclare pas, puis redémarrage : il reste", async () => {
    const { ids, loaded } = packaged();
    await synchronizeTenantPackage(database, loaded);

    expect(await team.setTeamLead(ids.a, true)).toEqual({
      changed: true,
      teamLead: {
        on: true,
        fromPackage: false,
        alsoByAdmin: false,
        markable: true,
      },
    });
    expect(await configurationOf(ids.a)).toEqual({
      systemPrompt: "Aide.",
      teamLead: true,
    });

    await restart(loaded);
    expect(await configurationOf(ids.a)).toEqual({
      systemPrompt: "Aide.",
      teamLead: true,
    });
    expect(await team.teamLeadOf(ids.a)).toEqual({
      on: true,
      fromPackage: false,
      alsoByAdmin: false,
      markable: true,
    });
    // L'autre spécialiste n'a rien reçu.
    expect(await configurationOf(ids.b)).toEqual({ systemPrompt: "Aide." });
  });

  test("marqueur retiré à l'écran, puis redémarrage : il ne revient pas", async () => {
    const { ids, loaded } = packaged();
    await synchronizeTenantPackage(database, loaded);
    await team.setTeamLead(ids.a, true);

    expect(await team.setTeamLead(ids.a, false)).toEqual({
      changed: true,
      teamLead: {
        on: false,
        fromPackage: false,
        alsoByAdmin: false,
        markable: true,
      },
    });
    await restart(loaded);
    expect(await configurationOf(ids.a)).toEqual({ systemPrompt: "Aide." });
  });

  test("un marqueur que le paquet déclare vient du paquet, ne se retire pas à l'écran, et reste au redémarrage", async () => {
    const { ids, loaded } = packaged();
    await synchronizeTenantPackage(database, loaded);
    expect(await team.teamLeadOf(ids.chef)).toEqual({
      on: true,
      fromPackage: true,
      alsoByAdmin: false,
      markable: true,
    });

    expect(await refusalOf(team.setTeamLead(ids.chef, false))).toBe(
      "from_package",
    );
    expect(await configurationOf(ids.chef)).toEqual({
      systemPrompt: "Aide.",
      teamLead: true,
      teamLeadFromPackage: true,
    });
    // Le marquer de nouveau ne change rien.
    expect((await team.setTeamLead(ids.chef, true))?.changed).toBe(false);
    await restart(loaded);
    expect((await team.teamLeadOf(ids.chef))?.on).toBe(true);
  });

  test("marqué à l'écran, puis déclaré par le paquet : le crédit et l'interrupteur restent à l'administrateur ; retiré, le paquet le redonne à son nom", async () => {
    const { ids, loaded } = packaged();
    await synchronizeTenantPackage(database, loaded);
    await team.setTeamLead(ids.a, true);
    const declared = withAgents(loaded, (row) =>
      row.id === ids.a ? { ...row, teamLead: true } : row,
    );
    await restart(declared);
    // Comme un droit `bot` accordé avant le paquet : un marqueur d'administrateur (décision du
    // pilotage, PR 146). L'écran dit que le paquet le déclare aussi.
    expect(await team.teamLeadOf(ids.a)).toEqual({
      on: true,
      fromPackage: false,
      alsoByAdmin: true,
      markable: true,
    });
    expect(await team.setTeamLead(ids.a, false)).toEqual({
      changed: true,
      teamLead: {
        on: false,
        fromPackage: false,
        alsoByAdmin: false,
        markable: true,
      },
    });
    expect(await configurationOf(ids.a)).toEqual({
      systemPrompt: "Aide.",
      teamLeadFromPackage: false,
    });

    // Le paquet le déclare toujours : au démarrage suivant, il le redonne, à son nom cette fois.
    await restart(declared);
    expect(await configurationOf(ids.a)).toEqual({
      systemPrompt: "Aide.",
      teamLead: true,
      teamLeadFromPackage: true,
    });
    expect(await team.teamLeadOf(ids.a)).toEqual({
      on: true,
      fromPackage: true,
      alsoByAdmin: false,
      markable: true,
    });
    expect(await refusalOf(team.setTeamLead(ids.a, false))).toBe(
      "from_package",
    );
  });

  test("marqué à l'écran, déclaré, puis plus déclaré : le marqueur de l'administrateur reste, sans la mention du paquet", async () => {
    const { ids, loaded } = packaged();
    await synchronizeTenantPackage(database, loaded);
    await team.setTeamLead(ids.a, true);
    await restart(
      withAgents(loaded, (row) =>
        row.id === ids.a ? { ...row, teamLead: true } : row,
      ),
    );

    await restart(loaded);
    expect(await configurationOf(ids.a)).toEqual({
      systemPrompt: "Aide.",
      teamLead: true,
    });
    expect(await team.teamLeadOf(ids.a)).toEqual({
      on: true,
      fromPackage: false,
      alsoByAdmin: false,
      markable: true,
    });
    expect((await team.setTeamLead(ids.a, false))?.changed).toBe(true);
  });

  test("marqué à l'écran, déclaré, puis sorti du paquet : le marqueur reste, sans la mention du paquet, et se retire à l'écran", async () => {
    const { ids, loaded } = packaged();
    await synchronizeTenantPackage(database, loaded);
    await team.setTeamLead(ids.a, true);
    await restart(
      withAgents(loaded, (row) =>
        row.id === ids.a ? { ...row, teamLead: true } : row,
      ),
    );
    expect(await configurationOf(ids.a)).toEqual({
      systemPrompt: "Aide.",
      teamLead: true,
      teamLeadFromPackage: false,
    });

    // Le paquet ne décrit plus ce collègue (retiré, ou renommé) : sa ligne reste, et le crédit de
    // l'administrateur avec elle. La mention du paquet part : plus rien ne redonne ce marqueur.
    await restart({
      ...loaded,
      agents: loaded.agents.filter(({ id }) => id !== ids.a),
    });
    expect(await configurationOf(ids.a)).toEqual({
      systemPrompt: "Aide.",
      teamLead: true,
    });
    expect(await team.teamLeadOf(ids.a)).toEqual({
      on: true,
      fromPackage: false,
      alsoByAdmin: false,
      markable: true,
    });
    expect(await team.setTeamLead(ids.a, false)).toEqual({
      changed: true,
      teamLead: {
        on: false,
        fromPackage: false,
        alsoByAdmin: false,
        markable: true,
      },
    });
    // Le chef que le paquet déclare toujours garde sa mention.
    expect(await configurationOf(ids.chef)).toEqual({
      systemPrompt: "Aide.",
      teamLead: true,
      teamLeadFromPackage: true,
    });
  });

  test("un collègue distant ne peut pas être marqué, et un marqueur laissé sur sa ligne ne compte pas", async () => {
    const { ids, loaded } = packaged();
    const remote = withAgents(loaded, (row) =>
      row.id === ids.b
        ? {
            ...row,
            type: "remote_ag_ui",
            configuration: { endpoint: "http://distant:4000" },
          }
        : row,
    );
    await synchronizeTenantPackage(database, remote);
    expect(await refusalOf(team.setTeamLead(ids.b, true))).toBe("remote");
    expect(await configurationOf(ids.b)).toEqual({
      endpoint: "http://distant:4000",
    });

    // Un marqueur resté sur une ligne distante (voir `team-lead.ts`) ne fait pas un chef d'équipe.
    await database
      .update(agents)
      .set({
        configuration: { endpoint: "http://distant:4000", teamLead: true },
      })
      .where(eq(agents.id, ids.b));
    expect(await team.teamLeadOf(ids.b)).toEqual({
      on: false,
      fromPackage: false,
      alsoByAdmin: false,
      markable: false,
    });
  });

  test("une configuration enregistrée en chaîne JSON est marquée, et redevient un objet", async () => {
    const { ids, loaded } = packaged();
    await synchronizeTenantPackage(database, loaded);
    await database
      .update(agents)
      .set({
        // Une chaîne JSON, comme l'écrivaient d'anciens bureaux (même forme que #80).
        configuration: sql`to_jsonb(${JSON.stringify({ systemPrompt: "Aide." })}::text)`,
      })
      .where(eq(agents.id, ids.a));
    expect(typeof (await configurationOf(ids.a))).toBe("string");
    expect((await team.setTeamLead(ids.a, true))?.changed).toBe(true);
    expect(await configurationOf(ids.a)).toEqual({
      systemPrompt: "Aide.",
      teamLead: true,
    });
  });

  test("un collègue supprimé ou inconnu n'est ni lu ni écrit", async () => {
    const { ids, loaded } = packaged();
    await synchronizeTenantPackage(database, loaded);
    await database
      .update(agentProfiles)
      .set({ deletedAt: new Date() })
      .where(eq(agentProfiles.agentId, ids.a));
    expect(await team.teamLeadOf(ids.a)).toBeUndefined();
    expect(await team.setTeamLead(ids.a, true)).toBeUndefined();
    expect(await configurationOf(ids.a)).toEqual({ systemPrompt: "Aide." });
    expect(await team.teamLeadOf(`inconnu-${randomUUID()}`)).toBeUndefined();
  });
});

/*
 * Escouade (#151) : deux gardes de l'écriture du marqueur et de la synchronisation, que rien ne
 * mesurait. L'écriture remplace toute la configuration, calculée en JavaScript : sans le verrou de la
 * ligne, elle écraserait une synchronisation qui la croise. Et chaque `UPDATE` des collègues sortis
 * du paquet ne vise que ceux du paquet qui se synchronise : sans ce filtre, il effacerait le marqueur
 * des collègues d'un autre paquet.
 */
describe("les gardes de l'écriture et de la synchronisation", () => {
  /** Attend qu'une session de ce nom attende un verrou, ou échoue au bout de 5 s. */
  async function bloquee(applicationName: string) {
    const fin = Date.now() + 5_000;
    while (Date.now() < fin) {
      const sessions = await database.execute(sql`
        SELECT pid
        FROM pg_stat_activity
        WHERE application_name = ${applicationName}
          AND cardinality(pg_blocking_pids(pid)) > 0
        LIMIT 1
      `);
      if (sessions.length > 0) return;
      await Bun.sleep(20);
    }
    throw new Error(`${applicationName} n'a jamais attendu la ligne.`);
  }

  test("l'écriture du marqueur attend la ligne qu'une synchronisation réécrit, et ne remet pas l'ancienne configuration", async () => {
    const { ids, loaded } = packaged();
    await synchronizeTenantPackage(database, loaded);
    // L'écriture passe par sa propre connexion, nommée pour qu'on la voie attendre.
    const applicationName = `marqueur_verrou_${randomUUID().slice(0, 8)}`;
    const url = new URL(testDatabaseUrl());
    url.searchParams.set("application_name", applicationName);
    const nommee = createDatabase(url.toString(), TEST_POOL);
    try {
      let ecriture: Promise<unknown> | undefined;
      await database.transaction(async (transaction) => {
        // Comme la synchronisation : la configuration du collègue réécrite, sa ligne prise.
        await transaction
          .update(agents)
          .set({
            configuration: sql`${agents.configuration} || '{"systemPrompt":"Consignes du paquet."}'::jsonb`,
          })
          .where(eq(agents.id, ids.a));
        ecriture = teamLeadMethods(nommee).setTeamLead(ids.a, true);
        ecriture.catch(() => undefined);
        await bloquee(applicationName);
      });
      await ecriture;
    } finally {
      await nommee.$client.close();
    }
    // Les consignes de la synchronisation, et le marqueur de l'administrateur : aucun n'a perdu.
    expect(await configurationOf(ids.a)).toEqual({
      systemPrompt: "Consignes du paquet.",
      teamLead: true,
    });
  });

  test("la synchronisation d'un paquet ne touche pas au marqueur des collègues d'un autre paquet", async () => {
    const autre = packaged();
    await synchronizeTenantPackage(database, autre.loaded);
    // Dans l'autre paquet : `chef` est chef d'équipe au nom du paquet, `a` au crédit d'un
    // administrateur, puis déclaré par son paquet.
    await team.setTeamLead(autre.ids.a, true);
    await restart(
      withAgents(autre.loaded, (row) =>
        row.id === autre.ids.a ? { ...row, teamLead: true } : row,
      ),
    );
    const chef = await configurationOf(autre.ids.chef);
    const a = await configurationOf(autre.ids.a);
    expect(chef).toMatchObject({ teamLead: true, teamLeadFromPackage: true });
    expect(a).toMatchObject({ teamLead: true, teamLeadFromPackage: false });

    // Un paquet qui ne décrit aucun d'eux se synchronise, deux fois.
    const { loaded } = packaged();
    await synchronizeTenantPackage(database, loaded);
    await restart(loaded);

    expect(await configurationOf(autre.ids.chef)).toEqual(chef);
    expect(await configurationOf(autre.ids.a)).toEqual(a);
  });
});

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

describe("la route, de bout en bout", () => {
  test("le marquage et le démarquage sont inscrits au registre ; un refus n'écrit rien", async () => {
    const { ids, loaded } = packaged();
    await synchronizeTenantPackage(database, loaded);
    const store = {
      get: async (_actor: unknown, id: string) => ({ id, name: id }),
    } as unknown as AgentProfileStore;
    const asAdmin: MiddlewareHandler<{ Variables: AppVariables }> = async (
      context,
      next,
    ) => {
      context.set("actor", {
        id: "admin-81",
        email: "admin@escouade.test",
        role: "admin",
      });
      await next();
    };
    const app = new Hono<{ Variables: AppVariables }>();
    app.route(
      "/",
      createAgentRoutes(
        store,
        asAdmin,
        false,
        createAuditStore(database),
        new Set(),
        {
          enabled: true,
          reachableFrom: async () => [],
          team,
        },
      ),
    );
    const put = (agentId: string, teamLead: boolean) =>
      app.request(`/${agentId}/team-lead`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ teamLead }),
      });

    expect((await put(ids.a, true)).status).toBe(200);
    expect((await put(ids.a, true)).status).toBe(200);
    expect((await put(ids.a, false)).status).toBe(200);
    expect((await put(ids.chef, false)).status).toBe(409);

    const rows = await database
      .select({
        eventType: auditEvents.eventType,
        targetId: auditEvents.targetId,
        actorUserId: auditEvents.actorUserId,
      })
      .from(auditEvents)
      .where(
        and(
          inArray(auditEvents.targetId, [ids.a, ids.chef]),
          inArray(auditEvents.eventType, [
            "bot.team_lead_marked",
            "bot.team_lead_unmarked",
          ]),
        ),
      )
      .orderBy(auditEvents.createdAt);
    // Le second marquage ne changeait rien, et le refus sur le chef du paquet non plus.
    expect(rows).toEqual([
      {
        eventType: "bot.team_lead_marked",
        targetId: ids.a,
        actorUserId: "admin-81",
      },
      {
        eventType: "bot.team_lead_unmarked",
        targetId: ids.a,
        actorUserId: "admin-81",
      },
    ]);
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

  test("la page d'un collègue lit le marqueur et les droits du paquet, et l'écran écrit le marqueur", async () => {
    const { ids, loaded } = packaged();
    await synchronizeTenantPackage(database, loaded);
    const app = served();

    const page = await app.request(
      `http://escouade.test/api/agents/${ids.chef}/handoff`,
    );
    expect(page.status).toBe(200);
    const { handoff } = (await page.json()) as {
      handoff: { teamLead: unknown; fromPackage: unknown };
    };
    expect(handoff.teamLead).toEqual({
      on: true,
      fromPackage: true,
      alsoByAdmin: false,
      markable: true,
    });
    expect(handoff.fromPackage).toEqual([ids.a]);

    const marked = await app.request(
      `http://escouade.test/api/agents/${ids.a}/team-lead`,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ teamLead: true }),
      },
    );
    expect(marked.status).toBe(200);
    expect(await marked.json()).toEqual({
      teamLead: {
        on: true,
        fromPackage: false,
        alsoByAdmin: false,
        markable: true,
      },
    });
    expect(await configurationOf(ids.a)).toEqual({
      systemPrompt: "Aide.",
      teamLead: true,
    });
  });
});
