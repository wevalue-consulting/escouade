// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import type { AgentProfileStore } from "../src/agents/profile-store";
import { createAgentRoutes } from "../src/agents/routes";
import { TeamLeadRefusedError, teamLeadMethods } from "../src/agents/team-lead";
import { createAuditStore } from "../src/audit";
import type { AppVariables } from "../src/auth/guards";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  auditEvents,
  deploymentPackages,
  pluginGrants,
} from "../src/db/schema";
import {
  type LoadedTenantPackage,
  synchronizeTenantPackage,
} from "../src/tenant-package";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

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

  test("marqué à l'écran, puis déclaré par le paquet : vient du paquet, crédit à l'administrateur, et ne se retire pas", async () => {
    const { ids, loaded } = packaged();
    await synchronizeTenantPackage(database, loaded);
    await team.setTeamLead(ids.a, true);
    const declared = withAgents(loaded, (row) =>
      row.id === ids.a ? { ...row, teamLead: true } : row,
    );
    await restart(declared);
    expect(await team.teamLeadOf(ids.a)).toEqual({
      on: true,
      fromPackage: true,
      alsoByAdmin: true,
      markable: true,
    });
    // Retiré ici, `declaredTeamLead` le réécrirait au démarrage suivant, au crédit du paquet.
    expect(await refusalOf(team.setTeamLead(ids.a, false))).toBe(
      "from_package",
    );

    // Le paquet cesse de le déclarer : le marqueur de l'administrateur reste, et se retire alors.
    await restart(loaded);
    expect(await team.teamLeadOf(ids.a)).toEqual({
      on: true,
      fromPackage: false,
      alsoByAdmin: false,
      markable: true,
    });
    expect((await team.setTeamLead(ids.a, false))?.changed).toBe(true);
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
