<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Étude : ce qu'on pourrait ajouter au cœur d'Escouade

> **Base de discussion pour Félix et Yacine, pas une décision.** Aucune idée ci-dessous n'est une
> issue : elle le devient une fois choisie. Code mesuré sur `origin/main` au commit `fd9a3b6`
> (2026-12-04) ; les numéros de ligne datent de ce commit. Sources externes consultées le 2026-12-04.

## En bref

Escouade fait déjà beaucoup plus que ce que ses collègues IA utilisent. Le code a des routines, des
objectifs, des check-ins proactifs, la délégation entre collègues IA, les conversations de groupe et
une validation fine. Les collègues IA métier de l'instance WeValue butent pourtant sur trois manques :

- ils ne lisent pas les documents de travail (Word, PowerPoint, Excel, PDF) ;
- ils ne produisent aucun livrable ;
- leur mémoire s'arrête à la personne : rien n'est partagé au niveau d'une mission ou d'une équipe.

En 2026, les outils comparables convergent sur cinq points :

- un espace partagé par équipe ou par mission ;
- une validation qui montre l'action et laisse la corriger ;
- le compte rendu de réunion ;
- le livrable bureautique ;
- la mémoire lisible et corrigible.

L'étude propose 17 idées : 13 au cœur, 4 en périphérie. Elle recommande un top 5 et finit par les
questions que Félix et Yacine ont à trancher.

## Comment lire

- **Cœur** : ce que font les collègues IA avec les personnes, c'est-à-dire la conversation, la
  validation, la mémoire, les connecteurs et le travail programmé. **Périphérie** : un collègue IA de
  plus dans un paquet de configuration, ou un connecteur métier.
- **Effort**, estimé d'après le code lu :
  - **S** : quelques jours ;
  - **M** : une à trois semaines ;
  - **L** : davantage, ou réécriture de ce que l'amont a fermé.

  La colonne **Zone sensible** dit si l'idée touche une zone de `CLAUDE.md` (approbations,
  authentification, sortie réseau, migrations). Dans ce cas, la PR attend une revue d'agent et le
  tour des migrations.
- **Mesure** : sans télémétrie, elle vient de ce que le déploiement enregistre déjà (registre d'audit,
  cartes de validation, routines), ou d'une question posée aux personnes.

## Tableau récapitulatif

| # | Idée | Pour qui | Place | Effort | Zone sensible | Dépend de |
|---|---|---|---|---|---|---|
| 1 | Lire Word, PowerPoint, Excel et PDF là où ils sont | Valuers, agents publics | Cœur | M | non | #40 |
| 2 | Carte de validation qu'on peut corriger avant d'accepter | Tous | Cœur | M | oui (approbations) | — |
| 3 | Compte rendu à partir de l'enregistrement ou de la transcription | Tous | Cœur | M | oui (sortie réseau, permissions) | décisions Teams et voix |
| 4 | Espace de mission : personnes, collègues IA, consignes, mémoire | Équipes de mission, services | Cœur | L | oui (migration) | #8 |
| 5 | Livrable au gabarit (Word, PowerPoint), téléchargeable | Valuers | Cœur | L | selon l'option (écriture OneDrive) | 1 |
| 6 | Citations vérifiées par le serveur | Tous, d'abord l'administration | Cœur | M | non | — |
| 7 | Retour sur une réponse et mesures locales | Exploitants, Félix et Yacine | Cœur | S | oui (migration) | — |
| 8 | Mémoire visible : ce qui a servi, ce qu'on corrige | Tous | Cœur | S | non | #8 |
| 9 | Registre d'engagements et relances | Valuers | Cœur | M | oui (migration) | 3 |
| 10 | Points du jour et check-ins livrés prêts à l'emploi | Tous | Cœur | S | non | — |
| 11 | Validation à deux niveaux | Administration | Cœur | L | oui (approbations, migration) | 2 |
| 12 | Recherche fédérée avec les droits de chacun | Tous | Cœur | M | non | 1, #11 |
| 13 | Tâche de fond lancée sur un plan validé | Tous | Cœur | M | non | — |
| 14 | Feuille de temps proposée | Valuers | Périphérie | S | non | — |
| 15 | Dossier d'appel d'offres ou d'instruction | Valuers, agents publics | Périphérie | S | non | 1, 12 |
| 16 | Confidentialité par mission : où part le texte | Valuers, administration | Périphérie | M | non | 4 |
| 17 | Recherche juridique et administrative sourcée | Administration | Périphérie | M | oui (sortie réseau) | 6 |

Top 5 recommandé : **1, 2, 4, 3, 7** (détail et raisons plus bas).

## 1. Ce qu'Escouade fait aujourd'hui, mesuré dans le code

| Capacité | Où | Limite au 2026-12-04 |
|---|---|---|
| Consignes du collègue IA : identité, rôle, consignes de la personne, règles communes | `server/src/copilot.ts:797-862`, `shared/bot-prompt.ts:539` | Les consignes personnelles (4 000 caractères, `server/src/user-instructions.ts:41`) ne vont qu'aux collègues IA intégrés (`copilot.ts:1032`) |
| Validation : catégories, règles, revue automatique par le modèle, vigilance renforcée | `server/src/approvals/policy.ts:940-1015` | La carte se valide ou se refuse en bloc : la route n'accepte que la décision (`server/src/approvals/routes.ts:217-228`) |
| Microsoft 365 au compte de la personne : 9 outils, sans `Mail.Send` | `server/src/plugins/microsoft-graph.ts:60-224`, `server/src/plugins/catalogue.ts:613-637` | `read_file` ne lit que le texte (`google-drive-rest.ts:228`, `microsoft-graph.ts:996`). Les pièces jointes des mails ne sont pas lues. Aucune écriture de fichier, ni Teams, ni modification d'événement |
| Notion au compte de la personne, par le MCP de Notion | `catalogue.ts:486-503` | Un outil Notion inconnu est traité comme une écriture (`catalogue.ts:525`) |
| Serveurs MCP internes (Grist en test) | `catalogue.ts:1033-1040`, `docker/mcp/` | Grist s'ajoute par adresse, hors catalogue |
| Pièces jointes d'un message | `shared/attachments.ts:116-128` | Images et texte seulement. PDF : #40 ; Word, Excel et audio refusés |
| Fichiers produits | `server/src/computer/headless-tools.ts:229` | Texte seulement, dans le poste. Aucune bibliothèque Word, PowerPoint, Excel ni PDF. La route de téléchargement (`server/src/computer/routes.ts:824`) n'a pas de bouton dans l'app |
| Réponses dessinées : tableau, graphiques, fiches, formulaire | `app/src/components/gallery/table.tsx:248`, `charts.tsx:742-831`, `form.tsx:442` | Interfaces générées coupées (`server/src/sovereign-defaults.ts:33`) |
| Mémoire personnelle : rappeler, retenir, observer, oublier | `server/src/memory/tools.ts:123-148`, `server/src/memory/store.ts:281-316` | Rappel par sous-chaîne (`store.ts:329`) ; l'extension vectorielle est retirée (`server/drizzle/0010_drop_the_document_index.sql:26`) : c'est #8. Pas de mémoire d'équipe |
| Apprentissage | `server/src/learning/disabled.ts:13-40` | Coupé ; réécriture en cours (#39) |
| Routines : plancher de 15 min, 20 actives, coupure après 10 échecs | `server/src/routines/schedule.ts:4`, `store.ts:76` | Un paquet de configuration ne peut pas en fournir (`docs/routines.md`) |
| Relances que le collègue IA se programme (1 min à 7 jours) | `server/src/agents/wake-up.ts:33-38`, `:334` | 5 en attente, 20 par jour |
| Objectifs et déclencheurs (webhook, GitHub, courriel…) | `server/src/responsibilities/chat-tools.ts:108`, `trigger-tools.ts:56` | Courriel entrant par Amazon SES seulement (`responsibilities/email.ts:1-18`), à couper (#5) |
| Check-ins proactifs : lecture seule, une alerte par heure au plus | `server/src/proactive/engine.ts:1-27`, `proactive/types.ts:13-19` | Coupés par défaut (`server/src/config.ts:1874-1877`) ; le collègue IA ne peut que les proposer |
| Tâches nées d'un check-in, liste « Besoin de vous » | `server/src/tasks/runner.ts:15-27`, `app/src/components/needs-you/` | Pas de tâche lancée depuis une conversation |
| Délégation entre collègues IA, question à la personne, sous-agents | `server/src/agents/handoff-tool.ts:44`, `escalation.ts:32`, `shared/subagent.ts:13` | Aucun lien entre collègues IA par défaut ; profondeur 1 (`config.ts:574`) ; 5 sous-agents par réponse |
| Conversations de groupe : 2 à 20 collègues IA, personnes ajoutées par courriel | `server/src/channels/group.ts:997`, `:338-346` | Une conversation à deux ne se partage pas ; la recherche ne porte que sur la liste chargée (`app/src/components/app-sidebar/app-sidebar.tsx:97`) |
| Livraison hors de l'app : Slack et Teams via OpenTag, SMS, push | `server/src/delivery/types.ts:7-8` | Ni courriel ni Tchap (#10) |
| Créer un collègue IA ou une compétence depuis la conversation, après une carte | `app/src/lib/copilot/bot-tools.tsx:72-103`, `skill-tools.tsx:119` | Dans l'app web seulement |
| Registre d'audit | `server/src/app.ts:1037-1041` | Lisible par les administrateurs seulement ; la personne voit la conversation et la page Activité |
| Poste du collègue IA : navigateur, fichiers, terminal | `headless-tools.ts:118-271` | Sans politique d'organisation, le réseau du poste est ouvert (`server/src/computer/policy-network.ts:44`) ; terminal coupé sur l'instance |

**L'instance WeValue** fait travailler 12 collègues IA sur ce socle :

- Assistant général, Rédaction et Veille ;
- neuf collègues IA métier : Compte rendu, Préparation de rendez-vous, Relecture de livrable,
  Proposition commerciale, Synthèse de dossier, Organisation de la semaine, Tenue de base Notion, Tri
  des mails, Suivi des relances.

Ses propres notes les disent limités par la lecture : Relecture de livrable et Synthèse de dossier
demandent le texte à la personne tant que Word, PowerPoint et PDF ne se lisent pas.

## 2. Ce qui est déjà en chantier, et n'est donc pas proposé ici

Ces issues ouvertes du Project sont des **dépendances** des idées, jamais des idées :

| Issue | Sujet | Sert à |
|---|---|---|
| #8 | Mémoire locale seule, rappel vectoriel | toute idée qui retrouve un souvenir ou un document par le sens |
| #39 (PR #44) | Apprentissage par personne, partage validé par un administrateur | compétences proposées à partir des conversations |
| #40 | Lire les PDF joints aux messages, extraction locale | lecture de documents |
| #41 | SearXNG autohébergé pour Veille | recherche sur le web public |
| #48 | Carte avant une lecture web qui suit un contenu tiers | défense contre l'exfiltration par injection |
| #5, #10, #11, #7 | Messagerie IMAP/SMTP, Tchap, collections Albert, La Suite | pilote administration |
| #3, #4, #12 | DSFR, ProConnect, homologation (dont sortie réseau fermée) | pilote administration |
| #13 | Conversations partagées entre réplicas | montée en charge |
| #24, #37, #38 | Textes restés en anglais, habillage | finition v1 |

Les décisions de l'instance WeValue du 2026-12-04 tiennent aussi :

- Teams plus tard ;
- voix et dictée coupées ;
- interfaces générées coupées ;
- Google Drive coupé ;
- documents : PDF d'abord ;
- ni navigateur ni web pour les collègues IA qui lisent des mails ou des fichiers.

Une idée qui rouvre l'une de ces décisions le dit, et la question remonte dans « Questions à
trancher ».

## 3. Les idées de Yacine

**Déjà écrites.** Yacine a ouvert l'issue #46 et la PR #1 (fusionnée le 2026-12-03, `9637b09`).
Il y a voulu :

- l'interface en français et le thème des maquettes ;
- des collègues IA à **tête animée** selon leur état, 24 têtes au choix ;
- l'**application installable** (PWA) ;
- **Grist par MCP**, premier outil souverain branché, et les serveurs MCP internes ouverts hôte par
  hôte (`MCP_ALLOWED_HOSTS`) ;
- **Docs de La Suite mis de côté**, faute de serveur MCP officiel (#7).

Le « Reste à faire » qu'il a écrit dans la PR #1 comptait quatre points : thème DSFR, ProConnect,
messagerie de l'agent, appels sortants. Les appels sortants sont faits (#6). Les trois autres sont
des issues du pilote (#3, #4, #5). Ses comptes (`yacineouadahi`, `yacineouadahi-creator`) n'ont
laissé aucune autre issue, PR ni commentaire dans l'organisation au 2026-12-04.

**À compléter par Yacine.** Cette section lui revient. Elle accueille les idées qu'il a en tête,
telles qu'il les formule ; l'étude ne les devine pas.

| Idée de Yacine | Pour qui | Ce que ça change | Rapprochement avec les idées 1 à 17 |
|---|---|---|---|
| | | | |

## 4. Ce que font les autres en 2026

| Outil | Le besoin réel qu'il sert | Ce qu'on en retient | Source |
|---|---|---|---|
| Vibe de Mistral (ex-Le Chat) | Mode Work : un plan validé avant d'agir dans les connecteurs, et des tâches programmées qui notifient. Mémoire en pages qu'on lit et corrige. Présentations PowerPoint | Faire valider le plan d'une tâche longue (idée 13) ; mémoire lisible (idée 8) | [M1] 2026-05-28, [M2] 2026-09-22, [M3] |
| Microsoft Copilot | Mode agent dans Word, Excel et PowerPoint, sans aperçu des changements à la sortie. Notes de réunion Teams. Relances préparées pour relecture (Today, Autopilot, pas encore disponibles pour tous) | Microsoft écrit de ne pas compter sur la relecture humaine comme garde-fou. La validation doit être imposée par la couche des outils, comme la passerelle d'Escouade. Une tâche sans personne présente demande ailleurs, avec une échéance | [C1] 2026-04-22, [C2] 2026-11-17, [C3] 2026-10-20 |
| ChatGPT Enterprise | Tâches programmées ou déclenchées, qui peuvent appartenir à une équipe. Quatre niveaux de permission par application. Enregistrement de réunion (macOS), coupé par défaut, audio effacé | Routines d'équipe (idée 4) ; enregistrement avec consentement et audio effacé (idée 3) | [O1], [O2], [O3] |
| Dust | Pods : un espace par client ou mission, partagé entre personnes et agents, avec ses consignes. Transcriptions Teams. Trois niveaux de validation | Espace de mission (idée 4) ; compte rendu (idée 3) | [D1] 2026-04-13, 2026-05-28 |
| Glean | Aperçu de l'écriture avec champs modifiables avant l'action, état « en attente » honnête. Mémoire qui montre ce qui a servi, illisible par l'administrateur | Carte corrigeable (idée 2) ; mémoire visible (idée 8) | [G1] 2026-05-06, [G2] 2026-12-01 |
| LightOn Suite | Recherche documentaire qui cite le document, la section, la page et la date, avec les droits de l'annuaire | Citation précise et vérifiable (idée 6) | [L1], [L2] 2026-10-13 |
| Assistant IA de l'État, Albert | Assistant ouvert à environ un million d'agents. Ses projets sont individuels, et les agents demandent à les partager. MCP annoncé pour décembre 2026, mémoire pour 2027. Transcription des réunions (Transcripts, Visio) | Ne pas concurrencer le chat individuel, gratuit. Occuper le travail à plusieurs, les actions validées et Tchap | [E1] 2026-06-16, [E2] 2026-06-16, [E3] |
| OpenBot, l'amont | Tâches de fond suivies par une carte, jusqu'à 10 sous-agents (v1.1.0). Réglages changés par la conversation (v1.2.0). Livrables versionnés, exportés en Word, PowerPoint ou Excel (v1.2.5) | Bonnes idées, mais le code serveur est fermé depuis v1.1.0 : tout est à réécrire (`docs/securite/amont-apres-v1.0.3.md`) | [A1] 2026-11-17 à 2026-12-03 |

**Ce qui converge.** Six points reviennent d'un outil à l'autre :

- un espace partagé par mission ou par équipe (Dust, ChatGPT, et la demande des agents publics) ;
- une validation qui montre l'action exacte et laisse la corriger (Glean, ChatGPT) ;
- le compte rendu tiré de la réunion elle-même (Dust, ChatGPT, Copilot, l'État) ;
- le livrable bureautique (Copilot, Vibe, OpenBot) ;
- la mémoire qu'on lit et qu'on corrige (Glean, Vibe) ;
- la citation précise, sous les droits de la personne (LightOn, Glean).

**Ce qu'Escouade fait déjà mieux.** La validation est imposée par la passerelle, pas laissée au
modèle. Le refus est le défaut. Les connecteurs sont délégués, sans envoi de mail. Le registre
d'audit dit sous quelle autorité chaque action a eu lieu. Pour l'administration, cela répond point
par point à la note du CERT-FR sur les agents IA [E4] : validation humaine avant toute action à effet
de bord, moindre privilège, environnement isolé.

## 5. Les besoins, croisés avec l'existant

### Un cabinet de conseil

| Besoin | Ce qui l'atteste | Ce qui existe | Ce qui manque | Idées |
|---|---|---|---|---|
| Retrouver et synthétiser le savoir (ancienne mission, référence, CV) | Environ 25 % du temps passé à chercher [B1]. McKinsey chiffre à 30 % le gain de Lilli en recherche et synthèse, mais Lilli ne lisait pas les PowerPoint au départ [B2][B3] | Synthèse de dossier, recherche de fichiers Microsoft 365 et Notion | Lire les formats bureautiques ; chercher dans plusieurs sources à la fois ; mémoire commune | 1, 12, 4 |
| Propositions et appels d'offres | 33 heures en moyenne par réponse [B4] | Proposition commerciale (trame) | Lire le dossier de consultation, réutiliser les références, produire au gabarit | 1, 5, 15 |
| Comptes rendus et relances | 117 mails et 153 messages Teams par jour en moyenne [B5] | Compte rendu (à partir de notes collées), Tri des mails, Suivi des relances | Partir de la réunion elle-même ; suivre les engagements | 3, 9 |
| Livrables | Les grands cabinets ont outillé les slides en premier [B3] | Rédaction, Relecture de livrable | Lire et produire du Word et du PowerPoint | 1, 5 |
| Suivi de mission, travail en équipe | Les cabinets séparent les dossiers de chaque client [B6] | Conversations de groupe, sans mémoire commune | Espace par mission | 4 |
| Temps passé | Le temps facturable recule, l'administratif pèse [B7] | Organisation de la semaine (agenda) | Proposer la feuille de temps | 14 |
| Vérifier avant d'envoyer au client | Seuls 18 % des consultants ont des règles communes de vérification [B8] ; un rapport aux références inventées a coûté un remboursement à Deloitte [B9] | Consigne de citer ses sources | Citations contrôlées ; retours mesurés | 6, 7 |

Le cabinet fait déjà tourner, hors d'Escouade, des automatismes qui disent ses besoins :

- veille des marchés publics ;
- relance des prochaines actions du pipe commercial (dans Notion) ;
- relance des comptes rendus d'activité ;
- relance des encaissements ;
- suivi de production (dans Grist).

### Une administration, pour le pilote

| Besoin | Ce qui l'atteste | Ce qui existe | Ce qui manque | Idées |
|---|---|---|---|---|
| Rédiger les courriers et répondre aux usagers | Environ 12 % de temps gagné sur la rédaction [E1]. Avec une IA documentaire, Services publics + a vu son délai moyen passer de 19 à 3 jours [E5] | Collègue IA Courrier du paquet `examples/service-public` | Messagerie (#5) ; validation par un second agent avant un envoi à l'usager | 2, 11 |
| Comptes rendus de réunion | L'État a lancé Transcripts et le compte rendu de Visio [E1]. Au Royaume-Uni, Minute fait gagner environ une heure par heure de réunion [E6] | Rien | Transcription par Albert, qui a un modèle de reconnaissance vocale [E3] | 3 |
| Synthétiser des textes longs | Jusqu'à 16 % de temps gagné [E1] | Lecture du texte seul | Lire PDF et bureautique ; collections Albert (#11) | 1, 12 |
| Recherche juridique | Temps de recherche divisé par deux à la DAJ des ministères économiques et financiers [E5] | Rien | Sources juridiques citées | 17, 6 |
| Des réponses fiables et sourcées | Premier frein cité par les agents [E7] ; Albert France Services abandonné après des erreurs [E8] | Consigne de citer | Citations contrôlées | 6 |
| Travailler à plusieurs | Projets individuels, partage demandé [E2] | Conversations de groupe | Espace de service partagé | 4 |

Les contraintes du pilote sont déjà, pour l'essentiel, des forces d'Escouade : validation humaine
avant toute action à effet de bord [E4], pas d'IA qui écrit seule aux usagers [E9], trace de chaque
décision [E9]. L'article 50 du règlement européen sur l'IA s'applique depuis le 2 août 2026 : il
faut informer qu'on parle à une IA [E10]. C'est à surveiller dès qu'un collègue IA écrit hors
d'Escouade.

## 6. Les idées en détail

### Au cœur

#### 1. Lire Word, PowerPoint, Excel et PDF là où ils sont

- **Problème, pour qui.** Les documents de travail d'un consultant sont en Word, PowerPoint et Excel ;
  ceux d'un agent public arrivent souvent en PDF. Aujourd'hui, un collègue IA n'en donne que le nom et
  le lien.
- **Dans la journée.** « Relis la proposition v3 sur SharePoint et compare-la au cahier des charges » :
  la réponse arrive, au lieu de « colle-moi le texte ».
- **Sur quoi bâtir.** Le filtre `isTextual` (`server/src/plugins/google-drive-rest.ts:228`), appelé par
  `read_file` (`microsoft-graph.ts:996`). Les noms des pièces jointes déjà lus par `read_mail`. Les
  types acceptés en pièce jointe (`shared/attachments.ts:116-128`). L'extraction locale du PDF de #40.
- **Effort.** M : une seule extraction pour les trois entrées (fichier, pièce jointe de mail, pièce
  jointe de message). Le texte d'un fichier OOXML se lit dans son archive ; les tableaux Excel se
  rendent en CSV.
- **Risques.** Rien ne sort : l'extraction se fait dans le déploiement. Les fichiers reçus ne sont pas
  sûrs (bombes d'archive, XML hostile) : plafonner la taille et le temps d'extraction. Lire davantage,
  c'est aussi lire plus d'injections, d'où #48 et l'enveloppe `server/src/untrusted-content.ts`. Les
  permissions Graph actuelles suffisent (`Files.Read.All`, `Mail.Read`).
- **Dépend de.** #40. Prolonge la décision « PDF d'abord » sans la contredire.
- **Mesure.** Le nombre de `read_file` refusés pour leur format, lu au registre, tombe près de zéro.
  On compte aussi les conversations de Relecture de livrable et de Synthèse de dossier par semaine.

#### 2. Carte de validation qu'on peut corriger avant d'accepter

- **Problème, pour qui.** Une carte ne laisse que deux issues : tout accepter ou tout refuser. Une
  invitation avec un mauvais invité, une ligne Notion avec une mauvaise valeur : l'agent refuse, puis
  réexplique.
- **Dans la journée.** L'agent retire un invité, corrige l'heure, puis clique « Autoriser une fois ».
  Le collègue IA exécute exactement ce qui a été validé.
- **Sur quoi bâtir.** La décision `decideAction` (`server/src/approvals/policy.ts:940`). La route de
  décision, qui n'accepte aujourd'hui que `{decision}` (`approvals/routes.ts:217-228`). La carte
  `app/src/components/approvals/inline-approval.tsx`, et le champ `note` des réponses
  (`app/src/components/decisions/decision-card.tsx:27`).
- **Effort.** M. Les arguments corrigés repassent par toute la décision (règles, catégories) et sont
  revalidés contre le schéma de l'outil. Le registre garde la proposition du collègue IA et ce que
  l'agent a validé.
- **Risques.** Zone sensible (approbations). Une correction ne doit jamais élargir l'action au-delà des
  règles, par exemple en ajoutant un destinataire extérieur. C'est la trace que demande le guide
  d'usage de l'État : la proposition de l'IA, puis la décision [E9].
- **Dépend de.** Rien.
- **Mesure.** La part des cartes refusées puis redemandées pour la même action dans la conversation
  baisse. On compte la part des cartes corrigées.

#### 3. Compte rendu à partir de l'enregistrement ou de la transcription

- **Problème, pour qui.** Le collègue IA Compte rendu attend des notes collées. Le besoin le plus
  partagé, au cabinet comme dans l'État, part pourtant de la réunion elle-même.
- **Dans la journée.** Après une réunion Teams, l'agent demande le compte rendu. Le collègue IA lit la
  transcription et rend décisions, actions et points ouverts. Le brouillon de diffusion part dans
  Outlook.
- **Sur quoi bâtir.** La dictée (`server/src/dictation/provider.ts`), compatible
  `/audio/transcriptions` mais plafonnée à 120 s. Le connecteur Microsoft 365. Les brouillons
  `create_draft`.
- **Effort.** M, par deux voies. La transcription Teams demande une nouvelle permission Graph
  déléguée et deux appels. Le fichier audio déposé demande une pièce jointe audio et un découpage pour
  le transcripteur.
- **Risques.** L'audio ou la transcription partent chez le transcripteur : Mistral sur son adresse
  européenne pour l'instance, Albert pour l'administration (`whisper-large-v3`, qui distingue les
  intervenants [E3]). Il faut le consentement des participants. L'audio s'efface après transcription,
  comme le fait ChatGPT [O3]. Une permission Graph de plus demande le consentement d'un
  administrateur.
- **Dépend de.** Rouvre « Teams plus tard » et « voix et dictée coupées » (question 2).
- **Mesure.** Le nombre de comptes rendus produits par semaine depuis une réunion, et le délai entre
  la fin de la réunion et la diffusion, demandé aux Valuers.

#### 4. Espace de mission : personnes, collègues IA, consignes, mémoire

- **Problème, pour qui.** Une mission ou un dossier se mène à plusieurs. Aujourd'hui, chaque
  consultant réexplique le contexte à son collègue IA, et rien de ce que l'un apprend ne sert à
  l'autre. Côté État, les agents demandent à partager leurs projets [E2].
- **Dans la journée.** L'espace de la mission porte :
  - ses consignes (client, périmètre, vocabulaire, interdits) ;
  - ses membres et ses collègues IA ;
  - les liens vers le site SharePoint et la base Notion ;
  - les routines qui y publient le point hebdomadaire.

  Un nouvel arrivant y lit l'historique.
- **Sur quoi bâtir.** Les conversations de groupe (`server/src/channels/group.ts`, tables
  `group_bot_threads` et `group_messages`) et l'ajout de personnes par courriel (`group.ts:338-346`).
  Les routines publiées dans une conversation. La mémoire et ses règles de visibilité
  (`server/src/memory/store.ts:281-316`).
- **Effort.** L : une portée « espace » pour la mémoire et les consignes, une migration, des écrans.
- **Risques.** Le vrai sujet est le mélange des droits délégués. Un collègue IA qui lit la boîte de A
  ne doit pas en montrer le contenu à B. Règle proposée : dans un espace, il ne lit que les sources
  rattachées à l'espace. Toute citation d'une source personnelle devient une action « partager »,
  soumise à carte. La mémoire de l'espace reste séparée de la mémoire personnelle, et une mission ne
  voit jamais une autre mission [B6].
- **Dépend de.** #8 pour le rappel ; question 3.
- **Mesure.** Le nombre d'espaces où au moins deux personnes ont écrit dans la semaine, et la part des
  routines publiées dans un espace.

#### 5. Livrable au gabarit (Word, PowerPoint), téléchargeable

- **Problème, pour qui.** Le collègue IA écrit du texte ; le consultant recopie dans le gabarit du
  cabinet.
- **Dans la journée.** « Mets ce compte rendu au gabarit WeValue » : un `.docx` à la charte attend dans
  la conversation, prêt à télécharger.
- **Sur quoi bâtir.** L'écriture de fichiers du poste (`server/src/computer/headless-tools.ts:229`).
  La route de téléchargement, qui existe sans bouton (`server/src/computer/routes.ts:824`). Les
  gabarits rangés dans le paquet de configuration.
- **Effort.** L en tout, en deux temps. Premier temps (M) : générer dans le poste à partir d'un
  gabarit, puis télécharger. Second temps : versions, commentaires renvoyés au collègue IA, dépôt dans
  OneDrive. L'amont l'a fait avec ses « Artifacts » (v1.2.5), mais son code serveur est fermé [A1].
- **Risques.** Le premier temps ne demande aucune permission nouvelle. Le dépôt dans OneDrive demande
  `Files.ReadWrite`, et la protection actuelle tient justement à l'absence d'outil d'écriture
  (question 4). Le gabarit et les références du cabinet ne doivent pas sortir du déploiement.
- **Dépend de.** Idée 1, pour relire le gabarit et les livrables passés.
- **Mesure.** Le nombre de fichiers téléchargés par semaine, et le temps de mise en forme évité,
  demandé aux Valuers.

#### 6. Citations vérifiées par le serveur

- **Problème, pour qui.** Le premier frein des agents publics est la fiabilité [E7]. Côté cabinet, un
  livrable aux sources inventées coûte cher [B9]. La consigne « cite tes sources » existe
  (`shared/bot-prompt.ts:539`), mais rien ne la contrôle.
- **Dans la journée.** Chaque affirmation tirée d'un mail, d'un document ou d'une page porte un lien
  vers la source, avec sa date. Une citation qui ne vient d'aucune lecture du tour est signalée « non
  vérifiée ».
- **Sur quoi bâtir.** Le composant `showQuote` (`app/src/components/gallery/quote.tsx:55`). Les
  résultats d'outils du tour, que le serveur détient. Les identifiants des fichiers, des mails et des
  pages renvoyés par les connecteurs.
- **Effort.** M : un format de citation, une vérification côté serveur contre les lectures du tour,
  un affichage.
- **Risques.** Faibles : rien ne sort. Le contrôle prouve qu'une source a été lue, pas qu'elle dit
  bien ce que la réponse lui fait dire.
- **Dépend de.** Rien. Gagne en valeur avec les idées 1 et 12.
- **Mesure.** La part des réponses appuyées sur un connecteur qui portent au moins une citation
  vérifiée, et les signalements « source fausse » (idée 7).

#### 7. Retour sur une réponse et mesures locales

- **Problème, pour qui.** Sans télémétrie, personne ne sait quel collègue IA sert, ni lequel déçoit.
  Les gains que les gens déclarent ne valent pas une mesure [B10].
- **Dans la journée.** Un clic « utile » ou « à corriger » sous une réponse, avec un mot si besoin.
  L'administrateur voit, par collègue IA et par semaine, les retours, les cartes acceptées ou
  refusées, et les routines qui échouent.
- **Sur quoi bâtir.** Le registre d'audit et ses filtres (`server/src/app.ts:1037`). Les tables des
  routines et des validations. L'apprentissage de #39, qui pourra lire ces retours.
- **Effort.** S : une table, un bouton, une page d'administration agrégée.
- **Risques.** Un commentaire peut contenir des données de client : il reste dans la base de
  l'instance. L'administrateur ne voit que des agrégats, pas les conversations.
- **Dépend de.** Rien. Sert à mesurer toutes les autres idées.
- **Mesure.** Le taux de réponses notées. Puis la part « utile » par collègue IA : c'est la mesure
  elle-même.

#### 8. Mémoire visible : ce qui a servi, ce qu'on corrige

- **Problème, pour qui.** Le collègue IA se souvient, mais la personne ne voit ni quoi ni quand. Une
  mémoire fausse se propage sans bruit.
- **Dans la journée.** Sous la réponse, une ligne « 2 souvenirs utilisés », qu'on ouvre, corrige ou
  supprime.
- **Sur quoi bâtir.** L'injection des souvenirs à chaque tour (`contextFor`,
  `server/src/memory/ingestion.ts:386`). Les outils `forget_personal_memory` et
  `save_observed_memory` (`server/src/memory/tools.ts:136-148`). La page `app/src/components/memory/`.
- **Effort.** S.
- **Risques.** Aucun nouveau flux. L'administrateur ne lit pas les souvenirs des personnes, comme chez
  Glean [G2].
- **Dépend de.** #8 pour un rappel par le sens.
- **Mesure.** Le nombre de souvenirs corrigés ou supprimés par mois. Les retours « à corriger » liés à
  un souvenir (idée 7).

#### 9. Registre d'engagements et relances

- **Problème, pour qui.** Les engagements pris en réunion ou par mail s'oublient. Le cabinet relance
  déjà son pipe et ses comptes rendus d'activité hors d'Escouade.
- **Dans la journée.** Le compte rendu (idée 3) et le tri des mails versent dans un registre ce qui est
  promis, par qui et pour quand. Chaque matin, un check-in signale ce qui arrive à échéance et prépare
  la relance en brouillon.
- **Sur quoi bâtir.** Les check-ins, qui lèvent un élément sourcé sans répéter un élément ouvert
  (`server/src/proactive/engine.ts:1-27`). Les relances auto-programmées
  (`server/src/agents/wake-up.ts:334`). Les brouillons `create_draft`. Le collègue IA Suivi des
  relances.
- **Effort.** M : le registre (table ou base Notion choisie par la mission), l'extraction, la routine.
- **Risques.** La lecture des mails se fait sans personne présente (`initiator_kind = routine`). Rien ne
  part : brouillons seulement, et une règle peut refuser toute écriture à une routine
  (`docs/routines.md`).
- **Dépend de.** Idée 3 ; idée 4 pour un registre de mission.
- **Mesure.** La part des engagements clos à l'échéance, et le nombre de relances préparées puis
  envoyées par la personne.

#### 10. Points du jour et check-ins livrés prêts à l'emploi

- **Problème, pour qui.** Les routines et les check-ins existent, mais chacun doit les inventer. Les
  check-ins sont coupés par défaut.
- **Dans la journée.** À la première connexion, la personne coche « point du matin » (mails à traiter,
  réunions du jour, relances dues) et « veille de mon secteur ». Le résultat l'attend à 8 h 30.
- **Sur quoi bâtir.** Les routines (`server/src/routines/`). Les check-ins et leur réglage
  `OPENBOT_PROACTIVE_DEFAULTS` (`server/src/config.ts:1874-1877`). Le paquet de configuration, qui
  devra pouvoir fournir des modèles de routine (`docs/routines.md`, « Limites actuelles »).
- **Effort.** S. Prévenir hors de l'app est un second temps : Slack et Teams passent par OpenTag
  (`server/src/delivery/types.ts:7-8`), dont l'hébergement est à vérifier ; Tchap passe par #10.
- **Risques.** Exécution sans surveillance, au nom de la personne et avec ses seuls droits. Toujours
  une activation personnelle, jamais imposée.
- **Dépend de.** Rien.
- **Mesure.** Le nombre de routines et de check-ins actifs par personne après quatre semaines, et la
  part des éléments levés qui sont ouverts plutôt que masqués.

#### 11. Validation à deux niveaux

- **Problème, pour qui.** Dans une administration, un courrier à un usager ou une publication passe par
  un chef de bureau. Aujourd'hui, la carte ne connaît que la personne de la conversation.
- **Dans la journée.** L'agent valide le projet de réponse. La carte part chez son responsable, qui
  l'accepte, la corrige ou la renvoie. Sans réponse à l'échéance, rien ne part.
- **Sur quoi bâtir.** Les catégories et les réglages imposés par l'administrateur (`docs/approvals.md`).
  La décision `decideAction`. La carte corrigeable (idée 2). L'échéance qui arrête une tâche, telle
  que Microsoft l'applique à ses agents [C3].
- **Effort.** L : routage de la carte, notification, échéance, double ligne au registre, migration.
- **Risques.** Zone sensible. Le second valideur ne doit jamais recevoir plus de droits que l'action
  validée.
- **Dépend de.** Idée 2 ; #10 ou #5 pour prévenir le responsable.
- **Mesure.** Le nombre de validations à deux niveaux et leur délai médian, et la part des envois
  corrigés par le second valideur.

#### 12. Recherche fédérée avec les droits de chacun

- **Problème, pour qui.** Une question appelle aujourd'hui une compétence par source. Le savoir du
  cabinet est pourtant éclaté entre SharePoint, Notion et Grist.
- **Dans la journée.** « Qu'a-t-on déjà fait sur la transformation des achats publics ? » : une
  seule recherche interroge les sources de la personne et rend une liste dédoublonnée, avec ses
  citations.
- **Sur quoi bâtir.** La recherche Graph déléguée de `search_files` (`server/src/plugins/microsoft-graph.ts:197`).
  La recherche Notion. Les collections Albert de #11 pour l'administration. Et la leçon de
  `knowledge.yaml`, aujourd'hui inerte. Son ancien connecteur indexait un Drive avec un compte de
  service, si bien que chacun recevait les réponses du déploiement, et non les siennes
  (`server/src/tenant-package.ts:237-246`).
- **Effort.** M sans index, en interrogeant les sources au moment de la question. Un index local qui
  respecte les droits document par document serait un L à part.
- **Risques.** Aucune copie des documents. Chaque source répond sous les droits de la personne. Rien
  ne part hors du déploiement, sauf vers les sources elles-mêmes.
- **Dépend de.** Idée 1 pour lire ce qu'on trouve ; #11.
- **Mesure.** La part des recherches suivies de la lecture d'un document trouvé, et les recherches
  sans résultat.

#### 13. Tâche de fond lancée sur un plan validé

- **Problème, pour qui.** Un travail long (synthétiser trente documents, préparer cinq rendez-vous)
  occupe la conversation, ou s'arrête au bout de cinq sous-agents.
- **Dans la journée.** Le collègue IA propose son plan : étapes, sources, actions qui demanderont une
  carte. L'agent le valide une fois. La tâche tourne à part et revient dans la conversation, avec son
  état dans « Besoin de vous ».
- **Sur quoi bâtir.** Les tâches existent, mais ne naissent que d'un check-in
  (`server/src/tasks/runner.ts:15-27`, table `bot_tasks`). La file de travail. Les sous-agents
  (`shared/subagent.ts:13`). La liste « Besoin de vous » (`app/src/components/needs-you/`).
- **Effort.** M : ouvrir la création de tâche à la conversation, et valider le plan avec les
  composants de choix existants.
- **Risques.** Le plan ne vaut pas validation des actions : chaque action sensible garde sa carte.
- **Dépend de.** Rien.
- **Mesure.** Les tâches lancées, la part terminée plutôt qu'arrêtée, et le nombre de cartes par
  tâche.

### En périphérie

#### 14. Feuille de temps proposée

- **Problème, pour qui.** La saisie des temps se fait en retard et se relance. Le cabinet a déjà
  automatisé cette relance ailleurs.
- **Dans la journée.** Le vendredi, le collègue IA propose la semaine par mission, d'après l'agenda et
  les conversations. Le Valuer corrige et valide.
- **Sur quoi bâtir.** `list_events` du connecteur Microsoft 365. Les routines. Organisation de la
  semaine.
- **Effort.** S pour la proposition. Un connecteur vers l'outil de temps serait un M à part.
- **Risques.** Aucun nouveau flux tant que la saisie reste faite par la personne.
- **Dépend de.** Rien.
- **Mesure.** La part des feuilles de temps rendues à l'heure.

#### 15. Dossier d'appel d'offres ou d'instruction

- **Problème, pour qui.** Côté cabinet, lire un dossier de consultation, décider d'y aller ou non,
  tenir la grille de conformité. Côté administration, instruire un dossier de subvention.
- **Dans la journée.** Le collègue IA lit le règlement et le cahier des charges. Il rend les critères,
  les pièces exigées, les risques et une première trame avec les références à citer.
- **Sur quoi bâtir.** Proposition commerciale (instance) ; Subventions
  (`examples/service-public/agents.yaml`).
- **Effort.** S, une fois les idées 1 et 12 faites : c'est un collègue IA du paquet.
- **Risques.** Ceux des idées 1 et 12.
- **Dépend de.** Idées 1 et 12.
- **Mesure.** Le nombre de dossiers analysés par mois, et le délai jusqu'à la décision.

#### 16. Confidentialité par mission : où part le texte

- **Problème, pour qui.** Certaines missions interdisent de confier le dossier à un fournisseur de
  modèles. Aujourd'hui, le choix du modèle se fait par conversation et par personne.
- **Dans la journée.** La mission « sensible » n'utilise que le modèle local, ou Albert pour
  l'administration, et coupe le web. La personne n'a rien à régler.
- **Sur quoi bâtir.** Le modèle choisi par conversation (`server/src/channels/model-choice.ts`). La
  liste blanche des modèles (#22, #29). L'espace de mission (idée 4).
- **Effort.** M.
- **Risques.** Un petit modèle local remplit mal les paramètres des outils
  (`docs/souverainete/plan-retrait-intelligence.md`, « Petit modèle local ») : il faut le dire à la
  personne.
- **Dépend de.** Idée 4.
- **Mesure.** La part des conversations d'une mission sensible restées sur le modèle prévu : 100 %
  attendu, vérifiable au registre.

#### 17. Recherche juridique et administrative sourcée

- **Problème, pour qui.** Les agents publics cherchent des textes. La direction des affaires
  juridiques des ministères économiques et financiers a divisé ce temps par deux avec une IA [E5].
- **Dans la journée.** « Quel délai pour répondre à cette demande d'un usager ? » : la réponse cite
  l'article, sa version en vigueur et son lien.
- **Sur quoi bâtir.** Les serveurs MCP internes (`MCP_ALLOWED_HOSTS`). Le serveur MCP expérimental de
  data.gouv.fr [E11]. Les citations de l'idée 6.
- **Effort.** M : un serveur MCP sur les API publiques des textes, hébergé dans le déploiement.
- **Risques.** Sortie réseau vers des services de l'État, à nommer dans le dossier d'homologation. Une
  aide à la décision d'éligibilité serait un système à haut risque au sens du règlement sur l'IA
  [E10].
- **Dépend de.** Idée 6.
- **Mesure.** Le temps de recherche avant et après, demandé aux agents, et la part des réponses
  juridiques citant un article vérifié.

## 7. Top 5 recommandé

1. **Lire les documents de travail (idée 1).** C'est la condition pour que cinq des douze collègues IA
   de l'instance servent vraiment : Relecture de livrable, Synthèse de dossier, Proposition
   commerciale, Préparation de rendez-vous et Tri des mails. L'effort est M, sans aucun flux nouveau,
   dans le prolongement de #40. McKinsey a buté sur le même manque [B3].
2. **Carte corrigeable (idée 2).** La validation est ce qui distingue Escouade. Une carte qu'on ne
   peut que refuser fait recommencer le travail. Glean le fait depuis mai 2026 [G1], et c'est la trace
   que demande l'État [E9].
3. **Espace de mission (idée 4).** Les consultants travaillent en équipe, par mission. Les agents
   publics demandent à partager [E2]. C'est là qu'Escouade se distingue de l'assistant gratuit de
   l'État, qui reste individuel. L'effort est L : commencer par une mission pilote.
4. **Compte rendu depuis la réunion (idée 3).** C'est le besoin le plus partagé des deux côtés [B5][E1][E6].
   Le collègue IA existe déjà ; il lui manque la source. La question 2 doit être tranchée d'abord.
5. **Retours et mesures locales (idée 7).** Sans télémétrie, c'est le seul moyen de savoir si le
   reste marche. L'effort est S, et l'instance s'ouvre aux Valuers maintenant : mesurer dès le premier
   jour, comme le recommande le rapport d'inspection sur l'IA dans les administrations [E5].

Juste derrière viennent les **citations vérifiées (idée 6)**, qui monteraient en tête si le pilote
administration passait d'abord, et les **livrables au gabarit (idée 5)**. Le livrable est sans doute
le plus gros gain pour un consultant, mais il demande d'abord l'idée 1, et l'amont a fermé son code.

## 8. Questions à trancher

1. **Pour qui d'abord ?** Les Valuers, sur l'instance en service, ou le pilote administration ? Pour
   le pilote, les idées 6, 11 et 17 montent.
2. **Comptes rendus.** Rouvre-t-on « Teams plus tard » et « voix et dictée coupées » ? Avec quel
   transcripteur : Mistral, Albert, un modèle local ? Qui recueille le consentement des participants ?
3. **Droits dans un espace partagé.** Un collègue IA peut-il lire la boîte ou les fichiers de la
   personne qui lui parle, puis en montrer le résultat aux autres membres ? Si oui, cette publication
   devient-elle une action « partager », soumise à carte ?
4. **Livrables.** Reste-t-on au téléchargement, ou demande-t-on `Files.ReadWrite` pour déposer dans
   OneDrive ? La protection actuelle tient à l'absence d'outil d'écriture.
5. **Les automatismes du cabinet hors d'Escouade.** Veille des marchés, relances du pipe, des comptes
   rendus d'activité et des encaissements, suivi de production : Escouade les reprend-il, ou reste-t-il
   à côté ?
6. **Ce que l'amont a fermé.** Réécrit-on les tâches de fond et les livrables versionnés, ou
   choisit-on des versions plus simples ?
7. **Place face à l'État.** Pour le pilote, se place-t-on à côté de l'Assistant IA de l'État
   (travail d'équipe, actions validées, Tchap) plutôt qu'en concurrent de son chat ?
8. **Mesures.** Quelles trois mesures suit-on dès l'ouverture aux Valuers, et qui les lit ?
9. **Les idées de Yacine.** Où s'insèrent-elles dans cette liste ?

## Constats en passant

Hors du sujet de l'étude, relevés en lisant le code :

- Les compétences documentaires du paquet `examples/service-public` n'appellent que des outils
  `google-drive/*` (`examples/service-public/skills.yaml:31-33`). Sur un déploiement Microsoft 365, la
  compétence « find-a-document » n'a donc aucun outil derrière elle.
- Sans ligne d'organisation, la politique réseau d'un poste est `allow_all`
  (`server/src/computer/policy-network.ts:44`). #12 prévoit la sortie fermée par défaut.

## Sources

Consultées le 2026-12-04. Date de publication entre parenthèses quand la page en donne une.

**Outils comparables**

- [M1] Mistral, « Vibe gets to work » (2026-05-28) : https://mistral.ai/news/vibe-agent/
- [M2] Mistral, « Agentic Knowledge Base » (2026-09-22) : https://docs.mistral.ai/resources/release-notes/2026-09-22-agentic-knowledge-base
- [M3] Mistral, index des notes de version (Vibe Slides, 2026-12-03) : https://docs.mistral.ai/resources/release-notes.md
- [C1] Microsoft, « Copilot's agentic capabilities in Word, Excel and PowerPoint are generally available » (2026-04-22) : https://microsoft.com/en-us/microsoft-365/blog/2026/04/22/copilots-agentic-capabilities-in-word-excel-and-powerpoint-are-generally-available/
- [C2] Microsoft, « Copilot at Microsoft Ignite » (2026-11-17) : https://microsoft.com/en-us/copilot/blog/2026/11/17/copilot-at-microsoft-ignite-expanding-whats-possible-with-intelligence-built-for-work
- [C3] Microsoft Learn, « Human supervision of computer use » (2026-10-20) : https://learn.microsoft.com/en-us/microsoft-copilot-studio/human-supervision-computer-use
- [O1] OpenAI, « ChatGPT Enterprise & Edu release notes » (entrées datées) : https://help.openai.com/en/articles/10128477-chatgpt-enterprise-edu-release-notes
- [O2] OpenAI, « Managing app permissions in ChatGPT » : https://help.openai.com/en/articles/20001495-managing-app-permissions-in-chatgpt
- [O3] OpenAI, « ChatGPT Record » : https://help.openai.com/en/articles/11487532-the-meetings-plugin-in-chatgpt
- [D1] Dust, journal des versions (Teams 2026-04-13, Pods 2026-05-28, niveaux de validation 2025-11-25 et 2026-01-13) : https://docs.dust.tt/changelog
- [G1] Glean, notes de version de mai 2026 (2026-05-06) : https://docs.glean.com/release-notes/releases/2026-05-06-may-release
- [G2] Glean, mémoire et personnalisation (mise à jour 2026-12-01) : https://docs.glean.com/user-guide/assistant/memory-personalization
- [L1] LightOn, LightOn Core : https://www.lighton.ai/product/core
- [L2] ABC Bourse, « LightOn lance LightOn Suite » (2026-10-13) : https://www.abcbourse.com/marches/lighton-lance-lighton-suite-et-rend-lightonocr-3-disponible-en-api-managee-sur-s_704087
- [A1] OpenBot, CHANGELOG, versions 1.1.0 (2026-11-17) à 1.2.11 (2026-12-03) : https://github.com/CopilotKit/OpenBot/blob/v1.2.11/CHANGELOG.md

**État et administration**

- [E1] Banque des Territoires, « Avec le plan "Notre IA", l'État accélère » (2026-06-16) : https://www.banquedesterritoires.fr/avec-le-plan-notre-ia-letat-accelere-sur-le-deploiement-des-outils-et-la-gouvernance
- [E2] Acteurs publics, « L'État généralise son Assistant IA à tous les agents » (2026-06-16) : https://acteurspublics.fr/articles/letat-generalise-son-assistant-ia-a-tous-les-agents-dans-une-version-amelioree/
- [E3] DINUM, modèles d'Albert API : https://guides.ia.numerique.gouv.fr/albert-api/modeles/available-models.md ; feuille de route de l'Assistant IA : https://guides.ia.numerique.gouv.fr/assistant-ia/pour-aller-plus-loin/feuille-de-route.md
- [E4] CERT-FR, CERTFR-2026-ACT-016 (2026-04-13) : https://cert.cyber.gouv.fr/actualite/CERTFR-2026-ACT-016/
- [E5] IGF, IGAS et IGA, « Le déploiement de l'IA dans les administrations publiques » (avril 2026) : https://www.igas.gouv.fr/sites/igas/files/2026-07/Rapport%20IGF-IGAS-IGA%20D%C3%A9ploiement%20IA%20dans%20AP%20%28synth%C3%A8se%20et%20recommandations%29_0.pdf
- [E6] GOV.UK, « AI experiments see Humphrey help townhalls cut costs » (2025-05-23) : https://www.gov.uk/government/news/ai-experiments-see-humphrey-help-townhalls-cut-costs-and-improve-services
- [E7] Acteurs publics, « Malgré son Assistant IA, l'État peine à détourner ses agents de ChatGPT » (2026-06-23) : https://acteurspublics.fr/articles/malgre-son-assistant-ia-l-etat-peine-pour-linstant-a-detourner-ses-agents-de-chatgpt/
- [E8] Weka, « Albert, l'outil d'IA générative expérimenté à France services, ne sera pas généralisé » (2026-01-12) : https://www.weka.fr/actualite/administration/article/albert-l-outil-d-ia-generative-experimente-a-france-services-ne-sera-pas-generalise-209194/
- [E9] DINUM, guide d'usage de l'IA pour les agents publics de l'État : https://guides.ia.numerique.gouv.fr/guides/guide-dusage-de-lia-pour-les-agents-publics-de-letat.md
- [E10] Règlement (UE) 2024/1689 sur l'intelligence artificielle : https://eur-lex.europa.eu/eli/reg/2024/1689/oj
- [E11] data.gouv.fr, « Expérimentation autour d'un serveur MCP pour data.gouv » (2026-02-25) : https://www.data.gouv.fr/posts/experimentation-autour-dun-serveur-mcp-pour-datagouv

**Besoins d'un cabinet de conseil**

- [B1] Atlassian, « State of Teams 2025 » (2025) : https://www.atlassian.com/blog/state-of-teams-2025
- [B2] McKinsey, « Rewiring the way McKinsey works with Lilli » : https://www.mckinsey.com/capabilities/tech-and-ai/how-we-help-clients/rewiring-the-way-mckinsey-works-with-lilli
- [B3] Business Insider, repris par AOL, sur les outils d'IA de McKinsey, BCG et Deloitte (2025-05-02) : https://www.aol.com/news/inside-ai-boom-thats-transforming-094401885.html
- [B4] Loopio, « RFP Trends Report 2026 » (2026-03-11) : https://loopio.com/trends-report/
- [B5] Microsoft WorkLab, « Breaking down the infinite workday » (2025-06-17) : https://www.microsoft.com/en-us/worklab/work-trend-index/breaking-down-infinite-workday
- [B6] Consultor, « Confidentialité dans le conseil : enquête sur une coutume tenace » (2019-07-25) : https://www.consultor.fr/articles/confidentialite-dans-le-conseil-enquete-sur-une-coutume-tenace
- [B7] Consultancy.uk, enquête PAC pour Unit4 sur les sociétés de services (2026-06-03) : https://www.consultancy.uk/news/44370/operational-inefficiencies-and-legacy-it-slow-down-professional-services-firms
- [B8] emlyon, « Baromètre du conseil et IA 2026 » (2026-07-02) : https://em-lyon.com/fr/communiques/barometre-conseil
- [B9] Fortune, remboursement de Deloitte au gouvernement australien (2025-10-07) : https://fortune.com/2025/10/07/deloitte-ai-australia-government-report-hallucinations-technology-290000-refund/
- [B10] METR, étude sur des développeurs expérimentés (2025-07-10) : https://metr.org/blog/2025-07-10-early-2025-ai-experienced-os-dev-study/
