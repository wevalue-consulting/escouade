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
#                      cycle de vie du bucket (docs/grist.md). Refusé quand le chiffrement est
#                      demandé (SAUVEGARDE_AGE_DESTINATAIRES) : aucune archive en clair ne part.
#   destinataires      les destinataires age de SAUVEGARDE_AGE_DESTINATAIRES, un par ligne, quand
#                      une destination S3 est écrite ; rien sinon. Lu par ../sauvegarder.sh.
#   envoyer-chiffre <archive>.age
#                      dépose sur S3 l'archive chiffrée lue sur l'entrée standard (chiffrée par age
#                      sur l'hôte, par ../sauvegarder.sh). Refuse ce qui n'est pas un fichier age.
#                      Ne remplace rien : une archive déjà là n'est pas renvoyée.
#   preparer <archive> rend l'archive disponible dans /sauvegardes pour une restauration : déjà
#                      là, ou rapportée de S3. Une archive chiffrée ne se déchiffre pas ici : la clé
#                      privée n'est pas sur cette machine (docs/grist.md, Restaurer).
#   rapporter <archive>.age
#                      écrit sur la sortie standard l'archive chiffrée prise sur S3, pour la
#                      déchiffrer là où est la clé privée.
#   deposer <archive>  range dans /sauvegardes l'archive en clair lue sur l'entrée standard, une
#                      fois déchiffrée, pour ../restaurer.sh. Ne remplace rien.
#   lister             les archives présentes sur S3, en clair ou chiffrées.
#
# Sans SAUVEGARDE_S3_BUCKET, les sauvegardes restent sur le volume local : `envoyer` le dit et
# réussit.
set -eu

# Le volume grist-sauvegardes. SAUVEGARDE_DOSSIER, comme dans grist.py, pour les tests seulement.
local_dir="${SAUVEGARDE_DOSSIER:-/sauvegardes}"
bucket="${SAUVEGARDE_S3_BUCKET:-}"
dest="dest:${bucket}/${SAUVEGARDE_S3_PREFIXE:-grist}"
ENTETE_AGE="age-encryption.org/v1"

sans_s3() {
  [ -z "$bucket" ]
}

chiffrement_demande() {
  [ -n "$(printf '%s' "${SAUVEGARDE_AGE_DESTINATAIRES:-}" | tr -d ', \t\n')" ]
}

# Les destinataires age (clés publiques age1…), séparés par des virgules ou des espaces. Une clé
# publique n'est pas un secret ; la clé privée qui déchiffre ne vient jamais sur cette machine.
destinataires() {
  for cle in $(printf '%s' "${SAUVEGARDE_AGE_DESTINATAIRES:-}" | tr ',' ' '); do
    case "$cle" in
      age1 | age1*[!0-9a-z]*) ;;
      age1*)
        printf '%s\n' "$cle"
        continue
        ;;
    esac
    echo "SAUVEGARDE_AGE_DESTINATAIRES : « $cle » n'est pas une clé publique age (age1…)." >&2
    return 2
  done
}

nom_valide() {
  case "$1" in
    */* | *[!A-Za-z0-9._-]*) return 1 ;;
    grist-????????T??????Z.tar.gz) return 0 ;;
    *) return 1 ;;
  esac
}

nom_chiffre_valide() {
  case "$1" in
    *.age) nom_valide "${1%.age}" ;;
    *) return 1 ;;
  esac
}

# Appelée dans un `if`, où `set -e` ne joue pas : un échec de rclone arrête le script, au lieu de
# passer pour « absente ».
sur_s3() {
  trouve="$(rclone lsf "$dest" --include "$1")" || exit 1
  [ -n "$trouve" ]
}

# Sous dash, `trap … EXIT` ne joue pas quand un signal tue le script : on sort proprement à la place.
trap 'exit 1' INT TERM HUP

case "${1:-}" in
  envoyer)
    if sans_s3; then
      echo "Pas de destination S3 (SAUVEGARDE_S3_BUCKET vide) : les sauvegardes restent sur le volume local." >&2
      exit 0
    fi
    if chiffrement_demande; then
      echo "Chiffrement demandé (SAUVEGARDE_AGE_DESTINATAIRES) : aucune archive en clair n'est envoyée. Passer par sauvegarder.sh." >&2
      exit 1
    fi
    rclone copy "$local_dir" "$dest" \
      --include 'grist-*.tar.gz' \
      --max-age "${SAUVEGARDE_JOURS:-30}d" \
      --immutable \
      -v
    echo "Copiées vers $dest : les archives de moins de ${SAUVEGARDE_JOURS:-30} jours." >&2
    ;;
  destinataires)
    if sans_s3; then
      exit 0
    fi
    destinataires
    ;;
  envoyer-chiffre)
    nom="${2:-}"
    if ! nom_chiffre_valide "$nom"; then
      echo "Nom attendu : grist-AAAAMMJJTHHMMSSZ.tar.gz.age, sans dossier" >&2
      exit 2
    fi
    if sans_s3; then
      echo "Pas de destination S3 (SAUVEGARDE_S3_BUCKET vide) : rien à envoyer." >&2
      exit 1
    fi
    attente="$(mktemp)"
    trap 'rm -f "$attente"' EXIT
    cat > "$attente"
    if [ "$(head -c ${#ENTETE_AGE} "$attente")" != "$ENTETE_AGE" ]; then
      echo "Refusé : $nom n'est pas un fichier chiffré par age. Rien n'est envoyé." >&2
      exit 1
    fi
    if sur_s3 "$nom"; then
      echo "Déjà sur S3, rien n'est remplacé : $nom" >&2
      exit 0
    fi
    rclone copyto "$attente" "$dest/$nom" --immutable
    echo "Chiffrée, copiée vers $dest : $nom" >&2
    ;;
  rapporter)
    nom="${2:-}"
    if ! nom_chiffre_valide "$nom"; then
      echo "Nom attendu : grist-AAAAMMJJTHHMMSSZ.tar.gz.age, sans dossier" >&2
      exit 2
    fi
    if sans_s3; then
      echo "Pas de destination S3 (SAUVEGARDE_S3_BUCKET vide)." >&2
      exit 1
    fi
    rclone cat "$dest/$nom"
    ;;
  deposer)
    archive="${2:-}"
    if ! nom_valide "$archive"; then
      echo "Nom attendu : grist-AAAAMMJJTHHMMSSZ.tar.gz, sans dossier" >&2
      exit 2
    fi
    if [ -e "$local_dir/$archive" ]; then
      echo "$archive est déjà sur le volume local : rien n'est remplacé." >&2
      exit 1
    fi
    umask 077
    attente="$local_dir/.depot-$archive"
    trap 'rm -f "$attente"' EXIT
    cat > "$attente"
    # Une archive gzip commence par 1f 8b ; une archive encore chiffrée, par « age-encryption ».
    if [ "$(head -c 2 "$attente" | od -An -tx1 | tr -d ' \n')" != "1f8b" ]; then
      echo "Refusé : ce n'est pas une archive en clair (gzip). La déchiffrer d'abord (age -d)." >&2
      exit 1
    fi
    mv "$attente" "$local_dir/$archive"
    echo "Archive déposée sur le volume local : $archive" >&2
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
    if ! sur_s3 "$archive" && sur_s3 "$archive.age"; then
      echo "$archive absente du volume local. Sur S3, elle est chiffrée ($archive.age), et la clé" >&2
      echo "privée n'est pas sur cette machine. La rapporter, la déchiffrer là où est la clé, la" >&2
      echo "déposer, puis relancer restaurer.sh (docs/grist.md, Restaurer une archive chiffrée) :" >&2
      echo "  docker compose run --rm --no-deps -T sauvegarde rapporter $archive.age > $archive.age" >&2
      echo "  age -d -i <clé privée> $archive.age | docker compose run --rm --no-deps -T sauvegarde deposer $archive" >&2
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
    rclone lsf "$dest" --include 'grist-*.tar.gz' --include 'grist-*.tar.gz.age'
    ;;
  *)
    echo "Usage : s3.sh envoyer | destinataires | envoyer-chiffre <archive>.age | preparer <archive> | rapporter <archive>.age | deposer <archive> | lister" >&2
    exit 2
    ;;
esac
