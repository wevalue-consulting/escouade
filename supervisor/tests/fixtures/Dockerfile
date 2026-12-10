# Escouade (#406) : Bun par son empreinte, comme dans les images de l'ordinateur. C'est l'empreinte de
# l'index (amd64 et arm64), que le registre donne sans rien télécharger des couches :
#   docker buildx imagetools inspect oven/bun:<version>-slim
# Docker ne lit que l'empreinte : changer l'étiquette seule laisserait l'ancien Bun. Elle se met à
# jour à la main, par une PR, car aucun robot ne propose de mise à jour dans ce dépôt. Quand Bun monte
# dans `packageManager` (package.json), tests/compose.test.ts échoue tant que l'empreinte de la
# nouvelle version, lue avec la commande ci-dessus, n'est pas ajoutée à sa table
# (`BUN_SLIM_INDEX_DIGESTS`) et posée ici avec son étiquette. Le test ne relit pas le registre :
# qu'une empreinte de la table soit bien celle de sa version, c'est la commande qui le dit.
FROM oven/bun:1.4.3-slim@sha256:14a223fa35747ec728bce300ef85888bc5f7958164d15bbba6a54b22b52a3288
ARG FIXTURE_NAMESPACE
ARG FIXTURE_VARIANT
LABEL openbot.test-fixture=$FIXTURE_NAMESPACE openbot.test-variant=$FIXTURE_VARIANT
# Escouade (#994) : comme toute image qui lance Bun, aucun rapport de plantage vers bun.report
# (`tests/do-not-track.test.ts`).
ENV DO_NOT_TRACK=1
CMD ["bun", "-e", "Bun.serve({port:4100,fetch(request){return new Response('',{status:new URL(request.url).pathname === '/health' ? 200 : 404})}})"]
