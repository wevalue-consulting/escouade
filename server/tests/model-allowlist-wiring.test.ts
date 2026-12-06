// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import {
  modelAllowlistProblems,
  modelSettingsFixedBy,
} from "../src/admin/model-allowlist-config";

/* #29 : ce que le démarrage fixe et ce qu'il signale, tel qu'index.ts l'utilise. */
describe("ce que le démarrage fixe", () => {
  test("en équipe, MODEL_ALLOWLIST fixe une liste active", () => {
    expect(
      modelSettingsFixedBy({
        singleUser: false,
        modelAllowlist: ["openai/gpt-4.1"],
      }),
    ).toEqual({
      modelAllowlist: { enabled: true, models: ["openai/gpt-4.1"] },
    });
  });

  test("sans la variable, l'écran garde la main", () => {
    expect(modelSettingsFixedBy({ singleUser: false })).toBeUndefined();
  });

  test("une personne seule voit tout, même si la variable est posée", () => {
    expect(
      modelSettingsFixedBy({
        singleUser: true,
        modelAllowlist: ["openai/gpt-4.1"],
      }),
    ).toEqual({ modelAllowlist: { enabled: false, models: [] } });
  });
});

describe("ce que le démarrage signale", () => {
  const model = { provider: "openai", defaultModel: "gpt-4.1" };

  test("rien quand la liste nomme le modèle par défaut de ce fournisseur", () => {
    expect(
      modelAllowlistProblems(["openai/gpt-4.1", "openai/gpt-4o"], model),
    ).toEqual({ foreign: [], withoutProvider: [], defaultMissing: false });
  });

  test("le modèle par défaut oublié", () => {
    expect(modelAllowlistProblems(["openai/gpt-4o"], model)).toEqual({
      foreign: [],
      withoutProvider: [],
      defaultMissing: true,
    });
  });

  test("une entrée d'un autre fournisseur", () => {
    expect(
      modelAllowlistProblems(["openai/gpt-4.1", "anthropic/claude"], model),
    ).toEqual({
      foreign: ["anthropic/claude"],
      withoutProvider: [],
      defaultMissing: false,
    });
  });

  /* #308 : un nom sans fournisseur n'est pas d'un autre fournisseur ; il est dit à part. */
  test("une entrée sans fournisseur, celle d'un collègue IA distant", () => {
    expect(
      modelAllowlistProblems(["openai/gpt-4.1", "gpt-distant"], model),
    ).toEqual({
      foreign: [],
      withoutProvider: ["gpt-distant"],
      defaultMissing: false,
    });
  });
});
