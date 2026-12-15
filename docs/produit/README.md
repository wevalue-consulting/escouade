<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spécifications produit

Ce qu'on veut construire, avant de le découper en issues. Une spec dit pourquoi, ce qui existe déjà
dans le code, ce qu'on ajoute, les autres voies qu'on a écartées, les risques, ce qui reste ouvert et
quand c'est terminé. Les issues du [Project](https://github.com/orgs/wevalue-consulting/projects/2)
renvoient à leur spec ; l'ordre de travail reste celui du Project.

| Spec | Titre | Étape | Lot |
|---|---|---|---|
| [01](01-equipe-de-collegues.md) | Une équipe de collègues IA : un chef d'équipe consulte des spécialistes | v1 | hors lot |
| [02](02-catalogue.md) | Catalogue de collègues IA préconfigurés | pilote administration | briques publiques |
| [03](03-premiere-connexion.md) | La première connexion | v1 | hors lot |
| [04](04-bac-a-sable.md) | Un bac à sable public | v1 | hors lot |
| [05](05-briques-publiques.md) | Grist et Docs, briques de La Suite numérique | v1 (Grist), pilote administration (Docs) | briques publiques |
| [06](06-evaluation-modeles.md) | Évaluer les modèles sur nos cas d'usage | pilote administration | hors lot |
| [07](07-visuels.md) | Les visages des collègues IA | v1 (états ; le béret retiré par la spec 16), pilote administration (dépôt d'un avatar) | hors lot |
| [08](08-defauts-fermes.md) | Des défauts fermés | v1, avant l'homologation ; un réglage à l'écran de la première instance, et #112, avant l'ouverture aux Valuers. Parts v1 livrées | homologation |
| [09](09-retirer-le-non-retenu.md) | Retirer ce qu'Escouade ne retient pas | v1 (masquer avant l'ouverture aux Valuers, fermer avant l'homologation : livrées), plus tard (retirer le code) | hors lot |
| [10](10-une-seule-marque.md) | Une seule marque | v1 (logo d'Escouade, plus de lien vers l'amont : livrées), pilote administration (nom côté serveur : livré ; `/aide`), plus tard (Recorder, noms hérités) | hors lot |
| [11](11-un-seul-chemin-de-traduction.md) | Un seul chemin de traduction | v1 (skill de rédaction, textes en dur, erreurs de la dictée et des pièces jointes, registre : livrées), pilote administration (le reste) | hors lot |
| [12](12-un-deploiement-qui-tient.md) | Un déploiement qui tient | v1 (conversation sortie de la mémoire : le test, puis la correction, livrés), pilote administration (réplica, chart : livrés) | hors lot ; nettoyage Intelligence (chart) |
| [13](13-connexions-sans-redemander.md) | Des connexions sans redemander | v1 (guide, nom d'utilisateur masqué, demande échue fermée, puis l'accord sans navigateur : livrées), plus tard (l'accord dans la conversation ouverte) | hors lot |
| [14](14-lui-parler-pendant-qu-il-travaille.md) | Lui parler pendant qu'il travaille | v1 (l'envoi en groupe, la réponse à une question pendant un autre tour, la file sur le serveur, le message remis entre deux pas, les réactions), plus tard (la remise en groupe, les collègues IA externes, la voix) ; Slack et Teams selon la question 7 | hors lot |
| [15](15-une-conversation-par-collegue.md) | Une conversation par collègue IA | v1 (une ligne par collègue IA, reprendre le sujet en cours), pilote administration (le résumé, la coupe automatique, la conversation d'un seul tenant), confirmée par Félix le 7 décembre 2026 | hors lot |
| [16](16-sans-chef-d-equipe-marque.md) | Des collègues IA qui se consultent, sans chef d'équipe marqué | v1, en tête (retirer le marqueur, la consultation par le droit `bot`, chaque tour de groupe compté au budget), confirmée par Félix et livrée le 7 décembre 2026 | hors lot |
| [17](17-cloisonnement-entre-services.md) | Cloisonnement entre services | pilote administration, avant l'ouverture de l'instance dédiée à un client (question 17, décidée le 7 décembre 2026) | homologation (proposé) |
| [18](18-documents-de-l-administration.md) | Produire les documents de l'administration | v1 (« Copier » et les CSV neutralisés, proposé), pilote administration (le reste, proposé), accord de Félix le 8 décembre 2026 | hors lot |
| [19](19-reagir-a-ce-qui-arrive.md) | Réagir à ce qui arrive : courrier, dépôts, tableaux | v1 (décrire les déclencheurs livrés, proposé), pilote administration (le reste, proposé), accord de Félix le 8 décembre 2026 | briques publiques (Grist, Fichiers), hors lot (le reste) |
| [20](20-un-travail-de-fond.md) | Un travail de fond qui dure | pilote administration (proposé), accord de Félix le 8 décembre 2026 | hors lot |
| [21](21-prevenu-hors-de-l-onglet.md) | Être prévenu hors de l'onglet : courriel, puis Tchap | v1 (le courriel, proposé), pilote administration (Tchap, proposé), accord de Félix le 8 décembre 2026 | hors lot (courriel), briques publiques (Tchap) |
| [22](22-un-collegue-de-service.md) | Un collègue IA de service, tenu par ses référents | pilote administration (proposé), accord de Félix le 8 décembre 2026 | hors lot |
| [23](23-le-bon-collegue-repond.md) | Dans un groupe, les collègues IA légitimes répondent, ou ceux qu'on nomme | v1 (proposé), accord de Félix le 8 décembre 2026 | hors lot |
| [25](25-les-textes-de-reference-cites.md) | Les textes de référence, lus à la source et cités | pilote administration (issues 1 à 3), plus tard (issues 4 et 5), confirmée par Félix le 10 décembre 2026 | briques publiques (proposé) |
| [28](28-des-collegues-vivants.md) | Des collègues IA vivants dans la barre de gauche | v1 (parties 1 et 2, proposées ; au repos, rien ne bouge) | hors lot |
| [29](29-donnees-ouvertes-de-l-etat.md) | Toutes les données ouvertes de l'État, lues à la source | v1, en tête du Project juste derrière #1346 et #1347 (décisions D7 et D12 de [`decisions.md`](../decisions.md)) ; besoin #1348, horizon « Maintenant » | briques publiques |

Prérequis communs :

- le compteur de jetons par exécution, [#69](https://github.com/wevalue-consulting/escouade/issues/69),
  pour les plafonds du bac à sable public (spec 04), l'évaluation (spec 06) et, plus tard, le coût
  par chaîne (spec 01). Il est fait (point 8 de [`docs/v1.md`](../v1.md)). Il contrôle avant
  chaque tour, aux deux portes d'admission (spec 01, point 5), y compris pour un tour lancé depuis
  le navigateur ;
- le format du paquet étendu aux droits `bot` (spec 01, issue 1 ; la spec 16 en retire le
  marqueur de chef d'équipe), pour les specs 01, 02, 03 et 04.

Les parts v1 des specs 01, 03 et 07 sont livrées, sauf la mesure de charge de la spec 01 (#128).
La part Grist de la spec 05 est livrée dans le produit ; reste son installation sur la première instance.
La spec 04 vient en dernier. [`docs/v1.md`](../v1.md) les liste (points 9 à 12 et 14). Les specs 08
à 12 viennent de l'analyse de cohérence du 5 décembre 2026. La première instance est installée et
ouverte aux Valuers. Ce qui reste se place par rapport à deux jalons :

- avant l'ouverture aux Valuers (point 6 de `docs/v1.md`) : l'ouverture est faite, et le réglage
  à l'écran, #112, #182, #184, #186, #188 et les trois issues de la spec 16 (#562,
  #563, #564) sont livrés. Restent deux issues de la spec 15 (#505, #506) ;
- avant l'homologation (point 13) : les parts v1 des specs 08 et 09 sont livrées, et la sortie
  réseau fermée (#550) ; reste l'homologation (#12 : #549, #551).

Le rang de chaque issue est celui du Project, rangé par utilité (`CLAUDE.md`, « Le Project »).

La spec 13 permet à un collègue IA de se connecter seul à un site, avec l'accord de la personne,
pour qu'une tâche programmée ne s'arrête plus sur la connexion. Elle est fusionnée. Sa question 14
(l'ordinateur partagé) est tranchée le 7 décembre 2026 par Yacine et le pilotage : pas d'accord sur
l'ordinateur partagé.

La spec 14 permet de parler à un collègue IA pendant qu'il travaille : le message lui est remis
entre deux pas, il en accuse réception par une réaction et peut répondre en cours de route. Yacine
l'a décidée en v1 le 6 décembre 2026 ; elle est fusionnée, et Félix l'a confirmée le 7 décembre 2026.

La spec 15 range la barre de gauche par collègue IA : une ligne par collègue IA, et un clic reprend
le sujet en cours avec lui. Derrière, la conversation avec un collègue IA est faite de sujets, chacun
gardé comme une conversation d'aujourd'hui, avec un résumé porté d'un sujet au suivant. Ses issues 1
et 2 passent en v1, avant l'ouverture aux Valuers ; les issues 3 à 5, au pilote administration.

La spec 16 retire le marqueur de chef d'équipe : un collègue IA consulte ceux qu'il peut solliciter,
par le seul droit `bot`, et « Chef d'équipe » devient un collègue IA ordinaire du paquet. Elle ferme
aussi un trou du budget de jetons : un tour de groupe lancé par `@Nom` n'y est pas compté. Yacine
l'a décidée en v1, en tête de la liste, le 7 décembre 2026 ; Félix l'a confirmée, et elle est
livrée, le même jour.

La spec 17 fait tenir l'exigence du 7 décembre 2026 : le produit empêche qu'un service lise les
données d'un autre. Elle définit le service (un groupe de l'annuaire que l'exploitant déclare),
relève ce qu'un collègue IA peut lire, source par source, et propose onze issues, dont une selon la
question 17, chacune avec son essai à deux comptes de deux services. #601 et #605 en ont traité
deux cas à part : le compte du propriétaire d'un collègue IA d'équipe, et l'ordinateur « Isolé »
d'un collègue IA publié. Le responsable du produit a retenu, le 7 décembre 2026, les
recommandations de ses questions 1, 3, 8 à 12 et 17. Un point de la question 17 reste ouvert : qui
administre l'instance du premier client. Ses autres issues sont créées (#624 à #633).

Chaque découpage donne les prérequis de chaque issue et le dépôt où elle vit.

## Historique

Yacine est le mainteneur d'Escouade chez WeValue Consulting ; Félix et Clément (CI, sécurité) y
contribuent. Elephant-Goldfish est une méthode de
relecture publiée par Google : des relecteurs neufs, chacun avec un angle (vue d'ensemble,
compréhension, conception, structure, style), relisent le document sans l'historique de son
écriture.

- 4 décembre 2026 : specs écrites et validées par Yacine.
- 4 décembre 2026 : revue Elephant-Goldfish et arbitrages de Félix,
  [#68](https://github.com/wevalue-consulting/escouade/issues/68). Les arbitrages remplacent la
  proposition d'origine quand ils diffèrent.
- 4 décembre 2026 : specs reprises selon #68, puis seconde revue Elephant-Goldfish des specs
  reprises, publiée sur la PR qui ferme #68.
- 4 décembre 2026 : Yacine, mainteneur, tranche les points que la revue lui a laissés. Il retient
  le comportement au redémarrage d'une consultation (spec 01), qui corrige un arbitrage de #68 ; il
  passe au pilote l'envoi d'un avatar (spec 07) et à plus tard le coût par chaîne affiché (spec 01) ;
  il garde le contrôle du compteur de #69 avant chaque tour, aux deux portes d'admission ; il met
  les specs v1 dans `docs/v1.md`, le bac à sable public en dernier.
- 4 décembre 2026 : relecture des specs reprises par la session de pilotage de Félix, publiée sur la
  PR qui ferme #68 (3 bloquants, points majeurs, faits inexacts). Félix confirme les décisions du
  mainteneur, et Grist servi par Escouade à la place d'un serveur MCP (spec 05).
- 4 décembre 2026 : troisième reprise, selon cette relecture. Yacine, mainteneur, tranche : le
  paquet l'emporte sur ce qu'il déclare, l'écran ajoute (spec 01) ; une consultation dure au plus
  4 minutes (spec 01) ; le bac à sable public a un administrateur qui entre par ProConnect et des
  visiteurs en compte jetable (spec 04) ; les plafonds de départ du bac à sable (spec 04). Puis :
  le bac à sable montre le parcours de première connexion, sans l'étape Nom (spec 04) ; il compte
  par estimation quand le fournisseur ne rend pas l'usage (spec 04) ; le modèle de référence de
  l'évaluation est le mieux classé au moment de la série (spec 06) ; la sauvegarde de Grist reste
  celle de #117, chaque jour, gardée 30 jours (spec 05). Les issues du découpage sont reprises, et
  #123 à #128 créées. Ces décisions sont à confirmer par Félix ; l'accès de l'administrateur du bac
  à sable par ProConnect, qui touche l'authentification, l'attend avant #89 (spec 04, question 5).
- 4 décembre 2026 : relecture des specs 02 et 03 par la session de pilotage de Félix, publiée sur la
  PR qui ferme #68. Décisions du mainteneur acceptées par le pilotage : une fiche fautive est
  écartée et le serveur démarre ; les consignes ajoutées par l'administrateur l'emportent sur celles
  de la fiche ; une proposition de départ part au spécialiste, pas au chef d'équipe. Décision du
  pilotage : une règle d'équipe qui demande ouvre une carte fermée (spec 03). Les clés du paquet
  restent en anglais (`action_rules`, `starter_suggestions`).
- 4 décembre 2026 : Yacine, mainteneur, détache de #84 ce qui touche la décision de validation
  (#132, zone sensible), pour garder le parcours de première connexion hors zone sensible, et ouvre
  le ménage des colonnes `agents.override` et `channels.override` (#133, plus tard).
- 5 décembre 2026 : analyse de cohérence de `main` au commit `b162f4e`. Cinq lectures, chacune sous
  un angle (marque visible, fonctions cassées par les retraits, langue, cohérence avec la promesse,
  guides face au code), puis un vérificateur par angle : 86 constats retenus, dont 7 bloquants. Ils
  sont rangés en cinq specs, 08 à 12, écrites le même jour et revérifiées sur `2eee433`
  ([#170](https://github.com/wevalue-consulting/escouade/issues/170)). Les écarts des guides sans
  enjeu de sécurité vont à une issue à part. Leurs questions portent des propositions, à valider
  par Félix et Yacine. Yacine, mainteneur, propose que l'orbe d'OpenBot soit remplacée par le
  logo d'Escouade (spec 10) ; la règle est de décider à deux. Relecture du pilotage
  sur la PR #173, le même jour : la première instance est installée, donc le jalon n'est plus
  l'installation mais l'ouverture aux Valuers ; faits corrigés dans les cinq specs. Félix et Yacine
  tranchent le même jour cinq choix, chacun selon la recommandation du pilotage : avant l'ouverture
  aux Valuers, #182, #184, #186 et #188, et deux réglages à l'écran de l'instance (Félix revoit
  ensuite le second : la première instance garde « tout autoriser » sur le réseau, et #112 passe avant
  l'ouverture aux Valuers) ; un ordinateur
  partagé par plusieurs personnes refuse de démarrer sans variable explicite ; les catégories
  sensibles passent à « Demander à chaque fois », mais une règle « L'agent le fait lui-même » garde
  son effet ; le logo d'Escouade à la connexion et sur « Nouveau collègue IA », les têtes des
  collègues ailleurs ; le chart Helm retiré. Ils retiennent aussi les propositions du pilotage :
  #181, #185 et #187 réduites en v1, le test de #190 d'abord, #178 coupée en deux, liste réseau
  vide par défaut, #194 et #195 plus tard.
- 5 décembre 2026 : spec 13 écrite, relue par un agent qui ne l'avait pas écrite, et proposée dans
  la PR #221 ([#219](https://github.com/wevalue-consulting/escouade/issues/219)). Le même jour, le
  pilotage la relit (« à corriger ») et elle est corrigée : l'accord ne sert que sans navigateur en
  v1, l'issue 4 est coupée en quatre (4a à 4d). Yacine tranche les questions 1, 2, 3 et 6 (capacité
  ouverte par défaut, collègues IA publiés compris, contenu extérieur jugé sur la conversation, tout
  en v1) ; le pilotage, les questions 7 à 13. La question 14 reste ouverte.
- 6 décembre 2026 : Yacine, mainteneur, demande de pouvoir parler à un collègue IA pendant qu'il
  travaille, avec une réaction pour accuser réception et une réponse possible en cours de route, et
  la met en v1, à confirmer par Félix. Spec 14 écrite le même jour
  ([#418](https://github.com/wevalue-consulting/escouade/issues/418)), relue par un agent qui ne
  l'avait pas écrite (2 bloquants, 9 points majeurs), et corrigée. L'apprentissage d'une tâche
  en la montrant dans un navigateur passe à plus tard
  ([#419](https://github.com/wevalue-consulting/escouade/issues/419)).
- 7 décembre 2026 : Yacine, mainteneur, demande une barre de gauche qui montre les collègues IA avec
  qui on parle, pas des conversations. Spec 15 écrite le même jour
  ([#502](https://github.com/wevalue-consulting/escouade/issues/502)), relue par un agent qui ne
  l'avait pas écrite (3 bloquants, 9 points majeurs), et corrigée, puis relue par la session de
  pilotage de Yacine (2 bloquants) et fusionnée (PR #504). Yacine confie à la session qui l'a écrite
  le choix de l'étape : #505 et #506 en v1, avant l'ouverture aux Valuers, #507 à #509 au pilote
  administration ([#526](https://github.com/wevalue-consulting/escouade/issues/526)). À confirmer
  par Félix.
- 7 décembre 2026 : Yacine, mainteneur, trouve le marqueur de chef d'équipe difficile à gérer et
  mal compris. Il décide de le retirer, d'autoriser la consultation par le seul droit `bot`, de
  garder « Chef d'équipe » comme un collègue IA ordinaire, et de faire passer ces issues en premier.
  Il garde le plafond de profondeur à 1. Spec 16 écrite le même jour
  ([#554](https://github.com/wevalue-consulting/escouade/issues/554)), issues #562, #563 et #564.
  Yacine confie les questions 6 à 17 à la session qui l'a écrite : ce qui est simple pour la
  personne, et Grok Bot pour repère. À confirmer par Félix.
- 7 décembre 2026 : le responsable du produit pose une exigence : le produit empêche qu'un service
  lise les données d'un autre, il ne suffit pas de le déconseiller
  ([#575](https://github.com/wevalue-consulting/escouade/issues/575)). Spec 17 écrite le même jour,
  sur le code de `main`, relu au commit `17021b1` après une revue d'agent « à corriger », puis
  corrigé après une seconde. Le même jour, le responsable du produit retient les recommandations
  de ses questions 1, 3, 8 à 12 et 17. Un point de la question 17 reste ouvert : qui administre
  l'instance du premier client.
- 7 décembre 2026 : Félix confirme les specs 14, 15 et 16 et leurs étapes, question 11 de la spec 15
  comprise. L'ordre du Project, rangé par utilité, fixe désormais le rang des issues (#588).
- 8 décembre 2026 : Yacine, mainteneur, fait analyser Grok Bot et Dots, les deux produits dont
  OpenBot reprenait les fonctions, et retient cinq specs pour les égaler : 18 à 22. Spec 22 écrite le
  même jour ([#728](https://github.com/wevalue-consulting/escouade/issues/728)) : des référents
  tiennent un collègue IA publié à leur service, les suggestions des membres passent par eux, et le
  collègue IA survit au départ de son propriétaire. Relue par un agent qui ne l'avait pas écrite
  (3 bloquants, dont deux textes qui passaient d'un service à l'autre, et 15 corrections), puis
  corrigée. À confirmer par Félix.
- 8 décembre 2026 : spec 20 écrite
  ([#726](https://github.com/wevalue-consulting/escouade/issues/726)) : un collègue IA mène un
  travail confié au-delà d'une exécution, tour après tour, avec un point de reprise, des plafonds et
  un arrêt. Relue par un agent qui ne l'avait pas écrite (3 bloquants, dont le contenu extérieur
  porté d'un tour à l'autre et la reprise après un redémarrage, et 24 corrections), puis corrigée. À
  confirmer par Félix.
- 8 décembre 2026 : spec 21 écrite
  ([#727](https://github.com/wevalue-consulting/escouade/issues/727)) : un avis par courriel, qui ne
  porte qu'un lien, part par le relais SMTP de l'instance quand un collègue IA attend la personne ;
  puis Tchap, où l'on reçoit ces avis, écrit à un collègue IA et décide une carte. Elle passe avant
  les specs 19 et 20. Relue par un agent qui ne l'avait pas écrite (1 bloquant, la liaison d'un
  compte Tchap, et 19 corrections), puis corrigée. À confirmer par Félix.
- 8 décembre 2026 : spec 19 écrite
  ([#725](https://github.com/wevalue-consulting/escouade/issues/725)) : un courriel reçu, un fichier
  déposé dans Fichiers ou une ligne Grist lance l'objectif d'un collègue IA, par une relève faite
  par Escouade ; le contenu arrivé n'accorde rien. Relue par un agent qui ne l'avait pas écrite (2
  bloquants : Fichiers hors session avec ProConnect, et la boîte ouverte sans la personne ; 14
  corrections), puis corrigée. Sa question 3 se tranche entre Félix et Yacine.
- 8 décembre 2026 : spec 18 écrite
  ([#724](https://github.com/wevalue-consulting/escouade/issues/724)) : un collègue IA rend un texte
  en `.odt` ou `.docx`, un tableau en `.ods`, `.xlsx` ou `.csv`, et un PDF, au modèle de document de
  l'instance, sans service en ligne. Relue par un agent qui ne l'avait pas écrite (4 bloquants, dont
  un fichier rendu dans un groupe hors du contrôle du partage privé et l'absence de Chromium dans le
  serveur de la composition ; 15 corrections), puis corrigée. À confirmer par Félix.
- 8 décembre 2026 : Yacine, mainteneur, décide que dans un groupe seuls les collègues IA légitimes
  répondent à un message, qu'il y ait une personne ou plusieurs, ou bien ceux qu'on nomme. Spec 23
  écrite le même jour ([#734](https://github.com/wevalue-consulting/escouade/issues/734)) : le
  routeur de l'accueil choisit aussi qui répond dans un groupe, un message entre personnes ne fait
  répondre aucun collègue IA, et l'on nomme un, plusieurs ou tous les collègues IA. Relue par un
  agent qui ne l'avait pas écrite (4 bloquants, dont une personne qui pouvait passer pour un
  collègue IA et un texte du modèle montré à l'écran, et 19 corrections), puis corrigée. Relue une
  seconde fois (1 bloquant, deux personnes de même nom que rien ne distinguait, et 7 corrections),
  puis corrigée : un repère par personne, posé par le serveur, et l'issue 1 coupée en deux. À
  confirmer par Félix.
- 8 décembre 2026, le soir : Félix donne son accord aux specs 18 à 23, transmis par Yacine ; elles
  sont fusionnées le même soir (PR 729 à 733, et 735). Les questions ouvertes de chaque
  spec restent ouvertes.
- 8 décembre 2026 : Yacine, mainteneur, propose que les collègues IA lisent le droit et les
  démarches à la source, et le citent de façon vérifiable. Spec 25 écrite le même jour
  ([#764](https://github.com/wevalue-consulting/escouade/issues/764)) : Légifrance d'abord, par une
  application intégrée en lecture seule, ouverte par l'exploitant ; chaque article cité avec sa
  version et son lien ; une mention à côté de chaque lien de la réponse (« Lu à la source »,
  « Référence vérifiée » ou « Non vérifié ») ; une copie locale où rien ne sort ; puis
  service-public, l'annuaire, les entreprises, les marchés publics et la jurisprudence par la même
  porte. Une revue d'agent la dit « à corriger » le même jour (deux bloquants : la version d'un
  article prise pour l'article, et la mention posée sur des textes que l'outil n'avait pas rendus ;
  la règle des services de la spec 17, les licences, les bancs de mutants) ; elle est corrigée. Une
  seconde revue la dit encore « à corriger » (deux bloquants : les textes entiers et les articles du
  seul Journal officiel, sans version au sens de la spec ; la mention qui jugeait l'adresse du lien
  sans montrer la référence lue ; ce qui passe par PISTE, que gère l'AIFE, les champs des outils et
  les états juridiques) ; elle est corrigée le même jour. Une troisième revue la dit « à corriger »
  (un bloquant : des règles tirées de la forme des identifiants, fausses pour les articles de loi ;
  elles se fondent désormais sur ce que l'API dit avoir rendu, et la mention sur le lien permanent
  rendu) ; elle est corrigée le même jour, avec les données non opposables, les consultations, les
  prestataires des sources suivantes et les mesures nominatives du JORF. Une quatrième revue la dit
  « OK » ; ses corrections (le Swagger cité, ancien, et la base du bac d'essai ; la raison de
  `readTools` ; les relances du magasin ; le plafond) sont prises le même jour. À confirmer par
  Félix.
- 10 décembre 2026 : Félix confirme la spec 25, transmis par Yacine ; ses propositions, palier et
  étape compris, sont retenues telles qu'écrites ; le lot reste une proposition
  ([commentaire de la PR 766](https://github.com/wevalue-consulting/escouade/pull/766#issuecomment-7584223303)).

## Gabarit

Chaque spec suit les mêmes sections, dans cet ordre : Pourquoi ; Objectifs et non-objectifs ; Ce qui
existe déjà ; Ce qu'on ajoute ; Autres voies écartées ; Risques et mesures ; Questions ouvertes ;
Terminé quand ; Découpage en issues. Une section sans contenu le dit (« Aucune. »).

## Règles

- **Questions ouvertes.** Une question qui porte une proposition se tranche avec elle, sauf avis
  contraire d'un mainteneur dans l'issue concernée. Une question sans proposition se tranche dans
  l'issue avant de coder la partie qu'elle touche.
- **Terminé quand.** Chaque critère se vérifie par un test, une démonstration ou un document publié.
  Chaque fonction livrée met à jour sa page du guide (`docs/guide/`) dans le même commit (CLAUDE.md).
- **Zone sensible.** Le découpage marque une issue qui touchera une zone sensible de `CLAUDE.md` ; sa
  PR portera le label `zone-sensible`.
- **Niveau de détail.** Une spec dit quoi et pourquoi. Les noms qui existent déjà dans le code sont
  donnés tels quels. Un nom nouveau (variable, table, colonne, clé, route) donné par une spec est une
  proposition : l'issue le confirme ou le change, et le dit. Les clés du paquet suivent son format,
  en anglais (`system_prompt`, `role_description`) ; les textes lus par une personne sont en
  français.

## Vocabulaire

Les mots de l'interface suivent le
[glossaire](../souverainete/glossaire-interface.md). Ceux-ci ont un sens précis dans les specs.

| Mot | Sens | Dans le code |
|---|---|---|
| Agent, la personne | La personne, agent public ou salarié, qui utilise Escouade. « La personne » est un synonyme, employé quand « agent » prête à confusion. Jamais un programme, sauf dans « sous-agent », « agent externe » et les noms du code (`agent`, `agent-computer`). | `user`, `person` |
| Agent externe | Un programme d'un autre éditeur, branché par adresse, auquel Escouade passe des demandes. | |
| Collègue IA | Un assistant configuré dans Escouade : rôle, consignes, outils, modèle. | `Bot`, `agent` |
| Assistant général | Le premier collègue IA du paquet par défaut. Il fait le travail courant et consulte les spécialistes au lieu de renvoyer vers eux (décision D12, #1346). | `general-assistant` (paquet) |
| Chef d'équipe | L'ancien collègue IA du paquet par défaut qui répartissait une demande entre les spécialistes. Ce n'est plus un rôle marqué (spec 16), et le paquet par défaut ne le livre plus (décision D12, #1346). | `chef-equipe` (ancien paquet) |
| Spécialiste | Un collègue IA qu'un autre consulte. | |
| Équipe | Les collègues IA qu'un collègue IA peut solliciter, c'est-à-dire ses droits `bot`. | droits `bot` (`botsReachableFrom`) |
| Passage de relais | Un collègue IA en fait intervenir un autre, qui répond plus tard dans la conversation. | `message_bot`, `handoff` |
| Sous-agent | Une nouvelle exécution d'un collègue IA, lancée par lui pour une partie de son travail ; il attend sa réponse. | `run_subagent` |
| Consultation | Un appel de `run_subagent` qui lance l'exécution d'un collègue IA que le demandeur peut solliciter, au lieu d'une copie de lui (specs 01 et 16). | `run_subagent`, paramètre `colleague` |
| Fil | La trace, en lecture, de l'exécution d'un sous-agent ou d'une consultation. Ce n'est pas une conversation ; son libellé dans l'interface suivra le glossaire. Les specs 14 et 15 disent aussi « fil » pour le fil d'exécution d'une conversation, jamais à l'écran. | `thread` du sous-agent ; `thread` d'une conversation |
| Chaîne | Tout ce qu'une demande de l'agent déclenche : consultations, relais, actions, validations. | à créer (spec 01) ; sans rapport avec le `rootTaskId` de la télémétrie |
| Tour | Tout ce qu'un collègue IA fait pour répondre à un message, jusqu'à sa réponse. « Par réponse », dans le code, veut dire par tour. | `run`, `turn` |
| Pas | Un appel au modèle dans un tour, avec les outils qu'il demande ; un tour en compte plusieurs. | `step` |
| Porte d'admission | L'endroit où le serveur accepte ou refuse un tour avant qu'il commence. Il y en a deux : celle des tours lancés depuis le navigateur, et celle des tours lancés sans navigateur (consultation, relais, reprise, routine). « Porte » ne s'emploie jamais seul. | `governRun` (`server/src/admin/gate.ts`), `serverTurnAdmission` (`server/src/agents/turn-admission.ts`) |
| Porte de chaque appel | Le contrôle refait avant chaque appel d'outil : droits, validation, liste blanche. | `server/src/plugins/plugin-store/calls.ts` |
| Validation | La réponse de l'agent à une carte de validation, avant une action. | `approval` |
| Écriture | Toute action qui crée, modifie, envoie ou supprime. Une lecture ne change rien. | `effect: "write"` (`classifyTool`) |
| Message de refus | Un message en français qui dit ce qui est refusé, pourquoi, et quoi faire. Jamais un code d'erreur seul. | `REFUSAL_MARKER` |
| Registre | Le journal d'audit de l'instance : qui a fait quoi, pour qui, quand. | `audit_events` |
| Règles d'action | Ce qu'un collègue IA fait sans demander, après validation, ou jamais. | `approvals`, `boundary rules` |
| Droit | Ce qu'un administrateur accorde à un collègue IA : une application, une compétence, un autre collègue. | `grant` |
| Accord | La permission qu'une personne donne à un collègue IA de se connecter à un site avec l'un de ses identifiants enregistrés, sans formulaire (spec 13). Ce n'est pas un droit : la personne le donne, pour elle seule. | `saved_login_grants` (à créer) |
| Message en attente | Un message que la personne envoie pendant qu'un collègue IA travaille. Il lui est remis entre deux pas, ou part dans le tour suivant (spec 14). | file de `app/src/components/channels/composer/queue.ts` ; `queued_messages` (à créer) |
| Réaction | Un émoji posé sur un message : 👀 par Escouade quand le collègue IA a lu le message, ou une réaction d'une liste fixe par le collègue IA (spec 14). | `message_reactions` (à créer) |
| Conversation avec un collègue IA | Tout ce qu'une personne et un collègue IA se sont dit, seuls tous les deux. Une par personne et par collègue IA ; elle est faite de sujets (spec 15). | |
| Sujet | Une partie de la conversation avec un collègue IA : ce qu'on appelait une conversation avec un seul collègue IA (spec 15). Le sujet en cours est celui où la personne a écrit en dernier à ce collègue IA. | `channels` d'un seul collègue IA |
| Application | Un service branché dans Administration > Applications, qui donne des outils. | `plugin`, `connector`, serveur MCP |
| Administration | « Administration > … » désigne le menu de l'administrateur dans l'interface ; « une administration », un organisme public client. | |
| Service | Un ensemble d'agents d'une administration dont les données ne doivent pas atteindre un autre ensemble : une direction, un service, un bureau. La spec 17 le définit comme un groupe de l'annuaire que l'exploitant déclare comme service (question 1, décidée le 7 décembre 2026). | `users.groups` ; `OPENBOT_SERVICES` (proposé) |
| Instance à services | Une instance où l'exploitant déclare au moins un groupe de l'annuaire comme service. Les règles de la spec 17 y valent par défaut. Une instance qui déclare n'avoir qu'un service, toute l'instance (`OPENBOT_SERVICES=instance`), n'en est pas une : elle garde le comportement d'aujourd'hui, sauf ce qui vaut sur toute instance. Cela fait deux règles : jamais le compte d'un autre (#601, question 8 de la spec 17) ; un collègue IA « Isolé » publié ne travaille plus, pour les autres, dans les sessions de son propriétaire (#605). | `OPENBOT_SERVICES` (proposé) |
| Brique | Un service numérique de l'État qu'on branche comme application : Grist, Docs, plus tard Fichiers, Tchap, Visio. | |
| Compétence | Des consignes réutilisables, avec les outils qu'elles demandent. | `skill` |
| Brancher, connecter | Un administrateur branche une application sur l'instance ; une personne y connecte son propre compte. | |
| Paquet de l'instance | Le dossier YAML de collègues et de compétences que le serveur charge au démarrage. Le paquet par défaut, `examples/service-public`, sert quand le déploiement n'en nomme pas d'autre. | `tenant-package` |
| Jeton | Unité de texte que compte un fournisseur de modèles. À ne pas confondre avec un jeton d'accès, qui prouve l'identité d'une personne auprès d'une application. | `tokens`, `access_token` |
| Ordinateur du collègue IA | L'environnement isolé où un collègue IA lance un navigateur ou un shell. | `computer`, `agent-computer` |
| Bac à sable public | L'instance de démonstration ouverte aux visiteurs du site (spec 04). Le mode bac à sable est le réglage qui la restreint. Jamais « bac à sable » seul, pour ne pas confondre avec l'ordinateur du collègue IA. | à créer |
| Escouade | Ce fork. OpenBot est le projet d'origine (MIT). | `openbot` dans les noms |
| Première instance | Le premier déploiement d'Escouade, utilisé par les Valuers ([#19](https://github.com/wevalue-consulting/escouade/issues/19)), configuré dans son dépôt privé, qui porte aussi la configuration du bac à sable public. Son fournisseur de modèles est choisi dans ce dépôt privé. | |
| Albert | Le service de modèles de l'État, opéré par la DINUM (direction interministérielle du numérique). | |
| La Suite numérique | Les outils collaboratifs de l'État : Docs, Fichiers, Tchap, Visio, Grist. | |
| ProConnect | Le fournisseur d'identité des agents publics. | `PROCONNECT_*` |
| Zone sensible | Une partie du code (authentification, validations, sortie réseau, migrations…) dont une PR attend une revue d'agent explicite, faite par une session qui n'a pas écrit le code. La liste est dans `CLAUDE.md`. | label `zone-sensible` |
| Valuer | Un consultant de WeValue Consulting, utilisateur de la première instance. | |
| Besoin | Ce qu'une personne doit pouvoir faire, avec la preuve qu'elle y arrive. Seule une personne de l'équipe crée ou change un besoin (`docs/cap.md`, décision D10 de `docs/decisions.md`). | type d'issue Besoin |
| Fonction | Ce que le produit fait pour servir un besoin ; elle renvoie à sa spec. Une sous-issue de son besoin. | type d'issue Fonction |
| Tâche | Le travail, sous une fonction ou directement sous un besoin. Une session prend des tâches, jamais un besoin ni une fonction. | type d'issue Tâche, ou Bug |
| Horizon | Quand une carte compte : « Maintenant », « Ensuite », « Plus tard ». Il se pose sur le besoin, et ses fonctions et tâches en héritent (sauf le palier E, toujours « Plus tard »). Une session ne prend que les cartes « Maintenant », et celles du palier A. | champ Horizon |
| Pari | Un besoin à l'horizon « Maintenant » (`docs/cap.md`). | |
| Étape | L'ancien jalon dans le Project : v1 (première instance, `docs/v1.md`), pilote administration, plus tard. Il reste lisible et ne décide plus de rien depuis la décision D6 ; l'horizon le remplace. | champ Étape |
| Lot | Le chantier technique, d'après les « Lots suivants » de `docs/souverainete/plan-retrait-intelligence.md` ; « hors lot » sinon. Les numéros des lots diffèrent entre ce plan et le `README.md` du dépôt : on les nomme. Le catalogue (spec 02) est rangé en briques publiques parce que ses fiches travaillent dans ces briques. | champ Lot |
