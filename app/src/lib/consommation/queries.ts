// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { queryOptions } from "@tanstack/react-query";
import { client } from "@/lib/client";
import { t } from "@/lib/i18n";

/**
 * La consommation de jetons du déploiement, pour l'administrateur (#69). Rien par personne : des
 * totaux, la plus forte consommation d'une personne et le nombre de personnes au plafond.
 */
type Totaux = {
  executions: number;
  /** Exécutions dont l'usage est inconnu, comptées zéro. */
  inconnues: number;
  partielles: number;
  jetonsEntree: number;
  jetonsSortie: number;
};

export type ConsommationJetons = {
  /** Jetons par personne sur 24 heures glissantes ; `null` : aucun plafond. */
  plafondJournalier: number | null;
  usageInconnu: "autoriser" | "refuser";
  jour: Totaux & { personnes: number; plusForte: number; auPlafond: number };
  mois: Totaux;
};

export const consommationKeys = {
  all: ["consommation"] as const,
  admin: () => ["consommation", "admin"] as const,
};

export function consommationJetonsQueryOptions() {
  return queryOptions({
    queryKey: consommationKeys.admin(),
    queryFn: async (): Promise<ConsommationJetons> =>
      (
        await client("/api/admin/consommation", {
          fallback: t(
            "Impossible de charger la consommation de jetons.",
            "Couldn't load token usage.",
          ),
        })
      ).json(),
  });
}
