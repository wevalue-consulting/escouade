// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { agents, deploymentPackages, pluginGrants } from "../src/db/schema";
import {
  type LoadedTenantPackage,
  synchronizeTenantPackage,
} from "../src/tenant-package";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * Escouade (#80) : la synchronisation du paquet et ce qu'un administrateur fait à l'écran.
 * Le paquet l'emporte sur ce qu'il déclare (marqueur de chef d'équipe, droits `bot`), l'écran ajoute.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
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

/** Un paquet à trois collègues : un chef, et deux spécialistes `a` et `b`. */
function team() {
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
      agent(ids.chef, { teamLead: true, canAsk: [ids.a, ids.b] }),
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

function withAgents(
  loaded: LoadedTenantPackage,
  change: (agent: Agent) => Agent,
): LoadedTenantPackage {
  return { ...loaded, agents: loaded.agents.map(change) };
}

const botGrantsOf = (agentId: string) =>
  database
    .select({ ref: pluginGrants.ref, grantedBy: pluginGrants.grantedBy })
    .from(pluginGrants)
    .where(
      and(eq(pluginGrants.kind, "bot"), eq(pluginGrants.agentId, agentId)),
    );

async function configurationOf(agentId: string) {
  const [row] = await database
    .select({ configuration: agents.configuration })
    .from(agents)
    .where(eq(agents.id, agentId));
  return row?.configuration as Record<string, unknown>;
}

async function setConfiguration(
  agentId: string,
  value: Record<string, unknown>,
) {
  await database
    .update(agents)
    .set({ configuration: value })
    .where(eq(agents.id, agentId));
}

describe("droits `bot` du paquet", () => {
  test("le paquet écrit les droits `bot` de can_ask, marqués comme venant de lui", async () => {
    const { ids, loaded } = team();
    await synchronizeTenantPackage(database, loaded);
    const grants = await botGrantsOf(ids.chef);
    expect(grants.map(({ ref }) => ref).sort()).toEqual([ids.a, ids.b].sort());
    for (const grant of grants) expect(grant.grantedBy).toBe("tenant-package");
    expect(await botGrantsOf(ids.a)).toEqual([]);
  });

  test("un droit du paquet retiré à la main revient au démarrage suivant", async () => {
    const { ids, loaded } = team();
    await synchronizeTenantPackage(database, loaded);
    await database
      .delete(pluginGrants)
      .where(
        and(
          eq(pluginGrants.kind, "bot"),
          eq(pluginGrants.agentId, ids.chef),
          eq(pluginGrants.ref, ids.a),
        ),
      );
    expect((await botGrantsOf(ids.chef)).map(({ ref }) => ref)).toEqual([
      ids.b,
    ]);

    await synchronizeTenantPackage(database, {
      ...loaded,
      checksum: randomUUID(),
    });
    expect((await botGrantsOf(ids.chef)).map(({ ref }) => ref).sort()).toEqual(
      [ids.a, ids.b].sort(),
    );
  });

  test("un droit ajouté à la main reste, et un droit que le paquet ne déclare plus est repris", async () => {
    const { ids, loaded } = team();
    await synchronizeTenantPackage(database, loaded);
    // Un administrateur donne `b` à `a` depuis l'écran.
    await database.insert(pluginGrants).values({
      kind: "bot",
      ref: ids.b,
      agentId: ids.a,
      grantedBy: "un-administrateur",
    });

    // Le paquet ne donne plus `b` au chef.
    await synchronizeTenantPackage(
      database,
      withAgents(loaded, (row) =>
        row.id === ids.chef ? { ...row, canAsk: [ids.a] } : row,
      ),
    );
    expect((await botGrantsOf(ids.chef)).map(({ ref }) => ref)).toEqual([
      ids.a,
    ]);
    expect(await botGrantsOf(ids.a)).toEqual([
      { ref: ids.b, grantedBy: "un-administrateur" },
    ]);
  });

  test("un droit que l'administrateur avait déjà accordé garde son crédit", async () => {
    const { ids, loaded } = team();
    await synchronizeTenantPackage(
      database,
      withAgents(loaded, (row) => ({ ...row, canAsk: undefined })),
    );
    await database.insert(pluginGrants).values({
      kind: "bot",
      ref: ids.a,
      agentId: ids.chef,
      grantedBy: "un-administrateur",
    });
    await synchronizeTenantPackage(database, loaded);
    const grants = await botGrantsOf(ids.chef);
    expect(grants.find(({ ref }) => ref === ids.a)?.grantedBy).toBe(
      "un-administrateur",
    );
    expect(grants.find(({ ref }) => ref === ids.b)?.grantedBy).toBe(
      "tenant-package",
    );
  });
});

describe("marqueur de chef d'équipe", () => {
  test("le paquet écrit teamLead et teamLeadFromPackage", async () => {
    const { ids, loaded } = team();
    await synchronizeTenantPackage(database, loaded);
    expect(await configurationOf(ids.chef)).toMatchObject({
      systemPrompt: "Aide.",
      teamLead: true,
      teamLeadFromPackage: true,
    });
    const specialist = await configurationOf(ids.a);
    expect(specialist.teamLead).toBeUndefined();
    expect(specialist.teamLeadFromPackage).toBeUndefined();
  });

  test("un marqueur que le paquet déclare revient s'il a été retiré à la main", async () => {
    const { ids, loaded } = team();
    await synchronizeTenantPackage(database, loaded);
    await setConfiguration(ids.chef, {
      systemPrompt: "Aide.",
      teamLead: false,
    });
    await synchronizeTenantPackage(database, loaded);
    expect(await configurationOf(ids.chef)).toMatchObject({
      teamLead: true,
      teamLeadFromPackage: true,
    });
  });

  test("un marqueur posé à l'écran sur un collègue que le paquet ne déclare pas chef reste", async () => {
    const { ids, loaded } = team();
    await synchronizeTenantPackage(database, loaded);
    await setConfiguration(ids.a, { systemPrompt: "Aide.", teamLead: true });

    await synchronizeTenantPackage(database, {
      ...loaded,
      checksum: randomUUID(),
    });
    const kept = await configurationOf(ids.a);
    expect(kept.teamLead).toBe(true);
    expect(kept.teamLeadFromPackage).toBeUndefined();
    // Le reste de la configuration vient toujours du paquet.
    expect(kept.systemPrompt).toBe("Aide.");
    // Un collègue sans marqueur n'en reçoit aucun, pas même `teamLead: null`.
    expect(await configurationOf(ids.b)).toEqual({ systemPrompt: "Aide." });
  });

  test("un marqueur posé à l'écran reste aussi dans une configuration enregistrée en chaîne JSON", async () => {
    const { ids, loaded } = team();
    await synchronizeTenantPackage(database, loaded);
    await database
      .update(agents)
      .set({
        // Une chaîne JSON, comme l'écrivaient d'anciens bureaux.
        configuration: sql`to_jsonb(${JSON.stringify({
          systemPrompt: "Aide.",
          teamLead: true,
        })}::text)`,
      })
      .where(eq(agents.id, ids.a));
    await synchronizeTenantPackage(database, loaded);
    expect((await configurationOf(ids.a)).teamLead).toBe(true);
  });

  test("un marqueur que le paquet ne déclare plus est retiré au démarrage suivant", async () => {
    const { ids, loaded } = team();
    await synchronizeTenantPackage(database, loaded);
    await synchronizeTenantPackage(
      database,
      withAgents(loaded, (row) => ({ ...row, teamLead: undefined })),
    );
    const removed = await configurationOf(ids.chef);
    expect(removed.teamLead).toBeUndefined();
    expect(removed.teamLeadFromPackage).toBeUndefined();
    expect(removed.systemPrompt).toBe("Aide.");
  });

  test("un chef d'équipe retiré du paquet perd le marqueur que le paquet lui avait donné", async () => {
    const { ids, loaded } = team();
    await synchronizeTenantPackage(database, loaded);
    await synchronizeTenantPackage(database, {
      ...loaded,
      checksum: randomUUID(),
      agents: loaded.agents.filter(({ id }) => id !== ids.chef),
    });
    expect(await configurationOf(ids.chef)).toEqual({ systemPrompt: "Aide." });
    expect(await botGrantsOf(ids.chef)).toEqual([]);
  });

  test("un chef d'équipe renommé : l'ancien identifiant perd le marqueur, le nouveau l'a", async () => {
    const { ids, loaded } = team();
    await synchronizeTenantPackage(database, loaded);
    const renamed = `${ids.chef}-bis`;
    createdAgentIds.push(renamed);
    await synchronizeTenantPackage(
      database,
      withAgents(loaded, (row) =>
        row.id === ids.chef ? { ...row, id: renamed } : row,
      ),
    );
    expect(await configurationOf(ids.chef)).toEqual({ systemPrompt: "Aide." });
    expect(await configurationOf(renamed)).toMatchObject({
      teamLead: true,
      teamLeadFromPackage: true,
    });
  });

  test("un collègue sorti du paquet garde le marqueur qu'un administrateur lui a posé", async () => {
    const { ids, loaded } = team();
    await synchronizeTenantPackage(database, loaded);
    await setConfiguration(ids.a, { systemPrompt: "Aide.", teamLead: true });
    await synchronizeTenantPackage(database, {
      ...loaded,
      checksum: randomUUID(),
      agents: loaded.agents.filter(({ id }) => id !== ids.a),
    });
    expect((await configurationOf(ids.a)).teamLead).toBe(true);
  });

  test("écran, déclaré, plus déclaré : le marqueur de l'administrateur reste", async () => {
    const { ids, loaded } = team();
    await synchronizeTenantPackage(database, loaded);
    await setConfiguration(ids.a, { systemPrompt: "Aide.", teamLead: true });

    // Le paquet déclare ensuite le même marqueur : le crédit reste à l'administrateur.
    const declared = withAgents(loaded, (row) =>
      row.id === ids.a ? { ...row, teamLead: true } : row,
    );
    await synchronizeTenantPackage(database, declared);
    expect(await configurationOf(ids.a)).toEqual({
      systemPrompt: "Aide.",
      teamLead: true,
      teamLeadFromPackage: false,
    });
    // Un second démarrage ne change pas le crédit.
    await synchronizeTenantPackage(database, {
      ...declared,
      checksum: randomUUID(),
    });
    expect((await configurationOf(ids.a)).teamLeadFromPackage).toBe(false);

    // Le paquet cesse de le déclarer : le marqueur posé à l'écran reste.
    await synchronizeTenantPackage(database, {
      ...loaded,
      checksum: randomUUID(),
    });
    expect((await configurationOf(ids.a)).teamLead).toBe(true);
  });

  test("un collègue passé en distant ne garde pas le marqueur posé à l'écran", async () => {
    const { ids, loaded } = team();
    await synchronizeTenantPackage(database, loaded);
    await setConfiguration(ids.a, { systemPrompt: "Aide.", teamLead: true });
    await synchronizeTenantPackage(
      database,
      withAgents(loaded, (row) =>
        row.id === ids.a
          ? {
              ...row,
              type: "remote_ag_ui",
              configuration: { endpoint: "http://distant:4000" },
            }
          : row,
      ),
    );
    expect(await configurationOf(ids.a)).toEqual({
      endpoint: "http://distant:4000",
    });
  });
});
