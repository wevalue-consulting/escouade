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
  pour les specs 01, 04 et 06 ;
- le format du paquet étendu au chef d'équipe et à ses droits `bot` (spec 01, issue 1), pour les
  specs 01, 02 et 04.

Les specs à l'étape v1 viennent après le point 5 de [`docs/v1.md`](../v1.md) (instance WeValue
installée), dans l'ordre du Project.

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
  reprises, publiée sur la PR qui ferme #68. Une correction contredit un arbitrage : le comportement
  au redémarrage d'une consultation (spec 01), à confirmer par Félix.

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
- **Niveau de détail.** Une spec dit quoi et pourquoi. Les noms de variables, de fonctions et de
  commandes sont donnés quand ils existent déjà dans le code ; les nouveaux se choisissent dans
  l'issue.

## Vocabulaire

Les mots de l'interface suivent le
[glossaire](../souverainete/glossaire-interface.md). Ceux-ci ont un sens précis dans les specs.

| Mot | Sens | Dans le code |
|---|---|---|
| Agent | La personne, agent public ou salarié, qui utilise Escouade. Dans le texte, jamais un programme ; dans les noms du code (`agent`, `sous-agent`, `agent-computer`) et dans « agent externe », c'est un programme. | `user`, `person` |
| Collègue IA | Un assistant configuré dans Escouade : rôle, consignes, outils, modèle. | `Bot`, `agent` |
| Chef d'équipe | Un collègue IA marqué comme tel, seul autorisé à consulter les collègues de son équipe (spec 01). | à créer |
| Spécialiste | Un collègue IA que consulte un chef d'équipe. | |
| Équipe | Les collègues IA qu'un chef d'équipe peut consulter, c'est-à-dire ses droits `bot`. | droits `bot` (`botsReachableFrom`) |
| Passage de relais | Un collègue IA confie une demande à un autre, qui répond plus tard dans la conversation. | `message_bot`, `handoff` |
| Sous-agent | Un collègue IA confie une partie de son travail à une nouvelle exécution de lui-même et attend la réponse. | `run_subagent` |
| Consultation | Un sous-agent lancé vers un autre collègue IA de l'équipe (spec 01). | à créer |
| Chaîne | Tout ce qu'une demande de l'agent déclenche : consultations, relais, actions, validations. | à créer (spec 01) ; sans rapport avec le `rootTaskId` de la télémétrie |
| Tour | Tout ce qu'un collègue IA fait pour répondre à un message, jusqu'à sa réponse. « Par réponse », dans le code, veut dire par tour. | `run`, `turn` |
| Pas | Un appel au modèle dans un tour, avec les outils qu'il demande ; un tour en compte plusieurs. | `step` |
| Validation | La réponse de l'agent à une carte de validation, avant une action. | `approval` |
| Registre | Le journal d'audit de l'instance : qui a fait quoi, pour qui, quand. | `audit_events` |
| Règles d'action | Ce qu'un collègue IA fait sans demander, après validation, ou jamais. | `approvals`, `boundary rules` |
| Droit | Ce qu'un administrateur accorde à un collègue IA : une application, une compétence, un autre collègue. | `grant` |
| Application | Un service branché dans Administration > Applications, qui donne des outils. | `plugin`, `connector`, serveur MCP |
| Administration | « Administration > … » désigne le menu de l'administrateur dans l'interface ; « une administration », un organisme public client. | |
| Brique | Un service numérique de l'État qu'on branche comme application : Grist, Docs, plus tard Fichiers, Tchap, Visio. | |
| Compétence | Des consignes réutilisables, avec les outils qu'elles demandent. | `skill` |
| Ordinateur du collègue IA | L'environnement isolé où un collègue IA lance un navigateur ou un shell. | `computer`, `agent-computer` |
| Bac à sable public | L'instance de démonstration ouverte aux visiteurs du site (spec 04). À ne pas confondre avec l'ordinateur du collègue IA. | `OPENBOT_SANDBOX` (à créer) |
| Escouade | Ce fork. OpenBot est le projet d'origine (MIT). | `openbot` dans les noms |
| Instance WeValue | Le déploiement d'Escouade utilisé par les Valuers ([#19](https://github.com/wevalue-consulting/escouade/issues/19)), configuré dans le dépôt privé `escouade-wevalue`. Son fournisseur de modèles se décide dans #19. | |
| Albert | Le service de modèles de l'État, opéré par la DINUM (direction interministérielle du numérique). | |
| La Suite numérique | Les outils collaboratifs de l'État : Docs, Fichiers, Tchap, Visio, Grist. | |
| ProConnect | Le fournisseur d'identité des agents publics. | `PROCONNECT_*` |
| Zone sensible | Une partie du code (authentification, validations, sortie réseau, migrations…) dont une PR attend une revue d'agent explicite, faite par une session qui n'a pas écrit le code. La liste est dans `CLAUDE.md`. | label `zone-sensible` |
| Valuer | Un consultant de WeValue Consulting, utilisateur de l'instance WeValue. | |
| Étape | La priorité dans le Project : v1 (instance WeValue, `docs/v1.md`), pilote administration (première administration cliente), plus tard. | champ Étape |
| Lot | Le chantier technique, d'après les « Lots suivants » de `docs/souverainete/plan-retrait-intelligence.md` ; « hors lot » sinon. | champ Lot |
