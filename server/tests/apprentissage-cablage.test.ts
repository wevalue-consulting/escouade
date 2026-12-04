// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { messagesDeLaCle } from "../src/apprentissage/analyse";
import { BALAYAGE_MS, demarrerBalayage } from "../src/apprentissage/cablage";
import { DEFAUTS } from "../src/apprentissage/config";
import type { ApprentissageStore } from "../src/apprentissage/store";
import { createApp } from "../src/app";
import { loadConfig } from "../src/config";
import type { Edition } from "../src/edition";
import { testEnvironment } from "./support/environment";

/**
 * Le câblage de l'apprentissage (#61), sans base : où `createApp` monte ses routes et avec quel
 * partage, et le rythme de la boucle. La passe elle-même est dans
 * `apprentissage-cablage.integration.test.ts`.
 */

/** Un magasin qui ne répond qu'aux lectures de la personne. */
const magasin = {
  reglage: async () => ({ actif: false, actifDepuis: null }),
  mesDemandes: async () => [],
} as unknown as ApprentissageStore;

/** L'app d'une édition, avec ou sans l'apprentissage (`coworker.apprentissage`). */
function appDe(edition: Edition, avecApprentissage = true) {
  const config = loadConfig(
    testEnvironment({
      GOOGLE_OAUTH_CLIENT_ID: undefined,
      GOOGLE_OAUTH_CLIENT_SECRET: undefined,
      BETTER_AUTH_SECRET: undefined,
      BETTER_AUTH_URL: undefined,
      INITIAL_ADMIN_EMAILS: undefined,
      OPENBOT_EDITION: edition,
      OPENBOT_SINGLE_USER: "true",
      AGENT_COMPUTER_URL: "http://127.0.0.1:7000",
    }),
  );
  // createApp est positionnel : `coworker` est le 34e paramètre (voir recorder-scope).
  const args = new Array(createApp.length) as unknown as Parameters<
    typeof createApp
  >;
  args[0] = config;
  if (avecApprentissage)
    args[33] = {
      apprentissage: { magasin, config: DEFAUTS, menu: async () => [] },
    };
  return createApp(...args);
}

describe("createApp monte l'apprentissage", () => {
  test("dans l'édition équipe, avec le partage", async () => {
    const app = appDe("team");
    const reponse = await app.request("/api/apprentissage/reglage");
    expect(reponse.status).toBe(200);
    const { instance } = (await reponse.json()) as {
      instance: { actif: boolean; partage: boolean };
    };
    expect(instance).toMatchObject({ actif: true, partage: true });
    expect((await app.request("/api/apprentissage/partages")).status).toBe(200);
  });

  test("dans l'édition personnelle, sans partage", async () => {
    const app = appDe("personal");
    const reponse = await app.request("/api/apprentissage/reglage");
    expect(reponse.status).toBe(200);
    const { instance } = (await reponse.json()) as {
      instance: { partage: boolean };
    };
    expect(instance.partage).toBe(false);
    expect((await app.request("/api/apprentissage/partages")).status).toBe(404);
  });

  test("sans câblage, rien n'est monté : les sections des pages restent masquées", async () => {
    expect(
      (await appDe("team", false).request("/api/apprentissage/reglage")).status,
    ).toBe(404);
  });
});

describe("la boucle", () => {
  test("une première passe peu après le démarrage, puis toutes les cinq minutes après la fin de la précédente", async () => {
    expect(BALAYAGE_MS).toBe(5 * 60_000);
    let passes = 0;
    const boucle = demarrerBalayage(
      async () => {
        passes++;
        return {
          offertes: 0,
          analysees: 0,
          proposees: 0,
          oubliees: 0,
          echecs: [],
        };
      },
      { premierMs: 5, toutesLesMs: 60_000 },
    );
    try {
      await Bun.sleep(100);
      // La première est partie ; la suivante attend sa minute.
      expect(passes).toBe(1);
    } finally {
      boucle.stop();
    }
  });
});

describe("messagesDeLaCle", () => {
  test.each([
    ["thread-1:3", 3],
    ["thread:avec:deux-points:12", 12],
    ["thread-1:", null],
    ["thread-1", null],
    ["thread-1:3:forgee", null],
    ["thread-1:-2", null],
  ] as const)("%p → %p", (cle, attendu) => {
    expect(messagesDeLaCle(cle)).toBe(attendu);
  });
});
