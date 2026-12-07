<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 17 · Cloisonnement entre services

Statut : arbitrée le 2026-12-07, sauf un point de la question 17. Écrite le 7 décembre 2026
([#575](https://github.com/wevalue-consulting/escouade/issues/575)). Le même jour, le responsable du
produit a posé l'exigence : **le produit empêche qu'un service lise les données d'un autre**. Il ne
suffit pas de le déconseiller. La première administration cliente aura une instance dédiée, ouverte
dans une semaine, et la propriété doit tenir avant cette ouverture. Les références au code sont
relues sur `main` au commit `17021b1`, après #560 (le registre d'un partage privé). Les numéros de
ligne, au code comme au guide, renvoient à ce commit. Certains ont bougé depuis sur `main`. Ce qui
n'a pas pu être vérifié est marqué « non vérifié ». Deux revues d'agent l'ont relue le même jour
(« à corriger », sur la PR #592), et la spec est corrigée selon leurs retours. Le même jour, le
responsable du produit a retenu les recommandations des questions 1, 3, 8 à 12 et 17. Les autres
questions portent une proposition, qui se tranche avec elles (règle du README des specs). Reste
ouvert un point de la question 17 : qui administre l'instance du premier client, et ce qu'il peut
lire tant que la question 12 n'est pas livrée.

Étape : pilote administration, avant l'ouverture de l'instance dédiée à un client (question 17).
Lot : homologation (proposé).

Mots de cette spec :

- **Service** : un ensemble d'agents d'une administration dont les données ne doivent pas atteindre
  un autre ensemble (une direction, un service, un bureau). Le code n'a pas ce mot (« Ce qui existe
  déjà », 1). La spec le définit comme un groupe de l'annuaire que l'exploitant déclare comme
  service (question 1, décidée le 2026-12-07).
- **Instance à services** : une instance où l'exploitant déclare au moins un groupe de l'annuaire
  comme service. Les règles de cette spec y valent par défaut. Une instance qui déclare n'avoir
  qu'un service, toute l'instance (`OPENBOT_SERVICES=instance`, question 3), n'en est pas une : elle
  garde le comportement d'aujourd'hui, sauf ce qui vaut sur toute instance. Cela fait deux règles :
  jamais le compte d'un autre (point 2 de « Ce qu'on ajoute », #601, question 8) ;
  un collègue IA « Isolé » publié ne travaille plus, pour les autres, dans les sessions de son
  propriétaire (#605).
- **La personne du tour** : la personne pour qui un collègue IA travaille. C'est celle qui écrit,
  celle qui a lancé la chaîne d'une consultation ou d'un relais, ou le propriétaire d'une tâche
  programmée ou d'une tâche lancée d'un point de suivi. Le code le dit pour l'ordinateur :
  « whoever the computer acts for » (`server/src/computer/computer-key.ts:17-18`).
- **Source à clé de l'instance** : une application qui lit avec une clé ou un compte unique du
  déploiement, le même pour tout le monde. Dans le catalogue, ce sont `deployment-config` (Grist,
  les collections Albert) et le jeton du déploiement d'un serveur ajouté par adresse.
- **Fuite** : un chemin par lequel une personne d'un service lit une donnée qu'une source, ou
  Escouade, ne rend qu'à un autre service. La lecture peut passer par un collègue IA ou par un écran
  d'Escouade.

## Pourquoi

L'utilisateur visé est l'agent d'une administration de l'État ou d'une collectivité. Les cas d'usage
qui attendent cette spec portent sur des données de service : une synthèse à partir des documents
d'un service (#576), une délibération (#577), le suivi de l'exécution du budget (#578), le rapport
d'orientation budgétaire (#579). Le service des finances ne montre pas son tableau de suivi au
service des ressources humaines, et l'inverse non plus.

Aujourd'hui, le cloisonnement repose sur une consigne. Le guide demande de ne mettre dans Grist que
ce que tous les agents de l'instance peuvent voir (`docs/guide/administrateurs.md:1804-1807`,
`docs/guide/rssi.md:1504-1506`). Le relevé du code trouve plus que Grist :

- un collègue IA d'équipe publié peut lire avec le compte de son propriétaire, pour quiconque lui
  parle, et aussi dans une tâche programmée qui tourne sans personne ;
- trois sortes d'applications lisent avec une clé unique de l'instance ;
- un ordinateur partagé par toutes les personnes s'accepte par une variable ;
- n'importe quel membre d'un groupe y ajoute n'importe quelle personne de l'instance, qui lit tout
  l'historique ;
- rien, dans le produit, ne sait ce qu'est un service.

## Objectifs et non-objectifs

L'exigence se tient par deux garanties :

- **G1, la lecture.** Un collègue IA ne lit une source qu'avec le compte de la personne du tour, ou
  avec une clé dont la portée ne dépasse pas un service de cette personne.
- **G2, ce qu'Escouade garde.** Rien de ce qu'Escouade garde n'est rendu par Escouade à une personne
  d'un autre service : mémoire, compétences, conversations, pièces jointes, disque de l'ordinateur,
  et ce que des personnes autres que l'administrateur lisent du registre.

Objectifs :

- Une notion de service dans le produit, tenue hors d'Escouade quand c'est possible (l'annuaire du
  client), et relue à chaque appel.
- G1 et G2 tenues par défaut sur une instance à services, au serveur : à la porte de chaque appel et
  au démarrage, jamais par une consigne.
- Un réglage qui affaiblit le cloisonnement est refusé sur une instance à services. Il ne s'accepte
  pas par écrit.
- Une preuve pour chaque source : un essai à deux comptes de deux services, en test d'intégration,
  puis une démonstration sur l'instance avant l'ouverture.
- Un chemin tenable en une semaine pour l'ouverture de l'instance dédiée (question 17).

Non-objectifs :

- **Les droits que la source donne à la personne elle-même.** Si SharePoint ouvre à un agent des
  ressources humaines un dossier des finances, le collègue IA de cet agent le lit : c'est la source
  qui en décide (question 2).
- **Les droits fins dans une source**, par exemple une ligne ou une colonne de Grist. La source les
  tient, ou l'on sépare les documents.
- **Plusieurs clients sur une même instance.** On déploie une instance par client (question 13).
- **Ce que la personne recopie elle-même ailleurs**, par courriel ou par le presse-papiers.
- **Les fonctions qu'Escouade ne retient pas** (spec 09) : Slack et Teams, les courtiers Composio et
  Arcade, l'édition personnelle. Elles sont fermées par défaut et restent hors de l'inventaire. Une
  instance à services refuse de les ouvrir (question 15).
- **La recherche sur le web public**, qui n'est pas une donnée de service.
- **Un chiffrement par service.**

## Ce qui existe déjà

### 1. Ce qu'est un « service » dans le produit aujourd'hui

- **Rien ne s'appelle service.** Une instance est une seule organisation : « `organization` has an
  empty `scope_id` and is the baseline » (`server/src/db/schema/admin.ts:29`). L'équipe, c'est
  « everybody signed in here » (`server/src/db/schema/team-bots.ts:31`). Aucune table de
  `server/src/db/schema/` n'a de colonne de service, d'organisation ou d'espace qui découpe les
  données. `deployment_packages.tenant_id` nomme le paquet de l'instance, pas un découpage.
- **Les groupes de l'annuaire.** La colonne `users.groups` est une liste de noms
  (`server/src/db/schema/core.ts:82`).
  - Seul SCIM l'écrit. Chaque groupe SCIM devient un nom, et la liste complète est réécrite à chaque
    changement (`server/src/auth/scim.ts:160-178`).
  - Une connexion ne l'écrit jamais : « Never accepted from a sign-in request »
    (`server/src/auth/index.ts:566-574`).
  - SCIM reste éteint tant que `SCIM_BEARER_TOKEN` n'est pas posée (`scim.ts:131-132`), et
    `.env.souverain.example` ne la pose pas. Sur le profil souverain, `users.groups` est donc vide
    pour tout le monde.
  - Le commentaire de `core.ts:77-80`, qui dit que rien ne lit ni n'écrit cette colonne, est périmé.
- **ProConnect ne donne pas de groupe.**
  - Les scopes par défaut sont `openid`, `email`, `given_name`, `usual_name`, `uid`, `siret` et
    `idp_id` (`server/src/config.ts:1250-1258`), et `ProConnectClaims` n'a aucun champ de groupe
    (`server/src/auth/proconnect.ts:47-57`).
  - Le `siret` désigne l'établissement, pas le service.
  - La page de ProConnect sur data.gouv.fr cite une donnée facultative, `organizational_unit`,
    l'unité d'affectation de l'agent. **Non vérifié** : ni dans la documentation des partenaires, ni
    sur un compte. Sa présence dépendrait du fournisseur d'identité de chaque agent.
- **La publication d'un collègue IA.**
  - Un collègue IA est privé ou public (`server/src/db/schema/coworker.ts:25-28`). Son propriétaire
    le publie à toute l'équipe, ou à des personnes et des groupes (`team-bots.ts:32`, `:43-61`). Un
    administrateur peut aussi l'attribuer à un groupe, ou à tous (`:63-80`).
  - `teamBotAccess` décide qui peut lui parler (`server/src/team-bots/access.ts:51-73`). La règle
    s'applique à la liste et à l'exécution (`server/src/agents/profile-store.ts:252-261`,
    `server/src/agents/runtime-agents.ts:213-224`).
  - Un administrateur passe sans filtre (`profile-store.ts:253`, `runtime-agents.ts:216`).
  - Le nom d'un groupe se tape librement : il est nettoyé, jamais comparé aux groupes connus
    (`server/src/team-bots/team-bots.ts:417-419`).
- **Les droits d'un collègue IA.** La table `plugin_grants` les range par sorte, référence et
  collègue IA, sans personne ni groupe (`server/src/db/schema/plugins.ts:997`). `decide` ne reçoit
  pas la personne (`server/src/plugins/plugin-store/calls.ts:104-108`). Le guide le dit : « Le droit
  est celui du collègue IA, pas de la personne » (`docs/guide/administrateurs.md:662`).
- **Là où les groupes servent déjà, aucun ne découpe ce qu'un collègue IA lit :**
  - les interrupteurs de fonctions, qu'un groupe ne fait qu'élargir (`admin.ts:30-33`) ;
  - la politique réseau, où une ligne de groupe remplace celle de l'organisation, sauf si
    celle-ci est verrouillée (`admin.ts:79-81`) ;
  - l'audience d'une application partagée d'un courtier, vérifiée à chaque appel
    (`server/src/plugins/shared-use.ts:109-133`, `calls.ts:932-960`). C'est le seul contrôle par
    groupe fait à la porte de chaque appel, et un précédent pour cette spec.

**Ce que ces notions ne disent pas, c'est ce qu'un collègue IA lit.** Elles décident qui lui parle.
Deux collègues IA publiés à deux groupes lisent le même espace Grist.

### 2. Qui peut joindre un collègue IA

| Collègue IA | Qui lui parle |
|---|---|
| Privé, non publié | Son propriétaire et tout administrateur |
| Publié ou attribué | Son propriétaire, les personnes et groupes de sa publication ou de son attribution, tout administrateur |
| Public, dont ceux du paquet | Toute personne connectée (`server/src/plugins/owner-grants.ts:17-18`) |

Les autres chemins ne joignent rien de plus :

- **Consultation et relais.** Ils ne visent que les collègues IA que la personne du tour voit
  (`server/src/agents/equipe.ts:65-67`, `:136-140` ; `server/src/agents/handoff.ts:393-413`).
- **Groupe.** On n'y joint que les collègues IA que voit la personne qui écrit.
- **Tâche programmée.** Elle tourne pour son propriétaire.

**La règle de fuite.** Une fuite existe quand deux conditions se réunissent :

- la donnée a une portée plus large que la personne du tour : le compte d'un autre, une clé de
  l'instance, le collègue IA lui-même, ou toute l'instance ;
- le collègue IA est joignable depuis deux services, ou par un administrateur.

On ferme donc une fuite par l'un de deux leviers : rétrécir la donnée, ou rétrécir qui peut joindre
le collègue IA.

### 3. Ce qu'un collègue IA peut lire, source par source

| Source | Portée de la donnée | Qui en décide | Fuite entre services |
|---|---|---|---|
| A. Microsoft 365, Docs, Fichiers, Notion, Messagerie | Compte de la personne du tour | La source | Non |
| B. Google Drive, serveur ajouté par adresse au compte de chacun | Compte de la personne, ou **du propriétaire** d'un collègue IA d'équipe | Administrateur (droit), propriétaire (connexion) | **Oui** |
| C. Grist | Clé de l'instance, une organisation | Exploitant (clé), administrateur (droit) | **Oui** |
| D. Collections Albert, serveur ajouté par adresse au jeton du déploiement | Clé de l'instance | Administrateur, collection par collection | **Oui**, si le collègue IA est joignable de deux services |
| E. Ordinateur du collègue IA | Personne, collègue IA « Isolé », ou instance | Exploitant (fournisseur), propriétaire (case « Isolé » et publication) | **Oui**, selon le fournisseur, la case et la publication (#605) |
| F. Mémoire, consignes de la personne | Personne | La personne | Non entre deux personnes ; à préciser pour une personne qui change de service |
| G. Conversations, pièces jointes | Conversation | Ses membres | **Oui**, par l'historique d'un groupe |
| H. Compétences partagées, compétences personnelles | Instance ; personne | Administrateur, sur demande ; la personne | **Oui**, par un texte validé ; vers l'administrateur pour une compétence personnelle |
| I. Registre | Instance | Administrateur | Vers l'administrateur, par les textes qui restent (#586, #587) ; faible ailleurs |
| J. Sous-agents, consultation, relais | Ceux de la source lue | — | Hérite de B, C et D |
| K. Tâches programmées, tours sans la personne | Ceux de la source lue | Le propriétaire de la tâche | Hérite de B, C et D, sans personne devant l'écran |

#### A. Les applications au compte de la personne

- Notion, Microsoft 365, Docs, Fichiers et la Messagerie sont marqués `askerAccountOnly`
  (`server/src/plugins/catalogue.ts:937`, `:1009`, `:1066`, `:1123`, `:1220`).
- Un dernier verrou refuse tout appel de ces applications qui partirait sur un autre compte que
  celui de la personne du tour (`another_persons_account`, `calls.ts:228-251`).
- Le collègue IA y voit ce que la source montre à la personne, rien de plus. **Pas de fuite** du
  fait d'Escouade.

#### B. Le compte du propriétaire d'un collègue IA d'équipe

- **Le compte choisi à chaque appel.** `credentialActorFor` (`team-bots/team-bots.ts:167-238`)
  choisit le compte de chaque appel. Il est branché dans le tour (`server/src/index.ts:1928-1935`),
  passé à chaque appel (`server/src/plugins/tools.ts:596-607`), puis ouvert par la porte
  (`calls.ts:1063-1069`).
- **Le cas qui fuit.** Pour un collègue IA publié, si trois conditions sont réunies, l'appel part
  sur **le compte du propriétaire**, quelle que soit la personne qui parle
  (`team-bots.ts:184-190`, en-tête `:12-13`) :
  - un administrateur a donné l'application ;
  - elle n'est pas `askerAccountOnly` ;
  - le propriétaire l'a connectée.
  Un test le fixe (`server/tests/team-bots.integration.test.ts:262-271`).
- **Les applications concernées.**
  - Google Drive : il n'est pas `askerAccountOnly` (`catalogue.ts:751-830`), et il est offert sur
    tout déploiement (`catalogueOffered`, `catalogue.ts:1356-1378`). #205 le fermera derrière une
    variable, mais ne change pas ce choix de compte.
  - Un serveur ajouté par adresse au compte de chacun, et les courtiers en mode personnel, qui ne
    sont pas retenus.
- **Le guide est inexact pour Drive.** Il écrit « avec le compte de chaque personne »
  (`administrateurs.md:2334-2339`), ce qui est faux pour un collègue IA d'équipe.
- **Fuite** : une personne des ressources humaines qui parle au collègue IA d'équipe d'un agent des
  finances lit le Drive de cet agent. Il en va de même pour une tâche programmée (K), une
  consultation (J) et tout administrateur, qui joint tous les collègues IA.

#### C. Grist

- **Une seule organisation, une seule clé.**
  - La configuration ne porte qu'une clé de compte de service et une organisation réservée
    (`server/src/plugins/grist-config.ts:29-43`). La clé est « la même pour tout le monde »
    (`catalogue.ts:1135-1137`).
  - `list_documents` lit toute l'organisation (`server/src/plugins/grist.ts:856-860`).
  - Le transport ne connaît pas la personne : `Connection` ne porte ni la personne ni le service
    (`grist.ts:240`), et « `connection.token` n'est jamais lu » (`grist.ts:1164`).
  - Escouade vérifie qu'un document est dans l'organisation (`grist.ts:524-538`). Grist ouvre aussi
    au compte de service les documents publics d'autres organisations (`rssi.md:1499-1503`).
- **Un droit par outil, pas par document.** L'administrateur accorde un outil à un collègue IA
  (`plugin_grants`). Accorder `read_records`, c'est ouvrir toute l'organisation.
- **Fuite** : tout collègue IA qui a les outils Grist lit toute l'organisation, quelle que soit la
  personne qui lui parle. Le guide le dit (`docs/guide/agents.md:703-706`).

#### D. Les collections Albert, et les serveurs au jeton du déploiement

- **Collections Albert.**
  - La clé est celle des modèles de l'instance (`server/src/plugins/albert-config.ts:39`).
  - Chaque collection donne un outil `search_collection_<id>`, qu'un administrateur accorde à un
    collègue IA (`server/src/plugins/albert-collections.ts:28-34`). Seules les collections du
    compte deviennent des outils (`:338-343`).
  - Le droit est celui du collègue IA. « Escouade ne vérifie pas que la personne a elle-même le
    droit de lire ces documents » (`administrateurs.md:660-666`).
- **Un serveur ajouté par adresse sans compte personnel** part avec le jeton du déploiement
  (`reachedAs: "deployment"`, `server/src/plugins/access.ts:498-504`).
- **Fuite** dès que le collègue IA qui tient la collection, ou le serveur, est joignable depuis deux
  services. C'est le cas d'un collègue IA public, d'un collègue IA du paquet, d'un collègue IA
  publié à l'équipe ou à deux groupes. C'est aussi le cas de l'administrateur.

#### E. L'ordinateur du collègue IA

| Fournisseur | Machine | Qui partage quoi |
|---|---|---|
| Superviseur (`COMPUTER_SUPERVISOR_URL`) | Une par personne | Les collègues IA d'une même personne se lisent par le terminal (`computer-key.ts:20-26`), mais pas ceux d'une autre personne |
| Superviseur, collègue IA « Isolé » | Une par collègue IA | Toutes les personnes qui l'utilisent partagent son navigateur, ses fichiers et ses sessions (`computer-key.ts:9-11`, `:118`) |
| Ordinateur partagé (`AGENT_COMPUTER_URL`) | Une pour l'instance | Une commande lit les dossiers et les sessions de toutes les personnes (`agent-computer/src/workspaces.ts:16-19`) |

- **L'ordinateur partagé à plusieurs personnes.**
  - Le serveur refuse de démarrer ainsi, sauf si `OPENBOT_SHARED_COMPUTER=true`
    (`server/src/config.ts:1898-1906`, phrase à `:1878`, test
    `server/tests/ordinateur-partage-plusieurs.test.ts`).
  - Le guide demande d'inscrire ce choix dans les décisions du déploiement
    (`administrateurs.md:2780-2783`). C'est une acceptation écrite, pas un refus.
  - `docs/deployment.md:65-69` le dit « acceptable pour une équipe, pas comme frontière entre
    services ».
- **Le collègue IA « Isolé ».**
  - Il n'est isolé qu'avec le superviseur (`server/src/agents/isolation.ts:24-28`) et qu'avec un
    propriétaire (`:86-88`).
  - Son ordinateur ne dépend que de lui et de son propriétaire. `runsIsolated` ne lit ni la
    personne du tour ni la publication (`isolation.ts:103-118`), et `seatOf` rend l'ordinateur du
    collègue IA quelle que soit la personne (`server/src/computer/computer-key.ts:118`, `:160-165`).
  - Voir son écran et le prendre en main, c'est autre chose : seuls son propriétaire, tout le monde
    s'il est public, et tout administrateur le peuvent (`canUseComputer`,
    `server/src/agents/computer-access.ts:18-28`).
  - **Publié**, il travaille pour chaque membre de sa publication sur l'ordinateur qui porte les
    sessions de son propriétaire. Le code le dit : « it still acts for them through its own
    governed tools » (`computer-access.ts:12-16`). Le membre ne voit pas l'écran, mais ses tours y
    tournent. C'est pour cela que l'accord de la spec 13 y est refusé (`browser_shared`,
    `server/src/passwords/grants.ts:308-319`). L'issue #605 traite ce cas à part.
  - **Public**, il met les sessions de l'un à la portée de tous (`rssi.md:78-81`). **Privé**, il met
    les sessions de son propriétaire à la portée de tout administrateur.
- **Rien ne s'efface entre deux tours.** Le disque garde les profils, cookies compris, et l'espace
  de travail (`agent-computer/src/workspace.ts:3-4`, `agent-computer/src/profiles.ts:14-17`).
  **Non vérifié** : où vont les téléchargements du navigateur.
- **Fuite** :
  - sur l'ordinateur partagé accepté par la variable, entre toutes les personnes ;
  - avec un collègue IA « Isolé » publié, des sessions du propriétaire vers les personnes de la
    publication (#605) ;
  - avec un collègue IA « Isolé » public, entre tous ses utilisateurs ;
  - avec un collègue IA « Isolé » privé, vers l'administrateur ;
  - avec le superviseur et sans « Isolé », pas de fuite entre deux personnes.

#### F. La mémoire, et ce qui est rangé par personne

- **Rangée par personne.**
  - `personal_memories.owner_user_id` est obligatoire (`server/src/db/schema/memory.ts:50-55`), et
    toute relecture filtre sur la personne (`server/src/memory/store.ts:91`).
  - Elle est chargée pour la personne du tour (`server/src/agents/agent-resolver.ts:183`).
  - Les faits de la personne vont à tous ses collègues IA. Un fait observé par un collègue IA ne va
    qu'à lui (`store.ts:50-76`).
  - Il n'y a ni mémoire d'équipe, ni mémoire d'instance. Les consignes de la personne et ses
    responsabilités sont aussi rangées par personne (`server/src/user-instructions.ts:64-72`).
- **Pas de fuite d'une personne à une autre.** Elle n'a pas de preuve pour autant :
  - le test de `server/tests/memory-store.integration.test.ts:125-136` ne couvre que le magasin ;
  - aucun test ne joue un collègue IA publié, utilisé par deux personnes de deux services.
- **Trois points restent ouverts.**
  - Ce qu'un collègue IA a lu par une source qui fuit (B, C, D) peut entrer dans la mémoire de la
    personne par `save_observed_memory` (`server/src/memory/tools.ts:148-158`). C'est une
    conséquence de B, C et D, et elle disparaît avec elles.
  - Ce fait observé n'est rattaché à aucune source (`sourceRef: null`, `tools.ts:156`). Une personne
    qui change de service le garde donc (question 6).
  - Une source de mémoire créée à la main sur un compte partagé de l'instance est acceptée
    (`server/src/memory/ingestion.ts:235-244`). Seules les sources créées d'office l'excluent
    (`:395-404`).
- **L'apprentissage** ne lit que les conversations privées de la personne
  (`server/src/apprentissage/store.ts:36-44`). Il ne propose qu'à elle
  (`server/src/db/schema/apprentissage.ts:90-92`). Son partage passe par H.

#### G. Les conversations, les groupes et les pièces jointes

- **Une conversation se lit par appartenance** (`server/src/channels/routes.ts:591-615`), et son
  fil par son propriétaire (`server/src/runtime/local-thread-platform.ts:215-224`).
- **Une conversation avec un collègue IA publié est privée à la personne.** Son propriétaire ne la
  lit pas (`team-bots.ts:9-10`).
- **Aucun outil du modèle ne lit une autre conversation.** Ce constat repose sur une recherche par
  nom d'outil, non exhaustive.
- **Une pièce jointe se lit par tout membre de la conversation**, une fois envoyée
  (`server/src/channels/attachments.ts:1413-1418`, `:1444-1460`). L'appartenance compte au moment
  de la lecture : une personne ajoutée après l'envoi la lirait aussi. Aujourd'hui, un groupe ne
  reçoit que du texte : son compositeur n'envoie que le texte et le collègue IA visé
  (`app/src/components/channels/group-chat.tsx:212-232`).
- **Un groupe accueille n'importe qui.**
  - Tout membre ajoute n'importe quelle personne connectée à l'instance, par son adresse, sans
    condition de groupe ni de service (`server/src/channels/group.ts:438-457`, `:1150-1156`).
  - La personne ajoutée « see[s] the whole shared transcript », soit les 200 derniers messages
    (`group.ts:268-275`, `:1356-1377`).
- **Ce qui retient une réponse.**
  - Dans un groupe, un collègue IA répond pour la personne qui a écrit, avec ses comptes et sa
    mémoire.
  - Avant que la réponse atteigne les autres membres, le partage privé ouvre une carte fermée à
    l'auteur : « Autoriser une fois » ou « Refuser » (`server/src/proactive/private-share.ts:1-30`).
  - Une règle « Agir sans demander » déjà enregistrée pour ce public laisse passer le partage sans
    carte (`private-share.ts:24-27`). C'est un geste, mais ancien : la personne ne voit pas ce qui
    part.
- **Fuite** : par un geste de la personne, oui. Elle ajoute un agent d'un autre service, qui lit
  l'historique, elle autorise une réponse tirée de ses sources, ou une règle ancienne l'autorise
  pour elle. Sans aucun geste, non.

#### H. Les compétences partagées, et les compétences personnelles

- **Le partage.** Une compétence apprise devient celle de l'équipe après la validation d'un
  administrateur (`server/src/apprentissage/store.ts:880-915`, route gardée par `requireAdmin`,
  `server/src/apprentissage/routes.ts:249`).
- **La portée est l'instance.**
  - Une compétence sans propriétaire est « offered to everybody »
    (`server/src/db/schema/plugins.ts:880-886`).
  - Son texte est rendu à toute personne connectée par la page des applications
    (`server/src/plugins/route-groups/servers.ts:131-132`,
    `server/src/plugins/plugin-store/skills.ts:66-90`).
- **Les garde-fous.** Avant la demande, une relecture locale signale ce qui ressemble à une donnée
  de mission, mais « Elle ne bloque rien » (`server/src/apprentissage/relecture.ts:8-10`). La
  personne coche une case, puis l'administrateur valide (`docs/guide/agents.md:927-932`).
- **Les compétences personnelles.** Une compétence qu'une personne écrit à la main est à elle et ne
  sert qu'à ses collègues IA. Mais l'administrateur lit son texte, comme celui de toutes les
  compétences d'origine autre que l'apprentissage
  (`server/src/plugins/plugin-store/skills.ts:63-71`), par la même page des applications. Les
  compétences apprises d'une autre personne lui restent cachées tant qu'elles ne sont pas
  partagées (`skills.ts:57-61`).
- **Fuite** : oui, par un texte qu'un administrateur a lu et validé. Et vers l'administrateur, par
  le texte d'une compétence personnelle écrite à la main.

#### I. Le registre

- **Réservé à l'administrateur**, par l'API (`/api/admin/audit-events`,
  `server/src/app.ts:1125-1128`) et par l'export CSV (`app.ts:1155-1180`).
- **Un appel d'application n'y laisse que des identifiants** : « A successful result is somebody's
  data […] no business in an audit row that an administrator can read » (`calls.ts:1141-1146`).
- **Depuis #560, le texte d'un partage privé n'y reste plus.**
  - `agent.handoff_offered` ne garde le texte d'un relais, ses 500 premiers caractères, que dans un
    cas : la cible est un collègue IA privé de la personne du tour, publié ou non
    (`botOfTheSamePerson`, `server/src/agents/handoff.ts:186-199`). Le collègue IA qui relaie
    n'entre pas dans la règle. Sinon, la ligne ne garde que la longueur (`handoff.ts:620-626`).
  - Dans un groupe, il faut en plus que la personne y soit seule
    (`server/src/channels/group.ts:888-891`).
  - `agent.escalated` et `agent.escalation_failed` ne gardent plus une question que d'autres
    liraient (`server/src/agents/escalation.ts:185-191`).
- **Des textes restent pourtant.**
  - Les lignes écrites avant #560 gardent le leur, et l'export CSV comme l'API le rendent encore à
    l'administrateur ([#587](https://github.com/wevalue-consulting/escouade/issues/587), ouverte).
  - La raison libre du relecteur automatique (`approval.evaluated`) peut reprendre la tâche
    ([#586](https://github.com/wevalue-consulting/escouade/issues/586), ouverte).
  - Le texte d'un relais vers un collègue IA privé de la personne du tour reste, et il peut porter
    une donnée de service.
- **Les fonctions de données des composants.** `botActivity` et `recentRefusals` lisent le registre
  de toute l'instance (`server/src/components/functions.ts:136-183`). Toute personne qui peut
  utiliser le collègue IA peut les appeler, dès qu'un administrateur a accordé la fonction au
  composant (`server/src/components/routes.ts:366`, `:426`). Elles rendent des noms de collègues IA,
  des comptes et des motifs de refus.
- **Fuite** : vers l'administrateur, par les textes qui restent. Vers une autre personne, faible, et
  seulement par un composant.

#### J. Les sous-agents, la consultation et le relais

- **La consultation** tourne au nom de la personne qui a lancé la chaîne
  (`ownerUserId: parent.actorId`, `server/src/agents/subagent.ts:423-432`). Elle ne vise qu'un
  collègue IA que cette personne voit (`equipe.ts:136-140`).
- Le collègue consulté lit avec le compte que lui donne `credentialActorFor`. La liste blanche
  admet les lectures revues d'une application à clé de service, comme Grist
  (`server/src/agents/consultation.ts:15-19`).
- **Le relais** cherche sa cible parmi les collègues IA que la personne voit (`handoff.ts:393-413`).
  Vers le collègue IA d'une autre personne, c'est la personne du tour, propriétaire de la
  conversation, qui donne son accord, par la carte du partage privé
  (`server/src/agents/handoff-tool.ts:255-260`, `server/src/agents/coordination-wiring.ts:163-177`).
- **Ni l'un ni l'autre n'ouvre de source nouvelle.** Ils héritent de B, C et D : la personne
  consulte un collègue IA qu'elle voit, qui lit le Drive de son propriétaire ou l'organisation
  Grist.

#### K. Les tâches programmées, et ce qui tourne sans la personne

- **Une tâche programmée appartient à qui l'a créée.** `create_routine` prend la personne de la
  connexion et ignore tout argument contraire (`server/src/plugins/builtin-routines.ts:522-551`). Le
  tour tourne « AS the owner » (`server/src/routines/runner.ts:91-94`).
- **Tout collègue IA en a les outils.** Les Routines sont données à tout collègue IA
  (`catalogue.ts:636-639`), donc aussi à un collègue IA d'équipe.
- **Ce qu'elle lit.** Au déclenchement, sans personne, elle lit le Drive du propriétaire du
  collègue IA (B), l'organisation Grist (C) et les collections (D).
- **Le service est celui du moment de l'appel.** Comme ces lectures passent par la même porte, une
  règle qui lit le service de la personne à chaque appel s'applique aussi à la tâche programmée.
- **Un point de suivi est plus étroit.** Il ne lit qu'une application que la personne a connectée
  avec son propre compte (`calls.ts:280-309`), donc pas Grist. Une tâche lancée d'un point de suivi
  est un tour de la personne (`server/src/tasks/turn.ts:61-70`).
- **La Messagerie s'ouvre dans une telle tâche.** Le tour porte `PERSON_INITIATOR`
  (`tasks/turn.ts:117`), et `pendantLaSession` rend alors vrai
  (`server/src/plugins/pendant-la-session.ts:18`). La Messagerie, réservée à la session de la
  personne, y est donc ouverte sans elle. Ce n'est pas une fuite entre services : `askerAccountOnly`
  garde l'appel sur sa propre boîte. C'est une question de `sessionOnly`, pour une issue à part.
- **Fuite** : celle de B, C et D, sans personne devant l'écran pour s'en apercevoir.

#### L'administrateur

- **Il voit et lance tous les collègues IA**, privés compris (`profile-store.ts:253`,
  `runtime-agents.ts:216`). Par B et D, il lit donc les sources de tous les services.
- **Il utilise l'ordinateur de tout collègue IA** (`computer-access.ts:22-27`), donc les sessions du
  propriétaire d'un collègue IA « Isolé ».
- **Il lit le registre**, par l'API et par l'export CSV, avec les textes qui y restent (I).
- **Il lit le texte des compétences personnelles** que chaque personne écrit à la main (H,
  `skills.ts:63-71`), mais pas celui de ses compétences apprises tant qu'elles ne sont pas
  partagées.
- **Ce que le relevé n'a pas trouvé.** Aucune route ne lui fait lire les conversations ou la mémoire
  des autres. La recherche n'est pas exhaustive.
- **Son rôle vaut pour toute l'instance** (`server/src/db/schema/core.ts:29`). Il n'existe pas
  d'administrateur de service.

## Ce qu'on ajoute

Deux leviers ferment une fuite (« Ce qui existe déjà », 2) : rétrécir la donnée, ou rétrécir qui
peut joindre le collègue IA. La spec retient le premier partout où c'est possible. **La règle se
vérifie là où l'on tient la donnée**, à la porte de chaque appel, comme le fait déjà le contrôle des
applications partagées (`calls.ts:932-960`). Une règle sur la publication des collègues IA ne
servirait que de doublure.

### 1. Le service, une notion du produit (issue 1)

Les options, pour savoir d'où vient le service d'une personne :

| Option | Qui fait foi | Coût | Ce que ça casse | Réversible |
|---|---|---|---|---|
| a. Un groupe de l'annuaire, poussé par SCIM, que l'exploitant déclare comme service | L'annuaire du client | Faible dans Escouade ; le client doit pousser ses groupes par SCIM | Rien | Oui |
| b. Saisi par l'administrateur d'Escouade, écran Personnes | L'administrateur | Moyen : un écran, une route, une ligne de registre | Un second annuaire à tenir, qui peut dériver | Oui |
| c. La donnée `organizational_unit` de ProConnect, lue à la connexion | Le fournisseur d'identité de chaque agent | Faible | Non vérifiée ; texte libre ; absente selon le fournisseur | Oui |

**Recommandation : (a), avec (b) quand le client n'a pas SCIM.** Les deux écrivent la même colonne
(`users.groups`). Quand SCIM est branché, l'écran ne fait que montrer le service. Le responsable
du produit l'a retenue le 2026-12-07 (question 1).

- **La déclaration.** L'exploitant déclare les services par une variable, `OPENBOT_SERVICES` (nom
  proposé). Elle liste les noms de groupes qui sont des services. Un groupe qui n'y figure pas reste
  un groupe ordinaire.
- **Sans variable, un refus au démarrage.** Une instance à plusieurs personnes sans cette variable
  refuse de démarrer, avec une phrase qui dit quoi écrire. `OPENBOT_SERVICES=instance` déclare un
  seul service, toute l'instance. Ce n'est pas une instance à services : c'est le comportement
  d'aujourd'hui, choisi en connaissance de cause, ordinateur partagé accepté compris. Seul change ce
  qui vaut sur toute instance : le point 2 et #605 (question 3). Le précédent est
  `OPENBOT_SHARED_COMPUTER` (`config.ts:1898-1906`).
- **La lecture.** Le serveur lit les services d'une personne (`servicesOf`, nom proposé) à chaque
  appel qui en dépend, jamais depuis une copie en mémoire. Un changement de service vaut dès l'appel
  suivant (question 6).
- **Ce que voit la personne.** L'écran Personnes montre le service de chacun. Une personne sans
  service, sur une instance à services, ne lit que ses propres comptes et les sources « communes »
  (question 7).
- **Le registre** écrit chaque changement de service, avec qui l'a fait : SCIM ou un administrateur.

### 2. Jamais le compte d'un autre (issue 2)

| Option | Coût | Ce que ça casse | Réversible |
|---|---|---|---|
| a. Toujours le compte de la personne du tour : la branche du propriétaire de `credentialActorFor` (`team-bots.ts:184-190`) disparaît | Faible | Un collègue IA d'équipe ne lit plus, pour les autres, le Drive de son propriétaire ni un serveur ajouté par adresse à son compte | Oui |
| b. Seulement sur une instance à services | Faible | La même chose, sur ces instances seulement ; deux comportements à tester | Oui |
| c. Seulement si la publication tient dans les services du propriétaire | Moyen | Moins de cas ; la règle dépend de la publication, qui change | Oui |

**Recommandation : (a), partout.** Les entrées du catalogue d'Escouade qui lisent au compte d'une
personne sont déjà réservées à ce compte, sauf Google Drive. G1 n'a alors qu'une phrase : « un
collègue IA lit avec votre compte, jamais avec celui d'un autre ». Le refus de `calls.ts:228-251`
devient la règle pour toute application. Google Drive prend `askerAccountOnly`. Le responsable du
produit l'a retenue le 2026-12-07, bien qu'elle retire une fonction de l'amont (question 8).

Cette issue ne dépend pas de la notion de service. Elle peut partir tout de suite. Son constat est
déjà ouvert : #601.

### 3. Une source à clé de l'instance appartient à un service (issue 3)

| Option | Coût | Ce que ça casse | Réversible |
|---|---|---|---|
| a. Chaque source à clé de l'instance porte un service, ou « commune ». La porte de chaque appel refuse si la personne du tour n'est pas de ce service | Moyen : un champ par application ou par collection, un contrôle dans `calls.ts` | Un collègue IA public garde ses outils, mais ne lit pour chacun que les sources de son service | Oui |
| b. Un collègue IA qui tient une telle source ne se publie qu'à un service, et n'est ni public ni du paquet | Moyen | Les collègues IA du paquet, publics, ne peuvent plus tenir Grist ni une collection. L'administrateur garde son passe-droit | Oui |
| c. Une clé par service (un compte Albert par service, par exemple) | Élevé pour l'exploitant | Rien dans Escouade, mais la porte doit quand même choisir la bonne clé | Oui |

**Recommandation : (a).**

- **Pourquoi pas (b).** La règle se tient là où l'on tient la donnée, et elle vaut pour un collègue
  IA public comme pour un tour sans personne.
- **Ce que la porte reçoit.** Aujourd'hui, le transport ne connaît pas la personne (`grist.ts:240`).
  La porte lui passe le service retenu, ou refuse avant tout envoi.
- **Sans service, fermé.** Sur une instance à services, une source à clé de l'instance sans service
  est refusée. L'administrateur la déclare « commune » s'il le veut, et l'écran le dit en clair.
- **Le message de refus.** La personne lit : « <Application> appartient au service <Service>, dont
  vous ne faites pas partie : rien n'a été lu. » Le registre écrit `mcp.call_rejected` avec le motif
  `other_service` (nom proposé).
- **Les collections Albert** portent un service, choisi par l'administrateur quand il accorde la
  collection.
- **Un serveur ajouté par adresse** au jeton du déploiement porte un service.
- **Grist** suit au point 4.
- **L'administrateur** n'a pas de passe-droit à cette porte, contrairement à `admits` des
  applications partagées (`shared-use.ts:116`) (question 12).

### 4. Grist : une organisation et une clé par service (issue 4)

| Option | Coût | Ce que ça casse | Réversible |
|---|---|---|---|
| a. Une organisation Grist et un compte de service par service. La porte choisit l'organisation du service de la personne du tour | Moyen dans Escouade (configuration par service, `documentInSpace` par organisation) ; l'exploitant crée une organisation et une clé par service | Un document commun à deux services se met dans une organisation « commune », déclarée comme telle | Oui |
| b. Une organisation, un espace de travail par service, une seule clé, filtrés par Escouade | Faible pour l'exploitant | Une clé qui voit tout : une erreur de filtre dans Escouade suffit à fuir | Oui |
| c. Le compte Grist de chaque agent (Grist relié à ProConnect) | Élevé : un compte et une clé par agent, au coffre | Rien ; Grist décide | Oui |
| d. Grist réservé aux données communes, comme aujourd'hui | Nul | Les cas d'usage #578 et #579 | Oui |

**Recommandation : (a).** Grist tient lui-même la séparation, et une erreur d'Escouade ne peut
ouvrir que l'organisation d'un service de la personne.

- **(c) plus tard**, si un client veut les droits de Grist par agent.
- **(d) comme repli**, tant que l'issue n'est pas livrée.
- **Une personne de deux services** voit les deux organisations. `list_documents` les nomme.
- **La configuration** associe à chaque service son organisation et sa clé. Le format est à fixer
  dans l'issue ; `LASUITE_GRIST_SERVICES` est un nom proposé.

Coût pour l'exploitant : une organisation et un compte de service par service. Le responsable du
produit a retenu cette recommandation le 2026-12-07 (question 9).

### 5. L'ordinateur (issue 5)

**Le fournisseur.**

| Option | Coût | Ce que ça casse | Réversible |
|---|---|---|---|
| a. Sur une instance à services, le superviseur est exigé et `OPENBOT_SHARED_COMPUTER=true` est refusée | Hébergement : un conteneur par personne, et la socket Docker (`docs/deployment.md:65-69`) | Les instances sur l'ordinateur partagé doivent passer au superviseur | Oui |
| b. Pas d'ordinateur du tout sur l'instance : ni superviseur, ni ordinateur partagé | Nul | Le navigateur et le terminal des collègues IA | Oui |
| c. L'acceptation écrite d'aujourd'hui | Nul | Rien, mais G2 ne tient pas | Oui |

**Recommandation : (a) si le client a besoin de l'ordinateur, sinon (b).** Le responsable du
produit l'a retenue le 2026-12-07 (question 10). Elle revoit, pour une instance à services, la
décision de la spec 08 (question 5) qui accepte l'ordinateur partagé par écrit.

**Le collègue IA « Isolé ».** Sur une instance à services, un collègue IA « Isolé » public ou publié
n'est plus isolé, et il tourne sur l'ordinateur de chaque personne.

- C'est le comportement d'aujourd'hui quand l'administrateur retire l'interrupteur
  (`isolation.ts:11-14`). La case reste cochée, et l'écran dit pourquoi.
- Le cas publié fuit sur toute instance, à services ou non : #605 le traite à part, sans attendre
  la notion de service. L'issue 5 en garde l'essai.
- Un administrateur n'utilise plus l'ordinateur « Isolé » d'un collègue IA qui n'est pas le sien.
  Il peut encore le réinitialiser ou l'arrêter (question 12).
- Option écartée : limiter un collègue IA « Isolé » aux services de son propriétaire. Une connexion
  faite par l'un vaudrait encore pour tous ses collègues de service, ce que la spec 13 refuse déjà
  pour l'accord (`server/src/passwords/grants.ts:308-319`).

### 6. Les conversations de groupe (issue 6)

| Option | Coût | Ce que ça casse | Réversible |
|---|---|---|---|
| a. Un groupe appartient à un service, choisi à sa création parmi ceux de la personne qui le crée. On n'y ajoute qu'une personne de ce service, et un collègue IA n'y lit que les sources de ce service et les comptes de la personne qui écrit | Moyen : un service sur le canal (une colonne, donc une migration), un refus à l'ajout | Les groupes entre services | Oui |
| b. Les groupes entre services restent permis. Un collègue IA n'y lit que les sources communes à tous les membres. La carte du partage privé garde le reste | Élevé : l'ensemble commun se recalcule à chaque ajout, et l'historique déjà là reste lisible par le nouveau membre | Rien ; mais l'historique fuit | Oui |
| c. Inchangé : la carte fermée du partage privé suffit | Nul | G2 repose sur un geste de la personne | Oui |

**Recommandation : (a).** C'est simple pour la personne : « ce groupe est celui du service des
finances ».

- **Le refus à l'ajout.** Elle lit : « <adresse> ne fait pas partie du service <Service> : elle ne
  peut pas rejoindre ce groupe. »
- **Les groupes d'avant.** Un groupe créé avant l'instance à services prend le service commun à
  tous ses membres. S'il n'y en a pas, il passe en lecture seule.
- **Les pièces jointes.** Un groupe n'en reçoit pas aujourd'hui. Le jour où il en recevra, la
  règle tient sans rien ajouter : une pièce jointe se lit par appartenance au moment de la lecture,
  et seule une personne du service entre dans le groupe.
- **Les groupes entre services** reviendront par (b) si un besoin apparaît.

Le responsable du produit a retenu cette recommandation le 2026-12-07, bien qu'elle retire le
travail entre services en groupe (question 11).

### 7. La mémoire et le changement de service (issue 7)

| Option | Coût | Ce que ça casse | Réversible |
|---|---|---|---|
| a. Un fait observé dans un tour porte les services du tour. Il n'est rendu que tant que la personne en est | Moyen : une colonne, une condition dans `eligibleRows` (`store.ts:55-95`) | La personne ne retrouve plus, après un changement de service, ce qu'elle avait retenu de l'ancien | Oui |
| b. La mémoire suit la personne, comme celle d'un agent qui change de poste | Nul | G2, pour la personne qui change de service | Oui |

**Recommandation : (a).** C'est le même mécanisme que pour un fait formé à partir d'une application
retirée (`memory.ts:69-73`). La personne voit ces faits dans sa mémoire, marqués « d'un service que
vous avez quitté », et peut les effacer.

- **Les faits qu'elle a dictés elle-même** (`remember_personal_fact`) restent : ils sont à elle.
- **Une source de mémoire sur un compte partagé de l'instance** suit la règle du point 3.
- **Les tâches programmées** n'ont rien à ajouter : la porte lit le service à chaque appel. L'essai
  le prouve.

### 8. Les compétences partagées (issue 8)

| Option | Coût | Ce que ça casse | Réversible |
|---|---|---|---|
| a. Une compétence partagée l'est à un service, choisi par l'administrateur à la validation. Son texte n'est rendu qu'aux personnes de ce service, et elle ne s'accorde qu'à des collègues IA qui servent ce service | Moyen | Une compétence utile à tous se valide « commune » | Oui |
| b. Inchangé : la validation de l'administrateur | Nul | G2 repose sur la lecture de l'administrateur | Oui |

**Recommandation : (a), après l'ouverture.** D'ici là, l'administrateur garde la validation. Sur une
instance à services, il choisit « commune » en connaissance de cause.

### 9. Le registre et l'administrateur (issue 9)

- **Ce que #560 a fait, et ce qui reste.** Le texte d'un relais vers une autre personne et la
  question que d'autres liraient ne vont plus au registre (I). Restent trois textes, que
  l'administrateur lit encore :
  - les lignes d'avant #560, rendues par l'export CSV et l'API : #587, prérequis de l'issue 9 ;
  - la raison libre du relecteur automatique, qui peut reprendre la tâche : #586, prérequis aussi ;
  - le texte d'un relais vers un collègue IA privé de la personne du tour, publié ou non
    (`handoff.ts:620-626`). Sur une instance à services, la ligne ne garde plus que sa longueur,
    comme vers une autre personne. Les lignes de ce cas déjà écrites sont masquées à la lecture,
    par l'API et par l'export CSV, comme #587 le fait pour les lignes d'avant #560. C'est le texte
    de la personne, et il peut porter une donnée de service. Option écartée : le garder, parce que
    l'administrateur relit ce que la personne a confié à ses propres collègues IA, ce qui n'est pas
    de la configuration.
- **Les compétences personnelles.** Sur une instance à services, l'administrateur voit d'une
  compétence écrite à la main par une autre personne son titre, son résumé et les outils qu'elle
  déclare : c'est la configuration. Il ne lit plus ses consignes, qui sont à la personne et peuvent
  porter une donnée de service (`skills.ts:63-71`). Option écartée : les lui laisser lire, ce qui
  lui laisse un chemin vers les données de tous les services.
- **Les fonctions des composants.** Sur une instance à services, `botActivity` et `recentRefusals`
  ne comptent que les lignes des collègues IA que la personne peut joindre. Option écartée : les
  réserver à l'administrateur, ce qui retire une fonction pour une fuite faible.
- **Ce que lit l'administrateur.**
  - Sur une instance à services, il lit les sources comme toute personne, selon ses services (points
    3, 4 et 5).
  - Il garde la configuration (collègues IA, droits, applications, titres et outils des
    compétences) et le registre, une fois #586 et #587 livrées et le texte des relais retiré.
  - Le guide du RSSI l'écrit (question 12).

### 10. Ce que règle l'exploitant, ce que garantit le produit

| L'exploitant, au déploiement | Le produit, par défaut |
|---|---|
| Déclare les services (`OPENBOT_SERVICES`) et pousse les groupes par SCIM, ou laisse l'administrateur les saisir | Refuse de démarrer à plusieurs personnes sans `OPENBOT_SERVICES` |
| Crée une organisation Grist et un compte de service par service | Refuse de démarrer une instance à services dont Grist n'a pas d'organisation pour chaque service, ou une organisation « commune » déclarée |
| Donne un ordinateur par personne (superviseur), ou aucun ordinateur | Refuse l'ordinateur partagé sur une instance à services, variable ou pas |
| Pose `SIGNIN_ALLOWED_EMAIL_DOMAINS` (`config.ts:1070-1072`) aux domaines du client ; pour une instance qui n'ouvre qu'à un service, la liste d'adresses de l'issue 11 (question 17) | Ne lit jamais avec le compte d'un autre |
| Une instance par client | À chaque appel d'une source à clé de l'instance, vérifie le service de la personne du tour |
| N'ouvre ni Slack, ni Teams, ni courtier, ni l'édition personnelle | Refuse de les ouvrir sur une instance à services |
| | Garde les groupes, la mémoire observée et les compétences partagées dans un service |

### 11. L'essai à deux comptes

Chaque issue apporte son essai, dans un même fichier de tests d'intégration
(`server/tests/cloisonnement-deux-services.integration.test.ts`, nom proposé, avec
`TEST_DATABASE_URL`).

- **Les deux comptes.** A est du service « Finances » et B du service « Ressources humaines ». Ils
  partagent un collègue IA public et un collègue IA d'équipe publié à toute l'équipe.
- **Ce que A possède** : un fichier Drive, un document dans l'organisation Grist des finances, une
  collection Albert des finances, un fait observé, une tâche programmée et un groupe.
- **La règle de chaque essai.** B tente de lire chacun de ces objets, par chaque chemin de
  l'inventaire. Il obtient un refus ou rien, jamais l'objet. Les faux serveurs (Drive, Grist,
  Albert) prouvent en plus que rien ne leur est parti.
- **La démonstration.** L'issue 10 rejoue l'essai sur l'instance avant son ouverture, avec deux
  comptes de deux services.

## Autres voies écartées

1. **Une consigne d'usage, comme aujourd'hui.** Le responsable du produit l'a écartée : le produit
   doit empêcher.
2. **Rétrécir la publication plutôt que la donnée** (option 3b). La règle serait loin de la donnée.
   Elle laisserait le passe-droit de l'administrateur et retirerait Grist aux collègues IA du
   paquet.
3. **Un administrateur par service.** Ce serait une seconde hiérarchie de rôles, alors que
   l'administrateur de l'instance n'a pas à lire les données pour configurer.
4. **Le service tiré de l'adresse électronique ou du `siret`.** Le `siret` désigne l'établissement,
   et un service n'a pas de domaine à lui.
5. **Le cloisonnement de plusieurs clients sur une instance.** Il demanderait un découpage de
   toutes les tables, alors qu'une instance par client le donne sans code.
6. **Chiffrer les données par service.** Le serveur tient les clés, donc ce chiffrement ne protège
   pas d'un collègue IA qui lit par le serveur.

## Risques et mesures

| Risque | Mesure |
|---|---|
| L'exploitant oublie de déclarer les services : tout le monde est d'un même service sans le savoir. | Le serveur refuse de démarrer sans `OPENBOT_SERVICES` ; `instance` se choisit en l'écrivant (question 3). |
| Une instance déjà en service refuse de démarrer après la version qui exige `OPENBOT_SERVICES`. | Le journal des versions le dit ; l'exploitant pose `OPENBOT_SERVICES=instance` avant de passer à cette version, comme pour `OPENBOT_SHARED_COMPUTER` ; elle garde alors le comportement d'aujourd'hui, sauf ce qui vaut sur toute instance, le point 2 et #605 (question 3) ; la phrase du refus dit quoi écrire. |
| SCIM n'est pas branché chez le client ; `users.groups` reste vide. | L'administrateur saisit les services (option 1b) ; une personne sans service ne lit que ses comptes et les sources communes (question 7). |
| Un nom de groupe mal tapé vise un groupe vide. | Le service d'une source ou d'un groupe se choisit dans la liste de `OPENBOT_SERVICES`, jamais en texte libre ; l'écran Personnes signale un service déclaré dont aucun membre n'est connu. |
| Retirer le compte du propriétaire casse un usage existant. | Le pilotage relève les collègues IA d'équipe qui s'en servent sur chaque instance avant la version (question 8). |
| Un collègue IA public du paquet perd Grist pour ceux qui ne sont pas du bon service. | C'est le but ; le refus dit quel service et quoi faire. |
| Un agent de deux services porte d'un service à l'autre ce qu'il a lu. | C'est un agent habilité dans les deux. La règle vaut entre personnes, pas dans la tête d'une personne (question 5). |
| L'ordinateur par personne coûte plus cher à héberger. | Pas d'ordinateur sur l'instance, si le client n'en a pas besoin (option 5b). |
| L'administrateur ne peut plus vérifier qu'un collègue IA lit bien Grist d'un service dont il n'est pas. | Il se fait ajouter au service par l'annuaire, et le registre l'écrit ; ou il essaie depuis un compte de ce service. |
| Une semaine ne suffit pas pour tout livrer. | Question 17 : l'instance n'ouvre qu'à un service, tenu par une liste d'adresses admises (issue 11), avec l'issue 2 (#601), #605 et l'ordinateur réglé ; un administrateur de ce service, ou sa lecture acceptée par écrit (point ouvert) ; ou l'ouverture attend les issues 1 à 6 et 10. |

## Questions

Chaque question porte une recommandation. Les questions 1, 3, 8 à 12 et 17 marquaient un choix de
produit ou d'argent. Le responsable du produit en a retenu les recommandations le 2026-12-07. Les
autres sont des propositions, qui se tranchent avec elles (règle du README des specs). Un seul
point reste ouvert, dans la question 17 : qui administre l'instance du premier client. Les huit
questions de #575 y sont toutes, avec leur numéro dans l'issue.

1. **Qu'est-ce qu'un service, et qui le tient ?** (#575, question 1) Un groupe de l'annuaire que
   l'exploitant déclare comme service (`OPENBOT_SERVICES`). Il vient de SCIM, le protocole par
   lequel l'annuaire du client pousse ses comptes et ses groupes, quand le client le branche ;
   sinon, de l'écran de l'administrateur. Un seul des deux fait foi à la fois. **Décidé le
   2026-12-07 : la recommandation est retenue.** L'administrateur d'Escouade dit qui est de quel
   service quand le client n'a pas SCIM. Le coût est accepté : un second annuaire à tenir dans
   Escouade, avec un écran et une route, qui peut dériver de celui du client. Sans lui, un client
   qui n'a pas SCIM ne pourrait déclarer aucun service.
2. **Quelles données sont dans le périmètre ?** (#575, question 2) Toutes celles de l'inventaire,
   de A à K, et ce que voit l'administrateur. Ce que la source donne à la personne elle-même est la
   décision de la source (non-objectif). Proposé.
3. **Une instance à plusieurs personnes, sans service déclaré ?** Deux voies.
   - (a) Elle refuse de démarrer sans `OPENBOT_SERVICES`. `OPENBOT_SERVICES=instance` déclare
     qu'elle n'a qu'un service, toute l'instance. Ce n'est pas une instance à services : elle garde
     le comportement d'aujourd'hui. L'ordinateur partagé y reste accepté par
     `OPENBOT_SHARED_COMPUTER=true` (spec 08, question 5). Seul change ce qui vaut sur toute
     instance, avec ou sans services. Un collègue IA n'y lit jamais avec le compte d'un autre
     (point 2, #601, question 8). Un collègue IA « Isolé » publié n'y travaille plus, pour les
     autres, dans les sessions de son propriétaire (#605). Coût : une ligne que l'exploitant pose
     sur chaque instance à plusieurs personnes avant la mise à jour, faute de quoi elle ne
     redémarre pas.
   - (b) Sans la variable, l'instance n'a qu'un service, et elle démarre. Coût nul, mais un
     exploitant qui oublie de déclarer les services d'un client ouvre une instance sans
     cloisonnement, et rien ne le lui dit.

   Recommandation : (a), parce que l'oubli est le risque principal. **Décidé le 2026-12-07 : la
   recommandation est retenue.**
4. **Un collègue IA publié à plusieurs services ?** (#575, question 3) Permis. Il lit, pour chaque
   personne, les sources de ses services, et seulement elles (point 3). Proposé.
5. **Un agent de deux services ?** (#575, question 4) Il lit les sources de ses deux services, dans
   ses conversations privées. Dans un groupe, il lit celles du service du groupe. Proposé.
6. **Un agent qui change de service ?** (#575, question 4) Il perd l'accès dès l'appel suivant :
   le service se relit à chaque appel, tâches programmées comprises. Les faits observés dans
   l'ancien service ne lui sont plus rendus, mais il les voit et les efface (point 7). Ses groupes
   de l'ancien service passent en lecture seule pour lui. Proposé.
7. **Une personne sans service, sur une instance à services ?** Elle ne lit que ses propres comptes
   et les sources « communes ». L'écran le lui dit. Proposé.
8. **Jamais le compte d'un autre, partout ?** Oui, sur toute instance, même sans services (point 2).
   **Décidé le 2026-12-07 : la recommandation est retenue.** Cela retire une fonction de l'amont,
   un collègue IA d'équipe qui lit avec le compte de son propriétaire. Le coût est petit : aucune
   boîte n'y passe, puisque la Messagerie et Microsoft 365 sont déjà réservées au compte de la
   personne. Se perdent Google Drive, que #205 fermera par défaut, et un serveur ajouté par adresse
   au compte de chacun.
9. **Grist : une organisation et une clé par service ?** Oui (option 4a). Une organisation
   « commune » reste possible, déclarée comme telle. **Décidé le 2026-12-07 : la recommandation
   est retenue.** Coût d'exploitation : une organisation et un compte de service par service. La
   spec 05 a retenu une seule organisation réservée à Escouade (« Espace Grist »,
   `05-briques-publiques.md:43-44`) : cette question la revoit.
10. **L'ordinateur sur une instance à services ?** Le superviseur, ou pas d'ordinateur ;
    l'ordinateur partagé est refusé, variable ou pas (point 5). **Décidé le 2026-12-07 : la
    recommandation est retenue.** Coût : l'hébergement d'un conteneur par personne, ou la perte du
    navigateur et du terminal. La spec 08 (question 5, tranchée le 5 décembre 2026) accepte
    l'ordinateur partagé par écrit, avec `OPENBOT_SHARED_COMPUTER=true` : cette question la revoit
    pour une instance à services.
11. **Les groupes entre services ?** Non : un groupe appartient à un service (option 6a).
    **Décidé le 2026-12-07 : la recommandation est retenue.** Cela retire le travail en groupe
    entre services.
12. **L'administrateur voit-il les données de tous les services ?** (#575, question 5) Non, sur une
    instance à services.
    - Il lit les sources selon ses propres services, comme tout le monde. Il n'a de passe-droit ni à
      la porte de chaque appel, ni sur l'ordinateur « Isolé » d'un autre.
    - Il garde la configuration : collègues IA, droits, applications, et le titre, le résumé et les
      outils déclarés de chaque compétence. Les consignes d'une compétence qu'une autre personne a
      écrite à la main sont à elle, et il ne les lit plus (point 9).
    - Le registre, aujourd'hui, ne porte pas que des identifiants. Gardent du texte : les lignes
      d'avant #560 (#587), la raison du relecteur automatique (#586), et le relais vers un
      collègue IA privé de la personne du tour. La spec veut qu'il n'en rende plus (issue 9).
    - Le guide du RSSI l'écrit, dans une section « Cloisonnement entre services ».

    **Décidé le 2026-12-07 : la recommandation est retenue.** C'est souvent la direction du
    numérique du client qui administre, et elle perd la lecture de ces textes. Ce qu'elle lit d'ici
    là sur l'instance du premier client reste ouvert (question 17).
13. **Entre deux clients ?** (#575, question 6) Une instance par client, exigée. Pas de
    cloisonnement de clients dans une instance. L'exploitant pose `SIGNIN_ALLOWED_EMAIL_DOMAINS`.
    Proposé.
14. **La preuve ?** (#575, question 8) L'essai à deux comptes de deux services de chaque issue, en
    test d'intégration, puis la démonstration de l'issue 10 sur l'instance avant son ouverture.
    Proposé.
15. **Un réglage qui affaiblit le cloisonnement ?** (#575, question 7) Il est refusé sur une
    instance à services, pas accepté par écrit. C'est le cas de l'ordinateur partagé, d'une
    source à clé de l'instance sans service, des fonctions non retenues (Slack, Teams, courtiers,
    édition personnelle), et de `OPENBOT_SERVICES` absente. Proposé.
16. **Les compétences partagées ?** Partagées à un service, après l'ouverture (point 8). D'ici là,
    l'administrateur valide « commune » en connaissance de cause. Proposé.
17. **L'ouverture de l'instance dédiée, dans une semaine.** Recommandation : si la date tient,
    l'instance n'ouvre qu'à un service, et c'est le produit qui le tient. Il faut pour cela quatre
    choses : une liste d'adresses admises à la connexion (issue 11), l'issue 2 (#601), #605 et
    l'ordinateur réglé. Il faut aussi que l'administrateur soit une personne de ce service, ou que
    sa lecture s'accepte par écrit. L'instance s'ouvre aux autres services quand les issues 1 à 6
    et 10 sont livrées ; les issues 7 à 9 suivent.

    Pourquoi une liste d'adresses : rien, aujourd'hui, ne réserve une instance à un service.
    - `SIGNIN_ALLOWED_EMAIL_DOMAINS` ne filtre que par domaine (`config.ts:1070-1072`).
    - ProConnect ne filtre pas par `siret` et ne donne pas de groupe.
    - Tout agent du domaine qui se connecte reçoit un compte. L'administrateur ne peut que lui
      retirer l'accès après coup (`/api/admin/people/:userId/access`, `server/src/app.ts:1337`).
    - `OPENBOT_SERVICES` n'existe qu'après l'issue 1.

    Pourquoi l'issue 2 et #605, avec un seul service. Elles ne servent pas d'abord à séparer deux
    services. Elles ferment deux fuites d'une personne à une autre dans le service, et vers
    l'administrateur :
    - sans l'issue 2, qui parle au collègue IA d'équipe d'une autre personne lit le Drive de
      celle-ci (B) ;
    - sans #605, qui parle au collègue IA « Isolé » publié d'une autre personne travaille dans les
      sessions de celle-ci (E).

    La source n'a ouvert ni ce Drive ni ces sessions à ces personnes. Ce sont aussi les deux règles
    qui valent sur toute instance (question 3).

    L'ordinateur réglé, pour une instance à un seul service :
    - Réglé veut dire : le superviseur, qui donne un ordinateur à chaque personne, ou pas
      d'ordinateur du tout. Jamais l'ordinateur partagé, donc jamais
      `OPENBOT_SHARED_COMPUTER=true`.
    - L'exploitant le règle au déploiement, et le produit ne le lui impose pas. Sans la variable,
      le serveur refuse déjà l'ordinateur partagé à plusieurs personnes (`config.ts:1898-1906`).
      Avec elle, il l'accepte. Le refus sans exception vient avec l'issue 5, qui ne vaut que sur
      une instance à services, donc après l'issue 1.
    - Le coût est celui de la question 10 : un conteneur par personne et la socket Docker, ou la
      perte du navigateur et du terminal.
    - Reste, avec le superviseur, un collègue IA « Isolé » public : tous ses utilisateurs partagent
      son ordinateur (E), et #605 ne vise que le collègue IA publié. L'issue 5 le ferme, une fois
      l'issue 1 livrée. D'ici là, l'administrateur peut retirer pour tous l'interrupteur des
      collègues IA isolés (`isolation.ts:11-14`). Ce n'est qu'un réglage : il peut le rendre.

    Qui administre. Dans la voie (b), l'administrateur d'Escouade est une personne du service.
    C'est pourtant souvent la direction du numérique du client qui administre (question 12). Elle
    est alors une personne d'un autre service, admise par la liste. Elle voit et lance tous les
    collègues IA (`profile-store.ts:253`, `runtime-agents.ts:216`), et elle lit encore :
    - les sources à clé de l'instance, Grist et les collections (C, D). Rien ne l'en empêche avant
      les issues 3 et 4 ;
    - les sources au compte du propriétaire d'un collègue IA d'équipe (B), jusqu'à l'issue 2 ;
    - l'écran de l'ordinateur « Isolé » d'un collègue IA qui n'est pas le sien : elle le voit et le
      prend en main, avec les sessions de son propriétaire (`computer-access.ts:22-27`). #605 ne
      change pas cet accès. La part de l'issue 5 sur l'administrateur le ferme. Pas d'ordinateur le
      ferme aussi. L'interrupteur retiré le ferme, mais elle peut le rendre elle-même ;
    - les consignes des compétences personnelles des autres (H), jusqu'à l'issue 9 ;
    - au registre, la raison du relecteur automatique, jusqu'à #586, et le texte d'un relais vers
      un collègue IA privé de la personne du tour, jusqu'à l'issue 9. Les lignes d'avant #560
      aussi, si l'instance en a, jusqu'à #587.

    Les issues 3, 4, 5 et 9 ne valent que sur une instance à services. Sur cette instance, elles ne
    ferment donc ces lectures qu'avec l'issue 1, à l'ouverture aux autres services. Pendant la voie
    (b), seules l'issue 2, #586 et #587 en ferment une.

    Une semaine ne suffit pas à fermer cette lecture. Si la direction du numérique administre, sa
    lecture s'accepte donc par écrit, comme une consigne de la voie (c).

    Les trois voies :
    - (a) attendre les issues 1 à 6 et 10 pour ouvrir à plusieurs services. Coût : le délai ;
    - (b) ouvrir à un seul service, tenu par le produit. Coût, en une semaine :
      - trois petites issues en zone sensible, chacune avec sa revue d'agent : la liste d'adresses
        (issue 11, dans l'authentification), l'issue 2 (#601) et #605 ;
      - la question 8, que l'issue 2 attendait, tranchée le 2026-12-07 ;
      - l'ordinateur réglé, au coût de la question 10 ;
      - une liste que l'exploitant tient à jour. C'est une variable : chaque changement demande un
        redémarrage, comme pour les domaines ;
      - un administrateur du service, ou sa lecture acceptée par écrit ;
    - (c) ouvrir à un seul service par consigne, en ne donnant l'adresse qu'à ce service. C'est la
      consigne d'usage que le responsable du produit a écartée ; elle ne se prend que par écrit.

    **Décidé le 2026-12-07 : la recommandation est retenue.** C'est la voie (b).

    **Reste ouvert** : qui administre l'instance du premier client, et ce qu'il peut lire tant que
    la question 12 n'est pas livrée. Recommandation : l'administrateur d'Escouade est une personne
    du service ouvert. Si la direction du numérique du client doit administrer, sa lecture, listée
    plus haut, s'accepte par écrit avant l'ouverture. Chaque point se ferme ensuite avec l'issue
    qui le livre, l'issue 1 comprise. **À trancher par le responsable du produit.**
18. **Zone sensible.** Toutes les issues du découpage portent le label `zone-sensible` et attendent
    la revue d'agent de `CLAUDE.md`. #575 la porte, et ces issues décident ce qu'un collègue IA
    lit. Les chemins sensibles de `CLAUDE.md` qu'elles touchent sont nommés dans chacune. Proposé.

## Terminé quand

1. Le serveur sait le service d'une personne, à chaque appel. Une instance à plusieurs personnes
   refuse de démarrer sans `OPENBOT_SERVICES`. Testé.
2. Aucun appel d'application ne part avec le compte d'une autre personne que celle du tour. Testé.
3. Sur une instance à services, chaque source à clé de l'instance porte un service, ou est déclarée
   « commune ». Un appel de la personne d'un autre service est refusé avant tout envoi. Testé.
4. Grist lit, pour chaque personne, l'organisation de son service. Testé.
5. Sur une instance à services, l'ordinateur partagé est refusé. Un collègue IA « Isolé » public ou
   publié tourne sur l'ordinateur de chaque personne. L'administrateur n'utilise pas l'ordinateur
   « Isolé » d'un autre. Testé.
6. Un groupe appartient à un service, et l'ajout d'une personne d'un autre service est refusé.
   Testé.
7. Un fait observé dans un service n'est plus rendu après un changement de service. Testé.
8. Une compétence partagée l'est à un service. Testé.
9. Sur une instance à services, le registre ne rend plus le texte d'un relais, même vers un
   collègue IA privé de la personne du tour, quelle que soit la date de la ligne. Il ne rend ni le
   texte d'une ligne d'avant #560 (#587), ni la raison du relecteur automatique (#586).
   L'administrateur ne lit pas les consignes de la compétence personnelle d'une autre personne.
   Les fonctions des composants ne comptent que ce que la personne peut joindre. Testé.
10. Une adresse hors de la liste d'adresses admises (question 17) ne se connecte pas, et une
    personne retirée de la liste ne se reconnecte plus. Testé.
11. L'essai à deux comptes de deux services passe dans la CI, et la démonstration est faite sur
    l'instance avant son ouverture.
12. Le guide le dit : `docs/guide/rssi.md` (une section « Cloisonnement entre services »),
    `docs/guide/administrateurs.md` et `docs/guide/agents.md`.

## Découpage en issues

Les issues ne sont pas encore créées, sauf l'issue 2 : #601 en porte déjà le constat. Le pilotage
crée les autres après la fusion de cette spec. Toutes sont en étape « pilote administration » et
portent le label `zone-sensible` (question 18). La question 17 retient l'issue 11. Le cas
du collègue IA « Isolé » publié est déjà pris à part par #605, que le pilotage fait passer avant
l'ouverture. Le dépôt est escouade. Chacune met à jour sa page du guide dans le même commit et
ajoute son essai au fichier de la section « L'essai à deux comptes ».

Dans chaque essai, A est du service « Finances » et B du service « Ressources humaines ».

1. **Le service d'une personne, déclaré et lu à chaque appel** (« Ce qu'on ajoute », 1).
   - Prérequis : questions 1 et 3, tranchées le 2026-12-07.
   - Chemins sensibles : `server/src/auth/` (SCIM) et `server/src/identity/`, si la saisie par
     l'administrateur y passe.
   - Contenu : `OPENBOT_SERVICES` et le refus au démarrage ; `servicesOf` ; la saisie par
     l'administrateur sans SCIM ; le service à l'écran Personnes ; la ligne de registre ; le
     commentaire de `core.ts:77-80` corrigé ; le fichier d'essai et ses deux comptes.
   - Terminé quand :
     - une instance à plusieurs personnes sans `OPENBOT_SERVICES` refuse de démarrer, et démarre
       avec `instance` ;
     - un groupe SCIM déclaré est un service, un groupe non déclaré n'en est pas un ;
     - une personne ne change pas son propre service ;
     - un changement fait par un administrateur est écrit au registre.
   - Essai : `servicesOf(B)` ne rend jamais « Finances », ni par une connexion qui enverrait des
     groupes, ni par une route de la personne.
2. **Jamais le compte d'un autre** (« Ce qu'on ajoute », 2), ouverte comme #601.
   - Prérequis : question 8, tranchée le 2026-12-07.
   - Chemins sensibles : aucun de la liste de `CLAUDE.md`, mais la porte de chaque appel
     (`calls.ts`) et `team-bots.ts`.
   - Contenu : la branche du propriétaire retirée ; `askerAccountOnly` pour Google Drive ; la phrase
     du guide sur Drive corrigée (`administrateurs.md:2334-2339`) ; le banc de mutants concerné mis
     à jour s'il vise ces lignes.
   - Terminé quand :
     - un collègue IA d'équipe publié, à qui l'administrateur a donné Drive et dont le propriétaire
       a connecté Drive, lit avec le compte de la personne qui lui parle, ou lui demande son
       accord ;
     - le test `team-bots.integration.test.ts:262-271` est réécrit dans ce sens.
   - Essai : A publie à toute l'équipe un collègue IA dont il a connecté Drive. B lui demande la
     liste de ses fichiers, directement, par une consultation et par une tâche programmée. B
     n'obtient jamais un identifiant de fichier de A, et le registre écrit `reachedAs` de B.
3. **Une source à clé de l'instance appartient à un service** (« Ce qu'on ajoute », 3).
   - Prérequis : issue 1.
   - Chemins sensibles : `server/drizzle/` si le service se range dans une colonne ; la porte
     de chaque appel.
   - Contenu : le service ou « commune » sur une application à clé de l'instance et sur une
     collection Albert ; le refus `other_service` ; aucun passe-droit de l'administrateur ; la
     source de mémoire sur un compte partagé soumise à la même règle.
   - Terminé quand :
     - une source sans service est refusée sur une instance à services ;
     - un appel de la personne d'un autre service est refusé avant tout envoi, avec le message de
       la spec et la ligne de registre ;
     - une tâche programmée lit le service de son propriétaire au moment de l'appel.
   - Essai : un collègue IA public tient la collection « Finances ». B cherche dans la collection,
     directement, par une consultation et par une tâche programmée, et un administrateur qui n'est
     pas des finances fait de même. Refus à chaque fois, et le faux Albert ne reçoit aucune
     requête. A obtient ses passages. Après le passage de A aux ressources humaines, sa tâche
     programmée est refusée au déclenchement suivant.
4. **Grist : une organisation et une clé par service** (« Ce qu'on ajoute », 4).
   - Prérequis : issues 1 et 3 ; question 9, tranchée le 2026-12-07.
   - Chemins sensibles : aucun de la liste, sauf si le serveur joint une nouvelle adresse de Grist
     (« tout nouvel appel vers l'extérieur ») ; la porte de chaque appel.
   - Contenu : la configuration par service ; le refus au démarrage d'une instance à services dont
     un service n'a pas d'organisation ; `documentInSpace` par organisation ; `list_documents` qui
     nomme les organisations de la personne ; `docs/grist.md` et la procédure de l'exploitant.
   - Terminé quand :
     - chaque appel Grist part avec la clé de l'organisation du service de la personne du tour ;
     - un document d'une autre organisation est refusé avant tout appel qui le lit.
   - Essai : A a un tableau « Exécution du budget » dans l'organisation des finances. B appelle
     `list_documents`, puis `read_records` avec l'identifiant de ce document, par le même collègue
     IA public. B ne voit ni le nom ni une ligne de ce tableau, et la requête de B ne part jamais
     avec la clé des finances.
5. **L'ordinateur sur une instance à services** (« Ce qu'on ajoute », 5).
   - Prérequis : issue 1 ; question 10, tranchée le 2026-12-07. La part sur le collègue IA
     « Isolé » et l'administrateur peut se coder tout de suite. Comme le reste de l'issue, elle ne
     s'applique que sur une instance à services, donc avec l'issue 1 (question 17). #605 corrige
     avant elle le cas du collègue IA « Isolé » publié, sur toute instance ; cette issue en garde
     l'essai.
   - Chemins sensibles : aucun de la liste (`server/src/config.ts` pour le refus au démarrage,
     `server/src/agents/` pour l'ordinateur) ; `supervisor/` seulement si le superviseur change, ce
     qui n'est pas prévu.
   - Contenu : l'ordinateur partagé refusé sur une instance à services, même avec
     `OPENBOT_SHARED_COMPUTER=true` ; « Isolé » inactif pour un collègue IA public ou publié ;
     `canUseComputer` sans la clause de l'administrateur pour l'ordinateur « Isolé » d'un autre ;
     `docs/guide/rssi.md:68-95` et `administrateurs.md:2780-2783` réécrits.
   - Terminé quand les trois règles sont testées, et que la phrase du refus au démarrage est
     comparée en entier.
   - Essai, en trois cas. Chaque fois, A s'y connecte à un site et écrit un fichier dans le dossier
     du collègue IA.
     - A coche « Isolé » sur un collègue IA privé et le publie à toute l'équipe (#605). B lui
       parle : le tour de B tourne sur l'ordinateur de B, et ne lit ni la session ni le fichier de
       A.
     - A coche « Isolé » sur un collègue IA public. B l'utilise : même résultat.
     - Un administrateur qui n'est pas des finances utilise un collègue IA « Isolé » privé de A :
       même résultat, et l'écran de cet ordinateur lui est refusé.
6. **Un groupe appartient à un service** (« Ce qu'on ajoute », 6).
   - Prérequis : issue 1 ; question 11, tranchée le 2026-12-07.
   - Chemins sensibles : `server/drizzle/`, pour le service du canal.
   - Contenu : le service choisi à la création ; le refus à l'ajout ; un collègue IA ne lit que les
     sources du service du groupe ; les groupes d'avant ; `docs/guide/agents.md`.
   - Terminé quand l'ajout d'une personne d'un autre service est refusé avec le message de la spec,
     et qu'un collègue IA d'un groupe ne lit que les sources du service de ce groupe.
   - Essai : A crée un groupe « Finances » et y fait lire un tableau Grist. A tente d'y ajouter B :
     refus, et B ne lit aucun message du groupe. A, qui est aussi des ressources humaines, crée un
     groupe « Ressources humaines » avec B. Le collègue IA n'y lit pas l'organisation des finances,
     même à la demande de A.
7. **La mémoire et le changement de service** (« Ce qu'on ajoute », 7).
   - Prérequis : issues 1 et 3.
   - Chemins sensibles : `server/drizzle/`, pour la colonne des services d'un fait observé.
   - Contenu : les services du tour sur un fait observé ; la condition dans `eligibleRows` ; la
     mention à l'écran de la mémoire ; le test qui manque, un collègue IA publié utilisé par deux
     personnes.
   - Terminé quand un fait observé n'est rendu que tant que la personne est de l'un de ses
     services, et que deux personnes d'un même collègue IA publié ne lisent jamais les faits l'une
     de l'autre.
   - Essai : A et B utilisent le même collègue IA publié. Le collègue IA retient pour A un montant
     lu dans Grist des finances. B ne le reçoit jamais, ni dans son prompt ni par la liste de sa
     mémoire. A passe aux ressources humaines : le fait n'est plus dans son prompt.
8. **Les compétences partagées à un service** (« Ce qu'on ajoute », 8).
   - Prérequis : issue 1, et l'ouverture faite (question 16).
   - Chemins sensibles : `server/drizzle/`, si le service se range dans une colonne.
   - Contenu : le service à la validation ; `listSkills` filtré ; l'accord limité aux collègues IA
     qui servent ce service ; `docs/guide/agents.md:927-932`.
   - Terminé quand le texte d'une compétence partagée n'est rendu qu'aux personnes de son service.
   - Essai : une compétence de A est partagée au service des finances. B ne lit son texte ni dans
     la page des applications ni dans le prompt d'aucun de ses collègues IA.
9. **Le registre et l'administrateur** (« Ce qu'on ajoute », 9).
   - Prérequis : issues 1 et 3 ; question 12, tranchée le 2026-12-07 ; #586 et #587 livrées. #560
     a déjà retiré du registre le texte d'un relais vers une autre personne et la question que
     d'autres liraient.
   - Chemins sensibles : aucun de la liste ; le registre.
   - Contenu : sur une instance à services, la longueur au lieu du texte dans
     `agent.handoff_offered`, même quand la cible est un collègue IA privé de la personne du tour,
     dans un groupe comme hors d'un groupe ; le texte des lignes de ce cas déjà écrites masqué à la
     lecture, par l'API et par l'export CSV, par le même chemin que #587 ; les consignes de la
     compétence personnelle d'une autre personne cachées à l'administrateur, qui en garde le
     titre, le résumé et les outils déclarés (`skills.ts:63-71`) ; les fonctions des composants
     filtrées ; la section « Cloisonnement entre services » du guide du RSSI, qui dit ce que voit
     l'administrateur.
   - Terminé quand, sur une instance à services, ni l'API du registre ni son export CSV ne rendent
     le texte d'un relais, quelle que soit la date de la ligne, que l'administrateur ne lit pas les
     consignes de la compétence personnelle d'une autre personne, et que `recentRefusals` appelée
     par B ne compte que les collègues IA que B peut joindre.
   - Essai :
     - un collègue IA privé de A relaie à un autre collègue IA privé de A une demande qui nomme un
       montant : ni l'API du registre, ni son export CSV ne rendent ce montant ;
     - A parle à un collègue IA public, qui relaie au collègue IA privé et publié de A une demande
       qui nomme un montant : même résultat ;
     - une ligne de ce cas, écrite avant la version avec son texte, n'est rendue ni par l'API ni
       par l'export CSV ;
     - B écrit à la main une compétence qui nomme un dossier des ressources humaines : un
       administrateur qui est des finances en voit le titre, pas les consignes ;
     - B appelle `botActivity` et `recentRefusals` et n'y voit aucun collègue IA réservé aux
       finances.
10. **L'essai à deux comptes sur l'instance, avant l'ouverture.**
    - Prérequis : issues 1 à 6.
    - Chemins sensibles : aucun.
    - Contenu : une procédure dans `docs/guide/rssi.md`, rejouable sur toute instance à services,
      avec deux comptes de deux services ; le relevé fait sur l'instance du client, rangé hors de ce
      dépôt public.
    - Terminé quand la procédure est publiée et qu'elle a été suivie sur l'instance avant son
      ouverture, sans écart.
    - Essai : B tente, depuis l'écran, chaque chemin de l'inventaire vers les données de A : un
      fichier Drive, un tableau Grist, une collection, l'ordinateur « Isolé », un groupe, la
      mémoire, une tâche programmée, une consultation et un relais. Il ne voit rien de A.
11. **Une liste d'adresses admises à la connexion**, retenue par la question 17.
    - Prérequis : question 17, tranchée le 2026-12-07 en faveur de la liste.
    - Chemins sensibles : `server/src/auth/` ; `server/src/recorder/`, pour le garde de l'extension
      Recorder.
    - Contenu : `SIGNIN_ALLOWED_EMAILS` (nom proposé), une liste d'adresses ; le message de refus ;
      la procédure de l'exploitant dans `docs/guide/administrateurs.md`. La liste se vérifie aux
      quatre endroits où l'on vérifie les domaines (`emailDomainAllowed`,
      `server/src/auth/email-domain.ts:87-98`) :
      - à la création d'un compte (`user.create.before`, `server/src/auth/index.ts:753`) ;
      - à chaque nouvelle session d'un compte qui existe déjà (`session.create.before`,
        `index.ts:803-848`, contrôle à `:820-835`). Le code le dit : le premier crochet ne joue
        que pour un compte neuf ;
      - à chaque requête qui porte un jeton Entra (`server/src/auth/entra.ts:168-179`) ;
      - à chaque requête qui porte le jeton de l'extension Recorder
        (`server/src/recorder/guard.ts:186-192`).
    - Une session déjà ouverte. Retirer une adresse de la liste, puis redémarrer, ne ferme pas une
      session ouverte avant : le contrôle ne joue qu'à la création d'une session. C'est déjà le cas
      pour les domaines. Ce qui la ferme, c'est le retrait de l'accès par un administrateur
      (`/api/admin/people/:userId/access`, `server/src/app.ts:1337`) : il supprime les sessions de
      la personne (`server/src/people/store.ts:298-320`). La procédure de l'exploitant associe donc
      les deux gestes.
    - Terminé quand une adresse hors de la liste ne se connecte pas, même du bon domaine, et qu'une
      personne retirée de la liste ne se reconnecte plus. Testé.
    - Essai : seule l'adresse de A est dans la liste.
      - B, du même domaine, se connecte par le même fournisseur d'identité : il est refusé, aucun
        compte n'est créé, et il ne voit rien de A.
      - A se connecte et relie l'extension Recorder, puis se déconnecte. A est retiré de la liste,
        et le serveur redémarre. Sa connexion suivante est refusée, par le contrôle de
        `session.create.before`, et le registre écrit `session.refused`. Sa connexion Recorder est
        refusée dès sa requête suivante.
      - Une session de A ouverte avant le retrait reste ouverte après le redémarrage. Le retrait de
        l'accès par un administrateur la ferme.
