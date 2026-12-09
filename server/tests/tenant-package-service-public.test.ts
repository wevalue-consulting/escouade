// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import {
  createApplicationConfiguration,
  loadTenantPackage,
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
