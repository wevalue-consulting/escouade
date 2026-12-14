<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 10 · Une seule marque

Statut : proposée le 5 décembre 2026 d'après l'analyse de cohérence de `main`
([#170](https://github.com/wevalue-consulting/escouade/issues/170)), relue le même jour par la
session de pilotage de Félix (PR #173). Les questions 1, 2, 5 et 6 sont tranchées le 5 décembre
2026 par Félix et Yacine, la question 1 sur une proposition de Yacine ; la question 4, par le
pilotage le même jour ; la question 3 reste une proposition, pour l'issue 5, qui vient plus tard.

Spec 16 (7 décembre 2026, décision de Yacine confirmée par Félix le même jour) : l'image de l'équipe ne met
plus de chef d'équipe en tête, et n'a plus de pastille. Voir la
[spec 16](16-sans-chef-d-equipe-marque.md).

Étape : v1 pour l'orbe, avant l'ouverture de l'instance aux Valuers, et pour les liens d'aide,
pendant leurs premières semaines (question 5) ; pilote administration pour le nom côté serveur et
les pages d'aide servies ; plus tard pour l'extension Recorder et les noms hérités (question 6).
Lot : hors lot.

## Pourquoi

Escouade est ce fork ; OpenBot est le projet d'origine. Une personne qui utilise Escouade devrait
voir une seule marque : le nom de produit que donne le paquet (`tenant.product_name`, « Escouade »
par défaut) et le logo d'Escouade. Pour le serveur, c'est le paquet de l'instance, lu au démarrage ;
pour l'app, c'est le paquet utilisé pour construire l'image (« Ce qui existe déjà », §1). L'analyse
de cohérence du 5 décembre 2026, faite sur `main` au commit `b162f4e`, revérifiée sur `2eee433`,
puis relue par le pilotage sur `87f20c3` après la fusion de la PR #167, trouve encore :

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
  la remplace (question 1).
- En v1, là où l'orbe figure un collègue qui écoute, travaille ou a fini, la tête du collègue IA la
  remplace (question 1).
- À la fin, `AgentOrb` n'est rendue nulle part, et son code part.
- En v1, aucun lien d'aide ne mène à `github.com/CopilotKit`. Là où un lien aide, un texte nomme la
  page et la section du guide ; les autres disparaissent (question 2). Un test refuse
  `github.com/CopilotKit` dans ce qui arrive à l'écran.
- Au pilote, les liens d'aide mènent à des pages servies par le déploiement (question 2).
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
  (#121), fusionnée le 5 décembre 2026 (`87f20c3`). Cette spec s'appuie dessus et ne la refait
  pas.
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
   - App : `appConfig.brand.productName`, écrit au `prebuild` de l'app (`app/package.json:11`) par
     `scripts/generate-app-config.ts`. Ce script lit le paquet de `TENANT_PACKAGE_DIR`, ou
     `examples/service-public` quand elle n'est pas posée (`:9-14`). Le `Dockerfile` ne la pose
     pas : il construit l'app avec le dossier `examples/` (`:98-102`). Le nom que montre l'app est
     donc celui du paquet utilisé pour construire l'image. Un paquet monté au démarrage change ce
     que dit le serveur, pas l'app. Pas d'effet aujourd'hui pour une instance qui garde « Escouade ».
   - La PR #167 (fusionnée) a ajouté `app/src/lib/product-name.ts` (`PRODUCT`, une constante de
     module, `deProduit()`, `queProduit()`), le cite des deux côtés de `t()`, et compte par fichier,
     dans `app/tests/product-name.test.ts`, les lignes qui disent OpenBot ou Escouade dans
     `app/src`. Ses exceptions (`NAMED_IN_SOURCE`, `:89-125`) : l'application de bureau, l'extension
     Recorder, l'application mobile retirée, l'offre d'hébergement de l'amont et sa marque, et deux
     messages pour la console.
   - Le guide de l'administrateur dit où le nom apparaît encore (section « Où le nom du produit
     apparaît encore », `docs/guide/administrateurs.md:195-229`). « Restent sous le nom OpenBot »
     (`:217-223`) : l'application de bureau, l'extension Recorder, l'application mobile retirée
     (#21), l'offre d'hébergement de l'amont. Le titre de l'onglet et le manifeste disent
     « Escouade » en dur (`:228-229`). La même section dit que l'interface cite le `product_name` du
     paquet (`:197-198`) : c'est vrai du paquet de construction de l'image, pas de celui monté sur
     l'instance.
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
   | Fin de création d'un collègue IA (`CreatedView`, `app/src/components/agents/new-bot-sheet.tsx:629-656`) | 88 px, `done`, coche verte ajoutée | le collègue créé |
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
   | Notifications, « Comment les configurer » (`CHANNEL_SETUP_DOCS`, `app/src/components/settings/update-routing.tsx:41-42`, `:145-157`) | même ancre | l'administrateur, sans canal |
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
     - `server/src/browser/routes.ts:270`, `:283` et `browser/bot-browser.ts:85` (« Quit OpenBot,
       open it again », conseil du bureau donné en mode à une personne, le défaut de
       `.env.example:44`) ;
     - `server/src/recorder/guard.ts:247-248`, `recorder/routes.ts:151`, `:200`, `:368` ;
     - `server/src/computer/policy-network.ts:369`, `:371` ;
     - `agent-computer/src/egress.ts:449`, et `Basic realm="OpenBot"` (`:844`, `:999`), que le
       navigateur peut afficher ;
   - **journaux et démarrage** : `server/src/index.ts:3251` (« OpenBot server listening »),
     `worker/src/index.ts:32`, `server/src/plugins/relist.ts:31`, `:38`,
     `server/src/model-availability-check.ts:75`, `server/src/config.ts:1245`, et `NO_ADDRESS`, pour
     l'exploitant, quand le déploiement n'a pas d'adresse publique (« This OpenBot has no address a
     browser can reach it at… Set OPENBOT_PUBLIC_URL… », `browser/bot-browser.ts:104-105`,
     `browser/routes.ts:298-299`) : il va au journal, la personne lit un autre texte ;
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
   - `COPILOTKIT_OPENAI_API=chat` est dans le profil (`.env.souverain.example:29`) et dans la
     section « Brancher Albert » du guide de l'administrateur (`administrateurs.md:231-241`). Le
     runtime de CopilotKit, en 1.85.0 (`server/package.json:25`), choisit Chat Completions pour tout
     hôte autre qu'OpenAI ou Azure depuis la 1.79 (`copilot.ts:502-503`). La ligne serait donc
     inutile pour Albert. Aucun test ne le vérifie.
   - `COPILOTKIT_TELEMETRY_DISABLED` est forcée par le serveur (`sovereign-defaults.ts:21`), et le
     profil l'écrit quand même (`:8`).
   - Le compose dit `openbot` 35 fois : base, utilisateur et mot de passe (`docker-compose.yml:17-19`),
     image `openbot-server` (`:66`, `:100`, `:230`), profil `openbot` (`:94`, `:228`), domaine de
     confiance SPIRE `openbot.local` (`:430-432`), préfixe de projet par défaut, services
     `openbot-*`.
   - Ailleurs : les paquets `@openbot/*`, le courriel `dev@openbot.local` du compte local
     (`server/src/auth/dev-actor.ts:28`).

## Ce qu'on ajoute

### 1. Le logo d'Escouade là où l'orbe tient lieu de marque (v1, question 1)

- `sign.tsx:205` et `channel/new.tsx:366` dessinent `EscouadeLogo`, à la même taille. Le logo reste
  décoratif : le titre « Se connecter à <produit> » et le libellé « Nouveau collègue IA » portent le
  sens.
- Toute autre place où l'orbe figure le produit suit la même règle. L'issue les recherche par
  `rg "AgentOrb|DemoOrb" app/src`.
- `OpenBotLogo` se fond dans `EscouadeLogo` : un seul composant pour un seul dessin.
  `browser-screen.tsx` importe le second.
- Le logo ne s'anime pas. L'entrée de la page de connexion garde son mouvement (`motion`), qui
  s'arrête sous `prefers-reduced-motion`, comme aujourd'hui.

### 2. La tête du collègue là où l'orbe figure un collègue (v1, question 1)

| Où | Aujourd'hui | Proposé |
|---|---|---|
| Démonstration de l'équipe | orbe à la graine du collègue, `thinking` ou repos | `ColleagueFace` à sa graine (`avatarSeed`), `working` ou `idle` ; au repos quand la démonstration ne joue pas (`still`) |
| Bienvenue | orbe sans graine : écoute, réfléchit, a fini | la tête de l'Assistant général du paquet par défaut (`tete-06`, `examples/service-public/agents.yaml:19`) : `idle`, `thinking`, `done` |
| Démonstration de l'ordinateur | orbe sans graine, réfléchit | même tête, `working` |
| Étape Nom | orbe sans graine, écoute puis a fini | même tête, `idle` puis `done` |
| Fin de création d'un collègue IA | orbe `done` et coche verte ajoutée | la tête du collègue créé, `done`, 88 px. La coche ajoutée part : le marqueur « a fini » de la spec 07 (PR #160) la porte déjà. La tête du formulaire (`new-bot-sheet.tsx:451-458`) glisse vers elle (`layoutId`), tête vers tête. |

- Dans les démonstrations, la tête est décorative (`aria-hidden` sur son conteneur) : le texte de
  l'étape porte le sens. Dans la fin de création, elle garde son nom accessible.
- La graine fixe `tete-06` est une proposition : l'Assistant général est le premier collègue que
  rencontre la personne. Si le paquet de l'instance ne le livre pas, la tête reste `tete-06`. C'est
  un dessin, pas un collègue.
- L'étape Nom garde la place que le test en Chromium vérifie : la tête et ses marqueurs sont dessinés
  en entier sous la barre des étapes. Le test est réécrit, pas retiré.
- La démonstration de l'équipe garde la pastille du béret sur le chef d'équipe, comme l'étape « Vos
  collègues IA » depuis la PR #160.
- Autres voies de la question 1 : le logo d'Escouade, immobile, dans ces cinq places (B), ou l'orbe
  gardée pour la v1 (C).

### 3. Plus d'orbe, puis plus de code

- Après les §1 et §2, `AgentOrb` n'est plus rendue que par les habillages, que la spec 09 masque en
  v1 : l'orbe n'est plus rendue nulle part.
- Partent alors, avec l'issue 1 : `demo-orb.tsx`, `app/src/lib/orb-palette.ts` et son test. Le test
  de l'étape Nom (`:194`) est réécrit pour la tête.
- Partent avec le code des habillages (spec 09, issue 5) : `agent-orb.tsx`, `ai-core.tsx`, les styles
  `.agent-orb` (`app/src/styles.css:336-360`) et `ORB_GLOW_REACH`. Le code de l'orbe est retiré, pas
  gardé : rien ne le rend, et le garder laisserait un dessin d'OpenBot prêt à revenir.

### 4. Des liens d'aide sans `github.com/CopilotKit` (v1), puis servis par le déploiement (pilote)

- **En v1 (question 2).** Plus aucun lien vers `github.com/CopilotKit`, et le garde-fou du §5 le
  vérifie. Là où un lien aide, un texte nomme la page et la section du guide : par exemple, sur la
  ligne du modèle de Configuration, « Voir le guide de l'administrateur, section « Brancher
  Albert ». » Les liens des écrans que la spec 09 masque partent sans texte. Ce qui suit est la part
  du pilote.
- **Les pages.** Le déploiement sert, en lecture seule et aux personnes connectées, les pages de
  documentation de sa propre version : `docs/guide/*.md`, `docs/configuration.md` et
  `docs/routines.md`. Elles sont à l'adresse `/aide/<page>` (nom proposé). La liste est fixée dans un
  seul module. Les fichiers sont lus au moment de la construction de l'app et rendus par
  `streamdown`, avec leurs images de `docs/assets/`. Le contenu n'a qu'une source : rien n'est
  recopié à la main.
- **Les liens dans ces pages.** Un lien vers une autre page servie devient `/aide/<page>`. Un lien
  vers une page non servie, ou vers une issue du dépôt (privé), est rendu en texte. Un lien externe
  reste un lien : c'est la personne qui le suit, le déploiement n'envoie rien.
- **Les cibles**, au pilote.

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
- Au pilote (issue 3), il refuse aussi le mot « OpenBot », hors de `app/src` : là,
  `app/tests/product-name.test.ts` le compte déjà, et un second garde-fou doublerait sa liste
  d'exceptions. Chaque exception porte sa raison et doit encore trouver son texte, comme les
  exceptions `NOT_SHOWN` du garde-fou d'Intelligence. Exceptions attendues : la reconnaissance de
  l'ancien nom (`shared/harnesses.ts:189`), la clé de traduction (`approval-outcomes.ts:35`), les
  anciens noms de contexte réservés (§6), et les textes du code du bureau jusqu'à son retrait (spec
  09, issue 4). Pour « OpenBot », `extension/src` entre dans le garde-fou avec l'issue 4 (§7), ou
  sort du dépôt avec l'extension.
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
  `app/public/manifest.webmanifest:2-3`) sont écrits par `scripts/generate-app-config.ts`, comme
  `appConfig`, depuis le paquet utilisé pour construire l'image. Le `Dockerfile` prend ce paquet en
  argument de construction (proposé : `TENANT_PACKAGE_DIR`, `examples/service-public` par défaut).
  Le guide de l'administrateur dit qu'une instance renommée construit son image avec son paquet, et
  que le paquet monté au démarrage ne change que ce que dit le serveur.
  - Pourquoi pas le nom lu au chargement de la page : `PRODUCT` est une constante de module, citée
    dans toute l'app. Il faudrait une route du serveur lue avant le premier rendu, ou un
    `index.html` réécrit par le serveur, pour un écart qu'aucune instance n'a aujourd'hui.
- **Le registre.** Aucun type d'événement ne dit « OpenBot ». Un libellé déjà en base (« OpenBot
  browser ») est remplacé à la prochaine ouverture de ce navigateur, comme le dit le guide
  (`administrateurs.md:210-211`).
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

### 8. Les noms hérités : rien en v1, des alias plus tard (questions 3 et 6)

En v1, `OPENBOT_*`, `COPILOTKIT_OPENAI_API` et les noms du compose restent (#170, décision 4). Plus
tard (question 6), après le nom définitif, la méthode proposée :

- **Une table d'alias**, dans un seul module, appliquée par `sovereign-defaults.ts` avant tout autre
  module. Le nouveau nom est lu en premier. L'ancien est recopié s'il est seul, et nommé une fois au
  démarrage, en français : « OPENBOT_SINGLE_USER est un ancien nom : écrivez <nouveau nom>. » Les
  deux posés avec des valeurs différentes refusent le démarrage. Les documents et les profils
  n'écrivent plus que les nouveaux noms. L'ancien nom est lu pendant deux versions, puis rejoint la
  liste des variables « plus lues ». Règles de la table :
  - les alias sont résolus avant `FORCED` et `CLOSED_BY_DEFAULT` (`sovereign-defaults.ts:20-41`), et
    ces deux listes sont écrites avec les nouveaux noms. Sinon, `CLOSED_BY_DEFAULT` pose l'ancien
    nom à `off`, et un exploitant qui écrit le nouveau nom déclenche « deux valeurs différentes,
    démarrage refusé » ;
  - une valeur vide compte comme absente, comme déjà dans `sovereign-defaults.ts:10-12` ;
  - une valeur écrite par l'exploitant l'emporte sur une valeur déduite (voir
    `COPILOTKIT_OPENAI_API` ci-dessous) ;
  - une table lue au démarrage ne couvre pas les arguments de construction de l'image : le
    `Dockerfile` garde les anciens `ARG` pendant deux versions, à côté des nouveaux, et le nouveau
    l'emporte. Sinon Docker ignore l'ancien argument sans rien dire, et l'image perd sa version.
- **Le préfixe** se choisit avec le nom définitif, puisque « Escouade » est un nom de code. Autre
  voie : pas de préfixe, comme `APPRENTISSAGE`, `SEARXNG_URL` ou `LASUITE_*`.
- **`COPILOTKIT_OPENAI_API`.** Un test vérifie que le runtime choisit Chat Completions sans la
  variable, pour Albert et pour une autre adresse compatible avec l'API d'OpenAI, autre qu'OpenAI ou
  Azure. Si oui, elle sort du profil et du guide. Sinon, le serveur la déduit de `OPENAI_BASE_URL`,
  comme `chooseOpenAIApi` (`copilot.ts:515-528`) le fait déjà pour Responses.
  `COPILOTKIT_TELEMETRY_DISABLED` sort du profil : le serveur la force.
- **Restent, invisibles ou liés aux données** :
  - le nom, l'utilisateur et le mot de passe de la base `openbot` ;
  - le domaine de confiance SPIRE `openbot.local`, que les identités déjà émises portent ;
  - les volumes `openbot_*` et le préfixe de projet du compose, qui nomment les données ;
  - les paquets `@openbot/*`, les identifiants (`openbot:learned-skills`, `dev-local-user`) ;
  - l'identifiant du déploiement `tenant.id: openbot` : les paquets d'exemple disent de le garder,
    car les collègues IA, les conversations et le nom du déploiement en dépendent
    (`examples/service-public/brand.yaml:2-3`) ;
  - le réglage Postgres `openbot.audit_retention_days`, posé par `server/src/audit-retention.ts:87`
    et lu par les déclencheurs du registre (`server/drizzle/0007_audit_retention_window.sql`,
    `0012_truncate_is_not_a_way_around_append_only.sql`). Le renommer toucherait à ce qui empêche
    de réécrire le registre ;
  - le cookie `openbot.organization-session` (`ORGANIZATION_SESSION_COOKIE`,
    `server/src/auth/organization.ts:8`) : le renommer déconnecte tout le monde ;
  - la référence d'outil `openbot/share_private_information`, écrite dans les règles et dans le
    registre (`server/src/approvals/rule-vocabulary.ts:131`, `shared/audit-words.ts:43`) ;
  - les arguments de construction `OPENBOT_BUILD_*` du `Dockerfile` (`:316-325`), qu'une table lue
    au démarrage ne couvre pas. S'ils changent quand même, la règle des `ARG` ci-dessus s'applique.

  Les renommer casserait une installation sans rien montrer à personne.
- **Le chemin de migration d'une installation existante.** Une instance écrit d'anciens noms dans sa
  configuration, son script de construction de l'image et son script de vérification des
  sauvegardes. Un `OPENBOT_SINGLE_USER=true` qui ne serait plus lu laisserait le conteneur de
  vérification sans fournisseur d'identité : il refuserait de démarrer
  (`server/src/auth/dev-actor.ts:78-84`). Étapes :
  1. la version N lit les deux noms et nomme les anciens au démarrage ;
  2. on déploie N sans rien changer, puis on lit les avertissements du journal de démarrage ;
  3. une PR dans le dépôt de l'instance change sa configuration et ses scripts ; ses secrets
     changent s'il le faut ;
  4. on redéploie : il ne doit plus rester d'avertissement ;
  5. seulement après, on monte à la version N+2, qui ne lit plus les anciens noms.

  Chaque déploiement de ce chemin demande le go de Félix.
- **Changent avec alias** : le nom des images (`openbot-server` → nouveau nom, l'ancien gardé en
  repli par `${SERVER_IMAGE:-…}`) et le profil du compose (un service peut en lister deux, l'ancien
  et le nouveau). Le courriel `dev@openbot.local` du compte local prend un domaine neutre
  (`.invalid`), sans changer l'identifiant.

## Autres voies écartées

1. **Garder l'orbe et la recolorer aux couleurs d'Escouade.** Écartée dans la proposition : l'orbe
   reste le dessin d'OpenBot, quelles que soient ses couleurs. Garder l'orbe telle quelle pour la v1
   reste l'option C de la question 1.
2. **Le logo partout, démonstrations comprises.** Pas écartée : c'est l'option B de la question 1.
3. **Les pages d'aide servies dès la v1.** Pas écartée : c'est la part pilote de la question 2.
   En v1, elle ferait du guide une entrée de la construction de l'app, pour des liens que seuls les
   administrateurs voient, sauf un.
4. **Des liens vers le dépôt du fork sur GitHub.** Écartée : privé, hors du déploiement, et pas à la
   version installée.
5. **Des liens vers le site public.** Écartée pour la v1 : chaque clic sort du déploiement, et le
   site ne suit pas la version installée. Le site peut publier le même guide pour qui découvre
   Escouade : c'est une autre affaire.
6. **Renommer les variables en v1.** Écartée : décision 4 proposée par #170. Le nom définitif n'est
   pas choisi, et un renommage sans alias casse chaque `.env`.
7. **Renommer la base, les volumes, le domaine SPIRE, le cookie de session et le réglage du
   registre.** Écartée : invisibles pour une personne, et liés aux données, aux sessions ou aux
   identités déjà émises.
8. **Lire le nom du produit au chargement de la page.** Écartée : voir §6, « L'app ».
9. **Écrire « Escouade » en dur partout.** Écartée : c'est un nom de code, et une administration qui
   déploie peut nommer son instance.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Une tête dans les démonstrations fait croire à un vrai collègue. | Le texte de chaque étape dit ce qu'on montre ; la tête est décorative. Autre voie : le logo (question 1, option B). |
| La page d'aide servie (pilote) expose des détails de configuration. | Elle sert le guide du dépôt, rien de la configuration de l'instance, et seulement aux personnes connectées. |
| Servir le guide fait de `docs/` une entrée de la construction de l'app. | Au pilote seulement (question 2). La PR qui le fait change `paths-ignore: docs/**` de la CI (zone sensible, `.github/`) et la règle des PR de documentation seule de `CLAUDE.md`, avec le go de Félix ; chaque PR de guide coûte alors une suite. |
| Un lien d'aide casse quand un titre du guide change. | Le test des liens échoue. |
| Le garde-fou bloque une PR pour un « OpenBot » légitime. | Exception avec sa raison, qui doit encore trouver son texte. |
| Renommer une description de contexte réinjecte l'ancienne dans une conversation ancienne. | L'ancien nom reste réservé ; `tool-selection.integration.test.ts` le vérifie. |
| Renommer `openbot-apt` ouvre `sudo` à autre chose. | Le nom change à ses trois endroits dans la même PR (`Dockerfile:247-253`, `docker/openbot-apt`, `headless-tools.ts:243`). Aucun test ne le couvre aujourd'hui : un test vérifie que la règle de `sudoers` et l'outil nomment le même chemin. |
| Une variable renommée casse un `.env`. | Alias lus pendant deux versions, nommés au démarrage ; refus si les deux disent autre chose. |
| Une instance renommée montre l'ancien nom dans l'app. | Le nom de l'app vient du paquet de construction de l'image ; l'argument de construction (§6) permet de le changer, et le guide le dit. |
| Une installation existante écrit les anciens noms dans sa configuration et ses scripts. | Le chemin de migration du §8 : les deux noms lus, les avertissements lus au journal, la configuration changée, puis seulement la version qui ne lit plus les anciens. |

## Questions ouvertes

1. **L'orbe d'OpenBot : le logo, les têtes, ou l'orbe gardée en v1 ?**
   **Tranché le 5 décembre 2026 par Félix et Yacine** : option A, sur une proposition de Yacine.
   Le logo d'Escouade à la connexion et sur « Nouveau collègue IA » (§1), les têtes dans les
   démonstrations, l'étape Nom et la fin de création (§2), avec la graine `tete-06` dans les
   démonstrations sans collègue. Taille M. Écartées : le logo partout, immobile (B, taille S), et
   l'orbe gardée pour la v1 (C).

   Les têtes sont déjà le visage des collègues : `BotOrb` les dessine à la place de l'orbe
   (`app/src/components/agents/bot-orb.tsx:7-8`), comme l'étape « Vos collègues IA » (PR #161).
   Rien de ce que #86 et la PR #160 ont décidé n'est défait ; la fin de création peut utiliser le
   marqueur « a fini » de la PR #160.
2. **Où mènent les liens d'aide ?**
   **Tranché le 5 décembre 2026 par Félix et Yacine** : en v1, plus aucun lien vers
   `github.com/CopilotKit`, et le garde-fou qui le vérifie (§5) ; là où un lien aide, un texte nomme
   la page et la section du guide (§4). Taille S. Les pages servies à `/aide/<page>` passent au
   pilote, où elles servent : les administrateurs d'une administration n'ont pas le dépôt. Écarté :
   servir `/aide/<page>` dès la v1. Raisons :
   - la liste de Configuration n'est ouverte qu'aux administrateurs
     (`app/src/routes/_authed/settings/setup.tsx:11-15`), soit Félix et Yacine sur la première instance ; un
     Valuer ne voit qu'un lien, « Documentation » de l'application Routines ;
   - `/aide` en v1 ferait du guide une entrée de la construction de l'app et du test des liens : la
     voie « PR de documentation seule » de `CLAUDE.md` ne vaudrait plus pour lui, `paths-ignore:
     docs/**` de la CI changerait (zone sensible, `.github/`), et chaque PR de guide coûterait une
     suite de CI, alors que le budget Actions est serré.
3. **Les noms hérités.** Proposition : la table d'alias et le chemin de migration du §8. Le nouveau
   préfixe se choisit avec le nom définitif ; base, volumes, domaine SPIRE, paquets et les noms liés
   aux données du §8 restent.
4. **Renommer l'extension Recorder ?**
   **Tranché par le pilotage le 5 décembre 2026.** Oui, « Enregistreur Escouade », si #139 garde
   l'extension ; la clé de politique `OpenBotUrl` reste.
5. **L'orbe et les liens d'aide, avant ou après l'ouverture de l'instance aux Valuers ?**
   **Tranché le 5 décembre 2026 par Félix et Yacine** : option C de la question 7 de la spec 11.
   Avant l'ouverture, l'issue 1 (#184), avec #186 et #188 ; pendant les premières semaines des
   Valuers, l'issue 2 (#185), avec #189 et #187. L'issue 1 change la page de connexion, le premier
   écran vu ; les liens d'aide ne sont vus que des administrateurs, sauf un. Écartées : tout avant
   l'ouverture (A), tout après (B).
6. **L'étape de l'extension Recorder (issue 4) et des noms hérités (issue 5).**
   **Tranché le 5 décembre 2026 par Félix et Yacine** : « Plus tard » pour les deux. L'issue 4
   dépend de #139, déjà « Plus tard ». L'issue 5 dépend du nom définitif, qu'aucune issue ne porte :
   en ouvrir une (« nom définitif ») si le pilote doit avoir un autre nom. Écarté : les passer au
   pilote administration.

## Terminé quand

En v1 :

- `rg "AgentOrb|DemoOrb" app/src` ne trouve que les habillages et le code de l'orbe, que la spec 09
  retire. La page de connexion et l'entrée « Nouveau collègue IA » dessinent `EscouadeLogo` (tests de
  rendu).
- Les démonstrations, l'étape Nom et la fin de création dessinent la tête du collègue IA (tests de
  rendu, test en Chromium de l'étape Nom réécrit). `rg OpenBotLogo app/src` ne trouve rien.
- La démonstration de l'équipe montre la pastille du béret sur le chef d'équipe (test de rendu),
  comme l'étape « Vos collègues IA » depuis la PR #160.
- Le garde-fou ne trouve `github.com/CopilotKit` nulle part dans `app/src`, `server/src`, `shared`,
  `worker/src`, `agent-computer/src`, `agent-bot/src`, `supervisor/src` et `extension/src`.
- La ligne du modèle dans Configuration nomme le guide de l'administrateur et sa section « Brancher
  Albert » (test de rendu).
- `docs/guide/agents.md` (« Se connecter », « Créer un collègue IA ») et
  `docs/guide/administrateurs.md` disent le logo et les têtes, et où trouver l'aide.

Au pilote :

- Un test de rendu ouvre `/aide/administrateurs` et y trouve le titre « Brancher Albert ». Le test
  des liens vérifie chaque lien d'aide contre les titres des pages servies.
- Le garde-fou refuse aussi « OpenBot » hors de `app/src`, où `app/tests/product-name.test.ts` le
  compte déjà ; ses exceptions ont chacune leur raison.
- `server/tests/identite-produit.test.ts` vérifie, sous « Brigade », les refus, erreurs et textes du
  modèle du §6 : aucun ne dit « OpenBot » ni « Escouade ».
- Le titre de la page et le manifeste suivent le paquet utilisé pour construire l'image (test de
  `generate-app-config`). Le `Dockerfile` prend ce paquet en argument de construction, et la section
  « Où le nom du produit apparaît encore » du guide dit que l'app suit ce paquet, pas celui monté au
  démarrage.
- La section « Où le nom du produit apparaît encore » du guide de l'administrateur ne liste plus
  rien sous « Restent sous le nom OpenBot », ou seulement ce qu'une décision garde.

Plus tard (issues 4 et 5, question 6) :

- Les critères de l'issue 4, dans son texte.
- La table d'alias a ses tests : nouveau nom seul, ancien seul, les deux égaux, les deux différents,
  valeur vide, ancien nom dans `CLOSED_BY_DEFAULT`. `docs/configuration.md` et
  `.env.souverain.example` n'écrivent que les nouveaux noms.
- Le test de `COPILOTKIT_OPENAI_API` couvre Albert et une autre adresse compatible.
- Une instance a migré sa configuration et ses scripts avant la version qui cesse de lire les
  anciens noms (§8, étape 4 : plus d'avertissement au démarrage).

## Découpage en issues

Toutes dans le dépôt `escouade`, lot hors lot.

1. L'orbe remplacée (question 1, option A) : logo d'Escouade sur la connexion et « Nouveau collègue
   IA », tête du collègue dans les démonstrations, l'étape Nom et la fin de création, `OpenBotLogo`
   fondu dans `EscouadeLogo`, `demo-orb.tsx` et `orb-palette.ts` retirés (§1 à §3) (v1, avant
   l'ouverture aux Valuers, question 5). Taille M. Zone sensible : non. Prérequis : les états de la
   tête (#86, fermée par la PR #160) sont livrés. En parallèle de #186 ; pas en même temps que #188,
   qui modifie aussi `new-bot-sheet.tsx`. [#184](https://github.com/wevalue-consulting/escouade/issues/184).
2. Les liens d'aide : en v1, plus aucun lien vers `github.com/CopilotKit`, un texte qui nomme la
   page et la section du guide, et le garde-fou du §5 ; au pilote, les pages du guide servies par le
   déploiement, leurs cibles et le test des liens (§4 et §5) (v1 pour la première part, pendant les
   premières semaines des Valuers ; pilote pour la seconde ; questions 2 et 5). Taille S en v1. Zone
   sensible : non en v1 ; au pilote, `.github/` (`paths-ignore`). Prérequis : aucun ; indépendante
   de la spec 09, puisque les liens des fonctions non retenues partent dans tous les cas. Seule, sur
   sa propre piste. #192 touche la même ligne du modèle dans Configuration : la seconde des deux se
   rebase sur la première. [#185](https://github.com/wevalue-consulting/escouade/issues/185).
3. Le nom du paquet dans ce que disent le serveur, les ordinateurs et le modèle, le titre de la page
   et le manifeste depuis le paquet de construction de l'image, et le garde-fou sur « OpenBot » hors
   de `app/src` (§5 et §6) (pilote administration). Taille L. Zone sensible : oui,
   `server/src/identity/types.ts` et `server/src/computer/policy-network.ts` ; le renommage de
   `openbot-apt` change la règle `sudoers` de l'image. Prérequis : PR #167, fusionnée (`87f20c3`) ;
   spec 09, issue 3 (la page de connexion du bureau part). Les textes du code du bureau, que la
   spec 09 retire plus tard (issue 4), restent des exceptions du garde-fou, avec cette raison. Suite
   de #118, fermée. [#193](https://github.com/wevalue-consulting/escouade/issues/193).
4. L'extension Recorder au nom d'Escouade et en français : nom, icônes, titres de la politique, hôte
   natif, textes de l'extension, ce que l'Enregistreur collecte, nom du navigateur de la personne
   (§7) (plus tard, question 6). Zone sensible : non. Prérequis : #139 tranchée (si elle retire
   l'extension, l'issue se réduit au nom du navigateur) ; #32 pour la destination. [#194](https://github.com/wevalue-consulting/escouade/issues/194).
5. Les noms hérités : table d'alias et ses règles, nouveau préfixe, `COPILOTKIT_OPENAI_API` vérifiée
   ou déduite, images et profil du compose, chemin de migration d'une installation existante (§8)
   (plus tard, question 6). Zone sensible : oui, `server/src/sovereign-defaults.ts`. Prérequis :
   question 3 tranchée et nom définitif choisi. Chaque déploiement du chemin de migration demande le
   go de Félix. [#195](https://github.com/wevalue-consulting/escouade/issues/195).

Ordre des issues v1 des specs 10 à 12. Félix et Yacine ont tranché le 5 décembre 2026 ce qui
précède l'ouverture de l'instance aux Valuers et ce qui la suit (question 5 ; `docs/v1.md`, points 6
et 7) ; dans chaque temps, l'ordre suit les dépendances. Trois pistes avancent en parallèle, car
elles ne touchent pas les mêmes fichiers : la langue et l'orbe (#186, #184, #188, #189, #187), les
liens d'aide (#185) et la mémoire du serveur (#190).

Avant l'ouverture aux Valuers :

1. #186, skill et glossaire (spec 11, issue 1), en premier.
2. #184, l'orbe (issue 1), en parallèle de #186.
3. #188, textes en dur (spec 11, issue 3), après #186 et #184 (`new-bot-sheet.tsx` partagé).

Pendant les premières semaines des Valuers :

4. #190, étape 1 : le test de la perte d'historique (spec 12, issue 1), côté serveur. Rien ne
   l'attend : il peut partir plus tôt.
5. #185, liens d'aide (issue 2).
6. #189, registre en français (spec 11, issue 4).
7. #187 réduite à la dictée et aux pièces jointes (spec 11, issue 2).
8. #190, la correction : tout de suite si le test prouve la perte, sinon avant 700 conversations.

Au pilote : #193, #196, #197, #198 et la spec 12, issue 3 (#105). Plus tard : #194 et #195.
