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
# Épinglée par son condensat, comme l'image de la racine : ce service détient les identifiants PISTE.
FROM oven/bun:1.4.3@sha256:ec06c3b6cea04192ae6770c434f668ca41d343ad19fa6472216c7b48be39c598

WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY src ./src

USER bun
# Escouade (#994) : aucun rapport de plantage de Bun vers bun.report. Bun lit `DO_NOT_TRACK` dans
# l'environnement reçu au lancement (`tests/do-not-track.test.ts`).
ENV DO_NOT_TRACK=1
ENV JUDILIBRE_MCP_PORT=8080
# Le conteneur tourne en lecture seule (`compose.yaml`) : pas de cache de transpilation à écrire.
ENV BUN_RUNTIME_TRANSPILER_CACHE_PATH=0
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD ["bun", "-e", "const r = await fetch('http://127.0.0.1:8080/sante'); process.exit(r.ok ? 0 : 1)"]
CMD ["bun", "src/index.ts"]
