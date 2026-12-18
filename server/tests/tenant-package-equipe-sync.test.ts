// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  deploymentPackages,
  localThreads,
  pluginGrants,
} from "../src/db/schema";
import {
  type LoadedTenantPackage,
  synchronizeTenantPackage,
} from "../src/tenant-package";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * Escouade (#80, spec 16) : la synchronisation du paquet et ce qu'un administrateur fait à l'écran.
 * Le paquet l'emporte sur ce qu'il déclare (droits `bot`), l'écran ajoute. Le marqueur de chef
 * d'équipe n'existe plus : la synchronisation réécrit la configuration déclarée, sans ses clés.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const createdAgentIds: string[] = [];
const createdTenantIds: string[] = [];

const createdThreadIds: string[] = [];

afterEach(async () => {
  const threads = createdThreadIds.splice(0);
  if (threads.length > 0)
    await database
      .delete(localThreads)
      .where(inArray(localThreads.id, threads));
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
      agent(ids.chef, { canAsk: [ids.a, ids.b] }),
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

describe("les clés du marqueur de chef d'équipe, d'avant la spec 16", () => {
  /** Les deux clés qu'une version d'avant écrivait : au nom du paquet, ou d'un administrateur. */
  const ANCIENNES = [
    { teamLead: true, teamLeadFromPackage: true },
    { teamLead: true, teamLeadFromPackage: false },
    { teamLead: true },
    { teamLead: false },
  ];

  test.each(ANCIENNES)(
    "après un démarrage, aucun collègue du paquet ne garde %o",
    async (cles) => {
      const { ids, loaded } = team();
      await synchronizeTenantPackage(database, loaded);
      for (const id of [ids.chef, ids.a, ids.b])
        await setConfiguration(id, { systemPrompt: "Aide.", ...cles });
      await synchronizeTenantPackage(database, {
        ...loaded,
        checksum: randomUUID(),
      });
      for (const id of [ids.chef, ids.a, ids.b])
        expect(await configurationOf(id)).toEqual({ systemPrompt: "Aide." });
    },
  );

  test("elles partent aussi d'une configuration enregistrée en chaîne JSON", async () => {
    const { ids, loaded } = team();
    await synchronizeTenantPackage(database, loaded);
    await database
      .update(agents)
      .set({
        // Une chaîne JSON, comme l'écrivaient d'anciens bureaux.
        configuration: sql`to_jsonb(${JSON.stringify({
          systemPrompt: "Aide.",
          teamLead: true,
          teamLeadFromPackage: true,
        })}::text)`,
      })
      .where(eq(agents.id, ids.chef));
    await synchronizeTenantPackage(database, {
      ...loaded,
      checksum: randomUUID(),
    });
    expect(await configurationOf(ids.chef)).toEqual({ systemPrompt: "Aide." });
  });

  test("la synchronisation n'en écrit aucune, et les droits `bot` du paquet restent", async () => {
    const { ids, loaded } = team();
    await synchronizeTenantPackage(database, loaded);
    for (const id of [ids.chef, ids.a, ids.b])
      expect(await configurationOf(id)).toEqual({ systemPrompt: "Aide." });
    expect((await botGrantsOf(ids.chef)).map(({ ref }) => ref).sort()).toEqual(
      [ids.a, ids.b].sort(),
    );
  });

  test("un collègue sorti du paquet garde ses clés, que plus rien ne lit : pas d'UPDATE, pas de migration", async () => {
    const { ids, loaded } = team();
    await synchronizeTenantPackage(database, loaded);
    await setConfiguration(ids.a, {
      systemPrompt: "Aide.",
      teamLead: true,
      teamLeadFromPackage: true,
    });
    await synchronizeTenantPackage(database, {
      ...loaded,
      checksum: randomUUID(),
      agents: loaded.agents.filter(({ id }) => id !== ids.a),
    });
    expect(await configurationOf(ids.a)).toEqual({
      systemPrompt: "Aide.",
      teamLead: true,
      teamLeadFromPackage: true,
    });
  });

  test("un collègue passé en distant ne garde que sa configuration déclarée", async () => {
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

/*
 * Escouade (#1346, décision D12) : le paquet par défaut ne livre plus Chef d'équipe. Une instance qui
 * l'avait ne perd rien au redéploiement : la synchronisation ne supprime pas un collègue que le
 * paquet ne déclare plus. Sa ligne, ses consignes et ses sujets restent ; les droits que le paquet
 * lui avait donnés sont repris, comme pour tout droit qu'il ne déclare plus (plus haut). Depuis
 * #1532, sa fiche est mise de côté : il quitte la liste des collègues IA, ses sujets se relisent
 * (`tenant-package-collegue-retire.test.ts`). Le guide le dit (administrateurs, « Un collègue qui
 * sort du paquet »).
 */
describe("un collègue qui sort du paquet", () => {
  test("garde sa ligne, sa fiche, ses consignes et ses sujets, est mis de côté et perd les droits du paquet", async () => {
    const { ids, loaded } = team();
    await synchronizeTenantPackage(database, loaded);
    // Un sujet avec le chef, écrit comme le runner local l'écrit (`local_threads`).
    const threadId = `sujet-${randomUUID()}`;
    createdThreadIds.push(threadId);
    const messages = [
      { id: "m1", role: "user", content: "Répartissez cette demande." },
      { id: "m2", role: "assistant", content: "Voici la synthèse." },
    ];
    const now = new Date();
    await database.insert(localThreads).values({
      id: threadId,
      ownerId: "une-personne",
      agentId: ids.chef,
      messages,
      createdAt: now,
      updatedAt: now,
    });

    // Le redéploiement : le paquet ne déclare plus le chef.
    await synchronizeTenantPackage(database, {
      ...loaded,
      checksum: randomUUID(),
      agents: loaded.agents.filter(({ id }) => id !== ids.chef),
    });

    const [ligne] = await database
      .select({ id: agents.id, configuration: agents.configuration })
      .from(agents)
      .where(eq(agents.id, ids.chef));
    expect(ligne).toEqual({
      id: ids.chef,
      configuration: { systemPrompt: "Aide." },
    });
    const [fiche] = await database
      .select({
        deletedAt: agentProfiles.deletedAt,
        visibility: agentProfiles.visibility,
      })
      .from(agentProfiles)
      .where(eq(agentProfiles.agentId, ids.chef));
    // Mis de côté (#1532) : la fiche reste, marquée retirée.
    expect(fiche?.visibility).toBe("public");
    expect(fiche?.deletedAt).toBeInstanceOf(Date);
    const [sujet] = await database
      .select({
        agentId: localThreads.agentId,
        messages: localThreads.messages,
      })
      .from(localThreads)
      .where(eq(localThreads.id, threadId));
    expect(sujet).toEqual({ agentId: ids.chef, messages });
    // Les droits `bot` que le paquet lui donnait sont repris ; les autres collègues restent.
    expect(await botGrantsOf(ids.chef)).toEqual([]);
    const restants = await database
      .select({ id: agentProfiles.agentId, deletedAt: agentProfiles.deletedAt })
      .from(agentProfiles)
      .where(inArray(agentProfiles.agentId, [ids.a, ids.b]));
    expect(restants.map(({ deletedAt }) => deletedAt)).toEqual([null, null]);
  });
});
