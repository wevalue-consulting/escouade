<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 24 · Un niveau de sensibilité qui choisit le modèle

Statut : proposée, **à confirmer par Félix**. Écrite le 8 décembre 2026
([#763](https://github.com/wevalue-consulting/escouade/issues/763)). Proposée par Yacine,
mainteneur, le 8 décembre 2026, à confirmer par Félix, parmi les fonctions qui feraient d'Escouade
le meilleur outil souverain de sa catégorie. Le palier, l'étape et le lot ci-dessous sont des
propositions, comme toute la spec. Les faits sur le code sont relevés sur `main` au commit `e82c4e0`,
et les numéros de ligne renvoient à ce commit. Relue le même jour par un agent qui ne l'avait pas
écrite (« à corriger », sur la PR 767), puis corrigée.

Palier : D, le premier client, l'administration, l'homologation (proposé) ; B si le premier client
traite des données sensibles dans ses cas d'usage. Étape : pilote administration (proposée).
Lot : homologation (proposé).

Mots de cette spec :

- **Niveau** (de sensibilité) : une étiquette ordonnée que l'exploitant déclare, par exemple
  « Public », « Interne », « Réservé ». Le premier est le plus bas. Une instance sans niveaux
  déclarés en a un seul, implicite, et garde le comportement d'aujourd'hui. Les exemples évitent
  « Sensible », qui a déjà un sens réglementaire (question 5).
- **Point d'accès** (aux modèles) : une adresse de fournisseur de modèles, avec sa clé et les
  modèles qu'elle sert. Aujourd'hui, le serveur en a un seul (« Ce qui existe déjà », 1).
- **Destination** : tout ce qui reçoit, hors de la base du déploiement, du texte, un fichier ou la
  voix d'une conversation : un point d'accès, un harnais du déploiement, la dictée, la
  reconnaissance des PDF scannés (OCR), la voix en direct, la recherche sur le web, une application
  (lecture comprise : ses arguments partent vers elle), l'ordinateur des collègues IA quand il joint
  le réseau, un collègue IA relié à un agent externe, une messagerie qui reçoit du contenu (Tchap,
  Slack, Teams, SMS, notifications mobiles).
- **Plafond** : le niveau le plus haut qu'une destination peut recevoir. Une donnée d'un niveau ne
  part que vers une destination dont le plafond est au moins ce niveau.
- **Plafond d'un tour** : le plafond du point d'accès qui sert le tour. Pour un spécialiste consulté
  ou un sous-agent, le plus bas de son propre plafond et de celui du tour qui le lance (« Ce qu'on
  ajoute », 6).
- **Niveau d'une conversation** : le niveau le plus haut de ce qu'elle contient. Il monte, il ne
  redescend jamais.
- **Plancher** : le niveau auquel une conversation commence au moins, posé sur un collègue IA ou
  sur un service (spec 17).
- **Appels annexes** : les appels au modèle qui ne sont pas le tour d'un collègue IA mais lisent une
  conversation : son titre, le choix du destinataire d'un message (le routeur), la relecture
  automatique d'une action, le choix des outils, l'apprentissage, le résumé d'un appel vocal, le
  résumé porté d'un sujet au suivant (#507).

## Pourquoi

La première question d'un RSSI ou d'un délégué à la protection des données devant un outil d'IA
est : « où part ce texte ? ». Escouade y répond pour l'instance entière. Rien ne sort sans une
variable que l'exploitant a écrite (`server/src/sovereign-defaults.ts:3-14`), et le guide du RSSI
liste chaque flux avec ce qui l'ouvre (`docs/guide/rssi.md:9-63`). Mais une fois le modèle ouvert,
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
chaque destination un plafond, et rien ne part au-dessus du plafond. La spec 17 empêche qu'un service
lise les données d'un autre. Celle-ci dit, à l'intérieur d'un service, quelle donnée peut aller où.

## Objectifs et non-objectifs

Objectifs :

- Un modèle propre à chaque collègue IA, utile même sans niveaux.
- Plusieurs points d'accès aux modèles, chacun avec son plafond.
- Des niveaux que l'exploitant déclare, et un niveau par conversation qui ne redescend pas.
- Chaque tour, chaque appel annexe et chaque appel d'outil vérifiés au serveur contre le niveau,
  avant tout envoi, dans les deux sens : ce que le modèle reçoit, et ce qui part vers une
  destination. Jamais par une consigne au modèle.
- Une règle simple à prouver : **un tour ne voit jamais une donnée au-dessus de son plafond, et
  rien ne part vers une destination au-dessous du niveau de la conversation** sans une carte que la
  personne décide.
- Ce qui passe d'une conversation à une autre (consultation, relais, groupe, mémoire, ordinateur,
  résumé d'un sujet) emporte son niveau.
- Un registre qui prouve, après coup, qu'aucun tour d'un niveau n'est parti vers une destination
  dont le plafond est plus bas.
- Un guide du RSSI qui dit ce que sont les niveaux, et ce qu'ils ne sont pas.

Non-objectifs :

- **Une protection réglementaire.** Les niveaux sont une règle d'acheminement à l'intérieur d'une
  instance. Ils ne sont ni une mention de protection comme la Diffusion Restreinte, ni une
  classification au sens du secret de la défense nationale (Secret, Très Secret, depuis la réforme
  de 2021), ni le classement d'un système d'information sensible au sens de l'instruction
  interministérielle n° 901. Ils ne rendent pas une instance apte à traiter ces informations : cette
  aptitude vient de l'homologation de l'instance et de son hébergement, pas d'un réglage. Une
  instance ne traite que ce que son homologation permet, quel que soit le niveau le plus haut
  déclaré (question 5).
- **La détection automatique de la sensibilité.** Le niveau se déclare ; il ne se devine pas
  (« Autres voies écartées »).
- **Le masquage des noms avant le modèle.** Il est porté par
  [#590](https://github.com/wevalue-consulting/escouade/issues/590), une option que le client active
  (question 6).
- **Ce que la personne recopie elle-même ailleurs**, par le presse-papiers ou par courriel, comme
  dans la spec 17.
- **Les systèmes du client** : son collecteur de journaux (l'export du registre vers un SIEM), ses
  sauvegardes. Ils sont dans le périmètre de son homologation, pas d'une destination d'Escouade.
- **Le coût d'un second modèle.** Héberger un modèle demande des machines ; la spec ne l'impose pas.
  Une instance sans niveaux ne change pas.

## Ce qui existe déjà

### 1. Le modèle d'un tour aujourd'hui

- **Un seul bloc `model` par paquet**, avec un fournisseur (`openai` ou `anthropic`), une clé et un
  modèle par défaut (`server/src/tenant-package.ts:306-310`, `:790-841` ;
  `examples/service-public/model.yaml:4-8`, `albert-large` par défaut). `BOT_MODEL` et
  `BOT_PROVIDER` le remplacent (`server/src/copilot.ts:487-517`).
- **Un seul point d'accès par fournisseur.** La clé ne part que vers l'adresse écrite
  (`OPENAI_BASE_URL` ou `ANTHROPIC_BASE_URL`), et aucune adresse n'est devinée
  (`server/src/model-address.ts:6-26`, `:64-69`).
- **La personne choisit un modèle par conversation**, parmi ceux que le catalogue offre : en équipe,
  ceux que `MODEL_ALLOWLIST` ou l'administrateur autorisent
  (`server/src/channels/model-choice.ts:1-19`, `:126-137` ;
  `server/src/admin/model-allowlist-config.ts:12-23` ; `server/src/model-catalogue.ts:1172-1176`).
  Le choix est gardé par le serveur, par personne et par conversation
  (`server/src/db/schema/core.ts:529-539`), et relu à chaque tour (`server/src/copilot.ts:2959-2994`).
  Le sélecteur est dans le composeur (`app/src/components/channels/composer/model-picker.tsx`).
- **Pas de modèle par collègue IA dans le serveur.** Le profil d'un collègue IA n'a pas de colonne
  de modèle (`server/src/db/schema/coworker.ts:30-80`), et une fiche du paquet non plus : le paquet
  n'a que son bloc `model`.
- **Des collègues IA qui appellent le modèle hors du serveur.** Trois cas font tourner un collègue IA
  sur un autre modèle que celui du paquet, sans passer par le serveur pour l'appel :
  - un collègue IA relié à un agent externe, ce que seul un administrateur fait
    (`docs/guide/administrateurs.md:1423-1428`) ;
  - `agent-bot`, servi par le déploiement, qui a son propre modèle, à `OPENAI_BASE_URL`
    (`AGENT_BOT_MODEL`, `docker-compose.yml:551-554`) ;
  - le harnais que le déploiement installe, qui garde son propre modèle quand le choix de la personne
    ne vient pas d'une liste (`server/src/copilot.ts:1652-1670`).
- **Ce qui est noté.** Chaque tour inscrit le modèle qui l'a servi dans `model_usage`
  (`server/src/db/schema/admin.ts:140-170`) et dans une ligne de journal `run-model`
  (`server/src/copilot.ts:3001-3020`). Ni le point d'accès ni une sensibilité n'y figurent : il n'y en
  a qu'un.

### 2. Les appels annexes, sur le même modèle

| Appel | Ce qu'il envoie | Repli d'aujourd'hui quand l'appel échoue | Source |
|---|---|---|---|
| Routeur | le message sans destinataire | le collègue IA par défaut | `server/src/routing/model.ts:7-14`, `:282-299` (`ROUTER_MODEL`, même adresse) |
| Relecture automatique | l'action à relire | demander à la personne | `server/src/routing/model.ts:12-14` ; `server/src/approvals/policy.ts:805-807`, `:923` |
| Choix des outils | la demande | offrir tout ce qui convient | `server/src/routing/model.ts:12-14` |
| Titre | le début de l'échange | la conversation garde le nom de ses collègues IA | `server/src/channels/summary.ts:1-2` ; `rssi.md:32` |
| Apprentissage | les conversations privées terminées, quand la personne l'active | rien n'est proposé | `rssi.md:33` ; `server/src/apprentissage/cablage.ts:69` |
| Résumé d'un appel vocal | la transcription de l'appel | la transcription reste, sans résumé | `server/src/voice/summary.ts:24-35` ; `server/src/voice/session-routes.ts:113-130` ; `rssi.md:30` |
| Résumé d'un sujet (#507, spec 15) | un extrait du sujet qui se clôt | le sujet suivant commence sans résumé, et le dit | spec 15, « Ce qu'on ajoute » (« Qui l'écrit », « Quand ») |

Tous vont au point d'accès des conversations, avec sa clé (`rssi.md:30`). Chacun a déjà un repli :
un appel annexe qu'un niveau interdit peut retomber sur le même, sans rien de nouveau pour la
personne.

### 3. Les autres destinations

| Destination | Ce qui l'ouvre aujourd'hui | Source |
|---|---|---|
| Dictée par le serveur | `TRANSCRIPTION_*`, une adresse | `server/src/dictation/config.ts:11-38` ; `rssi.md:34` |
| Dictée du navigateur | `OPENBOT_BROWSER_DICTATION`, fermée par défaut, reconnaissance sur l'appareil | `server/src/sovereign-defaults.ts:33-36` ; `rssi.md:36` |
| OCR des PDF scannés | `OCR_*`, fermé sans elles ; le PDF part entier | `server/src/documents/ocr-config.ts:50-56` ; `rssi.md:35` |
| Voix en direct | `VOICE_*`, fermée par défaut | `server/src/voice/config.ts:18-22` ; `rssi.md:38` |
| Recherche web | `SEARXNG_URL` ; Parallel, Exa, Firecrawl par `OPENBOT_WEB_RESEARCH_VENDORS` | `rssi.md:27`, `:29` |
| Collections Albert | ajoutées par un administrateur ; la question part à `OPENAI_BASE_URL`, avec la clé des modèles | `rssi.md:31` |
| Applications | ajoutées par un administrateur, puis le compte de chaque personne ou une clé de l'instance | `rssi.md:45-52` |
| Ordinateur des collègues IA | politique réseau par groupe de l'annuaire du propriétaire, vide par défaut | `server/src/computer/policy-network.ts:7-19`, `:45-57` ; `rssi.md:62` |
| Collègue IA relié à un agent externe | un administrateur, à la création | `rssi.md:60` ; `server/src/agents/runtime-agents.ts:49` |
| Notifications mobiles (Expo) | `OPENBOT_EXPO_PUSH`, fermées par défaut ; le titre et le début du message partent | `rssi.md:54` |
| Slack, Teams (OpenTag), SMS (Twilio) | `OPENTAG_*`, `TWILIO_*`, fermés par défaut ; non retenus (spec 09) | `rssi.md:58` |
| Courriel d'avis (spec 21, PR 731) | texte fixe, sans contenu de la conversation | spec 21, « Risques et mesures » |
| Salon Tchap (spec 21, PR 731) | le salon **est** la conversation : ce que la personne y écrit va au sujet, la réponse revient dans le salon ; les cartes y arrivent avec leurs champs | spec 21, « Ce qu'on ajoute », 7 et 8 |

La plupart des destinations s'ouvrent pour toute l'instance. L'ordinateur suit le groupe de son
propriétaire, et une application suit les droits, le compte de la personne et, sur une instance à
services, le service (spec 17). Aucune ne dépend du niveau de ce que contient la conversation. Deux
règles dépendent déjà de la conversation, mais de ce qu'elle a lu, pas de sa sensibilité : la carte
du contenu extérieur, qui juge toute adresse d'après ce que la conversation a lu
(`server/src/approvals/outside-content.ts:985-999`), et le web fermé à un spécialiste consulté,
parce qu'une requête écrite après un contenu tiers partirait vers les moteurs
(`server/src/agents/consultation.ts:25-29`).

### 4. Ce qui ressemble déjà à un niveau

- **La marque du contenu extérieur.** Le serveur sait si un modèle a sous les yeux un contenu tiers
  (`hasReadOutsideContent`, `server/src/approvals/outside-content.ts:267-285`). La règle est jugée à
  chaque appel, avant toute autorisation (`:985-999`). Un sous-agent en hérite par une phrase écrite
  par le serveur (`OUTSIDE_CONTENT_INHERITED`, `:88-89` ; `server/src/agents/subagent.ts:345-353`).
  C'est le modèle d'un niveau qui monte et se transmet. La marque se déduit des messages, à chaque
  appel ; un niveau, lui, devra être gardé (« Ce qu'on ajoute », 3).
- **Le service d'une source** (spec 17). Une source à clé de l'instance porte un service ou
  « commune » (`server/src/plugins/plugin-store/source-scopes.ts:16-45`). La porte de chaque appel
  refuse avant tout envoi, et inscrit `mcp.call_rejected` avec le motif `other_service`
  (`server/src/plugins/plugin-store/calls.ts:113-130`, `:342-357`). Sur une instance à services, une
  source sans service est refusée (spec 17, « Ce qu'on ajoute », 3, « Sans service, fermé »). C'est
  la forme d'un niveau posé sur une application, et d'un refus à la porte.
- **Les services d'un fait retenu.** Un fait observé par un collègue IA garde les services du tour
  où il s'est formé (`server/drizzle/0103_services_du_tour.sql`), et n'est rendu qu'à un tour de ces
  services (`server/src/memory/store.ts:116-125`). La mémoire d'un niveau suivra la même forme.
- **La politique réseau par groupe.** Le groupe de l'annuaire du propriétaire choisit la politique
  de son ordinateur, sauf si celle de l'organisation est verrouillée
  (`server/src/computer/policy-network.ts:7-11`). C'est un réglage par population, pas par donnée.

### 5. Ce qui passe déjà d'une conversation à une autre

- **La consultation et le sous-agent.** Le tour du collègue IA qui consulte attend la réponse du
  spécialiste, qui revient dans ce tour (`server/src/agents/subagent.ts:345-354`).
- **L'ordinateur.** Chaque personne a un poste, partagé par tous ses collègues IA, et un collègue IA
  « Isolé » a le sien, qui le suit d'une conversation à l'autre
  (`server/src/computer/computer-key.ts:1-22`). Ses fichiers restent d'un tour à l'autre
  (`agent-computer/src/workspace.ts:3-5`).
- **Les sources de mémoire.** Le contenu d'une application connectée est importé en mémoire et donné
  au collègue IA à chaque tour, hors de la porte de chaque appel
  (`server/src/memory/runtime.ts:43-47`). Les sources d'office sont fermées par défaut, mais une
  personne en ajoute une à la main (`server/src/sovereign-defaults.ts:37-40`).
- **Les faits retenus.** Un fait que la personne dicte (`remember_personal_fact`,
  `server/src/memory/tools.ts:150-155`) va à tous ses collègues IA
  (`server/src/memory/store.ts:98-103`), comme un fait écrit à l'écran de la mémoire. Un fait observé
  par un collègue IA reste à lui (même endroit).
- **Le résumé d'un sujet** (#507, spec 15) porte un extrait d'un sujet au suivant.

### 6. Ce qui est relevé ailleurs

- **#590** porte le masquage des noms des personnes avant le modèle, une option que le client
  active. #577 (le projet de délibération) le renvoie à cette issue à part. Rien de tel n'existe
  dans `server/src`.
- **#551** prévoit la matrice des flux du dossier de sécurité type : elle dira quels flux existent.
  Cette spec dit quelle donnée a le droit d'y passer ; la matrice gagnera une colonne « plafond ».

## Ce qu'on ajoute

### 1. Un modèle par collègue IA (issue 1)

- Le propriétaire d'un collègue IA, ou un administrateur, lui choisit un modèle parmi ceux que le
  catalogue offre. Une fiche du paquet peut en nommer un (clé `model`, proposée).
- Le modèle d'un tour se résout ainsi, au serveur : le choix de la personne pour cette conversation ;
  sinon le modèle du collègue IA ; sinon le modèle par défaut de l'instance. Avec des niveaux, chaque
  étape n'est retenue que si le modèle est permis au niveau de la conversation (point 4).
- Un modèle retiré du catalogue laisse le collègue IA au défaut, comme un choix de conversation
  retiré aujourd'hui (`server/src/channels/model-choice.ts:14-18`).
- Le registre écrit le changement (`bot.model_changed`, nom proposé).
- Un collègue IA servi par un harnais du déploiement ou relié à un agent externe garde le modèle de
  son harnais ou de son agent : le serveur ne le choisit pas. Avec des niveaux, il est traité comme
  une destination, avec son plafond (point 7).

### 2. Plusieurs points d'accès, chacun avec son plafond (issue 2)

- L'exploitant nomme des points d'accès supplémentaires, chacun avec son adresse, sa clé et ses
  modèles, à côté de celui d'aujourd'hui. Les noms des variables sont à fixer par l'issue (par
  exemple `OPENBOT_MODELES=interne`, puis `OPENBOT_MODELES_INTERNE_BASE_URL` et
  `OPENBOT_MODELES_INTERNE_API_KEY`). La règle de `model-address.ts` vaut pour chacun : une clé sans
  adresse refuse le démarrage.
- Le catalogue réunit les modèles de tous les points d'accès. Un modèle se désigne par son point
  d'accès et son nom, pour que deux points d'accès qui servent le même nom ne se confondent pas.
- Chaque point d'accès a un plafond, que l'exploitant écrit. Sans niveaux déclarés, les plafonds ne
  servent à rien et ne se lisent pas.
- `model_usage` et la ligne `run-model` notent le point d'accès de chaque tour.

### 3. Les niveaux et le niveau d'une conversation (issue 3)

- **La déclaration.** L'exploitant déclare de deux à quatre niveaux, dans l'ordre (proposé :
  `OPENBOT_NIVEAUX=Public,Interne,Réservé`). Un seul niveau, ou aucun, revient au comportement
  d'aujourd'hui. Le démarrage est refusé si un nom revient deux fois, ou est une mention réglementée
  (question 5).
- **Les plafonds.** L'exploitant écrit le plafond de chaque destination qu'il ouvre par une variable :
  chaque point d'accès, chaque harnais du déploiement, la dictée, l'OCR, la voix, la recherche web,
  les agents externes, l'ordinateur des collègues IA, Tchap, les notifications mobiles, Slack, Teams
  et les SMS. Une destination ouverte sans plafond écrit a le plafond le plus bas : fermée au-dessus,
  comme le reste du fork. L'administrateur pose, à l'écran, le niveau de chaque application
  (point 5).
- **Une échelle, pas des listes.** Une destination permise à un niveau l'est à tous les niveaux
  plus bas. Avec des plafonds, c'est vrai par construction ; avec une liste de destinations par
  niveau, une erreur d'écriture ouvrirait au niveau haut ce que le niveau bas ferme.
- **Le niveau est gardé par la conversation**, au serveur, par une colonne de la conversation
  (nom proposé : `channels.niveau`), partagé par tous les membres d'un groupe. Il commence au
  plancher : le plus haut de celui du collègue IA et de ceux des services de la personne
  (question 3). Il monte :
  - quand la personne le choisit, dans le composeur, avant d'envoyer son message ou sa pièce
    jointe ;
  - quand un collègue IA lit une application d'un niveau plus haut (point 5) ;
  - quand un contenu arrive d'une conversation d'un niveau plus haut (point 6).
- **Il ne redescend jamais.** Ni la personne ni l'administrateur ne le baissent (question 9).
  « Retirer » le résumé porté d'un sujet (spec 15) ne le baisse pas non plus : le collègue IA l'a déjà
  lu. Pour repartir plus bas, la personne ouvre un nouveau sujet sans reprendre le précédent.
- **Une pièce jointe n'a pas de niveau à elle** en v1. Elle prend celui de la conversation, que la
  personne monte avant l'envoi si la pièce l'exige. Le serveur lit le niveau du message avant de
  traiter ses pièces : un PDF scanné ne part à l'OCR que si son plafond couvre ce niveau.

### 4. Le modèle de chaque tour et de chaque appel annexe (issue 3)

- **Un seul résolveur**, au serveur, répond à une question : quel modèle, sur quel point d'accès,
  pour ce tour ou cet appel, à ce niveau. Le tour d'un collègue IA et chaque appel annexe passent par
  lui.
- **Pour un tour** : la résolution du point 1, en ne retenant que des modèles dont le point d'accès
  couvre le niveau ; puis le modèle par défaut que l'exploitant donne à ce niveau, s'il en donne un.
  Sinon, le tour est refusé avant tout envoi, avec un message de refus (point 8). Un collègue IA
  servi par un harnais ou un agent externe n'a pas de modèle à résoudre : son tour est refusé si le
  plafond de son harnais ou de son agent est sous le niveau (point 7).
- **Pour un appel annexe** : le modèle de l'appel, s'il est permis ; sinon, l'appel n'est pas fait et
  son repli d'aujourd'hui s'applique (« Ce qui existe déjà », 2) : le titre n'est pas écrit et la
  conversation garde le nom de ses collègues IA ; le routeur laisse le message au collègue IA par
  défaut, ou, dans un groupe, à ceux qu'on nomme (spec 23, si elle est retenue) ; la relecture
  automatique demande à la personne ; le choix des outils offre ce qui convient ; le résumé d'un
  appel vocal n'est pas écrit et la transcription reste ; le sujet suivant commence sans résumé et
  le dit. L'apprentissage ne lit que les conversations du premier niveau (question 8).
- **Dans un tour, le modèle ne change pas.** Le niveau, lui, peut monter pendant le tour, mais
  jamais au-dessus du plafond du tour : la porte de chaque appel refuse la lecture qui le ferait
  (point 5), et une consultation ne rend rien au-dessus (point 6). Un tour ne voit donc jamais une
  donnée au-dessus de son plafond.
- **Une garde contre l'oubli.** Un test échoue si un module du serveur appelle un modèle sans passer
  par le résolveur. Le jour où un nouvel appel annexe arrive, il échoue tant qu'on ne l'a pas fait
  passer par la règle. Les harnais et les agents externes appellent leur modèle hors du serveur :
  le test ne les voit pas, et c'est leur plafond qui les tient (point 7).

### 5. Les applications et la mémoire (issue 4)

- **Le niveau d'une application.** L'administrateur pose, à l'écran des applications, le niveau de
  chacune, comme le service de la spec 17. Il vaut dans les deux sens : ce qu'on y lit est de ce
  niveau, et c'est son plafond pour ce qu'on lui envoie. Une application qui mêle des niveaux se
  classe à son plus haut.
- **Une application non classée est fermée.** Sur une instance à niveaux, une application sans
  niveau posé est refusée à la porte de chaque appel, en lecture comme en écriture, tant que
  l'administrateur ne l'a pas classée, comme « Sans service, fermé » de la spec 17. L'écran la
  signale (question 11).
- **Ce que le modèle reçoit.** La porte de chaque appel refuse, avant tout envoi, la lecture d'une
  application dont le niveau dépasse le plafond du tour. Elle inscrit `mcp.call_rejected`, avec un
  motif propre (`level`, nom proposé). Une lecture permise monte la conversation au niveau de
  l'application, si elle était plus bas.
- **Ce qui part vers l'application.** Tout appel envoie des arguments : une requête de recherche, un
  nom, un numéro de dossier, le corps d'un document. Un appel, **lecture comprise**, vers une
  application d'un niveau plus bas que la conversation passe donc par une carte fermée
  (« Autoriser une fois », « Refuser ») qui nomme les deux niveaux, comme celle du contenu extérieur
  (`server/src/approvals/outside-content.ts:67-71`). Aucune règle ni relecture automatique ne la
  contourne. L'exploitant peut en faire un refus (question 4).
- **Les collections Albert** portent un niveau, comme leur service (spec 17, point 3). La question et
  les documents partent au point d'accès qui les sert : le niveau d'une collection ne dépasse jamais
  le plafond de ce point d'accès, et l'écran le refuse.
- **La mémoire.** Chaque fait porte un niveau (colonne proposée, comme `turn_services`) :
  - un fait observé par un collègue IA, celui de la conversation où il s'est formé ;
  - un fait que la personne dicte (`remember_personal_fact`), celui de la conversation où elle le
    dicte ;
  - un fait écrit à l'écran de la mémoire, celui que la personne choisit, le premier par défaut
    (question 14) ;
  - un fait importé par une source de mémoire, celui de son application ; une application non
    classée n'importe rien.

  Un fait n'est donné, au début d'un tour comme par un rappel, qu'à une conversation de son niveau
  ou plus haut. Un rappel ne monte jamais une conversation en silence.

### 6. Ce qui passe d'une conversation à une autre (issues 5 et 6)

- **Consultation et sous-agent.** Le tour du spécialiste commence au niveau de la conversation qui le
  lance, ou à son propre plancher s'il est plus haut. Son plafond est le plus bas de deux : celui de
  son propre point d'accès, et celui du tour qui le lance, puisque sa réponse revient dans ce tour.
  - Si son niveau de départ dépasse ce plafond, la consultation est refusée avec une phrase fixe, que
    le collègue IA qui consulte lit.
  - Ses lectures sont jugées contre ce plafond, à la porte de chaque appel.
  - Au retour, la conversation qui consulte monte au niveau que la consultation a atteint. Ce niveau
    ne dépasse jamais le plafond du tour qui consulte : la règle du point 4 tient.
  - Un spécialiste dont le plancher dépasse le niveau de la conversation qui consulte la fait donc
    monter, si le tour qui consulte le permet (question 12).
- **Relais.** La conversation qui reçoit le relais monte au niveau de celle qui l'envoie. Si aucun
  modèle du collègue IA qui le reçoit n'est permis à ce niveau, le relais est refusé, et le collègue
  IA qui l'envoie le lit.
- **Groupe.** Le niveau du groupe vaut pour chaque collègue IA du groupe. Un collègue IA dont aucun
  modèle n'est permis à ce niveau ne répond pas, et la conversation le dit.
- **Résumé d'un sujet (#507).** L'appel qui l'écrit passe par le résolveur, au niveau du sujet qui se
  clôt. Le résumé porte ce niveau : le sujet suivant commence au niveau du résumé qu'il reçoit
  (question 7). « Retirer » ne le baisse pas.
- **L'ordinateur (issue 6).** Un poste garde des fichiers d'une conversation à l'autre. Sur une
  instance à niveaux, chaque poste est propre à un niveau : celui d'une personne, et celui d'un
  collègue IA « Isolé », se dédoublent par niveau. Un tour reçoit le poste du niveau de sa
  conversation. Un fichier écrit dans une conversation « Réservé » ne se relit donc pas depuis une
  conversation « Interne » (question 13).
- **Tâches programmées, points de suivi, travaux en tâche de fond.** Le niveau est celui de la
  conversation où le tour répond, avec le plancher du collègue IA.

### 7. Les autres destinations (issue 7)

Dans une conversation d'un niveau au-dessus du plafond de la destination :

- **la dictée par le serveur** et **la voix en direct** sont refusées, et le composeur ne les offre
  pas. La dictée du navigateur, quand elle est ouverte, l'est aussi : elle reconnaît sur l'appareil,
  mais c'est le navigateur qui le promet (`server/src/sovereign-defaults.ts:33-36`) ;
- **l'OCR** ne reçoit pas le PDF, qui est refusé comme aujourd'hui sans OCR ;
- **la recherche web** est refusée par la porte de chaque appel, comme pour un spécialiste consulté ;
- **l'ordinateur des collègues IA** refuse les outils qui joignent le réseau. Ceux qui ne le
  joignent pas restent permis, sauf décision contraire de l'issue ;
- **un collègue IA relié à un agent externe** ne reçoit pas le tour. Son plafond est celui que
  l'exploitant permet aux agents externes, au plus (question 10) ;
- **un collègue IA servi par un harnais du déploiement** (`agent-bot`, le harnais installé) ne reçoit
  pas le tour. Son plafond est celui que l'exploitant écrit pour ce harnais, au plus celui du point
  d'accès qu'il appelle (question 15) ;
- **le salon Tchap** (spec 21) ne reçoit que le texte fixe du courriel d'avis et le lien vers
  Escouade : ni la réponse, ni les champs d'une carte. Un message que la personne y écrit arrive
  quand même à la conversation, dont la réponse ne repart pas vers Tchap ;
- **les notifications mobiles** ne portent ni le titre ni le début du message, seulement un texte
  fixe ;
- **Slack, Teams et les SMS**, fermés par défaut et non retenus (spec 09), sont refusés.

### 8. Ce que voit la personne (issues 3 à 7)

Les mots suivent le skill `openbot-copy` et le glossaire. Chaque phrase est fixe, avec un code du
catalogue `shared/person-messages.ts` ; les noms des niveaux sont ceux que l'exploitant a déclarés.
Propositions :

- dans l'en-tête de la conversation, son niveau, dès qu'il y en a plus d'un ;
- dans le composeur, un choix « Niveau » qui ne propose que de monter ;
- dans la conversation, une ligne écrite par le serveur quand le niveau monte : « Cette conversation
  passe au niveau « Réservé » : <cause>. Elle n'en redescendra pas. » La cause : « vous l'avez
  choisi », « <Application> est classée à ce niveau », « <Collègue IA> travaille à ce niveau » ;
- un tour refusé : « <Collègue IA> ne peut pas répondre au niveau « Réservé » : aucun de ses modèles
  n'y est permis. Rien n'a été envoyé. Prévenez votre administrateur. » ;
- une lecture refusée : « <Collègue IA> n'a pas lu <Application> : elle est classée « Réservé »,
  au-dessus de ce que son modèle peut recevoir. Rien n'a été lu. » ;
- la carte d'un appel vers plus bas : « Cette conversation est au niveau « Réservé ». <Application>
  est classée « Interne » : ce que <Collègue IA> lui envoie quittera ce niveau. » ;
- une application non classée : « <Application> n'est pas encore classée par votre administrateur :
  elle ne peut pas servir sur cette instance. » ;
- la dictée refusée : « La dictée n'est pas permise au niveau « Réservé ». Écrivez votre
  message. »

Le modèle lit des textes à part, écrits pour lui, en anglais comme le reste de ses consignes.

### 9. Le registre et la preuve (issues 3 à 7)

- Chaque montée de niveau : `conversation.level_raised` (nom proposé), avec la cause, l'ancien et le
  nouveau niveau.
- Chaque refus et chaque carte : la ligne de son chemin (`mcp.call_rejected` avec le motif `level`,
  un tour refusé, une dictée refusée, la décision de la carte), sans le texte de la conversation.
- `model_usage` porte, pour chaque tour, le point d'accès et le niveau de la conversation. Un RSSI
  vérifie en une requête qu'aucun tour d'un niveau n'a été servi par un point d'accès de plafond plus
  bas.
- Le guide du RSSI gagne une section « Les niveaux de sensibilité » : ce qu'ils sont, ce qu'ils ne
  sont pas (non-objectifs), comment les déclarer, et comment vérifier. Son tableau des flux donne le
  plafond de chaque destination. Les guides de l'administrateur et des agents suivent.

## Autres voies écartées

- **Deviner la sensibilité par un modèle.** Pour savoir si un texte peut aller au modèle mutualisé,
  il faudrait l'envoyer à un modèle. Un détecteur local (numéros d'identification, coordonnées
  bancaires) pourra proposer de monter le niveau, plus tard ; il ne décidera jamais seul, car il
  manque tout ce qui n'a pas de forme reconnaissable.
- **Un niveau par message.** Le modèle relit toute la conversation à chaque tour : un message
  réservé au milieu d'une conversation banale part avec elle. Le niveau ne protège que s'il vaut
  pour la conversation.
- **Laisser redescendre.** Le contenu reste dans l'historique que le modèle relit, dans la mémoire,
  sur le poste et dans le résumé du sujet. Baisser le niveau rouvrirait les destinations à ce
  contenu.
- **Une instance par niveau.** Possible dès aujourd'hui, et seule voie pour des informations qui
  demandent une homologation à part. Écartée comme réponse ordinaire : deux exploitations, deux jeux
  de collègues IA, et l'agent qui change d'outil selon la note qu'il écrit.
- **Des listes de destinations par niveau.** Voir « Une échelle, pas des listes » (point 3).
- **Ne juger qu'un sens à la porte.** Juger seulement ce que le modèle reçoit laisserait partir le
  texte de la conversation dans les arguments d'une lecture vers une application plus basse.
- **Choisir le modèle par une consigne au collègue IA.** Contraire à la règle du fork : ce qui
  protège est tenu par le serveur.
- **Un niveau stocké sur chaque pièce jointe.** Utile si une pièce passait seule d'une conversation
  à une autre ; aujourd'hui elle reste dans la sienne, dont le niveau la couvre. À reprendre si un
  partage de pièces entre conversations arrive.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Les niveaux pris pour une protection réglementaire. | Le guide du RSSI le dit en tête de section ; le démarrage refuse les mentions réglementées comme noms (question 5) ; les exemples évitent « Sensible » ; l'écran parle de règle d'acheminement. |
| La personne colle un texte réservé dans une conversation au niveau bas. | Les planchers du service et du collègue IA ; le choix « Niveau » visible dans le composeur ; le guide des agents. Plus tard, un détecteur local qui propose de monter. Le risque reste : le niveau se déclare. |
| Une application qui mêle des niveaux, classée au plus haut, bloque des lectures banales. | Séparer les sources, comme pour la spec 17 ; le message de refus dit pourquoi. |
| À l'activation des niveaux, toutes les applications non classées s'arrêtent. | L'écran les liste avant ; le guide de l'administrateur dit de les classer avant d'écrire `OPENBOT_NIVEAUX`. |
| Les cartes d'un appel vers plus bas se multiplient dans une conversation haute. | Classer les applications au bon niveau ; l'exploitant peut choisir le refus, plus simple à vivre qu'une carte répétée. |
| Un nouvel appel au modèle échappe à la règle. | Le résolveur unique, et le test qui échoue sur tout appel du serveur qui ne passe pas par lui (point 4). |
| Un harnais ou un agent externe appelle un modèle que le serveur ne voit pas. | Son plafond, écrit par l'exploitant, au plus celui du point d'accès qu'il appelle ; le guide du RSSI le dit (point 7). |
| Plus de refus, plus de frictions. | Le modèle par collègue IA et son plancher : on donne aux collègues IA qui traitent des données réservées un modèle qui les couvre. Chaque refus dit quoi faire. |
| Un fichier du poste passe d'une conversation haute à une conversation basse. | Un poste par niveau (point 6, question 13). |
| Le contenu sort par l'ordinateur des collègues IA (copie vers un site). | Outils qui joignent le réseau refusés au-dessus du plafond de l'ordinateur (point 7). |
| Un fait réservé ressort dans une conversation banale. | Chaque fait porte un niveau, importés et dictés compris, et n'est pas donné plus bas (point 5). |
| Un point d'accès mal déclaré (plafond trop haut). | Le plafond est écrit par l'exploitant, comme l'adresse elle-même ; le guide du RSSI dit comment le vérifier ; le registre montre ce qui y est parti. |
| Des postes en plus, un par niveau. | Seulement sur une instance à niveaux, et seulement pour les niveaux où la personne travaille ; le superviseur les démarre à la demande comme aujourd'hui. |

## Questions ouvertes

Chaque question porte une proposition, qui se tranche avec elle (règle du README des specs).

1. **Niveaux fixes ou déclarés ?** Proposition : déclarés par l'exploitant, ordonnés, de deux à
   quatre. Chaque administration a ses mots, et une échelle imposée serait fausse pour la moitié
   d'entre elles.
2. **Où l'exploitant les écrit-il ?** Proposition : en variables d'environnement, comme chaque flux
   qui sort (`sovereign-defaults.ts`), dans le dépôt privé de l'instance. Le niveau des applications
   et le plancher des collègues IA et des services se posent à l'écran, par l'administrateur.
3. **Un plancher par service ?** Proposition : oui, posé par l'administrateur avec les services de
   la spec 17. Une personne de deux services prend le plus haut des deux.
4. **Un appel vers une application plus basse, lecture comprise : refus ou carte ?** Proposition :
   une carte fermée par défaut, que l'exploitant peut changer en refus. Écrire une note dans un outil
   de travail, ou y chercher un dossier, est souvent le but ; la personne en décide, et le registre
   le garde.
5. **Refuser les mentions réglementées comme noms de niveau ?** Proposition : oui, au démarrage, sans
   tenir compte de la casse, des accents ni des tirets : « Diffusion Restreinte », « Secret », « Très
   Secret », les anciens timbres d'avant 2021 (« Confidentiel Défense », « Secret Défense », « Très
   Secret Défense »), et les marquages européens et de l'OTAN (« Restreint UE », « EU Restricted »,
   « NATO Restricted »). Le message renvoie au guide du RSSI. « Sensible » reste permis, mais le
   guide dit qu'un niveau de ce nom ne fait pas de l'instance un système d'information sensible au
   sens de l'instruction interministérielle n° 901.
6. **Le masquage des noms : dans cette spec ou à part ?** Proposition : à part, dans #590, qui porte
   déjà la décision d'une option que le client active. Il transforme le texte, demande un détecteur
   local et le rétablissement des noms dans la réponse : un autre mécanisme. Cette spec lui garde sa
   place : plus tard, un plafond pourra exiger le masquage au lieu de refuser.
7. **Le résumé porté au sujet suivant (#507) porte-t-il le niveau ?** Proposition : oui. Le sujet
   suivant commence au niveau du résumé, et « Retirer » ne le baisse pas.
8. **L'apprentissage lit-il les conversations au-dessus du premier niveau ?** Proposition : non. Ce
   qu'il produit, des compétences, se partage à d'autres personnes, à n'importe quel niveau.
9. **Quelqu'un peut-il baisser un niveau ?** Proposition : non, personne, administrateur compris. Un
   nouveau sujet repart du plancher.
10. **Le plafond d'un collègue IA relié à un agent externe.** Proposition : le plus bas par défaut ;
    l'exploitant écrit le plafond maximal des agents externes, et l'administrateur qui en crée un
    choisit le sien en dessous.
11. **Une application non classée.** Proposition : refusée en entier, lecture et écriture, sur une
    instance à niveaux, tant que l'administrateur ne l'a pas classée. Autre voie, écartée : la
    laisser servir dans les conversations du premier niveau ; son contenu, peut-être réservé,
    partirait alors au modèle mutualisé sans que personne l'ait décidé.
12. **Un spécialiste dont le plancher dépasse le niveau de la conversation qui consulte.**
    Proposition : la consultation est permise si ce plancher ne dépasse pas le plafond du tour qui
    consulte, et la conversation qui consulte monte à ce plancher, avec sa ligne ; sinon, elle est
    refusée.
13. **L'ordinateur.** Proposition : un poste par niveau, pour la personne et pour un collègue IA
    « Isolé ». Autres voies, écartées : un poste qui garde le plus haut niveau vu et refuse ses
    outils aux tours plus bas, jusqu'à ce que la personne le réinitialise (on perd ses fichiers ou
    ses outils) ; un poste vidé à chaque changement de niveau (on perd des connexions et du travail).
14. **Le niveau d'un fait écrit à l'écran de la mémoire.** Proposition : la personne le choisit ; le
    premier niveau par défaut. C'est sa propre phrase, et un fait plus haut ne servirait que dans les
    conversations de ce niveau.
15. **Le plafond d'un harnais du déploiement.** Proposition : celui que l'exploitant écrit pour lui,
    jamais plus haut que le point d'accès qu'il appelle (`agent-bot` appelle `OPENAI_BASE_URL`) ; sans
    plafond écrit, le plus bas.
16. **Palier, étape et lot.** Proposition : D, pilote administration, lot homologation ; B si le
    premier client traite des données sensibles dans ses cas d'usage. À confirmer par Félix.

## Terminé quand

- Sans niveaux déclarés, le comportement est celui d'aujourd'hui : les tests existants passent, et
  un test le dit pour le résolveur.
- Un collègue IA a son modèle, que son tour emploie, et `model_usage` le note avec le point d'accès.
- Un essai d'intégration, avec deux faux points d'accès de plafonds différents, montre qu'une
  conversation « Réservé » n'envoie **aucune** requête au point d'accès de plafond plus bas : ni
  tour, ni titre, ni routeur, ni relecture, ni choix des outils, ni apprentissage, ni résumé d'un
  appel vocal, ni résumé de sujet, ni recherche dans une collection Albert.
- La lecture d'une application de niveau plus haut que le plafond du tour est refusée avant tout
  envoi, avec le message de la spec et `mcp.call_rejected` au motif `level`.
- Un appel, lecture comprise, vers une application plus basse que la conversation passe par la carte
  fermée, et rien ne part avant la décision ; avec le réglage de l'exploitant, il est refusé.
- Une application non classée est refusée sur une instance à niveaux, en lecture comme en écriture,
  et n'importe rien en mémoire.
- Un spécialiste consulté, sur un point d'accès de plafond plus haut, ne lit pas une application
  au-dessus du plafond du tour qui le consulte ; la conversation qui consulte monte au niveau atteint.
- Un test montre que le niveau ne redescend jamais, par aucune route, « Retirer » le résumé compris.
- Consultation, relais, groupe, résumé de sujet et tâches programmées emportent le niveau, chacun
  par un test ; un fait observé, dicté, écrit à l'écran ou importé porte son niveau et n'est pas
  donné plus bas, chacun par un test.
- Un fichier écrit sur le poste depuis une conversation « Réservé » ne se lit pas depuis une
  conversation « Interne » de la même personne.
- Dictée, voix, OCR, recherche web, réseau de l'ordinateur, agent externe, harnais, Tchap,
  notifications mobiles, Slack, Teams et SMS sont refusés ou réduits à leur texte fixe au-dessus de
  leur plafond, chacun par un test.
- Un test échoue si un module du serveur appelle un modèle sans passer par le résolveur.
- Le démarrage refuse une déclaration invalide (nom en double, mention réglementée sous une de ses
  formes, clé sans adresse).
- Le guide du RSSI a sa section « Les niveaux de sensibilité » et le plafond de chaque flux ; les
  guides de l'administrateur et des agents sont à jour.
- Démonstration sur une instance d'essai à deux points d'accès : une conversation « Réservé » ne
  laisse aucune trace dans les journaux du point d'accès mutualisé.

## Découpage en issues

Les issues se créent après la fusion de cette spec. Toutes sont dans le dépôt escouade, en étape
« pilote administration » (proposée). Chacune met à jour sa page du guide dans le même commit
(`CLAUDE.md`). Les bancs cités visent les fichiers que l'issue touchera ; l'issue relit leurs lignes
cherchées et met à jour ceux dont une ligne change.

1. **Un modèle par collègue IA** (« Ce qu'on ajoute », 1).
   - Prérequis : aucun. Utile sans niveaux.
   - Zone sensible : migrations (`server/drizzle/`), pour la colonne du modèle. Label
     `zone-sensible`.
   - Contenu : le choix à l'écran du profil et dans le paquet ; la résolution choix de la personne,
     modèle du collègue IA, défaut ; le registre ; le guide de l'administrateur et celui des agents.
   - Bancs : à relire, `mutants-ecrans-masques` (`model-catalogue.ts`), `mutants-identite`
     (`tenant-package.ts`), `mutants-menage-v1` et `mutants-chef-equipe` (`agents/routes.ts`,
     `profile-store.ts`), `mutants-apprentissage`, `mutants-chaine`, `mutants-consultation` et
     `mutants-retrait-intelligence` (`copilot.ts`).
   - Terminé quand : un collègue IA du paquet et un collègue IA créé à l'écran tournent chacun sur
     leur modèle ; un modèle retiré du catalogue les ramène au défaut ; le choix de la personne
     l'emporte.
2. **Plusieurs points d'accès, chacun avec son plafond** (« Ce qu'on ajoute », 2).
   - Prérequis : issue 1.
   - Zone sensible : sortie réseau (« tout nouvel appel vers l'extérieur », `model-address.ts`).
     Label `zone-sensible`.
   - Contenu : les variables des points d'accès ; le refus au démarrage d'une clé sans adresse ; le
     catalogue qui les réunit ; `model_usage` et `run-model` avec le point d'accès ; le tableau des
     flux du guide du RSSI.
   - Bancs : à relire, `mutants-ecrans-masques`, `mutants-retrait-intelligence` (`config.ts`,
     `index.ts`, `copilot.ts`).
   - Terminé quand : deux points d'accès servent chacun leurs modèles, chacun avec sa clé ; aucune
     clé ne part vers l'adresse d'un autre, test à l'appui.
3. **Les niveaux, le niveau d'une conversation, le résolveur** (« Ce qu'on ajoute », 3, 4, 8 et 9).
   - Prérequis : issues 1 et 2 ; questions 1, 2, 3, 5, 8 et 9.
   - Zone sensible : sortie réseau (les plafonds), migrations (la colonne du niveau), règles
     d'approbation (la relecture automatique et son repli, `server/src/approvals/policy.ts:805-807`,
     `reviewAction` à `:923`). Label `zone-sensible`.
   - Contenu : la déclaration et ses refus au démarrage ; la colonne du niveau ; les planchers ; le
     choix « Niveau » du composeur et l'en-tête ; le résolveur des tours et des sept appels annexes,
     et leurs replis ; le test qui garde le résolveur ; la ligne de montée ;
     `conversation.level_raised` ; `model_usage` avec le niveau ; la section du guide du RSSI ;
     l'essai à deux faux points d'accès, que les issues suivantes complètent.
   - Bancs : à relire, `mutants-apprentissage`, `mutants-consultation`, `mutants-chaine`
     (`admin/gate.ts`) et `mutants-jetons` (`turn-admission.ts`) si le tour est refusé à une porte
     d'admission, `mutants-vigilance` et `mutants-lecture-web` (`approvals/policy.ts`),
     `mutants-file-d-attente` et `mutants-hors-ligne` (`composer.tsx`, `conversation-view.tsx`,
     `channel-chat.tsx`), `mutants-retrait-intelligence` (`copilot.ts`, `index.ts`, `config.ts`).
   - Terminé quand : les critères « sans niveaux », « aucune requête au point d'accès plus bas »,
     « ne redescend jamais », « résolveur » et « démarrage » de la section précédente.
4. **Les applications et la mémoire** (« Ce qu'on ajoute », 5).
   - Prérequis : issue 3 ; questions 4, 11 et 14.
   - Zone sensible : règles d'approbation (`server/src/approvals/`, la carte fermée), migrations
     (le niveau d'une application, d'une collection, d'un fait). Label `zone-sensible`.
   - Contenu : le niveau à l'écran des applications et des collections, et le plafond d'une
     collection ; l'application non classée fermée ; le refus à la porte de chaque appel dans les deux
     sens ; la montée après une lecture ; la carte d'un appel vers plus bas ; le niveau des faits
     observés, dictés, écrits et importés, et leur filtre au début du tour et au rappel.
   - Bancs : à relire, `mutants-grist`, `mutants-invitation`, `mutants-lasuite`,
     `mutants-memoire-service`, `mutants-vigilance`, `mutants-consultation` (`calls.ts`,
     `call-policy.ts`), `mutants-lecture-web` (`approvals/policy.ts`).
   - Terminé quand : les critères « lecture refusée », « appel vers plus bas », « application non
     classée » et « mémoire » ; la carte n'offre que « Autoriser une fois » et « Refuser », et aucune
     règle ne la contourne.
5. **Ce qui passe d'une conversation à une autre** (« Ce qu'on ajoute », 6, sauf l'ordinateur).
   - Prérequis : issues 3 et 4 ; questions 7 et 12 ; #507 pour le résumé du sujet.
   - Zone sensible : migrations si le niveau du résumé ou d'un relais se garde à part en base ;
     `server/src/approvals/` si l'héritage y passe. Label `zone-sensible` dans l'un ou l'autre cas.
   - Contenu : le plafond d'une consultation et d'un sous-agent, la montée au retour, le refus ;
     le relais ; le groupe ; le résumé de sujet ; les tâches programmées et les points de suivi.
   - Bancs : à relire, `mutants-lecture-web` (`subagent.ts`, `group.ts`), `mutants-consultation`,
     `mutants-jetons` (`group.ts`, `handoff-delivery.ts`), `mutants-chaine` (`agents/handoff.ts`).
   - Terminé quand : les critères « spécialiste consulté » et « emportent le niveau ».
6. **Un poste par niveau** (« Ce qu'on ajoute », 6, l'ordinateur).
   - Prérequis : issue 3 ; question 13.
   - Zone sensible : `supervisor/`, si la clé du poste y passe ; label `zone-sensible` alors.
   - Contenu : le niveau dans la clé du poste de la personne et d'un collègue IA « Isolé » ; l'écran
     Ordinateurs qui montre un poste par niveau ; le guide de l'administrateur et celui du RSSI.
   - Bancs : à relire, `mutants-identite` et `mutants-plancher` (`computer/target.ts`).
   - Terminé quand : le critère « fichier écrit sur le poste ».
7. **Les autres destinations** (« Ce qu'on ajoute », 7).
   - Prérequis : issue 3 ; questions 10 et 15 ; la spec 21 pour Tchap, si elle est retenue.
   - Zone sensible : sortie réseau (`server/src/computer/policy-network.ts` si la règle y passe,
     `sovereign-defaults.ts` pour les plafonds par défaut). Label `zone-sensible`.
   - Contenu : dictée, voix, OCR, recherche web, réseau de l'ordinateur, agents externes, harnais,
     Tchap, notifications mobiles, Slack, Teams et SMS ; leur plafond dans le tableau des flux du
     guide du RSSI.
   - Bancs : à relire, `mutants-dictee-navigateur`, `mutants-searxng`, `mutants-plancher`,
     `mutants-adresses-privees` (`policy-network.ts`), `mutants-menage-v1` (`external-endpoint.ts`),
     `mutants-retrait-intelligence` (`sovereign-defaults.ts`, `config.ts`), `mutants-consultation`
     (`shared/consultation.ts`, `call-policy.ts`) si la recherche web est refusée par le même chemin,
     `mutants-lasuite` (`delivery/opentag.ts`) pour Slack et Teams. Aucun banc ne vise l'OCR
     (`server/src/channels/pdf-attachments.ts`, `server/src/documents/pdf-ocr.ts`) : l'issue le dit,
     ou en ajoute un.
   - Terminé quand : le critère des destinations de la section précédente, et le composeur n'offre
     pas ce qui serait refusé.
8. **La démonstration et le dossier** (« Terminé quand », dernier point).
   - Prérequis : issues 3 à 7 ; #551 pour la colonne « plafond » de la matrice des flux.
   - Zone sensible : aucune. Bancs : aucun.
   - Contenu : la démonstration sur une instance d'essai à deux points d'accès, ses étapes écrites
     dans le guide du RSSI ; la colonne « plafond » de la matrice des flux.
   - Terminé quand : la démonstration est faite et écrite, et la matrice a sa colonne.

Le masquage des noms est porté par #590, hors de ce découpage (question 6).
