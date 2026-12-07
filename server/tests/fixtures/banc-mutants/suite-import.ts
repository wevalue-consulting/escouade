// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#495) : la suite factice que lance `illisible.ts`, pour `banc-mutants-illisible.test.ts`.
 * Ce n'est pas un test du dépôt : son nom ne finit pas en `.test.ts`, et seul ce pilote la nomme.
 *
 * Chaque passage écrit `lancée` dans la marque, puis charge le module BANC_CIBLE au chargement de la
 * suite, comme le ferait un import statique : quand la cible ne se charge plus (module ou nom importé
 * absent), bun ne lance aucun test de cette suite et écrit l'erreur hors de tout test.
 */
import { expect, test } from "bun:test";
import { appendFileSync } from "node:fs";

const cible = process.env.BANC_CIBLE;
const marque = process.env.BANC_MARQUE;
if (!cible || !marque)
  throw new Error(
    "BANC_CIBLE ou BANC_MARQUE manque : cette suite se lance par banc-mutants-illisible.test.ts.",
  );
appendFileSync(marque, "lancée\n");
const { valeur } = await import(cible);

test("la cible vaut un", () => {
  expect(valeur).toBe(1);
});
