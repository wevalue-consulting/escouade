// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isLoopback } from "./support/boucle-locale";
import {
  type BootDatabase,
  createBootDatabase,
  messages,
  say,
  startFakeModel,
  startServer,
} from "./support/serveur-complet";

/**
 * Rien ne sort du déploiement vers CopilotKit : ni au démarrage, ni pendant une conversation.
 *
 * Le serveur complet tourne en sous-processus sous `support/egress-recorder.ts`, qui note chaque
 * tentative de connexion (fetch, WebSocket, DNS, sockets TCP et TLS) et refuse toute destination
 * hors de la boucle locale. Le test démarre le serveur, le laisse tourner, fait répondre un Bot,
 * relit la conversation, puis lit le relevé.
 *
 * Deux exigences :
 * - aucune tentative vers un hôte CopilotKit (`*.copilotkit.ai`, `*.copilotkit.com`) ;
 * - aucune tentative hors de la boucle locale : le seul modèle et la seule base de ce test y sont.
 *   Une destination nouvelle fait échouer le test, qui la nomme.
 *
 * Le serveur tourne avec le réglage du profil souverain (`.env.souverain.example`) qui coupe la
 * lecture de models.dev : sans lui, le catalogue des modèles lit `https://models.dev/api.json` au
 * démarrage (mesuré le 03/12/2026), ce qui n'est pas un appel à CopilotKit.
 *
 * Il tourne aussi avec les variables d'un ancien déploiement CopilotKit Intelligence, pointées vers
 * les vrais services de CopilotKit : le mode est retiré (#9), elles ne doivent rien rallumer.
 */

/** Les réglages du profil souverain qui ferment une sortie réseau sans rapport avec CopilotKit. */
const PROFIL_SOUVERAIN = { OPENBOT_MODEL_CAPABILITIES_URL: "off" };

/** Ce qu'un `.env` d'avant le retrait d'Intelligence pouvait contenir. */
const ANCIEN_ENV_INTELLIGENCE = {
  INTELLIGENCE_API_URL: "https://api.intelligence.copilotkit.ai",
  INTELLIGENCE_GATEWAY_WS_URL: "wss://realtime.intelligence.copilotkit.ai",
  INTELLIGENCE_API_KEY: "cle-de-projet-factice",
  CPK_INTELLIGENCE_API_KEY: "cpk-cle-de-projet-factice",
  COPILOTKIT_LICENSE_TOKEN: "jeton-de-licence-factice",
  CPK_INTELLIGENCE_LEARNING_CONTAINER_ID: "support",
  INTELLIGENCE_SERVICE_TOKEN: "jeton-de-service-factice",
  INTELLIGENCE_PROJECT_ID: "7",
  OPENBOT_SELF_HOST_BANNER: "true",
};

const RELEVE = mkdtempSync(join(tmpdir(), "escouade-egress-"));
const RECORDER = new URL("./support/egress-recorder.ts", import.meta.url)
  .pathname;

let model: ReturnType<typeof startFakeModel>;
let database: BootDatabase;

beforeAll(async () => {
  model = startFakeModel();
  database = await createBootDatabase();
}, 120_000);

afterAll(async () => {
  model?.stop(true);
  await database?.drop();
  rmSync(RELEVE, { recursive: true, force: true });
});

type Attempt = { api: string; host: string };

function attempts(log: string): Attempt[] {
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Attempt);
}

const COPILOTKIT = /(^|\.)copilotkit\.(ai|com)$/i;

describe("aucun appel vers CopilotKit", () => {
  test("au démarrage et pendant une conversation, rien ne sort de la boucle locale", async () => {
    const log = join(RELEVE, `${randomUUID()}.jsonl`);
    const server = await startServer({
      databaseUrl: database.url,
      modelPort: model.port as number,
      preload: RECORDER,
      extraEnv: {
        ...PROFIL_SOUVERAIN,
        ...ANCIEN_ENV_INTELLIGENCE,
        ESCOUADE_EGRESS_LOG: log,
      },
    });
    const threadId = randomUUID();
    const base = `http://127.0.0.1:${server.port}`;
    // Les réponses sont vérifiées après le relevé : une sortie refusée fait souvent échouer la
    // conversation, et le test doit d'abord nommer la destination.
    let info: number;
    let asked: Awaited<ReturnType<typeof say>>;
    let read: Awaited<ReturnType<typeof messages>>;
    let threads: number;
    try {
      // Les tâches lancées après le démarrage (vérifications, balayages) ont le temps de partir.
      await Bun.sleep(3_000);
      info = (await fetch(`${base}/api/copilotkit/info`)).status;
      asked = await say(server.port, threadId, "Bonjour Escouade");
      read = await messages(server.port, threadId);
      threads = (await fetch(`${base}/api/threads`)).status;
    } finally {
      await server.stop();
    }

    const seen = attempts(log);
    // Le relevé a bien tourné : le serveur a au moins joint le faux modèle.
    expect(seen.length).toBeGreaterThan(0);

    const toCopilotKit = seen.filter((entry) => COPILOTKIT.test(entry.host));
    expect(toCopilotKit).toEqual([]);

    const outside = seen.filter(
      (entry) => entry.host !== "" && !isLoopback(entry.host),
    );
    expect(outside).toEqual([]);

    expect(info).toBe(200);
    expect(asked.status).toBe(200);
    expect(asked.body).toContain("Reçu : Bonjour Escouade");
    expect(read.status).toBe(200);
    expect(read.body).toContain("Reçu : Bonjour Escouade");
    expect(threads).toBeLessThan(500);
  }, 180_000);
});
