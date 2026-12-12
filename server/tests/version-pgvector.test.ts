// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { supportsFilteredRecall } from "../scripts/migrate";

test.each(["0.8.0", "0.8.7", "0.10.0", "1.0.0"])(
  "le rappel filtré est disponible avec pgvector %s",
  (version) => {
    expect(supportsFilteredRecall(version)).toBe(true);
  },
);

test.each([undefined, null, "", "0.6.0", "0.7.99", "0.8.0-rc1", "x.8.0"])(
  "pgvector %s ne garantit pas le rappel filtré",
  (version) => {
    expect(supportsFilteredRecall(version)).toBe(false);
  },
);
