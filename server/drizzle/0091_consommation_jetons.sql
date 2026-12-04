CREATE TABLE "consommation_jetons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"thread_id" text,
	"run_id" text,
	"mesure" text NOT NULL,
	"fournisseur" text,
	"modele" text,
	"jetons_entree" integer,
	"jetons_sortie" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "consommation_jetons_mesure_check" CHECK ("consommation_jetons"."mesure" IN ('mesure', 'inconnu')),
	CONSTRAINT "consommation_jetons_positifs_check" CHECK (coalesce("consommation_jetons"."jetons_entree", 0) >= 0 AND coalesce("consommation_jetons"."jetons_sortie", 0) >= 0)
);
--> statement-breakpoint
CREATE INDEX "consommation_jetons_personne_idx" ON "consommation_jetons" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "consommation_jetons_created_idx" ON "consommation_jetons" USING btree ("created_at");