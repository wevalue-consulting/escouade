# Guide de l'administrateur

## Avant de commencer

**Conversations dans votre base, et seulement là.** Le serveur conserve les conversations et la
mémoire des collègues IA dans sa propre base PostgreSQL. C'est le seul mode : le mode CopilotKit
Intelligence est retiré du code. Le serveur démarre sans aucune variable `INTELLIGENCE_*` ni clé
CopilotKit, et ignore celles qu'un ancien `.env` contiendrait ; `THREAD_STORE=intelligence` l'empêche
de démarrer, avec un message qui dit quoi corriger. L'apprentissage automatique (Learning), la
vérification de licence et la bannière d'aide de CopilotKit sont partis avec lui : l'écran
**Configuration** des paramètres n'a plus de ligne pour eux. Enregistrer une tâche pour l'apprendre
à un collègue IA envoyait l'enregistrement à Learning : tant qu'il n'a pas d'autre destination,
l'application masque **Former un collègue IA**, **Paramètres > Navigateurs** (qui sert à connecter
l'Enregistreur) et **Enregistrer une tâche** sous l'écran d'un collègue IA. Limite actuelle : un
seul réplica du serveur (le verrou des conversations est local au processus).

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

## Ordinateur des collègues IA

**Disponible.** `docker compose up -d agent-computer` démarre l'ordinateur partagé (navigateur,
fichiers, terminal) ; dans `.env`, `AGENT_COMPUTER_URL=http://localhost:4100` et `COMPUTER_TOKEN`. En
production, un ordinateur par personne passe par le superviseur (`COMPUTER_SUPERVISOR_URL`).
