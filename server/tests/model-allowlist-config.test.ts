// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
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

/*
 * #54 : un collègue IA distant choisit son modèle, que la porte ne lit qu'à la fin de son flux
 * (`governRun`, `src/admin/gate.ts`), et seulement pour un tour lancé depuis le navigateur. Le guide
 * promettait qu'un modèle hors liste n'est « ni proposé ni exécuté ». Arbitrage du pilote (option A) :
 * le dire, plutôt que refuser d'office un collègue IA distant tant que la liste est activée.
 */
describe("le guide des administrateurs et le collègue IA distant", () => {
  const guide = async () =>
    (
      await Bun.file(
        resolve(import.meta.dir, "..", "..", "docs/guide/administrateurs.md"),
      ).text()
    ).replace(/\s+/g, " ");
  const section = (texte: string, titre: string) => {
    const debut = texte.indexOf(`### ${titre}`);
    expect(debut).toBeGreaterThanOrEqual(0);
    const fin = texte.indexOf(" ### ", debut + 4);
    return texte.slice(debut, fin < 0 ? undefined : fin);
  };

  test("la liste fixée ne promet pas qu'un modèle hors liste n'est jamais exécuté", async () => {
    const liste = section(
      await guide(),
      "Fixer la liste des modèles dans la configuration",
    );
    expect(liste).not.toContain("ni proposé ni exécuté");
    expect(liste).toContain(
      "Un modèle hors liste n'est pas proposé, et un collègue IA intégré qui l'utilise est refusé avant de s'exécuter.",
    );
    expect(liste).toContain(
      "Un collègue IA distant n'est pas arrêté par la liste",
    );
    expect(liste).toContain(
      "Son modèle n'est relevé qu'ensuite, et seulement pour un tour lancé depuis le navigateur",
    );
    expect(liste).toContain(
      "inscrit au registre (`model.refused`), la réponse déjà rendue",
    );
    expect(liste).toContain(
      "Un tour qui ne part pas du navigateur (tâche programmée, point de suivi, conversation de groupe, messagerie, par exemple) n'est pas comparé à la liste",
    );
  });

  test("le registre dit le refus d'un modèle distant relevé après sa réponse", async () => {
    const chaine = section(
      await guide(),
      "Suivre une demande dans le registre",
    );
    expect(chaine).toContain(
      "y compris celui d'un collègue IA distant lancé depuis le navigateur, relevé à la fin de son flux, sa réponse déjà rendue",
    );
  });
});
