// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { verifierRepli } from "../scripts/verifier-repli-messages";
import { createFileDAttente } from "../src/channels/file-d-attente";
import { createFileServeur } from "../src/channels/file-d-attente-serveur";
import { createDatabase } from "../src/db/client";
import { VERROU_INSTANCE } from "../src/verrou-instance";
import { testDatabaseUrl } from "./support/database";

const url = testDatabaseUrl();
const base = decodeURIComponent(new URL(url).pathname.slice(1));
const vide = { total: 0, confirmations: 0, correspondances: 0, actifs: 0 };

test("le repli protège aussi les messages ordinaires et les fils en cours", async () => {
  const sql = createDatabase(url, { max: 1 }).$client;
  try {
    await sql`create temporary table queued_messages (like public.queued_messages including defaults including identity)`;
    await sql`create temporary table channel_threads (like public.channel_threads including defaults)`;
    expect(await verifierRepli(sql, base)).toEqual(vide);
    await sql`insert into channel_threads(user_id,channel_id,thread_id,working_until) values ('a','ca','fa',now()+interval '1 minute')`;
    expect(await verifierRepli(sql, base)).toEqual({ ...vide, actifs: 1 });
    await sql`insert into queued_messages(user_id,channel_id,thread_id,text) values ('a','ca','fa','confidentiel')`;
    expect(await verifierRepli(sql, base)).toEqual({
      ...vide,
      total: 1,
      actifs: 1,
    });
    await expect(verifierRepli(sql, `${base}-autre`)).rejects.toThrow(
      "base principale",
    );
    await sql`alter table pg_temp.queued_messages enable row level security`;
    await sql`alter table pg_temp.queued_messages force row level security`;
    const [role] =
      await sql`select rolsuper from pg_roles where rolname = current_user`;
    if (role?.rolsuper) await sql`set role pg_read_all_data`;
    expect(
      (await sql`select count(*)::int as visibles from queued_messages`)[0]
        .visibles,
    ).toBe(0);
    await expect(verifierRepli(sql, base)).rejects.toMatchObject({
      errno: "42501",
    });
  } finally {
    await sql.close();
  }
});

test("deux fils isolés après arrêt : confirmation requise et réponse reçue sans accusé", async () => {
  const database = createDatabase(url, { max: 1 });
  const sql = database.$client;
  try {
    for (const table of [
      "channel_threads",
      "channel_memberships",
      "channels",
      "queued_messages",
      "local_threads",
    ])
      await sql.unsafe(
        `create temporary table ${table} (like public.${table} including defaults including identity)`,
      );
    await sql`insert into channels(id,name,description) values ('ca','A','a'),('cb','B','b')`;
    await sql`insert into channel_memberships(user_id,channel_id) values ('a','ca'),('b','cb')`;
    await sql`insert into channel_threads(user_id,channel_id,thread_id) values ('a','ca','fa'),('b','cb','fb')`;
    await sql`insert into queued_messages(user_id,channel_id,thread_id,text,requires_confirmation,created_at)
      values ('a','ca','fa','confidentiel',true,now()-interval '5 minutes')`;
    await sql`insert into queued_messages(user_id,channel_id,thread_id,text,state,message_id,answer_message_id,claimed_at,requires_confirmation)
      values ('b','cb','fb','déjà reçue','sent','prise','person-response:question',now()-interval '5 minutes',true)`;
    await sql`insert into local_threads(id,owner_id,agent_id,messages,created_at,updated_at)
      values ('fb','b','bot','[{"id":"person-response:question","role":"user","content":"déjà reçue"}]',now(),now())`;
    const etat = () => sql`select * from queued_messages order by arrival`;
    const avant = await etat();
    expect(await verifierRepli(sql, base)).toEqual({
      ...vide,
      total: 2,
      confirmations: 2,
      correspondances: 1,
    });
    expect(await etat()).toEqual(avant);

    // Seule la version compatible reprend, dans les tables temporaires.
    const file = createFileDAttente({ database });
    const interdit = async (): Promise<never> => {
      throw new Error("Aucun départ attendu");
    };
    const serveur = createFileServeur({
      database,
      file,
      running: () => false,
      agentOf: interdit,
      openQuestion: interdit,
      answer: interdit,
      runTurn: interdit,
      ecart: interdit,
    });
    await serveur.tidy();
    expect(await serveur.due()).toEqual([]);
    expect(await etat()).toEqual([avant[0]]);
    expect(await file.claim("a", "ca")).toBeNull();
    expect((await file.list("a", "ca")).confirmation).toBeDefined();
    expect((await file.list("b", "cb")).messages).toEqual([]);
    await expect(file.list("a", "cb")).rejects.toThrow();
    await expect(file.list("b", "ca")).rejects.toThrow();
    expect(await verifierRepli(sql, base)).toEqual({
      ...vide,
      total: 1,
      confirmations: 1,
    });
  } finally {
    await database.$client.close();
  }
});

test("un serveur actif ou une écriture encore invisible suspend le contrôle", async () => {
  const sql = createDatabase(url, { max: 1 }).$client;
  const autre = createDatabase(url, { max: 1 }).$client;
  try {
    await autre.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(${VERROU_INSTANCE.cle1}::int4,${VERROU_INSTANCE.cle2}::int4)`;
      await expect(verifierRepli(sql, base)).rejects.toThrow("Arrêt");
    });
    await autre.begin(async (tx) => {
      await tx`lock table queued_messages in row exclusive mode`;
      await expect(verifierRepli(sql, base)).rejects.toThrow("Transaction");
    });
  } finally {
    await sql.close();
    await autre.close();
  }
});

test("le refus de la commande ne révèle pas la connexion", async () => {
  const processus = Bun.spawn(
    [
      process.execPath,
      "--no-env-file",
      `${import.meta.dir}/../scripts/verifier-repli-messages.ts`,
    ],
    {
      env: {
        DATABASE_URL:
          "postgres://personne:confidentiel@127.0.0.1:0/base-interne",
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  expect(await processus.exited).toBe(2);
  expect(await new Response(processus.stdout).text()).toBe("");
  const message = await new Response(processus.stderr).text();
  expect(message).toContain("Suspendez le repli");
  expect(message).not.toContain("confidentiel");
  expect(message).not.toContain("base-interne");
});
