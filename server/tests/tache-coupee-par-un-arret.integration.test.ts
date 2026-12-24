// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#2096) : le serveur s'arrête pendant une tâche confiée. Ce que le collègue IA a déjà fait
 * n'est pas refait, la conversation dit l'interruption, et la personne peut réessayer.
 *
 * Réels : le serveur complet, relancé sur la même base, la file des tâches et l'outil qui enregistre un
 * souvenir. Joué : le modèle, et la proposition d'où part la tâche, écrite en base. Le bail de trois
 * minutes est vieilli en base au lieu d'être attendu.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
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

type Message = { role: string; content?: unknown };

let base: BootDatabase;
let sql: SQL;
let serveur: RunningServer;
/** Les étapes du collègue IA dans la tâche en cours. */
let etapes = 0;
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
    const corps = (await request.json()) as {
      messages: Message[];
      tools?: { function: { name: string } }[];
    };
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
    const outils = (corps.tools ?? []).map((outil) => outil.function.name);
    if (!outils.includes("remember_personal_fact"))
      return repondre({ content: "Titre" }, "stop");
    etapes += 1;
    if (corps.messages.at(-1)?.role !== "tool")
      return repondre(
        {
          tool_calls: [
            {
              index: 0,
              id: `call_${randomUUID().slice(0, 8)}`,
              type: "function",
              function: {
                name: "remember_personal_fact",
                arguments: JSON.stringify({ content: "Le dossier est suivi." }),
              },
            },
          ],
        },
        "tool_calls",
      );
    if (!finir) await Bun.sleep(100_000);
    return repondre({ content: "C'est retenu." }, "stop");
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
const api = async (chemin: string, corps?: unknown) => {
  const reponse = await fetch(`http://127.0.0.1:${serveur.port}${chemin}`, {
    method: corps === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json" },
    ...(corps === undefined ? {} : { body: JSON.stringify(corps) }),
  });
  if (!reponse.ok) throw new Error(`${chemin} : ${await reponse.text()}`);
  return (await reponse.json()) as Record<string, unknown>;
};
const jusqua = async (vrai: () => boolean | Promise<boolean>, quoi: string) => {
  // Le balayage des tâches passe chaque minute.
  const fin = Date.now() + 80_000;
  while (!(await vrai())) {
    if (Date.now() > fin) throw new Error(`Jamais arrivé : ${quoi}`);
    await Bun.sleep(100);
  }
};
const souvenirs = async () =>
  (await sql`select id from personal_memories`).length;

/** Confie la tâche d'une proposition, comme son bouton. Rend la tâche et le fil de sa conversation. */
const confier = async () => {
  await sql`delete from personal_memories`;
  etapes = 0;
  finir = false;
  const { channel } = (await api("/api/channels", { agentIds: [BOT] })) as {
    channel: { id: string; threadId: string };
  };
  const [{ user_id: personne }] =
    await sql`select user_id from channel_threads where thread_id = ${channel.threadId}`;
  const reglage = randomUUID();
  const proposition = randomUUID();
  await sql`insert into proactive_settings (id, owner_user_id, agent_id, channel_id, thread_id, enabled) values (${reglage}, ${personne}, ${BOT}, ${channel.id}, ${channel.threadId}, false)`;
  await sql`insert into proactive_suggestions (id, owner_user_id, agent_id, setting_id, run_id, title, detail) values (${proposition}, ${personne}, ${BOT}, ${reglage}, 'essai', 'Suivre le dossier', 'Retiens le suivi.')`;
  const { task } = (await api(
    `/api/proactive/suggestions/${proposition}/start`,
    {},
  )) as { task: { id: string; channelId: string } };
  const [{ thread_id: fil }] =
    await sql`select thread_id from channel_threads where channel_id = ${task.channelId}`;
  return { tache: task.id, fil: fil as string };
};
/** Le bail de la file et le tour annoncé, passés d'un coup. */
const vieillir = async () => {
  await sql`update work_items set lease_until = now() - interval '1 minute' where kind = 'proactive.task' and finished_at is null`;
  await sql`update channel_threads set working_until = now() - interval '1 hour', working_turns = '{}'`;
};
const lire = async (fil: string) =>
  (
    JSON.parse((await messages(serveur.port, fil)).body) as {
      messages: Message[];
    }
  ).messages;

beforeAll(async () => {
  base = await createBootDatabase();
  sql = new SQL(base.url);
  await demarrer();
}, 90_000);
afterAll(async () => {
  await serveur?.stop();
  await sql?.close();
  await base?.drop();
  modele.stop(true);
}, 30_000);

test.each(["propre", "brutal"] as const)(
  "arrêt %s après l'action d'une tâche confiée : elle n'est pas refaite, l'interruption est dite, et Réessayer marche",
  async (arret) => {
    const { tache, fil } = await confier();
    await jusqua(() => etapes === 2, "l'action faite");
    expect(await souvenirs()).toBe(1);
    await (arret === "propre" ? serveur.stop() : serveur.tuer());
    finir = true;
    await vieillir();
    await demarrer();
    await jusqua(async () => {
      const [ligne] =
        await sql`select last_error, claimed_by from work_items where kind = 'proactive.task' and payload->>'taskId' = ${tache}`;
      return ligne.claimed_by === null && ligne.last_error !== null;
    }, "la tâche rendue");
    expect(await souvenirs()).toBe(1);
    expect(etapes).toBe(2);
    expect(await lire(fil)).toMatchObject([
      { role: "user" },
      { role: "assistant", content: TOUR_COUPE_LINE },
    ]);
    const { tasks } = (await api("/api/tasks")) as {
      tasks: { id: string; status: string }[];
    };
    expect(tasks.find(({ id }) => id === tache)?.status).toBe("failed");

    // La personne décide : la tâche repart, et le collègue IA lit qu'il avait été interrompu.
    await api(`/api/tasks/${tache}/again`, {});
    await jusqua(
      async () => (await lire(fil)).at(-1)?.content === "C'est retenu.",
      "la réponse après Réessayer",
    );
    expect(await souvenirs()).toBe(2);
  },
  240_000,
);

test("une tâche prise, dont le tour n'a pas commencé, part après le redémarrage", async () => {
  const { tache, fil } = await confier();
  await jusqua(() => etapes === 2, "le tour commencé");
  await serveur.tuer();
  // Comme si l'arrêt était tombé entre la prise et le début du tour : rien n'est dans la conversation.
  await sql`delete from local_threads where id = ${fil}`;
  await sql`delete from personal_memories`;
  finir = true;
  await vieillir();
  await demarrer();
  await jusqua(
    async () => (await lire(fil)).at(-1)?.content === "C'est retenu.",
    "la réponse",
  );
  expect(await souvenirs()).toBe(1);
  const { tasks } = (await api("/api/tasks")) as {
    tasks: { id: string; status: string }[];
  };
  expect(tasks.find(({ id }) => id === tache)?.status).not.toBe("failed");
}, 240_000);
