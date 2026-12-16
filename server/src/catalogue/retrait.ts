// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#97, spec 02 §2) : ce que la suppression d'un collègue IA installé depuis le catalogue
 * retire, dans la transaction de cette suppression.
 *
 * La suppression d'un collègue est douce (`softDelete` de `agents/profile-store.ts`) : elle remplit
 * `agent_profiles.deleted_at` et garde la ligne `agents`. La clé étrangère de `catalogue_installs` ne
 * joue donc jamais, et `approval_team_rules.bot_id` n'en est pas une. Sans ce retrait, l'origine
 * resterait, et les règles d'équipe de la fiche resteraient en vigueur sur un identifiant que plus
 * aucun écran ne montre.
 *
 * DANS LA TRANSACTION DE `softDelete`, jamais à côté : le collègue, son origine et ses règles
 * partent ensemble ou pas du tout. Un retrait sur sa propre connexion validerait même si la
 * suppression était annulée.
 *
 * Ici, à part de `installation.ts`, pour que `profile-store.ts` n'importe que la table et la
 * révocation, et rien de l'installation.
 */
import { eq } from "drizzle-orm";
import { revokeTeamRulesWithin } from "../approvals/store";
import type { ApprovalTransaction } from "../approvals/types";
import { catalogueInstalls } from "../db/schema/catalogue";

/**
 * Retire l'origine du collègue `agentId`, s'il vient du catalogue, et révoque les règles d'équipe
 * que l'installation a écrites pour lui (`rule_ids`), avec une ligne au registre au nom de `by`.
 * Ne fait rien pour un autre collègue. Rend les règles révoquées.
 *
 * Escouade (#909, neuvième lot) : supprimer un collègue IA est un geste d'arrêt. La ligne s'écrit au
 * mieux : registre en panne, la suppression et la révocation se font, et la ligne manquée part au
 * journal du serveur (`approval-audit-write-failed`). Avant, le refus défaisait la suppression.
 */
export async function retirerInstallation(
  transaction: ApprovalTransaction,
  agentId: string,
  by: string,
): Promise<string[]> {
  const [ligne] = await transaction
    .delete(catalogueInstalls)
    .where(eq(catalogueInstalls.agentId, agentId))
    .returning({
      ruleIds: catalogueInstalls.ruleIds,
      entryId: catalogueInstalls.entryId,
      installId: catalogueInstalls.installId,
    });
  if (!ligne) return [];
  return revokeTeamRulesWithin(
    transaction,
    by,
    ligne.ruleIds,
    {
      bot: agentId,
      via: "catalogue",
      entry: ligne.entryId,
      install: ligne.installId,
    },
    "au mieux",
  );
}
