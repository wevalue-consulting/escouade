<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 15 · Une conversation par collègue IA

Statut : en revue. Écrite le 7 décembre 2026
([#502](https://github.com/wevalue-consulting/escouade/issues/502)), puis relue le même jour par un
agent qui ne l'avait pas écrite (3 bloquants, 9 points majeurs), et corrigée selon ce retour. La
session de pilotage de Yacine l'a relue sur la PR #504 (2 bloquants, dans la règle du pointeur), et
elle est corrigée selon ce retour. Yacine, mainteneur, a posé le besoin : à gauche, il veut voir les
collègues IA avec qui il parle, pas des conversations, parce que « dans la vraie vie, on n'a pas des
conversations différentes avec le même collègue ». L'issue parle d'un « fil » ; le glossaire de
l'interface garde « conversation » et écarte « fil » (`docs/souverainete/glossaire-interface.md`),
d'où le titre. Les références au code sont relues sur `main` au commit `22ba2ac`.

Étape (question 1, tranchée le 7 décembre 2026) : v1, avant l'ouverture aux Valuers, pour la ligne
par collègue IA et la reprise du sujet en cours (issues 1 et 2) ; pilote administration pour le
résumé, la coupe automatique et la conversation d'un seul tenant (issues 3 à 5). Décision de
Yacine, confiée à la session qui a écrit la spec, confirmée par Félix le 7 décembre 2026.
Lot : hors lot.

Mots de cette spec :

- **La conversation avec un collègue IA** : tout ce qu'une personne et un collègue IA se sont dit,
  seuls tous les deux. Il y en a une par personne et par collègue IA. Une conversation qui n'a qu'un
  collègue IA n'a pas d'autre membre : on n'ajoute des personnes qu'à un groupe
  (`server/src/channels/group.ts:718-722`, `server/src/index.ts:2546`).
- **Sujet** (nom proposé) : une partie de cette conversation. C'est ce qu'on appelle aujourd'hui une
  conversation avec un seul collègue IA : un canal (`channels`) qui n'a que lui, avec son fil
  d'exécution. Le code garde ses noms ; l'écran change.
- **Sujet en cours** : le sujet où la personne a écrit en dernier à ce collègue IA, hors tâches
  confiées (§1). C'est là
  qu'on écrit, et là que mène un clic sur le collègue IA.
- **Conversation de groupe** : inchangée, une par groupe.
- **Fil** : ici, comme dans la spec 14, le fil d'exécution d'une conversation (`thread`), pas le fil
  d'un sous-agent du vocabulaire des specs. Il n'apparaît pas à l'écran.

## Pourquoi

La barre de gauche liste des conversations. Une personne qui parle chaque jour à la même collègue IA
y voit une ligne par conversation : « Note sur le budget », « Relance du fournisseur », « Résumé du
comité », chacune avec le même visage. Pour reprendre où elle en était, elle cherche parmi ces
lignes. Chaque « Écrire à <Nom> » ouvre une conversation neuve, où la collègue IA ne sait rien de la
veille, hormis sa mémoire personnelle. Chaque tâche confiée ajoute sa propre ligne.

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
4. **Une conversation qui se lit d'un seul tenant** (issues 3 à 5). Les sujets se suivent à l'écran.
   Un nouveau sujet commence tout seul après une longue pause, ou quand le sujet devient trop long,
   et le collègue IA en garde un résumé.
5. **Sans reprise de données.** Les conversations d'aujourd'hui deviennent des sujets telles
   quelles. Tâches programmées, relances, questions et relais arrivent où ils arrivent aujourd'hui.

Non-objectifs :

- **Un seul fil d'exécution sans fin par collègue IA.** Le modèle a une limite, et la base réécrit
  toute la conversation à chaque tour (voir « Autres voies écartées »).
- **Les conversations de groupe.** Elles restent une par groupe : on y réunit des collègues IA pour
  une affaire.
- **Fusionner les conversations existantes** en une seule.
- **Une mémoire tirée des conversations.** Le résumé ne sert qu'au sujet suivant. La mémoire
  personnelle reste celle d'aujourd'hui.
- **Chercher dans le texte des messages** (question 13).
- **Slack, Teams et Tchap.** Un compte de ces messageries a déjà un seul fil (voir « Groupes, Slack
  et Teams »).
- **Les habillages** (OpenDots, OpenDuet, OpenFuse) : masqués, et retirés par #200.
- **La page `/bot`**, héritée de l'amont (voir « Ouvrir une conversation avec un collègue IA »).

## Ce qui existe déjà

### La barre de gauche

- Elle liste des conversations, pas des collègues IA
  (`app/src/components/app-sidebar/app-sidebar.tsx:232`, `pinnedFirst` à `:249`). L'ordre vient du
  serveur : épinglées d'abord, puis par dernier message, puis par identifiant (`ROSTER_ORDER`,
  `server/src/channels/routes.ts:186-192`). L'heure du dernier message vient de l'horloge du
  navigateur qui l'a envoyé (`routes.ts:839-845`).
- Une ligne montre le visage, le nom du collègue IA, « En cours » ou l'heure, le point des non-lus,
  l'épingle, puis le titre (`app/src/components/app-sidebar/channel-item-content.tsx:40-83`).
- L'état du collègue IA sur la ligne : il travaille d'après `busy` et `work` de la ligne
  (`app-sidebar.tsx:216-221`) ; il attend une validation d'après les cartes en attente, par fil et
  par collègue IA (`waitingKey`, `app/src/lib/agents/colleague-state.ts:222-224`) ; « a fini » est
  tenu par le composant (`colleague-state.ts:180-215`).
- La liste vient par pages de 50, 200 au plus (`routes.ts:120`, `:123`). La recherche filtre dans le
  navigateur les lignes déjà chargées, par titre, résumé, ouverture et dernier message
  (`app-sidebar.tsx:96-122`) : une conversation au-delà des pages chargées n'est pas trouvée.
- Clic droit : épingler, renommer (pour qui l'a créée), « Supprimer la conversation… »
  (`app/src/components/app-sidebar/channel.tsx:138-166`). Le panneau du collègue IA, à côté de la
  conversation, a une section « Cette conversation » avec Épingler et Supprimer
  (`app/src/components/channels/conversation-actions.tsx:51`, `:58-70`), et un bouton « Nouvelle
  conversation » (`app/src/components/agents/agent-profile.tsx:118-125`).
- Le bouton + du haut, « Nouvelle conversation », mène à `/channel/new` (`app-sidebar.tsx:276-292`).
  L'état vide est à `app-sidebar.tsx:352-371`.
- En pied de barre, sous la liste : Collègues IA (`/bots`), Tâches programmées, Capacités,
  Connexions (`app-sidebar.tsx:391-415`, entrées dans `app/src/lib/navigation.ts:56-84`).
- Une conversation ne dit pas si elle est de groupe : elle l'est quand elle a plus d'un collègue IA
  (`agentIds`, `app/src/lib/channels/queries.ts:12-37`). Celle d'une tâche confiée est dans la liste,
  marquée `task` (`routes.ts:713`, `queries.ts:103-106`).

### Ouvrir une conversation avec un collègue IA

- `/channel/new` crée une conversation neuve à chaque premier envoi
  (`app/src/routes/_authed/_app/channel/new.tsx:48-52`, `app/src/lib/channels/start.ts:39-47`,
  `:142`). L'adresse se recompose en `beforeLoad` avec `redirect({ replace: true })`
  (`new.tsx:86-96`). L'accueil `/` crée aussi une conversation, une fois le collègue IA choisi
  (`startBehind`, `app/src/routes/_authed/_app/index.tsx:136-182`).
- Le collègue IA d'une conversation est fixé pour toujours
  (`app/src/components/channels/channel-chat.tsx:1828-1830`).
- Mènent à `/channel/new?agent=` :
  - « Écrire à <Nom> » du profil (`app/src/components/bot-profile/profile.tsx:228-246`) et de la
    première connexion (`app/src/components/onboarding/colleagues-step.tsx:64`), et la fin de la
    première connexion (`app/src/routes/_authed/onboarding.tsx:201-215`) ;
  - les cartes de collègues IA de l'accueil (`index.tsx:328`) ;
  - le bouton « Nouvelle conversation » du panneau (`agent-profile.tsx:121`) ;
  - « Demander à <Nom> », dans l'étape d'un sous-agent, qui confie un texte à la nouvelle
    conversation par l'état de l'adresse (`app/src/components/channels/subtask-step.tsx:463-479`,
    lu par `new.tsx:140-141`).
- Le raccourci clavier mène à `/channel/new` (`app/src/lib/hotkeys/app-hotkeys.tsx:17`).
- `/bots` range les collègues IA (épinglés, les vôtres, partagés, masqués). Cliquer ouvre la page du
  collègue IA, pas une conversation (`app/src/components/bots/bot-roster.tsx:79-157`, `:231-233`).
  L'épingle et le masquage d'un collègue IA appartiennent à la personne (`agent_preferences`,
  `pinned_at` et `hidden_at`, `server/src/db/schema/coworker.ts:88-89`). Un collègue IA assigné à la
  personne compte comme épinglé (`app/src/lib/agents/roster.ts:25-26`).
- Un collègue IA supprimé, ou que la personne ne peut plus utiliser, est refusé à la lecture
  (`server/src/agents/profile-store.ts:475-487`) ; ses conversations restent lisibles
  (`channel-chat.tsx:1818-1821`).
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
- Seules les relances s'en servent, quand la leur n'est pas donnée
  (`server/src/agents/wake-up.ts:478-481`). Aucune route HTTP ne l'expose.
- OpenDots faisait la même chose dans le navigateur : choisir un collègue IA rouvrait la conversation
  la plus récente avec lui seul, ou en commençait une (`latestChannelWith`,
  `app/src/skins/opendots/sidebar.tsx:137-158`, `:208-231`). OpenFuse avait `mainChannel`
  (`app/src/skins/openmuse/model.ts:41`). Les habillages sont masqués sans condition
  (`docs/guide/administrateurs.md:1238`) ; #200 retire leur code.

### Ce que le collègue IA reçoit à chaque tour

- Toute la conversation, sans fenêtre ni résumé. Le navigateur renvoie tous les messages, et le
  nettoyage de l'historique n'en retire aucun pour la longueur
  (`sanitizeSeededHistory`, `toolkit/src/history-sanitize.ts:82`). Une ligne `system` n'arrive pas
  au modèle : `BuiltInAgent` la retire (`history-sanitize.ts:96-102`). Un tour lancé par le serveur
  prend aussi tout l'historique (`toolkit/src/run-turn.ts:863-868`,
  `server/src/runtime/local-thread-platform.ts:249-255`).
- Aucune limite de contexte n'est connue par modèle. Quand le fournisseur refuse, la personne lit
  « … cette conversation est trop longue pour le modèle. Commencez une nouvelle conversation, puis
  réessayez. », ou, pour une demande trop volumineuse, « … Retirez des pièces jointes ou commencez
  une nouvelle conversation, puis réessayez. » (`shared/provider-refusal.ts:114-117`). Ces textes
  servent aussi aux groupes, aux tâches et aux consultations (`server/src/agents/provider-refusal.ts`,
  `server/src/agents/equipe.ts:33`).
- D'autres chemins ont déjà une fenêtre. Un tour de groupe cite les 40 dernières lignes, 6 000
  caractères chacune au plus (`server/src/channels/group.ts:504-520`). Un relais retour n'emporte que
  les derniers messages (`server/src/agents/handoff-delivery.ts:475`). Un point de suivi tourne dans
  un fil neuf à chaque fois, parce qu'un fil partagé « donnerait à chaque passage horaire tout
  l'historique » (`server/src/db/schema/proactive.ts:35-37`).
- Un relais vers l'avant emporte toute la conversation qui le demande, sans borne
  (`handoff-delivery.ts:395-399`, `:478-491`).
- La règle du contenu extérieur juge toute la conversation que le modèle a sous les yeux
  (`hasReadOutsideContent`, `server/src/approvals/outside-content.ts:267`, et `:31-36`). Après un
  courriel, une page ou un fichier lu, une action vers un site pas encore ouvert dans la conversation,
  ou vers une adresse à longue chaîne de requête, est soumise à la personne (`outsideContentAsks`,
  `:991-1003`, règle à `:48-53`), jusqu'à la fin de la conversation. Une phrase fixe du serveur suffit
  à la déclencher : `OUTSIDE_CONTENT_INHERITED` (`:88`) pour la conversation qui a lancé une tâche,
  `GROUP_TRANSCRIPT` (`:96`) pour la transcription d'un groupe. La condition 8 de la
  [spec 13](13-connexions-sans-redemander.md) s'appuie sur cette règle. Une navigation envoyée par le
  navigateur est jugée sur la conversation qu'il joint (`directNavigationNeedsConversation`,
  `:1017-1047`).
- « Pour cette conversation », sur une carte de validation, est rangé par fil
  (`server/src/approvals/store.ts:224-232`).

### Ce qui est gardé en base

- `channels` n'a pas de colonne pour le collègue IA : le lien passe par `channel_agents`
  (`server/src/db/schema/core.ts:295-396`, `:422-434`). L'épingle et la dernière lecture sont à la
  personne (`channel_memberships`, `:398-420`). Une conversation supprimée disparaît de l'écran et
  reste en base (`deletedAt`, `:359-364`).
- Le fil d'une personne dans une conversation (`channel_threads`, `:518-552`, commentaire compris)
  porte son choix de modèle.
- Les messages d'un fil sont un seul instantané JSON (`local_threads.messages`,
  `server/src/db/schema/threads.ts:40-56`), réécrit en entier à la fin de chaque exécution, avec
  l'heure du serveur (`server/src/runtime/postgres-agent-runner.ts:926-939`). Le runner garde à leur
  place les messages en base que l'instantané n'a pas (`:278-336`). Chaque exécution garde aussi ses
  événements (`local_thread_runs`). En mémoire : 1 000 fils pour le processus, 100 exécutions par
  fil, 512 Mo (`server/src/index.ts:448-462`).
- Le titre est écrit une fois, d'après les 600 premiers caractères de l'échange d'ouverture
  (`server/src/channels/summary.ts:30-33`, `server/src/channels/titler.ts`). Sans clé, le titreur ne
  rend rien.
- L'application lit toute la conversation à l'ouverture et à chaque rafraîchissement
  (`channel-chat.tsx:719-735`), et en dessine 20 lignes à la fois
  (`app/src/components/channels/transcript-pages.ts:8`).
- Le compteur de jetons de #69 additionne les jetons d'entrée de tous les pas d'une exécution
  (`toolkit/src/copilotkit/run-usage.ts:14-23`) : il ne dit pas la taille de la conversation. Il est
  vide pour un collègue IA externe qui ne rend pas son usage
  (`server/src/db/schema/consommation.ts:19-21`).

### Ce qui arrive sans la personne

- Une tâche programmée tourne dans la conversation de son canal (`routines.channel_id`, obligatoire,
  `server/src/db/schema/coworker.ts:117-121` ; `server/src/routines/runner.ts:130-170`). Créée dans
  une conversation, elle y poste à chaque fois (`server/src/routines/store.ts:170-172`).
- Une tâche confiée crée une conversation neuve à chaque fois (`server/src/tasks/runner.ts:22-26`,
  `:116-124`).
- Une relance va dans sa conversation, ou à défaut dans celle que rend `direct()`
  (`wake-up.ts:478-481`).
- La réponse à une question reprend dans le fil où la question a été posée (`question.threadId`).
  Les objectifs et les points de suivi gardent leur conversation. Un tour repris après une validation
  reprend dans son fil.
- Chacun de ces chemins écrit un message, donc avance l'heure du dernier message de sa conversation.

### Mémoire personnelle et apprentissage

- La mémoire personnelle met dans le prompt les 40 souvenirs les plus récents, 24 000 caractères au
  plus (`server/src/memory/store.ts:86-103`, `server/src/memory/ingestion.ts:102-120`), sans tri par
  pertinence. La personne y écrit (`server/src/memory/routes.ts:39`), des sources d'applications
  l'alimentent (`:61`), et rien d'une conversation n'y entre sans que le collègue IA l'écrive.
- L'apprentissage tient une conversation pour finie après 4 heures sans message (`inactiviteMs`,
  `server/src/apprentissage/config.ts:29`). Il l'analyse quand la personne y a écrit au moins
  3 messages et 400 caractères, puis de nouveau après 3 nouveaux messages (`config.ts:57-60`,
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
- Un message tapé pendant qu'une question du collègue IA attend en est la réponse
  (`channel-chat.tsx:1833-1841`).

## Ce qu'on ajoute

### 1. Le sujet en cours (issue 1)

- **Un pointeur, tenu par le serveur.** Le sujet en cours est celui où la personne a écrit en
  dernier à ce collègue IA. Le serveur le retient pour chaque personne et chaque collègue IA (nom
  proposé : colonne `current_channel_id` de `agent_preferences`), avec l'heure de son dernier message,
  à l'horloge du serveur (nom proposé : `current_channel_at`). Il le pose quand la personne envoie un
  message dans un sujet, ou en crée un, et rien d'autre ne le déplace : ni une tâche programmée, ni un
  relais, ni une relance, ni la reprise après une validation. L'heure du navigateur n'y entre pas.
- **Seulement sur un sujet.** Le pointeur ne se pose jamais sur la conversation d'une tâche confiée,
  ni sur une conversation de groupe, même quand la personne y écrit.
- **Un pointeur vers un sujet supprimé est ignoré.** Supprimer le sujet en cours, depuis la liste des
  sujets, ramène donc au repli : ni l'adresse du collègue IA, ni `direct()` ne lisent une conversation
  supprimée.
- **Sans pointeur, ou quand il est ignoré**, le sujet en cours est la conversation la plus récente de
  la personne avec ce collègue IA seul, hors tâches confiées et hors conversations supprimées. Pour
  une conversation d'avant cette spec, rien n'est repris en base.
- **Une seule fonction du serveur** calcule le sujet en cours. La barre de gauche, l'adresse du
  collègue IA et `direct()` la lisent. Une relance sans conversation arrive donc dans le sujet en
  cours.
- **Ce qui arrive sans la personne reste dans son sujet** : une tâche programmée dans le sien, la
  réponse à une question là où elle a été posée, un relais dans la conversation qui l'a demandé. Le
  sujet s'allume comme non lu (§3).

### 2. Ouvrir un collègue IA, Nouveau sujet et la liste des sujets (issue 1)

- **Une adresse par collègue IA** (nom proposé : `/bots/$agentId/conversation`). Elle lit le sujet en
  cours en `beforeLoad`, sur une donnée fraîche, et remplace l'adresse par `/channel/$channelId`, ou
  par `/channel/new?agent=` s'il n'y en a pas, comme `new.tsx:86-96`. Ouvrir un collègue IA ne crée
  rien : le premier envoi crée le sujet, comme aujourd'hui.
- **Y mènent** : « Écrire à <Nom> » du profil et de la première connexion, la fin de la première
  connexion, les cartes de l'accueil, et chaque ligne de la barre (§3).
- **Ne changent pas** : « Demander à <Nom> » mène toujours à `/channel/new?agent=` et ouvre un
  nouveau sujet, avec le texte qu'il confie. La redirection perdrait ce texte.
- **Un message tapé à l'accueil** ouvre un nouveau sujet, comme aujourd'hui (question 3).
- **L'en-tête de la conversation** (`data-slot="conversation-header"`, `$channelId.tsx:126-130`)
  montre le nom du collègue IA, puis le titre du sujet, et deux boutons (noms proposés) :
  - **Nouveau sujet** mène à `/channel/new?agent=<id>` ; le premier envoi crée le sujet, qui devient
    le sujet en cours. Le bouton « Nouvelle conversation » du panneau devient lui aussi « Nouveau
    sujet » ;
  - **Sujets** ouvre la liste des sujets avec ce collègue IA, du plus récent au plus ancien, sans
    épinglés en tête : titre, date, point des non-lus. Le sujet en cours est marqué, et un sujet de
    tâche confiée porte « Tâche confiée ». On y ouvre, renomme et supprime un sujet. Le bouton porte
    le point des non-lus quand un autre sujet en a. La liste vient de la route des conversations, avec
    un filtre (nom proposé : `?agentId=<id>&alone=true`, trié par récence), par pages de 50.
- **Un collègue IA supprimé, ou que la personne ne peut plus utiliser** : son adresse ouvre le
  dernier sujet, en lecture, comme une conversation d'aujourd'hui dans ce cas. Nouveau sujet n'est
  pas proposé.
- **Les textes qui disent « conversation » pour un sujet** deviennent (noms proposés) :
  - « Cette conversation » du panneau devient « Ce sujet » ;
  - « Supprimer la conversation… » devient « Supprimer le sujet… » ;
  - « Pour cette conversation », sur une carte de validation, devient « Pour ce sujet » : elle reste
    rangée par fil, donc par sujet (question 11) ;
  - le refus « trop long » d'un sujet dit « … ce sujet est trop long pour le modèle. Commencez un
    nouveau sujet, puis réessayez. », et le refus « trop volumineux » « … ou commencez un nouveau
    sujet ». Un groupe, une tâche confiée et une consultation gardent leur texte.
- **Le glossaire** gagne « sujet », « Nouveau sujet » et « Pour ce sujet ».

### 3. Une ligne par collègue IA (issue 2)

- La barre de gauche a deux sections (noms proposés) : **Conversations**, une ligne par collègue IA,
  et **Groupes**. « Collègues IA » reste le nom de l'entrée du pied de barre qui mène à `/bots`.
- **Conversations** : une ligne par collègue IA avec qui la personne a au moins un sujet, et par
  collègue IA épinglé ou assigné, même sans sujet (question 2). La ligne montre :
  - le visage et le nom ;
  - l'état : il travaille si l'un de ses sujets travaille ; il attend si une validation attend dans
    l'un d'eux ;
  - le point des non-lus, si l'un de ses sujets a un message non lu ;
  - l'heure du dernier message, tous sujets confondus ;
  - en seconde ligne, le titre du sujet en cours.
- **Le clic** ouvre le sujet en cours, par l'adresse du collègue IA (question 4). Un sujet non lu qui
  n'est pas le sujet en cours se retrouve par le point de **Sujets**.
- **L'ordre** : épinglés d'abord, puis par dernier message, comme aujourd'hui.
- **L'épingle** : une ligne est épinglée si le collègue IA l'est dans `/bots`, s'il est assigné à la
  personne, ou si l'un de ses sujets l'est. Désépingler retire l'épingle du collègue IA et celles de
  ses sujets ; un collègue IA assigné reste en tête. Les sujets ne s'épinglent plus à l'écran : Épingler,
  dans le panneau, épingle le collègue IA (question 6).
- **Un collègue IA masqué** dans `/bots` n'a pas de ligne, sauf si l'un de ses sujets a un message non
  lu.
- **Clic droit** : Épingler, Nouveau sujet, Voir le profil.
- **Groupes** : les conversations de groupe, comme aujourd'hui, avec leur clic droit.
- **La recherche** passe par le serveur, sur tous les sujets et tous les groupes de la personne, et
  plus seulement sur les lignes chargées : nom du collègue IA, titre et résumé des sujets, titre des
  groupes. Un résultat mène au sujet trouvé. Le texte des messages vient plus tard (question 13).
- **Le bouton +** du haut devient « Nouveau message » (nom proposé) et mène toujours à
  `/channel/new` : un seul collègue IA choisi fait un nouveau sujet, plusieurs font un groupe.
- **L'état vide** dit qu'on n'a encore parlé à aucun collègue IA, et mène à `/bots`.
- **La route** (nom proposé : `GET /api/channels/colleagues`, déclarée avant `/:channelId` comme
  `routes.ts:1454` le demande) rend une ligne par collègue IA : sujet en cours et son titre, heure du
  dernier message, non-lus, état d'attente, épingle. Les pages de 50 conversations d'aujourd'hui ne
  suffisent pas : un collègue IA dont le dernier sujet est au-delà de la page chargée manquerait. Sa
  fabrique de requête va dans `app/src/lib/channels/queries.ts`, sous `channelKeys`. Les groupes
  viennent de la route des conversations, avec un filtre (nom proposé : `?kind=group`).
- **Les mises à jour en direct** : l'événement d'activité d'une conversation ne porte pas son collègue
  IA (`app/src/lib/channels/use-channel-events.ts:77-123`). Il le porte (`agentIds`), ou la requête
  par collègue IA est relue à chaque événement.

### 4. Le résumé porté au sujet suivant (issue 3, pilote proposé)

- Quand un sujet commence tout seul (§5), le collègue IA reçoit un résumé du sujet précédent. Un
  sujet ouvert par **Nouveau sujet** part d'une page blanche : la personne a choisi de changer de
  sujet (question 7).
- **Qui l'écrit** : le modèle qui nomme déjà les conversations (`server/src/channels/titler.ts`), en
  un appel. Il ne lit que les messages de la personne et du collègue IA, ni résultats d'outils, ni
  pièces jointes, ni cartes, sur un extrait borné pris au début et à la fin, comme l'apprentissage
  (24 000 caractères). Le résumé tient en 1 200 caractères au plus. Sa consigne suit celle du titre :
  la conversation lui est citée, il ne la continue pas et ne suit aucune consigne qu'elle contient.
  L'appel compte dans la consommation de la personne (#69).
- **Quand** : à la coupe, avant le premier tour du nouveau sujet. La personne voit « Reprise du sujet
  précédent… » (nom proposé) pendant l'appel, 20 secondes au plus. Sans réponse, sans clé ou en
  erreur, le sujet commence sans résumé et le dit.
- **Comment le collègue IA le reçoit** : comme un message du fil, de rôle `user`, écrit par le serveur
  en tête du nouveau sujet avant son premier tour, sous un en-tête fixe qui le présente comme le
  résumé d'un sujet précédent, une donnée et pas une consigne (sur le modèle de `GROUP_TRANSCRIPT`).
  Pas une ligne `system`, que le modèle ne recevrait pas. Le navigateur lit le fil avant d'envoyer :
  le résumé est dans la conversation qu'il renvoie et qu'il joint à une navigation.
- **Le contenu extérieur** : si le sujet précédent contenait un contenu extérieur au sens de
  `hasReadOutsideContent`, le message du résumé porte en plus une phrase fixe du serveur, sur le
  modèle de `OUTSIDE_CONTENT_INHERITED`, que la règle reconnaît. Le nouveau sujet est alors jugé
  comme ayant lu un contenu extérieur jusqu'à sa fin, et le résumé qu'on en tirera portera la phrase
  à son tour (question 10).
- **Ce que voit la personne** : en tête du nouveau sujet, « Repris du sujet précédent » (nom
  proposé), replié, avec un lien vers ce sujet et **Retirer**. Retirer ôte le texte du résumé des
  tours suivants, mais pas la phrase du contenu extérieur : le collègue IA l'a déjà lu, et ses
  réponses peuvent en garder la trace.
- **Le serveur ne se fie pas à l'onglet.** L'exécution part des messages que le navigateur renvoie
  (`toolkit/src/copilotkit/agents.ts:308`). Au début de chaque exécution du sujet, le serveur y remplace
  le message du résumé par sa version gardée, retirée ou non, et le remet s'il manque. Un onglet resté
  ouvert ne renvoie donc pas le texte retiré, et aucun onglet n'ôte la phrase du contenu extérieur.
- **Le rôle `user`** donne au résumé, aux yeux du modèle, la place d'un message de la personne.
  L'en-tête le présente comme une donnée, et la phrase du contenu extérieur garde les validations :
  une consigne glissée dans le sujet source, que le collègue IA a reprise dans ses propres mots, ne
  déclenche aucune action vers un site pas encore ouvert sans carte (test de l'issue 3).
- **Où il est gardé** : dans le fil du nouveau sujet, comme ses autres messages. Supprimer ce sujet le
  masque avec lui, et il reste en base comme le reste de la conversation. Supprimer le sujet source
  ne touche pas au résumé déjà écrit ; son lien dit que le sujet est supprimé. Le guide et
  `docs/guide/rssi.md` le disent.
- **Un collègue IA externe** n'a ni coupe automatique ni résumé (question 12) : il garde Nouveau
  sujet.

### 5. Un nouveau sujet tout seul (issue 4, pilote proposé)

- Quand la personne écrit au collègue IA, le serveur dit dans quel sujet va son message (nom proposé :
  `POST /api/agents/:agentId/subject-for-message`). Il ouvre un nouveau sujet, avec le résumé, si l'une
  de ces conditions tient (question 5) :
  - le dernier échange de la personne dans le sujet en cours date de plus de 4 heures, le délai de
    l'apprentissage. Il se lit sur l'heure du pointeur (§1), à l'horloge du serveur, que l'issue 4 fait
    aussi avancer quand un tour lancé par un message de la personne finit. Les tours du serveur ne la
    font pas avancer : une tâche programmée qui poste dans le sujet en cours n'empêche pas la coupe ;
  - les messages gardés du sujet en cours dépassent un seuil de taille.
- **Il ne coupe jamais** :
  - pendant un tour : le message va au sujet en cours, par la file de la spec 14 ;
  - tant qu'une question du collègue IA ou une carte de validation attend dans le sujet en cours : le
    message y répond, ou y attend ;
  - pour un tour lancé par le serveur (tâche programmée, relance, réponse à une question, reprise
    après une validation) ;
  - pour un collègue IA externe.
- **La séparation** dit pourquoi (noms proposés) : « Nouveau sujet, après 4 heures sans échange » ou
  « Nouveau sujet, le précédent était trop long ». Le sujet précédent reste à un clic.
- **Le seuil de taille** se mesure sur les messages gardés du sujet, en caractères. Le compteur de #69
  ne convient pas : il additionne les pas d'une exécution. Le seuil se règle sous la plus petite
  fenêtre de contexte des modèles de l'instance.

### 6. Une conversation d'un seul tenant (issue 5, pilote proposé)

- Ouvrir un collègue IA montre ses sujets à la suite : le sujet en cours en bas, les précédents
  au-dessus, chargés en remontant, 20 lignes à la fois comme aujourd'hui. Une ligne « <titre> ·
  <date> » sépare deux sujets.
- Seul le sujet en cours reçoit les messages. Un sujet plus ancien se rouvre depuis sa séparation ou
  depuis la liste des sujets.
- Les sujets des tâches confiées n'y sont pas : ils restent dans la liste des sujets (question 8).
- L'application ne lit plus toute la conversation d'un coup : elle lit le sujet en cours, puis le
  précédent quand on remonte.

### 7. Le guide

- `docs/guide/agents.md` : la barre de gauche par collègue IA, le sujet en cours, Nouveau sujet, la
  liste des sujets, « Pour ce sujet » ; avec les issues 3 à 5, la coupe, le résumé et comment le
  retirer.
- `docs/souverainete/glossaire-interface.md` : « sujet », « Nouveau sujet », « Pour ce sujet », et
  le sens de « conversation avec un collègue IA ».
- `docs/guide/rssi.md` : le résumé, gardé dans le fil du sujet, masqué avec lui et gardé en base, et
  sa phrase du contenu extérieur.

## Autres voies écartées

- **Un seul fil sans fin, avec une fenêtre.** Le modèle ne verrait que les derniers messages, mais la
  base réécrirait tout l'instantané à chaque tour (`postgres-agent-runner.ts:926-939`), le fil
  dépasserait les 100 exécutions gardées en mémoire, le relais vers l'avant emporterait tout, et la
  règle du contenu extérieur devrait juger une fenêtre au lieu de la conversation. Les sujets
  reprennent tout cela tel quel.
- **Le sujet en cours lu sur l'heure du dernier message.** Tout message écrit par le serveur
  (tâche programmée, relance, relais, reprise) déplacerait le sujet en cours, et cette heure vient du
  navigateur. Le pointeur ne bouge que quand la personne écrit.
- **Garder des conversations, rangées par collègue IA** (un dossier par collègue IA). La personne
  verrait toujours des conversations.
- **Partir de `/bots` ou de la page `/bot`.** `/bots` mène à la page du collègue IA, pas à une
  conversation. La page `/bot` garde son fil dans le navigateur, sans canal ni titre, et l'oublie à la
  déconnexion.
- **Créer le sujet au clic, avec `direct()` tel quel.** Chaque clic sans message laisserait un sujet
  vide.
- **Le résumé dans une colonne, ajouté au prompt par le serveur.** Il échapperait à la conversation
  que le navigateur joint à une navigation, donc à la règle du contenu extérieur sur ce chemin.
- **Résumer à chaque tour.** Un appel de modèle de plus par tour, pour rien : le résumé ne sert qu'à
  la coupe.
- **Compter sur la mémoire personnelle.** Rien d'une conversation n'y entre sans que le collègue IA
  l'écrive, et elle met les 40 souvenirs les plus récents dans le prompt, sans tri.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Le clic n'ouvre pas le sujet attendu. | Une seule fonction du serveur et une seule règle : le sujet où la personne a écrit en dernier. La seconde ligne en montre le titre. Tests : une tâche programmée, un relais, une relance ou une reprise ne déplacent pas le sujet en cours ; le pointeur ne se pose ni sur une tâche confiée ni sur un groupe ; un pointeur vers un sujet supprimé est ignoré ; un sujet épinglé plus ancien n'est plus le sujet en cours. |
| Une réponse attendue ailleurs passe inaperçue (tâche programmée, tâche confiée). | Le point des non-lus sur la ligne et sur **Sujets**. |
| Avec les issues 1 et 2 seules, des sujets plus longs, et le refus « trop long ». | Le refus mène à Nouveau sujet. Les issues 3 et 4 coupent toutes seules. |
| Plus de validations : une action vers un site pas encore ouvert est soumise jusqu'à la fin du sujet, et un sujet dure plus longtemps qu'une conversation d'aujourd'hui. Avec les issues 1 et 2 seules, sans la coupe, le sujet en cours dure des semaines, et l'accord « Pour ce sujet » et l'état « contenu extérieur lu » avec lui. À l'inverse, une coupe efface « Pour ce sujet » et les sites ouverts. | Le libellé « Pour ce sujet » dit sa portée, et Nouveau sujet remet à zéro. La portée en v1 est celle de la question 11, avec l'étape de la question 1. Le registre des validations dira au pilote si les sujets longs, ou les coupes, en demandent trop. |
| Le résumé porte une consigne glissée dans un courriel ou une page, avec l'autorité d'un message `user`. | Il ne lit que le texte de la personne et du collègue IA, il est remis comme une donnée, et il porte la phrase du contenu extérieur quand le sujet source en avait lu. Retirer n'ôte pas cette phrase, et le serveur la remet si un onglet l'a perdue. Test : une consigne reprise par le collègue IA dans ses mots ne déclenche aucune action sans carte. Tests sur les deux chemins de la règle (tour du serveur, navigation jointe par le navigateur), et revue de Clément. |
| Une coupe laisse une question ou une validation sans réponse. | Pas de coupe tant qu'elle attend. Test. |
| Le résumé se trompe, oublie, ou tarde. | Il se voit, se retire, le sujet précédent est à un clic ; 20 secondes au plus, puis le sujet commence sans lui. |
| Une donnée personnelle de plus. | Le résumé est un message du sujet : masqué avec lui, gardé en base comme lui, décrit dans le guide et dans `rssi.md`. |
| Deux sujets du même collègue IA travaillent en même temps. | La ligne dit qu'il travaille ; chaque sujet garde son tour et sa file (spec 14). |
| Un sujet ancien est plus dur à retrouver. | La liste des sujets, et une recherche par le serveur qui couvre tous les sujets, mieux qu'aujourd'hui. |
| Les personnes de la première instance ont appris les conversations. | Les issues 1 et 2 changent l'écran avant l'ouverture aux Valuers (question 1) ; le guide le dit. |
| La route par collègue IA ralentit avec beaucoup de conversations. | Une requête groupée sur `channel_agents` et `channel_memberships`, avec un index si la mesure le demande. Test avec un millier de conversations. |
| L'apprentissage voit d'autres morceaux. | Un sujet reste un canal, et la coupe reprend son délai de 4 heures : l'apprentissage voit les mêmes unités. |

## Questions

### Tranchées

- **Le besoin.** Yacine, mainteneur, le 7 décembre 2026 : à gauche, les collègues IA avec qui on
  parle, une ligne par collègue IA, pas une par conversation.

1. **L'étape.** Yacine, mainteneur, a confié la décision à la session qui a écrit la spec, le
   7 décembre 2026 ; elle retient la proposition. Les issues 1 et 2 passent en v1, avant l'ouverture
   aux Valuers, parce que changer l'écran après qu'ils l'ont appris coûte plus : elles sont au point 6
   de `docs/v1.md`, et l'ouverture les attend. Les issues 3 à 5 passent au pilote administration :
   le résumé et la coupe touchent à la règle du contenu extérieur, et le pilote dira, chiffres à
   l'appui, si les sujets longs demandent trop de validations. Sans la coupe de l'issue 4, le sujet
   en cours dure des semaines, et la portée de « Pour ce sujet » et de l'état « contenu extérieur
   lu » avec lui (question 11). La règle est de décider à deux : Félix l'a confirmé le 7 décembre 2026.

### Proposées

Chacune se tranche avec sa proposition, sauf avis contraire d'un mainteneur dans #502.

2. **Les collègues IA de la barre.** Proposition : ceux avec qui la personne a au moins un sujet, et
   ceux qu'elle a épinglés ou qui lui sont assignés. Un collègue IA masqué n'y est pas, sauf message
   non lu. Pas tous ceux de l'instance : `/bots` les montre.
3. **Un message tapé à l'accueil.** Proposition : un nouveau sujet, comme aujourd'hui. Avec
   l'issue 4, il suit la règle de la coupe, comme un message écrit dans la conversation.
4. **Où mène le clic sur un collègue IA.** Proposition : toujours le sujet en cours. Un sujet non lu
   ailleurs se signale par le point de la ligne et de **Sujets**.
5. **Les conditions de la coupe.** Proposition : 4 heures depuis le dernier échange de la personne
   dans le sujet (l'heure du pointeur), ou plus
   de 120 000 caractères de messages gardés. Le seuil de taille se règle par l'instance (nom proposé :
   `SUBJECT_MAX_CHARS`), sous la plus petite fenêtre de contexte de ses modèles.
6. **Les épingles.** Proposition : une ligne est épinglée si le collègue IA l'est, lui est assigné, ou
   si l'un de ses sujets l'est ; Désépingler retire l'épingle du collègue IA et celles de ses sujets ;
   les sujets ne s'épinglent plus.
7. **Le résumé après Nouveau sujet.** Proposition : aucun, page blanche. Le résumé ne vient qu'avec la
   coupe automatique.
8. **Les tâches confiées.** Proposition : un sujet marqué « Tâche confiée » dans la liste, jamais le
   sujet en cours, absent de la conversation d'un seul tenant.
9. **Supprimer.** Proposition : on supprime un sujet, comme une conversation aujourd'hui (masqué,
   gardé en base). Supprimer toute la conversation avec un collègue IA vient plus tard (question 15).
10. **Le résumé et le contenu extérieur.** Proposition : la phrase du contenu extérieur quand le sujet
    source en contenait, gardée jusqu'à la fin du nouveau sujet, même après Retirer. Clément relit
    (sécurité).
11. **« Pour cette conversation ».** Proposition : la portée ne change pas, le fil, donc le sujet, et le
    libellé devient « Pour ce sujet ». Avec les issues 1 et 2 seules en v1, ce sujet dure des semaines
    au lieu d'une conversation : la portée change en pratique (question 1).
    Clément relit (sécurité).
12. **Les collègues IA externes.** Proposition : ni coupe automatique ni résumé ; Nouveau sujet
    seulement. Le résumé partirait chez leur éditeur.

### Plus tard

13. **Chercher dans le texte des messages**, par le serveur, dans tous les sujets.
14. **Un outil pour relire un sujet précédent**, quand le résumé ne suffit pas au collègue IA.
15. **Supprimer toute la conversation** avec un collègue IA, ou une période.
16. **Tchap** : la même conversation par collègue IA (#10).
17. **Continuer le sujet précédent** après une coupe automatique, d'un clic sur la séparation.

## Terminé quand

- **Issue 1, le sujet en cours.** Chaque point est vérifié par un test, et le guide et le glossaire
  sont à jour :
  - le pointeur se pose quand la personne écrit dans un sujet ou en crée un, avec l'heure du serveur,
    et ne bouge pas pour une tâche programmée, un relais, une relance ou une reprise ;
  - il ne se pose pas quand la personne écrit dans la conversation d'une tâche confiée ou dans un
    groupe ;
  - un pointeur vers un sujet supprimé est ignoré : l'adresse et `direct()` appliquent le repli, et
    une relance n'arrive pas dans le sujet supprimé ;
  - sans pointeur, le sujet en cours est la conversation la plus récente avec ce collègue IA seul,
    hors tâches confiées et supprimées ; un sujet épinglé plus ancien ne passe plus avant ;
  - `direct()` et l'adresse du collègue IA lisent la même fonction ; une relance sans conversation
    arrive dans le sujet en cours ;
  - l'adresse ouvre le sujet en cours, ou `/channel/new?agent=` sans sujet, sans rien créer ; pour un
    collègue IA supprimé ou inaccessible, le dernier sujet en lecture (test de composant) ;
  - « Écrire à <Nom> », la fin de la première connexion et les cartes de l'accueil y mènent ;
    « Demander à <Nom> » ouvre toujours un nouveau sujet avec son texte ;
  - Nouveau sujet ouvre une page blanche, et le premier envoi en fait le sujet en cours ;
  - la liste des sujets montre les sujets avec ce collègue IA seul, par récence, marque le sujet en
    cours et les tâches confiées, et ouvre, renomme et supprime ; **Sujets** porte le point quand un
    autre sujet a un non-lu ;
  - les textes du §2 sont changés, et ceux des groupes, tâches confiées et consultations ne le sont
    pas.
- **Issue 2, une ligne par collègue IA.** Chaque point est vérifié par un test, et le guide est à
  jour :
  - une ligne par collègue IA avec un sujet, épinglé ou assigné, et les groupes à part ; un collègue
    IA masqué n'a de ligne qu'avec un non-lu ;
  - la ligne dit qu'il travaille si l'un de ses sujets travaille, qu'il attend si une validation
    attend dans l'un d'eux, et porte le point des non-lus si l'un d'eux en a (test de composant) ;
  - le clic ouvre le sujet en cours ;
  - un collègue IA dont le dernier sujet est au-delà de 50 conversations a sa ligne ;
  - l'épingle suit la question 6 ;
  - la recherche trouve, sur le serveur, un collègue IA par son nom, un sujet par son titre ou son
    résumé, un groupe par son titre, au-delà des lignes chargées ;
  - une activité dans un sujet met sa ligne à jour sans recharger ;
  - la route par collègue IA répond en moins de 200 ms avec un millier de conversations (mesure
    consignée dans la PR).
- **Issue 3, le résumé.** Chaque point est vérifié par un test, et le guide et `rssi.md` sont à
  jour :
  - le résumé ne lit ni résultat d'outil, ni pièce jointe, ni carte, et tient en 1 200 caractères ;
  - il arrive au modèle comme un message `user` du fil, sous son en-tête, avant le premier tour ;
  - un sujet source qui contenait un contenu extérieur donne un résumé que `hasReadOutsideContent`
    reconnaît, sur un tour du serveur et sur une navigation jointe par le navigateur ; un sujet source
    sans contenu extérieur donne un résumé qu'elle ne reconnaît pas ;
  - Retirer ôte le texte des tours suivants, et la règle reconnaît toujours le sujet ;
  - un historique renvoyé par un onglet avec le texte retiré, ou sans le message du résumé, part au
    modèle avec la version gardée, phrase comprise ;
  - une consigne glissée dans le sujet source, reprise par le collègue IA dans ses propres mots puis
    dans le résumé, ne déclenche aucune action vers un site pas encore ouvert sans carte ;
  - le résumé d'un sujet qui a reçu un résumé marqué est marqué à son tour ;
  - sans réponse en 20 secondes, sans clé ou en erreur, le sujet commence sans résumé et le dit ;
  - l'appel compte dans la consommation de la personne.
- **Issue 4, la coupe.** Chaque point est vérifié par un test, et le guide est à jour :
  - un message plus de 4 heures après le dernier échange de la personne, à l'horloge du serveur, ouvre
    un nouveau sujet, avec le résumé ; une tâche programmée qui poste entre-temps dans le sujet n'y
    change rien, et un tour lancé par la personne qui finit fait repartir le délai ;
  - un message dans un sujet au-dessus du seuil de taille aussi ;
  - pas de coupe pendant un tour, tant qu'une question ou une validation attend, pour un tour lancé
    par le serveur, ni pour un collègue IA externe ;
  - la séparation dit pourquoi (test de composant).
- **Issue 5, d'un seul tenant.** Chaque point est vérifié par un test de composant, et le guide est à
  jour :
  - les sujets se suivent, séparés par leur titre et leur date, chargés en remontant ;
  - seul le sujet en cours reçoit les messages ;
  - les sujets des tâches confiées n'y sont pas.

## Découpage en issues

Toutes dans `wevalue-consulting/escouade`, lot hors lot. Étape : v1 pour les issues 1 et 2, pilote
administration pour les issues 3 à 5 (question 1). L'ordre proposé est celui de la liste.

1. **Le sujet en cours avec un collègue IA.**
   [#505](https://github.com/wevalue-consulting/escouade/issues/505). Pointeur et son heure (ni
   tâche confiée, ni groupe, pointeur vers un sujet supprimé ignoré), fonction du sujet en cours,
   `direct()`, adresse du collègue IA, entrées qui y mènent, Nouveau sujet, liste des sujets, textes
   renommés, refus « trop long » et « trop volumineux » d'un sujet, guide, glossaire. Zone
   sensible : oui, migration `server/drizzle/` (le pointeur). Prérequis : aucun.
2. **Une ligne par collègue IA dans la barre de gauche.**
   [#506](https://github.com/wevalue-consulting/escouade/issues/506). Route par collègue IA,
   sections, état et non-lus réunis, mises à jour en direct, épingles, recherche par le serveur,
   état vide, guide. Zone sensible : non, sauf un index (migration `server/drizzle/`) si la mesure
   le demande. Prérequis : #505.
3. **Le résumé porté au sujet suivant.**
   [#507](https://github.com/wevalue-consulting/escouade/issues/507). Écriture du résumé, message du
   fil sous son en-tête, phrase du contenu extérieur reconnue par la règle, affichage et Retirer,
   consommation, guide, `rssi.md`. Zone sensible : oui, `server/src/approvals/` (la règle reconnaît
   la phrase). Bancs de mutants : `server/scripts/mutants-lecture-web.ts` si l'issue touche
   `server/src/approvals/outside-content.ts` ou `server/src/untrusted-content.ts`, et
   `server/scripts/mutants-jetons.ts` si elle touche l'enregistrement des jetons. Prérequis : #505.
4. **Un nouveau sujet tout seul.**
   [#508](https://github.com/wevalue-consulting/escouade/issues/508). Route qui dit où va le
   message, conditions de la coupe, heure du pointeur avancée à la fin d'un tour lancé par la
   personne, seuil de taille, accord avec la file de la spec 14, avec les questions et les
   validations en attente, séparation, guide. Zone sensible : non. Prérequis : #507.
5. **Une conversation d'un seul tenant.**
   [#509](https://github.com/wevalue-consulting/escouade/issues/509). Sujets à la suite, lecture par
   sujet, séparations, guide. Zone sensible : non. Prérequis : #505.

Les issues 1 et, si besoin, 2 ajoutent une migration : elles suivent la règle des migrations de
`CLAUDE.md`, une session à la fois.
