-- L'origine d'un collègue IA installé depuis le catalogue (#97, spec 02 §4). Additive : une table,
-- vide. Aucune ligne existante n'est réécrite, et `agents.override` n'est pas réutilisée.
--
-- `catalogue_installs` : une ligne par collègue installé, à son identifiant créé à l'installation
-- (`agent_id`). `install_id` relie les collègues d'une même installation (une équipe) ; `entry_id`,
-- `member_key` et `version` disent la fiche, la place du collègue dans la fiche et sa version ;
-- `shipped`, le collègue tel que la fiche le livre, en parties, pour la mise à jour (#98) ;
-- `rule_ids`, les règles d'équipe écrites par l'installation. La suppression douce du collègue retire
-- la ligne et révoque ces règles (`softDelete`) ; la cascade ne joue qu'à une suppression réelle.
CREATE TABLE "catalogue_installs" (
	"agent_id" text PRIMARY KEY NOT NULL,
	"install_id" uuid NOT NULL,
	"entry_id" text NOT NULL,
	"member_key" text NOT NULL,
	"version" integer NOT NULL,
	"shipped" jsonb NOT NULL,
	"rule_ids" text[] DEFAULT '{}' NOT NULL,
	"installed_by" text,
	"installed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalogue_installs_version_check" CHECK ("catalogue_installs"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "catalogue_installs" ADD CONSTRAINT "catalogue_installs_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalogue_installs" ADD CONSTRAINT "catalogue_installs_installed_by_users_id_fk" FOREIGN KEY ("installed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "catalogue_installs_install_idx" ON "catalogue_installs" USING btree ("install_id");--> statement-breakpoint
CREATE INDEX "catalogue_installs_entry_idx" ON "catalogue_installs" USING btree ("entry_id");