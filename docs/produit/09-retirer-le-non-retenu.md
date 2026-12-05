<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 09 · Retirer ce qu'Escouade ne retient pas

Statut : proposée le 5 décembre 2026 d'après l'analyse de cohérence de `main`
([#170](https://github.com/wevalue-consulting/escouade/issues/170)), à relire par la session de
pilotage de Félix.

Étape : v1 pour ce qui se voit et ce qui s'ouvre (écrans, réglages, variables), plus tard pour le
retrait du code. Lot : hors lot, suite de l'élagage
[#14](https://github.com/wevalue-consulting/escouade/issues/14) (fermée). L'instance WeValue est déjà
installée. Avant son ouverture aux Valuers
([#19](https://github.com/wevalue-consulting/escouade/issues/19)) : l'issue 2, les écrans. Avant
l'homologation : l'issue 1, réduite à trois points, et l'issue 3 (question 6). La porte unique passe
au pilote, ou disparaît avec le retrait du code (question 5).

Relue par la session de pilotage le 5 décembre 2026 (PR #173). Les choix qu'elle laissait ouverts
sont tranchés le même jour par Félix et Yacine. Les références au code sont relues sur `main` au
commit `50e012b`.

## Pourquoi

`docs/configuration.md:6-10` dresse la liste des fonctions d'OpenBot non retenues pour Escouade :
« courtiers Composio et Arcade, Slack et Teams par OpenTag, SMS Twilio, courriel entrant par Amazon
SES, appels vocaux OpenAI ou xAI, apprentissage automatique, édition personnelle et application de
bureau, Web Bot Auth, proxys résidentiels ». L'élagage de la v1 (`docs/v1.md`, point 1, #14) a retiré
les dossiers `desktop/` et `mobile/` et les harnais sans image. Il n'a pas retiré ce qui, dans l'app et
le serveur, sert encore ces fonctions. L'analyse de cohérence du 5 décembre 2026, faite sur `main` au
commit `b162f4e` et revérifiée ici sur `50e012b`, trouve :

- **des écrans qui les proposent**, en anglais pour la plupart :
  - Paramètres > Configuration compte « More apps » (Composio, Arcade) et « Slack and Teams »
    (OpenTag) comme « à configurer », avec la pastille de la barre latérale ;
  - Administration > Plugins invite à poser la clé de Composio ;
  - chaque fiche de collègue IA a une ligne « Vous joindre » qui ne propose que Slack, Teams et SMS,
    tous inertes ;
  - Administration > Permissions garde « Local computer access » et « Add Bots to Slack and Teams » ;
  - Paramètres > Apparence propose trois habillages de l'amont, OpenDots, OpenDuet et OpenFuse ;
- **des variables qui les ouvrent seules** : `COMPOSIO_API_KEY` construit le courtier, `OPENTAG_*`
  ouvre Slack et Teams, `OPENBOT_EDITION=personal` ouvre l'édition personnelle et ses écrans ;
- **des restes du bureau et du mobile qui tournent** :
  - l'authentification sert encore la connexion de l'application de bureau, page anglaise
    « Sign in to OpenBot » comprise, dans une zone sensible ;
  - l'outil `host_list_folders` est offert à chaque collègue IA ;
  - `CLAUDE_CODE_OAUTH_TOKEN` ou `CHATGPT_AUTH_FILE`, que `.env.example` propose encore, empêchent le
    serveur de démarrer ;
- **la mécanique de la télémétrie produit**, coupée mais appelée à chaque réponse.

Les courtiers, OpenTag, Twilio, SES et la voix mènent à des services hors UE ; le bureau et le
mobile, à des clients qu'Escouade ne livre pas ; les habillages, à une autre interface, en anglais.
Le dossier d'homologation devrait justifier chacun des premiers.

Principe : en v1, une fonction non retenue est fermée et masquée. Rien ne la montre, et aucune
variable seule ne la rouvre. Son code part ensuite, fonction par fonction (question 1).

## Objectifs et non-objectifs

Objectifs :

- En v1, aucun écran, aucune ligne de réglage, aucun interrupteur ni aucun lien ne propose une
  fonction non retenue.
- Aucune variable seule n'ouvre une fonction non retenue. Le serveur ignore ses variables, les nomme
  au démarrage en français, et démarre. Au pilote, ou avec le retrait du code (question 5).
- Les variables du bureau et du mobile ne rouvrent rien, même avec la porte. En v1 déjà, le serveur
  démarre quelles qu'elles soient.
- Aucun collègue IA ne reçoit un outil d'une fonction retirée.
- L'authentification ne sert plus la connexion de l'application de bureau ni celle de l'application
  mobile.
- Plus tard, le code de chaque fonction non retenue part, avec ses tests, ses variables et ses
  pages de documentation. `docs/souverainete/plan-retrait-intelligence.md:128-131`, « Reste à
  retirer », est alors vide.
- `docs/configuration.md`, le guide du RSSI et le guide de l'administrateur disent ce qui est fermé
  et comment.

Non-objectifs :

- Les défauts fermés des fonctions retenues (modèle, réseau, actions, Google Drive, Notion, mémoire,
  coffre), le provisionnement de Composio par `scripts/start.sh` et les lignes Composio et
  télémétrie de `.env.example:495-512` et `:606-611` : spec 08, issue 5.
- Le nom « OpenBot » et les liens vers `github.com/CopilotKit` dans ce qui reste : spec 10. Un texte
  ou un lien qui part avec une fonction non retenue part ici.
- Traduire ce qui reste, par exemple les lignes « AI model » et « Bot computer » de la liste
  Configuration : spec 11, qui passe tout `server/src` en codes au pilote.
- Le chart Helm et la part Kubernetes de `scripts/promote-kubernetes.ts` : spec 12.
- L'extension Recorder et son transport : [#139](https://github.com/wevalue-consulting/escouade/issues/139)
  et [#32](https://github.com/wevalue-consulting/escouade/issues/32). Les polices et le logo PNG
  d'OpenBot : [#67](https://github.com/wevalue-consulting/escouade/issues/67). La bannière
  d'auto-hébergement et les noms d'Intelligence restants :
  [#106](https://github.com/wevalue-consulting/escouade/issues/106).
- Les canaux retenus pour joindre une personne : Tchap
  ([#10](https://github.com/wevalue-consulting/escouade/issues/10)) et le courriel IMAP/SMTP
  ([#5](https://github.com/wevalue-consulting/escouade/issues/5)). Ils rouvriront « Vous joindre »
  et « Où vont les nouvelles ».
- L'apprentissage d'Escouade ([#61](https://github.com/wevalue-consulting/escouade/issues/61),
  `docs/souverainete/apprentissage.md`) : il est retenu. Seul l'apprentissage d'OpenBot, par
  Intelligence, ne l'est pas, et il est déjà retiré du code.
- Vérifier Albert dans la liste Configuration, qui affiche « Non vérifié » pour un point d'accès
  compatible OpenAI (`server/src/setup/checklist.ts:333-338`) : ce n'est pas une fonction non
  retenue. Issue à part, hors de cette spec.

## Ce qui existe déjà

1. **La liste, et l'élagage fait.** `docs/configuration.md:6-10` renvoie les fonctions non retenues à
   la référence d'origine, en anglais (`docs/amont-openbot/configuration-reference.md`). Le plan
   (`plan-retrait-intelligence.md:102-131`) note l'élagage de décembre 2026 et ce qui « reste à
   retirer » (`:128-131`) : Paramètres > Cet ordinateur, `app/src/lib/desktop/`,
   `server/src/host-access/`, `desktop-connection-failure.ts`, `agents/plan-model.ts` et l'envoi par
   Expo. Le commentaire de passation de #14 (3 décembre 2026) laisse six points « une PR par
   point », sans issue :
   1. le code du bureau ;
   2. le mobile ;
   3. les lignes de `shared/harnesses.json` et de `shared/model-providers.json` sans image ;
   4. les exemples `langgraph-bot`, `mastra-bot`, `pydantic-ai-bot`, `fintech`, `personal` ;
   5. l'outillage de publication (décision en attente) ;
   6. `prompt.txt` et les pages du bureau dans `docs/amont-openbot/`.
2. **Des portes fermées par défaut, une par fonction.** Chaque fonction s'ouvre par ses propres
   variables :
   - Composio et Arcade par `COMPOSIO_API_KEY` et `ARCADE_API_KEY`, lues à `config.ts:1768-1769` :
     le courtier est construit par `selectProviderWiring` (`server/src/index.ts:1011-1021`), et
     `index.ts:3193-3195` ne fait que remplir la liste Configuration ;
   - Slack et Teams par `OPENTAG_SHARED_SECRET` et `OPENTAG_URL`, les SMS par `TWILIO_*`
     (`server/src/delivery/routes.ts:421-460`) ;
   - le courriel entrant par `OPENBOT_INBOUND_EMAIL_DOMAIN`
     (`server/src/responsibilities/email.ts:32`) ;
   - la voix par `VOICE_PROVIDER`, avec `VOICE_BASE_URL` exigée pour OpenAI
     (`server/src/voice/config.ts:18-41`) ;
   - Web Bot Auth par `WEB_BOT_AUTH=on` et `WEB_BOT_AUTH_KEY` (`webBotAuthFromEnv`,
     `server/src/web-bot-auth.ts:139-145`, lu par `config.ts:1739`) ;
   - l'édition personnelle par `OPENBOT_EDITION=personal` (`server/src/config.ts:1750`).

   Le guide du RSSI le dit honnêtement (`docs/guide/rssi.md:34`, `:45-48`). Escouade a déjà resserré
   le push : `EXPO_PROJECT_ID` ne suffit plus, il faut aussi `OPENBOT_EXPO_PUSH=true`
   (`delivery/routes.ts:449-460`, `docs/configuration.md:80`).
3. **Les précédents de la porte unique.** `server/src/sovereign-defaults.ts` est importé en premier.
   Il force trois réglages (`FORCED`, `:20-24`) et en ferme trois tant que l'exploitant ne les a pas
   écrits (`CLOSED_BY_DEFAULT`, `:27-37`), une valeur vide comptant comme absente. Les anciennes
   variables d'Intelligence ne sont plus lues : `intelligenceLeftovers` (`config.ts:1282-1302`) les
   nomme pour un avertissement au démarrage (`index.ts:350`), sans les refuser.
4. **Les écrans qui proposent une fonction non retenue.**
   - Paramètres > Configuration : les lignes « More apps » (`checklist.ts:215-227`) et « Slack and
     Teams » (`:228-240`) restent « à configurer » sans clé. Leur lien mène au dépôt de CopilotKit
     (`:40`, `:139-140`, `:238`). La pastille de la barre latérale les compte
     (`app/src/components/settings/settings-sidebar.tsx:183`). Seule l'édition personnelle retire la
     ligne « Slack and Teams » (`checklist.ts:242-250`).
   - Administration > Plugins : « Plus d'applications »
     (`app/src/components/manage/plugins-list-page.tsx:326-372`) dit « Non configuré. Définissez
     COMPOSIO_API_KEY sur ce déploiement… » (`app/src/lib/plugins/provider-vocabulary.ts:198-200`).
     Le commentaire `:332-337` assume ce choix : « The row states the setting rather than hiding the
     feature ». Quatre routes y mènent : `admin/plugins/composio.tsx`, `admin/plugins/arcade.tsx`,
     `connections.browse.composio.tsx`, `connections.browse.arcade.tsx`.
   - Fiche d'un collègue IA, ligne « Vous joindre »
     (`app/src/components/bot-profile/settings-rows.tsx:106-118`), et sa page
     (`app/src/routes/_authed/_app/bots.$agentId.reach.tsx:16-19`) : « Poursuivez une conversation
     avec ce collègue IA dans Slack, Microsoft Teams ou par SMS ». Par défaut, chaque canal dit « Pas
     encore configuré. L'administrateur doit d'abord activer Slack et Teams. »
     (`app/src/components/delivery/reaching-you.tsx:187`). Seule l'édition personnelle masque la
     ligne (`settings-rows.tsx:202-216`).
   - Paramètres > Notifications, section « Où vont les nouvelles »
     (`app/src/components/settings/update-routing.tsx:133`) : notification sur téléphone (Expo),
     Slack, Teams, SMS. Sans canal, un administrateur y lit « Comment les configurer », un lien vers
     la documentation d'OpenTag de l'amont (`CHANNEL_SETUP_DOCS`, `:41-42`, `:144-156`). « Vos appareils » et « Envois
     récents » sont déjà masqués ([#71](https://github.com/wevalue-consulting/escouade/issues/71)).
   - Administration > Permissions : `localComputer`, « Local computer access », et `slackTeams`,
     « Add Bots to Slack and Teams » (`server/src/admin/capabilities.ts:67-70`, `:80-83`), vrais par
     défaut (`:117`, `:120`), rendus par
     `app/src/components/admin/controls/capabilities-section.tsx`.
   - Administration > Modèle : les sources « Abonnement ChatGPT » et « Abonnement Claude »
     (`app/src/components/admin/controls/model-sections.tsx:55-56`), quand le serveur les annonce.
   - Paramètres > Apparence, ligne « Skin » (`app/src/routes/_authed/settings/index.tsx:79`,
     `app/src/skins/skin-picker.tsx:47`) : OpenDots, OpenDuet, OpenFuse (`opendots/index.ts:13`,
     `openduet/index.ts:8`, `openmuse/index.ts:15`). Chaque habillage redessine sa navigation et ses
     écrans, en anglais, et dessine l'orbe d'OpenBot. `app/src/skins/` compte 40 fichiers suivis,
     `skin-picker.tsx` compris, et 5 970 lignes ; un seul appelle `t()`. Le choix est gardé sur le compte (`shared/user-preferences.ts:13-26`, `SKIN_IDS`,
     défaut `openbot`).
   - Déjà masqués par #71 : Paramètres > Cet ordinateur, Administration > Ordinateurs > Dossiers de
     cet ordinateur (« Écrans masqués », `docs/guide/administrateurs.md:596-611`, mutants de
     `server/scripts/mutants-menage-v1.ts`). Le signal est l'absence de l'application de bureau
     (`window.__TAURI_INTERNALS__`, `app/tests/this-computer-hors-bureau.test.ts`).
5. **Le bureau et le mobile, côté serveur.**
   - Authentification : le plugin Better Auth `electron` (client `openbot-desktop`) est enregistré
     sans condition (`server/src/auth/index.ts:245`). `GET /api/auth/desktop` sert, sans
     `OPENBOT_ORGANIZATION_AUTH_URL`, une page anglaise « Sign in to OpenBot »
     (`server/src/app.ts:688-695`, `server/src/auth/native-browser.ts:44`) qui renvoie un code vers
     `http://127.0.0.1:<port>/organization-auth/callback` (`native-browser.ts:23-25`).
     `EXPO_PROJECT_ID` active le plugin `expo` et l'origine `openbotmobile://`
     (`auth/index.ts:232-240`, `:39`, `:391`).
   - Outils : le courtier `host-access` est toujours construit (`index.ts:1606`), ses routes montées
     (`app.ts:1668-1670`). `host_list_folders` est poussé dans la liste d'outils de chaque exécution
     (`host-access/tools.ts:222-250`, `index.ts:1768`), même sans bureau connecté.
   - Modèles par abonnement : avec `CLAUDE_CODE_OAUTH_TOKEN` ou `CHATGPT_AUTH_FILE`,
     `planModelForEnvironment` exige une image de harnais que le dépôt ne construit plus, et lève
     sinon (`agents/plan-model.ts:31-47`). L'appel a lieu au chargement (`copilot.ts:492`, via
     `index.ts:753`) : le serveur ne démarre pas. `.env.example:248-253` propose ces deux variables.
     `OPENBOT_MODEL_OAUTH_FILE` ouvre une passerelle OAuth vers Google et xAI
     (`server/src/provider-oauth.ts:55-64`, `index.ts:3000-3001`).
   - Approbations : le réglage `hostCommands` (`server/src/approvals/service.ts:538-541`),
     `hostCommandPolicy` (`:547-559`) et le vocabulaire « shared with OpenBot Desktop »
     (`approvals/rule-vocabulary.ts:96`).
6. **L'édition personnelle.** `scripts/use-personal-edition.sh:34` demande de remplir « the
   Intelligence settings ». `.env.personal.example:3` renvoie à `docs/personal-edition.md`, absent
   (la page est dans `docs/amont-openbot/`). Le paquet `examples/personal` nomme le produit OpenBot
   (`brand.yaml:7`), et le serveur le charge par défaut dans cette édition
   (`server/src/tenant-package.ts:1008`). La mémoire y est coupée pour une raison disparue, « local
   Intelligence whose licence leaves memory out » (`server/src/memory/tools.ts:82`). Le guide en
   parle encore (`administrateurs.md:214`, `:223`, `:550`, `:932` ; `agents.md:375` ; `rssi.md:27`,
   `:502`, `:513`).
7. **La télémétrie produit.** `OPENBOT_PRODUCT_TELEMETRY=0` est forcée (`sovereign-defaults.ts:23`)
   et `productExportEnabled` rend faux (`server/src/telemetry/product.ts:88-93`). Restent :
   - côté serveur, la route `/api/telemetry/product-events` (`app.ts:788-792`), `product.ts`
     (665 lignes, client de `@copilotkit/shared`), `product-boundaries.ts`, `product-routes.ts`,
     `desktop-telemetry.ts` ;
   - les propriétés de chaque exécution (`copilot.ts:3125-3129`, `app_id: "openbot"`) ;
   - côté app, `app/src/lib/product-telemetry.ts` et `TelemetryAssistantMessage`, monté dans
     `app/src/routes/_authed/_app/bot.tsx:297`.
8. **Le reste hérité.**
   - Une quinzaine de routes ne font que rediriger, pour d'anciens liens d'OpenBot
     (`app/src/lib/agents/legacy-routes.ts:4-5`).
   - `shared/harnesses.json` garde 13 harnais dont l'image n'est plus construite, plus `byo-url`.
   - Le paquet `examples/fintech` sert de paquet de test à 12 fichiers de `server/tests`.
   - Les fixtures `learned-skills.ts` et `learned-skill-archive.ts` n'ont plus d'importeur.
   - Le test « personal memory retains Automatic Learning catalog… »
     (`server/tests/memory-runtime.test.ts:100`) fige un comportement de Learning.
   - `scripts/integrate-upstream.ts` prépare une fusion avec l'amont, que le fork ne fait plus.
9. **Les garde-fous de texte.** `tests/no-intelligence-in-user-copy.test.ts` et
   `tests/no-composio-in-user-copy.test.ts` lisent l'arbre syntaxique des textes de l'app, du
   serveur et de l'extension, et refusent ces deux noms dans ce qu'une personne lit.

## Ce qu'on ajoute

### 1. Une seule porte, dans `sovereign-defaults.ts` (pilote ; trois points en v1)

**Tranché le 5 décembre 2026 par Félix et Yacine** (question 5). En v1, seulement trois choses,
marquées « v1 » ci-dessous :

- le courtier `host-access` n'est plus construit ;
- `planModelForEnvironment` ne fait plus tomber le serveur ;
- `.env.example` est nettoyé (les deux abonnements, Twilio, Expo et SES sous « Non retenu par
  Escouade »).

La porte elle-même passe au pilote administration, ou disparaît avec le retrait du code (#200). Le
guide du RSSI dit déjà vrai sans elle : ces fonctions sont fermées tant que leur variable n'est pas
posée (`rssi.md:34`, `:45-48`). Ce qui suit décrit la porte entière, pour le pilote, avec les trois
points v1.

- **La variable.** `OPENBOT_UPSTREAM_FEATURES` (nom proposé, au préfixe gardé en v1) liste les
  fonctions non retenues que l'exploitant rouvre, par leur clé. Sans elle,
  `server/src/sovereign-defaults.ts` retire de l'environnement les variables de chaque fonction,
  avant que tout autre module ne les lise. Une clé inconnue refuse le démarrage : « La fonction
  “<clé>” de OPENBOT_UPSTREAM_FEATURES n'existe pas. Clés admises : composio, arcade, opentag,
  twilio, inbound-email, voice, web-bot-auth, personal-edition. »

  | Fonction | Clé (proposée) | Variables retirées sans la clé |
  |---|---|---|
  | Courtier Composio | `composio` | `COMPOSIO_*` |
  | Courtier Arcade | `arcade` | `ARCADE_*` |
  | Slack et Teams par OpenTag | `opentag` | `OPENTAG_*` |
  | SMS par Twilio | `twilio` | `TWILIO_*` |
  | Courriel entrant par Amazon SES | `inbound-email` | `OPENBOT_INBOUND_EMAIL_*` |
  | Voix en direct, OpenAI ou xAI | `voice` | `VOICE_*` |
  | Web Bot Auth | `web-bot-auth` | `WEB_BOT_AUTH`, `WEB_BOT_AUTH_*` |
  | Édition personnelle | `personal-edition` | `OPENBOT_EDITION` quand elle vaut `personal` |

- **Sans porte : le bureau et le mobile.** Leur client n'est pas livré : aucune clé ne rouvre leurs
  variables, toujours retirées. Ce sont `OPENBOT_DESKTOP_HOST_TOKEN` (`index.ts:2952`),
  `CLAUDE_CODE_OAUTH_TOKEN`, `CHATGPT_AUTH_FILE`, `OPENBOT_MODEL_OAUTH_FILE`, `EXPO_PROJECT_ID`,
  `EXPO_ACCESS_TOKEN` et `OPENBOT_EXPO_PUSH`. Conséquences :
  - `planModelForEnvironment` ne lève plus : le serveur démarre (v1 : sans la porte, il ne rend
    aucun plan pour ces variables) ;
  - les sources « Abonnement ChatGPT » et « Abonnement Claude » ne sont jamais annoncées ;
  - la passerelle OAuth vers Google et xAI ne s'ouvre pas ;
  - le push par Expo ne part pas.
- **Les proxys résidentiels** ne sont pas une fonction : c'est un usage de `EGRESS_PROXY_DEFAULT`,
  qui reste pour le proxy d'entreprise (`docs/configuration.md:599-603`). La liste de
  `configuration.md` cesse de les nommer.
- **Le démarrage le dit.** Sur le modèle d'`intelligenceLeftovers`, le serveur nomme, par leur nom
  seul, les variables retirées, dans un avertissement en français : « Variables ignorées :
  COMPOSIO_API_KEY, OPENTAG_URL. Ces fonctions ne sont pas prises en charge. OPENBOT_UPSTREAM_FEATURES
  les rouvre, sans prise en charge (voir docs/configuration.md). » Pour le bureau et le mobile : « …
  servent l'application de bureau ou l'application mobile, qui ne sont pas livrées. »
- **Le navigateur le sait.** `/api/capabilities` annonce les clés rouvertes (`upstreamFeatures`, nom
  proposé). L'app ne montre un écran d'une fonction non retenue que si sa clé y figure.
- **Les outils du bureau** (v1). Le courtier `host-access` n'est plus construit et ses routes ne sont plus
  montées. `hostAccessTools` n'entre plus dans la liste d'outils (`index.ts:1768`, `:2305`,
  `:2980`). Le code part avec l'issue 4.
- **Les textes.** Dans le même commit :
  - `docs/configuration.md:6-10` donne la table, la variable et la mention « non prise en charge :
    rouverte à vos risques, sans test ni guide » ;
  - le guide du RSSI réécrit ses lignes `rssi.md:34` et `:45-48` : « Fermé, sans variable qui le
    rouvre seule. OPENBOT_UPSTREAM_FEATURES le rouvre, sans prise en charge. » ;
  - la ligne « Notifications mobiles » devient « Retirées : l'application mobile n'est pas livrée » ;
  - (v1) `.env.example:248-253` perd les deux abonnements ; `:558-582`, Twilio, Expo et SES, passent
    sous « Non retenu par Escouade ». Les lignes Composio et télémétrie restent à la spec 08 : les
    deux issues se coordonnent sur ce fichier.

### 2. Les écrans masqués (v1, avant l'ouverture aux Valuers)

| Écran | En v1, d'après les signaux « non configuré » |
|---|---|
| Paramètres > Configuration, « More apps » et « Slack and Teams » | Le serveur ne construit pas ces lignes tant que le courtier ou OpenTag n'est pas configuré. Ni ligne, ni pastille, ni lien vers CopilotKit. Configurée, la ligne revient sans lien. |
| Administration > Plugins, « Plus d'applications » | Absente sans courtier configuré (`apps.configured` faux). Les quatre routes des courtiers ramènent alors à la liste d'où elles partent. |
| Fiche d'un collègue IA, « Vous joindre » | Absente tant qu'aucun canal n'est disponible (`available` faux pour chacun). La route `/bots/$agentId/reach` ramène à la fiche. Tchap (#10) la rouvrira. |
| Paramètres > Notifications, « Où vont les nouvelles » | Absente tant qu'aucun canal n'est disponible, et son lien vers OpenTag avec elle. « Points de suivi » reste ; la description de la page ne promet plus de choisir où recevoir les nouvelles. |
| Administration > Permissions | Sans « Local computer access » (signal « pas de bureau » de #71) ; sans « Add Bots to Slack and Teams » sauf Slack et Teams configurés (`chat`). La valeur en base reste, non lue. |
| Administration > Modèle | Jamais « Abonnement ChatGPT » ni « Abonnement Claude » : l'app ne les montre que si le serveur les annonce, ce qu'il ne fait que sur un plan, et l'issue 1 ne rend plus de plan. |
| Paramètres > Apparence, « Skin » | Absente, sans condition (question 2). Un choix gardé autre que `openbot` se lit `openbot` ; `/s/$screen` ramène à l'accueil. |
| Écrans de l'édition personnelle (`settings/_personal`) | Atteints seulement sous `OPENBOT_EDITION=personal`, comme aujourd'hui (`edition` de `/api/capabilities`, `_personal.tsx:17`). |

- Chaque écran masqué l'est par une condition qu'un test vérifie, et chaque condition a son mutant,
  sur le modèle de `server/scripts/mutants-menage-v1.ts` (#71) : le script sort en erreur si un
  mutant survit.
- **Les signaux** (question 5, tranchée) : les écrans se masquent d'après les signaux « non
  configuré » qui existent déjà, sans `upstreamFeatures` : `apps.configured` et `chat` de
  `/api/capabilities` (`index.ts:3193-3197`), `available` de chaque canal, `edition`, et la liste
  Configuration construite d'après les clés. Cette issue ne dépend pas de l'issue 1. Si la porte
  vient au pilote, sa clé s'ajoute à ces conditions (§1, « Le navigateur le sait »). Réserve, à
  vérifier dans l'issue : certaines lignes n'ont pas de signal. Les habillages n'en ont aucun : ils se
  masquent sans condition. « Local computer access » dépend du signal « pas de bureau » de #71, pas
  du courtier ni des canaux.
- Le guide de l'administrateur, « Écrans masqués » (`administrateurs.md:596-611`), liste ces écrans
  et dit ce qui les rouvre. `docs/guide/agents.md` ne parle d'aucun : rien à y changer.

### 3. L'authentification sans le bureau ni le mobile (v1)

Partent :

- le plugin `electron` (`auth/index.ts:245`) ;
- la route `/api/auth/desktop` (`app.ts:68`, `:688-695`) et `server/src/auth/native-browser.ts` ;
- le plugin `expo` et l'origine `openbotmobile://` (`auth/index.ts:39`, `:232-240`, `:391`) ;
- la page de retour du bureau (`app/src/routes/_authed/desktop-return.tsx`,
  `app/src/components/desktop/desktop-return.tsx`).

Ce retrait est petit, et il ferme une surface de session dans une zone sensible, avant
l'homologation : il entre en v1, pour l'homologation et non pour l'ouverture aux Valuers
(question 4). Le guide du RSSI le dit dans sa section sur l'authentification. La connexion Entra
depuis le navigateur ne change pas.

### 4. Le retrait du code, fonction par fonction (plus tard)

Règles communes :

- Une PR par fonction, qui retire son code, ses tests, ses variables, ses lignes de
  `docs/configuration.md` et de `.env.example`, et ses pages de `docs/amont-openbot/` qui ne
  décrivent qu'elle.
- Si la porte existe, la clé de la fonction sort de `OPENBOT_UPSTREAM_FEATURES`. Ses variables rejoignent la liste des
  variables « plus lues », nommées au démarrage comme celles d'Intelligence.
- Un test qui ne couvre que le code retiré part avec lui : ce n'est pas un test mis de côté
  (CLAUDE.md, règle 3). Un test d'une fonction gardée qui citait la fonction retirée est réécrit.
- Une donnée déjà en base (connexion Composio, liaison OpenTag, choix d'habillage, permission) reste,
  non lue. La purger demanderait une migration : l'issue le propose si une instance en a.

| Fonction | Ce qui part (ordre de grandeur) |
|---|---|
| Application de bureau | `app/src/lib/desktop/`, `app/src/components/desktop/`, `server/src/host-access/` (≈ 2 000 lignes) ; `this-computer.tsx` (657), `usage-data.tsx`, `update-banner.tsx`, `desktop-connection-failure.ts`, `agents/plan-model.ts` (498, importé par 5 modules), `provider-oauth.ts` ; `hostCommands`, `hostCommandPolicy` et « OpenBot Desktop » des approbations ; le service compose `agent-harness` ; la ligne `administrateurs.md:377` (« la fenêtre OpenBot Desktop ») et la mention de `rssi.md:32`. |
| Application mobile | `server/src/delivery/push.ts` (Expo), les variables `EXPO_*` et `OPENBOT_EXPO_PUSH`, « Vos appareils » et la notification sur téléphone. |
| Édition personnelle | `OPENBOT_EDITION`, `scripts/use-personal-edition.sh`, `.env.personal.example`, `examples/personal`, `app/src/routes/_authed/settings/_personal*`, les branches `personal` de l'app et du serveur, `TRADEMARKED` de `brand-name.tsx`, le test `memory-runtime.test.ts:100` ; les mentions du guide (`administrateurs.md:214`, `:223`, `:550`, `:932`, `agents.md:375`, `rssi.md:27`, `:502`, `:513`). |
| Harnais sans image | Les 13 entrées de `shared/harnesses.json` à image `agent-*`, leurs lignes de `model-providers.json`, et les exemples `langgraph-bot`, `mastra-bot`, `pydantic-ai-bot`. `byo-url` reste. |
| Courtiers Composio et Arcade | `server/src/plugins/composio*`, `composio-client/`, `route-groups/composio-apps.ts` (≈ 8 300 lignes), Arcade (≈ 2 950), `plugins/broker.ts` (1 284) ; leurs écrans et `provider-vocabulary.ts` ; les formes de Composio citées par `approvals/policy.ts:705`, `:734`, `approvals/rule-check.ts:110`, `approvals/rule-translate.ts:63`. |
| Slack et Teams par OpenTag | `server/src/delivery/opentag.ts` et `opentag-agent.ts` (1 337 lignes), `server/src/identity/slack-redeem.ts`, la permission `slackTeams`, « Vous joindre » dans sa forme actuelle. |
| SMS par Twilio | `server/src/delivery/twilio.ts`, la vérification du numéro. |
| Courriel entrant par SES | `server/src/responsibilities/email.ts` (442 lignes), sa route. |
| Voix en direct | `server/src/voice/`, son écran. La dictée (`TRANSCRIPTION_*`) reste. |
| Web Bot Auth | `server/src/web-bot-auth.ts` et `agent-computer/src/web-bot-auth.ts`, avec leurs tests. |
| Habillages | `app/src/skins/` (40 fichiers, `skin-picker.tsx` compris), `/s/$screen`, `SKIN_IDS` réduit à `openbot`, leurs tests (`app/tests/skins*`, `avatar-skin.test.tsx`) ; puis `agent-orb.tsx`, `ai-core.tsx` et les styles `.agent-orb`, que plus rien ne rend (spec 10). |

### 5. Le ménage (plus tard)

- **Télémétrie produit** : la route `/api/telemetry/product-events`, `product.ts`,
  `product-boundaries.ts`, `product-routes.ts`, `desktop-telemetry.ts`, les propriétés de
  `copilot.ts:3125-3129`, `app/src/lib/product-telemetry.ts` et `TelemetryAssistantMessage`.
  `OPENBOT_PRODUCT_TELEMETRY=0` reste dans `FORCED` : il ne coûte rien et protège un ancien `.env`.
- **Redirections héritées** : partent celles qu'aucun texte produit par Escouade ne cite encore.
  L'issue vérifie chaque route par une recherche des liens que le code écrit (consignes, cartes,
  propositions de compétence).
- **`examples/fintech`** : les 12 fichiers de test qui le chargent passent sur
  `examples/service-public` ou sur un paquet de `server/tests/fixtures`, puis l'exemple part.
- **Fixtures orphelines** : `learned-skills.ts`, `learned-skill-archive.ts`.
- **Outillage de l'amont** : `scripts/integrate-upstream.ts`, `tests/upstream-integration.test.ts`,
  `tests/upstream-upgrade-publish.test.ts` et la page `docs/amont-openbot/upstream-upgrades.md`
  (question 3).
- **`app/src/lib/copilot/broken-stream.ts`**, qui décrit une panne de la passerelle d'Intelligence :
  proposé à #106, qui suit les noms d'Intelligence restants.

## Autres voies écartées

1. **Tout retirer en v1.** Écartée : environ 20 000 lignes, dont des parts des approbations et de
   l'identité, zones sensibles. La v1 n'a besoin que de ce qui se voit et de ce qui s'ouvre. Une
   porte fermée se teste en une issue ; un retrait se relit fonction par fonction.
2. **Traduire et garder.** Écartée : on traduirait les écrans d'une fonction qu'Escouade ne prend pas
   en charge, et la question de l'homologation resterait.
3. **Refuser le démarrage** quand une variable non retenue est posée, comme `THREAD_STORE=intelligence`.
   Écartée : un `.env` d'essai bloquerait le serveur pour une fonction dont personne ne veut. Ignorer
   et nommer suffit, puisque rien ne sort. Le refus reste pour une clé inconnue de la porte, qui est
   une faute de frappe.
4. **Masquer sans fermer.** Écartée : une variable seule rouvrirait le flux, sans écran pour le voir.
5. **Garder le code pour suivre l'amont.** Écartée. Le serveur d'OpenBot n'est plus publié depuis
   `v1.1.0` (`docs/securite/amont-apres-v1.0.3.md:14-18`), et le fork ne suit plus ses versions
   (`plan-retrait-intelligence.md:104-105`). Un correctif serveur se réécrit, il ne se reprend pas
   (`amont-apres-v1.0.3.md:21-24`). L'app reste récupérable, mais elle a divergé : interface en
   français, élagage. Garder du code mort n'allège aucune fusion, puisqu'il n'y en a plus.
6. **Une variable par fonction** (`OPENBOT_COMPOSIO=on`…). Écartée : une liste unique se lit d'un coup
   dans le guide du RSSI et se teste par une seule table.
7. **Laisser `OPENBOT_EXPO_PUSH` rouvrir le push.** Écartée : l'application mobile n'est pas livrée.
   Rouvrir le push enverrait des notifications à un client que personne ne construit.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Un déploiement qui se servait de Composio ou d'OpenTag le perd quand la porte arrive (pilote) ou quand son code part (#200). | En v1, rien ne change pour lui : les écrans suivent les signaux « configuré ». Ensuite, le démarrage nomme les variables ignorées et la clé qui les rouvre ; la note de version le dit. L'instance WeValue tourne déjà : après la mise à jour, son exploitant lit le journal de démarrage, qui nomme toute variable ignorée. |
| La porte oublie une variable, et une fonction reste ouverte. | Au pilote, avec la porte : une liste de fichiers par fonction ; un test y cherche les lectures de variables (`process.env.X`, `environment.X`, `optional(environment, "X")`) et compare ce qu'il trouve à la table. Un test démarre le serveur complet avec toutes ces variables posées et vérifie qu'aucune connexion ne sort de la boucle locale, sur le modèle de `server/tests/egress-copilotkit.integration.test.ts`. |
| Des tests démarrent le serveur avec une fonction non retenue. | Au pilote, avec la porte. La plupart des tests passent leur environnement à `loadConfig` et n'importent pas `sovereign-defaults.ts`. L'issue relève ceux qui démarrent le serveur complet ; ils posent la clé, seul usage admis. |
| Un ancien lien mène à un écran masqué. | Chaque route masquée ramène à l'écran parent, comme pour #71. |
| Le retrait touche les approbations et l'identité. | Une PR par fonction, label `zone-sensible`, revue d'agent. Les règles d'approbation gardent leurs tests ; seuls changent les cas qui citaient une forme de Composio. |
| La spec 08 et cette spec réécrivent `.env.example` et le guide du RSSI en même temps. | Lignes partagées : Composio et télémétrie à la spec 08, le reste ici. La seconde PR se rebase sur la première. |
| Retirer `examples/fintech` casse 12 fichiers de test. | Les tests changent de paquet avant le retrait, dans la même PR. |
| Le retrait du code laisse des données en base (connexion Composio, liaison OpenTag, choix d'habillage, permission). | Elles restent, non lues. Une purge demanderait une migration avec `DROP` : elle attend le go explicite de Félix, comme pour #32. Aucune issue v1 de cette spec ne retire de données ni n'ajoute de migration. |

## Questions ouvertes

La session de pilotage a relu ces questions le 5 décembre 2026 (PR #173), et Félix et Yacine ont
tranché le même jour les choix qu'elle leur laissait. Les marques sont celles de la spec 08 :
« Tranché le 5 décembre 2026 par Félix et Yacine », « Tranché par le pilotage le 5 décembre
2026 ». Une question sans marque se tranche avec
sa proposition, sauf avis contraire d'un mainteneur (règle du README).

1. **Fermer et masquer en v1, retirer le code ensuite ?** C'est la décision 3 proposée par #170, à
   valider par Félix et Yacine. Proposition : oui. En v1, les écrans se masquent et trois points se
   ferment côté serveur (question 5). La porte `OPENBOT_UPSTREAM_FEATURES`, documentée comme « non
   prise en charge », et sans porte pour le bureau et le mobile, vient au pilote ou disparaît avec le
   code. Le code part ensuite, une fonction par issue. Le coût de fusion avec l'amont n'entre pas en
   compte : il n'y a plus de fusion (voie écartée 5).
2. **Les habillages.** **Tranché par le pilotage le 5 décembre 2026.** Masqués en v1, retirés plus
   tard. Le choix gardé sur le compte se lit `openbot`, et `/s/$screen` ramène à l'accueil. Le code
   part ensuite, avec l'orbe d'OpenBot qu'ils sont les derniers à dessiner (spec 10).
3. **L'outillage de l'amont.** **Tranché par le pilotage le 5 décembre 2026.**
   `scripts/integrate-upstream.ts` et ses deux tests partent, puisque le fork ne fusionne plus
   l'amont. `scripts/update.ts`, `scripts/update-local.ts` et `scripts/release-manifest.ts` servent
   la mise à jour d'une instance : ils restent, et la mention d'`integrate-upstream.ts` dans
   `scripts/update-local.ts` part avec lui. La spec 12 ne les touche pas.
4. **L'authentification du bureau et du mobile en v1.** **Tranché par le pilotage le 5 décembre
   2026.** Oui (§3), pour l'homologation, pas pour l'ouverture aux Valuers. Le changement est petit,
   il ferme une surface de session dans une zone sensible, et il précède l'homologation.
5. **La porte unique : en v1 ou plus tard ?** **Tranché le 5 décembre 2026 par Félix et Yacine** :
   en v1, seulement trois choses : `host-access` n'est plus construit, `planModelForEnvironment` ne
   fait plus tomber le serveur, `.env.example` est nettoyé. L'issue 2 masque les écrans d'après les
   signaux « non configuré » qui existent déjà, sans dépendre de l'issue 1 (réserve au §2 : les
   habillages et « Local computer access »). La porte passe au pilote administration, ou disparaît
   avec l'issue 5 (#200). Elle coûte cher (taille L : une table des variables, un test qui prouve que
   chaque variable est couverte, un test de sortie réseau), et le guide du RSSI dit déjà vrai sans
   elle (`rssi.md:34`, `:45-48`).
   Écartées : toute la porte en v1 ; rien de l'issue 1 en v1.
6. **Ce qui précède l'ouverture de l'instance WeValue aux Valuers.** **Tranché le 5 décembre 2026
   par Félix et Yacine** : (b), comme la question 8 de la spec 08. L'issue 2 (les écrans en anglais
   et sans effet) passe avant les Valuers ; l'issue 1, réduite à ses trois points v1, et l'issue 3
   passent avant l'homologation. Un Valuer voit les écrans ; il ne voit ni la porte ni
   l'authentification du bureau.
   Écartées : (a), les issues 1 à 3 avant les Valuers ; (c), rien avant les Valuers.

## Terminé quand

Issue 1, fermer côté serveur (v1, trois points, question 5) :

- Avec `CLAUDE_CODE_OAUTH_TOKEN` ou `CHATGPT_AUTH_FILE` posée, le serveur démarre (test).
- `host_list_folders` n'est dans la liste d'outils d'aucun collègue IA, et `/api/host-access`
  répond 404 (test).
- `.env.example` ne propose plus les deux abonnements, et range Twilio, Expo et SES sous « Non
  retenu par Escouade ».

La porte, au pilote, si elle ne disparaît pas avec l'issue 5. Ces critères quittent #181 pour
[#206](https://github.com/wevalue-consulting/escouade/issues/206) :

- Un test démarre le serveur complet, sans `OPENBOT_UPSTREAM_FEATURES`, avec les variables de chaque
  fonction de la table, du bureau et du mobile posées. Le serveur démarre et nomme chaque variable
  dans un avertissement en français. Aucun client de courtier, d'OpenTag, de Twilio, de SES, de voix
  ni de Web Bot Auth n'est construit, et aucune connexion ne sort de la boucle locale.
- `server/tests/sovereign-defaults.test.ts` vérifie que chaque clé rouvre ses variables et elles
  seules, qu'aucune clé ne rouvre celles du bureau et du mobile, et qu'une clé inconnue refuse le
  démarrage avec son message.
- Chaque variable lue par le code d'une fonction non retenue est couverte. Une liste de fichiers par
  fonction ; un test y cherche `process.env.X`, `environment.X` et `optional(environment, "X")`, et
  compare ce qu'il trouve à la table.
- `docs/configuration.md` et `docs/guide/rssi.md` disent la porte.

Issue 2, les écrans :

- Les tests de l'app vérifient chaque ligne de la table du §2, avec et sans son signal
  « configuré », et chaque condition a son mutant. Les habillages se vérifient absents sans
  condition. Le script de mutants
  sort en erreur si un mutant survit, comme `server/scripts/mutants-menage-v1.ts`.
- `docs/guide/administrateurs.md` (« Écrans masqués ») dit les écrans masqués et ce qui les rouvre.

Issue 3, l'authentification :

- `/api/auth/desktop` répond 404, et aucun plugin `electron` ni `expo` n'est enregistré (test).
- La connexion Entra depuis le navigateur passe toujours (tests existants verts).
- Le guide du RSSI dit, dans sa section sur l'authentification, que l'application de bureau et
  l'application mobile ne s'y connectent plus.

Plus tard :

- Pour chaque fonction retirée, aucun fichier de sa liste ne reste. Si la porte existe, sa clé n'y est plus
  admise ; ses variables sont nommées au démarrage comme « plus lues ». `bun test` et
  `bunx tsc --noEmit` passent dans `server/` et `app/`.
- `agent-orb.tsx` et `ai-core.tsx` sont retirés, et `rg AgentOrb app/src` ne trouve rien.
- `plan-retrait-intelligence.md:128-131`, « Reste à retirer », est vide, et le plan note le retrait.

## Découpage en issues

Toutes dans le dépôt `escouade`, lot hors lot. Le ménage v1 déjà fusionné (#31, #37, #42, #71, PR
#57) n'a fait aucune des suppressions de cette spec : #71 a masqué quatre écrans et filtré les
harnais du formulaire, mais leur code reste, et `shared/harnesses.json` aussi
(`shared/harnesses.ts:104-111`) ; #31 a retiré Learning, pas l'édition personnelle.

1. Fermer côté serveur, en trois points : le courtier `host-access` n'est plus construit et les
   outils `host_*` quittent la liste, `planModelForEnvironment` ne fait plus tomber le serveur,
   `.env.example` est nettoyé (§1) (v1, avant l'homologation ; question 5 tranchée). La porte
   `OPENBOT_UPSTREAM_FEATURES`, le bureau et le mobile sans porte, `configuration.md` et le guide du
   RSSI passent au pilote ([#206](https://github.com/wevalue-consulting/escouade/issues/206)), ou disparaissent avec l'issue 5. Zone sensible : oui, sortie réseau ;
   `server/src/sovereign-defaults.ts` au pilote, avec la porte. Prérequis : aucun. Vient après #179 (spec 08, issue 5), avec qui elle partage les lignes Composio de `.env.example`. La
   porte, si elle reste au pilote, rend sans objet le point 1 de #5 (SES, déjà fermé par défaut) et les points
   Slack de #104. [#181](https://github.com/wevalue-consulting/escouade/issues/181).
2. Masquer les écrans des fonctions non retenues : Configuration, Plugins, « Vous joindre »,
   Notifications, Permissions, Modèle, habillages, avec leurs mutants et le guide de
   l'administrateur (§2) (v1, avant l'ouverture aux Valuers). Zone sensible : non. Prérequis : aucun ; les
   écrans se masquent d'après les signaux « non configuré », sans l'issue 1 (question 5 tranchée).
   Suite de #71.
   [#182](https://github.com/wevalue-consulting/escouade/issues/182).
3. Retirer de l'authentification les connexions de l'application de bureau et de l'application
   mobile (§3) (v1, avant l'homologation). Zone sensible : oui, `server/src/auth/`. Prérequis :
   aucun, indépendante. Reprend une part des points 1 et 2 du commentaire de passation de #14, et
   retire une tâche à #193 (la page « Sign in to OpenBot »). [#183](https://github.com/wevalue-consulting/escouade/issues/183).
4. Retirer le code de l'application de bureau, de l'application mobile, de l'édition personnelle et
   des harnais sans image (§4) (plus tard). Zone sensible : oui, `server/src/approvals/` et
   `server/src/auth/organization.ts`. Prérequis : issues 1 à 3. Reprend les points 1 à 4 du
   commentaire de passation de #14, sauf `examples/fintech` (issue 6), et les pages du bureau de son
   point 6. Plusieurs PR. [#199](https://github.com/wevalue-consulting/escouade/issues/199).
5. Retirer le code des courtiers, d'OpenTag, de Twilio, de SES, de la voix, de Web Bot Auth et des
   habillages, une PR par fonction (§4) (plus tard). Zone sensible : oui,
   `server/src/identity/slack-redeem.ts` et `server/src/approvals/`. Prérequis : issues 1 et 2 ;
   pour les habillages, spec 10, issue 1 (l'orbe remplacée ailleurs). Environ 20 000 lignes, rend
   sans objet la part Slack de #104. [#200](https://github.com/wevalue-consulting/escouade/issues/200).
6. Ménage : télémétrie produit, redirections héritées, `examples/fintech`, fixtures orphelines,
   outillage d'intégration de l'amont (§5) (plus tard). Zone sensible : non. Prérequis : aucun
   (question 3 tranchée). Reprend le point 5 du commentaire de passation de #14, pour la part
   d'intégration de l'amont ; `prompt.txt` (point 6) reste à #106. [#201](https://github.com/wevalue-consulting/escouade/issues/201).

Hors spec, rattachée à cette spec par un non-objectif : Albert vérifié dans la liste Configuration
([#192](https://github.com/wevalue-consulting/escouade/issues/192)). Elle vient après #175 (spec 08,
issue 1), qui touche les mêmes fichiers ; le pilotage la propose au pilote administration, puisque
seul l'écran de l'administrateur est touché.
