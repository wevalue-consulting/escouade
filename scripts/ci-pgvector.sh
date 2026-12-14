#!/bin/bash
# SPDX-License-Identifier: EUPL-1.2
# Copyright (c) 2026 WeValue Consulting
# #1166. Uniquement des conteneurs de recette, hors réseau et sans port publié.
set -euo pipefail

image=${1:?Indiquer une image locale de test}
version=0.8.7
container=
stop_test() {
  if [ -n "$container" ]; then
    docker stop "$container" >/dev/null
    container=
  fi
}
trap stop_test EXIT
key=$(openssl rand -base64 32)

boot() {
  container=$(docker run --network none --rm -d \
    -e EMBEDDED_POSTGRES=on -e OPENBOT_SINGLE_USER=true \
    -e KEY_ENCRYPTION_KEY="$key" -e TRUSTED_ORIGINS=http://localhost:3001 \
    "${@:2}" "$1")
  for attempt in {1..120}; do
    if docker exec -u apiuser "$container" curl -fsS http://127.0.0.1:3001/health >/dev/null 2>&1; then
      return
    fi
    docker inspect "$container" >/dev/null
    sleep 1
  done
  echo "Serveur indisponible après 120 secondes" >&2
  exit 1
}

sql() {
  docker exec -i -u postgres "$container" sh -ec '
    export PGPASSWORD=$(cat /var/lib/postgresql/pgpassword)
    exec /usr/lib/postgresql/16/bin/psql -XAtq -v ON_ERROR_STOP=1 -h 127.0.0.1 -U openbot -d openbot
  '
}

check_versions() {
  local versions
  versions=$(sql <<<"SELECT default_version, installed_version FROM pg_available_extensions WHERE name = 'vector'")
  echo "pgvector disponible|actif $versions"
  test "$versions" = "$1|$2"
}

check_recall_setting() {
  # PostgreSQL accepte une option inconnue avant le chargement de la bibliothèque.
  # La relire après LOAD dans la même connexion pour éprouver le binaire installé.
  test "$(sql <<<"LOAD 'vector'; SET hnsw.iterative_scan = strict_order; SHOW hnsw.iterative_scan;")" = strict_order
}

boot "$image"
check_versions "$version" "$version"
check_recall_setting
logs=$(docker logs "$container" 2>&1)
[[ "$logs" != *pgvector-verification-required* ]]
stop_test

# Sur une copie de l'image réservée à ce test, réinstaller le paquet signé
# d'Ubuntu 24.04 qui équipait les anciens volumes. Ne pas modifier le catalogue
# à la main pour simuler un numéro de version.
old=$(docker build -q --build-arg "IMAGE=$image" - <<'DOCKER'
ARG IMAGE
FROM ${IMAGE}
RUN apt-get update && apt-get install -y --no-install-recommends postgresql-16-pgvector/noble
DOCKER
)
volume=$(docker volume create)
echo "Volume fictif $volume"
mount="type=volume,source=$volume,target=/var/lib/postgresql"
boot "$old" --mount "$mount"
check_versions 0.6.0 0.6.0
sql <<'SQL'
CREATE TABLE temoin_pgvector (valeur vector(3));
INSERT INTO temoin_pgvector VALUES ('[1,2,3]');
CREATE INDEX temoin_hnsw ON temoin_pgvector USING hnsw (valeur vector_l2_ops);
SQL
stop_test

boot "$image" --mount "$mount"
check_versions "$version" 0.6.0
logs=$(docker logs "$container" 2>&1)
[[ "$logs" == *pgvector-verification-required* ]]
stop_test

# Fenêtre de maintenance du guide. Seul PostgreSQL ouvre le volume d'essai.
container=$(docker run --network none --rm -d --user postgres --mount "$mount" \
  --entrypoint /usr/lib/postgresql/16/bin/postgres "$image" \
  -D /var/lib/postgresql/data -c listen_addresses=127.0.0.1)
for attempt in {1..60}; do
  if docker exec -u postgres "$container" /usr/lib/postgresql/16/bin/pg_isready \
    -q -h 127.0.0.1 -U openbot -d openbot; then
    break
  fi
  sleep 1
done
check_versions "$version" 0.6.0
sql <<<"ALTER EXTENSION vector UPDATE TO '$version';"
check_versions "$version" "$version"
check_recall_setting
test "$(sql <<<"SET enable_seqscan = off; SELECT valeur FROM temoin_pgvector ORDER BY valeur <-> '[1,2,3]' LIMIT 1;")" = '[1,2,3]'
stop_test

boot "$image" --mount "$mount"
check_versions "$version" "$version"
logs=$(docker logs "$container" 2>&1)
[[ "$logs" != *pgvector-verification-required* ]]
