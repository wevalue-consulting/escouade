// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { mintRunAssertion } from "../src/agents/callback-token";
import { REFUSAL_MARKER } from "../src/plugins/tools";
import {
  BOT,
  type BootDatabase,
  createBootDatabase,
  say,
  startServer,
} from "./support/serveur-complet";

/**
 * Fonctions d'OpenBot non retenues (#181) : le serveur complet (`src/index.ts`) démarre avec
 * `CLAUDE_CODE_OAUTH_TOKEN` ou `CHATGPT_AUTH_FILE` posée, n'annonce aucun abonnement, ne monte pas
 * `/api/host-access`, et n'envoie aucun outil `host_*` au modèle d'un collègue IA.
 *
 * Le modèle est un faux endpoint compatible OpenAI, comme Albert, qui retient les outils qu'on lui
 * offre à chaque tour.
 */

/** Les noms des outils offerts au modèle, par tour. */
const offerts: string[][] = [];

function fauxModele(): ReturnType<typeof Bun.serve> {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (request.method === "GET" && path === "/v1/models") {
        return Response.json({
          object: "list",
          data: [{ id: "albert-test", object: "model", owned_by: "test" }],
        });
      }
      if (request.method !== "POST" || path !== "/v1/chat/completions")
        return new Response(null, { status: 404 });
      const body = (await request.json()) as {
        tools?: { function?: { name?: string } }[];
      };
      offerts.push(
        (body.tools ?? []).map((tool) => tool.function?.name ?? "(sans nom)"),
      );
      const chunk = (
        delta: Record<string, unknown>,
        finish: string | null = null,
      ) =>
        `data: ${JSON.stringify({
          id: "chatcmpl-test",
          object: "chat.completion.chunk",
          created: 0,
          model: "albert-test",
          choices: [{ index: 0, delta, finish_reason: finish }],
        })}\n\n`;
      return new Response(
        chunk({ role: "assistant", content: "Reçu." }) +
          chunk({}, "stop") +
          "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
}

let modele: ReturnType<typeof Bun.serve>;
let database: BootDatabase;

beforeAll(async () => {
  modele = fauxModele();
  database = await createBootDatabase();
}, 120_000);

afterAll(async () => {
  modele?.stop(true);
  await database?.drop();
});

describe("le serveur complet, avec une variable d'abonnement posée", () => {
  test.each([
    ["CLAUDE_CODE_OAUTH_TOKEN", { CLAUDE_CODE_OAUTH_TOKEN: "jeton-de-test" }],
    ["CHATGPT_AUTH_FILE", { CHATGPT_AUTH_FILE: "/run/openbot/auth.json" }],
  ] as const)(
    "%s : il démarre, sans abonnement, sans `host-access`, sans outil `host_*`",
    async (variable, extraEnv) => {
      offerts.length = 0;
      // `startServer` lève si le serveur ne démarre pas, avec ce qu'il a écrit.
      const serveur = await startServer({
        databaseUrl: database.url,
        modelPort: modele.port as number,
        extraEnv,
      });
      const base = `http://127.0.0.1:${serveur.port}`;
      try {
        const modeles = (await (await fetch(`${base}/api/models`)).json()) as {
          source?: string;
        };
        expect(modeles.source).toBeDefined();
        expect(["claude", "chatgpt"]).not.toContain(modeles.source);

        for (const chemin of [
          "/api/host-access",
          "/api/host-access/grants",
          "/api/host-access/desktop/next",
        ]) {
          expect({
            chemin,
            statut: (await fetch(`${base}${chemin}`)).status,
          }).toEqual({ chemin, statut: 404 });
        }

        const dit = await say(serveur.port, randomUUID(), "Bonjour");
        expect(dit.status).toBe(200);
        expect(dit.body).toContain("Reçu.");
        expect(offerts.length).toBeGreaterThan(0);
        for (const outils of offerts) {
          expect(outils.length).toBeGreaterThan(0);
          expect(outils.filter((nom) => nom.startsWith("host_"))).toEqual([]);
        }
      } finally {
        await serveur.stop();
      }
      const sortie = serveur.output();
      // Escouade (#206) : la porte de `sovereign-defaults.ts` les retire et les nomme.
      const avertissement = sortie
        .split("\n")
        .find((ligne) =>
          ligne.includes('"type":"variables-bureau-mobile-ignorees"'),
        );
      expect(avertissement).toBeDefined();
      expect(JSON.parse(avertissement ?? "{}").variables).toEqual([variable]);
    },
    180_000,
  );
});

describe("le serveur complet, devant un rappel signé qui nomme un outil `host_*`", () => {
  test("le refuse : aucun courtier ne le sert", async () => {
    const cle = randomBytes(32).toString("base64");
    const serveur = await startServer({
      databaseUrl: database.url,
      modelPort: modele.port as number,
      extraEnv: {
        KEY_ENCRYPTION_KEY: cle,
        AGENT_TOOL_TOKEN: "jeton-des-rappels-de-test",
      },
    });
    try {
      for (const name of ["host_list_folders", "host_read_file"]) {
        const reponse = await fetch(
          `http://127.0.0.1:${serveur.port}/api/agent-tools/call`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-openbot-agent-token": "jeton-des-rappels-de-test",
            },
            body: JSON.stringify({
              name,
              args: { grantId: "grant-1", path: "notes.txt" },
              run: mintRunAssertion(
                { botId: BOT, actorId: "dev-local-user", runId: randomUUID() },
                cle,
              ),
            }),
          },
        );
        expect({ name, statut: reponse.status }).toEqual({ name, statut: 200 });
        const corps = (await reponse.json()) as Record<string, unknown>;
        expect({ name, ...corps } as Record<string, unknown>).toEqual({
          name,
          text: `${REFUSAL_MARKER} That host tool is not available in this deployment.`,
          isError: true,
        });
      }
    } finally {
      await serveur.stop();
    }
  }, 180_000);
});
