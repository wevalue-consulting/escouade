<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Étude : ce qu'on pourrait ajouter au cœur d'Escouade

> **Base de discussion pour Félix et Yacine, pas une décision.** Aucune idée ci-dessous n'est une
> issue : elle le devient une fois choisie. Code mesuré sur `origin/main` au commit `fd9a3b6`
> (2026-12-04) ; les numéros de ligne datent de ce commit. Sources externes consultées le 2026-12-04.
>
> Orientation donnée par Félix le 2026-12-04 : des fonctions utiles à un cabinet de conseil, qui
> restent conformes aux exigences du secteur public, où va le produit.

## En bref

Le code d'Escouade fait plus que ce que ses collègues IA utilisent : routines, objectifs, check-ins,
délégation, conversations de groupe, validation fine. Les collègues IA métier de l'instance WeValue
butent sur trois manques :

- ils ne lisent pas les documents de travail (Word, PowerPoint, Excel, PDF) ;
- ils ne produisent aucun livrable ;
- leur mémoire s'arrête à la personne, jamais à une mission ou une équipe.

En 2026, les outils comparables convergent sur six points :

- un espace partagé par mission ;
- une validation qu'on peut corriger ;
- le compte rendu tiré de la réunion ;
- le livrable bureautique ;
- la mémoire lisible ;
- des agents permanents qui travaillent en arrière-plan (Grok Bot, dots d'OpenAI).

Chaque fonction a deux voies. Pour le cabinet, c'est Microsoft 365 et Mistral. Pour une
administration, c'est La Suite, ProConnect et Albert.

L'étude propose 17 idées (13 au cœur, 4 en périphérie), un top 5 qui tient sur les deux voies, et
les questions à trancher.

## Comment lire

- **Cœur** : la conversation, la validation, la mémoire, les connecteurs, le travail programmé.
  **Périphérie** : un collègue IA de plus dans un paquet, ou un connecteur métier.
- **Effort**, d'après le code lu :
  - **S** : quelques jours ;
  - **M** : une à trois semaines ;
  - **L** : davantage, ou réécriture de ce que l'amont a fermé.

  **Zone sensible** renvoie à la liste de `CLAUDE.md`.
- **Mesure** : sans télémétrie, elle vient de ce que le déploiement enregistre (registre, cartes,
  routines) ou d'une question posée aux personnes.
- **Lecture** : jusqu'aux questions, une dizaine de minutes. Le détail vient ensuite, à consulter
  idée par idée.
- **Deux voies.** Le cabinet et l'administration ne peuvent pas brancher les mêmes fournisseurs :

  | | Cabinet | Administration |
  |---|---|---|
  | Identité | Entra ID, ou Keycloak | ProConnect, réservé aux agents publics [S5] |
  | Modèles | Mistral | Albert, qu'une entreprise ne peut pas utiliser pour son propre compte [S6] |
  | Documents | Microsoft 365, Notion | La Suite : Docs, Fichiers, Visio (section 5) |

- **Règle de classement.** Le top 5 ne retient que des idées utiles au cabinet qui ont aussi une
  voie publique : rien de nouveau ne sort du déploiement, et la trace va au registre.

## Tableau récapitulatif

| # | Idée | Cabinet | Voie publique | Place | Effort | Zone sensible | Dépend de |
|---|---|---|---|---|---|---|---|
| 1 | Lire Word, PowerPoint, Excel et PDF là où ils sont | Fort | Fichiers, Docs ; extraction locale | Cœur | M | non | #40, #7 |
| 2 | Carte de validation qu'on corrige avant d'accepter | Moyen | Sans flux nouveau ; trace au registre | Cœur | M | oui | — |
| 3 | Compte rendu tiré de la réunion | Fort | Visio écrit déjà le compte rendu dans Docs | Cœur | M | oui | décisions Teams et voix |
| 4 | Espace de mission : personnes, collègues IA, consignes, mémoire | Fort | Sans flux nouveau | Cœur | L | oui | #8 |
| 5 | Livrable au gabarit (Word, PowerPoint) | Fort | Téléchargement, ou export vers Docs | Cœur | L | selon l'option | 1, #7 |
| 6 | Citations vérifiées par le serveur | Moyen | Sans flux nouveau | Cœur | M | non | — |
| 7 | Retour sur une réponse et mesures locales | Exploitants | Sans flux nouveau | Cœur | S | oui (migration) | — |
| 8 | Mémoire visible et souvenirs confirmés | Moyen | Sans flux nouveau | Cœur | S | non | #8 |
| 9 | Registre d'engagements et relances | Fort | Grist ou Docs ; messagerie : #5 | Cœur | M | oui (migration) | 3 |
| 10 | Points du jour et check-ins prêts à l'emploi | Moyen | Sans flux nouveau ; Tchap : #10 | Cœur | S | non | — |
| 11 | Validation à deux niveaux | Faible | C'est un besoin de l'administration | Cœur | L | oui | 2 |
| 12 | Recherche fédérée avec les droits de chacun | Fort | Fichiers, Docs, collections Albert (#11) | Cœur | M | non | 1, #11 |
| 13 | Tâche de fond lancée sur un plan validé | Moyen | Sans flux nouveau | Cœur | M | non | — |
| 14 | Feuille de temps proposée | Moyen | Sans objet | Périphérie | S | non | — |
| 15 | Dossier d'appel d'offres ou d'instruction | Fort | Oui | Périphérie | S | non | 1, 12 |
| 16 | Confidentialité par mission : quel modèle lit quoi | Moyen | Albert ou modèle local | Périphérie | M | non | 4 |
| 17 | Recherche juridique et administrative sourcée | Faible | Flux nouveau vers des API de l'État | Périphérie | M | oui (sortie réseau) | 6 |

## Top 5 recommandé

Chaque idée retenue sert le cabinet et garde une voie publique, sans flux nouveau.

1. **Lire les documents de travail (idée 1).**
   - Cabinet : Word, PowerPoint et Excel dans SharePoint, OneDrive et les pièces jointes. Cinq des
     douze collègues IA de l'instance en dépendent : Relecture, Synthèse, Proposition, Préparation
     de rendez-vous, Tri des mails.
   - Voie publique : la même extraction, locale, sur Fichiers et Docs.
   - Effort M, dans le prolongement de #40. McKinsey a buté sur le même manque [B3].
2. **Compte rendu tiré de la réunion (idée 3).**
   - Cabinet : la transcription Teams donne décisions, actions et brouillon de diffusion. Le compte
     rendu revient des deux côtés : Transcripts et Visio dans l'État [E1], une heure gagnée par
     heure de réunion au Royaume-Uni [E6].
   - Voie publique : Visio écrit déjà le compte rendu dans Docs [S4]. Le collègue IA lit un
     document, aucun son ne sort.
   - La question 2 se tranche d'abord.
3. **Carte corrigeable (idée 2).**
   - Cabinet : on corrige l'invité ou la ligne Notion au lieu de refuser et de tout réexpliquer.
     Glean le fait depuis mai 2026 [G1].
   - Voie publique : la proposition et la version validée vont au registre. C'est la trace que
     recommande le guide de la DINUM [E9].
   - Effort M, zone sensible.
4. **Livrable au gabarit (idée 5).**
   - Cabinet : sans doute le plus gros gain d'un consultant.
   - Voie publique : téléchargement ou export vers Docs, sans permission nouvelle. L'amont a montré
     la forme avec ses Artifacts [A1].
   - Effort L, après l'idée 1. Commencer par le téléchargement.
5. **Espace de mission (idée 4).**
   - Cabinet : une mission, ses membres, ses collègues IA, ses consignes et sa mémoire.
   - Voie publique : le travail à plusieurs, que les agents demandent à l'Assistant de l'État [E2].
   - Dust et Grok Bot vont dans ce sens [D1][K3]. Effort L : commencer par une mission pilote.

**En parallèle, hors classement : les retours et mesures locales (idée 7).** Ce n'est pas une
fonction qu'un consultant utilise. C'est le seul moyen de savoir si les cinq autres marchent. Effort
S, à faire dès l'ouverture aux Valuers. Le rapport d'inspection recommande de mesurer dès la
conception [E5].

**Juste derrière :**

- les **citations vérifiées (idée 6)**, qui monteraient si le pilote passait avant ;
- la **recherche fédérée (idée 12)**, qui suppose l'idée 1.

**La Suite n'est pas classée** parce que #7 est en cours. C'est elle qui donne leur voie publique
aux idées 1, 3, 4, 5, 9 et 12.

## Questions à trancher

1. **Deux voies.** Livre-t-on chaque fonction sur les deux voies en même temps ? Ou d'abord pour le
   cabinet, construite pour que la voie publique suive ?
2. **Comptes rendus.** Rouvre-t-on « Teams plus tard » et « voix et dictée coupées » ? Pour le
   cabinet, transcription Teams ou fichier audio, et quel transcripteur ? Qui recueille le
   consentement des participants ?
3. **Droits dans un espace partagé.** Un collègue IA peut-il montrer aux autres membres ce qu'il a lu
   dans la boîte de la personne qui lui parle ? Si oui, est-ce une action « partager » soumise à
   carte ?
4. **Livrables.** Reste-t-on au téléchargement et à l'export vers Docs ? Ou demande-t-on
   `Files.ReadWrite` pour déposer dans OneDrive ?
5. **La Suite pour WeValue.** Le cabinet héberge-t-il Docs et Fichiers pour lui-même, avec Keycloak ou
   Entra ID et sans Albert ? Ou seulement une instance de test pour la voie publique ?
6. **Automatismes existants.** Escouade reprend-il ce que le cabinet fait tourner ailleurs (veille des
   marchés, relances, suivi de production), ou reste-t-il à côté ?
7. **Code fermé de l'amont.** Réécrit-on les tâches de fond et les Artifacts, ou choisit-on des
   versions plus simples ?
8. **Face à l'État.** L'Assistant s'oriente vers des fonctions agentiques [E1], et sa liaison aux
   autres outils de La Suite est prévue pour 2027 [S7]. Se place-t-on à côté de lui, avec le travail
   d'équipe, les actions validées et Tchap ? Ou s'y branche-t-on ?
9. **Mesures.** Quelles trois mesures suit-on dès l'ouverture aux Valuers, et qui les lit ?
10. **Yacine.** Où s'insèrent ses idées dans cette liste ?

Le détail suit : l'existant (1), les chantiers en cours (2), les idées de Yacine (3), les autres
outils (4), La Suite (5), les besoins (6), puis chaque idée (7).

## 1. Ce qu'Escouade fait aujourd'hui, mesuré dans le code

| Capacité | Où | Limite au 2026-12-04 |
|---|---|---|
| Consignes : identité, rôle, consignes de la personne, règles communes | `server/src/copilot.ts:797-862`, `shared/bot-prompt.ts:539` | Les consignes personnelles ne vont qu'aux collègues IA intégrés (`copilot.ts:1032`) |
| Validation : catégories, règles, revue par le modèle, vigilance renforcée | `server/src/approvals/policy.ts:934-1144` | On accepte ou on refuse en bloc : la route ne prend que la décision (`approvals/routes.ts:217-228`) |
| Microsoft 365 au compte de la personne, 9 outils, sans `Mail.Send` | `server/src/plugins/microsoft-graph.ts:60-224`, `plugins/catalogue.ts:613-637` | Texte seul (`server/src/plugins/google-drive-rest.ts:228`). Ni pièces jointes, ni écriture de fichier, ni Teams |
| Notion au compte de la personne, par le MCP de Notion | `catalogue.ts:486-503` | Un outil inconnu compte comme une écriture (`catalogue.ts:525-533`) |
| Serveurs MCP internes (Grist en test) | `catalogue.ts:1033-1040`, `docker/mcp/` | Ajout par adresse, hors catalogue |
| Pièces jointes d'un message | `shared/attachments.ts:116-128` | Images et texte ; PDF en cours (#40) |
| Fichiers produits par le collègue IA | `server/src/computer/headless-tools.ts:229` | L'outil d'écriture n'écrit que du texte. Le téléchargement (`computer/routes.ts:824`) n'a pas de bouton |
| Réponses dessinées : tableau, graphiques, formulaire | `app/src/components/gallery/table.tsx:248`, `form.tsx:442` | Interfaces générées coupées (`server/src/sovereign-defaults.ts:33`) |
| Mémoire personnelle : rappeler, retenir, observer, oublier | `server/src/memory/tools.ts:123-148` | Rappel par sous-chaîne (`memory/store.ts:329`). Extension vectorielle retirée (`server/drizzle/0010_drop_the_document_index.sql:26`) : c'est #8 |
| Apprentissage | `server/src/learning/disabled.ts:13-40` | Coupé ; réécriture en cours (#39) |
| Routines : plancher de 15 min, 20 actives par personne | `server/src/routines/schedule.ts:4`, `routines/store.ts:76` | Un paquet ne peut pas en fournir (`docs/routines.md`) |
| Relances que le collègue IA se programme, de 1 min à 7 jours | `server/src/agents/wake-up.ts:33-38` | 5 en attente et 20 par jour, par collègue IA et par personne |
| Objectifs et déclencheurs | `server/src/responsibilities/chat-tools.ts:108`, `trigger-tools.ts:56` | Courriel entrant par Amazon SES seulement (`responsibilities/email.ts:1-18`) |
| Check-ins proactifs, en lecture seule | `server/src/proactive/engine.ts:1-27` | Pas activés d'office (`server/src/config.ts:1874-1877`) : le collègue IA les propose dans la conversation |
| Tâches nées d'un check-in, liste « Besoin de vous » | `server/src/tasks/runner.ts:15-27` | Pas de tâche lancée depuis une conversation |
| Délégation entre collègues IA, question à la personne, sous-agents | `server/src/agents/handoff-tool.ts:44`, `agents/escalation.ts:32`, `shared/subagent.ts:14` | Aucun lien par défaut ; 5 sous-agents par réponse |
| Conversations de groupe (2 à 20 collègues IA) | `server/src/channels/group.ts:997` | Une conversation à deux ne se partage pas |
| Livraison hors de l'app : Slack, Teams, SMS | `server/src/delivery/types.ts:7-9` | Ni courriel ni Tchap (#10) |
| Registre d'audit | `server/src/app.ts:1037-1041` | Lisible par les administrateurs seulement ; export : #12 |

**L'instance WeValue** fait travailler douze collègues IA sur ce socle :

- Assistant général, Rédaction et Veille ;
- Compte rendu, Préparation de rendez-vous, Relecture de livrable, Proposition commerciale, Synthèse
  de dossier, Organisation de la semaine, Tenue de base Notion, Tri des mails, Suivi des relances.

Tant que Word, PowerPoint et PDF ne se lisent pas, Relecture et Synthèse demandent le texte à la
personne.

## 2. Ce qui est déjà en chantier, et n'est donc pas proposé

Ces issues ouvertes sont des **dépendances**, jamais des idées :

| Issue | Sujet |
|---|---|
| #7 | La Suite (Docs, Fichiers), reprise le 2026-12-04 (section 5) |
| #8 | Mémoire locale, rappel vectoriel |
| #39 (PR #44), #32 | Apprentissage par personne ; Recorder |
| #40 | PDF joints aux messages, extraction locale, réutilisable pour `read_file` |
| #41, #48 | SearXNG pour Veille ; carte avant une lecture web qui suit un contenu tiers |
| #5, #10, #11 | Messagerie IMAP/SMTP, Tchap, collections Albert |
| #3, #4, #12 | DSFR, ProConnect, homologation (dont journal d'audit exportable) |
| #13, #54 | Conversations partagées entre réplicas ; liste des modèles |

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
- **Grist par MCP**, premier outil souverain branché, avec les serveurs MCP internes ouverts hôte par
  hôte ;
- **Docs de La Suite mis de côté** faute de serveur MCP officiel (#7, repris depuis).

Son « Reste à faire » : thème DSFR, ProConnect, messagerie de l'agent, appels sortants. Les appels
sortants sont faits (#6), le reste est en issues (#3, #4, #5). Il n'a rien laissé d'autre dans
l'organisation au 2026-12-04.

**À compléter par Yacine.** Cette section lui revient ; l'étude ne devine pas ses idées.

| Idée de Yacine | Pour qui | Ce que ça change | Rapprochement avec les idées 1 à 17 |
|---|---|---|---|
| | | | |

## 4. Ce que font les autres en 2026

| Outil | Le besoin réel qu'il sert | Ce qu'on en retient | Source |
|---|---|---|---|
| Vibe de Mistral (ex-Le Chat) | Un plan validé avant d'agir, des tâches programmées, une mémoire en pages qu'on corrige, des présentations | Plan validé (idée 13), mémoire lisible (idée 8) | [M1] 2026-05-28, [M2] 2026-09-22, [M3] 2026-12-03 |
| Microsoft Copilot | Actions dans Word, Excel et PowerPoint, avec un aperçu des changements encore limité | Pour l'agent qui manipule l'ordinateur, Microsoft prévient : la relecture humaine ne suffit pas comme seul garde-fou. Il arrête une tâche dont la validation expire | [C1] 2026-04-22, [C3] 2026-10-20 |
| ChatGPT Enterprise | Tâches programmées, aussi pour une équipe. Quatre niveaux de permission par application. Enregistrement de réunion | Routines d'équipe (idée 4), consentement (idée 3) | [O1], [O2], [O3] |
| dots d'OpenAI | Agents permanents, chacun avec son ordinateur dans le nuage. Règles « autoriser, demander, bloquer ». Recherche proactive en lecture seule. Agents spécialisés dont la DSI fournit l'identité | Consultant : veille et préparation de réunion sans risque d'action. Agent public : aucune résidence des données dans l'UE annoncée, et activé par défaut en entreprise depuis le 2026-11-18. Pour Escouade : les check-ins sont déjà en lecture seule ; l'identité de service fournie par la DSI vaut pour l'idée 11 | [P1] 2026-09-29, [P2], [P3] 2026-12-02 |
| Grok Bot de SpaceX Super Intelligence (ex-xAI) | Agents permanents par rôle, qui partagent un ordinateur dans le nuage rattaché au compte de la personne. Bot d'équipe qui partage fichiers, compétences et contexte, avec une mémoire par personne. Compétence tirée d'une tâche montrée dans le navigateur. Présence dans Slack, Teams et les visioconférences | Consultant : un bot par tâche (veille, relances, préparation de dossiers), présent en réunion. Agent public : inutilisable en l'état, hébergé aux États-Unis seulement. Pour Escouade : bot d'équipe (idée 4) ; demande de validation levée en arrière-plan qui expire au bout de 30 min, mail d'une routine laissé en brouillon (idées 9 et 11) ; tâche montrée (#32, #39) | [K1] 2026-11-11, [K2], [K3] 2026-09-28, [K4], [K5] |
| Dust | Un espace (« Pod ») par client ou mission, partagé entre personnes et agents. Transcriptions Teams | Espace de mission (idée 4), compte rendu (idée 3) | [D1] 2026-04-14, 2026-05-29 |
| Glean | Aperçu de l'écriture, champs modifiables, avant l'action. Mémoire qui montre ce qui a servi | Carte corrigeable (idée 2), mémoire visible (idée 8) | [G1] 2026-05-06, [G2] 2026-12-01 |
| LightOn Suite | Recherche qui cite document, section, page et date, sous les droits de l'annuaire | Citation précise (idée 6) | [L1], [L2] 2026-10-13 |
| Assistant IA de l'État | Assistant pour un peu plus d'un million d'agents. Projets individuels, dont les agents demandent le partage. Fonctions agentiques annoncées (MCP, appels d'outils), liaison aux autres outils de La Suite en 2027 | Ne pas concurrencer le chat individuel, gratuit. Occuper le travail à plusieurs et les actions validées dans plusieurs outils | [E1], [E2] 2026-06-16, [S7] |
| OpenBot, l'amont | Lecture de Word, Excel et PowerPoint (v1.1.1). Travail qui continue page fermée (v1.2.2). Livrables versionnés exportés en Office, les « Artifacts » (v1.2.5). Souvenir confirmé avant usage (v1.2.10). Sous-agent sur un autre modèle (v1.2.11) | Repris dans les idées 1, 5, 8, 13 et 16. Serveur fermé depuis v1.1.0 : tout est à réécrire (`docs/securite/amont-apres-v1.0.3.md`). Aucune feuille de route publique au 2026-12-04 | [A1] 2026-11-17 à 2026-12-04 |

**« OpenAI dot » est dots**, nom exact, lancé le 2026-09-29. Trois candidats sont écartés :

- l'application Dot de New Computer, fermée en 2025 ;
- l'appareil d'OpenAI conçu avec Jony Ive, sans nom annoncé ;
- ChatGPT Pulse, qui porte un autre nom.

**L'amont, au-delà des idées** [A1] :

- **Pas encore pris par Escouade** :
  - l'API v2 et les clés d'API ;
  - la recherche dans tout l'historique ;
  - les réglages changés par la conversation ;
  - la suppression de son compte en libre-service ;
  - les notifications push du navigateur, qui passent par les services des navigateurs.
- **Laissés de côté parce qu'ils sortent du déploiement** : la recherche web par des fournisseurs
  extérieurs, les images générées.
- **Écartées** : les organisations multiples, une instance servant un seul client.

**Ce qu'Escouade fait déjà mieux.**

- Elle s'héberge dans le déploiement. Grok Bot et dots tournent dans un nuage que le client ne
  choisit pas.
- La validation est imposée par la passerelle, pas laissée au modèle, et le refus est le défaut.
- Les connecteurs sont délégués et n'envoient aucun mail.
- Le registre dit sous quelle autorité chaque action a eu lieu.

Pour une administration, cela suit la note du CERT-FR sur les agents IA [E4] : validation humaine
avant toute action à effet de bord, moindre privilège, exécution isolée.

## 5. La Suite numérique : la voie publique

**Ce qui existe.** La Suite de la DINUM réunit plusieurs briques :

- Docs ;
- Fichiers, sorti de bêta le 2026-11-18 [S8] ;
- Visio ;
- Tchap et Grist ;
- l'Assistant ;
- Transcripts.

Docs, Fichiers, Visio et l'Assistant sont sous licence MIT et s'auto-hébergent (`suitenumerique/*`).
En production, Docs et Fichiers ne sont pris en charge qu'en Kubernetes ; Visio accepte aussi Docker
Compose.

Les instances de la DINUM sont réservées aux agents de l'État, et à leurs partenaires pour une mission
de service public. Toute autre organisation peut héberger sa propre instance [S1]. Les petites
collectivités ont La Suite territoriale de l'ANCT [S12].

| Brique | Ce qu'un tiers peut faire | IA déjà présente |
|---|---|---|
| Docs | API externe `/external_api/v1.0/` : lister, lire la fiche, créer, sous-pages. D'autres actions s'ouvrent par configuration [S2] | Assistant d'écriture dans le document |
| Fichiers | API externe : créer, déposer, lister. Déplacer, chercher et partager s'ouvrent par configuration [S3] | — |
| Visio | API des salles seulement | Transcription et compte rendu, écrits comme documents Docs, en bêta [S4] |
| Assistant | — | Crée des documents Docs au nom de l'agent, avec son jeton ProConnect [S11]. Liaison aux autres outils de La Suite prévue en 2027 [S7] |

**L'accès passe par le jeton de la personne.** Un tiers présente le jeton OIDC de la personne et agit
en son nom. L'exploitant de l'instance doit accepter ce client (`OIDC_RS_ALLOWED_AUDIENCES`) [S2].

**Pas de MCP officiel.** Les serveurs MCP pour Docs sont communautaires. L'un se connecte avec un
cookie de session copié, et son client temps réel date d'avant Docs v6.0.0 (2026-10-05), qui a changé
de serveur temps réel [S9][S10].

**Pourquoi #7 avait été mise de côté.** Trois raisons :

- pas de MCP officiel ;
- une instance de test lourde (fournisseur d'identité, stockage S3, serveur temps réel) ;
- Grist passait d'abord.

Elle a été reprise le 2026-12-04, à la demande de Félix. Le choix entre un serveur MCP et un
connecteur par compte dans le serveur, comme Microsoft 365, se fait dans #7. L'étude n'écrit pas de
code ; elle situe La Suite.

**Deux voies.**

- **Cabinet.** ProConnect n'authentifie pas les salariés d'une entreprise privée [S5]. Albert ne sert
  pas une entreprise pour son propre compte [S6]. Pour se servir de Docs et Fichiers, WeValue les
  hébergerait donc elle-même, avec Keycloak ou Entra ID, et Mistral comme modèle.
- **Administration.** Son instance existe. L'exploitant enregistre le client Escouade, et l'éditeur
  peut déposer la demande ProConnect au nom de l'administration [S5].

**Ce qu'un collègue IA y ferait :**

- rédiger un livrable dans Docs (idée 5) ;
- lire le compte rendu qu'a écrit Visio et en tirer les décisions et les actions (idées 3 et 9) ;
- lire et ranger les pièces d'une mission dans Fichiers (idées 1, 4, 12).

Chaque écriture passe par la carte de validation, puisque le jeton porte tous les droits de la
personne [S3].

L'Assistant de l'État s'oriente vers des fonctions agentiques [E1], mais ne se reliera aux autres
outils de La Suite qu'en 2027 [S7]. Escouade y garde une place : des actions validées par la
passerelle dans plusieurs outils, à plusieurs.

## 6. Les besoins, croisés avec l'existant

### Un cabinet de conseil

| Besoin | Ce qui l'atteste | Ce qui existe | Idées |
|---|---|---|---|
| Retrouver le savoir : mission passée, référence, CV | Environ 25 % du temps passé à chercher [B1]. McKinsey annonce jusqu'à 30 % gagnés sur la recherche et la synthèse avec Lilli, qui ne lisait pas les PowerPoint au départ [B2][B3] | Synthèse de dossier, recherche Microsoft 365 et Notion, en texte seul | 1, 12, 4 |
| Propositions et appels d'offres | 33 heures en moyenne par réponse [B4] | Proposition commerciale (trame) | 1, 5, 15 |
| Comptes rendus et relances | 117 mails et 153 messages Teams par jour en moyenne [B5] | Compte rendu (sur notes collées), Tri des mails, Suivi des relances | 3, 9 |
| Livrables | BCG a outillé la production de slides [B3] | Rédaction, Relecture de livrable | 1, 5 |
| Mission en équipe, dossiers séparés par client | Coutume de confidentialité du métier [B6] | Groupes, sans mémoire commune | 4, 16 |
| Temps passé | 28 % des répondants passent au moins 30 % de leur semaine en tâches administratives [B7] | Organisation de la semaine | 14 |
| Vérifier avant d'envoyer au client | 18 % seulement ont des règles communes de vérification [B8]. Des références inventées ont coûté un remboursement partiel à Deloitte [B9] | Consigne de citer ses sources | 6, 7 |

Hors d'Escouade, le cabinet fait déjà tourner :

- la veille des marchés publics ;
- des relances (pipe commercial, comptes rendus d'activité, encaissements) ;
- le suivi de production dans Grist.

### Une administration, pour le pilote

| Besoin | Ce qui l'atteste | Ce qui existe | Idées |
|---|---|---|---|
| Courriers et réponses aux usagers | Environ 12 % de temps gagné en rédaction [E1]. Avec une IA documentaire, Services publics + est passé de 19 à 3 jours de délai [E5] | Collègue IA Courrier (`examples/service-public`) ; messagerie : #5 | 2, 11 |
| Comptes rendus de réunion | Transcripts et le compte rendu de Visio sont disponibles [E1]. Au Royaume-Uni, une heure gagnée par heure de réunion dans les premiers tests [E6] | Rien ; Visio écrit le compte rendu dans Docs [S4] | 3 |
| Synthèse documentaire | Jusqu'à 16 % de temps gagné [E1] | Texte seul ; collections Albert : #11 | 1, 12 |
| Recherche documentaire juridique | Temps divisé par deux dans une direction juridique ministérielle [E5] | Rien | 17, 6 |
| Réponses fiables et sourcées | « Frein majeur » cité par les agents [E7]. Albert à France services n'est pas généralisé dans sa forme actuelle [E8] | Consigne de citer | 6 |
| Travailler à plusieurs | Projets individuels, partage demandé [E2] | Groupes | 4 |

Les contraintes du pilote sont surtout des forces d'Escouade :

- validation humaine avant toute action à effet de bord [E4] ;
- pas d'IA qui écrit seule à un usager ;
- trace d'une décision administrative importante prise avec l'aide de l'IA, que recommande le guide
  de la DINUM [E9].

Une obligation est à surveiller : depuis le 2 août 2026, l'article 50 du règlement européen sur l'IA
impose d'informer qu'on parle à une IA [E10]. Elle compte dès qu'un collègue IA écrit hors
d'Escouade.

## 7. Les idées en détail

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
  - l'extraction PDF de #40, prévue pour servir aussi `read_file`.

  L'amont lit les pièces jointes Office depuis v1.1.1 [A1].
- **Effort.** M. Le PDF est déjà dans #40 ; l'idée ajoute Word, PowerPoint, Excel et les pièces
  jointes de mail, puis Fichiers et Docs une fois #7 faite.
- **Risques.** Rien ne sort du déploiement. Les fichiers reçus peuvent être hostiles (bombes d'archive,
  XML piégé) : plafonner taille et durée. Lire davantage, c'est lire plus d'injections : #48.
- **Dépend de.** #40, #7. L'idée prolonge la décision « PDF d'abord ».
- **Mesure.** Les `read_file` refusés pour leur format, comptés au registre, tombent près de zéro.

#### 2. Carte de validation qu'on corrige avant d'accepter

- **Problème, pour qui.** Une invitation avec un mauvais invité, une ligne Notion fausse : l'agent ne
  peut que refuser, puis tout réexpliquer.
- **Dans la journée.** Il retire l'invité, corrige l'heure, clique « Autoriser une fois ». Le collègue
  IA exécute ce qui a été validé.
- **Sur quoi bâtir.**
  - `decideAction` (`server/src/approvals/policy.ts:947`) ;
  - la route de décision (`approvals/routes.ts:217-228`) ;
  - la carte `app/src/components/approvals/inline-approval.tsx`.
- **Effort.** M. Les arguments corrigés repassent par toute la décision et par le schéma de l'outil.
  Le registre garde la proposition et la version validée.
- **Risques.** Zone sensible. Une correction ne doit jamais élargir l'action, par exemple avec un
  destinataire extérieur.
- **Dépend de.** Rien.
- **Mesure.** Moins de cartes refusées puis redemandées pour la même action. Part des cartes
  corrigées.

#### 3. Compte rendu tiré de la réunion

- **Problème, pour qui.** Le collègue IA Compte rendu attend des notes collées. C'est pourtant un
  besoin commun au cabinet et à l'État.
- **Dans la journée.** Après la réunion, le collègue IA lit la transcription. Il rend les décisions, les
  actions et les points ouverts, et prépare le brouillon de diffusion.
- **Sur quoi bâtir.**
  - **Cabinet** : la transcription Teams, par une permission Graph déléguée de plus. Ou un fichier
    audio, avec la dictée (`server/src/dictation/provider.ts`, compatible `/audio/transcriptions`,
    plafonnée à 120 s par `shared/dictation.ts:2`). Puis `create_draft`.
  - **Administration** : Visio écrit déjà la transcription et le compte rendu comme documents Docs
    [S4]. Le collègue IA lit un document (#7) ; aucun son ne sort.
- **Effort.** M.
- **Risques.**
  - Par la voie audio, le son part chez le transcripteur.
  - Il faut le consentement des participants, et effacer le son après transcription, comme le fait
    ChatGPT [O3].
  - La permission Teams demande le consentement d'un administrateur.
- **Dépend de.** Rouvre « Teams plus tard » et « voix et dictée coupées » (question 2).
- **Mesure.** Comptes rendus tirés d'une réunion par semaine, et délai jusqu'à leur diffusion,
  demandé aux personnes.

#### 4. Espace de mission : personnes, collègues IA, consignes, mémoire

- **Problème, pour qui.** Une mission se mène à plusieurs. Chacun réexplique le contexte à son collègue
  IA, et ce que l'un apprend ne sert pas à l'autre. Les agents publics demandent aussi à partager
  [E2].
- **Dans la journée.** L'espace porte :
  - les consignes de la mission (client, périmètre, interdits) ;
  - ses membres et ses collègues IA ;
  - ses liens SharePoint, Notion ou Fichiers ;
  - le point hebdomadaire.

  Un nouvel arrivant y lit l'historique.
- **Sur quoi bâtir.**
  - les conversations de groupe et l'ajout de personnes (`server/src/channels/group.ts:338-346`) ;
  - les routines qui publient dans une conversation ;
  - les règles de visibilité de la mémoire (`server/src/memory/store.ts:281-316`).

  Les Pods de Dust et les bots d'équipe de Grok Bot vont dans ce sens [D1][K3].
- **Effort.** L : une portée « espace » pour la mémoire et les consignes, une migration, des écrans.
- **Risques.**
  - Le mélange des droits délégués : un collègue IA qui lit la boîte de A ne doit pas la montrer à
    B.
  - Règle proposée : dans un espace, il ne lit que les sources rattachées à l'espace. Citer une
    source personnelle devient une action « partager », soumise à carte.
  - Une mission ne voit jamais une autre mission.
- **Dépend de.** #8 ; question 3.
- **Mesure.** Espaces où au moins deux personnes ont écrit dans la semaine.

#### 5. Livrable au gabarit (Word, PowerPoint)

- **Problème, pour qui.** Le collègue IA écrit du texte ; le consultant le recopie dans le gabarit du
  cabinet.
- **Dans la journée.** « Mets ce compte rendu au gabarit WeValue » : un `.docx` attend dans la
  conversation.
- **Sur quoi bâtir.**
  - l'écriture de fichiers du poste (`server/src/computer/headless-tools.ts:229`) ;
  - la route de téléchargement (`server/src/computer/routes.ts:824`) ;
  - des gabarits rangés dans le paquet ;
  - les « Artifacts » de l'amont (v1.2.5), qui montrent la forme : versions, commentaires, export
    Office [A1].

  La partie app des Artifacts est publique. Le serveur est à réécrire, sans ce qui sort :
  - la compilation par le registre npm public ;
  - la purge Cloudflare ;
  - les liens publics.
- **Effort.** L en tout. Premier temps (M) : générer dans le poste, puis télécharger. Ensuite :
  versions, et dépôt dans OneDrive ou export vers Docs (#7).
- **Risques.**
  - Le téléchargement et l'export vers Docs ne demandent aucune permission Microsoft nouvelle.
  - Le dépôt dans OneDrive demande `Files.ReadWrite`, alors que la protection actuelle tient à
    l'absence d'outil d'écriture (question 4).
- **Dépend de.** Idée 1 ; #7 pour Docs.
- **Mesure.** Fichiers téléchargés par semaine ; temps de mise en forme évité, demandé aux personnes.

#### 6. Citations vérifiées par le serveur

- **Problème, pour qui.** La fiabilité est un frein majeur des agents publics [E7]. Une source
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
- **Sur quoi bâtir.** Le registre et ses filtres (`server/src/app.ts:1037`), et son export (#12). Les
  tables des routines et des validations. L'apprentissage de #39, qui pourra lire ces retours.
- **Effort.** S : une table, un bouton, une page d'agrégats.
- **Risques.** Un commentaire peut contenir des données de client : il reste dans la base de
  l'instance. L'administrateur ne voit que des agrégats.
- **Dépend de.** Rien ; sert à mesurer toutes les autres idées.
- **Mesure.** Taux de réponses notées, puis part « utile » par collègue IA.

#### 8. Mémoire visible et souvenirs confirmés

- **Problème, pour qui.** La personne ne voit pas de quoi son collègue IA se souvient. Un souvenir
  observé sert avant qu'elle l'ait relu : le rappel ne tient pas compte de l'état de relecture
  (`server/src/memory/store.ts:286-330`).
- **Dans la journée.**
  - Sous la réponse, « 2 souvenirs utilisés » : on les ouvre, on les corrige, on les supprime.
  - Un souvenir observé attend l'accord de la personne avant de servir. L'amont le fait depuis
    v1.2.10 [A1].
- **Sur quoi bâtir.**
  - l'injection à chaque tour (`contextFor`, `server/src/memory/ingestion.ts:386`) ;
  - `forget_personal_memory` (`memory/tools.ts:148`) ;
  - la page `app/src/components/memory/`.
- **Effort.** S.
- **Risques.** Aucun nouveau flux. L'administrateur ne lit pas les souvenirs, comme chez Glean [G2].
- **Dépend de.** #8.
- **Mesure.** Souvenirs confirmés, corrigés ou supprimés par mois.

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
  - le collègue IA Suivi des relances ;
  - Grist pour le registre.
- **Effort.** M : le registre, l'extraction, la routine.
- **Risques.** Le collègue IA lit des mails sans personne présente (`initiator_kind = routine`). Rien ne
  part : comme chez Grok Bot [K2], un mail écrit par une routine reste en brouillon.
- **Dépend de.** Idée 3 ; idée 4 pour un registre de mission.
- **Mesure.** Part des engagements clos à l'échéance.

#### 10. Points du jour et check-ins prêts à l'emploi

- **Problème, pour qui.** Routines et check-ins existent, mais chacun doit les inventer.
- **Dans la journée.** À la première connexion, la personne coche « point du matin » (mails, réunions,
  relances dues). Le point l'attend à 8 h 30.
- **Sur quoi bâtir.** Les routines. `OPENBOT_PROACTIVE_DEFAULTS` (`server/src/config.ts:1874-1877`). Un
  paquet capable de fournir des modèles de routine.
- **Effort.** S. Prévenir hors de l'app vient ensuite :
  - Slack et Teams passent par OpenTag (`server/src/delivery/types.ts:7-8`) ;
  - Tchap passe par #10.
- **Risques.** Exécution sans surveillance, avec les seuls droits de la personne. Toujours activée par
  elle, jamais imposée.
- **Dépend de.** Rien.
- **Mesure.** Routines et check-ins actifs par personne après quatre semaines.

#### 11. Validation à deux niveaux

- **Problème, pour qui.** Dans une administration, un courrier à un usager passe par un chef de
  bureau. La carte ne connaît que la personne de la conversation.
- **Dans la journée.** L'agent valide le projet, puis la carte part chez son responsable. Celui-ci
  accepte, corrige ou renvoie. Sans réponse à l'échéance, la demande expire et rien ne part, comme
  chez Microsoft et Grok Bot [C3][K2].
- **Sur quoi bâtir.**
  - les réglages imposés par l'administrateur (`docs/approvals.md`) ;
  - `decideAction` ;
  - la carte corrigeable (idée 2) ;
  - pour un collègue IA de service, une identité fournie par la DSI, comme les dots spécialisés [P1].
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
  - pour l'administration, la recherche de Fichiers si l'exploitant l'ouvre [S3], et les collections
    Albert (#11) ;
  - la leçon de `knowledge.yaml`, retiré (`server/src/tenant-package.ts:237-246`). Son connecteur
    indexait un Drive avec un compte de service : chacun recevait les réponses du déploiement, pas les
    siennes.
- **Effort.** M en interrogeant les sources au moment de la question. Un index local qui respecte les
  droits de chaque document serait un L à part.
- **Risques.** Aucune copie. Chaque source répond sous les droits de la personne.
- **Dépend de.** Idée 1 ; #11.
- **Mesure.** Part des recherches suivies de la lecture d'un document trouvé.

#### 13. Tâche de fond lancée sur un plan validé

- **Problème, pour qui.** Un travail long, comme synthétiser trente documents, encombre la
  conversation ou s'arrête à cinq sous-agents.
- **Dans la journée.** Le collègue IA propose un plan : étapes, sources, actions qui demanderont une
  carte. L'agent le valide une fois. La tâche tourne à part, continue page fermée, coche son plan, et
  revient dans « Besoin de vous ».
- **Sur quoi bâtir.**
  - les tâches, qui ne naissent aujourd'hui que d'un check-in (`server/src/tasks/runner.ts:15-27`) ;
  - la file de travail ;
  - `run_subagent` (`shared/subagent.ts`).

  L'amont a d'abord ouvert des fils de tâches (v1.1.0), puis les a coupés par défaut en v1.1.2. Il
  a ensuite fait continuer le travail page fermée (v1.2.2) et ajouté un plan à cocher (v1.2.8)
  [A1]. Ce sont ces deux-là à reprendre.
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

#### 16. Confidentialité par mission : quel modèle lit quoi

- **Problème, pour qui.** Certaines missions interdisent de confier le dossier à un fournisseur de
  modèles. Le modèle se choisit aujourd'hui conversation par conversation.
- **Dans la journée.** La mission « sensible » n'utilise que le modèle local ou Albert, et coupe le
  web. La personne n'a rien à régler.
- **Sur quoi bâtir.**
  - le modèle choisi par conversation (`server/src/channels/model-choice.ts`) ;
  - la liste blanche des modèles (#54) ;
  - l'espace de mission ;
  - le sous-agent sur un autre modèle de l'amont (v1.2.11), pour n'envoyer que la partie sensible au
    modèle local [A1].
- **Effort.** M.
- **Risques.** Un petit modèle local remplit mal les paramètres des outils
  (`docs/souverainete/plan-retrait-intelligence.md`) : le dire à la personne.
- **Dépend de.** Idée 4.
- **Mesure.** 100 % des conversations d'une mission sensible sur le modèle prévu, vérifié au registre.

#### 17. Recherche juridique et administrative sourcée

- **Problème, pour qui.** Les agents publics cherchent des textes. Une direction juridique
  ministérielle a divisé par deux son temps de recherche documentaire [E5].
- **Dans la journée.** « Quel délai pour répondre à cet usager ? » : la réponse cite l'article, sa
  version en vigueur et son lien.
- **Sur quoi bâtir.** Les serveurs MCP internes (`MCP_ALLOWED_HOSTS`), le serveur MCP de data.gouv.fr
  [E11], les citations de l'idée 6.
- **Effort.** M : un serveur MCP sur les API publiques des textes, hébergé dans le déploiement.
- **Risques.**
  - Sortie réseau vers des services de l'État, à nommer dans le dossier d'homologation.
  - Une aide à la décision d'éligibilité peut relever du haut risque au sens du règlement sur l'IA
    (annexe III) [E10].
- **Dépend de.** Idée 6.
- **Mesure.** Temps de recherche avant et après, demandé aux agents.

## Constats en passant

Hors du sujet, relevés en lisant le code :

- **Compétences documentaires du paquet `examples/service-public`.** Elles n'appellent que des outils
  `google-drive/*` (`examples/service-public/skills.yaml:31-33`). Sur un déploiement Microsoft 365,
  « find-a-document » n'a aucun outil derrière lui.
- **Réseau du poste.** Sans ligne d'organisation, il est ouvert (`allow_all`,
  `server/src/computer/policy-network.ts:44`). #12 prévoit l'inverse par défaut.
- **Souvenirs non relus.** Le rappel des souvenirs ne filtre pas sur leur état de relecture
  (`server/src/memory/store.ts:286-330`) : voir l'idée 8.
- **Commentaire faux sur les check-ins.** `server/src/memory/defaults.ts:135` les dit actifs sauf
  coupure. `server/src/config.ts:1874-1877` ne les active pourtant que sur
  `OPENBOT_PROACTIVE_DEFAULTS`.
- **Dates de l'amont.** `docs/securite/amont-apres-v1.0.3.md` date v1.2.1, v1.2.2 et v1.2.11 un jour
  plus tôt que les releases GitHub.

## Sources

Consultées le 2026-12-04. Date de publication entre parenthèses quand la page en donne une.

**Outils comparables**

- [M1] Mistral, « Vibe gets to work » (2026-05-28) : https://mistral.ai/news/vibe-agent/
- [M2] Mistral, « Agentic Knowledge Base » (2026-09-22) : https://docs.mistral.ai/resources/release-notes/2026-09-22-agentic-knowledge-base
- [M3] Mistral, index des notes de version (Vibe Slides, 2026-12-03) : https://docs.mistral.ai/resources/release-notes.md
- [C1] Microsoft, « Copilot's agentic capabilities in Word, Excel and PowerPoint are generally available » (2026-04-22) : https://microsoft.com/en-us/microsoft-365/blog/2026/04/22/copilots-agentic-capabilities-in-word-excel-and-powerpoint-are-generally-available/
- [C3] Microsoft Learn, « Human supervision of computer use » (2026-10-20) : https://learn.microsoft.com/en-us/microsoft-copilot-studio/human-supervision-computer-use
- [O1] OpenAI, « ChatGPT Enterprise & Edu release notes » (entrées datées) : https://help.openai.com/en/articles/10128477-chatgpt-enterprise-edu-release-notes
- [O2] OpenAI, « Managing app permissions in ChatGPT » : https://help.openai.com/en/articles/20001495-managing-app-permissions-in-chatgpt
- [O3] OpenAI, « ChatGPT Record » : https://help.openai.com/en/articles/11487532-the-meetings-plugin-in-chatgpt
- [P1] OpenAI, « Introducing dots » (2026-09-29) : https://openai.com/index/introducing-dots/
- [P2] OpenAI, « Getting started with your dot » : https://help.openai.com/en/articles/20001530-getting-started-with-your-dot
- [P3] OpenAI, notes de version de ChatGPT (ouverture en Europe, 2026-12-02) : https://help.openai.com/en/articles/6825453-chatgpt-release-notes
- [K1] SpaceX Super Intelligence, « Grok Bot 1.0 » (2026-11-11) : https://grok.com/news/grok-bot-1-0
- [K2] Grok Bot, « Approvals, security and privacy » : https://docs.grok.com/grok-bot/approvals-security-and-privacy
- [K3] SpaceX Super Intelligence, « Team Bots » (2026-09-28) : https://grok.com/news/team-bots
- [K4] Grok Bot, FAQ (« Teach a task ») : https://docs.grok.com/grok-bot/faq
- [K5] Grok Bot, FAQ de sécurité (hébergement) : https://docs.grok.com/grok-bot/security-faq
- [D1] Dust, journal des versions (Teams 2026-04-14, Pods 2026-05-29) : https://docs.dust.tt/changelog
- [G1] Glean, notes de version de mai 2026 (2026-05-06) : https://docs.glean.com/release-notes/releases/2026-05-06-may-release
- [G2] Glean, mémoire et personnalisation (mise à jour 2026-12-01) : https://docs.glean.com/user-guide/assistant/memory-personalization
- [L1] LightOn, LightOn Core : https://www.lighton.ai/product/core
- [L2] ABC Bourse, « LightOn lance LightOn Suite » (2026-10-13) : https://www.abcbourse.com/marches/lighton-lance-lighton-suite-et-rend-lightonocr-3-disponible-en-api-managee-sur-s_704087
- [A1] OpenBot, releases v1.1.0 (2026-11-17) à v1.2.11 (2026-12-04) et CHANGELOG : https://github.com/CopilotKit/OpenBot/releases et https://github.com/CopilotKit/OpenBot/blob/v1.2.11/CHANGELOG.md

**La Suite numérique**

- [S1] DINUM, La Suite numérique, FAQ d'accès : https://lasuite.numerique.gouv.fr
- [S2] Docs, « Resource server » (2026-10-19) : https://github.com/suitenumerique/docs/blob/main/documentation/resource_server.md
- [S3] Fichiers, « Resource server » (2026-12-01) : https://github.com/suitenumerique/drive/blob/main/docs/resource_server.md
- [S4] Visio, configuration de la transcription (2026-11-25) : https://github.com/suitenumerique/meet/blob/main/docs/self-hosting/configuration/transcription.md
- [S5] ProConnect, éligibilité des fournisseurs de service : https://partenaires.proconnect.gouv.fr/docs/fournisseur-service/eligibilite_installation
- [S6] DINUM, « Entreprises : se connecter à Albert API » : https://guides.ia.numerique.gouv.fr/albert-api/guides/entreprises-se-connecter-a-albert-api
- [S7] DINUM, feuille de route de l'Assistant IA (mise à jour 2026-09-24) : https://guides.ia.numerique.gouv.fr/assistant-ia/pour-aller-plus-loin/feuille-de-route
- [S8] Clubic, « Fichiers, le Google Drive souverain de l'État, sort de bêta » (2026-11-18) : https://www.clubic.com/actualite-639859-fichiers-le-google-drive-souverain-de-l-etat-sort-de-beta-et-revendique-deja-150-000-utilisateurs.html
- [S9] Docs, CHANGELOG (v6.0.0, 2026-10-05) : https://github.com/suitenumerique/docs/blob/main/CHANGELOG.md
- [S10] Serveurs MCP communautaires pour Docs : https://github.com/CoopCodeCommun/lasuite-docs-mcp, https://github.com/nic01asFr/docs-mcp-server, https://github.com/JonasDoebertin/lasuite-docs-mcp
- [S11] Assistant IA (Conversations), interopérabilités (2026-11-17) : https://github.com/suitenumerique/conversations/blob/main/docs/interoperabilities.md
- [S12] ANCT, La Suite territoriale : https://suiteterritoriale.anct.gouv.fr/

**État et administration**

- [E1] Banque des Territoires, « Avec le plan "Notre IA", l'État accélère » (2026-06-16) : https://www.banquedesterritoires.fr/avec-le-plan-notre-ia-letat-accelere-sur-le-deploiement-des-outils-et-la-gouvernance
- [E2] Acteurs publics, « L'État généralise son Assistant IA à tous les agents » (2026-06-16) : https://acteurspublics.fr/articles/letat-generalise-son-assistant-ia-a-tous-les-agents-dans-une-version-amelioree/
- [E4] CERT-FR, CERTFR-2026-ACT-016 (2026-04-13) : https://cert.cyber.gouv.fr/actualite/CERTFR-2026-ACT-016/
- [E5] IGF, IGAS et IGA, « Le déploiement de l'IA dans les administrations publiques », synthèse (avril 2026) : https://www.igas.gouv.fr/sites/igas/files/2026-07/Rapport%20IGF-IGAS-IGA%20D%C3%A9ploiement%20IA%20dans%20AP%20%28synth%C3%A8se%20et%20recommandations%29_0.pdf
- [E6] GOV.UK, « AI experiments see Humphrey help townhalls cut costs » (2025-05-23) : https://www.gov.uk/government/news/ai-experiments-see-humphrey-help-townhalls-cut-costs-and-improve-services
- [E7] Acteurs publics, « Malgré son Assistant IA, l'État peine à détourner ses agents de ChatGPT » (2026-06-23) : https://acteurspublics.fr/articles/malgre-son-assistant-ia-l-etat-peine-pour-linstant-a-detourner-ses-agents-de-chatgpt/
- [E8] Weka, « Albert, l'outil d'IA générative expérimenté à France services, ne sera pas généralisé » (2026-01-12) : https://www.weka.fr/actualite/administration/article/albert-l-outil-d-ia-generative-experimente-a-france-services-ne-sera-pas-generalise-209194/
- [E9] DINUM, guide d'usage de l'IA pour les agents publics de l'État, partie 3 « Les 5 principes fondamentaux » : https://guides.ia.numerique.gouv.fr/guides/guide-dusage-de-lia-pour-les-agents-publics-de-letat/partie-3-les-5-principes-fondamentaux.md
- [E10] Règlement (UE) 2024/1689 sur l'intelligence artificielle : https://eur-lex.europa.eu/eli/reg/2024/1689/oj
- [E11] data.gouv.fr, « Expérimentation autour d'un serveur MCP pour data.gouv » (2026-02-25) : https://www.data.gouv.fr/posts/experimentation-autour-dun-serveur-mcp-pour-datagouv

**Besoins d'un cabinet de conseil**

- [B1] Atlassian, « State of Teams 2025 » (2025) : https://www.atlassian.com/blog/state-of-teams-2025
- [B2] McKinsey, « Rewiring the way McKinsey works with Lilli » : https://www.mckinsey.com/capabilities/tech-and-ai/how-we-help-clients/rewiring-the-way-mckinsey-works-with-lilli
- [B3] Business Insider, repris par AOL, sur les outils d'IA de McKinsey, BCG et Deloitte (2025-05-02) : https://www.aol.com/news/inside-ai-boom-thats-transforming-094401885.html
- [B4] Loopio, « RFP Trends Report 2026 » (2026-03-11 ; le chiffre est dans le rapport PDF, derrière un formulaire) : https://loopio.com/trends-report/
- [B5] Microsoft WorkLab, « Breaking down the infinite workday » (2025-06-17) : https://www.microsoft.com/en-us/worklab/work-trend-index/breaking-down-infinite-workday
- [B6] Consultor, « Confidentialité dans le conseil : enquête sur une coutume tenace » (2019-07-25) : https://www.consultor.fr/articles/confidentialite-dans-le-conseil-enquete-sur-une-coutume-tenace
- [B7] Consultancy.uk, enquête PAC pour Unit4 (2026-06-03) : https://www.consultancy.uk/news/44370/operational-inefficiencies-and-legacy-it-slow-down-professional-services-firms
- [B8] emlyon, « Baromètre du conseil et IA 2026 » (2026-07-02) : https://em-lyon.com/fr/communiques/barometre-conseil
- [B9] Fortune, remboursement de Deloitte au gouvernement australien (2025-10-07) : https://fortune.com/2025/10/07/deloitte-ai-australia-government-report-hallucinations-technology-290000-refund/
- [B10] METR, étude sur des développeurs expérimentés (2025-07-10) : https://metr.org/blog/2025-07-10-early-2025-ai-experienced-os-dev-study/
