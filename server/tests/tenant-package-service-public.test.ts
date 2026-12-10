// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { registeredAgentFromRow } from "../src/copilot";
import {
  createApplicationConfiguration,
  loadTenantPackage,
  validateTenantPackage,
} from "../src/tenant-package";

/*
 * Le paquet de déploiement par défaut d'Escouade : une administration, des collègues IA qui
 * répondent en français.
 */

const DIRECTORY = fileURLToPath(
  new URL("../../examples/service-public", import.meta.url),
);

test("le produit s'appelle Escouade et garde l'identifiant de locataire d'OpenBot", async () => {
  const tenantPackage = await loadTenantPackage(DIRECTORY);
  const brand = createApplicationConfiguration(tenantPackage).brand;
  expect(brand.productName).toBe("Escouade");
  expect(brand.tenantId).toBe("openbot");
});

test("chaque collègue IA intégré répond en français, et les identifiants hérités sont gardés", async () => {
  const tenantPackage = await loadTenantPackage(DIRECTORY);
  const agents = tenantPackage.agents as {
    id: string;
    type: string;
    systemPrompt?: string;
    system_prompt?: string;
  }[];
  const ids = agents.map((agent) => agent.id);
  for (const id of [
    "general-assistant",
    "knowledge",
    "courrier",
    "subventions",
    "veille",
  ]) {
    expect(ids).toContain(id);
  }
  for (const agent of agents.filter((agent) => agent.type === "built-in")) {
    const prompt = agent.systemPrompt ?? agent.system_prompt ?? "";
    expect(prompt).toContain("toujours en français");
  }
});

/*
 * Escouade (#851) : Dr Éclosion, le collègue IA qui fabrique les collègues IA, à côté de l'Assistant
 * général. Ses deux compétences sont ce qui fait offrir à l'app les outils qui créent un collègue
 * IA (`bot-creator`) et une compétence (`skill-creator`) : elles sont à lui seul.
 */
test("Dr Éclosion crée les collègues IA et les compétences, et l'Assistant général ne le fait plus", async () => {
  const tenantPackage = await loadTenantPackage(DIRECTORY);
  const ids = tenantPackage.agents.map((agent) => agent.id);
  // À côté de l'Assistant général, dans la liste par défaut.
  expect(ids.indexOf("dr-eclosion")).toBe(ids.indexOf("general-assistant") + 1);
  const docteur = tenantPackage.agents.find(({ id }) => id === "dr-eclosion");
  expect(docteur).toMatchObject({
    name: "Dr Éclosion",
    title: "Création de collègues IA",
    avatarSeed: "savant-fou",
    type: "built_in",
    skills: ["bot-creator", "skill-creator"],
  });
  expect(docteur?.roleDescription).toBeTruthy();
  // Il crée, il ne consulte personne.
  expect(docteur).not.toHaveProperty("canAsk");
  const consignes = String(docteur?.configuration.systemPrompt);
  expect(consignes).toContain("toujours en français");
  // L'entretien de `bot-creator` : une question à la fois, puis la carte, rien sans son bouton.
  for (const pas of [
    "une question à la fois",
    "ce qu'il ne doit jamais faire",
    "ce qu'il dit quand les preuves manquent",
    "save_bot",
    "rien n'est créé sans son bouton",
    "save_skill",
  ]) {
    expect(consignes).toContain(pas);
  }
  // Chaque création regarde d'abord ce qui existe, avec l'outil qui le liste : les collègues IA
  // (`list_bots`, `bot-creator`), les compétences (`list_skills`, `skill-creator`).
  expect(consignes).toMatch(/collègue IA, regarde d'abord [^.]*\(list_bots\)/);
  expect(consignes).toMatch(
    /compétence, regarde d'abord [^.]*\(list_skills\)[^.]*save_skill/,
  );
  // Ce qu'il ne peut pas accorder, et qui l'accorde ensuite.
  expect(consignes).toContain("ni application, ni outil, ni adresse");
  expect(consignes).toContain("administrateur");
  // Ce qu'il ne fait pas : il refuse en une phrase et renvoie au bon collègue.
  expect(consignes).toContain("refuse-la en une phrase");
  expect(consignes).toContain("Assistant général");
  // Ses premières tâches : sans application, avec un titre et un message.
  expect(
    docteur?.starterSuggestions?.map(({ title, tools }) => ({ title, tools })),
  ).toEqual([
    { title: "Créer un collègue IA", tools: [] },
    { title: "Écrire une compétence", tools: [] },
  ]);

  const assistant = tenantPackage.agents.find(
    ({ id }) => id === "general-assistant",
  );
  expect(assistant?.skills).toEqual([]);
  expect(String(assistant?.configuration.systemPrompt)).toContain(
    "renvoie vers Dr Éclosion",
  );
  // Personne d'autre ne crée de collègue IA ni de compétence.
  for (const agent of tenantPackage.agents.filter(
    ({ id }) => id !== "dr-eclosion",
  )) {
    expect(agent.skills).not.toContain("bot-creator");
    expect(agent.skills).not.toContain("skill-creator");
  }
});

test("la tête de savant fou n'est qu'à Dr Éclosion", async () => {
  const tenantPackage = await loadTenantPackage(DIRECTORY);
  expect(
    tenantPackage.agents
      .filter(({ avatarSeed }) => avatarSeed === "savant-fou")
      .map(({ id }) => id),
  ).toEqual(["dr-eclosion"]);
});

/*
 * Escouade (#852) : chaque collègue IA du paquet par défaut finit ses consignes par ce qu'il ne fait
 * pas. Une demande hors de son travail, il le dit en une phrase et renvoie vers le collègue qui
 * convient, par son nom, sans faire le travail à moitié ; celui qui a des droits `bot` consulte au
 * lieu de renvoyer. Les règles d'écriture sont celles de `bot-creator` : des phrases simples avec
 * leur raison, jamais en capitales.
 */
const CE_QUE_TU_NE_FAIS_PAS = "Ce que tu ne fais pas :";

/** Dr Éclosion a sa règle depuis #851, et le collègue choisi à l'installation n'est pas le nôtre. */
const SANS_SECTION = ["dr-eclosion", "picked-harness"];

/** Le paquet par défaut, ses collègues distants chargés : Contrôle interne a aussi sa section. */
async function paquetAvecSesDistants() {
  const saved = {
    managed: process.env.MANAGED_AGENT_AG_UI_URL,
    picked: process.env.PICKED_HARNESS_URL,
  };
  process.env.MANAGED_AGENT_AG_UI_URL = "http://risk-analyst:4000/agent";
  process.env.PICKED_HARNESS_URL = "http://agent-harness:4212";
  try {
    return await loadTenantPackage(DIRECTORY);
  } finally {
    if (saved.managed === undefined) delete process.env.MANAGED_AGENT_AG_UI_URL;
    else process.env.MANAGED_AGENT_AG_UI_URL = saved.managed;
    if (saved.picked === undefined) delete process.env.PICKED_HARNESS_URL;
    else process.env.PICKED_HARNESS_URL = saved.picked;
  }
}

type Collegue = Awaited<ReturnType<typeof loadTenantPackage>>["agents"][number];

/** Ce que lit le modèle : le prompt d'un collègue intégré, les consignes d'un collègue distant. */
function consignesDe(agent: Collegue): string {
  const { systemPrompt, standingInstructions } = agent.configuration;
  return String(
    agent.type === "built_in" ? systemPrompt : (standingInstructions ?? ""),
  );
}

/** Le paragraphe « Ce que tu ne fais pas », de son titre à la fin de sa ligne. */
function sectionDe(agent: Collegue): string {
  const consignes = consignesDe(agent);
  const debut = consignes.indexOf(CE_QUE_TU_NE_FAIS_PAS);
  if (debut === -1) return "";
  const fin = consignes.indexOf("\n", debut);
  return consignes.slice(debut, fin === -1 ? undefined : fin);
}

/**
 * Les collègues vers qui la section renvoie : ce qui suit chaque « vers », sans l'article élidé.
 * Un nom que le paquet n'a pas est rendu tel quel, jusqu'à « pour » ou à la ponctuation, pour que
 * l'échec le montre.
 */
function destinations(section: string, noms: string[]): string[] {
  const parLongueur = [...noms].sort((a, b) => b.length - a.length);
  return [...section.matchAll(/(?<!\p{L})vers /gu)].map((trouve) => {
    const suite = section
      .slice((trouve.index ?? 0) + trouve[0].length)
      .replace(/^l'/, "");
    const nom = parLongueur.find(
      (candidat) =>
        suite.startsWith(candidat) &&
        !/\p{L}/u.test(suite.charAt(candidat.length)),
    );
    return nom ?? suite.split(/ pour |[,.;:]/)[0] ?? suite;
  });
}

describe("ce que chaque collègue IA du paquet par défaut ne fait pas (#852)", () => {
  test("chaque collègue a sa section, en paragraphe à part, à la fin de ses consignes", async () => {
    const { agents } = await paquetAvecSesDistants();
    const avecSection = agents.filter(({ id }) => !SANS_SECTION.includes(id));
    // Les sept que l'issue nomme : un nouveau collègue du paquet arrive avec la sienne.
    expect(avecSection.map(({ name }) => name).sort()).toEqual(
      [
        "Assistant général",
        "Chef d'équipe",
        "Contrôle interne",
        "Courrier",
        "Documentation",
        "Subventions",
        "Veille",
      ].sort(),
    );
    for (const agent of avecSection) {
      const consignes = consignesDe(agent);
      expect(consignes.split(CE_QUE_TU_NE_FAIS_PAS)).toHaveLength(2);
      // Un paragraphe à lui, le dernier : rien ne le suit.
      expect(consignes).toMatch(
        new RegExp(`\\n${CE_QUE_TU_NE_FAIS_PAS}[^\\n]+$`),
      );
      const section = sectionDe(agent);
      expect(section).toContain("en une phrase");
      expect(section).toContain("à moitié");
    }
  });

  test("chaque section renvoie, par leur nom, vers des collègues intégrés du paquet, jamais vers elle-même", async () => {
    const { agents } = await paquetAvecSesDistants();
    // Un collègue distant n'existe pas sur un déploiement qui ne lui donne pas d'adresse : on ne
    // renvoie que vers un collègue intégré.
    const integres = agents
      .filter(({ type }) => type === "built_in")
      .map(({ name }) => name);
    for (const agent of agents.filter(({ id }) => !SANS_SECTION.includes(id))) {
      const vers = destinations(sectionDe(agent), integres);
      expect(vers.length).toBeGreaterThan(0);
      expect(vers.filter((nom) => !integres.includes(nom))).toEqual([]);
      expect(vers).not.toContain(agent.name);
    }
  });

  test("Chef d'équipe consulte ceux que ses droits `bot` lui ouvrent au lieu de les renvoyer, et les autres ne parlent pas de consulter", async () => {
    const { agents } = await paquetAvecSesDistants();
    const integres = agents
      .filter(({ type }) => type === "built_in")
      .map(({ name }) => name);
    const nomDe = new Map(agents.map(({ id, name }) => [id, name]));
    expect(
      agents.filter(({ canAsk }) => canAsk?.length).map(({ id }) => id),
    ).toEqual(["chef-equipe"]);
    for (const agent of agents.filter(({ id }) => !SANS_SECTION.includes(id))) {
      const section = sectionDe(agent);
      const consultables = (agent.canAsk ?? []).map((id) => nomDe.get(id));
      if (consultables.length === 0) {
        expect(section).not.toMatch(/consult/i);
        continue;
      }
      expect(section).toContain("tu les consultes");
      for (const nom of consultables) {
        expect(section).toContain(String(nom));
        expect(destinations(section, integres)).not.toContain(nom);
      }
    }
  });

  test("l'Assistant général reste le collègue des demandes générales, et ne refuse que ce qui revient à un spécialiste ou à Dr Éclosion", async () => {
    const { agents } = await paquetAvecSesDistants();
    const assistant = agents.find(({ id }) => id === "general-assistant");
    if (!assistant) throw new Error("l'Assistant général manque au paquet");
    const section = sectionDe(assistant);
    expect(section).toContain("tu restes le collègue des demandes générales");
    expect(section).toContain(
      "tu ne refuses que ce qui revient clairement à un spécialiste ou à Dr Éclosion",
    );
    expect(section).toContain("Tout le reste du travail courant est le tien.");
    // La création d'un collègue, dite avant la section (#851), reste.
    expect(consignesDe(assistant)).toContain("renvoie vers Dr Éclosion");
  });

  test("aucune ligne de consignes n'est écrite en capitales", async () => {
    const { agents } = await paquetAvecSesDistants();
    // Les sigles restent : « collègue IA ».
    const SIGLES = new Set(["IA"]);
    for (const agent of agents) {
      for (const ligne of consignesDe(agent).split("\n")) {
        const enCapitales = (
          ligne.match(/(?<!\p{L})\p{Lu}{2,}(?!\p{L})/gu) ?? []
        ).filter((mot) => !SIGLES.has(mot));
        expect({ collegue: agent.id, enCapitales }).toEqual({
          collegue: agent.id,
          enCapitales: [],
        });
      }
    }
  });
});

/*
 * Escouade (#852) : un collègue distant peut recevoir ses consignes du paquet (`system_prompt`). Il
 * n'a pas de prompt à lui : elles partent dans son rôle permanent, après ce qu'il fait.
 */
describe("les consignes d'un collègue distant du paquet", () => {
  test("Contrôle interne reçoit les siennes dans son rôle permanent, après ce qu'il fait", async () => {
    const { agents } = await paquetAvecSesDistants();
    const controle = agents.find(({ id }) => id === "risk-analyst");
    if (!controle) throw new Error("Contrôle interne manque au paquet");
    expect(controle.type).toBe("remote_ag_ui");
    expect(controle.configuration).not.toHaveProperty("systemPrompt");
    const consignes = String(controle.configuration.standingInstructions);
    expect(consignes).toContain("toujours en français");
    expect(consignes).toContain(CE_QUE_TU_NE_FAIS_PAS);

    const enregistre = registeredAgentFromRow({
      id: controle.id,
      name: controle.name,
      type: controle.type,
      configuration: controle.configuration,
      title: controle.title,
      roleDescription: controle.roleDescription,
    });
    if (enregistre?.type !== "remote_ag_ui")
      throw new Error("Contrôle interne n'est pas enregistré comme distant");
    const role = enregistre.standingMessage.content;
    expect(role).toContain(sectionDe(controle));
    expect(role.indexOf(controle.roleDescription)).toBeLessThan(
      role.indexOf(CE_QUE_TU_NE_FAIS_PAS),
    );
  });

  const paquet = (extra: string) =>
    validateTenantPackage({
      brand: "tenant: { id: escouade-test, product_name: Escouade }",
      agents: `agents: [{ id: distant, name: N, title: T, role_description: R., type: remote-ag-ui, endpoint: "http://distant:4000"${extra} }]`,
      channels: "channels: []",
      model:
        "model: { provider: openai, credential_secret_ref: openai-key, default_model: gpt-5.6-terra }",
      knowledge: "sources: []",
      themeCss: "",
    });

  test("sans system_prompt, sa role_description reste sa seule consigne", () => {
    const [distant] = paquet("").agents;
    expect(distant?.configuration).toEqual({
      endpoint: "http://distant:4000",
    });
  });

  test("un system_prompt vide fait refuser le paquet", () => {
    expect(() => paquet(', system_prompt: "  "')).toThrow(
      "agent.system_prompt must be a non-empty string",
    );
  });
});
