-- La file des messages écrits pendant un tour, gardée sur le serveur (#427, spec 14 §1). Additive :
-- une table, et trois colonnes sur `channel_threads`, vides ou à leur défaut. Aucune ligne existante
-- n'est réécrite.
--
-- `queued_messages` : un message par ligne, rangé par fil (`thread_id`), dans l'ordre d'arrivée
-- (`arrival`, un compteur que la base donne à chaque ajout : ni l'heure ni l'identifiant ne rangent
-- la file).
-- `channel_threads.working_turns` : les tours en cours dans le fil, chacun avec son échéance, qu'un
-- tour n'efface que pour lui ; `working_until` : la plus lointaine de ces échéances, l'état
-- « travaille » du fil ; `turn_ended_at` : la fin du dernier tour. La file ne part qu'une fois les
-- tours finis, ou leurs échéances passées.
CREATE TABLE "queued_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"arrival" bigint GENERATED ALWAYS AS IDENTITY (sequence name "queued_messages_arrival_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"thread_id" text NOT NULL,
	"channel_id" text NOT NULL,
	"user_id" text NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"command_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"attachment_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"message_id" text,
	"claimed_at" timestamp with time zone,
	"server_attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "queued_messages_state_check" CHECK ("queued_messages"."state" IN ('pending', 'read', 'sent')),
	CONSTRAINT "queued_messages_sent_check" CHECK (("queued_messages"."state" = 'pending') = ("queued_messages"."message_id" IS NULL)),
	CONSTRAINT "queued_messages_text_length_check" CHECK (char_length("queued_messages"."text") <= 16000)
);
--> statement-breakpoint
ALTER TABLE "channel_threads" ADD COLUMN "working_turns" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "channel_threads" ADD COLUMN "working_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "channel_threads" ADD COLUMN "turn_ended_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "queued_messages" ADD CONSTRAINT "queued_messages_thread_id_channel_threads_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."channel_threads"("thread_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "queued_messages" ADD CONSTRAINT "queued_messages_channel_id_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "queued_messages" ADD CONSTRAINT "queued_messages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "queued_messages_thread_idx" ON "queued_messages" USING btree ("thread_id","arrival");--> statement-breakpoint
CREATE INDEX "queued_messages_channel_idx" ON "queued_messages" USING btree ("channel_id");--> statement-breakpoint
CREATE INDEX "queued_messages_user_idx" ON "queued_messages" USING btree ("user_id");