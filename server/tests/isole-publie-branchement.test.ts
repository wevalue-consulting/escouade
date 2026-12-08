// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * #605 (suite) : le résolveur de sièges que `index.ts` branche sur la passerelle de l'ordinateur est
 * `deploymentComputerSeats`, celui qu'appelle l'essai à deux comptes
 * (`isole-publie.integration.test.ts`).
 *
 * La revue de la PR 612 a trouvé un mutant du branchement, écrit à la main dans `index.ts`, qui
 * demandait le verdict pour le propriétaire du collègue IA : un administrateur retrouvait
 * l'ordinateur et les sessions du propriétaire, et aucun test ne tombait, parce que l'essai
 * construisait son propre résolveur. `index.ts` ne se lance pas dans un test : il démarre tout le
 * serveur. Le branchement est donc lu dans sa source, comme `accord-noms-branchement.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { stripComments } from "./support/source-scan";

const source = stripComments(
  await Bun.file(resolve(import.meta.dir, "../src/index.ts")).text(),
);

describe("#605 : le résolveur de sièges du serveur", () => {
  test("index.ts prend celui du déploiement, que l'essai à deux comptes appelle", () => {
    expect(source).toMatch(
      /const servicesEnabled = Boolean\(config\.services\?\.length\);/,
    );
    expect(source).toMatch(
      /const computerSeats = computerProvider\s*\?\s*deploymentComputerSeats\(\s*database,\s*computerProvider,\s*servicesEnabled,?\s*\)\s*:\s*undefined;/,
    );
  });

  test("index.ts n'en construit pas un autre à la main", () => {
    expect(source).not.toMatch(/createComputerSeatResolver\s*\(/);
    expect(source).not.toMatch(/\brunsIsolated\s*\(/);
  });
});
