# Télémétrie

**Escouade n'émet aucune télémétrie.** Aucun événement d'usage, aucun identifiant de déploiement,
aucune donnée de conversation ne quitte le déploiement à destination de l'éditeur, de CopilotKit ou
d'un service d'analyse.

## Ce qui a été retiré

OpenBot amont transmettait des événements d'usage à PostHog par l'intermédiaire de l'émetteur de
télémétrie de CopilotKit (exécutions acceptées et terminées, usage des capacités, consultation et
copie des réponses). Dans Escouade :

- `server/src/sovereign-defaults.ts`, importé en premier par le serveur, fixe
  `COPILOTKIT_TELEMETRY_DISABLED=1`, `DO_NOT_TRACK=1` et `OPENBOT_PRODUCT_TELEMETRY=0` avant le
  chargement de toute autre dépendance ;
- `productExportEnabled()` (`server/src/telemetry/product.ts`) renvoie toujours `false`, quelle que
  soit la configuration : aucune variable d'environnement ne permet de réactiver l'export ;
- le contexte analytique transmis à CopilotKit Intelligence n'est plus construit, et le mode
  Intelligence est retiré du code (#31) ;
- la route `POST /api/telemetry/product-events` répond `204` sans rien transmettre.

L'ancien fichier de requêtes PostHog (`telemetry-queries.sql`) est conservé dans
[amont-openbot/](amont-openbot/) pour mémoire.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/flux-sombre.svg">
  <img src="assets/flux-clair.svg" alt="Flux sortants : Albert et ProConnect ouverts ; télémétrie coupée ; models.dev, CDN public, courtiers, recherche web tierce et notifications mobiles fermés par défaut ; CopilotKit Intelligence jusqu'à son retrait." width="100%">
</picture>

## Ce qui est fermé par défaut

La télémétrie est coupée sans retour possible. Les flux du tableau ci-dessous, qui quittaient le
déploiement sans décision de personne, sont fermés par défaut : chacun ne s'ouvre que par une
variable que l'exploitant écrit lui-même, et une variable vide compte comme absente. Deux flux
échappent encore à cette règle ; ils sont nommés plus bas, dans « Vérifier ».

| Flux | Ouvert par |
|---|---|
| Capacités des modèles (models.dev) | `OPENBOT_MODEL_CAPABILITIES_URL=<adresse>` (`off` est écrit par `sovereign-defaults.ts`) |
| Interfaces générées (A2UI) : aucune adresse écrite par le modèle ne se charge d'elle-même (un lien, `Link`, s'ouvre au clic de la personne) | `OPENBOT_GENERATIVE_UI=true`, et cette valeur seule (`false` est écrit par `sovereign-defaults.ts`) |
| Interfaces générées en HTML, qui chargent ce que le modèle écrit (CDN public, images, `fetch`, navigation du cadre) | `OPENBOT_GENERATIVE_UI_HTML=true` avec `OPENBOT_GENERATIVE_UI=true`, et ces valeurs seules (`false` est écrit par `sovereign-defaults.ts`) (#490) |
| Composants du Banc d'essai (`custom_*`) dans les conversations, dont le code charge ce que les arguments du modèle nomment (images, `fetch`, navigation du cadre) | `OPENBOT_SANDBOXED_COMPONENTS=true`, et cette valeur seule (`false` est écrit par `sovereign-defaults.ts`) (#1041) |
| Dictée du navigateur (Web Speech API), sans fournisseur de transcription | `OPENBOT_BROWSER_DICTATION=true` (`false` est écrit par `sovereign-defaults.ts`) ; la voix reste alors sur l'appareil, et seul le modèle de la langue est téléchargé par le navigateur auprès de son éditeur |
| Liste des modèles et vérification au démarrage chez OpenAI | `OPENAI_BASE_URL=https://api.openai.com/v1` ; sans elle, ni la liste ni la vérification ne partent vers `api.openai.com` (les conversations, si : voir le guide du RSSI) |
| Voix en direct au protocole OpenAI | `VOICE_PROVIDER=openai-realtime` avec `VOICE_BASE_URL`, obligatoire |
| Recherche web par le SearXNG du déploiement | `SEARXNG_URL`, l'adresse interne de l'instance ; seule la requête part, et SearXNG la transmet aux moteurs de son `settings.yml` |
| Recherche web (Parallel, Exa, Firecrawl) | `OPENBOT_WEB_RESEARCH_VENDORS=parallel,exa,firecrawl` (ou une partie) ; un connecteur déjà en base dont le fournisseur n'est pas nommé est refusé à l'appel |
| Données ouvertes de l'État, par l'application | `OPENBOT_PUBLIC_SOURCES=donnees-ouvertes` (ouverte dans le profil souverain), puis un administrateur ajoute l'application « Données ouvertes » ; le serveur appelle `www.data.gouv.fr`, `tabular-api.data.gouv.fr` et `static.data.gouv.fr` (un fichier hébergé, lu par `read_file`, #877 ; hôtes d'essai avec `DONNEES_OUVERTES_ENVIRONNEMENT=demo`) avec les mots de recherche, les filtres et les identifiants, sans rien de la personne. Par `call_open_api` et `get_api_doc` (#876), il appelle aussi en GET l'hôte d'une API ouverte sans clé d'un producteur « service public » ou « collectivité territoriale », lu dans sa fiche du catalogue, avec le chemin et les paramètres de l'appel. Et, quand l'exploitant a posé leur clé (#878 ; `DONNEES_OUVERTES_CLE_SIRENE`, `DONNEES_OUVERTES_CLE_METEO_FRANCE`, une variable par API, absente ou vide : fermée), `api.insee.fr` sous `/api-sirene/` et `public-api.meteofrance.fr` sous `/public/`, hôtes écrits dans le code, avec la clé de l'exploitant dans l'en-tête de l'API ; et `portail-api.meteofrance.fr` pour la description OpenAPI d'une API de Météo-France, lue sans la clé. Un connecteur déjà en base est refusé à l'appel tant que la source n'est pas nommée |
| Légifrance (DILA), par PISTE | `PISTE_CLIENT_ID`, `PISTE_CLIENT_SECRET` et `legifrance` dans `OPENBOT_PUBLIC_SOURCES`, puis un administrateur ajoute l'application « Légifrance » (#1785) ; le serveur appelle `oauth.piste.gouv.fr` et `api.piste.gouv.fr` (avec `PISTE_ENVIRONMENT=sandbox`, `sandbox-oauth.piste.gouv.fr` et `sandbox-api.piste.gouv.fr`) avec des références, des dates et les mots d'une recherche, sans rien de la personne. Un connecteur déjà en base est refusé à l'appel tant qu'il manque l'une des trois valeurs |
| Courtiers (Composio, Arcade) | `COMPOSIO_API_KEY` ou `ARCADE_API_KEY` |
| Notifications mobiles (Expo) | `OPENBOT_EXPO_PUSH=true` avec `EXPO_PROJECT_ID` |
| Microsoft 365 (Entra, Graph, SharePoint) | `MICROSOFT_365_TENANT_ID` (à défaut `MICROSOFT_OAUTH_TENANT_ID`), puis l'inscription Entra posée par un administrateur ; sans annuaire nommé, ni consentement ni jeton ne partent, et `common` est refusé |

L'apprentissage automatique ([#61](https://github.com/wevalue-consulting/escouade/issues/61))
ajoute un flux vers le modèle par défaut, la même adresse que les conversations : le texte d'une
conversation privée terminée, pour en proposer une compétence à la personne. Il n'est ouvert par
aucune variable : chaque personne l'active pour elle-même, et il est désactivé par défaut.
`APPRENTISSAGE=coupe` le ferme pour toute l'instance. Voir le
[guide du RSSI](guide/rssi.md#lapprentissage-automatique).

Les rapports de plantage de Bun (`bun.report`) sont coupés au lancement de chaque processus Bun :
`DO_NOT_TRACK=1` est dans chaque image (`ENV`), dans chaque service Bun de la composition, dans les
scripts de lancement de l'image tout-en-un et dans `scripts/start.sh`. Bun le lit dans
l'environnement que le processus reçoit à son lancement, pas dans le `process.env` qu'écrit
`sovereign-defaults.ts` (#994 ; voir le [guide du RSSI](guide/rssi.md#ce-qui-sort-du-déploiement)).
Aucun workflow ne publie l'image : l'exploitant la construit depuis ce dépôt et la pousse dans son
registre.

Kubernetes n'est pas pris en charge aujourd'hui. Escouade se déploie en un conteneur, seul ou avec sa
base à côté, avec un seul serveur. Le chart Kubernetes d'OpenBot, qui installait CopilotKit
Intelligence et ses propres flux, est retiré du dépôt (#105).

## Ce qui reste local

Le **registre d'audit** est la seule trace de l'activité. Il est conservé dans la base PostgreSQL du
déploiement, consultable dans `/admin/audit` et exportable en JSON ou en CSV. Il n'est transmis à
personne.

## Vérifier

Les flux sortants connus d'un déploiement sont listés dans le [guide du RSSI](guide/rssi.md), avec
la variable qui ouvre chacun, et celui qui échappe encore à la règle (conversations avec une clé
sans `OPENAI_BASE_URL`). Un collègue IA à une adresse externe n'y échappe plus : seul un
administrateur l'ouvre. Pour le contrôler en pratique, filtrer le trafic sortant du serveur et
constater que seules les adresses d'Albert, de ProConnect et de ce que l'exploitant a ouvert sont
sollicitées par le serveur.
