// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import type { TriggerSuggestion } from "prompt-area/helpers";
import {
  agentTrigger,
  toAgentOptions,
} from "@/components/channels/composer/triggers";

/**
 * Escouade (#2063) : l'accueil propose tous les collègues IA derrière `@`. Deux homonymes y avaient
 * deux lignes identiques. La liste dit leur nom distinct ; la mention garde le nom, que lisent les
 * collègues IA.
 */

const OPTIONS = toAgentOptions([
  { id: "veille", name: "Veille", title: "Veille réglementaire" },
  { id: "installe-1", name: "Veille", rangCatalogue: 1 },
  { id: "installe-2", name: "Veille", rangCatalogue: 2 },
]);

async function proposes(query: string) {
  const { onSearch } = agentTrigger(OPTIONS);
  return (await onSearch?.(query, {
    signal: new AbortController().signal,
  })) as TriggerSuggestion[];
}

test("deux homonymes ont deux lignes différentes dans la liste", async () => {
  expect(
    (await proposes("Vei")).map(({ value, label }) => [value, label]),
  ).toEqual([
    ["veille", "Veille"],
    ["installe-1", "Veille (catalogue 1)"],
    ["installe-2", "Veille (catalogue 2)"],
  ]);
  // Le nom distinct se cherche aussi.
  expect((await proposes("catalogue 2")).map(({ value }) => value)).toEqual([
    "installe-2",
  ]);
});

test("la mention garde le nom du collègue IA choisi", async () => {
  const { onSelect } = agentTrigger(OPTIONS);
  for (const suggestion of await proposes("Vei"))
    expect(onSelect?.(suggestion)).toBe("Veille");
});
