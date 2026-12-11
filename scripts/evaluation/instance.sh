#!/usr/bin/env bash
# SPDX-License-Identifier: EUPL-1.2
# Copyright (c) 2026 WeValue Consulting
#
# Une instance d'évaluation jetable d'Escouade (spec 06, « Ce qu'on ajoute », 1), le lanceur dans son
# espace réseau, puis plus rien : tout est détruit à la fin, même en cas d'échec.
#
#   bash scripts/evaluation/instance.sh \
#     --image escouade:v0.2.6 \
#     --cle /run/escouade-eval/cle.env \
#     --reglages config/escouade.env \
#     --resultats /var/tmp/evaluation/2026-12-05-pari-pilote \
#     --plafond 40 --prix 2,8,0.2 --prix-source "page des prix du fournisseur, lue le 2026-12-04" \
#     -- --pilote
#
# Ce qu'il démarre, sous des noms à lui (`escouade-eval-<date>-<pid>`) :
#   - un réseau interne, sans sortie, pour la base et l'instance ; un second réseau, de sortie, pour
#     l'instance seule (son fournisseur de modèles) ;
#   - une Postgres pgvector:pg17, données en mémoire (tmpfs), 1 Go ;
#   - les migrations, puis Escouade (l'image donnée), 2,5 Go et 2 processeurs, en mode un seul
#     administrateur, sans fournisseur d'identité, sans port publié : elle ne répond qu'à 127.0.0.1
#     de son propre espace réseau. Le paquet d'essai `evaluation/paquet-pari` est monté en lecture ;
#   - le lanceur, dans l'espace réseau de l'instance (`--network container:`), 512 Mo, depuis la même
#     image, avec `scripts/evaluation` et `evaluation/` des sources montés en lecture.
# Tous ont `--oom-score-adj 500` et `--cpu-shares 512`, comme les essais : si la mémoire manque, le
# noyau tue l'évaluation avant l'instance en service, qui passe aussi avant elle pour le processeur.
# Aucun volume nommé : rien n'est partagé avec l'instance en service.
#
# LA CLÉ. `--cle` est un fichier d'environnement (0600) qui porte la clé du fournisseur
# (OPENAI_API_KEY=…). Ce script ne le lit pas et ne l'affiche jamais : il le passe à Docker par
# `--env-file`, au seul conteneur d'Escouade. Le lanceur ne la reçoit pas. Ce script ne supprime pas
# ce fichier : celui qui l'a écrit le supprime (scripts/evaluation-vm.sh, dépôt de l'instance).
#
# LES RÉGLAGES. `--reglages` est un fichier d'environnement sans secret, par exemple celui de
# l'instance en service. Seuls les réglages du modèle en sont repris (liste REGLAGES_ADMIS) : un
# fournisseur d'identité, une adresse publique ou une clé n'y passent jamais. Leurs noms écartés sont
# dits, jamais leurs valeurs.
#
# LE PLAFOND. Le lanceur s'arrête au plafond ; en filet, l'instance pose BOT_DAILY_TOKEN_BUDGET au
# plafond divisé par le prix plein de l'entrée (spec 06, « Le plafond »).
#
# Après `--`, les options du lanceur (`--pilote`, `--graine`, `--tache-pilote`). Les résultats du
# pilote se donnent ici, par `--pilote-resultats`, monté en lecture.
#
# Code de sortie : celui du lanceur (0 terminé, 2 refusé, 3 arrêté), ou 2 si ce script refuse avant de
# démarrer quoi que ce soit, ou 1 si l'instance ne démarre pas.
set -euo pipefail

usage() {
  sed -n '5,14p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 2
}
refuser() {
  echo "instance.sh : $*" >&2
  exit 2
}

image="" cle="" reglages="" resultats="" plafond="" prix="" prix_source="" pilote_resultats="" commit=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --image) image="${2:-}"; shift 2 ;;
    --cle) cle="${2:-}"; shift 2 ;;
    --reglages) reglages="${2:-}"; shift 2 ;;
    --resultats) resultats="${2:-}"; shift 2 ;;
    --plafond) plafond="${2:-}"; shift 2 ;;
    --prix) prix="${2:-}"; shift 2 ;;
    --prix-source) prix_source="${2:-}"; shift 2 ;;
    --pilote-resultats) pilote_resultats="${2:-}"; shift 2 ;;
    --commit) commit="${2:-}"; shift 2 ;;
    --) shift; break ;;
    -h|--help) usage ;;
    *) refuser "option inconnue : $1" ;;
  esac
done
for arg in "$@"; do
  case "$arg" in
    --resultats|--pilote-resultats|--evaluation|--plafond|--prix|--prix-source)
      refuser "$arg se donne à instance.sh, pas au lanceur." ;;
  esac
done

[ -n "$image" ] && [ -n "$cle" ] && [ -n "$reglages" ] && [ -n "$resultats" ] || usage
[ -n "$plafond" ] && [ -n "$prix" ] && [ -n "$prix_source" ] || usage
command -v docker > /dev/null || refuser "docker est introuvable."

racine="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
[ -f "$racine/scripts/evaluation/lancer.ts" ] || refuser "sources incomplètes : $racine/scripts/evaluation/lancer.ts manque."
[ -d "$racine/evaluation/paquet-pari" ] || refuser "le paquet d'essai $racine/evaluation/paquet-pari manque."

# La clé : un fichier ordinaire, lisible de son seul propriétaire. Jamais lu ici.
[ -f "$cle" ] || refuser "le fichier de clé $cle n'existe pas."
case "$(stat -c '%a' "$cle")" in
  600|400) ;;
  *) refuser "le fichier de clé $cle doit être en 0600 (lisible de son seul propriétaire)." ;;
esac
[ -f "$reglages" ] || refuser "le fichier de réglages $reglages n'existe pas."
[ -z "$pilote_resultats" ] || [ -f "$pilote_resultats/serie.json" ] \
  || refuser "--pilote-resultats : $pilote_resultats/serie.json n'existe pas."

# Le plafond et le prix de l'entrée donnent le budget journalier de l'instance, en jetons.
budget="$(awk -v p="$plafond" -v x="$prix" 'BEGIN {
  split(x, parts, ","); e = parts[1] + 0
  if (p + 0 <= 0 || e <= 0) { exit 1 }
  printf "%d", (p / e) * 1000000
}')" || refuser "--plafond et --prix : des nombres plus grands que zéro."

mkdir -p "$resultats"
[ -z "$(ls -A "$resultats")" ] || refuser "$resultats n'est pas vide : rien n'est écrit par-dessus."
resultats="$(cd "$resultats" && pwd)"

docker image inspect "$image" > /dev/null 2>&1 || refuser "l'image $image n'est pas sur cette machine."
if [ -z "$commit" ]; then
  commit="$(docker image inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$image" \
    | sed -n 's/^OPENBOT_BUILD_COMMIT=//p' | head -1)"
fi

# Les réglages du modèle, et eux seuls. Une ligne `NOM=valeur` ; une paire de guillemets autour de la
# valeur est retirée, comme Compose le fait et `docker --env-file` non.
REGLAGES_ADMIS="BOT_PROVIDER BOT_MODEL OPENAI_BASE_URL ANTHROPIC_BASE_URL COPILOTKIT_OPENAI_API MODEL_ALLOWLIST ROUTER_MODEL OPENBOT_GENERATIVE_UI OPENBOT_GENERATIVE_UI_HTML AGENT_COMPUTER_POLICY"

id="escouade-eval-$(date +%Y%m%d%H%M%S)-$$"
reseau="$id"
sortie="$id-sortie"
pg="$id-pg"
app="$id-escouade"
migration="$id-migration"
lanceur="$id-lanceur"
travail="$(mktemp -d "${TMPDIR:-/tmp}/$id.XXXXXX")"
chmod 700 "$travail"
journal_pid=""

nettoyer() {
  local rc=$?
  trap - EXIT INT TERM
  [ -z "$journal_pid" ] || kill "$journal_pid" 2> /dev/null || true
  docker rm -f -v "$lanceur" "$app" "$migration" "$pg" > /dev/null 2>&1 || true
  docker network rm "$reseau" "$sortie" > /dev/null 2>&1 || true
  rm -rf "$travail"
  echo "== $id : instance détruite (conteneurs, réseaux, fichiers de travail)." >&2
  exit "$rc"
}
trap nettoyer EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

: > "$travail/reglages.env"
ecartes=""
while IFS= read -r ligne || [ -n "$ligne" ]; do
  case "$ligne" in ''|'#'*) continue ;; esac
  nom="${ligne%%=*}"
  [ "$nom" != "$ligne" ] || continue
  valeur="${ligne#*=}"
  if [[ " $REGLAGES_ADMIS " == *" $nom "* ]]; then
    case "$valeur" in
      \'*\') valeur="${valeur:1:${#valeur}-2}" ;;
      \"*\") valeur="${valeur:1:${#valeur}-2}" ;;
    esac
    printf '%s=%s\n' "$nom" "$valeur" >> "$travail/reglages.env"
  else
    ecartes="$ecartes $nom"
  fi
done < "$reglages"
[ -z "$ecartes" ] || echo "== réglages écartés (hors modèle) :$ecartes" >&2
modele="$(sed -n 's/^BOT_MODEL=//p' "$travail/reglages.env" | tail -1)"
fournisseur="$(sed -n 's/^BOT_PROVIDER=//p' "$travail/reglages.env" | tail -1)"
adresse="$(sed -n 's/^OPENAI_BASE_URL=//p' "$travail/reglages.env" | tail -1)"
[ -n "$modele" ] || refuser "les réglages ne nomment pas le modèle (BOT_MODEL)."
hote="$(printf '%s' "$adresse" | sed -E 's#^[a-z]+://([^/:]+).*#\1#')"
fournisseur="${fournisseur:-openai}${hote:+ ($hote)}"

mdp="$(head -c 32 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 24)"
url="postgres://escouade:$mdp@$pg:5432/escouade"
umask 077
printf '%s\n' "POSTGRES_DB=escouade" "POSTGRES_USER=escouade" "POSTGRES_PASSWORD=$mdp" > "$travail/pg.env"
printf '%s\n' "DATABASE_URL=$url" > "$travail/migration.env"
# Après les réglages et la clé : ce fichier a le dernier mot.
printf '%s\n' \
  "DATABASE_URL=$url" \
  "KEY_ENCRYPTION_KEY=$(head -c 32 /dev/urandom | base64)" \
  "OPENBOT_SINGLE_USER=true" \
  "THREAD_STORE=postgres" \
  "TENANT_PACKAGE_DIR=/tenant" \
  "BOT_DAILY_TOKEN_BUDGET=$budget" \
  "COPILOTKIT_TELEMETRY_DISABLED=1" \
  "DO_NOT_TRACK=1" \
  "OPENBOT_PRODUCT_TELEMETRY=0" \
  "OPENBOT_MODEL_CAPABILITIES_URL=off" \
  "OPENBOT_MEMORY_SOURCE_DEFAULTS=false" \
  "COMPOSIO_API_KEY=" \
  "ARCADE_API_KEY=" \
  > "$travail/instance.env"
printf '%s\n' \
  "DATABASE_URL=$url" \
  "HOME=/tmp" \
  "EVALUATION_INSTANCE=$id" \
  "EVALUATION_JOURNAL=/journal/serveur.log" \
  "EVALUATION_IMAGE=$image" \
  "EVALUATION_COMMIT=${commit:-inconnu}" \
  "EVALUATION_FOURNISSEUR=$fournisseur" \
  "EVALUATION_MODELE=$modele" \
  > "$travail/lanceur.env"
: > "$travail/journal-serveur.log"
umask 022
chmod 644 "$travail/journal-serveur.log"

BORNES=(--oom-score-adj 500 --cpu-shares 512)

echo "== $id : réseau, base, migrations"
docker network create --internal "$reseau" > /dev/null
docker network create "$sortie" > /dev/null
docker run -d --name "$pg" --network "$reseau" --memory 1024m --memory-swap 1024m "${BORNES[@]}" \
  --tmpfs /var/lib/postgresql/data:rw,mode=1777 --env-file "$travail/pg.env" \
  pgvector/pgvector:pg17 > /dev/null
pret=""
for _ in $(seq 1 60); do
  if docker exec "$pg" pg_isready -U escouade -d escouade > /dev/null 2>&1; then pret=1; break; fi
  sleep 1
done
[ -n "$pret" ] || { echo "instance.sh : la base ne répond pas." >&2; exit 1; }
docker run --rm --name "$migration" --network "$reseau" --memory 1024m --memory-swap 1024m "${BORNES[@]}" \
  --env-file "$travail/migration.env" --entrypoint sh "$image" \
  -c 'cd /app/server && exec bun scripts/migrate.ts' > /dev/null \
  || { echo "instance.sh : les migrations ont échoué." >&2; exit 1; }

echo "== $id : Escouade ($image, modèle $modele)"
docker create --name "$app" --network "$reseau" --memory 2560m --memory-swap 2560m --cpus 2 "${BORNES[@]}" \
  --env-file "$travail/reglages.env" --env-file "$cle" --env-file "$travail/instance.env" \
  -v "$racine/evaluation/paquet-pari:/tenant:ro" "$image" > /dev/null
docker network connect "$sortie" "$app"
docker start "$app" > /dev/null
docker logs -f --timestamps "$app" >> "$travail/journal-serveur.log" 2>&1 &
journal_pid=$!

etat=""
for _ in $(seq 1 180); do
  etat="$(docker inspect -f '{{.State.Health.Status}}' "$app" 2> /dev/null || echo absent)"
  [ "$etat" = healthy ] && break
  [ "$(docker inspect -f '{{.State.Running}}' "$app" 2> /dev/null || echo false)" = true ] \
    || { echo "instance.sh : Escouade s'est arrêtée au démarrage." >&2; exit 1; }
  sleep 2
done
[ "$etat" = healthy ] || { echo "instance.sh : Escouade n'est pas prête après 6 minutes." >&2; exit 1; }

echo "== $id : lanceur"
montages=(
  -v "$racine/scripts/evaluation:/app/scripts/evaluation:ro"
  -v "$racine/evaluation:/app/evaluation:ro"
  -v "$resultats:/resultats"
  -v "$travail/journal-serveur.log:/journal/serveur.log:ro"
)
options=(--resultats /resultats --plafond "$plafond" --prix "$prix" --prix-source "$prix_source")
if [ -n "$pilote_resultats" ]; then
  montages+=(-v "$(cd "$pilote_resultats" && pwd):/pilote:ro")
  options+=(--pilote-resultats /pilote)
fi
rc=0
# En arrière-plan, puis `wait` : un arrêt (INT, TERM) reçu pendant la série déclenche tout de suite le
# nettoyage, au lieu d'attendre la fin du lanceur.
docker run --rm --name "$lanceur" --network "container:$app" --memory 512m --memory-swap 512m "${BORNES[@]}" \
  --user "$(id -u):$(id -g)" --env-file "$travail/lanceur.env" "${montages[@]}" \
  --entrypoint bun "$image" /app/scripts/evaluation/lancer.ts "${options[@]}" "$@" &
wait "$!" || rc=$?
echo "== $id : lanceur terminé, code $rc ; résultats dans $resultats"
exit "$rc"
