<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 15 · Une conversation par collègue IA

Statut : en revue. Écrite le 7 décembre 2026 ([#502](https://github.com/wevalue-consulting/escouade/issues/502)).
Yacine, mainteneur, a posé le besoin : à gauche, il veut voir les collègues IA avec qui il parle,
pas des conversations, parce que « dans la vraie vie, on n'a pas des conversations différentes avec
le même collègue ». L'issue parle d'un « fil » ; le glossaire de l'interface garde « conversation »
et écarte « fil » (`docs/souverainete/glossaire-interface.md`), d'où le titre. Les références au
code sont relues sur `main` au commit `22ba2ac`.

Étape proposée (question 1) : v1, avant l'ouverture aux Valuers, pour la ligne par collègue IA et la
reprise du sujet en cours (issues 1 et 2) ; pilote administration pour la conversation d'un seul
tenant, la coupe automatique et le résumé (issues 3 à 5). Yacine et Félix décident. Lot : hors lot.

Mots de cette spec :

- **La conversation avec un collègue IA** : tout ce qu'une personne et un collègue IA se sont dit,
  seuls tous les deux. Il y en a une par personne et par collègue IA.
- **Sujet** (nom proposé) : une partie de cette conversation. C'est ce qu'on appelle aujourd'hui une
  conversation avec un seul collègue IA : un canal (`channels`) qui n'a que lui, avec son fil
  d'exécution. Le code garde ses noms ; l'écran change.
- **Sujet en cours** : le sujet le plus récent de la personne avec ce collègue IA, hors tâches et
  hors sujets supprimés. C'est là qu'on écrit.
- **Conversation de groupe** : inchangée, une par groupe.
- **Fil** : ici, comme dans la spec 14, le fil d'exécution d'une conversation (`thread`), pas le fil
  d'un sous-agent du vocabulaire des specs. Il n'apparaît pas à l'écran.

## Pourquoi

La barre de gauche liste des conversations. Une personne qui parle chaque jour à la même collègue IA
y voit une ligne par conversation : « Note sur le budget », « Relance du fournisseur », « Résumé du
comité », chacune avec le même visage. Pour reprendre où elle en était, elle cherche parmi ces
lignes. Chaque « Écrire à <Nom> » ouvre une conversation neuve, où la collègue IA ne sait rien de la
veille, hormis sa mémoire personnelle. Chaque tâche ajoute sa propre ligne.

Dans la vraie vie, on a un collègue, et on reprend avec lui là où on en était. Une messagerie montre
des personnes, pas des conversations. Escouade dit « collègue IA » ; sa barre de gauche devrait
montrer des collègues.

Le serveur a déjà l'idée : il sait trouver « la » conversation d'une personne avec un collègue IA,
pour y remettre une relance (`direct()`). OpenDots, un habillage de l'amont, montrait déjà une ligne
par collègue IA.

Mais une conversation sans fin ne tient pas en l'état. À chaque tour, le collègue IA reçoit toute la
conversation, sans fenêtre ni résumé, et la base la réécrit en entier. Une conversation de plusieurs
mois dépasserait la limite du modèle, qui refuserait : « cette conversation est trop longue pour le
modèle ». D'où la proposition : une conversation par collègue IA à l'écran, faite de sujets
derrière, chacun gardé comme une conversation d'aujourd'hui.

## Objectifs et non-objectifs

Objectifs :

1. **À gauche, des collègues IA.** Une ligne par collègue IA avec qui la personne parle seule : son
   visage, son état, ses messages non lus. Les conversations de groupe à part, en dessous.
2. **Reprendre là où on en était.** Cliquer sur un collègue IA ouvre le sujet en cours avec lui.
   Chaque « Écrire à <Nom> » de l'application mène au même endroit.
3. **Changer de sujet sans rien perdre.** **Nouveau sujet** repart d'une page blanche. Les sujets
   passés restent à un clic, dans la liste des sujets du collègue IA.
4. **Une conversation qui se lit d'un seul tenant** (étape 2). Les sujets se suivent à l'écran. Un
   nouveau sujet commence tout seul après une longue pause, ou quand le sujet devient trop long, et
   le collègue IA en garde un résumé.
5. **Rien ne bouge en base.** Les conversations d'aujourd'hui deviennent des sujets, sans reprise de
   données. Tâches programmées, relances, questions et relais arrivent où ils arrivent aujourd'hui.

Non-objectifs :

- **Un seul fil d'exécution sans fin par collègue IA.** Le modèle a une limite, et la base réécrit
  toute la conversation à chaque tour (voir « Autres voies écartées »).
- **Les conversations de groupe.** Elles restent une par groupe : on y réunit des collègues IA pour
  une affaire.
- **Fusionner les conversations existantes** en une seule.
- **Une mémoire tirée des conversations.** Le résumé ne sert qu'au sujet suivant. La mémoire
  personnelle reste celle d'aujourd'hui.
- **Chercher dans le texte des messages** (question 11).
- **Slack, Teams et Tchap.** Un compte de ces messageries a déjà un seul fil (voir « Groupes, Slack
  et Teams »).
- **Les habillages** (OpenDots, OpenDuet, OpenFuse) : masqués, et retirés par #200.

## Ce qui existe déjà

### La barre de gauche

- Elle liste des conversations, pas des collègues IA
  (`app/src/components/app-sidebar/app-sidebar.tsx:232`, `pinnedFirst` à `:249`). L'ordre vient du
  serveur : épinglées d'abord, puis par dernier message, puis par identifiant (`ROSTER_ORDER`,
  `server/src/channels/routes.ts:186-192`).
- Une ligne montre le visage, le nom du collègue IA, « En cours » ou l'heure, le point des non-lus,
  l'épingle, puis le titre (`app/src/components/app-sidebar/channel-item-content.tsx:40-83`).
- L'état d'un collègue IA (travaille, attend une validation, a fini depuis moins de 30 secondes) est
  tenu par fil et par collègue IA (`app/src/lib/agents/colleague-state.ts:222-224`).
- La liste vient par pages de 50, 200 au plus (`routes.ts:120`, `:123`). La recherche filtre dans le
  navigateur les lignes déjà chargées (`app-sidebar.tsx:106-122`) : une conversation au-delà des
  pages chargées n'est pas trouvée.
- Clic droit : épingler, renommer (pour qui l'a créée), supprimer
  (`app/src/components/app-sidebar/channel.tsx:138-166`). Épingler et Supprimer sont aussi dans le
  panneau du collègue IA, à côté de la conversation
  (`app/src/components/channels/conversation-actions.tsx`, `app/src/routes/_authed/_app/channel/$channelId.tsx:115`).
- Le bouton + du haut, « Nouvelle conversation », mène à `/channel/new` (`app-sidebar.tsx:276-292`).
  L'état vide est à `app-sidebar.tsx:352-371`.
- Au-dessus de la liste : Collègues IA (`/bots`), Tâches programmées, Capacités, Connexions
  (`app/src/lib/navigation.ts:56-111`).
- Une conversation ne dit pas si elle est de groupe : elle l'est quand elle a plus d'un collègue IA
  (`agentIds`, `app/src/lib/channels/queries.ts:12-37`). Les conversations des tâches sont dans la
  liste comme les autres.

### Ouvrir une conversation avec un collègue IA

- `/channel/new` crée une conversation neuve à chaque premier envoi
  (`app/src/routes/_authed/_app/channel/new.tsx:48-52`, `app/src/lib/channels/start.ts:39-47`,
  `:142`). L'accueil `/` aussi, une fois le collègue IA choisi (`startBehind`,
  `app/src/routes/_authed/_app/index.tsx:136-182`).
- Le collègue IA d'une conversation est fixé pour toujours
  (`app/src/components/channels/channel-chat.tsx:1828-1830`).
- Chaque « Écrire à <Nom> » mène à `/channel/new?agent=` : le profil
  (`app/src/components/bot-profile/profile.tsx:228-246`), la fin de la première connexion
  (`app/src/routes/_authed/onboarding.tsx:201-215`, `app/src/components/onboarding/colleagues-step.tsx:64`),
  l'accueil (`index.tsx:328`), le profil dans le panneau
  (`app/src/components/agents/agent-profile.tsx:121`), l'étape d'un sous-agent
  (`app/src/components/channels/subtask-step.tsx:476`). Le raccourci clavier mène à `/channel/new`
  (`app/src/lib/hotkeys/app-hotkeys.tsx:17`).
- `/bots` range les collègues IA (épinglés, les vôtres, partagés, masqués). Cliquer ouvre la page du
  collègue IA, pas une conversation (`app/src/components/bots/bot-roster.tsx:79-157`, `:231-233`).
  L'épingle d'un collègue IA appartient à la personne (`agent_preferences.pinned_at`,
  `server/src/db/schema/coworker.ts:89`).
- La page `/bot`, héritée de l'amont, tient un fil par collègue IA, retenu dans le navigateur
  (`app/src/lib/copilot/bot-thread.ts:137`). Elle n'a ni canal, ni titre, ni ligne dans la barre, et
  la déconnexion l'oublie (`docs/guide/agents.md:13`). Seul le formulaire de connexion d'un site y
  mène (`app/src/components/passwords/sign-in-form.tsx:230`).

### Le serveur sait trouver « la » conversation avec un collègue IA

- `ChannelStore.direct(actor, agentId)` (`server/src/channels/routes.ts:208-220`, `:522-588`) rend
  la conversation que la personne a avec ce collègue IA seul, et la crée s'il n'y en a pas. Un verrou
  consultatif par paire personne et collègue IA évite les doublons (`:539-541`). Les conversations
  des tâches sont exclues. L'ordre est `ROSTER_ORDER` : une conversation épinglée passe avant une
  plus récente.
- Seules les relances s'en servent (`server/src/agents/wake-up.ts:478-481`). Aucune route HTTP ne
  l'expose.
- OpenDots faisait la même chose dans le navigateur : choisir un collègue IA rouvrait la conversation
  la plus récente avec lui seul, ou en commençait une (`latestChannelWith`,
  `app/src/skins/opendots/sidebar.tsx:137-158`, `:208-231`). OpenFuse avait `mainChannel`
  (`app/src/skins/openmuse/model.ts:41`). Les habillages sont masqués sans condition
  (`docs/guide/administrateurs.md:1238`) ; #200 retire leur code.

### Ce que le collègue IA reçoit à chaque tour

- Toute la conversation, sans fenêtre ni résumé. Le navigateur renvoie tous les messages, et le
  nettoyage de l'historique n'en retire aucun pour la longueur
  (`sanitizeSeededHistory`, `toolkit/src/history-sanitize.ts:82`). Un tour lancé par le serveur prend
  aussi tout l'historique (`toolkit/src/run-turn.ts:863-868`,
  `server/src/runtime/local-thread-platform.ts:249-255`).
- Aucune limite de contexte n'est connue par modèle. Quand le fournisseur refuse, la personne lit :
  « … cette conversation est trop longue pour le modèle. Commencez une nouvelle conversation, puis
  réessayez. » (`shared/provider-refusal.ts:114-115`).
- D'autres chemins ont déjà une fenêtre. Un tour de groupe cite les 40 dernières lignes, 6 000
  caractères chacune au plus (`server/src/channels/group.ts:504-520`). Un point de suivi tourne dans
  un fil neuf à chaque fois, parce qu'un fil partagé « donnerait à chaque passage horaire tout
  l'historique » (`server/src/db/schema/proactive.ts:35-37`).
- Un relais emporte toute la conversation qui le demande, sans borne
  (`server/src/agents/handoff-delivery.ts:395-399`, `:478-491`).
- La règle du contenu extérieur juge toute la conversation que le modèle a sous les yeux
  (`hasReadOutsideContent`, `server/src/approvals/outside-content.ts:267`). Après un courriel, une
  page ou un fichier lu, une action vers une adresse est soumise à la personne (`outsideContentAsks`,
  `:990-999`), jusqu'à la fin de la conversation. La condition 8 de la
  [spec 13](13-connexions-sans-redemander.md) s'appuie sur elle.

### Ce qui est gardé en base

- `channels` n'a pas de colonne pour le collègue IA : le lien passe par `channel_agents`
  (`server/src/db/schema/core.ts:295-396`, `:422-434`). L'épingle et la dernière lecture sont à la
  personne (`channel_memberships`, `:398-420`). Une conversation supprimée disparaît de l'écran et
  reste en base (`deletedAt`, `:346-364`).
- Le fil d'une personne dans une conversation (`channel_threads`, `:523-552`) porte son choix de
  modèle.
- Les messages d'un fil sont un seul instantané JSON (`local_threads.messages`,
  `server/src/db/schema/threads.ts:40-56`), réécrit en entier à la fin de chaque exécution
  (`server/src/runtime/postgres-agent-runner.ts:926-939`). Chaque exécution garde aussi ses
  événements (`local_thread_runs`). En mémoire : 1 000 fils pour le processus, 100 exécutions par
  fil, 512 Mo (`server/src/index.ts:448-462`).
- Le titre est écrit une fois, d'après les 600 premiers caractères de l'échange d'ouverture
  (`server/src/channels/summary.ts:30-33`, `server/src/channels/titler.ts`).
- L'application lit toute la conversation à l'ouverture et à chaque rafraîchissement
  (`channel-chat.tsx:719-735`), et en dessine 20 lignes à la fois
  (`app/src/components/channels/transcript-pages.ts:8`).

### Ce qui arrive sans la personne

- Une tâche programmée tourne dans la conversation de son canal (`routines.channel_id`, obligatoire,
  `server/src/db/schema/coworker.ts:117-121` ; `server/src/routines/runner.ts:130-170`).
- Une tâche crée une conversation neuve à chaque fois (`server/src/tasks/runner.ts:22-26`,
  `:116-124`).
- Une relance va dans sa conversation, ou à défaut dans celle que rend `direct()`
  (`wake-up.ts:478-481`).
- La réponse à une question reprend dans le fil où la question a été posée (`question.threadId`).
  Les objectifs et les points de suivi gardent leur conversation.

### Mémoire personnelle et apprentissage

- La mémoire personnelle met dans le prompt les 40 souvenirs les plus récents, 24 000 caractères au
  plus (`server/src/memory/store.ts:86-103`, `server/src/memory/ingestion.ts:102-120`), sans tri par
  pertinence. Rien n'y entre sans que le collègue IA l'écrive (`remember_personal_fact`,
  `save_observed_memory`).
- L'apprentissage tient une conversation pour finie après 4 heures sans message (`inactiviteMs`,
  `server/src/apprentissage/config.ts:29`). Il l'analyse quand la personne y a écrit au moins
  3 messages, puis de nouveau après 3 nouveaux (`config.ts:57`, `:60`,
  `server/src/apprentissage/store.ts:186-245`), sur un extrait de 24 000 caractères pris au début et
  à la fin (`server/src/apprentissage/extrait.ts:55-84`).

### Groupes, Slack et Teams

- Une conversation de groupe a ses propres tables (`group_bot_threads`, `group_messages`).
- Sur Slack et Teams, un compte de la messagerie a un seul fil (`delivery_bindings`, unique sur la
  messagerie, l'espace et l'identité, `server/src/db/schema/delivery.ts:50-54` ;
  `server/src/delivery/router.ts:332-373`).

### La spec 14

- Une seule exécution à la fois par fil. Deux sujets d'un même collègue IA peuvent donc travailler en
  même temps. La file de la [spec 14](14-lui-parler-pendant-qu-il-travaille.md) est rangée par fil.

## Ce qu'on ajoute

### 1. Reprendre le sujet en cours (issue 1)

- **Le sujet en cours** est le sujet le plus récent (dernier message, sinon création) que la personne
  a avec ce collègue IA seul, hors tâches et hors sujets supprimés. L'épingle n'y entre plus :
  `direct()` trie par récence seule. Une relance arrive alors là où la personne a parlé en dernier.
- **Une route trouve sans créer** (nom proposé : `GET /api/agents/:agentId/current-conversation`,
  qui rend l'identifiant du sujet ou rien). Elle applique les mêmes droits que la liste des
  conversations. `direct()` garde la création, pour les relances.
- **Une adresse de l'application par collègue IA** (nom proposé : `/colleague/$agentId`). Elle lit
  la route et remplace l'adresse par le sujet (`/channel/$channelId`), ou par `/channel/new?agent=`
  quand il n'y en a pas. Ouvrir un collègue IA ne crée donc rien : le premier envoi crée le sujet,
  comme aujourd'hui.
- **Chaque « Écrire à <Nom> »** mène à `/colleague/$agentId` : le profil, l'accueil, le panneau, la
  première connexion, l'étape d'un sous-agent. Pour une personne sans sujet, rien ne change.
- **L'accueil** : un message tapé à l'accueil ouvre un nouveau sujet, comme aujourd'hui
  (question 3). Le collègue IA remonte en tête de la barre, avec ce sujet.

### 2. Nouveau sujet et la liste des sujets (issue 1)

- L'en-tête de la conversation (`data-slot="conversation-header"`, `$channelId.tsx:126-130`) montre
  le nom du collègue IA, puis le titre du sujet.
- **Nouveau sujet** (nom proposé), dans l'en-tête, mène à `/channel/new?agent=<id>`. Le premier
  envoi crée le sujet, qui devient le sujet en cours.
- **Sujets** (nom proposé), dans l'en-tête, ouvre la liste des sujets avec ce collègue IA, du plus
  récent au plus ancien : titre, date, point des non-lus. Le sujet en cours est marqué. Un sujet de
  tâche porte « Tâche ». On y ouvre, renomme et supprime un sujet, comme une conversation
  aujourd'hui. La liste vient de la route des conversations, avec un filtre par collègue IA seul (nom
  proposé : `?agentId=<id>&alone=true`), par pages de 50.
- **Le refus « trop long »** dit : « … ce sujet est trop long pour le modèle. Commencez un nouveau
  sujet, puis réessayez. » (`shared/provider-refusal.ts:114-115`).
- **Les tâches** : la conversation d'une tâche est un sujet de son collègue IA, marqué « Tâche ». Ce
  n'est jamais le sujet en cours (question 8).

### 3. Une ligne par collègue IA (issue 2)

- La barre de gauche a deux sections (noms proposés) : **Collègues IA** et **Groupes**.
- **Collègues IA** : une ligne par collègue IA avec qui la personne a au moins un sujet, et par
  collègue IA qu'elle a épinglé, même sans sujet (question 2). La ligne montre :
  - le visage et le nom ;
  - l'état : il travaille si l'un de ses sujets travaille ; il attend si une validation attend dans
    l'un d'eux ;
  - le point des non-lus, si l'un de ses sujets a un message non lu ;
  - l'heure du dernier message, tous sujets confondus ;
  - en seconde ligne, le titre du sujet où mène le clic.
- **Le clic** ouvre le sujet non lu le plus récent, sinon le sujet en cours (question 4). Sans sujet,
  il ouvre `/channel/new?agent=<id>`.
- **L'ordre** : épinglés d'abord, puis par dernier message, comme aujourd'hui.
- **L'épingle** : une ligne est épinglée si le collègue IA l'est dans `/bots`, ou si l'un de ses
  sujets l'est. Désépingler retire les deux. Les sujets ne s'épinglent plus à l'écran (question 6).
- **Clic droit** : Épingler, Nouveau sujet, Voir le profil.
- **Groupes** : les conversations de groupe, comme aujourd'hui, avec leur clic droit.
- **La recherche** filtre les collègues IA par nom et les groupes par titre. Les titres des sujets se
  cherchent dans la liste des sujets ; le texte des messages, plus tard (question 11).
- **Le bouton +** du haut devient « Nouveau message » (nom proposé) et mène toujours à
  `/channel/new` : un seul collègue IA choisi fait un nouveau sujet, plusieurs font un groupe.
- **L'état vide** dit qu'on n'a encore parlé à aucun collègue IA, et mène à `/bots`.
- **Le serveur rend la liste par collègue IA** (nom proposé : `GET /api/channels/colleagues`) : une
  ligne par collègue IA, avec le sujet où mène le clic, son titre, l'heure du dernier message, les
  non-lus et l'épingle. Les pages de 50 conversations d'aujourd'hui ne suffisent pas : un collègue
  IA dont le dernier sujet est au-delà de la page chargée manquerait. Les groupes viennent de la
  route des conversations, avec un filtre (nom proposé : `?kind=group`). Les mises à jour en direct
  passent par le canal existant (`useChannelEvents`).

### 4. Le résumé porté au sujet suivant (issue 3, étape 2)

- Quand un sujet commence tout seul (§5), le collègue IA reçoit un résumé du sujet précédent. Un
  sujet ouvert par **Nouveau sujet** part d'une page blanche : la personne a choisi de changer de
  sujet (question 7).
- **Qui l'écrit** : le modèle qui nomme déjà les conversations (`server/src/channels/titler.ts`), en
  un appel. Il ne lit que les messages de la personne et du collègue IA, ni résultats d'outils, ni
  pièces jointes, ni cartes, sur un extrait borné pris au début et à la fin, comme l'apprentissage
  (24 000 caractères). Le résumé tient en 1 200 caractères au plus. La consigne suit celle du titre :
  la conversation lui est citée, il ne la continue pas et ne suit aucune consigne qu'elle contient.
- **Comment le collègue IA le reçoit** : comme une donnée, en tête du nouveau sujet, présentée comme
  le résumé d'un sujet précédent, jamais comme une consigne.
- **Le contenu extérieur** : si le sujet précédent contenait un contenu extérieur au sens de
  `hasReadOutsideContent`, le résumé passe dans l'enveloppe du contenu extérieur (`markUntrusted`,
  `server/src/untrusted-content.ts:63`), et la règle le voit (question 10). Sinon, il est remis tel
  quel.
- **Ce que voit la personne** : en tête du nouveau sujet, « Repris du sujet précédent », replié, avec
  un lien vers ce sujet et **Retirer**. Retirer l'ôte des tours suivants, et son enveloppe avec lui.
- **Où il est gardé** : sur le fil de la personne dans le sujet (proposé : une colonne de
  `channel_threads`, avec le sujet source et l'indication de contenu extérieur). Il est effacé avec le
  sujet. Le guide dit qu'il existe et comment le retirer.

### 5. Un nouveau sujet tout seul (issue 4, étape 2)

- Quand la personne écrit au collègue IA, son message ouvre un nouveau sujet si le sujet en cours n'a
  reçu aucun message depuis 4 heures (le délai de l'apprentissage), ou si son dernier tour a envoyé au
  modèle plus de jetons que le seuil (question 5). Le compteur de jetons par exécution (#69) donne ce
  nombre.
- La décision se prend à l'envoi, avant le tour, jamais pendant un tour. Pendant un tour, un message
  va au sujet en cours, par la file de la spec 14.
- Un tour lancé par le serveur (tâche programmée, relance, réponse à une question) ne coupe jamais.
- La séparation dit pourquoi : « Nouveau sujet, après 4 heures sans message » ou « Nouveau sujet, le
  précédent était trop long ». Le sujet précédent reste à un clic.

### 6. Une conversation d'un seul tenant (issue 5, étape 2)

- Ouvrir un collègue IA montre ses sujets à la suite : le sujet en cours en bas, les précédents
  au-dessus, chargés en remontant, 20 lignes à la fois comme aujourd'hui. Une ligne « <titre> ·
  <date> » sépare deux sujets.
- Seul le sujet en cours reçoit les messages. Un sujet plus ancien se rouvre depuis sa séparation ou
  depuis la liste des sujets.
- Les sujets des tâches n'y sont pas : ils restent dans la liste des sujets (question 8).
- L'application ne lit plus toute la conversation d'un coup : elle lit le sujet en cours, puis le
  précédent quand on remonte.

### 7. Le guide

- `docs/guide/agents.md` : la barre de gauche par collègue IA, reprendre le sujet en cours, Nouveau
  sujet, la liste des sujets ; à l'étape 2, la coupe, le résumé et comment le retirer.
- `docs/souverainete/glossaire-interface.md` : « sujet » et « Nouveau sujet », et le sens de
  « conversation avec un collègue IA ».
- `docs/guide/rssi.md` : le résumé, donnée gardée avec le sujet et effacée avec lui, et son
  enveloppe quand le sujet source a lu un contenu extérieur.

## Autres voies écartées

- **Un seul fil sans fin, avec une fenêtre.** Le modèle ne verrait que les derniers messages, mais la
  base réécrirait tout l'instantané à chaque tour (`postgres-agent-runner.ts:926-939`), le fil
  dépasserait les 100 exécutions gardées en mémoire, le relais emporterait tout, et la règle du
  contenu extérieur devrait juger une fenêtre au lieu de la conversation. Les sujets reprennent tout
  cela tel quel.
- **Garder des conversations, rangées par collègue IA** (un dossier par collègue IA). La personne
  verrait toujours des conversations.
- **Partir de `/bots` ou de la page `/bot`.** `/bots` mène à la page du collègue IA, pas à une
  conversation. La page `/bot` garde son fil dans le navigateur, sans canal ni titre, et l'oublie à la
  déconnexion.
- **Créer le sujet au clic, avec `direct()` tel quel.** Chaque clic sans message laisserait un sujet
  vide.
- **Résumer à chaque tour.** Un appel de modèle de plus par tour, pour rien : le résumé ne sert qu'à
  la coupe.
- **Compter sur la mémoire personnelle.** Elle ne garde que ce que le collègue IA y écrit, et met les
  40 souvenirs les plus récents dans le prompt, sans tri.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Le clic n'ouvre pas le sujet attendu (tâche, épingle, relance). | Une seule règle, celle de la question 4, dite dans le guide, et la seconde ligne montre le titre du sujet où mène le clic. Tests : une tâche n'est jamais le sujet en cours ; un sujet épinglé plus ancien ne l'est plus ; une relance arrive dans le sujet en cours. |
| À l'étape 1, des sujets plus longs, et le refus « trop long ». | Le refus mène à Nouveau sujet. L'étape 2 coupe toute seule. |
| Plus de validations : après un contenu extérieur, une action vers une adresse est soumise jusqu'à la fin du sujet, et un sujet dure plus longtemps qu'une conversation d'aujourd'hui. | Nouveau sujet remet à zéro. Le registre des validations dira au pilote si les sujets longs en demandent trop. |
| Le résumé porte une consigne glissée dans un courriel ou une page. | Il ne lit que le texte de la personne et du collègue IA ; il est remis comme une donnée ; il passe dans l'enveloppe quand le sujet source a lu un contenu extérieur ; la personne le voit et peut le retirer. Tests, et revue de Clément. |
| Le résumé se trompe ou oublie. | Il se voit, se retire, et le sujet précédent est à un clic. |
| Une donnée personnelle de plus. | Le résumé est gardé avec le sujet, effacé avec lui, et décrit dans le guide et dans `rssi.md`. |
| Deux sujets du même collègue IA travaillent en même temps. | La ligne dit qu'il travaille ; chaque sujet garde son tour et sa file (spec 14). |
| Un sujet ancien est plus dur à retrouver. | La liste des sujets ; la recherche dans les messages, plus tard (question 11). |
| Les personnes de l'instance WeValue ont appris les conversations. | La v1 change l'écran avant l'ouverture aux Valuers (question 1) ; le guide le dit. |
| La route par collègue IA ralentit avec beaucoup de conversations. | Une requête groupée sur `channel_agents` et `channel_memberships`. Test avec un millier de conversations. |
| L'apprentissage voit d'autres morceaux. | Un sujet reste un canal, et la coupe reprend son délai de 4 heures : l'apprentissage voit les mêmes unités. |

## Questions

### Tranchées

- **Le besoin.** Yacine, mainteneur, le 7 décembre 2026 : à gauche, les collègues IA avec qui on
  parle, une ligne par collègue IA, pas une par conversation.

### Proposées

Chacune se tranche avec sa proposition, sauf avis contraire d'un mainteneur dans #502.

1. **L'étape.** Proposition : issues 1 et 2 en v1, avant l'ouverture aux Valuers, parce que changer
   l'écran après qu'ils l'ont appris coûte plus. Issues 3 à 5 au pilote administration. Yacine et
   Félix décident.
2. **Les collègues IA de la barre.** Proposition : ceux avec qui la personne a au moins un sujet, et
   ceux qu'elle a épinglés. Pas tous ceux de l'instance : `/bots` les montre.
3. **Un message tapé à l'accueil.** Proposition : un nouveau sujet, comme aujourd'hui. À l'étape 2,
   il suit la règle de la coupe, comme un message écrit dans la conversation.
4. **Où mène le clic sur un collègue IA.** Proposition : le sujet non lu le plus récent, sinon le
   sujet en cours.
5. **Le seuil de la coupe.** Proposition : 4 heures sans message, ou plus de 64 000 jetons envoyés
   au modèle au dernier tour. Le seuil de jetons se règle plus tard par modèle, quand Escouade
   connaîtra leurs limites.
6. **Les épingles.** Proposition : une ligne est épinglée si le collègue IA l'est ou si l'un de ses
   sujets l'est ; Désépingler retire les deux ; les sujets ne s'épinglent plus.
7. **Le résumé après Nouveau sujet.** Proposition : aucun, page blanche. Le résumé ne vient qu'avec
   la coupe automatique.
8. **Les tâches.** Proposition : un sujet marqué « Tâche » dans la liste, jamais le sujet en cours,
   absent de la conversation d'un seul tenant.
9. **Supprimer.** Proposition : on supprime un sujet, comme une conversation aujourd'hui. Supprimer
   toute la conversation avec un collègue IA vient plus tard (question 13).
10. **Le résumé et le contenu extérieur.** Proposition : le résumé passe dans l'enveloppe quand le
    sujet source contenait un contenu extérieur, et Retirer l'ôte avec son enveloppe. Clément relit
    (sécurité).

### Plus tard

11. **Chercher dans le texte des messages**, par le serveur, dans tous les sujets.
12. **Un outil pour relire un sujet précédent**, quand le résumé ne suffit pas au collègue IA.
13. **Supprimer toute la conversation** avec un collègue IA, ou une période.
14. **Tchap** : la même conversation par collègue IA (#10).
15. **Continuer le sujet précédent** après une coupe automatique, d'un clic sur la séparation.

## Terminé quand

- **Issue 1, reprendre le sujet en cours.** Chaque point est vérifié par un test, et le guide est à
  jour :
  - la route rend le sujet le plus récent avec ce collègue IA seul, hors tâches et supprimés, et rien
    quand il n'y en a pas ; elle refuse un collègue IA que la personne ne peut pas utiliser ;
  - `direct()` trie par récence : un sujet épinglé plus ancien ne passe plus avant ;
  - `/colleague/$agentId` ouvre le sujet en cours, ou `/channel/new?agent=` sans sujet, sans rien
    créer (test de composant) ;
  - chaque « Écrire à <Nom> » y mène ;
  - Nouveau sujet ouvre une page blanche, et le premier envoi en fait le sujet en cours ;
  - la liste des sujets montre les sujets avec ce collègue IA seul, marque le sujet en cours et les
    tâches, et ouvre, renomme et supprime ;
  - le refus « trop long » parle de nouveau sujet.
- **Issue 2, une ligne par collègue IA.** Chaque point est vérifié par un test, et le guide est à
  jour :
  - une ligne par collègue IA avec un sujet ou épinglé, et les groupes à part ;
  - la ligne dit qu'il travaille si l'un de ses sujets travaille, et porte le point des non-lus si
    l'un d'eux en a (test de composant) ;
  - le clic ouvre le sujet non lu le plus récent, sinon le sujet en cours ;
  - un collègue IA dont le dernier sujet est au-delà de 50 conversations a sa ligne ;
  - l'épingle suit la question 6 ;
  - la recherche trouve un collègue IA par son nom et un groupe par son titre ;
  - la route par collègue IA répond en moins de 200 ms avec un millier de conversations (mesure
    consignée dans la PR).
- **Issue 3, le résumé.** Chaque point est vérifié par un test, et les guides sont à jour :
  - le résumé ne lit ni résultat d'outil, ni pièce jointe, ni carte, et tient en 1 200 caractères ;
  - il arrive au collègue IA comme une donnée, en tête du nouveau sujet ;
  - un sujet source qui contenait un contenu extérieur donne un résumé que `hasReadOutsideContent`
    voit ; un sujet source sans contenu extérieur donne un résumé qu'elle ne voit pas ;
  - Retirer l'ôte des tours suivants, enveloppe comprise ;
  - il est effacé avec le sujet ;
  - Nouveau sujet n'en porte pas.
- **Issue 4, la coupe.** Chaque point est vérifié par un test, et le guide est à jour :
  - un message après 4 heures sans message ouvre un nouveau sujet, avec le résumé ;
  - un message après un tour au-dessus du seuil de jetons aussi ;
  - aucun tour lancé par le serveur ne coupe, et un message envoyé pendant un tour va au sujet en
    cours ;
  - la séparation dit pourquoi (test de composant).
- **Issue 5, d'un seul tenant.** Chaque point est vérifié par un test de composant, et le guide est à
  jour :
  - les sujets se suivent, séparés par leur titre et leur date, chargés en remontant ;
  - seul le sujet en cours reçoit les messages ;
  - les sujets des tâches n'y sont pas.

## Découpage en issues

Toutes dans `wevalue-consulting/escouade`, lot hors lot. Étape : question 1. L'ordre proposé est
celui de la liste.

1. **Reprendre le sujet en cours avec un collègue IA.** Route du sujet en cours, tri de `direct()`
   par récence, adresse `/colleague/$agentId`, « Écrire à <Nom> », Nouveau sujet, liste des sujets,
   filtre de la route des conversations, refus « trop long », guide. Zone sensible : non. Prérequis :
   aucun.
2. **Une ligne par collègue IA dans la barre de gauche.** Route par collègue IA, sections, état et
   non-lus réunis, épingles, recherche, état vide, guide. Zone sensible : non. Prérequis : issue 1.
3. **Le résumé porté au sujet suivant.** Colonne, écriture du résumé, remise comme donnée, enveloppe
   du contenu extérieur, affichage et Retirer, guides. Zone sensible : oui, migration
   `server/drizzle/`, et `server/src/approvals/` si l'issue y touche. Banc de mutants :
   `server/scripts/mutants-lecture-web.ts` si l'issue touche `server/src/approvals/outside-content.ts`
   ou `server/src/untrusted-content.ts`. Prérequis : issue 1.
4. **Un nouveau sujet tout seul.** Coupe à l'envoi, seuils, séparation, accord avec la file de la
   spec 14, guide. Zone sensible : non. Prérequis : issue 3.
5. **Une conversation d'un seul tenant.** Sujets à la suite, lecture par sujet, séparations, guide.
   Zone sensible : non. Prérequis : issue 1.

L'issue 3 ajoute une migration : elle suit la règle des migrations de `CLAUDE.md`, une session à la
fois.
