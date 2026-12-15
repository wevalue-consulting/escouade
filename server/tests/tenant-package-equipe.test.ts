// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, spyOn, test } from "bun:test";
import { fileURLToPath } from "node:url";
import {
  loadTenantPackage,
  validateTenantPackage,
} from "../src/tenant-package";

/*
 * Escouade (#80, spec 16) : le paquet porte les droits `bot` entre collègues du même paquet
 * (`can_ask`). Le marqueur de chef d'équipe (`team_lead`) n'existe plus : la clé est acceptée et
 * ignorée, avec une ligne `package-field-ignored` au journal (question 9). Ici, ce que le chargement
 * accepte et refuse, sans base ; la synchronisation est dans `tenant-package-equipe-sync.test.ts`.
 */

/** Les lignes JSON que le chargeur écrit au journal pendant `run`. */
function journal(run: () => unknown): Record<string, unknown>[] {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    run();
    return warn.mock.calls.flatMap(([line]) => {
      try {
        return [JSON.parse(String(line)) as Record<string, unknown>];
      } catch {
        return [];
      }
    });
  } finally {
    warn.mockRestore();
  }
}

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

describe("le format du paquet : can_ask, et team_lead ignoré", () => {
  test("un collègue et ceux qu'il peut solliciter sont lus", () => {
    const loaded = validate([
      builtIn("chef", ", can_ask: [a, b]"),
      builtIn("a"),
      builtIn("b"),
    ]);
    const chef = loaded.agents.find(({ id }) => id === "chef");
    expect(chef?.canAsk).toEqual(["a", "b"]);
    const a = loaded.agents.find(({ id }) => id === "a");
    expect(a).toBeDefined();
    expect(a).not.toHaveProperty("canAsk");
  });

  test.each([
    [
      "true sur un collègue intégré",
      builtIn("chef", ", team_lead: true, can_ask: [a]"),
    ],
    [
      "true sur un collègue distant",
      remote("chef", "http://distant:4000", ", team_lead: true"),
    ],
    [
      "true sur un collègue distant sans adresse",
      remote("chef", "", ", team_lead: true"),
    ],
    ["qui n'est pas un booléen", builtIn("chef", ', team_lead: "oui"')],
    ["false", builtIn("chef", ", team_lead: false")],
  ])(
    "team_lead %s : le paquet se charge, la clé est ignorée et le journal le dit",
    (_, chef) => {
      let loaded: ReturnType<typeof validate> | undefined;
      const lignes = journal(() => {
        loaded = validate([chef, builtIn("a")]);
      });
      expect(lignes).toContainEqual(
        expect.objectContaining({
          type: "package-field-ignored",
          field: "team_lead",
          agent: "chef",
        }),
      );
      for (const agent of loaded?.agents ?? []) {
        expect(agent).not.toHaveProperty("teamLead");
        expect(JSON.stringify(agent.configuration)).not.toContain("teamLead");
      }
    },
  );

  test("sans team_lead, le journal n'en dit rien", () => {
    const lignes = journal(() =>
      validate([builtIn("chef", ", can_ask: [a]"), builtIn("a")]),
    );
    expect(
      lignes.filter((ligne) => ligne.type === "package-field-ignored"),
    ).toEqual([]);
  });

  test("can_ask vers un identifiant que le paquet ne déclare pas : refusé, en le nommant", () => {
    expect(() =>
      validate([builtIn("chef", ", can_ask: [a, inconnu]"), builtIn("a")]),
    ).toThrow(
      'agent "chef" can_ask names "inconnu", which this package does not declare',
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

/*
 * Escouade (#1346, décision D12) : le paquet par défaut ne livre plus de chef d'équipe. L'Assistant
 * général vient en tête, et c'est lui qui consulte les spécialistes intégrés. La fonction d'équipe
 * reste : un paquet peut toujours déclarer un chef (plus haut).
 */
describe("qui consulte, dans le paquet par défaut", () => {
  test("l'Assistant général vient en premier et peut solliciter Courrier, Subventions, Veille, Accueil et Documentation, sans team_lead", async () => {
    const lignes: Record<string, unknown>[] = [];
    const warn = spyOn(console, "warn").mockImplementation((line) => {
      try {
        lignes.push(JSON.parse(String(line)));
      } catch {}
    });
    let loaded: Awaited<ReturnType<typeof loadTenantPackage>>;
    try {
      loaded = await loadTenantPackage(SERVICE_PUBLIC);
    } finally {
      warn.mockRestore();
    }
    // Le paquet par défaut ne déclare pas team_lead : rien d'ignoré au journal.
    expect(
      lignes.filter((ligne) => ligne.type === "package-field-ignored"),
    ).toEqual([]);
    // Spec 16, question 12 : l'accueil suit l'ordre du paquet, l'Assistant général en tête.
    expect(loaded.agents[0]?.id).toBe("general-assistant");
    expect(loaded.agents.map(({ id }) => id)).not.toContain("chef-equipe");
    const assistant = loaded.agents[0];
    expect(assistant?.name).toBe("Assistant général");
    expect(assistant?.type).toBe("built_in");
    expect(assistant).not.toHaveProperty("teamLead");
    expect(assistant?.canAsk).toEqual([
      "courrier",
      "subventions",
      "veille",
      "accueil",
      "knowledge",
    ]);
    // Les méthodes du travail courant (#1347), la citation d'une donnée publique (#1505), et ni
    // `bot-creator` ni `skill-creator` : c'est le travail de Dr Éclosion (#851).
    expect(assistant?.skills).toEqual([
      "compte-rendu-reunion",
      "preparer-reunion",
      "trier-messagerie",
      "proposer-creneau",
      "relancer",
      "cite-open-data",
    ]);
  });

  test("l'équipe par défaut ne contient aucun collègue distant, ni Dr Éclosion", async () => {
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
      const team = byId.get("general-assistant")?.canAsk ?? [];
      expect(team).not.toContain("dr-eclosion");
      for (const id of team) {
        expect(byId.get(id)?.type).toBe("built_in");
      }
      // Aucun autre collègue du paquet n'a de droit `bot` : seul l'Assistant général consulte.
      for (const agent of loaded.agents) {
        expect(agent).not.toHaveProperty("teamLead");
        if (agent.id === "general-assistant") continue;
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
