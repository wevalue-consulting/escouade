// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import {
  loadTenantPackage,
  validateTenantPackage,
} from "../src/tenant-package";

/*
 * Escouade (#80) : le paquet porte le chef d'équipe (`team_lead`) et les droits `bot` entre
 * collègues du même paquet (`can_ask`). Ici, ce que le chargement accepte et refuse, sans base ;
 * la synchronisation est dans `tenant-package-equipe-sync.test.ts`.
 */

const SERVICE_PUBLIC = fileURLToPath(
  new URL("../../examples/service-public", import.meta.url),
);

const builtIn = (id: string, extra = "") =>
  `{ id: ${id}, name: N, title: T, role_description: R., type: built-in, system_prompt: P.${extra} }`;
const remote = (id: string, endpoint: string, extra = "") =>
  `{ id: ${id}, name: N, title: T, role_description: R., type: remote-ag-ui, endpoint: "${endpoint}"${extra} }`;

function validate(agents: string[]) {
  return validateTenantPackage({
    brand: "tenant: { id: escouade-test, product_name: Escouade }",
    agents: `agents: [${agents.join(", ")}]`,
    channels: "channels: []",
    model:
      "model: { provider: openai, credential_secret_ref: openai-key, default_model: gpt-5.6-terra }",
    knowledge: "sources: []",
    themeCss: "",
  });
}

describe("le format du paquet : team_lead et can_ask", () => {
  test("un chef d'équipe et son équipe sont lus", () => {
    const loaded = validate([
      builtIn("chef", ", team_lead: true, can_ask: [a, b]"),
      builtIn("a"),
      builtIn("b"),
    ]);
    const chef = loaded.agents.find(({ id }) => id === "chef");
    expect(chef?.teamLead).toBe(true);
    expect(chef?.canAsk).toEqual(["a", "b"]);
    const a = loaded.agents.find(({ id }) => id === "a");
    expect(a).toBeDefined();
    expect(a).not.toHaveProperty("teamLead");
    expect(a).not.toHaveProperty("canAsk");
  });

  test("can_ask vers un identifiant que le paquet ne déclare pas : refusé, en le nommant", () => {
    expect(() =>
      validate([builtIn("chef", ", can_ask: [a, inconnu]"), builtIn("a")]),
    ).toThrow(
      'agent "chef" can_ask names "inconnu", which this package does not declare',
    );
  });

  test("team_lead sur un collègue distant : refusé, en le nommant", () => {
    expect(() =>
      validate([remote("distant", "http://distant:4000", ", team_lead: true")]),
    ).toThrow('agent "distant" is a remote agent and cannot be team_lead');
  });

  test("team_lead sur un collègue distant sans adresse : refusé aussi", () => {
    expect(() =>
      validate([remote("distant", "", ", team_lead: true")]),
    ).toThrow('agent "distant" is a remote agent and cannot be team_lead');
  });

  test("team_lead qui n'est pas un booléen : refusé", () => {
    expect(() => validate([builtIn("chef", ', team_lead: "oui"')])).toThrow(
      'agent "chef" team_lead must be true or false',
    );
  });

  test("un collègue qui se nomme lui-même, ou deux fois le même : refusé", () => {
    expect(() => validate([builtIn("chef", ", can_ask: [chef]")])).toThrow(
      'agent "chef" names itself in can_ask',
    );
    expect(() =>
      validate([builtIn("chef", ", can_ask: [a, a]"), builtIn("a")]),
    ).toThrow('agent "chef" names "a" twice in can_ask');
  });

  test("le can_ask d'un collègue distant sans adresse est vérifié quand même", () => {
    expect(() =>
      validate([remote("distant", "", ", can_ask: [inconnu]")]),
    ).toThrow(
      'agent "distant" can_ask names "inconnu", which this package does not declare',
    );
    expect(() =>
      validate([remote("distant", "", ", can_ask: pas-une-liste")]),
    ).toThrow('agent "distant" can_ask must be an array of strings');
  });

  test("un collègue distant déclaré sans adresse sort de can_ask, comme d'un canal", () => {
    const loaded = validate([
      builtIn("chef", ", can_ask: [a, distant]"),
      builtIn("a"),
      remote("distant", ""),
    ]);
    expect(loaded.agents.find(({ id }) => id === "chef")?.canAsk).toEqual([
      "a",
    ]);
  });
});

describe("le chef d'équipe du paquet par défaut", () => {
  test("chef-equipe a Courrier, Subventions, Veille et Documentation pour équipe", async () => {
    const loaded = await loadTenantPackage(SERVICE_PUBLIC);
    const chef = loaded.agents.find(({ id }) => id === "chef-equipe");
    expect(chef).toBeDefined();
    expect(chef?.name).toBe("Chef d'équipe");
    expect(chef?.title).toBe("Coordination de l'équipe");
    expect(chef?.avatarSeed).toBe("tete-19");
    expect(chef?.type).toBe("built_in");
    expect(chef?.teamLead).toBe(true);
    expect(chef?.canAsk).toEqual([
      "courrier",
      "subventions",
      "veille",
      "knowledge",
    ]);
    // Ni application ni `bot-creator` : il répartit et fait la synthèse.
    expect(chef?.skills).toEqual([]);
    expect(String(chef?.configuration.systemPrompt)).toContain(
      "toujours en français",
    );
  });

  test("l'équipe par défaut ne contient aucun collègue distant, ni l'Assistant général", async () => {
    // Les adresses des collègues distants sont renseignées, pour qu'ils soient chargés : l'équipe
    // ne doit pas les compter même quand ils tournent.
    const saved = {
      managed: process.env.MANAGED_AGENT_AG_UI_URL,
      picked: process.env.PICKED_HARNESS_URL,
    };
    process.env.MANAGED_AGENT_AG_UI_URL = "http://risk-analyst:4000/agent";
    process.env.PICKED_HARNESS_URL = "http://agent-harness:4212";
    try {
      const loaded = await loadTenantPackage(SERVICE_PUBLIC);
      const byId = new Map(loaded.agents.map((agent) => [agent.id, agent]));
      expect(byId.get("risk-analyst")?.type).toBe("remote_ag_ui");
      expect(byId.has("picked-harness")).toBe(true);
      const team = byId.get("chef-equipe")?.canAsk ?? [];
      expect(team).not.toContain("general-assistant");
      for (const id of team) {
        expect(byId.get(id)?.type).toBe("built_in");
      }
      // Aucun autre collègue du paquet n'est chef d'équipe ni n'a d'équipe.
      for (const agent of loaded.agents) {
        if (agent.id === "chef-equipe") continue;
        expect(agent).not.toHaveProperty("teamLead");
        expect(agent).not.toHaveProperty("canAsk");
      }
    } finally {
      if (saved.managed === undefined)
        delete process.env.MANAGED_AGENT_AG_UI_URL;
      else process.env.MANAGED_AGENT_AG_UI_URL = saved.managed;
      if (saved.picked === undefined) delete process.env.PICKED_HARNESS_URL;
      else process.env.PICKED_HARNESS_URL = saved.picked;
    }
  });
});
