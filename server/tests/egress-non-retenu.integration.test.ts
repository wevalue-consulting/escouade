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
  toutesLesVariablesNonRetenues,
  VARIABLES_DU_BUREAU_ET_DU_MOBILE_POSEES,
} from "./support/fonctions-non-retenues";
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
 * Escouade (#206, spec 09 §1) : le serveur complet démarre avec le `.env` d'un déploiement qui pose
 * les variables de chaque fonction d'OpenBot non retenue, du bureau et du mobile, sans
 * `OPENBOT_UPSTREAM_FEATURES`. Il nomme chaque variable dans un avertissement en français, ne
 * construit aucun client de courtier, d'OpenTag, de Twilio, de SES, de voix ni de Web Bot Auth, et
 * rien ne sort de la boucle locale.
 *
 * Le harnais de `egress-copilotkit.integration.test.ts` : le serveur tourne en sous-processus sous
 * `support/egress-recorder.ts`, qui note et refuse toute connexion hors de la boucle locale, et les
 * voies que ce préchargement ne remplace pas passent par `support/proxy-refusant.ts`. Les variables
 * suffiraient à construire chaque client si la porte les laissait passer : le client de Composio
 * s'annoncerait chez son éditeur, Web Bot Auth et l'édition personnelle feraient refuser le
 * démarrage, et chaque route ou capacité lue plus bas répondrait autrement.
 *
 * Ce que le serveur construit se lit de l'extérieur : `/api/capabilities` (voix, édition, clés
 * rouvertes), `/api/setup` (les lignes « More apps » et « Slack and Teams » n'existent que courtier
 * ou OpenTag construits), `/api/delivery` (Slack, Teams, SMS, téléphone), et les routes qui ne sont
 * montées qu'avec leur client : le rappel d'OpenTag, celui de Twilio, l'entrée de SES, l'annuaire de
 * Web Bot Auth et le relais OAuth des modèles.
 *
 * Escouade (#983) : la conversation porte aussi un résultat d'outil à la forme d'un fichier de
 * Composio, `{ "s3url": …, "mimetype": "image/png" }`, sur le stockage de Composio. Sans courtier
 * construit, le serveur ne le télécharge pas : rien ne sort non plus de ce côté.
 */

const RELEVE = mkdtempSync(join(tmpdir(), "escouade-egress-non-retenu-"));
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

/**
 * Escouade (#983) : un appel d'outil et son résultat, qui porte la forme d'un fichier de Composio sur
 * son stockage, comme le navigateur renvoie la conversation.
 */
const RESULTAT_D_OUTIL_AVEC_IMAGE = [
  {
    id: "collegue-image",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "appel_courriel",
        type: "function",
        function: { name: "lire_courriel", arguments: "{}" },
      },
    ],
  },
  {
    id: "resultat-image",
    role: "tool",
    toolCallId: "appel_courriel",
    content: JSON.stringify({
      file: {
        name: "facture.png",
        mimetype: "image/png",
        s3url:
          "https://storage.composio.dev/projects/pr_test/requests/gmail/facture.png?X-Amz-Signature=s",
      },
    }),
  },
];

/** Une connexion (`host`) ou un processus lancé (`command`). */
type Entry = { api: string; host?: string; command?: string };

function entries(log: string): Entry[] {
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Entry);
}

/**
 * Aucune connexion hors de la boucle locale, ni processus lancé, dans les deux relevés ; rend les
 * connexions notées. Seules comptent les tentatives du proxy à partir de `from`.
 */
function expectNoEgress(log: string, from: number): Entry[] {
  const seen: Entry[] = [...entries(log), ...proxy.attempts.slice(from)];
  const connections = seen.filter((entry) => entry.command === undefined);
  const processes = seen.filter((entry) => entry.command !== undefined);
  expect(connections.filter((entry) => !isLoopback(entry.host ?? ""))).toEqual(
    [],
  );
  expect(processes).toEqual([]);
  return connections;
}

/** Les lignes « error: … » d'un refus de démarrer, sans les lignes de source que Bun cite autour. */
function refusalReasons(refused: string): string[] {
  return refused
    .split("\n")
    .filter((line) => line.includes("error: "))
    .map((line) =>
      line.slice(line.indexOf("error: ") + "error: ".length).trim(),
    );
}

/** L'avertissement de démarrage d'un type donné, lu en JSON. */
function warning(
  output: string,
  type: string,
): { variables?: string[]; fonctions?: string[]; message?: string } {
  const line = output
    .split("\n")
    .find((candidate) => candidate.includes(`"type":"${type}"`));
  expect({ type, found: line !== undefined }).toEqual({ type, found: true });
  return JSON.parse(line ?? "{}");
}

describe("fonctions non retenues : le serveur complet, sans OPENBOT_UPSTREAM_FEATURES", () => {
  test("il démarre, nomme chaque variable, ne construit aucun client, et rien ne sort de la boucle locale, image rendue par un outil comprise", async () => {
    const nonRetenues = toutesLesVariablesNonRetenues();
    const log = join(RELEVE, `${randomUUID()}.jsonl`);
    const from = proxy.attempts.length;
    let server: Awaited<ReturnType<typeof startServer>>;
    try {
      server = await startServer({
        databaseUrl: database.url,
        modelPort: model.port as number,
        preload: RECORDER,
        // Le proxy et le relevé en dernier : les variables du test ne les remplacent pas.
        extraEnv: {
          ...nonRetenues,
          ...VARIABLES_DU_BUREAU_ET_DU_MOBILE_POSEES,
          ...proxy.env,
          ESCOUADE_EGRESS_LOG: log,
        },
      });
    } catch (error) {
      // Un serveur qui refuse de démarrer : le test nomme d'abord ce qu'il a tenté.
      expectNoEgress(log, from);
      throw error;
    }

    const base = `http://127.0.0.1:${server.port}`;
    const statut = async (chemin: string, init?: RequestInit) => ({
      chemin,
      statut: (await fetch(`${base}${chemin}`, init)).status,
    });
    let capabilities: Record<string, unknown> = {};
    let setupRows: string[] = [];
    let delivery: Record<string, unknown> = {};
    let models: { source?: string } = {};
    let routes: { chemin: string; statut: number }[] = [];
    let asked = { status: 0, body: "" };
    let read = { status: 0, body: "" };
    let image = { status: 0, body: "" };
    let interrupted: string | null = null;
    try {
      // Les tâches lancées après le démarrage (vérifications, balayages) ont le temps de partir.
      await Bun.sleep(3_000);
      capabilities = await (await fetch(`${base}/api/capabilities`)).json();
      setupRows = (
        (await (await fetch(`${base}/api/setup`)).json()) as {
          checklist: { rows: { id: string }[] };
        }
      ).checklist.rows.map((row) => row.id);
      delivery = (
        (await (await fetch(`${base}/api/delivery`)).json()) as {
          available: Record<string, unknown>;
        }
      ).available;
      models = await (await fetch(`${base}/api/models`)).json();
      const post = {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      };
      routes = [
        await statut("/api/delivery/webhooks/opentag/agent", post),
        await statut("/api/delivery/webhooks/sms", post),
        await statut("/api/events/email/sns", post),
        await statut("/.well-known/http-message-signatures-directory"),
        await statut("/api/model-provider/v1/models"),
      ];
      const threadId = randomUUID();
      asked = await say(server.port, threadId, "Bonjour Escouade");
      read = await messages(server.port, threadId);
      image = await say(
        server.port,
        randomUUID(),
        "Que montre l'image ?",
        RESULTAT_D_OUTIL_AVEC_IMAGE,
      );
    } catch (error) {
      interrupted = `${error}\n--- sortie du serveur ---\n${server.output().slice(-3_000)}`;
    } finally {
      await server.stop();
    }

    // Ce que le serveur a tenté d'abord : une sortie refusée peut faire échouer la suite.
    const connections = expectNoEgress(log, from);
    // Le relevé a bien tourné : il a vu l'appel au faux modèle.
    expect(connections).toContainEqual({ api: "fetch", host: "127.0.0.1" });
    expect(interrupted).toBeNull();

    // Aucun client construit.
    expect(capabilities).toMatchObject({
      voice: false,
      edition: "team",
      upstreamFeatures: [],
    });
    expect(setupRows).not.toContain("apps");
    expect(setupRows).not.toContain("chat");
    expect(delivery).toEqual({
      slack: false,
      teams: false,
      sms: false,
      push: false,
    });
    expect(["claude", "chatgpt"]).not.toContain(models.source);
    for (const route of routes)
      expect(route).toEqual({ chemin: route.chemin, statut: 404 });

    // La conversation passe.
    expect(asked.status).toBe(200);
    expect(asked.body).toContain("Reçu : Bonjour Escouade");
    expect(read.status).toBe(200);
    // Le tour qui suit le résultat d'outil passe aussi, sans image téléchargée (#983).
    expect(image.status).toBe(200);
    expect(image.body).toContain("Reçu : Que montre l'image ?");

    // Chaque variable nommée au démarrage, en français, par son nom seul.
    const output = server.output();
    const fonctions = warning(output, "variables-non-retenues-ignorees");
    expect(fonctions.variables).toEqual(Object.keys(nonRetenues).sort());
    expect(fonctions.fonctions).toEqual([
      "composio",
      "arcade",
      "opentag",
      "twilio",
      "inbound-email",
      "voice",
      "web-bot-auth",
      "personal-edition",
    ]);
    expect(fonctions.message).toStartWith(
      "Variables ignorées : ARCADE_API_KEY",
    );
    expect(fonctions.message).toEndWith(
      "Ces fonctions ne sont pas prises en charge. OPENBOT_UPSTREAM_FEATURES les rouvre, sans prise en charge (voir docs/configuration.md).",
    );
    const bureau = warning(output, "variables-bureau-mobile-ignorees");
    expect(bureau.variables).toEqual(
      Object.keys(VARIABLES_DU_BUREAU_ET_DU_MOBILE_POSEES).sort(),
    );
    expect(bureau.message).toEndWith(
      "Elles servent l'application de bureau ou l'application mobile, qui ne sont pas livrées.",
    );
    // Jamais les valeurs.
    const warnings = output
      .split("\n")
      .filter((line) => line.includes("-ignorees"))
      .join("\n");
    expect(warnings).not.toContain("factice");
    expect(warnings).not.toContain("example.com");
  }, 180_000);

  test("une clé inconnue de OPENBOT_UPSTREAM_FEATURES refuse le démarrage, dit les clés admises et ne tente rien au-dehors", async () => {
    const log = join(RELEVE, `${randomUUID()}.jsonl`);
    const from = proxy.attempts.length;
    let refused = "";
    try {
      const server = await startServer({
        databaseUrl: database.url,
        modelPort: model.port as number,
        preload: RECORDER,
        extraEnv: {
          ...toutesLesVariablesNonRetenues(),
          OPENBOT_UPSTREAM_FEATURES: "composio,slack",
          ...proxy.env,
          ESCOUADE_EGRESS_LOG: log,
        },
      });
      await server.stop();
    } catch (error) {
      refused = String(error);
    }

    // Le préchargement a tourné : il crée le relevé dès son chargement, même sans connexion.
    expect(existsSync(log)).toBe(true);
    expectNoEgress(log, from);
    expect(refused).toContain("Le serveur n'a pas démarré");
    expect(refusalReasons(refused)).toContain(
      "La fonction “slack” de OPENBOT_UPSTREAM_FEATURES n'existe pas. Clés admises : composio, arcade, opentag, twilio, inbound-email, voice, web-bot-auth, personal-edition.",
    );
  }, 180_000);
});
