<div align="center">

# Escouade

### Des collègues IA pour les agents publics

Fork souverain d'OpenBot, intégré aux services numériques de l'État :<br>
Albert pour les modèles, ProConnect pour la connexion, La Suite numérique pour les outils.

[Guide](docs/guide/README.md) · [Documentation](docs/README.md) · [Cap et feuille de route](docs/cap.md) · [Site](https://escouade.wevalue.consulting)

[Contribuer](CONTRIBUTING.md) · [Signaler une faille en privé](SECURITY.md) · [Versions](https://github.com/wevalue-consulting/escouade/tags)

</div>

---

## Présentation

Escouade met à la disposition des agents publics des **collègues IA** qui recherchent, lisent,
rédigent et mettent à jour leurs outils de travail. Chaque personne dispose de son propre poste de
travail, que partagent ses collègues IA. Chaque action est soumise à une règle avant exécution et consignée dans un registre
d'audit. Les actions sensibles (envoyer, partager, supprimer, publier, payer, changer un identifiant
ou un paramètre de sécurité) attendent la validation de l'agent, à chaque fois tant que
l'administrateur n'a pas rouvert leur catégorie.

Escouade est un **fork d'[OpenBot](https://github.com/CopilotKit/OpenBot)**, la plateforme open source
d'agents IA publiée par CopilotKit. Il repart de la version **v1.0.3**, dernière version publiée avec
l'ensemble du code serveur sous licence MIT, et lui ajoute ce qu'exige un déploiement dans l'État :

- **suppression de la télémétrie**, dans le code et sans paramètre permettant de la réactiver ;
- **remplacement des briques propriétaires** (CopilotKit Intelligence) par des composants libres ;
- **intégration d'Albert** comme fournisseur de modèles par défaut, et de dictée une fois ses
  lignes `TRANSCRIPTION_*` activées dans le profil souverain ;
- **intégration de ProConnect** comme fournisseur d'identité des agents, disponible en test :
  connexion, déconnexion et registre ; bouton officiel « S'identifier avec ProConnect » et essai en
  intégration à venir ([#4](https://github.com/wevalue-consulting/escouade/issues/4)) ;
- **intégration de La Suite numérique** : Docs et Fichiers en test, avec le compte de chaque
  personne, Grist en test comme application d'Escouade ; Tchap prévu ;
- **une messagerie IMAP et SMTP** hébergée par l'administration, en test.

## Vue d'ensemble

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/vue-ensemble-sombre.svg">
  <img src="docs/assets/vue-ensemble-clair.svg" alt="Vue d'ensemble d'Escouade : l'agent public, le serveur Escouade dans l'infrastructure de l'administration, les collègues IA, les postes isolés, les outils, et deux services de l'État, Albert et ProConnect." width="100%">
</picture>

Tout s'exécute dans l'infrastructure de l'administration, à l'exception de deux services de l'État :
Albert pour les modèles et ProConnect pour la connexion, et les sites qu'un administrateur ouvre aux
collègues IA.

## État d'avancement

Escouade est en développement avant la version 1. Pour une question ou un problème,
consultez le [guide](docs/guide/README.md) et les [tickets publics](https://github.com/wevalue-consulting/escouade/issues).
L’entraide sur GitHub est sans délai de réponse garanti. Pour un problème de sécurité,
utilisez le [canal privé](SECURITY.md).

Les [tags du dépôt](https://github.com/wevalue-consulting/escouade/tags) identifient les versions
d’Escouade. Le numéro 1.0.3 dans le manifeste racine et dans `release-policy.json` correspond à
OpenBot, le projet d’origine. Pour suivre les changements, consultez le
[journal](CHANGELOG.md) et les [entrées en attente](changelog.d/).

| Lot | Contenu | État |
|---|---|---|
| 1 | Télémétrie supprimée, connexion ProConnect, profil Albert | Fait ; ProConnect en test, bouton officiel et essai en intégration à venir (#4) |
| 2 | Conversations conservées dans PostgreSQL, sans service CopilotKit | Fait |
| 3 | Mode CopilotKit Intelligence et Learning retirés du code, tables comprises | Fait (#30 à #32) |
| Mémoire locale | Mémoire des collègues IA dans PostgreSQL seulement | Fait ; rappel par sens avec les embeddings d'Albert (#8) |
| Briques publiques | Grist, Docs, Fichiers, messagerie, Tchap | En test : Grist (application d'Escouade), Docs et Fichiers (compte de chaque personne), messagerie IMAP et SMTP ; Tchap prévu |
| Homologation | Interface en français, défauts fermés, dossier d'homologation type | En cours : interface en français, thème des maquettes et défauts fermés de la [spec 08](docs/produit/08-defauts-fermes.md) faits ; dossier d'homologation, thème DSFR (#3) et bouton ProConnect officiel à venir |

Le serveur conserve les conversations et la mémoire dans sa propre base, et démarre sans aucun
service CopilotKit (`THREAD_STORE=postgres`, seul mode). Le détail figure dans le
[plan de retrait](docs/souverainete/plan-retrait-intelligence.md).

## Ce que fait Escouade

- **Un poste par personne.** Le superviseur (`COMPUTER_SUPERVISOR_URL`) crée un conteneur par
  personne, avec un dossier et un profil de navigateur pour chacun de ses collègues IA, sans
  frontière entre eux. Si l'instance déclare des services, un collègue IA « Isolé » privé et non
  publié a un poste dédié à son propriétaire. Public ou publié, il utilise le poste de la personne
  qui lui parle. Le serveur refuse le poste partagé entre personnes. En mode
  `OPENBOT_SERVICES=instance`, l'exploitant peut l'accepter par `OPENBOT_SHARED_COMPUTER=true`.
  `COMPUTER_RUNTIME=runsc` exécute les conteneurs sous gVisor, ce
  qui isole le conteneur de l'hôte, pas les collègues IA entre eux.
- **Un terminal, pas seulement un navigateur.** Un collègue IA peut lancer une commande dans son
  espace de travail. La commande passe par la même passerelle que le reste : une règle peut l'interdire,
  et elle reste au registre.
- **La passerelle, seul point d'entrée.** Elle résout la cible, évalue la règle, écrit la ligne
  d'audit, et seulement ensuite agit. Aucune action n'existe sans son enregistrement.
- **Des règles CEL.** Les règles portent sur `tool.name`, `intent`, `bot.id`, `actor.id`,
  `page.url`, `page.host`, `file.*`, `command`, `mcp.*` et `initiator.*`. Chaque action passe la
  politique du déploiement avant de s'exécuter : le moteur refuse ce qu'aucune règle n'autorise, et
  une règle cassée refuse. La politique livrée autorise tout (`allow: ["true"]`) : par défaut, ce
  sont les validations des actions sensibles, la Vigilance renforcée et la politique réseau qui
  retiennent un collègue IA.
- **Voir ce qu'il fait.** L'écran montre ce que regarde le collègue IA ; la liste d'activité montre
  ce qu'il a lancé, lu et enregistré. Un fichier apparaît avec son chemin et sa taille, jamais son
  contenu.
- **Reprendre la main.** Face à une page de connexion ou une double authentification, le collègue IA
  demande de l'aide ; l'agent prend le contrôle, puis le rend. Ces passages sont tracés.
- **Aucun secret dans les conversations.** Le registre note qu'un secret a été demandé et sa longueur,
  jamais sa valeur. Les identifiants sont chiffrés au repos et jamais renvoyés par l'API.
- **Des agents externes, reliés par un administrateur.** Tout agent qui parle le protocole ouvert
  AG-UI peut devenir un collègue IA, si un administrateur le relie ; la gouvernance s'applique au
  protocole, pas au framework. Le dépôt garde un emplacement de harnais facultatif (service
  `agent-harness`, profil Compose `harness`), vide par défaut : il ne construit plus les images des
  frameworks tiers d'OpenBot.
- **Un registre lisible et exportable.** `/admin/audit` liste ce qui a été permis, refusé ou a échoué,
  avec la règle en cause, et l'exporte en JSON ou en CSV.
- **Tâches programmées.** Un collègue IA peut exécuter une tâche à intervalle régulier, avec les accès
  de la personne qui l'a créée. Un plancher de 15 minutes et un plafond de 20 tâches actives par
  personne limitent les excès ; dix échecs de suite désactivent la tâche.

Le fonctionnement détaillé est décrit dans le [guide](docs/guide/README.md).

## Comment une action est décidée

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/decision-sombre.svg">
  <img src="docs/assets/decision-clair.svg" alt="Décision d'une action : règles de refus, règles d'autorisation, catégorie sensible, validation de l'agent ; exécutée ou refusée, toujours inscrite au registre." width="100%">
</picture>

## Démarrer en local (essai)

Pour cet essai, installez Docker et [Bun](https://bun.sh) 1.4.3 comme en CI. Prévoyez une clé
Albert ou un modèle local compatible OpenAI, par exemple Ollama.

```sh
git clone https://github.com/wevalue-consulting/escouade.git
cd escouade
bun install --frozen-lockfile
cp -n .env.example .env
```

Reporter dans `.env` les lignes du profil souverain [`.env.souverain.example`](.env.souverain.example)
(Albert, ProConnect, désactivation des appels externes), et générer la clé du coffre,
`KEY_ENCRYPTION_KEY`, que `.env.example` livre vide (`openssl rand -base64 32`).

- **Pour un essai seul sur votre machine, sans ProConnect**, ne reportez pas la section « Identité :
  ProConnect » du profil. `.env.example` pose déjà `OPENBOT_SINGLE_USER=true` : vous êtes le seul
  administrateur, sans connexion. Écrivez votre clé dans `OPENAI_API_KEY` et un modèle dans `BOT_MODEL`.
- **Pour ouvrir l'instance à d'autres personnes**, reportez-la aussi et remplissez-la : sans
  fournisseur d'identité, Escouade refuse de démarrer à plusieurs.

Puis :

```sh
bash scripts/start.sh
```

Le script démarre la base, applique les migrations, lance le serveur (port 3001), le planificateur de
routines et l'application (port 3010). `bash scripts/stop.sh` arrête l'ensemble sans rien effacer.

La configuration d'Albert et de ProConnect est détaillée dans le
[guide de l'administrateur](docs/guide/administrateurs.md).

## Configuration essentielle

Le serveur refuse de démarrer sans `DATABASE_URL` et `KEY_ENCRYPTION_KEY`. Les conversations sont
conservées dans la base (`THREAD_STORE=postgres`, le seul mode). L'ancien mode
CopilotKit Intelligence est retiré : `THREAD_STORE=intelligence` refuse de démarrer, et les
variables `INTELLIGENCE_*` sont ignorées (le serveur les nomme au démarrage). Le paquet de
déploiement par défaut est `examples/service-public` (`TENANT_PACKAGE_DIR`). Les serveurs MCP
internes se déclarent dans `MCP_ALLOWED_HOSTS` ; voir [`docker/mcp/`](docker/mcp/README.md).
Grist n'en est pas un : c'est une application d'Escouade, qui appelle l'API de Grist.
Docs (La Suite) se branche par `LASUITE_DOCS_URL` et `LASUITE_OIDC_*`, avec le compte de chaque
personne ; voir [`docker/lasuite/`](docker/lasuite/README.md). Grist se branche par
`LASUITE_GRIST_*`, avec la clé d'un compte de service ; voir
[Brancher Grist](docs/guide/administrateurs.md#brancher-grist).

Les variables d'environnement conservent leur préfixe d'origine `OPENBOT_` : seul le nom du produit
change.

| Variable | Usage |
|---|---|
| `OPENAI_BASE_URL` | Adresse d'Albert : `https://albert.api.etalab.gouv.fr/v1`. |
| `COPILOTKIT_OPENAI_API` | `chat` pour Albert (API Chat Completions). |
| `BOT_MODEL` | Modèle Albert des collègues IA ; il doit accepter les appels d'outils. |
| `PROCONNECT_CLIENT_ID`, `PROCONNECT_CLIENT_SECRET`, `PROCONNECT_DOMAIN` | Connexion des agents par ProConnect. |
| `OPENBOT_SINGLE_USER` | `false` dès qu'un fournisseur d'identité est configuré. |
| `INITIAL_ADMIN_EMAILS` | Premiers administrateurs, séparés par des virgules. |
| `SIGNIN_ALLOWED_EMAIL_DOMAINS` | Domaines admis à la connexion. |
| `SIGNIN_ALLOWED_EMAILS` | Adresses admises à la connexion, pour une instance qui n'ouvre qu'à un service. |
| `AGENT_COMPUTER_POLICY` | Règles d'action au format JSON ; un JSON invalide empêche le démarrage. |
| `COMPUTER_RUNTIME` | `runsc` pour exécuter les postes sous gVisor. |
| `AGENT_ENDPOINT_ALLOWED_HOSTS` | Adresses privées où un agent externe peut être déclaré. |

Référence complète : [docs/configuration.md](docs/configuration.md).

## Services et ports

| Service | Port | Rôle |
|---|---|---|
| `app` | 3010 | Interface React. |
| `server` | 3001 | API, runtime d'agents, authentification, règles, registre, connecteurs. |
| `agent-computer` | 4100 | Poste d'un collègue IA : Chromium, espace `/workspace`, profil de navigateur. |
| `agent-bot` | 4200 | Collègue IA de démonstration (AG-UI). |
| `agent-langgraph` | 4201 | Collègue IA LangGraph (AG-UI). |
| `supervisor` | 4500 (hôte) / 4300 (conteneur) | Crée et gère un poste par personne, et un par collègue IA isolé. |
| `worker` | aucun | Déclenche les routines arrivées à échéance. |
| PostgreSQL | 5432 | Données, règles, registre, identifiants chiffrés, conversations. |

Le détail de l'architecture est dans [docs/architecture.md](docs/architecture.md).

## Écrans principaux

| Adresse | Rôle |
|---|---|
| `/` | Accueil et conversations. |
| `/channel/:id` | Conversation avec un collègue IA, son écran et son activité. |
| `/bots` | Les collègues IA accessibles ; création et réglages. |
| `/bots/:id/approvals` | Ce que le collègue IA peut faire sans demander. |
| `/routines` | Tâches programmées. |
| `/settings/approvals` | Préférences de validation de l'agent. |
| `/admin/approvals` | Validations imposées à toute l'organisation. |
| `/admin/boundaries` | Règles d'action (navigateur, fichiers, outils). |
| `/admin/computers` | Postes des collègues IA : arrêt, réinitialisation, accès réseau. |
| `/admin/plugins` | Serveurs MCP et outils accordés aux collègues IA. |
| `/admin/providers` | Fournisseur des modèles et modèles proposés. |
| `/admin/people` | Personnes connectées, rôles, retrait d'accès. |
| `/admin/identity-providers` | Fournisseurs d'identité SAML ou OIDC supplémentaires. |
| `/admin/audit` | Registre d'audit et export. |
| `/admin/what-if` | Simuler la décision prise pour une action donnée. |

L'interface est en français (anglais disponible dans **Paramètres**), aux couleurs et avec les
libellés des [maquettes](docs/maquettes/README.md) : bandeau bleu, collègues IA à tête animée,
24 têtes au choix. Elle s'installe comme une application depuis le navigateur (icône dans le Dock ou
le menu Démarrer).

## Ajouter un agent existant

Réservé aux administrateurs : les conversations avec un agent externe partent hors d'Escouade. Un
administrateur relie un point de terminaison AG-UI à un collègue IA depuis `/bots`, avec
**Connecter un agent externe** : nom, instructions, visibilité, adresse de l'agent et, si besoin, un
en-tête d'autorisation stocké en écriture seule. Le collègue IA est à son nom ; il le partage pour
que d'autres s'en servent (guide de l'administrateur,
[Relier un collègue IA à un agent externe](docs/guide/administrateurs.md#relier-un-collègue-ia-à-un-agent-externe)).
L'adresse est vérifiée comme une navigation, à l'enregistrement puis à chaque redirection. Une adresse
privée est refusée sauf si elle figure dans `AGENT_ENDPOINT_ALLOWED_HOSTS` :

```sh
AGENT_ENDPOINT_ALLOWED_HOSTS=agents.interne,10.0.0.42:9000
```

Détails : [docs/coworkers.md](docs/coworkers.md).

## Développement

```sh
bun run format:check
bun run lint
bun run typecheck
bun run test
bun run build
```

Après une modification du schéma Drizzle :

```sh
bun run --filter server db:generate
bun run --filter server db:migrate
```

Pour proposer un changement, consultez le [guide de contribution](CONTRIBUTING.md) et
la [procédure de développement](docs/development.md).

## Documentation

- [Guide](docs/guide/README.md) : agents, administrateurs, RSSI
- [Index de la documentation](docs/README.md)
- [Architecture](docs/architecture.md)
- [Configuration](docs/configuration.md)
- [Plan de retrait d'Intelligence](docs/souverainete/plan-retrait-intelligence.md)

## Licence et origine

Escouade est distribué sous **licence publique de l’Union européenne (EUPL) v1.2**.
Consultez le [texte de la licence](LICENSE) et les [conditions de redistribution](LICENCE.md).

Escouade est un fork d'[OpenBot](https://github.com/CopilotKit/OpenBot) v1.0.3, publié par CopilotKit
sous licence MIT ; sa mention est conservée dans [LICENSES/MIT-OpenBot.txt](LICENSES/MIT-OpenBot.txt).
Escouade, Copyright (c) 2026 WeValue Consulting.

Le fork ne suit plus les versions d'OpenBot. Il a retiré l'application de bureau, l'application
mobile et les harnais de frameworks tiers d'OpenBot, qui ne servent pas un déploiement dans une
administration ; le détail est dans le [plan de retrait](docs/souverainete/plan-retrait-intelligence.md).

Escouade n'est pas un produit de l'État. Albert, ProConnect, Tchap et La Suite numérique sont des
services de l'État (DINUM).
