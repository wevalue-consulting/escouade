// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1390) : le nom de chaque application du catalogue, tel que l'administration l'affiche,
 * pour que le fil, le journal et les cartes de validation la nomment de la même façon.
 *
 * Un appel d'outil ne porte que la clé de son serveur (`mcp__donnees-ouvertes__search_datasets`).
 * Mise en mots, la clé donnait « Donnees Ouvertes », sans accent, et « Datagouv Mcp », là où
 * l'administration écrit « Données ouvertes » et « data.gouv.fr (serveur MCP) ».
 *
 * LA SOURCE RESTE LE CATALOGUE (`server/src/plugins/catalogue.ts`, champ `title`), que le navigateur
 * ne peut pas importer. Cette table en est la copie, et `server/tests/noms-du-catalogue.test.ts`
 * vérifie que chaque entrée du catalogue y figure avec le même nom : une entrée ajoutée ou renommée
 * sans elle fait échouer la CI. Une application qu'un administrateur ajoute par son adresse n'y est
 * pas : sa clé reste mise en mots (`connectorName`).
 *
 * Une entrée retirée du catalogue garde son nom ici ({@link NOMS_RETIRES}) : les conversations
 * gardent les appels faits avant son retrait, et le fil les nomme encore comme l'administration le
 * faisait.
 */
export const NOMS_DU_CATALOGUE: ReadonlyMap<string, string> = new Map([
  ["parallel", "Parallel Search"],
  ["parallel-authenticated", "Parallel Search (API key)"],
  ["exa", "Exa Search"],
  ["exa-authenticated", "Exa Search (API key)"],
  ["firecrawl", "Firecrawl"],
  ["firecrawl-authenticated", "Firecrawl (API key)"],
  ["searxng", "SearXNG"],
  ["donnees-ouvertes", "Données ouvertes"],
  ["legifrance", "Légifrance"],
  ["google-drive", "Google Drive"],
  ["notion", "Notion"],
  ["microsoft-365", "Microsoft 365"],
  ["lasuite-docs", "Docs"],
  ["lasuite-drive", "Fichiers"],
  ["grist", "Grist"],
  ["messagerie", "Messagerie"],
  ["agenda", "Agenda"],
  ["albert", "Collections Albert"],
  ["routines", "Routines"],
  // Retirées du catalogue : voir NOMS_RETIRES.
  ["datagouv-mcp", "data.gouv.fr (serveur MCP)"],
]);

/**
 * Les clés de cette table qui ne sont plus au catalogue, et l'issue qui les a retirées. Le serveur MCP
 * officiel de data.gouv.fr (#873) est retiré par #879 : l'application « Données ouvertes » est le seul
 * chemin vers ces données (spec 29, question 8).
 */
export const NOMS_RETIRES: ReadonlyMap<string, string> = new Map([
  ["datagouv-mcp", "#879"],
]);
