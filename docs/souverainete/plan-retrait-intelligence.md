<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Fork souverain : état et plan de retrait de CopilotKit Intelligence

Base : OpenBot v1.0.3 (13 novembre 2026), dernière version publiée avec le code complet du serveur
sous licence MIT. À partir de la v1.1.0 (17 novembre), le dépôt amont ne contient plus le serveur :
il est livré en image binaire.

## Ce qui est ouvert, ce qui ne l'est pas

| Brique | Licence | Statut dans le fork |
|---|---|---|
| Serveur (passerelle, politiques CEL, audit, identité) | MIT (v1.0.3), redistribué sous EUPL v1.2 | Dans le dépôt, maintenu par nous |
| Interface web, extension Recorder | MIT | Dans le dépôt |
| Applications de bureau (Tauri) et mobile (Expo), harnais de frameworks tiers | MIT | Retirés du dépôt (décembre 2026) |
| Paquets npm `@copilotkit/*` (runtime, core, react, channels, learning) | MIT | Dépendances, inchangées |
| Service CopilotKit Intelligence (threads, mémoire, learning, passerelle temps réel) | Propriétaire, licence séparée | Retiré du code (lot 3) |
| Télémétrie CopilotKit (Segment / PostHog) | n/a | Coupée dans le code |

## Fait (lot 1)

- **Télémétrie coupée sans option** : `server/src/sovereign-defaults.ts`, importé en premier par le
  serveur, force `COPILOTKIT_TELEMETRY_DISABLED`, `DO_NOT_TRACK` et l'export produit à zéro.
  `productExportEnabled` renvoie toujours `false`.
- **ProConnect** : fournisseur d'identité de premier rang (`server/src/auth/proconnect.ts`).
  Découverte OIDC sous `/api/v2`, PKCE, id_token vérifié (signature, émetteur, audience, nonce),
  UserInfo en JWT signé vérifié contre le JWKS, `acr_values` optionnel, claims `siret`, `idp_id`,
  `uid` conservés. Bouton en tête de l'écran de connexion. 6 tests.
- **Albert** : profil `.env.souverain.example` (Albert en endpoint compatible OpenAI, API Chat
  Completions forcée, dictée Albert, autres fournisseurs vides, UI générative coupée).
  `scripts/albert-models.sh` liste les modèles du compte.

## Fait (lot 2, première partie)

- **Conversations durables en base** : `server/src/runtime/postgres-agent-runner.ts`. Le runner local
  du runtime CopilotKit (`InMemoryAgentRunner`, MIT) écrit chaque run terminé dans `local_threads` et
  `local_thread_runs` (migration `0089_local_threads`) et relit tout au démarrage. Propriété des
  threads respectée après relecture ; une base indisponible est signalée sans couper la conversation.
  5 tests d'intégration sur Postgres.

## Fait (lot 2, seconde partie : tâche 1 du brief)

Le serveur démarre et fait tourner des conversations **sans aucune variable `INTELLIGENCE_*` ni clé
CopilotKit**. Vérifié par `server/tests/server-sans-intelligence.integration.test.ts`, qui lance le
serveur complet en sous-processus, fait répondre un Bot, puis relit la conversation dans un second
processus.

- **Configuration** : `THREAD_STORE=postgres` (défaut) ou `intelligence`. Sans `THREAD_STORE`,
  Intelligence n'est retenu que si ses trois variables sont fournies ; un jeu partiel est refusé.
  `requireIntelligence()` / `intelligenceSettingsOf()` dans `config.ts`. `.env.example` pose
  `THREAD_STORE=postgres` et commente les URL Intelligence.
- **Runtime** : en mode `postgres`, `CopilotRuntime` est construit sans `intelligence`, avec
  `PostgresAgentRunner` (créé et relu au démarrage dans `index.ts`) : SSE, propriété des threads par
  `identifyUser`. À l'arrêt, les écritures du runner sont vidées avant de quitter.
- **Tours lancés par le serveur** (`runtime/local-thread-platform.ts`) :
  - verrou local, un run par thread (`ThreadLocks`), refusé si un autre run le détient ou si le
    runtime a déjà un run en cours ; le runner refuse un run du navigateur sur un thread verrouillé ;
  - face « client Intelligence » locale (`createLocalThreadPlatform`) pour routines, check-ins,
    reprises après approbation, responsabilités, sous-agents ; lecture des messages dans le runner ;
  - `serverRunnerView` : `run` et `stop` au nom du propriétaire du verrou ;
  - relais entre Bots : `serverRunner()` remplace `runnerConnection()` ; `stopRecorder` n'a rien à
    enregistrer (le runner local applique l'arrêt lui-même) ;
  - `/api/threads` et résumés de canaux lisent le store local.
- **Mémoire** : store local `personal_memories` seul (`intelligenceMemoryFor`).
- **Learning** : désactivé (`learning/disabled.ts`) : pas de client, auto-assignation `off`, espaces
  personnels `unassigned`, approbation automatique absente, résumés d'enregistrements indisponibles.
- **Entitlement, bannière, checklist** : ni contrôle au démarrage, ni bannière, ni ligne « Backend ».
- **Navigateur** : `/api/copilotkit/info` répond `mode: "sse"` sans métadonnées Intelligence ; le SDK
  passe en SSE sur `/api/copilotkit`, aucune socket vers une passerelle. Aucun changement de code
  dans `app/`.
- **Réseau des navigateurs de Bots** : sans Intelligence, aucune passerelle n'est ouverte dans les
  politiques d'egress.

Limites connues :

- Le verrou de thread est local au processus : un seul réplica serveur. Plusieurs réplicas
  demanderont un verrou en base (advisory lock Postgres, #13). D'ici là, un verrou d'instance dans
  Postgres fait refuser de démarrer un second serveur sur la même base (#198,
  `server/src/verrou-instance.ts`).
- Le store du runtime est relu entièrement au démarrage (borné par `maxThreads`, `maxBytes`).
- Le code Intelligence restait présent pour `THREAD_STORE=intelligence` ; son retrait est le lot 3
  (voir plus bas).

## Fait (interface et outils, décembre 2026)

- **Interface en français** (tâche 5) : couche `t(fr, en)` dans `app/src/lib/i18n`, français par
  défaut, anglais conservé et choisi dans **Paramètres > Apparence > Langue**. Tous les écrans de
  `app/src` sont traduits, avec les libellés des maquettes et le glossaire
  (`glossaire-interface.md`). Les tests hérités tournent en anglais ; les titres de conversation
  sont demandés en français au modèle.
- **Thème des maquettes** (part de la tâche 3) : couleurs, angles droits, Archivo et Source Sans 3
  servies par le déploiement, bandeau bleu, barre latérale grise. Le thème DSFR proprement dit
  (`OPENBOT_THEME=dsfr`, composants et Marianne) reste à faire.
- **Collègues IA** : tête animée selon l'état (repos, travail, réflexion, attente de validation,
  terminé), 24 têtes au choix à la création (`avatarSeed` = `tete-01` … `tete-24`).
- **Paquet de déploiement par défaut** `examples/service-public` : produit « Escouade », collègues IA
  d'administration, consignes en français.
- **Application installable** (PWA) : manifeste et icônes servis par le déploiement.
- **Serveurs MCP internes** : `MCP_ALLOWED_HOSTS` ouvre, hôte par hôte, les serveurs MCP du réseau
  interne (refusés sinon). **Grist** branché en test (`docker/mcp/`, serveur communautaire
  `grist-mcp-server` derrière supergateway) : lecture vérifiée avec `qwen3:8b`, écriture soumise à
  validation. Remplacé depuis par l'application Grist servie par Escouade (#88).
- **Flux de conversation** : Bun coupait un run resté muet plus de 10 s (modèle qui réfléchit) ;
  le délai d'inactivité est levé pour les requêtes `text/event-stream`.

## Fait (élagage, décembre 2026)

L'amont OpenBot ne publie plus le code du serveur depuis la v1.1.0 : le fork ne suivra plus ses
versions. Le dépôt ne garde que ce qui sert un déploiement pour une administration ou la
première instance.

- **Retirés** : l'application de bureau (`desktop/`, Tauri), l'application mobile (`mobile/`, Expo),
  et 13 harnais de frameworks tiers que ni `docker-compose.yml`, ni les charts, ni le serveur ne
  construisent (`agent-adk`, `agent-ag2`, `agent-agno`, `agent-antigravity`, `agent-claude-sdk`,
  `agent-crewai`, `agent-langgraph-agui`, `agent-langroid`, `agent-llamaindex`, `agent-mastra`,
  `agent-microsoft`, `agent-pydantic-ai`, `agent-strands`). Les tests qui lisaient leurs fichiers ont
  été retirés ou ramenés à ce qui reste dans le dépôt.
- **Gardés** : `agent-computer`, `agent-bot`, `agent-langgraph` (lancés par le compose) ; l'extension
  Recorder (`extension/`), que `agent-computer` construit dans son image pour ouvrir le navigateur
  d'une personne. Le Recorder envoie ses enregistrements à Learning, donc à Intelligence : son sort se
  règle avec le lot 3.
- **Catalogue des frameworks** : `shared/harnesses.json` reste, lu par le serveur et l'interface
  (création d'un collègue IA, sous-titres). Le champ `image` y nomme des images que le dépôt ne
  construit plus.
- **Outillage de publication d'OpenBot** : retiré avec les workflows qui le lançaient. Il publiait
  les installateurs du desktop et leur miroir `downloads.copilotkit.ai` (`scripts/downloads-*`,
  `release-attach-installers.sh`, `release-becomes-latest.sh`, `release-download-names.sh`,
  `release-update-feed.sh`, `release-make-latest.sh`), et préparait une version d'OpenBot
  (`release-prepare.ts`, `release-ci-gate.ts`, `release-candidate-check.ts`, `release-version.ts`).
  Reste `scripts/release-manifest.ts`, qui écrit le manifeste de version que lit `scripts/update.ts` ;
  les tests du chemin de mise à jour s'en servent. Son sort se décide avec celui de `update.ts`.
- **Chart Kubernetes** (#105, spec 12) : `charts/openbot/`, qui installait Intelligence par défaut
  et ne s'installait pas sans sa licence, est retiré avec ses tests, ses scripts, ses étapes de CI et
  la mise à jour sur Kubernetes (`scripts/promote-kubernetes.ts`, mode `kubernetes` de
  `scripts/update.ts`). Il reste dans l'historique du dépôt, d'où il serait repris si une
  administration demandait Kubernetes.
- **Ordinateurs en `Sandbox` Kubernetes** (#303) : retirés après le chart, avec leur fournisseur
  (`server/src/computer/sandbox.ts`), ses tests et le script qui mettait en veille les ordinateurs
  inactifs (`server/scripts/cull-idle-computers.ts`, lancé par une CronJob du chart). Leurs variables
  (`COMPUTER_SANDBOX_NAMESPACE`, `COMPUTER_SANDBOX_IDLE_AFTER`, `COMPUTER_SANDBOX_TEMPLATE_FILE`, et
  `COMPUTER_PROVIDER=sandbox`) font refuser le démarrage. La route `/release`
  (`server/src/release-status.ts`) reste : `scripts/update-local.ts` la lit pour vérifier la version
  qui a démarré, sur une installation hôte comme en image.
- **Reste à retirer** : le code de l'interface et du serveur qui dialogue avec l'application de bureau
  (**Paramètres > Cet ordinateur**, `app/src/lib/desktop/`, `server/src/host-access/`,
  `desktop-connection-failure.ts`, forfait ChatGPT ou Claude par harnais dans `agents/plan-model.ts`),
  et l'envoi de notifications à l'application mobile par Expo (désactivé sans `EXPO_PROJECT_ID`).

## Lot 3 : retrait du mode Intelligence (décembre 2026)

Décidé par Félix le 03/12 (#9), en trois lots :

- **A (#30)** : un test démarre le serveur complet sous un préchargement qui note et refuse toute
  sortie, et vérifie qu'aucun appel ne part vers CopilotKit, au démarrage ni pendant une
  conversation (`server/tests/egress-copilotkit.integration.test.ts`).
- **B (#31)** : le code du mode Intelligence et de Learning est retiré. `THREAD_STORE=postgres` est
  le seul mode, `THREAD_STORE=intelligence` refuse de démarrer, et les variables `INTELLIGENCE_*`,
  `CPK_INTELLIGENCE_*`, `COPILOTKIT_LICENSE_TOKEN` et `OPENBOT_LEARNING_*` ne sont plus lues : le
  test de A démarre aussi le serveur avec elles, pointées vers CopilotKit. Partis : le client
  Intelligence, la vérification de licence, la bannière côté serveur (l'app ne l'affiche plus ; #106
  retire ensuite son composant, son champ de `/api/capabilities` et sa préférence), la
  ligne Intelligence de la checklist, la passerelle WebSocket du navigateur, Learning (serveur, app,
  scripts), la recopie des mémoires vers Intelligence. L'app masque les entrées qui menaient à un
  enregistrement, qui n'a plus de destination. Restent pour #32 : le schéma `learning_*`, les
  colonnes `intelligence_*` de `personal_memories`, et la table `intelligence_channel_mappings`, qui
  sert encore de lien entre un canal et sa conversation et devra être renommée plutôt que supprimée.
  Les noms hérités de l'interface du client (`IntelligenceLike`, `routineIntelligence`) sont
  renommés par #106 (`ThreadPlatform`, `threadPlatform`). Reste le code de l'application de bureau
  (voir l'élagage ci-dessus).
- **C (#32)** : le Recorder sans Learning, et les migrations qui retirent les tables d'Intelligence.
  - `0092_channel_threads` renomme `intelligence_channel_mappings` en `channel_threads`, avec ses
    clés et son index, sans toucher à ses lignes.
  - `0093_retrait_intelligence` supprime les tables `learning_*` (six) et
    `recorder_trajectory_bindings`, et les colonnes `intelligence_memory_id` et `intelligence_digest`
    de `personal_memories` avec leur index. Elle contient des `DROP` : montrée à Félix avant la
    fusion, déployée après une sauvegarde.
  - Côté serveur, partent la liaison enregistrement-personne (`recorder/trajectory-bindings.ts`), la
    liste des enregistrements (`recorder/recordings.ts`, `/api/recorder/recordings`), l'espace Learning
    (`/api/recorder/learning`) et `ownOriginOnThisMachine`. Enregistrer dans le navigateur d'un
    collègue IA est refusé avant toute connexion du Recorder.
  - Dans l'extension, Record refuse avec une phrase, et plus rien ne demande de passe de capture
    (`trajectory/<id>/connect`) : un enregistrement déjà gardé dans le navigateur y reste, sans
    destination, et peut être effacé.
  - #139 retire le transport vers la passerelle : `streamer.ts`, `phoenix-session.ts`, les verdicts
    de passe (`grant.ts`), la stratégie `AllowedIntelligenceUrls` (`isAllowedGatewayUrl`), le type
    `TrajectoryGrant`, les lignes « Sent to / Sending to OpenBot's backend » et le lien « See it on
    Teach a Bot » du popup. Le document hors écran garde chaque enregistrement dans sa base
    (`extension/src/offscreen/keeper.ts`), au format des versions d'avant, sans jeton ni réseau. La
    passe de capture que rejoue `agent-computer/tests/recorder-capture-pass.test.ts` reste : c'est
    le seul test du filtre de sortie d'un ordinateur sur une requête authentifiée.

## Inventaire du couplage à Intelligence (serveur v1.0.3)

76 fichiers sur 409 citent Intelligence. Cinq fonctions en dépendent :

| Fonction | Où | Remplacement prévu |
|---|---|---|
| Threads durables et exécution des runs | `copilot.ts` (runtime en mode Intelligence, `IntelligenceAgentRunner`, passerelle WebSocket), `channels/*`, `intelligence-gateway-proxy.ts` | Runtime en mode SSE avec un runner persistant sur Postgres, dérivé de `InMemoryAgentRunner` (MIT, ~730 lignes) qui implémente déjà les points de terminaison locaux de threads |
| Mémoire personnelle | `memory/store.ts`, `memory/intelligence.ts` | Le store a déjà une table locale (`personal_memories`) : la rendre seule source, rappel par pgvector et embeddings Albert |
| Automatic Learning | `learning/*` | Désactivé dans un premier temps ; réécriture éventuelle plus tard |
| Contrôle de licence et d'entitlement | `intelligence-entitlement-check.ts`, `intelligence-startup.ts`, `setup/checklist.ts`, `self-host-banner.ts` | Supprimés |
| Desktop (Intelligence locale via la CLI CopilotKit) | `desktop/` | Retiré du dépôt en décembre 2026 : la cible est un serveur en hébergement qualifié. Kubernetes n'est pas pris en charge aujourd'hui. Escouade se déploie en un conteneur, seul ou avec sa base à côté, avec un seul serveur. |

## Lots suivants

État au 7 décembre 2026 (#191). Le guide du RSSI dit la même chose ([`../guide/rssi.md`](../guide/rssi.md),
« Ce qui sort du déploiement »).

1. ~~**Runner persistant**~~ : fait (lot 2, voir ci-dessus).
2. **Mémoire locale seule** : faite pour le stockage. La mémoire est dans `personal_memories` et
   `memory_sources`, et nulle part ailleurs : la recopie vers Intelligence et ses colonnes sont
   parties avec le lot 3 (`server/src/memory/store.ts`). Les sources automatiques sont fermées par
   défaut (`OPENBOT_MEMORY_SOURCE_DEFAULTS=false`, #178). Le rappel vectoriel est fait (#8) : le
   rappel par mots, plus le rappel par sens sur les embeddings d'Albert, par pgvector
   (`server/src/memory/rappel-par-sens.ts`).
3. ~~**Nettoyage**~~ : fait (lot 3, #30 à #32). Le code du mode Intelligence et de Learning est
   retiré, `THREAD_STORE=postgres` est le seul mode, les variables `INTELLIGENCE_*` ne sont plus
   lues, et les tables de Learning ont quitté la base. Reste, hors Intelligence, le code de
   l'application de bureau et des fonctions non retenues (#199).
4. **Briques publiques** :
   - **Grist** : application d'Escouade (`server/src/plugins/grist.ts`), qui appelle l'API REST de
     Grist avec la clé d'un compte de service, sans serveur MCP (#88), en images figées (#87) ;
     disponible en test. Reste Grist sur la première instance, dans son dépôt privé.
   - **Docs** (#7) et **Fichiers** : connecteurs dans le déploiement, sans serveur MCP, avec le jeton
     de chaque personne (`lasuite-docs.ts`, `lasuite-drive.ts`) ; disponibles en test. Pile de test :
     `docker/lasuite/`.
   - **Messagerie IMAP et SMTP** (#5) : application d'Escouade (`messagerie.ts`), l'accès de chaque
     personne dans le coffre ; disponible en test.
   - **Recherche documentaire** par les collections Albert : application d'Escouade
     (`albert-collections.ts`).
   - **Tchap** : prévu, pas commencé.
5. **Homologation** : réseau des ordinateurs fermé par défaut et autres défauts fermés de la
   [spec 08](../produit/08-defauts-fermes.md) (#175 à #180), faits ; journal d'audit exportable,
   fait. Restent le bouton ProConnect officiel et l'essai en intégration (#4), et le dossier de
   sécurité.

## Points à vérifier

- **Appels sortants au démarrage hors Intelligence** : fait. Sans `OPENAI_BASE_URL`, la liste des
  modèles et la vérification du modèle ne partent plus chez OpenAI ; #175 le ferme aussi pour
  Anthropic (`ANTHROPIC_BASE_URL`), retire toute adresse par défaut des titres, du routage, de
  l'apprentissage et du résumé d'un appel vocal, et fait refuser le démarrage à une clé de modèle
  posée sans son adresse (spec 08 §1).
- **Petit modèle local** : `qwen3:8b` lisait Grist correctement par l'ancien serveur MCP, mais
  remplissait mal les paramètres d'écriture. Non revérifié avec l'application Grist (#88). Albert ou
  un modèle plus grand pour un usage réel.
- **Outils de l'ordinateur des collègues IA dans une tâche programmée** : vérifié. Un tour lancé par
  le serveur (tâche programmée, conversation de groupe, sous-agent) reçoit les outils de
  l'ordinateur côté serveur (`createHeadlessComputerTools`, `server/src/index.ts`), sans navigateur.
- Identifiants des modèles Albert du compte (function calling requis pour les collègues IA).
- Format exact de la réponse UserInfo en intégration ProConnect (le code accepte JWT et JSON) : avec
  l'essai en intégration (#4).
- Déclaration du Fournisseur de Services ProConnect (DataPass pour la production) : décrite dans le
  guide de l'administrateur, « Brancher ProConnect ».
