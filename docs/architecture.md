# Architecture

Escouade associe une application React, un serveur d'API Hono, PostgreSQL, des collègues IA exposés en
AG-UI et des postes de travail gouvernés. Les conversations et la mémoire sont dans PostgreSQL, et
seulement là : CopilotKit Intelligence est retiré du code (lot 3, voir le
[plan de retrait](souverainete/plan-retrait-intelligence.md)).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/passerelle-sombre.svg">
  <img src="assets/passerelle-clair.svg" alt="La passerelle du serveur Escouade : résoudre la cible, décider selon les règles CEL, inscrire au registre, puis agir sur le poste du collègue IA ou refuser en nommant la règle." width="100%">
</picture>

## Services et ports

| Composant | Port | Rôle |
|---|---|---|
| `app` | 3010 | Interface React/Vite : conversations, écran en direct, réglages, administration. |
| `server` | 3001 | API, runtime CopilotKit (MIT), authentification, rôles, paquet de configuration, collègues IA, conversations, règles, registre, identifiants, connecteurs, composants. |
| `agent-computer` | 4100 | Chromium, `/workspace`, profil de navigateur, captures d'écran, outils fichiers. |
| `agent-bot` | 4200 | Collègue IA de démonstration (AG-UI). |
| `agent-langgraph` | 4201 | Collègue IA LangGraph (AG-UI). |
| `agent-harness` | 4202 | Framework d'agent tiers, profil Compose `harness`, inactif par défaut. Ses images (`agent-<framework>`) étaient publiées par OpenBot ; le dépôt ne les construit plus. |
| `supervisor` | 4500 (hôte) / 4300 (conteneur) | Crée, arrête, réinitialise et liste les postes des collègues IA. |
| PostgreSQL | 5432 | Données, registre, identifiants, règles, droits, conversations, composants, file de travail. |
| CopilotKit Intelligence | aucun | **Retiré du code** (lot 3, #30 à #32) : ni client, ni clé, ni adresse. `THREAD_STORE=intelligence` refuse de démarrer. |

`scripts/start.sh` démarre par Docker Compose PostgreSQL, `agent-computer`, `agent-langgraph`,
`agent-bot` (sauf si `BOT_PROVIDER=anthropic`) et le superviseur (sauf si
`OPENBOT_ONE_COMPUTER_EACH=false`), puis lance les migrations. Il démarre ensuite sur l'hôte le
serveur, le planificateur de routines (`bun worker/src/index.ts`) et l'application.

Le fichier Compose définit aussi `server` et `worker` à partir de l'image du serveur, derrière le profil
`openbot`, afin qu'un simple `docker compose up` ne démarre jamais un second serveur à côté de celui de
`start.sh`. Il définit également des services SPIRE optionnels, que `start.sh` ne démarre pas.

Un seul serveur par base : le verrou d'une conversation et les conversations en mémoire sont dans son
processus. Au démarrage, il prend un verrou d'instance dans PostgreSQL et refuse de démarrer si un
autre serveur le tient (`server/src/verrou-instance.ts`, [Réplicas](deployment.md#réplicas)).
Plusieurs réplicas, c'est [#13](https://github.com/wevalue-consulting/escouade/issues/13), renvoyée à
plus tard. Les scripts et le planificateur de routines tournent à côté du serveur, sur la même base.

Les changements se propagent par PostgreSQL `LISTEN`/`NOTIFY` : `channel_activity` (nouveau message
ou nouveau nom d'une conversation), `action_policy_changed` (règles d'action enregistrées),
`enterprise_settings_changed` (contrôles de l'organisation) et `openbot_work_offered` (travail mis en file). Une notification n'est jamais la
référence : le récepteur relit la ligne ou la file, et une notification manquée est rattrapée à la
reconnexion ou au passage suivant.

## Déroulement d'un tour

1. L'application ouvre une conversation avec un collègue IA.
2. Le serveur identifie la personne connectée et le collègue IA choisi.
3. Le runtime transmet le tour à l'endpoint AG-UI du collègue IA.
4. Le navigateur déclare les outils d'interface de ce collègue IA : outils navigateur et fichiers, et
   composants qui lui sont accordés. Les outils d'applications et MCP sont déclarés côté serveur.
5. Toute action sur le navigateur, les fichiers ou une application passe par le serveur pour
   autorisation et audit.
6. Le serveur renvoie les résultats à l'application et les conserve dans le fil de conversation.

## Gouvernance des actions

Le poste ne décide pas des règles. La passerelle du serveur est la frontière des actions :

1. résoudre la cible à partir de l'instantané détenu par le serveur ou de l'objet de la requête ;
2. évaluer la règle d'action en vigueur ;
3. écrire une ligne d'audit pour la décision (une action soumise à validation est écrite au moment de
   la réponse de l'agent ; voir [approvals.md](approvals.md)) ;
4. appeler le poste uniquement si la décision l'autorise ;
5. écrire une seconde ligne d'audit si l'action autorisée échoue.

Les règles peuvent porter sur :

- `tool.name`
- `intent`
- `bot.id`
- `actor.id`
- `page.url`, `page.host`
- `element.ref`, `element.role`, `element.name`, `element.type` : l'élément de la ref citée, ou,
  pour Entrée ou Espace sans ref, celui que le dernier instantané dit avoir le focus, quand il
  change la décision (#826, voir [approvals.md](approvals.md), « Une touche sur un bouton, comme un
  clic ») ; de même pour une touche d'envoi dans la zone de message qui a le focus, et pour
  Ctrl, Cmd ou Alt+Entrée sur le lien qui l'a (#828). Juste après une frappe par ref, l'élément qui
  a le focus est le champ tapé (#834), et après une touche par ref, son élément, quand l'ordinateur
  dit qu'il l'a gardé (#837) ; après une frappe ou une touche par ref en échec, aucun : la touche
  sans ref est refusée jusqu'au prochain instantané (#841). Les frappes et les touches d'un même
  siège se jugent une à une, même
  lancées ensemble (`computer/seat-turns.ts`, avec un verrou par siège dans PostgreSQL pour #13),
  et un instantané prend son tour avec elles, dans le processus seulement (#845)
- `key`
- `command`
- `file.path`, `file.name`, `file.extension`
- `mcp.server`, `mcp.tool`, `mcp.effect`
- `initiator.kind`, `initiator.id` : ce qui a déclenché l'exécution, distinct de l'autorité qu'elle
  porte. `person`, `deployment`, `routine`, `responsibility` (un objectif), `memory` ou `handoff`, avec
  l'identifiant de la routine, de l'objectif, de la source de mémoire ou du collègue IA. Lors d'une
  exécution programmée, `actor.id` est le propriétaire de la routine : ce champ est donc le seul qui
  distingue une exécution sans surveillance d'une demande saisie par une personne.

Les règles sont des expressions CEL, avec `contains()` et `matches()` insensibles à la casse. Les règles
de refus sont évaluées avant les règles d'autorisation. Le moteur refuse par défaut : une règle absente
ou vide n'autorise rien, une règle de refus invalide refuse, une règle d'autorisation invalide
n'autorise pas. La valeur par défaut au démarrage est explicite, `deny: []` et `allow: ["true"]`, sauf
si `AGENT_COMPUTER_POLICY` ou une règle enregistrée par un administrateur la remplace. Une règle
configurée mal formée empêche le démarrage. En mode `dry-run`, la règle décide et consigne chaque action
sans la bloquer.

Les contrôles de l'organisation (usage des collègues IA, navigateur, postes et réseau, liste des
serveurs MCP autorisés) sont consultés avant ces règles, à partir d'un instantané tenu à jour par
`LISTEN`/`NOTIFY` ; un instantané jamais chargé refuse tout (`server/src/admin/controls.ts`).

## Postes de travail

`agent-computer` exige `COMPUTER_TOKEN` et n'autorise que `/health` sans lui. Docker Compose le lie à
`127.0.0.1:4100`.

Un poste créé pour une personne ou pour un collègue IA isolé ne détient jamais le `COMPUTER_TOKEN` du
déploiement, mais un jeton dérivé, `HMAC-SHA256(COMPUTER_TOKEN, "openbot computer token v1\n<kind>:<id>")`,
que le serveur recalcule à chaque appel. Un collègue IA peut tout exécuter sur le poste de sa personne,
y compris en root, et lire ce jeton : il n'ouvre que ce poste. Le poste partagé unique n'est pas une
frontière entre personnes et conserve le jeton du déploiement.

Compose place PostgreSQL sur un réseau distinct. Un collègue IA dispose d'un terminal, qui atteint tout
ce que son conteneur atteint : la base est donc sur un réseau `data` réservé à elle-même et à
`migrate`, le reste sur `default`. Le superviseur, lui, est sur un réseau `superviseur` partagé avec le
serveur seul (#1908).

Avec `COMPUTER_SUPERVISOR_URL`, chaque personne reçoit son propre conteneur, avec un dossier et un
profil de navigateur par collègue IA ; un collègue IA marqué « isolé » reçoit son propre conteneur.
Sans cette variable, tous partagent `AGENT_COMPUTER_URL`, toujours avec un profil et un dossier par
personne et par collègue IA.

Chaque poste filtre ses connexions sortantes. Le navigateur et les commandes passent par un proxy
filtrant qui applique la politique réseau du collègue IA (`allow_all`, `defaults_plus_allowlist`,
`allowlist_only` ou `deny_all`). Le serveur transmet la politique avant toute action et à chaque réveil
du poste ; tant qu'elle n'est pas arrivée, rien ne sort. Les adresses de métadonnées cloud sont refusées
dans tous les modes. Un processus qui ignore le proxy et ouvre une socket brute n'est pas arrêté par ce
filtre : c'est le rôle du pare-feu du déploiement.

Une commande hérite de `PATH`, des paramètres régionaux, du terminal et des variables de proxy, et non
du reste de l'environnement. `COMPUTER_SHELL_ENV` nomme les variables supplémentaires à transmettre.

Le superviseur n'expose que les opérations créer, arrêter, réinitialiser et lister. Il détient la
socket Docker : ne jamais l'exposer hors du réseau du déploiement. `COMPUTER_RUNTIME=runsc` exécute les
postes sous gVisor sur les hôtes qui le permettent.

## Ce qui a déclenché une exécution

Chaque ligne d'audit indique sous quelle autorité l'action a eu lieu, et ce qui l'a déclenchée :

| `initiator_kind` | `initiator_id` | Signification |
|---|---|---|
| `person` | aucun | Une personne était présente. Valeur par défaut. |
| `deployment` | aucun | Le déploiement lui-même, au démarrage ou en refusant un appelant non identifié. |
| `routine` | identifiant de la routine | Déclenchée par un calendrier, au nom de son propriétaire, sans personne présente. |
| `responsibility` | identifiant de l'objectif | Un objectif d'un collègue IA s'est déclenché, au nom de son propriétaire. |
| `memory` | identifiant de la source | La mémoire a lu une application connectée, au nom du propriétaire de la source. |
| `handoff` | collègue IA à l'origine | Un autre collègue IA l'a demandé, pour le compte de la personne. |

L'écran du registre filtre sur cette colonne ; **Sans surveillance** regroupe `routine`, `handoff`,
`responsibility` et `memory`. La valeur voyage dans l'assertion d'exécution signée par le déploiement :
un collègue IA ne peut pas requalifier sa propre exécution.

### Export du registre

**Exporter en CSV** télécharge le filtre en cours (`GET /api/admin/audit-events?format=csv`) au format
CSV RFC 4180, avec la charge utile expurgée en colonne JSON. Depuis #549, l'export n'a plus de
plafond : il part en flux, page par page, une page n'étant lue que quand le client a pris la
précédente (`auditExportStream`), et le navigateur suit un simple lien de téléchargement. Une cellule
commençant par `=`, `+`, `-` ou `@` est préfixée par `'` pour ne jamais être interprétée comme une
formule. Chaque export est lui-même consigné : `audit.export_started` avant le premier octet, puis
`audit.exported` avec le nombre de lignes et l'empreinte SHA-256 du fichier.

## Contrôle humain et secrets

Les passages de main sont consignés : `computer.help_requested`, `computer.control_taken`,
`computer.control_released`. Pendant qu'une personne pilote le navigateur, les actions du collègue IA
sont refusées, pas mises en attente.

Face à un contrôle anti-robot, le collègue IA ne le résout jamais : il demande, la personne le résout
dans l'écran en direct, puis rend la main.

La saisie d'un secret est séparée de la conversation. Le registre indique qu'un secret a été demandé
ou fourni et sa longueur, jamais sa valeur.

## Suivre le travail d'un collègue IA

Le panneau Poste comporte deux onglets : **Écran**, le navigateur en direct, et **Terminal**, le shell
du collègue IA. **Prendre la main** donne le clavier à la personne. La liste d'activité montre ce que
le collègue IA a fait hors du navigateur : chaque commande avec sa sortie, chaque fichier lu, écrit ou
listé. Elle est relue depuis la conversation et n'en garde aucune copie ; la référence reste le
registre d'audit. Un fichier enregistré n'apparaît qu'avec son chemin et sa taille.

## Collègues IA et conversations

Un collègue IA est un profil durable : `agents` (nom, identité, endpoint), `agent_profiles` (titre,
rôle, propriétaire, visibilité, isolement, suppression), `agent_preferences` (liste propre à chaque
personne). Une conversation relie une personne, un collègue IA et un fil de conversation.

Une conversation de groupe réunit plusieurs collègues IA ; chacun a son propre fil
(`group_bot_threads`) et les personnes lisent une transcription commune (`group_messages`). L'accès à
une conversation est décidé par l'appartenance (`channel_memberships`).

Voir [coworkers.md](coworkers.md).

## Routines

Une routine est une consigne permanente, déclenchée selon un calendrier, exécutée au nom de la personne
qui l'a créée, et dont la réponse est publiée dans sa conversation. Le déclenchement passe par la file
`work_items` (verrouillage `for update skip locked`, baux sur l'horloge de la base, nombre d'essais
plafonné), afin qu'une seule instance prenne chaque échéance. Voir [routines.md](routines.md).

## Composants

Les composants sont des outils d'interface qu'un collègue IA peut appeler au lieu de répondre en texte :
composants React compilés (`app/src/components/gallery/`) ou composants isolés publiés depuis
`/admin/playground`. Chaque appel vérifie que le composant existe, est publié et n'est pas refusé à ce
collègue IA ; ses fonctions de données exigent un droit spécifique.

## Délégation entre collègues IA

Un collègue IA peut s'adresser à un autre (`message_bot`), si un droit le permet. Le déploiement, et
jamais le modèle, décide de quatre choses : **qui est sollicité** (dans la liste visible par la
personne), **où arrive la réponse**, **qui demande**, et **la profondeur de la chaîne**. Le second
collègue IA s'exécute au nom de la même personne, avec ses propres droits. Sa réponse arrive dans la
conversation d'origine, sous son nom. Un échec définitif est annoncé dans la conversation.
`BOT_HANDOFF_MAX_DEPTH` et `BOT_HANDOFF_MAX_PER_RUN` plafonnent la délégation ; `0` la désactive.
Chaque issue est consignée, y compris les refus.

`ask_person` permet à un collègue IA de s'arrêter et de demander à la personne plutôt que de deviner ;
il est toujours proposé. `agent.escalated` et `agent.escalation_failed` consignent ces demandes.

## MCP et compétences

Les serveurs MCP sont gouvernés par l'administration, car ils atteignent des systèmes externes avec des
identifiants stockés. Les compétences sont des instructions réutilisables : personnelles (rattachées aux
collègues IA de leur auteur) ou de déploiement (créées par un administrateur).

Les serveurs MCP personnalisés doivent passer les contrôles d'adresse ; un outil inconnu est traité
comme une écriture tant qu'il n'est pas classé en lecture. Chaque appel MCP vérifie d'abord le droit,
puis évalue la règle d'action avec le contexte MCP, puis consigne le résultat.

Dans Escouade, les courtiers de connecteurs hébergés hors de l'Union européenne (Composio, Arcade) et
les connecteurs Google Drive et Notion ne font pas partie de la configuration cible ; ils seront
remplacés par des serveurs MCP hébergés dans le déploiement (messagerie, Docs, Grist, Fichiers, Tchap).

Pour limiter le nombre d'outils proposés au modèle, une exécution ne reçoit que les outils des
compétences correspondant au message ; au-delà de cinquante outils, une application passe derrière un
outil de recherche (`search_tools`), qui lit les demandes en français et en anglais
(`server/src/agents/mots-francais.ts`). Ni l'un ni l'autre n'est une frontière de sécurité : le droit, la
règle et l'audit décident de ce qui peut se produire.

## Mémoire personnelle

La mémoire d'une personne est conservée dans les tables du serveur, et seulement là
(`personal_memories`, `memory_sources` ; `server/src/memory/store.ts`) : la recopie vers CopilotKit
Intelligence est partie avec ce mode. Le rappel cherche dans les lignes de la personne, par mots,
puis par sens sur les embeddings d'Albert, par pgvector
([#8](https://github.com/wevalue-consulting/escouade/issues/8), `server/src/memory/rappel-par-sens.ts`).
Seule la personne accède à ses
propres souvenirs ; un souvenir formé par un collègue IA n'est visible que de ce collègue IA. Les
sources automatiques (chaque application connectée lue en tâche de fond) sont fermées par défaut
(`OPENBOT_MEMORY_SOURCE_DEFAULTS=false`, #178).

## Paquet de configuration et connaissances

`TENANT_PACKAGE_DIR` désigne le paquet de configuration (par défaut `../examples/service-public`,
`server/src/config.ts`). Fichiers
obligatoires : `brand.yaml`, `agents.yaml`, `channels.yaml`, `model.yaml`, `knowledge.yaml`.
Facultatifs : `skills.yaml`, `theme.css`, et un dossier `agents/` avec un collègue IA par fichier. Le
serveur valide le paquet au démarrage. Les identifiants des connecteurs sont stockés dans le coffre et
référencés par identifiant, jamais en clair dans le YAML.

## Frontières de sécurité

- Les routes du serveur appliquent l'authentification et les rôles ; les pages d'administration
  reposent sur des contrôles côté serveur.
- Connexion par ProConnect (configuration Escouade), Google, Microsoft ou Okta, et fournisseurs SAML ou
  OpenID Connect enregistrés à chaud et routés par domaine de messagerie.
- `INITIAL_ADMIN_EMAILS` est un plancher : une adresse citée devient administratrice à chaque connexion
  et ne peut pas être rétrogradée depuis l'écran Personnes. Chaque changement de rôle est consigné.
- L'enregistrement d'un fournisseur d'identité est réservé aux administrateurs. Ses secrets sont
  chiffrés au repos avec `KEY_ENCRYPTION_KEY`.
- Les connexions, refus et attributions du rôle d'administrateur sont consignés.
- Retirer une personne supprime ses sessions et refuse son adresse.
- Avec `SCIM_BEARER_TOKEN`, un annuaire provisionne les personnes en SCIM 2.0 ; une désactivation met fin
  aux sessions, retire les identifiants accordés et arrête les postes.
- Sans fournisseur d'identité, le déploiement refuse de démarrer, sauf `OPENBOT_SINGLE_USER=true`, refusé
  à son tour si une adresse publique est configurée.
- `KEY_ENCRYPTION_KEY` est une valeur de 32 octets en base64 ; l'ancienne clé d'exemple de
  `.env.example` est refusée partout, sauf dans la suite de tests (`NODE_ENV=test`, #179).
- Les identifiants sont chiffrés au repos, jamais renvoyés par l'API et expurgés du registre.
- La navigation n'autorise que `http` et `https` ; les adresses de métadonnées cloud sont toujours
  refusées.
- `AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS=true` est réservé au développement local et refusé en production.
- Les jetons des postes et du superviseur, et le secret du planificateur, n'ont pas de valeur par
  défaut : `scripts/start.sh` les génère, l'exploitant les écrit ailleurs. Une valeur que ce dépôt a
  publiée est refusée au démarrage (`shared/published-secrets.ts`, #1908).
- Escouade : aucune télémétrie n'est émise (`server/src/sovereign-defaults.ts`).
