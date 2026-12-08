<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 24 · Un niveau de sensibilité qui choisit le modèle

Statut : proposée, **à confirmer par Félix**. Écrite le 8 décembre 2026
([#763](https://github.com/wevalue-consulting/escouade/issues/763)). Proposée par Yacine,
mainteneur, le 8 décembre 2026, à confirmer par Félix, parmi les fonctions qui feraient d'Escouade
le meilleur outil souverain de sa catégorie. Le palier, l'étape et le lot ci-dessous sont des
propositions, comme toute la spec. Les faits sur le code sont relevés sur `main` au commit `e82c4e0`,
et les numéros de ligne renvoient à ce commit.

Palier : D, le premier client, l'administration, l'homologation (proposé) ; B si le premier client
traite des données sensibles dans ses cas d'usage. Étape : pilote administration (proposée).
Lot : homologation (proposé).

Mots de cette spec :

- **Niveau** (de sensibilité) : une étiquette ordonnée que l'exploitant déclare, par exemple
  « Public », « Interne », « Sensible ». Le premier est le plus bas. Une instance sans niveaux
  déclarés en a un seul, implicite, et garde le comportement d'aujourd'hui.
- **Point d'accès** (aux modèles) : une adresse de fournisseur de modèles, avec sa clé et les
  modèles qu'elle sert. Aujourd'hui, une instance en a un seul (« Ce qui existe déjà », 1).
- **Destination** : tout ce qui reçoit, hors de la base du déploiement, du texte, un fichier ou la
  voix d'une conversation : un point d'accès, la dictée, la reconnaissance des PDF scannés (OCR),
  la voix en direct, la recherche sur le web, une application, l'ordinateur des collègues IA quand
  il joint le réseau, un collègue IA relié à un agent externe.
- **Plafond** : le niveau le plus haut qu'une destination peut recevoir. Une donnée d'un niveau ne
  part que vers une destination dont le plafond est au moins ce niveau.
- **Niveau d'une conversation** : le niveau le plus haut de ce qu'elle contient. Il monte, il ne
  redescend jamais.
- **Plancher** : le niveau auquel une conversation commence au moins, posé sur un collègue IA ou
  sur un service (spec 17).
- **Appels annexes** : les appels au modèle qui ne sont pas le tour d'un collègue IA mais lisent la
  conversation : son titre, le choix du destinataire d'un message (le routeur), la relecture
  automatique d'une action, le choix des outils, l'apprentissage.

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
sensible au second, sans compter sur chaque agent pour s'en souvenir. Aujourd'hui, Escouade ne le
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
  avant tout envoi. Jamais par une consigne au modèle.
- Ce qui se transmet d'une conversation à une autre (consultation, relais, groupe, mémoire, résumé
  d'un sujet) emporte son niveau.
- Un registre qui prouve, après coup, qu'aucun tour d'un niveau n'est parti vers une destination
  dont le plafond est plus bas.
- Un guide du RSSI qui dit ce que sont les niveaux, et ce qu'ils ne sont pas.

Non-objectifs :

- **Une protection réglementaire.** Les niveaux sont une règle d'acheminement à l'intérieur d'une
  instance. Ils ne sont ni une mention de protection comme la Diffusion Restreinte, ni une
  classification au sens du secret de la défense nationale. Ils ne rendent pas une instance apte à
  traiter ces informations : cette aptitude vient de l'homologation de l'instance et de son
  hébergement, pas d'un réglage. Une instance ne traite que ce que son homologation permet, quel que
  soit le niveau le plus haut déclaré (question 5).
- **La détection automatique de la sensibilité.** Le niveau se déclare ; il ne se devine pas
  (« Autres voies écartées »).
- **Le masquage des noms avant le modèle** ([#577](https://github.com/wevalue-consulting/escouade/issues/577)).
  Il se traite à part (question 6).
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
- **Pas de modèle par collègue IA.** Le profil d'un collègue IA n'a pas de colonne de modèle
  (`server/src/db/schema/coworker.ts:30-80`), et une fiche du paquet non plus : le paquet n'a que son
  bloc `model`. Hors du choix de la personne, conversation par conversation, la seule façon de faire
  tourner un collègue IA sur un autre modèle est de le relier à un agent externe, ce que seul un
  administrateur fait (`docs/guide/administrateurs.md:1423-1428`).
- **Ce qui est noté.** Chaque tour inscrit le modèle qui l'a servi dans `model_usage`
  (`server/src/db/schema/admin.ts:140-170`) et dans une ligne de journal `run-model`
  (`server/src/copilot.ts:3001-3020`). Ni le point d'accès ni une sensibilité n'y figurent : il n'y en
  a qu'un.

### 2. Les appels annexes, sur le même modèle

- Le routeur, la relecture automatique et le choix des outils appellent le modèle des collègues IA,
  avec sa clé (`server/src/routing/model.ts:7-14`). `ROUTER_MODEL` nomme un autre modèle pour le
  routeur, sur la même adresse (`server/src/routing/model.ts:282-299`).
- Le titre d'une conversation est un appel au même modèle, par conversation
  (`docs/guide/rssi.md:32`).
- L'apprentissage, quand une personne l'active, envoie le texte de ses conversations privées
  terminées au modèle configuré (`docs/guide/rssi.md:33` ;
  `server/src/apprentissage/cablage.ts:69`).
- Chacun a déjà un repli quand l'appel échoue : le routeur va au collègue IA par défaut, la relecture
  demande à la personne, le choix des outils offre tout ce qui convient
  (`server/src/routing/model.ts:12-14`). Un appel annexe qu'un niveau interdit peut retomber sur le
  même repli, sans rien de nouveau pour la personne.

### 3. Les autres destinations

| Destination | Ce qui l'ouvre aujourd'hui | Source |
|---|---|---|
| Dictée par le serveur | `TRANSCRIPTION_*`, une adresse | `server/src/dictation/config.ts:11-38` ; `rssi.md:34` |
| Dictée du navigateur | `OPENBOT_BROWSER_DICTATION`, fermée par défaut, reconnaissance sur l'appareil | `server/src/sovereign-defaults.ts:33-36` ; `rssi.md:36` |
| OCR des PDF scannés | `OCR_*`, fermé par défaut ; le PDF part entier | `server/src/documents/ocr-config.ts:37`, `:72` ; `rssi.md:35` |
| Voix en direct | `VOICE_*`, fermée par défaut | `server/src/voice/config.ts:18-22` ; `rssi.md:38` |
| Recherche web | `SEARXNG_URL` ; Parallel, Exa, Firecrawl par `OPENBOT_WEB_RESEARCH_VENDORS` | `rssi.md:27`, `:29` |
| Collections Albert | ajoutées par un administrateur, même adresse que le modèle | `rssi.md:31` |
| Applications | ajoutées par un administrateur, puis le compte de chaque personne ou une clé de l'instance | `rssi.md:45-52` |
| Ordinateur des collègues IA | politique réseau par groupe de l'annuaire du propriétaire, vide par défaut | `server/src/computer/policy-network.ts:7-19`, `:45-57` ; `rssi.md:62` |
| Collègue IA relié à un agent externe | un administrateur, à la création | `rssi.md:60` ; `server/src/agents/runtime-agents.ts:49` |
| Avis hors de l'onglet | spec 21 (PR 731) : texte fixe, sans contenu de la conversation | spec 21, « Risques » |

Chaque destination s'ouvre ou se ferme pour toute l'instance. Aucune ne dépend de ce que contient la
conversation. Seul le web a déjà une règle qui dépend de la conversation : un spécialiste consulté
ne cherche jamais sur le web, parce qu'une requête écrite après un contenu tiers partirait vers les
moteurs (`server/src/agents/consultation.ts:25-29`).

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
  (`server/src/plugins/plugin-store/calls.ts:113-130`, `:342-357`). C'est la forme d'un niveau posé
  sur une application, et d'un refus à la porte.
- **Les services d'un fait retenu.** Un fait observé par un collègue IA garde les services du tour
  où il s'est formé (`server/drizzle/0103_services_du_tour.sql`), et n'est rendu qu'à un tour de ces
  services (`server/src/memory/store.ts:116-125`). La mémoire d'un niveau suivra la même forme.
- **La politique réseau par groupe.** Le groupe de l'annuaire du propriétaire choisit la politique
  de son ordinateur, sauf si celle de l'organisation est verrouillée
  (`server/src/computer/policy-network.ts:7-11`). C'est un réglage par population, pas par donnée.

### 5. Ce qui est relevé ailleurs

- **#577** demande le masquage des noms avant le modèle, qu'une collectivité doit pouvoir activer ;
  il n'existe nulle part dans `server/src`.
- **#551** prévoit la matrice des flux du dossier de sécurité type : elle dira quels flux existent.
  Cette spec dit quelle donnée a le droit d'y passer ; la matrice gagnera une colonne « plafond ».
- **#507** (spec 15) porte un résumé d'un sujet au suivant : un chemin par lequel un contenu passe
  d'une conversation à une autre.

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
  `OPENBOT_NIVEAUX=Public,Interne,Sensible`). Un seul niveau, ou aucun, revient au comportement
  d'aujourd'hui. Le démarrage est refusé si un nom revient deux fois, ou est une mention réglementée
  (question 5).
- **Les plafonds.** L'exploitant écrit le plafond de chaque destination qu'il ouvre par une variable :
  chaque point d'accès, la dictée, l'OCR, la voix, la recherche web, les agents externes,
  l'ordinateur des collègues IA. Une destination ouverte sans plafond écrit a le plafond le plus bas :
  fermé par défaut, comme le reste du fork. L'administrateur pose, à l'écran, le niveau de chaque
  application (point 5).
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
- **Il ne redescend jamais.** Ni la personne ni l'administrateur ne le baissent (question 9). Pour
  repartir plus bas, la personne ouvre un nouveau sujet sans reprendre le précédent.
- **Une pièce jointe n'a pas de niveau à elle** en v1. Elle prend celui de la conversation, que la
  personne monte avant l'envoi si la pièce l'exige. Le serveur lit le niveau du message avant de
  traiter ses pièces : un PDF scanné ne part à l'OCR que si son plafond couvre ce niveau.

### 4. Le modèle de chaque tour et de chaque appel annexe (issue 3)

- **Un seul résolveur**, au serveur, répond à une question : quel modèle, sur quel point d'accès,
  pour ce tour ou cet appel, à ce niveau. Le tour d'un collègue IA et chaque appel annexe passent par
  lui.
- **Pour un tour** : la résolution du point 1, en ne retenant que des modèles dont le point d'accès
  couvre le niveau ; puis le modèle par défaut que l'exploitant donne à ce niveau, s'il en donne un.
  Sinon, le tour est refusé avant tout envoi, avec un message de refus (point 8).
- **Pour un appel annexe** : le modèle de l'appel, s'il est permis ; sinon, l'appel n'est pas fait et
  son repli d'aujourd'hui s'applique. Le titre devient un titre fixe daté. Le routeur laisse le
  message au collègue IA par défaut, ou, dans un groupe, à ceux qu'on nomme (spec 23, si elle est
  retenue). La relecture automatique demande à la personne. Le choix des outils offre ce qui
  convient. L'apprentissage ne lit que les conversations du premier niveau (question 8).
- **Dans un tour, le modèle ne change pas.** Le niveau, lui, peut monter pendant le tour, mais
  jamais au-dessus du plafond du point d'accès de ce tour : la porte de chaque appel refuse la
  lecture qui le ferait (point 5). Un tour ne voit donc jamais une donnée au-dessus de son plafond.
- **Une garde contre l'oubli.** Un test échoue si un module du serveur appelle un modèle sans passer
  par le résolveur. Le jour où un nouvel appel annexe arrive, il échoue tant qu'on ne l'a pas fait
  passer par la règle.

### 5. Les applications et la mémoire (issue 4)

- **Le niveau d'une application.** L'administrateur pose, à l'écran des applications, le niveau de
  chacune, comme le service de la spec 17. Il vaut dans les deux sens : ce qu'on y lit est de ce
  niveau, et on n'y écrit pas plus haut sans le dire. Une application qui mêle des niveaux se
  classe à son plus haut. Une application sans niveau posé est au plus bas.
- **La lecture.** La porte de chaque appel refuse, avant tout envoi, la lecture d'une application dont
  le niveau dépasse le plafond du point d'accès du tour. Elle inscrit `mcp.call_rejected`, avec un
  motif propre (`level`, nom proposé). Une lecture permise monte la conversation au niveau de
  l'application, si elle était plus bas.
- **L'écriture vers plus bas.** Une écriture vers une application d'un niveau plus bas que la
  conversation passe par une carte fermée (« Autoriser une fois », « Refuser ») qui nomme les deux
  niveaux, comme celle du contenu extérieur (`server/src/approvals/outside-content.ts:67-71`).
  Aucune règle ni relecture automatique ne la contourne (question 4).
- **Les collections Albert** portent un niveau, comme leur service (spec 17, point 3).
- **La mémoire.** Un fait retenu garde le niveau de la conversation où il s'est formé (colonne
  proposée, comme `turn_services`). Il n'est rendu qu'à une conversation de ce niveau ou plus haut.
  Un rappel ne monte jamais une conversation en silence.

### 6. Ce qui passe d'une conversation à une autre (issue 5)

- **Consultation et sous-agent.** Le tour du spécialiste a le niveau de la conversation qui le
  lance, gardé par le serveur comme l'héritage du contenu extérieur. Si aucun de ses modèles n'est
  permis à ce niveau, la consultation est refusée avec une phrase fixe, et le collègue IA qui
  consulte le lit.
- **Relais.** La conversation qui reçoit le relais monte au niveau de celle qui l'envoie.
- **Groupe.** Le niveau du groupe vaut pour chaque collègue IA du groupe. Un collègue IA dont aucun
  modèle n'est permis à ce niveau ne répond pas, et la conversation le dit.
- **Résumé d'un sujet (#507).** Le résumé porte son niveau : le sujet suivant commence au niveau du
  résumé qu'il reçoit (question 7).
- **Tâches programmées, points de suivi, travaux en tâche de fond.** Le niveau est celui de la
  conversation où le tour répond, avec le plancher du collègue IA.

### 7. Les autres destinations (issue 6)

Dans une conversation d'un niveau au-dessus du plafond de la destination :

- **la dictée par le serveur** et **la voix en direct** sont refusées, et le composeur ne les offre
  pas. La dictée du navigateur, quand elle est ouverte, l'est aussi : elle reconnaît sur l'appareil,
  mais c'est le navigateur qui le promet (`server/src/sovereign-defaults.ts:33-36`) ;
- **l'OCR** ne reçoit pas le PDF, qui est refusé comme aujourd'hui sans OCR ;
- **la recherche web** est refusée par la porte de chaque appel, comme pour un spécialiste consulté ;
- **l'ordinateur des collègues IA** refuse les outils qui joignent le réseau. Ceux qui ne le
  joignent pas restent permis, sauf décision contraire de l'issue ;
- **un collègue IA relié à un agent externe** ne reçoit pas le tour. Son plafond est celui que
  l'exploitant permet aux agents externes, au plus (question 10).

### 8. Ce que voit la personne (issues 3 à 6)

Les mots suivent le skill `openbot-copy` et le glossaire. Chaque phrase est fixe, avec un code du
catalogue `shared/person-messages.ts` ; les noms des niveaux sont ceux que l'exploitant a déclarés.
Propositions :

- dans l'en-tête de la conversation, son niveau, dès qu'il y en a plus d'un ;
- dans le composeur, un choix « Niveau » qui ne propose que de monter ;
- dans la conversation, une ligne écrite par le serveur quand le niveau monte : « Cette conversation
  passe au niveau « Sensible » : <cause>. Elle n'en redescendra pas. » La cause : « vous l'avez
  choisi », « <Application> est classée à ce niveau », « <Collègue IA> travaille à ce niveau » ;
- un tour refusé : « <Collègue IA> ne peut pas répondre au niveau « Sensible » : aucun de ses modèles
  n'y est permis. Rien n'a été envoyé. Prévenez votre administrateur. » ;
- une lecture refusée : « <Collègue IA> n'a pas lu <Application> : elle est classée « Sensible »,
  au-dessus de ce que son modèle peut recevoir. Rien n'a été lu. » ;
- la dictée refusée : « La dictée n'est pas permise au niveau « Sensible ». Écrivez votre
  message. »

Le modèle lit des textes à part, écrits pour lui, en anglais comme le reste de ses consignes.

### 9. Le registre et la preuve (issues 3 à 6)

- Chaque montée de niveau : `conversation.level_raised` (nom proposé), avec la cause, l'ancien et le
  nouveau niveau.
- Chaque refus : la ligne de son chemin (`mcp.call_rejected` avec le motif `level`, un tour refusé,
  une dictée refusée), sans le texte de la conversation.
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
  sensible au milieu d'une conversation banale part avec elle. Le niveau ne protège que s'il vaut
  pour la conversation.
- **Laisser redescendre.** Le contenu reste dans l'historique que le modèle relit, dans la mémoire et
  dans le résumé du sujet. Baisser le niveau rouvrirait les destinations à ce contenu.
- **Une instance par niveau.** Possible dès aujourd'hui, et seule voie pour des informations qui
  demandent une homologation à part. Écartée comme réponse ordinaire : deux exploitations, deux jeux
  de collègues IA, et l'agent qui change d'outil selon la note qu'il écrit.
- **Des listes de destinations par niveau.** Voir « Une échelle, pas des listes » (point 3).
- **Choisir le modèle par une consigne au collègue IA.** Contraire à la règle du fork : ce qui
  protège est tenu par le serveur.
- **Un niveau stocké sur chaque pièce jointe.** Utile si une pièce passait seule d'une conversation
  à une autre ; aujourd'hui elle reste dans la sienne, dont le niveau la couvre. À reprendre si un
  partage de pièces entre conversations arrive.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Les niveaux pris pour une protection réglementaire. | Le guide du RSSI le dit en tête de section ; le démarrage refuse les mentions réglementées comme noms (question 5) ; l'écran parle de règle d'acheminement. |
| La personne colle un texte sensible dans une conversation au niveau bas. | Les planchers du service et du collègue IA ; le choix « Niveau » visible dans le composeur ; le guide des agents. Plus tard, un détecteur local qui propose de monter. Le risque reste : le niveau se déclare. |
| Une application qui mêle des niveaux, classée au plus haut, bloque des lectures banales. | Séparer les sources, comme pour la spec 17 ; le message de refus dit pourquoi. |
| Un nouvel appel au modèle échappe à la règle. | Le résolveur unique, et le test qui échoue sur tout appel qui ne passe pas par lui (point 4). |
| Plus de refus, plus de frictions. | Le modèle par collègue IA et son plancher : on donne aux collègues IA qui traitent des données sensibles un modèle qui les couvre. Chaque refus dit quoi faire. |
| Le contenu sort par l'ordinateur des collègues IA (copie vers un site). | Outils qui joignent le réseau refusés au-dessus du plafond de l'ordinateur (point 7). |
| Un fait sensible ressort dans une conversation banale. | La mémoire garde le niveau et ne le rend pas plus bas (point 5). |
| Un point d'accès mal déclaré (plafond trop haut). | Le plafond est écrit par l'exploitant, comme l'adresse elle-même ; le guide du RSSI dit comment le vérifier ; le registre montre ce qui y est parti. |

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
4. **Écrire vers une application plus basse : refus ou carte ?** Proposition : une carte fermée par
   défaut, que l'exploitant peut changer en refus. Écrire une note dans un outil de travail est
   souvent le but ; la personne en décide, et le registre le garde.
5. **Refuser les mentions réglementées comme noms de niveau ?** Proposition : oui, au démarrage
   (« Diffusion Restreinte », « Secret », « Très Secret », et leurs variantes), avec un message qui
   renvoie au guide du RSSI.
6. **Le masquage des noms (#577) : dans cette spec ou à part ?** Proposition : à part, dans une spec
   à écrire. Il transforme le texte, demande un détecteur local et le rétablissement des noms dans la
   réponse : un autre mécanisme. Cette spec lui garde sa place : plus tard, un plafond pourra exiger
   le masquage au lieu de refuser.
7. **Le résumé porté au sujet suivant (#507) porte-t-il le niveau ?** Proposition : oui. Le sujet
   suivant commence au niveau du résumé.
8. **L'apprentissage lit-il les conversations au-dessus du premier niveau ?** Proposition : non. Ce
   qu'il produit, des compétences, se partage à d'autres personnes, à n'importe quel niveau.
9. **Quelqu'un peut-il baisser un niveau ?** Proposition : non, personne, administrateur compris. Un
   nouveau sujet repart du plancher.
10. **Le plafond d'un collègue IA relié à un agent externe.** Proposition : le plus bas par défaut ;
    l'exploitant écrit le plafond maximal des agents externes, et l'administrateur qui en crée un
    choisit le sien en dessous.
11. **Palier, étape et lot.** Proposition : D, pilote administration, lot homologation ; B si le
    premier client traite des données sensibles dans ses cas d'usage. À confirmer par Félix.

## Terminé quand

- Sans niveaux déclarés, le comportement est celui d'aujourd'hui : les tests existants passent, et
  un test le dit pour le résolveur.
- Un collègue IA a son modèle, que son tour emploie, et `model_usage` le note avec le point d'accès.
- Un essai d'intégration, avec deux faux points d'accès de plafonds différents, montre qu'une
  conversation « Sensible » n'envoie **aucune** requête au point d'accès de plafond plus bas : ni
  tour, ni titre, ni routeur, ni relecture, ni choix des outils, ni apprentissage.
- La lecture d'une application de niveau plus haut que le plafond du tour est refusée avant tout
  envoi, avec le message de la spec et `mcp.call_rejected` au motif `level`.
- Un test montre que le niveau ne redescend jamais, par aucune route.
- Consultation, relais, groupe, mémoire et résumé de sujet emportent le niveau, chacun par un test.
- Dictée, voix, OCR, recherche web, réseau de l'ordinateur et agent externe sont refusés au-dessus
  de leur plafond, chacun par un test.
- Un test échoue si un module appelle un modèle sans passer par le résolveur.
- Le démarrage refuse une déclaration invalide (nom en double, mention réglementée, clé sans
  adresse).
- Le guide du RSSI a sa section « Les niveaux de sensibilité » et le plafond de chaque flux ; les
  guides de l'administrateur et des agents sont à jour.
- Démonstration sur une instance d'essai à deux points d'accès : une conversation « Sensible » ne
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
   - Bancs : à relire, `mutants-ecrans-masques` (`model-catalogue.ts`), `mutants-apprentissage`,
     `mutants-chaine`, `mutants-consultation` et `mutants-retrait-intelligence` (`copilot.ts`).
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
   - Bancs : à relire, `mutants-ecrans-masques`, `mutants-retrait-intelligence`.
   - Terminé quand : deux points d'accès servent chacun leurs modèles, chacun avec sa clé ; aucune
     clé ne part vers l'adresse d'un autre, test à l'appui.
3. **Les niveaux, le niveau d'une conversation, le résolveur** (« Ce qu'on ajoute », 3, 4, 8 et 9).
   - Prérequis : issues 1 et 2 ; questions 1, 2, 3, 5, 8 et 9.
   - Zone sensible : sortie réseau (les plafonds), migrations (la colonne du niveau). Label
     `zone-sensible`.
   - Contenu : la déclaration et ses refus au démarrage ; la colonne du niveau ; les planchers ; le
     choix « Niveau » du composeur ; le résolveur des tours et des appels annexes et leurs replis ;
     le test qui garde le résolveur ; la ligne de montée ; `conversation.level_raised` ;
     `model_usage` avec le niveau ; la section du guide du RSSI ; l'essai à deux faux points
     d'accès, que les issues suivantes complètent.
   - Bancs : à relire, `mutants-apprentissage`, `mutants-consultation`, `mutants-chaine`,
     `mutants-vigilance` (relecture automatique).
   - Terminé quand : les critères « sans niveaux », « aucune requête au point d'accès plus bas »,
     « ne redescend jamais », « résolveur » et « démarrage » de la section précédente.
4. **Les applications et la mémoire** (« Ce qu'on ajoute », 5).
   - Prérequis : issue 3 ; question 4.
   - Zone sensible : règles d'approbation (`server/src/approvals/`, la carte fermée), migrations
     (le niveau d'une application, d'une collection, d'un fait). Label `zone-sensible`.
   - Contenu : le niveau à l'écran des applications et des collections ; le refus à la porte de
     chaque appel ; la montée après une lecture ; la carte de l'écriture vers plus bas ; le niveau
     d'un fait retenu et son filtre.
   - Bancs : à relire, `mutants-grist`, `mutants-invitation`, `mutants-lasuite`,
     `mutants-memoire-service`, `mutants-vigilance` (`calls.ts`, `policy.ts`, `memory/store.ts`).
   - Terminé quand : les critères « lecture refusée » et « mémoire » ; la carte de l'écriture vers
     plus bas n'offre que « Autoriser une fois » et « Refuser », et aucune règle ne la contourne.
5. **Ce qui passe d'une conversation à une autre** (« Ce qu'on ajoute », 6).
   - Prérequis : issue 3 ; question 7 ; #507 pour le résumé du sujet.
   - Zone sensible : aucune de la liste de `CLAUDE.md`, sauf si l'héritage passe par
     `server/src/approvals/` ; alors label `zone-sensible`.
   - Contenu : consultation, sous-agent, relais, groupe, résumé de sujet, tâches programmées et
     points de suivi.
   - Bancs : à relire, `mutants-lecture-web` (`subagent.ts`, `group.ts`), `mutants-consultation`,
     `mutants-jetons` (`group.ts`, `handoff-delivery.ts`).
   - Terminé quand : chaque chemin a son test ; un spécialiste sans modèle permis est refusé avec la
     phrase de la spec.
6. **Les autres destinations** (« Ce qu'on ajoute », 7).
   - Prérequis : issue 3 ; question 10.
   - Zone sensible : sortie réseau (`server/src/computer/policy-network.ts` si la règle y passe,
     `sovereign-defaults.ts` pour les plafonds par défaut). Label `zone-sensible`.
   - Contenu : dictée, voix, OCR, recherche web, réseau de l'ordinateur, agents externes ; leur
     plafond dans le tableau des flux du guide du RSSI.
   - Bancs : à relire, `mutants-dictee-navigateur`, `mutants-searxng`, `mutants-plancher`,
     `mutants-menage-v1` (`external-endpoint.ts`), `mutants-lecture-pdf` (l'OCR).
   - Terminé quand : chaque destination est refusée au-dessus de son plafond, test à l'appui, et le
     composeur n'offre pas ce qui serait refusé.
7. **La démonstration et le dossier** (« Terminé quand », dernier point).
   - Prérequis : issues 3 à 6 ; #551 pour la colonne « plafond » de la matrice des flux.
   - Zone sensible : aucune. Bancs : aucun.
   - Contenu : la démonstration sur une instance d'essai à deux points d'accès, ses étapes écrites
     dans le guide du RSSI ; la colonne « plafond » de la matrice des flux.
   - Terminé quand : la démonstration est faite et écrite, et la matrice a sa colonne.

Le masquage des noms (#577) n'est pas dans ce découpage (question 6).
