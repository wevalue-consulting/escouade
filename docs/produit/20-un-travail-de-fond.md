<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 20 · Un travail de fond qui dure

Statut : proposée, **accord de Félix le 8 décembre 2026**. Écrite le 8 décembre 2026
([#726](https://github.com/wevalue-consulting/escouade/issues/726)), après l'analyse des deux
produits dont OpenBot reprenait les fonctions, Grok Bot et Dots, puis relue le même jour par un
agent qui ne l'avait pas écrite, et corrigée. Yacine, mainteneur, a retenu cette spec le 8 décembre
2026. **Avec l'accord de Félix le 8 décembre 2026** : la règle est de décider à deux. Palier
proposé : B, parce qu'elle rend possibles des cas d'usage de l'agent du client (#576 à #579). Étape
proposée : pilote administration. Lot : hors lot. Les références au code sont relues sur `main` au
commit `12d535a`.

Un **travail de fond** est un travail qu'une personne confie à un collègue IA et qui dure plus
qu'une exécution. Il avance sans elle, tour après tour, dans une conversation à part. Entre deux
tours, il garde un **point de reprise** : ce qui est fait, ce qui reste, ce qui est déjà produit.
Ces deux mots sont proposés ; le glossaire de l'interface les reçoit avec l'issue 2. « Tâche » est
écarté : le mot désigne déjà la tâche programmée (glossaire) et la tâche confiée
(`server/src/tasks/`, spec 15).

La spec 21 ([#727](https://github.com/wevalue-consulting/escouade/issues/727)), qui prévient hors de
l'onglet, aide un travail de fond mais ne le bloque pas : sans elle, la page d'Escouade montre où il
en est.

## Pourquoi

Les cas d'usage des agents demandent de lire beaucoup avant d'écrire :
- une synthèse sourcée à partir des documents d'un service (#576) ;
- un projet de délibération à partir des pièces d'un dossier (#577) ;
- une note mensuelle d'écarts sur l'exécution du budget (#578) ;
- la note de présentation du budget et le rapport d'orientation (#579).

Un seul document tient souvent dans une exécution : #576 marche déjà pour un PDF ou un texte. Un
dossier de plusieurs pièces, non. Chaque pièce lue dans Fichiers, OneDrive ou SharePoint est un
appel d'outil : environ 19 000 caractères pour un PDF ou un classeur, en une lecture, et environ
20 000 caractères par lecture pour un fichier texte, avec reprise à la ligne suivante
(`docs/guide/agents.md:451-462`). Vingt pièces font au moins vingt appels. Les limites par document
restent celles de ce tableau : cette spec ne les change pas.

Aujourd'hui, une exécution s'arrête vite :
- **En conversation**, une exécution a 8 pas (`server/src/copilot.ts:1013`), et 2 de plus quand les
  outils du collègue IA passent par la recherche d'outils (`:843-847`, `:992-994`, `:1016`). Au
  dernier pas, le modèle n'a plus d'outil et répond avec ce qu'il a
  (`toolkit/src/copilotkit/last-step.ts:150-157`). La personne écrit « continue », et ainsi de
  suite : elle reste devant l'écran.
- **Sans personne devant**, une exécution répond au pas `min(48, 24 + 4 × parties)`, les parties
  étant celles d'une tâche programmée : au 24e pas sans parties, 48 pas au plus, 50 avec la
  recherche d'outils (`last-step.ts:77-85`, `:147-148`). Elle dure 5 minutes au plus
  (`toolkit/src/limits.ts:10`).

Personne ne voit où en est le travail. Un redémarrage du serveur le coupe. Le guide de l'agent ne
dit pas ces limites.

Les deux produits de référence vont plus loin :
- chez Grok Bot, le collègue continue quand les appareils de la personne sont éteints
  ([FAQ](https://docs.grok.com/grok-bot/faq), consultée le 8 décembre 2026) ;
- chez Dots, le collègue répartit le travail entre plusieurs exécutions en parallèle
  ([tâches et mémoire](https://learn.chatgpt.com/docs/dots/tasks-and-memory), consultée le
  8 décembre 2026) ;
- chez Dots, un écran montre la progression de chaque tâche et ce qu'elle attend
  ([contrôles](https://learn.chatgpt.com/docs/dots/controls), consultée le 8 décembre 2026).

On égale la fonction, pas l'apparence.

**Ce qu'il faut à un cas d'usage n'a pas été mesuré.** La première issue le mesure, avant de fixer
les plafonds.

## Objectifs et non-objectifs

Objectifs :

- La personne confie un travail long à un collègue IA depuis la conversation, et s'en va. Le travail
  avance sans elle, tour après tour, dans une conversation à part. Elle continue de parler au
  collègue IA dans la sienne.
- Le travail survit à un redémarrage. Il ne refait jamais en aveugle une écriture qui a pu être
  faite, et ne perd pas ce qui est acquis.
- La personne voit où il en est : son état, l'étape, le nombre de tours, les jetons, les résultats
  partiels. Elle peut l'arrêter à tout moment.
- Chaque tour passe par ce que passe aujourd'hui un tour sans navigateur : la porte d'admission, le
  budget de jetons (#69), la pause. Il relit le service de la personne (spec 17) et s'arrête si
  elle est écartée.
- Chaque travail a un plafond de tours, de jetons et de durée, et s'arrête proprement quand il
  l'atteint.
- Un contenu extérieur lu avant le lancement ou à un tour garde son effet sur les validations
  jusqu'à la fin du travail, quelle que soit la façon dont le tour finit.

Non-objectifs :

- **Pas d'exécution plus longue.** Une exécution reste bornée, en pas et en durée. Un travail est
  fait de tours bornés (« Autres voies écartées »).
- **Pas de travail lancé par le collègue IA seul.** Il le propose ; le serveur ne le crée que sur le
  geste de la personne. Un lancement par une tâche programmée ou un déclencheur
  ([spec 19, #725](https://github.com/wevalue-consulting/escouade/issues/725)) vient plus tard.
- **Pas d'exécutions en parallèle pour un même travail**, ni de sous-agents en parallèle, en v1 de
  la fonction (question 12).
- **Pas de nouvelle sorte de règle d'action pour la personne.** Ses règles ne changent pas. La
  conversation d'un travail a un mode de la porte des validations, proche de celui de la tâche
  confiée : chaque écriture demande, les lectures suivent les règles de la personne (question 14).
- **Pas de nouveau moteur.** Le travail passe par la file de travail qui existe
  (`server/src/work/queue.ts`), comme la tâche confiée.

## Ce qui existe déjà

### Les limites d'une exécution

- **Ce que l'exécution sait de qui la regarde.** Elle le tire de son initiateur
  (`server/src/agents/run-mode.ts:17-33`) : une tâche programmée, un objectif ou un point de suivi
  tournent sans personne devant ; un relais et une consultation tournent comme la demande qui les a
  lancés (`:26-29`).
- **En conversation**, 8 pas par exécution, et 2 de plus pour la recherche d'outils
  (`server/src/copilot.ts:843-847`, `:992-994`, `:1013`, `:1016`). Une exécution lancée depuis le
  navigateur n'a pas d'échéance (`toolkit/src/limits.ts:13-15`).
- **Sans personne devant**, réponse au pas `min(48, 24 + 4 × parties)`
  (`toolkit/src/copilotkit/last-step.ts:77-85`, `:147-148`).
- **Une exécution sans navigateur** dure 5 minutes au plus (`toolkit/src/limits.ts:10`), 3 minutes
  pour un point de suivi (`server/src/index.ts:2813`). Une consultation dure 4 minutes
  (`toolkit/src/limits.ts:17`).
- **Le dernier pas** n'a aucun outil (`toolChoice: { type: "none" }`) et reçoit une consigne
  d'une ligne, `LAST_STEP_NOTICE` (`toolkit/src/copilotkit/last-step.ts:150-157`, texte dans
  `shared/run-notices.ts:17-18`). Le collègue IA ne
  peut donc, à ce pas, ni montrer une carte ni écrire quoi que ce soit par un outil.

### Ce qui revient déjà plus tard

- **Les relances.** Le collègue IA se programme lui-même une exécution de plus avec
  `schedule_follow_up` (`server/src/agents/wake-up.ts:341`) :
  - une seule fois, entre 1 minute et 7 jours plus tard ;
  - 5 en attente au plus, et 20 par jour, par collègue IA et par personne (`:32-38`).

  À l'écran, c'est une « Relance » (`app/src/components/bot-profile/activity.tsx:71`). Elle tourne
  comme une tâche programmée (`wake-up.ts:482-485`), dans la conversation de la personne. Une suite
  de relances est la seule façon de faire durer un travail aujourd'hui, mais :
  - elle n'a ni plan, ni point de reprise, ni plafond d'ensemble ;
  - le collègue IA la décide seul ;
  - le guide de l'agent n'en parle pas.
- **La tâche confiée** (`server/src/tasks/`). La personne démarre ce qu'un point de suivi a trouvé.
  - Elle a sa propre conversation, jamais celle où la personne parle au collègue IA
    (`server/src/tasks/runner.ts:19-29`). La spec 15 la garde hors du sujet en cours (question 8,
    #505).
  - Son exécution est un élément de la file, pris avec un bail de 3 minutes (`runner.ts:31-36`).
    Elle tourne au nom de la personne (`server/src/tasks/turn.ts:120`) : 8 pas et 5 minutes.
  - **Tout appel demande, lectures comprises**, quels que soient les réglages et les règles de la
    personne, sauf une lecture revue d'une application qu'elle a connectée avec son propre compte.
    Une page web, une recherche ou une lecture avec la clé de l'instance (Grist, une collection
    Albert) demandent donc aussi (`server/src/approvals/service.ts:481-497`, décision forcée à
    `:583-594`). Le magasin des validations reconnaît la conversation d'une tâche confiée
    (`turn.ts:62-70`, `asksEveryChange`, `server/src/approvals/store.ts:428-433`,
    `server/src/index.ts:2290-2292`).
  - Son état se lit dans la file et dans les validations, sans être recopié
    (`server/src/tasks/state.ts:17-33`, `:46-57`). À l'écran : « En cours », « Attend votre
    réponse », « À relire », « Échec », « Terminée » (`app/src/lib/tasks/queries.ts:91-97`).

  C'est le patron le plus proche d'un travail de fond, mais d'une seule exécution.

### Reprise et redémarrage

- **La file de travail.** Plusieurs processus se partagent les éléments sans coordinateur, avec un
  bail que le propriétaire renouvelle, aux heures de la base (`server/src/work/queue.ts:1-15`). Une
  prise dont le propriétaire tenait encore l'élément quand son bail a passé porte `cutOff` : le
  travail a pu commencer, et agir (`:79-85`).
- **La tâche confiée rejoue une exécution coupée.** Son exécution tourne deux fois au plus : une
  fois, puis une seconde si la première a levé une erreur ou a été coupée par un redémarrage
  (`TASK_RUNS = 2`, `server/src/tasks/state.ts:25-28`, `:38-43`, `runner.ts:292-300`). Seule une
  exécution **arrêtée**, par la personne ou par son délai, n'est pas relancée
  (`server/src/tasks/turn.ts:138-141`, #603).
- **La reprise d'une validation ne rejoue pas.** Coupée par un redémarrage, elle n'est pas
  reprise. Le collègue IA demande à la personne de vérifier ce qui a déjà été fait avant de renvoyer
  sa réponse (`server/src/approvals/person-response-sweep.ts:50-60`, #435).
- **Le registre ne dit pas ce qui a été fait en détail.** Une ligne `mcp.call_succeeded` garde
  l'outil, la décision et, quand le transport les donne, des identifiants. Elle ne garde ni les
  arguments ni le résultat (`server/src/plugins/plugin-store/calls.ts:646-680`, `:1350-1385`). La
  spec 17 (§9, #631) veut encore moins de texte au registre. Une action de l'ordinateur a sa
  ligne, qui nomme l'action et l'initiateur (`computer.action_allowed`, `server/src/audit.ts:493`,
  `server/src/computer/gateway.ts:1862-1876`).
- **La carte d'un envoi par l'ordinateur ne montre pas toujours ce qui part.** Un clic, une touche
  ou une saisie de l'ordinateur passe la porte comme une écriture (`approvalEffectOf`,
  `server/src/computer/gateway.ts:861-866`, `:1798-1806`). Mais #721, ouverte, relève deux envois
  dont la carte ne montre pas le texte déjà tapé dans le champ : la touche Entrée à part, et le
  clic sur un bouton d'envoi. Le refus d'un envoi qui cache un secret (#482) ne les voit pas non
  plus. Son troisième cas, la route directe du navigateur (`/api/computers/:botId/type`), ne sert
  pas à un travail.
- **Le verrou.** Une seule exécution à la fois par conversation, tenue dans le processus
  (`server/src/runtime/local-thread-platform.ts:15-27`). Une exécution qui trouve la conversation
  prise est refusée (`ThreadBusyError`, 409, `toolkit/src/lease.ts:32-37`). Une tâche confiée qui
  bute sur le verrou se remet en file sans compter d'essai (`uncounted`,
  `server/src/tasks/runner.ts:335-354`). Un travail qui tournerait dans la conversation de la
  personne l'empêcherait de parler au collègue IA pendant des heures.

### Le budget, la pause, la personne écartée

- **Le budget de jetons** se compte par personne, sur 24 heures glissantes
  (`BOT_DAILY_TOKEN_BUDGET`, `server/src/consommation/regles.ts:29`). Il est contrôlé aux deux
  portes d'admission, avant chaque tour (`server/src/consommation/budget.ts:7-21`).
  - Un tour admis va au bout ; c'est le tour suivant qui est refusé. C'est la décision du
    4 décembre 2026 (`:16-20`).
  - Ce qui poursuit un tour admis passe sans contrôle : la reprise après une validation, un
    sous-agent.
- **Les jetons** sont relevés par exécution, avec la conversation (`thread_id`) et l'exécution
  (`run_id`). Aucune colonne ne nomme une chaîne ou un travail
  (`server/src/db/schema/consommation.ts:25-40`).
- **La pause** est vérifiée au début de chaque tour sans navigateur, et elle interrompt le tour en
  cours (`server/src/agents/lifecycle.ts:5-9`, `:142-152`). Elle ne vaut que pour la personne qui
  l'a posée (`:1-3`).
- **Une personne écartée.**
  - #645 (PR 662, fusionnée) : ses tâches programmées et la reprise de ses validations ne tournent
    plus en son nom (`server/src/people/ecart.ts:7-22`).
  - Une tâche confiée relit la personne par la portée de remise (`deliveryScopeFor`,
    `server/src/tasks/runner.ts:249`).
  - #663 (PR 676, ouverte) couvre le reste : objectifs, relances, réponses, tours de groupe,
    sous-agents.

### Ce que l'initiateur décide

- **Les pas et la durée**, par le mode (`run-mode.ts:17-33`).
- **Les applications de la session.** La Messagerie ne sert que pendant la session de la personne :
  sans elle, ou dans une chaîne qui ne part pas d'elle, l'appel est refusé
  (`server/src/plugins/pendant-la-session.ts:5-25`).
- **La porte des validations.** Dans une tâche confiée, tout appel demande, sauf une lecture revue
  d'une application de la personne (plus haut).

### Le contenu extérieur

- **La règle.** Dès qu'un contenu tiers est dans ce que le modèle a sous les yeux, une lecture web
  vers un site pas encore ouvert est soumise à la personne. Le serveur cherche l'enveloppe du
  contenu tiers dans tous les messages, exécutions précédentes comprises
  (`server/src/approvals/outside-content.ts:31-36`, `hasReadOutsideContent` à `:267`).
- **L'héritage.** Un sous-agent lancé par une conversation qui a lu un contenu tiers reçoit une
  phrase fixe du serveur, `OUTSIDE_CONTENT_INHERITED` (`:83-89`), que la règle reconnaît. Le
  serveur la pose dans la tâche du sous-agent (`server/src/agents/subagent.ts:147-156`).
- **La spec 15** (§4, #507) a fermé le cas d'un résumé écrit par le collègue IA après des lectures
  extérieures, puis remis au sujet suivant. Le résumé porte la phrase, sous un en-tête qui le
  présente comme une donnée, et le serveur remet sa version gardée au début de chaque exécution.

### Ce que la personne voit

- **L'activité d'un collègue IA** (`server/src/activity/activity.ts:1-10`) montre, pour la personne
  seule, ses tâches programmées, ses objectifs, ses relais, ses validations, ses questions et ses
  relances (`app/src/lib/bot-lifecycle/queries.ts:49-55`). Elle ne montre aucune tâche confiée de
  `server/src/tasks/`, et rien de la progression à l'intérieur d'une exécution.
- **Un mot pour deux choses.** À l'écran de l'activité, « Tâche confiée » est le libellé d'un
  relais (`app/src/components/bot-profile/activity.tsx:68`), que le glossaire appelle « passage de
  relais ». Dans la spec 15 et ici, « tâche confiée » désigne la tâche démarrée depuis un point de
  suivi. Cette spec garde le sens de la spec 15 ; l'écart du libellé est à régler à part.
- **« Vous attendent »** garde toutes les tâches confiées pas encore terminées : à relire, attend
  votre réponse, échec, et en cours. Une tâche qui tourne y reste, parce que la personne vient de
  la lancer (`app/src/components/needs-you/needs-you.tsx:45-47`, `:70`).
- **Les notifications** ne partent que d'un onglet ouvert (`app/src/lib/notifications/show.ts:61`).
  La spec 21 ([#727](https://github.com/wevalue-consulting/escouade/issues/727)) propose de prévenir
  ailleurs.

### L'ordinateur du collègue IA

- **Avec le superviseur**, chaque personne a un ordinateur, partagé par ses collègues IA. Chacun y
  a son dossier et son profil de navigateur (`docs/guide/rssi.md:74-81`).
- **Une action à la fois par navigateur.** Les actions d'un même navigateur passent l'une après
  l'autre, dans leur ordre d'arrivée (`agent-computer/src/browser-turns.ts:1-8`). Ce sont les
  actions qu'on met en file, pas les exécutions. Deux exécutions du même collègue IA pour la même
  personne, une tâche programmée et la conversation par exemple, mêlent donc leurs actions sur le
  même navigateur. C'est un défaut qui existe déjà (question 10, issue 5).
- **Un navigateur inactif** se ferme après 30 minutes (`COMPUTER_BROWSER_IDLE_MS`,
  `agent-computer/src/profiles.ts:339`).
  Une page ouverte ne survit pas forcément d'un tour au suivant.

### Le cloisonnement entre services

La spec 17 est livrée en partie (#624 à #628) :
- le service d'une personne se lit dans l'annuaire déclaré (`server/src/identity/services.ts`) ;
- une source à clé de l'instance se classe par service (`server/src/plugins/source-service.ts`) ;
- l'essai à deux comptes de deux services est dans
  `server/tests/cloisonnement-deux-services.integration.test.ts`.

## Ce qu'on ajoute

### 1. La mesure d'abord (issue 1)

**Ce qu'on rejoue.** Les quatre cas d'usage, sur des dossiers d'essai publics ou fictifs, rien d'un
client, d'abord sans limite de pas, puis aux limites d'aujourd'hui.

**Ce qu'on note, par cas** :
- les pas, les minutes et les jetons ;
- les appels au modèle par minute ;
- ce que le collègue IA a perdu à chaque arrêt au dernier pas.

**Ce que la mesure décide** :
- les pas d'un tour de travail (question 2) ;
- les plafonds par défaut (question 3) ;
- le nombre de travaux qu'une instance tient à la fois avec les quotas de son fournisseur
  (question 4).

Le résultat est publié dans l'issue 1, et la spec est reprise s'il contredit une proposition.

### 2. Proposer, puis lancer (issue 2)

**La proposition.** La personne demande un travail de fond, ou le collègue IA le propose quand il
voit que le travail dépasse une exécution.
- **Par un outil.** Le collègue IA appelle un outil de proposition (nom à fixer dans l'issue) avec
  un titre, un plan en quelques étapes, les sources qu'il compte lire, le lieu de livraison et un
  plafond.
- **Le serveur garde la proposition et montre la carte.** La proposition ne lance rien.
- **Jamais au dernier pas**, qui n'a pas d'outil. Pour une exécution qui arrive à son dernier pas
  sans avoir fini, la consigne du dernier pas (`LAST_STEP_NOTICE`) est complétée : le collègue IA
  dit dans sa réponse ce qui reste et propose de continuer en fond. Si la personne accepte,
  l'exécution suivante montre la carte.

**Le lancement.**
- **Par la personne seule.** Le travail n'est créé que lorsque la personne appuie sur « Lancer ».
  Ce geste appelle une route du serveur, sous sa session, qui vérifie que la proposition est la
  sienne. Un appel du modèle, quel qu'il soit, ne lance rien. Ce n'est pas une carte dont la
  réponse revient au modèle (`server/src/approvals/decision-waits.ts:1-16`) : c'est le serveur qui
  agit sur le geste.
- **Ce qui est figé.** Au lancement, le serveur fige le plan, les sources annoncées, le lieu de
  livraison et le plafond. Le collègue IA n'a aucun outil qui les change. Le plafond, la personne
  peut le baisser sur la carte, jamais le monter au-dessus de celui de l'instance.
- **La marque du contenu extérieur, dès le lancement.** Le plan est écrit par le modèle, dans la
  conversation de la personne. Si cette conversation avait lu un courriel ou une page, une consigne
  glissée dans le plan pourrait passer au premier tour. Quand le collègue IA appelle l'outil de
  proposition, le serveur évalue donc `hasReadOutsideContent` sur ce qu'il a sous les yeux, et le
  garde avec la proposition. Au lancement, cela devient la marque du travail (§4, issue 3), comme
  le sous-agent hérite de la conversation qui le lance (`server/src/agents/subagent.ts:147-156`).
- **Ce que la carte ne vaut pas.** Elle ne vaut pas validation des actions du travail : chaque
  écriture garde sa propre carte (question 14). Les sources annoncées informent la personne. Elles
  ne sont pas une liste blanche : chaque lecture passe la porte de chaque appel comme aujourd'hui.

**Une fois lancé.** Le travail a sa conversation, rangée comme celle d'une tâche confiée dans la
liste des sujets : hors du sujet en cours et de `direct()`, marquée dans **Sujets** (spec 15, §1 et
question 8, #505). Ce rangement ne lui donne pas la porte des validations de la tâche confiée
(§3). La conversation de la personne garde une ligne « Travail lancé », avec son titre et un lien.
La personne continue d'y parler au collègue IA : le travail ne tient pas ce verrou.

### 3. Un travail, des tours (issue 2)

**Qui lance chaque tour.** Le serveur, avec un initiateur propre au travail (nom proposé :
`background_work`), qui porte l'identifiant du travail. La personne reste la propriétaire du tour.
Cet initiateur décide de trois choses (question 14) :
- **les pas** : ceux d'un tour sans personne devant, avec le pas de réponse de la question 2 ;
- **les applications de la session** : fermées, comme pour une tâche programmée. La Messagerie ne
  sert pas dans un travail de fond. La carte de lancement le dit si le plan la nomme ;
- **la porte des validations** : un mode nouveau, pour la conversation d'un travail. Chaque
  écriture demande, quels que soient les réglages et les règles de la personne. Les lectures
  suivent ses règles, comme dans sa conversation.

**Pourquoi un mode nouveau, et pas celui de la tâche confiée.** Dans une tâche confiée, tout appel
demande, lectures comprises, sauf la lecture revue d'une application de la personne
(`server/src/approvals/service.ts:481-497`). Repris tel quel, ce mode ferait demander chaque
lecture de Grist, d'une collection Albert, d'une page ou d'une recherche. #578 et #579, qui lisent
Grist, s'arrêteraient à chaque lecture sur « Attend votre réponse », et la personne ne pourrait pas
s'en aller. Les deux partent d'un geste de la personne : elle démarre l'élément d'un point de
suivi (`POST /suggestions/:id/start`, `server/src/proactive/routes.ts:145-150`,
`server/src/tasks/runner.ts:18`), comme elle lance un travail. La règle de la tâche confiée tient à
ce qu'elle démarre : un élément qu'un point de suivi a tiré de ses sources, sous un titre et une
raison écrits par le collègue IA, et pas une demande qu'elle a écrite elle-même
(`service.ts:482-484`). Le travail, même proposé par le collègue IA (§2), montre son plan et ses
sources sur la carte avant qu'elle le lance, et la marque posée à la proposition dit au serveur si
la conversation avait lu un contenu extérieur. Le mode nouveau garde ce qui fait la sûreté :
- la personne lance elle-même le plan, par la route du serveur (§2) ;
- chaque écriture demande, ce dont la reprise après un redémarrage a besoin (§4) ;
- une lecture web vers un site pas encore ouvert demande dès que le travail porte la marque du
  contenu extérieur (§4) ;
- la politique réseau de l'ordinateur et les règles qui refusent ne changent pas.

Le mode est dans `server/src/approvals/`, zone sensible (issue 2). Un test le montre : dans la
conversation d'un travail, une lecture Grist que les règles de la personne laissent passer ne
demande pas, et une écriture que ses règles autoriseraient demande.

**Un tour** est un élément de la file. Le suivant ne part qu'après la fin du précédent. La reprise
après une validation continue le même tour : elle ne compte pas comme un tour de plus, mais ses
jetons comptent. Chaque tour :
- passe la porte d'admission des tours sans navigateur (`serverTurnAdmission`), donc le budget de
  la personne et la pause ;
- relit la personne (`server/src/people/ecart.ts`, et #663) et le service (spec 17) ;
- s'arrête si le collègue IA n'est plus publié pour elle ;
- porte au registre l'identifiant du travail, jamais son titre, qui vient de la demande (spec 17,
  §9, #631).

**Les jetons d'un travail.** Une colonne de plus à `consommation_jetons` nomme le travail. Elle est
posée pour chaque exécution du travail, reprises et consultations lancées par ses tours comprises.
Le plafond se compte sur cette colonne.

**Quand le fournisseur sature.** Un refus pour quota (`rate_limit`,
`server/src/agents/provider-refusal.ts:87-88`, `:117`) remet le tour en file sans compter
d'essai, comme une tâche confiée qui bute sur le verrou (`uncounted`,
`server/src/tasks/runner.ts:335-354`). Rien n'ordonne aujourd'hui les appels au fournisseur entre
travaux et conversations. Le plafond de travaux par instance (question 4) borne la part des
travaux.

**Quand la personne écrit dans la conversation du travail.**
- Pendant un tour, sans la spec 14 (#427), son message bute sur le verrou. Avec #427, il attend.
  Avec #428, il est remis entre deux pas.
- Entre deux tours, son message ouvre une exécution du navigateur dans cette conversation. Le tour
  suivant bute sur le verrou et se remet en file, sans compter d'essai, comme plus haut.
- Ce qu'elle écrit vaut consigne pour la suite : le tour suivant le lit (question 15). Ce sont ses
  mots, pas un contenu extérieur.

**La fin.** Le travail se termine quand le collègue IA dit qu'il a fini, quand la personne
l'arrête, ou quand il atteint son plafond. Une ligne « Travail terminé », écrite par le serveur dans
la conversation de la personne, renvoie au résultat.

### 4. Le point de reprise (issue 3)

**Comment il s'écrit.** Au dernier pas, le modèle n'a pas d'outil. Le point est donc tiré du texte
final de chaque tour. Pour un tour de travail, la consigne du dernier pas demande au collègue IA de
finir par son point, sous une forme fixe :
- l'étape du plan ;
- ce qui est fait ;
- ce qui reste ;
- les références des résultats partiels (fichiers, documents, lignes).

Le serveur garde ce texte avec le travail. La personne le lit dans la conversation du travail. Il
ne va jamais dans la mémoire du collègue IA.

**D'un tour au suivant.** Le tour suivant part du plan, du dernier point et des messages que la
personne a écrits depuis dans la conversation du travail, pas de tout l'historique. Le contexte du
modèle ne grossit donc pas sans fin.

**Le contenu extérieur, d'un tour à l'autre.** Un document piégé lu au tour 1 sortirait du contexte
au tour 5, et la règle du contenu extérieur ne le verrait plus. Or le point est écrit par le
collègue IA après ces lectures. C'est le cas que la spec 15 a fermé pour le résumé (§4, #507). Ici,
la marque est un **état du travail, tenu par le serveur**, et non une phrase qu'on espère retrouver
dans le dernier point :
- **elle se pose au lancement**, si la conversation qui a proposé le travail avait lu un contenu
  extérieur (§2) ;
- **elle se pose pendant un tour**, dès qu'une exécution du travail a un contenu extérieur sous les
  yeux. Le serveur évalue `hasReadOutsideContent` sur les messages de l'exécution au début du tour,
  pour un fichier joint, puis après chaque résultat d'outil : une page enveloppée, la réponse d'un
  sous-agent, un contenu tiers. La porte ne suffit pas : elle ne l'évalue que pour une action qui
  porte une adresse (`server/src/approvals/outside-content.ts:996-999`). La marque est écrite à ce
  moment, avant la fin du tour, donc quelle que soit la façon dont le tour finit : réponse,
  coupure, délai, échec ou arrêt ;
- **elle ne se retire jamais** avant la fin du travail ;
- **elle est remise à chaque tour** : le serveur ajoute une phrase fixe, sur le modèle de
  `OUTSIDE_CONTENT_INHERITED`, que la règle reconnaît, au point qu'il remet. Sans point, il la
  remet seule ;
- le point est remis sous un en-tête qui le présente comme une donnée, pas comme une consigne. Le
  serveur remet sa version gardée au début de chaque exécution du travail ; un texte venu d'ailleurs
  ne la remplace pas ;
- la ligne « Travail terminé » dans la conversation de la personne porte la phrase quand le travail
  a la marque.

**Un tour qui finit sans point.** La spec s'écarte ici de la tâche confiée, qui rejoue une exécution
coupée ou en échec. Quatre fins ne laissent pas de point :
- la coupure par un redémarrage (`cutOff`, `server/src/work/queue.ts:79-85`) ;
- le délai de 5 minutes atteint ;
- l'échec, une erreur levée pendant le tour ;
- l'arrêt par la personne, qui arrête le travail lui-même (§5).

Après les trois premières, le tour n'est jamais rejoué tel quel. Le serveur regarde d'abord ce que
le tour a pu faire :
- les écritures que la personne a validées pendant ce tour, que garde le magasin des validations.
  Chaque écriture d'un travail passe par une carte, celles de l'ordinateur comprises : un clic,
  une touche ou une saisie (§3).

Puis :
- **rien de tel** : le travail reprend au dernier point, avec sa marque. Au pire, il relit ce qu'il
  avait lu ;
- **au moins une écriture validée** : le travail passe à « Attend votre réponse ». Une carte liste
  ce qui a pu être fait ou non, et la personne vérifie avant de continuer ou d'arrêter, comme pour
  une reprise coupée (#435). Pour une touche Entrée ou un clic de l'ordinateur, la liste dit que la
  carte ne montrait pas le texte envoyé (#721). Le tour suivant reçoit cette liste ;
- **deux échecs de suite** : le travail passe à « Échec », avec **Réessayer**, qui repart du dernier
  point. Une coupure ou un délai ne compte pas comme un échec.

Le registre ne sert pas ici : il ne garde ni les arguments ni les résultats (« Ce qui existe
déjà »). Le magasin des validations suffit, puisqu'aucune écriture d'un travail ne passe sans
carte. Une action rangée à tort parmi les lectures y échappe, comme dans la conversation de la
personne, par deux voies :
- la liste revue des écritures d'une application connue ne la nomme pas
  (`server/src/plugins/mcp.ts:452-454`) ;
- le courtier la marque comme une lecture : `readOnlyHint` chez Composio
  (`server/src/plugins/composio.ts:342`), `read_only` chez Arcade
  (`server/src/plugins/arcade.ts:95`).

La reprise ne la voit pas.

### 5. Où il en est (issue 4)

**Les états.** Ceux de la tâche confiée : « En cours », « Attend votre réponse », « À relire »,
« Échec » (deux échecs de suite, §4) et « Terminée ». Plus deux :
- « En file », pour un travail qui attend sa place (question 4) ;
- « Arrêté », pour un travail que la personne a arrêté, ou qui s'est arrêté à son plafond ou
  après 7 jours d'attente (questions 7 et 8).

Les noms sont à fixer dans l'issue, avec le glossaire. L'état se lit dans la file, les validations
et les questions, sans être recopié, comme pour une tâche confiée
(`server/src/tasks/state.ts:17-33`).

**Dans l'activité du collègue IA**, chaque travail a une ligne :
- son état et son étape (« 3 sur 7 ») ;
- ses tours et ses jetons, face à son plafond ;
- son dernier point ;
- le lien vers sa conversation et vers ses résultats partiels.

**Dans « Vous attendent »**, comme une tâche confiée : tout travail pas encore terminé, en cours
compris, parce que la personne vient de le lancer, et « En file » aussi. Un travail terminé ou
arrêté en sort.

**« Arrêter »** appelle la route d'arrêt de l'issue 2 : le tour en cours s'arrête, et aucun tour ne
suit.

**Plafond atteint.** Dans un tour sans navigateur, la question passe par `ask_person`
(`server/src/agents/escalation.ts:34`, `server/src/approvals/questions.ts`). Elle propose de
continuer une fois ou de s'arrêter.

**Les avis.** « Fini », « vous attend » et « échec » partent par la spec 21
([#727](https://github.com/wevalue-consulting/escouade/issues/727)) quand elle sera livrée. D'ici là,
ils restent dans la page.

### 6. Les plafonds (issue 2)

**Trois plafonds par travail** (question 3) :
- **les tours** ;
- **les jetons**, comptés sur la colonne du travail ;
- **une échéance**, comptée depuis le lancement, temps passé « En file » compris, sans le temps
  passé à attendre la personne, pour qu'un travail resté en file ne dure pas des jours.

Les plafonds de l'instance sont des variables que pose l'exploitant (noms proposés à la question 3).
La personne choisit plus bas sur la carte, jamais plus haut : le serveur refuse un plafond au-dessus
de celui de l'instance.

**Plafond atteint.** Le travail finit son tour, écrit son point, et pose la question de l'issue 4
(question 8). Le plafond de jetons est contrôlé avant chaque tour, selon la règle du
4 décembre 2026 : un travail peut donc le dépasser d'un tour.

**Combien à la fois.** Le nombre de travaux en cours est plafonné par collègue IA et par personne,
par personne, et par instance (question 4). Les autres sont « En file », dans l'ordre de lancement.

### 7. Un tour à la fois sur le navigateur d'un collègue IA (issue 5)

Le défaut existe déjà, sans travail de fond : deux exécutions du même collègue IA pour la même
personne mêlent leurs actions sur le même navigateur. Un travail de fond le rendrait plus fréquent.
L'issue 5 le traite à part, test d'abord (question 10).

### 8. Le guide et le glossaire

Dans le même commit que chaque issue :
- `docs/guide/agents.md` : proposer et lancer un travail, le suivre, l'arrêter, ce qu'il fait quand
  il attend, et les limites d'une exécution ;
- `docs/guide/administrateurs.md` : les variables des plafonds et les quotas du fournisseur ;
- `docs/guide/rssi.md` : un travail passe par la même porte d'admission qu'une tâche programmée,
  et par la porte de chaque appel dans son mode : chaque écriture demande, les lectures suivent les
  règles de la personne (§3). On y dit aussi que la marque du contenu extérieur tient d'un tour à
  l'autre (§4), où sont gardés le travail, son point, sa conversation et ses résultats, et qu'ils
  restent en base quand la conversation est supprimée (question 16) ;
- `docs/souverainete/glossaire-interface.md` : « travail de fond », « point de reprise » et les
  états (issue 2).

## Autres voies écartées

- **Allonger une exécution** (plus de 8 pas en conversation, plus de 5 minutes sans navigateur).
  C'est simple, mais :
  - une seule exécution longue ne survit pas à un redémarrage ;
  - elle garde le verrou de sa conversation tout du long ;
  - elle échappe au budget, contrôlé avant chaque tour et jamais pendant
    (`server/src/consommation/budget.ts:16-20`).

  Un travail fait de tours applique la règle du budget plus souvent, sans la changer.
- **Chaîner des relances** (`schedule_follow_up`). Possible aujourd'hui, mais sans plan, sans point
  de reprise ni plafond d'ensemble, et invisible pour la personne. La relance reste pour « revenir
  voir plus tard ».
- **Tourner dans la conversation de la personne.** Le verrou l'empêcherait d'écrire au collègue IA
  pendant le travail. Les longues sorties se mêleraient à sa conversation : c'est ce que la tâche
  confiée évite déjà (`server/src/tasks/runner.ts:26-29`).
- **Rejouer un tour coupé ou en échec, comme la tâche confiée.** Une écriture faite avant la
  coupure ou l'erreur serait refaite : un courriel envoyé deux fois, un fichier déposé deux fois.
- **Reprendre d'après le registre.** Il ne garde ni arguments ni résultats, et la spec 17 veut
  qu'il en garde moins encore (§9, #631). Le magasin des validations dit ce que la personne a
  validé (§4).
- **Plusieurs exécutions en parallèle pour un même travail.** Le débit serait meilleur, mais il
  faudrait accorder leurs résultats, et le coût serait multiplié, sous les quotas du fournisseur.
  À plus tard. La consultation (spec 16) donne déjà l'avis d'un spécialiste dans une exécution.
- **Un moteur de flux de travail à part.** Un service de plus à installer, à surveiller et à
  homologuer, pour ce que la file fait déjà avec ses baux (`server/src/work/queue.ts:1-15`).
- **Contrôler le budget à chaque pas.** Décidé contre en v1 le 4 décembre 2026
  (`server/src/consommation/budget.ts:16-20`). Le contrôle à chaque tour d'un travail, avec son
  plafond de jetons, suffit.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Un travail qui ne finit jamais et consomme sans fin. | Plafond de tours, de jetons et d'échéance. Admission et budget à chaque tour. Au plafond, il s'arrête et demande. |
| Le collègue IA perd le fil d'un tour à l'autre. | Plan et point de reprise à chaque tour. L'issue 1 mesure la perte au dernier pas ; l'issue 3 essaie la reprise sur les mêmes cas. |
| Un tour coupé, arrivé au délai ou en échec a déjà agi. | Il n'est jamais rejoué tel quel. Si le magasin des validations montre une écriture validée pendant ce tour, celles de l'ordinateur comprises, la personne vérifie avant la suite. |
| Un document lu au tour 1, ou dans la conversation qui a proposé le travail, contient des consignes piégées, et sort du contexte au tour 5. | La marque du contenu extérieur est un état du travail, tenu par le serveur : posée au lancement ou pendant le tour, quelle que soit sa fin, et remise à chaque tour jusqu'à la fin du travail. Le point est remis sous un en-tête de donnée. Chaque écriture demande. |
| La carte d'une touche Entrée ou d'un clic sur un bouton d'envoi ne montre pas le texte qui part, et le refus d'un secret ne le voit pas (#721). | Dans un travail, chaque clic, touche ou saisie de l'ordinateur demande. #721 fait voir le texte et refuser le secret, pour toutes les exécutions. D'ici là, le risque est celui de la conversation de la personne, et la liste d'un tour sans point le signale. |
| Le collègue IA se lance un travail de lui-même. | Le serveur ne crée un travail que sur le geste de la personne, par sa route. Un appel du modèle ne lance rien. |
| Le collègue IA élargit son plafond ou change où il livre. | Le plafond et le lieu de livraison sont figés par le serveur au lancement. Aucun outil ne les change. Une livraison est une écriture, donc une carte. |
| Plusieurs travaux saturent le fournisseur et ralentissent les conversations. | Plafond de travaux par instance. Un refus pour quota remet le tour en file sans le compter en échec. |
| La personne oublie un travail en cours. | Il est dans « Vous attendent » et dans l'activité tant qu'il n'est pas terminé, en cours et « En file » compris. Il s'arrête à son plafond ou à son échéance. |
| La personne change de service, est écartée, ou le collègue IA ne lui est plus publié. | Tout est relu à chaque tour et à chaque lecture. Le travail s'arrête, et le registre dit pourquoi. |
| Deux exécutions mêlent leurs actions sur le navigateur du collègue IA. | Issue 5, test d'abord. |
| Une autre personne voit le travail. | Seule la personne qui l'a lancé le voit. Essai à deux comptes de deux services. |
| La pause d'un collègue IA ne vaut que pour soi. | Elle interrompt le tour en cours de ses travaux pour cette personne, et aucun tour ne suit. Un arrêt pour tout le monde n'existe pas aujourd'hui ; il ne relève pas de cette spec. |

## Questions ouvertes

Chacune se tranche avec sa proposition, sauf avis contraire d'un mainteneur dans l'issue concernée.

1. **Qui lance un travail ?** Proposition : la personne seule, par la route du serveur, sur la
   carte que le collègue IA propose ou qu'elle demande. Un appel du modèle ne lance rien. Le
   lancement par une tâche programmée ou un déclencheur
   ([spec 19, #725](https://github.com/wevalue-consulting/escouade/issues/725)) vient plus tard.
2. **Combien de pas par tour de travail ?** Aujourd'hui, une exécution sans personne devant et sans
   parties répond au 24e pas. Proposition : un budget propre au tour de travail, réponse au 40e pas,
   48 au plus, 5 minutes. L'issue 1 le confirme ou le change, mesure à l'appui.
3. **Les plafonds par défaut d'un travail ?** Proposition :
   - 30 tours, soit 2 h 30 au plus de tours de 5 minutes
     (`BOT_BACKGROUND_WORK_MAX_TURNS`, nom proposé) ;
   - en jetons, la moitié de `BOT_DAILY_TOKEN_BUDGET` quand il est posé, sinon 1 million
     (`BOT_BACKGROUND_WORK_MAX_TOKENS`, nom proposé) ;
   - une échéance de 48 heures après le lancement, temps passé « En file » compris, sans le temps
     passé à attendre la personne (`BOT_BACKGROUND_WORK_DEADLINE_HOURS`, nom proposé).

   L'exploitant les pose. Chiffres à revoir après l'issue 1.
4. **Combien de travaux à la fois ?** Proposition : un par collègue IA et par personne, trois par
   personne, quatre par instance (`BOT_BACKGROUND_WORK_CONCURRENCY`, nom proposé). L'exploitant
   règle le dernier chiffre selon ses quotas chez son fournisseur. Les autres sont « En file ».
5. **Que garde le point de reprise ?** Proposition : l'étape du plan, ce qui est fait, ce qui
   reste, les références des résultats partiels, en 4 000 caractères au plus. Il est tiré du texte
   final du tour et lisible dans la conversation du travail. Rien ne va dans la mémoire. La marque
   du contenu extérieur n'est pas dans le point : c'est un état du travail (§4).
6. **Un tour qui finit sans point ?** Coupure, délai ou échec. Proposition : jamais rejoué tel
   quel. Sans écriture validée pendant le tour, celles de l'ordinateur comprises, le travail
   reprend au dernier point. Avec, il attend la personne, avec la liste. Deux
   échecs de suite le passent à « Échec », avec **Réessayer**.
7. **Un travail qui attend la personne ?** Proposition : son échéance ne court plus pendant
   l'attente.
   - Pour une validation ou une question : il attend 7 jours au plus, comme une relance et comme la
     conservation d'une reprise (`RESUME_RETENTION_MS`,
     `server/src/approvals/resume-sweep.ts:108`), puis s'arrête en disant où il en est.
   - Pour une connexion : la demande se ferme après 15 minutes, comme aujourd'hui
     (`docs/guide/agents.md:830-837`). Le travail passe alors à « Attend votre réponse » et dit
     quel site il lui manque.
8. **Le plafond atteint ?** Proposition : le travail finit son tour, écrit son point, et demande
   s'il continue une seule fois avec le même plafond ou s'il s'arrête.
9. **Où il livre ?** Proposition : dans sa conversation. Si la personne l'a choisi au lancement, il
   livre aussi dans un document ou un fichier
   ([spec 18, #724](https://github.com/wevalue-consulting/escouade/issues/724)), sur carte comme
   toute écriture.
10. **Le navigateur du collègue IA ?** Proposition : la conversation de la personne passe d'abord.
    Un tour de travail qui trouve le navigateur tenu par une exécution de la personne reçoit un
    refus qui le dit. Il finit son tour par son point, et le tour suivant réessaie. L'issue 5
    l'écrit, test d'abord.
11. **Un travail lancé depuis une conversation de groupe ?** Proposition : plus tard. On lance un
    travail depuis sa conversation avec un collègue IA.
12. **Plusieurs exécutions en parallèle pour un même travail ?** Proposition : plus tard, après la
    mesure, et seulement si un cas d'usage le demande.
13. **Un collègue IA publié : qui voit le travail ?** Proposition : la personne qui l'a lancé,
    seule, comme l'activité d'aujourd'hui (`server/src/activity/activity.ts:9-10`). Le
    propriétaire du collègue IA ne voit ni le travail, ni son point, ni ses résultats.
    L'administrateur voit le registre, sans titre.
14. **L'initiateur d'un tour de travail et ce qu'il ouvre ?** Proposition : un initiateur propre
    au travail. Il tourne sans personne devant, pour les pas. Il n'a pas les applications de la
    session (pas de Messagerie). Il passe la porte des validations dans le mode du travail (§3) :
    chaque écriture demande, quels que soient les réglages et les règles de la personne ; les
    lectures suivent ses règles. La marque du contenu extérieur s'y ajoute dès qu'elle est posée
    (§4).
15. **Un message de la personne dans la conversation du travail ?** Proposition : une consigne pour
    la suite, que le tour suivant lit avec le point. Avec #428, elle est remise entre deux pas.
16. **Combien de temps garder un travail ?** Proposition : le travail, son point et ses résultats
    partiels vivent avec sa conversation. Quand elle est supprimée, ils sont masqués avec elle et
    restent en base comme elle (`deletedAt`, `server/src/db/schema/core.ts:359`,
    `server/src/channels/routes.ts:1006`). Aucune purge n'existe aujourd'hui ; `rssi.md` le dit.

## Terminé quand

Chaque critère nomme son issue.

- **Issue 1.** La mesure est publiée dans l'issue 1 : un tableau par cas d'usage, avec les pas, les
  minutes, les jetons et les appels au modèle par minute. La spec est reprise si la mesure
  contredit une proposition.
- **Issue 2.**
  - Des tests d'intégration montrent le lancement :
    - un appel de l'outil de proposition sans « Lancer » ne crée aucun travail ;
    - « Lancer » sur la proposition d'une autre personne est refusé ;
    - un plafond au-dessus de celui de l'instance est refusé.
  - Un test fait tourner un travail au moins trois tours dans sa conversation. Pendant ce temps, un
    message de la personne dans sa propre conversation avec le même collègue IA est accepté.
  - Des tests arrêtent le travail avant son tour suivant dans quatre cas : budget de la personne
    dépassé, collègue IA en pause, personne écartée, collègue IA dépublié pour elle. Chaque arrêt a
    sa ligne au registre, avec l'identifiant du travail et sans son titre.
  - Des tests font atteindre au travail son plafond de tours, puis son plafond de jetons, compté
    consultations comprises, puis son échéance.
  - Un test montre qu'un quatrième travail d'une personne reste « En file ».
  - Un test montre qu'un refus pour quota remet le tour en file sans compter d'essai.
  - Des tests montrent le mode de la porte des validations dans la conversation d'un travail :
    - une lecture Grist que les règles de la personne laissent passer ne demande pas ;
    - une écriture que ses règles autoriseraient demande ;
    - un clic et une saisie de l'ordinateur demandent, même quand ses règles les autoriseraient ;
    - un appel à la Messagerie est refusé.
  - L'essai à deux comptes de `server/tests/cloisonnement-deux-services.integration.test.ts`
    montre que B ne voit ni le travail, ni le point, ni les résultats de A.
  - Le glossaire, `agents.md`, `administrateurs.md` et `rssi.md` sont à jour dans le commit.
- **Issue 3.**
  - Trois tests de la marque du contenu extérieur, sur le modèle de celui de #507 :
    - un travail lit un contenu extérieur à son premier tour ; à un tour où ce contenu n'est plus
      dans le contexte, une lecture vers un site pas encore ouvert est soumise à la personne ;
    - un travail proposé dans une conversation qui a lu un courriel : à son premier tour, une
      lecture vers un site pas encore ouvert est soumise à la personne ;
    - un tour coupé par un bail qui expire juste après une lecture extérieure, sans point écrit :
      au tour suivant, la marque tient et la même lecture est soumise.
  - Un test montre que le point remis au début d'une exécution est la version gardée par le
    serveur, sous son en-tête, avec la phrase quand le travail a la marque.
  - Des tests simulent un redémarrage pendant un tour, par un bail qui expire. Le tour coupé n'est
    jamais rejoué :
    - sans écriture validée, le travail reprend au dernier point ;
    - avec une écriture validée, il passe à « Attend votre réponse », avec la liste ;
    - avec un clic de l'ordinateur validé, la liste dit que la carte ne montrait pas le texte
      envoyé.
  - Un test fait échouer un tour : le travail repart une fois du dernier point. Deux échecs de suite
    le passent à « Échec », et **Réessayer** repart du dernier point.
  - La ligne « Travail terminé » porte la phrase quand le travail a la marque.
- **Issue 4.**
  - Un test montre qu'un travail en cours, puis un travail « En file », sont dans « Vous
    attendent », et qu'un travail arrêté n'y est plus.
  - Un test arrête un travail par la personne : le tour en cours s'arrête, aucun tour ne suit, et
    le registre le dit.
  - Un test pose la question du plafond atteint, et la réponse « continuer » relance un seul
    plafond.
  - Un test arrête un travail resté 7 jours en attente d'une validation.
  - Démonstration, sur une instance d'essai : un cas de #576 à plusieurs documents est lancé en
    fond. L'onglet est fermé, puis rouvert. On voit la progression dans l'activité du collègue IA,
    et le résultat « À relire » dans « Vous attendent ».
- **Issue 5.** Un test montre que deux exécutions du même collègue IA pour la même personne ne
  mêlent plus leurs actions sur son navigateur, et que la conversation de la personne passe
  d'abord.

## Découpage en issues

Toutes dans `wevalue-consulting/escouade`, lot hors lot. L'ordre proposé est celui de la liste ; le
rang reste celui du Project. Un banc de mutants est cité quand l'issue risque de toucher une ligne
qu'il vise ; l'issue le remet à jour, selon `CLAUDE.md`.

1. **Mesurer ce que demandent les cas d'usage.** Les quatre cas, rejoués sur des dossiers d'essai
   publics ou fictifs, sans limite puis aux limites d'aujourd'hui. Un script dans `server/scripts/`,
   qui pourra reprendre le lanceur de la spec 06 quand il existera. Résultat publié dans l'issue.
   Palier B, pilote administration. Zone sensible : non. Prérequis : aucun.
2. **Proposer, lancer et enchaîner les tours.** Le contenu :
   - l'outil de proposition, la carte, la route « Lancer » et ce qu'elle fige ;
   - la conversation du travail, rangée comme une tâche confiée dans la liste des sujets ;
   - le mode de la porte des validations du travail (§3). Si le travail se range dans `botTasks`,
     il y a sa propre origine : `asksEveryChange` reconnaît une tâche confiée à son origine
     `check_in` (`server/src/approvals/store.ts:433-453`, filtre à `:447`), et la conversation d'un travail ne doit
     pas tomber dans le mode de la tâche confiée ;
   - l'initiateur, les tours sur la file, l'admission, la personne et le service à chaque tour ;
   - la colonne des jetons, les plafonds, l'échéance, les travaux à la fois, le refus pour quota ;
   - la route d'arrêt et le registre ;
   - le glossaire et le guide.

   Palier B, pilote administration. Zone sensible : oui :
   - migration (`server/drizzle/`) pour le travail et la colonne de `consommation_jetons` ;
   - `server/src/approvals/` pour le mode de la porte des validations du travail
     (`approvals/service.ts`, `approvals/store.ts`).

   Bancs de mutants :
   - `mutants-jetons.ts` : `turn-admission.ts`, `consommation/`, `server/src/index.ts`,
     `toolkit/src/run-turn.ts` ;
   - `mutants-consultation.ts` : `run-mode.ts`, `copilot.ts`, `server/src/index.ts`,
     `run-turn.ts` ;
   - `mutants-chaine.ts` et `mutants-vigilance.ts` : `approvals/store.ts` et
     `approvals/service.ts` ;
   - `mutants-lecture-web.ts` : `approvals/service.ts` ;
   - `mutants-chaine.ts` : `copilot.ts` et `decision-waits.ts` ;
   - `mutants-retrait-intelligence.ts` : `copilot.ts`, `server/src/index.ts`,
     `local-thread-platform.ts` ;
   - `mutants-apprentissage.ts` : `copilot.ts`, `server/src/index.ts` ;
   - `mutants-vigilance.ts` : `server/src/index.ts`.

   Prérequis : issue 1, pour les plafonds par défaut, et #663.
3. **Le point de reprise, le contenu extérieur et le redémarrage.** Le contenu :
   - la consigne du dernier pas d'un tour de travail (`shared/run-notices.ts`) ;
   - le point tiré du texte final, gardé, remis sous son en-tête par le serveur ;
   - la marque du contenu extérieur, état du travail : posée au lancement d'après la proposition,
     et pendant un tour, le serveur évaluant `hasReadOutsideContent` au début du tour et après
     chaque résultat d'outil ; la phrase reconnue par la règle, remise à chaque tour et dans
     « Travail terminé » ;
   - le tour sans point jamais rejoué tel quel : la liste des écritures validées, ordinateur
     compris, la règle des deux échecs ;
   - le guide.

   Palier B, pilote administration. Zone sensible : oui :
   - `server/src/approvals/outside-content.ts`, pour que la règle reconnaisse la phrase, et
     `approvals/service.ts` si l'évaluation après chaque résultat d'outil s'y branche, avec les
     bancs `mutants-lecture-web.ts`, `mutants-chaine.ts` et `mutants-vigilance.ts` ;
   - `server/src/agents/subagent.ts` si la marque y reprend `OUTSIDE_CONTENT_INHERITED` : bancs
     `mutants-lecture-web.ts`, `mutants-consultation.ts` et `mutants-jetons.ts` ;
   - `server/src/approvals/` encore si la reprise passe par `person-response-sweep.ts` ;
   - `server/drizzle/` si le point est gardé dans une table.

   Prérequis : issue 2. À accorder avec #507 (spec 15, issue 3) sur l'en-tête et la phrase.
4. **Où il en est.** Le contenu :
   - les états, dont « En file » et « Arrêté » ;
   - la ligne de l'activité, et « Vous attendent » tant qu'il n'est pas terminé ;
   - le bouton « Arrêter », branché sur la route de l'issue 2 ;
   - la question du plafond atteint et l'arrêt après 7 jours d'attente ;
   - le guide.

   Palier B, pilote administration. Zone sensible : oui, `server/src/approvals/`, parce que la
   question passe par `ask_person` et `server/src/approvals/questions.ts`. Prérequis : issues 2
   et 3. Les avis hors de l'onglet viennent de la spec 21 (#727) et ne bloquent pas cette issue.
5. **Un tour à la fois sur le navigateur d'un collègue IA.** Défaut qui existe déjà. Le test
   d'abord, puis la règle de la question 10. Palier C, pilote administration : le défaut se voit
   déjà quand une tâche programmée se sert du navigateur pendant que la personne s'en sert dans sa
   conversation avec le même collègue IA. Pas A : il ne donne à aucune exécution un droit qu'elle
   n'a pas, et chaque action passe la porte de l'ordinateur sous l'initiateur de son exécution.
   Pas B : il n'ouvre à lui seul aucun cas d'usage. Zone sensible : non, sauf si l'issue touche
   `supervisor/`. Prérequis : aucun ; elle peut passer avant les autres.

Les issues 2 et 3 peuvent ajouter chacune une migration. Elles suivent la règle des migrations de
`CLAUDE.md` : une session à la fois.
