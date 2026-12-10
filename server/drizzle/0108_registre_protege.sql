-- La purge du registre d'audit passe par une fonction (#549). Additive : aucune ligne n'est touchée.
--
-- Jusqu'ici, la purge (`server/src/audit-retention.ts`) supprimait elle-même les lignes, après avoir
-- déclaré la durée de conservation au déclencheur (`openbot.audit_retention_days`, 0007). Cela
-- demande au compte de l'application le droit DELETE sur `audit_events`, et le laisse choisir la
-- durée. Un registre protégé (`server/sql/registre/proteger.sql`, docs/guide/rssi.md, « Protéger le
-- registre ») retire ce droit au compte de l'application et donne la table à un rôle propriétaire :
-- la purge passe alors par cette seule fonction, que ce rôle possède et exécute
-- (`SECURITY DEFINER`).
--
-- Sur un registre qui n'est pas encore protégé, elle appartient au compte de l'application, qui la
-- crée ici, et fait ce que faisait la purge : elle supprime les lignes plus anciennes que la durée
-- demandée, par lots. Rien ne change pour une instance qui ne protège pas son registre.
--
-- Sur un registre protégé, `public.registre_conservation` existe : la procédure l'a créée, au rôle
-- propriétaire, avec la durée que le RSSI a choisie. La fonction garde alors la durée la plus longue
-- des deux, celle que demande l'application et celle-ci : le compte de l'application peut demander
-- de garder plus longtemps, jamais moins. Une durée vide (illimitée), ou une table sans ligne, ne
-- supprime rien.
--
-- Créée seulement si elle n'existe pas. Une instance qui aurait protégé son registre avant cette
-- migration a déjà la fonction, au rôle propriétaire : la réécrire ici échouerait (le compte de
-- l'application n'en est plus propriétaire) et arrêterait la mise à jour.
--
-- `search_path` fixé à `pg_catalog, pg_temp` : sous le rôle propriétaire, la fonction ne lit aucun
-- objet que le compte de l'application aurait pu poser dans `public` (un opérateur `||` à lui, par
-- exemple), et nomme ses tables en entier. `openbot.audit_retention_days` est posée juste avant la
-- suppression et vidée juste après : la permission que la fonction se donne ne survit pas à son
-- retour. (Une clause `SET` de la fonction le ferait aussi, mais PostgreSQL la refuse à un compte
-- qui n'est pas superutilisateur pour une variable de ce genre.)
--
-- Le corps est aussi écrit dans `server/sql/registre/proteger.sql`, qui le réécrit au rôle
-- propriétaire ; `server/tests/registre-protege.test.ts` vérifie que les deux sont identiques.
DO $migration$
BEGIN
  IF to_regprocedure('public.escouade_purger_registre(integer,integer)') IS NOT NULL THEN
    RETURN;
  END IF;

  CREATE FUNCTION public.escouade_purger_registre(jours_demandes integer, lot integer)
  RETURNS integer
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $purge$
DECLARE
  plancher integer;
  duree integer;
  supprimees integer;
BEGIN
  IF jours_demandes IS NULL OR jours_demandes < 1 THEN
    RETURN 0;
  END IF;

  IF to_regclass('public.registre_conservation') IS NULL THEN
    -- Registre pas encore protégé : la durée que demande l'application, comme avant.
    duree := jours_demandes;
  ELSE
    -- Registre protégé : la durée écrite par le rôle propriétaire est un plancher.
    SELECT max(conservation.jours) INTO plancher FROM public.registre_conservation AS conservation;
    IF plancher IS NULL THEN
      RETURN 0;
    END IF;
    duree := greatest(jours_demandes, plancher);
  END IF;

  PERFORM set_config('openbot.audit_retention_days', duree::text, true);

  DELETE FROM public.audit_events
  WHERE ctid IN (
    SELECT ctid FROM public.audit_events
    WHERE created_at < now() - make_interval(days => duree)
    LIMIT least(greatest(coalesce(lot, 1), 1), 10000)
  );
  GET DIAGNOSTICS supprimees = ROW_COUNT;
  -- La permission ne survit pas à l'appel : la suite de la transaction ne la trouve plus.
  PERFORM set_config('openbot.audit_retention_days', '', true);
  RETURN supprimees;
END;
$purge$;

  -- Personne d'autre que le compte de l'application ne l'appelle : `SECURITY DEFINER`, elle agit
  -- avec les droits de son propriétaire.
  REVOKE ALL ON FUNCTION public.escouade_purger_registre(integer, integer) FROM PUBLIC;
END;
$migration$;
