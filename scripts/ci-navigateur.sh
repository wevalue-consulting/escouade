#!/usr/bin/env bash
# SPDX-License-Identifier: EUPL-1.2
# Copyright (c) 2026 WeValue Consulting
#
# Installe le Chromium de Playwright sur un runner de la CI, avec les paquets qu'il demande.
#
# À la place de `playwright install --with-deps`, dont l'`apt-get` lit toutes les sources du runner :
# un 403 de packages.microsoft.com (#1339) ou l'archive Ubuntu absente (#964) y faisait échouer les
# jobs « navigateur réel », et sortait des PR de la file de fusion. `docker/apt-miroirs` ne lit que
# l'archive Ubuntu, change de miroir quand il est lent, et échoue en disant pourquoi.
#
# `--no-shell`, comme l'image : les tests sans fenêtre prouvent que rien ne demande ce shell.
set -euo pipefail
cd "$(dirname "$0")/../agent-computer"
sudo env "PATH=$PATH" "GITHUB_ACTIONS=${GITHUB_ACTIONS:-}" APT_DELAI=60 \
  ../docker/apt-miroirs navigateur bunx playwright
bunx playwright install --no-shell chromium
