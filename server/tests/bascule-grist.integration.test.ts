// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import { verifierBascule } from "../scripts/verifier-bascule-grist";
import { createDatabase } from "../src/db/client";
import { testDatabaseUrl } from "./support/database";

test("avant la bascule Grist, compter les demandes et les reprises sans les modifier ni sortir leur contenu", async () => {
  // Tables temporaires de la connexion de test, calquées sur le schéma
  // migré pour n'observer aucune ligne d'une autre suite en parallèle.
  const database = createDatabase(testDatabaseUrl(), { max: 1 });
  const sql = database.$client;
  try {
    await sql`create temporary table approval_requests (like public.approval_requests including defaults)`;
    await sql`create temporary table work_items (like public.work_items including defaults)`;
    const etat = async () => [
      await sql`select * from approval_requests order by id`,
      await sql`select * from work_items order by key`,
    ];
    const vide = {
      total: 0,
      attentes: 0,
      accords: 0,
      sansRecu: 0,
      avecRecu: 0,
      reprises: 0,
    };
    expect(await verifierBascule(sql)).toEqual(vide);
    const ajouter = async (
      id: string,
      status: string,
      toolRef = "grist/update_records",
      result = false,
      organization = false,
    ) => {
      const action = {
        toolRef,
        args: { cellule: "texte privé" },
        ...(organization
          ? { gristOrganizationId: "organisation interne" }
          : {}),
      };
      await sql`insert into approval_requests (id,owner_user_id,run_id,tool_call_id,action_digest,status,action,result) values
        (${id},'exemple@atlas.test','run',${id},'test',${status},${JSON.stringify(action)}::text::jsonb,${result ? JSON.stringify({ content: "reçu privé" }) : null}::text::jsonb)`;
    };
    await ajouter("terminee", "completed", undefined, true);
    await ajouter("refusee", "denied");
    await ajouter("autre", "approved", "docs/create_document");
    await sql`insert into work_items (kind,key,payload,finished_at) values
      ('approval.resume','terminee','{}',now()),('person.response','refusee','{}',null)`;
    expect(await verifierBascule(sql)).toEqual(vide);
    await ajouter("ancienne", "approved");
    expect(await verifierBascule(sql)).toEqual({
      ...vide,
      total: 1,
      accords: 1,
    });
    await ajouter("demande", "pending", "grist/add_records");
    await ajouter("accord", "approved", undefined, false, true);
    await ajouter("interrompue", "consumed");
    await ajouter("recu", "consumed", undefined, true);
    await ajouter("reprise", "completed", undefined, true);
    await sql`insert into work_items(kind,key,payload) values
      ('approval.resume','reprise','{"approvalId":"reprise"}'),
      ('approval.resume','accord','{"approvalId":"accord"}')`;
    const avant = await etat();
    const rapport = await verifierBascule(sql);
    expect(rapport).toEqual({
      total: 6,
      attentes: 1,
      accords: 2,
      sansRecu: 1,
      avecRecu: 2,
      reprises: 2,
    });
    expect(await etat()).toEqual(avant);
    expect(await verifierBascule(sql)).toEqual(rapport);

    // La reprise lit approvalId, même si sa clé ne correspond plus à la demande.
    await sql`insert into work_items(kind,key,payload) values
      ('approval.resume','autre-cle','{"approvalId":"refusee"}')`;
    expect(await verifierBascule(sql)).toEqual({
      ...rapport,
      total: 7,
      reprises: 3,
    });
    // Une ancienne carte dont le contenu ne se lit pas ne peut être écartée.
    await ajouter("illisible", "approved", "");
    await expect(verifierBascule(sql)).rejects.toThrow("Lecture complète");
  } finally {
    await database.$client.close();
  }
});

test("une politique qui masque les accords ne donne jamais le feu vert", async () => {
  const database = createDatabase(testDatabaseUrl(), { max: 1 });
  const sql = database.$client;
  try {
    await sql`create temporary table approval_requests (like public.approval_requests including defaults)`;
    await sql`create temporary table work_items (like public.work_items including defaults)`;
    await sql`insert into approval_requests (id,owner_user_id,run_id,tool_call_id,action_digest,status,action)
      values ('accord','exemple','run','appel','test','approved','{"toolRef":"grist/update_records"}')`;
    await sql`alter table pg_temp.approval_requests enable row level security`;
    await sql`alter table pg_temp.approval_requests force row level security`;
    // Le superutilisateur de la base CI ignore même la politique forcée.
    // Prendre un rôle de lecture pour cette connexion seule.
    const [role] =
      await sql`select rolsuper from pg_roles where rolname = current_user`;
    if (role?.rolsuper) await sql`set role pg_read_all_data`;
    const [lecture] =
      await sql`select count(*)::int as visibles from approval_requests`;
    expect(lecture?.visibles).toBe(0);
    await expect(verifierBascule(sql)).rejects.toMatchObject({
      errno: "42501",
    });
  } finally {
    await database.$client.close();
  }
});

test("une vérification impossible suspend la bascule, sans afficher la connexion", async () => {
  for (const url of [
    "",
    "postgres://usager:valeur-privee@127.0.0.1:0/base-interne",
    "postgres://usager:valeur-privee@127.0.0.1/",
    "https://usager:valeur-privee@127.0.0.1/base-interne",
    "postgres://usager:valeur-privee@127.0.0.1/base-interne?sslmode=verify-full&sslrootcert=/inexistant/valeur-privee",
    "postgres://usager:valeur-privee@127.0.0.1/base-interne?sslmode=prefer",
  ]) {
    const run = Bun.spawn(
      [
        process.execPath,
        "--no-env-file",
        `${import.meta.dir}/../scripts/verifier-bascule-grist.ts`,
      ],
      {
        env: { DATABASE_URL: url },
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [exit, out, err] = await Promise.all([
      run.exited,
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
    ]);
    expect(exit).toBe(2);
    expect(out).toBe("");
    expect(err).toContain("Conservez le mode actuel");
    expect(err).not.toContain("valeur-privee");
    expect(err).not.toContain("base-interne");
  }
});
