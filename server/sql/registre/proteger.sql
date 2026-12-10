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
-- table : il réécrit les deux fonctions et les deux déclencheurs, et refuse (étape 2) ce qui
-- s'exécuterait avec les droits du rôle propriétaire (pendant la purge, un ANALYZE ou un VACUUM), ce
-- par quoi le compte pourrait encore supprimer une colonne ou des lignes, une table dont la
-- définition n'est plus celle d'Escouade, et ce qui exécuterait son code sous le compte qui lance
-- ce script.

BEGIN;

-- Le verrou d'abord : tant que la table est au compte de l'application, il pourrait y poser un
-- déclencheur, une règle ou un index entre les vérifications et la fin du script.
LOCK TABLE public.audit_events IN ACCESS EXCLUSIVE MODE;
-- Une fonction ou un opérateur nommé sans schéma ne se cherche que dans le système : une fonction du
-- compte de l'application dans `public` (un `format(text, text)`, par exemple, préféré à celui du
-- système) s'exécuterait sinon sous le compte qui lance ce script.
SET LOCAL search_path = pg_catalog, pg_temp;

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
  -- La table existe : le verrou l'a trouvée.
  registre := 'public.audit_events'::regclass;
  IF pg_catalog.to_regprocedure('public.escouade_purger_registre(integer,integer)') IS NULL THEN
    RAISE EXCEPTION 'Mettez d''abord Escouade à jour : la migration 0108 (la purge par une fonction) manque.';
  END IF;

  -- 2. Ce que le compte de l'application a pu poser sur la table quand il la possédait. Chaque
  -- sorte a son cas dans server/tests/registre-protege.integration.test.ts.
  --
  -- Ce qui s'exécuterait sous le rôle propriétaire : un déclencheur (de contrainte compris), une
  -- règle, une politique de lignes, un index ou une statistique étendue que calcule un ANALYZE.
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
  IF EXISTS (SELECT FROM pg_catalog.pg_statistic_ext WHERE stxrelid = registre) THEN
    RAISE EXCEPTION 'Statistique étendue inattendue sur audit_events (CREATE STATISTICS) : ANALYZE l''évaluerait sous le rôle propriétaire. Lisez-la, retirez-la (DROP STATISTICS), puis relancez.';
  END IF;
  -- Une clé étrangère de audit_events vers une table du compte de l'application : supprimer une
  -- ligne de cette table supprimerait (ON DELETE CASCADE) des lignes du registre, sous le rôle
  -- propriétaire. Une clé d'une autre table vers audit_events pourrait bloquer la purge.
  IF EXISTS (
    SELECT FROM pg_catalog.pg_constraint
    WHERE contype = 'f' AND (conrelid = registre OR confrelid = registre)
  ) THEN
    RAISE EXCEPTION 'Clé étrangère inattendue sur ou vers audit_events. Lisez-la, retirez-la (ALTER TABLE … DROP CONSTRAINT), puis relancez.';
  END IF;
  -- Une table héritée : ses lignes se liraient comme celles du registre. Une table parente : son
  -- propriétaire pourrait supprimer ses colonnes, ou la table, et le registre avec.
  IF EXISTS (
    SELECT FROM pg_catalog.pg_inherits
    WHERE inhparent = registre OR inhrelid = registre
  ) THEN
    RAISE EXCEPTION 'Héritage ou partition inattendu sur audit_events (pg_inherits). Lisez-le, retirez-le, puis relancez.';
  END IF;
  -- Une séquence liée à une colonne de la table (OWNED BY) changerait de propriétaire avec elle.
  IF EXISTS (
    SELECT FROM pg_catalog.pg_depend AS dependance
    JOIN pg_catalog.pg_class AS suite ON suite.oid = dependance.objid
    WHERE dependance.classid = 'pg_catalog.pg_class'::regclass
      AND dependance.refclassid = 'pg_catalog.pg_class'::regclass
      AND dependance.refobjid = registre
      AND suite.relkind = 'S'
  ) THEN
    RAISE EXCEPTION 'Séquence inattendue liée à une colonne de audit_events (OWNED BY). Lisez-la, détachez-la (ALTER SEQUENCE … OWNED BY NONE), puis relancez.';
  END IF;

  -- Ce par quoi le compte pourrait encore supprimer une colonne : un type ou une collation à lui.
  -- `DROP DOMAIN … CASCADE` ou `DROP COLLATION … CASCADE` emporterait la colonne. Les colonnes
  -- d'Escouade sont en uuid, text, jsonb et timestamptz, collation par défaut : tout est au système.
  FOR objet IN
    SELECT attribut.attname, pg_catalog.format_type(attribut.atttypid, attribut.atttypmod) AS nom
    FROM pg_catalog.pg_attribute AS attribut
    JOIN pg_catalog.pg_type AS genre ON genre.oid = attribut.atttypid
    WHERE attribut.attrelid = registre AND attribut.attnum > 0 AND NOT attribut.attisdropped
      AND genre.typnamespace <> 'pg_catalog'::regnamespace
  LOOP
    RAISE EXCEPTION 'Colonne « % » de audit_events d''un type hors du système (%) : son propriétaire pourrait le supprimer, et la colonne avec. Rendez-lui son type d''origine, puis relancez.', objet.attname, objet.nom;
  END LOOP;
  FOR objet IN
    SELECT attribut.attname, pg_catalog.quote_ident(espace.nspname) || '.' || pg_catalog.quote_ident(tri.collname) AS nom
    FROM pg_catalog.pg_attribute AS attribut
    JOIN pg_catalog.pg_collation AS tri ON tri.oid = attribut.attcollation
    JOIN pg_catalog.pg_namespace AS espace ON espace.oid = tri.collnamespace
    WHERE attribut.attrelid = registre AND attribut.attnum > 0 AND NOT attribut.attisdropped
      AND tri.collnamespace <> 'pg_catalog'::regnamespace
  LOOP
    RAISE EXCEPTION 'Colonne « % » de audit_events d''une collation hors du système (%) : son propriétaire pourrait la supprimer, et la colonne avec. Rendez-lui la collation par défaut, puis relancez.', objet.attname, objet.nom;
  END LOOP;
  -- Plus largement, tout ce dont dépendent la table, ses colonnes, ses index, ses contraintes et
  -- ses valeurs par défaut (colonnes générées comprises), hors du système et hors de la table
  -- elle-même : une fonction appelée par une valeur par défaut ou une contrainte, une classe
  -- d'opérateurs d'index, un type de table (OF), une extension. Leur propriétaire pourrait les
  -- réécrire, ou les supprimer et emporter la colonne.
  FOR objet IN
    WITH parties (classid, objid) AS (
      SELECT 'pg_catalog.pg_class'::regclass::oid, registre::oid
      UNION ALL
      SELECT 'pg_catalog.pg_class'::regclass::oid, indexrelid FROM pg_catalog.pg_index WHERE indrelid = registre
      UNION ALL
      SELECT 'pg_catalog.pg_constraint'::regclass::oid, oid FROM pg_catalog.pg_constraint WHERE conrelid = registre
      UNION ALL
      SELECT 'pg_catalog.pg_attrdef'::regclass::oid, oid FROM pg_catalog.pg_attrdef WHERE adrelid = registre
    )
    SELECT pg_catalog.pg_describe_object(dependance.classid, dependance.objid, dependance.objsubid) AS partie,
           pg_catalog.pg_describe_object(dependance.refclassid, dependance.refobjid, dependance.refobjsubid) AS cible
    FROM pg_catalog.pg_depend AS dependance
    JOIN parties ON parties.classid = dependance.classid AND parties.objid = dependance.objid
    WHERE NOT EXISTS (
        SELECT FROM parties AS meme
        WHERE meme.classid = dependance.refclassid AND meme.objid = dependance.refobjid
      )
      AND NOT (
        dependance.refclassid = 'pg_catalog.pg_namespace'::regclass
        AND dependance.refobjid = (SELECT relnamespace FROM pg_catalog.pg_class WHERE oid = registre)
      )
      AND (pg_catalog.pg_identify_object(dependance.refclassid, dependance.refobjid, 0)).schema
        IS DISTINCT FROM 'pg_catalog'
  LOOP
    RAISE EXCEPTION 'Sur audit_events, « % » dépend de « % », hors du système : son propriétaire pourrait le réécrire, ou le supprimer et la colonne avec. Lisez-le, retirez ce lien, puis relancez.', objet.partie, objet.cible;
  END LOOP;

  -- La définition de la table elle-même, comparée à celle que posent les migrations d'Escouade
  -- (jusqu'à 0108). Le compte a pu la changer avec les seules fonctions du système, et ne pourrait
  -- plus revenir dessus : une valeur par défaut qui date chaque ligne sous le plancher, une
  -- contrainte ou un index qui refuse une famille de lignes ou les grandes lignes (leur trace avec),
  -- une table non journalisée. Une migration qui la change met cette définition à jour
  -- (registre-protege.test.ts le rappelle). Les textes comparés sont ceux de format_type,
  -- pg_get_expr et pg_get_indexdef, sous le search_path fixé plus haut.
  --
  -- Non journalisée : refusée, pas rendue journalisée ici. `SET LOGGED` réécrit la table entière
  -- sous ce verrou, et un registre de plusieurs millions de lignes bloquerait l'application tout ce
  -- temps : l'exploitant le fait à un moment calme.
  IF (SELECT relpersistence FROM pg_catalog.pg_class WHERE oid = registre) <> 'p' THEN
    RAISE EXCEPTION 'La table audit_events n''est pas journalisée (UNLOGGED) : PostgreSQL la vide après un arrêt brutal, et elle manque aux répliques et aux sauvegardes physiques. Rendez-la journalisée (ALTER TABLE public.audit_events SET LOGGED, qui réécrit la table sous verrou : à un moment calme), puis relancez.';
  END IF;
  -- Sans identité de réplique, une publication de la table ferait échouer la purge.
  IF (SELECT relreplident FROM pg_catalog.pg_class WHERE oid = registre) <> 'd' THEN
    RAISE EXCEPTION 'L''identité de réplique de audit_events a été changée (REPLICA IDENTITY). Rendez-la (ALTER TABLE public.audit_events REPLICA IDENTITY DEFAULT), puis relancez.';
  END IF;
  -- Les publications qui contiennent la table : posée d'avance, une publication resterait au
  -- compte, qui pourrait ensuite lui donner une liste de colonnes sans id et publier les
  -- suppressions : la purge échouerait. Une publication voulue par l'exploitant se pose après la
  -- protection, sous un autre compte, et se retire avant de relancer ce script.
  FOR objet IN
    SELECT publication.pubname
    FROM pg_catalog.pg_publication AS publication
    WHERE publication.puballtables
      OR EXISTS (
        SELECT FROM pg_catalog.pg_publication_rel
        WHERE prpubid = publication.oid AND prrelid = registre
      )
      OR EXISTS (
        SELECT FROM pg_catalog.pg_publication_namespace
        WHERE pnpubid = publication.oid
          AND pnnspid = (SELECT relnamespace FROM pg_catalog.pg_class WHERE oid = registre)
      )
    ORDER BY 1
  LOOP
    RAISE EXCEPTION 'La publication « % » contient audit_events : son propriétaire pourrait en changer les colonnes et les opérations publiées, et la purge échouerait. Retirez-en la table (ALTER PUBLICATION … DROP TABLE public.audit_events) ou supprimez-la (DROP PUBLICATION), puis relancez.', objet.pubname;
  END LOOP;
  -- Les réglages de stockage : Escouade n'en pose aucun. Un réglage posé par le compte resterait
  -- hors de sa portée ; un exploitant qui veut en poser le fait après, sous le rôle propriétaire,
  -- et les retire avant de relancer ce script.
  IF (SELECT reloptions FROM pg_catalog.pg_class WHERE oid = registre) IS NOT NULL THEN
    RAISE EXCEPTION 'Réglages de stockage inattendus sur audit_events (%). Retirez-les (ALTER TABLE public.audit_events RESET (…)), puis relancez.',
      (SELECT reloptions FROM pg_catalog.pg_class WHERE oid = registre);
  END IF;
  IF (
    SELECT toast.reloptions
    FROM pg_catalog.pg_class AS classe
    JOIN pg_catalog.pg_class AS toast ON toast.oid = classe.reltoastrelid
    WHERE classe.oid = registre
  ) IS NOT NULL THEN
    RAISE EXCEPTION 'Réglages de stockage inattendus sur la table TOAST de audit_events. Retirez-les (ALTER TABLE public.audit_events RESET (toast.…)), puis relancez.';
  END IF;
  -- Les colonnes : nom, type, collation, NOT NULL, valeur par défaut (son texte exact), identité,
  -- colonne générée, stockage (PLAIN sur payload refuserait toute ligne de plus de 8 Ko). Aucune en
  -- plus, aucune en moins.
  FOR objet IN
    WITH attendues (nom, definition) AS (
      VALUES
        ('id', 'uuid not null default gen_random_uuid()'),
        ('actor_user_id', 'text'),
        ('event_type', 'text not null'),
        ('target_type', 'text not null'),
        ('target_id', 'text'),
        ('payload', 'jsonb not null'),
        ('created_at', 'timestamp with time zone not null default now()'),
        ('initiator_kind', 'text not null default ''person''::text'),
        ('initiator_id', 'text')
    ),
    presentes (nom, definition) AS (
      SELECT attribut.attname::text,
             pg_catalog.format_type(attribut.atttypid, attribut.atttypmod)
               || CASE WHEN attribut.attcollation <> genre.typcollation
                    THEN ' collate ' || attribut.attcollation::regcollation::text ELSE '' END
               || CASE WHEN attribut.attnotnull THEN ' not null' ELSE '' END
               || coalesce(' default ' || pg_catalog.pg_get_expr(defaut.adbin, defaut.adrelid), '')
               || CASE WHEN attribut.attidentity <> '' THEN ' identity' ELSE '' END
               || CASE WHEN attribut.attgenerated <> '' THEN ' generated' ELSE '' END
               || CASE WHEN attribut.attstorage <> genre.typstorage
                    THEN ' storage ' || CASE attribut.attstorage
                      WHEN 'p' THEN 'plain' WHEN 'e' THEN 'external' WHEN 'm' THEN 'main'
                      ELSE 'extended' END
                    ELSE '' END
      FROM pg_catalog.pg_attribute AS attribut
      JOIN pg_catalog.pg_type AS genre ON genre.oid = attribut.atttypid
      LEFT JOIN pg_catalog.pg_attrdef AS defaut
        ON defaut.adrelid = attribut.attrelid AND defaut.adnum = attribut.attnum
      WHERE attribut.attrelid = registre AND attribut.attnum > 0 AND NOT attribut.attisdropped
    )
    SELECT coalesce(presentes.nom, attendues.nom) AS nom,
           coalesce(presentes.definition, 'absente') AS trouvee,
           coalesce(attendues.definition, 'aucune colonne de ce nom') AS attendue
    FROM presentes
    FULL JOIN attendues ON attendues.nom = presentes.nom
    WHERE presentes.definition IS DISTINCT FROM attendues.definition
    ORDER BY 1
  LOOP
    RAISE EXCEPTION 'La colonne « % » de audit_events n''est pas celle d''Escouade : « % », au lieu de « % ». Rendez-lui sa définition, puis relancez.', objet.nom, objet.trouvee, objet.attendue;
  END LOOP;
  -- Les contraintes : la clé primaire et les NOT NULL, rien d'autre. Un CHECK ou une contrainte
  -- d'unicité refuserait des lignes, et leur trace avec. (Les clés étrangères et les déclencheurs
  -- de contrainte sont refusés plus haut.)
  FOR objet IN
    SELECT conname, pg_catalog.pg_get_constraintdef(oid) AS definition
    FROM pg_catalog.pg_constraint
    WHERE conrelid = registre AND contype NOT IN ('p', 'n')
  LOOP
    RAISE EXCEPTION 'Contrainte inattendue sur audit_events : « % » (%). Elle refuserait des lignes, et leur trace avec. Retirez-la (ALTER TABLE public.audit_events DROP CONSTRAINT), puis relancez.', objet.conname, objet.definition;
  END LOOP;
  IF NOT EXISTS (
    SELECT FROM pg_catalog.pg_constraint
    WHERE conrelid = registre AND contype = 'p'
      AND conkey = ARRAY[(
        SELECT attnum FROM pg_catalog.pg_attribute WHERE attrelid = registre AND attname = 'id'
      )]::smallint[]
  ) THEN
    RAISE EXCEPTION 'La clé primaire de audit_events n''est plus la colonne id seule. Rendez-la (PRIMARY KEY (id)), puis relancez.';
  END IF;
  -- Les index : la liste exacte que posent les migrations, au texte de pg_get_indexdef. Un index
  -- de plus est refusé, même sans effet visible, pour que la règle reste simple : un index B-tree
  -- qui porte payload (en clé ou en INCLUDE) refuserait toute ligne de plus de 2,7 Ko environ, un
  -- index unique une famille de lignes, et leur trace avec. L'exploitant retire ce qui n'est pas
  -- d'Escouade avant de protéger.
  FOR objet IN
    WITH attendus (nom, definition) AS (
      VALUES
        ('audit_events_pkey',
         'CREATE UNIQUE INDEX audit_events_pkey ON public.audit_events USING btree (id)'),
        ('audit_events_created_at_idx',
         'CREATE INDEX audit_events_created_at_idx ON public.audit_events USING btree (created_at)'),
        ('audit_events_type_time_idx',
         'CREATE INDEX audit_events_type_time_idx ON public.audit_events USING btree (event_type, created_at DESC NULLS LAST, id DESC NULLS LAST)'),
        ('audit_events_actor_time_idx',
         'CREATE INDEX audit_events_actor_time_idx ON public.audit_events USING btree (actor_user_id, created_at DESC NULLS LAST, id DESC NULLS LAST)'),
        ('audit_events_target_time_idx',
         'CREATE INDEX audit_events_target_time_idx ON public.audit_events USING btree (target_type, target_id, created_at DESC NULLS LAST, id DESC NULLS LAST)'),
        ('audit_events_initiator_time_idx',
         'CREATE INDEX audit_events_initiator_time_idx ON public.audit_events USING btree (initiator_kind, created_at DESC NULLS LAST, id DESC NULLS LAST)')
    ),
    presents (nom, definition) AS (
      SELECT indice.relname::text, pg_catalog.pg_get_indexdef(indice.oid)
      FROM pg_catalog.pg_index AS entree
      JOIN pg_catalog.pg_class AS indice ON indice.oid = entree.indexrelid
      WHERE entree.indrelid = registre
    )
    SELECT coalesce(presents.nom, attendus.nom) AS nom,
           coalesce(presents.definition, 'absent') AS trouve,
           coalesce(attendus.definition, 'aucun index de ce nom') AS attendu
    FROM presents
    FULL JOIN attendus ON attendus.nom = presents.nom
    WHERE presents.definition IS DISTINCT FROM attendus.definition
    ORDER BY 1
  LOOP
    RAISE EXCEPTION 'L''index « % » de audit_events n''est pas celui d''Escouade : « % », au lieu de « % ». Un index de plus peut refuser des lignes, et leur trace avec. Retirez-le ou rendez-lui sa définition, puis relancez.', objet.nom, objet.trouve, objet.attendu;
  END LOOP;

  -- Ce qui exécuterait le code du compte sous le compte qui lance une commande de définition, ce
  -- script compris : un déclencheur d'événement sur une fonction à lui. Seul un superutilisateur
  -- pose un déclencheur d'événement ; les autres sont l'affaire de l'exploitant.
  FOR objet IN
    SELECT evenement.evtname, fonction.oid::regprocedure AS fonction
    FROM pg_catalog.pg_event_trigger AS evenement
    JOIN pg_catalog.pg_proc AS fonction ON fonction.oid = evenement.evtfoid
    WHERE pg_catalog.pg_has_role(application, fonction.proowner, 'MEMBER')
  LOOP
    RAISE EXCEPTION 'Déclencheur d''événement « % » sur une fonction du compte de l''application (%) : il exécuterait son code sous le compte qui lance une commande de définition. Retirez-le (DROP EVENT TRIGGER), ou donnez sa fonction à un autre rôle, puis relancez.', objet.evtname, objet.fonction;
  END LOOP;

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
  -- Ceux d'une colonne aussi (`GRANT UPDATE (payload)`) : un REVOKE sur la table les retire.
  FOR objet IN
    SELECT droit.grantee
    FROM pg_catalog.pg_class AS classe, pg_catalog.aclexplode(classe.relacl) AS droit
    WHERE classe.oid = registre AND droit.grantee <> classe.relowner AND droit.grantee <> 0
    UNION
    SELECT droit.grantee
    FROM pg_catalog.pg_class AS classe
    JOIN pg_catalog.pg_attribute AS attribut ON attribut.attrelid = classe.oid,
    pg_catalog.aclexplode(attribut.attacl) AS droit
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
