// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { TransactionSQL } from "bun";
import { compterCartesGrist } from "../src/approvals/bascule-grist";
import { createDatabase, type Database } from "../src/db/client";

// #1183. Diagnostic de préparation seulement. Le contrôle de bascule demeure
// celui du serveur. Même une empreinte de périmètre bien formée ne prouve
// ni la concordance de l'action ni les droits actuels de la personne.
async function compterAjouts(tx: TransactionSQL, total: number) {
  const [bilan] = await tx`
    with file as (
      select key, payload->>'approvalId' as demande, finished_at is null as active
      from work_items where kind = 'approval.resume'
    ), reprises as (
      -- Une reprise terminée ne bloque pas la bascule. Sa trace empêche
      -- de compter la carte parmi les attentes sans reprise connue.
      select id, bool_or(active) as active from (
        select key as id, active from file
        union all select demande, active from file
      ) references_file group by id
    ), ajouts as (
      select r.active is true as reprise,
        case
          when a.action->>'toolRef' is distinct from 'grist/add_records'
            or a.status is null then 'illisible'
          when a.action ? 'gristAddScope' then 'perimetre'
          when a.status = 'pending' and a.decision is null and a.decided_at is null
            and a.consumed_at is null and a.completed_at is null and a.result is null
            and r.id is null then 'attente'
          when a.decision is not null then 'decision'
          else 'incertaine'
        end as categorie
      from approval_requests a left join reprises r on r.id = a.id
      where (a.status is null or a.status not in ('completed','denied') or r.active)
        and (btrim(a.action->>'toolRef') = 'grist/add_records'
          or a.action ? 'gristAddScope'
          or a.action #>> '{continuation,toolName}' = 'mcp__grist__add_records'
          or a.action @> '{"target":{"serverId":"grist","toolName":"add_records"}}')
    )
    select count(*)::int as total,
      count(*) filter (where categorie = 'illisible')::int as illisibles,
      count(*) filter (where categorie = 'perimetre')::int as perimetre,
      count(*) filter (where categorie = 'attente')::int as attentes,
      count(*) filter (where categorie = 'decision')::int as decisions,
      count(*) filter (where categorie = 'incertaine')::int as incertaines,
      count(*) filter (where categorie <> 'perimetre' and reprise)::int as reprises
    from ajouts
  `;
  if (
    bilan?.illisibles !== 0 ||
    bilan.total > total ||
    bilan.total !==
      bilan.perimetre + bilan.attentes + bilan.decisions + bilan.incertaines
  )
    throw new Error("Lecture des ajouts Grist impossible.");
  return {
    total: Number(bilan.total),
    perimetreAControler: Number(bilan.perimetre),
    sansPerimetre: {
      attentes: Number(bilan.attentes),
      decisions: Number(bilan.decisions),
      incertaines: Number(bilan.incertaines),
      reprises: Number(bilan.reprises),
    },
  };
}

export async function verifierBascule(
  client: Database["$client"],
  ajouts = false,
) {
  return client.begin(async (tx) => {
    // Les deux décomptes doivent voir le même état de la file.
    await tx`set transaction isolation level repeatable read, read only`;
    await tx`set local statement_timeout = '15s'`;
    // Si une politique de sécurité filtre les lignes pour ce rôle, PostgreSQL
    // doit refuser le SELECT. Ce réglage ne donne aucun droit supplémentaire.
    await tx`set local row_security = off`;
    const rapport = await compterCartesGrist(tx);
    if (!ajouts) return rapport;
    return { ...rapport, ajouts: await compterAjouts(tx, rapport.total) };
  });
}

async function verifier() {
  const url = process.env.DATABASE_URL?.trim();
  const ajouts = process.argv.length === 3 && process.argv[2] === "--ajouts";
  if (!url || (!ajouts && process.argv.length !== 2))
    throw new Error("Configuration invalide.");
  if (!/^postgres(ql)?:$/.test(new URL(url).protocol))
    throw new Error("Adresse de la base invalide.");
  // Même adresse, même pilote et même vérification du certificat racine
  // que le serveur, y compris pour sslmode=verify-full avec sslrootcert.
  const client = createDatabase(url, { max: 1 }).$client;
  try {
    const rapport = await verifierBascule(client, ajouts);
    console.log(JSON.stringify(rapport));
    if (rapport.total) {
      console.error(
        "Bascule suspendue. Vérifiez les demandes, les accords et les reprises Grist dans le mode actuel.",
      );
      return 1;
    }
    return 0;
  } finally {
    await client.end({ timeout: 5 });
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await verifier();
  } catch {
    // Une erreur du pilote peut contenir l'adresse de la base ou des données.
    console.error(
      "Contrôle Grist impossible. Conservez le mode actuel. Vérifiez la base principale, les droits de lecture et les demandes en cours.",
    );
    process.exitCode = 2;
  }
}
