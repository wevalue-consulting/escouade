-- Les réactions d'un collègue IA sur les messages de la personne (#429, spec 14 §4). Additive : une
-- table, vide. Aucune ligne existante n'est réécrite.
--
-- `message_reactions` : une réaction par collègue IA et par message (la clé primaire), rangée par
-- fil (`thread_id`, effacée avec lui) ; une nouvelle remplace l'ancienne. Une liste fixe : 👍 `ok`,
-- ✅ `done`, 🙏 `thanks`, ⏳ `on_it`. 👀 « Lu » n'y est pas : il vient de la file des messages.
CREATE TABLE "message_reactions" (
	"thread_id" text NOT NULL,
	"message_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"reaction" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "message_reactions_thread_id_message_id_agent_id_pk" PRIMARY KEY("thread_id","message_id","agent_id"),
	CONSTRAINT "message_reactions_reaction_check" CHECK ("message_reactions"."reaction" IN ('ok', 'done', 'thanks', 'on_it')),
	CONSTRAINT "message_reactions_message_id_length_check" CHECK (char_length("message_reactions"."message_id") <= 256)
);
--> statement-breakpoint
ALTER TABLE "message_reactions" ADD CONSTRAINT "message_reactions_thread_id_channel_threads_thread_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."channel_threads"("thread_id") ON DELETE cascade ON UPDATE no action;