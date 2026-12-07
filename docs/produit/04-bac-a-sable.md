<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 04 · Un bac à sable public

Statut : en revue. Version d'origine validée par Yacine le 4 décembre 2026, reprise le même jour
selon les arbitrages de Félix ([#68](https://github.com/wevalue-consulting/escouade/issues/68)) et
les deux revues Elephant-Goldfish, puis selon le retour de Félix sur la
[PR 72](https://github.com/wevalue-consulting/escouade/pull/72) (bloquants 2 et 3, points majeurs et
mineurs de la spec 04).

Étape : v1. Lot : hors lot.

## Pourquoi

Le visiteur du site d'Escouade doit pouvoir essayer tout de suite, sans rendez-vous ni compte
nominatif. Une instance ouverte au public, le bac à sable public, le permet, à condition qu'un inconnu
ne puisse ni s'en servir contre l'exploitant ou contre d'autres, ni lire ce qu'un autre visiteur a
fait, ni dépasser le budget.

## Objectifs et non-objectifs

Objectifs :

- Un visiteur essaie une équipe de collègues IA sur des données fictives, sans donner d'e-mail.
- Son compte et ses données disparaissent au plus tard 25 heures après la création.
- Le coût du bac à sable public est borné, par visiteur et en tout.

Non-objectifs :

- L'ordinateur du collègue IA (navigateur, shell) : coupé en mode bac à sable.
- Les applications réelles d'un visiteur (messagerie, Microsoft 365, Notion, Docs).
- Un modèle hors d'Albert et de Mistral (arbitrage de Félix,
  [#68](https://github.com/wevalue-consulting/escouade/issues/68)).
- Garder quoi que ce soit d'un visiteur au-delà des durées annoncées (« Ce qui est affiché »).
- Un administrateur parmi les visiteurs.
- Régler le bac à sable public depuis l'interface : son administrateur n'y lit que le registre et n'y
  retire que des comptes (point 3).

## Vocabulaire

- **Compte jetable** : le compte d'un visiteur, sans e-mail réel, qui vit 24 heures (point 4).
- **Compte actif** : un compte jetable non expiré qui a fait une requête authentifiée dans les
  30 dernières minutes. Un compte créé puis laissé de côté cesse d'être actif au bout de 30 minutes :
  des comptes créés en nombre dans la journée ne remplissent pas le bac à sable public pour 24 heures.
- **Point d'application** : l'un des trois endroits du code où le mode bac à sable applique sa liste
  blanche : le filtre HTTP du bac à sable, le filtre des outils, le registre des tâches de démarrage
  (point 2).
- **Point d'admission d'un tour** : l'un des deux endroits où un tour est admis avant de commencer
  (spec 01, point 5) : `governRun` (`server/src/admin/gate.ts:217`) pour un tour lancé depuis le
  navigateur, `server/src/agents/turn-admission.ts` pour les autres.
- **Organisation Grist du bac à sable public** : une organisation Grist (un « site d'équipe »),
  réservée au bac à sable public, avec un seul espace de travail (workspace) qui contient le document
  modèle et les copies.

## Ce qui existe déjà

- **L'ordinateur du collègue IA** : un navigateur et un shell bash (`server/src/computer/headless-tools.ts`),
  qui peut tourner en root (`docs/architecture.md`). Sa sortie réseau se règle par une liste blanche
  (`allowlist_only`) ou se ferme (`deny_all`, `agent-computer/src/egress.ts`). Le filtre passe par un
  proxy : une socket brute qui l'ignore n'est pas arrêtée (`docs/configuration.md`). Les ordinateurs
  peuvent tourner sous gVisor (`COMPUTER_RUNTIME=runsc`).
- **L'identité.** Le serveur pose trois refus de démarrage :
  - Better Auth réglé (`BETTER_AUTH_SECRET` ou `BETTER_AUTH_URL`) sans fournisseur d'identité
    (`server/src/config.ts:1058-1064`) ;
  - une connexion configurée sans aucune adresse dans `INITIAL_ADMIN_EMAILS`, seul moyen de nommer un
    administrateur (`config.ts:1084-1092`) ;
  - ni fournisseur d'identité ni mode un seul administrateur (`OPENBOT_SINGLE_USER`), où chaque
    personne qui arrive est administrateur (`server/src/auth/dev-actor.ts:84`).

  Deux crochets de Better Auth contrôlent chaque compte créé et chaque session ouverte (domaine
  admis, accès retiré : `server/src/auth/index.ts:461` et `:522`). Un compte a un e-mail unique et
  non nul (`users.email`, `server/src/db/schema/core.ts`). Better Auth (`^1.7.1`,
  `server/package.json`) propose un greffon `anonymous` qui crée un compte avec une adresse générée ;
  il n'est pas utilisé aujourd'hui.
- **D'autres fonctions qui sortent du déploiement ou agissent sans la personne** que l'ordinateur :
  les applications (serveurs MCP), les agents externes branchés par adresse, les routines et les
  points de suivi, les notifications, la téléphonie, la dictée et la voix. La liste s'allonge à
  chaque version.
- **Les interrupteurs de capacités** sont treize (`server/src/admin/capabilities.ts:20-34`). Aucun ne
  coupe les applications MCP en général, les agents externes, les routines, les notifications, la
  téléphonie, la dictée ni la voix : `proactive` ne coupe que les points de suivi, `ownerApps` que le
  don de ses propres applications à ses collègues. Le contrôle HTTP des capacités les vérifie pour ce
  qui vient du navigateur. Pour un tour sans navigateur, `headlessTurnRefusal` ne vérifie que
  `useBots` et la liste des modèles (`server/src/admin/controls.ts:1145-1160`). L'édition
  personnelle les fixe par un profil (`PERSONAL_CAPABILITIES`, `server/src/edition.ts`).
- **Le contrôle HTTP des capacités** (`createEnterpriseGate`, `server/src/admin/gate.ts`) laisse
  passer toute requête qu'aucune de ses règles ne nomme (`gate.ts:4-5`). Il est monté à
  `server/src/app.ts:781`, après la connexion (`/api/auth/*`, `app.ts:681`) et la description des
  capacités (`/api/capabilities`, `app.ts:595`), qui ne passent donc pas par lui. Il refuse « Toujours
  ici » (`allow_always`) sur une validation quand `customRules` est coupée (`gate.ts:111-115`).
- **Les outils d'un collègue** sont choisis à chaque tour, au moment où il est construit :
  `restrictToolsForRun` et `restrictCoordinationForRun` (`server/src/index.ts:2344` et `:2373`). Un
  tour lancé depuis le navigateur a au plus 8 pas d'outils (`TOOL_STEPS`, `server/src/copilot.ts:947`),
  un tour sans personne jusqu'à 48 (`UNATTENDED_STEPS`, `toolkit/src/copilotkit/last-step.ts:77`).
  Une réponse lance au plus 5 sous-agents (`SUBAGENTS_PER_ANSWER`, `shared/subagent.ts:14`, option
  `perAnswer` de `server/src/agents/subagent.ts:128`).
- **Les tâches de démarrage** n'ont pas de registre : une vingtaine de minuteries (`repeatAfterEach`,
  `setInterval`) sont lancées une à une dans `server/src/index.ts`, trois autres dans
  `server/src/admin/controls.ts:746-748`.
- **Des appels au modèle hors de tout tour** : les titres de conversation, écrits par la tâche des
  résumés (`server/src/channels/titler.ts`, lancée à `server/src/index.ts:3048-3056`) ; les suggestions
  (`…/agent/<id>/suggest`, `gate.ts:44-50`) ; le routage (`/api/route`), qui demande l'intention à un
  modèle.
- **Le paquet de l'instance** livre des collègues et des compétences, mais refuse d'accorder un droit
  d'application (`server/src/tenant-package.ts`) : il faut aujourd'hui un administrateur pour
  brancher une application et en accorder les outils.
- **Les conversations** sont dans Postgres par défaut (`THREAD_STORE=postgres`) ; l'autre mode les
  confie à CopilotKit Intelligence, un service de l'amont que la v1 retire
  ([#9](https://github.com/wevalue-consulting/escouade/issues/9), point 3 de
  [`docs/v1.md`](../v1.md)). Le bac à sable public vient après : aucune conversation n'y est tenue
  hors de Postgres. Une conversation est une ligne de `channels` ; ses fils sont dans `local_threads`.
- **Les pièces jointes** sont dans Postgres (`attachments`, `server/src/db/schema/core.ts:547`),
  supprimées avec leur conversation ou avec leur auteur. Plafonds actuels : 8 par message, 8 Mo pour
  une image ou un PDF, 1 Mo pour un fichier texte (`shared/attachments.ts:10`, `:32`, `:66`, `:159`).
- **La suppression d'un compte** n'existe pas : `revoke` (`server/src/people/store.ts:298`) refuse la
  connexion suivante et ferme les sessions, sans rien supprimer. La plupart des tables qui nomment un
  compte le suppriment avec lui (`ON DELETE CASCADE`), pas toutes : une conversation (`channels`) n'a
  pas de lien vers son auteur, seulement ses adhésions (`channel_memberships`) ; un fil
  (`local_threads.owner_id`, `server/src/db/schema/threads.ts:28`) et l'usage des modèles
  (`model_usage.user_id`, `server/src/db/schema/admin.ts:147`) gardent l'identifiant sans clé
  étrangère.
- **L'adresse du client** n'est dérivée nulle part. Seule la route `/release` lit l'adresse de la
  connexion (`server/src/release-status.ts:55`), pour vérifier qu'elle vient de la machine elle-même.
- **Le registre** (`audit_events`) refuse toute suppression hors de sa durée de conservation
  (`AUDIT_RETENTION_DAYS`, migration 0007) : on ne peut pas en retirer les entrées d'un seul compte.
- **La liste blanche des modèles** par la configuration (`MODEL_ALLOWLIST`,
  [#49](https://github.com/wevalue-consulting/escouade/pull/49)).
- **L'usage des modèles** est additionné pas à pas (`toolkit/src/copilotkit/last-step.ts`), mais rien
  ne compte les jetons aujourd'hui : c'est l'objet de
  [#69](https://github.com/wevalue-consulting/escouade/issues/69). Chaque appel de `/chat/completions`
  passe par une enveloppe de `fetch` (`server/src/chat-completions-content.ts:479`). Personne n'a
  vérifié qu'Albert et Mistral rendent l'usage d'une réponse en flux.

## Ce qu'on ajoute

### 1. Une instance à part

Le bac à sable public a son adresse propre et n'est jamais l'instance WeValue : sa base, ses secrets
et ses clés de modèle sont séparés. WeValue l'opère : sa configuration et son paquet vivent donc dans
le dépôt privé `escouade-wevalue`. Le dépôt d'Escouade ne reçoit que le mode bac à sable, générique,
décrit ci-dessous. Sa configuration change par un redéploiement, jamais depuis l'interface.

### 2. Le mode bac à sable : une liste blanche

Un réglage du déploiement, `PUBLIC_SANDBOX=true`, active le mode bac à sable. Le mode est une liste
blanche, appliquée en trois points d'application : les routes HTTP, les outils, les tâches de
démarrage. Ce qu'aucun tableau ci-dessous n'autorise est refusé, y compris ce qu'ajoute une version
future. Un test énumère les routes, les outils intégrés et les tâches de démarrage, et échoue sur
toute entrée qu'aucun tableau ne classe. Une route, un outil ou une tâche dont le bac à sable a
besoin et qu'un tableau refuse se classe par une mise à jour de cette spec, pas dans le code seul.

Le mode fixe aussi les interrupteurs de capacités par un profil, comme l'édition personnelle :
`useBots` seul est ouvert, les douze autres sont coupés, dont `savedLoginGrants` (les connexions sans redemander, spec 13). Ce profil ne suffit pas (« Ce qui existe
déjà ») : c'est la liste blanche qui coupe.

#### Les routes `/api`

Point d'application : un filtre du bac à sable, monté sur `/api/*` juste après la garde d'origine
(`server/src/app.ts:577`), donc avant toute route, `/api/auth/*` et `/api/capabilities` compris. En
mode bac à sable, il refuse par défaut : une requête qui ne correspond à aucune ligne « autorisé »
reçoit un 403 et le texte « Cette fonction n'est pas disponible dans le bac à sable public. » Hors du
mode, il laisse tout passer. Le contrôle HTTP des capacités reste en place derrière lui. Sous
`/api/copilotkit/`, le filtre compare les derniers segments du chemin, comme `gate.ts:44-50`, parce
que le routeur du runtime ne les ancre pas.

| Route | Décision | Pour qui | Pourquoi |
|---|---|---|---|
| `GET /api/bac-a-sable/etat` (nouvelle) | autorisé | sans session | La page « Essayer » dit si le bac à sable public est ouvert ou complet (point 8). |
| `GET /api/bac-a-sable/defi` (nouvelle) | autorisé | sans session | Le défi de la preuve de travail (point 4). |
| Création du compte jetable : `POST /api/auth/sign-in/anonymous`, ou `POST /api/bac-a-sable/compte` en repli (point 4) | autorisé | sans session, preuve de travail valide, dans les plafonds | Seul accès des visiteurs. |
| Connexion ProConnect : chemins de connexion et de retour du greffon `genericOAuth` (`server/src/auth/index.ts:247`), soit `/api/auth/sign-in/oauth2` et `/api/auth/oauth2/callback/*` sur la version installée | autorisé | tous | Seul accès de l'administrateur (point 3). |
| `GET /api/auth/get-session`, `POST /api/auth/sign-out` | autorisé | session | |
| Tout autre chemin sous `/api/auth/`, dont `sso/*` et `scim/*` | refusé | | Aucun fournisseur ni annuaire ne se branche à chaud. |
| `GET /api/capabilities` | autorisé | sans session | L'interface lit ce qui est ouvert. |
| `GET /api/me` | autorisé | session | |
| `/api/me/onboarding` | autorisé | session | Le parcours de première connexion de la spec 03 est montré au visiteur, sans l'étape Nom (décision de Yacine, mainteneur, le 4 décembre 2026). Ses étapes s'écrivent sur le compte jetable et partent avec lui à la purge. |
| `/api/me/profile` | refusé | | Le compte jetable n'a pas de profil : l'étape Nom est sautée. |
| `…/agent/<id>/run`, `…/agent/<id>/connect`, `GET /api/copilotkit/info`, `GET /api/copilotkit/threads/<id>/messages` | autorisé | session | Les tours, dans les plafonds du point 6. |
| `…/agent/<id>/suggest`, tout autre chemin sous `/api/copilotkit/` | refusé | | Une suggestion appelle le modèle hors d'un tour (point 6). |
| `/api/channels` : lister, créer, lire, renommer (`PUT …/title`), épingler, marquer lu, supprimer, événements | autorisé | session, ses conversations | Créer une conversation passe par le plafond de conversations (point 6). |
| `POST /api/channels/<id>/attachments`, `GET` et `DELETE /api/attachments/<id>` | autorisé | session, ses pièces jointes | Dans les plafonds de pièces jointes, vérifiés par le serveur (point 6). |
| `PUT /api/channels/<id>/model` | refusé | | Le modèle est fixé par la liste des modèles. |
| `/api/threads` | autorisé | session, ses fils | |
| `GET /api/agents` | autorisé | session | L'équipe livrée par le paquet. Toute écriture est refusée. |
| `GET /api/approvals`, `POST /api/approvals/<id>/decision` avec `allow_once`, `allow_conversation`, `deny` ou `handled` | autorisé | session, ses validations | Les cartes de validation des écritures Grist (spec 05). |
| `POST /api/approvals/<id>/decision` avec `allow_always` (« Toujours ici ») | refusé | | Il crée une règle durable, et `customRules` est coupée (`gate.ts:111-115`). La carte ne propose pas ce choix en mode bac à sable. |
| `/api/approvals/shared-use`, `/api/approvals/team/*` | refusé | | |
| `GET /api/admin/audit-events`, `GET /api/admin/people`, `POST /api/admin/people/<id>/access`, `GET /api/admin/status` | autorisé | administrateur | Lire le registre, retirer un compte (point 3). Leurs gardes vérifient déjà le rôle. |
| Tout autre chemin sous `/api/admin/` | refusé | administrateur compris | La configuration change par un redéploiement. |
| `/api/telemetry`, `/api/audio`, `/api/voice`, `/api/settings/*`, `/api/identity/*`, `/api/computers`, `/api/host-access`, `/api/route`, `/api/routines`, `/api/delivery/*`, `/api/recorder`, `/api/browser`, `/api/bots`, `/api/setup`, `/api/models`, `/api/groups`, `/api/team-bots`, `/api/sign-in-requests`, `/api/passwords`, `/api/proactive`, `/api/tasks`, `/api/memory`, `/api/responsibilities`, `/api/events/*`, `/api/components`, `/api/plugins`, `/api/agent-tools/call`, `/api/sandboxed` | refusé | | Hors du périmètre du bac à sable public. `/api/route` appelle en plus un modèle hors d'un tour. |
| Toute autre route `/api`, présente ou future | refusé | | Refus par défaut. |

#### Les outils intégrés

Point d'application : le filtre des outils, là où le collègue est construit pour un tour :
`restrictToolsForRun` et `restrictCoordinationForRun` (`server/src/index.ts:2344` et `:2373`). En
mode bac à sable, chacun ne garde que les noms autorisés, quelle que soit l'origine du tour
(navigateur, sous-agent, consultation). Un appel à un outil hors de la liste est aussi refusé à
l'exécution, et `POST /api/agent-tools/call` est refusé par le filtre HTTP. Le test d'énumération
construit un collègue avec toutes les fonctions ouvertes, hors du mode, et échoue sur tout nom
d'outil qu'aucune ligne ne classe ; un second test construit un collègue en mode bac à sable et
vérifie la liste exacte des noms offerts.

| Outil | Décision | Pourquoi |
|---|---|---|
| `run_subagent` (`shared/subagent.ts:11`) | autorisé | 2 par tour au plus, consultations comprises (point 6). |
| Consultation d'un collègue de l'équipe (spec 01, issue 3) | autorisé | Même compte que `run_subagent`. |
| Outils de l'application Grist en mode bac à sable (spec 05) : lire, ajouter, mettre à jour | autorisé | Sur le seul document du compte (point 5). |
| `ask_person` (`server/src/agents/escalation.ts:32`) | refusé | Il n'y a personne à qui demander. |
| `message_bot` (`server/src/agents/handoff-tool.ts:45`) | refusé | Relais coupés (point 2, refus de démarrer). |
| `offer_check_in` (`shared/check-in-offer.ts:6`) | refusé | Points de suivi. |
| `render_chart` (`server/src/delivery/opentag.ts:486`) | refusé | Il sert les canaux de livraison, coupés. |
| `web_search` (`server/src/plugins/searxng.ts:46`) | refusé | Sortie réseau. |
| `show_app_access` (`shared/connect-prompt.ts:85`) | refusé | Brancher une application. |
| `search_tools` (`shared/tool-search.ts:8`) | refusé | La liste est courte. |
| Outils de mémoire (serveur `memory`, `server/src/plugins/plugin-store/model.ts:1228`), `recall_personal_memory` (`server/src/proactive/restriction.ts:44`) | refusé | Rien n'est mémorisé d'un visiteur. |
| `create_routine` (`server/src/plugins/catalogue.ts:832`), `create_trigger` (`server/src/responsibilities/trigger-tools.ts:56`), outils d'objectifs et de réveil | refusé | Rien n'agit sans la personne. |
| `post_to_group` (`server/src/channels/group.ts:628`) | refusé | Pas de groupe. |
| `host_*` (`server/src/host-access/tools.ts`), outils de l'ordinateur (`server/src/computer/headless-tools.ts`) | refusé | Pas d'ordinateur. |
| `copilotkit_load_skill`, `copilotkit_read_skill_file` (`server/src/learning/remote.ts:19-20`) | refusé | Viennent d'Intelligence, retiré. |
| Outils de toute autre application ou connecteur (MCP, Composio, agents externes) | refusé | Seule l'application Grist est offerte. |
| Tout autre outil, présent ou futur | refusé | Refus par défaut. |

#### Les tâches de démarrage

Point d'application : un registre des tâches de démarrage, à créer. Chaque minuterie lancée au
démarrage (`server/src/index.ts`, `server/src/admin/controls.ts`) y est déclarée par un nom et ne
démarre que par lui. En mode bac à sable, le registre ne démarre que les tâches autorisées. Le test
d'énumération compare les noms déclarés à ce tableau, et échoue sur une minuterie lancée hors du
registre.

| Tâche | Où | Décision | Pourquoi |
|---|---|---|---|
| Conservation du registre, des captures et du suivi (`startRetentionSweeps`) | `index.ts:1058` | autorisée | Le registre ne vit que sa durée (question 3). |
| Garde des tours bloqués (`createStallGuard`) | `index.ts:1646` | autorisée | |
| Catalogue des modèles (`modelCatalogue.start`) | `index.ts:1738` | autorisée | Lit la liste des modèles du fournisseur, sans jetons. |
| Expiration des validations (`approvalSweep`) | `index.ts:2651` | autorisée | |
| Nettoyage des relais par âge (`createHandoffRunner`, `reaper`) | `index.ts:3005` | autorisée | Locale. |
| Rafraîchissement des contrôles | `controls.ts:746` | autorisée | |
| Surveillance des pauses (`startWatcher`) | `server/src/agents/lifecycle.ts:189` | autorisée | Locale. |
| Purge (point 7) | nouvelle | autorisée | |
| Validation automatique de l'édition personnelle | `index.ts:1830-1837` | refusée | |
| Expiration des enregistrements (`recorderExpirySweep`) | `index.ts:1785` | refusée | Pas d'enregistreur. |
| Mémoire (`memorySweep`) | `index.ts:1912` | refusée | |
| Responsabilités, tâches, points de suivi, réveils (`responsibilitySweep`, `taskSweep`, `proactiveSweep`, `wakeUpSweep`, `wakeUpReaper`) | `index.ts:2511`, `:2776`, `:2834`, `:2887`, `:2902` | refusées | Rien n'agit sans la personne. |
| Livraison entrante, sortante, accusés de réception | `index.ts:2906` | refusées | Aucune notification. |
| Groupes, réponses des personnes (`groupSweep`, `personResponseSweep`) | `index.ts:2922`, `:2936` | refusées | |
| Relais (`startHandoffDelivery`) | `index.ts:2980` | refusée | Relais coupés. |
| Résumés et titres des conversations | `index.ts:3048-3056` | refusée | Appelle le modèle hors d'un tour (point 6). |
| Politiques réseau, arrêt des ordinateurs inactifs | `controls.ts:747-748` | refusées | Pas d'ordinateur. |
| Attribution de l'apprentissage (`createLearningAutoAssign`) | `index.ts:479` | refusée | Intelligence. |
| Toute autre tâche, présente ou future | | refusée | Refus par défaut. |

#### Les refus de démarrer

En mode bac à sable, le serveur refuse de démarrer si la configuration contredit le mode, pour que
l'exploitant ne croie pas actif un réglage que le mode coupe :

- un ordinateur du collègue IA (sa sortie réseau est en plus fermée, `deny_all`) ;
- une autre application que Grist, un agent externe, une routine ou un point de suivi activé ;
- une notification, la téléphonie, la dictée ou la voix ;
- des relais entre collègues : `BOT_HANDOFF_MAX_DEPTH` ou `BOT_HANDOFF_MAX_PER_RUN` différent de 0
  (défauts 2 et 3 depuis la spec 16, `server/src/config.ts:516-517`) ;
- un fournisseur d'identité autre que ProConnect (Google, Microsoft, Okta), `SCIM_BEARER_TOKEN`, ou
  `OPENBOT_SINGLE_USER` ;
- une adresse de `INITIAL_ADMIN_EMAILS` sur le domaine des comptes jetables (point 4) ;
- dans la base, un compte dont l'adresse n'est ni sur le domaine des comptes jetables ni dans
  `INITIAL_ADMIN_EMAILS` (point 3) ;
- un modèle hors de la liste ;
- une durée de conservation du registre absente ou plus longue que celle de la question 3 ;
- un plafond du point 6 mal écrit, ou `PUBLIC_SANDBOX_TRUSTED_PROXY` mal écrit ;
- les adresses des mentions légales ou de l'information RGPD absentes (point 8).

### 3. L'accès : un administrateur, des visiteurs

Décision de Yacine, mainteneur, le 4 décembre 2026 : un administrateur de WeValue se connecte par
ProConnect. Il est le seul nommé dans `INITIAL_ADMIN_EMAILS` et le seul admis par ProConnect ; il lit
le registre et traite les abus. Les visiteurs entrent par un compte jetable anonyme, après une preuve
de travail. Les trois refus de démarrage du code sont satisfaits, pas contournés.

| Refus du code | En mode bac à sable |
|---|---|
| Better Auth sans fournisseur d'identité (`config.ts:1058-1064`) | ProConnect est configuré : le refus ne joue pas. |
| Connexion sans adresse dans `INITIAL_ADMIN_EMAILS` (`config.ts:1084-1092`) | La variable nomme l'administrateur, ou les administrateurs, de WeValue. |
| Ni fournisseur ni `OPENBOT_SINGLE_USER` (`dev-actor.ts:84`) | Le fournisseur existe : le mode un seul administrateur n'est jamais pris. `OPENBOT_SINGLE_USER` posé fait en plus refuser le démarrage (point 2). |

- En mode bac à sable, les deux crochets de Better Auth (`server/src/auth/index.ts:461` et `:522`)
  refusent un compte ou une session venus de ProConnect dont l'adresse n'est pas dans
  `INITIAL_ADMIN_EMAILS` (`isConfiguredAdmin`, `server/src/auth/roles.ts:14`). Le refus est écrit au
  registre (`session.refused`), comme un domaine refusé aujourd'hui.
- Le serveur refuse de démarrer si la règle d'accès admet par ProConnect quelqu'un d'autre que les
  administrateurs nommés : un autre fournisseur, SCIM, ou un compte en base qui n'est ni jetable ni
  nommé (point 2).
- Un visiteur n'est jamais administrateur : son adresse est sur le domaine des comptes jetables, que
  `INITIAL_ADMIN_EMAILS` ne peut pas contenir.
- L'administrateur lit le registre (`GET /api/admin/audit-events`, écran Journal). Pour un abus, il
  retire le compte en cause (`POST /api/admin/people/<id>/access`, qui ferme ses sessions), et la
  purge le supprime à l'heure suivante. Bloquer une adresse passe par
  `PUBLIC_SANDBOX_BLOCKED_ADDRESSES` et un redéploiement. Il ne peut rien régler d'autre depuis
  l'interface (point 2).

### 4. Le compte jetable

- Un lien « Essayer » sur le site (dépôt `escouade-site`) ouvre la page d'accès du bac à sable
  public. La page lit `GET /api/bac-a-sable/etat` : si le bac à sable public est complet, elle le dit
  sans rien créer (point 8).
- **La preuve de travail** vient d'ALTCHA (licence MIT), sans service tiers. Le serveur émet un défi
  signé (`GET /api/bac-a-sable/defi`), valable 5 minutes et à usage unique ; le navigateur cherche la
  solution, le serveur la vérifie avant de créer le compte. Un défi déjà utilisé est refusé jusqu'à
  son expiration. Difficulté : `maxNumber` d'ALTCHA, 1 000 000 par défaut
  (`PUBLIC_SANDBOX_POW_MAX_NUMBER`), soit d'une à quelques secondes sur un téléphone récent. Le temps
  réel est mesuré dans l'issue du compte jetable, avant d'ouvrir.
- **Le compte** est créé par le greffon `anonymous` de Better Auth s'il convient. Il convient si, sur
  la version installée :
  - on peut refuser son point d'entrée avant toute création, sans preuve de travail valide ou hors
    des plafonds ;
  - l'adresse générée est sur un domaine qu'on choisit ;
  - le compte qu'il crée passe par les crochets de `server/src/auth/index.ts`.

  Sinon, repli : une route du mode, `POST /api/bac-a-sable/compte`, vérifie la preuve de travail et
  les plafonds, crée le compte et sa session par l'adaptateur interne de Better Auth, et pose le
  cookie de session. Le choix est écrit dans l'issue du compte jetable.
- **L'adresse** est `visiteur-<identifiant aléatoire>@bac-a-sable.invalid`. Le domaine de premier
  niveau `.invalid` est réservé et ne reçoit jamais rien (RFC 2606). Les crochets de Better Auth
  n'admettent ce domaine qu'en mode bac à sable, et que par le chemin du compte jetable.
- **Le compte vit 24 heures** : une valeur fixe du code, pas une variable, parce que l'information
  RGPD l'annonce. L'expiration est vérifiée à chaque requête : passé ce délai, la session est refusée
  avec le texte du point 6.
- **La table du mode**, `bac_a_sable_comptes`, garde pour chaque compte jetable : son identifiant (clé
  étrangère vers `users`, `ON DELETE CASCADE`), sa date de création, sa date d'expiration, sa
  dernière activité (mise à jour au plus une fois par minute, à chaque requête authentifiée) et
  l'identifiant de son document Grist (point 5). La dernière activité dit si le compte est actif.

### 5. Les données fictives, une copie par compte

- Une préfecture imaginaire, un tableau Grist de suivi de subventions et quelques documents texte
  joints à la conversation de départ.
- À la création du compte, le serveur copie le document modèle dans l'espace de travail de
  l'organisation Grist du bac à sable public, puis écrit l'identifiant de la copie dans
  `bac_a_sable_comptes.grist_document_id` (unique). Si la copie échoue, le compte n'est pas créé, et
  le visiteur lit « Le bac à sable public n'a pas pu préparer vos données. Réessayez dans un
  instant. » Le temps d'une copie est mesuré dans le chiffrage du point 6 ; une réserve de copies
  préparées à l'avance ne viendra que si la mesure la demande.
- L'application Grist est celle de la spec 05, servie par Escouade, en mode bac à sable. Elle prend
  l'identifiant du document dans `bac_a_sable_comptes`, pour le compte du tour (pour un sous-agent ou
  une consultation, le compte du tour qui l'a lancé), jamais dans une requête ni dans ce que demande
  le modèle. Elle n'offre pas l'outil de liste. Comme partout, elle n'a aucun outil qui supprime ou
  touche au schéma et aux formules. Sa clé de service appartient à un compte Grist dédié, membre de la
  seule organisation Grist du bac à sable public.
- Grist tourne dans la composition de la spec 05 (gVisor, `REQUEST` coupée), sans sortie réseau, et
  sans stockage externe des documents.
- L'équipe est livrée par le paquet du bac à sable public (format étendu par la spec 01) : un chef
  d'équipe et « Suivi des subventions ». Le mode accorde l'application Grist à ces collègues : elle
  n'atteint le compte d'aucune personne réelle, et aucun administrateur n'a à intervenir. Ce chemin
  d'octroi n'existe qu'en mode bac à sable ; partout ailleurs, le paquet continue de refuser tout
  droit d'application (`server/src/tenant-package.ts`).

### 6. Les plafonds

Décision de Yacine, mainteneur, le 4 décembre 2026 : des valeurs par défaut, réglables par variable ;
une variable absente prend le défaut ; les valeurs sont à recalibrer après le chiffrage, dans
l'issue des plafonds.

Une variable présente mais mal écrite (autre chose qu'un entier strictement positif) fait refuser le
démarrage : un plafond illisible ou nul ne doit pas passer pour un réglage. Pour fermer le bac à
sable public, on arrête l'instance.

| Plafond | Variable | Défaut |
|---|---|---|
| Jetons par compte, sur sa vie de 24 heures | `PUBLIC_SANDBOX_ACCOUNT_TOKENS` | 300 000 |
| Conversations par compte | `PUBLIC_SANDBOX_ACCOUNT_CONVERSATIONS` | 10 |
| Pièces jointes par conversation | `PUBLIC_SANDBOX_CONVERSATION_ATTACHMENTS` | 3 |
| Taille d'une pièce jointe, en octets | `PUBLIC_SANDBOX_ATTACHMENT_BYTES` | 2 097 152 (2 Mo), ou le plafond actuel s'il est plus bas : 1 Mo pour un fichier texte (`shared/attachments.ts:66`) |
| Pas d'outils par tour | `PUBLIC_SANDBOX_TOOL_STEPS` | 4 (8 hors du bac à sable, `TOOL_STEPS`) |
| Consultations par tour, sous-agents compris | `PUBLIC_SANDBOX_CONSULTATIONS` | 2 |
| Jetons par jour pour l'instance | `PUBLIC_SANDBOX_DAILY_TOKENS` | 20 000 000 |
| Comptes actifs en même temps | `PUBLIC_SANDBOX_ACTIVE_ACCOUNTS` | 30 |
| Comptes créés par adresse et par jour | `PUBLIC_SANDBOX_ACCOUNTS_PER_ADDRESS` | 5 |

- **Un jour** : le jour civil à Paris, de minuit à minuit, pour l'instance et pour l'adresse. Pour un
  compte, sa vie de 24 heures.
- **Les conversations** comptées sont celles que le compte a et n'a pas supprimées. En supprimer une
  rend la place.
- **Les pas d'outils** : 4 par tour, quelle que soit l'origine du tour (navigateur, sous-agent,
  consultation). Comme ailleurs, le dernier pas est une réponse sans outil (`answersOnLastStep`,
  `toolkit/src/copilotkit/last-step.ts:124`).
- **Les consultations** : un tour en lance 2 au plus, sous-agents (`run_subagent`) et consultations
  d'un collègue (spec 01) comptés ensemble. Un sous-agent ou un collègue consulté ne reçoit ni
  `run_subagent` ni l'outil de consultation : il n'en lance aucun.
- **Le contrôle** se fait avant chaque tour, aux deux points d'admission d'un tour, par le compteur
  de #69 : un tour lancé depuis le navigateur y passe comme les autres. Le tour d'un sous-agent ou
  d'un collègue consulté est compté sur le compte du tour qui l'a lancé. Un plafond ne coupe pas un
  tour en cours (#69, décision de Yacine, mainteneur, le 4 décembre 2026) : le dépassement est borné à
  un tour par compte actif (4 pas, et 2 consultations de 4 pas chacune), et par le plafond de comptes
  actifs. Un contrôle à chaque pas, dans l'enveloppe du modèle qui additionne déjà l'usage de chaque
  pas (`toolkit/src/copilotkit/last-step.ts`), le réduirait à un pas : écarté pour la v1, à reprendre
  si le dépassement se révèle coûteux.
- **Le total de l'instance** est tenu à part des comptes, une ligne par jour, gardée 7 jours : la
  purge d'un compte ne le fait pas baisser.
- **Les comptes actifs** : au-delà du plafond, un compte qui n'est pas actif reçoit le refus
  « complet », qu'il soit nouveau ou qu'il revienne ; un compte actif continue.
- **Les pièces jointes** sont vérifiées par le serveur, à l'envoi (`POST /api/channels/<id>/attachments`),
  pas seulement par l'interface.
- **Côté fournisseur** : les quotas de la clé d'Albert, ou un plafond de dépense sur la clé de Mistral
  s'il existe. Sinon cette mesure tombe, et le budget de l'instance reste le seul rempart.
- **Le chiffrage** se fait avant d'ouvrir, dans l'issue des plafonds : jetons d'un tour moyen et au
  pire, visiteurs par jour visés, budget en euros, mémoire d'un document Grist ouvert, temps d'une
  copie Grist.

#### L'adresse du client

- Le serveur lit l'adresse de la connexion (`requestIP` de Bun, comme `/release`,
  `server/src/release-status.ts:55`). Si c'est l'adresse du proxy de confiance, nommé par
  `PUBLIC_SANDBOX_TRUSTED_PROXY` (une adresse IP), il prend à la place la dernière adresse de
  l'en-tête `X-Forwarded-For`, celle que ce proxy a écrite. Sinon, il ignore l'en-tête. Sans
  `PUBLIC_SANDBOX_TRUSTED_PROXY`, aucun en-tête n'est lu.
- Un en-tête forgé par le visiteur ne change donc pas l'adresse comptée : il ne compte que s'il
  arrive du proxy de confiance, et ce proxy écrit l'adresse réelle en dernier.
- L'adresse comptée est l'adresse IPv4 entière, ou le bloc /64 d'une adresse IPv6.
- Elle se compte dans la table `bac_a_sable_adresses` : adresse comptée, identifiant du compte créé,
  date. Pas de clé étrangère vers `users` : la ligne survit à la purge du compte, pour traiter un abus
  avec le registre. Elle est gardée 7 jours, puis supprimée par la purge (point 7).
- Exceptions : `PUBLIC_SANDBOX_ADDRESS_EXCEPTIONS` (adresses ou blocs, séparés par des virgules), pour
  une administration derrière une seule adresse. Le plafond par adresse ne s'y applique pas, les
  autres oui. Blocages : `PUBLIC_SANDBOX_BLOCKED_ADDRESSES`, même format, aucune création de compte.

#### Le coût hors des tours

- **Les titres** : la tâche des résumés et des titres ne démarre pas (point 2). Une conversation
  prend pour titre les premiers mots de son premier message, 60 caractères au plus, sans appel au
  modèle. La personne peut la renommer.
- **Les suggestions** : `…/agent/<id>/suggest` est refusé (point 2), et l'interface n'en demande pas
  en mode bac à sable. Les suggestions de départ, écrites à l'avance (`STARTER_SUGGESTIONS`,
  `app/src/components/starter-tour/suggestions.ts:21`), restent.
- **Le routage** : `/api/route` est refusé (point 2).
- Toute autre tâche qui appellerait le modèle hors d'un tour est refusée par le tableau des tâches.

#### L'usage rendu par le fournisseur

- Première étape de l'issue des plafonds, avant de coder l'arrêt : envoyer à Albert et à Mistral une
  requête en flux avec `stream_options.include_usage: true`, et écrire dans l'issue, avec la date, si
  le dernier morceau porte `usage`. En mode bac à sable, l'enveloppe de `fetch`
  (`server/src/chat-completions-content.ts:479`) ajoute cette option à chaque `POST /chat/completions`
  qui ne l'a pas.
- Si le fournisseur retenu rend l'usage : un appel qui ne le rend pas arrête le tour (#69 : dans le
  bac à sable, un usage inconnu est refusé).
- Repli, s'il ne le rend pas : le serveur estime l'usage à un jeton pour trois caractères envoyés et
  reçus, arrondi au-dessus, et l'inscrit au compteur comme estimé. Le tour continue. L'estimation
  compte large, pour rester du côté du budget (décision de Yacine, mainteneur, le 4 décembre 2026).

#### Les messages de refus

La personne lit son texte dans la conversation, ou sur la page « Essayer ». Le modèle ne lit un texte
que si le refus arrive pendant son tour ; ce texte commence par `Refused.` (`REFUSAL_MARKER`,
`server/src/plugins/tools.ts:52`), qui lui dit que c'est un refus. Les heures sont à l'heure de Paris.

| Cas | Ce que lit la personne | Ce que lit le modèle |
|---|---|---|
| Jetons du compte | « Ce compte d'essai a atteint sa limite d'utilisation. Il expire à {heure} ; vous pourrez ensuite en créer un autre depuis la page « Essayer ». » | Rien : le tour n'a pas lieu. |
| Jetons de l'instance | « Le bac à sable public a atteint son volume du jour. Il rouvre à minuit, heure de Paris. » | Rien. |
| Conversations | « Ce compte d'essai a déjà {n} conversations, le maximum. Supprimez-en une pour en ouvrir une autre. » | Rien. |
| Nombre de pièces jointes | « Une conversation du bac à sable public accepte {n} pièces jointes au plus. » | Rien. |
| Taille d'une pièce jointe | « Cette pièce jointe dépasse {taille}, le maximum du bac à sable public. » | Rien. |
| Comptes actifs | « Le bac à sable public est complet pour le moment. Réessayez dans quelques minutes. » | Rien. |
| Comptes par adresse | « Trop de comptes d'essai ont été créés depuis votre adresse aujourd'hui. Réessayez demain. » | Rien. |
| Adresse bloquée | « La création d'un compte d'essai n'est pas possible depuis votre adresse. » | Rien. |
| Preuve de travail | « La vérification de votre navigateur a échoué. Rechargez la page « Essayer ». » | Rien. |
| Compte expiré | « Ce compte d'essai a expiré. Ses données sont supprimées dans l'heure. Vous pouvez en créer un autre depuis la page « Essayer ». » | Rien. |
| Route hors de la liste | « Cette fonction n'est pas disponible dans le bac à sable public. » | Rien. |
| Consultation ou sous-agent de trop | Rien : le modèle répond avec ce qu'il a. | `Refused. Aucune consultation lancée : dans le bac à sable public, un tour en lance {n} au plus, sous-agents compris, et celui-ci les a lancées. Fais cette partie toi-même.` |

### 7. La purge

Toutes les heures, une tâche supprime les comptes jetables expirés ou retirés, et tout ce qui leur
appartient. Aucune suppression de compte n'existe aujourd'hui (« Ce qui existe déjà ») : la purge
suit une liste, dans cet ordre, une transaction par compte après l'étape Grist.

1. **Le document Grist** du compte, supprimé pour de bon par l'API de Grist : suppression définitive,
   pas la corbeille. Le Grist du bac à sable public n'a pas de stockage externe, donc pas
   d'instantanés hors du document ; l'issue des données le vérifie. Si Grist ne répond pas, le compte
   reste, expiré et refusé, et la purge réessaie à l'heure suivante ; au troisième échec, elle l'écrit
   au registre.
2. **Ses conversations** : les lignes de `channels` dont il est la seule personne membre. Leurs pièces
   jointes suivent (`ON DELETE CASCADE` sur la conversation).
3. **Ses fils** : les lignes de `local_threads` dont il est le propriétaire (`owner_id`), et leurs
   passages (`local_thread_runs`, en cascade). Les fils des sous-agents et des consultations en font
   partie : l'issue de la spec 01 qui supprime le fil d'un sous-agent ou d'une consultation avec sa
   conversation est un prérequis de la purge. Aujourd'hui rien ne supprime le fil dérivé d'un
   sous-agent (`shared/subagent.ts:86`).
4. **Son usage des modèles** : les lignes de `model_usage` qui le nomment.
5. **Le compte** (`users`) : tout ce qui le référence en `ON DELETE CASCADE` part avec lui (sessions,
   comptes Better Auth, adhésions, pièces jointes, validations, `bac_a_sable_comptes`).
6. **Les tables qui gardent un identifiant de compte sans clé étrangère**, où le bac à sable n'écrit
   pas mais que la purge vide quand même : `identity_links`, `identity_link_challenges`
   (`server/src/db/schema/identity.ts:30`, `:79`), `action_records` (`server/src/db/schema/admin.ts:120`),
   `scim_subjects` (`server/src/db/schema/scim.ts:79`), et les connexions d'applications
   (`composio_connections`, `brokered_connections`, `brokered_accounts`, `brokered_identities`,
   `pending_authorizations`, `server/src/db/schema/plugins.ts`).

Les tables qui passent l'identifiant à `NULL` (`agent_profiles`, `sso_providers`,
`approval_team_settings`, `approval_team_rules`, `apprentissage_partages`) ne reçoivent rien d'un
visiteur : leurs routes sont refusées (point 2).

La purge supprime aussi, dans l'organisation Grist du bac à sable public, tout document de plus de
25 heures qu'aucun compte ne nomme : une création de compte interrompue n'y laisse rien. Elle
supprime enfin les lignes de `bac_a_sable_adresses` et du total de l'instance de plus de 7 jours.

Un compte et ses données disparaissent donc au plus tard 25 heures après la création, sauf panne de
Grist, écrite au registre.

Le test de la purge crée un compte complet (conversation, pièce jointe, sous-agent, consultation,
écriture Grist validée), avance l'horloge de 25 heures, lance la purge, puis cherche l'identifiant du
compte dans chaque colonne texte de chaque table du schéma. Il ne doit rester que dans `audit_events`
et `bac_a_sable_adresses`. Une table ajoutée par une version future est couverte sans changer le
test.

Restent, chacun pour une durée écrite dans l'information RGPD :

- le registre, que la base ne laisse pas purger compte par compte : il suit la durée de conservation
  de l'instance (question 3), et il garde ce qu'il garde partout, actions et arguments d'outils
  compris ;
- les adresses IP, 7 jours (`bac_a_sable_adresses`) ;
- les journaux du serveur et les sauvegardes de la base, pour une durée au plus égale ;
- ce que garde le fournisseur de modèles, selon ses conditions.

### 8. Ce qui est affiché

- Un bandeau permanent : « Bac à sable public : n'y mettez aucune donnée personnelle ni
  professionnelle. »
- La page « Essayer », dans le bac à sable public, sans session. Elle lit `GET /api/bac-a-sable/etat`,
  qui ne dit que trois choses : ouvert, complet pour le moment (comptes actifs), ou volume du jour
  atteint avec l'heure de réouverture. Ni nombre de comptes, ni volume consommé. Ouvert : la preuve de
  travail se lance, puis le compte est créé. Sinon : le texte du point 6, sans preuve de travail ni
  compte.
- Des mentions légales et une information RGPD, sur le bac à sable public et sur le site : aucune
  donnée personnelle demandée, adresse IP gardée 7 jours pour limiter les abus, durée de chaque copie
  (point 7). Leur texte, qui nomme l'exploitant, vit dans `escouade-wevalue` ; le mode n'en affiche
  que les liens, donnés par `PUBLIC_SANDBOX_LEGAL_URL` et `PUBLIC_SANDBOX_PRIVACY_URL`.

## Autres voies écartées

1. **Garder le navigateur, limité à une liste de sites publics.** Écartée (arbitrage de Félix,
   [#68](https://github.com/wevalue-consulting/escouade/issues/68)) : le navigateur fait partie d'un
   ordinateur qui a un shell, et la liste blanche passe par un proxy qu'une socket brute contourne.
   N'importe qui pourrait faire visiter n'importe quel site depuis le serveur du bac à sable public.
2. **Un modèle d'un autre fournisseur, signalé sur le bandeau.** Écartée (même arbitrage) : un bandeau
   n'efface pas la contradiction d'un bac à sable souverain servi par un modèle étranger.
3. **Des données fictives communes à tous les visiteurs.** Écartée : un visiteur lirait et modifierait
   ce qu'un autre a fait, et pourrait y laisser un texte piégé pour le collègue IA du suivant.
4. **Des comptes nominatifs pour les visiteurs, par e-mail ou ProConnect.** Écartée : de la friction,
   des données personnelles à gérer, et ProConnect demande un compte professionnel rattaché à un
   SIRET, qu'un visiteur quelconque n'a pas. ProConnect ne sert qu'à l'administrateur.
5. **Un espace de démonstration dans l'instance WeValue.** Écartée : des visiteurs anonymes à côté des
   données réelles des Valuers.
6. **Une purge seulement la nuit.** Écartée : un compte vivrait jusqu'à 48 heures.
7. **Une liste des fonctions à couper.** Écartée : chaque version ajoute des fonctions qui sortent du
   déploiement, et une liste noire en oublie. Le mode est une liste blanche.
8. **Le serveur MCP communautaire de Grist, avec un filtre sur les identifiants que demande le
   modèle.** Écartée : il n'a qu'une clé pour toute l'organisation, il offre des outils de liste, de
   schéma et de formule, et il suffit d'une erreur de filtre pour qu'un visiteur lise le document d'un
   autre. Le document vient de la session, pas du modèle.
9. **Une clé Grist par compte jetable.** Écartée : il faudrait créer un compte Grist par visiteur et
   le purger avec lui, pour l'isolement que donne déjà le document pris dans la session.
10. **Le mode un seul administrateur pour se passer de fournisseur d'identité.** Écartée : chaque
    visiteur y serait administrateur.
11. **Lever les trois refus de démarrage en mode bac à sable.** Écartée (décision de Yacine,
    mainteneur, le 4 décembre 2026) : une instance sans administrateur n'a personne pour lire le
    registre. Le mode satisfait les trois refus avec un administrateur nommé.
12. **Compter la première adresse de `X-Forwarded-For`.** Écartée : le visiteur l'écrit lui-même.
13. **Compter les titres et les suggestions dans le budget.** Écartée : ils n'ont pas de tour, donc
    pas de point d'admission où les refuser. Ils sont coupés en mode bac à sable.
14. **« Compte actif » au sens de « non expiré ».** Écartée : des comptes créés en nombre dans la
    journée rempliraient le bac à sable public pour 24 heures.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Le serveur du bac à sable public sert de relais anonyme vers Internet. | Mode en liste blanche ; pas d'ordinateur du collègue IA, sortie réseau fermée en plus ; le serveur refuse de démarrer sinon. Sortie réseau limitée aussi au niveau de l'instance (`escouade-wevalue`). |
| Un visiteur lit ou modifie les données d'un autre, ou y laisse un texte piégé. | Une copie des données par compte ; document pris dans `bac_a_sable_comptes`, jamais dans ce que demande le modèle ; aucun outil de liste ; clé d'un compte Grist limité à l'organisation Grist du bac à sable public. |
| Une version future ajoute une route, un outil ou une tâche qui sort du déploiement. | Liste blanche aux trois points d'application, refus par défaut ; le test d'énumération échoue sur toute entrée non classée. |
| Le chemin d'octroi du mode sert hors du bac à sable. | Il n'existe qu'en mode bac à sable ; refusé ailleurs, test à l'appui. |
| Une formule Grist, écrite par un visiteur ou un contenu piégé, exécute du code. | Outils de schéma et de formule absents ; Grist sous gVisor, sans `REQUEST` ni sortie réseau. |
| Un tour coûteux dépasse le plafond d'un compte, ou des visiteurs simultanés dépassent le budget de l'instance. | Contrôle avant chaque tour, aux deux points d'admission ; dépassement borné à un tour par compte actif ; 4 pas et 2 consultations par tour ; budget de l'instance et quotas du fournisseur en dernier rempart. |
| Des appels au modèle hors des tours échappent au budget. | Titres sans modèle, suggestions et routage refusés, tâche des résumés coupée. |
| Le fournisseur ne rend pas l'usage en flux, et tous les tours seraient refusés. | Vérification avant de coder l'arrêt ; repli par estimation. |
| Trop de documents Grist ouverts épuisent la mémoire. | Plafond de comptes actifs, qui vaut aussi pour un compte qui revient ; « complet pour le moment » au-delà. |
| Le nouveau chemin de connexion donne accès à une vraie instance. | Il n'existe qu'en mode bac à sable. ProConnect n'y admet que les administrateurs nommés ; le serveur refuse de démarrer avec un autre fournisseur, SCIM, ou un compte en base ni jetable ni nommé. Revue de zone sensible (`server/src/auth/`). |
| Le compte de l'administrateur est compromis. | Connexion par ProConnect ; il ne peut que lire le registre et retirer un compte ; la configuration ne change que par un redéploiement. |
| Des comptes en masse épuisent le budget (déni de service). | Preuve de travail, comptes par adresse IPv4 et par bloc IPv6 /64, comptes actifs, budget de l'instance. |
| Un visiteur forge l'en-tête d'adresse pour contourner le plafond par adresse. | L'en-tête n'est lu que si la connexion vient du proxy de confiance, et seulement sa dernière adresse. |
| Une administration derrière une seule adresse est bloquée. | Liste d'exceptions réglable. |
| Un visiteur saisit des données réelles. | Bandeau permanent, purge à 25 heures au plus. |
| Un visiteur fait produire au collègue IA un contenu illicite. | Ce contenu n'est vu que de lui : pas de partage. Mentions légales ; registre lu par l'administrateur pour traiter un abus (question 3). Aucune modération n'est garantie par le fournisseur (question 4). |
| Une donnée survit à la purge. | La purge suit une liste de ce qu'un compte possède, au-delà des `ON DELETE CASCADE` ; un test cherche l'identifiant du compte dans chaque table. |
| Grist ne répond pas pendant la purge. | Le compte reste expiré et refusé ; nouvel essai chaque heure ; écrit au registre au troisième échec. |

## Questions ouvertes

1. Ouvre-t-on avant ou après que l'instance WeValue a servi quelques semaines ? Proposition : après,
   une fois le parcours de la spec 03 et le compteur de #69 en place.
2. Albert ou Mistral ? Proposition : Albert si ses conditions d'utilisation permettent un bac à sable
   public ouvert par un prestataire ; Mistral sinon, après avoir cité, avec leur date, le lieu
   d'hébergement et les conditions de l'offre retenue. Vérifié dans l'issue du déploiement, avant
   d'ouvrir.
3. Combien de temps garder le registre, pour traiter un abus ? Proposition : sept jours
   (`AUDIT_RETENTION_DAYS=7`), la durée des adresses IP.
4. Faut-il un filtre de contenu dans Escouade, faute de modération garantie chez le fournisseur ?
   Proposition : non en v1, puisque rien n'est partagé ; à revoir au premier abus.
5. L'administrateur entre-t-il par ProConnect (point 3) ? Décision de Yacine, à confirmer par Félix :
   elle touche l'authentification, en zone sensible. ProConnect identifie les professionnels du
   public comme du privé, avec un compte rattaché au SIRET de leur organisation ; un consultant de
   WeValue peut donc en avoir un. Reste à vérifier, avant #89, que le bac à sable public peut être
   déclaré comme fournisseur de service ProConnect, et à quelles conditions. Sinon, le point 3 est à
   reprendre avec un autre fournisseur pour l'administrateur.

## Terminé quand

- Un visiteur essaie sans compte nominatif ; passé 24 heures, sa session est refusée avec le texte du
  point 6, et ses données ont disparu dans l'heure qui suit : le test de la purge ne trouve
  l'identifiant du compte que dans `audit_events` et `bac_a_sable_adresses` (horloge simulée).
- En mode bac à sable, chaque ligne des trois tableaux du point 2 est vérifiée par un test : une route
  refusée reçoit 403, une route autorisée passe le filtre ; un collègue n'offre que les outils
  autorisés ; seules les tâches autorisées démarrent. Le test d'énumération échoue sur toute route,
  tout outil intégré ou toute tâche qu'aucun tableau ne classe.
- Le serveur refuse de démarrer pour chaque configuration contraire du point 2, un test par cas.
- ProConnect n'admet que les adresses de `INITIAL_ADMIN_EMAILS` ; l'administrateur lit le registre et
  retire un compte ; toute autre route `/api/admin/` lui est refusée, test à l'appui.
- « Toujours ici » (`allow_always`) est refusé sur une validation, les autres décisions passent, test
  à l'appui.
- Le mode accorde l'application Grist aux collègues du paquet, et cet octroi est refusé hors du mode
  bac à sable, test à l'appui.
- Un visiteur ne lit ni ne modifie les données d'un autre, même quand le modèle demande le document
  d'un autre compte ; aucun outil de liste, de suppression, de schéma ou de formule n'est offert,
  test à l'appui.
- La preuve de travail est exigée ; le plafond par adresse compte un bloc IPv6 /64 comme une seule
  adresse ; un en-tête `X-Forwarded-For` forgé hors du proxy de confiance ne change pas l'adresse
  comptée, test à l'appui.
- Le résultat de la vérification de l'usage en flux est écrit dans l'issue des plafonds, avec la
  date ; selon lui, un appel sans usage arrête le tour, ou il est compté par estimation, test à
  l'appui.
- Chaque plafond du point 6 refuse avec son texte, que le tour parte du navigateur ou non ; une
  variable absente prend son défaut, une variable mal écrite fait refuser le démarrage, test à
  l'appui.
- Un tour fait 4 pas d'outils au plus et lance 2 consultations ou sous-agents au plus ; un sous-agent
  ou un collègue consulté n'en lance aucun, test à l'appui.
- Aucun appel au modèle hors d'un tour en mode bac à sable : titre tiré du premier message,
  suggestions et routage refusés, test à l'appui.
- Quand le budget de l'instance ou le plafond de comptes actifs est atteint, la page « Essayer » le
  dit sans session ni preuve de travail, démonstration enregistrée.
- Le bandeau s'affiche sur chaque écran, démonstration enregistrée.
- Le chiffrage du point 6 est écrit dans l'issue des plafonds, et le plafond chez le fournisseur est
  posé ou déclaré absent avant d'ouvrir.
- Mentions légales et information RGPD publiées, sur le bac à sable public et sur le site.
- Pages du guide `docs/guide/administrateurs.md` (le mode bac à sable, ses plafonds, sa purge) et
  `docs/guide/rssi.md` (son modèle de menace) à jour.

## Découpage en issues

1. Mode bac à sable et listes blanches : filtre HTTP en refus par défaut, filtre des outils, registre
   des tâches de démarrage, les trois tableaux du point 2 et le test d'énumération, refus de
   démarrer, accès de l'administrateur par ProConnect seul (point 3), profil des capacités, titres sans
   modèle (v1, dépôt `escouade`, [#89](https://github.com/wevalue-consulting/escouade/issues/89) ; zone sensible : authentification). Prérequis :
   [#9](https://github.com/wevalue-consulting/escouade/issues/9).
2. Compte jetable : preuve de travail, greffon `anonymous` ou repli, domaine `.invalid`, table
   `bac_a_sable_comptes`, expiration à 24 heures, compte actif (v1, dépôt `escouade`,
   [#124](https://github.com/wevalue-consulting/escouade/issues/124) ; zones sensibles : authentification, migration). Prérequis : issue 1.
3. Données du bac à sable public : organisation Grist, copie à la création du compte, identifiant du
   document dans `bac_a_sable_comptes`, application Grist en mode bac à sable, octroi par le mode,
   refusé ailleurs (v1, dépôt `escouade`, [#90](https://github.com/wevalue-consulting/escouade/issues/90)). Prérequis : issue 2, spec 05 issue 2
   ([#88](https://github.com/wevalue-consulting/escouade/issues/88)).
4. Plafonds du bac à sable public : tableau du point 6, contrôle aux deux points d'admission, pas et
   consultations, adresse du client et table des adresses, total de l'instance, vérification de
   l'usage en flux et repli, textes de refus, route `etat`, chiffrage (v1, dépôt `escouade`,
   [#91](https://github.com/wevalue-consulting/escouade/issues/91) ; zone sensible : migration). Prérequis : issue 2,
   [#69](https://github.com/wevalue-consulting/escouade/issues/69).
5. Purge : la liste du point 7, Grist compris, documents orphelins, adresses et total de l'instance
   après 7 jours, test sur toutes les tables (v1, dépôt `escouade`, [#125](https://github.com/wevalue-consulting/escouade/issues/125)). Prérequis : issues 3
   et 4, et l'issue de la spec 01 qui supprime le fil d'un sous-agent ou d'une consultation avec sa
   conversation ([#123](https://github.com/wevalue-consulting/escouade/issues/123)).
6. Bandeau et page « Essayer » : bandeau permanent, page d'accès avec l'état « complet », liens vers
   les mentions légales et l'information RGPD fournies par le déploiement (v1, dépôt `escouade`,
   [#126](https://github.com/wevalue-consulting/escouade/issues/126)).
   Prérequis : issues 2 et 4.
7. Bac à sable public déployé : paquet, configuration, proxy de confiance, sortie réseau limitée au
   niveau de l'instance, mentions légales et information RGPD, plafond chez le fournisseur,
   conditions d'Albert ou de Mistral vérifiées (v1, dépôt `escouade-wevalue`, [escouade-wevalue#37](https://github.com/wevalue-consulting/escouade-wevalue/issues/37)).
   Prérequis : issues 1 à 6, spec 01 issues 1 à 3.
8. Lien « Essayer » et information RGPD sur le site (v1, dépôt `escouade-site`,
   [escouade-site#9](https://github.com/wevalue-consulting/escouade-site/issues/9)). Prérequis : issue 7.
