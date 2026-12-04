<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 01 · Une équipe de collègues IA : un chef d'équipe consulte des spécialistes

Statut : validée par Yacine le 4 décembre 2026, reprise le même jour selon la revue et les arbitrages
de Félix ([#68](https://github.com/wevalue-consulting/escouade/issues/68)), puis selon la seconde
revue. Étape : v1. Lot : hors lot.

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
- Un plafond de jetons par chaîne (voir « Ce qu'on ajoute », 5).

## Ce qui existe déjà

1. **Le sous-agent** (`run_subagent`, `server/src/agents/subagent.ts` et `shared/subagent.ts`). Un
   collègue IA confie une partie de son travail à une nouvelle exécution de lui-même : même personne,
   mêmes outils, mêmes règles d'action, dans un fil à part, sans la conversation. Il écrit la tâche
   (`task`) et la forme de réponse voulue (`answer`). L'appel attend la réponse, qui revient comme
   résultat d'outil. Plusieurs appels d'un même pas tournent en même temps, cinq au plus par tour
   (`SUBAGENTS_PER_ANSWER`). Un sous-agent tourne dans le tour de son parent, avec le délai de tout
   tour (`TURN_LIMITS.turnTimeoutMs`, cinq minutes, `toolkit/src/limits.ts`). Il n'attend jamais la
   personne : une action qui demande une validation l'arrête, la demande qu'il avait ouverte est
   retirée, et l'action est rendue au collègue qui l'a lancé (`handedBack`) pour qu'il la fasse
   lui-même dans la conversation, où la carte habituelle s'affiche. Un sous-agent n'a ni sous-agent
   ni passage de relais. L'interface dessine une carte repliable par appel, qui mène au fil du
   sous-agent ; ce fil ne se lit que par la personne pour qui il a tourné.
2. **Le passage de relais** (`message_bot`, `server/src/agents/handoff.ts`, `handoff-tool.ts`,
   `handoff-runner.ts`, `handoff-delivery.ts`). Un collègue en sollicite un autre avec une enveloppe
   en trois champs (`task`, `constraints`, `expecting`). Il faut un droit `bot`, accordé par un
   administrateur et relu à chaque saut. Deux plafonds, `BOT_HANDOFF_MAX_DEPTH` (défaut 1) et
   `BOT_HANDOFF_MAX_PER_RUN` (défaut 3), refusent au lieu de tronquer. La livraison passe par une file
   durable qui survit au redémarrage d'un serveur, avec une assertion signée qui dit qui demande pour
   qui (`handoff-signing.ts`). La réponse du collègue sollicité est écrite dans la conversation de
   celui qui a demandé, sous le nom du collègue sollicité (`answerIn`) ; aucun tour du demandeur ne la
   reprend ensuite. Chaque saut est écrit au registre, et un refus revient comme une phrase que le
   collègue peut dire.
3. **L'écran des droits `bot`** (`app/src/components/agents/handoff-panel.tsx`) : sur la page d'un
   collègue IA, la section « Collègues IA qu'il peut solliciter », avec un interrupteur par collègue.
4. **Le classement des outils** (`classifyTool`, `server/src/plugins/catalogue.ts`) dit si un outil
   d'application lit ou écrit ; dans le doute, c'est une écriture, et tout outil d'un serveur ajouté
   par adresse est une écriture. Un point de suivi (check-in) ne se voit déjà proposer que des
   lectures (`server/src/proactive/scope.ts`), vérifiées encore à la porte de chaque appel
   (`server/src/plugins/plugin-store/calls.ts`).
5. **Les conversations de groupe** (`server/src/channels/group.ts`) : plusieurs collègues IA dans un
   canal, qui se répondent dans les mêmes droits et plafonds.
6. **Le lien entre exécutions** n'existe que dans la télémétrie produit (`parentRunId`, `rootTaskId`,
   `server/src/telemetry/product-boundaries.ts`). Elle est coupée dans le fork, et `lineageOf` rend
   alors un objet vide. Le registre (`audit_events`) ne relie pas les exécutions entre elles.
7. **Le paquet de l'instance** (`server/src/tenant-package.ts`, `examples/service-public` par
   défaut) décrit des collègues et des compétences, et n'accorde que des droits de compétence. Son
   Assistant général (`tete-06`, qui porte un béret) est généraliste et a la compétence
   `bot-creator`.

Ce qui manque : un collègue IA ne peut pas interroger un autre collègue et reprendre sa réponse dans
le même tour ; rien ne distingue un chef d'équipe ; le registre ne sait pas regrouper ce qu'une même
demande a déclenché ; le paquet ne sait pas livrer une équipe.

## Ce qu'on ajoute

### 1. Le chef d'équipe et son équipe

- Un collègue IA peut être marqué chef d'équipe sur sa page. Seul un chef d'équipe consulte : le
  marqueur est une autorisation, pas un habillage. Son équipe est la liste de ses droits `bot`, gérés
  dans la section existante de `handoff-panel.tsx`, qui s'intitule « Son équipe » quand le collègue
  est chef d'équipe. Il n'y a pas de second mécanisme de droits : un droit `bot` permet le passage de
  relais à tout collègue, et la consultation au seul chef d'équipe. L'écran le dit.
- Le marqueur donne aussi des consignes par défaut tournées vers la coordination (découper la
  demande, consulter, vérifier les réponses, synthétiser, dire ce qui manque), et le béret de son
  avatar (spec 07). Il ne retire aucun outil ; l'administrateur choisit de ne pas lui en donner.
- Le format du paquet s'étend pour porter le marqueur et les droits `bot` entre collègues du même
  paquet. Le paquet par défaut livre alors un collègue « Chef d'équipe », sans outil d'écriture ni
  `bot-creator`, avec pour équipe les spécialistes du paquet. L'Assistant général reste ce qu'il est.

### 2. Consulter un collègue de l'équipe

- `run_subagent` prend un paramètre facultatif : le collègue à consulter. Sans lui, rien ne change.
  Avec lui, l'exécution lancée est celle du collègue nommé, pas une copie du demandeur.
- Le demandeur doit être chef d'équipe, et le collègue nommé faire partie de son équipe. Le marqueur
  et le droit `bot` sont relus à chaque appel, comme pour un passage de relais. Sinon l'appel est
  refusé par une phrase que le chef d'équipe peut dire.
- Le spécialiste agit pour la même personne, avec ses propres consignes et applications connectées,
  dans les limites de la lecture seule (3). Il ne reçoit ni les outils ni les droits du chef
  d'équipe.
- Il reçoit la tâche et la forme de réponse que le chef d'équipe écrit, rien de la conversation.
  C'est donc le chef d'équipe qui choisit le contexte utile, en l'écrivant dans la tâche.
- La réponse revient au chef d'équipe comme résultat d'outil, dans le même tour, avec le nom du
  spécialiste. Le chef d'équipe la vérifie, la reprend et dit ce qui manque.
- Plusieurs consultations d'un même pas tournent en même temps. Le plafond est celui de
  `run_subagent` : cinq par tour, sous-agents et consultations confondus.
- Un spécialiste consulté n'a ni sous-agent ni passage de relais : il ne consulte personne. Cela tient
  à la façon dont un sous-agent est construit, pas à un plafond de profondeur.
- **Délai.** Une consultation tourne dans le tour du chef d'équipe, qui a lui-même le délai de tout
  tour. Elle s'arrête donc avant lui, en lui laissant le temps de répondre : par défaut, une minute
  avant la fin du tour du chef. Une consultation arrêtée est rendue en échec, et le chef d'équipe le
  dit dans le même tour.
- **Redémarrage.** Un redémarrage du serveur coupe le tour du chef d'équipe et ses consultations,
  comme il coupe aujourd'hui tout tour en cours : l'agent voit la réponse s'interrompre et relance sa
  demande. Rien n'a été écrit, puisque les spécialistes ne font que lire. L'arbitrage de #68 disait
  « l'appel échoue et le chef le dit » ; ce n'est pas possible, le chef d'équipe s'arrêtant avec ses
  consultations. Ce point est à confirmer par Félix dans l'issue de la consultation.

### 3. En lecture seule en v1

- Un spécialiste consulté ne se voit proposer que des lectures : les outils de ses applications que
  `classifyTool` classe en lecture, et aucun outil intégré qui écrit, envoie, programme ou crée (ni
  ordinateur du collègue IA, ni mémoire, ni routine, ni création de collègue). C'est une liste
  blanche, comme pour un point de suivi, et elle est vérifiée encore à la porte de chaque appel. Une
  écriture que ses règles d'action autorisent sans demander, ou après « Toujours ici », n'est pas
  proposée non plus pendant une consultation.
- Si une lecture demande une validation, le spécialiste s'arrête comme tout sous-agent, et la demande
  qu'il avait ouverte est retirée : l'agent n'est pas sollicité deux fois.
- Le spécialiste peut proposer une écriture dans sa réponse : quelle action, sur quoi, pourquoi. Le
  chef d'équipe la rend à l'agent comme une proposition, jamais comme une action faite.
- **Faire faire l'écriture.** La carte de consultation porte un bouton « Demander à
  <spécialiste> ». Il ouvre la conversation de l'agent avec ce collègue, celle qu'il a avec tout
  collègue IA qu'il peut utiliser, avec la proposition écrite dans la zone de saisie. Rien n'est
  envoyé tant que l'agent ne l'a pas relue et envoyée. Le spécialiste y agit avec tous ses outils et
  ses règles d'action, et la carte de validation habituelle s'y affiche. Si l'agent ne peut pas
  utiliser ce collègue, le bouton n'apparaît pas et la carte dit de s'adresser à un administrateur.
- Les écritures d'un spécialiste consulté, avec sa carte dans la conversation de l'agent, viennent
  plus tard (Découpage, issue 5). Il faudra alors trancher la portée de « Pour cette conversation »
  sur une chaîne, l'attente de la personne pendant qu'une consultation attend elle-même sa
  validation, et une validation qui ne vaut que pour la consultation qui l'a demandée.

### 4. Ce que voit l'agent

- La carte existante de `run_subagent` montre, pour une consultation : le nom et l'avatar du
  spécialiste, la tâche envoyée, l'état (en cours, rendue, arrêtée avant une lecture à valider, en
  échec) et la réponse. Elle mène au fil du spécialiste, en lecture, et porte le bouton du point 3.
- Pendant le travail, le message d'attente nomme les spécialistes : « Consulte Subventions et
  Juridique… ».
- Le fil d'un spécialiste se lit comme celui d'un sous-agent aujourd'hui : par la personne pour qui
  il a tourné, et par elle seule, y compris dans un canal de groupe. Il est gardé et supprimé avec la
  conversation d'où part la consultation.

### 5. Chaîne, registre et coût

- Chaque demande de l'agent ouvre une chaîne. Son identifiant est créé à l'admission du tour de
  l'agent (`server/src/agents/turn-admission.ts`), sans rien demander à la télémétrie produit. Il
  suit les consultations et les sous-agents par leur parent, et les passages de relais par leur
  assertion signée. Les autres sources de tour (routines, points de suivi, tâches, groupes) ouvrent
  chacune leur chaîne.
- Il est écrit dans chaque entrée du registre que la chaîne produit. Filtrer le registre par chaîne
  demande une colonne indexée dans `audit_events`, donc une migration (`server/drizzle/`, zone
  sensible, une migration à la fois).
- Le registre d'audit filtre par chaîne : une seule vue montre les consultations, relais, actions et
  validations d'une demande.
- Le coût en jetons d'une chaîne, total et par collègue IA, se lit sur la conversation de l'agent. Il
  vient du compteur de [#69](https://github.com/wevalue-consulting/escouade/issues/69). Un plafond
  de jetons par chaîne n'est pas dans la v1 : il viendra après #69, et devra être contrôlé à chaque
  pas, puisqu'un seul tour peut lancer cinq consultations.

## Autres voies écartées

1. **Un passage de relais suivi d'un tour de reprise du chef d'équipe**, sur le modèle des suivis
   (`wake-up.ts`). Il survivrait à un redémarrage. Mais il faut une machine à états : attendre
   plusieurs réponses, un délai qui démarre quelque part, une réponse arrivée après le délai, un
   plafond qui ne repart pas à zéro à la reprise, une livraison en série par serveur, le verrou de la
   conversation de l'agent. Écartée par l'arbitrage de Félix
   ([#68](https://github.com/wevalue-consulting/escouade/issues/68)) : beaucoup de code pour un cas
   rare, le redémarrage pendant une consultation de quelques minutes. À reprendre si des
   consultations de plusieurs heures deviennent courantes.
2. **Un outil « consulter » à côté de `run_subagent`**, comme le prévoyait la première version de
   cette spec. Il reprendrait la concurrence, le plafond, la carte et le retrait des validations de
   `run_subagent`. Écartée : un paramètre sur l'outil existant suffit.
3. **L'enveloppe en trois champs du passage de relais** pour la consultation. Écartée : `task` et
   `answer` couvrent `task` et `expecting`, et les bornes s'écrivent dans la tâche. Garder un seul
   format d'appel pour les sous-agents évite deux façons de dire la même chose au modèle.
4. **Garder tous les outils du spécialiste et compter sur l'arrêt avant une validation.** Écartée :
   une écriture que les règles d'action autorisent sans demander ne s'arrête pas, et la consultation
   ne serait pas en lecture seule.
5. **Des écritures dès la v1, avec la carte dans la conversation de l'agent.** Écartée par
   l'arbitrage de Félix (#68) : cela renverse la règle « un sous-agent n'attend jamais la personne »,
   demande une portée de validation propre à une chaîne, et laisse un spécialiste qui a lu un contenu
   piégé pousser une écriture via le chef d'équipe.
6. **Prendre l'identifiant de chaîne dans la télémétrie produit** (`rootTaskId`). Écartée : elle est
   coupée dans le fork, et le registre ne doit pas dépendre d'un réglage de télémétrie.
7. **Faire de l'Assistant général le chef d'équipe du paquet par défaut.** Écartée : il est
   généraliste et crée des collègues (`bot-creator`), ce que le Pourquoi et les non-objectifs
   écartent.
8. **Un seul collègue IA avec tous les outils.** C'est le problème de départ.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Un spécialiste lit un contenu piégé (document, page web) qui oriente sa réponse, et le chef d'équipe la reprend. | Lecture seule par liste blanche d'outils. Les consignes du chef d'équipe traitent une réponse de spécialiste comme une donnée, pas comme une consigne. Toute écriture repasse par l'agent, qui relit et envoie lui-même la demande, puis par la carte de validation. |
| Un chef d'équipe obtient par un spécialiste ce qu'il n'a pas le droit de faire. | Le spécialiste n'agit qu'avec ses propres droits, pour la même personne, et en lecture seule. Le marqueur et le droit `bot` sont relus à chaque appel. |
| Un collègue non prévu pour cela consulte, parce qu'il a un droit `bot` pour le relais. | Seul un chef d'équipe consulte ; l'écran des droits le dit. |
| Le coût : jusqu'à cinq consultations par tour, chacune un tour de modèle complet. | Plafond existant de `run_subagent`. Compteur et budget par personne de #69. Coût par chaîne visible par l'agent. |
| Une consultation lente bloque le tour du chef d'équipe, ou le tour du chef s'arrête avant d'avoir pu le dire. | Chaque consultation s'arrête avant la fin du tour du chef, qui a le temps de dire l'échec. |
| Un redémarrage coupe une demande en cours. | Comme tout tour aujourd'hui : l'agent relance sa demande. Rien n'est écrit pendant une consultation. Accepté en v1. |
| La charge d'un serveur : des tours de modèle en parallèle pour une seule demande. | Bornée par le plafond de cinq par tour. À mesurer sur l'instance WeValue avant le pilote. |
| La migration du registre, sur la plus grosse table du déploiement. | Revue de zone sensible ; colonne facultative, écrite pour les nouvelles entrées seulement. |

## Questions ouvertes

1. Le chef d'équipe lit-il les documents que les spécialistes ont lus, ou seulement leurs réponses ?
   Proposition : seulement les réponses ; le spécialiste cite ses sources (titre et lien).
2. Un même modèle pour toute l'équipe, ou un modèle par collègue IA ? Proposition : un modèle par
   collègue, ce qui est déjà possible, avec un modèle plus fort pour le chef d'équipe ; la grille de
   la spec 06 guidera le choix.
3. L'étude des fonctionnalités ([#62](https://github.com/wevalue-consulting/escouade/pull/62),
   idée 4) propose un « espace de mission » : des membres, des collègues IA et des consignes réunis
   autour d'un dossier. L'équipe porte-t-elle la mission, ou l'inverse ? Proposition : l'équipe d'un
   chef d'équipe ne dépend pas d'une mission ; une mission pourra désigner un chef d'équipe et son
   équipe quand elle existera.

## Terminé quand

- Un chef d'équipe consulte trois spécialistes dans un même pas, reçoit leurs trois réponses dans le
  même tour et rend une synthèse, dans un test d'intégration avec un modèle simulé.
- Un collègue IA qui n'est pas chef d'équipe, ou qui n'a pas le droit `bot` sur un autre, ne peut pas
  le consulter : l'appel est refusé par une phrase, test à l'appui.
- Un spécialiste consulté ne se voit proposer aucun outil d'écriture, même un outil que ses règles
  d'action autorisent sans demander, et un appel forcé est refusé à la porte, test à l'appui.
- Une consultation qui dépasse son délai est rendue en échec, et le chef d'équipe le dit dans le même
  tour, test à l'appui.
- La carte d'une consultation montre le nom, l'avatar, la tâche, l'état et la réponse du spécialiste,
  mène à son fil, et son bouton ouvre la conversation avec le spécialiste, la proposition écrite et
  non envoyée.
- Le paquet par défaut livre un chef d'équipe et son équipe, test à l'appui.
- Le registre, filtré par une chaîne, montre les consultations, relais et actions d'une demande, que
  la télémétrie produit soit coupée ou non, test à l'appui.
- Pages du guide `docs/guide/agents.md` (ce que voit l'agent) et `docs/guide/administrateurs.md`
  (créer une équipe) à jour.

## Découpage en issues

Prérequis : [#69](https://github.com/wevalue-consulting/escouade/issues/69), compteur de jetons, pour
le coût par chaîne.

1. Format du paquet : marqueur chef d'équipe et droits `bot` entre collègues du paquet ; chef
   d'équipe dans le paquet par défaut (v1).
2. Chef d'équipe : marqueur, consignes par défaut, équipe sur l'écran des droits `bot` (v1).
3. Consulter un collègue de l'équipe : `run_subagent` vers un collègue autorisé, liste blanche de
   lectures, délai, carte au nom du spécialiste et bouton « Demander à » (v1). Confirmer avec Félix
   le comportement au redémarrage.
4. Chaîne : identifiant créé à l'admission, migration du registre, registre filtré par chaîne, coût
   par chaîne avec #69 (v1, zone sensible, migration).
5. Écritures d'un spécialiste consulté, carte dans la conversation de l'agent (plus tard).
