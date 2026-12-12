// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * Les jetons consommés par chaque exécution d'un collègue IA (#69) : ce que lit le budget par
 * personne, et ce qu'Administration, Fournisseurs, montre.
 *
 * Une ligne par exécution et par modèle qui l'a servie : une exécution sur un seul modèle, le cas
 * courant, fait une ligne. Une exécution dont l'usage est inconnu (un collègue IA distant qui ne le
 * rend pas, une exécution coupée avant tout pas mesuré) fait une ligne sans modèle ni jetons :
 * `jetons_entree` et `jetons_sortie` vides, jamais zéro, pour que « inconnu » ne se lise pas « gratuit ».
 *
 * À part de `model_usage`, qui garde la décision de la liste des modèles autorisés au moment où le
 * tour est admis (et les tours refusés, qui n'ont rien consommé). Les jetons ne sont connus qu'à la
 * fin de l'exécution, et ailleurs : un second écrivain de la même ligne se croiserait avec celui de
 * la porte HTTP.
 *
 * Pas de clé étrangère vers `users`, comme `model_usage` : un relevé de coût survit à la fiche.
 * La chaîne (racine de la consultation, spec 01, #83) n'a pas encore d'identifiant : sa colonne
 * viendra avec lui.
 */
export const consommationJetons = pgTable(
  "consommation_jetons",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** La personne pour qui le tour a tourné : celle du navigateur, ou le propriétaire du tour. */
    userId: text("user_id").notNull(),
    agentId: text("agent_id").notNull(),
    threadId: text("thread_id"),
    runId: text("run_id"),
    /** `mesure` : le modèle a rendu ses jetons. `inconnu` : rien de mesuré. */
    mesure: text("mesure").$type<"mesure" | "inconnu">().notNull(),
    fournisseur: text("fournisseur"),
    modele: text("modele"),
    jetonsEntree: integer("jetons_entree"),
    jetonsSortie: integer("jetons_sortie"),
    /** #1186. NULL sur les anciennes lignes, qui ne prouvent pas la couverture de chaque pas. */
    mesurePartielle: boolean("mesure_partielle"),
    /** Déjà compris dans les jetons d'entrée ou de sortie. */
    jetonsCacheLu: integer("jetons_cache_lu"),
    jetonsCacheEcrit: integer("jetons_cache_ecrit"),
    jetonsRaisonnement: integer("jetons_raisonnement"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // Le budget : la somme d'une personne sur les dernières 24 heures.
    index("consommation_jetons_personne_idx").on(table.userId, table.createdAt),
    index("consommation_jetons_created_idx").on(table.createdAt),
    check(
      "consommation_jetons_mesure_check",
      sql`${table.mesure} IN ('mesure', 'inconnu')`,
    ),
    check(
      "consommation_jetons_positifs_check",
      sql`coalesce(${table.jetonsEntree}, 0) >= 0 AND coalesce(${table.jetonsSortie}, 0) >= 0`,
    ),
  ],
);
