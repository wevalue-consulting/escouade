# Développement

Les règles propres au fork sont dans le [guide de contribution](../CONTRIBUTING.md) : aucun appel sortant sans
autorisation explicite, documentation nouvelle en français, page du [guide](guide/README.md) mise à
jour dans le même commit que la fonction, tests pour tout changement de comportement, entrée du
journal des versions dans `changelog.d/<issue>.md` ([format](../changelog.d/README.md)).

## Installation

Installer Docker, [Bun](https://bun.sh) 1.4.3 (version de la CI), `lsof`, `openssl` et `curl`.

```sh
cp -n .env.example .env
bun install --frozen-lockfile
```

Reporter dans `.env` les lignes de [`.env.souverain.example`](../.env.souverain.example) : Albert pour
les modèles, ProConnect pour la connexion, appels externes désactivés. `scripts/albert-models.sh`
liste les modèles Albert disponibles avec la clé configurée. Sans ProConnect, seul sur sa machine, ne pas
reporter la section « Identité : ProConnect » (#2056).

Démarrer l'ensemble :

```sh
bash scripts/start.sh
```

## Windows (WSL 2)

Sous Windows, cloner et exécuter dans WSL 2 avec Ubuntu.

1. Installer WSL 2 et Ubuntu (`wsl --install` dans un PowerShell administrateur), puis redémarrer.
2. Dans un terminal Ubuntu, installer les outils :

   ```sh
   sudo apt-get update
   sudo apt-get install -y ca-certificates curl git lsof openssl unzip nodejs npm
   curl -fsSL https://bun.sh/install | bash
   ```

3. Installer Docker Engine et son extension Compose dans Ubuntu, puis
   `sudo usermod -aG docker $USER` et ouvrir un nouveau terminal.
4. Cloner dans le dossier personnel Ubuntu et suivre l'installation ci-dessus.
5. Garder un terminal Ubuntu ouvert : WSL arrête Ubuntu peu après la fermeture du dernier terminal.
6. Ouvrir l'application depuis le navigateur Windows à <http://127.0.0.1:3010>.

## Services

`bash scripts/start.sh` démarre l'ensemble : services Docker, migrations, serveur d'API, application,
planificateur de routines, avec vérification de leur état. `bash scripts/stop.sh` les arrête, y compris
les postes des collègues IA ; `--keep-computers` conserve les postes et leurs sessions. Rien n'est
effacé. `bun run dev` lance seulement l'application et le serveur, sans les conteneurs.

| Service | Port |
|---|---|
| `app` | 3010 |
| `server` | 3001 |
| `agent-computer` | 4100 |
| `agent-bot` | 4200 |
| `agent-langgraph` | 4201 |
| `supervisor` | 4500 (hôte) / 4300 (conteneur) |
| PostgreSQL | 5432 |

**Pièces jointes en attente.** Un fichier déposé dans la zone de saisie est stocké avant l'envoi. Seul
`bun scripts/cull-staged-attachments.ts` (depuis `server/`) supprime ceux jamais envoyés ; ni Compose ni
`start.sh` ne le lancent. Il n'a besoin que de `DATABASE_URL` et accepte une durée de rétention en
heures (24 par défaut). Une personne peut détenir au plus 32 fichiers en attente.

## Migrations

Après une modification du schéma Drizzle :

```sh
bun run --filter server db:generate
bun run --filter server db:migrate
```

- **Ne jamais modifier à la main une migration générée.** Si le SQL généré ne passe pas (colonne
  `NOT NULL` sur une table non vide), découper : colonne nullable, étape de données, puis contrainte.
- **Une contrainte qui durcit une colonne existante va dans une version ultérieure**, après
  renouvellement de tous les réplicas.
- **Une étape de données est une migration à part** :
  `bun run --filter server db:generate -- --custom --name=backfill_quelque_chose`.
- **« the migrator only runs migrations stamped after the row it reads »** : la base a exécuté les
  migrations d'une branche avant sa fusion. Recréer la base de développement ; pour une base à
  conserver, voir [deployment.md](deployment.md#migrations).
- **`ENOENT` sur un fichier `server/drizzle/<tag>.sql`** : le journal cite une migration absente,
  souvent après un rebase. Comparer `meta/_journal.json` avec `ls server/drizzle/*.sql`.

La migration propre au fork `0089_local_threads` crée les tables des conversations conservées
localement (lot 2).

## Contrôles qualité

Avant toute demande de fusion :

```sh
bun run format:check
bun run lint
bun run typecheck
bun run test
bun run build
```

Dans `server/` et `app/`, `bunx tsc --noEmit` doit passer.

**Tests d'intégration.** Ils exigent une base PostgreSQL dédiée avec pgvector, désignée par
`TEST_DATABASE_URL`, et refusent la base applicative `openbot` :

```sh
DATABASE_URL=postgres://openbot:openbot@127.0.0.1:5432/openbot_test bun scripts/migrate.ts
TEST_DATABASE_URL=postgres://openbot:openbot@127.0.0.1:5432/openbot_test bun test
```

Pour tester les migrations avec une autorité privée, utiliser une instance de test locale qui
accepte aussi les connexions sans TLS pour la création des bases jetables. Son certificat doit
couvrir `localhost` uniquement et provenir d’une autorité absente des racines système. Dans
`TEST_DATABASE_URL`, utiliser `localhost` sans paramètre TLS. Depuis `server/`, lancer
`TEST_MIGRATION_CA=/chemin/racine.pem bun test ./tests/migrate-connection.integration.test.ts`.
Le test vérifie les refus sans cette racine et avec l’adresse `127.0.0.1`, puis exécute deux fois
la migration avec la racine. Sur une instance sans TLS, omettre `TEST_MIGRATION_CA` pour vérifier
le refus des modes qui imposent le chiffrement.

Tests propres au fork : `tests/proconnect.test.ts` (connexion ProConnect) et
`tests/postgres-agent-runner.integration.test.ts` (conversations conservées dans PostgreSQL).

**Test de bout en bout** (`bun run test:smoke`) : il exige un déploiement démarré et une session :

```sh
bash scripts/start.sh
export OPENBOT_SMOKE_COOKIE='better-auth.session_token=...'
bun run test:smoke
```

Le cookie est un identifiant : il reste dans l'environnement de l'exécution, jamais dans un fichier ou
un commentaire.

**Écran en direct** (`bun run test:live-screen`) : nécessite `cd agent-computer && bun install` et
Chromium ; ignoré sans `OPENBOT_LIVE_SCREEN=1`.

## Schémas de la documentation

Les schémas de `docs/assets/` sont générés, en version claire et sombre, par
`python3 scripts/schemas-doc.py` (Pillow et fontTools). Le script mesure chaque texte et s'arrête si
l'un dépasse de sa boîte. Modifier le script, pas les SVG.

## Liste de contrôle

- Des changements ciblés.
- Aucun identifiant, compte de service, donnée d'usager ou transcription dans le dépôt.
- Les comportements sensibles côté serveur, pas seulement dans le navigateur.
- Aucun nouvel appel sortant sans autorisation explicite et sans mise à jour du
  [guide du RSSI](guide/rssi.md).
- Mettre à jour la [configuration](configuration.md), l'[architecture](architecture.md), le
  [README](../README.md) et la page du [guide](guide/README.md) concernée.
