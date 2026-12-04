// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type BootDatabase,
  createBootDatabase,
  messages,
  say,
  startFakeModel,
  startServer,
} from "./support/serveur-complet";

/**
 * Critère de fin du lot 2 : le serveur complet (`src/index.ts`) démarre SANS AUCUNE variable
 * Intelligence ni clé CopilotKit, fait tourner une conversation avec un Bot, et la relit après un
 * redémarrage.
 *
 * Le serveur est lancé en sous-processus, avec un environnement construit ici et rien d'autre
 * (`support/serveur-complet.ts`). Sa base est créée et migrée pour ce test, puis supprimée. Le Bot
 * est le Bot intégré du paquet d'exemple, et son modèle un faux endpoint compatible OpenAI en Chat
 * Completions, comme Albert, qui répond « Reçu : » suivi du dernier message de la personne.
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

const boot = () =>
  startServer({ databaseUrl: database.url, modelPort: model.port as number });

describe("serveur complet sans CopilotKit Intelligence", () => {
  test("démarre, fait tourner une conversation et la relit après redémarrage", async () => {
    const threadId = randomUUID();
    const first = await boot();
    try {
      const capabilities = (await (
        await fetch(`http://127.0.0.1:${first.port}/api/capabilities`)
      ).json()) as { mode: string };
      expect(capabilities.mode).toBe("postgres");

      const info = (await (
        await fetch(`http://127.0.0.1:${first.port}/api/copilotkit/info`)
      ).json()) as { mode?: string; intelligence?: unknown };
      expect(info.mode).toBe("sse");
      expect(info.intelligence).toBeUndefined();

      const asked = await say(first.port, threadId, "Bonjour Escouade");
      expect(asked.status).toBe(200);
      expect(asked.body).toContain("Reçu : Bonjour Escouade");
      // Pas d'attente ici : l'arrêt (SIGTERM) vide les écritures du runner avant de quitter.
    } finally {
      await first.stop();
    }
    expect(first.output()).not.toContain("CopilotKit Intelligence is required");

    const second = await boot();
    try {
      const read = await messages(second.port, threadId);
      expect(read.status).toBe(200);
      expect(read.body).toContain("Bonjour Escouade");
      expect(read.body).toContain("Reçu : Bonjour Escouade");
    } finally {
      await second.stop();
    }
  }, 180_000);
});
