-- Le rappel par sens des mémoires personnelles (#8). Additive : rien n'est réécrit ni repris.
--
-- `vector` revient. `0010_drop_the_document_index.sql` l'avait retirée quand plus rien ne s'en
-- servait. IF NOT EXISTS : une base où elle est restée (un exploitant qui l'a gardée) passe sans
-- erreur. Comme dans `0000_schema.sql`, le rôle de DATABASE_URL doit pouvoir la créer
-- (docs/deployment.md) ; elle n'est pas « trusted », donc un superutilisateur, ou le rôle
-- équivalent d'une base gérée. Sinon, un administrateur crée `vector` avant la mise à jour, et la
-- migration passe : l'extension existe déjà.
--
-- Sûre sur une instance qui a déjà des mémoires :
-- - les deux colonnes sont vides, sans défaut : un changement du catalogue, aucune ligne réécrite ;
-- - l'index se construit sur une colonne vide (HNSW ne range pas les NULL) : il est fait en un
--   instant, et le verrou qu'il prend sur la table ne dure pas plus ;
-- - les mémoires existantes reçoivent leur vecteur après le démarrage, par le rattrapage du serveur
--   (`server/src/memory/rappel-par-sens.ts`), qui ne bloque pas le démarrage.
--
-- HNSW plutôt qu'ivfflat : ivfflat apprend ses listes sur les lignes présentes à sa construction,
-- ici aucune, et son nombre de listes se règle sur un nombre de lignes qui change ; HNSW se remplit
-- ligne à ligne, sans apprentissage, et rend de meilleurs voisins à vitesse égale.
CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint
ALTER TABLE "personal_memories" ADD COLUMN "embedding" vector(1024);--> statement-breakpoint
ALTER TABLE "personal_memories" ADD COLUMN "embedding_model" text;--> statement-breakpoint
CREATE INDEX "personal_memories_embedding_idx" ON "personal_memories" USING hnsw ("embedding" vector_cosine_ops);
