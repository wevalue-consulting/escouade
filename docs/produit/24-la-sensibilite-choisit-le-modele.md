<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 24 · Un niveau de sensibilité qui choisit le modèle

Statut : proposée, **à confirmer par Félix**. Écrite le 8 décembre 2026
([#763](https://github.com/wevalue-consulting/escouade/issues/763)). Proposée par Yacine,
mainteneur, le 8 décembre 2026, à confirmer par Félix, parmi les fonctions qui feraient d'Escouade
le meilleur outil souverain de sa catégorie. Le palier, l'étape et le lot ci-dessous sont des
propositions, comme toute la spec. Les faits sur le code sont relevés sur `main` au commit `e82c4e0`,
et les numéros de ligne renvoient à ce commit. Relue deux fois le même jour, chaque fois par un
agent qui ne l'avait pas écrite (« à corriger » sur `617b1d4` puis sur `f4d219f`, PR 767), puis
corrigée. La seconde revue a donné sa forme à la spec : une seule règle, jugée à chaque entrée d'un
tour et à chaque sortie vers une destination (« Ce qu'on ajoute », « La règle »), et une section
qui dit ce qu'elle garantit et ce qu'elle ne garantit pas.

Palier : D, le premier client, l'administration, l'homologation (proposé) ; B si le premier client
traite des données sensibles dans ses cas d'usage. Étape : pilote administration (proposée).
Lot : homologation (proposé).

Mots de cette spec :

- **Niveau** (de sensibilité) : une étiquette ordonnée que l'exploitant déclare, par exemple
  « Public », « Interne », « Réservé ». Le premier est le plus bas. Une instance sans niveaux
  déclarés en a un seul, implicite, et garde le comportement d'aujourd'hui. Les exemples évitent
  « Sensible », qui a déjà un sens réglementaire (question 5).
- **Point d'accès** (aux modèles) : une adresse de fournisseur de modèles, avec sa clé et les
  modèles qu'elle sert. Aujourd'hui, le serveur en a un seul (« Ce qui existe déjà », 1).
- **Destination** : tout ce qui reçoit, hors de la base du déploiement, du texte, un fichier ou la
  voix d'une conversation : un point d'accès, un harnais du déploiement, la dictée, la
  reconnaissance des PDF scannés (OCR), la voix en direct, la recherche sur le web, une application
  (lecture comprise : ses arguments partent vers elle), un courtier d'applications, l'ordinateur des
  collègues IA quand il joint le réseau (terminal compris), l'interface générative, un collègue IA
  relié à un agent externe, une messagerie qui reçoit du contenu (Tchap, Slack, Teams, SMS,
  notifications mobiles).
- **Plafond** : le niveau le plus haut qu'une destination peut recevoir. Une donnée d'un niveau ne
  part que vers une destination dont le plafond est au moins ce niveau.
- **Plafond d'un tour** : le plafond du point d'accès qui sert le tour. Pour un spécialiste consulté
  ou un sous-agent, le plus bas de son propre plafond et de celui du tour qui le lance (« Ce qu'on
  ajoute », 6).
- **Niveau d'une donnée** : le niveau qu'elle a en naissant, et qu'elle garde où qu'elle aille :
  celui que la personne choisit pour ce qu'elle écrit ou dépose, celui de l'application d'où vient
  une lecture, celui de la conversation où le modèle écrit une instruction, un fait ou un résumé.
- **Niveau d'une conversation** : le niveau le plus haut de ce qui y est entré, et de son plancher.
  Il monte, il ne redescend jamais.
- **Objet qui dure** : ce qui garde un texte au-delà d'un tour et le fait entrer plus tard dans un
  tour, parfois dans une autre conversation : une tâche programmée, un objectif, un déclencheur, un
  relais, un fait de la mémoire, le résumé d'un sujet, un fichier du poste. Il a un niveau, qui
  monte comme celui d'une conversation.
- **Plancher** : le niveau auquel une conversation commence au moins, posé sur un collègue IA ou
  sur un service (spec 17). Le plancher d'un collègue IA est le niveau de ce qu'il apporte à chaque
  tour (ses consignes, ses connaissances).
- **Appels annexes** : les appels au modèle qui ne sont pas le tour d'un collègue IA mais lisent une
  conversation : son titre, le choix du destinataire d'un message (le routeur), la relecture
  automatique d'une action, le choix des outils, l'apprentissage, le résumé d'un appel vocal, le
  résumé porté d'un sujet au suivant (#507). Les appels **hors conversation** lisent un texte qu'un
  administrateur écrit à un écran d'administration (« Ce qui existe déjà », 2).

## Pourquoi

La première question d'un RSSI ou d'un délégué à la protection des données devant un outil d'IA
est : « où part ce texte ? ». Escouade y répond pour l'instance entière. Rien ne sort sans une
variable que l'exploitant a écrite (`server/src/sovereign-defaults.ts:3-14`), et le guide du RSSI
liste chaque flux avec ce qui l'ouvre (`docs/guide/rssi.md:9-63`). Mais une fois le modèle ouvert,
tout part au même endroit. Une question banale et une note sur la situation d'un agent, d'un usager
ou d'un marché en cours vont au même modèle, avec la même clé, et passent par la même dictée, la même
recherche sur le web et les mêmes applications.

Une administration a des données de plusieurs sensibilités, et souvent plusieurs modèles à sa
portée : un modèle mutualisé à l'extérieur du déploiement, un modèle hébergé dans son propre centre
de données, parfois un petit modèle sur le serveur même. Elle veut envoyer le banal au premier et le
réservé au second, sans compter sur chaque agent pour s'en souvenir. Aujourd'hui, Escouade ne le
permet pas : un seul point d'accès, pas de modèle par collègue IA, et aucun lien entre une donnée et
le modèle qui la lit.

Cette spec fait de la sensibilité une règle tenue par le serveur : chaque conversation a un niveau,
chaque destination un plafond, et rien ne part au-dessus du plafond. La spec 17 empêche qu'un service
lise les données d'un autre. Celle-ci dit, à l'intérieur d'un service, quelle donnée peut aller où.

## Objectifs et non-objectifs

Objectifs :

- Un modèle propre à chaque collègue IA, utile même sans niveaux.
- Plusieurs points d'accès aux modèles, chacun avec son plafond.
- Des niveaux que l'exploitant déclare, et un niveau par conversation qui ne redescend pas.
- Chaque tour, chaque appel annexe et chaque appel d'outil vérifiés au serveur contre le niveau,
  avant tout envoi, dans les deux sens : ce qui entre dans un tour, et ce qui part vers une
  destination. Jamais par une consigne au modèle.
- Une seule règle, simple à prouver : **rien n'entre dans un tour au-dessus de son plafond, et rien
  ne part vers une destination au-dessous du niveau de ce qui part**, sauf par une carte que la
  personne décide. Chaque chemin en est un cas, sans règle à part (« Ce qu'on ajoute », « La
  règle »).
- Ce qui dure et passe d'un tour ou d'une conversation à l'autre (consultation, relais, groupe,
  mémoire, ordinateur, résumé d'un sujet, tâche programmée, objectif, déclencheur) emporte son
  niveau.
- Un registre qui prouve, après coup, qu'aucun appel au modèle d'un niveau n'est parti vers un point
  d'accès dont le plafond, au moment de l'appel, était plus bas.
- Une spec qui dit ce qu'elle garantit, ce qu'elle ne garantit pas, et sur quelle preuve (« Ce que
  la spec garantit, et ce qu'elle ne garantit pas »).
- Un guide du RSSI qui dit ce que sont les niveaux, et ce qu'ils ne sont pas.

Non-objectifs :

- **Une protection réglementaire.** Les niveaux sont une règle d'acheminement à l'intérieur d'une
  instance. Ils ne sont ni une mention de protection comme la Diffusion Restreinte, ni une
  classification au sens du secret de la défense nationale (Secret, Très Secret, depuis la réforme
  de 2021), ni le classement d'un système d'information sensible au sens de l'instruction
  interministérielle n° 901. Ils ne rendent pas une instance apte à traiter ces informations : cette
  aptitude vient de l'homologation de l'instance et de son hébergement, pas d'un réglage. Une
  instance ne traite que ce que son homologation permet, quel que soit le niveau le plus haut
  déclaré (question 5).
- **La détection automatique de la sensibilité.** Le niveau se déclare ; il ne se devine pas
  (« Autres voies écartées »).
- **Le masquage des noms avant le modèle.** Il est porté par
  [#590](https://github.com/wevalue-consulting/escouade/issues/590), une option que le client active
  (question 6).
- **Ce que la personne recopie elle-même ailleurs**, par le presse-papiers ou par courriel, comme
  dans la spec 17.
- **Les systèmes du client** : son collecteur de journaux (l'export du registre vers un SIEM), ses
  sauvegardes. Ils sont dans le périmètre de son homologation, pas d'une destination d'Escouade.
- **Le coût d'un second modèle.** Héberger un modèle demande des machines ; la spec ne l'impose pas.
  Une instance sans niveaux ne change pas.

## Ce qui existe déjà

### 1. Le modèle d'un tour aujourd'hui

- **Un seul bloc `model` par paquet**, avec un fournisseur (`openai` ou `anthropic`), une clé et un
  modèle par défaut (`server/src/tenant-package.ts:306-310`, `:790-841` ;
  `examples/service-public/model.yaml:4-8`, `albert-large` par défaut). `BOT_MODEL` et
  `BOT_PROVIDER` le remplacent (`server/src/copilot.ts:487-517`).
- **Un seul point d'accès par fournisseur.** La clé ne part que vers l'adresse écrite
  (`OPENAI_BASE_URL` ou `ANTHROPIC_BASE_URL`), et aucune adresse n'est devinée
  (`server/src/model-address.ts:6-26`, `:64-69`).
- **La personne choisit un modèle par conversation**, parmi ceux que le catalogue offre : en équipe,
  ceux que `MODEL_ALLOWLIST` ou l'administrateur autorisent
  (`server/src/channels/model-choice.ts:1-19`, `:126-137` ;
  `server/src/admin/model-allowlist-config.ts:12-23` ; `server/src/model-catalogue.ts:1172-1176`).
  Le choix est gardé par le serveur, par personne et par conversation
  (`server/src/db/schema/core.ts:529-539`), et relu à chaque tour (`server/src/copilot.ts:2959-2994`).
  Le sélecteur est dans le composeur (`app/src/components/channels/composer/model-picker.tsx`).
- **Pas de modèle par collègue IA dans le serveur.** Le profil d'un collègue IA n'a pas de colonne
  de modèle (`server/src/db/schema/coworker.ts:30-80`), et une fiche du paquet non plus : le paquet
  n'a que son bloc `model`.
- **Des collègues IA qui appellent le modèle hors du serveur.** Trois cas font tourner un collègue IA
  sur un autre modèle que celui du paquet, sans passer par le serveur pour l'appel :
  - un collègue IA relié à un agent externe, ce que seul un administrateur fait
    (`docs/guide/administrateurs.md:1423-1428`) ;
  - `agent-bot`, servi par le déploiement, qui a son propre modèle, à `OPENAI_BASE_URL`
    (`AGENT_BOT_MODEL`, `docker-compose.yml:551-554`) ;
  - le harnais que le déploiement installe. Il reçoit le choix de la personne quand ce choix vient
    de sa propre liste, et garde son modèle sinon (`server/src/copilot.ts:1652-1670`).
- **Ce qui est noté.** Chaque tour inscrit le modèle qui l'a servi dans `model_usage`
  (`server/src/db/schema/admin.ts:140-170`) et dans une ligne de journal `run-model`
  (`server/src/copilot.ts:3001-3020`). Ni le point d'accès ni une sensibilité n'y figurent : il n'y en
  a qu'un.

### 2. Les appels annexes, sur le même modèle

| Appel | Ce qu'il envoie | Repli d'aujourd'hui quand l'appel échoue | Source |
|---|---|---|---|
| Routeur | le message sans destinataire | le collègue IA par défaut | `server/src/routing/model.ts:7-14`, `:282-299` (`ROUTER_MODEL`, même adresse) |
| Relecture automatique | l'action à relire | demander à la personne | `server/src/routing/model.ts:12-14` ; `server/src/approvals/policy.ts:805-807`, `:923` |
| Choix des outils | la demande | offrir tout ce qui convient | `server/src/routing/model.ts:12-14` |
| Titre | le début de l'échange | la conversation garde le nom de ses collègues IA | `server/src/channels/summary.ts:1-2` ; `rssi.md:32` |
| Apprentissage | les conversations privées terminées, quand la personne l'active | rien n'est proposé | `rssi.md:33` ; `server/src/apprentissage/cablage.ts:69` |
| Résumé d'un appel vocal | la transcription de l'appel | la transcription reste, sans résumé | `server/src/voice/summary.ts:24-35` ; `server/src/voice/session-routes.ts:113-130` ; `rssi.md:30` |
| Résumé d'un sujet (#507, spec 15) | un extrait du sujet qui se clôt | le sujet suivant commence sans résumé, et le dit | spec 15, « Ce qu'on ajoute » (« Qui l'écrit », « Quand ») |

Tous vont au point d'accès des conversations, avec sa clé (`rssi.md:30`). Chacun a déjà un repli :
un appel annexe qu'un niveau interdit peut retomber sur le même, sans rien de nouveau pour la
personne.

Le serveur appelle aussi le modèle **hors de toute conversation**, par `createModelCompleter`
(`server/src/routing/model.ts:60`), sur un texte qu'un administrateur écrit :

- les traductions d'une règle écrite en français : règles d'approbation
  (`server/src/approvals/rule-translate.ts`), limites de l'ordinateur
  (`server/src/computer/policy-translate.ts`, `writeBoundaries` à `server/src/index.ts:928`),
  capacités (`server/src/admin/capability-translate.ts`), réseau
  (`server/src/admin/network-routes.ts`), accords d'applications
  (`server/src/plugins/grant-translate.ts`) ;
- une question au registre (`askTheAuditTrail`, `server/src/index.ts:941`) ;
- « Ce qui se passerait » (`readWhatIfQuestions`, `server/src/index.ts:949`).

La liste des modèles et la vérification du modèle vont au même point d'accès, avec la clé, sans
aucun texte (`rssi.md:30`).

### 3. Les autres destinations

| Destination | Ce qui l'ouvre aujourd'hui | Source |
|---|---|---|
| Dictée par le serveur | `TRANSCRIPTION_*`, une adresse | `server/src/dictation/config.ts:11-38` ; `rssi.md:34` |
| Dictée du navigateur | `OPENBOT_BROWSER_DICTATION`, fermée par défaut, reconnaissance sur l'appareil | `server/src/sovereign-defaults.ts:33-36` ; `rssi.md:36` |
| OCR des PDF scannés | `OCR_*`, fermé sans elles ; le PDF part entier | `server/src/documents/ocr-config.ts:50-56` ; `rssi.md:35` |
| Voix en direct | `VOICE_*`, fermée par défaut | `server/src/voice/config.ts:18-22` ; `rssi.md:38` |
| Recherche web | `SEARXNG_URL` ; Parallel, Exa, Firecrawl par `OPENBOT_WEB_RESEARCH_VENDORS` | `rssi.md:27`, `:29` |
| Collections Albert | ajoutées par un administrateur ; la question part à `OPENAI_BASE_URL`, avec la clé des modèles | `rssi.md:31` |
| Applications | ajoutées par un administrateur, puis le compte de chaque personne ou une clé de l'instance | `rssi.md:45-52` |
| Courtiers d'applications (Composio, Arcade) | `COMPOSIO_API_KEY`, `ARCADE_API_KEY`, fermés par défaut ; les arguments d'une application branchée par courtier passent par lui | `rssi.md:53` |
| Interface générative | `OPENBOT_GENERATIVE_UI=true`, fermée par défaut ; le navigateur de la personne charge ce que le HTML écrit par le modèle demande | `rssi.md:25` |
| Ordinateur des collègues IA | politique réseau par groupe de l'annuaire du propriétaire, vide par défaut ; le filtre ne voit pas le terminal (paragraphe suivant) | `server/src/computer/policy-network.ts:7-19`, `:45-57` ; `rssi.md:62` |
| Collègue IA relié à un agent externe | un administrateur, à la création | `rssi.md:60` ; `server/src/agents/runtime-agents.ts:49` |
| Notifications mobiles (Expo) | `OPENBOT_EXPO_PUSH`, fermées par défaut ; le titre et le début du message partent | `rssi.md:54` |
| Slack, Teams (OpenTag), SMS (Twilio) | `OPENTAG_*`, `TWILIO_*`, fermés par défaut ; non retenus (spec 09) | `rssi.md:58` |
| Courriel d'avis (spec 21, PR 731) | texte fixe, sans contenu de la conversation | spec 21, « Risques et mesures » |
| Salon Tchap (spec 21, PR 731) | le salon **est** la conversation : ce que la personne y écrit va au sujet, la réponse revient dans le salon ; les cartes y arrivent avec leurs champs | spec 21, « Ce qu'on ajoute », 7 et 8 |

La plupart des destinations s'ouvrent pour toute l'instance. L'ordinateur suit le groupe de son
propriétaire, et une application suit les droits, le compte de la personne et, sur une instance à
services, le service (spec 17). Aucune ne dépend du niveau de ce que contient la conversation. Deux
règles dépendent déjà de la conversation, mais de ce qu'elle a lu, pas de sa sensibilité : la carte
du contenu extérieur, qui juge toute adresse d'après ce que la conversation a lu
(`outsideContentAsks`, `server/src/approvals/outside-content.ts:987-1006`), et le web fermé à un
spécialiste consulté, parce qu'une requête écrite après un contenu tiers partirait vers les moteurs
(`server/src/agents/consultation.ts:25-29`).

**Le terminal de l'ordinateur échappe au filtre.** Le filtre du poste juge la navigation, mais ne
voit pas une connexion directe du terminal (`curl --noproxy '*'`, socket brute) : la liste
d'autorisation, même vide, ne ferme pas le terminal (`rssi.md:62`). Seul le réseau le ferme, dans la
composition avec le serveur dedans : les postes n'y sortent que par le mandataire `sortie`, qui
n'admet que les hôtes de `SORTIE_HOTES`. C'est un réglage de toute l'instance, pas d'un poste ni
d'un groupe : tous les postes du superviseur sont sur le même réseau
(`supervisor/src/environment.ts:76-100`). L'installation d'essai et l'image tout-en-un ne sont pas
fermées ainsi ; le guide y donne la règle `deny: intent == "run_command"`, jugée par le serveur
avant le poste (`rssi.md:62` ; `server/src/computer/gateway.ts:1664-1671`). **Aucun contrôle du
réseau par poste, ni par niveau, n'existe aujourd'hui.**

### 4. Ce qui ressemble déjà à un niveau

- **La marque du contenu extérieur.** Le serveur sait si un modèle a sous les yeux un contenu tiers
  (`hasReadOutsideContent`, `server/src/approvals/outside-content.ts:267-285`). La règle est jugée à
  chaque appel, avant toute autorisation (`:987-1006`). Un sous-agent en hérite par une phrase écrite
  par le serveur (`OUTSIDE_CONTENT_INHERITED`, `:88-89` ; `server/src/agents/subagent.ts:347-354`).
  C'est le modèle d'un niveau qui monte et se transmet. La marque se déduit des messages, à chaque
  appel ; un niveau, lui, devra être gardé (« Ce qu'on ajoute », 3).
- **Le service d'une source** (spec 17). Une source à clé de l'instance porte un service ou
  « commune » (`server/src/plugins/plugin-store/source-scopes.ts:16-45`). La porte de chaque appel
  refuse avant tout envoi, et inscrit `mcp.call_rejected` avec le motif `other_service`
  (`server/src/plugins/plugin-store/calls.ts:113-130`, `:342-357`). Sur une instance à services, une
  source sans service est refusée (spec 17, « Ce qu'on ajoute », 3, « Sans service, fermé »). C'est
  la forme d'un niveau posé sur une application, et d'un refus à la porte.
- **Les services d'un fait retenu.** Un fait observé par un collègue IA garde les services du tour
  où il s'est formé (`server/drizzle/0103_services_du_tour.sql`), et n'est rendu qu'à un tour de ces
  services (`server/src/memory/store.ts:116-125`). La mémoire d'un niveau suivra la même forme.
- **La politique réseau par groupe.** Le groupe de l'annuaire du propriétaire choisit la politique
  de son ordinateur, sauf si celle de l'organisation est verrouillée
  (`server/src/computer/policy-network.ts:7-11`). C'est un réglage par population, pas par donnée.

### 5. Ce qui entre dans un tour, et ce qui passe d'une conversation à une autre

C'est l'inventaire contre lequel la règle de la spec se vérifie (« Ce qu'on ajoute », « La règle »).

- **Le message de la personne**, au début du tour. Avec la spec 14, il peut aussi entrer **pendant**
  le tour : un message envoyé pendant qu'un collègue IA travaille est remis « entre deux pas » du
  tour en cours, par la file `queued_messages`, dans un tour lancé par l'onglet, repris après une
  validation, une tâche programmée dans la conversation de la personne ou un relais qui revient
  (spec 14, « Ce qu'on ajoute », 2, et son tableau ;
  `server/src/channels/file-d-attente-serveur.ts`). La remise entre deux pas est décidée, pas encore
  livrée ([#428](https://github.com/wevalue-consulting/escouade/issues/428), ouverte).
- **Les pièces jointes.** Un PDF est lu, OCR compris, **à son dépôt**
  (`POST /api/channels/:id/attachments`), avant l'envoi du message, parce que c'est le seul moment
  où la personne peut entendre pourquoi il est refusé (`server/src/channels/pdf-attachments.ts:6-7`,
  `:109-116` ; `server/src/channels/attachments.ts:959-961`). Son texte est gardé en mémoire du
  serveur, pas en base : après un redémarrage, le premier tour qui relit le PDF le renvoie à l'OCR
  (`server/src/channels/pdf-attachments.ts:138-140`).
- **La consultation et le sous-agent.** Le tour du collègue IA qui consulte attend la réponse du
  spécialiste, qui revient dans ce tour (`server/src/agents/subagent.ts:429-468`). Une action qui
  demande la personne n'est pas décidée dans la consultation : elle revient à la conversation qui
  consulte (`server/src/agents/subagent.ts:150`, `:317`).
- **Les tâches programmées, les objectifs et les déclencheurs.** Le modèle les crée dans une
  conversation, avec une instruction qu'il écrit et que la base garde
  (`server/src/db/schema/coworker.ts:121-122` pour une tâche ;
  `server/src/db/schema/responsibilities.ts:50-58` pour un objectif, avec ses critères, son
  avancement et son dernier résultat). Ils peuvent écrire dans une **autre** conversation que la
  personne nomme (`server/src/plugins/builtin-routines.ts:113-117` ;
  `server/src/responsibilities/chat-tools.ts:125-127`). `update_routine` change l'instruction ; un
  déclencheur (`create_trigger`, `server/src/responsibilities/trigger-tools.ts`) réveille un
  objectif sur un événement venu d'une application. Une carte dans une tâche ou un objectif attend
  la personne, et le tour reprend après sa décision
  (`server/src/approvals/resume-sweep.ts:268-271`).
- **L'ordinateur.** Chaque personne a un poste, partagé par tous ses collègues IA. Un collègue IA
  « Isolé » a le sien, sauf, sur une instance à services, s'il est public ou publié : il prend
  alors le poste de la personne du tour (`server/src/computer/computer-key.ts:7-11`, #605). Les
  fichiers d'un poste restent d'un tour à l'autre (`agent-computer/src/workspace.ts:3-5`).
- **Les sources de mémoire.** Le contenu d'une application connectée est importé en mémoire et donné
  au collègue IA à chaque tour, hors de la porte de chaque appel
  (`server/src/memory/runtime.ts:43-47`). Les sources d'office sont fermées par défaut, mais une
  personne en ajoute une à la main (`server/src/sovereign-defaults.ts:37-40`).
- **Les faits retenus.** Un fait que la personne dicte (`remember_personal_fact`,
  `server/src/memory/tools.ts:152-157`) va à tous ses collègues IA
  (`server/src/memory/store.ts:98-103`), comme un fait écrit à l'écran de la mémoire. Un fait observé
  par un collègue IA reste à lui (même endroit).
- **Le résumé d'un sujet** (#507, spec 15) porte un extrait d'un sujet au suivant.

### 6. Ce qui est relevé ailleurs

- **#590** porte le masquage des noms des personnes avant le modèle, une option que le client
  active. #577 (le projet de délibération) le renvoie à cette issue à part. Rien de tel n'existe
  dans `server/src`.
- **#551** prévoit la matrice des flux du dossier de sécurité type : elle dira quels flux existent.
  Cette spec dit quelle donnée a le droit d'y passer ; la matrice gagnera une colonne « plafond ».

## Ce qu'on ajoute

### La règle

Une seule règle couvre chaque chemin, plutôt qu'une règle par chemin. Elle a quatre parties.

- **Tout a un niveau dès sa naissance, et le garde** : un message, une pièce jointe, une lecture, la
  réponse d'une consultation, un objet qui dure (« Mots de cette spec »). Un objet qui dure monte
  quand on y écrit depuis plus haut, et ne redescend pas.
- **Le niveau d'une conversation monte, et ne redescend jamais.** C'est le plus haut de ce qui y est
  entré, et de son plancher.
- **Rien n'entre dans un tour au-dessus de son plafond.** Avant qu'une donnée entre dans un tour, le
  serveur compare son niveau au plafond du tour. Au plus le plafond, elle entre, et la conversation
  monte à son niveau, avec une ligne (point 8). Au-dessus, elle n'entre pas dans ce tour ; la suite
  dépend de qui l'apporte (tableau ci-dessous).
- **Rien ne part vers une destination au-dessous du niveau de ce qui part.** Avant tout envoi, le
  serveur compare le niveau de ce qui part au plafond de la destination. Ce qui part d'un tour est
  la conversation que le modèle relit : son niveau est celui de la conversation. Au-dessus du
  plafond, l'envoi est refusé. Seul un appel vers une application peut passer, par une carte fermée
  que la personne décide (point 5).

Il en découle un invariant, simple à tester : **aucun tour n'appelle le modèle dans une
conversation dont le niveau dépasse son plafond.** Si la conversation monte au-dessus pendant un
tour, ce tour s'arrête à son pas suivant, avant d'appeler le modèle. L'appel déjà parti ne portait
que ce qui était entré avant la montée. Ce que le tour a fait reste dans l'historique, et le tour
suivant se résout au nouveau niveau (point 4). Le nouveau modèle relit un historique d'un niveau
plus bas que son plafond : rien ne déborde.

Qui apporte la donnée décide de la suite, quand elle dépasse le plafond du tour :

| Qui l'apporte | Au plus le plafond du tour | Au-dessus |
|---|---|---|
| **La personne** : un message, une pièce jointe, le choix « Niveau » | La donnée entre ; la conversation monte. | La personne a décidé : la conversation monte. Un tour en cours s'arrête à son pas suivant. Le tour suivant prend la donnée, sur un modèle permis au nouveau niveau ; s'il n'y en a aucun, il est refusé, rien ne part, et la personne le lit. |
| **Le modèle** : une lecture d'application ou de collection, une recherche, une consultation, la lecture d'un fichier du poste | La donnée entre ; la conversation monte, avec une ligne. | Refusée avant tout envoi : rien n'entre, la conversation ne monte pas. Le modèle ne monte jamais une conversation au-dessus du plafond de son tour, sinon un contenu tiers piégé pourrait la bloquer en haut. La personne monte le niveau elle-même si elle le veut, et le message de refus le lui dit. |
| **Un objet qui dure** (tâche programmée, objectif, déclencheur, relais, résumé d'un sujet) et **le collègue IA lui-même** (son plancher) | Il entre ; la conversation monte. | Comme la personne : la conversation monte, un tour en cours s'arrête à son pas suivant, et le tour qui le prend se résout au nouveau niveau. S'il n'y a aucun modèle permis, le tour est refusé, et la conversation le dit. |
| **Le serveur, de lui-même** : faits retenus, sources de mémoire | Donné seulement si la conversation est déjà à son niveau ou plus haut. | Jamais donné. Ce qui arrive sans que personne le demande ne monte jamais une conversation. |

Chaque chemin de « Ce qui existe déjà » en est un cas. C'est la vérification de la règle :

| Chemin | Entrée ou sortie | Ce que la règle donne | Point |
|---|---|---|---|
| Message, au début d'un tour | entrée, par la personne | la conversation monte au niveau choisi, au moins au plancher des services de son autrice ; le tour se résout à ce niveau | 3, 4 |
| Message remis entre deux pas (spec 14, #428) | entrée, par la personne, pendant un tour | au plus le plafond du tour : remis. Au-dessus : pas remis ; le tour s'arrête à son pas suivant, et le message ouvre le tour suivant, au nouveau niveau | 3, 4 |
| Choix « Niveau » du composeur | la conversation monte, au serveur, dès le choix | un tour en cours dont le plafond est dépassé s'arrête à son pas suivant | 3 |
| Pièce jointe, et son OCR au dépôt | entrée par la personne, puis sortie vers l'OCR | le dépôt vient après le choix « Niveau », déjà monté au serveur ; l'OCR ne reçoit le PDF que si son plafond couvre ce niveau | 3, 7 |
| Relecture d'un PDF scanné après un redémarrage | sortie vers l'OCR | jugée au niveau de la conversation à ce moment ; au-dessus, refusée, et le tour le dit | 7 |
| Consignes et connaissances du collègue IA (son plancher) | entrée, à chaque tour qu'il prend | partout où il répond : conversation, groupe où on le nomme ou l'ajoute, relais reçu, tâche programmée, consultation. La conversation monte à son plancher, ou il ne répond pas | 3, 6 |
| Lecture d'une application ou d'une collection, recherche web, lecture d'un fichier du poste | entrée, demandée par le modèle | au plus le plafond : entre et monte. Au-dessus : refusée | 5, 6, 7 |
| Réponse d'une consultation | entrée, demandée par le modèle | le plafond de la consultation est le plus bas des deux ; la conversation qui consulte monte au retour | 6 |
| Fait retenu, source de mémoire | entrée, par le serveur | donné seulement à une conversation de son niveau ou plus haut | 5 |
| Tâche programmée, objectif, déclencheur | objet qui dure | il porte le plus haut niveau des conversations où son instruction a été écrite ou changée, et de ce qu'on y écrit ensuite. Chaque exécution monte la conversation où elle écrit, ou est refusée | 6 |
| Événement qui réveille un objectif | entrée, venue d'une application, au début d'un tour | il porte le niveau de l'application d'où il vient, et monte la conversation où l'objectif écrit, comme l'objectif lui-même ; sans modèle permis, l'exécution est refusée | 5, 6 |
| Relais, résumé d'un sujet | objet qui dure | la conversation qui le reçoit monte à son niveau, ou il est refusé | 6 |
| Fichier du poste | objet qui dure | un poste par niveau : un fichier ne se lit que du poste de son niveau | 6 |
| Appel au modèle d'un tour, appel annexe | sortie | le résolveur ne retient qu'un point d'accès dont le plafond couvre le niveau ; sinon le tour est refusé, ou l'appel annexe prend son repli | 4 |
| Appel au modèle hors conversation | sortie | au premier niveau, sur le point d'accès par défaut | 4 |
| Arguments d'un appel d'application, par courtier ou non | sortie | vers plus bas que la conversation : carte fermée, ou refus | 5 |
| Dictée, voix, OCR, recherche web, interface générative | sortie | refusées au-dessus de leur plafond | 7 |
| Ordinateur : navigation, saisie dans une page, téléchargement, terminal | sortie | au-dessus du plafond de l'ordinateur, refusés par le serveur avant le poste | 6 |
| Agent externe, harnais du déploiement | sortie | le tour ne leur est pas confié au-dessus de leur plafond | 7 |
| Tchap, notifications mobiles, Slack, Teams, SMS | sortie | texte fixe, ou refus | 7 |

Une carte qui naît dans un tour sans la personne fait comme toute carte aujourd'hui. Dans une tâche
programmée, un objectif ou un déclencheur, elle attend la personne dans la conversation où le tour
écrit, et le tour reprend après sa décision. Dans une consultation, l'action revient à la
conversation qui consulte (« Ce qui existe déjà », 5). L'exploitant qui choisit le refus au lieu de
la carte (question 4) n'a pas d'attente.

### 1. Un modèle par collègue IA (issue 1)

- Le propriétaire d'un collègue IA, ou un administrateur, lui choisit un modèle parmi ceux que le
  catalogue offre. Une fiche du paquet peut en nommer un (clé `model`, proposée).
- Le modèle d'un tour se résout ainsi, au serveur : le choix de la personne pour cette conversation ;
  sinon le modèle du collègue IA ; sinon le modèle par défaut de l'instance. Avec des niveaux, chaque
  étape n'est retenue que si le modèle est permis au niveau de la conversation (point 4).
- Un modèle retiré du catalogue laisse le collègue IA au défaut, comme un choix de conversation
  retiré aujourd'hui (`server/src/channels/model-choice.ts:14-18`).
- Le registre écrit le changement (`bot.model_changed`, nom proposé).
- Un collègue IA servi par un harnais du déploiement ou relié à un agent externe garde le modèle de
  son harnais ou de son agent : le serveur ne le choisit pas. Avec des niveaux, il est traité comme
  une destination, avec son plafond (point 7). Avec plusieurs points d'accès, un harnais ne reçoit,
  comme choix de la personne, qu'un modèle du point d'accès qu'il appelle, tiré de sa propre liste.

### 2. Plusieurs points d'accès, chacun avec son plafond (issue 2)

- L'exploitant nomme des points d'accès supplémentaires, chacun avec son adresse, sa clé et ses
  modèles, à côté de celui d'aujourd'hui. Les noms des variables sont à fixer par l'issue (par
  exemple `OPENBOT_MODELES=interne`, puis `OPENBOT_MODELES_INTERNE_BASE_URL` et
  `OPENBOT_MODELES_INTERNE_API_KEY`). La règle de `model-address.ts` vaut pour chacun : une clé sans
  adresse refuse le démarrage.
- Le catalogue réunit les modèles de tous les points d'accès. Un modèle se désigne par son point
  d'accès et son nom, pour que deux points d'accès qui servent le même nom ne se confondent pas.
- Chaque point d'accès a un plafond, que l'exploitant écrit. Sans niveaux déclarés, les plafonds ne
  servent à rien et ne se lisent pas.
- `model_usage` et la ligne `run-model` notent le point d'accès de chaque tour.
- La liste et la vérification des modèles vont à chaque point d'accès, avec sa propre clé ; elles
  ne portent aucun texte.

### 3. Les niveaux et le niveau d'une conversation (issue 3)

- **La déclaration.** L'exploitant déclare de deux à quatre niveaux, dans l'ordre (proposé :
  `OPENBOT_NIVEAUX=Public,Interne,Réservé`). Un seul niveau, ou aucun, revient au comportement
  d'aujourd'hui. Le démarrage est refusé si un nom revient deux fois, ou contient un mot d'une
  mention réglementée (question 5).
- **Les plafonds.** L'exploitant écrit le plafond de chaque destination qu'il ouvre par une variable :
  chaque point d'accès, chaque harnais du déploiement, la dictée, l'OCR, la voix, la recherche web,
  l'interface générative, les courtiers d'applications, les agents externes, l'ordinateur des
  collègues IA, Tchap, les notifications mobiles, Slack, Teams et les SMS. Une destination ouverte
  sans plafond écrit a le plafond le plus bas : fermée au-dessus, comme le reste du fork.
  L'administrateur pose, à l'écran, le niveau de chaque application (point 5).
- **Une échelle, pas des listes.** Une destination permise à un niveau l'est à tous les niveaux
  plus bas. Avec des plafonds, c'est vrai par construction ; avec une liste de destinations par
  niveau, une erreur d'écriture ouvrirait au niveau haut ce que le niveau bas ferme.
- **Le niveau est gardé par la conversation**, au serveur, par une colonne de la conversation
  (nom proposé : `channels.niveau`), partagé par tous les membres d'un groupe. Il commence au
  plancher : le plus haut de celui du collègue IA et de ceux des services de la personne
  (question 3). Il monte selon la règle, à chaque entrée (« La règle ») :
  - **dès que la personne le choisit**, dans le composeur. Le choix est envoyé au serveur à
    l'instant, avant tout dépôt de pièce et avant le message : un PDF déposé ensuite l'est déjà au
    nouveau niveau ;
  - quand un message entre : au niveau choisi, et au moins au plancher des services de son autrice,
    ce qui compte dans un groupe de plusieurs personnes ;
  - quand un collègue IA y prend un tour, à son plancher ;
  - quand un collègue IA lit une application d'un niveau plus haut (point 5) ;
  - quand un objet qui dure y entre, ou un contenu d'une conversation d'un niveau plus haut
    (point 6).
- **Un tour en cours s'arrête quand le niveau dépasse son plafond.** Le serveur relit le niveau de
  la conversation avant chaque pas. S'il dépasse le plafond du tour, le tour s'arrête là, comme par
  « Arrêter », avec une ligne (point 8) ; un message en attente n'est pas remis entre deux pas et
  ouvre le tour suivant, au nouveau niveau (spec 14 : un message d'une exécution arrêtée n'est pas
  perdu). C'est la ligne à ajouter au tableau des tours de la spec 14 : « Tour dont le plafond est
  dépassé par le niveau du message : à la fin du tour, qui s'arrête au pas suivant ». L'issue 3 la
  reporte dans la spec 14 et dans le guide, une fois cette spec confirmée.
- **Il ne redescend jamais.** Ni la personne ni l'administrateur ne le baissent (question 9).
  « Retirer » le résumé porté d'un sujet (spec 15) ne le baisse pas non plus : le collègue IA l'a déjà
  lu. Pour repartir plus bas, la personne ouvre un nouveau sujet sans reprendre le précédent.
- **Une pièce jointe n'a pas de niveau stocké à part** en v1. Elle ne quitte pas sa conversation,
  dont le niveau, qui couvre celui de sa naissance, lui sert de niveau. La personne monte la
  conversation avant le dépôt si la pièce l'exige. La route du dépôt lit le niveau de la
  conversation au serveur, et un PDF scanné ne part à l'OCR que si son plafond couvre ce niveau
  (point 7).

### 4. Le modèle de chaque tour et de chaque appel annexe (issue 3)

- **Un seul résolveur**, au serveur, répond à une question : quel modèle, sur quel point d'accès,
  pour ce tour ou cet appel, à ce niveau. Le tour d'un collègue IA et chaque appel annexe passent par
  lui.
- **Pour un tour** : la résolution du point 1, en ne retenant que des modèles dont le point d'accès
  couvre le niveau ; puis le modèle par défaut que l'exploitant donne à ce niveau, s'il en donne un.
  Sinon, le tour est refusé avant tout envoi, avec un message de refus (point 8). Un collègue IA
  servi par un harnais ou un agent externe n'a pas de modèle à résoudre : son tour est refusé si le
  plafond de son harnais ou de son agent est sous le niveau (point 7).
- **Pour un appel annexe** : le modèle de l'appel, s'il est permis ; sinon, l'appel n'est pas fait et
  son repli d'aujourd'hui s'applique (« Ce qui existe déjà », 2) : le titre n'est pas écrit et la
  conversation garde le nom de ses collègues IA ; le routeur laisse le message au collègue IA par
  défaut, ou, dans un groupe, à ceux qu'on nomme (spec 23, si elle est retenue) ; la relecture
  automatique demande à la personne ; le choix des outils offre ce qui convient ; le résumé d'un
  appel vocal n'est pas écrit et la transcription reste ; le sujet suivant commence sans résumé et
  le dit. L'apprentissage ne lit que les conversations du premier niveau (question 8).
- **Pour un appel hors conversation** (« Ce qui existe déjà », 2) : le premier niveau, sur le point
  d'accès par défaut. Ces appels ne lisent qu'un texte qu'un administrateur écrit à un écran
  d'administration, jamais une conversation. Le guide de l'administrateur dit où part ce texte.
- **Dans un tour, le modèle ne change pas.** Le niveau, lui, peut monter pendant le tour jusqu'au
  plafond du tour, par une lecture permise. Au-delà, la règle joue : une demande du modèle est
  refusée (point 5) ; ce qu'apporte la personne ou un objet qui dure arrête le tour à son pas
  suivant (point 3). Le tour suivant est une nouvelle exécution, dont le résolveur choisit le modèle
  à son début, comme aujourd'hui pour chaque exécution (`modelForRun`,
  `server/src/copilot.ts:2975-2994`). Un tour ne voit donc jamais une donnée au-dessus de son
  plafond.
- **Une garde contre l'oubli.** Un test échoue si un module du serveur appelle un modèle sans passer
  par le résolveur, appels hors conversation compris : chacun y passe en se disant hors conversation.
  Le jour où un nouvel appel arrive, le test échoue tant qu'on ne l'a pas fait passer par la règle.
  Les harnais et les agents externes appellent leur modèle hors du serveur : le test ne les voit
  pas, et c'est leur plafond qui les tient (point 7).
- **Le résolveur écrit la preuve.** Chaque appel qu'il permet, tour, appel annexe ou hors
  conversation, laisse une ligne : le genre d'appel, le modèle, le point d'accès, le plafond de ce
  point d'accès au moment de l'appel, et le niveau (point 9).

### 5. Les applications et la mémoire (issue 4)

- **Le niveau d'une application.** L'administrateur pose, à l'écran des applications, le niveau de
  chacune, comme le service de la spec 17. Il vaut dans les deux sens : ce qu'on y lit est de ce
  niveau, et c'est son plafond pour ce qu'on lui envoie. Une application qui mêle des niveaux se
  classe à son plus haut. C'est prudent pour ce qu'on y lit, mais c'est aussi le plafond le plus
  haut pour ce qu'on lui envoie. Le guide de l'administrateur le dit, et demande de classer au plus
  bas de ce qu'elle laisse sortir une application dont les outils renvoient ailleurs (un serveur MCP
  public, une application qui transmet à un tiers), ou de séparer ses sources.
- **Une application branchée par un courtier** (Composio, Arcade) ne se classe pas au-dessus du
  plafond du courtier : ses arguments passent par lui. L'écran le refuse.
- **Une application non classée est fermée.** Sur une instance à niveaux, une application sans
  niveau posé est refusée à la porte de chaque appel, en lecture comme en écriture, tant que
  l'administrateur ne l'a pas classée, comme « Sans service, fermé » de la spec 17. L'écran la
  signale (question 11).
- **Ce que le modèle reçoit.** La porte de chaque appel refuse, avant tout envoi, la lecture d'une
  application dont le niveau dépasse le plafond du tour. Elle inscrit `mcp.call_rejected`, avec un
  motif propre (`level`, nom proposé). Une lecture permise monte la conversation au niveau de
  l'application, si elle était plus bas. Un appel permis inscrit, dans `mcp.call_succeeded`, le
  niveau de la conversation et celui de l'application.
- **Ce qui part vers l'application.** Tout appel envoie des arguments : une requête de recherche, un
  nom, un numéro de dossier, le corps d'un document. Un appel, **lecture comprise**, vers une
  application d'un niveau plus bas que la conversation passe donc par une carte fermée
  (« Autoriser une fois », « Refuser ») qui nomme les deux niveaux, comme celle du contenu extérieur
  (`server/src/approvals/outside-content.ts:67-71`). Aucune règle ni relecture automatique ne la
  contourne. L'exploitant peut en faire un refus (question 4).
- **Les collections Albert** portent un niveau, comme leur service (spec 17, point 3). La question et
  les documents partent au point d'accès qui les sert : le niveau d'une collection ne dépasse jamais
  le plafond de ce point d'accès, et l'écran le refuse.
- **La mémoire.** Chaque fait porte un niveau (colonne proposée, comme `turn_services`) :
  - un fait observé par un collègue IA, celui de la conversation où il s'est formé ;
  - un fait que la personne dicte (`remember_personal_fact`), celui de la conversation où elle le
    dicte ;
  - un fait écrit à l'écran de la mémoire, celui que la personne choisit, le premier par défaut
    (question 14) ;
  - un fait importé par une source de mémoire, celui de son application ; une application non
    classée n'importe rien.

  Un fait n'est donné, au début d'un tour comme par un rappel, qu'à une conversation de son niveau
  ou plus haut. Ce que le serveur donne de lui-même ne monte jamais une conversation (« La
  règle »). Un fait garde son niveau quand on le change, ou monte s'il est changé depuis plus haut.

### 6. Ce qui passe d'une conversation à une autre (issues 5 et 6)

- **Consultation et sous-agent.** Le tour du spécialiste commence au niveau de la conversation qui le
  lance, ou à son propre plancher s'il est plus haut. Son plafond est le plus bas de deux : celui de
  son propre point d'accès, et celui du tour qui le lance, puisque sa réponse revient dans ce tour.
  - Si son niveau de départ dépasse ce plafond, la consultation est refusée avec une phrase fixe, que
    le collègue IA qui consulte lit.
  - Ses lectures sont jugées contre ce plafond, à la porte de chaque appel.
  - Au retour, la conversation qui consulte monte au niveau que la consultation a atteint. Ce niveau
    ne dépasse jamais le plafond du tour qui consulte : la règle du point 4 tient.
  - Un spécialiste dont le plancher dépasse le niveau de la conversation qui consulte la fait donc
    monter, si le tour qui consulte le permet (question 12).
- **Le plancher d'un collègue IA vaut partout où il répond.** C'est le niveau de ce qu'il apporte à
  chaque tour : il entre avec lui (« La règle »). Dans une conversation, un groupe où on le nomme
  ou l'ajoute, un relais qu'il reçoit, une tâche qu'il exécute ou une consultation, son tour monte
  la conversation à son plancher si un de ses modèles y est permis. Sinon, il ne répond pas, et la
  conversation le dit (question 12).
- **Relais.** Un relais est un objet qui dure : il porte le niveau de la conversation qui l'envoie.
  La conversation qui le reçoit monte au plus haut de ce niveau et du plancher du collègue IA qui
  le reçoit. Si aucun modèle de ce collègue IA n'est permis à ce niveau, le relais est refusé, et le
  collègue IA qui l'envoie le lit.
- **Groupe.** Le niveau du groupe vaut pour chaque collègue IA du groupe, et chaque membre peut le
  monter. Un collègue IA dont aucun modèle n'est permis à ce niveau ne répond pas, et la
  conversation le dit.
- **Résumé d'un sujet (#507).** L'appel qui l'écrit passe par le résolveur, au niveau du sujet qui se
  clôt. Le résumé porte ce niveau : le sujet suivant commence au niveau du résumé qu'il reçoit
  (question 7). « Retirer » ne le baisse pas.
- **Tâches programmées, objectifs, déclencheurs.** Ce sont des objets qui durent.
  - Chacun porte un niveau : celui de la conversation où son instruction a été écrite par le modèle
    (`create_routine`, `create_goal`, `create_trigger`). Quand on le change (`update_routine`, un
    objectif qui écrit son avancement ou son dernier résultat), il monte au niveau de la
    conversation d'où on le change, s'il est plus haut ; il ne redescend pas.
  - Une instruction écrite à l'écran prend le niveau que la personne choisit, le premier par défaut,
    comme un fait de la mémoire (question 14).
  - Chaque exécution entre dans la conversation où elle écrit : celle-ci monte au plus haut du
    niveau de l'objet, du sien et du plancher du collègue IA. Si aucun modèle de ce collègue IA n'y
    est permis, l'exécution est refusée avant tout envoi, la conversation le dit, et le registre
    l'inscrit.
  - Un événement qui réveille un objectif porte le niveau de l'application d'où il vient. Il entre
    au début de l'exécution, comme l'objectif, et monte la conversation où celui-ci écrit.
  - Les points de suivi et les travaux en tâche de fond suivent la même règle : le niveau de ce qui
    les a fait naître, porté jusqu'à la conversation où ils écrivent.
- **L'ordinateur (issue 6).** Un poste garde des fichiers d'une conversation à l'autre. Sur une
  instance à niveaux, chaque poste est propre à un niveau : le poste d'une personne, et le poste
  dédié d'un collègue IA quand il en a un, se dédoublent par niveau. La clé du poste suit la règle
  d'aujourd'hui (`server/src/computer/computer-key.ts:7-11`, #605) : sur une instance à services, un
  collègue IA « Isolé » mais public ou publié prend le poste de la personne du tour, au niveau de
  la conversation. Un tour reçoit le poste du niveau de sa conversation. Un fichier écrit dans une
  conversation « Réservé » ne se relit donc pas depuis une conversation « Interne » (question 13).
- **Ce qui fait émettre l'ordinateur.** Le filtre du poste ne voit pas le terminal (« Ce qui existe
  déjà », 3), et aucun réseau par poste ni par niveau n'existe. La spec ne promet donc rien qu'un
  contrôle du serveur ne tienne : au-dessus du plafond de l'ordinateur, la porte de l'ordinateur
  refuse au serveur, avant le poste, chaque outil qui peut le faire émettre. Ce sont le terminal
  (`run_command`), la navigation, le clic, la saisie et les touches dans une page, et le
  téléchargement. Restent la lecture, l'écriture et la liste des fichiers du poste. Le poste de ce
  niveau n'ayant jamais reçu un de ces outils, aucun processus n'y tourne qui pourrait émettre à sa
  place, tant que l'exploitant n'a pas baissé le plafond de l'ordinateur après coup. Plus tard, le
  superviseur pourra placer les postes d'un niveau sur un réseau sans sortie, pour leur rendre le
  navigateur sans rien ouvrir (question 18).

### 7. Les autres destinations (issue 7)

Dans une conversation d'un niveau au-dessus du plafond de la destination :

- **la dictée par le serveur** et **la voix en direct** sont refusées, et le composeur ne les offre
  pas. La dictée du navigateur, quand elle est ouverte, l'est aussi : elle reconnaît sur l'appareil,
  mais c'est le navigateur qui le promet (`server/src/sovereign-defaults.ts:33-36`) ;
- **l'OCR** ne reçoit pas le PDF, qui est refusé comme aujourd'hui sans OCR. Le dépôt lit le niveau
  de la conversation au serveur, déjà monté par le choix « Niveau » (point 3). Après un redémarrage,
  le texte lu n'est plus en mémoire du serveur : la relecture qui renverrait le PDF à l'OCR est
  jugée au niveau de la conversation à ce moment. Au-dessus du plafond de l'OCR, elle est refusée :
  le tour reçoit une phrase fixe qui dit que ce PDF scanné ne se relit plus à ce niveau, et la
  conversation le montre (question 17) ;
- **la recherche web** est refusée par la porte de chaque appel, comme pour un spécialiste consulté ;
- **l'interface générative**, quand elle est ouverte, n'est pas offerte au collègue IA : son HTML,
  écrit par le modèle, ferait charger au navigateur de la personne les adresses qu'il nomme ;
- **un courtier d'applications** est jugé avec les applications qu'il branche : elles sont classées
  au plus à son plafond (point 5), et un appel vers elles depuis plus haut passe par la carte, ou
  est refusé ;
- **l'ordinateur des collègues IA** refuse au serveur, avant le poste, chaque outil qui peut le faire
  émettre, terminal compris (point 6) ;
- **un collègue IA relié à un agent externe** ne reçoit pas le tour. Son plafond est celui que
  l'exploitant permet aux agents externes, au plus (question 10) ;
- **un collègue IA servi par un harnais du déploiement** (`agent-bot`, le harnais installé) ne reçoit
  pas le tour. Son plafond est celui que l'exploitant écrit pour ce harnais, au plus celui du point
  d'accès qu'il appelle (question 15). Il ne reçoit comme choix que des modèles de ce point d'accès
  (point 1) ;
- **le salon Tchap** (spec 21) ne reçoit que le texte fixe du courriel d'avis et le lien vers
  Escouade : ni la réponse, ni les champs d'une carte. Un message que la personne y écrit arrive
  quand même à la conversation, dont la réponse ne repart pas vers Tchap ;
- **les notifications mobiles** ne portent ni le titre ni le début du message, seulement un texte
  fixe ;
- **Slack, Teams et les SMS**, fermés par défaut et non retenus (spec 09), sont refusés.

### 8. Ce que voit la personne (issues 3 à 7)

Les mots suivent le skill `openbot-copy` et le glossaire. Chaque phrase est fixe, avec un code du
catalogue `shared/person-messages.ts` ; les noms des niveaux sont ceux que l'exploitant a déclarés.
Propositions :

- dans l'en-tête de la conversation, son niveau, dès qu'il y en a plus d'un ;
- dans le composeur, un choix « Niveau » qui ne propose que de monter ;
- dans la conversation, une ligne écrite par le serveur quand le niveau monte : « Cette conversation
  passe au niveau « Réservé » : <cause>. Elle n'en redescendra pas. » La cause : « vous l'avez
  choisi », « <Personne> l'a choisi », « <Application> est classée à ce niveau », « <Collègue IA>
  travaille à ce niveau », « la tâche « <Titre> » est classée à ce niveau » ;
- un tour arrêté parce que le niveau a dépassé son plafond : « <Collègue IA> s'est arrêté : son
  modèle ne peut pas recevoir le niveau « Réservé ». Ce qu'il a fait reste. Votre message part au
  tour suivant. » ;
- un tour refusé : « <Collègue IA> ne peut pas répondre au niveau « Réservé » : aucun de ses modèles
  n'y est permis. Rien n'a été envoyé. Prévenez votre administrateur. » ;
- une tâche programmée ou un objectif refusé : « La tâche « <Titre> » n'a pas tourné : elle est
  classée « Réservé », et aucun modèle de <Collègue IA> n'y est permis. » ;
- une lecture refusée : « <Collègue IA> n'a pas lu <Application> : elle est classée « Réservé »,
  au-dessus de ce que son modèle peut recevoir. Rien n'a été lu. Pour qu'il la lise, choisissez
  « Réservé » dans le composeur. » La dernière phrase ne vient que si un modèle du collègue IA est
  permis à ce niveau ;
- un PDF scanné qui ne se relit plus : « Ce PDF scanné ne peut plus être relu ici : la
  reconnaissance du texte n'est pas permise au niveau « Réservé ». Joignez sa version texte si vous
  en avez une. » ;
- la carte d'un appel vers plus bas : « Cette conversation est au niveau « Réservé ». <Application>
  est classée « Interne » : ce que <Collègue IA> lui envoie quittera ce niveau. » ;
- une application non classée : « <Application> n'est pas encore classée par votre administrateur :
  elle ne peut pas servir sur cette instance. » ;
- la dictée refusée : « La dictée n'est pas permise au niveau « Réservé ». Écrivez votre
  message. »

Le modèle lit des textes à part, écrits pour lui, en anglais comme le reste de ses consignes.

### 9. Le registre et la preuve (issues 3 à 7)

- Chaque montée de niveau : `conversation.level_raised` (nom proposé), avec la cause, l'ancien et le
  nouveau niveau.
- Chaque refus et chaque carte : la ligne de son chemin (`mcp.call_rejected` avec le motif `level`,
  un tour arrêté ou refusé, une tâche refusée, une dictée refusée, la décision de la carte), sans le
  texte de la conversation.
- **Chaque appel au modèle a sa ligne, avec le plafond du moment.** Les plafonds sont des variables
  que l'exploitant peut changer : la preuve ne peut pas les relire après coup. Le résolveur écrit
  donc, pour chaque appel qu'il permet, le genre d'appel (tour, appel annexe et lequel, hors
  conversation), le modèle, le point d'accès, le plafond de ce point d'accès à cet instant, et le
  niveau. Aujourd'hui, `model_usage` ne note que les tours des collègues IA
  (`server/src/db/schema/admin.ts:140-146`) : l'issue 3 y ajoute ces colonnes et les appels
  annexes, ou une table à côté si l'écran d'usage doit rester aux seuls tours. Un RSSI vérifie alors
  en une requête qu'aucun appel au modèle n'est parti vers un point d'accès dont le plafond, à ce
  moment, était sous le niveau.
- Un appel d'application permis porte les deux niveaux dans `mcp.call_succeeded` (point 5).
- Le guide du RSSI gagne une section « Les niveaux de sensibilité » : ce qu'ils sont, ce qu'ils ne
  sont pas (non-objectifs), comment les déclarer, et comment vérifier. Son tableau des flux donne le
  plafond de chaque destination. Les guides de l'administrateur et des agents suivent.

## Ce que la spec garantit, et ce qu'elle ne garantit pas

Une fois les issues livrées, sur une instance à niveaux.

**Ce qu'elle garantit, et sur quelle preuve :**

| Garantie | Preuve |
|---|---|
| Aucun appel au modèle fait par le serveur (tour, appel annexe, appel hors conversation) ne part vers un point d'accès dont le plafond est sous le niveau de la conversation au moment de l'appel. | Le résolveur unique ; le test qui échoue sur tout appel du serveur qui ne passe pas par lui ; l'essai à deux faux points d'accès ; la ligne de chaque appel, avec le plafond du moment (point 9). |
| Aucun tour n'appelle le modèle dans une conversation dont le niveau dépasse son plafond, et rien n'entre dans un tour au-dessus de son plafond, par chacune des entrées de « La règle ». | Un test par ligne du tableau de « La règle » ; le test « ne redescend jamais ». |
| Aucun envoi vers une application, un courtier, la dictée, la voix, l'OCR, la recherche web, l'interface générative, un agent externe, un harnais ou une messagerie au-dessus de son plafond, sauf par une carte que la personne décide, vers une application. | Un test par destination ; `mcp.call_rejected`, `mcp.call_succeeded` avec les deux niveaux, et la décision de chaque carte au registre. |
| Au-dessus du plafond de l'ordinateur, aucun outil qui peut le faire émettre, terminal compris, n'est donné au poste. | La porte de l'ordinateur, au serveur, avant le poste ; un test par outil, et un essai où `run_command` est refusé avant d'atteindre le poste. |
| Un fichier du poste ne passe pas d'un niveau à un plus bas. | Un poste par niveau ; un test. |

**Ce qu'elle ne garantit pas :**

- **Que le niveau soit juste.** Le niveau se déclare. Un texte réservé collé dans une conversation au
  niveau bas part au modèle de ce niveau. Les planchers réduisent ce risque, sans l'ôter.
- **Ce qu'une destination fait de ce qu'elle reçoit.** Le serveur décide s'il envoie, pas ce que le
  destinataire en fait. Un harnais, un agent externe, un courtier ou une application qui renvoie
  ailleurs tiennent leur plafond par la déclaration de l'exploitant ou de l'administrateur, pas par
  le code d'Escouade. Le guide de l'administrateur le dit (point 5).
- **Un plafond juste.** Un plafond trop haut, écrit par l'exploitant, ouvre ce niveau à la
  destination. Le registre montre après coup, avec le plafond du moment, ce qui y est parti ; il ne
  l'empêche pas.
- **Le terminal sous le plafond de l'ordinateur.** Là où le serveur donne le terminal, il ne voit
  pas où il se connecte : seul le réseau le ferme, et seulement dans la composition avec le
  serveur dedans, par `SORTIE_HOTES`, pour toute l'instance. L'installation d'essai et l'image
  tout-en-un ne le ferment pas. Sur elles, le guide du RSSI dit d'écrire pour l'ordinateur le
  plafond le plus bas, ou d'y retirer le terminal (`deny: intent == "run_command"`).
- **Les processus déjà lancés sur un poste** dont l'exploitant baisse le plafond après coup. Le
  guide dit alors de réinitialiser ces postes.
- **Ce qui se passe dans le navigateur de la personne** : la dictée du navigateur, qui reconnaît sur
  l'appareil parce que le navigateur le promet ; une page qu'elle ouvre elle-même.
- **Une preuve par envoi pour chaque destination.** La preuve en une requête couvre les appels au
  modèle et aux applications. Pour la dictée, la voix, l'OCR et la recherche web, elle repose sur
  les tests et sur les refus inscrits : un envoi permis n'y laisse pas de ligne.
- **Un texte qu'un administrateur écrit à un écran d'administration** (une règle à traduire, une
  question au registre) : il part au point d'accès par défaut, au premier niveau (point 4).
- **Une protection réglementaire**, ni ce que la personne recopie ailleurs, ni les systèmes du
  client (non-objectifs).

## Autres voies écartées

- **Deviner la sensibilité par un modèle.** Pour savoir si un texte peut aller au modèle mutualisé,
  il faudrait l'envoyer à un modèle. Un détecteur local (numéros d'identification, coordonnées
  bancaires) pourra proposer de monter le niveau, plus tard ; il ne décidera jamais seul, car il
  manque tout ce qui n'a pas de forme reconnaissable.
- **Un niveau par message.** Le modèle relit toute la conversation à chaque tour : un message
  réservé au milieu d'une conversation banale part avec elle. Le niveau ne protège que s'il vaut
  pour la conversation.
- **Laisser redescendre.** Le contenu reste dans l'historique que le modèle relit, dans la mémoire,
  sur le poste et dans le résumé du sujet. Baisser le niveau rouvrirait les destinations à ce
  contenu.
- **Une instance par niveau.** Possible dès aujourd'hui, et seule voie pour des informations qui
  demandent une homologation à part. Écartée comme réponse ordinaire : deux exploitations, deux jeux
  de collègues IA, et l'agent qui change d'outil selon la note qu'il écrit.
- **Des listes de destinations par niveau.** Voir « Une échelle, pas des listes » (point 3).
- **Ne juger qu'un sens à la porte.** Juger seulement ce que le modèle reçoit laisserait partir le
  texte de la conversation dans les arguments d'une lecture vers une application plus basse.
- **Choisir le modèle par une consigne au collègue IA.** Contraire à la règle du fork : ce qui
  protège est tenu par le serveur.
- **Un niveau stocké sur chaque pièce jointe.** Utile si une pièce passait seule d'une conversation
  à une autre ; aujourd'hui elle reste dans la sienne, dont le niveau la couvre. À reprendre si un
  partage de pièces entre conversations arrive.
- **Une règle par chemin.** La première version de cette spec bouchait les chemins un par un ; la
  relecture en a trouvé d'autres (le message remis entre deux pas, les tâches programmées, l'OCR au
  dépôt). Une seule règle, jugée à l'entrée d'un tour et à la sortie vers une destination, couvre
  aussi les chemins qu'on ajoutera, pourvu qu'ils passent par une entrée ou une sortie que le
  serveur juge.
- **Laisser le modèle monter une conversation au-dessus du plafond de son tour**, en arrêtant le
  tour pour le reprendre sur un modèle plus haut. Plus simple pour la personne, mais un contenu
  tiers piégé ferait monter la conversation pour de bon, et lui fermerait ses destinations, sans
  que personne l'ait décidé. La personne monte elle-même ; le message de refus le lui propose.
- **Laisser finir le tour en cours quand le niveau dépasse son plafond**, et remettre le message à
  la fin. Sûr aussi, puisque le tour ne lit pas le message. Écarté : la personne qui monte le niveau
  veut que la suite en tienne compte, et l'invariant « aucun tour n'appelle le modèle au-dessus
  de son plafond » se teste plus simplement que « aucun tour ne lit ce qui est au-dessus »
  (question 16).

## Risques et mesures

| Risque | Mesure |
|---|---|
| Les niveaux pris pour une protection réglementaire. | Le guide du RSSI le dit en tête de section ; le démarrage refuse les mentions réglementées comme noms (question 5) ; les exemples évitent « Sensible » ; l'écran parle de règle d'acheminement. |
| La personne colle un texte réservé dans une conversation au niveau bas. | Les planchers du service et du collègue IA ; le choix « Niveau » visible dans le composeur ; le guide des agents. Plus tard, un détecteur local qui propose de monter. Le risque reste : le niveau se déclare. |
| Une application qui mêle des niveaux, classée au plus haut, bloque des lectures banales. | Séparer les sources, comme pour la spec 17 ; le message de refus dit pourquoi. |
| À l'activation des niveaux, toutes les applications non classées s'arrêtent. | L'écran les liste avant ; le guide de l'administrateur dit de les classer avant d'écrire `OPENBOT_NIVEAUX`. |
| Les cartes d'un appel vers plus bas se multiplient dans une conversation haute. | Classer les applications au bon niveau ; l'exploitant peut choisir le refus, plus simple à vivre qu'une carte répétée. |
| Un nouvel appel au modèle échappe à la règle. | Le résolveur unique, et le test qui échoue sur tout appel du serveur qui ne passe pas par lui (point 4). |
| Un harnais ou un agent externe appelle un modèle que le serveur ne voit pas. | Son plafond, écrit par l'exploitant, au plus celui du point d'accès qu'il appelle ; le guide du RSSI le dit (point 7). |
| Plus de refus, plus de frictions. | Le modèle par collègue IA et son plancher : on donne aux collègues IA qui traitent des données réservées un modèle qui les couvre. Chaque refus dit quoi faire. |
| Un fichier du poste passe d'une conversation haute à une conversation basse. | Un poste par niveau (point 6, question 13). |
| Le contenu sort par l'ordinateur des collègues IA : une copie vers un site, ou `curl` depuis le terminal, que le filtre du poste ne voit pas. | Au-dessus du plafond de l'ordinateur, le serveur refuse avant le poste le terminal et chaque outil qui peut le faire émettre (point 6). **Sous ce plafond, le terminal n'est fermé que par le réseau de la composition (`SORTIE_HOTES`, pour toute l'instance)** : aucun contrôle par poste ni par niveau n'existe. Sur l'installation d'essai et l'image tout-en-un, le guide du RSSI dit d'écrire pour l'ordinateur le plafond le plus bas, ou de retirer le terminal. Plus tard, un réseau sans sortie par niveau (question 18). |
| Un message réservé, envoyé pendant un tour, entre dans ce tour par la remise entre deux pas (spec 14). | Le choix « Niveau » monte la conversation au serveur à l'instant ; le tour dont le plafond est dépassé s'arrête à son pas suivant, et le message part au tour suivant, au nouveau niveau (point 3). |
| Une tâche programmée ou un objectif, écrit dans une conversation réservée, s'exécute dans une conversation plus basse. | Il porte son niveau, et chaque exécution monte la conversation où elle écrit, ou est refusée (point 6). |
| Un PDF scanné part à l'OCR à son dépôt, avant que le message ait un niveau. | Le niveau monte au serveur dès le choix, avant tout dépôt ; la route du dépôt le lit (point 3). La relecture après un redémarrage est jugée au niveau du moment (point 7). |
| Un contenu tiers piégé fait monter une conversation pour lui fermer ses destinations. | Le modèle ne monte jamais une conversation au-dessus du plafond de son tour (« La règle ») ; sous ce plafond, une lecture permise monte le niveau, comme la marque du contenu extérieur, et la ligne le montre. |
| Un fait réservé ressort dans une conversation banale. | Chaque fait porte un niveau, importés et dictés compris, et n'est pas donné plus bas (point 5). |
| Un point d'accès mal déclaré (plafond trop haut). | Le plafond est écrit par l'exploitant, comme l'adresse elle-même ; le guide du RSSI dit comment le vérifier ; le registre montre ce qui y est parti. |
| Des postes en plus, un par niveau. | Seulement sur une instance à niveaux, et seulement pour les niveaux où la personne travaille ; le superviseur les démarre à la demande comme aujourd'hui. |

## Questions ouvertes

Chaque question porte une proposition, qui se tranche avec elle (règle du README des specs).

1. **Niveaux fixes ou déclarés ?** Proposition : déclarés par l'exploitant, ordonnés, de deux à
   quatre. Chaque administration a ses mots, et une échelle imposée serait fausse pour la moitié
   d'entre elles.
2. **Où l'exploitant les écrit-il ?** Proposition : en variables d'environnement, comme chaque flux
   qui sort (`sovereign-defaults.ts`), dans le dépôt privé de l'instance. Le niveau des applications
   et le plancher des collègues IA et des services se posent à l'écran, par l'administrateur.
3. **Un plancher par service ?** Proposition : oui, posé par l'administrateur avec les services de
   la spec 17. Une personne de deux services prend le plus haut des deux.
4. **Un appel vers une application plus basse, lecture comprise : refus ou carte ?** Proposition :
   une carte fermée par défaut, que l'exploitant peut changer en refus. Écrire une note dans un outil
   de travail, ou y chercher un dossier, est souvent le but ; la personne en décide, et le registre
   le garde.
5. **Refuser les mentions réglementées comme noms de niveau ?** Proposition : oui, au démarrage, et
   par mot plutôt que par nom entier, pour qu'aucune forme n'échappe. Un nom est refusé s'il
   contient, sans tenir compte de la casse, des accents ni des tirets, l'un de ces mots : « secret »,
   « restreint » ou « restreinte », « restricted », « confidentiel », « confidential », « cosmic »,
   « défense », « UE », « EU », « NATO », « OTAN ». Ils couvrent :
   - les mentions françaises : « Diffusion Restreinte », « Secret », « Très Secret », et les anciens
     timbres d'avant 2021 (« Confidentiel Défense », « Secret Défense », « Très Secret Défense ») ;
   - les quatre marquages de l'Union européenne (décision 2013/488/UE, article 2) : RESTREINT UE /
     EU RESTRICTED, CONFIDENTIEL UE / EU CONFIDENTIAL, SECRET UE / EU SECRET, TRÈS SECRET UE / EU
     TOP SECRET ;
   - les quatre marquages de l'OTAN : NATO RESTRICTED, NATO CONFIDENTIAL, NATO SECRET, COSMIC TOP
     SECRET.

   Le message renvoie au guide du RSSI. « Sensible » reste permis, mais le guide dit qu'un niveau de
   ce nom ne fait pas de l'instance un système d'information sensible au sens de l'instruction
   interministérielle n° 901.
6. **Le masquage des noms : dans cette spec ou à part ?** Proposition : à part, dans #590, qui porte
   déjà la décision d'une option que le client active. Il transforme le texte, demande un détecteur
   local et le rétablissement des noms dans la réponse : un autre mécanisme. Cette spec lui garde sa
   place : plus tard, un plafond pourra exiger le masquage au lieu de refuser.
7. **Le résumé porté au sujet suivant (#507) porte-t-il le niveau ?** Proposition : oui. Le sujet
   suivant commence au niveau du résumé, et « Retirer » ne le baisse pas.
8. **L'apprentissage lit-il les conversations au-dessus du premier niveau ?** Proposition : non. Ce
   qu'il produit, des compétences, se partage à d'autres personnes, à n'importe quel niveau.
9. **Quelqu'un peut-il baisser un niveau ?** Proposition : non, personne, administrateur compris. Un
   nouveau sujet repart du plancher.
10. **Le plafond d'un collègue IA relié à un agent externe.** Proposition : le plus bas par défaut ;
    l'exploitant écrit le plafond maximal des agents externes, et l'administrateur qui en crée un
    choisit le sien en dessous.
11. **Une application non classée.** Proposition : refusée en entier, lecture et écriture, sur une
    instance à niveaux, tant que l'administrateur ne l'a pas classée. Autre voie, écartée : la
    laisser servir dans les conversations du premier niveau ; son contenu, peut-être réservé,
    partirait alors au modèle mutualisé sans que personne l'ait décidé.
12. **Un collègue IA dont le plancher dépasse le niveau de la conversation où il répond.**
    Proposition : la même règle partout, conversation, groupe, relais reçu, tâche programmée ou
    consultation. Son tour monte la conversation à son plancher, avec sa ligne, si un de ses modèles
    y est permis et, pour une consultation, si ce plancher ne dépasse pas le plafond du tour qui
    consulte. Sinon, il ne répond pas, ou la consultation est refusée.
13. **L'ordinateur.** Proposition : un poste par niveau, pour la personne et pour un collègue IA qui
    a un poste dédié (`computer-key.ts:7-11`, #605). Autres voies, écartées : un poste qui garde le
    plus haut niveau vu et refuse ses outils aux tours plus bas, jusqu'à ce que la personne le
    réinitialise (on perd ses fichiers ou ses outils) ; un poste vidé à chaque changement de niveau
    (on perd des connexions et du travail).
14. **Le niveau d'un fait écrit à l'écran de la mémoire, ou d'une instruction écrite à l'écran d'une
    tâche programmée ou d'un objectif.** Proposition : la personne le choisit ; le premier niveau
    par défaut. C'est sa propre phrase. Un fait plus haut ne servirait que dans les conversations de
    ce niveau ; une tâche plus haute monterait la conversation où elle écrit.
15. **Le plafond d'un harnais du déploiement.** Proposition : celui que l'exploitant écrit pour lui,
    jamais plus haut que le point d'accès qu'il appelle (`agent-bot` appelle `OPENAI_BASE_URL`) ; sans
    plafond écrit, le plus bas.
16. **Le tour en cours quand le niveau dépasse son plafond.** Proposition : il s'arrête à son pas
    suivant, avant d'appeler le modèle ; ce qu'il a fait reste, et le message en attente ouvre le
    tour suivant, au nouveau niveau. Autre voie, écartée : le laisser finir, et remettre le message à
    la fin (« Autres voies écartées »).
17. **La relecture d'un PDF scanné après un redémarrage, dans une conversation montée au-dessus du
    plafond de l'OCR.** Proposition : refusée et dite, en v1. Le cas demande un redémarrage, un PDF
    scanné et une conversation montée depuis son dépôt. Autre voie : garder en base le texte lu à
    son dépôt, ce qui demande une migration, que le code évite aujourd'hui à dessein
    (`server/src/channels/pdf-attachments.ts:11-13`) ; à reprendre si le cas gêne.
18. **L'ordinateur au-dessus de son plafond.** Proposition : en v1, le serveur refuse avant le poste
    le terminal et chaque outil qui peut le faire émettre ; restent les fichiers. Plus tard, le
    superviseur place les postes d'un niveau sur un réseau sans sortie, ce qui rend le navigateur
    sans rien ouvrir. Cette voie touche `supervisor/` (zone sensible) et demande un réseau par niveau
    dans la composition. Autre voie, écartée : refuser l'ordinateur entier au-dessus de son plafond ;
    on perdrait aussi les fichiers du poste, qui ne sortent pas.
19. **Palier, étape et lot.** Proposition : D, pilote administration, lot homologation ; B si le
    premier client traite des données sensibles dans ses cas d'usage. À confirmer par Félix.

## Terminé quand

- Sans niveaux déclarés, le comportement est celui d'aujourd'hui : les tests existants passent, et
  un test le dit pour le résolveur.
- Un collègue IA a son modèle, que son tour emploie, et `model_usage` le note avec le point d'accès.
- Un essai d'intégration, avec deux faux points d'accès de plafonds différents, montre qu'une
  conversation « Réservé » n'envoie **aucune** requête au point d'accès de plafond plus bas : ni
  tour, ni titre, ni routeur, ni relecture, ni choix des outils, ni apprentissage, ni résumé d'un
  appel vocal, ni résumé de sujet, ni, quand l'essai refuse la carte, recherche dans une collection
  Albert d'un niveau plus bas. Les appels hors conversation partent au point d'accès par défaut, au
  premier niveau.
- Chaque appel au modèle permis laisse sa ligne, avec le genre d'appel, le point d'accès, le
  plafond du moment et le niveau ; la requête du guide du RSSI n'en trouve aucune dont le niveau
  dépasse le plafond.
- Un message envoyé pendant un tour, à un niveau au-dessus du plafond de ce tour, n'est pas remis
  entre deux pas : le tour s'arrête à son pas suivant, avant d'appeler le modèle, et le message
  ouvre le tour suivant, sur un modèle du nouveau niveau. Le choix « Niveau » seul, pendant un tour,
  l'arrête de même.
- Le choix « Niveau » monte la conversation au serveur avant tout dépôt : un PDF scanné déposé
  ensuite ne part à l'OCR que si son plafond couvre ce niveau. Après un redémarrage, sa relecture
  au-dessus de ce plafond est refusée et dite, sans rien envoyer.
- Une tâche programmée, un objectif ou un déclencheur dont l'instruction a été écrite dans une
  conversation « Réservé » monte au « Réservé » la conversation « Public » où il écrit, ou est
  refusé si aucun modèle du collègue IA n'y est permis ; une instruction changée depuis plus haut
  fait monter l'objet, jamais l'inverse.
- Le plancher d'un collègue IA vaut quand il répond dans un groupe, nommé ou ajouté, quand il reçoit
  un relais et quand il exécute une tâche, chacun par un test.
- La lecture d'une application de niveau plus haut que le plafond du tour est refusée avant tout
  envoi, avec le message de la spec et `mcp.call_rejected` au motif `level`.
- Un appel, lecture comprise, vers une application plus basse que la conversation passe par la carte
  fermée, et rien ne part avant la décision ; avec le réglage de l'exploitant, il est refusé.
- Une application non classée est refusée sur une instance à niveaux, en lecture comme en écriture,
  et n'importe rien en mémoire.
- Un spécialiste consulté, sur un point d'accès de plafond plus haut, ne lit pas une application
  au-dessus du plafond du tour qui le consulte ; la conversation qui consulte monte au niveau atteint.
- Un test montre que le niveau ne redescend jamais, par aucune route, « Retirer » le résumé compris.
- Consultation, relais, groupe, résumé de sujet et tâches programmées emportent le niveau, chacun
  par un test ; un fait observé, dicté, écrit à l'écran ou importé porte son niveau et n'est pas
  donné plus bas, chacun par un test.
- Un fichier écrit sur le poste depuis une conversation « Réservé » ne se lit pas depuis une
  conversation « Interne » de la même personne.
- Au-dessus du plafond de l'ordinateur, le serveur refuse avant le poste le terminal
  (`run_command`), la navigation, le clic, la saisie, les touches et le téléchargement, chacun par
  un test ; un essai montre que la commande n'atteint pas le poste. La lecture, l'écriture et la
  liste des fichiers restent permises.
- Dictée, voix, OCR, recherche web, interface générative, courtiers, agent externe, harnais, Tchap,
  notifications mobiles, Slack, Teams et SMS sont refusés ou réduits à leur texte fixe au-dessus de
  leur plafond, chacun par un test.
- Un test échoue si un module du serveur appelle un modèle sans passer par le résolveur ; les
  appels hors conversation y passent, et le test les connaît.
- Le démarrage refuse une déclaration invalide (nom en double, nom qui contient un mot réglementé
  de la question 5, clé sans adresse) ; un test essaie chacun des marquages de la question 5.
- Le guide du RSSI a sa section « Les niveaux de sensibilité », le plafond de chaque flux, et ce
  que la spec ne garantit pas, terminal compris ; les guides de l'administrateur et des agents sont
  à jour.
- Démonstration sur une instance d'essai à deux points d'accès : une conversation « Réservé » ne
  laisse aucune trace dans les journaux du point d'accès mutualisé.

## Découpage en issues

Les issues se créent après la fusion de cette spec. Toutes sont dans le dépôt escouade, en étape
« pilote administration » (proposée). Chacune met à jour sa page du guide dans le même commit
(`CLAUDE.md`).

**Les bancs de mutants.** Chaque issue relit les bancs qui visent les fichiers qu'elle change, met à
jour ceux dont une ligne cherchée change, et les relance (`CLAUDE.md`). La liste ci-dessous vient,
fichier par fichier, de cette commande, lancée à la racine du dépôt sur `e82c4e0`. Un banc vise un
fichier quand il écrit son chemin entre guillemets, depuis la racine ou depuis `server/` :

```bash
f=server/src/index.ts; grep -lE "[\"'\`](\.\./)?($f|${f#server/})[\"'\`]" server/scripts/mutants-*.ts
```

Elle fait foi plutôt que la liste : l'issue la relance sur chaque fichier qu'elle change vraiment,
puisque les bancs et les fichiers auront bougé d'ici là. Une recherche du seul nom du fichier en
trouve trop : `mutants-grist` écrit `src/plugins/grist-config.ts`, pas `src/config.ts`.

1. **Un modèle par collègue IA** (« Ce qu'on ajoute », 1).
   - Prérequis : aucun. Utile sans niveaux.
   - Zone sensible : migrations (`server/drizzle/`), pour la colonne du modèle. Label
     `zone-sensible`.
   - Contenu : le choix à l'écran du profil et dans le paquet ; la résolution choix de la personne,
     modèle du collègue IA, défaut ; le registre ; le guide de l'administrateur et celui des agents.
   - Bancs, à relire : `mutants-ecrans-masques` (`model-catalogue.ts`), `mutants-identite`
     (`tenant-package.ts`), `mutants-chef-equipe` (`agents/routes.ts`), `mutants-menage-v1`
     (`agents/routes.ts`, `agents/profile-store.ts`), `mutants-apprentissage`, `mutants-chaine`,
     `mutants-consultation` et `mutants-retrait-intelligence` (`copilot.ts`).
   - Terminé quand : un collègue IA du paquet et un collègue IA créé à l'écran tournent chacun sur
     leur modèle ; un modèle retiré du catalogue les ramène au défaut ; le choix de la personne
     l'emporte.
2. **Plusieurs points d'accès, chacun avec son plafond** (« Ce qu'on ajoute », 2).
   - Prérequis : issue 1.
   - Zone sensible : sortie réseau (« tout nouvel appel vers l'extérieur », `model-address.ts`).
     Label `zone-sensible`.
   - Contenu : les variables des points d'accès ; le refus au démarrage d'une clé sans adresse ; le
     catalogue qui les réunit ; la liste et la vérification des modèles par point d'accès ; le
     harnais qui ne reçoit que les modèles de son point d'accès ; `model_usage` et `run-model` avec
     le point d'accès ; le tableau des flux du guide du RSSI.
   - Bancs, à relire : `mutants-ecrans-masques` (`model-catalogue.ts`) ; pour `config.ts`,
     `mutants-dictee-navigateur`, `mutants-retrait-intelligence`, `mutants-searxng` et
     `mutants-vigilance` ; pour `index.ts`, `mutants-apprentissage`, `mutants-consultation`,
     `mutants-jetons`, `mutants-memoire-service`, `mutants-retrait-intelligence` et
     `mutants-vigilance` ; pour `copilot.ts`, ceux de l'issue 1.
   - Terminé quand : deux points d'accès servent chacun leurs modèles, chacun avec sa clé ; aucune
     clé ne part vers l'adresse d'un autre, test à l'appui.
3. **Les niveaux, le niveau d'une conversation, le résolveur** (« Ce qu'on ajoute », « La règle »,
   3, 4, 8 et 9).
   - Prérequis : issues 1 et 2 ; questions 1, 2, 3, 5, 8, 9 et 16 ; #428 pour l'arrêt d'un tour
     quand un message en attente le dépasse (sans #428, le message attend déjà la fin du tour, et
     seul le choix « Niveau » arrête le tour).
   - Zone sensible : sortie réseau (les plafonds), migrations (la colonne du niveau, les colonnes de
     la preuve), règles d'approbation (la relecture automatique et son repli,
     `server/src/approvals/policy.ts:805-807`, `reviewAction` à `:923`). Label `zone-sensible`.
   - Contenu : la déclaration et ses refus au démarrage ; la colonne du niveau ; les planchers du
     service et du collègue IA, à chaque tour qu'il prend ; le choix « Niveau » du composeur, envoyé
     au serveur à l'instant, et l'en-tête ; la route du dépôt d'une pièce qui lit le niveau ; l'arrêt
     d'un tour au pas suivant quand le niveau dépasse son plafond, et la ligne à reporter dans le
     tableau de la spec 14 ; le résolveur des tours, des sept appels annexes et des appels hors
     conversation, et leurs replis ; le test qui garde le résolveur ; la ligne de chaque appel avec
     le plafond du moment ; la ligne de montée ; `conversation.level_raised` ; la section du guide du
     RSSI, avec ce que la spec ne garantit pas ; l'essai à deux faux points d'accès, que les issues
     suivantes complètent.
   - Bancs, à relire : pour `config.ts`, `index.ts` et `copilot.ts`, ceux de l'issue 2 ;
     `mutants-dictee-navigateur` et `mutants-retrait-intelligence` (`sovereign-defaults.ts`) ;
     `mutants-invitation`, `mutants-lasuite`, `mutants-lecture-web` et `mutants-vigilance`
     (`approvals/policy.ts`) ; `mutants-apprentissage` (`apprentissage/cablage.ts`) ;
     `mutants-chaine` et `mutants-jetons` (`admin/gate.ts`), et `mutants-jetons`
     (`agents/turn-admission.ts`) si le tour est refusé à une porte d'admission ;
     `mutants-identite` et `mutants-lecture-bureautique` (`channels/attachments.ts`) ;
     `mutants-file-d-attente` (`channels/file-d-attente-serveur.ts`, `composer/composer.tsx`) ;
     `mutants-consultation`, `mutants-file-d-attente` et `mutants-hors-ligne`
     (`conversation-view.tsx`, `channel-chat.tsx`). Aucun banc ne vise `routing/model.ts`,
     `channels/summary.ts`, `voice/summary.ts` ni les cinq fichiers de traduction.
   - Terminé quand : les critères « sans niveaux », « aucune requête au point d'accès plus bas »,
     « chaque appel au modèle laisse sa ligne », « message envoyé pendant un tour », « choix
     « Niveau » avant tout dépôt » (sauf l'OCR, issue 7), « plancher », « ne redescend jamais »,
     « résolveur » et « démarrage » de la section précédente.
4. **Les applications et la mémoire** (« Ce qu'on ajoute », 5).
   - Prérequis : issue 3 ; questions 4, 11 et 14.
   - Zone sensible : règles d'approbation (`server/src/approvals/`, la carte fermée), migrations
     (le niveau d'une application, d'une collection, d'un fait). Label `zone-sensible`.
   - Contenu : le niveau à l'écran des applications et des collections, et le plafond d'une
     collection et d'un courtier ; l'application non classée fermée ; le refus à la porte de chaque
     appel dans les deux sens ; la montée après une lecture ; la carte d'un appel vers plus bas, qui
     attend la personne dans un tour sans elle ; les deux niveaux dans `mcp.call_succeeded` ; le
     niveau des faits observés, dictés, écrits et importés, et leur filtre au début du tour et au
     rappel ; l'avertissement du guide de l'administrateur sur les applications qui mêlent des
     niveaux ou renvoient ailleurs.
   - Bancs, à relire : `mutants-consultation`, `mutants-grist`, `mutants-invitation`,
     `mutants-lasuite`, `mutants-memoire-service` et `mutants-vigilance` (`plugin-store/calls.ts`) ;
     `mutants-consultation` (`plugin-store/call-policy.ts`) ; ceux de `approvals/policy.ts` (issue
     3) ; `mutants-lecture-web` (`approvals/outside-content.ts`) ; `mutants-compte-oauth`
     (`manage/plugin-page.tsx`, `plugin-store/servers.ts`, `plugin-store/model.ts`), avec
     `mutants-grist` et `mutants-lasuite` (`plugin-store/servers.ts`, `plugin-store/model.ts`) et
     `mutants-invitation` (`plugin-store/model.ts`) ; `mutants-memoire-service`
     (`memory/store.ts`).
   - Terminé quand : les critères « lecture refusée », « appel vers plus bas », « application non
     classée » et « mémoire » ; la carte n'offre que « Autoriser une fois » et « Refuser », et aucune
     règle ne la contourne.
5. **Ce qui passe d'une conversation à une autre** (« Ce qu'on ajoute », 6, sauf l'ordinateur).
   - Prérequis : issues 3 et 4 ; questions 7 et 12 ; #507 pour le résumé du sujet.
   - Zone sensible : migrations, pour le niveau d'une tâche programmée, d'un objectif et d'un
     déclencheur (`server/src/db/schema/coworker.ts`, `server/src/db/schema/responsibilities.ts`), et
     pour celui du résumé ou d'un relais s'il se garde à part ; `server/src/approvals/` si
     l'héritage y passe. Label `zone-sensible`.
   - Contenu : le plafond d'une consultation et d'un sous-agent, la montée au retour, le refus ; le
     relais ; le groupe ; le résumé de sujet ; le niveau des tâches programmées, des objectifs et
     des déclencheurs, à leur création et à chaque changement, la montée de la conversation où ils
     écrivent, le refus d'une exécution sans modèle permis ; le niveau d'une instruction écrite à
     l'écran ; l'événement qui réveille un objectif.
   - Bancs, à relire : `mutants-consultation`, `mutants-jetons` et `mutants-lecture-web`
     (`agents/subagent.ts`) ; `mutants-jetons` et `mutants-lecture-web` (`channels/group.ts`) ;
     `mutants-consultation` et `mutants-jetons` (`agents/handoff-delivery.ts`) ; `mutants-chaine`
     (`agents/handoff.ts`) ; `mutants-jetons` (`routines/runner.ts`). Aucun banc ne vise
     `plugins/builtin-routines.ts`, `responsibilities/chat-tools.ts` ni
     `responsibilities/trigger-tools.ts` : l'issue le dit, ou en ajoute un pour la montée d'une
     exécution.
   - Terminé quand : les critères « spécialiste consulté », « tâche programmée, objectif ou
     déclencheur » et « emportent le niveau ».
6. **L'ordinateur : un poste par niveau, et ce qui le fait émettre** (« Ce qu'on ajoute », 6,
   l'ordinateur).
   - Prérequis : issue 3 ; questions 13 et 18.
   - Zone sensible : sortie réseau, pour le refus des outils qui font émettre le poste, s'il passe
     par `server/src/computer/policy-network.ts` ou s'il ferme le terminal ; `supervisor/` si la clé
     du poste ou un réseau sans sortie y passe. Label `zone-sensible`.
   - Contenu : le niveau dans la clé du poste de la personne et du poste dédié d'un collègue IA,
     selon la règle de #605 ; l'écran Ordinateurs qui montre un poste par niveau ; au-dessus du
     plafond de l'ordinateur, le refus avant le poste du terminal et des outils qui le font émettre ;
     le guide de l'administrateur et celui du RSSI, qui dit ce que le terminal laisse ouvert sous
     ce plafond.
   - Bancs, à relire : `mutants-identite` et `mutants-plancher` (`computer/target.ts`) ;
     `mutants-plancher` et `mutants-vigilance` (`computer/gateway.ts`) ; `mutants-adresses-privees`
     (`computer/policy-network.ts`) ; `mutants-elision` et `mutants-menage-v1`
     (`manage/computers-page.tsx`). Aucun banc ne vise `computer/computer-key.ts`.
   - Terminé quand : les critères « fichier écrit sur le poste » et « au-dessus du plafond de
     l'ordinateur ».
7. **Les autres destinations** (« Ce qu'on ajoute », 7).
   - Prérequis : issue 3 ; questions 10, 15 et 17 ; la spec 21 pour Tchap, si elle est retenue.
   - Zone sensible : sortie réseau (`sovereign-defaults.ts` pour les plafonds par défaut, et chaque
     destination). Label `zone-sensible`.
   - Contenu : dictée, voix, OCR au dépôt et à la relecture, recherche web, interface générative,
     courtiers, agents externes, harnais, Tchap, notifications mobiles, Slack, Teams et SMS ; leur
     plafond dans le tableau des flux du guide du RSSI.
   - Bancs, à relire : `mutants-menage-v1` (`agents/external-endpoint.ts`) ; pour `copilot.ts` et
     `config.ts`, ceux de l'issue 2 ; `mutants-dictee-navigateur` et `mutants-retrait-intelligence`
     (`sovereign-defaults.ts`) ; `mutants-lasuite` (`delivery/opentag.ts`) pour Slack et Teams ;
     `mutants-consultation` (`shared/consultation.ts`, `plugin-store/call-policy.ts`) si la
     recherche web est refusée par le même chemin. Aucun banc ne vise l'OCR
     (`channels/pdf-attachments.ts`, `documents/pdf-ocr.ts`, `documents/ocr-config.ts`), la dictée
     (`dictation/config.ts`) ni la voix (`voice/config.ts`) : l'issue le dit, ou en ajoute un.
   - Terminé quand : le critère des destinations de la section précédente, la relecture d'un PDF
     scanné, et le composeur n'offre pas ce qui serait refusé.
8. **La démonstration et le dossier** (« Terminé quand », dernier point).
   - Prérequis : issues 3 à 7 ; #551 pour la colonne « plafond » de la matrice des flux.
   - Zone sensible : aucune. Bancs : aucun.
   - Contenu : la démonstration sur une instance d'essai à deux points d'accès, ses étapes écrites
     dans le guide du RSSI ; la colonne « plafond » de la matrice des flux.
   - Terminé quand : la démonstration est faite et écrite, et la matrice a sa colonne.

Le masquage des noms est porté par #590, hors de ce découpage (question 6).
