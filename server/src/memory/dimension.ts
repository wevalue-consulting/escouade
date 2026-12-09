// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#8) : la dimension des vecteurs du rappel par sens, celle de `bge-m3`, le modèle
 * d'embeddings d'Albert (`openweight-embeddings`, 1024 dimensions). La colonne
 * `personal_memories.embedding` la porte (`db/schema/memory.ts`). Un modèle d'une autre dimension est
 * refusé à la lecture de sa réponse (`rappel-par-sens.ts`) : la mémoire garde alors le rappel par
 * mots.
 *
 * Hors du module du schéma : tout ce qu'il exporte est lu comme une table (`schema.test.ts`).
 */
export const EMBEDDING_DIMENSIONS = 1024;
