// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  type BootDatabase,
  createBootDatabase,
  startFakeModel,
  startServer,
} from "./support/serveur-complet";

/**
 * Escouade (#54) : la liste des modèles que le démarrage fixe, lue sur le serveur complet.
 *
 * `index.ts` passe à `fixSettings` ce que décide `modelSettingsFixedBy` (testé à part dans
 * `model-allowlist-wiring.test.ts`). Aucun test ne chargeait `index.ts` : retirer cet appel ne
 * faisait rien échouer. Ici, le serveur est lancé en sous-processus (`support/serveur-complet.ts`),
 * puis lu comme l'écran d'administration le lit, par `GET /api/admin/enterprise` : c'est aussi ce
 * qu'on vérifie sur une instance après un déploiement.
 *
 * Le serveur part en mode une personne, le seul qui démarre sans fournisseur d'identité. Il fixe
 * lui aussi la liste, coupée, même quand `MODEL_ALLOWLIST` est posée : la variable y est sans effet.
 */

let model: ReturnType<typeof startFakeModel>;
let database: BootDatabase;

beforeAll(async () => {
  model = startFakeModel();
  database = await createBootDatabase();
}, 120_000);

afterAll(async () => {
  model?.stop(true);
  await database?.drop();
});

type Enterprise = {
  fixedSettings: string[];
  settings: { modelAllowlist: { enabled: boolean; models: string[] } };
};

describe("la liste des modèles fixée au démarrage", () => {
  test("le serveur complet la fixe, et l'écran ne peut plus l'écrire", async () => {
    const server = await startServer({
      databaseUrl: database.url,
      modelPort: model.port as number,
      extraEnv: { MODEL_ALLOWLIST: "openai/albert-test" },
    });
    try {
      const base = `http://127.0.0.1:${server.port}/api/admin/enterprise`;
      const read = await fetch(base);
      expect(read.status).toBe(200);
      const enterprise = (await read.json()) as Enterprise;
      expect(enterprise.fixedSettings).toContain("modelAllowlist");
      // Une personne seule voit tous les modèles : la variable ne restreint rien.
      expect(enterprise.settings.modelAllowlist).toEqual({
        enabled: false,
        models: [],
      });

      const written = await fetch(`${base}/settings/modelAllowlist`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          value: { enabled: true, models: ["openai/albert-test"] },
        }),
      });
      expect(written.status).toBe(409);
    } finally {
      await server.stop();
    }
  }, 120_000);
});
