#!/bin/sh
# SPDX-License-Identifier: EUPL-1.2
# Copyright (c) 2026 WeValue Consulting
#
# Sauvegarde de Grist, Grist en service : copie cohérente faite dans le conteneur de Grist
# (sauvegarde/grist.py), archive gardée SAUVEGARDE_JOURS jours sur le volume grist-sauvegardes,
# puis copie vers le S3 compatible de SAUVEGARDE_S3_BUCKET s'il est écrit (sauvegarde/s3.sh).
#
# Chaque jour, par cron (docs/grist.md, Sauvegarder) :
#   15 3 * * * /chemin/vers/docker/grist/sauvegarder.sh >> /var/log/grist-sauvegarde.log 2>&1
#
# Lit la composition du dossier courant du script (compose.yaml et .env), ou celle que nomment
# COMPOSE_FILE et COMPOSE_PROJECT_NAME. Code de sortie non nul si la copie ou l'envoi échoue.
set -eu
cd "$(dirname "$0")"

echo "== $(date -u +%Y-%m-%dT%H:%M:%SZ) sauvegarde de Grist"
archive="$(docker compose exec -T grist python3 /opt/escouade/grist.py sauvegarder)"
echo "Archive locale : $archive"
docker compose run --rm --no-deps -T sauvegarde envoyer
echo "Sauvegarde terminée : $archive"
