<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Guide de l'administrateur

## Avant de commencer

**Conversations dans votre base, et seulement là.** Le serveur conserve les conversations et la
mémoire des collègues IA dans sa propre base PostgreSQL. C'est le seul mode : le mode CopilotKit
Intelligence est retiré du code. Le serveur démarre sans aucune variable `INTELLIGENCE_*` ni clé
CopilotKit, et ignore celles qu'un ancien `.env` contiendrait. Il les nomme au démarrage
(`intelligence-variables-ignored` dans le journal) : un déploiement qui tournait sur Intelligence
retrouve un historique vide, ses anciennes conversations n'étant pas dans PostgreSQL. Retirez-les.
`THREAD_STORE=intelligence`, lui, empêche le serveur de démarrer, avec un message qui dit quoi
corriger. Learning (CopilotKit), retiré, et la vérification de licence sont partis avec ce
mode, et la bannière d'aide de CopilotKit est retirée : l'écran **Configuration** des
paramètres n'a plus de ligne pour eux. Enregistrer une tâche pour l'apprendre à un collègue IA
envoyait l'enregistrement à Learning (CopilotKit), retiré : tant qu'il n'a pas d'autre destination, l'application masque
**Former un collègue IA**, **Paramètres > Navigateurs** (qui sert à connecter l'Enregistreur) et
**Enregistrer une tâche** sous l'écran d'un collègue IA, le serveur refuse d'enregistrer dans le
navigateur d'un collègue IA, et l'extension Recorder refuse elle-même d'enregistrer. L'extension
n'a plus de quoi envoyer un enregistrement : elle ne garde aucun jeton pour cela et n'ouvre aucune
connexion vers une passerelle (#139). Un enregistrement fait avant reste dans le navigateur qui l'a
fait, sans être envoyé nulle part, jusqu'à ce que la personne l'efface depuis l'extension ou la
déconnecte ; si sa connexion prend fin autrement (révoquée, déconnectée par l'organisation), il
attend 7 jours qu'elle se reconnecte, puis s'efface. La stratégie d'entreprise
`AllowedIntelligenceUrls` de l'extension, qui listait les passerelles permises, n'existe plus :
elle n'a plus d'effet, et peut être retirée des stratégies de groupe. `OpenBotUrl` reste.

**Si la machine disparaît, que retrouverez-vous ?** Demandez à l'exploitant la date de la
dernière [sauvegarde restaurée sur une autre machine](../deployment.md#sauvegarder-et-restaurer-la-base).
Convenez d'un délai acceptable de reprise et de la quantité de travail que vous pouvez perdre.
Préparez un fil d'essai et une valeur fictive du coffre pour le contrôle. Après restauration,
vérifiez les droits et rapprochez les opérations en attente des courriels et documents déjà
créés avant d'autoriser une reprise. La sauvegarde de la base ne remet pas les applications
connectées dans leur état antérieur.

**Un seul serveur par base.** Le verrou des conversations est local au processus du serveur : un
seul serveur peut tourner sur une base. Le serveur le fait respecter. Au démarrage, il prend un
verrou d'instance dans PostgreSQL ; si un autre serveur tourne déjà sur la même base, il refuse de
démarrer, sort avec le code 78 et écrit :

> Un autre serveur Escouade tourne déjà sur cette base. Escouade ne prend en charge qu'un seul
> serveur par base (#13) : arrêtez l'autre, puis relancez celui-ci.

Dans l'image tout-en-un, ce refus arrête le conteneur (il ne redémarre pas en boucle) ; le
service `server` de Docker Compose, lui, est relancé par Docker, de moins en moins souvent (au plus
une fois par minute), et répète le refus tant que l'autre serveur tourne. Pour une mise à jour,
arrêtez l'ancien serveur avant de lancer le nouveau : Docker Compose le fait de lui-même. Les migrations, les routines et le nettoyage des pièces jointes ne prennent pas ce
verrou et tournent à côté du serveur. Le verrou d'un serveur arrêté tombe tout de suite, même
arrêté brutalement (`kill -9`) ; si c'est sa machine ou le réseau qui tombe, il tombe au bout d'une
minute environ (détection d'une connexion morte : 30 s sans trafic, puis trois sondes à 10 s). Si
PostgreSQL redémarre, le serveur perd son verrou : il écrit `verrou-instance-perdu` dans le
journal, termine en 5 s au plus l'écriture des conversations en attente, et sort en erreur. Il est
relancé dans la seconde (par s6 dans l'image tout-en-un, par Docker sous Compose) et reprend son
verrou dès que PostgreSQL est revenu ; si un autre serveur l'a pris entre-temps, il est refusé. Le serveur a besoin d'une connexion directe à PostgreSQL, ou d'un
répartiteur en mode session : derrière PgBouncer en mode transaction, le verrou ne tient pas. Il
garde aussi ouverte une connexion `escouade-tour-du-siege`, où il prend un verrou par ordinateur
de collègue IA, pour le jour où plusieurs serveurs partageront la base (#13) ; aujourd'hui, c'est
une file dans le serveur qui fait passer une à une les frappes et les touches de l'ordinateur d'un
même collègue IA (#837).
Plusieurs serveurs sur une base, c'est [#13](https://github.com/wevalue-consulting/escouade/issues/13).
Voir [Réplicas](../deployment.md#réplicas).

**Conversations en mémoire, et ce qui se passe à la borne.** Le serveur garde en mémoire au plus
1 000 conversations, toutes personnes confondues : chaque fil de sous-agent ou de consultation
compte, comme, dans une conversation à plusieurs, le fil de chaque collègue IA pour chaque membre.
Au-delà, la conversation la moins récemment utilisée quitte la mémoire, mais pas la base : quand
quelqu'un la rouvre, lui écrit, ou qu'un tour du serveur la lit (validation, livraison, résumé),
le serveur la relit en base, entière, pour son seul propriétaire, même des jours plus tard. Rien
n'est perdu, et rien n'est à faire. Chaque conversation retirée de la mémoire laisse une ligne en
français dans le journal du serveur (« Conversation … retirée de la mémoire du serveur : … »). Au
démarrage, seules les 1 000 plus récentes sont remises en mémoire ; les autres viennent à la
demande. Les bornes (1 000 conversations, 100 runs par conversation, 512 Mo) sont fixes : voir
[Conversations en mémoire](../deployment.md#conversations-en-mémoire) dans le guide de
déploiement. Pour suivre le nombre de conversations de l'instance :
`select count(*) from local_threads;`.

Si la base ne peut pas enregistrer un tour (disque plein, base arrêtée), le journal dit « Conversation … :
l'écriture en base a échoué ; elle reste en mémoire ». La personne lit sa réponse, et la conversation dit
que ses derniers échanges ne sont pas encore enregistrés (#2151). Le serveur réessaie seul, au bout de
5 secondes, puis de plus en plus rarement, au plus toutes les 60 secondes. Le tour suivant de cette
conversation enregistre aussi ceux qui manquaient (#1928). Base arrêtée, la page ne peut pas lire cet
avis : elle dit que le serveur ne répond pas. La ligne `tours-en-retard` du journal donne,
à chaque essai, le nombre de conversations qui restent (`restent`).

**Disque plein : libérez de la place, puis attendez `"restent":0` avant de redémarrer.** À l'arrêt, le
serveur fait un dernier essai, en 4 secondes au plus. Ce qui n'est pas enregistré à ce moment est perdu,
comme lors d'un arrêt brutal. `/health` ne regarde ni la base ni le disque : surveillez l'espace libre à part.

Si c'est le tour lui-même qui ne peut pas s'écrire, le journal dit au deuxième essai « Conversation … :
la base a refusé deux fois le tour … » : ses messages sont enregistrés, mais pas le détail de ses étapes. Un caractère que PostgreSQL refuse, collé dans un
message (le caractère nul, ou une moitié d'emoji), n'arrête plus l'enregistrement : il est enregistré
comme « � ».

**Avant la mise à jour qui apporte cette correction (#1928)**, cherchez dans le journal du serveur
« l'écriture en base a échoué ; elle reste en mémoire ». La mise à jour redémarre le serveur, et une
conversation ainsi bloquée y perd ses derniers messages. La ligne donne l'identifiant de la
conversation ; cette commande donne l'adresse de la personne à prévenir :
`select u.email from users u where u.id in (select user_id from channel_threads where thread_id = '<identifiant>' union select owner_id from local_threads where id = '<identifiant>');`.
Si elle ne rend rien, le fil peut être celui d'un travail lancé par le serveur. Demandez à la personne
d'ouvrir la conversation et de copier ce qu'elle veut garder, puis faites la mise à jour.

Si la base ne répond pas au moment de relire une conversation, le serveur ne la sert pas vide : la
route des messages, la reprise du flux et l'envoi d'un message répondent 503, et le journal dit
« Conversation … : la relecture en base a échoué ». Pendant la panne, une conversation neuve
reçoit aussi 503 : le serveur ne peut pas savoir si elle existe déjà. Les personnes lisent sous
leur message qu'il n'a pas été envoyé, et le renvoient. Rien n'est écrit, et rien n'est perdu : la
conversation se relit dès que la base répond. Une relecture lente, que l'app cesse d'attendre au
bout de 1,5 seconde, ne perd rien non plus : le message suivant s'ajoute à l'historique en base,
sans le remplacer. De même, un message absent de l'écran reste en base : une interface dessinée par
un collègue IA, que le navigateur ne renvoie jamais, ou un tour que l'app ne sait pas lire. Une
conversation qui en contient est relue en base après chaque message, ce qui coûte une lecture de
ses 100 derniers runs au plus. Seul un « Régénérer » remplace la fin d'une conversation : le bouton
**Réessayer** de l'app en est un, et un client AG-UI peut en envoyer. Le serveur le refuse quand il
retirerait une étape déjà faite, un appel d'outil ou son résultat, que le collègue IA referait
(#599). Parti d'une conversation que le serveur n'avait pas relue en base, il ne coupe rien :
l'ancienne réponse reste, suivie de la nouvelle.

**Mise à jour qui supprime des données (lot 3, C, #32).** Deux migrations passent au démarrage de
cette version. `0092_channel_threads` renomme la table des fils de conversation
(`intelligence_channel_mappings` devient `channel_threads`) sans toucher à ses lignes.
`0093_retrait_intelligence` supprime les tables de Learning (`learning_*`), la liaison des
enregistrements (`recorder_trajectory_bindings`) et deux colonnes de `personal_memories`
(`intelligence_memory_id`, `intelligence_digest`) ; les mémoires elles-mêmes restent. Faites une
sauvegarde de la base juste avant de déployer : c'est le seul retour arrière. Revenir à l'image
précédente sans restaurer la sauvegarde ne marche pas, car l'ancienne image cherche la table sous
son ancien nom.

**Mise à jour des valeurs chiffrées, en deux temps (#357, #363).** Les valeurs chiffrées par
`KEY_ENCRYPTION_KEY` (coffre, configuration des fournisseurs SSO, mots de passe enregistrés,
session d'organisation d'un Recorder) ont deux formats. Le nouveau, la version 2, lie chaque valeur
à sa ligne et à son champ ; l'image d'avant #357 ne le lit pas. Premier temps, v0.2.11 : elle lit
les deux formats et écrit encore l'ancien. Second temps, depuis #363 : chaque écriture est en
version 2, et une valeur passe en version 2 à sa prochaine écriture. Faites une sauvegarde de la
base juste avant de déployer cette version. Revenir à v0.2.11 reste sûr, sans restaurer de
sauvegarde, puisqu'elle lit la version 2. Revenir plus loin demande de restaurer la sauvegarde, en
perdant ce qui a été écrit depuis. Une installation qui n'est pas encore en v0.2.11 la déploie
d'abord, ou accepte que la sauvegarde soit son seul retour arrière. Ce qu'on ne réécrit jamais
(une clé de modèle posée une fois, par exemple) passe en version 2 par un script de l'exploitant,
`server/scripts/rechiffrer-v1.ts` (#390) : guide du RSSI, [Rechiffrer ce qui reste en version
1](rssi.md#rechiffrer-ce-qui-reste-en-version-1). Le détail, et ce qui reste ouvert tant que
l'ancien format se lit : guide du RSSI, [Les valeurs chiffrées et leur
place](rssi.md#les-valeurs-chiffrées-et-leur-place).

Prérequis : Docker, [Bun](https://bun.sh) 1.3 ou plus, PostgreSQL 16 ou plus avec l'extension
pgvector 0.8 ou plus (le rappel par sens des mémoires, #8).

**Navigateurs pris en charge** sur les postes des agents : Chrome et Edge 139, Firefox 121,
Safari 17.4 au minimum (décision du 2026-12-04). L'interface s'appuie sur des fonctions que les
versions plus anciennes n'ont pas, dans chaque conversation comme pour la dictée. Chrome 139 est la
première version de Chrome qui reconnaît la parole sur l'appareil, pour la dictée du navigateur
([Régler la dictée](#régler-la-dictée)). Edge, construit sur le même moteur, suit le même
plancher, même s'il n'affiche pas encore de micro. Firefox reconnaît la parole sur l'appareil depuis
sa version 160 : de la 121 à la 159, l'interface marche, sans dictée du navigateur.

## Où trouver l'aide

**Disponible** ([#185](https://github.com/wevalue-consulting/escouade/issues/185)). Quand
l'interface renvoie à la documentation, elle nomme une page et une section, sans lien. Sur la ligne
du modèle de **Paramètres > Configuration**, par exemple : « Voir le guide de l'administrateur,
section « Brancher Albert ». » La documentation est livrée avec chaque version, dans le dossier
`docs/` de ses sources, et décrit cette version-là.

| L'interface dit | Fichier |
|---|---|
| le guide de l'administrateur | `docs/guide/administrateurs.md`, cette page |
| la page Configuration de la documentation | `docs/configuration.md` |
| la page Routines de la documentation | `docs/routines.md` |

Les renvois de l'interface :

- **Paramètres > Configuration**, ligne du modèle : [Brancher Albert](#brancher-albert), dans cette
  page ;
- **Paramètres > Configuration**, ligne de l'ordinateur des collègues IA :
  [Postes et superviseur](../configuration.md#postes-et-superviseur), dans la page Configuration ;
- application **Routines**, ligne **Documentation** : la page [Routines](../routines.md). C'est le
  seul renvoi qu'une personne sans rôle d'administrateur voit.

Aucun lien de l'interface ne mène plus à la documentation d'OpenBot, le projet d'origine : elle est
en anglais, décrit un produit configuré autrement, et ses ancres n'existent pas ici. Les liens des
écrans masqués (applications d'un courtier, Slack et Teams, données d'utilisation de l'application
de bureau) sont partis sans texte. Un test refuse tout lien vers `github.com/CopilotKit` dans le
code de l'interface, du serveur et des ordinateurs.

**À venir** (pilote administration). Le déploiement servira lui-même ces pages, en lecture seule et
aux personnes connectées, à l'adresse `/aide/<page>`, et chaque renvoi deviendra un lien vers sa
section.

## Installer pour un essai

Il faut Bun, Docker et `openssl` sur la machine.

```bash
git clone <adresse du dépôt> escouade
cd escouade
bun install
cp .env.example .env
```

Reportez ensuite dans `.env` les lignes du profil souverain, `.env.souverain.example`.

**La clé du coffre.** Générez `KEY_ENCRYPTION_KEY` et écrivez-la dans `.env`, sur la ligne
`KEY_ENCRYPTION_KEY=` que `.env.example` livre vide :

```bash
openssl rand -base64 32
```

Elle chiffre le coffre d'Escouade (clés, jetons des connexions de chaque personne) et signe les
assertions des relais et des exécutions validées. Gardez-en une copie hors de la machine, hors de la
base et de ses sauvegardes : sans elle, le coffre est illisible. Ne la changez pas sur une
installation qui a déjà un coffre : il deviendrait illisible. Sans clé, Escouade refuse de démarrer
(« KEY_ENCRYPTION_KEY manque : c'est la clé qui chiffre le coffre d'Escouade… ») ; avec l'ancienne
clé d'exemple de `.env.example`, publiée dans le dépôt, aussi (« KEY_ENCRYPTION_KEY est la clé
d'exemple de .env.example, publiée dans le dépôt… »), avec ou sans `NODE_ENV`. Le message est dans
`.logs/server.log`. Une installation d'essai qui tournait avec cette clé d'exemple en génère une :
les clés et les connexions déjà enregistrées deviennent illisibles, et sont à enregistrer de nouveau.

**Avec ProConnect**, générez aussi `BETTER_AUTH_SECRET` de la même façon (voir
[Brancher ProConnect](#brancher-proconnect)). Puis :

```bash
bash scripts/start.sh
```

Le script démarre la base, le serveur (port 3001) et l'application (port 3010). Il ne lance plus
la ligne de commande de CopilotKit, téléchargée depuis npm à chaque lancement, qui provisionnait un
projet Composio quand `COMPOSIO_API_KEY` était vide. Composio et Arcade sont des courtiers hors UE,
non retenus par Escouade : laissez leurs clés vides.

Le paquet de déploiement par défaut est `examples/service-public` (`TENANT_PACKAGE_DIR`) : le produit
s'appelle Escouade et livre, dans cet ordre, les collègues IA d'administration que présente le site :
Assistant général, Dr Éclosion, Courrier, Subventions, Veille, Accueil et Documentation, dont les
consignes imposent le français. Contrôle interne et le collègue choisi à l'installation s'y ajoutent
quand leur adresse est écrite. Chaque collègue IA y choisit sa tête (`avatar_seed: tete-01` à
`tete-24`), et aucune ne se répète (#1373) : Documentation a `tete-05`, Contrôle interne `tete-07`
et le collègue choisi à l'installation `tete-08`. Une autre graine que `tete-NN` donne une tête par
hachage, qui peut être celle d'un autre collègue : dans votre paquet, nommez la tête de chacun. Pour
votre propre paquet, copiez ce dossier.

**L'Assistant général en tête, plus de Chef d'équipe (#1346, décision D12).** L'accueil ouvre le
premier collègue du paquet : c'est l'Assistant général. Il fait le travail courant et consulte
lui-même les spécialistes ([Une équipe de collègues IA](#une-équipe-de-collègues-ia)). **Accueil**
(« Nouveaux arrivants », tête `tete-04`, celle de la maquette du site) prépare l'arrivée d'un nouvel
agent : il rassemble les documents d'accueil avec la compétence `find-a-document`, puis rédige le
livret dans Docs. La création du livret, comme tout envoi, partage ou invitation, passe par la carte
de validation. Chef d'équipe n'est plus livré : un paquet peut toujours déclarer un collègue qui
consulte les autres ([Livrer une équipe dans le paquet](#livrer-une-équipe-dans-le-paquet)).

**Un collègue qui sort du paquet (#1532).** Retirer un collègue de votre paquet le retire de
l'offre : au redémarrage, un collègue que le paquet ne déclare plus, comme Chef d'équipe sur une
instance qui l'avait, ou les collègues découpés par tâche qu'une installation remplace par
l'Assistant général, est mis de côté, comme un collègue IA supprimé. Il disparaît de la liste
**Collègues IA** de chacun (les collègues masqués compris), de l'accueil, et des choix pour lancer
une conversation ou le solliciter : personne ne peut plus lui écrire, ni le faire consulter par un
autre collègue. Rien n'est supprimé : sa ligne, son nom, sa tête, ses consignes telles qu'au dernier
démarrage et ses sujets restent. Une personne qui avait des sujets avec lui garde sa ligne dans la
barre de gauche, et les rouvre depuis l'historique, à lire seulement, comme ceux d'un collègue IA
supprimé ([La barre de gauche](agents.md#la-barre-de-gauche)). Le paquet lui reprend aussi les
droits qu'il lui donnait (ses droits `bot`, ses compétences). Remettez-le dans le paquet : au
redémarrage suivant, il revient dans la liste de chacun, avec ses sujets. Seuls les collègues du
paquet sont concernés : un collègue créé à l'écran ou installé depuis le catalogue ne bouge pas. Un
collègue distant laissé sans adresse est mis de côté de la même façon. Le paquet personnel livré
pour une installation sur un poste fait exception : son collègue de départ reste en place.

**Dr Éclosion crée les collègues IA (#851).** C'est lui, et lui seul, qui porte les compétences
`bot-creator` et `skill-creator` : elles font offrir à son tour les outils qui créent un collègue IA
(`save_bot`) ou une compétence (`save_skill`) depuis une conversation. L'Assistant général ne les a
plus et renvoie vers lui : au redéploiement, le paquet lui reprend les deux compétences qu'il lui
avait données, et Dr Éclosion apparaît dans la liste. Votre paquet peut les donner à un autre
collègue. Sans elles, personne ne crée de collègue IA depuis une conversation, et rien ne le dit à
l'écran ; le bouton de création de **Collègues IA** ne change pas. Sa tête,
`avatar_seed: savant-fou`, est la seule qui porte des accessoires, une mèche et des lunettes : un
paquet peut la donner, une personne ne peut pas la choisir. Le serveur ignore cette graine dans une
création ou une modification, et la copie d'un collègue qui la porte prend sa propre tête.

**Ce que chaque collègue ne fait pas (#852).** Les consignes de l'Assistant général, de Courrier,
Subventions, Veille, Accueil, Documentation et Contrôle interne finissent par un
paragraphe « Ce que tu ne fais pas : ». Ce sont des consignes pour le modèle : rien ne les affiche.
Une demande hors de son travail, le collègue le dit en une phrase et renvoie vers le collègue qui
convient, par son nom, sans faire le travail à moitié. Par exemple, pour Courrier :

> Ce que tu ne fais pas : répondre à un courrier reçu et retrouver où en est un dossier est ton
> seul travail, parce que chaque autre travail a son collègue IA. Renvoie vers Subventions pour le
> suivi des dossiers de subvention, vers Veille pour la veille sur les textes publiés, et vers
> l'Assistant général pour le reste. Dis-le en une phrase, sans commencer le travail : fait à
> moitié, il serait à reprendre.

- **Un renvoi reprend les mots du collègue visé.** Chaque section dit le seul travail de son
  collègue (« … est ton seul travail »), et un renvoi vers lui en reprend un morceau mot pour mot :
  « vers Courrier pour répondre à un courrier reçu », jamais « pour un courrier ». Un renvoi plus
  large reviendrait d'où il part : une invitation à rédiger n'est pas une réponse à un courrier, et
  Courrier la renverrait à l'Assistant général.
- **Les propositions de première tâche restent dans le travail de leur collègue.** « Retrouver un
  dossier dans Docs » est dans celui de Courrier (« retrouver où en est un dossier »), « Rassembler
  les documents d'accueil » dans celui d'Accueil (« préparer l'arrivée d'un nouvel agent »),
  « Synthétiser un texte publié » dans celui de Veille (« leur synthèse »), « Trouver un chiffre
  public » aussi (« les chiffres publics »), et « Vérifier les visas d'un projet » (« la veille sur les
  textes publiés », #1786), « Trouver une donnée publique » dans celui de Documentation (« les données
  ouvertes de l'État »).
- **L'Assistant général consulte au lieu de renvoyer (#1346).** Seul collègue du paquet à avoir des
  droits `bot`, il consulte Courrier, Subventions, Veille, Accueil et Documentation, garde le reste,
  et ne renvoie que vers Dr Éclosion la création d'un collègue IA ou d'une compétence. Ses consignes
  disent seulement de ne pas renvoyer la personne vers ces cinq collègues. Quand les consulter se lit
  dans la section qu'Escouade ajoute à tout collègue intégré qui a des droits `bot` : quand il manque
  à la demande un fait ou un document qu'ils peuvent trouver (#1846). Ne redites pas cette règle avec
  d'autres mots dans les consignes d'un collègue : deux règles qui se croisent font réfléchir le
  modèle plus longtemps, et la personne attend. Ce que la section ne dit pas s'écrit bien dans les
  consignes : un avis, un calcul ou une relecture à demander toujours au même collègue, par exemple.
- **Si votre paquet a repris le rôle de l'Assistant général ou la compétence « Trier la messagerie »
  (#1846)**, il garde ses anciennes phrases à la mise à jour. Remplacez-les, sans laisser l'ancienne à
  côté de la nouvelle :
  - dans votre `agents.yaml`, « Courrier, Subventions, Veille, Accueil et Documentation, tu les
    consultes au lieu de leur renvoyer la demande, parce que la personne attend de toi une seule
    réponse. » devient « Ne renvoie pas la personne vers Courrier, Subventions, Veille, Accueil ou
    Documentation : elle attend de toi une seule réponse. » ;
  - dans votre `skills.yaml`, le résumé de `trier-messagerie` devient « Cherche les courriels reçus
    dans la messagerie et les range par ce qu'ils demandent, sans rien envoyer. »
- **Accueil.** Subventions, Veille et Contrôle interne renvoient vers lui « pour préparer l'arrivée
  d'un nouvel agent ». Faute de place, Courrier et Documentation ne le nomment pas : ils renvoient
  le reste à l'Assistant général, qui le consulte.
- **1 000 caractères au plus.** Les consignes d'un collègue livré tiennent dans la limite du
  formulaire d'un collègue IA, avec leur section. Pour faire la place, les consignes de l'Assistant
  général et de Documentation ne répètent plus les règles qu'Escouade donne déjà à chaque collègue
  IA (`HOW_TO_WORK_GUIDANCE`, `askingGuidance`) : chercher dans ce qu'il a avant de demander, ne
  demander que s'il ne peut pas avancer sans la personne, réessayer une fois un appel qui échoue,
  lire quelques résultats à la fois, finir par ce qu'il n'a pas pu vérifier. L'Assistant général en
  garde une phrase de résumé. Faute de place, Courrier ne nomme pas Dr Éclosion, et Documentation ne
  renvoie que vers Courrier et l'Assistant général, qui renvoie lui-même vers Dr Éclosion.
- **Personne ne renvoie vers Contrôle interne.** Collègue distant, il n'existe pas sur un déploiement
  qui ne lui donne pas d'adresse (`MANAGED_AGENT_AG_UI_URL`).
- **Contrôle interne reçoit ses consignes du paquet.** Un collègue distant (`remote-ag-ui`,
  `remote-mastra`) peut maintenant porter un `system_prompt`, facultatif : il part dans le rôle
  permanent envoyé à son adresse, après sa `role_description`. Sans lui, sa `role_description` reste
  sa seule consigne. Comme pour un collègue intégré, le paquet le réécrit à chaque démarrage.
- **Votre propre paquet.** Ces paragraphes nomment les autres collègues. Si vous en renommez ou en
  retirez un, relisez-les. Pour le paquet par défaut,
  `server/tests/tenant-package-service-public.test.ts` vérifie que chaque collègue a le sien, que
  chaque nom cité après « vers » est celui d'un collègue intégré du paquet, que chaque domaine
  renvoyé est un morceau du périmètre du collègue visé, qu'aucune proposition de première tâche
  n'est hors du périmètre de son collègue, qu'une section qui dit « à moitié » dit aussi « sans
  commencer le travail », qu'aucune consigne ne nomme un collègue distant, et qu'aucune ligne de
  consignes n'est écrite en capitales.

**Les données ouvertes de l'État dans le paquet (#875).** Veille et Documentation lisent les chiffres
et les jeux publics de l'application « Données ouvertes » ([Ouvrir les données ouvertes de
l'État](#ouvrir-les-données-ouvertes-de-létat)) :

- **Leurs consignes.** Veille ne donne de mémoire ni un texte ni un chiffre public, qu'elle lit dans
  les données ouvertes ; son travail dit « les chiffres publics ». Documentation répond d'après les
  documents de l'administration « et les données ouvertes de l'État ». Pour tenir dans les
  1 000 caractères, leurs consignes ont été resserrées, sans changer leur sens.
- **La compétence `cite-open-data`** (« Citer une donnée publique »), accordée aux deux : chercher le
  chiffre avec les outils de l'application avant de répondre, jamais de mémoire ; chercher des
  catégories, jamais une personne, une adresse ou un dossier, car les mots de la recherche sortent
  du déploiement ; recopier la ligne « Source : » de l'outil et son lien tel quel, ce qui donne la
  mention « Lu à la source » ; dire la date d'une donnée de plus d'un an ; dire un résultat partiel.
  Ses consignes sont en français. Chez Veille et Documentation, comme toute compétence, elles ne
  partent au modèle que quand la personne la choisit avec `/` : les consignes permanentes des deux
  collègues ne portent que l'essentiel (chercher un chiffre public plutôt que le donner de mémoire),
  faute de place sous les 1 000 caractères. `server/tests/accueil-propositions.test.ts` vérifie
  que les deux la tiennent, que chacun de ses outils est une lecture relue de l'application, et que
  ses consignes gardent les règles de la spec 29 (§4).
- **L'Assistant général la tient aussi (#1505)**, et la lit de lui-même (`load_skills`, plus bas
  dans [Livrer une équipe dans le paquet](#livrer-une-équipe-dans-le-paquet)) quand une demande
  porte sur un chiffre ou un jeu public : sur une instance où l'application lui est accordée, à lui
  seul, il cite selon ces règles sans que la personne tape `/`. Sans aucun outil de l'application
  dans son tour (une instance neuve, où le paquet n'accorde rien), `load_skill` ne lui dit pas de
  suivre la méthode seul : il lui dit de consulter le collègue qui tient ces outils, s'il peut en
  consulter un (Veille, Documentation), et sinon de dire quelle application manque. La compétence le
  dit aussi (« Si tu n'as pas ces outils, consulte le collègue qui les tient si tu peux en consulter
  un ») : Veille et Documentation ne consultent personne, leurs règles ne changent pas.
  `server/tests/citation-assistant-general.test.ts` le vérifie, jusqu'au texte que reçoit le modèle.
- **Sur une instance déjà installée**, la compétence lui arrive au premier démarrage de la version
  qui la livre, comme tout droit de compétence du paquet : il n'y a rien à faire, ni migration, ni
  réglage. Le paquet réécrit la compétence et ajoute le droit (marqué `tenant-package`), sans toucher
  aux outils que l'administrateur a accordés sur la page du collègue. Un administrateur qui la lui
  retire à la main la retrouve au démarrage suivant ; pour qu'il ne la lise pas, il faut un paquet
  à soi qui ne la lui donne pas.
- **Leurs propositions de première tâche.** « Trouver un chiffre public » pour Veille, « Trouver une
  donnée publique » pour Documentation. Elles ne s'affichent que si l'application est ouverte
  (`OPENBOT_PUBLIC_SOURCES=donnees-ouvertes`) et ses outils accordés au collègue :
  `server/tests/accueil-propositions.test.ts` le vérifie.
- **Le paquet n'accorde aucun outil.** La spec 29 proposait qu'une source publique sans clé, en
  lecture seule, soit accordée par le paquet ; sa question 3 a tranché : pas d'exception (confirmé par
  Félix le 15 décembre 2026). Vous accordez les outils de l'application à Veille et à Documentation
  sur leur page, comme pour Grist.

**Les textes de loi dans le paquet (#1786).** Veille et Documentation citent un texte et vérifient les
visas d'un projet avec l'application Légifrance ([Brancher Légifrance](#brancher-légifrance)) :

- **La compétence `cite-a-legal-text`** (« Citer un texte de loi »), accordée aux deux : lire un article
  avant d'en rapporter le contenu ; citer la référence, sa version, sa source et son lien recopié tel
  quel ; ne mettre dans une recherche que des mots de droit ; passer les visas d'un projet ensemble par
  `check_references`, à la date de la séance ; garder ceux qui sont en vigueur, marquer les autres « à
  vérifier » avec la raison, sans jamais mettre un texte voisin à la place. Ses consignes ne partent au
  modèle que quand la personne la choisit avec `/`. Les consignes permanentes des deux collègues n'ont
  pas changé.
- **L'Assistant général ne la tient pas.** Il lit ses méthodes de lui-même, et chacune ajoute une ligne à
  son prompt à chaque message, sur toutes les instances, Légifrance branchée ou non.
- **La proposition « Vérifier les visas d'un projet »** de Veille ne s'affiche que si les trois variables
  de Légifrance sont posées, et `check_references` et `get_article` accordés à Veille. Sans
  `search_texts`, un arrêté sans numéro reste « à vérifier » : seule une recherche donne son identifiant.
  Sur une instance à services, elle attend aussi que Légifrance soit classée (étape 3).
- **Avec Légifrance et plus de 12 outils accordés** (les données ouvertes et Légifrance en font déjà 13),
  Escouade choisit d'abord les compétences utiles au dernier message, et n'offre que leurs outils et ceux
  qu'aucune compétence ne nomme. `cite-a-legal-text` nomme les trois outils de Légifrance : pour un
  message qui n'a rien à voir avec un texte de loi, Veille et Documentation ne les ont plus. S'ils
  manquent à tort, commencer le message par `/cite-a-legal-text` les ramène à coup sûr : une compétence
  choisie avec `/` garde toujours ses outils, parmi ceux que vous avez accordés au collègue, et ils
  s'ajoutent à ceux que ce choix retient (#1797). Cela vaut pour toute compétence, dans un sujet comme
  dans un groupe. Quand un tour compte plus de 50 outils, ceux d'une compétence peuvent encore attendre
  derrière la recherche d'outils : le collègue IA les y trouve, en français comme en anglais (#1815),
  parmi ceux que vous lui avez accordés. Sans `/`, y compris au second message de
  la proposition ci-dessus, ce choix peut encore les écarter. Pour l'éviter aussi, n'accordez pas plus de
  12 outils au collègue, par exemple en lui retirant les trois outils d'API des données ouvertes
  (`search_apis`, `get_api_doc`, `call_open_api`).
- **Sans Légifrance, rien ne change** pour les deux collègues : la compétence est dans le menu `/`, comme
  celles de toute application non branchée, mais ce qui part au modèle et les outils du tour restent les
  mêmes. Au-delà de 12 outils accordés, Escouade choisit d'abord les compétences utiles au message ;
  une compétence dont aucun outil n'est accordé n'y est plus proposée, car la choisir seule retirait du
  tour les outils de toutes les autres. Cela vaut pour toute compétence, celles du paquet comme les
  vôtres. `server/tests/citer-un-texte-de-loi.test.ts` le vérifie.
- **Sur une instance déjà installée**, la compétence arrive aux deux collègues au premier démarrage de la
  version qui la livre, sans toucher aux outils que vous avez accordés.
- **Rejouer la démonstration sans compte PISTE**, depuis une copie du dépôt, sur un
  [projet fictif de six visas](exemples/deliberation/projet-visas.txt) : le collègue, ses consignes et
  l'application sont les vrais ; seules les réponses de PISTE sont simulées. Deux visas se gardent,
  quatre sont « à vérifier » : ce résultat ne vaut que contre ces réponses, car deux des articles cités
  n'existent pas. Avec un modèle injecté, sans réseau, puis avec le modèle de votre choix (quelques
  appels facturés par votre fournisseur) :

  ```bash
  cd server
  bun test tests/citer-un-texte-de-loi.test.ts
  OPENAI_BASE_URL=… OPENAI_API_KEY=… bun scripts/demonstration-visas.ts <modèle>
  ```

**Les décisions de justice dans le paquet (#1788).** Si vous branchez Judilibre
([Brancher Judilibre](#brancher-judilibre)), Veille et Documentation savent s'en servir. Rien ne vous y
oblige.

- **La compétence `cite-a-court-decision`** (« Citer une décision de justice »), accordée aux deux : lire
  la décision avant de dire ce qu'elle juge ; donner sa juridiction, sa date, son numéro de pourvoi ou de
  RG et son lien recopié tel quel ; présenter la jurisprudence à part des textes en vigueur ; marquer
  « à vérifier » une décision que Judilibre n'a pas, ou dont le numéro ou la date diffère, sans en mettre
  une autre à la place ; ne chercher que des mots de droit, et jamais les noms retirés d'une décision. Ses
  consignes ne partent au modèle que quand la personne la choisit avec `/`.
- **Elle est à part de `cite-a-legal-text`**, pour que rien ne change sans Judilibre, même quand la
  personne choisit `/cite-a-legal-text` : ce qui part au modèle est le même à l'octet, et une compétence
  dont aucun outil n'est accordé n'est pas proposée au choix qui précède la réponse. Seul le menu `/` a
  une ligne de plus. `server/tests/citer-une-decision.test.ts` le vérifie.
- **Avec Judilibre et plus de 12 outils accordés** (les données ouvertes, Légifrance et Judilibre en font
  16), la règle est celle de Légifrance, ci-dessus : les outils de Judilibre ne partent que si ce choix
  retient `cite-a-court-decision`, ou si le message commence par `/cite-a-court-decision`. Cette commande
  ne garantit pas ceux de Légifrance : sans `get_article`, le collègue dit que la version du jour de
  l'article n'est pas vérifiée, même si Légifrance lui est accordée. Pour l'éviter, n'accordez pas plus de
  12 outils au collègue : retirer les trois outils d'API des données ouvertes ne suffit plus, il en reste
  13. **Si Judilibre était déjà branché** sous le nom `judilibre`, ses outils étaient
  offerts à chaque message : au-delà de 12 outils, ce n'est plus le cas pour ces deux collègues.
- **L'Assistant général ne la tient pas**, pour la même raison que `cite-a-legal-text`. Aucune
  proposition de première tâche ne s'en sert : une proposition ne peut pas demander les outils d'un
  serveur ajouté par adresse.

**Pour la production.** Kubernetes n'est pas pris en charge aujourd'hui. Escouade se déploie en un
conteneur, seul ou avec sa base à côté, avec un seul serveur, en cloud qualifié SecNumCloud ou dans
le datacenter du ministère : voir [Déploiement](../deployment.md).

### Livrer une équipe dans le paquet

Un collègue IA du paquet peut recevoir la liste des collègues qu'il peut solliciter :

```yaml
- id: general-assistant
  type: built-in
  can_ask: [courrier, subventions, veille, accueil, knowledge]
```

- `can_ask` donne ses droits `bot` : les collègues du même paquet qu'il peut solliciter. Un
  identifiant que le paquet ne déclare pas fait refuser le paquet, avec son nom. Un collègue distant
  laissé sans adresse sort simplement de la liste ; son propre `can_ask` est vérifié quand même.
  Un droit `bot` n'ouvre aucun compte : le collègue sollicité n'agit qu'avec ses propres droits.
- Il n'y a plus de chef d'équipe à déclarer (spec 16,
  [#564](https://github.com/wevalue-consulting/escouade/issues/564)) : un collègue intégré consulte
  les collègues que ses droits `bot` lui ouvrent. Un paquet qui déclare encore `team_lead` se
  charge : la clé est ignorée, et le journal le dit par une ligne JSON de type
  `package-field-ignored`, avec l'identifiant du collègue
  (`{"type":"package-field-ignored","field":"team_lead","agent":"chef-equipe",…}`). Retirez-la de
  votre paquet.

Le paquet par défaut donne ces droits à l'Assistant général, en premier, qui peut solliciter
Courrier, Subventions, Veille, Accueil et Documentation (#1346). C'est le seul collègue du paquet
par défaut qui a des droits `bot`. Ni Dr Éclosion ni les collègues distants (`risk-analyst`,
`picked-harness`) n'en font partie. Le paquet ne livre plus `chef-equipe` : sur une instance qui
l'avait, voir « Un collègue qui sort du paquet » dans
[Installer pour un essai](#installer-pour-un-essai). Ce que l'Assistant général fait
des collègues qu'il peut solliciter : [Une équipe de collègues IA](#une-équipe-de-collègues-ia).

**Ce que le paquet déclare, et ce que l'écran ajoute.** Le paquet l'emporte sur ce qu'il déclare,
l'écran ajoute :
- un droit `bot` que le paquet déclare revient à chaque démarrage, même retiré à la main ; un droit
  qu'il ne déclare plus est repris ;
- un droit `bot` qu'un administrateur ajoute reste, même si le paquet ne le déclare pas.

**Les propositions de première tâche** (#84, spec 03 §3). Un collègue du paquet peut porter jusqu'à
trois propositions, montrées dans la première conversation d'une personne :

```yaml
- id: subventions
  starter_suggestions:
    - title: Lire le tableau de suivi
      message: >-
        Ouvrez le tableau de suivi des subventions dans Grist et dites-moi quels dossiers sont en
        attente, avec leur demandeur et leur montant. Ne modifiez rien.
      tools: [grist/list_documents, grist/list_tables, grist/read_records]
```

- `title` est le texte du bouton, 60 caractères au plus ; `message` part au collègue comme un
  message de la personne ; `tools` liste les outils que la tâche demande, chacun `serveur/outil`
  (`[]` pour une tâche sans application). Plus de trois propositions, un titre trop long, un `tools`
  absent ou mal écrit font refuser le paquet au démarrage.
- **Ne faire que lire.** Chaque outil doit figurer dans la liste de lecture relue de son
  application (`readTools` du catalogue). Sinon la proposition est écartée, le serveur démarre
  quand même, et le journal le dit, par exemple : « Proposition “Lister les subventions” écartée :
  elle demande grist/add_records, qui n'est pas une lecture relue. » (ligne JSON de type
  `starter-suggestion-skipped`). Un outil intégré, sans entrée au catalogue, ne passe pas.
- **Pour chaque personne**, chaque lecture doit être accordée au collègue qui l'effectue et
  disponible dans son service. La personne doit avoir connecté son compte si nécessaire.
  L'accueil présente jusqu'à trois tâches, d'abord la première de chacun, puis les suivantes.
  Le destinataire par défaut vient en premier, suivi des installations du catalogue les plus
  récentes, puis du reste du paquet. À défaut, trois tâches sans application sont proposées.

Le paquet par défaut en livre douze : l'Assistant général (trois : le compte rendu d'une réunion,
sans application, le tri de la messagerie et un créneau dans l'agenda, #1347), Dr Éclosion (deux,
sans application), Courrier (Docs), Subventions (Grist), Veille (trois : un texte joint ou collé, un
chiffre public lu dans les données ouvertes, #875, et les visas d'un projet vérifiés sur Légifrance,
#1786), Accueil (Docs) et Documentation (une donnée publique, #875).

**Les méthodes qu'un collègue lit lui-même** (#1347, décision D12). Les consignes d'une compétence
ne parviennent au modèle que si la personne la choisit par `/`. Un collègue intégré que le paquet
déclare avec `load_skills: true` lit lui-même celles de ses compétences quand une demande s'y
rapporte :

```yaml
- id: general-assistant
  type: built-in
  skills: [compte-rendu-reunion, preparer-reunion, trier-messagerie, proposer-creneau, relancer]
  load_skills: true
```

- Son prompt porte une ligne par compétence (son nom, son titre, son résumé) et une règle : lire la
  méthode avec l'outil `load_skill` avant de répondre, puis la suivre, sauf si la demande donne déjà
  la sienne. Les consignes elles-mêmes restent dans la compétence : elles ne comptent pas dans les
  1 000 caractères des consignes du collègue, et ne partent au modèle qu'à la lecture.
- C'est sur le résumé que le modèle choisit de lire une méthode. Dites-y où elle travaille et quand
  elle sert, pas tout ce qu'elle produit (#1846) : « rédige des brouillons de réponse » faisait lire
  le tri de la messagerie pour un seul courriel collé dans la demande.
- `load_skill` ne rend que le texte d'une compétence que ce collègue tient, précédé d'une ligne qui
  lui dit de la suivre lui-même, avec ses propres outils, sans consulter d'autre collègue : un
  collègue qui a des droits `bot` consulte comme avant hors d'une méthode. Exception (#1505) : une
  méthode qui déclare des outils dont il ne tient aucun dans ce tour lui dit au contraire de
  consulter le collègue qui les tient, s'il peut en consulter un, et sinon de dire quelle
  application manque. Il n'ouvre aucune
  application et n'accorde aucun outil : chaque appel passe ensuite par la porte, avec ses
  validations.
- La liste et l'outil ne sont donnés ni au premier brouillon d'un compte rendu (**Préparer le compte
  rendu**, qui a sa propre méthode), ni quand le collègue est consulté par un autre, ni aux
  compétences apprises d'une personne, qui restent choisies par `/`.
- `load_skills` n'accepte que `true` ou `false`, et seulement sur un collègue intégré : autre chose
  fait refuser le paquet au démarrage. Absente, rien ne change.

Le paquet par défaut le déclare pour l'Assistant général seul, avec cinq méthodes du travail
courant et la citation d'une donnée publique (`cite-open-data`, #1505). Les cinq ne déclarent aucun
outil (`tools: []`) : une compétence qui en déclare fait entrer son collègue dans la sélection des
outils au-delà de 12 outils accordés, et la méthode choisie retirerait de son tour les lectures
qu'elle ne nomme pas. `cite-open-data` ne déclare que les outils des données ouvertes : choisir une
autre méthode ne retire de son tour que ceux-là, jamais la messagerie, l'agenda ni Docs. Ce qu'il peut appeler reste ses droits, et ce qui
envoie, partage ou invite passe toujours par la carte de validation :
`server/tests/methodes-travail-courant.test.ts` le vérifie. Ce que la personne en voit : « Le
travail courant avec l'Assistant général » dans le [guide de l'agent](agents.md).

Les droits du paquet sont marqués `tenant-package` dans `plugin_grants`, comme ses droits de
compétence.

**Le marqueur de chef d'équipe est retiré** (spec 16). Les clés `teamLead` et
`teamLeadFromPackage` qu'une version précédente avait écrites dans la configuration d'un collègue
du paquet disparaissent au démarrage suivant ; restées sur un collègue créé à l'écran ou sorti du
paquet, elles ne sont plus lues. Il n'y a pas de migration. La route
`PUT /api/agents/<identifiant>/team-lead` n'existe plus (404), ni `teamLead` dans la réponse de
`GET /api/agents/<identifiant>/handoff`, ni `isTeamLead` dans celle de `GET /api/agents`. Les
lignes `bot.team_lead_marked` (« Make a Bot a team lead ») et `bot.team_lead_unmarked` déjà au
registre s'affichent toujours ; il ne s'en écrit plus.

### Choisir à l'écran qui un collègue IA peut solliciter

**Disponible, réservé aux administrateurs.** Sur la page d'un collègue IA, la section **Collègues IA
qu'il peut solliciter** règle ses droits `bot`, collègue par collègue : il n'y a pas d'autre réglage.

- **Relais et consultation.** Un droit `bot` permet à un collègue IA de passer le relais. Un collègue
  intégré consulte en plus ceux qu'il peut solliciter, pour reprendre leurs réponses dans la sienne :
  [Une équipe de collègues IA](#une-équipe-de-collègues-ia).
- **Ce que le paquet déclare.** Les droits de `can_ask` que le paquet pose à son nom s'affichent
  **Vient du paquet**, sans interrupteur. Ils reviennent à chaque démarrage : pour les retirer,
  modifiez le paquet. Un droit que vous aviez posé avant que le paquet le déclare reste à votre nom
  et garde son interrupteur ; si vous le retirez alors que le paquet le déclare toujours, le paquet
  le redonne au démarrage suivant, à son nom cette fois.
- **Ce que vous posez à l'écran reste au redémarrage**, même sur un collègue du paquet. Un droit que
  vous retirez ne revient pas, sauf si le paquet le déclare.

Le nom du produit est `product_name` dans `brand.yaml` (Escouade par défaut). L'interface l'affiche,
les collègues IA se présentent sous ce nom quand on leur demande qui ils sont, et leurs consignes le
citent quand elles disent qui demande une validation. Les notifications envoyées hors
de l'interface le citent aussi : téléphone, SMS, Slack et Teams. Les refus et les erreurs que lit un
collègue IA, les erreurs affichées dans l'interface et l'inscription auprès d'un fournisseur OAuth
(`client_name`) le citent aussi.

Le sous-titre qu'écrit le logiciel sous le nom d'un collègue IA qui tourne dans le déploiement
cite aussi ce nom : « Fonctionne avec <nom> » ou « Powered by <nom> », selon la langue de la
personne qui l'a créé, et « Everyday life. Powered by <nom>. » pour le collègue IA de départ du
paquet personnel. Au démarrage, un sous-titre resté tel que le logiciel l'avait écrit sous un nom
que le produit a quitté prend le nom actuel. Ces noms sont OpenBot, Escouade, et chaque
`product_name` sous lequel le déploiement a démarré depuis #121, noté dans la table
`enterprise_settings` (clé `product_names`). Un autre nom porté avant #121 n'a pas été noté : ses
sous-titres restent tels quels. Seuls changent les collègues IA qui tournent dans le déploiement et
que le paquet ne déclare pas : un collègue IA du paquet garde le sous-titre du paquet. Un sous-titre
que la personne a réécrit n'est pas touché. Chaque sous-titre garde sa langue en base, et c'est ce
que lit le collègue IA. L'interface affiche « Powered by <nom> » et « Fonctionne avec <nom> » dans la
langue de la personne qui les lit ; « Everyday life. Powered by <nom>. » reste en anglais.

Les messages Slack et Teams demandent à la personne d'écrire à « l'application » du produit.
Donnez donc à l'application Slack d'OpenTag le même nom que `product_name`.

**Limite connue de Slack et Teams.** La carte de validation qu'Escouade envoie à OpenTag montre dix
lignes au plus, chacune avec un libellé de 60 caractères et une valeur de 300 caractères au plus.
Escouade sait donc ce qu'elle coupe, et une action fermée qu'elle ne montrerait pas en entier n'y
arrive pas (voir [Décider ce qui demande une validation](#décider-ce-qui-demande-une-validation)).
Il en va de même, fermée ou non, d'une action de l'ordinateur d'un collègue IA ou d'un dossier de
l'ordinateur d'un agent (#822) : une longue frappe, une longue commande, le contenu d'un fichier ou
une adresse longue se décident dans Escouade, dont la carte les montre en entier. Une action
ordinaire d'une application connectée, elle, arrive coupée et s'y autorise, comme avant.
Le rendu d'OpenTag, lui, n'est pas dans ce dépôt : rien ne vérifie que Slack ou Teams ne coupent pas
davantage ni ne réinterprètent le texte. Le mrkdwn de Slack, par exemple, affiche
`<https://x|texte>` comme « texte » seul, et la carte adaptative de Teams a sa propre mise en page.
Cette règle n'a été essayée ni dans Slack ni dans Teams. Pour une action qui compte, la personne
relit la carte d'Escouade.

**Un message écrit sur Slack ou Teams pendant qu'un collègue IA travaille** (#430) attend la fin du
tour en cours, puis part dans un tour à lui ; la personne le lit dans l'accusé. Sa réponse, et l'avis
d'un tour qui échoue, partent par l'envoi après coup d'OpenTag, comme une notification : il faut
`OPENTAG_URL`. Sans elle, l'accusé dit à la personne de lire la réponse dans le produit. Ce message
attend dans la file des messages reçus (`delivery_inbox`, état `queued`), et l'état « travaille »
qu'il lit est celui des messages écrits dans le navigateur pendant un tour
(`channel_threads.working_turns`). Voir
[Lui écrire pendant qu'il travaille](agents.md#lui-écrire-pendant-quil-travaille).

L'application s'installe aussi depuis le navigateur (manifeste et icône servis par le serveur,
`app/public/`) : rien à distribuer sur les postes.

### Où le nom du produit apparaît encore

Le `product_name` du paquet est aussi le nom que citent :
- l'interface, en français comme en anglais (#121). Là où elle disait « cette installation
  d'Escouade » ou « this OpenBot », elle dit « ce déploiement » et « this deployment » ;
- les assistants d'administration, dans leurs consignes au modèle et dans leurs erreurs (par exemple
  « Escouade needs a model key… ») ; ce sont les assistants des droits, de la liste d'adresses du
  réseau, des règles de validation, de la consigne de revue automatique, des limites, des actions
  d'une application, des questions au registre et de « Ce qui se passerait » ;
- les refus à la connexion : domaine de courriel non admis, accès retiré par un administrateur,
  connexion d'organisation, requête venue d'un autre site ;
- les refus Microsoft Entra (Microsoft 365), inutilisés avec ProConnect ;
- le navigateur propre d'une personne (« Escouade browser » dans Paramètres > Navigateurs, et dans le
  registre), et le fournisseur des Routines dans le catalogue des applications ;
- les refus et erreurs du serveur qui disaient encore « OpenBot » ou « Escouade » en dur (#193) :
  compte déjà relié à une autre personne, nom interne au réseau refusé par l'ordinateur d'un collègue
  IA, navigateur à reconnecter, collègue IA externe refusé, PDF non lu, limite d'outils. Le conseil
  « Quit OpenBot, open it again » de l'application de bureau devient « Restart <produit>'s server ».
  Ceux qui ne citent pas de nom disent « ce déploiement » (tours non mesurés, enregistrement d'une
  tâche).

Ce que lit l'exploitant (journaux, messages de démarrage, refus de la configuration) nomme le
logiciel, « Escouade », quel que soit le `product_name` : le paquet n'est pas toujours lu à ce
moment. Le `realm` du filtre réseau de l'ordinateur (`Basic realm="Escouade"`) aussi.

Ce que lit le modèle ne nomme plus de produit : les descriptions du contexte d'un collègue IA Mastra
(« Standing role », « Bot id »…) et de la mémoire personnelle (« Personal memory »). Les anciens noms
(« OpenBot standing role »…) restent réservés, pour qu'une conversation ancienne ne les réinjecte
pas. La commande d'installation d'un paquet logiciel sur l'ordinateur s'appelle `apt-restreint`
(`sudo apt-restreint install <paquet>`), au lieu d'`openbot-apt` : la règle `sudoers` de l'image ne
donne que ce chemin.

Une connexion de navigateur déjà enregistrée garde son ancien libellé « OpenBot browser » jusqu'à la
prochaine ouverture de ce navigateur, qui la remplace.

Là où un nom de produit serait faux, le texte n'en dit aucun : « This deployment… » pour une
instance, « the personal edition » pour l'édition personnelle, et « on ne sait pas si elle a abouti »
pour une action dont l'issue est inconnue.

Restent sous le nom OpenBot, en anglais, chacun par décision :
- l'application de bureau d'OpenBot (qu'Escouade ne livre pas), l'application mobile et l'édition
  personnelle, dont le reste de code part avec #199 : les pages de l'application de bureau dans
  l'interface (« Cet ordinateur », modèle d'IA, données d'utilisation, mises à jour, fenêtres de
  validation, autorisations de la dictée), masquées hors de cette application, la page
  Notifications des réglages, qui cite encore l'application mobile (retirée, #21), et l'offre
  d'hébergement de l'amont dans l'édition personnelle ;
- l'extension Recorder, son interface et ce qu'elle montre avant d'enregistrer, réécrits en français
  au nom du produit avec #194. Les messages du serveur qui la concernent citent déjà le
  `product_name`.

En français, ces mêmes textes disent « Escouade », quel que soit le `product_name` : « l'application
de bureau Escouade », « l'Enregistreur Escouade » ou « d'Escouade », « Hébergez Escouade ».

**L'interface suit le paquet de construction de l'image, pas celui monté au démarrage.** Le nom que
montre l'interface, le titre de l'onglet et le nom de l'application installée (`app/index.html`,
`app/public/manifest.webmanifest`) sont écrits à la construction, depuis le paquet donné à l'image
(#193). Une instance renommée construit donc son image avec son paquet, placé dans le contexte de
construction :

```bash
docker build --build-arg TENANT_PACKAGE_DIR=../examples/mon-paquet -t escouade .
```

Le chemin est relatif à `server/`, comme `TENANT_PACKAGE_DIR` au démarrage ; sans argument, c'est
`examples/service-public`. Un paquet monté au démarrage ne change que ce que dit le serveur (refus,
erreurs, consignes des collègues IA, notifications).

Le logo d'Escouade (`app/src/components/layout/escouade-logo.tsx`) est le seul dessin de la marque :
sur la page de connexion, dans le bandeau, dans l'accueil, sur l'entrée **Nouveau collègue IA** et
dans le navigateur d'une personne. Un paquet renommé ne le change pas non plus. L'orbe d'OpenBot ne
reste que dans les habillages de l'amont (OpenDots, OpenDuet, OpenFuse) ; ailleurs, là où elle
figurait un collègue IA, c'est une tête de collègue IA (#184). Bienvenue, l'image de l'ordinateur et
l'écran du nom montrent la tête `tete-06`, celle de l'Assistant général du paquet par défaut, même si
votre paquet ne le livre pas : c'est un dessin, pas un collègue. L'image de l'équipe montre la tête
(`avatar_seed`) de trois collègues IA partagés (des exemples, s'il y en a moins), dans l'ordre du
paquet. La fin de la création d'un collègue IA montre la tête qu'on lui a
choisie.

## Brancher Albert

**Disponible.** Albert est compatible avec l'API d'OpenAI. Dans `.env` :

```bash
OPENAI_BASE_URL=https://albert.api.etalab.gouv.fr/v1
OPENAI_API_KEY=<votre jeton Albert>
COPILOTKIT_OPENAI_API=chat
BOT_PROVIDER=openai
BOT_MODEL=<identifiant du modèle>
```

Pour connaître les modèles de votre compte :

```bash
ALBERT_API_KEY=<votre jeton> bash scripts/albert-models.sh
```

Choisissez pour `BOT_MODEL` un modèle qui accepte les appels d'outils (function calling) : sans eux,
le collègue IA ne peut pas agir. La dictée passe aussi par Albert (`TRANSCRIPTION_*` dans le profil ;
voir [Régler la dictée](#régler-la-dictée)).

**Délai de réponse du modèle intégré** (#1044). Sur une demande envoyée depuis le navigateur,
Escouade arrête le tour si le modèle reste muet pendant 60 secondes, avant d'ouvrir son flux
ou entre deux fragments. Une réponse peut donc durer plusieurs minutes si elle avance.
Le temps passé en file, dans un outil ou à attendre une validation ne compte pas.
Le message d'arrêt reste dans le sujet. Aucune action n'est relancée automatiquement.

Pour adapter cette durée au modèle, réglez `MODEL_STALL_TIMEOUT_MS` dans le `.env` du
serveur puis redémarrez-le. La valeur est un nombre entier de millisecondes, par défaut
`60000`. Mettez `0` pour désactiver la limite. Ce réglage ne change ni les tâches
programmées ni le délai des collègues IA distants (`AGENT_STALL_TIMEOUT_MS`).

**Limiter aussi un raisonnement qui continue** (#1044). Si un modèle répond par petits
fragments pendant plusieurs minutes, vous pouvez fixer une durée cumulée par tour avec
`MODEL_TURN_TIMEOUT_MS` dans le même fichier. Redémarrez le serveur. Par défaut, la valeur
est `0` et seule la limite de silence s'applique. Les deux réglages sont indépendants.
Essayez d'abord sur des données fictives et comparez la qualité et les durées sur des demandes
courtes et longues avant de retenir un seuil.

La durée cumulée additionne les temps d'ouverture et de lecture des flux du modèle intégré,
y compris la réflexion et les appels successifs au cours du même tour du navigateur.
Elle exclut les outils, les validations et la préparation des pièces. La première limite
atteinte arrête le tour. Un tour de reprise a son propre compteur. Ce réglage ne couvre
ni les consultations d'autres collègues IA ni le coût total de la demande. Les jetons
du dernier appel interrompu peuvent manquer au bilan.

**Limiter l'attente des collègues consultés** (#1180). Dans le `.env` du serveur, réglez
`CONSULTATION_TURN_TIMEOUT_MS` en millisecondes entières puis redémarrez le serveur.
La valeur `0` ou l'absence de réglage désactive la limite commune. Chaque consultation
conserve son propre délai, même s'il est plus court.

Escouade compte le temps pendant lequel au moins une consultation de collègue nommé est
en cours, après vérification des droits. Deux consultations de quatre secondes lancées
ensemble comptent pour quatre secondes. Lancées l'une après l'autre, elles comptent pour
huit secondes. Les pauses entre les consultations ne comptent pas. Chaque appel consomme
ses propres jetons, même en parallèle.

Quand ce délai est écoulé, Escouade arrête les consultations en cours et refuse toute
nouvelle consultation de ce tour. Le collègue qui les a demandées peut encore répondre
avec les éléments déjà reçus et signaler ce qui manque. La préparation, la fermeture
des opérations et la synthèse peuvent prolonger le temps de réponse affiché.

La limite s'applique à un seul tour du navigateur. Une reprise a son propre compteur.
Les tâches de fond, les copies du collègue demandeur et le délai de son modèle restent
inchangés. Mesurez la durée et la qualité sur vos parcours avant de choisir une limite.

**Une clé de modèle exige son adresse** (#175). Escouade n'envoie rien à une adresse que personne
n'a écrite :

- `OPENAI_API_KEY` sans `OPENAI_BASE_URL`, ou `ANTHROPIC_API_KEY` sans `ANTHROPIC_BASE_URL`, refuse
  le démarrage. Le message donne l'adresse à écrire : Albert, `https://albert.api.etalab.gouv.fr/v1` ;
  OpenAI en direct, `https://api.openai.com/v1` ; Anthropic en direct, `https://api.anthropic.com/v1`.
- Administration → Identifiants refuse d'enregistrer une clé de genre « Modèle » tant que l'adresse
  du fournisseur du paquet n'est pas écrite. L'exploitant écrit `OPENAI_BASE_URL` (ou
  `ANTHROPIC_BASE_URL`) dans la configuration du serveur, puis redémarre Escouade.
- Une clé déjà enregistrée dans Identifiants, sans cette adresse, ne bloque pas le démarrage : elle
  est ignorée, le journal du démarrage le dit (`model-credential-without-address`), et chaque
  message à un collègue IA intégré reçoit ce refus. Écrivez l'adresse, ou retirez la clé.
- Sans clé ni adresse, Escouade démarre, mais aucun collègue IA intégré ne répond.

Le Bot de démonstration `agent-bot` refuse aussi de démarrer sans `OPENAI_BASE_URL`.

**Une adresse écrite une fois sert au serveur et au collègue IA à framework** (#486). Écrivez
`ANTHROPIC_BASE_URL` et `GOOGLE_GENERATIVE_AI_BASE_URL` avec la version de l'API :
`https://api.anthropic.com/v1`, `https://generativelanguage.googleapis.com/v1beta`. Sans la version,
ou avec une barre finale, la même valeur marche aussi, côté serveur comme dans `agent-langgraph` :
Escouade ajoute `/v1` (Anthropic) ou `/v1beta` (Google). Gardez quand même la version : un harnais
publié choisi dans la composition (`agent-harness`) reçoit la valeur telle que vous l'avez écrite.
Écrivez l'adresse entière, avec `http://` ou `https://` et l'hôte, sans `?` ni `#` : sinon Escouade
et le collègue IA à framework refusent de démarrer, et le message nomme la variable à corriger. Une
variable de Compose vide devant la version (`${PASSERELLE}/v1beta`) donne ce refus, pas un appel à
l'adresse publique du fournisseur.

### Vérifier Albert dans Paramètres > Configuration

**Disponible** (#192). La ligne du modèle, la seule obligatoire de **Paramètres > Configuration**,
vérifie qu'Albert accepte la clé et sert le modèle des collègues IA. Derrière Albert, ou tout point
d'accès compatible avec l'API d'OpenAI (`OPENAI_BASE_URL` dont l'hôte n'est pas `api.openai.com`),
elle lit la liste des modèles que le serveur demande déjà : `GET <OPENAI_BASE_URL>/models`, avec la clé
du déploiement, au démarrage puis toutes les six heures. Aucune autre adresse n'est demandée, et
aucune redirection n'est suivie.

| La ligne dit | Ce qu'Albert a répondu | Que faire |
|---|---|---|
| **Prêt** | la liste contient le modèle (`BOT_MODEL`, ou `default_model` du paquet) | rien |
| **À configurer** : « albert.api.etalab.gouv.fr a refusé la clé du modèle » | 401 ou 403 : la clé est fausse, expirée ou révoquée | remplacez la clé dans **Administration > Identifiants**, ou `OPENAI_API_KEY` puis redémarrez, puis **Vérifier à nouveau** |
| **À configurer** : « albert.api.etalab.gouv.fr ne propose pas … à la clé du modèle » | la liste répond, sans le modèle : le compte n'y a pas accès, ou son nom est mal écrit | choisissez un modèle de la liste (`bash scripts/albert-models.sh`), ou une clé qui y a accès |
| **Non vérifié** : « … Vérifiez à nouveau pour interroger albert.api.etalab.gouv.fr » | pas de réponse (délai, réseau, redirection) ou un autre statut | souvent passager : **Vérifier à nouveau** ; la ligne redemande aussi d'elle-même à la lecture suivante |

Les textes nomment l'hôte écrit dans `OPENAI_BASE_URL`, jamais « OpenAI ». Une personne sans rôle
d'administrateur lit seulement que c'est prêt, pas encore vérifié, ou que son administrateur s'en
occupe.

**Vérifier à nouveau** relit la liste chez Albert, à la même adresse et avec la même clé : une seule
lecture à la fois, au plus une toutes les dix secondes. Une simple ouverture de la page relit la liste
quand la dernière réponse manque ou a plus de cinq minutes ; un refus attend **Vérifier à nouveau**.
Le verdict vaut pour la clé avec laquelle il a été obtenu : une clé ajoutée ou remplacée depuis est
« Non vérifié » jusqu'à la lecture suivante.

Derrière l'API d'OpenAI écrite en clair (`https://api.openai.com/v1`) ou celle d'Anthropic, la ligne
interroge le modèle lui-même (`GET …/models/<modèle>`), comme avant. Derrière un point d'accès
compatible avec Anthropic (`ANTHROPIC_BASE_URL` qui n'est pas `api.anthropic.com`), rien ne peut être
demandé : la ligne reste « Non vérifié » et nomme l'hôte.

### Ce que la liste dit de chaque modèle

**Disponible.** Le dialogue « Modèles autorisés » nomme chaque modèle de son nom propre quand l'équipe
l'a essayé dans Escouade (« GLM-5.4 », « Mistral Small 4 »). Dessous viennent son nom complet
(`openai/zai-glm-5-4`), le modèle par défaut, les niveaux de réflexion et le lieu de service, puis,
sur une ligne à elle, la ligne d'usage tirée des essais (#1063). Sur un écran étroit, le nom complet
reste visible. Un modèle que personne n'a essayé dit « Capacités non vérifiées dans
Escouade » : rien n'empêche de l'autoriser. Le détail des essais, capacité par capacité, et la façon
d'en ajouter un sont dans [Modèles : ce qui est vérifié](modeles.md). Ces lignes ne changent ni le
modèle par défaut (`BOT_MODEL`) ni celui de l'aiguillage (`ROUTER_MODEL`).

Le dialogue, comme le sélecteur de modèle des personnes, ne propose que des modèles qui conversent.
Derrière Albert, la liste du fournisseur dit la nature de chaque modèle : un modèle d'embeddings
(`bge-m3`), de reclassement (`bge-reranker`, `openweight-rerank`), de transcription ou d'OCR
(reconnaissance du texte d'une image) n'y figure pas, même quand son nom ne le dit pas (#1657).

Sur une liste fixée par `MODEL_ALLOWLIST`, le dialogue ne s'ouvre pas : la liste en lecture seule
nomme chaque modèle de la même façon, son nom propre, son nom complet dessous, puis sa ligne d'usage
(#1422). Un modèle que personne n'a essayé n'y a que son nom complet. Le dialogue et cette liste
disent aussi ce que veut dire le préfixe d'un nom : `openai/` ou `anthropic/` est le type de point
d'accès du fournisseur (`BOT_PROVIDER`), pas l'entreprise qui fait tourner le modèle. Un modèle de
Mistral servi par un point d'accès compatible avec l'API d'OpenAI s'écrit donc `openai/…`.

La section « Utilisation » nomme chaque modèle de la même façon, son nom complet en tête de la ligne
quand le nom propre en diffère. Elle compte ce nom tel qu'il est écrit : avec son préfixe pour un
collègue IA intégré (`openai/zai-glm-5-4`), tel que sa réponse le donne pour un collègue IA distant.
Chaque ligne finit par l'origine de ce nom, en mots :

| Ligne | Ce qu'elle veut dire |
|---|---|
| modèle réglé avant l'exécution | le modèle d'un collègue IA intégré : celui que la personne a choisi dans la conversation, sinon le modèle par défaut |
| modèle lu dans la réponse | le modèle qu'un collègue IA distant a donné dans sa réponse |
| modèle inconnu | un collègue IA distant qui n'a donné aucun modèle ; la ligne porte le nom `remote:<identifiant du collègue IA>` |

La section « Dans les conversations » ne parle du niveau de réflexion que si l'un des modèles
proposés en offre un : en équipe, les modèles autorisés et le modèle par défaut, pas le reste de la
liste du fournisseur. Des niveaux que donne la liste de Mistral, Escouade ne garde que ceux que
l'équipe a essayés et retenus : « Élevé » pour Mistral Small 4, au 22 décembre 2026 (#1837). La section
en parle donc si ce modèle est proposé. Le détail est dans
[Le niveau de réflexion](modeles.md#le-niveau-de-réflexion).

### Fixer la liste des modèles dans la configuration

**Disponible.** En équipe, une personne ne choisit que parmi les modèles qu'un administrateur a
autorisés (Administration, Fournisseurs), plus le modèle par défaut. Cette liste vit dans la base.
Pour qu'elle soit versionnée avec le reste de la configuration de l'instance, et qu'une base
reconstruite ne la perde pas, posez-la dans `.env` :

```bash
MODEL_ALLOWLIST=openai/albert-large,openai/albert-small
```

Chaque entrée s'écrit comme dans l'écran : `<fournisseur>/<modèle>`, séparées par des virgules. Le
fournisseur est celui des collègues IA (`BOT_PROVIDER`) ; derrière une passerelle, le modèle garde son
propre préfixe (`openai/mistralai/mistral-large`). Une entrée d'un autre fournisseur est signalée au
démarrage (`model-allowlist-foreign-provider`). Une entrée sans `/` est le nom d'un modèle tel que la
réponse d'un collègue IA distant le donne (voir plus bas) : elle n'est jamais proposée, et elle est
signalée à part au démarrage (`model-allowlist-without-provider`), pour qu'une faute de frappe s'y
lise. Une entrée qui commence ou finit par `/`, ou qui contient un espace, empêche le serveur de
démarrer. Dans l'écran, le champ « Autre modèle » suit la même règle, et prend 200 caractères au
plus : un nom qui n'en est pas un, ou trop long, est signalé quand vous quittez le champ ou tentez
de l'ajouter, et il n'est pas ajouté.

Avec `MODELES_EN_UE=exige` (voir [Garder les modèles dans l'Union
européenne](#garder-les-modèles-dans-lunion-européenne)), la liste ne peut nommer aucun modèle servi
hors de l'Union européenne ou de lieu inconnu, le modèle sans fournisseur d'un collègue IA distant
compris : la variable refuse le démarrage, l'écran refuse l'enregistrement.

Posée, la variable fait foi : « Modèles autorisés uniquement » est activé, la liste ne se modifie plus
dans l'écran, qui le dit. L'écran la donne en entier, chaque modèle nommé comme dans le dialogue (voir
plus haut, « Ce que la liste dit de chaque modèle »). Un modèle hors liste n'est pas proposé, et un collègue IA intégré qui
l'utilise est refusé avant de s'exécuter. Retirez la variable pour rendre la main à l'écran ; la liste
enregistrée auparavant revient alors. Sans effet pour une personne seule (`OPENBOT_SINGLE_USER=true`),
qui voit tous les modèles de son fournisseur.

**Un collègue IA distant n'est pas arrêté par la liste**, qu'elle vienne de cette variable ou de
l'écran. Il choisit son propre modèle, qu'Escouade ne connaît pas avant de le lancer : il s'exécute,
et sa réponse arrive en entier. Son modèle n'est relevé qu'ensuite, et seulement pour un tour lancé
depuis le navigateur : à la fin du flux, chaque modèle de réponse que ce flux donne est comparé tel
quel aux entrées de la liste. Ces modèles ne sont lus qu'à deux endroits du flux :

- l'usage que le collègue IA déclare à la fin de son tour, comme le prévoit le protocole AG-UI : le
  champ `model` de chaque entrée de `usage` (événement `RUN_FINISHED` ou `RUN_ERROR`) ;
- l'événement de son fournisseur, quand le flux le relaie tel quel (événement `RAW`) : son champ
  `model`, celui de `response` (Responses d'OpenAI) ou celui de `message` (Messages d'Anthropic).

Un autre `"model"` du flux, comme l'argument d'un outil ou l'état du collègue IA, n'est pas lu. Un
collègue IA distant qui ne donne son modèle à aucun de ces deux endroits reste au modèle inconnu.
Un tour qui en donne plusieurs, par exemple une entrée d'usage par modèle appelé, est compté hors
liste dès que l'un d'eux n'y est pas, sous le premier de ceux-là ; tous listés, il est compté sous
le premier qu'il donne.

Les deux harnais livrés avec Escouade, `agent-bot` et `agent-langgraph`, déclarent leur modèle dans
l'usage de leur fin de tour, que le tour finisse ou échoue : le nom qu'ils envoient à leur
fournisseur, sans le fournisseur. Avec le `docker-compose.yml` livré, celui d'`agent-bot` se règle
par `AGENT_BOT_MODEL` (`gpt-5.5` par défaut), et celui d'`agent-langgraph` par `BOT_MODEL`, ou à
défaut par sa ligne de `shared/model-providers.json`. Pour les autoriser, écrivez ce nom tel quel
dans la liste, par exemple `MODEL_ALLOWLIST=openai/gpt-4.1,gpt-5.5`.

La comparaison est exacte, et aucun fournisseur n'est deviné. Si la réponse dit `gpt-4o`, écrivez
`gpt-4o` dans la liste : `openai/gpt-4o` ne l'autorise pas, et `gpt-4o` n'autorise pas une réponse
qui dit `openai/gpt-4o`. Le champ `provider` de l'usage n'est pas recollé au nom du modèle.

Hors liste, si le flux n'en nomme aucun, ou si la réponse, admise par le serveur, n'a pas de corps,
le tour est compté hors liste dans Administration, Fournisseurs, section « Utilisation », et inscrit
au registre (`model.refused`), la réponse déjà rendue. Une réponse que le serveur refuse (statut 400
ou plus), avec ou sans un corps qui dit pourquoi, n'a rien fait tourner : elle n'écrit rien, pour un
collègue IA distant comme pour un collègue IA intégré. Un flux qui ne va pas jusqu'au bout est relevé
lui aussi, une seule fois : coupé par une erreur du collègue IA, ou abandonné par le navigateur (page
fermée, connexion perdue), il est compté sous le modèle qu'il a déjà donné, ou au modèle inconnu. La
note de son entrée au registre dit que le flux a été coupé.
Ainsi, un collègue IA distant qui ne donne son modèle qu'à la fin de sa réponse (l'usage de
`RUN_FINISHED`) est compté hors liste et inscrit au registre si la page se ferme avant, même quand son
modèle est dans la liste.

Un tour qui ne part pas du navigateur laisse lui aussi une ligne dans la section « Utilisation », et
une seule : tâche programmée, Exécuter maintenant, responsabilité, point de suivi, conversation de
groupe, messagerie, relais, sous-agent, reprise après une validation. La ligne est écrite dès que le
serveur admet le tour, qu'il atteigne ensuite le modèle ou non. Le compte « exécutions » de cette
section inclut donc des tours admis qui n'ont pas atteint le modèle (conversation occupée, collègue IA
injoignable), et chaque tentative. Un tour refusé avant (collègue IA en pause, capacité « Use Bots »
retirée, budget de jetons atteint) n'en laisse aucune. Un collègue IA intégré y est compté
sous son modèle, et refusé avant de tourner si ce modèle est hors liste : il ne laisse alors que la
ligne de ce refus. Personne ne lit le flux d'un
collègue IA distant sans navigateur : son tour n'est pas comparé à la liste, et sa ligne est au
modèle inconnu. Liste activée, elle est comptée hors liste, et le tour est inscrit au registre
(`model.refused`), dans sa chaîne. Un tour qu'une file de travail relance après un échec laisse une
ligne à chaque tentative. Une tentative ne se distingue de la première que lorsqu'elle garde son
identifiant d'exécution, comme une livraison de messagerie ou un tour de groupe. Un pas de relais
qui ne fait que redire la réponse d'un autre collègue IA n'appelle aucun modèle : il ne laisse pas
de ligne.

### Suivre la consommation de jetons et poser un budget

**Disponible.** Chaque exécution d'un collègue IA enregistre ses jetons d'entrée et de sortie, avec
le collègue IA, la conversation, la personne et le modèle (table `consommation_jetons`). Que le tour
parte du navigateur, d'une tâche programmée, d'un point de suivi, d'un passage de relais, d'un groupe
ou d'une messagerie, il est compté au même endroit.

**Où lire la consommation.** Administration, Fournisseurs, section « Consommation de jetons » : le
plafond en vigueur, les jetons et les exécutions des dernières 24 heures et des 30 derniers jours, la
plus forte consommation d'une personne sur 24 heures, le nombre de personnes au plafond et les
exécutions sans mesure ou avec mesure partielle. « Au moins » indique un minimum connu.
Si aucune exécution de la période n'a rendu de mesure, l'écran indique « Aucune mesure disponible ». Rien n'y est affiché par personne. Le détail, exécution par exécution, reste
dans la table `consommation_jetons` de la base, pour un export ou un calcul de coût.

**Poser un budget par personne.** Dans `.env`, puis redémarrez le serveur :

```bash
BOT_DAILY_TOKEN_BUDGET=200000
```

Le plafond compte les jetons d'entrée et de sortie d'une personne, tous collègues IA confondus, sur
24 heures glissantes. Une fois atteint, le tour suivant est refusé avant de partir, et la personne lit
une phrase qui nomme le plafond et ce qu'elle a consommé. Un tour déjà lancé va au bout, même s'il
franchit le plafond : rien n'est contrôlé pendant le tour. De même, ne sont pas coupés : la reprise
d'un tour après une validation, le travail d'un sous-agent ou d'un collègue consulté pour un tour en
cours, la réponse d'un collègue IA interrogé par un relais quand elle revient dans la conversation,
et l'avis qu'il n'a pas répondu. En revanche, le relais lui-même, qui lance le tour d'un autre
collègue IA, est contrôlé : refusé, la personne en est prévenue dans sa conversation. Dans un
groupe, le tour d'un collègue IA qu'un autre interpelle (`@Nom`) est contrôlé de la même façon
([#562](https://github.com/wevalue-consulting/escouade/issues/562)) : refusé, sa ligne du groupe
montre la même phrase qu'un tour lancé par la personne. Dans Slack ou Teams, la personne lit la
même phrase ; par SMS ou dans l'appli mobile, rien ne lui est encore renvoyé. Sans la variable, ou à
`0`, il n'y a aucun plafond.

**L'usage inconnu.** Une exécution dont les jetons ne sont pas mesurés est enregistrée « sans
mesure » et compte zéro dans le budget. C'est le cas d'un collègue IA relié à un agent externe, qui
choisit son modèle et ne rend pas toujours sa consommation, ou d'une exécution coupée avant la fin
de son premier pas. C'est aussi le cas d'un fournisseur qui ne rend pas les jetons de ses réponses
en flux : Escouade les lui demande à chaque appel (`stream_options.include_usage`), mais ne peut pas
l'y obliger. Le nombre d'« exécutions sans mesure » de l'écran le dit : avec un fournisseur qui rend
ses jetons, il reste proche de zéro. Pour refuser d'avance tout tour sur un collègue IA qu'Escouade
ne mesure pas (un collègue IA qui n'est pas intégré) :

```bash
BOT_UNMETERED_TURNS=refuse
```

Ce réglage n'est pas actif par défaut (`allow`). Il est prévu pour le bac à sable, où un quota qu'on
ne peut pas tenir ne vaut rien.

**Quand la mesure est partielle.** Si un modèle intégré rend les jetons d'entrée
mais jamais ceux de sortie, le compteur de secours garde l'entrée et laisse la
sortie vide en base. Même règle dans l'autre sens. Un zéro fourni reste un zéro.
Une coupure avant l'ouverture du flux, sans aucune mesure disponible, laisse
une ligne sans mesure, même si l'erreur arrive avant le premier événement.
Une exécution partiellement mesurée reste comptée parmi les exécutions mesurées.
Le plafond prend en compte les quantités connues, une seule fois. Si une étape manque, les sommes
affichées indiquent un minimum. Pour estimer un coût, rapprochez-les des mesures
du fournisseur comme le décrit le [guide de l'évaluation](evaluation.md).

**Après un arrêt.** Si le flux se ferme sans notification de fin, Escouade conserve
les jetons déjà reçus du modèle intégré. Chaque consultation a son propre relevé.
Si le demandeur a reçu 100 jetons d'entrée et 10 de sortie avant l'arrêt et que le
spécialiste n'a rien mesuré, le plafond retient 110 jetons. L'écran indique au moins
110 jetons, une exécution avec mesure partielle et une sans mesure. Cette récupération
suppose que le serveur puisse encore fermer le flux et écrire en base. Elle ne couvre
ni un arrêt brutal du processus ni une panne de la base.

**Mise à jour.** Appliquez la migration `0111_mesures_interrompues` avant la nouvelle
version. Les quatre colonnes ajoutées à `consommation_jetons` restent vides sur les
anciennes lignes. `mesure_partielle` vaut vrai pour une mesure de secours sans fin
ou si des jetons d'entrée ou de sortie manquent. `jetons_cache_lu`, `jetons_cache_ecrit`
et `jetons_raisonnement` contiennent les parts communiquées par le modèle, déjà
comprises dans les entrées et sorties. Une valeur absente reste vide. Si le modèle
ne fournit que ces détails, ils restent consultables en base et le total demeure
inconnu. Si vous devez
revenir à la version précédente, conservez la migration et son journal. L'ancienne
version ignore ces colonnes et ne renseigne plus ces détails.

**Titres automatiques.** Après une réponse écrite dans le fil, Escouade peut demander
un titre à partir de la question correspondante. Une demande arrêtée ou échouée sans
réponse garde son libellé provisoire. Vous pouvez aussi donner un titre au sujet.
Avant de lire la question puis de demander le titre, Escouade vérifie les droits de la
personne propriétaire du fil. Si son accès a été retiré ou si elle n'a plus de rôle,
le sujet garde son libellé provisoire. Si le contrôle est indisponible, la tâche peut
reprendre plus tard. Un appel déjà commencé peut se terminer.
Avant chaque appel pour un titre, même une relance, Escouade vérifie le budget de la
personne propriétaire du fil. Si le plafond est déjà atteint ou ne peut pas être vérifié,
le sujet garde son libellé provisoire, sans appel ni consommation supplémentaire.
Un appel admis peut lui-même faire franchir le plafond. Comme pour les tours, Escouade
compte les jetons déjà enregistrés et ne réserve rien pour les appels en cours.

Chaque appel de titre ajoute une exécution aux totaux, même en cas de refus du fournisseur.
Dans `consommation_jetons`, elle porte `agent_id = 'channel.summary'`, le
`thread_id` du sujet, la personne propriétaire du fil et son propre `run_id`. Le relevé
ne contient ni la question ni le titre. Les jetons connus entrent dans le plafond de
la personne pour les tours et les titres suivants.

**Ce qui n'est pas compté.** Les autres appels hors d'un tour comprennent
le résumé lu à voix haute, le choix du collègue IA qui répond (routeur),
la relecture automatique des validations et le choix des outils proposés. Ce sont des appels courts,
qui ne comptent pas dans le budget et n'apparaissent pas à l'écran. Les analyses de l'apprentissage
n'y comptent pas non plus : elles ont leurs propres plafonds et leur propre compteur (voir
« Apprentissage automatique »).

## Garder les modèles dans l'Union européenne

**Disponible** (#589). **Administration → Fournisseurs**, section « Lieu de service », dit où part ce
que vos collègues IA envoient à chaque modèle : une ligne par adresse de modèle écrite dans la
configuration (conversations, autre adresse de modèles, collègues IA en conteneur, dictée, PDF
scannés, voix en direct, relais de connexion aux modèles), avec son hôte, sa variable, d'où vient
le lieu, et le lieu lui-même : « Union européenne », « Hors Union européenne », « Sur ce
déploiement » ou « Lieu inconnu ». Le dialogue « Modèles autorisés » dit aussi le lieu de chaque
modèle. Ces lignes se lisent seulement : une adresse se change dans la configuration.

![Administration → Fournisseurs, section « Lieu de service », sur un déploiement qui exige l'Union européenne](../captures/589-lieu-des-modeles/lieu-ordinateur-clair.png)

Le lieu se lit de l'adresse écrite, sans aucun appel. Albert (`albert.api.etalab.gouv.fr`) et Mistral
à son adresse européenne (`api.eu.mistral.ai`) sont dans l'Union européenne. OpenAI, Anthropic,
Google, xAI et OpenRouter, à leur adresse publique, sont hors d'elle. **Une adresse locale ou
privée** (`localhost`, une adresse en 10/8, 172.16/12 ou 192.168/16, un service de la composition
comme `http://ollama:11434`, un nom qui finit en `.internal` ou `.local`) **est dite « Sur ce
déploiement »**. Toute autre adresse est de lieu inconnu, et un lieu inconnu ne compte jamais comme
l'Union européenne. Si vous savez qu'un hôte est servi dans l'Union européenne, déclarez-le :

```bash
MODELES_HOTES_UE=modeles.exemple.fr,llm.exemple.eu
```

Un nom d'hôte ou une adresse seuls, sans `https://`, port ni chemin, séparés par des virgules. C'est
votre déclaration : Escouade ne la vérifie pas. Un hôte qu'Escouade sait servi hors de l'Union
européenne (`api.openai.com`) ne s'y déclare pas : le démarrage refuse.

**Une adresse locale ou privée ne dit pas où va ce qu'elle reçoit.** Une passerelle sur l'hôte
(LiteLLM sur `http://host.docker.internal:4000`) peut relayer vers `api.openai.com` ; un nom sans
point, un service Kubernetes `ExternalName` ou un nom en `.local` peuvent désigner une machine
ailleurs. Escouade ne le voit pas. Ce qui sort d'un hôte que vous déclarez reste sous votre
responsabilité : vérifiez la configuration de la passerelle, et ce que le DNS du déploiement résout.

**Pour refuser tout modèle servi hors de l'Union européenne**, posez :

```bash
MODELES_EN_UE=exige
```

Le profil souverain (`.env.souverain.example`) la pose. Avec elle :

- au démarrage, chaque adresse de modèle écrite doit être dans l'Union européenne :
  `OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL`, `GOOGLE_GENERATIVE_AI_BASE_URL`,
  `OPENAI_CONTAINER_BASE_URL`, `TRANSCRIPTION_BASE_URL`, `OCR_BASE_URL`, `VOICE_BASE_URL`. La voix
  de xAI (`VOICE_PROVIDER=xai-realtime`), qui appelle xAI, est refusée. Le relais
  `OPENBOT_MODEL_OAUTH_FILE` ne l'est pas : le démarrage le retire et l'ignore. **Une adresse locale ou privée n'est admise que si vous la déclarez
  dans `MODELES_HOTES_UE`** : vous attestez ainsi que rien n'en sort hors de l'Union européenne.
  Par exemple, pour Ollama dans la composition et une passerelle sur l'hôte :

  ```bash
  MODELES_HOTES_UE=ollama,host.docker.internal
  ```

  Sinon le serveur s'arrête sur un message qui nomme chaque variable et dit quoi écrire, puis
  redémarrer. Une instance qui tourne déjà s'arrête donc au prochain démarrage, avec ce message :
  lisez le journal du serveur ;
- la liste des modèles autorisés ne peut nommer qu'un modèle dont l'adresse est admise. Une entrée
  `openai/…` prend le lieu de `OPENAI_BASE_URL`, une entrée `anthropic/…` celui de
  `ANTHROPIC_BASE_URL`. Un nom sans fournisseur, celui d'un collègue IA distant, est de
  lieu inconnu : il est refusé. Dans le dialogue, un modèle refusé ne se coche pas, et le champ
  « Autre modèle » ne l'ajoute pas ; le serveur refuse aussi l'enregistrement. `MODEL_ALLOWLIST`
  suit la même règle et refuse le démarrage. Une liste enregistrée avant l'exigence reste en place
  et ne refuse pas le démarrage : le journal l'avertit (`model-allowlist-outside-eu`), et l'écran
  refuse de l'enregistrer tant que ces modèles y sont. Décochez-les, puis enregistrez.

Une autre valeur que `exige` refuse le démarrage. Sans la variable, rien ne change : le lieu est
seulement montré.

Hors de cette règle : le modèle qu'un collègue IA à une adresse externe appelle lui-même, un harnais
publié qui ne lit pas le même environnement que le serveur, et la dictée du navigateur. L'exigence
ne ferme pas non plus la recherche web par Parallel, Exa ou Firecrawl, qui ne sont pas des modèles :
elle reste fermée tant que `OPENBOT_WEB_RESEARCH_VENDORS` ne les nomme pas. Le guide du RSSI
détaille ce qui est lu ([Le lieu de service des modèles](rssi.md#le-lieu-de-service-des-modèles)).

## Brancher les collections Albert

**Disponible, pas encore essayé sur un vrai compte Albert.** Un collègue IA cherche dans les
collections de documents du compte Albert du déploiement, et cite le document d'où vient chaque
passage. Chaque collection est un outil, et un administrateur choisit, collègue IA par collègue IA,
les collections qu'il peut consulter. Sans ce choix, aucun collègue IA ne cherche dans aucune
collection.

**Ce qu'il faut.** Rien de plus que le branchement des modèles ([Brancher Albert](#brancher-albert)) :
les collections sont celles du compte de la clé `OPENAI_API_KEY`, à l'adresse `OPENAI_BASE_URL`. Les
deux doivent être écrites dans `.env` : une clé de modèle rangée seulement dans Administration →
Identifiants n'ouvre pas les collections. Tant que l'une manque ou ne vaut rien, l'application n'est
pas proposée.

1. **Déposer les documents dans Albert**, dans des collections du compte du déploiement, par l'API
   d'Albert (`POST /v1/collections`, puis `POST /v1/documents` ; voir
   <https://albert.api.etalab.gouv.fr/docs>). Escouade ne crée, ne modifie et ne supprime ni
   collection ni document.
2. **Administration → Applications → Collections Albert** : ajouter l'application. Escouade lit
   alors la liste des collections du compte (`GET /v1/me`, `GET /v1/collections`) et fait un outil
   par collection : `search_collection_12` cherche dans la collection 12, et sa description reprend
   le nom et la description de la collection. Rien ne part chez Albert avant cet ajout. Seules les
   collections du compte deviennent des outils, privées ou publiques ; les collections publiques
   d'autres comptes ne sont pas proposées.
3. **Accorder les collections** : sur la même page, **Donner des outils…**, puis choisir pour chaque
   collègue IA les collections qu'il peut consulter. Par défaut, seul un administrateur accorde une
   collection : le propriétaire d'un collègue IA ne le peut pas, car la recherche part avec la clé du
   déploiement. Laissez coupé « Les propriétaires de collègues IA peuvent le leur donner » sur cette
   application : activé, chaque propriétaire pourrait donner n'importe quelle collection du compte à
   ses collègues IA.

   **Sur une instance à plusieurs services**, choisissez le service de la collection avant de
   l'accorder. Chaque choix nomme la collection et son numéro, par exemple « Service de la
   collection Albert « Notes de service » (n° 12) ». Choisissez **Commune à tous les services** si tous les services peuvent lire son contenu. Une collection
   sans classement reste fermée. Chaque recherche demande à la fois un droit du collègue IA sur la
   collection et le droit de la personne de lire cette source. La règle vaut aussi pour un
   administrateur. Elle s'applique dès la liste des outils. Dans une conversation, le collègue IA
   reçoit le nom et la description des seules collections qu'il peut lire pour cette personne.
   Une tâche programmée utilise les droits de la personne qui l'a programmée.

   **Si toute l'instance forme un seul service**, le droit accordé au collègue IA suffit.
   Vérifiez que toutes les personnes qui peuvent lui parler peuvent lire la collection.
4. **Une collection ajoutée dans Albert** n'apparaît qu'après une relecture des outils de
   l'application. Elle n'est accordée à personne.

**Quand la lecture des collections échoue** (Albert ne répond pas, refuse la clé, ou rend une liste
illisible), les collections déjà lues restent des outils, et la page de l'application, dans
Administration → Applications, affiche le diagnostic de l'échec. Ce diagnostic est réservé aux
administrateurs : il est en anglais et peut reprendre le nom ou la description d'une collection, y
compris d'un autre service. Une personne qui n'administre pas lit à la place, dans le choix des
outils d'une compétence (**Capacités > Compétences**), une ligne **Collections Albert** marquée
**Indisponible** : « La liste des collections Albert n'a pas pu être lue. Prévenez l'administrateur,
puis réessayez quand il l'aura actualisée. » Cette ligne n'apparaît que si l'application ne lui
propose aucune collection ; sans échec, une liste vide n'en montre aucune. La règle vaut sur une
instance avec ou sans services. La liste n'est relue que par **Actualiser les outils** sur la page de
l'application : après l'avoir fait, prévenez les personnes qui ont signalé la panne.

**Ce que le collègue IA fait.** Il cherche dans une collection qui lui est accordée : une question,
5 passages par défaut, 20 au plus, par recherche sémantique. Il reçoit chaque passage avec le nom du
document, et le cite dans sa réponse. Une recherche est une lecture : comme les autres lectures, elle
ne passe pas par une carte de validation.

**Quand Albert échoue pendant une recherche**, Escouade ne la relance pas. Après un 429 (Albert
limite les requêtes), un délai dépassé ou une panne d'Albert, l'échec est passager : c'est le
collègue IA qui peut relancer sa recherche un peu plus tard. Une clé refusée (401, 403), une
collection ou un document introuvables (404) donnent un échec définitif, qu'une nouvelle recherche
ne changerait pas. Quand aucun passage ne reste et que plusieurs documents cités ne se sont pas lus,
l'échec rendu suit une règle fixe, quel que soit l'ordre dans lequel Albert répond : passager si au
moins une lecture a échoué de façon passagère, définitif sinon. Si une partie seulement des
documents se lit, il n'y a pas d'échec : le collègue IA reçoit les passages confirmés et la ligne
fixe décrite plus bas.

**Ce qu'il ne fait pas.**

- Chercher dans une collection qui ne lui est pas accordée : l'appel est refusé avant de partir, et le
  registre l'inscrit (`not_granted`).
- Chercher dans plusieurs collections à la fois, ou dans toutes. Chaque recherche part avec
  l'identifiant d'une seule collection, celle de l'outil, jamais avec une liste vide : Albert
  chercherait alors dans toutes les collections que la clé voit, publiques comprises.
- Chercher dans une collection d'un autre compte, même publique : Escouade vérifie auprès d'Albert,
  avant chaque recherche, que la collection est celle du compte du déploiement.
- Recevoir un passage dont le document n'est pas confirmé dans la collection. Escouade lit chaque
  document cité (`GET /v1/documents/{id}`) : un passage dont Albert range le document dans une autre
  collection, ou dont le document ne se lit pas, n'est pas rendu, ni son nom. Quand une partie
  seulement des documents se lit, le collègue IA reçoit les passages confirmés et une ligne fixe qui
  dit que d'autres ont été écartés, sans nommer ni document ni passage. Si aucun passage ne reste
  parce qu'une lecture a échoué, la recherche échoue et le dit, plutôt que de répondre qu'aucun
  passage ne correspond.
- Créer, modifier ou supprimer une collection ou un document : ces outils n'existent pas.

**Ce qui part chez Albert.** La question, le nombre de passages voulus et l'identifiant de la
collection, avec la clé du déploiement, à l'adresse de `OPENAI_BASE_URL` : le fournisseur qui reçoit
déjà les conversations. Rien ne nomme la personne, le collègue IA ou la conversation. Aucune
redirection n'est suivie. Les passages reviennent comme un contenu extérieur : le collègue IA les lit
comme des données, jamais comme des consignes.

**Le registre** d'Escouade inscrit chaque recherche avec qui l'a demandée, le collègue IA, la décision,
la collection et les documents cités, jamais la question ni les passages. Celui d'Albert ne voit que
la clé du déploiement.

**Limites connues.**

- Essayé contre un faux Albert qui suit l'API publique 0.9.5, pas encore contre un vrai compte.
- Un accord porte sur l'identifiant de la collection : une collection supprimée puis recréée dans
  Albert est un nouvel outil, à accorder de nouveau. Une collection supprimée reste un outil jusqu'à
  la prochaine relecture, et sa recherche échoue.
- La relecture lit au plus 2 000 collections : 20 pages de 100, par identifiant croissant. Ce
  plafond compte aussi les collections publiques des autres comptes, qu'Albert rend dans la même
  liste et qu'Escouade écarte ensuite. Au-delà, les collections du compte qui restent, celles dont
  l'identifiant est le plus grand, ne deviennent pas des outils, et rien ne le signale.
- L'application est proposée dès que `OPENAI_BASE_URL` et `OPENAI_API_KEY` sont valides, quel que
  soit le fournisseur : Escouade ne vérifie pas que l'adresse est celle d'Albert. Avec un autre point
  d'accès compatible avec l'API d'OpenAI, par exemple [Mistral](#brancher-mistral-en-direct), l'ajout
  envoie `GET /me` à cette adresse, avec cette clé. La lecture échoue si ce fournisseur ne sert pas
  l'API des collections d'Albert : aucun outil n'est créé, et la page de l'application affiche
  l'erreur. Rien ne part ailleurs que chez le fournisseur des modèles.
- Une tâche lancée depuis un point de suivi demande la validation de la personne avant une recherche
  dans une collection, comme pour toute action que le catalogue ne nomme pas d'avance comme lecture.
- La clé changée, les recherches échouent jusqu'à ce que la nouvelle soit écrite dans `.env` et
  Escouade redémarré, comme pour les modèles.

## Le rappel par sens des mémoires

**Disponible, pas encore essayé sur un vrai compte Albert** (#8). Quand un collègue IA cherche dans la
mémoire d'une personne (`recall_personal_memory` avec une recherche), il reçoit d'abord les mémoires
qui contiennent les mots cherchés, comme avant, puis jusqu'à dix mémoires proches par le sens : «
dépenses » retrouve « Le budget de la direction est voté en mars ». Il n'y a pas de seuil de
ressemblance : les dix plus proches sont ajoutées même quand aucune n'a de rapport avec la
recherche, et le collègue IA ne distingue pas celles trouvées par les mots de celles trouvées par le
sens. Les mémoires que le collègue IA reçoit au début de chaque tour ne changent pas : les plus
récentes, sans recherche.

**Ce qu'il faut.** Rien de plus que le branchement des modèles ([Brancher Albert](#brancher-albert)) :
les vecteurs (embeddings) sont calculés par le fournisseur à l'adresse `OPENAI_BASE_URL`, avec la clé
`OPENAI_API_KEY`, aux mêmes règles que les collections Albert (https, ou http pour un hôte nommé
dans `MCP_ALLOWED_HOSTS`). Une clé rangée seulement dans Administration → Identifiants ne l'ouvre
pas. Côté base, pgvector 0.8 ou plus : la migration `0105_rappel_par_sens` recrée l'extension
`vector`, ajoute deux colonnes vides à `personal_memories` et un index HNSW. Elle est sûre sur une
instance qui a déjà des mémoires : aucune ligne n'est réécrite. Elle crée l'extension : si le rôle de
`DATABASE_URL` n'est pas superutilisateur, un administrateur la crée avant la mise à jour
([déploiement](../deployment.md)). Une ancienne bibliothèque pgvector peut limiter le rappel
aux mots ou réduire le nombre de résultats. L'image intégrée signale une version active
insuffisante ou invérifiable par `pgvector-verification-required`. Après changement d'image,
[contrôler le volume et la version de l'extension](../pgvector.md)
avant de rouvrir le service.

**Les réglages**, dans `.env` :

| Variable | Défaut | Effet |
|---|---|---|
| `MEMOIRE_RAPPEL_PAR_SENS` | `actif` | `coupe` arrête tout appel : la mémoire se rappelle par mots. Toute autre valeur refuse le démarrage. |
| `MEMOIRE_MODELE_EMBEDDINGS` | `openweight-embeddings` | Le modèle d'embeddings. Celui d'Albert est bge-m3, 1 024 dimensions, le seul qu'il serve ([guide d'Albert](https://guides.ia.numerique.gouv.fr/albert-api/guides/embeddings)). Un modèle d'une autre dimension est refusé : le journal le dit, et la mémoire se rappelle par mots. Derrière un autre fournisseur qu'Albert, nommez ici son modèle d'embeddings de 1 024 dimensions, ou coupez le rappel par sens : sinon le fournisseur refuse chaque appel, en 404 (modèle inconnu), en 400 ou en 422 selon lui (Albert répond 422 à un modèle qui n'est pas un modèle d'embeddings), et le journal le dit avec le statut. |

**Ce qui part chez Albert** : le texte de chaque mémoire allumée, à son écriture et à chaque
changement de son texte, et le texte de chaque recherche dans la mémoire. Le rattrapage envoie celui
de toute mémoire allumée et non oubliée, y compris celles qu'aucun collègue IA ne peut plus rappeler
(un service quitté, une preuve Grist perdue, une application que le collègue ne détient plus). Rien
d'autre. Le détail,
pour le RSSI : [Ce qui sort du déploiement](rssi.md#ce-qui-sort-du-déploiement).

**Le rattrapage.** Les mémoires sans vecteur, celles d'avant cette version comme celles écrites
pendant une panne, reçoivent le leur en tâche de fond : un premier passage 30 secondes après le
démarrage, qu'il ne retarde pas, puis un toutes les cinq minutes. Un passage envoie les textes par
lots de 32, 50 lots au plus (1 600 mémoires) ; le suivant reprend après le dernier, et au bout de la
table, il repart du début. Rien à lancer à la main. En cas d'erreur :

- **Albert ne répond pas** (réseau, délai, clé refusée en 401 ou 403, modèle ou adresse inconnus en
  404, quota en 429, erreur 5xx) : le passage s'arrête, et plus aucun vecteur n'est demandé, ni par
  le rattrapage ni à l'écriture, pendant une minute, puis deux, quatre, huit… à chaque panne qui
  suit sans lot réussi, une heure au plus. Le passage suivant reprend au même endroit avec un lot
  deux fois plus petit, et un texte seul qui échoue encore est sauté jusqu'au tour suivant de la
  table : un lot qui fait toujours échouer Albert ne bloque pas les autres. Les vecteurs déjà
  calculés restent, et **les recherches ne sont pas suspendues** : elles retrouvent par le sens les
  mémoires qui ont déjà leur vecteur.
- **Albert refuse la requête** (400, 413, 422) : un texte du lot peut en être la cause. Chaque texte
  est alors essayé seul, huit au plus par passage ; celui qu'il refuse est sauté jusqu'au tour
  suivant de la table, les autres reçoivent leur vecteur. Quand trois textes différents sont
  refusés seuls de suite, c'est le modèle ou la requête qui est en cause, pas un texte (Albert
  répond 422 à un modèle qui n'est pas un modèle d'embeddings) : c'est traité comme une panne, pause
  comprise.
- **Une recherche échoue** : elle se fait par mots. Les recherches ont leur propre pause, d'une
  minute, qui ne s'allonge pas. Elle ne s'ouvre que sur une erreur qui vaut pour tout appel : réseau,
  délai, clé refusée (401, 403), quota (429). Une autre erreur (5xx, 404, refus) ne vaut que pour
  cette recherche, et la suivante essaie de nouveau. Une panne du rattrapage ou de l'écriture ne
  coupe jamais les recherches, et une recherche qui échoue ne suspend pas le calcul des vecteurs.
- **Changement de modèle** : chaque vecteur porte le nom du modèle qui l'a calculé. Le rappel par
  sens ne compare que des vecteurs du modèle configuré, et le rattrapage recalcule les autres.

**Le journal.** Chaque ligne est de type `memoire-rappel-par-sens` :

- au démarrage, `"etat":"ouvert"` avec le modèle, ou `"etat":"ferme"` avec la cause
  (`OPENAI_API_KEY n'est pas posée.`, `MEMOIRE_RAPPEL_PAR_SENS=coupe.`…) ;
- `"etat":"indisponible"` à chaque panne, avec l'opération (`ecriture`, `rappel`, `rattrapage`),
  le statut HTTP (`statut`, null sans réponse), la cause et la durée de la pause (`pauseSecondes`) ;
  une seule ligne par pause. Pour une recherche (`rappel`), `pauseSecondes` vaut 60 quand l'erreur
  ouvre la pause des recherches, et 0 quand elle ne vaut que pour cette recherche ; dans ce cas, une
  ligne par minute au plus ;
- `"etat":"rattrapage"` après un passage qui a calculé ou sauté des vecteurs, avec leur nombre, la
  cause du dernier refus et son statut (`dernierRefus`), et ce qui a arrêté le passage (`arret`).

Pour compter les mémoires qui attendent leur vecteur :

```sql
SELECT count(*) FROM personal_memories
WHERE deleted_at IS NULL AND enabled AND content <> ''
  AND (embedding IS NULL OR embedding_model IS DISTINCT FROM 'openweight-embeddings');
```

**Le couper.** `MEMOIRE_RAPPEL_PAR_SENS=coupe`, puis redémarrer : plus rien ne part, et la mémoire se
rappelle par mots. Les vecteurs déjà calculés restent en base ; pour les effacer :
`UPDATE personal_memories SET embedding = NULL, embedding_model = NULL;`.

**Revenir à une version d'avant 0105.** Il n'y a pas de migration descendante : les deux colonnes
restent, et une version d'avant 0105 ne remet pas le vecteur à NULL quand une mémoire est oubliée ou
que son texte change. Après un retour arrière, en remontant de version, passez le même `UPDATE`
avant de redémarrer : le rattrapage recalcule alors tous les vecteurs, et une mémoire oubliée pendant
le retour arrière ne garde pas celui de son ancien texte.

## Brancher Mistral en direct

**Disponible.** L'API de Mistral se branche comme Albert, par son adresse européenne, la seule
qu'Escouade sait servie dans l'Union européenne (`api.mistral.ai` est de lieu inconnu, voir
[Garder les modèles dans l'Union européenne](#garder-les-modèles-dans-lunion-européenne)) :

```bash
OPENAI_BASE_URL=https://api.eu.mistral.ai/v1
OPENAI_API_KEY=<votre clé Mistral>
BOT_PROVIDER=openai
BOT_MODEL=mistral-large-4-0
```

Les modèles de Mistral qui raisonnent (`mistral-large-4-0` raisonne toujours) ne répondent pas tout
à fait comme OpenAI : leur réponse arrive en blocs, le raisonnement d'abord, puis le texte. Le serveur
d'Escouade ramène ces réponses à la forme d'OpenAI dès leur arrivée, pour les collègues IA intégrés
comme pour les titres des conversations, le résumé vocal, le routage, la relecture des actions et le
choix des outils. Les appels d'outil se font comme avec n'importe quel modèle.

**Le raisonnement s'affiche** dans les conversations des collègues IA intégrés (#109), replié en une
ligne, même pendant qu'il arrive (#838) : « Réflexion… », puis « Raisonnement », que la personne
déroule si elle veut. Le serveur l'envoie dès qu'il arrive : ouvert, il grandit sous ses yeux. En
flux, le serveur met le texte des blocs `thinking` dans le champ `reasoning_content` de chaque
morceau, le champ qu'utilisent DeepSeek et vLLM, et le rend au collègue IA comme son raisonnement.
Les titres, le résumé vocal, le routage et les autres appels directs ne le lisent jamais. Ce qui en
découle :

- `mistral-large-4-0` et `zai-glm-5-4` envoient leur raisonnement sans réglage. `mistral-medium-3-5`,
  `mistral-small-2603` et `deepseek-v4-1-flash-1017` n'en envoient que si la requête porte un
  `reasoning_effort` (relevé du 2026-12-04) ;
- un autre hôte compatible OpenAI qui envoie lui-même `reasoning_content` (vLLM, DeepSeek) voit aussi
  son raisonnement affiché. Le champ `reasoning` d'OpenRouter n'est pas lu ;
- le raisonnement est enregistré avec la conversation, dans la base, comme la réponse. Il n'est pas
  renvoyé au modèle aux tours suivants ;
- il s'affiche morceau par morceau, dès que le fournisseur l'envoie, et non d'un bloc avec la
  réponse. Le serveur le lit au fil du flux, avant la bibliothèque qui appelle le modèle : celle-ci
  retient tout ce qui précède le premier mot de la réponse ou le premier appel d'outil (relevé du
  2026-12-06) ;
- une erreur que le fournisseur envoie dans le flux avant tout raisonnement suit le même chemin
  qu'avant : la bibliothèque la réessaie quand elle s'y prête (un 429, un 5xx). Arrivée après un
  raisonnement déjà affiché, elle termine le tour en erreur, sans nouvel essai ;
- ce qui précède l'erreur reste à l'écran, même quand le fournisseur envoie ses derniers morceaux et
  son erreur d'un seul bloc (#322) : tout le raisonnement et tout le texte reçus, puis la phrase
  qui dit l'erreur. Avant, ces derniers morceaux se perdaient en chemin.

Seules les réponses de `/chat/completions` à l'adresse de `OPENAI_BASE_URL` sont touchées, dans le
processus du serveur. Une réponse au format d'OpenAI (OpenAI, OpenRouter, Albert) passe telle quelle.

**Pas encore couverts** : les agents externes qui appellent le modèle eux-mêmes (`agent-bot`,
`agent-harness`, `agent-langgraph` dans `docker-compose.yml`). Ne les branchez pas sur un modèle de
Mistral qui raisonne.

**Le raisonnement n'est pas renvoyé au modèle** (décision de la PR 276, gardée par #322, puis par
l'essai réel de #1847). La page « reasoning » de Mistral recommande de renvoyer le bloc `thinking`
dans l'historique d'une conversation à plusieurs tours. Escouade ne le fait pas, ni d'un tour à
l'autre, ni après un appel d'outil. Mesuré le 2026-12-06 contre un faux fournisseur, sans appel à
Mistral, sur `zai-glm-5-4`, qui raisonne avant presque chaque appel d'outil :

- la requête qui suit l'appel d'outil porte la question, l'appel (`content: null`, `tool_calls`
  inchangé) et son résultat, bien formés ;
- elle ne porte rien du raisonnement : ni son texte, ni bloc `thinking`, ni `reasoning_content`. La
  bibliothèque qui appelle le modèle (`@ai-sdk/openai` 3.0.99) laisse de côté le raisonnement quand
  elle écrit une requête de Chat Completions, même entre deux étapes d'un même tour (relu dans son
  code).

Aucun bloc `thinking` relevé ne porte la signature que la documentation leur associe : ni le morceau
enregistré en production, ni les 72 réponses de l'essai qui suit où GLM 5.4 a raisonné.

**L'essai réel du 2026-12-22 (#1847) ne montre pas de gain à le renvoyer.** Quatorze demandes
inventées sur un agenda fictif ont été jouées avec `zai-glm-5-4`, chacune deux fois à partir du même
premier appel : une fois comme aujourd'hui, une fois en renvoyant au modèle ses blocs `thinking` d'un
appel d'outil à l'autre. La règle était écrite avant. Pour livrer, il fallait que la suite du tour
dure au moins 20 % de moins, avec un écart que le hasard explique mal (p ≤ 0,10). Il fallait aussi
aucune faute grave de plus, au plus une bonne réponse de moins, aucun ajout en trop dans l'agenda, et
15 % de coût en plus au maximum.

| Sur les 14 paires | Sans (aujourd'hui) | En le renvoyant |
| --- | --- | --- |
| Durée de la suite du tour | référence | +1,1 % en moyenne : le hasard suffit à l'expliquer (p = 0,52) |
| Bonnes réponses | 12 | 13 |
| Réponses avec une faute grave | 1 | 1 |
| Ajouts en trop dans l'agenda | 0 | 1 |
| Étapes répétées | 0 | 2 |
| Coût au tarif plein | 2,15 $ | 2,23 $ (+4 %) |
| Coût avec la remise de cache | 0,84 $ | 1,02 $ (+22 %) |

- **Le gain n'est pas montré, ce qui ne veut pas dire « sans effet ».** D'une paire à l'autre, la
  durée varie beaucoup. Chaque demande n'a été jouée qu'une fois de chaque côté : un gain doit alors
  atteindre environ 40 % pour être vu huit fois sur dix (calculé avant l'essai). Un gain plus petit a
  pu passer inaperçu.
- **Aucune différence de qualité ne se voit.** Les réponses ont été notées par des agents IA, pas par
  des agents publics, sans qu'ils sachent que deux réglages étaient comparés. Pour chacun des deux
  premiers lecteurs, les deux côtés sont à égalité ; l'écart de 12 à 13 vient du troisième, qui
  départage.
- **L'ajout en trop fait échouer la règle sur ce point aussi, mais ne prouve rien.** La personne
  demandait de bloquer deux heures, et un rendez-vous s'y trouvait déjà. En renvoyant le
  raisonnement, GLM 5.4 a demandé l'accord par une carte, le script de l'essai, qui accepte toutes les
  cartes, a dit oui, et le bloc a été inscrit : les lecteurs le jugent juste. Sans le raisonnement, il
  a posé la question et n'a rien inscrit. C'est arrivé une fois, sur une demande.
- **Les deux étapes répétées ne se mettent pas au compte du renvoi.** Elles suivent une carte de
  validation, à un moment où rien n'était renvoyé : une carte termine l'exécution, et l'essai ne
  renvoyait le raisonnement qu'à l'intérieur d'une même exécution.
- **Ce que l'essai ne couvre pas** : les courriels, les autres modèles, un tour à vingt outils, une
  demande où le collègue IA en consulte un autre, et le renvoi après une carte. Il a été fait un seul
  jour, et huit demandes sur quatorze sont écrites exprès pour demander plusieurs étapes.

La décision est donc gardée. La question se rouvre si GLM 5.4 répète ses étapes ou les contredit
après un appel d'outil sur des demandes réelles, si Mistral refuse un historique sans ces blocs, ou
si un essai plus grand se justifie : il faut environ 45 paires pour distinguer du hasard, huit fois
sur dix, un gain de 20 %.

## Régler la dictée

**Disponible.** Le micro du composeur dicte de deux façons.

- **Par le serveur**, avec les quatre variables `TRANSCRIPTION_*` (Albert dans le profil souverain,
  voir la [configuration](../configuration.md#dictée--albert)). Le composeur enregistre, le serveur
  transcrit. Posées, elles l'emportent toujours.
- **Par le navigateur**, sans `TRANSCRIPTION_*` : la reconnaissance vocale du navigateur (Web Speech
  API) écrit les mots dans la zone de saisie pendant que la personne parle. **Coupée par défaut** : le
  profil souverain écrit `OPENBOT_BROWSER_DICTATION=false`, et le composeur n'affiche aucun micro.

Pour ouvrir la dictée du navigateur, remplacez dans `.env` la ligne `OPENBOT_BROWSER_DICTATION=false`
reprise du profil souverain par celle-ci, sans garder les deux :

```bash
OPENBOT_BROWSER_DICTATION=true
```

Elle ne reconnaît alors la parole que sur l'appareil de la personne. Le micro n'apparaît que dans un
navigateur qui le permet pour sa langue. Escouade le vérifie auprès du navigateur lui-même, pas par
son nom : aujourd'hui, cela revient à Chrome de bureau 139 ou plus, sous Windows, macOS ou Linux,
et à Firefox de bureau 160 ou plus, d'après les notes de version de Firefox. Safari n'a pas de
micro, ni Edge, dont le modèle local est encore en préversion. Au premier clic, le navigateur
télécharge la reconnaissance de la langue auprès de son éditeur, ce qui peut prendre un moment ; la
voix, elle, ne quitte pas l'appareil. Seules `true` et `false` sont admises : toute autre valeur
refuse le démarrage. Ce qui sort, et ce que
le déploiement ne peut pas vérifier : [guide du RSSI](rssi.md).

La dictée n'est ni la transcription d'une réunion, ni la voix en direct. Pour une réunion, Escouade
lit une transcription faite ailleurs, par Visio ou Transcripts
([guide des agents](agents.md#joindre-une-transcription-de-réunion)). La voix en direct n'est pas
retenue (#206). La dictée par le serveur reste
([spec 09](../produit/09-retirer-le-non-retenu.md)).

### Le trajet de l'audio

Avec les quatre variables `TRANSCRIPTION_*`, la voix va du micro au texte en six étapes (#1064).

1. **Le micro.** Au premier clic sur le micro, le navigateur demande l'accès à la personne. Si elle
   refuse, le composeur le dit, et rien n'est enregistré.
2. **L'onglet.** L'enregistrement reste en mémoire dans l'onglet de la personne : deux minutes et
   10 Mio au plus. Le navigateur prend le premier format qu'il sait enregistrer, dans cet ordre :
   `audio/webm` (Opus), puis `audio/mp4`, puis `audio/webm` sans précision.
3. **Le serveur d'Escouade.** À l'arrêt, l'onglet envoie l'enregistrement au serveur
   (`/api/audio/transcriptions`), avec la session de la personne. Le serveur le garde en mémoire le
   temps de l'appel. Il ne l'écrit ni en base, ni sur disque, ni au registre d'audit.
4. **Le fournisseur.** Le serveur envoie l'enregistrement et le nom du modèle, rien d'autre, à
   l'adresse `TRANSCRIPTION_BASE_URL` suivie de `/audio/transcriptions`, avec la clé de la dictée.
   Il n'envoie ni la langue, ni le nom de la personne, ni la conversation : le fournisseur devine la
   langue. Il ne suit aucune redirection, et attend la réponse 60 secondes au plus. Ce que le
   fournisseur garde de l'audio dépend de son contrat, pas d'Escouade.
5. **Le texte.** Le serveur rend le texte au navigateur sans le garder (`Cache-Control: no-store`).
   L'onglet oublie alors l'enregistrement. Après un échec, il le garde pour **Réessayer**, qui le
   renvoie au même serveur. Il l'oublie à l'annulation, ou au prochain enregistrement.
6. **La zone de saisie.** Deux boutons arrêtent l'enregistrement :
   - **Arrêter et transcrire** (infobulle « Arrêter et ajouter au brouillon ») : le texte s'ajoute à
     la zone de saisie. La personne le relit, le corrige, puis l'envoie elle-même ;
   - **Transcrire et envoyer** : le message part dès que le texte arrive, sans que la personne l'ait
     relu.

   Dans les deux cas, le collègue IA reçoit un message, et y répond comme à un message tapé, avec
   les mêmes validations. Avec **Transcrire et envoyer**, il agit donc sur un texte que personne n'a
   relu.

Les étapes 3 et 5 sont lues dans le code : la route de la dictée ne reçoit ni base ni stockage
(`server/src/dictation/routes.ts`).

**Aucun basculement silencieux.** Escouade ne passe jamais d'un service de dictée à un autre sans
le dire.

- **Sans `TRANSCRIPTION_*`**, la dictée par le serveur est coupée. La clé et l'adresse des modèles
  ne l'ouvrent pas. Le profil souverain coupe aussi la dictée du navigateur : le composeur n'a pas de
  micro.
- **Avec `TRANSCRIPTION_*`**, l'audio ne part qu'à `TRANSCRIPTION_BASE_URL`. Une panne, un refus ou
  un délai dépassé affichent une erreur et **Réessayer**. Ni le navigateur ni une autre adresse ne
  prennent le relais.
- **Avec `MODELES_EN_UE=exige`** (profil souverain), une `TRANSCRIPTION_BASE_URL` servie hors de
  l'Union européenne, ou dont Escouade ne connaît pas le lieu, refuse le démarrage. L'adresse
  européenne de Mistral (`api.eu.mistral.ai`) passe. Son adresse mondiale (`api.mistral.ai`) est de
  lieu inconnu : elle est refusée.
- **La dictée du navigateur**, si vous l'ouvrez, reste sur l'appareil (plus haut).

Vérifié par `server/tests/dictation-provider.test.ts` (la clé des modèles n'ouvre pas la dictée ;
seuls l'enregistrement et le modèle partent, sans redirection), `server/tests/dictation-routes.test.ts`
(sans fournisseur, la route répond 503), `app/tests/dictee-navigateur.test.tsx` (un fournisseur de
transcription l'emporte toujours sur le navigateur), `app/tests/dictation-session.test.ts`
(**Réessayer** renvoie le même enregistrement, sans rouvrir le micro) et
`server/tests/lieu-des-modeles.test.ts`. Qu'une erreur ne lance jamais la reconnaissance du
navigateur est lu dans le code : le mode de la dictée dépend de ce qu'annonce le serveur et de ce
que sait l'appareil, jamais d'une erreur (`app/src/lib/dictation/mode.ts`).

**Hors d'Escouade.** Le micro du clavier d'un téléphone, ou la dictée du système, écrit dans la zone
de saisie comme un clavier. Escouade ne le voit pas : cette voix suit les réglages de l'appareil.

### Voxtral

Voxtral est le modèle de transcription de Mistral. Voici ce qu'en disent les documentations
publiques, lues le 16 décembre 2026 (#1064), et ce qu'en a montré un essai du 4 décembre 2026.
Aucun de ces services n'a été rappelé pour écrire cette page.

- **Albert ne sert pas Voxtral.** Sa page
  [Modèles disponibles](https://guides.ia.numerique.gouv.fr/albert-api/modeles/available-models)
  ne liste qu'un modèle de transcription : `whisper-large-v3`, alias `openai/whisper-large-v3` et
  `openweight-audio`. C'est un modèle à poids ouverts. Le préfixe `openai/` est le nom de son dépôt
  d'origine, pas une adresse : Escouade n'envoie l'audio qu'à l'adresse d'Albert. La page ne dit pas
  où Albert héberge ses modèles. La dictée par Albert passe donc par Whisper.
- **Une limite à vérifier chez Albert.** Sa
  [référence de la transcription](https://guides.ia.numerique.gouv.fr/albert-api/api-reference/liste-des-endpoint/audio)
  annonce des fichiers mp3 ou wav. Or le navigateur enregistre en webm ou en mp4 (étape 2). Personne
  ne l'a encore essayé avec un jeton Albert.
- **Mistral sert Voxtral** par `POST /v1/audio/transcriptions`, sous la forme qu'attend l'adaptateur
  `openai-compatible` d'Escouade. Son
  [guide de transcription](https://docs.mistral.ai/studio/audio/speech-to-text/transcribe-files)
  envoie le fichier et le modèle en formulaire (`multipart/form-data`). Sa
  [référence](https://docs.mistral.ai/api/endpoint/audio/transcriptions) demande la clé en
  `Authorization: Bearer` et rend le texte dans le champ `text` de la réponse. Les noms de modèle
  diffèrent d'une page à l'autre : `voxtral-mini-transcribe-3` et `voxtral-small-transcribe-3` dans
  le guide, `voxtral-mini-latest` et `voxtral-mini-2507` dans la référence.
- **L'adresse européenne de Mistral** (`https://api.eu.mistral.ai/v1`) traite les requêtes dans des
  centres de données de pays de l'UE et de l'AELE, d'après Mistral
  ([inférence régionale](https://docs.mistral.ai/inference/regional-inference)). L'AELE compte la
  Suisse, la Norvège, l'Islande et le Liechtenstein. Escouade range cette adresse dans l'Union
  européenne, et `MODELES_EN_UE=exige` l'admet. La décision du 7 décembre 2026 (#589) dit « jamais
  servi hors d'Europe » ; le nom de la variable dit « Union européenne ». La page de Mistral dit
  aussi que les modèles servis varient selon la région, et qu'une adresse régionale ne sert que les
  modèles hébergés dans sa région, sans dire si la transcription y est servie.
  L'API Files n'y est pas, mais Escouade ne s'en sert pas : l'enregistrement part dans la requête
  elle-même. Les données du compte (clés, facturation) peuvent être traitées ailleurs. La
  conservation nulle des requêtes se règle à part, auprès de Mistral. Cette adresse coûte 1,1 fois
  le prix courant.
- **Essayé le 4 décembre 2026**, hors de ce dépôt, avec l'adaptateur du produit (v0.2.2) et une clé
  Mistral : `voxtral-mini-transcribe-3`, à `https://api.eu.mistral.ai/v1`, a rendu le bon
  texte pour un enregistrement de 9 secondes fait par Chromium (`audio/webm;codecs=opus` et
  `audio/mp4;codecs=opus`) et pour un wav, en 0,9 à 5,3 secondes. La réponse porte `text` et des
  champs que l'adaptateur ignore. Ni Firefox ni Safari n'ont été essayés.

Pour dicter avec Voxtral chez Mistral, à l'adresse européenne, les quatre lignes sont :

```bash
TRANSCRIPTION_PROVIDER=openai-compatible
TRANSCRIPTION_BASE_URL=https://api.eu.mistral.ai/v1
TRANSCRIPTION_API_KEY=<clé Mistral dédiée>
TRANSCRIPTION_MODEL=voxtral-mini-transcribe-3
```

Le nom du modèle est celui de l'essai du 4 décembre 2026. Ce qui manque avant de les poser :

1. **La décision.** L'enregistrement de la voix part alors chez Mistral. Décidez-le avec le RSSI,
   comme pour l'OCR des PDF scannés ([guide du RSSI](rssi.md)).
2. **Une clé Mistral dédiée**, révocable à part.
3. **Le nom du modèle, à revérifier.** Avec cette clé, lisez la liste
   `https://api.eu.mistral.ai/v1/models` : `voxtral-mini-transcribe-3` doit y être encore. La liste
   d'une région peut changer.
4. **Un essai dans Firefox et Safari.** Leurs enregistrements n'ont pas été essayés, et la page
   [Audio formats](https://docs.mistral.ai/studio/audio/specs-and-limits/audio-formats) de Mistral
   laisse vide la case des formats de la transcription d'un fichier.

Voxtral existe aussi en poids ouverts, par exemple
[Voxtral Mini 3B](https://huggingface.co/mistralai/Voxtral-Mini-3B-2507), sous licence Apache 2.0.
Un service que vous hébergez, au même protocole, passerait par le même adaptateur. Avec
`MODELES_EN_UE=exige`, son adresse doit être déclarée dans `MODELES_HOTES_UE`. Ce n'est pas essayé
non plus.

## Vérifier l'isolement de la lecture des documents

**Disponible, sans réglage** (#609). Sous Linux, le processus qui lit un PDF, un document Word ou
OpenDocument ou un classeur joint s'isole lui-même par le noyau, avant de lire : ni réseau, ni
programme lancé, ni lecture des fichiers et de l'environnement du serveur, ni écriture. Il le fait
sans droit ajouté au conteneur, ni `CAP_SYS_ADMIN`, ni `--privileged`, ni profil seccomp relâché.
Le détail est dans le [guide du RSSI](rssi.md#les-pdf-joints), « Isolé par le noyau ».

**Un changement de comportement pour l'exploitant.** Il faut un noyau Linux 5.13 ou plus récent,
avec Landlock actif (`cat /sys/kernel/security/lsm` sur l'hôte doit nommer `landlock`), et un
runtime de conteneurs qui laisse passer les appels `landlock_*`. Sinon, le processus s'arrête sans
avoir rien lu, et **aucun document joint ne se lit plus** sur l'instance : la personne lit « ce
déploiement ne peut pas lire les documents joints pour l'instant. Prévenez un administrateur. », et
le serveur écrit à son journal une ligne `document-reader-unconfined` qui nomme Landlock et la
vérification ci-dessous. Aucune variable ne fait lire sans isolement. Perdent ainsi la lecture :

- RHEL 8 et ses dérivés (noyau 4.18) ; Debian 11 (noyau 5.10) ; tout noyau antérieur à 5.13 ;
- un noyau récent dont la liste `lsm=` n'active pas Landlock ;
- un profil seccomp de conteneur plus ancien que Landlock, qui ne connaît pas `landlock_*` et le
  refuse (versions anciennes de Docker, de containerd ou de Podman, ou un profil sur mesure) ;
- Docker Desktop, sous macOS ou Windows : c'est le noyau de sa machine virtuelle qui décide, à
  vérifier par la commande ci-dessous ;
- une architecture autre que x86-64 (amd64) et arm64 : le filtre seccomp n'est écrit que pour
  elles, celles des images livrées ;
- un profil seccomp qui refuserait `capset`, par lequel le processus retire ses capacités.

**Un serveur lancé en root.** Les images ne tournent pas en root, et c'est ce qu'il faut garder.
Si le serveur tourne en root quand même, le processus qui lit retire toutes ses capacités avant de
lire, et `no_new_privs` l'empêche de les reprendre ; s'il en garde une, sur un seul de ses fils
d'exécution, il ne lit pas, comme sans Landlock.

Sur un noyau où Landlock est plus ancien que sa version 3 (Linux 6.2) ou 6 (Linux 6.12), le filtre
seccomp ferme lui-même ce que Landlock ne couvre pas encore : tronquer un fichier, désigner le
serveur pour recevoir des signaux. La CI le vérifie avant chaque fusion, dans les deux images, sur le
noyau des machines de GitHub. Pour savoir où en est votre instance, lancez la vérification dans le
conteneur, sous l'utilisateur du serveur :

```bash
# Image tout-en-un
docker exec -u apiuser -w /app/server <conteneur> bun scripts/verifier-lecture-isolee.ts
# Composition
docker compose exec -w /app/server server bun scripts/verifier-lecture-isolee.ts
```

Elle essaie chaque voie depuis le processus qui lit (connexion, programme, environnement du
serveur, écriture, troncature, signaux), puis chaque règle du filtre seccomp, lit un PDF de 20
pages et un document Word, et dit, voie par voie, ce qui est fermé. Elle observe aussi les deux
vrais processus de lecture, fil par fil : chacun doit avoir le filtre, `no_new_privs` et aucune
capacité. Une règle que le profil seccomp
du conteneur refuse déjà (celui de Docker refuse par exemple `keyctl`, `bpf` ou `unshare`) est
dite « comme hors de l'enfant » : elle est refusée, mais l'essai ne dit pas par quel filtre. Elle
sort en erreur si une voie est ouverte ou si une lecture échoue ; sans isolement possible, elle
donne le noyau et les modules de sécurité de l'hôte.

## Lire les PDF scannés (OCR)

**Disponible, coupé par défaut.** Un PDF qui ne contient que des images (un document scanné) est
refusé, avec une phrase qui le dit. Pour qu'il soit lu, posez dans `.env` les quatre variables de
l'OCR de Mistral, ensemble :

```bash
OCR_PROVIDER=mistral
OCR_BASE_URL=https://api.eu.mistral.ai/v1
OCR_MODEL=mistral-ocr-4-1
OCR_API_KEY=<une clé dédiée>
```

**Le document entier part alors chez Mistral**, à l'adresse écrite (`https://api.eu.mistral.ai/v1/ocr`
ici), pour chaque PDF joint de 300 pages au plus dont aucune page n'a de texte. Un PDF qui a du texte,
même sur une seule page, est toujours lu sur le serveur et ne part pas. Un PDF de plus de 300 pages
ne part pas non plus : le serveur n'en lit que les 300 premières, et ne peut pas savoir si la suite a
du texte. De même pour un PDF scanné dont une page ne se lit pas. La personne qui le joint lit
pourquoi il n'est pas confié à l'OCR, et quoi faire : le découper, ou l'enregistrer à nouveau en
PDF. Décidez-le avec votre RSSI : ce qui part, quand
il repart, et ce que la documentation de Mistral ne dit pas sont dans le [guide du RSSI](rssi.md#les-pdf-joints).

- Une clé à part : `OPENAI_API_KEY` n'est jamais reprise.
- **Pour arrêter l'OCR, retirez les quatre variables et redémarrez.** C'est le seul moyen d'arrêter
  le flux avant tout envoi. Révoquer la clé ne suffit pas tout à fait : le refus (401) revient
  après l'envoi du document. Le serveur s'arrête alors de lui-même jusqu'à son redémarrage (journal :
  `pdf-ocr-stopped`), mais il a déjà envoyé un document, ou deux s'ils partaient ensemble, et en
  enverra un de plus à chaque redémarrage.
- **Une personne vous dit que « la lecture du texte dans les images (OCR) est arrêtée sur ce
  serveur »** : le service a refusé la clé (401 ou 403), et le journal porte `pdf-ocr-stopped`.
  Remplacez `OCR_API_KEY` et redémarrez, ou retirez les quatre variables. Jusque-là, chaque PDF
  scanné joint est refusé avec cette phrase, et rien ne part.
- Un échec de l'OCR (erreur du service, délai, file pleine) n'est pas gardé : chaque tour suivant
  qui relit ce PDF le renvoie à l'OCR, huit PDF au plus par tour.
- Les quatre ensemble, ou aucune : une partie seulement empêche le démarrage, en nommant ce qui
  manque. L'adresse doit être en HTTPS.
- L'envoi d'un PDF dure alors un peu plus : la tuile du fichier dit « Envoi et lecture… ». L'OCR
  traite les 30 premières pages et rend 120 000 caractères au plus, en une minute au plus. Une
  page a été lue en 0,6 seconde contre le vrai service (le 6 décembre 2026) ; trente pages, et un PDF
  de 8 Mo, n'ont pas été essayés. Mistral documente 50 Mo et 1 000 pages au plus par document. Un
  appel qui dépasse la minute est coupé, et le journal le dit (`pdf-ocr-failed`, cause `timeout`).
- Le texte lu n'est pas écrit en base. Après un redémarrage du serveur, le premier tour qui relit un
  PDF scanné le renvoie à l'OCR.
- Le connecteur Microsoft 365 ne passe pas par l'OCR.

Variables : [configuration](../configuration.md#ocr-des-pdf-scannés--mistral).

## Brancher ProConnect

**Disponible en test** : connexion, déconnexion et registre ; bouton officiel et essai en
intégration à venir ([#4](https://github.com/wevalue-consulting/escouade/issues/4)). La page de
connexion d'Escouade porte le bouton **S'identifier avec ProConnect**. Le parcours de connexion :

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/proconnect-sombre.svg">
  <img src="../assets/proconnect-clair.svg" alt="Connexion par ProConnect : PKCE, nonce, vérification de l'id_token et du UserInfo signé." width="100%">
</picture>

1. Déclarez Escouade comme Fournisseur de Services sur
   [partenaires.proconnect.gouv.fr](https://partenaires.proconnect.gouv.fr) : l'intégration d'abord,
   puis la production, qui passe par DataPass (plus bas). En intégration sur Internet, tout se fait
   dans l'espace partenaires : « Créer une application » donne tout de suite un `client_id` et un
   `client_secret`, et la page de l'application règle les points 2 et 3. Sur le RIE, l'intégration
   passe aussi par formulaire.
2. Déclarez les deux adresses de retour. ProConnect les compare au caractère près, barre finale
   comprise :
   - après la connexion : `<BETTER_AUTH_URL>/api/auth/callback/proconnect` ;
   - après la déconnexion : `<adresse de l'application>/sign`. L'adresse de l'application est
     `OPENBOT_APP_URL`, à défaut la première de `TRUSTED_ORIGINS`, à défaut `OPENBOT_PUBLIC_URL`, à
     défaut `BETTER_AUTH_URL`, sans barre finale. Exemple : `https://escouade.ministere.fr/sign`.
3. Choisissez les algorithmes de signature : `ES256` ou `RS256`, pour l'id_token comme pour le
   UserInfo. Sans algorithme pour le UserInfo, ProConnect le rend en JSON au lieu d'un JWT signé ;
   Escouade l'accepte, mais un UserInfo signé vaut mieux. Jamais `HS256` : Escouade vérifie les
   signatures avec les clés publiques que ProConnect publie (`jwks_uri` de sa découverte), et une
   signature `HS256` ne s'y vérifie pas. La connexion échouerait.
4. Dans `.env` :

```bash
OPENBOT_SINGLE_USER=false
PROCONNECT_CLIENT_ID=<identifiant client>
PROCONNECT_CLIENT_SECRET=<secret>
PROCONNECT_DOMAIN=fca.integ01.dev-agentconnect.fr   # intégration ; auth.agentconnect.gouv.fr en production
BETTER_AUTH_URL=<adresse publique du serveur>
BETTER_AUTH_SECRET=<32 caractères au moins : openssl rand -base64 32>
INITIAL_ADMIN_EMAILS=<vos adresses d'administrateur>
SIGNIN_ALLOWED_EMAIL_DOMAINS=<domaines de votre organisation, séparés par des virgules>
```

Sur l'image tout-en-un, si `OPENBOT_SERVICES` nomme des services, configurez le superviseur
(`COMPUTER_SUPERVISOR_URL`) ou retirez `AGENT_COMPUTER_URL` pour démarrer sans ordinateur.
Avec `OPENBOT_SERVICES=instance`, l'exploitant peut encore accepter le partage du poste entre
plusieurs personnes par `OPENBOT_SHARED_COMPUTER=true`. Voir
[Ordinateur des collègues IA](#ordinateur-des-collègues-ia).

Domaines ProConnect : `fca.integ01.dev-agentconnect.fr` (intégration, Internet),
`fca.integ02.agentconnect.rie.gouv.fr` (intégration, RIE), `auth.agentconnect.gouv.fr` (production,
Internet), `auth.agentconnect.rie.gouv.fr` (production, RIE).

Options : `PROCONNECT_SCOPES` (par défaut `openid,email,given_name,usual_name,uid,siret,idp_id`) et
`PROCONNECT_ACR_VALUES` pour exiger un niveau d'authentification. Les scopes d'un client ne se
règlent pas dans l'espace partenaires : si ProConnect en refuse un, demandez-le à son support
(adresse sur la page « Créer et modifier un client OIDC » de l'espace partenaires).

**Essai en intégration.** Sur la page de ProConnect, n'importe quelle adresse du domaine
`test.proconnect.gouv.fr` mène au fournisseur d'identité de test de ProConnect. Il laisse choisir
l'adresse, le SIRET et le niveau d'authentification (ACR) qu'il renverra. Un premier essai vérifie :

- la connexion revient sur Escouade, et la personne est connectée ;
- la ligne `session.signed_in` du registre porte le `siret` choisi et l'`idp_id` du fournisseur de
  test ;
- une déconnexion faite plusieurs minutes après la connexion, avec un id_token expiré, ramène sur la
  page de connexion d'Escouade sans page d'erreur de ProConnect ;
- une nouvelle connexion repasse par la page de ProConnect : sa session a bien été fermée ;
- le UserInfo reçu a la forme attendue : un JWT signé, ou du JSON sans algorithme (point 3).

**Déconnexion.** Se déconnecter d'Escouade ferme aussi la session ProConnect de l'agent. La session
d'Escouade est fermée d'abord ; le navigateur part ensuite vers ProConnect, avec l'id_token de la
connexion (`id_token_hint`), l'adresse de retour du point 2 et un `state` tiré au hasard à chaque
déconnexion, et ProConnect le ramène sur la page de connexion d'Escouade. Cette adresse de retour
vient de la configuration seule : celle qu'enverrait le navigateur est ignorée. L'id_token est gardé
pour cela dans la base, chiffré, dans le compte ProConnect de l'agent (table `accounts`, mis à jour à
chaque connexion) ; il n'est écrit ni dans les journaux ni au registre, et ne passe par le
navigateur que dans l'adresse de déconnexion (voir le
[guide du RSSI](rssi.md#les-jetons-de-connexion-et-la-déconnexion)). Il part même expiré : la
déconnexion OIDC recommande au fournisseur de l'accepter passé son terme, tant que la session y est
en cours ou récente. Sans id_token lisible (colonne vide, ou chiffré par un ancien
`BETTER_AUTH_SECRET`), le navigateur part quand même, sans `id_token_hint` : ProConnect reconnaît
alors Escouade à l'identifiant du client (`client_id`), envoyé à chaque déconnexion, comme sa
documentation le prévoit. L'essai en intégration doit confirmer que ProConnect accepte ces deux cas.
Le `state`
n'est pas vérifié au retour : la session d'Escouade est déjà fermée, et la page de connexion n'agit
pas. Avec Microsoft Entra, Google, Okta ou un fournisseur SSO enregistré, se déconnecter ne ferme que
la session d'Escouade, comme avant. Si la page n'a pas rejoint ProConnect au bout de dix secondes
(départ bloqué par le navigateur), l'application va à sa page de connexion : la session d'Escouade
est fermée, celle de ProConnect reste ouverte. Toute déconnexion fait aussi oublier au navigateur le
cache et le stockage local d'Escouade (`Clear-Site-Data`), sauf en mode organisation
(`OPENBOT_ORGANIZATION_AUTH_URL`), qui a sa propre déconnexion.

Seule une session ouverte par ProConnect part chez ProConnect à la déconnexion (#324). Chaque session
retient le fournisseur qui l'a ouverte (colonne `sessions.sign_in_provider`). Une personne dont le
compte est lié à la fois à ProConnect et à un autre fournisseur (Microsoft Entra, Google, Okta, ou un
fournisseur SSO enregistré : la même adresse, connue des deux), connectée par cet autre fournisseur,
ne ferme donc que sa session d'Escouade. Une session ouverte avant la migration
`0095_fournisseur_session` n'a pas de fournisseur : sa déconnexion part chez ProConnect si la
personne y a un compte, comme avant. Un détour inutile par ProConnect vaut mieux qu'une session
ProConnect laissée ouverte sur un poste partagé. Ces sessions-là disparaissent à leur déconnexion, ou
après une semaine sans usage.

La déconnexion ne suit que des adresses de l'hôte de `PROCONNECT_DOMAIN`, où ProConnect publie son
adresse de déconnexion sur Internet. Sur le RIE, ce n'est pas encore vérifié : après une première
déconnexion ProConnect, si le journal du serveur porte une ligne `provider-logout-outside-proconnect`,
la session ProConnect de l'agent n'a pas été fermée (voir le
[guide du RSSI](rssi.md#les-jetons-de-connexion-et-la-déconnexion)).

**Registre.** Chaque connexion par ProConnect est inscrite (`session.signed_in`) avec le SIRET de la
structure de l'agent (`siret`) et son fournisseur d'identité (`idp_id`), tels que ProConnect les
rend. Les scopes `siret` et `idp_id` sont demandés par défaut ; sans eux dans `PROCONNECT_SCOPES`,
la ligne ne porte que l'adresse.

**Production : la déclaration DataPass.** L'intégration se crée seule dans l'espace partenaires. La
production demande deux démarches, faites au nom de l'administration qui déploie Escouade (un
prestataire peut les déposer pour elle) :

1. L'habilitation, sur [DataPass](https://datapass.api.gouv.fr/agent-connect-fs) : la déclaration du
   Fournisseur de Services, validée par la DINUM en cinq jours ouvrés en moyenne. Préparez :
   - le responsable de traitement, qui appartient à l'organisme demandeur, et le délégué à la
     protection des données ;
   - le responsable technique, qui reçoit les accès par courriel et un code sur son téléphone
     mobile, et le RSSI ;
   - la plateforme (Internet ou RIE) et les données recueillies : les scopes de `PROCONNECT_SCOPES`,
     et leur usage dans Escouade : l'adresse identifie l'agent, son nom s'affiche, `siret` et
     `idp_id` vont au registre ; `uid` est demandé mais pas gardé.
2. Le client de production, par le
   [formulaire de création](https://www.demarches-simplifiees.fr/commencer/demande-creation-fs-fca)
   de ProConnect (Démarche-Numérique) : les deux adresses de retour du point 2, sur l'adresse de
   production, et les algorithmes du point 3. ProConnect envoie l'identifiant et le secret de
   production dans les cinq jours ouvrés ; posez-les dans `.env` avec
   `PROCONNECT_DOMAIN=auth.agentconnect.gouv.fr` (`auth.agentconnect.rie.gouv.fr` sur le RIE).

Un client d'intégration ne sert pas en production, ni l'inverse : chaque environnement a les siens.

**À venir** ([#4](https://github.com/wevalue-consulting/escouade/issues/4)) : le bouton officiel
ProConnect, qui attend une décision sur l'usage de la marque dans ce dépôt public, et l'essai de bout
en bout en intégration, qui attend un client d'intégration (« Essai en intégration », plus haut).

## Réserver l'instance à des adresses : `SIGNIN_ALLOWED_EMAILS`

**Disponible** (#633, [spec 17](../produit/17-cloisonnement-entre-services.md), question 17).
`SIGNIN_ALLOWED_EMAIL_DOMAINS` admet un domaine entier : tout agent du domaine qui se connecte
reçoit un compte, et ProConnect ne filtre ni par SIRET ni par groupe. Pour une instance qui n'ouvre
qu'à un service, posez en plus la liste des adresses admises :

```bash
SIGNIN_ALLOWED_EMAIL_DOMAINS=<domaine de votre organisation>
SIGNIN_ALLOWED_EMAILS=<adresses admises, séparées par des virgules, administrateurs compris>
```

- **Ce qu'elle fait.** Une adresse hors de la liste ne se connecte pas, même d'un domaine admis :
  aucun compte n'est créé, la personne revient à la page de connexion avec le code
  `email_address_not_admitted`, et le registre écrit `session.refused` (raison
  `email address not admitted by this deployment`). La liste est vérifiée aux quatre endroits où
  l'on vérifie les domaines : la création d'un compte, chaque nouvelle connexion d'un compte qui
  existe déjà, chaque requête qui porte un jeton Microsoft Entra (et chaque jeton qu'Escouade
  demande à Entra au nom de la personne), et chaque requête de l'extension Recorder. Les deux
  listes se cumulent : une connexion doit passer l'une et l'autre. Un compte que l'annuaire pousse
  par SCIM pour une adresse hors de la liste est refusé de même : l'annuaire reçoit un refus pour
  chacune.
- **Comment l'écrire.** Correspondance exacte, sans joker, majuscules ignorées :
  `alice+essai@ministere.fr` n'est pas `alice@ministere.fr`. Absente ou vide, la variable ne pose
  aucune liste, et tout le domaine est admis.
- **Les refus au démarrage.** Escouade refuse de démarrer, sans écrire d'adresse dans le journal
  (il donne le rang de l'entrée), quand :
  - une entrée n'est pas une adresse (un domaine va dans `SIGNIN_ALLOWED_EMAIL_DOMAINS`) ;
  - une adresse est hors des domaines de `SIGNIN_ALLOWED_EMAIL_DOMAINS` : elle ne se connecterait
    jamais ;
  - une adresse de `INITIAL_ADMIN_EMAILS` n'est pas dans la liste : cet administrateur ne pourrait
    plus se connecter ;
  - `MICROSOFT_OAUTH_TENANT_ID` vaut `common`, `organizations` ou `consumers` : l'adresse comparée
    serait celle qu'écrit l'annuaire de la personne, et n'importe qui peut en créer un ;
  - `OPENBOT_ORGANIZATION_AUTH_URL` est posée : c'est le serveur de connexion de l'organisation qui
    admet les personnes, et cette liste ne l'atteint pas. Posez-la sur ce serveur ;
  - aucun fournisseur d'identité n'est configuré (`OPENBOT_SINGLE_USER=true` par exemple) : personne
    ne se connecte, et la liste ne tiendrait rien.
- **Chaque changement demande un redémarrage**, comme pour les domaines.
- **Le démarrage le dit** (#645). Le journal du serveur écrit une ligne
  `{"type":"signin-allowed-emails",…}` : `list` dit si une liste est posée, `entries` combien
  d'adresses elle compte, doublons retirés. Jamais une adresse ni un domaine. Sans liste, la ligne
  dit que toute adresse admise par le fournisseur d'identité et `SIGNIN_ALLOWED_EMAIL_DOMAINS` se
  connecte : retirer la variable rouvre l'instance à tout le domaine, et la ligne le montre au
  redémarrage. Elle n'est écrite que là où l'instance admet elle-même les personnes (pas en mode
  organisation, ni sans fournisseur d'identité).

**Retirer une personne de l'instance : deux gestes, toujours ensemble.**

1. Retirez son adresse de `SIGNIN_ALLOWED_EMAILS`, et de `INITIAL_ADMIN_EMAILS` si elle y figure,
   puis redémarrez. Sa connexion suivante est refusée, son extension Recorder l'est dès sa requête
   suivante, et une application qui appelle Escouade avec son jeton Entra aussi.
2. Dans **Administration → Personnes**, choisissez **Retirer** sur sa ligne. Le retrait ferme ses
   sessions en cours et arrête ses tâches programmées (voir
   [Gérer les personnes](#gérer-les-personnes)).

Ce que la liste ne fait pas :

- **Elle ne ferme pas une session déjà ouverte.** Elle ne joue qu'à l'ouverture d'une session,
  comme la liste des domaines : une session ouverte avant le retrait reste ouverte après le
  redémarrage, jusqu'au second geste. C'est lui qui la ferme.
- **Elle ne vaut pas mieux que l'adresse que rend le fournisseur d'identité.** Escouade compare
  l'adresse qu'il reçoit ; un fournisseur SAML ou OIDC enregistré par un administrateur la décide.
- **Elle ne dit pas qui est de quel service.** Elle admet ou refuse une adresse ; la notion de
  service arrive avec l'issue 1 de la spec 17.

## Ce que lit une personne refusée à la connexion

**Disponible** (#469). Un refus au retour du fournisseur (ProConnect, ou un fournisseur SSO
enregistré, OIDC comme SAML) ramène la personne sur la page de connexion d'Escouade, avec un code
dans l'adresse (`/sign?error=<code>`). La page écrit la phrase de ce code, dans la langue de
l'interface :

| Code | Ce qui est refusé |
|---|---|
| `email_domain_not_admitted` | une adresse hors des domaines de `SIGNIN_ALLOWED_EMAIL_DOMAINS` |
| `email_address_not_admitted` | une adresse hors de la liste de `SIGNIN_ALLOWED_EMAILS` (#633), même d'un domaine admis |
| `access_removed` | une personne dont un administrateur a retiré l'accès |
| `sso_required` | une connexion par un autre fournisseur, quand la connexion d'organisation est exigée |
| `account_issuer_conflict` | une identité qu'un compte d'un autre émetteur tient déjà (voir plus bas) |

Les codes de la bibliothèque de connexion qu'une personne peut rencontrer ont aussi leur phrase :
adresse déjà inscrite par un autre moyen de connexion (`account_not_linked`), compte qui n'a pas pu
être créé, connexion expirée ou commencée dans un autre onglet, connexion annulée chez le
fournisseur. Un autre code donne une phrase générique. La page n'écrit jamais le texte de l'adresse
(ni `error` ni `error_description`) : n'importe qui peut fabriquer un lien vers `/sign?error=…`.

L'adresse de la page de connexion vient de la configuration (`OPENBOT_APP_URL`, à défaut la première
adresse de `TRUSTED_ORIGINS`), comme l'adresse de retour de la déconnexion ProConnect : jamais de la
requête. Avant #469, un refus de domaine ou d'accès retiré répondait 403 en JSON, et les autres
codes menaient à la page d'erreur de la bibliothèque, qui renvoie en production à `/?error=…` sans
rien en dire. Chaque refus reste inscrit au registre (`session.refused`), comme avant.

Depuis #510 :

- **Le refus quitte l'adresse une fois lu**, sans recharger la page : `error` et `error_description`
  partent, les autres paramètres restent tels qu'ils étaient écrits. La phrase reste affichée
  jusqu'à la tentative suivante. Recharger la page, ou l'ouvrir depuis un favori, ne fait plus relire
  un refus passé.
- **Une autorisation en cours n'est plus perdue.** Une personne envoyée se connecter au milieu d'une
  autorisation (le lien qui termine la connexion d'une application, avec son `flow_id`), puis
  refusée, revient sur la page de connexion avec ce `flow_id` : en se reconnectant, elle reprend
  l'autorisation. La page donne pour cela au fournisseur une adresse de refus sur sa propre origine
  (`/sign?flow_id=…`), que la bibliothèque contrôle contre les origines de confiance. Le `flow_id`
  n'est qu'une valeur : un handle vide ou trop long n'est pas envoyé, et un handle inconnu ou expiré
  mène, comme avant, à l'écran des applications connectées, qui le dit.
- **Une seule phrase quand la connexion d'organisation est exigée.** Revenue du refus
  `sso_required`, la personne lit l'alerte, qui dit aussi que ce fournisseur n'est pas admis ; le
  bandeau qui disait la même chose s'efface tant qu'elle est affichée.

## Retirer ou réenregistrer un fournisseur d'identité

**Disponible.** **Administration → Fournisseurs d'identité** liste les fournisseurs SAML ou OIDC
enregistrés, et **Retirer** en retire un, quel que soit l'administrateur qui l'a enregistré
(`DELETE /api/admin/identity-providers/<identifiant>`).

Un même administrateur enregistre au plus 10 fournisseurs (la limite du plugin SSO, posée
explicitement par Escouade). Au-delà, l'écran le dit, et propose d'en retirer un qu'il a enregistré
ou de faire ajouter le nouveau par un autre administrateur (#469).

**Ce que coupe le retrait** : la connexion par ce fournisseur, et rien d'autre (#459).

- Les comptes des personnes liés à son identifiant (table `accounts`) restent. L'écran dit combien
  sous la liste dès que le retrait a abouti (#469) ; la réponse le porte aussi
  (`linkedAccountsKept`), et la ligne du registre (`identity_provider.removed`). Le nombre est
  compté avant le retrait, qui ne touche pas aux comptes : c'est celui qui reste. Si le comptage
  échoue, rien n'est retiré. Les personnes restent, avec leurs conversations.
- Les sessions déjà ouvertes par ce fournisseur restent ouvertes, jusqu'à leur déconnexion ou une
  semaine sans usage.

**Réenregistrer sous le même identifiant.**

- **Avec le même émetteur** (après un changement de `KEY_ENCRYPTION_KEY`, par exemple) : le
  fournisseur retrouve les comptes, et chacun entre comme avant. C'est pour cela que le retrait
  les garde (voir le [guide du RSSI](rssi.md#les-jetons-de-connexion-et-la-déconnexion)).
- **Avec un autre émetteur** (un autre annuaire, ou le même à une autre adresse) : les comptes de
  l'ancien ne servent plus, et seules les personnes nouvelles entrent.
  - Une personne qui revient avec la même adresse est refusée (`account not linked`), que les
    anciens comptes soient encore là ou non. Escouade ne rattache pas un compte existant sur la
    seule parole d'un fournisseur SSO : sinon, n'importe quel fournisseur enregistré prendrait le
    compte de l'adresse qu'il affirme.
  - Une personne dont l'identité chez le nouveau fournisseur (`sub` en OIDC, `NameID` en SAML) est
    celle d'un ancien compte, sous une autre adresse, est refusée par le code
    `account_issuer_conflict`. La connexion ne crée rien, et le refus est inscrit au registre
    (`session.refused`, avec l'ancien et le nouvel émetteur). Avant #459, elle répondait 500 (avec
    SCIM), ou laissait une personne créée sans compte (sans SCIM).
- Changer l'émetteur d'un fournisseur dont des personnes ont déjà un compte n'a donc pas encore de
  chemin dans Escouade. Le nombre que donne le retrait est celui des comptes qui ne serviront plus :
  prévenez ces personnes avant.

## Décider ce qui demande une validation

**Disponible.** Dans **Administration → Validations → Actions soumises à validation**, chaque
catégorie d'action sensible (envoyer, supprimer, partager, publier, payer, paramètres de sécurité et
d'accès, mots de passe et identifiants) peut être :

- **Demander à chaque fois (par défaut)** : validation à chaque fois, sans autorisation durable. La
  carte n'offre que **Autoriser une fois** et **Refuser** ; le serveur refuse « Pour cette
  conversation » et « Toujours ici » ;
- **Les membres choisissent** : la catégorie est rouverte ; chaque agent peut aussi autoriser
  l'action pour une conversation, ou toujours ;
- **Les membres le font eux-mêmes** : le collègue IA ne le fait jamais, l'agent le fait lui-même.

Sans réglage, chaque catégorie vaut **Demander à chaque fois**. Ce défaut est lu, jamais écrit : une
catégorie que vous avez réglée garde votre réglage, et vous la rouvrez par **Les membres
choisissent**. Chaque changement est inscrit au registre (`approval.settings_changed`) : registre
en panne, rouvrir une catégorie est refusé, la fermer se fait (#909). Changer un mot de passe sur
un site reste toujours confié à l'agent, quel que soit le réglage.

Sur un site, une catégorie se reconnaît au bouton que le collègue IA presse, d'un clic ou d'une
touche : **Entrée** ou **Espace** sur un bouton, un lien ou une entrée de menu comptent comme un
clic sur lui, et ouvrent la même carte (#815). De même sur une case à cocher, un interrupteur ou
un bouton radio, comme **Rendre public** ou **Double authentification** (#826). **Ctrl+Entrée**
et **Cmd+Entrée** restent un envoi : sur un bouton, c'est le raccourci d'envoi de la page qui part.
Sur un lien, elles l'activent aussi : la carte porte alors la catégorie du lien en seconde
catégorie (un envoi et une suppression pour le lien **Supprimer**), et suit le plus strict de vos
deux réglages. **Alt+Entrée** sur un lien compte comme un clic (#828). Un lien peut se présenter
comme un bouton, et Escouade ne les distingue pas : ces trois touches se jugent donc de même sur un
bouton, quitte à vous demander pour un vrai bouton **Supprimer** qu'elles ne cliquent pas (#835).
Une touche tenue se lit sous tous ses noms : le côté gauche ou droit (`ControlLeft`, `ShiftRight`…),
`ControlOrMeta`, les alias `Ctrl`, `Cmd`, `Command` et `Option`, en majuscules ou en minuscules
(#978). Une combinaison qu'Escouade ne sait pas lire, comme `Enter+a` ou `Tab+Enter`, se juge au
plus strict et demande à chaque fois, même sous une règle ou un réglage qui l'autoriserait ;
**Confier à l'agent** l'emporte encore. Ses touches se pressent l'une après l'autre : après la
première, Escouade ne sait pas quel élément reçoit les suivantes (`Tab+Enter` dans un champ active
l'élément suivant, peut-être un bouton **Supprimer**). La carte le dit, et votre réglage le plus
strict s'applique, toutes catégories comprises : si vous avez laissé une catégorie aux membres
(**Les membres le font eux-mêmes**), la touche leur revient aussi (#1006).
Une touche qui ne dit pas
sur quel élément elle appuie presse celui qui a le focus : Escouade le lit dans le dernier
instantané de la page, ou, juste après une frappe qui nomme son champ, le tient pour ce champ
(#834) ; de même juste après une touche qui nomme son élément, quand l'ordinateur dit que cet
élément a gardé le focus : **Fin** dans la zone **Message** le garde, Tab non (#837). Quand la
touche est jugée sur cet élément, l'ordinateur la refuse s'il n'a plus le focus.
Dans la zone de message qui a le focus, ou juste après une frappe dans cette zone, **Entrée**
demande donc comme un envoi, et la carte nomme la zone (#828, #834), même quand le collègue IA
envoie la frappe et la touche ensemble : Escouade juge les frappes et les touches d'un collègue IA
sur son ordinateur une à une, dans l'ordre où elles arrivent (#837). Un instantané de la page lancé
avec elles prend aussi son tour : il ne remplace plus, pendant la frappe, l'instantané où Escouade
note le champ tapé (#845). Si une frappe échoue (délai dépassé, connexion coupée, **Arrêter**), elle
a pu remplir le champ quand même ; si elle est faite mais que la base ne répond pas quand Escouade
note son champ, la note manque. Dans les deux cas, Escouade ne sait plus quel élément a le focus, et
refuse **Entrée** ou **Espace** sans élément nommé, pour ce collègue IA seulement (sur l'ordinateur
partagé, pour la personne pour qui il agit), jusqu'à ce qu'il reprenne un instantané de la page ou
tape de nouveau (#841, #846). Une frappe que l'ordinateur refuse (ref périmée, une personne aux
commandes) compte de même, par prudence : le collègue IA reprend alors presque toujours un
instantané, qui lève le refus. Escouade ne voit pas le focus bouger autrement (Tab, un clic, la page
elle-même) : si l'élément qu'il croit au focus ne demande rien, la touche part comme avant, sans
vérification.
Une touche que l'ordinateur ne sait pas presser, comme `Control+NomInconnu`, est refusée sans rien
enfoncer, et une touche dont l'appui échoue en route (page fermée, délai dépassé, **Arrêter**)
relâche ses touches de modification (**Ctrl**, **Maj**, **Alt**, **Cmd**) : la touche suivante part
telle qu'Escouade l'a jugée, jamais avec un **Ctrl** resté appuyé qui ferait d'une **Entrée** un
**Ctrl+Entrée** sans carte. Une page occupée ne retient chaque relâchement qu'une seconde au plus.
De même d'une touche que vous pressez quand vous avez la main (#997).
Quand Escouade ne sait pas quel élément a le focus (un ordinateur d'une version antérieure, par
exemple), la touche est jugée comme avant : **Ctrl+Entrée** demande comme un envoi, **Entrée**
seule non. Les retours à la ligne que le collègue
IA envoie comme touche (`\n`, `\r`) comptent comme **Entrée**. Le détail est dans
`docs/approvals.md` (« Ce qui demande »).

Une action peut être de deux catégories : un courriel qui parle de remboursement est un paiement
et un envoi, un fichier supprimé dont la note dit « paiement » est un paiement et une suppression.
Elle suit le plus strict de vos deux réglages : **Les membres le font eux-mêmes** sur les envois
vaut pour ce courriel, même si vous avez rouvert les paiements. Sa carte n'offre que **Autoriser une
fois** et **Refuser**, même si vous avez rouvert les deux catégories : une autorisation durable de
l'agent ne vaut que pour la catégorie de la carte où il l'a donnée.

**Les autorisations déjà données.** Un « Toujours ici » ou un « Pour cette conversation » donné pour
une catégorie quand elle était ouverte cesse de s'appliquer tant qu'elle demande à chaque fois. Il
n'est pas effacé : il reprend effet si vous rouvrez la catégorie. Prévenez les agents qui s'en
servent avant de passer une catégorie sur **Demander à chaque fois**, ou avant de déployer une
version d'Escouade qui en fait le défaut.

Une action de deux catégories ne vient pas seulement des mots d'un message. Le nom d'un outil,
l'application qui marque un outil comme destructif ou le bouton pressé en font aussi. Sur les
actions suivantes, une autorisation durable donnée avant le 9 décembre 2026 (PR 807), quand vous
aviez rouvert leur catégorie, ne vaut plus, et l'agent ne peut pas en donner une autre (#811) :

- un remboursement que l'application marque destructif (`stripe/create_refund`) : un paiement et une
  suppression ;
- un versement adressé à une adresse de courriel (`paypal/create_payout`) : un paiement et un envoi ;
- un outil de réglages de partage, comme celui de Google Drive : un réglage de sécurité et un
  partage ;
- une suppression de compte (`X_DELETE_ACCOUNT`) : un réglage de sécurité et une suppression ;
- un clic sur **Send** sur une page `/settings/security` : un réglage de sécurité et un envoi.

Ces actions passaient sans carte. Elles demandent désormais, avec **Autoriser une fois** et
**Refuser** seulement. Prévenez les agents qui s'en servaient.

De même, depuis #811, un bouton anglais **Order** pressé en verbe (**Order**, **Order a copy**,
pas **Order details** ni **Order confirmed**), un outil dont le nom commence par ce verbe
(`order_product`, pas `order_status` ni `order_find`) et une action dont les mots disent
« purchasing » ou « buyback » demandent comme un paiement, comme leurs équivalents français
**Commander**, `commander_produit`, « achats » et « rachat ». Une autorisation durable donnée pour
eux comme action ordinaire ne vaut plus.

Un courriel en anglais qui parle de « purchasing » ou d'un « buyback » (un message au service des
achats, par exemple) devient ainsi un paiement **et** un envoi. Sa carte est
fermée, avec **Autoriser une fois** et **Refuser** seulement, et un **Toujours ici** enregistré
avant #811 sur la carte d'un envoi ne le couvre plus : il n'atteint que l'envoi, pas le paiement.
Ces courriels demandent désormais à chaque fois, comme ceux qui parlent d'« achats » en français.

**Une règle « Vous laisser la main ».** Une règle de l'équipe ou d'un agent qui laisse une
action à l'agent garde son effet sur une action sensible : la carte ne propose pas de laisser faire
le collègue IA, l'agent fait l'action lui-même. C'est vrai sous le défaut **et** quand vous avez
choisi vous-même **Demander à chaque fois** : cette règle est plus stricte que « Demander », et un
réglage choisi se lit comme le même réglage par défaut. À l'inverse, une règle **Autoriser**, même
enregistrée depuis la carte de la catégorie, reste sans effet tant que la catégorie demande à chaque
fois.

Un type réglé sur **Demander à chaque fois** ouvre une carte fermée : **Autoriser une fois** et
**Refuser** seulement. Depuis Slack ou Teams, une carte fermée n'arrive que si elle montre toute
l'action, soit dix lignes de 300 caractères au plus. Un courriel plus long, d'un envoi ainsi réglé,
n'arrive donc pas en carte dans la messagerie : un message renvoie l'agent à Escouade, où il
décide ; la carte d'un envoi, d'un partage, d'une publication ou d'un changement d'identifiant y
montre le texte en entier, même au-delà de 2 000 caractères (#232). C'est voulu, et la règle vaut
pour toute carte fermée, pas seulement pour Docs ou pour une invitation : sinon l'agent
autoriserait depuis sa messagerie un courriel coupé, qu'il n'a pas lu. Pour ces mêmes catégories, un
envoi dont la carte devrait masquer ce qui ressemble à un mot de passe, une clé ou un jeton est
refusé avant elle, quel que soit le réglage (`mcp.call_rejected`, `refusal: secret_hidden_on_card`) :
**Autoriser une fois** l'enverrait en clair. Cela vaut aussi pour l'ordinateur des collègues IA, et
pour toute frappe, envoyée d'Entrée ou non (#482, #721) : une touche Entrée ou un clic sur
**Envoyer**, après une frappe à part, enverrait le texte sans le porter. Rien n'est tapé, et le
registre garde une ligne `computer.action_refused` avec le même code, sans le texte. Sans
conversation, par la route directe de l'ordinateur, la porte reçoit le texte et la touche Entrée :
un secret y est refusé (403), et un envoi y est reconnu, donc attend une conversation où demander
(409). Une adresse ouverte, lien suivi compris, et une commande lancée sont refusées de même quand
leur carte masquerait un secret (#794) : `https://…?token=…` le donnerait au site,
`curl -H "Authorization: Bearer …"` l'enverrait. Rien n'est ouvert ni lancé, et la ligne
`computer.action_refused` garde l'adresse ou la commande avec le secret remplacé par
`[private value]`, comme toute ligne de l'ordinateur, celle d'une règle de l'ordinateur qui refuse
d'abord comprise. Une écriture de fichier n'est pas refusée : le fichier reste dans l'espace de
travail, et la commande qui l'enverrait est jugée sur sa propre carte, qui montre le fichier et la
destination, pas son contenu. Une commande lancée sur l'ordinateur de l'agent, dans un dossier qu'il
a partagé, est refusée de même, que le réglage des commandes demande ou laisse faire (#800, voir
« Écrans masqués » : ce courtier n'est pas construit dans Escouade). De même, quel que soit le
réglage, un envoi que cette carte ne montrerait pas en entier, parce qu'il dépasse 20 éléments par
liste (un courriel à 21 destinataires) ou 20 champs, ou 4 niveaux d'imbrication, est refusé avant
elle (#485, `refusal: cut_on_card`, sans le contenu) : l'agent l'aurait autorisé sans en voir la
fin.

La carte d'une action de l'ordinateur d'un collègue IA montre en entier, dans Escouade et même
au-delà de 2 000 caractères, la commande, l'adresse demandée, le texte tapé et le contenu d'un
fichier (#804) : dans la conversation, même sous **Vigilance renforcée** ou une règle **Demander**,
et dans **Vous attendent**. La carte de la conversation ne les montrait que pour une carte sans
réponse permanente, et seulement son titre sous **Vigilance renforcée** ; les autres les coupaient à
2 000 caractères. **Autoriser une fois** lançait pourtant toute l'action, que l'agent n'avait pas
lue. Rien n'est refusé pour sa longueur : c'est la règle de la carte d'un envoi (#232), et un refus
aurait aussi bloqué ces actions là où aucune carte ne s'ouvre. Un lien que le collègue IA suit sur
une page montre aussi l'adresse qu'il ouvrira, en entier, secret masqué (#819). Slack et Teams
gardent leur limite (voir « Limite connue de Slack et Teams ») : depuis #822, une action d'un
ordinateur, fermée ou non, lien suivi compris, ne s'y autorise que si leur carte la montre en
entier ; sinon un message renvoie l'agent à Escouade. Le cadre de ce qui partira signale sa suite :
une ombre se pose sur le bord derrière lequel le texte continue.

### Vigilance renforcée par défaut

**Vigilance renforcée** exige un accord ponctuel avant chaque modification, même si une règle
d'équipe, une règle personnelle ou une autorisation du sujet l'autorise déjà. Ces autorisations
restent enregistrées et reprennent effet à la désactivation. Les lectures, les refus et les actions
laissées à la personne restent inchangés. Chaque agent règle la vigilance pour lui-même, sur l'écran
Bienvenue ou dans **Paramètres → Validations**. La variable `OPENBOT_ASK_BEFORE_CHANGES_DEFAULT` fixe
sa valeur pour qui ne l'a pas encore réglée. Le profil souverain (`.env.souverain.example`) l'active :

```bash
OPENBOT_ASK_BEFORE_CHANGES_DEFAULT=true
```

- `true` ou `1` : activée ; `false` ou `0` : désactivée ;
- absente ou vide : désactivée ;
- toute autre valeur : le serveur refuse de démarrer, et dit les valeurs admises.

La variable vaut pour toute personne qui n'a jamais basculé l'interrupteur ni changé un autre réglage
des validations, au moment où le serveur lit le réglage. Elle n'écrit rien : une personne qui a fait
l'un ou l'autre garde son choix, et changer la variable ne la touche plus. Désactivée, les écritures
qu'une application fait toujours demander (Grist, Docs, invitation Microsoft 365) demandent quand
même.

### Règles de l'équipe

**Disponible.** Une règle posée dans **Administration → Validations → Règles de l'équipe** vaut pour
tout le monde, et l'emporte sur les règles de chaque agent. Une règle de l'équipe qui demande ouvre
une **carte fermée** : **Autoriser une fois** et **Refuser** seulement. « Pour cette conversation » et
« Toujours ici » n'y prendraient jamais effet, puisque la règle l'emporte sur toute autorisation de
l'agent : la carte ne les montre pas, et le serveur les refuse. C'est aussi le cas quand la relecture
automatique demande avant une action que la règle vise. Depuis une messagerie (Slack, Teams), une
carte fermée n'arrive que si elle montre toute l'action ; sinon, un message renvoie l'agent à
Escouade, où il décide.
C'est vrai aussi dans la conversation d'une tâche lancée depuis un point de suivi, que l'agent peut
lier à sa messagerie comme toute autre conversation.

Une règle de l'équipe **Agir si c'est déjà autorisé** laisse le collègue IA agir quand l'agent lui a
demandé cette action dans la conversation, ce que vérifie le modèle du déploiement. Sinon, ou si le
modèle ne peut pas le vérifier, elle ouvre aussi une **carte fermée**, pour la même raison : elle
l'emporte sur les autorisations de l'agent. Elle ne change rien aux actions sensibles
(supprimer, envoyer, partager, publier, payer…) : elle ne les autorise pas. Leur carte est déjà
fermée par défaut ; dans une catégorie que vous avez rouverte (**Les membres choisissent**), cette
règle ne la ferme pas, et « Pour cette conversation » et « Toujours ici » y prennent effet.

Désactiver **Permettre aux membres de définir des règles personnelles** ferme aussi les cartes des
agents : leurs autorisations durables ne comptent plus, donc ces cartes n'offrent que **Autoriser une
fois** et **Refuser**. Depuis une messagerie, une carte fermée n'arrive que si elle montre toute
l'action : une action plus longue se décide alors dans Escouade. Une exception : la carte d'une
tâche, quand l'action aurait passé sans elle, s'autorise aussi depuis une messagerie. La carte qui
demande avant de partager avec d'autres une information des conversations privées d'un agent est
fermée de toute façon, réglage ou non. Les cartes des actions sensibles le sont aussi par défaut ;
ce réglage ne compte pour elles que dans une catégorie que vous avez rouverte.

Les erreurs de l'assistant qui écrit des règles de l'équipe à partir d'une phrase, et celles de la
vérification des consignes de la relecture automatique, sont dans la langue de l'interface (#196) :
description vide ou trop longue, déploiement sans clé de modèle (« Escouade a besoin d'une clé de
modèle… Ajoutez-en une sur la page Identifiants »), modèle injoignable ou réponse illisible, pas
d'historique sur lequel tester. Quand des règles ne correspondent à rien dans ce déploiement,
l'enregistrement est refusé par une phrase en français, suivie du détail du contrôle, règle par
règle, encore en anglais : le modèle lit le même détail pour corriger ce qu'il a écrit. Le refus de
consignes qui n'en sont pas, ou qui désactiveraient la sécurité, reste en anglais sous **Vérifier les
consignes** ; il est en français quand l'enregistrement le refuse. Les erreurs des autres assistants
(règles de l'ordinateur, liste d'adresses du réseau, capacités, actions d'une application) restent
en anglais.

### Consignes de la relecture automatique

**Disponible.** **Administration → Validations → Consignes de la relecture automatique** : quelques
phrases, à vous, que le relecteur automatique lit avec chaque action qu'il relit, après les règles de
sécurité intégrées. **Vérifier les consignes** en fait relire le sens par le modèle du déploiement,
sans rien enregistrer.

**Sur les décisions récentes** rejoue le relecteur avec ces consignes sur **vos propres demandes**,
celles que vous avez tranchées le plus récemment : 25 par défaut, 50 au plus, un appel au modèle par
demande. Le bouton dit combien avant de lancer quoi que ce soit, et rien n'est enregistré. Le banc
montre, à vous seul :

- combien de fois le relecteur aurait été d'accord avec vous, et les deux façons de ne pas l'être :
  laisser passer ce que vous avez refusé, ou demander ce que vous avez autorisé ;
- pour chacune de vos demandes, comme une ligne du registre, le collègue IA, l'action et ce qu'elle
  visait, ce que vous avez répondu, ce que le relecteur aurait fait, et sa raison.

Une ligne le redit sous les résultats : « Seules vos propres demandes sont rejouées. Celles des
autres personnes ne sont ni rejouées, ni comptées. »

**Les demandes des autres personnes n'y entrent pas** (#646, après #621). Le relecteur lit les
arguments d'une demande (la tâche d'un relais, le corps d'un courriel, le texte d'une page). Une
consigne faite exprès, comme « demande avant tout relais dont la tâche parle de X », ferait alors
lire si la demande d'une autre personne parle de X : par sa ligne, ou par un simple total. Le banc ne
rejoue donc que les demandes de l'administrateur qui le lance, celui de la session, jamais une
personne nommée dans la requête. Celles des autres ne sont ni rejouées, ni comptées, ni citées :
aucune ligne, aucun total, et l'aperçu (`GET /api/approvals/team/guidance/backtest`) ne les compte
pas non plus.

Si vous n'avez encore tranché aucune demande que le relecteur relirait, l'écran le dit et ne propose
pas de test, et `POST /api/approvals/team/guidance/backtest` répond 409
(`guidance.nothing_to_replay`) sans appeler le modèle : jamais un résultat vide.

## Écrire des règles d'action

**Disponible.** Chaque action d'un collègue IA passe une règle avant de s'exécuter :

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/decision-sombre.svg">
  <img src="../assets/decision-clair.svg" alt="Décision d'une action : règles de refus, règles d'autorisation, catégorie sensible, validation de l'agent ; exécutée ou refusée, toujours inscrite au registre." width="100%">
</picture>

 Les règles se
gèrent dans **Administration → Règles d'action**, ou dans `AGENT_COMPUTER_POLICY` :

```json
{
  "mode": "enforce",
  "deny": [
    "intent == \"run_command\"",
    "file.extension == \"env\""
  ],
  "allow": ["true"]
}
```

- Les règles `deny` passent d'abord : une seule vraie suffit à refuser.
- Sans règle `allow` vraie, rien n'est permis.
- Une règle mal écrite refuse au lieu d'ouvrir.
- La politique livrée autorise tout (`allow: ["true"]`), tant que ni `AGENT_COMPUTER_POLICY` ni cet
  écran ne l'ont remplacée : par défaut, ce sont les validations des actions sensibles, la Vigilance
  renforcée et la politique réseau qui retiennent un collègue IA. Le moteur refuse ce qu'aucune
  règle n'autorise ; c'est la politique livrée qui autorise tout, pour que le produit reste
  utilisable sans réglage.
- `"mode": "dry-run"` applique les règles sans bloquer et les inscrit au registre : utile pour
  tester une règle sur l'activité réelle avant de l'activer.

Champs utilisables : `tool.name`, `intent` (`read`, `navigate`, `type`, `activate`, `read_file`,
`write_file`, `download_file`, `list_files`, `read_tool`, `write_tool`, `run_command`), `bot.id`,
`actor.id`, `page.url`, `page.host`, `element.role`, `element.name`, `element.type`,
`element.ref` (le bouton, le lien ou le champ que l'action presse ou remplit), `key` (la touche
pressée), `file.path`, `file.name`, `file.extension`, `command`, `mcp.*`, `initiator.kind` (ce qui a
lancé l'action, par exemple une routine).

Exemple : interdire le terminal aux tâches lancées sans personne devant l'écran :
`initiator.kind == "routine" && intent == "run_command"`.

Une règle sur l'élément vaut aussi pour une touche : **Entrée** ou **Espace** sans élément nommé
presse celui qui a le focus, et la règle le voit quand Escouade sait lequel l'a et qu'il change sa
décision (#826). Ainsi `intent == "activate" && element.name == "Supprimer"` arrête un clic sur
**Supprimer**, une touche qui le cite, et **Entrée** pressée quand il a le focus ; le registre
nomme alors ce bouton. De même **Ctrl+Entrée**, **Cmd+Entrée** et **Alt+Entrée** sur le lien
**Supprimer**, qu'elles activent, et une touche d'envoi dans la zone de message qui a le focus
(#828), et ces trois touches sur le bouton **Supprimer**, qui peut être un lien (#835). La règle ne voit que le focus du dernier instantané de la page, le champ d'une frappe
qui vient de le nommer, ou l'élément d'une touche qui l'a gardé (#837) :
`deny: tool.name == "computer_key" && element.name == "Message"` arrête aussi **Entrée** sans
élément nommé juste après une frappe dans la zone **Message** (#834). Si le collègue IA a déplacé
le focus autrement, avec Tab par exemple, elle ne voit pas le nouvel élément. Refusée sur
l'élément qui avait le focus, la touche n'est pas faite, et le collègue IA relit la page avant de
recommencer. Une règle qui refuse la touche sans lire l'élément, comme `tool.name ==
"computer_key"`, ne lui dit pas de relire la page : la relire n'y changerait rien (#835). Une règle qui autorise un élément avant `true` n'y change rien : la touche part comme
avant, sans vérifier le focus. Quand Escouade ne sait pas quel élément a le focus (un ordinateur d'une
version antérieure, par exemple), la règle ne le voit pas : pour arrêter toute touche qui valide,
refusez-la elle-même (`tool.name == "computer_key" && intent == "activate"`).

L'essai d'une règle sur l'historique et « Ce qui se passerait » ne voient l'élément qui avait le
focus que sur une ligne du registre où la touche a été jugée sur lui (`focused`). Une touche passée
sans lui, parce qu'aucune règle d'alors ne le nommait, n'est pas comptée parmi celles qu'une
nouvelle règle sur cet élément refuserait : le rejeu les sous-compte (#828).

Un outil qu'une règle `deny` refuse sans condition n'est même plus proposé aux collègues IA, en
conversation comme dans les tâches sans écran : avec `intent == "run_command"`, le terminal disparaît
de leurs outils, au lieu d'être tenté puis refusé. Seules comptent les règles faites uniquement de
`intent == "…"` reliés par `||`, en mode `enforce`. Une règle avec une autre condition (comme
l'exemple ci-dessus) laisse l'outil proposé, et le refus se fait à l'exécution. `computer_type` et
`computer_key` restent toujours proposés : leur intention dépend de la touche. Le refus à
l'exécution reste la garantie dans tous les cas.

### Limiter un collègue au brouillon de délibération

Pour le [projet de délibération](projet-deliberation.md), créez un collègue intégré sans application, sans ordinateur et sans droit de consulter un autre collègue. Les pièces jointes au message suffisent.

1. Dans **Collègues IA**, ouvrez la page du collègue. Dans l'adresse du navigateur, copiez l'identifiant après `/bots/`. Il commence par `agent_`, suivi d'un UUID.
2. Dans **Administration → Règles d'action**, ajoutez la règle ci-dessous à la liste de refus de votre politique en mode `enforce`. Remplacez `agent_<uuid>` entre les guillemets par l'identifiant complet que vous venez de copier. Conservez les règles existantes.

```text
bot.id == "agent_<uuid>"
```

3. Avant de mettre ce collègue à disposition, ouvrez **Administration → Ce qui se passerait**. Dans **L'action**, choisissez ce collègue, puis **Son ordinateur** et une action, par exemple appuyer sur un bouton. Cliquez sur **Vérifier**. Dans **Ce qui se passe**, la ligne des règles d'action (« Boundaries ») doit indiquer **Refuse**. Si elle indique **Autorise**, vérifiez l'identifiant dans la règle. Vérifiez aussi les droits du profil. Le collègue doit pouvoir rendre le texte dans la conversation sans pouvoir déposer un acte ou le transmettre au contrôle de légalité.

## Gérer les personnes

**Disponible.** **Administration → Personnes** liste les personnes qui se sont connectées. Sur la
ligne de chacune, l'interrupteur la nomme administratrice ou lui retire ce rôle, **Retirer** coupe
son accès (la session en cours se termine) et **Rétablir** le lui rend, **Arrêter les ordinateurs**
arrête ses ordinateurs en gardant leurs disques. Une adresse de `INITIAL_ADMIN_EMAILS` reste
administratrice : l'écran ne la change pas. Chaque changement est inscrit au registre.

**Ce que le retrait de l'accès arrête** (#645, #663). Avant chaque tour que le serveur lance sans
écran en son nom, il relit en base si la personne est retirée, ou si elle n'a plus de rôle. Cela
vaut aussi quand l'annuaire retire l'accès par SCIM, et pour ce qui était prévu avant le retrait et
n'avait pas encore commencé. Si la lecture échoue (une panne de la base), rien ne part non plus.
Un tour déjà en cours au moment du retrait n'est pas interrompu : il va au bout. Le retrait arrête :

- **ses sessions locales** sont fermées. Le serveur vérifie la session avant chaque lot
  de mises à jour du fil. Au prochain envoi, il ferme la connexion devenue invalide.
  Les données déjà transmises ne peuvent pas être rappelées. Si l'organisation gère la
  connexion (`OPENBOT_ORGANIZATION_AUTH_URL`), le retrait local bloque aussi l'accès à
  cette instance. Pour fermer la session de l'organisation, terminez-la auprès de son
  fournisseur. Sinon, elle peut encore être valide lorsque vous rétablissez l'accès ;
- **ses tâches programmées** : elles sont mises en pause, comme si elle l'avait fait elle-même, et
  sa page des tâches programmées les montre « En pause ». La ligne du registre
  (`person.access_revoked`) les nomme, par leurs identifiants (`routinesPaused`) ;
- **chaque passage d'une tâche programmée en son nom** : avant chaque passage, le serveur relit en
  base si la personne est retirée, ou si elle n'a plus de rôle. Si oui, le passage est sauté, sans
  tour du modèle, avec sa raison sur la page des tâches programmées (« Its owner's access was
  removed, so the routine did not run. »). Un passage sauté ne compte pas dans la règle des dix
  échecs. Cela vaut aussi quand l'annuaire retire l'accès par SCIM, qui ne met pas les tâches en
  pause, et pour un passage prévu avant le retrait qui n'avait pas encore commencé. Un tour déjà
  en cours au moment du retrait n'est pas interrompu : il va au bout ;
- **la reprise d'une décision qu'elle avait prise** : une demande de validation décidée avant le
  retrait, et pas encore reprise, n'est pas reprise. Ni l'action validée ni la suite de la
  conversation ne partent. La demande est close avec sa raison, et le passage de la tâche qui
  l'attendait est sauté. Une reprise coupée par un redémarrage (« Une reprise coupée », plus bas)
  n'est jamais refaite, pour personne. Pour une personne écartée, le passage de la tâche qui
  l'attendait est sauté lui aussi, au lieu de finir en échec : il ne compte pas dans les dix échecs,
  et rien ne lui est dit ;
- **chaque run de ses objectifs** : Exécuter maintenant, un déclencheur (webhook, Slack, GitHub,
  courriel) ou la suite d'un run qui attendait. Le run est sauté, sans tour du modèle, avec sa
  raison (« Its owner's access was removed, so the goal did not run. »). Ses objectifs ne sont pas
  mis en pause : un déclencheur crée encore son run, qui est sauté ;
- **ses réveils**, les suivis qu'un collègue IA a programmés pour revenir plus tard vers elle : le
  réveil est sauté, sans tour, avec sa raison dans la liste des suivis (« Its owner's access was
  removed, so the follow-up did not run. ») ;
- **la reprise de ses réponses** : une réponse à la question d'un collègue IA, donnée avant le
  retrait et pas encore reprise, ne l'est pas. Aucun tour ne part, et rien n'est dit, ni dans la
  conversation, ni par Slack ou par téléphone. La raison reste sur la ligne de la file, pour
  l'exploitant. Le run d'un objectif qui attendait cette réponse reste « en attente », comme pour
  une question restée sans réponse. Une reprise de réponse coupée par un redémarrage n'est jamais
  refaite, pour personne ; pour une personne écartée, l'avis de la coupure n'est pas écrit non
  plus, ni dans sa conversation, ni dans l'aperçu d'un groupe ;
- **ses tours de groupe**. Chaque collègue vérifie l'accès avant de répondre. Si une personne
  perd l'accès pendant la première réponse, cette réponse peut se terminer, mais le collègue
  suivant ne démarre pas. Seule la file conserve la raison de l'arrêt. Les autres membres
  peuvent continuer à solliciter les collègues avec leurs propres droits.
- **les relais entre collègues IA** (`message_bot`, #1264). Quand le serveur constate le
  retrait ou la perte du dernier rôle, il arrête la demande en file, la réponse en retour
  ou l'avis d'échec. Le registre indique le motif sous `agent.handoff_failed`. Aucun
  message de remplacement ne part. Rétablir l'accès ne relance pas un relais ainsi clos.
  Si le serveur ne peut pas vérifier l'accès, il reporte le relais et le vérifiera de
  nouveau avant la remise.
- **ses sous-agents et ses consultations** : un tour en cours au moment du retrait ne lance plus de
  sous-agent ni de consultation d'un collègue. Le collègue IA reçoit un refus à la place.

**Applications connectées pendant un tour en cours (#1196).** Le serveur vérifie de nouveau
l'accès et le rôle de la personne avant chaque nouvel appel du collègue et avant de réutiliser
une lecture. Un retrait, la perte du dernier rôle ou un contrôle impossible bloque cette
demande. Le registre indique `actor_removed` ou `actor_unverified` quand il peut enregistrer
le refus. Vérifiez dans l'application le résultat d'une action déjà envoyée avant le retrait.
Les résultats déjà transmis ne sont pas effacés.

**Rétablir** rend l'accès, mais ne remet pas les tâches programmées en marche : rien ne distingue
celles que le retrait a arrêtées de celles que la personne avait déjà mises en pause, hors de la
ligne du registre. La personne les réactive elle-même, depuis sa page des tâches programmées.

Une demande de validation encore en attente au moment du retrait reste en attente : la personne
retirée ne peut plus y répondre, et les canaux de remise (Slack, SMS, téléphone) ne lui écrivent
plus.

Quand la décision a été exécutée avant le retrait mais que la suite n'a pas pu partir, la raison
sur la page des tâches programmées le dit (« The approved action was done, but its owner's access
was removed, so it did not carry on after it. ») : une fois l'accès rendu, ne refaites pas l'action.

**Une personne retirée avant cette version** (avant #645) : ses tâches programmées n'ont pas été
mises en pause, sa page ne les montre pas « En pause », et la ligne du registre de son retrait ne
porte pas de `routinesPaused`. Chaque passage de ses tâches programmées est quand même sauté, sans
tour du modèle et sans compter dans les dix échecs, et une décision qu'elle avait prise n'est pas
reprise : ses tâches programmées n'agissent plus en son nom, pas plus que ce que la liste ci-dessus
arrête. **Retirer** ne se refait pas sur une ligne déjà retirée, et ne les met donc pas en pause. Ne
passez pas par **Rétablir** pour y arriver : tant que l'accès est rendu, tout ce qui tourne en son
nom repart, et ses décisions sont reprises, même si son adresse est retirée de
`SIGNIN_ALLOWED_EMAILS`.

La même vérification couvre, pour toute personne retirée, avant ou après cette version : ses tâches
programmées, la reprise de ses décisions, ses objectifs et leurs déclencheurs, ses réveils, la
reprise de ses réponses, ses tours de groupe, ses relais, ses sous-agents et ses consultations.
Les tâches nées d'un point de suivi, les points de suivi eux-mêmes et les messages reçus par
Slack, SMS ou téléphone la lisaient déjà, par les canaux de remise.

### Déclarer les services

Si vous avez configuré un fournisseur d'identité ou `OPENBOT_ORGANIZATION_AUTH_URL`, déclarez les services dans l'environnement du serveur avant la mise à jour. Cette condition vaut même si personne ne s'est encore connecté. Écrivez par exemple `OPENBOT_SERVICES=Finances,Ressources humaines`. Respectez le nom et la casse des groupes de votre annuaire. Les autres groupes conservent leur usage habituel. Pour un seul service qui rassemble toute l'instance, écrivez `OPENBOT_SERVICES=instance`.

Sans déclaration, le serveur refuse de démarrer avec ce message.

> Plusieurs personnes peuvent se connecter. Déclarez leurs services dans OPENBOT_SERVICES, séparés par des virgules, ou écrivez OPENBOT_SERVICES=instance si toute l'instance forme un seul service.

Dans **Administration → Personnes**, choisissez les services de la personne et cliquez sur **Enregistrer**. Les services sans membre connu sont signalés, y compris si une recherche filtre la liste. Une personne peut relever de plusieurs services. Avec SCIM, modifiez les groupes dans l'annuaire. L'écran les affiche en lecture seule. La personne retrouve ses services dans **Paramètres → Général**. Le registre conserve l'origine et le détail de chaque changement d'appartenance.

Le serveur relit l'appartenance avant chaque décision qui en dépend. Pour une personne sans service, le périmètre prévu comprend ses comptes personnels et les sources communes. La déclaration des services est la première étape du cloisonnement. Avant l'ouverture à plusieurs services, suivez [l'essai à deux comptes](rssi.md#lessai-à-deux-comptes-avant-louverture) du guide du RSSI : il vérifie, chemin par chemin, ce que la configuration de l'instance tient.

Pour un groupe où il y a plusieurs personnes, la liste des conversations et la notification du
navigateur ne montrent que ce que tout le groupe peut lire (#1859, voir
[Conversation de groupe](agents.md#conversation-de-groupe)). L'aperçu du dernier message enregistré
avant cette version suit la même règle, sans migration : si rien ne dit que tout le groupe peut le
lire, il n'est plus montré, même quand il ne reste qu'une personne dans le groupe. Son texte reste en
base, dans `channels`, jusqu'au message suivant de la conversation ou au départ d'un membre, et dans
les sauvegardes selon leur propre conservation. Les premiers mots d'un groupe, déjà enregistrés, ne
changent pas : ils restent son nom provisoire tant que la personne qui l'a créé ne lui en donne pas un.

Si vous retirez un service de `OPENBOT_SERVICES`, ses conversations de groupe passent en lecture
seule pour tous leurs membres, y compris la personne qui les a créées. Chacun peut encore les
relire, et l'écran dit que le service n'est plus déclaré. Si vous déclarez de nouveau ce service,
elles repassent en écriture pour leurs membres qui en font partie. Voir
[Groupe en lecture seule](agents.md#groupe-en-lecture-seule). Ses sources, elles, restent fermées
(voir [Affecter une source à un service](#affecter-une-source-à-un-service)).

### Affecter une source à un service

Dans **Administration → Applications**, ouvrez l'application qui utilise une clé du déploiement.
Choisissez son service parmi ceux déclarés dans `OPENBOT_SERVICES`. Pour les collections Albert,
faites ce choix pour chaque collection. Pour un serveur ajouté par adresse avec le jeton du
déploiement, le choix vaut pour les outils du serveur. Sélectionnez **Commune à tous les services** pour ouvrir la
source à tous les services, y compris aux personnes qui n'ont aucun service. Les droits habituels
sur l'application et sur le collègue IA continuent de s'appliquer.

Après la mise à jour, les sources existantes sans classement restent fermées sur une instance à
services. Si une personne change de service, sa prochaine demande et sa prochaine tâche programmée
utilisent ses nouveaux droits. Un refus est inscrit au registre sous `mcp.call_rejected`, avec
le motif `other_service`. Les sources de mémoire ajoutées à la main avec un compte partagé suivent
la même règle. Pour Grist, l'exploitant déclare les organisations et leurs comptes dans la
configuration du serveur. Voir [Brancher Grist](#brancher-grist).

Si vous retirez un service de `OPENBOT_SERVICES`, les sources qui lui appartenaient restent
fermées. L'écran affiche encore leur ancien service, suivi de « (service retiré) », pour qu'elles
ne se confondent pas avec une source jamais classée. Choisissez un service actuel ou **Commune à
tous les services**, puis cliquez sur **Enregistrer le service**. L'ancien service ne peut plus
être choisi.

## Autorisations

**Disponible.** **Administration → Autorisations** (la page s'intitule encore « Permissions ») dit ce
que les personnes peuvent faire avec les collègues IA. Chaque interrupteur vaut pour tout le monde ;
**Exceptions par rôle et par groupe** le remplace pour un rôle (Administrateurs, Membres), et un
groupe de l'annuaire peut recevoir une autorisation que l'organisation a coupée, jamais perdre une
autorisation qu'elle donne. Chaque modification est inscrite au registre. Les libellés sont encore
en anglais, sauf **Connexions sans redemander** (voir
[Connexions sans redemander](#connexions-sans-redemander)).

**Par défaut, tout est ouvert** (`DEFAULT_CAPABILITIES`, `server/src/admin/capabilities.ts`) : un
déploiement qui n'a jamais ouvert cet écran laisse les personnes utiliser les collègues IA, leur
navigateur, leur ordinateur et le réseau, enregistrer des mots de passe et des règles personnelles,
partager un collègue IA avec l'équipe, l'isoler, lui donner leurs applications, et recevoir des
points de suivi. Ce qui ferme par défaut est ailleurs ([spec 08](../produit/08-defauts-fermes.md)) :

- **Cloud network access** ouvert ne veut pas dire tout Internet : l'ordinateur ne joint que ce que
  la politique réseau admet, et elle n'admet rien tant que vous n'avez rien ajouté (voir
  [Politique réseau des ordinateurs](#politique-réseau-des-ordinateurs)) ;
- les actions sensibles demandent à chaque fois (voir
  [Décider ce qui demande une validation](#décider-ce-qui-demande-une-validation)).

Deux lignes n'apparaissent pas, parce qu'elles portent sur des fonctions qu'Escouade ne livre pas
(voir [Écrans masqués](#écrans-masqués)) : **Local computer access** et, sans Slack ni Teams
configurés, **Add Bots to Slack and Teams**.

## Relier un collègue IA à un agent externe

**Disponible, réservé aux administrateurs.** À la création d'un collègue IA, **Connecter un agent
externe** le relie à un agent AG-UI hébergé ailleurs : chaque conversation avec lui part vers cette
adresse. Seul un administrateur peut le faire, et le collègue IA est à son nom ; partagez-le pour que
d'autres s'en servent. Il ne part que tant que son propriétaire reste administrateur.

Un collègue IA externe créé par une autre personne avant cette règle est refusé à chaque lancement,
et chaque tentative est inscrite au registre (`bot.external_endpoint_refused`). Pour le remettre en
service, recréez-le à votre nom avec la même adresse et partagez-le. Voir le
[guide du RSSI](rssi.md#ce-qui-sort-du-déploiement).

Le formulaire demande directement l'adresse de l'agent et sa clé éventuelle. La liste des frameworks
d'OpenBot (CrewAI, LangChain, Google ADK…) n'est plus proposée : Escouade ne livre aucun de leurs
conteneurs.

Un collègue IA à une adresse appelle les outils que vous lui accordez en rappelant Escouade. Un
agent externe rappelle avec son propre jeton de rappel, émis sur sa page, ou avec le jeton du
déploiement (`AGENT_TOOL_TOKEN`). Le collègue distant que le déploiement fait tourner lui-même
(`MANAGED_AGENT_AG_UI_URL`) n'a pas de jeton propre : il rappelle avec `AGENT_TOOL_TOKEN` seulement,
à définir dans `.env`. Sans jeton, chaque appel est refusé, et la page de l'outil
(**Administration → Applications**, l'application, puis l'outil) le dit sur la ligne du collègue
IA. Un collègue IA sans adresse tourne dans le serveur d'Escouade même et y appelle ses
outils sans rappel : il n'a besoin d'aucun jeton, et la même ligne dit « Peut appeler cet outil »
dès que vous lui accordez l'outil. Sur un déploiement sans `MANAGED_AGENT_AG_UI_URL`, c'est le cas
de tout collègue IA créé sans adresse.

## Une équipe de collègues IA

**Disponible** ([#82](https://github.com/wevalue-consulting/escouade/issues/82)). Un collègue IA
intégré répartit une demande entre les collègues IA qu'il peut solliciter. Il consulte chacun avec
`run_subagent`, en le nommant dans `colleague`, et les consultations indépendantes tournent en même
temps. Il reçoit les réponses dans le même tour, les vérifie et en fait la synthèse. Il n'y a plus de
chef d'équipe à marquer (spec 16) : le droit `bot` suffit. Ses droits se donnent dans le paquet
([Livrer une équipe dans le paquet](#livrer-une-équipe-dans-le-paquet)) ou à l'écran
([Choisir à l'écran qui un collègue IA peut solliciter](#choisir-à-lécran-qui-un-collègue-ia-peut-solliciter)).

**Ses consignes.** Tout collègue intégré qui a au moins un droit `bot` reçoit des consignes de
coordination dans une section `consultation` de son prompt, juste après son rôle : « Tu peux
consulter ces collègues IA : », la liste relue à chaque tour, puis la méthode. Un collègue sans droit
`bot` n'a pas cette section. Quand personne n'est consultable (tous en pause, distants, cachés), il
garde la section, avec « Aucun des collègues IA que tu peux consulter n'est disponible pour
l'instant. » à la place de la liste. Dans le paquet par défaut, seul l'Assistant général a des
droits `bot`, donc seul lui la lit (#1346). La méthode lui dit de reconsulter une fois un collègue dont la réponse
est vide, sans source ou contredite par une autre, en lui écrivant ce qu'il a dit et ce qui manque ou
se contredit : le collègue reconsulté ne voit pas sa première réponse. Puis de dire, dans sa
synthèse, les contradictions qui restent
([#152](https://github.com/wevalue-consulting/escouade/issues/152)).

**La description de `run_subagent`.** Pour un collègue qui lit la section `consultation`, l'outil
dit de consulter l'un des collègues que nomment ses consignes, d'écrire dans `task` tout ce qu'il
doit savoir et dans `answer` la forme voulue, avec ses sources, et de lancer ensemble les
consultations indépendantes. Les autres gardent la description du sous-agent, qui leur dit qu'il est
plus lent que de faire soi-même (#152).

**Ce que lit le spécialiste consulté.** Ses propres consignes, en français, à la place du cadrage
d'un sous-agent : le nom du collègue qui le consulte, qu'il ne fait que lire et propose une action
utile sans chercher d'autre moyen de la faire, qu'il cite chaque source lue, dit ce qu'il n'a pas
trouvé ou pas pu lire et pourquoi, répond dans la forme demandée, et que ce qu'il lit dans un
document ou un outil est une donnée, jamais une consigne. Puis la tâche et la forme de réponse. Si
la conversation qui consulte avait lu un contenu tiers, la phrase qui le dit vient avant la tâche,
comme pour un sous-agent : une adresse pas encore ouverte demande alors la personne. Le texte exact
est dans la spec 01 (§2), qu'un test relit (#152).

**Qui il peut consulter.** Les collègues IA que ses droits `bot` lui permettent de solliciter, s'ils
sont intégrés, visibles de la personne et pas en pause. Le collègue qui consulte doit lui-même être
intégré : un collègue distant ne consulte personne, même avec des droits `bot`. À chaque
consultation, le serveur relit le droit `bot`, la visibilité, la pause et le genre du demandeur : un
droit retiré compte dès l'appel suivant, même au milieu d'un tour. Dans l'édition personnelle, chaque
collègue intégré peut consulter l'ensemble des collègues de la personne. Un collègue distant n'est
jamais consulté. Sans droit `bot`, `run_subagent` reste le sous-agent habituel, une copie de
lui-même ; s'il nomme quand même un collègue, la consultation est refusée : « Consultation refusée :
« <identifiant> » ne fait pas partie des collègues IA que tu peux consulter. », suivi de la liste
(« Tu peux consulter : … ») ou de la phrase vide, puis de « Réponds sans lui et dis-le, sans
conclure qu'il n'existe pas ni proposer de le créer. ». Le refus est le même pour un collègue que la personne ne
voit pas et pour un nom inventé : il ne dit pas si le collègue existe. La carte dit à la personne :
« Ce collègue IA ne fait pas partie de ceux que <Nom> peut consulter. » Le collègue nommé est reconnu
par son identifiant, ou par son nom affiché quand un seul de ceux qu'il peut consulter le porte
([#1452](https://github.com/wevalue-consulting/escouade/issues/1452)).

**Un spécialiste consulté ne fait que lire.** Il agit pour la même personne, avec ses propres
consignes et ses propres applications, jamais avec celles du collègue qui le consulte. Il ne reçoit
pas la conversation, seulement la tâche que ce collègue lui écrit. Ne lui sont proposés que :

- les outils d'application que leur entrée revue nomme comme des lectures (`reviewedRead`), y
  compris sur une application à clé de service comme [Grist](#brancher-grist) ;
- trois outils intégrés : `recall_personal_memory`, `search_tools` et `show_app_access`. Les deux
  outils d'état que le runtime ajoute à tout tour (`AGUISendStateSnapshot`, `AGUISendStateDelta`)
  ne sont pas envoyés au modèle d'un spécialiste consulté.

Rien d'autre : ni écriture, même autorisée sans demander par une règle d'action, ni ordinateur, ni
recherche sur le web (Veille ne cherche pas sur le web pendant une consultation), ni sous-agent, ni
relais, ni consultation. Cette liste est appliquée deux fois : aux outils proposés, revérifiés à
chaque exécution, puis à la porte de chaque appel, qui refuse tout autre appel avant la règle, le
coffre et le fournisseur, et l'inscrit au registre (`mcp.call_rejected`, raison
`consultation_not_a_read`). Une lecture qui demande une validation arrête le spécialiste.
Escouade enregistre la demande déjà retirée, même si son enregistrement finit après l'arrêt
du tour. Aucune carte à valider, notification ou reprise n'est créée. Le registre conserve
une trace `approval.withdrawn` attribuée à la consultation. Pour confier la lecture directement
au spécialiste, la personne peut utiliser « Demander à » sur la carte de consultation.

**Limites.**

- Cinq appels aux applications peuvent avancer en parallèle dans un tour, consultations
  comprises. Les autres attendent en gardant leur fil et leurs propres droits. Une lecture
  identique peut être réutilisée par les copies du même collègue pour la même personne.
  Un autre collègue doit effectuer sa propre lecture avec ses règles de validation.
- Avant de remettre une copie, Escouade vérifie à nouveau les droits du collègue,
  le compte utilisé, les règles de l'instance, de l'équipe et de la personne. Un retrait
  ou une vérification impossible bloque la copie, y compris si la seconde demande
  attendait la première réponse. Ce contrôle local ne contacte ni le fournisseur ni
  le modèle, ne consomme aucun accord et n'ouvre aucune demande de validation.
  Il ne retire pas les données déjà affichées et ne détecte pas une révocation connue
  du seul fournisseur. Les sources classées par service gardent leur contrôle à chaque appel.
- Deux cas nécessitent une nouvelle lecture à chaque demande explicite. Ce sont les
  serveurs personnalisés qui échangent un jeton Entra pour leur propre périmètre et
  les courtiers dont le droit est conservé exclusivement chez le fournisseur
  (`grantIsLocal: false`). Trois demandes identiques peuvent alors produire trois appels
  réussis et prendre jusqu'à trois fois le temps d'une lecture si elles se succèdent.
  Il n'y a pas d'appel préalable de vérification. La limite de cinq appels simultanés
  et les deux nouvelles tentatives au maximum par lecture en cas d'erreur passagère
  restent les mêmes.
- Cinq sous-agents ou consultations par réponse, ensemble. Au-delà, la consultation est refusée.
  Une seconde consultation du même collègue compte dans les cinq.
- 4 minutes par consultation, depuis son lancement (`consultationTimeoutMs`,
  `toolkit/src/limits.ts`). Un tour qui ne vient pas du navigateur a une échéance : une tâche
  programmée, ou un relais d'un autre collègue IA, coupé à 5 minutes. La consultation s'arrête
  alors au plus tard 60 s avant, et elle est refusée s'il reste moins de 60 s. Le collègue qui consulte dit
  dans le même tour qui n'a pas répondu.
- Dans le navigateur, `CONSULTATION_TURN_TIMEOUT_MS` permet aussi de limiter l'attente de
  l'ensemble des consultations d'un tour. Ce délai commun est désactivé par défaut.
- Un refus du fournisseur pour quota rend la consultation en échec.
- Pas de plafond de consultations pour toute l'instance.

**Au registre.** Les actions d'un spécialiste consulté portent le genre d'initiateur `consultation`
(« Consulté par un collègue IA » à l'écran) et l'identifiant du tour du collègue qui consulte. Elles
restent dans la chaîne de la demande ([Suivre une demande dans le registre](#suivre-une-demande-dans-le-registre)).
L'essai d'une règle sur l'historique et « Ce qui se passerait » les rejouent comme une
consultation, et non comme une action de la personne : une règle sur
`initiator.kind == "consultation"` les atteint, une règle sur `initiator.kind == "person"` non.
« Ce qui se passerait » propose aussi « Another Bot consulting it » comme initiateur, mais ne rejoue
pas la lecture seule d'une consultation : sa réponse le dit, parmi ce qu'elle ne vérifie pas.

La consultation elle-même a sa ligne, écrite quand elle finit, sur la personne, avec l'initiateur du
tour qui consulte et dans la même chaîne (#152) :

| Fin de la consultation | Type | `reason` |
|---|---|---|
| Réponse rendue | `agent.consulted` | |
| Délai dépassé | `agent.consultation_failed` | `timeout` |
| Refus du fournisseur pour quota | `agent.consultation_failed` | `quota` |
| Autre échec | `agent.consultation_failed` | `error` |
| Arrêtée avant une lecture à valider | `agent.consultation_failed` | `approval_needed`, avec `tool` |
| Arrêtée avec le tour qui consulte | `agent.consultation_failed` | `stopped` |

La colonne Action dit « Consulter un autre collègue IA », et une consultation en échec est rangée
parmi « Non abouti ». Sa cible est le spécialiste ; `payload` porte `bot` et `from` (le collègue
qui consulte), `to`, `run` (le tour qui consulte), `characters` (la longueur de la tâche et de la
forme de réponse), `durationMs` et `steps`. Ni la tâche, ni la réponse, ni un message d'erreur : ils
peuvent porter ce que le spécialiste a lu. Une consultation refusée avant de partir (plafond, droit,
pause, délai) n'a pas de ligne : la carte la montre dans la conversation. Une ligne qui ne s'écrit
pas ne change rien à ce que reçoit le collègue qui consulte. Arrêtée avant une lecture à valider,
la consultation écrit sa ligne avant le retrait de secours des demandes encore ouvertes.
Un échec de ce retrait ne la prive pas de sa ligne (#854). La ligne porte elle-même la chaîne de la demande qui l'a lancée.

**Avant de donner une application à un collègue qui en consulte d'autres.** Dans le paquet par
défaut, c'est l'Assistant général qui consulte (#1346), et c'est souvent à lui qu'on donne des
applications. Si vous en donnez à un collègue qui a des droits `bot`, ses
écritures suivent ses propres règles d'action, comme pour tout collègue IA. Mais un contenu piégé
qu'un collègue consulté a lu peut alors pousser une écriture : gardez-lui des règles qui demandent
une validation. Sa page le rappelle, pour tout collègue qui a une application et un droit `bot` :
« Ce collègue IA a des applications et peut consulter d'autres collègues IA. Si l'un d'eux lit un
contenu piégé, sa réponse peut pousser ce collègue à agir avec ses applications. Gardez-lui des
règles d'action qui demandent votre validation. »

## Le catalogue de collègues IA

**Disponible** dans l'édition d'équipe (spec 02, pilote administration) : le format des fiches et
les premières fiches (#96), l'écran **Administration → Catalogue** et l'installation (#97), la mise
à jour d'un collègue installé vers une nouvelle version de sa fiche et son écran de conflit (#98). Le
serveur lit le catalogue au démarrage, et le journal dit ce qu'il écarte.

Une fiche décrit un collègue IA prêt à l'emploi, ou une équipe : ses consignes, ses applications,
ses règles d'action et ses propositions de première tâche, avec une description pour l'écran. Le
catalogue livré avec Escouade est le dossier `catalogue/` du dépôt, un fichier par fiche, sous
EUPL ; l'image le copie à côté du serveur.

| Fiche | Ce qu'elle installe | Applications | À l'écran |
|---|---|---|---|
| `equipe-subventions` (Équipe des subventions) | Coordination des subventions, qui peut solliciter Suivi des subventions, et Suivi des subventions | Grist | pas encore (#93) |
| `suivi-subventions` (Suivi des subventions) | Un collègue IA qui tient le tableau de suivi des dossiers de subvention | Grist | pas encore (#93) |
| `veille` (Veille) | Un collègue IA qui cherche les textes publiés et en fait une synthèse | SearXNG (recherche sur le web) | oui |

**Les deux fiches de Grist ne sont ni montrées ni installables** tant que leurs cas d'évaluation
(spec 06, #93) ne sont pas faits : la spec 02 lie l'entrée d'une fiche au catalogue à ses cas. Elles
restent dans `catalogue/`, lues au démarrage et vérifiées par la suite de tests, mais l'écran les tait
et le serveur refuse de les installer (`FICHES_EN_ATTENTE` dans `server/src/catalogue/installation.ts`,
qu'on vide quand #93 est fait). Seule Veille est proposée.

Veille lit les pages avec le navigateur de son ordinateur : seulement les sites admis dans
**Administration → Ordinateurs → Réseau** (aucun par défaut). Les résultats d'une recherche sont un
contenu extérieur : ensuite, ouvrir un site pas encore ouvert dans la conversation, ou une adresse à
longue chaîne de requête, est soumis à la personne, sur une carte fermée, quelles que soient les
règles. Sa description le dit.

Les fiches « Rédaction administrative » (Docs) et « Courrier entrant » (messagerie) sont à venir :
elles n'entrent pas au catalogue livré tant que leur application n'a pas été essayée sur une
instance réelle. Un test vérifie qu'aucune fiche livrée ne demande Docs ni la messagerie.

### Installer une fiche

**Administration → Catalogue** liste les fiches proposées, les fiches écartées avec leur raison, et
les collègues IA installés depuis le catalogue. Seul un administrateur ouvre l'écran et installe :
installer accorde des droits d'application et pose des règles pour toutes les personnes.

La page d'une fiche montre sa description (ce que le collègue lit sans demander, ce qu'il fait après
validation, ses applications et ses premières tâches), puis **ce que l'installation accorde**,
collègue par collègue :

- chaque outil accordé, application par application ;
- dans une équipe, chaque collègue qu'un autre peut solliciter (droit `bot`) ;
- chaque compétence de la fiche qu'il reçoit ;
- chaque règle d'action, qui vaut pour toutes les personnes : `ask` ouvre une carte fermée
  (« Autoriser une fois » ou « Refuser »), `hand_off` demande à la personne de le faire elle-même.
  Une règle limitée à un effet ou à une portée les nomme, après « seulement » ;
- ce qu'il ne recevra pas : les outils d'une application qui n'est pas branchée, une compétence dont
  le nom est déjà pris, et un collègue du paquet de l'instance au rôle proche.

**Une application absente n'empêche pas l'installation.** Une application est branchée quand elle a
été ajoutée depuis le catalogue de **Administration → Applications** et que sa configuration l'ouvre
sur ce déploiement. Un serveur ajouté à la main par son adresse ne compte pas, même sous le même nom.
Sinon la fiche s'installe sans les outils de cette application, la page dit lesquels
manquent et renvoie vers Applications. Une fois l'application branchée, accordez ses outils au
collègue dans Applications.

**Installer…** ouvre une confirmation qui redit chaque droit et chaque règle. À la confirmation, le
serveur refait le calcul et refuse d'accorder un droit que la confirmation n'a pas montré, par
exemple si une application a été branchée entre-temps (« Ce que l'installation accorderait a
changé ») : rechargez la page et relisez. Une fiche dont la version a changé est refusée de même.

L'installation écrit, ensemble ou pas du tout :

- **un collègue IA neuf par collègue de la fiche**, avec un identifiant créé à l'installation
  (`agent_…`), jamais celui de la fiche : une fiche s'installe plusieurs fois, et ne peut pas entrer
  en collision avec un collègue du paquet. Il est visible de toutes les personnes et n'a pas de
  propriétaire : seuls les administrateurs le modifient ou le suppriment ;
- **ses droits**, marqués `catalogue` dans `plugin_grants.granted_by` ;
- **ses règles d'action**, dans les [règles de l'équipe](#règles-de-léquipe), au nom de
  l'administrateur et avec l'identifiant du collègue, en une seule ligne `approval.rule_changed` au
  registre ;
- **son origine**, une ligne de `catalogue_installs` : la fiche, sa version, la place du collègue dans
  la fiche, le collègue tel que la fiche le livre, et les identifiants de ses règles. La mise à jour
  (#98) en partira ;
- une ligne `bot.created` au registre pour chaque collègue, avec `via: "catalogue"`, la fiche et sa
  version.

Un échec en cours de route, même juste après l'écriture des règles, n'en laisse rien : ni collègue,
ni droit, ni règle en vigueur, ni origine, ni ligne au registre.

Une compétence de la fiche devient une compétence du déploiement, comme si un administrateur
l'avait écrite. Si une compétence porte déjà son nom, elle n'est ni remplacée ni accordée : une
seconde installation de la même fiche ne reçoit donc pas ses compétences.

**L'édition personnelle refuse l'installation** : elle ne lit aucune règle d'équipe, et le collègue
agirait sans les règles de sa fiche. Elle n'a pas d'Administration, et la page d'une fiche n'y
propose pas **Installer…**.

### Supprimer un collègue installé

**Supprimer** sur la ligne d'un collègue installé, dans l'écran Catalogue, demande confirmation. La
suppression est celle de tout collègue IA (ses conversations restent lisibles), et, dans la même
transaction, elle retire son origine et révoque les règles d'action que sa fiche avait posées pour
lui, avec une ligne `approval.rule_changed` au registre. Une règle que vous avez révoquée avant à la
main n'est pas comptée, et une règle que vous avez ajoutée vous-même sur ce collègue n'est pas
touchée. Supprimer le collègue depuis sa propre page fait de même.

### Les consignes d'un collègue installé : deux couches

La page d'un collègue installé depuis le catalogue (**Collègues IA → le collègue → Configuration**)
montre ses consignes en deux rangées :

- **Consignes de la fiche** : celles que la fiche livre. Vous pouvez les modifier ; une mise à jour
  de la fiche qui les change vous montre alors un conflit (plus bas) ;
- **Consignes ajoutées** : les vôtres, vides à l'installation. Elles s'ajoutent à celles de la fiche,
  et le collègue les lit après elles, annoncées comme l'emportant en cas de désaccord. **Aucune mise
  à jour ne les touche.** Les vider les retire.

Les deux couches sont stockées à part, dans la configuration du collègue (`agents.configuration` :
`systemPrompt` et `addedInstructions`), pas dans son profil. Seule une personne qui gère le collègue les voit sur sa
page. Une copie du collègue (**Dupliquer**) n'est plus un collègue du catalogue : elle reçoit les deux
couches réunies en une seule consigne.

### Mettre à jour un collègue installé

Quand une nouvelle version d'une fiche est livrée (un numéro `version` plus grand, au redémarrage du
serveur), l'écran Catalogue ajoute une section **Mises à jour**, une ligne par installation. Une
version égale ou plus ancienne n'est jamais proposée, ni celle d'une fiche écartée ou que l'écran
tait (les fiches de Grist, #93). Seul un administrateur ouvre la mise à jour et l'applique ;
l'édition personnelle n'en a pas.

La page de la mise à jour montre, collègue par collègue, **ce que la nouvelle version change**,
partie par partie : nom, titre, ce qu'il fait, tête, consignes de la fiche, chaque outil, chaque
compétence, chaque collègue qu'il peut solliciter, chaque règle d'action. Une partie que la fiche ne
change pas n'est pas montrée et reste telle quelle, même si vous l'avez modifiée. Chaque partie
changée est dans l'un de ces états :

| État | Ce que la mise à jour en fait |
|---|---|
| Reportée | Vous ne l'avez pas modifiée depuis l'installation : la nouvelle version la remplace. |
| Déjà ainsi | Le collègue a déjà la nouvelle valeur : rien ne change. |
| Conflit | Vous l'avez modifiée autrement : la page montre la version installée, la vôtre et la nouvelle, et vous choisissez. **La vôtre est cochée d'avance : sans choix, elle reste.** |
| Pas accordée | La fiche ajoute ce que ce déploiement ne peut pas donner (une application pas branchée, une compétence dont le nom est pris, un collègue de l'équipe pas installé) : rien n'est accordé, comme à l'installation. |

**Une mise à jour n'élargit rien en silence.** Un outil, une compétence ou un collègue à solliciter
de plus, une règle retirée ou moins stricte (`hand_off` devenu `ask`, `ask` retiré) élargit ce que
le collègue fait sans demander. Chacune de ces parties porte sa propre case à cocher, requise : la
page ne part pas sans elle. Pour une partie en conflit, la case n'apparaît que si vous prenez la
version de la fiche. À la confirmation, le serveur recalcule tout et refuse la mise à jour entière
s'il manque un seul droit (« Chaque droit nouveau ou plus large doit être confirmé ») : rien n'est
appliqué, la version installée reste.

**Rien n'est écrasé sans être montré.** Le serveur refuse aussi si la fiche ou le collègue ont
changé depuis l'affichage, par exemple un réglage modifié dans un autre onglet (« La fiche ou ces
collègues IA ont changé depuis l'affichage ») : rechargez la page et relisez.

La mise à jour écrit, ensemble ou pas du tout :

- les parties reportées et les conflits que vous avez pris de la fiche ;
- les droits : ceux que la fiche ajoute, marqués `catalogue` ; ceux qu'elle retire, s'ils viennent
  du catalogue. Un droit que vous avez accordé à la main et que la fiche retire est un conflit ;
- les règles d'action : celles de la fiche sont révoquées et réécrites, avec des lignes
  `approval.rule_changed` au registre qui nomment la fiche et les deux versions (`via: "catalogue"`).
  Une règle que vous avez posée vous-même sur ce collègue n'est pas touchée ;
- une compétence que la nouvelle version ajoute, si son nom est libre. Le contenu d'une compétence
  déjà écrite n'est jamais réécrit, même si la nouvelle version le corrige : vous avez pu la modifier
  dans **Administration → Compétences**. La page de la mise à jour le dit ;
- la nouvelle version dans `catalogue_installs` ;
- une ligne `bot.updated` au registre par collègue, avec `via: "catalogue"`, les deux versions, les
  parties appliquées, celles gardées telles quelles, les droits accordés et retirés, les règles
  révoquées et écrites.

Un échec en cours de route n'en laisse rien : ni règle révoquée, ni règle nouvelle, ni droit, ni
réglage, ni version.

**Les collègues d'une équipe se mettent à jour ensemble.** Un collègue que la nouvelle version retire
de l'équipe reste installé, sans équipe : il ne sollicite plus ses anciens collègues, eux ne le
sollicitent plus, et il garde le reste. Une place de l'équipe qu'aucun collègue installé n'occupe
n'est pas remplie par la mise à jour : un collègue que la nouvelle version ajoute n'est pas créé, et un
collègue de l'équipe que vous avez supprimé n'est pas recréé. La page le dit, et les autres ne
reçoivent pas le droit de le solliciter (« Pas accordé »). Réinstaller la fiche ne l'ajoute pas non
plus à cette équipe : l'installation crée une équipe neuve, avec tous les collègues de la fiche.
Aucun chemin n'ajoute aujourd'hui un collègue à une équipe déjà installée.

### Avec le paquet de l'instance

La synchronisation du paquet de l'instance, à chaque démarrage, ne touche qu'aux collègues du paquet
et aux droits marqués `tenant-package`. Un collègue installé depuis le catalogue n'a ni l'un ni
l'autre : un redémarrage ne le modifie pas et ne lui retire aucun droit. Si le paquet livre un
collègue au rôle proche (même place, même nom ou même titre), la page de la fiche le signale sans
refuser l'installation : les deux coexistent.

### Le format d'une fiche

Une fiche reprend le format des collègues du paquet de l'instance (`agents:`, `skills:`), et ajoute
un identifiant, une version, une description, les applications et les règles d'action :

```yaml
id: suivi-subventions          # le nom du fichier, sans .yaml
version: 1                     # un entier, qui augmente à chaque changement de la fiche
description:
  name: Suivi des subventions
  avatar_seed: tete-02
  summary:                     # ce que fait le collègue, en trois lignes au plus
    - Tient à jour le tableau de suivi des dossiers de subvention, dans Grist.
  reads:                       # ce qu'il lit sans demander
    - Les tableaux Grist des organisations accessibles à la personne.
  after_approval:              # ce qu'il ne fait qu'après validation (liste vide s'il n'écrit rien)
    - Ajouter un dossier au tableau de suivi.
agents:
  - id: suivi-subventions      # sa place dans la fiche, pas son identifiant une fois installé
    name: Suivi des subventions
    title: Suivi des dossiers de subvention
    role_description: Tient le tableau de suivi des dossiers de subvention.
    avatar_seed: tete-02
    type: built-in
    system_prompt: >-
      Tu es le collègue IA qui tient le suivi des dossiers de subvention…
    applications:
      - type: grist            # le type de l'application dans le catalogue des applications
        tools: [list_documents, list_tables, read_records, add_records, update_records]
    action_rules:
      - tool_ref: grist/add_records
        behaviour: ask
    starter_suggestions:
      - title: Lire le tableau de suivi
        message: Ouvrez le tableau de suivi des subventions dans Grist… Ne modifiez rien.
        tools: [grist/list_documents, grist/list_tables, grist/read_records]
```

- **Les applications** se désignent par leur type dans le catalogue des applications, jamais par
  une adresse ni par une variable du déploiement : une fiche ne lit pas `${NOM}`, qui y reste tel
  quel. Quand le catalogue des applications connaît la liste complète des outils d'une application
  (Grist), un outil qu'elle n'a pas écarte la fiche.
- **Seules les applications que l'administration ou le déploiement font tourner** : `grist`,
  `lasuite-docs`, `lasuite-drive`, `messagerie`, `albert`, `searxng` et `routines`. Une autre
  écarte la fiche. Parallel, Exa et Firecrawl, hors de l'Union européenne, que le serveur n'ouvre
  que si l'exploitant les nomme dans `OPENBOT_WEB_RESEARCH_VENDORS`, sont refusés avec cette raison.
  Google Drive, Notion et Microsoft 365, d'éditeurs américains, le sont aussi, même ouverts par un
  administrateur. Une application ajoutée plus tard au catalogue des applications n'entre dans une
  fiche que par une décision écrite dans `server/src/catalogue/fiches.ts`.
- **Un collègue de fiche est intégré** (`type: built-in`) : une fiche ne porte pas l'adresse d'un
  collègue externe.
- **Une équipe** : `can_ask` ne nomme que des collègues de la même fiche, comme dans le paquet.
- **Les compétences** : `skills:` livre celles de la fiche, au format de `skills.yaml`, et un
  collègue ne reçoit que celles de sa fiche.
- **Un champ que le format n'a pas écarte la fiche**, et la raison le nomme, jusque dans une
  compétence (`skills:`) ou une proposition (`starter_suggestions`) : une règle glissée dans une
  compétence n'est pas ignorée, elle écarte la fiche. Il n'y a ni champ pour « Vigilance
  renforcée », ni pour les réglages d'équipe des validations, ni `team_lead`.

### Les règles d'action d'une fiche

Chaque collègue peut porter une liste `action_rules`. Une règle a la forme d'une règle de l'équipe
sans collègue : l'outil (`tool_ref`, par exemple `grist/add_records`, ou un motif avec `*`), l'effet
(`effect`) et la portée (`scope`), `*` par défaut, et ce qu'elle fait (`behaviour`). L'installation
l'écrit dans les [règles de l'équipe](#règles-de-léquipe), pour le collègue installé : elle vaut pour
toutes les personnes. Avant d'écrire, l'installation revérifie chaque règle, et une règle qui
élargirait l'arrête au lieu d'être écrite.

**Une fiche ne peut que resserrer.** `behaviour` vaut `ask` (demander une validation) ou `hand_off`
(la personne le fait elle-même), écrit tel quel. `allow` et `pre_approved` élargiraient : une règle
de l'équipe qui autorise fait passer sans carte une écriture ordinaire quand la vigilance
renforcée est désactivée. Une règle qui porte un autre champ (`bot_id`, `account`…) est
refusée aussi.

### Une fiche écartée

Une fiche qui ne suit pas le format, ou dont une règle élargit, est **écartée en entier au
démarrage**. Le serveur démarre quand même : une fiche fautive ne prive pas l'instance de son
serveur. L'écran Catalogue la montre écartée, avec sa raison, sans proposer de l'installer. La raison
n'existe qu'en français. Le journal la dit aussi, par une ligne JSON de type
`catalogue-entry-skipped` :

```json
{"type":"catalogue-entry-skipped","file":"suivi-subventions.yaml","entry":"suivi-subventions","reason":"Fiche écartée : la règle 2 autorise grist/add_records sans validation. Une fiche ne peut que demander une validation ou laisser la personne le faire elle-même."}
```

Dans une équipe, la raison nomme le collègue : « la règle 1 de « Coordination des subventions » ».
Une faute que relève le lecteur du paquet (un champ obligatoire manquant, par exemple) garde sa
phrase en anglais, entre parenthèses. Un dossier `catalogue/` absent donne un catalogue vide.

L'écran revérifie chaque règle : une fiche dont une règle élargirait et qui passerait quand même le
chargement est écartée seule, avec la même raison. Elle ne s'installe pas, et le reste de l'écran
s'affiche.

**Une proposition de première tâche qui ne fait pas que lire** est écartée seule, comme dans le
paquet de l'instance : la fiche reste installable. Une proposition qui demande un outil que la fiche
ne donne ni à son collègue ni à un collègue qu'il peut solliciter l'est aussi : personne ne
pourrait la faire. Le journal le dit par une ligne `starter-suggestion-skipped`, qui porte
l'identifiant de la fiche (`entry`). La page de la fiche montre une proposition écartée avec sa
raison.

Une proposition déclare tous les outils dont elle dépend, même ceux d'un collègue qu'elle consulte.
Celle de Coordination des subventions demande au suivi de lire le tableau : elle déclare les
lectures de Grist (`grist/list_documents`, `grist/list_tables`, `grist/read_records`).

**Les collègues installés à l'accueil** (#895). Une installation visible peut apparaître dans
la sélection courte même si aucune de ses tâches n'est disponible. La mention **(catalogue)**
distingue les homonymes. Une fiche dont la version installée diffère de la version livrée
ne propose pas de première tâche.

Si une proposition d'équipe manque, vérifiez qui doit effectuer chaque lecture. La fiche doit
permettre d'identifier un seul lecteur pour chaque outil, dans la même installation. Vérifiez
ses droits, les accès du service et, pour une consultation, le droit de le solliciter.
Un droit accordé à un autre membre ne suffit pas. L'accueil ne crée aucun accès.

Le catalogue livré est vérifié par la suite de tests : chaque fiche livrée se charge sans être
écartée, et aucune de ses propositions ne l'est. Une fiche fautive est donc arrêtée avant d'être
livrée.

## Écrans masqués

**Disponible.** Escouade ne montre pas les écrans d'OpenBot qui proposent une fonction qu'il ne retient
pas (`docs/configuration.md`, en tête) tant que le déploiement ne l'a pas configurée. Chacun revient
dès que le serveur la dit configurée.

Ceux qui n'ont d'effet qu'avec l'application de bureau ou l'application mobile, qu'Escouade ne livre
pas :

- **Paramètres → Cet ordinateur** : une adresse tapée ou un ancien lien ramène aux paramètres ;
- **Administration → Ordinateurs → Dossiers de cet ordinateur** ;
- **Paramètres → Notifications → Vos appareils** et **Envois récents** : ils reviennent dès qu'un
  canal est configuré (Slack, Microsoft Teams, SMS, ou notifications sur téléphone autorisées par
  `OPENBOT_EXPO_PUSH`), ou pour montrer un appareil déjà inscrit, qu'on peut alors retirer, ou un envoi
  passé ;
- **Administration → Autorisations → Local computer access** : elle ne revient que dans l'application
  de bureau.

Côté serveur, les dossiers de l'ordinateur ne sont plus servis du tout (#181) : le courtier qui les
ouvrait à l'application de bureau n'est plus construit, `/api/host-access` répond 404, et aucun outil
`host_*` (« lister les dossiers de l'ordinateur », lire, écrire, lancer une commande) n'entre dans la
liste d'outils d'un collègue IA. Une validation en attente qui nommait un de ces outils est refusée
quand on l'autorise. `OPENBOT_DESKTOP_HOST_TOKEN` n'est plus lue, et `docker-compose.yml` ne la
transmet plus. **Administration → Ordinateurs** lit ce 404 comme « pas de bureau » : la section
**Dossiers de cet ordinateur** reste masquée, sans message d'erreur, et la page ne relance plus la
route.

Le code du courtier reste jusqu'au retrait du bureau, et il garde les refus des validations. Une
commande dont la carte de validation masquerait un secret (`curl -H "Authorization: Bearer …"`,
`API_KEY=… python3 export.py`) y est refusée avant la porte, quelles que soient les règles et que le
réglage des commandes demande ou laisse faire, comme sur l'ordinateur du collègue IA (#800, suite de
#794) : **Autoriser une fois** l'aurait lancée sur l'ordinateur de l'agent avec le secret en clair.
**Jamais** refuse d'abord, avec sa propre phrase. Rien ne part au bureau, et la ligne
`computer.action_refused` garde la commande avec le secret remplacé par `[private value]`, sous
`refusal: secret_hidden_on_card`. Toute ligne d'une commande sur l'ordinateur de l'agent la garde
ainsi masquée. Une écriture de fichier n'est pas refusée : le fichier reste dans le dossier partagé,
sur l'ordinateur de l'agent, et la ligne n'en garde que le chemin. Dans un dossier synchronisé
(OneDrive, Nextcloud), il part pourtant au service de synchronisation, sans autre carte que celle
de l'écriture (`docs/approvals.md`, « La carte d'un envoi reconnu »). Une commande ou un fichier de
plus de 2 000 caractères n'est pas refusé : sa carte le montre en entier, dans la conversation comme
dans **Vous attendent**, comme sur l'ordinateur du collègue IA (#804).

Ceux des courtiers d'applications, de Slack et Teams, des SMS et des abonnements :

| Écran | Ce qui le rouvre |
|---|---|
| **Paramètres → Configuration**, lignes « More apps » et « Slack and Teams » | `COMPOSIO_API_KEY` ou `ARCADE_API_KEY` pour la première ; `OPENTAG_SHARED_SECRET` et `OPENTAG_URL` pour la seconde. Sans elles, ni ligne, ni pastille dans la barre latérale. Configurée, la ligne dit qu'elle est prête, sans lien. |
| **Administration → Applications → Plus d'applications**, et les répertoires des courtiers (`/admin/plugins/composio`, `/admin/plugins/arcade`, et leurs équivalents sous `/connections/browse/` dans l'édition personnelle) | Un courtier configuré (`COMPOSIO_API_KEY` ou `ARCADE_API_KEY`). Sans lui, une adresse tapée ramène à la liste. |
| **Fiche d'un collègue IA → Vous joindre**, et sa page | Slack et Teams (`OPENTAG_SHARED_SECRET`, `OPENTAG_URL`) ou les SMS (`TWILIO_*`). Les notifications sur téléphone ne comptent pas : la page ne les propose pas. Sans canal, une adresse tapée ramène à la fiche. |
| **Paramètres → Notifications → Où vont les nouvelles** | Un canal : Slack et Teams, les SMS, ou les notifications sur téléphone (`EXPO_PROJECT_ID` et `OPENBOT_EXPO_PUSH`). Plus aucun lien ne renvoie à la documentation d'OpenTag. **Points de suivi** reste, et la description de la page ne promet plus de choisir où recevoir les nouvelles. |
| **Administration → Autorisations → Add Bots to Slack and Teams** | Slack et Teams configurés. La valeur enregistrée reste en base ; l'écran ne la montre pas et ne la compte pas parmi les exceptions par rôle et par groupe. |
| **Administration → Fournisseurs**, sources « Abonnement ChatGPT » et « Abonnement Claude » | Rien. Le serveur ne les annonce plus (#181) : `CLAUDE_CODE_OAUTH_TOKEN` et `CHATGPT_AUTH_FILE` ne sont plus lues. Posées, elles ne font plus refuser le démarrage : le serveur les retire de l'environnement, démarre sur la clé de son fournisseur de modèles et les nomme dans un avertissement (`variables-bureau-mobile-ignorees`, #206) ; retirez-les de la configuration. |
| **Paramètres → Apparence → Skin** (OpenDots, OpenDuet, OpenFuse) | Rien : les habillages sont masqués sans condition, puis retirés (#200). Un habillage gardé sur le compte se lit comme l'apparence standard, et une adresse `/s/…` propre à un habillage ramène à l'accueil. |
| Écrans de l'édition personnelle (`/settings/credentials`, `/settings/computer`…) | `OPENBOT_EDITION=personal` seulement, comme avant. |

Si le serveur ne répond pas, ces écrans restent affichés comme avant, avec le message d'erreur, sauf
**Local computer access** et les habillages, qui ne dépendent pas de sa réponse. Tant qu'il n'a pas
répondu, **Vous joindre**, **Où vont les nouvelles** et **Add Bots to Slack and Teams** attendent sa
réponse plutôt que d'apparaître puis de disparaître.

Les pages d'apprentissage ne sont pas concernées.

## Consulter le registre

**Disponible.** **Administration → Registre** liste ce qui a été permis, refusé ou a échoué, avec pour chaque
refus la règle en cause. Le registre s'exporte en JSON ou en CSV, avec les mêmes filtres que la liste.

**Disponible.** **Ajouter un filtre → Lancé par** choisit ce qui a lancé le tour : une personne, une
tâche programmée, un autre collègue IA (un relais), une consultation entre collègues IA, un
objectif, une source de mémoire ou le produit lui-même. **Une consultation entre collègues IA**
(#711) retrouve les lignes du tour d'un spécialiste qu'un collègue IA a consulté, par exemple les
lectures faites pour relire une note. La liste et l'export demandent alors `initiatorKind=consultation`
au serveur. Une question au registre qui vise cette origine pose la même puce. Le filtre ne fait
rien lire de plus que la liste sans filtre : sur une instance à services, le texte d'un relais ou
d'une question reste retiré (#631, #771).

**Disponible.** La vue **Sans témoin** réunit ce qui a tourné sans personne pour le suivre : une
tâche programmée, un relais entre collègues IA, une consultation entre collègues IA, un objectif et
une source de mémoire. La colonne **Lancé par** les écrit en couleur d'avertissement, et la consigne
d'une question au registre donne la même liste au modèle quand on lui demande ce qui a tourné sans
personne pour regarder. La consultation en fait partie depuis #945 : elle tourne comme ce qui a
lancé la demande, une personne dans sa conversation, qui voit sa carte, ou une tâche programmée sans
elle, et sa ligne du registre ne garde pas cette origine. La vue la compte donc toujours, comme le
relais.

**Disponible.** **Exporter en CSV** prend toute la période du filtre, sans plafond (#549) : le
navigateur télécharge le fichier au fil de l'eau, quelle que soit sa taille. Le registre inscrit
qui a lancé l'export et avec quels filtres (`audit.export_started`), puis, à la fin, le nombre de
lignes et l'empreinte SHA-256 du fichier (`audit.exported`). Pour vérifier un fichier reçu, comparer
`sha256sum <fichier>` à cette empreinte (voir le [guide du RSSI](rssi.md#le-registre-daudit)). Un
export interrompu s'inscrit `complete: false`, sans empreinte.

**Conservation.** `AUDIT_RETENTION_DAYS` fixe la durée de conservation du registre, en jours (au
moins `1`) ; la purge supprime les lignes plus anciennes. Non posée, le registre est conservé sans
limite. La base refuse toute autre modification ou suppression d'une ligne.

**Disponible.** **Protection du registre** (#549). Tant que le registre n'est pas protégé, le compte
de base de données de l'application, qui possède la table, peut passer outre. La section
« Intégrité du registre », en bas de **Administration → Registre**, dit s'il l'est, et sinon pourquoi.
Le serveur l'écrit aussi au démarrage (`registre-non-protege`). La protection se pose hors de
l'application, par les scripts de `server/sql/registre/` : voir
[Protéger le registre](rssi.md#protéger-le-registre). Protégé, le registre garde au moins la durée
écrite à la protection, quelle que soit `AUDIT_RETENTION_DAYS`.

**Disponible.** **Quand le registre est en panne** (#549). Un changement ne se fait pas sans sa
trace : créer ou modifier un collègue IA, le reprendre, le réinitialiser, supprimer une
conversation, créer ou réactiver une routine, relier un compte ou une messagerie, et, sur
**Administration → Contrôles**, ouvrir une permission, changer un réglage, poser ou retirer une
politique réseau (#909), et, sur **Administration → Personnes**, nommer une personne administratrice
ou lui retirer ce rôle (les permissions se règlent par rôle : redevenue membre, elle peut avoir ce
qui était fermé aux seuls administrateurs), ou lui rendre l'accès (#909), connecter un Recorder
(#909 : l'extension dit qu'OpenBot n'a pas pu connecter le navigateur, et son code reste valable),
poser une clé sur **Administration → Identifiants** ou la remplacer (#909 : la clé qu'elle devait
remplacer reste la seule vivante ; un accès à la messagerie ou à l'agenda posé par script aussi),
enregistrer ou effacer ses consignes permanentes (#909), et, au **Banc d'essai** ou sur
**Administration → Composants d'interface**, accorder un composant à un collègue IA, lui donner une
fonction de données, le publier, enregistrer son brouillon (#909 : la page d'un composant ne dit
pas encore pourquoi, elle garde l'état d'avant), installer une fiche du catalogue ou la mettre à
jour, ses règles d'équipe comprises (#909 : rien n'est installé ni changé), prendre la main sur
l'ordinateur d'un collègue IA, la lui rendre, ou taper dans sa page le secret qu'il demande (#909 :
la main n'est pas prise, et le collègue IA reste arrêté sur sa demande d'aide jusqu'à **Annuler la
demande** ou à son expiration, dix minutes après ; ou la personne garde la main ; ou rien n'est
tapé ; l'écran affiche « Impossible de changer la main » sans dire pourquoi, et le refus d'un
secret s'affiche en anglais), et, sur **Administration → Validations** comme dans **Paramètres →
Validations**, relâcher un réglage (couper la vigilance renforcée ou la relecture automatique,
rouvrir une catégorie, rendre ou couper les règles personnelles des membres : coupées, celles qui
demandaient ou laissaient la main ne retiennent plus rien), poser une règle, la modifier, révoquer
une règle de l'équipe, ou une des siennes, qui demande, laisse la main ou n'agit que si c'est déjà
autorisé, enregistrer des règles depuis une phrase ou les consignes de la relecture automatique
(#909 : rien ne change, et un enregistrement qui ferme et ouvre à la fois n'est pas fait du tout),
et répondre « Autoriser » ou « Je l'ai fait moi-même » à une demande d'un collègue IA (#909 : la
demande attend toujours et l'action ne part pas ; depuis Slack ou Teams, la réponse le dit et
renvoie vers Escouade).
La personne lit « Ce changement n'a pas été fait : le registre d'audit n'a pas pu l'inscrire.
Réessayez dans un instant, ou prévenez un administrateur si cela se reproduit. », et le journal du
serveur porte `changement-refuse-sans-trace`. Une demande de connexion à un site n'est pas ouverte
(#909) : la carte de la conversation affiche le refus du serveur, en anglais pour l'instant. Après
une connexion faite à un site, enregistrer l'identifiant ou donner l'accord de connexion attend
aussi le registre (#909) : la personne reste connectée, et l'identifiant ou l'accord n'est pas
enregistré ; la réponse a sa propre phrase, que le formulaire n'affiche pas encore. Un code de
liaison de Slack ou Teams refusé reste valable, et la messagerie répond qu'il marche encore ; une
vérification par SMS refusée se recommence (#909). Un collègue IA qui passe du travail à un autre
ne le passe pas : il lit que rien n'est parti, et dans un groupe une ligne de la conversation le
dit. Les gestes d'arrêt se font quand même : mettre en pause ou supprimer un collègue IA (installé
par une fiche du catalogue aussi, ses règles d'équipe révoquées avec lui, #909), le rendre privé,
désactiver ou supprimer une routine (aussi quand un collègue IA la désactive en la modifiant),
retirer un lien de messagerie, révoquer un accès, fermer une permission (« non », ou retirer
l'accord d'un groupe), rendre l'authentification unique obligatoire, retirer une personne avec ses
comptes reliés (les lignes que le registre n'a pas pu inscrire sont comptées dans l'alerte de la
page, comme pour ses connecteurs et ses Recorders), retirer un fournisseur d'identité, délier son
propre compte relié, déconnecter un Recorder, ou le voir finir avec la connexion de la personne à
OpenBot (#909), effacer son navigateur ou celui d'un collègue IA, arrêter un ordinateur ou le
remettre à zéro, depuis le collègue IA comme depuis **Administration → Ordinateurs** (#909),
retirer un composant à un collègue IA, lui retirer une fonction de données, le dépublier, supprimer
un composant du Banc d'essai (#909), supprimer un identifiant enregistré, retirer un accord de
connexion, annuler une demande de connexion (#909 : le tour du collègue IA reprend), la
suspension d'un accord dont le collègue IA a changé (#909), et, dans les validations, un réglage
qui ne fait que fermer, une règle seulement resserrée (« Autoriser » vers « Demander »), révoquer
une règle de l'équipe, ou une des siennes, qui autorise, retirer une autorisation donnée pour une
conversation ou refuser une demande d'un collègue IA (#909 : la réponse compte la ligne manquée, que
l'écran n'affiche pas encore). Une demande d'aide sur
l'ordinateur d'un collègue IA, son annulation, la demande d'un secret par le collègue IA, ou
« Prendre la main pour terminer » une connexion à un site se font aussi (#909) : ils n'ouvrent
rien, et leur ligne s'écrit au mieux. La ligne manquée d'un geste d'arrêt part au journal du
serveur, sans la requête ni ses valeurs. Un navigateur effacé, un ordinateur arrêté ou remis à
zéro : la réponse compte les lignes manquées (`notRecorded`), et un navigateur effacé le dit à la
personne, à côté de « Navigateur effacé ». Registre en panne, un navigateur effacé qui était ouvert
ne s'ouvre pas de nouveau tout seul : connecter son Recorder est un changement. La personne le
rouvre quand le registre est revenu. Quand un tel geste arrive avec d'autres changements, il est
fait, et seul le reste est refusé : la personne lit « Le collègue IA est maintenant privé. Le reste
du changement n'a pas été fait », et l'écran le montre privé. Un lot de permissions décrit en une
phrase fait exception : s'il ferme et ouvre à la fois, il est enregistré entier ou pas du tout,
fermetures comprises, car à moitié enregistré il retirerait la permission à tout le monde. La
connexion d'une personne à OpenBot se fait aussi, accès de secours compris : un registre en panne
n'enferme personne dehors. La liste complète est dans le
[guide du RSSI](rssi.md#le-registre-daudit).

**Disponible.** Sur une instance à services (#631), le registre ne rend le texte d'aucun relais,
même entre deux collègues IA de la même personne, quelle que soit la date de la ligne. Il ne rend
pas non plus le texte d'une question qu'un collègue IA pose à une personne, même quand elle est
seule à la lire (#771) : la ligne n'en garde que la longueur. D'une compétence écrite par une autre
personne, **Administration → Compétences** montre le titre, le résumé et les outils, pas les
consignes. L'administrateur ne la pose sur aucun collègue IA : il peut seulement la retirer de ceux
qui la proposent ; son autrice la pose sur les siens. Elle ne va qu'aux tours des personnes des
services de son autrice (#775), même par un collègue IA que l'administrateur rend public : il garde
ce droit, mais une personne d'un autre service ne la voit pas dans le menu `/`, et son tour n'en
reçoit rien. L'administrateur non plus, s'il n'est pas de ces services : sur la page du collègue IA
de l'autrice, **Ce qu'il peut utiliser** ne la lui montre pas. Il la retrouve sur **Administration →
Compétences**. Voir le [guide du RSSI](rssi.md#cloisonnement-entre-services).

**Disponible.** Ce que la carte de validation masque, le registre ne le garde pas non plus (#794,
#800, #803, #818). Une valeur qui ressemble à un mot de passe, une clé ou un jeton (`?token=…`,
`api_key=…`, `Bearer …`) y est remplacée par `[private value]`, dans toutes les lignes d'une même
action :

- les lignes de la porte des validations (`approval.evaluated`, `approval.person_decided`), pour la
  page, le fichier, la commande et le dossier qu'elles nomment ;
- les lignes de l'ordinateur du collègue IA (`computer.*`), pour la page, la commande, le nom de
  l'élément et le chemin du fichier ;
- les lignes d'un dossier de l'ordinateur de l'agent, pour le dossier, le fichier et la commande.

Un clic sur une page dont l'adresse porte un jeton se lit donc
`https://intranet.exemple.fr/rapports?token=[private value]` dans chacune de ses lignes, à l'écran,
à l'API et à l'export CSV. Le masque prend tout ce qui suit le nom du secret jusqu'à un espace ou un
`;` : la ligne perd aussi les paramètres d'après (`&page=2`). L'essai d'une règle d'équipe et le
banc des consignes de la relecture automatique nomment l'action de même, et décident comme avant.

**Disponible.** Les lignes écrites avant ces changements, la portée d'un dossier et les messages
d'erreur sont masqués aussi (#818) :

- **Les lignes d'avant.** Elles ne sont pas réécrites : elles gardent le secret en base. Le registre
  les rend masquées, à l'écran, à l'API, à l'export CSV, dans « Ce qui se passerait », l'essai
  d'une règle et l'aperçu d'une liste réseau, et dans le rapport des refus qu'un composant peut
  afficher. Ce rapport masque aussi la raison d'un refus d'un composant ou d'un collègue IA qui
  décline, que l'écran du registre montre telle quelle (#827).
- **La portée.** Pour un fichier, c'est le dossier de son chemin : `exports/api_key=…/rapport.csv`
  se lit `exports/api_key=[private value]` dans les lignes de la porte, et dans la ligne qui dit
  qu'une personne a retiré un accord donné pour la conversation. Les règles et les accords gardent
  la portée entière, qui est leur clé : un « Toujours autoriser ici » pour un dossier ne sert pas à
  un autre dossier dont seule la clé diffère. L'essai d'une règle d'équipe lit la portée masquée :
  une règle sur `exports/*` s'y rejoue comme à la porte, une règle qui nomme la clé elle-même non.
  Une règle que vous tapez, ou qu'une personne tape, garde au registre la portée telle qu'elle a été
  tapée.
- **Les messages d'erreur.** Quand une action de l'ordinateur échoue ou est refusée, le message gardé
  au registre (`failure`, `reason`) est masqué de même, même s'il cite l'adresse ou la commande. Le
  collègue IA reçoit le message entier. Une phrase écrite par Escouade elle-même reste telle quelle,
  et la colonne « Décision » la traduit : ainsi le refus d'une action qui cache un secret, qui cite
  en exemple `password=…` et `token: …`.

Le masque ne prend que ce qui a la forme d'un secret : un jeton nu dans une adresse
(`/partage/3f9c…`) reste lisible, au registre comme sur la carte. Depuis #844, cette forme est plus
large, et le masque prend ce qu'il laissait lisible avant : un nom lu mot par mot
(`AWS_SECRET_ACCESS_KEY=…`, `pwd=…`, `private_key=…`, `mdp=…`), un nom entre guillemets
(`"password": "…"`), `:=`, `=>`, `define('DB_PASSWORD', '…')`, toute la valeur (une phrase de passe
entre guillemets, un bloc YAML, une valeur de repli après `||` ou `or`, même à la ligne suivante,
un commentaire en fin de ligne), les en-têtes `Authorization` et `Cookie`, la valeur d'une option
(`docker login --password …`, `sshpass -p …`, `mysql -p…`, `curl -u compte:…`), le mot de passe
d'une adresse (`https://compte:…@hôte`), un secret dans une phrase (« mon mot de passe est … ») et
un jeton d'une forme connue (`ghp_…`, `AKIA…`, un JWT, une clé privée). Ce qu'il masque, il le
refuse avant la carte. Règle du pilote : dans le doute, on masque et on refuse. Des textes sans
secret sont donc refusés aussi (« Le mot de passe : 12 caractères au moins »,
`postgres://user:password@localhost`), et la carte masque une expression enchaînée jusqu'au bout.
Une valeur qui ne porte que des variables passe (`curl -u $USER:$PASS`,
`Authorization: token $GITHUB_TOKEN`). Le détail est dans `docs/approvals.md`, « Les trous du
masque ».

Depuis #483, il ne prend plus ce qui n'a que cette forme, et ce qui n'est pas masqué n'est plus
refusé avant la carte : un nom connu qui ne nomme pas de secret (un champ `max_tokens`,
`next_page_token`, `passengers` ou `bypass` ; `$skiptoken=…` d'une page de résultats de Microsoft
Graph, `pageToken=…`), une valeur qui ne porte qu'un nom ou du code, et le port d'une adresse
(`http://vault-token:8200/`). `bearer` dans une phrase (`git commit -m "fix bearer handling"`)
reste refusé, comme avant #483.
Une valeur n'est permise que si tout le reste de sa ligne est une forme permise, suivie seulement
d'espaces, de guillemets ou de signes fermants : une variable (`… -H "Authorization: Bearer
$API_TOKEN"` en fin de ligne, `DB_PASSWORD: ${DB_PASSWORD}`), un appel ou un membre écrit comme
du code (`password = getpass.getpass()`, `const token = req.query.token;`), un type
(`api_key: str | None = None`). Tout autre signe sur la ligne, une adresse, un opérateur, un
commentaire, une ligne suivante qui commence par un opérateur, `//`, `if` ou `else`, fait retomber sur
le masque d'avant : `curl -H "Authorization: Bearer $API_TOKEN" https://…` reste refusé, écrit
avec l'adresse en premier il passe. Une affectation composée (`token ??= …`, `+=`) se lit comme
`=`. Le registre garde ces adresses et ces commandes telles quelles, comme
la carte les montre. Un vrai secret masqué et refusé avant #483 le reste, même tout près :
`Authorization: Bearer …`, `token=…`, une clé dans une commande `curl`, `export X_TOKEN=…`, un
nom connu avec un mot de plus ou en capitales (`export FB_PAGE_TOKEN=…`, `PAGE_TOKEN=…`), un mot
de passe pointé (`password=Top.Secret`), une déclaration typée qui donne la valeur
(`api_key: str = "sk-…"`), une valeur de repli écrite en clair après du code
(`process.env.TOKEN || "ghp_…"`), `pageToken` dans du code (`const pageToken = '…';`), un jeton
après `bearer` dans une phrase (« Use the bearer token eyJ… »), le jeton de session d'un lien S3
pré-signé (`X-Amz-Security-Token=…`). Un test le vérifie sur plus de huit cents vrais secrets,
contre une copie figée du repérage d'avant. Le masque se repasse jusqu'à ce que le texte ne
change plus : une ligne du registre, remasquée à la lecture, reste la même. Le détail est dans `docs/approvals.md`, « Ce qui n'a que la forme
d'un secret ».

**Disponible.** Un passage de relais refusé dit son motif dans la colonne **Décision**, sous
**Refusé** : un plafond atteint, un collègue IA non accordé, un refus de la personne à la carte de
validation, ou du propriétaire au partage de sa conversation privée (#399). Une question posée par un
collègue IA à un groupe, ou un envoi par une application, que le partage privé a retenu dit aussi le
sien (#409). La liste des motifs est dans le guide du RSSI, « Le registre d'audit ».

**Disponible.** Une décision sur une validation est reprise par le serveur : l'action validée, puis
la conversation qui l'attendait. Si la demande n'existe plus à ce moment (la personne a été
supprimée entre sa décision et la reprise), rien ne peut être fait ni repris : la reprise est close
au premier passage, sans nouvel essai, et le registre en garde une ligne **Close a decision whose
request was deleted** (`approval.resume_closed`), au nom du déploiement. Elle nomme la demande, par
son identifiant, et la personne, jamais ce que la demande contenait. Rien n'ayant été fait, sa
décision se lit **Close (demande introuvable)**, en **Non abouti** : la ligne est dans la vue
**Sans suite** et dans le groupe **Validations** du filtre, jamais dans **Autorisé**.

La boucle de reprise a quatre voies, qui reprennent chacune une décision à la fois : la plus ancienne
due parmi celles des personnes dont aucune reprise n'est en cours. Une voie repasse 2 secondes après la fin de son passage. Une reprise attend la fin du
tour repris, appel au modèle compris : une reprise lente n'arrête que sa voie, et les décisions des
autres personnes passent par les trois autres. Deux décisions d'une même personne ne sont jamais
reprises en même temps : la seconde attend la fin de la première.

Un passage clôt au plus 50 de ces reprises sans demande, puis reprend la plus ancienne décision dont
la demande existe encore. Une décision n'attend donc jamais plus d'un passage derrière des reprises
closes, quel que soit leur nombre ; celles au-delà de 50 sont closes aux passages suivants. Une
erreur passagère (base de données indisponible, délai dépassé) ne clôt rien : la reprise est
retentée 10 secondes plus tard, derrière les décisions déjà dues, et cinq fois au plus.

**Le bail d'une reprise** (#512). Une reprise est prise pour quinze minutes, et ce bail est
renouvelé toutes les cinq minutes tant qu'elle tourne : une action validée plus longue (un envoi, un
relais, une action de l'ordinateur) n'est plus prise pour coupée. Le renouvellement est borné à une
heure : une reprise qui ne rend jamais la main ne garde pas sa ligne pour toujours, et elle est lue
coupée au plus quinze minutes après cette heure. Un renouvellement est une seule écriture en base :
si le serveur s'arrête pendant l'un d'eux, le bail tombe au plus quinze minutes après le dernier
renouvellement écrit, et la reprise est lue coupée, comme s'il s'était arrêté à un autre moment.

**Une reprise coupée** (#457). Le serveur s'arrête pendant une reprise (un redémarrage, une
panne) : elle reste prise jusqu'à la fin de son bail. Au premier passage de la boucle après, ce
qu'elle devient dépend de l'état de sa demande :

- **Rien n'a pu partir** : la demande est encore approuvée ou refusée, sans résultat enregistré.
  L'action ne part qu'une fois, et le tour seulement après l'enregistrement de son résultat. La
  reprise est donc refaite comme un premier essai, sans avis : l'action approuvée est faite une
  fois, et le collègue IA reprend la conversation, ou lit le refus de la personne.
- **Tout était fait**, seule la file ne l'était pas : la reprise est finie, sans rien dire.
- **Pour un objectif, le résultat de l'action enregistré** : la suite d'une validation n'est qu'une
  écriture en base, pas un tour. Elle est refaite : son run est remis en file avec ce résultat, et
  l'objectif ne reste pas « en attente ». Si son run avait déjà été remis en file avant la coupure,
  la reprise est seulement finie : rien n'est dit, et aucun tour n'est lancé à sa place (#512).
  L'objectif se reconnaît à son run qui attend la validation, ou, une fois ce run remis en file, à
  la marque que la reprise écrit juste avant dans sa ligne de la file (`objectifRunId`). Cette
  marque dure autant que la ligne, jusqu'à ce que la coupure ait été lue, même si le run a fini
  entre-temps. Une validation qu'aucun run d'objectif n'a attendue est celle d'une conversation,
  même ouverte au nom d'un objectif, par le tour qui répond à sa question par exemple : validée,
  sa conversation reprend ; coupée après son résultat, elle a pu agir, et c'est le cas suivant.
- **L'action, ou le tour qui reprenait la conversation, a pu agir** : coupée pendant l'action
  validée, ou après l'enregistrement de son résultat. Rien ne dit jusqu'où elle est allée, et la
  refaire pourrait refaire l'action ou ce tour : elle n'est jamais refaite, à quelque essai qu'elle
  soit. Elle est finie, sa demande close (son résultat gardé s'il était enregistré), et le collègue
  IA le dit, dans la conversation, directe ou de groupe, et là où la personne a pu décider (Slack,
  téléphone) : **I was cut off partway through carrying on after your decision, so some of it may
  already be done: check before you ask me again.** Le journal écrit `approval-resume-cut-off`, et
  la ligne de la file garde la raison. Avec plusieurs réplicas, un seul le dit.
  - **Dans un groupe**, la ligne du collègue IA qui attendait la validation, et l'aperçu de la
    conversation, que tous les membres lisent, disent **I was cut off partway through carrying on
    after the decision on my request, so some of it may already be done: check before asking me
    again.** La décision n'était que celle de la personne à qui la demande appartient (#512).
  - **Une routine ou un objectif** dont le run attendait la validation : son run finit en échec,
    avec cette raison, au lieu de rester « en attente » pour toujours. La routine, ou l'objectif,
    repart à son prochain réveil (#512).

**Le dernier recours** (#512). Une reprise coupée de nouveau après son sixième essai (le dernier
qu'a une reprise coupée à son cinquième), ou laissée prise par une erreur de la base, n'est plus
refaite, même si rien n'avait pu partir : un serveur qui tombe pendant une même reprise tomberait
de nouveau, tous les quarts d'heure. Elle est finie d'abord, puis le collègue IA le dit : la phrase
de la coupure si elle a pu agir (l'action partie, ou son résultat enregistré, y compris pour un
objectif, dont le run finit alors en échec), sinon **I couldn't carry on after your decision: I
was stopped every time before doing anything, so nothing was done. Ask me again if you still want
it.** (dans un groupe : **… after the decision on my request … It can be asked again.**). Le
journal écrit
`approval-resume-last-resort`. De même, une reprise dont l'abandon échoue à son dernier essai
(il prévient le collègue IA) reste prise au lieu d'être rendue : son bail passé, elle est lue
coupée, et la personne l'apprend.

Avant, une reprise coupée était refaite à l'essai suivant, même après que le tour avait pu agir ;
coupée à son cinquième essai, puis de nouveau au sixième, ou laissée prise par une erreur, elle
restait prise pour toujours, sans que personne soit prévenu.

**Une reprise refusée par le déploiement** (#663). Avant l'action validée, la reprise vérifie que
le déploiement laisse encore ce collègue IA tourner pour cette personne : capacité « Use Bots », et
modèle dans la liste autorisée. Sinon, rien n'est fait : le refus est enregistré sur la demande,
qui est close, et la conversation ne reprend pas. Une tâche programmée ou un objectif dont le run
attendait la validation finit en échec, avec ce refus pour raison, comme un tour que la même
vérification refuse au départ. La ligne d'un groupe qui l'attendait dit **I could not carry on
after the decision on my request.** Avant, ce run et cette ligne restaient « en attente » pour
toujours.

Une reprise finie, ou arrêtée après ses cinq essais, quitte la file sept jours plus tard (journal
`approval-resumes-purged`). Ce qu'elle a fait, décidé ou clos reste au registre. Une reprise encore
prise n'est jamais purgée, même après un serveur arrêté plus de sept jours : elle sera lue coupée,
et dite (#512).

**Disponible.** La réponse d'une personne à une question de son collègue IA est reprise par le
serveur, une fois : le tour repris peut avoir agi avant d'échouer, et le refaire referait ce qu'il a
fait (#410).

- Le tour repris s'arrête sur une autre action à valider, ou une autre question : ce n'est pas un
  échec. La conversation dit ce qu'elle attend, et la nouvelle demande reprendra la suite.
- La conversation est occupée par un autre tour : rien n'a tourné. La réponse attend, sans
  compter d'essai : 5 secondes, puis une attente qui double jusqu'à une minute, environ neuf
  minutes en tout au plus, comme le run d'un objectif. C'est le cas d'une réponse donnée pendant
  que l'onglet travaille encore, ou pendant une tâche ou un relais dans la même conversation
  (#426). Si la conversation se libère pendant ces attentes, la réponse est reprise une seule
  fois, d'ordinaire dans la minute qui suit, et la personne ne lit aucun échec. Si elle est encore
  occupée au bout de ces attentes, la personne est prévenue de renvoyer sa réponse (point
  suivant). Cela peut arriver après une tâche comme après un onglet : un tour du serveur est
  arrêté à son échéance (cinq minutes au plus), mais il peut garder la conversation le temps de
  finir l'outil en cours, et plusieurs tours à la suite peuvent la tenir plus longtemps.
- Le tour échoue, ou la conversation reste occupée au-delà : le collègue IA le dit, avec la raison
  en mots simples : **I couldn't pick up your answer (…), so please send it again.** L'erreur
  elle-même reste sur la ligne de la file (`last_error`), et au journal (`person-response-error`).
  La tâche de cette conversation n'est plus dite **Au travail**.
- Le serveur s'arrête pendant le tour repris (un redémarrage, une panne) : la reprise coupée n'est
  jamais refaite, puisque le tour a pu agir avant d'être coupé et que rien ne dit s'il l'a fait. Au
  premier passage de la boucle après la fin de son bail (dix minutes après que la réponse a été
  prise), le collègue IA le dit : **I was cut off partway through picking up your answer, so some
  of it may already be done: check before you send it again.** Le journal écrit
  `person-response-cut-off`, et la ligne de la file garde la raison. Avec plusieurs réplicas, un
  seul le dit. Une reprise coupée depuis plus de sept jours part avec la purge, sans avis (#435).

**Après un refus ou une coupure** (#435), la personne peut lire l'avis aux endroits suivants.

- Dans la liste des conversations, en aperçu de la conversation, sauf dans un groupe.
- Dans la liste des tâches, comme prochaine étape, quand la conversation est celle d'une tâche.
- En notification du navigateur, si l'application est hors de vue et que ce collègue IA la prévient
  de chaque réponse. Dans un groupe où il y a d'autres personnes, la notification dit seulement
  « Message non affiché dans l'aperçu. ».
- Là où elle a pu répondre (Slack, téléphone), selon ses préférences de notification.

Après un refus ou une coupure, un onglet resté ouvert cesse d'afficher **… lit votre réponse…**.
Même après rechargement, le fil se termine sur la réponse de la personne.

**Quand la reprise dépasse son délai** (#656), l'avis s'écrit dans le fil de la conversation et
reste visible après rechargement. Il met aussi à jour l'aperçu de la conversation, sauf dans un
groupe. Aucun avis de
délai n'est envoyé dans Slack ou par téléphone. Si la conversation a été effacée, le serveur
abandonne l'avis dès la première tentative de remise et le signale au journal.

**Refus du verrou** (#435). Quand un tour est refusé parce qu'un autre tour tient la conversation,
ou perd le verrou de la conversation en cours de route, la raison dite à la personne est **the
conversation was busy with another reply** : pour une réponse comme ci-dessus, dans la ligne
**I couldn't finish this: …** d'une tâche et sa raison dans la liste des tâches, et dans la raison
d'un point de suivi qui n'a pas pu finir. Le refus est reconnu par son code (`THREAD_BUSY`,
`THREAD_LOCK_LOST`, `THREAD_LOCK_LAPSED`), que la raison enregistrée (`last_error` de la file,
erreur du point de suivi) garde devant le message, jamais par son texte. Depuis que ces refus sont
écrits en français (#106), ils se lisaient **something went wrong during the run** ; un échec
enregistré avant cette version se lit encore ainsi.

**Une tâche dont la conversation est occupée** (#457). Le tour d'une tâche refusé parce qu'un autre
tour tient sa conversation n'a rien fait tourner : il attend, sans compter de run, comme une réponse
et le run d'un objectif (5 secondes, puis une attente qui double jusqu'à une minute, environ neuf
minutes en tout). La tâche reste **Au travail**, et sa conversation ne dit aucun échec, même quand
c'est son dernier run qui attend. Si la conversation reste occupée au-delà, le tour compte comme un
échec : ses runs sont faits, puis le collègue IA dit **I couldn't finish this: the conversation was
busy with another reply.** Avant, une tâche dépensait ses deux runs en dix secondes et échouait,
sans que le modèle ait jamais été appelé.

Pendant qu'elle attend, la tâche ne dérange pas l'autre tour (#512) : sa demande, écrite dans la
conversation au premier essai, n'y est pas réécrite à chaque essai (elle redevenait la dernière
ligne de la conversation pendant que l'autre tour répondait), et le point **Au travail** de l'autre
tour reste allumé. Chaque essai laisse encore sa ligne d'utilisation, comme toute reprise d'une
réponse ou d'un objectif (#308) : elle est écrite à l'admission du tour, avant le verrou.

**Une tâche faite, puis relancée** (#512). Un tour accepté après que la personne a marqué la tâche
faite la rouvre. L'heure de l'acceptation et celle du « fait » sont lues sur la même horloge, celle
de la base : un serveur dont l'horloge avance sur la base ne fait plus lire « accepté avant » un
tour relancé juste après.

Une question close que le même tour repose à l'identique n'est pas rouverte, et rien n'est annoncé
de nouveau à la personne : le collègue IA lit que la question est close, et qu'il ne doit pas dire
qu'elle attend sa réponse. Une question se ferme de trois façons, que ce texte nomme toutes
(#435) : la personne y a répondu (dans la conversation, dans un groupe, ou par sa boîte), l'a
écartée, ou a marqué faite la tâche dans laquelle elle a été posée. Une question encore ouverte,
reposée, attend toujours la personne, comme avant.

La même purge retire les questions qu'un collègue IA a posées à une personne, et leurs réponses,
sept jours après qu'elles sont finies : répondues, écartées, ou closes avec leur tâche (journal
`person-questions-purged`). Une réponse dont la reprise a échoué part sept jours après cet échec,
comme une réponse finie. La réponse reste dans la conversation. Ce qui se lit encore reste :

- une question qui attend la personne ;
- une question dont la réponse est encore en file : en attente de sa reprise, ou finie ou en échec
  depuis moins de sept jours ;
- une question dont la réponse est encore dans sa conversation, directe ou de groupe : tant que la
  conversation garde le message de la réponse, la question reste. Sinon, reposée à l'identique par
  le même tour, elle se rouvrirait, et la conversation prendrait la nouvelle réponse pour
  l'ancienne ;
- les cartes de décision du navigateur (choix, formulaire, validation), finies ou non. La carte
  garde la chaîne de la demande, qu'un nouvel essai de la réponse reprend, même longtemps après.

La purge passe une minute après le démarrage du serveur, puis toutes les heures.

Les tours des conversations de groupe (un message d'une personne au groupe, ou la réponse qu'un
collègue IA y adresse à un autre) quittent la file sept jours après qu'ils sont finis, ou arrêtés à
leurs deux essais (journal `group-turns-purged`, #410). Le message et les réponses restent dans la
conversation : le même message envoyé de nouveau ne relance aucun tour.

Les autres boucles de ménage horaires (les réveils passés, les relais finis, les tours de groupe)
passent elles aussi une minute après le démarrage, puis toutes les heures (#410). Elles
attendaient leur heure : un serveur redémarré plus d'une fois par heure ne les faisait jamais
passer.

### Ce que le collègue IA lit d'un appel resté sans réponse

**Disponible.** Un tour peut s'arrêter avant qu'un appel d'application n'ait rendu sa réponse :
l'agent a appuyé sur **Stop**, la page a été rechargée, le serveur s'est arrêté. Après un Stop, une
écriture déjà partie chez le fournisseur va à son terme, mais sa réponse n'arrive pas dans la
conversation. Au message suivant, le navigateur donne une réponse à chaque appel qui n'en a pas, et
c'est elle que lit le collègue IA (#423) :

- **une écriture**, ou un outil que rien ne dit en lecture seule : « peut-être exécuté »
  (`Maybe run`). Aucun résultat n'est revenu, mais l'action a pu avoir lieu : le collègue IA a pour
  consigne de vérifier avant de la refaire, ou de dire qu'il ne sait pas si elle a été faite. C'est
  une consigne qu'il lit, pas un contrôle (#516, voir « Un contrôle par le code ? » plus bas).
  Avant, il lisait « non exécuté » (`Not run`, « relance-le si tu en as encore besoin ») et pouvait
  refaire une invitation, un brouillon ou un dépôt qui avait eu lieu : deux invitations chez le
  fournisseur ;
- **une lecture** : « non exécuté ». La refaire ne fait rien deux fois.

Une lecture est un outil que la liste des outils du collègue IA marque comme tel, par la règle qui
décide aussi de la carte de validation : tout outil que rien ne dit en lecture seule y est une
écriture. Le navigateur lit cette liste au moment d'envoyer le message, une seconde et demie au
plus ; s'il ne peut pas la lire, chaque appel d'application resté sans réponse est dit « peut-être
exécuté ». Dans la conversation ouverte dans le navigateur, les étapes qu'il exécute lui-même
(l'ordinateur, les cartes, les composants) gardent « non exécuté » : une étape jamais faite parce
que le flux a cassé n'a pas eu lieu. Un Stop pendant qu'une action d'ordinateur partait, et une
action d'ordinateur d'un tour sans navigateur, sont traités plus bas.

**Les outils hors application suivent la même règle (#454).** Dans le doute, c'est « peut-être
exécuté » : un outil qui peut écrire n'est jamais dit « non exécuté » sans preuve qu'il n'est pas
parti.

| Outil | Où il tourne | Sans réponse, le collègue IA lit |
|---|---|---|
| `Bash`, `Write`, `Edit`, `MultiEdit`, `NotebookEdit`, `Task`, `Agent`, `TaskCreate` | le harnais de code (Claude Code) | « peut-être exécuté » : une commande lancée, un fichier écrit, un sous-agent |
| `host_write_file`, `host_run_command` | les dossiers partagés du poste, dont le courtier n'est pas branché dans Escouade (#516) | « peut-être exécuté » |
| `message_bot` (le relais) | le serveur | « peut-être exécuté » : le travail a pu être remis ; dans un tour sans navigateur, « peut-être exécuté, ou encore en cours », avec pour consigne de ne pas le refaire dans ce tour (#516, voir plus bas) |
| `run_subagent` (sous-agent et consultation) | le serveur | « peut-être exécuté » : un sous-agent peut écrire, et le nom ne distingue pas une consultation ; dans un tour sans navigateur, comme le relais (#516) |
| `ask_person` | le serveur | « peut-être exécuté » : la question a pu être posée |
| `remember_personal_fact`, `save_observed_memory`, `forget_personal_memory`, `schedule_follow_up`, `cancel_follow_up` | le serveur | « peut-être exécuté » |
| `create_goal`, `update_goal`, `report_goal_progress`, `run_goal`, `pause_goal`, `resume_goal`, `complete_goal` | le serveur (objectifs) | « peut-être exécuté » : un objectif terminé ne reprend jamais |
| `report_refusal` | le serveur, dans un tour sans navigateur | « peut-être exécuté » : le refus a pu être inscrit au registre |
| `suggest_next_step`, `clear_next_step`, `form_memory` | le serveur (bilan proactif) | « peut-être exécuté » |
| actions de l'ordinateur (`computer_*`, sauf les regards) | le serveur, dans un tour sans navigateur | « peut-être exécuté, ou encore en cours », avec pour consigne de ne pas la refaire dans ce tour et de dire qu'il ne sait pas (voir plus bas) |
| `Read`, `Grep`, `Glob`, `LS`, `WebFetch`, `WebSearch`, `TodoWrite`, `TaskUpdate`, `host_list_folders`, `host_list_files`, `host_read_file`, `recall_personal_memory`, `list_follow_ups`, `list_goals`, `search_tools`, `show_app_access`, `offer_check_in` | lecture, ou rien de laissé derrière | « non exécuté » |

L'outil propre d'un collègue IA externe, que le produit ne connaît pas, garde « non exécuté ».

**Une action d'ordinateur arrêtée en route (#454).** Une action partie vers l'ordinateur quand
l'agent appuie sur **Stop** (un clic, une saisie, une commande, un fichier écrit, une page ouverte)
a pu avoir lieu : le collègue IA lit qu'elle a peut-être été faite, avec pour consigne de vérifier
avant de la refaire. Avant, il lisait « Stopped. », comme si rien n'avait eu lieu. Une action
demandée après le Stop ne part pas, et un regard (une capture ou une lecture de la page, la liste ou
la lecture d'un fichier) arrêté en route n'a rien changé : ils restent « arrêtés ».

**Les tours sans navigateur (#454).** Une routine, une tâche ou une consultation relit la
conversation enregistrée. Un appel que le tour d'avant a laissé sans réponse (arrêté par le Stop ou
par son délai) en était retiré : le collègue IA n'en voyait plus aucune trace et pouvait refaire une
écriture qui avait eu lieu. Un appel qui a pu écrire y est maintenant gardé, avec « peut-être
exécuté » ; cette réponse est écrite une fois dans la conversation. Ici, aucune liste ne dit quels
outils d'application ne font que lire : chacun est dit « peut-être exécuté ». Les autres appels sans
réponse sont retirés, comme avant.

**Une action d'ordinateur dans un tour sans navigateur (#454).** Là, c'est le serveur qui exécute
l'ordinateur. Une action restée sans réponse (un clic, une saisie, une page ouverte, une commande,
un fichier écrit, une demande faite à l'agent) a pu partir vers l'ordinateur avant que le tour ne
s'arrête, par son délai ou par un Stop, et l'ordinateur l'exécute peut-être encore quand le tour
suivant relit la conversation : vérifier ne verrait pas encore son effet, et la refaire la ferait
deux fois. Elle est gardée, avec sa propre phrase : peut-être faite, ou encore en cours. **Le
collègue IA a pour consigne de ne pas refaire dans ce tour une action d'ordinateur arrêtée par le
délai d'une routine, et de dire qu'il ne sait pas si elle a eu lieu.** C'est une consigne qu'il lit,
pas un contrôle : rien n'empêche techniquement un nouvel appel identique. La phrase est écrite une
fois dans la conversation, et les tours sans navigateur suivants la relisent de même. Ce que lit le
navigateur quand l'agent rouvre la conversation avant qu'un tour sans navigateur ne l'ait relue :
voir « Un tour sans navigateur arrêté répond à ses appels en cours » plus bas (#535). À l'écran,
dans la conversation et dans le panneau **Activité**, elle
se lit « …, peut-être fait », avec « Peut-être exécuté, ou encore en cours. Aucun résultat n'est
revenu pour cette action d'ordinateur : le collègue IA a pour consigne de ne pas la refaire. » Un
regard (une capture ou une lecture de la page, la liste ou la lecture d'un fichier) n'a rien
changé : il est retiré.

**Un relais ou un sous-agent dans un tour sans navigateur (#516).** Leur travail peut continuer
après l'arrêt du tour qui les a demandés, comme une action d'ordinateur. Un relais (`message_bot`)
n'écoute pas l'arrêt du tour : coupé pendant l'appel, il peut partir quand même, après le tour,
sauf si une validation ou le partage privé le retiennent, et l'autre collègue IA répond alors plus
tard, dans un message à part. Un sous-agent ou une consultation (`run_subagent`) s'arrête avec le
tour, mais l'appel que son propre tour avait en cours (une écriture chez une application, une
action d'ordinateur, un relais) peut aller à son terme après lui.
Vérifier ne verrait pas encore leur effet. Restés sans réponse, ils reçoivent donc la même consigne
que l'ordinateur : ne pas les refaire dans ce tour, et dire qu'il ne sait pas s'ils ont eu lieu. Ils
se lisent « Peut-être exécuté, ou encore en cours. Aucun résultat n'est revenu, et un relais ou un
sous-agent peut continuer après l'arrêt du tour : le collègue IA a pour consigne de ne pas le
refaire. » C'est une consigne, pas un contrôle. Dans la conversation ouverte dans le navigateur, ils
gardent « vérifiez avant de refaire » : la personne est là, et peut redemander l'action dans le même
tour. Une commande des dossiers du poste (`host_run_command`) n'est pas concernée : leur courtier
n'est pas branché dans Escouade, et aucune commande du poste ne part du serveur.

**La réponse d'un relais coupé, arrivée quand même (#535).** Le collègue IA lit, dans l'ordre : son
appel, la réponse « peut-être exécuté, ou encore en cours » restée sur l'appel, avec sa consigne,
puis, plus bas, la réponse de l'autre collègue IA. Celle-ci lui est présentée comme un message qui
n'est ni de lui ni de la personne : le nom de l'autre collègue IA, le fait qu'elle répond au travail
qui lui a été confié par le relais, puis son texte mot pour mot, entre les marques des données non
fiables. La consigne ne change pas quand la réponse arrive, et la réponse ne la remplace pas : rien
n'est relancé, et le collègue IA lit, sous la consigne, ce que l'autre dit de son travail.

**Un tour sans navigateur arrêté répond à ses appels en cours (#535).** Une routine, une tâche ou
une consultation s'arrête : par son délai, par le Stop de la personne, par une pause ou une
annulation, ou parce qu'elle a perdu son verrou sur la conversation. Avant de rendre la
conversation, le tour répond lui-même à chaque appel qu'il avait en cours et qui a pu agir :
« peut-être exécuté » pour une écriture, « peut-être exécuté, ou encore en cours » pour un relais ou
un sous-agent, avec les consignes décrites plus haut. Cette réponse part dans le flux du tour :
l'onglet qui le suit en direct la reçoit, et elle est enregistrée avec le tour. Au message suivant,
le navigateur la trouve dans la conversation enregistrée et ne répare plus l'appel. Avant, il le
réparait comme une étape à lui, ou lisait la réponse que le runtime donne à un appel arrêté
(« Run stopped by user ») : le collègue IA pouvait refaire une écriture ou un relais qui avait eu
lieu. Une réponse déjà enregistrée pour l'appel n'est pas remplacée ; un vrai résultat arrivé plus
tard la remplace.

Le tour arrêté ne répond pas :

- **à une action d'ordinateur, ni à une autre étape qu'exécutent les outils du tour.** Ils ne la
  lancent qu'à la fin du pas du collègue IA : un pas coupé ne l'a pas lancée, et « non exécuté » est
  vrai. Une action déjà lancée n'est pas interrompue par l'arrêt : elle va à son terme, et son
  résultat entre dans la conversation. Rien ne part après elle : voir le paragraphe suivant (#603) ;
- **à une lecture** : la refaire ne fait rien deux fois ;
- **dans un tour qui attend une validation** : la réponse de l'étape viendra de la reprise.

**Un arrêt pendant qu'un outil du tour s'exécute (#603).** L'arrêt (le Stop de la personne, le délai
du tour, une pause ou une annulation) peut tomber entre deux pas du collègue IA, pendant qu'un outil
du tour s'exécute : une action d'ordinateur, par exemple. Cet outil va à son terme, et son résultat
entre dans la conversation. Puis le tour s'arrête : le collègue IA n'est pas rappelé, et ce qu'il
aurait fait au pas suivant (envoyer un courriel, écrire chez une application) ne part pas. Une étape
demandée dans le même pas et pas encore lancée ne part pas non plus ; elle se lit « Non fait. Le tour
a été arrêté avant cette étape. » Quand c'est la personne qui a arrêté, le collègue IA lit que
l'étape n'a pas été faite parce qu'elle a arrêté le tour, et qu'il ne la refait que si elle la
redemande. Avant, l'arrêt n'atteignait que le pas en cours : l'outil fini, le collègue IA était
rappelé et pouvait encore agir après le Stop, jusqu'à trente pas.

**Un collègue IA externe arrêté depuis le navigateur (#622).** La même règle vaut quand la personne
parle depuis le navigateur à un collègue IA externe (AG-UI ou Mastra), et que son Stop tombe pendant
qu'un outil qui lui est accordé s'exécute sur le serveur : une lecture chez une application, par
exemple. L'outil va à son terme, et son résultat entre dans la conversation. Une étape demandée dans
le même pas et pas encore lancée ne part pas ; elle se lit « Non fait. Le tour a été arrêté avant
cette étape. », et le collègue IA lit qu'il ne la refait que si la personne la redemande. Le
collègue IA n'est pas rappelé pour le pas suivant, et le run finit arrêté. Avant, l'étape du même
pas partait une fois l'outil fini (un courriel, une écriture), et un collègue IA Mastra était
rappelé et pouvait encore agir. Un collègue IA AG-UI n'était pas rappelé, mais le run finissait sur
une erreur (« The operation was aborted. ») au lieu d'un arrêt. Les outils accordés à un collègue
IA externe suivent la même règle dans un tour du serveur (routine, tâche) : arrêté par lui-même (son
délai, une pause), l'étape pas encore lancée y est dite non faite parce que le tour s'est arrêté.

**Une pause avant le démarrage du tour (#665).** Une pause ou une annulation peut tomber pendant
qu'un tour du serveur (routine, tâche) se prépare, avant que le collègue IA n'ait commencé. Le tour
ne démarre pas : le collègue IA n'est pas appelé, et aucun outil ne part. Avant, avec un collègue IA
externe Mastra, le tour démarrait quand même : le collègue IA faisait son premier pas, les outils qui
lui sont accordés étaient exécutés, et il pouvait encore agir au pas suivant. Un collègue IA externe
AG-UI n'était pas atteint, mais sa requête était tentée.

La conversation reste tenue jusqu'à la vraie fin du tour, c'est-à-dire la fin de l'outil en cours.
Au délai, la routine ou la tâche est dite arrêtée, comme avant, au plus tard au bout du délai et de
sa marge de cinq secondes ; mais la conversation n'est rendue qu'à la fin de l'outil en cours. Avant, elle l'était tout de suite,
pendant que le tour continuait. Tant qu'elle est tenue, un message de la personne, une routine ou une
reprise sur cette conversation sont refusés comme pour une conversation occupée. Une reprise après
validation qui trouve sa conversation occupée attend désormais sans compter d'essai, puis reprend la
conversation une fois libre ; avant, elle était retentée toutes les 10 secondes et abandonnée au
cinquième essai. Ses attentes doublent, de 5 secondes à une minute, douze fois au plus (neuf minutes
environ) ; au-delà, ses essais comptent comme avant. L'action validée n'est jamais refaite.

**Un tour arrêté n'est jamais relancé (#603).** Arrêté par le Stop de la personne ou par son délai,
un tour sans navigateur finit « arrêté », une issue à part. Avant, il finissait comme un échec
ordinaire, et l'appelant le relançait : le tour relancé refaisait ce que l'arrêt avait empêché, le
courriel du pas suivant par exemple. Le Stop de la personne n'est pas un échec. Le délai d'une
routine en reste un pour la règle des dix échecs de suite. Désormais :

- **une tâche** : son tour n'est pas relancé (avant, il l'était au bout de 10 secondes). La tâche ne
  se lit pas « en échec » mais « À relire ». Arrêtée par la personne, sa conversation ne dit rien de
  plus. Arrêtée par son délai, elle n'est plus relancée une seconde fois, et la conversation dit
  « I couldn't finish this: the run took longer than N minutes. », comme avant au second essai ;
- **une reprise après validation** : la décision est enregistrée. Si le délai expire pendant la
  suite, l'avis rappelle le résultat de l'action. Il indique si elle a échoué ou si son résultat
  est inconnu. La demande est close et la suite ne repart pas ;
- **une tâche programmée qui attendait la validation** : si la reprise dépasse son délai, son avis
  indique que ce passage est resté inachevé. Le passage est en échec et compte dans les dix échecs
  de suite. La règle qui peut désactiver la tâche s'applique au passage suivant qui échoue. Si la
  personne arrête elle-même la reprise, le passage est sauté ;
- **la réponse à une question** : au dépassement du délai, la conversation indique que le collègue IA
  a reçu la réponse et que certaines actions ont pu aboutir. La réponse reste enregistrée et le
  tour ne repart pas. Aucun avis de délai n'est envoyé dans Slack ou par téléphone ;
- **la reprise après une connexion à un site** (#1856) : au dépassement du délai, le collègue IA le dit
  dans la conversation, et là où la personne reçoit ses avis. Le tour ne repart pas. Le passage de la
  tâche programmée qui attendait la connexion est en échec, au lieu d'attendre encore ;
- **une routine** : arrêtée par la personne, son passage est « sauté », comme celui d'un collègue IA
  en pause, avec pour raison « The turn was stopped, so the routine did not finish. ». Rien n'est
  dit dans la conversation, et la règle des dix échecs de suite ne le compte pas. Arrêtée par son
  délai, son passage est « en échec », avec pour raison « The turn reached its time limit and was
  stopped, so the routine did not finish. », et la règle le compte, comme avant : le premier échec
  est dit dans la conversation, et la routine s'éteint au dixième de suite. Un tour qui atteint son
  délai a tourné tout ce délai, et le referait à chaque passage.

Chacun de ces arrêts écrit une ligne au registre (`agent.turn_stopped`) : « Répondre », non abouti,
« Arrêté avant la fin ». Elle dit le collègue IA, qui a arrêté (la personne, ou le déploiement pour
le délai), le travail (`task`, `approval_resume`, `question_response`, `sign_in_resume`,
`computer_help_resume`, `routine`),
la conversation, et l'identifiant du travail. Rien de ce que le tour disait ou faisait. Les autres tours sans
navigateur (le tour d'un collègue IA dans une conversation de groupe, un message reçu par Slack ou
par téléphone, le run d'un objectif, un point de suivi, une relance programmée) n'étaient pas relancés
et ne le sont toujours pas ; un arrêt s'y lit encore comme un échec, sans cette ligne au registre.
Un relais a son propre lanceur, que ce paragraphe ne touche pas : un relais qui atteint son délai est
retenté une minute plus tard, comme avant.

**La reprise après une connexion à un site passe par la file (#1856).** Quand la demande est close
(connexion faite, annulée ou échue), le serveur enregistre la reprise avec elle, sans migration. Si la
conversation est occupée, la reprise attend comme celle d'une validation (neuf minutes environ au plus).
Un redémarrage pendant cette attente ne la perd pas. Un redémarrage pendant le tour repris l'arrête pour
de bon : rien n'est refait, et le collègue IA le dit une fois le bail de la reprise passé (dix minutes
après qu'elle a été prise), même si le serveur est resté arrêté plus de sept jours. Une reprise finie
quitte la file sept jours plus tard (journal `sign-in-resumes-purged`). Un objectif, lui, est remis en
file avec le résultat. Un échec se lit au journal du serveur (`sign-in-resume-failed`), et ce qui
attendait la connexion passe « en échec ». Si le tour repris, après une validation ou une connexion,
s'arrête sur une autre validation ou une autre connexion, le passage de la tâche programmée attend
celle-ci, et se termine avec elle (#1866). Un passage déjà resté « en attente » avant cette correction le
reste. Une connexion faite avant cette version, et dont la reprise avait échoué, n'est pas rejouée.

**La reprise après une aide dans le navigateur passe aussi par la file (#1868).** Un passage de tâche
programmée, un objectif ou une réponse de groupe arrêté sur une demande d'aide, une main déjà prise ou un
secret met cette demande en veille : le serveur demande à l'ordinateur, toutes les deux à quinze secondes,
ce qu'elle devient. Il ne réveille pas un ordinateur arrêté. La main rendue, ou le secret donné, par la
personne du travail met la reprise en file, qui suit les règles ci-dessus. Annulée, sans réponse au bout de
dix minutes, perdue avec l'ordinateur, ou réglée par une autre personne, la demande ne relance aucun tour :
ce qui attendait est clos, avec la raison (« sauté » si elle est annulée ou réglée par une autre personne,
« en échec » sinon). Cet échec compte dans les dix échecs de suite de la tâche programmée ; la règle qui peut
la désactiver s'applique au passage suivant qui échoue. Un ordinateur qui ne répond plus est attendu un jour. Un redémarrage du serveur ne perd
ni la veille ni la reprise. La file ne porte que des identifiants, jamais le motif, la page ni le secret ;
l'ordinateur garde avec la demande l'identifiant de la personne qui y a répondu, trente jours au plus, sauf
pour la dernière demande, gardée jusqu'à la suivante. Au journal du serveur : `computer-help-watch-error`, `computer-help-resume-failed`, et
`computer-help-purged` pour les lignes finies, retirées sept jours plus tard. Un passage resté « en attente »
d'une aide avant cette version le reste. Un tour qui n'est pas celui d'une tâche programmée, d'un objectif ou
d'un groupe (une tâche confiée, une conversation reprise après une validation) ne reprend toujours pas après
une aide.

Un outil du tour qui ne finit jamais tient la conversation jusqu'au redémarrage du serveur : le tour
arrêté attend la fin de l'outil en cours avant de la rendre. Une action d'ordinateur ne peut pas le
faire : chaque appel à l'ordinateur a une limite de 45 secondes.

Ce qui reste : la réponse et les étapes d'un tour ne sont enregistrées qu'à sa fin, d'un seul bloc. Si
le serveur s'arrête pendant le tour (un redémarrage, une panne), ses appels et leurs réponses sont
perdus avec lui. La demande de la personne, elle, est enregistrée dès que son tour commence, dans le
navigateur (#2012) ou depuis la file des messages en attente (#2050). Au démarrage suivant, le serveur
ajoute à la conversation que la réponse n'a pas été enregistrée avant l'arrêt, et que ce qui était en
cours est peut-être déjà fait. Il ne relance rien. Un message de la
file, envoyé par l'onglet ou par le serveur, ou lu par le collègue IA entre deux étapes, reste aussi
dans la conversation, et la file ne le renvoie pas : avant, elle le renvoyait seule une dizaine de
minutes plus tard, et une action déjà faite l'était deux fois. Une exception : lu pendant une tâche
programmée ou un autre tour que le serveur lance de lui-même, il revient en attente. Un onglet qui suivait le tour en direct garde
ces appels dans sa copie et les répare au message suivant, comme les siens : « peut-être exécuté »
pour une écriture, un relais ou un sous-agent, mais « non exécuté » pour une action d'ordinateur,
qui a pu partir.

**Une étape demandée en même temps qu'une étape qui attend une validation (#535).** Le collègue IA
peut demander plusieurs étapes d'un coup. Quand l'une attend la personne, les autres ont pu
s'exécuter quand même : une écriture qui ne demande pas de validation, ou une action d'ordinateur,
que les outils du tour exécutent avant de s'arrêter. Leur réponse n'entre pas dans ce que le tour
reprend, et la reprise leur répondait « non exécuté » : le collègue IA pouvait refaire une écriture
qui avait eu lieu. À la reprise, chacune reçoit maintenant, sans que rien ne soit relancé :

- la réponse que la conversation enregistrée garde pour elle, si elle en a une ;
- sinon, pour une étape qui a pu écrire, « peut-être exécuté » (« peut-être exécuté, ou encore en
  cours » pour un relais ou un sous-agent). Dans le doute, c'est « peut-être » : une écriture que
  les outils du tour n'ont peut-être pas lancée est dite ainsi ;
- sinon « non exécuté » : une lecture, ou une action d'ordinateur dont aucune réponse n'est
  enregistrée, en général parce que le tour ne l'a pas lancée. Si elle était partie et que sa réponse
  n'est pas encore enregistrée à la reprise (le tour arrêté par son délai pendant qu'elle
  s'exécutait), elle est dite « non exécuté » quand même : un cas rare, qui reste.

Une réponse « non exécuté » enregistrée pour une telle étape n'est pas reprise : c'était une
supposition, pas un constat.

**À l'écran (#454).** L'étape réparée dit à l'agent, dans sa langue, ce qu'on en sait : « …,
peut-être fait » avec « Peut-être exécuté. Aucun résultat n'est revenu, mais l'action a pu avoir
lieu : vérifiez avant de la refaire. », ou « …, non exécuté » avec sa raison. Avant, elle montrait
la réponse écrite pour le collègue IA, en anglais, et se lisait comme faite. Une commande
d'ordinateur arrêtée en route dit « Peut-être exécuté », jamais « Non exécuté », dans la conversation
comme dans le panneau **Activité** de l'ordinateur, où une page ouverte ou un clic arrêté en route
dit « …, peut-être fait » au lieu de « Cela n'a pas fonctionné », et un fichier écrit « Enregistré,
peut-être fait ». Une sous-tâche réparée dit
« Peut-être fait » ou « Non exécuté » au lieu de « Inachevé » ; une consultation réparée est « Non
terminé », l'état d'une consultation que le tour du chef a laissée, au lieu de « En échec ».

Si l'action a lieu plus tard (une validation encore en attente, accordée après coup), son vrai
résultat remplace « peut-être exécuté » dans la conversation. Une demande retirée pendant qu'elle
attendait la personne (elle a coupé « demander avant les changements », ou une règle qu'elle a
enregistrée l'autorise désormais) le remplace aussi : rien n'a été exécuté, et l'étape se lit « …,
non exécuté », avec la raison du retrait. Avant, à égalité avec « peut-être exécuté », la réponse
du retrait cédait au « peut-être » qu'un autre tour avait écrit pendant l'attente (#516). Le
serveur reconnaît « peut-être exécuté » à sa marque (`Maybe run: `), pas à sa phrase entière : une
phrase réécrite dans une version suivante, ou celle que la v0.2.12 a écrite dans les conversations
enregistrées, est remplacée de la même façon (#454). Pour savoir ce qu'un collègue IA arrêté a
fait chez le fournisseur, le registre inscrit chaque appel d'application avec son résultat.

**Un contrôle par le code ? (#516).** « Vérifiez avant de la refaire » et « ne la refais pas dans
ce tour » sont des consignes que lit le collègue IA : rien ne refuse un nouvel appel identique à une
action « peut-être exécutée ». Les files de reprise, elles, tiennent par le code la règle « une
action dont on ne sait pas si elle a eu lieu n'est jamais relancée d'office » : une demande validée
porte un identifiant, consommé une seule fois, et une reprise coupée après l'exécution répond que
son issue est inconnue, sans refaire l'action. Un appel nouveau, dans un tour, n'a pas
d'identifiant de ce genre : on ne le reconnaîtrait qu'à son nom et à ses arguments. Un contrôle sur
ce critère n'est pas retenu :

- un appel identique est souvent voulu : faire défiler la page, appuyer sur Entrée, cliquer de
  nouveau sur « Suivant » ;
- une tâche est la demande d'une personne, exécutée sans navigateur : un contrôle y refuserait une
  vraie seconde demande, comme il le ferait dans le navigateur ;
- le serveur ne sait pas quand une action partie finit sur l'ordinateur, ni quand un relais a fini
  chez l'autre collègue IA : il ne saurait pas quand lever le refus.

Pour savoir ce qui s'est passé, vérifiez au registre, ou chez le fournisseur.

### Suivre une demande dans le registre

**Disponible.** Chaque demande faite à un collègue IA ouvre une **chaîne** : un identifiant que
portent toutes les entrées du registre qu'elle produit (`chaine` dans le `payload`). Sous la décision
d'une entrée, **Suivre cette demande** filtre le registre sur sa chaîne. La liste montre alors ce
que la demande a déclenché, et rien d'autre :

- les consultations (`run_subagent`) et leurs actions ;
- les relais vers un autre collègue IA (`message_bot`), jusqu'au retour de sa réponse ;
- les actions, et les validations : l'avis des règles, la décision de la personne (accord, refus et
  action refusée), l'action validée puis la reprise de la conversation, et le retrait d'une
  validation ;
- les actions d'ordinateur d'une conversation du navigateur, d'un pas à l'autre : chaque outil
  exécuté par l'app relance la conversation avec sa réponse, et cette relance reste dans la chaîne.
  Cela couvre les actions envoyées tout droit au poste (ouvrir une page, lire, l'instantané de la
  page, y compris après une main rendue, faire défiler, cliquer, saisir, fichiers, terminal,
  demande d'aide ou de secret) et les écritures qui passent par une validation, jusqu'à la reprise
  après la décision ;
- un modèle refusé par la liste des modèles (`model.refused`), y compris celui d'un collègue IA
  distant lancé depuis le navigateur, relevé à la fin de son flux, sa réponse déjà rendue, et celui
  du tour sans navigateur d'un collègue IA distant, relevé à son admission (voir
  [Fixer la liste des modèles dans la configuration](#fixer-la-liste-des-modèles-dans-la-configuration)),
  et une adresse d'agent externe refusée (`agent.dial_refused`) ;
- la relance depuis le navigateur qui répond à une carte.

L'adresse `/admin/audit?chaine=<identifiant>` ouvre directement ce filtre, et l'export le reprend.
L'identifiant ne dépend pas de la télémétrie produit, coupée dans Escouade.

Une routine, un point de suivi, une tâche, une conversation de groupe et un suivi programmé
(`schedule_follow_up`) ouvrent chacun leur propre chaîne quand ils tournent. Programmer un suivi
reste, lui, dans la chaîne de la demande.

Pour les actions d'ordinateur, que l'app exécute elle-même, le serveur garde la chaîne de chaque run
du navigateur que le runtime a admis, pour la personne, la conversation et le collègue IA. L'app
nomme seulement le run en cours, et le serveur relit sa chaîne. Une chaîne envoyée par l'app est
ignorée. Un run sans nouveau message de la personne (la relance après un outil) reprend la chaîne
du dernier run de cette personne avec ce collègue IA dans cette conversation. Un message de la
personne ouvre une chaîne neuve. Ces lignes sont retirées au bout d'un jour, par le balayage
horaire.

Restent hors chaîne : les gestes de la personne qui a pris la main sur l'ordinateur (lire l'état de
la main, l'annuler, saisir un secret elle-même), et le refus qu'un collègue IA signale de lui-même
(`report_refusal`). Le `model.refused` d'un collègue IA intégré refusé à l'admission d'un tour sans
navigateur, lui, porte la chaîne de ce tour. Celui d'un collègue IA intégré dont le modèle a quitté
la liste entre une validation et l'action validée porte la chaîne de la demande : le contrôle qui
précède l'action la reprend de la validation, comme la reprise de la conversation. Seule une
validation demandée par une version d'Escouade qui ne gardait pas encore sa chaîne laisse ce refus
hors chaîne.

Reste aussi hors chaîne un cas de **Reprendre la tâche**, le bouton qui reprend une tâche en pause
pendant que la personne a la main. Quand elle rend la main, l'app prend un instantané de la page
sous le dernier run qu'elle a envoyé pour ce collègue IA. Dans la même page (l'attente a été
arrêtée, ou la main était injoignable), cet instantané reste dans la chaîne. Si la page de la
conversation a été **rechargée** pendant la main prise, le dernier run qu'elle a envoyé est celui
de sa reconnexion à la conversation. Le serveur ne garde de chaîne que pour un run qui sert une
demande, pas pour une reconnexion : l'instantané s'écrit hors chaîne. Garder le run qui a demandé
la main dans le navigateur, avec la main en attente, le permettrait, pour cette seule entrée ; ce
n'est pas fait. La relance qui suit, elle, reprend la chaîne de la demande, comme toute relance
après un outil.

Le serveur seul écrit la chaîne : il retire celle qu'un navigateur enverrait. Une relance ne reprend
la chaîne d'une demande de validation que si cette demande est à la même personne et dans la même
conversation. Le filtre lit le `payload` sans index propre, comme les autres filtres du registre.

## Demandes d'accès aux applications

**Disponible.** Quand un collègue IA a besoin d'une application qu'il ne peut pas utiliser
(Microsoft 365, Notion…), la personne qui lui parle voit une carte avec **Demander l'accès**. Sa
demande arrive dans la section **Demandes** de l'administration : en tête de la liste des
applications pour toutes, et sur la page d'une application pour les siennes. Chaque ligne dit ce
qui est demandé (activer l'application, la donner à un collègue IA, connecter le compte d'équipe),
qui l'a demandé et quand.

**La ligne se lit pour le collègue IA qu'elle vise (#657).** Elle dit ce que la valider ferait
maintenant. Une application s'active pour tout le déploiement : activée depuis pour un autre
collègue IA, une demande « Activer … pour … » ne demande plus que le don, et se lit « Donner … à … ».
La valider ne fait alors que donner. À l'inverse, une demande « Donner … à … » dont l'application a
été retirée depuis se lit « Activer … pour … ». La demande elle-même ne change pas : le registre
garde la sorte qu'elle avait à son dépôt.

**Valider ne donne que les lectures.** **Valider** active l'application s'il le faut, puis donne au
collègue IA ses actions en lecture seule, et rien qui envoie, écrit ou supprime. La ligne le dit
avant le clic : « Valider ne donne à … que les actions en lecture seule de … ». Les écritures se
donnent action par action sur la page du collègue IA, sous l'application : la ligne y renvoie. Pour
une application sans action en lecture seule, la validation est refusée et le dit ; la demande reste
en attente.

Un administrateur qui voit la carte d'une application dans une conversation, ou la page d'un
collègue IA, a le bouton **Donner à …** (ou **Activer et donner à …**) à la place de **Demander
l'accès**. Il fait ce que fait **Valider**, et ne donne donc que les lectures. Une ligne sous le
bouton le dit (#657) : « … ne recevra que les actions en lecture seule de … ».

**Un don vaut pour toutes les personnes (#561).** Une application se donne au collègue IA, pas à
une personne : un seul don vaut pour toutes celles qui lui parlent. Dès qu'un collègue IA reçoit une
application, par la validation d'une demande, depuis la page de l'application, par son
propriétaire ou d'office, les demandes en attente des autres personnes pour ce collègue IA et cette
application passent « satisfaites ». Elles quittent la section **Demandes** et ses comptes, et la
carte de chaque personne montre l'étape suivante (connecter son propre compte, ou rien si
l'application est prête). Vous n'avez pas à les valider une à une.

Ne satisfont pas une demande :

- un don à un autre collègue IA, ou d'une autre application ;
- tout don, pour une demande de compte d'équipe (« Connecter le compte … partagé ») : elle attend
  que le compte soit connecté, et se valide à part ;
- un don d'une application hors service (un courtier sans clé, un jeton manquant) : la demande reste
  en attente, et la valider dit ce qui manque.

Les dons d'office (#657) sont ceux que personne ne fait à la main : Routines, que chaque collègue
IA reçoit au démarrage ou à son premier tour, et dans l'édition personnelle chaque application
connectée, donnée à chaque collègue IA quand ses actions sont connues. Ils clôturent les demandes
comme les autres dons. L'import du paquet de déploiement ne donne aucune application (seulement des
compétences et le droit de consulter d'autres collègues IA) : il n'a aucune demande à clore.

Satisfaire une demande ne donne rien de plus : la demande est seulement fermée. Une demande restée
en attente d'une version précédente, alors que le collègue IA tenait déjà l'application, part au
prochain don ou à la prochaine validation qui touche ce collègue IA, même d'une autre application.

**Ce que dit le registre (#597).** La clôture est faite par le système, pas par la personne qui a
donné : la ligne `app_access.satisfied` est lancée par « ce déploiement », sans acteur, et la demande
porte `deployment` comme auteur de sa réponse. Le détail de la ligne, que donnent l'export CSV du
registre (colonne `payload`) et son API, cite le don qui l'a précédée (`after` : qui l'a fait, par
où, quelle application, quelles actions, et la demande validée s'il y en a une). Pour un don
d'office, `via` vaut `defaults`, et `by` la marque du don (`openbot:always-on`,
`openbot:personal-defaults`) ou la personne dont la connexion a fait connaître les actions. Ce don
peut porter sur une autre application, dans le cas de la demande d'une version précédente. Le détail
dit aussi ce que le collègue IA tient de l'application demandée (`held`), en lectures et en
écritures.

**Un accord partiel ferme la demande.** Une seule action donnée suffit, même une écriture : valider
la demande ne donnerait rien de plus, car la validation ne complète pas une application déjà
donnée. La personne ne peut plus redemander, puisque l'application est donnée. Quand `held` n'a
aucune lecture, donnez les lectures sur la page du collègue IA, sous l'application.

**Le don passe d'abord.** La clôture se fait après le don, à part. Si elle échoue, le don reste fait,
répondu et inscrit (y compris la ligne `plugin.grants_changed` des actions enregistrées ensemble).
Le registre inscrit alors `app_access.satisfy_failed`, « Non abouti », avec le nom de l'erreur. Les
demandes qu'elle n'a pas closes restent en attente jusqu'au prochain don ou à la prochaine validation
sur ce collègue IA.

## Brancher Grist

**Disponible en test.** Un collègue IA lit, ajoute et met à jour des enregistrements dans les
organisations Grist de la personne du tour. Une tâche programmée utilise les services de la
personne qui l'a créée. Un administrateur qui utilise le collègue IA suit la même règle.

**Avant de retirer un accès dans Grist**, coordonnez la suspension des écritures avec
l'exploitant. Un droit sur l'espace peut continuer à donner accès au document. Faites
[contrôler le retrait avec le compte de service](../grist.md#vérifier-le-retrait-du-compte-de-service)
en lecture seule avant de relancer les traitements. Ne faites pas d'ajout de ligne pour
tester le retrait sur les données du service.

**Avant de changer de mode (#1095, #1137).** Vérifiez les demandes de modification de ligne
en attente dans **Validations**. Avec l'exploitant, vérifiez aussi les accords déjà donnés dont
l'exécution ou la reprise reste en file. Contrôlez le résultat dans le registre et dans Grist.
Si le sort d'un ancien accord reste inconnu, conservez le mode actuel et faites vérifier la
file par l'exploitant avant toute bascule. Ne relancez pas la modification pour la vérifier.

**Attention aux accords antérieurs à cette mise à jour.** Les anciennes cartes ne permettent
pas de distinguer les deux modes. En mode services, une carte sans identifiant d'organisation
reste masquée et ne peut pas être acceptée. En revenant au mode historique, elle peut redevenir
utilisable. Un accord déjà donné peut alors déclencher une écriture dans Grist, même si la
carte avait disparu des validations en mode services.

**Pour les cartes créées à partir de cette mise à jour**, un changement de mode bloque
l'exécution des accords de l'autre mode, même pour la même organisation. Le démarrage ne
retire aucune demande. Si une demande sans décision reste nécessaire, demandez une nouvelle
proposition dans le même fil. Après vérification des droits, une proposition identique peut
remplacer l'ancienne attente et exige alors une nouvelle décision. Le registre signale le
retrait de l'ancienne carte. Son tour ne reprend pas et aucune écriture ne part sur cette carte.
Les décisions déjà enregistrées sont conservées.

Installez Grist et créez une organisation par service, chacune avec son propre compte de service
éditeur. Si vous déclarez une organisation commune, réservez-la aux documents lisibles par tous,
y compris les personnes sans service. Un service sans organisation propre a alors accès à la
commune. Voir [Créer les organisations et les comptes](../grist.md#lorganisation-réservée-à-escouade-et-son-compte-dédié).

Grist refuse un nom d'organisation de moins de trois caractères. Écrivez le nom de chaque
organisation, jamais un nom que Grist lit autrement (la règle des noms est dans
[la configuration](../configuration.md#grist-la-suite-numérique--la-clé-dun-compte-de-service)).
Grist lit `o-<nombre>` comme l'identifiant d'une organisation, peut-être celle d'un autre service
([#1682](https://github.com/wevalue-consulting/escouade/issues/1682)). Sur une instance à services,
le serveur refuse alors de démarrer avec ce message :

> Dans LASUITE_GRIST_SERVICES, chaque organisation doit être nommée comme dans /o/<nom>/ : lettres minuscules, chiffres et tirets, et ni current, ni un nombre, ni un site personnel (docs, docs-…), ni o-…, que Grist lit comme l'identifiant d'une organisation, peut-être celle d'un autre service.

Retrouvez le nom de l'organisation avec la clé de son compte : `GET /api/orgs`, champ `domain`
de la ligne qui porte son `name` ou son `id`. Une organisation créée sans nom y paraît sous
`o-<id>` : donnez-lui un nom avec la clé d'un propriétaire de l'organisation, par exemple
l'administrateur qui l'a créée (`PATCH /api/orgs/<id>` avec `{"domain": "<nom>"}` ; la clé du
compte de service, éditeur, n'y suffit pas). Écrivez ce nom, puis redémarrez.

Aucun réglage ne réserve encore un tableau à deux services seulement sans droit implicite :
l'organisation commune s'ouvre à tous, un « service de partage » déclaré ouvre plus que le tableau,
et Escouade refuse un document partagé dans Grist depuis l'organisation d'un autre service. Ne
partagez rien dans Grist entre les organisations des services. La cartographie et le périmètre
proposé, à valider, sont dans
[Un tableau commun à deux services](rssi.md#un-tableau-commun-à-deux-services).

1. **Le réseau**, quand Grist tourne sur la même machine qu'Escouade : le serveur d'Escouade rejoint
   le réseau de Grist (`grist_grist`, créé par la composition de Grist), où il n'y a que Grist. Dans
   le `docker-compose.override.yml` à côté du `docker-compose.yml` d'Escouade (s'il existe déjà, y
   ajouter ces lignes : Compose ne lit qu'un fichier d'override, et ignore un second) :

   ```yaml
   services:
     server:
       networks: [data, default, grist]
   networks:
     grist:
       external: true
       name: grist_grist
   ```

   Grist démarre avant Escouade : sans ce réseau, Escouade ne démarre pas. Sur une autre machine,
   pas de réseau commun : Escouade appelle l'adresse https de Grist, derrière son proxy TLS. Avec
   l'image tout-en-un, le même réseau s'ajoute à son conteneur ; son navigateur n'écoute 4100 que
   sur `127.0.0.1`, et Grist ne joint donc que l'API, sur 3001.
2. **Sur une instance à services**, déclarez la correspondance dans l'environnement du serveur.
   Dans cet exemple fictif, le serveur reçoit les valeurs des trois variables de clé par son
   gestionnaire de secrets. L'objet JSON contient seulement leurs noms. Les noms de services
   doivent correspondre à ceux de `OPENBOT_SERVICES`. Utilisez des organisations et des clés distinctes.

   ```dotenv
   OPENBOT_SERVICES=Finances,Ressources humaines
   LASUITE_GRIST_URL=https://grist.example.test
   LASUITE_GRIST_SERVICES='{"services":[{"service":"Finances","organisation":"finances","variableCle":"LASUITE_GRIST_CLE_FINANCES"},{"service":"Ressources humaines","organisation":"ressources-humaines","variableCle":"LASUITE_GRIST_CLE_RH"}],"commune":{"organisation":"commun","variableCle":"LASUITE_GRIST_CLE_COMMUN"}}'
   ```

   Gardez le JSON sur une seule ligne dans `.env`. Le champ `commune` est facultatif. En son
   absence, chaque service déclaré doit avoir son organisation. Si Grist est configuré et que la
   correspondance manque, le serveur refuse de démarrer avec ce message.

   > Grist est activé sur une instance à services. Dans LASUITE_GRIST_SERVICES, associez chaque service à son organisation Grist et à sa variable de clé, ou déclarez une organisation commune.

   **En mode historique** (`OPENBOT_SERVICES=instance` ou personne seule sans service déclaré),
   les outils des collègues IA accèdent à une seule organisation. Réservez-la aux données communes.
   Configurez ces trois variables dans `.env`, puis redémarrez.

   ```bash
   LASUITE_GRIST_URL=http://grist:8484
   LASUITE_GRIST_API_KEY=<clé du compte de service>
   LASUITE_GRIST_ORG=escouade
   # http n'est admis que pour un hôte nommé ici (inutile avec une adresse https) :
   MCP_ALLOWED_HOSTS=grist:8484
   ```

3. Dans **Administration → Applications → Grist**, activez l'application. En mode historique,
   l'activation indique le réglage manquant. Par exemple : « Grist n'est pas
   configuré : posez LASUITE_GRIST_URL, LASUITE_GRIST_API_KEY et LASUITE_GRIST_ORG dans la
   configuration du serveur, puis redémarrez Escouade. LASUITE_GRIST_ORG n'est pas posée. »
   Dans ce mode, le serveur peut démarrer avec une configuration Grist incomplète. Les appels à
   Grist restent fermés jusqu'à sa correction.
4. Accorder les outils voulus aux collègues IA : sur la même page, **Donner des outils…**.

Le détail des variables et des limites est dans
[la configuration](../configuration.md#grist-la-suite-numérique--la-clé-dun-compte-de-service).

**Ce que le collègue IA fait** : lister les documents des organisations ouvertes à la personne, lister les tables
d'un document et leurs colonnes (avec celles calculées par une formule), lire des enregistrements
(100 par appel, filtre par valeurs exactes, tri), ajouter jusqu'à 20 enregistrements par appel et
mettre à jour une seule ligne désignée par son identifiant.
**Ce qu'il ne fait pas** : supprimer, toucher aux tables, aux colonnes ou aux formules ; ces outils
n'existent pas. Chaque lecture et chaque écriture exige que le document appartienne à une organisation
ouverte à la personne. Cette règle vaut aussi pour un document public ou partagé avec le compte de service.

**Ce que la personne voit.** Chaque ajout et chaque mise à jour lui est soumis, à chaque fois, même
Vigilance renforcée désactivée : une carte dans la conversation montre le document, la table, les
colonnes et chaque valeur, et n'offre que **Autoriser une fois** et **Refuser**. Une écriture que la
carte ne montrerait pas en entier, ou qui serait refusée ensuite, est refusée avant elle : plus de
20 ajouts ou 20 colonnes, un texte de plus de 2 000 caractères, une colonne calculée par une
formule, un document hors des organisations autorisées.

Pour chaque mise à jour, la carte indique la ligne et les valeurs avant et après. Le collègue IA doit
déjà disposer de `read_records` et de `update_records`. Le connecteur accepte les textes dans
`Text` et `Choice`, les nombres dans `Numeric` et les entiers dans `Int`. Il refuse les valeurs
absentes, les conversions de type et les colonnes à formule de déclenchement. Les lots de mises à
jour restent manuels, car Grist peut n'en appliquer qu'une partie.

La lecture des valeurs avant correction respecte aussi les règles individuelles et celles de
l’équipe. Si la lecture exige un accord ou doit être faite par la personne, Escouade ne lit
pas la ligne pour préparer la carte. La même vérification s’applique après l’accord. Une tâche
qui demande une validation avant chaque lecture ne peut donc pas corriger cette ligne.

Sur Grist 1.7.23, les règles d'accès détaillées peuvent bloquer une mise à jour conditionnelle
si le compte ne peut pas tout lire ou créer de ligne, même quand la requête interdit tout ajout.
Conservez les droits actuels. La personne peut vérifier et modifier la ligne dans Grist avec
son propre compte. Les [limites de la vérification](rssi.md#grist) dépendent de l'API Grist.

**Ce que la conversation montre d'une lecture** : chaque enregistrement en JSON, dans une zone de code
(#367). Un texte qu'une personne a mis dans une cellule y reste du texte : ni image chargée à
l'affichage, ni lien, ni mise en forme. Les caractères invisibles (forçages de direction, étiquettes)
en sont retirés, comme de tout ce que lit le collègue IA. Le nom d'un document, d'un dossier et le
libellé d'une colonne n'écrivent pas de Markdown non plus.

**Le registre** d'Escouade inscrit chaque appel avec qui l'a demandé, le collègue IA, la décision et
les identifiants touchés (document, table, enregistrements), jamais les valeurs. Celui de Grist ne
voit que le compte de service.

**Limites connues.**

- La carte montre l'identifiant du document, de la table et des colonnes (`Suivi1`, `Dossiers`,
  `Statut`), pas encore leur nom, et les valeurs dans l'ordre des colonnes.
- Une colonne vide, sans type, n'est pas écrite : y écrire en changerait le type. Lui donner un type
  dans Grist d'abord.
- Une écriture restée sans réponse au bout de 30 secondes a peut-être eu lieu : le collègue IA lit
  qu'elle a peut-être eu lieu, avec pour consigne de relire les enregistrements avant de réessayer.
  C'est une consigne qu'il lit, pas un contrôle : rien n'empêche techniquement une nouvelle écriture
  identique (#516).
- La clé changée ou expirée, les outils Grist échouent jusqu'à ce que la nouvelle soit écrite dans
  `.env` et Escouade redémarré.

### Autres serveurs MCP internes

Les serveurs MCP internes (adresse en `.local`, `.internal`, sans domaine, ou en http) sont refusés
par défaut ; nommez ceux que vous autorisez dans `.env` :

```bash
MCP_ALLOWED_HOSTS=mcp.ministere.local
```

Puis **Administration → Applications**, ajout par adresse, et accordez les outils voulus sur la page
du collègue IA. Une pile de test locale est décrite dans
[`docker/mcp/README.md`](../../docker/mcp/README.md). Docs et Grist ne passent pas par ce chemin.

**Confirmer qu'un outil ne fait que lire.** Escouade ne croit pas un serveur ajouté par adresse sur
parole : chacun de ses outils compte comme une action, et son premier appel ouvre une carte de
validation, même quand le serveur le déclare en lecture seule (`readOnlyHint`). Vous pouvez lever
cette carte outil par outil. Dans **Administration → Applications**, ouvrez l'application, puis
l'outil. Sous **Ce qu'il fait**, relisez sa description et le **Schéma des arguments**, puis
choisissez **Confirmer**. L'outil s'appelle ensuite comme une lecture, pour tous les collègues IA
qui l'ont reçu : il n'ouvre plus de carte à lui seul, et les règles d'action sur les écritures ne
s'y appliquent plus. Ce qui vaut pour toute lecture s'y applique comme ailleurs (voir
[Vigilance renforcée par défaut](#vigilance-renforcée-par-défaut)).

- Seul un outil que le serveur déclare en lecture seule se confirme. Un outil sans cette
  déclaration, ou que le serveur dit destructeur (`destructiveHint`), reste une action : la page le
  dit et ne propose rien.
- La confirmation vaut pour l'outil tel que vous l'avez relu. Elle est défaite, et l'outil redevient
  une action, si le serveur retire `readOnlyHint`, déclare `destructiveHint`, change la description
  ou le schéma de l'outil, ou si l'application est reprise sous le même nom à une autre adresse.
  Escouade le vérifie à chaque appel. **Actualiser les outils**, sur la page de l'application,
  retire aussi la confirmation devenue caduque, et le note au registre. La page propose alors de
  confirmer de nouveau.
- **Retirer** rend l'outil à son état d'action dès l'appel suivant.
- Le registre garde chaque geste (**Administration → Registre**) : « Confirmer qu'un outil ne fait
  que lire », avec son auteur et l'empreinte de l'outil relu ; « Retirer la confirmation de lecture
  d'un outil » ; « Confirmation de lecture défaite : l'outil a changé », avec la raison. Une
  confirmation que le registre ne peut pas inscrire n'a pas lieu.
- La réponse d'un outil confirmé reste du contenu extérieur : son texte est une donnée, jamais une
  consigne.
- Un outil confirmé peut servir de source à la mémoire d'un collègue IA, comme toute lecture.
- Confirmer, c'est faire confiance à qui exploite le serveur. La confirmation fige ce que le serveur
  annonce de l'outil (description, schéma, annotations, adresse), pas ce qu'il fait : un serveur qui
  change son comportement sans changer ce qu'il annonce garde la confirmation. Ne confirmez que les
  outils d'un serveur que vous maîtrisez, comme le service Judilibre livré avec Escouade.

## Brancher Judilibre

**Disponible en test.** Un collègue IA cherche des décisions de la justice judiciaire dans
Judilibre, les lit et les cite. Judilibre couvre la Cour de cassation, les cours d'appel et les
tribunaux judiciaires. C'est l'API publique de la Cour de cassation, servie par PISTE, la plateforme
d'API de l'État. Les décisions sont pseudonymisées et publiées sous Licence Ouverte 2.0. Le
connecteur ne fait que lire.

Judilibre passe par un petit serveur MCP à part, livré dans
[`docker/judilibre/`](../../docker/judilibre/README.md). Vous l'ajoutez par son adresse, sans
changer le serveur d'Escouade.

**1. Le compte PISTE.** Sur [piste.gouv.fr](https://piste.gouv.fr), avec le compte de l'exploitant :

1. Créez une application, dans le bac à sable pour un essai, en production pour l'usage réel. Les
   deux environnements ont des applications distinctes.
2. Dans cette application, souscrivez à l'API **Judilibre**.
3. Acceptez les conditions générales d'utilisation de l'API. Sans elles, PISTE refuse les appels.
4. Relevez l'identifiant et le secret OAuth de l'application. Ils ne s'écrivent que dans le fichier
   `.env` du service, jamais dans un ticket ni dans une conversation.

**2. Le service.** Sur la machine d'Escouade :

```bash
cp docker/judilibre/.env.example docker/judilibre/.env
# Remplir PISTE_CLIENT_ID, PISTE_CLIENT_SECRET, JUDILIBRE_ENVIRONNEMENT
# et JUDILIBRE_MCP_CLE (par exemple : openssl rand -hex 32)
docker compose -f docker/judilibre/compose.yaml up -d --build
```

| Variable | Rôle |
|---|---|
| `PISTE_CLIENT_ID`, `PISTE_CLIENT_SECRET` | L'application PISTE. Mêmes noms que pour [Légifrance](#brancher-légifrance), dans le `.env` de chacun : une seule application PISTE suffit, souscrite aux deux API. |
| `JUDILIBRE_ENVIRONNEMENT` | `bac-a-sable` (par défaut) ou `production`. Il doit correspondre à l'application. |
| `JUDILIBRE_MCP_CLE` | La clé qu'Escouade présente au service, 32 caractères au moins. Le service refuse de démarrer sans elle. |

Le service n'écoute que sur la machine (`127.0.0.1:8110`). Dans le `.env` d'Escouade, autorisez-le,
puis redémarrez le serveur :

```bash
MCP_ALLOWED_HOSTS=localhost:8110
```

Si Escouade tourne dans sa composition Docker, ajoutez `compose.reseau.yaml` au lancement du service.
Il rejoint alors le réseau d'Escouade, sous le nom `judilibre` : `MCP_ALLOWED_HOSTS=judilibre:8080`,
et l'adresse devient `http://judilibre:8080/mcp`. Le
[README du service](../../docker/judilibre/README.md) donne la commande.

**3. L'ajout par adresse.** Dans **Administration → Applications**, ajoutez une application par
adresse :

- nom : `judilibre` ;
- titre : `Judilibre` ;
- adresse : `http://localhost:8110/mcp` ;
- jeton d'accès : la valeur de `JUDILIBRE_MCP_CLE`.

Gardez le nom `judilibre` : c'est sous ce nom que la compétence `cite-a-court-decision` désigne les
outils. Sous un autre nom, elle marche aussi ; au-delà de 12 outils accordés, Escouade offre alors ceux
de Judilibre à chaque message, utiles ou non.

Trois outils apparaissent : `rechercher_decisions`, `lire_decision` et `lister_valeurs`. Sur une
instance à services, classez l'application dans **Commune à tous les services**, ou dans le service
qui s'en sert (voir [Affecter une source à un service](#affecter-une-source-à-un-service)).

**4. Les outils.** Accordez les trois outils sur la page du collègue IA. Dans le paquet par défaut,
Veille et Documentation ont déjà la compétence qui s'en sert, `cite-a-court-decision` (#1788). Pour un
collègue à vous, une veille jurisprudentielle par exemple, le [guide de l'agent](agents.md#judilibre)
donne des consignes d'exemple.

**La validation.** Le service déclare ses trois outils en lecture seule (`readOnlyHint`). Pour un
serveur ajouté par adresse, Escouade ne croit pas cette déclaration seule : tant qu'un administrateur
ne l'a pas confirmée, chaque outil est traité comme une action. Au premier appel de chaque outil,
l'agent voit donc une carte de validation. **Toujours ici** lui évite de la revoir pour ce collègue
IA. Une règle de l'équipe qui demande garde la carte fermée (voir
[Règles de l'équipe](#règles-de-léquipe)).

Pour lever la carte, confirmez que chaque outil ne fait que lire : **Administration → Applications**,
**Judilibre**, puis chacun des trois outils, **Confirmer** (voir [Confirmer qu'un outil ne fait que
lire](#autres-serveurs-mcp-internes)). Les outils s'appellent ensuite sans carte. Une mise à jour du
service qui change un outil (sa description ou son schéma) défait la confirmation de cet outil :
relisez-le et confirmez de nouveau.

**Ce qui sort.** Le service n'appelle que les deux hôtes PISTE de l'environnement choisi : le jeton
(`oauth.piste.gouv.fr`, `sandbox-oauth.piste.gouv.fr` en bac à sable) et l'API (`api.piste.gouv.fr`,
`sandbox-api.piste.gouv.fr`). Il refuse toute autre adresse, et ne suit aucune redirection. PISTE
reçoit les mots cherchés et les identifiants des décisions lues, jamais le nom de l'agent. Les
identifiants PISTE et la clé ne paraissent ni dans le journal du service, ni dans ses messages
d'erreur, ni dans ses réponses. Escouade traite chaque réponse du service comme du contenu extérieur :
le texte d'une décision reste une donnée, jamais une consigne.

**Ce qui n'est pas encore essayé.** Le service est écrit d'après la spécification publique de Judilibre,
et ses tests répondent à la place de PISTE : personne ne l'a encore appelé avec une vraie application
PISTE. Commencez donc par le bac à sable, et ouvrez le lien de chaque décision citée.

**Les limites.** Sans filtre de juridiction, une recherche ne porte que sur la Cour de cassation, d'après
la spécification publique. La justice administrative (Conseil d'État, cours administratives d'appel,
tribunaux administratifs) n'est pas dans Judilibre. Le service ne sait pas si une décision a été cassée
ou contredite depuis. Il dit la première et la dernière limite dans ses résultats depuis #1788.

**Si le service tourne déjà**, reconstruisez-le depuis une copie à jour du dépôt. Gardez son `.env` : ne
refaites pas la copie de l'étape 2, qui effacerait les identifiants et la clé.

```bash
docker compose -f docker/judilibre/compose.yaml up -d --build
# Si Escouade tourne dans sa composition Docker :
docker compose -f docker/judilibre/compose.yaml -f docker/judilibre/compose.reseau.yaml up -d --build
```

Sans le second fichier, le service sort du réseau d'Escouade, qui ne le joint plus. Les outils déjà
confirmés le restent.

**Les erreurs.** Le collègue IA reçoit un message clair et le rapporte à l'agent. Les cas :

- identifiants absents ;
- identifiants refusés, ou application non souscrite à Judilibre ;
- quota de PISTE atteint ;
- Judilibre indisponible ;
- décision introuvable.

## Brancher Docs (La Suite numérique)

**Disponible en test.** Un collègue IA cherche, lit et crée des documents dans l'instance Docs de
votre administration, avec le compte de la personne qui lui parle et ses droits. Docs n'est pas
branché par un serveur MCP : un serveur MCP à part devrait recevoir le jeton de la personne et le
repasser à Docs, ce que la spécification MCP interdit. Escouade appelle directement l'API externe de
Docs, comme le fait l'assistant de La Suite.

**Ce qu'il faut.** Docs et Escouade derrière le même fournisseur d'identité (ProConnect ou Keycloak),
et l'accord de l'exploitant de l'instance Docs, qui ouvre son API externe à Escouade.

1. **Chez le fournisseur d'identité** : un client OIDC confidentiel pour Escouade, avec l'URI de
   redirection `<OPENBOT_PUBLIC_URL>/api/plugins/oauth/callback`. Avec Keycloak, les personnes doivent
   avoir le rôle `offline_access`.
2. **Chez Docs** (v6.1.1 testée) : `OIDC_RESOURCE_SERVER_ENABLED=True`, l'introspection du
   fournisseur, `OIDC_RS_ALLOWED_AUDIENCES=<identifiant du client d'Escouade>`, `formatted_content`
   et `partial_update` ajoutés aux actions `documents` de `EXTERNAL_API` (un dictionnaire Python :
   `True`, pas `true`) et `CONVERSION_UPLOAD_ENABLED=true`. `partial_update` n'est pas ouverte par
   défaut dans Docs : sans elle, un document créé avec son contenu garde `.md` à la fin de son
   titre (voir « Limites connues »). Facultatif (#1151) : pour que la carte d'un courriel qui cite
   un document dise si chaque destinataire peut l'ouvrir, ajouter aussi
   `"document_access": {"enabled": True, "actions": ["list"]}` à `EXTERNAL_API`. Escouade n'y
   appelle que cette liste, jamais un ajout, une modification ou une suppression d'accès. Sans elle,
   l'accès d'un destinataire reste « inconnu », sauf pour un document public ou que seule la
   personne peut ouvrir. Avant chaque création, Escouade lit la liste des documents là où le nouveau
   serait créé, pour ne pas en créer un second au même titre (#1413) : sous un parent, l'action
   `children` qui sert à créer ; à la racine, l'action `list` des documents, ouverte par défaut.
   Fermée, la création n'est pas arrêtée, mais la carte dit que la vérification est partielle.
3. **Dans `.env`** d'Escouade, puis redémarrer :

```bash
LASUITE_DOCS_URL=https://docs.ministere.fr
LASUITE_OIDC_AUTHORIZATION_URL=https://<fournisseur>/.../auth
LASUITE_OIDC_TOKEN_URL=https://<fournisseur>/.../token
# Facultatif : révoquer le jeton d'une personne chez le fournisseur quand Escouade cesse de le détenir
LASUITE_OIDC_REVOCATION_URL=https://<fournisseur>/.../revoke
# Avec ProConnect, qui ne connaît pas offline_access :
# LASUITE_OIDC_SCOPES=openid
```

4. **Administration → Applications → Docs** : activer Docs, coller l'identifiant et le secret du
   client. La page affiche l'URI de redirection exacte à déclarer.
5. Accorder les outils voulus aux collègues IA : sur la même page, **Donner des outils…**.

Le détail des variables, de chaque réglage de Docs et des limites de ProConnect est dans
[la configuration](../configuration.md#docs-la-suite-numérique--le-compte-de-chaque-personne). Une
pile de test (Docs et Keycloak sur votre machine) est dans
[`docker/lasuite/`](../../docker/lasuite/README.md).

**Les droits.** Le collègue IA ne voit que ce que la personne qui lui parle peut ouvrir dans Docs :
c'est Docs qui décide, avec son jeton. Un collègue IA d'équipe publié prend le compte de la personne
qui lui parle, avec son accord, jamais celui de son propriétaire. L'ajout par adresse est refusé sur
l'hôte de `LASUITE_DOCS_URL`.

**Ce que la personne voit.** La première fois qu'un collègue IA a besoin de Docs, une carte lui
propose de connecter son compte (ou **Connexions → Docs**). Elle passe par l'écran de son fournisseur
d'identité. Elle doit s'être déjà connectée une fois à Docs lui-même : sinon, le collègue IA le lui
dit. À chaque création, la carte **Créer un document dans Docs** montre la destination, le titre et
le contenu. Elle indique **À la racine de Docs** ou, sous un document existant, le titre du
**Document parent**, les **Accès au document parent** et son identifiant. Quand Docs les fournit,
la carte précise le nombre d'accès nommés (personnes ou équipes) et qui d'autre peut ouvrir le
document par son lien. Docs compte les accès du parent et de ses ancêtres. Une personne nommée
à deux niveaux compte donc deux fois. Escouade lit ce parent avec le compte de la personne juste
avant la carte. Un parent qui ne se lit pas (supprimé, sans accès) ou sous lequel elle ne peut pas créer est
refusé avant la carte (`mcp.call_rejected`, `refusal: before_approval_read`). La même lecture,
refaite à la reprise d'un accord, se consigne en `refusal: after_approval_read` quand elle refuse
(#1439). La carte n'offre que **Autoriser une fois** et **Refuser**. Elle coupe un texte au-delà de
2 000 caractères et masque ce
qui ressemble à un mot de passe, une clé ou un jeton : au premier niveau, la personne relit le
document dans Docs avant de le partager.

**Le collègue IA peut** lister les documents récents, lire un document, lister ses sous-pages
et créer un document au premier niveau ou sous un parent. Sa recherche par titre porte sur les
documents auxquels la personne a directement accès. Elle ne parcourt pas automatiquement les
sous-pages. Pour retrouver une sous-page accessible uniquement par son parent, le collègue peut
consulter les sous-pages de ce parent avec les droits de la personne.

**Ce qu'il ne fait pas** : modifier, déplacer, partager ou supprimer un document ; ces outils
n'existent pas. Seule exception : le titre du document qu'il vient de créer, dans le même appel (voir
« Limites connues »). Chaque création est soumise à la personne à chaque fois, quelles que soient ses règles
ou celles de l'équipe ; seul « laisser l'action à la personne » est plus strict, par une règle ou par
le réglage des envois. Au premier niveau, Docs crée le document en accès restreint : seule la personne
l'ouvre, jusqu'à ce qu'elle le partage. Sous un document parent, il est aussitôt visible de ceux qui
ont accès au parent : l'appel doit alors tenir en entier sur la carte, rien de coupé ni de masqué.
Sinon, il est refusé avant la carte, et le collègue IA peut le raccourcir ou le proposer au premier
niveau. Le registre inscrit chaque appel avec les identifiants des documents, jamais leur contenu.

**Limites connues.**

- Docs nomme un document créé avec son contenu d'après le fichier Markdown envoyé, `.md` compris, et
  ne laisse pas choisir un autre titre dans le même appel. Escouade renomme donc aussitôt le document
  qu'elle vient de créer, au titre que la personne a validé (#637), par l'action `partial_update` de
  l'API externe, que l'exploitant de Docs doit avoir ouverte (étape 2). Fermée, Docs refuse le
  renommage : le document reste créé, son titre finit par `.md`, le collègue IA le dit sans
  recréer le document, et la personne peut le renommer dans Docs. Ouverte, elle permet à tout
  client admis par `OIDC_RS_ALLOWED_AUDIENCES` de changer le titre et l'extrait (`excerpt`) d'un
  document que la personne peut modifier ; Escouade ne l'emploie que pour le titre du document
  qu'elle vient de créer.
- Le titre du parent et qui le voit sont lus juste avant la carte. Un parent renommé ou partagé
  autrement pendant que la carte attend fait refuser la création au moment de la reprise : la
  personne n'a pas validé ce parent-là. Le collègue IA peut la proposer de nouveau.
- Le nombre d'accès est celui que Docs donne (`nb_accesses_ancestors`) : une équipe y compte pour
  un, quel que soit son nombre de membres.
- Une carte reçue dans Slack ou Teams (OpenTag) montre dix lignes de 300 caractères au plus. Une
  création qu'elle ne montrerait pas en entier n'y arrive pas en carte : un message renvoie la
  personne à Escouade, où elle décide. Ce que Slack et Teams font de la carte n'est pas vérifié (voir
  la limite connue de Slack et Teams, plus haut).
- Le jeton Docs d'une personne est effacé quand elle se déconnecte elle-même (**Connexions**, la
  page de Docs, **Connecté** puis **Déconnecter votre compte Docs**, #75), ou quand un
  administrateur la retire d'Escouade ou retire le connecteur Docs ; avec
  `LASUITE_OIDC_REVOCATION_URL`, il est d'abord révoqué chez le fournisseur d'identité, sinon il y
  expire à sa date. Un échec de révocation n'empêche pas l'effacement et est inscrit au registre.
  Chez Keycloak, la révocation retire aussi la connexion Fichiers de la personne si elle vient de la
  même session SSO, avec le même client : la confirmation dit que cela peut arriver. Quand la
  personne se déconnecte elle-même, Escouade éprouve aussitôt l'autre connexion (un renouvellement
  au fournisseur d'identité) : si elle est tombée, la page le dit et la montre à reconnecter (#464). Les révocations
  d'un retrait partent l'une après l'autre, 10 secondes au plus chacune : si le fournisseur ne
  répond pas, retirer Docs pour N personnes peut prendre jusqu'à N × 10 secondes.
- Une reconnexion par-dessus une connexion encore valide (#354) : une fois le nouveau jeton rangé,
  l'ancien est révoqué au même point, sans que la personne attende, seulement s'il vient d'une autre
  session SSO que le nouveau, et si aucune autre connexion de la personne (Fichiers, pour Docs) ne
  vient de sa session. Sinon la révocation ferait tomber la nouvelle connexion, ou Fichiers (voir la
  limite suivante) : l'ancien jeton n'est pas révoqué. Le registre dit ce qu'il en est advenu :
  `mcp.replaced_grant_revoked` ; `mcp.replaced_grant_left_live`, « Non abouti », dans la vue « Sans
  suite », quand la révocation tentée a échoué ; `mcp.replaced_grant_kept`, « Laissé en place
  (voulu) », hors de cette vue, quand elle n'a pas été demandée par construction. Avec ProConnect,
  dont les jetons ne disent pas leur session, l'ancien jeton n'est jamais révoqué : une ligne
  `mcp.replaced_grant_kept` par reconnexion, pas dans « Sans suite ». Elle se lit dans la vue
  « Tout » du registre (« Laissé en place (voulu) »), dans son filtre « Type » sous ce nom (#364), ou
  par l'API `GET /api/admin/audit-events?eventType=mcp.replaced_grant_kept` (voir le guide du RSSI).
  Une révocation demandée dont le serveur s'est arrêté avant l'issue est dite, cinq minutes plus
  tard, « Sans issue connue » dans « Sans suite » (`mcp.replaced_grant_unsettled`, #364).
- Chez Keycloak, révoquer le jeton Docs d'une personne fait aussi tomber ses autres connexions faites
  avec le même client depuis la même session SSO, Fichiers compris quand il utilise le même client
  `escouade` : retirer Docs peut obliger cette personne à reconnecter Fichiers (vérifié sur Keycloak
  26.1.3, voir le guide du RSSI).
- ProConnect n'a pas été essayé de bout en bout (seul Keycloak l'a été). Sa connexion à Docs dure
  quelques heures, puis la personne reconnecte Docs ; une tâche programmée ne lit pas Docs en son
  absence.

## Brancher Fichiers (La Suite numérique)

**Disponible en test.** Un collègue IA cherche, lit et dépose des fichiers dans l'instance Fichiers
(le Drive de La Suite) de votre administration, avec le compte de la personne qui lui parle et ses
droits. Comme Docs, Fichiers n'est pas branché par un serveur MCP : Escouade appelle directement
l'API externe de Fichiers avec le jeton de la personne. Fichiers se branche sans Docs, ou à côté.

**Ce qu'il faut.** Fichiers et Escouade derrière le même fournisseur d'identité (celui de Docs, s'il
est branché), et l'accord de l'exploitant de l'instance Fichiers, qui ouvre son API externe à
Escouade et règle son proxy pour qu'elle serve le contenu des fichiers.

1. **Chez le fournisseur d'identité** : le client OIDC confidentiel d'Escouade, avec l'URI de
   redirection `<OPENBOT_PUBLIC_URL>/api/plugins/oauth/callback`. Celui de Docs convient. Avec
   Keycloak, les personnes doivent avoir le rôle `offline_access`.
2. **Chez Fichiers** (v1.1.1 et v1.2.0 essayées) : `OIDC_RESOURCE_SERVER_ENABLED=True`,
   l'introspection du fournisseur, `OIDC_RS_ALLOWED_AUDIENCES=<identifiant du client d'Escouade>`,
   les actions `search` et `media_auth` ajoutées à `EXTERNAL_API` (un dictionnaire Python : `True`,
   pas `true`), et, dans le proxy nginx de Fichiers, une route qui fait vérifier par l'API externe
   une demande de fichier portant un jeton. Le détail, avec la route à copier, est dans
   [la configuration](../configuration.md#côté-fichiers).
3. **Dans `.env`** d'Escouade, puis redémarrer :

```bash
LASUITE_DRIVE_URL=https://fichiers.ministere.fr
# Le stockage objet de Fichiers et son seau, tels qu'ils paraissent dans ses adresses de dépôt.
# Sans elle, le dépôt est fermé ; la lecture reste ouverte.
LASUITE_DRIVE_STORAGE_URL=https://s3.ministere.fr/drive-media-storage
# Les mêmes que pour Docs, s'il est branché :
LASUITE_OIDC_AUTHORIZATION_URL=https://<fournisseur>/.../auth
LASUITE_OIDC_TOKEN_URL=https://<fournisseur>/.../token
LASUITE_OIDC_REVOCATION_URL=https://<fournisseur>/.../revoke
```

4. **Administration → Applications → Fichiers** : activer Fichiers, coller l'identifiant et le secret du
   client.
5. Accorder les outils voulus aux collègues IA : sur la même page, **Donner des outils…**.

Une pile de test (Docs, Fichiers et Keycloak sur votre machine) est dans
[`docker/lasuite/`](../../docker/lasuite/README.md).

**Les droits.** Le collègue IA ne voit que ce que la personne qui lui parle peut ouvrir dans
Fichiers : c'est Fichiers qui décide, avec son jeton. Un collègue IA d'équipe publié prend le compte
de la personne qui lui parle, avec son accord, jamais celui de son propriétaire. L'ajout par adresse
est refusé sur l'hôte de `LASUITE_DRIVE_URL` et sur celui de `LASUITE_DRIVE_STORAGE_URL`.

**Ce que la personne voit.** La première fois qu'un collègue IA a besoin de Fichiers, une carte lui
propose de connecter son compte (ou **Connexions → Fichiers**), même si elle a déjà connecté Docs.
Elle doit s'être déjà connectée une fois à Fichiers lui-même : Fichiers ne crée pas de compte depuis
son API externe. À chaque dépôt, la carte **Déposer un fichier dans Fichiers** montre la destination,
le nom du fichier et son contenu. Elle indique **À la racine de Fichiers** ou le chemin du **Dossier de
destination**, les **Accès au dossier** et son identifiant. Quand Fichiers les fournit, la carte précise
le nombre d'accès nommés (personnes ou équipes) et qui d'autre peut ouvrir le dossier par son lien.
Escouade lit ce dossier avec le compte de la personne juste avant la carte. Un dossier illisible, un fichier
pris pour un dossier ou un dossier où elle ne peut pas déposer est refusé avant la carte
(`mcp.call_rejected`, `refusal: before_approval_read`). La carte n'offre que **Autoriser une fois**
et **Refuser**.

**Vérifier le chemin.** Pour un dépôt dans un dossier, Escouade lit les identifiants de
`path` et demande le nom de chaque parent avec le même compte (`retrieve`). Aucun accès
supplémentaire à ouvrir. « Atlas › Culture › Devis » nécessite deux lectures de parents par
vérification. Le dossier et ses parents partagent un délai de 30 secondes, dans la limite de
12 niveaux. Si un nom est absent ou contient le séparateur « › », si le chemin est incomplet
ou si un dossier restreint forme une arborescence séparée, le dépôt s'arrête. Vérifiez alors
la destination directement dans Fichiers.

À la reprise, les noms et les identifiants doivent toujours correspondre à la carte. Pour une
ancienne carte sans chemin dans un sous-dossier, refaites la demande. Ces lectures ne verrouillent
pas le dossier dans Fichiers. Un déplacement après le dernier contrôle reste possible.

**Qui pourra lire la copie ?** La carte de dépôt dans un dossier indique la portée du lien
et le nombre d'accès communiqués par Fichiers, quand ils sont disponibles. Un accès peut
désigner une équipe. Ces indications tiennent compte des dossiers parents. Elles ne donnent
ni la liste des personnes ni la composition des équipes. Un changement de lecteur à
effectif constant peut passer inaperçu entre la demande et le dépôt. Pour une diffusion
limitée à des personnes précises, faites contrôler le partage directement dans Fichiers.
En cas de doute, refusez le dépôt et gardez le document privé.

Quand la personne a dit que le fichier est réservé à des personnes précises, le collègue IA le
signale au connecteur (`restrictedAudience`, un simple oui, sans aucun nom). Dans un dossier, le
dépôt s'arrête alors avant la carte, sans appel à Fichiers, sur « Dépôt impossible » (#1080).
Au premier niveau, il reste possible : seule la personne ouvre le fichier. Le collègue IA ne
retire ce signal que si la personne dit que le partage du dossier a été vérifié, par elle ou par
le propriétaire du dossier. Ce signal
dépend de ce que la personne a dit et de ce que le modèle en retient : il ne remplace pas la
vérification du partage. La vérification nominative demanderait la liste des accès du dossier, que la
configuration examinée de Fichiers n'ouvre pas au connecteur ; Escouade ne la lit pas.

**Parcourir une liste.** Le premier niveau (`list_files`), le contenu d’un dossier (`list_folder`)
et la recherche par nom (`search_files`, jusqu’à 200 caractères) rendent au plus 25 éléments par
appel et s’arrêtent sur une ligne entière. Si la liste continue, une note invite le collègue IA à
reprendre le même appel avec le repère `cursor`. Une recherche limitée au premier niveau le reste.
Chaque reprise relit le début avec le compte courant. Si le nombre de résultats change ou si le
début de la liste n’est plus le même, il faut recommencer. Escouade demande lui-même les pages
numérotées à Fichiers et ne suit aucune adresse de suite.

Chaque lecture s’arrête à 100 éléments ou cinq pages du service, selon la première limite atteinte.
La note signale ce qui reste à vérifier dans Fichiers. Un accès refusé, une coupure ou une réponse
incohérente donne une erreur. Une liste partielle ne permet jamais de conclure à l’absence d’un fichier.

**Vérifier le nom avant le dépôt.** Dans un dossier, avant la carte et à la reprise après accord,
Escouade lit aussi les noms visibles directement dans ce dossier avec les mêmes limites
(`GET children`, droit `children_list`). Il compare les noms sur place, sans envoyer le nom proposé
ni le contenu. Un nom identique, y compris la casse et l’extension, ou une erreur de lecture arrête
le dépôt. Les noms sont comparés tels que la personne les lit (#1693) : des accents décomposés,
fréquents dans un nom déposé depuis un Mac, valent les mêmes accents composés, et des blancs doublés
valent une seule espace, comme dans le nom déposé. En cas de doublon, choisissez la version à conserver et un autre nom avant de réessayer.
Si la limite est atteinte ou si certains noms restent inconnus, la carte le signale (« Folder check »).
Vérifiez alors le dossier dans Fichiers avant d’autoriser le dépôt.

Ce contrôle ne porte ni sur les références dans les textes, ni sur les éléments que Fichiers ne liste
pas. Un autre dépôt peut encore intervenir entre la lecture et la réservation. Au premier niveau,
il n’y a pas de lecture automatique avant la carte. Si le nom doit être unique, consultez la liste
jusqu’au bout et suspendez le dépôt au moindre doute.

**Un grand dossier ne fait jamais écraser un fichier** (#1081). Dans un dossier de plus de
100 éléments, un homonyme au-delà de la limite échappe au contrôle : la carte signale le doute, et
le dépôt reste possible si la personne l’autorise. Fichiers v1.2.0 ne remplace pas alors le fichier
existant : il donne à la nouvelle copie le suffixe suivant (`archive_01.txt`), et le reçu porte ce
nom. Le même renommage s’applique quand un dépôt précédent est resté en attente dans le dossier,
après un refus du stockage ou une coupure : Fichiers ne liste pas l’élément en attente, le contrôle
ne le voit donc pas, et chaque nouveau dépôt du même nom devient `_01`, puis `_02`, sans refus
« doublon ». Ce renommage n’existe que dans un dossier : au premier niveau, Fichiers accepte deux
fichiers du même nom.

**Après une interruption.** Un dépôt validé n'est jamais refait après une interruption.

- **Le serveur redémarre pendant le dépôt, ou pendant le tour qui le suit.** La reprise est dite
  coupée (#1085) : ni le dépôt ni le tour ne sont refaits. Le collègue IA écrit dans la
  conversation qu'il a été interrompu et qu'une partie peut déjà être faite. Si Escouade avait
  enregistré le reçu, il reste le résultat de la demande. Sinon, la demande porte la raison de la
  coupure, et le fichier peut tout de même être dans Fichiers.
- **Seul le tour qui suit le dépôt a échoué.** La reprise est réessayée, au besoin par un autre
  processus. Elle rend le reçu enregistré sans renvoyer le fichier. Si la base n'a pas pu
  enregistrer le reçu après le dépôt, elle dit que l'issue est inconnue, sans relancer le dépôt.
- **Le même appel est rejoué.** Il retrouve le reçu enregistré sans renvoyer le fichier. Au premier
  niveau, Escouade vérifie le droit du collègue IA et la connexion de la personne dans Escouade,
  sans interroger Fichiers : si l'un des deux a été retiré, le reçu n'est pas rendu. Le reçu
  atteste le dépôt initial. Il ne garantit pas que le fichier est encore accessible.

Dans tous ces cas, vérifiez le fichier et ses accès dans Fichiers avant toute nouvelle demande. Au
premier niveau, Fichiers accepte deux fichiers du même nom : un second dépôt créerait une copie.

**Refus du stockage.** Fichiers a réservé l'élément, puis le stockage objet a refusé
l'envoi du contenu (#1253). Le fil et le registre indiquent « Dépôt impossible ». Le
détail distingue le manque de place (statut 507) des autres refus. Le registre garde
l'identifiant de l'élément réservé, jamais l'adresse de transfert, le jeton ni la réponse du
stockage. Fichiers garde cet élément en attente : il n'apparaît dans aucune liste. Escouade ne
renvoie rien et ne touche ni à l'élément réservé ni aux fichiers existants. La cause se vérifie
côté stockage objet : place libre, quota du seau, droits de l'adresse pré-signée. Une fois le
stockage rétabli, la personne refait une demande, qui repasse par une nouvelle carte. Dans un
dossier, l'élément en attente garde son nom : Fichiers v1.2.0 donne alors à la nouvelle copie le
suffixe suivant (`releve_01.txt`). Le résultat enregistré du dépôt et la ligne du fil, une fois
dépliée, portent ce nom ; la carte portait le nom demandé.

**Dépôt à vérifier.** Le stockage a reçu le contenu, mais Escouade ne peut pas confirmer
que Fichiers a terminé le dépôt. Le registre conserve une erreur d'appel et l'identifiant
du fichier réservé. Cette erreur ne prouve pas l'absence du fichier. Vérifiez le dossier,
le contenu et les droits avec le compte prévu. Une nouvelle demande avec un nouvel accord
pourrait déposer une deuxième copie.

Le même avertissement apparaît si Fichiers confirme le dépôt sous un autre identifiant que
celui réservé (#1246). Fichiers v1.1.1 et v1.2.0 renvoient l'élément de l'adresse appelée :
une telle réponse se contredit, par exemple derrière un intermédiaire mal réglé. Escouade garde
l'identifiant réservé dans le registre et n'affiche ni le nom ni le lien de l'autre élément.
Une confirmation sans identifiant reste un dépôt réussi.

**Ce que le collègue IA fait** : chercher des fichiers et des dossiers par leur nom (dans toute
l'arborescence quand Fichiers ouvre l'action `search` sans indexeur, au premier niveau sinon, et il
dit pourquoi),
lister le premier niveau, lister un dossier, lire un fichier texte (texte, Markdown, CSV, JSON), un
PDF, un document ou un classeur Word, Excel ou OpenDocument, et déposer un fichier texte (`.md`, `.txt` ou `.csv`,
1 Mo au plus) au premier niveau ou dans un dossier. Un fichier texte est lu jusqu'à environ 20 000
caractères (120 000 quand il est joint). Un PDF est lu par le lecteur isolé d'Escouade, jusqu'à 8 Mo,
300 pages et environ 19 000 caractères : son texte doit tenir dans un résultat d'outil
(`MAX_RESULT_CHARS`, moins 1 000), alors que joint, il va jusqu'à 120 000 caractères. Un `.docx`, un
`.odt`, un `.xlsx` ou un `.ods` est lu de la même façon, par le lecteur isolé des documents, jusqu'à 8 Mo et environ 19 000
caractères (depuis #571, qui rouvre la décision du 6 décembre 2026 prise dans #327 : voir le guide du
RSSI, « Les documents Word et OpenDocument joints »). Depuis #1407, un `.pptx` ou un `.odp` l'est
aussi, diapositive par diapositive, avec ses notes de l'orateur. Le collègue IA sait où la lecture
s'est arrêtée. Les autres fichiers (les images, par exemple) sont décrits, pas lus : le collègue IA
en donne le nom, le type, la taille et le lien.

**Ce qu'il ne fait pas** : modifier, renommer, déplacer, partager ou supprimer un fichier ; ces outils
n'existent pas. Chaque dépôt est soumis à la personne à chaque fois, quelles que soient ses règles ou
celles de l'équipe. Au premier niveau, Fichiers crée le fichier en accès restreint : seule la personne
l'ouvre, jusqu'à ce qu'elle le partage ; la carte coupe alors un texte au-delà de 2 000 caractères et
masque ce qui ressemble à un mot de passe, une clé ou un jeton. Dans un dossier, il est aussitôt
visible de ceux qui ont accès au dossier : l'appel doit tenir en entier sur la carte, sinon il est
refusé avant elle. Le contenu part directement au stockage objet de Fichiers, à l'adresse
pré-signée que Fichiers donne, sans le jeton de la personne, et seulement si cette adresse est sur
`LASUITE_DRIVE_STORAGE_URL`. Le registre inscrit chaque appel avec les identifiants des fichiers,
jamais leur contenu.

**Limites connues.**

- Lire le contenu d'un fichier demande les deux réglages de l'étape 2 chez Fichiers (`media_auth` et
  la route du proxy). Sans eux, la recherche et les listes marchent, et le collègue IA dit, pour
  chaque fichier, qu'il ne peut pas le lire et donne son lien.
- Fichiers analyse un fichier déposé (antivirus) avant de le servir : tant que l'analyse dure, le
  collègue IA dit que le fichier n'est pas encore lisible.
- Un envoi au stockage objet qui échoue laisse chez Fichiers un élément inachevé (`upload_state`
  `pending`), que Fichiers ne liste pas ; le collègue IA dit que rien n'a été déposé. Escouade ne peut
  pas le retirer : l'API externe de Fichiers n'ouvre pas la suppression, et le connecteur ne la
  demande pas. **Pour l'exploitant de Fichiers** : la commande `clean_pending_items` de Fichiers
  retire les éléments inachevés de plus de 48 heures (`--hours` pour changer ce seuil), et
  `purge_deleted_items` efface ensuite ce qu'ils auraient laissé au stockage. Le chart Helm de
  Fichiers les lance chaque nuit ; une installation sans lui les programme elle-même, par cron ou
  par `CLEAN_PENDING_ITEMS_SCHEDULE` et `PURGE_DELETED_ITEMS_SCHEDULE` (celery beat). Lu dans le
  code de Fichiers v1.1.1 et v1.2.0.
- **Avec un indexeur, la recherche se limite au premier niveau.** Quand l'exploitant de Fichiers
  branche la recherche plein texte (`SEARCH_INDEXER_*`, le service Find de La Suite) et laisse
  `FEATURES_INDEXED_SEARCH` à sa valeur par défaut (vrai), la recherche de Fichiers passe par
  l'indexeur, avec le jeton OIDC que Fichiers garde dans la session du navigateur. Un appel par
  l'API externe n'a pas de session : Fichiers v1.2.0 répond 401 (« the authentication session has
  expired ») avant d'interroger l'indexeur, alors que le jeton de la personne est accepté. Escouade
  reconnaît cette réponse (#355) : le collègue IA cherche alors dans les noms du premier niveau,
  comme quand l'action `search` n'est pas ouverte, et dit que la recherche de cette instance passe
  par un index que son API externe ne peut pas utiliser, et que reconnecter Fichiers n'y change
  rien. Un jeton que Fichiers refuse fait toujours dire à la personne de reconnecter Fichiers. Les
  listes, la lecture et le dépôt ne changent pas. Le 401 a été observé le 6 décembre 2026 sur la
  pile de test, Fichiers v1.2.0 avec un faux Find (la recherche du navigateur, elle, l'interroge) ;
  Find lui-même n'a pas été essayé. La réponse d'Escouade est essayée contre le faux Fichiers des
  tests, qui rend le même corps. Sans indexeur, la recherche cherche dans les noms de toute
  l'arborescence. `FEATURES_INDEXED_SEARCH=False` ferait de même, mais couperait aussi la recherche
  plein texte du navigateur (lu dans le code, pas essayé).
- Le nom et les accès du dossier sont lus juste avant la carte. Un dossier renommé ou partagé
  autrement pendant que la carte attend fait refuser le dépôt au moment de la reprise ; le collègue
  IA peut le proposer de nouveau.
- Comme pour Docs, le jeton Fichiers d'une personne est effacé quand elle se déconnecte elle-même
  (#75), ou quand un administrateur la retire d'Escouade ou retire le connecteur Fichiers, et révoqué
  chez le fournisseur d'identité avec `LASUITE_OIDC_REVOCATION_URL`. Une reconnexion révoque
  l'ancien jeton avec la même règle que Docs (#354) : jamais quand cela ferait tomber la nouvelle
  connexion, ni la connexion Docs de la personne.
- ProConnect n'a pas été essayé de bout en bout (seul Keycloak l'a été) ; ses limites sont celles
  de Docs.

## Brancher Microsoft 365 et Notion

**Disponible en test.** Chaque personne connecte son propre compte ; le collègue IA ne voit que sa
boîte, son agenda, ses fichiers ou ses pages Notion, avec ses droits.

Pour Microsoft 365, vous posez trois choses :

1. Une inscription d'application dans Entra, locataire unique, avec l'URI de redirection
   `<OPENBOT_PUBLIC_URL>/api/plugins/oauth/callback` (plateforme Web) et cinq permissions déléguées
   Microsoft Graph : `offline_access`, `Mail.Read`, `Mail.ReadWrite`, `Calendars.ReadWrite`,
   `Files.Read.All`. Jamais `Mail.Send`. Dans un annuaire réglé par défaut, cliquez **Accorder un
   consentement d'administrateur** : la politique de Microsoft interdit aux utilisateurs de consentir
   eux-mêmes aux courriels, à l'agenda et aux fichiers.
2. `MICROSOFT_365_TENANT_ID` dans `.env` : l'identifiant de l'annuaire ou un domaine vérifié.
3. L'identifiant d'application et le secret dans **Administration → Applications → Microsoft 365**.
   Notez la date d'expiration du secret.

Le pas à pas, le détail des permissions et les flux sortants sont dans
[la configuration](../configuration.md#microsoft-365-et-notion--le-compte-de-chaque-personne).

Pour Notion, l'exploitant pose une variable dans `.env`, puis redémarre Escouade :
`OPENBOT_CATALOGUE_APPS=notion` (`google-drive,notion` ou `google-drive notion` s'il ouvre aussi
Google Drive). Une clé mal écrite n'ouvre rien, et le journal du démarrage la nomme
(`catalogue-apps-unknown`). Sans la variable, Notion est fermé : il n'apparaît pas dans
**Administration → Applications**, et ne peut pas être ajouté (#205). Rien d'autre à poser : Escouade s'enregistre lui-même auprès du serveur MCP de Notion.
Une instance qui se sert déjà de Notion pose la variable avant la version qui le ferme. Sinon, sa
ligne reste affichée, mais ses appels, la relecture de ses outils et la connexion d'un compte sont
refusés avant tout envoi, et vous lisez : « Notion est fermé sur ce déploiement : l'exploitant ne
l'a pas nommé dans OPENBOT_CATALOGUE_APPS. Rien n'a été envoyé. » Une autre personne qui appuie sur
« Connecter » lit seulement que Notion n'est pas activé, et qu'il faut le demander à un
administrateur (#996). Une ligne ajoutée par adresse sur `mcp.notion.com` avant que l'ajout ne le
refuse est fermée de la même façon. La déconnexion d'une personne et le retrait du connecteur
révoquent encore son jeton chez Notion.

**Une personne qui se déconnecte, retirer une personne ou le connecteur (#75, #341).** Escouade
révoque d'abord chez Notion le jeton de chaque personne concernée (à `mcp.notion.com/token`, avec l'identifiant du client d'Escouade), puis
l'efface du coffre ; le registre (`mcp.account_disconnected`) dit si Notion l'a accepté, et la page
du registre dit « Non abouti » une révocation qui a échoué et la montre dans sa vue « Sans suite »
(#354). Un 200 de Notion ne compte que pour un jeton sûrement délivré au client qu'Escouade tient
aujourd'hui chez Notion : si le client a changé depuis la connexion de la personne, Notion peut
répondre 200 sans rien révoquer, et le registre dit « Non abouti » (`revocationFailure:
client_unverified`, #364, voir le guide du RSSI). Les révocations partent l'une après l'autre, 10
secondes au plus chacune : si Notion ne
répond pas, retirer le connecteur pour N personnes peut prendre jusqu'à N × 10 secondes. Microsoft
365 ne publie pas de point de révocation :
son jeton est effacé du coffre et reste valable chez Microsoft jusqu'à ce que la personne retire son
consentement (« Mes applications »).

**Une personne se déconnecte elle-même (#75).** **Connexions**, la page de l'application,
**Connecté** puis **Déconnecter votre compte**, et une confirmation qui dit ce que le fournisseur
révoque. Notion est révoqué comme au retrait (la réserve de la reconnexion, plus bas, ne vaut pas
ici). Microsoft 365 n'a rien à révoquer : la confirmation envoie la personne retirer son
consentement dans « Mes applications » de son compte Microsoft. Le jeton est effacé du coffre même
si la révocation échoue, et le registre écrit `mcp.account_disconnected` avec `reason: self` et la
personne pour auteur. Elle ne retire que son propre compte : un administrateur qui veut couper
celui d'une autre personne la retire d'Escouade, ou retire le connecteur. Un administrateur
déconnecte aussi son propre compte depuis la page d'administration du connecteur (**Votre compte**,
**Déconnecter**), avec la même confirmation (#464). Si le registre ne peut pas écrire la ligne, la
déconnexion reste faite et la page le dit ; l'échec est écrit au journal du serveur
(`oauth-disconnect-not-recorded`, sans jeton ni adresse), seule trace de cette déconnexion (#464).

**Un administrateur révoque le jeton d'une personne dans Identifiants (#464).** **Administration >
Identifiants**, **Révoquer** sur une ligne `mcp_user_token` d'un connecteur OAuth du catalogue :
Escouade révoque d'abord le jeton chez le fournisseur, avec la règle de la déconnexion (10 secondes
au plus, sans redirection, sans bloquer), puis au coffre. Le registre écrit `credential.revoked`,
avec l'administrateur pour auteur, la personne (`owner`), le connecteur (`server`) et ce que le
fournisseur a répondu ; un échec y est « Non abouti », dans la vue « Sans suite ». La connexion de
la personne reste inscrite : sa page lui dit que l'accès a été retiré et lui propose de se
reconnecter. Si elle se déconnecte ensuite, rien ne repart chez le fournisseur, et le registre le
dit (`revocationSkipped: vault_revoked`). Microsoft 365 et Docs ou Fichiers sans
`LASUITE_OIDC_REVOCATION_URL` n'ont rien à révoquer ; l'accès d'une messagerie, rangé sous le même
genre, ne part chez personne.

**La page Identifiants demande confirmation (#494).** **Révoquer** ouvre une confirmation qui dit ce
que la révocation fera ; **Annuler** n'envoie rien, et la révocation ne s'annule pas. Après, la
page dit en français ce qui s'est passé : pour le jeton d'une personne, si le fournisseur a révoqué
l'accès, s'il ne l'a pas confirmé (la ligne est alors « Non abouti » au registre, et la page dit où
la personne peut couper l'accès), ou s'il n'y a rien à révoquer chez lui (Microsoft 365 : la
personne retire son consentement dans « Mes applications » ; Docs ou Fichiers sans la variable : le
jeton y reste valable jusqu'à son expiration). Pour Docs et Fichiers, Escouade éprouve ensuite
l'autre connecteur de La Suite de la personne, comme sa propre déconnexion le fait (#522) : s'il
est tombé avec, faute de session chez le fournisseur d'identité, la page le nomme (« Sa connexion
Fichiers est tombée avec : elle devra la reconnecter si un collègue IA en a besoin ») et le
registre le porte ; sinon elle n'en dit rien. Si le registre ne peut pas écrire la ligne, la
révocation reste faite et la page le dit à part (« Le registre n'a pas pu inscrire cette
révocation : elle a bien eu lieu, et le journal du serveur la garde », #522) ; l'échec est écrit
au journal du serveur (`oauth-admin-revoke-not-recorded`, sans jeton ni adresse), seule trace de
cette révocation. Il en va de même pour tout autre identifiant, une clé de modèle par exemple :
révoqué, il est dit révoqué, même quand le registre échoue (`credential-revoke-not-recorded` au
journal du serveur). Avant #522, la page affichait alors une erreur.

**La page Identifiants nomme ce que ses clés désignent (#522).** Une ligne rangée sous un connecteur
montre son titre, celui de la page Applications, au lieu de sa clé (`google-drive`) ; le jeton d'une
personne montre son nom, ou son adresse si elle n'en a pas, comme la page Personnes, au lieu de son
identifiant. Rien d'autre n'est montré. Un connecteur retiré ou une personne effacée n'ont plus de
nom à donner : la page garde alors la clé.

**Retirer une personne ou un connecteur pendant qu'un collègue IA s'en sert (#494).** Le retrait
révoque chaque jeton sous le verrou que prend son renouvellement : un renouvellement en cours finit
d'abord, et c'est le jeton qu'il vient d'obtenir qui est révoqué chez le fournisseur. Le retrait
peut donc attendre ce renouvellement, 10 secondes au plus par jeton.

**Un registre qui échoue pendant un retrait (#522).** Le retrait d'une personne ou d'un connecteur
va au bout : chaque accès est révoqué, même quand le registre ne peut pas inscrire l'un d'eux. La
page **Personnes**, ou celle du connecteur, le dit alors à part, en alerte : « Le registre n'a pas
pu inscrire N étapes de ce retrait. Elles ont bien eu lieu, et le journal du serveur garde ce que le
registre n'a pas pu écrire. » Le journal du serveur porte une ligne par étape manquée
(`connector-retire-not-recorded` ou `connector-removal-not-recorded`), sans jeton ni adresse. Depuis
#909, le nombre d'un retrait de personne compte aussi la ligne du retrait lui-même et celles de ses
comptes reliés, écrites après eux au mieux (`admin-audit-write-failed`,
`identity-audit-write-failed` au journal du serveur). Recommencer le retrait n'est pas nécessaire :
rien n'est resté en place. Avant #522, le retrait s'arrêtait au premier échec du registre, et les
accès suivants restaient valables. Une réserve, pour le retrait d'un connecteur seulement : les
applications sœurs qu'un courtier ferme avec lui, quand elles partagent une connexion chez lui
(Arcade), sont inscrites par un autre chemin ; un registre qui y échoue arrête encore le retrait,
qu'un second retrait finit. Chez Composio, il n'y en a pas.

**Un retrait de personne qui échoue en partie (#559).** **Retirer**, dans **Personnes**, retire
d'abord l'accès de la personne, puis ses connecteurs, ses comptes reliés et ses Recorders. Chaque
partie va au bout, même quand une autre échoue. Si l'une échoue, la page le dit en alerte : «
L'accès de cette personne est retiré, mais une partie de ce qu'elle avait connecté n'a pas pu être
retirée. Réessayez dans un instant, ou consultez le journal du serveur. » Sa ligne propose encore
**Retirer** jusqu'au rechargement de la page : choisissez-le de nouveau pour finir le retrait. Si le
registre a manqué des étapes du retrait (ses connecteurs, et depuis #909 la ligne du retrait
lui-même et ses comptes reliés), la page le dit aussi, à part, avec leur nombre, comme pour un
retrait réussi : ces étapes ont eu lieu. Avant #559, ce nombre se perdait avec l'échec, et la page
ne montrait que « Impossible de modifier cette personne ». Le journal du serveur porte une ligne
`person-retire-failed` : l'identifiant de la personne, la raison de l'échec sans requête ni valeurs,
et `notRecorded` quand le registre a manqué des étapes.

**Une reconnexion (#354).** Le nouveau jeton remplace l'ancien dans le coffre, mais Escouade ne
révoque pas l'ancien chez Notion, par arbitrage du pilote. Que cette révocation ne retire pas aussi
la nouvelle connexion est déduit de la façon dont le serveur d'autorisation de Notion se présente,
pas vérifié contre le vrai Notion. Si c'était faux, chaque reconnexion couperait la connexion
qu'elle vient de faire. Le registre l'écrit (`mcp.replaced_grant_kept`, `why: reach_unverified`,
« Laissé en place (voulu) »), hors de la vue « Sans suite ». L'ancien jeton peut rester valable
chez Notion jusqu'à son expiration : le retrait de la personne ou du connecteur révoque le jeton en
service, pas forcément l'ancien (voir le guide du RSSI). Microsoft 365 : rien ne part, comme au
retrait.

L'ajout par adresse est refusé sur `graph.microsoft.com` et `mcp.notion.com` : ces deux connecteurs ne
passent que par le compte de chaque personne, jamais par un jeton saisi pour tout le monde.

Ce que le connecteur Microsoft 365 fait : chercher, lire et résumer les courriels, préparer des
brouillons, lire l'agenda, proposer des créneaux, créer une invitation, chercher et lire les fichiers.
Il n'envoie aucun courriel : l'outil n'existe pas. Une invitation est soumise à la personne à chaque
fois, quelles que soient ses règles ou celles de l'équipe ; seul « laisser l'action à la personne »
est plus strict, par une règle ou par le réglage des envois, qui vaut aussi pour un événement sans
invités. Avec des invités, l'invitation part chez eux dès sa création : elle doit tenir en entier
sur la carte d'Escouade, soit 20 invités au plus, un texte de 2 000 caractères au plus et rien de
masqué. Sinon elle est refusée avant la carte (`mcp.call_rejected`, `refusal: not_shown_whole`), et
le collègue IA peut la raccourcir. Sans invités, rien ne part chez personne : la carte coupe alors un
texte long, comme ailleurs. Le registre inscrit chaque lecture et chaque écriture avec les identifiants touchés
(message, événement, fichier, destinataires), jamais leur contenu.

Ce qu'un tiers a écrit arrive au modèle dans l'enveloppe des contenus extérieurs, sans les
caractères invisibles qui peuvent y cacher une consigne, comme le texte d'un PDF et un courriel de la
messagerie IMAP (#328). Cela vaut pour un courriel (sujet, aperçu, texte, noms et adresses, noms des
pièces jointes), une invitation (titre, lieu, organisateur, participants) et un fichier (son nom,
celui d'un dossier, son texte). Le texte d'un courriel est nettoyé après sa conversion du HTML par
Microsoft. Chaque champ d'une ligne y tient sur une ligne : une fin de ligne devient une espace.
Le lien vers Outlook ou SharePoint qu'Escouade écrit sur un sujet ou un nom de fichier mène toujours
à son message, à son événement ou à son fichier : un sujet piégé ne peut plus l'envoyer ailleurs.
Il en va de même pour les liens de Docs, de Fichiers et de Google Drive. Hors d'un lien, un nom,
un lieu, un aperçu ou un type ont leur Markdown échappé : ils ne font ni image, ni lien, ni titre
(#346). Un nom est cité entre guillemets. Une adresse n'arrive que valide, entre `<…>`, sinon le
collègue IA lit `(unreadable address)` (#358). Le détail des règles est dans le guide du RSSI.

**Le compte rendu au retour du consentement (Docs, Fichiers, Google Drive, Notion).** Avant de
ranger le jeton, Escouade demande au fournisseur à qui est le compte, et le compare à l'adresse de la
personne dans Escouade, sans tenir compte de la casse : Docs et Fichiers par `users/me/` (que
`EXTERNAL_API` ouvre par défaut : `get_me`), Google Drive par `about.get` (le scope `drive.readonly`
suffit), Notion par l'outil `notion-get-self` de son serveur MCP. Rien à poser de plus. Un autre
compte, ou un fournisseur qui ne répond pas, fait refuser la connexion : rien n'est rangé, et le
registre l'inscrit (`mcp.account_refused`, parmi les refus). Pour un autre compte, la personne lit
chez qui il est (Google, Notion, ou son fournisseur d'identité pour Docs et Fichiers) et les deux
causes possibles : une autre personne restée connectée chez ce fournisseur dans ce navigateur, ou
son propre compte ouvert à une autre adresse (un alias, un compte personnel).

**Le jeton d'un autre compte est révoqué chez le fournisseur**, sans être attendu, en parallèle de
la redirection : la personne n'attend pas la révocation, et son issue ne change pas le refus. Google
Drive à `oauth2.googleapis.com/revoke`, Notion au point de révocation que publie son serveur
d'autorisation, Docs et Fichiers à `LASUITE_OIDC_REVOCATION_URL` si elle est posée. **Un compte
inconnu n'est pas révoqué** (#341) : ce peut être celui de la personne elle-même, et la révocation
ferait tomber sa propre connexion déjà rangée. Le registre dit ce qu'il en est advenu :
`mcp.refused_grant_revoked`, ou `mcp.refused_grant_left_live` avec la raison (`status_400`,
`timeout`, `no_revocation_url`…, ou `account_unknown` quand la révocation n'est pas demandée), que la
page du registre dit « Non abouti » et montre dans sa vue « Sans suite ». Un rangement qui échoue
après un consentement accepté est inscrit aussi (`mcp.unrecorded_grant_left_live`, sans
révocation). Le détail est dans le [guide du RSSI](rssi.md#ce-quun-collègue-ia-peut-faire).

Limites :

- Pour Docs et Fichiers, la personne doit s'être connectée une fois à l'application elle-même : elle
  ne crée pas de compte depuis l'API externe. Sinon elle refuse son jeton, et la connexion est
  refusée.
- Google Drive et Notion ne donnent que l'adresse du compte, sans ses alias. Une personne qui connecte
  un compte Google ou Notion ouvert à une autre adresse que celle d'Escouade (un compte personnel,
  ou un alias) est refusée. Pour Notion, un compte sans adresse aussi.
- La lecture du compte Notion tient en 15 secondes au plus, poignée de main MCP comprise : un serveur
  de Notion muet fait refuser la connexion au bout de ce délai.
- Microsoft 365 n'est pas vérifié, par décision : seul `GET /me` dirait le compte sans refuser à tort
  un alias ou un nom principal (UPN), et il demande la permission `User.Read`, qu'il faudrait
  consentir de nouveau sur chaque annuaire.
- Sans `LASUITE_OIDC_REVOCATION_URL`, le jeton refusé de Docs ou de Fichiers n'est pas révoqué : il
  expire à sa date chez le fournisseur d'identité. Un compte inconnu non plus, chez aucun
  fournisseur : son jeton reste valable jusqu'à son expiration.
- Chez Google, révoquer retire tout l'accès que ce compte Google avait donné au projet Google
  d'Escouade, pas seulement ce jeton : c'est ce que documente Google (« Token revocation »). Si le
  compte refusé est celui d'une autre personne d'Escouade qui a connecté Google Drive (la session
  d'Alice restée ouverte sur le poste de Bruno), la connexion d'Alice cesse donc de marcher : elle
  connecte de nouveau Google Drive. C'est pourquoi un compte inconnu n'est pas révoqué : ce pourrait
  être celui de Bruno.
- Chez Keycloak, révoquer fait tomber les connexions faites avec le même client depuis la même
  session SSO : les connexions Docs et Fichiers qu'Alice a faites depuis sa session restée ouverte
  sur le poste de Bruno (vérifié sur Keycloak 26.1.3, voir le guide du RSSI).

## Brancher Google Drive

**Disponible en test.** Un collègue IA cherche et lit les fichiers du Google Drive de la personne qui
lui parle, avec son compte Google et ses droits. Escouade appelle l'API REST de Drive
(`www.googleapis.com/drive/v3`), pas le serveur MCP de Google, réservé aux projets inscrits à son
programme de préversion. Fermé par défaut : l'exploitant le nomme d'abord dans
`OPENBOT_CATALOGUE_APPS` (`google-drive`, ou `google-drive,notion`), puis un administrateur l'ajoute,
avec le compte de chaque personne. Sans la variable, Google Drive n'apparaît pas dans **Administration
→ Applications**, et une ligne déjà en base n'appelle plus Google (#205).
Les Google Docs, Sheets et Slides sont exportés en texte ; depuis #571, un document ou un classeur
Word, Excel ou OpenDocument déposé tel quel est téléchargé, puis lu par le même lecteur qu'une pièce
jointe (voir le guide du RSSI, « Les documents Word et OpenDocument joints »).

**Les droits.** Le collègue IA ne voit que ce que la personne qui lui parle peut ouvrir dans son
Drive : c'est Google qui décide, avec son jeton. Un collègue IA d'équipe publié prend le compte de la
personne qui lui parle, avec son accord, jamais celui de son propriétaire, même quand un
administrateur lui a donné Google Drive et que son propriétaire a connecté le sien. Une personne qui
n'a pas connecté son Drive est invitée à le faire ; rien ne part sur le compte d'un autre. Avant
#601, ce collègue IA lisait le Drive de son propriétaire pour toute personne qui lui parlait, y
compris par une tâche programmée ou une consultation. L'ajout par adresse est refusé sur tout
`googleapis.com` (`www`, `content`, `drive` et les autres) : Google y sert la même API Drive.

**« Autoriser une fois ».** Sur le collègue IA d'équipe d'un autre, l'accord d'une fois de la
personne n'est dépensé que par l'appel qui part vraiment, après le don, les règles et sa validation.
Un appel qu'une règle refuse, ou une écriture qui attend encore sa validation, le lui laisse ; une
écriture qu'elle valide part sur cet accord (#601). La lecture faite avec le compte de la personne
pour préparer la carte de validation (par exemple le document parent pour Docs, le dossier pour
Fichiers) part sur cet accord sans le dépenser : elle fait partie de l'action. Si la personne refuse
la validation, l'accord lui reste.

**Ce qu'il faut.** Un projet Google Cloud de l'administration, où vous posez trois choses :

1. L'API Google Drive activée (`drive.googleapis.com`), et elle seule.
2. L'écran de consentement OAuth, avec un seul scope : `https://www.googleapis.com/auth/drive.readonly`.
   Tant que l'application est en mode « Test », seuls les comptes listés comme testeurs peuvent
   consentir.
3. Un client OAuth de type « Application Web », avec l'URI de redirection
   `<OPENBOT_PUBLIC_URL>/api/plugins/oauth/callback`, au caractère près.

Puis, dans **Administration → Applications → Google Drive** : activer Google Drive, coller l'identifiant
et le secret du client, et accorder les outils voulus aux collègues IA (**Donner des outils…**). La
page affiche l'URI de redirection exacte à déclarer.

**Le scope.** `drive.readonly`, seul : Google refuse toute écriture avant Escouade. Pas de `openid`,
d'`email` ni de `userinfo.email` : un scope de plus obligerait chaque personne à consentir de nouveau.
Escouade demande un accès hors ligne (`access_type=offline`, `prompt=consent`) pour recevoir un jeton
de rafraîchissement, chiffré dans le coffre du déploiement et jamais montré au modèle.

**Ce que le collègue IA lit** : chercher des fichiers par leur nom et leur texte (`search_files`),
lister les plus récents (`list_recent_files`), lire la fiche d'un fichier (`get_file_metadata` :
nom, type, taille, propriétaire, date, lien) et lire son texte (`read_file_content`). Un Google
Docs, Sheets ou Slides est exporté en texte (en CSV pour Sheets) ; un fichier texte est lu tel quel ;
un document ou un classeur Word, Excel ou OpenDocument est lu par le lecteur isolé d'Escouade
(depuis #571), une présentation PowerPoint ou OpenDocument aussi (depuis #1407). Un PDF ou une image
déposés tels quels ne sont pas lus : le collègue IA donne
leur nom, leur type et leur lien. Les drives partagés sont compris. Le registre inscrit chaque appel avec les identifiants
des fichiers, jamais leur contenu.
**Ce qu'il ne fait pas** : créer, copier, modifier, partager ou supprimer un fichier.

**Le compte vérifié.** Au retour du consentement, Escouade lit l'adresse du compte Google
(`about.get`, champ `user.emailAddress`, avec le scope `drive.readonly` déjà accordé, sans suivre de
redirection) et la compare à celle de la personne dans Escouade. Un autre compte est refusé, rien
n'est rangé, et le jeton refusé est révoqué chez Google (voir plus haut). Un compte que Google ne dit
pas est refusé aussi, sans révocation.

**Le jeton révoqué quand Escouade cesse de le détenir (#75, #341).** Quand une personne se
déconnecte elle-même (**Connexions**, la page de Google Drive, **Déconnecter votre compte**), ou
qu'un administrateur la retire d'Escouade ou retire le connecteur Google Drive, Escouade révoque
d'abord le jeton de
chaque personne chez Google (`oauth2.googleapis.com/revoke`, le jeton seul), puis l'efface du coffre.
Le registre (`mcp.account_disconnected`) dit si Google l'a accepté, et la page du registre dit
« Non abouti » une révocation qui a échoué et la montre dans sa vue « Sans suite » (#354). Un échec
ne bloque ni le retrait ni la déconnexion. Chez Google, la révocation retire tout l'accès que ce
compte avait donné au projet d'Escouade.

**Limites connues.**

- Google ne donne que l'adresse principale du compte, jamais ses alias. Une personne dont l'adresse
  dans Escouade est un alias de son compte Google, ou qui connecte un compte Google à une autre
  adresse (un compte personnel), est refusée.
- Une reconnexion remplace le jeton dans le coffre sans révoquer l'ancien chez Google, par choix
  (#354) : Google retirerait tout l'accès du compte au projet d'Escouade, la nouvelle connexion
  comprise. L'ancien jeton tombera avec la nouvelle connexion, quand Escouade la révoquera (personne
  ou connecteur retiré) ; la ligne de la connexion au registre le dit (`previousGrant: same_grant`).
- Les révocations d'un retrait partent l'une après l'autre, 10 secondes au plus chacune : si Google
  ne répond pas, retirer le connecteur pour N personnes peut prendre jusqu'à N × 10 secondes.
- Un fichier de plus de 20 000 caractères est coupé, et le collègue IA le dit.
- Pas essayé contre le vrai Google dans ce dépôt : la vérification du compte et la révocation le sont
  contre un Google simulé.

## Brancher la messagerie (IMAP et SMTP)

**Disponible en test.** Un collègue IA cherche, lit, résume, classe les courriels d'un agent et lui
prépare des brouillons, dans sa boîte sur la messagerie de l'administration (OX App Suite de La
Suite de l'État, Zimbra, BlueMind, Exchange sur site), par IMAP et SMTP : voir aussi
[La Messagerie de La Suite](#la-messagerie-de-la-suite). Il envoie aussi, mais seulement dans l'organisation et après la
validation de l'agent, à chaque fois. Escouade parle lui-même IMAP et SMTP : aucun serveur MCP à part,
aucun service tiers. Exchange Online (Microsoft Graph) n'est pas couvert ici.

**Ce qu'il faut.** L'adresse des serveurs IMAP et SMTP de la messagerie, les domaines de
l'organisation, et pour chaque agent son identifiant et un mot de passe (de préférence un mot de passe
d'application, si la messagerie en délivre).

1. **Dans `.env`** d'Escouade, puis redémarrer :

   ```bash
   MESSAGERIE_IMAP_URL=imaps://imap.ministere.fr
   MESSAGERIE_SMTP_URL=smtps://smtp.ministere.fr
   MESSAGERIE_DOMAINES=ministere.fr,prefecture.ministere.fr
   ```

   `imaps://` et `smtps://` chiffrent dès la connexion (ports 993 et 465 par défaut) ; `imap://` et
   `smtp://` exigent STARTTLS (ports 143 et 587). Le clair n'est admis que pour un hôte nommé dans
   `MCP_ALLOWED_HOSTS`. Les domaines sont exacts : un sous-domaine s'écrit à part. Tant qu'une
   variable manque ou ne vaut rien, l'application n'est pas proposée et aucun appel ne part.
2. **Administration → Applications → Messagerie** : activer la messagerie, puis donner ses outils aux
   collègues IA voulus (**Donner des outils…**).
3. **L'accès de chaque agent**, dans le coffre du déploiement, par l'exploitant, sur la machine du
   serveur. Le script lit deux lignes sur son entrée standard (l'identifiant, puis le mot de passe),
   jamais en argument, et refuse une entrée qui est un terminal : le mot de passe s'y afficherait.
   L'agent est désigné par l'adresse avec laquelle il se connecte à Escouade :

   ```bash
   cd server
   read -r IDENTIFIANT && read -rs MOT_DE_PASSE && printf '%s\n%s\n' "$IDENTIFIANT" "$MOT_DE_PASSE" \
     | bun --env-file=../.env scripts/messagerie-acces.ts poser agent@ministere.fr
   # Pour le retirer :
   bun --env-file=../.env scripts/messagerie-acces.ts retirer agent@ministere.fr
   ```

   Avec la composition Docker, le script est dans l'image du serveur, qui a déjà `DATABASE_URL` et
   `KEY_ENCRYPTION_KEY` : remplacer `bun --env-file=../.env scripts/messagerie-acces.ts` par
   `docker compose exec -T -w /app/server server bun scripts/messagerie-acces.ts` (même tube,
   mêmes arguments). `-w /app/server` vaut pour l'image de la composition comme pour l'image
   publiée.

   Un troisième argument donne l'adresse d'envoi quand elle n'est pas celle de connexion. L'accès est
   chiffré par `KEY_ENCRYPTION_KEY`, comme les autres clés du coffre ; un nouvel accès remplace
   l'ancien. Il est révoqué quand l'agent est retiré d'Escouade ou que l'application est retirée.

   Après mise à jour, faites actualiser les fenêtres d'Escouade avant de valider les courriels.
   La carte privée d'envoi ou de brouillon indique l'adresse d'expédition. Les anciennes demandes
   sans adresse doivent être refusées et reformulées. Une adresse d'expédition différente au
   moment de l'écriture bloque l'opération. Les règles existantes pour les brouillons restent
   en vigueur. Les validations de ces deux actions se font dans Escouade, y compris pour les
   demandes commencées dans Slack ou Teams.

Le détail des variables et des limites est dans
[la configuration](../configuration.md#messagerie-de-lorganisation-imap-et-smtp--laccès-de-chaque-personne).

**Si la messagerie ne répond pas.** Quand le serveur refuse la connexion, ne répond pas, ne salue
pas à temps ou ne parle pas IMAP ou SMTP (une messagerie qui n'ouvre que son API web), le collègue
IA lit « La messagerie n'a pas pu être jointe », avec le code système (`ECONNREFUSED`,
`ETIMEDOUT`…), et rien n'est lu, écrit ni envoyé : le reçu d'un envoi dit « non envoyé », pas
« incertain » (#1404). Vérifiez que `MESSAGERIE_IMAP_URL` et `MESSAGERIE_SMTP_URL` désignent un
service IMAP et SMTP joignable depuis le serveur d'Escouade.

**Ce que le collègue IA fait** : lister les dossiers, chercher dans un dossier (25 messages au plus),
lire un message (texte, en-têtes, pièces jointes numérotées avec leur nom, leur type et leur
taille), lire le texte d'une pièce jointe PDF ou texte (`read_attachment`), rassembler les derniers
messages d'un dossier pour les résumer, préparer un brouillon dans le dossier des brouillons,
déplacer un message d'un dossier à un autre, et envoyer. Après un envoi accepté, Escouade dépose
le courriel tel qu'il est parti (mêmes octets, même Message-ID, marqué lu) dans le dossier des
messages envoyés de l'agent, comme un logiciel de messagerie (#1402) : OX App Suite, Dovecot,
BlueMind, Zimbra et Exchange sur site ne gardent pas eux-mêmes ce qu'on leur soumet en SMTP. Ce
dossier est celui que le serveur déclare `\Sent`, sinon un dossier du premier niveau nommé
exactement `Sent`, `Sent Items`, `Sent Messages`, `Envoyés`, `Éléments envoyés` ou
`Messages envoyés`. Un dossier qui porte déjà ce Message-ID n'en reçoit pas un second : la
recherche ne voit qu'une copie déjà présente au moment du dépôt, parmi les messages arrivés depuis
la veille. Pour une messagerie qui garde elle-même la copie, surtout si elle la dépose après coup,
`MESSAGERIE_COPIE_ENVOYES=non` coupe le dépôt.
**Ce qu'il ne fait pas** : transférer, supprimer, envoyer en copie cachée ou avec une pièce jointe, ni
choisir l'expéditeur ; ces outils et ces champs n'existent pas. Il ne déplace rien vers la corbeille,
qui reviendrait à supprimer, ni vers une boîte d'envoi, et ne déplace aucun brouillon. Une lecture ne
marque pas le message comme lu. Ce que l'expéditeur a écrit (sujet, texte, noms et adresses de
l'expéditeur et des destinataires, Message-ID, noms des pièces jointes) arrive au modèle dans
l'enveloppe des contenus extérieurs, sans les caractères invisibles qui peuvent y cacher une
consigne, comme le texte d'un PDF (#298). Chaque champ d'en-tête et chaque nom de dossier y tient
sur une ligne, le Message-ID est borné à 998 octets (#310) et un nom de dossier à 200 caractères
(#335). Hors des noms de dossiers, ces champs ont leur Markdown échappé. Une adresse n'arrive que
valide, entre `<…>` ; sinon le collègue IA lit `(unreadable address)` (#346, #358). Un dossier
dont le nom porte un caractère invisible, de contrôle (une tabulation) ou une fin de ligne, ou passe 200 caractères, est montré nettoyé ou coupé, avec une mention qui dit que le
collègue IA ne l'ouvre pas : l'agent l'ouvre lui-même dans sa messagerie. Le rôle d'un dossier
(Drafts, Sent, Trash…) n'est montré que si le serveur le déclare (SPECIAL-USE ou XLIST). Le dossier
des brouillons est celui que le serveur déclare `\Drafts`, sinon un dossier du premier niveau nommé
exactement `Drafts` ou `Brouillons` (à la racine de l'espace personnel : `INBOX.Drafts` sous
Courier-IMAP), jamais un dossier rangé sous un autre (#335). Une messagerie qui range ses brouillons
plus bas sans déclarer `\Drafts` n'a donc pas de brouillons pour le collègue IA : déclarez-le
(SPECIAL-USE, RFC 6154).

**Recherche dans un dossier.** `search_mail` exige au moins un critère et les combine tous.
Le serveur IMAP cherche le texte (`query`) dans le sujet, l’expéditeur ou le corps. Il filtre aussi
sur l’expéditeur (`sender` pour le champ De), un destinataire (`to`), une copie (`cc`) et les jours
d’envoi (`since` inclus, `before` exclu, au format `AAAA-MM-JJ`). Les critères IMAP `SENTSINCE` et
`SENTBEFORE` portent sur le jour de l’en-tête `Date`, sans conversion de fuseau. L’horodatage
affiché est en UTC. Une date absente ou mal formée dépend du traitement du serveur.

IMAP peut trouver une adresse dans un nom affiché ou une adresse plus longue. Escouade vérifie
donc les adresses complètes dans les enveloppes des 25 premiers candidats au plus, par uid
décroissant, sans télécharger le corps pour cette recherche. Chaque filtre attend une seule
adresse sans nom, avec la casse exacte avant le `@`. Pour un domaine internationalisé, la recherche
IMAP accepte les deux écritures, par exemple `école.example` et `xn--cole-9oa.example`.
Le filtre `sender` écarte les messages qui déclarent plusieurs expéditeurs. Ces en-têtes ne
permettent pas d’authentifier une personne.

La recherche affiche 10 messages par défaut, au plus 25. Elle signale un résultat partiel lorsque
des candidats restent à vérifier ou des résultats à afficher. Le dossier et l’uid servent ensemble
à relire le message dans cette boîte tant que la validité des uid du dossier (`UIDVALIDITY`) reste
la même. Après déplacement ou recréation du dossier, relancez la recherche. Le `Message-ID`
lu dans le message peut manquer ou être réutilisé. Il ne garantit pas l’unicité d’un échange.

**Les pièces jointes reçues, lues sur place.** Le collègue IA lit le texte d'une pièce jointe PDF ou
texte, une à la fois. Lire est une lecture, sans carte de validation : il peut le faire de lui-même,
pas seulement quand l'agent le demande, et un courriel peut l'y inviter. Un PDF passe par le lecteur
des PDF joints, dans le conteneur, sous ses limites (8 Mo, 300 pages, 20 secondes, 512 Mo de
mémoire), dans un processus à part, sans secret dans son environnement et dont les voies réseau de
pdf.js sont fermées. Sous Linux, ce processus est aussi isolé par le noyau (#609) : ni réseau, ni
programme lancé, ni lecture de l'environnement du serveur ; voir « Isolé par le noyau » dans le
[guide du RSSI](rssi.md#les-pdf-joints). Un fichier texte se lit s'il pèse 1 Mo au plus et se décode
dans le jeu de caractères qu'il annonce. Le texte rendu tient dans 19 000 caractères, coupure dite. Les images, les
documents Office et les archives ne sont pas lus. **Rien ne part vers un service externe, l'OCR
compris** : un PDF scanné reste illisible, même si l'OCR des PDF joints est ouvert
(`OCR_*`), et le collègue IA le dit. Le texte lu arrive au modèle dans l'enveloppe des contenus
extérieurs, comme le corps du message.

**La mémoire du serveur.** Lire un message, le résumer ou en lire une pièce jointe charge le message
entier, jusqu'à 10 Mo, pièces jointes comprises ; pour lire ou résumer, le serveur ne garde des
pièces jointes que leur liste, et pour lire une pièce jointe, que celle-ci (#350). Le serveur lit
quatre messages à la fois, toutes personnes confondues,
et un à la fois pour une même personne ; les autres demandes attendent leur tour sans connexion
ouverte. Le collègue IA répond que la messagerie est occupée, et qu'un nouvel essai peut aboutir,
quand seize personnes attendent déjà leur tour (les lectures qui attendent derrière une autre de la
même personne ne comptent pas dans ces seize), quand une personne a déjà huit lectures en cours ou
en attente, ou quand une demande a attendu sa place une minute (derrière d'autres lectures de la
même personne, une ou jusqu'à sept, il dit que celles-ci ne sont pas finies). Quand l'agent arrête
le collègue IA
(bouton Stop), une demande qui attend rend sa place tout de suite, et une lecture en cours s'arrête.

**Les connexions à la messagerie.** Lister les dossiers, chercher, classer et déposer un brouillon
ouvrent chacun une connexion IMAP : **deux à la fois au plus par personne**, à part des lectures, qui
ne les attendent jamais. Les suivantes attendent une minute au plus. Une personne n'ouvre donc pas
plus de trois connexions à la fois depuis un serveur Escouade, sous la limite par défaut d'un serveur
comme Dovecot (dix par personne et par adresse).

**Les règles par défaut.**

- **Aucun envoi sans validation.** Chaque envoi est soumis à l'agent, à chaque fois, quelles que
  soient ses règles ou celles de l'équipe : la carte montre les destinataires, le sujet et le texte
  en entier, et n'offre que **Autoriser une fois** et **Refuser**. Un envoi que la carte ne montrerait
  pas en entier (plus de 2 000 caractères, plus de 20 destinataires) est refusé avant elle.
- **Ni envoi ni transfert hors de l'organisation.** Un destinataire hors de `MESSAGERIE_DOMAINES`
  fait refuser l'envoi avant la carte, puis de nouveau au moment d'envoyer. Un brouillon suit la
  même règle, parce qu'une messagerie peut envoyer ce qu'on dépose dans un dossier : hors de
  l'organisation, l'agent écrit lui-même. Une adresse qui route ailleurs
  (`agent%externe.fr@ministere.fr`, `externe.fr!agent@ministere.fr`) est refusée : Postfix et
  sendmail la réécrivent vers l'extérieur.
- **Les pièces jointes ne partent jamais** : l'envoi et le brouillon n'en prennent aucune.

**L'accès, jamais montré.** Le collègue IA ne voit ni l'identifiant ni le mot de passe : aucun outil
ne les prend ni ne les rend. Il n'ouvre que la boîte de l'agent qui lui parle, jamais celle du
propriétaire d'un collègue IA d'équipe, et seulement pendant sa session : une routine ou une
responsabilité lancée sans l'agent ne l'ouvre pas. La conversation d'une tâche lancée depuis un
point de suivi reste aussi sans accès à la messagerie, y compris à la reprise. Pour consulter sa
boîte, l'agent ouvre un sujet ordinaire. Le registre indique `outside_session` en cas de refus
hors session, avant toute demande de validation.

**Le registre** inscrit chaque lecture et chaque écriture avec le dossier, l'identifiant du message
(uid, Message-ID), le nom et le numéro d'une pièce jointe lue et, pour un envoi ou un brouillon, les
destinataires ; jamais un sujet, un texte, le contenu d'une pièce jointe ou l'accès.

**En cas de refus partiel**, le serveur SMTP accepte le message pour une partie des adresses.
Lisez la décision dans le registre, même si l'appel a réussi. Le champ `recipients` garde
les adresses demandées et peut inclure deux fois une adresse figurant en copie. Seul le reçu
dans le fil de la personne distingue les adresses acceptées et refusées. Pour vérifier le résultat,
rapprochez le bilan et le journal de votre serveur de messagerie à l'aide du `Message-ID` quand il
est disponible. Une acceptation SMTP ne confirme pas la remise en boîte. Si le résultat
reste incertain, vérifiez-le avant de proposer un nouvel envoi. Chaque nouvelle tentative
demande une nouvelle validation.

**Limites connues.**

- Aucun écran ne permet encore à l'agent de poser son accès lui-même : l'exploitant le pose.
- La copie d'un envoi accepté dans le dossier des messages envoyés (#1402) suppose un dossier que le
  serveur déclare `\Sent` ou qui porte l'un des noms usuels ; sinon le collègue IA dit qu'aucune
  copie n'a été déposée. Une messagerie qui dépose elle-même sa copie après coup en aura deux :
  `MESSAGERIE_COPIE_ENVOYES=non`.
- Un envoi resté sans réponse au bout de 30 secondes est peut-être parti : le collègue IA lit qu'il
  a peut-être eu lieu, avec pour consigne de vérifier avant de réessayer. C'est une consigne qu'il
  lit, pas un blocage : un nouvel envoi identique reste possible (#516), mais il repasse par la carte
  de l'agent, qui le dit depuis #1492. La carte d'un même courriel (mêmes destinataires, même objet,
  même texte, même expéditeur, même collègue IA), dans la même conversation, dit « déjà parti » quand
  le serveur d'envoi a accepté le premier, et « peut-être déjà envoyé » quand son résultat est
  incertain, perdu ou pas encore connu : l'agent vérifie auprès d'un destinataire avant de
  l'autoriser. Elle ne dit rien pour un courriel qui diffère d'un mot ou d'une adresse, ni dans une
  autre conversation, ni quand le premier n'est pas parti (non envoyé, refusé par le serveur ou par
  l'agent). Autoriser le second l'envoie : c'est un avertissement, pas un refus. Quand la
  connexion échoue avant l'authentification (chiffrement impossible, serveur introuvable) ou
  n'aboutit pas (serveur qui refuse, ne répond pas ou ne salue pas en SMTP, #1404), la réponse
  qu'il lit dit que rien n'est parti.
- Une messagerie qui envoie ce qu'on dépose dans un dossier (l'option `OUTBOX` de Courier-IMAP,
  par exemple) ne doit pas avoir cette option ouverte. Escouade refuse les dossiers nommés comme une
  boîte d'envoi (Outbox, Boîte d'envoi, À envoyer…) ou marqués `\Outbox`, ne déplace aucun
  brouillon et n'adresse un brouillon qu'aux domaines de l'organisation, mais ne peut pas connaître
  un dossier d'envoi baptisé autrement.
- Avec un collègue IA d'équipe publié par quelqu'un d'autre, la messagerie est toujours celle de
  l'agent qui lui parle, jamais celle de son auteur, mais la question « utiliser votre propre
  compte » des collègues IA d'équipe n'est pas posée avant une lecture. Chaque envoi reste soumis.
- Microsoft Graph (Exchange Online) viendra ensuite ; pour Exchange Online aujourd'hui, voir
  Microsoft 365 ci-dessus (sans envoi).

### La Messagerie de La Suite

**La Suite numérique de l'État.** Sa messagerie repose sur OX App Suite, avec Dovecot pour IMAP
et Postfix pour SMTP ([dépôt `suitenumerique/messagerie`](https://github.com/suitenumerique/messagerie)).
Escouade s'y branche comme à toute messagerie IMAP et SMTP, par les trois étapes plus haut :

- **Serveurs.** Les adresses IMAP et SMTP de soumission se demandent à l'opérateur. Relevé du
  14 décembre 2026, sans identifiant : IMAP sur le port 993 et SMTP sur le port 465, chiffrés dès
  la connexion. On écrit donc `imaps://…` et `smtps://…`. Escouade exige un certificat valide pour
  le nom écrit : demandez à l'opérateur le nom que couvre le sien.
- **Authentification.** Escouade présente un identifiant et un mot de passe (`PLAIN`, sinon
  `LOGIN`), méthodes que ces serveurs annoncent. Ils annoncent aussi `OAUTHBEARER`, qu'Escouade ne
  prend pas en charge : il faudrait savoir quel fournisseur émet les jetons que Dovecot accepte
  (ProConnect ou un fournisseur propre à OX). `XOAUTH2` n'est pas annoncé.
- **Mot de passe d'application.** Préférez un mot de passe propre à la boîte et révocable à celui
  de l'agent. La Régie gère les boîtes par dimail, l'API de provisionnement d'OX
  ([interopérabilité dimail](https://github.com/suitenumerique/people/blob/main/docs/interoperability/dimail.md)).
  C'est l'API de dimail qui crée des mots de passe d'application par boîte, de type `imap`
  notamment ([schéma de l'API dimail](https://api.osprod.dimail1.numerique.gouv.fr/openapi.json),
  `POST /domains/{domain_name}/mailboxes/{user_name}/app_passwords`) ; La Régie n'en propose pas
  (relevé du 14 décembre 2026). Il va au coffre par `messagerie-acces.ts` (étape 3). À demander à
  l'opérateur : qui crée ce mot de passe, si un mot de passe de type `imap` vaut aussi pour la
  soumission SMTP (dimail n'a pas de type `smtp`, et Escouade présente le même accès aux deux
  serveurs), et s'il admet qu'un logiciel tiers se connecte en IMAP et en SMTP.
- **Copie des envois.** OX ne garde pas, d'ordinaire, ce qu'on lui soumet en SMTP : Escouade dépose
  lui-même la copie d'un envoi accepté dans les envoyés de l'agent (#1402). Si deux copies
  apparaissent au premier essai, posez `MESSAGERIE_COPIE_ENVOYES=non`.
- **Ce que le collègue IA y fait** : les outils et les limites décrits plus haut, sans différence.
- **Limites connues.** Escouade n'a pas encore été essayé sur une boîte réelle de ce service. Les
  essais ont été faits sur un Dovecot local, le même logiciel que sa partie IMAP, avec un serveur
  SMTP de laboratoire. L'essai rejouable ci-dessous se lance sur une boîte d'essai du service dès que
  l'opérateur en délivre une, avec son mot de passe d'application.

**Messages, de la Suite territoriale : non pris en charge.** Messages ne sert aucun client IMAP ou
POP3, par choix ([README de Messages](https://github.com/suiteterritoriale/messages#based-on-standards)).
Pour les messages eux-mêmes, son API externe ne fait aujourd'hui qu'envoyer
([`submit.py`](https://github.com/suiteterritoriale/messages/blob/main/src/backend/core/api/viewsets/submit.py),
`POST /api/v1.0/submit/`) ; leur lecture est prévue, mais commentée dans le code
([`enums.py`](https://github.com/suiteterritoriale/messages/blob/main/src/backend/core/enums.py)),
et la réception passe par des webhooks sortants. Escouade ne peut donc ni chercher ni lire les
échanges d'une boîte Messages.

Ce que voit l'administrateur s'il essaie : la configuration ne vérifie que la forme des trois
adresses. Des adresses vers Messages sont donc admises, et l'application s'active comme une autre.
L'échec n'apparaît qu'au premier usage, dans la réponse du collègue IA et au registre : « La
messagerie n'a pas pu être jointe » quand aucun serveur IMAP ne répond (#1404), ou « La connexion à
la messagerie a échoué avant toute authentification » quand le chiffrement est impossible ou l'hôte
introuvable. Dans les deux cas, rien n'est lu, écrit ni envoyé. Un adaptateur limité à l'envoi
viendra si un client de la Suite territoriale le demande (décision du pilote sur #1050,
14 décembre 2026).

### Essai rejouable sur une boîte de test

Pour vérifier une messagerie avant de l'ouvrir aux agents, ou après une mise à jour de son service,
l'exploitant joue un essai sur une **boîte d'essai**, qui ne sert qu'à cela (#1493). L'essai passe
par le connecteur lui-même, sans modèle ni carte de validation, et dit, étape par étape :

1. les méthodes d'authentification que les serveurs IMAP et SMTP annoncent. Le serveur SMTP est
   interrogé sans s'authentifier : aucun mot de passe ne lui est présenté à cette étape ;
2. les dossiers que le serveur déclare `\Drafts` et `\Sent` ;
3. le dépôt, par APPEND, dans un dossier d'essai neuf (`EssaiEscouade-…`), de deux messages fictifs
   de même objet, non lus, d'expéditeurs et de jours différents ;
4. la recherche : sur l'objet, les deux messages ; par date et participants, un seul, le bon ;
5. la lecture de ce message, et son état « non lu » inchangé. Un serveur qui le marque lu à la
   lecture fait échouer l'étape ;
6. un brouillon vers la boîte d'essai, avec un lien fictif, relu dans le dossier des brouillons ;
7. sur demande seulement, un envoi à la boîte d'essai elle-même : son acceptation par le serveur
   SMTP, sa copie dans les envoyés et sa réception, relue dans la boîte de réception ;
8. un envoi vers un port fermé de la machine qui joue l'essai, qui doit dire « non envoyé ». Rien
   ne part alors vers la messagerie ;
9. le nettoyage : le dossier d'essai, le brouillon, la copie de l'envoi (déposée par Escouade ou
   gardée par le serveur) et le message reçu, retrouvés par leur identifiant (Message-ID), propre à
   chaque passage.

Sur la machine du serveur, avec les variables de la messagerie du `.env` :

```bash
cd server
read -r IDENTIFIANT && read -rs MOT_DE_PASSE && printf '%s\n%s\n' "$IDENTIFIANT" "$MOT_DE_PASSE" \
  | ESSAI_MESSAGERIE_ADRESSE=essai@ministere.fr ESSAI_MESSAGERIE_ENVOI=essai@ministere.fr \
    bun --env-file=../.env scripts/essai-messagerie.ts
```

Avec la composition Docker, le script et le scénario sont dans l'image du serveur, qui a déjà les
variables de la messagerie : même tube, et les variables de l'essai passées par `-e`.

```bash
read -r IDENTIFIANT && read -rs MOT_DE_PASSE && printf '%s\n%s\n' "$IDENTIFIANT" "$MOT_DE_PASSE" \
  | docker compose exec -T -w /app/server \
      -e ESSAI_MESSAGERIE_ADRESSE=essai@ministere.fr -e ESSAI_MESSAGERIE_ENVOI=essai@ministere.fr \
      server bun scripts/essai-messagerie.ts
```

- **L'accès** de la boîte d'essai se lit sur l'entrée standard, comme pour `messagerie-acces.ts` :
  jamais en argument, et une entrée qui est un terminal est refusée. Il ne va pas au coffre : il
  reste dans la mémoire du script le temps de l'essai.
- **`ESSAI_MESSAGERIE_ADRESSE`**, requise, est l'adresse de la boîte d'essai, dans un domaine de
  `MESSAGERIE_DOMAINES`. **`ESSAI_MESSAGERIE_ENVOI`**, facultative, joue l'envoi : elle doit être
  cette même adresse, et toute autre est refusée avant toute connexion. Sans elle, rien n'est
  envoyé. **`ESSAI_MESSAGERIE_ATTENTE`** borne l'attente de la réception (60 secondes par défaut).
- **Sans ses variables** (`MESSAGERIE_IMAP_URL`, `MESSAGERIE_SMTP_URL`, `MESSAGERIE_DOMAINES`,
  `ESSAI_MESSAGERIE_ADRESSE`), le script les nomme et ne se connecte à rien.
- **Le bilan** tient en une ligne par étape, sans identifiant, mot de passe, adresse, objet ni
  texte de message. Le script rend 0 si aucune étape n'échoue, 1 sinon, 2 s'il n'a pas commencé.

**Ses limites.** L'acceptation par le serveur SMTP ne prouve pas la remise : seule la réception,
relue dans la boîte d'essai, la constate, et seulement pour cette boîte, qui s'écrit à elle-même.
Une remise à une autre boîte, et le filtrage du service vers l'extérieur, ne sont pas essayés.
Avec `MESSAGERIE_COPIE_ENVOYES=non`, Escouade ne nomme aucun dossier des envoyés : la copie que le
serveur garde n'est ni vérifiée ni retirée, et le bilan le dit ; l'exploitant la retire à la main.
L'essai ne joue ni le collègue IA ni la carte de validation, que les tests du dépôt couvrent. Un
message reçu après le délai d'attente reste dans la boîte de réception : le bilan le dit, et
l'exploitant le retire à la main.

Les mêmes étapes tournent à chaque passage de la CI contre la messagerie de test du dépôt
(`tests/essai-messagerie.test.ts`), avec un cas où le serveur marque lu à la lecture, que le bilan
signale en échec.

## Brancher l'agenda (CalDAV)

**Disponible en test.** Un collègue IA lit l'agenda d'un agent et ses disponibilités, et, après sa
validation à chaque fois, y inscrit un rappel ou une invitation, sans Microsoft 365 (#1051). Escouade
parle CalDAV lui-même (RFC 4791) : aucun serveur MCP à part, aucun service tiers. Un seul connecteur
couvre l'agenda d'OX App Suite (La Suite de l'État), Calendars (Suite territoriale, SabreDAV), et les
autres serveurs CalDAV (BlueMind, SOGo, Nextcloud, Zimbra, Radicale).

**Ce qu'il faut.** L'adresse du serveur CalDAV, et pour chaque agent un identifiant et un secret :

- **OX App Suite (La Suite de l'État)** : l'adresse de la boîte et un mot de passe d'application de
  type `caldav`, délivré par La Régie (dimail). L'adresse du serveur est celle de la messagerie
  (`/.well-known/caldav` y mène à `/dav/caldav`).
- **Calendars (Suite territoriale)** : l'adresse de l'agent et le jeton d'un « channel » de portée
  `user`, avec les portées `calendars:read`, `events:read` et `events:write` (le secret est
  `<channel_id><token>`). Les droits de l'agenda s'appliquent en plus.

1. **Dans `.env`** d'Escouade, puis redémarrer :

   ```bash
   AGENDA_CALDAV_URL=https://agenda.ministere.fr/
   # Facultatif : le fuseau des heures lues et proposées, Europe/Paris par défaut.
   # AGENDA_FUSEAU=America/Cayenne
   ```

   `https://` est exigé ; `http://` n'est admis que pour un hôte nommé dans `MCP_ALLOWED_HOSTS`.
   L'adresse peut être la racine du serveur (la découverte passe par `/.well-known/caldav`) ou le
   chemin du service CalDAV. Ni identifiant, ni paramètre. Tant qu'elle manque ou ne vaut rien,
   l'application n'est pas proposée et aucun appel ne part.
2. **Administration → Applications → Agenda** : activer l'agenda, puis donner ses outils aux
   collègues IA voulus (**Donner des outils…**).
3. **L'accès de chaque agent**, dans le coffre du déploiement, par l'exploitant, sur la machine du
   serveur. Le script lit deux lignes sur son entrée standard (l'identifiant, puis le secret), jamais
   en argument, et refuse une entrée qui est un terminal :

   ```bash
   cd server
   read -r IDENTIFIANT && read -rs SECRET && printf '%s\n%s\n' "$IDENTIFIANT" "$SECRET" \
     | bun --env-file=../.env scripts/agenda-acces.ts poser agent@ministere.fr
   # Pour le retirer :
   bun --env-file=../.env scripts/agenda-acces.ts retirer agent@ministere.fr
   ```

   Avec la composition Docker : `docker compose exec -T -w /app/server server bun
   scripts/agenda-acces.ts` (même tube, mêmes arguments). Un troisième argument donne l'adresse de
   l'agent quand elle n'est pas celle de connexion : elle sert d'organisateur à ses invitations si
   le serveur ne la donne pas. L'accès est chiffré par `KEY_ENCRYPTION_KEY`, ne part qu'en Basic
   vers l'origine de `AGENDA_CALDAV_URL`, et n'est jamais montré au modèle ni écrit au registre. Il
   est révoqué quand l'application est retirée.

**Ce que le collègue IA lit.** La liste des agendas de l'agent, avec ce qu'il peut y faire
(`list_calendars`) ; les événements d'une période de 62 jours au plus (`list_events`) ; des créneaux
libres d'une durée donnée (`find_free_slots`). Chaque occurrence d'une série est montrée à part, à
son heure dans le fuseau de l'agenda avec son décalage (`2026-10-26T14:00+01:00`), et dit si elle
appartient à une série, si elle a été déplacée (et d'où), annulée, ou affichée comme libre. Une
série est dépliée par Escouade, à l'heure murale : une réunion de 10 h reste à 10 h quand l'heure
change. Une heure dont le fuseau ne se reconnaît pas est dite illisible, jamais lue comme UTC, et
aucun créneau n'est alors proposé.

**Les événements privés.** Un événement dont la classe n'est pas publique (`CLASS:PRIVATE`,
`CONFIDENTIAL`, ou une classe inconnue) ne remonte qu'en créneau occupé : ni objet, ni lieu, ni
description, ni participants. Cela vaut aussi pour les événements privés de l'agent lui-même : le
collègue IA n'en lit que l'heure. Un objet marqué à accès restreint tout entier
(`X-CALENDARSERVER-ACCESS`, à la manière d'Apple) l'est pour chacun de ses événements.

**Les agendas en disponibilités seules.** Quand l'agent ne voit que les disponibilités d'un agenda
(le droit CalDAV `read-free-busy` seul : l'agenda partagé d'un collègue, celui d'une salle), le
connecteur lui demande ses seules périodes occupées (`free-busy-query`, RFC 4791 § 7.10) : le
serveur ne rend rien d'autre, ni objet, ni lieu, ni participants. `list_calendars` le dit ;
`list_events` montre ces périodes en « occupé », sans détail ; `find_free_slots` les compte, une
période provisoire comme occupée, une période libre non. Par défaut, ces deux lectures prennent
tous les agendas de l'agent, ceux-là compris ; le collègue IA peut n'en nommer que certains. Si le
serveur ne rend pas ces disponibilités (refus, réponse illisible, heure qui n'est pas en UTC, plage
plus courte que la période), le collègue IA lit qu'elles sont inconnues. Pris avec tous les autres,
un tel agenda n'est alors qu'une note : les créneaux sont proposés sans lui. Nommé, il empêche de
proposer un créneau. Un agenda dont l'agent ne
voit ni les événements ni les disponibilités n'est pas lu : le collègue IA lit que la disponibilité
y est inconnue, et, si aucun agenda ne se lit, il ne reçoit ni liste vide ni créneau libre, mais ce
refus.

**Ce que le collègue IA inscrit**, toujours après une carte fermée (« Autoriser une fois » ou
« Refuser »), en entier, en français :

- **un rappel** (`create_reminder`) : une entrée dans l'agenda de l'agent, **sans invité**. La carte
  le dit : aucune invitation ne part ;
- **une invitation** (`create_invitation`) : un événement avec des invités, l'agent étant
  l'organisateur. La carte avertit que le serveur d'agenda peut envoyer l'invitation dès la
  création.

La carte montre l'agenda, l'objet, les invités, le début et la fin avec leur décalage, le lieu et la
description. L'heure doit être écrite avec le décalage du fuseau de l'agenda à cette date : un
rendez-vous de 10 h le 2 novembre écrit `+02:00` (l'heure d'été) est refusé avant la carte, avec
l'heure qu'il désignerait vraiment. Le collègue IA a pour consigne de ne rien inventer : il demande
le jour, l'heure, la durée ou l'agenda qui manque, et, pour l'échéance d'une autre personne qui n'est
pas nommée, qui en est responsable, sans la chercher dans l'agenda. Un rappel que l'agent se donne
est le sien.

**Sans doublon.** Chaque entrée porte une référence (UID) tirée de l'agent, de l'agenda, des heures,
de l'objet et des invités, et elle est déposée sans jamais écraser (`If-None-Match: *`). Une reprise
de la même demande, après une coupure ou une nouvelle validation, ne crée rien de plus et ne renvoie
aucune invitation : le collègue IA lit que l'entrée existait déjà. Une reprise qui change seulement
le lieu ou la description n'écrit rien non plus, et le dit : ce connecteur ne modifie pas une entrée,
l'agent la corrige dans son agenda. Après le dépôt, l'entrée est
relue et comparée à ce qui a été validé ; sa référence est rendue (UID et chemin sur le serveur). Si
cette relecture échoue (connexion coupée, délai, réponse inattendue, accès refusé, tour arrêté), le
collègue IA lit que l'entrée est inscrite, ou y était déjà, mais n'a pas pu être relue, qu'une
invitation est peut-être partie, et qu'il ne doit pas la recréer mais la vérifier avec sa référence ;
jamais que rien n'a été inscrit (#1771). Un refus sur la carte n'écrit rien.

**Un créneau occupé.** Une entrée qui chevauche un moment occupé de l'agent, dans un agenda que le
connecteur lit, est refusée avant la carte, avec les heures en cause et leur agenda, sans leur objet
(ce refus peut être gardé au registre) : le collègue IA les lit s'il doit dire de quoi il s'agit,
puis l'agent choisit un autre créneau ou accepte le chevauchement, que la carte montre alors. Les
agendas en disponibilités seules ne comptent ici que si l'agent les nomme (par exemple « vérifie
aussi l'agenda de la salle ») : un collègue occupé ne gêne pas un rappel que l'agent se donne. La
carte montre alors ces agendas, sous « Disponibilités aussi consultées ». Si l'un d'eux ne rend pas
ses disponibilités, le refus le dit ; un chevauchement que l'agent accepte vaut aussi pour cette
disponibilité inconnue. Si un événement apparaît sur le créneau entre
la proposition et la validation, l'écriture est refusée et l'agenda reste intact.

**Une date passée.** Une entrée dont la fin est déjà passée est refusée avant la carte, ici comme
dans Outlook, avec la fin écrite et l'heure qu'il est dans le fuseau de l'agenda : le collègue IA
demande la date à l'agent au lieu d'inscrire un rappel qui ne sonnerait jamais. Une entrée en cours
(début passé, fin à venir) passe. Un appel déjà commencé, refusé par l'agent ou fait par lui n'est
jamais refusé pour sa date : rejoué après la fin, il rend ce qui a été fait, ou la réponse de l'agent,
sans doublon. Une entrée validée sur sa carte avant la fin, et reprise après, est refusée après
l'accord : le registre la consigne comme un refus à la reprise (`after_approval_read`), pas avant la
carte. Le chevauchement apparu entre l'accord et la reprise d'une entrée CalDAV est consigné de
même. Il n'y a pas d'exception pour une réunion
déjà tenue : l'agent l'inscrit lui-même dans son agenda (#1658).

**Un agenda en lecture seule.** Il n'est pas écrit : le collègue IA le dit, et propose à l'agent
l'entrée au format `.ics`, à importer lui-même dans son agenda.

**La perte d'accès.** Un secret refusé, révoqué ou expiré est dit tel quel : rien n'est lu ni
inscrit, et l'exploitant remplace l'accès.

**Essai local rejouable.** `cd server && bash scripts/essai-agenda-caldav.sh` lance un Radicale
jetable (un conteneur, 128 Mo, sur `127.0.0.1`, données en mémoire), y dépose trois agendas fictifs,
dont un en disponibilités seules, et joue les cas ci-dessus (`tests/caldav-live.test.ts`). Les mêmes cas tournent à chaque passage de
la CI contre un serveur simulé (`tests/caldav.test.ts`, `tests/agenda-caldav.integration.test.ts`).

**Limites connues.**

- L'envoi des invitations dépend du serveur (planification implicite, RFC 6638) : Escouade ne sait
  pas s'il a eu lieu. Il n'a pas été vérifié sur OX ni sur Calendars.
- Aucune modification, suppression ni réponse à une invitation : ces outils n'existent pas.
- Une entrée dure 7 jours au plus et s'écrit en heures précises ; une journée entière n'est pas
  proposée.
- Les périodes d'un agenda en disponibilités seules sont calculées par son serveur et relayées
  telles quelles. Radicale 3.9.3 a été mesuré faux sur une série qui traverse le changement d'heure :
  il la décale d'une heure et n'en retire ni les dates exclues ni les occurrences déplacées. OX et
  Calendars n'ont pas encore été mesurés.
- Seuls les agendas partagés que le serveur range dans le dossier de l'agent sont lus. La demande
  de disponibilités à la messagerie d'un collègue (boîte d'envoi, RFC 6638) n'est pas faite.
- Aucun écran ne permet encore à l'agent de poser son accès lui-même.
- La carte nomme l'agenda par son identifiant (celui de `list_calendars`), pas par son nom affiché.

## Ouvrir la recherche sur le web

**Disponible.** Un collègue IA cherche sur le web public par le SearXNG que le déploiement héberge :
un métamoteur libre qui interroge, pour lui, les moteurs que l'exploitant a choisis. Seule la requête
sort ; rien sur la personne ni sur le collègue IA. L'exploitant fait tourner SearXNG sur un réseau
interne, sans port publié, et écrit son adresse dans `.env` :

```bash
SEARXNG_URL=http://searxng:8080
```

Puis **Administration → Applications**, ajout de **SearXNG** (sans adresse ni clé), et accordez son
outil `web_search` sur la page du collègue IA (Veille, par exemple), avec une compétence de recherche
comme `research-public-web`. Le collègue IA cherche avec cet outil, puis ouvre les pages retenues
avec son navigateur et cite leurs adresses. Chaque recherche est inscrite au registre. Elle sert en
conversation et dans une routine, pas dans un check-in, qui ne lit que les applications branchées par
la personne elle-même. Sans
`SEARXNG_URL`, SearXNG n'est pas proposé et un connecteur déjà ajouté est refusé à l'appel.

La barre d'adresse de l'écran **Navigateur** cherche aussi dans ce SearXNG ; celle du navigateur d'un
collègue IA, quand vous en prenez la main, cherche sur Qwant, car SearXNG n'est servi qu'à la
barre de chaque personne. Un collègue IA n'ouvre jamais SearXNG, quelle que soit sa politique
réseau : sa navigation (adresse tapée ou lien suivi) refuse le nom de `SEARXNG_URL`, les noms en
dessous et les noms internes qui commencent par le même mot (`searxng.<espace>.svc.cluster.local`), et
le filtre de son ordinateur refuse ces noms et toute connexion vers l'adresse de SearXNG, quel que
soit le nom qui s'y résout (`searxng.<espace>`, `*.nip.io`), redirections et ressources des pages
comprises (#112). Reste le terminal, dont une connexion directe ne passe pas par ce filtre : avant de
poser `SEARXNG_URL`, coupez-le aux collègues IA (règle d'action `deny: intent == "run_command"`) ou
sortez leur ordinateur du réseau de SearXNG. Dans l'image tout-en-un, seule la première voie existe.
Derrière un proxy amont (`EGRESS_PROXY_*`), refusez aussi aux postes, dans sa configuration,
l'adresse de SearXNG et les adresses privées, `EGRESS_PROXY_DEFAULT` compris : le terminal et un
collègue IA sans variable propre y sortent. La barre d'adresse d'une personne n'ouvre alors plus SearXNG par ce proxy, et le Recorder ne
joint plus une Escouade à une adresse privée. Détail, prix de ce refus, ce qui part et les réglages
attendus de l'instance (dont le journal d'accès coupé) :
[Recherche sur le web public](../web-research.md).

## Ouvrir les données ouvertes de l'État

Un collègue IA cherche dans tout le catalogue de data.gouv.fr (jeux de données, producteurs, API
publiques), lit la fiche d'un jeu et interroge un tableau sans le télécharger (filtres, tri,
colonnes). L'application **Données ouvertes**, intégrée à Escouade (#874), le permet : ses appels
ne passent par aucun intermédiaire, et chaque résultat porte sa référence. L'entrée du serveur MCP
de l'équipe de data.gouv.fr (#873) est retirée (#879) : voir « Le serveur MCP de data.gouv.fr »
plus bas si votre instance l'avait ajoutée.

L'exploitant ouvre la source dans `.env` (le profil souverain le fait déjà) :

```bash
OPENBOT_PUBLIC_SOURCES=donnees-ouvertes
```

Sans `donnees-ouvertes` dans `OPENBOT_PUBLIC_SOURCES`, elle n'est pas proposée, et un
connecteur déjà ajouté est refusé à l'appel : « Données ouvertes est fermé sur ce déploiement :
l'exploitant n'a pas nommé « donnees-ouvertes » dans OPENBOT_PUBLIC_SOURCES. Rien n'a été envoyé. »

Le nom s'écrit sans accent et avec un tiret, en minuscules ou en majuscules ; plusieurs noms se
séparent par des virgules ou des espaces. Un nom que le serveur ne connaît pas (`données-ouvertes`
accentué, `donnees_ouvertes`) n'ouvre rien : au démarrage, le journal du serveur le dit, sans refuser
de démarrer (#1577) :

```json
{"type":"public-sources-unknown","variable":"OPENBOT_PUBLIC_SOURCES","names":["données-ouvertes"],"message":"OPENBOT_PUBLIC_SOURCES nomme des sources inconnues, ignorées : données-ouvertes. Noms admis : donnees-ouvertes, legifrance."}
```

Elle sert en conversation et dans une routine, pas dans un check-in, qui ne lit que les
applications branchées par la personne elle-même. Ce que voit l'agent : le guide des agents,
« Données ouvertes de l'État ».

### L'application « Données ouvertes »

**Disponible** (#874, #876, #877, spec 29 §1 à §5). **Administration → Applications**, ajout de
**Données ouvertes** (sans adresse ni clé), puis, sur la page de l'application, **Donner des
outils…** et choisissez le collègue IA (Veille ou Documentation, par exemple). Ses dix outils sont des lectures : le collègue IA s'en sert
sans carte de validation, même sous la Vigilance renforcée.

| Outil | Ce qu'il fait |
|---|---|
| `search_datasets` | Chercher des jeux de données par mots-clés, chez les producteurs « service public » par défaut, chez les collectivités ou dans tout le catalogue sur demande. |
| `get_dataset` | Lire la fiche d'un jeu : description, producteur, licence, fréquence, couverture, et ses fichiers, avec ceux qui s'interrogent comme un tableau. |
| `search_organizations` | Trouver un producteur (un ministère, une collectivité) et son identifiant. |
| `search_apis` | Chercher une API publique dans le catalogue des API : sa fiche, son accès, sa documentation, et si `call_open_api` l'appelle. |
| `query_table` | Lire un tableau : filtres, tri, colonnes, 50 lignes par page, et le nombre de lignes retenues. |
| `describe_table` | Décrire un tableau : ses colonnes, leur type, quelques valeurs fréquentes, son nombre de lignes. |
| `count_table` | Compter, sommer, faire une moyenne, un minimum ou un maximum, par groupe et après filtres. |
| `read_file` | Lire un fichier que data.gouv.fr héberge et qui n'est pas un tableau (#877) : un PDF page par page, un document ou un classeur (Word, Excel, OpenDocument), un texte (JSON, CSV, XML…), ou les noms des fichiers d'une archive ZIP, jamais décompressée. 2 Mo au plus. |
| `call_open_api` | Appeler en lecture (GET) une API d'un producteur « service public » ou « collectivité territoriale » : ouverte sans clé (#876), comme la Recherche d'entreprises, le Découpage administratif ou l'Annuaire de l'administration ; ou à clé gratuite quand l'exploitant a posé sa clé, Sirene de l'INSEE ou Météo-France (#878). La réponse est rendue telle quelle, coupée à 20 000 caractères. |
| `get_api_doc` | Lire la documentation OpenAPI d'une telle API, résumée : ses chemins en GET et leurs paramètres (#876). |

Ce qu'il faut savoir :

- **Ce qui part**, du serveur d'Escouade vers `www.data.gouv.fr` (le catalogue),
  `tabular-api.data.gouv.fr` (l'API tabulaire) et `static.data.gouv.fr` (les fichiers hébergés,
  #877), et vers aucun autre hôte : des lectures (GET), avec les mots de recherche, les filtres et
  les identifiants de jeux et de fichiers, sans clé ni rien de la personne. Les trois hôtes sont
  écrits dans le code et aucune adresse ne vient du modèle. Celle d'un fichier hébergé vient de sa
  fiche : `read_file` ne la prend que sur `static.data.gouv.fr`, en https, sous `/resources/`, sans
  sa requête ; un fichier qui n'est qu'un lien vers un autre site n'est jamais appelé. Une
  redirection n'est pas suivie. Le détail est dans le guide du RSSI, ligne
  « Données ouvertes de l'État, par l'application ».
- **Les API ouvertes** (#876) sont l'exception : `call_open_api` et `get_api_doc` appellent l'hôte
  de l'API, que donne sa fiche dans le catalogue de data.gouv.fr, relue à chaque appel. Seulement une
  API ouverte sans clé, dont le producteur est badgé « service public » ou « collectivité
  territoriale » sur data.gouv.fr (question 4 de la spec 29, décision D15 du
  [journal des décisions](../decisions.md)) : une API
  sur habilitation, une API à clé autre que celles de la puce suivante, ou celle d'un autre
  producteur n'est pas appelée.
  L'adresse doit être en https, un nom de domaine sans port ni identifiants ; le nom est résolu au
  moment de l'appel, toute adresse privée, de bouclage ou du cloud fait tout refuser, et la connexion
  se fait à l'adresse vérifiée. Le chemin que donne le collègue IA reste sous celui de l'API, aucune
  redirection n'est suivie, et la limite publiée de l'API est tenue (10 appels par seconde au plus
  vers un même hôte). **Ce qui part**, vers l'hôte de l'API (celui du producteur ou de son
  hébergeur) : le chemin et les paramètres de
  l'appel, qui peuvent porter un numéro SIREN, une commune ou une adresse que le collègue IA a
  écrits. Le registre ne les garde pas : il garde l'API appelée.
- **Les API à clé gratuite** (#878) : Sirene de l'INSEE et Météo-France, quand l'exploitant a posé
  leur clé, une variable par API (question 7 de la spec 29, décision D16 du journal) :
  `DONNEES_OUVERTES_CLE_SIRENE`, `DONNEES_OUVERTES_CLE_METEO_FRANCE` (voir [Configuration](../configuration.md)). Sans sa variable,
  ou avec une variable vide, une API reste fermée, et le collègue IA dit laquelle manque. La clé se
  demande sur le portail des API de l'INSEE ou de Météo-France : c'est un compte à créer chez eux.
  Elle ne part que dans l'en-tête que l'API documente, vers `api.insee.fr` ou
  `public-api.meteofrance.fr`, écrits dans le code : jamais vers l'adresse qu'une fiche du catalogue
  donnerait, jamais vers une API ouverte ni vers une documentation. Elle ne revient ni dans la
  réponse, ni dans le registre. Une clé refusée (expirée, révoquée) est dite au collègue IA, qui vous
  le rapporte : renouvelez-la, puis reposez la variable. Toute autre API à clé, même gratuite, reste
  fermée.
- **Les bornes** : 15 secondes et 2 Mo par requête, donc par fichier lu (un fichier plus gros n'est
  pas lu, le collègue IA donne le lien de la page du jeu) ; 10 requêtes par seconde vers data.gouv.fr pour
  tout le serveur, dont 2 pour les calculs, comptées par processus. Si data.gouv.fr limite les appels
  (429), le collègue IA le dit, avec le délai à attendre, sans réessayer.
- **Les calculs** de `count_table` sont faits par data.gouv.fr quand il le peut. Sinon, Escouade lit
  jusqu'à 5 000 lignes en 50 secondes, fait le calcul et dit combien de lignes il a lues. Un résultat
  incomplet est marqué « Résultat PARTIEL », avec sa cause (#1602) : les bornes atteintes (y compris
  une requête que le débit de 2 calculs par seconde ne laisse plus partir avant la fin des 50
  secondes), une page suivante de plus de 2 Mo, une page suivante de data.gouv.fr d'une autre forme,
  ou une page suivante en erreur, avec son code. Rien du corps de la réponse de data.gouv.fr n'y est
  recopié.
- **Les bornes des comparaisons** (#1742) : l'API tabulaire comprend la borne dans `greater` (≥) et
  `less` (≤), et l'exclut dans `strictly_greater` (>) et `strictly_less` (<). Les outils le disent
  au collègue IA, et chaque résultat de `query_table` ou `count_table` redit ses comparaisons avec
  leur signe : « plus de 517 élèves » se demande par `strictly_greater`, et une réponse faite avec
  `greater` ne se dit pas « plus de ».
- **Les nombres écrits en texte** (#1738) : l'API tabulaire range certaines colonnes en texte, par
  exemple un montant écrit « 10 000,00 », et les compare caractère par caractère. Un filtre `less`,
  `greater`, `strictly_less` ou `strictly_greater` à un nombre sur une telle colonne retiendrait des
  lignes fausses (« 8 333,00 » au-dessus de 50 000, « 2 390 000,00 » en dessous) : `query_table` et
  `count_table` le refusent avant tout appel des lignes, et disent au collègue IA ce qui reste
  possible. Un tri sur une colonne de nombres écrits en texte rend ses lignes, et dit qu'elles
  viennent dans l'ordre des caractères. Le minimum ou le maximum de `count_table` sur une telle
  colonne n'est pas demandé à data.gouv.fr, qui le prendrait dans l'ordre des caractères (« 91 000,00 »
  au lieu de « 2 390 000,00 ») : Escouade lit les lignes, sous les bornes des calculs, et le dit
  (#1739). Le type se lit dans le profil du fichier, une requête de plus ; une colonne d'un format reconnu (année, code postal, code commune…) ou un profil illisible
  ne changent rien.
- **La référence** de chaque résultat (« Source : « Titre », Producteur, Licence, mis à jour le … —
  lien ») est écrite par l'application à partir de la fiche du jeu, jamais par le modèle. Le lien mène
  à la page du jeu sur data.gouv.fr.
- **Le registre** garde chaque appel : l'outil, les jeux, le fichier, l'API, le nombre de lignes
  rendues. Jamais les mots de recherche, les filtres, le chemin ou les paramètres d'un appel d'API,
  ni le contenu rendu. Une réponse d'API qui refuse la demande (introuvable, paramètre manquant) est
  rendue au collègue IA comme une réponse, pour que son texte n'aille pas au registre.
- **Les fichiers lus** (#877) passent par le lecteur des pièces jointes, isolé dans un processus à
  part : un PDF scanné, sans texte, n'est pas lu (l'OCR n'est pas appelé), ni un document protégé
  par un mot de passe ou dans un ancien format (.doc, .xls). Une coupe est dite dans le texte, avant
  la référence, pour que la mention « Lu à la source » reste posée.
- **Pour un essai**, `DONNEES_OUVERTES_ENVIRONNEMENT=demo` fait appeler les hôtes d'essai de l'équipe
  de data.gouv.fr (`demo.data.gouv.fr`, `tabular-api.preprod.data.gouv.fr` et
  `demo-static.data.gouv.fr`), qui n'ont pas les mêmes données. Toute autre valeur, ou rien : la production.
  Pour vérifier que data.gouv.fr rend toujours ce que l'application sait lire, un test réel joue le
  parcours d'un collègue IA sur ces hôtes d'essai (#1506) : une recherche libre, la fiche d'un jeu
  trouvé, la description d'un de ses tableaux, puis une lecture filtrée et triée. Il vérifie la forme
  de ce que lit le modèle (la ligne « Source : », la partie structurée, le total, au plus 50 lignes),
  pas les valeurs. Il ne tourne qu'à la demande, jamais dans la CI : depuis la racine du dépôt,
  `bun run test:live-donnees-ouvertes`, ou, depuis `server/`,
  `OPENBOT_LIVE_DONNEES_OUVERTES=1 bun test tests/donnees-ouvertes-live.test.ts`. Sans cette
  variable, il ne fait aucun appel.
- **La mention « Lu à la source »**, sur la page d'une conversation, marque chaque lien de la réponse
  vers un jeu ou une API que l'application a rendu dans ce fil (#874). Escouade la pose en comparant
  l'adresse du lien à la dernière ligne de chaque résultat, une partie structurée écrite par
  l'application ; le modèle ne la pose pas. Rien de plus ne sort : elle se calcule dans le navigateur,
  à partir de ce que le fil contient déjà.
- **Veille et Documentation** portent la compétence `cite-open-data` et une proposition de départ
  qui lit les données ouvertes (#875 ; voir « Les données ouvertes de l'État dans le paquet » sous
  [Installer pour un essai](#installer-pour-un-essai)). L'**Assistant général** la porte aussi et la
  lit de lui-même (#1505). Le paquet n'accorde les outils à aucun des trois : accordez-les sur leur
  page.
- **Les API à clé gratuite** sont Sirene de l'INSEE et Météo-France (#878, plus haut) ; les autres,
  et celles sur habilitation, ne sont pas appelées.

### Le serveur MCP de data.gouv.fr

**Retiré** (#879, spec 29 question 8). L'application « Données ouvertes » est le seul chemin vers
ces données : essayée sur une instance le même soir que le serveur, elle a répondu en moins d'appels,
en citant le jeu, le producteur, la licence, la date et le lien de chaque résultat. L'entrée
**data.gouv.fr (serveur MCP)** n'est plus proposée à l'ajout, quelle que soit
`OPENBOT_PUBLIC_SOURCES`.

Si votre instance l'avait ajoutée :

- **Elle reste listée** dans **Administration → Applications**, mais n'appelle plus rien. Les
  collègues IA qui tenaient ses outils les voient encore, mais chaque appel est refusé (« datagouv-mcp
  is not a server this deployment will connect to. »), la relecture de ses outils aussi, et rien ne
  part vers `mcp.data.gouv.fr`.
- **Retirez-la** : ouvrez sa page et désactivez l'interrupteur « Activer data.gouv.fr (serveur MCP)
  pour ce déploiement ». Ses outils, et l'accès de chaque collègue IA à ces outils, partent avec
  elle.
- **Accordez les outils de Données ouvertes** aux collègues IA qui se servaient du serveur, sur leur
  page.

## Brancher Légifrance

**À essayer au bac d'essai avant de l'ouvrir** (#1785, spec 25). Un collègue IA lit un article de code,
de loi ou de décret sur Légifrance, dans sa version en vigueur à une date, et vérifie les références
d'un projet (« Vu … »). L'application **Légifrance**, intégrée à Escouade, appelle l'API de la DILA
par PISTE, la plateforme d'API de l'État que gère l'AIFE. Elle ne fait que lire. Elle est écrite
d'après la documentation publique et des réponses enregistrées par des tiers : personne ne l'a encore
appelée avec une vraie application PISTE. Commencez donc par le bac d'essai (étape 2).

**1. L'application PISTE.** Sur [piste.gouv.fr](https://piste.gouv.fr), avec le compte de
l'exploitant :

1. Créez une application, dans le bac d'essai pour un essai, en production pour l'usage réel. Les deux
   environnements ont des applications distinctes.
2. Souscrivez cette application à l'API **Légifrance**, et acceptez ses conditions générales
   d'utilisation.
3. Relevez son identifiant et son secret OAuth. Le compte est nominatif et ses clés ne se confient à
   aucun tiers : chaque exploitant crée sa propre application. Elles vont dans le coffre de l'instance,
   jamais dans un ticket ni dans une conversation.

Une application PISTE déjà créée pour [Judilibre](#brancher-judilibre) convient, une fois souscrite
aussi à Légifrance.

**2. Les variables.** Dans l'environnement du serveur, puis redémarrez-le :

```bash
PISTE_CLIENT_ID=…
PISTE_CLIENT_SECRET=…
OPENBOT_PUBLIC_SOURCES=donnees-ouvertes,legifrance
# Pour un essai seulement, avec les clés du bac d'essai :
PISTE_ENVIRONMENT=sandbox
```

Il faut les trois premières. S'il en manque une, ou si elle est vide, l'application n'est pas proposée,
et une application déjà ajoutée est refusée à l'appel, sans rien envoyer : « Légifrance est fermé sur
ce déploiement : il manque PISTE_CLIENT_SECRET. Rien n'a été envoyé. » `PISTE_ENVIRONMENT` n'admet que
`sandbox` ; vide ou absente, c'est la production. Toute autre valeur arrête le démarrage du serveur,
pour qu'une faute de frappe n'appelle pas la production.

**3. L'ajout.** **Administration → Applications**, ajout de **Légifrance** (sans adresse ni clé). Sur
une instance à services, classez-la dans **Commune à tous les services** : elle ne rend que des textes
publics, et rien de ce que garde Escouade. Tant qu'elle n'est pas classée, elle reste fermée (voir
[Affecter une source à un service](#affecter-une-source-à-un-service)).

**4. Les outils.** Accordez-les sur la page du collègue IA. Dans le paquet par défaut, Veille et
Documentation ont déjà la compétence qui s'en sert, `cite-a-legal-text` (#1786) : accordez-leur les
trois. Ce sont des lectures : le collègue IA s'en sert sans carte de validation, en conversation comme
dans une routine.

| Outil | Ce qu'il fait |
|---|---|
| `get_article` | Lire un article, désigné par son code et son numéro, par la nature et le numéro de son texte, ou par son identifiant ; dans sa version à une date, aujourd'hui par défaut. |
| `check_references` | Vérifier jusqu'à 15 références d'un coup, articles, textes ou codes, sans leur texte : elles existent ou non, et leur état à la date. |
| `search_texts` | Chercher par mots (200 caractères au plus) dans les codes, les textes consolidés ou le Journal officiel : dix références au plus, sans texte. |

Ce qu'il faut savoir :

- **Ce que dit un résultat.** « En vigueur » ; « pas en vigueur », avec la date de l'abrogation ;
  « à vérifier », avec la raison (transféré, annulé, vigueur différée, plusieurs textes du même
  numéro, date absente ou contradictoire…) ; « non consolidé » pour un texte que Légifrance n'a qu'au
  Journal officiel, sans en suivre l'état ; ou « introuvable ». Dans le doute, l'application dit
  « à vérifier », jamais « en vigueur ». Un nota de Légifrance est signalé : il peut limiter la vigueur
  d'un article ou d'un texte à un territoire ou à une date. Celui d'un article se lit par
  `get_article` ; celui d'un texte entier, sur le site, par son lien (#1790). Une loi, une ordonnance, un
  décret ou un arrêté en vigueur, demandé par son numéro, est consulté dans le même appel pour savoir
  s'il en a un (#1794) ; si cette consultation échoue ou ne se lit pas, il est dit « à vérifier », et
  après deux pannes les textes suivants de l'appel ne sont plus consultés. Le nota d'un code entier n'est
  pas lu, et la réponse le dit. Une référence dont la réponse ne se lit pas, sur laquelle PISTE tombe en
  panne, ou que le temps de l'appel (50 secondes) ne permet plus de vérifier, est dite « non vérifiée »,
  sans effacer les autres.
- **Comment une référence se demande.** Le nom d'un code s'écrit en entier : « CGCT » n'est pas reconnu.
  Quand Légifrance a plusieurs codes du même nom (« Code forestier », abrogé, et « Code forestier
  (nouveau) »), celui qui vaut à la date est pris ; si deux valent à la fois, comme pour le code minier,
  la réponse donne l'identifiant de chacun, à redemander. Un numéro que deux articles d'un même texte
  ont porté est dit « à vérifier ».
  L'astérisque d'un numéro (« R*123-11 ») compte quand il distingue deux articles : sans lui, la
  référence est dite « à vérifier ». Un article dont le numéro a une autre forme (« CO 38 » du règlement
  de sécurité des établissements recevant du public, « Tableau n° 39 » des maladies professionnelles,
  « Annexe à l'article R122-2 ») se demande par son identifiant, que donne `search_texts` ; par son
  numéro, tout l'appel est refusé, et la réponse dit laquelle des références est en cause. Un champ
  ne porte qu'un article : « L. 2121-1 et suivants » ou « L. 2121-29 et L. 2241-1 » font aussi refuser
  tout l'appel, sans rien envoyer, et le refus dit au collègue IA de demander chaque article nommé à
  part, et de dire que ceux qu'une plage ou « et suivants » couvre sans les nommer ne sont pas vérifiés
  (#1800).
- **Ce qui part**, du serveur d'Escouade vers les deux adresses de PISTE écrites dans le code : pour le
  jeton, l'identifiant et le secret ; pour une lecture ou une vérification, un identifiant, un numéro,
  la nature d'un texte, le titre d'un code tel que Légifrance l'écrit, une date ; pour une recherche,
  les mots et les filtres. Chaque champ a sa forme : une phrase à la place d'un numéro est refusée sans
  rien envoyer. Rien ne désigne la personne, le collègue IA ni la conversation. Les mots d'une
  recherche, écrits par le collègue IA, peuvent reprendre ceux de la conversation : PISTE et la DILA
  les reçoivent. Le détail est dans le guide du RSSI, ligne « Légifrance ».
- **Pendant la consultation d'un collègue**, `get_article` et `check_references` restent ouverts,
  `search_texts` est fermé, comme la recherche sur le web : ses mots sortent du déploiement.
- **Le plafond** est de 60 requêtes par minute et par processus serveur, celle du jeton comprise. Une
  référence en coûte au plus trois (un texte en vigueur demandé par son numéro, deux : une recherche et
  une consultation), et la liste des codes, relue une fois par jour, deux. Un appel
  réserve ce qu'il peut coûter avant sa première requête : s'il n'y a pas la place, il est refusé en
  entier, sans rien envoyer. Un appel de 15 références passe, deux dans la même minute ne passent pas
  toujours. Ce qu'un appel n'a pas envoyé lui est rendu à la fin de chaque essai.
- **Une panne de PISTE** est réessayée deux fois quand rien n'a pu être lu, et chaque essai compte dans
  le plafond. Si la place
  manque pour un nouvel essai, le collègue IA lit le refus du plafond, pas la panne. Un quota atteint
  chez PISTE, lui, n'est jamais réessayé.
- **La mention à côté d'un lien** (#1787). Escouade écrit « Lu à la source », « Référence vérifiée » ou
  « Non vérifié » à côté de chaque lien vers Légifrance d'une réponse, même quand l'application n'est
  pas branchée : tout lien est alors « Non vérifié ». Elle compare l'adresse à la partie structurée des
  résultats de `get_article` et de `check_references`, jamais au texte d'un contenu ; rien ne part. Dans
  un sujet, le calcul se fait dans le navigateur. Dans une conversation de groupe, le serveur garde avec
  chaque réponse les versions qu'elle cite, et ses membres ne reçoivent que celles-là, une fois la
  réponse montrée. Le guide des agents dit comment la lire.
- **Le registre** garde l'outil, les références lues ou vérifiées, le nombre de résultats d'une
  recherche, ou le code du refus (`plafond`, `quota`, `cles-refusees`, `indisponible`…). Jamais les
  mots d'une recherche, une valeur refusée ni le texte rendu.
- **Les limites.** Les données de Légifrance ne font pas foi : ce qui doit faire foi se
  lit dans l'édition signée du Journal officiel. Le bac d'essai est sans engagement de service : un
  essai qui échoue parce qu'il ne répond pas se refait, et ne dit rien d'Escouade.

## Ce que coupe le bouton Stop

Si plusieurs appels attendent leur tour, **Stop** empêche ceux qui sont encore dans la file ou
au choix du compte d'entrer dans le magasin des connecteurs (#1044). Ces appels n'ont donc pas
de ligne d'appel au registre. Après validation, le magasin vérifie de nouveau l'arrêt avant de
consommer un accord « Autoriser une fois », puis juste avant de transmettre l'appel au connecteur.
Si l'arrêt intervient pendant la consommation de l'accord, celui-ci peut être dépensé sans que
l'écriture parte. Le registre indique alors l'échec. Un résultat déjà enregistré reste acquis.

Quand l'agent arrête un collègue IA (bouton **Stop**), ou que son tour s'arrête autrement (collègue
IA mis en pause, délai du tour dépassé), l'appel d'application en cours s'arrête avec lui (#379).
Avant, il allait au bout de son délai, 15 ou 30 secondes par requête, et un appel en fait parfois
plusieurs. Pour Microsoft 365, Docs, Fichiers, Google Drive, les collections Albert, Grist,
SearXNG et Légifrance :

- **Un appel qui n'est pas encore parti ne part pas** : rien n'est lu ni écrit chez le fournisseur.
- **Une lecture en cours est coupée** : la connexion au fournisseur est fermée tout de suite, qu'il
  n'ait encore rien répondu ou qu'il soit au milieu de sa réponse (un téléchargement, par exemple).
- **Une écriture partie va à son terme**, 30 secondes au plus par requête : couper la connexion ne
  l'annulerait pas chez le fournisseur, et l'on ne saurait plus si elle a eu lieu. Ce qui la
  précède est coupé, et rien n'est alors écrit : les lectures de Grist avant une écriture, la
  lecture du document parent (Docs) ou du dossier (Fichiers) avant la carte de validation, qui
  n'est alors pas présentée. Un dépôt dans Fichiers, une fois sa première étape partie, va au bout
  des trois. Un Stop ne laisse donc jamais une écriture à moitié faite.

Le registre garde ce qui s'est passé : un appel arrêté y est inscrit en échec, avec « L'appel a été
arrêté avant d'aboutir […] : rien n'y a été écrit » ; une écriture partie, avec son vrai résultat,
réussi ou non (une écriture de Grist restée sans réponse dit qu'elle a peut-être eu lieu). Personne
ne lit ces réponses dans la conversation, puisque le tour est arrêté : c'est au registre que l'on
vérifie ce qu'a fait un collègue IA arrêté pendant une écriture.

**Une écriture partie a pu avoir lieu même si la conversation dit « Non terminé ».** L'étape
arrêtée dit « Non terminé » à l'écran. Au message suivant, le collègue IA lit, à la place de la
réponse perdue, que l'action a peut-être eu lieu, avec pour consigne de vérifier avant de la refaire
(« Maybe run », #423) ; une lecture arrêtée, elle, est dite non exécutée. L'étape le dit alors aussi
à l'écran : « …, peut-être fait » ou « …, non exécuté » (#454). Il n'est donc plus invité à refaire,
sans vérifier, une invitation, un brouillon, un document, un dépôt, une écriture dans Grist ou un
envoi de la messagerie qui a eu lieu. C'est une consigne qu'il lit, pas un contrôle : rien
n'empêche techniquement un nouvel appel identique (#516). Pour un envoi de la messagerie, la carte
du même courriel dit aussi à l'agent qu'il est peut-être déjà parti (#1492). Détail :
[Ce que le collègue IA lit d'un appel resté sans réponse](#ce-que-le-collègue-ia-lit-dun-appel-resté-sans-réponse).
Pour savoir ce qui s'est passé, vérifiez au registre, ou chez le fournisseur.

| Application | L'appel le plus long | Ce que coupe le Stop |
|---|---|---|
| Microsoft 365 | `read_file` : le fichier, son contenu, le téléchargement chez SharePoint (30 s chacun), puis la lecture d'un PDF ou d'un document | Chaque requête, téléchargement compris. Pas un brouillon ni une invitation partis (`create_draft`, `create_event`). |
| Docs | `create_document` sous un parent : la lecture du parent avant la carte, puis la création (30 s chacune) | Les lectures, celle du parent comprise. Pas une création partie. |
| Fichiers | Listes et recherches, 30 s pour cinq pages au plus par lecture (le repli sur le premier niveau a son propre délai). `upload_file` : la lecture du dossier et de ses éléments avant la carte, puis trois étapes (réserver, envoyer au stockage objet, terminer), 30 s chacune ; `read_file` : l'élément, le téléchargement, puis la lecture d'un PDF ou d'un document | Les lectures, celle du dossier et le téléchargement compris. Pas un dépôt parti. |
| Google Drive | `read_file_content` : le fichier, sa cible s'il est un raccourci, son contenu (30 s chacun) | Tout : le connecteur ne fait que lire. |
| Collections Albert | une recherche : le compte et la collection, la recherche, puis un document par passage (30 s par étape) | Tout : le connecteur ne fait que lire. |
| Grist | `add_records`, `update_records` : l'organisation, le document, les tables, la ligne en cas de mise à jour, puis l'écriture (30 s chacun) | Les lectures, celles d'avant l'écriture comprises. Pas une écriture partie. |
| SearXNG | une recherche (15 s) | La recherche. Arrêtée avant de partir, elle ne compte pas parmi les 60 de la minute. |

**Ce que le Stop ne coupe pas encore.**

- La lecture d'un PDF déjà téléchargé (Microsoft 365, Fichiers) : son attente dans la file des PDF,
  puis 20 secondes au plus de lecture. Comme pour la messagerie, un PDF en lecture va à son terme. De
  même pour un document Word ou OpenDocument déjà téléchargé (Microsoft 365, Fichiers, Google
  Drive), dans sa propre file.
- Les lectures de Grist avant la carte (l'organisation, le document, les tables, 30 s chacune) :
  elles vont à leur terme. Celles du moment d'écrire, elles, sont coupées.
- Le renouvellement du jeton de la personne auprès de son fournisseur d'identité, avant l'appel.
- Les applications branchées par un serveur MCP, Composio ou Arcade, et les routines.

La messagerie suit la même règle depuis #317 (voir
[Brancher la messagerie](#brancher-la-messagerie-imap-et-smtp)) : une demande qui attend sa place
sort de la file, une lecture en cours est fermée, une écriture partie (un envoi, un brouillon, un
classement) va à son terme.

## Mots de passe des sites

**Disponible.** Un collègue IA qui doit se connecter à un site demande à la personne de le connecter
par un formulaire privé, hors de la conversation ; elle peut y enregistrer son identifiant, puis le
retrouver dans **Paramètres → Mots de passe** (voir le
[Guide de l'agent](agents.md#mots-de-passe-et-connexions)). Il faut un ordinateur des collègues IA
(section suivante) : sans lui, le serveur ne sert ni le formulaire ni l'écran. Les mots de passe
enregistrés sont chiffrés par `KEY_ENCRYPTION_KEY`, comme le coffre.

**La permission « Password manager »** (**Administration → Autorisations**, libellé encore en anglais ;
capacité `passwordManager`) est ouverte par défaut, comme les autres interrupteurs de l'écran. Elle se
règle pour l'organisation, pour un rôle, et pour un groupe de l'annuaire, qui ne peut que l'ouvrir. Le
serveur la lit à chaque usage : un changement vaut dès l'action suivante de chaque personne.

Coupée pour une personne :

- aucun identifiant enregistré ne lui est proposé dans le formulaire, et le serveur refuse d'en
  utiliser un ;
- la case **Enregistrer dans les mots de passe** disparaît du formulaire, et le serveur refuse
  l'enregistrement avant que rien ne soit tapé ;
- ses identifiants déjà enregistrés restent en base, chiffrés. L'écran **Mots de passe** dit « Les
  mots de passe enregistrés sont désactivés » et ne les liste plus : le serveur en accepte encore la
  suppression, mais l'écran n'en offre plus le moyen ;
- quand un collègue IA demande de taper un secret dans un champ de sa page (un jeton, une réponse),
  la demande depuis la conversation et la saisie de la personne sont refusées
  (`POST /api/computers/<collègue IA>/control/secret` et `/human/secret`).

Ce qu'elle laisse : le formulaire privé, pour saisir un identifiant une fois, taper le code de
vérification, prendre la main ou refuser ; et les sessions déjà ouvertes dans les navigateurs des
collègues IA, qui restent connectées.

**Ce que le registre garde.** L'enregistrement et la suppression d'un identifiant
(`password.saved`, `password.deleted`), et chaque demande de connexion
(`computer.sign_in_requested`, `_code_requested`, `_completed`, `_failed`, `_cancelled`) : le site,
la demande, le collègue IA et la façon dont la personne a répondu, jamais le nom d'utilisateur, le
mot de passe ou le code. Le détail est dans le guide du RSSI,
[Les mots de passe des sites](rssi.md#les-mots-de-passe-des-sites).

**Où vivent les sessions.** Une connexion réussie reste dans le profil de navigateur du collègue IA,
sur le disque de son ordinateur, pour les conversations suivantes. Le poste utilisé détermine
qui peut retrouver ces sessions.

- **les collègues IA d'une même personne partagent son ordinateur**, et une commande lancée par l'un
  dans le terminal peut lire le disque, donc les profils des autres ;
- **sur une instance à services**, le superviseur donne un ordinateur à chaque personne. Un collègue
  IA « Isolé » privé et non publié a un ordinateur dédié à son propriétaire. Un autre administrateur
  peut parler à ce collègue IA. Il ne peut ni ouvrir l'écran du poste dédié ni y travailler.
  Dans **Administration → Ordinateurs**, il garde les commandes **Arrêter** et **Réinitialiser** ;
- **dès qu'un collègue IA « Isolé » est public ou publié**, y compris à un seul groupe ou à une
  personne, chaque personne travaille sur son propre poste, propriétaire compris. La case reste
  cochée. La règle s'applique dès le tour suivant. Si le propriétaire le rend de nouveau privé et
  retire sa publication, il retrouve son poste dédié et les sessions qui y sont restées ;
- **avec `OPENBOT_SERVICES=instance`**, un collègue IA « Isolé » public partage son poste et ses
  sessions entre ses utilisateurs. Privé et publié, il garde son poste pour le propriétaire (#605).
  Privé et non publié, un administrateur peut aussi travailler sur son poste. Si le déploiement
  utilise un seul ordinateur pour tous, les sessions de toutes les personnes sont sur le même disque.

Après le passage au mode à services, une ancienne capture de page enregistrée au seul nom du
collègue IA, sans identifiant de poste, n'est plus affichée dans la conversation.

Supprimer un identifiant ne déconnecte pas le collègue IA. **Réinitialiser**, sur une ligne
d'**Administration → Ordinateurs**, déconnecte de tout les collègues IA de cette ligne ; la personne
peut aussi effacer les données du navigateur de son collègue IA quand elle a la main.

### Connexions sans redemander

**Disponible** (#225, spec 13). Quand une personne confirme un identifiant enregistré dans le
formulaire, ou en saisit un qu'elle enregistre, une case lui propose : « Laisser <collègue IA> se
connecter à <site> avec cet identifiant, sans me redemander ». Décochée par défaut. Cochée, et la
connexion réussie, elle donne un **accord** : pour cet identifiant, ce collègue IA et cette personne.
Ensuite, dans une tâche programmée, une responsabilité ou une reprise (le chemin sans navigateur), le
serveur remplit lui-même l'identifiant, sans formulaire, et le tour continue. Dans la conversation
ouverte, le formulaire s'ouvre comme avant.

**La permission « Connexions sans redemander »** (**Administration → Autorisations** ; capacité
`savedLoginGrants`) est ouverte par défaut, comme les autres : elle n'autorise rien seule, chaque
accord est un geste de la personne. Elle n'a d'effet que si « Password manager » est ouverte. Elle se
règle pour l'organisation, un rôle ou un groupe, et se lit à chaque remplissage. **La fermer suspend
les accords** des personnes pour qui elle se trouve fermée (de même pour « Password manager ») ; la
rouvrir ne les rétablit pas : chaque accord reprend à la prochaine connexion par le formulaire, case
cochée. Un changement de rôle ou de groupe est vu au remplissage suivant, qui suspend alors l'accord.

**L'ordinateur partagé n'a pas d'accord.** Sur l'ordinateur partagé (`AGENT_COMPUTER_URL` sans
`COMPUTER_SUPERVISOR_URL`, l'image tout-en-un comprise), toutes les personnes partagent un disque, et
leurs sessions y sont à portée d'une commande de n'importe quel collègue IA. La case n'y apparaît
pas, le serveur refuse l'accord, et un accord existant ne sert pas (question 14 de la spec 13,
tranchée par le pilotage et Yacine le 7 décembre 2026). Il faut le superviseur, qui donne un
ordinateur à chaque personne.

**Pas d'accord non plus** pour un site en `http`, pour l'origine d'un fournisseur d'identité connu
(Microsoft, Google, Apple, ProConnect, FranceConnect, Okta, Auth0…, et celui de l'instance), pour un
agent externe, ni pour un collègue IA isolé que d'autres utilisent ou qui est publié pour l'équipe.

**Ce qui suspend un accord** : un échec de la connexion par accord (une seule tentative, puis le
formulaire), une redemande du même site moins de dix minutes après une connexion par accord, une
modification du collègue IA (consignes, nom, rôle, visibilité, isolation), 90 jours sans usage ni
confirmation, et la fermeture d'une des deux permissions. Au-delà de trois connexions par accord en
24 heures, le formulaire s'ouvre, sans suspension.

**Le registre** note l'accord donné (`password.grant_added`), retiré (`password.grant_removed`, aussi
quand l'identifiant est supprimé), suspendu avec sa raison (`password.grant_suspended`), chaque
connexion par accord (`computer.sign_in_completed` avec la méthode `granted`, l'accord et
l'initiateur du tour), et, quand un accord existe mais ne sert pas, la condition qui manque
(`grantNotUsed` sur `computer.sign_in_requested`). Retirer un accord ne déconnecte pas le collègue IA
du site. Chaque personne voit ses accords dans **Paramètres → Mots de passe**, sous l'identifiant,
avec leur suspension et sa raison, et les retire d'un bouton **Retirer** (#231) ; l'écran les montre
encore quand l'une des deux permissions est fermée. Supprimer l'identifiant retire aussi ses
accords. Le détail
est dans le guide du RSSI, [L'accord de connexion](rssi.md#laccord-de-connexion).

## Ordinateur des collègues IA

**En mode historique**, `docker compose up -d agent-computer` démarre l'ordinateur partagé (navigateur,
fichiers, terminal) ; dans `.env`, `AGENT_COMPUTER_URL=http://localhost:4100` et `COMPUTER_TOKEN`. En
production, un ordinateur par personne passe par le superviseur (`COMPUTER_SUPERVISOR_URL`).

**Plus d'ordinateurs en `Sandbox` Kubernetes.** Ce mode d'OpenBot est retiré, comme le reste de
Kubernetes. Si l'environnement du serveur porte encore `COMPUTER_SANDBOX_NAMESPACE`,
`COMPUTER_SANDBOX_IDLE_AFTER`, `COMPUTER_SANDBOX_TEMPLATE_FILE` ou `COMPUTER_PROVIDER=sandbox` (quelle
que soit la casse : `Sandbox` aussi), Escouade refuse de démarrer et nomme la variable : retirez-la,
puis configurez le superviseur si les collègues IA doivent disposer d'un ordinateur.
`COMPUTER_SANDBOX=on`, le bac à sable de Chromium, n'est pas concernée.

**Image tout-en-un en mode historique.** Son ordinateur sert tous les collègues IA de toutes les personnes. Dès qu'un
fournisseur d'identité ou une autorité d'organisation (`OPENBOT_ORGANIZATION_AUTH_URL`) est configuré,
chaque collègue IA d'une personne range ses fichiers dans son propre dossier
(`/workspace/computers/<personne>~<collègue>/`) : un collègue IA ne liste ni ne lit les fichiers d'un
autre avec ses outils de fichiers. Seule une personne seule sur son poste (`OPENBOT_SINGLE_USER=true`,
sans fournisseur ni autorité d'organisation) garde un dossier unique. `COMPUTER_SEPARATE_WORKSPACES`
posé à `on` ou `off` l'emporte.

L'image ne décide pas seule : avant de démarrer l'ordinateur, elle demande au serveur s'il se
considère à une personne ou à plusieurs, par la règle qu'il suit lui-même au démarrage
([#496](https://github.com/wevalue-consulting/escouade/issues/496)). Si la réponse ne se lit pas, par
exemple parce que le serveur refuserait de démarrer avec cette configuration, ou si elle ne vient pas
dans la minute, les dossiers sont séparés, et le journal de l'ordinateur le dit.

Ce n'est pas une frontière de sécurité : une commande lancée dans le terminal peut lire les autres
dossiers. Pour séparer vraiment les personnes, donnez-leur un ordinateur chacune (superviseur).

**Avant la mise à jour d'une instance à services.** Dès que `OPENBOT_SERVICES` nomme un service,
configurez le superviseur ou démarrez sans ordinateur. Le superviseur a la priorité si les deux
adresses sont configurées. Avec seulement l'adresse du poste partagé, le serveur s'arrête avec
ce message (#627) :

> Cette instance déclare des services dans OPENBOT_SERVICES. L'ordinateur partagé est refusé, même avec OPENBOT_SHARED_COMPUTER=true. Configurez COMPUTER_SUPERVISOR_URL pour donner un ordinateur à chaque personne, ou retirez AGENT_COMPUTER_URL pour démarrer sans ordinateur.

L'image tout-en-un contient déjà une adresse de poste partagé. Pour démarrer sans ordinateur avec
cette image, passez `-e AGENT_COMPUTER_URL=` à `docker run`. Avec la composition du dépôt, le
superviseur est configuré par défaut.

**Sans ordinateur** (ni `AGENT_COMPUTER_URL` ni `COMPUTER_SUPERVISOR_URL`), aucun outil d'ordinateur
n'est proposé aux collègues IA : ni navigateur, ni fichiers, ni terminal. Un collègue IA ne peut donc
pas rappeler en boucle un outil qui serait refusé à chaque fois (#1469). L'écran ne montre pas non
plus l'ordinateur : ni son bouton, ni son panneau, ni l'invitation à faire ouvrir une page au
collègue IA (#1481). Un onglet ouvert avant la mise à jour garde l'ancien comportement jusqu'à ce
qu'il soit rechargé. Un appel à l'ordinateur refusé faute d'ordinateur se lit alors « Cet outil de
l'ordinateur du collègue IA n'est pas disponible. » ou « Cela n'a pas fonctionné. ».

**Mode historique à plusieurs personnes** (`OPENBOT_SERVICES=instance`, #180). Quand plusieurs
personnes peuvent se connecter (un fournisseur d'identité ou `OPENBOT_ORGANIZATION_AUTH_URL`
configurés) et que les ordinateurs viennent de `AGENT_COMPUTER_URL` sans superviseur, Escouade refuse
de démarrer et dit : « Plusieurs personnes peuvent se connecter à ce déploiement, et leurs collègues
IA partageraient un seul ordinateur (AGENT_COMPUTER_URL) : une commande lancée pour l'une lirait les
fichiers et les sessions des autres. Donnez un ordinateur à chaque personne
(COMPUTER_SUPERVISOR_URL), ou écrivez OPENBOT_SHARED_COMPUTER=true pour accepter ce partage, puis
redémarrez Escouade. » Deux issues :

- donner un ordinateur à chaque personne : `COMPUTER_SUPERVISOR_URL` (la composition du dépôt le
  pose déjà) ;
- accepter le partage : `OPENBOT_SHARED_COMPUTER=true`, et seulement cette valeur, dans
  l'environnement du serveur. Inscrivez ce choix dans les décisions de votre déploiement, et
  envisagez de retirer le terminal aux collègues IA (`deny: intent == "run_command"`).

Une personne seule (`OPENBOT_SINGLE_USER=true` sans fournisseur ni service nommé) peut garder son
ordinateur partagé.

**La case « Isolé » d'un collègue IA qui n'est pas le vôtre** (#704). Un administrateur peut
modifier la case « Isolé » d'un collègue IA privé qui appartient à une autre personne, dans
**Configuration**, sur la page de ce collègue IA. Sur une instance à services, si ce collègue IA est
publié, la fiche explique sous la case ce que font ses deux positions, comme au propriétaire :

- **cochée**, chaque membre admis à la publication travaille avec les outils de son propre
  ordinateur ;
- **décochée**, les membres peuvent toujours discuter avec le collègue IA. Seuls son propriétaire et
  les administrateurs gardent les outils de leur propre ordinateur.

Quand la fiche ne parvient pas à savoir si le collègue IA est publié, elle le dit au conditionnel.
Elle parle du propriétaire et des administrateurs, et ne présente pas ce collègue IA comme le vôtre.
Le réglage garde ses droits : cocher la case reste refusé si le propriétaire n'a pas droit aux
collègues IA isolés.

### L'écran Ordinateurs

**Administration → Ordinateurs** a trois parties :

- **Ordinateurs de ce déploiement** : chaque ordinateur en service. **Arrêter le navigateur** ferme
  ses navigateurs et garde leurs connexions ; il redémarre quand un collègue IA en a besoin.
  **Réinitialiser** supprime les profils de navigateur et déconnecte de tout chaque collègue IA qui
  s'y trouve, après confirmation. Les deux vont au registre.
- **Ordinateurs inactifs** : **Arrêter les ordinateurs inactifs** arrête un ordinateur au bout de
  30 jours sans utilisation par défaut (`0` désactive), en gardant son disque ; le collègue IA
  reçoit un nouvel ordinateur à la session suivante. **Arrêter les ordinateurs inactifs maintenant**
  le fait tout de suite. Les ordinateurs d'une seule personne s'arrêtent depuis **Personnes**.
- **Réseau** : où les ordinateurs peuvent se connecter, fermé par défaut (section suivante).

### Politique réseau des ordinateurs

**Fermée par défaut** (#176). Sans politique d'organisation ni de groupe, l'ordinateur des collègues
IA ne joint aucun site : sa politique est une liste d'autorisation vide (« Liste d'autorisation
de l'équipe uniquement », sans règle). Il ne joint que ce que vous ajoutez. La navigation, la lecture des pages
trouvées par la recherche, la recherche de la barre d'adresse de son navigateur (qui va chez Qwant)
et les commandes du terminal qui passent par son proxy sont refusées tant que le site n'est pas
admis. La recherche par SearXNG, faite par le serveur, ne change pas. La capacité « Cloud network
access » désactivée coupe tout, comme avant.

**Où la régler.** **Administration → Ordinateurs → Réseau**. La ligne **Organisation** porte la
politique de tout le monde ; tant qu'elle n'est pas posée, elle dit « Aucune politique : les
ordinateurs des collègues IA ne joignent aucun site. Ajoutez une liste d'autorisation pour
l'organisation. » **Ajouter une politique de groupe** donne à un groupe de l'annuaire une politique
qui remplace celle de l'organisation pour les collègues IA de ses membres, sauf si celle de
l'organisation est verrouillée. La politique est en base (table `network_policies`) : aucune variable
d'environnement ni le paquet de déploiement ne la posent. « Ce qui se passerait »
(`/admin/what-if`) suit la même politique.

**Ce que voit la personne.** Une navigation vers un site qui n'est pas admis est refusée par le
serveur avant d'atteindre l'ordinateur, avec cette phrase : « <site> n'est pas sur la liste des sites
autorisés de ce déploiement. Un administrateur peut l'ajouter dans Administration > Ordinateurs >
Réseau. »

**Une liste d'exemple.** Une règle par ligne ; un domaine couvre aussi les noms en dessous
(`service-public.gouv.fr` admet `www.service-public.gouv.fr`), mais pas un autre domaine :
`service-public.fr` n'admet pas `service-public.gouv.fr`. Pour des collègues IA qui lisent les sites
publics de l'État, à recopier et à ajuster :

```text
service-public.gouv.fr
service-public.fr
legifrance.gouv.fr
vie-publique.fr
data.gouv.fr
insee.fr
economie.gouv.fr
impots.gouv.fr
boamp.fr
```

Le site Service Public est passé de `service-public.fr` à `service-public.gouv.fr` (relevé le
10 décembre 2026). La liste garde l'ancien domaine, pour deux raisons. D'abord, les liens qui le
nomment encore (un document, un résultat de recherche, une autre page) passent par lui avant d'être
redirigés. Ensuite, `https://service-public.gouv.fr/`, sans `www`, redirige vers
`www.service-public.fr`, qui redirige à son tour vers `www.service-public.gouv.fr`. Sans l'ancien
domaine, ces adresses sont refusées. Les autres domaines redirigent au plus vers un nom en dessous
(`www.`), sans quitter la liste.

**Une redirection est jugée comme une adresse tapée.** Le serveur ne juge que l'adresse demandée
(`enterpriseChecks`, `server/src/admin/controls.ts`). Le navigateur de l'ordinateur suit ensuite la
redirection en passant par le filtre de l'ordinateur, qui juge le site d'arrivée par la même politique
(`decide` puis `egressDecision`, `agent-computer/src/egress.ts`). Un site d'arrivée absent de la liste
est refusé, et la page ne s'ouvre pas. Ce refus vient de l'ordinateur, pas du serveur : il ne renvoie
pas à l'écran Réseau, et pour un site en `https`, le collègue IA voit seulement que la page n'a pas
chargé. Si une page admise ne s'ouvre pas, regardez où elle mène (`curl -sI -L https://<site>/`) et
ajoutez le site d'arrivée.

Une page charge aussi ses images ou ses scripts depuis d'autres sites, jugés de même. L'aperçu « Sur
les pages récemment visitées », sous la liste, ne rejoue que l'adresse demandée de chaque visite de
page enregistrée : il ne voit ni les redirections ni les requêtes des pages. Ajoutez `qwant.com` si la
barre d'adresse du navigateur d'un collègue IA doit pouvoir chercher.

L'aperçu lit les adresses telles que le registre les garde, un secret masqué (#827). Une page dont
l'adresse portait un identifiant avant le nom du site (`https://x-access-token:…@git.example.org/`)
se lit `https://x-access-token:[private value]` : le site n'y est plus, et la visite est sautée,
sans être comptée. Une page dont l'identifiant porte le masque est sautée de même, car le masque a
pu y prendre ce qui fermait le nom du site : `https://token=…/;@evil.example.com/` n'appartient pas
à `evil.example.com`. Retrouver le site demanderait de lire le secret. Depuis #794, une telle page
est de toute façon refusée avant de s'ouvrir, quelle que soit la liste. Un secret dans la requête ou
le chemin laisse le site lisible, et la visite est comptée sous lui. Un port n'est pas masqué :
`http://vault-token:8200/ui/` se rejoue. L'aperçu lit par défaut les 500 dernières visites.

**À la mise à jour.** Une instance déjà installée sans politique en base passe, à la mise à jour qui
porte #176, à « rien n'est joignable » : ses collègues IA ne lisent plus aucune page (Veille, lecture
des résultats de recherche) tant qu'aucun site n'est admis. Avant d'installer cette version, posez
votre liste, ou « Autoriser tout accès au réseau » sur la ligne Organisation pour garder l'accès
d'avant, réduit à l'internet public (#112, plus bas).

**La limite du terminal.** La liste est appliquée par le proxy de l'ordinateur. Une connexion
directe du terminal (`curl --noproxy '*'`, une socket brute) ne passe pas par lui et contourne la
liste, même vide. Dans la composition avec le serveur dedans (`docker compose --profile openbot`),
le réseau des ordinateurs la ferme (#550). Ailleurs (installation d'essai, image tout-en-un), isolez
l'ordinateur au niveau du réseau du déploiement (pare-feu, règle réseau) ou retirez le terminal (règle
d'action `deny: intent == "run_command"`).

**Le plafond de l'exploitant (#550).** Dans la composition avec le serveur dedans, les ordinateurs ne
sortent que vers les hôtes que l'exploitant nomme dans `SORTIE_HOTES` (`.env`). Ce plafond ne se règle
pas ici : un site admis sur cet écran mais absent de `SORTIE_HOTES` ne charge pas, et le journal du
service `sortie` le dit (`docker compose logs sortie`). Si une page admise ne charge pas, demandez à
l'exploitant d'ajouter son hôte. Le profil souverain (`.env.souverain.example`) propose, en
commentaire, la liste d'exemple plus haut. Voir [la configuration](../configuration.md), « Sortie
réseau des ordinateurs, fermée par le réseau ».

**Noms du réseau interne.** La navigation d'un collègue IA (adresse tapée ou lien suivi) refuse,
avant de rien envoyer à son ordinateur, les adresses privées écrites en chiffres et les noms du réseau
interne écrits tels quels : un nom d'un seul mot, comme un service Docker Compose
(`http://searxng:8080`), et les noms en `.local` (dont `*.svc.cluster.local`), `.svc`, `.internal`,
`.lan`, `.home.arpa` et `.localdomain`. Le nom de `SEARXNG_URL`, les noms en dessous et les noms
internes qui commencent par le même mot sont refusés quelle que soit la politique. Pour qu'un collègue
IA lise un site interne nommé ainsi (`erp.internal`), passez sa politique réseau en liste
d'autorisation et ajoutez-y une règle de domaine pour ce site, avec son port : un nom interne ne passe
que si une règle de domaine le couvre, et sous « Autoriser tout accès au réseau » ces noms restent
refusés. Une règle de plage (`10.0.0.0/8`) n'ouvre aucun nom interne à ce contrôle, mais l'ordinateur
admet tout autre nom qui se résout dans la plage (`*.nip.io`, un nom d'intranet), sauf vers SearXNG.

**« Autoriser tout accès au réseau » : l'internet public seulement** (#112, change le défaut de tous
les déploiements). Ce contrôle juge l'adresse écrite, sans résolution DNS. Derrière lui, le filtre de
l'ordinateur d'un collègue IA, sous « Autoriser tout accès au réseau », n'admet
plus que l'internet public, la même ligne que le navigateur d'une personne dans le nuage : il résout
chaque nom, refuse un nom dont une seule adresse est privée ou réservée (`172.18.0.4.nip.io`, un nom
dont un tiers change la réponse, la boucle locale de l'ordinateur), et se connecte à l'adresse qu'il
a vérifiée. Une redirection, une image, un script, un formulaire ou un bouton d'une page passent par
le même filtre et le même refus, comme les commandes du terminal qui passent par son proxy. Le refus
se lit « … is not on this deployment's network allowlist. ». Les règles gardées en base sous « Autoriser
tout accès au réseau » ne comptent toujours pas. Il n'existe pas de réglage « internet public plus ces
adresses » : pour qu'un collègue IA lise aussi un service interne, passez sa politique en liste
d'autorisation, avec ce service (règle de domaine avec son port, ou plage) et ce qu'il doit lire au
dehors (ses sites, ou les plages de l'internet public). Seul `AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS`, en
développement local, garde tout ouvert ; pendant un enregistrement dans le navigateur d'un collègue
IA, les adresses d'Escouade restent ouvertes au filtre, sur leur port. Le libellé de l'écran,
« Autoriser tout accès au réseau », n'a pas changé. Derrière un proxy amont (`EGRESS_PROXY_*`),
l'ordinateur doit savoir résoudre les noms : un nom qu'il ne résout pas est refusé, et c'est au proxy
amont de refuser lui-même aux postes les adresses privées, `EGRESS_PROXY_DEFAULT` compris, car il se
connecte après sa propre résolution. Ce refus coupe aussi, derrière ce proxy, le service interne que
vous ouvrez par une liste d'autorisation et, pendant un enregistrement, une Escouade à une adresse
privée ; les laisser ouverts au proxy les laisse joignables à un collègue IA. Le prix et le choix :
[Recherche sur le web public](../web-research.md).

Le filtre ne voit pas une connexion directe du terminal (`curl --noproxy '*'`, une socket brute, la
boucle locale de l'ordinateur) : pour celle-ci, isolez l'ordinateur du réseau interne ou retirez le
terminal (règle d'action `deny: intent == "run_command"`).

Une instance déjà utilisée en équipe avec cette image garde ses anciens fichiers à la racine de
`/workspace`, que les collègues IA ne voient plus une fois les dossiers séparés. Déplacez-les dans le
bon dossier, ou posez `COMPUTER_SEPARATE_WORKSPACES=off` le temps de le faire.

## Apprentissage automatique

**Disponible**, désactivé par défaut pour chaque personne
([#61](https://github.com/wevalue-consulting/escouade/issues/61)). Chaque personne active
l'apprentissage pour elle-même, dans **Capacités > Compétences**. Le modèle par défaut de l'instance
relit alors ses conversations privées terminées et lui propose des compétences, qu'elle accepte ou
refuse. Une compétence acceptée lui sert avec les collègues IA que l'instance fait tourner, dans ses
propres conversations, quand elle la choisit avec `/` ; un collègue IA à une adresse externe ne la
reçoit pas. Rien n'est partagé sans sa demande et votre validation. Dans l'édition personnelle, il
n'y a pas de partage. Conception et garanties :
[`apprentissage.md`](../souverainete/apprentissage.md).

Variables, toutes facultatives :

| Variable | Défaut | Effet |
|---|---|---|
| `APPRENTISSAGE` | `actif` | `coupe` arrête toute analyse, retire la section des pages des personnes, et leurs compétences apprises ne servent plus (elles restent en base). |
| `APPRENTISSAGE_INACTIVITE_MINUTES` | 240 | Une conversation est terminée après ce délai sans message. Deux minutes au moins : plus court, un appel au modèle peut durer plus que le délai, et le serveur prend 2 en le signalant. |
| `APPRENTISSAGE_ANALYSES_PAR_PERSONNE` | 5 | Analyses par personne et par jour, heure de Paris. `0` arrête tout. |
| `APPRENTISSAGE_ANALYSES_PAR_INSTANCE` | 50 | Analyses par jour pour toute l'instance. |
| `APPRENTISSAGE_PROPOSITIONS_EN_ATTENTE` | 10 | Au-delà, plus d'analyse pour la personne tant qu'elle n'a pas décidé. |
| `APPRENTISSAGE_TERMES_SENSIBLES` | vide | Noms de clients ou de projets, séparés par des virgules, que la relecture signale avant un partage. |

Une valeur illisible garde le défaut, et le serveur le signale au démarrage.

**Coût.** Une analyse est un appel au modèle par défaut : environ 8 000 jetons en entrée, sans cache,
et 500 en sortie. Aux tarifs mesurés au banc du 4 décembre 2026 pour Mistral Large, cela fait environ
0,007 $ par analyse, et au plus 0,40 $ par jour au plafond de 50. Cette dépense passe par la même clé
que les conversations : réglez le plafond de l'instance en conséquence. Elle ne passe ni par le
budget de jetons par personne (`BOT_DAILY_TOKEN_BUDGET`) ni par l'écran de consommation des collègues
IA : ses plafonds la bornent. **Administration > Compétences**, section **Apprentissage
automatique**, affiche les totaux du jour et du mois, sans détail par personne. Si une seule personne
a activé l'apprentissage, ces totaux sont les siens.

Chaque réplica du serveur fait un balayage toutes les cinq minutes. Sans conversation à analyser, un
balayage ne fait aucun appel au modèle et ne lit pas la clé : six requêtes à la base environ. Avec un
forfait (Claude ou ChatGPT) comme modèle de l'instance, rien n'est analysé.

Un balayage lit au plus 500 conversations des personnes qui ont activé l'apprentissage, de la plus
ancienne à la plus récente, et le suivant reprend où il s'est arrêté ; au bout, il repart du début.
Il saute les conversations analysées depuis leur dernier message. Mesuré sur un Postgres local, avec
dix personnes et des conversations de 30 messages : de 8 à 14 ms par balayage, de 100 à
10 000 conversations (212 ms à 10 000 avant cette borne). La contrepartie est un délai : une
conversation prête attend que le balayage l'atteigne. Les conversations jamais analysées (trop
courtes, ou dans un canal à plusieurs) restent dans le parcours, et un tour complet prend un
balayage par tranche entière de 500 d'entre elles, plus un qui lit le reste et repart du début. Par
exemple, 2 000 conversations trop courtes font un tour de cinq balayages, soit vingt-cinq minutes.

Une conversation d'une personne qui a atteint son plafond du jour est revue au tour suivant si elle
n'avait pas encore été offerte à l'analyse. Déjà offerte, elle est close sans appel au modèle quand
vient son tour d'analyse. Elle n'est alors réofferte qu'un jour plus tard, quand la file oublie ses
éléments finis, à moins que la personne n'y ait écrit entre-temps. C'est un report, sans appel de
plus.

**Limites connues.**
- Une conversation trop courte pour une analyse compte dans les plafonds du jour, sans appel au
  modèle.
- Supprimer une conversation n'efface pas ses analyses : elles restent en base, sans le texte de la
  conversation, et comptent encore dans les plafonds du jour. Une conversation supprimée n'est plus
  analysée (#770 ; [Une conversation supprimée](rssi.md#une-conversation-supprimée)).
- Un appel refusé par le fournisseur est retenté deux fois, dix minutes plus tard, et seul le dernier
  échec est noté : une analyse peut coûter jusqu'à trois appels. Un appel coupé par son délai, que le
  fournisseur a pu facturer, est noté et n'est jamais retenté. Un serveur arrêté pendant un appel
  laisse l'analyse reprise par un autre balayage : cet appel-là peut être payé deux fois, dans la
  même limite de trois.

**Valider un partage.** **Administration > Compétences**, section **Demandes de partage**. Vous voyez
le texte figé de la demande, les passages relevés par la relecture, qui la fait et quand, mais jamais
la conversation d'origine. Corrigez le texte si besoin, cochez au moins un collègue IA, puis
**Valider et partager** : la compétence devient celle de l'instance, avec ce texte, et la personne ne
peut plus la modifier. **Refuser…** demande un motif, que la personne lit. Une demande que la personne a
retirée disparaît de la liste, comme celle d'une compétence qu'elle a supprimée. Une compétence apprise qui n'a pas été partagée n'apparaît pas dans
votre liste, vous ne pouvez ni la modifier ni la supprimer, et personne ne peut la poser sur un
collègue IA, ni vous ni sa propriétaire : elle ne sert qu'à elle, dans ses conversations. Sans cette règle,
l'administrateur, ou quiconque peut lancer ce collègue IA, lirait son texte dans les accords du
collègue.

**Traces.** Le registre note chaque compétence acceptée, chaque demande, chaque validation et chaque
refus (`configuration.changed`). Une acceptation nomme la proposition (cible
`apprentissage_proposition`), pas la commande : la compétence n'est pas encore partagée. Les
demandes, validations et refus nomment la compétence (cible `skill`). Les analyses ne gardent que
leur issue et leurs jetons, tant que la conversation existe. Le texte et la commande d'une
proposition décidée sont effacés au bout de 30 jours.

## Tâches et objectifs qui visent un groupe

**Disponible** (#1861). Une tâche programmée ou un objectif ne publie plus dans un groupe, c'est-à-dire
une conversation à plusieurs personnes ou à plusieurs collègues IA : sa réponse n'y était lue par
personne. Après la mise à jour, ceux qui en visent un s'arrêtent à l'exécution suivante, et chaque
personne choisit où les siens publient (guide de l'agent,
[Tâches programmées](agents.md#tâches-programmées)). Rien n'est supprimé.

Pour prévenir ces personnes avant la mise à jour, lancez cette requête sur la base d'Escouade. Elle ne
fait que lire, et donne l'adresse de la personne et le nom de la tâche ou de l'objectif :

```sql
WITH groupes AS (
  SELECT id FROM channels
  WHERE deleted_at IS NULL
    AND ((SELECT count(*) FROM channel_memberships m WHERE m.channel_id = channels.id) > 1
      OR (SELECT count(*) FROM channel_agents a WHERE a.channel_id = channels.id) > 1)
)
SELECT 'tâche' AS genre, u.email, coalesce(r.title, left(r.instruction, 60)) AS nom
FROM routines r JOIN groupes g ON g.id = r.channel_id JOIN users u ON u.id = r.owner_user_id
WHERE r.enabled
UNION ALL
SELECT 'objectif', u.email, o.title
FROM responsibilities o JOIN groupes g ON g.id = o.channel_id JOIN users u ON u.id = o.owner_user_id
WHERE o.status = 'active'
ORDER BY 2, 1, 3;
```

Après la mise à jour, la même requête, sans `WHERE r.enabled` et avec `o.status <> 'completed'`, donne
ceux qui attendent encore un choix, et ceux que les personnes avaient mis en pause elles-mêmes.

## Points de suivi

**Disponible.** Un point de suivi est la lecture, par un collègue IA, des applications qu'une
personne a connectées, pour la prévenir quand quelque chose l'attend, au plus une fois par heure. Il
n'agit jamais sans demander. **Administration → Points de suivi** :

- **Paramètres** : l'interrupteur **Points de suivi**, pour tout le monde, ouvert par défaut ; les
  exceptions par rôle ou par groupe se règlent dans **Autorisations** (ligne « Check-ins »). La
  **Limite quotidienne** borne le nombre de points de suivi par jour, par collègue IA et par
  personne : 24 par défaut.
- **Activité**, sur la **Période** choisie : combien de points de suivi ont tourné, les éléments
  signalés, ceux envoyés dans une notification, et l'**Acceptation**, la part des éléments que les
  personnes ont lancés parmi ceux qu'elles ont lancés ou masqués.

Chaque personne les coupe pour elle-même dans **Paramètres → Notifications** (guide de l'agent,
[Notifications](agents.md#notifications)). Un point de suivi passe par le modèle : il compte dans la
consommation de jetons.

## Composants d'interface et Banc d'essai

**Disponible.** Un composant d'interface est une carte qu'un collègue IA peut afficher dans une
conversation au lieu d'un texte.

- **Administration → Composants d'interface** liste les composants de ce déploiement. Un composant
  publié est proposé par défaut à tous les collègues IA ; sa page dit pour quels collègues IA il est
  disponible (**Disponible pour**) et permet de changer cette liste. Les modifications et les
  demandes bloquées vont au registre.
- **Administration → Banc d'essai** écrit un composant sans rebâtir l'application : son nom, son
  titre, sa description, son HTML, son CSS, son code et le schéma de ses arguments, avec un
  **Aperçu** sur des arguments d'exemple. **Enregistrer le brouillon** ne le montre à personne ;
  **Publier** le propose aux collègues IA. Les composants écrits ici sont listés sous **Enregistrés
  ici**, d'où on les rouvre ou les supprime. Un composant sans description ne se publie pas : le
  Banc d'essai le dit, et le serveur répond `409` (#909 ; avant, `500`).
- **Fermés par défaut dans les conversations** (#1041). Un composant du Banc d'essai tourne dans un
  cadre qui charge tout ce que son code demande, et ce code reçoit les arguments que le collègue IA
  écrit : un argument mis dans une adresse (une image, un `fetch`, un lien) fait partir le navigateur
  de la personne vers l'hôte que le modèle a choisi. Tant que l'exploitant n'a pas écrit
  `OPENBOT_SANDBOXED_COMPONENTS=true`, aucun composant publié n'est proposé aux collègues IA ni
  dessiné, et le Banc d'essai le dit en tête de page. On écrit, on enregistre, on publie et on
  regarde l'**Aperçu** comme avant. Avant d'ouvrir, relisez le code de chaque composant publié
  (voir le [guide du RSSI](rssi.md#ce-qui-sort-du-déploiement)).
- Les données qu'un composant lit sur le registre (`botActivity`, `recentRefusals`) ne comptent,
  sur une instance à services, que les collègues IA que la personne qui l'affiche peut joindre
  (#631).
- **Quand le registre est en panne** (#909). Accorder un composant à un collègue IA, lui donner une
  fonction de données, le publier ou enregistrer son brouillon, ici comme au Banc d'essai, ne se
  fait pas, et rien n'a changé. Le Banc d'essai dit que le registre n'a pas pu l'inscrire ; la page
  d'un composant ne le dit pas encore, et ses interrupteurs gardent l'état d'avant (un brouillon
  tapé reste dans sa case, sans être enregistré). Un composant de la version qui arrive, ou dont la
  description suit la version, attend le registre de même.
  Retirer un composant à un collègue IA, lui retirer une fonction, le dépublier ou supprimer un
  composant du Banc d'essai se fait quand même ; la ligne manquée part au journal du serveur
  (`component-audit-write-failed`). Un composant refusé reste refusé. Une carte qui lit des données
  (le rapport d'activité) dit qu'elles ne sont pas affichées : elles ne partent pas sans leur ligne.
  Une lecture qui échoue ne laisse au registre que la classe de l'erreur et son code SQLSTATE,
  jamais son texte (#909).

Les exemples de la galerie sont en français (#197) : un dossier de subvention, des courriers, des
montants en euros au format français ; l'interface en anglais garde ceux d'origine. Une partie des
messages de ces deux écrans, ceux que le serveur écrit, est encore en anglais.

## Ce qui se passerait

**Disponible.** **Administration → Ce qui se passerait** répond, sans rien exécuter, à « que
ferait Escouade si ce collègue IA faisait cette action ? ». Écrivez la question en mots, puis
**Demander** : Escouade remplit **L'action** (le collègue IA, la personne pour qui il agit, ce qui
le lance, ce qu'il utilise et ce qu'il fait). Corrigez ce qui est faux, puis **Vérifier**. **Ce qui
se passe** donne chaque contrôle dans l'ordre où Escouade les vérifie (accès du collègue IA à
l'application, liste des applications admises, autorisations, réseau, règles d'action, garde-fous
intégrés, validations ; `shared/what-if.ts`) et dit lequel décide. Les titres et les explications
des contrôles sont encore en anglais.

Pour une action de deux catégories, comme un clic sur **Send payment reminder** (un paiement et un
envoi), les garde-fous intégrés nomment les deux catégories. Les validations ne disent décider
qu'une règle ou une autorisation qui couvre les deux, comme Escouade le fait pour de vrai. Une
autorisation qui n'en couvre qu'une est nommée, avec la catégorie qui lui manque (#811). Le
réglage nommé est le plus strict des deux, celui qu'Escouade applique, y compris quand une règle
**Vous laisser la main** passe avant lui.

Sur une ligne de **Administration → Registre** qu'un contrôle a jugée (un appel d'application ou
une action sur l'ordinateur d'un collègue IA), **Pourquoi ?** pose la même question sur les faits de
la ligne. Le dialogue dit d'abord ce que la ligne a consigné (**À l'époque**), puis ce que chaque
contrôle en dit avec les réglages d'aujourd'hui. Une ligne refusée se lit **Refusé** : chaque code
de refus du registre a sa phrase (`server/src/refus-consignes.ts`), et un code que la page ne
connaît pas se lit refusé, sans contrôle nommé (#749). Seule exception, une règle d'action à l'essai
qui aurait refusé et a laissé passer : la ligne se lit **Autorisé**, et la phrase le dit. Un refus
qui ne vient d'aucun des contrôles listés, comme une carte qui n'aurait pas tout montré, un appel
hors de la conversation ou le compte d'une autre personne, n'est pas rejoué : si les contrôles
d'aujourd'hui le laissent passer, le dialogue le dit, sans prétendre qu'un réglage a changé.
