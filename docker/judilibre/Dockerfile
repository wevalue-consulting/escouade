# SPDX-License-Identifier: EUPL-1.2
# Copyright (c) 2026 WeValue Consulting
#
# Escouade (#884) : le serveur MCP Judilibre, en lecture seule. Construit depuis ce dossier :
#
#   docker build -t escouade-judilibre docker/judilibre
#
# Le fichier de verrouillage avec le manifeste : `--frozen-lockfile` installe l'arbre relu, pas ce que
# le registre aurait ce jour-là. Aucun secret dans l'image : les identifiants PISTE et la clé d'accès
# arrivent par l'environnement au démarrage.
FROM oven/bun:1.4.3-alpine

WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY src ./src

USER bun
ENV JUDILIBRE_MCP_PORT=8080
# Le conteneur tourne en lecture seule (`compose.yaml`) : pas de cache de transpilation à écrire.
ENV BUN_RUNTIME_TRANSPILER_CACHE_PATH=0
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD ["bun", "-e", "const r = await fetch('http://127.0.0.1:8080/sante'); process.exit(r.ok ? 0 : 1)"]
CMD ["bun", "src/index.ts"]
