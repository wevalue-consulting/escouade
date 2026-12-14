<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 12 · Un déploiement qui tient

Statut : proposée le 5 décembre 2026 d'après l'analyse de cohérence de `main`
([#170](https://github.com/wevalue-consulting/escouade/issues/170)), relue le même jour par la
session de pilotage de Félix (PR #173), sur `87f20c3`. Les questions 1 et 2 sont tranchées le
5 décembre 2026 par Félix et Yacine ; la question 3, par le pilotage le même jour.

Étape : pilote administration ; v1 pour l'issue 1, une conversation évincée de la mémoire, en deux
temps, pendant les premières semaines des Valuers : le test d'abord, la correction ensuite
(question 2). Lot : nettoyage Intelligence pour le chart (issues 3 et 4), hors lot pour la mémoire
et le réplica (issues 1 et 2).

## Pourquoi

Un exploitant installe Escouade d'après le dépôt et sa documentation. Trois choses ne tiennent pas :

- une conversation peut s'afficher vide alors qu'elle est en base, sur un seul serveur, sans
  erreur ;
- la documentation et le chart annoncent plusieurs réplicas du serveur, qu'il ne sait plus tenir
  depuis le retrait de CopilotKit Intelligence ;
- le chart Helm est celui d'OpenBot : il ne s'installe pas sans Intelligence et sa licence.

La première touche dès la v1 l'instance déjà installée. Les deux autres touchent la première
administration.

## Objectifs et non-objectifs

Objectifs :

- Une conversation en base est toujours servie, quelle que soit la place en mémoire, et n'est jamais
  réécrite plus courte.
- Le déploiement pris en charge a un seul réplica du serveur : la documentation le dit, et un second
  serveur sur la même base refuse de démarrer.
- Plus rien dans le dépôt n'installe Intelligence ni ne demande sa licence.
- Kubernetes est dit non pris en charge, et le chart retiré, tant qu'une administration ne le
  demande pas (question 1).

Non-objectifs :

- Plusieurs réplicas du serveur : c'est [#13](https://github.com/wevalue-consulting/escouade/issues/13),
  que Félix a renvoyée à plus tard.
- La façon d'installer la première instance : tranchée dans
  [#19](https://github.com/wevalue-consulting/escouade/issues/19).
- Les noms `openbot` hors du chart (variables, paquets) : spec 10.
- Un fichier Compose de production publié dans ce dépôt pour une administration : il dépend de son
  hébergement et vient avec le pilote.

## Ce qui existe déjà

1. **Les conversations sont servies depuis la mémoire du processus.** `PostgresAgentRunner`
   (`server/src/runtime/postgres-agent-runner.ts`) écrit chaque run terminé dans `local_threads` et
   `local_thread_runs` (`:322-354`). Toutes les lectures passent pourtant par le store du runtime,
   un singleton du processus (`ɵGLOBAL_STORE`, `:28-29`) :
   - la route des messages d'une conversation et la reprise de son flux, servies par le runtime ;
   - `/api/threads` (`server/src/app.ts:2302-2311`, `getLocalThread`,
     `server/src/runtime/local-thread-platform.ts:198-206`) ;
   - les tours du serveur : reprise après validation (`server/src/approvals/wiring.ts:173`),
     livraison et attente d'une réponse (`server/src/index.ts:2423`, `:3128`), résumé d'une
     conversation (`server/src/channels/summary.ts:318`), historique d'un tour
     (`server/src/copilot.ts:3255-3258`).
2. **Ce store est borné et évince.** `server/src/index.ts:377` crée le runner sans bornes ; il garde
   donc celles de `@copilotkit/runtime` 1.85.0 (`server/package.json:25` ; `ɵINMEMORY_DEFAULTS`
   dans `dist/v2/runtime/runner/in-memory.mjs`) : 1 000 conversations, 100 runs par conversation,
   512 Mo estimés sur la longueur du JSON. La borne vaut pour tout le processus, toutes personnes
   confondues. Au-delà, le store retire la conversation la moins récemment utilisée qui ne tourne
   pas (`evictOneLru`). Chaque fil de sous-agent ou de consultation est une conversation du store
   (`server/src/channels/subthreads.ts:18-20`), comme, dans un canal de groupe, le fil de chaque
   collègue pour chaque membre (`:39`). Le runtime ne journalise que la première éviction du
   processus, en anglais, et conseille de brancher Intelligence (`EVICTION_GUIDANCE`).
3. **Une conversation évincée n'est plus servie, même après un redémarrage.**
   - La route des messages répond une liste vide : `getThreadMessages` du runtime renvoie `[]` pour
     une conversation absente. L'interface montre alors une conversation vide, pas une erreur
     (`app/src/lib/copilot/thread-messages.ts:262-268`). `/api/threads` la dit introuvable.
   - Les tours du serveur la lisent vide (point 1).
   - Au démarrage, `hydrate()` relit tout `local_threads` du plus ancien au plus récent
     (`postgres-agent-runner.ts:146-149`) : seules les 1 000 plus récentes restent. Le commentaire
     du code, « n'est plus servi jusqu'au redémarrage suivant » (`:31-34`), est trop optimiste.
   - `hydrate()` lit aussi tous les runs de toutes les conversations en une requête (`:151-160`) :
     le temps et la mémoire du démarrage grandissent avec tout l'historique, bornes ou pas.
   - Lu dans le code, pas encore prouvé par un test : un nouveau run sur une conversation évincée
     repart d'un store vide (`getOrCreate` du runtime), et son écriture remplace
     `local_threads.messages` par ce seul run (`onConflictDoUpdate`,
     `postgres-agent-runner.ts:348-350`). L'historique que montre l'interface serait alors perdu en
     base aussi ; les runs passés restent dans `local_thread_runs`.
   - Le runtime garde le propriétaire d'une conversation évincée 24 heures
     (`ɵOWNER_RETENTION_DEFAULTS`). Ensuite, seule la base le connaît (`local_threads.owner_id`).
   - Aucun test ne couvre l'éviction (`server/tests/postgres-agent-runner.integration.test.ts`).
   - Le guide de l'agent promet pourtant que les conversations « restent après un redémarrage du
     serveur » (section « Retrouver ses conversations », `docs/guide/agents.md:250-251`).
4. **Un seul réplica, dit à moitié.** Le verrou d'une conversation est local au processus
   (`server/src/runtime/local-thread-platform.ts:23-24`), le store aussi. Le guide de
   l'administrateur dit « un seul réplica du serveur » (`docs/guide/administrateurs.md:17-18`), comme
   le plan (`docs/souverainete/plan-retrait-intelligence.md:74-75`). Mais :
   - `docs/deployment.md:128-129` : « plusieurs réplicas peuvent fonctionner » ; `:133-134` :
     Kubernetes « fait passer l'API à plusieurs réplicas » ; `:4-5` propose le chart « pour une
     équipe » ;
   - `docs/architecture.md:35` : « Plusieurs réplicas de l'API peuvent partager une base » ;
   - le chart met deux réplicas par défaut, « because horizontal is the point »
     (`charts/openbot/values.yaml:31-33`), et ne fixe aucune stratégie de déploiement
     (`templates/server/deployment.yaml:12-16`) : la mise à jour progressive de Kubernetes ferait
     tourner deux pods le temps d'un déploiement, même à un réplica.

   Rien n'empêche deux serveurs sur la même base : deux tours peuvent alors tourner sur la même
   conversation, et un message écrit par l'un n'apparaît chez l'autre qu'à son redémarrage (#13).
   Le code sait déjà tenir un verrou consultatif Postgres sur une connexion à part
   (`server/src/admin/controls.ts:634-638`, `server/src/audit-retention.ts:69-73`).
5. **Le chart Helm est celui d'OpenBot, avec Intelligence.** Dans `charts/openbot/` :
   - nom `openbot`, « Run OpenBot on any Kubernetes cluster », page d'accueil, sources et
     mainteneur CopilotKit (`Chart.yaml:2-3`, `:10-19`) ;
   - sous-chart Intelligence tiré de `oci://ghcr.io/copilotkit/charts`, actif par défaut
     (`Chart.yaml:33-44`, `values.yaml:877-878`), Learning compris (`values.yaml:899-900`) ;
   - le rendu échoue sans licence CopilotKit (`templates/validation.yaml:105-107`) et, Intelligence
     intégrée coupée, sans l'adresse d'une Intelligence externe (`:116-117`) : aucune installation
     n'est possible sans CopilotKit ;
   - le serveur reçoit `INTELLIGENCE_*`, `INTELLIGENCE_GATEWAY_PROXY` et `COPILOTKIT_LICENSE_TOKEN`
     (`templates/_helpers.tpl:554-580`), qu'il ne lit plus et nomme au démarrage
     (`intelligence-variables-ignored`, `server/src/index.ts:354`).
     `INTELLIGENCE_GATEWAY_PROXY` renvoie à `server/src/intelligence-gateway-proxy.ts`, supprimé ;
   - quand `config.learning.setup` nomme un identifiant (`templates/learning/setup-job.yaml:1-4`),
     le Job `learning-setup` lance `src/learning/ensure-container.ts`, supprimé (`:70`) ;
   - le README, en anglais, dit « OpenBot needs CopilotKit Intelligence » et demande une licence
     CopilotKit et une clé OpenAI (`README.md:6`, `:23-24`). Quatre des six jeux de valeurs de la CI
     visent `api.intelligence.copilotkit.ai` (`ci/aks-values.yaml:5`, `ci/eks-values.yaml:21`,
     `ci/eks-sandbox-values.yaml:23`, `ci/gke-values.yaml:5`) ;
   - seule l'image a pris le nom d'Escouade (`values.yaml:14-18`), et aucun workflow ne la publie.

   La CI fait vivre ce chart : `contrôles` tire le sous-chart de `ghcr.io/copilotkit`
   (`helm dependency build`, `.github/workflows/ci.yml:133`), rend six cibles et exige le refus
   « no Intelligence at all » (`:229-230`) ; la suite de tests le tire aussi (`ci.yml:312`,
   `tests-a-la-demande.yml:119`) et le rend (`tests/chart-*.test.ts`,
   `tests/promote-kubernetes*.test.ts`).

   La documentation prévient à moitié : `docs/deployment.md:7-10` et `docs/TELEMETRY.md:61-63`
   disent le sous-chart « à retirer (#105) », sans dire que l'installation échoue sans licence. Le
   guide annonce un chart « À venir » (`docs/guide/administrateurs.md:192-193`), et
   `docs/README.md:24` renvoie au README d'origine.
6. **Le déploiement de la v1 n'utilise pas le chart.** Il tourne sous Docker Compose, sans Kubernetes,
   avec un seul serveur Escouade (#19 ; la configuration d'une instance vit dans son dépôt privé). La v1 n'a donc
   pas besoin du chart.
   - Un seul serveur y tourne par base, y compris pendant un déploiement (Compose arrête l'ancien
     conteneur avant de lancer le nouveau), une migration, une routine ou une vérification des
     sauvegardes, qui démarre sa propre base jetable (relu par le pilotage le 5 décembre 2026). Le
     verrou de l'issue 2 ne la gênerait donc pas, et il n'y a rien à migrer.
   - Elle a, en revanche, le store borné du point 2 (question 2).
7. **Ce que couvrent les issues ouvertes.**
   - [#105](https://github.com/wevalue-consulting/escouade/issues/105) retire du chart Intelligence et
     Learning : sous-chart, `templates/intelligence/`, Job Learning, variables, validations, valeurs
     de la CI, `tests/chart-bundled-intelligence.test.ts`, mentions de `docs/TELEMETRY.md` et
     `docs/deployment.md`. Elle ne dit rien du nom du chart, de son mainteneur ni du nombre de
     réplicas.
   - [#13](https://github.com/wevalue-consulting/escouade/issues/13) rend les conversations partagées
     entre réplicas : store partagé ou affinité, flux d'un run, verrou en base, mémoire bornée avec
     chargement à la demande. Félix l'a renvoyée à plus tard, sans code. Elle note qu'il faut d'ici
     là un seul réplica et corriger `docs/deployment.md`, sans le faire.
   - [#19](https://github.com/wevalue-consulting/escouade/issues/19) installe la première instance.

## Ce qu'on ajoute

1. **Une conversation évincée se relit en base** (issue 1, v1, question 2).
   - Une conversation absente de la mémoire est chargée depuis `local_threads` et
     `local_thread_runs` avant d'être servie : route des messages, reprise du flux, `/api/threads`,
     nouveau run du navigateur, lectures des tours du serveur (point 1 de « Ce qui existe déjà »).
   - Son propriétaire vient de la base, pas de la mémoire : il reste connu après les 24 heures du
     runtime.
   - Un run qui démarre sur une conversation évincée n'écrit jamais dans `local_threads.messages` un
     historique plus court que celui de la base.
   - Le démarrage ne relit plus tout l'historique : il charge au plus les conversations les plus
     récentes que les bornes admettent, ou aucune. Le reste vient à la demande.
   - Les bornes sont celles du runtime, écrites dans `server/src/index.ts` et dans
     `docs/deployment.md` : 1 000 conversations, 100 runs par conversation, 512 Mo. Pas de nouvelle
     variable.
   - Chaque éviction est journalisée par Escouade, en français : la conversation, le nombre de
     conversations en mémoire, la borne atteinte. Le message du runtime, qui renvoie à Intelligence,
     n'est plus le seul signal.
   - Cette issue prend à #13 le chargement à la demande et la mémoire bornée, sur un seul serveur.
     #13 garde le partage entre réplicas. Le corps de #13 ne le dit pas encore : il est à mettre à
     jour.
   - En deux temps (question 2). D'abord un test d'intégration prouve, ou non, qu'un nouveau message
     sur une conversation évincée raccourcit son historique en base (taille S) ; en même temps, le
     pilotage suit le nombre de conversations d'une instance en service (`select count(*) from local_threads`).
     Ensuite la correction : tout de suite si le test prouve la perte, sinon avant 700
     conversations, sous la borne de 1 000.
   - Une conversation de plus de 100 tours : la borne de 100 runs par conversation retire de la
     mémoire les plus anciens. D'après le code du runtime, les messages gardés en base viennent des
     messages de l'agent, pas des runs gardés : ils ne seraient donc pas raccourcis. La reprise du
     flux, elle, relit les runs gardés. Ce n'est pas encore prouvé : le « Terminé quand » le teste.
2. **Un seul réplica, dit et tenu** (issue 2).
   - Au démarrage, le serveur prend un verrou d'instance dans Postgres : un verrou consultatif de
     session, sur une connexion qu'il garde ouverte, comme `server/src/audit-retention.ts`. Si le
     verrou est pris, il refuse de démarrer : « Un autre serveur Escouade tourne déjà sur cette base.
     Escouade ne prend en charge qu'un seul serveur par base (#13) : arrêtez l'autre, puis relancez
     celui-ci. »
   - Les scripts (`server/scripts/migrate.ts`, `fire-routines.ts`, `cull-staged-attachments.ts`) et
     le planificateur (`worker/`) ne prennent pas ce verrou : ils tournent à côté du serveur.
   - Docker Compose arrête l'ancien conteneur avant de lancer le nouveau : une mise à jour passe
     sans rien changer.
   - `docs/deployment.md` (introduction, sections Réplicas et Plateformes) et
     `docs/architecture.md:35` disent un seul réplica et renvoient à #13. Le guide de
     l'administrateur cite le refus. Cette correction de la documentation (« plusieurs réplicas »,
     `docs/deployment.md:128-134`) peut venir tôt, avant le verrou, dans une PR de documentation
     seule : un RSSI la lit.
   - La clé du verrou d'instance diffère des verrous consultatifs déjà pris
     (`server/src/admin/controls.ts:634-638`, `server/src/audit-retention.ts:69-73`).
   - Si Postgres redémarre, la connexion du verrou tombe : le serveur reprend son verrou ou
     s'arrête. À aucun moment deux serveurs ne tournent.
   - #13 remplacera ce verrou quand elle sera livrée.
3. **Le chart retiré** (issue 3, reprend #105, question 1).
   - Le chart est retiré du dépôt. Partent `charts/openbot/`, les tests et
     scripts qui ne servent qu'à lui (l'issue les recense : `tests/chart-*.test.ts`,
     `scripts/check-rendered-chart.ts`, `scripts/chart-reuse-values.ts`,
     `scripts/check-new-values-keys.ts`, ce qui touche Kubernetes dans `scripts/promote-kubernetes.ts`
     et ses tests), et les étapes Helm de `ci.yml` et de `tests-a-la-demande.yml`.
   - La documentation dit : « Kubernetes n'est pas pris en charge aujourd'hui. Escouade se déploie en
     un conteneur, seul ou avec sa base à côté, avec un seul serveur. » Pages : `docs/deployment.md`,
     `docs/README.md`, `docs/TELEMETRY.md`, `docs/guide/administrateurs.md:192-193`, et le plan
     (`plan-retrait-intelligence.md:165`, « la cible est un serveur Kubernetes »).
   - Le chart reste dans l'historique du dépôt et dans OpenBot v1.0.3 : l'issue 4 en repartirait.
   - Si une administration demande Kubernetes, l'issue 4 est créée et repart de l'historique.
4. **Un chart `escouade` pris en charge** (issue 4, créée seulement si une administration demande
   Kubernetes ; question 1).
   - Nom `escouade`, mainteneur WeValue Consulting, page d'accueil et sources du dépôt d'Escouade,
     mots-clés sans `copilotkit`. Les noms d'objets `openbot-*` et les modèles `openbot.*` suivent.
     Ce renommage relève de cette spec, pas de la spec 10 (question 3).
   - Un seul réplica : `replicaCount: 1`, stratégie `Recreate`, `replicaCount` supérieur à 1 et
     autoscaling refusés au rendu tant que #13 n'est pas livrée.
   - Valeurs par défaut du profil souverain (`.env.souverain.example`) : Albert, ProConnect.
   - Cibles de la CI ramenées à celles du pilote : un cluster sans service de cloud, et l'hébergeur
     de la première administration. Une installation testée sur un cluster local (kind).
   - README en français ; une section « Installer sur Kubernetes » dans le guide de
     l'administrateur, qui dit comment construire et pousser l'image (aucun workflow ne la publie).

## Autres voies écartées

1. **Réparer le chart maintenant, sans savoir si le pilote le veut.** Écartée (question 1,
   option C) : #105 seule touche le sous-chart, les validations, les modèles, les valeurs, six jeux
   de valeurs de CI et un test, pour un chart que personne n'installe.
2. **Marquer le chart « non pris en charge » sans le retirer.** Écartée (question 1, option B) : il
   faudrait quand même faire #105, sinon le dépôt installe toujours Intelligence par défaut et la CI
   le télécharge à chaque push. Un chart que la CI garde vert sans que personne l'installe se
   dégrade sans bruit.
3. **Relever les bornes du store à l'infini.** Écartée : la mémoire du processus et le démarrage
   grandiraient avec tout l'historique, et un run sur une conversation évincée pourrait toujours
   raccourcir son historique en base.
4. **Ne rien changer au démarrage** (garder `hydrate()` tel quel, avec la lecture à la demande).
   Écartée : le démarrage resterait proportionnel à tout l'historique.
5. **Plusieurs réplicas tout de suite, par affinité de session.** Écartée ici : c'est une voie de
   #13, renvoyée à plus tard.
6. **Dire « un seul réplica » sans le faire respecter.** Écartée : deux `docker run` sur la même
   base, ou un `--scale`, ne se voient pas. Ils donnent des conversations qui divergent, sans
   message.
7. **Un verrou d'instance par fichier ou par variable.** Écartée : deux serveurs sur deux machines
   ne partagent que la base.

## Risques et mesures

| Risque | Mesure |
|---|---|
| La lecture à la demande sert une conversation à une autre personne. | Le propriétaire vient de `local_threads.owner_id`, test à l'appui, y compris plus de 24 heures après l'éviction. |
| Ouvrir une vieille conversation devient lent. | Lecture par les index existants (`local_threads` par clé, `local_thread_runs_thread_created_idx`, `server/src/db/schema/threads.ts:24-58`), mesurée dans l'issue. |
| Le verrou d'instance ne tient pas derrière un répartiteur de connexions en mode transaction (PgBouncer). | `docs/deployment.md` demande pour le serveur une connexion directe ou en mode session. |
| Un serveur arrêté brutalement garde le verrou. | Un verrou de session tombe avec sa connexion ; au pire, au délai de détection d'une connexion morte, que le guide donne. |
| Sur Kubernetes, la mise à jour progressive lance le nouveau pod avant d'arrêter l'ancien, qui tient le verrou. | Stratégie `Recreate` dans le chart (issue 4). |
| Des tests lancent deux serveurs en même temps sur la même base. | L'issue 2 les recense. Aucun n'est mis de côté : ils prennent une base chacun ou se suivent. `server-sans-intelligence.integration.test.ts` arrête déjà le premier avant le second. |
| Le chart est retiré alors que la première administration veut Kubernetes, ou un poste isolé par agent (mode `sandbox` du chart). | Le chart reste dans l'historique ; l'issue 4 en repartirait si une administration le demande (question 1). |
| Une instance en service atteint la borne plus tôt que prévu : consultations de la spec 01, canaux de groupe. | Issue 1 en v1, en deux temps (question 2) : le test d'abord ; la correction tout de suite si le test prouve la perte, sinon avant 700 conversations, compte suivi par le pilotage. Ensuite, l'éviction journalisée. |
| Postgres redémarre et le verrou d'instance tombe avec sa connexion. | Le serveur reprend son verrou ou s'arrête, test à l'appui. |

## Questions ouvertes

1. **Kubernetes est-il dans le périmètre du pilote administration ?** (#170, décision 6 : « renvoyée
   au pilote »)
   **Tranché le 5 décembre 2026 par Félix et Yacine** : option A. Le chart est retiré (issue 3,
   #105). On le reprend de l'historique si une administration le demande : l'issue 4 n'est créée
   qu'alors. Le pilote se déploie en un conteneur, seul ou avec sa base à côté, avec un seul
   serveur. Le retrait touche `.github/`, une zone sensible : Félix a donné son go le même jour.
   Écartées : le chart gardé, réparé par #105 et dit non pris en charge (B) ; Kubernetes pris en
   charge au pilote, #105 puis l'issue 4 (C).

   Ce qu'on savait : le déploiement de la v1 tourne sous Docker Compose ; aucune administration pilote
   n'a dit son hébergement ; le plan vise « un serveur Kubernetes en hébergement qualifié »
   (`plan-retrait-intelligence.md:165`) et le guide l'annonce « À venir »
   (`administrateurs.md:192-193`) ; Kubernetes est la seule forme documentée qui donne un poste
   isolé par personne sans monter la socket Docker, qu'exige le superviseur
   (`docs/deployment.md:51-55`, `:133` ; le chart le fait en `computers.mode: sandbox`,
   `charts/openbot/values.yaml:382-383`). La décision vaut tant que la première administration ne
   demande pas Kubernetes, ou que son homologation n'exige pas un poste isolé par agent. La CI ne
   téléchargera plus le sous-chart d'Intelligence depuis `ghcr.io/copilotkit` à chaque `contrôles`
   (`ci.yml:133`), ni dans la suite (`ci.yml:312`, `tests-a-la-demande.yml:119`) : elle y gagne des
   minutes.
2. **La conversation évincée entre-t-elle en v1 ?**
   **Tranché le 5 décembre 2026 par Félix et Yacine** : oui, en deux temps (« Ce qu'on ajoute »,
   §1), pendant les premières semaines des Valuers : d'abord le test qui prouve, ou non, qu'un
   nouveau message raccourcit l'historique en base ; ensuite la correction, tout de suite si le test
   prouve la perte, sinon avant 700 conversations. Le risque est une perte de données, mais
   seulement au-delà de la borne. Une instance à un seul serveur est celle où le défaut se
   produit : la borne de 1 000 conversations vaut pour tout le processus, toutes les personnes, fils de
   sous-agents et de consultations compris, et chaque déploiement redémarre le serveur, qui ne relit
   que les 1 000 plus récentes. Le pilotage suit le compte par `select count(*) from local_threads`.
   Écartées : la correction d'un seul coup en v1 (taille M à L), et tout au pilote.
3. **Le renommage du chart relève-t-il de la spec 10 ou de la spec 12 ?**
   **Tranché par le pilotage le 5 décembre 2026.** De la spec 12, issue 4. Il dépend de la question
   1 : le chart retiré, il n'y a rien à renommer tant que l'issue 4 n'est pas créée. La spec 10
   renvoie ici pour le chart.

## Terminé quand

Issue 1 (v1, en deux temps) :

- Étape 1 : un test d'intégration, bornes réduites, prouve ou infirme qu'un nouveau message sur une
  conversation évincée raccourcit son historique en base. Son résultat est écrit dans l'issue.
- Test d'intégration, bornes réduites à deux conversations : la première, évincée, est servie
  entière par la route des messages et par `/api/threads` ; un nouveau message y laisse en base tout
  l'historique, plus le nouveau tour ; une reprise après validation y lit tout l'historique.
- Test : après un redémarrage avec plus de conversations en base que la borne, la plus ancienne est
  servie à son propriétaire, et à lui seul, y compris plus de 24 heures après son éviction.
- Test : chaque éviction écrit sa ligne de journal en français.
- Test : avec trois conversations en base et une borne de deux, le démarrage lit au plus deux
  conversations et leurs runs (le test compte les lignes lues).
- Test : une conversation de plus de 100 tours garde tout son historique en base et à l'écran.
- `docs/deployment.md` donne les bornes. `docs/guide/agents.md` (« Retrouver ses conversations »)
  reste vrai, et `docs/guide/administrateurs.md` dit ce qui se passe à la borne.

Issue 2 :

- Test d'intégration : un second serveur sur la même base refuse de démarrer avec le message prévu ;
  le premier continue de répondre ; le premier arrêté, un nouveau démarre.
- Test : Postgres redémarre ; le serveur reprend son verrou ou s'arrête. À aucun moment deux
  serveurs ne tournent.
- Test : la clé du verrou diffère de celles de `admin/controls.ts:634-638` et de
  `audit-retention.ts:69-73`.
- `docs/deployment.md` (introduction, Réplicas, Plateformes) et `docs/architecture.md` disent un
  seul réplica et renvoient à #13 ; `docs/guide/administrateurs.md` cite le refus.

Issue 3 (question 1, option A) :

- `git ls-files charts` ne renvoie rien ; aucun workflow n'appelle `helm` ; `contrôles` et `tests`
  sont verts.
- `git grep -n "ghcr.io/copilotkit" -- .github docs/deployment.md docs/TELEMETRY.md docs/guide` ne
  renvoie rien.
- `docs/deployment.md`, `docs/README.md`, `docs/TELEMETRY.md`, `docs/guide/administrateurs.md` et le
  plan disent Kubernetes non pris en charge, sans renvoi au chart.

Issue 4, si elle est créée :

- `helm template` de chaque jeu de valeurs de la CI ne rend ni `copilotkit`, ni Intelligence, ni
  Learning, test à l'appui.
- Le rendu par défaut a un réplica et la stratégie `Recreate` ; deux réplicas ou l'autoscaling sont
  refusés au rendu, test à l'appui.
- Une installation sur un cluster local répond sur `/api/capabilities` et fait tourner une
  conversation, test à l'appui.
- README du chart en français ; section « Installer sur Kubernetes » du guide de l'administrateur.

## Découpage en issues

Toutes dans le dépôt `escouade`. Chacune met à jour sa page du guide (`docs/guide/`) dans le même
commit. Ordre avec les specs 10 et 11 : voir la spec 10, « Découpage en issues ». L'étape 1 de
l'issue 1 peut partir tout de suite.

1. Une conversation évincée de la mémoire se relit en base, en deux temps : d'abord le test de la
   perte d'historique ; ensuite lecture à la demande, propriétaire lu en base, historique jamais
   raccourci, démarrage sans relecture complète, éviction journalisée, bornes écrites (v1, pendant
   les premières semaines des Valuers, question 2 ; hors lot). Taille S pour le test, M à L pour la
   correction. Pas de zone sensible si le travail reste dans `server/src/runtime/` et
   `server/src/index.ts` ; une migration (un index, par exemple) la ferait passer en zone sensible,
   et demanderait, sur l'instance, une sauvegarde et le go de Félix. Prérequis : aucun. Prend à #13
   le chargement à la demande et la mémoire bornée : le corps de #13 est à mettre à jour. #202
   pourrait ajouter un index sur les mêmes tables : se coordonner. Guide : `docs/guide/agents.md` et
   `docs/guide/administrateurs.md`. [#190](https://github.com/wevalue-consulting/escouade/issues/190).
2. Un seul réplica, dit et tenu : verrou d'instance dans Postgres, refus d'un second serveur,
   `docs/deployment.md` et `docs/architecture.md` corrigés (pilote administration ; hors lot).
   Taille S à M. Pas de zone sensible. Prérequis : aucun. Reprend la correction de
   `docs/deployment.md` que #13 laisse en attente ; cette correction peut venir tôt, dans une PR de
   documentation seule. Sur une instance à un seul serveur, rien à migrer. Guide :
   `docs/guide/administrateurs.md`. [#198](https://github.com/wevalue-consulting/escouade/issues/198).
3. Le chart retiré (question 1, option A ; pilote administration ; nettoyage Intelligence). Zone
   sensible : `.github/` (étapes Helm de `ci.yml` et `tests-a-la-demande.yml`) ; Félix a donné son
   go le 5 décembre 2026, la revue d'agent reste due. Prérequis : aucun. Reprend
   [#105](https://github.com/wevalue-consulting/escouade/issues/105), sans nouvelle issue : le titre
   et le « À faire » de #105, qui décrivent le chart débarrassé d'Intelligence, sont à réécrire pour
   le retrait. Guide : `docs/guide/administrateurs.md`.
4. Un chart `escouade` pris en charge : nom, mainteneur, un seul réplica, profil souverain, README
   en français, installation testée (pilote administration ; nettoyage Intelligence), créée
   seulement si une administration demande Kubernetes (question 1). Zone sensible : `.github/`
   (cibles de la CI). Prérequis : le chart repris de l'historique, débarrassé d'Intelligence et de
   Learning (ce que #105 décrivait), issue 2. Guide : `docs/guide/administrateurs.md`,
   section « Installer sur Kubernetes ». Pas encore créée.
