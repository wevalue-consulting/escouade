// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#364) : le balayage des révocations interrompues est branché au démarrage du serveur.
 *
 * `settleUnfinishedRevocations` est éprouvé contre la base (`reconnexion-revocation.integration.test.ts`),
 * mais il ne sert que si `index.ts` le lance, et l'arrête à l'extinction. `index.ts` ne se lance pas
 * dans un test : il démarre tout le serveur. Ce qu'il doit faire est donc lu dans sa source, comme
 * `consommation.test.ts` le fait pour #69.
 */
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { UNFINISHED_REVOCATION_AFTER_MS } from "../src/plugins/account-check";

const source = await Bun.file(
  resolve(import.meta.dir, "../src/index.ts"),
).text();

describe("#364 : le serveur dit sans issue connue les révocations interrompues", () => {
  test("index.ts lance le balayage toutes les cinq minutes, sur les révocations de plus de cinq minutes", () => {
    expect(UNFINISHED_REVOCATION_AFTER_MS).toBe(5 * 60_000);
    expect(source).toMatch(
      /const unfinishedRevocationSweep = repeatAfterEach\(async \(\) => \{\s*try \{\s*await pluginStore\.settleUnfinishedRevocations\(\{\s*olderThanMs: UNFINISHED_REVOCATION_AFTER_MS,\s*\}\);[\s\S]*?\}, UNFINISHED_REVOCATION_AFTER_MS\);/,
    );
  });

  test("index.ts l'arrête à l'extinction", () => {
    expect(source).toContain("unfinishedRevocationSweep.stop();");
  });
});
