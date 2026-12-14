// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { createDatabase, type Database } from "../src/db/client";
import { VERROU_INSTANCE } from "../src/verrou-instance";

// #1155 : une version qui ignore 0109 ou 0110 ne doit reprendre aucune file.
// Ne sortir que des compteurs. Le contenu des messages reste hors de la requête.
export async function verifierRepli(client: Database["$client"], base: string) {
  return client.begin(async (tx) => {
    await tx`set transaction isolation level read committed, read only`;
    await tx`set local statement_timeout = '15s'`;
    await tx`set local row_security = off`;
    const [etat] = await tx`
      select current_database() = ${base}::text as cible,
             pg_is_in_recovery() as replique,
             pg_try_advisory_xact_lock(${VERROU_INSTANCE.cle1}::int4, ${VERROU_INSTANCE.cle2}::int4) as arret
    `;
    if (etat?.cible !== true || etat.replique !== false || etat.arret !== true)
      throw new Error("Arrêt sur la base principale non vérifié.");

    // Une écriture non validée est invisible au décompte. Vérifier les verrous
    // avant sa prise d'instantané, y compris les transactions préparées (pid nul).
    // L'exploitant maintient tous les producteurs arrêtés jusqu'au redémarrage.
    const [activite] = await tx`
      select exists (
        select from pg_locks
        where database = (select oid from pg_database where datname = current_database())
          and relation in ('queued_messages'::regclass, 'channel_threads'::regclass)
          and mode <> 'AccessShareLock'
      ) as en_cours
    `;
    if (activite?.en_cours !== false)
      throw new Error("Transaction en cours sur la file ou les fils.");

    const [rapport] = await tx`
      select count(*)::int as total,
             count(*) filter (where requires_confirmation)::int as confirmations,
             count(answer_message_id)::int as correspondances,
             (select count(*)::int from channel_threads where working_until > now()) as actifs
      from queued_messages
    `;
    if (
      ![
        rapport?.total,
        rapport?.confirmations,
        rapport?.correspondances,
        rapport?.actifs,
      ].every(Number.isInteger)
    )
      throw new Error("Décompte impossible.");
    return {
      total: Number(rapport.total),
      confirmations: Number(rapport.confirmations),
      correspondances: Number(rapport.correspondances),
      actifs: Number(rapport.actifs),
    };
  });
}

async function verifier() {
  const url = process.env.DATABASE_URL?.trim();
  if (!url || process.argv.length !== 2)
    throw new Error("Configuration invalide.");
  const cible = new URL(url);
  if (!/^postgres(ql)?:$/.test(cible.protocol))
    throw new Error("Adresse invalide.");
  const client = createDatabase(url, { max: 1 }).$client;
  try {
    return await verifierRepli(
      client,
      decodeURIComponent(cible.pathname.slice(1)),
    );
  } finally {
    await client.end({ timeout: 5 });
  }
}

if (import.meta.main) {
  try {
    const rapport = await verifier();
    console.log(JSON.stringify(rapport));
    if (rapport.total || rapport.actifs) {
      console.error(
        "Repli suspendu. Conservez une version qui gère les confirmations et les réponses en file.",
      );
      process.exitCode = 1;
    }
  } catch {
    // Une erreur de connexion peut contenir des secrets.
    console.error(
      "Contrôle impossible. Suspendez le repli. Vérifiez l’arrêt des traitements, la base principale, le schéma et les droits de lecture.",
    );
    process.exitCode = 2;
  }
}
