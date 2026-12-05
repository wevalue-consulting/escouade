# Escouade (nom de code)

Fork souverain d'OpenBot v1.0.3 (MIT, CopilotKit) pour les agents publics.

Avant toute tâche, lire :
- la section « Travail en équipe » ci-dessous, et le Project « Escouade » : https://github.com/orgs/wevalue-consulting/projects/2.
- `docs/v1.md` : ce qui fait la v1, et donc ce qui passe en premier.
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

Colonnes (champ Status) : À faire, En cours, PR ouverte, Fait. Le champ Étape fixe la priorité : v1 d'abord (`docs/v1.md`), puis le pilote administration, puis le reste. Le champ Lot renvoie aux « Lots suivants » de `docs/souverainete/plan-retrait-intelligence.md`. Le Project suit les issues ; `gh project item-add` renvoie l'item existant, on le relance pour retrouver `$ITEM`. Si `gh project` refuse, lancer `gh auth refresh -s project`.

| Champ | id | Options |
|---|---|---|
| Status | `PVTSSF_lADOD_eNUc4BufCCzhsjVNc` | À faire `f75ad846`, En cours `47fc9ee4`, PR ouverte `b447ef7b`, Fait `98236657` |
| Étape | `PVTSSF_lADOD_eNUc4BufCCzhsjcEg` | v1 : instance WeValue `b86e378f`, Pilote administration `e208d023`, Plus tard `c79bf4a6` |
| Lot | `PVTSSF_lADOD_eNUc4BufCCzhsjVb8` | Mémoire locale `982e1d5f`, Nettoyage Intelligence `e20ede3b`, Briques publiques `2aef454a`, Homologation `7f19e05a`, Hors lot `9a2dce43` |

On prend la première issue libre de cette liste, qui suit l'ordre du Project. Un agent ne change pas cet ordre de lui-même : il le demande à un humain.

```bash
gh api graphql -f query='query{organization(login:"wevalue-consulting"){projectV2(number:2){items(first:100){nodes{content{... on Issue{number title}} status: fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue{name}} etape: fieldValueByName(name:"Étape"){... on ProjectV2ItemFieldSingleSelectValue{name}}}}}}}' --jq '.data.organization.projectV2.items.nodes[] | select(.status.name=="À faire") | "#\(.content.number) [\(.etape.name)] \(.content.title)"'
```

Nouvelle issue (elle arrive en fin de liste) :

```bash
URL=$(gh issue create --title "<titre>" --body "<contexte, à faire, terminé quand>")
ITEM=$(gh project item-add 2 --owner wevalue-consulting --url $URL --format json --jq .id)
gh project item-edit --project-id PVT_kwDOD_eNUc4BufCC --id $ITEM --field-id PVTSSF_lADOD_eNUc4BufCCzhsjVNc --single-select-option-id f75ad846   # À faire
gh project item-edit --project-id PVT_kwDOD_eNUc4BufCC --id $ITEM --field-id PVTSSF_lADOD_eNUc4BufCCzhsjcEg --single-select-option-id <option de l'étape>
gh project item-edit --project-id PVT_kwDOD_eNUc4BufCC --id $ITEM --field-id PVTSSF_lADOD_eNUc4BufCCzhsjVb8 --single-select-option-id <option du lot>
```

PR ouverte : le corps de la PR contient `Closes #<N>`, puis l'issue passe en « PR ouverte ». À la fusion, `Closes` ferme l'issue et le Project la passe à Fait tout seul ; sans cette ligne, elle reste ouverte.

```bash
gh pr create --title "<titre>" --body "Closes #$N ..."
gh project item-edit --project-id PVT_kwDOD_eNUc4BufCC --id $ITEM --field-id PVTSSF_lADOD_eNUc4BufCCzhsjVNc --single-select-option-id b447ef7b   # PR ouverte
```

### Fusionner : le seul verrou

`main` n'a aucune protection : le dépôt est privé, au plan gratuit, sans GitHub Team. Rien n'empêche techniquement une fusion. Les quatre règles qui suivent sont donc le seul verrou. Elles n'ont qu'une exception, écrite plus bas : la PR de documentation seule, qu'aucune CI ne vérifie.

1. **Jamais au rouge.** On ne fusionne qu'une PR verte sur son commit de tête : la commande ci-dessous donne `"fusion": "oui"`, c'est-à-dire `checks` supérieur à 0, `pas_verts` vide, et `contrôles` et `tests` en SUCCESS sur la tête. La suite ne tourne pas à chaque push : `tests` reste rouge tant qu'on ne l'a pas lancée, avant de fusionner. Un check rouge, en attente ou absent, une CI qui ne tourne pas : on ne fusionne pas, la PR attend. Seule une PR de documentation seule, vérifiée par sa propre commande (plus bas), se fusionne sans check. Un échec « connu » ou « sans rapport » est rouge comme les autres.
2. **Jamais `--auto`.** Ni `gh pr merge --auto`, ni `--admin`. Sans protection de branche, `--auto` fusionne tout de suite, que la CI ait tourné ou non.
3. **Jamais de test mis de côté pour passer au vert** : ni `skip`, ni `todo`, ni quarantaine. On corrige le code ou le test.
4. **Seule la session de pilotage fusionne**, en squash, et rien d'autre ne pousse sur `main`. Chaque humain a la sienne : elle fusionne les PR des sessions qu'elle a lancées, après les avoir relues. La session qui a écrit le code ne fusionne jamais sa PR, même verte : elle en rend compte à sa session de pilotage et s'arrête.

À chaque push, `contrôles` tourne (5 à 6 minutes facturées). La suite de tests (17 à 19 minutes) ne tourne que quand on pose l'étiquette `lancer-tests` sur la PR, sur le commit de fusion de la PR. Son résultat apparaît dans `gh pr checks` sous le nom `tests` et le workflow « tests à la demande ». Partout ailleurs, ce `tests` est rouge exprès, en une minute environ : après un push, une ouverture, ou une autre étiquette posée après `lancer-tests`. Le verrou échoue ainsi fermé : l'interface de GitHub et une session qui garderait une ancienne commande de fusion voient rouge une tête que la suite n'a pas testée.

Lancer `tests` quand `contrôles` est vert sur la tête, l'étiquette en dernier. Jamais par `gh pr create --label` : le `tests` rouge de l'ouverture peut annuler la suite. Le résultat arrive au bout d'une vingtaine de minutes :

```bash
PR=<PR>
gh pr edit "$PR" --add-label lancer-tests
# Pour relancer (nouveau push, échec, autre étiquette posée après) : la retirer, puis la remettre.
gh pr edit "$PR" --remove-label lancer-tests && gh pr edit "$PR" --add-label lancer-tests
```

Quand `tests` a fini, lire la tête, vérifier, et ne fusionner que sur `"fusion":"oui"`. La fusion est refusée si la tête n'est plus `$TETE`.

```bash
PR=<PR>
TETE=$(gh pr view "$PR" --json headRefOid --jq .headRefOid)
VERIF=$(gh pr checks "$PR" --json name,state,workflow --jq '[.[] | select(.name | startswith("Vercel") | not)] | {checks: length, pas_verts: [.[] | select(.state | IN("SUCCESS","SKIPPED","NEUTRAL") | not) | .name], controles: any(.[]; .workflow == "CI" and (.name | startswith("contrôles")) and .state == "SUCCESS"), tests: any(.[]; .name == "tests" and (.workflow | IN("CI", "tests à la demande")) and .state == "SUCCESS")} | .fusion = (if .checks > 0 and .pas_verts == [] and .controles and .tests then "oui" else "non" end)')
echo "tête $TETE : $VERIF"
echo "$VERIF" | grep -q '"fusion":"oui"' && gh pr merge "$PR" --squash --delete-branch --match-head-commit "$TETE"
```

`gh pr checks` ne montre que les checks du commit de tête, et pour un même nom, workflow et événement, le plus récent seulement. D'où trois conséquences :
- un `tests` vert sur un commit plus ancien ne compte pas : la nouvelle tête a son propre `tests`, rouge ;
- toute étiquette posée après `lancer-tests` produit un `tests` rouge, plus récent, qui cache le vert. On relance ;
- le `tests` du workflow CI est sauté sur une PR et ne compte pas. Un `tests` vert du workflow CI compte : sur une PR, il vient d'un passage d'avant la fusion de #36, quand la suite entière tournait à chaque push, ou d'une PR qui change le `if` de ce job, ce que la revue de `zone-sensible` doit voir.

`--match-head-commit` ferme la fenêtre entre la vérification et la fusion : un push arrivé entre les deux fait refuser la fusion au lieu de fusionner une tête que personne n'a testée. Un passage lancé par `gh workflow run ci.yml --ref <branche>` n'apparaît pas dans `gh pr checks` et ne compte pas.

#### PR de documentation seule

La CI ignore `docs/**` (`paths-ignore` de `ci.yml` et de `tests-a-la-demande.yml`) : une PR dont tous les fichiers sont sous `docs/` n'a aucun check, et la commande ci-dessus lui répond « non » pour toujours. Une telle PR se fusionne par la commande ci-dessous, et par elle seule, si :

- elle vise `main` ;
- tous ses fichiers sont sous `docs/`, y compris l'ancien chemin d'un fichier déplacé, et ont une extension qu'aucune étape de la CI ne lit : `.md`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.woff2`, `.txt`. Le lint de Biome lit les `.svg` de `docs/` (et lirait un `.html`, un `.json`, un `.css`, un `.js` ou un `.ts`), et `bun test` ramasserait un `*.test.ts` : une PR qui en touche un passe par la règle 1 ;
- aucun n'est un fichier de `docs/` lu par un test : aujourd'hui `docs/configuration.md` (`server/tests/handoff-caps-defaults.test.ts`, `server/tests/consommation.test.ts`), `docs/guide/administrateurs.md` (`server/tests/consommation.test.ts`), `docs/deployment.md` (`app/tests/theme-preference.test.ts`), `docs/produit/01-equipe-de-collegues.md` (`server/tests/equipe.test.ts`), et tout fichier dont le nom commence par `Dockerfile`, quelle que soit sa casse ou son extension (`tests/frozen-installs.test.ts` les cherche dans tout le dépôt, `docs/` compris). Qui fait lire un nouveau fichier de `docs/` par un test l'ajoute ici et dans la commande. Une PR qui touche l'un d'eux n'a pas cette voie ;
- aucun check de sa tête n'est rouge ni en attente, Vercel mis à part. Zéro check est admis ; plus de 100 checks, la commande répond « non ».

Les règles 2 et 4 restent : jamais `--auto`, et seule la session de pilotage fusionne, après avoir relu la PR. La commande lit elle-même la base, la liste des fichiers et les checks de la tête, puis fusionne avec `--match-head-commit` : un push arrivé entre les deux fait refuser la fusion.

```bash
PR=<PR>
TETE=$(gh pr view "$PR" --json headRefOid --jq .headRefOid)
BASE=$(gh pr view "$PR" --json baseRefName --jq .baseRefName)
DOCS=$(gh api "repos/wevalue-consulting/escouade/compare/main...$TETE" --jq '{fichiers: (.files | length), hors_docs: [.files[] | .filename, (.previous_filename // empty) | select((startswith("docs/") and . != "docs/configuration.md" and . != "docs/guide/administrateurs.md" and . != "docs/deployment.md" and . != "docs/produit/01-equipe-de-collegues.md" and test("\\.(md|png|jpe?g|webp|woff2|txt)$") and ((split("/") | last | ascii_downcase) | startswith("dockerfile") | not)) | not)]} | .docs_seuls = (if .fichiers > 0 and .fichiers < 300 and .hors_docs == [] then "oui" else "non" end)')
PAS_VERTS=$(gh api "repos/wevalue-consulting/escouade/commits/$TETE/check-runs?per_page=100" --jq 'if .total_count > 100 then ["plus de 100 checks"] else [.check_runs[] | select(.name | startswith("Vercel") | not) | select(.conclusion | IN("success", "skipped", "neutral") | not) | .name] end')
echo "tête $TETE, base $BASE : $DOCS ; checks pas verts : $PAS_VERTS"
[ "$BASE" = main ] && [ "$PAS_VERTS" = "[]" ] && echo "$DOCS" | grep -q '"docs_seuls":"oui"' && gh pr merge "$PR" --squash --delete-branch --match-head-commit "$TETE"
```

L'API de comparaison ne rend que 300 fichiers : au-delà, la commande répond « non ».

Vercel est mis à part : il déploie le site, ce n'est pas la CI. `main` est vert depuis `a58f3de` (#28, le 2026-12-04) : un échec sur une PR rebasée sur `main` est le sien. La CI ne tourne plus sur un push vers `main` (seulement sur les PR, la nuit et à la demande) : après une fusion, la session de pilotage la relance avec `gh workflow run ci.yml --ref main` avant de poser un tag.

### Versions

Les tags sont posés par la session principale de Félix, quand `main` est vert et vérifié. Aucune autre session ne pose de tag ni ne publie de release.

### Zones sensibles

Une PR qui touche l'une de ces zones porte le label `zone-sensible` et attend une revue d'agent explicite :

- authentification : `server/src/auth/`, `server/src/identity/` ;
- règles d'approbation : `server/src/approvals/` ;
- sortie réseau : `server/src/sovereign-defaults.ts`, `server/src/computer/policy-network.ts`, `server/src/admin/network-*`, tout nouvel appel vers l'extérieur ;
- `supervisor/` ;
- migrations : `server/drizzle/` ;
- `.github/`, et ce qui décide de son verdict : `scripts/verifier-job-tests.ts`, `scripts/test-ci.ts`, `scripts/test-floor.ts`, le script `test:ci` de `package.json`.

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
