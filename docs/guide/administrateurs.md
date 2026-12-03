# Guide de l'administrateur

## Avant de commencer

**Ne pas déployer en production avant la fin du lot 2.** Tant qu'il n'est pas livré, le serveur a
besoin de CopilotKit Intelligence pour conserver les conversations. Pour un essai, Intelligence peut
tourner en local (voir [Développement](../development.md#installation)).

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

```mermaid
%%{init: {'theme':'base','themeVariables':{'fontFamily':'Source Sans 3, Arial, sans-serif','fontSize':'15px','primaryColor':'#f5f5fe','primaryTextColor':'#141428','primaryBorderColor':'#000091','lineColor':'#000091','actorBkg':'#000091','actorTextColor':'#ffffff','actorBorder':'#000091','actorLineColor':'#000091','signalColor':'#000091','signalTextColor':'#141428','noteBkgColor':'#f6f6f6','noteBorderColor':'#000091','labelBoxBkgColor':'#f5f5fe','labelBoxBorderColor':'#000091','labelTextColor':'#000091','loopTextColor':'#000091','altSectionBkgColor':'#f6f6f6'}}}%%
sequenceDiagram
  actor A as Agent
  participant E as Escouade
  participant P as ProConnect
  participant F as Fournisseur d'identité du ministère
  A->>E: Clic sur ProConnect
  E->>P: Demande d'authentification avec PKCE et nonce
  P->>A: Saisie de l'adresse professionnelle
  P->>F: Redirection vers le portail du ministère
  F->>P: Agent authentifié
  P->>E: Code d'autorisation
  E->>P: Échange du code contre les jetons
  E->>E: Vérification de l'id_token : signature, émetteur, audience, nonce
  E->>P: Lecture de UserInfo
  P->>E: JWT signé : email, nom, SIRET
  E->>E: Vérification de la signature UserInfo
  E->>A: Session ouverte
```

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

- **Members choose** : chaque agent choisit (par défaut) ;
- **Ask every time** : validation à chaque fois, sans autorisation durable ;
- **Members do it themselves** : le collègue IA ne le fait jamais, l'agent le fait lui-même.

Pour un déploiement dans l'administration, nous recommandons **Ask every time** pour l'envoi et le
partage.

## Écrire des règles d'action

**Disponible.** Chaque action d'un collègue IA passe une règle avant de s'exécuter :

```mermaid
%%{init: {'theme':'base','themeVariables':{'fontFamily':'Source Sans 3, Arial, sans-serif','fontSize':'15px','primaryColor':'#f5f5fe','primaryTextColor':'#141428','primaryBorderColor':'#000091','lineColor':'#000091','clusterBkg':'#ffffff','clusterBorder':'#000091','edgeLabelBackground':'#ffffff'}}}%%
flowchart TD
  act["Action demandée par un collègue IA"] --> deny{"Une règle deny est vraie ?"}
  deny -->|"oui"| refus["Refusée et inscrite<br/>avec la règle en cause"]
  deny -->|"non"| allow{"Une règle allow est vraie ?"}
  allow -->|"non"| refus
  allow -->|"oui"| sens{"Action sensible ?<br/>supprimer, envoyer, partager,<br/>publier, payer, identifiants"}
  sens -->|"non"| ok["Exécutée et inscrite"]
  sens -->|"oui"| visa{"Visa de l'agent"}
  visa -->|"autorise"| ok
  visa -->|"refuse"| refus
  err["Règle mal écrite"] -.->|"refuse par défaut"| refus
  classDef bleu fill:#000091,stroke:#000091,color:#ffffff
  classDef etat fill:#ffffff,stroke:#000091,stroke-dasharray:5 4,color:#000091
  classDef ia fill:#f5f5fe,stroke:#000091,color:#141428
  classDef rouge fill:#fff4f3,stroke:#e1000f,color:#141428
  classDef vert fill:#e9f8ee,stroke:#18753c,color:#141428
  class act bleu
  class refus,err rouge
  class ok vert
```

 Les règles se
gèrent dans **Admin → Boundaries**, ou dans `AGENT_COMPUTER_POLICY` :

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

**Disponible.** **Admin → Audit** liste ce qui a été permis, refusé ou a échoué, avec pour chaque
refus la règle en cause. Le registre s'exporte en JSON ou en CSV, avec les mêmes filtres que la liste.
