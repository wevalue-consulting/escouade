#!/usr/bin/env bash
# SPDX-License-Identifier: EUPL-1.2
# Copyright (c) 2026 WeValue Consulting
#
# Essai d'intégration de l'agenda CalDAV (#1051) contre un serveur Radicale jetable.
#
#   bash scripts/essai-agenda-caldav.sh            (depuis server/)
#
# Lance Radicale dans un seul conteneur (128 Mo de mémoire, données en mémoire, écoute sur
# 127.0.0.1 seulement), avec les comptes fictifs et les droits de
# `tests/fixtures/caldav/radicale/` : `alice` lit et écrit `travail`, ne fait que lire `service`, et ne
# voit que les disponibilités de `collegue` (droit `f`, #1330).
# Puis `tests/caldav-live.test.ts` dépose les événements fictifs de `tests/fixtures/caldav/objets/`
# et joue les cas de l'issue. Le conteneur s'arrête et disparaît à la fin, données comprises.
# Aucun appel ne sort de la machine, et aucun modèle n'est appelé.
set -euo pipefail

IMAGE="tomsquest/docker-radicale:3.9.3.1@sha256:8f25c3b88ec5993184590434d3c13f6c9f9717be96e386aa3b50b4feca8487d1"
PORT="${CALDAV_ESSAI_PORT:-5232}"
NOM="escouade-caldav-essai-$$"
ICI="$(cd "$(dirname "$0")/.." && pwd)"

docker run -d --rm --name "$NOM" --memory 128m \
  -p "127.0.0.1:${PORT}:5232" \
  -v "$ICI/tests/fixtures/caldav/radicale:/config:ro" \
  --tmpfs /data:uid=2999,gid=2999,mode=0700 \
  "$IMAGE" >/dev/null
trap 'docker stop "$NOM" >/dev/null 2>&1 || true' EXIT

for _ in $(seq 1 30); do
  if curl -s -o /dev/null "http://127.0.0.1:${PORT}/.web/"; then break; fi
  sleep 1
done

cd "$ICI"
CALDAV_LIVE_URL="http://127.0.0.1:${PORT}/" bun test tests/caldav-live.test.ts
