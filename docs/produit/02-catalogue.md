<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 02 · Catalogue de collègues IA préconfigurés

Statut : en revue. Version d'origine validée par Yacine le 4 décembre 2026, reprise le même jour
selon les arbitrages de Félix ([#68](https://github.com/wevalue-consulting/escouade/issues/68)) et
les deux revues Elephant-Goldfish, puis selon le retour de Félix sur la PR
[#72](https://github.com/wevalue-consulting/escouade/pull/72) : format, destination et refus des
règles d'action (§1), modèle de données et consignes en deux couches (§4).

Spec 16 (7 décembre 2026, décision de Yacine confirmée par Félix le même jour) : le format du paquet n'a plus
de marqueur de chef d'équipe : `team_lead` est ignoré, `can_ask` reste. Voir la
[spec 16](16-sans-chef-d-equipe-marque.md).

Étape : pilote administration. Lot : briques publiques.

## Pourquoi

Une administration qui ouvre Escouade ne doit pas configurer ses premiers collègues IA à partir de
rien. Elle choisit des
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
- Des fiches qui autorisent une écriture sans validation.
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
  compétence (`kind: "skill"`) : il refuse exprès d'accorder un droit d'application, qui atteindrait
  le compte d'une personne sans qu'un administrateur l'ait décidé.
- **Les adresses des services sont des variables** (`${NAME}`), si bien qu'un même paquet sert en
  local, en recette et en production. Une variable absente fait échouer le chargement du paquet.
- **Un paquet par instance**, aujourd'hui `examples/service-public` par défaut.
- **Les règles d'équipe** (`approval_team_rules`, `server/src/db/schema/approvals.ts:172-200`) : des
  règles qu'un administrateur pose pour tout le monde, de la même forme qu'une règle personnelle
  (`botId`, `toolRef`, `effect`, `scope`, chacun valeur exacte ou motif `*`, et un comportement
  `allow`, `pre_approved`, `ask` ou `hand_off`). La plus stricte l'emporte, et une règle d'équipe qui
  demande ou passe la main bat toute autorisation de la personne (`server/src/approvals/policy.ts:140-144`).
  Une règle d'équipe n'a pas de genre d'action (`kind`, `server/src/approvals/types.ts:226`) : un
  `allow` d'équipe n'atteint donc jamais une suppression, un envoi, un partage, une publication, un
  paiement ni un réglage de compte (`reachesKind`, `policy.ts:67-71`), et un outil toujours soumis
  passe avant toute autorisation. La vigilance renforcée exige un accord ponctuel avant chaque
  modification, même si une règle l'autorise déjà (#810). Les refus et les actions à effectuer
  soi-même restent en vigueur.
- **Une règle d'équipe `ask` ouvre une carte fermée**. La personne peut autoriser une fois ou
  refuser. Cette règle s'applique aussi aux fiches du catalogue (spec 03, §4).
- **Les consignes d'un collègue intégré** sont une seule chaîne, `configuration.systemPrompt`
  (`server/src/agents/profile-store.ts:307-308`). Le prompt la place dans la section « rôle », juste
  après l'identité et avant les consignes propres de la personne (`server/src/copilot.ts:834-839`).
- **La colonne `agents.override`** (JSON, `server/src/db/schema/core.ts:279`) n'est ni lue ni écrite
  nulle part ; `channels.override` (l.305) non plus.

## Ce qu'on ajoute

### 1. Les fiches

- Un dossier `catalogue/` livré avec Escouade, sous EUPL, versionné avec Escouade. Une fiche est un
  petit paquet : un collègue IA ou une équipe (un chef d'équipe et ses spécialistes, spec 01), ses
  compétences et ses règles d'action, plus une description pour l'écran.
- Le format des paquets s'étend, champ par champ : le marqueur chef d'équipe et les droits `bot`
  (spec 01) ; les applications demandées, par type ; les règles d'action ; la description pour
  l'écran ; les propositions de première tâche (déjà portées par le paquet de l'instance avec la
  spec 03) ; un identifiant et une version de fiche.
- La description dit : le nom, l'avatar, ce que fait le collègue en trois lignes, les applications
  dont il a besoin (Grist, Docs, messagerie…), ce qu'il lit sans demander, ce qu'il ne fait qu'après
  validation, et trois propositions de première tâche (reprises par la spec 03).
- Une fiche désigne une application par son type dans le catalogue des applications (par exemple
  « Grist »), pas par une adresse ni par une variable du déploiement.
- Une fiche ne peut que resserrer les règles d'action de l'instance (la liste de ce qui demande
  toujours une validation, et « Vigilance renforcée » si elle est activée), jamais autoriser une
  écriture sans validation.
- **Format des règles d'action.** Chaque collègue de la fiche porte une liste `action_rules`, de la
  forme d'une règle d'équipe sans `botId`, qui sera le sien : pour chacune, l'outil (`toolRef`, par
  exemple `grist/add_records`, ou un motif `*`), l'effet, la portée et le comportement. Seuls `ask`
  (demander une validation) et `hand_off` (la personne le fait elle-même) sont admis.
- **Une fiche ne peut pas élargir les autorisations.** Les comportements `allow` et
  `pre_approved` sont interdits, même quand la vigilance renforcée est active. Une fiche ne
  modifie ni cet interrupteur ni les réglages d'équipe des validations (`approval_team_settings`).
- **Destination.** À l'installation (point 2), chaque règle est écrite dans `approval_team_rules`,
  avec `botId` égal à l'identifiant créé pour le collègue et `createdBy` égal à l'administrateur qui
  installe. Elle vaut pour toutes les personnes, comme une règle posée à l'écran Validations. Les
  règles d'une fiche s'écrivent ensemble, avec une seule ligne au journal d'audit, comme le fait déjà
  `createTeamRules` (`server/src/approvals/store.ts:537-567`).
- **Effet d'un refus au chargement : la fiche est écartée, le serveur démarre.** Une fiche fautive ne
  doit pas priver l'instance de son serveur. L'écran Catalogue la montre « écartée », avec la raison,
  et ne propose pas de l'installer : « Fiche écartée : la règle 2 autorise grist/add_records sans
  validation. Une fiche ne peut que demander une validation ou laisser la personne le faire
  elle-même. » Un test charge chaque fiche livrée et échoue si l'une est écartée : une fiche fautive
  est arrêtée par la CI avant d'être livrée.
- **Une proposition de première tâche qui ne fait pas que lire** est écartée seule, comme dans le
  paquet de l'instance (spec 03 §3) : la fiche reste installable, et l'écran Catalogue dit quelle
  proposition est écartée et pourquoi.

### 2. L'écran Catalogue

- Dans Administration, un écran Catalogue présente les fiches. Chaque fiche montre sa description et,
  pour chaque application demandée, si elle est branchée sur l'instance.
- **Installer** crée le collègue IA, ou l'équipe avec les droits `bot` du chef d'équipe, à partir de
  la fiche. Le collègue reçoit un identifiant créé à l'installation ; l'identifiant et la version de
  la fiche sont gardés comme son origine, dans la table du point 4, créée avec cette installation.
  Ses droits portent une marque propre au catalogue.
- L'installation écrit aussi les règles d'action de la fiche dans `approval_team_rules` (point 1),
  et garde leurs identifiants avec l'origine, pour qu'une mise à jour ne retire que les siennes. Une
  règle qu'un administrateur ajoute ensuite à la main sur ce collègue reste à lui. L'écran
  d'installation montre ces règles avant la confirmation. Le collègue, son origine et ses règles
  s'écrivent ensemble ou pas du tout. `createTeamRules` ouvre sa propre transaction
  (`server/src/approvals/store.ts:537-538`) : l'issue lui fait accepter celle de l'installation.
- **Une règle de fiche `ask` ouvre une carte fermée** (« Autoriser une fois » et « Refuser »),
  comme toute règle d'équipe qui demande (spec 03, §4). Avec `hand_off`, la personne effectue
  elle-même l'action.
- **Supprimer un collègue installé.** La suppression d'un collègue est douce : elle remplit
  `agent_profiles.deleted_at` et garde la ligne `agents` (`softDelete`,
  `server/src/agents/profile-store.ts:952`). Un `ON DELETE CASCADE` ne se déclenche donc jamais, et
  `botId` n'est pas une clé étrangère (`server/src/db/schema/approvals.ts:181`). La suppression d'un
  collègue installé retire donc elle-même sa ligne de `catalogue_installs` et révoque les règles de
  `rule_ids`, dans la transaction de `softDelete`.
- L'installation accorde aussi les droits d'application que la fiche demande, ce que le paquet de
  l'instance ne fait pas. C'est acceptable parce que l'installation est un geste de l'administrateur,
  sur un écran qui lui montre chaque application et chaque outil accordé avant qu'il confirme.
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

#### Les collègues installés à l'accueil

Décision de Félix le 12 décembre 2026 ([#895](https://github.com/wevalue-consulting/escouade/issues/895)).
Dans l'édition équipe, l'accueil réunit les collègues du paquet et ceux du catalogue déjà installés
et visibles par la personne. Il conserve le destinataire par défaut du service et réserve une
place au catalogue dans la sélection courte ([spec 03, §2](03-premiere-connexion.md#2-vos-collègues-ia)).
Consulter l'accueil n'installe rien et n'accorde aucun droit.

- **Choix du destinataire.** L'identifiant créé à l'installation désigne le collègue à qui écrire.
  Si deux collègues s'appellent Veille, la mention « Veille (catalogue) » distingue l'installation
  du collègue du paquet. Le nom affiché ne sert jamais à choisir une conversation.
- **Première tâche.** Une installation reprend uniquement les propositions de sa version de la
  fiche. Chaque outil demandé doit être une lecture relue, disponible pour la personne et son
  service. Un collègue peut rester visible sans proposition.
- **Lecture par un autre membre.** Pour chaque outil, la fiche doit désigner un seul lecteur
  possible parmi le porteur de la proposition et les membres qu'il peut solliciter. L'accueil
  vérifie l'accès de ce lecteur dans la même installation. Une consultation exige aussi un
  droit de sollicitation actuel et une lecture permise en consultation. Si le lecteur est
  ambigu, absent ou sans droit vérifiable, toute la proposition est masquée.
- **Exemple.** Pour « Faire le point sur les dossiers », Coordination reçoit la demande et Suivi
  lit Grist. Tout autre accès à Grist dans l'équipe est sans effet sur cette vérification.
  La disponibilité de la fiche reste soumise aux essais de #93.

### 4. La mise à jour

- **Le modèle de données.** Une table `catalogue_installs`, une ligne par collègue installé :

  | Colonne | Contenu |
  |---|---|
  | `agent_id` | clé, référence `agents.id` ; la ligne est retirée par la suppression du collègue (point 2) |
  | `install_id` | identifiant commun aux collègues d'une même installation (une équipe) |
  | `entry_id` | identifiant de la fiche |
  | `member_key` | la place du collègue dans la fiche : le chef d'équipe ou tel spécialiste |
  | `version` | la version de la fiche installée, puis la dernière appliquée |
  | `shipped` | JSON : le collègue tel que la fiche le livre à cette version, découpé en parties |
  | `rule_ids` | les identifiants des règles d'équipe écrites par la fiche pour ce collègue |
  | `installed_by` | référence `users.id`, mise à nul si la personne est supprimée |
  | `installed_at`, `updated_at` | dates |

  La table arrive avec l'installation (issue 2), et sa migration avec elle : l'origine doit exister
  dès le premier collègue installé, et une mise à jour a besoin de la version livrée comme point de
  départ. L'issue 3 n'ajoute pas de migration.
- **`agents.override` n'est pas réutilisée.** Elle n'est ni lue ni écrite, mais son nom ne dit pas ce
  qu'on y rangerait, et un JSON par collègue ne porte ni la suppression en cascade ni le lien entre
  les collègues d'une même équipe. On la laisse telle quelle ; sa suppression, avec
  `channels.override`, relève d'un ménage à part ([#133](https://github.com/wevalue-consulting/escouade/issues/133), plus tard).
- Un collègue se découpe en parties, comparées une à une : nom, avatar, modèle, chaque compétence,
  chaque outil, chaque règle d'action, chaque membre de l'équipe, et les deux couches de consignes.
  Si une nouvelle version retire un spécialiste de l'équipe, le droit `bot` est retiré et le
  spécialiste installé reste, sans équipe, jusqu'à ce que l'administrateur le supprime.
- **Les consignes ont deux couches**, rangées dans `agents.configuration`, sans migration :
  - la couche de la fiche reste dans `configuration.systemPrompt`, là où sont aujourd'hui les
    consignes d'un collègue intégré ;
  - la couche de l'administrateur va dans une nouvelle clé, `configuration.addedInstructions`.
- **Ordre d'assemblage.** La section « rôle » du prompt devient : les consignes de la fiche, puis,
  s'il y en a, les consignes ajoutées, introduites par « Consignes ajoutées par l'administration de
  ce déploiement. Là où elles contredisent celles du dessus, elles l'emportent. », puis la phrase de
  portée du rôle (`ROLE_SCOPE_GUIDANCE`) comme aujourd'hui. Les consignes propres de la personne
  suivent, inchangées. Un collègue créé à la main n'a pas de seconde couche : rien ne change pour lui.
- La page du collègue montre deux champs, « Consignes de la fiche » et « Consignes ajoutées ». Une
  mise à jour remplace la couche de la fiche et garde l'autre. Si l'administrateur a modifié la
  couche de la fiche elle-même, c'est un conflit.
- Les modifications de l'administrateur sont les parties qui diffèrent entre la version gardée et le
  collègue IA tel qu'il est. Une règle de la fiche que l'administrateur modifie ou révoque à l'écran
  Validations compte comme une modification locale.
- Quand le catalogue livre une nouvelle version, l'écran montre ce qui change entre les deux
  versions livrées. En appliquant, Escouade reporte les changements qui ne touchent pas une partie
  modifiée localement, et montre les autres sur un écran de conflit où l'administrateur choisit,
  partie par partie, entre sa version et la nouvelle. Rien n'est écrasé sans être montré.
- **Un collègue que la nouvelle version ajoute** ([#900](https://github.com/wevalue-consulting/escouade/issues/900)),
  ou une place dont le collègue a été supprimé ici, est montré avec chacun de ses droits. Il ne se crée
  que si l'administrateur le choisit et confirme chaque droit, dans la transaction de la mise à jour ;
  par défaut, il n'est pas ajouté.
- **La correction d'une compétence déjà écrite** ([#901](https://github.com/wevalue-consulting/escouade/issues/901)).
  Une compétence est partagée par tout le déploiement : sa correction (titre, résumé, consignes, outils
  déclarés) est toujours un conflit à trancher, même si rien n'a été modifié localement, et la version
  de l'administrateur est gardée par défaut. Le contenu livré est dans `shipped`, sans migration ; une
  installation plus ancienne ne l'a pas, et l'écran montre alors tout écart avec la fiche.

### 5. Premières fiches

| Fiche | Rôle | Applications | État |
|---|---|---|---|
| Équipe des subventions | Un chef d'équipe et « Suivi des subventions », avec le droit `bot` entre eux | Grist | montrable après la spec 01 et la spec 05 §1 |
| Suivi des subventions | Lit et met à jour un tableau de suivi | Grist | montrable après la spec 05 §1 |
| Veille | Suit des sources publiques et résume | recherche web ([#41](https://github.com/wevalue-consulting/escouade/issues/41)) | montrable (#41 faite) |
| Rédaction administrative | Rédige courriers, notes et comptes rendus au bon format | Docs | à venir : Docs fusionné ([#64](https://github.com/wevalue-consulting/escouade/pull/64)), pas encore branché sur une instance réelle |
| Courrier entrant | Trie, résume, propose une réponse, n'envoie jamais seul | messagerie | à venir : messagerie faite ([#5](https://github.com/wevalue-consulting/escouade/issues/5)), pas encore essayée sur une instance réelle |

Les deux fiches Grist lisent l'espace unique de l'instance : elles attendent, pour un client, le
cloisonnement entre services ([#575](https://github.com/wevalue-consulting/escouade/issues/575)).

Une fiche « à venir » n'apparaît pas dans le catalogue livré tant que son application ne fonctionne pas
sur une instance réelle : la première instance, ou celle d'une administration pilote pour une
application qui demande ProConnect (Docs, spec 05).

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
| Une fiche ajoute une autorisation permanente. | Seuls `ask` et `hand_off` sont admis ; une fiche fautive est écartée au chargement, et un test sur les fiches livrées l'arrête en CI ; l'écran d'installation affiche les règles de la fiche. |
| Une mise à jour retire une règle qu'un administrateur a posée à la main. | Une mise à jour ne révoque que les règles dont l'identifiant est dans `rule_ids`, test à l'appui. |
| Le redémarrage efface ou modifie un collègue installé depuis le catalogue. | Ni `packageId` ni marque du paquet ; test de non-régression sur la synchronisation du paquet. |
| Une installation empêche le serveur de démarrer. | Identifiant créé à l'installation ; test avec un paquet et une fiche qui décrivent le même rôle. |
| Une fiche promet une application qui ne fonctionne pas. | Colonne « État » ; une fiche n'entre dans le catalogue livré qu'après essai sur une instance réelle. |
| L'installation accorde un droit d'application qu'un administrateur n'a pas vu. | L'écran montre chaque application et chaque outil avant la confirmation. |

## Questions ouvertes

1. Qui écrit les fiches ? Proposition : l'éditeur pour le catalogue livré. Dans l'ordre : la fiche est
   écrite, ses cas d'évaluation en sont tirés (spec 06), elle est essayée sur une instance réelle, et
   elle entre au catalogue livré quand ses cas passent.
2. Des fiches par métier (RH, marchés, juridique) dès le pilote, ou par application ? Proposition : par
   application pour le pilote, parce que ce sont celles qu'on sait montrer ; des fiches par métier
   quand une administration pilote en demande une.

## Terminé quand

- La sélection courte inclut une installation visible. Une tâche d'équipe mène au bon collègue
  et disparaît si son lecteur perd l'accès ou devient ambigu. Les tests vérifient aussi le cas
  d'une installation homonyme et l'absence de proposition d'écriture.
- Installer une fiche depuis l'écran crée le collègue IA, ou l'équipe, avec un identifiant neuf, ses
  droits marqués « catalogue », sa ligne dans `catalogue_installs` et ses règles d'équipe, test à
  l'appui. Supprimer ce collègue depuis l'écran, par la suppression douce, retire sa ligne et
  révoque ses règles dans la même transaction, test à l'appui.
- Un redémarrage, avec synchronisation du paquet de l'instance, ne modifie aucun collègue installé
  depuis le catalogue et démarre même si une fiche installée décrit le même rôle qu'un collègue du
  paquet, test à l'appui.
- Une fiche dont une application manque s'installe sans ses outils, et l'écran dit lesquels manquent,
  test à l'appui.
- L'écran d'une fiche montre sa description (nom, avatar, trois lignes, applications, lectures sans
  demande, écritures après validation, trois propositions) et, avant l'installation, chaque droit
  accordé, démonstration enregistrée.
- Le catalogue livré contient l'équipe des subventions, « Suivi des subventions » et « Veille », et
  les fiches « à venir » n'y sont pas, test à l'appui.
- Une fiche qui porte une règle `allow` ou `pre_approved` est écartée au chargement, le serveur
  démarre, et l'écran Catalogue dit pourquoi, test à l'appui. Chaque fiche livrée se charge sans être
  écartée, et sans qu'aucune de ses propositions le soit, test à l'appui.
- Les règles d'action d'une fiche installée s'appliquent à son collègue : une action qu'elles visent
  ouvre une carte de validation fermée, ou demande à la personne de le faire elle-même, pour toute personne,
  test à l'appui.
- Les consignes ajoutées par l'administrateur arrivent dans le prompt après celles de la fiche, dans
  la section « rôle », test à l'appui.
- Une mise à jour montre le différentiel, reporte les changements sans conflit, garde les consignes
  ajoutées, les règles posées à la main et les autres modifications locales, et fait trancher les
  conflits, test à l'appui.
- Page du guide `docs/guide/administrateurs.md` à jour.

## Découpage en issues

Toutes dans le dépôt `escouade`.

1. Format des fiches (applications par type, règles d'action limitées à `ask` et `hand_off`,
   description), fiche écartée au chargement, dossier `catalogue/` et premières fiches montrables
   (pilote administration, zone sensible : la règle qui refuse un élargissement décide d'une
   validation). Prérequis : spec 01, issue 1 ; pour qu'une fiche entre au catalogue livré, ses cas
   de la spec 06 (issue 2), et [#41](https://github.com/wevalue-consulting/escouade/issues/41) pour
   « Veille ». [#96](https://github.com/wevalue-consulting/escouade/issues/96).
2. Écran Catalogue et installation : identifiant créé à l'installation, table `catalogue_installs`
   (migration), règles d'action écrites dans `approval_team_rules`, droits d'application montrés
   puis accordés, marque propre au catalogue (pilote administration, zone sensible
   `server/src/approvals/`, migration). Prérequis : issue 1, et la carte fermée d'une règle d'équipe
   (spec 03, issue 1a, [#132](https://github.com/wevalue-consulting/escouade/issues/132)). [#97](https://github.com/wevalue-consulting/escouade/issues/97).
3. Mise à jour avec différentiel, consignes en deux couches et écran de conflit, sans migration
   (pilote administration, zone sensible : elle révoque et réécrit des règles d'équipe). Prérequis :
   issue 2. [#98](https://github.com/wevalue-consulting/escouade/issues/98).
