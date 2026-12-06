// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { join, relative } from "node:path";
import * as ts from "typescript";

/*
 * Escouade (#392) : le `tsc` du superviseur (étape « Types (supervisor) » de la CI) lit ses tests, et
 * pas seulement `src`. Bun efface les types sans les vérifier : une erreur du banc Docker est restée
 * invisible sur `main` tant que le `tsconfig` ne lisait que `src`. Les fichiers sont ceux que
 * TypeScript retient lui-même de ce `tsconfig`, `extends` compris.
 */
test("the supervisor's type check reads its tests, the Docker bench included (#392)", () => {
  const root = join(import.meta.dir, "..");
  const read = ts.readConfigFile(join(root, "tsconfig.json"), ts.sys.readFile);
  if (read.error)
    throw new Error(
      ts.flattenDiagnosticMessageText(read.error.messageText, "\n"),
    );
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, root);
  const files = parsed.fileNames.map((file) => relative(root, file));
  expect(files).toEqual(
    expect.arrayContaining([
      "src/docker.ts",
      "tests/docker.integration.test.ts",
      "tests/fixtures/docker-lifecycle.ts",
    ]),
  );
});
