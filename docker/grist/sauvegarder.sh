#!/bin/sh
# SPDX-License-Identifier: EUPL-1.2
# Copyright (c) 2026 WeValue Consulting
#
# Sauvegarde de Grist, Grist en service : copie cohérente faite dans le conteneur de Grist
# (sauvegarde/grist.py), archive gardée SAUVEGARDE_JOURS jours sur le volume grist-sauvegardes,
# puis copie vers le S3 compatible de SAUVEGARDE_S3_BUCKET s'il est écrit (sauvegarde/s3.sh).
#
# Chiffrement (docs/grist.md, Sauvegarder) : si SAUVEGARDE_AGE_DESTINATAIRES est écrit, chaque
# archive part vers S3 chiffrée par age vers ces clés publiques, et jamais en clair. Le chiffrement
# se fait ici, sur l'hôte, qui doit avoir `age` (paquet age de Debian et d'Ubuntu) : l'archive sort
# du conteneur de Grist dans le tube, n'est jamais écrite en clair hors du volume, et seule sa forme
# chiffrée passe par un fichier temporaire. La clé privée qui déchiffre n'est pas sur cette machine.
#
# Chaque jour, par cron (docs/grist.md, Sauvegarder) :
#   15 3 * * * /chemin/vers/docker/grist/sauvegarder.sh >> /var/log/grist-sauvegarde.log 2>&1
#
# Lit la composition du dossier courant du script (compose.yaml et .env), ou celle que nomment
# COMPOSE_FILE et COMPOSE_PROJECT_NAME. Code de sortie non nul si la copie, le chiffrement ou
# l'envoi échoue.
set -eu
cd "$(dirname "$0")"

echo "== $(date -u +%Y-%m-%dT%H:%M:%SZ) sauvegarde de Grist"
archive="$(docker compose exec -T grist python3 /opt/escouade/grist.py sauvegarder)"
echo "Archive locale : $archive"

# Lus par le service `sauvegarde`, comme le reste de la destination : une seule source, le .env de
# la composition. Vide sans destination S3 ou sans chiffrement demandé.
destinataires="$(docker compose run --rm --no-deps -T sauvegarde destinataires)"
if [ -z "$destinataires" ]; then
  docker compose run --rm --no-deps -T sauvegarde envoyer
  echo "Sauvegarde terminée : $archive"
  exit 0
fi

if ! command -v age > /dev/null 2>&1; then
  echo "SAUVEGARDE_AGE_DESTINATAIRES est écrit, mais age n'est pas installé sur l'hôte (apt install age) : rien n'est envoyé." >&2
  exit 1
fi
set --
for cle in $destinataires; do
  set -- "$@" -r "$cle"
done

travail="$(mktemp -d)"
trap 'rm -rf "$travail"' EXIT
# Sous dash, `trap … EXIT` ne joue pas quand un signal tue le script : on sort proprement à la place,
# pour que le dossier de travail (archives chiffrées seulement) soit retiré.
trap 'exit 1' INT TERM HUP

# Comme `envoyer` en clair : chaque archive du volume local (moins de SAUVEGARDE_JOURS jours) qui
# n'est pas encore sur S3, pour rattraper un envoi manqué.
deja="$(docker compose run --rm --no-deps -T sauvegarde lister)"
# Jamais une commande dans un tube sans pipefail : `set -e` ne verrait que le code de la dernière.
liste="$(docker compose exec -T grist python3 /opt/escouade/grist.py lister)"
locales="$(printf '%s\n' "$liste" | cut -f1)"
nombre() {
  case "$1" in
    '' | *[!0-9]*) return 1 ;;
  esac
}
for nom in $locales; do
  if printf '%s\n' "$deja" | grep -qxF "$nom.age"; then
    continue
  fi
  taille="$(docker compose exec -T grist stat -c %s "/sauvegardes/$nom")"
  # Sans pipefail en sh : le code de la lecture est gardé à part. Une lecture en échec, ou une
  # sortie pas plus grande que l'archive (age ajoute un en-tête et 16 octets par bloc de 64 Kio),
  # dit une archive incomplète, et rien n'est envoyé.
  {
    lecture=0
    docker compose exec -T grist cat "/sauvegardes/$nom" || lecture=$?
    echo "$lecture" > "$travail/lecture"
  } | age "$@" > "$travail/$nom.age"
  chiffree="$(wc -c < "$travail/$nom.age")"
  chiffree="$(printf '%s' "$chiffree" | tr -d ' ')"
  if [ "$(cat "$travail/lecture")" != 0 ] || ! nombre "$taille" || ! nombre "$chiffree" \
    || [ "$chiffree" -le "$taille" ]; then
    echo "Chiffrement de $nom incomplet ($chiffree octets pour $taille) : rien n'est envoyé." >&2
    exit 1
  fi
  docker compose run --rm --no-deps -T sauvegarde envoyer-chiffre "$nom.age" < "$travail/$nom.age"
  rm -f "$travail/$nom.age"
done

# L'archive du jour doit être sur S3, chiffrée : sinon, échec, quelle qu'en soit la raison.
apres="$(docker compose run --rm --no-deps -T sauvegarde lister)"
if ! printf '%s\n' "$apres" | grep -qxF "$archive.age"; then
  echo "ÉCHEC : $archive.age absente de S3 après l'envoi." >&2
  exit 1
fi
echo "Sauvegarde terminée, chiffrée vers S3 : $archive"
