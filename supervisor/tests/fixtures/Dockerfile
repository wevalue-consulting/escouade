# Escouade (#406) : Bun par son empreinte, comme dans les images de l'ordinateur. C'est l'empreinte de
# l'index (amd64 et arm64), que le registre donne sans rien télécharger des couches :
#   docker buildx imagetools inspect oven/bun:<version>-slim
# Elle se met à jour à la main, par une PR : aucun robot ne propose de mise à jour dans ce dépôt. La
# version est celle de `packageManager` (package.json), et tests/compose.test.ts échoue quand Bun
# monte, tant que l'étiquette et l'empreinte d'ici n'ont pas suivi.
FROM oven/bun:1.4.3-slim@sha256:14a223fa35747ec728bce300ef85888bc5f7958164d15bbba6a54b22b52a3288
ARG FIXTURE_NAMESPACE
ARG FIXTURE_VARIANT
LABEL openbot.test-fixture=$FIXTURE_NAMESPACE openbot.test-variant=$FIXTURE_VARIANT
CMD ["bun", "-e", "Bun.serve({port:4100,fetch(request){return new Response('',{status:new URL(request.url).pathname === '/health' ? 200 : 404})}})"]
