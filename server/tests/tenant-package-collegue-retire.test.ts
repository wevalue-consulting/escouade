// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { createAgentProfileStore } from "../src/agents/profile-store";
import type { AgentActor } from "../src/agents/profile-types";
import { createRuntimeAgentLoader } from "../src/agents/runtime-agents";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agentProfiles,
  agents,
  channelThreads,
  channels,
  deploymentPackages,
  users,
} from "../src/db/schema";
import {
  type LoadedTenantPackage,
  synchronizeTenantPackage,
} from "../src/tenant-package";
import { TEST_POOL, testDatabaseUrl } from "./support/database";

/*
 * Escouade (#1532) : un collègue IA retiré du paquet de l'installation disparaît de la liste de
 * chacun et des choix pour lancer une conversation ; ses conversations restent lisibles et se
 * rouvrent depuis l'historique, en lecture ; rien n'est supprimé. Le paquet qui le redéclare le
 * remet en service.
 */

const database = createDatabase(testDatabaseUrl(), TEST_POOL);
const profileStore = createAgentProfileStore(
  database,
  new URL("https://managed.example.test/ag-ui"),
);
const channelStore = createChannelStore(
  database,
  profileStore,
  createThreadIdentity("test-deployment"),
);
const loadAgents = createRuntimeAgentLoader(database);

const createdAgentIds: string[] = [];
const createdTenantIds: string[] = [];
const createdUserIds: string[] = [];
const createdChannelIds: string[] = [];

afterEach(async () => {
  for (const channelId of createdChannelIds.splice(0)) {
    await database
      .delete(channelThreads)
      .where(eq(channelThreads.channelId, channelId));
    await database.delete(channels).where(eq(channels.id, channelId));
  }
  const ids = createdAgentIds.splice(0);
  if (ids.length > 0) {
    await database
      .delete(agentProfiles)
      .where(inArray(agentProfiles.agentId, ids));
    await database.delete(agents).where(inArray(agents.id, ids));
  }
  const tenants = createdTenantIds.splice(0);
  if (tenants.length > 0)
    await database
      .delete(deploymentPackages)
      .where(inArray(deploymentPackages.tenantId, tenants));
  const people = createdUserIds.splice(0);
  if (people.length > 0)
    await database.delete(users).where(inArray(users.id, people));
});

afterAll(async () => {
  await database.$client.close();
});

type Agent = LoadedTenantPackage["agents"][number];

function agent(id: string): Agent {
  return {
    id,
    name: `Collègue ${id}`,
    title: "Collègue",
    roleDescription: "Aide.",
    type: "built_in",
    configuration: { systemPrompt: "Aide." },
    skills: [],
  };
}

/** Un paquet à deux collègues : `garde` reste au paquet, `retire` en sortira. */
function paquet() {
  const suffix = randomUUID().slice(0, 8);
  const ids = { garde: `garde-${suffix}`, retire: `retire-${suffix}` };
  createdAgentIds.push(ids.garde, ids.retire);
  const tenantId = randomUUID();
  createdTenantIds.push(tenantId);
  const loaded: LoadedTenantPackage = {
    tenantId,
    formerTenantIds: [],
    productName: "Escouade",
    stylesheet: null,
    agents: [agent(ids.garde), agent(ids.retire)],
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
  /** Le même paquet, redéployé sans `retire`. */
  const sans: LoadedTenantPackage = {
    ...loaded,
    checksum: randomUUID(),
    agents: loaded.agents.filter(({ id }) => id !== ids.retire),
  };
  return { ids, loaded, sans };
}

async function personne(): Promise<AgentActor> {
  const id = `collegue-retire-${randomUUID()}`;
  await database.insert(users).values({
    id,
    email: `${id}@example.test`,
    name: "Une personne",
  });
  createdUserIds.push(id);
  return { id, role: "user" };
}

const idsOf = (rows: { id: string }[]) => rows.map(({ id }) => id);

describe("un collègue retiré du paquet", () => {
  test("disparaît de la liste de chacun, et ses conversations se rouvrent en lecture", async () => {
    const { ids, loaded, sans } = paquet();
    await synchronizeTenantPackage(database, loaded);
    const avecSujet = await personne();
    const sansSujet = await personne();
    const conversation = await channelStore.create(avecSujet, [ids.retire]);
    createdChannelIds.push(conversation.id);
    expect(idsOf(await profileStore.list(avecSujet))).toContain(ids.retire);

    // Le redémarrage, avec le paquet qui ne le déclare plus.
    await synchronizeTenantPackage(database, sans);

    // Plus dans la liste des collègues IA de personne ; l'autre collègue y reste.
    for (const actor of [avecSujet, sansSujet]) {
      const liste = idsOf(await profileStore.list(actor));
      expect(liste).not.toContain(ids.retire);
      expect(liste).toContain(ids.garde);
      expect(idsOf(await profileStore.list(actor, true))).not.toContain(
        ids.retire,
      );
    }
    // Ni dans les choix pour lancer une conversation.
    await expect(
      channelStore.create(sansSujet, [ids.retire]),
    ).rejects.toThrow();

    // Sa conversation reste dans l'historique, et se rouvre en lecture.
    const { channels: historique } = await channelStore.list(avecSujet);
    expect(idsOf(historique)).toContain(conversation.id);
    const rouverte = await channelStore.get(avecSujet, conversation.id);
    expect(rouverte?.agentIds).toEqual([ids.retire]);
    expect(rouverte?.active).toBe(false);
    // Le chargeur l'inscrit comme indisponible pour qui a un sujet avec lui, pas pour les autres.
    expect(await loadAgents(avecSujet)).toContainEqual({
      id: ids.retire,
      name: `Collègue ${ids.retire}`,
      type: "unavailable",
      reason: `Collègue ${ids.retire} has been deleted and can no longer run. Its conversations remain readable.`,
    });
    expect(idsOf(await loadAgents(sansSujet))).not.toContain(ids.retire);

    // Rien n'est supprimé : sa ligne et sa fiche restent.
    const [ligne] = await database
      .select({ id: agents.id, configuration: agents.configuration })
      .from(agents)
      .where(eq(agents.id, ids.retire));
    expect(ligne).toEqual({
      id: ids.retire,
      configuration: { systemPrompt: "Aide." },
    });
  });

  test("un redémarrage de plus ne touche pas sa date de retrait", async () => {
    const { ids, loaded, sans } = paquet();
    await synchronizeTenantPackage(database, loaded);
    await synchronizeTenantPackage(database, sans);
    const retraitDe = async () => {
      const [fiche] = await database
        .select({ deletedAt: agentProfiles.deletedAt })
        .from(agentProfiles)
        .where(eq(agentProfiles.agentId, ids.retire));
      return fiche?.deletedAt;
    };
    const premier = await retraitDe();
    expect(premier).toBeInstanceOf(Date);
    await synchronizeTenantPackage(database, {
      ...sans,
      checksum: randomUUID(),
    });
    expect(await retraitDe()).toEqual(premier);
  });

  test("le paquet qui le redéclare le remet dans la liste", async () => {
    const { ids, loaded, sans } = paquet();
    await synchronizeTenantPackage(database, loaded);
    await synchronizeTenantPackage(database, sans);
    await synchronizeTenantPackage(database, {
      ...loaded,
      checksum: randomUUID(),
    });
    const actor = await personne();
    expect(idsOf(await profileStore.list(actor))).toContain(ids.retire);
  });

  test("un collègue créé à l'écran n'est pas touché", async () => {
    const { loaded, sans } = paquet();
    await synchronizeTenantPackage(database, loaded);
    const auteur = await personne();
    const cree = await profileStore.create(auteur, {
      name: "Créé à l'écran",
      title: "Collègue",
      roleDescription: "Aide.",
      visibility: "private",
    });
    createdAgentIds.push(cree.id);
    await synchronizeTenantPackage(database, sans);
    expect(idsOf(await profileStore.list(auteur))).toContain(cree.id);
  });
});
