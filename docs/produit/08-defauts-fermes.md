<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 08 · Des défauts fermés

Statut : proposée le 5 décembre 2026 d'après l'analyse de cohérence de `main`
([#170](https://github.com/wevalue-consulting/escouade/issues/170)), à relire par la session de
pilotage de Félix.

Spec 17 (décidée le 7 décembre 2026, pas encore livrée) : sur une instance à services,
l'ordinateur partagé sera refusé, même avec `OPENBOT_SHARED_COMPUTER=true`. Cela revoit la
question 5 pour ces instances (questions 10 et 15 de la spec 17). Voir la
[spec 17](17-cloisonnement-entre-services.md).

Étape : v1. Une première instance est déjà installée : elle tourne sur l'image de ce dépôt.
Reste son ouverture aux Valuers
([#19](https://github.com/wevalue-consulting/escouade/issues/19)). Avant cette ouverture, cette spec ne demande
qu'un réglage à l'écran de l'instance, sans code (les catégories sensibles), et #112, qui durcit
« tout autoriser » pour une instance qui le garde (question 6) ; son code vient avant l'homologation
(question 8). Lot : homologation.

Relue par la session de pilotage le 5 décembre 2026 (PR #173). Les choix qu'elle laissait ouverts
sont tranchés le même jour par Félix et Yacine. Les références au code sont relues sur `main` au
commit `50e012b`.

Note du 6 décembre 2026 (#333) : le chart Helm est retiré ce jour-là (#105), et les ordinateurs en
Sandbox Kubernetes aussi (#303) ; Kubernetes n'est pas pris en charge aujourd'hui. Les passages qui
présentaient le chart ou Kubernetes comme présents sont corrigés. Le texte de l'écran Réseau cité
dans « Ce qui existe déjà » (point 3) est celui de `50e012b` : l'écran dit maintenant « Aucune
politique. Les ordinateurs des collègues IA peuvent joindre l'internet public ».

## Pourquoi

Le guide du RSSI (`docs/guide/rssi.md`) sert de base au dossier d'homologation. Sa règle de tête :
« rien ne sort sans une variable que l'exploitant a écrite lui-même, ou sans une décision d'un
administrateur à l'écran » (`rssi.md:13-14`). L'analyse de cohérence du 5 décembre 2026, faite sur
`main` au commit `b162f4e` et revérifiée ici sur `50e012b`, trouve des défauts ouverts que ce guide
présente comme fermés, ou qu'il ne dit pas :

- une clé de modèle posée sans adresse part chez OpenAI ou Anthropic ;
- l'ordinateur des collègues IA joint tout Internet ;
- la politique d'action livrée autorise tout, et une action sensible s'autorise durablement d'un
  clic ;
- Google Drive et Notion sont offerts sans variable de l'exploitant ;
- les sources de mémoire automatiques sont actives ;
- le coffre est chiffré par une clé publiée dans le dépôt ;
- `scripts/start.sh` télécharge et lance la ligne de commande de CopilotKit ;
- l'isolation des ordinateurs et la protection du registre sont plus faibles que ce qui est écrit.

Un administrateur qui suit le guide d'installation (`cp .env.example .env`, puis
`bash scripts/start.sh`, `docs/guide/administrateurs.md:31-45`) a tous ces défauts. Le profil
souverain (`.env.souverain.example`) en ferme une partie, s'il est recopié. Une instance déjà
installée règle à l'écran les catégories sensibles avant son ouverture, et
#112 durcit « tout autoriser » pour celle qui le garde (question 6) ; le code ferme le reste avant
l'homologation (question 8). Chaque défaut qui change touche donc une instance installée à sa mise à jour : chaque issue dit ce
qu'une instance pose avant la version qui le porte.

Principe : ce que le guide du RSSI promet est le comportement par défaut, sans réglage. Ce qui
s'ouvre s'ouvre par une variable que l'exploitant écrit, ou par un administrateur à l'écran. Là où le
code ne peut pas tenir la promesse à un coût raisonnable, le guide dit ce qui est vrai.

## Objectifs et non-objectifs

Objectifs :

- Une clé de modèle ne part que vers une adresse que l'exploitant a écrite.
- L'ordinateur des collègues IA ne joint que les sites qu'un administrateur a admis.
- Une action sensible demande une validation à chaque fois, tant que l'administrateur n'a pas
  décidé autrement.
- Google Drive et Notion ne sont offerts que si l'exploitant les ouvre ; les sources de mémoire
  automatiques sont coupées.
- La clé du coffre est générée par l'exploitant ; la clé d'exemple refuse le démarrage.
- L'installation d'essai n'appelle pas la ligne de commande de CopilotKit.
- Le guide du RSSI dit l'isolation réelle des ordinateurs et ce que garantit le registre.
- Chaque défaut fermé est tenu par un test.

Non-objectifs :

- Fermer la sortie au niveau du réseau (pare-feu, NetworkPolicy, connexion directe du terminal qui
  contourne le proxy) : [#12](https://github.com/wevalue-consulting/escouade/issues/12) et
  [#112](https://github.com/wevalue-consulting/escouade/issues/112).
- Un ordinateur par personne et par collègue IA (question 4).
- Changer la clé d'un coffre existant (rotation).
- Protéger le registre contre le compte de base de données de l'application : #12.
- Retirer le code du courtier Composio et la mécanique restante de la télémétrie produit : spec 09.
- Renommer les variables `OPENBOT_*` : spec 10 (gardées en v1, décision 4 de #170).
- Traduire les refus existants du filtre réseau et du catalogue : spec 11.
- Le chart Helm, dont l'ordinateur partagé était le mode par défaut : spec 12, qui l'a retiré le
  6 décembre 2026 (#105).

## Ce qui existe déjà

1. **Les défauts fermés du serveur.** `server/src/sovereign-defaults.ts`, importé en premier, force
   trois réglages (télémétrie, l.20-24) et en ferme trois quand la variable est absente ou vide
   (`OPENBOT_MODEL_CAPABILITIES_URL`, `OPENBOT_GENERATIVE_UI`, `OPENBOT_BROWSER_DICTATION`,
   l.27-43), tenus par `server/tests/sovereign-defaults.test.ts`. Ailleurs, sont fermés sans
   variable : Microsoft 365 (annuaire, `server/src/plugins/catalogue.ts:273-290`), Docs et Grist
   (`closedEntryRefusal`, l.1038-1070), les fournisseurs de recherche et SearXNG
   (`catalogueOffered`, l.1013-1028), la voix (`VOICE_BASE_URL` exigée). La liste des modèles et la
   vérification du modèle au démarrage ne vont plus chez OpenAI sans `OPENAI_BASE_URL`
   (`server/src/model-catalogue.ts:383-389`, `server/src/model-availability-check.ts:124-126`).
2. **Les modèles.** Le moteur des collègues intégrés lit `OPENAI_BASE_URL` et `ANTHROPIC_BASE_URL`
   dans l'environnement (`normalizeModelBaseUrls`, `server/src/copilot.ts:437-451`) : absentes, la
   bibliothèque prend l'adresse publique du fournisseur. Les titres, le choix du destinataire,
   l'apprentissage et le résumé d'un appel vocal passent par `chatCompletionsUrl` et
   `anthropicMessagesUrl`, qui retombent sur `https://api.openai.com` et `https://api.anthropic.com`
   (`server/src/routing/model.ts:328-347`). Pour Anthropic, la liste des modèles et la vérification
   au démarrage partent encore chez Anthropic sans `ANTHROPIC_BASE_URL`
   (`model-catalogue.ts:157`, `:322-329`, `:375-382` ; `model-availability-check.ts:38-39`,
   `:118-126`). La clé vient du coffre (une clé de genre « Modèle » dans Administration >
   Identifiants), à défaut de `OPENAI_API_KEY` ou `ANTHROPIC_API_KEY` (`resolveModelApiKey`,
   `server/src/credentials.ts:259-279`) ; rien ne vérifie l'adresse. Le Bot de démonstration fait de
   même (`agent-bot/src/index.ts:76-82`). `.env.example:167` dit « Unset, it is OpenAI », et le champ
   « Fournisseur » du formulaire suggère « OpenAI »
   (`app/src/components/manage/new-credential-page.tsx:184`). Le guide du RSSI l'écrit comme
   « Limite connue » (`rssi.md:17-18`, `:28`) et range le refus au démarrage dans « À venir »
   (`:519-520`).
3. **Le réseau de l'ordinateur des collègues IA.** Sans politique d'organisation ni de groupe en
   base, le serveur pousse `allow_all` (`NO_NETWORK_POLICY`,
   `server/src/computer/policy-network.ts:43-44`, rendu l.65), et la capacité « Cloud network
   access » est active par défaut (`server/src/admin/capabilities.ts:115`). Ni migration ni profil
   ne crée de politique. La même règle sert à la livraison (`policyForBot`,
   `server/src/admin/controls.ts:535-548`), au contrôle d'une navigation par le serveur (l.328) et à
   l'écran « Ce qui se passerait » (`server/src/what-if-check.ts:311`). Les modes sont `allow_all`,
   `defaults_plus_allowlist`, `allowlist_only` et `deny_all` (`agent-computer/src/egress.ts:193-205`) ;
   les destinations « par défaut » sont des dépôts de paquets de développeurs (l.212-231).
   Administration > Ordinateurs > Réseau le dit : « Aucune politique. Les ordinateurs des collègues
   IA peuvent atteindre tout ce que le cluster autorise »
   (`app/src/components/admin/controls/computer-sections.tsx:108-113`). `docs/configuration.md:591`
   dit l'inverse (« Tant qu'aucune politique n'est reçue, tout est refusé ») : c'est vrai de
   l'ordinateur seul, avant la première livraison, mais le serveur lui livre toujours `allow_all`.
   Le guide du RSSI ne donne pas d'état dans la ligne « Navigation des collègues IA » (`rssi.md:52`)
   et ne le dit qu'en passant (`:26`). Sous toute politique, une connexion directe du terminal
   (`curl --noproxy '*'`) échappe au proxy du filtre (`rssi.md:26`, #112).
4. **Les validations et la politique d'action.** Sept catégories d'actions sensibles
   (`server/src/approvals/types.ts:36-52`), réglées dans Administration > Validations > Actions
   soumises à validation. Sans réglage, chacune vaut « Les membres choisissent » : la table de
   l'équipe n'en règle aucune (`DEFAULT_TEAM`, `actionKinds: {}`,
   `server/src/approvals/store.ts:50-56`), et le défaut `"open"` est lu par `closedKind`
   (`server/src/approvals/policy.ts:917`) et par l'écran
   (`app/src/components/approvals/team-settings.tsx:274`). La carte offre alors « Pour cette
   conversation » et « Toujours ici », qui laissent ensuite passer l'action sans demander (la
   décision couche par couche, `policy.ts:984-994` ; `docs/guide/agents.md:220`). « Demander à chaque
   fois » ferme la carte et suspend les autorisations antérieures (`docs/approvals.md:79`) ; le guide
   de l'administrateur le recommande sans que rien l'applique (« Décider ce qui demande une
   validation », `administrateurs.md:425-426`). `closedKind` décide avant les règles : il est appelé
   à `policy.ts:1059-1061`, avant la règle la plus stricte (`:1072-1092`). Une catégorie fermée
   l'emporte donc sur toute règle, même plus stricte. Toutes les cartes ne passent pas par
   `closedKind` : celle d'un partage privé est ouverte directement dans le store
   (`createPrivateShareCheck`, `server/src/proactive/private-share.ts:197`, câblé à
   `server/src/index.ts:1167-1169` et `:2400`), sans `decideAction`
   (`server/src/approvals/service.ts:203`) ;
   [#174](https://github.com/wevalue-consulting/escouade/issues/174) la ferme. La Vigilance renforcée, posée
   par le déploiement depuis #132 (`OPENBOT_ASK_BEFORE_CHANGES_DEFAULT=true` dans
   `.env.souverain.example:24`), fait demander avant toute modification, mais ne ferme pas la carte.
   Le guide du RSSI écrit que ces actions « demandent toujours une validation » (`rssi.md:68-70`).
   [#169](https://github.com/wevalue-consulting/escouade/issues/169) suit d'autres cartes qui
   offrent un choix durable sans effet ;
   [#158](https://github.com/wevalue-consulting/escouade/issues/158), fusionnée par la PR #168, a
   fermé la carte d'une règle d'équipe « Agir si c'est déjà autorisé » ;
   [#171](https://github.com/wevalue-consulting/escouade/issues/171), fusionnée par la PR #172, garde
   fermée la carte d'une tâche. La politique d'action (CEL) livrée autorise tout
   (`DEFAULT_ACTION_POLICY`, `allow: ["true"]`, `server/src/computer/policy-store.ts:41-56`), tant
   que ni `AGENT_COMPUTER_POLICY` ni l'écran Règles d'action ne l'ont remplacée
   (`server/src/index.ts:616-617`, `server/src/config.ts:1536-1540`). Le moteur, lui, refuse ce
   qu'aucune règle n'autorise et refuse sur une règle cassée. Le guide du RSSI annonce « Refus par
   défaut » (`rssi.md:64-65`), comme `README.md:69` et « Écrire des règles d'action »
   (« Sans règle `allow` vraie, rien n'est permis », `administrateurs.md:493`).
5. **Les applications du catalogue.** `catalogueOffered` ne ferme que les fournisseurs de recherche
   et SearXNG. Google Drive (`catalogue.ts:573-577`) et Notion (`:647-651`) sont offerts dans
   Administration > Plugins sur tout déploiement : Google Drive après l'inscription d'un client OAuth
   Google par l'administrateur, Notion sans rien (enregistrement dynamique, « Brancher Microsoft 365
   et Notion », `administrateurs.md:836`). Une entrée fermée déjà en base reste affichée, mais ses appels sont
   refusés (`closedEntryRefusal`). Le guide du RSSI range ces deux connecteurs « Sur décision d'un
   administrateur » (`rssi.md:41`). [#18](https://github.com/wevalue-consulting/escouade/issues/18)
   (Notion, v1, fermée) demandait que, « sans l'autorisation du déploiement, le connecteur ne soit
   pas proposé » ; seule la décision de l'administrateur en tient lieu. Le paquet par défaut
   `examples/service-public` fonde quatre compétences sur les seuls outils `google-drive`
   (`skills.yaml:22-33`, `:47-79`), accordées à Courrier, Subventions, Veille et Documentation
   (`agents.yaml:51-52`, `:71-73`, `:93-95`, `:119-123`). Une compétence n'accorde rien, et un
   outil qu'aucune compétence ne réclame reste offert (`server/src/plugins/selection.ts:73`) : pas
   d'impasse, mais le paquet par défaut renvoie à une application que le fork ne retient pas, alors
   que la proposition de départ de Courrier passe par Docs (`agents.yaml:53-58`). « Trouver une page
   Notion » (`skills.yaml:35-45`) n'est accordée à personne. `knowledge.yaml` déclare Google Drive
   et OneDrive, et rien ne le lit (`server/src/tenant-package.ts:319-330`).
6. **Les sources de mémoire automatiques.** Sans réglage, chaque application qu'une personne a
   connectée avec son compte devient une source de mémoire de ses collègues IA, lue en tâche de fond
   à son nom (`server/src/memory/defaults.ts:12-14`, `server/src/memory/ingestion.ts:410`).
   `OPENBOT_MEMORY_SOURCE_DEFAULTS` est active sauf si elle vaut `false` ou `0`
   (`config.ts:1780`, `:1895-1899`) : `off` la laisse active. `sovereign-defaults.ts` ne la ferme
   pas ; le profil souverain la coupe (`.env.souverain.example:18`), `.env.example:124` la laisse en
   commentaire. Aucun guide n'en parle.
7. **La clé du coffre.** `.env.example:2-5` livre une clé valide et publique. Le serveur ne la
   refuse que sous `NODE_ENV=production` (`config.ts:562-563`, `:573-599`) : l'image la refuse
   (`Dockerfile:332`), mais pas `scripts/start.sh`, qui lance le serveur sans `NODE_ENV`, ni le
   service `server` de `docker-compose.yml:122`. Cette clé chiffre le coffre (clés, jetons des
   connexions de chaque personne) et signe les assertions des relais
   (`server/src/agents/handoff-wiring.ts:181`) et des exécutions validées
   (`server/src/index.ts:2316`). Une clé absente refuse déjà le démarrage, en anglais
   (`required()`, `config.ts:522-528`, appelée par `keyEncryptionKey` à `:576`). Le guide
   d'installation ne la fait pas générer, ni lancer le `bun install` du `README.md:106`. Le guide du RSSI écrit « Secrets : stockés chiffrés »
   (`rssi.md:71`) et ne cite la clé nulle part dans « Ce qu'il faut vérifier soi-même ».
   `BETTER_AUTH_SECRET` est déjà vérifiée (`config.ts:999-1014`).
8. **L'installation d'essai.** Quand `COMPOSIO_API_KEY` est vide, ce que demande le profil
   souverain (`.env.souverain.example:77-79`), `scripts/start.sh:248-268` lance
   `scripts/setup-composio.ts`, qui exécute `npx --yes copilotkit@latest integrations composio
   provision` (`scripts/copilotkit-cli.ts:113-115`, `scripts/setup-composio.ts:105-142`) auprès du
   service de provisionnement hébergé de CopilotKit (`setup-composio.ts:17`). La ligne de commande
   est téléchargée depuis npm à chaque lancement ; si une session de cette ligne de commande existe
   sur la machine, elle écrit `COMPOSIO_API_KEY` dans `.env` et ouvre le courtier. Ce que la ligne
   de commande contacte sans session ouverte n'est pas vérifié. Seul `start.sh` l'appelle : ni
   l'image, ni s6, ni le serveur. `package.json:35` garde `setup:composio`, et `.env.example:495-512`
   le présente comme une fonction. Le test de sortie réseau ne couvre que le serveur
   (`server/tests/egress-copilotkit.integration.test.ts`). `.env.example:606-611` présente encore la
   télémétrie produit vers CopilotKit comme une option, alors que le code la coupe sans option
   (`sovereign-defaults.ts:23`, `server/src/telemetry/product.ts:88-94`).
9. **L'isolation des ordinateurs.** Trois façons de fournir les ordinateurs (`config.ts:1462-1526`) :
   - le superviseur Docker (`COMPUTER_SUPERVISOR_URL`) : un ordinateur par personne, partagé par
     tous ses collègues IA, chacun avec son dossier et son profil de navigateur, sans frontière entre
     eux (`server/src/computer/computer-key.ts:3-26`, `supervisor/src/docker.ts:116`) ;
   - un collègue IA marqué « Isolé » reçoit son propre ordinateur, partagé par toutes les personnes
     qui l'utilisent, avec les comptes connectés dessus (`server/src/agents/isolation.ts:4-6`,
     `app/src/lib/agents/isolation.ts:31-34`) ;
   - l'ordinateur partagé (`AGENT_COMPUTER_URL`, image tout-en-un, mode par défaut du chart Helm
     jusqu'à son retrait le 6 décembre 2026, #105) sert tous les collègues IA de toutes les
     personnes ; une commande lancée dans le terminal lit les autres dossiers (« Image
     tout-en-un », `administrateurs.md:887-896`). Le superviseur l'emporte quand les deux sont posés
     (`config.ts:1501-1512`) : la composition du dépôt le pose (`docker-compose.yml:133`).

   Le guide du RSSI écrit « chaque collègue IA travaille dans son propre conteneur » (`rssi.md:61`),
   sans citer ni le superviseur ni l'image tout-en-un. Le guide de l'agent et le README promettent
   davantage : « Chaque collègue IA travaille sur un poste isolé » (`docs/guide/agents.md:194`),
   « Chaque collègue IA dispose de son propre poste de travail isolé » (`README.md:19-20`), « Un poste
   par collègue IA. » (`README.md:61` ; la suite, « un conteneur par personne », est juste).
10. **Le registre.** Le déclencheur refuse toute modification d'une ligne, et toute suppression
    sauf celle d'une ligne plus ancienne que la durée qu'une session déclare dans
    `openbot.audit_retention_days` (`server/drizzle/0007_audit_retention_window.sql:26-44`). La
    purge la déclare (`server/src/audit-retention.ts:87`) quand `AUDIT_RETENTION_DAYS` est posée
    (`config.ts:1637-1646` ; non posée : conservation illimitée). Toute session qui a le droit de
    supprimer peut la déclarer, et le compte de l'application, propriétaire de la table, peut de toute
    façon retirer le déclencheur. Le guide du RSSI écrit « une contrainte empêche de modifier ou
    supprimer une ligne » (`rssi.md:425-426`) ; seule `docs/configuration.md:82` cite la variable.

Ce qui manque : des défauts fermés dans le code pour les points 2 à 8, et un guide du RSSI exact pour
les points 4, 9 et 10.

## Ce qu'on ajoute

Règle commune : chaque issue corrige, dans le même commit que le comportement, les lignes du guide
du RSSI et des autres guides que ce comportement touche (CLAUDE.md). Un nom nouveau de variable est
une proposition ; l'issue le confirme ou le change. Les textes ci-dessous sont lus par une personne.

### 1. Une clé de modèle ne part que vers l'adresse écrite

- **La règle.** Une clé de modèle exige l'adresse de son fournisseur : `OPENAI_API_KEY` avec
  `OPENAI_BASE_URL`, `ANTHROPIC_API_KEY` avec `ANTHROPIC_BASE_URL`, une clé de genre « Modèle » du
  coffre avec l'adresse du fournisseur du paquet. OpenAI ou Anthropic en direct restent possibles :
  l'exploitant écrit leur adresse.
- **Au démarrage.** Une clé posée par variable sans son adresse refuse le démarrage :
  « OPENAI_API_KEY est posée, mais pas OPENAI_BASE_URL : Escouade n'envoie pas les conversations à
  une adresse que personne n'a écrite. Écrivez l'adresse du fournisseur dans OPENAI_BASE_URL
  (Albert : https://albert.api.etalab.gouv.fr/v1 ; OpenAI : https://api.openai.com/v1), puis
  redémarrez Escouade. » Même texte pour Anthropic. Sans clé ni adresse, le serveur démarre comme
  aujourd'hui, et aucun appel au modèle ne part.
- **Une clé du coffre sans adresse** ne refuse pas le démarrage : un refus à cause d'une ligne en
  base empêcherait l'administrateur d'ouvrir l'écran qui la retire. La clé est ignorée, le démarrage
  avertit, et chaque appel au modèle est refusé avec le même texte : « Une clé de modèle est
  enregistrée dans Administration > Identifiants, mais OPENAI_BASE_URL n'est pas écrite : Escouade
  ne s'en sert pas. Écrivez l'adresse du fournisseur dans OPENAI_BASE_URL, puis redémarrez
  Escouade. »
- **À l'écran.** Administration > Identifiants refuse d'enregistrer une clé de genre « Modèle » tant
  que l'adresse n'est pas écrite : « Aucune adresse de modèle n'est écrite pour ce déploiement : la
  clé n'a pas été enregistrée. L'exploitant écrit OPENAI_BASE_URL dans la configuration du serveur,
  puis redémarre Escouade. » Le champ « Fournisseur » suggère « Albert ».
- **Dans le code.** Plus aucune adresse par défaut : `routing/model.ts:331` et `:344`,
  `model-catalogue.ts:156-157`, `model-availability-check.ts:35-40`. Seconde barrière :
  `resolveModelApiKey` ne rend aucune clé sans l'adresse. Le petit modèle de routage deviné quand
  aucune adresse n'est écrite (`routing/model.ts:281-284`) ne sert plus : il est retiré. Le Bot de
  démonstration (`agent-bot`) refuse de démarrer sans `OPENAI_BASE_URL`, tant qu'il est livré.
- **Les textes.** `.env.example:163-180` dit, en français, qu'une clé seule refuse le démarrage et
  donne l'adresse d'Albert en exemple commenté. Le guide du RSSI retire l'exception de sa règle de
  tête (`rssi.md:17-18`), réécrit la ligne « Appels aux modèles » (`:28`) et la ligne de
  `OPENAI_BASE_URL` dans « Ce qu'il faut vérifier soi-même » (`:443-444`), et retire le point
  d'« À venir » (`:519-520`). Le point « Appels sortants au démarrage hors Intelligence » de
  `docs/souverainete/plan-retrait-intelligence.md:187-189` est mis à jour : fait pour OpenAI, fermé
  par cette issue pour Anthropic.

### 2. Le réseau de l'ordinateur des collègues IA, fermé par défaut

- **Le défaut.** Sans politique d'organisation ni de groupe, la politique est `allowlist_only` sans
  règle : `NO_NETWORK_POLICY` devient `{ mode: "allowlist_only", rules: [] }`, avec `from: "none"`.
  L'ordinateur ne joint que ce qu'un administrateur ajoute. La capacité « Cloud network access » ne
  change pas : désactivée, elle donne `deny_all`.
- **Ce qui change pour un collègue IA.** Toute navigation hors liste est refusée, y compris la
  recherche de la barre d'adresse de son navigateur, qui va chez Qwant (`rssi.md:26`), tant que
  `qwant.com` n'est pas admis. La recherche par SearXNG, faite par le serveur, ne change pas ; la
  lecture des pages trouvées passe par la liste.
- **L'écran.** Administration > Ordinateurs > Réseau dit, sans politique : « Aucune politique : les
  ordinateurs des collègues IA ne joignent aucun site. Ajoutez une liste d'autorisation pour
  l'organisation. » « Ce qui se passerait » suit le même défaut.
- **Le refus.** Une navigation refusée faute de politique est dite à la personne : « <site> n'est pas
  sur la liste des sites autorisés de ce déploiement. Un administrateur peut l'ajouter dans
  Administration > Ordinateurs > Réseau. »
- **Les textes.** Le guide de l'administrateur ajoute, sous « Ordinateur des collègues IA », une
  section « Politique réseau des ordinateurs » : où la régler, une liste d'exemple (sites publics de
  l'État), et la limite du terminal, dont une connexion directe contourne le proxy.
  `docs/configuration.md:589-592` est corrigé. Le guide du RSSI donne l'état par défaut dans la ligne
  « Navigation des collègues IA » (`rssi.md:52`), qui devient « Navigation et terminal des collègues
  IA », réécrit `:26` (« sous « tout autoriser », si un administrateur la choisit »), complète
  « Ce qu'il faut vérifier soi-même » (`:434-435`) et le texte de l'image des flux (`:10`,
  `docs/assets/flux-clair.svg` et `flux-sombre.svg`). La phrase « Tout s'exécute… à l'exception de
  deux services » (`README.md:42-43`, `docs/guide/README.md:14-15`) ajoute « et les sites qu'un
  administrateur ouvre aux collègues IA ».
- **Où vit la liste.** La politique réseau est en base (table `network_policies`, `networkPolicies`
  dans `server/src/db/schema/admin.ts:83`) et se règle à l'écran, Administration > Ordinateurs >
  Réseau. Ni une variable ni le paquet de déploiement ne la posent. Une instance déjà installée sans
  ligne dans cette table passe donc, à la mise à jour, à « rien n'est joignable ». Son administrateur
  pose avant la version sa liste, ou « Autoriser tout accès au réseau » pour garder l'accès
  d'aujourd'hui ; le guide de l'administrateur et le CHANGELOG le disent (question 6).
- **Ce qui reste à #112** : durcir « tout autoriser » pour qui le choisit (adresses privées et
  réservées refusées, même résolues depuis un nom public) et fermer l'adresse de SearXNG. #112 passe
  avant l'ouverture aux Valuers, pour une instance qui garde « tout autoriser » (question 6).

### 3. Les actions sensibles demandent à chaque fois

- **Le défaut.** Sans réglage de l'administrateur, chaque catégorie (supprimer, envoyer, partager,
  publier, payer, identifiants, paramètres de sécurité) vaut « Demander à chaque fois » : la carte
  n'offre que « Autoriser une fois » et « Refuser ». Un mot de passe à saisir sur un site reste
  confié à la personne, comme aujourd'hui.
- **Où.** Le défaut lu passe de `"open"` à `"ask"` à deux endroits : `closedKind`
  (`server/src/approvals/policy.ts:917`) et l'écran (`team-settings.tsx:274`). « Ce qui se
  passerait » suit seul, car il appelle `closedKind` (`server/src/what-if-check.ts:413-417`). Le
  mécanisme de la carte fermée existe déjà (#132) : sous « Demander », `closedKind` rend
  `closed: true` (`policy.ts:925-932`), et `offersStandingRule` fait refuser par le serveur « Pour
  cette conversation » et « Toujours ici ». Le défaut est lu, jamais écrit, comme la Vigilance
  renforcée de #132 : un administrateur qui a réglé une catégorie garde ce réglage, et rouvre une
  catégorie à l'écran par « Les membres choisissent ». Cela ne vaut que pour le réglage de la
  catégorie, pas pour les règles (préséance, ci-dessous). L'écran marque « Demander à chaque fois »
  comme réglage par défaut.
- **La préséance** (question 1, tranchée : (b)). Sous le nouveau défaut, une règle qui laisse
  l'action à la personne (« L'agent le fait lui-même », `hand_off`), d'équipe ou personnelle, qui
  vise une action d'une catégorie, garde son effet : la décision est `hand_off`, pas « Demander ».
  Aujourd'hui, `closedKind` décide avant les règles (`policy.ts:1059-1061`, avant `ruleFor` et
  `strictestRule`, `:1072-1092`) : sous « Demander », une telle règle devient « Demander », et la
  personne peut autoriser l'action une fois. L'issue fait qu'une règle « L'agent le fait lui-même »
  qui vise l'action l'emporte sur le défaut lu. Une telle règle atteint toute catégorie
  (`reachesKind`, `policy.ts:67-71`) et passe avant « Demander » dans l'ordre des règles (`RANK`,
  `policy.ts:30-35`). Une règle « Autoriser » n'atteint toujours pas une catégorie sensible : même
  venue de la carte de cette catégorie, elle reste sans effet sous « Demander » (« L'existant »,
  ci-dessous). Aujourd'hui, quand l'administrateur choisit lui-même « Demander à chaque fois », une
  règle « L'agent le fait lui-même » devient aussi « Demander ». L'issue tranche si la même préséance
  vaut dans ce cas, le dit dans le guide de l'administrateur et le montre par un test. C'est le cas
  de toute instance qui règle ses catégories à l'écran, ce qui précède l'ouverture aux Valuers
  (question 8).
- **L'existant.** Les « Toujours ici » et « Pour cette conversation » déjà donnés pour une catégorie
  cessent de s'appliquer, comme aujourd'hui sous « Demander à chaque fois » ; ils reprennent effet si
  l'administrateur rouvre la catégorie. Sur une instance déjà en service, ils cessent de s'appliquer dès que
  l'administrateur règle les catégories sur « Demander à chaque fois », avant l'ouverture aux Valuers
  (question 8) : les personnes qui s'en servent déjà en sont prévenues avant ce réglage.
- **Les cartes hors de `closedKind`.** La carte d'une tâche garde `closed` depuis #171 (PR #172) :
  elle suit le nouveau défaut. Celle d'un partage privé ne passe pas par `closedKind`
  (`private-share.ts:197`, voir « Ce qui existe déjà », point 4) : #174 la ferme, et passe avant
  cette issue.
- **Les commentaires et les tests.** Sont réécrits : le commentaire de `DEFAULT_TEAM`
  (`store.ts:54`, « Every kind open »), les docstrings « Open by default » de
  `server/src/approvals/types.ts:31-35` et `:53-57`, celle de `shared/standing-rule.ts`
  (« OPEN BY DEFAULT »), et l'en-tête du test `server/tests/approvals-open-by-default.integration.test.ts`,
  que la PR #141 touche aussi.
- **La politique d'action.** `allow: ["true"]` reste (question 2), et les guides le disent. Le guide
  du RSSI remplace « Refus par défaut » (`rssi.md:64-65`) par : « Règles d'action : chaque action
  passe la politique du déploiement (CEL) avant de s'exécuter. Le moteur refuse ce qu'aucune règle
  n'autorise, et une règle cassée refuse. La politique livrée autorise tout (`allow: ["true"]`) :
  par défaut, ce sont les validations des actions sensibles, la Vigilance renforcée et la politique
  réseau qui retiennent un collègue IA. » Même correction dans `README.md:69` et dans « Écrire des
  règles d'action » (`administrateurs.md:493`).
- **Les textes.** `rssi.md:68-70` devient vrai et dit que l'administrateur peut rouvrir une
  catégorie ; « Ce qu'il faut vérifier soi-même » ajoute les catégories rouvertes. À mettre à jour
  aussi, en une fois, les paragraphes écrits par #132, #158, #171, #169 et #174 :
  - « Valider ou refuser une action » de `docs/guide/agents.md:207-229` : « Toujours ici » n'existe
    pas pour une action sensible, sauf si l'administrateur l'a rouverte, et la phrase de #158
    (« cette règle ne retire aucun choix », `:228`) devient fausse par défaut ;
  - « Décider ce qui demande une validation » (`administrateurs.md:416-426`) et le paragraphe de
    #158 sur la règle « Agir si c'est déjà autorisé » (`:461-466`) ;
  - `docs/approvals.md:78-80`, `:82-89` et `:91-92` ;
  - `README.md:21-22`.
- **Ce qui reste à #169.** Sur une carte de catégorie, ses deux cas disparaissent par défaut. Il lui
  reste les cartes hors catégorie (Vigilance renforcée, règles sur des actions ordinaires) et les
  catégories qu'un administrateur rouvre.

### 4. Google Drive et Notion, ouverts par l'exploitant ; le paquet par défaut

- **La variable.** `OPENBOT_CATALOGUE_APPS` (nom proposé) liste les entrées du catalogue que
  l'exploitant ouvre, par leur clé : `notion`, `google-drive`. Sans elle, `catalogueOffered` les ferme
  comme les fournisseurs de recherche : ni l'écran, ni l'ajout, ni l'édition personnelle ne les
  proposent. Une ligne déjà en base reste affichée, ses appels et la relecture de ses outils sont
  refusés. L'administrateur lit : « Notion est fermé sur ce déploiement : l'exploitant ne l'a pas
  nommé dans OPENBOT_CATALOGUE_APPS. Rien n'a été envoyé. »
- **Notion reste en v1** (#18) : une instance en service s'en sert. Elle pose
  `OPENBOT_CATALOGUE_APPS=notion` dans sa configuration avant la version qui
  ferme Notion.
- **Le paquet par défaut.** « Trouver un document », « Ce qui a changé récemment » et « Vérifier une
  affirmation dans une source » sont réécrites sur Docs (`lasuite-docs/search_documents`,
  `list_recent_documents`, `read_document`) et Microsoft 365 (`microsoft-365/search_files`,
  `read_file`). « À qui appartient ce document » est réécrite si Docs ou Microsoft 365 rendent le
  propriétaire, retirée du paquet sinon. « Trouver une page Notion » reste, accordée à personne.
  `knowledge.yaml` est vidé (`sources: []`) ; le fichier reste dans le contrat du paquet
  (`tenant-package.ts:945`).
- **Les textes.** Le guide du RSSI réécrit la ligne « Connecteurs du catalogue » (`rssi.md:41`) :
  « Fermés par défaut. Ouverts quand l'exploitant les nomme dans OPENBOT_CATALOGUE_APPS, puis sur
  décision d'un administrateur. » Le guide de l'administrateur (« Brancher Microsoft 365 et Notion »,
  `administrateurs.md:816-838`, dont « rien à poser », `:836`) et la section Notion de
  `docs/configuration.md:350-356` disent la variable à poser pour Notion. Le résumé anglais des deux
  entrées (`catalogue.ts:576-577`, `:650-651`) relève de la spec 11.

### 5. Les sources de mémoire automatiques, coupées

- `OPENBOT_MEMORY_SOURCE_DEFAULTS: "false"` entre dans `CLOSED_BY_DEFAULT`. Seules `true`, `1`,
  `false` et `0` sont admises, comme pour `OPENBOT_ASK_BEFORE_CHANGES_DEFAULT` ; toute autre valeur
  refuse le démarrage : « La valeur “<valeur>” de OPENBOT_MEMORY_SOURCE_DEFAULTS n'est pas reconnue :
  les valeurs admises sont true, 1, false et 0. »
- Les sources déjà adoptées restent : le réglage arrête les nouvelles, sans toucher les lignes
  existantes (`memory/defaults.ts:28-30`). Une personne ajoute une source à la main, comme
  aujourd'hui.
- Le guide du RSSI ajoute une ligne : « Lectures en tâche de fond pour la mémoire (sources
  automatiques) : fermées par défaut. Ouvertes par OPENBOT_MEMORY_SOURCE_DEFAULTS=true : chaque
  application qu'une personne connecte avec son compte devient une source de mémoire de ses
  collègues IA, lue en tâche de fond, à son nom. »

### 6. La clé du coffre, obligatoire et vérifiée

- **Le refus.** Une clé absente refuse déjà le démarrage (`required()`, `config.ts:522-528`), mais
  en anglais : seul son texte est nouveau. La clé d'exemple refuse le démarrage partout, et plus
  seulement sous `NODE_ENV=production`, sauf dans la suite de tests (question 7) :
  « KEY_ENCRYPTION_KEY est la clé d'exemple de .env.example, publiée dans le dépôt : quiconque a lu
  le dépôt pourrait lire le coffre. Générez-en une avec openssl rand -base64 32, écrivez-la dans
  .env, puis redémarrez Escouade. » Absente : « KEY_ENCRYPTION_KEY manque : c'est la clé qui chiffre
  le coffre d'Escouade. Générez-la avec openssl rand -base64 32, écrivez-la dans .env et gardez-en
  une copie hors de la machine : sans elle, le coffre est illisible. »
- **Les fichiers.** `.env.example:2-5` livre `KEY_ENCRYPTION_KEY=` vide, avec la commande. Le guide
  d'installation (`administrateurs.md:31-45`) fait lancer `bun install`, puis générer
  `KEY_ENCRYPTION_KEY`, et `BETTER_AUTH_SECRET` avec ProConnect.
- **Le guide du RSSI.** « Secrets » (`rssi.md:71-72`) dit : chiffrés par `KEY_ENCRYPTION_KEY`, que
  l'exploitant génère ; qui détient la clé et la base lit le coffre ; la clé signe aussi les
  assertions des relais et des exécutions validées. « Ce qu'il faut vérifier soi-même » ajoute
  `KEY_ENCRYPTION_KEY` (gardée hors de la base et de ses sauvegardes) et `BETTER_AUTH_SECRET`.

### 7. L'installation d'essai, sans la ligne de commande de CopilotKit

- `scripts/start.sh:248-268` ne provisionne plus rien. `scripts/setup-composio.ts`,
  `scripts/copilotkit-cli.ts`, leurs tests et le script `setup:composio` de `package.json:35` sont
  retirés : ils ne servent qu'à cet appel (`copilotkit-cli.ts:5-7`). Le courtier Composio côté
  serveur et ses écrans relèvent de la spec 09.
- Un test lit les scripts de `scripts/` et ceux de `package.json`, et échoue si l'un appelle `npx`,
  la ligne de commande de CopilotKit ou `setup-composio`.
- `.env.example:495-512` perd la description du provisionnement : une ligne dit, en français, que
  Composio et Arcade sont des courtiers hors UE, non retenus par Escouade, et qu'il faut laisser leurs
  clés vides.
- `.env.example:606-611` devient : « Télémétrie produit : aucune, sans option (voir
  docs/TELEMETRY.md). » La spec 09 retire la mécanique restante ; la variable
  `OPENBOT_PRODUCT_TELEMETRY=0` reste forcée par `sovereign-defaults.ts`.

### 8. Le guide du RSSI dit vrai sur l'isolation et le registre

- **Isolation** (`rssi.md:61-63`), réécrite :
  - avec le superviseur Docker, un ordinateur par personne, partagé par ses collègues IA : chacun
    a son dossier et son profil de navigateur, sans frontière entre eux ; une commande lancée pour
    l'un lit les fichiers et les sessions des autres ;
  - un collègue IA marqué « Isolé » a son propre ordinateur, partagé par toutes les personnes qui
    l'utilisent, avec les comptes connectés dessus ;
  - l'ordinateur partagé (image tout-en-un, `AGENT_COMPUTER_URL`) sert toutes les personnes : ce
    n'est pas une frontière de sécurité ;
  - gVisor (`COMPUTER_RUNTIME=runsc`) isole l'ordinateur de l'hôte, pas les collègues IA entre
    eux.

  « Ce qu'il faut vérifier soi-même » ajoute la façon de fournir les ordinateurs et les collègues IA
  « Isolé » publics. À aligner : `docs/guide/agents.md:194` (« Chaque collègue IA travaille sur un
  poste isolé »), `README.md:19-20` (« Chaque collègue IA dispose de son propre poste de travail
  isolé ») et `README.md:61` (« Un poste par collègue IA. »).
- **L'ordinateur partagé à plusieurs** (question 5). Quand plusieurs personnes peuvent se connecter
  (un fournisseur d'identité configuré, sans `OPENBOT_SINGLE_USER`) et que les ordinateurs viennent
  de `AGENT_COMPUTER_URL`, le serveur refuse de démarrer, sauf `OPENBOT_SHARED_COMPUTER=true` (nom
  proposé) : « Plusieurs personnes peuvent se connecter à ce déploiement, et leurs collègues IA
  partageraient un seul ordinateur (AGENT_COMPUTER_URL) : une commande lancée pour l'une lirait les
  fichiers et les sessions des autres. Donnez un ordinateur à chaque personne
  (COMPUTER_SUPERVISOR_URL), ou écrivez OPENBOT_SHARED_COMPUTER=true pour accepter ce partage, puis
  redémarrez Escouade. » Le chart Helm, dont c'était le mode par défaut, est retiré depuis le
  6 décembre 2026 (#105).
- **Une instance déjà installée peut être exactement ce cas.** Elle réunit alors les trois conditions : l'image
  tout-en-un sans superviseur, un fournisseur d'identité configuré, et plusieurs personnes. Le refus
  l'empêcherait de démarrer à la mise à jour. Elle pose donc `OPENBOT_SHARED_COMPUTER=true` avant
  l'image qui apporte le refus, et inscrit ce choix dans ses propres décisions (question 5,
  tranchée : (a)). Le partage y est alors une décision consciente.
- **Registre** (`rssi.md:425-426`), réécrit : « La base refuse toute modification d'une ligne du
  registre, et toute suppression, sauf celle des lignes plus anciennes que la durée de conservation
  que déclare la purge (`AUDIT_RETENTION_DAYS` ; non posée, conservation illimitée). Cette garantie
  ne tient pas contre le compte de base de données de l'application, qui possède la table. »
  « Ce qu'il faut vérifier soi-même » ajoute `AUDIT_RETENTION_DAYS`, et la section « Consulter le
  registre » du guide de l'administrateur (`administrateurs.md:612-615`) la cite.

## Autres voies écartées

1. **Corriger seulement les guides**, en disant les défauts ouverts. Écartée pour le modèle, le
   réseau, les catégories, les applications, la mémoire et la clé : un RSSI demande des défauts
   fermés, et les instances en service tournent sur l'image de ce dépôt. Retenue pour l'isolation et le
   registre, où le code ne change pas à un coût raisonnable.
2. **Faire de `.env.example` le profil souverain.** Écartée : un défaut dans le code tient quel que
   soit le fichier de départ (image, composition, `.env` ancien).
3. **`defaults_plus_allowlist` comme réseau par défaut.** Écartée : ses destinations sont des dépôts
   de paquets de développeurs (GitHub, npm, PyPI, Docker Hub), sans rapport avec le travail d'un
   agent public.
4. **`deny_all` comme réseau par défaut.** Écartée : `allowlist_only` sans règle refuse autant, et
   l'écran l'ouvre en ajoutant des domaines, sans changer de mode.
5. **Une variable de l'exploitant pour le défaut des catégories**, sur le modèle de
   `OPENBOT_ASK_BEFORE_CHANGES_DEFAULT`. Écartée : un défaut fermé n'a pas besoin de variable, et
   l'administrateur rouvre à l'écran.
6. **Retirer Google Drive du catalogue.** Pas écartée : question 3.
7. **Une politique d'action qui refuse tout par défaut.** Pas écartée : question 2.
8. **Faire générer la clé du coffre par `start.sh`.** Écartée : une clé écrite par un script se perd
   avec le fichier, et remplacer la clé d'une installation qui a déjà un coffre le rend illisible.
   L'exploitant la génère et la garde.
9. **Un ordinateur par personne et par collègue IA.** Écartée en v1 : un conteneur avec un
   navigateur pour chaque paire, et une nouvelle sorte de clé d'ordinateur (`computer-key.ts`).
   Question 4.
10. **Comparer, dans le déclencheur du registre, la durée déclarée à une valeur que la session ne
    choisit pas.** Écartée seule : le propriétaire de la table retire le déclencheur. La protection
    passe par des rôles séparés, dans #12.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Après la mise à jour, un collègue IA ne lit plus aucune page (Veille, lecture des résultats de recherche), sur toute instance déjà installée. | La politique réseau est en base (`network_policies`) et se règle à l'écran : ni une variable ni le paquet ne la posent. Une installation sans ligne dans cette table passe à « rien n'est joignable » ; c'est le cas d'une instance qui n'a jamais réglé son réseau à l'écran. Avant la version qui porte #176, un administrateur de chaque instance pose sa liste, ou « Autoriser tout accès au réseau », dans Administration > Ordinateurs > Réseau ; une instance qui garde « tout autoriser » pour sa veille pose « Autoriser tout accès au réseau » (question 6). Le guide de l'administrateur et le CHANGELOG le disent ; le refus dit où ajouter un site ; le guide donne une liste d'exemple. |
| La liste d'autorisation donne un faux sentiment de fermeture : une connexion directe du terminal la contourne. | Le guide du RSSI le dit dans la ligne du réseau ; la fermeture au niveau du réseau reste dans #12 et #112. |
| Plus de cartes : une tâche programmée qui envoie attend une validation à chaque fois. | Voulu. L'administrateur rouvre une catégorie à l'écran. À mesurer après quelques semaines sur une instance en service. |
| Des « Toujours ici » donnés avant cessent de s'appliquer, y compris sur une instance déjà en service. | Réversible : ils reprennent effet si l'administrateur rouvre la catégorie. Sur une instance qui règle ses catégories à l'écran, dit à ceux qui s'en servent avant ce réglage (question 8) ; ailleurs, dans la note de version et dans le CHANGELOG. |
| Sous le nouveau défaut, une règle « L'agent le fait lui-même », d'équipe ou personnelle, deviendrait « Demander » sur une catégorie : la personne pourrait autoriser l'action une fois. Changer la préséance pourrait aussi laisser passer une règle « Autoriser ». | Question 1, tranchée : (b). La règle garde son effet, test à l'appui (§3, « La préséance ») ; le test d'un « Toujours ici » posé avant montre qu'une règle « Autoriser » reste sans effet, et un mutant le vérifie. |
| La carte d'un partage privé reste ouverte sous le nouveau défaut : elle ne passe pas par `closedKind`. | #174 la ferme, et passe avant #177. Le « Terminé quand » de #177 vérifie cette carte. |
| Un essai rapide avec une clé OpenAI ne démarre plus. | Le refus donne l'adresse à écrire, pour Albert comme pour OpenAI. |
| Une installation d'essai sur la clé d'exemple ne démarre plus, et ses secrets chiffrés sont perdus en changeant de clé. | Le refus dit quoi faire ; les secrets (clés, connexions) se ressaisissent. Changer la clé d'une installation qui a déjà un coffre le rend illisible : le guide d'installation le dit. Une instance qui tourne sur l'image a déjà sa propre clé, car l'image refuse la clé d'exemple (`NODE_ENV=production`) : une instance installée depuis l'image n'est pas touchée. |
| Notion, déjà ajouté sur une instance, se ferme. | La ligne reste affichée, le refus nomme la variable. Une instance qui se sert de Notion pose `OPENBOT_CATALOGUE_APPS=notion` avant la version qui ferme Notion. |
| L'ordinateur partagé refuse de démarrer sur une instance à plusieurs personnes déjà installée. | Question 5, tranchée : (a). Une telle instance pose `OPENBOT_SHARED_COMPUTER=true` avant l'image qui apporte le refus ; le refus dit la variable ; le CHANGELOG le dit. |
| Une valeur mal écrite rouvre un défaut (`OPENBOT_MEMORY_SOURCE_DEFAULTS=off` vaut ouvert aujourd'hui). | Valeurs admises listées ; toute autre refuse le démarrage. |
| Des tests supposent les anciens défauts (`allow_all`, `"open"`, clé d'exemple). | Mis à jour dans la PR qui change le défaut, jamais mis de côté (règle 3 de CLAUDE.md). Les tests de #169 règlent la catégorie de façon explicite, pour ne pas casser au changement de défaut. |
| Le refus de l'ordinateur partagé bloquait le chart, dont c'était le mode par défaut. | Sans objet depuis le retrait du chart, le 6 décembre 2026 (#105). L'image tout-en-un reste concernée : `OPENBOT_SHARED_COMPUTER=true` l'accepte en connaissance de cause. |
| Une issue de cette spec oublie une ligne du guide du RSSI. | Règle commune : chaque issue corrige les lignes que son comportement touche ; la revue de `zone-sensible` relit le guide avec le code. |
| Des numéros de ligne cités ici bougent avant le code. | Chaque référence cite la section ou le symbole, puis la ligne : l'issue relit le passage sur `main` avant de le changer. |

## Questions ouvertes

Les questions 1 à 3 reprennent les décisions 1 et 2 proposées dans #170. La session de pilotage les
a relues le 5 décembre 2026 (PR #173), et Félix et Yacine ont tranché le même jour les choix
qu'elle leur laissait. Chaque question tranchée porte l'une de ces marques :

- « Tranché le 5 décembre 2026 par Félix et Yacine » ;
- « Tranché par le pilotage le 5 décembre 2026 ».

Une question sans marque se tranche avec sa proposition, sauf avis contraire d'un mainteneur (règle
du README).

1. **Les catégories sensibles par défaut, et la préséance des règles.**
   **Tranché le 5 décembre 2026 par Félix et Yacine** : (b). Le défaut devient « Demander à chaque
   fois » pour les sept catégories, comme le demandent le guide du RSSI et le guide d'usage de l'IA
   générative de la DINUM (pas d'action automatique sans contrôle humain). Une règle « L'agent le
   fait lui-même », d'équipe ou personnelle, garde son effet ; une règle « Autoriser » n'atteint
   toujours pas une catégorie sensible (§3, « La préséance »). L'issue 3 dit si la même préséance
   vaut quand l'administrateur a choisi lui-même « Demander à chaque fois ». L'amont ouvrait les
   catégories pour éviter la fatigue des validations dans Slack (en-tête de
   `approvals-open-by-default.integration.test.ts`) ; la spec 09 ferme Slack, donc cet argument
   tombe.
   Écartées : (a), où cette règle devenait « Demander » ; (c), le défaut de
   `docs/approvals.md:91-92` (« Demander » pour l'envoi, le partage et la publication, « L'agent le
   fait lui-même » pour le paiement et les paramètres de sécurité).
2. **La politique d'action de départ** (CEL). Garder `allow: ["true"]` et corriger le guide, ou
   livrer une politique qui refuse quelque chose (le terminal, par exemple) ? Proposition : garder, et
   le dire. Les catégories sensibles et le réseau fermés font la posture par défaut ; une politique
   qui refuse tout rendrait le produit inutilisable (`policy-store.ts:43-50`).
3. **Google Drive et Notion.** **Tranché par le pilotage le 5 décembre 2026.** Fermés derrière une
   variable de l'exploitant (`OPENBOT_CATALOGUE_APPS`), plutôt que retirés : oui, mais hors v1 (voir
   l'issue 4 du découpage). Google Drive reste dans le code pour une administration qui le
   demanderait ; Notion, gardé en v1 (#18), n'est offert que si l'exploitant l'active. Le guide du
   RSSI dit déjà vrai aujourd'hui : ces connecteurs sont « Sur décision d'un administrateur »
   (`rssi.md:41`).
4. **L'isolation.** **Tranché par le pilotage le 5 décembre 2026.** On corrige le guide (un
   ordinateur par personne), pas le code. Un ordinateur par paire personne et collègue IA coûterait
   un conteneur avec navigateur par paire. Pour le RSSI : un collègue IA qui lit un contenu piégé
   peut, par le terminal, lire ce que les autres collègues IA de la même personne ont sur son
   ordinateur, mais pas ceux d'une autre personne, sauf sur l'ordinateur partagé (question 5) ou sur
   un collègue IA « Isolé » public.
5. **L'ordinateur partagé à plusieurs personnes.** **Tranché le 5 décembre 2026 par Félix et
   Yacine** : (a). Le serveur refuse de démarrer sans `OPENBOT_SHARED_COMPUTER=true` (§8).
   Une instance qui réunit les trois conditions pose cette variable avant l'image qui apporte
   le refus, et inscrit ce choix dans ses propres décisions. La composition du dépôt et `start.sh`
   utilisent déjà le superviseur, qui l'emporte ; reste concernée l'image tout-en-un (le chart
   l'était aussi jusqu'à son retrait, le 6 décembre 2026, #105). Pour une telle instance, le partage est
   une décision consciente, qui peut la conduire à couper le terminal ; le refus
   l'écrit noir sur blanc, et protège une administration qui n'aurait pas pris cette décision.
   Écartées : (b), un avertissement au démarrage sans refus ; (c), passer une telle instance au superviseur,
   qui demande plus de mémoire et une socket Docker montée.
6. **Le réseau par défaut.** **Tranché le 5 décembre 2026 par Félix et Yacine** : une liste vide
   comme défaut du produit. Le guide donne une liste d'exemple, que l'administrateur recopie ; la
   liste vit en base (§2).
   Revu par Félix le même jour, pour une instance qui fait de la veille : une liste
   fermée couperait la Veille de toute source nouvelle. Une telle instance garde donc « tout autoriser », et
   #112 passe avant l'ouverture aux Valuers : elle refuse les adresses privées et réservées, même
   sous « tout autoriser », et ferme l'adresse de SearXNG. Un administrateur
   y pose « Autoriser tout accès au réseau » avant la version qui porte #176.
   Écartées : une variable de l'exploitant en plus de la liste vide (par exemple
   `OPENBOT_NETWORK_ALLOWLIST`), pour relire tout changement en PR ; une liste de départ livrée (sites
   publics de l'État) ; une liste fermée sur une telle instance dès l'ouverture aux Valuers.
7. **La clé d'exemple dans les tests.** **Tranché par le pilotage le 5 décembre 2026.** Refusée
   partout sauf sous `NODE_ENV=test`, que `bun test` pose quand elle manque : oui. L'issue vérifie que
   les tests qui lancent le serveur complet héritent de cette valeur, et leur donne sinon une clé
   générée.
8. **Ce qui précède l'ouverture aux Valuers.** **Tranché le 5 décembre 2026
   par Félix et Yacine** : (b). L'instance est installée ; il y a deux jalons : l'ouverture aux
   Valuers (#19), puis l'homologation et l'ouverture du dépôt.
   - Avant les Valuers : quatre issues, #182 (spec 09, les écrans en anglais et sans effet), #186 et
     #188 (spec 11, le skill de rédaction et les textes en dur, dont « Default » dans le sélecteur de
     modèle) et #184 (spec 10, le premier écran), plus un réglage à l'écran de l'instance, sans
     code : les catégories sensibles sur « Demander à chaque fois ». Et #112, pour une instance qui garde
     « tout autoriser » (question 6, revue par Félix).
   - Avant l'homologation : le reste de la spec 08, sauf la part de #178 qui passe au pilote
     (découpage, point 4), et #183.

   Sur une instance qui suit le profil souverain, plusieurs issues ne changent rien : #175, car son adresse de modèle est écrite ;
   #179, car l'image refuse déjà la clé d'exemple ; la part mémoire de #178. Ce qu'un Valuer voit ou
   risque se règle ainsi : « Toujours ici » sur un envoi, à l'écran ; un navigateur qui joint tout
   Internet reste voulu pour la Veille, et #112 lui ferme les adresses privées et SearXNG ; des écrans
   en anglais sans effet, par #182.
   Écartées : (a), toute la spec 08 avant les Valuers (six issues, dont quatre en zone sensible :
   l'ouverture reculait de plusieurs jours) ; (c), rien avant les Valuers.

## Terminé quand

Issue 1, les modèles :

- Un serveur lancé avec `OPENAI_API_KEY` sans `OPENAI_BASE_URL`, ou `ANTHROPIC_API_KEY` sans
  `ANTHROPIC_BASE_URL`, refuse de démarrer avec le texte prévu, test à l'appui.
- Le test de sortie réseau lance le serveur complet avec `OPENAI_API_KEY` seule : le processus sort
  en erreur avec le texte prévu, et aucune connexion n'a quitté la boucle locale.
- Une clé de modèle au coffre sans adresse est ignorée : le serveur démarre et l'avertit, et chaque
  appel au modèle est refusé avec le texte prévu, sans connexion hors de la boucle locale, test à
  l'appui.
- Sans clé ni adresse, il démarre, et aucun titre, routage, liste, vérification ou tour n'appelle
  un modèle, test à l'appui.
- Administration > Identifiants refuse une clé de genre « Modèle » sans adresse, avec le texte
  prévu, test à l'appui.
- `agent-bot` refuse de démarrer sans `OPENAI_BASE_URL`, test à l'appui.
- La ligne « Appels aux modèles » de `rssi.md` ne contient plus « Limite connue », et « À venir »
  n'annonce plus le refus au démarrage. L'autre « Limite connue » de `rssi.md:505`, sur
  l'apprentissage, reste. Le plan de retrait est à jour.

Issue 2, le réseau :

- Sans politique en base, `effectiveNetworkPolicy` rend `allowlist_only` sans règle, et un
  ordinateur reçoit cette politique à la livraison, test à l'appui.
- Une navigation vers un site non admis est refusée par le serveur avec le texte prévu, test à
  l'appui ; « Ce qui se passerait » dit le même refus.
- L'écran Réseau dit « Aucune politique : les ordinateurs des collègues IA ne joignent aucun
  site… », test à l'appui.
- `docs/configuration.md`, le guide de l'administrateur et le guide du RSSI donnent l'état par
  défaut, et `git grep "Tant qu'aucune politique n'est reçue, tout est refusé" -- docs ':!docs/produit'`
  ne trouve rien.
- Le guide de l'administrateur et le CHANGELOG disent qu'une installation sans politique en base
  passe, à la mise à jour, à « rien n'est joignable », et qu'il faut poser avant la version sa liste
  ou « Autoriser tout accès au réseau ».

Issue 3, les validations :

- Sans réglage, une action de chaque catégorie qui passe par `decideAction` ouvre une carte fermée,
  et le serveur refuse « Pour cette conversation » et « Toujours ici », test à l'appui pour chaque
  catégorie.
- La carte d'une tâche (#171) et celle d'un partage privé (#174) sont fermées par défaut, test à
  l'appui.
- Un « Toujours ici » posé avant ne laisse plus passer l'action ; il reprend effet quand
  l'administrateur rouvre la catégorie, test à l'appui.
- Un administrateur qui a choisi « Les membres choisissent » garde ce choix, test à l'appui.
- Une règle « L'agent le fait lui-même », d'équipe ou personnelle, garde son effet sous le nouveau
  défaut, test à l'appui.
- Le guide de l'administrateur dit si cette règle garde aussi son effet quand l'administrateur a
  choisi lui-même « Demander à chaque fois », et un test le montre.
- Des mutants dans `server/scripts/mutants-vigilance.ts` retirent le nouveau défaut, et un test le
  voit.
- `git grep -i "refus par défaut" README.md docs/guide` ne trouve que des lignes qui citent aussi
  `allow: ["true"]`.

Issue 4, la mémoire (v1) :

- Sans variable, `OPENBOT_MEMORY_SOURCE_DEFAULTS` vaut `false` après `sovereign-defaults.ts`, et une
  valeur non admise refuse le démarrage, tests dans `server/tests/sovereign-defaults.test.ts` et
  `server/tests/config.test.ts`.
- Le guide du RSSI a la ligne des sources de mémoire.

Part de l'issue 4 qui passe au pilote, les applications ([#205](https://github.com/wevalue-consulting/escouade/issues/205)) :

- Sans `OPENBOT_CATALOGUE_APPS`, Google Drive et Notion ne sont ni offerts ni ajoutables ; une ligne
  déjà en base ne fait partir aucun appel ; avec la variable, ils le sont, test à l'appui sur le
  modèle de `server/tests/microsoft-365-closed-by-default.test.ts`.
- Aucune compétence accordée par le paquet par défaut ne nomme un outil de `google-drive` ni de
  `notion`, test à l'appui. (Docs et Microsoft 365, sur lesquels ces compétences sont réécrites,
  sont aussi fermés par défaut, `rssi.md:42-43` : le critère ne les vise pas.)
- Le guide du RSSI a la ligne des connecteurs réécrite.

Issue 5, l'installation :

- La clé d'exemple et une clé absente refusent le démarrage hors de la suite de tests, avec le texte
  prévu, test à l'appui.
- Un test lit `scripts/*.sh`, `scripts/*.ts` hors `*.test.ts`, et le bloc `scripts` de
  `package.json`, et échoue s'il y trouve `npx` ou `copilotkit@`. (Un motif « copilotkit » seul
  attraperait `/api/copilotkit/info`, une route locale, `scripts/start.sh:185` et `:502`.)
  `setup-composio.ts` et `copilotkit-cli.ts` n'existent plus.
- `.env.example` ne contient plus de clé valide, ni le provisionnement de Composio, ni la
  télémétrie présentée comme une option.
- Démonstration : une installation d'essai suivie pas à pas depuis le guide démarre, avec une clé
  générée. Une capture réseau pendant `start.sh`, jointe à la PR, ne montre aucun appel à npm hors
  de `bun install`.

Issue 6, le guide du RSSI :

- Les paragraphes Isolation et Registre du guide du RSSI, `docs/guide/agents.md` et le `README.md`
  nomment `COMPUTER_SUPERVISOR_URL`, « Isolé » et `AGENT_COMPUTER_URL`, et contiennent la phrase
  « ne tient pas contre le compte de base de données de l'application ». `AUDIT_RETENTION_DAYS` est
  dans « Ce qu'il faut vérifier soi-même ».
- À plusieurs personnes, l'ordinateur partagé refuse le démarrage sans
  `OPENBOT_SHARED_COMPUTER=true`, avec le texte prévu, test à l'appui ; une instance déjà installée dans ce cas a posé la
  variable avant la version qui apporte le refus.

## Découpage en issues

Toutes dans le dépôt `escouade`, à l'étape v1, lot homologation. Les issues 1, 2 et 4 reprennent la
part « egress fermé par défaut » de #12, côté code. Restent dans #12 : la fermeture au niveau du
réseau (pare-feu, NetworkPolicy, connexion directe du terminal), le registre protégé par des rôles
séparés, l'export du registre et le dossier de sécurité. #12 est à « Plus tard » dans le Project,
alors que cette spec en tire trois parts en v1 : à aligner.

Aucune issue de cette spec ne retire de données ni n'ajoute de migration. Aucune ne précède
l'ouverture aux Valuers : avant elle, une instance règle à l'écran ses catégories sensibles et sa liste
réseau (question 8). Toutes précèdent l'homologation, sauf la part de l'issue 4 qui passe au
pilote.

1. Modèles : aucune clé sans adresse (§1). Zone sensible : oui, sortie réseau. Prérequis : aucun.
   Reprend une part de #12. Vient avant #192 (mêmes fichiers) et avant l'issue 5 (`.env.example`,
   `rssi.md`). [#175](https://github.com/wevalue-consulting/escouade/issues/175).
2. Réseau de l'ordinateur des collègues IA fermé par défaut (§2). Zone sensible : oui,
   `server/src/computer/policy-network.ts` et `server/src/admin/network-*`. Prérequis : aucun
   (question 6 tranchée : liste vide) ; indépendante de #112, qui durcit « tout autoriser ». Prérequis sur une instance qui garde « tout autoriser » : « Autoriser
   tout accès au réseau » posé à l'écran avant la version (question 6) ; #112 passe avant, dès
   l'ouverture aux Valuers. Reprend une part de #12, complète #112. [#176](https://github.com/wevalue-consulting/escouade/issues/176).
3. Actions sensibles demandées à chaque fois par défaut, et politique d'action dite telle qu'elle
   est (§3). Zone sensible : oui, `server/src/approvals/`. Question 1 tranchée : (b), voir §3.
   Dernière de la file des validations, qui touche les mêmes fichiers (`policy.ts`, `mutants-vigilance.ts`,
   `docs/approvals.md`, `agents.md`, `administrateurs.md`) :
   1. #171, fusionnée par la PR #172 : la carte d'une tâche garde `closed` ;
   2. #169 : ses tests règlent la catégorie sur « Les membres choisissent » de façon explicite ;
   3. #174 : la carte d'un partage privé, fermée ;
   4. cette issue, qui réécrit en une fois les paragraphes de #132, #158, #171, #169 et #174.

   La PR #166 touche aussi `approvals/service.ts` et `administrateurs.md` : elle est fusionnée
   avant, ou cette issue se rebase dessus. Sur une instance où les catégories sont déjà
   réglées à l'écran sur « Demander à chaque fois » (question 8) : la version n'y change que ce que
   l'issue tranche pour une règle « L'agent le fait lui-même » sous ce réglage. Réduit #169, ne couvre pas #174. [#177](https://github.com/wevalue-consulting/escouade/issues/177).
4. Google Drive et Notion ouverts par l'exploitant, paquet par défaut, sources de mémoire coupées
   (§4 et §5). Zone sensible : oui, `server/src/sovereign-defaults.ts` et sortie réseau. Reprend une
   part de #12, et le critère de #18 sur l'autorisation du déploiement.
   **Tranché le 5 décembre 2026 par Félix et Yacine** : l'issue est coupée en deux. La mémoire (§5)
   reste dans #178, en v1, avant l'homologation. La variable du catalogue et le paquet par défaut
   (§4) passent au pilote administration, puisque la question 3 les met hors v1 :
   [#205](https://github.com/wevalue-consulting/escouade/issues/205). Une instance qui se sert de
   Notion pose `OPENBOT_CATALOGUE_APPS=notion` avant la version qui ferme Notion.
   Écartée : une seule issue, toute en v1. [#178](https://github.com/wevalue-consulting/escouade/issues/178).
5. Installation : clé du coffre vérifiée, `start.sh` sans ligne de commande de CopilotKit,
   `.env.example` (§6 et §7). Zone sensible : non. Prérequis : issue 1 (`.env.example`, `rssi.md`).
   Partage avec #181 les lignes Composio de `.env.example`. [#179](https://github.com/wevalue-consulting/escouade/issues/179).
6. Guide du RSSI : isolation et registre, ordinateur partagé à plusieurs personnes (§8). Zone
   sensible : non. Prérequis : une instance déjà installée dans ce cas a posé
   `OPENBOT_SHARED_COMPUTER=true` avant la version (question 5 tranchée : (a)). La protection du registre par des rôles séparés
   reste à #12. [#180](https://github.com/wevalue-consulting/escouade/issues/180).

Ordre proposé par le pilotage avant l'homologation, pour ne pas se marcher dessus dans
`docs/guide/rssi.md` et `.env.example` : #175, puis #192 si elle reste en v1, #179, la part mémoire
de #178, #176, #180, et #191 (les guides) en dernier. #191 suit aussi la décision « Plugins » ou
« Applications » de #186 (spec 11). La file des validations (#177) avance à part.
