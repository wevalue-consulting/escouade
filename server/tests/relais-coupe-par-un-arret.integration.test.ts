// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#2078) : le serveur s'arrête, ou le modèle tombe en panne, pendant qu'un collègue IA appelé
 * en relais travaille. Ce qu'il a fait n'est pas refait, et il le dit dans la conversation d'où le
 * relais est parti.
 *
 * Réels : le serveur complet, relancé sur la même base, sa file des relais et l'outil qui enregistre un
 * souvenir. Joué : le modèle. Le bail d'une minute est vieilli en base au lieu d'être attendu.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { SQL } from "bun";
import { relaisCoupe, relaisInacheve } from "../src/agents/handoff-runner";
import {
  BOT,
  type BootDatabase,
  createBootDatabase,
  messages,
  type RunningServer,
  startServer,
} from "./support/serveur-complet";

type Corps = {
  messages: { role: string; content: unknown }[];
  tools?: { function: { name: string } }[];
};

const TACHE = "Retiens que le dossier est suivi.";
let base: BootDatabase;
let sql: SQL;
let serveur: RunningServer;
/** Les étapes du collègue appelé. */
let appels = 0;
let finir = false;
/** Le modèle tombe en panne, avant ou après l'action du collègue appelé. */
let panne: "avant" | "apres" | undefined;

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
    const appeler = (name: string, args: object) =>
      repondre(
        {
          tool_calls: [
            {
              index: 0,
              id: `call_${randomUUID().slice(0, 8)}`,
              type: "function",
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        },
        "tool_calls",
      );
    const outils = (corps.tools ?? []).map((outil) => outil.function.name);
    if (!outils.includes("remember_personal_fact"))
      return repondre({ content: "Titre" }, "stop");
    const appele = JSON.stringify(corps.messages).includes(`Task: ${TACHE}`);
    const agi = corps.messages.at(-1)?.role === "tool";
    if (!appele)
      return agi
        ? repondre({ content: "J'ai demandé." }, "stop")
        : appeler("message_bot", { bot: "Accueil", task: TACHE });
    appels += 1;
    if (panne === (agi ? "apres" : "avant"))
      return Response.json(
        { error: { message: "Panne du modèle." } },
        { status: 500 },
      );
    if (!agi)
      return appeler("remember_personal_fact", {
        content: "Le dossier est suivi.",
      });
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
const poster = (chemin: string, corps: unknown) =>
  fetch(`http://127.0.0.1:${serveur.port}${chemin}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "text/event-stream, application/json",
    },
    body: JSON.stringify(corps),
  });
const jusqua = async (vrai: () => boolean | Promise<boolean>, quoi: string) => {
  const fin = Date.now() + 40_000;
  while (!(await vrai())) {
    if (Date.now() > fin) throw new Error(`Jamais arrivé : ${quoi}`);
    await Bun.sleep(100);
  }
};
const souvenirs = async () =>
  (await sql`select id from personal_memories`).length;

/** Une conversation où le collègue IA vient de passer le relais. Rend son fil. */
const passerLeRelais = async () => {
  await sql`delete from personal_memories`;
  appels = 0;
  const { channel } = (await (
    await poster("/api/channels", { agentIds: [BOT] })
  ).json()) as { channel: { threadId: string } };
  void poster(`/api/copilotkit/agent/${BOT}/run`, {
    threadId: channel.threadId,
    runId: randomUUID(),
    state: {},
    messages: [{ id: randomUUID(), role: "user", content: "Demande-lui." }],
    tools: [],
    context: [],
    forwardedProps: {},
  })
    .then((reponse) => reponse.text())
    .catch(() => undefined);
  return channel.threadId;
};
const lire = async (fil: string) => (await messages(serveur.port, fil)).body;
/** Le relais qui attend un nouvel essai le fait tout de suite, au lieu d'une minute. */
const presser = () =>
  sql`update work_items set lease_until = now() - interval '1 minute', run_at = now() - interval '1 minute' where kind = 'bot.message' and finished_at is null`;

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
  "arrêt %s après l'action du collègue appelé : elle n'est pas refaite, et il le dit une fois",
  async (arret) => {
    panne = undefined;
    finir = false;
    const fil = await passerLeRelais();
    await jusqua(() => appels === 2, "l'action du collègue appelé");
    expect(await souvenirs()).toBe(1);
    await (arret === "propre" ? serveur.stop() : serveur.tuer());
    finir = true;
    await presser();
    await demarrer();
    await jusqua(
      async () => (await lire(fil)).includes(relaisCoupe(TACHE)),
      "l'avis de l'interruption",
    );
    // La file repasse, et ne refait ni le relais ni l'avis.
    await Bun.sleep(6_000);
    expect((await lire(fil)).split(relaisCoupe(TACHE))).toHaveLength(2);
    expect(await souvenirs()).toBe(1);
    expect(appels).toBe(2);
  },
  120_000,
);

test("le modèle tombe en panne après l'action : elle n'est pas refaite, et il le dit une fois", async () => {
  panne = "apres";
  const fil = await passerLeRelais();
  await jusqua(
    async () => (await lire(fil)).includes(relaisInacheve(TACHE)),
    "l'avis du travail inachevé",
  );
  // Réparé, le modèle n'est pas rappelé : le relais est fini.
  panne = undefined;
  finir = true;
  const avant = appels;
  await presser();
  await Bun.sleep(6_000);
  expect((await lire(fil)).split(relaisInacheve(TACHE))).toHaveLength(2);
  expect(await souvenirs()).toBe(1);
  expect(appels).toBe(avant);
}, 60_000);

test("le modèle tombe en panne avant toute action : le relais est réessayé, et aboutit", async () => {
  panne = "avant";
  const fil = await passerLeRelais();
  await jusqua(async () => {
    const [relais] =
      await sql`select last_error, claimed_by from work_items where kind = 'bot.message' and finished_at is null`;
    return relais?.last_error !== null && relais?.claimed_by === null;
  }, "le premier échec");
  expect(await souvenirs()).toBe(0);
  panne = undefined;
  finir = true;
  await presser();
  await jusqua(
    async () => (await lire(fil)).includes("C'est retenu."),
    "la réponse du collègue appelé",
  );
  expect(await souvenirs()).toBe(1);
}, 60_000);
