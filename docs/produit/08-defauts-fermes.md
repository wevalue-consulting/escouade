<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 08 · Des défauts fermés

Statut : proposée le 5 décembre 2026 d'après l'analyse de cohérence de `main`
([#170](https://github.com/wevalue-consulting/escouade/issues/170)), à relire par la session de
pilotage de Félix.

Étape : v1, avant l'installation de l'instance WeValue
([#19](https://github.com/wevalue-consulting/escouade/issues/19)). Lot : homologation.

## Pourquoi

Le guide du RSSI (`docs/guide/rssi.md`) sert de base au dossier d'homologation. Sa règle de tête :
« rien ne sort sans une variable que l'exploitant a écrite lui-même, ou sans une décision d'un
administrateur à l'écran » (`rssi.md:13-14`). L'analyse de cohérence du 5 décembre 2026, faite sur
`main` au commit `b162f4e` et revérifiée ici sur `2eee433`, trouve des défauts ouverts que ce guide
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
souverain (`.env.souverain.example`) en ferme une partie, s'il est recopié. L'instance WeValue sera la
première installation réelle : ces défauts doivent être fermés avant.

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
- Le chart Helm, dont l'ordinateur partagé est le mode par défaut : spec 12.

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
   soumises à validation. Sans réglage, chacune vaut « Les membres choisissent »
   (`server/src/approvals/store.ts:50-56`, `server/src/approvals/policy.ts:917`,
   `app/src/components/approvals/team-settings.tsx:274`) : la carte offre « Pour cette
   conversation » et « Toujours ici », qui laissent ensuite passer l'action sans demander
   (`policy.ts:957-967`, `docs/guide/agents.md:220`). « Demander à chaque fois » ferme la carte et
   suspend les autorisations antérieures (`docs/approvals.md:79`) ; le guide de l'administrateur le
   recommande sans que rien l'applique (`administrateurs.md:410-411`). La Vigilance renforcée, posée
   par le déploiement depuis #132 (`OPENBOT_ASK_BEFORE_CHANGES_DEFAULT=true` dans
   `.env.souverain.example:24`), fait demander avant toute modification, mais ne ferme pas la carte.
   Le guide du RSSI écrit que ces actions « demandent toujours une validation » (`rssi.md:68-70`).
   [#169](https://github.com/wevalue-consulting/escouade/issues/169) suit d'autres cartes qui
   offrent un choix durable sans effet ;
   [#158](https://github.com/wevalue-consulting/escouade/issues/158), fusionnée par la PR #168, a
   fermé la carte d'une règle d'équipe « Agir si c'est déjà autorisé ». La politique d'action (CEL) livrée autorise tout
   (`DEFAULT_ACTION_POLICY`, `allow: ["true"]`, `server/src/computer/policy-store.ts:41-56`), tant
   que ni `AGENT_COMPUTER_POLICY` ni l'écran Règles d'action ne l'ont remplacée
   (`server/src/index.ts:616-617`, `server/src/config.ts:1536-1540`). Le moteur, lui, refuse ce
   qu'aucune règle n'autorise et refuse sur une règle cassée. Le guide du RSSI annonce « Refus par
   défaut » (`rssi.md:64-65`), comme `README.md:69` et `administrateurs.md:466-467`.
5. **Les applications du catalogue.** `catalogueOffered` ne ferme que les fournisseurs de recherche
   et SearXNG. Google Drive (`catalogue.ts:573-577`) et Notion (`:647-651`) sont offerts dans
   Administration > Plugins sur tout déploiement : Google Drive après l'inscription d'un client OAuth
   Google par l'administrateur, Notion sans rien (enregistrement dynamique,
   `administrateurs.md:811`). Une entrée fermée déjà en base reste affichée, mais ses appels sont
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
   et OneDrive, et rien ne le lit (`server/src/tenant-package.ts:317-329`).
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
   (`server/src/index.ts:2316`). Le guide d'installation ne la fait pas générer, ni lancer le
   `bun install` du `README.md:106`. Le guide du RSSI écrit « Secrets : stockés chiffrés »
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
   - le superviseur Docker (`COMPUTER_SUPERVISOR_URL`) ou Kubernetes (`COMPUTER_SANDBOX_NAMESPACE`) :
     un ordinateur par personne, partagé par tous ses collègues IA, chacun avec son dossier et son
     profil de navigateur, sans frontière entre eux (`server/src/computer/computer-key.ts:3-26`,
     `supervisor/src/docker.ts:116`) ;
   - un collègue IA marqué « Isolé » reçoit son propre ordinateur, partagé par toutes les personnes
     qui l'utilisent, avec les comptes connectés dessus (`server/src/agents/isolation.ts:4-6`,
     `app/src/lib/agents/isolation.ts:31-34`) ;
   - l'ordinateur partagé (`AGENT_COMPUTER_URL`, image tout-en-un, mode par défaut du chart,
     `charts/openbot/values.yaml:389`) sert tous les collègues IA de toutes les personnes ; une
     commande lancée dans le terminal lit les autres dossiers (`administrateurs.md:862-870`).

   Le guide du RSSI écrit « chaque collègue IA travaille dans son propre conteneur » (`rssi.md:61`),
   sans citer ni le superviseur ni l'image tout-en-un ; de même `docs/guide/agents.md:194` et
   `README.md:19-20`, `:61`.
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
- **Au démarrage.** Une clé sans son adresse refuse le démarrage :
  « OPENAI_API_KEY est posée, mais pas OPENAI_BASE_URL : Escouade n'envoie pas les conversations à
  une adresse que personne n'a écrite. Écrivez l'adresse du fournisseur dans OPENAI_BASE_URL
  (Albert : https://albert.api.etalab.gouv.fr/v1 ; OpenAI : https://api.openai.com/v1), puis
  redémarrez Escouade. » Même texte pour Anthropic. Pour une clé du coffre : « Une clé de modèle
  est enregistrée dans Administration > Identifiants, mais OPENAI_BASE_URL n'est pas écrite. Écrivez
  l'adresse du fournisseur dans OPENAI_BASE_URL, puis redémarrez Escouade. » Sans clé ni adresse, le
  serveur démarre comme aujourd'hui, et aucun appel au modèle ne part.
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
- **Ce qui reste à #112** : durcir « tout autoriser » pour qui le choisit (adresses privées
  résolues) et fermer le chemin du terminal vers SearXNG.

### 3. Les actions sensibles demandent à chaque fois

- **Le défaut.** Sans réglage de l'administrateur, chaque catégorie (supprimer, envoyer, partager,
  publier, payer, identifiants, paramètres de sécurité) vaut « Demander à chaque fois » : la carte
  n'offre que « Autoriser une fois » et « Refuser ». Un mot de passe à saisir sur un site reste
  confié à la personne, comme aujourd'hui.
- **Où.** Le défaut lu passe de `"open"` à `"ask"` : `policy.ts:917`, `store.ts:55`,
  `team-settings.tsx:274` et le calcul de « Ce qui se passerait ». Il est lu, jamais écrit, comme la
  Vigilance renforcée de #132 : un administrateur qui a choisi garde son choix, et rouvre une
  catégorie à l'écran par « Les membres choisissent ». L'écran marque « Demander à chaque fois »
  comme réglage par défaut.
- **L'existant.** Les « Toujours ici » et « Pour cette conversation » déjà donnés pour une catégorie
  cessent de s'appliquer, comme aujourd'hui sous « Demander à chaque fois » ; ils reprennent effet si
  l'administrateur rouvre la catégorie.
- **La politique d'action.** `allow: ["true"]` reste (question 2), et les guides le disent. Le guide
  du RSSI remplace « Refus par défaut » (`rssi.md:64-65`) par : « Règles d'action : chaque action
  passe la politique du déploiement (CEL) avant de s'exécuter. Le moteur refuse ce qu'aucune règle
  n'autorise, et une règle cassée refuse. La politique livrée autorise tout (`allow: ["true"]`) :
  par défaut, ce sont les validations des actions sensibles, la Vigilance renforcée et la politique
  réseau qui retiennent un collègue IA. » Même correction dans `README.md:69` et
  `administrateurs.md:466-467`.
- **Les textes.** `rssi.md:68-70` devient vrai et dit que l'administrateur peut rouvrir une
  catégorie ; « Ce qu'il faut vérifier soi-même » ajoute les catégories rouvertes. À mettre à jour
  aussi : `docs/guide/agents.md:207-226` (« Toujours ici » n'existe pas pour une action sensible,
  sauf si l'administrateur l'a rouverte), `administrateurs.md:404-411`, `docs/approvals.md:77-79` et
  `:87-88`, `README.md:21-22`.
- **Ce qui reste à #169** : les autres cartes qui offrent un choix durable sans effet.

### 4. Google Drive et Notion, ouverts par l'exploitant ; le paquet par défaut

- **La variable.** `OPENBOT_CATALOGUE_APPS` (nom proposé) liste les entrées du catalogue que
  l'exploitant ouvre, par leur clé : `notion`, `google-drive`. Sans elle, `catalogueOffered` les ferme
  comme les fournisseurs de recherche : ni l'écran, ni l'ajout, ni l'édition personnelle ne les
  proposent. Une ligne déjà en base reste affichée, ses appels et la relecture de ses outils sont
  refusés. L'administrateur lit : « Notion est fermé sur ce déploiement : l'exploitant ne l'a pas
  nommé dans OPENBOT_CATALOGUE_APPS. Rien n'a été envoyé. »
- **Notion reste en v1** (#18) : l'instance WeValue l'ouvre dans sa configuration, dans
  `escouade-wevalue`.
- **Le paquet par défaut.** « Trouver un document », « Ce qui a changé récemment » et « Vérifier une
  affirmation dans une source » sont réécrites sur Docs (`lasuite-docs/search_documents`,
  `list_recent_documents`, `read_document`) et Microsoft 365 (`microsoft-365/search_files`,
  `read_file`). « À qui appartient ce document » est réécrite si Docs ou Microsoft 365 rendent le
  propriétaire, retirée du paquet sinon. « Trouver une page Notion » reste, accordée à personne.
  `knowledge.yaml` est vidé (`sources: []`) ; le fichier reste dans le contrat du paquet
  (`tenant-package.ts:943`).
- **Les textes.** Le guide du RSSI réécrit la ligne « Connecteurs du catalogue » (`rssi.md:41`) :
  « Fermés par défaut. Ouverts quand l'exploitant les nomme dans OPENBOT_CATALOGUE_APPS, puis sur
  décision d'un administrateur. » Le guide de l'administrateur (`administrateurs.md:791-813`) et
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

- **Le refus.** La clé d'exemple refuse le démarrage partout, et plus seulement sous
  `NODE_ENV=production`, sauf dans la suite de tests (question 7) :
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
  - avec le superviseur Docker ou Kubernetes, un ordinateur par personne, partagé par ses
    collègues IA : chacun a son dossier et son profil de navigateur, sans frontière entre eux ; une
    commande lancée pour l'un lit les fichiers et les sessions des autres ;
  - un collègue IA marqué « Isolé » a son propre ordinateur, partagé par toutes les personnes qui
    l'utilisent, avec les comptes connectés dessus ;
  - l'ordinateur partagé (image tout-en-un, `AGENT_COMPUTER_URL`) sert toutes les personnes : ce
    n'est pas une frontière de sécurité ;
  - gVisor (`COMPUTER_RUNTIME=runsc`) ou un pod Kubernetes isolent l'ordinateur de l'hôte, pas les
    collègues IA entre eux.

  « Ce qu'il faut vérifier soi-même » ajoute la façon de fournir les ordinateurs et les collègues IA
  « Isolé » publics. À aligner : `docs/guide/agents.md:194` (« un ordinateur séparé du vôtre »),
  `README.md:19-20` et `:61` (« Un ordinateur par personne »).
- **L'ordinateur partagé à plusieurs** (question 5). Quand plusieurs personnes peuvent se connecter
  (un fournisseur d'identité configuré, sans `OPENBOT_SINGLE_USER`) et que les ordinateurs viennent
  de `AGENT_COMPUTER_URL`, le serveur refuse de démarrer, sauf `OPENBOT_SHARED_COMPUTER=true` (nom
  proposé) : « Plusieurs personnes peuvent se connecter à ce déploiement, et leurs collègues IA
  partageraient un seul ordinateur (AGENT_COMPUTER_URL) : une commande lancée pour l'une lirait les
  fichiers et les sessions des autres. Donnez un ordinateur à chaque personne
  (COMPUTER_SUPERVISOR_URL ou COMPUTER_SANDBOX_NAMESPACE), ou écrivez OPENBOT_SHARED_COMPUTER=true
  pour accepter ce partage, puis redémarrez Escouade. » Le chart Helm, dont c'est le mode par défaut,
  suit dans la spec 12.
- **Registre** (`rssi.md:425-426`), réécrit : « La base refuse toute modification d'une ligne du
  registre, et toute suppression, sauf celle des lignes plus anciennes que la durée de conservation
  que déclare la purge (`AUDIT_RETENTION_DAYS` ; non posée, conservation illimitée). Cette garantie
  ne tient pas contre le compte de base de données de l'application, qui possède la table. »
  « Ce qu'il faut vérifier soi-même » ajoute `AUDIT_RETENTION_DAYS`, et la section « Consulter le
  registre » du guide de l'administrateur (`administrateurs.md:587-590`) la cite.

## Autres voies écartées

1. **Corriger seulement les guides**, en disant les défauts ouverts. Écartée pour le modèle, le
   réseau, les catégories, les applications, la mémoire et la clé : un RSSI demande des défauts
   fermés, et l'instance WeValue sera installée depuis ce dépôt. Retenue pour l'isolation et le
   registre, où le code ne change pas à un coût raisonnable.
2. **Faire de `.env.example` le profil souverain.** Écartée : un défaut dans le code tient quel que
   soit le fichier de départ (image, composition, chart, `.env` ancien).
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
| Après la mise à jour, un collègue IA ne lit plus aucune page (Veille, lecture des résultats de recherche). | Le refus dit où ajouter un site ; le guide de l'administrateur donne une liste d'exemple ; l'instance WeValue pose sa liste dans `escouade-wevalue`. Dit dans le CHANGELOG. |
| La liste d'autorisation donne un faux sentiment de fermeture : une connexion directe du terminal la contourne. | Le guide du RSSI le dit dans la ligne du réseau ; la fermeture au niveau du réseau reste dans #12 et #112. |
| Plus de cartes : une tâche programmée qui envoie attend une validation à chaque fois. | Voulu. L'administrateur rouvre une catégorie à l'écran. À mesurer après quelques semaines sur l'instance WeValue. |
| Des « Toujours ici » donnés avant cessent de s'appliquer. | Dit dans le CHANGELOG ; ils reprennent effet si l'administrateur rouvre la catégorie. |
| Un essai rapide avec une clé OpenAI ne démarre plus. | Le refus donne l'adresse à écrire, pour Albert comme pour OpenAI. |
| Une installation d'essai sur la clé d'exemple ne démarre plus, et ses secrets chiffrés sont perdus en changeant de clé. | Le refus dit quoi faire ; les secrets (clés, connexions) se ressaisissent. Aucune instance réelle n'existe encore (#19 vient après). |
| Notion, déjà ajouté sur une instance, se ferme. | La ligne reste affichée, le refus nomme la variable ; l'instance WeValue la pose. |
| Une valeur mal écrite rouvre un défaut (`OPENBOT_MEMORY_SOURCE_DEFAULTS=off` vaut ouvert aujourd'hui). | Valeurs admises listées ; toute autre refuse le démarrage. |
| Des tests supposent les anciens défauts (`allow_all`, `"open"`, clé d'exemple). | Mis à jour dans la PR qui change le défaut, jamais mis de côté (règle 3 de CLAUDE.md). |
| Le refus de l'ordinateur partagé bloque le chart, dont c'est le mode par défaut. | La spec 12 change le mode du chart ; d'ici là, `OPENBOT_SHARED_COMPUTER=true` l'accepte en connaissance de cause. |
| Une issue de cette spec oublie une ligne du guide du RSSI. | Règle commune : chaque issue corrige les lignes que son comportement touche ; la revue de `zone-sensible` relit le guide avec le code. |

## Questions ouvertes

Les questions 1 à 3 reprennent les décisions 1 et 2 proposées dans #170 ; toutes sont à valider par
Félix et Yacine, et se tranchent avec leur proposition sauf avis contraire (règle du README).

1. **Les catégories sensibles par défaut.** « Demander à chaque fois » pour les sept catégories ?
   Proposition : oui, comme le demandent le guide du RSSI et le guide d'usage de l'IA générative de
   la DINUM (pas d'action automatique sans contrôle humain). « L'agent le fait lui-même » pour le
   paiement et les paramètres de sécurité, que recommande `docs/approvals.md:87-88`, reste un choix
   de l'administrateur.
2. **La politique d'action de départ** (CEL). Garder `allow: ["true"]` et corriger le guide, ou
   livrer une politique qui refuse quelque chose (le terminal, par exemple) ? Proposition : garder, et
   le dire. Les catégories sensibles et le réseau fermés font la posture par défaut ; une politique
   qui refuse tout rendrait le produit inutilisable (`policy-store.ts:43-50`).
3. **Google Drive et Notion.** Fermés derrière une variable de l'exploitant, plutôt que retirés ?
   Proposition : oui, `OPENBOT_CATALOGUE_APPS`. Google Drive reste dans le code pour une
   administration qui le demanderait ; Notion, gardé en v1 (#18), n'est offert que si l'exploitant
   l'active.
4. **L'isolation.** Corriger le guide (un ordinateur par personne) ou le code (un ordinateur par
   collègue IA) ? Proposition : corriger le guide en v1. Un ordinateur par paire personne et
   collègue IA coûterait un conteneur avec navigateur par paire. Pour le RSSI : un collègue IA qui
   lit un contenu piégé peut, par le terminal, lire ce que les autres collègues IA de la même
   personne ont sur son ordinateur, mais pas ceux d'une autre personne, sauf sur l'ordinateur
   partagé (question 5) ou sur un collègue IA « Isolé » public.
5. **L'ordinateur partagé à plusieurs personnes.** Refuser le démarrage sans variable de
   l'exploitant ? Proposition : oui (§8). La composition et `start.sh` utilisent déjà le superviseur ;
   seuls l'image tout-en-un et le chart (spec 12) sont concernés.
6. **Le réseau par défaut.** Une liste vide, ou une liste de départ livrée (sites publics de
   l'État) ? Proposition : vide ; le guide donne une liste d'exemple, que l'administrateur recopie.
7. **La clé d'exemple dans les tests.** Refusée partout sauf sous `NODE_ENV=test`, que `bun test`
   pose quand elle manque ? Proposition : oui ; l'issue vérifie que les tests qui lancent le serveur
   complet héritent de cette valeur, et leur donne sinon une clé générée.

## Terminé quand

Issue 1, les modèles :

- Un serveur lancé avec `OPENAI_API_KEY` sans `OPENAI_BASE_URL`, ou `ANTHROPIC_API_KEY` sans
  `ANTHROPIC_BASE_URL`, ou une clé de modèle au coffre sans adresse, refuse de démarrer avec le texte
  prévu, test à l'appui.
- Lancé complet avec une clé seule, il n'ouvre aucune connexion hors de la boucle locale, dans le
  test de sortie réseau.
- Sans clé ni adresse, il démarre, et aucun titre, routage, liste, vérification ou tour n'appelle
  un modèle, test à l'appui.
- Administration > Identifiants refuse une clé de genre « Modèle » sans adresse, avec le texte
  prévu, test à l'appui.
- `agent-bot` refuse de démarrer sans `OPENAI_BASE_URL`, test à l'appui.
- `rssi.md` n'a plus de « Limite connue » sur les modèles ; plan de retrait à jour.

Issue 2, le réseau :

- Sans politique en base, `effectiveNetworkPolicy` rend `allowlist_only` sans règle, et un
  ordinateur reçoit cette politique à la livraison, test à l'appui.
- Une navigation vers un site non admis est refusée par le serveur avec le texte prévu, test à
  l'appui ; « Ce qui se passerait » dit le même refus.
- L'écran Réseau dit « Aucune politique : les ordinateurs des collègues IA ne joignent aucun
  site… », test à l'appui.
- `docs/configuration.md`, le guide de l'administrateur et le guide du RSSI donnent l'état par
  défaut.

Issue 3, les validations :

- Sans réglage, une action de chaque catégorie ouvre une carte fermée, et le serveur refuse « Pour
  cette conversation » et « Toujours ici », test à l'appui pour chaque catégorie.
- Un « Toujours ici » posé avant ne laisse plus passer l'action ; il reprend effet quand
  l'administrateur rouvre la catégorie, test à l'appui.
- Un administrateur qui a choisi « Les membres choisissent » garde ce choix, test à l'appui.
- Des mutants dans `server/scripts/mutants-vigilance.ts` retirent le nouveau défaut, et un test le
  voit.
- Les guides ne disent plus « Refus par défaut » sans dire la politique livrée.

Issue 4, les applications et la mémoire :

- Sans `OPENBOT_CATALOGUE_APPS`, Google Drive et Notion ne sont ni offerts ni ajoutables ; une ligne
  déjà en base ne fait partir aucun appel ; avec la variable, ils le sont, test à l'appui sur le
  modèle de `server/tests/microsoft-365-closed-by-default.test.ts`.
- Aucune compétence accordée par le paquet par défaut ne nomme un outil d'une application fermée
  par défaut, test à l'appui.
- Sans variable, `OPENBOT_MEMORY_SOURCE_DEFAULTS` vaut `false` après `sovereign-defaults.ts`, et une
  valeur non admise refuse le démarrage, tests dans `server/tests/sovereign-defaults.test.ts` et
  `server/tests/config.test.ts`.
- Le guide du RSSI a la ligne des connecteurs réécrite et la ligne des sources de mémoire.

Issue 5, l'installation :

- La clé d'exemple et une clé absente refusent le démarrage hors de la suite de tests, avec le texte
  prévu, test à l'appui.
- Aucun script de `scripts/` ni de `package.json` n'appelle `npx` ou la ligne de commande de
  CopilotKit, test à l'appui ; `setup-composio.ts` et `copilotkit-cli.ts` n'existent plus.
- `.env.example` ne contient plus de clé valide, ni le provisionnement de Composio, ni la
  télémétrie présentée comme une option.
- Démonstration : une installation d'essai suivie pas à pas depuis le guide démarre, avec une clé
  générée et sans appel à npm hors de `bun install`.

Issue 6, le guide du RSSI :

- Les paragraphes Isolation et Registre du guide du RSSI, `docs/guide/agents.md` et le `README.md`
  disent les trois façons de fournir les ordinateurs et ce que garantit le déclencheur ;
  `AUDIT_RETENTION_DAYS` est dans « Ce qu'il faut vérifier soi-même » (document publié).
- Si la question 5 est tranchée par oui : à plusieurs personnes, l'ordinateur partagé refuse le
  démarrage sans `OPENBOT_SHARED_COMPUTER=true`, avec le texte prévu, test à l'appui.

## Découpage en issues

Toutes dans le dépôt `escouade`, à l'étape v1, lot homologation. Les issues 1, 2 et 4 reprennent la
part « egress fermé par défaut » de #12, côté code. Restent dans #12 : la fermeture au niveau du
réseau (pare-feu, NetworkPolicy, connexion directe du terminal), le registre protégé par des rôles
séparés, l'export du registre et le dossier de sécurité.

1. Modèles : aucune clé sans adresse (§1). Zone sensible : oui, sortie réseau. Prérequis : aucun.
   Reprend une part de #12. [#175](https://github.com/wevalue-consulting/escouade/issues/175).
2. Réseau de l'ordinateur des collègues IA fermé par défaut (§2). Zone sensible : oui,
   `server/src/computer/policy-network.ts` et `server/src/admin/network-*`. Prérequis : aucun ;
   indépendante de #112, qui durcit « tout autoriser ». Reprend une part de #12. [#176](https://github.com/wevalue-consulting/escouade/issues/176).
3. Actions sensibles demandées à chaque fois par défaut, et politique d'action dite telle qu'elle
   est (§3). Zone sensible : oui, `server/src/approvals/`. Prérequis : question 1 tranchée ; à
   coordonner avec #169, qui touche les mêmes fichiers, et partir de `main` après #168. [#177](https://github.com/wevalue-consulting/escouade/issues/177).
4. Google Drive et Notion ouverts par l'exploitant, paquet par défaut, sources de mémoire coupées
   (§4 et §5). Zone sensible : oui, `server/src/sovereign-defaults.ts` et sortie réseau. Prérequis :
   question 3 tranchée. Reprend une part de #12, et le critère de #18 sur l'autorisation du
   déploiement. [#178](https://github.com/wevalue-consulting/escouade/issues/178).
5. Installation : clé du coffre vérifiée, `start.sh` sans ligne de commande de CopilotKit,
   `.env.example` (§6 et §7). Zone sensible : non. Prérequis : aucun. [#179](https://github.com/wevalue-consulting/escouade/issues/179).
6. Guide du RSSI : isolation et registre, ordinateur partagé à plusieurs personnes (§8). Zone
   sensible : non. Prérequis : questions 4 et 5 tranchées. [#180](https://github.com/wevalue-consulting/escouade/issues/180).
