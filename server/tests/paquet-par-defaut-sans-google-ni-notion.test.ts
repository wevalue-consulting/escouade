// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#205, spec 08 §4) : le paquet par défaut ne fonde aucune compétence accordée sur Google
 * Drive ni sur Notion, que seul l'exploitant ouvre (`OPENBOT_CATALOGUE_APPS`).
 *
 * « Trouver un document », « Ce qui a changé récemment » et « Vérifier une affirmation dans une
 * source » passent par Docs et Microsoft 365. « À qui appartient ce document » est retirée : ni Docs ni
 * Microsoft 365 ne rendent le propriétaire d'un document. « Trouver une page Notion » reste, accordée
 * à personne. `knowledge.yaml` est vide, et reste dans le contrat du paquet.
 */
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { catalogueEntry } from "../src/plugins/catalogue";
import { loadTenantPackage } from "../src/tenant-package";

const DIRECTORY = fileURLToPath(
  new URL("../../examples/service-public", import.meta.url),
);

const CLOSED_APPS = ["google-drive", "notion"];

const serverOf = (ref: string) => ref.split("/")[0] ?? "";

test("aucune compétence accordée par le paquet par défaut ne nomme un outil de Google Drive ni de Notion", async () => {
  const tenantPackage = await loadTenantPackage(DIRECTORY);
  const granted = new Set(
    tenantPackage.agents.flatMap((agent) => agent.skills),
  );
  // Sans compétence accordée, ce test ne vérifierait rien.
  expect(granted.size).toBeGreaterThan(0);
  const named = tenantPackage.skills
    .filter((skill) => granted.has(skill.slug))
    .flatMap((skill) =>
      skill.tools
        .filter((ref) => CLOSED_APPS.includes(serverOf(ref)))
        .map((ref) => `${skill.slug} : ${ref}`),
    );
  expect(named).toEqual([]);
});

test("les trois compétences documentaires passent par Docs et Microsoft 365, en lecture seule", async () => {
  const tenantPackage = await loadTenantPackage(DIRECTORY);
  const toolsOf = (slug: string) =>
    tenantPackage.skills.find((skill) => skill.slug === slug)?.tools;

  const searchAndRead = [
    "lasuite-docs/search_documents",
    "lasuite-docs/read_document",
    "microsoft-365/search_files",
    "microsoft-365/read_file",
  ];
  expect(toolsOf("find-a-document")).toEqual(searchAndRead);
  expect(toolsOf("check-a-claim")).toEqual(searchAndRead);
  expect(toolsOf("whats-changed")).toEqual([
    "lasuite-docs/list_recent_documents",
  ]);

  // Chaque outil nommé est une lecture revue de son entrée du catalogue : rien d'inventé.
  for (const slug of ["find-a-document", "check-a-claim", "whats-changed"])
    for (const ref of toolsOf(slug) ?? []) {
      const [server, tool] = ref.split("/");
      expect({
        ref,
        read: catalogueEntry(server ?? "")?.readTools?.includes(tool ?? ""),
      }).toEqual({ ref, read: true });
    }
});

test("« À qui appartient ce document » est retirée, « Trouver une page Notion » reste, accordée à personne", async () => {
  const tenantPackage = await loadTenantPackage(DIRECTORY);
  const slugs = tenantPackage.skills.map((skill) => skill.slug);
  expect(slugs).not.toContain("who-owns-this");
  expect(slugs).toContain("find-a-notion-page");
  const granted = tenantPackage.agents.flatMap((agent) =>
    agent.skills.map((skill) => `${agent.id} : ${skill}`),
  );
  expect(granted.filter((line) => line.endsWith(" : who-owns-this"))).toEqual(
    [],
  );
  expect(
    granted.filter((line) => line.endsWith(" : find-a-notion-page")),
  ).toEqual([]);
});

test("knowledge.yaml est vide, et le paquet se charge toujours", async () => {
  const tenantPackage = await loadTenantPackage(DIRECTORY);
  expect(tenantPackage.knowledgeSources).toEqual([]);
});
