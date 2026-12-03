// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { jsonb } from "./json";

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
  (table) => [index("local_threads_owner_idx").on(table.ownerId)],
);

/** Un run terminé d'un thread : ses événements AG-UI compactés, dans l'ordre. */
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
  ],
);
