<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 22 · Un collègue IA de service, tenu par ses référents

Statut : proposée, **accord de Félix le 8 décembre 2026**. Écrite le 8 décembre 2026
([#728](https://github.com/wevalue-consulting/escouade/issues/728)), après l'analyse de Grok Bot
et de Dots, les deux produits que l'amont d'OpenBot imitait. Yacine, mainteneur, a retenu ce sujet
le même jour. Le palier et l'étape ci-dessous sont des propositions, comme toute la spec. Les faits
sur le code sont relevés sur `main` au commit `12d535a`, et les numéros de ligne renvoient à ce
commit. Une relecture par un agent neuf (« à corriger ») a été prise en compte le même jour.

Palier : B, l'agent du client (proposé). Étape : pilote administration (proposée). Lot : hors lot.

Mots de cette spec. « Propriétaire » et « membre » sont déjà dans le glossaire de l'interface ;
l'issue 1 y ajoute les autres.

- **Service** : au sens de la spec 17, un groupe de l'annuaire que l'exploitant déclare dans
  `OPENBOT_SERVICES`.
- **Collègue IA de service** : un collègue IA qu'un propriétaire a publié à un service, et qu'un
  administrateur a pu attribuer à ce service. Une attribution suppose une publication
  (`server/src/team-bots/team-bots.ts:492-493`). Sur une instance à un seul service
  (`OPENBOT_SERVICES=instance`), c'est tout collègue IA publié, quel que soit son public.
- **Le service d'un collègue IA** : sur une instance à services, le service S quand trois
  conditions tiennent :
  - son propriétaire est de S ;
  - les groupes que visent sa publication et son attribution se réduisent à S : ni toute l'équipe,
    ni un autre groupe ;
  - il n'est pas public.

  Ces conditions se relisent à chaque appel, comme le service d'une personne (`servicesOf`). Les
  personnes nommées une à une dans la publication ne changent pas le service du collègue IA. Celles
  qui ne sont pas de S au moment du tour s'en servent sans ses textes de service : suggestions,
  compétences du collègue IA, références à Fichiers ou à Docs. Un collègue IA qui ne remplit pas
  ces conditions n'a pas de service.
- **Propriétaire** : la personne à qui appartient le collègue IA, celle qui l'a créé ou celle à qui
  la propriété a été transférée (`agent_profiles.owner_user_id`). Il n'y en a qu'un.
- **Référent** : le propriétaire, ou une personne nommée par le propriétaire ou par un
  administrateur pour régler le collègue IA avec lui. Les référents valent pour tout collègue IA
  qui a un propriétaire et qui est publié ou public. On écarte le mot « gestionnaire » : dans une
  administration, c'est un métier (gestionnaire RH, gestionnaire de dossiers).
- **Membre** : une personne qui peut parler au collègue IA, par sa visibilité publique, sa
  publication ou son attribution. Le propriétaire en est toujours un
  (`server/src/agents/profile-store.ts:253-261`). L'administrateur joint tout collègue IA (`:254`),
  sans en être membre pour cette spec, sauf s'il est dans son public.
- **Suggestion** : une modification qu'un membre soumet aux référents, qui l'acceptent ou la
  refusent. Le mot « proposition » est déjà pris à l'écran par l'apprentissage
  (`docs/guide/agents.md:1323-1329`).
- **Compétence du collègue IA** : une compétence qui appartient au collègue IA lui-même, écrite et
  tenue par ses référents. Elle est nouvelle : aujourd'hui, une compétence est personnelle ou
  commune à l'instance.

## Pourquoi

Dans un service, un collègue IA sert tout le monde, et un ou deux agents savent le régler : ses
consignes, ses compétences, les documents qu'il doit lire d'abord. Les cas d'usage des agents
supposent ce collègue IA de service : une synthèse à partir des documents d'un service (#576), un
projet de délibération (#577), le suivi de l'exécution du budget (#578).

Aujourd'hui, Escouade sait publier un collègue IA à un service. Mais trois choses manquent pour
qu'il appartienne vraiment au service :

- **Un seul propriétaire le règle.** Personne d'autre ne change ses consignes, sauf un
  administrateur. Un collègue de bureau qui voudrait le corriger doit passer par le propriétaire,
  de vive voix.
- **Ce que les membres apprennent se perd.** Un membre qui découvre une bonne consigne la garde
  pour lui, dans ses compétences personnelles ou sa mémoire. Rien ne la soumet aux autres.
- **Le départ du propriétaire le laisse sans tête.** Quand l'accès du propriétaire est retiré, le
  collègue IA reste publié, et seul un administrateur peut encore le régler. Rien ne le confie à un
  autre agent du service.

Grok Bot donne à un bot partagé un propriétaire, des gestionnaires et des membres. Ce qu'un membre
lui apprend devient une proposition qu'un gestionnaire accepte. Les conversations de chacun restent
privées ([documentation de Grok Bot, bots d'équipe](https://docs.grok.com/grok-bot/team-bots),
consultée le 2026-12-08). La fonction se reprend. L'une de ses options ne se reprend pas : un bot
qui agit pour tous avec le compte d'un gestionnaire.

## Objectifs et non-objectifs

Objectifs :

- Plusieurs référents pour un collègue IA publié : le propriétaire en nomme, et ils le règlent
  avec lui.
- Un chemin pour les membres : une suggestion, que les référents acceptent ou refusent, inscrite
  au registre.
- Des compétences du collègue IA, que ses référents tiennent, et des documents de référence qu'il
  lit d'abord, avec le compte de la personne qui lui parle.
- Un collègue IA qui survit au départ de son propriétaire : la propriété passe à un référent, ou un
  administrateur la confie.
- **Le cloisonnement entre services tient pour ce que la spec ajoute** (spec 17, G1 et G2). Sur
  une instance à services, une suggestion, une compétence du collègue IA ou le nom d'une référence
  ne sont rendus, ni à l'écran ni au modèle, à une personne d'un autre service. Ce n'est pas un
  avertissement : le produit refuse.
- **« Ce qu'il fait », le nom et le titre restent de la configuration**, que lisent tous les
  membres et l'administrateur, comme la spec 17 les traite (question 12). Le guide dit de n'y
  mettre aucune donnée de service.
- **Un référent n'obtient aucun accès aux données des membres** : ni à leurs conversations, ni à
  leur mémoire, ni à leurs comptes.

Non-objectifs :

- **Le compte d'un référent pour tous.** Un collègue IA lit toujours avec le compte de la personne
  du tour, jamais avec celui d'un autre (spec 17, question 8 ; #601).
- **Une mémoire du service.** La mémoire reste rangée par personne (question 6).
- **Lire les conversations des membres.** Un référent ne les lit pas, pas plus que le propriétaire
  aujourd'hui.
- **Décider une validation pour un membre.** Une carte de validation reste celle de la personne du
  tour (question 12).
- **Le collègue IA du paquet.** Personne ne le règle, administrateur compris
  (`server/src/agents/profile-policy.ts:20`, `profile-store.ts:516`). L'administrateur ne lui
  donne que des droits.
- **Le catalogue de collègues IA préconfigurés** (spec 02). Une fiche du catalogue pourra un jour
  installer un collègue IA de service, mais pas dans cette spec.

## Ce qui existe déjà

### 1. La publication

- **Seul le propriétaire publie.** `publish` passe par `owned(actor, botId, false)`, qui refuse
  toute autre personne, administrateur compris (`server/src/team-bots/team-bots.ts:396`, `:415`,
  `:131-148`). Il demande aussi la capacité `teamBots` (`:405-414`).
- **La publication vise toute l'équipe, ou des personnes et des groupes** : une ligne par collègue
  IA publié (`server/src/db/schema/team-bots.ts:22-42`), et une ligne par personne ou par groupe
  visé (`:44-61`). Publier ne change pas la visibilité, qui se règle à part
  (`app/src/components/bot-profile/sharing.tsx:76-78`).
- **Un nom de groupe se tape librement**, à la publication comme à l'attribution. Il est nettoyé,
  jamais comparé aux services déclarés (`team-bots.ts:442-444`, `:494` ; « Groupe, ou * »,
  `sharing.tsx:556`).
- **L'administrateur** attribue un collègue IA publié à un groupe, ou à tous
  (`team-bots.ts:489-500`, `schema/team-bots.ts:67-80`). Le propriétaire ou l'administrateur
  retire la publication (`team-bots.ts:482-487`).
- **Les conversations de chaque membre sont à lui.** Le propriétaire ne les lit pas
  (`team-bots.ts:9-10`).
- **Les comptes.** Chaque appel d'application part avec le compte de la personne qui parle, quelle
  que soit la personne qui a donné l'application au collègue IA. L'appel demande aussi son accord :
  une fois, toujours pour ce collègue IA, ou non (#601, `team-bots.ts:12-20`).
- **L'écran.** La page de publication (`sharing.tsx`) montre le public, le lien et l'attribution.
  Le guide de l'agent n'en parle presque pas. Il traite seulement de l'ordinateur d'un collègue IA
  « Isolé » publié (`docs/guide/agents.md:600-614`).
- **Un collègue IA mal décrit est invisible.** Sans description ou avec un nom générique, il
  n'apparaît pas aux membres (`describedForTeam`, `server/src/team-bots/access.ts:39-49`).

### 2. Qui règle un collègue IA

- **Le propriétaire et l'administrateur, personne d'autre.** `canManageAgent` le dit
  (`profile-policy.ts:16-23`), et `requireManageable` le vérifie (`profile-store.ts:515-520`).
  L'écran de réglage reste en lecture pour les autres
  (`app/src/components/bot-profile/setup.tsx:110`).
- **Ce que garde `requireManageable`** :
  - la modification (`profile-store.ts:700`) : nom, titre, « Ce qu'il fait », visibilité publique,
    case « Isolé », adresse et clé d'un collègue IA externe (`endpoint`, `auth`) ;
  - la suppression (`:961`) ;
  - le jeton de rappel d'un collègue IA externe, émis et révoqué (`:1010`, `:1036`).
- **« Ce qu'il fait »** fait 1 000 caractères au plus (`server/src/agents/routes.ts:104-108`). Il
  sert aussi de description dans la liste des collègues que voit un collègue IA qui en consulte
  un autre (`server/src/agents/equipe.ts:155`).
- **Les compétences** ne passent pas par `canManageAgent`, mais par `enablementRefusal`
  (`server/src/plugins/route-groups/grants.ts:336-352`). Un propriétaire ne pose sur son collègue
  IA que ses compétences personnelles. Une compétence commune, seul l'administrateur la pose. Une
  compétence personnelle posée sur un collègue IA publié change sa réponse à tous ses membres, et
  seul son auteur en change le texte.
- **Les applications.** Le propriétaire peut donner à son collègue IA ses propres applications,
  parmi celles que l'administrateur ouvre aux propriétaires, s'il a la capacité `ownerApps`
  (`server/src/plugins/owner-grants.ts:7-33`). Le droit est marqué `granted_as = owner`, pour savoir
  qui peut le reprendre (`server/src/db/schema/plugins.ts:994-1007`).
- **Aucun historique.** La ligne de registre d'une modification (`bot.updated`) garde le nom et la
  visibilité, pas le texte des consignes (`routes.ts:945-957`). On ne revient pas à une version
  précédente.

### 3. Le propriétaire, et son départ

- **Un seul propriétaire**, sur `agent_profiles.owner_user_id`. Si la ligne de la personne est
  supprimée, il passe à vide (`server/src/db/schema/coworker.ts:36-38`), et la publication est
  supprimée avec elle (`published_by`, `schema/team-bots.ts:28-30`, `onDelete: "cascade"`).
- **Aucun transfert.** Aucune route ne change le propriétaire d'un collègue IA (relevé par
  recherche, non exhaustif).
- **Le retrait de l'accès a deux chemins.**
  - Par l'administrateur : la route `/api/admin/people/:userId/access` (`server/src/app.ts:1385-1460`)
    appelle `revoke`, qui ferme les sessions et met les tâches programmées en pause
    (`server/src/people/store.ts:332-355`), puis `retireOwned`, qui retire les identifiants
    (`app.ts:1452`, `people/store.ts:370-376`).
  - Par l'annuaire : SCIM inscrit le retrait (`server/src/auth/scim.ts:92-122`), puis `offboard`
    retire les identifiants et arrête les ordinateurs, après la transaction
    (`server/src/admin/controls.ts:728-747`).
- **Aucun des deux ne touche aux collègues IA publiés de la personne.** Ils restent publiés et les
  membres continuent de s'en servir, mais seul l'administrateur peut encore les régler. Le guide
  ne le dit pas : sa liste de « Ce que le retrait de l'accès arrête » s'arrête aux sessions, aux
  tâches et aux validations (`docs/guide/administrateurs.md:1319-1335`).
- **Ce qui agit encore au nom de la personne retirée** : ses objectifs, ses réveils, ses réponses
  et ses tours de groupe. #663 le corrige ; sa PR est ouverte.
- **L'ordinateur dédié.** Un collègue IA « Isolé », privé et non publié, a un ordinateur dédié avec
  les connexions de son propriétaire. Publié sur une instance à services, il travaille sur
  l'ordinateur de la personne qui lui parle, et son ordinateur dédié reste en place
  (`docs/guide/agents.md:603-607`).
- **La réinitialisation d'un ordinateur garde l'espace de travail.** Elle supprime le conteneur et
  le volume du profil de navigateur, mais pas celui des fichiers : « files a Bot was asked to
  produce are work » (`supervisor/src/docker.ts:715-720`). L'espace de travail est un volume à part
  (`supervisor/src/names.ts:131`, `:189`).

### 4. Apprendre et partager

- **L'apprentissage est personnel.** Une compétence proposée d'après ses conversations ne va qu'à
  la personne. Elle ne se pose sur aucun collègue IA en particulier, et personne d'autre ne la voit
  (`docs/guide/agents.md:1323-1329`). Une proposition décidée garde son texte 30 jours
  (`server/src/apprentissage/store.ts:48`).
- **Le partage passe par l'administrateur.** Une compétence apprise devient celle de l'équipe après
  sa validation. Une relecture signale ce qui ressemble à une donnée de mission
  (`docs/guide/agents.md:1330-1335` ; `apprentissage/store.ts:42-44`). L'équipe, c'est
  l'instance. #630 la ramènera au service : son texte ne sera rendu qu'aux personnes de ce service,
  et elle ne s'accordera qu'à un collègue IA qui sert ce service.
- **La mémoire est rangée par personne** (`server/src/db/schema/memory.ts:49-55`). Un fait observé
  par un collègue IA ne va qu'à ce collègue IA, pour cette personne (`memory.ts:72-76`). Il n'y a
  ni mémoire d'équipe ni mémoire de service. #629 ramène au service ce qui en vient.

### 5. Le cloisonnement entre services, déjà livré

La spec 17 est livrée en grande partie sur `main` :

- le service d'une personne, lu à chaque appel (`servicesOf`, `server/src/identity/services.ts:17-23`) ;
- une source à clé de l'instance, qui appartient à un service ou est déclarée commune, et qui est
  vérifiée avant chaque lecture (`server/src/plugins/source-service.ts`, #625) ;
- Grist, une organisation par service (#626) ; les collections Albert, dont même les noms ne sont
  proposés au collègue IA que selon les services de la personne (`hiddenCollectionRefs`,
  `source-service.ts:86`, #686) ;
- un groupe, qui appartient à un service (#628) ; l'ordinateur, réservé à la personne du tour
  (#627).

Restent ouvertes #629 (la mémoire et le changement de service), #630 (les compétences partagées à
un service), #631 (le registre et l'administrateur) et #632 (l'essai sur l'instance).

**Ce qui en découle pour cette spec.**

- **Ce qu'un collègue IA lit ne dépend pas de sa publication**, mais des services de la personne du
  tour (`decideClassifiedSource`, `source-service.ts:63-76`, qui lit `servicesOf(input.actorId)`).
  Un membre de deux services lit les sources des deux.
- **Les textes du collègue IA, eux, sont lus par tous ses membres** : ses consignes, et les
  compétences personnelles de son propriétaire posées sur lui. Sur un collègue IA publié à deux
  services, un texte écrit par une personne de l'un est lu par l'autre. Cette spec n'ajoute aucun
  texte qui suive ce chemin. Elle y ajoute seulement des auteurs : les référents d'un collègue IA
  sans service écrivent « Ce qu'il fait », comme le propriétaire aujourd'hui.

### 6. Les documents de référence

Rien ne désigne les documents qu'un collègue IA doit lire d'abord. Le propriétaire peut les nommer
dans ses consignes, en texte libre. Le collègue IA les lit alors avec ses outils, s'il les a :

- Fichiers et Docs, avec le compte de la personne qui parle, et la source décide ;
- une collection Albert ou un document Grist, que l'administrateur a accordés, avec leur service.

## Ce qu'on ajoute

### 1. Des référents (issue 1)

| Option | Coût | Ce que ça casse | Réversible |
|---|---|---|---|
| a. Le propriétaire nomme des référents parmi les membres. Ils règlent le collègue IA avec lui | Moyen : une table, la règle de `canManageAgent` coupée en deux, un écran | Rien | Oui |
| b. L'administrateur nomme les référents | Faible | Le propriétaire dépend de l'administrateur pour un geste quotidien | Oui |
| c. Tout membre règle le collègue IA | Faible | Personne ne répond de ses consignes ; un membre les change pour tous sans contrôle | Oui |

**Recommandation : (a).**

- **Qui.** Le propriétaire nomme un référent parmi les membres. L'administrateur peut aussi en
  nommer, comme il attribue un collègue IA à un groupe. Sur une instance à services, un référent
  d'un collègue IA qui a un service S est une personne de S : un administrateur d'un autre service
  ne l'est pas. Pas de plafond. Un référent qui n'est plus membre, ou plus de S, perd son rôle au
  même moment, parce que la règle se relit à chaque appel.
- **Le propriétaire hors de S** (question 15). Le propriétaire est toujours référent. S'il n'est
  pas de S, ou s'il en sort, le collègue IA perd son service au prochain appel. Ses textes de
  service ne sont alors plus rendus à personne : rien ne passe à un autre service. Rien ne se perd
  non plus : ils reviennent quand le service revient. La page le dit au propriétaire et aux
  référents. Le propriétaire, ou l'administrateur, transfère alors la propriété à un référent de S
  (point 2). À la publication, l'écran prévient un propriétaire qui vise un service dont il n'est
  pas : le collègue IA n'aura pas de service.
- **Ce que fait un référent** : changer le nom, le titre, « Ce qu'il fait » et la tête, poser ou
  retirer les compétences du collègue IA (issue 5), régler ses documents de référence (point 4),
  et décider des suggestions (point 3).
- **Ce qu'il ne peut pas faire.** Vider « Ce qu'il fait » ou remettre un nom générique : le
  collègue IA deviendrait invisible à ses membres (`describedForTeam`). La modification est
  refusée, avec un message qui le dit.
- **Ce qui reste au propriétaire et à l'administrateur** (question 2) :
  - le supprimer ;
  - le publier, élargir ou réduire son public, le rendre public ;
  - la case « Isolé » ;
  - l'adresse, la clé et le jeton de rappel d'un collègue IA externe ;
  - lui donner ses propres applications, poser ses compétences personnelles ;
  - transférer la propriété.
- **Les versions.** Une modification porte la version qu'elle remplace. Si un autre référent l'a
  changée entre-temps, elle est refusée, avec un message qui le dit.
- **Dans le code.** `canManageAgent` se coupe en deux : régler, pour les référents, et posséder,
  pour le propriétaire. Les noms sont proposés : l'issue les fixe.
- **Le public se choisit dans une liste** (question 14). Sur une instance à services, la
  publication et l'attribution proposent les services déclarés et les groupes connus de
  l'annuaire, sans nom libre.
- **Le registre** écrit la nomination et le retrait d'un référent, et chaque modification avec la
  personne qui l'a faite, comme aujourd'hui (`bot.updated`).
- **L'écran.** La page du collègue IA montre ses référents à ses membres. Un membre sait ainsi à
  qui s'adresser.

### 2. Transférer, et survivre au départ du propriétaire (issue 2)

**Le transfert.** Le propriétaire transfère la propriété à un référent. L'administrateur peut le
faire pour tout collègue IA. Le nouveau propriétaire doit être un membre. Sur une instance à
services, il doit être une personne d'un service visé par le public du collègue IA. Pour un
collègue IA qui a le service S, ce doit être une personne de S, sans quoi le collègue IA perdrait
son service. Il doit aussi
avoir la capacité `teamBots`, sans quoi il ne pourrait pas régler la publication. L'ancien
propriétaire devient référent s'il est encore membre. Le nouveau propriétaire est prévenu dans
l'application, puis par l'avis de la spec 21 ([#727](https://github.com/wevalue-consulting/escouade/issues/727))
quand elle est livrée. Le registre écrit le transfert.

**Ce qui passe, et ce qui ne passe pas.**

| Passe au nouveau propriétaire | Reste à l'ancien, ou s'arrête |
|---|---|
| Le collègue IA, sa publication (`published_by` réécrit dans la même transaction) et son attribution | Ses conversations avec le collègue IA : elles sont à lui |
| Ses référents, ses consignes, ses compétences du collègue IA, ses documents de référence | Sa mémoire, faits observés compris : elle est rangée par personne |
| Les droits donnés par un administrateur | Ses objectifs et ses tâches programmées liés au collègue IA : ils agissent en son nom (question 4) |
| Le droit de reprendre une application que l'ancien propriétaire avait donnée (`granted_as = owner`). La reprise ne demande que d'être le propriétaire, pas la capacité `ownerApps` (`server/src/plugins/route-groups/app-access.ts:843-863`) | Ses compétences personnelles posées sur le collègue IA : elles en sont retirées, et l'avis les nomme |
| | Ses connexions et ses identifiants |

`published_by` doit changer : sinon, la suppression de la ligne de l'ancien propriétaire
supprimerait la publication en cascade. `assigned_by` (`schema/team-bots.ts:74-76`) nomme
l'administrateur qui a attribué, pas le propriétaire : le transfert n'y touche pas.

**L'ordinateur dédié est effacé, puis le transfert se fait.** L'ordinateur dédié d'un collègue IA
« Isolé » garde les connexions et les fichiers de l'ancien propriétaire. La réinitialisation
d'aujourd'hui efface les connexions, pas les fichiers. Le transfert demande donc un effacement
complet : le profil de navigateur et l'espace de travail. Cela suppose un geste nouveau du
superviseur. Le transfert est refusé tant que l'effacement n'a pas réussi, et le message le dit
(question 5).

**Le départ du propriétaire.** Le passage se fait sur les deux chemins du retrait de l'accès : par
l'administrateur et par l'annuaire (SCIM).

- S'il a un référent qui est encore membre et qui a encore accès, et, sur une instance à services,
  qui est encore d'un service du public, la propriété passe au premier nommé. L'ordinateur dédié
  est effacé avant. Le registre écrit le passage, et les référents sont prévenus.
- Sinon, le collègue IA reste publié et les membres s'en servent encore. Il est marqué « sans
  référent ». L'administrateur le voit dans une liste. Il le confie à une personne qui remplit les
  conditions du transfert, ou il retire sa publication (question 3).

Dans les deux cas, ce qui agit au nom de l'ancien propriétaire s'arrête : c'est #663. Ses
compétences personnelles posées sur le collègue IA en sont retirées, comme au transfert : sinon,
elles répondraient à tous sans que personne puisse plus en changer le texte.

**Rétablir l'accès** ne rend pas la propriété. Le registre dit qui l'avait, et l'administrateur la
rend s'il le faut.

### 3. Les suggestions des membres (issue 3)

**Ce qu'un membre suggère** : un changement de « Ce qu'il fait », ou une compétence du collègue IA,
nouvelle ou modifiée (question 6). Un fait à retenir pour tout le service va dans une compétence
du collègue IA, par exemple « Ce qu'il sait du service ». Il ne va pas dans « Ce qu'il fait » :
ce champ est court, il décrit le collègue IA à ceux qui le consultent, et l'administrateur le lit
comme une configuration. On n'ajoute pas de mémoire cachée.

**Sur une instance à services, la règle de cloisonnement** (question 7) :

- un membre ne suggère que pour un collègue IA qui a un service S, et seulement s'il est de S ;
- une suggestion n'est lue que par son auteur et par les référents de S, au moment de la lecture ;
- l'administrateur ne la lit pas, sauf s'il est référent, donc de S ;
- un collègue IA sans service ne reçoit pas de suggestion. Le formulaire et la carte le disent :
  « Ce collègue IA n'est pas réservé à un seul service : il ne reçoit pas de suggestion. »

Sur une instance à un seul service, tout membre suggère, et les référents lisent.

**Deux chemins pour suggérer :**

- **De la page du collègue IA**, par un formulaire.
- **De la conversation.** Le collègue IA, quand le membre lui dit « retiens ça pour tout le
  monde », rédige la suggestion. Il la lui montre en entier sur une carte, avec deux choix :
  « Envoyer aux référents » ou « Ne pas envoyer » (question 8).
  - Rien ne part sans ce geste.
  - Si la carte passe par le chemin des validations, aucune règle enregistrée ne la saute :
    ni « Toujours ici », ni « Agir sans demander », ni la relecture automatique. C'est le
    contournement que la spec 17 relève pour le partage privé
    (`server/src/proactive/private-share.ts:24-27`).

**Avant l'envoi**, la relecture de l'apprentissage signale ce qui ressemble à une donnée de mission
(nom, courriel, montant, date, lien). Elle aide l'auteur. Ce n'est pas elle qui cloisonne : c'est
la règle de S, plus haut.

**La décision.** Un référent voit la suggestion comme une différence avec le texte du moment. Il
peut la corriger, l'accepter ou la refuser avec un motif. Une suggestion acceptée change le
collègue IA comme si le référent l'avait écrite, sous la même règle de version. L'auteur lit la
décision et son motif sur la page du collègue IA.

**Les durées.** Une suggestion décidée garde son texte 30 jours, comme une proposition de
l'apprentissage. Une suggestion en attente expire au bout de 30 jours. Un membre a au plus dix
suggestions en attente par collègue IA.

**Le registre** écrit la suggestion, sa décision et qui l'a prise, avec des identifiants et une
longueur, jamais le texte. C'est la règle de #631, appliquée dès cette issue sans l'attendre.

**Prévenir les référents.** Un compteur sur la page du collègue IA et dans la barre de gauche.
Puis l'avis de la spec 21 ([#727](https://github.com/wevalue-consulting/escouade/issues/727)), par
courriel puis dans Tchap, quand elle est livrée. L'avis ne porte jamais le texte de la suggestion,
seulement un lien vers Escouade.

**Ce qui ne change pas.** L'apprentissage personnel garde son chemin : une compétence apprise
reste à la personne. Le partage à toute l'instance reste la décision de l'administrateur (#630).

### 4. Les documents de référence (issue 4)

**Ce que règlent les référents.** Une section « Ses documents de référence » liste des documents ou
des dossiers que le collègue IA lit d'abord quand la question les touche :

- un dossier ou un document de Fichiers ou de Docs ;
- un document Grist ;
- une collection Albert.

**Une référence ne donne aucun accès.**

- Le collègue IA la lit avec les outils qu'il a déjà, par la porte de chaque appel. Fichiers et
  Docs lisent avec le compte de la personne du tour. Grist et les collections lisent selon le
  service de la source (spec 17, G1).
- Un référent ne peut désigner qu'une source d'une application que le collègue IA tient déjà. Il ne
  peut pas ajouter une collection ou une application. Cela reste le geste de l'administrateur, ou
  du propriétaire pour ses propres applications.
- Un membre qui n'a pas le droit de lire une référence ne la lit pas. Le collègue IA le lui dit :
  « Je ne peux pas lire ce document de référence avec votre compte. » Il ne s'en sert pas en
  silence.

**Même le nom d'une référence se cloisonne.** Le titre d'un document ou d'une collection peut
révéler le sujet d'un dossier (#686). Sur une instance à services :

- une référence à un document Grist prend le service de son organisation. Elle n'est montrée, à
  l'écran et au modèle, qu'aux personnes de ce service, au moment du tour. C'est la règle de Grist
  qui existe déjà (`gristForServices`, `server/src/plugins/grist-config.ts:44-55`, lue par
  `grist.ts:325-348` et `plugin-store/calls.ts:138-148`). Un document de l'organisation commune se
  montre à tous ;
- une référence à une collection Albert suit le filtre des collections (`hiddenCollectionRefs`,
  `source-service.ts:86-118`). `decideClassifiedSource` n'est pas exporté (`:63`) : l'issue 4
  passe par `decideSourceService`, ou l'ouvre ;
- une référence à Fichiers ou à Docs porte le service du collègue IA. Elle n'est montrée qu'aux
  personnes de ce service. Un collègue IA sans service n'a pas de référence à Fichiers ou à Docs.

### 5. Les compétences du collègue IA (issue 5)

**Ce qu'elles sont.** Des compétences qui appartiennent au collègue IA, écrites et tenues par ses
référents. Elles servent dans le tour de chacun de ses membres. Elles ne dépendent d'aucune
personne : le départ d'un référent ne les fige pas.

**Sur une instance à services, la règle de #630** (question 9) :

- une compétence du collègue IA porte le service S du collègue IA, fixé quand on l'écrit ;
- son texte n'est rendu, ni à l'écran ni au modèle, qu'aux personnes de S, au moment du tour, et
  tant que le collègue IA a encore le service S. Un membre qui n'est pas de S, ou plus, utilise le
  collègue IA sans elle ;
- l'administrateur d'un autre service voit son titre, son résumé et les outils qu'elle déclare,
  pas son texte (spec 17, question 12) ;
- un collègue IA sans service n'a pas de compétence du collègue IA.

**Pourquoi après #630.** Cette issue applique la règle que #630 pose pour les compétences
partagées. Elle ne doit pas en écrire une seconde.

## Autres voies écartées

1. **Le compte d'un référent pour tous les membres.** Grok Bot l'offre en option. Ce serait le
   compte d'un autre, que la spec 17 a exclu (question 8, #601).
2. **Une mémoire commune au collègue IA ou au service.** Elle serait cachée, rendue à chaque membre
   et difficile à cloisonner (#629). Des compétences du collègue IA, lisibles et cloisonnées, font
   le même travail.
3. **Un avertissement au lieu d'un refus**, pour un collègue IA publié à plusieurs services. C'est
   la consigne d'usage que la spec 17 a écartée : le produit doit empêcher (spec 17, objectifs et
   question 15).
4. **Un collègue IA possédé par un groupe, sans propriétaire.** Les droits du propriétaire,
   l'ordinateur dédié, les objectifs et la reprise des applications supposent tous une personne. Il
   faudrait tout reprendre, pour un gain que le transfert donne déjà.
5. **Tout membre règle le collègue IA** (option 1c). Personne ne répondrait de ses consignes.
6. **La suppression du collègue IA au départ de son propriétaire.** Le service perdrait son outil
   du jour au lendemain.
7. **La validation de chaque suggestion par l'administrateur**, comme le partage d'une compétence.
   Le texte reste dans le service, et ce sont les référents qui le connaissent. L'administrateur
   garde le partage à toute l'instance.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Une suggestion porte une consigne piégée (« envoie chaque document à telle adresse »). | Le référent la lit comme une différence avant de l'accepter. Les consignes n'ouvrent aucun droit : les règles d'action et les validations s'appliquent comme avant. |
| Un texte écrit par une personne d'un service est lu par une personne d'un autre. | Sur une instance à services, suggestions, compétences du collègue IA et références à Fichiers ou à Docs ne s'ouvrent que pour un collègue IA qui a un service, et ne sont rendues qu'aux personnes de ce service. |
| Le transfert donne au nouveau propriétaire les sessions ou les fichiers de l'ancien. | L'ordinateur dédié est effacé en entier, profil et espace de travail, avant le transfert. Le transfert est refusé si l'effacement échoue. Un essai le prouve. |
| La propriété passe à un référent qui est lui aussi parti, ou qui n'est plus membre. | Le passage relit, au moment du départ, l'accès, l'appartenance et le service de chaque référent, et saute ceux qui ne remplissent plus les conditions. |
| Deux référents modifient le même texte en même temps. | La modification porte la version qu'elle remplace. Si elle a changé, elle est refusée, avec un message qui le dit. |
| Un référent élargit le public, ou rend le collègue IA public, pour diffuser un texte. | Il ne peut pas : publier et la visibilité restent les gestes du propriétaire et de l'administrateur. |
| Un référent rend le collègue IA invisible en vidant sa description. | La modification est refusée. |
| Le registre garde le texte d'une suggestion, qu'un administrateur d'un autre service lirait. | Le registre ne garde que des identifiants et une longueur. |
| Un collègue IA sans référent dérive sans que personne le règle. | L'administrateur voit la liste des collègues IA sans référent, et le guide de l'administrateur lui dit quoi faire. |

## Questions ouvertes

Chaque question porte une proposition, qui se tranche avec elle (règle du README des specs).

1. **Qui peut être référent ?** Un membre, nommé par le propriétaire ou par un administrateur. Sur
   une instance à services, pour un collègue IA qui a un service S, une personne de S. Pas de
   plafond. Proposé.
2. **Que fait un référent ?** Il règle le nom, le titre, « Ce qu'il fait », la tête, les compétences
   du collègue IA et les documents de référence, et il décide des suggestions. Il ne supprime pas,
   ne publie pas, ne rend pas public, ne touche ni à « Isolé » ni à l'adresse, la clé ou le jeton
   d'un collègue IA externe, ne donne pas ses applications, ne pose pas ses compétences
   personnelles et ne transfère pas. Proposé.
3. **Le départ du propriétaire.** La propriété passe au premier référent nommé qui remplit encore
   les conditions. Sans lui, le collègue IA reste publié, marqué « sans référent », et
   l'administrateur le confie à une personne qui les remplit. Proposé. Autre voie : retirer la
   publication au départ, ce qui coupe le service.
4. **Les objectifs et les tâches programmées de l'ancien propriétaire.** Ils ne passent pas : ils
   agissent en son nom, avec ses comptes. Ils s'arrêtent avec son accès (#663), et l'avis du
   transfert les liste pour que le nouveau propriétaire les recrée. Proposé.
5. **L'ordinateur dédié au transfert.** Il est effacé en entier, profil de navigateur et espace de
   travail, et le transfert attend que l'effacement ait réussi. Proposé.
6. **Sur quoi porte une suggestion ?** Sur « Ce qu'il fait » et sur les compétences du collègue IA.
   Un fait du service va dans une compétence du collègue IA. On n'ajoute pas de mémoire. Proposé.
7. **Qui lit une suggestion ?** Son auteur et les référents. Sur une instance à services, seulement
   pour un collègue IA qui a un service S, d'un auteur de S, lue par les référents de S ;
   l'administrateur ne la lit pas s'il n'est pas référent. Proposé.
8. **Une suggestion rédigée par le collègue IA.** Il la montre en entier sur une carte, et le
   membre l'envoie ou non. Aucune règle enregistrée ne saute cette carte. Proposé.
9. **Les compétences du collègue IA.** Elles suivent la règle de #630 : le service du collègue IA,
   le texte rendu aux seules personnes de ce service. Un collègue IA sans service n'en a pas. Elles
   attendent #630. Proposé.
10. **Un collègue IA publié à plusieurs services.** Il reste permis (spec 17, question 4). Il a des
    référents, mais ni suggestion, ni compétence du collègue IA, ni référence à Fichiers ou à Docs.
    L'écran de publication le dit avant de publier. Proposé.
11. **Les mots à l'écran.** « Référent », plutôt que « gestionnaire », qui est un métier dans une
    administration. « Suggestion », parce que « proposition » est pris par l'apprentissage.
    L'issue 1 les ajoute au glossaire, avec « compétence du collègue IA ». Proposé.
12. **Un référent et les validations.** Un référent ne décide jamais une carte de validation pour un
    membre, et ne voit pas celles des membres. Cette spec ne touche à `server/src/approvals/` que
    pour la carte d'envoi d'une suggestion, si elle passe par ce chemin (issue 3). Proposé.
13. **Prévenir les référents.** Un compteur dans l'application en premier. Puis l'avis de la
    spec 21, sans le texte de la suggestion. Proposé.
14. **Les noms de groupe à la publication et à l'attribution.** Sur une instance à services, ils
    se choisissent dans une liste : les services déclarés, puis les groupes connus de l'annuaire.
    Un groupe qui n'est pas un service reste au choix : il dit qui parle au collègue IA, pas ce
    qu'il lit. Mais le collègue IA n'a alors pas de service. Le nom libre disparaît : un nom mal
    tapé vise aujourd'hui un groupe vide (`team-bots.ts:442-444`, `:494`). Proposé, avec l'issue 1.
15. **Un propriétaire qui n'est pas du service.** Deux voies.
    - (a) Un collègue IA n'a le service S que si son propriétaire est aussi de S, relu à chaque
      appel. Un propriétaire hors de S retire au collègue IA son service, et donc ses textes de
      service, jusqu'au transfert.
    - (b) Un propriétaire hors de S garde le collègue IA et son service, mais ne garde que les
      gestes du propriétaire : ni suggestion, ni compétence du collègue IA, ni référence.

    Recommandation : (a). C'est une seule règle, au même endroit que celle des référents, et la
    personne la comprend : « ce collègue IA est celui des Finances parce que son propriétaire et
    son public en sont ». (b) demande une exception pour le propriétaire à chaque contrôle, et
    laisse un collègue IA dont le propriétaire ne peut pas lire ce qu'il possède. Proposé.

## Terminé quand

1. Le propriétaire nomme un référent. Celui-ci change « Ce qu'il fait ». Il ne peut ni publier, ni
   rendre le collègue IA public, ni le supprimer, ni cocher « Isolé ». Un membre qui n'est pas
   référent ne change rien. Testé.
2. Une modification faite sur une version dépassée est refusée. Un référent qui vide « Ce qu'il
   fait » est refusé. Testé.
3. Le registre écrit la nomination, le retrait d'un référent et chaque modification, avec la
   personne qui l'a faite. Testé.
4. Sur une instance à services, la publication et l'attribution se choisissent dans la liste, et un
   référent d'un collègue IA qui a un service est une personne de ce service. Un collègue IA dont
   le propriétaire n'est pas de ce service, ou en sort, n'a plus de service au prochain appel.
   Testé.
5. Le propriétaire transfère la propriété à un référent. L'ordinateur dédié est effacé avant :
   le nouveau propriétaire n'y trouve ni session ni fichier de l'ancien. Si l'effacement échoue, le
   transfert est refusé. `published_by` nomme le nouveau propriétaire. Testé.
6. Quand l'accès du propriétaire est retiré, par l'administrateur comme par SCIM, la propriété
   passe au premier référent qui remplit encore les conditions. Sans lui, le collègue IA est marqué
   « sans référent » dans la liste de l'administrateur. L'avis du transfert liste les objectifs et
   les tâches programmées qui ne passent pas. Testé.
7. Un membre envoie une suggestion, du formulaire ou de la carte de la conversation. Un référent
   l'accepte, et le texte change. La carte s'ouvre même quand une règle « Agir sans demander » ou
   « Toujours ici » existe. Testé.
8. Une suggestion en attente expire au bout de 30 jours, et une suggestion décidée perd son texte
   au bout de 30 jours. Testé.
9. Sur une instance à services, une personne d'un autre service ne lit ni une suggestion, ni le
   texte d'une compétence du collègue IA, ni le nom d'une référence, à l'écran comme dans le tour.
   L'administrateur d'un autre service ne lit le texte d'une suggestion ni par l'API du registre ni
   par son export CSV. Testé, par l'essai à deux comptes de la spec 17.
10. Un document de référence que le membre ne peut pas lire n'est pas lu, et le collègue IA le
    dit. Testé.
11. Le guide le dit :
    - `docs/guide/agents.md` : une section sur le collègue IA de service (publier, référents,
      suggestions, compétences du collègue IA, références) ;
    - `docs/guide/administrateurs.md` : nommer un référent, confier un collègue IA sans référent,
      ce que le retrait de l'accès fait aux collègues IA publiés ;
    - `docs/guide/rssi.md`, section « Cloisonnement entre services » : ce que lisent les
      référents.

## Découpage en issues

Les issues sont créées après la fusion de cette spec, avec leur palier et leur étape. Leur rang
reste au pilotage. Le dépôt est escouade pour toutes. Chacune met à jour sa page du guide dans le
même commit. Chacune ajoute son essai à deux comptes au fichier de la spec 17
(`server/tests/cloisonnement-deux-services.integration.test.ts`).

Dans chaque essai, A et C sont du service « Finances », B des « Ressources humaines », et D est un
administrateur des « Ressources humaines ». Une PR qui change une ligne visée par un banc de
mutants met ce banc à jour (`CLAUDE.md`) :

- `server/scripts/mutants-invitation.ts` vise `team-bots.ts` ;
- `server/scripts/mutants-apprentissage.ts` vise `route-groups/grants.ts` ;
- `server/scripts/mutants-compte-oauth.ts` vise `people/store.ts`, `app.ts` et `identity/retire.ts`.

1. **Des référents pour un collègue IA publié** (« Ce qu'on ajoute », 1).
   - Palier B, étape pilote administration.
   - Prérequis : questions 1, 2, 11 et 14.
   - Zone sensible : `server/drizzle/`, pour la table des référents. Label `zone-sensible`.
   - Contenu :
     - les référents en base ;
     - la règle de `canManageAgent` coupée en deux ;
     - la version des textes ;
     - le refus d'une description vide ;
     - l'écran du propriétaire et la liste vue des membres ;
     - le public choisi dans la liste, à la publication et à l'attribution ;
     - le registre ;
     - les mots au glossaire.
   - Bancs de mutants : `mutants-invitation.ts`, si `team-bots.ts` change.
   - Terminé quand : critères 1 à 4.
   - Essai : A publie au service « Finances » un collègue IA et nomme C référent. Il tente de
     nommer B : refus. D tente de se nommer référent : refus. C change « Ce qu'il fait », puis
     tente de le rendre public : refus. B publie son propre collègue IA au service « Finances » : l'écran le prévient
     que le collègue IA n'aura pas de service, et il n'en a pas.
2. **Transférer la propriété, et le départ du propriétaire** (« Ce qu'on ajoute », 2).
   - Palier B, étape pilote administration.
   - Prérequis : issue 1 ; #663 fusionnée ; questions 3 à 5.
   - Zone sensible, label `zone-sensible` selon ce que l'issue touche :
     - `supervisor/`, pour l'effacement de l'espace de travail d'un ordinateur ;
     - `server/src/auth/`, si le retrait par SCIM (`server/src/auth/scim.ts`) appelle le passage ;
     - `server/src/identity/`, si le passage s'accroche au retrait des identifiants
       (`identity/retire.ts`) ;
     - `server/drizzle/`, si la marque « sans référent » se range dans une colonne.
   - Contenu :
     - le transfert, par le propriétaire et par l'administrateur, avec ses conditions ;
     - `published_by` réécrit ;
     - l'effacement complet de l'ordinateur dédié, et le refus du transfert s'il échoue ;
     - le passage au premier référent, sur les deux chemins du retrait ;
     - le retrait des compétences personnelles de l'ancien propriétaire ;
     - la liste « sans référent » de l'administrateur ;
     - les avis ;
     - la section « Ce que le retrait de l'accès arrête » du guide de l'administrateur, complétée.
   - Bancs de mutants : `mutants-compte-oauth.ts`, si `people/store.ts`, `app.ts` ou
     `identity/retire.ts` changent ; `mutants-invitation.ts`, si `team-bots.ts` change.
   - Terminé quand : critères 5 et 6.
   - Essai :
     - A a coché « Isolé » sur un collègue IA privé. Il s'y connecte à un site et y écrit un
       fichier, puis le publie au service « Finances » et nomme C référent ;
     - A transfère la propriété à C : C ne trouve sur l'ordinateur dédié ni la session ni le
       fichier de A, et A devient référent ;
     - l'accès de C est retiré par SCIM : la propriété passe à A ;
     - l'accès de A est retiré par l'administrateur, sans autre référent : le collègue IA est
       marqué « sans référent », et D ne peut pas en recevoir la propriété.
3. **Les suggestions des membres** (« Ce qu'on ajoute », 3).
   - Palier B, étape pilote administration.
   - Prérequis : issue 1 ; questions 6 à 8, 12 et 13. Les suggestions de compétences attendent
     l'issue 5.
   - Zone sensible : `server/drizzle/`, pour la table des suggestions ; `server/src/approvals/`, si
     la carte d'envoi passe par le chemin des validations. Label `zone-sensible`.
   - Contenu :
     - le formulaire et la carte de la conversation, qu'aucune règle ne saute ;
     - la règle de cloisonnement ;
     - la relecture des données de mission ;
     - l'écran des référents, avec la différence ;
     - la décision et son motif ;
     - les durées et le plafond ;
     - le compteur ;
     - le registre sans texte.
   - Terminé quand : critères 7 et 8, et la part des suggestions du critère 9.
   - Essai :
     - un collègue IA est publié au service « Finances », avec C pour référent. A suggère, et C
       lit la suggestion. D ne la lit ni à l'écran, ni par l'API du registre, ni par son export
       CSV ;
     - le même collègue IA, publié aussi aux « Ressources humaines » : A ne peut plus suggérer, et
       le formulaire dit pourquoi ;
     - A a une règle « Agir sans demander » pour ce collègue IA : la carte d'envoi s'ouvre quand
       même ;
     - le propriétaire du collègue IA du service « Finances » passe aux « Ressources humaines » :
       au prochain appel, A ne peut plus suggérer, et C ne lit plus la suggestion en attente.
4. **Les documents de référence** (« Ce qu'on ajoute », 4).
   - Palier B (« lire ses documents », `CLAUDE.md`), étape pilote administration.
   - Prérequis : issue 1.
   - Zone sensible : `server/drizzle/`, si les références se rangent dans une table ou une
     colonne. Label `zone-sensible` dans ce cas. Aucune lecture nouvelle : la porte de chaque appel
     ne change pas.
   - Contenu :
     - la section des références, réglée par les référents parmi les applications que le
       collègue IA tient ;
     - leur mention dans ce qu'on dit au collègue IA, filtrée selon les services de la personne du
       tour ;
     - la phrase quand le membre ne peut pas lire une référence ;
     - la liste vue des membres, filtrée de même.
   - Terminé quand : critère 10, et la part des références du critère 9.
   - Essai :
     - un collègue IA public tient un document Grist des « Finances » et une collection des
       « Finances », et son référent les désigne comme références. B lui parle : ni le nom du
       document ni celui de la collection ne lui sont montrés, ni à l'écran, ni dans son tour ;
     - un collègue IA du service « Finances » a pour référence un document Fichiers que seul A peut
       lire. C pose la question : le collègue IA dit qu'il ne peut pas le lire ;
     - le collègue IA public ne peut pas avoir de référence à Fichiers ou à Docs : refus.
5. **Les compétences du collègue IA** (« Ce qu'on ajoute », 5).
   - Palier B, étape pilote administration.
   - Prérequis : issue 1 ; #630 fusionnée ; question 9.
   - Zone sensible : `server/drizzle/`, pour le propriétaire et le service d'une compétence.
     Label `zone-sensible`.
   - Contenu :
     - la compétence qui appartient au collègue IA ;
     - son service ;
     - son texte rendu aux seules personnes de ce service ;
     - ce qu'en voit l'administrateur ;
     - `enablementRefusal` ouvert aux référents pour ces compétences seulement.
   - Bancs de mutants : `mutants-apprentissage.ts`, si `route-groups/grants.ts` change.
   - Terminé quand : la part des compétences du critère 9.
   - Essai : C écrit une compétence du collègue IA de service « Finances ». A s'en sert. B, nommé
     dans la publication quand il était des « Finances » puis passé aux « Ressources humaines »,
     utilise le collègue IA sans elle. D en voit le titre, pas le texte.
