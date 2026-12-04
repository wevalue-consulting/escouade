// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./core";
import { jsonb } from "./json";
import { localThreads } from "./threads";

/**
 * L'apprentissage d'Escouade : des compétences proposées à chaque personne à partir de ses propres
 * conversations terminées, partagées à l'équipe seulement après la validation d'un admin.
 * Conception : `docs/souverainete/apprentissage.md`.
 *
 * Rien ici ne vient de l'ancien « Automatic Learning » d'OpenBot (tables `learning_*`), qui vivait
 * dans CopilotKit Intelligence et que le retrait d'Intelligence supprime (#31, #32).
 */

const quand = (nom: string) => timestamp(nom, { withTimezone: true });

/**
 * L'interrupteur de chaque personne. Pas de ligne, ou `actif = false` : rien n'est analysé. Coupé par
 * défaut, parce que tirer des méthodes de ses conversations de travail est une finalité nouvelle.
 *
 * `actif_depuis` : seules les conversations actives après cette date sont analysées. Activer ne
 * fouille pas le passé.
 */
export const apprentissageReglages = pgTable("apprentissage_reglages", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  actif: boolean("actif").notNull().default(false),
  actifDepuis: quand("actif_depuis"),
  updatedAt: quand("updated_at").notNull().defaultNow(),
});

export type IssueAnalyse = "proposee" | "rien" | "ecartee" | "echec";

/**
 * Une analyse d'une conversation, dans un état donné (le nombre de messages de la personne qu'elle
 * contenait). Aucun texte de la conversation n'y est gardé : la ligne sert à ne pas analyser deux
 * fois le même état, à compter les plafonds du jour et à lire le coût réel en jetons.
 */
export const apprentissageAnalyses = pgTable(
  "apprentissage_analyses",
  {
    threadId: text("thread_id")
      .notNull()
      .references(() => localThreads.id, { onDelete: "cascade" }),
    messagesPersonne: integer("messages_personne").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    issue: text("issue").$type<IssueAnalyse>().notNull(),
    jetonsEntree: integer("jetons_entree").notNull().default(0),
    jetonsCaches: integer("jetons_caches").notNull().default(0),
    jetonsSortie: integer("jetons_sortie").notNull().default(0),
    createdAt: quand("created_at").notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.threadId, table.messagesPersonne] }),
    index("apprentissage_analyses_personne_idx").on(
      table.userId,
      table.createdAt,
    ),
    index("apprentissage_analyses_jour_idx").on(table.createdAt),
    check(
      "apprentissage_analyses_issue_check",
      sql`${table.issue} IN ('proposee', 'rien', 'ecartee', 'echec')`,
    ),
  ],
);

export type StatutProposition =
  | "en_attente"
  | "acceptee"
  | "refusee"
  | "expiree";

/**
 * Une compétence proposée à une personne. Elle n'est lue que pour cette personne, jamais d'après un
 * identifiant passé en paramètre, et aucun admin n'y a accès.
 *
 * Le texte est effacé 30 jours après la décision ; l'empreinte reste, pour que le serveur ne
 * repropose pas ce qui a été refusé.
 */
export const apprentissagePropositions = pgTable(
  "apprentissage_propositions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** La conversation d'origine, montrée à la personne seule. */
    threadId: text("thread_id").references(() => localThreads.id, {
      onDelete: "set null",
    }),
    titre: text("titre"),
    resume: text("resume"),
    consignes: text("consignes"),
    commande: text("commande"),
    empreinte: text("empreinte").notNull(),
    statut: text("statut")
      .$type<StatutProposition>()
      .notNull()
      .default("en_attente"),
    /** La compétence née de l'acceptation. */
    skillSlug: text("skill_slug"),
    createdAt: quand("created_at").notNull().defaultNow(),
    decidedAt: quand("decided_at"),
  },
  (table) => [
    index("apprentissage_propositions_personne_idx").on(
      table.userId,
      table.statut,
    ),
    index("apprentissage_propositions_empreinte_idx").on(
      table.userId,
      table.empreinte,
    ),
    check(
      "apprentissage_propositions_statut_check",
      sql`${table.statut} IN ('en_attente', 'acceptee', 'refusee', 'expiree')`,
    ),
  ],
);

export type StatutPartage = "demandee" | "validee" | "refusee" | "retiree";

/** Ce que la relecture locale a relevé dans un texte à partager. */
export type AlertePartage = { genre: string; extrait: string };

/**
 * Une demande de partage d'une compétence personnelle. Le texte est figé au moment de la demande :
 * ce qui est partagé est exactement ce que l'admin valide, jamais ce que la personne a modifié
 * ensuite. L'admin ne voit que ce texte, les alertes, qui demande et quand.
 */
export const apprentissagePartages = pgTable(
  "apprentissage_partages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    skillSlug: text("skill_slug").notNull(),
    demandeurId: text("demandeur_id").references(() => users.id, {
      onDelete: "set null",
    }),
    titre: text("titre").notNull(),
    resume: text("resume").notNull(),
    consignes: text("consignes").notNull(),
    alertes: jsonb("alertes").$type<AlertePartage[]>().notNull().default([]),
    statut: text("statut").$type<StatutPartage>().notNull().default("demandee"),
    adminId: text("admin_id").references(() => users.id, {
      onDelete: "set null",
    }),
    motif: text("motif"),
    createdAt: quand("created_at").notNull().defaultNow(),
    decidedAt: quand("decided_at"),
  },
  (table) => [
    // Une seule demande ouverte par compétence.
    uniqueIndex("apprentissage_partages_ouverte_idx")
      .on(table.skillSlug)
      .where(sql`${table.statut} = 'demandee'`),
    index("apprentissage_partages_statut_idx").on(
      table.statut,
      table.createdAt,
    ),
    index("apprentissage_partages_demandeur_idx").on(table.demandeurId),
    check(
      "apprentissage_partages_statut_check",
      sql`${table.statut} IN ('demandee', 'validee', 'refusee', 'retiree')`,
    ),
  ],
);
