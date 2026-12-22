// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  BOT,
  type BootDatabase,
  createBootDatabase,
  type RunningServer,
  startServer,
} from "./support/serveur-complet";

/**
 * Escouade (#1838) : un sujet qui dépasse 32 Mo de pièces jointes, par la vraie route : envoi des
 * fichiers, tour, rejeu du fil. Le serveur complet tourne en sous-processus, avec un faux modèle qui
 * garde ce qu'il reçoit.
 *
 * Mesuré avant le correctif, sur le même parcours : le flux du deuxième message ne portait que la
 * réponse, rien ne disait que « plan-1.png » manquait ; le message de 35 Mo rendait une phrase
 * anglaise avec l'identifiant de la pièce, et le rejeu du fil n'en gardait rien.
 */

type Evenement = {
  type: string;
  code?: string;
  message?: string;
  messageId?: string;
  metadata?: unknown;
  name?: string;
  value?: unknown;
};

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const LIMITE = 32 * 1024 * 1024;

const recus: string[] = [];
let model: ReturnType<typeof Bun.serve>;
let database: BootDatabase;
let server: RunningServer;

beforeAll(async () => {
  const morceau = (delta: Record<string, unknown>, fin: string | null) =>
    `data: ${JSON.stringify({
      id: "chatcmpl-test",
      object: "chat.completion.chunk",
      created: 0,
      model: "albert-test",
      choices: [{ index: 0, delta, finish_reason: fin }],
    })}\n\n`;
  model = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const chemin = new URL(request.url).pathname;
      if (request.method === "GET" && chemin === "/v1/models")
        return Response.json({
          object: "list",
          data: [{ id: "albert-test", object: "model", owned_by: "test" }],
        });
      if (chemin !== "/v1/chat/completions")
        return new Response(null, { status: 404 });
      recus.push(await request.text());
      return new Response(
        `${morceau({ role: "assistant", content: "Bien reçu." }, null)}${morceau({}, "stop")}data: [DONE]\n\n`,
        { headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  database = await createBootDatabase();
  server = await startServer({
    databaseUrl: database.url,
    modelPort: model.port as number,
  });
}, 120_000);

afterAll(async () => {
  await server?.stop();
  model?.stop(true);
  await database?.drop();
});

test("au-delà de 32 Mo, la personne et le modèle savent quelle pièce manque, et le refus d'un message trop lourd reste dit au rejeu", async () => {
  const base = `http://127.0.0.1:${server.port}`;
  const cree = await fetch(`${base}/api/channels`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agentIds: [BOT] }),
  });
  const corps = (await cree.json()) as {
    channel?: { id: string; threadId: string };
  } & { id: string; threadId: string };
  const sujet = corps.channel ?? corps;

  /** Une image de 7 Mo, envoyée comme le fait la zone de saisie. */
  const joindre = async (nom: string) => {
    const formulaire = new FormData();
    formulaire.set(
      "file",
      new File([PNG, randomBytes(7 * 1024 * 1024)], nom, {
        type: "image/png",
      }),
    );
    formulaire.set("uploadGroup", randomUUID());
    const reponse = await fetch(
      `${base}/api/channels/${sujet.id}/attachments`,
      { method: "POST", body: formulaire },
    );
    expect(reponse.ok).toBe(true);
    const { id } = (await reponse.json()) as { id: string };
    return {
      type: "image",
      source: { type: "url", value: `/api/attachments/${id}` },
      metadata: { attachmentId: id, filename: nom },
    };
  };
  const appeler = async (action: "run" | "connect", corps: object) => {
    const reponse = await fetch(
      `${base}/api/copilotkit/agent/${BOT}/${action}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
        },
        body: JSON.stringify({
          threadId: sujet.threadId,
          runId: randomUUID(),
          state: {},
          messages: [],
          tools: [],
          context: [],
          forwardedProps: {},
          ...corps,
        }),
      },
    );
    expect(reponse.status).toBe(200);
    return (await reponse.text())
      .split("\n")
      .filter((ligne) => ligne.startsWith("data:"))
      .map((ligne) => JSON.parse(ligne.slice(5)) as Evenement);
  };

  const fil: unknown[] = [];
  const envoyer = async (texte: string, noms: string[]) => {
    const pieces = [];
    for (const nom of noms) pieces.push(await joindre(nom));
    fil.push({
      id: randomUUID(),
      role: "user",
      content: [{ type: "text", text: texte }, ...pieces],
    });
    const evenements = await appeler("run", { messages: fil });
    const reponse = evenements.find((e) => e.type === "TEXT_MESSAGE_START");
    if (reponse)
      fil.push({
        id: reponse.messageId,
        role: "assistant",
        content: "Bien reçu.",
      });
    return evenements;
  };
  const avis = (evenements: Evenement[]) =>
    evenements.filter((e) => e.type === "CUSTOM");

  // Sous la limite : rien à dire.
  expect(avis(await envoyer("Voici le plan.", ["plan-1.png"]))).toEqual([]);

  // 35 Mo dans le sujet, 28 sur ce message : le premier plan ne part plus.
  const ecartee = {
    type: "CUSTOM",
    name: "escouade.pieces_ecartees",
    value: {
      pieces: [{ nom: "plan-1.png", nombre: 1 }],
      total: 1,
      limitBytes: LIMITE,
    },
  };
  const deuxieme = await envoyer("Compare avec le premier plan.", [
    "plan-2.png",
    "plan-3.png",
    "plan-4.png",
    "plan-5.png",
  ]);
  expect(avis(deuxieme)).toEqual([ecartee]);
  expect(deuxieme.map((e) => e.type).slice(0, 2)).toEqual([
    "RUN_STARTED",
    "CUSTOM",
  ]);
  const lu = JSON.parse(recus.at(-1) ?? "{}") as {
    messages: { role: string; content: unknown }[];
  };
  const [premier, second] = lu.messages
    .filter((m) => m.role === "user")
    .map((m) => JSON.stringify(m.content));
  expect(premier).toContain(
    'La pièce jointe \\"plan-1.png\\" de ce message n\'est pas envoyée avec cette demande',
  );
  expect(premier).not.toContain("base64");
  expect(second?.match(/data:image\/png;base64/g)).toHaveLength(4);

  // 35 Mo sur un seul message : refusé, sans appeler le modèle.
  const appels = recus.length;
  const refus = {
    type: "RUN_ERROR",
    code: "attachment.message_too_heavy",
    metadata: { params: { name: "lot-5.png", limitBytes: LIMITE } },
    message:
      "Les pièces jointes de ce message dépassent 32 Mo, le maximum pour une demande : « lot-5.png » ne tient plus. Le collègue IA n'a rien reçu. Renvoyez votre message avec moins de pièces ou des fichiers plus légers, ou répartissez-les sur plusieurs messages.",
  };
  const trop = await envoyer("Compare tout.", [
    "lot-1.png",
    "lot-2.png",
    "lot-3.png",
    "lot-4.png",
    "lot-5.png",
  ]);
  expect(trop).toMatchObject([{ type: "RUN_STARTED" }, refus]);
  expect(recus).toHaveLength(appels);

  // La page rechargée rejoue le fil : l'avis et le refus y sont encore.
  let rejoues: Evenement[] = [];
  for (let essai = 0; essai < 50; essai += 1) {
    rejoues = await appeler("connect", {});
    if (rejoues.some((e) => e.type === "RUN_ERROR")) break;
    await Bun.sleep(100);
  }
  expect(avis(rejoues)).toEqual([ecartee]);
  expect(rejoues.at(-1)).toMatchObject(refus);
}, 120_000);
