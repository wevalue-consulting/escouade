// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import postgres, { type Sql } from "postgres";

// #1137 : les anciennes cartes ne portent pas toujours leur organisation.
// Compter dans PostgreSQL, sans sortir de la base les demandes, leur contenu,
// leur propriétaire ni les résultats. Même vérification dans les deux sens.
export async function verifierBascule(client: Sql) {
  return client.begin("read only", async (tx) => {
    await tx`set local statement_timeout = '15s'`;
    // Si une politique de sécurité filtre les lignes pour ce rôle, PostgreSQL
    // doit refuser le SELECT. Ce réglage ne donne aucun droit supplémentaire.
    await tx`set local row_security = off`;
    const [resultat] = await tx`
      with reprises as (
        select key, payload->>'approvalId' as demande
        from work_items where kind = 'approval.resume' and finished_at is null
      ), cartes as (
        select a.status, a.result is not null as recu,
               case when jsonb_typeof(a.action->'toolRef') = 'string'
                    then nullif(btrim(a.action->>'toolRef'), '') end as outil,
               r.id is not null as reprise
        from approval_requests a
        left join (
          -- La file est indexée par la clé, la reprise lit le contenu.
          -- Compter une seule fois la carte, même en cas de divergence.
          select key as id from reprises union select demande from reprises
        ) r on r.id = a.id
        where a.status not in ('completed','denied') or r.id is not null
      )
      select pg_is_in_recovery() as replique,
             count(*) filter (where outil is null)::int as illisibles,
             count(*)::int as total,
             count(*) filter (where status = 'pending')::int as attentes,
             count(*) filter (where status = 'approved')::int as accords,
             count(*) filter (where status = 'consumed' and not recu)::int as sans_recu,
             count(*) filter (where recu)::int as avec_recu,
             count(*) filter (where reprise)::int as reprises
      from cartes
      where outil in ('grist/update_records','grist/add_records') or outil is null
    `;
    if (
      resultat?.replique !== false ||
      resultat.illisibles !== 0 ||
      !Number.isInteger(resultat.total)
    )
      throw new Error("Lecture complète de la base principale impossible.");
    return {
      total: Number(resultat.total),
      attentes: Number(resultat.attentes),
      accords: Number(resultat.accords),
      sansRecu: Number(resultat.sans_recu),
      avecRecu: Number(resultat.avec_recu),
      reprises: Number(resultat.reprises),
    };
  });
}

async function verifier() {
  const url = process.env.DATABASE_URL?.trim();
  if (!url || process.argv.length !== 2)
    throw new Error("Configuration invalide.");
  // Sans base explicite, le pilote pourrait se rabattre sur une autre base.
  const adresse = new URL(url);
  const database = decodeURIComponent(adresse.pathname.slice(1));
  if (
    !/^postgres(ql)?:$/.test(adresse.protocol) ||
    !adresse.hostname ||
    !database ||
    adresse.port === "0"
  )
    throw new Error("Adresse de la base invalide.");
  const client = postgres(url, {
    database,
    port: Number(adresse.port || 5432),
    max: 1,
    connect_timeout: 5,
    onnotice: () => {},
  });
  try {
    const rapport = await verifierBascule(client);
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
