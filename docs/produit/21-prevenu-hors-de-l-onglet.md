<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 21 · Être prévenu hors de l'onglet : courriel, puis Tchap

Statut : proposée, **accord de Félix le 8 décembre 2026**. Écrite le 8 décembre 2026
([#727](https://github.com/wevalue-consulting/escouade/issues/727)), après l'analyse des deux
produits de référence d'OpenBot, Grok Bot et Dots. Relue le même jour par un agent qui ne l'avait
pas écrite (« à corriger » : un bloquant sur la liaison Tchap, dix-neuf corrections), puis corrigée.
Décision de Yacine, mainteneur, le 8 décembre 2026, **avec l'accord de Félix le 8 décembre 2026** :
écrire cette spec, palier C, le courriel en v1 et Tchap au pilote administration. Elle passe avant
les specs 19 (réagir à ce qui arrive,
[#725](https://github.com/wevalue-consulting/escouade/issues/725)) et 20 (un travail de fond,
[#726](https://github.com/wevalue-consulting/escouade/issues/726)), qui lancent du travail sans la
personne et en dépendent. Les références au code sont relues sur `main` au commit `12d535a`.

Étape (proposée) : v1 pour le courriel (issues 1 et 2), pilote administration pour Tchap (issues 3
à 5). Lot : hors lot pour le courriel, briques publiques pour Tchap. Palier : C.

## Pourquoi

Un collègue IA a fini, attend une validation, pose une question ou demande une connexion ; une
tâche programmée a échoué. Aujourd'hui, seule une page d'Escouade ouverte le sait :

- les notifications partent de la page elle-même, et s'arrêtent avec l'onglet : « there is no web
  push » (`app/src/lib/notifications/permission.ts:7-11`, `show.ts:61`). Le guide le dit
  (`docs/guide/agents.md:1401-1404`) ;
- le serveur sait prévenir, mais seulement par Slack, Teams, SMS ou l'application mobile, que la
  spec 09 a fermés. « Escouade ne vous écrit nulle part ailleurs tant que votre administration n'a
  configuré aucun canal » (`docs/guide/agents.md:1398-1399`) ;
- pendant une tâche qui tourne sans la personne, le lien du formulaire privé de connexion ne part
  que par ces canaux. Sans canal, rien ne la prévient (`docs/guide/agents.md:833-837`). Au bout de
  15 minutes, la demande se ferme seule et le collègue IA continue en sachant que personne ne
  s'est connecté (`docs/guide/agents.md:862-867`, `server/src/passwords/service.ts:156`) : la tâche
  se fait sans ce site, alors que la personne aurait pu se connecter.

Les specs 19 et 20 vont lancer du travail sur un courriel reçu, un fichier déposé, ou pour des
heures. Sans avis hors de l'onglet, un tour qui attend une carte attendra sans que personne le
sache.

Les deux produits de référence préviennent sur le téléphone. L'un fait passer une demande en
attente sur le téléphone après quelques minutes
([docs.grok.com, réglages et notifications](https://docs.grok.com/grok-bot/settings-and-notifications),
consulté le 8 décembre 2026) ; l'autre envoie, par SMS, une demande de validation sous la forme
d'un lien vers son application
([learn.chatgpt.com, canaux](https://learn.chatgpt.com/docs/dots/channels), consulté le
8 décembre 2026). Escouade n'a ni application mobile, ni SMS, ni Slack, ni Teams (spec 09). Il
reste deux chemins souverains : le courriel de l'administration, que tout agent a, et Tchap, la
messagerie de l'État, réservée aux agents publics. D'où l'ordre : le courriel d'abord, pour tout le
monde ; Tchap ensuite, pour les agents publics.

## Objectifs et non-objectifs

Objectifs :

1. **Un avis par courriel** quand un collègue IA attend la personne (validation, question,
   connexion) ou n'a pas pu finir une tâche, onglet fermé.
2. **Un courriel qui ne porte qu'un lien** vers Escouade, avec le genre d'avis et le nom du
   collègue IA. Jamais le texte d'une conversation, d'une question ni d'une action.
3. **Des défauts sobres**, et le choix de la personne : ce qu'elle reçoit, collègue IA par collègue
   IA et genre par genre.
4. **Le lien de connexion d'une tâche programmée arrive**, par courriel, tant que la demande est
   ouverte.
5. **Tchap** (pilote) : relier son compte en prouvant qu'on le tient, recevoir les mêmes avis,
   écrire à un collègue IA, répondre à ses questions, et décider une carte quand Tchap la montre en
   entier.
6. **Rien ne sort sans une variable de l'exploitant**, et chaque envoi est au registre.
7. **Un seul chemin pour les specs 19 et 20** : leurs avis passent par les mêmes genres et les mêmes
   réglages, sans canal de plus.

Non-objectifs :

- Web Push, les applications mobiles, Slack, Teams et les SMS (« Autres voies écartées »).
- Répondre à un collègue IA par courriel, ou décider une carte depuis un courriel. Le courriel ne
  sert qu'aux avis : il ne rouvre pas « Vous joindre », contrairement à ce que prévoyait la spec 09
  (`docs/produit/09-retirer-le-non-retenu.md:91-94`). Tchap le rouvre.
- Envoyer le contenu d'une conversation par courriel, même résumé.
- Prévenir une autre personne que celle de la conversation. L'avis aux référents d'un collègue IA
  de service est porté par la spec 22
  ([#728](https://github.com/wevalue-consulting/escouade/issues/728)), sur les transports de
  celle-ci.
- Les salons Tchap à plusieurs personnes, les pièces jointes envoyées depuis Tchap, la voix :
  plus tard.

## Ce qui existe déjà

### Dans le navigateur

- La page lève une notification quand un collègue IA répond ou commence à attendre la personne, si
  elle est hors de vue (`app/src/lib/notifications/reply-notice.ts:14-19`,
  `useAttentionNotifications`, `app/src/components/bot-profile/attention.tsx:217`). Les comptes
  de « Vous attendent » sont les mêmes (`attention.tsx:19-50`) : questions, validations, relais en
  panne, tâches à relire ou en échec.
- Aucun service worker : `app/public/` ne sert que le manifeste, les polices et les icônes, et
  `app/src/` n'appelle jamais `navigator.serviceWorker`. L'application s'installe depuis le
  navigateur (`docs/guide/agents.md:82-89`), mais ne reçoit rien fermée.

### Sur le serveur : un routeur d'envois hérité, sans transport ouvert

L'amont a laissé un routeur complet, que la spec 09 a laissé sans transport :

- `notify` (`server/src/delivery/router.ts:141-204`) écrit une ligne d'envoi par liaison (Slack,
  Teams, SMS) et par appareil (push), avec une clé de dédoublonnage, puis une file de travail les
  envoie (`delivery.outbound`, `router.ts:51-59`). Une reprise après un arrêt n'envoie donc pas
  deux fois.
- `notify` est appelé, avec le genre :
  - `decision` : une validation (`server/src/approvals/wiring.ts:139-150`) ;
  - `question` : une question (`server/src/agents/coordination-wiring.ts:320-333`) et une demande
    de connexion (`server/src/passwords/resume.ts:131-170`) ;
  - `progress` (le genre `reply` du routeur) : la réponse d'un objectif
    (`server/src/responsibilities/wiring.ts:190-198`), un suivi que le collègue IA s'est programmé
    (`server/src/agents/wake-up.ts:508-515`), l'avis d'un passage de relais tombé après l'accord du
    propriétaire (#511, `coordination-wiring.ts:84-91`), l'avis de première utilisation d'un accord
    de connexion (spec 13, `passwords/resume.ts:214-222`), l'avis d'une reprise coupée et le
    résultat d'une décision prise hors de l'application (`server/src/approvals/resume-sweep.ts:709`,
    `:1163`), la suite d'une réponse donnée hors de l'application
    (`server/src/approvals/person-response-sweep.ts:228`).
- Le genre `attention`, ce que les points de suivi ont trouvé, passe par une autre fonction,
  `notifyAttention` (`router.ts:221-271`).
- **Pas de tâche programmée.** Son premier échec après une réussite s'écrit dans la conversation ;
  du deuxième au neuvième, seule la ligne d'exécution les garde ; au dixième, elle s'arrête et le
  dit dans la conversation (`server/src/routines/runner.ts:52-56`, `:281-293`).
- Le texte envoyé porte du contenu : la réponse entière d'un objectif
  (`responsibilities/wiring.ts:197`), la question posée (`coordination-wiring.ts:329`), l'action à
  valider (`approvals/wiring.ts:150`), le site d'une connexion (`passwords/resume.ts:166`) ou d'un
  accord (`:205`). C'était fait pour une messagerie reliée à la personne ; ce n'est pas ce qu'on veut
  dans un courriel.
- Chaque collègue IA a son réglage « Notifications » : Tout, Seulement quand il a besoin de moi, Rien
  (`app/src/components/bot-profile/profile.tsx:59-63`, `server/src/agents/lifecycle.ts:31`).
- Chaque personne range ses nouvelles par genre (`progress`, `decision`, `question`, `attention`) et
  par transport (`slack`, `teams`, `sms`, `push`) (`lifecycle.ts:36-49`). Un genre sans ligne va
  partout (`lifecycle.ts:325-335`), et une lecture des réglages qui échoue laisse tout passer, même
  « Rien » (`lifecycle.ts:413-423`, `:441-448`).
- Paramètres > Notifications cache « Où vont les nouvelles » tant qu'aucun canal n'est disponible
  (`app/src/components/settings/update-routing.tsx:93` ; spec 09, `:303`) ; la disponibilité vient
  de `/api/delivery` (`server/src/delivery/routes.ts:101-106`). Le banc
  `server/scripts/mutants-ecrans-masques.ts` garde ce masquage et celui de « Vous joindre »
  (`:141-198`).
- Chaque envoi, échec ou message reçu s'écrit au registre : `delivery.sent`, `delivery.failed`,
  `delivery.received` (`server/src/index.ts:2736-2751`).
- Une personne écartée ne reçoit déjà plus rien : le routeur refuse sa portée
  (`server/src/delivery/scope.ts:38-39`, `router.ts:151-152`).
- **Deux façons de relier une messagerie.** Slack et Teams : Escouade montre un code, que la
  personne envoie depuis la messagerie ; le compte qui l'envoie devient la liaison, pour une seule
  conversation (`server/src/delivery/routes.ts:118-137`). Le SMS fait l'inverse : Escouade envoie un
  code au numéro, et la personne le tape dans Escouade (`routes.ts:142-198`), ce qui prouve qu'elle
  tient le numéro. Une liaison porte une conversation fixe (`server/src/db/schema/delivery.ts:19-35`)
  et est unique par transport, espace et identité (`delivery.ts:50-54`).
- **Une carte décidée depuis une messagerie** : une action fermée ne s'y autorise que si la carte la
  montre en entier ; une action qui porte un avertissement à lire d'abord ne s'y autorise jamais ;
  refuser reste possible. Une action non fermée s'y autorise même coupée (#104, #471,
  `server/src/delivery/opentag-agent.ts:569-583`, relu au moment de la décision, `:712-730`).

### Le courriel

- Escouade n'envoie aucun courriel de lui-même. L'application Messagerie (#5) envoie avec l'accès
  de chaque personne, rangé au coffre, après une carte, et seulement vers les domaines de
  l'organisation (`server/src/plugins/messagerie-config.ts:7-25`, `docs/guide/rssi.md:52`). Elle
  agit pour la personne ; elle ne la prévient pas.
- La spec 09 range « le courriel IMAP/SMTP » parmi les canaux retenus pour joindre une personne
  (`09:91-94`). #5 a livré l'application, pas ce canal.
- L'adresse d'un compte est toujours là (`users.email`, non nulle,
  `server/src/db/schema/core.ts:66`) ; ce qui compte est `email_verified` (`core.ts:69`), que
  ProConnect pose (`server/src/auth/proconnect.ts:164-167`), pas forcément les autres
  fournisseurs. Les comptes jetables du bac à sable public n'ont pas d'adresse réelle (spec 04).
- Les accès gardés au coffre ont un genre, une énumération Postgres (`credential_kind`,
  `core.ts:37-62`) ; la Messagerie range ceux des personnes sous `mcp_user_token`
  (`server/src/plugins/messagerie-coffre.ts:34`).
- Le lien d'une demande de connexion se construit avec `OPENBOT_APP_URL`, facultative
  (`server/src/config.ts:357-361`) ; sans elle, le lien est relatif (`passwords/resume.ts:152-154`).
  La page `/sign-in/<demande>` est derrière la connexion d'Escouade
  (`app/src/routes/_authed/sign-in/`). Seul un tour sans navigateur demande que ce lien parte
  (`server/src/computer/headless-tools.ts:307`) ; dans une conversation ouverte, le formulaire
  s'ouvre à l'écran.
- Un seul serveur tourne par base : un second refuse de démarrer
  (`server/src/verrou-instance.ts:4-13`, #198). Plusieurs réplicas, c'est #13, plus tard.

### Tchap

- Aucun code (spec 14, `:236-237`). [#10](https://github.com/wevalue-consulting/escouade/issues/10)
  demande un canal Tchap sur le modèle des canaux existants, et le tient terminé quand un agent
  écrit à un collègue IA dans un salon Tchap de test et reçoit sa réponse.
- La spec 09 dit que Tchap rouvrira la ligne « Vous joindre » d'un collègue IA (`:302`) et
  « Où vont les nouvelles » (`:93-94`).
- La spec 14, question 7, laisse Slack et Teams à la première instance qui s'en servirait
  (`:457-458`) ; la spec 15, question 16, met Tchap à plus tard, avec la même conversation par
  collègue IA (`:550`).
- La spec 14 garde sur le serveur les messages écrits pendant un tour (#427) et les remet entre deux
  pas (#428). La spec 15 tient un pointeur vers le sujet en cours avec chaque collègue IA (#505).

## Ce qu'on ajoute

### 1. Le relais SMTP de l'instance (issue 1)

- **Fermé par défaut.** L'exploitant l'ouvre en écrivant l'adresse du relais SMTP de son
  administration et l'adresse d'expédition (noms proposés : `NOTIFICATIONS_SMTP_URL`,
  `NOTIFICATIONS_EXPEDITEUR`). Le chiffrement est exigé comme pour la Messagerie : TLS, ou STARTTLS
  obligatoire ; le clair, seulement pour un hôte nommé dans `MCP_ALLOWED_HOSTS`.
- **Une adresse d'application absolue, en https, est exigée.** Sans `OPENBOT_APP_URL` en https, le
  relais SMTP ne s'ouvre pas, et le démarrage dit pourquoi, dans un avertissement en français : un
  lien relatif dans un courriel ne mène nulle part.
- **L'accès au relais SMTP**, s'il en faut un, va au coffre du déploiement, sous un genre qui existe
  déjà (`connector`, proposé, question 1) ; un genre nouveau demanderait une migration de
  `credential_kind`.
- **Un seul destinataire possible** : l'adresse du compte de la personne, si elle est vérifiée
  (`email_verified`). Aucune adresse ne se saisit. Si l'exploitant nomme des domaines (nom proposé :
  `NOTIFICATIONS_DOMAINES`, facultatif), seules les adresses de ces domaines reçoivent (question 7).
- **Un transport de plus dans le routeur** (nom proposé : `email`) : même ligne d'envoi, même clé de
  dédoublonnage, même file, même registre. Le routeur ne prend pas le texte qu'on lui passe pour ce
  transport (point 2).
- **Ses défauts arrivent avec lui** : dès l'issue 1, un genre sans ligne suit, pour le courriel, le
  tableau du point 3, et non « partout ». Livrée seule, l'issue 1 n'envoie que `decision` et
  `question`.
- **Il échoue fermé.** Si la lecture des réglages échoue, rien ne part par courriel : l'avis reste
  dans l'application. Seuls les transports internes gardent l'échec ouvert d'aujourd'hui.
- La ligne « Courriel de l'instance » s'ajoute à « Ce qui sort du déploiement »
  (`docs/guide/rssi.md:22`), avec ce qui sort : le nom du collègue IA, le genre d'avis, l'heure,
  l'adresse de l'instance.

### 2. Ce que dit le courriel (issues 1 et 2)

Un texte fixe, écrit par Escouade, jamais par le modèle, en texte brut : ni image distante, ni
pixel de suivi, ni lien autre que celui de l'instance.

| Genre | Objet | Le lien mène à |
|---|---|---|
| `decision` | « Subventions attend votre validation » | la page du collègue IA, où attend la carte |
| `question` | « Subventions vous pose une question » | la conversation |
| `question` (connexion) | « Subventions doit se connecter à un site pour continuer » | `/sign-in/<demande>` |
| `failure` | « Subventions n'a pas pu finir une tâche » | la conversation |
| `progress` | « Subventions a répondu » | la conversation |
| plusieurs avis | « Vos collègues IA vous attendent », puis les nombres : « 2 validations, 1 question » | l'écran Collègues IA, « Vous attendent » |

- Le corps répète l'objet, donne le lien et l'adresse de l'instance en clair, et dit d'où vient le
  courriel.
- Le lien ne porte aucun jeton : la personne se connecte comme d'habitude, par ProConnect.
- Le pied dit : « Avant de saisir un identifiant, vérifiez que la barre d'adresse montre
  <adresse de l'instance>. » Le guide de l'agent le dit aussi (point 9).
- Le nom du collègue IA tient sur une seule ligne d'en-tête, sans caractère de contrôle, comme les
  champs de la Messagerie (#298).
- En-têtes : `Auto-Submitted: auto-generated`, et une adresse d'expédition qui ne reçoit pas de
  réponse.

Jamais dans le courriel : le texte d'une conversation, d'une réponse, d'une question, l'action à
valider et ses champs, le site d'une connexion ou d'un accord, le nom d'un fichier (question 2).

### 3. Ce qui part par courriel, et quand (issue 2)

| Ce qui arrive | Genre (code) | Par courriel, par défaut |
|---|---|---|
| Un collègue IA attend une validation | `decision` | oui |
| Il pose une question, ou demande une connexion | `question` | oui |
| Il n'a pas pu finir une tâche (tâche programmée, et plus tard les specs 19 et 20) | `failure` (proposé) | oui |
| Il a fini, il a répondu ; l'avis d'un accord (spec 13), d'un relais ou d'une reprise | `progress` | non |
| Ce que les points de suivi ont trouvé (`notifyAttention`) | `attention` | non |

- **Le réglage de chaque collègue IA s'applique d'abord** : « Rien » n'envoie aucun courriel,
  « Seulement quand il a besoin de moi » n'envoie pas `progress`.
- **Les relais en panne et les tâches à relire** comptent dans « Vous attendent », mais ne
  partent pas par courriel par défaut : ils arrivent en `progress`.
- **Seulement ce qui attend encore.** Une validation ou une question part si elle est encore ouverte
  5 minutes après (question 4). Escouade ne lit pas si la personne a un onglet ouvert : elle reçoit
  aussi le courriel si elle n'a pas répondu dans ces 5 minutes.
- **La demande de connexion part tout de suite, hors plafond** : elle ne vit que 15 minutes, et un
  envoi retenu pourrait arriver après sa fermeture.
- **Au plus un courriel par quart d'heure et par personne**, connexions mises à part. Ce qui arrive
  entre-temps est regroupé dans le suivant (« plusieurs avis », point 2). Ce qui a été décidé
  entre-temps n'y figure plus.
- **Les tâches programmées préviennent** selon la règle qu'elles suivent déjà dans la
  conversation : un avis au premier échec après une réussite, un à l'arrêt après dix échecs, rien
  entre les deux (question 5).
- **Les specs 19 et 20** envoient leurs avis par ces genres : un tour déclenché ou un travail de
  fond qui attend la personne est une `decision` ou une `question`, son échec un `failure`, sa fin un
  `progress`.
- Le délai et le regroupement se tiennent dans le routeur, pas dans `server/src/approvals/` : les
  appels de `notify` des validations ne changent pas.

### 4. Le lien de connexion d'une tâche (issue 2)

- La demande de connexion appelle déjà le routeur (`passwords/resume.ts:131-170`). Avec le courriel,
  son lien arrive, sans le site, qui se lit sur le formulaire une fois connecté à Escouade.
- L'avis de première utilisation d'un accord (spec 13) est un `progress` : il ne part pas par
  courriel par défaut, et ne porterait de toute façon pas le site.
- Le guide (`docs/guide/agents.md:833-837`, `:860-867`) dit que le lien part aussi par courriel, et
  qu'il faut vérifier l'adresse avant de saisir un identifiant.

### 5. Paramètres > Notifications (issue 2)

- « Où vont les nouvelles » réapparaît quand le relais SMTP est ouvert, avec une colonne
  **Courriel**, et l'adresse où partent les avis. Une adresse non vérifiée, ou hors des domaines
  nommés, est dite telle, et rien n'y part.
- Une case par genre, et **Ne rien recevoir par courriel**.
- Le banc `mutants-ecrans-masques.ts` se met à jour dans la même PR.
- Les textes suivent le glossaire : « courriel », jamais « e-mail ».

### 6. Tchap : le compte de l'instance, et relier le sien (issue 3)

- **Fermé par défaut.** L'exploitant ouvre Tchap en écrivant l'adresse du serveur Tchap et les
  domaines de serveurs admis (noms proposés : `TCHAP_HOMESERVER_URL`, `TCHAP_DOMAINES`). Le jeton du
  compte de l'instance va au coffre, sous un genre existant. Le compte est demandé à l'opérateur de
  Tchap (question 13).
- **Un nouveau modèle de liaison.** Une liaison d'aujourd'hui porte une conversation fixe ; Tchap
  demande autre chose : **un compte relié par personne** (unique : un compte Tchap ne se relie qu'à
  une personne), et **un salon par personne et par collègue IA**, au nom du collègue IA, créé par le
  compte de l'instance (question 8). La conversation se lit à la réception : le message va au sujet
  en cours avec ce collègue IA (pointeur de #505). Tables proposées : `tchap_comptes`,
  `tchap_salons` ; elles demandent une migration.
- **Escouade appelle Tchap, Tchap n'appelle pas Escouade** : le serveur lit les messages par une
  connexion sortante. Un seul serveur tourne par base (#198) ; un verrou de lecture ne servira
  qu'avec plusieurs réplicas (#13). Les messages reçus se dédoublonnent, pour qu'une reprise ne les
  traite pas deux fois.
- **Relier son compte prouve qu'on le tient**, dans le sens du SMS (questions 9 et 10) :
  1. dans Paramètres > Notifications, la personne écrit son adresse Tchap ;
  2. un compte d'un serveur hors de `TCHAP_DOMAINES` est refusé tout de suite ;
  3. le compte de l'instance l'invite dans un salon direct et y envoie un code à usage unique,
     valable 10 minutes ;
  4. elle tape ce code dans Escouade, dans la session où elle a commencé ;
  5. Escouade affiche « Relié à <adresse Tchap> », avec **Délier**.

  Un tiers qui lirait le code ne peut pas s'en servir : il se tape dans la session Escouade de la
  personne, pas depuis Tchap. La ligne « Vous joindre » d'un collègue IA ouvre ensuite son salon.
- **Délier** depuis Escouade, ou en quittant le salon. Une personne écartée ne reçoit déjà plus
  rien (point « Sur le serveur ») ; ses messages Tchap sont refusés de même, et sa liaison est retirée
  avec son compte.
- La liaison, son retrait et chaque refus s'écrivent au registre. Un message d'un compte inconnu
  n'obtient aucune réponse ; le registre en garde une ligne par compte et par jour au plus, pour
  qu'un inconnu ne puisse pas le remplir.
- La ligne « Tchap » s'ajoute à « Ce qui sort du déploiement » : ouvrir Tchap, c'est accepter que
  les conversations des personnes qui le relient passent par le serveur Tchap.
- Le banc `mutants-ecrans-masques.ts` se met à jour dans la même PR (« Vous joindre »).

### 7. Tchap : les avis, et écrire à un collègue IA (issue 4)

- **Les mêmes genres et les mêmes réglages** que le courriel, avec une colonne **Tchap**. Par
  défaut : `decision`, `question`, `failure` et `progress` (la personne a choisi d'y parler). Le
  même échec fermé qu'au point 1.
- **Le salon est la conversation avec le collègue IA** (spec 15) : ce que la personne y écrit va au
  sujet en cours, la réponse revient dans le salon et dans Escouade. Le formulaire de connexion ne
  s'ouvre jamais dans Tchap : le salon reçoit son lien, comme le courriel.
- **Répondre à une question** : une réponse Matrix au message de la question y répond ; tout autre
  message est un nouveau message au sujet en cours (question 15).
- **Pendant un tour**, le message va à la file du serveur de la spec 14 et se remet entre deux pas ;
  Escouade pose 👀 sur le message Tchap quand le collègue IA l'a lu (question 14).
- **Les droits ne changent pas** : un tour lancé depuis Tchap est celui de la personne, avec ses
  droits, ses règles et ses cartes. Le cloisonnement (spec 17) non plus : le salon est à une seule
  personne.
- Chaque message reçu s'écrit au registre (`delivery.received`) avec l'adresse Tchap.
- Une pièce jointe envoyée dans Tchap n'est pas lue ; le collègue IA répond qu'elle se dépose dans
  Escouade (question 12).

### 8. Tchap : décider une carte (issue 5)

- La carte arrive dans le salon du collègue IA : le collègue IA, l'action, ses champs, avec l'aperçu
  qui masque déjà les secrets (`approvalPreview`).
- **Elle se décide par une réaction** : ✅ pour autoriser une fois, ❌ pour refuser (question 11).
  « Toujours ici » ne s'offre jamais dans Tchap. Seule compte une réaction :
  - du compte relié de la personne ;
  - posée dans le salon de la carte ;
  - sur le message de la carte qu'Escouade a envoyé et enregistré.

  La première réaction valide décide ; la retirer ensuite ne défait rien ; une réaction sur une
  carte déjà décidée ne fait rien. Le salon reçoit le résultat.
- **La règle de #104 et #471 vaut** : une action fermée que Tchap ne montre pas en entier, ou une
  action qui porte un avertissement à lire d'abord, arrive sans choix d'autorisation, avec le lien
  vers Escouade ; refuser reste possible. La règle se relit au moment de la décision.
- **La confiance dans le serveur Tchap** : l'expéditeur d'une réaction est celui que le serveur
  Tchap atteste, comme Escouade croyait Slack et Teams. Une carte ne demande pas un appareil vérifié
  au pilote (question 12 bis, à trancher avec la revue croisée de l'issue 5).
- Le registre nomme qui a décidé (`tchap:<adresse>`), comme pour les autres messageries.

### 9. Le guide

- `docs/guide/agents.md` : Notifications (`:1388-1414`), la connexion pendant une absence
  (`:833-837`, `:860-867`) avec la consigne de vérifier l'adresse, Tchap.
- `docs/guide/administrateurs.md` : ouvrir le relais SMTP, ouvrir Tchap.
- `docs/guide/rssi.md` : deux lignes à « Ce qui sort du déploiement ».
- `docs/configuration.md` : les variables.

## Autres voies écartées

1. **Web Push.** Le navigateur reçoit ses notifications par le service de push de son éditeur
   (Google, Mozilla, Apple, Microsoft) : chaque avis, même chiffré, passe hors du déploiement, chez
   un tiers que l'exploitant ne choisit pas. C'est la raison qui ferme déjà les notifications
   mobiles par Expo (`docs/guide/rssi.md:54`). La spec 09 n'en parlait pas.
2. **Rouvrir Slack, Teams, les SMS ou l'application mobile.** Écartés par la spec 09 : services
   hors UE, ou client qu'Escouade ne livre pas.
3. **Le contenu dans le courriel.** Un courriel se transfère, s'archive et se lit hors d'Escouade ;
   la décision et sa trace restent dans Escouade.
4. **Décider ou répondre par courriel.** Une réponse à un courriel prouve mal qui l'a écrite, et la
   carte n'y serait pas montrée comme dans Escouade.
5. **Envoyer l'avis avec la boîte de la personne** (Messagerie, #5). Un avis de l'instance ne doit
   pas dépendre de l'accès personnel de chacun au coffre, ni exister seulement là où la Messagerie
   est ouverte.
6. **Relier Tchap par un code montré dans Escouade et envoyé depuis Tchap**, comme Slack et Teams.
   Le code prouve seulement que l'expéditeur l'a vu : un tiers à qui la personne le montre
   deviendrait le compte relié, recevrait ses avis, écrirait à ses collègues IA et déciderait ses
   cartes.
7. **Relier Tchap par l'adresse du compte**, en déduisant l'adresse Tchap de l'adresse ProConnect.
   Une correspondance d'adresses n'est pas une preuve.
8. **Reprendre les liaisons d'aujourd'hui.** Une liaison porte une conversation fixe : il en faudrait
   une par sujet, et le salon ne suivrait pas le sujet en cours.
9. **Un compte Tchap par collègue IA.** Autant de comptes à demander à l'opérateur ; un salon par
   collègue IA, au nom du collègue IA, se lit aussi bien.
10. **Un pont installé sur le serveur Tchap.** Il demande la main sur le serveur de l'opérateur ;
    une instance ne l'a pas.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Un faux courriel imite Escouade, avec un lien vers un faux formulaire de connexion. | Le lien ne mène qu'à l'adresse de l'instance, écrite en clair dans le courriel, sans jeton ; le formulaire n'est atteint qu'après la connexion habituelle à Escouade ; le pied du courriel et le guide disent de vérifier l'adresse avant de saisir un identifiant. |
| Trop de courriels, et des avis qu'on ne lit plus. | Défauts limités à ce qui attend la personne ; 5 minutes de délai ; un courriel par quart d'heure au plus, connexions mises à part ; le réglage de chaque collègue IA ; tout couper en une case. |
| Le courriel laisse fuir le contenu. | Texte fixe, sans contenu, en texte brut ; un test vérifie que le corps ne contient rien de la conversation, de la question ni de l'action. |
| Une boîte hors de l'organisation reçoit les avis. | Seule une adresse vérifiée reçoit ; l'exploitant peut nommer ses domaines ; le guide du RSSI dit ce qui sort. |
| La lecture des réglages échoue et tout part, même « Rien ». | Pour le courriel et Tchap, l'échec est fermé : rien ne part. Testé. |
| Le relais SMTP est en panne. | La ligne d'envoi est retentée par la file, l'échec écrit `delivery.failed` ; tout reste dans « Vous attendent ». |
| Le code de liaison Tchap est montré à un tiers, ou le mauvais compte est relié. | Le code part vers le compte Tchap et se tape dans la session Escouade de la personne ; l'écran nomme le compte relié ; **Délier** en un geste ; la liaison est au registre. |
| Le compte Tchap de la personne est volé : le voleur écrit à ses collègues IA et décide ses cartes. | Chaque écriture reste soumise aux règles et aux cartes ; une action fermée coupée, ou avec avertissement, ne se décide que dans Escouade ; « Toujours ici » jamais ; chaque message et chaque décision portent l'adresse Tchap au registre ; la personne délie. |
| L'expéditeur est celui qu'affirme le serveur Tchap, même depuis un appareil non vérifié dans un salon chiffré. | Confiance dans le serveur Tchap, comme dans Slack et Teams ; l'appareil vérifié reste une question (12 bis), à trancher avec la revue croisée de l'issue 5. |
| Une réaction est retirée après la décision, ou posée dans un autre salon en visant le message de la carte. | La première réaction valide décide, un retrait ne défait rien ; seule compte une réaction du compte relié, dans le salon de la carte, sur le message enregistré. |
| Tchap chiffre les échanges privés : le compte de l'instance doit tenir ses clés. | Ses clés sont chiffrées en base par `KEY_ENCRYPTION_KEY` ; l'issue 3 se teste sur un serveur Matrix de test avec chiffrement (question 13). |
| Les conversations relues dans Tchap passent par le serveur Tchap. | Tchap s'ouvre par une variable de l'exploitant, avec sa ligne au guide du RSSI ; Tchap est opéré par l'État pour les agents publics. |
| Une carte décidée deux fois, dans Tchap et dans Escouade. | La décision reste celle du service des validations : la seconde trouve la carte décidée et le dit. |
| Un inconnu écrit au compte de l'instance, en masse. | Aucune réponse ; au plus une ligne au registre par compte et par jour. |

## Questions ouvertes

1. **Le relais SMTP : ses propres variables, ou celles de la Messagerie ?** Proposition : les
   siennes (`NOTIFICATIONS_SMTP_URL`, `NOTIFICATIONS_EXPEDITEUR`), qui peuvent nommer le même
   serveur, et son accès au coffre sous le genre `connector`, sans migration. La Messagerie agit
   pour une personne ; l'avis part au nom de l'instance.
2. **Que dit le courriel ?** Proposition : le genre d'avis, le nom du collègue IA, un lien et
   l'adresse de l'instance (point 2). Ni le site d'une connexion, ni le texte d'une question, ni
   l'action.
3. **Les défauts du courriel.** Proposition : validation, question ou connexion, échec ; pas
   `progress` ni les points de suivi.
4. **Le délai et le regroupement.** Proposition : 5 minutes pour une validation ou une question
   encore ouverte, sans lire la présence ; tout de suite et hors plafond pour une connexion ; au plus
   un courriel par quart d'heure et par personne pour le reste.
5. **L'échec d'une tâche programmée.** Proposition : la règle qui existe déjà dans la conversation
   (`runner.ts:281-293`) : un avis au premier échec après une réussite, un à l'arrêt après dix.
6. **L'administrateur impose-t-il ou coupe-t-il les avis ?** Proposition : non, au-delà des
   variables qui ouvrent le relais SMTP et Tchap. La personne choisit.
7. **Quelles adresses reçoivent ?** Proposition : seulement une adresse vérifiée (`email_verified`) ;
   et, si l'exploitant les nomme dans `NOTIFICATIONS_DOMAINES`, seulement ces domaines, comme la
   Messagerie reste dans les siens. Le guide du RSSI le dit.
8. **Tchap : un compte de l'instance, ou un par collègue IA ?** Proposition : un compte de
   l'instance, un salon par personne et par collègue IA.
9. **Relier son compte Tchap.** Proposition : dans le sens du SMS : la personne donne son adresse
   Tchap, le compte de l'instance lui envoie un code valable 10 minutes, elle le tape dans Escouade.
10. **Quels serveurs Tchap admettre ?** Proposition : ceux que l'exploitant nomme dans
    `TCHAP_DOMAINES` ; un compte d'un autre serveur Matrix est refusé avant tout envoi.
11. **Décider une carte dans Tchap.** Proposition : réaction ✅ (une fois) ou ❌ (refuser) du compte
    relié, dans le salon de la carte, sur son message ; la première valide décide ; jamais
    « Toujours ici ».
12. **Une pièce jointe envoyée dans Tchap.** Proposition : pas lue ; le collègue IA dit de la
    déposer dans Escouade. La lire plus tard demandera d'abord #609.

    12 bis. **Un appareil vérifié pour décider une carte ?** Proposition : non au pilote ; la
    confiance dans le serveur Tchap, comme pour Slack et Teams. À trancher avec la revue croisée de
    l'issue 5, et avec ce que l'opérateur dira à la question 13.
13. **Le compte de l'instance chez l'opérateur de Tchap.** Sans proposition : l'opérateur
    accepte-t-il un compte de service pour une instance, à quelles conditions, avec quel chiffrement
    des salons, et que garantit-il de l'expéditeur d'un message ? À demander avant de coder
    l'issue 3.
14. **Un message Tchap pendant un tour** (spec 14, question 7, pour Tchap). Proposition : la file du
    serveur de la spec 14, remis entre deux pas, avec 👀 posé dans Tchap.
15. **La conversation dans Tchap** (spec 15, question 16). Proposition : le salon suit le sujet en
    cours ; une réponse Matrix au message d'une question y répond, tout autre message est un nouveau
    message ; commencer un nouveau sujet depuis Tchap vient plus tard.
16. **Les étapes.** Proposition : le courriel en v1, Tchap au pilote administration. Décision de
    Yacine du 8 décembre 2026, avec l'accord de Félix le 8 décembre 2026.

### Plus tard

- Les salons Tchap à plusieurs personnes, comme une conversation de groupe.
- Lire une pièce jointe envoyée dans Tchap (après #609).
- Commencer un nouveau sujet depuis Tchap.
- Exiger un appareil vérifié pour décider une carte, si la question 12 bis le retient plus tard.
- Un récapitulatif quotidien par courriel.

## Terminé quand

Courriel :

1. Sans les variables du relais SMTP, aucun courriel ne part et aucune connexion SMTP ne s'ouvre ;
   `/api/delivery` dit le courriel indisponible. Un relais SMTP en clair hors de `MCP_ALLOWED_HOSTS`,
   ou une `OPENBOT_APP_URL` absente ou en http, le garde fermé. Testé, dans
   `server/tests/sovereign-defaults.test.ts` et par le banc `mutants-sortie-reseau.ts`.
2. Relais SMTP ouvert, une validation encore ouverte 5 minutes après envoie un courriel en texte
   brut à l'adresse vérifiée du compte, avec le nom du collègue IA et un lien absolu vers sa page.
   Le corps ne contient ni le texte de la conversation, ni la question, ni l'action et ses champs.
   Testé.
3. Une adresse non vérifiée, ou hors de `NOTIFICATIONS_DOMAINES` quand la variable est posée, ne
   reçoit rien. Testé.
4. Une validation décidée dans les 5 minutes n'envoie rien ; deux avis dans le même quart d'heure
   font un seul courriel, à l'objet « plusieurs avis » ; « Rien » sur un collègue IA, ou la case
   décochée, n'envoie rien ; un `progress` ne part pas par défaut. Testé.
5. Une lecture des réglages qui échoue n'envoie aucun courriel. Testé.
6. Une demande de connexion d'une tâche programmée envoie tout de suite le lien `/sign-in/<demande>`,
   sans le site, même dans un quart d'heure déjà servi. Testé.
7. Une tâche programmée envoie un avis à son premier échec après une réussite et à son arrêt après
   dix échecs, pas aux autres. Testé.
8. Chaque courriel envoyé ou en échec écrit `delivery.sent` ou `delivery.failed` au registre ; une
   reprise après un arrêt n'envoie pas deux fois le même avis. Testé contre Postgres.
9. Paramètres > Notifications montre la colonne Courriel, l'adresse, une case par genre et
   **Ne rien recevoir par courriel** ; la section reste masquée relais SMTP fermé. Testé, et le banc
   `mutants-ecrans-masques.ts` à jour.

Tchap :

10. Sans les variables de Tchap, aucun appel ne part vers un serveur Matrix. Testé.
11. Une personne relie son compte Tchap en tapant dans Escouade le code reçu dans Tchap, sur un
    serveur Matrix de test ; un code échu, tapé dans une autre session, ou un compte d'un serveur non
    admis, est refusé, et le refus est au registre. Délier coupe les avis et les messages. Testé.
12. Elle écrit à un collègue IA dans son salon et reçoit la réponse dans le salon et dans Escouade, au
    sujet en cours, sur un serveur de test avec chiffrement (le critère de #10). Une réponse Matrix
    au message d'une question y répond. Testé.
13. Un message Tchap écrit pendant un tour passe par la file de la spec 14 et reçoit 👀 ; une pièce
    jointe n'est pas lue, et le collègue IA le dit. Testé.
14. Un message d'un compte inconnu n'obtient rien, et pas plus d'une ligne au registre par jour.
    Testé.
15. Une carte que Tchap montre en entier se décide par ✅ ou ❌ du compte relié dans son salon ; une
    autre arrive sans choix d'autorisation, avec le lien ; une réaction d'un autre compte, d'un autre
    salon, ou retirée après coup, ne change rien ; le registre nomme `tchap:<adresse>`. Testé.

Guides :

16. Les guides de l'agent, de l'administrateur et du RSSI, et `docs/configuration.md`, le disent ;
    « Ce qui sort du déploiement » a ses deux lignes. Document publié.

## Découpage en issues

Toutes dans le dépôt `escouade`. Palier proposé : C. Les étapes suivent la question 16. #10 est
reprise par les issues 3 et 4, et se ferme avec l'issue 4.

1. **Le relais SMTP de l'instance, et un avis qui ne porte qu'un lien** (§1, §2) : `decision` et
   `question` seulement, défauts par transport, échec fermé. Étape : v1. Lot : hors lot. Zone
   sensible : oui, sortie réseau (un nouvel appel vers le relais SMTP, et
   `server/src/sovereign-defaults.ts` si la variable y est fermée par défaut). Prérequis : aucun.
   Tests : `sovereign-defaults.test.ts`, banc `mutants-sortie-reseau.ts`. Guides : RSSI,
   administrateurs, `docs/configuration.md`.
2. **Ce qui part par courriel, et quand** : délai, regroupement, `failure` et tâches programmées,
   lien de connexion, Paramètres > Notifications (§3 à §5). Étape : v1. Lot : hors lot. Zone
   sensible : oui, migration `server/drizzle/` (les avis différés et regroupés) ; et
   `server/src/approvals/` si le délai devait se poser dans `approvals/wiring.ts` plutôt que dans le
   routeur. Prérequis : issue 1. Banc `mutants-ecrans-masques.ts`. Guide de l'agent.
3. **Tchap : le compte de l'instance, et relier son compte** (§6). Étape : pilote administration.
   Lot : briques publiques. Zone sensible : oui, sortie réseau (le serveur Tchap), authentification
   (une identité extérieure liée à un compte d'Escouade), migration `server/drizzle/` (comptes reliés
   et salons). Prérequis : la question 13 tranchée avec l'opérateur de Tchap. Banc
   `mutants-ecrans-masques.ts` (« Vous joindre »). Guides : administrateurs, RSSI.
4. **Tchap : les avis, et écrire à un collègue IA** (§7). Étape : pilote administration. Lot :
   briques publiques. Zone sensible : oui, sortie réseau, migration `server/drizzle/` (messages
   reçus, si leur dédoublonnage demande une table). Prérequis : issues 2 et 3, la file du serveur de
   la spec 14 (#427, #428), le sujet en cours de la spec 15 (#505). Guide de l'agent.
5. **Tchap : décider une carte** (§8). Étape : pilote administration. Lot : briques publiques. Zone
   sensible : oui, `server/src/approvals/` (une validation décidée hors de l'application) ; revue
   croisée, qui tranche aussi la question 12 bis. Prérequis : issue 4. Guide de l'agent.
