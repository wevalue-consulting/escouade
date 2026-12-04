<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 01 · Une équipe de collègues IA : un chef d'équipe consulte des spécialistes

Statut : validée par Yacine le 4 décembre 2026, reprise le même jour selon la revue et les arbitrages
de Félix ([#68](https://github.com/wevalue-consulting/escouade/issues/68)). Étape : v1. Lot : hors lot.

## Pourquoi

Un collègue IA chargé de tout finit par en oublier une partie : ses consignes s'allongent, ses outils
se multiplient et le modèle choisit mal parmi eux. On préfère des collègues courts, chacun avec un
rôle, quelques outils et des consignes brèves. Il faut alors qu'un collègue puisse en interroger un
autre et reprendre la réponse dans la sienne, sans que l'agent fasse lui-même l'aller-retour.

Exemple : l'agent demande un point sur un dossier de subvention. Le chef d'équipe interroge
« Subventions », qui lit le tableau de suivi dans Grist, et « Juridique », qui lit les textes, puis
rédige une synthèse.

## Objectifs et non-objectifs

Objectifs :

- Un collègue IA marqué chef d'équipe interroge les collègues de son équipe et reçoit leurs réponses
  dans le même tour, pour les vérifier et en faire une synthèse.
- L'agent voit qui a été interrogé, pour quoi, et ce qui est revenu.
- Le registre retrouve tout ce qu'une demande de l'agent a déclenché.

Non-objectifs en v1 :

- Un spécialiste consulté qui écrit, envoie ou supprime : la consultation est en lecture seule
  (« Ce qu'on ajoute », 3).
- Une consultation qui survit à un redémarrage du serveur.
- Un spécialiste qui consulte à son tour un autre collègue.
- Des spécialistes qui discutent entre eux sans chef d'équipe, hors des conversations de groupe qui
  existent déjà.
- Un chef d'équipe qui crée lui-même de nouveaux collègues IA.
- Des collègues IA sur des instances différentes.

## Ce qui existe déjà

1. **Le sous-agent** (`run_subagent`, `server/src/agents/subagent.ts` et `shared/subagent.ts`). Un
   collègue IA confie une partie de son travail à une nouvelle exécution de lui-même : même personne,
   mêmes outils, mêmes règles d'action, dans un fil à part, sans la conversation. Il écrit la tâche
   (`task`) et la forme de réponse voulue (`answer`). L'appel attend la réponse, qui revient comme
   résultat d'outil. Plusieurs appels d'un même pas tournent en même temps, cinq au plus par réponse
   (`SUBAGENTS_PER_ANSWER`). Un sous-agent n'attend jamais la personne : une action qui demande une
   validation l'arrête, la demande qu'il avait ouverte est retirée, et l'action est rendue au collègue
   qui l'a lancé pour qu'il la fasse lui-même dans la conversation, où la carte habituelle s'affiche.
   Un sous-agent n'a ni sous-agent ni passage de relais. L'interface dessine une carte repliable par
   appel, qui mène au fil du sous-agent ; ce fil ne se lit que par la personne pour qui il a tourné.
2. **Le passage de relais** (`message_bot`, `server/src/agents/handoff.ts`, `handoff-runner.ts`,
   `handoff-delivery.ts`). Un collègue en sollicite un autre avec une enveloppe en trois champs
   (`task`, `constraints`, `expecting`). Il faut un droit `bot`, accordé par un administrateur et
   relu à chaque saut. Deux plafonds, `BOT_HANDOFF_MAX_DEPTH` (défaut 1) et `BOT_HANDOFF_MAX_PER_RUN`
   (défaut 3), refusent au lieu de tronquer. La livraison passe par une file durable qui survit au
   redémarrage d'un serveur. La réponse du collègue sollicité est écrite dans la conversation de celui
   qui a demandé, sous le nom du collègue sollicité (`answerIn`) ; aucun tour du demandeur ne la
   reprend ensuite. Chaque saut est écrit au registre, et un refus revient comme une phrase que le
   collègue peut dire.
3. **L'écran des droits `bot`** (`app/src/components/agents/handoff-panel.tsx`) : sur la page d'un
   collègue IA, la section « Collègues IA qu'il peut solliciter », avec un interrupteur par collègue.
4. **Les conversations de groupe** (`server/src/channels/group.ts`) : plusieurs collègues IA dans un
   canal, qui se répondent dans les mêmes droits et plafonds.
5. **Le lien entre exécutions** : un sous-agent garde dans sa télémétrie l'exécution qui l'a lancé
   (`parentRunId`) et la tâche racine (`rootTaskId`).
6. **Le béret** : deux des 24 têtes de `app/src/components/agents/colleague-face.tsx` le portent,
   dont `tete-06`, celle de l'Assistant général du paquet par défaut (`examples/service-public`).

Ce qui manque : un collègue IA ne peut pas interroger un autre collègue et reprendre sa réponse dans
le même tour ; rien ne distingue un chef d'équipe ; le registre ne sait pas regrouper ce qu'une même
demande a déclenché.

## Ce qu'on ajoute

### 1. Le chef d'équipe et son équipe

- Un collègue IA peut être marqué chef d'équipe sur sa page. Son équipe est la liste de ses droits
  `bot`, gérés dans la section existante de `handoff-panel.tsx`, qui s'intitule « Son équipe » quand
  le collègue est chef d'équipe. Il n'y a pas de second mécanisme de droits.
- Le marqueur change deux choses : des consignes par défaut tournées vers la coordination (découper
  la demande, consulter, vérifier les réponses, synthétiser, dire ce qui manque), et le béret de son
  avatar (spec 07). Il ne retire aucun outil ; l'administrateur choisit de ne pas lui en donner.
- Le paquet par défaut livre un chef d'équipe : l'Assistant général, qui porte déjà le béret.

### 2. Consulter un collègue de l'équipe

- `run_subagent` prend un paramètre facultatif : le collègue à consulter. Sans lui, rien ne change.
  Avec lui, l'exécution lancée est celle du collègue nommé, pas une copie du demandeur.
- Le collègue nommé doit faire partie de l'équipe. Le droit `bot` est relu à chaque appel, comme
  pour un passage de relais. Sinon l'appel est refusé par une phrase que le chef d'équipe peut dire.
- Le spécialiste agit pour la même personne, avec ses propres outils, règles d'action, consignes et
  applications connectées. Il ne reçoit ni les outils ni les droits du chef d'équipe.
- Il reçoit la tâche et la forme de réponse que le chef d'équipe écrit, rien de la conversation.
  C'est donc le chef d'équipe qui choisit le contexte utile, en l'écrivant dans la tâche.
- La réponse revient au chef d'équipe comme résultat d'outil, dans le même tour, avec le nom du
  spécialiste. Le chef d'équipe la vérifie, la reprend et dit ce qui manque.
- Plusieurs consultations d'un même pas tournent en même temps. Le plafond est celui de
  `run_subagent` : cinq par réponse, sous-agents et consultations confondus.
- Un spécialiste consulté n'a ni sous-agent ni passage de relais : il ne consulte personne. Cela tient
  à la façon dont un sous-agent est construit, pas à un plafond de profondeur.
- Une consultation a un délai, réglable par le déploiement, de cinq minutes par défaut. Au-delà, elle
  est arrêtée et rendue en échec ; le chef d'équipe le dit.
- Si le serveur redémarre pendant une consultation, l'appel échoue et le chef d'équipe le dit à
  l'agent. Il n'y a pas de reprise.

### 3. En lecture seule en v1

- Un spécialiste consulté ne fait aucune action qui demande une validation. Il s'arrête, comme tout
  sous-agent, et la demande qu'il avait ouverte est retirée : l'agent n'est pas sollicité deux fois.
- Le chef d'équipe n'a en général pas l'outil du spécialiste, il ne peut donc pas faire l'action à sa
  place. Il rend à l'agent la proposition : quel spécialiste, quelle action, sur quoi, pourquoi.
- L'agent la fait faire en ouvrant la conversation du spécialiste depuis la carte de consultation,
  avec la demande déjà écrite. La carte de validation habituelle s'y affiche.
- Les écritures d'un spécialiste consulté, avec sa carte dans la conversation de l'agent, viennent
  plus tard (Découpage, issue 4). Il faudra alors trancher : la portée de « Pour cette conversation »
  sur une chaîne, une attente de la personne pendant une consultation qui attend elle-même, et une
  validation qui ne vaut que pour la consultation qui l'a demandée.

### 4. Ce que voit l'agent

- La carte existante de `run_subagent` montre, pour une consultation : le nom et l'avatar du
  spécialiste, la tâche envoyée, l'état (en cours, rendue, arrêtée avant une action à valider, en
  échec) et la réponse. Elle mène au fil du spécialiste, en lecture.
- Pendant le travail, le message d'attente nomme les spécialistes : « Consulte Subventions et
  Juridique… ».
- Le fil d'un spécialiste se lit comme celui d'un sous-agent aujourd'hui : par la personne pour qui
  il a tourné, et par elle seule, y compris dans un canal de groupe. Il est gardé et supprimé avec la
  conversation d'où part la consultation.

### 5. Chaîne, registre et coût

- Chaque demande de l'agent ouvre une chaîne, identifiée par la tâche racine de l'exécution de
  départ. Cet identifiant suit les consultations et les passages de relais : il est porté par
  l'assertion signée qui accompagne une exécution, et écrit dans chaque entrée du registre.
- Le registre d'audit filtre par chaîne : une seule vue montre les consultations, relais, actions et
  validations d'une demande.
- Le coût en jetons d'une chaîne, total et par collègue IA, se lit sur la conversation de l'agent. Il
  vient du compteur de [#69](https://github.com/wevalue-consulting/escouade/issues/69). Un plafond
  de jetons par chaîne ne viendra qu'avec ce compteur, contrôlé avant le tour suivant.

## Autres voies écartées

1. **Un passage de relais suivi d'un tour de reprise du chef d'équipe**, sur le modèle des suivis
   (`wake-up.ts`). Il survivrait à un redémarrage. Mais il faut une machine à états : attendre
   plusieurs réponses, un délai qui démarre quelque part, une réponse arrivée après le délai, un
   plafond qui ne repart pas à zéro à la reprise, une livraison en série par serveur, le verrou de la
   conversation de l'agent. Écartée pour la v1 : beaucoup de code pour un cas rare, le redémarrage
   pendant une consultation de quelques minutes. À reprendre si des consultations de plusieurs heures
   deviennent courantes.
2. **Un outil « consulter » à côté de `run_subagent`**, comme le prévoyait la première version de
   cette spec. Il reprendrait la concurrence, le plafond, la carte et le retrait des validations de
   `run_subagent`. Écartée : un paramètre sur l'outil existant suffit.
3. **L'enveloppe en trois champs du passage de relais** pour la consultation. Écartée : `task` et
   `answer` couvrent `task` et `expecting`, et les bornes s'écrivent dans la tâche. Garder un seul
   format d'appel pour les sous-agents évite deux façons de dire la même chose au modèle.
4. **Des écritures dès la v1, avec la carte dans la conversation de l'agent.** Écartée pour la v1 :
   cela renverse la règle « un sous-agent n'attend jamais la personne », demande une portée de
   validation propre à une chaîne, et laisse un spécialiste qui a lu un contenu piégé pousser une
   écriture via le chef d'équipe.
5. **Un seul collègue IA avec tous les outils.** C'est le problème de départ.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Un spécialiste lit un contenu piégé (document, page web) qui oriente sa réponse, et le chef d'équipe la reprend. | Lecture seule en v1. Les consignes du chef d'équipe traitent une réponse de spécialiste comme une donnée, pas comme une consigne. Toute écriture repasse par l'agent et sa carte de validation. |
| Un chef d'équipe obtient par un spécialiste ce qu'il n'a pas le droit de faire. | Le spécialiste n'agit qu'avec ses propres droits, pour la même personne, et en lecture seule. Le droit `bot` est relu à chaque appel. |
| Le coût : jusqu'à cinq consultations par réponse, chacune un tour de modèle complet. | Plafond existant de `run_subagent`. Compteur et budget par personne de #69. Coût par chaîne visible par l'agent. |
| Une consultation lente bloque le tour du chef d'équipe. | Délai par consultation ; au-delà, échec dit à l'agent. |
| Un redémarrage perd les consultations en cours. | L'appel échoue et le chef d'équipe le dit ; l'agent relance sa demande. Accepté en v1. |
| La charge d'un serveur : des tours de modèle en parallèle pour une seule demande. | Bornée par le plafond de cinq par réponse. À mesurer sur l'instance WeValue avant le pilote. |

## Questions ouvertes

1. Le chef d'équipe lit-il les documents que les spécialistes ont lus, ou seulement leurs réponses ?
   Proposition : seulement les réponses ; le spécialiste cite ses sources (titre et lien).
2. Un même modèle pour toute l'équipe, ou un modèle par collègue IA ? Proposition : un modèle par
   collègue, ce qui est déjà possible, avec un modèle plus fort pour le chef d'équipe ; la grille de
   la spec 06 guidera le choix.
3. L'espace de mission de l'étude des fonctionnalités
   ([#62](https://github.com/wevalue-consulting/escouade/pull/62), idée 4) réunit des membres, des
   collègues IA et des consignes. Lequel porte l'autre ? Proposition : l'équipe d'un chef d'équipe ne
   dépend pas d'une mission ; une mission pourra désigner un chef d'équipe et son équipe quand elle
   existera.

## Terminé quand

- Un chef d'équipe consulte trois spécialistes dans un même pas, reçoit leurs trois réponses dans le
  même tour et rend une synthèse, dans un test d'intégration avec un modèle simulé.
- Un collègue IA qui n'a pas le droit `bot` sur un autre ne peut pas le consulter : l'appel est
  refusé par une phrase, test à l'appui.
- Un spécialiste consulté qui tente une écriture s'arrête sans rien écrire, sa demande de validation
  est retirée, et le chef d'équipe dit à l'agent ce qui était proposé, test à l'appui.
- Une consultation qui dépasse son délai, ou que coupe un redémarrage, est rendue en échec, et le chef
  d'équipe le dit, test à l'appui.
- La carte d'une consultation montre le nom, l'avatar, la tâche, l'état et la réponse du spécialiste,
  et mène à son fil.
- Le registre, filtré par une chaîne, montre les consultations, relais et actions d'une demande.
- Pages du guide `docs/guide/agents.md` (ce que voit l'agent) et `docs/guide/administrateurs.md`
  (créer une équipe) à jour.

## Découpage en issues

Prérequis : [#69](https://github.com/wevalue-consulting/escouade/issues/69), compteur de jetons, pour
le coût par chaîne.

1. Chef d'équipe : marqueur, consignes par défaut, équipe sur l'écran des droits `bot` (v1).
2. Consulter un collègue de l'équipe : `run_subagent` vers un collègue autorisé, en lecture seule,
   carte au nom du spécialiste (v1).
3. Chaîne : identifiant, registre filtré par chaîne, coût par chaîne avec #69 (v1).
4. Écritures d'un spécialiste consulté, carte dans la conversation de l'agent (plus tard).
