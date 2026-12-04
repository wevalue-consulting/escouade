// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isLoopback } from "./support/boucle-locale";
import {
  type RefusingProxy,
  startRefusingProxy,
} from "./support/proxy-refusant";
import {
  type BootDatabase,
  createBootDatabase,
  messages,
  say,
  startFakeModel,
  startServer,
} from "./support/serveur-complet";

/**
 * Aucun appel vers CopilotKit, ni hors de la boucle locale, au démarrage du serveur et pendant une
 * conversation.
 *
 * Le serveur complet tourne en sous-processus sous `support/egress-recorder.ts`, qui note chaque
 * tentative de connexion et refuse toute destination hors de la boucle locale, dans le serveur et
 * dans ses `Worker`. Les voies que ce préchargement ne peut pas remplacer (`Bun.fetch`, le `fetch`
 * d'`undici`, un sous-processus) passent par `support/proxy-refusant.ts`, qui note et refuse à son
 * tour. L'en-tête du préchargement liste les voies couvertes, mesurées une par une, et celles qui ne
 * le sont pas.
 *
 * Le test démarre le serveur, le laisse tourner 3 s, fait répondre un Bot, relit la conversation,
 * puis lit les deux relevés. Il observe ainsi environ 5 s de la vie du serveur : une sortie
 * programmée plus tard lui échappe. Trois exigences :
 * - aucune tentative vers un hôte CopilotKit (`*.copilotkit.ai`, `*.copilotkit.com`) ;
 * - aucune tentative hors de la boucle locale, ni vers une destination illisible : le seul modèle et
 *   la seule base de ce test y sont. Une destination nouvelle fait échouer le test, qui la nomme ;
 * - aucun sous-processus ni `Worker`. Le préchargement ne tourne pas dans un sous-processus : une
 *   connexion qui n'y lit pas les variables de proxy partirait sans être arrêtée. Un `Worker` est
 *   gardé, mais le serveur n'en lance aucun aujourd'hui : en voir un est un changement à regarder.
 *   Le test nomme la commande.
 *
 * Le serveur tourne avec le réglage du profil souverain (`.env.souverain.example`) qui coupe la
 * lecture de models.dev : sans lui, le catalogue des modèles lit `https://models.dev/api.json` au
 * démarrage (mesuré le 03/12/2026), ce qui n'est pas un appel à CopilotKit.
 */

/** Les réglages du profil souverain qui ferment une sortie réseau sans rapport avec CopilotKit. */
const PROFIL_SOUVERAIN = { OPENBOT_MODEL_CAPABILITIES_URL: "off" };

const RELEVE = mkdtempSync(join(tmpdir(), "escouade-egress-"));
const RECORDER = fileURLToPath(
  new URL("./support/egress-recorder.ts", import.meta.url),
);

let model: ReturnType<typeof startFakeModel>;
let database: BootDatabase;
let proxy: RefusingProxy;

beforeAll(async () => {
  model = startFakeModel();
  proxy = startRefusingProxy();
  database = await createBootDatabase();
}, 120_000);

afterAll(async () => {
  model?.stop(true);
  proxy?.stop();
  await database?.drop();
  rmSync(RELEVE, { recursive: true, force: true });
});

/** Une connexion (`host`) ou un processus lancé (`command`). */
type Entry = { api: string; host?: string; command?: string };

function entries(log: string): Entry[] {
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Entry);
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
        ...proxy.env,
        ESCOUADE_EGRESS_LOG: log,
      },
    });
    const threadId = randomUUID();
    const base = `http://127.0.0.1:${server.port}`;
    // Les réponses, et l'erreur qui aurait interrompu la conversation, sont vérifiées après le
    // relevé : une sortie refusée fait souvent échouer la conversation, voire tomber le serveur, et
    // le test doit d'abord nommer la destination.
    let info = 0;
    let asked = { status: 0, body: "" };
    let read = { status: 0, body: "" };
    let threads = 0;
    let interrupted: string | null = null;
    try {
      // Les tâches lancées après le démarrage (vérifications, balayages) ont le temps de partir.
      await Bun.sleep(3_000);
      info = (await fetch(`${base}/api/copilotkit/info`)).status;
      asked = await say(server.port, threadId, "Bonjour Escouade");
      read = await messages(server.port, threadId);
      threads = (await fetch(`${base}/api/threads`)).status;
    } catch (error) {
      interrupted = `${error}\n--- sortie du serveur ---\n${server.output().slice(-3_000)}`;
    } finally {
      await server.stop();
    }

    const seen: Entry[] = [...entries(log), ...proxy.attempts];
    const connections = seen.filter((entry) => entry.command === undefined);
    const processes = seen.filter((entry) => entry.command !== undefined);

    const toCopilotKit = connections.filter((entry) =>
      COPILOTKIT.test(entry.host ?? ""),
    );
    expect(toCopilotKit).toEqual([]);

    const outside = connections.filter(
      (entry) => !isLoopback(entry.host ?? ""),
    );
    expect(outside).toEqual([]);

    expect(processes).toEqual([]);

    // Le relevé a bien tourné : il a vu l'appel au faux modèle.
    expect(connections).toContainEqual({ api: "fetch", host: "127.0.0.1" });

    expect(interrupted).toBeNull();
    expect(info).toBe(200);
    expect(asked.status).toBe(200);
    expect(asked.body).toContain("Reçu : Bonjour Escouade");
    expect(read.status).toBe(200);
    expect(read.body).toContain("Reçu : Bonjour Escouade");
    expect(threads).toBeLessThan(500);
  }, 180_000);
});
