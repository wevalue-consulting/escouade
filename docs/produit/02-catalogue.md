<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 02 · Catalogue de collègues IA préconfigurés

Statut : validée par Yacine le 4 décembre 2026, reprise le même jour selon la revue et les arbitrages
de Félix ([#68](https://github.com/wevalue-consulting/escouade/issues/68)), puis selon la seconde
revue. Étape : pilote administration. Lot : briques publiques.

## Pourquoi

Une administration qui ouvre Escouade ne doit pas partir d'une page blanche. Elle choisit des
collègues IA prêts pour un usage précis, déjà réglés (rôle, consignes, outils, règles d'action), et
les installe en un clic. Chaque fiche du catalogue est aussi un cas d'usage qu'on sait montrer en
démonstration.

## Objectifs et non-objectifs

Objectifs :

- Un administrateur voit les fiches disponibles, ce que chacune fait et ce dont elle a besoin, puis
  installe un collègue IA, ou une équipe, en un clic.
- Quand une fiche change, l'administrateur voit ce qui change et choisit de l'appliquer, sans perdre
  ses propres modifications.

Non-objectifs :

- Une place de marché en ligne : rien ne sort du déploiement.
- Un format à part : une fiche reprend le format des paquets, étendu par la spec 01 (marqueur chef
  d'équipe, droits `bot`) et par cette spec (règles d'action, description pour l'écran).
- Des fiches qui autorisent une action sans validation.
- Des dossiers de fiches propres à une administration : plus tard, quand une administration pilote
  en demandera.

## Ce qui existe déjà

- **Le paquet de l'instance** (`server/src/tenant-package.ts`) : un dossier YAML qui décrit des
  collègues IA, leurs compétences et les outils que chaque compétence demande. Il est chargé au
  démarrage du serveur et synchronisé en bloc, mais ne réécrit que les collègues qui portent son
  identifiant de paquet (`packageId`). Si un collègue du paquet a le même identifiant qu'un collègue
  créé à la main, le serveur refuse de démarrer.
- **Les droits d'un paquet portent sa marque** (`plugin_grants.granted_by = "tenant-package"`). Un
  redéploiement ne reprend que ces droits-là. Un paquet n'accorde aujourd'hui que des droits de
  compétence (`kind: "skill"`).
- **Les adresses des services sont des variables** (`${NAME}`), si bien qu'un même paquet sert en
  local, en recette et en production. Une variable absente fait échouer le chargement du paquet.
- **Un paquet par instance**, aujourd'hui `examples/service-public` par défaut.

## Ce qu'on ajoute

### 1. Les fiches

- Un dossier `catalogue/` livré avec Escouade, sous EUPL, versionné avec Escouade. Une fiche est un
  petit paquet : un collègue IA ou une équipe (un chef d'équipe et ses spécialistes, spec 01), ses
  compétences et ses règles d'action, plus une description pour l'écran.
- Le format des paquets s'étend pour porter les règles d'action et la description. L'extension pour
  le marqueur et les droits `bot` vient de la spec 01.
- La description dit : le nom, l'avatar, ce que fait le collègue en trois lignes, les applications
  dont il a besoin (Grist, Docs, messagerie…), ce qu'il lit sans demander, ce qu'il ne fait qu'après
  validation, et trois propositions de première tâche (reprises par la spec 03).
- Une fiche désigne une application par son type dans le catalogue des applications (par exemple
  « Grist »), pas par une adresse ni par une variable du déploiement.
- Une fiche ne peut que resserrer les règles d'action par défaut, jamais autoriser une écriture sans
  validation. Une fiche qui tente de les élargir est refusée au chargement du catalogue.

### 2. L'écran Catalogue

- Dans Administration, un écran Catalogue présente les fiches. Chaque fiche montre sa description et,
  pour chaque application demandée, si elle est branchée sur l'instance.
- **Installer** crée le collègue IA, ou l'équipe avec les droits `bot` du chef d'équipe, à partir de
  la fiche. Le collègue reçoit un identifiant créé à l'installation ; l'identifiant et la version de
  la fiche sont gardés comme son origine. Ses droits portent une marque propre au catalogue.
- Si une application manque, la fiche s'installe sans les outils correspondants, et l'écran dit
  lesquels manquent et renvoie vers Administration > Applications. Une application absente n'est donc
  pas une erreur, contrairement à une variable absente du paquet de l'instance.

### 3. La cohabitation avec le paquet de l'instance

- La synchronisation du paquet au démarrage ne touche qu'aux collègues de son `packageId` et aux
  droits de sa marque. Un collègue installé depuis le catalogue n'a ni l'un ni l'autre : un
  redémarrage ne le modifie pas et ne lui retire aucun droit.
- Comme son identifiant est créé à l'installation, il ne peut pas entrer en collision avec un
  collègue du paquet, ni empêcher le serveur de démarrer.
- Si le paquet de l'instance livre déjà un collègue au rôle proche (par exemple le chef d'équipe du
  paquet par défaut, spec 01), l'écran le signale avant l'installation, sans la refuser.

### 4. La mise à jour

- À l'installation, la version livrée de la fiche est gardée à part, pour chaque fiche installée.
- Un collègue se découpe en parties, comparées une à une : nom, avatar, modèle, chaque compétence,
  chaque outil, chaque règle d'action, chaque membre de l'équipe, et les consignes.
- Les consignes ont deux couches : celles de la fiche, et celles que l'administrateur ajoute. Une
  mise à jour remplace la couche de la fiche et garde l'autre. Si l'administrateur a modifié la
  couche de la fiche elle-même, c'est un conflit.
- Les modifications de l'administrateur sont les parties qui diffèrent entre la version gardée et le
  collègue IA tel qu'il est.
- Quand le catalogue livre une nouvelle version, l'écran montre ce qui change entre les deux
  versions livrées. En appliquant, Escouade reporte les changements qui ne touchent pas une partie
  modifiée localement, et montre les autres sur un écran de conflit où l'administrateur choisit,
  partie par partie, entre sa version et la nouvelle. Rien n'est écrasé sans être montré.

### 5. Premières fiches

| Fiche | Rôle | Applications | État |
|---|---|---|---|
| Chef d'équipe | Reçoit la demande, consulte les spécialistes, synthétise | aucune | montrable après la spec 01 |
| Suivi des subventions | Lit et met à jour un tableau de suivi | Grist | montrable après la spec 05 §1 |
| Veille | Suit des sources publiques et résume | recherche web ([#41](https://github.com/wevalue-consulting/escouade/issues/41)) | montrable après #41 |
| Rédaction administrative | Rédige courriers, notes et comptes rendus au bon format | Docs | à venir : Docs en revue ([#64](https://github.com/wevalue-consulting/escouade/pull/64)) |
| Courrier entrant | Trie, résume, propose une réponse, n'envoie jamais seul | messagerie | à venir : messagerie ([#5](https://github.com/wevalue-consulting/escouade/issues/5)) |

Une fiche « à venir » n'apparaît pas dans le catalogue livré tant que son application ne marche pas
sur l'instance WeValue.

## Autres voies écartées

1. **Installer, c'est copier, sans mise à jour** (proposition de la première revue). Plus simple : la
   fiche devient un collègue IA ordinaire. Écartée par l'arbitrage de Félix
   ([#68](https://github.com/wevalue-consulting/escouade/issues/68)) : les fiches vont changer pendant
   le pilote, ne serait-ce que pour reprendre les consignes après l'évaluation de la spec 06, et sans
   mise à jour chaque administration garderait des consignes périmées sans le savoir.
2. **Mettre les fiches dans le paquet de l'instance.** Écartée : un seul paquet par instance,
   synchronisé au démarrage ; l'administrateur ne pourrait ni choisir ni modifier sans que le
   redémarrage suivant écrase son travail.
3. **Garder l'identifiant de la fiche comme identifiant du collègue installé.** Écartée : une
   collision avec le paquet de l'instance empêcherait le serveur de démarrer, et une fiche ne
   pourrait être installée qu'une fois.
4. **Fusionner les consignes comme un seul bloc.** Écartée : toute modification locale des consignes
   ferait un conflit à chaque mise à jour. Les deux couches évitent ce cas courant.
5. **Une place de marché en ligne.** Écartée : elle ferait sortir des appels du déploiement, contre la
   règle du fork.
6. **Écraser les modifications locales à chaque mise à jour.** Écartée : l'administrateur perdrait
   ses réglages sans le savoir.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Une fusion mal faite écrase une modification locale. | Rien n'est appliqué sans être montré ; un conflit se tranche partie par partie ; tests sur des cas de conflit. |
| Une fiche élargit les règles d'action. | Refus au chargement ; l'écran d'installation affiche les règles de la fiche. |
| Le redémarrage efface ou modifie un collègue installé depuis le catalogue. | Ni `packageId` ni marque du paquet ; test de non-régression sur la synchronisation du paquet. |
| Une installation empêche le serveur de démarrer. | Identifiant créé à l'installation ; test avec un paquet et une fiche qui décrivent le même rôle. |
| Une fiche promet une application qui ne marche pas. | Colonne « État » ; une fiche n'entre dans le catalogue livré qu'après essai sur l'instance WeValue. |

## Questions ouvertes

1. Qui écrit les fiches ? Proposition : WeValue pour le catalogue livré. Dans l'ordre : la fiche est
   écrite, ses cas d'évaluation en sont tirés (spec 06), elle est essayée sur l'instance WeValue, et
   elle entre au catalogue livré quand ses cas passent.
2. Des fiches par métier (RH, marchés, juridique) dès le pilote, ou par application ? Proposition : par
   application pour le pilote, parce que ce sont celles qu'on sait montrer ; des fiches par métier
   quand une administration pilote en demande une.

## Terminé quand

- Installer une fiche depuis l'écran crée le collègue IA, ou l'équipe, avec un identifiant neuf, ses
  droits marqués « catalogue » et l'origine de la fiche, test à l'appui.
- Un redémarrage, avec synchronisation du paquet de l'instance, ne modifie aucun collègue installé
  depuis le catalogue et démarre même si une fiche installée décrit le même rôle qu'un collègue du
  paquet, test à l'appui.
- Une fiche dont une application manque s'installe sans ses outils, et l'écran dit lesquels manquent.
- Une fiche qui élargit les règles d'action est refusée au chargement, test à l'appui.
- Une mise à jour montre le différentiel, reporte les changements sans conflit, garde les consignes
  ajoutées et les autres modifications locales, et fait trancher les conflits, test à l'appui.
- Page du guide `docs/guide/administrateurs.md` à jour.

## Découpage en issues

Prérequis : l'issue « Format du paquet » de la spec 01.

1. Format des fiches (règles d'action, description, applications par type), dossier `catalogue/` et
   premières fiches montrables (pilote administration).
2. Écran Catalogue et installation, identifiant créé à l'installation, marque propre au catalogue
   (pilote administration).
3. Mise à jour avec différentiel, consignes en deux couches et écran de conflit (pilote
   administration).
