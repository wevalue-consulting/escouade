-- Deux index, additifs : aucune ligne n'est touchée (#202).
--
-- `local_thread_runs_sous_fil_parent_idx` : la suppression d'une conversation cherche les fils de
-- sous-agent qui la nomment par le lien de leur premier run (`escouadeSousFil.parent`). Sans index,
-- elle lisait tous les runs de tous les propriétaires de la conversation, à chaque suppression, et
-- une remise à zéro d'un collègue le refaisait pour chacune de ses conversations. Partiel : seuls les
-- runs qui portent un lien y entrent. L'expression est celle de `parentDuSousFil`
-- (`src/db/schema/threads.ts`), que la requête reprend telle quelle.
--
-- `local_threads_updated_idx` : le démarrage relit les conversations les plus récentes
-- (`order by updated_at desc limit …`, `hydrate`) sans parcourir toute la table.
--
-- La construction bloque les écritures sur chaque table le temps de lire ses lignes : 0,1 s pour
-- 10 000 runs (85 Mo) sur le poste de mesure.
CREATE INDEX "local_thread_runs_sous_fil_parent_idx" ON "local_thread_runs" USING btree ((jsonb_path_query_first("events", '$[*] ? (@.type == "RUN_STARTED").input.forwardedProps.escouadeSousFil.parent') #>> '{}')) WHERE (jsonb_path_query_first("local_thread_runs"."events", '$[*] ? (@.type == "RUN_STARTED").input.forwardedProps.escouadeSousFil.parent') #>> '{}') IS NOT NULL;--> statement-breakpoint
CREATE INDEX "local_threads_updated_idx" ON "local_threads" USING btree ("updated_at");