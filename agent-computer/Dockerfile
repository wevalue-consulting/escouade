# The Bot's computer installs only the Playwright browser it launches, and carries the built OpenBot
# Recorder for the person's browser it opens (the OpenBot Browser).
#
# The image tag and Playwright dependency must be pinned to the same exact version. Bump both or
# neither.
FROM node:24.18.1-bookworm-slim AS node-toolchain
FROM oven/bun:1.4.3@sha256:ec06c3b6cea04192ae6770c434f668ca41d343ad19fa6472216c7b48be39c598 AS bun-toolchain

# The Recorder, built here from the repository root as the root Dockerfile builds the app: the
# workspace manifests and lockfile first, so a source edit does not reinstall the world, then the
# sources the build reads. It needs the root install because the extension is a workspace and its
# pages are drawn with the app's own components (`app/src`). Only `extension/dist` leaves this stage.
FROM bun-toolchain AS recorder-build
WORKDIR /src
COPY package.json bun.lock ./
COPY tsconfig.base.json bunfig.toml ./
COPY app/package.json app/package.json
COPY server/package.json server/package.json
COPY worker/package.json worker/package.json
COPY shared/package.json shared/package.json
COPY toolkit/package.json toolkit/package.json
COPY extension/package.json extension/package.json
RUN bun install --frozen-lockfile
COPY app/src app/src
COPY shared shared
COPY extension extension
RUN bun run --cwd extension build

FROM ubuntu:24.04

# The Bun image digest pins the amd64/arm64 release bytes, including if its tag changes.
ARG PLAYWRIGHT_VERSION=1.62.1
ENV BUN_INSTALL=/usr/local
ENV PATH="/usr/local/bin:${PATH}"
ENV DEBIAN_FRONTEND=noninteractive
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
# Escouade (#994) : aucun rapport de plantage de Bun vers bun.report, que Bun lit dans l'environnement
# reçu au lancement. Il vaut pour chaque processus de l'image : l'ordinateur, `sortie`, et chaque
# ordinateur que le superviseur crée depuis elle (`tests/do-not-track.test.ts`).
ENV DO_NOT_TRACK=1
# Ubuntu's primary mirror can serve a package index that disagrees with its own release file for
# hours ("File has unexpected size ... Mirror sync in progress?"), and then every build here fails.
# The Azure mirror is public and kept in step, so apt reads from it unless UBUNTU_MIRROR says
# otherwise (arm64 reads ports.ubuntu.com, which this leaves alone). Retries cover a dropped download.
#
# Escouade (#1809) : UBUNTU_MIRROR est une liste, séparée par des espaces. `apt-miroirs` installe les
# paquets de cette image : passé APT_DELAI secondes, ou sur une erreur, il prend le miroir suivant.
# Une liste donnée à la construction remplace celle-ci : aucun autre miroir n'est contacté. Le premier
# miroir reste celui de l'image une fois construite.
ARG UBUNTU_MIRROR="http://azure.archive.ubuntu.com/ubuntu http://archive.ubuntu.com/ubuntu"
ARG APT_DELAI=600
RUN miroir="${UBUNTU_MIRROR%% *}" \
  && sed -i "s#http://archive.ubuntu.com/ubuntu/\?#${miroir}/#; s#http://security.ubuntu.com/ubuntu/\?#${miroir}/#" /etc/apt/sources.list.d/ubuntu.sources \
  && printf 'Acquire::Retries "5";\n' > /etc/apt/apt.conf.d/80-retries
COPY --from=node-toolchain /usr/local /usr/local
COPY --from=bun-toolchain /usr/local/bin/bun /usr/local/bin/bun
COPY docker/apt-miroirs /usr/local/sbin/apt-miroirs
# `--no-shell`: every launch names a Chromium channel (`browser-runtime.ts`), and Playwright runs
# the full build for a named channel even when headless, so the headless shell is never started. It
# was 340 MB unpacked and about 106 MB of every download. The bunx package cache goes too: Bun
# writes it under both BUN_INSTALL and the home directory, 35 MB the image never reads.
RUN apt-miroirs install ca-certificates curl unzip xz-utils \
  && ln -s bun /usr/local/bin/bunx \
  && apt-miroirs navigateur bunx --bun "playwright@${PLAYWRIGHT_VERSION}" \
  && bunx --bun "playwright@${PLAYWRIGHT_VERSION}" install --no-shell chromium \
  && rm -rf /root/.cache /root/.bun /usr/local/install/cache /tmp/* /var/lib/apt/lists/*

WORKDIR /app
# The lockfile as well as the manifest: `--frozen-lockfile` with no lockfile present resolves afresh
# and exits 0, so the file has to be here for the flag to mean anything.
COPY agent-computer/package.json agent-computer/bun.lock ./
RUN bun install --frozen-lockfile

COPY agent-computer/src ./src
# index.ts imports ../../shared/file-download at runtime (shared/computer-control is type-only and
# erased), and the browser routes import ../../shared/openbot-browser and ../../shared/bot-browser,
# so the files they need go where those paths resolve from /app/src.
COPY shared/file-download.ts /shared/file-download.ts
# The OpenBot Browser's contract and a Bot's browser's, which the browser routes check requests
# against. They import zod, and a module resolves its imports from its own directory upward, which
# from /shared never reaches /app/node_modules: so /shared is given that tree to resolve from, rather
# than a second install.
COPY shared/openbot-browser.ts shared/bot-browser.ts /shared/
COPY shared/recorder-extension.ts shared/recorder-extension.json /shared/
# Escouade (#193) : le nom du logiciel, que le filtre du réseau donne comme `realm` de son défi.
COPY shared/product-name.ts /shared/product-name.ts
# Escouade (#550) : l'internet public en plages, que le mandataire de sortie (`src/sortie.ts`, même
# image) admet sous `SORTIE_HOTES=*`.
COPY shared/internet-public.ts /shared/internet-public.ts
# Escouade (#978) : les noms d'une touche, que la liste déroulante ouverte (`src/dropdown-list.ts`)
# lit comme la porte des validations du serveur. Escouade (#1019) : et la coupe d'une touche sur
# « + », que la pression de chaque touche (`src/pression-touche.ts`) prend là.
COPY shared/touches.ts /shared/touches.ts
RUN ln -s /app/node_modules /shared/node_modules

# The built Recorder, put into every person's browser this computer opens. Without it the computer
# still serves Bots and refuses to open a person's browser, saying why.
COPY --from=recorder-build /src/extension/dist /recorder
ENV OPENBOT_RECORDER_DIR=/recorder

# The X server's socket directory and the keysym names its keyboard data needs, as the root Dockerfile
# has them: Xvfb as any user but root refuses to make the first, and xkbcomp warns at every start
# without the second. See docker/x11/XKeysymDB.
RUN install -d -m 1777 /tmp/.X11-unix
COPY docker/x11/XKeysymDB /usr/share/X11/XKeysymDB

# Durable working directory. Bot-produced files that must survive replacement live here.
RUN mkdir -p /workspace
ENV WORKSPACE_DIR=/workspace

ENV PORT=4100
EXPOSE 4100
# Readiness is exposed through Docker health so the supervisor need not know the network route.
HEALTHCHECK --interval=2s --timeout=3s --start-period=2s --retries=30 \
  CMD bun -e "const r = await fetch('http://localhost:4100/health'); process.exit(r.ok ? 0 : 1)"

CMD ["bun", "src/index.ts"]
