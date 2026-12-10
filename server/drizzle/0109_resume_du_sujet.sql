-- Le résumé du sujet précédent, porté en tête d'un nouveau sujet (#507, spec 15 §4). Additive : une
-- table, vide. Aucune ligne existante n'est réécrite.
--
-- `subject_summaries` : une ligne par sujet qui a reçu un résumé, ou qui a commencé sans lui (`state`,
-- `reason`). La version gardée du message, que le serveur remet au début de chaque exécution du
-- sujet : le texte (1 200 caractères au plus), la phrase du contenu extérieur (`outside_content`) et
-- Retirer (`removed_at`). Effacée avec le fil, la conversation ou la personne ; le sujet source effacé
-- de la base vide `source_channel_id`. Un index sur `user_id` et un sur `source_channel_id`, que
-- l'effacement d'une personne ou d'un sujet source lit.
CREATE TABLE "subject_summaries" (
	"channel_id" text PRIMARY KEY NOT NULL,
	"thread_id" text NOT NULL,
	"user_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"source_channel_id" text,
	"state" text NOT NULL,
	"reason" text,
	"text" text,
	"outside_content" boolean DEFAULT false NOT NULL,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subject_summaries_thread_id_unique" UNIQUE("thread_id"),
	CONSTRAINT "subject_summaries_state_check" CHECK ("subject_summaries"."state" IN ('carried', 'absent')),
	CONSTRAINT "subject_summaries_reason_check" CHECK ("subject_summaries"."reason" IS NULL OR "subject_summaries"."reason" IN ('no-key', 'timeout', 'error', 'empty', 'budget')),
	CONSTRAINT "subject_summaries_carried_check" CHECK (("subject_summaries"."state" = 'carried' AND "subject_summaries"."text" IS NOT NULL AND "subject_summaries"."reason" IS NULL) OR ("subject_summaries"."state" = 'absent' AND "subject_summaries"."text" IS NULL AND "subject_summaries"."reason" IS NOT NULL)),
	CONSTRAINT "subject_summaries_text_length_check" CHECK (char_length("subject_summaries"."text") <= 1200)
);
--> statement-breakpoint
ALTER TABLE "subject_summaries" ADD CONSTRAINT "subject_summaries_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subject_summaries" ADD CONSTRAINT "subject_summaries_thread_id_channel_threads_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."channel_threads"("thread_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subject_summaries" ADD CONSTRAINT "subject_summaries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subject_summaries" ADD CONSTRAINT "subject_summaries_source_channel_id_channels_id_fk" FOREIGN KEY ("source_channel_id") REFERENCES "public"."channels"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "subject_summaries_user_idx" ON "subject_summaries" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "subject_summaries_source_idx" ON "subject_summaries" USING btree ("source_channel_id");