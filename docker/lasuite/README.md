<!--
SPDX-License-Identifier: EUPL-1.2
Copyright (c) 2026 WeValue Consulting
-->

# Pile de test La Suite : Docs et Keycloak

Une instance Docs v6.1.1 (La Suite numérique) et son fournisseur d'identité Keycloak, sur votre
machine, pour essayer le connecteur Docs d'Escouade de bout en bout : un collègue IA cherche, lit et
crée un document, avec le compte de la personne, et chaque création passe par la carte de validation.

Tout reste sur la machine (ports liés à `127.0.0.1`), sauf le téléchargement des images au premier
démarrage. Tous les secrets de ce dossier sont des valeurs de test, à ne jamais réutiliser.

## Ce qui tourne

| Service | Adresse | Rôle |
|---|---|---|
| Docs (`frontend`) | http://localhost:8071 | L'interface de Docs et son API, dont l'API externe `/external_api/v1.0`. |
| Keycloak | http://localhost:8083 | Le royaume `lasuite` : les personnes, le client `docs` et le client `escouade`. Console : `admin` / `admin`. |
| `backend`, `yhub`, `y-provider` | interne | Le serveur Django de Docs, le service de collaboration (contenu des documents) et la conversion (Markdown). |
| `postgresql`, `redis`, `yhub-valkey`, `minio` | interne | Bases, caches et stockage des pièces jointes. |

Deux personnes de test : `alice` et `bruno`, mot de passe `escouade`.

## Démarrer

Il faut Docker (avec `docker compose`), `openssl` et `curl`. Premier démarrage : quelques minutes
(images, schémas).

```bash
docker/lasuite/demarrer.sh
```

Le script génère les deux clés de signature de Docs (`docker/lasuite/keys/`, ignoré par git), crée
le seau MinIO et les schémas, démarre tout et attend que Docs réponde. Relancé, il garde les clés et
les données. Pour tout effacer (documents, comptes, clés) :

```bash
docker/lasuite/demarrer.sh --effacer
```

Puis ouvrez http://localhost:8071 et connectez-vous une fois en `alice` : **Docs ne crée pas le compte
d'une personne depuis l'API externe**, seulement à sa première connexion. Créez un document ou deux.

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

1. **Administration → Plugins → Docs** : activer Docs pour le déploiement, puis **Client OAuth** :
   identifiant `escouade`, secret `escouade-test-secret`.
2. **Votre compte → Connecter** : Keycloak demande la connexion (si besoin) puis le consentement.
   **Connexions → Docs** affiche ensuite les scopes accordés (`openid offline_access`, plus ceux que
   Keycloak ajoute).
3. **Donner des outils…** : les outils Docs à un collègue IA, par exemple l'Assistant général.
4. Dans une conversation avec ce collègue IA : « Cherche la note de cadrage », « Lis-la », « Crée le
   compte rendu de la réunion ». La création s'arrête sur une carte avec **Autoriser une fois** et
   **Refuser** seulement ; le document apparaît ensuite dans Docs, au nom d'Alice.

## Comment Docs est réglé ici

`compose.yaml` part de l'exemple de Docs (`documentation/examples/compose`, MIT, © DINUM), servi en
http sur localhost au lieu de https :

- `docs/escouade_test_settings.py` : la configuration de production de Docs, moins les exigences
  https (redirection, HSTS, cookies sécurisés). À ne jamais utiliser ailleurs.
- `docs/docs.conf.template` : le modèle nginx de Docs, où les pièces jointes passent par MinIO.
- Serveur de ressources OIDC : `OIDC_RESOURCE_SERVER_ENABLED=True`, introspection par Keycloak
  (client `docs`), `OIDC_RS_AUDIENCE_CLAIM=client_id` et `OIDC_RS_ALLOWED_AUDIENCES=escouade` : Docs
  n'admet que les jetons délivrés au client d'Escouade.
- `EXTERNAL_API` : les actions par défaut, plus `formatted_content` pour lire un document en Markdown.
  C'est un dictionnaire **Python** : `True`, pas `true`, sans quoi le backend ne démarre pas.
- `CONVERSION_UPLOAD_ENABLED=true` : créer un document avec son contenu (Markdown converti par
  `y-provider`). Docs nomme alors le document d'après le fichier : son titre finit par `.md`.
- Keycloak : les personnes ont le rôle `default-roles-lasuite`, qui porte `offline_access`. Sans lui,
  Keycloak refuse le jeton hors ligne et la connexion d'Escouade échoue (« Offline tokens not allowed »).
- MinIO : l'image `pgsty/silo`, la suite de MinIO que Docs recommande depuis que MinIO ne publie plus
  d'image ; sa commande est `silo`.

## Dépanner

- Journal d'un service : `docker compose -f docker/lasuite/compose.yaml logs backend` (ou `keycloak`,
  `yhub`, `frontend`).
- Le collègue IA répond que Docs n'accepte pas la connexion (401) : la personne ne s'est jamais
  connectée à Docs, ou son jeton a expiré : la reconnecter dans **Connexions → Docs**.
- « Impossible de connecter ce compte » au retour de Keycloak : lire le journal de Keycloak
  (`CODE_TO_TOKEN_ERROR` dit pourquoi), et vérifier que `OPENBOT_PUBLIC_URL` donne une URI de retour
  déclarée dans le client `escouade`.
