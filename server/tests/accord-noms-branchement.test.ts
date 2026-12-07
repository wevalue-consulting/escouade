// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * #231 : l'écran Mots de passe nomme le collègue IA de chaque accord, par `grants.botNames` du
 * service. Sans ce branchement, chaque accord s'afficherait « Un collègue IA supprimé ». `index.ts`
 * ne se lance pas dans un test : il démarre tout le serveur. Le branchement est donc lu dans sa
 * source, comme `revocation-interrompue-branchement.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";

const source = await Bun.file(
  resolve(import.meta.dir, "../src/index.ts"),
).text();

describe("#231 : le nom des collègues IA des accords", () => {
  test("index.ts branche createGrantBotNames dans les accords du service des connexions", () => {
    expect(source).toMatch(
      /const signInService = computerGateway\s*\?\s*createSignInService\(\{[\s\S]*?grants: \{[\s\S]*?botNames: createGrantBotNames\(database\),[\s\S]*?\},/,
    );
  });
});
