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
