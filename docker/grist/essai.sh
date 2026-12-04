#!/usr/bin/env bash
# SPDX-License-Identifier: EUPL-1.2
# Copyright (c) 2026 WeValue Consulting
#
# Essai de bout en bout de la composition Grist (compose.yaml), sur une machine Linux avec Docker
# (docs/grist.md, Prérequis) :
#   1. les images épinglées sont téléchargées avant tout démarrage ;
#   2. premier démarrage (premier-demarrage.yaml), puis Grist dans sa configuration de service,
#      avec --pull never, sur un réseau interne sans sortie, à côté d'un Keycloak et d'un S3
#      d'essai (essai/compose.yaml) ;
#   3. runtime runc et privilèges réduits du conteneur, contrôle gVisor de Grist, connexion OIDC,
#      clé de démarrage du journal et son retrait, organisation réservée, compte de service et
#      changement de sa clé, bac à sable des formules, REQUEST coupée (essai/essai.py) ;
#   4. sauvegarde, copie vers S3, modification, copie locale effacée, restauration depuis S3,
#      vérification (dont /boot et l'en-tête X-Boot-Key, qui refusent l'ancienne clé de
#      démarrage).
# Projet Compose `essai-grist`, aucun port publié, mémoire bornée (Grist 1 Go, Keycloak 1 Go, S3
# 512 Mo, clients 256 Mo). Tout est retiré à la fin, même en cas d'échec : docker compose down -v.
# Sortie : « ESSAI RÉUSSI » et le code 0, ou « ÉCHEC » et les journaux utiles.
#
#   bash docker/grist/essai.sh
#
# Diagnostic seulement, si le bac à sable gVisor de Grist ne démarre pas (docs/grist.md, Dépanner) :
# ESSAI_PTRACE=1 ajoute la capacité SYS_PTRACE au conteneur, par un fichier de surcharge
# temporaire, sans toucher à compose.yaml. Un tel essai finit par « ESSAI RÉUSSI EN DIAGNOSTIC » :
# il dit ce qui manque, la configuration de service reste à décider.
set -euo pipefail
cd "$(dirname "$0")"

export COMPOSE_PROJECT_NAME=essai-grist
export COMPOSE_FILE=compose.yaml:essai/compose.yaml
# Valeurs d'essai, à ne jamais réutiliser.
export GRIST_URL=http://grist:8484
export GRIST_SESSION_SECRET=essai-session-0123456789abcdef0123456789abcdef
export GRIST_ADMIN_EMAIL=admin@essai.test
export GRIST_OIDC_IDP_ISSUER=http://keycloak:8080/realms/essai
export GRIST_OIDC_IDP_CLIENT_ID=grist
export GRIST_OIDC_IDP_CLIENT_SECRET=essai-grist-secret
export GRIST_MEMOIRE=1g
export SAUVEGARDE_S3_BUCKET=grist-sauvegardes
export SAUVEGARDE_S3_PREFIXE=grist
export SAUVEGARDE_S3_ENDPOINT=http://s3:9000
export SAUVEGARDE_S3_FOURNISSEUR=Minio
export SAUVEGARDE_S3_ACCESS_KEY_ID=essai
export SAUVEGARDE_S3_SECRET_ACCESS_KEY=essai-s3-secret
ptrace="${ESSAI_PTRACE:-0}"
diagnostic=""

tout() {
  docker compose --profile essai --profile sauvegarde "$@"
}

etape() {
  printf '\n== %s\n' "$*"
}

echec() {
  printf '\nÉCHEC : %s\n' "$*" >&2
  exit 1
}

# Journal de Grist sans la clé de démarrage qu'il y écrit.
journal_grist() {
  docker compose logs --no-color grist 2> /dev/null | grep -v 'BOOT KEY' || true
}

fin() {
  code=$?
  if [ "$code" -ne 0 ]; then
    etape "Journaux de Grist et de Keycloak (fin)"
    journal_grist | tail -n 60
    docker compose logs --no-color --tail 30 keycloak 2> /dev/null || true
  fi
  etape "Nettoyage : docker compose down -v"
  tout down -v --remove-orphans > /dev/null 2>&1 || true
  [ -z "$diagnostic" ] || rm -f "$diagnostic"
  if [ "$code" -eq 0 ] && [ -n "$diagnostic" ]; then
    echo "ESSAI RÉUSSI EN DIAGNOSTIC (SYS_PTRACE ajoutée) : pas la configuration de service"
  elif [ "$code" -eq 0 ]; then
    echo "ESSAI RÉUSSI"
  else
    echo "ÉCHEC de l'essai (code $code)" >&2
  fi
  exit "$code"
}

etape "Prérequis"
if [ -f .env ]; then
  echec "docker/grist/.env existe : l'essai le lirait. Le lancer depuis une copie sans .env."
fi
case "$ptrace" in
  0 | 1) ;;
  *) echec "ESSAI_PTRACE vaut 0 (par défaut) ou 1, pas « $ptrace »" ;;
esac
if ! grep -qw xsave /proc/cpuinfo; then
  echo "Attention : processeur sans XSAVE ; le bac à sable gVisor de Grist peut refuser de démarrer."
fi
# Le bac à sable gVisor de Grist suit ses processus par ptrace, sans la capacité SYS_PTRACE : le
# noyau doit le permettre à un parent sur ses enfants (Yama 0 ou 1).
if [ -r /proc/sys/kernel/yama/ptrace_scope ]; then
  echo "Yama ptrace_scope : $(cat /proc/sys/kernel/yama/ptrace_scope) (0 ou 1 attendu)"
fi
docker compose version
tout down -v --remove-orphans > /dev/null 2>&1 || true
trap fin EXIT
if [ "$ptrace" = 1 ]; then
  diagnostic="$(mktemp --suffix .yaml essai/diagnostic.XXXXXX)"
  printf 'services:\n  grist:\n    cap_add: [SYS_PTRACE]\n' > "$diagnostic"
  export COMPOSE_FILE="$COMPOSE_FILE:$diagnostic"
  echo "DIAGNOSTIC : SYS_PTRACE ajoutée ($diagnostic, retiré à la fin)"
fi

etape "Images épinglées, téléchargées avant tout démarrage"
tout pull --quiet

etape "Premier démarrage (premier-demarrage.yaml), sans téléchargement, réseau interne sans sortie"
COMPOSE_FILE="$COMPOSE_FILE:premier-demarrage.yaml" \
  docker compose up -d --pull never --wait --wait-timeout 300 s3 grist
docker compose run --rm -T s3-seau

etape "Grist dans sa configuration de service"
docker compose up -d --pull never --wait --wait-timeout 300 grist

etape "Runtime, privilèges, bac à sable et connexion au démarrage"
conteneur="$(docker compose ps -q grist)"
utilise="$(docker inspect -f '{{.HostConfig.Runtime}}' "$conteneur")"
[ "$utilise" = runc ] || echec "Grist tourne sous $utilise, pas sous runc"
echo "OK : Grist tourne sous runc"
privileges="$(docker inspect -f 'drop={{.HostConfig.CapDrop}} add={{.HostConfig.CapAdd}} opt={{.HostConfig.SecurityOpt}} privilégié={{.HostConfig.Privileged}}' "$conteneur")"
echo "Privilèges du conteneur : $privileges"
grep -Eq 'drop=\[(CAP_)?ALL\]' <<< "$privileges" || echec "toutes les capacités ne sont pas retirées"
grep -q 'no-new-privileges:true' <<< "$privileges" || echec "no-new-privileges absent"
grep -q 'privilégié=false' <<< "$privileges" || echec "conteneur privilégié"
echo "OK : privilèges réduits"
environnement="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$conteneur")"
grep -qx 'GRIST_PERSONAL_ORGS=false' <<< "$environnement" \
  || echec "Grist ne tourne pas avec GRIST_PERSONAL_ORGS=false après le premier démarrage"
echo "OK : sites personnels fermés après le premier démarrage"
journal="$(journal_grist)"
grep -q 'gvisor check ok' <<< "$journal" || echec "Grist n'a pas écrit « gvisor check ok »"
echo "OK : contrôle gVisor de Grist : $(grep -m 1 -o 'gvisor check ok.*' <<< "$journal")"
grep -q 'OIDCConfig: initialized with issuer' <<< "$journal" \
  || echec "Grist n'a pas écrit « OIDCConfig: initialized with issuer »"
echo "OK : $(grep -m 1 -o 'OIDCConfig: initialized with issuer.*' <<< "$journal")"
# La clé de démarrage du journal, jamais affichée : essai.py vérifie ce qu'elle ouvre, puis la
# retire de la base, et la voit refusée après la restauration.
brut="$(docker compose logs --no-color grist 2> /dev/null)"
ligne="$(grep -m 1 -o 'BOOT KEY: [0-9a-f]*' <<< "$brut" || true)"
export ESSAI_CLE_DEMARRAGE="${ligne#BOOT KEY: }"
[ -n "$ESSAI_CLE_DEMARRAGE" ] || echec "Grist n'a pas écrit de clé de démarrage (BOOT KEY), contrairement à sa source"
echo "OK : Grist a écrit sa clé de démarrage (BOOT KEY) dans son journal, comme le dit sa source"

etape "Connexion, organisation réservée, compte de service, bac à sable, REQUEST"
docker compose run --rm -T essai preparer

etape "Sauvegarde et copie vers S3"
sortie="$(sh sauvegarder.sh)"
printf '%s\n' "$sortie"
archive="$(printf '%s\n' "$sortie" | sed -n 's/^Archive locale : //p')"
[ -n "$archive" ] || echec "sauvegarder.sh n'a pas nommé d'archive"
sur_s3="$(docker compose run --rm -T sauvegarde lister)"
grep -qx "$archive" <<< "$sur_s3" || echec "$archive absente de S3"
echo "OK : $archive est sur S3"

etape "Modification après la sauvegarde"
docker compose run --rm -T essai modifier

etape "Copie locale effacée : la restauration doit rapporter l'archive de S3"
docker compose exec -T grist rm -f "/sauvegardes/$archive"

etape "Restauration"
depuis="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
sh restaurer.sh "$archive"
# La clé a été retirée de la base avant la sauvegarde : le Grist redémarré n'en écrit plus.
redemarre="$(docker compose logs --no-color --since "$depuis" grist 2> /dev/null)"
grep -q 'OIDCConfig: initialized with issuer' <<< "$redemarre" \
  || echec "Journal du redémarrage introuvable (OIDCConfig: initialized with issuer)"
if grep -q 'BOOT KEY' <<< "$redemarre"; then
  echec "Grist a écrit une clé de démarrage en redémarrant, après son retrait de la base"
fi
echo "OK : aucune clé de démarrage dans le journal du redémarrage"

etape "Vérification après la restauration"
docker compose run --rm -T essai verifier
