// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { channels, channelThreads, users } from "./core";

/** Ce qui est arrivé au résumé : porté en tête du sujet, ou le sujet a commencé sans lui. */
export const SUBJECT_SUMMARY_STATES = ["carried", "absent"] as const;
export type SubjectSummaryState = (typeof SUBJECT_SUMMARY_STATES)[number];

/**
 * Pourquoi le sujet a commencé sans résumé : pas de clé pour le modèle, pas de réponse dans le délai,
 * une erreur du modèle, rien à résumer dans le sujet précédent, ou le plafond de jetons atteint.
 */
export const SUBJECT_SUMMARY_REASONS = [
  "no-key",
  "timeout",
  "error",
  "empty",
  "budget",
] as const;
export type SubjectSummaryReason = (typeof SUBJECT_SUMMARY_REASONS)[number];

/**
 * Escouade (#507, spec 15 §4) : le résumé du sujet précédent, porté en tête d'un nouveau sujet.
 *
 * LA VERSION GARDÉE. Le message du résumé est dans le fil du sujet, comme ses autres messages, mais
 * l'onglet renvoie l'historique à chaque exécution. Le serveur ne s'y fie pas : au début de chaque
 * exécution, il remplace le message du résumé par la version tirée d'ici, retirée ou non, et le
 * remet s'il manque (`channels/resume-sujet.ts`). La phrase du contenu extérieur
 * (`outside_content`) reste jusqu'à la fin du sujet, même après Retirer.
 *
 * UNE LIGNE PAR SUJET (la clé primaire), avec le fil de la personne (`thread_id`, unique) : c'est par
 * lui qu'une exécution la retrouve. Effacée avec le fil, la conversation ou la personne ; une
 * conversation supprimée en douceur la garde, comme elle garde son historique.
 *
 * `source_channel_id` nomme le sujet d'où vient le résumé. Supprimer ce sujet (en douceur) ne touche
 * pas au résumé ; effacé de la base, il ne reste que le résumé, et la colonne se vide.
 *
 * `state = 'absent'` : le sujet a commencé sans résumé, pour `reason`, et l'écran le dit. Pas de texte
 * alors, ni de message dans le fil.
 */
export const subjectSummaries = pgTable(
  "subject_summaries",
  {
    channelId: text("channel_id")
      .primaryKey()
      .references(() => channels.id, { onDelete: "cascade" }),
    threadId: text("thread_id")
      .notNull()
      .unique()
      .references(() => channelThreads.threadId, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Le collègue IA du sujet, sans clé étrangère : le résumé reste avec la conversation. */
    agentId: text("agent_id").notNull(),
    sourceChannelId: text("source_channel_id").references(() => channels.id, {
      onDelete: "set null",
    }),
    state: text("state").$type<SubjectSummaryState>().notNull(),
    reason: text("reason").$type<SubjectSummaryReason>(),
    /** Le résumé, 1 200 caractères au plus. Gardé après Retirer, comme le reste du sujet. */
    text: text("text"),
    /** Le sujet précédent avait lu un contenu extérieur : le message porte la phrase de la règle. */
    outsideContent: boolean("outside_content").notNull().default(false),
    /** Quand la personne a retiré le texte des tours suivants, ou vide. */
    removedAt: timestamp("removed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "subject_summaries_state_check",
      sql`${table.state} IN (${sql.raw(
        SUBJECT_SUMMARY_STATES.map((state) => `'${state}'`).join(", "),
      )})`,
    ),
    check(
      "subject_summaries_reason_check",
      sql`${table.reason} IS NULL OR ${table.reason} IN (${sql.raw(
        SUBJECT_SUMMARY_REASONS.map((reason) => `'${reason}'`).join(", "),
      )})`,
    ),
    // Porté : un texte et pas de raison. Absent : une raison, pas de texte.
    check(
      "subject_summaries_carried_check",
      sql`(${table.state} = 'carried' AND ${table.text} IS NOT NULL AND ${table.reason} IS NULL) OR (${table.state} = 'absent' AND ${table.text} IS NULL AND ${table.reason} IS NOT NULL)`,
    ),
    check(
      "subject_summaries_text_length_check",
      sql`char_length(${table.text}) <= 1200`,
    ),
    // Les clés étrangères sans index propre : l'effacement d'une personne ou d'un sujet source les lit.
    index("subject_summaries_user_idx").on(table.userId),
    index("subject_summaries_source_idx").on(table.sourceChannelId),
  ],
);
