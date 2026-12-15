// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants du refus de l'ordinateur par la route des validations (#946) : une règle d'action
 * (`ActionRefusedError`), la politique réseau d'une navigation (`NavigationRefusedError`) et la limite
 * de l'espace de travail (`WorkspaceRefusedError`) répondent 403, avec la raison et, pour une règle
 * d'action, la règle, par `POST /api/approvals/computer/:botId` comme par les routes directes de
 * l'ordinateur ; une panne reste une panne. Une seule forme pour les deux (`computerRefusal`,
 * `server/src/computer/gateway.ts`).
 *
 *   bun server/scripts/mutants-refus-regle.ts        # depuis la racine
 *   bun server/scripts/mutants-refus-regle.ts 1 4    # seulement ces numéros
 *
 * Chaque mutant modifie un passage d'un fichier, lance la suite qui doit le tenir, puis remet le
 * fichier octet pour octet. Un mutant est tué quand au moins un test de la suite échoue. La suite
 * n'a pas besoin de base.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// La suite.
const REFUS_TESTS = "server/tests/refus-regle-route-validations.test.ts";

// Les fichiers mutés.
const APPROVAL_ROUTES = "server/src/approvals/routes.ts";
const GATEWAY = "server/src/computer/gateway.ts";
const COMPUTER_ROUTES = "server/src/computer/routes.ts";

const MUTANTS: Mutant[] = [
  {
    name: "validations : un refus de l'ordinateur retombe à onError, en panne (500)",
    group: "validations",
    file: APPROVAL_ROUTES,
    from: "      if (refusal) return context.json(refusal, 403);\n      throw error;\n",
    to: "      throw error;\n",
    suites: [REFUS_TESTS],
  },
  {
    name: "validations : un refus de l'ordinateur répond 400, comme une demande invalide",
    group: "validations",
    file: APPROVAL_ROUTES,
    from: "      if (refusal) return context.json(refusal, 403);\n      throw error;\n",
    to: "      if (refusal) return context.json(refusal, 400);\n      throw error;\n",
    suites: [REFUS_TESTS],
  },
  {
    name: "validations : un refus de l'ordinateur répond 500, avec sa raison",
    group: "validations",
    file: APPROVAL_ROUTES,
    from: "      if (refusal) return context.json(refusal, 403);\n      throw error;\n",
    to: "      if (refusal) return context.json(refusal, 500);\n      throw error;\n",
    suites: [REFUS_TESTS],
  },
  {
    name: "forme : le refus d'une règle d'action ne nomme plus sa règle",
    group: "forme",
    file: GATEWAY,
    from: "    return { error: error.message, rule: error.rule };\n",
    to: "    return { error: error.message };\n",
    suites: [REFUS_TESTS],
  },
  {
    name: "forme : le refus d'une règle d'action n'est plus reconnu",
    group: "forme",
    file: GATEWAY,
    from: "  if (error instanceof ActionRefusedError)\n    return { error: error.message, rule: error.rule };\n",
    to: "",
    suites: [REFUS_TESTS],
  },
  {
    name: "forme : une navigation refusée par la politique réseau n'est plus un refus",
    group: "forme",
    file: GATEWAY,
    from: "    error instanceof NavigationRefusedError ||\n    error instanceof WorkspaceRefusedError\n",
    to: "    error instanceof WorkspaceRefusedError\n",
    suites: [REFUS_TESTS],
  },
  {
    name: "forme : un chemin refusé hors de l'espace de travail n'est plus un refus",
    group: "forme",
    file: GATEWAY,
    from: "    error instanceof NavigationRefusedError ||\n    error instanceof WorkspaceRefusedError\n",
    to: "    error instanceof NavigationRefusedError\n",
    suites: [REFUS_TESTS],
  },
  {
    name: "forme : toute erreur de l'ordinateur passe pour un refus, une panne comprise",
    group: "forme",
    file: GATEWAY,
    from: "    error instanceof NavigationRefusedError ||\n    error instanceof WorkspaceRefusedError\n",
    to: "    error instanceof Error\n",
    suites: [REFUS_TESTS],
  },
  {
    name: "directes : une action refusée par une règle redevient une panne sur la route directe",
    group: "directes",
    file: COMPUTER_ROUTES,
    from: "  const refusal = computerRefusal(error);\n  if (refusal) return context.json(refusal, 403);\n  return context.json(errorBody(error), statusFor(error));\n}\n",
    to: "  return context.json(errorBody(error), statusFor(error));\n}\n",
    suites: [REFUS_TESTS],
  },
  {
    name: "directes : une navigation refusée redevient une panne sur la route directe",
    group: "directes",
    file: COMPUTER_ROUTES,
    from: "      const refusal = computerRefusal(error);\n      if (refusal) return context.json(refusal, 403);\n      return context.json(errorBody(error), statusFor(error));\n",
    to: "      return context.json(errorBody(error), statusFor(error));\n",
    suites: [REFUS_TESTS],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`). `BANC_A_SEC=1` ne fait que le
 * contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, { needsDatabase: new Set() });
