// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { SOUS_FIL_PROP } from "@openbot/shared/chaine";
import { type Column, type SQL, sql } from "drizzle-orm";
import {
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { jsonb } from "./json";

/**
 * Escouade (#202) : le fil parent que nomme le lien d'un run de sous-agent ou de consultation
 * (`forwardedProps.escouadeSousFil.parent` de son `RUN_STARTED`), en texte, ou `NULL`.
 *
 * La même expression sert à l'index `local_thread_runs_sous_fil_parent_idx` et à la requête de la
 * purge (`channels/subthreads.ts`) : Postgres ne prend l'index que si la requête la reprend telle
 * quelle. Le chemin est une constante du module, jamais une valeur reçue.
 */
export function parentDuSousFil(events: Column): SQL {
  return sql`(jsonb_path_query_first(${events}, ${sql.raw(
    `'$[*] ? (@.type == "RUN_STARTED").input.forwardedProps.${SOUS_FIL_PROP}.parent'`,
  )}) #>> '{}')`;
}

/**
 * Les conversations, conservées dans la base du déploiement (fork souverain, lot 2).
 *
 * Remplace le stockage des threads par CopilotKit Intelligence : ce que le runner local
 * (`runtime/postgres-agent-runner.ts`) tient en mémoire est écrit ici à la fin de chaque run et
 * relu au démarrage, de sorte qu'aucune conversation ne quitte le déploiement et qu'un redémarrage
 * n'en perd aucune.
 *
 * `owner_id` est l'identité que le runtime attribue au thread (l'utilisateur résolu par
 * `identifyUser`, ou le propriétaire serveur pour un thread créé par le serveur). Pas de clé
 * étrangère vers `users` : le propriétaire serveur n'est pas une personne.
 */
export const localThreads = pgTable(
  "local_threads",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id").notNull(),
    agentId: text("agent_id").notNull(),
    /** Dernier instantané non vide des messages du thread. */
    messages: jsonb("messages").$type<unknown[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("local_threads_owner_idx").on(table.ownerId),
    // Escouade (#202) : le démarrage relit les conversations les plus récentes (`hydrate`).
    index("local_threads_updated_idx").on(table.updatedAt),
  ],
);

/**
 * Un run terminé d'un thread : ses événements AG-UI compactés, dans l'ordre. Escouade (#2012) : ou la
 * marque d'un tour commencé, que sa fin efface (`runtime/tour-commence.ts`).
 */
export const localThreadRuns = pgTable(
  "local_thread_runs",
  {
    threadId: text("thread_id")
      .notNull()
      .references(() => localThreads.id, { onDelete: "cascade" }),
    runId: text("run_id").notNull(),
    agentId: text("agent_id").notNull(),
    parentRunId: text("parent_run_id"),
    events: jsonb("events").$type<unknown[]>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.threadId, table.runId] }),
    index("local_thread_runs_thread_created_idx").on(
      table.threadId,
      table.createdAt,
    ),
    /*
     * Escouade (#202) : la suppression d'une conversation cherche les fils de sous-agent qui la
     * nomment par leur lien. Partiel : seuls les premiers runs d'un sous-agent y entrent.
     */
    index("local_thread_runs_sous_fil_parent_idx")
      .on(parentDuSousFil(table.events))
      .where(sql`${parentDuSousFil(table.events)} IS NOT NULL`),
  ],
);
