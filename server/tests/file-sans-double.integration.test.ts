// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#2050) : le serveur s'arrête pendant le tour d'un message de la file. Ce que le collègue IA
 * a déjà fait n'est pas refait, et la conversation dit l'interruption.
 *
 * Réels : le serveur complet, relancé sur la même base, son balayage de la file et l'outil qui crée un
 * objectif. Joué : le modèle. Les délais de la file (30 secondes, 2 minutes, 10 minutes) sont vieillis
 * en base au lieu d'être attendus.
 */
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { SQL } from "bun";
import { TOUR_COUPE_LINE } from "../src/runtime/tour-commence";
import {
  BOT,
  type BootDatabase,
  createBootDatabase,
  messages,
  type RunningServer,
  startServer,
} from "./support/serveur-complet";

type Message = { id: string; role: string; content?: string };
type Corps = {
  messages: { role: string; content: unknown }[];
  tools?: { function: { name: string } }[];
};

const OBJECTIF = "mcp__routines__create_goal";
let base: BootDatabase;
let sql: SQL;
let serveur: RunningServer;
/** Les étapes que le modèle a faites, sans l'appel qui donne son titre au sujet. */
const etapes: Corps[] = [];
/** Ce qui se passe avant que le modèle réponde à la première étape, et s'il finit la seconde. */
let avantLaPremiere: () => Promise<unknown> = async () => undefined;
let finir = false;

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
    const corps = (await request.json()) as Corps;
    const repondre = (delta: object, fin: string) =>
      new Response(
        [
          { index: 0, delta: { role: "assistant", ...delta } },
          { index: 0, delta: {}, finish_reason: fin },
        ]
          .map((choix) =>
            JSON.stringify({
              id: "c",
              object: "chat.completion.chunk",
              created: 0,
              model: "albert-test",
              choices: [choix],
            }),
          )
          .concat("[DONE]")
          .map((donnee) => `data: ${donnee}\n\n`)
          .join(""),
        { headers: { "content-type": "text/event-stream" } },
      );
    if (!corps.tools?.some((outil) => outil.function.name === OBJECTIF))
      return repondre({ content: "Titre" }, "stop");
    etapes.push(corps);
    if (!corps.messages.some(({ role }) => role === "tool")) {
      await avantLaPremiere();
      return repondre(
        {
          tool_calls: [
            {
              index: 0,
              id: `call_${randomUUID().slice(0, 8)}`,
              type: "function",
              function: {
                name: OBJECTIF,
                arguments: JSON.stringify({
                  title: "Suivi du dossier",
                  instruction: "Suivre le dossier.",
                  successCriteria: "Le dossier est clos.",
                }),
              },
            },
          ],
        },
        "tool_calls",
      );
    }
    if (!finir) await Bun.sleep(100_000);
    return repondre({ content: "C'est créé." }, "stop");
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
const api = async (chemin: string, corps: unknown) => {
  const reponse = await fetch(`http://127.0.0.1:${serveur.port}${chemin}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(corps),
  });
  if (!reponse.ok) throw new Error(`${chemin} : ${await reponse.text()}`);
  return (await reponse.json()) as Record<string, unknown>;
};
const jusqua = async (vrai: () => boolean | Promise<boolean>, quoi: string) => {
  const fin = Date.now() + 40_000;
  while (!(await vrai())) {
    if (Date.now() > fin) throw new Error(`Jamais arrivé : ${quoi}`);
    await Bun.sleep(100);
  }
};
const sujet = async () => {
  const { channel } = (await api("/api/channels", { agentIds: [BOT] })) as {
    channel: { id: string; threadId: string };
  };
  return channel;
};
const mettreEnFile = (
  { id, threadId }: { id: string; threadId: string },
  text = "Crée le suivi du dossier.",
) => api(`/api/channels/${id}/queue`, { threadId, text });
/** Le temps que la file attend, passé d'un coup : son message, sa prise et le tour annoncé en cours. */
const vieillir = async (fil: string) => {
  await sql`update queued_messages set created_at = now() - interval '1 hour', claimed_at = claimed_at - interval '1 hour' where thread_id = ${fil}`;
  await sql`update channel_threads set working_until = now() - interval '1 hour', turn_ended_at = now() - interval '1 hour', working_turns = '{}' where thread_id = ${fil}`;
};
const objectifs = async () =>
  (await sql`select id from responsibilities`).length;
const enFile = (fil: string) =>
  sql`select state from queued_messages where thread_id = ${fil}`;
const lire = async (fil: string) =>
  (
    JSON.parse((await messages(serveur.port, fil)).body) as {
      messages: Message[];
    }
  ).messages.map(({ role, content }) => [role, content]);
/** Un message envoyé par l'onglet, avec la conversation telle qu'il la lit. */
const envoyer = async (
  threadId: string,
  content: string,
  avant: readonly object[] = [],
) =>
  fetch(`http://127.0.0.1:${serveur.port}/api/copilotkit/agent/${BOT}/run`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "text/event-stream",
    },
    body: JSON.stringify({
      threadId,
      runId: randomUUID(),
      state: {},
      messages: [...avant, { id: randomUUID(), role: "user", content }],
      tools: [],
      context: [],
      forwardedProps: {},
    }),
  })
    .then((reponse) => reponse.text())
    .catch(() => undefined);
/** Deux passages du balayage, espacés de dix secondes. */
const deuxPassages = () => Bun.sleep(22_000);

beforeAll(async () => {
  base = await createBootDatabase();
  sql = new SQL(base.url);
  await demarrer();
}, 90_000);
beforeEach(async () => {
  etapes.length = 0;
  finir = false;
  avantLaPremiere = async () => undefined;
  await sql`delete from responsibilities`;
});
afterAll(async () => {
  await serveur?.stop();
  await sql?.close();
  await base?.drop();
  modele.stop(true);
}, 30_000);

test.each(["propre", "brutal"] as const)(
  "arrêt %s après l'action d'un message de la file : elle n'est pas refaite, et l'interruption est dite",
  async (arret) => {
    const canal = await sujet();
    await mettreEnFile(canal);
    await vieillir(canal.threadId);
    await jusqua(() => etapes.length === 2, "l'action faite");
    expect(await objectifs()).toBe(1);
    await (arret === "propre" ? serveur.stop() : serveur.tuer());
    finir = true;
    await vieillir(canal.threadId);
    await demarrer();
    await deuxPassages();
    expect(await objectifs()).toBe(1);
    expect(etapes).toHaveLength(2);
    expect(await enFile(canal.threadId)).toHaveLength(0);
    expect(await lire(canal.threadId)).toEqual([
      ["user", "Crée le suivi du dossier."],
      ["assistant", TOUR_COUPE_LINE],
    ]);
  },
  150_000,
);

test.each([
  ["de l'onglet", "brutal", 0],
  ["de la file", "propre", 0],
  ["de la file", "propre", 1],
] as const)(
  "un message lu entre deux étapes d'un tour %s, arrêt %s, %d autre conversation en retard : il reste dans la conversation, et ne repart pas",
  async (tour, arret, enRetard) => {
    // Escouade (#2151) : son écriture refaite à l'arrêt laisse au tour interrompu le temps de finir.
    if (enRetard) {
      await sql.unsafe(`
        create table if not exists refuses (id text);
        create or replace function refuser() returns trigger language plpgsql as $$ begin
          if new.run_id not like 'tour-commence:%' and exists (select 1 from refuses where id = new.thread_id) then
            raise exception 'disque plein' using errcode = '53100';
          end if;
          return new;
        end $$;
        create or replace trigger refuser before insert on local_thread_runs
          for each row execute function refuser();`);
      const autre = await sujet();
      await sql`insert into refuses values (${autre.threadId})`;
      finir = true;
      await envoyer(autre.threadId, "Autre.");
      finir = false;
      etapes.length = 0;
    }
    const canal = await sujet();
    avantLaPremiere = () => mettreEnFile(canal);
    if (tour === "de l'onglet") void envoyer(canal.threadId, "Commence.");
    else {
      await mettreEnFile(canal, "Commence.");
      await vieillir(canal.threadId);
    }
    await jusqua(() => etapes.length === 2, "la seconde étape");
    expect(JSON.stringify(etapes[1]?.messages)).toContain(
      "Crée le suivi du dossier.",
    );
    if (enRetard) await sql`delete from refuses`;
    await (arret === "propre" ? serveur.stop() : serveur.tuer());
    avantLaPremiere = async () => undefined;
    finir = true;
    await vieillir(canal.threadId);
    await demarrer();
    await deuxPassages();
    expect(etapes).toHaveLength(2);
    expect(await enFile(canal.threadId)).toHaveLength(0);
    expect(await lire(canal.threadId)).toEqual([
      ["user", "Commence."],
      ["user", "Crée le suivi du dossier."],
      ["assistant", TOUR_COUPE_LINE],
    ]);
  },
  150_000,
);

test("un message lu par un tour fini n'est pas redit quand le tour suivant est coupé", async () => {
  const canal = await sujet();
  avantLaPremiere = () => mettreEnFile(canal);
  finir = true;
  await envoyer(canal.threadId, "Commence.");
  const { messages: relus } = JSON.parse(
    (await messages(serveur.port, canal.threadId)).body,
  ) as {
    messages: { toolCalls?: { id: string; name: string; args: string }[] }[];
  };
  // Comme l'app, qui relit la conversation et la renvoie au format AG-UI.
  const avant = relus.map(({ toolCalls, ...message }) => ({
    ...message,
    ...(toolCalls && {
      toolCalls: toolCalls.map(({ id, name, args }) => ({
        id,
        type: "function",
        function: { name, arguments: args },
      })),
    }),
  }));
  finir = false;
  const etapesAvant = etapes.length;
  void envoyer(canal.threadId, "Suite.", avant);
  await jusqua(() => etapes.length > etapesAvant, "le tour suivant");
  // Le ménage de la file n'est pas encore passé : la ligne lue est toujours là.
  expect([...(await enFile(canal.threadId))]).toEqual([{ state: "read" }]);
  await serveur.tuer();
  finir = true;
  await demarrer();
  const dits = (await lire(canal.threadId))
    .filter(([role]) => role === "user")
    .map(([, content]) => content);
  expect(dits).toEqual(["Commence.", "Crée le suivi du dossier.", "Suite."]);
  expect((await lire(canal.threadId)).at(-1)).toEqual([
    "assistant",
    TOUR_COUPE_LINE,
  ]);
}, 150_000);

test("un message dont le tour n'a pas commencé part après le redémarrage, une fois", async () => {
  const canal = await sujet();
  await mettreEnFile(canal);
  await serveur.tuer();
  finir = true;
  await vieillir(canal.threadId);
  await demarrer();
  await jusqua(
    async () => (await lire(canal.threadId)).at(-1)?.[1] === "C'est créé.",
    "la réponse",
  );
  expect(await objectifs()).toBe(1);
  await jusqua(
    async () => (await enFile(canal.threadId)).length === 0,
    "la file vidée",
  );
}, 150_000);
