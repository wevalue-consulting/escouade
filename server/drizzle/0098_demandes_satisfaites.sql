-- Les demandes d'accès satisfaites sans validation (#561). Additive : une valeur de plus admise par
-- une contrainte. Aucune ligne existante n'est réécrite.
--
-- `app_access_requests_status_check` : `satisfied` s'ajoute à `pending`, `approved`, `dismissed` et
-- `cancelled`. Une demande en attente passe `satisfied` quand le collègue IA qu'elle nomme tient
-- déjà l'application qu'elle demande, donnée autrement que par sa propre validation : celle de la
-- demande d'une autre personne, la page de l'application, ou le propriétaire du collègue IA.
ALTER TABLE "app_access_requests" DROP CONSTRAINT "app_access_requests_status_check";--> statement-breakpoint
ALTER TABLE "app_access_requests" ADD CONSTRAINT "app_access_requests_status_check" CHECK ("app_access_requests"."status" IN ('pending', 'approved', 'dismissed', 'cancelled', 'satisfied'));
