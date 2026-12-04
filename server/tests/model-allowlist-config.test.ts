// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { loadConfig, modelAllowlistFromEnvironment } from "../src/config";
import { testEnvironment } from "./support/environment";

/* #29 : la liste blanche des modèles posée par la configuration. */
describe("MODEL_ALLOWLIST", () => {
  test("absente ou vide : rien n'est fixé, l'écran d'administration décide", () => {
    expect(modelAllowlistFromEnvironment({})).toEqual({});
    expect(modelAllowlistFromEnvironment({ MODEL_ALLOWLIST: "" })).toEqual({});
    expect(modelAllowlistFromEnvironment({ MODEL_ALLOWLIST: " , " })).toEqual(
      {},
    );
    expect(loadConfig(testEnvironment()).modelAllowlist).toBeUndefined();
  });

  test("lue comme la liste de l'écran, sans espaces ni doublons", () => {
    expect(
      modelAllowlistFromEnvironment({
        MODEL_ALLOWLIST:
          " openai/gpt-4.1 ,openrouter/mistralai/mistral-large, openai/gpt-4.1",
      }),
    ).toEqual({
      modelAllowlist: ["openai/gpt-4.1", "openrouter/mistralai/mistral-large"],
    });
    expect(
      loadConfig(testEnvironment({ MODEL_ALLOWLIST: "openai/gpt-4.1" }))
        .modelAllowlist,
    ).toEqual(["openai/gpt-4.1"]);
  });

  test("une entrée qui n'est pas fournisseur/modèle refuse le démarrage", () => {
    for (const entry of ["gpt-4.1", "/gpt-4.1", "openai/", "openai/gpt 4.1"]) {
      expect(() =>
        modelAllowlistFromEnvironment({
          MODEL_ALLOWLIST: `openai/gpt-4.1,${entry}`,
        }),
      ).toThrow(/MODEL_ALLOWLIST lists .* which is not <provider>\/<model>/);
    }
  });
});
