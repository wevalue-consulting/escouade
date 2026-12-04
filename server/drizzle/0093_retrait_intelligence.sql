-- Retire les tables et les colonnes de CopilotKit Intelligence et de Learning (#32).
-- CETTE MIGRATION DÉTRUIT DES DONNÉES. ELLE NE SE DÉFAIT PAS : seule la sauvegarde prise avant le
-- déploiement les rend.
--
-- Ce qui part, et pourquoi plus rien ne le lit :
-- - `learning_settings`, `learning_thread_bindings`, `learning_person_spaces`,
--   `learning_skill_sharing`, `learning_open_skills`, `learning_skill_approvals` : les réglages,
--   espaces, partages et validations de compétences de l'apprentissage automatique (Learning), qui
--   vivait chez Intelligence. Learning est retiré du code (#31) : aucune ligne n'y est plus écrite ni
--   lue. L'apprentissage d'Escouade a ses propres tables (`apprentissage_*`), qui ne changent pas.
-- - `recorder_trajectory_bindings` : à qui appartenait chaque enregistrement du Recorder envoyé à
--   Learning. Le serveur ne l'écrit plus depuis #31 et ne la lit plus depuis #32 (la liste des
--   enregistrements est retirée avec elle). Aucun enregistrement n'y est : ils étaient chez Intelligence.
-- - `personal_memories.intelligence_memory_id` et `intelligence_digest`, avec leur index : l'identifiant
--   et l'empreinte d'une mémoire recopiée chez Intelligence. Plus rien ne recopie depuis #31. La mémoire
--   elle-même (contenu, provenance, relecture, source, collègue IA) reste dans `personal_memories`,
--   dont aucune ligne n'est supprimée.
--
-- `intelligence_channel_mappings` n'est pas supprimée : elle est vivante, et la migration
-- `0092_channel_threads` l'a renommée sans toucher à ses lignes.
--
-- Nommées sans `CASCADE` ni `IF EXISTS`, comme `0010` et `0011`. Sans `CASCADE`, un objet qu'un fork
-- aurait accroché à l'une de ces tables fait échouer la migration en le nommant, au lieu de partir sans
-- le dire. Sans `IF EXISTS`, une base où l'une d'elles manque, ce que les migrations du dépôt ne
-- produisent jamais, fait échouer la migration au lieu de passer sur un état inconnu. Le fichier est une
-- seule transaction : un échec ne laisse rien à moitié supprimé.
DROP TABLE "learning_open_skills";--> statement-breakpoint
DROP TABLE "learning_person_spaces";--> statement-breakpoint
DROP TABLE "learning_settings";--> statement-breakpoint
DROP TABLE "learning_skill_approvals";--> statement-breakpoint
DROP TABLE "learning_skill_sharing";--> statement-breakpoint
DROP TABLE "learning_thread_bindings";--> statement-breakpoint
DROP TABLE "recorder_trajectory_bindings";--> statement-breakpoint
DROP INDEX "personal_memories_intelligence_idx";--> statement-breakpoint
ALTER TABLE "personal_memories" DROP COLUMN "intelligence_memory_id";--> statement-breakpoint
ALTER TABLE "personal_memories" DROP COLUMN "intelligence_digest";
