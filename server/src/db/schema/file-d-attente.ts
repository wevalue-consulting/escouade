// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  MAX_QUEUED_TEXT,
  type QueuedState,
} from "@openbot/shared/file-d-attente";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { channels, channelThreads, users } from "./core";
import { jsonb } from "./json";

/**
 * Escouade (#427, spec 14 §1) : les messages qu'une personne écrit à son collègue IA pendant qu'il
 * travaille, gardés jusqu'à leur remise.
 *
 * RANGÉE PAR FIL. Chaque membre d'une conversation a son propre fil avec le collègue IA
 * (`channel_threads`) ; une ligne appartient au fil de la personne qui l'a écrite, et seule cette
 * personne en ajoute (`channels/file-d-attente.ts`). `channel_id` et `user_id` répètent ce que le fil
 * dit déjà, pour que la lecture d'une conversation et la vérification du propriétaire n'aient pas de
 * jointure à faire ; les trois clés étrangères effacent la ligne avec le fil, la conversation ou la
 * personne.
 *
 * L'ORDRE EST CELUI D'ARRIVÉE (`arrival`), un compteur que la base donne à chaque ajout, après le
 * verrou du fil : deux envois d'une même personne se rangent dans l'ordre où le serveur les a
 * acceptés, même écrits dans la même milliseconde ou la même microseconde, et même si l'horloge
 * recule. L'heure (`created_at`) ne range pas : elle dit depuis quand un message attend. Un message
 * rendu après un tour échoué garde son numéro, donc sa place devant ceux arrivés depuis.
 *
 * CE QUI RESTE EN BASE. Retirer efface la ligne. Un message pris pour un tour (`sent`) porte
 * l'identifiant du message de l'historique qui le transporte (`message_id`) ; sa ligne s'efface
 * quand ce tour a réussi, ou quand le balayage trouve ce message dans l'historique. Sinon, la ligne
 * suit l'historique de la conversation : une conversation supprimée en douceur la garde, comme elle
 * garde son historique.
 *
 * Les pièces jointes restent des lignes de `attachments`, déposées (`attached_at` vide) jusqu'à
 * l'envoi : `attachment_ids` les nomme, dans l'ordre où la personne les a jointes.
 */
export const queuedMessages = pgTable(
  "queued_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** L'ordre d'arrivée, croissant, donné par la base à l'ajout. Seul à ranger la file. */
    arrival: bigint("arrival", { mode: "number" }).generatedAlwaysAsIdentity(),
    threadId: text("thread_id")
      .notNull()
      .references(() => channelThreads.threadId, { onDelete: "cascade" }),
    channelId: text("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Les mots, tels que la personne les a tapés. Vide pour une pièce jointe seule. */
    text: text("text").notNull().default(""),
    /** Les compétences choisies avec `/`, par leur commande. */
    commandIds: jsonb("command_ids").$type<string[]>().notNull().default([]),
    /** Les pièces jointes déposées, par leur identifiant dans `attachments`. */
    attachmentIds: jsonb("attachment_ids")
      .$type<string[]>()
      .notNull()
      .default([]),
    state: text("state").$type<QueuedState>().notNull().default("pending"),
    /** L'identifiant de la prise, également celui du message pour un tour ordinaire. */
    messageId: text("message_id"),
    /** Identifiant de la réponse dans le fil, celui de la prise sur le serveur ou de la question dans l'onglet. */
    answerMessageId: text("answer_message_id"),
    /** Quand il a été pris pour un tour. */
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    /**
     * Combien de tours lancés par le serveur l'ont porté sans aboutir. Au-delà de
     * `SERVER_DRAIN_ATTEMPTS`, le serveur ne le reprend plus : il attend l'onglet de la personne.
     */
    serverAttempts: integer("server_attempts").notNull().default(0),
    /** Une réponse a été tentée pour cette prise. Après restitution, seule la personne peut la renvoyer. */
    requiresConfirmation: boolean("requires_confirmation")
      .notNull()
      .default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    // La file d'un fil, dans l'ordre : chaque lecture, chaque prise et le compte de la limite.
    index("queued_messages_thread_idx").on(table.threadId, table.arrival),
    // Les suppressions en cascade de la conversation et de la personne.
    index("queued_messages_channel_idx").on(table.channelId),
    index("queued_messages_user_idx").on(table.userId),
    check(
      "queued_messages_state_check",
      sql`${table.state} IN ('pending', 'read', 'sent')`,
    ),
    // Un message pris porte le message qui le transporte ; un message en attente n'en porte pas.
    check(
      "queued_messages_sent_check",
      sql`(${table.state} = 'pending') = (${table.messageId} IS NULL)`,
    ),
    check(
      "queued_messages_text_length_check",
      sql`char_length(${table.text}) <= ${sql.raw(String(MAX_QUEUED_TEXT))}`,
    ),
  ],
);
