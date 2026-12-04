CREATE TABLE "apprentissage_analyses" (
	"thread_id" text NOT NULL,
	"messages_personne" integer NOT NULL,
	"user_id" text NOT NULL,
	"issue" text NOT NULL,
	"jetons_entree" integer DEFAULT 0 NOT NULL,
	"jetons_caches" integer DEFAULT 0 NOT NULL,
	"jetons_sortie" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "apprentissage_analyses_thread_id_messages_personne_pk" PRIMARY KEY("thread_id","messages_personne"),
	CONSTRAINT "apprentissage_analyses_issue_check" CHECK ("apprentissage_analyses"."issue" IN ('proposee', 'rien', 'ecartee', 'echec'))
);
--> statement-breakpoint
CREATE TABLE "apprentissage_partages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"skill_slug" text NOT NULL,
	"demandeur_id" text,
	"titre" text NOT NULL,
	"resume" text NOT NULL,
	"consignes" text NOT NULL,
	"alertes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"statut" text DEFAULT 'demandee' NOT NULL,
	"admin_id" text,
	"motif" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "apprentissage_partages_statut_check" CHECK ("apprentissage_partages"."statut" IN ('demandee', 'validee', 'refusee', 'retiree'))
);
--> statement-breakpoint
CREATE TABLE "apprentissage_propositions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"thread_id" text,
	"titre" text,
	"resume" text,
	"consignes" text,
	"commande" text,
	"empreinte" text NOT NULL,
	"statut" text DEFAULT 'en_attente' NOT NULL,
	"skill_slug" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "apprentissage_propositions_statut_check" CHECK ("apprentissage_propositions"."statut" IN ('en_attente', 'acceptee', 'refusee', 'expiree'))
);
--> statement-breakpoint
CREATE TABLE "apprentissage_reglages" (
	"user_id" text PRIMARY KEY NOT NULL,
	"actif" boolean DEFAULT false NOT NULL,
	"actif_depuis" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "apprentissage_analyses" ADD CONSTRAINT "apprentissage_analyses_thread_id_local_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."local_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apprentissage_analyses" ADD CONSTRAINT "apprentissage_analyses_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apprentissage_partages" ADD CONSTRAINT "apprentissage_partages_demandeur_id_users_id_fk" FOREIGN KEY ("demandeur_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apprentissage_partages" ADD CONSTRAINT "apprentissage_partages_admin_id_users_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apprentissage_propositions" ADD CONSTRAINT "apprentissage_propositions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apprentissage_propositions" ADD CONSTRAINT "apprentissage_propositions_thread_id_local_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."local_threads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "apprentissage_reglages" ADD CONSTRAINT "apprentissage_reglages_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "apprentissage_analyses_personne_idx" ON "apprentissage_analyses" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "apprentissage_analyses_jour_idx" ON "apprentissage_analyses" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "apprentissage_partages_ouverte_idx" ON "apprentissage_partages" USING btree ("skill_slug") WHERE "apprentissage_partages"."statut" = 'demandee';--> statement-breakpoint
CREATE INDEX "apprentissage_partages_statut_idx" ON "apprentissage_partages" USING btree ("statut","created_at");--> statement-breakpoint
CREATE INDEX "apprentissage_partages_demandeur_idx" ON "apprentissage_partages" USING btree ("demandeur_id");--> statement-breakpoint
CREATE INDEX "apprentissage_propositions_personne_idx" ON "apprentissage_propositions" USING btree ("user_id","statut");--> statement-breakpoint
CREATE INDEX "apprentissage_propositions_empreinte_idx" ON "apprentissage_propositions" USING btree ("user_id","empreinte");