<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Étude : ce qu'on pourrait ajouter au cœur d'Escouade

> **Base de discussion pour Félix et Yacine, pas une décision.** Aucune idée ci-dessous n'est une
> issue : elle le devient une fois choisie. Code mesuré sur `origin/main` au commit `fd9a3b6`
> (2026-12-04) ; les numéros de ligne datent de ce commit. Sources externes consultées le 2026-12-04.

## En bref

Le code d'Escouade fait plus que ce que ses collègues IA utilisent : routines, objectifs, check-ins
proactifs, délégation, conversations de groupe, validation fine. Les collègues IA métier de l'instance
WeValue butent sur trois manques :

- ils ne lisent pas les documents de travail (Word, PowerPoint, Excel, PDF) ;
- ils ne produisent aucun livrable ;
- leur mémoire s'arrête à la personne, jamais à une mission ou une équipe.

En 2026, les outils comparables convergent sur cinq points :

- un espace partagé par mission ;
- une validation qu'on peut corriger ;
- le compte rendu tiré de la réunion ;
- le livrable bureautique ;
- la mémoire lisible.

L'étude propose 17 idées (13 au cœur, 4 en périphérie), un top 5 et les questions à trancher.

## Comment lire

- **Cœur** : la conversation, la validation, la mémoire, les connecteurs, le travail programmé.
  **Périphérie** : un collègue IA de plus dans un paquet, ou un connecteur métier.
- **Effort**, d'après le code lu :
  - **S** : quelques jours ;
  - **M** : une à trois semaines ;
  - **L** : davantage, ou réécriture de ce que l'amont a fermé.

  **Zone sensible** renvoie à la liste de `CLAUDE.md` : revue d'agent obligatoire et, pour une
  migration, le tour des migrations.
- **Mesure** : sans télémétrie, elle vient de ce que le déploiement enregistre (registre, cartes,
  routines) ou d'une question posée aux personnes.

## Tableau récapitulatif

| # | Idée | Pour qui | Place | Effort | Zone sensible | Dépend de |
|---|---|---|---|---|---|---|
| 1 | Lire Word, PowerPoint, Excel et PDF là où ils sont | Tous | Cœur | M | non | #40 |
| 2 | Carte de validation qu'on corrige avant d'accepter | Tous | Cœur | M | oui | — |
| 3 | Compte rendu tiré de l'enregistrement ou de la transcription | Tous | Cœur | M | oui | décisions Teams et voix |
| 4 | Espace de mission : personnes, collègues IA, consignes, mémoire | Équipes, services | Cœur | L | oui | #8 |
| 5 | Livrable au gabarit (Word, PowerPoint) | Valuers | Cœur | L | selon l'option | 1 |
| 6 | Citations vérifiées par le serveur | Tous, d'abord l'administration | Cœur | M | non | — |
| 7 | Retour sur une réponse et mesures locales | Exploitants | Cœur | S | oui (migration) | — |
| 8 | Mémoire visible : ce qui a servi, ce qu'on corrige | Tous | Cœur | S | non | #8 |
| 9 | Registre d'engagements et relances | Valuers | Cœur | M | oui (migration) | 3 |
| 10 | Points du jour et check-ins prêts à l'emploi | Tous | Cœur | S | non | — |
| 11 | Validation à deux niveaux | Administration | Cœur | L | oui | 2 |
| 12 | Recherche fédérée avec les droits de chacun | Tous | Cœur | M | non | 1, #11 |
| 13 | Tâche de fond lancée sur un plan validé | Tous | Cœur | M | non | — |
| 14 | Feuille de temps proposée | Valuers | Périphérie | S | non | — |
| 15 | Dossier d'appel d'offres ou d'instruction | Tous | Périphérie | S | non | 1, 12 |
| 16 | Confidentialité par mission : où part le texte | Tous | Périphérie | M | non | 4 |
| 17 | Recherche juridique et administrative sourcée | Administration | Périphérie | M | oui (sortie réseau) | 6 |

Top 5 recommandé : **1, 2, 4, 3, 7**.

## 1. Ce qu'Escouade fait aujourd'hui, mesuré dans le code

| Capacité | Où | Limite au 2026-12-04 |
|---|---|---|
| Consignes : identité, rôle, consignes de la personne, règles communes | `server/src/copilot.ts:797-862`, `shared/bot-prompt.ts:539` | Les consignes personnelles ne vont qu'aux collègues IA intégrés (`copilot.ts:1032`) |
| Validation : catégories, règles, revue automatique par le modèle, vigilance renforcée | `server/src/approvals/policy.ts:940-1015` | On accepte ou on refuse en bloc : la route ne prend que la décision (`approvals/routes.ts:217-228`) |
| Microsoft 365 au compte de la personne, 9 outils, sans `Mail.Send` | `server/src/plugins/microsoft-graph.ts:60-224`, `plugins/catalogue.ts:613-637` | Texte seul (`server/src/plugins/google-drive-rest.ts:228`). Ni pièces jointes, ni écriture de fichier, ni Teams |
| Notion au compte de la personne, par le MCP de Notion | `catalogue.ts:486-503` | Un outil inconnu compte comme une écriture |
| Serveurs MCP internes (Grist en test) | `catalogue.ts:1033-1040`, `docker/mcp/` | Ajout par adresse, hors catalogue |
| Pièces jointes d'un message | `shared/attachments.ts:116-128` | Images et texte ; PDF en cours (#40) |
| Fichiers produits | `server/src/computer/headless-tools.ts:229` | Texte seul ; le téléchargement (`computer/routes.ts:824`) n'a pas de bouton |
| Réponses dessinées : tableau, graphiques, formulaire | `app/src/components/gallery/table.tsx:248`, `form.tsx:442` | Interfaces générées coupées (`server/src/sovereign-defaults.ts:33`) |
| Mémoire personnelle : rappeler, retenir, observer, oublier | `server/src/memory/tools.ts:123-148` | Rappel par sous-chaîne (`memory/store.ts:329`), extension vectorielle retirée (`server/drizzle/0010_drop_the_document_index.sql:26`) : c'est #8 |
| Apprentissage | `server/src/learning/disabled.ts:13-40` | Coupé ; réécriture en cours (#39) |
| Routines : plancher de 15 min, 20 actives | `server/src/routines/schedule.ts:4`, `routines/store.ts:76` | Un paquet ne peut pas en fournir (`docs/routines.md`) |
| Relances que le collègue IA se programme, de 1 min à 7 jours | `server/src/agents/wake-up.ts:33-38` | 5 en attente, 20 par jour |
| Objectifs et déclencheurs | `server/src/responsibilities/chat-tools.ts:108`, `trigger-tools.ts:56` | Courriel entrant par Amazon SES seulement (`responsibilities/email.ts:1-18`) |
| Check-ins proactifs, en lecture seule | `server/src/proactive/engine.ts:1-27` | Coupés par défaut (`server/src/config.ts:1874-1877`) |
| Tâches nées d'un check-in, liste « Besoin de vous » | `server/src/tasks/runner.ts:15-27` | Pas de tâche lancée depuis une conversation |
| Délégation entre collègues IA, question à la personne, sous-agents | `server/src/agents/handoff-tool.ts:44`, `agents/escalation.ts:32`, `shared/subagent.ts:13` | Aucun lien par défaut ; 5 sous-agents par réponse |
| Conversations de groupe (2 à 20 collègues IA) | `server/src/channels/group.ts:997` | Une conversation à deux ne se partage pas |
| Livraison hors de l'app : Slack, Teams, SMS, push | `server/src/delivery/types.ts:7-8` | Ni courriel ni Tchap (#10) |
| Registre d'audit | `server/src/app.ts:1037-1041` | Lisible par les administrateurs seulement |

**L'instance WeValue** fait travailler douze collègues IA sur ce socle :

- Assistant général, Rédaction et Veille ;
- Compte rendu, Préparation de rendez-vous, Relecture de livrable, Proposition commerciale, Synthèse
  de dossier, Organisation de la semaine, Tenue de base Notion, Tri des mails, Suivi des relances.

Ses notes le reconnaissent : tant que Word, PowerPoint et PDF ne se lisent pas, Relecture et Synthèse
demandent le texte à la personne.

## 2. Ce qui est déjà en chantier, et n'est donc pas proposé

Ces issues ouvertes sont des **dépendances**, jamais des idées :

| Issue | Sujet |
|---|---|
| #8 | Mémoire locale, rappel vectoriel |
| #39 (PR #44) | Apprentissage par personne, partage validé par un administrateur |
| #40 | PDF joints aux messages, extraction locale |
| #41 | SearXNG pour Veille |
| #48 | Carte avant une lecture web qui suit un contenu tiers |
| #5, #7, #10, #11 | Messagerie IMAP/SMTP, La Suite, Tchap, collections Albert |
| #3, #4, #12 | DSFR, ProConnect, homologation (dont sortie réseau fermée) |
| #13 | Conversations partagées entre réplicas |
| #24, #37, #38 | Textes restés en anglais, habillage |

Les décisions de l'instance du 2026-12-04 tiennent aussi :

- Teams plus tard ;
- voix et dictée coupées ;
- interfaces générées coupées ;
- Google Drive coupé ;
- documents : PDF d'abord ;
- ni navigateur ni web pour les collègues IA qui lisent des mails ou des fichiers.

Une idée qui en rouvre une le dit.

## 3. Les idées de Yacine

**Déjà écrites.** L'issue #46 et la PR #1 de Yacine (fusionnée le 2026-12-03, `9637b09`) ont porté :

- l'interface en français et le thème des maquettes ;
- les collègues IA à **tête animée** selon leur état, 24 têtes au choix ;
- l'**application installable** (PWA) ;
- **Grist par MCP**, premier outil souverain branché, et les serveurs MCP internes ouverts hôte par
  hôte ;
- **Docs de La Suite mis de côté** faute de serveur MCP officiel (#7).

Son « Reste à faire » : thème DSFR, ProConnect, messagerie de l'agent, appels sortants. Les appels
sortants sont faits (#6), le reste est en issues (#3, #4, #5). Ses comptes (`yacineouadahi`,
`yacineouadahi-creator`) n'ont rien laissé d'autre dans l'organisation au 2026-12-04.

**À compléter par Yacine.** Cette section lui revient ; l'étude ne devine pas ses idées.

| Idée de Yacine | Pour qui | Ce que ça change | Rapprochement avec les idées 1 à 17 |
|---|---|---|---|
| | | | |

## 4. Ce que font les autres en 2026

| Outil | Le besoin réel qu'il sert | Ce qu'on en retient | Source |
|---|---|---|---|
| Vibe de Mistral (ex-Le Chat) | Un plan validé avant d'agir, des tâches programmées, une mémoire en pages qu'on corrige, des présentations PowerPoint | Plan validé (idée 13), mémoire lisible (idée 8) | [M1] 2026-05-28, [M2] 2026-09-22, [M3] |
| Microsoft Copilot | Mode agent dans Word, Excel et PowerPoint, sans aperçu des changements. Notes de réunion Teams | Microsoft prévient : la relecture humaine n'est pas un garde-fou. La validation doit venir de la couche des outils, comme la passerelle d'Escouade | [C1] 2026-04-22, [C2] 2026-11-17, [C3] 2026-10-20 |
| ChatGPT Enterprise | Tâches programmées, aussi pour une équipe. Quatre niveaux de permission par application. Enregistrement de réunion coupé par défaut, audio effacé | Routines d'équipe (idée 4), consentement et audio effacé (idée 3) | [O1], [O2], [O3] |
| Dust | Un espace (« Pod ») par client ou mission, partagé entre personnes et agents. Transcriptions Teams | Espace de mission (idée 4), compte rendu (idée 3) | [D1] 2026-04-13, 2026-05-28 |
| Glean | Aperçu de l'écriture, champs modifiables, avant l'action. Mémoire qui montre ce qui a servi | Carte corrigeable (idée 2), mémoire visible (idée 8) | [G1] 2026-05-06, [G2] 2026-12-01 |
| LightOn Suite | Recherche qui cite document, section, page et date, sous les droits de l'annuaire | Citation précise (idée 6) | [L1], [L2] 2026-10-13 |
| Assistant IA de l'État, Albert | Assistant pour environ un million d'agents. Projets individuels, dont les agents demandent le partage. Transcription des réunions | Ne pas concurrencer le chat individuel, gratuit. Occuper le travail à plusieurs, les actions validées, Tchap | [E1], [E2] 2026-06-16, [E3] |
| OpenBot, l'amont | Tâches de fond suivies par une carte (v1.1.0). Réglages par la conversation (v1.2.0). Livrables versionnés exportés en Word, PowerPoint et Excel (v1.2.5) | Code serveur fermé depuis v1.1.0 : tout est à réécrire (`docs/securite/amont-apres-v1.0.3.md`) | [A1] 2026-11-17 à 2026-12-03 |

**Ce qu'Escouade fait déjà mieux.** La validation est imposée par la passerelle, pas laissée au
modèle. Le refus est le défaut. Les connecteurs sont délégués et n'envoient aucun mail. Le registre dit
sous quelle autorité chaque action a eu lieu. Pour une administration, cela répond à la note du CERT-FR
sur les agents IA [E4] : validation humaine avant toute action à effet de bord, moindre privilège,
exécution isolée.

## 5. Les besoins, croisés avec l'existant

### Un cabinet de conseil

| Besoin | Ce qui l'atteste | Ce qui existe | Idées |
|---|---|---|---|
| Retrouver le savoir : mission passée, référence, CV | Environ 25 % du temps passé à chercher [B1]. McKinsey chiffre le gain de Lilli jusqu'à 30 % sur la recherche et la synthèse, mais Lilli ne lisait pas les PowerPoint au départ [B2][B3] | Synthèse de dossier, recherche Microsoft 365 et Notion, en texte seul | 1, 12, 4 |
| Propositions et appels d'offres | 33 heures en moyenne par réponse [B4] | Proposition commerciale (trame) | 1, 5, 15 |
| Comptes rendus et relances | 117 mails et 153 messages Teams par jour en moyenne [B5] | Compte rendu (sur notes collées), Tri des mails, Suivi des relances | 3, 9 |
| Livrables | Les grands cabinets ont outillé les slides en premier [B3] | Rédaction, Relecture de livrable | 1, 5 |
| Mission en équipe, dossiers séparés par client | Coutume de confidentialité du métier [B6] | Groupes, sans mémoire commune | 4, 16 |
| Temps passé | L'administratif pèse sur le temps facturable [B7] | Organisation de la semaine | 14 |
| Vérifier avant d'envoyer au client | 18 % seulement ont des règles communes de vérification [B8]. Des références inventées ont coûté un remboursement à Deloitte [B9] | Consigne de citer ses sources | 6, 7 |

Hors d'Escouade, le cabinet fait déjà tourner :

- la veille des marchés publics ;
- les relances du pipe commercial dans Notion, des comptes rendus d'activité et des encaissements ;
- le suivi de production dans Grist.

### Une administration, pour le pilote

| Besoin | Ce qui l'atteste | Ce qui existe | Idées |
|---|---|---|---|
| Courriers et réponses aux usagers | Environ 12 % de temps gagné en rédaction [E1]. Avec une IA documentaire, Services publics + est passé de 19 à 3 jours de délai [E5] | Collègue IA Courrier (`examples/service-public`) ; messagerie : #5 | 2, 11 |
| Comptes rendus de réunion | L'État a lancé Transcripts et le compte rendu de Visio [E1]. Au Royaume-Uni, environ une heure gagnée par heure de réunion [E6] | Rien ; Albert transcrit [E3] | 3 |
| Synthèse de textes longs | Jusqu'à 16 % de temps gagné [E1] | Texte seul ; collections Albert : #11 | 1, 12 |
| Recherche juridique | Temps divisé par deux à une direction juridique ministérielle [E5] | Rien | 17, 6 |
| Réponses fiables et sourcées | Premier frein cité [E7]. Albert France Services abandonné après des erreurs [E8] | Consigne de citer | 6 |
| Travailler à plusieurs | Projets individuels, partage demandé [E2] | Groupes | 4 |

Les contraintes du pilote sont surtout des forces d'Escouade :

- validation humaine avant toute action à effet de bord [E4] ;
- pas d'IA qui écrit seule à un usager [E9] ;
- trace de chaque décision [E9].

Une seule obligation est à surveiller : depuis le 2 août 2026, l'article 50 du règlement européen
sur l'IA impose d'informer qu'on parle à une IA [E10]. Elle compte dès qu'un collègue IA écrit hors
d'Escouade.

## 6. Les idées en détail

### Au cœur

#### 1. Lire Word, PowerPoint, Excel et PDF là où ils sont

- **Problème, pour qui.** Le consultant travaille en Word, PowerPoint et Excel. L'agent public reçoit
  des PDF. Le collègue IA n'en donne que le nom et le lien.
- **Dans la journée.** « Compare la proposition v3 au cahier des charges » reçoit une réponse, et plus
  « colle-moi le texte ».
- **Sur quoi bâtir.**
  - `isTextual` (`server/src/plugins/google-drive-rest.ts:228`), appelé par `read_file`
    (`microsoft-graph.ts:996`) ;
  - les types de pièces jointes (`shared/attachments.ts:116-128`) ;
  - l'extraction PDF de #40.
- **Effort.** M : une même extraction pour le fichier, la pièce jointe de mail et la pièce jointe de
  message.
- **Risques.** Rien ne sort du déploiement. Les fichiers reçus peuvent être hostiles (bombes d'archive,
  XML piégé) : plafonner taille et durée. Lire davantage, c'est lire plus d'injections : #48. Les
  permissions Graph actuelles suffisent.
- **Dépend de.** #40. L'idée prolonge la décision « PDF d'abord ».
- **Mesure.** Les `read_file` refusés pour leur format, comptés au registre, tombent près de zéro.

#### 2. Carte de validation qu'on corrige avant d'accepter

- **Problème, pour qui.** Une invitation avec un mauvais invité, une ligne Notion fausse : l'agent ne
  peut que refuser, puis tout réexpliquer.
- **Dans la journée.** Il retire l'invité, corrige l'heure, clique « Autoriser une fois ». Le collègue
  IA exécute ce qui a été validé.
- **Sur quoi bâtir.**
  - `decideAction` (`server/src/approvals/policy.ts:940`) ;
  - la route de décision (`approvals/routes.ts:217-228`) ;
  - la carte `app/src/components/approvals/inline-approval.tsx`.
- **Effort.** M. Les arguments corrigés repassent par toute la décision et par le schéma de l'outil.
  Le registre garde la proposition et la version validée.
- **Risques.** Zone sensible. Une correction ne doit jamais élargir l'action, par exemple avec un
  destinataire extérieur. Proposition et décision forment la trace que demande l'État [E9].
- **Dépend de.** Rien.
- **Mesure.** Moins de cartes refusées puis redemandées pour la même action. Part des cartes
  corrigées.

#### 3. Compte rendu tiré de l'enregistrement ou de la transcription

- **Problème, pour qui.** Le collègue IA Compte rendu attend des notes collées. C'est pourtant le
  besoin le plus partagé, au cabinet comme dans l'État.
- **Dans la journée.** Après une réunion Teams, le collègue IA lit la transcription. Il rend décisions,
  actions et points ouverts, et met le brouillon de diffusion dans Outlook.
- **Sur quoi bâtir.** La dictée (`server/src/dictation/provider.ts`), compatible
  `/audio/transcriptions` mais plafonnée à 120 s (`shared/dictation.ts:2`). Le connecteur Microsoft 365. `create_draft`.
- **Effort.** M. Deux voies : la transcription Teams (une permission Graph déléguée de plus), ou un
  fichier audio déposé et découpé.
- **Risques.** Le son ou le texte part chez le transcripteur : Mistral (adresse UE) pour l'instance,
  Albert pour l'administration [E3]. Il faut le consentement des participants et l'effacement du son
  après transcription, comme chez ChatGPT [O3]. La nouvelle permission demande le consentement d'un
  administrateur.
- **Dépend de.** Rouvre « Teams plus tard » et « voix et dictée coupées » (question 2).
- **Mesure.** Comptes rendus tirés d'une réunion par semaine, et délai jusqu'à leur diffusion,
  demandé aux Valuers.

#### 4. Espace de mission : personnes, collègues IA, consignes, mémoire

- **Problème, pour qui.** Une mission se mène à plusieurs. Chacun réexplique le contexte à son collègue
  IA, et ce que l'un apprend ne sert pas à l'autre. Les agents publics demandent aussi à partager
  [E2].
- **Dans la journée.** L'espace porte :
  - les consignes de la mission (client, périmètre, interdits) ;
  - ses membres et ses collègues IA ;
  - ses liens SharePoint et Notion ;
  - le point hebdomadaire.

  Un nouvel arrivant y lit l'historique.
- **Sur quoi bâtir.**
  - les conversations de groupe et l'ajout de personnes (`server/src/channels/group.ts:338-346`) ;
  - les routines qui publient dans une conversation ;
  - les règles de visibilité de la mémoire (`server/src/memory/store.ts:281-316`).
- **Effort.** L : une portée « espace » pour la mémoire et les consignes, une migration, des écrans.
- **Risques.** Le mélange des droits délégués. Un collègue IA qui lit la boîte de A ne doit pas la
  montrer à B. Règle proposée : dans un espace, il ne lit que les sources rattachées à l'espace. Citer
  une source personnelle devient une action « partager », soumise à carte. Une mission ne voit jamais
  une autre mission.
- **Dépend de.** #8 ; question 3.
- **Mesure.** Espaces où au moins deux personnes ont écrit dans la semaine.

#### 5. Livrable au gabarit (Word, PowerPoint)

- **Problème, pour qui.** Le collègue IA écrit du texte ; le consultant le recopie dans le gabarit du
  cabinet.
- **Dans la journée.** « Mets ce compte rendu au gabarit WeValue » : un `.docx` attend dans la
  conversation.
- **Sur quoi bâtir.** L'écriture de fichiers du poste (`server/src/computer/headless-tools.ts:229`). La
  route de téléchargement, sans bouton aujourd'hui (`server/src/computer/routes.ts:824`). Des gabarits
  rangés dans le paquet.
- **Effort.** L en tout.
  - Premier temps (M) : générer dans le poste, puis télécharger.
  - Ensuite : versions, commentaires, dépôt dans OneDrive.

  L'amont a fait ses « Artifacts » (v1.2.5), mais son code serveur est fermé [A1].
- **Risques.** Le premier temps ne demande aucune permission. Le dépôt dans OneDrive demande
  `Files.ReadWrite`, alors que la protection actuelle tient à l'absence d'outil d'écriture
  (question 4).
- **Dépend de.** Idée 1.
- **Mesure.** Fichiers téléchargés par semaine ; temps de mise en forme évité, demandé aux Valuers.

#### 6. Citations vérifiées par le serveur

- **Problème, pour qui.** La fiabilité est le premier frein des agents publics [E7]. Une source
  inventée coûte cher à un cabinet [B9]. La consigne de citer existe ; rien ne la contrôle.
- **Dans la journée.** Chaque affirmation tirée d'un mail, d'un document ou d'une page porte son lien
  et sa date. Une citation qu'aucune lecture du tour ne justifie est marquée « non vérifiée ».
- **Sur quoi bâtir.** `showQuote` (`app/src/components/gallery/quote.tsx:55`) ; les résultats d'outils
  du tour, que le serveur détient.
- **Effort.** M : un format de citation, un contrôle côté serveur, un affichage.
- **Risques.** Rien ne sort. Le contrôle prouve qu'une source a été lue, pas qu'elle dit ce qu'on lui
  fait dire.
- **Dépend de.** Rien ; vaut plus avec les idées 1 et 12.
- **Mesure.** Part des réponses appuyées sur un connecteur qui portent une citation vérifiée.

#### 7. Retour sur une réponse et mesures locales

- **Problème, pour qui.** Sans télémétrie, personne ne sait quel collègue IA sert ni lequel déçoit. Les
  gains déclarés ne valent pas une mesure [B10].
- **Dans la journée.** Un clic « utile » ou « à corriger » sous la réponse. L'administrateur voit, par
  collègue IA et par semaine, les retours, les cartes acceptées et refusées, et les routines en échec.
- **Sur quoi bâtir.** Le registre et ses filtres (`server/src/app.ts:1037`) ; les tables des routines et
  des validations ; l'apprentissage de #39, qui pourra lire ces retours.
- **Effort.** S : une table, un bouton, une page d'agrégats.
- **Risques.** Un commentaire peut contenir des données de client : il reste dans la base de
  l'instance. L'administrateur ne voit que des agrégats.
- **Dépend de.** Rien ; sert à mesurer toutes les autres idées.
- **Mesure.** Taux de réponses notées, puis part « utile » par collègue IA.

#### 8. Mémoire visible : ce qui a servi, ce qu'on corrige

- **Problème, pour qui.** La personne ne voit pas de quoi son collègue IA se souvient. Un souvenir faux
  se propage sans bruit.
- **Dans la journée.** Sous la réponse, « 2 souvenirs utilisés » : on les ouvre, on les corrige, on
  les supprime.
- **Sur quoi bâtir.** L'injection à chaque tour (`contextFor`, `server/src/memory/ingestion.ts:386`).
  `forget_personal_memory` (`memory/tools.ts:148`). La page `app/src/components/memory/`.
- **Effort.** S.
- **Risques.** Aucun nouveau flux. L'administrateur ne lit pas les souvenirs, comme chez Glean [G2].
- **Dépend de.** #8.
- **Mesure.** Souvenirs corrigés ou supprimés par mois.

#### 9. Registre d'engagements et relances

- **Problème, pour qui.** Les engagements pris en réunion ou par mail s'oublient.
- **Dans la journée.** Le compte rendu et le tri des mails versent dans un registre ce qui est promis,
  par qui et pour quand. Chaque matin, un check-in signale les échéances et prépare la relance en
  brouillon.
- **Sur quoi bâtir.**
  - les check-ins, qui lèvent un élément sourcé sans répéter un élément ouvert
    (`server/src/proactive/engine.ts:1-27`) ;
  - `schedule_follow_up` (`server/src/agents/wake-up.ts:334`) ;
  - `create_draft` ;
  - le collègue IA Suivi des relances.
- **Effort.** M : le registre (table ou base Notion), l'extraction, la routine.
- **Risques.** Le collègue IA lit des mails sans personne présente (`initiator_kind = routine`). Rien ne
  part : il ne prépare que des brouillons, et une règle peut refuser toute écriture à une routine.
- **Dépend de.** Idée 3 ; idée 4 pour un registre de mission.
- **Mesure.** Part des engagements clos à l'échéance.

#### 10. Points du jour et check-ins prêts à l'emploi

- **Problème, pour qui.** Routines et check-ins existent, mais chacun doit les inventer, et les
  check-ins sont coupés.
- **Dans la journée.** À la première connexion, la personne coche « point du matin » (mails, réunions,
  relances dues). Le point l'attend à 8 h 30.
- **Sur quoi bâtir.** Les routines. `OPENBOT_PROACTIVE_DEFAULTS` (`server/src/config.ts:1874-1877`). Un
  paquet capable de fournir des modèles de routine.
- **Effort.** S. Prévenir hors de l'app vient ensuite : Slack et Teams passent par OpenTag
  (`server/src/delivery/types.ts:7-8`), dont l'hébergement reste à vérifier ; Tchap passe par #10.
- **Risques.** Exécution sans surveillance, avec les seuls droits de la personne. Toujours activée par
  elle, jamais imposée.
- **Dépend de.** Rien.
- **Mesure.** Routines et check-ins actifs par personne après quatre semaines.

#### 11. Validation à deux niveaux

- **Problème, pour qui.** Dans une administration, un courrier à un usager passe par un chef de
  bureau. La carte ne connaît que la personne de la conversation.
- **Dans la journée.** L'agent valide le projet. La carte part chez son responsable, qui accepte,
  corrige ou renvoie. Sans réponse à l'échéance, rien ne part.
- **Sur quoi bâtir.** Les réglages imposés par l'administrateur (`docs/approvals.md`), `decideAction`,
  la carte corrigeable (idée 2). Microsoft arrête une tâche à l'échéance de la même façon [C3].
- **Effort.** L : routage, notification, échéance, double ligne au registre, migration.
- **Risques.** Zone sensible. Le second valideur ne reçoit jamais plus de droits que l'action.
- **Dépend de.** Idée 2 ; #5 ou #10 pour prévenir.
- **Mesure.** Délai médian des validations à deux niveaux.

#### 12. Recherche fédérée avec les droits de chacun

- **Problème, pour qui.** Le savoir du cabinet est éclaté entre SharePoint, Notion et Grist, et chaque
  source demande sa compétence.
- **Dans la journée.** « Qu'a-t-on déjà fait sur les achats publics ? » : une seule recherche
  interroge les sources de la personne et rend une liste dédoublonnée, citée.
- **Sur quoi bâtir.**
  - `search_files`, recherche Graph déléguée (`server/src/plugins/microsoft-graph.ts:197`) ;
  - la recherche Notion ;
  - pour l'administration, les collections Albert (#11) ;
  - la leçon de `knowledge.yaml`. Son ancien connecteur indexait un Drive avec un compte de service :
    chacun recevait les réponses du déploiement, pas les siennes. Il a été retiré
    (`server/src/tenant-package.ts:237-246`).
- **Effort.** M en interrogeant les sources au moment de la question. Un index local qui respecte les
  droits de chaque document serait un L à part.
- **Risques.** Aucune copie. Chaque source répond sous les droits de la personne.
- **Dépend de.** Idée 1 ; #11.
- **Mesure.** Part des recherches suivies de la lecture d'un document trouvé.

#### 13. Tâche de fond lancée sur un plan validé

- **Problème, pour qui.** Un travail long, comme synthétiser trente documents, encombre la
  conversation ou s'arrête à cinq sous-agents.
- **Dans la journée.** Le collègue IA propose un plan : étapes, sources, actions qui demanderont une
  carte. L'agent le valide une fois. La tâche tourne à part et revient avec son état dans « Besoin de
  vous ».
- **Sur quoi bâtir.** Les tâches, qui ne naissent aujourd'hui que d'un check-in
  (`server/src/tasks/runner.ts:15-27`). La file de travail. `run_subagent` (`shared/subagent.ts`).
- **Effort.** M.
- **Risques.** Valider le plan ne vaut pas valider les actions : chaque action sensible garde sa carte.
- **Dépend de.** Rien.
- **Mesure.** Part des tâches terminées plutôt qu'arrêtées.

### En périphérie

#### 14. Feuille de temps proposée

- **Problème, pour qui.** La saisie des temps se fait en retard, et le cabinet la relance déjà
  ailleurs.
- **Dans la journée.** Le vendredi, le collègue IA propose la semaine par mission, d'après l'agenda
  et les conversations. Le Valuer corrige.
- **Sur quoi bâtir.** `list_events`, les routines, Organisation de la semaine.
- **Effort.** S. Un connecteur vers l'outil de temps serait un M à part.
- **Risques.** Aucun nouveau flux tant que la personne saisit elle-même.
- **Dépend de.** Rien.
- **Mesure.** Part des feuilles de temps rendues à l'heure.

#### 15. Dossier d'appel d'offres ou d'instruction

- **Problème, pour qui.** Le consultant lit un dossier de consultation pour décider d'y aller ou
  non. L'agent public instruit un dossier de subvention.
- **Dans la journée.** Le collègue IA rend :
  - les critères, les pièces exigées et les risques ;
  - une trame, avec les références à citer.
- **Sur quoi bâtir.** Proposition commerciale sur l'instance ; Subventions dans
  `examples/service-public/agents.yaml`.
- **Effort.** S une fois les idées 1 et 12 faites : c'est un collègue IA du paquet.
- **Risques.** Ceux des idées 1 et 12.
- **Dépend de.** Idées 1 et 12.
- **Mesure.** Délai jusqu'à la décision d'y aller.

#### 16. Confidentialité par mission : où part le texte

- **Problème, pour qui.** Certaines missions interdisent de confier le dossier à un fournisseur de
  modèles. Le modèle se choisit aujourd'hui conversation par conversation.
- **Dans la journée.** La mission « sensible » n'utilise que le modèle local, ou Albert, et coupe le
  web. La personne n'a rien à régler.
- **Sur quoi bâtir.** Le modèle choisi par conversation (`server/src/channels/model-choice.ts`), la
  liste blanche des modèles (#22, #29), l'espace de mission.
- **Effort.** M.
- **Risques.** Un petit modèle local remplit mal les paramètres des outils
  (`docs/souverainete/plan-retrait-intelligence.md`) : le dire à la personne.
- **Dépend de.** Idée 4.
- **Mesure.** 100 % des conversations d'une mission sensible sur le modèle prévu, vérifié au registre.

#### 17. Recherche juridique et administrative sourcée

- **Problème, pour qui.** Les agents publics cherchent des textes ; une direction juridique a divisé
  ce temps par deux [E5].
- **Dans la journée.** « Quel délai pour répondre à cet usager ? » : la réponse cite l'article, sa
  version en vigueur et son lien.
- **Sur quoi bâtir.** Les serveurs MCP internes (`MCP_ALLOWED_HOSTS`), le serveur MCP expérimental de
  data.gouv.fr [E11], les citations de l'idée 6.
- **Effort.** M : un serveur MCP sur les API publiques des textes, hébergé dans le déploiement.
- **Risques.**
  - Sortie réseau vers des services de l'État, à nommer dans le dossier d'homologation.
  - Une aide à la décision d'éligibilité serait à haut risque au sens du règlement sur l'IA [E10].
- **Dépend de.** Idée 6.
- **Mesure.** Temps de recherche avant et après, demandé aux agents.

## 7. Top 5 recommandé

1. **Lire les documents de travail (idée 1).** Cinq des douze collègues IA de l'instance en dépendent :
   Relecture, Synthèse, Proposition, Préparation de rendez-vous, Tri des mails. L'effort est M, sans
   flux nouveau, dans le prolongement de #40. McKinsey a buté sur le même manque [B3].
2. **Carte corrigeable (idée 2).** La validation est ce qui distingue Escouade. Une carte qu'on ne peut
   que refuser fait recommencer le travail. Glean le fait depuis mai 2026 [G1], et l'État demande la
   trace de la proposition et de la décision [E9].
3. **Espace de mission (idée 4).** Consultants et agents publics travaillent à plusieurs [E2]. Escouade
   s'y distingue de l'assistant gratuit de l'État, qui reste individuel. L'effort est L : commencer par
   une mission pilote.
4. **Compte rendu tiré de la réunion (idée 3).** C'est le besoin le plus partagé des deux côtés
   [B5][E1][E6]. Le collègue IA existe, il lui manque la source. La question 2 se tranche d'abord.
5. **Retours et mesures locales (idée 7).** Sans télémétrie, c'est le seul moyen de savoir si le reste
   marche. L'effort est S, et l'instance s'ouvre maintenant. Le rapport d'inspection recommande de
   mesurer dès le départ [E5].

Juste derrière :

- les **citations vérifiées (idée 6)**, qui passeraient en tête si le pilote venait d'abord ;
- le **livrable au gabarit (idée 5)**, sans doute le plus gros gain pour un consultant, mais il
  suppose l'idée 1, et le code de l'amont est fermé.

## 8. Questions à trancher

1. **Pour qui d'abord ?** Pour les Valuers, sur l'instance en service, ou pour le pilote
   administration ? Pour le pilote, les idées 6, 11 et 17 montent.
2. **Comptes rendus.** Rouvre-t-on « Teams plus tard » et « voix et dictée coupées » ? Avec quel
   transcripteur ? Qui recueille le consentement des participants ?
3. **Droits dans un espace partagé.** Un collègue IA peut-il montrer aux autres membres ce qu'il a lu
   dans la boîte de la personne qui lui parle ? Si oui, est-ce une action « partager » soumise à
   carte ?
4. **Livrables.** Reste-t-on au téléchargement, ou demande-t-on `Files.ReadWrite` pour déposer dans
   OneDrive ?
5. **Automatismes existants.** Escouade reprend-il ce que le cabinet fait tourner ailleurs (veille des
   marchés, relances, suivi de production), ou reste-t-il à côté ?
6. **Code fermé de l'amont.** Réécrit-on les tâches de fond et les livrables versionnés, ou
   choisit-on des versions plus simples ?
7. **Face à l'État.** Pour le pilote, se place-t-on à côté de l'Assistant IA de l'État (travail
   d'équipe, actions validées, Tchap) plutôt qu'en concurrent de son chat ?
8. **Mesures.** Quelles trois mesures suit-on dès l'ouverture aux Valuers, et qui les lit ?
9. **Yacine.** Où s'insèrent ses idées dans cette liste ?

## Constats en passant

Hors du sujet, relevés en lisant le code :

- Les compétences documentaires du paquet `examples/service-public` n'appellent que des outils
  `google-drive/*` (`examples/service-public/skills.yaml:31-33`). Sur un déploiement Microsoft 365,
  « find-a-document » n'a aucun outil derrière lui.
- Sans ligne d'organisation, le réseau d'un poste est ouvert (`allow_all`,
  `server/src/computer/policy-network.ts:44`). #12 prévoit l'inverse par défaut.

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
- [D1] Dust, journal des versions (Teams 2026-04-13, Pods 2026-05-28) : https://docs.dust.tt/changelog
- [G1] Glean, notes de version de mai 2026 (2026-05-06) : https://docs.glean.com/release-notes/releases/2026-05-06-may-release
- [G2] Glean, mémoire et personnalisation (mise à jour 2026-12-01) : https://docs.glean.com/user-guide/assistant/memory-personalization
- [L1] LightOn, LightOn Core : https://www.lighton.ai/product/core
- [L2] ABC Bourse, « LightOn lance LightOn Suite » (2026-10-13) : https://www.abcbourse.com/marches/lighton-lance-lighton-suite-et-rend-lightonocr-3-disponible-en-api-managee-sur-s_704087
- [A1] OpenBot, CHANGELOG, versions 1.1.0 (2026-11-17) à 1.2.11 (2026-12-03) : https://github.com/CopilotKit/OpenBot/blob/v1.2.11/CHANGELOG.md

**État et administration**

- [E1] Banque des Territoires, « Avec le plan "Notre IA", l'État accélère » (2026-06-16) : https://www.banquedesterritoires.fr/avec-le-plan-notre-ia-letat-accelere-sur-le-deploiement-des-outils-et-la-gouvernance
- [E2] Acteurs publics, « L'État généralise son Assistant IA à tous les agents » (2026-06-16) : https://acteurspublics.fr/articles/letat-generalise-son-assistant-ia-a-tous-les-agents-dans-une-version-amelioree/
- [E3] DINUM, modèles d'Albert API : https://guides.ia.numerique.gouv.fr/albert-api/modeles/available-models.md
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
- [B7] Consultancy.uk, enquête PAC pour Unit4 (2026-06-03) : https://www.consultancy.uk/news/44370/operational-inefficiencies-and-legacy-it-slow-down-professional-services-firms
- [B8] emlyon, « Baromètre du conseil et IA 2026 » (2026-07-02) : https://em-lyon.com/fr/communiques/barometre-conseil
- [B9] Fortune, remboursement de Deloitte au gouvernement australien (2025-10-07) : https://fortune.com/2025/10/07/deloitte-ai-australia-government-report-hallucinations-technology-290000-refund/
- [B10] METR, étude sur des développeurs expérimentés (2025-07-10) : https://metr.org/blog/2025-07-10-early-2025-ai-experienced-os-dev-study/
