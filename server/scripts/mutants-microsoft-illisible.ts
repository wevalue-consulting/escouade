// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants des lectures de Microsoft 365 dont le corps ne se lit pas (#1992) : une erreur, jamais une
 * liste vide.
 *
 *   bun server/scripts/mutants-microsoft-illisible.ts        # depuis la racine
 *   bun server/scripts/mutants-microsoft-illisible.ts 1 3    # seulement ces numéros
 *
 * Aucune base n'est nécessaire. `BANC_A_SEC=1` ne fait que le contrôle des textes
 * (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

const commun = {
  group: "microsoft",
  file: "server/src/plugins/microsoft-graph.ts",
  suites: ["server/tests/microsoft-graph-corps-illisible.test.ts"],
};

const MUTANTS: Mutant[] = [
  {
    ...commun,
    name: "un corps illisible redevient une liste vide",
    from: "  throw new ReponseIllisible(lu.reason);\n",
    to: "  return {} as T;\n",
  },
  {
    ...commun,
    name: "un corps JSON qui n'est pas un objet passe pour une réponse",
    from: '    if (lu.value !== null && typeof lu.value === "object") return lu.value as T;\n',
    to: "    if (lu.value !== undefined) return (lu.value ?? {}) as T;\n",
  },
  {
    ...commun,
    name: "une coupure n'est plus relancée",
    from: '  ...(raison === "cut" ? { transient: true as const } : {}),\n',
    to: "",
  },
  {
    ...commun,
    name: "un délai dépassé est relancé",
    from: '  ...(raison === "cut" ? { transient: true as const } : {}),\n',
    to: "  transient: true as const,\n",
  },
  {
    ...commun,
    name: "l'agenda perd sa propre phrase",
    from: "    return lu instanceof ReponseIllisible ? null : lu;\n",
    to: "    if (lu instanceof ReponseIllisible) throw lu;\n    return lu;\n",
  },
  {
    ...commun,
    name: "le registre perd l'identifiant du fichier qui ne s'est pas lu",
    from: "      return { ...echecIllisible(file), identifiers };\n",
    to: "      return echecIllisible(file);\n",
  },
  {
    ...commun,
    name: "des pièces jointes non listées sont passées sous silence",
    from: "    if (piecesInconnues)\n",
    to: "    if (false)\n",
  },
  {
    ...commun,
    name: "une réponse trop longue passe pour un corps illisible",
    from: "  if (error instanceof ReponseIllisible) return error;\n  throw error;\n",
    to: '  if (error instanceof ReponseIllisible) return error;\n  return new ReponseIllisible("cut");\n',
  },
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
