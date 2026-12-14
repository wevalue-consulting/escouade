// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { TransactionSQL } from "bun";
import type { Database } from "../db/client";
import {
  MESSAGE_SERVEUR_DEJA_LANCE,
  VERROU_INSTANCE,
} from "../verrou-instance";

// #1137 : les anciennes cartes ne portent pas toujours leur organisation.
// Compter dans PostgreSQL, sans sortir de la base les demandes, leur contenu,
// leur propriétaire ni les résultats. Même vérification dans les deux sens.
export async function compterCartesGrist(tx: TransactionSQL) {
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
}

type Mode = "instance" | "services";

export const CONTROLE_IMPOSSIBLE =
  "Contrôle Grist impossible. Gardez les traitements arrêtés. Vérifiez la base principale, les droits et les cartes illisibles avec verifier-bascule-grist.ts (docs/grist.md).";

// Le serveur tient déjà le verrou d’instance avant de lancer les reprises. La
// confirmation est réservée à l'exploitant et ne remplace jamais un mode connu.
export async function controlerModeGrist(
  client: Database["$client"],
  mode: Mode,
  operation: "demarrage" | "confirmation",
): Promise<string | null> {
  return client.begin(async (tx) => {
    await tx`set local statement_timeout = '15s'`;
    await tx`set local row_security = off`;
    if (operation === "confirmation") {
      // Même verrou que le serveur, libéré avec la transaction de la commande.
      const [verrou] = await tx`
        select pg_try_advisory_xact_lock(${VERROU_INSTANCE.cle1}::int4, ${VERROU_INSTANCE.cle2}::int4) as pris
      `;
      if (verrou?.pris !== true) return MESSAGE_SERVEUR_DEJA_LANCE;
    }
    // Comparaison exacte en base, y compris le type JSON. Ne pas prendre
    // un marqueur illisible ou masqué pour une première installation.
    const [ligne] = await tx`
      select case
        when value = '{"mode":"instance"}'::jsonb then 'instance'
        when value = '{"mode":"services"}'::jsonb then 'services'
      end as mode
      from enterprise_settings where key = 'grist_approval_mode' for update
    `;
    if (ligne) {
      if (!ligne.mode)
        return "Mode Grist enregistré illisible. Gardez les traitements arrêtés et vérifiez la sauvegarde de la base avec l’exploitant (docs/grist.md).";
      if (operation === "confirmation")
        return "Mode Grist déjà enregistré. La confirmation ne permet pas de changer de mode.";
      if (ligne.mode === mode) return null;
    }

    // Fermer aussi la fenêtre entre le décompte et son enregistrement.
    await tx`lock table approval_requests, work_items in share mode`;
    const { total } = await compterCartesGrist(tx);
    if (operation === "confirmation") {
      if (!total)
        return "Aucune carte Grist à traiter. Démarrez normalement sans confirmation.";
    } else if (total) {
      return ligne
        ? "Bascule Grist suspendue. Examinez les cartes dans le mode d’origine avant toute reprise (verifier-bascule-grist.ts, docs/grist.md)."
        : "Cartes Grist en cours. Avant toute reprise, confirmez une seule fois le mode d’origine avec confirmer-mode-grist.ts (docs/grist.md).";
    }

    const valeur = { mode };
    const [enregistrement] = ligne
      ? await tx`update enterprise_settings set value = ${valeur}, updated_at = now()
          where key = 'grist_approval_mode' returning value`
      : await tx`insert into enterprise_settings (key, value)
          values ('grist_approval_mode', ${valeur}) returning value`;
    if (enregistrement?.value?.mode !== mode)
      throw new Error(CONTROLE_IMPOSSIBLE);
    return null;
  });
}
