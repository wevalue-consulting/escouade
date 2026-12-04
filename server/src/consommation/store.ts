// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { and, desc, eq, gt, sql } from "drizzle-orm";
import type { Database } from "../db/client";
import { agents, consommationJetons } from "../db/schema";

/** Une ligne à écrire : une exécution, sur un modèle, ou d'usage inconnu. */
export type LigneConsommation = {
  userId: string;
  agentId: string;
  threadId: string | null;
  runId: string | null;
  mesure: "mesure" | "inconnu";
  fournisseur: string | null;
  modele: string | null;
  jetonsEntree: number | null;
  jetonsSortie: number | null;
};

export async function enregistrerExecution(
  database: Database,
  lignes: readonly LigneConsommation[],
): Promise<void> {
  if (lignes.length === 0) return;
  await database.insert(consommationJetons).values([...lignes]);
}

/** Entrée et sortie d'une personne depuis cette date. Un usage inconnu compte zéro. */
export async function jetonsDepuis(
  database: Database,
  userId: string,
  depuis: Date,
): Promise<number> {
  const [ligne] = await database
    .select({
      // En bigint avant l'addition : deux colonnes integer s'additionnent en integer, qui déborde.
      total: sql<string>`coalesce(sum(coalesce(${consommationJetons.jetonsEntree}, 0)::bigint + coalesce(${consommationJetons.jetonsSortie}, 0)::bigint), 0)`,
    })
    .from(consommationJetons)
    .where(
      and(
        eq(consommationJetons.userId, userId),
        gt(consommationJetons.createdAt, depuis),
      ),
    );
  return Number(ligne?.total ?? 0);
}

/**
 * Si Escouade mesure les jetons de ce collègue IA : un collègue IA intégré tourne ici, sur le modèle
 * du déploiement, et chaque pas rend son usage. Un collègue IA sur un agent externe choisit son
 * modèle et ne rend son usage que s'il le veut. Un collègue IA inconnu n'est pas mesuré.
 */
export async function estMesure(
  database: Database,
  agentId: string,
): Promise<boolean> {
  const [ligne] = await database
    .select({ type: agents.type })
    .from(agents)
    .where(eq(agents.id, agentId))
    .limit(1);
  return ligne?.type === "built_in";
}

export type Totaux = {
  executions: number;
  /** Exécutions dont l'usage est inconnu, comptées zéro. */
  inconnues: number;
  jetonsEntree: number;
  jetonsSortie: number;
};

/** Tout le déploiement depuis cette date, sans rien par personne. */
export async function totauxDepuis(
  database: Database,
  depuis: Date,
): Promise<Totaux> {
  const [ligne] = await database
    .select({
      executions: sql<number>`count(distinct coalesce(${consommationJetons.runId}, ${consommationJetons.id}::text))::int`,
      inconnues: sql<number>`count(*) filter (where ${consommationJetons.mesure} = 'inconnu')::int`,
      jetonsEntree: sql<string>`coalesce(sum(${consommationJetons.jetonsEntree}), 0)`,
      jetonsSortie: sql<string>`coalesce(sum(${consommationJetons.jetonsSortie}), 0)`,
    })
    .from(consommationJetons)
    .where(gt(consommationJetons.createdAt, depuis));
  return {
    executions: ligne?.executions ?? 0,
    inconnues: ligne?.inconnues ?? 0,
    jetonsEntree: Number(ligne?.jetonsEntree ?? 0),
    jetonsSortie: Number(ligne?.jetonsSortie ?? 0),
  };
}

/**
 * Le total de chaque personne depuis cette date, du plus gros au plus petit, sans dire qui : de quoi
 * régler un plafond (la plus forte consommation, combien l'atteignent) sans montrer qui consomme quoi.
 */
export async function totauxParPersonne(
  database: Database,
  depuis: Date,
): Promise<number[]> {
  const total = sql<string>`sum(coalesce(${consommationJetons.jetonsEntree}, 0)::bigint + coalesce(${consommationJetons.jetonsSortie}, 0)::bigint)`;
  const lignes = await database
    .select({ total })
    .from(consommationJetons)
    .where(gt(consommationJetons.createdAt, depuis))
    .groupBy(consommationJetons.userId)
    .orderBy(desc(total));
  return lignes.map((ligne) => Number(ligne.total));
}
