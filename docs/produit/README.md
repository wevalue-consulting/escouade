<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spécifications produit

Ce qu'on veut construire, avant de le découper en issues. Une spec dit pourquoi, ce qui existe déjà
dans le code, ce qu'on ajoute, les autres voies qu'on a écartées, les risques, ce qui reste ouvert et
quand c'est terminé. Les issues du [Project](https://github.com/orgs/wevalue-consulting/projects/2)
renvoient à leur spec ; l'ordre de travail reste celui du Project.

| Spec | Titre | Étape | Lot |
|---|---|---|---|
| [01](01-equipe-de-collegues.md) | Une équipe de collègues IA : un chef d'équipe consulte des spécialistes | v1 | hors lot |
| [02](02-catalogue.md) | Catalogue de collègues IA préconfigurés | pilote administration | briques publiques |
| [03](03-premiere-connexion.md) | La première connexion | v1 | hors lot |
| [04](04-bac-a-sable.md) | Un bac à sable public | v1 | hors lot |
| [05](05-briques-publiques.md) | Grist et Docs, briques de La Suite numérique | v1 (Grist), pilote administration (Docs) | briques publiques |
| [06](06-evaluation-modeles.md) | Évaluer les modèles sur nos cas d'usage | pilote administration | hors lot |
| [07](07-visuels.md) | Les visages des collègues IA | v1 (béret, états), pilote administration (dépôt d'un avatar) | hors lot |

Prérequis communs :

- le compteur de jetons par exécution, [#69](https://github.com/wevalue-consulting/escouade/issues/69),
  pour les plafonds du bac à sable public (spec 04), l'évaluation (spec 06) et, plus tard, le coût
  par chaîne (spec 01). Il doit donc être à l'étape v1 du Project. Il place aujourd'hui son contrôle
  dans `server/src/agents/turn-admission.ts`, par où un tour lancé depuis le navigateur ne passe
  pas : il doit contrôler aux deux portes d'admission (spec 01, point 5). Un contrôle à chaque pas,
  plutôt qu'avant le tour suivant, est à proposer à Félix dans #69 (spec 04, point 5) ;
- le format du paquet étendu au chef d'équipe et à ses droits `bot` (spec 01, issue 1), pour les
  specs 01, 02, 03 et 04.

Les specs à l'étape v1 viennent après le point 5 de [`docs/v1.md`](../v1.md) (instance WeValue
installée), dans l'ordre du Project. Elles ajoutent une quinzaine d'issues à la v1, sur trois dépôts, plus #69.
`docs/v1.md` ne les liste pas encore : un mainteneur le met à jour, ou passe certaines au pilote,
avant que les issues v1 soient créées. Chaque découpage donne les prérequis de chaque issue et le
dépôt où elle vit.

## Historique

Félix et Yacine maintiennent Escouade chez WeValue Consulting. Elephant-Goldfish est une méthode de
relecture publiée par Google : des relecteurs neufs, chacun avec un angle (vue d'ensemble,
compréhension, conception, structure, style), relisent le document sans l'historique de son
écriture.

- 4 décembre 2026 : specs écrites et validées par Yacine.
- 4 décembre 2026 : revue Elephant-Goldfish et arbitrages de Félix,
  [#68](https://github.com/wevalue-consulting/escouade/issues/68). Les arbitrages remplacent la
  proposition d'origine quand ils diffèrent.
- 4 décembre 2026 : specs reprises selon #68, puis seconde revue Elephant-Goldfish des specs
  reprises, publiée sur la PR qui ferme #68. Deux points attendent un mainteneur : une correction
  contredit un arbitrage, le comportement au redémarrage d'une consultation (spec 01), à confirmer
  par Félix ; et l'envoi d'un avatar passe de la v1 au pilote (spec 07). Avant de créer les issues
  v1, `docs/v1.md` est à mettre à jour et #69 à corriger (« Prérequis communs »).

## Gabarit

Chaque spec suit les mêmes sections, dans cet ordre : Pourquoi ; Objectifs et non-objectifs ; Ce qui
existe déjà ; Ce qu'on ajoute ; Autres voies écartées ; Risques et mesures ; Questions ouvertes ;
Terminé quand ; Découpage en issues. Une section sans contenu le dit (« Aucune. »).

## Règles

- **Questions ouvertes.** Une question qui porte une proposition se tranche avec elle, sauf avis
  contraire d'un mainteneur dans l'issue concernée. Une question sans proposition se tranche dans
  l'issue avant de coder la partie qu'elle touche.
- **Terminé quand.** Chaque critère se vérifie par un test, une démonstration ou un document publié.
  Chaque fonction livrée met à jour sa page du guide (`docs/guide/`) dans le même commit (CLAUDE.md).
- **Zone sensible.** Le découpage marque une issue qui touchera une zone sensible de `CLAUDE.md` ; sa
  PR portera le label `zone-sensible`.
- **Niveau de détail.** Une spec dit quoi et pourquoi. Les noms de variables, de fonctions et de
  commandes sont donnés quand ils existent déjà dans le code ; les nouveaux se choisissent dans
  l'issue.

## Vocabulaire

Les mots de l'interface suivent le
[glossaire](../souverainete/glossaire-interface.md). Ceux-ci ont un sens précis dans les specs.

| Mot | Sens | Dans le code |
|---|---|---|
| Agent, la personne | La personne, agent public ou salarié, qui utilise Escouade. « La personne » est un synonyme, employé quand « agent » prête à confusion. Jamais un programme, sauf dans « sous-agent », « agent externe » et les noms du code (`agent`, `agent-computer`). | `user`, `person` |
| Agent externe | Un programme d'un autre éditeur, branché par adresse, auquel Escouade passe des demandes. | |
| Collègue IA | Un assistant configuré dans Escouade : rôle, consignes, outils, modèle. | `Bot`, `agent` |
| Chef d'équipe | Un collègue IA marqué comme tel, seul autorisé à consulter les collègues de son équipe (spec 01). | à créer |
| Spécialiste | Un collègue IA que consulte un chef d'équipe. | |
| Équipe | Les collègues IA qu'un chef d'équipe peut consulter, c'est-à-dire ses droits `bot`. | droits `bot` (`botsReachableFrom`) |
| Passage de relais | Un collègue IA en fait intervenir un autre, qui répond plus tard dans la conversation. | `message_bot`, `handoff` |
| Sous-agent | Une nouvelle exécution d'un collègue IA, lancée par lui pour une partie de son travail ; il attend sa réponse. | `run_subagent` |
| Consultation | Un appel de `run_subagent` qui lance l'exécution d'un autre collègue IA de l'équipe, au lieu d'une copie du demandeur (spec 01). | à créer |
| Fil | La trace, en lecture, de l'exécution d'un sous-agent ou d'une consultation. Ce n'est pas une conversation ; son libellé dans l'interface suivra le glossaire. | `thread` du sous-agent |
| Chaîne | Tout ce qu'une demande de l'agent déclenche : consultations, relais, actions, validations. | à créer (spec 01) ; sans rapport avec le `rootTaskId` de la télémétrie |
| Tour | Tout ce qu'un collègue IA fait pour répondre à un message, jusqu'à sa réponse. « Par réponse », dans le code, veut dire par tour. | `run`, `turn` |
| Pas | Un appel au modèle dans un tour, avec les outils qu'il demande ; un tour en compte plusieurs. | `step` |
| Validation | La réponse de l'agent à une carte de validation, avant une action. | `approval` |
| Écriture | Toute action qui crée, modifie, envoie ou supprime. Une lecture ne change rien. | `effect: "write"` (`classifyTool`) |
| Message de refus | Un message en français qui dit ce qui est refusé, pourquoi, et quoi faire. Jamais un code d'erreur seul. | `REFUSAL_MARKER` |
| Registre | Le journal d'audit de l'instance : qui a fait quoi, pour qui, quand. | `audit_events` |
| Règles d'action | Ce qu'un collègue IA fait sans demander, après validation, ou jamais. | `approvals`, `boundary rules` |
| Droit | Ce qu'un administrateur accorde à un collègue IA : une application, une compétence, un autre collègue. | `grant` |
| Application | Un service branché dans Administration > Applications, qui donne des outils. | `plugin`, `connector`, serveur MCP |
| Administration | « Administration > … » désigne le menu de l'administrateur dans l'interface ; « une administration », un organisme public client. | |
| Brique | Un service numérique de l'État qu'on branche comme application : Grist, Docs, plus tard Fichiers, Tchap, Visio. | |
| Compétence | Des consignes réutilisables, avec les outils qu'elles demandent. | `skill` |
| Brancher, connecter | Un administrateur branche une application sur l'instance ; une personne y connecte son propre compte. | |
| Paquet de l'instance | Le dossier YAML de collègues et de compétences que le serveur charge au démarrage. Le paquet par défaut, `examples/service-public`, sert quand le déploiement n'en nomme pas d'autre. | `tenant-package` |
| Jeton | Unité de texte que compte un fournisseur de modèles. À ne pas confondre avec un jeton d'accès, qui prouve l'identité d'une personne auprès d'une application. | `tokens`, `access_token` |
| Ordinateur du collègue IA | L'environnement isolé où un collègue IA lance un navigateur ou un shell. | `computer`, `agent-computer` |
| Bac à sable public | L'instance de démonstration ouverte aux visiteurs du site (spec 04). Le mode bac à sable est le réglage qui la restreint. Jamais « bac à sable » seul, pour ne pas confondre avec l'ordinateur du collègue IA. | à créer |
| Escouade | Ce fork. OpenBot est le projet d'origine (MIT). | `openbot` dans les noms |
| Instance WeValue | Le déploiement d'Escouade utilisé par les Valuers ([#19](https://github.com/wevalue-consulting/escouade/issues/19)), configuré dans le dépôt privé `escouade-wevalue`, qui porte aussi la configuration du bac à sable public. Son fournisseur de modèles se décide dans #19. | |
| Albert | Le service de modèles de l'État, opéré par la DINUM (direction interministérielle du numérique). | |
| La Suite numérique | Les outils collaboratifs de l'État : Docs, Fichiers, Tchap, Visio, Grist. | |
| ProConnect | Le fournisseur d'identité des agents publics. | `PROCONNECT_*` |
| Zone sensible | Une partie du code (authentification, validations, sortie réseau, migrations…) dont une PR attend une revue d'agent explicite, faite par une session qui n'a pas écrit le code. La liste est dans `CLAUDE.md`. | label `zone-sensible` |
| Valuer | Un consultant de WeValue Consulting, utilisateur de l'instance WeValue. | |
| Étape | La priorité dans le Project : v1 (instance WeValue, `docs/v1.md`), pilote administration (première administration cliente), plus tard. | champ Étape |
| Lot | Le chantier technique, d'après les « Lots suivants » de `docs/souverainete/plan-retrait-intelligence.md` ; « hors lot » sinon. Les numéros des lots diffèrent entre ce plan et le `README.md` du dépôt : on les nomme. Le catalogue (spec 02) est rangé en briques publiques parce que ses fiches travaillent dans ces briques. | champ Lot |
