<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 13 · Des connexions sans redemander

Statut : en revue. Écrite le 5 décembre 2026 ([#219](https://github.com/wevalue-consulting/escouade/issues/219)).
Relue le même jour par un agent qui ne l'avait pas écrite, puis par la session de pilotage (PR #221,
« à corriger »), et corrigée selon ce retour. Yacine a tranché les questions 1, 2, 3 et 6 ; le
pilotage, les questions 7 à 13 ; le pilotage et Yacine, la question 14, le 7 décembre 2026. Les références au code sont relues sur
`main` au commit `6569e85`.

Étape : v1, l'accord compris (question 6), sauf le chemin de la conversation ouverte (issue 4c, plus
tard). Selon la question 14, l'instance WeValue n'en profite pas tant qu'elle reste sur l'ordinateur partagé. Lot : hors lot.

« Mots de passe » désigne ici l'écran de Paramètres et ce qu'il garde. Le mot « coffre » est laissé
aux clés et jetons du déploiement, comme dans `docs/guide/rssi.md` et la [spec 08](08-defauts-fermes.md).

## Pourquoi

Un collègue IA qui travaille seul, dans une tâche programmée ou une responsabilité, doit souvent se
connecter à un site au nom de la personne : un portail, un outil métier, un espace partenaire.
Escouade sait déjà le faire sans que le modèle voie le mot de passe. Mais chaque connexion passe par
la personne, même quand son identifiant est enregistré. C'est en le choisissant dans le formulaire
qu'elle confirme, et le serveur ne remplit jamais un identifiant enregistré sans ce choix
(`server/src/passwords/service.ts:26-28`, qui dit avoir réglé ce choix sur dots, « Dot »).

Le navigateur du collègue IA garde ses sessions, même après un redémarrage de l'ordinateur
(`agent-computer/src/profiles.ts:4-17`, `agent-computer/src/session-cookies.ts`). La demande revient
donc quand le site met fin à la session : chaque jour ou chaque semaine pour beaucoup de portails.
Une tâche programmée s'arrête alors sur la demande, et la personne ne l'apprend qu'en ouvrant
Escouade. Si elle ne l'ouvre pas, la tâche attend sans fin : rien ne ferme une demande échue (voir
« Ce qui existe déjà »).

Cette spec part de ce besoin : la personne donne son accord une fois, pour un site et un collègue
IA, et la tâche programmée ne s'arrête plus sur la connexion.

La relecture du code a trouvé deux défauts de l'existant, que la spec corrige en premier :
- le nom d'utilisateur reste lisible par le modèle après la saisie ;
- une demande échue n'est jamais fermée.

Aucune page du guide ne décrit le formulaire de connexion ni l'écran « Mots de passe ».

## Objectifs et non-objectifs

Objectifs :

- Une personne permet une fois à un collègue IA de se connecter à un site avec l'un de ses
  identifiants enregistrés pour ce site. Ensuite, quand personne ne regarde (tâche programmée,
  responsabilité, reprise), ce collègue IA s'y connecte pour elle sans formulaire.
- Elle voit ces accords dans « Mots de passe » et peut les retirer, même quand l'administrateur a
  coupé la fonction. Chaque accord donné, retiré, suspendu ou utilisé est au registre.
- La fonction est ouverte par défaut. L'administrateur la ferme pour l'organisation, un rôle ou un
  groupe (question 1).
- Comme aujourd'hui, le modèle ne reçoit ni le nom d'utilisateur, ni le mot de passe, ni le code. Le
  nom d'utilisateur cesse d'être lisible dans le champ rempli et dans la page rendue au modèle
  (issue 2, question 13).
- Une demande échue est fermée, et le tour qui l'attendait reprend (issue 3).
- Le guide décrit les Mots de passe pour la personne, l'administrateur et le RSSI.

Non-objectifs :

- L'accord dans la conversation ouverte. La personne y est présente, et le formulaire lui propose son
  identifiant en un clic. Ce chemin vient plus tard (issue 4c, question 3).
- Déconnecter le collègue IA d'un site quand on retire l'accord (question 8).
- Une règle d'action « refuser » sur la connexion (question 11).
- Les clés d'API et les jetons utilisés dans une commande ou un appel réseau (question 4).
- Un gestionnaire de mots de passe externe, auto-hébergé ou dans le nuage, et les codes de
  vérification lus seuls dans une boîte aux lettres (question 5).
- Les clés d'accès (passkeys) : le navigateur du collègue IA n'a pas celles de la personne.
  **Tranché par le pilotage le 5 décembre 2026.**
- La graine des codes à usage unique (TOTP) : le serveur tiendrait alors les deux facteurs.
  **Tranché par le pilotage le 5 décembre 2026.**
- Des identifiants partagés par une équipe.
- Changer le chiffrement. La clé est déjà vérifiée au démarrage (`server/src/config.ts:576-594`), et
  [#179](https://github.com/wevalue-consulting/escouade/issues/179) durcit ce contrôle.

## Ce qui existe déjà

### Les Mots de passe

- **La table `saved_logins`** (`server/src/db/schema/passwords.ts:22`) garde, pour une personne :
  - le site, sous forme d'origine exacte (schéma, hôte, port, sans chemin), `http` compris
    (`server/src/passwords/types.ts:148-151`) ;
  - le nom d'utilisateur, en clair ;
  - le mot de passe, chiffré en AES-GCM sous `KEY_ENCRYPTION_KEY`, la clé du déploiement
    (`server/src/credentials.ts:170-195`) ;
  - la date de dernière utilisation.

  Un identifiant est unique par personne, site et nom d'utilisateur. L'enregistrer de nouveau met à
  jour son mot de passe et garde son id (`server/src/passwords/store.ts:103-114`). Aucune route ne
  rend le mot de passe.
- **L'écran « Mots de passe »** de Paramètres (`app/src/components/passwords/passwords-page.tsx`)
  liste les identifiants (site, nom d'utilisateur, dernière utilisation) et permet de les supprimer.
  On n'y ajoute rien directement : on enregistre depuis le formulaire de connexion. Sa description
  dit : « Gérez les identifiants de sites web enregistrés. Les collègues IA ne voient pas vos mots de
  passe, et vous validez chaque utilisation. » Quand la fonction est coupée, l'écran n'affiche aucune
  liste (`passwords-page.tsx:62-74`), alors que la suppression reste permise : la personne ne peut
  plus supprimer ses identifiants depuis l'écran.
- **La capacité `passwordManager`** (`server/src/admin/capabilities.ts:27`, libellé en anglais
  `:76-79`) est ouverte par défaut (`:119`), comme les douze capacités (`:112-125`). Elle se résout
  pour chaque personne (organisation, rôle, groupes : `capabilities.ts:8-15`, `:143-191`), et elle est
  lue à chaque usage (`server/src/index.ts:1061-1065`). Coupée :
  - aucun identifiant n'est proposé ni enregistré ;
  - le formulaire sert encore à taper un identifiant une fois (`service.ts:51-58`) ;
  - `server/src/admin/gate.ts:130-134` refuse les écritures (POST, PUT, PATCH) sur `/api/passwords`,
    mais pas la suppression.
- **Le registre** note `password.saved` et `password.deleted` (`server/src/audit.ts:380-381`).

### La demande de connexion

Elle passe par deux chemins.

- **Sans navigateur** (tâche programmée, responsabilité, relais, reprise) : l'outil
  `computer_request_sign_in` (`server/src/computer/headless-tools.ts:275`) ouvre la demande et
  suspend le tour. Le collègue IA est celui du siège, calculé par le serveur (`headless-tools.ts:53`).
  Le modèle ne donne que le site et la raison (`:277`). La demande est notifiée dès sa création
  (`:298`).
- **Dans la conversation ouverte** : l'outil vit dans le navigateur
  (`app/src/lib/copilot/sign-in-tool.tsx:73-149`). Il passe par `POST /api/sign-in-requests`
  (`server/src/passwords/routes.ts:73-92`), sans notification, et attend jusqu'à 15 minutes
  (`sign-in-tool.tsx:28-29`). Le `botId` vient du corps de la requête (`routes.ts:76`) ; le serveur
  vérifie seulement que la personne peut utiliser ce collègue IA. La requête ne porte ni les messages
  du tour, ni même la conversation : l'outil n'envoie pas `threadId` (`sign-in-tool.tsx:94-102`). Le
  navigateur construit lui-même le résultat rendu au modèle (`:118-130`).

Dans les deux cas :

- **Le formulaire privé** (`/sign-in/<demande>`, `app/src/components/passwords/sign-in-form.tsx`) se
  tient hors de la conversation. La raison écrite par le modèle lui sert de description
  (`app/src/routes/_authed/sign-in/$requestId.tsx:26-34`). Il offre quatre réponses :
  - « Utiliser un identifiant enregistré », puis « Confirmer et se connecter » ;
  - saisir un identifiant, avec « Enregistrer dans les mots de passe » ;
  - « Prendre la main pour se connecter » ;
  - « Refuser ».
- **Un identifiant enregistré ne sert que sur son site** (`service.ts:658`).
- **Sur l'ordinateur, trois refus passent avant toute saisie** (`agent-computer/src/sign-in.ts:14-19`) :
  - la page doit être exactement sur le site demandé ;
  - elle doit montrer un formulaire de connexion ;
  - une connexion qui change de site en cours de route n'est pas suivie (`sign-in.ts:283-287`). Pour
    un site qui délègue la connexion à un fournisseur d'identité (Microsoft, Google, ProConnect, un
    Keycloak), la demande se fait donc sur l'origine du fournisseur.

  C'est le contrôle contre la page d'hameçonnage. Il est déterministe.
- **L'échec se reconnaît à un indice.** Une connexion est tenue pour refusée si la page montre encore
  un champ de mot de passe (`service.ts:430-435`, `sign-in.ts:299-319`). Une page d'erreur, un
  captcha ou un « compte bloqué » passent pour une réussite.
- **Le code de vérification** est demandé après le mot de passe, seulement si le site l'exige (statut
  `code_required`).
- **Le modèle ne reçoit que le résultat.** Sans navigateur, c'est `signInToolResult`
  (`service.ts:93-114`), qui dit comment la personne a répondu (`METHOD_WORDS`). La contrainte
  `sign_in_requests_method_check` n'admet que `typed`, `saved` et `takeover`
  (`server/src/db/schema/passwords.ts:92-95`). Le résultat d'une connexion réussie porte l'adresse
  de la page atteinte (`service.ts:444`, `:516`), nettoyée seulement des secrets écrits tels quels
  (`scrub`, `service.ts:122-127`) : un nom d'utilisateur encodé dans l'adresse (`%40`) passe.
- **Le masquage.** Le mot de passe est tapé comme un secret, et les champs sensibles sont masqués
  dans l'instantané, la capture et l'écran en direct (`agent-computer/src/secret-masking.ts`). Le
  marquage est un attribut posé dans la page (`markElementSecret`, `secret-masking.ts:110-117`) : il
  disparaît quand la page se recharge. Le nom d'utilisateur, lui, est rempli sans être marqué
  (`sign-in.ts:268-270`), et un champ de nom d'utilisateur n'est pas dans `SENSITIVE_FIELD_SELECTOR`
  (`secret-masking.ts:47-55`). L'instantané de page suivant peut donc le lire, par exemple après un
  échec.
- **Le registre** note `computer.sign_in_requested`, `_code_requested`, `_completed`, `_failed` et
  `_cancelled` (`server/src/audit.ts:373-378`). Il dit le site, la demande et la façon de répondre,
  jamais le nom d'utilisateur, le mot de passe ou le code.
- **La demande de connexion n'est pas une action gouvernée.** `computer_request_sign_in` n'est pas
  dans le vocabulaire des règles d'action (`server/src/approvals/rule-vocabulary.ts:55-94`), et
  `gateway.signIn` ne passe pas par leur contrôle (`server/src/computer/gateway.ts:1356-1364`). Ni les
  règles d'action, ni le contrôle du contenu extérieur ne voient le remplissage.

### La règle du contenu extérieur

- `hasReadOutsideContent` (`server/src/approvals/outside-content.ts:264`) juge **toute la
  conversation** que le modèle a sous les yeux, pas le seul tour : ce qu'un tour précédent a lu y est
  encore (`outside-content.ts:28-33`). Compte comme contenu extérieur : une enveloppe du serveur
  (courriel, fichier, page web, sortie de commande, évènement d'une responsabilité), un fichier joint,
  la réponse d'un sous-agent, le travail transmis par un relais, la transcription d'un groupe.
- L'enveloppe (`markUntrusted`, `server/src/untrusted-content.ts:63`) nomme sa source en clair
  (« connector result », « PDF attachment »). Depuis #229 (issue 4a), l'enveloppe d'une page lue
  sur l'ordinateur nomme aussi son origine exacte (`Page origin: https://site.fr.`, `withPageNotice`),
  et `hasOutsideContentBesidesPagesOf` dit si la conversation contient un contenu extérieur autre
  que des pages d'une origine donnée.
- Sans messages, la règle répond « rien lu » (`outside-content.ts:265-266`, `run.messages ?? []`).
  Le précédent existe pour une navigation envoyée tout droit par le navigateur : il joint la
  conversation, et sans elle la règle répond « soumettre » (`directNavigationNeedsConversation`,
  `outside-content.ts:881-910`).
- Une tâche programmée tourne dans la conversation de son canal, la même à chaque fois
  (`server/src/routines/runner.ts:151-170`).

### Quand personne ne regarde

- Un tour sans navigateur suspendu par la demande reprend quand elle reçoit sa réponse
  (`server/src/passwords/resume.ts:23`).
- Le lien vers le formulaire part par `deliveryNotifications`, vers le canal de livraison de la
  conversation (`resume.ts:131-170`). La [spec 09](09-retirer-le-non-retenu.md) ne retient aucun canal en v1. Tchap
  ([#10](https://github.com/wevalue-consulting/escouade/issues/10)) et le courriel
  ([#5](https://github.com/wevalue-consulting/escouade/issues/5)) viendront ensuite.
- **Une demande échue n'est jamais fermée si personne ne la relit.** L'expiration n'est constatée
  qu'au moment où on la charge (`load`, `service.ts:183-197`). La liste des demandes en attente écarte
  les demandes échues sans les fermer (`store.ts:60`), et aucun balayage ne lit `sign_in_requests`.
  Une tâche programmée dont personne n'ouvre le lien reste donc suspendue sans fin.
- **Un sous-agent qui rend la main retire ses validations** (`server/src/agents/subagent.ts:479-486`,
  `withdrawApprovals`), **mais pas sa demande de connexion**, déjà notifiée (`headless-tools.ts:298`).
- `server/src/approvals/resume-sweep.ts` est la boucle qui reprend les tours dont la validation est
  déjà décidée (`:17-24`). Ce n'est pas un balayage d'expiration, mais c'est un bon modèle pour la
  reprise.

### Le navigateur et l'ordinateur

- **Un navigateur par personne et par collègue IA** (`seatOf`, `server/src/computer/computer-key.ts:110-125`),
  sauf pour un collègue IA « isolé ». Celui-ci a son propre ordinateur, partagé par tous ceux qui
  l'utilisent (`computer-key.ts:10-15`). Peuvent utiliser l'ordinateur d'un collègue IA : son
  propriétaire, tout le monde s'il est public, et les administrateurs
  (`server/src/agents/computer-access.ts:18-28`).
- **Les collègues IA d'une même personne partagent son ordinateur.** Les connexions restent séparées
  par profil de navigateur, mais une commande de l'un peut lire le disque, donc les profils des autres
  (`computer-key.ts:20-26`).
- **Sur l'ordinateur partagé** (fournisseur `shared`, `server/src/config.ts:1514-1526`), un seul
  ordinateur sert toutes les personnes, et aucun collègue IA ne peut y être isolé (« The one shared
  computer cannot », `computer-key.ts:137-140`). Les sessions sont sur le disque, dans les profils
  (`profiles.ts:4-17`). Le guide de l'administrateur le dit (`docs/guide/administrateurs.md:941-949`).
  Un ordinateur par personne passe par le superviseur (`COMPUTER_SUPERVISOR_URL`) ou le bac à sable.
  L'instance WeValue tourne sur l'ordinateur partagé (spec 08, question 5).
- **Rien n'efface la session d'un seul site.** On peut vider le navigateur d'un collègue IA ou
  remettre à zéro un siège (`server/src/computer/gateway.ts:359-376`), pas déconnecter un site.

### Autour

- **`computer_request_secret`** (`headless-tools.ts:261`) demande à la personne de taper un secret
  dans le champ de la page. Rien n'est enregistré.
- **Le consentement aux collègues IA d'équipe.** Une personne peut déjà dire « Toujours » à un
  collègue IA publié par une autre pour qu'il utilise son propre compte sur une application
  (`team_bot_consents`, `server/src/db/schema/team-bots.ts`). C'est le précédent de la question 2.
- **Le refus `sensitive_tool_arguments`** empêche l'argument d'un outil d'application de porter un
  mot de passe ou une clé (`server/src/plugins/plugin-store/calls.ts`, `docs/guide/rssi.md:355-358`).
- **Le guide** ne parle que de la carte de validation pour un mot de passe que le collègue IA taperait
  lui-même : « Je l'ai fait moi-même » ou « Ne pas le faire » (`docs/guide/agents.md:268-269`). Ni le
  formulaire privé, ni l'écran « Mots de passe », ni la capacité de l'administrateur n'y sont
  décrits. `agents.md:442` dit que les mots de passe « restent dans le coffre de l'application ».
- **À vérifier, hors de cette spec.** Le navigateur est lancé avec `--password-store=basic`
  (`profiles.ts:181`), et rien ne coupe le gestionnaire de mots de passe de Chromium. Un mot de passe
  tapé pendant une prise en main peut-il finir dans le fichier « Login Data » du profil ? Si oui,
  c'est une issue à part.

## Ce qu'on ajoute

### 1. Le nom d'utilisateur masqué (issue 2)

Le nom d'utilisateur est un secret vis-à-vis du modèle (question 13).

- **Le champ rempli.** L'ordinateur marque le champ du nom d'utilisateur comme un secret
  (`markElementSecret`) quand il le remplit, comme le mot de passe. L'instantané pris juste après,
  réussite ou échec sur la même page, ne le contient pas.
- **Ce qui revient au modèle.** `scrub` masque aussi le nom d'utilisateur par sa valeur, telle quelle
  et encodée pour une adresse (`%40` pour `@`), dans le message d'erreur et dans l'adresse de la page
  atteinte (`outcome`).
- **Ce qui reste hors d'atteinte**, et que le guide dit : une page neuve que le site préremplit, et un
  site qui affiche le nom après la connexion (« Bonjour jean.dupont »).

### 2. La demande échue fermée (issue 3)

- Un balayage ferme les demandes échues et reprend le tour qui les attendait, avec le résultat
  « expired » que `load` construit déjà. Pour la reprise, il suit le modèle de
  `approvals/resume-sweep.ts`.
- La fermeture passe par la transition conditionnelle (`store.transition` depuis les états
  ouverts) : deux balayages concurrents, ou deux réplicas (spec 12), ne reprennent jamais deux fois le
  même tour.
- Un sous-agent qui rend la main ferme sa demande de connexion ouverte, comme il retire ses
  validations.

### 3. L'accord : un identifiant, un site, un collègue IA, une personne (issues 4a, 4b)

**Dans le formulaire.** Quand la personne confirme un identifiant enregistré, ou en saisit un qu'elle
enregistre, une case lui propose : « Laisser <nom du collègue IA> se connecter à <origine exacte>
avec cet identifiant, sans me redemander ». Le libellé est construit par le serveur, à partir du nom
du collègue IA et de l'origine de la demande. La raison écrite par le modèle reste affichée, mais
comme les mots du collègue IA (« <nom> écrit : … »), séparée de la case : elle ne peut pas se faire
passer pour une consigne de l'écran. La case est décochée par défaut. Elle n'apparaît pas :
- pour une origine `http` ;
- pour l'origine d'un fournisseur d'identité connu (question 9) ;
- si la personne ne peut pas donner d'accord (§5), ou si le collègue IA ne peut pas en recevoir
  (§4) ;
- sur l'ordinateur partagé (question 14).

La case peut être cochée depuis les deux chemins : la personne voit souvent le formulaire pendant
une conversation ouverte. L'accord ne sert ensuite que sans navigateur (question 3).

**La création.** L'accord est créé par le serveur seulement, après une connexion réussie par le
formulaire avec un identifiant enregistré ou saisi puis enregistré. Une prise en main n'en crée pas
et n'en rétablit pas : elle n'éprouve pas l'identifiant enregistré (`service.ts:709-730`). L'accord
est donné pour le collègue IA et la personne de la demande. Dans la conversation ouverte, le `botId`
de la demande vient du navigateur de la personne (`routes.ts:76`), et le serveur vérifie qu'elle peut
utiliser ce collègue IA. La garantie exacte est donc : une personne ne donne un accord que pour
elle-même, et qu'à un collègue IA qu'elle peut utiliser. Les conditions de §4 et §5 sont vérifiées
côté serveur, pas seulement en cachant la case.

**Ce qui est gardé.** Un accord relie un identifiant enregistré à un collègue IA, pour la personne qui
l'a donné. Il note :
- sa date de création ;
- sa dernière confirmation, c'est-à-dire la dernière connexion réussie par le formulaire avec la
  case ;
- sa dernière utilisation ;
- l'empreinte du collègue IA à la dernière confirmation (§4) ;
- une suspension éventuelle, avec sa raison et sa date.

Nom proposé : table `saved_login_grants`, unique par identifiant et collègue IA. Elle demande une
migration.

**À la demande suivante, sans navigateur.** Le collègue IA demande une connexion comme aujourd'hui.
Dans `service.request`, quand la demande vient du chemin sans navigateur (`headless-tools.ts`), le
serveur remplit lui-même, sans ouvrir de formulaire, si toutes ces conditions sont réunies :

1. le collègue IA et la personne de la demande sont ceux de l'accord ;
2. le site est exactement celui de l'identifiant, en `https`, et n'est pas l'origine d'un fournisseur
   d'identité connu (question 9) ;
3. cette personne n'a donné à ce collègue IA qu'un accord pour ce site ;
4. l'accord n'est pas suspendu, aucune autre demande du même collègue IA, pour la même personne et
   le même site, n'est ouverte, et l'accord a servi moins de trois fois dans les dernières 24 heures ;
5. le navigateur n'est qu'à la personne (§4) ;
6. les deux capacités sont ouvertes pour la personne, `passwordManager` et celle des accords (§5) ;
7. le collègue IA n'est pas supprimé, n'a pas changé depuis la dernière confirmation (§4), et la
   personne peut encore l'utiliser, utiliser l'ordinateur, et n'est pas retirée de l'instance ;
8. la conversation ne contient aucun contenu extérieur, hormis des pages du site de l'accord
   (question 3) ;
9. l'accord a servi ou a été confirmé dans les 90 derniers jours (question 7).

Il passe par le même chemin que la confirmation d'un identifiant enregistré (`fill`), avec les trois
refus de l'ordinateur. Le tour continue sans être suspendu. Si une condition manque, le formulaire
s'ouvre comme aujourd'hui.

**Dans la conversation ouverte**, le formulaire s'ouvre comme aujourd'hui, la case déjà proposée.
Le serveur n'y a pas la conversation (voir « La règle du contenu extérieur ») : sans elle, la
condition 8 répondrait « rien lu ». L'issue 4c (plus tard) fera joindre la conversation à la
demande, comme pour une navigation envoyée tout droit. Sans conversation, ou si elle ne correspond pas
à l'appel, le formulaire s'ouvrira.

**Ce qui revient au modèle.** Une valeur de méthode nouvelle dit que la personne a permis à ce
collègue IA de se servir d'un de ses identifiants sur ce site. Nom proposé : `granted`, ajoutée à la
contrainte `sign_in_requests_method_check` dans la même migration. `METHOD_WORDS` reçoit sa phrase.
Le chemin automatique rend `signInToolResult`, jamais la vue de la demande, qui porte les noms
d'utilisateur enregistrés pour le site (`service.ts:229-235`).

**Prévenir la personne.** Un avis part à la première utilisation de chaque accord, par le même chemin
que la notification d'une demande : « <collègue IA> s'est connecté pour vous à <site> avec votre
accord. Vous pouvez le retirer dans Mots de passe. » Rien ensuite : l'écran et le registre suffisent
(question 12). Pour le reste, la notification ne part que si le formulaire s'ouvre.

**Quand il faut encore la personne :**

- **le site exige un code** : la demande passe à `code_required`, et la personne est demandée comme
  aujourd'hui ;
- **la connexion échoue**, par exemple parce que le mot de passe a changé : une seule tentative, puis
  la demande revient au formulaire avec le message d'échec, et l'accord est suspendu. Une tâche
  programmée qui revient chaque matin ne retente donc pas un mot de passe périmé, au risque de bloquer
  le compte ;
- **la connexion « réussie » n'a pas tenu** : l'échec ne se reconnaît qu'à un champ de mot de passe
  encore visible. Si le même collègue IA redemande le même site moins de 10 minutes après une
  connexion par accord, l'accord est suspendu et le formulaire s'ouvre ;
- **le plafond est atteint** : au-delà de trois connexions par accord en 24 heures, le formulaire
  s'ouvre ; l'accord n'est pas suspendu.

Un accord suspendu reprend à la prochaine connexion réussie par le formulaire, case cochée, pour ce
collègue IA et ce site.

**Le registre.**

- La connexion par accord est notée `computer.sign_in_completed` (ou `_failed`) avec la méthode
  `granted`, l'accord et l'initiateur du tour (une tâche programmée, une responsabilité, une
  reprise, un sous-agent).
- Quand un accord existe mais ne sert pas, `computer.sign_in_requested` note la première condition
  qui manque (contenu extérieur, suspension, plafond, collègue IA modifié, capacité fermée…). Au
  pilote, on saura combien de fois chaque condition a gêné.
- Deux évènements nouveaux notent un accord donné et un accord retiré. Noms proposés :
  `password.grant_added` et `password.grant_removed`, comme `password.saved`.
- Une suspension est notée avec sa raison.

### 4. Les collègues IA qui peuvent recevoir un accord

**Tranché le 5 décembre 2026 par Yacine** (question 2).

- **Tout collègue IA que la personne peut utiliser** : les siens, ceux du paquet de l'instance, et
  ceux qu'une autre personne a publiés pour l'équipe. C'est le choix déjà fait pour les applications
  (`team_bot_consents`).
- **L'accord est suspendu quand le collègue IA change** après la dernière confirmation de l'accord.
  L'accord garde l'empreinte de la définition du collègue IA à ce moment : type, nom, configuration
  et `override` (table `agents`), titre, rôle, visibilité et isolation (`agent_profiles`). Une
  empreinte différente suspend l'accord. `updated_at` ne suffit pas : le paquet de l'instance le
  remet à jour à chaque passage, même sans changement (`server/src/tenant-package.ts:1636-1645`,
  `:1672-1683`), et un paquet peut rendre un collègue IA avec le même id et de nouvelles consignes
  (`tenant-package.ts:1596-1612`). Celle qui publie un collègue IA ne peut donc pas changer ses
  consignes pour se servir de l'accord d'une autre : le changement suspend l'accord, et la personne
  le voit au formulaire suivant. Toute modification compte, celle de la propriétaire aussi : un
  formulaire de plus, rien de grave.
- **Pas d'agent externe.** Un collègue IA à adresse externe (`remote_ag_ui`, `remote_mastra`)
  décide lui-même de ses appels d'outils, que le serveur exécute (`server/src/agents/subagent.ts:11-14`).
  Il ne reçoit pas d'accord.
- **Le navigateur n'est qu'à la personne** (condition 5) :
  - son siège à elle, sur un ordinateur qui n'est qu'à elle (superviseur ou bac à sable) ;
  - ou un collègue IA isolé, privé, dont elle est propriétaire et qui n'est pas publié pour
    l'équipe. Les administrateurs, qui peuvent déjà ouvrir tout ordinateur, sont l'exception
    (`computer-access.ts:18-28`). Un collègue IA isolé publié plus tard a ses accords suspendus.
  - Un collègue IA isolé que d'autres utilisent ne reçoit pas d'accord : chacun de ses utilisateurs
    agirait sur le site au nom de celle qui l'a donné, dans le seul navigateur de ce collègue IA.
  - Sur l'ordinateur partagé, pas d'accord (question 14).
- **Sous-agents et relais.** L'accord appartient au collègue IA dont le navigateur se connecte,
  c'est-à-dire celui du siège. Un sous-agent tourne avec le collègue IA de son parent, et sa demande
  passe par le chemin sans navigateur. Un relais reçu compte comme contenu extérieur : l'accord n'y
  sert pas (condition 8). Une consultation n'a pas d'ordinateur (`toolsForTurn: async () => []`,
  `subagent.ts:346-352` ; liste blanche de trois outils, `server/src/agents/consultation.ts:73-77`) :
  elle ne demande jamais de connexion.

### 5. Le réglage de l'administrateur

Une capacité nouvelle rejoint `passwordManager` dans `server/src/admin/capabilities.ts`. Elle permet à
une personne de donner des accords, et à ses accords de servir. Nom proposé : `savedLoginGrants`.
Son libellé, « Connexions sans redemander », passe par `t()` (spec 11), pas par l'anglais des autres
libellés.

- **Ouverte par défaut** (question 1), comme les douze capacités, `PERSONAL_CAPABILITIES` compris
  (`server/src/edition.ts:28`). L'administrateur la ferme pour l'organisation, un rôle ou un groupe.
- Elle se résout pour chaque personne, comme `passwordManager`, et se lit à chaque remplissage.
- Elle n'a d'effet que si `passwordManager` est ouverte.
- **La fermer suspend les accords** des personnes concernées. La rouvrir ne les rétablit pas : chacun
  reprend à la prochaine connexion par le formulaire (question 10). L'issue 4b choisit le moyen, par
  exemple la date du dernier changement de la capacité comparée à la dernière confirmation de
  l'accord.
- La [spec 04](04-bac-a-sable.md) compte douze interrupteurs de capacités : il y en aura treize, et le
  profil du bac à sable ferme celui-ci.

### 6. Voir et retirer ses accords

- **L'écran « Mots de passe »** montre, sous chaque identifiant, les collègues IA qui peuvent s'en
  servir. Pour chacun, il indique la dernière utilisation, une suspension éventuelle avec sa raison,
  et propose un bouton « Retirer ».
- **Le retrait vaut pour les connexions suivantes.** Il ne déconnecte pas le collègue IA du site : la
  session reste dans son navigateur jusqu'à ce que le site y mette fin. L'écran le dit à côté du
  bouton, et le guide aussi (question 8).
- **Capacité fermée.** Le retrait passe par une suppression, que `gate.ts:130-134` laisse passer.
  L'écran montre donc les accords, et aussi les identifiants, quand l'une des deux capacités est
  fermée, pour qu'on puisse les retirer et les supprimer.
- **Sa description devient** : « Gérez les identifiants de sites web enregistrés. Les collègues IA ne
  voient pas vos mots de passe. Vous choisissez ceux qui peuvent s'en servir sans vous redemander. »
- **Un accord est supprimé** quand l'identifiant est supprimé. Les autres cas sont vérifiés à chaque
  remplissage (condition 7), parce que les suppressions du code sont douces :
  - un collègue IA supprimé garde sa ligne (`profile-store.ts:967`) ;
  - un collègue IA du paquet peut être rendu avec le même id et de nouvelles consignes
    (`tenant-package.ts:1596-1612`) ;
  - une personne retirée garde sa ligne (`server/src/people/store.ts:298-313`).

### 7. Le guide

- **`docs/guide/agents.md`** reçoit une section « Mots de passe et connexions ». Elle décrit :
  - le formulaire privé et ses quatre réponses ;
  - le code de vérification ;
  - l'enregistrement d'un identifiant ;
  - l'accord : comment le donner, le retirer, quand il est suspendu, et que le retrait ne déconnecte
    pas ;
  - ce que le collègue IA voit et ne voit pas.

  La phrase de `agents.md:268-269` (« le collègue IA ne le fait jamais à votre place ») devient
  fausse avec l'accord : elle est réécrite, pas seulement complétée d'un lien. `agents.md:442` ne
  parle plus de « coffre ».
- **`docs/guide/administrateurs.md`** décrit les deux capacités, et ce que l'ordinateur partagé
  change pour les accords.
- **`docs/guide/rssi.md`** décrit :
  - le chiffrement ;
  - ce que garde le registre ;
  - les trois refus de l'ordinateur ;
  - les conditions de l'accord ;
  - les risques ci-dessous.

L'issue 1 décrit l'existant. Chaque issue suivante met le guide à jour dans le même commit que son
code (CLAUDE.md).

## Autres voies écartées

| Voie | Pourquoi on l'écarte |
|---|---|
| Remplir dès qu'un identifiant est enregistré pour le site, sans accord par collègue IA | La personne ne choisirait plus quel collègue IA se sert de quel identifiant. |
| Un accord par site, valable pour tous les collègues IA | Trop large. Chaque collègue IA a son propre navigateur, et l'accord doit suivre ce découpage. |
| L'accord dans la conversation ouverte dès la v1 | Le serveur n'y a pas la conversation, et la personne est là : un clic suffit. Il vient avec l'issue 4c. |
| Juger le contenu extérieur sur le seul tour | Ce qu'un tour précédent a lu reste sous les yeux du modèle. La règle existante juge la conversation ; on la garde. |
| Un gestionnaire dans le nuage (1Password, Bitwarden en ligne) | Les mots de passe sortiraient du déploiement. |
| Un gestionnaire auto-hébergé (Vaultwarden, par exemple) | L'écran « Mots de passe » suffit à la v1 (question 5). |
| Un second modèle qui juge la page avant de remplir | Le contrôle de l'origine exacte, sur l'ordinateur, est déterministe et plus strict. |
| Donner au modèle un nom à la place du mot de passe, remplacé au dernier moment (`sensitive_data` de Browser Use) | Le modèle manipulerait le secret indirectement. Escouade le garde hors du modèle. |
| Faire de la connexion une action gouvernée, soumise aux règles d'action | Une carte de validation avant chaque connexion par accord reviendrait au formulaire. La condition 8 traite le risque visé. |

## Risques et mesures

| Risque | Mesure |
|---|---|
| Un courriel, un fichier ou une page piégés, lus pendant une tâche programmée, poussent le collègue IA à se connecter par accord, puis à agir sur le site. | Condition 8 : pas d'accord après un contenu extérieur venu d'ailleurs que le site, jugé sur toute la conversation. C'est elle aussi qui protège les canaux, les groupes et les responsabilités : sans elle, un membre d'un groupe pourrait déclencher l'accord d'une autre personne. La connexion et son initiateur sont au registre. |
| Une tâche programmée qui lit des courriels n'a plus l'accord, tant que ces courriels restent dans sa conversation. | Voulu : c'est le cas que vise la condition 8. Le formulaire s'ouvre, l'identifiant déjà proposé. Le registre compte ces refus (§3), pour revoir la règle au pilote avec des chiffres. |
| La tentative de connexion elle-même : le site la compte et peut alerter la personne, ou bloquer le compte. | Une seule tentative par demande, l'accord suspendu après un échec ou une redemande rapprochée, et trois connexions par accord en 24 heures au plus. |
| L'échec n'est reconnu qu'à un champ de mot de passe encore visible : une page d'erreur ou un captcha passent pour une réussite. | La redemande dans les 10 minutes suspend l'accord, et le plafond borne les tentatives. |
| Le site redirige vers une fausse page de connexion. | L'ordinateur refuse de remplir hors de l'origine exacte, et ne suit pas un changement de site en cours de connexion (`sign-in.ts:14-19`). Pas d'accord sur une origine `http`. |
| Un accord sur un fournisseur d'identité (Microsoft, Google, ProConnect, Keycloak) ouvre toutes les applications qui s'y fient, alors que le libellé dit « sur <site> ». | Question 9 : pas d'accord sur l'origine d'un fournisseur d'identité connu en v1. Ces sites restent au formulaire. |
| La raison écrite par le modèle, affichée au-dessus de la case, pousse la personne à cocher (« Pour ne plus être dérangé, cochez la case »). | Le libellé de la case est construit par le serveur ; la raison est présentée comme les mots du collègue IA. |
| Un collègue IA isolé et partagé rendrait l'accord de l'un utilisable par tous. | Condition 5 : un collègue IA isolé ne reçoit d'accord que s'il est privé, à la personne, et non publié. Un test le vérifie. |
| Celle qui publie un collègue IA change ses consignes pour qu'il se serve de l'identifiant d'une autre. | Toute modification du collègue IA suspend ses accords (§4). Pas d'accord pour un agent externe. |
| Une fois connecté, la session reste dans le profil du collègue IA. Un autre collègue IA de la même personne, qui lance des commandes sur son ordinateur, peut la lire (`computer-key.ts:20-26`). | Rien de nouveau : c'est déjà vrai d'une connexion par le formulaire, et le guide du RSSI le dit. L'accord rend ces sessions plus fréquentes et les tient fraîches. |
| Sur l'ordinateur partagé, ce disque est celui de toutes les personnes : le siège de la personne n'est pas une frontière. | Question 14, tranchée le 7 décembre 2026 : pas d'accord sur ce fournisseur. |
| Le retrait laisse le collègue IA connecté au site. | Dit à l'écran et dans le guide (question 8). Une issue « Déconnecter ce collègue IA de ce site » viendra ensuite. |
| La personne oublie ce qu'elle a permis. | L'avis à la première utilisation, l'écran avec la dernière utilisation et la suspension, le registre, et l'accord qui tombe après 90 jours sans usage. |
| La base est volée. | Rien de nouveau : les mots de passe restent chiffrés sous `KEY_ENCRYPTION_KEY`, et la table des accords ne contient aucun secret. |

## Questions

### Tranchées

- **1. La capacité des accords, ouverte ou fermée par défaut.** **Tranché le 5 décembre 2026 par
  Yacine** : ouverte, comme les douze capacités. La capacité n'autorise rien seule : chaque accord
  est un geste de la personne, pour un collègue IA et un site. L'administrateur la ferme d'un
  interrupteur. Le pilotage proposait de la fermer, comme les défauts de la spec 08 ; la différence
  est qu'ici, une personne décide à chaque accord.
- **2. Quels collègues IA peuvent recevoir un accord.** **Tranché le 5 décembre 2026 par Yacine** :
  tout collègue IA que la personne peut utiliser, collègues IA publiés par d'autres compris, comme
  `team_bot_consents`, avec la suspension à chaque modification. Sans les agents externes (retour du
  pilotage). Écartée : seulement les collègues IA de la personne et du paquet, qui laissait de côté
  le collègue IA d'équipe dont chacun se sert avec son propre compte.
- **3. L'accord après un contenu extérieur.** **Tranché le 5 décembre 2026 par Yacine, sur la
  proposition du pilotage** :
  - l'accord ne sert pas quand la conversation contient un courriel, un fichier, la réponse d'un
    sous-agent, un relais, ou une page d'un autre site que celui de l'accord ;
  - la règle juge la conversation entière, comme la règle existante ;
  - l'issue 4a ajoute l'origine des pages à l'enveloppe du contenu extérieur ;
  - en v1, l'accord ne sert que sans navigateur ; la conversation ouverte attend l'issue 4c ;
  - le registre note quand l'accord n'a pas servi, et pourquoi.

  Écartée : l'accord sert toujours, et seules les règles d'action protègent la suite.
- **6. L'étape.** **Tranché le 5 décembre 2026 par Yacine** : tout en v1, pour que l'instance WeValue
  s'en serve dès maintenant. Les issues 1 à 3 d'abord, puis 4a, 4b et 4d, en fin de v1. L'issue 4c
  est pour plus tard. La question 14, tranchée, prive l'instance WeValue de l'accord tant qu'elle reste sur l'ordinateur partagé.
- **7. La durée d'un accord.** **Tranché par le pilotage le 5 décembre 2026** : il tombe après 90 jours
  sans usage ni confirmation. Il est alors suspendu, et reprend comme une suspension.
- **8. Le retrait déconnecte-t-il ?** **Tranché par le pilotage le 5 décembre 2026** : pas en v1. On le
  dit à l'écran et dans le guide. Une issue « Déconnecter ce collègue IA de ce site » viendra
  ensuite.
- **9. Les fournisseurs d'identité.** **Tranché par le pilotage le 5 décembre 2026** : pas d'accord sur
  l'origine d'un fournisseur d'identité connu en v1. La liste est dans le code, complétée par
  l'origine du fournisseur d'identité de l'instance.
- **10. Le rôle de l'administrateur.** **Tranché par le pilotage le 5 décembre 2026** : en v1, la
  capacité seulement. Après une fermeture, les accords restent suspendus jusqu'à la prochaine
  connexion par le formulaire.
- **11. Une règle « refuser » sur la connexion.** **Tranché par le pilotage le 5 décembre 2026** : plus
  tard, dans une issue à part.
- **12. Prévenir la personne.** **Tranché par le pilotage le 5 décembre 2026** : un avis à la première
  utilisation de chaque accord, rien ensuite.
- **13. Le nom d'utilisateur, secret vis-à-vis du modèle ?** **Tranché par le pilotage le 5 décembre
  2026** : oui, et le critère porte sur le champ rempli et sur ce qui revient au modèle (§1).

### Plus tard

- **4. Les clés d'API et les jetons.** Comment donner une clé au collègue IA pour une commande ou un
  appel réseau, sans qu'il la voie ? Deux voies :
  - la taper dans un champ de page, comme `computer_request_secret`, à partir d'un secret
    enregistré ;
  - la faire ajouter par la sortie réseau de l'ordinateur, pour un seul hôte nommé.

  Sans proposition : à trancher avant d'écrire une spec. Ce n'est pas l'objet de celle-ci.
- **5. Le gestionnaire auto-hébergé et les codes lus dans une boîte aux lettres.** Plus tard. Le
  gestionnaire se rouvre si une administration l'exige. Les codes attendent la messagerie du
  collègue IA (#5) et une règle d'accord du même type.

### Tranchée ensuite

- **14. L'ordinateur partagé par plusieurs personnes.** **Tranché par le pilotage et Yacine le
  7 décembre 2026 : pas d'accord sur l'ordinateur partagé** (fournisseur `shared`), case comprise,
  avec un test, en renvoyant à la décision de la spec 08 sur `OPENBOT_SHARED_COMPUTER`. Sur ce
  fournisseur, toutes les personnes partagent un ordinateur, et les sessions sont sur son disque ;
  l'accord multiplierait ces sessions et les tiendrait fraîches, sans que personne regarde.
  Conséquence : l'instance WeValue, qui tourne sur l'ordinateur partagé, n'a pas d'accord tant
  qu'elle ne passe pas au superviseur, qui donne un ordinateur à chaque personne. Écartée : permettre
  l'accord sur ce fournisseur, et le dire à l'administrateur et dans le guide du RSSI.

## Terminé quand

Issue 1 :

- Les pages `agents.md`, `administrateurs.md` et `rssi.md` décrivent les Mots de passe tels qu'ils
  sont sur `main` : le formulaire et ses quatre réponses, le code, l'écran, la capacité, le
  chiffrement, le registre, les trois refus, le masquage, le partage de l'ordinateur entre les
  collègues IA d'une personne et, sur l'ordinateur partagé, entre les personnes.
- `agents.md:442` ne parle plus de « coffre ». Chaque référence au code a été relue.

Issue 2 :

- Juste après une connexion par le formulaire, réussie ou non, l'instantané de la même page ne
  contient pas le nom d'utilisateur dans le champ rempli par l'ordinateur. Vérifié par un test.
- Ni le message d'erreur, ni l'adresse de la page atteinte rendus au modèle ne contiennent le nom
  d'utilisateur, tel quel ou encodé (`%40`). Vérifié par un test.

Issue 3 :

- Une demande échue est fermée sans que personne la relise, et le tour qui l'attendait reprend avec le
  résultat « expired ». Vérifié par un test, y compris avec deux balayages concurrents.
- Un sous-agent qui rend la main ferme sa demande de connexion ouverte. Vérifié par un test.

Issue 4a :

- L'enveloppe d'une page lue nomme son origine, et une fonction dit si la conversation contient un
  contenu extérieur autre que des pages d'une origine donnée. Une enveloppe imbriquée qui nommerait
  l'origine de l'accord ne trompe pas la fonction. Vérifié par des tests.
- La règle existante ne change pas de verdict. Vérifié par ses tests.

Issue 4b :

- La capacité ouverte et l'accord donné, une demande sans navigateur de ce collègue IA pour ce site
  se remplit sans formulaire, sans suspendre le tour. Vérifié par un test.
- Dans la conversation ouverte, le formulaire s'ouvre comme aujourd'hui, accord ou non. Vérifié par
  un test.
- Le modèle reçoit la phrase de la méthode `granted`, et jamais la vue de la demande. Vérifié par un
  test.
- Le formulaire s'ouvre comme aujourd'hui dans chacun de ces cas, vérifiés par des tests :
  - sans accord ;
  - la capacité des accords fermée, ou `passwordManager` fermée ;
  - la capacité fermée puis rouverte ;
  - un autre collègue IA ;
  - une autre personne avec le même collègue IA ;
  - un collègue IA isolé que d'autres utilisent, ou publié pour l'équipe ;
  - un agent externe ;
  - un collègue IA modifié depuis la dernière confirmation ;
  - un autre site, sous-domaine ou `http` compris, et l'origine d'un fournisseur d'identité connu ;
  - deux accords sur le même site ;
  - un accord suspendu, une autre demande ouverte pour le même site, ou le plafond atteint ;
  - un contenu extérieur au sens de la condition 8 ;
  - un accord sans usage ni confirmation depuis 90 jours ;
  - sur l'ordinateur partagé (question 14) ;
  - un collègue IA supprimé, une personne qui n'y a plus accès, une personne retirée.
- Un échec par accord fait une seule tentative, rouvre le formulaire et suspend l'accord. Une
  redemande dans les 10 minutes suspend aussi l'accord. Une connexion réussie par le formulaire,
  case cochée, le rétablit ; une prise en main ne le rétablit pas. Vérifié par des tests.
- La case n'apparaît pas pour une origine `http`, un fournisseur d'identité connu, ou un collègue IA
  qui ne peut pas recevoir d'accord ; son libellé vient du serveur. Vérifié par des tests.
- Ni le résultat de l'outil, ni les lignes du registre, ni les journaux du serveur sur ces chemins ne
  portent le nom d'utilisateur ou le mot de passe. Vérifié par un test qui lit les trois.
- Le registre note l'accord donné, retiré, suspendu avec sa raison, chaque connexion par accord avec
  son initiateur, et la condition qui manque quand l'accord ne sert pas. L'avis part à la première
  utilisation seulement. Vérifié par des tests.
- Les pages `administrateurs.md` et `rssi.md` du guide sont à jour, et la spec 04 compte treize
  interrupteurs.

Issue 4d :

- L'écran « Mots de passe » montre les accords, leur suspension et sa raison, et permet de les
  retirer. Il dit que le retrait ne déconnecte pas. Capacité fermée, il montre encore les accords et
  les identifiants, pour les retirer et les supprimer. Vérifié par un test de l'app ou une
  démonstration filmée.
- La page `agents.md` du guide est à jour, phrase de `agents.md:268-269` comprise.

## Découpage en issues

Toutes dans le dépôt `escouade`, lot hors lot, étape v1 sauf l'issue 4c (question 6).

- **Issue 1. Guide : les Mots de passe tels qu'ils sont** (§7, sans l'accord).
  - Zone sensible : non. Prérequis : aucun. Avec #191.
  - [#222](https://github.com/wevalue-consulting/escouade/issues/222).
- **Issue 2. Le nom d'utilisateur masqué après une connexion** (§1).
  - Zone sensible : non. Prérequis : aucun.
  - [#223](https://github.com/wevalue-consulting/escouade/issues/223).
- **Issue 3. Une demande de connexion échue fermée, et le tour repris** (§2).
  - Zone sensible : non. Prérequis : aucun.
  - [#224](https://github.com/wevalue-consulting/escouade/issues/224).
- **Issue 4a. L'origine des pages dans l'enveloppe du contenu extérieur** (§3, condition 8).
  - Zone sensible : oui, `server/src/approvals/` (règles d'approbation).
  - Prérequis : aucun.
  - [#229](https://github.com/wevalue-consulting/escouade/issues/229).
- **Issue 4b. L'accord sans navigateur** : table, migration, capacité, remplissage, suspension, plafond,
  durée, avis, registre, la case du formulaire (§3 à §5).
  - Zone sensible : oui, migration `server/drizzle/`. Une revue de sécurité est demandée en plus, car
    l'issue touche aux identifiants des personnes.
  - Prérequis : #223 et #229. La question 14 est tranchée avant de coder.
  - [#225](https://github.com/wevalue-consulting/escouade/issues/225).
- **Issue 4c. L'accord dans la conversation ouverte** : le navigateur joint la conversation à la demande ;
  sans elle, ou si elle ne correspond pas à l'appel, le formulaire s'ouvre.
  - Zone sensible : oui, `server/src/approvals/` si la règle change.
  - Prérequis : #225. Étape : plus tard.
  - [#230](https://github.com/wevalue-consulting/escouade/issues/230).
- **Issue 4d. Voir et retirer ses accords** : l'écran « Mots de passe » et `agents.md` (§6, §7).
  - Zone sensible : non. Prérequis : #225.
  - [#231](https://github.com/wevalue-consulting/escouade/issues/231).
