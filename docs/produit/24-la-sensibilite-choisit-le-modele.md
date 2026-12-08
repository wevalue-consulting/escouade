<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 24 · Un niveau de sensibilité qui choisit le modèle

Statut : proposée, **à confirmer par Félix**. Écrite le 8 décembre 2026
([#763](https://github.com/wevalue-consulting/escouade/issues/763)). Proposée par Yacine,
mainteneur, le 8 décembre 2026, à confirmer par Félix, parmi les fonctions qui feraient d'Escouade
le meilleur outil souverain de sa catégorie. Le palier, l'étape et le lot ci-dessous sont des
propositions, comme toute la spec. Les faits sur le code sont relevés sur `main` au commit `e82c4e0`,
et les numéros de ligne renvoient à ce commit. Relue six fois le même jour, chaque fois par un
agent qui ne l'avait pas écrite (« à corriger » sur `617b1d4`, `f4d219f`, `4aafbc0`, `ebecdeb`,
`c594bc3` puis `f785c67`, PR 767). Les trois premières revues ont trouvé des sorties que la spec
n'avait pas comptées. Depuis la troisième, la spec ne les énumère plus pour les fermer une à une :
elle suit le principe des défauts fermés de la spec 08. Toute sortie a un comportement de niveau
déclaré, un outil ou une application qui n'en ont pas ne servent qu'au premier niveau, et un test
d'inventaire le tient. Les trois revues
suivantes ont porté sur l'application de ce principe : tout appel d'application, quel qu'en soit
l'effet, le plafond d'un tour consulté, la mémoire après un classement vers le haut, et des
promesses plus larges que le code.

Palier : D, le premier client, l'administration, l'homologation (proposé) ; B si le premier client
traite des données sensibles dans ses cas d'usage. Étape : pilote administration (proposée).
Lot : homologation (proposé).

Mots de cette spec :

- **Niveau** (de sensibilité) : une étiquette ordonnée que l'exploitant déclare, par exemple
  « Public », « Interne », « Réservé ». Une instance sans niveaux déclarés en a un seul, implicite,
  et garde le comportement d'aujourd'hui. Les exemples évitent « Sensible », qui a déjà un sens
  réglementaire (question 5).
- **Premier niveau** : le plus bas. Sur une instance à niveaux, ce qui n'a pas de comportement de
  niveau déclaré ne sert qu'au premier niveau.
- **Point d'accès** (aux modèles) : une adresse de fournisseur de modèles, avec sa clé et les
  modèles qu'elle sert. Aujourd'hui, le serveur en a un seul.
- **Sortie** : tout ce par quoi un texte, un fichier ou la voix d'une conversation quitte la base du
  déploiement, ou passe d'un tour ou d'une conversation à une autre : un point d'accès, un appel
  annexe, une application, un outil intégré, un service annexe (dictée, OCR, voix, recherche web),
  l'ordinateur des collègues IA, l'interface générative, un déclencheur, un harnais, un agent
  externe, une messagerie. Un outil intégré compte comme une sortie même s'il reste dans le
  déploiement : ce qu'il rend passe d'un tour à un autre.
- **Comportement de niveau** : ce qu'une sortie fait selon le niveau. Il y en a quatre (« Ce qu'on
  ajoute », 1).
- **Plafond** : le niveau le plus haut qu'une sortie peut recevoir.
- **Plafond d'un tour** : le plafond du point d'accès qui sert le tour. Pour un collègue IA servi
  par un harnais ou relié à un agent externe, le premier niveau en v1 : c'est contre lui que la
  porte de chaque appel juge les outils d'Escouade qu'il rappelle
  (`server/src/db/schema/coworker.ts:53-63`). Pour un tour consulté ou un sous-agent, qui tourne
  dans son propre fil et non dans une conversation (`server/src/agents/subagent.ts:355`), le
  premier niveau en v1 aussi : il est jugé comme une conversation du premier niveau, la porte lui
  refuse toute application plus haute, et ses outils filtrés comme la mémoire ne lui rendent que ce
  qu'ils rendent au premier niveau.
- **Niveau d'une conversation** : le plus haut de ce qui y est entré, et de son plancher. Il monte,
  il ne redescend jamais.
- **Objet qui dure** : une tâche programmée ou un objectif. Il garde une instruction au-delà d'un
  tour, et la fait entrer plus tard dans un tour, parfois dans une autre conversation.
- **Plancher** : le niveau auquel une conversation commence au moins, posé sur un collègue IA ou
  sur un service (spec 17).
- **Appels annexes** : les appels au modèle qui ne sont pas le tour d'un collègue IA mais lisent une
  conversation (titre, routeur, relecture automatique, choix des outils, apprentissage, résumé d'un
  appel vocal, résumé porté d'un sujet). Les appels **hors conversation** lisent un texte qu'un
  administrateur écrit à un écran d'administration.

## Pourquoi

La première question d'un RSSI ou d'un délégué à la protection des données devant un outil d'IA
est : « où part ce texte ? ». Escouade y répond pour l'instance entière. Rien ne sort sans que
l'exploitant, par une variable (`server/src/sovereign-defaults.ts:3-14`), ou un administrateur, à
l'écran, l'ait ouvert, et le guide du RSSI liste les flux avec ce qui les ouvre
(`docs/guide/rssi.md:9-63`), à une exception près, relevée à part : le relais OAuth des modèles
([#777](https://github.com/wevalue-consulting/escouade/issues/777)). Mais une fois le modèle ouvert,
tout part au même endroit. Une question banale et une note sur la situation d'un agent, d'un usager
ou d'un marché en cours vont au même modèle, avec la même clé, et passent par la même dictée, la même
recherche sur le web et les mêmes applications.

Une administration a des données de plusieurs sensibilités, et souvent plusieurs modèles à sa
portée : un modèle mutualisé à l'extérieur du déploiement, un modèle hébergé dans son propre centre
de données, parfois un petit modèle sur le serveur même. Elle veut envoyer le banal au premier et le
réservé au second, sans compter sur chaque agent pour s'en souvenir. Aujourd'hui, Escouade ne le
permet pas : un seul point d'accès, pas de modèle par collègue IA, et aucun lien entre une donnée et
le modèle qui la lit.

Cette spec fait de la sensibilité une règle tenue par le serveur : chaque conversation a un niveau,
chaque sortie un comportement de niveau, et rien ne sort au-dessus du premier niveau que par une
sortie déclarée. La spec 17 empêche qu'un service lise les données d'un autre. Celle-ci dit, à
l'intérieur d'un service, quelle donnée peut aller où.

Trois relectures de cette spec ont chacune trouvé des sorties oubliées : la voix, le poste,
les outils qui listent les tâches. Escouade en a trop, et en gagnera d'autres. Une garantie qui
dépend d'une liste écrite ne tient pas. Elle tient si un outil ou une application que personne n'a
déclarés sont fermés au-dessus du premier niveau, et si un test empêche de fusionner une sortie
nouvelle sans déclarer son comportement.

## Objectifs et non-objectifs

Objectifs :

- Un modèle propre à chaque collègue IA, utile même sans niveaux.
- Plusieurs points d'accès aux modèles, chacun avec son plafond.
- Des niveaux que l'exploitant déclare, et un niveau par conversation qui ne redescend pas.
- **Des défauts fermés.** Sur une instance à niveaux, chaque sortie a un comportement de niveau
  déclaré ; un outil ou une application qui n'en ont pas ne servent qu'au premier niveau. Un test
  d'inventaire échoue quand une sortie, un outil intégré ou une entrée du catalogue n'en a pas.
- **Une v1 courte**, qui sert le cas d'usage : le modèle de la conversation, les applications et
  leurs appels, les pièces jointes, les tâches programmées et les objectifs. Le reste est fermé
  au-dessus du premier niveau, et chaque ouverture devient une issue « plus tard », avec sa règle.
- **Une garantie simple** : au-dessus du premier niveau, rien ne sort que par une sortie déclarée,
  jugée au moment de l'appel, au niveau de ce qui part.
- Un registre qui le prouve après coup pour les appels au modèle et aux applications.
- Un guide du RSSI qui dit ce que sont les niveaux, ce qu'ils ne sont pas, et ce que la spec ne
  garantit pas.

Non-objectifs :

- **Une protection réglementaire.** Les niveaux sont une règle d'acheminement à l'intérieur d'une
  instance. Ils ne sont ni une mention de protection comme la Diffusion Restreinte, ni une
  classification au sens du secret de la défense nationale (Secret, Très Secret, depuis la réforme
  de 2021), ni le classement d'un système d'information sensible au sens de l'instruction
  interministérielle n° 901. Ils ne rendent pas une instance apte à traiter ces informations : cette
  aptitude vient de l'homologation de l'instance et de son hébergement, pas d'un réglage (question 5).
- **La détection automatique de la sensibilité.** Le niveau se déclare ; il ne se devine pas.
- **Le masquage des noms avant le modèle**, porté par
  [#590](https://github.com/wevalue-consulting/escouade/issues/590) (question 6).
- **Ouvrir en v1, au-dessus du premier niveau,** la voix, la dictée, l'OCR, la recherche web,
  l'ordinateur, l'interface générative, les déclencheurs, les consultations, les relais, le résumé
  porté d'un sujet, la mémoire, les courtiers, les harnais, les agents externes et les messageries.
  Chaque ouverture est une issue « plus tard » (« Découpage en issues »).
- **Ce que la personne recopie elle-même ailleurs**, par le presse-papiers ou par courriel, comme
  dans la spec 17.
- **Les systèmes du client** : son collecteur de journaux, ses sauvegardes. Ils sont dans le
  périmètre de son homologation.
- **Le coût d'un second modèle.** Héberger un modèle demande des machines ; la spec ne l'impose pas.
  Une instance sans niveaux ne change pas.

## Ce qui existe déjà

### 1. Le modèle d'un tour aujourd'hui

- **Un seul bloc `model` par paquet**, avec un fournisseur, une clé et un modèle par défaut
  (`server/src/tenant-package.ts:306-310`, `:790-841` ; `examples/service-public/model.yaml:4-8`).
  `BOT_MODEL` et `BOT_PROVIDER` le remplacent (`server/src/copilot.ts:487-517`).
- **Un seul point d'accès par fournisseur.** La clé ne part que vers l'adresse écrite
  (`OPENAI_BASE_URL` ou `ANTHROPIC_BASE_URL`), et aucune adresse n'est devinée
  (`server/src/model-address.ts:6-26`, `:64-69`).
- **La personne choisit un modèle par conversation**, parmi ceux que le catalogue offre
  (`server/src/channels/model-choice.ts:1-19`, `:126-137` ;
  `server/src/model-catalogue.ts:1172-1176`).
  Le choix est gardé par le serveur (`server/src/db/schema/core.ts:529-539`), et relu à chaque
  exécution (`modelForRun`, `server/src/copilot.ts:2975-2994`).
- **Pas de modèle par collègue IA dans le serveur** : le profil n'a pas de colonne de modèle
  (`server/src/db/schema/coworker.ts:30-80`), et une fiche du paquet non plus.
- **Des collègues IA qui appellent le modèle hors du serveur** : un collègue IA relié à un agent
  externe (`docs/guide/administrateurs.md:1423-1428`) ; `agent-bot`, à `OPENAI_BASE_URL`
  (`AGENT_BOT_MODEL`, `docker-compose.yml:551-554`) ; le harnais installé, qui reçoit le choix de la
  personne quand il vient de sa propre liste (`server/src/copilot.ts:1652-1670`). Le relais OAuth
  des modèles (`OPENBOT_MODEL_OAUTH_FILE`) transmet les appels d'un harnais à Google ou xAI
  (`server/src/provider-oauth.ts:53-66` ; `server/src/index.ts:3344-3346`).
- **Ce qui est noté.** Chaque tour d'un collègue IA inscrit son modèle dans `model_usage`
  (`server/src/db/schema/admin.ts:140-146`) et dans une ligne de journal `run-model`
  (`server/src/copilot.ts:3001-3020`). Ni le point d'accès ni une sensibilité n'y figurent, et les
  appels annexes n'y sont pas.

### 2. Les autres appels au modèle

| Appel | Ce qu'il envoie | Repli d'aujourd'hui | Source |
|---|---|---|---|
| Routeur | le message sans destinataire | le collègue IA par défaut | `server/src/routing/model.ts:7-14`, `:282-299` |
| Relecture automatique | l'action à relire | demander à la personne | `server/src/approvals/policy.ts:805-807`, `:923` |
| Choix des outils | la demande | offrir tout ce qui convient | `server/src/routing/model.ts:12-14` |
| Titre | le début de l'échange | la conversation garde le nom de ses collègues IA | `server/src/channels/summary.ts:1-2` ; l'appel, `server/src/channels/titler.ts:61-63` |
| Apprentissage | les conversations privées terminées, si la personne l'active | rien n'est proposé | `rssi.md:33` ; l'appel, `server/src/apprentissage/modele.ts:148-150` |
| Résumé d'un appel vocal | la transcription | la transcription reste, sans résumé | `server/src/voice/summary.ts:24-35` ; l'appel, `:75-77` |
| Résumé d'un sujet (#507, spec 15) | un extrait du sujet qui se clôt | le sujet suivant commence sans résumé, et le dit | spec 15 |

Le titre, l'apprentissage et le résumé d'un appel vocal ne passent pas par `createModelCompleter` :
ils appellent eux-mêmes l'adresse du modèle (`chatCompletionsUrl`, `anthropicMessagesUrl`).

Hors de toute conversation, le serveur appelle aussi le modèle (`createModelCompleter`,
`server/src/routing/model.ts:60`) pour les traductions d'une règle écrite en français
(`server/src/approvals/rule-translate.ts`, `server/src/computer/policy-translate.ts`,
`server/src/admin/capability-translate.ts`, `server/src/admin/network-routes.ts`,
`server/src/plugins/grant-translate.ts` ; `writeBoundaries`, `server/src/index.ts:928`), pour une
question au registre (`askTheAuditTrail`, `:941`) et pour « Ce qui se passerait »
(`readWhatIfQuestions`, `:949`). Une question au registre envoie, avec le texte de
l'administrateur, les noms des personnes, des collègues IA, des applications et des outils de
l'instance (`server/src/audit-ask.ts:414-480`), mais rien d'une conversation. La liste et la
vérification des modèles ne portent aucun texte (`rssi.md:30`).

### 3. Les sorties d'aujourd'hui

Les flux qui quittent le déploiement sont ouverts un par un, par l'exploitant ou par un
administrateur, et listés par le guide du RSSI (`rssi.md:9-63`), sauf le relais OAuth des modèles
(#777) : dictée, OCR, voix, recherche web, collections Albert, applications,
courtiers, interface générative, ordinateur, agents externes, notifications mobiles, Slack, Teams,
SMS. Aucun ne dépend de ce que contient la conversation. Trois chemins comptent ici, parce qu'ils
échappent à un contrôle fait au début d'un tour :

- **La voix passe par le navigateur.** Le serveur délivre le jeton d'un appel vocal pour une
  conversation (`server/src/voice/routes.ts:46-142`), puis c'est le navigateur qui tient la
  connexion avec le fournisseur. Il lui envoie les derniers messages de la conversation comme
  contexte (`app/src/components/channels/channel-chat.tsx:1755-1760`). Quand le modèle de la voix
  appelle `ask_agent` (`server/src/voice/provider.ts:82-98`), le navigateur lance un tour ordinaire
  du collègue IA (`channel-chat.tsx:1762-1771`), puis renvoie sa réponse, jusqu'à 16 000 caractères,
  au fournisseur (`app/src/lib/voice/session.ts:361-395`).
- **Le poste se choisit à chaque appel**, pas au début du tour
  (`server/src/computer/computer-key.ts:35-39`). Des outils d'application y écrivent :
  `save_file_to_computer` lit un fichier de Drive, de Fichiers ou de Microsoft 365 et le pose sur
  le poste (`server/src/plugins/google-drive-rest.ts:170`, `server/src/plugins/lasuite-drive.ts:193`,
  `server/src/plugins/microsoft-graph.ts:286`). Le filtre du poste ne voit pas une connexion directe
  du terminal ; seul le réseau de la composition la ferme, par `SORTIE_HOTES`, pour toute
  l'instance. L'installation d'essai et l'image tout-en-un ne sont pas fermées ainsi (`rssi.md:62` ;
  `supervisor/src/environment.ts:76-100`).
- **Des outils intégrés font passer des objets d'une conversation à une autre.** `list_routines`
  rend toutes les tâches programmées de la personne, avec leur instruction et le titre de la
  conversation où elles écrivent (`server/src/plugins/builtin-routines.ts:171-179`, `:480-481`) ;
  le modèle doit l'appeler avant tout changement. `list_goals` rend l'avancement et le dernier
  résultat des objectifs (`server/src/responsibilities/chat-tools.ts:143-149`), `list_triggers`
  leur titre (`server/src/responsibilities/trigger-tools.ts:193-196`). Le refus de
  `create_routine` liste par leur titre les conversations partagées
  (`server/src/routines/store.ts:516-520`). Ces outils sont servis par un transport intégré, qui a
  la forme du transport d'une application (`server/src/plugins/builtin-routines.ts:32-44`).

Les déclencheurs ne viennent pas d'une application : ce sont des adresses que tout système peut
appeler (`webhook`, `github`, `linear`, `sentry`, `pagerduty`, `email`, `slack`,
`server/src/responsibilities/triggers.ts:90-141`), le courriel arrivant par Amazon SES
(`server/src/responsibilities/email.ts:1-17`).

### 4. Ce qui entre dans un tour

- **Le message de la personne**, au début du tour, et, avec la spec 14, entre deux pas du tour en
  cours (spec 14, « Ce qu'on ajoute », 2 ; `server/src/channels/file-d-attente-serveur.ts`). La
  remise entre deux pas est décidée, pas encore livrée
  ([#428](https://github.com/wevalue-consulting/escouade/issues/428)).
- **Les pièces jointes.** Un PDF est lu, OCR compris, **à son dépôt**, avant l'envoi du message
  (`server/src/channels/pdf-attachments.ts:6-7`, `:109-116`). Son texte est gardé en mémoire du
  serveur, pas en base : après un redémarrage, ou sur une autre instance du serveur, le premier tour
  qui le relit le renvoie à l'OCR (`:11-13`, `:138-140`).
- **Les tâches programmées et les objectifs.** Le modèle les crée dans une conversation, avec une
  instruction que la base garde (`server/src/db/schema/coworker.ts:121-122` ;
  `server/src/db/schema/responsibilities.ts:50-58`), et ils peuvent écrire dans une autre
  conversation (`server/src/plugins/builtin-routines.ts:113-117` ;
  `server/src/responsibilities/chat-tools.ts:125-127`). Une carte dans leur tour attend la personne
  (`server/src/approvals/resume-sweep.ts:268-271`).
- **Ce que le modèle lit** : une application, une collection, le web, un fichier du poste, la
  réponse d'une consultation (`server/src/agents/subagent.ts:429-468`), un relais.
- **Ce que le serveur donne de lui-même** : les faits retenus (`server/src/memory/store.ts:98-103`),
  les sources de mémoire, hors de la porte de chaque appel (`server/src/memory/runtime.ts:43-47`),
  le résumé d'un sujet (#507), les titres que relit un point de suivi
  (`server/src/proactive/engine.ts:180-195`).

### 5. Ce qui ressemble déjà à un niveau

- **Les défauts fermés** (spec 08) : un flux qui sort est fermé tant que l'exploitant ne l'ouvre pas
  (`server/src/sovereign-defaults.ts`).
- **Le service d'une source** (spec 17) : la porte de chaque appel refuse avant tout envoi, avec le
  motif `other_service` (`server/src/plugins/plugin-store/calls.ts:113-130`, `:342-357`) ; une
  source sans service est refusée (« Sans service, fermé »). C'est la forme d'un niveau posé sur une
  application, et d'un défaut fermé.
- **La marque du contenu extérieur** : jugée à chaque appel (`outsideContentAsks`,
  `server/src/approvals/outside-content.ts:987-1006`), avec une carte fermée (`:67-71`). C'est la
  forme d'une carte qu'aucune règle ne contourne.

### 6. Ce qui est relevé ailleurs

- **#590** porte le masquage des noms avant le modèle. Rien de tel n'existe dans `server/src`.
- **#551** prévoit la matrice des flux du dossier de sécurité type ; elle gagnera une colonne
  « comportement de niveau ».

## Ce qu'on ajoute

### 1. La règle : des sorties déclarées, fermées par défaut (issues 3 et 6)

**Chaque sortie a un comportement de niveau déclaré.** Il y en a quatre :

| Comportement | Ce que fait la sortie | Exemples en v1 |
|---|---|---|
| **Plafond** | Elle reçoit ce qui part si son plafond couvre le niveau de ce qui part. Sinon, refus ; vers une application plus basse, une carte fermée (point 5). | les points d'accès, les applications, les collections Albert |
| **Filtrée** | Elle ne rend que les objets d'un niveau inférieur ou égal à celui de la conversation. | `list_routines`, `list_goals`, `list_triggers`, les conversations proposées par titre |
| **Sans contenu** | Elle ne porte rien de la conversation : permise à tout niveau. | la liste des modèles, le courriel d'avis à texte fixe (spec 21, proposée, PR 731) |
| **Fermée au-dessus du premier niveau** | Elle ne sert que dans une conversation du premier niveau, pour des données du premier niveau. **C'est le défaut** de toute sortie qui n'en déclare pas d'autre. | tout le reste en v1 (point 8) |

**Jugée au moment de l'appel, au niveau de ce qui part.** Chaque appel à une sortie est jugé au
serveur quand il part, pas au début du tour. Ce qui part est, selon la sortie :

- la conversation à cet instant, pour un appel au modèle, un appel d'outil, la voix ou
  l'interface générative ;
- le plus haut de la conversation et de l'application lue, pour un outil d'application qui écrit
  ailleurs que dans son application (`save_file_to_computer`) ;
- la pièce jointe, avec le niveau qu'elle a gardé de son dépôt, pour l'OCR (point 6) ;
- l'objet, avec son niveau, pour un outil filtré.

**Le niveau d'une conversation** est gardé par le serveur (colonne proposée `channels.niveau`),
partagé par les membres d'un groupe. Il commence au plancher, le plus haut de celui du collègue IA
et de ceux des services de la personne (question 3). Il monte, et ne redescend jamais :

- dès que la personne le choisit dans le composeur : le choix part au serveur à l'instant, avant
  tout dépôt de pièce et avant le message ;
- quand un message entre : au niveau choisi, au moins au plancher des services de son autrice ;
- quand un collègue IA y prend un tour, à son plancher, partout où il répond : conversation, groupe
  où on le nomme ou l'ajoute, tâche qu'il exécute (question 11) ;
- quand un collègue IA appelle une application plus haute, quel que soit l'effet de l'outil
  (point 5) ;
- quand une tâche programmée ou un objectif plus haut y écrit (point 7).

**Le modèle ne monte jamais une conversation au-dessus du plafond de son tour.** Un appel qui le
ferait est refusé avant d'être fait. Sinon un contenu tiers piégé pourrait monter une conversation
pour de bon et lui fermer ses sorties. La personne monte le niveau elle-même, et le message de refus
le lui dit.

**Le tour s'arrête quand son modèle n'est plus permis.** Le point d'accès est une sortie comme les
autres : chaque appel au modèle est jugé avant de partir. Si la conversation a monté au-dessus du
plafond du tour, le tour s'arrête à son pas suivant, comme par « Arrêter », avec une ligne
(point 9). L'appel déjà parti ne portait que ce qui était entré avant. Un message en attente n'est
pas remis entre deux pas : il ouvre le tour suivant, au nouveau niveau, puisqu'un message d'une
exécution arrêtée n'est pas perdu (spec 14). C'est la ligne à ajouter au tableau des tours de la
spec 14, que l'issue 3 y reporte une fois cette spec confirmée (question 12). Un tour de harnais ou
d'agent externe n'a pas de pas que le serveur voie (spec 14, tableau des tours) : le serveur
l'arrête comme « Arrêter », et ce cas se teste à part.

**Le test d'inventaire.** Une table au serveur (proposée : `server/src/niveaux/sorties.ts`) déclare
le comportement de chaque sortie, et, pour chacune, le contrôle qui l'applique et le test de ce
contrôle. Un test échoue quand l'une de ces sources nomme une sortie que la table ne déclare pas, ou
quand une ligne de la table ne nomme ni contrôle ni test :

- chaque outil intégré que le serveur peut offrir à un collègue IA : tâches, objectifs,
  déclencheurs, mémoire, recherche, consultation, relais, ordinateur, et ceux qui viendront ;
- sous réserve de la question 15, chaque outil que le navigateur offre au tour (`input.tools`),
  comme `save_skill` et `save_bot` ;
- chaque entrée du catalogue figé des applications (`server/src/plugins/catalogue.ts`), et chacun de
  ses outils qui écrit ailleurs que dans son application ;
- chaque module de `server/src` qui ouvre une connexion vers l'extérieur : le test exige que la
  connexion passe par la décision de la table, comme le test du résolveur exige que chaque appel au
  modèle passe par lui (point 4) ;
- chaque variable qui ouvre un flux, c'est-à-dire toute lecture de `process.env` dans `server/src`,
  pas seulement dans `server/src/sovereign-defaults.ts` et la configuration : par exemple
  `OPENBOT_MODEL_OAUTH_FILE`, lue dans `server/src/index.ts:3344`
  ([#777](https://github.com/wevalue-consulting/escouade/issues/777)). Celles des sorties que tient
  le navigateur sont comprises : voix, dictée du navigateur, interface générative. Une variable lue
  par un objet `environment` (`server/src/voice/summary.ts:73`) ou par une bibliothèque hors de
  `server/src` échappe à cette source : c'est la précédente, celle des connexions, qui doit tenir.

**Un outil qui rend des objets d'ailleurs** (une autre conversation, un objet qui dure) se déclare
« filtrée », jamais seulement « fermée » : fermé, il servirait encore au premier niveau, et y ferait
entrer des objets plus hauts, test au vert. La table note, pour chaque outil intégré, s'il lit hors
de la conversation, pour que la PR qui le déclare le tranche.

**Déclarer n'est pas fermer.** Le test d'inventaire vérifie la déclaration ; un test par
comportement vérifie qu'elle s'applique. Pour un outil ou une application, la porte de chaque appel
lit la table et ferme au-dessus du premier niveau ce qu'elle n'y trouve pas : là, le défaut tient à
l'exécution. Pour un module ou une variable, une sortie nouvelle ne peut pas être fusionnée sans sa
ligne, son contrôle et son test, et la déclarer est un geste relu dans une PR. C'est ce test, pas la
liste écrite dans cette spec, qui tient la garantie dans la durée.

### 2. Un modèle par collègue IA (issue 1)

- Le propriétaire d'un collègue IA, ou un administrateur, lui choisit un modèle parmi ceux que le
  catalogue offre. Une fiche du paquet peut en nommer un (clé `model`, proposée).
- Le modèle d'un tour se résout au serveur : le choix de la personne pour cette conversation ;
  sinon le modèle du collègue IA ; sinon le modèle par défaut de l'instance. Avec des niveaux, une
  étape n'est retenue que si son modèle est permis au niveau de la conversation (point 4).
- Un modèle retiré du catalogue laisse le collègue IA au défaut
  (`server/src/channels/model-choice.ts:14-18`). Le registre écrit le changement
  (`bot.model_changed`, nom proposé).

### 3. Plusieurs points d'accès, chacun avec son plafond (issue 2)

- L'exploitant nomme des points d'accès supplémentaires, chacun avec son adresse, sa clé et ses
  modèles (par exemple `OPENBOT_MODELES=interne`, `OPENBOT_MODELES_INTERNE_BASE_URL`,
  `OPENBOT_MODELES_INTERNE_API_KEY`, noms à fixer par l'issue). Une clé sans adresse refuse le
  démarrage, comme aujourd'hui.
- Le catalogue réunit leurs modèles ; un modèle se désigne par son point d'accès et son nom. La
  liste et la vérification des modèles vont à chaque point d'accès, avec sa clé.
- Chaque point d'accès a un plafond, que l'exploitant écrit ; sans plafond écrit, le premier
  niveau. Sans niveaux déclarés, les plafonds ne se lisent pas.
- Un harnais ne reçoit, comme choix de la personne, qu'un modèle du point d'accès qu'il appelle.
- Le modèle d'un tour se construit avec l'adresse et la clé de son point d'accès : la résolution
  d'aujourd'hui par la variable que lit la bibliothèque (`resolveModel`, point 4) ne connaît qu'un
  point d'accès.

### 4. Les niveaux et le résolveur (issue 3)

- **La déclaration.** L'exploitant déclare de deux à quatre niveaux, dans l'ordre (proposé :
  `OPENBOT_NIVEAUX=Public,Interne,Réservé`). Un seul, ou aucun, revient au comportement
  d'aujourd'hui. Le démarrage est refusé si un nom revient deux fois ou contient un mot d'une
  mention réglementée (question 5).
- **Une échelle, pas des listes.** Une sortie permise à un niveau l'est à tous les niveaux plus bas.
- **Un seul résolveur** dit quel modèle, sur quel point d'accès, pour ce tour ou cet appel, à ce
  niveau :
  - pour un tour, la résolution du point 2, en ne retenant que des modèles dont le point d'accès
    couvre le niveau, puis le modèle que l'exploitant donne par défaut à ce niveau ; sinon, le tour
    est refusé avant tout envoi ;
  - pour un appel annexe, son modèle s'il est permis ; sinon, son repli d'aujourd'hui
    (« Ce qui existe déjà », 2). L'apprentissage ne lit que les conversations du premier niveau
    (question 8). Le résumé d'un sujet n'est pas porté au-dessus du premier niveau (point 8) ;
  - pour un appel hors conversation, le premier niveau, sur le point d'accès par défaut : il ne lit
    qu'un texte de l'administrateur et des noms de l'instance, jamais une conversation.
- **Une garde contre l'oubli.** Un test échoue si un module du serveur appelle un modèle sans passer
  par le résolveur : par `createModelCompleter`, ou directement à l'adresse du modèle
  (`chatCompletionsUrl`, `anthropicMessagesUrl`), comme le font aujourd'hui le titre
  (`server/src/channels/titler.ts:61-63`), l'apprentissage
  (`server/src/apprentissage/modele.ts:148-150`) et le résumé d'un appel vocal
  (`server/src/voice/summary.ts:75-77`). Elle cherche aussi le chemin du tour lui-même, où la
  bibliothèque lit l'adresse : `resolveModel(` et toute chaîne `fournisseur/modèle` remise au
  runtime (`server/src/copilot.ts:686-694`, `:826-832`, `:856-861`). Le jugement « avant chaque
  appel au modèle » se pose sur l'enveloppe du modèle de chaque tour, comme `withToolSearch` ou
  `withChatReasoning`, pas seulement là où le runtime résout la chaîne. Les harnais et les agents
  externes appellent leur modèle hors du serveur : ils sont fermés au-dessus du premier niveau en
  v1 (point 8).
- **Ce que prouve l'essai à deux faux points d'accès** (« Terminé quand ») : qu'aucun chemin
  d'aujourd'hui n'envoie au point d'accès plus bas. Il ne prouve rien d'un chemin ajouté demain ;
  c'est la garde qui le prend.
- **Le résolveur écrit la preuve** : une ligne par appel qu'il permet (point 10).

### 5. Les applications (issue 4)

- **Le niveau d'une application.** L'administrateur le pose à l'écran des applications, comme le
  service de la spec 17. Il vaut dans les deux sens : ce qui en revient est de ce niveau, et c'est
  son plafond pour ce qu'on lui envoie. Une application qui mêle des niveaux se classe à son plus
  haut, même si elle renvoie hors du déploiement (une messagerie) : le guide de l'administrateur le
  dit, avec ce que cela coûte (« Ce que la spec garantit », 11). Un niveau par outil plutôt que par
  application viendra plus tard.
- **Une application non classée est fermée** au-dessus du premier niveau, en lecture comme en
  écriture, et l'écran la signale (question 10).
- **Les outils intégrés ne sont pas des applications.** Tâches, objectifs, déclencheurs et mémoire
  ont chacun leur comportement déclaré (points 7 et 8), pas un niveau d'application. Sans cela, la
  question 10 fermerait les tâches programmées sur toute instance à niveaux.
- **Ce que le modèle reçoit.** Le résultat de tout appel entre dans le tour, que l'outil lise ou
  écrive. `classifyTool` range d'ailleurs en écriture un outil non annoncé et tous les outils d'un
  serveur ajouté par adresse (`server/src/plugins/catalogue.ts:1640`, `:1650-1652`), ce qui est
  prudent pour les cartes, mais ouvrirait les niveaux. Donc, quel que soit l'effet de l'outil : la
  porte de chaque appel refuse, avant tout envoi, tout appel à une application plus haute que le
  plafond du tour, et inscrit `mcp.call_rejected` avec le motif `level` (nom proposé) ; tout appel
  permis monte la conversation au niveau de l'application.
- **Ce qui part vers l'application.** Un appel, lecture comprise, envoie des arguments. Vers une
  application plus basse que la conversation, il passe par une carte fermée (« Autoriser une fois »,
  « Refuser ») qui nomme les deux niveaux, comme celle du contenu extérieur. Aucune règle ni
  relecture automatique ne la contourne ; l'exploitant peut en faire un refus (question 4). Dans un
  tour sans la personne (tâche, objectif), la carte attend la personne, comme toute carte
  aujourd'hui.
- **Un outil qui écrit ailleurs** que dans son application est jugé aussi comme la sortie où il
  écrit. `save_file_to_computer` écrit sur le poste, fermé au-dessus du premier niveau (point 8) :
  il est refusé dès que la conversation ou l'application lue est au-dessus.
- **Les collections Albert** portent un niveau. Leur question part au point d'accès qui les sert :
  elle est jugée au plafond de ce point d'accès au moment de l'appel, et l'écran refuse de classer
  une collection plus haut que ce plafond.
- **Les courtiers** (Composio, Arcade) : les applications qu'ils branchent sont fermées au-dessus du
  premier niveau en v1.

### 6. Les pièces jointes (issue 4)

- Le choix « Niveau » part au serveur avant tout dépôt (point 1). La route du dépôt lit le niveau de
  la conversation, et **la pièce le garde** (colonne proposée) : c'est le niveau de sa naissance.
- L'OCR est fermé au-dessus du premier niveau en v1 : un PDF scanné déposé plus haut est refusé
  comme aujourd'hui sans OCR. La relecture d'un PDF par l'OCR, après un redémarrage ou sur une autre
  instance du serveur, est jugée au niveau gardé par la pièce : un PDF lu à son dépôt se relit, quel
  que soit le niveau de la conversation depuis. Avec plusieurs instances du serveur (spec 12), ce cas
  est ordinaire.
- Une image ou le texte d'un document joint partent au modèle avec la conversation, au niveau de
  celle-ci.

### 7. Les tâches programmées et les objectifs (issue 5)

- **Leur niveau.** Une tâche programmée ou un objectif porte le niveau de la conversation où le
  modèle l'a créé (`create_routine`, `create_goal`). Quand on le change (`update_routine`, un
  objectif qui écrit son avancement ou son dernier résultat), il monte au niveau de la conversation
  d'où on le change, s'il est plus haut ; il ne redescend pas. Créé ou changé à l'écran, il garde
  son niveau, le premier pour un objet neuf.
- **Leur exécution.** Elle entre dans la conversation où elle écrit, qui monte au plus haut du
  niveau de l'objet, du sien et du plancher du collègue IA. Si aucun modèle de ce collègue IA n'y
  est permis, l'exécution est refusée avant tout envoi, la conversation le dit, et le registre
  l'inscrit.
- **Leurs outils de liste sont filtrés.** `list_routines`, `list_goals` et `list_triggers` ne
  rendent que les objets d'un niveau inférieur ou égal à celui de la conversation, au moment de
  l'appel. Le filtre vaut pour chaque objet nommé, pas seulement pour l'objet listé : le titre de la
  conversation où écrit une tâche (`server/src/plugins/builtin-routines.ts:358-366`), qui a pu
  monter depuis la tâche, et le titre de l'objectif que vise un déclencheur
  (`server/src/responsibilities/trigger-tools.ts:193-196`) ; un titre plus haut est tu. Un objet
  plus haut ne se change ni ne se supprime depuis une conversation plus basse : le modèle ne le
  voit pas, et la personne le fait à l'écran.
- **Le titre d'une conversation porte le niveau de celle-ci.** Le refus de `create_routine` et les
  conversations proposées par titre ne nomment que des conversations d'un niveau inférieur ou égal.
- **Les déclencheurs** sont fermés au-dessus du premier niveau en v1 : `create_trigger` est refusé
  plus haut, et un déclencheur ne réveille un objectif que si l'objectif et la conversation où il
  écrit sont au premier niveau. Le contenu d'un événement est donc tenu pour du premier niveau,
  comme l'a déclaré celui qui a créé le déclencheur à ce niveau.
- **Les points de suivi** ne relisent que des titres et des applications du premier niveau, et ce
  qu'ils lèvent est du premier niveau. Cela couvre la vérification, qui relit les titres de ses
  points levés, de ses tâches et des points masqués (`server/src/proactive/engine.ts:180-195`,
  `server/src/proactive/window.ts:164-166`), un point commencé, qui devient une tâche dans une
  conversation à elle, et le rappel (`server/src/proactive/ping.ts`), qui porte leurs titres.

### 8. Ce qui est fermé au-dessus du premier niveau en v1 (issues 6 et 7)

Le défaut, sans rien à déclarer de plus. Ce tableau dit ce que « fermé » veut dire pour chacun, et
ce qu'une issue « plus tard » ouvrira. Le test d'inventaire y ajoutera ce que la spec n'a pas vu.

| Sortie | Fermée au-dessus du premier niveau, en v1 | Plus tard |
|---|---|---|
| Voix en direct, `ask_agent` compris | Le serveur ne délivre pas de jeton d'appel dans une conversation au-dessus. Pendant un appel qu'il a ouvert, la conversation ne monte pas au-dessus : le choix « Niveau » et l'appel d'une application plus haute sont refusés, et une tâche plus haute attend, jusqu'à la fin de l'appel (question 13). Le serveur tient sa propre fenêtre par appel qu'il a ouvert, puisqu'il l'oublie aujourd'hui dès la poignée de main (`server/src/voice/routes.ts:86-90`) : au moins la durée du jeton (cinq minutes, `server/src/voice/provider.ts:128`) plus la limite que tient le navigateur (quinze minutes, `app/src/lib/voice/session.ts:180`), avec une marge ; il ne la ferme que sur la transcription de cet appel-là. | Un plafond de la voix ; le tour lancé par `ask_agent` prend ce plafond, et le serveur le reconnaît par l'appel qu'il a ouvert, pas par le navigateur. |
| Dictée par le serveur et dictée du navigateur | La route de la dictée par le serveur la refuse. La dictée du navigateur ne passe pas par le serveur : il l'annonce fermée au navigateur, comme `OPENBOT_BROWSER_DICTATION` aujourd'hui (`rssi.md:36`), et le composeur ne l'offre pas ; c'est le navigateur qui l'applique. | Un plafond. |
| OCR | Point 6. | Un plafond. |
| Recherche web | Refusée à la porte de chaque appel. | Un plafond. |
| Ordinateur des collègues IA : tous ses outils, terminal compris, et `save_file_to_computer` | Refusé à chaque appel, au niveau du moment. Le poste ne reçoit, par les collègues IA, que des données du premier niveau au moment où elles y entrent : un poste par personne suffit. Ce qu'une application y a posé avant d'être classée plus haut, ou ce que la personne y pose elle-même, y reste (« Ce que la spec garantit », 11). | Un poste par niveau, choisi à chaque appel, et un réseau sans sortie par niveau, par le superviseur. |
| Interface générative | Le flux du serveur refuse un composant dès que la conversation dépasse le premier niveau, même au milieu d'un tour. | Un plafond. |
| Déclencheurs | Point 7. | Un niveau posé à la création. |
| Consultation et sous-agent | Refusés. Au premier niveau, le plafond du tour consulté ou du sous-agent est le premier niveau, quel que soit le modèle du spécialiste : la porte lui refuse tout appel à une application plus haute, et sa réponse ne rapporte que ce qu'il a pu lire au premier niveau. | Un plafond, le plus bas du sien et de celui du tour qui consulte ; la conversation qui consulte monte au retour. |
| Relais | Ni départ ni arrivée au-dessus. | La conversation qui reçoit monte au niveau de celle qui envoie. |
| Résumé porté d'un sujet (#507) | Pas porté au sujet suivant, qui commence sans résumé et le dit. | Le résumé porte le niveau du sujet. |
| Mémoire | Rien n'est retenu au-dessus : `remember_personal_fact` et `save_observed_memory` sont refusés. Une source de mémoire n'importe que d'une application du premier niveau (question 14). `recall_personal_memory` rend des faits venus d'ailleurs : il est « filtrée ». Chaque tour reçoit les faits hors de la porte (`server/src/memory/ingestion.ts:421-423` ; `server/src/memory/runtime.ts:43-47`), par une seule requête, `eligibleRows` (`server/src/memory/store.ts:104-182`). Un classement n'agit pas en arrière, d'où deux règles. **Un fait qui garde son application**, importé par une source (`store.ts:520-527`, filtré par source à `:142-150`) ou formé par un point de suivi (`form_memory`, `server/src/proactive/engine.ts:424-441`), n'est donné à un tour que si le niveau actuel de cette application est inférieur ou égal à celui de la conversation, jugé à chaque tour dans `eligibleRows` : classer l'application plus haut le retire des conversations plus basses, sans nouvelle lecture. **Un fait dicté ou formé en conversation** porte le niveau de la conversation où il est formé, le premier en v1, et n'est donné qu'à une conversation d'un niveau égal ou supérieur. `save_observed_memory` ne garde pas l'application d'où vient son contenu (`sourceRef: null`, `server/src/memory/tools.ts:167` ; son `sourceApp` est un texte du modèle) : un classement ne l'atteint pas. `contextFor` ne reçoit pas la conversation (`ingestion.ts:421`) : l'issue la retrouve par le fil source (`withSourceThread`, `memory/tools.ts:55`). | Un niveau par fait écrit au-dessus, et un filtre ; proposé pour la même issue : `save_observed_memory` qui nomme l'outil lu dans ce tour, comme `form_memory`, pour qu'un classement atteigne aussi ces faits. |
| Courtiers d'applications | Point 5. | Le plafond du courtier. |
| Harnais du déploiement, agents externes, relais OAuth des modèles | Le tour leur est refusé ; leur plafond est le premier niveau, contre lequel la porte juge les outils qu'ils rappellent ; le serveur les arrête si la conversation monte. | Un plafond écrit par l'exploitant, au plus celui du point d'accès appelé. |
| Notifications mobiles, Slack, Teams, SMS, salon Tchap (spec 21, proposée, PR 731) | Rien ne part d'une conversation au-dessus. Le courriel d'avis à texte fixe est « sans contenu ». | Un plafond. |

### 9. Ce que voit la personne (issues 3 à 7)

Les mots suivent le skill `openbot-copy` et le glossaire. Chaque phrase est fixe, avec un code du
catalogue `shared/person-messages.ts`. Propositions :

- dans l'en-tête de la conversation, son niveau, dès qu'il y en a plus d'un ; dans le composeur, un
  choix « Niveau » qui ne propose que de monter ;
- quand le niveau monte : « Cette conversation passe au niveau « Réservé » : <cause>. Elle n'en
  redescendra pas. » ;
- un tour arrêté : « <Collègue IA> s'est arrêté : son modèle ne peut pas recevoir le niveau
  « Réservé ». Ce qu'il a fait reste. » ;
- un tour, une tâche ou un objectif refusé : « <Collègue IA> ne peut pas travailler au niveau
  « Réservé » : aucun de ses modèles n'y est permis. Rien n'a été envoyé. » ;
- un appel d'application refusé : « <Collègue IA> n'a pas utilisé <Application> : elle est classée
  « Réservé », au-dessus de ce que son modèle peut recevoir. Pour qu'il s'en serve, choisissez
  « Réservé » dans le composeur. » La dernière phrase ne vient que si un modèle du collègue IA y est
  permis ;
- la carte d'un appel vers plus bas : « Cette conversation est au niveau « Réservé ». <Application>
  est classée « Interne » : ce que <Collègue IA> lui envoie quittera ce niveau. » ;
- une sortie fermée : « <Fonction> n'est pas permise au niveau « Réservé ». », avec ce que la
  personne peut faire (écrire au lieu de dicter, ouvrir une conversation du premier niveau).

Le modèle lit des textes à part, écrits pour lui, en anglais comme le reste de ses consignes.

### 10. Le registre et la preuve (issues 3 à 7)

- Chaque montée de niveau : `conversation.level_raised` (nom proposé), avec la cause.
- Chaque refus et chaque carte : la ligne de son chemin, sans le texte de la conversation.
- **Chaque appel au modèle a sa ligne**, écrite par le résolveur : le genre d'appel (tour, appel
  annexe, hors conversation), le modèle, le point d'accès, **le plafond de ce point d'accès au moment
  de l'appel**, et le niveau. Les plafonds sont des variables que l'exploitant peut changer : la
  preuve ne peut pas les relire après coup. `model_usage` ne note aujourd'hui que les tours ; l'issue
  3 y ajoute ces colonnes et les appels annexes, ou une table à côté.
- Un appel d'application permis porte les deux niveaux dans `mcp.call_succeeded`.
- Le guide du RSSI gagne une section « Les niveaux de sensibilité » : ce qu'ils sont, ce qu'ils ne
  sont pas, le comportement de chaque sortie, comment vérifier, et ce que la spec ne garantit pas.

### 11. Ce que la spec garantit, et ce qu'elle ne garantit pas

**La garantie**, sur une instance à niveaux, une fois les issues de la v1 livrées : **au-dessus du
premier niveau, rien ne sort que par une sortie déclarée, jugée au moment de l'appel au niveau de ce
qui part.**

| Ce qui la tient | Preuve |
|---|---|
| Toute sortie a un comportement déclaré, avec le contrôle qui l'applique et son test. Un outil ou une application absents de la table sont fermés au-dessus du premier niveau par la porte de chaque appel. Un outil offert par le navigateur ne passe pas par cette porte : sous réserve de la question 15, c'est le serveur qui le retire de `input.tools` au-dessus du premier niveau. | Le test d'inventaire, qui vérifie la déclaration (point 1). |
| Chaque comportement fait ce qu'il dit. | Un test par sortie de la v1 et par sortie fermée du point 8. |
| Aucun appel au modèle ne part vers un point d'accès dont le plafond est sous le niveau du moment. | Le résolveur ; le test qui échoue sur tout appel qui ne passe pas par lui, `createModelCompleter`, appel direct, `resolveModel(` ou chaîne remise au runtime ; l'essai à deux faux points d'accès, pour les chemins d'aujourd'hui ; la ligne de chaque appel, avec le plafond du moment. |
| Aucun appel d'application, lecture ou écriture, ne part vers une application plus haute que le plafond du tour, et tout appel permis monte la conversation. | `mcp.call_rejected` avec le motif `level` ; `conversation.level_raised` ; le test avec un outil rangé en écriture. |
| Un tour consulté, un sous-agent, un harnais ou un agent externe ne fait rien entrer au-dessus du premier niveau : son plafond est le premier niveau. | La porte de chaque appel, jugée contre ce plafond ; un test par genre de tour. |
| Aucun appel d'application ne part vers plus bas sans la carte. | `mcp.call_rejected`, `mcp.call_succeeded` avec les deux niveaux, la décision de chaque carte. |

**Ce qu'elle ne garantit pas :**

- **Que le niveau soit juste.** Il se déclare. Un texte réservé collé dans une conversation du
  premier niveau part au modèle de ce niveau. Les planchers réduisent ce risque, sans l'ôter.
- **Ce qu'une sortie fait de ce qu'elle reçoit**, ni un plafond juste. Une application qui renvoie
  ailleurs, un plafond trop haut écrit par l'exploitant : le registre montre après coup ce qui y est
  parti, il ne l'empêche pas. Une application qui mêle des niveaux, classée à son plus haut (point
  5), reçoit sans carte ce qu'une conversation de ce niveau lui envoie, même si elle le renvoie hors
  du déploiement. L'autre choix, la classer au plus bas, ferait entrer son contenu haut dans une
  conversation basse : il est écarté.
- **Le contenu d'une application non classée.** Elle sert au premier niveau (question 10) : ce
  qu'elle rend y est tenu pour du premier niveau, quel qu'il soit. C'est l'état de toute application
  le jour où l'exploitant écrit `OPENBOT_NIVEAUX`, et de toute application ajoutée ensuite, jusqu'à
  son classement.
- **Ce qu'un classement vers le haut laisse derrière lui.** Il retire des conversations plus basses
  les faits que la mémoire garde avec cette application : ceux d'une source et ceux d'un point de
  suivi (point 8). Il n'atteint rien d'autre de ce que l'application a déjà fait entrer : les
  conversations et les objets qui durent qui l'ont appelée, qui gardent son contenu dans leur
  historique, à leur niveau ; les faits formés en conversation par `save_observed_memory`, qui ne
  gardent pas leur application ; les fichiers que `save_file_to_computer` a posés sur le poste,
  partagé par les collègues IA de la personne (`server/src/computer/computer-key.ts:16-22`).
  Activer les niveaux sur une instance en service laisse donc tout cela au premier niveau. Le guide
  de l'administrateur le dit, et demande de classer les applications dès l'écriture de
  `OPENBOT_NIVEAUX`, avant de rouvrir l'instance aux personnes, puis dès leur ajout. Monter au
  classement les conversations qui ont appelé l'application, que la porte connaît par le fil de
  chaque appel (`server/src/plugins/plugin-store/calls.ts:1355`), est une issue « plus tard ».
- **Une sortie que le test ne sait pas relever** : une bibliothèque qui ouvre sa propre connexion
  hors des modules qu'il lit, une sortie du navigateur qu'aucune variable du serveur n'ouvre. Le test
  rend l'oubli visible ; il ne le rend pas impossible. Pour une sortie que tient le navigateur sans
  passer par le serveur, comme la dictée du navigateur, le serveur ne fait que l'annoncer fermée :
  un navigateur modifié peut passer outre.
- **Ce que la personne dit dans un appel vocal**, ou ce que le navigateur a déjà envoyé au
  fournisseur de la voix : au premier niveau, par construction.
- **Le premier niveau lui-même.** Il garde les sorties d'aujourd'hui : le terminal du poste n'y est
  fermé que par le réseau de la composition (`SORTIE_HOTES`), et pas sur l'installation d'essai ni
  l'image tout-en-un (`rssi.md:62`).
- **Une preuve par envoi pour chaque sortie.** La preuve en une requête couvre les appels au modèle
  et aux applications ; pour les autres, elle repose sur les tests et les refus inscrits.
- **Une protection réglementaire**, ni ce que la personne recopie ailleurs, ni les systèmes du
  client (non-objectifs).

## Autres voies écartées

- **Énumérer les sorties une à une.** C'était la forme des trois premières versions de cette spec ;
  chaque relecture en a trouvé d'oubliées. Une liste écrite vieillit dès la PR suivante. Les défauts
  fermés et le test d'inventaire la remplacent.
- **Ouvrir en v1 la voix, l'ordinateur ou les consultations avec un plafond.** Chacune a ses
  chemins propres : la voix passe par le navigateur, le poste garde des fichiers et un terminal, la
  consultation revient dans un autre tour. Les ouvrir demande une règle chacune, que les issues
  « plus tard » écriront.
- **Un poste par niveau en v1.** Fermer l'ordinateur au-dessus du premier niveau est plus simple et
  tient : les collègues IA n'y posent que des données du premier niveau au moment où elles y
  entrent.
- **Laisser le modèle monter une conversation au-dessus du plafond de son tour.** Un contenu tiers
  piégé la monterait pour de bon, sans que personne l'ait décidé.
- **Laisser finir le tour en cours quand le niveau dépasse son plafond.** Sûr aussi, mais la personne
  qui monte le niveau veut que la suite en tienne compte, et l'invariant « aucun appel au modèle
  au-dessus du plafond » se teste plus simplement.
- **Deviner la sensibilité par un modèle.** Il faudrait envoyer le texte à un modèle pour savoir
  s'il peut y aller. Un détecteur local pourra proposer de monter, plus tard ; il ne décidera pas.
- **Un niveau par message.** Le modèle relit toute la conversation à chaque tour.
- **Laisser redescendre.** Le contenu reste dans l'historique, que le modèle relit.
- **Une instance par niveau.** Possible dès aujourd'hui, et seule voie pour des informations qui
  demandent une homologation à part. Écartée comme réponse ordinaire : deux exploitations, deux jeux
  de collègues IA.
- **Des listes de sorties par niveau** plutôt que des plafonds : une erreur d'écriture ouvrirait au
  niveau haut ce que le niveau bas ferme.
- **Choisir le modèle par une consigne au collègue IA.** Ce qui protège est tenu par le serveur.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Les niveaux pris pour une protection réglementaire. | Le guide du RSSI le dit en tête de section ; le démarrage refuse les mots des mentions réglementées (question 5). |
| La personne colle un texte réservé dans une conversation du premier niveau. | Les planchers ; le choix « Niveau » visible ; le guide des agents. Le risque reste : le niveau se déclare. |
| Une sortie nouvelle échappe à la règle. | Fermée au-dessus du premier niveau tant qu'elle n'est pas déclarée ; le test d'inventaire échoue sur elle. |
| Au-dessus du premier niveau, beaucoup de fonctions manquent (voix, ordinateur, consultation, web). | C'est le prix d'une garantie qui tient. Chaque refus dit quoi faire ; chaque ouverture est une issue « plus tard », rangée par la session de pilotage selon l'usage. |
| À l'activation des niveaux, les applications non classées s'arrêtent au-dessus du premier niveau. | L'écran liste les applications non classées ; le guide de l'administrateur dit de les classer dès l'écriture de `OPENBOT_NIVEAUX`, avant de rouvrir l'instance aux personnes. |
| Les cartes d'un appel vers plus bas se multiplient. | Classer les applications au bon niveau ; l'exploitant peut choisir le refus. |
| Une tâche programmée écrite haut monte une conversation basse où elle écrit. | La ligne de montée nomme la tâche ; la personne la déplace ou la supprime à l'écran. |
| Un appel vocal bloque la montée d'une conversation. | Le message dit de terminer l'appel ; la fenêtre que le serveur tient pour l'appel borne l'attente. |
| Un point d'accès mal déclaré (plafond trop haut). | Écrit par l'exploitant comme l'adresse ; le registre montre, avec le plafond du moment, ce qui y est parti. |

## Questions ouvertes

Chaque question porte une proposition, qui se tranche avec elle (règle du README des specs).

1. **Niveaux fixes ou déclarés ?** Proposition : déclarés par l'exploitant, ordonnés, de deux à
   quatre. Chaque administration a ses mots.
2. **Où l'exploitant les écrit-il ?** Proposition : en variables d'environnement, comme chaque flux
   qui sort, dans le dépôt privé de l'instance. Le niveau des applications et les planchers se
   posent à l'écran, par l'administrateur.
3. **Un plancher par service ?** Proposition : oui, posé avec les services de la spec 17. Une
   personne de deux services prend le plus haut.
4. **Un appel vers une application plus basse, lecture comprise : refus ou carte ?** Proposition :
   une carte fermée par défaut, que l'exploitant peut changer en refus.
5. **Refuser les mentions réglementées comme noms de niveau ?** Proposition : oui, au démarrage, par
   mot, sans tenir compte de la casse ni des accents. Les tirets, les espaces, les apostrophes, les
   soulignés et tout signe qui n'est pas une lettre séparent les mots : « Secret-Défense » ou
   « Diffusion-Restreinte » sont refusés. Un nom est refusé s'il contient, comme mot entier, l'un
   de ces mots : « secret », « restreint » ou « restreinte », « restricted »,
   « confidentiel » ou « confidentielle », « confidential », « cosmic », « défense », « UE »,
   « EU », « NATO », « OTAN », ou les abréviations « DR », « CD », « SD » et « TSD ». Aucun ne se
   cherche à l'intérieur d'un mot : « Publique », « Bleu » ou « Secrétariat » restent permis. Ils
   couvrent :
   - les mentions françaises : « Diffusion Restreinte », « Secret », « Très Secret », et les anciens
     timbres d'avant 2021 (« Confidentiel Défense », « Secret Défense », « Très Secret Défense ») ;
   - les quatre marquages de l'Union européenne : RESTREINT UE / EU RESTRICTED, CONFIDENTIEL UE /
     EU CONFIDENTIAL, SECRET UE / EU SECRET, TRÈS SECRET UE / EU TOP SECRET. Ils sont à l'article 3,
     paragraphe 2, de la décision (UE) 2026/569 du Conseil du 19 novembre 2026 (JO L du 2 décembre
     2026), dont l'article 81 abroge au 22 décembre 2026 la décision 2013/488/UE, qui les portait à
     son article 2 ;
   - les quatre marquages de l'OTAN : NATO RESTRICTED, NATO CONFIDENTIAL, NATO SECRET, COSMIC TOP
     SECRET.

   « Sensible » reste permis, mais le guide dit qu'un niveau de ce nom ne fait pas de l'instance un
   système d'information sensible au sens de l'instruction interministérielle n° 901.
6. **Le masquage des noms : ici ou à part ?** Proposition : à part, dans #590. Plus tard, un plafond
   pourra exiger le masquage au lieu de refuser.
7. **Ce que la v1 rend conscient du niveau.** Proposition : le modèle de la conversation et ses
   appels annexes, les applications et leurs appels, les pièces jointes, les tâches programmées et
   les objectifs avec leurs outils de liste. Tout le reste est fermé au-dessus du premier niveau
   (« Ce qu'on ajoute », 8), et chaque ouverture est une issue « plus tard ».
8. **L'apprentissage au-dessus du premier niveau ?** Proposition : non. Ce qu'il produit se partage
   à d'autres personnes.
9. **Quelqu'un peut-il baisser un niveau ?** Proposition : non, personne, administrateur compris. Un
   nouveau sujet repart du plancher.
10. **Une application non classée.** Proposition : fermée au-dessus du premier niveau, lecture et
    écriture, tant que l'administrateur ne l'a pas classée. Au premier niveau, elle sert comme
    aujourd'hui : c'est le défaut fermé appliqué aux applications.
11. **Le plancher d'un collègue IA.** Proposition : il vaut partout où il répond ; son tour monte la
    conversation à son plancher si un de ses modèles y est permis, sinon il ne répond pas.
12. **Le tour en cours quand le niveau dépasse son plafond.** Proposition : il s'arrête à son pas
    suivant ; ce qu'il a fait reste, et le message en attente ouvre le tour suivant.
13. **Un appel vocal en cours.** Proposition : tant qu'il dure, dans la fenêtre que le serveur tient
    pour lui (« Ce qu'on ajoute », 8), la conversation reste au premier niveau, et ce qui la
    monterait est refusé avec un message qui dit de terminer l'appel. Autre
    voie, écartée en v1 : couper l'appel quand le niveau monte ; c'est le navigateur qui tient la
    connexion, et le serveur ne la coupe pas.
14. **La mémoire au-dessus du premier niveau.** Proposition : rien n'y est retenu en v1. Un fait
    qui garde son application (d'une source, ou de `form_memory`) n'est donné qu'à une conversation
    d'un niveau au moins égal au niveau actuel de l'application ; un fait dicté ou formé en
    conversation porte le niveau de la conversation où il est formé (« Ce qu'on ajoute », 8). Autre
    voie, renvoyée à plus tard : un niveau par fait écrit au-dessus du premier niveau.
15. **Les outils que le navigateur offre au tour.** Une partie des outils d'un tour vient du
    navigateur (`input.tools`). Deux font passer un texte d'une conversation à toutes les autres :
    `save_skill` (`app/src/lib/copilot/skill-tools.tsx:119`) et `save_bot`
    (`app/src/lib/copilot/bot-tools.tsx:98`). Une compétence ou des consignes rédigées dans une
    conversation « Réservé » partiraient ensuite avec chaque tour qui les tient, à tout niveau,
    même si la personne voit le texte entier et appuie sur le bouton. Proposition : le test
    d'inventaire et la porte lisent tout outil offert au tour, par le serveur ou par le navigateur,
    puisque le serveur voit `input.tools` et chaque appel dans le flux ; `save_skill` et `save_bot`
    gardent le défaut, fermés au-dessus du premier niveau.
16. **Palier, étape et lot.** Proposition : D, pilote administration, lot homologation ; B si le
    premier client traite des données sensibles dans ses cas d'usage. À confirmer par Félix.

## Terminé quand

- Sans niveaux déclarés, le comportement est celui d'aujourd'hui : les tests existants passent, et
  un test le dit pour le résolveur et pour la table des sorties.
- Un collègue IA a son modèle, que son tour emploie ; `model_usage` le note avec le point d'accès.
- **Le test d'inventaire** échoue quand on ajoute un outil intégré, un outil offert par le
  navigateur (sous réserve de la question 15), une entrée du catalogue, un module qui ouvre une
  connexion vers l'extérieur ou une lecture de `process.env` qui ouvre un flux sans déclarer son
  comportement de niveau, et quand une ligne de la table ne nomme ni contrôle ni test. Un outil ou
  une application absents de la table sont fermés au-dessus du premier niveau par la porte de
  chaque appel, test à l'appui.
- La garde du résolveur trouve un appel au modèle par `createModelCompleter`, par un appel direct à
  son adresse (`chatCompletionsUrl`, `anthropicMessagesUrl`), par `resolveModel(` ou par une chaîne
  `fournisseur/modèle` remise au runtime ; le titre, l'apprentissage, le résumé d'un appel vocal et
  le modèle de chaque tour passent par le résolveur.
- Un essai d'intégration, avec deux faux points d'accès de plafonds différents, montre qu'une
  conversation « Réservé » n'envoie **aucune** requête au point d'accès de plafond plus bas : ni
  tour, ni appel annexe, ni, quand l'essai refuse la carte, recherche dans une collection Albert d'un
  niveau plus bas. Chaque appel permis laisse sa ligne, avec le plafond du moment.
- Un tour dont la conversation monte au-dessus de son plafond s'arrête à son pas suivant, sans
  appeler le modèle ; un message en attente plus haut que le plafond n'est pas remis entre deux pas,
  et ouvre le tour suivant au nouveau niveau.
- Le choix « Niveau » monte la conversation au serveur avant tout dépôt ; une pièce garde son
  niveau ; un PDF scanné déposé au-dessus du premier niveau ne part pas à l'OCR, et un PDF lu à son
  dépôt se relit après un redémarrage, quel que soit le niveau de la conversation depuis.
- Tout appel à une application plus haute que le plafond du tour est refusé avant tout envoi, et
  tout appel permis monte la conversation au niveau de l'application, quel que soit l'effet de
  l'outil : le test le montre avec un outil rangé en écriture d'un serveur ajouté par adresse. Un
  appel vers une application plus basse passe par la carte fermée, et rien ne part avant la
  décision ; une application non classée est fermée au-dessus du premier niveau.
- `save_file_to_computer` est refusé quand la conversation ou l'application lue est au-dessus du
  premier niveau.
- Une tâche programmée ou un objectif écrit dans une conversation « Réservé » monte la conversation
  « Public » où il écrit, ou est refusé ; `list_routines`, `list_goals`, `list_triggers` et le refus
  de `create_routine` ne rendent rien d'un niveau plus haut que la conversation, ni objet listé ni
  objet nommé (le titre de la conversation où écrit une tâche, celui de l'objectif d'un
  déclencheur), chacun par un test.
- Le plancher d'un collègue IA vaut dans une conversation, un groupe et une tâche, chacun par un
  test ; le niveau ne redescend jamais, par aucune route.
- Chaque sortie du tableau « fermé au-dessus du premier niveau » est refusée au-dessus, au moment de
  l'appel, chacune par un test : la voix (pas de jeton, et pas de montée dans la fenêtre que le
  serveur tient pour un appel ouvert, jusqu'à la transcription de cet appel ou la fin de la
  fenêtre), l'ordinateur à chaque appel, l'interface générative au milieu d'un tour, les
  déclencheurs, la mémoire, les harnais et agents externes (arrêtés si la conversation monte).
- Une consultation ou un sous-agent lancé au premier niveau, par un spécialiste dont le modèle a un
  plafond plus haut, se voit refuser l'appel à une application plus haute que le premier niveau.
- Classer « Réservé » une application retire de toute conversation du premier niveau, dès le tour
  suivant et sans nouvelle lecture, les faits qu'une source de mémoire en a importés et ceux qu'un
  point de suivi a formés sur elle (`form_memory`). Un fait formé en conversation porte le niveau de
  cette conversation, et n'est donné à aucune conversation plus basse.
- Le démarrage refuse un nom en double, un nom qui contient un mot de la question 5, une clé sans
  adresse ; un test essaie chacun des marquages de la question 5, écrit avec des espaces et avec
  des tirets.
- Le guide du RSSI a sa section « Les niveaux de sensibilité », avec le comportement de chaque
  sortie et ce que la spec ne garantit pas ; les guides de l'administrateur et des agents sont à
  jour, celui de l'administrateur avec ce qu'un classement vers le haut laisse derrière lui.
- Démonstration sur une instance d'essai à deux points d'accès : une conversation « Réservé » ne
  laisse aucune trace dans les journaux du point d'accès mutualisé.

## Découpage en issues

Les issues se créent après la fusion de cette spec, dans le dépôt escouade. Chacune met à jour sa
page du guide dans le même commit (`CLAUDE.md`).

**Les bancs de mutants.** Chaque issue relit les bancs qui visent les fichiers qu'elle change, met à
jour ceux dont une ligne cherchée change, et les relance (`CLAUDE.md`). Les listes ci-dessous
viennent de cette commande, lancée sur `e82c4e0` à la racine du dépôt. Un banc vise un fichier quand
il écrit son chemin entre guillemets, depuis la racine, depuis `server/` ou depuis `app/` :

```bash
f=server/src/index.ts; grep -lE "[\"'\`](\.\./)?($f|${f#server/}|${f#app/})[\"'\`]" server/scripts/mutants-*.ts
```

La commande fait foi plutôt que la liste : l'issue la relance sur chaque fichier qu'elle change
vraiment. Toute issue qui ajoute une phrase à `shared/person-messages.ts` relit `mutants-elision`.

**Les issues de la v1**, en étape « pilote administration » (proposée) :

1. **Un modèle par collègue IA** (« Ce qu'on ajoute », 2).
   - Prérequis : aucun. Zone sensible : migrations. Label `zone-sensible`.
   - Bancs : `mutants-ecrans-masques` (`model-catalogue.ts`), `mutants-identite`
     (`tenant-package.ts`), `mutants-chef-equipe` et `mutants-menage-v1` (`agents/routes.ts`),
     `mutants-menage-v1` (`agents/profile-store.ts`), `mutants-apprentissage`, `mutants-chaine`,
     `mutants-consultation` et `mutants-retrait-intelligence` (`copilot.ts`).
   - Terminé quand : un collègue IA du paquet et un collègue IA créé à l'écran tournent chacun sur
     leur modèle ; un modèle retiré les ramène au défaut ; le choix de la personne l'emporte.
2. **Plusieurs points d'accès, chacun avec son plafond** (« Ce qu'on ajoute », 3).
   - Prérequis : issue 1. Zone sensible : sortie réseau. Label `zone-sensible`.
   - Bancs : `mutants-ecrans-masques` (`model-catalogue.ts`) ; pour `config.ts`,
     `mutants-dictee-navigateur`, `mutants-retrait-intelligence`, `mutants-searxng`,
     `mutants-vigilance` ; pour `index.ts`, `mutants-apprentissage`, `mutants-consultation`,
     `mutants-jetons`, `mutants-memoire-service`, `mutants-retrait-intelligence`,
     `mutants-vigilance` ; pour `copilot.ts`, ceux de l'issue 1.
   - Terminé quand : deux points d'accès servent chacun leurs modèles, chacun avec sa clé ; aucune
     clé ne part vers l'adresse d'un autre.
3. **Les niveaux, le niveau d'une conversation, le résolveur** (« Ce qu'on ajoute », 1 sauf le test
   d'inventaire, 4, 9 et 10).
   - Prérequis : issues 1 et 2 ; questions 1, 2, 3, 5, 8, 9, 11 et 12 ; #428 pour l'arrêt d'un tour
     sur un message en attente (sans #428, seul le choix « Niveau » arrête le tour).
   - Zone sensible : sortie réseau, migrations (niveau, preuve), règles d'approbation (la relecture
     automatique, `server/src/approvals/policy.ts:805-807`, `:923`). Label `zone-sensible`.
   - Contenu : la déclaration ; la colonne du niveau ; les planchers ; le choix « Niveau » envoyé au
     serveur à l'instant ; l'arrêt d'un tour, et la ligne du tableau de la spec 14 ; le résolveur
     des tours, des appels annexes et hors conversation ; le test qui le garde, et qui cherche aussi
     les appels directs à l'adresse du modèle (`channels/titler.ts`, `apprentissage/modele.ts`,
     `voice/summary.ts`) et le chemin du tour (`resolveModel(` et la chaîne remise au runtime,
     `copilot.ts`) ; la ligne de chaque appel ; la section du guide du RSSI ; l'essai à deux
     faux points d'accès.
   - Bancs : pour `config.ts`, `index.ts` et `copilot.ts`, ceux de l'issue 2 ;
     `mutants-dictee-navigateur`, `mutants-retrait-intelligence` (`sovereign-defaults.ts`) ;
     `mutants-invitation`, `mutants-lasuite`, `mutants-lecture-web`, `mutants-vigilance`
     (`approvals/policy.ts`) ; `mutants-apprentissage` (`apprentissage/cablage.ts`,
     `apprentissage/modele.ts`) ;
     `mutants-chaine`, `mutants-jetons` (`admin/gate.ts`) ; `mutants-jetons`
     (`agents/turn-admission.ts`) ; `mutants-file-d-attente` (`channels/file-d-attente-serveur.ts`,
     `composer/composer.tsx`) ; `mutants-consultation`, `mutants-file-d-attente`,
     `mutants-hors-ligne` (`conversation-view.tsx`, `channel-chat.tsx`) ; `mutants-elision`. Aucun
     banc ne vise `routing/model.ts`, `channels/summary.ts`, `channels/titler.ts`,
     `voice/summary.ts`, `audit-ask.ts` ni les cinq fichiers de traduction.
4. **Les applications et les pièces jointes** (« Ce qu'on ajoute », 5 et 6).
   - Prérequis : issue 3 ; questions 4 et 10.
   - Zone sensible : règles d'approbation (la carte), migrations (niveau d'une application, d'une
     collection, d'une pièce). Label `zone-sensible`.
   - Bancs : `mutants-consultation`, `mutants-grist`, `mutants-invitation`, `mutants-lasuite`,
     `mutants-memoire-service`, `mutants-vigilance` (`plugin-store/calls.ts`) ;
     `mutants-consultation` (`plugin-store/call-policy.ts`) ; ceux de `approvals/policy.ts`
     (issue 3) ; `mutants-lecture-web` (`approvals/outside-content.ts`) ; `mutants-lasuite`
     (`components/approvals/inline-approval.tsx`, la carte) ; si un genre de carte s'ajoute,
     `mutants-lasuite` et `mutants-vigilance` (`approvals/types.ts`), `mutants-chaine`,
     `mutants-lecture-web` et `mutants-vigilance` (`approvals/service.ts`) ;
     `mutants-compte-oauth` (`manage/plugin-page.tsx`), avec `mutants-grist` et `mutants-lasuite`
     (`plugin-store/servers.ts`, `plugin-store/model.ts`) et `mutants-invitation`
     (`plugin-store/model.ts`) ; `mutants-identite`, `mutants-lecture-bureautique`
     (`channels/attachments.ts`) ; pour `save_file_to_computer`, `mutants-compte-oauth` et
     `mutants-lecture-texte` (`google-drive-rest.ts`), `mutants-lecture-texte` (`lasuite-drive.ts`),
     `mutants-invitation`, `mutants-lecture-bureautique`, `mutants-lecture-pdf` et
     `mutants-lecture-texte` (`microsoft-graph.ts`) ; `mutants-elision`. Aucun banc ne vise
     `channels/pdf-attachments.ts`.
5. **Les tâches programmées, les objectifs et leurs listes** (« Ce qu'on ajoute », 7).
   - Prérequis : issue 3.
   - Zone sensible : migrations (le niveau d'une tâche et d'un objectif). Label `zone-sensible`.
   - Bancs : `mutants-jetons` (`routines/runner.ts`) ; `mutants-elision`. Aucun banc ne vise
     `routines/store.ts`, `plugins/builtin-routines.ts`, `responsibilities/chat-tools.ts`,
     `trigger-tools.ts`, `tools.ts`, `triggers.ts`, ni les fichiers des points de suivi
     (`proactive/engine.ts`, `window.ts`, `ping.ts`) : l'issue le dit, ou en ajoute un pour le
     filtre des listes.
6. **L'inventaire des sorties, et les outils intégrés fermés** (« Ce qu'on ajoute », 1, le test
   d'inventaire, et 8 pour la recherche web, l'ordinateur, l'interface générative, les
   consultations, les relais, le résumé d'un sujet et la mémoire).
   - Prérequis : issues 3 et 4 (le niveau d'une application, que lisent la mémoire et ses
     sources) ; questions 7, 14 et 15.
   - Zone sensible : sortie réseau (l'ordinateur, la recherche web, l'interface générative). Label
     `zone-sensible`.
   - Bancs : `mutants-compte-oauth`, `mutants-grist`, `mutants-invitation`, `mutants-lasuite`,
     `mutants-searxng` (`plugins/catalogue.ts`) ; `mutants-lasuite` (`plugins/transport.ts`) ;
     `mutants-searxng` (`plugins/searxng.ts`) ; `mutants-consultation`, `mutants-jetons`,
     `mutants-lecture-web` (`agents/subagent.ts`) ; `mutants-chaine` (`agents/handoff.ts`) ;
     `mutants-consultation`, `mutants-jetons` (`agents/handoff-delivery.ts`) ; `mutants-plancher`,
     `mutants-vigilance` (`computer/gateway.ts`) ; `mutants-apprentissage`, `mutants-chaine`,
     `mutants-chef-equipe`, `mutants-compte-oauth`, `mutants-dictee-navigateur`,
     `mutants-retrait-intelligence`, `mutants-searxng` (`app.ts`) ; ceux de `copilot.ts` (issue 1) ;
     `mutants-elision` ; pour le filtre des faits par niveau, `mutants-memoire-service`
     (`memory/store.ts`). Aucun banc ne vise `memory/tools.ts`, `memory/runtime.ts` ni
     `memory/ingestion.ts`.
7. **Les services annexes, la voix, les agents hors du serveur et les messageries** (« Ce qu'on
   ajoute », 8 pour le reste).
   - Prérequis : issue 3 ; question 13.
   - Zone sensible : sortie réseau. Label `zone-sensible`.
   - Bancs : `mutants-menage-v1` (`agents/external-endpoint.ts`) ; ceux de `copilot.ts` et
     `config.ts` (issue 2) ; `mutants-dictee-navigateur`, `mutants-retrait-intelligence`
     (`sovereign-defaults.ts`) ; `mutants-lasuite` (`delivery/opentag.ts`) ; `mutants-elision`.
     Aucun banc ne vise `voice/routes.ts`, `voice/provider.ts`, `app/src/lib/voice/session.ts`,
     `dictation/config.ts`, `documents/pdf-ocr.ts`, `provider-oauth.ts` ni `delivery/push.ts`.
8. **La démonstration et le dossier** (« Terminé quand », dernier point).
   - Prérequis : issues 3 à 7 ; #551 pour la colonne de la matrice des flux. Zone sensible : aucune.

**Les issues « plus tard »**, en étape « plus tard » (proposée), chacune avec sa règle, rangées
par la session de pilotage selon l'usage. Chacune change un comportement « fermé » en un autre, dans
la table des sorties, avec ses tests :

- la voix avec un plafond (le tour lancé par `ask_agent` prend le plafond de la voix ; le serveur
  le reconnaît par l'appel qu'il a ouvert) ;
- la dictée, l'OCR, la recherche web, l'interface générative, chacune avec un plafond ;
- l'ordinateur au-dessus du premier niveau : un poste par niveau choisi à chaque appel, et un réseau
  sans sortie par niveau (`supervisor/`, zone sensible) ;
- les consultations et les sous-agents (plafond le plus bas des deux, montée au retour) ;
- les relais (la conversation qui reçoit monte) ;
- le résumé porté d'un sujet qui porte son niveau ;
- la mémoire à niveaux (un niveau par fait écrit au-dessus du premier niveau, un filtre), et
  `save_observed_memory` qui nomme l'outil lu dans ce tour, comme `form_memory`, pour qu'un
  classement atteigne aussi les faits formés en conversation ;
- monter, au classement d'une application vers le haut, les conversations qui l'ont appelée ;
- les déclencheurs avec un niveau posé à la création ;
- les harnais et les agents externes avec un plafond, le relais OAuth des modèles compris ;
- les courtiers et les messageries avec un plafond ;
- un niveau par outil plutôt que par application, comme la spec 17 range déjà le service d'une
  source outil par outil (`server/src/plugins/plugin-store/source-scopes.ts:28-33`) : une
  application se classerait à son niveau de lecture sans ouvrir ses envois à ce niveau ;
- un détecteur local qui propose de monter le niveau.

Le masquage des noms est porté par #590, hors de ce découpage (question 6).
