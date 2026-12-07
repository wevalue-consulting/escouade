// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#495) : la seconde suite factice que lance `illisible.ts`, pour
 * `banc-mutants-illisible.test.ts`. Ce n'est pas un test du dépôt : son nom ne finit pas en
 * `.test.ts`, et seul ce pilote la nomme.
 *
 * Elle relit le texte du module BANC_CIBLE sans jamais l'importer : elle se charge donc toujours, et
 * son test nommé échoue dès que la ligne d'import de la cible change. C'est ce qui permet de vérifier
 * qu'un mutant dont la cible ne se charge plus reste INVALIDE quand une autre de ses suites le tue.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

test("la cible importe toujours son voisin", () => {
  const cible = process.env.BANC_CIBLE;
  if (!cible)
    throw new Error(
      "BANC_CIBLE manque : cette suite se lance par banc-mutants-illisible.test.ts.",
    );
  expect(readFileSync(cible, "utf8")).toContain(
    'import { un } from "./voisin.ts";',
  );
});
