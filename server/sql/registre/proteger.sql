-- SPDX-License-Identifier: EUPL-1.2
-- Copyright (c) 2026 WeValue Consulting
--
-- Protéger le registre d'audit contre le compte de base de données de l'application (#549).
--
-- Après ce script, le compte de l'application (celui de DATABASE_URL) ajoute des lignes au registre
-- et le lit, rien d'autre. Il ne peut ni modifier une ligne, ni en supprimer une (même ancienne), ni
-- vider la table, ni désactiver, retirer ou réécrire ses déclencheurs, ni supprimer la table. La
-- purge passe par une seule fonction, au rôle propriétaire, qui garde la durée la plus longue entre
-- celle que demande l'application (AUDIT_RETENTION_DAYS) et celle écrite ci-dessous.
--
-- Mode d'emploi : docs/guide/rssi.md, « Protéger le registre ». En bref :
--   - après la mise à jour qui apporte la migration 0108 ;
--   - le rôle propriétaire est créé avant : CREATE ROLE escouade_registre NOLOGIN;
--   - le compte de l'application n'est ni superutilisateur, ni CREATEROLE (sinon, d'abord
--     compte-application.sql) ;
--   - lancé sous un compte qui peut agir comme le compte de l'application et comme le rôle
--     propriétaire : le superutilisateur, ou, sur une base gérée, le compte d'administration après
--     GRANT <compte de l'application> TO CURRENT_USER et GRANT escouade_registre TO CURRENT_USER.
--
-- Tout se fait dans une transaction, vérifications comprises : au moindre refus, rien n'a changé.
-- Le script peut être relancé, par exemple pour changer la durée de conservation.
--
-- Il ne fait confiance à rien de ce que le compte de l'application a pu poser quand il possédait la
-- table : il réécrit les deux fonctions et les deux déclencheurs, et refuse une table qui porte un
-- déclencheur, une règle, une politique de lignes ou un index sur expression qu'il ne connaît pas.
-- Ceux-là s'exécuteraient avec les droits du rôle propriétaire (pendant la purge, ou un ANALYZE).

BEGIN;

-- Les trois valeurs à écrire avant de lancer.
-- Le compte de l'application : l'utilisateur de DATABASE_URL.
SET LOCAL escouade.compte_application = 'escouade_app';
-- Le rôle propriétaire du registre, créé avant, sans connexion.
SET LOCAL escouade.proprietaire_registre = 'escouade_registre';
-- La durée de conservation, en jours (au moins 1). Vide : illimitée, la purge ne supprime rien.
SET LOCAL escouade.conservation_jours = '';

DO $proteger$
DECLARE
  application text := current_setting('escouade.compte_application');
  proprietaire text := current_setting('escouade.proprietaire_registre');
  duree_texte text := nullif(btrim(current_setting('escouade.conservation_jours')), '');
  duree integer;
  registre regclass;
  objet record;
BEGIN
  -- 1. Ce qu'il faut avant de commencer.
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = application) THEN
    RAISE EXCEPTION 'Le compte de l''application « % » n''existe pas : écrivez l''utilisateur de DATABASE_URL.', application;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = proprietaire) THEN
    RAISE EXCEPTION 'Le rôle propriétaire « % » n''existe pas : créez-le d''abord (CREATE ROLE % NOLOGIN).', proprietaire, proprietaire;
  END IF;
  IF application = proprietaire THEN
    RAISE EXCEPTION 'Le rôle propriétaire doit être un autre rôle que le compte de l''application.';
  END IF;
  IF (SELECT rolsuper FROM pg_catalog.pg_roles WHERE rolname = application) THEN
    RAISE EXCEPTION 'Le compte de l''application « % » est superutilisateur : rien ne le retient. Donnez d''abord à l''application un compte ordinaire (compte-application.sql).', application;
  END IF;
  IF (SELECT rolcreaterole FROM pg_catalog.pg_roles WHERE rolname = application) THEN
    RAISE EXCEPTION 'Le compte de l''application « % » peut créer et modifier des rôles (CREATEROLE) : il pourrait se donner le rôle propriétaire. Retirez-le (ALTER ROLE % NOCREATEROLE), ou donnez à l''application un autre compte.', application, application;
  END IF;
  IF (SELECT rolcanlogin OR rolsuper FROM pg_catalog.pg_roles WHERE rolname = proprietaire) THEN
    RAISE EXCEPTION 'Le rôle propriétaire « % » ne doit ni se connecter ni être superutilisateur (ALTER ROLE % NOLOGIN NOSUPERUSER).', proprietaire, proprietaire;
  END IF;
  IF pg_catalog.pg_has_role(application, proprietaire, 'MEMBER') THEN
    RAISE EXCEPTION 'Le compte de l''application est membre du rôle propriétaire : retirez-le (REVOKE % FROM %).', proprietaire, application;
  END IF;
  IF duree_texte IS NOT NULL THEN
    IF duree_texte !~ '^[0-9]{1,6}$' OR duree_texte::integer < 1 THEN
      RAISE EXCEPTION 'La durée de conservation « % » n''est pas un nombre de jours entre 1 et 999999 : laissez-la vide pour une conservation illimitée.', duree_texte;
    END IF;
    duree := duree_texte::integer;
  END IF;
  registre := pg_catalog.to_regclass('public.audit_events');
  IF registre IS NULL THEN
    RAISE EXCEPTION 'La table public.audit_events manque : lancez d''abord les migrations.';
  END IF;
  IF pg_catalog.to_regprocedure('public.escouade_purger_registre(integer,integer)') IS NULL THEN
    RAISE EXCEPTION 'Mettez d''abord Escouade à jour : la migration 0108 (la purge par une fonction) manque.';
  END IF;

  -- 2. Ce que le compte de l'application a pu poser sur la table quand il la possédait.
  FOR objet IN
    SELECT tgname FROM pg_catalog.pg_trigger
    WHERE tgrelid = registre AND NOT tgisinternal
      AND tgname NOT IN ('audit_events_append_only', 'audit_events_no_truncate')
  LOOP
    RAISE EXCEPTION 'Déclencheur inattendu sur audit_events : « % ». Lisez-le, retirez-le (DROP TRIGGER), puis relancez.', objet.tgname;
  END LOOP;
  IF EXISTS (SELECT FROM pg_catalog.pg_rewrite WHERE ev_class = registre) THEN
    RAISE EXCEPTION 'Règle inattendue sur audit_events (pg_rewrite). Lisez-la, retirez-la (DROP RULE), puis relancez.';
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_policy WHERE polrelid = registre)
     OR (SELECT relrowsecurity OR relforcerowsecurity FROM pg_catalog.pg_class WHERE oid = registre) THEN
    RAISE EXCEPTION 'Politique de lignes inattendue sur audit_events. Retirez-la (DROP POLICY, ALTER TABLE audit_events DISABLE ROW LEVEL SECURITY), puis relancez.';
  END IF;
  IF EXISTS (
    SELECT FROM pg_catalog.pg_index
    WHERE indrelid = registre AND (indexprs IS NOT NULL OR indpred IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'Index sur expression ou partiel inattendu sur audit_events. Lisez-le, retirez-le (DROP INDEX), puis relancez.';
  END IF;
  -- Une clé étrangère de audit_events vers une table du compte de l'application : supprimer une
  -- ligne de cette table supprimerait (ON DELETE CASCADE) des lignes du registre, sous le rôle
  -- propriétaire.
  IF EXISTS (SELECT FROM pg_catalog.pg_constraint WHERE conrelid = registre AND contype = 'f') THEN
    RAISE EXCEPTION 'Clé étrangère inattendue sur audit_events. Lisez-la, retirez-la (ALTER TABLE audit_events DROP CONSTRAINT), puis relancez.';
  END IF;
  -- Une table héritée ou une partition : ses lignes se liraient comme celles du registre.
  IF EXISTS (SELECT FROM pg_catalog.pg_inherits WHERE inhparent = registre OR inhrelid = registre) THEN
    RAISE EXCEPTION 'Héritage ou partition inattendu sur audit_events (pg_inherits). Lisez-le, retirez-le, puis relancez.';
  END IF;

  -- 3. Le schéma public et la base. Leur propriétaire peut supprimer la table entière, ou la
  -- fonction de ses déclencheurs, et eux avec : ils passent au rôle propriétaire quand ils sont au
  -- compte de l'application (depuis PostgreSQL 15, `public` est au propriétaire de la base).
  IF pg_catalog.pg_has_role(application, (SELECT nspowner FROM pg_catalog.pg_namespace WHERE nspname = 'public'), 'MEMBER') THEN
    EXECUTE format('ALTER SCHEMA public OWNER TO %I', proprietaire);
  END IF;
  IF pg_catalog.pg_has_role(application, (SELECT datdba FROM pg_catalog.pg_database WHERE datname = current_database()), 'MEMBER') THEN
    EXECUTE format('ALTER DATABASE %I OWNER TO %I', current_database(), proprietaire);
  END IF;
  -- Ce dont le compte de l'application a besoin pour travailler et migrer : se connecter, créer
  -- des tables dans `public`, et le schéma de son journal des migrations (`CREATE SCHEMA IF NOT
  -- EXISTS drizzle`, que PostgreSQL vérifie même quand le schéma existe).
  EXECUTE format('GRANT USAGE, CREATE ON SCHEMA public TO %I, %I', application, proprietaire);
  EXECUTE format('GRANT CONNECT, TEMPORARY, CREATE ON DATABASE %I TO %I', current_database(), application);

  -- 4. Les deux fonctions, réécrites ici : rien de ce que le compte de l'application a pu y mettre
  -- ne reste. Le corps du déclencheur est celui de la migration 0012 ; celui de la purge, celui de
  -- la migration 0108 (server/tests/registre-protege.test.ts vérifie qu'ils sont identiques).
  CREATE OR REPLACE FUNCTION public.prevent_audit_event_mutation()
  RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, pg_temp
  AS $declencheur$
DECLARE
  retention_days integer;
BEGIN
  -- Answered before anything else is read, so no setting and no missing OLD record can change it.
  IF TG_OP = 'TRUNCATE' OR TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'Audit events are append-only';
  END IF;

  -- `true` so a session that never set it reads NULL instead of raising, which is the ordinary case
  -- and has to stay a plain refusal.
  BEGIN
    retention_days := nullif(current_setting('openbot.audit_retention_days', true), '')::integer;
  EXCEPTION WHEN others THEN
    retention_days := NULL;
  END;

  IF retention_days IS NULL OR retention_days < 1 THEN
    RAISE EXCEPTION 'Audit events are append-only';
  END IF;

  IF OLD.created_at >= now() - (retention_days || ' days')::interval THEN
    RAISE EXCEPTION 'Audit events are append-only within the retention window';
  END IF;

  RETURN OLD;
END;
$declencheur$;

  CREATE OR REPLACE FUNCTION public.escouade_purger_registre(jours_demandes integer, lot integer)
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

  -- 5. Les deux déclencheurs, reposés sur la fonction réécrite, et actifs.
  DROP TRIGGER IF EXISTS audit_events_append_only ON public.audit_events;
  CREATE TRIGGER audit_events_append_only
  BEFORE UPDATE OR DELETE ON public.audit_events
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_audit_event_mutation();
  DROP TRIGGER IF EXISTS audit_events_no_truncate ON public.audit_events;
  CREATE TRIGGER audit_events_no_truncate
  BEFORE TRUNCATE ON public.audit_events
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.prevent_audit_event_mutation();

  -- 6. La durée de conservation, écrite par le rôle propriétaire : une seule ligne, que le compte
  -- de l'application lit et ne change pas. Recréée à chaque passage, pour qu'aucun objet posé avant
  -- sur une table de ce nom ne reste.
  DROP TABLE IF EXISTS public.registre_conservation;
  CREATE TABLE public.registre_conservation (
    jours integer CHECK (jours IS NULL OR jours >= 1),
    une_seule_ligne boolean PRIMARY KEY DEFAULT true CHECK (une_seule_ligne)
  );
  INSERT INTO public.registre_conservation (jours) VALUES (duree);

  -- 7. La propriété passe au rôle propriétaire.
  EXECUTE format('ALTER TABLE public.audit_events OWNER TO %I', proprietaire);
  EXECUTE format('ALTER TABLE public.registre_conservation OWNER TO %I', proprietaire);
  EXECUTE format('ALTER FUNCTION public.prevent_audit_event_mutation() OWNER TO %I', proprietaire);
  EXECUTE format('ALTER FUNCTION public.escouade_purger_registre(integer, integer) OWNER TO %I', proprietaire);

  -- 8. Les droits : le compte de l'application ajoute et lit ; personne d'autre ne modifie ni ne
  -- supprime. Les droits de lecture donnés à d'autres rôles (un SIEM, par exemple) restent.
  REVOKE ALL ON public.audit_events FROM PUBLIC;
  FOR objet IN
    SELECT DISTINCT droit.grantee
    FROM pg_catalog.pg_class AS classe, pg_catalog.aclexplode(classe.relacl) AS droit
    WHERE classe.oid = registre AND droit.grantee <> classe.relowner AND droit.grantee <> 0
  LOOP
    EXECUTE format(
      'REVOKE UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON public.audit_events FROM %I',
      pg_catalog.pg_get_userbyid(objet.grantee)
    );
  END LOOP;
  EXECUTE format('GRANT SELECT, INSERT ON public.audit_events TO %I', application);
  REVOKE ALL ON public.registre_conservation FROM PUBLIC;
  EXECUTE format('GRANT SELECT ON public.registre_conservation TO %I', application);
  REVOKE ALL ON FUNCTION public.escouade_purger_registre(integer, integer) FROM PUBLIC;
  EXECUTE format('GRANT EXECUTE ON FUNCTION public.escouade_purger_registre(integer, integer) TO %I', application);

  -- 9. Vérifié pour le compte de l'application, avant de rien valider.
  IF pg_catalog.has_table_privilege(application, registre, 'UPDATE')
     OR pg_catalog.has_table_privilege(application, registre, 'DELETE')
     OR pg_catalog.has_table_privilege(application, registre, 'TRUNCATE')
     OR pg_catalog.has_table_privilege(application, registre, 'TRIGGER') THEN
    RAISE EXCEPTION 'Le compte de l''application garde un droit de modifier ou de supprimer sur audit_events (par un rôle dont il est membre ?) : rien n''a changé.';
  END IF;
  IF pg_catalog.pg_has_role(application, (SELECT relowner FROM pg_catalog.pg_class WHERE oid = registre), 'MEMBER')
     OR pg_catalog.pg_has_role(application, (SELECT nspowner FROM pg_catalog.pg_namespace WHERE nspname = 'public'), 'MEMBER')
     OR pg_catalog.pg_has_role(application, (SELECT datdba FROM pg_catalog.pg_database WHERE datname = current_database()), 'MEMBER') THEN
    RAISE EXCEPTION 'Le compte de l''application possède encore la table, le schéma public ou la base : rien n''a changé.';
  END IF;
  IF current_setting('server_version_num')::integer >= 150000 THEN
    EXECUTE 'SELECT pg_catalog.has_parameter_privilege($1, ''session_replication_role'', ''SET'')'
      INTO objet USING application;
    IF objet.has_parameter_privilege THEN
      RAISE EXCEPTION 'Le compte de l''application peut poser session_replication_role, qui coupe les déclencheurs : retirez ce droit (REVOKE SET ON PARAMETER session_replication_role FROM %).', application;
    END IF;
  END IF;
END;
$proteger$;

COMMIT;
