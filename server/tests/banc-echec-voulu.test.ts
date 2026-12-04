// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";

// Banc d'essai de #35 : ce test échoue exprès, pour prouver que la règle de fusion refuse un `tests`
// rouge sur la tête. Le commit suivant le retire.
test("banc d'essai #35 : échec voulu", () => {
  expect(1 + 1).toBe(3);
});
