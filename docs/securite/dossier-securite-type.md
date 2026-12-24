<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Dossier de sécurité type

Ce dossier est la trame de l'homologation d'une instance d'Escouade. L'exploitant le recopie dans
son propre dépôt, privé, et le complète pour son contexte : chaque champ à remplir porte la marque
**[À remplir]**. Ce dépôt ne contient rien sur une organisation cliente. Les choix et la
configuration d'une instance n'ont leur place que dans la copie de l'exploitant.

Le [guide du RSSI](../guide/rssi.md) reste la référence détaillée. Ce dossier ne le recopie pas :
chaque partie y renvoie. Ce qu'il affirme a été lu dans le code et la documentation de `main` au
commit `95a36adc` (10 décembre 2026). Les numéros de ligne cités sont ceux de ce commit. Ils
dérivent avec le code : le fichier et la fonction font foi. Pour une version plus récente, relire le
[journal des versions](../../CHANGELOG.md) depuis ce commit.

Ce que garde `tests/dossier-securite.test.ts` :

- chaque variable que cite la colonne « État » du tableau
  [Ce qui sort du déploiement](../guide/rssi.md#ce-qui-sort-du-déploiement) apparaît dans la matrice
  des flux (partie 2) ;
- chaque réglage forcé ou fermé par défaut de `server/src/sovereign-defaults.ts` y figure avec sa
  valeur ;
- chaque lien de ce dossier mène à une page et à une section qui existent, et chaque fichier cité
  existe.

Le test ne garde pas le reste : il ne vérifie ni les numéros de ligne, ni qu'un flux ajouté au code
sans passer par le guide figure ici.

## Fiche de l'instance

| Rubrique | Valeur |
|---|---|
| Organisation responsable du traitement | **[À remplir]** |
| Autorité d'homologation | **[À remplir]** |
| RSSI, exploitant, contact en cas d'incident | **[À remplir]** |
| Version d'Escouade (tag) et empreinte (`sha256`) de chaque image déployée | **[À remplir]** |
| Forme de déploiement retenue (partie 1) | **[À remplir]** |
| Hébergeur, lieu des machines, réseau | **[À remplir]** |
| Fournisseur des modèles (`OPENAI_BASE_URL`) et son lieu de service | **[À remplir]** (Albert dans le profil souverain, `.env.souverain.example`) |
| Fournisseur d'identité | **[À remplir]** (ProConnect dans le profil souverain) |
| Services déclarés (`OPENBOT_SERVICES`), nombre de personnes | **[À remplir]** |
| Flux ouverts, par leur numéro dans la matrice (partie 2) | **[À remplir]** |
| Fonctions non retenues rouvertes (`OPENBOT_UPSTREAM_FEATURES`), sans prise en charge | **[À remplir]** (aucune par défaut) |
| Date de la décision, durée de validité | **[À remplir]** |

## 1. Périmètre et architecture

### Composants

| Composant | Rôle | Où il tourne |
|---|---|---|
| Application web | Interface : conversations, écran en direct, administration. Servie par le serveur en production. | Navigateur de chaque personne |
| `server` | API, runtime des collègues IA, authentification, règles d'action, registre d'audit, coffre, connecteurs | Conteneur |
| PostgreSQL avec pgvector | Conversations, pièces jointes, mémoires, coffre chiffré, registre d'audit, file de travail | Conteneur `postgres`, base gérée, ou dans l'image (`EMBEDDED_POSTGRES=on`) |
| `worker` | Planificateur des routines | Conteneur de la composition ; hors de l'image tout-en-un |
| Ordinateur des collègues IA (`agent-computer`) | Chromium, terminal, dossier `/workspace`, filtre de sortie | Un conteneur partagé, ou un par personne avec le superviseur |
| `supervisor` | Crée, arrête et réinitialise un ordinateur par personne, par la socket Docker | Conteneur de la composition |
| `sortie` | Mandataire de sortie des ordinateurs, n'admet que `SORTIE_HOTES` | Conteneur de la composition (`--profile openbot`) |
| Harnais (`agent-bot`, `agent-langgraph`, `agent-harness`) | Collègues IA exposés en AG-UI hors du serveur | Conteneurs facultatifs |
| SPIRE (`spire-server`, `spire-agent`) | Identité des postes | Conteneurs facultatifs |
| Grist, SearXNG, serveurs MCP internes (Judilibre…) | Briques facultatives, déployées à part | **[À remplir]** |

Détail : [Architecture](../architecture.md#services-et-ports) et [Déploiement](../deployment.md).

### Formes de déploiement

| Forme | Sortie réseau des ordinateurs | Pour |
|---|---|---|
| Composition avec le serveur dedans (`docker compose --profile openbot`) | **Fermée par le réseau** : réseau Docker interne, passerelle isolée, sans IPv6 (`docker-compose.yml:711-717`). Seul chemin : `sortie`, qui n'admet que `SORTIE_HOTES`. | Une instance avec un ordinateur par personne |
| Image tout-en-un (`Dockerfile`) | **Pas fermée par l'image** : le serveur, l'ordinateur et son terminal partagent un espace réseau. À fermer par une règle de sortie de l'hôte ou de la plateforme, ou en retirant le terminal (`deny: intent == "run_command"`). | Un conteneur, sans superviseur |
| Installation d'essai (`scripts/start.sh`) | Pas fermée (`docker/compose/essai.yml`) | Un poste de développement, jamais une instance |

Voir [Sortie réseau des ordinateurs, fermée par le
réseau](../configuration.md#sortie-réseau-des-ordinateurs-fermée-par-le-réseau) et [Contenu de
l'image](../deployment.md#contenu-de-limage).

**Réseaux de la composition** (`docker-compose.yml:691-717`) :

| Réseau | Interne | Services | Ce qui tient la sortie |
|---|---|---|---|
| `data` | Non | `postgres`, `migrate`, `server`, `worker` | Le code : aucun appel voulu hors de la base et du serveur |
| `default` | Non | `server`, `sortie`, `supervisor`, `spire-*`, harnais | Le code et les variables de l'exploitant (partie 2) |
| `<COMPUTER_NAMESPACE>-ordinateurs` | Oui, passerelle isolée, sans IPv6 | `agent-computer`, ordinateurs du superviseur, `sortie`, `server` | Le réseau : rien n'en sort, sauf par `sortie` |

**Ports publiés.** Dans la composition, chaque port publié l'est sur la boucle locale de l'hôte
(`127.0.0.1` et `[::1]`) : `docker-compose.yml:34-35` (PostgreSQL), `:201-204` (serveur et
application), `:274-275` (ordinateur, sans effet tant qu'il n'est que sur le réseau interne),
`:508-509` (superviseur), `:545-546`, `:589-590` et `:629-630` (harnais). `sortie` et `worker` ne
publient rien. L'image tout-en-un n'expose que 3001 (`Dockerfile:351`) ; son
ordinateur n'écoute que sur `127.0.0.1:4100` (`docker/s6/s6-rc.d/computer/run:79`).

### Schéma

```text
Navigateur de la personne ── HTTPS ──> proxy TLS de l'exploitant ──> server :3001
server ──> PostgreSQL :5432                                   (réseau data)
worker ──> PostgreSQL, puis server /internal/routines/run     (réseau data)
server ──> superviseur :4300 ──> socket Docker de l'hôte       (réseau default)
server ──> ordinateur(s) :4100                                (réseau ordinateurs, interne)
ordinateur(s) ──> sortie :3128 ──> SORTIE_HOTES, ou EGRESS_PROXY_DEFAULT
server ──> chaque fournisseur nommé par une variable           (partie 2)
```

### Frontières de confiance

| Frontière | Ce qui la tient | Référence |
|---|---|---|
| Personne et serveur | Connexion par le fournisseur d'identité, session par cookie du déploiement, rôles vérifiés côté serveur | [L'authentification](../guide/rssi.md#lauthentification) |
| Collègue IA et ses actions | Règles d'action du déploiement (CEL), validation des actions sensibles à chaque fois, registre | [Ce qu'un collègue IA peut faire](../guide/rssi.md#ce-quun-collègue-ia-peut-faire) |
| Ordinateur et extérieur | Deux politiques, poussées par le serveur au filtre du poste. Collègues IA : la politique réseau de l'écran (liste vide par défaut). Navigateur d'une personne (écran Navigateur) : tout l'internet public et les adresses d'Escouade, sans décision d'un administrateur (`server/src/browser/egress.ts:35-59`). Dans la composition, les deux sous le plafond `SORTIE_HOTES`. | Matrice, flux F44 à F51 |
| Serveur et extérieur | Une variable écrite par l'exploitant, ou une décision d'un administrateur à l'écran | Partie 2 |
| Application et registre d'audit | Le compte de l'application ne peut ni modifier ni supprimer une ligne du registre protégé | [Protéger le registre](../guide/rssi.md#protéger-le-registre) |
| Service et service | Cloisonnement des sources, des compétences et du registre par service | [Cloisonnement entre services](../guide/rssi.md#cloisonnement-entre-services) |

**[À remplir]** : forme retenue, proxy TLS devant le serveur, règle de sortie de l'hôte (partie 2.10),
emplacement de la base et de ses sauvegardes.

## 2. Matrice des flux

Chaque flux sortant possible, avec son état **par défaut** : aucune variable écrite, aucune
décision d'un administrateur, après les réglages que `server/src/sovereign-defaults.ts` impose au
démarrage. Ce fichier est chargé avant le code du serveur : premier import de `server/src/index.ts`
et, en production, de `server/src/production-entry.ts:14-15`, avant `eventsource` (#994). Il règle
`process.env` ; ce que Bun lit lui-même au lancement, `DO_NOT_TRACK` pour ses rapports de plantage,
est posé là où chaque processus Bun est lancé (F55). Une variable vide compte comme absente. Le
profil souverain (`.env.souverain.example`) ouvre les modèles vers Albert et l'identité vers
ProConnect.

**Les fonctions d'OpenBot non retenues ont une porte de plus** (#206). Composio, Arcade, Slack et
Teams par OpenTag, les SMS par Twilio, le courriel entrant par Amazon SES, la voix en direct, Web Bot
Auth et l'édition personnelle ne se rouvrent plus par leurs seules variables : sans la clé de la
fonction dans `OPENBOT_UPSTREAM_FEATURES` (`composio`, `arcade`, `opentag`, `twilio`,
`inbound-email`, `voice`, `web-bot-auth`, `personal-edition`), `sovereign-defaults.ts` retire ses
variables de l'environnement avant que tout autre module ne les lise, et le démarrage les nomme
(`server/src/fonctions-non-retenues.ts:59-105`, `server/src/sovereign-defaults.ts:75-78`). Rouverte, une fonction n'est pas prise en charge.
Les variables du bureau et du mobile sont toujours retirées : aucune clé ne les rouvre
(`server/src/fonctions-non-retenues.ts:112-120`). Une clé inconnue refuse le démarrage. Vérifié par
`server/tests/egress-non-retenu.integration.test.ts` et
`server/tests/fonctions-non-retenues-lectures.test.ts`.

Un numéro ne change pas quand un flux s'ajoute : le nouveau prend le numéro suivant, là où il se
range (F55 est dans la partie 2.5), pour que les renvois d'une copie de ce dossier restent justes.

Les colonnes : le flux, sa source et sa destination, le protocole et le port, l'état par défaut, ce
qui l'ouvre, ce qui part, et où c'est tenu (code, guide, test). Le détail de chaque ligne est dans
[Ce qui sort du déploiement](../guide/rssi.md#ce-qui-sort-du-déploiement).

### 2.1 Coupés ou fermés dans le code

| N° | Flux | De → vers | Protocole | Par défaut | Ce qui l'ouvre | Ce qui part | Tenu par |
|---|---|---|---|---|---|---|---|
| F1 | Télémétrie de l'éditeur d'origine (CopilotKit, par Segment et PostHog) | Serveur → service de télémétrie de CopilotKit | HTTPS | **Coupée**, forcée : `COPILOTKIT_TELEMETRY_DISABLED=1`, `DO_NOT_TRACK=1`, `OPENBOT_PRODUCT_TELEMETRY=0` | Rien : aucune variable ne la rouvre | Rien | `server/src/sovereign-defaults.ts:33-37` ; ordinateur de l'image (`docker/s6/s6-rc.d/computer/run:79`) ; `server/tests/sovereign-defaults.test.ts`, `server/tests/egress-copilotkit.integration.test.ts` |
| F2 | Catalogue des capacités des modèles (models.dev) | Serveur → `models.dev` ou un miroir | HTTPS 443 | **Fermé** : `OPENBOT_MODEL_CAPABILITIES_URL=off` | Une adresse écrite dans `OPENBOT_MODEL_CAPABILITIES_URL` | Une requête anonyme, sans donnée de conversation | `server/src/sovereign-defaults.ts:43`, `server/src/model-catalogue.ts:806-810` |
| F3 | Interface générée en HTML, qui charge ce que le modèle écrit (CDN public compris) | Navigateur de la personne → hôtes que nomme le HTML généré | HTTPS | **Fermée** : `OPENBOT_GENERATIVE_UI_HTML=false`, et `OPENBOT_GENERATIVE_UI=false` | `OPENBOT_GENERATIVE_UI_HTML=true` avec `OPENBOT_GENERATIVE_UI=true`, et rien d'autre (#490) ; `OPENBOT_GENERATIVE_UI=true` seul n'ouvre que les interfaces A2UI | Ce que le HTML demande, ressources et navigation du cadre, adresse et chaîne de requête choisies par le modèle. Ouvertes ou non, les interfaces A2UI ne chargent rien : composants médias en texte, fonds `url(…)` retirés. | `server/src/sovereign-defaults.ts:46-49`, `server/src/config.ts` (`generativeHtmlEnabled`) ; `app/tests/images-exterieures-navigateur.test.tsx`, `server/tests/copilot-postgres-mode.integration.test.ts`, `app/tests/a2ui-medias.test.tsx`, `app/tests/a2ui-css.test.tsx`, `app/tests/a2ui-surcharges.test.ts` |
| F4 | Dictée du navigateur (Web Speech API) | Navigateur de la personne → éditeur du navigateur | HTTPS | **Fermée** : `OPENBOT_BROWSER_DICTATION=false` | `OPENBOT_BROWSER_DICTATION=true` | Au premier usage, le téléchargement du modèle de la langue. La voix reste sur l'appareil (`processLocally`) : garantie tenue par le navigateur, que le déploiement ne peut pas observer. | `server/src/sovereign-defaults.ts:53` ; `app/tests/dictee-navigateur.test.tsx` |
| F5 | Sources de mémoire automatiques | Serveur → applications connectées par chaque personne | HTTPS | **Fermées** : `OPENBOT_MEMORY_SOURCE_DEFAULTS=false` | `OPENBOT_MEMORY_SOURCE_DEFAULTS=true` | Des lectures en tâche de fond, au nom de la personne, vers ses applications (flux F29 à F33) | `server/src/sovereign-defaults.ts:57` |
| F62 | Composants du Banc d'essai (`custom_*`), dont le code charge ce que les arguments du modèle nomment | Navigateur de la personne → hôtes que nomment le code du composant et les arguments du modèle | HTTP, HTTPS | **Fermés** : `OPENBOT_SANDBOXED_COMPONENTS=false` | `OPENBOT_SANDBOXED_COMPONENTS=true`, et rien d'autre (#1041) ; les interrupteurs des interfaces générées ne les ouvrent pas | Ce que le code du composant, écrit par un administrateur, demande avec les arguments du modèle (`window.__args`) : une image, un `fetch`, la navigation du cadre, adresse et chaîne de requête choisies par le modèle. Fermés, aucun composant n'est rendu, proposé ni dessiné ; l'aperçu du Banc d'essai tourne sur les arguments d'exemple de l'administrateur. | `server/src/sovereign-defaults.ts`, `server/src/config.ts` (`sandboxedComponentsEnabled`), `server/src/components/sandboxed-routes.ts`, `app/src/lib/copilot/sandboxed-tools.tsx` ; `server/tests/sandboxed-routes.test.ts`, `app/tests/sandboxed-tools-fermes.test.tsx`, `app/tests/images-exterieures-navigateur.test.tsx` |

### 2.2 Modèles et services d'IA

| N° | Flux | De → vers | Protocole | Par défaut | Ce qui l'ouvre | Ce qui part | Tenu par |
|---|---|---|---|---|---|---|---|
| F6 | Conversations des collègues IA | Serveur → `OPENAI_BASE_URL` (ou `ANTHROPIC_BASE_URL`) | HTTPS | **Fermé sans adresse** | `OPENAI_BASE_URL` et `OPENAI_API_KEY`, ou `ANTHROPIC_BASE_URL` et `ANTHROPIC_API_KEY`, ou une clé « Modèle » du coffre. Dans la composition, `OPENAI_CONTAINER_BASE_URL`, quand elle est écrite, remplace `OPENAI_BASE_URL` pour le serveur et les harnais (`docker-compose.yml:153`, `:553`, `:601`, `:638`). Une clé sans son adresse refuse le démarrage. Avec `MODELES_EN_UE=exige`, qui lit aussi `OPENAI_CONTAINER_BASE_URL` (`server/src/lieu-des-modeles.ts:341`), une adresse hors de l'Union européenne, de lieu inconnu, ou locale sans être déclarée dans `MODELES_HOTES_UE` refuse le démarrage. | Toute la conversation, les consignes, les outils et leurs résultats, la clé | [Le lieu de service des modèles](../guide/rssi.md#le-lieu-de-service-des-modèles) ; `server/tests/egress-copilotkit.integration.test.ts`, `server/tests/lieu-des-modeles.test.ts`, `server/tests/lieu-des-modeles.integration.test.ts` |
| F7 | Titres, choix du destinataire, relecture automatique, aides de l'administration | Serveur → même adresse que F6 | HTTPS | Ouvert avec F6 | F6. `ROUTER_MODEL` choisit le modèle du routage. | Le texte de la conversation ou de l'action jugée | `server/src/routing/model.ts:129`, `server/src/channels/titler.ts` |
| F8 | Liste des modèles, vérification du modèle | Serveur → même adresse, `/models` | HTTPS | Ouvert avec F6 : au démarrage, puis toutes les six heures | F6 | La clé | `server/src/model-catalogue.ts:832-846`, `server/src/model-availability-check.ts:255-259` |
| F9 | Rappel par sens des mémoires (vecteurs) | Serveur → `OPENAI_BASE_URL` + `/embeddings` | HTTPS | **Ouvert avec F6, sans autre interrupteur** | `OPENAI_BASE_URL` et `OPENAI_API_KEY`. `MEMOIRE_RAPPEL_PAR_SENS=coupe` le ferme. Modèle : `MEMOIRE_MODELE_EMBEDDINGS`. | Le texte de chaque mémoire allumée, rattrapage compris, et le texte d'une recherche | `server/src/memory/rappel-par-sens.ts:119` ; `server/tests/memoire-rappel-par-sens.test.ts` |
| F10 | Recherche dans les collections Albert | Serveur → même adresse et même clé que F6 | HTTPS | **Fermée** tant qu'un administrateur n'a pas ajouté l'application ; aucune recherche sans collection accordée | Administration → Applications, puis un accord par collègue IA | La question, le nombre de passages, l'identifiant de la collection | Ligne « Recherche dans les collections Albert » du guide |
| F11 | Apprentissage (compétences proposées) | Serveur → même adresse que F6 | HTTPS | **Fermé pour chaque personne** | La personne l'active pour elle-même. `APPRENTISSAGE=coupe` le ferme pour l'instance. | Le texte des conversations privées terminées, 24 000 caractères au plus | [L'apprentissage automatique](../guide/rssi.md#lapprentissage-automatique) ; `server/tests/egress-apprentissage.integration.test.ts` |
| F12 | Dictée par le serveur | Serveur → `TRANSCRIPTION_BASE_URL` | HTTPS | **Fermée** | Les quatre `TRANSCRIPTION_*` | L'enregistrement de la voix | Ligne « Dictée par le serveur » du guide |
| F13 | OCR des PDF scannés | Serveur → `OCR_BASE_URL` + `/ocr` | HTTPS | **Fermé** : un PDF scanné est refusé | Les quatre `OCR_*`, dont `OCR_BASE_URL` et `OCR_API_KEY` | Le PDF entier, s'il n'a aucun texte et 300 pages au plus | [Les PDF joints](../guide/rssi.md#les-pdf-joints) |
| F14 | Voix en direct | Serveur → `VOICE_BASE_URL` ou `api.x.ai` ; puis navigateur de la personne → le fournisseur | HTTPS, WSS, WebRTC | **Fermée, sans variable qui la rouvre seule** : sans la clé `voice`, le démarrage retire les `VOICE_*` | `OPENBOT_UPSTREAM_FEATURES=voice` (sans prise en charge), puis `VOICE_*` : `VOICE_PROVIDER`, `VOICE_BASE_URL`, `VOICE_API_KEY` | La voix de la personne, les consignes du collègue IA, et jusqu'à 12 000 caractères de la conversation précédente (`app/src/lib/voice/session.ts:168`) | Ligne « Voix en direct » du guide ; `server/src/voice/provider.ts` ; `server/src/fonctions-non-retenues.ts:59-105` |
| F15 | Passerelle OAuth vers Google et xAI | Serveur → `oauth2.googleapis.com`, `generativelanguage.googleapis.com`, `auth.x.ai`, `api.x.ai` | HTTPS | **Fermée pour de bon** : `OPENBOT_MODEL_OAUTH_FILE` est toujours retirée au démarrage, et aucune clé ne la rouvre (`VARIABLES_DU_BUREAU_ET_DU_MOBILE` de `server/src/fonctions-non-retenues.ts`, #206). Avec `MODELES_EN_UE=exige`, le démarrage ne refuse pas : la variable est retirée avant la vérification du lieu des modèles, l'instance démarre et l'ignore, avec l'avertissement `variables-bureau-mobile-ignorees` | Rien | Rien | La passerelle ne se monte pas, et ses routes `/api/model-provider/v1/*` répondent 404 (carte #777, vérifiée et fermée). Le code qui reste (`server/src/index.ts`, `server/src/provider-oauth.ts`) n'est plus atteint. **Absente du tableau du guide du RSSI**, qui la nomme à « Le lieu de service des modèles ». |
| F16 | Harnais livrés | `agent-bot`, `agent-langgraph` → `OPENAI_BASE_URL` (ou `OPENAI_CONTAINER_BASE_URL` dans la composition), `ANTHROPIC_BASE_URL` ou `GOOGLE_GENERATIVE_AI_BASE_URL`, selon `BOT_PROVIDER` | HTTPS | **Fermé** : sans l'adresse, ils refusent de démarrer ; `agent-langgraph` et le serveur refusent aussi une adresse d'Anthropic ou de Google sans hôte (#486) | L'adresse et sa clé (`GOOGLE_API_KEY` pour Google, qui refuse aussi le démarrage du serveur sans son adresse) | Toute la conversation du collègue IA | `tests/harnais-sans-adresse.test.ts`. Un harnais publié (`agent-harness`) n'est pas construit ici : sa règle est la sienne. |

### 2.3 Identité

| N° | Flux | De → vers | Protocole | Par défaut | Ce qui l'ouvre | Ce qui part | Tenu par |
|---|---|---|---|---|---|---|---|
| F17 | ProConnect | Navigateur et serveur → domaine de `PROCONNECT_DOMAIN` (découverte, jetons, profil, clés) | HTTPS | Fermé sans ses variables ; ouvert par le profil souverain | `PROCONNECT_*` | Code d'autorisation, secret client, jetons | `server/src/auth/proconnect.ts` ; `server/tests/auth-navigateur-seul.integration.test.ts` |
| F18 | Microsoft Entra | → `login.microsoftonline.com`, et `graph.microsoft.com` pour la photo de profil à chaque connexion | HTTPS | Fermé | `MICROSOFT_OAUTH_*`. Sans `MICROSOFT_OAUTH_TENANT_ID`, le locataire vaut `common` (`server/src/config.ts:1302`). | Code, secret client, jetons | [L'authentification](../guide/rssi.md#lauthentification) |
| F19 | Google | → points OAuth de Google | HTTPS | Fermé | `GOOGLE_OAUTH_*` | Code, secret client | Même section |
| F20 | Okta | → émetteur Okta | HTTPS | Fermé | `OKTA_OAUTH_*` | Code, secret client | Même section |
| F21 | Fournisseurs SAML ou OIDC enregistrés | Serveur → fournisseur enregistré | HTTPS | **Sur décision d'un administrateur** | Routes `/api/auth/sso/*`, réservées aux administrateurs | Code, secret client, chiffré au repos par `KEY_ENCRYPTION_KEY` | [Les valeurs chiffrées et leur place](../guide/rssi.md#les-valeurs-chiffrées-et-leur-place) ; `server/tests/sso-config-chiffree.integration.test.ts` |
| F22 | Autorité de l'organisation (mode organisation) | Serveur → `OPENBOT_ORGANIZATION_AUTH_URL`, `/api/me` et `/api/auth/sign-out` | HTTP(S) | Fermé | `OPENBOT_ORGANIZATION_AUTH_URL` | Le cookie de session de la personne | `server/src/config.ts:1879-1885`, `server/src/auth/organization.ts:167`. **Absente du tableau du guide du RSSI.** |
| F23 | Liaison d'un compte GitHub | Serveur → `github.com`, `api.github.com` | HTTPS | Fermé | `GITHUB_APP_*` | Code, secret client, jeton | `server/src/identity/github-oauth.ts:18-20` |

### 2.4 Connecteurs, recherche et outils

| N° | Flux | De → vers | Protocole | Par défaut | Ce qui l'ouvre | Ce qui part | Tenu par |
|---|---|---|---|---|---|---|---|
| F24 | Serveurs MCP internes | Serveur → hôtes de `MCP_ALLOWED_HOSTS` | HTTP(S) | **Fermés** | `MCP_ALLOWED_HOSTS`, puis un administrateur ajoute le serveur. L'adresse des identifiants du cloud reste refusée. | Arguments des outils | Ligne « Serveurs MCP internes » du guide |
| F25 | Serveurs MCP publics ajoutés par adresse | Serveur → serveur public | HTTPS | **Sur décision d'un administrateur** | Administration → Applications. Adresse saisie jugée à l'ajout : adresse IP et nom interne refusés, sauf un hôte nommé dans `MCP_ALLOWED_HOSTS` ; identifiants du cloud toujours refusés, même nommés. Redirection vers une autre origine non suivie (#1929). **Limite** : l'adresse à laquelle un nom public se résout n'est pas vérifiée. | Arguments des outils, jeton posé par l'administrateur | Ligne « Serveurs MCP publics » du guide |
| F26 | Judilibre (serveur MCP facultatif, `docker/judilibre`) | Ce serveur → PISTE (`sandbox-oauth.piste.gouv.fr`, `sandbox-api.piste.gouv.fr`, ou en production `oauth.piste.gouv.fr`, `api.piste.gouv.fr`) | HTTPS | Fermé tant qu'il n'est ni déployé ni ajouté | `JUDILIBRE_ENVIRONNEMENT`, puis l'ajout par un administrateur (F25 ou F24) | Les recherches de décisions | `docker/judilibre/src/config.ts:25-34` |
| F27 | Recherche web par SearXNG | Serveur → `SEARXNG_URL` + `/search` ; puis SearXNG → ses moteurs | HTTP(S) interne | **Fermée** | `SEARXNG_URL`, puis un administrateur ajoute l'application. Les moteurs sont ceux du `settings.yml` de l'exploitant. | La requête, une langue, une période | Ligne « Recherche web par SearXNG » du guide ; [Recherche sur le web public](../web-research.md) |
| F28 | Recherche web par Parallel, Exa, Firecrawl | Serveur → `search.parallel.ai`, `mcp.exa.ai`, `mcp.firecrawl.dev` | HTTPS | **Fermée** | `OPENBOT_WEB_RESEARCH_VENDORS` nomme le fournisseur, puis un administrateur l'ajoute. `MODELES_EN_UE` ne la ferme pas. | Requêtes, adresses lues | `server/src/plugins/catalogue.ts:676-746` |
| F58 | Données ouvertes de l'État par le serveur MCP de data.gouv.fr (#873) : **retiré** (#879) | Aucun : `mcp.data.gouv.fr` n'est plus appelé | — | **Retiré** | Rien : l'entrée `datagouv-mcp` n'est plus au catalogue, et `OPENBOT_PUBLIC_SOURCES` ne l'ouvre plus. Une ligne restée dans la base d'une instance qui l'avait ajoutée est refusée avant tout envoi. Les mêmes données : F59 | Rien | `server/src/plugins/catalogue.ts` (`PUBLIC_SOURCES`) ; `server/src/plugins/plugin-store/context.ts` (`requireServer`) ; `server/tests/donnees-ouvertes-serveur-mcp.test.ts`, `server/tests/donnees-ouvertes-serveur-mcp.integration.test.ts` |
| F59 | Données ouvertes de l'État, par l'application « Données ouvertes » (#874, #877) | Serveur → `www.data.gouv.fr`, `tabular-api.data.gouv.fr`, `static.data.gouv.fr` ; avec `DONNEES_OUVERTES_ENVIRONNEMENT=demo`, → `demo.data.gouv.fr`, `tabular-api.preprod.data.gouv.fr`, `demo-static.data.gouv.fr`. Aucun autre hôte : adresses composées dans le code ; celle d'un fichier hébergé, lue dans sa fiche, n'est prise que sur l'hôte des fichiers, en https, sous `/resources/`, sans requête ; redirection non suivie | HTTPS | **Fermée** | `OPENBOT_PUBLIC_SOURCES` nomme `donnees-ouvertes`, puis un administrateur ajoute l'application. Ouverte dans le profil souverain. | Des GET sans corps, sans cookie ni clé : mots de recherche, filtres, identifiants de jeux, de fichiers et d'organisations, dans l'adresse ; rien qui identifie la personne qui demande, mais les mots, écrits par le collègue IA, peuvent reprendre un nom de la conversation. 15 s et 2 Mo par requête (un fichier de plus de 2 Mo n'est pas lu), 10 requêtes par seconde par processus | `server/src/plugins/donnees-ouvertes-acces.ts`, `server/src/plugins/donnees-ouvertes.ts`, `server/src/plugins/catalogue.ts` (entrée `donnees-ouvertes`, `PUBLIC_SOURCES`) ; `server/tests/donnees-ouvertes.test.ts` |
| F60 | API ouvertes de l'État, par l'application « Données ouvertes » (#876) | Serveur → l'hôte d'une API du catalogue des API de data.gouv.fr (celui du producteur ou de son hébergeur), lu dans sa fiche à chaque appel (`base_api_url`, `machine_documentation_url`) : seulement une API ouverte sans clé d'un producteur badgé « service public » ou « collectivité territoriale » (les API à clé gratuite : F61). Https, un nom sans port ni identifiants ; nom résolu à l'appel, toute adresse hors de l'internet public refusée, connexion à l'adresse vérifiée ; chemin borné sous celui de l'API ; redirection non suivie | HTTPS | **Fermée** | Comme F59 : `OPENBOT_PUBLIC_SOURCES` nomme `donnees-ouvertes`, puis un administrateur accorde `call_open_api` ou `get_api_doc`. Ouverte dans le profil souverain. | Des GET sans corps, sans cookie ni clé : le chemin et les paramètres de requête que le collègue IA écrit (un numéro SIREN, une commune, une adresse), vers l'hôte de l'API ; rien qui identifie la personne. 15 s et 2 Mo par réponse, la limite publiée de l'API et 10 appels par seconde au plus vers un même hôte, par processus ; le registre garde l'API, jamais le chemin ni les paramètres | `server/src/plugins/donnees-ouvertes-api.ts`, `server/src/plugins/donnees-ouvertes.ts` ; `server/tests/donnees-ouvertes-api.test.ts` |
| F61 | API de l'État à clé gratuite, par l'application « Données ouvertes » (#878) | Serveur → `https://api.insee.fr` sous `/api-sirene/` (Sirene de l'INSEE) et `https://public-api.meteofrance.fr` sous `/public/` (Météo-France), écrits dans le code ; `https://portail-api.meteofrance.fr` pour la description OpenAPI d'une API de Météo-France, à une adresse de forme fixe, sans la clé. Les gardes de F60 en plus | HTTPS | **Fermée** | Comme F60, et la variable de la clé : `DONNEES_OUVERTES_CLE_SIRENE`, `DONNEES_OUVERTES_CLE_METEO_FRANCE`, dans le coffre de l'instance. Absente ou vide : fermée. | Ce que dit F60, et la clé de l'exploitant dans l'en-tête de l'API (`X-INSEE-Api-Key-Integration`, `apikey`), vers l'origine et sous le chemin écrits pour elle seulement ; elle ne revient ni dans la réponse, ni dans le registre, ni dans le journal | `server/src/plugins/donnees-ouvertes-cles.ts`, `server/src/plugins/donnees-ouvertes.ts` ; `server/tests/donnees-ouvertes-cles.test.ts` |
| F63 | Légifrance (DILA), par PISTE (#1785) | Serveur → `https://oauth.piste.gouv.fr/api/oauth/token` (jeton) et `https://api.piste.gouv.fr/dila/legifrance/lf-engine-app` (API) ; avec `PISTE_ENVIRONMENT=sandbox`, → `https://sandbox-oauth.piste.gouv.fr/api/oauth/token` et `https://sandbox-api.piste.gouv.fr/dila/legifrance/lf-engine-app`. Adresses écrites dans le code ; redirection non suivie. PISTE est gérée par l'AIFE, l'API par la DILA | HTTPS | **Fermée** | `PISTE_CLIENT_ID`, `PISTE_CLIENT_SECRET` et `legifrance` dans `OPENBOT_PUBLIC_SOURCES`, puis un administrateur ajoute l'application | Des POST. Jeton : l'identifiant et le secret de l'application PISTE de l'exploitant. Lecture et vérification : identifiants, numéros, natures, titre d'un code, dates, chacun dans sa forme. Recherche : 200 caractères de mots, écrits par le collègue IA, qui peuvent reprendre un nom de la conversation ; fermée pendant une consultation. Rien qui identifie la personne qui demande. 12 s et 8 Mo par requête, 60 requêtes par minute par processus. Reste à vérifier au bac d'essai | `server/src/plugins/legifrance-config.ts`, `server/src/plugins/legifrance-acces.ts`, `server/src/plugins/legifrance-demande.ts` ; `server/tests/legifrance.test.ts` |
| F29 | Notion, Google Drive | Serveur → `mcp.notion.com`, `www.googleapis.com`, `oauth2.googleapis.com` | HTTPS | **Fermés par défaut** (#205) : ni proposés, ni ajoutés ; une ligne déjà en base refuse ses appels, la relecture de ses outils et la connexion d'un compte avant tout envoi ; une ligne ajoutée par adresse sur leur hôte avant que l'ajout ne le refuse aussi, à l'appel et à la relecture (#996). Seule la révocation du jeton d'une personne part encore (déconnexion, révocation, retrait de la personne ou du connecteur). | `OPENBOT_CATALOGUE_APPS` nomme `notion` ou `google-drive`, puis un administrateur ajoute l'application (Administration → Applications), puis chaque personne donne son consentement | Fermés : le jeton à révoquer. Ouverts : jetons de la personne, arguments, contenu lu ou écrit | `server/src/plugins/catalogue.ts:804`, `:887`, `:1415-1439` ; `server/tests/paquet-par-defaut-sans-google-ni-notion.test.ts`, `server/tests/plugin-connect-route.test.ts`, `server/scripts/mutants-applications-exploitant.ts` |
| F30 | Microsoft 365 (courriels, agenda, fichiers) | Serveur → `login.microsoftonline.com`, `graph.microsoft.com`, hôte SharePoint de l'annuaire | HTTPS | **Fermé** | `MICROSOFT_365_TENANT_ID` (à défaut `MICROSOFT_OAUTH_TENANT_ID`, `common` refusé), puis l'inscription Entra posée par un administrateur | Jetons de la personne, courriels, événements, fichiers ; jamais d'envoi (`Mail.Send`) | Ligne « Microsoft 365 » du guide |
| F31 | Docs (La Suite numérique) | Serveur → `LASUITE_DOCS_URL`, point de jetons et de révocation du fournisseur d'identité | HTTPS | **Fermé** | `LASUITE_DOCS_URL`, `LASUITE_OIDC_AUTHORIZATION_URL`, `LASUITE_OIDC_TOKEN_URL` (et `LASUITE_OIDC_REVOCATION_URL`), soit les `LASUITE_OIDC_*`, puis le client OIDC posé par un administrateur | Jetons de la personne, documents | Ligne « Docs » du guide |
| F32 | Fichiers (La Suite numérique) | Serveur → `LASUITE_DRIVE_URL`, stockage objet de `LASUITE_DRIVE_STORAGE_URL` | HTTPS | **Fermé** ; dépôt fermé sans `LASUITE_DRIVE_STORAGE_URL` | `LASUITE_DRIVE_URL` et les `LASUITE_OIDC_*`, puis un administrateur | Jetons (API seulement), contenu des fichiers | Ligne « Fichiers » du guide |
| F33 | Grist, appelé par Escouade | Serveur → `LASUITE_GRIST_URL` + `/api` | HTTPS | **Fermé** | `LASUITE_GRIST_URL` avec `LASUITE_GRIST_ORG` et `LASUITE_GRIST_API_KEY`, ou `LASUITE_GRIST_SERVICES` sur une instance à services | Identifiants de documents, de tables et de colonnes, filtres, valeurs écrites, clé de l'organisation | [Grist](../guide/rssi.md#grist) |
| F34 | Serveur Grist et ses sauvegardes | Grist → `GRIST_OIDC_IDP_ISSUER` ; conteneur `sauvegarde` → S3 de `SAUVEGARDE_S3_BUCKET` | HTTPS | Grist : son fournisseur d'identité seulement. Sauvegardes : locales sans `SAUVEGARDE_S3_BUCKET`. | `GRIST_OIDC_IDP_ISSUER` ; `SAUVEGARDE_S3_BUCKET`, chiffrées par age si `SAUVEGARDE_AGE_DESTINATAIRES` est écrite, **en clair sinon** | Profil de la personne ; archives des documents | [Sauvegardes](../guide/rssi.md#sauvegardes) ; `tests/grist-compose.test.ts`. Le bouton « Vérifier maintenant » de son panneau envoie l'identifiant et la version de l'installation à Grist Labs. |
| F35 | Messagerie de l'organisation | Serveur → `MESSAGERIE_IMAP_URL`, `MESSAGERIE_SMTP_URL` | IMAP et SMTP sur TLS, ou STARTTLS exigé | **Fermée** | `MESSAGERIE_IMAP_URL`, `MESSAGERIE_SMTP_URL` et `MESSAGERIE_DOMAINES`, puis l'accès de chaque agent, chiffré par `KEY_ENCRYPTION_KEY` ; `MESSAGERIE_COPIE_ENVOYES=non` coupe la copie des envois dans les envoyés (#1402) | Identifiant et mot de passe de l'agent, courriels lus, envois validés vers `MESSAGERIE_DOMAINES` seulement, et leur copie déposée dans le dossier des messages envoyés de l'agent, sur le même serveur IMAP | `server/tests/messagerie.integration.test.ts` |
| F36 | Courtiers d'applications Composio, Arcade | Serveur → service de l'éditeur (`backend.composio.dev`, `api.arcade.dev`, adresses par défaut des bibliothèques) | HTTPS | **Fermés, sans variable qui les rouvre seule** : sans la clé, le démarrage retire `COMPOSIO_*`, `ARCADE_*` et `OPENBOT_BROKER_PROVIDER` qui nomme l'un d'eux | `OPENBOT_UPSTREAM_FEATURES=composio` ou `arcade` (sans prise en charge), puis `COMPOSIO_API_KEY` ou `ARCADE_API_KEY` | Clé, appels d'outils, comptes des personnes | Ligne « Connecteurs d'applications par courtier » du guide ; `server/src/fonctions-non-retenues.ts:59-105` ; `server/tests/egress-non-retenu.integration.test.ts` |
| F37 | Images rendues par un outil | Serveur → `storage.composio.dev` et un hôte Cloudflare R2 de Composio | HTTPS | **Fermé** avec F36 : aucun téléchargement sans courtier Composio construit (#983) | `OPENBOT_UPSTREAM_FEATURES=composio` (sans prise en charge), `COMPOSIO_API_KEY` posée et Composio comme courtier actif ; puis un résultat d'outil qui porte `{ "s3url": …, "mimetype": "image/…" }`, d'où qu'il vienne | Une requête vers l'adresse trouvée, chemin compris, avec l'adresse IP du serveur | `server/src/tool-images.ts` (`reglerLesImagesDOutils`, appelé par `server/src/index.ts` après les courtiers) ; ligne « Connecteurs d'applications par courtier » du guide ; `server/tests/images-d-outils-courtier.test.ts`, `server/tests/egress-non-retenu.integration.test.ts` |
| F38 | Collègues IA à une adresse externe | Serveur → adresse de l'agent | HTTP(S) | **Sur décision d'un administrateur** | Un administrateur le crée ; un hôte privé doit être nommé dans `AGENT_ENDPOINT_ALLOWED_HOSTS`. En mode `OPENBOT_SINGLE_USER`, la seule personne est administrateur. | Toute l'exécution : messages, outils, consignes | `server/src/agents/external-endpoint.ts` ; `server/tests/external-bots.integration.test.ts` |
| F56 | Fichiers désignés par une adresse dans le message d'une personne | Serveur → l'adresse ; ou fournisseur du modèle (F6) → l'adresse | HTTP(S), DNS | **Fermé** (#1008) : la partie est remplacée par une note avant le modèle, et le téléchargeur des collègues IA intégrés refuse toute adresse | Rien | Rien. Avant #1008, sans variable : une requête du serveur vers une adresse publique écrite par le client (DNS compris), ou l'adresse d'une image confiée au fournisseur, adresse interne comprise | `server/src/channels/attachment-parts.ts:136`, `:182` ; `server/src/copilot.ts:1066` ; `server/tests/egress-fichiers-par-adresse.integration.test.ts`, `server/tests/fichiers-par-adresse.test.ts`, `server/scripts/mutants-fichiers-par-adresse.ts`. Ligne « Fichiers désignés par une adresse dans un message » du guide. |
| F57 | Agenda de l'organisation (CalDAV) | Serveur → origine de `AGENDA_CALDAV_URL` | HTTPS (HTTP pour un hôte de `MCP_ALLOWED_HOSTS`), WebDAV et CalDAV | **Fermé** | `AGENDA_CALDAV_URL`, puis l'accès de chaque agent, chiffré par `KEY_ENCRYPTION_KEY` | Identifiant et secret de l'agent (en Basic), demandes de lecture d'une période, entrées validées (rappels, invitations) | `server/src/plugins/caldav-client.ts`, `server/tests/caldav.test.ts`, `server/tests/agenda-caldav.integration.test.ts` |

### 2.5 Livraison et exploitation

| N° | Flux | De → vers | Protocole | Par défaut | Ce qui l'ouvre | Ce qui part | Tenu par |
|---|---|---|---|---|---|---|---|
| F39 | Notifications mobiles | Serveur → `exp.host` (Expo) | HTTPS | **Fermées pour de bon** : `EXPO_PROJECT_ID`, `EXPO_ACCESS_TOKEN` et `OPENBOT_EXPO_PUSH` sont toujours retirées au démarrage, même à `true`, et aucune clé ne les rouvre (#206) | Rien | Rien | `server/src/fonctions-non-retenues.ts:112-120` ; code d'envoi : `server/src/delivery/routes.ts:463-464` |
| F40 | Messages vers Slack et Teams | Serveur → `OPENTAG_URL` (OpenTag), puis Slack ou Teams | HTTP(S) | **Fermés, sans variable qui les rouvre seule** : sans la clé, le démarrage retire les `OPENTAG_*` et les anciennes variables de Slack | `OPENBOT_UPSTREAM_FEATURES=opentag` (sans prise en charge), puis `OPENTAG_SHARED_SECRET` et `OPENTAG_URL` | Texte des messages, nom de l'expéditeur | `server/src/delivery/routes.ts:427-446` ; `server/src/fonctions-non-retenues.ts:59-105` |
| F41 | SMS | Serveur → Twilio (`api.twilio.com`, `verify.twilio.com`) | HTTPS | **Fermés, sans variable qui les rouvre seule** : sans la clé, le démarrage retire les `TWILIO_*` et `DELIVERY_PUBLIC_URL` | `OPENBOT_UPSTREAM_FEATURES=twilio` (sans prise en charge), puis les quatre `TWILIO_*` ; `DELIVERY_PUBLIC_URL`, l'adresse que Twilio rappelle | Numéros, codes, texte | `server/src/delivery/routes.ts:447-452` ; `server/src/fonctions-non-retenues.ts:59-105` |
| F42 | Réception de mails par Amazon SES | Serveur → `sns.<région>.amazonaws.com` (certificat, confirmation d'abonnement) | HTTPS | **Fermée, sans variable qui la rouvre seule** : sans la clé, le démarrage retire les `OPENBOT_INBOUND_EMAIL_*` | `OPENBOT_UPSTREAM_FEATURES=inbound-email` (sans prise en charge), puis `OPENBOT_INBOUND_EMAIL_DOMAIN` et `OPENBOT_INBOUND_EMAIL_SNS_TOPIC_ARNS` | Une requête sans donnée | `server/src/responsibilities/email.ts:29-38`, `:58-71` ; `server/src/fonctions-non-retenues.ts:59-105` |
| F43 | Export du registre vers un SIEM | Serveur → collecteur OTLP | HTTP(S) | **Fermé** | `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` ou `OTEL_EXPORTER_OTLP_ENDPOINT` ; `OPENBOT_OTEL_EXPORT=off` le coupe | Chaque ligne du registre, déjà expurgée | `server/src/telemetry/otel.ts:131-138` ; [Export du registre vers un SIEM](../configuration.md#export-du-registre-vers-un-siem) |
| F55 | Rapports de plantage de Bun | Processus Bun qui plante → `bun.report`, par un `curl` que Bun lance | HTTPS | **Coupés** au lancement de chaque processus Bun d'Escouade. Bun lit `DO_NOT_TRACK` par `getenv(3)`, dans l'environnement que le processus a reçu à son lancement ; le `DO_NOT_TRACK=1` que `server/src/sovereign-defaults.ts` écrit dans `process.env` (F1) ne lui arrive pas (code de Bun 1.4.3 et essai : #994). `DO_NOT_TRACK=1` est donc posé : par `ENV` dans chaque image qui lance Bun (`server/Dockerfile:57` pour le serveur, `migrate` et le worker ; `agent-computer/Dockerfile:40` pour l'ordinateur, `sortie` et les ordinateurs du superviseur ; `supervisor/Dockerfile:14` ; `agent-bot/Dockerfile:7` ; `agent-langgraph/Dockerfile:9` ; `docker/judilibre/Dockerfile:23` ; `Dockerfile:120` pour l'image tout-en-un) ; écrit en dur, à `"1"`, dans chaque service Bun de `docker-compose.yml` et dans celui de `docker/judilibre/compose.yaml:30`, où il l'emporte sur `.env` ; reposé dans l'image tout-en-un avant le serveur, `migrate` et l'ordinateur (`docker/s6/s6-rc.d/api/run:8`, `docker/s6/scripts/migrate.sh:15`, `docker/s6/s6-rc.d/computer/run:79`) ; exporté par `scripts/start.sh:19` sur la machine ; seule variable des lecteurs de PDF et de documents (`server/src/documents/pdf-text.ts:527`, `server/src/documents/office-text.ts:296`). Sans lui, Bun envoie de lui-même sous macOS et Windows, et sous Linux seulement dans une version canary. | Un plantage, et seulement si l'exploitant écrit `BUN_ENABLE_CRASH_REPORTING` (valeur vraie) ou `BUN_CRASH_REPORT_URL`, que Bun lit avant `DO_NOT_TRACK` | La version de Bun, le système, les fonctions de Bun utilisées et les adresses de la pile native ; d'après Bun, ni code ni donnée de l'application | `tests/do-not-track.test.ts` ; mutants de `server/scripts/mutants-rapports-plantage.ts` ; guide, [Ce qui sort du déploiement](../guide/rssi.md#ce-qui-sort-du-déploiement) |

### 2.6 Ordinateurs des collègues IA et navigateur d'une personne

| N° | Flux | De → vers | Protocole | Par défaut | Ce qui l'ouvre | Ce qui part | Tenu par |
|---|---|---|---|---|---|---|---|
| F44 | Navigation et commandes d'un collègue IA, par le filtre du poste | Ordinateur → sites | HTTP(S), port demandé | **Fermé** : liste d'autorisation vide sans politique en base ; le poste refuse tout avant d'avoir reçu sa politique | Un administrateur, dans Administration → Ordinateurs → Réseau. Capacité « Cloud network access » coupée : `deny_all`. `AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS` (développement local, refusée en production) rouvre les adresses privées. | Ce que la page ou la commande envoie ; la recherche de la barre d'adresse d'un collègue IA, toujours chez Qwant (refusée tant que `qwant.com` n'est pas admis) | `server/src/computer/policy-network.ts:53-56`, `:72-74` ; `server/tests/enterprise-controls.test.ts`, `server/tests/enterprise-controls.integration.test.ts` |
| F45 | Plafond du déploiement, mandataire `sortie` (composition) | `sortie` → hôtes de `SORTIE_HOTES` ; DNS de l'hôte | HTTP et CONNECT, port de l'entrée ; DNS 53 | **Fermé** : `SORTIE_HOTES` vide, rien | `SORTIE_HOTES` ; `*` ouvre l'internet public, jamais une adresse privée | Le trafic admis par F44 ou F50, et par `SORTIE_HOTES`. `SORTIE_HOTES=*` ouvre donc tout l'internet public au navigateur de chaque personne (F50), quelle que soit la politique de l'écran. `sortie` juge un nom avant de le résoudre, sur chacune de ses voies (`CONNECT`, HTTP en adresse absolue, derrière le proxy de l'administration compris) : un nom qu'aucune entrée ne nomme est refusé sans requête DNS (#982). Aucune requête ne le fait tomber : une requête qu'il ne lit pas reçoit un 400, et un nom qui ne s'écrit pas comme un nom d'hôte (octet nul, caractère de contrôle, espace, étiquette vide ou de plus de 63 octets, nom de plus de 253 octets) n'est ni résolu ni joint, sur aucune voie, `/resoudre` compris (#1000, `isHostName` dans `agent-computer/src/egress.ts`). **Limites** : sur un port qu'une adresse ou une plage écrite dans `SORTIE_HOTES` ouvre (tous, pour une entrée sans port), un nom absent de la liste est encore résolu pour être jugé, comme tout nom sous `*` : la fuite d'une donnée par le DNS reste ouverte sur ces ports-là (#999). Les réglages par défaut (`SORTIE_HOTES` vide) ne l'atteignent pas. | `docker-compose.yml:385`, `agent-computer/src/sortie.ts:351`, `agent-computer/src/egress.ts:797-814`, `:969-981` ; `agent-computer/tests/sortie.test.ts`, `tests/sortie-reseau.docker.test.ts`, `server/scripts/mutants-sortie-dns.ts` |
| F46 | Proxy de l'administration | Filtre du poste, ou `sortie` → `EGRESS_PROXY_DEFAULT`, `EGRESS_PROXY_<ID_DU_COLLÈGUE_IA>` | HTTP CONNECT | Fermé | `EGRESS_PROXY_*`, dans `egress.env`. Derrière `sortie`, seul `EGRESS_PROXY_DEFAULT` sert. | Le trafic admis. Ce proxy résout les noms : sa configuration doit refuser les adresses privées et celle de SearXNG. | [Flux sortants des postes](../configuration.md#flux-sortants-des-postes) |
| F47 | Connexion directe du terminal (hors du filtre) | Ordinateur → toute adresse | Toute connexion directe (socket brute, DNS compris) | **Composition : fermée par le réseau. Image tout-en-un et installation d'essai : ouverte.** | Rien à ouvrir : la fermer ailleurs que dans la composition demande une règle de sortie de l'hôte ou de la plateforme, ou le retrait du terminal (`deny: intent == "run_command"`) | Tout ce qu'une commande envoie | Ligne « Navigation et terminal des collègues IA » du guide ; `tests/sortie-reseau.docker.test.ts` |
| F48 | Paquets du terminal (`sudo apt-restreint`) | Ordinateur de l'image tout-en-un → miroir Ubuntu : sur amd64, `UBUNTU_MIRROR` à la construction, `http://azure.archive.ubuntu.com/ubuntu` par défaut ; sur arm64, `ports.ubuntu.com`, que la substitution laisse (`Dockerfile:32-37`) | HTTP 80 | Ouvert dans l'image tout-en-un tant que le terminal l'est, **sans passer par le filtre** : l'environnement est vidé, donc sans proxy | Rien : il suit F47 | Les noms des paquets demandés | `Dockerfile:36-37`, `docker/apt-restreint:48-50` ; `tests/apt-restreint.test.ts` |
| F49 | Signature Web Bot Auth | Navigateur des collègues IA → chaque site visité | En-têtes HTTP | **Coupée, sans variable qui la rouvre seule** : sans la clé, le démarrage retire `WEB_BOT_AUTH` et les `WEB_BOT_AUTH_*` | `OPENBOT_UPSTREAM_FEATURES=web-bot-auth` (sans prise en charge), puis `WEB_BOT_AUTH=on` | L'adresse publique du déploiement, dans chaque requête signée | `server/src/web-bot-auth.ts:129-131` ; `server/src/fonctions-non-retenues.ts:59-105` |
| F50 | Navigateur d'une personne sur un ordinateur (écran Navigateur) | Ordinateur → internet public, adresses d'Escouade (Recorder), SearXNG du déploiement | HTTP(S), port demandé | **Ouvert sur tout l'internet public**, sans décision d'un administrateur : ce n'est pas la politique de l'écran (F44), mais celle que le serveur pousse à tout navigateur de personne (`server/src/computer/bot-navigation.ts:41-45`, construite à `server/src/index.ts:706-712`). Les adresses privées et réservées restent refusées. Selon la forme : dans la composition avec superviseur, ouvert sous le plafond `SORTIE_HOTES` (F45) ; sur un ordinateur partagé (image tout-en-un, composition sans superviseur), refusé en édition `team` (défaut), ouvert en édition `personal` (`server/src/browser/host.ts:44-51`), que `OPENBOT_EDITION=personal` n'ouvre plus seule : sans `OPENBOT_UPSTREAM_FEATURES=personal-edition`, le démarrage retire la variable et le serveur part en édition `team` (#206) ; dans l'installation d'essai en édition `personal`, c'est le Chrome ou l'Edge de la personne, sur son poste (`scripts/start.sh:360-388`). Hors de la composition, rien d'autre que cette politique ne le plafonne. | `allow_all` (tout, adresses privées comprises) quand `OPENBOT_BROWSER_URL` nomme un ordinateur des navigateurs sur le poste de la personne, ou sous `AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS` (`server/src/browser/egress.ts:44-45`). `SEARXNG_URL` ajoute SearXNG, sur son port seul. | Ce que la personne envoie en naviguant, avec ses sessions des sites | `server/src/browser/egress.ts:35-59` ; `server/tests/browser-egress.test.ts`, `server/tests/egress-adresses-privees.test.ts`, `server/tests/browser-routes.integration.test.ts` |
| F51 | Recherche de la barre d'adresse de l'écran Navigateur | Navigateur de la personne (F50) → SearXNG du déploiement, sinon Qwant (`app/src/lib/browser/address.ts:10`) | HTTPS | Qwant, sans `SEARXNG_URL` : admis par F50, donc ouvert hors de la composition ; dans la composition, seulement si `SORTIE_HOTES` admet `qwant.com` | `SEARXNG_URL` pour SearXNG, qui n'est servi qu'à la personne | Les mots tapés, dans l'adresse de la page de résultats | Ligne « Barre d'adresse de l'écran Navigateur » du guide ; `server/tests/searxng.test.ts` |

### 2.7 Navigateur de la personne sur son poste

| N° | Flux | De → vers | Protocole | Par défaut | Ce qui l'ouvre | Ce qui part | Tenu par |
|---|---|---|---|---|---|---|---|
| F52 | Images et médias dans ce qu'affiche l'interface | Navigateur de la personne → hôtes d'images | HTTPS | **Aucune requête** pour une image du Markdown ou un média d'une interface générée. Politique de sécurité du contenu en rapport seul, sans adresse de rapport, servie avec l'application (`APP_DIST_DIR`). | — | Rien | `app/tests/images-exterieures-navigateur.test.tsx`, `server/tests/csp-rapport-seul.test.ts` |
| F53 | Logo d'une application de courtier, photo de profil dans l'appel vocal | Navigateur de la personne → hôte du logo, ou du fournisseur d'identité | HTTPS | Fermés avec F36, F14 et F18 à F20 | Leurs variables | L'adresse IP de la personne ; le logo part sans `Referer` | Ligne « Images dans le texte qu'affiche l'interface » du guide |
| F54 | Polices et icônes | Servies par le déploiement | — | Aucun CDN | — | Rien | `app/tests/font-cdn.test.ts` |

### 2.8 Flux internes

Ils ne sortent pas du déploiement, mais une règle de sortie de l'hôte ou un pare-feu entre
conteneurs doit les laisser passer.

| N° | Flux | De → vers | Protocole | Par défaut | Tenu par |
|---|---|---|---|---|---|
| I1 | Base de données | `server`, `worker`, `migrate` → `DATABASE_URL` | PostgreSQL 5432 | Obligatoire | `server/src/config.ts:1953` ; image : `Dockerfile:330` |
| I2 | Ordinateur des collègues IA | `server` → `AGENT_COMPUTER_URL` | HTTP et WebSocket 4100, jeton du poste | Image : `http://127.0.0.1:4100` (`Dockerfile:296`) ; composition : par nom | [Postes et superviseur](../configuration.md#postes-et-superviseur) |
| I3 | Superviseur | `server` → `COMPUTER_SUPERVISOR_URL` ; superviseur → socket Docker de l'hôte | HTTP 4300 ; socket Unix | Composition | `docker-compose.yml:537` |
| I4 | Ordinateurs vers `sortie` | Ordinateurs → `sortie:3128` (`SORTIE_URL`) | HTTP 3128 | Composition (`--profile openbot`) | `docker-compose.yml:341`, `:487` |
| I5 | Routines | `worker` → `server` `/internal/routines/run` | HTTP 3001, secret partagé | Composition | `worker/src/index.ts:67-80` |
| I6 | Harnais | `server` → `MANAGED_AGENT_AG_UI_URL` ; `agent-langgraph` → `OPENBOT_TOOL_URL` | HTTP AG-UI | Fermé : `MANAGED_AGENT_AG_UI_URL` exige `MANAGED_AGENT_TOKEN` | `server/src/config.ts:916-924`, `docker-compose.yml:681` |
| I7 | SPIRE | `spire-agent` → `spire-server:8081` ; superviseur → socket de `spire-server` | gRPC ; socket Unix | Composition | `docker-compose.yml:418-464` |
| I8 | Relais de boucle locale du poste | Ordinateur → hôte | TCP | Vide : rien n'est relayé | `docker-compose.yml:337` |
| I9 | Lecture des PDF et des documents | Processus enfant du serveur, qui reçoit le fichier sur son entrée et rend une ligne JSON. **Sous Linux, isolé par le noyau** (#609) avant de lire : Landlock puis seccomp (`server/src/documents/kernel-sandbox.ts`, appelé par `server/src/documents/pdf-child-sandbox.ts:34-43`). Ni socket (ni `Bun.fetch`, ni `node:net`), ni programme lancé, ni lecture hors du code et des bibliothèques, ni `/proc` d'un autre processus, ni écriture ni troncature, ni signal vers le serveur (seccomp ferme lui-même ce que Landlock ne couvre qu'à partir de ses versions 3 et 6), ni capacité (retirées avant la relance), sur chacun de ses fils. Sans Landlock, l'enfant s'arrête sans lire et le dit (`unconfined`, `:49-52`) : la personne est envoyée vers un administrateur, le serveur l'écrit à son journal (`document-reader-unconfined`). Hors de Linux, seules les voies réseau de pdf.js sont fermées (`:68-88`). L'enfant garde l'utilisateur et le conteneur du serveur. | Entrée et sortie standard | Toujours | [Les PDF joints](../guide/rssi.md#les-pdf-joints) (« Isolé par le noyau »). `server/tests/lecture-isolee.test.ts` ; dans les deux images, `server/scripts/verifier-lecture-isolee.ts` (CI, jobs `image` et `image du serveur`). |

### 2.9 Flux retirés du code

| N° | Flux | État | Tenu par |
|---|---|---|---|
| R1 | CopilotKit Intelligence (conversations hébergées) | Retiré. `THREAD_STORE=intelligence` refuse le démarrage ; aucune adresse CopilotKit n'est lue. | `server/tests/egress-copilotkit.integration.test.ts` |
| R2 | Learning de CopilotKit, bannière de l'éditeur | Retirés. `OPENBOT_SELF_HOST_BANNER` ne rouvre rien. | `server/tests/health.test.ts` |
| R3 | Abonnements ChatGPT et Claude du bureau | Retirés : `CLAUDE_CODE_OAUTH_TOKEN` et `CHATGPT_AUTH_FILE` sont toujours retirées au démarrage (`server/src/fonctions-non-retenues.ts:112-120`, #206) | `tests/compose.test.ts`, `server/tests/egress-non-retenu.integration.test.ts` |
| R4 | Courtier `host-access` de l'application de bureau | Retiré du circuit (#181) | `server/tests/non-retenu.integration.test.ts` |
| R5 | Connexion du bureau et du mobile | Retirée (#183) | `server/tests/auth-navigateur-seul.integration.test.ts` |
| R6 | Étape « Réserver une démonstration » de l'accueil (calendrier Calendly de l'éditeur d'origine) | Retirée (#25, PR 55) | `app/tests/onboarding-route.test.tsx` |

### 2.10 Règles de sortie de l'hôte

Une ligne par flux retenu dans la fiche de l'instance. Pour l'image tout-en-un, cette règle est
aussi ce qui ferme le terminal (F47, F48) : sans elle, il sort comme le serveur.

| Destination (hôte ou adresse) | Port | Protocole | Flux | Source (conteneur) |
|---|---|---|---|---|
| **[À remplir]** | | | | |

## 3. Données traitées

| Catégorie | Où | Conservation | Chiffrement au repos | Qui y accède | Référence |
|---|---|---|---|---|---|
| Comptes, sessions, rôles, groupes | PostgreSQL | Tant que la personne a un compte ; retirer une personne supprime ses sessions | Jetons du fournisseur d'identité chiffrés sous `BETTER_AUTH_SECRET` | La personne ; les administrateurs pour les rôles | [Les jetons de connexion et la déconnexion](../guide/rssi.md#les-jetons-de-connexion-et-la-déconnexion) |
| Conversations et pièces jointes | PostgreSQL (pièces jointes en `bytea`, `server/src/db/schema/core.ts:582-601`) | Sans limite. Supprimer une conversation la masque : la ligne et le texte restent en base (`server/src/db/schema/core.ts:354-359`). | Non, hors chiffrement du disque de la base **[À remplir]** | Les membres de la conversation | [Ce qu'un collègue IA peut faire](../guide/rssi.md#ce-quun-collègue-ia-peut-faire), [Une conversation supprimée](../guide/rssi.md#une-conversation-supprimée) |
| Mémoires des collègues IA et leurs vecteurs | PostgreSQL (`personal_memories`) ; texte envoyé au fournisseur des modèles (F9) | Jusqu'à ce que la personne l'oublie : une mémoire oubliée perd son texte et son vecteur | Non | La personne et ses collègues IA | Ligne « Rappel par sens des mémoires » du guide |
| Registre d'audit | PostgreSQL ; export OTLP (F43) | `AUDIT_RETENTION_DAYS` ; non posée, sans limite. Sur un registre protégé, au moins la durée écrite à la protection. | Non ; protégé contre l'écriture par le compte de l'application | Les administrateurs ; sur une instance à services, sans ce qu'une personne confie à ses collègues IA | [Le registre d'audit](../guide/rssi.md#le-registre-daudit), [Protéger le registre](../guide/rssi.md#protéger-le-registre) |
| Enregistrement des actions de l'ordinateur (outil, commande, issue) | PostgreSQL (`action_records`), seulement si un administrateur l'allume (coupé par défaut : `server/src/admin/settings-store.ts:56`) | 90 jours, purgés chaque heure (`server/src/admin/controls.ts:83`, `:786-790`) | Non | Les administrateurs | — |
| Coffre : clés de modèle, jetons et clients OAuth des connecteurs, accès à la messagerie | PostgreSQL (`credentials`) | Jusqu'au retrait ou à la révocation | AES-GCM sous `KEY_ENCRYPTION_KEY`, lié à sa ligne ; une valeur à l'ancien format (version 1) le reste jusqu'au passage de `server/scripts/rechiffrer-v1.ts` par l'exploitant (#390) | Jamais rendu par l'API ni montré au modèle | [Les valeurs chiffrées et leur place](../guide/rssi.md#les-valeurs-chiffrées-et-leur-place) |
| Mots de passe des sites | PostgreSQL (`saved_logins`) | Effacés avec la personne | AES-256-GCM sous `KEY_ENCRYPTION_KEY` | Déchiffrés pour être tapés, seulement à la demande de leur propriétaire | [Les mots de passe des sites](../guide/rssi.md#les-mots-de-passe-des-sites) |
| Profils de navigateur et dossiers des ordinateurs | Volumes Docker (`agent-profiles`, `agent-workspace` : `docker-compose.yml:346-348`), ou volumes des ordinateurs du superviseur | Jusqu'à la réinitialisation du poste ; `docker compose down -v` ne supprime pas ceux du superviseur | Non | Les collègues IA de la personne sur son poste ; sur l'ordinateur partagé, toutes les personnes | [Ce qu'un collègue IA peut faire](../guide/rssi.md#ce-quun-collègue-ia-peut-faire) |
| Apprentissage : analyses et propositions | PostgreSQL | Texte d'une proposition décidée effacé après 30 jours | Non | La personne ; l'administrateur valide un partage | [L'apprentissage automatique](../guide/rssi.md#lapprentissage-automatique) |
| Journaux des services | Sortie standard des conteneurs | **[À remplir]** (politique de l'hébergeur) | **[À remplir]** | L'exploitant | — |
| Sauvegardes de la base | **[À remplir]** : planification à la charge de l'exploitant | **[À remplir]** | **[À remplir]** ; garder `KEY_ENCRYPTION_KEY` hors des sauvegardes | **[À remplir]** | [Ce qu'il faut vérifier soi-même](../guide/rssi.md#ce-quil-faut-vérifier-soi-même) |
| Sauvegardes de Grist | Volume local, puis S3 si `SAUVEGARDE_S3_BUCKET` | 30 jours | age si `SAUVEGARDE_AGE_DESTINATAIRES`, **en clair sinon** | L'exploitant | [Sauvegardes](../guide/rssi.md#sauvegardes) |

Ce qui part chez un tiers est dans la matrice des flux (colonne « Ce qui part »). **[À remplir]** :
base légale, catégories de personnes concernées, registre des traitements de l'organisation.

## 4. Mesures

Chaque mesure renvoie à la section du guide du RSSI qui la décrit et aux tests qui la tiennent. Les
bancs de mutants (`server/scripts/mutants-*.ts`) retirent un contrôle à la fois et vérifient qu'un
test échoue ; `server/tests/bancs-mutants-a-sec.test.ts` les lance à sec à chaque passage de la CI.

| Mesure | Ce que le code garantit | Guide | Tests |
|---|---|---|---|
| Sortie fermée par défaut | Télémétrie coupée ; chaque flux s'ouvre par une variable de l'exploitant ou une décision d'un administrateur ; un serveur complet avec ses réglages par défaut n'ouvre aucune connexion hors de la boucle locale | [Ce qui sort du déploiement](../guide/rssi.md#ce-qui-sort-du-déploiement) | `server/tests/sovereign-defaults.test.ts`, `server/tests/egress-copilotkit.integration.test.ts`, `server/tests/egress-apprentissage.integration.test.ts`, `server/tests/egress-fichiers-par-adresse.integration.test.ts` |
| Fonctions non retenues fermées | Composio, Arcade, OpenTag, Twilio, courriel entrant, voix, Web Bot Auth et édition personnelle : leurs variables retirées au démarrage sans leur clé dans `OPENBOT_UPSTREAM_FEATURES` ; celles du bureau et du mobile toujours | Lignes « Connecteurs d'applications par courtier », « Voix en direct », « Messages vers Slack, Teams, SMS » | `server/tests/egress-non-retenu.integration.test.ts`, `server/tests/fonctions-non-retenues-lectures.test.ts`, `server/tests/sovereign-defaults.test.ts`, `server/scripts/mutants-fonctions-non-retenues.ts` |
| Lieu de service des modèles | Une adresse de modèle hors de l'Union européenne ou de lieu inconnu refuse le démarrage sous `MODELES_EN_UE=exige` | [Le lieu de service des modèles](../guide/rssi.md#le-lieu-de-service-des-modèles) | `server/tests/lieu-des-modeles.test.ts`, `server/tests/lieu-des-modeles.integration.test.ts`, `server/scripts/mutants-lieu-des-modeles.ts` |
| Aucune clé de modèle sans adresse | Les harnais livrés refusent de démarrer sans l'adresse du fournisseur | Ligne « Appels aux modèles » | `tests/harnais-sans-adresse.test.ts` |
| Réseau des ordinateurs fermé | Liste d'autorisation vide par défaut ; dans la composition, réseau interne et plafond `SORTIE_HOTES` | Ligne « Navigation et terminal des collègues IA » | `server/tests/enterprise-controls.integration.test.ts`, `agent-computer/tests/sortie.test.ts`, `tests/sortie-reseau.docker.test.ts`, `server/scripts/mutants-sortie-reseau.ts`, `server/scripts/mutants-sortie-dns.ts` |
| Authentification par le navigateur seul | Pas de connexion du bureau ni du mobile ; refus ramené à la page de connexion sans redirection ouverte | [L'authentification](../guide/rssi.md#lauthentification) | `server/tests/auth-navigateur-seul.integration.test.ts`, `server/tests/sso-config-chiffree.integration.test.ts` |
| Actions gouvernées | Règles d'action CEL ; une action sensible demande une validation à chaque fois | [Ce qu'un collègue IA peut faire](../guide/rssi.md#ce-quun-collègue-ia-peut-faire) | `server/tests/computer-policy.test.ts`, `server/tests/approvals-policy.test.ts`, `server/tests/approvals-consequential.integration.test.ts` |
| Registre d'audit protégé | Le compte de l'application n'y modifie ni n'y supprime rien ; une trace refusée défait le changement ; export avec empreinte | [Le registre d'audit](../guide/rssi.md#le-registre-daudit), [Protéger le registre](../guide/rssi.md#protéger-le-registre) | `server/tests/registre-protege.test.ts`, `server/tests/registre-protege.integration.test.ts`, `server/tests/audit-export.test.ts`, `server/scripts/mutants-registre-protege.ts`, `server/scripts/mutants-trace-obligatoire.ts` |
| Cloisonnement entre services | Sources, compétences et registre limités au service de la personne | [Cloisonnement entre services](../guide/rssi.md#cloisonnement-entre-services) | `server/tests/cloisonnement-deux-services.integration.test.ts`, `server/scripts/mutants-registre-services.ts` |
| Secrets chiffrés et liés à leur place | Coffre, configuration SSO, mots de passe : AES-GCM sous `KEY_ENCRYPTION_KEY`, avec la place comme données associées | [Les valeurs chiffrées et leur place](../guide/rssi.md#les-valeurs-chiffrées-et-leur-place) | `server/tests/credentials.test.ts`, `server/tests/sso-config-chiffree.integration.test.ts` |
| Contenu tiers tenu pour non fiable | Caractères invisibles retirés, lecture web marquée, images extérieures jamais chargées | [Les PDF joints](../guide/rssi.md#les-pdf-joints), ligne « Images dans le texte » | `server/tests/outside-content-web-read.test.ts`, `app/tests/images-exterieures-navigateur.test.tsx`, `server/scripts/mutants-lecture-web.ts` |
| Ordinateur partagé refusé à plusieurs | Sur une instance à services, l'ordinateur partagé refuse le démarrage | [Ce qu'un collègue IA peut faire](../guide/rssi.md#ce-quun-collègue-ia-peut-faire) | `server/tests/ordinateur-partage-plusieurs.test.ts` |
| Collègues IA externes réservés aux administrateurs | Création, modification et lancement refusés à une autre personne, et inscrits au registre | Ligne « Collègues IA à une adresse externe » | `server/tests/external-bots.integration.test.ts` |

## 5. Risques résiduels et limites connues

Ce que le code ne ferme pas aujourd'hui. Chaque point dit ce qui le porte : une issue, une décision de
l'exploitant, ou une vérification à faire.

| Risque | Où c'est dit | Ce qui le traite |
|---|---|---|
| **Fuite par le DNS depuis le terminal, dans la composition fermée, quand `SORTIE_HOTES` admet une adresse ou une plage.** Depuis #982, `sortie` refuse sans requête DNS un nom qu'aucune entrée ne nomme. Mais une adresse ou une plage écrite admet aussi un nom qui s'y résout, sur ses ports : sur ces ports (tous, pour une entrée sans port), un nom absent de la liste est encore résolu pour être jugé, comme tout nom sous `*`, et une commande peut y faire sortir une donnée dans un nom. Les réglages par défaut ne l'atteignent pas. | F45 ; [Sortie réseau des ordinateurs, fermée par le réseau](../configuration.md#sortie-réseau-des-ordinateurs-fermée-par-le-réseau) | #999, qui attend une décision. D'ici là, écrire dans `SORTIE_HOTES` des noms, ou une adresse seule avec son port. **[À remplir]** |
| **Terminal ouvert dans l'image tout-en-un et l'installation d'essai** : connexion directe, DNS, paquets (F47, F48) | [Déploiement](../deployment.md), ligne « Navigation et terminal des collègues IA » | Une règle de sortie de l'hôte (partie 2.10), ou le retrait du terminal. Fermeture sans règle de la plateforme : « À venir » du guide, sans issue ouverte aujourd'hui (#550, fermée, a fermé la composition seule). **[À remplir]** : la mesure retenue. |
| **Le navigateur d'une personne sort sur tout l'internet public**, sans décision d'un administrateur : la politique de l'écran (F44) ne le retient pas. Dans la composition, `SORTIE_HOTES` est son seul plafond : `SORTIE_HOTES=*` lui ouvre tout l'internet public. `OPENBOT_BROWSER_URL` ou `AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS` lui ouvrent tout, adresses privées comprises. | F50, F51 | `SORTIE_HOTES` restreint ; **[À remplir]** : ce que l'organisation admet pour la navigation des personnes |
| **Rapports de plantage de Bun rouverts par une variable** : `BUN_ENABLE_CRASH_REPORTING` (valeur vraie) ou `BUN_CRASH_REPORT_URL`, que Bun lit avant `DO_NOT_TRACK`. Depuis #994, `DO_NOT_TRACK=1` est posé au lancement de chaque processus Bun d'Escouade ; ces deux variables le passent encore, si l'exploitant les écrit dans `.env`, `egress.env` ou l'environnement d'un conteneur | F55 | Ne pas les écrire. **[À remplir]** : vérifié par l'exploitant. |
| **Collègues IA d'une même personne sans frontière entre eux** sur son ordinateur ; **ordinateur partagé** : une commande lit les fichiers et les sessions de toutes les personnes | [Ce qu'un collègue IA peut faire](../guide/rssi.md#ce-quun-collègue-ia-peut-faire) | Superviseur, un ordinateur par personne. **[À remplir]** : acceptation de l'exploitant si `OPENBOT_SHARED_COMPUTER=true`. |
| **La politique d'action livrée autorise tout** (`allow: ["true"]`) : ce sont les validations, la Vigilance renforcée et la politique réseau qui retiennent un collègue IA | [Ce qu'il faut vérifier soi-même](../guide/rssi.md#ce-quil-faut-vérifier-soi-même) | Règles de l'exploitant, d'abord en `dry-run`. **[À remplir]** |
| **Réseaux `data` et `default` non internes** : la base, le planificateur, les harnais et le superviseur joignent l'extérieur au niveau du réseau ; seul leur code les retient | Partie 1, réseaux de la composition | Règle de sortie de l'hôte. **[À remplir]** |
| **Deux conteneurs tiennent la socket Docker de l'hôte**, ce qui vaut les droits de l'hôte : le superviseur (`docker-compose.yml:537`), et `spire-agent` (`:445`), qui partage en plus l'espace des processus de l'hôte (`pid: host`, `:434`). Montée en `:ro`, une socket laisse passer tous les appels à l'API de Docker. | Partie 1, composants | Hôte dédié. **[À remplir]** |
| **Bibliothèques des harnais et harnais publiés non audités ici** : la seule sortie voulue d'`agent-bot` et d'`agent-langgraph` est le modèle (F16), mais les appels propres de leurs dépendances n'ont pas été relus ; le code d'`agent-harness` n'est pas dans ce dépôt | F16 | Règle de sortie de l'hôte sur le réseau `default`. **[À remplir]** |
| **Un proxy amont résout lui-même** : il doit refuser aux postes les adresses privées et SearXNG | F46 | Configuration du proxy. **[À remplir]** |
| **Une adresse de modèle locale déclarée dans l'Union européenne** n'est que la déclaration de l'exploitant ; Escouade ne voit pas ce qu'elle relaie | [Le lieu de service des modèles](../guide/rssi.md#le-lieu-de-service-des-modèles) | **[À remplir]** |
| **Un superutilisateur de la base passe outre la protection du registre** | [Protéger le registre](../guide/rssi.md#protéger-le-registre) | `DATABASE_URL` ne nomme pas un superutilisateur |
| **Valeurs à l'ancien format (version 1)** : recopiées dans une autre ligne, elles s'y déchiffrent encore, tant que le serveur lit la version 1 | [Rechiffrer ce qui reste en version 1](../guide/rssi.md#rechiffrer-ce-qui-reste-en-version-1) | Le script `server/scripts/rechiffrer-v1.ts` (#390), passé par l'exploitant, puis le retrait de la lecture de la version 1 (étape 5 du guide, point 3 de #390, ouverte). Le sort des lignes révoquées du coffre, rechiffrées ou vidées, attend une décision (point 2 de #390). **[À remplir]** : date du passage, valeurs laissées. |
| **Conversations supprimées gardées en base** (masquées, pas effacées) | Partie 3 | **[À remplir]** : décision de conservation |
| **Masque des secrets incomplet** : un secret sans forme reconnue reste lisible dans l'aperçu d'une carte | [La carte d'un envoi reconnu](../approvals.md#la-carte-dun-envoi-reconnu) | #921, #928 |
| **Flux absents du tableau du guide du RSSI** : autorité de l'organisation (F22) ; passerelle OAuth (F15), fermée pour de bon par #206 (la variable est retirée au démarrage ; son code n'est plus atteint) | Partie 2 | Rien pour F15 : le flux est fermé |
| **Politique de sécurité du contenu en rapport seul** : rien n'est bloqué par le navigateur ; seul le code d'Escouade retient les images | F52 | Décision après un relevé sur une instance |
| **Lecture des PDF et des documents par un processus du même utilisateur**, dans le même conteneur, isolé par le noyau sous Linux (I9, #609). Il peut encore lister les dossiers, lire les fichiers du système lisibles par tous (`/usr`), lire ce qui décrit un fichier sans l'ouvrir (`stat`, `readlink`, `getxattr`), lire son `/proc/<pid>/net` (les connexions de l'espace de noms réseau du serveur, sans leurs données), atteindre les IPC System V et les files de messages POSIX de l'utilisateur (le serveur n'en utilise aucune) et consommer les ressources que le serveur lui accorde. Hors de Linux, rien n'est isolé ; sur un hôte sans Landlock (RHEL 8, Debian 11) ou d'une autre architecture que x86-64 et arm64, aucun document ne se lit plus, et aucune variable ne fait lire sans isolement | I9, [Les PDF joints](../guide/rssi.md#les-pdf-joints) (« Isolé par le noyau ») | `cat /sys/kernel/security/lsm` sur l'hôte nomme `landlock` ; `server/scripts/verifier-lecture-isolee.ts` passe dans le conteneur. **[À remplir]** : résultat sur l'instance. |
| **Constats de la revue de l'amont v1.0.3 pas tous corrigés** : jetons Compose publiés par défaut, jeton du poste lisible par une commande, réseau des postes ouvert aux adresses privées, revue des collègues IA partagés | [Constats de la revue de l'amont](constats-amont-v1.0.3.md), [À venir](../guide/rssi.md#à-venir) | « À venir » du guide |
| **Un seul serveur par base** : pas de reprise par un second serveur | [Déploiement](../deployment.md) | #13 |

## 6. Maintien en condition de sécurité

| Sujet | Ce que fournit le dépôt | Ce que fait l'exploitant |
|---|---|---|
| Mises à jour | Escouade ne publie pas d'image : on la construit depuis un tag (journal : `CHANGELOG.md`), on la pousse dans le registre de l'administration et on la référence par son empreinte ([Déploiement](../deployment.md)). La veille de l'amont est tenue dans [Veille de l'amont](amont-apres-v1.0.3.md). | **[À remplir]** : rythme, recette, qui décide |
| Dépendances | Installations figées sur `bun.lock` (`tests/frozen-installs.test.ts`) ; mises à jour proposées par Renovate (`renovate.json`). Bun est épinglé (`package.json:6`, et par empreinte dans `Dockerfile:21`). Avant une montée de Bun : #799 (sous Bun 1.4.5, le test qui prouve que rien ne sort ne voit plus une connexion du paquet `ws`). | **[À remplir]** |
| Sauvegardes de la base | [Procédure et essai de reprise](../deployment.md#sauvegarder-et-restaurer-la-base) à mettre en place. Sans volume, un redéploiement de l'image emporte la base et le registre ([Contenu de l'image](../deployment.md#contenu-de-limage)). | **[À remplir]** : fréquence, copie hors de la machine, chiffrement, essai de restauration, `KEY_ENCRYPTION_KEY` gardée à part |
| Sauvegardes de Grist | Quotidiennes, 30 jours, S3 chiffré par age ([Sauvegardes](../guide/rssi.md#sauvegardes)) | Clés age, restauration d'essai |
| Rotation des clés | `SCIM_BEARER_TOKEN_NEXT` accepte un second jeton SCIM ; la clé du compte Grist se change ([Grist](../guide/rssi.md#grist)). **Aucune rotation de `KEY_ENCRYPTION_KEY`** : le serveur n'en lit qu'une, et la changer rend le coffre illisible. Changer `BETTER_AUTH_SECRET` rend illisibles les jetons du fournisseur d'identité gardés en base. | **[À remplir]** : garde des secrets, procédure en cas de fuite |
| Signalement d'une faille | Pas de `SECURITY.md` aujourd'hui : `docs/v1.md` (« Le dépôt ouvert ») le prévoit quand la première instance aura tenu quelques semaines. | **[À remplir]** : contact de l'exploitant, délai de traitement |
| Revue périodique | La liste [Ce qu'il faut vérifier soi-même](../guide/rssi.md#ce-quil-faut-vérifier-soi-même) | **[À remplir]** : périodicité ; relecture de chaque flux ouvert (partie 2) et du registre |
