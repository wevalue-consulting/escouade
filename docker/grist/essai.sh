#!/usr/bin/env bash
# SPDX-License-Identifier: EUPL-1.2
# Copyright (c) 2026 WeValue Consulting
#
# Essai de bout en bout de la composition Grist (compose.yaml), sur une machine Linux avec Docker
# et runsc déclaré comme runtime supplémentaire (docs/grist.md, Installer gVisor) :
#   1. les images épinglées sont téléchargées avant tout démarrage ;
#   2. Grist démarre sous runsc avec --pull never, sur un réseau interne sans sortie, à côté d'un
#      Keycloak et d'un S3 d'essai (essai/compose.yaml) ;
#   3. runtime, contrôle gVisor de Grist, connexion OIDC, organisation réservée, compte de service
#      et changement de sa clé, bac à sable des formules, REQUEST coupée (essai/essai.py) ;
#   4. sauvegarde, copie vers S3, modification, copie locale effacée, restauration depuis S3,
#      vérification.
# Projet Compose `essai-grist`, aucun port publié, mémoire bornée (Grist 1 Go, Keycloak 1 Go, S3
# 512 Mo, clients 256 Mo). Tout est retiré à la fin, même en cas d'échec : docker compose down -v.
# Sortie : « ESSAI RÉUSSI » et le code 0, ou « ÉCHEC » et les journaux utiles.
#
#   bash docker/grist/essai.sh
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
runtime="${GRIST_RUNTIME:-runsc}"
bac_a_sable="${GRIST_SANDBOX_FLAVOR:-gvisor}"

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

# Journal de Grist sans la clé de démarrage qu'il peut y écrire.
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
  if [ "$code" -eq 0 ]; then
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
runtimes="$(docker info --format '{{json .Runtimes}}')"
if [ "$runtime" = runsc ] && ! grep -q '"runsc"' <<< "$runtimes"; then
  echec "runsc n'est pas un runtime de Docker sur cette machine (docs/grist.md, Installer gVisor)."
fi
if ! grep -qw xsave /proc/cpuinfo; then
  echo "Attention : processeur sans XSAVE ; le bac à sable gVisor de Grist peut refuser de démarrer."
fi
docker compose version
echo "Runtime : $runtime ; bac à sable des formules : $bac_a_sable"
tout down -v --remove-orphans > /dev/null 2>&1 || true
trap fin EXIT

etape "Images épinglées, téléchargées avant tout démarrage"
tout pull --quiet

etape "Démarrage sans téléchargement (--pull never), sur un réseau interne sans sortie"
docker compose up -d --pull never --wait --wait-timeout 300 s3 grist
docker compose run --rm -T s3-seau

etape "Runtime, bac à sable et connexion au démarrage"
conteneur="$(docker compose ps -q grist)"
utilise="$(docker inspect -f '{{.HostConfig.Runtime}}' "$conteneur")"
[ "$utilise" = "$runtime" ] || echec "Grist tourne sous $utilise, pas sous $runtime"
echo "OK : Grist tourne sous $utilise"
journal="$(journal_grist)"
if [ "$bac_a_sable" = gvisor ]; then
  grep -q 'gvisor check ok' <<< "$journal" || echec "Grist n'a pas écrit « gvisor check ok »"
  echo "OK : contrôle gVisor de Grist : $(grep -m 1 -o 'gvisor check ok.*' <<< "$journal")"
else
  echo "Note : bac à sable $bac_a_sable, contrôle gVisor de Grist sans objet"
fi
if grep -q 'Error initializing login middleware' <<< "$journal"; then
  echec "La connexion OIDC n'a pas démarré (Error initializing login middleware)"
fi
echo "OK : connexion OIDC chargée au démarrage"
brut="$(docker compose logs --no-color grist 2> /dev/null)"
if grep -q 'BOOT KEY' <<< "$brut"; then
  echo "Note : Grist a écrit une clé de démarrage (BOOT KEY) dans son journal (guide RSSI)"
else
  echo "Note : aucune clé de démarrage dans le journal de Grist"
fi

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
sh restaurer.sh "$archive"

etape "Vérification après la restauration"
docker compose run --rm -T essai verifier
