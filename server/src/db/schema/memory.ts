import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  vector,
} from "drizzle-orm/pg-core";
import type { MemoryRecord, MemorySource } from "../../memory/types";
import { agents, users } from "./core";
import { jsonb } from "./json";

/**
 * Escouade (#8) : la dimension des vecteurs du rappel par sens, celle de `bge-m3`, le modèle
 * d'embeddings d'Albert (`openweight-embeddings`, 1024 dimensions). Un modèle d'une autre dimension
 * est refusé à l'écriture (`memory/embeddings.ts`) : la mémoire garde alors le rappel par mots.
 */
export const EMBEDDING_DIMENSIONS = 1024;

export const memorySources = pgTable(
  "memory_sources",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    toolRef: text("tool_ref").notNull(),
    title: text("title").notNull(),
    args: jsonb("args").$type<Record<string, unknown>>().notNull().default({}),
    enabled: boolean("enabled").notNull().default(true),
    syncStatus: text("sync_status")
      .$type<MemorySource["syncStatus"]>()
      .notNull()
      .default("idle"),
    syncError: text("sync_error"),
    lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
    nextSyncAt: timestamp("next_sync_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("memory_sources_owner_idx").on(table.ownerUserId),
    index("memory_sources_due_idx").on(table.enabled, table.nextSyncAt),
  ],
);
export const personalMemories = pgTable(
  "personal_memories",
  {
    id: text("id").primaryKey(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sourceId: text("source_id").references(() => memorySources.id, {
      onDelete: "cascade",
    }),
    externalId: text("external_id"),
    importDigest: text("import_digest"),
    /** Organisations Grist qui ont fourni le texte importé. Une ancienne ligne peut être sans preuve. */
    gristOrganizations: text("grist_organizations").array(),
    content: text("content").notNull(),
    provenance: text("provenance").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    reviewState: text("review_state")
      .$type<MemoryRecord["reviewState"]>()
      .notNull()
      .default("unreviewed"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /**
     * Who formed it: the person, a source import, or a Bot that observed it. A Bot-formed memory is
     * delivered only to the Bot that formed it, and only while that Bot still holds the app it
     * was read from (`source_ref`), so revoking the app withdraws the memory with it.
     */
    formedBy: text("formed_by")
      .$type<MemoryRecord["formedBy"]>()
      .notNull()
      .default("person"),
    formedByAgentId: text("formed_by_agent_id").references(() => agents.id, {
      onDelete: "cascade",
    }),
    sourceApp: text("source_app"),
    sourceRef: text("source_ref"),
    sourceLink: text("source_link"),
    /**
     * Escouade (#629) : les services du tour où un collègue IA a observé ce fait. Le fait n'est
     * rendu que tant que la personne est de chacun d'eux. Une liste vide : un tour sans service.
     * NULL : un fait formé sans services déclarés, ou avant cette colonne ; une instance à services
     * ne le rend pas.
     */
    turnServices: text("turn_services").array(),
    /**
     * Escouade (#8) : le vecteur du texte de la mémoire, calculé par le modèle d'embeddings du
     * fournisseur des modèles (Albert), et le nom de ce modèle. NULL tant qu'il n'est pas calculé,
     * et remis à NULL quand le texte change ou que la mémoire est oubliée : le rattrapage
     * (`memory/embeddings.ts`) le calcule de nouveau. Le rappel par sens ne compare que des vecteurs
     * du modèle configuré ; un vecteur d'un autre modèle est recalculé.
     */
    embedding: vector("embedding", { dimensions: EMBEDDING_DIMENSIONS }),
    embeddingModel: text("embedding_model"),
    observedAt: timestamp("observed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("personal_memories_owner_idx").on(table.ownerUserId, table.enabled),
    index("personal_memories_formed_idx").on(
      table.ownerUserId,
      table.formedByAgentId,
    ),
    uniqueIndex("personal_memories_import_idx").on(
      table.sourceId,
      table.externalId,
    ),
    // One Bot-formed fact per person, Bot and content: two runs forming the same fact at once store
    // it once, which a read-then-insert cannot promise. Per Bot, because each Bot recalls only
    // what it formed.
    uniqueIndex("personal_memories_formed_digest_per_bot_idx")
      .on(table.ownerUserId, table.formedByAgentId, table.importDigest)
      .where(sql`${table.formedBy} = 'bot'`),
    // Escouade (#8) : le rappel par sens, à la distance cosinus. HNSW plutôt qu'ivfflat : il n'a
    // pas d'apprentissage, se remplit ligne à ligne et sert dès la première mémoire.
    index("personal_memories_embedding_idx").using(
      "hnsw",
      table.embedding.op("vector_cosine_ops"),
    ),
  ],
);
