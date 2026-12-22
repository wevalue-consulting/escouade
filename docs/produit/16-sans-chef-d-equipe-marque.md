<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 16 · Des collègues IA qui se consultent, sans chef d'équipe marqué

Statut : en revue. Écrite le 7 décembre 2026
([#554](https://github.com/wevalue-consulting/escouade/issues/554)). Yacine, mainteneur, trouve le
marqueur de chef d'équipe difficile à gérer et mal compris, et constate qu'ailleurs des agents se
parlent entre eux sans rôle désigné. Il décide le même jour : retirer le marqueur, autoriser la
consultation par le seul droit `bot`, garder un collègue IA « Chef d'équipe » ordinaire, et faire
passer ces issues en premier pour sortir le marqueur du code vite. Il avait aussi demandé de passer
le plafond de profondeur à 2 ; il le garde à 1 le même jour (question 4). Il confie les questions 6
à 17 à la session qui a écrit la spec, avec deux repères : ce qui est simple pour la personne, et
Grok Bot, où les collègues IA se parlent sans rôle désigné. Décisions de Yacine, confirmées le 7 décembre 2026 par
Félix : une décision produit de Yacine seul n'est pas appliquée d'office
(règle de pilotage de l'équipe, hors de ce dépôt). Les références au code sont relues sur `main` au
commit `df46afb`.

Décision D12 (14 décembre 2026, Yacine, confirmée par Félix ;
[#1346](https://github.com/wevalue-consulting/escouade/issues/1346)) : écart avec les questions 3 et
12. Le paquet par défaut ne garde plus de collègue « Chef d'équipe » : l'Assistant général vient en
tête, c'est lui que l'accueil ouvre, et c'est lui qui a les droits `bot` (Courrier, Subventions,
Veille, Accueil, Documentation). Une instance qui avait `chef-equipe` le garde au redéploiement, avec
ses sujets ; le paquet lui reprend ses droits. Le reste de la spec vaut toujours : la consultation
par le seul droit `bot`, sans marqueur.

Étape (questions 1 à 5) : v1, en tête de la liste. Lot : hors lot.

## Pourquoi

Le marqueur de chef d'équipe (spec 01) distingue le collègue IA qui coordonne. En pratique :

- il se gère à deux endroits, le paquet et l'écran, sous une règle (« le paquet l'emporte sur ce
  qu'il déclare, l'écran ajoute ») qui donne trois cas à l'écran : marqué à l'écran, « Vient du
  paquet », marqué à l'écran puis déclaré par le paquet (`server/src/agents/team-lead.ts:10-31`) ;
- il n'autorise qu'une chose : consulter un collègue dans le même tour
  (`server/src/agents/equipe.ts:400-401`). Le reste est de l'habillage : la pastille du béret, le
  titre « Son équipe », le chef d'équipe en tête de l'accueil ;
- les collègues IA se parlent déjà sans lui, par le passage de relais et par `@Nom` dans une
  conversation de groupe, sous le même droit `bot` (`server/src/channels/group.ts:15-19`). Une
  personne comprend « qui peut solliciter qui » ; elle ne comprend pas pourquoi un seul collègue
  peut consulter les autres.

Ce que cherchait la spec 01 reste : des collègues IA au périmètre étroit, et un collègue qui
répartit une demande, consulte et fait la synthèse. Seul le marqueur part. Le pari de la spec 01,
mesuré par #138, ne change pas : le collègue « Chef d'équipe » du paquet par défaut consulte
toujours les quatre spécialistes.

Le plafond de profondeur reste à 1 : un collègue IA à qui l'on passe la parole ne la passe pas plus
loin. En regardant ce qu'il faudrait pour le monter, on a trouvé un trou dans le budget de jetons,
qui existe déjà à 1 : un tour de groupe lancé par `@Nom` n'est pas compté. L'issue 1 le ferme.

## Objectifs et non-objectifs

Objectifs :

- Un seul droit entre collègues IA, celui que l'administrateur accorde dans « Collègues IA qu'il
  peut solliciter » : il permet le passage de relais, `@Nom` en groupe et la consultation.
- Plus de marqueur : ni à l'écran, ni dans le paquet, ni en base, ni sur les visages, ni à
  l'accueil.
- Le collègue IA « Chef d'équipe » du paquet par défaut reste : un collègue ordinaire qui peut
  solliciter les quatre spécialistes.
- Chaque tour de groupe compté au budget de jetons, y compris celui qu'un collègue IA lance par
  `@Nom`.
- Les mêmes garde-fous : consultation en lecture seule, réponse dans l'enveloppe de contenu non
  fiable, plafonds, registre, et budget de jetons sur chaque tour.
- Sortir le marqueur du code vite : trois issues, dont deux démarrent tout de suite.

Non-objectifs :

- Un collègue distant qui consulte ou qui est consulté (spec 01, inchangé).
- Un collègue consulté qui écrit (#102), un plafond de jetons par chaîne (#101) : plus tard, comme
  avant.
- Un béret dessiné sur une tête : aucune tête n'en porte depuis #86
  (`app/src/components/agents/colleague-face.tsx:36-45`, `:60-87`).
- Renommer le code : `equipe.ts`, `chef`, `consignesDuChef` et les commentaires gardent leurs noms.
  Seuls changent les textes qu'une personne ou le modèle lit.
- Monter le plafond de profondeur : il reste à 1 (question 4).
- Une migration de la base : les clés laissées en base ne servent plus (« Ce qu'on change », 2).

## Ce qui existe déjà

### Le marqueur

- **Stockage.** Les clés booléennes `teamLead` et `teamLeadFromPackage` de `agents.configuration`
  (`server/src/agents/team-lead.ts:5-8`). Le paquet déclare `team_lead: true`
  (`server/src/tenant-package.ts:510-521`, `:587`). La synchronisation applique la règle « paquet ou
  écran » (`:1205-1257`) et retire un marqueur que le paquet ne déclare plus par deux `UPDATE`
  (`:1946-1989`).
- **Écran.** La route `PUT /api/agents/:agentId/team-lead` (`server/src/agents/routes.ts:1209-1259`)
  écrit au registre `bot.team_lead_marked` ou `bot.team_lead_unmarked` (`:1245-1249`,
  `server/src/audit.ts:738-739`). Sur la page d'un collègue, la ligne du marqueur
  (`app/src/components/agents/handoff-panel.tsx:332-410`), le titre « Son équipe » (`:144-148`) et,
  pour un chef qui a des applications, l'avertissement de #151 (`:289-315`).
- **Lecteurs.** `teamLeadOf` (`team-lead.ts:86`), `porteLeMarqueur` (`equipe.ts:108-110`), le profil
  (`isTeamLead`, `server/src/agents/profile-store.ts:285-287`) et l'accueil (`chefDEquipe`,
  `server/src/index.ts:3087-3100`, `server/src/accueil/propositions.ts:162-212`).
- **Habillage.** La pastille du béret (`BeretBadge`, `colleague-face.tsx:287-312`), le rôle dans le
  texte alternatif (`:249-265`), les lignes de la barre de gauche (`channels/avatar.tsx:47-72`),
  l'étape « Vos collègues IA » de l'accueil (`onboarding/colleagues-step.tsx:127-135`) et l'image de
  l'équipe, chef en tête (`onboarding/demos/team-demo.tsx:54-57`).
- **Paquet par défaut.** Seul `chef-equipe` porte `team_lead: true` et
  `can_ask: [courrier, subventions, veille, knowledge]`
  (`examples/service-public/agents.yaml:134-135`). Il vient après les cinq collègues intégrés
  (`:128`). Le bouton de l'accueil vise le chef d'équipe, sinon le premier collègue du paquet
  (`propositions.ts:301`).
- **Un paquet d'instance** peut ne déclarer ni `team_lead` ni `can_ask` (il vit dans le dépôt privé de l'instance,
  `tenant/`).

### La consultation

- **L'outil.** `run_subagent` est proposé à chaque collègue, avec le paramètre `colleague`
  (`server/src/agents/cablage-du-tour.ts:111-129`, `server/src/agents/subagent.ts:71-93`). La
  description du paramètre commence par « Chef d'équipe seulement » (`subagent.ts:91`).
- **Les contrôles**, dans l'ordre (`subagent.ts:247-333`, `equipe.ts:400-417`) : cinq appels au plus
  par réponse, se nommer soi-même, point de suivi, conversation supprimée, **marqueur**, droits
  `bot` du demandeur (`botsReachableFrom`) et visibilité, collègue distant, pause, délai. Seul le
  contrôle du marqueur lit le marqueur. Il porte aussi, sans le dire, la règle « le demandeur est un
  collègue intégré » (`team-lead.ts:87-90`).
- **Le tour consulté** : lecture seule sur liste blanche
  (`server/src/proactive/restriction.ts:80-97`, `server/src/plugins/plugin-store/calls.ts:318-339`),
  sans coordination (`server/src/agents/agent-resolver.ts:170-177`, `restriction.ts:126-133`),
  réponse dans l'enveloppe de contenu non fiable (`subagent.ts:400-401`, `:521-523`).
- **La section `team_lead` du prompt** (`equipe.ts:232-261`, insérée par
  `server/src/copilot.ts:898-900`) : la liste des collègues consultables et la méthode (découper,
  consulter, vérifier, faire la synthèse, dire ce qui manque). Elle n'existe que pour un collègue
  marqué (`subagent.ts:284-296`). Environ 1 000 caractères, plus une ligne par collègue.
- **L'édition personnelle.** `botsReachableFrom` y rend tous les autres collègues
  (`server/src/plugins/plugin-store/skills.ts:429-442`) et le retrait d'un droit `bot` y est refusé
  (`server/src/plugins/personal-defaults.ts:89-93`). Elle reste atteignable par
  `OPENBOT_EDITION=personal` (`server/src/edition.ts:74-81`) ; la porte de la spec 09 qui la
  fermerait n'est pas codée.

### Les échanges entre collègues IA, et le plafond

- **La profondeur.** Le message d'une personne est à 0, chaque saut ajoute 1, et un tour de
  profondeur `d` ne passe la parole que si `d` est inférieur au plafond
  (`server/src/agents/handoff.ts:342-352`, `server/src/agents/handoff-tool.ts:751-754`,
  `group.ts:766-773`). Défaut : 1 (`server/src/config.ts:516`, `docs/configuration.md:49`), vérifié
  par `server/tests/config.test.ts:1352-1355` et `server/tests/handoff-caps-defaults.test.ts:33-38`.
- **Avec 1.** En groupe, A écrit `@B` : B répond. Si B écrit `@A` ou `@C`, rien ne part ; le
  registre écrit `agent.handoff_refused` avec `depth_cap` (`group.ts:774-791`). Par relais, B ne
  reçoit pas `message_bot`.
- **Les autres plafonds.** Trois relais ou mentions par tour (`BOT_HANDOFF_MAX_PER_RUN`) ; au
  message d'une personne sans `@`, tous les collègues du groupe répondent, jusqu'à 20
  (`group.ts:1339-1347`) ; le budget de jetons par personne, contrôlé au début de chaque tour
  (`server/src/consommation/budget.ts:114-121`).
- **Un trou dans le budget, dès aujourd'hui.** Un tour de groupe lancé par `@Nom` porte le
  déclencheur `subagent` (`group.ts:942`). Le serveur le prend pour la suite d'un tour déjà admis
  (`toolkit/src/run-turn.ts:820-821`) et ne contrôle pas le budget (`budget.ts:121`). Un relais vers
  l'avant, lui, est contrôlé (`server/src/agents/handoff-delivery.ts:257-273`).
- **Aucune détection de boucle.** A→B→A n'est arrêté que par le plafond de profondeur, le plafond
  par tour, le droit `bot` relu à chaque saut, et la clé qui empêche de refaire un même relais dans
  un même tour (`handoff.ts:468-482`).
- **Le second saut n'a jamais servi en production**, puisque le défaut est 1. Par relais, la réponse
  de C et l'avis d'échec de B→C vont dans la conversation de A, sous le verrou de B
  (`server/src/agents/handoff-runner.ts:267-310`). Un B relancé reçoit un nouvel identifiant de tour
  (`server/src/agents/handoff-signing.ts:33`), donc de nouvelles clés : il pourrait redemander à C
  ce qu'il avait demandé. Les tests de bout en bout s'arrêtent au premier saut
  (`server/tests/agent-handoff-endtoend.integration.test.ts:115-170`).
- **La consultation n'est pas concernée.** Un collègue consulté n'a ni sous-agent ni relais
  (`agent-resolver.ts:170-177`).
- **Décisions antérieures.** La relecture de #68 (4 décembre 2026, point M5) avait retiré la
  profondeur 2 de la v1. Le bac à sable public met les deux plafonds à 0 (spec 04, #89).

### Tests, bancs de mutants, évaluation et documents

- `server/scripts/mutants-chef-equipe.ts` compte 50 mutants, dont six portent sur l'origine des
  droits `bot` (« Vient du paquet », `packageBotGrants`). `server/scripts/mutants-consultation.ts`
  vise le marqueur (mutants 1, 2, 107) et des lignes qui changent (3, 10, 22, 23, 43, 77).
  `server/tests/bancs-mutants-a-sec.test.ts:81` et `server/tests/bancs-mutants-structure.test.ts:81`
  exigent au moins 22 bancs, et le second nomme `mutants-chef-equipe.ts` (`:46-55`).
- Le registre en langage naturel sait filtrer les deux événements du marqueur
  (`server/src/audit-ask.ts:469`, `:593-599`), et `server/tests/audit-words.test.ts:20-29` exige un
  mot par type d'événement.
- L'évaluation lit `team_lead` et `can_ask` ensemble (`scripts/evaluation/cas.ts:446-474`), et son
  paquet de test déclare `team_lead`
  (`scripts/evaluation/tests/fixtures/evaluation/paquet-pari/agents.yaml:20`).
- Le guide décrit le marqueur : `docs/guide/administrateurs.md:197-309`, `:418-422`, `:1241-1310` ;
  `docs/guide/agents.md:31-37`, `:123`, `:184-241` ; `docs/guide/evaluation.md:192`.

## Ce qu'on change

### 1. La consultation par le droit `bot` (issue 3)

- **Le verdict** (`equipe.ts:400-417`) perd son premier contrôle. L'équipe est toujours lue : les
  droits `bot` du demandeur, les collègues que la personne voit. Les autres contrôles ne changent
  pas : collègue consulté intégré, pas en pause, délai, cinq consultations au plus par réponse,
  lecture seule, enveloppe de contenu non fiable, registre.
- **Le demandeur reste un collègue intégré** (question 6). La règle passe du marqueur au type de la
  ligne du demandeur, lu avec les autres lignes (`equipe.ts:113-116`).
- **Le refus `pasChef` disparaît** (`equipe.ts:288-292`, `subagent.ts:267`). Un collègue sans droit
  `bot`, ou qui nomme un collègue qu'il ne peut pas solliciter, reçoit le refus « hors de
  l'équipe », reformulé :

  ```text
  Modèle : Consultation refusée : « <identifiant> » ne fait pas partie des collègues IA que tu peux
  consulter. Tu peux consulter : <Nom> (<identifiant>), … . Réponds sans lui et dis-le, sans
  conclure qu'il n'existe pas ni proposer de le créer.
  Personne : Ce collègue IA ne fait pas partie de ceux que <Nom> peut consulter.
  ```

  Sans aucun collègue consultable, la liste est remplacée par la phrase vide ci-dessous.

  Escouade (#1452) : la dernière phrase du modèle vient d'un essai sur l'instance pilote.
  Sans elle, le modèle concluait d'un refus que le collègue n'existait pas, et conseillait de le
  créer avec Dr Éclosion : un homonyme. Le refus ne dit toujours pas si le collègue existe, ni ne
  conseille de lui écrire, pour un collègue que la personne ne voit pas comme pour les autres. Le
  verdict reconnaît aussi un collègue par son nom affiché, quand un seul de ceux qu'il peut consulter
  le porte : le modèle passait « Rédaction » pour `redaction`, et la carte montrait un refus puis la
  réponse.
- **La section du prompt** (question 7) est donnée à tout collègue intégré qui a au moins un droit
  `bot`, compté avant le filtre de visibilité et de pause. Elle s'appelle `consultation` au
  lieu de `team_lead`, à la même place. Ses trois premières lignes changent ; la méthode
  reste :

  ```text
  Tu peux consulter ces collègues IA :
  - <nom> (<identifiant>) : <rôle>
  [une ligne par collègue que tu peux consulter]

  Quand il manque à la demande un fait ou un document que l'un d'eux peut trouver :
  1. Découpe-la en questions, une par collègue concerné.
  [… la suite, d'equipe.ts:246-259 ; seule sa dernière phrase change, voir ci-dessous]
  ```

  La phrase « Quand il manque… » est de
  [#1846](https://github.com/wevalue-consulting/escouade/issues/1846). La spec disait « Quand une
  demande touche le domaine de l'un d'eux », et la méthode finissait par « Une question que tu peux
  traiter seul, traite-la sans consulter ». Sur un courriel dont la demande donnait déjà les faits,
  les deux phrases disaient l'une et l'autre : GLM-5.4 y passait plus de quatre minutes, puis
  consultait. On consulte pour un fait qui manque, pas pour un sujet. La méthode finit donc par
  « Quand la demande donne déjà les faits, réponds toi-même, sans consulter ».

  Sans collègue consultable : « Aucun des collègues IA que tu peux consulter n'est disponible pour
  l'instant. » (`PERSONNE_N_EST_CONSULTABLE`, `equipe.ts:224-225`). Dans le paquet par défaut, seul
  `chef-equipe` a des droits `bot` : seul lui lit la section, comme aujourd'hui.
- **La description du paramètre `colleague`** (`subagent.ts:91`) devient : « L'identifiant d'un
  collègue IA que tu peux consulter, tel que tes consignes le donnent. C'est lui qui fait ce
  travail, avec ses propres outils, en lecture seule. Sans ce champ, c'est une copie de toi qui le
  fait. »
- **Les textes lus par le modèle** qui disent « team lead » prennent « a Bot consulting it » ou « a
  consulting Bot » : `server/src/audit-ask.ts:294-295`, `:313` ; `server/src/what-if.ts:157`.
- **L'édition personnelle** (question 16) : chaque collègue intégré y consulte chacun des autres, et
  lit la section avec tous les autres. Accepté : Escouade ne retient pas cette édition (spec 09).

### 2. Le marqueur retiré du serveur et du paquet (issue 3)

- **Le code du marqueur** part : `team-lead.ts` sauf `packageBotGrants`, qui ne dépend pas du
  marqueur et change de fichier (`server/src/agents/droits-du-paquet.ts`, nom proposé) ; la route
  `PUT …/team-lead` ; `teamLead` dans la réponse de `GET …/handoff` (`routes.ts:1194-1198`) ;
  `isTeamLead` du profil (`server/src/agents/profile-types.ts:21-25`, `profile-store.ts:285-287`) ;
  `teamLeadMethods` (`server/src/plugins/store.ts:65-68`) ; `chefDEquipe` de l'accueil.
- **Un paquet qui déclare encore `team_lead`** (question 9) se charge. La clé est acceptée et
  ignorée, et le chargeur écrit une ligne JSON au journal, `package-field-ignored`,
  avec l'identifiant du collègue, comme il le fait pour une compétence écartée
  (`tenant-package.ts:1884-1891`). Les deux refus du chargeur sur `team_lead` (`:510-521`)
  disparaissent. `can_ask` et ses refus (`:720-756`) restent.
- **Les données** (question 10). La synchronisation réécrit la configuration des collègues du paquet
  (`tenant-package.ts:1636-1645`) : `synchronizedConfiguration` rend la configuration déclarée, sans
  les deux clés, qui disparaissent au démarrage suivant. Les deux `UPDATE` du retrait (`:1946-1989`)
  partent. Les clés restées sur un collègue créé à l'écran ou sorti du paquet ne sont plus lues. Pas
  de migration.
- **Le registre** (question 11). Les types `bot.team_lead_marked` et `bot.team_lead_unmarked`
  restent dans `server/src/audit.ts` et `shared/audit-words.ts`, avec un commentaire « plus écrits
  depuis la spec 16 » : les lignes déjà écrites restent lisibles et filtrables.
- **L'accueil** (question 12) ne trie plus : le bouton vise le premier collègue dans l'ordre du
  paquet (`propositions.ts:301`), et les propositions suivent cet ordre. Le paquet par défaut place
  `chef-equipe` en premier : le bouton « Écrire à Chef d'équipe » et l'ordre des propositions ne
  changent pas.
- **Le paquet par défaut** perd `team_lead: true` (`examples/service-public/agents.yaml:134`) et
  garde `can_ask`. Ses commentaires sont remis à jour (`:4`, qui dit encore que `tete-06` porte le
  béret, et `:124-127`).
- **L'évaluation** lit `can_ask` seul (`scripts/evaluation/cas.ts:446-474`) ; son paquet de test
  perd `team_lead`.
- **Bancs de mutants** (question 15). Dans `mutants-chef-equipe.ts`, les mutants du marqueur
  disparaissent et le banc garde ceux de l'origine des droits `bot` : il garde son nom, pour que les
  deux tests des bancs comptent toujours 22 bancs. Dans `mutants-consultation.ts`, les mutants 1, 2
  et 107 disparaissent, les mutants 3, 10, 22, 23 et 43 sont remis sur le nouveau code, et deux
  mutants s'ajoutent : « le droit `bot` n'est pas lu au verdict » et « la règle du demandeur intégré
  est retirée ».

### 3. L'écran (issue 2)

L'écran cesse de lire et d'écrire le marqueur. Il passe avant l'issue 3, qui retire la route.

- **La page d'un collègue IA** (`handoff-panel.tsx`) : la ligne du marqueur, l'appel `PUT` et
  `managedBot` s'il ne sert plus partent. Le titre reste « Collègues IA qu'il peut solliciter ». La
  description, plus courte, devient : « Choisissez les collègues IA à qui celui-ci peut demander de
  l'aide. Il peut leur passer le relais : ils répondent dans la même conversation, sous leur propre
  nom. Il peut aussi les consulter et reprendre leurs réponses dans la sienne. Cela ne change pas
  qui peut lui demander de l'aide. » La note du bas perd « et qui est chef d'équipe ».
- **L'avertissement de #151** (question 8) vaut pour tout collègue qui a au moins une application et
  au moins un droit `bot`. Il est raccourci : « Ce collègue IA a des applications et peut consulter
  d'autres collègues IA. Si l'un d'eux lit un contenu piégé, sa réponse peut pousser ce collègue à
  agir avec ses applications. Gardez-lui des règles d'action qui demandent votre validation. »
- **Les visages** : la pastille du béret part (`BeretBadge`, la propriété `teamLead` des avatars, de
  la barre de gauche, de l'en-tête et de la présentation d'une conversation). Le texte alternatif
  dit le nom et l'état.
- **L'accueil** : l'étiquette « Chef d'équipe » de l'étape « Vos collègues IA » et le tri de l'image
  de l'équipe partent ; l'ordre est celui de la liste.
- **Les textes lus par la personne** :
  - registre, colonne « Lancé par » : « Consulté par un collègue IA » / « Consulted by a Bot »
    (`app/src/components/audit/audit-cells.tsx:493-494`) ;
  - « Demander à » (question 13) : « <Nom> vous a consulté pour cette tâche : … » / « <Name>
    consulted you on this task: … » (`app/src/lib/subagents/demander-a.ts:64-67`), où <Nom> est le
    collègue IA dont le message porte la carte (`subtask-step.tsx:389`, qui ne le reçoit pas
    encore). Sans ce nom : « Un collègue IA vous a consulté… » / « A Bot consulted you… » ;
  - « Et si… ? » : « Another Bot consulting it » (`shared/what-if.ts:34`) et « That a Bot another
    Bot consults only reads. … » (`server/src/what-if-check.ts:838`).
- **Le contrôle de contraste** de `app/tests/design-tokens.test.ts:228-238` ne servait qu'à la
  pastille : il part, ou il est justifié par un autre usage des mêmes jetons.
- Avant de toucher à l'interface, Modern Web Guidance, comme le dit `CLAUDE.md`.

### 4. Chaque tour de groupe compté au budget (issue 1)

- Un tour de groupe adressé par un collègue IA passe le contrôle du budget, comme un relais vers
  l'avant (question 14). Le tour qu'un `@Nom` lance est un nouveau tour, pas la suite d'un tour
  admis ; le déclencheur qu'il porte (`group.ts:942`) est choisi dans l'issue. Un tour refusé pour
  le budget se montre comme le refus d'un tour de profondeur 0.
- Le plafond de profondeur ne change pas.
- Le guide des administrateurs dit que le budget compte aussi ces tours
  (`docs/guide/administrateurs.md:578-610`).

### 5. Les documents

- Le guide, dans chaque issue, au même commit : `docs/guide/administrateurs.md` (issues 1 et 3),
  `docs/guide/agents.md` (issue 2) et `docs/guide/evaluation.md` (issue 3).
- Dans cette PR : un renvoi vers cette spec en tête des specs 01, 02, 03, 07, 10 et 11, le README
  des specs (tableau, prérequis, jalon, historique, vocabulaire) et `docs/v1.md`.
- Hors de ce dépôt, pour le pilotage : le paragraphe « Le différenciant d'Escouade » de
  ses notes, et le texte de #128, #138 et #152, qui disent « chef
  d'équipe » au sens du marqueur.

## Autres voies écartées

1. **Garder le marqueur et le cacher de l'écran.** Le paquet, la base et le code le garderaient, et
   la consultation resterait réservée à un collègue qu'on ne voit plus marqué.
2. **Garder le marqueur pour le seul habillage** (béret, accueil). Deux notions pour un même droit :
   c'est ce qui n'est pas compris aujourd'hui.
3. **La consultation sans droit**, tout collègue consultant tout collègue. L'administrateur perdrait
   la main sur qui lit quoi pour qui.
4. **Un plafond de profondeur à 2.** Demandé puis écarté le même jour (question 4). Il multiplie les
   tours de collègues IA pour un seul message (N collègues dans le groupe, trois mentions au plus
   par tour, sans les sous-agents) :

   | Cas | Plafond 1 | Plafond 2 |
   |---|---|---|
   | Groupe de 2 | 4 | 6 |
   | Groupe de 3 | 9 | 21 |
   | Groupe de 4 | 16 | 52 |
   | Conversation directe, par relais | 4 | 13 |

   Il ouvre aussi le second saut, jamais servi (avis d'échec, nouvel essai). La revue de #68 (4
   décembre 2026, point M5) l'avait déjà retiré de la v1 : « un spécialiste ne délègue pas » tient
   par les droits, pas par la profondeur.
5. **Refuser un paquet qui déclare encore `team_lead`.** Le serveur ne démarrerait pas, pour une clé
   qui n'accorde plus rien.
6. **Une migration qui purge les clés.** Elle toucherait `server/drizzle/` pour des clés que plus
   rien ne lit.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Plus de collègues peuvent consulter : un contenu piégé lu par un collègue consulté atteint un collègue qui a des applications. | Les droits restent accordés par un administrateur ; la consultation reste en lecture seule, sa réponse dans l'enveloppe ; l'avertissement de #151 vaut pour tout collègue concerné ; la porte de chaque appel ne change pas. |
| La section `consultation` allonge le prompt d'un collègue qui a des droits `bot` (environ 250 à 300 jetons, plus une ligne par collègue). | Seul un collègue qui a des droits la lit ; dans le paquet par défaut, seul `chef-equipe`. |
| Une personne au bout de son budget voit des tours de groupe refusés qui passaient jusque-là. | C'est le but : le budget vaut pour tous ses tours. Le refus se montre comme celui d'un tour de profondeur 0. |
| Un paquet client qui ne met pas son coordinateur en tête change la cible de l'accueil. | Le guide des administrateurs dit que l'ordre du paquet décide ; un paquet peut n'avoir aucun chef d'équipe. |
| Entre l'issue 2 et l'issue 3, un administrateur ne peut plus marquer ni démarquer. | Le chef du paquet reste marqué par le paquet et consulte ; l'issue 3 suit. |
| Les lignes du registre déjà écrites deviennent illisibles. | Les deux types et leurs mots restent. |

## Questions

### Tranchées

Questions 1 à 5 : le 7 décembre 2026, par Yacine, mainteneur. Questions 6 à 17 : le même jour, par
la session qui a écrit la spec, à qui Yacine les a confiées avec deux repères : ce qui est simple
pour la personne, et Grok Bot, où les collègues IA se parlent sans rôle désigné. Toutes confirmées
par Félix le 7 décembre 2026.

1. **Le marqueur de chef d'équipe est retiré**, partout.
2. **La consultation est autorisée par le seul droit `bot`.**
3. **Le collègue « Chef d'équipe » du paquet par défaut reste**, comme un collègue ordinaire qui
   peut solliciter les quatre spécialistes.
4. **Le plafond de profondeur reste à 1.** Yacine avait d'abord demandé 2 ; il revient dessus le
   même jour, en apprenant que la revue de #68 (4 décembre 2026, point M5) l'avait retiré de la v1.
5. **Étape : v1, en tête de la liste**, pour sortir le marqueur du code vite.
6. **Le demandeur d'une consultation reste un collègue intégré.** Un collègue distant n'a pas
   l'outil de consultation (spec 01) ; rien ne change pour lui.
7. **La section du prompt va à tout collègue intégré qui a au moins un droit `bot`**, sous le nom
   `consultation`, avec le texte du point 1. Comme dans Grok Bot, il suffit d'accorder le droit :
   l'administrateur n'a rien d'autre à régler pour que le collègue sache qui consulter.
8. **L'avertissement de #151 vaut pour tout collègue qui a une application et un droit `bot`**, avec
   le texte raccourci du point 3. Il ne s'affiche que là où le risque existe.
9. **Un paquet qui déclare encore `team_lead` se charge** ; la clé est ignorée, avec une ligne
   `package-field-ignored` au journal. Personne n'a à corriger son paquet pour démarrer.
10. **Pas de migration** : la synchronisation retire les clés des collègues du paquet, les autres
    restent sans effet.
11. **Les deux types du registre et leurs mots restent**, pour relire l'historique.
12. **L'accueil suit l'ordre du paquet**, et le paquet par défaut met `chef-equipe` en premier : la
    personne retrouve l'accueil qu'elle connaît.
13. **« Demander à » nomme le collègue IA qui a consulté** (point 3), comme Grok Bot montre le nom
    de chaque collègue qui parle : la personne, qui relit le texte avant de l'envoyer, sait de qui
    vient la demande. L'issue 2 fait passer ce nom à la carte ; « Un collègue IA » quand elle ne l'a
    pas.
14. **Le trou du budget se ferme dans l'issue 1** : chaque tour de groupe adressé par un collègue IA
    passe le contrôle.
15. **`mutants-chef-equipe.ts` garde son nom** et les mutants de l'origine des droits `bot`.
16. **Dans l'édition personnelle, chaque collègue intégré consulte les autres** : c'est ce que fait
    Grok Bot, et Escouade ne retient pas cette édition (spec 09).
17. **Les issues 1 et 3 portent le label `zone-sensible`** : elles changent qui peut faire tourner
    qui, et ce que compte le budget. Elles attendent la revue d'agent de `CLAUDE.md`, par une
    session qui n'a pas écrit le code. Clément en est prévenu, sans que sa revue soit attendue, pour
    ne pas retarder la sortie du marqueur.

### Plus tard

- Un béret dessiné sur une tête, si l'on veut reconnaître le coordinateur d'un coup d'œil.
- Un plafond de profondeur à 2, après la mesure de #128 et des tests du second saut.
- Renommer les noms du code (`equipe.ts`, `chef`, `consignesDuChef`).

## Terminé quand

1. Un collègue intégré qui a le droit `bot` vers un collègue intégré le consulte ; sans ce droit, ou
   pour un demandeur distant, la consultation est refusée avec les textes du point 1. Testé.
2. Le collègue « Chef d'équipe » du paquet par défaut consulte les quatre spécialistes, lit la
   section `consultation`, et vient en premier à l'accueil. Testé.
3. Un collègue sans droit `bot` n'a pas la section. Testé.
4. Un paquet qui déclare `team_lead: true` se charge, écrit `package-field-ignored` et ne marque
   rien. Testé.
5. Après un démarrage, aucun collègue du paquet ne porte `teamLead` ni `teamLeadFromPackage`.
   Testé.
6. La route `PUT …/team-lead`, `isTeamLead`, `TeamLead`, `BeretBadge` et la ligne du marqueur
   n'existent plus ; une ligne de registre `bot.team_lead_marked` déjà écrite s'affiche toujours.
   Testé.
7. L'avertissement de #151 s'affiche pour un collègue qui a une application et un droit `bot`, et
   pour lui seul ; « Demander à » nomme le collègue IA qui a consulté. Testé.
8. Chaque tour de groupe adressé par un collègue IA passe le contrôle du budget. Testé.
9. Les bancs `mutants-chef-equipe.ts` et `mutants-consultation.ts` passent à sec, et leurs mutants
   modifiés ou nouveaux sont tués.
10. Le paquet de test de l'évaluation se charge, et `cas.ts` trouve les spécialistes par `can_ask`.
11. Les pages du guide le disent.

## Découpage en issues

Les trois issues sont en v1, en tête de la liste (question 5), confirmées par Félix le 7 décembre 2026, et livrées
le même jour. L'issue 3 s'est développée en même temps, mais s'est fusionnée après l'issue 2 : l'écran cesse d'écrire
le marqueur avant que la route disparaisse.

1. **Chaque tour de groupe adressé par un collègue IA compté au budget de jetons**
   ([#562](https://github.com/wevalue-consulting/escouade/issues/562)) (« Ce qu'on change », 4).
   Zone sensible : oui (question 17), revue d'agent. Prérequis : aucun. Dépôt : escouade. Le guide
   `docs/guide/administrateurs.md`.
2. **Retirer le chef d'équipe de l'écran : droits, visages, accueil et textes**
   ([#563](https://github.com/wevalue-consulting/escouade/issues/563)) (« Ce qu'on
   change », 3). Zone sensible : non. Prérequis : aucun ; se fusionne avant l'issue 3. Dépôt :
   escouade. Les mutants de l'écran de `mutants-chef-equipe.ts` et le mutant 77 de
   `mutants-consultation.ts`. Le guide `docs/guide/agents.md`.
3. **La consultation par le droit `bot`, et le marqueur retiré du serveur et du paquet**
   ([#564](https://github.com/wevalue-consulting/escouade/issues/564)) (« Ce qu'on
   change », 1 et 2). Zone sensible : oui (question 17), revue d'agent. Prérequis : l'issue 2
   fusionnée. Dépôt : escouade. Le reste des deux bancs, l'évaluation, le paquet par défaut. Le
   guide `docs/guide/administrateurs.md` et `docs/guide/evaluation.md`.
