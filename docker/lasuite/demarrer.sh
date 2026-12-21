#!/usr/bin/env sh
# SPDX-License-Identifier: EUPL-1.2
# Copyright (c) 2026 WeValue Consulting
#
# Démarre la pile de test La Suite (Docs v6.1.1, Fichiers v1.2.0 et Keycloak) : clés, schémas,
# services.
# Idempotent : relancé, il garde les clés, les documents et les fichiers. Keycloak repart à neuf si
# son conteneur est recréé. Voir README.md.
#
#   docker/lasuite/demarrer.sh            démarre
#   docker/lasuite/demarrer.sh --effacer  arrête et efface tout (documents, comptes, clés)
set -eu

cd "$(dirname "$0")"
compose="docker compose -f compose.yaml"

if [ "${1:-}" = "--effacer" ]; then
  $compose down --volumes --remove-orphans
  rm -rf keys
  echo "Pile La Suite effacée."
  exit 0
fi

# Les deux clés de signature de Docs : celle du backend, celle du service de collaboration.
mkdir -p keys
for key in private yhub-private; do
  if [ ! -f "keys/$key.pem" ]; then
    openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "keys/$key.pem" 2>/dev/null
  fi
done
chmod 644 keys/*.pem

$compose up -d postgresql drive-postgresql redis yhub-valkey minio keycloak
$compose run --rm minio-bucket
# Le service de collaboration ne crée jamais son schéma lui-même.
$compose run --rm yhub node dist/init-db.js --attempts=1
$compose run --rm backend python manage.py migrate --noinput
$compose run --rm drive-backend python manage.py migrate --noinput
$compose up -d

echo "Attente de Docs sur http://localhost:8071 ..."
i=0
until curl -fsS -o /dev/null http://localhost:8071/api/v1.0/config/; do
  i=$((i + 1))
  if [ "$i" -gt 120 ]; then
    echo "Docs ne répond pas : docker compose -f docker/lasuite/compose.yaml logs backend frontend" >&2
    exit 1
  fi
  sleep 2
done
echo "Attente de Fichiers sur http://localhost:8072 ..."
i=0
until curl -fsS -o /dev/null http://localhost:8072/api/v1.0/config/; do
  i=$((i + 1))
  if [ "$i" -gt 120 ]; then
    echo "Fichiers ne répond pas : docker compose -f docker/lasuite/compose.yaml logs drive-backend drive-nginx" >&2
    exit 1
  fi
  sleep 2
done
echo "Docs : http://localhost:8071 (alice ou bruno, mot de passe « escouade »)."
echo "Fichiers : http://localhost:8072 (les mêmes)."
echo "Keycloak : http://localhost:8083 (console : admin / admin)."
echo "Connexion à Escouade : royaume escouade-connexion (alice ou bruno, mot de passe « escouade »)."
