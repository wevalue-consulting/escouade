#!/bin/sh
# SPDX-License-Identifier: EUPL-1.2
# Copyright (c) 2026 WeValue Consulting
#
# Copie des sauvegardes de Grist vers un S3 compatible, et retour. Tourne dans le service
# `sauvegarde` (image rclone) de ../compose.yaml, lancé par ../sauvegarder.sh et ../restaurer.sh.
#
#   envoyer            copie vers S3 les archives de moins de SAUVEGARDE_JOURS jours qui n'y sont
#                      pas encore. Ne supprime ni ne remplace rien là-bas : la clé n'a besoin que
#                      de lire, lister et déposer, et la durée de conservation est une règle de
#                      cycle de vie du bucket (docs/grist.md).
#   preparer <archive> rend l'archive disponible dans /sauvegardes pour une restauration : déjà
#                      là, ou rapportée de S3.
#   lister             les archives présentes sur S3.
#
# Sans SAUVEGARDE_S3_BUCKET, les sauvegardes restent sur le volume local : `envoyer` le dit et
# réussit.
set -eu

local_dir=/sauvegardes
bucket="${SAUVEGARDE_S3_BUCKET:-}"
dest="dest:${bucket}/${SAUVEGARDE_S3_PREFIXE:-grist}"

sans_s3() {
  [ -z "$bucket" ]
}

nom_valide() {
  case "$1" in
    */* | *[!A-Za-z0-9._-]*) return 1 ;;
    grist-????????T??????Z.tar.gz) return 0 ;;
    *) return 1 ;;
  esac
}

case "${1:-}" in
  envoyer)
    if sans_s3; then
      echo "Pas de destination S3 (SAUVEGARDE_S3_BUCKET vide) : les sauvegardes restent sur le volume local." >&2
      exit 0
    fi
    rclone copy "$local_dir" "$dest" \
      --include 'grist-*.tar.gz' \
      --max-age "${SAUVEGARDE_JOURS:-30}d" \
      --immutable \
      -v
    echo "Copiées vers $dest : les archives de moins de ${SAUVEGARDE_JOURS:-30} jours." >&2
    ;;
  preparer)
    archive="${2:-}"
    if ! nom_valide "$archive"; then
      echo "Nom attendu : grist-AAAAMMJJTHHMMSSZ.tar.gz, sans dossier" >&2
      exit 2
    fi
    if [ -f "$local_dir/$archive" ]; then
      echo "Archive présente sur le volume local : $archive" >&2
      exit 0
    fi
    if sans_s3; then
      echo "$archive absente du volume local, et pas de destination S3 pour la rapporter." >&2
      exit 1
    fi
    rclone copyto "$dest/$archive" "$local_dir/$archive"
    echo "Archive rapportée de $dest : $archive" >&2
    ;;
  lister)
    if sans_s3; then
      echo "Pas de destination S3 (SAUVEGARDE_S3_BUCKET vide)." >&2
      exit 1
    fi
    rclone lsf "$dest" --include 'grist-*.tar.gz'
    ;;
  *)
    echo "Usage : s3.sh envoyer | preparer <archive> | lister" >&2
    exit 2
    ;;
esac
