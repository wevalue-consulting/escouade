<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Escouade (nom de code)

Fork souverain d'OpenBot v1.0.3 (MIT, CopilotKit) pour les agents publics.

Avant de prendre une issue, de la coder ou de relire une PR, lire :
- `docs/cap.md` : pour qui, la promesse, les besoins et les paris en cours. Il prime sur `docs/v1.md`. Il ne change que par une décision de `docs/decisions.md` (« Décisions », plus bas).
- la section « Travail en équipe » ci-dessous, et le Project « Escouade » : https://github.com/orgs/wevalue-consulting/projects/2.
- `docs/v1.md` : l'historique de la v1. Le rang de chaque issue, lui, vient de l'ordre du Project (voir « Le Project »).
- `docs/souverainete/brief-claude-code.md` : le détail des tâches techniques. Leur ordre est celui du Project, pas celui du brief.
- `FORK.md` : objectifs du fork.
- `docs/souverainete/plan-retrait-intelligence.md` : état, inventaire du couplage à CopilotKit Intelligence, lots suivants.

Règles du fork :
- Rien ne doit sortir du déploiement sans autorisation explicite : pas de télémétrie, pas de CDN public, pas d'appel à un service CopilotKit. `server/src/sovereign-defaults.ts` est importé en premier par le serveur ; ne pas le contourner.
- Fournisseurs par défaut : Albert (modèles, dictée) et ProConnect (identité). Profil : `.env.souverain.example`.
- Les nouveaux documents du fork sont en français.
- Licence : EUPL v1.2 pour Escouade (`LICENSE`, `LICENCE.md`). Un fichier écrit pour le fork commence par `SPDX-License-Identifier: EUPL-1.2` et `Copyright (c) 2026 WeValue Consulting`. Ne jamais retirer `LICENSES/MIT-OpenBot.txt` ni les mentions d'origine.
- Chaque fonction livrée met à jour sa page du guide (`docs/guide/`) dans le même commit.
- Chaque changement de comportement vient avec ses tests (`bun test` dans `server/`), et `bunx tsc --noEmit` passe dans `server/` et `app/`.
- Bancs de mutants (`server/scripts/mutants-*.ts`) : une PR qui change une ligne qu'un mutant cherche met le banc à jour dans la même PR (texte remis sur le code, mutant relancé, seul quand le banc prend un numéro ou un nom en argument, le banc entier sinon, avec `TEST_DATABASE_URL` pour une suite d'intégration, et tué) ; `server/tests/bancs-mutants-a-sec.test.ts` lance chaque banc au contrôle à sec (`BANC_A_SEC=1`) à chaque passage de la CI, et en local : `bun test server/tests/bancs-mutants-a-sec.test.ts`.
- Avant de toucher à l'interface web (HTML, CSS, JavaScript du navigateur, dans `app/`, `extension/` ou toute page servie), consulter Modern Web Guidance : le skill `modern-web-guidance`, ou `npx -y modern-web-guidance@1.0.3 search "<besoin>"` puis `retrieve <guide>` (`npx.cmd` sous Windows). La version est épinglée : on la monte par une PR, pas en la laissant suivre `latest`. Suivre le guide, ou dire dans la PR pourquoi on s'en écarte.
- Navigateurs pris en charge : Chrome et Edge 139 (pour la reconnaissance vocale sur l'appareil, `processLocally`), Firefox 121, Safari 17.4 au minimum. Une API plus récente se signale dans la PR et monte ce plancher par décision.

Conversations dans Postgres (`THREAD_STORE=postgres`, défaut). Interface en français (`t(fr, en)` de `app/src/lib/i18n`, glossaire `docs/souverainete/glossaire-interface.md`), thème des maquettes (`docs/maquettes/`). Prochaines tâches : les issues « À faire » du Project à l'horizon « Maintenant », ou au palier A, dans leur ordre (voir « Le Project »).

Tests d'intégration : `TEST_DATABASE_URL=postgres://openbot:openbot@127.0.0.1:5432/openbot_test bun test` dans `server/`, base migrée avec `DATABASE_URL=... bun scripts/migrate.ts` (pgvector requis).

## Travail en équipe

Félix, Yacine (mainteneur) et Clément (CI, sécurité) font travailler des agents dans ce dépôt en même temps, de plusieurs familles (Claude, ChatGPT). Personne ne relit le code : la CI et la revue d'agent sont les seuls garde-fous.

Chaque session travaille de son côté, sans attendre une autre : elle prend la première carte libre du Project, fait relire sa PR par un relecteur neuf, puis la fusionne elle-même par `bun scripts/equipe.ts fusionner <PR>` (« Fusionner »). La session de pilotage garde l'ordre du Project ; les décisions s'écrivent dans `docs/decisions.md` (« Décisions »). Toute session peut poser une version (« Versions »). Aucune ne fusionne les PR des autres.

**Ces règles valent autorisation permanente**, sauf consigne contraire de l'humain qui fait tourner la session. Une session qui les suit fait sans redemander : committer, pousser sa branche, ouvrir et commenter sa PR, la faire relire, la fusionner par le script, prendre et rendre une carte, poser un tag, et retirer ce que ces règles lui font retirer (son worktree et sa branche après la fusion, les fichiers de `changelog.d/` assemblés). Tout geste qu'elles ne nomment pas se demande, en particulier un secret, une autre suppression de données ou de ressources, ou un geste que seul un humain peut faire.

### Une issue, une branche, un worktree, une PR

- Tout travail part d'une issue du dépôt. S'il n'y en a pas, la créer et la ranger dans le Project avec son lot (commandes plus bas).
- Une issue assignée = une branche = un worktree = une PR. Aucun commit direct sur `main`.
- La branche poussée porte le numéro de l'issue : `<préfixe>/<numéro>-<sujet>`, par exemple `claude/13-verrou-postgres`. Depuis un worktree de l'app : `git push -u origin HEAD:claude/13-verrou-postgres`. Le préfixe dit la famille de l'agent qui écrit : `claude/` ou `chatgpt/`.
- Branches courtes : quelques jours au plus, rebasées sur `origin/main` avant la PR. Fusion en squash.
- L'entrée du `CHANGELOG` va dans `changelog.d/<issue>.md`, jamais dans `CHANGELOG.md` (format : `changelog.d/README.md`).

### Prendre une issue

Avant de coder. Deux sessions d'une même personne partagent son compte GitHub : l'assignation ne les distingue pas, le commentaire « Prise par » le fait.

```bash
N=13   # numéro de l'issue
gh issue view $N --json assignees,comments --jq '{assignees: [.assignees[].login], prises: [.comments[] | select(.body | startswith("Prise par")) | .body]}'
git ls-remote --heads origin "*/$N-*"   # doit être vide
gh issue edit $N --add-assignee @me
gh issue comment $N --body "Prise par la session <worktree>, branche <branche>."
ITEM=$(gh project item-add 2 --owner wevalue-consulting --url https://github.com/wevalue-consulting/escouade/issues/$N --format json --jq .id)
gh project item-edit --project-id PVT_kwDOD_eNUc4BufCC --id $ITEM --field-id PVTSSF_lADOD_eNUc4BufCCzhsjVNc --single-select-option-id 47fc9ee4   # En cours
gh issue view $N --json comments --jq '[.comments[] | select(.body | startswith("Prise par"))][0].body'
```

La dernière commande relit l'issue : le premier « Prise par » gagne. Si ce n'est pas le sien, ou si une branche `*/<N>-*` existait déjà, la session laisse l'issue et en prend une autre. Elle ne retire son assignation que si la session gagnante tourne sous un autre compte. Le « Prise par » nomme la session et sa famille, par exemple « Prise par la session equipe-678 (Claude), branche … ».

Pour ne pas se gêner :
- **Deux cartes en cours au plus par session.** Une PR qui attend sa CI ou sa revue compte encore.
- **Pas de recoupement.** Avant de coder, relire les PR ouvertes (`gh pr list`, puis `gh pr diff <PR> --name-only`). Un même fichier ne bloque pas si les passages sont disjoints. Un même sujet bloque : la session le dit sur l'issue, rend la carte et prend la suivante.
- **Jamais une issue qu'un autre humain a prise**, même rendue, sauf accord écrit de cet humain.

### Le Project

Colonnes (champ Status) : À faire, En cours, PR ouverte, Fait.

**L'ordre du Project fixe la priorité.** La session de pilotage le range selon la règle de priorité : qui se sert de l'issue, combien de fois, et le temps gagné ou le risque évité. Le champ Palier dit dans quel groupe l'issue tombe, dans cet ordre :

- A : une faille ou une perte de données qu'on peut rencontrer sur une instance ou avec les réglages par défaut. Elle passe toujours devant ;
- B : l'agent du client, que vise le produit (lire ses documents, ses cas d'usage, ouvrir son instance, cloisonner ses services, ProConnect) ;
- C : ce que les agents et les Valuers voient chaque jour ou chaque semaine ;
- D : le premier client, l'administration, l'homologation ;
- E : les cas limites ou théoriques, que personne ne rencontre aujourd'hui.

**L'horizon d'abord.** Une session ne prend que les cartes à l'horizon « Maintenant », et celles du palier A, quel que soit leur horizon (`docs/cap.md`, décisions D6 et D10 de `docs/decisions.md`). Dans l'horizon, l'ordre du Project et le palier départagent. Un bloc placé en tête par une décision du journal y reste quel que soit son palier. Le champ Étape dit l'ancien jalon (v1, pilote administration, plus tard) : il reste lisible et ne décide plus de rien.

**Besoin, fonction, tâche.** Chaque carte sert un besoin. Un **besoin** (type d'issue Besoin) dit ce qu'une personne doit pouvoir faire, et sa preuve ; seule une personne de l'équipe le crée ou le change. Ses **fonctions** (type Fonction) disent ce que le produit fait pour lui, et renvoient à leur spec ; leurs **tâches** (type Tâche, ou Bug) sont le travail. Le lien passe par les sous-issues de GitHub : une fonction est une sous-issue de son besoin, une tâche une sous-issue de sa fonction, ou directement du besoin. Le besoin porte l'horizon, et ses fonctions et tâches en héritent, sauf une carte du palier E, toujours « Plus tard ». Une carte qui ne sert aucun besoin porte l'étiquette `sans-besoin` et l'horizon « Plus tard ».

Le champ Lot renvoie aux « Lots suivants » de `docs/souverainete/plan-retrait-intelligence.md`. Le Project suit les issues ; `gh project item-add` renvoie l'item existant, on le relance pour retrouver `$ITEM`. Si `gh project` refuse, lancer `gh auth refresh -s project`.

| Champ | id | Options |
|---|---|---|
| Status | `PVTSSF_lADOD_eNUc4BufCCzhsjVNc` | À faire `f75ad846`, En cours `47fc9ee4`, PR ouverte `b447ef7b`, Fait `98236657` |
| Étape | `PVTSSF_lADOD_eNUc4BufCCzhsjcEg` | v1 : première instance `b86e378f`, Pilote administration `e208d023`, Plus tard `c79bf4a6` |
| Lot | `PVTSSF_lADOD_eNUc4BufCCzhsjVb8` | Mémoire locale `982e1d5f`, Nettoyage Intelligence `e20ede3b`, Briques publiques `2aef454a`, Homologation `7f19e05a`, Hors lot `9a2dce43` |
| Palier | `PVTSSF_lADOD_eNUc4BufCCzhs_nQA` | A `ad9e8b0e`, B `b38f7aa4`, C `78064340`, D `bdf7d8c5`, E `38ec35d6` |
| Horizon | `PVTSSF_lADOD_eNUc4BufCCzhtz-D4` | Maintenant `0e5695bc`, Ensuite `b5e773b7`, Plus tard `e3b73e4c` |

On prend la première issue libre de ce dépôt (les lignes `escouade#…`) dans cette liste, qui suit l'ordre du Project. On saute une issue qui attend une autre issue, une PR ou une décision (son corps ou ses commentaires le disent), et on prend la suivante. Une carte qui n'est pas à l'horizon « Maintenant » sort de la file, sauf au palier A : une session ne la prend que si un humain le lui demande. Une session ne prend ni un besoin ni une fonction, mais leurs tâches. La commande plus bas ne montre ni les cartes hors de la file, ni les besoins, ni les fonctions. Une fonction sans tâche ouverte se découpe en tâches d'après sa spec, quand un humain le demande. Un agent ne change pas cet ordre de lui-même : il le demande à un humain.

Le Project suit aussi des issues du dépôt de l'instance et du site : la commande affiche le dépôt devant le numéro. Elles se prennent depuis leur dépôt, où le même numéro désigne une autre issue : les commandes de « Prendre une issue » ne valent que pour `escouade`. Le Project dépasse 100 éléments, et GitHub n'en rend que 100 par page : la commande lit toutes les pages (`--paginate`). Une commande sans `--paginate` ni `after:$endCursor` ne montre que les 100 premiers éléments, et cache les issues ajoutées en dernier.

```bash
gh api graphql --paginate -f query='query($endCursor:String){organization(login:"wevalue-consulting"){projectV2(number:2){items(first:100,after:$endCursor){pageInfo{hasNextPage endCursor} nodes{content{... on Issue{number title repository{name} issueType{name}}} status: fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name}} horizon: fieldValueByName(name:"Horizon"){... on ProjectV2ItemFieldSingleSelectValue{name}} palier: fieldValueByName(name:"Palier"){... on ProjectV2ItemFieldSingleSelectValue{name}}}}}}}' --jq '.data.organization.projectV2.items.nodes[] | select(.status.name=="À faire" and .content.issueType.name != "Besoin" and .content.issueType.name != "Fonction" and (.horizon.name=="Maintenant" or ((.palier.name // "") | startswith("A")))) | "\(.content.repository.name)#\(.content.number) [\(.palier.name) · \(.horizon.name)] \(.content.title)"'
```

Nouvelle issue. Elle naît sous un parent : une fonction ou un besoin, nommé dans son corps (« Sert : #<n> ») et lié comme sous-issue. Elle prend son type (Fonction, Tâche ou Bug), son palier, et l'horizon de son besoin, sauf au palier E (« Plus tard »). Une suite de revue se rattache au parent de l'issue de la PR. Sans parent, elle prend l'horizon « Plus tard » (`e3b73e4c`) et l'étiquette `sans-besoin` (`gh issue edit $N --add-label sans-besoin`), et on saute la ligne `sub_issues`. Elle arrive en fin de liste : la session de pilotage la range ensuite à sa place.

```bash
PARENT=<numéro de la fonction ou du besoin>
URL=$(gh issue create --title "<titre>" --body "Sert : #$PARENT. <contexte, à faire, terminé quand>")
N=${URL##*/}
gh api -X PATCH repos/wevalue-consulting/escouade/issues/$N -f type="Tâche"   # ou Fonction, ou Bug
gh api -X POST repos/wevalue-consulting/escouade/issues/$PARENT/sub_issues -F sub_issue_id=$(gh api repos/wevalue-consulting/escouade/issues/$N --jq .id)
ITEM=$(gh project item-add 2 --owner wevalue-consulting --url $URL --format json --jq .id)
gh project item-edit --project-id PVT_kwDOD_eNUc4BufCC --id $ITEM --field-id PVTSSF_lADOD_eNUc4BufCCzhsjVNc --single-select-option-id f75ad846   # À faire
gh project item-edit --project-id PVT_kwDOD_eNUc4BufCC --id $ITEM --field-id PVTSSF_lADOD_eNUc4BufCCzhsjVb8 --single-select-option-id <option du lot>
gh project item-edit --project-id PVT_kwDOD_eNUc4BufCC --id $ITEM --field-id PVTSSF_lADOD_eNUc4BufCCzhs_nQA --single-select-option-id <option du palier>
gh project item-edit --project-id PVT_kwDOD_eNUc4BufCC --id $ITEM --field-id PVTSSF_lADOD_eNUc4BufCCzhtz-D4 --single-select-option-id <option de l'horizon du besoin>
```

PR ouverte : le corps de la PR contient `Closes #<N>`, puis l'issue passe en « PR ouverte ». À la fusion, `Closes` ferme l'issue et le Project la passe à Fait tout seul ; sans cette ligne, elle reste ouverte.

```bash
gh pr create --title "<titre>" --body "Closes #$N ..."
gh project item-edit --project-id PVT_kwDOD_eNUc4BufCC --id $ITEM --field-id PVTSSF_lADOD_eNUc4BufCCzhsjVNc --single-select-option-id b447ef7b   # PR ouverte
```

**Rendre une carte.** Une session rend sa carte quand elle la lâche, quand elle est bloquée, ou juste après avoir fusionné sa PR avec `Refs` (l'issue reste ouverte, et la carte ne passe pas à Fait toute seule) :
- le statut repasse à « À faire » (option `f75ad846`), et la session retire son assignation ;
- chacun de ses « Prise par » est modifié pour commencer par « Rendue », afin que la commande de « Prendre une issue » ne le lise plus : `gh api -X PATCH repos/wevalue-consulting/escouade/issues/comments/<id> -f body="Rendue (<raison>). <texte d'avant>"`. Le « Prise par » d'une autre session ne se modifie pas ;
- un seul commentaire dit ce qui reste. Il commence par « Libérée : ». Si ce reste attend quelque chose, une ligne le dit : « Attend : Félix (<geste ou décision>) », « Attend : #<n> », « Attend : PR <n> ». Une carte qui attend est sautée (plus haut). Quand c'est Félix qui doit agir, la session ajoute le label `attend-felix` : sa session de pilotage en fait un point groupé.

Une session bloquée ne réveille personne : elle n'envoie aucun message direct. Elle écrit la ligne « Attend », rend la carte et prend la suivante. Une carte qui reste « PR ouverte » sans PR ouverte ment.

### Décisions

Ce qui change le cap s'écrit dans `docs/decisions.md` avant de s'appliquer : le cap, un jalon, un pari, ce qu'on ne fait pas, ce qui passe en tête du Project, un gel, la fermeture de cartes en nombre, une règle de ce fichier. Toute personne de l'équipe décide ; une session d'agent ne décide pas. Elle propose, ou elle inscrit la décision d'une personne en citant sa source, par une PR comme les autres. Les règles (qui, contestation sous 48 heures, format) sont en tête du journal. Ce qui est commercial ou nominatif va dans le journal privé de l'instance.

### Fusionner

`main` est protégé par un ruleset actif, sans exception pour personne : on n'y pousse que par une PR, et elle exige, sur sa tête, deux checks par leur nom : `contrôles (format, lint, types, migrations, chart, build)` et `tests`, tous deux produits par le workflow `CI`. Le ruleset demande zéro approbation de revue, ne lit ni les autres checks ni la revue d'agent, et compte un check sauté comme réussi : les quatre règles qui suivent et le script de fusion restent le verrou. La décision D13 (#1371) lui fait aussi exiger la file de fusion de GitHub : une fois la file exigée, une PR vérifiée y entre, et n'entre dans `main` que si la CI rejouée sur l'arbre exact qui va y entrer est verte. Tant que le ruleset ne l'exige pas, le script fusionne la PR directement.

1. **Jamais au rouge.** On ne fusionne qu'une PR verte sur son commit de tête : au moins un check, aucun check pas vert (Vercel mis à part), et `contrôles` et `tests` du workflow `CI` en SUCCESS sur la tête. Un check rouge, en attente ou absent, une CI qui ne tourne pas : on ne fusionne pas, la PR attend. Un échec « connu » ou « sans rapport » est rouge comme les autres.
2. **Jamais `--auto`.** Ni `gh pr merge --auto`, ni `--admin`, ni `gh pr merge` à la main : avec la file, il active l'auto-fusion quand les checks ne sont pas encore verts. Le ruleset n'exige pas de revue : `--auto` fusionnerait dès les deux checks verts, sans que personne ait vérifié la revue d'agent.
3. **Jamais de test mis de côté pour passer au vert** : ni `skip`, ni `todo`, ni quarantaine. On corrige le code ou le test.
4. **La session qui a écrit la PR la fusionne elle-même, et seulement par `bun scripts/equipe.ts fusionner <PR>`**, en squash : le script la met dans la file de fusion quand `main` l'exige, et la fusionne directement sinon. Rien d'autre ne pousse sur `main`. Une session qui lance des agents est l'autrice de leurs PR. Le script ne fusionne que si :
   - la dernière revue `## Revue d'agent` d'un membre du dépôt dit `Verdict : OK`, date d'après le dernier commit et nomme la tête ; aucune revue « à corriger » ne vise déjà cette tête (« Revue d'agent ») ;
   - la règle 1 tient sur la tête ;
   - la PR est ouverte, prête (pas en brouillon), vise `main` et n'est pas en conflit ;
   - une PR qui touche une zone sensible porte le label `zone-sensible`. Le script reconnaît la zone aux fichiers, même sans le label.

   Il fusionne avec `--match-head-commit` sur la tête vérifiée, ou la met dans la file avec `expectedHeadOid` sur la même tête (mutation `enqueuePullRequest`). Sinon il dit pourquoi, et rien ne bouge. Il ne juge qu'avec la copie de `origin/main` : lancé depuis une branche qui le change ou qui est en retard, il refuse et donne la commande qui lance celle de `main`. Une PR qui change le script est donc jugée par l'ancien.

À chaque push d'une PR, quels que soient les fichiers touchés, le workflow `CI` fait tourner en parallèle les contrôles et la suite de tests en vingt parts (`tests (part 1 sur 20)` à `tests (part 20 sur 20)`). Les contrôles se font en trois jobs (types ; types des tests ; format, lint, migrations et build), que réunit le check `contrôles` (#1371) ; ailleurs que sur une PR, la suite tourne en cinq parts. Le reste ne tourne pas sur une PR (décision D13) : le navigateur réel en trois jobs (navigateurs des Bots, navigateur d'une personne, app), l'image, l'image de l'ordinateur et celle du serveur Judilibre (construites, jamais publiées), le banc Docker du superviseur et celui de la sortie réseau des ordinateurs. Ces jobs tournent dans la file de fusion, sur l'arbre exact qui entrera dans `main`, puis sur `main`, la nuit et à la demande : une PR qui touche l'image, un navigateur ou un banc Docker peut les lancer sur sa branche avant d'entrer dans la file, par `gh workflow run ci.yml --ref <branche>`. Le job `tests` attend les parts et tous les autres jobs du passage. Il ne passe que si les parts ont toutes réussi, que leurs comptes réunis atteignent le plancher (`scripts/test-floor.ts`) et que les autres jobs ont réussi, ou ont été sautés sur une PR : c'est lui que lisent la commande et le ruleset, pas les parts. Sur une PR, le résultat arrive trois minutes environ après le push ; un passage complet (file, `main`) en prend six. Ces durées valent quand aucun job n'attend de place. Un push plus récent sur la même PR annule le passage en cours. La file de fusion rejoue tout le workflow (`merge_group`) sur l'arbre qui entrera dans `main`. Comme le ruleset, elle ne lit que `contrôles` et `tests` : c'est pourquoi `tests` attend tous les autres jobs.

Quand la CI a fini :

```bash
bun scripts/equipe.ts verifier <PR>    # dit si la PR peut fusionner, et sinon pourquoi
bun scripts/equipe.ts fusionner <PR>   # met dans la file (ou fusionne), seulement si verifier dit oui
```

Avec la file, `fusionner` rend la main dès que la PR y est. Elle entre dans `main` quand le passage de la file est vert. Sinon GitHub la sort de la file : ce que la PR seule ne jouait pas (l'image, le navigateur, les bancs Docker) a cassé sur l'arbre de `main`. L'autrice corrige, pousse, attend la CI et une revue de la nouvelle tête, puis relance `fusionner`. `gh pr view <PR> --json state` dit `MERGED` quand elle est entrée.

La branche distante est supprimée à la fusion (réglage du dépôt). La session retire ensuite son worktree et sa branche locale, une fois la PR `MERGED`.

**La file de la CI.** Avant chaque push, `bun scripts/equipe.ts ci-libre`. Il répond « attendre » quand un job de la CI attend une place chez GitHub depuis plus de 2 min : la CI est pleine (60 jobs simultanés au plan Team, depuis le 14/12/2026). La session attend alors, et regroupe ses corrections en un seul push. Le passage de `main` après une fusion compte aussi ; un passage créé depuis plus de 6 h ne compte pas.

**L'ordre de fusion.** La première PR prête fusionne la première. Si une autre fusion la met en conflit, l'autrice fusionne `main` dans sa branche, sans rebase, attend la CI, puis demande une revue courte de la nouvelle tête au relecteur (un diff de la fusion suffit). Une revue ne vaut que pour la tête qu'elle nomme.

`gh pr checks`, que lit le script, ne montre que les checks du commit de tête, et pour un même nom, workflow et événement, le plus récent seulement : un `tests` vert sur un commit plus ancien ne compte pas, la nouvelle tête a le sien. Un `tests` sauté (SKIPPED) ne compte pas : le script refuse, et la PR attend un push, par exemple son rebase sur `main`.

`--match-head-commit` (ou `expectedHeadOid` pour la file) ferme la fenêtre entre la vérification et la fusion : un push arrivé entre les deux fait refuser la fusion au lieu de fusionner une tête que personne n'a testée. Un passage lancé par `gh workflow run ci.yml --ref <branche>` n'apparaît pas dans `gh pr checks` et ne compte pas.

Vercel est mis à part : il déploie le site, ce n'est pas la CI. `main` est tenu vert : un échec sur une PR rebasée sur `main` est le sien. La CI tourne aussi sur `main` après les fusions, sans jamais arrêter un passage en cours : un seul attend derrière lui, et une fusion qui arrive pendant qu'il attend prend sa place. La fusion intermédiaire n'a alors plus son propre passage : le suivant, sur un commit qui la contient, la couvre (#1369). Le commit d'un journal des versions garde le sien, que rien n'annule : avant de poser un tag, la session qui le pose vérifie qu'il est vert sur le commit à marquer (`gh run list --workflow ci.yml --branch main --commit <sha>`).

### Versions

Toute session peut poser un tag. Une version passe par trois temps : la PR de journal, sa fusion, le tag sur le commit qui en sort. **Une seule version à la fois.** Une version est en cours tant qu'une PR de journal est ouverte, ou que le dernier journal fusionné sur `main` n'a pas son tag. Les commandes ne passent pas par la recherche de GitHub, qui indexe avec retard :

```bash
git fetch origin --tags
gh pr list --state open -L 200 --json number,title --jq '.[] | select(.title | startswith("Journal des versions : entrées assemblées avant v")) | "\(.number) \(.title)"'   # doit être vide
J=$(git log origin/main --format='%H %cI %s' | grep -m1 -E '^[0-9a-f]{40} [^ ]+ Journal des versions : entrées assemblées avant v')
V=$(echo "$J" | grep -oE 'avant v[0-9]+\.[0-9]+\.[0-9]+' | cut -d' ' -f2)
git tag -l "$V"   # doit afficher $V ; $J donne aussi le commit du journal et l'heure de sa fusion
```

Le filtre ne lit que le sujet des commits : une ligne du corps d'un autre commit ne passe pas pour un journal.

Si une version est en cours, la session n'en commence pas une autre. Sinon, elle prend le numéro qui suit le dernier tag (`git tag --sort=-v:refname | head -1`, dernier chiffre plus un, sauf décision d'un humain), lance `bun scripts/changelog.ts`, qui assemble `changelog.d/` dans `CHANGELOG.md` et en retire les fichiers, et ouvre une PR titrée exactement « Journal des versions : entrées assemblées avant v<x.y.z> ». Juste après, elle relance la deuxième commande : s'il y a deux PR de journal, la plus ancienne garde le tour, et la session de la plus récente ferme la sienne.

Un journal fusionné depuis plus d'une heure sans son tag bloque toutes les versions suivantes : n'importe quelle session peut alors poser ce tag manquant, par la procédure ci-dessous, sur le commit du journal (le premier champ de `$J`, l'heure en deuxième).

La PR de journal fusionne comme les autres. Le tag se pose sur le commit qui en sort, quand la CI de `main` y est verte (plus haut, « Fusionner ») : un tag annoté, poussé seul (`git tag -a v<x.y.z> <sha> -m "<contenu>"`, puis `git push origin v<x.y.z>`), jamais avec `--tags` ni `-f`. Un tag posé ne se déplace ni ne se supprime. Si le push du tag est refusé, la session s'arrête sans rien forcer et le dit sur la PR de journal. Personne ne publie de release GitHub.

### Zones sensibles

Une PR qui touche l'une de ces zones porte le label `zone-sensible`, pour que son relecteur le sache. Elle se relit comme les autres, par un relecteur neuf de n'importe quelle famille (« Revue d'agent ») :

- authentification : `server/src/auth/`, `server/src/identity/` ;
- règles d'approbation : `server/src/approvals/` ;
- sortie réseau : `server/src/sovereign-defaults.ts`, `server/src/computer/policy-network.ts`, `server/src/admin/network-*`, tout nouvel appel vers l'extérieur ;
- `supervisor/` ;
- migrations : `server/drizzle/` ;
- `.github/`, et ce qui décide de son verdict ou le garde : `scripts/test-ci.ts`, `scripts/test-ci-aggregate.ts`, `scripts/test-floor.ts`, le script `test:ci` de `package.json`, `tests/ci-checks-exiges.test.ts`, `tests/ci-concurrence.test.ts` ;
- le verrou de la fusion : `scripts/equipe.ts`, `tests/equipe.test.ts`.

### Revue d'agent

Chaque PR est relue avant sa fusion, par un relecteur neuf qui n'a pas écrit le code : un sous-agent neuf, une session neuve ou une conversation neuve, par exemple `/code-review` ou `/security-review` sur la PR. L'autrice le lance avec un brief type : le numéro de la PR, « lis le `CLAUDE.md`, relis la PR, poste ta revue sur la PR ». Jamais ses propres conclusions : un relecteur à qui l'on donne son hypothèse la confirme.

La revue est un commentaire sur la PR qui commence par `## Revue d'agent` et porte trois lignes :

```
Tête : <les 7 premiers caractères de la tête relue>
Relecteur : Claude (sous-agent neuf) | ChatGPT (conversation neuve)
Verdict : OK | à corriger
```

Le relecteur vérifie aussi que l'issue de la PR a un parent, besoin ou fonction (« Le Project », « Besoin, fonction, tâche »), ou, pour une carte qu'une personne a demandée hors de tout besoin, l'étiquette `sans-besoin` et l'horizon « Plus tard ». Sinon, c'est un point à corriger.

La ligne du verdict est seule sur sa ligne : `Verdict : OK` ou `Verdict : à corriger`. Le gabarit recopié tel quel, ou un « OK » au fil d'une phrase, ne vaut rien. Puis viennent les bloquants, les corrections et les points non bloquants. Seule compte la revue d'un membre du dépôt : il est public, et tout compte peut commenter. Un « à corriger » bloque la tête qu'il nomme : l'autrice corrige, pousse (sans forcer), attend la CI et demande une nouvelle revue de la nouvelle tête. Le dernier commentaire `## Revue d'agent` doit dire OK, nommer la tête et dater d'après le dernier commit.

Un défaut trouvé hors du sujet de la PR n'est pas une correction de plus. S'il relève du palier A, B ou C (« Le Project »), il devient une issue, avec ce palier. Cette issue naît sous le parent de l'issue de la PR (« Besoin, fonction, tâche »). S'il relève du palier D ou E, il reste une ligne des points non bloquants de la revue, sans issue (décision de Félix du 14 décembre 2026).

### Migrations Drizzle

Une seule session à la fois ajoute une migration (`server/drizzle/NNNN_*.sql`, `server/drizzle/meta/_journal.json` et le snapshot).

- Avant de générer : `gh pr list --label migration --state open` doit être vide. Dès le premier commit, ouvrir la PR en brouillon avec le label `migration` (`gh pr create --draft --label migration`) : elle réserve le tour. Relire la liste ensuite : s'il y en a deux, la plus ancienne garde le tour.
- Si `main` reçoit une migration entre-temps : supprimer la sienne, rebaser, la régénérer. Ne jamais renuméroter ni fusionner `_journal.json` à la main.

### `bun.lock`

Un conflit sur `bun.lock` ne se résout jamais à la main : on le régénère.

```bash
git checkout origin/main -- bun.lock && bun install && git add bun.lock
```

### Commits

- Sous l'identité git (`user.name`, `user.email`) de l'humain qui fait tourner la session, jamais sous celle d'un robot.
- Chaque commit écrit par un agent finit par le trailer `Co-Authored-By: Claude <noreply@anthropic.com>` (le nom du modèle peut suivre « Claude »).

### Clients

Rien de nominatif sur un client dans ce dépôt : ni nom, ni domaine, ni configuration, ni données. La configuration d'un client vit dans un dépôt privé à part. WeValue : `wevalue-consulting/escouade-wevalue`.
