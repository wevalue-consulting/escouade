<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 19 · Réagir à ce qui arrive : courrier, dépôts, tableaux

Statut : proposée, **accord de Félix le 8 décembre 2026**. Écrite le 8 décembre 2026
([#725](https://github.com/wevalue-consulting/escouade/issues/725)), puis relue le même jour par un
agent qui ne l'avait pas écrite (« à corriger ») et corrigée. Yacine, mainteneur, l'a retenue le
même jour parmi cinq specs tirées d'une analyse de deux produits de référence d'OpenBot, Grok Bot et
Dots. Les références au code sont relues sur `main` au commit `12d535a`.

Palier proposé : B, l'agent du client. Étape proposée : pilote administration ; l'issue 1, qui
décrit et range ce qui est déjà livré, en v1. Lot : briques publiques pour les issues 2 et 4 (Grist,
Fichiers), hors lot pour les issues 1, 3 et 5.

Dans cette spec, un **objectif** est ce que l'écran **Objectifs** d'un collègue IA montre
(`app/src/routes/_authed/_app/bots.$agentId.responsibilities.tsx:21`,
`app/src/components/bot-profile/activity.tsx:67`). Le code dit `responsibility`, et le glossaire
traduit encore par « responsabilité » (`docs/souverainete/glossaire-interface.md:64`). La **relève**
est un mot nouveau, proposé, au sens de « relever son courrier » : le passage où Escouade va voir
lui-même, à intervalle régulier, si quelque chose est arrivé dans une source. Ce n'est pas le
« relevé » de la spec 17, qui est un inventaire.

## Pourquoi

Le travail d'un service commence souvent par ce qui arrive. Un usager écrit à la boîte du service.
Un collègue dépose les pièces d'un dossier dans un dossier partagé. Une ligne s'ajoute au tableau de
suivi des dossiers. Deux cas d'usage, recueillis de seconde main, pourraient partir de là : un projet
de délibération à partir des pièces du dossier
([#577](https://github.com/wevalue-consulting/escouade/issues/577)), et une note d'écarts sur
l'exécution du budget, prévue comme une tâche programmée mensuelle, qui pourrait partir du dépôt de
l'export ([#578](https://github.com/wevalue-consulting/escouade/issues/578)).

Aujourd'hui, l'agent doit ouvrir la conversation et le demander. Une tâche programmée peut repasser
toutes les 15 minutes au mieux (`server/src/routines/schedule.ts:4`) : elle relit tout à chaque
passage, même quand rien n'est arrivé.

Escouade a des déclencheurs, mais pour des outils de développeurs : webhook, GitHub, Linear, Sentry,
PagerDuty (`server/src/responsibilities/triggers.ts:36-44`). Ses deux déclencheurs de messagerie
passent par des services que la spec 09 écarte : le courriel par Amazon SES, Slack par OpenTag. Rien
ne réagit à une boîte de l'organisation, à un dossier de Fichiers ni à une table Grist. Et les guides
ne parlent des déclencheurs qu'en passant.

Les deux produits de référence réagissent à ce qui arrive : onze sortes de déclencheurs chez Grok
Bot, dont le courriel, un webhook et la surveillance d'une page
([documentation](https://docs.grok.com/grok-bot/routine-triggers), consultée le 8 décembre 2026) ;
les événements d'une source connectée chez Dots
([documentation](https://learn.chatgpt.com/docs/dots/tasks-and-memory), consultée le
8 décembre 2026). Escouade offre la même fonction avec les sources de l'instance, sans rien ouvrir
vers l'extérieur.

## Objectifs et non-objectifs

Objectifs :

- Un objectif d'un collègue IA se lance quand un courriel arrive dans une boîte de la messagerie de
  l'organisation, quand un fichier est déposé dans un dossier de Fichiers, ou quand une ligne est
  ajoutée ou modifiée dans une table Grist.
- Rien de nouveau ne sort du déploiement, et aucun flux nouveau n'y entre : Escouade va voir lui-même
  dans des sources déjà branchées, avec les accès qu'il a déjà, par la porte de chaque appel.
- Ce qui arrive est un contenu non fiable. Il n'accorde aucun droit, ne vaut jamais validation, et ne
  donne accès à rien d'autre qu'à lui-même.
- Chaque tour déclenché passe la porte d'admission des tours sans navigateur : pause, droits, budget
  de jetons ([#69](https://github.com/wevalue-consulting/escouade/issues/69)). Il lit avec le
  service de la personne au moment de la lecture (spec 17), et ne part jamais au nom d'une personne
  écartée ([#663](https://github.com/wevalue-consulting/escouade/issues/663)).
- Le résultat arrive dans la conversation de l'objectif, ou, sur carte, dans un document, un fichier
  ou une table.
- Un administrateur coupe toutes les relèves d'un geste, et elles sont coupées par défaut.
- Les objectifs, les déclencheurs déjà livrés et leurs routes sont décrits dans les guides.

Non-objectifs :

- Surveiller une page web, un flux ou un réseau social.
- Recevoir du courriel sur une adresse propre à Escouade, ou par un service en nuage.
- Slack, Teams et SMS : écartés par la spec 09.
- Une boîte de service, lue pour plusieurs personnes : plus tard, à décider. La spec 22
  ([#728](https://github.com/wevalue-consulting/escouade/issues/728)) n'en traite pas, et écarte le
  compte d'un référent pour tous.
- Un travail long lancé par un déclencheur : la spec 20
  ([#726](https://github.com/wevalue-consulting/escouade/issues/726)) le renvoie elle-même à plus
  tard (sa question 1). Ici, un tour d'objectif, avec ses limites.
- Prévenir la personne hors de l'onglet : la spec 21
  ([#727](https://github.com/wevalue-consulting/escouade/issues/727)). Cette spec s'en sert.
- Lever la règle qui soumet chaque dépôt dans Docs, Fichiers ou Grist à la personne.

## Ce qui existe déjà

### Les objectifs et leur tour

- **Le tour d'un objectif** est pris dans la file partagée, sous bail
  (`server/src/responsibilities/engine.ts:84-90`). Il est sauté si le collègue IA est en pause
  (`engine.ts:113-121`). Arrêté sur une carte, il passe « en attente » (`engine.ts:176-182`).
- **Tous les tours d'un objectif partagent sa conversation** (`server/src/responsibilities/store.ts:441`).
  Un tour qui la trouve occupée attend, de plus en plus longtemps, environ neuf minutes en tout, puis
  échoue (`engine.ts:31-35`, `:183-218`).
- **Il passe la porte d'admission des tours sans navigateur** (`server/src/responsibilities/wiring.ts:103`) :
  la pause, le droit d'utiliser les collègues IA et la liste des modèles, puis le budget de jetons
  (`server/src/agents/turn-admission.ts:26-54`).
- **Les données de l'événement** arrivent au modèle comme contenu non fiable
  (`wiring.ts:172-175`). Pour les applications partagées, toute source autre que « à la main » et
  « tâche programmée », y compris une source ajoutée plus tard, compte déjà comme une entrée
  extérieure (`server/src/plugins/shared-use.ts:21-25`, `:61-66`).
- **La réponse** est écrite dans la conversation de l'objectif, puis envoyée aux canaux de
  notification de la personne (`wiring.ts:183-199`). Ces canaux (Slack, Teams, SMS) sont fermés par
  défaut : sans eux, rien ne prévient la personne d'une demande en attente
  (`docs/guide/agents.md:833-836`).
- **Un objectif se lance aussi à la main** : **Lancer maintenant**
  (`app/src/components/responsibilities/responsibility-dialog.tsx:233`,
  `POST /api/responsibilities/:id/run`, `server/src/responsibilities/routes.ts:279`).

### Les déclencheurs

- **Sept sortes** : webhook, GitHub, Linear, Sentry, PagerDuty, courriel, Slack
  (`triggers.ts:36-44`). Le filtre est étroit : des types d'événement, et un champ égal à une valeur
  (`triggers.ts:62-83`). En base, la sorte est un texte et la configuration un `jsonb`
  (`server/src/db/schema/responsibilities.ts:171-172`), que la personne modifie (`routes.ts:138-146`).
- **Une route publique**, `POST /api/events/triggers/:triggerId`, authentifiée par le secret de chaque
  déclencheur (`server/src/responsibilities/trigger-routes.ts:1-12`). Elle est montée sur toute
  instance (`server/src/app.ts:2249-2253`, `server/src/index.ts:3407-3411`), comme
  `/api/events/github` (`app.ts:2260-2266`). Un objectif en pause ou clos ne lance rien, et rien
  n'est enregistré pour être rejoué à la reprise (`trigger-routes.ts:63-70`). Une livraison déjà vue
  n'est pas relancée (`externalId`, `trigger-routes.ts:79`). Chaque livraison acceptée laisse
  `responsibility.triggered` au registre (`trigger-routes.ts:85`).
- **Le courriel** passe par Amazon SES. Sa route n'est montée qu'avec `OPENBOT_INBOUND_EMAIL_DOMAIN`
  et `OPENBOT_INBOUND_EMAIL_SNS_TOPIC_ARNS` (`server/src/responsibilities/email.ts:28-38`) ; la
  spec 09 l'écarte, et le guide du RSSI le donne fermé (`docs/guide/rssi.md:57`). **Slack** est
  refusé tant que la personne n'a pas relié son compte et que l'appairage ne vérifie pas les canaux
  (`triggers.ts:328-332`) ; lui aussi est écarté.
- **Les sortes fermées restent proposées.** L'écran offre les sept
  (`app/src/components/responsibilities/triggers.tsx:65-73`, `:644-648`). L'outil `create_trigger`
  les offre au modèle (`server/src/responsibilities/trigger-tools.ts:58-61`, `:83-93`), et crée un
  déclencheur Courriel sans route SES (`trigger-tools.ts:163-166`), que la route enregistre
  (`routes.ts:104-116`). L'application ne sait si le courriel est ouvert que déclencheur par
  déclencheur (`emailConfigured`, `routes.ts:91-92`).
- **Depuis la conversation**, le collègue IA crée un déclencheur ; la clé ne passe jamais par le
  modèle (`trigger-tools.ts:7-9`). C'est une écriture de l'application Tâches programmées
  (`server/src/plugins/catalogue.ts:1325-1338`) : elle passe sans carte sous une règle « Toujours
  ici ». Créer un déclencheur prévient l'application partagée dont l'entrée s'élargit
  (`afterExposureChange`, `routes.ts:117-133`).
- **Les guides n'en parlent qu'en passant** : à propos des cartes et des mots de l'interface
  (`docs/guide/agents.md:1454`, `:1547`), du retrait d'une personne
  (`docs/guide/administrateurs.md:1358-1361`), des erreurs et du coffre (`docs/guide/rssi.md:788`,
  `:2705`). Aucun ne décrit les objectifs ni leurs déclencheurs, et la matrice des flux du RSSI nomme
  SES, pas la route `/api/events/triggers`. Les guides disent encore « responsabilité » par endroits
  (`agents.md:833`, `:902`, `:1547`).

### Les sources

- **La messagerie de l'organisation** (IMAP et SMTP). L'accès de chaque personne est dans le coffre,
  posé par l'exploitant (`server/src/plugins/messagerie-coffre.ts:28-29`). **La boîte ne s'ouvre que
  pendant la session de la personne** : c'est une règle écrite
  (`docs/souverainete/brief-claude-code.md:91`, `docs/guide/administrateurs.md:2959-2961`,
  `docs/guide/rssi.md:52`) et tenue (`catalogue.ts:1269`,
  `server/src/plugins/plugin-store/calls.ts:482-501`, `server/src/plugins/pendant-la-session.ts`).
  Un trou est relevé par la spec 17 : une tâche lancée d'un point de suivi porte l'initiateur de la
  personne (`server/src/tasks/turn.ts:120`) et ouvre donc la boîte sans elle. Quatre lectures à la
  fois pour l'instance, une par personne, et deux connexions par personne pour les autres outils
  (`server/src/plugins/messagerie.ts:93-101`). Le registre n'en garde que les identifiants
  (`messagerie.ts:105-112`).
- **Microsoft 365 et Notion, hors session.** Décision du 4 décembre 2026 : un objectif lit la boîte
  Microsoft 365 de la personne en son absence. Le guide du RSSI décrit le risque qui reste, un tiers
  qui oriente le collègue IA en lui écrivant, et la règle qui coupe ces lectures
  (`docs/guide/rssi.md:1067-1085`).
- **Fichiers** : le compte de la personne, par les `LASUITE_OIDC_*` de Docs (`catalogue.ts:1127-1128`).
  Lecture libre ; un dépôt est soumis à la personne à chaque fois (`catalogue.ts:1165`). **Avec
  ProConnect, la connexion ne dure que quelques heures** : ProConnect ne connaît pas
  `offline_access`, `LASUITE_OIDC_SCOPES` vaut `openid`, et son jeton de rafraîchissement a une durée
  de vie courte (`docs/configuration.md:485`, `:510-512` ; `docs/guide/administrateurs.md:2431-2433`) ;
  une tâche sans la personne ne lit pas Docs (spec 05, « Jeton expiré »). Le cas #578 note
  « Fichiers : à vérifier ». Un fournisseur qui donne `offline_access`, comme Keycloak, tient la
  connexion.
- **Microsoft 365, côté fichiers** : lecture seule (`Files.Read.All`, `catalogue.ts:1032`). Aucun
  dépôt possible.
- **Grist** : un compte de service par organisation, relu à chaque usage. Sur une instance à
  services, la personne ne lit que les organisations de son service
  (`server/src/plugins/grist-config.ts:44-55`), livré par #693 (commit `5c3f668`). Chaque écriture
  est soumise à la personne (`catalogue.ts:1210`). Les webhooks de Grist sont coupés en dur
  (`docker/grist/compose.yaml:98`, vérifié par `tests/grist-compose.test.ts:116`).
- **Docs** : `create_document` est soumis à la personne à chaque fois (`catalogue.ts:1108`). Ces
  cartes sont fermées, et aucune règle ne les lève (`server/src/approvals/always-ask.ts:24-31`).

### Ce qui lit sans la personne, et comment on le coupe

- **La synchronisation de la mémoire** lit une application sans la personne par `plugins.callTool`,
  avec son propre initiateur (`server/src/memory/ingestion.ts:272-277`). Elle passe donc la porte de
  chaque appel : registre, règles, service, réserve de session. Un initiateur que le serveur ne
  connaît pas est refusé sur une application partagée (`shared-use.ts:95-99`) : un initiateur
  nouveau demanderait d'y être ajouté.
- **Les capacités** de l'administrateur s'ouvrent ou se ferment par organisation, rôle ou groupe
  (`server/src/admin/capabilities.ts:20-34`). Les points de suivi en ont une, ouverte par défaut
  (`capabilities.ts:124-138`).

### Une personne écartée

Le retrait d'une personne ne couvre pas encore ses objectifs ni leurs déclencheurs
(`docs/guide/administrateurs.md:1358-1361`) : c'est #663, dont la PR est ouverte.

## Ce qu'on ajoute

### 1. Les déclencheurs livrés, décrits et rangés (issue 1)

- **Le serveur refuse une sorte fermée** : Courriel sans la route SES, Slack sans l'appairage.
  L'outil `create_trigger` ne propose au modèle que les sortes ouvertes, et l'écran aussi. La réponse
  qui liste les déclencheurs d'un objectif dit quelles sortes sont ouvertes (champ proposé), pour que
  l'application n'ait pas à le deviner. Le code des sortes écartées reste : son retrait suit la
  spec 09.
- **Le guide de l'agent** décrit les objectifs : les créer, les mettre en pause, les lancer à la main,
  lire leur historique, leurs déclencheurs et leur filtre.
- **Le guide de l'administrateur** dit qui peut créer un déclencheur, et comment couper les lectures
  d'un objectif par une règle.
- **Le guide du RSSI** ajoute à la matrice des flux `/api/events/triggers` et `/api/events/github` :
  flux entrants, ce qu'ils acceptent, leur authentification, leurs codes de réponse et leur ligne au
  registre.
- **Le glossaire** traduit `responsibility` par « objectif », comme l'écran, et ajoute
  « déclencheur » ; les guides suivent.

### 2. La relève, et Grist (issue 2)

**La relève.** Un passage régulier, côté serveur, pour chaque déclencheur d'une source de l'instance.
Il passe par la file partagée, comme les tâches programmées (`server/src/routines/sweep.ts`) : un
seul passage à la fois par déclencheur, quel que soit le nombre de réplicas.

- **Par la porte de chaque appel.** La relève lit par `plugins.callTool`, comme la mémoire, avec
  l'initiateur de l'objectif (`responsibility`) : registre, règles, droits du collègue IA sur
  l'application, service de la personne et réserve de session s'y appliquent. Une règle
  `deny` sur `initiator.kind == "responsibility"` la coupe comme elle coupe les lectures d'un objectif.
- **Une capacité, fermée par défaut**, « Réagir à ce qui arrive » (`watchSources`, nom proposé), par
  organisation, rôle ou groupe (question 12). Fermée, aucune relève ne part, et les sortes nouvelles
  ne sont pas proposées.
- **Un curseur par déclencheur**, gardé à part de la configuration que la personne modifie : ce que
  la relève a déjà vu. La première relève pose le curseur sans rien lancer, pour que la création
  d'un déclencheur ne réveille pas tout ce qui est déjà là. Chaque élément porte un `externalId`
  propre : un arrêt au milieu d'une relève ne relance pas ce qui l'a déjà été.
- **Un tour par relève, au plus** (question 5). Il porte les éléments nouveaux, dix au plus ; le
  curseur n'avance que sur ceux-là, et le reste attend la relève suivante. Aucun tour ne part tant
  qu'un tour du même objectif est en file, en cours ou en attente d'une carte : un tour qui attend
  reprend dans la conversation qu'il a laissée.
- **Le chemin d'un événement** est celui des déclencheurs d'aujourd'hui (`deliverToTrigger`,
  `trigger-routes.ts:53-108`) : objectif en pause ou clos, filtre, tour mis en file, ligne
  `responsibility.triggered` au registre.
- **Les accès** sont ceux du propriétaire de l'objectif, relus à chaque relève. Pour une personne
  écartée, aucune relève (#663). Sur une instance à services, une source hors du service de la
  personne est refusée (spec 17).
- **La pause.** Un déclencheur ou un objectif en pause n'est pas relevé. À la reprise, le curseur est
  reposé sans rien lancer : ce qui est arrivé pendant la pause n'est pas traité, comme aujourd'hui.
- **Un échec** (accès retiré, jeton refusé, source injoignable) est écrit au registre. Au troisième
  échec de suite, le déclencheur se met en pause, avec la raison, et la personne en est prévenue
  par un avis `failure` de la spec 21 (son issue 2). Une relève n'échoue jamais en silence.
- **La fréquence** : question 2.
- **Le guide de l'agent et la matrice des flux du RSSI** disent ce que la relève lit, ce qu'elle
  garde et à quelle fréquence.

**Grist.** Un déclencheur sur une table d'un document, dans une organisation que la personne peut
lire.

- **Une ligne ajoutée** se reconnaît à son identifiant, plus grand que le curseur. L'issue vérifie
  si Grist peut reprendre l'identifiant d'une ligne supprimée.
- **Une ligne modifiée** se reconnaît à une colonne de date de mise à jour que la personne désigne
  (question 7).
- **L'événement** porte le document, la table, l'identifiant de la ligne et ses valeurs, coupées à
  la taille d'un événement (`triggers.ts:234-270`).
- **L'écran** de création choisit le document, la table et la colonne de date parmi ceux que la
  personne peut lire.

### 3. Un courriel arrivé (issue 3)

Cette partie n'existe que si la question 3 ouvre la boîte hors session.

- **La boîte** : celle de la personne, dont l'accès est dans le coffre (question 4). Le dossier :
  la boîte de réception, ou un dossier qu'elle nomme. Le curseur est l'UID du dernier message vu,
  avec l'UIDVALIDITY du dossier : si elle change, le curseur est reposé sans rien lancer.
- **Les filtres** : l'expéditeur (adresse ou domaine), un mot de l'objet, la présence d'une pièce
  jointe. Il en faut au moins un (question 5).
- **Ce que la relève lit** : l'enveloppe de chaque message nouveau, même écarté par le filtre
  (expéditeur, objet, date, Message-ID, nom des pièces jointes). Le début du texte, seulement pour un
  message qui passe le filtre.
- **Ce que l'événement garde** : l'enveloppe et le début du texte, 2 000 caractères au plus (nombre
  proposé). Le registre n'en garde que les identifiants, comme la messagerie aujourd'hui.
- **Ce que la relève ignore** : un message envoyé par la personne elle-même, ou par Escouade. Un
  collègue IA ne se relance pas avec son propre courrier.
- **Ce que le tour déclenché peut faire de la boîte** : question 3.
- **L'expéditeur trie, il ne prouve rien** (question 6) : tout courriel reste un contenu non fiable.
- **Les bornes de la messagerie** valent pour la relève : elle prend sa place dans la file des
  lectures de l'instance, après les lectures d'une personne présente, et au plus cinq déclencheurs
  de messagerie par personne (nombre proposé).
- **L'écran** de création propose les dossiers de la boîte et les filtres. **Les guides** : celui
  de l'agent, la matrice des flux du RSSI, et les trois passages qui disent la boîte réservée à la
  session (question 3).

### 4. Un fichier déposé (issue 4)

Cette partie suit la question 11 sur le fournisseur d'identité.

- **Un dossier de Fichiers** que la personne choisit. L'événement porte le nom du fichier, son type,
  sa taille, sa date et son identifiant. Le collègue IA le lit avec `read_file`, comme dans une
  conversation : Fichiers n'est pas réservé à la session.
- **Le curseur** est l'ensemble des identifiants déjà vus dans le dossier, pas une date : un fichier
  déplacé dans le dossier garde sa date de création, et doit compter comme arrivé.
- **Le jeton** est celui de la personne, rafraîchi. Refusé ou échu, le déclencheur suit la règle
  d'échec de la relève : pause et avis.
- **OneDrive** : question 9.
- **L'écran** de création choisit le dossier parmi ceux que la personne peut lire. **Les guides** :
  celui de l'agent et la matrice des flux du RSSI.

### 5. Où le résultat arrive, le lancement sur le dernier arrivé, et le réglage en conversation (issue 5)

- **Où le résultat arrive.** Par défaut, dans la conversation de l'objectif, comme aujourd'hui. Sinon,
  la personne choisit à la création un lieu : un document Docs, un dossier de Fichiers (un document
  rendu par la spec 18, [#724](https://github.com/wevalue-consulting/escouade/issues/724), compris),
  une table Grist. Le collègue IA y dépose par les outils qui existent, sur carte à chaque fois
  (question 8). Le tour attend la réponse, et la spec 21 prévient la personne qu'une carte l'attend.
  Avec ProConnect, un dépôt dans Docs ou Fichiers échoue quelques heures après la dernière connexion
  de la personne : le tour s'arrête et le dit, comme la spec 05 le prévoit, et l'avis `failure` part.
- **Lancer sur le dernier arrivé** (libellé proposé, sur le modèle de **Lancer maintenant**) lance
  l'objectif une fois sur le dernier élément qui passe le filtre : un vrai tour, avec ses cartes. Un
  filtre qui ne trouve rien le dit, avant tout tour.
- **En conversation.** `create_trigger` connaît les trois sortes nouvelles. Le collègue IA propose le
  filtre en clair. **Créer un déclencheur ouvre une carte fermée** (question 13) : il ouvre une
  lecture sans la personne, et un contenu extérieur peut pousser le modèle à le demander.
- **Le guide de l'agent** décrit le lieu du résultat, le lancement sur le dernier arrivé et la carte
  de création.

## Autres voies écartées

- **Le courriel reçu par un service en nuage** (Amazon SES ou autre) : hors de l'Union européenne ou
  hors du déploiement, écarté par la spec 09.
- **Escouade serveur de courriel**, avec une adresse par déclencheur : faire tourner et protéger un
  serveur de courriel n'est pas le métier du produit, et la boîte de l'organisation existe déjà.
- **Un webhook de Grist vers Escouade** : il est coupé en dur dans la composition de Grist. L'ouvrir
  change une protection écrite et fait appeler Escouade par Grist. La relève passe par l'API, déjà
  ouverte.
- **Un abonnement aux changements de Microsoft 365** : Microsoft appellerait une adresse publique de
  l'instance depuis ses serveurs.
- **IMAP IDLE**, une connexion ouverte en permanence par boîte : elle prend l'une des deux connexions
  de la personne, et chaque réplica en voudrait une. Plus tard, si le délai de la relève gêne.
- **Un tour par élément** : tous les tours d'un objectif partagent sa conversation. Un import de
  trente lignes ferait attendre puis échouer des tours, puis mettrait le déclencheur en pause.
- **Surveiller une page web** : elle ouvrirait une sortie vers n'importe quel site. Une tâche
  programmée qui se sert du navigateur du collègue IA, sous la politique réseau, le fait déjà.
- **Un contenu arrivé qui valide ou qui demande un droit** (« répondez OUI pour accepter ») : une
  validation vient toujours d'une personne, sur sa carte.
- **Un déclencheur courriel sans filtre** : écarté par la question 5.

## Risques et mesures

- **Un tiers oriente le collègue IA** en écrivant à la boîte ou en déposant un fichier. Mesures : le
  contenu arrive marqué non fiable ; tout dépôt, tout envoi et toute création de déclencheur passent
  par une carte fermée ; une règle d'action peut couper les lectures d'un objectif
  (`docs/guide/rssi.md:1082-1085`) ; le guide du RSSI décrit ce risque pour les trois sources, comme
  il le fait pour Microsoft 365.
- **Un contenu piégé reste dans la conversation de l'objectif**, sous les yeux du modèle aux tours
  suivants. L'accord de connexion de la spec 13, qui ne sert pas dans une conversation où est entré
  un contenu extérieur (sa condition 8), ne servira donc pas dans un objectif déclenché. Mesure : le
  guide du RSSI le dit. Un fil neuf par tour déclenché pourra se décider plus tard, si l'usage le
  demande.
- **Une boucle** : le collègue IA écrit, son écrit relance le déclencheur. Mesures : la relève ignore
  ce qu'envoient la personne et Escouade ; le plafond par heure arrête le reste.
- **Une rafale** (un import Grist, une boîte très vivante). Mesures : un tour par relève, dix
  éléments au plus ; un filtre au moins pour le courriel ; le plafond par heure ; le budget de #69,
  qui refuse le tour au-delà.
- **Des données d'usagers gardées dans l'événement.** Un événement garde jusqu'à 32 Kio
  (`triggers.ts:234`). Mesures : celui d'un courriel ne garde que l'enveloppe et le début du texte ;
  la durée de conservation des événements se fixe avec celle des conversations, quand une spec la
  pose.
- **Un accès qui expire.** Avec ProConnect, la connexion à Fichiers et à Docs ne dure que quelques
  heures. Mesures : la question 11 ; la règle d'échec de la relève, sa pause et son avis. Si la
  délégation ProConnect limitée à la session, annoncée (`docs/guide/rssi.md:1086-1087`), arrive, la
  relève de Fichiers s'arrête de la même façon, en le disant.
- **Un changement de service, une personne écartée.** Mesure : relus à chaque relève (spec 17, #663),
  et vérifiés par le « Terminé quand » des issues 2, 3 et 4.
- **Une carte qui attend sans que personne le sache.** Mesure : la spec 21. Avant elle, l'issue 5
  ne part pas, et le guide dit que le tour attend dans **Objectifs**.
- **La charge sur la messagerie de l'organisation.** Mesures : la relève passe après les lectures
  d'une personne présente, cinq déclencheurs de messagerie par personne au plus, et l'exploitant
  règle la fréquence.

## Questions ouvertes

Chacune se tranche avec sa proposition, sauf avis contraire d'un mainteneur dans #725. La
question 3 se tranche entre Félix et Yacine avant l'issue 3.

1. **Relève ou appel entrant ?** Proposition : la relève pour les trois sources. Aucun webhook de
   Grist, aucun abonnement de Microsoft, aucune connexion IMAP ouverte en permanence.
2. **À quelle fréquence ?** Proposition : toutes les 5 minutes, réglable par l'exploitant entre 2 et
   60 minutes (`OPENBOT_RELEVE_MINUTES`, nom proposé). La personne ne la règle pas.
3. **La boîte hors session.** La règle écrite réserve la boîte à la session de la personne. Une relève
   de la messagerie la rompt deux fois : le serveur ouvre la boîte sans elle toutes les 5 minutes et
   lit l'enveloppe de chaque message nouveau, même écarté par le filtre, puis il garde en base
   l'enveloppe et le début du texte de ceux qui passent ; le tour déclenché lit ensuite le message.
   Proposition :
   - un interrupteur de l'exploitant, fermé par défaut (`MESSAGERIE_HORS_SESSION`, nom proposé), dans
     l'esprit de la spec 08. Fermé, la sorte Courriel n'est pas proposée, et la boîte reste réservée
     à la session ;
   - fermé, il ferme aussi le trou relevé par la spec 17 : une tâche lancée d'un point de suivi
     n'ouvre plus la boîte sans la personne ;
   - ouvert, la relève lit ce que dit la partie 3, et le tour déclenché lit le message qui l'a lancé
     et ses pièces jointes, sur place, comme `read_attachment` aujourd'hui, sans que rien n'en parte.
     Il peut préparer un brouillon de réponse, qui suit les règles de la personne comme le brouillon
     Microsoft 365 d'un objectif aujourd'hui : il ne part pas, et la personne le lit avant tout
     envoi. Le reste de la boîte reste fermé (recherche, autres messages, classement), et l'envoi
     reste sur carte fermée ;
   - les trois textes qui disent la règle sont réécrits : `docs/souverainete/brief-claude-code.md:91`,
     `docs/guide/administrateurs.md:2959-2961` et `docs/guide/rssi.md:52`.
4. **Quelle boîte ?** Proposition : celle de la personne, dont l'accès est dans le coffre. Une boîte
   de service, lue pour plusieurs personnes, vient plus tard, à décider.
5. **Les filtres, les rafales et le plafond.** Proposition : un déclencheur courriel exige au moins un
   filtre. Un tour par relève, qui porte dix éléments nouveaux au plus, et aucun tour tant qu'un
   tour du même objectif est en file, en cours ou en attente. Le plafond compte les éléments portés :
   au plus 60 par heure et par déclencheur ; au-delà, pause et avis.
6. **L'expéditeur prouve-t-il quelque chose ?** Proposition : non. Le filtre trie ; il n'authentifie
   pas. Le guide le dit, et le tour traite tout courriel comme un contenu non fiable.
7. **Une ligne modifiée dans Grist.** Proposition : une ligne ajoutée se voit à son identifiant ; une
   ligne modifiée, seulement par une colonne de date de mise à jour que la personne désigne. Sans
   elle, le déclencheur ne réagit qu'aux ajouts.
8. **Le dépôt du résultat demande-t-il une carte à chaque fois ?** Proposition : oui, comme
   aujourd'hui. Regrouper les cartes d'un même objectif en une seule viendra plus tard, avec
   l'expérience.
9. **OneDrive.** Proposition : la même relève, par la liste des changements d'un dossier, quand
   l'application Microsoft 365 est branchée, dans l'issue 4. OneDrive ne reçoit pas de résultat :
   l'application ne lit que les fichiers. Ce sont des appels réguliers vers Microsoft sans la
   personne : ils vont à la matrice des flux du RSSI, et un mainteneur confirme ce point avant
   l'issue 4.
10. **La route publique des déclencheurs.** Proposition : elle reste montée, puisqu'elle ne répond
    qu'à un déclencheur créé, avec son secret. Le guide du RSSI la décrit (issue 1). Une variable
    pour la fermer se décidera avec l'homologation
    ([#12](https://github.com/wevalue-consulting/escouade/issues/12)).
11. **Fichiers avec ProConnect.** Sa connexion ne dure que quelques heures. Proposition : la sorte
    Fichiers n'est proposée que si le fournisseur d'identité de Docs et de Fichiers donne un
    rafraîchissement durable (`offline_access` dans `LASUITE_OIDC_SCOPES`). Sinon, elle est refusée
    à la création, avec une phrase qui dit pourquoi, plutôt qu'un déclencheur qui s'arrête chaque
    jour. Grist (compte de service) et la messagerie (accès du coffre) n'en dépendent pas.
12. **Couper toutes les relèves.** Proposition : la capacité « Réagir à ce qui arrive », fermée par
    défaut, que l'administrateur ouvre par organisation, rôle ou groupe. Les règles `deny` restent
    possibles, source par source.
13. **Créer un déclencheur depuis la conversation.** Proposition : une carte fermée (« Autoriser une
    fois » ou « Refuser »), quelle que soit la sorte : `create_trigger` entre dans `alwaysAsk` de
    l'application Tâches programmées. Créé par la personne à l'écran, il ne demande rien.

## Terminé quand

- **Issue 1.** Chaque point est vérifié par un test, et les guides sont publiés :
  - le serveur refuse un déclencheur Courriel sans la route SES, et Slack sans l'appairage ;
  - `create_trigger` ne propose que les sortes ouvertes ;
  - l'écran ne propose que les sortes ouvertes (test de composant) ;
  - les guides de l'agent, de l'administrateur et du RSSI décrivent les objectifs, les déclencheurs
    livrés et leurs routes ; le glossaire dit « objectif » et « déclencheur ».
- **Issue 2.** Chaque point est vérifié par un test d'intégration :
  - la première relève pose le curseur sans lancer de tour ;
  - une ligne ajoutée à une table Grist lance un tour et un seul, même avec deux réplicas et après
    un arrêt au milieu d'une relève ;
  - une ligne modifiée lance un tour quand une colonne de date est désignée, aucun sinon ;
  - un import de trente lignes donne trois tours, l'un après l'autre, sans échec ni pause ;
  - au-delà de 60 éléments dans l'heure, le déclencheur se met en pause, avec un avis ;
  - un objectif en pause n'est pas relevé ; à la reprise, rien de ce qui est arrivé pendant la pause
    ne lance de tour ;
  - la capacité fermée, aucune relève ne part ; une règle `deny` sur l'initiateur la coupe ;
  - une personne écartée, une organisation d'un autre service : aucun tour, et la raison au
    registre ;
  - trois échecs de suite mettent le déclencheur en pause, avec un avis `failure`.
- **Issue 3.** Chaque point est vérifié par un test, contre un serveur IMAP de test :
  - l'interrupteur fermé, la sorte Courriel est refusée, et une tâche lancée d'un point de suivi
    n'ouvre plus la boîte ;
  - un courriel qui passe le filtre lance un tour ; un autre, non, et seule son enveloppe est lue ;
  - un message envoyé par la personne ou par Escouade ne lance rien ;
  - un déclencheur sans filtre est refusé ;
  - le tour lit le message qui l'a lancé et ses pièces jointes, et rien d'autre de la boîte (refus et
    ligne au registre) ;
  - l'événement porte le texte marqué non fiable, et le registre seulement les identifiants ;
  - un changement d'UIDVALIDITY repose le curseur sans lancer de tour ;
  - aucune relève ne part pour une personne écartée ;
  - la relève reste dans les bornes de connexions de la messagerie.
- **Issue 4.** Chaque point est vérifié par un test :
  - un fichier déposé ou déplacé dans le dossier choisi lance un tour qui le lit ;
  - un jeton échu met le déclencheur en pause, avec un avis `failure` ;
  - avec `LASUITE_OIDC_SCOPES=openid`, la sorte Fichiers est refusée à la création ;
  - aucune relève ne part pour une personne écartée ;
  - si la question 9 est retenue, de même pour OneDrive.
- **Issue 5.** Chaque point est vérifié par un test, et le guide est à jour :
  - un résultat à déposer dans Docs, Fichiers ou Grist ouvre une carte fermée, et le tour attend ;
  - l'avis de la spec 21 part pour cette carte ;
  - un dépôt refusé pour une connexion échue arrête le tour, qui le dit, et l'avis `failure` part ;
  - **Lancer sur le dernier arrivé** lance un tour sur le dernier élément qui passe le filtre, et dit
    quand rien ne passe ;
  - `create_trigger` crée les trois sortes nouvelles depuis la conversation, toujours sur carte
    fermée, sans jamais montrer un accès au modèle.
- **Démonstration.** Sur une instance de test dont le fournisseur d'identité est Keycloak, un
  courriel, un fichier déposé et une ligne Grist lancent chacun un objectif, dont le résultat arrive
  au bon endroit. Le compte rendu est consigné dans la PR de l'issue 5. Le comportement avec
  ProConnect est montré par les tests du jeton échu (issues 4 et 5).

## Découpage en issues

Toutes dans `wevalue-consulting/escouade`. Palier B et étape pilote administration, sauf l'issue 1.
L'ordre proposé est celui de la liste ; le rang reste celui du Project. Les issues 2 à 4 ajoutent
chacune l'écran de création de leur sorte : elles consultent Modern Web Guidance, comme `CLAUDE.md`
l'exige. Les sortes, leurs filtres et leur lieu de résultat tiennent dans la configuration
(`jsonb`) ; il faut étendre `responsibilitySources` (`server/src/responsibilities/types.ts:4-15`),
`triggerKinds`, `KIND_LABEL` et l'énumération de `create_trigger`.

1. **Décrire les objectifs et les déclencheurs livrés, et ne proposer que les sortes ouvertes.**
   Refus du serveur, outil, écran, guides de l'agent, de l'administrateur et du RSSI, glossaire.
   Palier C, étape v1, hors lot. Zone sensible : non. Prérequis : aucun.
2. **La relève, et le déclencheur Grist.** File, porte de chaque appel, capacité, curseur, un tour par
   relève, pause, règle d'échec, plafond, Grist, son écran, guides. Palier B, pilote administration,
   briques publiques. Zone sensible : oui, migration (`server/drizzle/`) pour le curseur. Bancs de
   mutants : `mutants-grist` si l'issue change une ligne qu'il vise. Prérequis : #663 ; l'avis
   `failure` de la spec 21 (#727, son issue 2).
3. **Un courriel arrivé dans la boîte de la personne.** Interrupteur, relève IMAP, filtres, ce que
   le tour lit, le trou des points de suivi, son écran, guides. Palier B, pilote administration, hors
   lot. Zone sensible : oui, nouvel appel vers l'extérieur (la relève appelle le serveur IMAP de
   l'organisation hors de toute session). Bancs de mutants : ceux qui visent
   `server/src/plugins/plugin-store/calls.ts` (`consultation`, `invitation`, `grist`, `lasuite`,
   `vigilance`), si l'issue change une ligne qu'ils visent. Prérequis : issue 2 ; la question 3
   tranchée par Félix et Yacine.
4. **Un fichier déposé dans Fichiers, et OneDrive selon la question 9.** Relève, curseur, refus avec
   ProConnect, son écran, guides. Palier B, pilote administration, briques publiques. Zone
   sensible : oui, nouvel appel vers l'extérieur (relève hors session de Fichiers et, si retenue, de
   Microsoft 365). Bancs de mutants : `mutants-lasuite` si l'issue change une ligne qu'il vise.
   Prérequis : issue 2 ; les questions 9 et 11.
5. **Où le résultat arrive, le lancement sur le dernier arrivé, et la carte de création.** Palier B,
   pilote administration, hors lot. Zone sensible : oui, règles d'approbation (`create_trigger`
   entre dans `alwaysAsk`, que lit `server/src/approvals/always-ask.ts`). Bancs de mutants : ceux
   qui visent `always-ask.ts` (`invitation`, `lasuite`) et `server/src/plugins/catalogue.ts`
   (`compte-oauth`, `grist`, `invitation`, `lasuite`, `searxng`), si l'issue change une ligne qu'ils
   visent. Prérequis : issue 2 ; l'avis de la spec 21 (#727) pour une carte qui attend ; la spec 18
   (#724) pour un document rendu.

L'issue 2 ajoute une migration : elle suit la règle des migrations de `CLAUDE.md`, une session à la
fois. Les issues 3 et 4 rangent leur curseur dans la même table.
