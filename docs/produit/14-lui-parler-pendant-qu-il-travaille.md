<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 14 · Lui parler pendant qu'il travaille

Statut : en revue. Écrite le 6 décembre 2026 ([#418](https://github.com/wevalue-consulting/escouade/issues/418)),
puis relue le même jour par un agent qui ne l'avait pas écrite, et corrigée selon ce retour. Yacine,
mainteneur, a décidé la fonction et son étape : on parle à un collègue IA pendant qu'il travaille, il
en tient compte sans finir sa tâche, il accuse réception par une réaction et il peut répondre en
cours de route. La fonction passe en v1. La règle est de décider à deux : Félix l'a confirmée le 7 décembre 2026. Les
références au code sont relues sur `main` au commit `88bf000`.

Étape : v1 (Yacine). En conversation de groupe, l'envoi pendant le travail en v1, et la remise entre
deux pas plus tard (question 6). Slack et Teams : question 7. Lot : hors lot.

Une exécution (`run`) est un appel du runtime. Un tour lancé du navigateur peut en compter plusieurs :
une action du navigateur en termine une et en lance une autre
(`app/src/components/channels/channel-chat.tsx:1826-1831`).

## Pourquoi

Une personne regarde son collègue IA travailler. Il ouvre le mauvais fichier, cherche sur le mauvais
site, prend la mauvaise période. Elle veut lui dire « non, le fichier de mars », et que ce soit pris
en compte tout de suite.

Aujourd'hui, au mieux, le message attend. Dans une conversation avec un seul collègue IA,
l'application le met de côté dans l'onglet et l'envoie quand le tour se termine
(`app/src/components/channels/composer/queue.ts:5-21`). Le collègue IA continue donc sur la mauvaise
voie jusqu'à la fin de son tour, à raison de 8 pas au plus par exécution
(`server/src/copilot.ts:997`) : plusieurs minutes quand il se sert de son navigateur. Arrêter le tour
fait perdre ce qu'il a déjà fait. Pendant un tour que le serveur fait tourner (une tâche programmée,
un relais, la réponse à une question), l'onglet ne met même rien de côté : le message part, et le
serveur le refuse.

Rien ne dit non plus à la personne que son message a été lu. En conversation de groupe, elle ne peut
pas écrire tant qu'un collègue IA travaille. Sur Slack ou Teams, un message envoyé pendant un tour
échoue, avec une erreur en anglais.

La première instance, puis une administration, doivent pouvoir travailler avec un collègue IA comme
avec un collègue : lui parler pendant qu'il fait, et voir qu'il a entendu.

## Objectifs et non-objectifs

Objectifs :

1. **Le message arrive pendant le tour.** Un message envoyé pendant qu'un collègue IA intégré
   travaille lui est remis avant son pas suivant. Il en tient compte sans finir son tour ni repartir
   de zéro.
2. **La personne voit qu'il est lu.** Escouade pose 👀 sur le message quand le collègue IA l'a reçu.
   Le collègue IA peut poser sa propre réaction, ou répondre en une phrase, puis continuer.
3. **Le message ne se perd plus.** Le serveur le garde jusqu'à sa remise, pendant tout tour, quel
   qu'en soit le lanceur. Il survit au rechargement de la page et au changement de conversation, et
   se voit d'un autre appareil.
4. **On peut écrire en conversation de groupe** pendant qu'un collègue IA travaille. Le message
   attend la fin du tour.
5. **La réponse à une question n'est pas perdue** quand elle est donnée pendant un autre tour.
6. **Sur Slack et Teams, un message envoyé pendant un tour attend** au lieu d'échouer.

Non-objectifs :

- **Un message n'est jamais une validation.** Il ne décide aucune carte, ni pour accepter ni pour
  refuser (voir « Les validations »).
- **Couper une action en cours.** Le message est remis entre deux pas, jamais au milieu d'une
  action. Pour couper, il y a Stop.
- **Les collègues IA externes** (`remote_ag_ui`, `remote_mastra`) et ceux dont la configuration
  n'est pas enveloppée (`factory`, `toolkit/src/copilotkit/last-step.ts:129`). Escouade n'atteint
  pas leur boucle : le message leur arrive à la fin du tour (question 9).
- **La voix.** Un appel refuse encore de passer une demande pendant un tour (question 10).
- **Les réactions de la personne** sur les messages du collègue IA, et les réactions sur Slack, Teams
  ou Tchap (question 11).

## Ce qui existe déjà

### La file de l'onglet

- Dans une conversation avec un seul collègue IA, un message tapé pendant un tour de l'onglet est
  mis de côté, pas refusé. La boîte de saisie se vide
  (`app/src/components/channels/composer/composer.tsx:1267-1288`) et le message s'affiche en grisé,
  « En attente », avec **Retirer** (`app/src/components/channels/chat-transcript.tsx:479-549`).
- Un message mis de côté garde ses pièces jointes et ses compétences choisies avec `/`
  (`queue.ts:56-73`).
- Quand le tour se termine, qu'il ait réussi, échoué ou été arrêté, tous les messages en attente
  partent ensemble, en un seul tour (`app/src/components/channels/conversation-view.tsx:408-461`,
  `joinQueued`, `queue.ts:443`). Si ce tour échoue, ils reviennent en file. Un seul tour, parce que
  trois corrections tapées d'affilée n'en font souvent qu'une, et que les relire une à une ferait
  agir le collègue IA sur la première avant de lire la suivante (`queue.ts:13-16`). Arrêter devient
  ainsi une façon de réorienter : on écrit la correction, on appuie sur Stop, et la correction part
  (`queue.ts:18-21`).
- Si le tour s'est fini sur une question du collègue IA, le texte qui part est la réponse à cette
  question (`channel-chat.tsx:1803-1820`).
- Pendant qu'il y a du texte à mettre en attente, Stop cède la place au bouton « Mettre le message en
  attente » (`composer.tsx:1450`, `:1487`, `:1493-1495`).
- La file vit dans l'onglet : un rechargement ou un changement de conversation la perd
  (`queue.ts:23-33`).
- L'onglet ne met de côté que pendant ses propres tours et la reprise d'un tour après une validation
  (`channel-chat.tsx:1833`). Pendant un tour du serveur (tâche programmée, relais, réponse à une
  question), le message part, et le serveur refuse l'exécution
  (`ThreadAlreadyRunningError`, `server/src/runtime/postgres-agent-runner.ts:722-724`).
- La nouvelle conversation (`app/src/routes/_authed/_app/channel/new.tsx:424`) et la page `/bot`
  (`app/src/routes/_authed/_app/bot.tsx:295`) n'ont pas de file.
- La phrase « Ce collègue IA est encore en train de travailler. Attendez qu'il ait fini, ou
  arrêtez-le d'abord. » (`channel-chat.tsx:1382-1389`) ne se montre presque jamais : la boîte de
  saisie met le message en attente avant.
- Le guide ne décrit pas la file.

### Le tour d'un collègue IA intégré

- Le navigateur lance une exécution par `/api/copilotkit` (`server/src/copilot.ts:3143`). Le serveur
  la fait tourner dans `CopilotRuntime`, avec `PostgresAgentRunner` (`copilot.ts:3184-3236`). Chaque
  collègue IA est un `BuiltInAgentWithSaneHistory` (`toolkit/src/copilotkit/agents.ts:216`), sur le
  `BuiltInAgent` de CopilotKit et `streamText` de l'AI SDK.
- Une exécution compte au plus 8 pas (`TOOL_STEPS`, `copilot.ts:997`). Une exécution sans personne en
  a davantage (`UNATTENDED_STEPS`), et une exécution qui cherche en a 2 de plus
  (`copilot.ts:976-978`). Au dernier pas, le collègue IA n'a plus d'outil et doit répondre
  (`last-step.ts:97-104`). Les pas repartent de zéro à chaque exécution (`agents.ts:310-312`).
- Le runtime ne prend que `maxSteps` et n'offre aucun point d'entrée entre deux pas
  (`last-step.ts:120-121`). Escouade passe donc par une enveloppe autour de l'appel au modèle, appelée
  avant chaque pas (`agents.ts:245-262`).
  - Elle sait déjà ajouter un message au prompt d'un pas (`told`, `last-step.ts:91-94`), mais
    seulement au dernier. Ce message n'entre pas dans la conversation, et un pas suivant ne le verrait
    plus : l'AI SDK refait le prompt de chaque pas avec ce que le modèle a dit et fait
    (`last-step.ts:106-113`).
  - Elle compte les pas d'après les tours du modèle présents dans le prompt (`last-step.ts:115-118`).
    Un message de la personne ajouté au prompt ne compte donc pas comme un pas.
  - L'enveloppe ne change que le prompt envoyé au fournisseur. Elle n'émet aucun événement de
    l'exécution.
- L'historique gardé est l'instantané des messages que le runner construit à partir des événements
  de l'exécution, écrit en base à la fin (`postgres-agent-runner.ts:863-938`). Seul le runner écrit
  ces messages. Il fusionne par identifiant, et garde à leur place en base les messages que
  l'instantané n'a pas (`:278-336`). Pendant l'exécution, ils ne sont qu'en mémoire (`:816-829`).
- L'exécution suivante part des messages que le navigateur garde et renvoie (`agents.ts:308-351`).
- Un message de la personne glissé entre un appel d'outil et son résultat ferait échouer l'AI SDK, et
  le nettoyage de l'historique traite un message de la personne comme une frontière
  (`toolkit/src/history-sanitize.ts:85-105`).

### Le verrou et l'état « travaille »

- Une seule exécution à la fois par conversation. Le verrou est en mémoire, dans un seul processus
  (`server/src/runtime/local-thread-platform.ts:12-26`, `:86-90`, `ThreadBusyError`, statut 409,
  `toolkit/src/lease.ts:18-24`). Une exécution du navigateur sur un fil tenu est refusée
  (`ThreadAlreadyRunningError`, `postgres-agent-runner.ts:722-724`).
- L'état « travaille » de la conversation vaut pour tout le tour, entre deux exécutions comprises.
  Pour ses propres tours, le navigateur le dit au serveur (`POST /api/channels/:channelId/busy`,
  `server/src/channels/routes.ts:1570-1591`). Pour les tours du serveur, il passe par une
  notification Postgres puis la WebSocket des conversations (`routes.ts:459-511`).
- Chaque membre d'une conversation a son propre fil avec le collègue IA (`channel_threads`,
  `server/src/db/schema/core.ts:507-510`).

### Les questions du collègue IA

- `ask_person` termine le tour (`server/src/agents/escalation.ts:10-13`, `:289-291`). La réponse
  part par `POST /api/approvals/questions/:id/respond` (`server/src/approvals/routes.ts:192-211`) et
  relance un nouveau tour : dans la conversation, si la personne n'a pas d'autre tour en cours ;
  sinon par un balayage du serveur (`server/src/approvals/questions.ts:123-202`,
  `server/src/approvals/person-response-sweep.ts:57-87`).
- Ce n'est donc pas un précédent : aucun tour n'attend la réponse.
- Tranché (#426) : une réponse donnée pendant un autre tour part au balayage, qui ne la reprend
  qu'une fois (`PERSON_RESPONSE_ATTEMPTS`, `server/src/approvals/questions.ts`) et compte la
  tentative dès qu'il la prend. On craignait que le refus du verrou compte cette tentative, et que
  la réponse ne soit jamais remise. Ce n'est pas le cas depuis #410 : un refus du verrou la rend
  sans compter de tentative, avec une attente qui double (`BUSY_RETRY`, environ neuf minutes en
  tout), et elle est reprise une fois la conversation libre. Le test
  `server/tests/reponse-pendant-un-tour.test.ts` le montre pendant le tour d'un onglet et pendant
  une tâche du serveur. Une conversation encore occupée au bout des attentes : la personne est
  prévenue de renvoyer sa réponse.
  Depuis #715, la boucle regarde aussi si un onglet est au milieu d'un tour avant d'en lancer un :
  entre deux exécutions, le verrou est libre, et la réponse coupait le tour de l'onglet. Pour les
  tours du serveur, seul le verrou compte : la marque « travaille » d'un serveur arrêté en plein tour
  reste jusqu'à dix minutes, et la réponse l'attendrait pour rien.

### Les validations

- Une carte du serveur suspend le tour (`toolkit/src/native-approval.ts:172-214`). Il reprend par un
  nouveau tour sans navigateur (`server/src/approvals/resume-sweep.ts`).
- Une carte du serveur ne se décide que par deux entrées :
  - `POST /api/approvals/:id/decision`, avec des valeurs fixées (`approvals/routes.ts:220-232`) ;
  - le bouton d'une carte sur Slack ou Teams (`server/src/delivery/opentag.ts:331-350`).
- La carte du navigateur (`askApproval`, `shared/decision-tools.ts:13-17`) se décide par son bouton :
  la réponse devient le résultat de l'outil, à l'exécution suivante
  (`server/src/approvals/decision-waits.ts:1-16`). Un message tapé à la place la ferme comme « non
  faite » (`app/src/lib/copilot/repair-history.ts:15-17`).
- Une carte termine l'exécution : aucune carte de la conversation n'est ouverte pendant qu'une
  exécution tourne.
- Un texte libre ne décide jamais une carte. Sur Slack ou Teams, il répond à la question ouverte de
  la conversation (`server/src/delivery/opentag-agent.ts:326-332`, `:434-445`).

### Ce qui se voit pendant un tour

- Le texte que le collègue IA écrit entre deux actions s'affiche au fil de l'eau, à sa place
  (`app/src/components/channels/chat-messages.ts:395-460`, `chat-transcript.tsx:2544-2546`). Une
  réponse en cours de route n'a donc pas besoin d'un nouvel affichage. Exception : un tour que le
  serveur reprend après une validation ne s'affiche qu'à sa fin (`channel-chat.tsx:1047-1051`).
- Le composant des réactions existe (`BubbleReactions`, `app/src/components/ui/bubble.tsx:88-126`),
  mais rien ne s'en sert. L'application n'a ni réaction ni sélecteur d'émoji.
- Un message de conversation n'a pas de champ pour garder une réaction
  (`server/src/db/schema/threads.ts:24-57`). Le seul champ libre d'un message est
  `group_messages.details`, en conversation de groupe (`server/src/db/schema/group.ts:36-56`).
- Une conversation supprimée l'est en douceur : la ligne et l'historique restent, et les lectures les
  écartent (`core.ts:346-353`).

### Conversations de groupe

- Tout membre peut écrire. Le serveur accepte le message et le met en file
  (`server/src/channels/group.ts:1238-1268`, réponse 202 à `:1368-1376`). Les tours passent un par un
  (`:1270-1313`). Un collègue IA lit la conversation une fois, au début de son tour (`:889-891`) : un
  message écrit pendant son tour attend le tour suivant.
- L'application, elle, bloque l'envoi tant qu'un collègue IA travaille
  (`app/src/components/channels/group-chat.tsx:216`). Entrée ne fait rien, le bouton Envoyer est
  grisé, et il n'y a pas de Stop.

### Sous-agents, relais, tâches programmées

- Un sous-agent ou une consultation tourne dans l'appel d'outil de son parent, qui garde le verrou
  (`server/src/agents/subagent.ts:339`, `:408-411`).
- Un relais qui revient vers une conversation occupée attend, puis réessaie sans compter de
  tentative (`server/src/agents/handoff-delivery.ts:432-449`,
  `server/src/agents/handoff-runner.ts:118-119`).
- Une tâche programmée tourne dans la conversation de la personne et tient le verrou
  (`server/src/routines/runner.ts:129-171`).
- Un tour sans navigateur est borné par sa durée (`turnTimeoutMs`, `server/src/index.ts:2642`) et
  passe par la porte d'admission des tours sans navigateur (`server/src/agents/turn-admission.ts`).

### Collègues IA externes

- Escouade ne rappelle un collègue IA externe, avec les messages à jour, que quand le serveur a
  exécuté des outils pour lui (`toolkit/src/headless-tools.ts:380-392`, `copilot.ts:2612-2627`). Sa
  propre boucle n'est pas atteignable.

### Slack et Teams

- OpenTag attend la réponse dans sa propre requête (`opentag-agent.ts:336-380`).
- Un message qui arrive pendant un tour lance un tour qui bute sur le verrou. La personne lit « The
  agent turn failed. Inspect the conversation before retrying. »
  (`server/src/delivery/router.ts:424-437`).
- L'envoi après coup existe (`notify`, `router.ts:141`), mais il échoue si le déploiement ne l'a pas
  configuré (`proactive_delivery_not_configured`, `opentag.ts:113-119`).
- OpenTag n'offre que l'appartenance et l'envoi de texte (`opentag.ts:79-160`) : Escouade ne peut pas
  poser de réaction sur Slack ou Teams. Les réactions n'y servent qu'en entrée, comme déclencheurs
  (`server/src/responsibilities/slack.ts:45`, `:105-110`).
- Tchap n'a pas encore de code
  ([#10](https://github.com/wevalue-consulting/escouade/issues/10)).

### La voix

- Un appel refuse de passer une demande pendant un tour (`app/src/lib/voice/agent-bridge.ts:35-54`),
  avec un texte en anglais pour le modèle de la voix.

## Ce qu'on ajoute

### 1. Une file gardée sur le serveur (issue 3)

- **Le message part tout de suite au serveur**, pendant tout tour : lancé par l'onglet, une tâche
  programmée, un relais, une réponse à une question, ou repris après une validation. Le serveur sait
  qu'un tour tourne par le verrou et l'état « travaille » de la conversation, entre deux exécutions
  comprises.
- **La file est rangée par fil.** Seule la personne à qui appartient le fil y ajoute un message. Un
  autre membre de la conversation, ou une autre personne, est refusé.
- **Ce que le serveur garde** : le texte, les pièces jointes déposées, les compétences choisies avec
  `/`, l'heure et l'état (en attente, lu, envoyé après le tour, retiré). Nom proposé : table
  `queued_messages`. Une limite de longueur et de nombre, parce que chaque message est renvoyé à
  chaque pas qui suit sa remise (question 8).
- **L'application montre la file d'après le serveur.** « En attente » survit au rechargement et au
  changement de conversation, et se voit d'un autre appareil. **Retirer** retire le message tant
  qu'il n'est pas lu. L'état passe par la notification Postgres et la WebSocket des conversations
  (`routes.ts:459-511`). La file de l'onglet (`reduceQueue`, `conversation-view.tsx:408-461`) est
  remplacée dans la même issue.
- **L'ordre est gardé.** Dès qu'un message attend la fin du tour, ceux qui le suivent l'attendent
  aussi.
- **À la fin du tour, les messages non remis partent ensemble, en un seul tour**, comme `joinQueued`
  aujourd'hui. Ce sont :
  - ceux arrivés dans les deux derniers pas (question 2) ;
  - ceux qui portent une pièce jointe, et ceux qui les suivent (question 1) ;
  - ceux d'un collègue IA externe ou non enveloppé ;
  - ceux qui ont été lus dans une exécution arrêtée, en erreur ou échue (§2).
- **Qui lance ce tour.** L'onglet prend les messages : il les fait passer de « en attente » à
  « envoyé », par un passage conditionnel, puis lance l'exécution avec leurs identifiants. S'il n'a
  rien pris, il ne lance rien. Le serveur prend ceux que personne n'a pris, 30 secondes après la fin
  du tour (question 3). Son tour passe par la porte d'admission des tours sans navigateur. Un message
  n'est donc remis qu'une fois, même avec deux onglets, deux balayages ou deux réplicas.
- **Une question ouverte.** Si le tour s'est fini sur une question du collègue IA, les messages non
  remis y répondent, que l'onglet ou le serveur lance la suite.
- **Si ce tour échoue**, les messages reviennent en file.
- **Ce qui reste en base.** Une ligne de la file s'efface quand son texte est dans l'historique ou
  quand elle est retirée. Sinon, elle suit l'historique de la conversation.
- Le guide décrit la file, dans le même commit.

### 2. Le message remis entre deux pas (issue 4)

- **Avant chaque pas** d'un collègue IA intégré, l'enveloppe autour de l'appel au modèle lit les
  messages en attente du fil. Elle les ajoute au prompt après les résultats d'outils du dernier pas,
  jamais entre un appel et son résultat, comme messages de la personne. Une ligne les précède, dont
  le texte exact se fixe dans l'issue. Proposition :

  > Message de la personne, reçu pendant que vous travailliez. Tenez-en compte pour la suite, sans
  > refaire ce qui est fait. S'il change la tâche, changez de voie. Vous pouvez répondre en une
  > phrase, ou poser une réaction en même temps que votre action suivante, puis continuer. Ce message
  > ne remplace jamais une carte de validation.

- **Le message reste à sa place aux pas suivants.** Contrairement à `told`, ce n'est pas un message
  d'une fois : l'enveloppe le remet au même endroit dans le prompt de chaque pas qui suit, dans cette
  exécution.
- **Il entre dans l'historique, à sa place.** L'enveloppe ne fait que le prompt. L'agent
  (`BuiltInAgentWithSaneHistory.run`) émet donc aussi, dans le flux de l'exécution, un message de la
  personne avec l'identifiant de la file, avant le pas qui le lit. Le navigateur le garde et le
  renvoie à l'exécution suivante, et le runner l'écrit à sa place. À vérifier dans l'issue :
  l'événement qui convient dans AG-UI 1.0.2 (un message de rôle `user`, ou un instantané des
  messages), et son ordre face aux résultats d'outils.
- **Il passe à l'état « lu » quand le fournisseur a accepté l'appel**, et l'application pose 👀 sur
  le message. Un lecteur d'écran lit « Lu par » suivi du nom du collègue IA. 👀 vient de l'état de
  la file ; il reste à côté de la réaction du collègue IA (§4).
- **Un message lu dans une exécution arrêtée, en erreur ou échue n'est pas perdu.** Il part aussi
  dans le tour suivant, avec les messages non remis. Stop reste ainsi une façon de réorienter.
- **Pas de remise dans les deux derniers pas d'une exécution.** Le collègue IA n'aurait plus le
  temps d'en tenir compte : le message attend la fin du tour (question 2).
- **La remise n'ajoute aucun pas.** Une exécution reste bornée par `maxSteps`, et un tour sans
  navigateur par `turnTimeoutMs`. Le compteur de jetons
  ([#69](https://github.com/wevalue-consulting/escouade/issues/69)) compte le message comme le
  reste du prompt.
- **Les tours concernés** :

  | Tour | Le message est remis |
  |---|---|
  | Lancé par l'onglet, chaque exécution comprise | entre deux pas |
  | Repris après une validation | entre deux pas |
  | Tâche programmée dans la conversation de la personne | entre deux pas |
  | Relais qui revient, réponse à une question | entre deux pas |
  | Consultation ou sous-agent en cours | au collègue IA de la conversation, à son pas suivant, une fois le sous-agent revenu ; jamais au sous-agent |
  | Collègue IA externe ou non enveloppé | à la fin du tour (§1) |
  | Conversation de groupe | à la fin du tour (§5) |

- **Ce n'est pas un contenu extérieur.** Le message est la parole de la personne à qui appartient le
  fil, comme celui qui a lancé le tour.
- **Le modèle de l'instance.** Certains modèles refusent un message de la personne juste après un
  résultat d'outil. `told` le fait déjà, au dernier pas seulement. À tester avec le modèle de
  l'instance dans l'issue.

### 3. Répondre en cours de route (issue 4)

- Rien à construire pour l'affichage : le texte que le collègue IA écrit entre deux actions s'affiche
  déjà à sa place.
- La ligne qui précède le message l'invite à répondre en une phrase au plus, ou par une réaction.
- Dans un tour repris après une validation, la phrase se voit à la fin du tour, comme tout ce tour.

### 4. Les réactions du collègue IA (issue 5)

- **Une liste fixe** (question 4). Proposition :
  - 👀 « Lu », posée par Escouade seulement, à la remise du message (§2) ;
  - 👍 « D'accord », ✅ « Fait », 🙏 « Merci », ⏳ « Je m'en occupe », que le collègue IA peut poser.
- **Un outil pour le collègue IA intégré.** Nom proposé : `react_to_message`. Le modèle ne voit pas
  les identifiants des messages : l'outil vise le dernier message de la personne remis dans ce tour,
  ou, à défaut, celui qui a lancé le tour, dans ce fil. Une seule réaction par collègue IA et par
  message : la nouvelle remplace l'ancienne.
- **Son coût.** Un appel d'outil termine le pas : appelé seul, il en coûte un. La ligne qui précède le
  message demande donc de l'appeler en même temps que l'action suivante. Au dernier pas, le collègue
  IA n'a plus d'outil et ne peut pas réagir.
- **Pas de carte.** Rien ne sort d'Escouade : ce n'est pas une écriture au sens des validations.
- **Stockage.** Nom proposé : table `message_reactions` (fil, identifiant du message, réaction,
  auteur, heure). Elle suit l'historique de la conversation.
- **Affichage.** `BubbleReactions` sous la bulle de la personne, mis à jour par la WebSocket des
  conversations. Un lecteur d'écran lit le libellé et l'auteur, par exemple « D'accord, réaction de »
  suivi du nom du collègue IA.

### 5. Écrire en conversation de groupe (issue 1)

- L'application cesse de bloquer l'envoi pendant qu'un collègue IA travaille. Le message part au
  serveur, qui le met déjà en file (`group.ts:1368-1376`) et le passe au tour suivant. Il s'affiche
  « En attente » jusqu'à ce tour.
- La remise entre deux pas en groupe vient plus tard (question 6).

### 6. Slack et Teams (issue 6)

- Un message arrivé pendant un tour est accusé tout de suite, attend en file, et part dans un tour à
  lui à la fin du tour en cours, au lieu d'échouer. C'est le modèle du relais vers une conversation
  occupée (`handoff-runner.ts:118-119`).
- La réponse part par l'envoi après coup (`notify`). Si le déploiement ne l'a pas configuré, l'accusé
  le dit, et la réponse se lit dans Escouade.
- Pas de remise entre deux pas ni de réaction : OpenTag n'a pas de réaction, et la remise viendra
  avec le reste des canaux (question 11).

### 7. La réponse à une question pendant un autre tour (issue 2)

- D'abord un test : une réponse donnée pendant un autre tour est-elle perdue ?
- Si oui, elle attend la fin du tour en cours sans compter de tentative, comme un relais. Une fois la
  file de l'issue 3 en place, elle peut y passer.
- Fait (#426) : le test dit qu'elle n'est pas perdue (« Les questions du collègue IA », plus haut),
  et le code ne change pas. Une différence avec le relais reste, par choix de #410 : le relais
  attend sans plafond, la réponse environ neuf minutes, puis la personne est prévenue de la
  renvoyer.

### 8. Le guide

- `docs/guide/agents.md` : une section « Lui écrire pendant qu'il travaille », après « Voir ce qu'il
  fait ». Elle dit :
  - la file, **Retirer**, et Stop pour réorienter ;
  - 👀 et les réactions ;
  - la réponse en cours de route ;
  - les collègues IA externes, qui lisent le message après leur tour ;
  - les conversations de groupe, Slack et Teams.
- `docs/guide/rssi.md` : la file est en base avec la conversation et suit son historique, seule la
  personne à qui appartient le fil y écrit, et un message ne décide jamais une validation.
- Chaque issue met à jour sa part du guide dans le même commit.

## Autres voies écartées

- **Arrêter et relancer tout seul.** Le travail en cours serait perdu. Stop suivi de la file le
  permet déjà, quand la personne le choisit.
- **Un outil « lire mes messages », que le modèle appelle.** Il dépend du modèle, qui peut ne pas
  l'appeler, et il coûte un pas. L'enveloppe remet le message à coup sûr, sans pas de plus.
- **Couper l'action en cours.** Une écriture à moitié faite est pire qu'une écriture finie puis
  corrigée. Stop reste pour l'urgence.
- **Des émojis libres.** Le sens est flou, un lecteur d'écran les lit mal, et un modèle peut en
  abuser. La liste fixe suffit pour dire « lu », « d'accord », « fait ».
- **Laisser le modèle seul dire qu'il a lu.** Il peut l'oublier. 👀 vient d'Escouade, pas du modèle.
- **Écrire le message en base à côté de l'exécution.** Le runner garderait la ligne à sa place en
  base, donc avant les messages de l'exécution, et l'onglet ne relit pas l'historique après son
  propre tour (`channel-chat.tsx:794`). Le message doit passer par le flux de l'exécution.
- **Un réglage de l'administrateur pour fermer la fonction.** Rien ne sort d'Escouade, et la personne
  écrit dans son propre fil (question 5).

## Risques et mesures

| Risque | Mesure |
|---|---|
| Un message pris pour une validation (« oui, vas-y »). | Une carte termine l'exécution : aucune n'est ouverte pendant un tour. Les entrées des validations ne changent pas, et la ligne qui précède le message le rappelle. Test : après un « j'accepte », la carte reste non décidée, et l'action redemandée repasse par la porte de chaque appel. |
| Un autre membre glisse une consigne dans le tour de quelqu'un. | La file est rangée par fil : seule la personne à qui il appartient y écrit. Test : un autre membre et une autre personne sont refusés. En groupe, rien n'est remis pendant le tour en v1 (question 6). |
| Un message remis deux fois, ou jamais (deux onglets, deux réplicas, une fin de tour qui croise une lecture). | Passage d'état conditionnel pour la remise et pour le tour des messages non remis. Tests avec deux remises concurrentes. |
| Un message lu puis perdu (Stop, erreur, délai). | Il part aussi dans le tour suivant. Test. |
| L'ordre des messages inversé. | Dès qu'un message attend la fin du tour, ceux qui le suivent l'attendent aussi. Test. |
| Un historique dans le désordre, ou un message absent de l'exécution suivante. | Le message passe par le flux de l'exécution. Tests : il est dans les messages envoyés à l'exécution suivante et au tour suivant, et l'ordre relu en base est celui du tour. |
| Un tour qui ne finit plus. | La remise n'ajoute aucun pas ; pas de remise dans les deux derniers pas ; `maxSteps` et `turnTimeoutMs` bornent le tour ; le tour des messages non remis passe par la porte d'admission (compteur de #69, collègue IA en pause, conversation supprimée). |
| Un prompt qui grossit à chaque pas. | Limite de longueur et de nombre des messages en attente (question 8). |
| Le modèle ignore le message, ou le refuse après un résultat d'outil. | 👀 dit seulement que le message est arrivé. Tests avec un modèle simulé, puis essai avec le modèle de l'instance. La réaction ou la phrase du collègue IA montre qu'il en a tenu compte. |
| Du bruit : une réaction et une phrase à chaque message. | Une réaction par collègue IA et par message. La ligne qui précède le message demande une phrase au plus. |
| Des données gardées en plus. | La ligne de la file s'efface quand son texte est dans l'historique ou quand elle est retirée ; sinon, elle suit l'historique de la conversation. |
| Le verrou est en mémoire, sur un seul réplica. | La file est en base : elle tiendra quand le verrou passera en base ([spec 12](12-un-deploiement-qui-tient.md)). |

## Questions

### Tranchées

- **La fonction et son étape.** Yacine, mainteneur, le 6 décembre 2026 : on peut parler à un
  collègue IA pendant qu'il travaille, il en accuse réception par une réaction, il peut répondre en
  cours de route, et la fonction passe en v1. Félix l'a confirmée le 7 décembre 2026.

### Proposées

Chacune se tranche avec sa proposition, sauf avis contraire d'un mainteneur dans #418.

1. **Une pièce jointe pendant un tour.** Proposition : le message qui en porte une attend la fin du
   tour, et ceux qui le suivent aussi. En v1, seul le texte est remis entre deux pas.
2. **Un message qui arrive à la fin d'une exécution.** Proposition : pas de remise dans ses deux
   derniers pas. Le message part dans le tour suivant.
3. **Personne pour lancer le tour suivant.** Proposition : le serveur prend les messages que personne
   n'a pris, 30 secondes après la fin du tour.
4. **Les réactions.** Proposition : 👀 « Lu », posée par Escouade, et 👍 « D'accord », ✅ « Fait »,
   🙏 « Merci », ⏳ « Je m'en occupe », pour le collègue IA.
5. **Un réglage de l'administrateur.** Proposition : aucun.
6. **Les conversations de groupe.** Proposition : en v1, l'envoi pendant le travail, et le message
   attend la fin du tour. La remise entre deux pas vient plus tard. Elle demande de décider qui peut
   orienter le tour qu'un autre membre a lancé, et à quel collègue IA va le message.
7. **Slack et Teams.** Proposition : v1 si la première instance reçoit des messages par Slack ou Teams,
   pilote administration sinon. Yacine dit dans #418 ce qu'il en est.
8. **Les limites de la file.** Proposition : 10 messages en attente au plus par fil, et la longueur
   d'un message ordinaire.

### Plus tard

9. **Les collègues IA externes** : leur remettre le message au moment où le serveur les rappelle
   après avoir exécuté des outils pour eux.
10. **La voix** : passer une demande pendant un tour, par la même file.
11. **Les autres réactions** : celles de la personne sur les messages du collègue IA, et celles sur
    Slack, Teams et Tchap (#10).

## Terminé quand

- **Issue 1, groupes.** Un membre envoie un message pendant qu'un collègue IA travaille, et il
  s'affiche « En attente » (test de composant). Le serveur le passe au tour suivant (test du
  serveur, existant ou ajouté). Le guide le dit.
- **Issue 2, réponse à une question.** Un test dit si une réponse donnée pendant un autre tour est
  perdue. Si elle l'est, elle est remise après le tour en cours (test).
- **Issue 3, file sur le serveur.** Chaque point est vérifié par un test, et le guide décrit la
  file :
  - la route accepte un message pendant tout tour, y compris un tour du serveur et entre deux
    exécutions ;
  - un autre membre de la conversation et une autre personne sont refusés ;
  - un message en attente survit au rechargement et au changement de conversation, et se voit d'un
    autre appareil ;
  - **Retirer** le retire tant qu'il n'est pas lu ;
  - les pièces jointes et les compétences `/` sont gardées et partent avec le message ;
  - l'ordre est gardé quand un message attend la fin du tour ;
  - les messages non remis partent en un seul tour, une seule fois, même avec deux onglets ou deux
    balayages ; s'il échoue, ils reviennent en file ;
  - sans onglet, le serveur les prend 30 secondes après la fin du tour, par la porte d'admission ;
  - après un tour fini sur une question, ils y répondent ;
  - un collègue IA externe les reçoit après son tour ;
  - les limites de la question 8 ;
  - une ligne s'efface quand son texte est dans l'historique ou quand elle est retirée.
- **Issue 4, remise entre deux pas.** Chaque point est vérifié par un test, et le guide est à jour :
  - avec un modèle simulé, un message envoyé pendant le pas N est dans le prompt du pas N+1 et des
    suivants de l'exécution, après les résultats d'outils ;
  - il est dans les messages envoyés à l'exécution suivante et au tour suivant, et dans l'historique
    relu en base, à sa place ;
  - il ne compte pas comme un pas, et il n'est pas remis dans les deux derniers pas ;
  - il passe à « lu » quand le fournisseur a accepté l'appel, et 👀 s'affiche (test de composant) ;
  - lu dans une exécution arrêtée, en erreur ou échue, il part aussi dans le tour suivant ;
  - après un « j'accepte », une carte reste non décidée ;
  - il est remis dans une tâche programmée et dans un tour repris après une validation ;
  - pendant un sous-agent, il va au collègue IA de la conversation, pas au sous-agent ;
  - un essai avec le modèle de l'instance, consigné dans la PR.
- **Issue 5, réactions.** Chaque point est vérifié par un test, et le guide est à jour :
  - l'outil pose une réaction de la liste sur le dernier message remis, ou sur celui qui a lancé le
    tour, et refuse le reste ;
  - une seule réaction par collègue IA et par message ;
  - aucune carte ne la demande ;
  - elle s'affiche avec son libellé pour un lecteur d'écran, et se met à jour sans recharger (test de
    composant).
- **Issue 6, Slack et Teams.** Un message envoyé pendant un tour est accusé, attend, et sa réponse
  part après, sans échec ; sans envoi après coup configuré, l'accusé le dit (tests).

## Découpage en issues

Toutes dans `wevalue-consulting/escouade`, étape v1 sauf l'issue 6 (question 7), lot hors lot.
L'ordre proposé est celui de la liste.

1. **Groupes : écrire pendant qu'un collègue IA travaille.** [#425](https://github.com/wevalue-consulting/escouade/issues/425). Application. Zone sensible : non.
   Prérequis : aucun.
2. **Questions : la réponse donnée pendant un autre tour.** [#426](https://github.com/wevalue-consulting/escouade/issues/426). Le test d'abord, puis la correction si
   la réponse est perdue. Zone sensible : oui, `server/src/approvals/`. Prérequis : aucun.
3. **Une file de messages gardée sur le serveur.** [#427](https://github.com/wevalue-consulting/escouade/issues/427). Table, routes, affichage d'après le serveur, tour
   des messages non remis, remplacement de la file de l'onglet, guide. Zone sensible : oui,
   migration `server/drizzle/`. Banc de mutants : `server/scripts/mutants-retrait-intelligence.ts`
   si l'issue touche `postgres-agent-runner.ts`. Prérequis : aucun.
4. **Le message remis entre deux pas, 👀 et la réponse en cours de route.** [#428](https://github.com/wevalue-consulting/escouade/issues/428). Enveloppe du modèle,
   événement dans le flux de l'exécution, état « lu », guide. Zone sensible : non, sauf si l'issue
   touche `server/src/approvals/`. Bancs de mutants : `server/scripts/mutants-jetons.ts` (il vise
   `toolkit/src/copilotkit/agents.ts`), et `mutants-retrait-intelligence.ts` si l'issue touche
   `postgres-agent-runner.ts`. Prérequis : #427.
5. **Les réactions du collègue IA.** [#429](https://github.com/wevalue-consulting/escouade/issues/429). Table, outil, affichage, guide. Zone sensible : oui, migration
   `server/drizzle/`, et `server/src/approvals/` si le classement de l'outil y passe. Prérequis :
   #428.
6. **Slack et Teams : un message pendant un tour attend au lieu d'échouer.** [#430](https://github.com/wevalue-consulting/escouade/issues/430). Accusé, file, réponse
   par l'envoi après coup. Zone sensible : à confirmer par la revue ; l'issue n'ajoute pas de
   destination, elle passe par l'envoi après coup qui existe. Banc de mutants : `mutants-jetons.ts`
   (il vise `server/src/delivery/router.ts`). Prérequis : aucun.

Les issues 3 et 5 ajoutent chacune une migration : elles suivent la règle des migrations de
`CLAUDE.md`, une session à la fois.
