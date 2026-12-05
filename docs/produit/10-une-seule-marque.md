<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 10 · Une seule marque

Statut : proposée le 5 décembre 2026 d'après l'analyse de cohérence de `main`
([#170](https://github.com/wevalue-consulting/escouade/issues/170)), à relire par la session de
pilotage de Félix. Le remplacement de l'orbe par le logo d'Escouade est décidé par Yacine,
mainteneur, le 5 décembre 2026.

Étape : v1 pour l'orbe et les liens d'aide, pilote administration pour le reste. Lot : hors lot.

## Pourquoi

Escouade est ce fork ; OpenBot est le projet d'origine. Une personne qui utilise Escouade devrait
voir une seule marque : le nom de produit que donne le paquet de l'instance (`tenant.product_name`,
« Escouade » par défaut) et le logo d'Escouade. L'analyse de cohérence du 5 décembre 2026, faite sur
`main` au commit `b162f4e` et revérifiée ici sur `2eee433`, trouve encore :

- **l'orbe d'OpenBot** à l'accueil de la personne : page de connexion, première connexion (et
  Découvrir, qui la rejoue depuis #163), fin de création d'un collègue IA, entrée « Nouveau collègue
  IA ». Ses couleurs sont celles de CopilotKit (`app/src/lib/orb-palette.ts:17`, « all inside the
  CopilotKit family ») ;
- **des liens d'aide vers `github.com/CopilotKit`** : la documentation anglaise de l'amont, pour un
  produit configuré autrement, vers des ancres qui n'existent pas dans le fork ;
- **« OpenBot » dans ce que dit le serveur** : des refus qu'une personne lit, dont un écrit pour
  Escouade, des journaux, des messages de démarrage, l'extension Recorder ;
- **des noms hérités que l'exploitant écrit** : `COPILOTKIT_OPENAI_API=chat` dans le profil
  souverain, environ 75 variables `OPENBOT_*`, et des noms `openbot` dans le compose.

« Escouade » est un nom de code (`CLAUDE.md`, `FORK.md`). Chaque « Escouade » écrit en dur devra
changer avec le nom définitif ; le nom lu dans le paquet, lui, suit.

Principe :

- ce qu'une personne lit nomme le produit du paquet, ou ne nomme rien (« ce déploiement ») ;
- ce que lit l'exploitant nomme le logiciel par une seule constante ;
- seul le projet d'origine s'appelle OpenBot.

## Objectifs et non-objectifs

Objectifs :

- En v1, l'orbe d'OpenBot n'est plus dessinée là où elle tient lieu de marque : le logo d'Escouade
  la remplace (décidé).
- En v1, là où l'orbe figure un collègue qui écoute, travaille ou a fini, la tête du collègue IA la
  remplace (proposition, question 1).
- À la fin, `AgentOrb` n'est rendue nulle part, et son code part.
- En v1, aucun lien d'aide ne mène à `github.com/CopilotKit`. Chacun mène à une page servie par le
  déploiement (proposition, question 2), ou disparaît. Un test refuse `github.com/CopilotKit` dans ce
  qui arrive à l'écran.
- Au pilote, aucun « OpenBot » dans les textes, refus, registre et journaux du serveur, des
  ordinateurs et du modèle. Le nom vient du paquet. Un test refuse « OpenBot » dans ce qui arrive à
  l'écran ou au journal.
- Au pilote, l'extension Recorder, si elle reste (#139), porte le nom et les icônes d'Escouade, et
  parle français.
- Au pilote, une méthode pour renommer les variables et les noms du compose sans casser une
  installation (question 3).

Non-objectifs :

- Traduire : spec 11. Ne changent ici que les textes qui contiennent « OpenBot » ou qui partent avec
  un lien, et l'extension Recorder, que la spec 11 ne couvre pas (§7).
- Les fonctions non retenues et leurs textes : spec 09. Y vont « Slack and Teams », Composio,
  « OpenBot sender context » (OpenTag, `server/src/delivery/opentag-agent.ts:299`), l'édition
  personnelle et son « OpenBot™ », les propriétés de télémétrie (`server/src/copilot.ts:3125-3129`),
  le code du bureau.
- Le côté anglais des `t()` de l'app, son « Escouade » écrit en dur côté français, le sous-titre
  réécrit au démarrage : PR [#167](https://github.com/wevalue-consulting/escouade/pull/167)
  (#121), ouverte. Cette spec s'appuie dessus et ne la refait pas.
- Les paquets de police et le logo PNG d'OpenBot
  ([#67](https://github.com/wevalue-consulting/escouade/issues/67)) ; la bannière
  d'auto-hébergement et les noms d'Intelligence
  ([#106](https://github.com/wevalue-consulting/escouade/issues/106)). Elles gardent leurs issues.
- Le transport du Recorder ([#139](https://github.com/wevalue-consulting/escouade/issues/139),
  [#32](https://github.com/wevalue-consulting/escouade/issues/32)).
- Le nom du chart Helm : spec 12, question 3.
- `LICENSES/MIT-OpenBot.txt` et les mentions d'origine : gardés (`CLAUDE.md`).

## Ce qui existe déjà

1. **Le nom du produit.**
   - Serveur : `productName()` (`shared/product-name.ts`) rend le `product_name` du paquet, posé au
     démarrage, ou « Escouade » (`DEFAULT_PRODUCT_NAME`, `:21`). #24, #115 et #118 l'ont fait citer
     par les consignes des collègues IA, leurs refus d'outils et de nombreuses erreurs du serveur.
     `server/tests/identite-produit.test.ts` le vérifie sous un autre nom, « Brigade ».
   - App : `appConfig.brand.productName`, écrit par `scripts/generate-app-config.ts`. La PR #167
     ajoute `app/src/lib/product-name.ts` (`PRODUCT`, `deProduit()`, `queProduit()`), le cite des
     deux côtés de `t()`, et compte par fichier, dans `app/tests/product-name.test.ts`, les lignes
     qui disent OpenBot ou Escouade dans `app/src`. Ses exceptions : les fichiers du bureau et du
     Recorder.
   - Le guide (`docs/guide/administrateurs.md:190-214`) dit où le nom apparaît encore. « Restent
     sous le nom OpenBot » : l'application de bureau et sa page de connexion, l'extension Recorder,
     l'apprentissage « en cours de retrait », le texte anglais de l'interface (#121).
   - #118 a laissé deux « décisions produit » : renommer l'application de bureau, depuis retirée, et
     l'extension Recorder.
2. **L'orbe d'OpenBot.**
   - `AgentOrb` (`app/src/components/agents/orb/agent-orb.tsx`, 459 lignes) s'appuie sur `ai-core.tsx`
     (395 lignes), aux états `idle`, `listening`, `thinking`, `streaming`, `done`, `error`
     (`:16-22`). Sa palette par défaut est rose, bleu, violet, magenta (`agent-orb.tsx:126-131`).
     Sans graine, l'orbe est « OpenBot's own mark » (`app/src/components/onboarding/demo-orb.tsx`).

   | Où | Taille, état | Ce qu'elle figure |
   |---|---|---|
   | Connexion, au-dessus de « Se connecter à <produit> » (`app/src/routes/sign.tsx:205`, `:212`) | 56 px, repos | la marque |
   | Entrée « Nouveau collègue IA » (`app/src/routes/_authed/_app/channel/new.tsx:366`) | 24 px, repos | la marque |
   | Fin de création d'un collègue IA (`app/src/components/agents/new-bot-sheet.tsx:630-656`) | 88 px, `done`, coche verte ajoutée | le collègue créé |
   | Première connexion et Découvrir, étape Nom (`app/src/components/onboarding/name-step.tsx:92`, `:130`) | 128 px, `listening` puis `done` | « OpenBot's orb, listening while somebody types their name » (`:104`) |
   | Bienvenue (`onboarding/demos/welcome-demo.tsx:89`, via `welcome-step.tsx:78`, `routes/_authed/onboarding.tsx:247`, `routes/_authed/decouvrir.tsx:63`) | 72 px, écoute, réfléchit, a fini | un collègue au travail |
   | Démonstration de l'ordinateur (`demos/computer-demo.tsx:32`) | 28 px, réfléchit | un collègue au travail |
   | Démonstration de l'équipe (`demos/team-demo.tsx:103-108`) | 44 px, graine du collègue, réfléchit ou repos | chaque collègue |
   | Habillages OpenDots, OpenDuet, OpenFuse (`skins/opendots/frame.tsx:184`, `skins/openduet/header.tsx:174`, `skins/openmuse/frame.tsx:177`) | | la marque |

   - Tests : `app/tests/orb-palette.test.ts`, `onboarding-name-step.test.tsx:194` (« the orb is
     OpenBot's own… »), `onboarding-orb-room.test.tsx`, qui vérifie dans un vrai Chromium que l'étape
     Nom dessine son orbe en entier (la spec 03 s'appuie sur ce montage), et les tests des
     habillages.
3. **Le logo et les têtes.**
   - `EscouadeLogo` (`app/src/components/layout/escouade-logo.tsx`), un SVG décoratif (`aria-hidden`),
     est le dessin du site et de l'icône (`app/public/icons/escouade.svg`). Il est dessiné dans
     `layout/escouade-band.tsx:30` et `onboarding/onboarding-frame.tsx:127`.
   - `OpenBotLogo` (`app/src/components/edition/openbot-logo.tsx`) est le même dessin sous l'ancien
     nom, utilisé par `browser/browser-screen.tsx:350` et `:462`.
   - `ColleagueFace` (`app/src/components/agents/colleague-face.tsx`) a cinq états : `idle`,
     `working`, `thinking`, `waiting`, `done` (`:29-34`). Il n'a pas d'état « écoute ». Il porte un
     nom accessible et les marqueurs de la spec 07 (#86, #160, fermées). `BotOrb` dessine déjà la tête
     « partout où OpenBot dessinait son orbe » pour un collègue (`app/src/components/agents/bot-orb.tsx:7-8`).
4. **Les liens d'aide.**

   | Où | Cible | Qui le voit |
   |---|---|---|
   | Paramètres > Configuration, ligne du modèle (`server/src/setup/checklist.ts:300`, `QUICK_START` `:41`) | `github.com/CopilotKit/openbot#quick-start` | l'administrateur, ligne pas prête |
   | Configuration, ligne de l'ordinateur (`checklist.ts:285`) | `…/docs/configuration.md#computer-and-supervisor` | idem |
   | Configuration, « More apps » (`checklist.ts:139-140`, `:226`) | `…/docs/plugins/composio.md`, `arcade.md` | idem |
   | Configuration, « Slack and Teams » (`checklist.ts:238`) | `…#slack-and-microsoft-teams-opentag-pairing` | idem |
   | Notifications, « Comment les configurer » (`app/src/components/settings/update-routing.tsx:40-41`, `:144-156`) | même ancre | l'administrateur, sans canal |
   | Application Routines, « Documentation » (`server/src/plugins/catalogue.ts:950`, rendu par `app/src/components/manage/plugin-page.tsx:1386-1398`) | `…/OpenBot/blob/main/docs/routines.md` | qui ouvre l'application |
   | Cet ordinateur, données d'utilisation (`app/src/components/settings/usage-data.tsx:19-20`) | `…/desktop/TELEMETRY.md` | personne : écran masqué |

   Le fork n'a ni `docs/plugins/` ni ces ancres : sa section est « Postes et superviseur »
   (`docs/configuration.md:541`). Il a sa propre page des routines, en français (`docs/routines.md`).
   Le dépôt du fork est privé : un lien vers lui mènerait à une page introuvable. L'app embarque déjà
   un rendu de Markdown (`streamdown`, `app/package.json:49`).
5. **« OpenBot » hors de l'app.** Lignes de texte (hors commentaires) qui le disent :
   `server/src` 45, `shared` 11, `agent-computer/src` 9, `agent-bot/src` 1, `worker/src` 1,
   `extension/src` 117 dans 38 fichiers. Par sorte :
   - **refus qu'une personne lit** :
     - `server/src/computer/client.ts:214-215` (« inside OpenBot's own network »), écrit pour
       Escouade (#63), renvoyé en 403 par `computer/routes.ts:390`, alors que la phrase voisine dit
       « this deployment's » (`:218`) ;
     - `server/src/identity/types.ts:33` (« This account is already linked to another OpenBot
       user. ») ;
     - `server/src/browser/routes.ts:270`, `:283` et `browser/bot-browser.ts:85`, `:105`
       (« Quit OpenBot, open it again », conseil du bureau donné en mode à une personne, le défaut de
       `.env.example:44`) ;
     - `server/src/recorder/guard.ts:247-248`, `recorder/routes.ts:151`, `:200`, `:368` ;
     - `server/src/computer/policy-network.ts:369`, `:371` ;
     - `agent-computer/src/egress.ts:449`, et `Basic realm="OpenBot"` (`:844`, `:999`), que le
       navigateur peut afficher ;
   - **journaux et démarrage** : `server/src/index.ts:3251` (« OpenBot server listening »),
     `worker/src/index.ts:32`, `server/src/relist.ts:31`, `:38`,
     `server/src/model-availability-check.ts:75`, `server/src/config.ts:1245` ;
   - **textes lus par le modèle** :
     - les descriptions de contexte de `copilot.ts:2666-2688` (« OpenBot standing role »…), réservées
       par `RESERVED_MASTRA_CONTEXT_DESCRIPTIONS` (`:2637-2643`) et lues par
       `server/tests/tool-selection.integration.test.ts` ;
     - `server/src/memory/tools.ts:60-63` ;
     - `sudo openbot-apt` (`server/src/computer/headless-tools.ts:243`, `Dockerfile:233-253`,
       `docker/openbot-apt`), que le collègue IA peut répéter ;
   - **gardés à dessein** : `shared/harnesses.ts:189` reconnaît l'ancien nom d'un harnais ;
     `shared/approval-outcomes.ts:35` garde l'ancienne phrase comme clé de traduction, jamais
     envoyée.

   « Escouade » est écrit en dur là où le paquet devrait parler :
   - pour une personne : `server/src/agents/external-endpoint.ts:104`, `:112`,
     `server/src/consommation/budget.ts:79`, `server/src/plugins/microsoft-graph.ts:682`,
     `server/src/documents/pdf-text.ts:450`, `:456`, `:479` ;
   - pour l'exploitant : `server/src/index.ts:357`, `server/src/config.ts:1272` ;
   - dans le titre de la page et le manifeste de l'application (`app/index.html:6`, `:13`,
     `app/public/manifest.webmanifest:2-3`).
6. **L'extension Recorder**, masquée tant qu'un enregistrement n'a pas de destination
   (`app/src/lib/recorder/destination.ts:20-22`).
   - Nom « OpenBot Recorder » (`extension/src/manifest.ts:73`, `:81`), description « …so an OpenBot
     Bot can learn to do it. » (`:76`).
   - Politique d'entreprise : clé `OpenBotUrl`, « OpenBot address », et « Allowed Intelligence
     addresses » (`extension/public/managed_schema.json:4-10`).
   - Hôte natif `ai.copilotkit.openbot.recorder` (`shared/recorder-extension.json:2`) ; icônes PNG
     de l'orbe (`extension/public/icons/`).
   - Textes en anglais, pages en `lang="en"` (`extension/src/pages/*/index.html:2`) : « This browser
     is not connected to OpenBot. Open OpenBot, go to Settings, Browsers… »
     (`extension/src/pages/options/options.tsx:173`), « Confirm this is your OpenBot. »
     (`extension/src/pages/connect/connect-page.tsx:116`).
   - Ce que l'Enregistreur collecte, montré par Paramètres > Navigateurs, est en anglais et envoie
     vers « the learning part of your organization's OpenBot backend » (`shared/recorder-disclosure.ts:13`,
     `:23`). Le navigateur de la personne s'appelle « ${productName()} browser »
     (`server/src/browser/person.ts:37`).
   - Construite dans l'image de l'ordinateur (`agent-computer/Dockerfile:13`, `:77-78`). L'app
     l'appelle déjà « Enregistreur Escouade »
     (`app/src/components/settings/browsers/this-browser.tsx:193`).
7. **Les noms hérités que l'exploitant écrit.**
   - Le préfixe `OPENBOT_` est gardé, par choix écrit (`README.md:135-136`,
     `docs/configuration.md:6-7`, `.env.souverain.example:3`). Environ 75 noms distincts dans le code,
     les scripts, `.env.example` et le compose ; le profil souverain en écrit 7. #170 propose de les
     garder pour la v1 (décision 4).
   - `COPILOTKIT_OPENAI_API=chat` est dans le profil (`.env.souverain.example:29`) et dans « Brancher
     Albert » (`administrateurs.md:216-226`). Le runtime de CopilotKit, en 1.85.0
     (`server/package.json:25`), choisit Chat Completions pour tout hôte autre qu'OpenAI ou Azure
     depuis la 1.79 (`copilot.ts:502-503`). La ligne serait donc inutile pour Albert. Aucun test ne
     le vérifie.
   - `COPILOTKIT_TELEMETRY_DISABLED` est forcée par le serveur (`sovereign-defaults.ts:21`), et le
     profil l'écrit quand même (`:8`).
   - Le compose dit `openbot` 35 fois : base, utilisateur et mot de passe (`docker-compose.yml:17-19`),
     image `openbot-server` (`:66`, `:100`, `:230`), profil `openbot` (`:94`, `:228`), domaine de
     confiance SPIRE `openbot.local` (`:430-432`), préfixe de projet par défaut, services
     `openbot-*`.
   - Ailleurs : les paquets `@openbot/*`, le courriel `dev@openbot.local` du compte local
     (`server/src/auth/dev-actor.ts:28`).

## Ce qu'on ajoute

### 1. Le logo d'Escouade là où l'orbe tient lieu de marque (v1, décidé)

- `sign.tsx:205` et `channel/new.tsx:366` dessinent `EscouadeLogo`, à la même taille. Le logo reste
  décoratif : le titre « Se connecter à <produit> » et le libellé « Nouveau collègue IA » portent le
  sens.
- Toute autre place où l'orbe figure le produit suit la même règle. L'issue les recherche par
  `rg "AgentOrb|DemoOrb" app/src`.
- `OpenBotLogo` se fond dans `EscouadeLogo` : un seul composant pour un seul dessin.
  `browser-screen.tsx` importe le second.
- Le logo ne s'anime pas. L'entrée de la page de connexion garde son mouvement (`motion`), qui
  s'arrête sous `prefers-reduced-motion`, comme aujourd'hui.

### 2. La tête du collègue là où l'orbe figure un collègue (v1, proposition)

| Où | Aujourd'hui | Proposé |
|---|---|---|
| Démonstration de l'équipe | orbe à la graine du collègue, `thinking` ou repos | `ColleagueFace` à sa graine (`avatarSeed`), `working` ou `idle` ; au repos quand la démonstration ne joue pas (`still`) |
| Bienvenue | orbe sans graine : écoute, réfléchit, a fini | la tête de l'Assistant général du paquet par défaut (`tete-06`, `examples/service-public/agents.yaml:19`) : `idle`, `thinking`, `done` |
| Démonstration de l'ordinateur | orbe sans graine, réfléchit | même tête, `working` |
| Étape Nom | orbe sans graine, écoute puis a fini | même tête, `idle` puis `done` |
| Fin de création d'un collègue IA | orbe `done` et coche verte ajoutée | la tête du collègue créé, `done`, 88 px. La coche ajoutée part : le marqueur « a fini » de la spec 07 la porte déjà. La tête du formulaire (`new-bot-sheet.tsx:452-458`) glisse vers elle (`layoutId`), tête vers tête. |

- Dans les démonstrations, la tête est décorative (`aria-hidden` sur son conteneur) : le texte de
  l'étape porte le sens. Dans la fin de création, elle garde son nom accessible.
- La graine fixe `tete-06` est une proposition : l'Assistant général est le premier collègue que
  rencontre la personne. Si le paquet de l'instance ne le livre pas, la tête reste `tete-06`. C'est
  un dessin, pas un collègue.
- L'étape Nom garde la place que le test en Chromium vérifie : la tête et ses marqueurs sont dessinés
  en entier sous la barre des étapes. Le test est réécrit, pas retiré.
- Autre voie, si la question 1 l'écarte : le logo d'Escouade, immobile, dans ces cinq places.

### 3. Plus d'orbe, puis plus de code

- Après les §1 et §2, `AgentOrb` n'est plus rendue que par les habillages, que la spec 09 masque en
  v1 : l'orbe n'est plus rendue nulle part.
- Partent alors, avec l'issue 1 : `demo-orb.tsx`, `app/src/lib/orb-palette.ts` et son test. Le test
  de l'étape Nom (`:194`) est réécrit pour la tête.
- Partent avec le code des habillages (spec 09, issue 5) : `agent-orb.tsx`, `ai-core.tsx`, les styles
  `.agent-orb` (`app/src/styles.css:336-360`) et `ORB_GLOW_REACH`. Le code de l'orbe est retiré, pas
  gardé : rien ne le rend, et le garder laisserait un dessin d'OpenBot prêt à revenir.

### 4. Des liens d'aide servis par le déploiement (v1, proposition)

- **Les pages.** Le déploiement sert, en lecture seule et aux personnes connectées, les pages de
  documentation de sa propre version : `docs/guide/*.md`, `docs/configuration.md` et
  `docs/routines.md`. Elles sont à l'adresse `/aide/<page>` (nom proposé). La liste est fixée dans un
  seul module. Les fichiers sont lus au moment de la construction de l'app et rendus par
  `streamdown`, avec leurs images de `docs/assets/`. Le contenu n'a qu'une source : rien n'est
  recopié à la main.
- **Les liens dans ces pages.** Un lien vers une autre page servie devient `/aide/<page>`. Un lien
  vers une page non servie, ou vers une issue du dépôt (privé), est rendu en texte. Un lien externe
  reste un lien : c'est la personne qui le suit, le déploiement n'envoie rien.
- **Les cibles.**

  | Lien | Devient |
  |---|---|
  | Configuration, ligne du modèle | `/aide/administrateurs#brancher-albert` |
  | Configuration, ligne de l'ordinateur | `/aide/configuration#postes-et-superviseur` |
  | Application Routines, « Documentation » | `/aide/routines` |
  | Configuration, « More apps » et « Slack and Teams » ; Notifications, « Comment les configurer » | plus de lien. Ces écrans disparaissent sans la porte de la spec 09 ; s'ils reviennent, ils n'ont pas de guide du fork. |
  | Cet ordinateur, données d'utilisation | plus de lien. L'écran part avec la spec 09. |

- **Le test des liens.** Un test lit chaque lien d'aide de l'app et du serveur, et vérifie qu'il
  nomme une page servie et un titre de cette page, sous la forme de l'ancre que produit le rendu.
  Renommer un titre du guide sans mettre à jour le lien fait échouer le test.
- **Pourquoi pas ailleurs.**
  - Le dépôt du fork sur GitHub est privé : la page serait introuvable. Il est hors du déploiement,
    et sa branche `main` n'est pas la version installée.
  - Le site public est hors du déploiement : chaque clic y mène, et son contenu ne suit pas la
    version installée.
  - Retirer tous les liens priverait l'administrateur d'aide, là où il en a besoin.
- Avant de toucher à la page servie, l'issue consulte Modern Web Guidance (`CLAUDE.md`).

### 5. Un garde-fou : ni `github.com/CopilotKit`, ni « OpenBot »

- `tests/no-openbot-in-user-copy.test.ts` (nom proposé), sur le modèle de
  `tests/no-intelligence-in-user-copy.test.ts` : il lit l'arbre syntaxique des textes (chaînes,
  gabarits, texte JSX) de `app/src`, `server/src`, `shared`, `worker/src`, `agent-computer/src`,
  `agent-bot/src`, `supervisor/src` et `extension/src`. Il ignore les commentaires, les identifiants,
  les noms de variables et les tests. Contrairement au garde-fou d'Intelligence, il lit aussi les
  appels de journal.
- En v1 (issue 2), il refuse `github.com/CopilotKit`, sans distinction de casse : aucune exception.
- Au pilote (issue 3), il refuse aussi le mot « OpenBot ». Chaque exception porte sa raison et doit
  encore trouver son texte, comme les exceptions `NOT_SHOWN` du garde-fou d'Intelligence. Exceptions
  attendues : la reconnaissance de l'ancien nom (`shared/harnesses.ts:189`), la clé de traduction
  (`approval-outcomes.ts:35`), les anciens noms de contexte réservés (§6), et les textes du code du
  bureau jusqu'à son retrait (spec 09, issue 4). Pour « OpenBot », `extension/src` entre dans le
  garde-fou avec l'issue 4 (§7), ou sort du dépôt avec l'extension.
- Il s'ajoute à `app/tests/product-name.test.ts` de la PR #167, qui compte aussi « Escouade » dans
  l'app, et au test du catalogue de la spec 11, qui refuse « OpenBot » dans les textes traduits. Il
  ne les remplace pas.

### 6. Le nom du paquet dans ce que disent le serveur, les ordinateurs et le modèle (pilote)

- **Pour une personne.** Chaque refus, erreur ou texte du serveur que lit une personne cite
  `productName()`, construit à l'appel, ou dit « ce déploiement ». Cela vaut pour les textes du §5 de
  « Ce qui existe déjà » et pour les « Escouade » écrits en dur. Les conseils du bureau (« Quit
  OpenBot, open it again ») disent quoi faire sans application de bureau. Ce qui reste en anglais est
  traduit par la spec 11, pas ici.
- **Pour l'exploitant.** Journaux et messages de démarrage nomment le logiciel par une seule
  constante (`DEFAULT_PRODUCT_NAME`, `shared/product-name.ts:21`), puisque le paquet n'est pas
  toujours lu à ce moment. Le jour du nom définitif, une ligne change.
- **Pour le modèle.**
  - Les descriptions de contexte perdent « OpenBot » (par exemple « standing role »). Les anciens
    noms restent réservés dans `RESERVED_MASTRA_CONTEXT_DESCRIPTIONS`, pour qu'une conversation
    ancienne ne les réinjecte pas.
  - `openbot-apt` prend un nom neutre (proposé : `apt-restreint`), dans `Dockerfile`, `docker/` et la
    description de l'outil. La règle de `sudoers` est relue dans la même PR.
- **Le `realm` de l'authentification** du proxy de l'ordinateur (`Basic realm="OpenBot"`) prend le
  nom du logiciel.
- **L'app.** Le titre de la page et le manifeste (`app/index.html:6`, `:13`,
  `app/public/manifest.webmanifest:2-3`) sont écrits par `scripts/generate-app-config.ts` depuis le
  paquet, comme `appConfig`.
- **Le registre.** Aucun type d'événement ne dit « OpenBot ». Un libellé déjà en base (« OpenBot
  browser ») est remplacé à la prochaine ouverture de ce navigateur, comme le dit le guide
  (`administrateurs.md:203-204`).
- **Le test.** `server/tests/identite-produit.test.ts` s'étend à ces textes sous le nom « Brigade » :
  aucun ne dit « OpenBot » ni « Escouade ». Le garde-fou du §5 passe à « OpenBot ».

### 7. L'extension Recorder, si elle reste (pilote, proposition)

#118 a laissé ce renommage comme décision produit ; cette spec le propose.

- Si #139 garde l'extension : nom « Enregistreur Escouade », celui que l'app emploie déjà. Il est
  fixe, puisque l'extension sert n'importe quelle instance et ne connaît pas le paquet. Ses icônes
  viennent de `app/public/icons/escouade.svg`.
- Politique d'entreprise : les titres changent, la clé `OpenBotUrl` reste. Elle est déjà écrite dans
  les stratégies de groupe : la renommer casserait les postes. « Allowed Intelligence addresses »
  part avec le transport (#139).
- L'hôte natif prend un nom propre au fork, sans nom de domaine (proposé : `escouade.recorder`).
  L'identifiant de l'extension (`extensionId`) ne change pas.
- Ses textes passent en français, par les `_locales` de Chrome (français par défaut, pages en
  `lang="fr"`). Ils ne nomment plus de menu anglais. La spec 11 ne traduit pas l'extension : c'est ici.
- Ce que l'Enregistreur collecte (`shared/recorder-disclosure.ts`) prend la langue de la personne,
  comme les noms d'outils. Sa destination est réécrite avec #32 et #139 : plus de Learning. Le
  navigateur de la personne devient « Navigateur <produit> » en français.
- Condition proposée à #139 : les écrans de l'Enregistreur ne sont pas rouverts tant que ces textes
  ne sont pas en français.
- Si #139 retire l'extension, ce point tombe, sauf le nom du navigateur de la personne.

### 8. Les noms hérités : rien en v1, des alias au pilote (question 3)

En v1, `OPENBOT_*`, `COPILOTKIT_OPENAI_API` et les noms du compose restent (#170, décision 4). Au
pilote, la méthode proposée :

- **Une table d'alias**, dans un seul module, appliquée par `sovereign-defaults.ts` avant tout autre
  module. Le nouveau nom est lu en premier. L'ancien est recopié s'il est seul, et nommé une fois au
  démarrage, en français : « OPENBOT_SINGLE_USER est un ancien nom : écrivez <nouveau nom>. » Les
  deux posés avec des valeurs différentes refusent le démarrage. Les documents et les profils
  n'écrivent plus que les nouveaux noms. L'ancien nom est lu pendant deux versions, puis rejoint la
  liste des variables « plus lues ».
- **Le préfixe** se choisit avec le nom définitif, puisque « Escouade » est un nom de code. Autre
  voie : pas de préfixe, comme `APPRENTISSAGE`, `SEARXNG_URL` ou `LASUITE_*`.
- **`COPILOTKIT_OPENAI_API`.** Un test vérifie que le runtime choisit Chat Completions pour Albert
  sans la variable. Si oui, elle sort du profil et du guide. Sinon, le serveur la déduit de
  `OPENAI_BASE_URL`, comme `chooseOpenAIApi` (`copilot.ts:515-528`) le fait déjà pour Responses.
  `COPILOTKIT_TELEMETRY_DISABLED` sort du profil : le serveur la force.
- **Restent, invisibles ou liés aux données** :
  - le nom, l'utilisateur et le mot de passe de la base `openbot` ;
  - le domaine de confiance SPIRE `openbot.local`, que les identités déjà émises portent ;
  - les volumes `openbot_*` et le préfixe de projet du compose, qui nomment les données ;
  - les paquets `@openbot/*`, les identifiants (`openbot:learned-skills`, `dev-local-user`).

  Les renommer casserait une installation sans rien montrer à personne.
- **Changent avec alias** : le nom des images (`openbot-server` → nouveau nom, l'ancien gardé en
  repli par `${SERVER_IMAGE:-…}`) et le profil du compose (un service peut en lister deux, l'ancien
  et le nouveau). Le courriel `dev@openbot.local` du compte local prend un domaine neutre
  (`.invalid`), sans changer l'identifiant.

## Autres voies écartées

1. **Garder l'orbe et la recolorer aux couleurs d'Escouade.** Écartée par la décision de Yacine :
   l'orbe reste le dessin d'OpenBot, quelles que soient ses couleurs.
2. **Le logo partout, démonstrations comprises.** Pas écartée : c'est l'autre voie de la question 1.
3. **Des liens vers le dépôt du fork sur GitHub.** Écartée : privé, hors du déploiement, et pas à la
   version installée.
4. **Des liens vers le site public.** Écartée pour la v1 : chaque clic sort du déploiement, et le
   site ne suit pas la version installée. Le site peut publier le même guide pour qui découvre
   Escouade : c'est une autre affaire.
5. **Renommer les variables en v1.** Écartée : décision 4 proposée par #170. Le nom définitif n'est
   pas choisi, et un renommage sans alias casse chaque `.env`.
6. **Renommer la base, les volumes et le domaine SPIRE.** Écartée : invisibles pour une personne, et
   liés aux données ou aux identités déjà émises.
7. **Écrire « Escouade » en dur partout.** Écartée : c'est un nom de code, et une administration qui
   déploie peut nommer son instance.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Une tête dans les démonstrations fait croire à un vrai collègue. | Le texte de chaque étape dit ce qu'on montre ; la tête est décorative. Autre voie : le logo (question 1). |
| La page d'aide servie expose des détails de configuration. | Elle sert le guide du dépôt, rien de la configuration de l'instance, et seulement aux personnes connectées. |
| Un lien d'aide casse quand un titre du guide change. | Le test des liens échoue. |
| Le garde-fou bloque une PR pour un « OpenBot » légitime. | Exception avec sa raison, qui doit encore trouver son texte. |
| Renommer une description de contexte réinjecte l'ancienne dans une conversation ancienne. | L'ancien nom reste réservé ; `tool-selection.integration.test.ts` le vérifie. |
| Renommer `openbot-apt` ouvre `sudo` à autre chose. | Le nom change à ses trois endroits dans la même PR (`Dockerfile:247-253`, `docker/openbot-apt`, `headless-tools.ts:243`). Aucun test ne le couvre aujourd'hui : un test vérifie que la règle de `sudoers` et l'outil nomment le même chemin. |
| Une variable renommée casse un `.env`. | Alias lus pendant deux versions, nommés au démarrage ; refus si les deux disent autre chose. |
| La PR #167 n'est pas fusionnée quand l'issue 3 commence. | L'issue 3 l'attend : elle s'appuie sur `PRODUCT` et son garde-fou. |

## Questions ouvertes

1. **La tête du collègue, ou le logo, dans les démonstrations, l'étape Nom et la fin de création ?**
   Proposition : la tête, avec la graine `tete-06` dans les démonstrations sans collègue, et la tête
   du collègue créé à la fin de la création. Le logo est l'autre voie. Le logo sur la connexion et
   « Nouveau collègue IA » est décidé.
2. **Où mènent les liens d'aide ?** Proposition : aux pages du guide servies par le déploiement, à
   `/aide/<page>`. Autre voie : pas de lien, et un texte qui nomme la page et la section du guide.
3. **Les noms hérités au pilote.** Proposition : la table d'alias du §8. Le nouveau préfixe se choisit
   avec le nom définitif ; base, volumes, domaine SPIRE et paquets restent.
4. **Renommer l'extension Recorder ?** Proposition : oui, « Enregistreur Escouade », si #139 la
   garde ; la clé de politique `OpenBotUrl` reste.

## Terminé quand

En v1 :

- `rg "AgentOrb|DemoOrb" app/src` ne trouve que les habillages et le code de l'orbe, que la spec 09
  retire. La page de connexion et l'entrée « Nouveau collègue IA » dessinent `EscouadeLogo` (tests de
  rendu).
- Les démonstrations, l'étape Nom et la fin de création dessinent la tête retenue par la question 1
  (tests de rendu, test en Chromium de l'étape Nom réécrit). `rg OpenBotLogo app/src` ne trouve rien.
- Le garde-fou refuse `github.com/CopilotKit` dans `app/src`, `server/src`, `shared`, `worker/src`,
  `agent-computer/src`, `agent-bot/src`, `supervisor/src` et `extension/src`, et passe.
- `/aide/administrateurs`, `/aide/configuration` et `/aide/routines` s'affichent dans un déploiement
  de démonstration. Le test des liens vérifie chaque lien d'aide contre les titres des pages servies.
- `docs/guide/agents.md` (« Se connecter », « Créer un collègue IA ») et
  `docs/guide/administrateurs.md` disent le logo, les têtes et l'aide servie.

Au pilote :

- Le garde-fou refuse aussi « OpenBot » ; ses exceptions ont chacune leur raison.
- `server/tests/identite-produit.test.ts` vérifie, sous « Brigade », les refus, erreurs et textes du
  modèle du §6 : aucun ne dit « OpenBot » ni « Escouade ».
- Le titre de la page et le manifeste suivent le paquet (test de `generate-app-config`).
- La table d'alias a ses tests : nouveau nom seul, ancien seul, les deux égaux, les deux différents.
  `docs/configuration.md` et `.env.souverain.example` n'écrivent que les nouveaux noms.
- La section « Où le nom du produit apparaît encore » du guide de l'administrateur ne liste plus
  rien sous « Restent sous le nom OpenBot », ou seulement ce qu'une décision garde.

## Découpage en issues

Toutes dans le dépôt `escouade`, lot hors lot.

1. L'orbe remplacée : logo d'Escouade sur la connexion et « Nouveau collègue IA », tête du collègue
   dans les démonstrations, l'étape Nom et la fin de création, `OpenBotLogo` fondu dans
   `EscouadeLogo`, `demo-orb.tsx` et `orb-palette.ts` retirés (§1 à §3) (v1). Zone sensible : non.
   Prérequis : question 1 tranchée ; les états de la tête (#160, fermée) sont livrés. [#184](https://github.com/wevalue-consulting/escouade/issues/184).
2. Les liens d'aide : pages du guide servies par le déploiement, cibles des liens, test des liens,
   garde-fou sur `github.com/CopilotKit` (§4 et §5) (v1). Zone sensible : non. Prérequis : question 2
   tranchée ; indépendante de la spec 09, puisque les liens des fonctions non retenues partent dans
   tous les cas. [#185](https://github.com/wevalue-consulting/escouade/issues/185).
3. Le nom du paquet dans ce que disent le serveur, les ordinateurs et le modèle, et le garde-fou sur
   « OpenBot » (§5 et §6) (pilote administration). Zone sensible : oui, `server/src/identity/types.ts`
   et `server/src/computer/policy-network.ts`. Prérequis : PR #167 fusionnée ; spec 09, issue 3 (la
   page de connexion du bureau part). Les textes du code du bureau, que la spec 09 retire plus tard
   (issue 4), restent des exceptions du garde-fou, avec cette raison. Suite de #118, fermée. [#193](https://github.com/wevalue-consulting/escouade/issues/193).
4. L'extension Recorder au nom d'Escouade et en français : nom, icônes, titres de la politique, hôte
   natif, textes de l'extension, ce que l'Enregistreur collecte, nom du navigateur de la personne
   (§7) (pilote administration). Zone sensible : non. Prérequis : question 4 et #139 tranchées (si
   #139 retire l'extension, l'issue se réduit au nom du navigateur) ; #32 pour la destination. [#194](https://github.com/wevalue-consulting/escouade/issues/194).
5. Les noms hérités : table d'alias, nouveau préfixe, `COPILOTKIT_OPENAI_API` vérifiée ou déduite,
   images et profil du compose (§8) (pilote administration). Zone sensible : oui,
   `server/src/sovereign-defaults.ts`. Prérequis : question 3 tranchée et nom définitif choisi. [#195](https://github.com/wevalue-consulting/escouade/issues/195).
