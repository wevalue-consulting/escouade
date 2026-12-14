-- SPDX-License-Identifier: EUPL-1.2
-- Copyright (c) 2026 WeValue Consulting
--
-- Donner à l'application un compte de base de données ordinaire (#549).
--
-- Dans la composition Docker (`docker-compose.yml`) et dans l'image tout-en-un avec
-- `EMBEDDED_POSTGRES=on`, l'application se connecte sous `openbot`, le superutilisateur créé avec
-- la base : rien ne le retient, et le registre ne peut pas être protégé contre lui. Ce script donne
-- tout ce que `openbot` possède dans cette base (tables, séquences, vues, fonctions, types,
-- schémas) à un compte ordinaire, créé juste avant, qui devient le compte de l'application. Le
-- superutilisateur reste, pour l'exploitant ; l'application ne s'en sert plus. Ensuite :
-- proteger.sql, puis DATABASE_URL avec le nouveau compte.
--
-- Mode d'emploi : docs/guide/rssi.md, « Protéger le registre ». À lancer sous le superutilisateur,
-- dans la base de l'application, après :
--   CREATE ROLE escouade_app LOGIN PASSWORD '<mot de passe généré>';
--
-- L'extension `vector` et ses objets restent au superutilisateur : le compte de l'application s'en
-- sert sans les posséder. La base aussi : son propriétaire pourrait la supprimer entière.
-- Une seule transaction : au moindre refus, rien n'a changé. Le script peut être relancé.

BEGIN;

-- Une fonction ou un opérateur nommé sans schéma ne se cherche que dans le système, comme dans
-- proteger.sql : rien de ce qu'un compte a mis dans `public` ne s'exécute sous celui qui lance.
SET LOCAL search_path = pg_catalog, pg_temp;

-- Les deux valeurs à écrire avant de lancer.
-- Le nouveau compte de l'application, créé juste avant (LOGIN, ni superutilisateur ni CREATEROLE).
SET LOCAL escouade.compte_application = 'escouade_app';
-- Le compte d'aujourd'hui, qui possède les tables : l'utilisateur de DATABASE_URL avant le changement.
SET LOCAL escouade.ancien_compte = 'openbot';

DO $compte$
DECLARE
  application text := current_setting('escouade.compte_application');
  ancien text := current_setting('escouade.ancien_compte');
  ancien_oid oid;
  objet record;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = application) THEN
    RAISE EXCEPTION 'Le compte « % » n''existe pas : créez-le d''abord (CREATE ROLE % LOGIN PASSWORD ''…'').', application, application;
  END IF;
  IF (SELECT rolsuper OR rolcreaterole OR NOT rolcanlogin FROM pg_catalog.pg_roles WHERE rolname = application) THEN
    RAISE EXCEPTION 'Le compte « % » doit pouvoir se connecter, sans être superutilisateur ni CREATEROLE (ALTER ROLE % LOGIN NOSUPERUSER NOCREATEROLE).', application, application;
  END IF;
  SELECT oid INTO ancien_oid FROM pg_catalog.pg_roles WHERE rolname = ancien;
  IF ancien_oid IS NULL THEN
    RAISE EXCEPTION 'Le compte « % » n''existe pas : écrivez l''utilisateur de DATABASE_URL d''aujourd''hui.', ancien;
  END IF;
  IF ancien = application THEN
    RAISE EXCEPTION 'Le nouveau compte doit être un autre rôle que « % ».', ancien;
  END IF;

  -- D'abord les droits du nouveau compte : se connecter, créer des tables dans `public`, et le
  -- schéma du journal des migrations (`CREATE SCHEMA IF NOT EXISTS drizzle`, que PostgreSQL vérifie
  -- même quand le schéma existe). Avant de lui donner quoi que ce soit : le nouveau propriétaire
  -- d'une table doit pouvoir créer dans son schéma, ce que seul un superutilisateur ne vérifie pas.
  EXECUTE format('GRANT CONNECT, TEMPORARY, CREATE ON DATABASE %I TO %I', current_database(), application);
  EXECUTE format('GRANT USAGE, CREATE ON SCHEMA public TO %I', application);

  -- Les schémas, hors `public` (proteger.sql en décide) et les schémas du système : `drizzle`,
  -- où le journal des migrations est tenu.
  FOR objet IN
    SELECT nspname FROM pg_catalog.pg_namespace
    WHERE nspowner = ancien_oid
      AND nspname NOT IN ('public', 'information_schema')
      AND nspname !~ '^pg_'
  LOOP
    EXECUTE format('ALTER SCHEMA %I OWNER TO %I', objet.nspname, application);
  END LOOP;

  -- Les tables, vues, vues matérialisées, tables étrangères et séquences. Une séquence attachée à
  -- une colonne suit sa table ; un objet d'une extension reste à l'extension.
  FOR objet IN
    SELECT classe.oid::regclass AS nom, classe.relkind
    FROM pg_catalog.pg_class AS classe
    JOIN pg_catalog.pg_namespace AS schema ON schema.oid = classe.relnamespace
    WHERE classe.relowner = ancien_oid
      AND classe.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
      AND schema.nspname <> 'information_schema'
      AND schema.nspname !~ '^pg_'
      AND NOT EXISTS (
        SELECT FROM pg_catalog.pg_depend AS dependance
        WHERE dependance.classid = 'pg_catalog.pg_class'::regclass
          AND dependance.objid = classe.oid
          AND (dependance.deptype = 'e'
               OR (classe.relkind = 'S' AND dependance.deptype IN ('a', 'i')))
      )
  LOOP
    EXECUTE format(
      'ALTER %s %s OWNER TO %I',
      CASE objet.relkind
        WHEN 'v' THEN 'VIEW'
        WHEN 'm' THEN 'MATERIALIZED VIEW'
        WHEN 'f' THEN 'FOREIGN TABLE'
        WHEN 'S' THEN 'SEQUENCE'
        ELSE 'TABLE'
      END,
      objet.nom,
      application
    );
  END LOOP;

  -- Les fonctions et procédures, hors extensions.
  FOR objet IN
    SELECT fonction.oid::regprocedure AS nom, fonction.prokind
    FROM pg_catalog.pg_proc AS fonction
    JOIN pg_catalog.pg_namespace AS schema ON schema.oid = fonction.pronamespace
    WHERE fonction.proowner = ancien_oid
      AND schema.nspname <> 'information_schema'
      AND schema.nspname !~ '^pg_'
      AND NOT EXISTS (
        SELECT FROM pg_catalog.pg_depend AS dependance
        WHERE dependance.classid = 'pg_catalog.pg_proc'::regclass
          AND dependance.objid = fonction.oid AND dependance.deptype = 'e'
      )
  LOOP
    EXECUTE format(
      'ALTER %s %s OWNER TO %I',
      CASE objet.prokind WHEN 'p' THEN 'PROCEDURE' WHEN 'a' THEN 'AGGREGATE' ELSE 'FUNCTION' END,
      objet.nom,
      application
    );
  END LOOP;

  -- Les types (énumérations, domaines, intervalles, types composés autonomes), hors extensions. Le
  -- type d'une table et un type tableau suivent leur objet.
  FOR objet IN
    SELECT type.oid::regtype AS nom, type.typtype
    FROM pg_catalog.pg_type AS type
    JOIN pg_catalog.pg_namespace AS schema ON schema.oid = type.typnamespace
    WHERE type.typowner = ancien_oid
      AND type.typtype IN ('e', 'd', 'r', 'c')
      AND (type.typtype <> 'c'
           OR (SELECT relkind FROM pg_catalog.pg_class WHERE oid = type.typrelid) = 'c')
      AND schema.nspname <> 'information_schema'
      AND schema.nspname !~ '^pg_'
      AND NOT EXISTS (
        SELECT FROM pg_catalog.pg_depend AS dependance
        WHERE dependance.classid = 'pg_catalog.pg_type'::regclass
          AND dependance.objid = type.oid AND dependance.deptype = 'e'
      )
  LOOP
    EXECUTE format(
      'ALTER %s %s OWNER TO %I',
      CASE objet.typtype WHEN 'd' THEN 'DOMAIN' ELSE 'TYPE' END,
      objet.nom,
      application
    );
  END LOOP;
END;
$compte$;

COMMIT;
