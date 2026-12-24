<!--
SPDX-License-Identifier: EUPL-1.2
Copyright (c) 2026 WeValue Consulting
-->

# Pile de test La Suite : Docs, Fichiers et Keycloak

Une instance Docs v6.1.1 et une instance Fichiers (Drive) v1.2.0 de La Suite numérique, derrière un
même fournisseur d'identité Keycloak, sur votre machine, pour essayer les connecteurs Docs et
Fichiers d'Escouade de bout en bout : un collègue IA cherche, lit et crée un document, ou lit et
dépose un fichier, avec le compte de la personne, et chaque écriture passe par la carte de
validation.

Tout reste sur la machine (ports liés à `127.0.0.1`), sauf le téléchargement des images au premier
démarrage. Tous les secrets de ce dossier sont des valeurs de test, à ne jamais réutiliser.

Pour une recette complète avec deux comptes, chaque opération et son résultat attendu, rejouable à la
main : [le scénario de recette](scenario-recette.md) (#1419).

## Ce qui tourne

| Service | Adresse | Rôle |
|---|---|---|
| Docs (`frontend`) | http://localhost:8071 | L'interface de Docs et son API, dont l'API externe `/external_api/v1.0`. |
| Fichiers (`drive-nginx`) | http://localhost:8072 | L'interface de Fichiers, son API externe `/external_api/v1.0` et la route des fichiers `/media/`. |
| MinIO | http://localhost:9002 | Le stockage objet, où Fichiers fait déposer le contenu des fichiers (seau `drive-media-storage`). |
| Keycloak | http://localhost:8083 | Le royaume `lasuite` : les personnes, les clients `docs`, `drive` et `escouade`. Le royaume `escouade-connexion` : la connexion à Escouade elle-même. Console : `admin` / `admin`. |
| `backend`, `yhub`, `y-provider` | interne | Le serveur Django de Docs, le service de collaboration (contenu des documents) et la conversion (Markdown). |
| `drive-backend`, `drive-celery`, `drive-frontend` | interne | Le serveur Django de Fichiers, ses tâches (analyse des fichiers déposés) et son interface. |
| `postgresql`, `drive-postgresql`, `redis`, `yhub-valkey`, `minio` | interne | Bases, caches et stockage. |

Deux personnes de test : `alice` et `bruno`, mot de passe `escouade`, dans les deux royaumes, aux
mêmes adresses (`alice@escouade.test`, `bruno@escouade.test`).

## Démarrer

Il faut Docker (avec `docker compose`), `openssl` et `curl`. Premier démarrage : quelques minutes
(images, schémas).

```bash
docker/lasuite/demarrer.sh
```

Le script génère les deux clés de signature de Docs (`docker/lasuite/keys/`, ignoré par git), crée
les seaux MinIO et les schémas, démarre tout et attend que Docs et Fichiers répondent. Relancé, il
garde les clés, les documents et les fichiers. Seul Keycloak repart à neuf quand son conteneur est
recréé, par exemple sur une pile démarrée avant le royaume `escouade-connexion` : voir
[Le `.env` avec le profil souverain](#le-env-avec-le-profil-souverain).

Une pile démarrée avec Fichiers v1.1.1 passe en v1.2.0 en relançant le script : v1.2.0 n'ajoute
aucune migration. Pour tout effacer (documents, comptes, clés) :

```bash
docker/lasuite/demarrer.sh --effacer
```

Puis ouvrez http://localhost:8071 et connectez-vous une fois en `alice` : **Docs ne crée pas le compte
d'une personne depuis l'API externe**, seulement à sa première connexion. Créez un document ou deux.
Faites de même dans Fichiers, http://localhost:8072 : connectez-vous une fois en `alice`, créez un
dossier et déposez-y un fichier texte ou un PDF.

## Brancher Escouade

Dans le `.env` d'Escouade, puis redémarrer le serveur :

```bash
LASUITE_DOCS_URL=http://localhost:8071
LASUITE_OIDC_AUTHORIZATION_URL=http://localhost:8083/realms/lasuite/protocol/openid-connect/auth
LASUITE_OIDC_TOKEN_URL=http://localhost:8083/realms/lasuite/protocol/openid-connect/token
# Le http n'est admis que pour les hôtes nommés ici.
MCP_ALLOWED_HOSTS=localhost:8071,localhost:8083
# L'adresse du serveur Escouade, pour l'URI de retour du consentement.
OPENBOT_PUBLIC_URL=http://localhost:3001
```

Le client `escouade` du royaume accepte les retours vers `http://localhost:3001` et
`http://localhost:3010`, au chemin `/api/plugins/oauth/callback`.

### Le `.env` avec le profil souverain

Un `.env` fait de `.env.example` et des lignes de `.env.souverain.example` (voir le
[README](../../README.md) d'Escouade), plus les variables ci-dessus, ne démarre pas tel quel sur
cette pile. Deux réglages changent, puis il faut la connexion à Escouade (plus bas) :

```bash
# Le profil remplit PROCONNECT_DOMAIN (intégration) et laisse vides l'identifiant et le secret.
# PROCONNECT_DOMAIN=fca.integ01.dev-agentconnect.fr
# Toute l'instance forme un seul service.
OPENBOT_SERVICES=instance
```

- **`PROCONNECT_DOMAIN` en commentaire.** La pile ne passe pas par ProConnect. Avec le domaine seul,
  ProConnect est à moitié réglé, et le serveur refuse de démarrer : « PROCONNECT_DOMAIN est remplie
  dans .env, mais PROCONNECT_CLIENT_ID et PROCONNECT_CLIENT_SECRET sont vides » (`server/src/config.ts`).
- **`OPENBOT_SERVICES=instance`.** Dès qu'un fournisseur d'identité est réglé, plusieurs personnes
  peuvent se connecter, et le serveur refuse de démarrer tant que leurs services ne sont pas
  déclarés : « Plusieurs personnes peuvent se connecter. Déclarez leurs services dans
  OPENBOT_SERVICES… » (`server/src/identity/service-declaration.ts`, appelé par `loadServerConfig`
  dans `server/src/config.ts`). `instance` dit que toute l'instance forme un seul service.

Il faut aussi un fournisseur d'identité pour se connecter à Escouade, et il doit donner l'adresse
du compte Keycloak de la personne : Escouade refuse de relier un compte Docs ou Fichiers dont
l'adresse n'est pas celle de la personne (`server/src/plugins/account-check.ts`). La pile le livre :
le royaume `escouade-connexion` (`keycloak/realm-escouade-connexion.json`), avec `alice` et `bruno`
aux mêmes adresses que dans le royaume `lasuite`. Escouade s'y branche par le fournisseur Okta de
Better Auth, qui ne demande à Okta que la découverte OIDC, que Keycloak sert aussi (#1526) :

```bash
# La connexion à Escouade : le royaume escouade-connexion de la pile.
OKTA_OAUTH_ISSUER=http://localhost:8083/realms/escouade-connexion
OKTA_OAUTH_CLIENT_ID=escouade-connexion
OKTA_OAUTH_CLIENT_SECRET=escouade-connexion-test-secret
# Alice administre l'instance.
INITIAL_ADMIN_EMAILS=alice@escouade.test
```

- **`BETTER_AUTH_SECRET`**, que le profil laisse vide : le remplir, comme `KEY_ENCRYPTION_KEY`, avec
  `openssl rand -base64 32`. Sans lui, le serveur refuse de démarrer (« BETTER_AUTH_SECRET
  manque »).
- **`BETTER_AUTH_URL`** reste celui du profil, `http://localhost:3001`. Le client
  `escouade-connexion` accepte les retours vers `http://localhost:3001` et `http://localhost:3010`,
  au chemin `/api/auth/callback/okta`.

Démarrez Escouade (`bash scripts/start.sh`, voir le [README](../../README.md) d'Escouade) et ouvrez
http://localhost:3010 : **S'identifier avec Okta** mène à la page de connexion du royaume
`escouade-connexion`, où Alice se connecte (`alice`, `escouade`). Elle est administratrice. Les
étapes qui suivent relient ensuite ses comptes Docs et Fichiers ; Keycloak lui demande alors de se
connecter au royaume `lasuite`, l'autre royaume.

Un royaume à part plutôt qu'un client de plus dans `lasuite` : Keycloak importe au démarrage un
royaume qui n'existe pas encore, et laisse tel quel celui qui existe. Les personnes y sont écrites
deux fois : un changement d'adresse se fait dans les deux royaumes.

Une pile démarrée avant ce royaume le reçoit en relançant `docker/lasuite/demarrer.sh`. Compose
recrée alors le conteneur de Keycloak, qui n'a pas de volume pour ses données : **les deux royaumes
sont importés à neuf**, `lasuite` compris. Un compte ou un réglage ajouté à la main dans Keycloak est
perdu. Keycloak a aussi oublié les consentements et les sessions, et il donne à chaque personne un
nouvel identifiant. Docs et Fichiers la retrouvent par son adresse, avec ses documents, mais
seulement quand elle se reconnecte dans leur interface. Dans l'ordre :

1. Connectez-vous de nouveau à Docs (http://localhost:8071), puis à Fichiers
   (http://localhost:8072), dans une fenêtre privée si une session y est encore ouverte. Sans ce
   pas, Escouade affiche la page de première visite et ne relie rien.
2. Dans Escouade, qui retrouve aussi la personne par son adresse, refaites les deux connexions :
   **Connexions → Docs**, **Connecté** puis **Déconnecter votre compte Docs**, et enfin
   **Connecter** ; ou **Reconnecter**, si la page dit **Accès perdu**. De même pour Fichiers.

Un simple redémarrage du conteneur (`docker compose -f docker/lasuite/compose.yaml restart keycloak`)
n'efface rien.

La déconnexion d'Escouade ne ferme pas la session du royaume `escouade-connexion` : pour changer de
personne dans le même navigateur, se déconnecter aussi sur
http://localhost:8083/realms/escouade-connexion/account, ou prendre un autre profil de navigateur.

Sans fournisseur d'identité, retirer `PROCONNECT_DOMAIN` ne suffit pas : le `BETTER_AUTH_URL` du
profil fait refuser le démarrage (« BETTER_AUTH_SECRET ou BETTER_AUTH_URL est remplie dans .env, mais
aucun fournisseur d'identité ne l'est »). Le mode à une personne (`OPENBOT_SINGLE_USER=true`, sans `BETTER_AUTH_URL`) démarre,
mais sa personne, `dev@openbot.local`, n'est pas celle d'un compte Keycloak : la connexion à Docs et
à Fichiers est refusée.

1. **Administration → Applications → Docs** : activer Docs pour le déploiement, puis **Client OAuth** :
   identifiant `escouade`, secret `escouade-test-secret`.
2. **Votre compte → Connecter** : Keycloak demande la connexion (si besoin) puis le consentement.
   **Connexions → Docs** affiche ensuite les scopes accordés (`openid offline_access`, plus ceux que
   Keycloak ajoute).
3. **Donner des outils…** : les outils Docs à un collègue IA, par exemple l'Assistant général.
4. Dans une conversation avec ce collègue IA : « Cherche la note de cadrage », « Lis-la », « Crée le
   compte rendu de la réunion ». La création s'arrête sur une carte avec **Autoriser une fois** et
   **Refuser** seulement ; le document apparaît ensuite dans Docs, au nom d'Alice.

### Fichiers

En plus des variables de Docs ci-dessus (le fournisseur d'identité est le même) :

```bash
LASUITE_DRIVE_URL=http://localhost:8072
LASUITE_DRIVE_STORAGE_URL=http://localhost:9002/drive-media-storage
MCP_ALLOWED_HOSTS=localhost:8071,localhost:8072,localhost:8083,localhost:9002
```

1. **Administration → Applications → Fichiers** : activer Fichiers, puis **Client OAuth** : le même client,
   identifiant `escouade`, secret `escouade-test-secret`.
2. **Votre compte → Connecter** Fichiers : Keycloak demande la connexion (si besoin). Il ne redemande
   pas le consentement s'il l'a déjà pour Docs : c'est le même client `escouade`.
3. **Donner des outils…** : les outils Fichiers à un collègue IA.
4. Dans une conversation : « Cherche mes fichiers de cadrage », « Lis le PDF », « Dépose le compte
   rendu dans le dossier Projet ». Le dépôt s'arrête sur une carte avec **Autoriser une fois** et
   **Refuser** seulement, qui nomme le dossier et dit qui le voit ; le fichier apparaît ensuite dans
   Fichiers, au nom d'Alice, après l'analyse factice (une seconde).

## Comment Docs est réglé ici

`compose.yaml` part de l'exemple de Docs (`documentation/examples/compose`, MIT, © DINUM), servi en
http sur localhost au lieu de https :

- `docs/escouade_test_settings.py` : la configuration de production de Docs, moins les exigences
  https (redirection, HSTS, cookies sécurisés). À ne jamais utiliser ailleurs.
- `docs/docs.conf.template` : le modèle nginx de Docs, où les pièces jointes passent par MinIO.
- Serveur de ressources OIDC : `OIDC_RESOURCE_SERVER_ENABLED=True`, introspection par Keycloak
  (client `docs`), `OIDC_RS_AUDIENCE_CLAIM=client_id` et `OIDC_RS_ALLOWED_AUDIENCES=escouade` : Docs
  n'admet que les jetons délivrés au client d'Escouade.
- `EXTERNAL_API` : les actions par défaut, plus `formatted_content` pour lire un document en Markdown
  et `partial_update` pour renommer le document qu'Escouade vient de créer avec son contenu (#637).
  C'est un dictionnaire **Python** : `True`, pas `true`, sans quoi le backend ne démarre pas.
- `CONVERSION_UPLOAD_ENABLED=true` : créer un document avec son contenu (Markdown converti par
  `y-provider`). Docs nomme alors le document d'après le fichier, `.md` compris ; Escouade le
  renomme aussitôt au titre validé.
- Keycloak : les personnes ont le rôle `default-roles-lasuite`, qui porte `offline_access`. Sans lui,
  Keycloak refuse le jeton hors ligne et la connexion d'Escouade échoue (« Offline tokens not allowed »).
- MinIO : l'image `pgsty/silo`, la suite de MinIO que Docs recommande depuis que MinIO ne publie plus
  d'image ; sa commande est `silo`.

## Comment Fichiers est réglé ici

`compose.yaml` part de la configuration de production de Fichiers (`docker/files/production` de
Drive v1.1.1, inchangée en v1.2.0, MIT, © DINUM), servie en http sur localhost :

- `drive/escouade_test_settings.py` : la configuration de production de Fichiers, moins les exigences
  https. À ne jamais utiliser ailleurs.
- `drive/drive.conf` : le nginx de Fichiers. Deux ajouts : l'API externe est routée vers le backend,
  et une demande de fichier qui porte un jeton (`Authorization: Bearer`) est vérifiée par l'API
  externe (`/external_api/v1.0/items/media-auth/`) au lieu de l'API du navigateur. C'est le réglage
  que l'exploitant d'une vraie instance doit faire pour qu'Escouade lise le contenu des fichiers
  (voir [la configuration](../../docs/configuration.md#côté-fichiers)).
- Serveur de ressources OIDC : comme Docs, introspection par Keycloak (client `drive`),
  `OIDC_RS_AUDIENCE_CLAIM=client_id` et `OIDC_RS_ALLOWED_AUDIENCES=escouade`.
- `EXTERNAL_API` : les actions par défaut, plus `search` (chercher dans toute l'arborescence) et
  `media_auth` (lire le contenu). Le partage reste fermé.
- Stockage : le serveur joint MinIO par `minio:9000` ; les adresses pré-signées de dépôt nomment
  `localhost:9002` (`AWS_S3_DOMAIN_REPLACE`), l'hôte qu'Escouade épingle
  (`LASUITE_DRIVE_STORAGE_URL`).
- `MALWARE_DETECTION_DUMMY_SLEEP=1` : l'analyse antivirus factice de Fichiers déclare un fichier sain
  après une seconde.

## Dépanner

- Journal d'un service : `docker compose -f docker/lasuite/compose.yaml logs backend` (ou `keycloak`,
  `yhub`, `frontend`, `drive-backend`, `drive-nginx`).
- Le collègue IA dit que Fichiers ne lui sert pas le contenu d'un fichier : la route de
  `drive/drive.conf` ou l'action `media_auth` manque (une instance qui n'est pas celle de cette pile).
- Le collègue IA répond que Docs n'accepte pas la connexion (401) : la personne ne s'est jamais
  connectée à Docs, ou son jeton a expiré : la reconnecter dans **Connexions → Docs**.
- « Impossible de connecter ce compte » au retour de Keycloak : lire le journal de Keycloak
  (`CODE_TO_TOKEN_ERROR` dit pourquoi), et vérifier que `OPENBOT_PUBLIC_URL` donne une URI de retour
  déclarée dans le client `escouade`.
