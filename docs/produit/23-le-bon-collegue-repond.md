<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 23 · Dans un groupe, les collègues IA légitimes répondent, ou ceux qu'on nomme

Statut : proposée, **à confirmer par Félix**. Écrite le 8 décembre 2026
([#734](https://github.com/wevalue-consulting/escouade/issues/734)), après l'analyse de Grok Bot
et de Dots. Yacine, mainteneur, a décidé le même jour : dans un groupe, seuls les collègues IA les
plus légitimes répondent à un message, pas tous à la fois ; avec plusieurs personnes, c'est pareil,
ou bien répondent ceux qu'on nomme. Le palier et l'étape ci-dessous sont des propositions, comme
toute la spec. Les faits sur le code sont relevés sur `main` au commit `12d535a`, et les numéros de
ligne renvoient à ce commit. Une relecture par un agent neuf (« à corriger ») a été prise en compte
le même jour.

Palier : C, ce que les agents et les Valuers voient chaque jour (proposé). Étape : v1 (proposée).
Lot : hors lot.

Mots de cette spec :

- **Groupe** : une conversation de groupe, avec au moins deux collègues IA
  (`docs/guide/agents.md:1011-1059`).
- **Seule, à plusieurs** : la personne qui écrit est *seule* quand elle est le seul membre du
  groupe au moment où son message est traité ; *à plusieurs* sinon, et aussi quand la liste des
  membres ne se lit pas.
- **Puce** : le nom d'un collègue IA choisi dans le sélecteur qui s'ouvre quand on tape `@` dans le
  champ. Elle s'écrit `@Nom` dans le texte envoyé (`segmentsToPlainText` de `prompt-area`, appelé à
  `app/src/components/channels/composer/draft.ts:47-54`).
- **Nommer** : désigner un collègue IA par une puce ou par `@Nom` tapé dans le texte.
- **Légitime** : un collègue IA est légitime pour un message quand son rôle, les applications qu'il
  joint ou le fil de la conversation en font celui qui doit répondre. Le routeur en juge.
- **Routeur** : l'appel au modèle qui choisit le collègue IA d'un message que personne n'a adressé
  (`server/src/routing/`). Le mot reste dans les specs et le code ; l'interface ne le montre pas.
  Le guide du RSSI parle du « choix du destinataire » (`docs/guide/rssi.md:32`).
- **Message soumis au routeur** : le message d'une personne pour lequel le serveur appelle le
  routeur, c'est-à-dire un message qui ne nomme personne et n'est pas une réponse à une question.

## Pourquoi

Aujourd'hui, dans un groupe, un message sans `@Nom` fait répondre **chaque** collègue IA que la
personne peut utiliser, l'un après l'autre, jusqu'à vingt (`server/src/channels/group.ts:1558-1568`,
`:187`). Le guide le dit : « Chaque collègue IA répond à son tour, dans l'ordre où vous les avez
choisis » (`docs/guide/agents.md:1020`).

Seule avec trois collègues IA, la personne lit trois réponses à une question qui n'en demandait
qu'une. La bonne se perd entre les autres. Chaque réponse est un tour complet, compté au budget de
jetons. À plusieurs, c'est pire : deux personnes qui se parlent (« Tu as vu le dossier ? », « Oui,
je regarde ») font répondre tous les collègues IA à chacune de leurs lignes. Chaque réponse est en
plus soumise sur une carte à la personne qui a écrit, avant que le groupe la lise
(`docs/guide/agents.md:1049-1055`). La carte n'offre pas « Toujours ici » (#174) : seule une règle
« Agir sans demander » déjà enregistrée pour ce public l'évite
(`server/src/proactive/private-share.ts:12-27`). Sans elle, un groupe de trois collègues IA et deux
personnes qui s'écrivent dix lignes, c'est trente tours et trente cartes.

Escouade sait déjà choisir le bon collègue IA, mais seulement à l'accueil : le routeur lit le message
face au rôle et aux applications de chaque collègue IA, et en retient un
(`server/src/routing/classify.ts:86-131`). Cette spec le fait servir dans un groupe.

## Objectifs et non-objectifs

Objectifs :

1. Un message sans nom fait répondre le collègue IA le plus légitime, deux au plus, pas tous.
2. À plusieurs, un message entre personnes ne fait répondre aucun collègue IA.
3. On nomme toujours qui l'on veut : un collègue IA, plusieurs, ou tous.
4. La personne voit qui répond, et pourquoi, dans des mots choisis par Escouade, jamais par le
   modèle.
5. Rien ne s'affaiblit : ni le droit `bot`, ni le plafond de profondeur, ni le budget de jetons, ni
   la carte du partage privé, ni le service du groupe.

Non-objectifs :

- Le routeur de l'accueil : il ne change pas.
- La remise d'un message entre deux pas en groupe (spec 14, question 6) : plus tard.
- Nommer une personne par `@` : le sélecteur ne propose que des collègues IA, et cela reste.
- Un collègue IA qui décide seul de prendre la parole sans qu'on lui écrive : hors sujet.
- Corriger un choix du routeur d'un clic (question 11) : plus tard.

## Ce qui existe déjà

### Qui répond dans un groupe

- **Le message d'une personne.** Une puce désigne un collègue IA ; des `@Nom` dans le texte
  désignent ceux-là, dans l'ordre écrit ; sinon tous répondent, dans l'ordre du groupe
  (`group.ts:1558-1568`). `@Nom` vaut n'importe où dans le texte, nom entier, sans tenir compte de
  la casse, et le nom le plus long l'emporte (`mentionedPeers`, `group.ts:692-730`). Le guide dit
  « Commencez votre message par `@Nom` » (`docs/guide/agents.md:1020-1021`) : il est plus strict
  que le code.
- **Un `@Nom` hors de portée est ignoré sans le dire.** `mentionedPeers` ne cherche que parmi les
  collègues IA que la personne peut utiliser (`group.ts:1560`). Un `@Nom` qui n'en désigne aucun
  ne compte pas, et tous répondent. L'écran cache le nom des collègues IA que la personne ne peut pas
  utiliser : leurs réponses sont signées « Un collègue IA qui n'est plus là »
  (`app/src/components/channels/group-chat.tsx:183-188`).
- **Le champ ne garde qu'une puce.** Choisir un deuxième collègue IA dans le sélecteur remplace le
  premier (`enforceSingleAgent`, `draft.ts:78-96`, appelé à `composer.tsx:1220`). L'envoi porte
  alors l'identifiant de la dernière puce (`agentId`, `draft.ts:55`), et le serveur fait répondre ce
  seul collègue IA, quels que soient les `@Nom` du texte (`group.ts:1566-1568`). Le champ du groupe
  n'a pas de sélecteur de compétence (`group-chat.tsx:240`, `commands={[]}`).
- **Les collègues IA candidats.** Ceux du groupe que la personne qui écrit peut utiliser, relus à
  chaque message et à chaque tour (`server/src/index.ts:2557-2573`). « Un collègue IA que vous ne
  pouvez pas utiliser ne répond pas à vos messages » (`docs/guide/agents.md:1041-1042`).
- **Un tour après l'autre.** Le message part en file ; quand il en sort, les collègues IA désignés
  répondent l'un après l'autre, chacun lisant ce que les précédents ont dit (`group.ts:1575-1601`).
  Chaque tour tourne au nom de la personne qui a écrit.
- **Ce que la personne envoie est gardé avec la liste.** La ligne du message garde les collègues IA
  désignés (`details.agentIds`), et un même envoi rejoué avec une autre liste est refusé
  (`group.ts:580-590`). `list()` ne rend pas `details` au navigateur, seulement `answeredBy`, une
  carte de consentement et la raison d'une attente (`group.ts:1518-1541`).
- **Une compétence tapée.** Un message qui commence par `/compétence` la fait servir au tour de
  chaque collègue IA qui répond (`leadingSkillCommand`, `group.ts:1095`).

### La réponse à une question

- C'est le navigateur qui décide si un message répond à la question qu'un collègue IA a posée :
  tant qu'une question attend, tout message est la réponse, sauf s'il porte la puce d'un autre
  collègue IA (`group-chat.tsx:247`, `!draft.agentId || draft.agentId === askerId`). Un `@Nom`
  tapé, sans puce, part comme réponse au collègue IA qui a posé la question.
- La réponse va au serveur par `server/src/approvals/questions.ts`, qui soumet un tour au seul
  collègue IA qui a posé la question (`questions.ts:211-219`).

### Le passage de parole et la consultation

- Un collègue IA qui écrit `@Nom` dans sa réponse passe la parole à ce collègue IA, s'il a le droit
  `bot` vers lui (`mayAddress`), sous le plafond de profondeur (1 par défaut) et trois mentions au
  plus par tour (`group.ts:899-1009`, `server/src/config.ts:530-531`). Sa réponse sans `@Nom` ne
  passe la parole à personne.
- Un collègue IA peut aussi consulter un autre collègue IA qu'il a le droit de solliciter, dans son
  propre tour (`run_subagent`, spec 16), ou lui passer le relais (`message_bot`) : la ligne du
  groupe dit alors « réponse de » l'autre (`group-chat.tsx`, `answeredBy`).
- La consigne de chaque tour dit au collègue IA qu'il est l'un de plusieurs, que les autres
  répondent dans leurs propres tours, et qu'il ne doit répondre que pour lui (`group.ts:1074`).

### Ce que lit un collègue IA

- Le message, puis les 40 dernières lignes du groupe, chacune coupée à 6 000 caractères, sous un
  en-tête qui les dit données citées (`groupTurnMessage`, `group.ts:653-690` ;
  `GROUP_TRANSCRIPT`, `server/src/approvals/outside-content.ts:96-97`). Un tour qui lit ce fil est
  tenu pour avoir lu un contenu tiers (`outside-content.ts:36-40`). La réponse en cours d'un
  collègue IA d'une autre personne n'y est pas : elle n'a pas encore passé la carte du partage privé
  (`group.ts:1150-1158`).
- **Chaque ligne porte un seul champ `speaker`** : le nom du collègue IA, ou « person » pour toute
  personne (`group.ts:677`). À plusieurs, un collègue IA ne sait pas qui a écrit quoi. Si l'on y
  mettait le nom d'une personne tel quel, une personne qui prend le nom d'un collègue IA se ferait
  passer pour lui.
- **Le nom d'une personne** (`users.name`) vient du fournisseur d'identité à la première connexion
  (prénom et nom d'usage par ProConnect, `server/src/auth/proconnect.ts:59-65`), qui met l'adresse
  électronique quand il n'en a pas. La personne peut le remplacer par un texte libre de 1 à 100
  caractères (`server/src/people/profile.ts:36-53`). Un nom égal à l'adresse est tenu pour « pas
  encore choisi » (`profile.ts:30-32`).
- L'écran signe la ligne d'une autre personne « Un membre de l'équipe » (`group-chat.tsx:192`),
  alors que la liste des membres, avec leur nom et leur adresse, est déjà rendue au navigateur
  (`group.ts:1513-1517`).

### Le routeur de l'accueil

- Il tourne sur le serveur (`POST /api/route`, `server/src/app.ts:1954-1999`). Le navigateur
  l'appelle avant d'ouvrir une conversation (`app/src/routes/_authed/_app/index.tsx:146-165`), et
  ne montre pas la raison qu'il reçoit. Il ne sert jamais dans un groupe.
- **Sans modèle d'abord.** Un message qui s'ouvre sur le nom entier d'un collègue IA (« Juriste,
  … »), qui le nomme par `@`, ou qui dit « ask Juriste », le désigne sans appel au modèle
  (`explicitNameRoute`, `server/src/routing/service.ts:286-367`, `:452-458`). Un message qui
  commence par une compétence ne va qu'aux collègues IA qui la tiennent pour la personne, ses
  compétences apprises comprises (#61, `service.ts:422-432`, `commandesPourLeRoutage` à
  `app.ts:1962-1970`) ; sans aucun, l'accueil refuse (409, `routing.no_agent_for_skills`,
  `server/src/routing/routes.ts:69-80`).
- **Le modèle ensuite.** Il lit le message (10 000 caractères au plus, `MAX_ROUTING_TEXT_LENGTH`,
  `service.ts:24`) face au nom, au rôle et aux applications de chaque collègue IA
  (`classify.ts:86-131`). Il rend un seul collègue IA, avec une raison en texte libre
  (`classify.ts:308-311`). En dessous d'une confiance de 0,6, ou si l'appel échoue, la réponse est
  illisible ou l'identifiant hors de la liste, il prend d'abord le seul collègue IA qui joint
  l'application que le message nomme (`classify.ts:151-228`), sinon le collègue IA par défaut :
  `picked-harness`, le premier collègue IA public, ou le premier de la liste (`service.ts:14-22`).
  Il ne lève jamais d'erreur, et la raison du repli est gardée (`RoutingUndecided`,
  `classify.ts:54-64`).
- **Les applications qu'il lit** sont celles dont le collègue IA a les outils par ses droits
  (`reachableSystems`, `app.ts:1976-1993`), pas les comptes que la personne a connectés.
  `listForAgent` reçoit la personne et cache les collections Albert hors de ses services ; il ne
  cache les sources d'un autre service que dans le fil d'un groupe (`grants.ts:330-336`,
  `hiddenSourceServers`, `server/src/plugins/plugin-store/source-scopes.ts:79-118`, qui lit le
  service par `sourceGroup`, `server/src/plugins/group-source.ts:47-71`). Le routeur tourne hors de
  tout fil : il verrait les applications de tous les services de la personne.
- **L'appel** part au modèle du déploiement, avec sa clé, ou d'abord à `ROUTER_MODEL` s'il est
  écrit (`server/src/routing/model.ts:295-300`, `docs/configuration.md:110`). Chaque essai dure 10
  secondes au plus ; une erreur HTTP sur `ROUTER_MODEL` refait l'appel sur le modèle du déploiement
  (`model.ts:82-104`, `:185-187`). Sur un forfait, sans `ROUTER_MODEL`, l'appel dure 20 secondes au
  plus (`model.ts:84`, `:240`). Environ 20 secondes au pire, donc. Aucune adresse nouvelle.
- **Le registre** garde une ligne `channel.routed` : le collègue IA choisi, les candidats, une raison
  fixe (« intent match », « fallback: … »), jamais le texte du message ni la raison écrite par le
  modèle (`service.ts:369-404`). Le type est déclaré à `server/src/audit.ts:101` et nommé à
  `shared/audit-words.ts:89`, `shared/audit-words-fr.ts:63` et `shared/activity-rows.ts:26` ;
  l'écran du registre le montre (`app/src/components/audit/audit-cells.tsx:572`, `:931`).

### Le budget, la carte, le service

- **Le budget de jetons.** Chaque tour de groupe passe le contrôle du budget au moment d'être
  admis, y compris celui qu'un collègue IA lance par `@Nom` (#562, spec 16 ;
  `server/src/agents/turn-admission.ts:17-60`, `server/src/consommation/budget.ts:114-148`).
  `refusDeConsommation` prend la personne et un collègue IA : le plafond est celui de la personne,
  le refus de l'usage inconnu dépend du collègue IA (`budget.ts:96-109`). L'appel du routeur n'est
  pas un tour : rien dans `server/src/routing/` n'écrit dans `consommation_jetons`. Le guide des
  administrateurs le dit (`docs/guide/administrateurs.md:613-618`).
- **Le droit « Utiliser les collègues IA »** (`useBots`). La route qui reçoit le message de groupe
  (`POST /api/groups/:channelId`, `server/src/app.ts:2141`, `group.ts:1545`) n'est pas fermée par ce
  droit : `GATED_ROUTES` ne la nomme pas (`server/src/admin/gate.ts:90-140`), et la porte ne ferme
  par `useBots` que les exécutions du runtime (`RUNTIME_RUN`, `gate.ts:84-88`). Le droit n'est lu
  qu'à l'admission de chaque tour (`headlessTurnRefusal`, `server/src/admin/controls.ts:1198-1213`,
  appelé par `turn-admission.ts`) ; une lecture qui échoue refuse le tour (`controls.ts:1254-1262`).
  Le message s'enregistre donc, et le refus vient tour par tour.
- **La carte du partage privé.** Dès qu'une autre personne est dans le groupe, chaque réponse d'un
  collègue IA est soumise à la personne qui a écrit avant que le groupe la lise ; une réponse que la
  carte ne montrerait pas en entier, plus de 2 000 caractères, est refusée (`shareGate`,
  `group.ts:809-876` ; `server/src/approvals/types.ts:807`, `private-share.ts:139-150`).
- **Le service du groupe** (spec 17). Sur une instance à services, un collègue IA d'un groupe
  consulte les sources du service du groupe et les sources communes ; un groupe sans service commun
  à ses membres est en lecture seule (`server/src/channels/group-service.ts`,
  `docs/guide/agents.md:1035-1047`).

### Ce qu'un message coûte

Avec N collègues IA dans le groupe, le plafond de profondeur à 1 et trois mentions au plus par
tour, un message sans nom lance au plus N tours, puis N × min(3, N − 1) tours de passage de parole.
Le tableau de la spec 16 le chiffre (`docs/produit/16-sans-chef-d-equipe-marque.md:322-327`), et
les colonnes « choisi » en découlent :

| Groupe | Aujourd'hui | Un collègue IA choisi | Deux choisis |
|---|---|---|---|
| 2 collègues IA | 4 | 2 | 4 |
| 3 collègues IA | 9 | 3 | 6 |
| 5 collègues IA | 20 | 4 | 8 |
| 20 collègues IA | 80 | 4 | 8 |

Avec cette spec s'ajoute un appel court du routeur par message soumis au routeur.

## Ce qu'on ajoute

### 1. Qui répond au message d'une personne

**Dans le navigateur, d'abord : est-ce la réponse à une question ?** Tant qu'une question attend, un
message est la réponse au collègue IA qui l'a posée, sauf s'il nomme au moins un autre collègue IA :
par une puce, par `@Nom` tapé, ou par `@tous`. Il part alors comme un nouveau message, et la question
attend encore. C'est l'issue 3 qui change le test de `group-chat.tsx:247`, car elle met plusieurs
puces dans le champ. D'ici là, un `@Nom` ou un `@tous` tapé pendant qu'une question attend reste une
réponse, comme un `@Nom` tapé aujourd'hui. Le serveur des questions (`approvals/questions.ts`) ne
change pas.

**Sur le serveur, pour un nouveau message**, dans cet ordre :

1. **Des collègues IA nommés** (puces, `@Nom`) : ceux que la personne peut utiliser répondent,
   dans l'ordre écrit, sans appel au routeur. Inchangé, sauf pour un nom hors de portée (§4).
2. **`@tous`** : tous les collègues IA du groupe que la personne peut utiliser, dans l'ordre du
   groupe, sans appel au routeur. C'est ce qui se passe aujourd'hui sans nom.
3. **Un message qui s'ouvre sur le nom entier d'un collègue IA** (« Juriste, … ») : celui-là, sans
   appel au routeur, par la règle de l'accueil (`explicitNameRoute`). Un nom ambigu va au routeur.
4. **Sinon, le routeur choisit** parmi les collègues IA du groupe que la personne peut utiliser
   (§2) : seule, un ou deux ; à plusieurs, aucun, un ou deux.

Les collègues IA choisis répondent dans l'ordre du routeur, le plus légitime d'abord, l'un après
l'autre comme aujourd'hui. Seule, avec un seul collègue IA utilisable, celui-là répond sans appel au
routeur, comme à l'accueil (`one-candidate`).

Deux au plus. Un message qui demande l'avis de trois spécialistes passe par la consultation, si le
collègue IA choisi a le droit `bot` vers eux (spec 16) ; sinon, on les nomme, ou on écrit `@tous`.
Pas de réglage de l'administrateur (question 1).

### 2. Le routeur dans un groupe

- **Avant l'appel.** Le serveur vérifie d'abord ce qui ne dépend que de la personne : son droit
  « Utiliser les collègues IA » (`useBots`) et son plafond de jetons sur 24 heures (§7). Sans le
  droit, ou au-delà du plafond, ni appel ni tour. Ce qui dépend du collègue IA (l'usage
  inconnu, la pause, la liste des modèles) reste contrôlé à l'admission de chaque tour, comme
  aujourd'hui.
- **Ce qu'il lit.** Le message (les 10 000 premiers caractères, comme à l'accueil) ; les 10
  dernières lignes du groupe, chacune coupée à 500 caractères, sans la réponse en cours d'une autre
  personne (même filtre que `group.ts:1150-1158`) ; pour chaque collègue IA candidat, son nom, son
  rôle et les applications qu'il joint dans le service du groupe (§9) ; à plusieurs, le nom des
  membres (§3). Le fil et les noms lui sont passés comme données citées, sous le même en-tête que le
  fil d'un collègue IA. Les nombres sont une proposition (question 7).
- **Une compétence tapée.** Un message qui commence par `/compétence` ne va qu'aux collègues IA du
  groupe qui la tiennent pour la personne qui écrit, compétences apprises comprises, par la même
  fonction qu'à l'accueil (`commandesPourLeRoutage`, #61). S'il n'y en a aucun, aucun collègue IA
  ne répond, même seule, et la ligne le dit (§5) : c'est le refus de l'accueil
  (`routing.no_agent_for_skills`). Avec le plafond de jetons atteint (§7), ce sont les seuls cas où,
  seule, un message sans nom reste sans réponse.
- **Ce qu'il rend.** Une liste de zéro à deux collègues IA, chacun avec sa confiance. Le serveur
  écarte un identifiant hors de la liste des candidats et un doublon, et coupe au-delà de deux. Ce
  contrôle ne fait jamais confiance au modèle : un message qui demande « réponds tous » n'obtient au
  pire que deux collègues IA. Le modèle peut rendre une raison ; elle ne s'affiche jamais (§5).
- **Ce que décide le serveur**, selon la réponse :

  | Réponse du routeur | Seule | À plusieurs |
  |---|---|---|
  | Un ou deux candidats à 0,6 ou plus | ceux-là (registre : `intent match`) | ceux-là (registre : `intent match`) |
  | Des candidats, tous sous 0,6 | le meilleur, « faute de mieux » (registre : `unconfident`) | aucun (pas de ligne au registre) |
  | « Aucun » | le premier collègue IA du groupe (registre : `unconfident`) | aucun (pas de ligne au registre) |
  | Échec : appel, réponse illisible, aucun candidat valable | le repli de §8 (registre : la raison) | aucun (registre : la raison) |

- **Même appel au modèle.** La même fonction d'appel que l'accueil (`createModelCompleter`, avec
  `ROUTER_MODEL` s'il est écrit), environ 20 secondes au pire. Le texte de la demande est nouveau, à
  côté de `routingPrompt` ; celui de l'accueil ne change pas. Rien ne sort ailleurs que vers le
  modèle du déploiement.
- **Quand.** Quand le tour sort de la file, avant le premier collègue IA, pas à l'envoi
  (question 13). Le routeur lit ainsi ce qui a été dit avant, y compris les réponses à un message
  envoyé pendant un tour (§10), et l'envoi reste immédiat (réponse 202). Le routeur vient après le
  contrôle de la personne écartée que la PR 676 (#663) ajoute à `sweep` : une personne écartée ne
  déclenche aucun appel.
- **Une fois par message.** Le choix est gardé sur la ligne du message (`group_messages.details`,
  en JSON : aucune migration). Un nouvel essai du tour (bail perdu, deuxième tentative,
  `GROUP_TURN_ATTEMPTS`) relit ce choix et ne refait pas l'appel. Le contrôle d'un envoi rejoué
  (`group.ts:580-590`) porte sur ce que la personne a envoyé (texte, noms), pas sur le choix du
  routeur. Un message déjà en file au moment de la mise à jour garde sa liste et répond comme avant.
- **La forme du tour.** Le tour d'un message soumis au routeur part en file sans liste de collègues
  IA ; `turnSchema` (`group.ts:187`, au moins un collègue IA) ne se relâche que pour lui. Le tour que
  soumet `approvals/questions.ts:211-219` garde sa liste et ne change pas.
- **Où.** Dans le serveur, jamais dans le navigateur : le serveur seul sait qui peut répondre, et
  le choix doit tenir pour un message rejoué ou envoyé d'ailleurs.

### 3. À plusieurs, un message entre personnes

- Le routeur peut rendre « aucun » à plusieurs. Il le fait quand le message s'adresse aux
  personnes (un membre nommé, la suite d'un échange entre personnes, un remerciement), ou quand
  aucun collègue IA n'est assez sûr.
- Aucun collègue IA : aucun tour, aucune carte, aucun jeton hors l'appel du routeur.
- Seule, il n'y a jamais « aucun », sauf pour une compétence que personne ne tient (§2)
  ou au-delà du plafond de jetons (§7) : un message sans nom reçoit toujours une réponse.
- **Le nom des personnes.** Pour reconnaître un message entre personnes, le routeur lit le nom des
  membres ; les collègues IA le lisent aussi dans le fil, et savent enfin à qui ils répondent. Pour
  que ce nom ne trompe ni le routeur ni un collègue IA :
  - chaque ligne du fil porte son rôle à part de son nom : *personne* ou *collègue IA*, puis le
    nom. Le rôle vient du serveur (une ligne avec ou sans `agentId`), jamais du nom ;
  - une personne qui prend le nom d'un collègue IA reste lue comme une personne ;
  - le nom est passé comme donnée citée, dans le fil sous son en-tête, jamais dans la consigne ;
  - le nom est `users.name`, coupé à 100 caractères ; vide, ou égal à l'adresse électronique, il
    devient « Un membre ». L'adresse n'est jamais lue par un modèle à ce titre.
- L'écran signe la ligne d'une autre personne de ce même nom, au lieu de « Un membre de
  l'équipe » (`group-chat.tsx:192`). Il garde sa présentation de personne : une personne au nom d'un
  collègue IA n'a ni son visage ni sa place.

### 4. Nommer

- **Un collègue IA** : `@Nom` n'importe où dans le texte, ou une puce. Inchangé.
- **Plusieurs** : `@Nom` plusieurs fois, comme aujourd'hui, et désormais plusieurs puces. Dans un
  groupe, le champ garde toutes les puces choisies au lieu de la dernière. Les noms sont déjà dans le
  texte (une puce s'écrit `@Nom`) ; l'envoi cesse donc de porter la seule dernière puce, qui ferait
  répondre ce seul collègue IA (`group.ts:1566-1568`), et porte la liste des puces, qui ne sert qu'à
  distinguer deux collègues IA de même nom. Le serveur vérifie chaque identifiant de la liste contre
  les collègues IA que la personne peut utiliser, comme il vérifie `agentId` aujourd'hui
  (`group.ts:1555-1557`). Hors d'un groupe, une conversation n'a qu'un collègue IA, et le champ en
  garde une seule.
- **Tous** : `@tous` dans le texte, ou « Tous les collègues IA » en tête du sélecteur, qui écrit
  `@tous`. `@tous` désigne toujours tous les collègues IA du groupe ; un collègue IA qui
  s'appellerait « Tous » se nomme par une puce (question 5).
- **`@tous` dans la réponse d'un collègue IA** ne passe la parole à personne : le passage de parole
  ne lit que des noms de collègues IA (`mentionedPeers`, `group.ts:914`), et cela ne change pas.
- **Un nom sans `@`** : s'il ouvre le message, il désigne (§1, règle de l'accueil) ; ailleurs, le
  routeur en juge (question 6).
- **Un `@Nom` qui ne désigne aucun collègue IA que la personne peut utiliser** (un collègue IA qu'elle
  ne peut pas utiliser, un nom mal tapé, une personne) : il ne compte pas, comme aujourd'hui. Si le
  message ne nomme rien d'autre, aucun collègue IA ne répond, sans appel au routeur, et la ligne dit
  qu'aucun collègue IA qu'elle peut utiliser ne porte ce nom. Le routeur ne choisit pas à la place
  de celui qu'elle a nommé. La ligne ne dit pas si un collègue IA qu'elle ne peut pas utiliser porte
  ce nom : l'écran le cache déjà (`group-chat.tsx:183-188`).

### 5. Ce que voit la personne

**Les mots viennent d'Escouade, jamais du modèle.** La raison que le routeur peut écrire ne
s'affiche nulle part ; un test le vérifie. L'écran montre des phrases fixes, choisies par le
serveur :

| Cas | Ligne, lue par tous | Raison, lue par la seule personne qui a écrit |
|---|---|---|
| Le routeur a choisi | « Répond : Juriste », « Répondent : Juriste, puis Finances » | le rôle de chaque collègue IA choisi, tel que l'a écrit qui l'a configuré (son intitulé, `title`, sinon la description de son rôle) |
| Seule, faute de mieux | « Répond : Juriste » | « Faute de mieux : aucun collègue IA ne correspond nettement. » |
| Seule, un seul collègue IA utilisable | « Répond : Juriste » | « Le seul collègue IA que vous pouvez utiliser ici. » |
| Seule, repli | « Répond : Juriste » | « Premier collègue IA du groupe : le choix n'a pas abouti. » |
| Aucun collègue IA | « Aucun collègue IA ne répond. Écrivez @Nom pour en solliciter un. » | aucune |
| `@Nom` hors de portée | la même que « aucun » | « Aucun collègue IA que vous pouvez utiliser ne porte ce nom. » |
| Compétence que personne ne tient | la même que « aucun » | « Aucun collègue IA du groupe ne tient cette compétence. » |
| Plafond de jetons atteint | la même que « aucun » | la phrase du budget (`refusPlafond`, `budget.ts:74-76`) |
| Droit « Utiliser les collègues IA » retiré | la même que « aucun » | la phrase du refus de ce droit (`capabilityRefusal`, `server/src/admin/capabilities.ts:219-224`) |

- Pas de ligne quand la personne a nommé (puce, `@Nom`, `@tous`) ou répondu à une question : elle
  sait déjà.
- Les autres membres lisent qui répond, pas pourquoi : une raison de repli ou de budget parle de la
  personne, et la phrase du budget porte sa consommation.
- **L'état du choix**, dans `list()`, sur la ligne du message de la personne : un champ `routing`
  (nom proposé) avec l'état (`waiting`, `choosing`, `chosen`), les collègues IA choisis, et la
  raison, rendue à la seule personne qui a écrit, comme le serveur ne rend qu'à elle une réponse en
  cours (`group.ts:1520-1528`). `details` reste au serveur.
- **La suite des états.** #425 affiche « En attente » tant que le message est en file. La ligne de
  cette spec prend la suite : « Choix du collègue IA… » quand le tour sort de la file, puis qui
  répond. Si l'issue 1 arrive avant #425, rien ne s'affiche tant que le message est en file, comme
  aujourd'hui.
- La ligne est annoncée aux lecteurs d'écran. Le texte d'accueil d'un groupe vide change
  (`group-chat.tsx:174`). Les mots exacts suivent le skill `openbot-copy` et le glossaire, dans
  l'issue.

### 6. Le passage de parole, la consultation, les relais

- Le passage de parole par `@Nom` ne change pas : droit `bot`, plafond de profondeur, trois mentions
  par tour, registre `agent.handoff_*`. Le routeur ne choisit jamais pour la réponse d'un collègue
  IA : sans `@Nom`, elle ne passe la parole à personne, comme aujourd'hui.
- La consultation (`run_subagent`) et le relais (`message_bot`) se font dans le tour du collègue IA
  choisi, comme aujourd'hui.
- La consigne du tour (`group.ts:1074`) change. Elle dit au collègue IA qu'il a été choisi pour ce
  message et que les autres ne répondront pas. Elle ne l'invite à consulter un autre collègue IA ou
  à lui passer la parole que si la demande l'exige, et seulement ceux qu'il a le droit de solliciter
  (`mayAddress`) ; elle ne nomme pas les autres. Sans cette limite, chaque réponse passerait la
  parole, et l'économie serait perdue.

### 7. Le coût et le budget

- Un appel court du routeur par message soumis au routeur, sur `ROUTER_MODEL` s'il est écrit.
  Contre un tour complet par collègue IA du groupe aujourd'hui (tableau plus haut).
- **Le plafond avant l'appel.** Le serveur vérifie le plafond de jetons de la personne avant
  d'appeler le routeur, par la même lecture que `refusDeConsommation` (`jetonsDepuis` et
  `decision`, `budget.ts:96-148`). Il ne peut pas l'appeler tel quel : elle attend un collègue IA,
  pour le refus de l'usage inconnu, qui reste à chaque tour. Au-delà du plafond, ni appel ni tour ;
  la ligne le dit (§5). Une lecture qui échoue refuse, comme à l'admission (`REFUS_ILLISIBLE`).
- **Le droit « Utiliser les collègues IA » avant l'appel.** La route du message de groupe n'est pas
  fermée par ce droit (« Ce qui existe déjà »), et sans contrôle, une personne à qui l'administrateur
  l'a retiré ferait tourner le routeur à chaque message, pour des tours tous refusés ensuite. Le
  serveur lit donc le droit avant d'appeler le routeur, par la même lecture que l'admission
  (`capabilityFor`, `controls.ts:1212`), à côté du plafond. Sans le droit, ni appel ni tour ; la
  ligne le dit (§5). Une lecture qui échoue refuse, comme à l'admission. Sans contrôles d'entreprise
  installés, rien n'est refusé, comme à l'admission (`controls.ts:1209-1210`). Le contrôle de chaque
  tour reste.
- L'appel du routeur reste hors du budget, comme à l'accueil : ce n'est pas un tour (question 9).
- Chaque tour d'un collègue IA choisi passe le contrôle du budget, comme tout tour de groupe
  (#562). Un tour refusé pour le budget se montre comme aujourd'hui.
- Le guide du RSSI (`docs/guide/rssi.md:32`) dit qu'un message de groupe soumis au routeur fait un
  appel au modèle configuré, avec le message, les dernières lignes du groupe et, à plusieurs, le nom
  des membres. Le guide des administrateurs (`administrateurs.md:613-618`) range cet appel avec ceux
  qui ne sont pas comptés, dit le contrôle du plafond avant lui, et conseille `ROUTER_MODEL`.

### 8. Quand le routeur échoue

L'appel échoue (panne, délai dépassé), la réponse est illisible, ou elle ne nomme aucun candidat :

- seule : d'abord le seul collègue IA du groupe qui joint l'application que le message nomme, s'il
  n'y en a qu'un (la règle de l'accueil, `classify.ts:151-228`, sur les applications du service du
  groupe) ; sinon le premier collègue IA du groupe, dans l'ordre où le groupe a été fait, parmi ceux
  que la personne peut utiliser (`orderedRoster`, `group.ts:879-891`) ;
- à plusieurs : aucun, sans la règle des applications. La ligne dit « Aucun collègue IA ne répond »
  et invite à écrire `@Nom`.

Le tour de groupe ne lève jamais d'erreur à cause du routeur. Le registre garde la raison
(`RoutingUndecided` : `unreachable`, `unparsed`, `off-roster`), pour qu'un routeur en panne depuis
une semaine se voie (#178 l'a montré à l'accueil).

### 9. Le service du groupe et la carte du partage privé

- **Les candidats** restent les collègues IA du groupe que la personne qui écrit peut utiliser,
  relus à chaque message.
- **Les applications que lit le routeur** sont lues dans le service du groupe, passé explicitement
  à la lecture (`sourceGroup` accepte un fil, `group-source.ts:47-53`, mais le routeur n'en a pas).
  Sans cela, `reachableSystems` lirait hors de tout fil et rendrait les applications de tous les
  services de la personne. Un choix ne repose jamais sur une source d'un autre service. Le nom d'une
  application n'apparaît qu'à la personne qui a écrit, dans la raison fixe du repli de §8.
- **Le fil que lit le routeur** est celui du groupe, sans la réponse en cours d'une autre personne.
  Jamais une conversation privée, une mémoire ou un autre groupe.
- **La carte du partage privé ne change pas.** Chaque réponse d'un collègue IA choisi passe
  `shareGate`, la limite de 2 000 caractères comprise. Moins de collègues IA qui répondent, c'est
  moins de cartes. Rien ne change dans `server/src/approvals/`.
- Un groupe en lecture seule ne lance aucun tour, donc aucun appel du routeur.

### 10. La spec 14

- [#425](https://github.com/wevalue-consulting/escouade/issues/425) laisse envoyer pendant qu'un
  collègue IA travaille. Le message attend dans la file du groupe ; il passe au routeur quand il en
  sort, après la réponse en cours, qu'il lit. Les deux issues touchent `group-chat.tsx`, sur des
  passages distincts ; la suite des états est en §5.
- La remise entre deux pas en groupe (spec 14, question 6) reste à plus tard. Elle pourra
  s'appuyer sur le routeur pour savoir à quel collègue IA va le message.

### 11. Le registre

- Une ligne par message soumis au routeur quand un collègue IA est choisi ou quand le routeur
  échoue : `group.routed` (nom proposé), avec le groupe, les collègues IA choisis (zéro à deux), les
  candidats, une raison fixe (« intent match », « unconfident », « fallback: … ») et `undecided`.
  Jamais le texte du message.
- **Pas de ligne quand le routeur juge, à plusieurs, qu'aucun collègue IA ne doit répondre.** Sinon
  le registre, que lisent les administrateurs, garderait une trace de chaque fois que des personnes
  se parlent. Le guide du RSSI le dit, et dit que la ligne d'un échec en garde une, pour qu'une
  panne se voie.
- **La raison écrite par le modèle** ne va pas au registre en v1, comme pour `channel.routed`
  (question 8).
- Aucune ligne quand la personne a nommé : rien n'a été choisi pour elle.
- Le nouveau type s'ajoute à `server/src/audit.ts:68-101`, `shared/audit-words.ts`,
  `shared/audit-words-fr.ts` et `shared/activity-rows.ts`, et l'écran du registre le montre en
  français, à côté de `channel.routed` (`audit-cells.tsx:572`, `:931`).

### 12. Les documents

- `docs/guide/agents.md`, « Conversation de groupe » : qui répond, `@tous`, plusieurs puces, la
  ligne sous le message, le message entre personnes, et ce que fait un message pendant qu'une
  question attend.
- `docs/guide/rssi.md:32` et `docs/guide/administrateurs.md:613-618` (§7, §11).
- Le glossaire de l'interface, si un mot nouveau s'affiche (« puce » ne s'affiche pas).
- Le README des specs reçoit la ligne du tableau et celle de l'historique avec cette spec. Si Félix
  confirme l'étape v1, `docs/v1.md` reçoit une ligne, comme la spec 14.
- Chaque issue met à jour sa part du guide dans le même commit.

## Autres voies écartées

1. **Garder « tous répondent » par défaut et ajouter « un seul ».** Le défaut reste bruyant et
   coûteux, et c'est lui que la décision du 8 décembre change.
2. **Ne répondre qu'aux collègues IA nommés.** Simple et sans appel au modèle, mais seule, un
   message sans `@` resterait sans réponse : c'est un recul. La décision dit « les légitimes, ou
   ceux qu'on nomme ».
3. **Des règles fixes sans modèle** (le dernier collègue IA qui a répondu, des mots clés). Faciles à
   prévoir sur un sujet, fausses dès que la personne en change, et elles ne savent pas reconnaître
   un message entre personnes. La spec garde les seules règles sûres de l'accueil : un nom qui ouvre
   le message, et, en repli seule, l'unique collègue IA qui joint l'application nommée.
4. **Un chef d'équipe dans chaque groupe qui répartit.** La spec 16 a retiré le marqueur ; chaque
   message coûterait un tour complet de plus au lieu d'un appel court ; le chef d'équipe devrait
   être dans chaque groupe.
5. **Chaque collègue IA décide de se taire.** Tous tournent quand même, pour rien : N tours payés,
   N fois le temps, pour un message qui n'en demandait qu'un.
6. **Le navigateur appelle le routeur avant d'envoyer, comme à l'accueil**, et envoie la liste
   choisie. Le serveur seul doit décider qui répond : il tient le choix pour un message rejoué,
   envoyé pendant un tour ou, plus tard, arrivé par une messagerie, et il lit le fil au moment où le
   message sort de la file.
7. **Afficher la raison écrite par le modèle.** Elle est influencée par le fil du groupe, que tout
   membre écrit, et s'afficherait comme un texte d'Escouade. Les raisons fixes disent l'essentiel.
8. **Un réglage du groupe « tous répondent ».** Une notion de plus, qui se règle une fois et
   s'oublie ; `@tous` au message suffit (question 10).

## Risques et mesures

| Risque | Mesure |
|---|---|
| Le routeur choisit mal. | La ligne dit qui répond, et à la personne pourquoi ; `@Nom` reprend la main ; le registre compte les choix par défaut. Tests du serveur sur un appel au modèle injecté. |
| Le routeur tombe en panne sans que personne le voie. | Seule, un collègue IA répond quand même ; à plusieurs, la ligne dit qu'aucun ne répond. Le registre garde `unreachable`, que l'on peut compter. |
| Un message ou un nom de personne manipule le routeur. | Fil et noms passés comme données citées ; le serveur ne garde que des candidats, deux au plus ; le texte du modèle ne s'affiche jamais. Le pire est deux tours au lieu d'un. |
| Une personne se fait passer pour un collègue IA en prenant son nom. | Le rôle de chaque ligne vient du serveur, à part du nom ; l'écran garde la présentation d'une personne. Testé. |
| L'adresse électronique d'une personne part au modèle comme nom. | Un nom vide ou égal à l'adresse devient « Un membre ». Testé. |
| À plusieurs, un vrai message pour les collègues IA reste sans réponse. | La ligne le dit tout de suite et invite à écrire `@Nom`. Un silence se voit et ne coûte rien ; trente réponses de trop coûtent et noient. |
| Un `@Nom` mal tapé fait répondre un autre collègue IA que celui voulu. | Un `@Nom` qui ne désigne personne n'est jamais remplacé par le choix du routeur ; la ligne le dit. |
| L'attente avant la première réponse s'allonge. | Environ 20 secondes au pire, bien moins sur `ROUTER_MODEL` ; « Choix du collègue IA… » s'affiche pendant ce temps. |
| Le routeur coûte à chaque ligne échangée entre personnes. | Un appel court contre N tours complets aujourd'hui ; aucun appel au-delà du plafond de jetons de la personne, ni sans son droit « Utiliser les collègues IA ». |
| Le registre trace quand les personnes se parlent. | Pas de ligne quand le routeur juge qu'aucun collègue IA ne doit répondre ; le guide du RSSI le dit. |
| Un choix ou une raison révèle une source d'un autre service. | Les applications sont lues dans le service du groupe, passé explicitement (§9). Testé avec deux services. |
| Le routeur lit une réponse pas encore partagée. | Même filtre que le fil d'un collègue IA (`group.ts:1150-1158`). Testé. |
| Un nouvel essai refait le choix et change de collègue IA. | Le choix est gardé sur la ligne du message et relu. Testé. |
| Un collègue IA garde dans la mémoire de la personne qui écrit ce qu'un autre membre a dit. | C'est déjà possible aujourd'hui, sans le nom ; avec le nom, c'est attribuable à quelqu'un. Le fil reste un contenu tiers (`outside-content.ts:36-40`). L'issue 2 vérifie ce que fait l'outil de mémoire dans un tour de groupe, et le guide le dit. |
| La nouvelle consigne fait passer la parole à chaque réponse. | Elle ne l'invite que si la demande l'exige, et vers ceux qu'il a le droit de solliciter (§6). |
| Une issue touche une ligne qu'un banc de mutants cherche. | Voir le découpage : la PR qui la change met le banc à jour (`CLAUDE.md`). |

## Questions ouvertes

1. **Combien de collègues IA répondent à un message sans nom ?** Proposition : un en principe,
   deux au plus quand le message demande deux choses qui relèvent de deux collègues IA. Pas de
   réglage.
2. **Quand aucun ne répond-il ?** Proposition : seulement à plusieurs. Seule, au moins un répond,
   sauf pour une compétence que personne ne tient ou au-delà du plafond de jetons.
3. **Le repli quand le routeur échoue.** Proposition : seule, l'unique collègue IA qui joint
   l'application nommée, sinon le premier collègue IA du groupe ; à plusieurs, aucun ; la ligne le
   dit.
4. **Une confiance sous 0,6.** Proposition : seule, le meilleur candidat, « faute de mieux »
   (`unconfident`) ; à plusieurs, aucun, sans ligne au registre.
5. **Nommer tous.** Proposition : `@tous`, et « Tous les collègues IA » dans le sélecteur.
6. **Un nom sans `@`.** Proposition : un nom entier qui ouvre le message désigne, comme à l'accueil ;
   ailleurs, le routeur en juge.
7. **Ce que lit le routeur.** Proposition : le message, les 10 dernières lignes du groupe (500
   caractères chacune), les candidats, et à plusieurs le nom des membres, en données citées.
8. **La raison.** Proposition : des phrases fixes, choisies par le serveur ; la personne qui a écrit
   lit la raison, les autres lisent qui répond. La raison écrite par le modèle ne s'affiche jamais
   et ne va pas au registre en v1 ; elle pourrait y aller plus tard, comme donnée.
9. **L'appel du routeur compté au budget.** Proposition : non, comme à l'accueil ; mais pas d'appel
   au-delà du plafond de la personne, ni sans son droit « Utiliser les collègues IA ».
10. **Un réglage du groupe « tous répondent ».** Proposition : non ; `@tous` au message.
11. **Corriger un choix d'un clic** (« Demander à un autre »). Proposition : plus tard ; en v1, on
    écrit `@Nom`.
12. **Le nom des personnes dans le fil des collègues IA et sur l'écran.** Proposition : oui,
    `users.name` en donnée citée, à part du rôle ; « Un membre » quand il est vide ou égal à
    l'adresse.
13. **Le moment du choix.** Proposition : quand le tour sort de la file, pas à l'envoi.
14. **Palier et étape.** Proposition : palier C, étape v1, toutes les issues du découpage. Les
    groupes sont disponibles (`docs/guide/agents.md:1013`) ; chaque message sans nom y coûte
    aujourd'hui un tour par collègue IA, et, à plusieurs, une carte par réponse. Attendre le pilote
    garderait ce coût et ce bruit pour tous ceux qui s'en servent d'ici là.

## Terminé quand

1. Seule dans un groupe de trois collègues IA, un message sans nom ne fait répondre que le collègue
   IA que rend le routeur ; deux au plus quand il en rend davantage ; seuls des candidats. Testé
   sur le serveur, avec un appel au modèle injecté.
2. Chaque ligne du tableau de décision (§2) : le bon résultat, seule et à plusieurs, et la bonne
   ligne au registre, ou aucune. Testé.
3. Le routeur qui lève une erreur, rend une réponse illisible ou un identifiant hors de la liste :
   seule, le repli de §8 ; à plusieurs, aucun ; la ligne du message le dit. Testé pour chaque cas.
4. À plusieurs, un message que le routeur juge adressé aux personnes ne lance aucun tour et aucune
   carte, et n'écrit rien au registre ; sa ligne le dit. Testé.
5. Une puce, plusieurs puces, `@Nom`, `@tous`, un nom qui ouvre le message : ceux-là répondent, sans
   appel au routeur. Testé sur le serveur, et le champ du groupe garde plusieurs puces (test de
   composant).
6. Un `@Nom` qui ne désigne aucun collègue IA que la personne peut utiliser : sans autre nom, aucun
   collègue IA ne répond, sans appel au routeur, et la ligne le dit sans révéler un collègue IA
   qu'elle ne peut pas utiliser. Testé.
7. Pendant qu'une question attend : un message sans autre nom est la réponse ; un message qui nomme
   un autre collègue IA (puce, `@Nom`, `@tous`) part comme nouveau message, et la question attend
   encore. Test de composant.
8. Une compétence tapée en tête : seuls les collègues IA qui la tiennent pour la personne, ses
   compétences apprises comprises, sont candidats ; sans aucun, aucun ne répond et la ligne le dit.
   Testé.
9. Au-delà de son plafond de jetons, ou sans le droit « Utiliser les collègues IA », le message
   d'une personne ne déclenche ni appel au routeur ni tour, et sa ligne le lui dit. Une lecture du
   droit ou du plafond qui échoue refuse de même. Testé pour chacun des trois cas.
10. Un nouvel essai du tour ne refait pas l'appel au routeur et garde le même choix. Testé.
11. Le routeur ne lit ni la réponse en cours d'une autre personne, ni une application hors du
    service du groupe. Testé, avec deux services.
12. Chaque collègue IA choisi passe le contrôle du budget, et sa réponse la carte du partage privé :
    les tests existants passent, et un test le vérifie pour un collègue IA choisi par le routeur.
13. Aucun texte rendu par le modèle n'arrive à l'écran : un modèle injecté qui rend une raison
    marquée, et cette marque n'apparaît dans aucune réponse de `list()`. Testé.
14. La raison n'est rendue qu'à la personne qui a écrit ; les autres membres lisent qui répond.
    Testé (serveur et composant).
15. Le fil des collègues IA et ce que lit le routeur portent le rôle à part du nom. Une personne au
    nom d'un collègue IA est lue comme une personne ; un nom vide ou égal à l'adresse devient « Un
    membre » ; le nom est en donnée citée. Un test pour chaque cas. L'écran montre le nom.
16. Une ligne au registre par choix ou par échec, sans le texte du message ni la raison du modèle,
    montrée en français par l'écran du registre. Testé.
17. Le guide des agents, celui des administrateurs et celui du RSSI le disent, dans les commits de
    chaque issue.

## Découpage en issues

Toutes dans ce dépôt, lot : hors lot. Les noms nouveaux (`group.routed`, le champ `routing` de
`list()`, la clé du choix dans `details`, le champ de l'envoi qui porte plusieurs puces) sont des
propositions que l'issue confirme.

**Zone sensible.** Les issues 1 et 2 portent le label `zone-sensible` et ont une revue croisée :
elles ajoutent un appel au modèle à chaque message soumis au routeur, avec le fil du groupe, puis
avec le nom des membres (« tout nouvel appel vers l'extérieur », `CLAUDE.md`) ; elles changent quels
collègues IA tournent pour un message ; elles touchent au contrôle du budget. La spec 16 a marqué ses
issues pour la même raison (question 17). Le script de fusion ne reconnaît les zones qu'aux fichiers
(`scripts/equipe.ts:23-41`) : il ne les verra pas, et le label posé par l'autrice est le seul verrou.

**Bancs de mutants.** `mutants-jetons.ts` cherche le déclencheur du tour (`group.ts:1134-1135`),
`mutants-lecture-web.ts` l'import de `GROUP_TRANSCRIPT` (`group.ts:36`), `mutants-apprentissage.ts`
l'appel de `skillsFor` du routeur (`service.ts:427`). Une issue qui change l'une de ces lignes met
son banc à jour dans la même PR.

1. **Dans un groupe, le routeur choisit qui répond à un message sans nom.** Le serveur (§1 à §2, §4
   pour `@tous` et le `@Nom` hors de portée, §6 à §9, §11) : le routeur dans le groupe, un ou deux
   collègues IA, au moins un quand la personne est seule, le repli, le plafond et le droit
   « Utiliser les collègues IA » avant l'appel, la compétence tapée, le choix gardé sur la ligne du
   message, la consigne du tour, le registre. L'application (§5) : la
   ligne sous le message, les raisons fixes pour la seule personne qui a écrit, le texte d'accueil du
   groupe. Le guide des agents, des administrateurs et du RSSI. Palier C, étape v1, zone sensible :
   **oui**. Prérequis : aucun. Recoupe #425 (`group-chat.tsx`), la PR 676 (`sweep` dans
   `group.ts` : le routeur vient après son contrôle), les PR 712 et 716 (`audit-words-fr.ts`,
   `audit-cells.tsx`). Bancs : `mutants-jetons.ts`, `mutants-lecture-web.ts` et
   `mutants-apprentissage.ts`, si elle touche leurs lignes.
2. **À plusieurs, un message entre personnes ne fait répondre aucun collègue IA.** Le routeur peut
   rendre « aucun » à plusieurs, et le repli devient « aucun » (§2, §3, §8) ; le nom des personnes,
   à part du rôle et en donnée citée, dans le fil des collègues IA, dans ce que lit le routeur et sur
   l'écran ; l'outil de mémoire dans un tour de groupe vérifié. Le guide des agents et du RSSI.
   Palier C, étape v1, zone sensible : **oui**. Prérequis : issue 1. Bancs :
   `mutants-lecture-web.ts`, si elle touche l'import de `GROUP_TRANSCRIPT`.
3. **Nommer plusieurs collègues IA, ou tous, depuis le champ du groupe.** Plusieurs puces dans le
   champ d'un groupe, l'envoi qui porte leur liste, « Tous les collègues IA » dans le sélecteur, et le
   test de `group-chat.tsx:247` : un message qui nomme un autre collègue IA ne répond pas à la
   question qui attend (§1, §4). Le guide des agents. Palier C, étape v1. Prérequis : issue 1 (pour
   `@tous`). Recoupe la PR 723 (#427), qui touche `draft.ts` et `composer.tsx`. Zone sensible :
   non, tant qu'elle reste dans le champ, le choix du navigateur entre réponse et nouveau message, et
   un envoi dont le serveur vérifie chaque collègue IA comme il vérifie `agentId` aujourd'hui. Elle
   le deviendrait si elle touchait `server/src/approvals/` (la réponse à une question,
   `questions.ts`), ou si le serveur cessait de vérifier un collègue IA de la liste contre ceux que
   la personne peut utiliser.
