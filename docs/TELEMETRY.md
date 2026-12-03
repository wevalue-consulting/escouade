# Télémétrie

**Escouade n'émet aucune télémétrie.** Aucun événement d'usage, aucun identifiant de déploiement,
aucune donnée de conversation ne quitte le déploiement à destination de l'éditeur, de CopilotKit ou
d'un service d'analyse.

## Ce qui a été retiré

OpenBot amont transmettait des événements d'usage à PostHog par l'intermédiaire de l'émetteur de
télémétrie de CopilotKit (exécutions acceptées et terminées, usage des capacités, consultation et
copie des réponses). Dans Escouade :

- `server/src/sovereign-defaults.ts`, importé en premier par le serveur, fixe
  `COPILOTKIT_TELEMETRY_DISABLED=1`, `DO_NOT_TRACK=1`, `OPENBOT_PRODUCT_TELEMETRY=0` et
  `OPENBOT_SELF_HOST_BANNER=false` avant le chargement de toute autre dépendance ;
- `productExportEnabled()` (`server/src/telemetry/product.ts`) renvoie toujours `false`, quelle que
  soit la configuration : aucune variable d'environnement ne permet de réactiver l'export ;
- le contexte analytique transmis à CopilotKit Intelligence n'est plus construit ;
- la route `POST /api/telemetry/product-events` répond `204` sans rien transmettre.

L'ancien fichier de requêtes PostHog (`telemetry-queries.sql`) est conservé dans
[amont-openbot/](amont-openbot/) pour mémoire.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/flux-sombre.svg">
  <img src="assets/flux-clair.svg" alt="Flux sortants : Albert et ProConnect autorisés ; télémétrie, models.dev, CDN public, courtiers et recherche web tierce coupés ; CopilotKit Intelligence jusqu'au lot 2." width="100%">
</picture>

## Ce qui reste local

Le **registre d'audit** est la seule trace de l'activité. Il est conservé dans la base PostgreSQL du
déploiement, consultable dans `/admin/audit` et exportable en JSON ou en CSV. Il n'est transmis à
personne.

## Vérifier

Les flux sortants d'un déploiement sont listés dans le [guide du RSSI](guide/rssi.md). Pour le
contrôler en pratique, filtrer le trafic sortant du serveur et constater que seules les adresses
d'Albert, de ProConnect et, jusqu'au lot 2, de CopilotKit Intelligence sont sollicitées.
