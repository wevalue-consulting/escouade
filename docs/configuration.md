# Configuration

Escouade se configure par des variables d'environnement et par un paquet de configuration (fichiers
YAML). Le serveur valide les deux au démarrage et refuse de démarrer sur une configuration invalide.

Cette page couvre la configuration utile à Escouade. Les variables gardent leur préfixe d'origine
`OPENBOT_`. Les fonctions d'OpenBot non retenues pour Escouade (courtiers Composio et Arcade, Slack et
Teams par OpenTag, SMS Twilio, courriel entrant par Amazon SES, appels vocaux OpenAI ou xAI,
apprentissage automatique, édition personnelle et application de bureau, Web Bot Auth) sont décrites
dans la [référence d'origine, en anglais](amont-openbot/configuration-reference.md).

## Fonctions non retenues : `OPENBOT_UPSTREAM_FEATURES`

Celles qui mènent à un service hors de l'Union européenne, ou à un client qu'Escouade ne livre pas, sont
fermées derrière une seule porte (#206). Sans `OPENBOT_UPSTREAM_FEATURES`,
`server/src/sovereign-defaults.ts` retire de l'environnement les variables de chaque fonction, avant que
tout autre module ne les lise : poser `COMPOSIO_API_KEY` ou `VOICE_PROVIDER` ne rouvre plus rien.
`OPENBOT_UPSTREAM_FEATURES` liste, séparées par des virgules ou des espaces, les clés des fonctions que
l'exploitant rouvre. **Non prise en charge : rouverte à vos risques, sans test ni guide.**

| Fonction | Clé | Variables retirées sans la clé |
|---|---|---|
| Courtier Composio | `composio` | `COMPOSIO_*` ; `OPENBOT_BROKER_PROVIDER` quand elle vaut `composio` |
| Courtier Arcade | `arcade` | `ARCADE_*` ; `OPENBOT_BROKER_PROVIDER` quand elle vaut `arcade` |
| Slack et Teams par OpenTag | `opentag` | `OPENTAG_*`, et les variables de l'ancien Slack direct (`SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, `SLACK_BOT_TOKEN`, `SLACK_TEAM_ID`, `SLACK_SIGNING_SECRET`), qui feraient refuser le démarrage |
| SMS par Twilio | `twilio` | `TWILIO_*`, `DELIVERY_PUBLIC_URL` |
| Courriel entrant par Amazon SES | `inbound-email` | `OPENBOT_INBOUND_EMAIL_*` |
| Voix en direct, OpenAI ou xAI | `voice` | `VOICE_*` |
| Web Bot Auth | `web-bot-auth` | `WEB_BOT_AUTH`, `WEB_BOT_AUTH_*` |
| Édition personnelle | `personal-edition` | `OPENBOT_EDITION` quand elle vaut `personal` |

Une clé inconnue refuse le démarrage : « La fonction “slack” de OPENBOT_UPSTREAM_FEATURES n'existe pas.
Clés admises : composio, arcade, opentag, twilio, inbound-email, voice, web-bot-auth,
personal-edition. » Au démarrage, un avertissement (`variables-non-retenues-ignorees`) nomme chaque
variable retirée, par son nom seul, et les clés qui la rouvriraient. `/api/capabilities` annonce les clés
rouvertes (`upstreamFeatures`, dans l'ordre de la table).

L'application de bureau et l'application mobile ne sont pas livrées, et aucune clé ne les rouvre :
`OPENBOT_DESKTOP_HOST_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `CHATGPT_AUTH_FILE`, `OPENBOT_MODEL_OAUTH_FILE`,
`EXPO_PROJECT_ID`, `EXPO_ACCESS_TOKEN` et `OPENBOT_EXPO_PUSH` sont toujours retirées, et nommées dans
l'avertissement `variables-bureau-mobile-ignorees`. « Abonnement ChatGPT » et « Abonnement Claude » ne
sont jamais annoncés, le relais OAuth vers Google et xAI ne s'ouvre pas, et aucune notification ne part
par Expo.

## Mise en place

```sh
cp .env.example .env
```

Reporter dans `.env` les lignes du profil souverain [`.env.souverain.example`](../.env.souverain.example),
renseigner les valeurs manquantes, puis :

```sh
bash scripts/start.sh
```

## Variables obligatoires du serveur

| Variable | Signification |
|---|---|
| `DATABASE_URL` | Chaîne de connexion PostgreSQL. |
| `KEY_ENCRYPTION_KEY` | Clé de 32 octets en base64 qui chiffre les identifiants stockés. `openssl rand -base64 32`. |

Les conversations vivent dans la base du déploiement, sans aucun service CopilotKit :
`THREAD_STORE=postgres`, ou rien, est le seul mode. `THREAD_STORE=intelligence`, l'ancien mode
d'OpenBot, est retiré du code (#31) : le serveur refuse de démarrer et dit quoi corriger. Les
variables `INTELLIGENCE_*`, `CPK_INTELLIGENCE_*`, `COPILOTKIT_LICENSE_TOKEN` et `OPENBOT_LEARNING_*`
ne servent plus : le code d'Escouade ne les lit plus, et s'il en trouve, le serveur le signale au
démarrage, car un déploiement qui tournait sur Intelligence retrouve alors un historique vide. Le
runtime CopilotKit lit encore `COPILOTKIT_LICENSE_TOKEN` pour décrire sa propre télémétrie, qui est
coupée (`COPILOTKIT_TELEMETRY_DISABLED`, imposée) : rien ne sort.

`MANAGED_AGENT_AG_UI_URL` désigne l'endpoint par défaut des collègues IA créés dans l'interface ; il
exige `MANAGED_AGENT_TOKEN`. Sans lui, un collègue IA sans endpoint propre s'exécute dans le serveur.
`scripts/start.sh` le pointe vers `agent-langgraph` en local.

## Délégation entre collègues IA

| Variable | Signification |
|---|---|
| `BOT_HANDOFF_MAX_DEPTH` | Profondeur maximale d'une chaîne de délégation. `0` désactive la fonction. Valeur par défaut : `1`. |
| `BOT_HANDOFF_MAX_PER_RUN` | Nombre maximal d'autres collègues IA sollicités par une exécution. Valeur par défaut : `3`. |

Les deux refusent au lieu de tronquer, et une valeur qui n'est pas un entier positif ou nul empêche le
démarrage. Quels collègues IA peuvent en solliciter d'autres est un droit, pas une variable : il se
règle sur la page du collègue IA, dans ses compétences et accès, par un
administrateur. Le droit est orienté : pour que deux collègues IA se sollicitent mutuellement, il faut
deux droits.

## Budget de jetons

| Variable | Signification |
|---|---|
| `BOT_DAILY_TOKEN_BUDGET` | Jetons (entrée et sortie) qu'une personne peut consommer sur 24 heures glissantes, tous collègues IA confondus. Le tour suivant est refusé une fois le plafond atteint ; un tour en cours n'est pas coupé. `0` ou absente : aucun plafond. Valeur par défaut : aucune. |
| `BOT_UNMETERED_TURNS` | `refuse` refuse d'avance un tour sur un collègue IA dont Escouade ne mesure pas les jetons (un collègue IA qui n'est pas intégré). `allow` l'admet et compte son exécution zéro. Valeur par défaut : `allow`. |

Une valeur qui n'est pas un entier positif ou nul, ou autre chose que `allow` ou `refuse`, empêche le
démarrage. La consommation se lit dans Administration, Fournisseurs, et le détail par exécution dans
la table `consommation_jetons`. Voir le guide des administrateurs, « Suivre la consommation de jetons
et poser un budget ».

## Variables générales

| Variable | Défaut | Signification |
|---|---|---|
| `PORT` ou `SERVER_PORT` | `3001` | Port du serveur. Les deux, s'ils sont définis, doivent être égaux. |
| `NODE_ENV` | non défini | `production` refuse la clé de chiffrement d'exemple et `AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS=true`. |
| `TENANT_PACKAGE_DIR` | `../examples/service-public` | Dossier du paquet de configuration, relatif à `server/`. `examples/fintech` reste l'exemple d'origine d'OpenBot. L'interface prend son nom du paquet donné à la construction de l'image (`docker build --build-arg TENANT_PACKAGE_DIR=...`, même défaut) ; celui monté au démarrage ne change que ce que dit le serveur. |
| `MCP_ALLOWED_HOSTS` | non défini | Serveurs MCP internes admis (`hôte` ou `hôte:port`, séparés par des virgules). Non défini : seuls les serveurs MCP publics en https sont admis. Pour ces hôtes, le http est accepté. Voir [`docker/mcp/`](../docker/mcp/README.md). |
| `OPENBOT_WEB_RESEARCH_VENDORS` | non défini (fermé) | Fournisseurs de recherche sur le web public offerts dans les connecteurs : `parallel`, `exa`, `firecrawl`, séparés par des virgules. Non défini : aucun. Services hors de l'Union européenne ; voir [Recherche sur le web public](web-research.md). |
| `OPENBOT_CATALOGUE_APPS` | non défini (fermé) | Applications du catalogue que l'exploitant ouvre, par leur clé : `notion`, `google-drive`, séparées par des virgules ou des espaces, casse libre (#996). Non défini : aucune. Une clé inconnue n'ouvre rien, et le démarrage la nomme dans un avertissement (`catalogue-apps-unknown`), sans refuser de démarrer. Fermées, elles ne sont ni proposées dans Administration → Applications, ni ajoutables ; une ligne déjà en base reste affichée, mais ses appels, la relecture de ses outils et la connexion d'un compte sont refusés avant tout envoi. Une ligne ajoutée par adresse sur leur hôte, avant que l'ajout par adresse ne le refuse, est fermée de la même façon. Ouvertes, c'est encore un administrateur qui les ajoute. Voir [Notion](#notion) et [Google Drive](#google-drive). |
| `OPENBOT_PUBLIC_SOURCES` | non défini (fermé) | Sources publiques de l'État que l'exploitant ouvre, par leur nom, séparées par des virgules ou des espaces, casse libre (#1577). Un nom inconnu (`données-ouvertes` accentué, `donnees_ouvertes`) n'ouvre rien, et le démarrage le nomme dans un avertissement du journal (`public-sources-unknown`), sans refuser de démarrer. `donnees-ouvertes` ouvre les données ouvertes de l'État : l'application « Données ouvertes » (`donnees-ouvertes`), qu'un administrateur ajoute ensuite ; l'application appelle aussi, par `call_open_api` et `get_api_doc`, les API ouvertes sans clé des producteurs « service public » ou « collectivité territoriale » du catalogue (#876), et, quand l'exploitant a posé leur clé, celles de Sirene de l'INSEE et de Météo-France (#878, variables `DONNEES_OUVERTES_CLE_*` plus bas). L'entrée du serveur MCP officiel de data.gouv.fr (`datagouv-mcp`) est retirée (#879) : la variable ne l'ouvre plus. `legifrance` ouvre l'application « Légifrance » (#1785), seulement avec `PISTE_CLIENT_ID` et `PISTE_CLIENT_SECRET` (plus bas). Non défini : aucune. Ouverte dans `.env.souverain.example`. Ce qui part et vers qui : guide du RSSI, lignes « Données ouvertes de l'État » et « Légifrance (DILA), par PISTE ». |
| `DONNEES_OUVERTES_ENVIRONNEMENT` | non défini (production) | `demo` : l'application « Données ouvertes » appelle les hôtes d'essai de l'équipe de data.gouv.fr (`demo.data.gouv.fr`, `tabular-api.preprod.data.gouv.fr`, `demo-static.data.gouv.fr`) au lieu de `www.data.gouv.fr`, `tabular-api.data.gouv.fr` et `static.data.gouv.fr` ; les API appelées sont alors celles que donnent les fiches du catalogue d'essai. Toute autre valeur : la production. Relue à chaque appel. |
| `DONNEES_OUVERTES_CLE_SIRENE` | non défini (fermée) | La clé gratuite de l'API Sirene de l'INSEE, que l'exploitant obtient sur le portail des API de l'INSEE (#878). Posée, l'application « Données ouvertes » appelle par `call_open_api` les API Sirene ouvertes du catalogue (3.11 et 4), avec cette clé dans l'en-tête `X-INSEE-Api-Key-Integration`, vers `https://api.insee.fr` sous `/api-sirene/` seulement, quelle que soit l'adresse que donne la fiche. Absente ou vide : fermée. Un secret : dans le coffre de l'instance, jamais dans un fichier du dépôt. Relue à chaque appel. |
| `DONNEES_OUVERTES_CLE_METEO_FRANCE` | non défini (fermée) | La clé gratuite des API de Météo-France, obtenue sur son portail des API (#878). Posée, l'application appelle les API ouvertes de Météo-France du catalogue (observations, vigilance, climatologie, modèles…), avec cette clé dans l'en-tête `apikey`, vers `https://public-api.meteofrance.fr` sous `/public/` seulement. La plupart de leurs fiches donnent la page de l'API sur le portail : l'adresse se lit alors dans sa description OpenAPI, sur `portail-api.meteofrance.fr`, lue sans la clé. Absente ou vide : fermée. Un secret, comme la précédente. Relue à chaque appel. |
| `PISTE_CLIENT_ID` | non défini (fermée) | L'identifiant OAuth de l'application que l'exploitant a créée sur [PISTE](https://piste.gouv.fr), souscrite à l'API Légifrance de la DILA (#1785). Avec `PISTE_CLIENT_SECRET` et `legifrance` dans `OPENBOT_PUBLIC_SOURCES`, il ouvre l'application « Légifrance », qu'un administrateur ajoute ensuite. Absent ou vide : fermée, et la phrase du refus le nomme. Envoyé seulement à l'adresse du jeton de PISTE. Relu à chaque appel. Voir [Brancher Légifrance](guide/administrateurs.md#brancher-légifrance). |
| `PISTE_CLIENT_SECRET` | non défini (fermée) | Le secret de cette application. Comme le précédent. Un secret : dans le coffre de l'instance, jamais dans un fichier du dépôt. |
| `PISTE_ENVIRONMENT` | non défini (production) | `sandbox` : l'application « Légifrance » appelle le bac d'essai de PISTE (`sandbox-oauth.piste.gouv.fr`, `sandbox-api.piste.gouv.fr`), avec les clés d'une application du bac d'essai. Absente ou vide : la production. Toute autre valeur arrête le démarrage. |
| `SEARXNG_URL` | non défini (fermé) | Adresse interne du SearXNG du déploiement, par exemple `http://searxng:8080`. Ouvre l'entrée SearXNG des connecteurs (recherche sur le web public) et la sert à la barre d'adresse de l'écran Navigateur, dont la politique réseau admet alors le nom de SearXNG, et les noms en dessous, sur son port seulement (une adresse IP : elle seule, sur ce port). La navigation d'un collègue IA refuse toujours ce nom, les noms en dessous et les noms internes qui commencent par le même mot ; le filtre de son poste refuse aussi ces noms et l'adresse de SearXNG, sur tout port, quel que soit le nom qui s'y résout (#112) : donnez à SearXNG un nom, une adresse et un port à lui seul. Refusée au démarrage : autre protocole que http(s), identifiant, `?` ou `#`, adresse de métadonnées du cloud. Voir [Recherche sur le web public](web-research.md). |
| `OPENBOT_EXPO_PUSH` | retirée | Notifications vers l'application mobile, par le service d'Expo (`exp.host`, États-Unis). L'application mobile n'est pas livrée : la variable est toujours retirée au démarrage, avec `EXPO_PROJECT_ID` et `EXPO_ACCESS_TOKEN`, même à `true` (#206, voir [Fonctions non retenues](#fonctions-non-retenues--openbot_upstream_features)). Aucun appareil ne s'inscrit et rien n'est envoyé. |
| `DEPLOYMENT_ID` | identifiant du paquet | Nomme le déploiement. |
| `AUDIT_RETENTION_DAYS` | non défini | Durée de conservation du registre d'audit en jours (au moins `1`). Non défini : conservation illimitée. À fixer selon la politique d'archivage de l'administration. Sur un registre protégé, la purge garde au moins la durée écrite à la protection ([Protéger le registre](guide/rssi.md#protéger-le-registre)). |
| `AGENT_STALL_TIMEOUT_MS` | non défini | Durée maximale sans production d'un collègue IA avant que son tour soit clos (`agent.stream_stalled` au registre). `.env.example` propose `60000`. |
| `AGENT_TOOL_TOKEN` | généré par `start.sh` | Secret qu'un collègue IA présente pour rappeler un outil accordé. Sans lui, aucun collègue IA ne peut utiliser d'outil. |
| `OPENBOT_TOOL_URL` | `http://127.0.0.1:3001/api/agent-tools/call` | Adresse où les collègues IA à framework rappellent les outils. |
| `WORKER_SHARED_SECRET` | valeur locale fixe avec `start.sh` | Secret du planificateur de routines. **À définir en production.** |
| `SERVER_INTERNAL_URL` | | Lue par le planificateur : adresse du serveur vue depuis lui. |
| `APP_DIST_DIR` | non défini | Emplacement de l'application compilée, dans l'image de conteneur. |
| `OPENBOT_BROWSER_DICTATION` | `false` (fermé par défaut) | Dictée du navigateur (Web Speech API) quand aucun fournisseur de transcription n'est configuré : `server/src/sovereign-defaults.ts` écrit `false` si la variable est absente ou vide. `true` l'ouvre, sur l'appareil seulement ; toute autre valeur refuse le démarrage. Voir [Dictée du navigateur](#dictée-du-navigateur). |
| `OPENBOT_GENERATIVE_UI` | `false` (fermé par défaut) | Réponses des collègues IA sous forme d'interfaces A2UI qu'ils composent eux-mêmes (`render_ui`), à partir du catalogue de composants d'Escouade : formulaires, tableaux, graphiques, cartes, dessinés par l'application elle-même. `server/src/sovereign-defaults.ts` écrit `false` si la variable est absente ou vide. Seule la valeur `true` les ouvre, sur décision de l'exploitant ; toute autre (`off`, `FALSE`, une faute de frappe) les laisse fermées. **Ce que l'ouverture permet** : ces interfaces, et rien qui charge de lui-même une adresse écrite par le modèle. Un lien (`Link`) ouvre la sienne quand la personne clique dessus, dans un nouvel onglet, comme un lien d'une réponse : `http`, `https` et `mailto` seuls, sans `Referer` ni accès à la page de l'application (`noopener`, `noreferrer`). Leurs composants médias (images, vidéos, sons, `HtmlView`) s'affichent en texte, et une carte (`EntityCard`) sans son image (#433) ; un fond ou une couleur écrits `url(…)` par le modèle (`background`, `hoverBackground`…) sont retirés avant l'affichage (#463). **Ce qu'elle ne permet plus** (#490) : l'interface écrite en HTML par le modèle, que cet interrupteur ouvrait aussi, et dont le cadre charge ce que le modèle a écrit ; elle a désormais le sien, `OPENBOT_GENERATIVE_UI_HTML`, fermé. Voir le [guide du RSSI](guide/rssi.md#ce-qui-sort-du-déploiement). |
| `OPENBOT_GENERATIVE_UI_HTML` | `false` (fermé par défaut) | Réponses des collègues IA sous forme d'une page qu'ils écrivent en HTML, CSS et JavaScript (`generateSandboxedUi`), que le navigateur de la personne dessine dans un cadre isolé du SDK de CopilotKit (`sandbox="allow-scripts"`, sans accès à la session ni aux données du déploiement). `server/src/sovereign-defaults.ts` écrit `false` si la variable est absente ou vide. Ne s'ouvre que par `true`, et seulement avec `OPENBOT_GENERATIVE_UI=true` ; toute autre valeur la laisse fermée, et fermer `OPENBOT_GENERATIVE_UI` la ferme aussi. **Ce que l'ouverture permet** : au navigateur de chaque personne de demander ce que le modèle a écrit, à l'adresse qu'il a choisie, chaîne de requête comprise : une bibliothèque d'un CDN public (la consigne de dessin le lui propose), une image (`src`, `srcset`, `<picture>`), une feuille de style et ses `@import`, une police, un fond, un cadre, un objet, un préchargement, un `fetch`, un `XMLHttpRequest`, un `sendBeacon`, et la navigation du cadre lui-même (`location`, `<meta http-equiv="refresh">`). Le modèle peut écrire ces adresses sous l'influence d'un texte tiers (un courriel, un document, une page lue). Une politique de sécurité du contenu posée dans le cadre arrête ses ressources, mais pas sa navigation : seule la politique de la page qui le contient la règle (`frame-src`), et l'application n'en impose aucune. Mesuré dans Chromium par `app/tests/images-exterieures-navigateur.test.tsx`. **Fermée**, aucune interface en HTML n'est proposée au modèle (ni par le navigateur, ni par le runtime, qui ne l'annonce plus sur `/api/copilotkit/info`) ni dessinée, celles qu'une conversation garde d'avant comprises. Voir le [guide du RSSI](guide/rssi.md#ce-qui-sort-du-déploiement). |
| `OPENBOT_SANDBOXED_COMPONENTS` | `false` (fermé par défaut) | Composants écrits dans le **Banc d'essai** de l'administration (`custom_*`), proposés aux collègues IA et dessinés dans les conversations. `server/src/sovereign-defaults.ts` écrit `false` si la variable est absente ou vide. Seule la valeur `true` les ouvre ; toute autre les laisse fermés. Indépendant des interfaces générées : ce sont des composants que l'instance détient, écrits par un administrateur. **Ce que l'ouverture permet** : leur HTML, leur CSS et leur code tournent dans le même cadre du SDK que l'interface en HTML (`sandbox="allow-scripts"`), qui charge ce qu'ils demandent, et reçoivent par `window.__args` les arguments que le modèle écrit à chaque appel. Un code qui met un de ces arguments dans une adresse (une image, un `fetch`, un lien, `location`) laisse le modèle choisir l'hôte où le navigateur de la personne envoie sa requête, et ce que porte sa chaîne de requête, éventuellement sous l'influence d'un texte tiers. Mesuré dans Chromium par `app/tests/images-exterieures-navigateur.test.tsx` : l'image, le `fetch` et la navigation du cadre partent. Avant de l'ouvrir, relire le code de chaque composant publié. **Fermés**, `/api/sandboxed/published` ne rend aucun composant, le navigateur n'en propose aucun au modèle et n'en dessine aucun, ceux qu'une conversation garde d'avant compris ; le **Banc d'essai** reste ouvert à l'administration, et son **Aperçu** tourne sur les arguments d'exemple de l'administrateur. Voir le [guide du RSSI](guide/rssi.md#ce-qui-sort-du-déploiement). |
| `OPENBOT_MEMORY_SOURCE_DEFAULTS` | `false` (fermé par défaut) | Sources de mémoire automatiques : ouvertes, chaque application qu'une personne connecte avec son compte devient une source de mémoire de ses collègues IA, lue en tâche de fond, à son nom. `server/src/sovereign-defaults.ts` écrit `false` quand la variable est absente ou vide. `true` ou `1` les ouvre, `false` ou `0` les coupe ; toute autre valeur refuse le démarrage. Les couper n'arrête que les nouvelles : les sources déjà adoptées restent, et une personne en ajoute une à la main. Voir le [guide du RSSI](guide/rssi.md). |
| `MEMOIRE_RAPPEL_PAR_SENS` | `actif` | Rappel par sens des mémoires (#8) : le texte de chaque mémoire et celui de chaque recherche dans la mémoire partent à `OPENAI_BASE_URL` suivie de `/embeddings`, avec `OPENAI_API_KEY`, pour leur vecteur. Fermé sans ces deux variables. `coupe` arrête tout appel : la mémoire se rappelle par mots. Toute autre valeur que `actif` ou `coupe` refuse le démarrage. Voir le [guide de l'administrateur](guide/administrateurs.md#le-rappel-par-sens-des-mémoires). |
| `MEMOIRE_MODELE_EMBEDDINGS` | `openweight-embeddings` | Le modèle d'embeddings du rappel par sens : celui d'Albert (bge-m3, 1 024 dimensions). Un modèle d'une autre dimension est refusé, et la mémoire se rappelle par mots. |
| `OPENBOT_ASK_BEFORE_CHANGES_DEFAULT` | `false` | « Vigilance renforcée » (validation avant toute modification) pour une personne qui ne l'a pas encore réglée, dans les deux éditions. `true` ou `1` l'active, `false` ou `0` la désactive ; toute autre valeur refuse le démarrage. Lue au démarrage du serveur (la changer demande un redémarrage), jamais écrite : une personne qui a basculé l'interrupteur, ou changé un autre réglage des validations, garde son choix. `.env.souverain.example` : `true`. Voir le [guide de l'administrateur](guide/administrateurs.md#vigilance-renforcée-par-défaut). |
| `VOICE_BASE_URL` | non défini | Adresse du service de voix en direct au protocole OpenAI, par exemple `https://api.openai.com/v1`. Lue seulement quand `OPENBOT_UPSTREAM_FEATURES` contient `voice` : sinon, toutes les `VOICE_*` sont retirées au démarrage (#206). **Obligatoire** avec `VOICE_PROVIDER=openai-realtime` : sans elle, le serveur refuse de démarrer, et `OPENAI_BASE_URL` ne sert pas de repli. Inutile avec `xai-realtime`, qui nomme xAI. Les autres `VOICE_*` sont décrites dans la [référence d'origine](amont-openbot/configuration-reference.md). |
| `OPENBOT_PRODUCT_TELEMETRY` | `0` (imposé) | Télémétrie ; toujours désactivée dans Escouade. Voir [TELEMETRY.md](TELEMETRY.md). |

`AGENT_TOOL_TOKEN` et `MANAGED_AGENT_TOKEN` forment une paire non interchangeable : le second prouve
l'identité du serveur auprès d'un collègue IA, le premier celle d'un collègue IA auprès du serveur.

## Modèles : Albert

Albert est compatible avec l'API d'OpenAI. Escouade l'utilise par `OPENAI_BASE_URL` :

| Variable | Valeur pour Albert | Signification |
|---|---|---|
| `OPENAI_BASE_URL` | `https://albert.api.etalab.gouv.fr/v1` | Endpoint compatible OpenAI. S'applique à tout le déploiement : collègues IA intégrés, `agent-bot` et `agent-langgraph`. |
| `OPENAI_API_KEY` | jeton Albert | Clé du modèle. Avec `OPENAI_BASE_URL`, elle ouvre aussi la recherche dans les collections Albert du compte, une fois l'application ajoutée et les collections accordées par un administrateur ([guide](guide/administrateurs.md#brancher-les-collections-albert)). |
| `COPILOTKIT_OPENAI_API` | `chat` | API appelée : Chat Completions. |
| `BOT_PROVIDER` | `openai` | Fournisseur des collègues IA à framework. Le harnais à framework (`agent-langgraph`) refuse de démarrer sans l'adresse de ce fournisseur : `OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL` ou `GOOGLE_GENERATIVE_AI_BASE_URL` (#438). |
| `BOT_MODEL` | identifiant Albert | Modèle des collègues IA ; il doit accepter les appels d'outils. |
| `ROUTER_MODEL` | non défini | Modèle qui choisit le collègue IA destinataire d'un message non adressé. Non défini, c'est le modèle des collègues IA : aucun modèle n'est deviné (#175). |
| `MODEL_ALLOWLIST` | non défini | Liste des modèles qu'une équipe peut choisir, `<fournisseur>/<modèle>` séparés par des virgules. Posée, elle fixe la liste blanche au démarrage et l'écran d'administration ne peut plus la modifier. Absente : la liste se règle dans l'écran. Sans effet avec `OPENBOT_SINGLE_USER=true`. Voir le [guide des administrateurs](guide/administrateurs.md#fixer-la-liste-des-modèles-dans-la-configuration). |
| `OPENAI_CONTAINER_BASE_URL` | non défini | Remplace `OPENAI_BASE_URL` dans les conteneurs seulement, s'ils atteignent l'endpoint par une autre route. |
| `MODELES_EN_UE` | `exige` (profil souverain) ; non défini ailleurs | `exige` : chaque adresse de modèle écrite (`OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL`, `GOOGLE_GENERATIVE_AI_BASE_URL`, `OPENAI_CONTAINER_BASE_URL`, `TRANSCRIPTION_BASE_URL`, `OCR_BASE_URL`, `VOICE_*`) doit être servie dans l'Union européenne, sinon le démarrage refuse et dit quoi changer ; une adresse locale ou privée n'est admise que déclarée dans `MODELES_HOTES_UE`, puisqu'elle peut relayer ailleurs ; la liste des modèles autorisés suit la même règle. Non définie, rien n'est exigé. Toute autre valeur refuse le démarrage (#589). |
| `MODELES_HOTES_UE` | non défini | Hôtes que l'exploitant sait servis dans l'Union européenne, noms ou adresses seuls séparés par des virgules (`modeles.exemple.fr`, `ollama`, `10.0.0.5`, `fd12::1`). Albert et l'adresse européenne de Mistral n'ont pas besoin d'y être. Avec `MODELES_EN_UE=exige`, une adresse locale ou privée (`localhost`, `host.docker.internal`, un service de la composition) doit y être : l'exploitant atteste que rien n'en sort hors de l'Union européenne, ce qu'Escouade ne voit pas. Un hôte connu hors de l'Union européenne refuse le démarrage (#589). |
| `OPENBOT_MODEL_CAPABILITIES_URL` | `off` (fermé par défaut) | Source des niveaux de réflexion et des prix des modèles. `server/src/sovereign-defaults.ts` écrit `off` si la variable est absente ou vide : rien n'est lu. Pour l'ouvrir, nommer un miroir interne ou `https://models.dev/api.json` (appel sortant, lu au démarrage puis toutes les six heures). Sans elle, la liste des modèles reste celle du fournisseur, sans les niveaux de réflexion qu'il ne publie pas lui-même. De ceux que Mistral publie, le sélecteur ne propose que les niveaux essayés et retenus par l'équipe (`docs/guide/modeles.md`, « Le niveau de réflexion »). |

`scripts/albert-models.sh` liste les modèles du compte :

```sh
ALBERT_API_KEY=<jeton> bash scripts/albert-models.sh
```

**Le modèle vérifié au démarrage** (#1578). Le serveur lit une fois la liste des modèles de la clé
(`<OPENAI_BASE_URL>/models`). Si elle ne contient pas le modèle des collègues IA, le journal porte
une ligne `model-unavailable`, en français, qui dit quoi changer : `BOT_MODEL` quand il est posé,
puisqu'il passe devant `default_model` du paquet et que changer `model.yaml` n'y ferait rien ; sinon
`BOT_MODEL` ou `default_model`. Derrière Albert, elle renvoie à `scripts/albert-models.sh`. Une clé
refusée donne `model-credential-rejected`, une liste qui ne répond pas `model-check-unreadable`.

Les noms de modèles sont transmis tels quels. Le fichier `shared/model-providers.json` fixe le
fournisseur et le modèle par défaut de chaque collègue IA à framework ; l'ordre de résolution est :
l'environnement, puis la ligne du collègue IA dans ce fichier, puis le modèle par défaut du fournisseur.

**Liste des modèles proposés.** Dans une équipe, les agents choisissent parmi les modèles autorisés par
un administrateur dans **Admin → Providers** ; tant qu'aucun n'est autorisé, tous
utilisent le modèle par défaut. La liste est relue au démarrage puis toutes les six heures.

**Aucune adresse implicite** (#175). Une clé de modèle exige l'adresse de son fournisseur :
`OPENAI_API_KEY` avec `OPENAI_BASE_URL`, `ANTHROPIC_API_KEY` avec `ANTHROPIC_BASE_URL`, une clé de
genre « Modèle » enregistrée dans Administration → Identifiants avec l'adresse du fournisseur du
paquet. Une clé posée par variable sans son adresse refuse le démarrage, et le message donne
l'adresse à écrire. Une clé d'Identifiants sans adresse est ignorée (journal
`model-credential-without-address`) et chaque appel au modèle est refusé ; l'écran refuse d'en
enregistrer une. Les conversations, les titres, le choix du destinataire, l'apprentissage, le résumé
d'un appel vocal, la liste des modèles et la vérification du modèle au démarrage partent tous à
cette adresse, et nulle part sans elle. Un déploiement sur OpenAI ou Anthropic en direct l'écrit en
toutes lettres : `OPENAI_BASE_URL=https://api.openai.com/v1`,
`ANTHROPIC_BASE_URL=https://api.anthropic.com/v1`. Sans clé ni adresse, le serveur démarre et aucun
appel au modèle ne part.

**Une adresse, la même pour le serveur et les harnais** (#486). `ANTHROPIC_BASE_URL` et
`GOOGLE_GENERATIVE_AI_BASE_URL` s'écrivent avec la version de l'API :
`https://api.anthropic.com/v1`, `https://generativelanguage.googleapis.com/v1beta`, ou l'adresse
d'une passerelle suivie de la même version. Écrite sans la version (`/v1` pour Anthropic, `/v1beta`
pour Google) ou avec une barre finale, elle donne le même chemin : la règle partagée
(`shared/model-address.ts`) la lit une fois pour le serveur et pour `agent-langgraph`, et chaque
appel part sur `…/v1/messages` ou `…/v1beta/models/…`, jamais sur `…/v1/v1/messages`. Une autre
version de Google écrite (`/v1`, `/v1alpha`) est gardée des deux côtés. Anthropic n'a que `/v1` :
un autre segment final (`/v2`) reste dans l'adresse, et `/v1` s'y ajoute. Un harnais publié
(`agent-harness`) n'est pas construit depuis ce dépôt et reçoit la valeur telle qu'écrite : gardez
la version. Une adresse écrite mais inutilisable refuse le démarrage du serveur comme d'`agent-langgraph`,
clé ou pas clé, avec un message qui nomme la variable : sans `http://` ou `https://` et un hôte
(`/v1beta`, ce que donne `${PASSERELLE}/v1beta` avec `PASSERELLE` vide), d'un autre protocole, ou
avec une requête ou un fragment (`?`, `#`). Sans ce refus, une racine vide menait la bibliothèque de
Google à `generativelanguage.googleapis.com`.

Dans `model.yaml` du paquet de configuration :

```yaml
model:
  provider: openai
  credential_secret_ref: albert-api-key
  default_model: <identifiant Albert>
```

## Dictée : Albert

La dictée insère la parole transcrite dans la zone de saisie, pour relecture avant envoi. Le bouton
**Transcrire et envoyer**, lui, envoie le message dès que le texte arrive, sans relecture. La dictée est
indépendante du fournisseur de modèles : aucune variable n'est héritée.

| Variable | Signification |
|---|---|
| `TRANSCRIPTION_PROVIDER` | `openai-compatible`. |
| `TRANSCRIPTION_BASE_URL` | `https://albert.api.etalab.gouv.fr/v1` ; l'adaptateur ajoute `/audio/transcriptions`. |
| `TRANSCRIPTION_MODEL` | Modèle de transcription Albert (type `automatic-speech-recognition`, listé par `scripts/albert-models.sh`) : `whisper-large-v3` le 16 décembre 2026. Albert ne sert pas Voxtral. |
| `TRANSCRIPTION_API_KEY` | Jeton Albert. |

Renseigner les quatre ensemble : une seule définie sans les autres empêche le démarrage. Toutes
absentes, la dictée par le serveur est désactivée. L'enregistrement s'arrête à deux minutes, le fichier est limité à
10 Mio, et l'audio n'est conservé qu'en mémoire. L'accès au micro exige HTTPS ou `localhost`.

Le trajet de l'audio, l'absence de tout relais vers un autre service, et ce qu'il faut pour dicter
avec Voxtral chez Mistral : [Régler la dictée](guide/administrateurs.md#le-trajet-de-laudio) (#1064).

### Dictée du navigateur

Sans les variables `TRANSCRIPTION_*`, le composeur peut dicter avec la reconnaissance vocale du
navigateur (Web Speech API) : les mots arrivent dans la zone de saisie pendant que la personne parle.
Par défaut, Chrome envoie alors la voix au service de reconnaissance de son éditeur. Escouade la
coupe donc par défaut.

| Variable | Signification |
|---|---|
| `OPENBOT_BROWSER_DICTATION` | `false` : aucun micro sans fournisseur de transcription. Écrit par `server/src/sovereign-defaults.ts` quand la variable est absente ou vide. `true` : la dictée du navigateur est permise, sur l'appareil seulement. Toute autre valeur refuse le démarrage. |

Le serveur annonce le réglage au navigateur (`browserDictation` sur `/api/capabilities`). Un serveur
qui ne l'annonce pas, ou qu'on n'a pas pu lire, vaut coupé.

Avec `true`, chaque reconnaissance pose `processLocally` : la parole est reconnue sur l'appareil de la
personne, ou pas du tout. Le micro n'apparaît que dans un navigateur qui sait le faire pour la langue
de la personne. Escouade le demande au navigateur (`available()`, `install()`, `processLocally`), sans
regarder son nom : aujourd'hui, cela revient à Chrome de bureau 139 ou plus (Windows, macOS, Linux)
et à Firefox de bureau 160 ou plus, d'après les notes de version de Firefox. Safari n'a pas de micro,
ni Edge, dont le modèle local est encore en préversion derrière un drapeau. Au premier clic, le
navigateur télécharge le modèle de la langue auprès de son éditeur ; une langue absente de
l'appareil fait échouer la dictée au lieu de l'envoyer ailleurs.

Le réglage vaut aussi pour la fenêtre OpenBot Desktop, dont la dictée passe par l'app de bureau, sur
l'appareil. Il ne touche pas la dictée par le serveur : posées, les variables `TRANSCRIPTION_*`
l'emportent toujours.

Hors du serveur d'Escouade (un `loadConfig` appelé seul, comme dans l'amont et les tests), la
variable absente vaut `true`. Le serveur ne la voit jamais absente : `sovereign-defaults.ts` est
chargé avant lui.

## OCR des PDF scannés : Mistral

**Coupé par défaut.** Sans ces variables, un PDF joint qui ne contient que des images est refusé
(#40) et rien ne part. Posées, ce PDF part **entier** chez le fournisseur, qui en rend le texte
(#108). Un PDF qui a du texte, même sur une seule page, est toujours lu sur place. Un PDF de plus
de 300 pages ne part pas : la lecture sur place n'en lit que les 300 premières.

| Variable | Signification |
|---|---|
| `OCR_PROVIDER` | `mistral`, seule valeur admise. |
| `OCR_BASE_URL` | `https://api.eu.mistral.ai/v1` ; l'adaptateur ajoute `/ocr`. HTTPS obligatoire (HTTP seulement vers la boucle locale), sans identifiants, paramètres ni fragment. |
| `OCR_MODEL` | `mistral-ocr-4-1` (alias `mistral-ocr-latest`). |
| `OCR_API_KEY` | Une clé dédiée. `OPENAI_API_KEY` n'est jamais reprise : envoyer des documents entiers se décide, et se révoque, à part. |

Les quatre ensemble : une partie seulement, ou une valeur invalide, empêche le démarrage en nommant
la variable. Limites : 8 Mo par PDF, 30 pages traitées (les premières), 120 000 caractères rendus,
60 secondes depuis la mise en file, deux appels à la fois et huit en attente, et les PDF d'une même
personne l'un après l'autre (huit au plus). Pour tout le serveur, seize PDF au plus attendent
derrière le premier PDF de leur personne (#389) ; au-delà : « réessayez ». Aucune redirection
n'est suivie. Pendant l'envoi d'une pièce jointe, le serveur garde la requête ouverte 90 secondes au
lieu de 10, pour laisser à l'OCR le temps de répondre.

Un refus 401 ou 403 du service arrête l'OCR jusqu'au redémarrage du serveur (journal :
`pdf-ocr-stopped`), et la personne qui joint un PDF scanné lit que l'OCR est arrêté sur ce serveur.
Seul le retrait des variables arrête le flux avant tout envoi : avec une clé révoquée, le document
part avant que le refus revienne.

Ce qui part, et ce que la documentation de Mistral ne dit pas : [guide du RSSI](guide/rssi.md#les-pdf-joints).

## Authentification

### ProConnect

| Variable | Signification |
|---|---|
| `PROCONNECT_CLIENT_ID` | Identifiant du Fournisseur de Services, obtenu sur partenaires.proconnect.gouv.fr. |
| `PROCONNECT_CLIENT_SECRET` | Secret associé. |
| `PROCONNECT_DOMAIN` | Environnement ProConnect, sans valeur par défaut. |
| `PROCONNECT_SCOPES` | Facultatif. Par défaut `openid email given_name usual_name uid siret idp_id` ; doit contenir `openid` et `email`. |
| `PROCONNECT_ACR_VALUES` | Facultatif. Niveau d'authentification exigé, par exemple `eidas1`. |

| Environnement | `PROCONNECT_DOMAIN` |
|---|---|
| Intégration, Internet | `fca.integ01.dev-agentconnect.fr` |
| Intégration, RIE | `fca.integ02.agentconnect.rie.gouv.fr` |
| Production, Internet | `auth.agentconnect.gouv.fr` |
| Production, RIE | `auth.agentconnect.rie.gouv.fr` |

Adresses de retour à déclarer, au caractère près : `<BETTER_AUTH_URL>/api/auth/callback/proconnect`
après la connexion, `<adresse de l'application>/sign` après la déconnexion (l'adresse de
l'application : `OPENBOT_APP_URL`, à défaut la première de `TRUSTED_ORIGINS`, à défaut
`OPENBOT_PUBLIC_URL`, à défaut `BETTER_AUTH_URL`). Le parcours (PKCE, nonce, vérification de
l'`id_token` et du UserInfo signé, déconnexion, registre) et la déclaration DataPass de la production
sont décrits dans le [guide de l'administrateur](guide/administrateurs.md).

### Variables communes

| Variable | Signification |
|---|---|
| `OPENBOT_SINGLE_USER` | Un administrateur unique, sans connexion. **Obligatoire** sans fournisseur d'identité ; refusé sur une adresse publique ; ignoré dès qu'un fournisseur est configuré. |
| `OPENBOT_SERVICES` | Services de l'instance, séparés par des virgules. Une liste de noms active le cloisonnement. Écrivez `instance` si toute l'instance forme un seul service. La déclaration est obligatoire si plusieurs personnes peuvent se connecter. |
| `BETTER_AUTH_SECRET` | Au moins 32 caractères. Obligatoire avec tout fournisseur. |
| `BETTER_AUTH_URL` | Adresse publique du serveur, où reviennent les retours d'authentification. Obligatoire avec tout fournisseur. |
| `TRUSTED_ORIGINS` | Origines de l'application acceptées par l'API, séparées par des virgules, plus chaque hôte du document de découverte d'un fournisseur OIDC enregistré. |
| `INITIAL_ADMIN_EMAILS` | Administrateurs initiaux, séparés par des virgules. **Obligatoire** avec tout fournisseur. |
| `SIGNIN_ALLOWED_EMAIL_DOMAINS` | Domaines de messagerie admis à la connexion. Correspondance exacte, sans joker : `interieur.gouv.fr` n'admet pas `sg.interieur.gouv.fr`. |
| `SIGNIN_ALLOWED_EMAILS` | Adresses admises à la connexion, séparées par des virgules, en plus des domaines (#633) : pour une instance qui n'ouvre qu'à un service. Correspondance exacte. Vide : pas de liste. Refusée au démarrage avec une entrée qui n'est pas une adresse, une adresse hors des domaines admis, un administrateur de `INITIAL_ADMIN_EMAILS` absent de la liste, un locataire Microsoft `common`, `organizations` ou `consumers`, `OPENBOT_ORGANIZATION_AUTH_URL`, ou aucun fournisseur d'identité. Retirer une adresse ne ferme pas une session ouverte : voir le [guide de l'administrateur](guide/administrateurs.md#réserver-linstance-à-des-adresses--signin_allowed_emails). |
| `OPENBOT_PUBLIC_URL` | Adresse publique de l'API. Par défaut `BETTER_AUTH_URL`. |
| `OPENBOT_APP_URL` | Adresse de l'application. Par défaut la première de `TRUSTED_ORIGINS`. |

**Une adresse d'`INITIAL_ADMIN_EMAILS`** devient administratrice à chaque connexion et ne peut pas être
rétrogradée depuis l'écran Personnes : c'est ce qui garantit un accès de secours. Le rôle des autres
personnes se décide dans cet écran.

**Toute configuration incomplète est refusée au démarrage** plutôt qu'à la première tentative de
connexion : identifiant sans secret, `BETTER_AUTH_SECRET` trop court, `BETTER_AUTH_SECRET` ou
`BETTER_AUTH_URL` sans fournisseur.

**`OPENBOT_SINGLE_USER=true` n'est admis que sur un réseau privé.** Si `OPENBOT_PUBLIC_URL`,
`OPENBOT_APP_URL` ou une entrée de `TRUSTED_ORIGINS` est une adresse publique, le déploiement refuse de
démarrer. Une adresse privée est admise avec un avertissement.

### Autres fournisseurs

Google (`GOOGLE_OAUTH_*`), Microsoft Entra ID (`MICROSOFT_OAUTH_*`) et Okta (`OKTA_OAUTH_*`) restent
disponibles, et plusieurs fournisseurs peuvent coexister. Un fournisseur SAML ou OpenID Connect
d'un ministère s'enregistre à chaud dans **Admin → Identity providers**, routé par
domaine de messagerie ; tous les hôtes de son document de découverte doivent figurer dans
`TRUSTED_ORIGINS`. Ses secrets sont chiffrés au repos.

#### Une application qui appelle Escouade avec un jeton Entra

Quand la connexion par Microsoft Entra ID est configurée, une application de l'organisation peut appeler
l'API d'Escouade au nom d'une personne, avec le jeton Entra de cette personne
(`Authorization: Bearer <jeton>`). La requête a alors les droits de la personne, comme depuis son
navigateur. **Fermé par défaut** : sans `MICROSOFT_OAUTH_ALLOWED_CLIENTS`, aucune application n'est admise.
Avec ProConnect seul, ces variables ne servent pas.

| Variable | Signification |
|---|---|
| `MICROSOFT_OAUTH_ALLOWED_CLIENTS` | Applications admises : leurs identifiants d'application (client) Entra, des GUID, séparés par des virgules. Une entrée qui n'est pas un GUID (un nom, une adresse `api://`) empêche le serveur de démarrer. |
| `MICROSOFT_OAUTH_API_SCOPE` | Périmètre de l'API d'Escouade dans Entra, que l'application demande. `api://<MICROSOFT_OAUTH_CLIENT_ID>/.default` par défaut. |

- `MICROSOFT_OAUTH_TENANT_ID` doit nommer l'annuaire par son GUID : avec `common`, `organizations` ou
  `consumers`, aucun jeton n'est admis.
- Dans Entra, l'inscription d'Escouade expose une API, avec un périmètre délégué, et son manifeste porte
  `requestedAccessTokenVersion` à `2`.
- N'inscrivez que des applications de confiance. Entra peut délivrer un jeton pour Escouade à toute
  application à laquelle une personne ou un administrateur consent : cette liste décide lesquelles sont
  admises.
- Le jeton d'une application absente de la liste est refusé. Le journal du serveur porte alors une ligne
  `entra-token-client-not-allowed`, avec l'identifiant de l'application.
- Pour fermer cet accès, videz la variable et redémarrez le serveur.

### Provisionnement SCIM

Un annuaire peut créer, modifier et retirer des personnes en SCIM 2.0 à
`<BETTER_AUTH_URL>/api/auth/scim/v2`. Désactivé tant que `SCIM_BEARER_TOKEN` n'est pas défini.

| Variable | Signification |
|---|---|
| `SCIM_BEARER_TOKEN` | Jeton présenté par l'annuaire ; le définir active SCIM. |
| `SCIM_BEARER_TOKEN_NEXT` | Second jeton accepté, pour une rotation. |
| `SCIM_CONNECTION_ID` | Nom de la connexion d'annuaire. `directory` par défaut. |

Une personne créée par l'annuaire reçoit le rôle `user` (ou `admin` si elle figure dans
`INITIAL_ADMIN_EMAILS`) et se connecte toujours par le fournisseur d'identité. Ses groupes d'annuaire
deviennent ses groupes Escouade. Une désactivation met fin à ses sessions, refuse son adresse, retire
les identifiants qu'elle a accordés et arrête les postes de ses collègues IA.

## Microsoft 365 et Notion : le compte de chaque personne

Les deux connecteurs passent par le compte de la personne qui demande, jamais par un compte partagé.
Chacune connecte son compte et consent pour elle-même. Son jeton de rafraîchissement est chiffré dans
le coffre du déploiement (`KEY_ENCRYPTION_KEY`), échangé à chaque appel contre un jeton d'accès jeté
après usage, et jamais montré au modèle. Un appel ne voit que ce que le compte de la personne voit.
Un collègue IA d'équipe publié prend lui aussi le compte de la personne qui lui parle, avec son
accord, jamais celui de son propriétaire.

Une connexion se termine dans le navigateur qui l'a commencée. « Connecter » pose un cookie
(`HttpOnly`, `SameSite=Lax`, dix minutes, limité au chemin de l'URI de retour) dont la valeur est aussi
scellée dans l'état ; le retour exige les deux avant d'échanger le code. Un lien de consentement copié
et ouvert par une autre personne revient donc sans le cookie, et rien n'est enregistré : sans cela, son
compte aurait été rangé sous le nom de celle qui a préparé le lien. Cela vaut pour tous les
connecteurs par compte (Microsoft 365, Notion, Google Drive). Deux connexions à la même application
lancées dans deux onglets : seule la dernière aboutit. Le cookie est exigé aussi en mode mono-utilisateur
(`OPENBOT_SINGLE_USER`) : il n'y a là qu'une identité, celle de quiconque atteint le serveur.

Aucun serveur ne peut être ajouté par URL sur `graph.microsoft.com` ni sur `mcp.notion.com`, pas même
par `MCP_ALLOWED_HOSTS` : il partirait avec le jeton saisi par l'administrateur, le même pour tout le
monde, c'est-à-dire une intégration partagée. Les courtiers (Composio, Arcade) restent fermés tant que
`OPENBOT_UPSTREAM_FEATURES` ne les rouvre pas ([Fonctions non retenues](#fonctions-non-retenues--openbot_upstream_features)) ;
une instance qui les rouvre et pose `COMPOSIO_API_KEY` ou `ARCADE_API_KEY` peut y activer une
app Notion partagée, ce que ces règles ne couvrent pas.

### Microsoft 365

Le collègue IA cherche, lit et résume les courriels, prépare des brouillons, lit l'agenda, propose des
créneaux, crée des invitations, cherche et lit les fichiers OneDrive et SharePoint de la personne.
**Il n'envoie aucun courriel** : l'outil n'existe pas, et la permission `Mail.Send` n'est pas demandée,
si bien que Microsoft refuserait un envoi. Une invitation part chez les invités dès que l'événement
existe : elle est soumise à la personne **à chaque fois**, sans « Toujours autoriser » possible. Seul un
réglage plus strict (laisser l'action à la personne) l'emporte.

| Variable | Signification |
|---|---|
| `MICROSOFT_365_TENANT_ID` | Annuaire Entra de l'inscription : son identifiant (GUID) ou un domaine vérifié. À défaut, `MICROSOFT_OAUTH_TENANT_ID` s'il nomme un annuaire. `common`, `organizations`, `consumers` et toute valeur qui n'est ni un GUID ni un domaine sont refusés. Sans annuaire valide, le connecteur refuse de se connecter et rien ne part vers Microsoft : c'est la variable qui ouvre ce flux, fermé par défaut (voir le [guide du RSSI](guide/rssi.md)). |

Inscription dans le centre d'administration Entra, **Inscriptions d'applications → Nouvelle
inscription** :

1. **Types de comptes** : comptes de cet annuaire uniquement (locataire unique).
2. **URI de redirection**, plateforme **Web**, au caractère près et sans barre finale :
   `<OPENBOT_PUBLIC_URL>/api/plugins/oauth/callback` (`BETTER_AUTH_URL` si `OPENBOT_PUBLIC_URL` n'est
   pas défini). La page **Administration → Applications → Microsoft 365** affiche la valeur exacte du
   déploiement. Si la même inscription sert aussi à la connexion par Microsoft (`MICROSOFT_OAUTH_*`),
   ajouter `<BETTER_AUTH_URL>/api/auth/callback/microsoft`. Deux inscriptions séparées marchent aussi.
3. **Certificats et secrets** : créer un secret client et noter sa date d'expiration. À cette date,
   plus aucun appel ne passe : le renouveler avant, puis le recoller dans Escouade.
4. **API autorisées → Microsoft Graph → Autorisations déléguées** : les cinq ci-dessous, aucune
   autorisation d'application.

| Permission déléguée | Pour quoi | Consentement |
|---|---|---|
| `offline_access` | Le jeton de rafraîchissement ; sans lui, la personne se reconnecte toutes les heures. | La personne peut consentir. |
| `Mail.Read` | Lire un message. | Administrateur, dans un annuaire réglé par défaut. |
| `Mail.ReadWrite` | Chercher, lister, créer un brouillon. N'inclut pas l'envoi. | Administrateur, dans un annuaire réglé par défaut. |
| `Calendars.ReadWrite` | Lire l'agenda, les disponibilités, créer une invitation. | Administrateur, dans un annuaire réglé par défaut. |
| `Files.Read.All` | Chercher et lire les fichiers auxquels la personne a déjà accès. | Administrateur, dans un annuaire réglé par défaut. |

La référence des permissions de Microsoft marque chacune « consentement administrateur requis : non »
pour la variante déléguée. Mais la politique de consentement par défaut, gérée par Microsoft, interdit
aux utilisateurs de consentir eux-mêmes aux courriels, à l'agenda et aux fichiers. Dans un annuaire
réglé par défaut, un administrateur clique donc **Accorder un consentement d'administrateur** sur
l'inscription. Le droit reste délégué : chaque personne doit encore connecter son compte, et chaque
appel part avec son jeton. Ce consentement retire seulement l'écran de consentement individuel. Une
administration qui veut que chacun consente lui-même adapte sa politique de consentement dans Entra.

Puis, dans Escouade :

1. Définir `MICROSOFT_365_TENANT_ID` et redémarrer le serveur.
2. **Administration → Applications → Microsoft 365** : coller l'identifiant d'application (client) et
   le secret.
3. Accorder les outils voulus sur la page du collègue IA. La première fois qu'il en a besoin, une
   carte propose à la personne de connecter son compte Microsoft.

Flux sortants du serveur : `login.microsoftonline.com` (échange des jetons), `graph.microsoft.com`
(l'API) et l'hôte SharePoint de l'annuaire (`<annuaire>.sharepoint.com`,
`<annuaire>-my.sharepoint.com`), vers lequel Microsoft redirige le téléchargement d'un fichier.
Escouade suit cette redirection sans envoyer de jeton, l'adresse étant présignée par Microsoft, et
seulement vers un hôte en `.sharepoint.com` : une redirection vers tout autre hôte est refusée et le
fichier n'est pas lu.

Au retour du consentement, Escouade ne vérifie pas que le compte Microsoft rendu est celui de la
personne, comme il le fait pour Docs, Google Drive et Notion (#74). Graph ne dit le compte sans
refuser à tort un alias, un nom principal (UPN) qui n'est pas l'adresse de la boîte, ou un compte
sans boîte Exchange, que par `GET /me`, qui demande la permission `User.Read`. Le connecteur ne la
demande pas : l'ajouter obligerait chaque annuaire à consentir de nouveau, et le pilotage l'a écarté
(2026-12-06).

Microsoft Entra ne publie pas de point de révocation OAuth : rien ne part chez Microsoft quand
Escouade cesse de détenir le jeton d'une personne. Quand elle se déconnecte elle-même (#75), le
jeton est effacé du coffre, le registre l'inscrit (`mcp.account_disconnected`,
`vendorRevocationRequested: false`, sans `revocationFailure` : ce n'est pas un échec), et la
confirmation lui dit de retirer son consentement dans « Mes applications » de son compte Microsoft.

### Notion

Fermé par défaut (#205) : l'exploitant pose `OPENBOT_CATALOGUE_APPS=notion` dans `.env` (avec
`google-drive` s'il ouvre aussi Google Drive, séparés par une virgule ou une espace), puis un
administrateur l'ajoute dans **Administration → Applications**. Une clé mal écrite (`notoin`) n'ouvre
rien : le démarrage la nomme dans un avertissement du journal (`catalogue-apps-unknown`). Sans la
variable, Notion n'y est pas proposé ; une ligne déjà en base reste affichée, mais ses appels, la
relecture de ses outils et la connexion d'un compte sont refusés avant tout appel à `mcp.notion.com`.
Une ligne ajoutée par adresse sur `mcp.notion.com`, avant que l'ajout par adresse ne le refuse, est
refusée de même (#996). « Connecter » répond à un administrateur par la phrase qui nomme la variable,
et à une autre personne que Notion n'est pas activé, sans la nommer (codes `app.closed_by_operator` et
`app.closed`). Seule la révocation du jeton d'une personne (déconnexion, retrait) y part encore. Une
instance qui se sert de Notion pose la variable avant la version qui le ferme.

Rien d'autre à poser chez Notion ni dans Entra. Escouade passe par le serveur MCP officiel hébergé par Notion
(`mcp.notion.com`) et s'y enregistre lui-même (enregistrement dynamique du client, PKCE), avec la même
URI de redirection. Chaque personne connecte son propre espace et choisit, sur l'écran de Notion, les
pages qu'elle ouvre. Notion n'a pas de permission en lecture seule : les écritures sont repérées par
Escouade et passent par les règles de validation.

Au retour du consentement, Escouade appelle l'outil `notion-get-self` du serveur MCP de Notion avec
le jeton d'accès que l'échange du code vient de rendre, et compare l'adresse du compte rendu
(`user.email`) à celle de la personne dans Escouade (#74). Un autre compte, un robot, un compte sans
adresse ou un serveur qui ne répond pas font refuser la connexion (`mcp.account_refused`). Rien à
poser pour cela. Toute la lecture, poignée de main MCP comprise, tient en 15 secondes (#313).

Flux sortants du serveur : `mcp.notion.com` seulement. Le serveur MCP (`/mcp`), l'enregistrement du
client (`/register`) et le point de jetons (`/token`), qui sert aussi à révoquer le jeton d'une
personne : celui d'un consentement refusé au compte d'une autre personne (#313), celui d'une
personne qui se déconnecte elle-même (#75), celui qu'un administrateur révoque dans
**Identifiants** (#464), et celui de chaque personne concernée quand un administrateur la retire
d'Escouade ou retire le connecteur (#341). Une reconnexion n'y envoie rien (#354, arbitrage du pilote) : que révoquer l'ancien jeton ne coupe pas
la nouvelle connexion n'est pas vérifié contre le vrai Notion (`mcp.replaced_grant_kept`,
`reach_unverified`). La
description du serveur d'autorisation de Notion (`/.well-known/oauth-authorization-server`) publie
cette adresse comme `revocation_endpoint`. La révocation est un `POST` du jeton, de son indice et de
l'identifiant du client, sans `grant_type` ni secret, sans suivre de redirection ; seul un 200 compte.
Au retrait et à la déconnexion, un 200 ne compte que si le jeton a sûrement été délivré au client
d'aujourd'hui (un seul
client Notion vivant au coffre depuis son rangement) ; sinon le registre dit le doute
(`revocationFailure: client_unverified`, #364). Un échec ne bloque ni le retrait ni la déconnexion,
et va au registre (`mcp.account_disconnected`, `revocationFailure`). Les révocations d'un retrait partent l'une après
l'autre, 10 secondes au plus chacune.

### Google Drive

Le collègue IA cherche et lit les fichiers du Drive de la personne qui demande, avec son compte
Google, par l'API REST de Drive (`server/src/plugins/google-drive-rest.ts`), en lecture seule
(`drive.readonly`). Fermé par défaut (#205) : l'exploitant le nomme dans `OPENBOT_CATALOGUE_APPS`
(`google-drive`), comme Notion. Une ligne ajoutée par adresse sur un hôte de `googleapis.com` est
fermée avec lui (#996). Puis l'administrateur pose le client OAuth dans **Administration →
Applications → Google Drive** ; le pas à pas est dans le [guide des administrateurs](guide/administrateurs.md#brancher-google-drive).

Flux sortants du serveur, tous par le même `fetch` du processus serveur, et vers les seules adresses
épinglées dans `server/src/plugins/catalogue.ts` :

- `oauth2.googleapis.com/token` : l'échange du code, puis du jeton de rafraîchissement à chaque appel ;
- `www.googleapis.com/drive/v3` : l'API, avec le jeton d'accès de la personne, et, au retour du
  consentement, la lecture du compte (`about.get`, champ `user.emailAddress`, #74) ;
- `oauth2.googleapis.com/revoke` : la révocation du jeton d'une personne, un `POST` du jeton seul,
  comme Google le documente, sans le secret du client. Celui d'un consentement refusé au compte
  d'une autre personne (#313 ; un compte que Google ne dit pas n'est pas révoqué, #341), celui d'une
  personne qui se déconnecte elle-même (#75), celui qu'un administrateur révoque dans
  **Identifiants** (#464), et celui de chaque personne concernée quand un administrateur la retire
  d'Escouade ou retire le connecteur (#341), avant de l'effacer du coffre.
  Un échec ne bloque ni le retrait ni la déconnexion et va au registre
  (`mcp.account_disconnected`, `revocationFailure`) ; les révocations d'un retrait partent l'une
  après l'autre, 10 secondes au plus chacune. Même hôte que le point de jetons : un pare-feu qui
  admet l'un admet l'autre. Une reconnexion n'y envoie rien (#354) : Google retirerait tout l'accès
  du compte, la nouvelle connexion comprise.

L'échange des jetons, la lecture du compte et la révocation ne suivent aucune redirection. Le
navigateur de la personne va chez Google pour consentir (`accounts.google.com`).

## Docs (La Suite numérique) : le compte de chaque personne

Le collègue IA cherche, lit et crée des documents dans l'instance Docs de l'administration, avec le
compte de la personne qui demande. Docs y est un **serveur de ressources OIDC** : son API externe
(`/external_api/v1.0`) reçoit le jeton d'accès que le fournisseur d'identité de l'administration a
délivré à Escouade pour cette personne, le fait vérifier par ce fournisseur (introspection) et
n'ouvre que les documents que la personne peut ouvrir. Comme pour Microsoft 365, le jeton de
rafraîchissement de la personne est chiffré dans le coffre, et aucun serveur MCP tiers ne voit le
jeton : le connecteur est servi dans le déploiement (`server/src/plugins/lasuite-docs.ts`).

**Ce que le collègue IA fait** : chercher des documents par leur titre, lister les plus récents, lire
un document (en Markdown), lister ses sous-pages, et créer un document, au premier niveau ou sous un
document parent. **Chaque création est soumise à la personne, à chaque fois** : seuls « Autoriser une
fois » et « Refuser » sont proposés, quelles que soient ses règles ou celles de l'équipe. **Il ne
modifie, ne déplace, ne partage et ne supprime aucun document** : ces outils n'existent pas.

### Variables

Fermé par défaut : sans les trois premières variables, aucun appel ne part, ni vers Docs ni vers le
fournisseur d'identité. Une variable posée mais invalide ferme aussi le connecteur ; elle n'est
jamais complétée ni devinée.

| Variable | Signification |
|---|---|
| `LASUITE_DOCS_URL` | L'adresse de l'instance Docs, sans chemin : `https://docs.ministere.fr`. Le chemin de l'API est celui du code. |
| `LASUITE_OIDC_AUTHORIZATION_URL` | Le point d'autorisation du fournisseur d'identité, où la personne consent. |
| `LASUITE_OIDC_TOKEN_URL` | Son point de jetons, où Escouade échange le code puis renouvelle le jeton. |
| `LASUITE_OIDC_SCOPES` | Facultatif. Les scopes demandés, séparés par des espaces ; `openid` est obligatoire. Par défaut `openid offline_access`. Avec ProConnect, qui ne connaît pas `offline_access` : `openid`. |
| `LASUITE_OIDC_REVOCATION_URL` | Facultatif. Le point de révocation du même fournisseur (RFC 7009), sur l'hôte de `LASUITE_OIDC_TOKEN_URL`. Posée, Escouade y révoque le jeton de rafraîchissement d'une personne quand il cesse de le détenir : personne qui se déconnecte elle-même (#75), jeton révoqué par un administrateur dans **Identifiants** (#464), personne retirée d'Escouade, connecteur Docs retiré, ou consentement refusé au retour parce que le compte rendu n'est pas le sien (#313) ; et l'ancien jeton d'une reconnexion, quand cela ne coupe aucune connexion de la personne (#354). Keycloak : `…/protocol/openid-connect/revoke`. ProConnect : `https://auth.agentconnect.gouv.fr/api/v2/token/revocation` (publiée dans sa configuration OpenID le 06/12/2026). |

Les adresses sont en https, sans identifiant, paramètre ni fragment. Une adresse en http n'est
admise que si son hôte est nommé dans `MCP_ALLOWED_HOSTS` (une pile de test, un réseau interne).
L'adresse des identifiants du cloud est toujours refusée.

### Le fournisseur d'identité

Docs et Escouade doivent dépendre du **même fournisseur d'identité** : celui avec lequel les agents se
connectent à Docs. Escouade y est un client OIDC confidentiel, distinct de celui de Docs :

1. Créer le client (Keycloak : un client `openid-connect` confidentiel, flux standard, PKCE `S256`) et
   déclarer l'URI de redirection `<OPENBOT_PUBLIC_URL>/api/plugins/oauth/callback`, au caractère près.
   La page **Administration → Applications → Docs** affiche la valeur exacte du déploiement.
2. Keycloak : les personnes doivent avoir le rôle `offline_access` (il fait partie des rôles par
   défaut d'un royaume ; un import de royaume qui déclare ses utilisateurs doit le leur donner), sans
   quoi Keycloak refuse le jeton hors ligne et la connexion échoue.
3. Coller l'identifiant et le secret du client dans **Administration → Applications → Docs**.

**ProConnect.** Docs s'appuie sur ProConnect dans l'administration. Trois limites, relevées le
04/12/2026 dans la documentation et le code de ProConnect :

- Escouade doit être déclaré comme fournisseur de services ProConnect, et Docs doit accepter son
  identifiant de client (`OIDC_RS_ALLOWED_AUDIENCES`, ci-dessous).
- ProConnect ne connaît pas `offline_access` : écrire `LASUITE_OIDC_SCOPES=openid`. Son jeton de
  rafraîchissement a une durée de vie courte (quelques heures) : la personne reconnecte Docs ensuite,
  et une tâche programmée la nuit ne peut pas lire Docs.
- ProConnect n'offre pas l'échange de jeton (RFC 8693) : un même jeton ne peut pas servir à la fois à
  la connexion à Escouade et à Docs. La personne connecte donc Docs une fois, en plus de sa connexion
  à Escouade.

Une organisation qui n'est pas une administration (un prestataire, par exemple) ne peut pas utiliser
ProConnect pour ses propres agents : elle met Docs et Escouade derrière son propre fournisseur
(Keycloak, éventuellement fédéré à son annuaire). Le fournisseur doit offrir l'introspection
(RFC 7662), que Docs utilise pour vérifier chaque jeton.

### Côté Docs

L'exploitant de l'instance Docs (v6.1.1 testée) pose dans l'environnement du backend :

| Variable de Docs | Valeur |
|---|---|
| `OIDC_RESOURCE_SERVER_ENABLED` | `True` |
| `OIDC_OP_URL`, `OIDC_OP_INTROSPECTION_ENDPOINT` | L'émetteur et le point d'introspection du fournisseur. |
| `OIDC_RS_CLIENT_ID`, `OIDC_RS_CLIENT_SECRET` | Le client avec lequel Docs interroge l'introspection (celui de Docs suffit). |
| `OIDC_RS_AUDIENCE_CLAIM` | `client_id` avec Keycloak : le client à qui le jeton a été délivré. |
| `OIDC_RS_ALLOWED_AUDIENCES` | L'identifiant du client d'Escouade. Un jeton délivré à un autre client est refusé. |
| `EXTERNAL_API` | Les actions ouvertes à l'API externe. Celles par défaut, plus `formatted_content` pour la lecture et `partial_update` pour le titre d'un document créé avec son contenu (#637). Un dictionnaire **Python**, pas du JSON (`True`, pas `true`) : `{"documents": {"enabled": True, "actions": ["list", "retrieve", "create", "children", "formatted_content", "partial_update"]}, "document_access": {"enabled": False, "actions": []}, "document_invitation": {"enabled": False, "actions": []}, "users": {"enabled": True, "actions": ["get_me"]}}`. Gardez `users` et `get_me` : Escouade lit `users/me/` au retour du consentement pour vérifier que le compte rendu est celui de la personne ; sans elle, chaque connexion est refusée. `partial_update` (un `PATCH` sur un document) permet à tout client admis de changer le titre et l'extrait (`excerpt`) d'un document que la personne peut modifier ; elle ne change ni son contenu, ni ses accès, ni son lien. Escouade ne s'en sert que pour le titre du document qu'elle vient de créer, dans le même appel. Sans elle, ce document garde `.md` à la fin de son titre. |
| `CONVERSION_UPLOAD_ENABLED` | `true`, pour créer un document avec son contenu (Docs convertit le Markdown). Sans elle, seule la création d'un document vide passe. |

Laisser `document_access` et `document_invitation` fermés : Escouade n'en a pas besoin, et ils
ouvriraient le partage à tout client admis.

Deux comportements de Docs à connaître :

- **Une personne doit s'être connectée une fois à Docs** avant que son collègue IA puisse l'utiliser :
  Docs ne crée pas de compte depuis l'API externe. Sinon, Docs répond 401 à `users/me/`, et la
  connexion de Docs est refusée dès le retour du consentement : Escouade n'a pas pu lire le compte
  pour le comparer à la personne (`mcp.account_refused`, `account_unknown`, sans révocation). La
  personne revient sur **Connexions** (`?connected=first-visit-lasuite-docs`), où elle lit d'ouvrir
  Docs une fois avec son compte de travail, puis de le connecter de nouveau, avec le lien **Ouvrir
  Docs** vers l'origine de `LASUITE_DOCS_URL` (#1431). Ses écrans de connexion donnent la même aide
  avant (#1211). Un autre refus de Docs, ou une panne, garde l'échec ordinaire.
- **Un document créé avec son contenu est renommé aussitôt** : Docs nomme un document importé
  d'après le fichier envoyé, extension comprise, n'accepte que `.md` ou `.docx`, et ne laisse pas
  choisir un autre titre dans le même appel. Escouade renomme donc le document qu'elle vient de
  créer (`PATCH /external_api/v1.0/documents/<id>/`, l'action `partial_update`) au titre que la
  personne a validé. Sans `partial_update` dans `EXTERNAL_API`, Docs refuse ce renommage : le
  document reste créé, son titre finit par `.md`, le collègue IA le dit, et la personne peut le
  renommer dans Docs (#637).

### Flux sortants

Du serveur Escouade : le point de jetons (`LASUITE_OIDC_TOKEN_URL`), le point de révocation s'il est
posé (`LASUITE_OIDC_REVOCATION_URL`) et l'API de Docs (`LASUITE_DOCS_URL` + `/external_api/v1.0`). Aucune redirection n'est suivie : une réponse 3xx de Docs
est une erreur, et le jeton ne part jamais vers une autre adresse. L'adresse enregistrée en base pour
le connecteur est ignorée : chaque appel part vers celle de la configuration. Le navigateur de la
personne va chez le fournisseur d'identité pour consentir (`LASUITE_OIDC_AUTHORIZATION_URL`).
Escouade cesse de détenir le jeton Docs d'une personne dans trois cas : la personne se déconnecte
elle-même (**Connexions**, la page de Docs, **Déconnecter votre compte Docs**, #75), un
administrateur la retire d'Escouade, ou il retire le connecteur Docs (le jeton de chaque personne
part alors). Dans ces trois cas, avec
`LASUITE_OIDC_REVOCATION_URL`, Escouade révoque d'abord le jeton de rafraîchissement chez le
fournisseur d'identité (RFC 7009 : un `POST` avec le jeton, `token_type_hint=refresh_token` et le
client d'Escouade, sans suivre de redirection ; seul un 200 vaut révocation), puis l'efface du coffre.
Avec `offline_access`, cela met fin à la session hors ligne chez Keycloak. Un échec de révocation ne
bloque pas le retrait : il est inscrit au registre (`mcp.account_disconnected`,
`vendorRevocationRequested: false`, `revocationFailure` : `status_503`, `timeout`, `redirect`…), et
le jeton reste valable chez le fournisseur jusqu'à son expiration. Les révocations partent l'une
après l'autre, chacune attendue 10 secondes au plus : avec un fournisseur qui ne répond pas, retirer
Docs pour N personnes peut prendre jusqu'à N × 10 secondes, et la personne qui se déconnecte attend
10 secondes au plus. Sans la variable, rien ne part chez le fournisseur : le jeton est effacé dans
Escouade et expire à sa date, et la confirmation de la déconnexion le dit à la personne. La ligne
d'une déconnexion par la personne porte `reason: self` et l'a pour auteur ; elle ne retire que son
propre compte.

Un troisième cas (#313) : un consentement refusé au retour, parce que le compte rendu est celui
d'une autre personne. Le jeton n'est rangé nulle part, et, avec `LASUITE_OIDC_REVOCATION_URL`, il est
révoqué de la même façon, sans être attendu, en parallèle de la redirection : la personne n'attend
pas. Le registre inscrit `mcp.refused_grant_revoked`, ou `mcp.refused_grant_left_live` avec la raison
(`no_revocation_url` sans la variable). Un compte que Docs ne dit pas (`account_unknown`) n'est pas
révoqué (#341) : ce peut être celui de la personne, et la révocation ferait tomber sa propre
connexion. Le registre l'inscrit (`mcp.refused_grant_left_live`, `account_unknown`).

Un quatrième (#354) : la personne connecte de nouveau Docs alors que sa connexion vaut encore. Le
nouveau jeton remplace l'ancien dans le coffre ; une fois le nouveau rangé, avec
`LASUITE_OIDC_REVOCATION_URL`, l'ancien est révoqué de la même façon, sans être attendu, mais
seulement s'il vient d'une autre session SSO que le nouveau (le `sid` des deux jetons) et si aucune
autre connexion de la personne (Fichiers) ne vient de sa session : la révocation les ferait tomber
avec lui. Sinon, ou si un jeton ne dit pas sa session (ProConnect), rien ne part. Le registre
inscrit `mcp.replaced_grant_revoked` ; `mcp.replaced_grant_left_live` avec la raison quand la
révocation tentée a échoué (« Non abouti », vue « Sans suite ») ; `mcp.replaced_grant_kept` avec la
raison quand elle n'a pas été demandée par construction (« Laissé en place (voulu) », hors de cette
vue : arbitrage du pilote, détail dans le [guide du RSSI](guide/rssi.md)).

Chez Keycloak, révoquer un jeton hors ligne fait aussi tomber les autres connexions faites avec le
même client depuis la même session SSO (Fichiers, avec le même client `escouade`), et ferme la session
en ligne si le client d'Escouade en était le dernier (vérifié sur Keycloak 26.1.3, #341 et #354 ;
détail dans le [guide du RSSI](guide/rssi.md)).

Aucun serveur ne peut être ajouté par adresse sur l'hôte de `LASUITE_DOCS_URL`, même nommé dans
`MCP_ALLOWED_HOSTS` : ce serait un jeton commun, donc une intégration partagée. Ce refus est vérifié à
l'ajout, une fois `LASUITE_DOCS_URL` écrite : un serveur ajouté sur cet hôte avant la configuration
reste, à retirer à la main dans **Administration → Applications**.

### Pile de test

[`docker/lasuite/`](../docker/lasuite/README.md) démarre Docs v6.1.1 et Keycloak sur la machine, avec
deux personnes de test, et décrit le branchement d'Escouade.

## Fichiers (La Suite numérique) : le compte de chaque personne

Le collègue IA cherche, lit et dépose des fichiers dans l'instance Fichiers (le Drive de La Suite) de
l'administration, avec le compte de la personne qui demande. Comme Docs, Fichiers y est un
**serveur de ressources OIDC** : son API externe (`/external_api/v1.0`) reçoit le jeton d'accès que
le fournisseur d'identité a délivré à Escouade pour cette personne, le fait vérifier par ce
fournisseur (introspection) et n'ouvre que ce que la personne peut ouvrir. Le connecteur est servi
dans le déploiement (`server/src/plugins/lasuite-drive.ts`) : aucun serveur MCP tiers ne voit le
jeton. Fichiers a sa propre entrée, **Administration → Applications → Fichiers**, et la personne le
connecte à part, même si Docs est déjà connecté.

**Ce que le collègue IA fait** : chercher des fichiers et des dossiers par leur nom, lister le premier
niveau et un dossier, lire un fichier texte ou un PDF, et déposer un fichier texte (`.md`, `.txt`,
`.csv`, 1 Mo au plus) au premier niveau ou dans un dossier. **Chaque dépôt est soumis à la personne,
à chaque fois** : seuls « Autoriser une fois » et « Refuser » sont proposés. **Il ne modifie, ne
renomme, ne déplace, ne partage et ne supprime aucun fichier** : ces outils n'existent pas.

### Variables

Fermé par défaut : sans `LASUITE_DRIVE_URL`, Fichiers n'existe pas pour Escouade, même si Docs est
branché. Une variable posée mais invalide ferme le connecteur ; elle n'est jamais complétée ni
devinée.

| Variable | Signification |
|---|---|
| `LASUITE_DRIVE_URL` | L'adresse de l'instance Fichiers, sans chemin : `https://fichiers.ministere.fr`. Le chemin de l'API est celui du code. |
| `LASUITE_DRIVE_STORAGE_URL` | Facultative. Le stockage objet de Fichiers et son seau, tels qu'ils paraissent dans les adresses de dépôt que Fichiers rend : `https://s3.ministere.fr/drive-media-storage`. Le contenu d'un fichier déposé n'est envoyé qu'à une adresse de même origine dont le chemin commence par celui-ci. Sans elle, **le dépôt est fermé** (refusé avant la carte) ; la lecture reste ouverte. |
| `LASUITE_OIDC_AUTHORIZATION_URL`, `LASUITE_OIDC_TOKEN_URL` | Les mêmes que pour Docs : le fournisseur d'identité est commun. Requises. |
| `LASUITE_OIDC_SCOPES`, `LASUITE_OIDC_REVOCATION_URL` | Facultatives, les mêmes que pour Docs. Avec la seconde, Escouade révoque aussi le jeton Fichiers d'une personne quand il cesse de le détenir. |

Les adresses suivent les règles de Docs : https, sans identifiant, paramètre ni fragment ; http pour
un hôte nommé dans `MCP_ALLOWED_HOSTS` ; jamais l'adresse des identifiants du cloud. L'hôte de
`LASUITE_DRIVE_STORAGE_URL` est celui des adresses pré-signées de Fichiers : celui de
`AWS_S3_DOMAIN_REPLACE` chez Fichiers quand elle est posée, celui de `AWS_S3_ENDPOINT_URL` sinon. Le
chemin est celui du seau (`AWS_STORAGE_BUCKET_NAME`) quand le stockage nomme le seau dans le chemin ;
quand il le nomme dans l'hôte, l'adresse n'a pas de chemin.

### Côté Fichiers

L'exploitant de l'instance Fichiers (v1.1.1 et v1.2.0 essayées) pose dans l'environnement du
backend :

| Variable de Fichiers | Valeur |
|---|---|
| `OIDC_RESOURCE_SERVER_ENABLED` | `True` |
| `OIDC_OP_URL`, `OIDC_OP_INTROSPECTION_ENDPOINT` | L'émetteur et le point d'introspection du fournisseur. |
| `OIDC_RS_CLIENT_ID`, `OIDC_RS_CLIENT_SECRET` | Le client avec lequel Fichiers interroge l'introspection (celui de Fichiers suffit). |
| `OIDC_RS_AUDIENCE_CLAIM` | `client_id` avec Keycloak. |
| `OIDC_RS_ALLOWED_AUDIENCES` | L'identifiant du client d'Escouade. Un jeton délivré à un autre client est refusé. |
| `EXTERNAL_API` | Un dictionnaire **Python** (`True`, pas `true`) : `{"items": {"enabled": True, "actions": ["list", "retrieve", "children", "create", "upload_ended", "search", "media_auth"]}, "item_access": {"enabled": False, "actions": []}, "item_invitation": {"enabled": False, "actions": []}, "users": {"enabled": True, "actions": ["get_me"]}}`. `search` cherche dans toute l'arborescence (sans elle, la recherche se limite au premier niveau) ; `media_auth` sert le contenu des fichiers (voir la route ci-dessous) ; `create` et `upload_ended` servent au dépôt ; `get_me` à vérifier, au retour du consentement, que le compte est celui de la personne. |
| `MEDIA_BASE_URL` | L'origine de `LASUITE_DRIVE_URL`, la même au caractère près (`https://fichiers.ministere.fr`). Fichiers en fait l'adresse du contenu de chaque fichier (`url`), et Escouade ne lit un contenu qu'à l'origine de `LASUITE_DRIVE_URL` : avec une autre origine, chaque lecture est refusée (« outside its own file route »). |
| `AWS_S3_UPLOAD_ACL` | Laisser `private`, sa valeur par défaut : l'ACL est alors signée dans l'adresse de dépôt, et Escouade envoie `private`, jamais une autre. |

Laisser `item_access` et `item_invitation` fermés : Escouade n'en a pas besoin, et ils ouvriraient le
partage à tout client admis.

**La route du proxy.** Fichiers sert le contenu d'un fichier par son proxy nginx (`/media/…`), qui
fait vérifier chaque demande par le backend (`auth_request`). La configuration livrée par Fichiers
la fait vérifier par l'API du navigateur, qui ne lit que le cookie de session : elle refuse toute
application, Escouade comprise. Une demande qui porte un jeton doit être vérifiée par l'API externe.
Dans la configuration nginx de Fichiers, ajouter la table et changer la destination de `/media-auth` :

```nginx
map $http_authorization $drive_media_auth_api {
    "~*^Bearer\s" external_api;
    default api;
}

location /media-auth {
    internal;
    proxy_pass http://drive_backend/$drive_media_auth_api/v1.0/items/media-auth/;
    # … le reste du bloc livré par Fichiers, inchangé
}
```

Le navigateur passe toujours par l'API du navigateur ; le jeton de la personne ne va jamais au
stockage objet, où nginx remplace `Authorization` par la signature S3. La configuration complète,
essayée, est dans [`docker/lasuite/drive/drive.conf`](../docker/lasuite/drive/drive.conf). Sans cette
route ou sans `media_auth`, la recherche et les listes marchent, et le collègue IA dit qu'il ne peut
pas lire le contenu.

Quatre comportements de Fichiers à connaître :

- **Une personne doit s'être connectée une fois à Fichiers** avant que son collègue IA puisse
  l'utiliser : Fichiers ne crée pas de compte depuis l'API externe. Sinon, Fichiers répond 401 à
  `users/me/`, et la connexion de Fichiers est refusée dès le retour du consentement
  (`mcp.account_refused`, `account_unknown`, sans révocation). La personne revient sur **Connexions**
  (`?connected=first-visit-lasuite-drive`), où elle lit d'ouvrir Fichiers une fois avec son compte de
  travail, puis de le connecter de nouveau, avec le lien **Ouvrir Fichiers** vers l'origine de
  `LASUITE_DRIVE_URL`. Ses écrans de connexion donnent la même aide avant (#1415). Un autre refus
  de Fichiers, ou une panne, garde l'échec ordinaire.
- **Un fichier déposé est analysé avant d'être servi** (antivirus de Fichiers) : tant que l'analyse
  dure, il est listé mais pas lisible.
- **Un dépôt interrompu laisse un élément inachevé** (`pending`), que Fichiers ne liste pas et que
  l'API externe ne permet pas de retirer : la commande `clean_pending_items` de Fichiers s'en charge,
  si l'exploitant la programme (voir le
  [guide des administrateurs](guide/administrateurs.md#brancher-fichiers-la-suite-numérique)).
- **Avec un indexeur** (`SEARCH_INDEXER_*`) et `FEATURES_INDEXED_SEARCH` vrai, sa valeur par défaut,
  la recherche de Fichiers refuse l'API externe (401) : elle demande le jeton OIDC de la session du
  navigateur. Le collègue IA cherche alors dans les noms du premier niveau et dit pourquoi ;
  reconnecter Fichiers n'y change rien. Les listes, la lecture et le dépôt ne changent pas. Détail
  dans le même guide.

### Flux sortants

Du serveur Escouade : le point de jetons et, s'il est posé, le point de révocation du fournisseur
d'identité ; l'API de Fichiers (`LASUITE_DRIVE_URL` + `/external_api/v1.0`) ; la route d'un fichier
chez Fichiers (`LASUITE_DRIVE_URL` + `/media/item/<id>/<nom>`, l'adresse que Fichiers donne pour CE
fichier, vérifiée avant l'appel) ; et, pour un dépôt, l'adresse pré-signée du stockage objet, admise
seulement sur `LASUITE_DRIVE_STORAGE_URL`. Le jeton de la personne ne part que vers Fichiers ; le
contenu déposé part au stockage objet **sans** le jeton, avec l'ACL `private` quand elle est signée.
Aucune redirection n'est suivie, ni de Fichiers ni du stockage objet. L'adresse enregistrée en base
pour le connecteur est ignorée : chaque appel part vers celle de la configuration.

Le jeton Fichiers d'une personne est effacé et, avec `LASUITE_OIDC_REVOCATION_URL`, révoqué chez le
fournisseur d'identité dans les mêmes cas que celui de Docs : personne qui se déconnecte elle-même
(#75), jeton révoqué par un administrateur dans **Identifiants** (#464), personne retirée
d'Escouade, ou connecteur Fichiers retiré. Le jeton
d'un consentement refusé au compte d'une autre personne (#313) est révoqué de même, sans être
attendu, en parallèle de la redirection ; celui d'un compte inconnu ne l'est pas (#341). L'ancien
jeton d'une reconnexion suit la règle de Docs (#354) : jamais révoqué quand cela ferait tomber la
nouvelle connexion, ni la connexion Docs de la personne.

Aucun serveur ne peut être ajouté par adresse sur l'hôte de `LASUITE_DRIVE_URL` ni sur celui de
`LASUITE_DRIVE_STORAGE_URL`, même nommé dans `MCP_ALLOWED_HOSTS`.

### Pile de test

[`docker/lasuite/`](../docker/lasuite/README.md) démarre aussi Fichiers v1.2.0 (sur
`localhost:8072`, stockage sur `localhost:9002`), derrière le même Keycloak que Docs, avec la route
du proxy ci-dessus.

## Grist (La Suite numérique) : la clé d'un compte de service

Un collègue IA lit, ajoute et met à jour des enregistrements dans les organisations Grist
autorisées pour la personne du tour. Avec des services nommés, chaque organisation a son compte
de service et sa clé. En mode historique, les outils accordés au collègue IA portent sur une seule
organisation.
L'application utilise l'API REST de Grist. Voir [Installer Grist et créer les comptes](grist.md)
et le [guide du RSSI](guide/rssi.md#grist).

**Ce que le collègue IA fait** : lister les documents des organisations autorisées, lister les tables
d'un document et leurs colonnes, lire des enregistrements (filtre par valeurs exactes, tri), ajouter
des enregistrements, mettre à jour des enregistrements désignés par leur identifiant. **Chaque
écriture est soumise à la personne, à chaque fois**, Vigilance renforcée désactivée comprise : seuls
« Autoriser une fois » et « Refuser » sont proposés. **Il ne supprime rien, ne touche ni aux tables,
ni aux colonnes, ni aux formules** : ces outils n'existent pas, et une écriture dans une colonne
calculée par une formule est refusée avant la carte.

### Variables

Sans configuration Grist, le serveur démarre et l'application reste fermée. Sur une instance à
services, une configuration Grist incomplète empêche le démarrage. En mode historique, une
configuration Grist incomplète laisse l'application fermée.

| Variable | Signification |
|---|---|
| `LASUITE_GRIST_URL` | L'origine de Grist, sans chemin : `http://grist:8484` sur le réseau de Grist, ou `https://grist.ministere.fr`. Le chemin de l'API (`/api`) est celui du code. Même règle que les adresses de Docs : https, sans identifiant, paramètre ni fragment ; http seulement pour un hôte nommé dans `MCP_ALLOWED_HOSTS` ; jamais l'adresse des identifiants du cloud. |
| `LASUITE_GRIST_SERVICES` | Avec des services nommés, objet JSON contenant `services`, une liste d'entrées avec `service`, `organisation` et `variableCle`. Le champ facultatif `commune` contient `organisation` et `variableCle`. Une commune peut couvrir les services sans organisation propre. Chaque `organisation` suit la règle des noms de `LASUITE_GRIST_ORG`. [Exemple complet](guide/administrateurs.md#brancher-grist). |
| `LASUITE_GRIST_CLE_…` | Une variable secrète distincte par organisation, dont le nom figure dans `variableCle`. Après le préfixe, utilisez des majuscules, des chiffres ou des traits de soulignement. Chaque clé va uniquement à l'origine Grist déclarée. |
| `LASUITE_GRIST_API_KEY` | Mode historique. La clé du compte dédié à l'unique organisation. Utilisez des caractères imprimables, sans espace. |
| `LASUITE_GRIST_ORG` | Mode historique. Le nom de l'organisation dans `/o/<nom>/`. Pour tous les modes, il contient des minuscules, des chiffres ou des tirets. Les nombres seuls, `current`, `docs`, les sites personnels `docs-…` et `o-…` sont réservés : Grist les lit autrement qu'un nom, `o-<nombre>` comme l'identifiant d'une organisation, peut-être celle d'un autre service (#1682). Un nom réservé ferme Grist en mode historique et empêche le démarrage sur une instance à services. |

Pour une rotation, remplacez la valeur de la variable du compte concerné et redémarrez Escouade.
Voir [Changer la clé du compte dédié](grist.md#changer-la-clé-du-compte-dédié).

### Limites

| | Limite |
|---|---|
| Documents listés, tables listées, enregistrements lus | 100 par appel ; le résultat dit s'il y en a d'autres. |
| Enregistrements écrits | 20 par appel, 20 colonnes chacun, textes de 2 000 caractères au plus : ce que la carte montre en entier. Au-delà, refusé avant la carte. |
| Délai | 30 secondes par requête. Une écriture sans réponse : le collègue IA ne sait pas si elle a eu lieu, et le dit. |
| Réponse de Grist | Lue jusqu'à 2 000 000 de caractères, pas au-delà. |
| Résultat pour le modèle | Coupé à 20 000 caractères, coupure dite. |

### Flux sortants

Du serveur Escouade : l'API de Grist (`LASUITE_GRIST_URL` + `/api`), et rien d'autre. Aucune
redirection n'est suivie : une réponse 3xx est une erreur, et la clé ne part jamais vers une autre
adresse. L'adresse enregistrée en base pour l'application, et toute clé du coffre posée sur sa ligne,
sont ignorées. Sur une instance à services, Escouade cherche l'identifiant du document dans les
listes des organisations de la personne et de l'organisation commune, si elle existe. Si le document
y figure, Escouade vérifie son organisation auprès de Grist avant d'en lire ou d'en écrire les
enregistrements. En mode historique, cette vérification porte sur l'unique organisation configurée. Ce qui part :
les identifiants de documents, de tables et de colonnes, les filtres, et les valeurs écrites.

Le réseau, quand Escouade et Grist tournent sur la même machine : le serveur d'Escouade rejoint le
réseau Docker de Grist (`grist_grist`), où il n'y a que Grist. Voir le
[guide de l'administrateur](guide/administrateurs.md#brancher-grist).

## Messagerie de l'organisation (IMAP et SMTP) : l'accès de chaque personne

Un collègue IA cherche, lit, résume et classe les courriels d'un agent, lui prépare des brouillons,
et envoie dans l'organisation après sa validation, sur la messagerie de l'administration (OX App
Suite de La Suite de l'État, Zimbra, BlueMind, Exchange sur site ; Messages, de la Suite
territoriale, n'est pas pris en charge : il n'a pas d'IMAP). L'application est servie dans le déploiement
(`server/src/plugins/messagerie.ts`), qui parle IMAP et SMTP lui-même : aucun serveur MCP à part,
aucun service tiers. Pas à pas : [guide de l'administrateur](guide/administrateurs.md#brancher-la-messagerie-imap-et-smtp).

### Variables

Fermée par défaut : sans les trois variables, l'application n'est pas proposée et aucun appel ne part
vers la messagerie. Une variable posée mais invalide ferme aussi l'application ; elle n'est jamais
complétée ni devinée, et le modèle comme l'administrateur lisent laquelle est en cause.

| Variable | Signification |
|---|---|
| `MESSAGERIE_IMAP_URL` | Le serveur IMAP : `imaps://hôte[:port]` (TLS dès la connexion, 993 par défaut) ou `imap://hôte[:port]` (STARTTLS exigé, 143 par défaut). Sans identifiant, chemin, paramètre ni fragment ; jamais l'adresse des identifiants du cloud. Le clair (sans STARTTLS) n'est admis que pour un hôte nommé dans `MCP_ALLOWED_HOSTS`. Certificat vérifié, TLS 1.2 au moins. |
| `MESSAGERIE_SMTP_URL` | Le serveur SMTP de soumission : `smtps://hôte[:port]` (465 par défaut) ou `smtp://hôte[:port]` (STARTTLS exigé, 587 par défaut). Mêmes règles. |
| `MESSAGERIE_COPIE_ENVOYES` | Facultative : `oui` (par défaut) ou `non`. Après un envoi accepté, Escouade dépose le courriel tel qu'il est parti dans le dossier des messages envoyés de l'agent (`\Sent`, sinon un dossier du premier niveau nommé `Sent`, `Sent Items`, `Sent Messages`, `Envoyés`, `Éléments envoyés` ou `Messages envoyés`), sans doublon : un dossier qui porte déjà son Message-ID n'en reçoit pas un second (#1402). `non` le coupe, pour une messagerie qui garde elle-même la copie de ce qu'on lui soumet en SMTP. Une autre valeur ferme l'application. |
| `MESSAGERIE_DOMAINES` | Les domaines de l'organisation, séparés par des virgules. Les seuls vers lesquels un envoi peut partir et un brouillon être adressé. Exacts, sans joker : `ministere.fr` n'admet ni `prefecture.ministere.fr` ni `ministere.fr.ailleurs.fr`, chacun s'écrit. Une adresse routée (`%` ou `!` avant l'`@`, route source) est refusée. |

**L'accès de chaque agent** n'est pas une variable : il est dans le coffre du déploiement (table
`credentials`, `kind = mcp_user_token`, `provider = messagerie`, une ligne par personne), chiffré par
`KEY_ENCRYPTION_KEY`, posé et retiré par `server/scripts/messagerie-acces.ts`, qui lit l'identifiant
et le mot de passe sur son entrée standard. Le transport le lit à chaque appel pour la personne de la
session ; il n'est jamais écrit dans un résultat, un refus, un journal ou le registre.

### Limites

| | Limite |
|---|---|
| Recherche | 25 messages au plus par appel, les plus récents d'abord. |
| Condensé à résumer | 10 messages au plus, les 600 premiers caractères de chacun. |
| Message lu | 10 Mo au plus ; les pièces jointes sont numérotées et nommées. |
| Lectures simultanées | Un message lu en entier (`read_mail`, `read_attachment`, `summarize_mail`) occupe le serveur le temps de sa lecture : 54 à 62 Mo au plus fort pour un message de 10 Mo (#404 : pic de mémoire résidente d'une seule lecture, dans un processus neuf, médiane de cinq). Avant #404, mesuré de la même façon, 62 à 77 Mo : la source était gardée en un bloc à côté de son analyse ; elle arrive désormais en flux, par morceaux de 1 Mo, et un message de plus de 1 Mo demande un aller-retour de plus au serveur par mégaoctet. L'ordre de grandeur de #299, 30 à 60 Mo, venait d'une autre méthode (des lectures simultanées, relevées dans un processus déjà chauffé) : il ne se compare pas à ces chiffres. `read_mail` et `summarize_mail` ne gardent des pièces jointes que leur liste : leur contenu est compté au passage, jamais gardé (#317). `read_attachment` ne garde que le contenu de la pièce qu'il lit, jamais celui des autres pièces du message (#350). Le déploiement lit 4 messages à la fois. Une personne en lit un à la fois : ses autres lectures attendent derrière la première, 8 au plus en cours ou en attente. La file du déploiement ne compte qu'une demande par personne : 16 personnes au plus y attendent leur tour, et les lectures qui attendent derrière une autre de la même personne ne comptent pas dans ces 16. Une demande attend sa place 60 secondes au plus. Au-delà de ces bornes, rien n'est lu, et le collègue IA lit pourquoi, avec « un nouvel essai peut aboutir » : 8 lectures de messages de la personne étaient déjà en cours ou en attente ; trop de messages étaient en cours de lecture sur le déploiement (file pleine, ou place pas venue en 60 secondes) ; ou, si l'attente a échu dans la voie de la personne, une ou plusieurs lectures qu'elle a demandées avant celle-ci (jusqu'à 7, lues une à la fois) n'étaient pas finies au bout de 60 secondes (#350). Une demande qui attend n'a encore ouvert aucune connexion ; annulée (bouton Stop), elle sort de la file tout de suite. Une lecture en cours, annulée, s'arrête : sa connexion est fermée (un PDF déjà en lecture va à son terme, 20 secondes au plus). |
| Connexions des autres outils | `list_folders`, `search_mail`, `move_mail` et `create_draft` ouvrent 2 connexions IMAP à la fois au plus par personne, à part des lectures : ils ne les retardent pas, et elles ne les retardent pas. Les suivants attendent 60 secondes au plus, puis le collègue IA dit qu'un nouvel essai peut aboutir ; annulés, ils sortent de l'attente tout de suite. Une personne tient donc au plus 3 connexions IMAP à la fois par serveur Escouade (1 de lecture, 2 pour les autres outils), sous la limite par défaut de Dovecot (`mail_max_userip_connections`, 10). L'envoi passe par SMTP, hors de cette borne ; la copie d'un envoi accepté dans les envoyés (#1402) passe sous elle, et si aucune place ne se libère en 60 secondes, elle n'est pas déposée et le collègue IA le dit. |
| Pièce jointe lue (`read_attachment`) | PDF et texte seulement, lus sur place, jamais envoyés ailleurs (l'OCR compris, même ouvert par `OCR_*`). Un PDF : les limites des PDF joints (8 Mo, 300 pages, 20 secondes, 512 Mo). Un texte : 1 Mo, décodé dans le jeu de caractères qu'il annonce (UTF-8 sinon). 19 000 caractères rendus au plus, coupure dite. |
| Envoi | 20 destinataires au plus (copies comprises), 2 000 caractères de texte : ce que la carte de validation montre en entier. Ni copie cachée, ni pièce jointe. Accepté, il a sa copie dans le dossier des messages envoyés, sauf `MESSAGERIE_COPIE_ENVOYES=non` ; refusé ou incertain, il n'en a pas. Un dépôt de copie qui échoue ne change pas l'issue de l'envoi : le collègue IA dit que le courriel est parti et qu'il ne faut pas le renvoyer. Le Message-ID d'un envoi incertain reste au registre (#1402). |
| Brouillon | 20 destinataires, tous dans `MESSAGERIE_DOMAINES`, 20 000 caractères. |
| Classement | Jamais vers la corbeille ni vers une boîte d'envoi (par son nom ou l'attribut `\Outbox`) ; un brouillon ne se déplace pas. |
| Délai | 15 secondes pour se connecter, 30 secondes sans réponse. Un envoi sans réponse est peut-être parti : le collègue IA le dit. Un échec avant l'authentification (chiffrement impossible, hôte introuvable) est dit sans conséquence : rien n'est parti. Une connexion qui n'aboutit pas (port fermé, hôte injoignable, serveur qui ne salue pas à temps, service qui ne parle ni IMAP ni SMTP) aussi : « La messagerie n'a pas pu être jointe », rien n'est lu, écrit ni envoyé, et le reçu d'un envoi dit « non envoyé ». Une coupure après le début de l'échange reste incertaine (#1404). |
| Résultat pour le modèle | Coupé à 20 000 caractères, coupure dite. |

### Flux sortants

Du serveur Escouade : le serveur IMAP de `MESSAGERIE_IMAP_URL` et le serveur SMTP de
`MESSAGERIE_SMTP_URL`, avec l'accès de la personne de la session, et rien d'autre. Ce qui part vers
IMAP : les noms de dossiers, les uid, les mots d'une recherche, le brouillon déposé, et la copie
d'un envoi accepté, déposée dans le dossier des messages envoyés (#1402). Ce qui part
vers SMTP : l'envoi validé, depuis l'adresse de la personne, vers les seuls destinataires de la carte.
L'adresse enregistrée en base pour l'application (`builtin://messagerie`) n'est jamais composée. Une
pièce jointe reçue est lue dans le conteneur et ne part nulle part : ni vers SMTP, ni vers l'OCR de
`OCR_BASE_URL`.

## Agenda de l'organisation (CalDAV) : l'accès de chaque personne

Un collègue IA lit l'agenda d'un agent et ses disponibilités, et y inscrit un rappel ou une invitation
après sa validation, sur le serveur CalDAV de l'organisation (OX App Suite, Calendars, BlueMind, SOGo,
Nextcloud). L'application est servie dans le déploiement (`server/src/plugins/caldav.ts`), qui parle
CalDAV lui-même. Pas à pas : [guide de l'administrateur](guide/administrateurs.md#brancher-lagenda-caldav).

| Variable | Signification |
|---|---|
| `AGENDA_CALDAV_URL` | Le serveur CalDAV : `https://hôte[:port][/chemin]`, la racine (découverte par `/.well-known/caldav`) ou le chemin du service. Sans identifiant, paramètre ni fragment ; jamais l'adresse des identifiants du cloud. `http://` seulement pour un hôte nommé dans `MCP_ALLOWED_HOSTS`. Fermé tant qu'elle manque ou ne vaut rien. |
| `AGENDA_FUSEAU` | Facultatif. Le fuseau IANA dans lequel les heures sont lues, proposées et écrites (`Europe/Paris` par défaut, `America/Cayenne`, `Indian/Reunion`…). Une valeur inconnue ferme l'agenda. |

**L'accès de chaque agent** est dans le coffre (table `credentials`, `kind = mcp_user_token`,
`provider = agenda`, une ligne par personne), chiffré par `KEY_ENCRYPTION_KEY`, posé et retiré par
`server/scripts/agenda-acces.ts`, qui lit l'identifiant et le secret sur son entrée standard. Il ne
part qu'en Basic vers l'origine de `AGENDA_CALDAV_URL`.

| | Limite |
|---|---|
| Période lue | 62 jours au plus ; 1 000 objets et 4 Mo par réponse ; 200 occurrences montrées. |
| Série | 20 000 occurrences dépliées au plus par série, 100 000 pour toute une lecture ; au-delà, la disponibilité est dite incertaine. |
| Délai | 20 secondes par requête. Le bouton Stop coupe une lecture, jamais un dépôt. |
| Entrée | 7 jours au plus, 200 caractères d'objet et de lieu, 2 000 de description, 20 invités. |

## Export du registre vers un SIEM

Chaque ligne du registre d'audit est aussi émise en enregistrement OTLP sur HTTP, pour un SIEM ou un
collecteur OpenTelemetry **désigné par l'administration**. L'export ne bloque jamais une requête : si le
collecteur est injoignable, l'enregistrement est abandonné après nouvelles tentatives, et la ligne en
base reste la référence. Désactivé tant qu'aucun endpoint n'est défini.

| Variable | Signification |
|---|---|
| `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` | Destination des enregistrements, utilisée telle quelle. Prioritaire sur la suivante. |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Adresse de base du collecteur ; `/v1/logs` est ajouté. |
| `OTEL_EXPORTER_OTLP_LOGS_HEADERS` | En-têtes, en paires `clé=valeur` séparées par des virgules. |
| `OTEL_EXPORTER_OTLP_HEADERS` | Idem, si la précédente n'est pas définie. |
| `OTEL_SERVICE_NAME` | `service.name` de chaque enregistrement. `openbot` par défaut. |
| `OPENBOT_OTEL_EXPORT` | `off` désactive l'export même si un endpoint est défini. |

## Postes et superviseur

| Variable | Signification |
|---|---|
| `AGENT_COMPUTER_URL` | Adresse du poste partagé. Si `OPENBOT_SERVICES` nomme des services, le serveur refuse ce poste. Retirez cette adresse pour démarrer sans ordinateur, ou configurez le superviseur. |
| `COMPUTER_TOKEN` | Secret exigé par tout poste. Un poste créé pour une personne ou un collègue IA isolé reçoit un jeton dérivé, qui n'ouvre que lui. |
| `COMPUTER_SUPERVISOR_URL` | Adresse du superviseur qui fournit un poste par personne. Si les deux adresses sont configurées, le superviseur a la priorité. |
| `OPENBOT_SHARED_COMPUTER` | Avec `OPENBOT_SERVICES=instance`, la valeur exacte `true` accepte le poste partagé entre plusieurs personnes. Dès qu'un service est nommé dans `OPENBOT_SERVICES`, le poste partagé est refusé même avec cette valeur. Le superviseur et le démarrage sans ordinateur restent possibles. Voir le [guide du RSSI](guide/rssi.md#ce-quun-collègue-ia-peut-faire). |
| `SUPERVISOR_TOKEN` | Jeton exigé par le superviseur. |
| `COMPUTER_RUNTIME` | `runsc` pour exécuter les postes sous gVisor. |
| `COMPUTER_SANDBOX` | `on` active le bac à sable de Chromium lorsque l'hôte le permet. |
| `COMPUTER_SANDBOX_NAMESPACE`, `COMPUTER_SANDBOX_IDLE_AFTER`, `COMPUTER_SANDBOX_TEMPLATE_FILE`, `COMPUTER_PROVIDER=sandbox` | Retirées avec les ordinateurs en `Sandbox` Kubernetes (#303) : le serveur refuse de démarrer tant que l'une d'elles est posée (`COMPUTER_PROVIDER=sandbox` quelle que soit la casse, #321), et dit quoi poser à la place (`COMPUTER_SUPERVISOR_URL` ou `AGENT_COMPUTER_URL`). `COMPUTER_SANDBOX`, ci-dessus, n'est pas concernée. |
| `COMPUTER_SEPARATE_WORKSPACES` | `on` donne à chaque collègue IA son dossier sur un poste partagé. Les commandes peuvent toutefois lire les autres dossiers : pour séparer les personnes, utiliser un poste par personne. Dans l'image tout-en-un, absente ou vide, elle suit la décision du serveur (`config.singleUser`, #496) : `on` dès qu'un fournisseur d'identité ou une autorité d'organisation (`OPENBOT_ORGANIZATION_AUTH_URL`) est configuré, `off` pour une personne seule (`OPENBOT_SINGLE_USER=true` sans fournisseur ni autorité d'organisation), et `on` si la décision ne se lit pas. |
| `COMPUTER_MAX_BROWSERS` | Nombre de navigateurs ouverts simultanément. `8` par défaut. |
| `COMPUTER_BROWSER_IDLE_MS` | Durée de conservation d'un navigateur inutilisé. 30 minutes par défaut. |
| `COMPUTER_MEMORY_HIGH_PERCENT` | Seuil de mémoire à partir duquel les navigateurs inutilisés sont fermés. `85` par défaut, `0` désactive. |
| `COMPUTER_TAB_IDLE_MS` | Durée avant fermeture d'un onglet d'arrière-plan. 10 minutes par défaut. |
| `COMPUTER_BROWSER_MODE` | `headed` (par défaut sous Linux, sur un écran virtuel Xvfb) ou `headless`. |
| `AGENT_COMPUTER_POLICY` | Règles d'action en JSON : `{"mode":"enforce","deny":[...],"allow":[...]}`. `mode` vaut `enforce` ou `dry-run`. Un JSON invalide empêche le démarrage. |
| `AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS` | `true` autorise la navigation vers des adresses privées et vers les noms du réseau interne (un seul mot, `.local`, `.svc`, `.internal`, `.lan`, `.home.arpa`, `.localdomain`), jamais vers les métadonnées du cloud ni vers SearXNG (le nom de `SEARXNG_URL`, ses autres noms refusés, et son adresse au filtre du poste ; voir `SEARXNG_URL`). Avec elle, « tout autoriser » laisse aussi le filtre du poste d'un collègue IA joindre les adresses privées ; sans elle, il n'admet que l'internet public (#112). Développement local uniquement ; refusé en production. Sans elle, un tel nom ne passe que si une règle de domaine de la politique réseau du collègue IA le couvre. |
| `AGENT_ENDPOINT_ALLOWED_HOSTS` | Adresses privées où un agent externe peut être déclaré, séparées par des virgules. Hôte, avec port facultatif ; correspondance exacte. Réservé aux administrateurs : seul un administrateur crée, repointe, duplique ou essaie un collègue IA sur l'un de ces hôtes, comme sur toute adresse que le déploiement ne fait pas tourner lui-même (voir le [guide du RSSI](guide/rssi.md)). |
| `OPENBOT_ONE_COMPUTER_EACH` | `false` avec `start.sh` : un poste partagé au lieu d'un par personne. |

Exemple de règles d'action pour une administration :

```json
{
  "mode": "dry-run",
  "deny": [
    "initiator.kind == \"routine\" && intent == \"write_tool\"",
    "file.extension == \"exe\"",
    "contains(command, \"curl\")",
    "intent == \"navigate\" && !matches(page.host, \"(^|[.])gouv[.]fr$\")"
  ],
  "allow": ["true"]
}
```

Ces règles refusent qu'une routine écrive dans une application, qu'un fichier `.exe` soit manipulé,
qu'une commande contienne `curl`, et qu'un collègue IA navigue hors des sites en `gouv.fr`. Les
intentions disponibles sont `activate`, `type`, `navigate`, `read`, `read_file`, `download_file`,
`write_file`, `list_files`, `read_tool`, `write_tool` et `run_command`. `contains(x, y)` et
`matches(x, motif)` ignorent la casse. Dans un motif, écrire `[.]` plutôt que `\\.` : la barre oblique
inverse est interprétée deux fois (JSON puis CEL) et la règle ne fait plus ce qu'elle dit.

Commencer en `dry-run` : chaque décision est consignée sans bloquer, ce qui permet d'ajuster les règles
avant de passer en `enforce`. L'écran `/admin/what-if` simule la décision pour une action donnée.

### Flux sortants des postes

Chaque poste filtre ses connexions sortantes par un proxy local qui applique la politique réseau
réglée dans **Admin → Computers → Network** : `allow_all`, `defaults_plus_allowlist`,
`allowlist_only` ou `deny_all`. Les adresses de métadonnées et de lien local sont refusées dans tous
les modes.

Escouade (#176) : sans politique d'organisation ni de groupe en base, la politique est
`allowlist_only` sans règle : l'ordinateur d'un collègue IA ne joint aucun site tant qu'un
administrateur n'en ajoute pas. Le poste refuse aussi toute connexion avant d'avoir reçu sa politique
du serveur. La politique est en base (table `network_policies`) et se règle à l'écran : aucune
variable ni le paquet de déploiement ne la posent. Une installation déjà en service sans politique en
base passe, à la mise à jour, à « rien n'est joignable » : son administrateur pose, avant la version,
sa liste, ou « Autoriser tout accès au réseau » pour garder l'accès d'avant (voir
[le guide de l'administrateur](guide/administrateurs.md#politique-réseau-des-ordinateurs)).

Escouade (#112) : pour un collègue IA, `allow_all` n'admet que l'internet
public, les plages du navigateur de la personne dans le nuage. Le filtre résout chaque nom, refuse un
nom dont une seule adresse est privée ou réservée, et se connecte à l'adresse qu'il a vérifiée.
`AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS=true` (développement local) garde tout ouvert ; pendant un
enregistrement, les adresses d'Escouade restent ouvertes sur leur port. Quand `SEARXNG_URL` est posée,
le nom et l'adresse de SearXNG sont refusés aux collègues IA dans tous les modes, une règle de plage
qui la contient comprise. Le navigateur d'une personne garde sa propre politique.

Derrière un proxy amont, c'est lui qui se connecte, après sa propre résolution : sous `allow_all`, le
poste doit savoir résoudre les noms (un nom qu'il ne résout pas est refusé), et la configuration du
proxy amont doit refuser aux postes les adresses privées et celle de SearXNG, sous
`EGRESS_PROXY_DEFAULT` comme sous `EGRESS_PROXY_<ID_DU_COLLÈGUE_IA>` (ci-dessous) : une commande du
terminal, qui n'a pas d'identité, et un collègue IA sans variable propre sortent par
`EGRESS_PROXY_DEFAULT`. Le navigateur d'une personne y sort aussi : derrière un tel proxy, sa barre
d'adresse n'ouvre plus SearXNG, et le Recorder ne joint plus une Escouade à une adresse privée. Un
service interne qu'une liste d'autorisation ouvre à un collègue IA n'est plus joint non plus. Laisser
ces adresses ouvertes au proxy, c'est les laisser joignables par lui à un collègue IA : voir
[Recherche sur le web public](web-research.md).

Pour sortir par le proxy de l'administration, utiliser `egress.env` à la racine du dépôt (ignoré par
Git) :

```sh
# egress.env
EGRESS_PROXY_DEFAULT=http://proxy.interne:8080
EGRESS_PROXY_COURRIER=http://proxy-courrier.interne:8080
```

`EGRESS_PROXY_<ID_DU_COLLÈGUE_IA>` vise un collègue IA, `EGRESS_PROXY_DEFAULT` les autres. Ne pas
définir `HTTP_PROXY` ni `HTTPS_PROXY` : le filtre du poste les utilise pour lui-même et enchaîne vers
le proxy désigné ici.

Un processus qui ouvre une socket brute en ignorant le proxy n'est pas arrêté par ce filtre. Dans la
composition avec le serveur dedans, le réseau des ordinateurs l'arrête (ci-dessous) ; ailleurs, c'est
le rôle du pare-feu du déploiement. Les commandes du terminal vers la boucle locale du poste ne
passent pas non plus par lui (`NO_PROXY`). Voir [Recherche sur le web public](web-research.md) pour le
terminal et SearXNG.

Le superviseur lit aussi `COMPUTER_IMAGE`, `COMPUTER_NAMESPACE` (`openbot` par défaut ; il préfixe les
conteneurs et volumes), `COMPUTER_NETWORK` (ci-dessous), `COMPUTER_MEMORY_BYTES` (limite mémoire par
poste) et `DOCKER_SOCKET`. Pour Podman sans privilèges sous Linux :
`ENGINE_SOCKET=$XDG_RUNTIME_DIR/podman/podman.sock`.

### Sortie réseau des ordinateurs, fermée par le réseau

Escouade (#550) : dans la composition avec le serveur dedans (`docker compose --profile openbot`),
les ordinateurs des collègues IA sont sur un réseau Docker interne, `<COMPUTER_NAMESPACE>-ordinateurs`
(`internal: true`, `com.docker.network.bridge.gateway_mode_ipv4: isolated`, et l'IPv6 épinglée :
`enable_ipv6: false` et `com.docker.network.bridge.gateway_mode_ipv6: isolated`, pour qu'un démon qui
active l'IPv6 par défaut ne donne pas à ce réseau une passerelle IPv6 qui joint l'hôte). C'est le cas du poste
partagé (`agent-computer`) et de chaque ordinateur du superviseur, navigateur d'une personne compris.
Ce réseau n'a ni route vers l'extérieur, ni résolution des noms extérieurs, ni accès à l'hôte Docker.
Une connexion directe du terminal (`curl --noproxy '*'`, socket brute) n'a donc nulle part où aller.
Le seul chemin vers l'extérieur est le service `sortie`, à cheval sur ce réseau et le réseau par
défaut. C'est le filtre du poste lui-même, dans la même image, et il n'admet que ce que l'exploitant
nomme.

| Variable | Signification |
|---|---|
| `SORTIE_HOTES` | Dans `.env`. Ce que les ordinateurs peuvent joindre, séparé par des virgules ou des espaces. Un nom (`albert.api.etalab.gouv.fr`) admet aussi les noms en dessous ; `*.gouv.fr` n'admet que ceux-là. Une adresse s'écrit `172.20.0.5:8000` ou `[2001:db8::1]:443`, une plage `172.20.0.0/28:8000`. Chaque entrée peut porter un port (`:443`) ou une suite de ports (`:8000-8100`) ; pour deux ports d'un même hôte, deux entrées (`site.fr:443 site.fr:8443`). `*` admet tout l'internet public, jamais une adresse privée ou réservée. **Un nom admis ne mène qu'à l'internet public** : s'il se résout en adresse privée, de bouclage, de lien local ou réservée (un service de la composition, par exemple), il est refusé, sauf si cette adresse, ou sa plage, est écrite dans la liste. Un service interne s'écrit donc avec son adresse (`mcp-interne 172.20.0.5:8000`). **Une adresse ou une plage écrite est ouverte à tous les ordinateurs, à leur terminal compris**, qui joint `sortie` sans passer par la liste de l'écran : écrivez une adresse seule, avec son port, jamais une plage large. Une plage qui couvre les réseaux de la composition (`172.16.0.0/12`, ou `10.0.0.0/8` sur un démon dont les réseaux sont en 10.x) leur ouvre ce que `sortie` joint sur le réseau par défaut : le superviseur et sa socket Docker, les agents, SPIRE, et l'hôte Docker lui-même. **Absente ou vide : rien.** Une entrée illisible empêche `sortie` de démarrer, et son journal la nomme. Chaque entrée est validée par le même code que les règles de l'écran Réseau (`parseEgressRules`). |
| `SORTIE_URL` | Posée par la composition (`http://sortie:3128`) pour le poste partagé et pour le superviseur, qui la transmet à ses ordinateurs comme `EGRESS_PROXY_*`. Le filtre du poste y enchaîne toute connexion qu'il admet, et lui demande la résolution des noms. Elle l'emporte sur `EGRESS_PROXY_*`, qu'aucune route ne joindrait depuis ce réseau. Vide : sortie directe, comme avant. Ne pas l'écrire dans `.env`. |
| `COMPUTER_NETWORK` | Le réseau où le superviseur pose ses ordinateurs. La composition lui donne `<COMPUTER_NAMESPACE>-ordinateurs` par défaut. Une valeur écrite dans `.env` le remplace et sort les ordinateurs du réseau fermé : la retirer. Le superviseur le dit au démarrage, dans son journal (`computer-network-outside-closed`), quand `SORTIE_URL` est posée et que `COMPUTER_NETWORK` vaut autre chose que ce réseau, ou rien. Vide dans l'installation d'essai : le pont par défaut, avec un port de boucle locale publié. |

**Deux étages, qui se combinent.** La politique réseau de l'écran (#176, ci-dessus) décide, collègue
IA par collègue IA, ce que son navigateur et son terminal joignent. `SORTIE_HOTES` est le plafond du
déploiement, tenu par le réseau, que rien sur l'ordinateur ne contourne. Un site doit être dans les
deux. Le plafond vient de l'exploitant, dans `.env`, et non de l'écran : un compte d'administrateur
compromis ne peut pas l'élever.

**Ce que fait `sortie`.**

- Il garde les refus du filtre : métadonnées du nuage, lien local. Il résout lui-même chaque nom que
  la liste peut admettre (point suivant), refuse un nom dont une seule adresse est privée, de
  bouclage, de lien local ou réservée, admis ou non, sauf adresse ou plage écrite dans la liste, et
  se connecte à l'adresse vérifiée. Un nom qui répondrait une adresse publique au poste, puis une
  adresse interne au mandataire (*DNS rebinding*), est donc refusé là. Derrière le proxy de
  l'administration (`EGRESS_PROXY_DEFAULT`), c'est ce proxy qui résout un nom admis par son écriture
  et s'y connecte : sa configuration doit refuser les adresses privées.
- Il juge un nom avant de le résoudre, sur chacune de ses voies : `CONNECT`, requête HTTP en adresse
  absolue, derrière le proxy de l'administration compris (#982). Un nom qu'aucune entrée ne nomme,
  sur un port qu'aucune adresse ni plage de la liste n'ouvre, est refusé sans requête DNS : une
  commande qui vise `sortie` ne fait pas sortir une donnée dans un nom. La règle reste la même : une
  adresse ou une plage écrite admet aussi un nom qui s'y résout, sur ses ports. Sur ces ports (tous,
  pour une entrée sans port), un nom absent de la liste est donc résolu pour être jugé, et sous `*`,
  tout nom l'est : la fuite par le DNS y reste ouverte (#999). Une raison de plus d'écrire une adresse
  seule, avec son port.
- Aucune requête ne le fait tomber (#1000). Une requête qu'il ne lit pas reçoit un 400, et une
  réponse de site qu'il ne sait pas réécrire (un statut `000`), un 502 ; une réponse qu'un site rompt
  au milieu (un trailer mal formé) est coupée, pas finie, pour que le client ne la prenne pas pour
  entière ; le processus reste debout.
  Avant, une seule requête à une URL invalide (`GET http://a%00b.exemple.fr/`), venue du terminal de
  n'importe quel ordinateur, l'arrêtait, et avec lui la sortie de tous. Un nom qui ne s'écrit pas
  comme un nom d'hôte (un octet nul, un caractère de contrôle, une espace, une étiquette vide ou de
  plus de 63 octets, un nom de plus de 253 octets) n'est ni résolu, ni joint, ni écrit au journal,
  sur aucune voie, `/resoudre` compris. Une cible `CONNECT` nomme un nom, une adresse IPv4 ou une
  adresse IPv6 entre crochets, et un port écrit en chiffres, de 1 à 65535. Le filtre de chaque poste,
  le même code, fait de même : un statut `000` arrêtait aussi l'ordinateur.
- Il résout un nom pour les ordinateurs (`GET /resoudre?nom=`), que leur réseau ne résout plus, et
  seulement un nom qu'une entrée nomme (tous sous `*`) : un autre nom ne part pas en requête DNS.
- Il lit `SEARXNG_URL`, la variable du serveur, et refuse cet hôte par son nom et par ses adresses,
  même nommé dans `SORTIE_HOTES` ou couvert par l'une de ses plages (#112).
- Il lit `egress.env` et enchaîne vers `EGRESS_PROXY_DEFAULT`. Dans cette forme, les
  `EGRESS_PROXY_<ID_DU_COLLÈGUE_IA>` ne servent plus : tous les ordinateurs sortent par `sortie`.
- Il tourne sans droits : utilisateur 65534, système de fichiers en lecture seule, aucune capacité.

**Ce que voit l'exploitant.** `docker compose logs sortie` dit, au démarrage, ce qui est admis
(« Admis : rien… » quand la liste est vide). Il ajoute une ligne par refus : « sortie : connexion
refusée vers `hôte:port`. … Pour l'ouvrir, l'exploitant l'ajoute à SORTIE_HOTES. », ou « résolution
refusée pour `nom`, absent de SORTIE_HOTES. ». Côté collègue IA, la page ne charge pas, et une
commande reçoit un refus 403.

**Le navigateur d'une personne et l'enregistrement.** Le navigateur d'une personne dans le nuage
sort aussi par `sortie`. Sous une liste vide il ne joint rien, et `*` lui rend l'internet public.
Pour enregistrer (Recorder), il joint l'adresse publique d'Escouade : `*`, ou son nom, la couvre si
elle se résout vers une adresse publique ; sinon, écrire aussi son adresse. `COMPUTER_LOOPBACK_RELAYS` et `host.docker.internal` ne
mènent nulle part depuis ce réseau, qui n'a pas de passerelle : ils servent à l'application de bureau,
qui relève de l'installation d'essai.

**Ce que la composition ne ferme pas.**

- L'installation d'essai (`scripts/start.sh`). Son serveur tourne sur la machine et joint les
  ordinateurs par un port publié, qu'un réseau interne n'a pas. `start.sh` ajoute
  `docker/compose/essai.yml`, qui garde la topologie d'avant (sauf si `COMPOSE_FILE` est déjà posée),
  et le dit au lancement.
- L'image tout-en-un : le serveur et le terminal y partagent un espace réseau. Voir
  [Déploiement](deployment.md).
- Le serveur, les agents et le superviseur : leur sortie est tenue par le code et les variables (voir
  le [guide du RSSI](guide/rssi.md#ce-qui-sort-du-déploiement)), pas par ce réseau.

**Prérequis et vérification.** Il faut Docker Engine 28 ou plus (`gateway_mode_ipv4`) ; Podman n'est
pas éprouvé.

- `docker network inspect <COMPUTER_NAMESPACE>-ordinateurs` montre `"Internal": true`,
  `"EnableIPv6": false`, les options `gateway_mode_ipv4` et `gateway_mode_ipv6` à `isolated`, et
  aucune passerelle dans aucune entrée d'`IPAM.Config` (`Gateway` vide).
- Le journal du superviseur ne porte pas `computer-network-outside-closed`.
- `docker compose exec agent-computer curl -sS -m 5 --noproxy '*' https://example.com` échoue.
- Le banc `tests/sortie-reseau.docker.test.ts` éprouve tout cela sur la vraie composition, dans la CI.
  Il donne aussi à `sortie` un faux DNS, à la place des résolveurs de l'hôte, et vérifie qu'aucun nom
  refusé n'y arrive, par `CONNECT`, en HTTP ou par `/resoudre` (#982), pas même un nom à l'octet nul
  sous un nom admis, et que `sortie` n'a démarré qu'une fois, une URL invalide reçue (#1000).

Les postes appartiennent au superviseur, pas à Compose : `docker compose down -v` ne les supprime pas.

```sh
docker ps -aq --filter "label=openbot.namespace=openbot" | xargs -r docker rm -f
docker volume ls -q --filter "label=openbot.namespace=openbot" | xargs -r docker volume rm
```

### Contrôles anti-robot

Un collègue IA ne résout jamais un contrôle anti-robot : il demande à l'agent de le faire dans l'écran
en direct, puis de lui rendre la main. Les mécanismes d'OpenBot pour réduire ces contrôles (signature
Web Bot Auth, proxy résidentiel) ne sont pas retenus dans Escouade.

## Ports

| Service | Port par défaut | Variable |
|---|---|---|
| `app` | 3010 | `APP_PORT` |
| `server` | 3001 | `SERVER_PORT` |
| `agent-computer` | 4100 | `COMPUTER_PORT` |
| `agent-bot` | 4200 | `BOT_PORT` |
| `agent-langgraph` | 4201 | `LANGGRAPH_PORT` |
| `supervisor` | 4500 (hôte) / 4300 (conteneur) | `SUPERVISOR_PORT` |
| PostgreSQL | 5432 | `POSTGRES_PORT` |

Un service déplacé exige aussi la mise à jour de l'adresse correspondante : `DATABASE_URL`,
`AGENT_COMPUTER_URL`, `MANAGED_AGENT_AG_UI_URL`. Dans la composition, `migrate`, `server` et `worker`
se connectent à `postgres` sous `openbot` ; `DATABASE_CONTAINER_URL` leur donne un autre compte, celui
du registre protégé ([Protéger le registre](guide/rssi.md#protéger-le-registre), #549). Pour deux déploiements sur le même hôte Docker,
donner au second ses propres `COMPOSE_PROJECT_NAME`, `COMPUTER_NAMESPACE`, `COMPUTER_IMAGE` et
`DEPLOYMENT_ID`.

## Images

Escouade ne publie pas d'image. Sans réglage, Compose construit chaque service localement. Pour un
déploiement, construire les images, les pousser dans le registre de l'administration et les référencer
par empreinte : `COMPUTER_IMAGE`, `SUPERVISOR_IMAGE`, `BOT_IMAGE`, `LANGGRAPH_IMAGE`, `SERVER_IMAGE`,
avec `IMAGE_PULL_POLICY=missing`.

## Paquet de configuration

Le paquet contient cinq fichiers YAML obligatoires et des éléments facultatifs :

```text
examples/service-public/
├── brand.yaml
├── agents.yaml
├── channels.yaml
├── model.yaml
├── knowledge.yaml
├── skills.yaml      (facultatif)
├── agents/          (facultatif, un collègue IA par fichier)
└── catalog/         (dans examples/fintech : collègues IA à copier dans agents/)
```

`avatar_seed` peut nommer l'une des 24 têtes de l'interface (`tete-01` … `tete-24`) ; toute autre
valeur en tire une de façon stable.

Toute expression `${NOM}` est remplacée par la variable d'environnement correspondante ;
`${NOM:-valeur}` utilise la valeur de repli si la variable est absente ou vide. Une variable sans valeur
ni repli empêche le démarrage.

### `brand.yaml`

```yaml
tenant:
  id: escouade
  product_name: Escouade
```

`tenant.id` possède les collègues IA et conversations créés par le paquet, et nomme le déploiement si
`DEPLOYMENT_ID` n'est pas défini. Un paquet qui change d'identifiant liste les anciens dans
`former_ids`. Thème facultatif :

```yaml
skin:
  stylesheet: theme.css
```

Le CSS de thème ne peut contenir que des blocs `:root` et `.dark`, des variables de thème autorisées, et
ni `@import` ni `url()`.

### `agents.yaml`

```yaml
agents:
  - id: courrier
    name: Courrier
    title: Secrétariat général
    role_description: Trier le courrier entrant, préparer les projets de réponse et les soumettre à validation.
    avatar_seed: courrier
    type: built-in
    system_prompt: >-
      Answer from the sources you can reach with the tools you have been given, and cite what you
      used. Write to people in French.

  - id: subventions
    name: Subventions
    title: Instruction des dossiers
    role_description: Vérifier la complétude des dossiers et préparer la note d'instruction.
    type: remote-ag-ui
    endpoint: ${SUBVENTIONS_AG_UI_URL:-}
```

Chaque collègue IA exige `id`, `name`, `title`, `role_description` et `type`.

| Type | Champ requis |
|---|---|
| `built-in` | `system_prompt` |
| `remote-ag-ui` | `endpoint` ; `system_prompt` facultatif |
| `remote-mastra` | `endpoint`, et `remote_agent_id` pour choisir un agent sur ce serveur Mastra ; `system_prompt` facultatif |

Un collègue IA distant dont l'endpoint est vide est ignoré, et retiré des `permitted_agents` de chaque
conversation. Un collègue IA distant reçoit du paquet sa `role_description` et, s'il en a un, son
`system_prompt` (#852) : ses consignes, envoyées après sa `role_description` dans son rôle permanent.
Sans `system_prompt`, rédiger la `role_description` comme sa consigne complète. Un `system_prompt`
vide fait refuser le paquet. Un collègue IA peut lister `skills:` (compétences de `skills.yaml`).

### `agents/`

Un collègue IA peut aussi occuper un fichier à lui dans `agents/`. Seuls `.yaml` et `.yml` sont lus,
dans l'ordre alphabétique. Deux fichiers déclarant le même `id` empêchent le démarrage. **Supprimer un
fichier ne retire pas le collègue IA d'un déploiement qui l'a déjà enregistré** : renseigner
`deleted_at` dans sa ligne `agent_profiles`.

### `channels.yaml`

```yaml
channels:
  - id: secretariat
    name: Secrétariat général
    description: Courrier et parapheur.
    permitted_agents: [courrier]
    allowed_groups: [secretariat]
```

Chaque conversation exige `id`, `name`, `description`, `permitted_agents` et `allowed_groups`.
**`allowed_groups` est validé et stocké, mais rien ne le lit** : ce n'est pas un contrôle d'accès.
L'accès à une conversation dépend uniquement de l'appartenance (`channel_memberships`).

### `model.yaml`

Voir [Modèles : Albert](#modèles--albert). `provider` vaut `openai` ou `anthropic` ;
`credential_secret_ref` est une référence à un identifiant stocké, jamais une valeur.

### `knowledge.yaml`

```yaml
sources:
  - type: google-drive
    roots: [Politiques]
```

Le fichier est validé au démarrage, mais rien ne lit encore les sources. Pour Escouade, les sources
documentaires viendront de La Suite numérique (Docs, Fichiers), exposée en serveurs MCP (lot 4). Le
paquet par défaut (`examples/service-public`) le livre vide, `sources: []` (#205).

### `skills.yaml` (facultatif)

```yaml
skills:
  - slug: trouver-un-document
    title: Trouver un document
    summary: Chercher un fichier dans les sources connectées et lire son contenu.
    instructions: >-
      Search first, then read the file you found rather than answering from its title.
    tools:
      - docs/search
      - docs/read
```

Chaque compétence devient une compétence de déploiement au démarrage. `tools` sert à limiter les outils
proposés au modèle quand un collègue IA en détient plus de douze ; **nommer un outil ici n'accorde
rien**. Les slugs comptent de 2 à 40 caractères (minuscules, chiffres, tirets).

## Procédure de modification

1. Modifier la valeur de `.env` ou le fichier YAML concerné.
2. Vérifier les références croisées, en particulier `channels[].permitted_agents`.
3. Ne jamais placer d'identifiant en clair dans le YAML.
4. Redémarrer le serveur ; une configuration invalide empêche le démarrage.
5. Lancer :

   ```sh
   bun run format:check
   bun run lint
   bun run typecheck
   bun run test
   ```
