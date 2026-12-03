#!/usr/bin/env bash
# SPDX-License-Identifier: EUPL-1.2
# Copyright (c) 2026 WeValue Consulting
# Liste les modèles Albert accessibles avec votre jeton, et leur type.
# Usage : ALBERT_API_KEY=... bash scripts/albert-models.sh
set -euo pipefail
: "${ALBERT_API_KEY:?Définir ALBERT_API_KEY}"
BASE="${ALBERT_BASE_URL:-https://albert.api.etalab.gouv.fr/v1}"
curl -fsS "$BASE/models" -H "Authorization: Bearer $ALBERT_API_KEY" |
  bun -e 'const d=JSON.parse(await Bun.stdin.text());for(const m of d.data)console.log([m.id,m.type??"",m.max_context_length??""].join("\t"))'
