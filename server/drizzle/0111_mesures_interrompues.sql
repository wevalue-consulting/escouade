ALTER TABLE "consommation_jetons" ADD COLUMN "mesure_partielle" boolean;--> statement-breakpoint
ALTER TABLE "consommation_jetons" ADD COLUMN "jetons_cache_lu" integer;--> statement-breakpoint
ALTER TABLE "consommation_jetons" ADD COLUMN "jetons_cache_ecrit" integer;--> statement-breakpoint
ALTER TABLE "consommation_jetons" ADD COLUMN "jetons_raisonnement" integer;