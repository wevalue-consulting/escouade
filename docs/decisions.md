<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Journal des décisions

Ce qui change le [cap](cap.md) s'écrit ici : le cap lui-même, un jalon, un pari, ce qu'on ne fait
pas, ce qui passe en tête du Project, un gel, la fermeture de cartes en nombre, une règle d'équipe
(`CLAUDE.md`). Le rangement courant d'une carte dans son palier n'y entre pas.

## Les règles

- **Qui décide.** Toute personne de l'équipe : Félix, Yacine, Clément. Une session d'agent ne
  décide pas : elle propose, et peut inscrire la décision d'une personne en citant sa source
  (message, réunion, QCM). Les autres contributeurs proposent, par une issue.
- **Quand elle vaut.** Une décision vaut quand elle est écrite ici, sur `main`. La plus récente
  l'emporte : son entrée dit ce qu'elle remplace, et les autres décideurs en
  sont prévenus : demandés en relecture de la PR qui l'ajoute, cités avec @, ou par un message.
  Les 48 heures courent de là.
- **Contester.** Sous 48 heures, par un commentaire sur la PR qui l'a ajoutée, ou par une PR qui
  passe son état à « contestée » avec la raison. Sans accord 48 heures plus tard, un appel de quinze
  minutes tranche ; à défaut, la décision précédente revient. Une contestation qui touche la sécurité
  (palier A, zone sensible de `CLAUDE.md`) suspend la décision tout de suite.
- **Ce qui ne va pas ici.** Ce qui est commercial ou nominatif (client, prospect, mission, usage
  d'une instance) va dans le journal privé de l'instance, au même format.

Chaque entrée suit ce format, que lit la vue d'ensemble de l'équipe :

```
### AAAA-MM-JJ · D<n> · Titre
- **Qui** : … · **Source** : …
- **Décision** : …
- **Pourquoi** : …
- **Remplace** : … (ou « rien »)
- **État** : en vigueur | contestée | à arbitrer | remplacée par D<n>
```

Une question posée sans être tranchée prend le numéro A<n> et l'état « à arbitrer ».

## En attente

### 2026-12-14 · A1 · Ce qu'on ne fait pas pendant les paris en cours
- **Qui** : proposée par Félix, à arbitrer avec Yacine · **Source** : séance de questions du 14 décembre 2026 (question 6 du troisième tour)
- **Décision** : proposition : pas d'homologation (#12), pas de cloisonnement au-delà de l'existant, pas de travail sur les specs 24 à 26, ni sur le bac à sable public, ni sur les têtes vivantes, et les cartes du palier D en « Plus tard ». Les failles du palier A passent toujours.
- **Pourquoi** : garder le temps des sessions pour les besoins à l'horizon « Maintenant » (D5).
- **Remplace** : « Rien n'est gelé » (cap du 7 décembre 2026, consigne privée de la session de pilotage).
- **État** : à arbitrer

## Décisions

### 2026-12-14 · D1 · Les décisions se prennent par tous et s'écrivent ici
- **Qui** : Félix · **Source** : séance de questions du 14 décembre 2026, deux premiers tours
- **Décision** : les règles en tête de ce journal. Pas de point hebdomadaire : tout se décide par écrit, et un appel de quinze minutes ne sert qu'à départager une contestation.
- **Pourquoi** : les décisions vivaient dans des QCM hors du dépôt et dans des commentaires d'issues ; ni l'équipe ni les sessions ne voyaient l'ensemble.
- **Remplace** : « Yacine tranche, Félix confirme » (`docs/produit/README.md`, historique des specs) et la confirmation par Félix d'un bloc placé en tête du Project (`CLAUDE.md`).
- **État** : en vigueur

### 2026-12-14 · D2 · Un cap et un journal dans le dépôt, une vue d'ensemble chaque jour
- **Qui** : Félix · **Source** : séance de questions du 14 décembre 2026
- **Décision** : le cap vit dans `docs/cap.md`, les décisions ici, et ce qui est privé dans le dépôt de l'instance. `CLAUDE.md` fait lire le cap à chaque session. Une vue d'ensemble privée de l'équipe (cap, besoins, état, chiffres, décisions) se régénère chaque jour ouvré depuis GitHub. Les jalons datés se posent là où l'équipe gère le produit, pas dans le dépôt.
- **Pourquoi** : une seule réponse à « où en est-on ? », lisible par les personnes et par les sessions.
- **Remplace** : rien.
- **État** : en vigueur

### 2026-12-14 · D3 · Le cap en cinq lignes
- **Qui** : Félix · **Source** : séance de questions du 14 décembre 2026 (troisième tour, question 3)
- **Décision** : `docs/cap.md`, « En cinq lignes ». L'agent public reste la cible ; pour commencer, les premiers utilisateurs sont les Valuers, pour leur propre travail.
- **Pourquoi** : le produit se construisait plus vite qu'il n'était utilisé ; une preuve par de vraies personnes, sur leur propre travail, dit mieux ce qui sert.
- **Remplace** : « l'utilisateur visé est l'agent du client ; le Valuer installe et accompagne » (cap du 7 décembre 2026, consigne privée de la session de pilotage), pour les premiers utilisateurs seulement.
- **État** : en vigueur

### 2026-12-14 · D4 · L'indicateur : des parcours réussis sans aide
- **Qui** : Félix · **Source** : séance de questions du 14 décembre 2026 (troisième tour, question 4)
- **Décision** : le nombre de parcours réussis sans aide par une vraie personne, sur son propre travail, chaque semaine. La personne le déclare ; le relevé est privé. En appui, le nombre de personnes actives par semaine sur la première instance.
- **Pourquoi** : les essais sur jeux fictifs valident le développement, pas l'usage.
- **Remplace** : rien.
- **État** : en vigueur

### 2026-12-14 · D5 · Trois paris en cours, sans date
- **Qui** : Félix · **Source** : séance de questions du 14 décembre 2026 (troisième tour, question 5 ; date retirée le même jour)
- **Décision** : trois paris : « Après la réunion » réussi sans aide par trois personnes ; un traitement par lot sur des documents réels (#1059, #1077, sortis de « Plus tard ») ; une démonstration de cinq minutes sur un modèle souverain. Les cinq autres parcours de #1043 passent à l'horizon « Ensuite ». « v1 » et « Pilote administration » n'ont plus de date ; aucun jalon daté n'est écrit dans le dépôt.
- **Pourquoi** : un parcours prouvé par de vraies personnes vaut plus que sept parcours avancés en parallèle sur des jeux fictifs.
- **Remplace** : « les sept parcours avancent en parallèle, aucun ne passe en Plus tard » (QCM de Félix du 14 décembre 2026, question 1, #1043).
- **État** : en vigueur

### 2026-12-14 · D6 · Le champ Horizon, et la file des sessions
- **Qui** : Félix · **Source** : séance de questions du 14 décembre 2026 (troisième et quatrième tours)
- **Décision** : le Project porte un champ Horizon : « Maintenant », « Ensuite », « Plus tard ». Une session ne prend que les cartes « Maintenant » et celles du palier A. Le champ Étape reste lisible et ne décide plus de rien ; il sera retiré par une autre décision. Aucune carte n'est fermée.
- **Pourquoi** : une file courte, qui sert les paris en cours.
- **Remplace** : le choix des cartes par Étape et Palier seuls (`CLAUDE.md`, « Le Project »).
- **État** : en vigueur

### 2026-12-14 · D7 · Les données ouvertes en tête
- **Qui** : Félix · **Source** : QCM de Félix du 14 décembre 2026, question 3 (#1043)
- **Décision** : #873 et #874 passent en tête du Project. Elles servent la démonstration (D5).
- **Pourquoi** : une démonstration sans compte client ni connecteur à brancher.
- **Remplace** : rien.
- **État** : en vigueur

### 2026-12-14 · D8 · Le palier E en « Plus tard », des suites de revue limitées
- **Qui** : Félix · **Source** : QCM de Félix du 14 décembre 2026, question 2 (#1043, #1343)
- **Décision** : les cartes du palier E passent en « Plus tard ». Une suite de revue ne crée une issue que pour un défaut des paliers A à C.
- **Pourquoi** : le Project grossissait d'environ 108 cartes par semaine.
- **Remplace** : « un défaut trouvé hors du sujet de la PR devient une issue », sans condition.
- **État** : en vigueur

### 2026-12-14 · D9 · Des comptes de test avant un service de l'État réel
- **Qui** : Félix · **Source** : QCM de Félix du 14 décembre 2026, question 4 (#1043)
- **Décision** : les parcours s'éprouvent d'abord sur des comptes de test (ProConnect en intégration, La Suite numérique de test), pas encore dans un service de l'État réel.
- **Pourquoi** : des comptes de test se recréent à volonté et ne touchent aucune donnée réelle.
- **Remplace** : rien.
- **État** : en vigueur

### 2026-12-14 · D10 · Un besoin, ses fonctions, ses tâches
- **Qui** : Félix · **Source** : séance de questions du 14 décembre 2026 (quatrième tour)
- **Décision** : le travail se range en trois niveaux, reliés par les sous-issues de GitHub : un **besoin** (ce qu'une personne doit pouvoir faire, avec sa preuve), ses **fonctions** (ce que le produit fait pour lui), leurs **tâches**. Une tâche peut se rattacher directement à un besoin. Seule une personne de l'équipe crée ou change un besoin ; une session crée des fonctions et des tâches sous un parent. L'horizon se pose sur le besoin, et ses fonctions et tâches en héritent, sauf une carte du palier E, toujours « Plus tard ». Un pari est un besoin à l'horizon « Maintenant ». Une spec décrit une ou plusieurs fonctions, et l'issue d'une fonction renvoie à sa spec. Les cartes ouvertes sont rattachées à leur besoin ; une carte qui n'en sert aucun passe en « Plus tard » avec l'étiquette `sans-besoin`, sans être fermée.
- **Pourquoi** : rendre lisible, pour chaque carte, le besoin qu'elle sert, et piloter le produit par les besoins plutôt que par les cartes.
- **Remplace** : le champ Pari (créé et retiré le même jour) ; les parcours rangés sous #1043.
- **État** : en vigueur

### 2026-12-14 · D11 · Les besoins de départ
- **Qui** : Félix · **Source** : séance de questions du 14 décembre 2026 (quatrième tour, question 2)
- **Décision** : treize besoins. À l'horizon « Maintenant » : « Après la réunion » (#1052), « Traitement par lot » (#1059), « Un décideur public comprend en cinq minutes ce que fait Escouade » (#1348). À l'horizon « Ensuite » : « Avant la réunion » (#1053), « Conversion » (#1056), « Gardien de l'information » (#1057), « Coordination » (#1058), « Veille » (#1060), « L'agent démarre sans aide » (#1349), « L'agent se connecte avec son compte de l'État » (#1350), « Le RSSI accepte la mise en service » (#1351), « L'exploitant ouvre une instance en une semaine » (#1352), « Les données d'un service restent dans son service » (#1353). #1043 est fermée : ses parcours sont devenus des besoins. Le bac à sable public (#1355) sert « L'agent démarre sans aide » (#1349) : il vient après les paris.
- **Pourquoi** : partir des personnes qui se servent d'Escouade, et de celles qui décident de sa mise en service.
- **Remplace** : #1043, « réussir sept parcours métier ».
- **État** : en vigueur

### 2026-12-14 · D12 · Le paquet par défaut aligné sur le site, l'Assistant général pour le travail courant
- **Qui** : Yacine, confirmée par Félix · **Source** : #1346 et #1347 (14 décembre 2026) ; confirmation de Félix dans sa session de pilotage, le 14 décembre 2026 vers 18 h 20 UTC
- **Décision** : le paquet par défaut présente les collègues IA du site, avec un Accueil, sans Chef d'équipe (#1346) ; l'Assistant général fait le travail courant : comptes rendus, agenda, réunions, courriels, relances, sans un collègue IA par tâche (#1347). Les deux passent en tête du Project, devant le reste de la file. #1346 sert « Un décideur public comprend Escouade en cinq minutes » (#1348), #1347 sert « Après la réunion » (#1052).
- **Pourquoi** : la personne ne sait plus à qui parler quand chaque tâche a son collègue IA ; le site présente déjà les collègues nommés.
- **Remplace** : le Chef d'équipe en tête du paquet par défaut ; et, en partie, D7 : #873 et #874 passent juste derrière #1346 et #1347, sans changer leur ordre entre elles ni le reste de D7.
- **État** : en vigueur

### 2026-12-14 · D13 · La file de fusion : le minimum sur la PR, tout sur l'arbre qui entre dans main
- **Qui** : Félix · **Source** : sa question du 14 décembre 2026 au soir, « est-ce qu'on joue bien le minimum pour les PR, et tout uniquement quand on fait une version ? » (#1371) ; sa réponse « Oui, lance #1371 » du 14 décembre 2026 vers 22 h (heure de Paris), à « Je lance la file de fusion (#1371) ? », dans sa session de pilotage, relayée à la session qui l'inscrit
- **Décision** : `main` exige la file de fusion de GitHub. `bun scripts/equipe.ts fusionner` met la PR vérifiée dans la file au lieu de la fusionner, à la tête vérifiée ; la file rejoue toute la CI sur l'arbre exact qui entre dans `main`, et n'y fait entrer la PR que si elle est verte. Une PR ne joue plus que `contrôles` et `tests` (avec ses parts) ; l'image, le navigateur réel et les bancs Docker ne jouent que dans la file, sur `main`, la nuit et à la demande. Le passage de `main` après une fusion reste complet : le tag d'une version se pose toujours sur un passage vert du commit du journal (`CLAUDE.md`, « Versions »).
- **Pourquoi** : la CI est le goulot du projet ; chaque push de PR jouait les seize jobs. Une casse de l'image, du navigateur ou d'un banc Docker ne se voit plus qu'à l'entrée dans la file, mais toujours avant `main`.
- **Remplace** : la fusion directe en squash par `equipe.ts fusionner`, et « tout tourne à chaque passage » de l'en-tête de `ci.yml` (#218).
- **État** : en vigueur

### 2026-12-15 · D14 · Données ouvertes : l'application seule, l'entrée du serveur MCP officiel retirée
- **Qui** : Félix, sur proposition du pilote (la session de pilotage du Mac) · **Source** : [arbitrage du pilote sur #879](https://github.com/wevalue-consulting/escouade/issues/879#issuecomment-7713723992), 14 décembre 2026 vers 21 h 20 UTC ; confirmation de Félix dans sa session de pilotage (réponse à un QCM), le 15 décembre 2026 vers 8 h 35 UTC
- **Décision** : question 8 de la spec 29 : l'application « Données ouvertes » entière (#874) est le seul chemin vers les données ouvertes de l'État. L'entrée `datagouv-mcp` du catalogue, le serveur MCP officiel de data.gouv.fr (#873), est retirée (#879).
- **Pourquoi** : essayées le 14 décembre au soir sur la première instance, par deux collègues IA et sur deux questions différentes : l'application a répondu sur la qualité de l'air en 5 appels et environ 35 s, en citant le jeu, le producteur, la licence, la date et le lien ; le serveur MCP officiel, sur les budgets des communes, en 24 appels et environ 60 s. Un seul chemin vers les mêmes données, sans intermédiaire.
- **Remplace** : les deux voies derrière le même interrupteur (spec 29 §7), en attendant la question 8.
- **État** : en vigueur

### 2026-12-15 · D15 · Données ouvertes : n'appeler que les API ouvertes des services publics et des collectivités
- **Qui** : Félix, sur proposition du pilote · **Source** : [arbitrage de la session de pilotage du Mac sur #876](https://github.com/wevalue-consulting/escouade/issues/876#issuecomment-7713722815), 14 décembre 2026 ; confirmation de Félix au QCM de la session de pilotage du Mac, le 15 décembre 2026 vers 8 h 35 UTC, relayée à la session qui l'inscrit
- **Décision** : question 4 de la spec 29 : l'application « Données ouvertes » n'appelle que les API du catalogue de data.gouv.fr dont l'accès est `open` et dont le producteur porte le badge « service public » ou « collectivité territoriale », en GET seulement, avec les bornes de la spec. Une adresse privée reste refusée (#876).
- **Pourquoi** : le périmètre le plus étroit qui garde l'usage visé, les API de l'État et des collectivités. « Toutes les `open` » ouvrirait des hôtes privés lus dans un catalogue que personne ne relit ; une liste tenue dans le code serait à entretenir à chaque nouvelle API publique.
- **Remplace** : rien (la question 4 était ouverte).
- **État** : en vigueur

### 2026-12-15 · D16 · Données ouvertes : les API à clé gratuite de Sirene et Météo-France, une variable par API
- **Qui** : Félix, sur proposition du pilote · **Source** : [arbitrage de la session de pilotage du Mac sur #878](https://github.com/wevalue-consulting/escouade/issues/878#issuecomment-7714907596), 14 décembre 2026 ; confirmation de Félix au QCM de la session de pilotage du Mac, le 15 décembre 2026 vers 8 h 35 UTC, relayée à la session qui l'inscrit
- **Décision** : question 7 de la spec 29, qui nomme Sirene de l'INSEE et Météo-France : leurs API à clé gratuite s'appellent avec la clé de l'exploitant, une variable par API (`DONNEES_OUVERTES_CLE_SIRENE`, `DONNEES_OUVERTES_CLE_METEO_FRANCE`), posée dans le coffre de l'instance ; absente ou vide, l'API reste fermée (#878). Toute autre API à clé, même gratuite, n'est pas appelée. Les hôtes vers lesquels la clé part, écrits dans le code (`api.insee.fr`, `public-api.meteofrance.fr`), et jamais l'adresse que donne une fiche du catalogue, sont la proposition de la session qui l'inscrit, pas une décision de Félix.
- **Pourquoi** : chaque clé se pose, se fait tourner et se retire seule ; une API sans sa variable reste fermée ; une liste unique mêlerait plusieurs secrets dans une même valeur.
- **Remplace** : rien. D16 complète D15 pour ces deux API, sans la remplacer : D15 reste en vigueur pour toutes les autres.
- **État** : en vigueur
