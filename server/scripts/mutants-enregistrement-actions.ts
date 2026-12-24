// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de l'option « Enregistrement des actions » sur l'ordinateur de la personne (#990) : la
 * garde `guardHostAccess` (`admin/controls.ts`) n'enregistre une commande que si l'administrateur a
 * activé l'option, et l'enregistre quand elle l'est.
 *
 *   TEST_DATABASE_URL=… bun server/scripts/mutants-enregistrement-actions.ts      # depuis la racine
 *   TEST_DATABASE_URL=… bun server/scripts/mutants-enregistrement-actions.ts 1    # seulement ce numéro
 *
 * La suite a besoin d'une base migrée. `BANC_A_SEC=1` ne fait que le contrôle des textes
 * (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

const SUITE = "server/tests/enterprise-controls.integration.test.ts";
const CONTROLS = "server/src/admin/controls.ts";
const CONDITION =
  "      if (!controls?.snapshot()?.settings.actionRecording) return;\n";

const MUTANTS: Mutant[] = [
  {
    name: "option coupée, une commande de l'ordinateur de la personne est enregistrée quand même",
    group: "option",
    file: CONTROLS,
    from: CONDITION,
    to: "      if (!controls) return;\n",
    suites: [SUITE],
  },
  {
    name: "option active, une commande de l'ordinateur de la personne n'est plus enregistrée",
    group: "option",
    file: CONTROLS,
    from: CONDITION,
    to: "      return;\n",
    suites: [SUITE],
  },
];

await jouerLesMutants(MUTANTS, { needsDatabase: new Set([SUITE]) });
