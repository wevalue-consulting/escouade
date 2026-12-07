# Escouade (nom de code)

Fork souverain d'OpenBot v1.0.3 (MIT, CopilotKit) pour les agents publics.

Avant toute tâche, lire :
- la section « Travail en équipe » ci-dessous, et le Project « Escouade » : https://github.com/orgs/wevalue-consulting/projects/2.
- `docs/v1.md` : ce qui fait la v1. Le rang de chaque issue, lui, vient de l'ordre du Project (voir « Le Project »).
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
- Navigateurs pris en charge : Chrome et Edge 139, Firefox 121, Safari 17.4 au minimum (décision du 2026-12-04, PR 103 ; Chrome et Edge montés de 119 à 139 le même jour, PR 116, pour la reconnaissance vocale sur l'appareil, `processLocally`). Une API plus récente se signale dans la PR et monte ce plancher par décision.

Lot 2 terminé : conversations dans Postgres (`THREAD_STORE=postgres`, défaut). Interface en français (`t(fr, en)` de `app/src/lib/i18n`, glossaire `docs/souverainete/glossaire-interface.md`), thème des maquettes (`docs/maquettes/`). Prochaines tâches : les issues « À faire » du Project, dans leur ordre (voir « Le Project »).

Tests d'intégration : `TEST_DATABASE_URL=postgres://openbot:openbot@127.0.0.1:5432/openbot_test bun test` dans `server/`, base migrée avec `DATABASE_URL=... bun scripts/migrate.ts` (pgvector requis).

## Travail en équipe

Félix, Yacine (mainteneur) et Clément (CI, sécurité) font travailler des agents dans ce dépôt en même temps. Personne ne relit le code : la CI et la revue d'agent sont les seuls garde-fous.

### Une issue, une branche, un worktree, une PR

- Tout travail part d'une issue du dépôt. S'il n'y en a pas, la créer et la ranger dans le Project avec son lot (commandes plus bas).
- Une issue assignée = une branche = un worktree = une PR. Aucun commit direct sur `main`.
- La branche poussée porte le numéro de l'issue : `<préfixe>/<numéro>-<sujet>`, par exemple `claude/13-verrou-postgres`. Depuis un worktree de l'app : `git push -u origin HEAD:claude/13-verrou-postgres`.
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

La dernière commande relit l'issue : le premier « Prise par » gagne. Si ce n'est pas le sien, ou si une branche `*/<N>-*` existait déjà, la session laisse l'issue et en prend une autre. Elle ne retire son assignation que si la session gagnante tourne sous un autre compte.

### Le Project

Colonnes (champ Status) : À faire, En cours, PR ouverte, Fait.

**L'ordre du Project fixe la priorité.** La session de pilotage le range selon la règle de priorité : qui se sert de l'issue, combien de fois, et le temps gagné ou le risque évité. Le champ Palier dit dans quel groupe l'issue tombe, dans cet ordre :

- A : une faille ou une perte de données qu'on peut rencontrer sur une instance ou avec les réglages par défaut. Elle passe toujours devant ;
- B : l'agent du client, que vise le produit (lire ses documents, ses cas d'usage, ouvrir son instance, cloisonner ses services, ProConnect) ;
- C : ce que les agents et les Valuers voient chaque jour ou chaque semaine ;
- D : le premier client, l'administration, l'homologation ;
- E : les cas limites ou théoriques, que personne ne rencontre aujourd'hui.

Exception : un bloc qu'un mainteneur place en tête, et que Félix confirme, y reste quel que soit son palier (ainsi les trois issues de la spec 16, le 7 décembre 2026). Le champ Étape dit le jalon (v1, pilote administration, plus tard), pas le rang. Le champ Lot renvoie aux « Lots suivants » de `docs/souverainete/plan-retrait-intelligence.md`. Le Project suit les issues ; `gh project item-add` renvoie l'item existant, on le relance pour retrouver `$ITEM`. Si `gh project` refuse, lancer `gh auth refresh -s project`.

| Champ | id | Options |
|---|---|---|
| Status | `PVTSSF_lADOD_eNUc4BufCCzhsjVNc` | À faire `f75ad846`, En cours `47fc9ee4`, PR ouverte `b447ef7b`, Fait `98236657` |
| Étape | `PVTSSF_lADOD_eNUc4BufCCzhsjcEg` | v1 : instance WeValue `b86e378f`, Pilote administration `e208d023`, Plus tard `c79bf4a6` |
| Lot | `PVTSSF_lADOD_eNUc4BufCCzhsjVb8` | Mémoire locale `982e1d5f`, Nettoyage Intelligence `e20ede3b`, Briques publiques `2aef454a`, Homologation `7f19e05a`, Hors lot `9a2dce43` |
| Palier | `PVTSSF_lADOD_eNUc4BufCCzhs_nQA` | A `ad9e8b0e`, B `b38f7aa4`, C `78064340`, D `bdf7d8c5`, E `38ec35d6` |

On prend la première issue libre de ce dépôt (les lignes `escouade#…`) dans cette liste, qui suit l'ordre du Project. On saute une issue qui attend une autre issue, une PR ou une décision (son corps ou ses commentaires le disent), et on prend la suivante. Un agent ne change pas cet ordre de lui-même : il le demande à un humain.

Le Project suit aussi des issues du dépôt de l'instance et du site : la commande affiche le dépôt devant le numéro. Elles se prennent depuis leur dépôt, où le même numéro désigne une autre issue : les commandes de « Prendre une issue » ne valent que pour `escouade`. Le Project dépasse 100 éléments, et GitHub n'en rend que 100 par page : la commande lit toutes les pages (`--paginate`). Une commande sans `--paginate` ni `after:$endCursor` ne montre que les 100 premiers éléments, et cache les issues ajoutées en dernier.

```bash
gh api graphql --paginate -f query='query($endCursor:String){organization(login:"wevalue-consulting"){projectV2(number:2){items(first:100,after:$endCursor){pageInfo{hasNextPage endCursor} nodes{content{... on Issue{number title repository{name}}} status: fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name}} etape: fieldValueByName(name:"Étape"){... on ProjectV2ItemFieldSingleSelectValue{name}} palier: fieldValueByName(name:"Palier"){... on ProjectV2ItemFieldSingleSelectValue{name}}}}}}}' --jq '.data.organization.projectV2.items.nodes[] | select(.status.name=="À faire") | "\(.content.repository.name)#\(.content.number) [\(.palier.name) · \(.etape.name)] \(.content.title)"'
```

Nouvelle issue. Elle arrive en fin de liste, avec son palier : la session de pilotage la range ensuite à sa place.

```bash
URL=$(gh issue create --title "<titre>" --body "<contexte, à faire, terminé quand>")
ITEM=$(gh project item-add 2 --owner wevalue-consulting --url $URL --format json --jq .id)
gh project item-edit --project-id PVT_kwDOD_eNUc4BufCC --id $ITEM --field-id PVTSSF_lADOD_eNUc4BufCCzhsjVNc --single-select-option-id f75ad846   # À faire
gh project item-edit --project-id PVT_kwDOD_eNUc4BufCC --id $ITEM --field-id PVTSSF_lADOD_eNUc4BufCCzhsjcEg --single-select-option-id <option de l'étape>
gh project item-edit --project-id PVT_kwDOD_eNUc4BufCC --id $ITEM --field-id PVTSSF_lADOD_eNUc4BufCCzhsjVb8 --single-select-option-id <option du lot>
gh project item-edit --project-id PVT_kwDOD_eNUc4BufCC --id $ITEM --field-id PVTSSF_lADOD_eNUc4BufCCzhs_nQA --single-select-option-id <option du palier>
```

PR ouverte : le corps de la PR contient `Closes #<N>`, puis l'issue passe en « PR ouverte ». À la fusion, `Closes` ferme l'issue et le Project la passe à Fait tout seul ; sans cette ligne, elle reste ouverte.

```bash
gh pr create --title "<titre>" --body "Closes #$N ..."
gh project item-edit --project-id PVT_kwDOD_eNUc4BufCC --id $ITEM --field-id PVTSSF_lADOD_eNUc4BufCCzhsjVNc --single-select-option-id b447ef7b   # PR ouverte
```

### Fusionner

`main` est protégé par un ruleset qui exige, sur la tête de la PR, deux checks par leur nom : `contrôles (format, lint, types, migrations, chart, build)` et `tests`, tous deux produits par le workflow `CI`. La session de pilotage le pose après la fusion de #218 ; d'ici là, rien n'empêche techniquement une fusion. Le ruleset ne lit ni les autres checks ni la revue d'agent, et il compte un check sauté comme réussi : les quatre règles qui suivent restent le verrou.

1. **Jamais au rouge.** On ne fusionne qu'une PR verte sur son commit de tête : la commande ci-dessous donne `"fusion": "oui"`, c'est-à-dire `checks` supérieur à 0, `pas_verts` vide, et `contrôles` et `tests` du workflow `CI` en SUCCESS sur la tête. Un check rouge, en attente ou absent, une CI qui ne tourne pas : on ne fusionne pas, la PR attend. Un échec « connu » ou « sans rapport » est rouge comme les autres.
2. **Jamais `--auto`.** Ni `gh pr merge --auto`, ni `--admin`. Sans protection de branche, `--auto` fusionne tout de suite, que la CI ait tourné ou non.
3. **Jamais de test mis de côté pour passer au vert** : ni `skip`, ni `todo`, ni quarantaine. On corrige le code ou le test.
4. **Seule la session de pilotage fusionne**, en squash, et rien d'autre ne pousse sur `main`. Chaque humain a la sienne : elle fusionne les PR des sessions qu'elle a lancées, après les avoir relues. La session qui a écrit le code ne fusionne jamais sa PR, même verte : elle en rend compte à sa session de pilotage et s'arrête.

À chaque push d'une PR, quels que soient les fichiers touchés, le workflow `CI` fait tout tourner en parallèle : `contrôles`, la suite de tests en quatre parts (`tests (part 1 sur 4)` à `tests (part 4 sur 4)`), le navigateur réel, l'image, l'image de l'ordinateur (construite, jamais publiée) et le banc Docker du superviseur. Le job `tests` attend les quatre parts. Il ne passe que si elles ont toutes réussi et que leurs comptes réunis atteignent le plancher (`scripts/test-floor.ts`) : c'est lui que lisent la commande et le ruleset, pas les parts. Le résultat arrive une dizaine de minutes après le push. Un push plus récent sur la même PR annule le passage en cours.

Quand la CI a fini, lire la tête, vérifier, et ne fusionner que sur `"fusion":"oui"`. La fusion est refusée si la tête n'est plus `$TETE`.

```bash
PR=<PR>
TETE=$(gh pr view "$PR" --json headRefOid --jq .headRefOid)
VERIF=$(gh pr checks "$PR" --json name,state,workflow --jq '[.[] | select(.name | startswith("Vercel") | not)] | {checks: length, pas_verts: [.[] | select(.state | IN("SUCCESS","SKIPPED","NEUTRAL") | not) | .name], controles: any(.[]; .workflow == "CI" and (.name | startswith("contrôles")) and .state == "SUCCESS"), tests: any(.[]; .workflow == "CI" and .name == "tests" and .state == "SUCCESS")} | .fusion = (if .checks > 0 and .pas_verts == [] and .controles and .tests then "oui" else "non" end)')
echo "tête $TETE : $VERIF"
echo "$VERIF" | grep -q '"fusion":"oui"' && gh pr merge "$PR" --squash --delete-branch --match-head-commit "$TETE"
```

`gh pr checks` ne montre que les checks du commit de tête, et pour un même nom, workflow et événement, le plus récent seulement : un `tests` vert sur un commit plus ancien ne compte pas, la nouvelle tête a le sien. Une PR dont la tête date d'avant #218 n'a, du workflow `CI`, qu'un `tests` sauté (SKIPPED) : il ne compte pas, la commande répond « non », et la PR attend un push, par exemple son rebase sur `main`.

`--match-head-commit` ferme la fenêtre entre la vérification et la fusion : un push arrivé entre les deux fait refuser la fusion au lieu de fusionner une tête que personne n'a testée. Un passage lancé par `gh workflow run ci.yml --ref <branche>` n'apparaît pas dans `gh pr checks` et ne compte pas.

Vercel est mis à part : il déploie le site, ce n'est pas la CI. `main` est vert depuis `a58f3de` (#28, le 2026-12-04) : un échec sur une PR rebasée sur `main` est le sien. La CI tourne aussi à chaque push sur `main`, donc après chaque fusion, et rien n'annule ce passage : avant de poser un tag, la session de pilotage vérifie qu'il est vert sur le commit à marquer (`gh run list --workflow ci.yml --branch main --commit <sha>`).

### Versions

Les tags sont posés par la session principale de Félix, quand `main` est vert et vérifié. Aucune autre session ne pose de tag ni ne publie de release.

Avant un tag, elle lance `bun scripts/changelog.ts`, qui assemble `changelog.d/` dans `CHANGELOG.md` et en retire les fichiers, et fait fusionner ce changement par une PR ; le tag se pose sur le commit qui en sort.

### Zones sensibles

Une PR qui touche l'une de ces zones porte le label `zone-sensible` et attend une revue d'agent explicite :

- authentification : `server/src/auth/`, `server/src/identity/` ;
- règles d'approbation : `server/src/approvals/` ;
- sortie réseau : `server/src/sovereign-defaults.ts`, `server/src/computer/policy-network.ts`, `server/src/admin/network-*`, tout nouvel appel vers l'extérieur ;
- `supervisor/` ;
- migrations : `server/drizzle/` ;
- `.github/`, et ce qui décide de son verdict ou le garde : `scripts/test-ci.ts`, `scripts/test-ci-aggregate.ts`, `scripts/test-floor.ts`, le script `test:ci` de `package.json`, `tests/ci-checks-exiges.test.ts`.

La revue vient d'une session qui n'a pas écrit le code (par exemple `/code-review` ou `/security-review` sur la PR, dans une session neuve). Elle publie sur la PR un commentaire qui commence par `## Revue d'agent` et porte une ligne `Verdict : OK` ou `Verdict : à corriger`. On ne fusionne que si le dernier de ces commentaires dit OK et date d'après le dernier commit :

```bash
gh pr view <PR> --json comments,commits --jq '{revue: ([.comments[] | select(.body | startswith("## Revue d"))] | last | {createdAt, body}), dernier_commit: (.commits | last | .committedDate)}'
```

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

Rien de nominatif sur un client dans ce dépôt : ni nom, ni domaine, ni configuration, ni données. La configuration d'un client vit dans un dépôt privé à part. WeValue : `wevalue-consulting/escouade-wevalue` (à créer).
