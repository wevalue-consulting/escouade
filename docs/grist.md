<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Grist : installer, sauvegarder, restaurer

`docker/grist/` installe Grist pour une administration : une image figée, la connexion des
personnes par OIDC, gVisor, une sauvegarde quotidienne et sa restauration. Toute administration peut
la reprendre telle quelle ; ce qui est propre à une instance (adresses, secrets) va dans son `.env`.
Ce que Grist garantit, et ce qu'il faut vérifier, est dans le [guide du RSSI](guide/rssi.md#grist).

**État** : essai de bout en bout réussi le 4/12/2026 sur une VM Linux d'essai
(`docker/grist/essai.sh`, résultat dans
[#87](https://github.com/wevalue-consulting/escouade/issues/87)). La sauvegarde chiffrée et le proxy
en conteneur ([#153](https://github.com/wevalue-consulting/escouade/issues/153)) sont venus après :
tenus par les tests, l'essai qui les joue n'a pas encore tourné. Escouade appelle ce Grist par son
application ([#88](https://github.com/wevalue-consulting/escouade/issues/88)), sur le réseau Docker
`grist` : voir [Brancher Grist](guide/administrateurs.md#brancher-grist). Sur ce réseau, l'image
tout-en-un d'Escouade n'offre à Grist que son port 3001 : son navigateur écoute 4100 sur
`127.0.0.1` seulement, écrit en dur dans l'image (`tests/s6-computer-loopback.test.ts`).

| Service | Image | Rôle |
|---|---|---|
| `grist` | `gristlabs/grist-oss:1.7.23`, épinglée par son empreinte | Grist (Apache-2.0). Formules dans le bac à sable gVisor de Grist, livré dans l'image. Conteneur sous `runc`, privilèges réduits. Écoute sur `127.0.0.1:8484` par défaut. Seul sur le réseau `grist` (`grist_grist`), que le serveur d'Escouade rejoint. |
| `sauvegarde` | `rclone/rclone:1.76.0`, épinglée par son empreinte | Copie des archives vers un S3 compatible, chiffrées par age si `SAUVEGARDE_AGE_DESTINATAIRES` est écrit, et retour. Ne tourne que lancé par `sauvegarder.sh` ou `restaurer.sh`. Sur le réseau par défaut, pas sur celui de Grist. |

Fichiers à ajouter seulement pour un [proxy en conteneur](#proxy-en-conteneur) : `proxy.yaml` et
`Caddyfile.exemple`.

Volumes : `grist-donnees` (`/persist` : base d'accueil `home.sqlite3`, documents `docs/*.grist`)
et `grist-sauvegardes` (`/sauvegardes` : les archives).

Le bac à sable gVisor des formules, le runtime `runc` et ses privilèges réduits, la connexion par
OIDC et tout ce que la spec 05 coupe sont écrits en dur dans `compose.yaml` : aucun réglage du
`.env` ni de la base de Grist ne les change (`tests/grist-compose.test.ts`). Seul un autre fichier
de composition le peut (un `compose.override.yaml`, ou un fichier nommé par `COMPOSE_FILE`) : c'est
l'affaire de qui administre la machine, et une décision du RSSI.

## Prérequis

- Linux, Docker et Docker Compose v2.
- Un processeur x86_64 avec `XSAVE` (Sandy Bridge ou plus récent), ou arm64 :
  `grep -qw xsave /proc/cpuinfo && echo "XSAVE présent"`.
- `ptrace` permis par le noyau d'un processus sur ses enfants, ce qui est le cas par défaut avec
  Docker : `cat /proc/sys/kernel/yama/ptrace_scope` rend `0` ou `1`, ou le fichier n'existe pas.

Rien d'autre à installer : le gVisor du bac à sable des formules est dans l'image de Grist. Le
runtime `runsc` n'est pas employé ([Pourquoi runc](#pourquoi-runc-et-pas-runsc)). Seule la
[sauvegarde chiffrée](#chiffrer-les-archives) demande `age` sur l'hôte (`apt install age`), et
l'[essai](#essayer) aussi.

## Démarrer

1. **Chez le fournisseur d'identité**, un client OIDC confidentiel pour Grist :
   - URI de retour : `<GRIST_URL>/oauth2/callback` ;
   - URI après déconnexion : `<GRIST_URL>/signed-out` ;
   - portées `openid email profile`.

   Grist refuse une personne dont le fournisseur ne dit pas l'adresse vérifiée (`email_verified`).
   Certains fournisseurs, comme Microsoft Entra ID, ne rendent pas ce champ : poser alors
   `GRIST_OIDC_SP_IGNORE_EMAIL_VERIFIED=true`, et c'est le fournisseur seul qui garantit les
   adresses.

   Grist ne sait pas restreindre la connexion à un domaine d'adresse : toute personne que le
   fournisseur authentifie entre. C'est donc le fournisseur qui ferme la porte. **Avec Entra ID**,
   dans l'application d'entreprise de Grist : **« Affectation obligatoire ? » à Oui**, puis affecter
   le groupe des personnes admises. Un compte de l'annuaire hors de ce groupe est refusé par Entra
   (`AADSTS50105`) avant d'arriver à Grist : l'affectation tient lieu du filtre de domaine que
   Grist n'a pas. Locataire unique, pour que les comptes d'autres annuaires ne soient pas reçus. À
   vérifier à l'installation avec un compte hors du groupe. Avec un autre fournisseur, chercher
   l'équivalent (un rôle ou un groupe exigé pour ce client) ; sans lui, toute personne qu'il
   authentifie entre dans Grist.
2. **Dans `docker/grist/`** : `cp .env.example .env`, puis remplir `GRIST_URL`,
   `GRIST_SESSION_SECRET` (`openssl rand -hex 32`), `GRIST_ADMIN_EMAIL` et les trois
   `GRIST_OIDC_IDP_*`. Le fichier commenté dit le reste. Ne jamais y poser `GRIST_BOOT_KEY`, même
   vide (voir [Clé de démarrage](#clé-de-démarrage)).
3. **Démarrer**, la première fois avec `premier-demarrage.yaml`, puis sans lui :

   ```sh
   docker compose -f compose.yaml -f premier-demarrage.yaml up -d --wait --wait-timeout 300
   docker compose up -d --wait --wait-timeout 300
   docker compose logs grist | grep -E 'gvisor check ok|OIDCConfig: initialized with issuer'
   ```

   Les deux lignes doivent sortir. Grist 1.7.23 ne démarre pas sur une base neuve quand les sites
   personnels sont fermés (« No example workspace available ») : `premier-demarrage.yaml` les ouvre
   le temps du premier démarrage, et la deuxième commande recrée Grist sites personnels fermés. Ne
   pas se connecter entre les deux. Ensuite, et après une restauration, toujours la deuxième
   commande seule.

   Grist ne démarre pas si son bac à sable gVisor ne s'initialise pas, ni s'il ne joint pas le
   fournisseur d'identité (voir Dépanner). Les images sont téléchargées une fois, avant le premier
   démarrage ; rien d'autre ne l'est ensuite.
4. **Le proxy TLS** de la machine sert `GRIST_URL` et renvoie vers `127.0.0.1:8484`, en transmettant
   les WebSockets (HTTP/1.1, en-têtes `Upgrade` et `Connection`). Grist n'est jamais exposé sans
   lui. Pour la [clé de démarrage](#clé-de-démarrage), **il retire l'en-tête `X-Boot-Key`** de
   chaque requête, **et refuse `/boot`** et ce qui suit, sans tenir compte de la casse, avec ou sans
   les préfixes que Grist retire avant de router (`/o/<organisation>/`, `/v/<version>/`,
   `/dw/<…>/`). Proxy dans un conteneur plutôt que sur l'hôte : voir
   [Proxy en conteneur](#proxy-en-conteneur). Avec Caddy sur l'hôte :

   ```
   grist.ministere.fr {
       @boot path_regexp (?i)^/((o|v|dw)/[^/]+/)*boot(/|$)
       respond @boot 404
       reverse_proxy 127.0.0.1:8484 {
           header_up -X-Boot-Key
       }
   }
   ```

   Avec nginx, dans le bloc `server` de Grist. L'en-tête se retire dans le `location /` même :
   nginx n'y reprend aucun `proxy_set_header` d'un niveau plus haut dès qu'il en contient un.

   ```
   location ~* ^/((o|v|dw)/[^/]+/)*boot(/|$) { return 404; }

   location / {
       proxy_pass http://127.0.0.1:8484;
       proxy_http_version 1.1;
       proxy_set_header Upgrade $http_upgrade;
       proxy_set_header Connection "upgrade";
       proxy_set_header Host $host;
       proxy_set_header X-Boot-Key "";
   }
   ```

   Vérifier depuis une autre machine :

   ```sh
   curl -s -o /dev/null -w '%{http_code}\n' <GRIST_URL>/boot           # 404
   curl -s -o /dev/null -w '%{http_code}\n' <GRIST_URL>/dw/x/boot/login # 404
   curl -s -H 'X-Boot-Key: x' <GRIST_URL>/api/orgs | grep -c 'invalid Boot key'   # 0
   ```

   Pour l'en-tête, c'est le contenu de la réponse qui compte, pas son code : sans le retrait, Grist
   répond aussi 401, avec `invalid Boot key`.
5. **L'administrateur** se connecte une première fois par OIDC avec `GRIST_ADMIN_EMAIL`. Il est
   l'administrateur de l'installation (**Panneau d'administration**, `/admin`) et le seul à pouvoir
   créer une organisation. Il crée sa clé d'API (**Paramètres du profil → API**), puis **retire la
   clé de démarrage** de la base et redémarre Grist :

   ```sh
   GRIST=https://grist.ministere.fr
   read -rs CLE_ADMIN        # la clé d'API de l'administrateur, collée sans écho
   api() { curl -fsS -H "Authorization: Bearer $CLE_ADMIN" -H 'Content-Type: application/json' "$@"; }

   api -X PATCH -d '{"envVars": {"GRIST_BOOT_KEY": null}}' "$GRIST/api/install/prefs"
   ```

   Puis, sur la machine :

   ```sh
   depuis="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
   docker compose restart grist && docker compose up -d --wait --wait-timeout 300 grist
   docker compose logs --since "$depuis" grist | grep -c 'BOOT KEY'    # 0 attendu
   ```

## Proxy en conteneur

Quand le proxy TLS tourne dans un conteneur (celui d'Escouade, par exemple) et non sur l'hôte,
`proxy.yaml` s'ajoute à `compose.yaml`. Il ne fait que trois choses (`tests/grist-compose.test.ts`) :

- un réseau `proxy` (`grist_proxy` pour Docker), où sont Grist et le proxy, seuls. Le proxy le
  rejoint comme réseau externe ; il n'entre pas dans le réseau `grist`, celui de Grist et du
  serveur d'Escouade ;
- plus de port publié sur l'hôte : seul le proxy joint Grist. Le dépannage par la clé de démarrage
  passe alors par `docker compose exec grist curl … http://127.0.0.1:8484` ;
- une étiquette, l'empreinte des scripts de sauvegarde montés dans Grist (voir plus bas).

Chaque commande de la composition doit le lire, `sauvegarder.sh`, `restaurer.sh` et la ligne cron
comprises : sinon `restaurer.sh` recréerait Grist sans le réseau du proxy. Par l'environnement, pas
par `.env` :

```sh
export COMPOSE_FILE=compose.yaml:proxy.yaml
export GRIST_EMPREINTE="$(cat sauvegarde/grist.py sauvegarde/s3.sh | sha256sum | cut -c1-16)"
docker compose up -d --wait --wait-timeout 300
```

```
15 3 * * * cd /chemin/vers/docker/grist && COMPOSE_FILE=compose.yaml:proxy.yaml ./sauvegarder.sh >> /var/log/grist-sauvegarde.log 2>&1
```

`Caddyfile.exemple` donne la configuration de Caddy en conteneur. Il demande **Caddy 2.8 ou plus
récent** (`log_skip`, et les champs de `format filter` sans bloc `fields`) : un Caddy plus ancien
refuse le fichier. Trois pièges, tenus par `tests/grist-compose.test.ts` :

1. **Pas de `handle` autour du refus de `/boot`.** Dans l'ordre des directives de Caddy, `respond`
   passe avant `reverse_proxy`, mais après `handle` : un bloc `handle { reverse_proxy grist:8484 }`
   (courant quand le même Caddy sert plusieurs sites) rend la main à Grist avant le refus, et
   `/boot` passe. Les deux directives se posent donc à plat dans le bloc du site :

   ```
   {$GRIST_HOST} {
       @boot path_regexp (?i)^/((o|v|dw)/[^/]+/)*boot(/|$)
       respond @boot 404
       reverse_proxy grist:8484 {
           header_up -X-Boot-Key
       }
   }
   ```

   Vérifier comme à l'étape 4 de Démarrer : `/boot` et `/dw/x/boot/login` rendent 404.
2. **Le journal ne garde jamais la clé de démarrage.** Elle peut passer dans le chemin (`/boot/…`),
   dans l'en-tête `X-Boot-Key`, dans le paramètre `boot-key` de `/admin?boot-key=…`, et dans le
   `Referer` de chaque requête de cette page. Caddy masque déjà `Authorization` et les cookies, pas
   ceux-là :

   ```
   log_skip @boot
   log {
       output stdout
       format filter {
           request>headers>X-Boot-Key delete
           request>headers>Referer delete
           request>uri query {
               delete boot-key
           }
           wrap console
       }
   }
   ```

   Le prix : les tentatives sur `/boot`, toutes refusées, ne laissent pas de trace. Avec nginx :
   `access_log off;` dans le `location` de `/boot`, et un `log_format` sans `$http_referer`, sans
   `$http_x_boot_key` et avec `$uri` plutôt que `$request_uri`.
3. **L'étiquette d'empreinte, pour que les fichiers modifiés soient relus.** Un montage se résout à
   la création du conteneur. Un fichier monté seul, comme le `Caddyfile`, remplacé par `git` ou une
   copie (nouveau fichier, même nom) n'est pas vu du conteneur, même après `caddy reload` ; un
   dossier remplacé (déploiement par lien symbolique `courant`, copie qui recrée `sauvegarde/`) non
   plus. Docker Compose ne recrée un conteneur que si sa configuration change : une étiquette
   portant l'empreinte des fichiers montés le fait recréer quand ils changent. Pour Grist, c'est
   `GRIST_EMPREINTE` de `proxy.yaml` ; pour Caddy, dans la composition qui le décrit :

   ```yaml
   services:
     caddy:
       volumes:
         - ./Caddyfile:/etc/caddy/Caddyfile:ro
       labels:
         escouade.caddy-empreinte: ${CADDY_EMPREINTE:-}
       networks: [default, grist_proxy]
   networks:
     grist_proxy:
       external: true
   ```

   avec `CADDY_EMPREINTE="$(sha256sum Caddyfile | cut -c1-16)"` dans l'environnement de
   `docker compose up`.

## L'organisation réservée à Escouade et son compte dédié

Sur une instance à services, créez **une organisation Grist et un compte de service par service**.
Le compte est éditeur de sa seule organisation. Pour ouvrir des documents à tous, créez une autre
organisation et son propre compte. Si un service utilise uniquement les documents communs,
l'organisation commune suffit pour ce service. Les personnes sans service y ont aussi accès.
Une personne rattachée à deux organisations retrouve les documents de chacune dans la liste.
Sur une instance historique, créez une seule organisation pour les données partagées par tous.

Le compte dédié est un **compte de service** Grist : il n'a qu'une clé d'API, ne
se connecte pas à l'écran et n'existe pas chez le fournisseur d'identité. La règle de ce qu'on met
dans l'organisation, et les limites de cette séparation, sont dans le
[guide du RSSI](guide/rssi.md#lespace-réservé-et-le-compte-dédié).

Le compte de service dépend de la personne qui le crée : elle seule change sa clé, et si son compte
est désactivé, la clé est refusée. **Le créer avec le compte d'un administrateur durable**, pas
celui d'une personne de passage. Toute personne connectée peut créer ses propres comptes de service :
Grist n'en réserve pas la création à l'administrateur.

Répétez la procédure ci-dessous pour chaque organisation. Remplacez le nom de l'exemple à chaque
création. Dans le gestionnaire de secrets du serveur Escouade, donnez à chaque clé son nom de
variable, par exemple `LASUITE_GRIST_CLE_FINANCES`. Reportez ces noms dans
`LASUITE_GRIST_SERVICES`. Le [guide d'administration](guide/administrateurs.md#brancher-grist)
donne un exemple complet.

Avec la fonction `api` de l'étape 5 de Démarrer, depuis une machine qui atteint Grist :

```sh
# 1. L'organisation réservée (ou menu du compte → créer un site d'équipe). Rend son identifiant.
api -d '{"name": "Escouade", "domain": "escouade"}' "$GRIST/api/orgs"

# 2. Le compte de service, avec une date d'expiration. Rend son identifiant, son login
#    (…@serviceaccounts.invalid) et sa clé : la ranger tout de suite dans les secrets du
#    serveur Escouade, dans la variable réservée à cette organisation.
api -d '{"label": "Escouade", "description": "Clé de service pour Escouade", "expiresAt": "2027-12-31"}' \
  "$GRIST/api/service-accounts"

# 3. Membre éditeur de la seule organisation réservée.
api -X PATCH -d '{"delta": {"users": {"<login du compte>": "editors"}}}' "$GRIST/api/orgs/<id de l'organisation>/access"

# 4. Vérifier : avec la clé du compte, une seule organisation, `escouade`.
curl -fsS -H "Authorization: Bearer <clé du compte>" "$GRIST/api/orgs"
```

Les personnes qui travaillent dans ces documents y sont ajoutées par l'administrateur, depuis
l'organisation (**Gérer les membres**).

Le nom d'une organisation (`domain`) compte au moins trois caractères. Dans
`LASUITE_GRIST_SERVICES`, écrivez ce nom, jamais `o-<nombre>` : Grist le lit comme l'identifiant
d'une organisation, qui peut être celle d'un autre service, et le serveur refuse de démarrer
([#1682](https://github.com/wevalue-consulting/escouade/issues/1682)). Ne partagez aucun document,
dossier ni membre entre les organisations de deux services : le compte de service qui le reçoit
lit alors bien plus que des lignes. Voir
[Un tableau commun à deux services](guide/rssi.md#un-tableau-commun-à-deux-services).

### Retrait des droits pendant une écriture

La boîte et la décision vérifient l'accès de la personne et du fil à l'organisation
de la demande. Le connecteur contrôle ensuite le document, la table et les colonnes
auprès de Grist. En mode services, il relit les droits du fil après ces lectures,
juste avant d'envoyer un ajout ou une modification. La perte du service concerné
bloque l'envoi même si une autre organisation reste accessible. Un changement
de mode, d'organisation ou de compte technique pendant la préparation bloque
également l'envoi. Si l'annuaire ne répond pas, l'écriture est bloquée.

Ce contrôle et l'écriture distante sont deux opérations distinctes. Un retrait ou
un arrêt après le départ de la requête ne peut pas l'annuler. Escouade conserve
le reçu et termine la vérification d'une modification déjà envoyée. Une personne
ayant perdu l'accès ne reçoit plus ce résultat. Si le reçu reste incertain, faites
contrôler les lignes dans Grist par une personne habilitée avant toute autre action.

### Vérifier le retrait du compte de service

Retirer une personne dans Escouade et retirer le compte de service dans Grist ont des
portées différentes. Le second retrait touche toutes les personnes qui utilisent ce compte.
Une modification des droits confirmée par Grist peut mettre du temps à prendre effet.

1. Suspendez les écritures et les reprises concernées. Avec l'administrateur, relevez les
   documents visés, les droits directs et ceux hérités de l'espace ou de l'organisation.
   Gardez un état de référence des lignes concernées.
2. Retirez le droit au niveau qui l'accorde, dans le périmètre convenu. Si le compte est
   éditeur de l'espace, retirer son seul droit direct sur le document peut lui laisser
   l'accès. Vérifiez aussi les droits directs après un retrait de l'organisation.
3. **Contrôlez en lecture seule** avec la clé du compte de service. Vérifiez son identité
   (`GET /api/profile/user`), puis le refus de la fiche du document connu
   (`GET /api/docs/<id>`), de ses lignes et de ses colonnes. Si le retrait porte sur
   toute l'organisation, vérifiez aussi son inventaire. En parallèle, l'administrateur
   doit toujours pouvoir relire le document. Une panne, une clé invalide ou un document
   introuvable ne prouvent pas le retrait.
4. Si un accès subsiste ou si le contrôle reste incertain, maintenez la suspension.
   Avant de reprendre, rapprochez l'état des lignes des écritures déjà parties et des
   validations en attente. Répétez les contrôles de lecture après redémarrage.

### Avant de passer du mode services au mode instance ou inversement

Certaines anciennes cartes ne permettent pas de distinguer un accord donné pour un service
d'un accord donné pour l'instance, même si l'organisation et la clé restent identiques.
Le serveur conserve le mode accepté dans la base principale d'Escouade. Il le vérifie avant
de démarrer les reprises, même quand le connecteur est désactivé.

- `instance` correspond à `OPENBOT_SERVICES=instance` ou à une personne seule sans service déclaré.
- `services` correspond à un ou plusieurs noms dans `OPENBOT_SERVICES`. Renommer ou réordonner
  ces services ne change pas de mode.

**Lors de la première mise à jour**, relevez le mode d'origine dans la configuration qui
a produit les accords. Si la base est neuve ou si le contrôle ne trouve aucune carte à traiter,
le serveur enregistre automatiquement le mode configuré. Sinon, il s'arrête et demande une
confirmation unique. Pour une base déjà initialisée, il accepte un redémarrage dans le même mode
sans recompter les cartes. À chaque changement, retour compris, il refuse de démarrer tant
que le contrôle n'est pas vide. Un refus (`mode-grist-refuse`, sortie 78) laisse le mode,
les décisions, les reçus et la file intacts. Suspendez les relances automatiques de l'hébergeur.

#### Ajouts de lignes et anciennes attentes sans preuve

Chaque nouvel accord d'ajout lie la proposition à son mode, à l'organisation sur
le serveur Grist configuré et à la destination vérifiée. Le serveur compare le
document, le dossier, la table et les colonnes avant d'écrire. Si l'accès change,
l'ancienne carte ne permet plus de décider. Une reprise ne renvoie pas les lignes
à Grist pour retrouver un reçu. Le reçu d'un autre mode reste privé, même quand
le document est toujours disponible dans le nouveau mode.

**Avant la mise à jour**, traitez les demandes d'ajout encore en attente dans leur
contexte d'origine, avec la personne habilitée et seulement si la destination a
pu être vérifiée. À défaut, suspendez la bascule. Les anciennes cartes d'ajout
ne contiennent pas la preuve individuelle nécessaire, y compris en mode instance.
La confirmation du mode d'origine ne leur attribue aucune destination. Après
mise à jour, les attentes sans preuve restent invisibles et indécidables. Un
accord ancien encore à exécuter ne peut plus autoriser d'ajout. Les décisions et
les reçus sont conservés. Une carte déjà traitée sans preuve ne peut donner lieu
qu'à la mention neutre décrite ci-dessous.

Pour compter les anciennes cartes sans lire les valeurs métier, sur la base
principale et dans les conditions d'arrêt décrites plus bas, exécutez cette
requête en lecture seule.

```sql
SELECT status, count(*) AS ajouts_sans_preuve
FROM approval_requests
WHERE action->>'toolRef' = 'grist/add_records'
  AND NOT (action ? 'gristAddScope')
GROUP BY status;
```

Le décompte inclut les cartes terminées. Seul le contrôle de bascule ci-dessous
tient compte des reprises en file et fait foi pour le redémarrage dans un autre
mode. Si une ancienne attente (`pending`) reste indécidable, gardez le mode
d'origine. Seul l'exploitant peut [clore un ancien ajout](#clore-un-ancien-ajout)
abandonné. Ne modifiez ni la base ni la file à la main.
Laissez le changement de mode suspendu tant que le contrôle n'est pas à zéro.

#### Anciennes modifications déjà traitées

La confirmation d'origine ne permet pas de retrouver la provenance des cartes déjà
terminées ou refusées. Escouade ne restitue plus les données de ces anciennes modifications
lorsqu'il ne peut établir ni leur organisation de service, ni leur création en mode instance.
Cette protection s'applique aussi aux installations qui n'ont jamais changé de mode.
Elle concerne la boîte de l'auteur et le rejeu de l'appel initial. Les cartes, décisions,
reçus et traces restent intacts dans la base.

Les nouvelles propositions enregistrent leur mode instance ou l'empreinte de leur
organisation de service. Les demandes encore en cours restent soumises au contrôle du mode
d'origine. Pour les anciennes demandes déjà traitées sans preuve individuelle, la boîte
ne reçoit que leur nombre parmi les 100 dernières demandes de la personne. Elle peut
afficher « Ancienne demande Grist, détails indisponibles » sans identifiant, date,
valeur ni action. Une clôture par l'exploitant reste invisible et ne compte pas.
Le fil conserve l'étape et les messages de la personne. Lors de la relecture ou d'une
reconnexion, les arguments bruts et les reçus des ajouts et modifications sont masqués.
Une attente laisse un marqueur dans le fil. L'instantané de reprise et les
réponses aux interruptions restent côté serveur, y compris si un autre outil
réutilise l'historique de la conversation. Les détails accessibles proviennent
de la carte de validation, après contrôle des droits.
Cette protection n'efface pas un texte que la personne a elle-même saisi.

Si un résultat manque, vérifiez la ligne dans Grist avec la personne habilitée et
consultez le registre avant toute autre action. Ne relancez pas la modification pour
reconstituer l'historique. Une ancienne version peut réafficher ces données après un
retour en arrière.

#### Contrôle à l'arrêt

1. Bloquez les nouvelles demandes et décisions, puis arrêtez tous les serveurs et processus
   d'Escouade qui peuvent créer ou reprendre des actions. Gardez PostgreSQL disponible.
2. Depuis la racine du dépôt avec les dépendances installées, utilisez le `DATABASE_URL`
   du serveur, fourni par le gestionnaire de secrets. Vérifiez qu'il désigne **la base principale
   d'Escouade** et que le compte voit toutes les lignes de `approval_requests` et `work_items`.
   Pour la base embarquée, démarrez uniquement PostgreSQL sur le volume existant, avec la
   même version de PostgreSQL, sans lancer l'API ni ouvrir de port public.
   Exécutez cette commande sans passer l'adresse en argument.

   ```sh
   bun --no-env-file server/scripts/verifier-bascule-grist.ts
   ```

3. **Seul le code de sortie 0 avec `total` à zéro permet de changer de mode.** Changez alors la
   configuration avant de redémarrer les serveurs. Si les traitements repartent entre-temps,
   recommencez le contrôle à l'arrêt.

Le script travaille en lecture seule, sans appel à Grist. Il compte chaque carte d'ajout ou de
modification encore ouverte, ancienne ou récente, une seule fois. Les compteurs peuvent se
recouper. Une carte close ou refusée ne compte que si sa reprise reste en file. Par précaution,
même les cartes récentes dont le service est connu peuvent suspendre la bascule. Une carte dont
l'outil est illisible empêche de conclure, même si elle concerne un autre connecteur.

| Code | Conduite à tenir |
|---|---|
| 0 | Aucune carte bloquante sur la base interrogée. |
| 1 | Gardez le mode actuel. Examinez avec les personnes habilitées les demandes en attente (`attentes`), les décisions enregistrées (`accords`) et les reprises non terminées (`reprises`). |
| 2 ou contrôle interrompu | Reportez la bascule. Vérifiez la connexion, la base, les droits de lecture et les cartes illisibles avec l'exploitant. |

Un accord consommé sans reçu (`sansRecu`) peut déjà avoir produit une écriture. Un résultat
enregistré (`avecRecu`) peut aussi signaler un échec. Vérifiez la ligne dans Grist et les reçus
avec la personne concernée. Conservez les décisions, les reçus et la file. Ne modifiez pas les
tables à la main et ne relancez aucune action pour faire baisser les compteurs. Si l'origine
d'un accord ou l'issue de l'écriture reste incertaine, laissez la bascule suspendue et convenez
du traitement avec l'exploitant **avant toute reprise** dans le mode initial. Une fois les cas
réglés, refaites le contrôle à l'arrêt.

#### Repérer les ajouts bloquants avant une mise à jour

Dans les mêmes conditions d'arrêt, lancez le contrôle depuis la version à installer,
avant de démarrer ses traitements. Utilisez la base principale et gardez le mode d'origine.

```sh
bun --no-env-file server/scripts/verifier-bascule-grist.ts --ajouts
```

Le rapport garde les mêmes compteurs et codes de sortie. Il ajoute un objet `ajouts` limité
aux cartes qui bloquent la bascule. Les décisions déjà traitées sans reprise en file
n'y figurent plus. **Seul le total général fait foi.** Par exemple, `ajouts.total` peut
être à zéro alors qu'une modification reste à traiter.

| Dans `ajouts` | Lecture |
|---|---|
| `total` | Nombre d'ajouts bloquants, chaque carte comptée une fois. |
| `perimetreAControler` | Le champ `gristAddScope` existe, y compris si sa valeur est nulle ou invalide. Le diagnostic ne vérifie ni cette preuve ni les droits actuels. |
| `sansPerimetre.attentes` | Ajouts en attente sans ce champ, sans décision, date de traitement, reçu ni trace de reprise dans la file. |
| `sansPerimetre.decisions` | Ajouts sans ce champ avec une décision enregistrée, y compris un refus dont la reprise est en cours. |
| `sansPerimetre.incertaines` | Autres ajouts sans ce champ, par exemple une attente avec trace de traitement. |
| `sansPerimetre.reprises` | Parmi les décisions et les cas incertains, cartes avec reprise non terminée. Ne les additionnez pas une seconde fois. |

Si une attente sans périmètre subsiste, suspendez la mise à jour. Avec la personne habilitée,
vérifiez si elle peut encore la traiter dans la version et le contexte d'origine. Une fois la
nouvelle version installée, cette carte peut ne plus être accessible pour un refus.
Aucun de ces compteurs n'autorise une clôture. Utilisez le diagnostic propre aux
[anciens ajouts](#clore-un-ancien-ajout). En cas de doute, conservez la sauvegarde
et les traitements à l'arrêt.

#### Confirmer une seule fois le mode d'origine

Uniquement si le serveur le demande ou avant son premier démarrage sur une base historique
avec des cartes en cours, utilisez la même base et le même arrêt que ci-dessus. Vérifiez
l'origine des cartes avec l'exploitant. **Si elle est incertaine ou si plusieurs modes ont
déjà servi pour ces cartes, ne confirmez rien.** Une mauvaise confirmation pourrait autoriser
la reprise d'un accord dans le mauvais contexte.

Si les cartes proviennent du mode services, exécutez la commande suivante. Si elles proviennent
du mode instance, remplacez `services` par `instance`. Indiquez le mode **d'origine**, même
si vous avez déjà préparé une autre configuration.

```sh
bun --no-env-file server/scripts/confirmer-mode-grist.ts services
```

La commande prend le verrou du serveur et écrit uniquement le mode initial. Elle ne lance
aucune reprise. Elle refuse un serveur actif, un mode déjà enregistré ou un contrôle vide.
En cas de refus, gardez les traitements arrêtés et vérifiez le diagnostic. Après succès,
rétablissez la configuration d'origine et ne redémarrez qu'une fois les reprises autorisées.
Le démarrage normal peut traiter immédiatement les accords en file. Pour changer ensuite
de mode, refaites le contrôle à l'arrêt.

#### Clore un ancien ajout

En mode instance comme en mode services, l’exploitant peut clore **une ancienne demande
d’ajout abandonnée** que son auteur ne peut plus refuser. La clôture est définitive.
Sauvegardez la base et la configuration. Gardez le serveur et les traitements arrêtés
pendant toute la procédure. Vérifiez le déploiement, la base principale et le mode
d’origine enregistré. S’il manque, suivez la procédure de confirmation ci-dessus.

Fournissez au processus le `DATABASE_URL` du serveur avec le nom de la base principale
et `OPENBOT_SERVICES` d’origine (`instance` ou liste de services). Le compte de maintenance
doit pouvoir lire toutes les lignes du schéma `public`, verrouiller les tables, clore la
demande et inscrire la trace. Depuis la racine du dépôt, lancez le diagnostic en lecture seule.

```sh
bun --no-env-file server/scripts/clore-ajout-grist.ts --diagnostic
```

La liste `attentes` contient uniquement la date UTC et une référence par demande éligible.
L’empreinte doit correspondre à un ancien ajout sans preuve de destination, même si le mode
avait déjà été enregistré lors de la demande. Toute trace de décision, de consommation,
de reçu ou de reprise, même terminée, exclut la demande. Faites confirmer son abandon.
En cas de doute sur son identité, gardez la bascule suspendue.

Remplacez `REFERENCE` par les 64 caractères de la référence choisie sur cette même base.
Gardez les traitements arrêtés et vérifiez ensuite le contrôle général.

```sh
bun --no-env-file server/scripts/clore-ajout-grist.ts --clore REFERENCE
bun --no-env-file server/scripts/verifier-bascule-grist.ts --ajouts
```

Le code 0 de la clôture et la référence dans `cloturee` confirment l’enregistrement
de la clôture et de sa trace `approval.withdrawn` dans une même transaction. Aucun appel
à Grist, aucune reprise et aucune décision au nom de l’auteur. La demande reste masquée
dans les deux modes. En cas de refus (code 2) ou d’interruption, vérifiez le journal
puis refaites le diagnostic. Une référence déjà utilisée est refusée. Seul le contrôle
général avec le code 0 et `total` à zéro permet de changer de mode.

#### Clore une ancienne demande devenue inaccessible en mode services

Certaines anciennes demandes de **modification** n’indiquent pas l’organisation Grist.
En mode services, même leur auteur ne peut plus les consulter ni les refuser. Si la personne
souhaite toujours la modification, une nouvelle proposition équivalente, vérifiée et demandée
dans le même fil peut remplacer cette attente. Ne provoquez jamais une écriture pour
débloquer la bascule.

Quand la demande a été abandonnée, **seul l’exploitant, à l’arrêt**, peut la clore avec la
procédure suivante. La clôture est définitive. Sauvegardez la base et la configuration,
puis appliquez le contrôle à l’arrêt décrit plus haut et gardez les traitements arrêtés.
Vérifiez dans l’historique de déploiement que les cartes en cours proviennent du mode services
et que ce mode a été confirmé comme indiqué ci-dessus. La date de création et l’empreinte de
l’action seules ne prouvent pas le mode d’origine. En cas de doute, gardez la bascule suspendue.

1. Fournissez au processus le `DATABASE_URL` du serveur avec le nom de la base principale
   et le `OPENBOT_SERVICES` **d’origine**. Vérifiez aussi l’hôte et le déploiement, car deux
   installations peuvent avoir des copies identiques de la même base. Utilisez le schéma
   standard `public` et le compte de maintenance habilité à lire toutes les lignes, verrouiller
   les tables, clore la demande et inscrire sa trace. Aucune clé Grist n’est nécessaire.
2. Depuis la racine du dépôt, lancez le diagnostic en lecture seule.

   ```sh
   bun --no-env-file server/scripts/clore-attente-grist.ts --diagnostic
   ```

   Chaque entrée de `attentes` contient uniquement la date UTC et une référence opaque.
   Rapprochez la date des éléments d’exploitation et faites confirmer l’abandon de cette
   demande précise. Si plusieurs demandes restent possibles, ne choisissez pas au hasard.
   La commande écarte notamment les demandes récentes ou mal formées, celles liées à un
   traitement et toute trace de décision, consommation, résultat ou reprise, même terminée.
3. Pour **une seule** demande identifiée sans ambiguïté, remplacez `REFERENCE` par les
   64 caractères de sa référence, sur le même déploiement, sans redémarrage intermédiaire.

   ```sh
   bun --no-env-file server/scripts/clore-attente-grist.ts --clore REFERENCE
   ```

   Le code 0 et la référence dans `cloturee` indiquent le succès. La demande et la trace
   `approval.withdrawn` de l’exploitant sont enregistrées ensemble. La personne ne reçoit
   aucune décision à son nom. Une marque interne conserve la provenance de cette attente.
   La carte reste masquée dans les deux modes, même après une bascule. Le même appel ne
   peut plus relire la ligne. Conservez une version qui prend en charge cette clôture.
   La commande n’appelle pas Grist, ne lance aucune reprise et ne
   change ni les accords, ni les reçus, ni le mode enregistré.
4. En cas de refus (code 2) ou d’interruption, vérifiez l’arrêt, les droits, la configuration
   et le journal avant de refaire le diagnostic. Une référence déjà traitée ou devenue
   obsolète est refusée. N’éditez pas la base. **Même si la liste est vide**, refaites
   `bun --no-env-file server/scripts/verifier-bascule-grist.ts`. Seul ce contrôle avec
   le code 0 et `total` à zéro permet de changer de mode.

#### Retour à une ancienne version ou restauration

Sauvegardez ensemble la base complète, y compris `enterprise_settings` (clé
`grist_approval_mode`), les demandes et la file, et conservez la configuration correspondante.
Après restauration à l'arrêt, vérifiez que le mode de la sauvegarde correspond bien à celui
des cartes. Rapprochez les reçus des écritures effectives dans Grist depuis la sauvegarde
avant toute reprise. Une sauvegarde antérieure au contrôle peut demander la confirmation
initiale. En cas de valeur illisible ou incohérente, gardez les traitements arrêtés et
retrouvez une sauvegarde cohérente avec l'exploitant. Ne supprimez pas la clé.

Une ancienne version ignore ce contrôle. Vérifiez sa compatibilité avec la base et gardez
le dernier mode accepté pendant toute son utilisation. Avant de revenir à la version protégée,
refaites le contrôle à l'arrêt et vérifiez l'historique de configuration. Si le mode a changé
entre-temps, la clé peut être périmée même si elle correspond au mode prévu. Ne redémarrez
alors qu'avec un contrôle vide et après vérification des écritures avec l'exploitant.

### Changer la clé du compte dédié

Seule la personne qui a créé le compte de service peut changer sa clé.

```sh
api -X POST "$GRIST/api/service-accounts/<id du compte>/apikey"         # nouvelle clé ; l'ancienne est refusée aussitôt
api -X DELETE "$GRIST/api/service-accounts/<id du compte>/apikey"       # fuite : plus aucune clé valide
api -X PATCH -d '{"expiresAt": "2028-12-31"}' "$GRIST/api/service-accounts/<id du compte>"   # repousser l'expiration
api "$GRIST/api/service-accounts"                                        # les comptes, leur expiration, s'ils ont une clé
```

Après un changement, remplacez la clé dans la variable de cette organisation, puis redémarrez
Escouade. En mode historique, cette variable est `LASUITE_GRIST_API_KEY`. Jusqu'au redémarrage,
les appels qui utilisent l'ancienne clé échouent. Quand le faire : voir le
[guide du RSSI](guide/rssi.md#changer-la-clé-du-compte-dédié).

## Sauvegarder

`sauvegarder.sh` copie la base d'accueil et chaque document, copies de travail (forks) comprises,
par l'API de sauvegarde de SQLite, Grist en service, dans son conteneur : SQLite y voit les verrous
de Grist, quel que soit le runtime. La copie avance par
pas de 1024 pages, comme Grist copie ses propres bases : Grist continue d'écrire pendant ce temps.
Chaque copie est vérifiée (`PRAGMA integrity_check`) avant d'entrer dans l'archive
`grist-AAAAMMJJTHHMMSSZ.tar.gz`, avec un manifeste (version de Grist, taille et empreinte SHA-256 de
chaque fichier).

- **Chaque jour**, par cron sur la machine :

  ```
  15 3 * * * /chemin/vers/docker/grist/sauvegarder.sh >> /var/log/grist-sauvegarde.log 2>&1
  ```

- **Conservée 30 jours** sur le volume `grist-sauvegardes` (`SAUVEGARDE_JOURS`) : chaque passage
  retire les archives plus anciennes.
- **Copiée vers un S3 compatible** si `SAUVEGARDE_S3_BUCKET` est écrit (avec
  `SAUVEGARDE_S3_ENDPOINT`, la région et la clé) : les archives de moins de 30 jours qui n'y sont
  pas encore. `rclone` n'y supprime ni ne remplace rien (`--immutable`), mais une clé qui peut
  déposer peut aussi écraser un objet du même nom. Sur le bucket :
  - le **versionnage**, ou un verrou d'objet (Object Lock), pour qu'un objet écrasé reste
    récupérable ;
  - une clé qui peut lire, lister et déposer, **pas supprimer** ;
  - une règle de cycle de vie qui expire le préfixe (`grist/` par défaut) à 30 jours, **versions
    anciennes comprises**.
- **Sans destination S3, les sauvegardes restent sur le volume local**, sur la même machine que
  Grist : la perte de la machine emporte les deux. `envoyer` le dit à chaque passage.
- Une archive contient tous les documents et la base d'accueil, **clés d'API comprises**, et la clé
  de démarrage si elle n'a pas été retirée : la traiter comme un secret (guide du RSSI). Elle n'est
  lisible que par son propriétaire. Sans chiffrement, elle part **en clair** vers S3.

Lister : `docker compose exec grist python3 /opt/escouade/grist.py lister` (volume local),
`docker compose run --rm sauvegarde lister` (S3, archives en clair et chiffrées).

### Chiffrer les archives

Recommandé dès qu'il y a une destination S3. Avec `SAUVEGARDE_AGE_DESTINATAIRES`, chaque archive
part vers S3 chiffrée par [age](https://age-encryption.org) vers ces clés publiques, sous le nom
`grist-AAAAMMJJTHHMMSSZ.tar.gz.age`, et **jamais en clair** : `envoyer` refuse alors de copier une
archive en clair, et `envoyer-chiffre` refuse ce qui n'est pas un fichier age.

1. **Sur chaque poste qui pourra restaurer** (au moins deux, pour qu'une clé perdue ne rende pas
   les archives illisibles) : `age-keygen -o cle-grist.txt`. La ligne `# public key: age1…` donne la
   clé publique. **La clé privée reste sur ce poste**, ou dans un coffre : jamais sur la machine de
   Grist, jamais dans un dépôt, jamais dans un `.env`.
2. **Dans `.env`** : `SAUVEGARDE_AGE_DESTINATAIRES=age1…,age1…`, les clés publiques séparées par des
   virgules. Une clé publique n'est pas un secret. Une valeur qui n'est pas une clé `age1…` (une clé
   privée collée par erreur, par exemple) arrête la sauvegarde, sans rien envoyer.
3. **Sur la machine de Grist** : `apt install age`. Le chiffrement se fait sur l'hôte : l'archive
   sort du conteneur de Grist par un tube vers `age`, n'est jamais écrite en clair hors du volume,
   et seule sa forme chiffrée passe par un fichier temporaire, retiré après l'envoi. Sans `age`,
   `sauvegarder.sh` échoue et rien ne part.

Chaque passage chiffre et envoie les archives du volume local qui ne sont pas encore sur S3, comme
la copie en clair : un envoi manqué est rattrapé le lendemain. `sauvegarder.sh` sort en erreur si
une étape échoue, et si l'archive du jour n'est pas sur S3, chiffrée, à la fin du passage. Un passage
interrompu par un signal retire son dossier temporaire (chiffré seulement) ; un `deposer` interrompu
peut laisser sur le volume un `.depot-grist-….tar.gz` partiel, que la sauvegarde suivante retire. Le volume local garde les archives en
clair, sur la même machine que les données de Grist. Les archives envoyées en clair avant le
chiffrement restent sur S3 jusqu'à leur expiration par la règle de cycle de vie : les supprimer à la
main si elles ne doivent pas attendre 30 jours.

## Restaurer

```sh
./restaurer.sh grist-AAAAMMJJTHHMMSSZ.tar.gz
```

1. L'archive est prise sur le volume local, ou rapportée du S3.
2. Elle est vérifiée, Grist encore en marche : rien d'autre que la base d'accueil, des documents
   `docs/*.grist` et le manifeste ; empreintes ; intégrité de chaque base ; faite par la même
   version de Grist que l'image, ou une plus ancienne. Une archive refusée n'arrête pas Grist.
3. Grist est arrêté. L'archive est vérifiée de nouveau, les données en place sont gardées dans
   `/persist/avant-restauration-<date>` (rien n'est effacé), puis celles de l'archive sont
   installées.
4. Grist redémarre, en cinq minutes au plus. Il ne redémarre pas tant que le fournisseur d'identité
   est injoignable (voir Dépanner) : `restaurer.sh` échoue alors, données de l'archive en place.

Vérifier (connexion, documents), puis retirer les anciennes données :

```sh
docker compose exec grist sh -c 'ls -d /persist/avant-restauration-*'
docker compose exec grist rm -rf /persist/avant-restauration-<date>
```

Une archive faite avant le retrait de la clé de démarrage la ramène : la retirer de nouveau (étape 5
de Démarrer).

**Sur une machine neuve** : la composition et son `.env` (avec la destination S3), les
[prérequis](#prérequis), puis `./restaurer.sh <archive>`, qui démarre Grist sur les données
rapportées.

### Restaurer une archive chiffrée

Une archive chiffrée ne se déchiffre pas sur la machine de Grist : la clé privée n'y est pas.
`restaurer.sh` s'arrête alors avant de toucher à Grist, et affiche les commandes. L'archive revient
chiffrée, se déchiffre là où est la clé, puis se dépose sur le volume en clair :

```sh
# Sur la machine de Grist : l'archive chiffrée, qui peut voyager telle quelle.
docker compose run --rm --no-deps -T sauvegarde rapporter grist-AAAAMMJJTHHMMSSZ.tar.gz.age > grist-AAAAMMJJTHHMMSSZ.tar.gz.age
# Sur le poste qui a la clé privée, puis retour par un canal sûr (scp) :
age -d -i cle-grist.txt grist-AAAAMMJJTHHMMSSZ.tar.gz.age > grist-AAAAMMJJTHHMMSSZ.tar.gz
# Sur la machine de Grist : dépôt sur le volume (refusé si ce n'est pas une archive en clair, ou si
# le nom y est déjà), puis restauration comme plus haut.
docker compose run --rm --no-deps -T sauvegarde deposer grist-AAAAMMJJTHHMMSSZ.tar.gz < grist-AAAAMMJJTHHMMSSZ.tar.gz
shred -u grist-AAAAMMJJTHHMMSSZ.tar.gz
./restaurer.sh grist-AAAAMMJJTHHMMSSZ.tar.gz
```

Sans passer par un fichier en clair sur la machine, depuis le poste qui a la clé :

```sh
ssh grist-hote 'cd /chemin/vers/docker/grist && docker compose run --rm --no-deps -T sauvegarde rapporter grist-AAAAMMJJTHHMMSSZ.tar.gz.age' \
  | age -d -i cle-grist.txt \
  | ssh grist-hote 'cd /chemin/vers/docker/grist && docker compose run --rm --no-deps -T sauvegarde deposer grist-AAAAMMJJTHHMMSSZ.tar.gz'
```

### Revenir en arrière

Si la restauration échoue après l'arrêt, ou si les données restaurées ne conviennent pas, remettre
celles d'avant. D'abord regarder où elles sont, Grist arrêté :

```sh
docker compose stop grist
docker compose run --rm --no-deps --entrypoint sh grist -c 'ls -la /persist /persist/avant-restauration-*'
```

Si `/persist` n'a plus de `home.sqlite3` (échec entre la mise de côté et l'installation), ne pas
relancer Grist avant la suite : il démarrerait sur une base vide. Puis, avec la date du dossier :

```sh
docker compose run --rm --no-deps -T --entrypoint sh grist -c '
  set -e
  cd /persist
  de_cote=avant-restauration-<date>
  ecartees=ecartees-$(date -u +%Y%m%dT%H%M%SZ)
  mkdir "$ecartees"
  for f in home.sqlite3 home.sqlite3-journal home.sqlite3-wal home.sqlite3-shm docs; do
    if [ -e "$f" ]; then mv "$f" "$ecartees/"; fi
  done
  mv "$de_cote"/* .
  rmdir "$de_cote"'
docker compose up -d --wait --wait-timeout 300 grist
```

Les données écartées restent dans `/persist/ecartees-<date>`, à retirer une fois Grist vérifié.

## Mettre à jour Grist

Par une PR : la nouvelle version et son empreinte dans `compose.yaml` et `essai/compose.yaml`
(`docker buildx imagetools inspect gristlabs/grist-oss:<version>` donne l'empreinte de l'index),
puis l'essai. Sur la machine : une sauvegarde, puis
`docker compose up -d --wait --wait-timeout 300`.

## Essayer

`essai.sh` joue tout, de bout en bout, sur une machine qui remplit les [prérequis](#prérequis) :
- images téléchargées avant le démarrage ; premier démarrage puis configuration de service, avec
  `--pull never`, sur un réseau interne sans sortie, avec un Keycloak et un S3 d'essai ;
- conteneur sous `runc`, capacités retirées, `no-new-privileges`, sites personnels fermés ; ligne
  `gvisor check ok` ;
- connexion OIDC ; la clé de démarrage du journal, qui ouvre `/boot` et l'API par l'en-tête
  `X-Boot-Key`, puis son retrait ;
- organisation réservée, compte de service et changement de sa clé ;
- bac à sable des formules : aucun fichier de `/etc`, une erreur de réseau et jamais une réponse,
  `REQUEST` refusée (« REQUEST is not enabled ») ;
- sauvegarde, copie vers S3, restauration depuis S3, puis les mêmes contrôles ; aucune clé de
  démarrage dans le journal du redémarrage, `/boot` et l'en-tête `X-Boot-Key` qui refusent
  l'ancienne clé, `/boot` qui refuse une clé vide ;
- sauvegarde chiffrée par age, avec des clés jetables : `envoyer` refuse le clair, l'objet sur S3
  est un fichier age et l'archive n'y est pas en clair, `restaurer.sh` refuse l'archive chiffrée
  sans la clé, puis restaure l'archive déchiffrée et déposée, et les mêmes contrôles.

L'essai demande `age`, `age-keygen` et `gzip` sur la machine (`apt install age`), en plus des
prérequis. Les scripts de sauvegarde sont aussi essayés sans Docker, devant de faux `docker`,
`rclone` et `age` (`tests/grist-sauvegarde.test.ts`).

Projet Compose `essai-grist`, aucun port publié, mémoire bornée, tout retiré à la fin
(`docker compose down -v`).

```sh
bash docker/grist/essai.sh
```

Pour diagnostiquer un bac à sable gVisor qui ne démarre pas, et seulement pour cela :
`ESSAI_PTRACE=1` ajoute la capacité `SYS_PTRACE`, par un fichier de surcharge temporaire. Un tel
essai finit par « ESSAI RÉUSSI EN DIAGNOSTIC » : il dit ce qui manque, la configuration de service
reste à décider.

## Pourquoi runc, et pas runsc

La composition faisait d'abord tourner tout le conteneur de Grist sous `runsc`, en plus du bac à
sable gVisor des formules. L'essai du 4/12/2026, sur une VM Linux d'essai (gVisor
`release-20261130` installé comme runtime supplémentaire), l'a écarté :

- le bac à sable des formules est un gVisor livré dans l'image de Grist : un fork de Grist Labs
  (`release-20220309`), avec la seule plateforme `ptrace` ;
- dans un conteneur sous `runsc`, son contrôle `runsc do true` ne rend pas la main (plus de 40 s,
  avec ou sans `SYS_PTRACE`). Les autres réglages échouent aussitôt : `systrap` inconnu de ce fork,
  cgroups, mode `rootless`. Grist n'écrit rien dans son journal et n'est jamais prêt.

Ce bac à sable a deux limites :

- pour tourner dans un conteneur Docker sans privilège, ce gVisor a perdu les couches de protection
  qui demandent des privilèges, comme le dit le `Dockerfile` de Grist 1.7.23
  ([google/gvisor#4371](https://github.com/google/gvisor/issues/4371)).
  Une formule qui en sortirait aurait les droits de l'utilisateur `grist` dans le conteneur : lire
  et modifier tous les documents et la base d'accueil (avec ses clés d'API), lire les secrets de
  l'environnement de Grist, et joindre le réseau de Grist, dont rien ne filtre les sorties. Sur ce
  réseau, elle ne trouverait que le serveur d'Escouade ;
- c'est un fork que l'image 1.7.23 reprend encore. La sonde lit
  `release-20220309.0-11-g134df272d531` : c'est le code de `release-20220314.0`, plus deux commits de
  Grist Labs (mars 2022) ; il ne suit pas les versions publiées à partir de `release-20220321.0`.

Le risque premier est la formule : tout éditeur d'un document en écrit, et un document importé en
apporte. Trois configurations restaient, comparées pour cette composition :

| | **runc, gVisor de l'image** (retenue) | runc, `runsc` à jour dans le conteneur (écartée) | runsc, bac à sable pyodide |
|---|---|---|---|
| Une formule malveillante veut lire les autres documents et les secrets | Elle doit sortir de ce gVisor : un noyau applicatif en Go qui intercepte chaque appel système, sans réseau ni fichiers du conteneur, mais ancien et privé de ses couches privilégiées. | Elle doit sortir d'un gVisor à jour, puis de ses couches : le Sentry dans ses propres espaces de noms, sous `nobody`, dans une racine vide (avec `--directfs=false`) ; le Gofer dans ses propres espaces de noms, sous `grist`, enfermé dans l'arborescence qu'il sert. | Elle doit sortir de Pyodide dans V8 (WebAssembly ; le module `js` rend JavaScript joignable depuis Python) et des permissions de Deno (écriture retirée, lecture limitée au dossier d'import, pas de réseau). V8 et Deno sont ceux de l'image de Grist ; derrière eux, le même utilisateur `grist`. |
| La même formule veut atteindre l'hôte | Puis l'isolement de Docker. | Puis l'isolement de Docker, affaibli : profils seccomp et AppArmor levés pour `runsc`. | Puis un gVisor à jour. |
| Un défaut de Grist ou de Node est exploité | Isolement de Docker seul : espaces de noms, seccomp par défaut, capacités réduites, `no-new-privileges`. | Isolement de Docker affaibli : Node peut créer des espaces de noms utilisateur et y monter des systèmes de fichiers, ce que le profil par défaut lui refuse. | gVisor à jour. |
| Coûts | gVisor de 2022, allégé. Node sans gVisor. | Une image dérivée de Grist, ou le `runsc` de l'hôte monté dans le conteneur, à suivre à chaque version ; un profil seccomp et un profil AppArmor sur mesure ; des scripts de Grist faits pour le fork. | Grist dit le lancement par Deno encore peu essayé dans certains environnements, dont le bureau (compatibilité, pas sécurité) ; `runsc` à installer sur chaque hôte. Ce n'est pas le bac à sable gVisor que demande la spec 05. |
| Essai | Réussi (voir État). | Pas essayé. Écartée sur pièces ([plus bas](#un-runsc-à-jour-dans-le-conteneur)). | Arrêté par le défaut du premier démarrage, commun à toutes ; pas repris. |

La composition retient la première, pour trois raisons :

- c'est le montage que Grist
  [recommande](https://support.getgrist.com/self-managed/#how-do-i-sandbox-documents), et pour
  lequel il livre son gVisor dans l'image ;
- c'est le bac à sable gVisor que demande la spec 05 ;
- c'est la seule configuration essayée avec succès.

Ce montage ne vaut qu'avec `GRIST_SANDBOX_FLAVOR=gvisor`, que la composition écrit en dur : sans
cette variable, l'image exécute les formules sans bac à sable (`ICreate.ts` et `NSandbox.ts` de
Grist 1.7.23).

Ses limites sont écrites plus haut : un gVisor ancien et allégé devant les formules, l'isolement de
Docker seul devant Node. La deuxième configuration mettrait un gVisor à jour devant les formules,
mais elle affaiblit l'isolement de Docker devant Node : elle est écartée, sans essai, par la
comparaison qui suit ([#129](https://github.com/wevalue-consulting/escouade/issues/129)). Pour
isoler Grist davantage, le RSSI peut lui dédier une machine ou une VM.

### Un runsc à jour dans le conteneur

Comparaison faite le 6/12/2026 pour [#129](https://github.com/wevalue-consulting/escouade/issues/129),
**sur pièces et sans essai** : documentation et code de gVisor, de Docker, de Grist 1.7.23 et de
Dangerzone, aux versions des liens. **Conclusion : écartée.** Le gain devant les formules ne vaut
pas ce qu'il coûte devant Node.

**Ce qu'un `runsc` standard demande dans un conteneur sous `runc`**

1. **Grist le lance depuis Node, sous l'utilisateur `grist`.** Le serveur lance
   `sandbox/gvisor/run.py`, qui lance `runsc`
   ([`NSandbox.ts`](https://github.com/gristlabs/grist-core/blob/v1.7.23/app/server/lib/NSandbox.ts#L909-L917),
   [`run.py`](https://github.com/gristlabs/grist-core/blob/v1.7.23/sandbox/gvisor/run.py#L248-L256)).
   `runsc` n'a donc que les droits de Node : c'est le mode `--rootless`. Le mode en root demanderait
   de laisser Node en root avec `CAP_SYS_ADMIN` (variantes « Rootful » du test de gVisor, point 4).
2. **Un `runsc` standard bâtit toujours ses couches.**
   - **Le Sentry**, le noyau applicatif, démarre dans de nouveaux espaces de noms (montage, PID,
     IPC, UTS, cgroup, réseau), sous `nobody` dans un espace de noms utilisateur à lui quand
     `directfs` est coupé (voir plus bas). `runsc` lui construit une racine vide par `mount` et
     `pivot_root`
     ([`sandbox.go`](https://github.com/gvisor/gvisor/blob/3cfd83e7a058f35eeb18e39cdd9bf8395015d587/runsc/sandbox/sandbox.go#L1400-L1536),
     [`chroot.go`](https://github.com/gvisor/gvisor/blob/3cfd83e7a058f35eeb18e39cdd9bf8395015d587/runsc/cmd/sentry/sentrycmd/chroot.go#L151-L197)).
   - **Le Gofer**, qui sert les fichiers au Sentry, a aussi ses espaces de noms (montage, PID, IPC,
     UTS, cgroup), mais pas d'espace de noms utilisateur à lui quand la spécification n'en déclare
     pas, et `run.py` n'en déclare pas. Il reste root dans l'espace de noms utilisateur de `runsc`,
     c'est-à-dire `grist` dans le conteneur. Il est enfermé par `chroot` dans l'arborescence qu'il
     sert, pas dans une racine vide ; avec `run.py`, dont la racine est `/`, c'est celle du conteneur
     ([`container.go`](https://github.com/gvisor/gvisor/blob/3cfd83e7a058f35eeb18e39cdd9bf8395015d587/runsc/container/container.go#L2059-L2094),
     [`gofer.go`](https://github.com/gvisor/gvisor/blob/3cfd83e7a058f35eeb18e39cdd9bf8395015d587/runsc/cmd/gofer.go#L268-L271),
     [`gofer_mount.go`](https://github.com/gvisor/gvisor/blob/3cfd83e7a058f35eeb18e39cdd9bf8395015d587/runsc/cmd/sandboxsetup/gofer_mount.go#L206-L216)).
     C'est une lecture du code, sans essai.
   - Seul le drapeau `TESTONLY-unsafe-nonroot` saute ces étapes, et gVisor dit de ne jamais
     l'employer
     ([`flags.go`](https://github.com/gvisor/gvisor/blob/3cfd83e7a058f35eeb18e39cdd9bf8395015d587/runsc/config/flags.go#L213)).
   - Le `-unprivileged` du fork de Grist, qui laisse Sentry et Gofer dans les espaces de noms du
     conteneur ([correctif d'origine](https://github.com/gvisor/gvisor/issues/4371#issuecomment-700917549)),
     n'est pas dans gVisor : [gvisor#4371](https://github.com/gvisor/gvisor/issues/4371) est
     ouverte depuis 2020. En juillet 2026, un mainteneur s'y dit prêt à recevoir un mode qui fait
     « au mieux » sans privilège, sous une autre forme
     ([`--self-sandboxing-policy=BEST_EFFORT`](https://github.com/gvisor/gvisor/issues/4371#issuecomment-4938735817)).
     Rien n'est fusionné.
3. **Les profils par défaut de Docker refusent ces appels.** Dans le profil seccomp
   ([`default.json`](https://github.com/moby/profiles/blob/9ee3204f0d0cfa19ca2c6a7b0fcf5a2b353954ae/seccomp/default.json#L1009-L1068)),
   `pivot_root` n'est jamais permis ; `unshare`, `setns`, `mount`, `umount2` et `clone` avec des
   drapeaux d'espace de noms ne le sont qu'avec `CAP_SYS_ADMIN`, que le conteneur de Grist n'a pas.
   Le profil AppArmor `docker-default` refuse tout montage
   ([`deny mount`](https://github.com/moby/profiles/blob/12c743685a394c11a40bfbe220dd6db0b9ef121b/apparmor/template.go#L67)).
4. **Le test de gVisor qui lance `runsc` dans un conteneur Docker sous `runc`**
   ([`TestGVisorInDocker`](https://github.com/gvisor/gvisor/blob/3cfd83e7a058f35eeb18e39cdd9bf8395015d587/test/e2e/runtime_in_docker_test.go#L77-L89))
   lève ces deux profils pour toutes ses variantes : `seccomp=unconfined` (le profil par défaut
   « bloque `mount(2)` et d'autres »), `apparmor=unconfined` (qui « bloque aussi les montages »), et
   l'étiquette SELinux `container_engine_t` (pour `ptrace`). Ses variantes en root ajoutent
   `SYS_ADMIN`, `NET_ADMIN` avec le réseau, et un cgroupfs inscriptible sauf avec `--ignore-cgroups`.
   Ses variantes sans root (`--rootless=true`) gardent les capacités par défaut de Docker, dont
   `SYS_CHROOT`, que notre composition retire. Le test vérifie que chaque capacité ajoutée, le
   cgroupfs, `--rootless` et `--ignore-cgroups` sont nécessaires ; il ne vérifie pas qu'un profil plus
   étroit que `unconfined` échouerait.
5. **La configuration la plus étroite trouvée est celle de Dangerzone**, que ce test cite
   ([billet de gVisor](https://gvisor.dev/blog/2024/09/23/safe-ride-into-the-dangerzone/)) :
   `runsc --rootless=true --network=none --ignore-cgroups --directfs=false`
   ([`entrypoint.py`](https://github.com/freedomofpress/dangerzone-image/blob/46e3c531be48632a13cc63d73d8b60b4b2407247/src/helpers/entrypoint.py#L211-L223)),
   dans un conteneur sous un utilisateur sans privilège, avec `--cap-drop all --cap-add SYS_CHROOT`,
   `no-new-privileges`, l'étiquette `container_engine_t` et le profil seccomp de Podman
   ([`container.py`](https://github.com/freedomofpress/dangerzone/blob/v0.11.1/dangerzone/isolation_provider/container.py#L27-L86)).
   Ce profil permet, sans capacité, `clone`, `unshare`, `mount`, `pivot_root`, `keyctl` et `ptrace`
   ([`seccomp.json`](https://github.com/containers/common/blob/d3283f8401eeeb21f3c59a425b5461f069e199a7/pkg/seccomp/seccomp.json)).
   Depuis sa version 0.10.0, Dangerzone embarque Podman, qu'il fait tourner dans une machine
   virtuelle Podman hors de Linux, et n'est plus compatible avec Docker Desktop
   ([`CHANGELOG.md`](https://github.com/freedomofpress/dangerzone/blob/v0.11.1/CHANGELOG.md#0100---2025-12-02),
   « Removed ») ; le billet de 2024 est antérieur. Il ne règle pas AppArmor.
6. **Plateforme** : `systrap` par défaut. `ptrace`, la seule du fork, n'est plus prise en charge et
   devrait disparaître à terme ([plateformes](https://gvisor.dev/docs/architecture_guide/platforms/)).
   Dangerzone demande que le profil seccomp permette `ptrace`, ce que celui de Docker fait à partir
   du noyau 4.8.

**Au mieux, la variante demande donc** ce qui suit. Ni `--privileged`, ni `CAP_SYS_ADMIN` : ni le
test de gVisor sans root ni Dangerzone ne les demandent.

- un profil seccomp sur mesure : celui de Docker, plus la création d'espaces de noms (utilisateur
  compris), `mount`, `umount2` et `pivot_root`. La liste exacte reste à établir ;
- AppArmor `unconfined`, ou un profil sur mesure qui permette les montages, chargé sur chaque hôte ;
- `SYS_CHROOT` en plus des cinq capacités actuelles, comme Dangerzone ;
- sur un hôte SELinux, l'étiquette `container_engine_t` ;
- pour `runsc` : `--rootless --ignore-cgroups --directfs=false`, avec `--network none` que `run.py`
  pose déjà. D'après le code, sans essai :
  - `--rootless` relance d'abord `runsc` en root dans un nouvel espace de noms utilisateur et de
    montage
    ([`run.go`](https://github.com/gvisor/gvisor/blob/3cfd83e7a058f35eeb18e39cdd9bf8395015d587/runsc/cmd/run.go#L103-L110),
    [`namespace.go`](https://github.com/gvisor/gvisor/blob/3cfd83e7a058f35eeb18e39cdd9bf8395015d587/runsc/specutils/namespace.go#L256-L286)) ;
  - avec `directfs`, actif par défaut, le Sentry resterait alors dans cet espace de noms, avec les
    capacités de `runsc` ; c'est `--directfs=false` qui le fait passer sous `nobody`, dans un espace
    de noms utilisateur à lui
    ([`sandbox.go`](https://github.com/gvisor/gvisor/blob/3cfd83e7a058f35eeb18e39cdd9bf8395015d587/runsc/sandbox/sandbox.go#L1436-L1505)).
    Dangerzone le coupe aussi, pour un filtre seccomp plus strict.

  La colonne « écartée » des tableaux suppose ce drapeau.

**Ce que Node y perd.** Un filtre seccomp passe aux enfants d'un processus et reste après `execve`
([seccomp(2)](https://man7.org/linux/man-pages/man2/seccomp.2.html)). Docker en pose un pour tout le
conteneur, et `runsc` est un enfant de Node : tout appel permis à `runsc` l'est à Node. Le profil
AppArmor est aussi, par défaut, celui du conteneur. Un profil sur mesure pourrait en principe
réserver les montages à `runsc`, par une transition à son lancement ; c'est à établir, car
`no-new-privileges` restreint ces transitions. La conclusion tient par seccomp seul, qui ne
distingue pas les processus.

- **Aujourd'hui**, Node tourne sous `grist`, sans capacité, et ne peut pas créer d'espace de noms.
- **Avec la variante**, il le pourrait. Un processus qui crée un espace de noms utilisateur y
  commence avec toutes les capacités
  ([user_namespaces(7)](https://man7.org/linux/man-pages/man7/user_namespaces.7.html)). Il peut
  alors y créer d'autres espaces de noms, et y monter `proc`, `tmpfs`, `overlayfs` ou `bpf` :
  `cap_drop: ALL` ne borne plus ce qu'il demande au noyau dans ses propres espaces de noms.
- **Ce que cela ouvre** : ces espaces de noms donnent à un processus sans privilège des interfaces
  du noyau réservées d'ordinaire aux processus privilégiés. Ubuntu les restreint pour cette raison,
  et cite un relevé de Google où 44 % des exploits en avaient besoin
  ([Ubuntu](https://ubuntu.com/blog/ubuntu-23-10-restricted-unprivileged-user-namespaces)).
- Une faille de Node n'atteint pas l'hôte pour autant : il lui faut encore une faille du noyau. La
  variante agrandit la part du noyau où la chercher.

Ce prix pèse peu chez Dangerzone : son conteneur ne contient que la conversion d'un document non
fiable, sans réseau ni secret. Celui de Grist contient Node, qui écoute le réseau, tous les
documents, la base d'accueil avec ses clés d'API et les secrets de l'environnement ; et il partage
l'hôte avec Escouade quand les deux tournent sur la même machine.

| | **gVisor de l'image** (retenue) | `runsc` standard et à jour (écartée) |
|---|---|---|
| Devant une formule | Un gVisor de mars 2022, plateforme `ptrace`, sans les couches qui demandent des privilèges : Sentry et Gofer dans les espaces de noms du conteneur. Une formule qui en sort a les droits de `grist` dans le conteneur. | Un gVisor à jour, plateforme `systrap`, avec ses couches : le Sentry dans ses propres espaces de noms, sous `nobody`, dans une racine vide (avec `--directfs=false`) ; le Gofer dans ses propres espaces de noms, sous `grist`, enfermé dans l'arborescence qu'il sert. Une formule doit sortir du gVisor, puis de ces couches. |
| Exposé côté Node et hôte | Isolement de Docker entier : profils seccomp et AppArmor par défaut, `cap_drop: ALL` et cinq capacités pour le démarrage, `no-new-privileges`, Node sous `grist` sans capacité. | Isolement de Docker affaibli pour tout le conteneur : Node peut créer des espaces de noms utilisateur, y monter des systèmes de fichiers et changer de racine ; `SYS_CHROOT` en plus. Une formule qui sortirait du gVisor et de ses couches trouverait la même marche affaiblie vers l'hôte. |
| À maintenir | Rien de plus que Grist : le gVisor vient avec l'image et monte avec elle. Il ne suit pas les corrections de gVisor. | Une image dérivée de Grist, ou le `runsc` de l'hôte monté, à épingler et suivre à chaque version de Grist et de gVisor ; un profil seccomp sur mesure, à tenir au pas de celui de Docker ; AppArmor `unconfined` ou un profil sur mesure ; des scripts de Grist faits pour le fork (`GVISOR_FLAGS`, `run.py`, et le contrôle des processus de `NSandbox.ts`, écrit pour `ptrace`). Un montage que Grist ne décrit pas : le `Dockerfile` dit seulement qu'il « devrait » marcher. |
| Essai | Réussi le 4/12/2026. | Aucun. |

**Pourquoi écartée.** La variante mettrait un gVisor à jour, avec ses couches, devant les formules,
le risque premier. Pour cela, elle lève les protections des profils seccomp et AppArmor de Docker
contre la création d'espaces de noms et les montages, pour tout le conteneur, donc pour Node. Node
est la partie de Grist exposée au réseau. La marche entre le conteneur et l'hôte est la dernière,
pour une faille de Node comme pour une formule sortie du bac à sable : on ne l'abaisse pas pour
relever la première. La composition garde le gVisor de l'image.

**À revoir** si l'un de ces deux cas se présente :

- **gVisor reçoit un mode qui fait « au mieux » sans privilège**
  ([gvisor#4371](https://github.com/gvisor/gvisor/issues/4371)). Un `runsc` à jour tournerait alors
  sous les profils par défaut de Docker, comme le fork, et suivrait les versions de gVisor. Il
  resterait à l'essayer avec `essai.sh`.
- **Grist a sa propre machine ou VM**, sans Escouade ni autre service, et le RSSI préfère protéger
  les documents des formules plutôt que l'hôte. L'essai reste alors à faire, sur une machine Linux
  jetable, jamais celle d'une instance :
  1. une image dérivée de `gristlabs/grist-oss:1.7.23` qui remplace `/usr/bin/runsc` par un `runsc`
     publié, vérifié par son empreinte SHA-512, avec
     `GVISOR_FLAGS="-rootless -ignore-cgroups -directfs=false"` ;
  2. un fichier de surcharge de l'essai qui part du profil seccomp de Docker et n'ajoute que les
     appels refusés, un à un, d'après le journal de `runsc --debug` ; puis AppArmor, `unconfined`
     d'abord, un profil sur mesure ensuite ; puis `SYS_CHROOT` ;
  3. `bash docker/grist/essai.sh` avec cette image et ce fichier : ligne `gvisor check ok`, bac à
     sable des formules, sauvegarde, restauration ;
  4. ce que l'essai ne couvre pas : la mesure de mémoire et le contrôle des processus de
     `NSandbox.ts` sous `systrap`, les checkpoints (`update_engine_checkpoint.sh`), la restriction
     des espaces de noms utilisateur d'Ubuntu (`kernel.apparmor_restrict_unprivileged_userns`), et
     l'étiquette `container_engine_t` sur un hôte SELinux ;
  5. dans cette page, les privilèges ajoutés et ce qu'ils exposent.

## Clé de démarrage

D'après la source de Grist 1.7.23 ; l'essai du 4/12/2026 a vérifié `/boot` et l'en-tête :

- Au premier démarrage, Grist tire une clé de démarrage au hasard et la range dans la base
  d'accueil. Il l'écrit dans son journal à **chaque** démarrage (`BOOT KEY`).
- Tant qu'elle existe, cette clé fait de qui la présente l'administrateur de l'installation,
  **sans passer par OIDC**, même en service, de trois façons :
  - `POST /boot/login` ouvre une session ;
  - l'en-tête `X-Boot-Key` est accepté sur toute requête de l'API ;
  - la page `/admin?boot-key=<clé>` envoie elle-même cet en-tête : un navigateur suffit.
- Une clé vide posée dans l'environnement ou en base serait acceptée : jamais
  `GRIST_BOOT_KEY` vide. `tests/grist-compose.test.ts` refuse toute `GRIST_BOOT_KEY` dans
  `compose.yaml`.

D'où, à l'installation :

- le proxy retire l'en-tête `X-Boot-Key` et refuse `/boot` (étape 4 de Démarrer) : la clé ne sert
  plus depuis l'adresse publique ;
- l'administrateur retire la clé de la base (étape 5) : Grist refuse alors toute clé, par `/boot`
  comme par l'en-tête, et n'en écrit plus dans son journal.

Jusqu'à ce retrait, et après la restauration d'une archive faite avant lui, le journal de Grist et
les archives se gardent comme des secrets : la clé y est.

**Reprendre la main si la connexion OIDC refuse l'administrateur** alors que Grist démarre : poser
une clé choisie, longue et aléatoire (`openssl rand -hex 24`), le temps du dépannage, dans un
`compose.override.yaml` à côté de `compose.yaml` :

```yaml
services:
  grist:
    environment:
      GRIST_BOOT_KEY: "<clé choisie>"
```

Puis `docker compose up -d --wait --wait-timeout 300`, et la clé depuis la machine, sans passer
par le proxy qui la retire : l'en-tête `X-Boot-Key` sur `127.0.0.1:8484`, ou
`/admin?boot-key=<clé>` par un tunnel SSH. Ce passage n'est pas encore essayé. Le dépannage fini,
retirer le fichier et `docker compose up -d --wait --wait-timeout 300`. Une clé posée ainsi
l'emporte sur celle de la base tant qu'elle est là ; si la clé de la base n'a pas été retirée, elle
vaut de nouveau ensuite. Si Grist ne démarre pas
du tout parce que le fournisseur d'identité est injoignable, la clé ne sert à rien : réparer d'abord
l'accès au fournisseur.

## Dépanner

- **`gvisor check failed`** au démarrage de Grist : son bac à sable gVisor ne s'initialise pas, et
  Grist s'arrête.
  - Processeur sans `XSAVE` : pas de solution sur cette machine.
  - `ptrace` refusé :
    - profil seccomp qui refuse `ptrace` : la documentation de Grist cite la capacité
      `SYS_PTRACE` ; l'essai la distingue avec `ESSAI_PTRACE=1` ;
    - Yama à `2` ou `3` : il faut une machine réglée à `0` ou `1` (Prérequis). À `3`, `ptrace` est
      fermé à tous jusqu'au redémarrage de la machine. À `2`, `SYS_PTRACE` n'est pas essayée, et
      Grist lance gVisor sous un utilisateur sans capacité.
  - Conteneur placé sous `runsc` par un fichier de surcharge, ou runtime par défaut de Docker changé
    pour `runsc` : Grist n'écrit alors rien et n'est jamais prêt (voir
    [Pourquoi runc](#pourquoi-runc-et-pas-runsc)).

  Garder un réglage de diagnostic en service passe par un `compose.override.yaml` et une décision
  du RSSI. Jamais `GRIST_SANDBOX_FLAVOR=unsandboxed` : une formule lirait tous les documents et les
  secrets.
- **`No example workspace available`** au démarrage, puis redémarrages en boucle : premier démarrage
  sur une base neuve sans `premier-demarrage.yaml`. Le reprendre comme à l'étape 3 de Démarrer.
- **Grist redémarre en boucle** sur `Failed to initialize OIDC client for issuer …` puis
  `mergedServer failed to start` : il n'a pas joint le fournisseur d'identité à son démarrage. En
  service, il ne démarre pas sans lui, et `docker compose up --wait` comme `restaurer.sh` échouent.
  Vérifier depuis le conteneur que l'émetteur répond :

  ```sh
  docker compose run --rm --no-deps --entrypoint sh grist \
    -c 'curl -fsS "$GRIST_OIDC_IDP_ISSUER/.well-known/openid-configuration" > /dev/null && echo joignable'
  ```

  Grist repart seul dès que le fournisseur répond (`restart: unless-stopped`). Le démarrage réussi
  écrit `OIDCConfig: initialized with issuer`.
- **« email not verified »** à la connexion : voir l'étape 1 de Démarrer.
