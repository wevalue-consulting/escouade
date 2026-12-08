-- Le sujet en cours d'une personne avec un collègue IA (#505, spec 15 § 1). Additive : deux
-- colonnes vides. Aucune ligne n'est réécrite ni reprise : sans pointeur, le sujet en cours est la
-- conversation la plus récente avec ce collègue IA seul (`server/src/channels/sujet-en-cours.ts`).
-- Une conversation effacée en base remet le pointeur à vide (ON DELETE SET NULL).
ALTER TABLE "agent_preferences" ADD COLUMN "current_channel_id" text;--> statement-breakpoint
ALTER TABLE "agent_preferences" ADD COLUMN "current_channel_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agent_preferences" ADD CONSTRAINT "agent_preferences_current_channel_id_channels_id_fk" FOREIGN KEY ("current_channel_id") REFERENCES "public"."channels"("id") ON DELETE set null ON UPDATE no action;