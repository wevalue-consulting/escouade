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
 * anglaise avec l'identifiant de la pièce.
 */

/** Le nombre d'images que porte chaque message de la personne, dans une demande reçue par le modèle. */
function imagesParMessage(demande: string | undefined): number[] {
  const { messages } = JSON.parse(demande ?? "{}") as {
    messages: { role: string; content: unknown }[];
  };
  return messages
    .filter((m) => m.role === "user")
    .map(
      (m) =>
        JSON.stringify(m.content).match(/data:image\/png;base64/g)?.length ?? 0,
    );
}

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

type Piece = { metadata: { attachmentId: string; filename: string } };

/** Un sujet neuf, et de quoi y joindre, envoyer et rejouer comme le fait l'application. */
async function nouveauSujet() {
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

  /** Une image, envoyée comme le fait la zone de saisie. */
  const joindre = async (nom: string, mo = 7) => {
    const formulaire = new FormData();
    formulaire.set(
      "file",
      new File([PNG, randomBytes(mo * 1024 * 1024)], nom, {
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

  const retirer = async (piece: Piece) => {
    const reponse = await fetch(
      `${base}/api/attachments/${piece.metadata.attachmentId}`,
      { method: "DELETE" },
    );
    expect(reponse.status).toBe(204);
  };

  const fil: unknown[] = [];
  const envoyer = async (
    texte: string,
    jointes: (string | Piece)[],
    messageId: string = randomUUID(),
  ) => {
    const pieces: Piece[] = [];
    for (const jointe of jointes)
      pieces.push(typeof jointe === "string" ? await joindre(jointe) : jointe);
    fil.push({
      id: messageId,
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
  /** La file des messages écrits pendant un tour, par les routes de l'application. */
  const file = async (
    methode: "GET" | "POST" | "DELETE",
    chemin = "",
    corps?: object,
  ) => {
    const reponse = await fetch(
      `${base}/api/channels/${sujet.id}/queue${chemin}`,
      {
        method: methode,
        headers: { "content-type": "application/json" },
        ...(corps ? { body: JSON.stringify(corps) } : {}),
      },
    );
    expect(reponse.ok).toBe(true);
    const texte = await reponse.text();
    return texte ? JSON.parse(texte) : null;
  };
  return { appeler, envoyer, file, joindre, retirer, sujet };
}

const avis = (evenements: Evenement[]) =>
  evenements.filter((e) => e.type === "CUSTOM");

test("au-delà de 32 Mo, la personne et le modèle savent quelle pièce manque, l'avis revient au rejeu, et un message trop lourd est refusé en français", async () => {
  const { appeler, envoyer } = await nouveauSujet();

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
  expect(trop).toMatchObject([refus]);
  expect(recus).toHaveLength(appels);

  // La page rechargée rejoue le fil : l'avis y est encore. Le message refusé n'y est pas entré.
  let rejoues: Evenement[] = [];
  for (let essai = 0; essai < 50; essai += 1) {
    rejoues = await appeler("connect", {});
    if (avis(rejoues).length > 0) break;
    await Bun.sleep(100);
  }
  expect(avis(rejoues)).toEqual([ecartee]);
  expect(JSON.stringify(rejoues)).not.toContain("lot-1.png");
}, 120_000);

/*
 * Le message refusé reste dans le fil. Constaté par la revue de la PR 1840 : ses 35 Mo, que le collègue
 * IA n'a jamais reçus, prenaient la place de pièces plus anciennes, et la pièce retirée comme le refus
 * le demande était annoncée manquante.
 */
test("après un refus, les pièces du message refusé ne prennent la place de personne et ne sont pas dites écartées", async () => {
  const { envoyer, joindre, retirer } = await nouveauSujet();
  await envoyer("Voici le plan.", [await joindre("plan.png", 1)]);
  const lots: Piece[] = [];
  for (const n of [1, 2, 3, 4, 5]) lots.push(await joindre(`lot-${n}.png`));
  const refus = await envoyer("Compare tout.", lots);
  expect(refus.at(-1)).toMatchObject({ code: "attachment.message_too_heavy" });

  // Laissé tel quel (la page rechargée vide la zone de saisie), d'autres fichiers partent.
  const laisse = await envoyer("Compare ceux-ci.", ["a.png", "b.png"]);
  expect(avis(laisse)).toEqual([]);
  expect(imagesParMessage(recus.at(-1))).toEqual([1, 0, 2]);

  // La consigne suivie : une pièce retirée, les autres renvoyées. Les deux derniers fichiers, eux,
  // sont bien partis : ils sont écartés pour de vrai, et eux seuls sont nommés.
  const [, , , , cinquieme] = lots;
  if (!cinquieme) throw new Error("Le cinquième lot manque.");
  await retirer(cinquieme);
  const suivie = await envoyer("Compare tout.", lots.slice(0, 4));
  expect(avis(suivie)).toMatchObject([
    {
      value: {
        pieces: [
          { nom: "plan.png", nombre: 1 },
          { nom: "a.png", nombre: 1 },
          { nom: "b.png", nombre: 1 },
        ],
        total: 3,
      },
    },
  ]);
  expect(imagesParMessage(recus.at(-1))).toEqual([0, 0, 0, 4]);
}, 120_000);

test("dans un sujet neuf, la consigne du refus suivie ne laisse aucun avis, et le plan d'avant part toujours", async () => {
  const { envoyer, joindre, retirer } = await nouveauSujet();
  await envoyer("Voici le plan.", [await joindre("plan.png", 1)]);
  const lots: Piece[] = [];
  for (const n of [1, 2, 3, 4, 5]) lots.push(await joindre(`lot-${n}.png`));
  await envoyer("Compare tout.", lots);
  const [, , , , cinquieme] = lots;
  if (!cinquieme) throw new Error("Le cinquième lot manque.");
  await retirer(cinquieme);
  expect(avis(await envoyer("Compare tout.", lots.slice(0, 4)))).toEqual([]);
  expect(imagesParMessage(recus.at(-1))).toEqual([1, 0, 4]);
  expect(avis(await envoyer("Et le plan ?", []))).toEqual([]);
  expect(imagesParMessage(recus.at(-1))).toEqual([1, 0, 4, 0]);
}, 120_000);

/*
 * Constaté par la revue de 26f30594 : un refus précédé d'un début de tour faisait entrer le message
 * dans le fil, et la file, qui le croyait parti, effaçait les messages et leurs pièces.
 */
test("deux messages en attente, valables seuls et trop lourds ensemble : refusés, ils attendent la personne avec leurs pièces", async () => {
  const { envoyer, file, joindre, sujet } = await nouveauSujet();
  await envoyer("Bonjour.", []);
  const lots: Piece[] = [];
  for (const n of [1, 2, 3, 4, 5]) lots.push(await joindre(`lot-${n}.png`));
  const attendre = (text: string, pieces: Piece[]) =>
    file("POST", "", {
      threadId: sujet.threadId,
      text,
      attachmentIds: pieces.map((piece) => piece.metadata.attachmentId),
    });
  await attendre("Message A", lots.slice(0, 3));
  await attendre("Message B", lots.slice(3));

  // L'onglet prend les deux en un seul message, refusé, puis rend la prise.
  const { claimed } = await file("POST", "/claim", {});
  expect(claimed.messages).toHaveLength(2);
  const refus = await envoyer("Message A\nMessage B", lots, claimed.messageId);
  expect(refus.at(-1)).toMatchObject({ code: "attachment.message_too_heavy" });
  await file("POST", "/release", { messageId: claimed.messageId });

  const { messages } = await file("GET");
  expect(
    messages.map((m: { text: string; attachments: { name: string }[] }) => [
      m.text,
      m.attachments.map(({ name }) => name),
    ]),
  ).toEqual([
    ["Message A", ["lot-1.png", "lot-2.png", "lot-3.png"]],
    ["Message B", ["lot-4.png", "lot-5.png"]],
  ]);

  // La personne retire le second : le premier part.
  await file("DELETE", `/${messages[1].id}`);
  const seconde = (await file("POST", "/claim", {})).claimed;
  expect(seconde.messages).toHaveLength(1);
  const parti = await envoyer("Message A", lots.slice(0, 3), seconde.messageId);
  expect(parti.at(-1)?.type).toBe("RUN_FINISHED");
  expect(avis(parti)).toEqual([]);
}, 120_000);
