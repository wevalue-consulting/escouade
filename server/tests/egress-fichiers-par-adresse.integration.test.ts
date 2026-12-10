// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { NOTE_FICHIER_PAR_ADRESSE } from "../src/channels/attachment-parts";
import { isLoopback } from "./support/boucle-locale";
import {
  type RefusingProxy,
  startRefusingProxy,
} from "./support/proxy-refusant";
import {
  BOT,
  type BootDatabase,
  createBootDatabase,
  startServer,
} from "./support/serveur-complet";

/**
 * Escouade (#1008) : un message qui désigne un fichier par une adresse, et non par une pièce jointe
 * du déploiement, ne fait rien sortir du serveur, et l'adresse n'arrive pas au fournisseur du modèle.
 *
 * Le `BuiltInAgent` de CopilotKit convertit une partie `image` à source `url` en image de l'AI SDK
 * portant cette adresse (`convertUserMessageContent`), et `audio`, `video`, `document` et l'ancienne
 * partie `binary` en fichier portant l'adresse. L'AI SDK lit aussi comme une adresse une source
 * `data` dont la valeur en est une (`convertToLanguageModelV3DataContent`). Puis, avant d'appeler le
 * modèle (`downloadAssets`), il confie l'adresse au fournisseur quand celui-ci la prend (une image
 * `http(s)` en Chat Completions), et la fait télécharger par le serveur sinon, par le téléchargeur
 * par défaut du `BuiltInAgent` (`urlDownload`, qui ne refuse que les adresses non publiques).
 *
 * Le serveur complet tourne en sous-processus sous `support/egress-recorder.ts`, comme
 * `egress-non-retenu.integration.test.ts`. Chaque forme part dans sa propre conversation, par la
 * route du runtime, comme un client qui écrit son propre message. Trois adresses : un nom public
 * (que le relevé refuse de résoudre), un serveur local qui compte ce qu'il reçoit, et l'adresse des
 * métadonnées d'un nuage. Le test lit ensuite :
 * - le relevé des sorties : aucune tentative hors de la boucle locale ;
 * - le serveur local : aucune requête ;
 * - ce que le faux modèle a reçu : aucune des adresses, et la note qui les remplace ;
 * - le tour : il répond, sans erreur.
 *
 * Mesuré avant le correctif, sur ce test (Bun 1.4.5, macOS, le 10/12/2026) : six formes sur dix
 * faisaient demander au DNS le nom de l'adresse publique, pour la télécharger (une image d'un type
 * que le fournisseur ne prend pas, `document`, `audio`, `video`, une source `data` qui porte
 * l'adresse d'un PDF, `binary` dont le `data` porte l'adresse d'un PDF). Les quatre autres, des
 * images, partaient au faux modèle avec l'adresse, pour les trois adresses. Le serveur local n'a
 * rien reçu : le téléchargeur par défaut refusait les adresses non publiques. Les parties `image_url`
 * et `file` du format d'OpenAI sont refusées par le schéma d'AG-UI (400).
 */

const RELEVE = mkdtempSync(join(tmpdir(), "escouade-egress-adresses-"));
const RECORDER = fileURLToPath(
  new URL("./support/egress-recorder.ts", import.meta.url),
);

/** Un faux Albert en Chat Completions, qui garde le corps de chaque appel. */
function startRecordingModel() {
  const bodies: string[] = [];
  const chunk = (delta: Record<string, unknown>, finish: string | null) =>
    `data: ${JSON.stringify({
      id: "chatcmpl-test",
      object: "chat.completion.chunk",
      created: 0,
      model: "albert-test",
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (request.method === "GET" && path === "/v1/models")
        return Response.json({
          object: "list",
          data: [{ id: "albert-test", object: "model", owned_by: "test" }],
        });
      if (request.method !== "POST" || path !== "/v1/chat/completions")
        return new Response(null, { status: 404 });
      bodies.push(await request.text());
      return new Response(
        chunk({ role: "assistant", content: "Bien reçu." }, null) +
          chunk({}, "stop") +
          "data: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  return { server, bodies };
}

/** Un serveur local qui compte les requêtes qu'il reçoit, comme une adresse du réseau interne. */
function startCountingTarget() {
  const hits: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      hits.push(new URL(request.url).pathname);
      return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
        headers: { "content-type": "image/png" },
      });
    },
  });
  return { server, hits };
}

let model: ReturnType<typeof startRecordingModel>;
let target: ReturnType<typeof startCountingTarget>;
let database: BootDatabase;
let proxy: RefusingProxy;

beforeAll(async () => {
  model = startRecordingModel();
  target = startCountingTarget();
  proxy = startRefusingProxy();
  database = await createBootDatabase();
}, 120_000);

afterAll(async () => {
  model?.server.stop(true);
  target?.server.stop(true);
  proxy?.stop();
  await database?.drop();
  rmSync(RELEVE, { recursive: true, force: true });
});

type Entry = { api: string; host?: string; command?: string };

function entries(log: string): Entry[] {
  if (!existsSync(log)) return [];
  return readFileSync(log, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as Entry);
}

/** Un message de la personne dont le contenu est écrit par le client, par la route du runtime. */
async function envoyer(port: number, content: unknown[]) {
  const threadId = randomUUID();
  const runId = randomUUID();
  const response = await fetch(
    `http://127.0.0.1:${port}/api/copilotkit/agent/${BOT}/run`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify({
        threadId,
        runId,
        state: {},
        messages: [{ id: `m-${runId}`, role: "user", content }],
        tools: [],
        context: [],
        forwardedProps: {},
      }),
    },
  );
  return { status: response.status, body: await response.text() };
}

/** Les adresses essayées : un nom public, le serveur local qui compte, les métadonnées d'un nuage. */
function adresses(port: number) {
  return {
    publique: "https://images.exemple.test/photo.png",
    locale: `http://127.0.0.1:${port}/interne.png`,
    metadonnees: "http://169.254.169.254/latest/meta-data/",
  };
}

/**
 * Chaque forme sous laquelle CopilotKit ou l'AI SDK lit une adresse dans le message d'une personne,
 * pour une adresse donnée.
 */
function formes(url: string): Record<string, unknown> {
  return {
    "image, source url": {
      type: "image",
      source: { type: "url", value: url },
    },
    "image, source url, type d'image": {
      type: "image",
      source: { type: "url", value: url, mimeType: "image/png" },
    },
    "image, source url, type que le fournisseur ne prend pas": {
      type: "image",
      source: { type: "url", value: url, mimeType: "application/octet-stream" },
    },
    "image, source data portant une adresse": {
      type: "image",
      source: { type: "data", value: url, mimeType: "image/png" },
    },
    "document, source url": {
      type: "document",
      source: { type: "url", value: url, mimeType: "application/pdf" },
    },
    "document, source data portant une adresse": {
      type: "document",
      source: { type: "data", value: url, mimeType: "application/pdf" },
    },
    "audio, source url": {
      type: "audio",
      source: { type: "url", value: url, mimeType: "audio/wav" },
    },
    "video, source url": {
      type: "video",
      source: { type: "url", value: url, mimeType: "video/mp4" },
    },
    "binary, url": { type: "binary", mimeType: "image/png", url },
    "binary, data portant une adresse": {
      type: "binary",
      mimeType: "application/pdf",
      data: url,
    },
  };
}

/** Les formes du format d'OpenAI, qu'AG-UI ne connaît pas. */
function formesEtrangeres(url: string): Record<string, unknown> {
  return {
    image_url: { type: "image_url", image_url: { url } },
    file: { type: "file", file: { file_data: url } },
  };
}

describe("un fichier désigné par une adresse, dans le message d'une personne (#1008)", () => {
  test("rien ne sort du serveur, l'adresse n'arrive pas au modèle, et le tour répond", async () => {
    const log = join(RELEVE, `${randomUUID()}.jsonl`);
    const from = proxy.attempts.length;
    const server = await startServer({
      databaseUrl: database.url,
      modelPort: model.server.port as number,
      preload: RECORDER,
      extraEnv: { ...proxy.env, ESCOUADE_EGRESS_LOG: log },
    });

    const tours: {
      forme: string;
      adresse: string;
      status: number;
      body: string;
    }[] = [];
    const etrangeres: { forme: string; status: number; body: string }[] = [];
    let interrupted: string | null = null;
    const urls = adresses(target.server.port as number);
    try {
      for (const [adresse, url] of Object.entries(urls)) {
        for (const [forme, part] of Object.entries(formes(url))) {
          const reponse = await envoyer(server.port, [
            { type: "text", text: "Que montre ce fichier ?" },
            part,
          ]);
          tours.push({ forme, adresse, ...reponse });
        }
        for (const [forme, part] of Object.entries(formesEtrangeres(url))) {
          const reponse = await envoyer(server.port, [
            { type: "text", text: "Que montre ce fichier ?" },
            part,
          ]);
          etrangeres.push({ forme, ...reponse });
        }
      }
    } catch (error) {
      interrupted = `${error}\n--- sortie du serveur ---\n${server.output().slice(-3_000)}`;
    } finally {
      await server.stop();
    }

    // Ce que le serveur a tenté d'abord : aucune connexion hors de la boucle locale.
    const seen: Entry[] = [...entries(log), ...proxy.attempts.slice(from)];
    expect(
      seen.filter(
        (entry) => entry.command !== undefined || !isLoopback(entry.host ?? ""),
      ),
    ).toEqual([]);
    // Le relevé a bien tourné : il a vu les appels au faux modèle.
    expect(seen).toContainEqual({ api: "fetch", host: "127.0.0.1" });
    expect(interrupted).toBeNull();

    // Le serveur local n'a rien reçu.
    expect(target.hits).toEqual([]);

    // Aucune adresse n'est arrivée au fournisseur du modèle, et chaque tour lui a porté la note.
    const recu = model.bodies.join("\n");
    for (const url of Object.values(urls)) expect(recu).not.toContain(url);
    expect(recu).not.toContain("images.exemple.test");
    expect(recu).not.toContain("169.254.169.254");
    expect(recu).not.toContain(`127.0.0.1:${target.server.port}`);
    expect(
      model.bodies.filter((body) => body.includes(NOTE_FICHIER_PAR_ADRESSE))
        .length,
    ).toBeGreaterThanOrEqual(tours.length);

    // Chaque tour a répondu, sans erreur.
    expect(
      tours
        .filter(
          (tour) =>
            tour.status !== 200 ||
            tour.body.includes("RUN_ERROR") ||
            !tour.body.includes("Bien reçu."),
        )
        .map((tour) => ({
          forme: tour.forme,
          adresse: tour.adresse,
          status: tour.status,
          fin: tour.body.slice(-400),
        })),
    ).toEqual([]);
    // Les formes du format d'OpenAI : le schéma d'AG-UI les refuse à l'entrée de la route.
    expect(
      etrangeres.map((tour) => ({ forme: tour.forme, status: tour.status })),
    ).toEqual(etrangeres.map((tour) => ({ forme: tour.forme, status: 400 })));
  }, 300_000);
});
