# Guide de l'administrateur

## Avant de commencer

**Conversations dans votre base.** Par défaut (`THREAD_STORE=postgres`), le serveur conserve les
conversations dans sa propre base PostgreSQL et démarre sans aucune variable `INTELLIGENCE_*` ni clé
CopilotKit. Limite actuelle : un seul réplica du serveur (le verrou des conversations est local au
processus).

Prérequis : Docker, [Bun](https://bun.sh) 1.3 ou plus, PostgreSQL 16 ou plus avec l'extension
pgvector.

## Installer pour un essai

```bash
git clone <adresse du dépôt> escouade
cd escouade
cp .env.example .env
```

Reportez ensuite dans `.env` les lignes du profil souverain, `.env.souverain.example`, puis :

```bash
bash scripts/start.sh
```

Le script démarre la base, le serveur (port 3001) et l'application (port 3010).

Le paquet de déploiement par défaut est `examples/service-public` (`TENANT_PACKAGE_DIR`) : le produit
s'appelle Escouade et livre des collègues IA d'administration (Assistant général, Courrier,
Subventions, Veille, Documentation) dont les consignes imposent le français. Chaque collègue IA y
choisit sa tête (`avatar_seed: tete-01` à `tete-24`). Pour votre propre paquet, copiez ce dossier.

L'application s'installe aussi depuis le navigateur (manifeste et icône servis par le serveur,
`app/public/`) : rien à distribuer sur les postes.

**À venir** : un chart Helm documenté pour Kubernetes, en cloud qualifié SecNumCloud ou dans le
datacenter du ministère.

## Brancher Albert

**Disponible.** Albert est compatible avec l'API d'OpenAI. Dans `.env` :

```bash
OPENAI_BASE_URL=https://albert.api.etalab.gouv.fr/v1
OPENAI_API_KEY=<votre jeton Albert>
COPILOTKIT_OPENAI_API=chat
BOT_PROVIDER=openai
BOT_MODEL=<identifiant du modèle>
```

Pour connaître les modèles de votre compte :

```bash
ALBERT_API_KEY=<votre jeton> bash scripts/albert-models.sh
```

Choisissez pour `BOT_MODEL` un modèle qui accepte les appels d'outils (function calling) : sans eux,
le collègue IA ne peut pas agir. La dictée passe aussi par Albert (`TRANSCRIPTION_*` dans le profil).

### Fixer la liste des modèles dans la configuration

**Disponible.** En équipe, une personne ne choisit que parmi les modèles qu'un administrateur a
autorisés (Administration, Fournisseurs), plus le modèle par défaut. Cette liste vit dans la base.
Pour qu'elle soit versionnée avec le reste de la configuration de l'instance, et qu'une base
reconstruite ne la perde pas, posez-la dans `.env` :

```bash
MODEL_ALLOWLIST=openai/albert-large,openai/albert-small
```

Chaque entrée s'écrit comme dans l'écran : `<fournisseur>/<modèle>`, séparées par des virgules. Le
fournisseur est celui des collègues IA (`BOT_PROVIDER`) ; derrière une passerelle, le modèle garde son
propre préfixe (`openai/mistralai/mistral-large`). Une entrée sans `/` empêche le serveur de démarrer,
et une entrée d'un autre fournisseur est signalée au démarrage (`model-allowlist-foreign-provider`).

Posée, la variable fait foi : « Modèles autorisés uniquement » est activé, la liste ne se modifie plus
dans l'écran, qui le dit. Un modèle hors liste n'est ni proposé ni exécuté. Retirez la variable pour
rendre la main à l'écran ; la liste enregistrée auparavant revient alors. Sans effet pour une personne
seule (`OPENBOT_SINGLE_USER=true`), qui voit tous les modèles de son fournisseur.

## Brancher Mistral en direct

**Disponible.** L'API de Mistral se branche comme Albert, par son adresse européenne :

```bash
OPENAI_BASE_URL=https://api.eu.mistral.ai/v1
OPENAI_API_KEY=<votre clé Mistral>
BOT_PROVIDER=openai
BOT_MODEL=mistral-large-4-0
```

Les modèles de Mistral qui raisonnent (`mistral-large-4-0` raisonne toujours) ne répondent pas tout
à fait comme OpenAI : leur réponse arrive en blocs, le raisonnement d'abord, puis le texte. Le serveur
d'Escouade ramène ces réponses à la forme d'OpenAI dès leur arrivée, pour les collègues IA intégrés
comme pour les titres des conversations, le résumé vocal, le routage, la relecture des actions et le
choix des outils. Le raisonnement n'est pas affiché : la personne lit la réponse, et les appels
d'outil se font comme avec n'importe quel modèle.

Seules les réponses de `/chat/completions` à l'adresse de `OPENAI_BASE_URL` sont touchées, dans le
processus du serveur. Une réponse au format d'OpenAI (OpenAI, OpenRouter, Albert) passe telle quelle.

**Pas encore couverts** : les Bots externes qui appellent le modèle eux-mêmes (`agent-bot`,
`agent-harness`, `agent-langgraph` dans `docker-compose.yml`). Ne les branchez pas sur un modèle de
Mistral qui raisonne.

## Brancher ProConnect

**Disponible.** Le parcours de connexion :

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/proconnect-sombre.svg">
  <img src="../assets/proconnect-clair.svg" alt="Connexion par ProConnect : PKCE, nonce, vérification de l'id_token et du UserInfo signé." width="100%">
</picture>

1. Déclarez Escouade comme Fournisseur de Services sur
   [partenaires.proconnect.gouv.fr](https://partenaires.proconnect.gouv.fr). La production demande une
   demande DataPass, portée par votre administration.
2. Déclarez l'adresse de retour : `<BETTER_AUTH_URL>/api/auth/callback/proconnect`.
3. Dans `.env` :

```bash
OPENBOT_SINGLE_USER=false
PROCONNECT_CLIENT_ID=<identifiant client>
PROCONNECT_CLIENT_SECRET=<secret>
PROCONNECT_DOMAIN=fca.integ01.dev-agentconnect.fr   # intégration ; auth.agentconnect.gouv.fr en production
BETTER_AUTH_URL=<adresse publique du serveur>
BETTER_AUTH_SECRET=<32 caractères au moins : openssl rand -base64 32>
INITIAL_ADMIN_EMAILS=<vos adresses d'administrateur>
SIGNIN_ALLOWED_EMAIL_DOMAINS=<domaines de votre organisation, séparés par des virgules>
```

Domaines ProConnect : `fca.integ01.dev-agentconnect.fr` (intégration, Internet),
`fca.integ02.agentconnect.rie.gouv.fr` (intégration, RIE), `auth.agentconnect.gouv.fr` (production,
Internet), `auth.agentconnect.rie.gouv.fr` (production, RIE).

Options : `PROCONNECT_SCOPES` (par défaut `openid,email,given_name,usual_name,uid,siret,idp_id`) et
`PROCONNECT_ACR_VALUES` pour exiger un niveau d'authentification.

**À venir** : déconnexion côté ProConnect, bouton officiel, SIRET et fournisseur d'identité inscrits
au registre.

## Décider ce qui demande une validation

**Disponible.** Dans **Admin → Approvals → Actions that ask first** (actions qui demandent d'abord),
chaque type d'action sensible (supprimer, envoyer, partager, publier, payer, identifiants) peut être :

- **Les membres choisissent** : chaque agent choisit (par défaut) ;
- **Demander à chaque fois** : validation à chaque fois, sans autorisation durable ;
- **Les membres le font eux-mêmes** : le collègue IA ne le fait jamais, l'agent le fait lui-même.

Pour un déploiement dans l'administration, nous recommandons **Demander à chaque fois** pour l'envoi et le
partage.

## Écrire des règles d'action

**Disponible.** Chaque action d'un collègue IA passe une règle avant de s'exécuter :

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/decision-sombre.svg">
  <img src="../assets/decision-clair.svg" alt="Décision d'une action : règles de refus, règles d'autorisation, catégorie sensible, validation de l'agent ; exécutée ou refusée, toujours inscrite au registre." width="100%">
</picture>

 Les règles se
gèrent dans **Administration → Règles d'action**, ou dans `AGENT_COMPUTER_POLICY` :

```json
{
  "mode": "enforce",
  "deny": [
    "intent == \"run_command\"",
    "file.extension == \"env\""
  ],
  "allow": ["true"]
}
```

- Les règles `deny` passent d'abord : une seule vraie suffit à refuser.
- Sans règle `allow` vraie, rien n'est permis.
- Une règle mal écrite refuse au lieu d'ouvrir.
- `"mode": "dry-run"` applique les règles sans bloquer et les inscrit au registre : utile pour
  tester une règle sur l'activité réelle avant de l'activer.

Champs utilisables : `tool.name`, `intent` (`read`, `navigate`, `type`, `activate`, `read_file`,
`write_file`, `download_file`, `list_files`, `read_tool`, `write_tool`, `run_command`), `bot.id`,
`actor.id`, `page.url`, `page.host`, `file.path`, `file.name`, `file.extension`, `command`, `mcp.*`,
`initiator.kind` (ce qui a lancé l'action, par exemple une routine).

Exemple : interdire le terminal aux tâches lancées sans personne devant l'écran :
`initiator.kind == "routine" && intent == "run_command"`.

Un outil qu'une règle `deny` refuse sans condition n'est même plus proposé aux collègues IA, en
conversation comme dans les tâches sans écran : avec `intent == "run_command"`, le terminal disparaît
de leurs outils, au lieu d'être tenté puis refusé. Seules comptent les règles faites uniquement de
`intent == "…"` reliés par `||`, en mode `enforce`. Une règle avec une autre condition (comme
l'exemple ci-dessus) laisse l'outil proposé, et le refus se fait à l'exécution. `computer_type` et
`computer_key` restent toujours proposés : leur intention dépend de la touche. Le refus à
l'exécution reste la garantie dans tous les cas.

## Gérer les personnes

**Disponible.** **Admin → People** liste les personnes connectées, permet de nommer ou retirer un
administrateur et de couper un accès (la session en cours se termine). Chaque changement est inscrit
au registre.

## Consulter le registre

**Disponible.** **Administration → Registre** liste ce qui a été permis, refusé ou a échoué, avec pour chaque
refus la règle en cause. Le registre s'exporte en JSON ou en CSV, avec les mêmes filtres que la liste.

## Brancher Grist (et d'autres serveurs MCP internes)

**Disponible en test.** Un collègue IA utilise Grist par un serveur MCP. Les serveurs MCP internes
(adresse en `.local`, `.internal`, sans domaine, ou en http) sont refusés par défaut ; nommez ceux que
vous autorisez dans `.env` :

```bash
MCP_ALLOWED_HOSTS=grist-mcp.ministere.local
```

Puis **Administration → Applications**, ajout par adresse, et accordez les outils voulus sur la page
du collègue IA. Une pile de test locale (Grist et son serveur MCP) est décrite dans
[`docker/mcp/README.md`](../../docker/mcp/README.md). Les écritures dans Grist passent par la carte de
validation.

**À venir** : Docs, par le même chemin.

## Brancher Microsoft 365 et Notion

**Disponible en test.** Chaque personne connecte son propre compte ; le collègue IA ne voit que sa
boîte, son agenda, ses fichiers ou ses pages Notion, avec ses droits.

Pour Microsoft 365, vous posez trois choses :

1. Une inscription d'application dans Entra, locataire unique, avec l'URI de redirection
   `<OPENBOT_PUBLIC_URL>/api/plugins/oauth/callback` (plateforme Web) et cinq permissions déléguées
   Microsoft Graph : `offline_access`, `Mail.Read`, `Mail.ReadWrite`, `Calendars.ReadWrite`,
   `Files.Read.All`. Jamais `Mail.Send`. Dans un annuaire réglé par défaut, cliquez **Accorder un
   consentement d'administrateur** : la politique de Microsoft interdit aux utilisateurs de consentir
   eux-mêmes aux courriels, à l'agenda et aux fichiers.
2. `MICROSOFT_365_TENANT_ID` dans `.env` : l'identifiant de l'annuaire ou un domaine vérifié.
3. L'identifiant d'application et le secret dans **Administration → Applications → Microsoft 365**.
   Notez la date d'expiration du secret.

Le pas à pas, le détail des permissions et les flux sortants sont dans
[la configuration](../configuration.md#microsoft-365-et-notion--le-compte-de-chaque-personne).

Pour Notion, rien à poser : Escouade s'enregistre lui-même auprès du serveur MCP de Notion.

L'ajout par adresse est refusé sur `graph.microsoft.com` et `mcp.notion.com` : ces deux connecteurs ne
passent que par le compte de chaque personne, jamais par un jeton saisi pour tout le monde.

Ce que le connecteur Microsoft 365 fait : chercher, lire et résumer les courriels, préparer des
brouillons, lire l'agenda, proposer des créneaux, créer une invitation, chercher et lire les fichiers.
Il n'envoie aucun courriel : l'outil n'existe pas. Une invitation est soumise à la personne à chaque
fois, quelles que soient ses règles ou celles de l'équipe ; seul « laisser l'action à la personne »
est plus strict. Le registre inscrit chaque lecture et chaque écriture avec les identifiants touchés
(message, événement, fichier, destinataires), jamais leur contenu.

## Ordinateur des collègues IA

**Disponible.** `docker compose up -d agent-computer` démarre l'ordinateur partagé (navigateur,
fichiers, terminal) ; dans `.env`, `AGENT_COMPUTER_URL=http://localhost:4100` et `COMPUTER_TOKEN`. En
production, un ordinateur par personne passe par le superviseur (`COMPUTER_SUPERVISOR_URL`).

**Image tout-en-un.** Son ordinateur sert tous les collègues IA de toutes les personnes. Dès qu'un
fournisseur d'identité est configuré, chaque collègue IA d'une personne range ses fichiers dans son
propre dossier (`/workspace/computers/<personne>~<collègue>/`) : un collègue IA ne liste ni ne lit
les fichiers d'un autre avec ses outils de fichiers. Seule une personne seule sur son poste
(`OPENBOT_SINGLE_USER=true` sans fournisseur) garde un dossier unique. `COMPUTER_SEPARATE_WORKSPACES`
posé à `on` ou `off` l'emporte.

Ce n'est pas une frontière de sécurité : une commande lancée dans le terminal peut lire les autres
dossiers. Pour séparer vraiment les personnes, donnez-leur un ordinateur chacune (superviseur).

Une instance déjà utilisée en équipe avec cette image garde ses anciens fichiers à la racine de
`/workspace`, que les collègues IA ne voient plus une fois les dossiers séparés. Déplacez-les dans le
bon dossier, ou posez `COMPUTER_SEPARATE_WORKSPACES=off` le temps de le faire.

## Apprentissage automatique

**À venir.** Le serveur, la migration et les pages sont en place, mais rien n'est encore branché
([#61](https://github.com/wevalue-consulting/escouade/issues/61), après le retrait d'Intelligence) :
aucune analyse ne tourne, les routes `/api/apprentissage` ne répondent pas, les sections restent
masquées, et les variables ci-dessous n'ont pas encore d'effet. Une fois branché, chaque personne
active l'apprentissage pour elle-même, dans **Capacités > Compétences** (désactivé par défaut). Le modèle par défaut de l'instance relit alors ses
conversations privées terminées et lui propose des compétences, qu'elle accepte ou refuse. Rien
n'est partagé sans sa demande et votre validation. Conception et garanties :
[`apprentissage.md`](../souverainete/apprentissage.md).

Variables, toutes facultatives :

| Variable | Défaut | Effet |
|---|---|---|
| `APPRENTISSAGE` | `actif` | `coupe` arrête toute analyse et retire la section des pages des personnes. |
| `APPRENTISSAGE_INACTIVITE_MINUTES` | 240 | Une conversation est terminée après ce délai sans message. |
| `APPRENTISSAGE_ANALYSES_PAR_PERSONNE` | 5 | Analyses par personne et par jour, heure de Paris. `0` arrête tout. |
| `APPRENTISSAGE_ANALYSES_PAR_INSTANCE` | 50 | Analyses par jour pour toute l'instance. |
| `APPRENTISSAGE_PROPOSITIONS_EN_ATTENTE` | 10 | Au-delà, plus d'analyse pour la personne tant qu'elle n'a pas décidé. |
| `APPRENTISSAGE_TERMES_SENSIBLES` | vide | Noms de clients ou de projets, séparés par des virgules, que la relecture signale avant un partage. |

Une valeur illisible garde le défaut, et le serveur le signale au démarrage.

**Coût.** Une analyse est un appel au modèle par défaut : environ 8 000 jetons en entrée, sans cache,
et 500 en sortie. Aux tarifs mesurés au banc du 4 décembre 2026 pour Mistral Large, cela fait environ
0,007 $ par analyse, et au plus 0,40 $ par jour au plafond de 50. Cette dépense passe par la même clé
que les conversations : réglez le plafond de l'instance en conséquence. **Administration >
Compétences**, section **Apprentissage automatique**, affiche les totaux du jour et du mois, sans
détail par personne. Si une seule personne a activé l'apprentissage, ces totaux sont les siens.

**Valider un partage.** **Administration > Compétences**, section **Demandes de partage**. Vous voyez
le texte figé de la demande, les passages relevés par la relecture, qui la fait et quand, mais jamais
la conversation d'origine. Corrigez le texte si besoin, cochez au moins un collègue IA, puis
**Valider et partager** : la compétence devient celle de l'instance, avec ce texte, et la personne ne
peut plus la modifier. **Refuser…** demande un motif, que la personne lit. Une demande que la personne a
retirée disparaît de la liste, comme celle d'une compétence qu'elle a supprimée. Une compétence apprise qui n'a pas été partagée n'apparaît pas dans
votre liste, vous ne pouvez ni la modifier ni la supprimer, et personne ne peut la poser sur un
collègue IA, ni vous ni sa propriétaire : elle ne sert qu'à elle, dans ses conversations. Sans cette règle,
l'administrateur, ou quiconque peut lancer ce collègue IA, lirait son texte dans les accords du
collègue.

**Traces.** Le registre note chaque compétence acceptée, chaque demande, chaque validation et chaque
refus (`configuration.changed`). Une acceptation nomme la proposition (cible
`apprentissage_proposition`), pas la commande : la compétence n'est pas encore partagée. Les
demandes, validations et refus nomment la compétence (cible `skill`). Les analyses ne gardent que
leur issue et leurs jetons, tant que la conversation existe. Le texte et la commande d'une
proposition décidée sont effacés au bout de 30 jours.
