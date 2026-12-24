// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import {
  collegueDeLaRequete,
  createRequestAgents,
  standingRoleMessage,
} from "../src/copilot";

/*
 * Escouade (#2195) : une requête au runtime ne construit que le collègue IA qu'elle nomme, et la liste
 * se lit sans demander à chacun ce qu'il peut faire. Le runtime, lui, demande toujours la carte
 * entière des collègues IA de la personne, puis n'en garde qu'un.
 */
const BASE = "http://escouade.test/api/copilotkit";

/** Quatre collègues IA visibles, dont un sur un agent externe, et ce que leur construction a lu. */
function montage() {
  const lus: string[] = [];
  const agents = createRequestAgents(
    async () => ({ id: "u1", role: "user" as const }),
    createActorAgentResolver({
      loadAgents: async () => [
        ...["risque", "courrier", "équipe achats"].map((id) => ({
          id,
          name: `Nom de ${id}`,
          type: "built_in" as const,
          systemPrompt: "Travaille.",
        })),
        {
          id: "externe",
          name: "Nom de externe",
          type: "remote_ag_ui" as const,
          endpoint: "http://agent-externe.test/ag-ui",
          standingMessage: standingRoleMessage({
            id: "externe",
            name: "Nom de externe",
            title: "Agent externe",
            roleDescription: "Travaille.",
          }),
        },
      ],
      model: { provider: "openai", defaultModel: "inutile" },
      resolveModelApiKey: async () => "cle-synthetique",
      loadToolsForActor: () => async (id) => {
        lus.push(`outils ${id}`);
        return [];
      },
      loadAppsForActor: () => async (id) => {
        lus.push(`applications ${id}`);
        return [];
      },
      selectionForActor: () => ({
        loadSkills: async (id) => {
          lus.push(`compétences ${id}`);
          return [];
        },
        choose: async () => null,
      }),
      handoffForActor: () => {
        lus.push("relais");
        return async () => [];
      },
      loadVendors: async () => {
        lus.push("comptes");
        return [];
      },
      loadInstructionsForActor: () => async () => {
        lus.push("consignes");
        return "Soyez précis.";
      },
      loadPersonalSkillsForActor: () => async () => {
        lus.push("compétences apprises");
        return [];
      },
    }),
  );
  return {
    lus,
    demander: (chemin: string, method = "POST") =>
      agents({ request: new Request(`${BASE}${chemin}`, { method }) }),
  };
}

describe("le collègue IA d'une requête au runtime", () => {
  for (const chemin of [
    "/agent/courrier/run",
    "/agent/courrier/connect",
    "/agent/courrier/suggest",
    "/agent/courrier/stop/fil-1",
  ])
    test(`${chemin} ne construit que lui`, async () => {
      const { lus, demander } = montage();
      expect(Object.keys(await demander(chemin))).toEqual(["courrier"]);
      expect(
        lus.filter((lu) => / (courrier|risque|équipe|externe)/.test(lu)).sort(),
      ).toEqual([
        "applications courrier",
        "compétences courrier",
        "outils courrier",
      ]);
    });

  test("un identifiant encodé dans l'adresse est lu comme le runtime le lit", async () => {
    const { demander } = montage();
    const agents = await demander(
      `/agent/${encodeURIComponent("équipe achats")}/run`,
    );
    expect(Object.keys(agents)).toEqual(["équipe achats"]);
  });

  test("un collègue IA que la personne ne voit pas reste absent, et aucun autre n'est construit", async () => {
    const { lus, demander } = montage();
    expect(await demander("/agent/prive-d-un-autre/run")).toEqual({});
    expect(lus.filter((lu) => lu.startsWith("outils"))).toEqual([]);
  });

  test("une adresse d'une autre forme les construit tous, avec leurs outils", async () => {
    for (const chemin of ["", "/agent/courrier", "/agent/%E0%A4%A/run"]) {
      const { lus, demander } = montage();
      expect(Object.keys(await demander(chemin))).toHaveLength(4);
      expect(lus.filter((lu) => lu.startsWith("outils"))).toHaveLength(4);
    }
    expect(
      collegueDeLaRequete(new Request(`${BASE}/agent/courrier/autre`)),
    ).toBeUndefined();
  });
});

describe("la liste des collègues IA", () => {
  test("elle les rend tous, sans lire ce que chacun peut faire", async () => {
    const { lus, demander } = montage();
    const agents = await demander("/info", "GET");
    expect(
      Object.entries(agents).map(([id, agent]) => [id, agent.description]),
    ).toEqual([
      ["risque", "Nom de risque"],
      ["courrier", "Nom de courrier"],
      ["équipe achats", "Nom de équipe achats"],
      // Un agent externe n'annonce pas de description : son nom vient d'ailleurs.
      ["externe", ""],
    ]);
    expect(lus).toEqual([]);
  });

  test("elle annonce la même chose que des collègues IA construits en entier", async () => {
    const annonce = async (chemin: string, method: string) =>
      Promise.all(
        Object.entries(await montage().demander(chemin, method)).map(
          async ([id, agent]) => ({
            id,
            description: agent.description,
            className: agent.constructor.name,
            capabilities: await agent.getCapabilities?.(),
          }),
        ),
      );
    expect(await annonce("/info", "GET")).toEqual(await annonce("", "POST"));
  });
});
