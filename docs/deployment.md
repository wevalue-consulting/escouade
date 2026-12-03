# Déploiement

Escouade se déploie en un seul conteneur, qui embarque l'application, l'API et le navigateur des
collègues IA, et peut embarquer sa propre base PostgreSQL. Pour une équipe, le chart Helm déploie
l'ensemble sur Kubernetes (`charts/openbot/`).

> **Avant le lot 2, ne pas déployer en production** : le serveur dépend encore de CopilotKit
> Intelligence pour conserver les conversations. Voir le
> [plan de retrait](souverainete/plan-retrait-intelligence.md).

```sh
docker build -t escouade .

# Avec une base existante.
docker run -p 3001:3001 --env-file .env escouade

# Ou avec la base dans le conteneur.
docker run -p 3001:3001 --env-file .env \
  -e EMBEDDED_POSTGRES=on -v escouade-data:/var/lib/postgresql escouade
```

Escouade ne publie pas d'image : elle se construit à partir du dépôt (les images de base Ubuntu et Node
sont tirées au moment de la construction). Pour un déploiement, pousser l'image dans le registre de
l'administration et la référencer par son empreinte (digest), pas par une étiquette mobile.

```mermaid
%%{init: {'theme':'base','themeVariables':{'fontFamily':'Source Sans 3, Arial, sans-serif','fontSize':'15px','primaryColor':'#f5f5fe','primaryTextColor':'#141428','primaryBorderColor':'#000091','lineColor':'#000091','clusterBkg':'#ffffff','clusterBorder':'#000091','edgeLabelBackground':'#ffffff'}}}%%
flowchart LR
  subgraph un["Un conteneur"]
    direction TB
    a1["Application et API<br/>port 3001"] --- b1["Chromium<br/>4100, non publié"]
    a1 --- p1[("PostgreSQL<br/>facultatif")]
  end
  subgraph k8s["Kubernetes, chart Helm"]
    direction TB
    a2["API<br/>plusieurs réplicas"] --> s2["Superviseur<br/>un poste par personne"]
    a2 --> p2[("PostgreSQL")]
    c2["CronJobs<br/>routines, pièces jointes"] --> a2
  end
  classDef bleu fill:#000091,stroke:#000091,color:#ffffff
  class a1,a2 bleu
```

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
`vector` doit être disponible, et le rôle de `DATABASE_URL` doit être celui qui la crée : ne pas l'activer
à l'avance en administrateur, sinon les migrations échouent (`must be owner of extension vector`).

**Pas dedans :**

- **Le superviseur.** Il crée un conteneur par personne et exige la socket Docker, qu'aucune
  plateforme de conteneurs sans serveur ne fournit. Sans lui, tous les collègues IA partagent le même
  poste, chacun avec son profil et son dossier : acceptable pour une équipe, pas comme frontière entre
  services.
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

## Configuration requise

| Variable | |
|---|---|
| `DATABASE_URL` | PostgreSQL où ce rôle peut créer l'extension `vector`. Inutile avec `EMBEDDED_POSTGRES=on`. |
| Fournisseur d'identité | `PROCONNECT_CLIENT_ID`, `PROCONNECT_CLIENT_SECRET`, `PROCONNECT_DOMAIN`, avec `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET` et `INITIAL_ADMIN_EMAILS`. Voir le [guide de l'administrateur](guide/administrateurs.md). |
| `KEY_ENCRYPTION_KEY` | 32 octets en base64 (`openssl rand -base64 32`). La clé d'exemple est refusée en production. |
| Modèles | `OPENAI_BASE_URL=https://albert.api.etalab.gouv.fr/v1`, `OPENAI_API_KEY` (clé Albert), `COPILOTKIT_OPENAI_API=chat`. |
| `INTELLIGENCE_*` | Jusqu'au lot 2 uniquement. |

`COMPUTER_TOKEN` est généré au démarrage s'il n'est pas défini.

**L'authentification est obligatoire.** Sans fournisseur d'identité, le déploiement refuse de démarrer.
`OPENBOT_SINGLE_USER=true` permet un déploiement ouvert sur un réseau privé, avec un avertissement ; il
est refusé si une adresse publique est configurée.

**Placer TLS devant.** Les cookies de session exigent `Secure`, et une page servie en `http://` hors de
`localhost` n'est pas un contexte sécurisé.

**Réseau de l'État.** Pour un déploiement sur le RIE, utiliser les domaines ProConnect RIE
(`fca.integ02.agentconnect.rie.gouv.fr` en intégration, `auth.agentconnect.rie.gouv.fr` en
production) et vérifier l'accès à Albert depuis ce réseau.

## Migrations

Avec `EMBEDDED_POSTGRES=on`, elles s'exécutent au démarrage. Avec une base externe, ce sont une étape
de mise en production, pas de démarrage : deux réplicas qui démarrent ensemble se concurrenceraient.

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

## Réplicas

L'instantané de page sur lequel un collègue IA résout ses cibles est en base : plusieurs réplicas
peuvent fonctionner. Sans superviseur, chaque réplica utilise le navigateur de son propre conteneur.

## Plateformes

- **Kubernetes** : seule forme qui donne un poste par personne, exécute les routines sans ordonnanceur
  externe et fait passer l'API à plusieurs réplicas. Chart Helm : [charts/openbot/README.md](../charts/openbot/README.md).
  Activer une NetworkPolicy pour bloquer les connexions sortantes brutes des postes.
- **Cloud de confiance ou hébergement qualifié SecNumCloud** : recommandé pour les données sensibles.
  Le choix de l'hébergeur relève de l'administration.
- **Plateformes de conteneurs gérées** : prévoir au moins 2 Go de mémoire et un délai de requête long
  (l'écran en direct maintient une connexion ouverte).

## Points d'attention

**Les images de navigateur ne contiennent que Chromium.** La version de Playwright doit rester alignée
sur `agent-computer/package.json`.

**Une CSP stricte exige une empreinte ou un nonce** : `app/index.html` exécute un petit script en ligne
qui choisit le thème avant le premier affichage. Un en-tête `script-src` ajouté par un proxy doit
l'autoriser (empreinte `'sha256-'` du script).
