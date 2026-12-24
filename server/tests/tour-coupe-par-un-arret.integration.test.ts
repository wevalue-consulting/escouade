// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#2012) : le serveur s'arrête pendant une réponse. La demande de la personne reste dans la
 * conversation, et le collègue IA dit qu'il a été interrompu.
 *
 * Réels : le serveur complet, relancé sur la même base, ses routes et sa file de messages. Joué : le
 * modèle, qui ne finit pas tant que l'essai ne le laisse pas finir.
 */
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { SQL } from "bun";
import { loadActorAttachment } from "../src/channels/attachments";
import { createDatabase } from "../src/db/client";
import {
  direLesToursCoupes,
  TOUR_COUPE_LINE,
} from "../src/runtime/tour-commence";
import {
  BOT,
  type BootDatabase,
  createBootDatabase,
  messages,
  type RunningServer,
  say,
  startServer,
} from "./support/serveur-complet";

type Message = { id: string; role: string; content: string };

let base: BootDatabase;
let sql: SQL;
let serveur: RunningServer;
/** Les demandes que le modèle a reçues, et la dernière retenue. */
const recues: string[] = [];
let retenir = false;

const modele = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  idleTimeout: 120,
  async fetch(request) {
    if (new URL(request.url).pathname === "/v1/models")
      return Response.json({
        object: "list",
        data: [{ id: "albert-test", object: "model", owned_by: "test" }],
      });
    const corps = JSON.stringify(await request.json());
    recues.push(corps);
    const morceau = (delta: object, fin: string | null = null) =>
      new TextEncoder().encode(
        `data: ${JSON.stringify({
          id: "c",
          object: "chat.completion.chunk",
          created: 0,
          model: "albert-test",
          choices: [{ index: 0, delta, finish_reason: fin }],
        })}\n\n`,
      );
    const bloque = retenir;
    return new Response(
      new ReadableStream({
        start(flux) {
          flux.enqueue(morceau({ role: "assistant", content: "Je regarde." }));
          if (bloque) return;
          flux.enqueue(morceau({}, "stop"));
          flux.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
          flux.close();
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  },
});

const CLE = randomBytes(32).toString("base64");
const demarrer = async () => {
  serveur = await startServer({
    databaseUrl: base.url,
    modelPort: modele.port as number,
    extraEnv: { KEY_ENCRYPTION_KEY: CLE },
  });
};
const lire = async (fil: string) =>
  (
    JSON.parse((await messages(serveur.port, fil)).body) as {
      messages: Message[];
    }
  ).messages;
const jusqua = async (vrai: () => boolean | Promise<boolean>, quoi: string) => {
  const fin = Date.now() + 25_000;
  while (!(await vrai())) {
    if (Date.now() > fin) throw new Error(`Jamais arrivé : ${quoi}`);
    await Bun.sleep(50);
  }
};
const api = async (chemin: string, corps?: unknown) => {
  const reponse = await fetch(`http://127.0.0.1:${serveur.port}${chemin}`, {
    method: corps === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json" },
    ...(corps === undefined ? {} : { body: JSON.stringify(corps) }),
  });
  if (!reponse.ok) throw new Error(`${chemin} : ${await reponse.text()}`);
  return (await reponse.json()) as Record<string, unknown>;
};
/** Envoie comme l'onglet, sans attendre la fin ; rend la main quand le modèle a commencé. */
const envoyer = async (fil: string, ...envoyes: object[]) => {
  const avant = recues.length;
  void fetch(
    `http://127.0.0.1:${serveur.port}/api/copilotkit/agent/${BOT}/run`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "text/event-stream",
      },
      body: JSON.stringify({
        threadId: fil,
        runId: randomUUID(),
        state: {},
        messages: envoyes,
        tools: [],
        context: [],
        forwardedProps: {},
      }),
    },
  )
    .then((reponse) => reponse.text())
    .catch(() => undefined);
  await jusqua(() => recues.length > avant, "l'appel au modèle");
  await jusqua(async () => {
    const lignes =
      await sql`select 1 from local_thread_runs where thread_id = ${fil}`;
    return lignes.length > 0;
  }, "la trace du tour");
};
const marques = async (fil: string) =>
  (
    await sql`select 1 from local_thread_runs where thread_id = ${fil} and run_id like 'tour-commence:%'`
  ).length;
const demande = (content: string): Message => ({
  id: `m-${randomUUID()}`,
  role: "user",
  content,
});

beforeAll(async () => {
  base = await createBootDatabase();
  sql = new SQL(base.url);
  await demarrer();
}, 90_000);
beforeEach(() => {
  retenir = false;
});
afterAll(async () => {
  await serveur?.stop();
  await sql?.close();
  await base?.drop();
  modele.stop(true);
}, 30_000);

test.each(["propre", "brutal"] as const)(
  "arrêt %s pendant une réponse : la demande reste, l'interruption est dite une fois, rien n'est relancé",
  async (arret) => {
    const fil = randomUUID();
    const premiere = demande("Range le dossier du mois.");
    retenir = true;
    await envoyer(fil, premiere);
    await (arret === "propre" ? serveur.stop() : serveur.tuer());
    const appels = recues.length;

    await demarrer();
    const attendus = [
      { id: premiere.id, role: "user", content: premiere.content },
      {
        id: expect.stringContaining("tour-coupe:"),
        role: "assistant",
        content: TOUR_COUPE_LINE,
      },
    ];
    expect(await lire(fil)).toMatchObject(attendus);
    expect(await lire(fil)).toHaveLength(2);
    // Relancé encore une fois, le serveur ne le redit pas.
    await serveur.stop();
    await demarrer();
    expect(await lire(fil)).toHaveLength(2);
    expect(recues.length).toBe(appels);

    // La personne renvoie sa demande : le tour part, et l'ancienne n'est pas doublée.
    retenir = false;
    const seconde = await say(serveur.port, fil, "Range-le de nouveau.", [
      ...(await lire(fil)),
    ]);
    expect(seconde.body).toContain("RUN_FINISHED");
    await jusqua(async () => (await lire(fil)).length === 4, "la réponse");
    expect((await lire(fil)).map(({ role }) => role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
  },
  90_000,
);

test("« Réessayer » après la coupure : une seule demande, et la réponse remplace l'avis", async () => {
  const fil = randomUUID();
  const seule = demande("Résume la note.");
  retenir = true;
  await envoyer(fil, seule);
  await serveur.tuer();
  await demarrer();
  expect(await lire(fil)).toHaveLength(2);
  retenir = false;
  await envoyer(fil, seule);
  await jusqua(
    async () => (await lire(fil)).at(-1)?.content === "Je regarde.",
    "la réponse",
  );
  expect((await lire(fil)).map(({ id }) => id)).toEqual([
    seule.id,
    expect.any(String),
  ]);
  // La base dit la même chose que la mémoire.
  await serveur.stop();
  await demarrer();
  expect((await lire(fil)).map(({ content }) => content)).toEqual([
    seule.content,
    "Je regarde.",
  ]);
}, 90_000);

test("un message de la file, porté par l'onglet : gardé une fois, et la file ne le renvoie pas", async () => {
  const { channel } = (await api("/api/channels", { agentIds: [BOT] })) as {
    channel: { id: string; threadId: string };
  };
  await api(`/api/channels/${channel.id}/queue`, {
    threadId: channel.threadId,
    text: "Suite du dossier.",
  });
  const { claimed } = (await api(
    `/api/channels/${channel.id}/queue/claim`,
    {},
  )) as { claimed: { messageId: string } };
  retenir = true;
  await envoyer(channel.threadId, {
    id: claimed.messageId,
    role: "user",
    content: "Suite du dossier.",
  });
  await serveur.tuer();
  const appels = recues.length;
  await demarrer();
  await jusqua(async () => {
    const lignes =
      await sql`select 1 from queued_messages where thread_id = ${channel.threadId}`;
    return lignes.length === 0;
  }, "la file vidée");
  expect((await lire(channel.threadId)).map(({ id }) => id)).toEqual([
    claimed.messageId,
    expect.stringContaining("tour-coupe:"),
  ]);
  expect(recues.length).toBe(appels);
}, 90_000);

test("Stop dès le début : une seule demande, et aucune interruption annoncée au redémarrage", async () => {
  const fil = randomUUID();
  const arretee = demande("Écris une longue note.");
  retenir = true;
  await envoyer(fil, arretee);
  await api(`/api/copilotkit/agent/${BOT}/stop/${fil}`, {});
  await jusqua(async () => (await marques(fil)) === 0, "la fin du tour");
  await serveur.tuer();
  await demarrer();
  const gardes = await lire(fil);
  expect(gardes.filter(({ role }) => role === "user")).toMatchObject([
    { id: arretee.id },
  ]);
  expect(gardes.map(({ content }) => content)).not.toContain(TOUR_COUPE_LINE);
}, 90_000);

test("un second serveur refusé ne dit pas coupé un tour qui tourne, et deux pages rouvertes lisent un seul avis", async () => {
  const fil = randomUUID();
  retenir = true;
  await envoyer(fil, demande("Prépare la réunion."));
  await expect(
    startServer({
      databaseUrl: base.url,
      modelPort: modele.port as number,
      extraEnv: { KEY_ENCRYPTION_KEY: CLE },
    }),
  ).rejects.toThrow("tourne déjà sur cette base");
  const enBase = async () =>
    JSON.stringify(
      await sql`select messages from local_threads where id = ${fil}`,
    );
  expect(await enBase()).not.toContain("tour-coupe:");

  await serveur.tuer();
  // Deux relectures au même moment, comme deux démarrages qui se croiseraient.
  const enPanne: unknown[] = [];
  const a = createDatabase(base.url, { max: 2 });
  await Promise.all([
    direLesToursCoupes(a, (error) => enPanne.push(error)),
    direLesToursCoupes(a, (error) => enPanne.push(error)),
  ]);
  await a.$client.end();
  expect(enPanne).toEqual([]);
  await demarrer();
  const [une, autre] = await Promise.all([lire(fil), lire(fil)]);
  expect(une).toHaveLength(2);
  expect(autre).toEqual(une);
}, 90_000);

test("une demande qui porte un caractère que Postgres refuse est gardée aussi", async () => {
  const fil = randomUUID();
  retenir = true;
  await envoyer(fil, demande("Copié\u0000 d'un PDF \ud83d."));
  await serveur.tuer();
  await demarrer();
  expect((await lire(fil)).map(({ content }) => content)).toEqual([
    "Copié\ufffd d'un PDF \ufffd.",
    TOUR_COUPE_LINE,
  ]);
}, 90_000);

test("l'onglet resté ouvert garde le début de la réponse : il s'enregistre avant la demande suivante", async () => {
  const fil = randomUUID();
  const premiere = demande("Range le dossier.");
  retenir = true;
  await envoyer(fil, premiere);
  await serveur.tuer();
  await demarrer();
  retenir = false;
  // Ce que l'onglet a à l'écran, sans l'avis : le début de la réponse et une étape finie.
  const appel = {
    id: `call_${randomUUID().slice(0, 8)}`,
    type: "function",
    function: { name: "list_follow_ups", arguments: "{}" },
  };
  const etapes = [
    { id: randomUUID(), role: "assistant", content: "", toolCalls: [appel] },
    { id: randomUUID(), role: "tool", toolCallId: appel.id, content: "[]" },
  ];
  await say(serveur.port, fil, "Et la note ?", [premiere, ...etapes]);
  await jusqua(async () => (await lire(fil)).length === 6, "la réponse");
  const ordre = [
    premiere.id,
    ...etapes.map(({ id }) => id),
    expect.stringContaining("tour-coupe:"),
    expect.stringContaining("m-"),
    expect.any(String),
  ];
  expect((await lire(fil)).map(({ id }) => id)).toEqual(ordre);
  await serveur.stop();
  await demarrer();
  expect((await lire(fil)).map(({ id }) => id)).toEqual(ordre);
}, 90_000);

test("l'onglet a une autre réponse d'outil que la base : rien ne se glisse entre l'appel et sa réponse", async () => {
  const fil = randomUUID();
  const premiere = demande("Demande à Accueil.");
  const appel = {
    id: `call_${randomUUID().slice(0, 8)}`,
    type: "function",
    function: { name: "message_bot", arguments: "{}" },
  };
  const appelante = {
    id: randomUUID(),
    role: "assistant",
    content: "",
    toolCalls: [appel],
  };
  const reponse = (content: string) => ({
    id: randomUUID(),
    role: "tool",
    toolCallId: appel.id,
    content,
  });
  const attente = reponse("Forwarded to client");
  retenir = true;
  await envoyer(fil, premiere, appelante, attente);
  await serveur.tuer();
  await demarrer();
  const debut = {
    id: randomUUID(),
    role: "assistant",
    content: "Accueil a répondu.",
  };
  const seconde = demande("Et ensuite ?");
  await envoyer(
    fil,
    premiere,
    appelante,
    reponse("Voici la réponse d'Accueil."),
    debut,
    seconde,
  );
  await jusqua(async () => (await marques(fil)) === 2, "la seconde marque");
  await serveur.tuer();
  await demarrer();
  expect((await lire(fil)).map(({ id }) => id)).toEqual([
    premiere.id,
    appelante.id,
    attente.id,
    debut.id,
    expect.stringContaining("tour-coupe:"),
    seconde.id,
    expect.stringContaining("tour-coupe:"),
  ]);
}, 90_000);

test("coupée deux fois sur la même demande : un seul avis", async () => {
  const fil = randomUUID();
  const seule = demande("Relis la note.");
  retenir = true;
  for (let i = 0; i < 2; i += 1) {
    await envoyer(fil, seule);
    await jusqua(async () => (await marques(fil)) === i + 1, "la marque");
    await serveur.tuer();
    await demarrer();
    expect((await lire(fil)).map(({ content }) => content)).toEqual([
      seule.content,
      TOUR_COUPE_LINE,
    ]);
  }
}, 90_000);

test("la transcription du premier message se reconnaît pendant son tour, et plus après une réponse", async () => {
  const { channel } = (await api("/api/channels", { agentIds: [BOT] })) as {
    channel: { id: string; threadId: string };
  };
  const [{ user_id: personne }] =
    await sql`select user_id from channel_threads where thread_id = ${channel.threadId}`;
  const [{ id: piece }] =
    await sql`insert into attachments (channel_id, uploaded_by, name, mime_type, size_bytes, bytes) values (${channel.id}, ${personne}, 'reunion.srt', 'application/x-subrip', 3, ${Buffer.from("abc")}) returning id`;
  const lecture = createDatabase(base.url, { max: 1 });
  const premiere = () =>
    loadActorAttachment(lecture, personne).firstTranscript(
      channel.threadId,
      BOT,
      piece,
    );
  try {
    retenir = true;
    await envoyer(channel.threadId, demande("Fais le compte rendu."));
    expect(await premiere()).toMatchObject({ longue: false });
    // Coupée, elle n'a rien rendu : « Réessayer » la reconnaît encore.
    await serveur.tuer();
    await demarrer();
    expect(await premiere()).toMatchObject({ longue: false });
    retenir = false;
    await say(serveur.port, channel.threadId, "Encore.");
    await jusqua(
      async () => (await marques(channel.threadId)) === 0,
      "la fin du tour",
    );
    expect(await premiere()).toBeNull();
  } finally {
    await lecture.$client.end();
  }
}, 90_000);

test("un tour fini ne laisse ni marque ni avis", async () => {
  const fil = randomUUID();
  await envoyer(fil, demande("Bonjour."));
  await jusqua(async () => (await lire(fil)).length === 2, "la réponse");
  await serveur.stop();
  await demarrer();
  expect((await lire(fil)).map(({ content }) => content)).toEqual([
    "Bonjour.",
    "Je regarde.",
  ]);
  expect(await marques(fil)).toBe(0);
}, 90_000);
