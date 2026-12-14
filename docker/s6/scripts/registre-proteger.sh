#!/bin/sh
# SPDX-License-Identifier: EUPL-1.2
# Copyright (c) 2026 WeValue Consulting
#
# Protéger le registre d'audit de l'image tout-en-un (EMBEDDED_POSTGRES=on), #549.
#
#   docker exec -u root <conteneur> /etc/s6-overlay/scripts/registre-proteger.sh <jours|illimitee>
#   docker restart <conteneur>
#
# L'application se connecte aujourd'hui sous `openbot`, le superutilisateur de la base intégrée :
# rien ne le retient. Ce script crée le compte ordinaire `escouade_app` (mot de passe généré, gardé
# à côté de celui du superutilisateur, lisible par root seul) et le rôle `escouade_registre`, sans
# connexion. Il lance ensuite les deux scripts de server/sql/registre/ : compte-application.sql
# donne à `escouade_app` tout ce que possède `openbot`, proteger.sql donne le registre à
# `escouade_registre`. Au redémarrage suivant, postgres-init.sh écrit DATABASE_URL avec
# `escouade_app`. Le script peut être relancé, par exemple pour changer la durée.
#
# Les deux scripts passent chacun dans sa transaction, et le mot de passe du compte n'est écrit
# qu'après les deux : jusque-là, l'application reste sous `openbot`. Si proteger.sql refuse, les
# objets de la base sont déjà à `escouade_app`, sans effet sur l'application (`openbot` passe
# outre) ; relancer ce script, une fois la cause retirée, reprend là où il s'était arrêté.
#
# Les variables REGISTRE_* ne servent qu'aux tests (server/tests/registre-protege.integration.test.ts).
set -eu

usage() {
  echo "usage : registre-proteger.sh <jours|illimitee>" >&2
  echo "  <jours> : la durée de conservation que l'application ne peut pas raccourcir (au moins 1)." >&2
  echo "  illimitee : la purge ne supprime rien, quel que soit AUDIT_RETENTION_DAYS." >&2
  exit 2
}

[ "$#" -eq 1 ] || usage
case "$1" in
  illimitee) DUREE="" ;;
  "" | *[!0-9]* | 0 | 0*) usage ;;
  *)
    [ "${#1}" -le 6 ] || usage
    DUREE="$1"
    ;;
esac

PSQL="${REGISTRE_PSQL:-/usr/lib/postgresql/16/bin/psql}"
PW_FILE="${REGISTRE_PW_FILE:-/var/lib/postgresql/pgpassword}"
APP_PW_FILE="${REGISTRE_APP_PW_FILE:-/var/lib/postgresql/pgpassword-application}"
SQL_DIR="${REGISTRE_SQL_DIR:-/app/server/sql/registre}"
HOTE="${REGISTRE_HOTE:-127.0.0.1}"
PORT="${REGISTRE_PORT:-5432}"
BASE="${REGISTRE_BASE:-openbot}"
SUPER="${REGISTRE_SUPERUTILISATEUR:-openbot}"
COMPTE="${REGISTRE_COMPTE:-escouade_app}"
PROPRIETAIRE="${REGISTRE_PROPRIETAIRE:-escouade_registre}"

for nom in "$BASE" "$SUPER" "$COMPTE" "$PROPRIETAIRE"; do
  case "$nom" in
    "" | [!a-z_]* | *[!a-z0-9_]*)
      echo "registre-proteger : nom de rôle ou de base refusé : « $nom »." >&2
      exit 2
      ;;
  esac
done

if [ "$COMPTE" = "$SUPER" ] || [ "$COMPTE" = "$PROPRIETAIRE" ] || [ "$PROPRIETAIRE" = "$SUPER" ]; then
  echo "registre-proteger : le compte de l'application, le rôle propriétaire et le superutilisateur doivent être trois rôles distincts." >&2
  exit 2
fi

if [ ! -s "$PW_FILE" ]; then
  echo "registre-proteger : pas de base intégrée ici ($PW_FILE manque). Avec une base externe, suivez docs/guide/rssi.md, « Protéger le registre »." >&2
  exit 1
fi
for script in compte-application.sql proteger.sql; do
  if [ ! -s "$SQL_DIR/$script" ]; then
    echo "registre-proteger : $SQL_DIR/$script manque." >&2
    exit 1
  fi
done

# Le mot de passe du compte : celui d'un passage précédent, ou un nouveau (hexadécimal, rien à
# échapper dans le SQL).
if [ -s "$APP_PW_FILE" ]; then
  APW="$(cat "$APP_PW_FILE")"
else
  APW="$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
fi
case "$APW" in
  "" | *[!0-9a-f]*)
    echo "registre-proteger : $APP_PW_FILE ne contient pas un mot de passe généré par ce script." >&2
    exit 1
    ;;
esac

PGPASSWORD="$(cat "$PW_FILE")"
export PGPASSWORD

# Le mot de passe passe par l'entrée standard, jamais par un argument, qui se lirait dans `ps`.
# `printf` est intégré au shell.
printf '%s\n' \
  '\set ON_ERROR_STOP on' \
  "DO \$roles\$ BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = '$COMPTE') THEN
    ALTER ROLE $COMPTE LOGIN NOSUPERUSER NOCREATEROLE NOCREATEDB NOREPLICATION NOBYPASSRLS PASSWORD '$APW';
  ELSE
    CREATE ROLE $COMPTE LOGIN PASSWORD '$APW';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = '$PROPRIETAIRE') THEN
    CREATE ROLE $PROPRIETAIRE NOLOGIN;
  END IF;
END \$roles\$;" |
  "$PSQL" -X -q -h "$HOTE" -p "$PORT" -U "$SUPER" -d "$BASE" -f -

# Les deux scripts, avec les valeurs de ce conteneur à la place de celles d'exemple. Chaque
# remplacement est vérifié : un script qui aurait changé de forme n'est pas lancé à moitié réglé.
regle() {
  fichier="$1"
  shift
  texte="$(cat "$fichier")"
  while [ "$#" -gt 0 ]; do
    reglage="$1"
    valeur="$2"
    shift 2
    if ! printf '%s\n' "$texte" | grep -q "^SET LOCAL escouade\.$reglage = '[^']*';\$"; then
      echo "registre-proteger : $fichier ne règle plus escouade.$reglage comme attendu." >&2
      exit 1
    fi
    texte="$(printf '%s\n' "$texte" | sed "s/^SET LOCAL escouade\.$reglage = '[^']*';\$/SET LOCAL escouade.$reglage = '$valeur';/")"
  done
  printf '%s\n' "$texte"
}

ETAPE1="$(regle "$SQL_DIR/compte-application.sql" compte_application "$COMPTE" ancien_compte "$SUPER")"
ETAPE2="$(regle "$SQL_DIR/proteger.sql" compte_application "$COMPTE" proprietaire_registre "$PROPRIETAIRE" conservation_jours "$DUREE")"

printf '%s\n' "$ETAPE1" | "$PSQL" -X -q -v ON_ERROR_STOP=1 -h "$HOTE" -p "$PORT" -U "$SUPER" -d "$BASE" -f -
printf '%s\n' "$ETAPE2" | "$PSQL" -X -q -v ON_ERROR_STOP=1 -h "$HOTE" -p "$PORT" -U "$SUPER" -d "$BASE" -f -

# Seulement maintenant : au prochain démarrage, l'application se connecte sous le nouveau compte.
if [ ! -s "$APP_PW_FILE" ]; then
  TMP="$APP_PW_FILE.tmp.$$"
  (
    umask 077
    printf '%s' "$APW" >"$TMP"
  )
  mv "$TMP" "$APP_PW_FILE"
fi

echo "Registre protégé : l'application se connectera sous $COMPTE, et le registre appartient à $PROPRIETAIRE."
echo "Redémarrez le conteneur (docker restart <conteneur>) pour que l'application change de compte."
