#!/bin/sh
# SPDX-License-Identifier: EUPL-1.2
# Copyright (c) 2026 WeValue Consulting
#
# Restaure Grist depuis une archive de sauvegarde (docs/grist.md, Restaurer) :
#
#   ./restaurer.sh grist-AAAAMMJJTHHMMSSZ.tar.gz
#
# 1. L'archive est prise sur le volume local, ou rapportée du S3 de SAUVEGARDE_S3_BUCKET.
# 2. Elle est vérifiée, Grist encore en marche : contenu attendu, empreintes, intégrité de chaque
#    base, version de Grist. Une archive refusée ne l'arrête pas.
# 3. Grist est arrêté ; l'archive est vérifiée de nouveau, les données en place sont gardées dans
#    /persist/avant-restauration-<date> (rien n'est effacé), puis celles de l'archive installées.
# 4. Grist redémarre sur les données de l'archive (cinq minutes au plus pour être prêt).
#
# En cas d'échec après l'arrêt, Grist reste arrêté : lire le message, puis suivre docs/grist.md
# (Restaurer, Revenir en arrière). Grist ne redémarre pas si le fournisseur d'identité est
# injoignable. Les noms des archives :
#   docker compose exec grist python3 /opt/escouade/grist.py lister   (volume local)
#   docker compose run --rm sauvegarde lister                         (S3)
set -eu
cd "$(dirname "$0")"

archive="${1:-}"
if [ -z "$archive" ]; then
  echo "Usage : restaurer.sh grist-AAAAMMJJTHHMMSSZ.tar.gz" >&2
  exit 2
fi

echo "== $(date -u +%Y-%m-%dT%H:%M:%SZ) restauration de Grist depuis $archive"
docker compose run --rm --no-deps -T sauvegarde preparer "$archive"
docker compose run --rm --no-deps -T --entrypoint python3 grist /opt/escouade/grist.py verifier "$archive"

arrete=0
signaler() {
  code=$?
  if [ "$code" -ne 0 ] && [ "$arrete" -eq 1 ]; then
    echo "ÉCHEC de la restauration (code $code), après l'arrêt de Grist : il n'est pas reparti normalement." >&2
    echo "Les données d'avant sont en place, ou dans /persist/avant-restauration-<date> si le message" >&2
    echo "ci-dessus le dit. Suivre docs/grist.md (Restaurer, Revenir en arrière)." >&2
  fi
}
trap signaler EXIT

docker compose stop grist
arrete=1
docker compose run --rm --no-deps -T --entrypoint python3 grist /opt/escouade/grist.py restaurer "$archive"
docker compose up -d --wait --wait-timeout 300 grist
arrete=0
echo "Grist a redémarré sur $archive. Vérifier, puis retirer les anciennes données (docs/grist.md, Restaurer)."
