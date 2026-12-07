-- L'accord de connexion (#225, spec 13 §3 à §5). Additive : une table neuve, une colonne nullable,
-- et une valeur de plus admise par une contrainte. Aucune ligne existante n'est réécrite.
--
-- `saved_login_grants` : l'accord d'une personne pour qu'un collègue IA se connecte à un site avec
-- l'un de ses identifiants enregistrés, sans formulaire, quand personne ne regarde. Aucun secret :
-- le mot de passe reste chiffré dans `saved_logins`. Supprimé avec l'identifiant. `attempt_until`
-- réserve l'accord pendant une tentative : une seule à la fois.
-- `sign_in_requests.grant_id` : l'accord qui a servi, pour le plafond et la redemande rapprochée.
-- `sign_in_requests_method_check` : la méthode `granted` s'ajoute à `typed`, `saved` et `takeover`.
CREATE TABLE "saved_login_grants" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_user_id" text NOT NULL,
	"login_id" text NOT NULL,
	"bot_id" text NOT NULL,
	"bot_fingerprint" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"first_used_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"suspended_at" timestamp with time zone,
	"suspended_reason" text,
	"attempt_until" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "sign_in_requests" DROP CONSTRAINT "sign_in_requests_method_check";--> statement-breakpoint
ALTER TABLE "sign_in_requests" ADD COLUMN "grant_id" text;--> statement-breakpoint
ALTER TABLE "saved_login_grants" ADD CONSTRAINT "saved_login_grants_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "saved_login_grants" ADD CONSTRAINT "saved_login_grants_login_id_saved_logins_id_fk" FOREIGN KEY ("login_id") REFERENCES "public"."saved_logins"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "saved_login_grants_login_bot_idx" ON "saved_login_grants" USING btree ("login_id","bot_id");--> statement-breakpoint
CREATE INDEX "saved_login_grants_owner_bot_idx" ON "saved_login_grants" USING btree ("owner_user_id","bot_id");--> statement-breakpoint
ALTER TABLE "sign_in_requests" ADD CONSTRAINT "sign_in_requests_grant_id_saved_login_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."saved_login_grants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sign_in_requests_grant_idx" ON "sign_in_requests" USING btree ("grant_id","created_at");--> statement-breakpoint
ALTER TABLE "sign_in_requests" ADD CONSTRAINT "sign_in_requests_method_check" CHECK ("sign_in_requests"."method" IS NULL OR "sign_in_requests"."method" IN ('typed', 'saved', 'takeover', 'granted'));