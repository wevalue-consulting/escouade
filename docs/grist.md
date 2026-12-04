<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Grist : installer, sauvegarder, restaurer

`docker/grist/` installe Grist pour une administration : une image figée, la connexion des
personnes par OIDC, gVisor, une sauvegarde quotidienne et sa restauration. Toute administration peut
la reprendre telle quelle ; ce qui est propre à une instance (adresses, secrets) va dans son `.env`.
Ce que Grist garantit, et ce qu'il faut vérifier, est dans le [guide du RSSI](guide/rssi.md#grist).

**État** : composition écrite, essai de bout en bout prêt (`docker/grist/essai.sh`), pas encore
joué sur une machine. Escouade n'appelle pas encore ce Grist : l'application Grist servie par
Escouade arrive avec [#88](https://github.com/wevalue-consulting/escouade/issues/88).

| Service | Image | Rôle |
|---|---|---|
| `grist` | `gristlabs/grist-oss:1.7.23`, épinglée par son empreinte | Grist (Apache-2.0), sous le runtime `runsc`. Formules dans le bac à sable gVisor de Grist. Écoute sur `127.0.0.1:8484` par défaut. |
| `sauvegarde` | `rclone/rclone:1.76.0`, épinglée par son empreinte | Copie des archives vers un S3 compatible, et retour. Ne tourne que lancé par `sauvegarder.sh` ou `restaurer.sh`. |

Volumes : `grist-donnees` (`/persist` : base d'accueil `home.sqlite3`, documents `docs/*.grist`)
et `grist-sauvegardes` (`/sauvegardes` : les archives).

## Installer gVisor

Une fois par machine, sans changer le runtime par défaut de Docker : `runsc` s'ajoute aux runtimes,
et seuls les conteneurs qui le demandent l'utilisent.

```sh
grep -qw xsave /proc/cpuinfo && echo "XSAVE présent" || echo "XSAVE absent : le bac à sable de Grist ne démarrera pas"
(
  set -e
  ARCH=$(uname -m)
  URL=https://storage.googleapis.com/gvisor/releases/release/20261130/${ARCH}
  cd "$(mktemp -d)"
  wget -q ${URL}/gvisor.tar.zstd ${URL}/gvisor.tar.zstd.sha512
  sha512sum -c gvisor.tar.zstd.sha512
  sudo tar --zstd -xf gvisor.tar.zstd -C /usr/local/bin
)
sudo cp -p /etc/docker/daemon.json /etc/docker/daemon.json.avant-runsc 2> /dev/null || true
sudo /usr/local/bin/runsc install
sudo systemctl reload docker
docker info --format '{{.DefaultRuntime}} {{json .Runtimes}}'
```

Attendu : `runc` en premier (le défaut ne change pas), et `runsc` dans la liste. `systemctl reload`
relit la configuration sans arrêter les conteneurs en service. `tar --zstd` demande le paquet
`zstd`.

## Démarrer

1. **Chez le fournisseur d'identité**, un client OIDC confidentiel pour Grist :
   - URI de retour : `<GRIST_URL>/oauth2/callback` ;
   - URI après déconnexion : `<GRIST_URL>/signed-out` ;
   - portées `openid email profile`.

   Grist refuse une personne dont le fournisseur ne dit pas l'adresse vérifiée (`email_verified`).
   Certains fournisseurs, comme Microsoft Entra ID, ne rendent pas ce champ : poser alors
   `GRIST_OIDC_SP_IGNORE_EMAIL_VERIFIED=true`, et c'est le fournisseur seul qui garantit les
   adresses.
2. **Dans `docker/grist/`** : `cp .env.example .env`, puis remplir `GRIST_URL`,
   `GRIST_SESSION_SECRET` (`openssl rand -hex 32`), `GRIST_ADMIN_EMAIL` et les trois
   `GRIST_OIDC_IDP_*`. Le fichier commenté dit le reste.
3. **Démarrer** :

   ```sh
   docker compose up -d --wait
   docker compose logs grist | grep 'gvisor check ok'
   ```

   Grist refuse de démarrer si son bac à sable gVisor ne s'initialise pas (voir Dépanner). Les
   images sont téléchargées une fois, avant le premier démarrage ; rien d'autre ne l'est ensuite.
4. **Le proxy TLS** de la machine sert `GRIST_URL` et renvoie vers `127.0.0.1:8484`, en transmettant
   les WebSockets (HTTP/1.1, en-têtes `Upgrade` et `Connection`). Grist n'est jamais exposé sans
   lui.
5. **L'administrateur** se connecte une première fois par OIDC avec `GRIST_ADMIN_EMAIL`. Il est
   l'administrateur de l'installation (**Panneau d'administration**, `/admin`) et le seul à pouvoir
   créer une organisation.

## L'organisation réservée à Escouade et son compte dédié

L'espace réservé à Escouade est une **organisation Grist** (site d'équipe), et le compte dédié n'est
membre que d'elle. Le compte dédié est un **compte de service** Grist : il n'a qu'une clé d'API, ne
se connecte pas à l'écran et n'existe pas chez le fournisseur d'identité. La règle de ce qu'on met
dans l'organisation est dans le [guide du RSSI](guide/rssi.md#grist).

L'administrateur crée sa clé d'API dans Grist (**Paramètres du profil → API**), puis, depuis une
machine qui atteint Grist :

```sh
GRIST=https://grist.ministere.fr
read -rs CLE_ADMIN        # la clé d'API de l'administrateur, collée sans écho
api() { curl -fsS -H "Authorization: Bearer $CLE_ADMIN" -H 'Content-Type: application/json' "$@"; }

# 1. L'organisation réservée (ou menu du compte → créer un site d'équipe). Rend son identifiant.
api -d '{"name": "Escouade", "domain": "escouade"}' "$GRIST/api/orgs"

# 2. Le compte de service, avec une date d'expiration. Rend son identifiant, son login
#    (…@serviceaccounts.invalid) et sa clé : la ranger tout de suite dans les secrets du
#    déploiement d'Escouade.
api -d '{"label": "Escouade", "description": "Clé de service pour Escouade", "expiresAt": "2027-12-31"}' \
  "$GRIST/api/service-accounts"

# 3. Membre éditeur de la seule organisation réservée.
api -X PATCH -d '{"delta": {"users": {"<login du compte>": "editors"}}}' "$GRIST/api/orgs/<id de l'organisation>/access"

# 4. Vérifier : avec la clé du compte, une seule organisation, `escouade`.
curl -fsS -H "Authorization: Bearer <clé du compte>" "$GRIST/api/orgs"
```

Les personnes qui travaillent dans ces documents y sont ajoutées par l'administrateur, depuis
l'organisation (**Gérer les membres**).

### Changer la clé du compte dédié

Seul l'administrateur qui a créé le compte de service peut changer sa clé.

```sh
api -X POST "$GRIST/api/service-accounts/<id du compte>/apikey"         # nouvelle clé ; l'ancienne est refusée aussitôt
api -X DELETE "$GRIST/api/service-accounts/<id du compte>/apikey"       # fuite : plus aucune clé valide
api -X PATCH -d '{"expiresAt": "2028-12-31"}' "$GRIST/api/service-accounts/<id du compte>"   # repousser l'expiration
api "$GRIST/api/service-accounts"                                        # les comptes, leur expiration, s'ils ont une clé
```

Après un changement, écrire la nouvelle clé dans la configuration du déploiement d'Escouade et le
redémarrer : entre les deux, les outils Grist d'Escouade échouent. Quand le faire : voir le
[guide du RSSI](guide/rssi.md#changer-la-clé-du-compte-dédié).

## Sauvegarder

`sauvegarder.sh` copie la base d'accueil et chaque document par l'API de sauvegarde de SQLite,
Grist en service, dans son conteneur et sous le même gVisor que lui (les verrous de SQLite ne
traversent pas sûrement deux bacs à sable gVisor). Chaque copie est vérifiée (`PRAGMA
integrity_check`) avant d'entrer dans l'archive `grist-AAAAMMJJTHHMMSSZ.tar.gz`, avec un manifeste
(version de Grist, taille et empreinte SHA-256 de chaque fichier).

- **Chaque jour**, par cron sur la machine :

  ```
  15 3 * * * /chemin/vers/docker/grist/sauvegarder.sh >> /var/log/grist-sauvegarde.log 2>&1
  ```

- **Conservée 30 jours** sur le volume `grist-sauvegardes` (`SAUVEGARDE_JOURS`) : chaque passage
  retire les archives plus anciennes.
- **Copiée vers un S3 compatible** si `SAUVEGARDE_S3_BUCKET` est écrit (avec
  `SAUVEGARDE_S3_ENDPOINT`, la région et la clé) : les archives de moins de 30 jours qui n'y sont
  pas encore. Rien n'y est jamais supprimé ni remplacé : donner à la clé les droits de lire, lister
  et déposer, **pas celui de supprimer**, et poser sur le bucket une règle de cycle de vie qui
  expire le préfixe (`grist/` par défaut) à 30 jours.
- **Sans destination S3, les sauvegardes restent sur le volume local**, sur la même machine que
  Grist : la perte de la machine emporte les deux. `envoyer` le dit à chaque passage.
- Une archive contient tous les documents et la base d'accueil, **clés d'API comprises** : la
  traiter comme un secret (guide du RSSI). Elle n'est lisible que par son propriétaire.

Lister : `docker compose exec grist python3 /opt/escouade/grist.py lister` (volume local),
`docker compose run --rm sauvegarde lister` (S3).

## Restaurer

```sh
./restaurer.sh grist-AAAAMMJJTHHMMSSZ.tar.gz
```

1. L'archive est prise sur le volume local, ou rapportée du S3.
2. Grist est arrêté.
3. L'archive est vérifiée avant de toucher aux données : rien d'autre que la base d'accueil, des
   documents `docs/*.grist` et le manifeste ; empreintes ; intégrité de chaque base.
4. Les données en place sont gardées dans `/persist/avant-restauration-<date>` (rien n'est
   effacé), puis celles de l'archive sont installées.
5. Grist redémarre. En cas d'échec après l'arrêt, il reste arrêté et le message dit où sont les
   données.

Vérifier (connexion, documents), puis retirer les anciennes données :

```sh
docker compose exec grist sh -c 'ls -d /persist/avant-restauration-*'
docker compose exec grist rm -rf /persist/avant-restauration-<date>
```

**Sur une machine neuve** : la composition et son `.env` (avec la destination S3), gVisor installé,
puis `./restaurer.sh <archive>`, qui démarre Grist sur les données rapportées.

Une archive se restaure dans la même version de Grist ou une plus récente, pas dans une plus
ancienne.

## Mettre à jour Grist

Par une PR : la nouvelle version et son empreinte dans `compose.yaml` et `essai/compose.yaml`
(`docker buildx imagetools inspect gristlabs/grist-oss:<version>` donne l'empreinte de l'index),
puis l'essai. Sur la machine : une sauvegarde, puis `docker compose up -d --wait`.

## Essayer

`essai.sh` joue tout, de bout en bout, sur une machine Linux avec Docker et `runsc` : images
téléchargées avant le démarrage, Grist démarré avec `--pull never` sur un réseau interne sans
sortie, sous `runsc`, avec un Keycloak et un S3 d'essai ; connexion OIDC ; organisation réservée,
compte de service et changement de sa clé ; bac à sable des formules (aucun fichier de `/etc`, pas
de réseau) ; `REQUEST` coupée ; sauvegarde, copie vers S3, restauration depuis S3. Projet Compose
`essai-grist`, aucun port publié, mémoire bornée, tout retiré à la fin (`docker compose down -v`).

```sh
bash docker/grist/essai.sh
```

## Dépanner

- **`gvisor check failed`** au démarrage de Grist : son bac à sable gVisor ne s'initialise pas.
  - Processeur sans `XSAVE` : pas de solution sur cette machine.
  - Bac à sable de Grist sous le runtime `runsc` (gVisor dans gVisor) : `GRIST_RUNTIME=runc`
    permet de le diagnostiquer. Les formules restent dans le bac à sable de Grist, mais le
    conteneur n'est plus isolé du noyau de l'hôte : ce n'est pas une configuration de service, et
    la garder est une décision du RSSI.
  - Jamais `GRIST_SANDBOX_FLAVOR=unsandboxed` : une formule lirait tous les documents et les
    secrets.
- **`Error initializing login middleware`** dans le journal : Grist n'a pas joint le fournisseur
  d'identité à son démarrage (il lit sa configuration à ce moment-là). Vérifier
  `GRIST_OIDC_IDP_ISSUER` (`<émetteur>/.well-known/openid-configuration` doit répondre depuis la
  machine), puis `docker compose restart grist`.
- **« email not verified »** à la connexion : voir l'étape 1 de Démarrer.
- **Clé de démarrage** (`BOOT KEY`) : Grist peut en écrire une dans son journal. Elle ouvre `/boot`
  en administrateur de l'installation : le journal se garde comme un secret. Si OIDC ne marche plus,
  l'administrateur reprend la main par `/boot`, depuis la machine : avec cette clé, ou avec une clé
  choisie, posée le temps du dépannage dans l'environnement du service `grist`
  (`GRIST_BOOT_KEY`, par un `compose.override.yaml`), puis retirée.
