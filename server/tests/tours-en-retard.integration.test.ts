// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#2151) : la base refuse d'enregistrer un tour, puis elle se remet. L'échange affiché est
 * enregistré sans que personne n'écrive, et un arrêt propre ne le perd pas.
 *
 * Réels : le serveur complet, relancé sur la même base, ses routes et Postgres. Joués : le modèle, et
 * le disque plein, par un déclencheur qui rend la même erreur (53100) à la fin d'un tour.
 */
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { SQL } from "bun";
import { TOUR_COUPE_LINE } from "../src/runtime/tour-commence";
import {
  BOT,
  type BootDatabase,
  createBootDatabase,
  messages,
  type RunningServer,
  say,
  startFakeModel,
  startServer,
} from "./support/serveur-complet";

let base: BootDatabase;
let sql: SQL;
let serveur: RunningServer;
const modele = startFakeModel();
const CLE = randomBytes(32).toString("base64");

const demarrer = async () => {
  serveur = await startServer({
    databaseUrl: base.url,
    modelPort: modele.port as number,
    extraEnv: { KEY_ENCRYPTION_KEY: CLE },
  });
};
const disque = async (plein: boolean) => {
  await sql.unsafe(
    `alter table local_thread_runs ${plein ? "enable" : "disable"} trigger essai_disque_plein`,
  );
};
const lire = async (fil: string) =>
  (
    JSON.parse((await messages(serveur.port, fil)).body) as {
      messages: { role: string; content: string }[];
    }
  ).messages.map(({ content }) => content);
const enBase = async (fil: string): Promise<string[]> => {
  const [ligne] =
    await sql`select messages from local_threads where id = ${fil}`;
  return ((ligne?.messages ?? []) as { content: string }[]).map(
    ({ content }) => content,
  );
};
const file = async (canal: string) =>
  (await (
    await fetch(`http://127.0.0.1:${serveur.port}/api/channels/${canal}/queue`)
  ).json()) as { nonEnregistre?: true };
const jusqua = async (vrai: () => Promise<boolean>, quoi: string) => {
  const fin = Date.now() + 20_000;
  while (!(await vrai())) {
    if (Date.now() > fin) throw new Error(`Jamais arrivé : ${quoi}`);
    await Bun.sleep(50);
  }
};
/** Une conversation dont l'échange est affiché, et que la base n'a pas pu enregistrer. */
const echangeNonEnregistre = async () => {
  const reponse = await fetch(`http://127.0.0.1:${serveur.port}/api/channels`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agentIds: [BOT] }),
  });
  const { channel } = (await reponse.json()) as {
    channel: { id: string; threadId: string };
  };
  await disque(true);
  const dit = await say(serveur.port, channel.threadId, "Range la note.");
  expect(dit.body).toContain("RUN_FINISHED");
  await jusqua(
    async () => (await file(channel.id)).nonEnregistre === true,
    "la conversation dit qu'elle n'est pas enregistrée",
  );
  return { canal: channel.id, fil: channel.threadId };
};
const ECHANGE = ["Range la note.", "Reçu : Range la note."];

beforeAll(async () => {
  base = await createBootDatabase();
  sql = new SQL(base.url);
  await sql.unsafe(`
    create function essai_disque_plein() returns trigger language plpgsql as $$
    begin
      if new.run_id not like 'tour-commence:%' then
        raise exception 'could not extend file: No space left on device' using errcode = '53100';
      end if;
      return new;
    end $$;
    create trigger essai_disque_plein before insert on local_thread_runs
      for each row execute function essai_disque_plein();
    alter table local_thread_runs disable trigger essai_disque_plein;
  `);
  await demarrer();
}, 90_000);
beforeEach(() => disque(false));
afterAll(async () => {
  await serveur?.stop();
  await sql?.close();
  await base?.drop();
  modele.stop(true);
}, 30_000);

test("la base remise, l'échange s'enregistre sans que personne n'écrive, et survit à un arrêt brutal", async () => {
  const { canal, fil } = await echangeNonEnregistre();
  expect(await enBase(fil)).toEqual(["Range la note."]);
  await disque(false);
  await jusqua(
    async () => (await file(canal)).nonEnregistre === undefined,
    "l'enregistrement",
  );
  expect(await enBase(fil)).toEqual(ECHANGE);
  await serveur.tuer();
  await demarrer();
  expect(await lire(fil)).toEqual(ECHANGE);
}, 90_000);

test("la base remise puis le serveur arrêté aussitôt : l'échange est là, sans avis d'interruption", async () => {
  const { fil } = await echangeNonEnregistre();
  await disque(false);
  await serveur.stop();
  expect(await enBase(fil)).toEqual(ECHANGE);
  await demarrer();
  expect(await lire(fil)).toEqual(ECHANGE);
}, 90_000);

test("la base jamais remise : l'arrêt n'attend pas, et le retour dit que la réponse n'a pas été enregistrée", async () => {
  const { fil } = await echangeNonEnregistre();
  const debut = performance.now();
  await serveur.stop();
  expect(performance.now() - debut).toBeLessThan(5_000);
  await disque(false);
  await demarrer();
  expect(await lire(fil)).toEqual(["Range la note.", TOUR_COUPE_LINE]);
}, 90_000);
