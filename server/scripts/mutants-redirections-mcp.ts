// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de #1929 : le client MCP (`server/src/plugins/mcp.ts`) ne suit une redirection que sur la
 * même origine.
 *
 *   bun server/scripts/mutants-redirections-mcp.ts       # depuis la racine
 *   bun server/scripts/mutants-redirections-mcp.ts 2     # seulement ce numéro
 *
 * Par le banc commun (`support/mutants.ts`). Sans base de données.
 */
import { jouerLesMutants } from "./support/mutants";

const MCP = "server/src/plugins/mcp.ts";
const SUITE = "server/tests/mcp-redirections.test.ts";

const MUTANTS = [
  {
    name: "le client MCP reprend le fetch ordinaire, qui suit tout",
    from: "    fetch: fetchOnSameOrigin,\n",
    to: "",
  },
  {
    name: "les redirections sont suivies par fetch lui-même, avant tout jugement",
    from: 'redirect: "manual" };',
    to: 'redirect: "follow" };',
  },
  {
    name: "seul l'hôte est comparé : un autre port ou un autre protocole passe",
    from: "    if (next?.origin !== url.origin)",
    to: "    if (next?.hostname !== url.hostname)",
  },
  {
    name: "une redirection vers une autre origine est suivie",
    from: "    if (next?.origin !== url.origin)",
    to: "    if (!next)",
  },
  {
    name: "une boucle de redirections ne s'arrête plus à trois",
    from: "    if (followed >= REDIRECTS_MAX)",
    to: "    if (followed >= 30)",
  },
  {
    name: "un POST redirigé par un 302 repart avec son corps",
    from: '        method === "POST")\n',
    to: '        method === "PUT")\n',
  },
];

await jouerLesMutants(
  MUTANTS.map((mutant) => ({
    ...mutant,
    group: "redirections MCP (#1929)",
    file: MCP,
    suites: [SUITE],
  })),
  { needsDatabase: new Set() },
);
