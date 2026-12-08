<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 07 · Les visages des collègues IA

Statut : en revue. Version d'origine validée par Yacine le 4 décembre 2026, reprise le même jour
selon les arbitrages de Félix ([#68](https://github.com/wevalue-consulting/escouade/issues/68)), les
deux revues Elephant-Goldfish, puis le retour de la session de pilotage de Félix sur la PR
[#72](https://github.com/wevalue-consulting/escouade/pull/72).

Spec 16 (7 décembre 2026, décision de Yacine confirmée par Félix le même jour) : la pastille du béret part avec
le marqueur de chef d'équipe, et le texte alternatif ne dit plus le rôle. Les états restent. Voir la
[spec 16](16-sans-chef-d-equipe-marque.md).

Étape : v1 (béret et états, sur les têtes livrées), pilote administration (dépôt d'un avatar). Lot :
hors lot.

## Pourquoi

Un collègue IA avec un visage et un rôle clair se reconnaît d'un coup d'œil. L'agent doit voir sans
lire qui est le chef d'équipe, et si un collègue travaille, attend sa validation ou a fini.

## Objectifs et non-objectifs

Objectifs :

- Le chef d'équipe se reconnaît partout à son béret : sur une tête livrée en v1, et aussi sur une
  image déposée au pilote.
- L'état d'un collègue IA se voit dans la conversation et dans la barre latérale, sans reposer sur la
  seule couleur.
- Un administrateur choisit l'avatar d'un collègue IA parmi les têtes livrées (v1), ou en déposant
  une image (pilote administration).

Non-objectifs :

- De nouvelles têtes : les 24 existantes suffisent pour la v1. *Levé le 2026-12-07 pour leur
  dessin, pas pour leur nombre : voir « Révision du 2026-12-07 ».*
- Un avatar déposé qui change d'expression.
- Un nouveau signal côté serveur pour les états : la v1 assemble ceux qui existent (§2).

## Ce qui existe déjà

- **Les 24 têtes** (`app/src/components/agents/colleague-face.tsx`, PR
  [#1](https://github.com/wevalue-consulting/escouade/pull/1)), au style des maquettes
  (`docs/maquettes/`). La tête vient d'une graine propre au collègue (`avatarSeed`, colonne
  `agent_profiles.avatar_seed`, `server/src/db/schema/coworker.ts:41`), et un écran de choix existe
  (`face-picker.tsx`). Pour un collègue du paquet, la synchronisation réécrit la graine à chaque
  démarrage (`server/src/tenant-package.ts:1380-1404`).
- **Cinq états animés** dans le composant (`idle`, `working`, `thinking`, `waiting`, `done`) : au
  repos, au travail, réfléchit, attend une validation, a fini. « Attend une validation » porte une
  pastille orange `#fb5f24` marquée d'un « ! », « a fini » une pastille verte `#00936a` marquée d'une
  coche, toutes deux en haut à droite (`colleague-face.tsx:283-318`). Ils s'arrêtent sous
  `prefers-reduced-motion`. Mais la conversation et la barre latérale ne passent pas l'état au
  composant (`BotOrb`, `app/src/components/agents/bot-orb.tsx`) : on n'y voit que la tête au repos.
  La barre latérale montre seulement un indicateur de frappe quand la conversation est occupée
  (`ChannelAvatar` à 32 pixels, `app/src/components/app-sidebar/channel-item-content.tsx:36-39`) ;
  la plus petite tête, dans la conversation, fait 20 pixels (`channel-chat.tsx:1813`).
- **Les signaux d'activité**, chacun à sa place :
  - le serveur sait ce qui travaille dans une conversation sans navigateur : les relais et les
    routines seulement (`ChannelWork`, `server/src/channels/working.ts:43-66`). Il ne connaît ni les
    sous-agents, ni les validations en attente, ni « a fini » ;
  - la barre latérale reçoit, par les évènements des conversations, le drapeau `busy` et la liste
    `work` de chaque conversation (`app/src/lib/channels/use-channel-events.ts:107-118`,
    `app/src/lib/channels/queries.ts:24-36` et `:95-102`) ;
  - la conversation sait si son tour est en cours dans le navigateur (`turnsInFlight`) ou repris par
    le serveur après une validation (`carryingOn`) (`app/src/components/channels/channel-chat.tsx:963-1010`) ;
  - la boîte des validations en attente (`GET /api/approvals`) donne, pour chaque carte, le
    `botId` et le `threadId` (`app/src/lib/approvals.ts`), et `useWaitingByBot` les range par
    collègue (`app/src/components/approvals/waiting.tsx:291`) ;
  - un appel de sous-agent (`run_subagent`, `shared/subagent.ts`) se voit dans le flux du tour, et
    l'interface le dessine déjà (`tool-activity.tsx`).
- **Le béret** est l'accessoire de deux têtes : `tete-06`, celle de l'Assistant général du paquet
  par défaut, et `tete-15` (`colleague-face.tsx:58` et `:67`). Il n'est lié à aucun rôle. Chaque
  tête a un seul accessoire : dessiner le béret sur la tête remplacerait des lunettes ou un chapeau.
- **Le texte alternatif** est le nom du collègue, sans son état.
- **Les pièces jointes** sont rangées dans Postgres (table `attachments`,
  `server/src/db/schema/core.ts:547`), avec un type reconnu sur le contenu (`sniffMimeType`,
  `server/src/channels/attachment-mime.ts:148`, qui reconnaît le PNG) et des plafonds de taille.
  Chacune appartient à une conversation (`channelId` obligatoire, supprimée avec elle). Elles sont
  servies depuis l'origine de l'application, avec `nosniff` (`server/src/channels/attachments.ts:1341`).
- **Aucune politique de sécurité du contenu** n'est posée par Escouade : aucun
  `Content-Security-Policy` dans `server/src`.
- **Rien ne stocke d'avatar déposé** aujourd'hui.

## Ce qu'on ajoute

1. **Le béret devient le signe du chef d'équipe.** C'est une petite pastille en forme de béret,
   superposée en haut à gauche de l'avatar d'un collègue marqué chef d'équipe (spec 01), sur toute
   tête livrée. Le dessin du béret (`colleague-face.tsx:176-186`) quitte les accessoires pour cette
   pastille. Les deux têtes qui le portaient en reçoivent un autre, absent de leur couleur :
   `tete-06` l'étoile (`star`), `tete-15` les joues (`cheeks`). On voit la pastille dans la barre
   latérale, dans la conversation et à l'étape « Vos collègues IA » de la première connexion
   (spec 03), puis dans le catalogue quand il existera (spec 02).
2. **L'état visible.** La conversation et la barre latérale passent l'état au composant. En plus de
   l'animation, un marqueur d'état est superposé en bas à droite de l'avatar, une forme par état
   visible, pas seulement une couleur :
   - au travail (et réfléchit) : trois points sur fond bleu `#2f6a91` ;
   - attend une validation : rond orange `#fb5f24` marqué d'un « ! », comme la pastille actuelle ;
   - a fini : rond vert `#00936a` marqué d'une coche, comme la pastille actuelle ;
   - au repos : pas de marqueur.
   Les pastilles actuelles, en haut à droite, descendent en bas à droite, et le haut reste au béret.
   L'état se tire de signaux qui existent déjà, sans rien ajouter au serveur :

   | État | Signal dans la conversation | Signal dans la barre latérale |
   |---|---|---|
   | Attend une validation | Une demande `pending` dans `GET /api/approvals` avec le `botId` du collègue et le `threadId` de la conversation. Les questions de la boîte ne comptent pas : pas d'état pour elles en v1. | Idem, pour la conversation de la ligne. |
   | Au travail | Le tour de la conversation est en cours (`turnsInFlight` > 0), repris par le serveur après une validation (`carryingOn`), ou porté par la jonction du fil quand elle rejoint un tour que le collègue n'a pas fini (pas `agent.isRunning`, vrai aussi le temps de rejoindre un fil au repos). Ou ce que la barre latérale en sait : le drapeau `busy` de la ligne de la conversation, ou du `work` dans la conversation. Pour un spécialiste consulté (spec 01), l'appel de consultation commencé dans ce tour, sans résultat. | Le drapeau `busy` de la conversation, ou toute entrée de `work` de la conversation (relais, routine) : un relais nomme le collègue interrogé, et celui de la conversation attend sa réponse. |
   | Réfléchit | Le même marqueur que « au travail » (question 1). L'animation `thinking` tant que le flux porte du texte sans appel d'outil en cours, `working` pendant un appel d'outil. | Le même marqueur que « au travail ». |
   | A fini | Le dernier signal « au travail » vient de s'éteindre, et la boîte des validations a été relue depuis sans carte en attente pour lui : 30 secondes, puis au repos. Jusqu'à cette relecture, 12 secondes au plus, il reste « au travail ». Un `busy` qui passe de vrai à absent n'est pas une fin : le serveur ne l'écrit dans la liste qu'à vrai, pour une conversation qui a du `work`, et une relecture de la liste efface celui d'un tour. Le collègue revient alors au repos sans « a fini ». | Idem. |
   | Au repos | Aucun des signaux. | Aucun des signaux. |

   - L'ordre, quand plusieurs signaux valent : attend une validation, puis au travail, puis a fini.
   - « A fini » se calcule dans le navigateur et ne se garde pas : après un rechargement, le collègue
     est au repos.
   - Une consultation lancée dans un tour sans navigateur (relais, routine) ne se voit que par le
     chef, au travail.
   - Conversation de groupe : un seul marqueur, pour le groupe, sur l'avatar entier, et pas de
     béret. Sur la page d'une conversation de groupe, la tête au-dessus de chaque réponse suit sa
     ligne (#540) : elle réfléchit tant que la ligne est en file ou en cours, attend une validation
     pour une ligne `waiting` qui n'est pas une question de ce collègue dans le groupe, et a fini
     seulement pour une ligne terminée. Une ligne en échec, ou qui attend la réponse de la personne
     à une question, revient au repos.
   - Précisé par le pilotage le 5 décembre 2026 (PR 160) ; Félix et Yacine peuvent y revenir.
3. **Le texte alternatif dit le rôle et l'état** : « Subventions, au travail » ; « Chef d'équipe,
   attend votre validation ». Un changement de texte alternatif n'est pas annoncé par un lecteur
   d'écran : le passage à « attend votre validation », et lui seul, est aussi annoncé par une région
   `aria-live` polie.
4. **Déposer un avatar** (pilote administration).
   - **Qui** : un administrateur, pour tout collègue IA, y compris ceux du paquet. L'avatar déposé
     prime sur la tête livrée tant qu'il existe ; « Revenir à une tête livrée » le supprime.
   - **Le fichier** : une image PNG seulement, carrée, de 128 à 512 pixels de côté, 200 Ko au plus.
     Le type est vérifié sur le contenu, pas sur le nom, par `sniffMimeType`. L'en-tête PNG est lu
     avant tout décodage : taille déclarée, profondeur et type de couleur valides. La suite du
     fichier est parcourue bloc par bloc : longueurs cohérentes, sommes de contrôle justes, `IEND`
     en dernier, rien après.
   - **Les métadonnées retirées sans bibliothèque d'images** : on ne garde que les blocs `IHDR`,
     `PLTE`, `tRNS`, `IDAT` et `IEND`, dans leur ordre, sans les modifier. Tout autre bloc (`tEXt`,
     `iTXt`, `zTXt`, `eXIf`, `iCCP`, `tIME`, ceux d'une image animée) est retiré. Une image animée
     est donc réduite à son image par défaut.
   - **Le stockage** : une table `agent_avatars` (identifiant du collègue en clé, supprimée avec lui,
     octets, taille, empreinte SHA-256, date, qui l'a déposé), dans Postgres comme les pièces
     jointes, pour qu'un seul `pg_dump` restaure tout. Pas dans la table `attachments`, qui attache
     chaque fichier à une conversation. La synchronisation du paquet ne touche pas cette table : un
     avatar déposé survit au redémarrage. Une migration, une à la fois (label `migration`).
   - **L'origine séparée** : la variable `AVATAR_ORIGIN` (par exemple
     `https://avatars.escouade.exemple`), un nom et un certificat à part, qui pointent sur le même
     serveur. Le serveur ne sert les avatars que pour une requête adressée à cette origine, et
     l'origine de l'interface refuse leur chemin. Réponse : `Content-Type: image/png` imposé,
     `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'`, aucun cookie.
   - **Des liens signés** : l'API ne donne l'adresse d'un avatar qu'à une personne connectée, signée
     par `AVATAR_SIGNING_KEY` (HMAC-SHA256 sur le collègue, l'empreinte et l'échéance), valable 24
     heures. L'origine des avatars n'a pas de session : la signature tient lieu de droit de lecture.
     Un lien expiré ou altéré reçoit un refus.
   - **Sans configuration** : sans `AVATAR_ORIGIN` ou sans `AVATAR_SIGNING_KEY`, le dépôt est fermé,
     le serveur démarre, et l'écran le dit : « Le dépôt d'avatar n'est pas configuré sur ce
     déploiement : posez AVATAR_ORIGIN et AVATAR_SIGNING_KEY, puis redémarrez Escouade. »
   - **Les textes de refus**, que lit l'administrateur : « Ce fichier n'est pas une image PNG. » ;
     « L'image doit être carrée : elle mesure <L> × <H> pixels. » ; « L'image doit mesurer de 128 à
     512 pixels de côté : elle en mesure <N>. » ; « Le fichier pèse <N> Ko, 200 Ko au plus. »
   - **Le guide d'installation** décrit le nom, le certificat et les deux variables. Si l'exploitant
     pose une politique de sécurité du contenu devant Escouade, il ajoute l'origine des avatars à
     `img-src`.

## Autres voies écartées

1. **Accepter le SVG.** Écartée (arbitrage de Félix, #68) : un SVG peut porter du script, donc une
   attaque stockée contre tout agent qui voit l'avatar.
2. **Convertir à la volée tout format déposé en PNG.** Écartée pour la v1 : une bibliothèque de
   traitement d'images de plus, pour un besoin qu'un PNG couvre.
3. **Dire l'état par l'expression du visage seule.** Écartée : un avatar déposé n'a pas d'expression,
   et une expression ne suffit pas à tous les agents. Le marqueur superposé fonctionne pour tous.
4. **Garder le béret sur deux têtes au choix.** Écartée : le béret ne dirait plus rien du rôle.
5. **Dessiner le béret à la place de l'accessoire de la tête.** Écartée : il effacerait l'accessoire
   et ne marcherait pas sur une image déposée.
6. **Le dépôt d'avatar en v1.** Écartée (décision du mainteneur, confirmée par Félix) : les 24 têtes
   suffisent à la première instance, et le dépôt demande un stockage et une origine séparée. Il vient
   avec le pilote, pour les administrations qui veulent leurs propres images.
7. **Un signal d'état côté serveur** (étendre `working.ts` aux sous-agents, aux validations et à
   « a fini »). Écartée pour la v1 : le navigateur a déjà chacun de ces signaux, et une table
   d'états en plus serait une copie que le serveur devrait tenir à jour.
8. **Des avatars publics sur l'origine séparée**, à une adresse impossible à deviner. Pas écartée :
   plus simple, mais un lien copié resterait valable pour toujours. Question ouverte 3.
9. **Ranger l'avatar dans la table des pièces jointes.** Écartée : une pièce jointe appartient à une
   conversation et disparaît avec elle.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Un fichier déposé piégé (script, image malformée). | PNG seulement, type vérifié sur le contenu, blocs parcourus et sommes de contrôle vérifiées, taille bornée, origine séparée, type imposé à la lecture. |
| Une image déposée garde des données personnelles (lieu, auteur, date). | Seuls `IHDR`, `PLTE`, `tRNS`, `IDAT` et `IEND` sont gardés. |
| Un lien d'avatar circule hors du déploiement. | Lien signé, valable 24 heures. |
| La pastille du béret et le marqueur d'état se gênent sur un petit avatar. | Béret en haut à gauche, état en bas à droite ; essai à 20 pixels, la plus petite taille. |
| L'état ne se perçoit pas sans la couleur. | Une forme par état et un texte alternatif qui dit l'état. |
| « A fini » reste affiché ou disparaît trop vite. | 30 secondes, puis au repos ; question ouverte 2. |
| L'animation gêne une personne sensible au mouvement. | Arrêt sous `prefers-reduced-motion`, déjà en place. |
| L'avatar d'une administration reprend la charte ou les dessins d'un autre produit. | Le guide administrateurs rappelle qu'on ne dépose que des images dont on a les droits. |

## Questions ouvertes

1. Quatre états visibles ou cinq ? « Réfléchit » et « au travail » se distinguent mal en petit.
   Proposition : un seul marqueur pour les deux (« au travail »), l'animation gardant la nuance.
2. Combien de temps dure « a fini » ? Proposition : 30 secondes.
3. Avatars servis par des liens signés ou publics ? Proposition : signés, valables 24 heures.

## Terminé quand

V1 (issue 1), sur les têtes livrées :

- Le chef d'équipe porte sa pastille de béret, en haut à gauche, dans la barre latérale, la
  conversation et l'étape « Vos collègues IA », test à l'appui.
- Aucune tête livrée ne porte plus le béret comme accessoire : `tete-06` porte l'étoile et `tete-15`
  les joues, test à l'appui.
- Les états se voient dans la conversation et dans la barre latérale, selon la table « état ←
  signal », par une forme et pas seulement par une couleur, test à l'appui pour chaque ligne de la
  table.
- Le marqueur « attend une validation » est orange `#fb5f24`, comme la pastille actuelle.
- « A fini » s'affiche 30 secondes, puis le collègue revient au repos, test à l'appui.
- Le passage à « attend votre validation » est annoncé par un lecteur d'écran, test à l'appui.
- Le texte alternatif d'un avatar dit le nom, le rôle de chef d'équipe s'il l'est, et l'état, test à
  l'appui.
- Page du guide `docs/guide/agents.md` ou `docs/guide/administrateurs.md` à jour.

Pilote (issue 2) :

- Un administrateur dépose un PNG comme avatar ; une autre personne ne le peut pas, test à l'appui.
- Un SVG, un SVG renommé en `.png`, une image non carrée, trop petite, trop grande ou trop lourde,
  ou un PNG aux blocs mal formés est refusé par le texte prévu, test à l'appui.
- Un PNG avec un bloc `tEXt` ou `eXIf` est servi sans ce bloc, test à l'appui.
- Le fichier est servi depuis `AVATAR_ORIGIN` seulement, avec `nosniff`, un type imposé et un lien
  signé ; un lien expiré ou altéré est refusé, test à l'appui.
- La pastille du béret et le marqueur d'état s'affichent sur une image déposée, test à l'appui.
- Un avatar déposé sur un collègue du paquet survit au redémarrage, test à l'appui.
- Sans `AVATAR_ORIGIN` ou `AVATAR_SIGNING_KEY`, le dépôt est fermé et le serveur démarre, test à
  l'appui.
- Pages du guide `docs/guide/administrateurs.md` et du guide d'installation à jour.

## Découpage en issues

Toutes dans le dépôt `escouade`.

1. Pastille du béret, accessoires de `tete-06` et `tete-15`, états visibles dans la conversation et
   la barre latérale selon la table « état ← signal », texte alternatif et annonce (v1). Prérequis :
   spec 01, issue 2 (marqueur chef d'équipe).
   [#86](https://github.com/wevalue-consulting/escouade/issues/86).
2. Dépôt d'un avatar en PNG : table `agent_avatars` et sa migration, contrôle et nettoyage du
   fichier, origine séparée et liens signés (pilote administration, zone sensible : migration).
   Prérequis : issue 1. [#100](https://github.com/wevalue-consulting/escouade/issues/100).

## Révision du 2026-12-07 : le dessin « Regard »

Félix juge les 24 têtes « simples et moches » et veut plus de vie, au niveau du point d'OpenAI : une
forme simple, dont tout le soin passe dans le mouvement. Sur trois directions maquettées (audit de
forme du 7 décembre), il choisit « Regard ». Il indique que Yacine est d'accord.
[#539](https://github.com/wevalue-consulting/escouade/issues/539).

- **Le dessin.** Une pastille à deux yeux, sans bouche ni accessoire. Les accessoires décrits plus
  haut, l'étoile de `tete-06` et les joues de `tete-15` compris, n'existent plus.
- **L'identité.** Chaque `tete-NN` garde sa teinte et reçoit une silhouette : ronde, galet, carré
  doux ou dôme. Les 24 couples sont distincts. Les teintes sont des jetons de la tête,
  `--colleague-1` à `--colleague-8` avec leur accent, posés sur `.colleague-face`.
- **Les états.** Ils se lisent aux yeux :
  - au repos, rien ne bouge (avant, la tête clignait sans fin) ;
  - « réfléchit » lève les yeux ;
  - « au travail » les baisse et balaie ;
  - « attend » les ouvre grand et sautille deux fois ;
  - « a fini » les fait sourire.
- **Les marqueurs.** Le marqueur garde sa forme, sa couleur et sa place. Le « ! » bat trois fois au
  lieu de battre sans fin.
- **Les mouvements.** Une animation qui dure le temps d'un tour s'arrête d'elle-même au bout de
  5 s au plus, partout et quelle que soit la taille de la tête : listes, barre latérale (32 pixels),
  marqueur d'un groupe (WCAG 2.2.2). La tête garde alors la pose de l'état, et le marqueur sa forme.
  Seule la tête de l'en-tête de la conversation ouverte bouge tant que le collègue IA travaille ou
  réfléchit : c'est l'indicateur d'état de la conversation. Arbitrage du pilotage, après la revue de
  la PR 545. Tout mouvement attend `prefers-reduced-motion: no-preference`. Les yeux gardent la pose
  de l'état.
- **Le contraste des yeux.** Les yeux blancs gardent au moins 3:1 sur le haut du corps, dans toutes
  les poses. L'accent de la teinte 2 passe pour cela de `#9af5d3` à `#7fe0be` (de 2,9:1 à 3,08:1,
  mesuré dans Chromium). La teinte elle-même ne change pas.
- **Ce qui ne change pas.** Le béret, le texte alternatif, `ColleagueFace` et ses props, et l'avatar
  déposé (#100). Le béret prend la couleur du texte, cerclée de celle du fond, pour se lire en
  sombre.
