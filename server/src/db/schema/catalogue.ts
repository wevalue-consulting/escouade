// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { agents, users } from "./core";
import { jsonb } from "./json";

/** Escouade (#901) : le contenu d'une compétence tel qu'une fiche le livre. */
export type CompetenceLivree = {
  title: string;
  summary: string;
  instructions: string;
  /** Les outils qu'elle déclare, `type/outil`. Une déclaration n'accorde rien. */
  tools: string[];
};

/**
 * Escouade (#97, spec 02 §4) : un collègue IA tel qu'une fiche du catalogue le livre, à une
 * version, découpé en parties. La mise à jour (#98) compare ces parties une à une avec la version
 * suivante et avec le collègue tel qu'il est ; l'installation ne fait que les écrire.
 *
 * Ce que la fiche demande, pas ce que l'installation a pu accorder : un outil d'une application
 * absente est dans `tools` et n'a pas de droit. Les règles d'action sont celles de la fiche, sans
 * collègue ; leurs identifiants une fois écrites sont dans `catalogue_installs.rule_ids`.
 */
export type CollegueLivre = {
  name: string;
  title: string;
  roleDescription: string;
  avatarSeed: string;
  /** La couche de la fiche des consignes (`configuration.systemPrompt`, spec 02 §4). */
  systemPrompt: string;
  /** Les compétences de la fiche qu'il reçoit, par leur `slug`. */
  skills: string[];
  /**
   * Escouade (#901) : le contenu de chacune, tel que la fiche le livre à cette version, par `slug`.
   * Absent d'une ligne écrite avant #901 : la mise à jour ne sait alors pas ce qui a été livré.
   */
  skillContents?: Record<string, CompetenceLivree>;
  /** Les outils demandés, `type/outil`, dans l'ordre de la fiche. */
  tools: string[];
  actionRules: {
    toolRef: string;
    effect: string;
    scope: string;
    behaviour: "ask" | "hand_off";
  }[];
  /** Les collègues de la même fiche qu'il peut solliciter, par leur place (`member_key`). */
  canAsk: string[];
};

/**
 * Escouade (#97, spec 02 §2 et §4) : l'origine d'un collègue IA installé depuis le catalogue, une
 * ligne par collègue.
 *
 * L'IDENTIFIANT DU COLLÈGUE NAÎT À L'INSTALLATION (`agent_id`), jamais celui de la fiche : un
 * collègue installé ne peut ni entrer en collision avec un collègue du paquet de l'instance, ni
 * empêcher le serveur de démarrer, et une fiche s'installe plusieurs fois. La fiche, sa place dans
 * la fiche et sa version sont ici, à côté.
 *
 * LA SUPPRESSION D'UN COLLÈGUE EST DOUCE (`softDelete` de `agents/profile-store.ts`) : la ligne
 * `agents` reste, et la clé étrangère ne joue jamais. C'est `softDelete` qui retire cette ligne et
 * révoque les règles de `rule_ids`, dans sa transaction (`catalogue/retrait.ts`). La cascade ne sert
 * qu'à une suppression réelle de la ligne `agents`.
 *
 * `rule_ids` : les règles d'équipe (`approval_team_rules`) que l'installation a écrites pour ce
 * collègue. `bot_id` n'y est pas une clé étrangère : sans cette liste, rien ne les retrouverait de
 * façon sûre. Une mise à jour (#98) ne révoque que celles-là ; une règle qu'un administrateur ajoute
 * ensuite à la main reste à lui.
 *
 * `agents.override` n'est pas réutilisée (spec 02 §4) : son nom ne dit pas ce qu'on y rangerait, et
 * un JSON par collègue ne porte ni la cascade ni le lien entre les collègues d'une même équipe
 * (`install_id`).
 */
export const catalogueInstalls = pgTable(
  "catalogue_installs",
  {
    agentId: text("agent_id")
      .primaryKey()
      .references(() => agents.id, { onDelete: "cascade" }),
    /** Commun aux collègues d'une même installation : une équipe en a plusieurs. */
    installId: uuid("install_id").notNull(),
    /** L'identifiant de la fiche, le nom de son fichier sans `.yaml`. */
    entryId: text("entry_id").notNull(),
    /** Sa place dans la fiche : l'`id` du collègue dans la fiche. */
    memberKey: text("member_key").notNull(),
    /** La version de la fiche installée, puis la dernière appliquée (#98). */
    version: integer("version").notNull(),
    shipped: jsonb("shipped").$type<CollegueLivre>().notNull(),
    ruleIds: text("rule_ids").array().notNull().default([]),
    installedBy: text("installed_by").references(() => users.id, {
      onDelete: "set null",
    }),
    installedAt: timestamp("installed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("catalogue_installs_install_idx").on(table.installId),
    index("catalogue_installs_entry_idx").on(table.entryId),
    check("catalogue_installs_version_check", sql`${table.version} >= 1`),
  ],
);
