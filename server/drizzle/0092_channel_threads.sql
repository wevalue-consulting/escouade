-- Renomme `intelligence_channel_mappings` en `channel_threads`. AUCUNE LIGNE N'EST TOUCHÉE.
--
-- La table est vivante : c'est le lien entre une conversation et le fil de chacun de ses membres, avec
-- le modèle que chacun y a choisi (`model_selection`). Son nom venait du mode CopilotKit Intelligence,
-- retiré d'Escouade (#9, #31) ; seul le nom change (#32). Un renommage garde les lignes, les clés et
-- les index tels quels : PostgreSQL ne recopie rien.
--
-- La clé primaire, les deux clés étrangères et l'index unique sont renommés avec elle, pour que la
-- base porte les noms que le schéma Drizzle donne : une migration qui viendrait les retirer par leur
-- nom les trouverait. Renommer la clé primaire renomme aussi l'index qui la porte.
--
-- Retour arrière : une image d'avant cette migration cherche `intelligence_channel_mappings` et ne la
-- trouve plus. Revenir à cette image demande de restaurer la sauvegarde prise avant le déploiement.
ALTER TABLE "intelligence_channel_mappings" RENAME TO "channel_threads";--> statement-breakpoint
ALTER TABLE "channel_threads" RENAME CONSTRAINT "intelligence_channel_mappings_user_id_channel_id_pk" TO "channel_threads_user_id_channel_id_pk";--> statement-breakpoint
ALTER TABLE "channel_threads" RENAME CONSTRAINT "intelligence_channel_mappings_user_id_users_id_fk" TO "channel_threads_user_id_users_id_fk";--> statement-breakpoint
ALTER TABLE "channel_threads" RENAME CONSTRAINT "intelligence_channel_mappings_channel_id_channels_id_fk" TO "channel_threads_channel_id_channels_id_fk";--> statement-breakpoint
ALTER INDEX "intelligence_channel_mappings_thread_idx" RENAME TO "channel_threads_thread_idx";
