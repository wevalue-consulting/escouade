# Déploiement

Escouade tient dans un seul conteneur, qui embarque l'application, l'API et le navigateur des
collègues IA, et peut embarquer sa propre base PostgreSQL.

Kubernetes n'est pas pris en charge aujourd'hui. Escouade se déploie en un conteneur, seul ou avec sa
base à côté, avec un seul serveur.

**Un seul serveur par base.** Le serveur ne sait pas partager ses conversations avec un autre : un
second serveur sur la même base refuse de démarrer (voir [Réplicas](#réplicas)). Plusieurs serveurs
sur une base, c'est [#13](https://github.com/wevalue-consulting/escouade/issues/13), renvoyée à plus
tard.

> Le serveur ne dépend plus de CopilotKit Intelligence : les conversations sont dans la base du
> déploiement, et le mode Intelligence est retiré du code (#31). Le chart Kubernetes d'OpenBot, qui
> installait Intelligence, est retiré du dépôt (#105). Voir le
> [plan de retrait](souverainete/plan-retrait-intelligence.md).

## Démarrer une instance

1. **Construire l'image** : `docker build -t escouade .`
2. **Écrire `.env`**, comme le dit le [README](../README.md#démarrer-en-local-essai) : `.env.example`, puis
   le profil souverain et vos valeurs. Sans fournisseur d'identité, ne pas reporter la section
   « Identité : ProConnect ». Trois lignes changent pour l'image :
   - `DATABASE_URL` : l'adresse de votre base, vue du conteneur. `localhost` y désigne le conteneur
     lui-même : cela vaut aussi pour `OPENAI_BASE_URL` avec un modèle local. `DATABASE_URL` est sans
     effet avec la base intégrée.
   - `TRUSTED_ORIGINS` : l'adresse où les personnes ouvrent Escouade, `http://localhost:3001` pour un
     essai. L'image sert l'application et l'API sur ce seul port. `http://localhost:3010`, dans
     `.env.example`, est l'adresse de l'application lancée par `scripts/start.sh` : gardée ici, elle fait
     revenir une personne déconnectée, ou refusée à la connexion, sur une page qui n'existe pas.
   - Avec un fournisseur d'identité, `OPENBOT_SERVICES` et la décision sur l'ordinateur (voir
     [Configuration requise](#configuration-requise)).
3. **Démarrer**, avec la base intégrée ou la vôtre. `127.0.0.1` réserve l'adresse à cette machine. Sans
   fournisseur d'identité, le garder : avec `OPENBOT_SINGLE_USER=true`, toute personne qui atteint le port
   est administratrice. Pour une mise à jour, arrêter l'ancien serveur avant de démarrer
   le nouveau : une base n'accepte qu'un serveur (voir [Réplicas](#réplicas)).

```sh
# Avec la base dans le conteneur. Les migrations s'appliquent au démarrage.
docker run -p 127.0.0.1:3001:3001 --env-file .env \
  -e EMBEDDED_POSTGRES=on -v escouade-data:/var/lib/postgresql escouade

# Ou avec une base existante : les migrations d'abord, à chaque nouvelle version aussi.
docker run --rm --env-file .env --entrypoint sh escouade \
  -c "cd /app/server && bun scripts/migrate.ts"
docker run -p 127.0.0.1:3001:3001 --env-file .env escouade
```

4. **Ouvrir** `http://localhost:3001`, se connecter s'il y a un fournisseur d'identité, passer les écrans
   de bienvenue, choisir un collègue IA et lui écrire. S'il ne répond pas, vérifier d'abord que
   `OPENAI_API_KEY` est remplie : une clé absente n'écrit aucune ligne. Puis chercher dans le journal du
   conteneur `model-unavailable` (modèle à changer), `model-credential-rejected` (clé refusée) ou
   `model-check-unreadable` (liste des modèles illisible). Voir la [configuration](configuration.md).

Sur une base existante sans les migrations, le serveur s'arrête en écrivant « Contrôle Grist impossible »,
même sans Grist (#2090) : lancer les migrations, puis redémarrer.

**Accords Grist en cours.** Avant la première mise à jour ou une bascule entre
`OPENBOT_SERVICES=instance` et des services nommés, suivez la
[procédure Grist](grist.md#avant-de-passer-du-mode-services-au-mode-instance-ou-inversement).
Si le serveur s'arrête avec `mode-grist-refuse`, vérifiez le mode d'origine avant de le relancer.

**Ordinateur de l'image tout-en-un.** L'image fournit un seul poste (`AGENT_COMPUTER_URL`). Si
`OPENBOT_SERVICES` nomme des services, configurez le superviseur (`COMPUTER_SUPERVISOR_URL`), ou
pour démarrer sans ordinateur, passez `-e AGENT_COMPUTER_URL=` à `docker run`. Cela efface
l'adresse fournie par l'image. Avec `OPENBOT_SERVICES=instance`,
le partage entre plusieurs personnes reste possible si l'exploitant pose `OPENBOT_SHARED_COMPUTER=true`.
Une commande lancée sur ce poste peut lire les fichiers et les sessions de toutes les personnes.
Voir le [guide du RSSI](guide/rssi.md#ce-quun-collègue-ia-peut-faire).

**La sortie réseau du terminal n'est pas fermée par l'image.** Le serveur, l'ordinateur et son
terminal y partagent un même espace réseau. Le filtre de l'ordinateur applique la politique réseau
de l'écran au navigateur et aux commandes qui passent par son proxy, mais une connexion directe d'une
commande (`curl --noproxy '*'`, socket brute) passe à côté. La fermer revient à la plateforme : une
règle de sortie du conteneur (pare-feu de l'hôte, groupe de sécurité, politique de sortie de
l'hébergeur), qui n'admet que les hôtes dont le déploiement a besoin. La composition
(`docker-compose.yml`, avec `--profile openbot`), elle, ferme la sortie de ses ordinateurs par un
réseau interne et un mandataire, `sortie`, qui n'admet que `SORTIE_HOTES` (#550). Voir
[la configuration](configuration.md), « Sortie réseau des ordinateurs, fermée par le réseau ».

Escouade ne publie pas d'image : elle se construit à partir du dépôt (les images de base Ubuntu et Node
sont tirées au moment de la construction). Pour un déploiement, pousser l'image dans le registre de
l'administration et la référencer par son empreinte (digest), pas par une étiquette mobile.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/deploiement-sombre.svg">
  <img src="assets/deploiement-clair.svg" alt="Un conteneur, avec un seul serveur : application et API sur le port 3001, Chromium non publié, PostgreSQL facultatif ; les routines et le nettoyage des pièces jointes sont à prévoir hors du conteneur." width="512">
</picture>

Avant la mise en service, prévoyez de [sauvegarder et restaurer la base](#sauvegarder-et-restaurer-la-base).

## Contenu de l'image

**Dedans :** l'application compilée, l'API et Chromium. Un seul port, 3001. Le navigateur écoute sur
4100 à l'intérieur du conteneur et n'est volontairement pas publié : il détient de vraies sessions.

**PostgreSQL, sur demande.** `EMBEDDED_POSTGRES=on` démarre une base dans le conteneur, crée la base et
l'extension `vector` au premier démarrage, et applique les migrations à chaque démarrage. Elle n'écoute
que sur l'interface locale.

Lui donner un volume sur `/var/lib/postgresql`, **le dossier parent, pas le dossier de données** : sur
la plupart des plateformes, le volume arrive avec un dossier `lost+found` et `initdb` refuse un dossier
non vide. Sans volume, un redéploiement emporte le registre d'audit.

Avec une base gérée, définir `DATABASE_URL` et laisser `EMBEDDED_POSTGRES` désactivé. L'extension
`vector` doit être disponible. Sur une installation neuve, le rôle de `DATABASE_URL` doit être celui
qui la crée : ne pas l'activer à l'avance en administrateur, sinon les migrations sont refusées faute
de droits (`42501`), quand `0010` la retire.

Pour vérifier le certificat de PostgreSQL avec une autorité privée, ajouter
`?sslmode=verify-full&sslrootcert=/certificats/racine.pem` à `DATABASE_URL`. Si l’adresse contient
déjà des paramètres, utiliser `&` à la place du `?`. Monter le fichier PEM en lecture seule au même
chemin dans le conteneur de migration et dans les services qui accèdent à la base. Le nom indiqué
dans l’adresse doit figurer dans le certificat du serveur. Avec Bun 1.4 ou ultérieur, la commande de
migration et le serveur vérifient la chaîne et le nom. Une autorité inconnue ou un nom incorrect
bloque la connexion. Le mode `require` chiffre sans vérifier l’identité du serveur et refuse une
connexion en clair. Réserver `disable` aux essais locaux sans TLS.

**Le registre d'audit, protégé après la première migration** (#549). Une fois la base migrée, le
registre se protège contre le compte de `DATABASE_URL` par les scripts de `server/sql/registre/`,
avec la même marche pour une base gérée, la composition et `EMBEDDED_POSTGRES=on` : voir
[Protéger le registre](guide/rssi.md#protéger-le-registre). Tant que ce n'est pas fait, le serveur
l'écrit au démarrage (`registre-non-protege`).

**pgvector 0.8 ou plus est requis** (#8). La migration `0105_rappel_par_sens` recrée l'extension
`vector`, retirée par `0010`, pour le rappel par sens des mémoires : une colonne de vecteurs sur
`personal_memories` et un index HNSW, dont la recherche filtrée par personne
(`hnsw.iterative_scan`) demande la version 0.8. L'image `pgvector/pgvector:pg17` de la composition
et de la CI n'a pas d'empreinte : elle suit la dernière version de pgvector. Les mémoires existantes
reçoivent leur vecteur après le démarrage, en tâche de fond ([guide de l'administrateur](guide/administrateurs.md#le-rappel-par-sens-des-mémoires)).

**`CREATE EXTENSION` demande un superutilisateur.** Comme `0000_schema.sql`, `0105` crée l'extension
si elle manque, et `vector` n'est pas « trusted » : il faut un superutilisateur, ou le rôle
équivalent d'une base gérée. Sur une instance déjà passée par `0010`, si le rôle de `DATABASE_URL`
ne l'est pas, la migration est refusée faute de droits (`42501`), le message la nomme, et rien n'est
appliqué. Un administrateur crée alors l'extension dans la base avant la mise à jour
(`CREATE EXTENSION vector;`), et la migration passe : l'extension existe déjà. L'image
`pgvector/pgvector` donne à `POSTGRES_USER` le rôle de superutilisateur : rien à faire.

**Vérifier pgvector sur un volume existant** (#1166). L'image intégrée fournit pgvector 0.8.7,
compilé pour PostgreSQL 16 à partir des [sources archivées par PostgreSQL](https://apt-archive.postgresql.org/).
Sur un volume neuf, la migration active cette version. Sur un volume déjà migré, remplacer l'image
change la bibliothèque disponible. La version SQL de l'extension reste celle du volume. Le message
`pgvector-verification-required` au démarrage de la base embarquée signale une version insuffisante,
absente ou impossible à vérifier. Le serveur peut répondre sur `/health` dans ces trois cas.

Avec une ancienne **bibliothèque** sans `hnsw.iterative_scan`, PostgreSQL peut ignorer le réglage
avec un avertissement, ou renvoyer le code 42602 quand la connexion a déjà chargé `vector`.
Une recherche filtrée peut alors rapporter moins de résultats, ou le rappel se limiter aux mots.
Le filtre par personne reste en place. Une recherche réussie avec une nouvelle bibliothèque
ne garantit pas que le catalogue SQL du volume est à jour.

[Contrôler la version et mettre à niveau un ancien volume à l'arrêt](pgvector.md)
avant de rouvrir le service. Sauvegarder et vérifier la restauration avant toute modification.

**Pas dedans :**

- **Le superviseur.** Il crée un conteneur par personne et exige la socket Docker, qu'aucune
  plateforme de conteneurs sans serveur ne fournit. Sans lui, tous les collègues IA partagent le même
  poste, chacun avec son profil et son dossier (`COMPUTER_SEPARATE_WORKSPACES`, allumé par défaut
  dès qu'un fournisseur d'identité ou une autorité d'organisation est configuré) : acceptable pour
  une équipe, pas comme frontière entre services.
- **Le planificateur de routines.** Le balayage est `bun scripts/fire-routines.ts` depuis
  `/app/server`, une passe puis sortie. Il doit être lancé par un ordonnanceur externe, avec
  l'environnement complet du serveur plus `SERVER_INTERNAL_URL` et `WORKER_SHARED_SECRET`. Sans lui,
  une routine est enregistrée mais ne se déclenche jamais. Voir [routines.md](routines.md).
- **Le nettoyage des pièces jointes en attente.** `bun scripts/cull-staged-attachments.ts`, une passe
  puis sortie, n'a besoin que de `DATABASE_URL`. Sans lui, une personne qui atteint 32 fichiers en
  attente ne peut plus rien joindre.

Pour lancer ces scripts dans un second conteneur de la même image, utiliser `--entrypoint sh` (voir
[Migrations](#migrations)).

## Dimensionnement

Mesuré sur l'image, un collègue IA, arm64.

| | Mesuré | Minimum | Recommandé |
|---|---|---|---|
| Mémoire | 409 Mo au repos, 548 Mo après une capture | **2 Go** | **4 Go** |
| vCPU | 3 à 6 % au repos, pics au rendu des pages | **1** | **2** |
| Disque | image de 1,4 Go | **4 Go** | 8 Go avec de la place pour `/workspace` |

Chaque page ouverte en parallèle ajoute 100 à 200 Mo. Ne pas configurer de mémoire partagée :
Chromium est lancé avec `--disable-dev-shm-usage`.

### Conversations en mémoire

Les conversations sont en base, entières. Le serveur en garde une partie en mémoire, dans les bornes
du runtime, fixées dans `server/src/index.ts`, sans variable pour les changer :

| Borne | Valeur |
|---|---|
| Conversations en mémoire, pour tout le serveur | 1 000 |
| Runs gardés en mémoire par conversation | 100 |
| Taille de l'historique en mémoire | 512 Mo |

Comptent toutes les conversations de toutes les personnes : les fils des sous-agents et des
consultations, et, dans une conversation à plusieurs, le fil de chaque collègue IA pour chaque
membre. Au-delà d'une borne, la conversation la moins récemment utilisée quitte la mémoire. Elle
reste en base, et le serveur la relit à sa prochaine lecture : la route des messages, la reprise du
flux, un nouveau message, `/api/threads` et les tours du serveur (validations, livraisons, résumés).
Le journal du serveur écrit une ligne par conversation retirée : « Conversation … retirée de la
mémoire du serveur : 1000 conversations en mémoire, borne de 1000 conversations atteinte. »

Au démarrage, le serveur ne remet en mémoire que les 1 000 conversations les plus récentes, chacune
avec ses 100 derniers runs ; un index sur `local_threads.updated_at` lui évite de parcourir toute la
table. Pour suivre le nombre de conversations de l'instance : `select count(*) from local_threads;`.

La suppression d'une conversation retrouve les fils de ses sous-agents par un index partiel sur le
lien que porte le premier run de chacun (`local_thread_runs_sous_fil_parent_idx`, migration
`0094_index_sous_fils`). Sa durée ne dépend plus du nombre de runs de l'instance, même pendant la
remise à zéro d'un collègue IA, qui supprime toutes ses conversations à la suite.

## Configuration requise

| Variable | |
|---|---|
| `DATABASE_URL` | PostgreSQL où ce rôle peut créer l'extension `vector`. Inutile avec `EMBEDDED_POSTGRES=on`. |
| Fournisseur d'identité | `PROCONNECT_CLIENT_ID`, `PROCONNECT_CLIENT_SECRET`, `PROCONNECT_DOMAIN`, avec `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET` et `INITIAL_ADMIN_EMAILS`. Voir le [guide de l'administrateur](guide/administrateurs.md). |
| `OPENBOT_SERVICES` | Dès que plusieurs personnes peuvent se connecter : les services de l'instance, séparés par des virgules, ou `instance` si elle forme un seul service. |
| Ordinateur des collègues IA | Dès que plusieurs personnes peuvent se connecter, l'image refuse de leur faire partager son poste sans le dire. Avec `OPENBOT_SERVICES=instance`, `OPENBOT_SHARED_COMPUTER=true` accepte ce partage. Sinon, un superviseur (`COMPUTER_SUPERVISOR_URL`), ou aucun ordinateur (`-e AGENT_COMPUTER_URL=`). |
| `KEY_ENCRYPTION_KEY` | 32 octets en base64 (`openssl rand -base64 32`). Absente, ou égale à l'ancienne clé d'exemple de `.env.example`, elle refuse le démarrage, avec ou sans `NODE_ENV` (#179). |
| Modèles | `OPENAI_BASE_URL=https://albert.api.etalab.gouv.fr/v1`, `OPENAI_API_KEY` (clé Albert), `COPILOTKIT_OPENAI_API=chat`, et `BOT_MODEL` : un modèle que votre clé propose et qui accepte les appels d'outils. |

`COMPUTER_TOKEN` est généré au démarrage s'il n'est pas défini.

**L'authentification est obligatoire.** Sans fournisseur d'identité, le déploiement refuse de démarrer.
`OPENBOT_SINGLE_USER=true` permet un déploiement ouvert sur un réseau privé, avec un avertissement ; il
est refusé si une adresse publique est configurée.

**Placer TLS devant.** Les cookies de session exigent `Secure`, et une page servie en `http://` hors de
`localhost` n'est pas un contexte sécurisé.

**Réseau de l'État.** Pour un déploiement sur le RIE, utiliser les domaines ProConnect RIE
(`fca.integ02.agentconnect.rie.gouv.fr` en intégration, `auth.agentconnect.rie.gouv.fr` en
production) et vérifier l'accès à Albert depuis ce réseau.

## Sauvegarder et restaurer la base

La base contient les conversations, les valeurs chiffrées du coffre, les validations et le
registre. **Avant la première utilisation**, confiez à un exploitant la sauvegarde et à un
second la vérification d'une restauration. Sans la clé `KEY_ENCRYPTION_KEY` d'origine, la
restauration peut réussir alors que le coffre est illisible. Conservez cette clé dans un
coffre indépendant de la machine, des archives et de la clé privée de déchiffrement age.
Gardez séparément la version de l'image, les réglages, les rôles et les droits à rétablir.

### Préparer une copie hors de la machine

Exemple pour PostgreSQL externe, sous Linux avec Bash, les outils de la même version
majeure que le serveur et [age](https://github.com/FiloSottile/age). L'exploitant monte
un stockage distant autorisé et privé sur `DEPOT` et fournit uniquement la clé publique
`DESTINATAIRE_AGE` à la tâche. Dans un environnement dédié, fixez `PGHOST`, `PGPORT`,
`PGUSER` et `PGDATABASE` pour la source. Vérifiez le nom du serveur et son certificat
pour une connexion distante. Utilisez un fichier de mots de passe protégé. Le rôle doit
pouvoir lire toutes les tables, y compris le registre. Aucun export n'est activé par défaut.

```bash
set -euo pipefail
umask 077
: "${PGHOST:?}" "${PGPORT:?}" "${PGUSER:?}" "${PGDATABASE:?}" "${DESTINATAIRE_AGE:?}"
export PGHOST PGPORT PGUSER PGDATABASE
mountpoint -q -- "${DEPOT:?}"
lot=$(mktemp -d "$DEPOT/escouade-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXXXX")
cd "$lot"
pg_dump --no-password --format=custom | age -r "$DESTINATAIRE_AGE" > base.age.part
mv base.age.part base.age
sha256sum base.age
```

Planifiez ce script chaque nuit et avant les migrations. Convenez d'une durée avec le
service. Par exemple, conserver une copie par jour pendant 30 jours expose à la perte
d'une journée de travail entre deux copies réussies. Faites appliquer la durée par le
stockage, avec protection contre l'effacement depuis l'hôte. Alertez sur toute erreur,
copie manquante ou trop ancienne.
N'acceptez que les lots complets. Conservez l'empreinte affichée dans le journal indépendant
de l'exploitant. Les fichiers de travail, les autres applications et leurs objets exigent
leurs propres sauvegardes. Pour un point de retour commun, suspendez les écritures et les
traitements sur l'ensemble concerné avant les copies.

### Rétablir une copie isolée

1. Reprenez un lot de confiance depuis le stockage distant. Comparez son empreinte au
   journal indépendant. Placez les 64 chiffres hexadécimaux attendus dans `EMPREINTE`.
   Une archive peut exécuter du code lors de la restauration.
2. Sur un **autre serveur isolé**, sans sorties vers les applications, préparez PostgreSQL
   avec la même version de pgvector disponible. Recréez les rôles, appartenances et espaces
   de tables de la source. [pg_dump](https://www.postgresql.org/docs/17/backup-dump.html)
   ne les inclut pas. Préparez les rôles du registre sans lancer les scripts de protection
   sur la base vierge. Vérifiez que l'encodage et les locales par défaut du serveur
   correspondent à la source ou adaptez les options de `createdb`.
3. Depuis le répertoire du lot, dans un environnement neuf sans configuration de la source,
   fixez `PGHOST`, `PGPORT` et `PGUSER` pour l'administration de ce serveur isolé,
   `PROPRIETAIRE` pour le rôle propriétaire de la base et `IDENTITE_AGE` pour le chemin
   de la clé privée. Vérifiez la cible avant d'exécuter ce bloc. La création s'arrête si
   le nom est déjà pris. Conservez les propriétaires et les droits des objets.

```bash
set -euo pipefail
: "${PGHOST:?}" "${PGPORT:?}" "${PGUSER:?}" "${PROPRIETAIRE:?}" "${IDENTITE_AGE:?}"
export PGHOST PGPORT PGUSER
test "$(sha256sum base.age)" = "${EMPREINTE:?}  base.age"
createdb --no-password --template=template0 --owner="$PROPRIETAIRE" escouade_reprise
age -d -i "$IDENTITE_AGE" base.age |
  pg_restore --no-password --exit-on-error --single-transaction --dbname=escouade_reprise
```

4. Au moindre échec, écartez la copie. Pour un nouvel essai, repartez d'une base vierge.
   Rétablissez les paramètres et droits **de la base** selon la configuration approuvée,
   y compris les restrictions de `PUBLIC`. Contrairement aux droits des tables, ils ne sont
   pas repris par cette commande. Par exemple, si le compte applicatif de la source est
   `escouade_app` avec les droits de `proteger.sql`, rétablissez-les sur la copie avec
   `GRANT CONNECT, TEMPORARY, CREATE ON DATABASE escouade_reprise TO escouade_app`.
   Vérifiez les migrations et [les protections du registre](guide/rssi.md#protéger-le-registre)
   sous le rôle applicatif.
5. **Avant de démarrer Escouade**, maintenez les sorties bloquées et les tâches planifiées
   suspendues. Comparez les accords et opérations en attente aux actions déjà réalisées
   dans les applications depuis la sauvegarde. Un courriel envoyé entre-temps reste envoyé.
   Une reprise peut commencer dès le démarrage du serveur. En cas de doute, gardez-le arrêté.
6. Sur la copie isolée, avec la même version d'Escouade et la clé du coffre correspondante,
   retrouvez un fil témoin et contrôlez une valeur fictive du coffre sans l'afficher.
   [pg_restore](https://www.postgresql.org/docs/17/app-pgrestore.html) ne vérifie pas cette
   clé. Pour une bascule, arrêtez l'ancienne instance et validez les accès, la perte
   éventuelle et le point de reprise avec le service avant de rouvrir.

Répétez l'essai avant ouverture, après chaque changement du dispositif puis à intervalles
réguliers. Notez le lot, les versions, la durée de reprise, la période non couverte et les
résultats sans secret ni contenu de conversation.

## Migrations

Avec `EMBEDDED_POSTGRES=on`, elles s'exécutent au démarrage. Avec une base externe, ce sont une étape
de mise en production, pas de démarrage : lancées par le serveur, deux démarrages rapprochés se
concurrenceraient. Le script de migration ne prend pas le verrou d'instance (voir [Réplicas](#réplicas)) :
il tourne à côté du serveur.

```sh
docker run --rm --env-file .env --entrypoint sh escouade \
  -c "cd /app/server && bun scripts/migrate.ts"
```

**`--entrypoint sh` est indispensable.** Le point d'entrée de l'image est `/init` (s6) ; sans
remplacement, la commande s'exécute après le démarrage de l'API et de Chromium, sur une base non
migrée. Utiliser `scripts/migrate.ts` et non `drizzle-kit migrate`, absent de l'image de production.

**Si la migration refuse avec « the migrator only runs migrations stamped after the row it reads »**,
la base a enregistré une migration plus récente que celle qu'on lui demande d'appliquer, et rien n'a été
appliqué. Recréer la base si elle est jetable ; sinon, appliquer à la main le SQL de chaque migration
citée et l'enregistrer :

```sql
insert into drizzle.__drizzle_migrations (hash, created_at)
values ('<sha256 de server/drizzle/<tag>.sql>', <valeur "when" de meta/_journal.json>);
```

**Si la migration est refusée faute de droits (`42501`)**, la connexion marche, mais le compte de
`DATABASE_URL` ne possède pas ce que la migration change : le registre protégé, ou une extension.
Rien n'a été appliqué. La marche à suivre est dans le guide,
[Une migration refusée faute de droits](guide/rssi.md#une-migration-refusée-faute-de-droits).

**Avant un retour de version**, [contrôlez la file des messages à l’arrêt](repli-messages.md).
Une ancienne version peut renvoyer une réponse déjà reçue ou ignorer une confirmation requise,
même si son script de migration réussit.

## Réplicas

**Un seul réplica du serveur par base.** Le verrou d'une conversation et les conversations en mémoire
sont dans le processus du serveur : deux serveurs sur la même base feraient tourner deux tours sur la
même conversation, et un message écrit par l'un n'apparaîtrait chez l'autre qu'à son redémarrage.
Plusieurs réplicas, c'est [#13](https://github.com/wevalue-consulting/escouade/issues/13), renvoyée à
plus tard ; elle remplacera le verrou ci-dessous.

**Le serveur le fait respecter.** Au démarrage, il prend dans PostgreSQL un verrou d'instance (un
verrou consultatif de session, sur une connexion qu'il garde ouverte, nommée
`escouade-verrou-instance` dans `pg_stat_activity`). Si un autre serveur le tient, il refuse de
démarrer : il écrit dans son journal une ligne `serveur-deja-lance` qui porte ce message, et sort
avec le code 78.

```
Un autre serveur Escouade tourne déjà sur cette base. Escouade ne prend en charge qu'un seul serveur par base (#13) : arrêtez l'autre, puis relancez celui-ci.
```

- **Dans l'image tout-en-un** (`Dockerfile` à la racine), le serveur est un service s6, que s6
  relance chaque fois qu'il sort. Sur le code 78, et sur lui seul, le script
  `docker/s6/s6-rc.d/api/finish` arrête le conteneur, qui sort avec ce même code : un second
  conteneur refusé s'arrête, il ne boucle pas. Si sa politique de redémarrage le relance
  (`--restart always`, plateforme qui relance tout conteneur arrêté), il refuse à nouveau tant que
  l'autre serveur tourne.
- **Le service `server` de `docker-compose.yml`** (image `server/Dockerfile`, sans s6) sort avec
  le code 78, et Docker le relance selon `restart: unless-stopped`, avec un délai qui double à
  chaque fois jusqu'à une minute : le refus se répète dans le journal tant que l'autre serveur
  tourne. Ce service ne peut pas avoir de second conteneur dans un même projet Compose (port de
  l'hôte fixe, pas de `scale`) : ce cas ne se présente qu'avec deux projets sur la même base.

- **Mise à jour.** Arrêter l'ancien serveur avant de lancer le nouveau. Docker Compose le fait de
  lui-même (`docker compose up -d` arrête l'ancien conteneur, puis crée le nouveau) : une mise à
  jour passe sans rien changer. Une plateforme qui démarre le nouveau conteneur avant d'arrêter
  l'ancien (déploiement « bleu-vert », mise à jour progressive) voit le nouveau refuser tant que
  l'ancien tourne.
- **Ce qui ne prend pas le verrou.** Les migrations (`scripts/migrate.ts`), le planificateur de
  routines (`scripts/fire-routines.ts`, `worker/`) et le nettoyage des pièces jointes
  (`scripts/cull-staged-attachments.ts`) tournent à côté du serveur, sur la même base.
- **Un serveur arrêté brutalement.** Le verrou tombe avec sa connexion : tout de suite si le
  processus s'arrête, même par `kill -9` ; au bout d'une minute environ si la machine ou le réseau
  tombe sans fermer la connexion (le serveur pose sur elle une détection de connexion morte : 30 s
  sans trafic, puis trois sondes à 10 s).
- **Si PostgreSQL redémarre**, la connexion du verrou tombe, et le verrou avec elle. Le serveur
  l'apprend aussitôt, écrit `verrou-instance-perdu` dans son journal, vide vers la base les
  conversations en attente d'écriture (5 s au plus), puis sort avec le code 1. Il vérifie aussi
  toutes les 10 s qu'il tient encore le verrou, et une vérification sans réponse en 15 s vaut
  perte. Dans l'image tout-en-un, s6 le relance environ une seconde plus tard, dans le même
  conteneur ; sous le service `server` de Compose, c'est Docker (`restart: unless-stopped`).
  Relancé, il reprend le verrou si PostgreSQL est revenu et que personne ne le tient ; si
  PostgreSQL n'est pas revenu, il sort à nouveau, en erreur, et est relancé ; si un autre serveur
  a pris le verrou entre-temps, il est refusé (code 78), et le conteneur tout-en-un s'arrête. À
  aucun moment deux serveurs ne tournent sur la base, aux 5 s de vidage près, pendant lesquelles
  le serveur qui a perdu le verrou ne fait qu'écrire ce qu'il avait en attente.
- **Connexion directe, ou répartiteur en mode session.** Un verrou de session tient à sa connexion :
  derrière un répartiteur de connexions en mode transaction (PgBouncer `pool_mode = transaction`),
  il ne tient pas. Donner au serveur une connexion directe à PostgreSQL, ou un répartiteur en mode
  session.
- **Les tours de l'ordinateur des collègues IA** (#837). Le serveur garde aussi ouverte une
  connexion `escouade-tour-du-siege`, où il prend un verrou consultatif par siège le temps d'une
  frappe ou d'une touche (voir [approvals.md](approvals.md#ce-qui-demande), les frappes et les
  touches d'un même siège). Aujourd'hui, c'est sa file en mémoire qui fait passer une à une les
  actions d'un siège, puisque le verrou d'instance refuse un second serveur ; le verrou par siège
  prépare plusieurs réplicas (#13). Une connexion de plus par serveur, et le même besoin d'une
  connexion directe ou d'un répartiteur en mode session. Si elle tombe, le serveur écrit
  `computer-seat-turn-connection-closed` dans son journal, et en rouvre une au tour suivant. Si la
  base ne répond pas quand il note où une frappe a laissé le focus, il écrit
  `computer-focus-note-failed`, et refuse Entrée ou Espace sans ref pour ce siège seulement (le
  collègue IA, et sur l'ordinateur partagé la personne pour qui il agit), jusqu'à un instantané
  demandé ensuite, ou jusqu'à une frappe faite, ou une touche par ref qui garde le focus, dont la
  note passe (#841, #846). Les autres sièges du même ordinateur ne sont pas touchés.

L'instantané de page sur lequel un collègue IA résout ses cibles est en base. Sans superviseur, le
serveur utilise le navigateur de son propre conteneur.

## Plateformes

- **Kubernetes** : non pris en charge aujourd'hui (voir l'introduction).
- **Cloud de confiance ou hébergement qualifié SecNumCloud** : recommandé pour les données sensibles.
  Le choix de l'hébergeur relève de l'administration.
- **Plateformes de conteneurs gérées** : prévoir au moins 2 Go de mémoire et un délai de requête long
  (l'écran en direct maintient une connexion ouverte). Fixer une seule instance du serveur, sans mise
  à l'échelle automatique, et une mise à jour qui arrête l'ancienne instance avant de démarrer la
  nouvelle (voir [Réplicas](#réplicas)) : une seconde instance refuserait de démarrer.

## Grist

Grist ne fait pas partie de l'image d'Escouade. `docker/grist/` l'installe à côté, en images
figées, avec la connexion des personnes par OIDC, gVisor et une sauvegarde quotidienne :
[grist.md](grist.md) dit comment le démarrer, le sauvegarder et le restaurer. La pile de
`docker/mcp/` n'est qu'un essai local, à ne pas déployer.

## Points d'attention

**Les images de navigateur ne contiennent que Chromium.** La version de Playwright doit rester alignée
sur `agent-computer/package.json`.

**Une CSP stricte exige une empreinte ou un nonce** : `app/index.html` exécute un petit script en ligne
qui choisit le thème, l'habillage et la langue avant le premier affichage. Un en-tête `script-src`
ajouté par un proxy doit l'autoriser par son empreinte :

```
'sha256-u+kkE+iScE+2frGs+3OwYYkr4LW2Uq+LDs7Nd7dpESM='
```

L'empreinte change avec le script : vérifiez-la à chaque mise à jour d'Escouade.
`app/tests/theme-preference.test.ts` échoue si cette page n'est plus à jour. Sans elle, le thème
clignote au chargement et la page n'est plus marquée en anglais quand la personne a choisi l'anglais.

**Escouade sert déjà une CSP en rapport seul** (#433) : chaque page part avec
`Content-Security-Policy-Report-Only: img-src 'self' data: blob:; media-src 'self' data: blob:`. Elle
ne bloque rien : le navigateur écrit dans sa console les images et les médias d'un autre hôte qu'elle
aurait refusés (voir le guide du RSSI, ligne « Images dans le texte »). Une politique ajoutée par un
proxy s'applique en plus, indépendamment : le navigateur applique chaque politique qu'il reçoit. Un
proxy qui remplace les en-têtes de la page doit garder celle-ci s'il veut garder le relevé.
