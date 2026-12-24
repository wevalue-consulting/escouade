// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  MAX_REACTION_MESSAGE_ID,
  REACTIONS_DU_COLLEGUE,
  type ReactionDuCollegue,
} from "@openbot/shared/reactions";
import { sql } from "drizzle-orm";
import {
  check,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { channelThreads } from "./core";

/**
 * Escouade (#429, spec 14 §4) : les réactions d'un collègue IA sur les messages de la personne.
 *
 * RANGÉE PAR FIL. Une réaction se pose sur un message du fil de la personne avec le collègue IA
 * (`channel_threads`), que seule cette personne lit. La clé étrangère l'efface avec le fil, donc
 * avec la conversation ou la personne : elle suit l'historique de la conversation. Une conversation
 * supprimée en douceur la garde, comme elle garde son historique.
 *
 * UNE PAR COLLÈGUE IA ET PAR MESSAGE : la clé primaire est le fil, le message et le collègue IA. Une
 * nouvelle réaction remplace l'ancienne, avec son heure.
 *
 * UNE LISTE FIXE (question 4) : la contrainte ne prend que les clés que le collègue IA peut poser
 * (`shared/reactions.ts`). 👀 « Lu » n'est pas ici : il vient de l'état de la file
 * (`queued_messages`), posé par Escouade quand le collègue IA a reçu le message.
 *
 * `message_id` est l'identifiant du message dans la conversation, sans clé étrangère : les messages
 * sont dans l'instantané du fil (`local_threads.messages`), et le message qui a lancé un premier tour
 * n'y est écrit qu'une fois l'exécution commencée (#2012). `agent_id` non plus, comme `local_threads.agent_id` :
 * une réaction reste avec la conversation quand son collègue IA est supprimé.
 */
export const messageReactions = pgTable(
  "message_reactions",
  {
    threadId: text("thread_id")
      .notNull()
      .references(() => channelThreads.threadId, { onDelete: "cascade" }),
    /** L'identifiant du message de la personne dans la conversation. */
    messageId: text("message_id").notNull(),
    /** Le collègue IA qui l'a posée. */
    agentId: text("agent_id").notNull(),
    reaction: text("reaction").$type<ReactionDuCollegue>().notNull(),
    /** Quand elle a été posée, ou remplacée. */
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.threadId, table.messageId, table.agentId] }),
    check(
      "message_reactions_reaction_check",
      sql`${table.reaction} IN (${sql.raw(
        REACTIONS_DU_COLLEGUE.map((reaction) => `'${reaction}'`).join(", "),
      )})`,
    ),
    check(
      "message_reactions_message_id_length_check",
      sql`char_length(${table.messageId}) <= ${sql.raw(String(MAX_REACTION_MESSAGE_ID))}`,
    ),
  ],
);
