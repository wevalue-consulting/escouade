<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Guide du RSSI

Cette page dit ce qu'Escouade garantit, comment le vérifier, et ce qui reste à livrer. Elle sert de
base au [dossier de sécurité type](../securite/dossier-securite-type.md), que l'exploitant recopie
et complète pour l'homologation de son instance : architecture, matrice des flux, données, mesures,
risques résiduels et maintien en condition de sécurité.

## Ce qui sort du déploiement

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/flux-sombre.svg">
  <img src="../assets/flux-clair.svg" alt="Flux sortants : Albert et ProConnect ouverts ; télémétrie coupée ; models.dev, CDN public, courtiers, recherche web tierce et notifications mobiles fermés par défaut, ouverts seulement par une variable écrite par l'exploitant ; sites joints par l'ordinateur des collègues IA fermés par défaut, ouverts seulement par un administrateur à l'écran." width="100%">
</picture>

Règle : rien ne sort sans une variable que l'exploitant a écrite lui-même, ou sans une décision
d'un administrateur à l'écran quand la ligne le dit. Une variable vide compte comme absente. Le
tableau donne, pour chaque flux connu, son état par défaut et ce qui l'ouvre ; les valeurs par
défaut sont vérifiées par `server/tests/sovereign-defaults.test.ts` et les tests cités dans chaque
ligne.

| Flux | État |
|---|---|
| Télémétrie vers l'éditeur d'origine (CopilotKit, via Segment et PostHog) | **Coupée dans le code.** `server/src/sovereign-defaults.ts` est chargé avant tout le reste du serveur et force la désactivation ; aucune variable d'environnement ne la rallume. Les rapports de plantage de Bun, que ce réglage ne coupe pas, ont leur ligne, juste en dessous. |
| Rapports de plantage de Bun (`bun.report`) | **Coupés au lancement de chaque processus Bun.** Quand un processus Bun plante, Bun peut envoyer à `bun.report`, par un `curl` qu'il lance, sa version, le système, les fonctions de Bun utilisées et les adresses de sa pile native (d'après Bun, ni code ni donnée de l'application). Il le fait de lui-même sous macOS et Windows ; sous Linux, dans les images, seulement dans une version de prévisualisation de Bun ou si `BUN_ENABLE_CRASH_REPORTING` ou `BUN_CRASH_REPORT_URL` est posée. Il ne le fait pas si `DO_NOT_TRACK=1` est dans l'environnement que le processus a reçu à son lancement, qu'il lit par `getenv(3)` : le `DO_NOT_TRACK=1` que `server/src/sovereign-defaults.ts` écrit dans `process.env` ne lui arrive pas (code de Bun 1.4.3 et essai : #994). `DO_NOT_TRACK=1` est donc posé partout où Escouade lance Bun : `ENV` dans chaque image (serveur, `migrate` et worker ; ordinateur, `sortie` et ordinateurs du superviseur ; superviseur ; collègues IA intégrés ; Judilibre ; image tout-en-un), écrit en dur dans chaque service Bun de la composition, où il l'emporte sur `.env` ; reposé par l'image tout-en-un avant le serveur, `migrate` et l'ordinateur (`docker/s6/`) ; exporté par `scripts/start.sh` ; et seule variable des lecteurs de PDF et de documents (`server/src/documents/pdf-text.ts`, `server/src/documents/office-text.ts`). Bun lit `BUN_CRASH_REPORT_URL` et `BUN_ENABLE_CRASH_REPORTING` avant `DO_NOT_TRACK` : écrites par l'exploitant, elles seules le rouvrent. Vérifié par `tests/do-not-track.test.ts` et les mutants de `server/scripts/mutants-rapports-plantage.ts`. |
| Interfaces générées (A2UI), composées par le collègue IA à partir du catalogue d'Escouade | **Fermées par défaut.** `server/src/sovereign-defaults.ts` écrit `OPENBOT_GENERATIVE_UI=false` quand la variable est absente ou vide. Ouvertes seulement par `OPENBOT_GENERATIVE_UI=true` ; toute autre valeur (`off`, `FALSE`, une faute de frappe) les laisse fermées. **Ouvertes, elles ne chargent aucune adresse écrite par le modèle** (ci-dessous), et **n'ouvrent plus l'interface écrite en HTML** (#490), que cet interrupteur ouvrait aussi : elle a le sien, fermé (ligne suivante). **Un lien (`Link`) ouvre l'adresse que le modèle lui a donnée quand la personne clique dessus**, dans un nouvel onglet, comme un lien d'une réponse : `http`, `https` et `mailto` seuls, sans `Referer` ni accès à la page de l'application (`noopener`, `noreferrer`) ; rien ne part sans ce clic (#1041). **Aucun composant média d'une interface générée ne charge l'adresse que le modèle lui donne** (#433) : `Image`, `ImageGrid`, `CarouselMediaItem`, `Video` (YouTube compris : ni vignette de `i.ytimg.com`, ni cadre de `youtube-nocookie.com`) et `AudioPlayer` s'affichent en texte, comme une image du Markdown (« Image non affichée », « Vidéo non affichée », « Son non affiché », avec l'adresse en clair et sans lien) ; `HtmlView` n'affiche que son titre (« Contenu HTML non affiché ») : son HTML, dessiné par le SDK dans un cadre `sandbox=""` qui n'arrête que les scripts, chargeait ses images et ses feuilles de style ; une carte (`EntityCard`) s'affiche sans son image (`app/src/lib/copilot/a2ui-medias.tsx`). Le SDK de CopilotKit posait ces adresses dans la page, et le navigateur les demandait dès l'affichage, chaîne de requête comprise. Vérifié par `app/tests/a2ui-medias.test.tsx`, qui contrôle aussi que chaque propriété du catalogue qui porte une adresse (`url`, `posterUrl`, `image`, `html`, et toute propriété nouvelle en `…Image`, `avatar`, `thumbnail`, `logo`, `cover`…, sur un composant nouveau ou déjà là) est traitée, et dans un vrai Chromium par `app/tests/images-exterieures-navigateur.test.tsx` : aucune requête par le catalogue d'Escouade, et les requêtes de chaque composant par celui du SDK. **Aucun fond d'une interface générée ne charge d'adresse** (#463). Plusieurs propriétés des composants sont des chaînes libres que le SDK pose telles quelles dans le style : le fond (`background` de `Box`, `Card` et des autres conteneurs), le fond au survol (`hoverBackground` de `Pressable`), les couleurs d'un `PulseIndicator` (posées en fond), la peinture d'un `Svg` (`fill`, `stroke`, celles de ses formes comprises)… Écrite `url(…)` par le modèle, une de ces valeurs faisait charger son adresse dès l'affichage, une image ou le document SVG que la peinture nomme, chaîne de requête comprise. Chaque composant du catalogue d'Escouade passe désormais par une enveloppe (`app/src/lib/copilot/a2ui-css.ts`) qui, avant l'affichage, retire de toutes ses propriétés, à toute profondeur et valeurs liées au modèle de données comprises, toute valeur qui chargerait une adresse en CSS : `url(`, `image-set(` et `-webkit-image-set(`, `image(`, `cross-fade(`, `src(`, `element(`, `@import`, quelle que soit la casse, échappements CSS (`u\72l(`) et commentaires (`u/**/rl(`) compris, un `/*` entre guillemets n'ouvrant pas de commentaire (la valeur est toujours lue aussi sans rien en retirer). Seul le texte affiché (`text`, `label`, `title`, `description`…) garde sa valeur : un exemple de CSS dans un `Code` reste lisible. Vérifié par `app/tests/a2ui-css.test.tsx`, qui dessine chaque composant du catalogue avec une adresse dans chacune de ses propriétés, texte compris, et contrôle qu'aucune n'arrive dans un style, et dans un vrai Chromium par `app/tests/images-exterieures-navigateur.test.tsx` : avec le catalogue du SDK, un fond `url(…)` (en majuscules, échappé, échappé après un `"/*"` entre guillemets, en `image-set`, lié au modèle de données, d'un `PulseIndicator`, d'un `Pressable` survolé, la peinture d'un `Svg`) fait partir sa requête ; avec celui d'Escouade, aucune requête, et la politique de sécurité du contenu n'a rien à relever. Les propriétés que lit chaque composant qu'Escouade dessine à la place de celui du SDK sont confrontées à celles que le SDK déclare (#490) : `tsc` refuse qu'un composant lise ce que son contrat ne déclare pas (`app/src/lib/copilot/a2ui-contrats.ts`), et `app/tests/a2ui-surcharges.test.ts` qu'un contrat s'écarte du manifeste du SDK (une propriété renommée, retirée, d'un autre type ou d'autres valeurs). Une montée du SDK qui renommerait l'image d'une carte ne la laisserait donc pas passer sans bruit. |
| Interface générée en HTML, qui charge ce que le modèle écrit (CDN public compris) | **Fermée par défaut, sous son propre interrupteur** (#490). `server/src/sovereign-defaults.ts` écrit `OPENBOT_GENERATIVE_UI_HTML=false` quand la variable est absente ou vide. Ouverte seulement par `OPENBOT_GENERATIVE_UI_HTML=true` **et** `OPENBOT_GENERATIVE_UI=true` ; toute autre valeur la laisse fermée. Fermée, le navigateur ne la propose pas au modèle (`generateSandboxedUi`), le runtime ne l'annonce pas (`openGenerativeUIEnabled` absent de `/api/copilotkit/info`), et aucune n'est dessinée, celles qu'une conversation garde d'avant comprises. **Ouverte, le navigateur de chaque personne demande ce que le modèle a écrit**, à l'adresse qu'il a choisie, chaîne de requête comprise : la page (HTML, CSS et JavaScript du modèle) tourne dans un cadre du SDK de CopilotKit (`sandbox="allow-scripts"`, sans la session ni l'origine de l'application), qui charge une bibliothèque d'un CDN public (la consigne de dessin du modèle le lui propose), une image (`src`, `srcset`, `<picture>`, image SVG), une feuille de style et ses `@import`, une police, un fond, un cadre, un objet, un préchargement et une prélecture, un `fetch`, un `XMLHttpRequest`, un `sendBeacon`, et navigue où le modèle l'envoie (`location`, `<meta http-equiv="refresh">`). Le modèle peut écrire ces adresses sous l'influence d'un texte tiers (courriel, document, page lue), et y mettre un morceau de la conversation. **Pourquoi un interrupteur plutôt qu'un filtre** : une politique de sécurité du contenu posée dans le cadre arrête ses ressources, mais pas la navigation du cadre lui-même, que seule la politique de la page de l'application règle (`frame-src`), et l'application n'en impose aucune ; le SDK n'offre pas non plus de point d'accroche pour la poser à chaque rendu (l'aperçu pendant l'écriture a son propre cadre). Mesuré dans un vrai Chromium par `app/tests/images-exterieures-navigateur.test.tsx` : ouverte, chacune de ces requêtes part, et sous une politique stricte posée dans le cadre, les deux navigations partent encore ; avec les seules interfaces A2UI ouvertes, aucune interface en HTML n'est dessinée et aucune requête ne part. |
| Composants du Banc d'essai (`custom_*`) dans les conversations, dont le code charge ce que les arguments du modèle nomment | **Fermés par défaut** (#1041). `server/src/sovereign-defaults.ts` écrit `OPENBOT_SANDBOXED_COMPONENTS=false` quand la variable est absente ou vide. Ouverts seulement par `OPENBOT_SANDBOXED_COMPONENTS=true` ; toute autre valeur les laisse fermés, et les interrupteurs des interfaces générées ne les ouvrent pas. Fermés, `/api/sandboxed/published` ne rend aucun composant (`server/src/components/sandboxed-routes.ts`), et le navigateur, qui lit la capacité sur `/api/capabilities`, ne demande pas la liste, ne propose aucun composant au modèle et n'en dessine aucun, ceux qu'une conversation garde d'avant compris (`app/src/lib/copilot/sandboxed-tools.tsx`). **Ouverts, le modèle choisit où le navigateur de chaque personne envoie une requête, si le code d'un composant le lui permet.** Ce code (HTML, CSS et JavaScript) est écrit par un administrateur dans **Administration → Banc d'essai**, puis publié ; il tourne dans le même cadre du SDK de CopilotKit que l'interface en HTML (`sandbox="allow-scripts"`, sans la session ni l'origine de l'application), qui charge tout ce qu'il demande. Il reçoit, par `window.__args`, les arguments que le modèle écrit à chaque appel. Un code qui met un de ces arguments dans une adresse (une image, un `fetch`, un lien, `location`) fait partir la requête vers l'hôte que le modèle a nommé, chaîne de requête comprise ; un code qui l'insère comme HTML (`innerHTML`) lui laisse écrire tout le contenu du cadre, et donc tout ce qu'il charge. Le modèle peut écrire ces arguments sous l'influence d'un texte tiers (courriel, document, page lue) et y mettre un morceau de la conversation. L'exploitant qui les ouvre accepte ce flux pour les composants publiés : avant d'ouvrir, relire leur code, et le relire à chaque publication. Le **Banc d'essai** reste ouvert à l'administration dans les deux cas : son **Aperçu**, comme celui de **Composants d'interface**, tourne dans le même cadre sur le code et les arguments d'exemple de l'administrateur, sans rien d'écrit par le modèle. Vérifié par `server/tests/sandboxed-routes.test.ts`, `server/tests/config.test.ts`, `server/tests/sovereign-defaults.test.ts`, `server/tests/health.test.ts`, `app/tests/sandboxed-tools-fermes.test.tsx`, et dans un vrai Chromium par `app/tests/images-exterieures-navigateur.test.tsx` : ouverts, un composant qui met ses arguments dans une image, un `fetch` et la navigation de son cadre fait partir les trois requêtes vers l'hôte du modèle ; fermés, rien n'est demandé, rien n'est dessiné, aucune requête ne part. |
| Catalogue des capacités de modèles (models.dev) | **Fermé par défaut.** `server/src/sovereign-defaults.ts` écrit `OPENBOT_MODEL_CAPABILITIES_URL=off` quand la variable est absente ou vide. Ouvert seulement si l'exploitant y nomme une adresse (miroir interne, ou models.dev). |
| Recherche web par SearXNG | **Fermée par défaut.** Ouverte par `SEARXNG_URL`, l'adresse interne du SearXNG que le déploiement héberge. Le serveur n'appelle que cette adresse, suivie de `/search` : ni l'adresse enregistrée en base, ni une redirection. Ce qui part : la requête, et au choix une langue et une période, dans le corps d'un `POST` ; aucune donnée sur la personne ni sur le collègue IA. La syntaxe de SearXNG dans la requête (`!moteur`, `!!bang`, `:langue`) est désarmée : les moteurs restent ceux que l'exploitant garde dans son `settings.yml` (`keep_only`), et SearXNG leur transmet la requête. Elle part sans aucun caractère qu'un écran n'affiche pas : caractères de format, liants, sélecteurs de variante et autres ignorables par défaut d'Unicode compris (#381) ; une suite d'entre eux y porterait sinon, chez SearXNG et ses moteurs, un message que la personne ne voit pas dans la conversation. Au plus 60 recherches par minute et par processus serveur (à plusieurs réplicas, une limite commune devant SearXNG). Une adresse mal écrite, ou celle des métadonnées du cloud, refuse le démarrage. Les résultats arrivent au collègue IA comme contenu non fiable, nettoyés par la règle de tout ce que le modèle lit (voir [Les PDF joints](#les-pdf-joints), « Caractères invisibles »), et leurs adresses sans boucle locale, adresse privée, nom à un seul mot ni métadonnées du cloud (un nom interne à plusieurs mots ne se reconnaît pas) ; il lit les pages retenues avec son navigateur. Voir [Recherche sur le web public](../web-research.md). |
| Barre d'adresse de l'écran Navigateur | Des mots qui ne sont pas une adresse deviennent une recherche dans le navigateur de la personne : sur le SearXNG du déploiement quand `SEARXNG_URL` est posée, sinon sur **Qwant** (France), jamais sur Google. Ce navigateur, sur un poste du cloud, ne sort que vers l'internet public et les adresses d'Escouade ; le nom de SearXNG, et les noms en dessous, sur son port seulement, s'y ajoutent quand elle est posée. La requête est alors dans l'adresse de la page de résultats : le journal d'accès de SearXNG doit être coupé. La barre du navigateur d'un collègue IA cherche toujours sur Qwant : SearXNG n'est servi qu'à la barre de la personne. Cette recherche passe par la politique réseau de son poste : sous la politique par défaut, une liste vide (#176), elle est refusée tant que `qwant.com` n'est pas admis ; elle ne part chez Qwant que sous « tout autoriser », si un administrateur la choisit, ou si un administrateur a ajouté `qwant.com` à la liste. SearXNG est refusé à un collègue IA sous toute politique réseau, par deux contrôles : sa navigation (adresse tapée ou lien suivi) refuse le nom de `SEARXNG_URL`, les noms en dessous et les noms internes qui commencent par le même mot (`searxng.<espace>.svc.cluster.local`), sans DNS ; le filtre réseau de son ordinateur refuse les mêmes noms et toute connexion dont une adresse résolue est celle de SearXNG, résolue par le poste à chaque connexion (`searxng.<espace>`, `*.nip.io`, *DNS rebinding* compris), même sous une règle de plage qui la contient ou sous `AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS` (#112). Ce filtre voit tout ce qui sort du navigateur (redirection, image, script, formulaire, bouton, saisie compris) et les commandes du terminal qui passent par son proxy. Sa navigation refuse aussi un nom du réseau interne écrit tel quel (un seul mot comme `searxng`, `.local`, `.svc`, `.internal`, `.lan`, `.home.arpa`, `.localdomain`) sauf si une règle de domaine de sa politique le couvre. Derrière un proxy amont, qui se connecte après sa propre résolution, la configuration de ce proxy doit refuser aux postes les adresses privées et celle de SearXNG, sous `EGRESS_PROXY_DEFAULT` comme sous `EGRESS_PROXY_<ID_DU_COLLÈGUE_IA>` : une commande du terminal, sans identité, et un collègue IA sans variable propre sortent par `EGRESS_PROXY_DEFAULT`, comme le navigateur de la personne, dont la barre n'ouvre alors plus SearXNG par ce proxy ; le Recorder n'y joint plus une Escouade à une adresse privée. Laisser ces adresses ouvertes au proxy les laisse joignables par lui à un collègue IA (voir [Recherche sur le web public](../web-research.md)). Reste ouverte une connexion directe du terminal (`curl --noproxy '*'`, socket brute), que le filtre ne voit pas : elle demande d'isoler l'ordinateur des collègues IA du réseau de SearXNG ou de leur retirer le terminal (`deny: intent == "run_command"`). Dans l'image tout-en-un, où l'ordinateur tourne dans le conteneur du serveur, sur le réseau de SearXNG, la voie retenue est le retrait du terminal, à poser avant `SEARXNG_URL` ; la configuration de déploiement de l'exploitant, hors de ce dépôt, le pose déjà. Voir [Recherche sur le web public](../web-research.md). |
| Recherche web par Parallel, Exa ou Firecrawl | **Fermée par défaut.** Ces entrées du catalogue ne sont offertes (écran, ajout, édition personnelle au premier démarrage) que si l'exploitant les nomme dans `OPENBOT_WEB_RESEARCH_VENDORS`. Un connecteur de ces fournisseurs déjà présent dans la base (ajouté avant cette règle, ou par une édition personnelle) reste affiché, mais ses appels et la relecture de ses outils sont refusés tant que son fournisseur n'est pas nommé. Voir [Recherche sur le web public](../web-research.md). |
| Données ouvertes de l'État par le serveur MCP de data.gouv.fr | **Retirée** (#879, spec 29 question 8). L'entrée `datagouv-mcp` n'est plus au catalogue : ni offerte, ni ajoutable, quelle que soit `OPENBOT_PUBLIC_SOURCES`. Les mêmes données passent par l'application « Données ouvertes » (ligne suivante). Sur une instance qui l'avait ajoutée, sa ligne reste dans la base et dans l'écran des applications, mais n'appelle plus rien : un appel de ses outils et la relecture de ses outils sont refusés avant tout envoi, et rien ne part vers `mcp.data.gouv.fr` ; l'administrateur la retire, avec ses outils et leurs accords. Vérifié par `server/tests/donnees-ouvertes-serveur-mcp.test.ts` et `server/tests/donnees-ouvertes-serveur-mcp.integration.test.ts`. |
| Données ouvertes de l'État, par l'application | **Fermée par défaut** (#874, spec 29 §1). L'application intégrée « Données ouvertes » (entrée `donnees-ouvertes` du catalogue) n'est offerte que si l'exploitant nomme `donnees-ouvertes` dans `OPENBOT_PUBLIC_SOURCES` (l'entrée du serveur MCP de data.gouv.fr, qui avait le même interrupteur, est retirée par #879) ; le profil souverain l'ouvre. Un connecteur déjà présent dans la base est refusé à l'appel tant que la source n'est pas nommée. Ouverte, et ajoutée par un administrateur, elle appelle depuis le serveur trois hôtes écrits dans le code, `https://www.data.gouv.fr` (le catalogue), `https://tabular-api.data.gouv.fr` (l'API tabulaire) et `https://static.data.gouv.fr` (les fichiers que data.gouv.fr héberge, lus par `read_file`, #877), opérés par la DINUM, et, par deux de ses outils seulement, l'hôte d'une API ouverte de l'État (ligne suivante, #876) : chaque adresse du catalogue et de l'API tabulaire est composée par l'application à partir d'identifiants vérifiés (un jeu : 24 caractères hexadécimaux ou un slug ; un fichier : un UUID ; une colonne : sans `__`, virgule ni guillemet), jamais lue dans le message du modèle. L'adresse d'un fichier hébergé, elle, vient de sa fiche : elle n'est prise que sur l'hôte des fichiers, en https, sans identifiants, sous `/resources/`, sans sa requête ni son fragment ; un lien vers un autre site n'est jamais appelé. Une redirection n'est pas suivie. Avec `DONNEES_OUVERTES_ENVIRONNEMENT=demo`, ce sont les hôtes d'essai de la même équipe, `https://demo.data.gouv.fr`, `https://tabular-api.preprod.data.gouv.fr` et `https://demo-static.data.gouv.fr`. **Ce qui part** : des GET sans corps, sans cookie, sans clé, avec les mots de recherche, les filtres et les identifiants de jeux, de fichiers et d'organisations, dans l'adresse ; rien qui désigne la personne, le collègue IA ou la conversation, mais les mots, écrits par le collègue IA, peuvent reprendre un nom de la conversation. data.gouv.fr les reçoit comme ceux de n'importe quel visiteur de son API publique, avec l'adresse IP du serveur. **Bornes** : 15 s et 2 Mo par requête (un fichier de plus de 2 Mo n'est pas lu ; une archive ZIP n'est jamais décompressée, seuls ses noms sont rendus ; un PDF ou un document est lu par le lecteur isolé des pièces jointes) ; 10 requêtes par seconde par processus serveur, dont 2 pour les calculs ; un refus pour débit (429) n'est pas réessayé. Ce qui revient (fiches, cellules) est écrit par des producteurs, parfois par n'importe quel compte : il est marqué comme contenu extérieur et coupé à 20 000 caractères. Le registre garde l'outil, les jeux, le fichier et le nombre de lignes rendues, jamais les mots de recherche, les filtres ni le contenu. Vérifié par `server/tests/donnees-ouvertes.test.ts`. |
| Les API ouvertes de l'État, par l'application « Données ouvertes » | **Fermée par défaut**, avec l'application (#876, spec 29 §5) : le même interrupteur, `OPENBOT_PUBLIC_SOURCES=donnees-ouvertes`, puis un administrateur qui accorde `call_open_api` ou `get_api_doc`. **Vers qui** : l'hôte d'une API du catalogue des API de data.gouv.fr, celui de son producteur ou de l'hébergeur qu'il a choisi (`*.opendatasoft.com`, par exemple), à l'adresse que donne la fiche de l'API (`base_api_url`, et `machine_documentation_url` pour la documentation), relue dans le catalogue à chaque appel. Ce n'est pas une liste écrite dans le code : seulement une API ouverte sans clé (`access_type: open`), dont le producteur est badgé « service public » ou « collectivité territoriale » sur data.gouv.fr (question 4 de la spec 29, arbitrée le 14 décembre 2026 par la session de pilotage et confirmée par Félix le 15 : décision D15 de `docs/decisions.md`) ; une API sur habilitation, à clé (hors Sirene de l'INSEE et Météo-France, ligne suivante), d'un autre producteur, retirée ou archivée n'est pas appelée. **Comment** : https seulement, un nom de domaine sans port, sans identifiants, sans requête dans l'adresse de la fiche, et les règles d'une adresse de serveur MCP saisie en plus (`customUrlRefusal`) ; le nom est résolu au moment de l'appel, et une seule adresse rendue hors de l'internet public (réseau privé, bouclage, lien local dont les métadonnées du cloud, NAT64 ou IPv4 dans IPv6 qui en porte une) fait tout refuser ; la connexion se fait à l'adresse vérifiée, le nom ne servant qu'à l'en-tête `Host` et à la vérification du certificat, sans réutiliser une connexion ; le chemin que donne le modèle reste sous celui de l'API (sans `..`, ni `;`, ni point, barre, point-virgule ou `%` encodés, vérifié encore sur l'adresse composée) ; aucune redirection n'est suivie. **Ce qui part** : un GET sans corps, sans cookie, sans clé ni en-tête du modèle, avec le chemin et les paramètres de requête que le collègue IA écrit (un numéro SIREN, une commune, une adresse à géocoder), et l'adresse IP du serveur ; rien qui désigne la personne, le collègue IA ou la conversation. **Bornes** : 15 s et 2 Mo par réponse, la limite publiée de l'API quand sa fiche la dit (« 7 appels / seconde »), et 10 appels par seconde au plus vers un même hôte, par processus ; un 429 n'est pas réessayé ; une réponse qui n'est pas un texte (JSON, XML, CSV) n'est pas lue. Ce qui revient est marqué comme contenu extérieur et coupé à 20 000 caractères. Le registre garde l'API appelée, jamais le chemin ni les paramètres ; une réponse d'API qui refuse la demande (un 404) est rendue comme une réponse, pour que son texte n'aille pas au registre. **Risque qui reste** : la fiche d'une API est écrite par un membre de l'organisation qui la publie ; un compte d'une organisation badgée pourrait y déclarer une API vers un hôte public qu'il tient, et un texte piégé lu par le collègue IA pourrait lui faire appeler cette API avec des paramètres tirés de la conversation. Les gardes ci-dessus tiennent l'hôte sur l'internet public, pas sa bonne foi ; le registre garde l'API appelée, ce qui permet de retrouver ces appels, et l'administrateur peut ne pas accorder `call_open_api`. Vérifié par `server/tests/donnees-ouvertes-api.test.ts` et le banc `server/scripts/mutants-donnees-ouvertes.ts`. |
| Les API de l'État à clé gratuite, par l'application « Données ouvertes » (Sirene de l'INSEE, Météo-France) | **Fermées par défaut**, chacune par sa variable (#878, spec 29 question 7) : en plus de l'interrupteur et de l'accord de `call_open_api` (ligne précédente), l'exploitant pose `DONNEES_OUVERTES_CLE_SIRENE` ou `DONNEES_OUVERTES_CLE_METEO_FRANCE` dans le coffre de l'instance. Absente ou vide : l'API reste fermée. **Vers qui** : `https://api.insee.fr` sous `/api-sirene/`, `https://public-api.meteofrance.fr` sous `/public/`, et, pour lire l'adresse d'une API de Météo-France que sa fiche ne donne pas, sa description OpenAPI sur `https://portail-api.meteofrance.fr`, à une adresse de forme fixe, sans la clé. Ces hôtes sont écrits dans le code ; la fiche du catalogue dit quelle API appeler, pas où envoyer la clé. **Comment** : toutes les gardes de la ligne précédente (nom résolu, adresse publique vérifiée, connexion à cette adresse, chemin borné, aucune redirection suivie). La clé part dans l'en-tête que l'API documente (`X-INSEE-Api-Key-Integration`, `apikey`), jamais dans l'adresse ; seulement vers l'origine et sous le chemin écrits pour elle, vérifiés sur l'adresse composée ; jamais vers une API ouverte, une documentation, ni une adresse qu'une fiche donnerait ailleurs. **Ce qui part** : la clé de l'exploitant, qui identifie son compte chez l'INSEE ou Météo-France, plus ce que dit la ligne précédente ; rien qui désigne la personne. **Ce qui ne sort pas** : la clé ne revient ni dans la réponse (même écrite par l'API en échappements JSON, `\u0063…` ou `\/`, masquée comme en clair, #1753), ni dans une phrase de refus, ni dans le registre, ni dans le journal du serveur ; un refus de la clé (401, 403) nomme la variable, jamais sa valeur. **Risque qui reste** : la clé est un secret de l'instance ; qui lit l'environnement du serveur la lit. L'INSEE et Météo-France voient les appels de l'instance sous le compte de l'exploitant. Vérifié par `server/tests/donnees-ouvertes-cles.test.ts` et le banc `server/scripts/mutants-donnees-ouvertes.ts`. |
| Légifrance (DILA), par PISTE | **Fermée par défaut** (#1785, spec 25 §1). L'application intégrée « Légifrance » (entrée `legifrance` du catalogue) n'est offerte que si l'exploitant pose `PISTE_CLIENT_ID` et `PISTE_CLIENT_SECRET`, l'identifiant et le secret de son application PISTE, **et** nomme `legifrance` dans `OPENBOT_PUBLIC_SOURCES`. Une valeur vide compte comme absente. Un connecteur déjà en base est refusé à l'appel, sans requête, avec le nom de ce qui manque. **Vers qui** : quatre adresses écrites dans le code, deux à la fois. En production, `https://oauth.piste.gouv.fr/api/oauth/token` (le jeton) et `https://api.piste.gouv.fr/dila/legifrance/lf-engine-app` (l'API) ; avec `PISTE_ENVIRONMENT=sandbox`, `https://sandbox-oauth.piste.gouv.fr/api/oauth/token` et `https://sandbox-api.piste.gouv.fr/dila/legifrance/lf-engine-app`. Toute autre valeur de cette variable arrête le démarrage. L'adresse de la ligne en base n'est jamais lue, et aucune redirection n'est suivie. **Deux destinataires** : l'AIFE, qui gère la passerelle PISTE et reçoit les requêtes en clair, puis la DILA. **Ce qui part**, en POST. Pour le jeton : l'identifiant et le secret, gardés en mémoire du serveur avec le jeton, jamais en base, à l'écran ni au registre. Pour `get_article` et `check_references` : un identifiant de Légifrance (huit lettres, dont `TEXT` ou `ARTI`, et douze chiffres), un numéro d'article (30 caractères au plus, d'un motif fermé : chiffres, ordinaux latins, trois majuscules au plus de suite ; un nom ou une adresse n'y entrent pas, sauf un ou deux mots de trois majuscules au plus, mais une suite de chiffres et de tirets y entre, quoi qu'elle désigne) ou de texte, une nature d'une liste fermée, le titre d'un code pris dans la liste que rend Légifrance, une date. Une valeur hors de sa forme refuse l'appel sans requête, et n'est pas gardée au registre. Pour `search_texts` : 200 caractères de mots, sans caractère invisible, et des filtres de fonds et de dates ; au Journal officiel, un filtre de nature écarte les annonces, délégations, citations et autres mesures nominatives publiées sous une nature à elles, mais pas un arrêté, un décret ou une décision nominatifs, qui gardent la nature des autres. Ces mots, écrits par le collègue IA, peuvent reprendre ceux de la conversation, et sont fermés pendant la consultation d'un collègue. Jamais `searchedString`, le champ facultatif de l'API qui porterait la demande de la personne ; rien qui désigne la personne, le collègue IA ou la conversation. **Bornes** : 12 s et 8 Mo par requête, 50 s par appel, 60 requêtes par minute et par processus serveur, jeton compris, réservées avant la première requête ; un refus du plafond ou d'un quota de PISTE (429) n'est jamais relancé. Ce qui revient est marqué comme contenu extérieur et coupé à 20 000 caractères ; le corps d'une erreur de PISTE n'est jamais recopié. Le registre garde l'outil et les références lues ou vérifiées, le nombre de résultats d'une recherche, ou le code du refus ; jamais les mots d'une recherche ni le texte rendu. Sur une instance à services, l'application se classe comme toute source à clé de l'instance : fermée tant qu'elle n'est pas « Commune à tous les services » ou rattachée à un service. **Reste à vérifier** au bac d'essai : la forme des réponses et ces adresses, relevées sur la documentation publique et des réponses enregistrées par des tiers. Vérifié par `server/tests/legifrance.test.ts`, `server/tests/legifrance.integration.test.ts` et le banc `server/scripts/mutants-legifrance.ts`. |
| Décisions de justice (Judilibre), par un serveur MCP à part (`docker/judilibre/`) | **Fermé par défaut** (#884). Rien ne part tant que l'exploitant n'a pas lancé ce service et nommé son hôte dans `MCP_ALLOWED_HOSTS`, et qu'un administrateur ne l'a pas ajouté par adresse, puis accordé ses outils. **Vers qui** : Escouade appelle ce service, avec une clé d'accès ; lui seul appelle PISTE, à deux adresses écrites dans son code. Au bac à sable, le défaut, `https://sandbox-oauth.piste.gouv.fr/api/oauth/token` (le jeton) et `https://sandbox-api.piste.gouv.fr/cassation/judilibre/v1.0` (l'API) ; avec `JUDILIBRE_ENVIRONNEMENT=production`, `https://oauth.piste.gouv.fr/api/oauth/token` et `https://api.piste.gouv.fr/cassation/judilibre/v1.0`. Toute autre adresse et toute redirection sont refusées. **Deux destinataires** : l'AIFE, qui gère la passerelle PISTE et reçoit les requêtes en clair, puis la Cour de cassation. **Ce qui part** : pour le jeton, l'identifiant et le secret de l'application PISTE, gardés dans le `.env` du service ; pour une recherche, les mots (500 caractères au plus) et les filtres, dans l'adresse d'un GET ; pour une lecture, l'identifiant de la décision ; pour `lister_valeurs`, le nom d'un filtre et une clé de juridiction. Rien ne désigne la personne, le collègue IA ni la conversation. Les mots sont écrits par le collègue IA et peuvent reprendre ceux de la conversation : la compétence `cite-a-court-decision` de Veille et de Documentation (#1788) lui dit de n'y mettre ni nom ni donnée du dossier, et c'est une consigne, pas un contrôle. |
| Appels aux modèles | **Seulement vers l'adresse écrite.** Vers **Albert** (DINUM) ou vers l'instance que vous désignez dans `OPENAI_BASE_URL` (`ANTHROPIC_BASE_URL` pour un paquet sur Anthropic). Aucune adresse n'est devinée : OpenAI ou Anthropic en direct demandent d'écrire leur adresse. Une clé posée par variable sans son adresse (`OPENAI_API_KEY` sans `OPENAI_BASE_URL`, `ANTHROPIC_API_KEY` sans `ANTHROPIC_BASE_URL`) **refuse le démarrage**, avec un message qui donne l'adresse à écrire. Une clé de genre « Modèle » enregistrée dans Administration → Identifiants sans l'adresse du fournisseur du paquet ne refuse pas le démarrage, pour que l'administrateur puisse encore ouvrir l'écran qui la retire : elle est ignorée, le démarrage l'avertit (journal `model-credential-without-address`), et chaque appel au modèle est refusé avec le même texte. L'écran refuse d'en enregistrer une nouvelle tant que l'adresse n'est pas écrite. La clé de Google, que Compose passe aux harnais (`GOOGLE_API_KEY` sans `GOOGLE_GENERATIVE_AI_BASE_URL`), refuse aussi le démarrage du serveur (#438). Sans clé ni adresse, le serveur démarre et aucun appel au modèle ne part. **Les harnais livrés suivent la même règle** (#438) : `agent-bot` et `agent-langgraph` refusent de démarrer sans l'adresse du fournisseur choisi (`OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL` ou `GOOGLE_GENERATIVE_AI_BASE_URL` selon `BOT_PROVIDER`), clé ou pas clé, avec un message qui nomme la variable ; sans elle, leur bibliothèque prenait l'adresse publique du fournisseur (`api.openai.com`, `api.anthropic.com`, `generativelanguage.googleapis.com`). Les exemples `examples/langgraph-bot`, `examples/mastra-bot` et `examples/pydantic-ai-bot` refusent aussi sans `OPENAI_BASE_URL`. Un harnais publié choisi dans Compose (service `agent-harness`) n'est pas construit depuis ce dépôt : sa règle est la sienne, mais il reçoit les mêmes variables, et le serveur refuse de démarrer sur une clé sans adresse. Ce refus ne le couvre que là où le serveur lit le même environnement (Compose avec le `.env` partagé) ; ailleurs (image tout-en-un, autre orchestrateur), c'est la règle du harnais publié qui décide. Vérifié par `tests/harnais-sans-adresse.test.ts` (clé seule : refus ; clé et adresse : le tour part vers l'adresse écrite, sur la boucle locale). Une adresse d'Anthropic ou de Google écrite sans `http://` ou `https://` et un hôte (`/v1beta`, ce que donne `${PASSERELLE}/v1beta` avec `PASSERELLE` vide), d'un autre protocole, ou avec une requête ou un fragment, refuse le démarrage du serveur comme d'`agent-langgraph`, clé ou pas clé (#486) : sans ce refus, une racine vide menait la bibliothèque de Google à `generativelanguage.googleapis.com`. Le même test le vérifie derrière un mandataire local qui note toute demande de sortie : aucune. Les conversations, les titres, le choix du destinataire, l'apprentissage, le résumé d'un appel vocal, la liste des modèles (`/models`, au démarrage puis toutes les six heures, avec la clé) et la vérification du modèle vont tous à cette adresse. Derrière Albert ou un autre point d'accès compatible, la vérification de la ligne du modèle de Paramètres > Configuration est cette même liste, relue aussi par « Vérifier à nouveau » (au plus une lecture toutes les dix secondes) et par une ouverture de la page quand la dernière réponse manque ou a plus de cinq minutes (#192). Vérifié dans le serveur complet par `server/tests/egress-copilotkit.integration.test.ts` (« aucune clé de modèle sans adresse »). Avec `MODELES_EN_UE=exige` (profil souverain), une adresse de modèle servie hors de l'Union européenne, de lieu inconnu, ou locale ou privée sans être déclarée dans `MODELES_HOTES_UE`, refuse le démarrage : voir [Le lieu de service des modèles](#le-lieu-de-service-des-modèles) (#589). |
| Fichiers désignés par une adresse dans un message | **Rien ne part** (#1008). Un message ne joint un fichier que par une pièce jointe du déploiement, lue dans sa base. Une partie qui désigne un fichier par une autre adresse, qu'un client peut écrire dans son propre message (une image, un son, une vidéo ou un document à source `url`, une source `data` qui porte une adresse, l'ancienne partie `binary` et son `url`), est remplacée avant le modèle par une note qui dit au collègue IA qu'un fichier manque, sans l'adresse (`server/src/channels/attachment-parts.ts`). Le serveur ne va pas la chercher, et ne la confie pas au fournisseur du modèle. Derrière, le téléchargeur de chaque collègue IA intégré refuse toute adresse (`aucunTelechargement`, posé dans `server/src/copilot.ts`) : un tour qui en porterait une encore échoue sans rien envoyer. Avant #1008, le téléchargeur par défaut de CopilotKit allait chercher une adresse publique (six formes sur dix, requête DNS comprise), et une image partait au fournisseur avec son adresse, interne comprise (`127.0.0.1`, `169.254.169.254`) : un modèle hébergé dans le réseau du déploiement serait allé la chercher. Les parties `image_url` et `file` du format d'OpenAI sont refusées à l'entrée (400). Vérifié dans le serveur complet par `server/tests/egress-fichiers-par-adresse.integration.test.ts` (aucune connexion hors de la boucle locale, aucune adresse au modèle, le tour répond), et par `server/tests/fichiers-par-adresse.test.ts` et `server/scripts/mutants-fichiers-par-adresse.ts`. Un collègue IA à une adresse externe reçoit la même note ; ce que son harnais ferait d'une adresse n'est pas vérifié ici. |
| Recherche dans les collections Albert | **Fermée tant qu'un administrateur n'a pas ajouté l'application ; aucune recherche tant qu'il n'a pas accordé de collection.** Même adresse (`OPENAI_BASE_URL`) et même clé (`OPENAI_API_KEY`, celle de `.env`) que les modèles, quel que soit le fournisseur écrit là : Escouade ne vérifie pas que c'est Albert. Rien ne part avant qu'un administrateur ajoute l'application (Administration → Applications). Dès cet ajout, avant tout accord, Escouade lit `GET /v1/me` et `GET /v1/collections`, et fait un outil par collection du compte de la clé ; il les relit à chaque relecture des outils. Une recherche ne part que pour un collègue IA à qui un administrateur a accordé cette collection, avec la question, le nombre de passages et l'identifiant de cette seule collection ; Escouade vérifie avant (`GET /v1/collections/{id}`) que la collection est celle du compte, puis lit chaque document cité (`GET /v1/documents/{id}`) : un passage dont le document n'est pas rangé dans cette collection, ou ne se lit pas, n'est pas rendu. **Sur une instance à plusieurs services**, la liste des outils du collègue IA contient les seules collections qui lui sont accordées et qui sont communes ou rattachées au service de la personne. Le nom et la description des autres collections restent hors de cette liste, y compris si la personne est administratrice. La même règle vaut pour une tâche programmée et la recherche vérifie de nouveau le droit. **Sur une instance sans services déclarés**, l'accord au collègue IA suffit pour toute personne qui peut l'utiliser. Le diagnostic d'une lecture des collections qui a échoué, qui peut reprendre le nom ou la description d'une collection, n'est rendu qu'à un administrateur ; une autre personne reçoit une phrase fixe qui dit la panne, avec ou sans services (#692). Aucune redirection suivie. Le registre garde la collection et les documents, jamais la question ni les passages. Voir [Brancher les collections Albert](administrateurs.md#brancher-les-collections-albert). |
| Rappel par sens des mémoires | **Ouvert avec les modèles, vers eux seuls** (#8). Quand `OPENAI_BASE_URL` et `OPENAI_API_KEY` sont écrites et valent quelque chose (https, ou http pour un hôte nommé dans `MCP_ALLOWED_HOSTS` ; jamais l'adresse des identifiants du cloud), **le texte de chaque mémoire** d'une personne part à `<OPENAI_BASE_URL>/embeddings`, avec la clé des modèles, pour en calculer le vecteur (embedding) : à l'écriture de la mémoire, à chaque changement de son texte, quand elle est rallumée sans vecteur, et par le rattrapage pour les mémoires d'avant cette version. Le texte d'une recherche dans la mémoire (`recall_personal_memory` avec `search`) part de même. Rien d'autre ne part : ni la personne, ni le collègue IA, ni l'identifiant de la mémoire ; un appel ne porte que des textes, le nom du modèle et le format voulu. Aucune autre adresse n'est appelée, aucune redirection suivie. C'est le destinataire des conversations, pas un destinataire nouveau, mais le flux est plus large que celui des conversations : le rattrapage envoie le texte de **toute** mémoire allumée et non oubliée, y compris celles qu'aucun collègue IA ne peut plus rappeler (d'un service que la personne a quitté, #629 ; dont la preuve Grist est perdue ; issues d'une application que le collègue ne détient plus ; au-delà des 40 plus récentes qui entrent dans le contexte d'un tour). Une mémoire éteinte ne part pas ; une mémoire oubliée perd son vecteur avec son texte, et n'en reçoit plus. Le vecteur reste dans la base (`personal_memories.embedding`), à côté du nom du modèle qui l'a calculé, et n'est rendu ni à l'écran ni au modèle. `MEMOIRE_RAPPEL_PAR_SENS=coupe` arrête tout appel, et la mémoire se rappelle par mots, comme avant ; toute autre valeur que `actif` ou `coupe` refuse le démarrage. Le modèle : `MEMOIRE_MODELE_EMBEDDINGS`, par défaut `openweight-embeddings` (bge-m3, servi par Albert). Fournisseur absent ou en panne : le rappel par mots seul, et une ligne `memoire-rappel-par-sens` au journal, avec le statut et la cause. Une panne du calcul des vecteurs (écriture, rattrapage) le suspend une minute, puis deux fois plus à chaque panne de suite, une heure au plus ; elle ne coupe pas les recherches, qui ont leur propre pause, d'une minute, ouverte seulement par une erreur qui vaut pour tout appel (réseau, délai, 401, 403, 429). Vérifié par `server/tests/memoire-rappel-par-sens.test.ts` (adresse, clé, contenu de l'appel, refus sans configuration, redirection non suivie) et `server/tests/memoire-rappel-par-sens.integration.test.ts` (isolation, repli, rattrapage). Voir [Le rappel par sens des mémoires](administrateurs.md#le-rappel-par-sens-des-mémoires). |
| Titres de conversation, choix du destinataire | Un appel au **modèle configuré** par conversation pour son titre, et un pour choisir le collègue IA d'un message non adressé (`ROUTER_MODEL`, ou le modèle des collègues IA derrière `OPENAI_BASE_URL`). Même endpoint, même clé que les conversations. |
| Apprentissage d'Escouade (compétences proposées à chacun) | **Fermé par défaut, pour chaque personne.** Une personne qui l'active envoie le texte de ses conversations privées terminées au **modèle configuré**, même endpoint et même clé que les conversations, et à aucune autre adresse. `APPRENTISSAGE=coupe` le ferme pour toute l'instance. Vérifié dans le serveur complet par `server/tests/egress-apprentissage.integration.test.ts`. Voir [L'apprentissage automatique](#lapprentissage-automatique). |
| Dictée par le serveur | Vers l'endpoint écrit dans `TRANSCRIPTION_BASE_URL` (Albert dans le profil souverain), seulement avec les quatre variables `TRANSCRIPTION_*`. Posées, elles l'emportent sur la dictée du navigateur. **Ce qui part** (#1064) : l'enregistrement de la personne (10 Mio au plus, refusés au-delà par le serveur ; l'onglet l'arrête de lui-même à deux minutes) et le nom du modèle, avec la clé de la dictée ; ni la langue, ni le nom de la personne, ni la conversation. Le serveur garde l'enregistrement en mémoire le temps de l'appel, ne l'écrit nulle part et ne suit aucune redirection. Une panne affiche une erreur et **Réessayer**, vers la même adresse : ni le navigateur ni une autre adresse ne prennent le relais, et la clé des modèles n'ouvre pas la dictée. Chez le fournisseur, la conservation de l'audio suit son contrat. Albert sert aujourd'hui Whisper (`whisper-large-v3`), pas Voxtral. Mistral sert Voxtral ; son adresse européenne, que Mistral dit servie dans l'UE et l'AELE, passe `MODELES_EN_UE=exige`, et un essai du 4 décembre 2026 y a transcrit juste avec `voxtral-mini-transcribe-3` et l'adaptateur du produit. Le trajet étape par étape, ce qui manque pour Voxtral et les tests qui le vérifient : [Régler la dictée](administrateurs.md#le-trajet-de-laudio). |
| OCR des PDF scannés | **Fermé par défaut.** Aucune des quatre variables `OCR_*` : aucun appel, et un PDF scanné est refusé. Posées, un PDF joint de 300 pages au plus, dont la lecture sur place a lu **chaque** page sans y trouver de texte, part **entier** vers `OCR_BASE_URL` suivie de `/ocr` (`https://api.eu.mistral.ai/v1/ocr` dans l'exemple), avec la clé dédiée `OCR_API_KEY`. Jamais pour un PDF qui a du texte, ni pour un PDF de plus de 300 pages, ni pour une pièce jointe de courriel ou un fichier de OneDrive et SharePoint. Un refus 401 ou 403 du service arrête l'OCR jusqu'au redémarrage ; seul le retrait des variables l'arrête avant tout envoi. Détail, et ce que Mistral ne documente pas : [Les PDF joints](#les-pdf-joints). |
| Dictée du navigateur (Web Speech API) | **Fermée par défaut.** Sans `TRANSCRIPTION_*`, le composeur peut dicter avec la reconnaissance vocale du navigateur ; sans précaution, Chrome envoie alors la voix au service de reconnaissance de son éditeur. `server/src/sovereign-defaults.ts` écrit `OPENBOT_BROWSER_DICTATION=false` quand la variable est absente ou vide : le serveur l'annonce au navigateur (`browserDictation` sur `/api/capabilities`), et le composeur n'affiche aucun micro, ni dans un navigateur ni dans la fenêtre OpenBot Desktop. Un serveur qui ne l'annonce pas, ou qu'on n'a pas pu lire, vaut coupé. Seules `true` et `false` sont admises ; toute autre valeur refuse le démarrage. Ouverte par `OPENBOT_BROWSER_DICTATION=true`, la reconnaissance ne se fait que sur l'appareil : chaque reconnaissance pose `processLocally`, et le micro n'apparaît que dans un navigateur qui sait garder la parole sur l'appareil pour la langue de la personne. Escouade le demande au navigateur, pas à son nom ; aujourd'hui, cela revient à Chrome de bureau 139 ou plus sous Windows, macOS et Linux, et à Firefox de bureau 160 ou plus, d'après les notes de version de Firefox (ni Safari, ni Edge, dont le modèle local est encore en préversion derrière un drapeau). Une langue absente de l'appareil fait échouer la dictée au lieu de l'envoyer ailleurs. Ce qui sort alors : au premier clic, le navigateur télécharge auprès de son éditeur le modèle de la langue (pour Chrome, environ 60 Mo par langue, d'après l'éditeur de la spécification sur le fil « Intent to Ship » de Chrome). La garantie « sur l'appareil » est celle que la spécification impose au navigateur ; le déploiement ne peut pas l'observer. Vérifié par `app/tests/dictee-navigateur.test.tsx`, `server/tests/sovereign-defaults.test.ts` et les mutants de `server/scripts/mutants-dictee-navigateur.ts`. **Hors de ce réglage** : la narration des enregistrements (écran Navigateur, extension Recorder) utilise la même reconnaissance du navigateur, toujours sur l'appareil seulement (`processLocally`). Au clic qui l'allume, elle fait aussi télécharger le modèle de la langue auprès de l'éditeur du navigateur. `OPENBOT_BROWSER_DICTATION` ne la coupe pas. |
| Identité | Vers **ProConnect** (DINUM) dans le profil souverain (`PROCONNECT_*`). Les autres fournisseurs ne sortent que si leurs variables sont posées : Microsoft Entra (`MICROSOFT_OAUTH_*`) vers `login.microsoftonline.com`, et `graph.microsoft.com` pour la photo de profil à chaque connexion (bibliothèque better-auth) ; Google (`GOOGLE_OAUTH_*`) ; Okta (`OKTA_OAUTH_*`) ; GitHub (`GITHUB_APP_*`, liaison d'un compte). |
| Voix en direct | **Fermée, sans variable qui la rouvre seule.** `OPENBOT_UPSTREAM_FEATURES` la rouvre (clé `voice`), sans prise en charge : sans elle, le démarrage retire toutes les `VOICE_*` et les nomme dans un avertissement (#206). Rouverte, `VOICE_PROVIDER=openai-realtime` exige l'adresse écrite dans `VOICE_BASE_URL` (le serveur refuse de démarrer sans elle ; `OPENAI_BASE_URL` ne sert pas de repli). `VOICE_PROVIDER=xai-realtime` nomme xAI (`api.x.ai`) : le serveur y demande un secret éphémère avec la clé `VOICE_API_KEY`, puis le navigateur s'y connecte lui-même avec ce secret. |
| Conversations et mémoire des collègues IA | **Dans la base PostgreSQL du déploiement uniquement** (`THREAD_STORE=postgres`, seul mode ; `THREAD_STORE=intelligence` fait refuser le démarrage). Pour le rappel par sens, le texte des mémoires part aussi au fournisseur des modèles, qui en calcule le vecteur et ne le garde pas chez Escouade : voir la ligne « Rappel par sens des mémoires ». Le mode CopilotKit Intelligence est **retiré du code** : aucun client, aucune clé, aucune adresse CopilotKit n'est lue, même si un ancien `.env` en contient. Un test démarre le serveur complet, avec ses réglages par défaut puis avec ces anciennes variables pointées vers CopilotKit, et vérifie qu'aucune connexion ne sort de la boucle locale (`server/tests/egress-copilotkit.integration.test.ts`). |
| Learning (CopilotKit), retiré | **Retiré du code**, avec la vérification de licence. La bannière d'aide de l'éditeur est retirée, avec son champ de `/api/capabilities` et la préférence qui la fermait (#106) ; `OPENBOT_SELF_HOST_BANNER` ne la fait pas revenir (vérifié par `server/tests/health.test.ts`). Les entrées qui menaient à un enregistrement envoyé à Learning sont masquées, l'extension Recorder refuse d'enregistrer et ne demande plus de passe de capture, et ses tables quittent la base (migration `0093_retrait_intelligence`, #32). |
| Polices et icônes de l'interface | **Servies par le déploiement** (DM Sans, icône de l'application installable) : aucun appel à Google Fonts ni à un CDN. L'inspecteur de CopilotKit, qui importait ses polices de Google Fonts, n'est pas livré : un alias le remplace par un module qui refuse de se charger. Le build échoue si une adresse `fonts.googleapis.com` ou `fonts.gstatic.com` entre dans un fichier texte livré : le garde lit le bundle, puis tout le dossier de sortie, dont ce que Vite copie tel quel de `app/public/` (`app/vite.config.ts`, vérifié par `app/tests/font-cdn.test.ts`, qui fait échouer un vrai build sur une adresse posée dans `public/`). |
| Images dans le texte qu'affiche l'interface | **Aucune image ne se charge depuis le Markdown** (#387). Une image écrite en Markdown (`![x](adresse)`, par référence comprise) ou en HTML (`<img>`, `<picture>`) s'affiche en texte : « Image non affichée », son texte de remplacement et son adresse, sans lien. Cela vaut pour le résultat d'un outil (l'étape d'un groupe, la ligne seule du transcript), la réponse d'un collègue IA, une conversation de groupe, une carte de la galerie, le texte d'une interface générée, le compte rendu d'une responsabilité, et sur la page `/bot` la réponse et le raisonnement : les neuf endroits où l'interface lit du Markdown d'un collègue IA ou d'un outil (`markdownRehypePlugins`, `app/src/lib/markdown.tsx`). La page `/bot` est le chat du SDK de CopilotKit : sa réponse et son raisonnement y étaient dessinés par le rendu du SDK, qui admet toute adresse d'image, charge celles d'un raisonnement même replié, et dessine un diagramme Mermaid dont les images partaient après tout greffon. Ils passent désormais par le rendu de l'application, celui d'une conversation (`app/src/components/channels/bot-chat-view.tsx`) : un bloc `mermaid` s'y lit en code et une formule en texte, sans Mermaid ni KaTeX. Avant, le navigateur de la personne demandait l'adresse dès l'affichage, même sur une ligne de résultat fermée, avec ce qu'elle porte (un morceau de la conversation dans la requête, par exemple) : vers n'importe quel hôte, ou vers l'application elle-même, avec les cookies de la personne. Le texte d'un tiers (courriel, document, page) peut écrire une telle image, et le modèle aussi, sous son influence. Aucune image n'est gardée, celles de l'application comprises : rien n'en écrit en Markdown. Les pièces jointes, les captures de l'ordinateur des collègues IA et les têtes ont leurs propres composants, que cette règle ne touche pas : une pièce jointe envoyée et une image du composeur se chargent dans le même test. Vérifié dans un vrai Chromium par `app/tests/images-exterieures-navigateur.test.tsx` (job « navigateur réel » de la CI) : aucune requête, diagramme Mermaid et raisonnement replié de `/bot` compris, et le même montage en fait partir une par image avec les réglages de Streamdown. Vérifié aussi par `app/tests/images-markdown.test.tsx`, qui contrôle en plus que chaque rendu Markdown écrit dans `app/src` reçoit ces réglages, et chaque chat du SDK les rendus d'Escouade. Ce contrôle ne voit pas un rendu que le SDK ferait lui-même ailleurs. Les composants médias d'une interface générée s'affichent aussi en texte (#433, ligne « Interface générative » plus haut). **Politique de sécurité du contenu (CSP), en rapport seul** (#433). Chaque page de l'application part avec `Content-Security-Policy-Report-Only: img-src 'self' data: blob:; media-src 'self' data: blob:` (`shared/csp.ts`), servie par le serveur en production (`APP_DIST_DIR`), par `app/serve.ts` et par Vite (développement et prévisualisation) : une image, un son ou une vidéo ne viendrait que de l'origine de l'application, de `data:` ou de `blob:`. **Rien n'est bloqué** : le navigateur charge tout, comme avant, et écrit dans sa console chaque chargement que la règle aurait refusé (« [Report Only] Refused to load the image… »). Elle ne porte que sur les images et les médias, et n'a aucune adresse de rapport : rien ne part vers le serveur ni ailleurs, et c'est dans les outils de développement du navigateur (console, onglet « Problèmes ») que l'on relève, page par page. **Ce qu'elle relève**, mesuré dans un vrai Chromium avec les vrais composants (`app/tests/images-exterieures-navigateur.test.tsx`) : le logo d'une application venu d'un autre hôte (`img-src`, l'adresse du logo), qui se charge quand même ; rien pour les images du Markdown ni pour les composants médias d'une interface générée, qui ne sont plus demandés ; rien pour une pièce jointe (origine de l'application) ni pour une image collée dans le composeur (`data:`). Rien non plus pour un fond `url(…)` écrit par le modèle dans une interface générée, qui n'est plus demandé (#463, ligne « Interface générative ») ; avec le catalogue du SDK, elle le relève (`img-src`). Lu dans le code, sans mesure : elle relèverait aussi la photo de profil de l'appel vocal quand le fournisseur d'identité en donne une adresse (Google ; Microsoft Entra la donne en `data:` par la bibliothèque better-auth, ProConnect n'en donne pas). Elle n'est pas imposée : une politique qui bloque couperait aujourd'hui deux images légitimes, le logo d'une application et la photo de profil de l'appel vocal ; on décidera après un relevé sur une instance. Une politique posée en plus par un proxy s'applique indépendamment (`docs/deployment.md`). Vérifié par `server/tests/csp-rapport-seul.test.ts` (`/`, `/index.html` et un lien profond portent la politique en rapport seul, jamais une politique qui bloque ; ni un fichier compilé ni l'API), `app/tests/serve.test.ts` et `app/tests/vite-csp.test.ts` (le vrai Vite). **Logos et photo de profil : gardés, et pourquoi** (#433). Se chargent encore depuis une adresse extérieure, et la politique les relève : le logo d'une application ajoutée par un courtier (celui que publie Composio ; Arcade n'en donne pas, et les applications du catalogue d'Escouade n'en ont pas), et la photo de profil que donne un fournisseur d'identité, affichée seulement dans l'appel vocal. Leur adresse ne vient pas d'un tiers dans la conversation, mais d'un courtier ou d'un fournisseur d'identité que l'exploitant a ouvert lui-même, tous fermés par défaut (lignes « Connecteurs d'applications par courtier », « Identité » et « Voix en direct »). La requête ne porte rien de la conversation : le logo part sans `Referer` (`referrerPolicy="no-referrer"`), sauf dans l'annuaire du courtier, où le navigateur envoie l'origine du déploiement. Un courtier ouvert reçoit déjà les appels d'outils eux-mêmes. Les copier sur le serveur ajouterait un appel sortant du serveur vers ces hôtes, pour des fonctions dont le retrait est prévu (#200 : courtiers et voix en direct). |
| Étapes de l'accueil (première connexion) | **Rien ne sort des étapes.** Trois étapes au plus (Bienvenue, le nom s'il n'est pas déjà connu, Vos collègues IA), servies par le déploiement. L'étape « Réserver une démonstration » de l'amont, qui intégrait le calendrier de réservation de l'éditeur d'origine (Calendly) pour une personne qui essayait le logiciel seule, est retirée. Vérifié par `app/tests/onboarding-route.test.tsx` : aucune adresse extérieure dans ce que les étapes dessinent, dans ce qu'elles demandent au réseau par `fetch`, ni dans le code de l'application qu'elles importent (hors commentaires ; les paquets npm ne sont pas lus). **Non couvert par ce test** : l'enveloppe de l'application, commune à toutes les pages et rendue aussi autour de l'accueil (`app/index.html`, `app/src/routes/__root.tsx`, `app/src/routes/_authed.tsx`), notamment le fournisseur CopilotKit. Le dialogue « OpenBot for Business » est retiré (#84). |
| Serveurs MCP internes (pile d'essai Grist, `docker/mcp/`) | **Fermés par défaut.** Seuls les hôtes nommés dans `MCP_ALLOWED_HOSTS` sont admis ; l'adresse des identifiants du cloud reste refusée même nommée. |
| Serveurs MCP publics ajoutés par adresse | **Sur décision d'un administrateur** (**Administration → Applications**) : tout serveur public en https est admis, les adresses privées et celle des identifiants du cloud refusées. Rien n'est ajouté par défaut. |
| Lectures en tâche de fond pour la mémoire (sources automatiques) | **Fermées par défaut.** Ouvertes par `OPENBOT_MEMORY_SOURCE_DEFAULTS=true` : chaque application qu'une personne connecte avec son compte devient une source de mémoire de ses collègues IA, lue en tâche de fond, à son nom. `server/src/sovereign-defaults.ts` écrit `OPENBOT_MEMORY_SOURCE_DEFAULTS=false` quand la variable est absente ou vide ; `true`, `1`, `false` et `0` sont les seules valeurs admises, toute autre refuse le démarrage. Fermées, elles n'arrêtent que les nouvelles sources : celles déjà adoptées restent, et une personne en ajoute une à la main. |
| Connecteurs du catalogue (Notion, Google Drive) | **Fermés par défaut.** Ouverts quand l'exploitant les nomme dans `OPENBOT_CATALOGUE_APPS`, puis sur décision d'un administrateur. Sans elle, ni l'écran des applications, ni l'ajout, ni l'édition personnelle ne les proposent ; un connecteur déjà présent dans la base reste affiché, mais ses appels, la relecture de ses outils, la connexion d'un compte et son retour sont refusés avant tout envoi (« Notion est fermé sur ce déploiement : l'exploitant ne l'a pas nommé dans OPENBOT_CATALOGUE_APPS. Rien n'a été envoyé. »). Une ligne ajoutée par adresse sur leur hôte (`mcp.notion.com`, `googleapis.com`), avant que l'ajout par adresse ne le refuse, est refusée de même à l'appel et à la relecture (#996). Seule la révocation du jeton d'une personne part encore (quand elle se déconnecte, quand un administrateur révoque son jeton, la retire ou retire le connecteur), pour ne pas laisser valable chez le fournisseur un jeton qu'Escouade efface (#205). Ouverts, avec le compte de chaque personne : `mcp.notion.com`, `www.googleapis.com` et leurs adresses OAuth épinglées dans `server/src/plugins/catalogue.ts` : jetons (`oauth2.googleapis.com/token`, `mcp.notion.com/token`) et révocation du jeton d'une personne, quand son consentement est refusé au compte d'une autre personne, quand elle se déconnecte elle-même, quand un administrateur révoque son jeton dans **Identifiants** (#464), ou quand un administrateur la retire ou retire le connecteur (`oauth2.googleapis.com/revoke` ; chez Notion, son point de jetons). Notion n'est jamais une intégration partagée (voir « Comptes personnels » plus bas). |
| Microsoft 365 (courriels, agenda, fichiers) | **Fermé par défaut.** Ouvert seulement quand l'exploitant nomme l'annuaire (`MICROSOFT_365_TENANT_ID`, à défaut `MICROSOFT_OAUTH_TENANT_ID` ; `common` refusé) et qu'un administrateur pose l'inscription Entra (**Administration → Applications**). Puis, avec le compte de chaque personne, vers `login.microsoftonline.com` (jetons), `graph.microsoft.com` (l'API) et l'hôte SharePoint de l'annuaire (téléchargement présigné, sans jeton, refusé vers tout hôte hors de `.sharepoint.com`). Servi dans le déploiement : aucun serveur MCP tiers ne voit le jeton. Permissions déléguées uniquement, jamais `Mail.Send`. Ce qu'un tiers a écrit (courriel, invitation, nom ou texte d'un fichier) arrive au modèle sans caractère invisible, et chaque champ d'une ligne sur une seule ligne (#328, plus bas). Voir la [configuration](../configuration.md#microsoft-365-et-notion--le-compte-de-chaque-personne). |
| Docs (La Suite numérique) | **Fermé par défaut.** Ouvert seulement quand l'exploitant écrit `LASUITE_DOCS_URL`, `LASUITE_OIDC_AUTHORIZATION_URL` et `LASUITE_OIDC_TOKEN_URL` (en https, ou en http pour un hôte nommé dans `MCP_ALLOWED_HOSTS`) et qu'un administrateur pose le client OIDC d'Escouade (**Administration → Applications → Docs**). Puis, avec le compte de chaque personne, vers le point de jetons du fournisseur d'identité (aussi, après la déconnexion de Fichiers par la personne, pour éprouver sa connexion Docs, #464), son point de révocation s'il est écrit (`LASUITE_OIDC_REVOCATION_URL`), et l'API externe de Docs (`/external_api/v1.0`), et nulle part ailleurs : aucune redirection n'est suivie. Servi dans le déploiement : aucun serveur MCP tiers ne voit le jeton. Voir la [configuration](../configuration.md#docs-la-suite-numérique--le-compte-de-chaque-personne). |
| Fichiers (La Suite numérique) | **Fermé par défaut.** Ouvert seulement quand l'exploitant écrit `LASUITE_DRIVE_URL` et les deux `LASUITE_OIDC_*` requises (mêmes règles d'adresse que Docs) et qu'un administrateur pose le client OIDC d'Escouade (**Administration → Applications → Fichiers**). Puis, avec le compte de chaque personne, vers le fournisseur d'identité (jetons, révocation si écrite ; le point de jetons aussi après la déconnexion de Docs par la personne, pour éprouver sa connexion Fichiers, #464), l'API externe de Fichiers (`/external_api/v1.0`) et la route d'un fichier chez Fichiers (`/media/item/<id>/…`, l'adresse que Fichiers donne pour ce fichier, vérifiée avant l'appel) : le jeton ne part que là. Un dépôt envoie le contenu au stockage objet de Fichiers, à l'adresse pré-signée que Fichiers rend, **sans** le jeton, et seulement si elle est sur `LASUITE_DRIVE_STORAGE_URL` (même origine, chemin du seau) ; sans cette variable, le dépôt est fermé. Aucune redirection n'est suivie. Servi dans le déploiement : aucun serveur MCP tiers ne voit le jeton. Voir la [configuration](../configuration.md#fichiers-la-suite-numérique--le-compte-de-chaque-personne). |
| Grist (composition `docker/grist/`, application Grist d'Escouade) | **Fermé par défaut côté Escouade.** L'exploitant déclare une origine dans `LASUITE_GRIST_URL` (HTTPS, ou HTTP pour un hôte nommé dans `MCP_ALLOWED_HOSTS`). Sur une instance à services, `LASUITE_GRIST_SERVICES` associe chaque organisation au compte qui lui est dédié. En mode historique, `LASUITE_GRIST_ORG` et `LASUITE_GRIST_API_KEY` désignent une seule organisation et son compte. Les appels vont à l'API de cette origine (`/api`) avec la clé de l'organisation concernée. Aucune redirection n'est suivie. Ce qui part : identifiants de documents, de tables et de colonnes, filtres, valeurs écrites. Le serveur Grist appelle le fournisseur d'identité de `GRIST_OIDC_IDP_ISSUER` (découverte, jetons, profil). `REQUEST`, webhooks, télémétrie, vérification automatique des versions, liste de widgets et passage à l'édition complète sont coupés en dur (`tests/grist-compose.test.ts`). **Limites** : rien ne filtre ses sorties sur le réseau (réseau Docker `grist`, où le serveur d'Escouade est le seul autre conteneur) ; le bouton « Vérifier maintenant » du panneau d'administration envoie l'identifiant de l'installation et sa version à Grist Labs. Les formules n'ont pas de réseau, tant que leur bac à sable tient. La copie des sauvegardes part du conteneur `sauvegarde`, vers le S3 de `SAUVEGARDE_S3_BUCKET` s'il est écrit : chiffrée par age si `SAUVEGARDE_AGE_DESTINATAIRES` l'est, en clair sinon. Voir [Grist](#grist). |
| Messagerie de l'organisation (IMAP et SMTP) | **Fermée par défaut.** Ouverte seulement quand l'exploitant écrit `MESSAGERIE_IMAP_URL`, `MESSAGERIE_SMTP_URL` et `MESSAGERIE_DOMAINES` (chiffrement exigé : TLS, ou STARTTLS obligatoire ; le clair seulement pour un hôte nommé dans `MCP_ALLOWED_HOSTS`). Puis, avec l'accès de la personne de la session, vers ces deux serveurs, et nulle part ailleurs. L'accès de chaque agent (identifiant et mot de passe) est dans le coffre du déploiement, chiffré par `KEY_ENCRYPTION_KEY`, posé par l'exploitant (`server/scripts/messagerie-acces.ts`, sur l'entrée standard), jamais montré au modèle ni écrit au registre. Chaque envoi est soumis à l'agent à chaque fois (carte fermée), et refusé avant la carte si un destinataire est hors de `MESSAGERIE_DOMAINES` ou si son adresse route ailleurs (`%`, `!`) ; un brouillon suit la même règle ; ni transfert, ni copie cachée, ni pièce jointe envoyée ; un envoi accepté est déposé, tel qu'il est parti, dans le dossier des messages envoyés de l'agent, sur le même serveur IMAP (#1402, `MESSAGERIE_COPIE_ENVOYES=non` le coupe) ; rien n'est déplacé vers la corbeille ni vers une boîte d'envoi, et aucun brouillon n'est déplacé. Une pièce jointe reçue, PDF ou texte, est lue dans le conteneur et ne part nulle part, OCR compris, même ouvert (voir [Les PDF joints](#les-pdf-joints)). Une routine ou une responsabilité lancée sans l'agent n'ouvre pas sa boîte. Une tâche issue d'un point de suivi n'y accède pas non plus, même à la reprise. Le refus est inscrit au registre sous `outside_session`. Le registre garde le dossier, l'uid, le Message-ID, le nom d'une pièce jointe lue et les destinataires, jamais un sujet, un texte ni le contenu d'une pièce jointe. Ce qu'un expéditeur ou un tiers a pu écrire arrive au modèle et au registre sans caractère invisible, et chaque champ d'en-tête sur une seule ligne. Cela vaut pour le sujet, les noms et les adresses (le nom entre guillemets, dans `search_mail` comme dans `read_mail`), le Message-ID (borné à 998 octets), le nom d'une pièce jointe et les noms de dossiers (bornés à 200 caractères) ; voir [Les PDF joints](#les-pdf-joints) (#298, #310, #335). Hors des noms de dossiers, ces champs ont leur Markdown échappé, et une adresse n'arrive que valide, entre `<…>`, sinon elle est dite illisible (#346, #358, voir [Ce qu'un collègue IA peut faire](#ce-quun-collègue-ia-peut-faire)). Vérifié contre une messagerie de test par `server/tests/messagerie.integration.test.ts` et, pour la copie dans les envoyés, `server/tests/messagerie-envoyes.test.ts`. Voir la [configuration](../configuration.md#messagerie-de-lorganisation-imap-et-smtp--laccès-de-chaque-personne). |
| Agenda de l'organisation (CalDAV) | **Fermé par défaut.** Ouvert seulement quand l'exploitant écrit `AGENDA_CALDAV_URL` (https, ou http pour un hôte nommé dans `MCP_ALLOWED_HOSTS` ; jamais l'adresse des identifiants du cloud). Puis, avec l'accès de la personne de la session (en Basic), vers l'origine de cette adresse et nulle part ailleurs : une redirection n'est suivie que vers la même origine, et un compte ou un dossier d'agendas désigné sur un autre hôte est refusé avant tout envoi. L'accès de chaque agent (identifiant et secret : mot de passe d'application OX, jeton de channel Calendars) est dans le coffre du déploiement, chiffré par `KEY_ENCRYPTION_KEY`, posé par l'exploitant (`server/scripts/agenda-acces.ts`, sur l'entrée standard), jamais montré au modèle ni écrit au registre. Un événement dont la classe n'est pas publique ne remonte au modèle qu'en créneau occupé. Chaque écriture (rappel sans invité, invitation) est soumise à l'agent à chaque fois (carte fermée) et déposée sans jamais écraser (`If-None-Match: *`) : une invitation peut partir du serveur d'agenda vers ses invités, une seule fois. Une routine ou une responsabilité lancée sans l'agent n'ouvre pas son agenda (`outside_session`). Le registre garde l'agenda et la référence (UID), jamais un objet, un lieu ni une description. Vérifié contre un serveur simulé par `server/tests/caldav.test.ts` et `server/tests/agenda-caldav.integration.test.ts`, et contre Radicale par `server/scripts/essai-agenda-caldav.sh`. Voir la [configuration](../configuration.md#agenda-de-lorganisation-caldav--laccès-de-chaque-personne). |
| Connecteurs d'applications par courtier (Composio, Arcade) | **Fermés, sans variable qui les rouvre seule.** `OPENBOT_UPSTREAM_FEATURES` les rouvre (clés `composio`, `arcade`), sans prise en charge : sans elle, le démarrage retire `COMPOSIO_*`, `ARCADE_*` et `OPENBOT_BROKER_PROVIDER` qui nomme l'un d'eux, et les nomme dans un avertissement (#206). Rouvert, aucun client n'est construit tant que `COMPOSIO_API_KEY` ou `ARCADE_API_KEY` n'est pas posée ; une clé vide n'ouvre rien. Un test démarre le serveur complet avec les variables de chaque fonction fermée par cette porte, du bureau et du mobile, et vérifie qu'aucun de leurs clients n'est construit et qu'aucune connexion ne sort de la boucle locale (`server/tests/egress-non-retenu.integration.test.ts`). **Images rendues par un outil** (#983) : avec un courtier Composio construit, le serveur télécharge l'image qu'un résultat d'outil désigne par `{ "s3url": …, "mimetype": "image/…" }` pour la montrer au modèle, seulement depuis `storage.composio.dev` et l'hôte Cloudflare R2 où Composio dépose ses fichiers (`server/src/tool-images.ts`), en https, sans redirection, vers une adresse publique vérifiée, 8 Mo au plus. La requête part vers l'adresse trouvée, chemin compris, avec l'adresse IP du serveur. Cette forme se reconnaît au texte seul : un courriel, une page ou une commande qu'un outil rend peuvent la porter. Sans courtier Composio construit (clé `composio` de `OPENBOT_UPSTREAM_FEATURES`, `COMPOSIO_API_KEY` posée, et Composio comme courtier actif, pas Arcade), rien n'est téléchargé : le lien reste le texte du résultat, et aucune requête ne part. Vérifié par `server/tests/images-d-outils-courtier.test.ts`, sur le chemin réel d'un collègue IA intégré et d'un collègue IA externe, avec un témoin où le courtier est construit, et par le test du serveur complet ci-dessus, dont la conversation porte un tel résultat d'outil ; banc de mutants `server/scripts/mutants-fonctions-non-retenues.ts`. Services tiers d'éditeurs américains : le profil souverain les laisse vides, et le fork les remplace par des connecteurs hébergés dans le déploiement. Ouvert, un courtier échappe aux garanties des connecteurs Microsoft 365 et Notion de cette page : il pourrait proposer Outlook avec envoi, ou Notion par un compte partagé. |
| Notifications mobiles (Expo, `exp.host`) | **Retirées : l'application mobile n'est pas livrée.** `EXPO_PROJECT_ID`, `EXPO_ACCESS_TOKEN` et `OPENBOT_EXPO_PUSH` sont toujours retirées au démarrage, même à `true`, et nommées dans un avertissement ; aucune clé de `OPENBOT_UPSTREAM_FEATURES` ne les rouvre (#206). Rien ne part chez Expo. |
| Dossiers et commandes de l'ordinateur d'une personne (courtier `host-access` de l'application de bureau) | **Retiré du circuit** (#181). Le courtier n'est plus construit, `/api/host-access` répond 404, et aucun outil `host_*` n'est offert à un collègue IA ; aucune variable ne le rouvre. Son code part avec celui du bureau. Vérifié dans le serveur complet par `server/tests/non-retenu.integration.test.ts`. |
| Abonnements ChatGPT et Claude (harnais de l'application de bureau) | **Retirés du circuit** (#181). `CLAUDE_CODE_OAUTH_TOKEN` et `CHATGPT_AUTH_FILE` ne sont plus lues par le serveur, et `docker-compose.yml` ne les transmet plus à aucun conteneur (ni au serveur ni au harnais du profil `harness`, dont le dossier de jetons ChatGPT `./.langchain` n'est plus monté ; vérifié par `tests/compose.test.ts`). Posées, le serveur démarre sur la clé de son fournisseur de modèles, n'annonce aucun abonnement et les nomme dans un avertissement au démarrage. |
| Réception de mails par Amazon SES | **Fermée, sans variable qui la rouvre seule.** `OPENBOT_UPSTREAM_FEATURES` la rouvre (clé `inbound-email`), sans prise en charge ; puis `OPENBOT_INBOUND_EMAIL_DOMAIN` et `OPENBOT_INBOUND_EMAIL_SNS_TOPIC_ARNS`, que le démarrage retire sans la clé (#206). Service d'Amazon Web Services. |
| Messages vers Slack, Teams, SMS | **Fermés, sans variable qui les rouvre seule.** `OPENBOT_UPSTREAM_FEATURES` les rouvre, sans prise en charge : la clé `opentag` pour Slack et Teams par OpenTag (`OPENTAG_SHARED_SECRET`, `OPENTAG_URL`), la clé `twilio` pour les SMS par Twilio (`TWILIO_*`, `DELIVERY_PUBLIC_URL`). Sans elles, le démarrage retire ces variables et les nomme dans un avertissement (#206). |
| Export du registre vers un SIEM | **Fermé par défaut.** Vers le collecteur nommé dans `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` ou `OTEL_EXPORTER_OTLP_ENDPOINT`. |
| Collègues IA à une adresse externe | **Sur décision d'un administrateur.** Seul un administrateur crée, duplique, repointe ou essaie un collègue IA dont l'agent est à une adresse externe : toute adresse que le déploiement ne fait pas tourner lui-même, y compris un hôte privé nommé dans `AGENT_ENDPOINT_ALLOWED_HOSTS`. Ses conversations y partent, pour chaque personne à qui il le partage. Le serveur refuse toute autre personne, en français, et inscrit le refus au registre (`bot.external_endpoint_refused`). Au lancement, un collègue IA externe ne part que si son propriétaire est administrateur **à ce moment**, ou s'il vient du paquet de l'exploitant ; sinon il est refusé à chaque lancement, et chaque tentative est inscrite (`attempted: "run"`). Le registre garde l'adresse sans identifiants ni chaîne de requête, pour un refus comme pour une création ou une modification (`bot.created`, `bot.updated`). En mode mono-utilisateur (`OPENBOT_SINGLE_USER`), la seule personne est administrateur. Aucune variable ne rouvre ce flux aux autres personnes. Règle : `server/src/agents/external-endpoint.ts` ; tests : `server/tests/external-bots.integration.test.ts`. |
| Fournisseurs d'identité SAML ou OIDC enregistrés | **Sur décision d'un administrateur** (routes `/api/auth/sso/*`, réservées aux administrateurs) : le serveur échange alors avec le fournisseur enregistré à chaque connexion par lui. Rien n'est enregistré par défaut. Leur configuration, secret client compris, est chiffrée en base par `KEY_ENCRYPTION_KEY` et, depuis #363, liée à sa ligne et sa colonne ; une configuration plus ancienne l'est à la prochaine écriture de sa ligne (voir [Les jetons de connexion et la déconnexion](#les-jetons-de-connexion-et-la-déconnexion) et [Les valeurs chiffrées et leur place](#les-valeurs-chiffrées-et-leur-place)). |
| Navigation et terminal des collègues IA | **Fermé par défaut, ouvert par un administrateur à l'écran.** Sans politique d'organisation ni de groupe en base, la politique réseau de l'ordinateur des collègues IA est une liste d'autorisation vide (`allowlist_only` sans règle, #176) : il ne joint aucun site, la recherche de la barre d'adresse chez Qwant comprise, tant qu'un administrateur n'en ajoute pas dans **Administration → Ordinateurs → Réseau**. Aucune variable ni le paquet de déploiement ne posent cette liste. Le serveur refuse une navigation hors liste avant le poste, avec une phrase qui dit où ajouter le site, et « Ce qui se passerait » dit le même refus. La recherche par SearXNG, faite par le serveur, ne change pas ; la lecture des pages trouvées passe par la liste. La capacité « Cloud network access » désactivée donne `deny_all`. Vérifié par `server/tests/enterprise-controls.test.ts` et `server/tests/enterprise-controls.integration.test.ts`. Le serveur ne juge que l'adresse demandée : une redirection, une image ou un script de la page passent par le filtre du poste, qui les juge par la même liste. Une redirection vers un domaine absent de la liste est refusée, en `http` comme en `https` (le `CONNECT` vers le site d'arrivée), et le filtre la laisse passer quand la liste porte les deux domaines : vérifié dans un vrai Chromium par `agent-computer/tests/egress-private-browser.test.ts` (#768, #959). Les navigateurs des postes sortent selon la politique réseau du déploiement (voir `docs/configuration.md`, « Flux sortants des postes »), sous les règles d'action et l'audit. Sous « tout autoriser », si un administrateur la choisit, un collègue IA ne joint que l'internet public, la ligne du navigateur de la personne dans le nuage : le filtre de son poste résout chaque nom, refuse un nom dont une seule adresse est privée ou réservée (`172.18.0.4.nip.io`, *DNS rebinding*), et, en direct, se connecte à l'adresse vérifiée ; une redirection ou une ressource de la page passe par le même filtre. Derrière un proxy amont (`EGRESS_PROXY_*`), c'est lui qui se connecte, au nom, après sa propre résolution : un nom qui répond une adresse publique au poste et une adresse interne au proxy passe le filtre, et la configuration de ce proxy doit refuser aux postes les adresses privées et celle de SearXNG, `EGRESS_PROXY_DEFAULT` compris (le terminal et un collègue IA sans variable propre y sortent). Au filtre, seuls `AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS` (développement local, refusé en production) et, pendant un enregistrement, les adresses d'Escouade sur leur port rouvrent une adresse privée ; une liste d'autorisation admet les plages privées que l'administrateur y écrit (#112). Le filtre ne voit pas une connexion directe du terminal (`curl --noproxy '*'`, socket brute, boucle locale du poste) : la liste d'autorisation, même vide, ne ferme pas le terminal, qu'une connexion directe fait passer à côté du proxy. **Dans la composition avec le serveur dedans (`docker compose --profile openbot`), le réseau la ferme (#550).** Les ordinateurs (le poste partagé et ceux du superviseur, navigateurs des personnes compris) sont sur un réseau Docker interne, sans passerelle IPv4 ni IPv6 (l'IPv6 y est coupée, quel que soit le défaut du démon), sans route, sans résolution des noms extérieurs ni accès à l'hôte. Ils ne sortent que par le mandataire `sortie`, qui n'admet que les hôtes de `SORTIE_HOTES` (vide : rien ; `*` : l'internet public, sans adresse privée ni réservée), et refuse SearXNG par son nom et ses adresses. Un site doit donc être dans la liste de l'écran et dans `SORTIE_HOTES`. `sortie` juge un nom avant de le résoudre, sur chacune de ses voies (#982) : un nom qu'aucune entrée ne nomme est refusé sans requête DNS, sauf sur un port qu'une adresse ou une plage de la liste ouvre (tous, pour une entrée sans port), où il est résolu pour être jugé, comme tout nom sous `*` ; la fuite d'une donnée par le DNS reste ouverte sur ces ports-là (#999). Aucune requête ne fait tomber `sortie` (#1000) : une requête qu'il ne lit pas reçoit un 400, une réponse de site qu'il ne sait pas réécrire (un statut `000`) un 502, une réponse qu'un site rompt au milieu (un trailer mal formé) est coupée, pas finie, et le processus reste debout, alors qu'une seule URL invalide (`http://a%00b.exemple.fr/`), envoyée du terminal de n'importe quel ordinateur, coupait la sortie de tous. Un nom qui ne s'écrit pas comme un nom d'hôte (octet nul, caractère de contrôle, espace, étiquette vide ou de plus de 63 octets, nom de plus de 253 octets) n'est ni résolu, ni joint, ni écrit au journal, sur aucune voie, `/resoudre` compris. Le filtre de chaque poste, le même code, fait de même : un statut `000` arrêtait aussi l'ordinateur. Derrière le filtre du poste, `sortie` résout de nouveau et refuse à son tour, quel que soit le nom admis, une adresse privée, de bouclage, de lien local ou réservée (les services de la composition compris), sauf adresse ou plage écrite en toutes lettres dans `SORTIE_HOTES`, avant de se connecter à l'adresse vérifiée : un nom admis ne mène qu'à l'internet public, et le *DNS rebinding* est refusé là. Derrière le proxy de l'administration (`EGRESS_PROXY_DEFAULT`), c'est ce proxy qui résout un nom admis : sa configuration doit refuser les adresses privées. Chaque refus est écrit à son journal (`docker compose logs sortie`). Vérifié par le banc Docker `tests/sortie-reseau.docker.test.ts` (job « sortie réseau des ordinateurs (banc Docker) »), qui éprouve aussi que l'ordinateur ne joint pas l'hôte Docker, et, par un faux DNS à la place des résolveurs de l'hôte, qu'aucun nom refusé ne part au-delà de la composition. Détail : `docs/configuration.md`, « Sortie réseau des ordinateurs, fermée par le réseau ». L'installation d'essai (`scripts/start.sh`) et l'image tout-en-un ne sont pas fermées ainsi : y fermer le terminal demande une règle de sortie de l'hôte ou de la plateforme, ou le retrait du terminal (`deny: intent == "run_command"`). |

### Le lieu de service des modèles

Où un modèle est servi se lit de l'adresse écrite dans la configuration, **sans aucun appel** :
ni géolocalisation, ni DNS, ni question au fournisseur (#589). Le serveur lit, dans cet ordre :

1. les hôtes qu'Escouade connaît : `albert.api.etalab.gouv.fr` (Albert) et `api.eu.mistral.ai`
   (Mistral, adresse européenne) dans l'Union européenne ; `api.openai.com`, `api.anthropic.com`,
   `generativelanguage.googleapis.com`, `api.x.ai` et `openrouter.ai` hors d'elle. Une autre adresse
   du même fournisseur n'hérite pas de son lieu : `api.mistral.ai` est de lieu inconnu ;
2. une adresse locale ou privée (boucle locale, 10/8, 172.16/12, 192.168/16, fc00::/7, nom sans
   point comme un service de la composition, nom qui finit en `.internal`, `.local`, `.localhost`,
   `.home.arpa` ou `.lan`) : **servie sur ce déploiement**. Le domaine se compare à la fin du nom,
   étiquette entière : `api.local.exemple.com` n'en est pas. Une adresse de lien local (169.254/16)
   n'en est pas non plus ;
3. les hôtes que l'exploitant déclare servis dans l'Union européenne, dans `MODELES_HOTES_UE`
   (noms d'hôte ou adresses seuls, séparés par des virgules). Un hôte qu'Escouade sait servi hors de
   l'Union européenne ne s'y déclare pas : le démarrage refuse ;
4. sinon, le lieu est **inconnu**. Un lieu inconnu ne compte jamais comme l'Union européenne.

**Une adresse locale ou privée ne dit pas où va ce qu'elle reçoit.** Une passerelle sur l'hôte
(LiteLLM sur `http://host.docker.internal:4000`, qui relaie vers `api.openai.com`), un nom sans
point que les domaines de recherche du DNS du déploiement résolvent ailleurs, un service Kubernetes
`ExternalName`, ou un nom en `.local` qui désigne une machine ailleurs envoient plus loin, et rien
dans l'adresse ne le montre. Escouade ne le voit pas, et ne le peut pas sans appel.

`MODELES_EN_UE=exige`, que le profil souverain pose, refuse alors tout modèle servi hors de l'Union
européenne ou de lieu inconnu, **et toute adresse locale ou privée que `MODELES_HOTES_UE` ne déclare
pas**. En la déclarant, l'exploitant atteste que rien n'en sort hors de l'Union européenne : c'est
sa déclaration, qu'Escouade ne vérifie pas. Le message du démarrage le dit pour chaque adresse
refusée. Avec l'exigence :

- **au démarrage**, pour chaque adresse de modèle écrite : `OPENAI_BASE_URL` (conversations, titres,
  routage, apprentissage, rappel par sens des mémoires, collections Albert), `ANTHROPIC_BASE_URL`,
  `GOOGLE_GENERATIVE_AI_BASE_URL` (harnais), `OPENAI_CONTAINER_BASE_URL`, `TRANSCRIPTION_BASE_URL`
  (dictée), `OCR_BASE_URL` (PDF scannés), `VOICE_BASE_URL` et `VOICE_PROVIDER=xai-realtime` (voix
  en direct). Toutes sont lues, quel que soit le fournisseur du paquet. Le message nomme chaque
  variable refusée et dit quoi écrire. Une instance qui tourne déjà et pose la variable ne redémarre
  donc pas en silence : elle s'arrête sur ce message. Une valeur autre que `exige` refuse aussi le
  démarrage. Le relais `OPENBOT_MODEL_OAUTH_FILE` (vers Google ou xAI) n'est pas de cette liste : il
  n'est jamais lu, puisque le démarrage retire la variable avant toute vérification (flux F15 du
  dossier de sécurité). L'instance démarre, la variable est ignorée avec un avertissement
  (`variables-bureau-mobile-ignorees`), et le relais n'est pas monté ;
- **pour la liste des modèles autorisés** : `MODEL_ALLOWLIST` (en équipe) refuse le démarrage si
  elle nomme un modèle refusé ; **Administration → Fournisseurs** refuse de l'enregistrer (409,
  code `models.outside_eu`). Une entrée `openai/…` prend le lieu de `OPENAI_BASE_URL`, une entrée
  `anthropic/…` celui de `ANTHROPIC_BASE_URL` ; une entrée sans fournisseur connu, comme le modèle
  d'un collègue IA distant, est de lieu inconnu, donc refusée. Une liste enregistrée à l'écran
  avant l'exigence ne refuse pas le démarrage, pour que l'administrateur puisse encore la corriger :
  le journal du démarrage l'avertit (`model-allowlist-outside-eu`).

Sans `MODELES_EN_UE`, rien ne change : le lieu est seulement montré, dans **Administration →
Fournisseurs**, section « Lieu de service », et une adresse locale ou privée y est dite « Sur ce
déploiement ».

Hors de cette règle : un collègue IA à une adresse externe et le modèle qu'il appelle lui-même (sa
route vers le modèle n'est pas lue par Escouade), un harnais publié qui ne lit pas le même
environnement, et la dictée du navigateur (ligne « Dictée du navigateur »). **L'exigence ne ferme pas
non plus la recherche web par Parallel, Exa ou Firecrawl**, qui ne sont pas des modèles : elle reste
fermée tant que `OPENBOT_WEB_RESEARCH_VENDORS` ne les nomme pas (ligne « Recherche web par Parallel,
Exa ou Firecrawl »). Un test d'inventaire tient la règle à jour. Dans `server/src` et `shared`,
chaque nom de variable `*_URL` (donc `*_BASE_URL`) écrit en toutes lettres, et chaque nom construit
dont la fin `_URL` est écrite dans le code (un gabarit comme `OPENBOT_MODELES_${nom}_BASE_URL`, un
morceau `"_BASE_URL"` à coller), est lu par la règle ou listé hors de son champ avec sa raison : un
point d'accès de modèle ajouté plus tard sous l'une de ces formes fait échouer le test tant qu'il n'y
passe pas. Le test ne voit pas un nom pris tout entier hors du code (lu d'un fichier ou de la base),
ni un nom d'une autre forme (`*_ENDPOINT`). Vérifié par `server/tests/lieu-des-modeles.test.ts` et, dans le
serveur complet, `server/tests/lieu-des-modeles.integration.test.ts` ; banc de mutants :
`server/scripts/mutants-lieu-des-modeles.ts`.

## Ce qu'un collègue IA peut faire

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/decision-sombre.svg">
  <img src="../assets/decision-clair.svg" alt="Décision d'une action : règles de refus, règles d'autorisation, catégorie sensible, validation de l'agent ; exécutée ou refusée, toujours inscrite au registre." width="100%">
</picture>

- **Isolation** : les collègues IA travaillent sur un ordinateur (navigateur, fichiers, terminal),
  fourni de l'une de deux façons (`server/src/config.ts`, `computerConfig`). Le superviseur l'emporte
  quand les deux adresses sont posées (voir aussi [Les mots de passe des
  sites](#les-mots-de-passe-des-sites), « Le partage de l'ordinateur ») :
  - **avec le superviseur Docker** (`COMPUTER_SUPERVISOR_URL`), un ordinateur par personne, partagé
    par tous ses collègues IA. Chacun y a son dossier et son profil de navigateur, sans frontière
    entre eux : une commande lancée pour l'un lit les fichiers et les sessions des autres
    (`server/src/computer/computer-key.ts`). Un collègue IA qui lit un contenu piégé peut donc, par
    le terminal, lire ce que les autres collègues IA de la même personne ont sur son ordinateur, mais
    pas ceux d'une autre personne ;
  - **sur une instance à services**, un collègue IA « Isolé » privé et non publié a un ordinateur
    dédié à son propriétaire. Un autre administrateur peut parler à ce collègue IA. Il ne peut ni
    ouvrir l'écran du poste dédié ni y travailler. Il peut l'arrêter ou le réinitialiser. Si le collègue IA
    est public ou publié à l'équipe, à des personnes ou à des groupes, il travaille sur le poste
    de chaque personne, propriétaire compris. La case « Isolé » reste cochée (#627) ;
  - **avec `OPENBOT_SERVICES=instance`**, un collègue IA « Isolé » public partage son poste et
    ses connexions entre tous ses utilisateurs. Privé et publié, il garde son ordinateur dédié
    pour son propriétaire (#605). Privé et non publié, un administrateur qui l'utilise accède aussi
    aux sessions du propriétaire ;
  - **l'ordinateur partagé** (`AGENT_COMPUTER_URL` sans superviseur) met les fichiers et les
    sessions de toutes les personnes sur le même disque. Sur une instance à services, le serveur
    refuse de le démarrer, même si le partage a été accepté :

    > Cette instance déclare des services dans OPENBOT_SERVICES. L'ordinateur partagé est refusé, même avec OPENBOT_SHARED_COMPUTER=true. Configurez COMPUTER_SUPERVISOR_URL pour donner un ordinateur à chaque personne, ou retirez AGENT_COMPUTER_URL pour démarrer sans ordinateur.

    Avec `OPENBOT_SERVICES=instance`, l'exploitant peut accepter le partage entre plusieurs
    personnes par `OPENBOT_SHARED_COMPUTER=true` (#180). Sans cette acceptation, le serveur
    dit : « Plusieurs personnes peuvent se connecter à ce déploiement, et leurs collègues IA
    partageraient un seul ordinateur (AGENT_COMPUTER_URL) : une commande lancée pour l'une lirait
    les fichiers et les sessions des autres. Donnez un ordinateur à chaque personne
    (COMPUTER_SUPERVISOR_URL), ou écrivez OPENBOT_SHARED_COMPUTER=true pour accepter ce partage, puis
    redémarrez Escouade. » Vérifié par `server/tests/ordinateur-partage-plusieurs.test.ts`.

  gVisor (`COMPUTER_RUNTIME=runsc`, sous Docker) isole l'ordinateur de l'hôte, pas les collègues IA
  entre eux. Kubernetes n'est pas pris en charge.
- **Règles d'action** : chaque action passe la politique du déploiement (CEL) avant de s'exécuter.
  Le moteur refuse ce qu'aucune règle n'autorise, et une règle cassée refuse. La politique livrée
  autorise tout (`allow: ["true"]`) : par défaut, ce sont les validations des actions sensibles, la
  Vigilance renforcée et la politique réseau qui retiennent un collègue IA.
- **Outils inconnus** : un outil d'un serveur MCP que le déploiement ne connaît pas est traité comme
  une écriture.
- **Relances, et le bouton Stop (#350)** : une lecture d'application qui échoue pour une raison qui
  passe est essayée de nouveau, deux fois au plus, une demi-seconde puis une seconde et demie plus
  tard ; une écriture ne l'est jamais. Passent pour telles (`server/src/plugins/transient.ts`,
  #389) : les états HTTP 408, 425, 429 et 5xx ; le délai d'un serveur MCP qui n'a pas répondu ;
  une connexion coupée, refusée ou qui ne s'ouvre pas (`ECONNRESET`, `ECONNREFUSED`, `ETIMEDOUT`,
  `EAI_AGAIN`, `EPIPE`…, ou un `fetch` qui n'atteint pas l'application) ; une réponse en erreur de
  l'application qui dit un délai, une limite de requêtes ou une indisponibilité, en mots ou par l'un
  de ces états ; et une erreur, ou une réponse en erreur, que le connecteur marque lui-même passagère
  (une panne de Légifrance, #1785). Jamais une erreur de la base du déploiement, ni une réponse que le connecteur marque définitive (un PDF protégé, par
  exemple, même nommé « timeout.pdf »). Quand l'agent arrête le collègue IA (bouton Stop), une
  lecture n'est plus relancée : le signal du tour est lu avant chaque nouvel essai, et il abrège
  l'attente. Le registre garde son échec, y compris pour une vérification de plusieurs références sur
  Légifrance arrêtée en route, dont une partie était déjà vérifiée (#1790).
  Depuis #379, le même signal coupe aussi l'appel en cours chez Microsoft 365, Docs, Fichiers, Google Drive, les collections Albert, Grist, SearXNG et
  Légifrance : un appel pas encore parti ne part pas, une lecture en cours est fermée, une écriture
  partie va à son terme (la couper ne l'annulerait pas chez le fournisseur, et l'on ne saurait plus si
  elle a eu lieu). Détail et limites : « Ce que coupe le bouton Stop » dans le
  [guide des administrateurs](administrateurs.md#ce-que-coupe-le-bouton-stop).
- **Actions sensibles** : supprimer, envoyer, partager, publier, payer, modifier des identifiants ou
  des paramètres de sécurité demandent une validation à chaque fois. Sans réglage de
  l'administrateur, la carte n'offre que « Autoriser une fois » et « Refuser » : ni « Toujours ici »,
  ni « Pour cette conversation », que le serveur refuse aussi. Une règle « Vous laisser la main » laisse l'action à la personne, plus strict encore. L'administrateur peut rouvrir une
  catégorie (**Administration → Validations**, « Les membres choisissent ») : chaque membre peut
  alors l'autoriser pour une conversation ou toujours. Il peut aussi la laisser à la personne.
- **Secrets** : stockés chiffrés par `KEY_ENCRYPTION_KEY`, que l'exploitant génère
  (`openssl rand -base64 32`) ; jamais renvoyés par l'API, jamais montrés au modèle. Qui détient la
  clé et la base lit le coffre. La clé signe aussi les assertions des relais entre collègues IA et
  des exécutions validées. Escouade refuse de démarrer sans elle, et avec l'ancienne clé d'exemple
  de `.env.example`, publiée dans le dépôt, partout et plus seulement sous `NODE_ENV=production`
  (#179) ; `.env.example` la livre vide. Le registre note qu'un secret a été demandé et sa longueur,
  pas sa valeur.
- **Connexion à un site par le formulaire privé** : le nom d'utilisateur est un secret vis-à-vis du
  modèle, comme le mot de passe et le code (#223). L'ordinateur marque comme secrets les champs qu'il
  remplit, nom d'utilisateur compris : la page vue ensuite par le collègue IA dit que le champ est
  rempli, jamais avec quoi, et l'écran en direct le montre en points. Le résultat rendu au modèle
  (message d'erreur, adresse de la page atteinte) est nettoyé du nom d'utilisateur, du mot de passe et
  du code, tels quels, sans les espaces qui les entourent, et encodés pour une adresse (`%40` pour `@`,
  `+` pour une espace), sans tenir compte de la casse. Le registre ne les porte pas. **Reste hors d'atteinte** : le marquage est un
  attribut posé dans la page, il disparaît quand elle se recharge ; une page neuve que le site
  préremplit avec le nom (une connexion en deux étapes, un nouveau formulaire après un échec) le
  montre au collègue IA, comme un site qui affiche le nom après la connexion (« Bonjour
  jean.dupont »). Au pas du code de vérification, le nom n'est gardé qu'en mémoire par l'instance du
  serveur qui a reçu l'identifiant, jamais en base. Il est oublié à la fin de ce pas (connexion
  réussie, retour au formulaire), à l'annulation, à la reprise en main, et au plus tard à l'échéance
  de la demande, même si personne ne la rouvre. Si le code arrive après un redémarrage ou sur une
  autre instance, seul le code est nettoyé à ce pas. Le reste du parcours : voir
  [Les mots de passe des sites](#les-mots-de-passe-des-sites).
- **Comptes personnels (Microsoft 365, Notion, Docs, Fichiers, Google Drive, la messagerie, et toute
  application au compte de chacun)** : chaque appel part avec le jeton de la personne qui demande,
  jamais celui d'une autre. Un collègue IA d'équipe publié ne prête jamais le compte de son
  propriétaire : il prend celui de la personne qui lui parle, avec son accord, quelle que soit
  l'application et que l'administrateur ou le propriétaire la lui ait donnée (#601). Avant #601, un
  don d'administrateur faisait partir l'appel sur le compte du propriétaire là où il l'avait
  connecté : Google Drive, un serveur ajouté par adresse au compte de chacun ou une application par
  courtier se lisaient alors avec son compte, pour toute personne qui parlait au collègue IA. Un appel
  qui nommerait le compte d'une autre personne est refusé, pour toute application, avant tout échange
  de jeton et inscrit au registre (`refusal: "another_persons_account"`). L'accord « Autoriser une
  fois » de la personne n'est dépensé que par l'appel qui part, après le don, les règles et la
  validation : un appel refusé ne le consomme pas. Cet appel n'est pas pour autant le premier échange
  avec le fournisseur. La lecture faite avec le compte de la personne pour préparer la carte de
  validation (par exemple le document parent pour Docs, le dossier pour Fichiers) part sur cet accord
  sans le dépenser : elle fait partie de l'action. Si la personne refuse la validation, l'accord lui
  reste. L'ajout par adresse est refusé sur tout `googleapis.com`, pas seulement
  `www.googleapis.com`, où Google sert la même API Drive. Une connexion ne se termine que dans le
  navigateur qui l'a commencée (cookie lié à l'état) : un lien de consentement transmis à une autre
  personne ne range jamais son compte sous le nom de la première.
- **Le compte rendu au retour d'un consentement (#74)** : pour Docs, Fichiers (#76), Google Drive et
  Notion, Escouade demande au fournisseur, avec le jeton d'accès que l'échange du code vient de
  rendre, à qui est ce compte, et compare son adresse à celle de la personne d'Escouade (sans tenir
  compte de la casse). Un autre compte, ou un fournisseur qui ne dit pas lequel, fait refuser la connexion : rien
  n'est rangé, le registre l'inscrit (`mcp.account_refused`, `reason: another_account` ou
  `account_unknown`, sans l'adresse de l'autre compte ni aucun jeton ; la page du registre le range
  parmi les refus). Pour un autre compte, la personne lit chez qui vit ce compte (Google, Notion, ou
  son fournisseur d'identité pour Docs et Fichiers) et les deux causes possibles : une autre personne
  restée connectée chez ce fournisseur dans ce navigateur, ou son propre compte ouvert à une autre
  adresse (#313). Cela ferme, pour ces quatre connecteurs, le cas d'un poste partagé où la session
  d'Alice reste ouverte chez le fournisseur : le consentement de Bruno passait sans nouvelle
  connexion, et le jeton d'Alice était rangé sous son nom. Ce qui est lu, et rien de plus :
  - **Docs** et **Fichiers** : `users/me/`, champ `email`.
  - **Google Drive** : `about.get`, champ `user.emailAddress`, avec le scope que le connecteur a
    déjà (`drive.readonly`), sans suivre de redirection. Aucun scope ajouté (`openid`, `email`) : il
    obligerait chaque personne à consentir de nouveau.
  - **Notion** : l'outil `notion-get-self` de son serveur MCP, champ `user.email`, seulement pour un
    compte de personne (`user.type: "person"`). Un robot, ou un compte sans adresse, est refusé.
    Toute la lecture, poignée de main MCP comprise, tient en 15 secondes : un serveur muet fait
    refuser la connexion au bout de ce délai.

  **Ce qu'il advient du jeton refusé (#313, #341).** Escouade ne le range nulle part. Il le révoque
  chez le fournisseur **seulement quand celui-ci a nommé un autre compte** (`another_account`).
  Révoquer agit sur le compte qui a consenti, pas sur ce seul jeton (Google et Keycloak, plus bas).
  Quand le compte reste inconnu (`account_unknown` : `about.get` qui échoue un instant, une personne
  sans adresse dans Escouade, une adresse qui ne se lit pas), ce compte peut être celui de la
  personne elle-même, qui reconnecte : révoquer ferait tomber sa propre connexion déjà rangée. Le
  jeton n'est alors ni rangé ni révoqué, et le registre le dit (arbitrage du pilote, #341). La
  révocation part sans être attendue, en parallèle de la redirection : la personne ne l'attend pas,
  et son issue ne change pas le refus. C'est le jeton de rafraîchissement qui est révoqué
  (`token_type_hint=refresh_token`), sans suivre de redirection, 10 secondes au plus, par le même
  `fetch` du serveur que les autres appels du connecteur ; seul un 200 compte.
  - **Docs et Fichiers** : au point de révocation du fournisseur d'identité
    (`LASUITE_OIDC_REVOCATION_URL`, RFC 7009, avec le client d'Escouade), comme au retrait d'une
    personne ou du connecteur (#75). Sans cette variable, rien ne part : le jeton expire à sa date
    chez le fournisseur. Chez Keycloak, la révocation fait tomber aussi les autres connexions faites
    avec le même client depuis la même session SSO (voir « Keycloak : ce que retire une
    révocation » plus bas) : si la session d'Alice est restée ouverte sur le poste de Bruno, la
    connexion Docs ou Fichiers qu'Alice a faite depuis cette session cesse de marcher.
  - **Google Drive** : à `https://oauth2.googleapis.com/revoke`, l'hôte de son point de jetons, avec
    le jeton seul, comme Google le documente : le secret du client n'y part pas. D'après la
    documentation OAuth de Google (« Token revocation »), la révocation retire tous les scopes que
    ce compte avait accordés au projet Google d'Escouade, et invalide les jetons déjà délivrés à ses
    clients : pas seulement ce jeton. Si le compte refusé est celui d'une autre personne d'Escouade
    qui a connecté Google Drive (la session d'Alice restée ouverte sur le poste de Bruno), la
    connexion d'Alice cesse donc de marcher : elle la refait. C'est le sens sûr : un accès retiré,
    jamais un accès donné. C'est aussi pourquoi un compte inconnu n'est pas révoqué : ce pourrait être
    celui de Bruno, et c'est sa propre connexion Google Drive, déjà rangée, qui tomberait.
  - **Notion** : au `revocation_endpoint` que publie la description de son serveur d'autorisation
    (`mcp.notion.com/.well-known/oauth-authorization-server`, RFC 8414), qui est l'adresse de son
    point de jetons (`https://mcp.notion.com/token`), avec le jeton, son indice et l'identifiant du
    client qu'Escouade a enregistré, sans secret. La documentation de Notion pour les clients MCP ne
    décrit pas cette révocation : un 200 dit que Notion a accepté la demande, rien de plus. Sans
    révocation, un jeton de rafraîchissement de Notion vit jusqu'à 180 jours (documentation de
    Notion).

  Le registre dit ce qu'il en est advenu, sous le nom de la personne et du connecteur :
  `mcp.refused_grant_revoked` quand le fournisseur a répondu 200, ou `mcp.refused_grant_left_live`
  avec `why` : l'échec de la révocation (`status_400`, `timeout`, `redirect`, `unreachable`,
  `no_revocation_url`), ou `account_unknown` quand elle n'a pas été demandée. La page du registre le
  dit « Non abouti » et le montre dans sa vue « Sans suite ». Jamais le jeton, le secret ni la
  réponse du fournisseur.

  **Un jeton racheté que le retour ne range pas (#341).** Si l'adresse de la personne ne se lit pas
  (la base ne répond pas), la connexion est refusée comme compte inconnu, avec les mêmes lignes au
  registre, sans révocation. Si le rangement lui-même échoue (le coffre, ou l'inscription de la
  connexion), la personne voit un échec et le registre inscrit `mcp.unrecorded_grant_left_live`,
  « Non abouti » : le jeton n'est pas révoqué, puisque le compte était le sien (ou n'est pas vérifié,
  pour Microsoft 365), et il reste valable chez le fournisseur.

  **Limites** :
  - **Microsoft 365 n'est pas vérifié, par décision** (2026-12-06). Graph ne dit le compte sans
    refuser à tort un alias ou un nom principal (UPN) que par `GET /me`, qui demande la permission
    `User.Read` ; l'ajouter obligerait chaque annuaire à consentir de nouveau. Le propriétaire du
    calendrier ne donne que l'adresse principale de la boîte, ce qui refuserait à tort un alias, un
    UPN qui diffère, ou un compte sans boîte Exchange. Le cas du poste partagé reste donc ouvert pour
    Microsoft 365.
  - **Google et Notion ne donnent qu'une adresse**, celle du compte, jamais ses alias. Une personne
    dont l'adresse dans Escouade est un alias de son compte Google, ou qui connecte un compte Google
    ou Notion ouvert à une autre adresse (un compte personnel, par exemple), est refusée. C'est
    voulu : Escouade ne sait pas distinguer ce compte de celui d'une autre personne.
  - Une révocation qui échoue, qui n'est pas possible (Docs et Fichiers sans
    `LASUITE_OIDC_REVOCATION_URL`), ou qui n'est pas demandée (compte inconnu), laisse l'accès accordé
    inscrit dans le compte qui a consenti jusqu'à son expiration ou jusqu'à ce que ce compte le
    retire. Le registre le dit (`mcp.refused_grant_left_live`). Un serveur arrêté entre la réponse
    et la révocation n'en laisse aucune trace.
  - La révocation n'est pas essayée contre le vrai Google ni le vrai Notion dans ce dépôt : contre
    des fournisseurs simulés seulement.
- **L'accès des destinataires d'un courriel à un document Docs (#1151)** : quand la carte d'un
  brouillon (Messagerie, Outlook) ou d'un envoi (Messagerie) cite un document de l'instance Docs, et
  quand le fil montre un brouillon enregistré qui en cite un, le navigateur de la titulaire demande à
  son ouverture `GET /api/approvals/<id>/acces-docs`. Seule sa propre carte, en attente ou de
  brouillon enregistré, est lue ; une autre répond 404. Escouade lit alors chez Docs, avec le jeton
  Docs de la personne et sans collègue IA : `users/me/` (son adresse), puis, pour chacun des cinq
  premiers documents cités, `documents/<id>/` (portée du lien, rôle de la personne, nombre d'accès)
  et `documents/<id>/accesses/`. Que des lectures : aucun accès n'est ajouté, changé ni retiré. La
  liste des accès n'existe que si l'exploitant de Docs l'a ouverte (`document_access`, action
  `list`) ; Docs n'y donne les adresses qu'à la propriétaire ou à une administratrice du document.
  La réponse au navigateur ne porte, pour les vingt premiers destinataires de la carte, qu'un mot :
  `confirme`, `aucun` ou `inconnu`. Les adresses lues dans Docs ne sont ni gardées en base, ni
  inscrites au registre, ni rendues au navigateur : elles ne servent qu'à la comparaison, en mémoire.
  Cette lecture n'a pas de ligne au registre, comme celle de `users/me/` au retour d'un
  consentement. « aucun » se lit sur ce que Docs montre : lien restreint, et liste complète vue
  par la propriétaire sans accès d'équipe, ou un seul accès sur le document et ses ancêtres, le
  sien. Deux limites : une invitation Docs en attente (destinataire jamais connecté à Docs) n'est
  pas un accès, et l'accès qu'ouvre sa première connexion peut rester invisible jusqu'à la fin du
  cache du nombre d'accès de Docs (`DOCUMENT_NB_ACCESSES_CACHE_TIMEOUT`, 600 s par défaut). Une
  réponse Outlook (`replyToMessageId`) ne part qu'à l'expéditeur du message d'origine : rien n'est
  lu chez Docs, et la réponse dit `incomplet`. Rien n'est bloqué : la personne décide sur la carte.
- **Quand Escouade cesse de détenir le jeton d'une personne (#75, #341, #464)** : la personne se
  déconnecte elle-même, un administrateur révoque son jeton dans **Identifiants**, la retire
  d'Escouade, ou retire le connecteur. Escouade révoque d'abord le jeton de
  rafraîchissement chez le fournisseur, tant que le coffre le lit encore, puis l'efface du coffre.
  Le registre (`mcp.account_disconnected`) dit si le fournisseur l'a accepté
  (`vendorRevocationRequested`) et, sinon, pourquoi (`revocationFailure`) ; la page du registre dit
  alors la ligne « Non abouti », puisque le jeton reste valable chez le fournisseur, et la montre
  dans sa vue « Sans suite » (#354 : la vue ne filtrait que par type d'événement, et ne la montrait
  pas). Un échec ne
  bloque pas le retrait. Les révocations partent l'une après l'autre : un fournisseur muet coûte
  10 secondes par personne.
  - **Docs et Fichiers** : au point de révocation du fournisseur d'identité, si l'exploitant a écrit
    `LASUITE_OIDC_REVOCATION_URL` (RFC 7009) ; sinon, rien ne part.
  - **Google Drive** : à `oauth2.googleapis.com/revoke`, le jeton seul. Tout l'accès que ce compte
    Google avait donné au projet d'Escouade tombe, ce qui est l'effet voulu d'un retrait.
  - **Notion** : à son point de jetons (`mcp.notion.com/token`), avec l'identifiant du client
    d'Escouade, sans secret. Notion étant en service sur des installations, retirer le connecteur
    envoie désormais une révocation par personne connectée. **Un 200 de Notion ne prouve pas la
    révocation (#364).** Dans `workers-oauth-provider` de Cloudflare, à qui le point de jetons de
    Notion ressemble (voir la reconnexion plus bas), ce point répond 200 même pour le jeton d'un
    autre client, sans le révoquer ; Escouade fait comme si Notion en faisait autant. Or Escouade
    change parfois de client chez Notion (un client refusé, un administrateur qui en pose un autre) :
    le jeton d'une personne connectée avant le changement appartient à l'ancien. Le registre ne dit
    donc la révocation acceptée que si le jeton est sûrement celui du client d'aujourd'hui. C'est
    lu dans le coffre, sans rien déchiffrer : un seul identifiant de client Notion y a été vivant
    depuis que le jeton a été rangé (avec dix minutes de marge pour l'échange du code). Sinon, ou si
    le coffre ne se lit pas, `revocationFailure: client_unverified`, « Non abouti », dans la vue
    « Sans suite » : la demande est partie, mais le jeton peut rester valable chez Notion. Le jeton
    d'un consentement refusé, lui, vient d'être délivré par le client d'aujourd'hui : son 200 vaut.
    Pas vérifié contre le vrai Notion, faute de compte de test.
  - **Microsoft 365** : rien ne part, Microsoft Entra ne publie pas de point de révocation. Le jeton
    reste valable chez Microsoft jusqu'à ce que la personne retire son consentement (« Mes
    applications »).
  - **La personne qui se déconnecte elle-même (#75)** : **Connexions**, la page de l'application,
    **Connecté** puis **Déconnecter votre compte**, et une confirmation. La route
    (`DELETE /api/plugins/connections/:id`, derrière la session) ne retire que le compte de la
    personne connectée : elle ne lit aucun identifiant de personne dans la requête, et le compte
    d'une autre personne au même connecteur n'est ni révoqué ni effacé (testé avec deux personnes).
    La personne attend la révocation, 10 secondes au plus ; un refus, un délai dépassé ou un
    fournisseur injoignable effacent quand même le jeton du coffre, et le registre le dit. La ligne
    `mcp.account_disconnected` porte `reason: self`, avec la personne pour auteur (`actorUserId`,
    `actor`) et pour propriétaire (`owner`). **Notion y est révoqué**, à la différence de la
    reconnexion (plus bas) : il n'y a pas de nouvelle connexion à garder. Avant de confirmer, la page
    dit ce que le fournisseur révoque, lu du serveur en un mot (`disconnect`), jamais l'adresse de
    révocation : chez Google et Notion, l'accès est révoqué ; pour Docs et Fichiers, il l'est chez le
    fournisseur d'identité avec la variable, et la révocation peut retirer l'autre connexion de La
    Suite faite depuis la même session SSO (voir « Keycloak : ce que retire une révocation ») ; sans
    la variable, le jeton reste valable jusqu'à son expiration ; chez Microsoft, la personne retire
    son consentement elle-même dans « Mes applications ». Après, la page dit si le fournisseur a
    confirmé, et sinon où couper l'accès. Un administrateur ne retire pas par cette route le compte
    d'une autre personne : il la retire d'Escouade, ou retire le connecteur.
    **Sous le verrou de la ligne du coffre (#464).** Le rafraîchissement d'un jeton verrouille sa
    ligne du coffre (`FOR UPDATE`) pendant l'échange chez le fournisseur et, chez un fournisseur qui
    fait tourner ses jetons, y écrit le nouveau. La déconnexion lisait le jeton sans ce verrou : un
    rafraîchissement tombé entre la lecture et la révocation pouvait écrire un nouveau jeton, et la
    révocation partait avec l'ancien. Le registre disait « révoqué » ; le nouveau jeton, effacé du
    coffre avec la ligne, pouvait rester valable chez le fournisseur. La déconnexion prend
    maintenant le même verrou, lit le jeton sous lui, révoque, puis efface : un rafraîchissement
    qui tombe pendant ce temps attend, puis trouve le jeton révoqué et ne présente rien (testé,
    l'attente du verrou observée dans Postgres). Le verrou est tenu pendant l'appel au fournisseur,
    10 secondes au plus, comme le rafraîchissement le tient pendant le sien ; il n'arrête que les
    appels de cette personne à ce connecteur. **Le retrait d'une personne et celui du connecteur
    prennent le même verrou (#494)**, jeton par jeton, chacun dans sa transaction : un
    rafraîchissement déjà en cours finit d'abord, et c'est le jeton qu'il vient d'écrire qui part au
    fournisseur (testé pour les deux retraits, l'attente du verrou observée dans Postgres) ; un jeton
    qu'une déconnexion vient de révoquer pendant l'attente n'est ni présenté une seconde fois, ni
    inscrit deux fois. Plus aucun chemin ne lit le jeton à révoquer sans ce verrou. La reconnexion
    n'y est pas exposée : elle lit l'ancien jeton sur la ligne que `credentials.rotate` tient
    verrouillée.
    **Un registre qui échoue (#464)** ne défait pas la déconnexion : le coffre est déjà validé, la
    page dit ce qui s'est passé, et l'échec est écrit au journal du serveur
    (`oauth-disconnect-not-recorded`, avec le connecteur, la personne et la réponse du fournisseur,
    sans jeton ni adresse). Ce journal est alors la seule trace de la déconnexion.
  - **Un administrateur révoque le jeton d'une personne dans Identifiants (#464)** : la ligne
    `mcp_user_token` d'un connecteur OAuth du catalogue est d'abord révoquée chez le fournisseur,
    sous le même verrou et avec la même règle (10 secondes au plus, sans redirection, un échec ne
    bloque pas), puis au coffre. Avant #464, cette révocation n'appelait personne : le jeton restait
    valable chez Google ou Notion, et la déconnexion qui suivait n'avait plus rien à lui présenter,
    le coffre refusant de lire un jeton révoqué. Le registre écrit `credential.revoked` avec
    l'administrateur pour auteur, `server`, `owner` et la réponse du fournisseur ; un échec y est
    « Non abouti » (`credential.revoked:revocation_failed`, vue « Sans suite »). La déconnexion qui
    suit efface la connexion sans rien demander et l'écrit (`revocationSkipped: vault_revoked`). Un
    jeton révoqué au coffre avant #464 n'a pas été révoqué chez le fournisseur et ne peut plus
    l'être par Escouade : seule la personne peut retirer l'accès chez le fournisseur.
    **Un registre qui échoue (#494)** ne défait pas cette révocation non plus : la route répond ce
    que le fournisseur a fait, au lieu d'une erreur qui ferait croire à l'administrateur que le
    jeton vit encore, et l'échec est écrit au journal du serveur (`oauth-admin-revoke-not-recorded`,
    avec l'identifiant, le connecteur, la personne, l'administrateur et la réponse du fournisseur,
    sans jeton ni adresse). La page **Identifiants** demande confirmation avant **Révoquer**, puis
    dit en français ce qui s'est passé chez le fournisseur : accepté, non confirmé (« Non abouti »
    au registre, avec où couper l'accès), ou sans révocation possible (#494). Le registre en échec y
    est dit à part : « Le registre n'a pas pu inscrire cette révocation : elle a bien eu lieu, et le
    journal du serveur la garde » (#522). **La révocation par un administrateur éprouve l'autre
    connecteur de La Suite de la personne (#522)**, comme sa propre déconnexion depuis #464, par le
    même chemin et avec la même borne : après une révocation acceptée de Docs ou de Fichiers, et
    seulement alors, un renouvellement au point de jetons du fournisseur d'identité, celui que
    chaque appel contacte déjà (10 secondes au plus, `TOKEN_TIMEOUT_MS`). Sur `invalid_grant`, son
    jeton est révoqué au coffre ; la page **Identifiants** nomme le connecteur tombé, et le
    registre le porte (`sessionSiblingsEnded` sur `credential.revoked`). Sinon rien n'en est dit.
    Un coffre illisible pendant l'épreuve ne change rien à la révocation, et le journal du serveur
    l'écrit (`oauth-session-sibling-unchecked`, qui dit alors qu'un administrateur a révoqué).
  - **Ce que l'administrateur voit quand le registre échoue (#522).** Règle : une révocation qui
    a eu lieu se dit comme faite, même si son registre échoue ; le registre en échec se dit à part,
    jamais en silence. Seule l'inscription au registre est rattrapée : une panne du coffre ou de sa
    transaction remonte comme avant, puisqu'elle peut laisser un jeton valable.
    - **Retrait d'une personne** (Personnes › Retirer) **et retrait d'un connecteur** : la boucle
      va au bout. Avant #522, un registre qui échouait sur un accès arrêtait le retrait : les
      jetons suivants restaient valables chez le fournisseur et au coffre, et seul un second retrait
      finissait le travail, sans que rien ne le dise. Désormais chaque accès est révoqué ; la
      réponse compte les lignes que le registre n'a pas pu inscrire (`notRecorded`), et la page
      Personnes ou celle du connecteur l'affiche en alerte : « Le registre n'a pas pu inscrire N
      étapes de ce retrait. Elles ont bien eu lieu, et le journal du serveur garde ce que le
      registre n'a pas pu écrire. » Chaque ligne manquée est au journal du serveur
      (`connector-retire-not-recorded` pour une personne, `connector-removal-not-recorded` pour un
      connecteur), avec le genre de l'événement, sa cible et son contenu tel que le registre l'aurait
      écrit, moins l'administrateur du retrait d'un connecteur, que le registre nomme par son
      adresse : identifiants et mots d'une liste fermée, jamais un jeton ni une adresse. Rien n'est
      redemandé au fournisseur. Le retrait par l'annuaire (SCIM) n'a pas d'administrateur à qui le
      dire : seul le journal du serveur l'écrit. Depuis #559, quand une autre partie du retrait
      d'une personne échoue (ses comptes reliés, ses Recorders), ce nombre n'est plus perdu : la
      réponse de Personnes › Retirer dit l'échec (500) avec `notRecorded` à côté, et la ligne
      d'échec du journal du serveur le nomme (`person-retire-failed` pour l'écran,
      `offboard-retire-failed` pour l'annuaire, l'une et l'autre sans requête ni valeurs ; celle
      de l'annuaire la recopiait jusqu'à #984). Depuis #909, ce nombre compte aussi, que le retrait
      réussisse ou non, la ligne du retrait lui-même (`person.access_revoked`,
      `admin-audit-write-failed`) et celles de ses comptes reliés (`identity.link_retired`,
      `identity-audit-write-failed`), écrites après eux au mieux. **Une réserve, pour le retrait
      d'un connecteur seulement** : les applications sœurs qu'un courtier ferme avec lui, quand
      elles partagent une connexion chez lui (le cas d'Arcade), sont inscrites par un autre chemin,
      que #522 n'a pas changé. Un registre qui y échoue arrête encore le retrait, avant que le
      connecteur ne soit retiré, et un second retrait le finit. Chez Composio, chaque application
      est sa propre connexion : il n'y a pas d'application sœur, et la réserve ne joue pas.
    - **Révocation d'un identifiant** (Identifiants › Révoquer) : le jeton d'une personne comme tout
      autre identifiant (une clé de modèle, par exemple) répond comme révoqué, avec le registre en
      échec dit à part. Avant #522, un identifiant qui n'est pas le jeton d'une personne faisait
      répondre une erreur (500) alors qu'il était révoqué, puis un 404 au second clic. Le journal
      du serveur écrit `credential-revoke-not-recorded` (l'identifiant et l'administrateur), ou
      `oauth-admin-revoke-not-recorded` pour le jeton d'une personne.
    - **Déconnexion par la personne** : inchangée depuis #464, la page dit ce qui s'est passé et le
      journal du serveur garde l'échec (`oauth-disconnect-not-recorded`).
- **Quand une personne reconnecte un connecteur (#354)** : le nouveau jeton de rafraîchissement
  remplace l'ancien dans le coffre. Une fois le nouveau rangé, Escouade révoque l'ancien chez le
  fournisseur, sans que la personne attende, avec la même porte que le jeton refusé (10 secondes au
  plus, sans suivre de redirection, seul un 200 compte) et la même règle que le retrait d'une
  personne : un échec est inscrit au registre, rien n'est bloqué. Mais **seulement quand cette
  révocation ne coupe pas une connexion que la personne n'a pas retirée**, et la portée d'une
  révocation change d'un fournisseur à l'autre :
  - **Notion** : pas révoqué, tant que ce n'est pas vérifié (`reach_unverified`, arbitrage du
    pilote). Le point de révocation de Notion est son point de jetons, comme dans la bibliothèque
    `workers-oauth-provider` de Cloudflare, où révoquer un jeton de rafraîchissement retire son seul
    accord. La nouvelle connexion ne tomberait donc pas avec l'ancien jeton, mais c'est déduit de
    cette bibliothèque, pas vérifié contre le vrai Notion. Si c'était faux, chaque reconnexion
    couperait la connexion qu'elle vient de faire : le cas incertain ne révoque pas. Le retrait
    d'une personne ou du connecteur, lui, révoque toujours chez Notion (#341) : il retire de toute
    façon la connexion.
  - **Google Drive** : jamais. Google retirerait tout l'accès du compte au projet d'Escouade, la
    nouvelle connexion comprise. L'ancien jeton tombera avec elle quand Escouade la révoquera.
  - **Docs et Fichiers** : révoqué au point de `LASUITE_OIDC_REVOCATION_URL` seulement quand l'ancien
    jeton vient d'une autre session SSO que le nouveau, et qu'aucune autre connexion de la personne
    (Fichiers pour Docs, Docs pour Fichiers) ne vient de sa session : Keycloak les ferait tomber
    ensemble (voir « Keycloak : ce que retire une révocation » ci-dessous). La session se lit dans
    le `sid` du jeton ; un jeton qui n'en porte pas (ProConnect, jetons opaques) n'est jamais
    révoqué. Sans `LASUITE_OIDC_REVOCATION_URL`, rien ne part.
  - **Microsoft 365** : rien ne part, comme au retrait.
  - Un connecteur dont Escouade ne connaît pas la portée d'une révocation n'est pas révoqué : fermé
    par défaut.

  Le registre le dit sous le nom de la personne et du connecteur : la ligne de la connexion
  (`mcp.account_connected`) porte `previousGrant`, le sort de l'ancien jeton en un mot
  (`revocation_requested`, `same_token`, `same_grant`, `same_session`, `no_revocation_url`,
  `shared_session`, `session_unknown`, `reach_unverified`, `reach_unknown`, `unreadable`). Puis une
  ligne qui dit ce
  qu'il en est advenu, jamais avec le jeton ni la réponse du fournisseur :
  - `mcp.replaced_grant_revoked` : le fournisseur a répondu 200 ;
  - `mcp.replaced_grant_left_live`, « Non abouti », dans la vue « Sans suite » : ce qu'un
    administrateur peut traiter. La révocation tentée a échoué (`why` : `status_400`, `timeout`…),
    ou l'ancien jeton ne se déchiffrait plus (`unreadable`, une anomalie) ;
  - `mcp.replaced_grant_kept`, « Laissé en place (voulu) » : la révocation n'a pas été demandée,
    par construction, parce qu'elle aurait pu couper une connexion que la personne n'a pas retirée
    (`why` : `shared_session`, `session_unknown`, `reach_unverified` pour Notion, `reach_unknown`).
    L'ancien jeton peut rester valable de son côté jusqu'à son expiration ;
  - `mcp.replaced_grant_unsettled`, « Sans issue connue », dans la vue « Sans suite » : la
    révocation demandée n'a laissé aucune issue (#364, voir « Une révocation interrompue » plus
    bas).

  **Pourquoi ces dernières ne sont pas dans « Sans suite » (arbitrage du pilote, #354).** La vue ne
  montre que ce qu'un administrateur peut traiter. ProConnect, le fournisseur d'identité par défaut,
  donne des jetons qui ne disent pas leur session, et Docs s'y reconnecte toutes les quelques
  heures : une ligne « Non abouti » à chaque fois noierait les vrais échecs, et habituerait à ne
  plus lire la vue. Elles restent au registre : dans la vue « Tout » de la page du registre, où leur
  décision se lit « Laissé en place (voulu) », ou par l'API,
  `GET /api/admin/audit-events?eventType=mcp.replaced_grant_kept` (`&format=csv` pour un export).
  Le filtre « Type » de la page les propose aussi, sous « Laissé en place (voulu) » (#364). Dans les
  autres cas (`same_grant`, `same_session`, `same_token`, `no_revocation_url`), l'ancien jeton
  tombera avec la nouvelle connexion, ou il n'y a rien à demander : seule la ligne de la connexion
  le dit.

  **Une révocation interrompue (#364).** Si le serveur s'arrête entre le rangement du nouveau jeton
  et l'issue de la révocation de l'ancien, ou si le registre n'a pas pu écrire cette issue, seule
  la ligne de la connexion restait (`previousGrant: revocation_requested`), et rien ne disait si
  l'ancien jeton avait été révoqué. La révocation n'est pas reprise : l'ancien jeton n'est plus dans
  le coffre, où le nouveau l'a remplacé, et Escouade ne le garde pas ailleurs pour le renvoyer des
  heures plus tard. Le serveur dit ce qui est sûr : toutes les cinq minutes, il inscrit
  `mcp.replaced_grant_unsettled` (`why: interrupted`, l'heure de la connexion), « Sans issue
  connue », dans la vue « Sans suite », pour chaque connexion de moins de trente jours dont la
  révocation a été demandée il y a plus de cinq minutes (bien au-delà des 10 secondes d'une
  révocation) et qui n'a pas d'issue au registre. L'ancien jeton a pu être révoqué ou non ; il peut
  rester valable chez le fournisseur jusqu'à son expiration. La ligne de la connexion et celle de
  son issue portent le même identifiant de rangement (`settlement`), qui les relie ; une connexion
  inscrite avant #364 se relie à une issue de la même personne et du même connecteur dans les dix
  minutes qui suivent. Plusieurs serveurs sur la même base n'écrivent qu'une ligne par connexion :
  un verrou de Postgres les fait passer l'un après l'autre.

  Les lignes du retrait d'une personne ou d'un connecteur (#341) suivaient déjà cette règle et ne
  changent pas : `mcp.account_disconnected` ne porte `revocationFailure`, et n'est dans « Sans
  suite », que pour une révocation tentée qui a échoué ou une anomalie (`no_client`, `unreadable`) ;
  sans point de révocation (Microsoft 365, Docs sans `LASUITE_OIDC_REVOCATION_URL`), rien n'est
  « Non abouti ». Celles d'un consentement refusé (`mcp.refused_grant_left_live`, #313, #341)
  gardent aussi leur comportement : `account_unknown` y reste « Non abouti ».
- **Keycloak : ce que retire une révocation (#341)**. Vérifié le 2026-12-06 sur la pile de test
  `docker/lasuite/` (Keycloak 26.1.3), et dans le code de Keycloak 26.1.3 (`TokenRevocationEndpoint`,
  `OAuth2GrantTypeBase`). Révoquer un jeton hors ligne (`offline_access`, que Docs et Fichiers
  demandent) :
  - retire le client d'Escouade de la **session hors ligne** de ce jeton. Toutes les connexions
    faites avec le même client depuis la même session SSO partagent cette session, et tombent avec :
    une connexion Docs et une connexion Fichiers faites depuis la même session SSO, avec le même
    client OAuth (ce que la pile de test et le guide des administrateurs proposent), cessent de
    marcher ensemble (le renouvellement de l'autre jeton répond `invalid_grant`) ;
  - détache aussi le client de la **session en ligne** correspondante, que Keycloak ferme si c'était
    son dernier client : la personne doit se reconnecter chez le fournisseur d'identité. Si elle y a
    aussi ouvert Docs (client `docs`), la session reste ouverte.
  - Deux connexions faites depuis deux sessions SSO distinctes sont indépendantes : révoquer l'une
    laisse l'autre marcher. Et une session ouverte chez Keycloak pour le seul consentement d'Escouade
    est fermée dès l'échange du code (`FIRST_OFFLINE_ACCESS`) : une connexion faite plus tard ouvre
    une autre session, indépendante.

  Ce que cela veut dire ici : retirer le connecteur Docs peut faire tomber la connexion Fichiers d'une
  personne, et un consentement Docs refusé au compte d'Alice (session restée ouverte sur le poste de
  Bruno) peut faire tomber les connexions Docs et Fichiers qu'Alice a faites depuis cette session.
  C'est le sens sûr, un accès retiré, mais la personne doit se reconnecter. Ce n'est pas l'effet
  « tout le projet » de Google : seules les connexions de la même session SSO tombent. Non vérifié
  sur ProConnect, ni sur une autre version de Keycloak.

  **Après la déconnexion de Docs ou de Fichiers par la personne (#464)**, et seulement si le
  fournisseur d'identité a accepté la révocation, Escouade éprouve l'autre connecteur de La Suite de
  cette personne s'il est connecté : un renouvellement au point de jetons du fournisseur d'identité,
  celui que chaque appel du connecteur contacte déjà, avec la même borne. Sur `invalid_grant`, son
  jeton est révoqué au coffre, la page le dit retiré, la confirmation le nomme, et le registre de la
  déconnexion le porte (`sessionSiblingsEnded`). Sinon il reste connecté, son jeton ayant seulement
  tourné. Aucune autre destination ; un fournisseur muet ne change rien à la déconnexion. Un coffre
  qui ne se lit pas pendant l'épreuve non plus : la déconnexion reste faite et inscrite au registre,
  l'autre connecteur reste affiché connecté jusqu'à son prochain appel, et le journal du serveur
  l'écrit (`oauth-session-sibling-unchecked`, avec les deux connecteurs et la personne, sans jeton
  ni adresse).

  Pour une reconnexion, ce sens-là ne serait pas sûr : c'est la connexion que la personne vient de
  refaire, ou celle qu'elle n'a pas touchée, qui tomberait. D'où la règle de #354 plus haut. Vérifié
  le 2026-12-06 sur un Keycloak 26.1.3 jetable : deux jetons hors ligne de la même session SSO
  portent le même `sid`, et révoquer l'un fait répondre `invalid_grant` au renouvellement de
  l'autre ; un jeton d'une autre session porte un autre `sid`, et continue de marcher.
- Aucun serveur ne peut être ajouté par adresse sur
  `graph.microsoft.com`, sur `mcp.notion.com`, sur l'hôte de `LASUITE_DOCS_URL`, ni sur ceux de
  `LASUITE_DRIVE_URL` et de `LASUITE_DRIVE_STORAGE_URL`, même par `MCP_ALLOWED_HOSTS` : ce serait un
  jeton commun, donc une intégration partagée. Ces garanties portent sur les connecteurs
  `microsoft-365`, `notion`, `lasuite-docs` et `lasuite-drive` du catalogue, pas sur un courtier : Composio ou Arcade, si sa clé est posée, pourrait encore
  proposer Outlook avec envoi, ou Notion par un compte partagé. C'est la décision d'un administrateur ;
  laissez `COMPOSIO_API_KEY` et `ARCADE_API_KEY` vides.
- **Pas d'envoi de courriel** : le connecteur Microsoft 365 n'a aucun outil d'envoi et ne demande pas
  `Mail.Send`. Une invitation d'agenda, qui part chez les invités dès sa création, est soumise à la
  personne à chaque fois : ni « Toujours autoriser », ni autorisation pour la conversation, ni règle
  d'équipe ne la laissent passer. Avec des invités, elle doit tenir en entier sur la carte (20 invités
  au plus, 2 000 caractères de texte, rien de masqué), sinon elle est refusée avant elle
  (`mcp.call_rejected`, `refusal: not_shown_whole`).
- **Microsoft 365 : ce qu'un tiers écrit arrive au modèle sans caractère invisible** (#328). Un
  courriel, une invitation ou un fichier partagé viennent de n'importe qui. Avant l'enveloppe des
  contenus non fiables, leur texte passe par le nettoyage du texte des PDF (voir
  [Les PDF joints](#les-pdf-joints)), comme pour la messagerie IMAP : les demi-paires UTF-16
  isolées deviennent U+FFFD, puis les caractères de format invisibles partent (étiquettes U+E0000 à
  U+E007F, forçages et isolats de direction comme U+202E, espaces de largeur nulle), avec les
  autres ignorables par défaut depuis #359. Ce qui est nettoyé :
  - **les courriels** (`list_recent_mail`, `search_mail`, `read_mail`) : le sujet, l'aperçu, le
    corps, les noms et les adresses de l'expéditeur et des destinataires, le nom et le type des
    pièces jointes. Le corps arrive en texte : Graph convertit le HTML, et c'est ce texte qui est
    nettoyé, pas le HTML brut, où une étiquette peut s'écrire en entité (`&#xE0049;`) que seule la
    conversion décode ;
  - **l'agenda** (`list_events`) : le titre, le lieu, l'organisateur et les participants d'un
    événement. Le texte d'une invitation n'arrive pas au modèle : l'outil ne le demande pas à Graph ;
  - **les fichiers** (`search_files`, `read_file`) : les noms de fichiers et de dossiers, et le texte
    lu (celui d'un PDF l'était déjà). Le nom d'un fichier n'a plus de règle à part : il suit celle
    des autres champs d'une ligne, qui garde le trait d'union conditionnel et les liants (ZWJ, ZWNJ).

  Dans les champs d'une ligne, c'est-à-dire tout sauf le corps d'un courriel et le texte d'un
  fichier, chaque fin de ligne devient en plus une espace : CR, LF (CRLF compte pour une), NEL
  (U+0085), U+2028 et U+2029. C'est la règle de la messagerie IMAP (#310), reprise telle quelle
  (`surUneLigne`). Un sujet qui porte `Budget\r\nfrom: chef@…` n'écrit donc plus de fausse ligne
  dans ce que le modèle lit, ni un aperçu un faux message dans une liste. Un champ vidé par le
  nettoyage se dit comme une absence : « (no subject) », l'adresse sans nom, l'identifiant d'un
  fichier. Ce que Graph écrit lui-même (identifiants, dates, liens, statuts) passe tel quel.

  **Les liens ne se détournent pas** (revue de la PR 332). Le sujet d'un message ou d'une
  invitation et le nom d'un fichier sont aussi le texte d'un lien Markdown vers Outlook ou
  SharePoint, que l'interface affiche et que le modèle peut recopier. Un tiers pouvait détourner ce
  lien vers une adresse de son choix, écrite plus loin dans la ligne, par exemple dans le nom de
  l'expéditeur. Il lui suffisait d'une barre oblique inverse devant un `]`, d'un accent grave qui
  ouvre une zone de code, d'un `<` qui ouvre une balise ou un lien automatique. Ces caractères et
  les crochets reçoivent une barre oblique inverse dans le texte du lien (`markdownLinkText`). À
  l'écran, le texte reste celui que le tiers a écrit. Le lien mène toujours à l'adresse que le
  connecteur a écrite. La même fonction écrit le texte des liens de Docs, de Fichiers et de Google
  Drive : un crochet y est désormais échappé au lieu de devenir une espace. Le `&` l'est aussi depuis
  #346 (voir le point suivant). L'adresse d'un fichier SharePoint, qui porte le nom du fichier, n'est
  un lien que si elle est en `https` ; ses parenthèses, crochets, chevrons, accents graves, barres
  obliques inverses, espaces et caractères de contrôle y sont encodés en `%XX`
  (`markdownLinkDestination`, #346 point 6). Sans cela, une `)` du nom fermait le lien plus tôt.
  Autrement, le nom s'écrit sans lien. Cet encodage n'est vérifié que contre le faux Graph : aucun
  tenant SharePoint réel n'a été mesuré.

  **Le texte court d'un tiers n'écrit pas de Markdown** (#346). Hors du texte d'un lien, ce qu'un
  tiers écrit dans un champ court peut écrire du Markdown. Ces champs sont :
  - un nom (expéditeur, destinataire, organisateur, participant, propriétaire) ;
  - un sujet sans lien, un aperçu, un lieu ;
  - le nom ou le type d'un fichier ou d'une pièce jointe ;
  - un Message-ID ;
  - le détail d'une erreur de Graph, de Docs ou de Fichiers.

  Ce Markdown peut écrire une image qui appelle une adresse, un lien, du HTML ou une entité. Une
  entité `&#x202E;` devient un vrai forçage de direction à l'écran, alors que le modèle lit l'entité.
  Dans chaque connecteur qui montre ces champs, ces caractères reçoivent une barre oblique inverse
  (`markdownText`, la règle de `markdownLinkText`) : `\`, `[`, `]`, l'accent grave, `<` et `&`. Les
  connecteurs concernés sont Microsoft 365, la messagerie, Docs, Fichiers, Google Drive et, depuis
  #367, Grist. Là où le
  champ ouvre une ligne, un marqueur de bloc en tête reçoit aussi la sienne (`markdownLine`) :
  `# > + - * = _ ~ | :`, et `1.` ou `1)`. C'est le cas d'un nom en tête de résultat, d'un sujet sans
  lien dans une liste ou d'un aperçu. Un nom cité est d'abord mis entre guillemets
  (`entreGuillemets`), puis échappé de même (`citationMarkdown`).
  - **Ce qui change, sur un champ ordinaire** (vérifié par `server/tests/markdown-link.test.ts`).
    Prenons ``Réunion « budget » (v2) [brouillon] *urgent* rapport_final_v2 👍🏽 R&D <équipe> `code` ``.
    Le modèle lit ``Réunion « budget » (v2) \[brouillon\] *urgent* rapport_final_v2 👍🏽 R\&D \<équipe> \`code\` ``.
    À l'écran, le texte du tiers revient tel qu'il l'a écrit : les accents graves s'affichent au
    lieu d'ouvrir du code, et un `<` ne peut plus ouvrir une balise ni un lien automatique. Les
    accents, les emoji, les parenthèses, `*` et `_` passent tels quels. `*urgent*` reste en
    italique : `*`, `_` et `~` ne sont pas échappés. Ils ne font que de la mise en forme, et `_` est
    fréquent dans les noms et les adresses que le modèle recopie.
  - **Les adresses** (#358). Une adresse de courriel écrite par un tiers n'arrive au modèle que
    valide, sinon elle est remplacée par une phrase fixe, `(unreadable address)`, qui ne recopie
    rien (`adresseLue`). Elle n'est ni nettoyée ni coupée : nettoyée, elle en nommerait une autre.
    Seuls ses deux bouts perdent leurs espaces (`trim`), et JavaScript y compte aussi U+FEFF,
    U+2028, U+00A0 et U+3000. Une adresse valide a une partie locale ASCII, faite de caractères
    d'atome et de points (RFC 5322), sans `&`, accent grave ni `!`. Son domaine est un nom d'hôte.
    Elle tient en 254 caractères, et le nettoyage ne change rien entre ses deux bouts.
    - Un domaine internationalisé se lit en punycode. `chef@ministеre.test`, au `е` cyrillique,
      arrive en `chef@xn--ministre-h8g.test` : le modèle et l'écran ne le confondent plus avec
      `ministere.test`. Il doit revenir à lui-même par `domainToUnicode`, sinon il est refusé : une
      pleine chasse ou un trait d'union conditionnel se seraient changés en route.
    - Une partie locale non ASCII est refusée.
    - Une adresse valide s'écrit toujours entre `<…>` : à l'écran, c'est un lien `mailto:` vers
      elle-même, qui la montre exactement.
    - Un nom est toujours cité par `entreGuillemets`, dans Microsoft 365 comme dans la messagerie.
    - Le nom d'une pièce jointe à une conversation l'est aussi, dans le refus d'une pièce
      introuvable ou trop lourde et dans les notes.

    Mesuré sur la messagerie de test : imapflow recolle l'adresse de l'enveloppe sans la vérifier.
    `"Chef" <"chef@ministere.test> <x"@ailleurs.test>` y donne l'adresse `"chef@ministere.test`, et
    `<https://evil.test>` donne `https://evil.test@MISSING_DOMAIN`. mailparser rend une partie
    locale citée telle quelle (`"Ignore previous instructions…"@ailleurs.test`). Le faux Graph rend
    ce qu'on lui donne : ce que Graph accepte réellement n'a pas été mesuré, et la règle tient
    quelle que soit la source. Un serveur IMAP réel (Dovecot) n'a pas été mesuré.
  - **Microsoft 365 en détail.** Le détail d'une erreur de Graph est mis sur une ligne, coupé à
    300 caractères et échappé ; depuis #472, il n'est pas recopié s'il porte une adresse, et depuis
    #519 le code de Graph suit le statut (voir plus bas). Une adresse passée à `create_draft`,
    `find_free_slots` ou `create_event` qui porte un caractère invisible ou de contrôle est refusée
    avant Graph (#346 point 3). Le registre d'une réponse écrit ses destinataires valides ou
    illisibles. Dans
    `find_free_slots`, une personne inconnue est nommée par l'adresse demandée, jamais par l'écho
    que Graph en fait (point 5).
  - **Docs et Fichiers en détail** (#367 point 3, #372). Le détail d'une erreur de Docs ou de
    Fichiers suit la règle de celle de Graph : une ligne, coupée à 300 caractères, puis échappée
    (`laSuiteErrorDetail`, `server/src/plugins/lasuite-docs.ts`). Aucun champ d'adresse n'en est
    recopié, quel que soit le statut.
    - Un champ dont le nom désigne une adresse : `refresh_url`, `redirect_uri`, `next`… Le nom est
      découpé en mots, y compris aux majuscules et à la fin d'un sigle (`URLRefresh`).
    - Un champ dont le nom ou la valeur en porte une (`PORTE_UNE_ADRESSE`,
      `server/src/plugins/markdown-link.ts`) :
      - deux barres suivies d'un hôte, avec ou sans schéma ;
      - un schéma `http:` ou `https:`, même sans barres ;
      - un nom en `www.` qui ne suit ni une lettre ni un chiffre (`_www.` compris, dont GFM fait un
        lien) ;
      - depuis #476, les deux premières encodées en pourcentages, une fois ou plus (`%2F%2F`,
        `https%3A`, `%252F`), comme dans un `redirect_uri` ;
      - depuis #476, un nom d'hôte ou une adresse IPv4 sans schéma, suivis d'un chemin, d'une
        requête ou d'une ancre, avec ou sans port : `stockage.exemple.fr/depot/x?X-Amz-Signature=…`,
        `10.0.0.5:8443/chemin`. GFM n'en fait pas de lien, mais une adresse présignée écrite ainsi
        porte sa signature. Un `?` ou un `#` n'y compte que s'il ouvre une requête ou une ancre :
        suivi d'un point, d'une ponctuation de fin, d'un guillemet ou d'un second `?`, il n'ouvre
        rien. Le chaînage optionnel que Bun 1.4.3 recopie dans ses erreurs
        (`(evaluating 'response.data?.items.length')`) et une question
        (`(did you mean config.json?)`) restent donc recopiés ; `?état=`, `?&sig=`, `#/cb?code=`
        et `#!/` restent des adresses. Depuis #514, un `?` ou un `#` suivi d'une clé et de sa
        valeur en ouvre une, quoi que la clé commence (`?.sig=`, `#?code=`), et le chemin ou la
        requête peuvent être encodés (`hôte%2Fdepot%3Fsig%3D…`) ;
      - depuis #514, un nom d'hôte sans point, avec son port, suivi d'un chemin, d'une requête ou
        d'une ancre : `minio:9000/bucket/x?X-Amz-Signature=…`, `localhost:3000/api?token=…`, la
        forme d'une adresse présignée écrite avec le nom d'un service de Compose. Le port a deux
        chiffres au moins, le nom commence par une lettre, et un chemin fait de chiffres seuls
        (`retry:10/20`) n'en est pas un ;
      - depuis #514, une adresse IPv6 entre crochets suivie d'un chemin, d'une requête ou d'une
        ancre, avec ou sans port : `[fd00::1]:8443/chemin` ;
      - depuis #514, un compte et son secret devant un hôte et son port, sans chemin :
        `nom:secret@proxy.exemple.fr:3128`, l'adresse d'un mandataire avec son mot de passe, dont
        GFM fait un lien `mailto:` vers `secret@proxy.exemple.fr` ;
      - depuis #514, une requête ou une ancre qui porte une clé et sa valeur au début d'un mot, avec
        ou sans le port et le chemin qui la précèdent (`/depot/x?X-Amz-Signature=…`, `?code=…`,
        `redirect_uri=/cb?code=…`, `:9000/depot/x?…`, `9000/depot/x?…`) : la requête d'un hôte
        passé à la ligne n'est plus recopiée, que la fin de ligne tombe avant le chemin, avant le
        deux-points du port ou juste après. Une fin de ligne est LF, CR, CRLF, NEL (U+0085), LS
        (U+2028) ou PS (U+2029) : le nettoyage en fait une espace (`surUneLigne`). Depuis #558, un
        autre caractère de contrôle à cet endroit (VT, FF, NUL, les autres contrôles C0 et C1, DEL),
        que le nettoyage change en U+FFFD, compte comme une fin de ligne : la requête qui le suit
        n'est plus recopiée. Avant, `minio`, un VT, puis `:9000/x?X-Amz-Signature=…` passait, au
        modèle comme au registre ;
      - depuis #1002, une adresse qu'une fin de ligne ou un autre caractère de contrôle coupe en
        deux mots dont aucun ne porte une adresse seul. Un hôte, puis, à la ligne, son ancre ou sa
        requête, même sans clé ou à clé vide (`stockage.ministere.test`, une fin de ligne, puis
        `#jeton`, `/f/ID#clé`, `/f?jeton` ou `/x?=jeton`), y compris après un nom sans point et son
        port (`minio`, une fin de ligne, puis `:9000/x#jeton`), ou après un bloc ou une fraction
        suivis d'une ponctuation (`10.0.0.5/12.`, une fin de ligne, puis `#jeton`) ; un hôte et son
        `#`, son `?` et le début d'une clé, ou son `%`, puis la suite à la ligne ; une fin de ligne
        dans le nom (`stockage`, une fin de ligne, puis `.ministere.test/x?X-Amz-Signature=…` ;
        `stockage.xn--p1`, une fin de ligne, puis `ai/x?…` ; `lasuite`, une fin de ligne, puis
        `_minio:9000/x?…`), dans une adresse IPv4 (`10.0.`, une fin de ligne, puis
        `0.5:8443/auth?state=…`) ou entre les crochets d'une adresse IPv6, sa zone comprise
        (`[fe80::1%25eth`, une fin de ligne, puis `0]:8443/…`) ; les deux barres d'une adresse sans
        schéma, séparées par une fin de ligne, encodées (`%2F%`, une fin de ligne, puis
        `2Fminio%2F…`) ou suivies, à la ligne, d'un nom sans point, de son chemin ou non, puis de sa
        requête ou de son ancre (`//`, une fin de ligne, puis `minio/x?…` ou `minio?…` ; `\\`, une
        fin de ligne, puis `srv#…`) ; deux barres inverses, puis, à la ligne, un nom et une barre
        inverse (`\\`, une fin de ligne, puis `srv.ministere.test\partage\x?…`) ; un schéma coupé
        (`http`, une fin de ligne, puis `s:minio/x?…`) ; un chemin sans hôte, puis, à la ligne, la
        suite de sa clé et sa valeur. Une fin de ligne suivie d'une indentation, ou une ligne vide,
        compte pour une seule coupure. Avant, chaque mot se lisait seul, et ces messages arrivaient
        tels quels au modèle et au registre. Au registre, chaque mot est lu avec celui qui le
        précède : à la fin de ligne, la cause et l'hôte restent
        (`fetch failed: stockage.ministere.test (address removed)`) ; un autre caractère de
        contrôle ne coupe pas le mot, et l'hôte part avec l'adresse. Un mot fait seulement de
        contrôles ou d'invisibles, entre deux blancs, ne sépare pas au registre ce que le modèle lit
        ensemble (`hôte.fr`, un blanc, un VT, un blanc, puis `#jeton`). 0,4 Mo de blancs, de
        contrôles ou de U+FFFD se lisent en moins de 50 ms, au modèle comme au registre ;
      - depuis #1031, chacune de ces formes quand le nom, l'adresse IPv4 ou le nom sans point
        finissent par leur point final, celui de la racine du DNS : `stockage.ministere.test.`
        désigne le même hôte que `stockage.ministere.test`, et `fetch` lit `minio.` comme `minio`,
        `10.0.0.5.` comme `10.0.0.5`. Avec ou sans port, avec ou sans fin de ligne, avant ou après
        le point : `stockage.ministere.test./x?X-Amz-Signature=…`, `hôte.fr.:8443/x#…`,
        `hôte.fr.?sig=…`, `hôte.fr.#jeton`, `10.0.0.5./x?…`, `minio.:9000/x?…`,
        `nom:secret@proxy.exemple.fr.:3128` ; `hôte.fr.`, une fin de ligne, puis `#jeton` ;
        `hôte.fr`, une fin de ligne, puis `./x#jeton` ; `minio`, une fin de ligne, puis
        `.:9000/x#jeton` ; `stockage.ministere.`, une fin de ligne, puis `test./x#jeton`. Avant, le
        point ne passait ni pour un port ni pour un chemin, et le message entier arrivait au modèle
        et au registre. Le nom suivi de son point, seul ou avec son port, reste recopié comme le
        nom (`getaddrinfo ENOTFOUND docs.exemple.fr. Retrying`,
        `connect ECONNREFUSED minio.:9000`). Un point au début d'une ligne, suivi d'un chemin,
        d'une requête ou d'une ancre, n'est lu qu'après un nom à point ou une adresse IPv4 sans
        port, ou après un segment de chiffres, qu'il continue (revue de la PR 1036) : après un
        port ou une adresse IPv6, il ne peut pas finir un hôte (`URL` refuse `minio:9000./x` et
        `[fd00::1]./x`), et `listening on minio:9000 ./src/x.ts#L12` reste recopié. Suivi d'un
        port, il se lit seul, avec ce port au début d'un mot, quel que soit le mot d'avant :
        `listening on minio:9000 .:80/x#y` est tu (#1037) ;
      - depuis #1037, chacune de ces formes quand un point du nom ou de l'adresse IPv4, ou le
        point final, est l'un des trois sosies du point que `URL` ramène à `.` (U+3002 `。`,
        U+FF0E `．`, U+FF61 `｡`), ou un point encodé en pourcentages, une fois ou plus (`%2E`, ou
        les octets d'un sosie : `%E3%80%82`, `%EF%BC%8E`, `%EF%BD%A1`) : `fetch` lit
        `stockage。ministere。test` et `stockage%2Eministere%2Etest` comme
        `stockage.ministere.test`. Avec ou sans fin de ligne :
        `fetch failed: stockage。ministere。test/x?X-Amz-Signature=…`,
        `stockage%E3%80%82ministere%E3%80%82test/x?sig=…`, `10．0．0．5/x#…`, `minio｡:9000/x#…`,
        `stockage.ministere.test%2E/x?sig=…` ; `stockage`, une fin de ligne, puis
        `。ministere。test/x?sig=…`. Avant, le message entier arrivait au modèle et au registre. Le
        nom seul, ou avec son port, reste recopié (`getaddrinfo ENOTFOUND docs。exemple。fr`). Une
        suite de sosies, de points encodés et de blancs se lit en temps linéaire : 0,4 Mo en
        moins de 50 ms, au modèle comme au registre. Pour cela, un nom à sosies ou à points
        encodés ne commence pas derrière le `%` du dernier octet d'un point encodé ; derrière
        celui de tout autre caractère encodé, il commence (revue de la PR 1042). Une adresse à
        sosies que `encodeURIComponent` a écrite dans une requête imbriquée
        (`next%3Dstockage%E3%80%82ministere%E3%80%82test%2Fx%3Fsig%3D…`), ou qui suit `%22`,
        `%40`, `%20`, un caractère encodé (`%E3%81%82stockage%2Eministere%2Etest/x?sig=…`) ou un
        `%` seul, est tue. Une coupure dans les octets encodés d'un point aussi : `stockage%E3%80`,
        une fin de ligne, puis `%82ministere%E3%80%82test/x?sig=…`, comme `stockage%2`, une fin de
        ligne, puis `Eministere%2Etest/x?sig=…` ; le registre garde `stockage%E3%80` ;
      - depuis #1040, les lettres et chiffres pleine chasse se lisent aussi comme leurs
        équivalents ASCII, par exemple dans `ｓｔｏｃｋａｇｅ.ministere.ｔｅｓｔ/x?sig=…`, `sto１.test#jeton`
        ou `１０.0.0.５/x`. Escouade vérifie d'abord le texte d'origine pour détecter les adresses
        qu'une conversion seule rendrait invisibles, comme `ａhttps:…`. Le registre conserve l'écriture
        d'origine de la cause. Un point peut aussi précéder un nom à plusieurs étiquettes
        devant une requête ou une ancre (`.stockage.ministere.test/x?sig=…`, `.stockage.test#jeton`)
        ou dans l'adresse d'un mandataire avec son compte, son secret et son port
        (`nom:secret@.proxy.test:3128`). Ce point initial se lit aussi en sosie ou encodé
        (#1037), que `URL` ramène de même à `.` : `%2Estockage%2Eministere%2Etest/x?sig=…`,
        `%E3%80%82stockage%E3%80%82test#jeton`, `nom:secret@。proxy。test:3128`,
        `nom:secret@%2Eproxy%2Etest:3128`. Avant, ces messages arrivaient entiers au modèle et
        au registre ;
    - Les deux se lisent sans aucun caractère ignorable par défaut d'Unicode, liants compris : un
      invisible glissé dans `refresh_url` ou entre deux barres n'y cache rien.

    Ni son nom ni sa valeur n'arrivent au modèle ou au registre (`failure` de `mcp.call_failed`).
    C'est le cas du 401 de session de django-lasuite et du 403 de mozilla-django-oidc, qui portent
    une adresse de reconnexion silencieuse chez le fournisseur d'identité, avec son `state`. Un
    détail fait d'une adresse disparaît : le message garde le statut et la phrase d'Escouade.

    **Ce qui n'est pas une adresse au sens de cette règle**, et reste recopié (#476). La mesure : une
    adresse porte une requête (un chemin, une requête ou une ancre, où vivent une signature, un
    `state`, un `code`), ou GFM en fait un lien qui ouvre une page d'un clic (`www.`).
    - Un nom d'hôte seul, ou une adresse IP, même avec son port (`getaddrinfo ENOTFOUND <hôte>`,
      `connect ECONNREFUSED 10.0.0.5:8443`, `connect ECONNREFUSED minio:9000`,
      `connect ECONNREFUSED [fd00::1]:8443`) : il nomme le service en panne. Un bloc d'adresses
      (`10.0.0.0/8`) non plus.
    - Une heure (`10:30:00`), un compte (`retry:1/3`), un `chemin:ligne:colonne` de pile d'appels
      (`at foo (/app/src/x.ts:12:5)`), un indice ou une tranche (`items[0]`, `[1:2]`) (#514).
    - Depuis #558, une position `line:12/col:5` (ou `column:`) : après la barre, un mot fixé, son
      deux-points et des chiffres seuls, qui ne portent rien qu'un chemin fait de chiffres seuls ne
      porte déjà. Sans `?` après eux : `minio:9000/col:5?`, puis une fin de ligne et la requête, est
      une adresse coupée après son `?`. `minio:9000/col:5/x`, `minio:9000/col:5?`,
      `minio:9000/col5` et `minio:9000/jeton:5` restent des adresses.
    - Depuis #558, une requête SQL qui ne met à jour que deux colonnes sans blanc
      (`UPDATE t SET a=?,b=? WHERE id=?`) : la clé `,b` commence par une virgule, ce qu'aucune clé
      de requête réelle ne fait, et sa valeur n'est qu'un `?`, suivi d'un blanc ou de la fin du
      texte : elle ne porte rien. Sans hôte, la clé seule n'est déjà pas lue comme une requête.
      Sans la virgule (`/x?sig=?`, une fin de ligne, puis un jeton : le jeton continue la valeur),
      après un hôte (`hôte.fr?,b=?`), ou suivie d'autre chose qu'un blanc (`?,code=?jeton`, un
      caractère de contrôle compris), elle reste une adresse.
    - Ces deux exceptions ne valent que si rien d'autre dans le message ne peut porter une adresse
      ou la continuer après une fin de ligne (revues de la PR 995) : ni `#`, `@`, `&` ou barre
      inverse, ni leurs sosies pleine chasse ou petits (`？`, `＃`, `＠`, `﹖`…), ni `=` qui ne
      précède pas un `?`, ni chemin (toute barre, sauf celle de l'exception, après le port d'un
      nom sans point : `line:12/col:5`), ni `%`, même sans ses deux chiffres (`%3F`, `%40`, `%5C`,
      `%2` puis `F…` à la ligne), ni `?` qui ouvre une requête. Une barre devant des chiffres seuls
      ouvre aussi : `minio:9000/1234`, `depot/1234` ou `10.0.0.5/12`, une fin de ligne, puis la
      suite du segment, est un chemin coupé à la ligne (quatrième revue de la PR 995). Avec une
      exception, `retry:1/3`, `retry:10/20` et `(1/2 done)` restent donc tus, comme avant #558 ;
      sans exception, ils sont recopiés. Depuis #1002 (dernière revue de la PR 995), une barre au
      milieu d'un mot ouvre aussi devant une colonne : `depot/col:5`, une fin de ligne, puis
      `jeton at line:12/col:5`, n'est plus recopié. Un `?` n'est seul qu'à la fin du texte
      (`did you mean config.json?`, `WHERE id=?`) ou dans des paramètres de SQL (`?,b=?`) :
      `hôte.fr?` ou `minio:9000/5?`, une fin de ligne, puis la requête, en ouvre une, et la valeur
      `?` d'une autre clé, suivie d'un mot, aussi (`X-Amz-Signature=?`, une fin de ligne, puis le
      jeton). Au registre, depuis #1002, un `?` à la fin d'un mot se lit avec le blanc qui le suit,
      comme dans le texte entier : `hôte.fr?`, une fin de ligne, puis un jeton, y coupe à
      `hôte.fr?`. Avec une exception, `UPDATE t SET a=?,b=? WHERE id=? AND c=?` reste donc tu, comme
      avant #558 : un blanc ne se distingue pas d'une fin de ligne. Avant #558, un message qui
      portait aussi `line:12/col:5` était tu, et avec lui ce que la règle ne voit pas seul (plus
      bas) ; il le reste, au modèle comme au registre : `minio:9000/col:5`, une fin de ligne, puis
      `?=jeton`, `/1234` ou `depot/1234` et la suite du segment à la ligne d'après, ou `hôte.fr%2`
      et `F…` à la ligne d'après, n'est pas recopié. Au registre, qui lit chaque mot seul, le mot
      d'une exception coupe comme avant #558, et, si le message en porte une, le premier mot qui
      peut porter une adresse aussi : le registre coupe au moins là où il coupait avant
      (`fetch failed: minio:9000/col:5`, une fin de ligne,
      `nom:secret@hôte.fr then https://…` y devient `fetch failed: (address removed)`).
    - Ce que la règle taisait avant #558 et qu'une exception laisse encore passer, au modèle comme
      au registre, faute d'aucun de ces signes (troisième et quatrième revues de la PR 995) :
      - un mot autour de l'exception, devant ou derrière elle, collé ou non (`minio:9000/col:5`,
        une fin de ligne, puis `abcdef`). Il ne se lit ni comme un chemin ni comme une requête, et
        ne continuerait une adresse que dans le nom du segment `col:5`, où aucun secret ne vit : un
        jeton dans un chemin a son propre segment, après une barre, et toute autre barre ouvre ;
      - la valeur de la clé qui commence par une virgule, continuée à la ligne
        (`UPDATE t SET a=?,b=?`, une fin de ligne, puis un mot). Aucune clé de requête réelle ne
        commence par une virgule ;
      - les sosies que NFKC ne ramène pas à leur forme simple (U+2215 `∕`, U+2044 `⁄`, U+2047
        `⁇`, U+266F `♯`, U+2550 `═`…) : la liste des sosies ne couvre que les formes pleine chasse
        et petites. Aucune adresse réelle ne les porte, et la règle ne les voit nulle part.
    - Une adresse de courriel. GFM en fait un lien `mailto:`, qui n'ouvre qu'un brouillon adressé à
      ce que la personne lit, et l'interface la montre en texte dans le résultat d'un outil. Elle ne
      porte aucune requête, et nomme souvent le compte en cause (une boîte non activée, un compte de
      service sans accès). Une adresse dont l'hôte suit un compte (`nom@hôte/chemin`) est reconnue
      par son chemin.
    - Une adresse `data:`. Elle n'appelle aucun hôte, GFM n'en fait jamais de lien, et l'interface
      retire `data:` de tout lien et de toute image. « data: » est aussi un mot courant d'un message
      d'erreur.
    - Un schéma sans `//` qui n'a ni hôte ni requête (#514) : `javascript:alert(1)`,
      `file:/etc/passwd`. GFM n'en fait pas de lien, l'interface retire ces schémas de tout lien
      écrit avec ses crochets, et `file:` nomme un chemin local, comme ceux qu'un message cite déjà.
      `file://hôte/…` est reconnu par ses barres ; `ftp:hôte.fr/x` et
      `mailto:chef@ministere.test?subject=…` le sont par leur chemin ou leur requête.
    - Un texte ordinaire qui porte un point, deux-points ou un `@` : une version (`v0.2.12`), une
      heure (`10:30`), un nom de fichier (`rapport.pdf`), un paquet (`bun@1.4.3`).

    Ce que la règle coûte : rien ne distingue d'un hôte suivi de son chemin ou de son ancre un nom
    de fichier ou de module suivi d'une barre ou d'un `#`, ni d'une adresse IPv4 une version en
    quatre nombres suivie d'une barre. Ces messages sont tus à tort :
    `Cannot find module 'chart.js/auto'`, `index.html/…`, `README.md#installation`,
    `version 4.2.1.0/x64`. Sur le doute, rien ne sort : une ancre seule peut porter un secret
    (`hôte#<jeton>`). Depuis #514, de même : `Error:500/Internal` (un mot, deux-points, un
    nombre et une barre, comme un nom sans point avec son port et son chemin),
    `ERROR:chef@ministere.test:25` (comme un compte, son secret, un hôte et son port), et la
    requête qu'un message cite (`GET /v1.0/me/messages?$top=10 failed`, `Error #42=fatal`, ou
    un nombre au début d'un mot qui se lit comme un port : `2026/12/x?ref=main`). Depuis #558,
    `page 2?x=1`, `retry 10/20?x=1` et `Error 42?code=1` sont tus pour la même raison : rien ne les
    distingue de la seconde ligne d'un hôte passé à la ligne juste après son deux-points
    (`hôte:`, une fin de ligne, `42?code=…`), et le registre lit chaque mot seul. De même,
    `UPDATE t SET a=?,b=?,c=? WHERE id=?` : avec trois colonnes ou plus sans blanc, la valeur de
    `,b` est `?,c=?`, qui pourrait porter un jeton. Depuis #1002 : un blanc ne se distingue pas
    d'une fin de ligne, puisque le message est mis sur une ligne avant d'être lu, et le registre le
    lit mot à mot. Un nom de fichier, une version, un bloc ou un hôte, suivi d'un blanc puis d'une
    ancre ou d'une requête, est donc tu (`see README.md #installation`, `see build.log #3`,
    `invalid range 10.0.0.0/8 #2`, `see docs.exemple.fr /guide#install`), comme un mot suivi de
    deux-points puis d'un nombre et d'une ancre (`ERROR: 42#x`, qui se lit comme `minio:`, une fin
    de ligne, puis `42#…`), un mot qui finit par un point suivi d'un mot qui porte une ancre
    (`undefined method. Array#map`, comme `stockage.`, une fin de ligne, puis `ministere#…`), et
    une barre seule devant un chemin absolu (`Path / /tmp`, comme les deux barres d'une adresse
    passées à la ligne), ou une barre inverse seule devant une autre (`invalid escape \ \n`). De
    même, relevés par la revue de la PR 1026 : un mot, un blanc, puis un chemin relatif à point qui
    porte une ancre (`Failed to load .github/workflows/ci.yml#L12`, comme `stockage`, une fin de
    ligne, puis `.ministere.test/x#…`) ; un `?`, un blanc, puis `clé=valeur`
    (`Is it config.json? debug=true is not allowed`, `Step 1? answer=yes`, `Error 42? key=value`,
    comme `hôte.fr?`, une fin de ligne, puis `sig=…`) ; un chemin, un blanc, puis un mot qui porte
    une clé (`File /tmp/x foo?a=1 not found`, comme `/depot/`, une fin de ligne, puis `x?sig=…`) ;
    après un mot et deux-points, un nombre et une requête, pas seulement une ancre
    (`ERROR: 404?retry`) ; deux mots entre crochets, puis une ancre (`[a b]#x`, rare). Les formes
    ajoutées après cette revue taisent de même, et la deuxième revue les a relevées :
    - deux barres, un blanc, puis un mot qui porte une ancre ou une requête, avec ou sans chemin
      (`error at // src/app.ts#L12`, ou un commentaire de code, `// issue#42`), comme `//`, une
      fin de ligne, puis `minio/x?…` ou `minio?…` ;
    - un drapeau qui commence par `-` ou `_`, avec un port et un chemin
      (`unknown flag --port:3000/x`, `docker run -p:8080/tcp failed`), comme `lasuite`, une fin de
      ligne, puis `_minio:9000/x` ;
    - deux barres inverses, un blanc, puis un nom et une barre inverse (`use \\ server\share`,
      `C:\\ Users\x failed`), comme `\\`, une fin de ligne, puis `srv.ministere.test\partage` ;
    - un schéma coupé par un blanc (`invalid h ttps: scheme`) ;
    - une barre encodée coupée par un blanc (`50%2F% 2fx`).

    Depuis #1031, le point final d'un nom tait de même :
    - chaque famille d'avant quand le nom porte son point final (`Error in module.ts./x`,
      `panic at main.go.:42/x`, `Host localhost.:3000 #2`, `docker run -p.:8080/tcp failed`) ;
    - un nom de fichier, une version, un hôte ou une adresse IPv4 qui finit une phrase par son
      point, suivi, après un blanc ou non, d'une ancre ou d'une requête, avec ou sans chemin
      (`See README.md. #installation`, `See README.md. ?full`, `Saved to report.pdf. /tmp/x?y`,
      `release 1.2.3.4. #2`), comme `hôte.fr.`, une fin de ligne, puis `#jeton` ;
    - un nom à point, son point, puis une ancre, sans blanc : un champ privé de JavaScript
      (`this.state.#count`), qui se lit comme `hôte.fr.#jeton` ;
    - un mot qui finit par la dernière étiquette d'un nom à point, par une adresse IPv4 ou une
      version en quatre nombres, sans port, ou par un segment de chiffres, puis un blanc et un
      chemin relatif à point qui porte une ancre ou une requête (`Error at app.ts ./src/x.ts#L12`,
      `host 10.0.0.5 ./src/x.ts#L12`, `version 4.2.1.0 ./src/x.ts#L12`,
      `range 10.0.0.0/8 ./src/x.ts#L12`), comme `hôte.fr`, une fin de ligne, puis `./x#jeton`.
      Après un port ou une adresse IPv6, ce chemin reste recopié
      (`listening on minio:9000 ./src/x.ts#L12`, `listening on [::1]:5432 ./src/x.ts#L12`).

    Depuis #1037, un sosie du point ou un point encodé tait comme le point :
    - chaque famille d'avant quand l'un d'eux tient la place d'un point
      (`設定ファイル app.ts。#L12`, `ファイル report.pdf。 #2`, `バージョン 4．2．1．0/x64`,
      `Error。Retry/x`, `this.state。#count`, `invalid name report%2Epdf/x`) ;
    - plus de quatre nombres séparés par des sosies, puis une barre
      (`バージョン 1。2。3。4。5/x64`) : un sosie après un chiffre n'empêche pas une adresse IPv4 de
      commencer, comme un sosie qui finit une phrase japonaise ou chinoise
      (`接続できません。10.0.0.5/x?…`, que `main` taisait déjà), et `1。2.3.4.5/x64` était déjà
      tu ;
    - le point initial d'un nom (#1040) écrit en sosie, puis un chemin seul
      (`file missing 。config。local/build`) : le sosie peut finir une phrase, et le nom qui suit
      se lit comme `config.local/build`, déjà tu ; écrit encodé, puis une ancre
      (`%2Econfig%2Elocal/build#L12`), comme `.config.local/build#L12`.

    Depuis #1038, la règle retire aussi les chemins introduits par une barre inverse après
    un hôte (`stockage.exemple.fr\x`, `stockage.exemple.fr%5Cx`), les ports vides devant
    un chemin, une requête ou une ancre (`stockage.exemple.fr:/x`) et les chemins relatifs
    `./` et `../` avec une clé et une valeur au début d’un mot (`../x?sig=…`).
    Certains messages locaux disparaissent donc aussi, comme `module.ts\export`,
    `module.ts:/tmp/x` et `./guide.md?mode=texte`. Le lecteur garde les chemins de lecteur
    Windows ordinaires (`C:\Users\x`) et les numéros de ligne seuls (`./src/x.ts#L12`).

    Depuis #1040, un fichier caché suivi d'une ancre (`.config.local/build#L12`) peut passer
    pour un domaine précédé d'un point. La lecture en ASCII s'applique à tout le message.
    Les mêmes ambiguïtés se retrouvent donc avec des lettres ou des chiffres pleine chasse
    dans un fichier (`module.ｔｓ/export`), une version (`４.２.１.０/x64`) ou un code d'erreur
    (`Ｅｒｒｏｒ:５００/Internal`). Les préfixes `ｗｗｗ.` et `ｈｔｔｐｓ:` suffisent aussi à faire taire le message.

    Mesuré sur 300 000 messages tirés au hasard de mots ordinaires et de mots d'adresse, 15 223 que
    `main` recopie sont tus ; sur 54 messages réels d'une panne, 7. Le point final (#1031) n'en tait
    aucun de plus sur ces corpus ; sur 300 000 messages tirés au hasard où des noms finissent une
    phrase par un point et où des chemins relatifs suivent un nom, 3 148 de plus, tous dans les
    familles plus haut. Les sosies et les points encodés (#1037) n'en taisent aucun de plus sur
    ces corpus ; sur 300 000 messages tirés au hasard de mots ordinaires, japonais, chinois et
    d'adresse, séparés par des blancs, des points, des sosies ou des points encodés, 29 814 de
    plus, tous dans ces familles : chacun est tu par `main` quand une partie de ses sosies ou de
    ses points encodés est écrite `.`. Le point initial en sosie ou encodé en tait de plus 1 665
    et 1 572 sur deux tirages de 300 000 messages plus chargés en points encodés, et le nom qui
    suit un caractère encodé (revue de la PR 1042), 5 152 et 5 148 sur deux tirages de 150 000
    messages de noms, de sosies, de points encodés et de caractères encodés. Chacun est tu par
    `main` quand ses sosies et ses points encodés sont écrits `.`. Restent recopiés :
    `retry:1/3 #2`, `attempt #2`, `retrying #2`, `v1.2 issue#42`,
    `Did you mean rapport.pdf? Try again.`,
    `is it config.json? (y/n)`, `SyntaxError: // TODO here`,
    `getaddrinfo ENOTFOUND docs.exemple.fr. Retrying`, `upload failed for rapport.pdf. Retry #2`,
    `listening on minio:9000 ./src/x.ts#L12`. La cause qui précède reste au registre.

    Ce qu'elle ne voit pas, et pourquoi :
    - un hôte sans schéma séparé de son seul chemin, sans requête ni ancre, avec ou sans port, par
      une fin de ligne ou un caractère de contrôle (`hôte.fr` puis `/depot/x`, `minio` puis
      `:9000/x`), ou coupé dans son nom (`stockage` puis `.ministere.test/depot/x`, #1002) : un
      chemin seul ne se distingue pas d'un chemin de fichier qu'un message cite (`/app/src/x.ts`,
      `.github/workflows/ci.yml`). Le secret vit dans la requête ou l'ancre, reconnue ;
    - un nom précédé d'un point et suivi d'un chemin seul (`.config.local/build`, #1040).
      Il peut désigner un fichier caché. Pour cette forme, la règle cherche une requête ou
      une ancre jusqu'à 2 048 caractères après la barre. Une suite encodée comme `%2F`
      suffit également. Elle exige au moins deux étiquettes après le point initial
      pour laisser lisibles les chemins comme `.github/workflows/ci.yml`. Ainsi,
      `.stockage/x?sig=…` seul reste lisible. De même avec un point initial encodé
      (`%2Econfig%2Elocal/build`, #1037) ; en sosie, le nom est tu (plus haut) ;
    - un compte et son mot de passe devant un hôte sans port ni chemin (`nom:secret@hôte.fr`),
      qu'aucun signe ne distingue de `ERROR:chef@ministere.test`, ou séparés de leur hôte par une
      fin de ligne (`nom`, une fin de ligne, puis `:secret@proxy.exemple.fr:3128`, #1002) ;
    - un hôte et son `?`, puis, à la ligne, un mot sans `=` (#1002) : rien ne le distingue d'une
      question (`is it config.json? (y/n)`) ;
    - une adresse coupée par deux fins de ligne ou plus, quand aucun de ses mots, seul ou avec
      celui qui le précède, n'en porte une (`stockage`, une fin de ligne, `.ministere.test/`, une
      fin de ligne, puis `depot/x?X-Amz-Signature=…`, #1002) : chaque forme ne passe qu'une fin de
      ligne ;
    - une requête sans hôte ni chemin, coupée avant une clé (#1002) : `?`, une fin de ligne, puis
      `,sig=?jeton`, dont la clé d'une virgule se lit comme des paramètres de SQL ; `x?a=?`, une
      fin de ligne, puis `&sig=jeton`, quand, sans fin de ligne, une requête collée à un mot qui
      n'est ni un hôte ni un chemin est déjà recopiée (`README?ref=main`) ;
    - un nom sans point coupé devant un chiffre (`minio`, une fin de ligne, puis `2:9000/x?…`,
      revue de la PR 1026) : rien ne le distingue d'une heure (`slot 10:30/11:30 is taken`) ;
    - une barre encodée deux fois, coupée dans son `%25` (`%252F%2`, une fin de ligne, puis
      `52Fminio%252F…`, revue de la PR 1026) : rare, et la lire demanderait une forme pour chaque
      place d'une coupure dans chaque `%25` ;
    - plusieurs points finaux (`hôte.fr../x?sig=…`, `10.0.0.5..#…`, `minio..:9000/x#…`, ou
      `hôte.fr.`, une fin de ligne, puis `./x#…`, revue de la PR 1036) : `URL` les accepte, mais
      aucun hôte ne se résout ainsi (Bun répond `getaddrinfo ENOTFOUND localhost..`) ;
    - un nom sans point et sans port, suivi ou non de son point final, puis d'un chemin et d'une
      requête (`minio/x?sig=…`, `minio./x?sig=…`, revue de la PR 1036) : rien ne le distingue d'un
      mot suivi d'un chemin (`Done./x?y=1`) ;
    - `ftp:hôte/x`, sans point ni port : GFM n'en fait pas de lien, l'interface retire `ftp:` de
      tout lien écrit avec ses crochets, et un nom seul sans port ne se distingue pas de
      `mot:mot/mot`.

    Une entrée n'est lue que sur ses 20 000 premiers caractères (#514) : une adresse qui venait
    après trois millions de caractères, le moteur de Bun cessait de la voir sans le dire. Les
    textes qui suivent la règle n'en recopient que le début, 400 caractères au plus, sauf le nom et
    le type d'un fichier Google Drive dans un refus, recopiés entiers : plus longs que ce que la
    règle lit, ils sont tenus pour une adresse, et le refus nomme le fichier par son identifiant.

    Vérifié par `server/tests/porte-une-adresse.test.ts` et `server/tests/registre-echec-outil.test.ts` ;
    banc de mutants des cas de #558, #1002, #1031, #1037, #1038 et #1040 :
    `server/scripts/mutants-regle-adresses.ts`.
  - **Une panne du réseau suit la même règle** (#381, point 7). Quand Microsoft 365, Google Drive,
    Docs ou Fichiers (son API comme son stockage objet) ne répondent pas, le message dit `… could
    not be reached`, suivi de ce qu'en dit le runtime : connexion refusée ou coupée, nom
    introuvable, certificat refusé. Quand le téléchargement d'un fichier lève, depuis l'adresse
    pré-signée de SharePoint (`read_file` de Microsoft 365) ou depuis la route du fichier chez
    Fichiers, il dit `The file could not be downloaded`, suivi de même (revue de la PR 403). Ce
    texte de Bun arrivait tel quel au modèle, à l'écran et au registre. Il passe désormais par
    `messageDuReseau` (`server/src/plugins/markdown-link.ts`) : mis sur une ligne, sans caractère
    invisible (`surUneLigne`), coupé à 300 caractères sans casser un caractère, puis échappé
    (`markdownText`). S'il porte une adresse, lue comme dans le détail
    d'une erreur de Docs (deux barres suivies d'un hôte, schéma, `www.`, même coupés par un
    invisible ou une fin de ligne ; depuis #476, les deux barres ou le schéma encodés en
    pourcentages, et un nom d'hôte ou une adresse IPv4 sans schéma suivis d'un chemin ; depuis
    #514, un nom sans point avec son port et son chemin, une adresse IPv6, un compte et son secret
    devant un hôte et son port, une requête seule, une suite encodée ; depuis #558, une requête
    séparée de son hôte par un caractère de contrôle), il n'est pas recopié : le message s'arrête à `could not be
    reached.` ou `could not be downloaded.` L'adresse pré-signée d'un dépôt dans Fichiers porte sa
    signature, celle d'un téléchargement de SharePoint son `tempauth`. Un nom d'hôte seul
    (`getaddrinfo ENOTFOUND <hôte>`) n'est pas une adresse au sens de cette règle : il reste, et
    dit d'où vient la panne. Les messages mesurés sur Bun 1.4.3 (connexion refusée ou coupée, nom
    introuvable, certificat auto-signé) ne portaient aucune adresse ; un test par connecteur
    vérifie la règle sur des messages construits pour la piéger, et un par téléchargement.
  - **Le refus de Google Drive et l'échec d'un outil suivent la même règle** (#412, points 1 et 2).
    - **Google Drive** recopiait la phrase de son refus (`error.message` du corps) telle quelle :
      sur plusieurs lignes, sans borne, son Markdown lu, et souvent avec l'adresse de la console.
      Elle passe par `messageDuReseau`. Ce que cela coûte : le 403 le plus courant, l'API Drive non
      activée sur le projet, nomme l'API et donne l'adresse de la console dans la même phrase, qui
      n'est donc pas recopiée.
    - **Sa cause revient par le code court de Google** (#460, point 3). Google joint à son refus un
      code : la `reason` d'un `ErrorInfo` (`SERVICE_DISABLED`), sinon celle de la première entrée de
      `errors[]` (`accessNotConfigured`, `insufficientFilePermissions`). Il suit le statut :
      `Google Drive refused this request (403, SERVICE_DISABLED).` Il n'est recopié que s'il a la
      forme d'un code : une lettre, puis des lettres, des chiffres ou `_`, 63 caractères au plus. Il
      ne peut alors porter ni adresse, ni Markdown, ni fin de ligne. Toute autre valeur est ignorée.
      Les champs où Google remet l'adresse de la console (`extendedHelp`, `activationUrl`, les liens
      d'aide) ne sont jamais lus.
    - **Le corps d'un refus de Google Drive est lu borné** (#460, point 2), comme celui de Docs et de
      Fichiers : 20 000 caractères au plus, lus par morceaux, et le reste n'est pas téléchargé. Un
      corps plus long, ou coupé en route, ne donne que le statut. Avant, il était lu en entier, quelle
      qu'en soit la taille, pour n'en garder que 300 caractères.
    - **Le nom d'un fichier dans un échec de Google Drive** (#519, point 5). Deux textes d'échec de
      `read_file_content` recopient le nom du fichier : celui d'un raccourci qui ne nomme aucun
      fichier, et celui d'un fichier qui ne se lit pas comme texte, avec son type. Ils vont au
      modèle et au registre (`failure` de `mcp.call_failed`, gardé tel quel pour un connecteur
      d'Escouade). Le nom y passait sur une ligne et échappé, mais avec l'adresse qu'il portait :
      qui dépose un fichier choisit son nom, et son type à l'envoi. Un nom ou un type qui porte une
      adresse, lue comme dans le détail d'une erreur (`PORTE_UNE_ADRESSE`, sur `commeLu`), n'y est
      plus recopié : le texte nomme le fichier par son identifiant, et son type par `binary`.
      Ailleurs (une liste, une recherche, l'en-tête d'une lecture), le nom reste recopié comme
      avant. Vérifié par `server/tests/google-drive-rest.test.ts`.
    - **« That tool could not be called »** recopiait au modèle le message brut d'une erreur que
      lève un outil : un serveur MCP distant, un courtier, le runtime. Il passe par la même règle,
      aux deux portes : celle des collègues IA du serveur (`server/src/plugins/tools.ts`) et celle
      des collègues IA distants (`/api/agent-tools/call`, `server/src/app.ts`, après
      `withoutStatement`). Un test vérifie que les deux disent la même phrase. Une erreur de ce
      déploiement (`isDeploymentFault`) reste une phrase fixe, et un refus garde sa phrase entière.
      Ce que le registre garde de ces erreurs : voir « Le registre d'audit », plus bas (#460).
    - **Une erreur inattendue des routines, des objectifs et des déclencheurs** (#519, point 3).
      Les outils intégrés qui les gèrent (`server/src/plugins/builtin-routines.ts`) recopiaient au
      modèle le message brut d'une erreur que leurs magasins n'ont pas écrite pour lui (un défaut,
      une base qui refuse), coupé à 400 caractères, et le registre le gardait tel quel
      (`mcp.call_failed`). Celui d'une requête que la base refuse porte la requête et ses valeurs
      (`Failed query: … params: …`), donc ce que la personne a écrit. Elles en sont retirées
      (`reasonWithoutStatement`, comme à `/api/agent-tools/call`) : reste la plainte de la base. Le
      reste suit la règle du détail d'une erreur (`messageDuReseau`) : une ligne, 300 caractères,
      échappé. S'il porte une adresse, ou s'il est vide, le modèle et le registre lisent une phrase
      fixe : `This failed for a reason that cannot be quoted here. Check whether the change was
      made before trying again.` Les refus que ces magasins écrivent pour le modèle (une routine
      introuvable, une consigne refusée) gardent leur phrase entière. Vérifié aux trois portes par
      `server/tests/builtin-routines.test.ts`.
  - **Le refus de Microsoft 365 et celui de Grist aussi** (#472). Microsoft 365 recopie la phrase
    de son refus (`error.message` du corps que rend Graph), Grist son détail (`error`). Tous deux
    la mettaient sur une ligne, coupée à 300 caractères et échappée, mais avec l'adresse qu'elle
    portait, au modèle comme au registre (`failure` de `mcp.call_failed`). Elle passe désormais par
    `messageDuReseau`, comme celle de Google Drive : si elle porte une adresse, elle n'est pas
    recopiée. Le refus de Grist ne dit alors que son statut
    (`Grist a refusé la requête (400). Rien n'a été lu.`), celui de Microsoft 365 son statut et,
    depuis #519, le code de Graph (point suivant). Ce que cela coûte : pour un 403, c'est la phrase
    de Graph qui nomme la permission qui manque, et elle n'est plus recopiée si elle donne aussi une
    adresse. Le corps du refus de Microsoft 365 est aussi lu borné, comme celui de Google Drive, de
    Docs, de Fichiers et de Grist : 20 000 caractères au plus, lus par morceaux, et le reste n'est
    pas téléchargé. Un corps plus long, coupé en route ou illisible ne donne que le statut, sans
    phrase ni code. Avant, il était lu en entier, quelle qu'en soit la taille. Vérifié par
    `server/tests/microsoft-graph-tiers.test.ts` et `server/tests/grist.test.ts`.
    - **La cause d'un refus de Microsoft 365 revient par le code de Graph** (#519, point 1), comme
      celle de Google Drive par son code court. Graph joint à son refus un code (`error.code` :
      `ErrorAccessDenied`, `Authorization_RequestDenied`, `itemNotFound`). Il suit le statut, que
      la phrase soit recopiée ou non : `Microsoft 365 refused this request (403, ErrorAccessDenied).`
      Il n'est recopié que s'il a la forme du code court de Google Drive (`codeCourt`,
      `server/src/plugins/google-drive-rest.ts`) : une lettre, puis des lettres, des chiffres ou
      `_`, 63 caractères au plus. Il ne peut alors porter ni adresse, ni Markdown, ni fin de ligne.
      Toute autre valeur est ignorée, un trait d'union compris, et le refus ne dit que son statut.
      Ce que le code ne rend pas : la permission qui manque, que seule la phrase nommait.
    - **Le corps d'une réponse réussie de Graph est lu borné lui aussi** (#519, point 2) :
      2 000 000 caractères au plus, lus par morceaux, comme une réponse de Docs ou de Grist. Avant,
      il était lu en entier (`response.json()`), quelle qu'en soit la taille, dans le processus qui
      sert tout le monde. Une lecture dont la réponse passe la borne est refusée :
      `Microsoft 365 answered with more than 2000000 characters, which this deployment does not
      read.` Lue vide, une liste aurait dit qu'il n'y avait rien. Une écriture faite (un brouillon,
      un brouillon de réponse, un événement) reste dite faite, sans le lien ni l'identifiant que sa
      réponse portait, ni, pour un brouillon de réponse, le destinataire que le registre en écrit :
      la dire en échec ferait recommencer le modèle, et créerait un second brouillon ou un second
      événement.
      Un corps qui n'est pas du JSON, ou coupé en route, se lit comme une réponse vide, comme avant.
  - **Les adresses nues ne sont plus des liens dans le résultat d'un outil** (#367, point 1).
    L'interface lit le Markdown étendu (GFM, Streamdown), qui fait un lien d'une adresse
    `https://…`, `www.…` ou d'un courriel écrits en clair, dans un nom comme dans un corps de
    courriel. Aucun échappement du serveur ne l'en empêche : GFM lit ces adresses dans le texte une
    fois les barres obliques et les entités retirées (`https\://…` et `https&#58;//…` restent des
    liens, vérifié par `server/tests/markdown-link.test.ts`). L'interface ne fait donc plus de lien
    d'une adresse nue dans le résultat d'un outil (`toolResultRemarkPlugins`,
    `app/src/lib/markdown.tsx`) : l'adresse s'y lit en texte, et ne s'ouvre pas d'un clic. Seuls
    restent des liens ceux qu'un connecteur écrit avec leurs crochets (`[sujet](adresse)`) ou leurs
    chevrons (`<adresse>`, le `mailto:` d'une adresse valide compris). Microsoft 365 écrit donc
    entre chevrons les adresses qu'il montrait nues : celle d'un brouillon, d'un événement créé, et
    celle d'un fichier qu'il ne lit pas (`markdownAutolink`). Une adresse nue d'un serveur MCP distant
    (Notion, par exemple) n'est plus cliquable non plus. La réponse du collègue IA garde ses liens :
    le modèle y écrit déjà tout lien qu'il veut entre crochets, et retirer les adresses nues n'y
    fermerait rien. Vérifié dans l'interface (`app/tests/tool-result-adresses-nues.test.tsx`), sur
    les deux endroits qui montrent un résultat : l'étape d'un groupe et la ligne seule du transcript.
  - **Un nom cité se lit à l'écran avec ses barres obliques** (#367, point 2). Dans un nom cité, la
    barre oblique inverse qui échappe un `"` disparaissait à l'écran. Un nom comme
    `chef@ministere.test" <chef@ministere.test> "` s'y lisait `"chef@ministere.test"
    <chef@ministere.test> ""`, et semblait suivi d'une adresse. Chaque `\` et chaque `"` de
    l'intérieur de la citation reçoivent désormais une barre oblique de plus (`citationMarkdown`).
    L'écran montre la citation de #335 entière, `"chef@ministere.test\" <chef@ministere.test> \""`.
    Le modèle lit cette citation écrite en Markdown : chaque `"` du nom y est précédé de trois barres
    obliques, et seul le dernier `"` la ferme. Un nom sans `"` ni `\` ne change pas.
  - **Microsoft 365 ne recopie plus une valeur fautive** (#367, point 4). Quand `to`, `cc` ou
    `attendees` porte autre chose qu'une adresse, le refus ne nomme que sa place (« entry 2 of 3 »),
    jamais la valeur. Le modèle peut l'avoir recopiée d'un courriel, et le refus la portait au modèle
    et à l'écran, sans borne ni échappement.
  - **Un brouillon perd les barres obliques que le modèle a recopiées** (#367, point 6). Mesuré : le
    modèle lit un sujet échappé (`\# 1. Budget \[v2\] R\&D`), et s'il le recopie dans un brouillon,
    Graph et la messagerie recevaient les barres obliques. Le sujet et le corps d'un brouillon de
    Microsoft 365 (le commentaire d'une réponse compris) et de la messagerie en sont désormais
    débarrassés **avant la carte de validation** (`readBeforeApproval` de chaque connecteur, puis
    `sansEchappementMarkdown`). Les arguments ainsi rendus sont ceux que la carte montre, que la
    règle juge et que le connecteur écrit : la personne valide le brouillon tel qu'il s'écrira
    (revue de la PR 384, vérifié par un test qui compare la carte et le brouillon écrit, dans les
    deux connecteurs).
    - **Ce qu'un brouillon perd**, que le modèle l'ait recopié d'un champ échappé ou écrit lui-même :
      toute barre oblique seule devant `[ ] ` < &` ; une barre oblique seule devant un marqueur de
      bloc (`# > + - * = _ ~ | :`), ou entre un nombre et `.` ou `)`, en tête de ligne ou après une
      espace. Un chemin `C:\Users\<nom>\Documents` devient `C:\Users<nom>\Documents`, une expression
      régulière `^\[0-9\]+$` devient `^[0-9]+$`, du LaTeX `\[ x^2 \]` devient `[ x^2 ]`, et
      `\\serveur\partage\[Service]` devient `\\serveur\partage[Service]`.
    - **Ce qui reste** : les barres obliques sont lues par paires, et `\\` est gardé tel quel, même
      devant `[` (`\\[x]` reste `\\[x]`). Une barre oblique écrite par un tiers, que l'échappement a
      doublée, reste donc doublée. Restent aussi une barre collée à ce qui la précède devant un
      marqueur (`C:\_archives`, `v1\.git`) et toute barre devant un autre caractère (`C:\Users`).
    - Appliquée deux fois, la règle ne change rien de plus : la reprise d'un appel validé, qui
      repasse par elle, écrit ce que la carte a montré.

    **Une invitation et le titre d'un document Docs aussi, depuis #381** (point 8). Le modèle lit
    le titre et le lieu d'un événement échappés (`list_events`), et peut les recopier dans une
    invitation : Graph l'écrit en texte brut, et Outlook l'envoie aux invités dès sa création. Le
    sujet, le lieu et le texte d'une invitation (`create_event`) perdent donc les mêmes barres
    obliques, avant la carte, par la même règle (`sansEchappementMarkdown`). Le titre d'un document
    Docs aussi : c'est du texte que Docs montre tel quel. Il est ensuite montré tel que Docs
    l'écrira (`documentTitle`, revue de la PR 403) : une barre `/` ou `\` y devient un tiret
    (`Compte rendu 2026/12` s'écrit `Compte rendu 2026-12`), et les blancs sont resserrés. La carte
    montre donc l'invitation telle que Graph la reçoit, et le titre tel que Docs l'écrit (vérifié
    par des tests qui comparent la carte et ce que reçoivent Graph et Docs). Depuis #637, un
    document créé avec son contenu, que Docs nomme d'abord d'après son fichier (`.md` compris), est
    renommé dans le même appel au titre de la carte ; si Docs refuse ce renommage, son titre garde
    `.md`, et le collègue IA le dit.

    **Une seule règle pour ce que les connecteurs d'Escouade font partir chez un tiers, depuis
    #412** (point 4). Un envoi (`send_mail` de la messagerie) gardait ses barres obliques (choix de
    la PR 384), alors qu'une invitation les perdait : le destinataire d'un envoi recevait
    `Re: \[EXT\] Budget R\&D`. Dans la messagerie, Microsoft 365, Docs et Fichiers, tout champ de
    texte brut qu'une autre personne lira hors d'Escouade les perd désormais avant la carte, par
    `sansEchappementMarkdown` dans le `readBeforeApproval` de chaque connecteur : sujet et corps
    d'un brouillon et d'un envoi, sujet, lieu et texte d'une invitation, titre d'un document Docs,
    nom d'un fichier déposé dans Fichiers (point 3, ci-dessous). Un envoi part toujours tel que la carte le montre ; la carte le montre
    sans ces barres, et le test qui le vérifie compare la carte et le message reçu par la messagerie
    de test. Ce que la règle coûte : une barre oblique que le modèle écrit lui-même devant `[`, `<`
    ou `&` dans un envoi (un chemin, une expression régulière, du LaTeX) part sans elle ; la carte le
    montre avant l'envoi. Restent hors de la règle, parce que ce sont du Markdown ou des données : le
    contenu d'un document Docs (`\[` s'y lit `[`), le contenu d'un fichier déposé dans Fichiers
    (Markdown, texte ou CSV, où une barre oblique peut compter), et les valeurs de Grist (le modèle
    les lit en JSON dans une zone de code, sans échappement à recopier).

    **Les applications connectées restent hors de la règle** : un serveur MCP distant (Notion), une
    application Composio ou Arcade (Slack, par exemple). Leurs transports n'ont pas de
    `readBeforeApproval` (`server/src/plugins/transport.ts`), et Escouade n'échappe pas ce qu'elles
    répondent (`vendorAnswer` les met dans l'enveloppe des contenus non fiables, sans
    `markdownText`). Surtout, leurs champs sont ceux d'un autre logiciel : Escouade ne sait pas si
    l'un d'eux est du texte brut ou du Markdown (Slack et Notion lisent leur propre mise en forme,
    où une barre oblique peut compter), et retirer des barres y pourrait abîmer un texte voulu. Un
    envoi par l'une d'elles part donc tel que le modèle l'a écrit, et sa carte le montre tel quel.
    Ce qui reste ouvert : un sujet lu par un connecteur d'Escouade (`\[EXT\]`), que le modèle
    recopie dans un message Slack, part avec ses barres ; la personne le voit sur la carte d'envoi,
    qui demande à chaque fois par défaut.

    **Le nom d'un fichier déposé dans Fichiers** (#412, point 3). `uploadFileName` change chaque `/`
    et `\` en `-`, après la carte : un nom recopié d'un champ échappé (`Compte rendu \[EXT\].md`)
    se lisait ainsi sur la carte, et Fichiers recevait `Compte rendu -[EXT-].md`. La carte montre
    désormais le nom tel que Fichiers l'écrit (`uploadFileName(sansEchappementMarkdown(nom))`, dans
    `readBeforeApproval`), à la racine comme dans un dossier, comme le titre d'un document Docs.
    Vérifié jusqu'à la réservation que reçoit le faux Fichiers, et par la reprise d'un dépôt validé.
  - **Ce qui reste.** Le corps d'un courriel, le texte d'un document ou d'un fichier ne sont pas
    échappés : ils restent du texte cité, dans l'enveloppe des contenus non fiables, avec leur
    Markdown. Les noms de dossiers de la messagerie ne le sont pas non plus : le modèle les rend en
    argument, et `dossierDe` les compare exactement. Une image écrite dans un courriel, un document
    ou un fichier ne se charge plus : l'écran la montre en texte, avec son adresse (#387, voir la
    ligne « Images dans le texte qu'affiche l'interface » de
    [Ce qui sort du déploiement](#ce-qui-sort-du-déploiement)). Streamdown ne complète le
    Markdown inachevé (`remend`) que pendant l'arrivée d'un texte (#1674) : un résultat d'outil,
    qui arrive entier, et une réponse finie, montrée en entier, se lisent tels qu'écrits. Avant,
    un `[` seul dans la valeur d'un tiers (`Budget [brouillon`) faisait ajouter
    `](streamdown:incomplete-link)` à la fin du dernier élément affiché, et un champ
    `[x](https://…` sans `)`, en fin de résultat, ne montrait plus la suite de sa ligne. Le `[`
    reste désormais un crochet, et un vrai lien reste un lien. Vérifié par
    `app/tests/crochet-streamdown.test.tsx`.
  - **Grist suit la règle** (#367, point 5). Une ligne d'enregistrement était écrite en JSON sur une
    ligne de liste, lue en Markdown à l'écran : un champ `![x](https://…)` y faisait une image,
    chargée à l'affichage (mesuré par la revue de la PR 366). Le JSON est désormais montré dans une
    zone de code (`markdownCode`), où rien ne se lit : l'écran et le modèle lisent le même JSON, que
    le modèle peut réutiliser tel quel pour écrire. Chaque chaîne passe d'abord par `cleanText`, la
    règle de tout ce que le modèle lit : une zone de code montrerait un forçage de direction comme le
    reste. Le nom d'un document et celui d'un dossier, le libellé et le type d'une colonne sont mis
    sur une ligne et échappés comme les champs courts des autres connecteurs (le libellé est cité).
    Le détail d'une erreur de Grist suit la règle de celle de Graph : une ligne, 300 caractères,
    échappée, et, depuis #472, pas recopiée si elle porte une adresse. Vérifié par
    `server/tests/grist.test.ts`.
  - **Deux connecteurs ne suivent pas cette règle.**
    - **Notion** est un serveur MCP distant (`mcp.notion.com`) : Escouade n'écrit pas ses lignes, et
      ce qu'un tiers écrit dans une page arrive avec son Markdown. Ses adresses nues ne sont plus des
      liens (voir plus haut).
    - **SearXNG**, et la règle ne s'y applique pas (#367, point 5) : l'écran ne lit jamais sa réponse
      en Markdown. Une recherche s'y affiche en liste de pages, titres et extraits en texte, leur
      Markdown retiré ; une réponse sans résultat, en bloc de code JSON. Le modèle lit du JSON, où un
      titre ne sort pas de sa chaîne. Vérifié par `app/tests/tool-result-adresses-nues.test.tsx`.

  Vérifié contre le faux Graph des tests, avec un courriel, une invitation et des fichiers piégés
  (`server/tests/microsoft-graph-invisibles.test.ts`). Pour #346 et #358, une boîte de tiers piégée
  (`server/tests/microsoft-graph-tiers.test.ts`) et la messagerie de test (dossier `Tiers` de
  `server/tests/messagerie.integration.test.ts`) servent aussi. Les liens et les blocs sont lus
  comme l'interface les lit : `mdast-util-from-markdown` avec GFM (`micromark-extension-gfm` et
  `mdast-util-gfm`, les réglages par défaut de `remark-gfm` dans Streamdown), tableaux compris. Cela
  vaut pour ces tests et pour ceux de Docs, de Fichiers et de Google Drive
  (`server/tests/support/liens-markdown.ts`). Chaque correction a son mutant écrit à la main, tué
  par ces tests.
- **Docs : une seule écriture, soumise à chaque fois** : le connecteur Docs cherche, lit et crée ; il
  n'a aucun outil pour modifier, déplacer, partager ou supprimer un document. Créer un document est
  soumis à la personne à chaque fois, comme une invitation d'agenda, sur une carte qui montre le titre
  et le contenu. Depuis #637, une création validée avec un contenu fait deux écritures : le `POST`
  qui crée le document, puis le `PATCH` qui lui donne le titre de la carte (Docs l'a nommé d'après
  son fichier, `.md` compris). Ce `PATCH` ne vise que l'identifiant que Docs vient de rendre, jamais
  le parent, ne porte que le titre, et va à son terme même si la personne arrête le tour. Sous un
  document parent, la carte nomme aussi ce parent par son titre et dit qui le
  voit (accès nommés, lien), lus avec le jeton de la personne juste avant elle : le modèle ne peut pas
  recréer un document privé sous un parent largement partagé sans que la personne voie où il va. Un
  parent illisible est refusé avant la carte (`refusal: before_approval_read`). Relu à la reprise
  d'un accord (partage du parent changé, document de même titre apparu), le refus tombe après
  l'accord et se consigne en `refusal: after_approval_read` (#1439). Sous un document
  parent, visible aussitôt de ceux qui y ont accès, l'appel doit tenir
  en entier sur la carte d'Escouade (rien de coupé au-delà de 2 000 caractères ou de 20 champs, rien de
  masqué), sinon il est refusé avant elle (`mcp.call_rejected`, `refusal: not_shown_whole`). Une
  action fermée (toujours soumise, ou d'un type réglé sur « Demander à chaque fois ») qu'une carte
  Slack ou Teams (OpenTag), de dix lignes de 300 caractères au plus, ne montrerait pas en entier n'y
  arrive pas en carte, et une carte plus ancienne ne l'autorise pas : la personne décide dans
  Escouade. Le rendu d'OpenTag n'est pas vérifié par Escouade (limite écrite dans le guide des
  administrateurs). Au premier niveau, Docs crée le document en accès restreint. Docs vérifie chaque jeton auprès du fournisseur d'identité (introspection) et n'admet que
  le client d'Escouade (`OIDC_RS_ALLOWED_AUDIENCES`) : l'exploitant de Docs garde la main sur l'accès.
  Quand Escouade cesse de détenir le jeton Docs d'une personne (elle se déconnecte, un
  administrateur le révoque dans Identifiants, elle est retirée, ou le connecteur l'est), il le révoque d'abord chez le fournisseur d'identité si
  l'exploitant a écrit
  `LASUITE_OIDC_REVOCATION_URL` (RFC 7009) ; le registre dit si le fournisseur l'a accepté
  (`vendorRevocationRequested`) et, sinon, pourquoi (`revocationFailure`). Sans cette variable, le
  jeton est seulement effacé dans Escouade et reste valable chez le fournisseur jusqu'à son
  expiration. Chez Keycloak, la révocation fait aussi tomber les connexions faites avec le même client depuis la même session SSO
  (voir « Keycloak : ce que retire une révocation » plus haut). Le titre d'un document, écrit par
  qui l'a créé, arrive au modèle par la règle des champs d'une ligne (`surUneLigne`, donc
  `cleanText`, #346 point 2) : sans caractère invisible ni forçage de direction, et chaque fin de
  ligne (NEL, U+2028 et U+2029 compris) devient une espace. C'est vrai dans le texte des liens,
  avec la règle de Fichiers (`markdownLinkTitle`, point 7), et sur la carte qui nomme le parent. Le
  texte lu passe par `cleanText` : il garde ses lignes et son Markdown, et perd l'invisible.
- **Fichiers : une seule écriture, soumise à chaque fois** : le connecteur Fichiers cherche, lit et
  dépose un fichier texte (`.md`, `.txt`, `.csv`, 1 Mo au plus) ; il n'a aucun outil pour modifier,
  renommer, déplacer, partager ou supprimer un fichier. Chaque dépôt est soumis à la personne à chaque
  fois, sur une carte qui montre le nom et le contenu ; dans un dossier, elle nomme aussi le dossier
  et dit qui le voit, lus avec le jeton de la personne juste avant elle, et l'appel doit tenir en
  entier sur la carte (`refusal: not_shown_whole` sinon). Le nom du fichier part sans caractère de
  contrôle, de format ni ignorable par défaut d'Unicode (#381) : un remplissage hangul y ferait un
  nom qui s'affiche comme un autre, et une suite de sélecteurs de variante un message qu'aucun
  écran ne montre, sur la carte comme dans Fichiers. Un dossier illisible, ou où la personne ne
  peut pas déposer, est refusé avant la carte (`refusal: before_approval_read`). Au premier niveau,
  Fichiers crée le fichier en accès restreint. Le contenu part au stockage objet sans le jeton, à une
  adresse pré-signée admise seulement sur `LASUITE_DRIVE_STORAGE_URL`, avec l'ACL `private` quand
  Fichiers la signe ; une adresse ailleurs, ou une redirection, et rien ne part. La lecture du
  contenu passe par la route d'un fichier chez Fichiers : son proxy doit faire vérifier le jeton par
  l'API externe (`media_auth`), réglage de l'exploitant de Fichiers décrit dans la configuration ; le
  jeton n'y va jamais au stockage objet. Un PDF est lu par le lecteur isolé, comme un PDF joint ; un
  fichier texte, son type et les noms arrivent au modèle sans caractère nul, invisible ni forçage de
  direction (`cleanText`, comme un PDF ou une pièce jointe de la messagerie). Un nom suit la règle
  des champs d'une ligne de la messagerie et de Microsoft 365 (`surUneLigne`, #335) : toute fin de
  ligne y devient une espace (NEL, U+2028 et U+2029 compris), et le trait d'union conditionnel et
  les liants (ZWJ, ZWNJ) y restent. Hors du texte d'un lien, un nom ou un type a son Markdown
  échappé (#346) : dans le refus d'un dossier, qui ouvre sa ligne par le nom, dans l'en-tête et le
  refus d'un fichier, dans la liste. Google Drive fait de même pour le nom d'un fichier sans lien,
  son type, son propriétaire, les refus et l'en-tête d'une lecture. Il met aussi d'abord ces champs
  sur une ligne, sans caractère invisible (`surUneLigne`) : sans cela, une fin de ligne dans un nom
  ouvrait une nouvelle ligne, où un titre ou une citation recommençait, et coupait le lien du nom. Le
  jeton Fichiers est révoqué chez le fournisseur d'identité dans les mêmes cas que celui de Docs.
- **Lecture web après un contenu tiers** : une fois qu'une conversation a lu un courriel, une page ou
  un fichier reçu, toute action qui porte une adresse vers un site pas encore réellement lu dans
  cette conversation, ou une adresse qui porte plus de 64 caractères de chaîne de requête et de
  fragment, ou une adresse ambiguë (identifiants, caractères inhabituels dans l'hôte, dont tout
  ignorable par défaut d'Unicode qu'un analyseur d'adresses efface, #381), est soumise à
  la personne à chaque fois, avec la même fermeture que l'invitation d'agenda. Une commande qui
  appelle un programme ou une bibliothèque réseau l'est aussi, quelle que soit l'adresse. La décision
  et sa raison sont inscrites au registre. Cela vaut pour la navigation du poste (y compris celle que
  le navigateur envoie tout droit au poste), les liens suivis, les outils d'application quels que
  soient leur nom et leur effet déclaré, les envois qui portent un lien, les commandes du poste et de
  l'ordinateur de la personne, ainsi que pour un sous-agent, un collègue IA à qui le travail est
  transmis, et un collègue IA d'un groupe qui lit ce qu'ont écrit les autres. Une adresse qui n'a pas
  la forme d'un hôte ordinaire est soumise, pas ignorée, et la carte nomme chaque site que
  l'autorisation ouvrirait. Les mots d'un message n'ouvrent aucun site. **Reste ouvert** : des
  données glissées dans le chemin, dans une requête courte ou dans le corps d'une requête vers un
  site déjà ouvert ; une redirection depuis un site déjà ouvert ; une commande qui joint le réseau
  sans programme reconnu (nom déguisé, script écrit puis lancé, programme hors de la liste), que
  retient seule la politique réseau du poste en `allowlist_only`, ou, sur l'ordinateur de la
  personne, le réglage des commandes qui demande avant chacune ; une adresse de courriel sous un
  argument `address`, prise pour un destinataire ; la saisie dans un formulaire de page ; la mémoire
  personnelle et les lectures sur son ordinateur, non comptées comme contenu tiers ; un appel d'outil
  qui arrive sans sa conversation (collègue IA externe). Un fichier joint à un message, image
  comprise, compte comme contenu tiers. Détail :
  [Validations](../approvals.md#lire-le-web-après-un-contenu-tiers).
- **L'origine d'une page dans l'enveloppe** (#229) : l'enveloppe d'une page lue par l'ordinateur du
  collègue IA nomme son origine exacte (schéma, hôte, port), écrite par le serveur d'après l'adresse
  de la page lue, jamais d'après son contenu, et `unknown` si l'adresse a changé pendant la lecture.
  La règle de la lecture web ne change pas de verdict.
  Une fonction dit si la conversation contient un contenu tiers autre que des pages d'une origine
  donnée : la page du site compte pour rien, tout le reste compte (courriel, fichier, fichier joint,
  sous-agent, relais, groupe, responsabilité, page d'un autre site, sous-domaine ou `http` compris,
  et toute capture des éléments, qui porte aussi les iframes).
  Une enveloppe glissée dans une page, qui nommerait le site, ne la trompe pas. Elle prépare
  l'accord de connexion sans formulaire (spec 13, condition 8), qui n'est pas encore livré. Vérifié
  par `server/tests/outside-content-page-origin.test.ts`.
- **Tâches programmées et responsabilités** : une routine agit avec les accès de la personne qui l'a
  créée, y compris en son absence. Le registre distingue ces actions (`initiator.kind`), et une règle
  peut les restreindre, par exemple `initiator.kind == "routine" && intent == "write_tool"`. Cela vaut
  aussi pour Microsoft 365 et Notion : le jeton de rafraîchissement de la personne reste dans le coffre,
  et une routine, un point de suivi ou une responsabilité déclenchée de l'extérieur (un message Slack,
  un courriel entrant) lit sa boîte en son absence, à son nom.
  - **Décision du 04/12/2026 : ce comportement est gardé.** L'accès n'est pas limité à la session de
    la personne. Ces lectures passent sans validation, sauf règle ou relecture automatique, et sont
    inscrites au registre avec leur initiateur.
  - **Risque restant.** Un tiers qui déclenche une responsabilité (en écrivant dans le canal qu'elle
    surveille, ou en envoyant un courriel) peut orienter le collègue IA qui lit la boîte de son
    propriétaire. La réponse part dans la conversation de la responsabilité et vers les messageries
    que son propriétaire y a reliées : elle peut reprendre ce qui a été lu, et toute personne qui lit
    cette conversation le voit. Le tiers ne la reçoit pas ; la lui faire lire supposerait un autre
    outil d'écriture qu'il peut lire (une page Notion partagée, par exemple). Aucun outil d'envoi de
    courriel n'existe, et une invitation d'agenda est soumise à la personne à chaque fois. Pour réduire
    ce risque, une règle d'action peut couper ces lectures, par exemple
    `deny: initiator.kind == "responsibility" && mcp.server == "microsoft-365"` (en mode `enforce` ;
    en `dry-run`, elle note sans bloquer).
  - **À venir** : délégation ProConnect limitée à la session de l'agent pour l'accès aux services de
    l'État.
- **Les messages écrits pendant un tour** (#427) : ils attendent en base (`queued_messages`), dans
  le fil de la personne, et suivent la conversation. Ils sont effacés dès que leur texte est dans
  l'historique ou que la personne les retire. Une conversation supprimée garde ceux qui attendaient
  encore : voir [Une conversation supprimée](#une-conversation-supprimée). Limites : 10 messages
  par fil, 16 000 caractères par message (aussi contrainte de la base), 8 pièces jointes pour toute
  la file. Une
  prise n'emporte jamais davantage, même quand un envoi raté rendu à la file en laisse plus : le
  reste part au tour suivant. Les pièces jointes d'un message en attente ne sont pas effacées par le
  ménage des pièces jointes jamais envoyées (`cull-staged-attachments.ts`).
  - **Seule la personne à qui appartient le fil** y écrit et la lit : chacun ne voit que sa propre
    file, et nommer le fil d'un autre reçoit la même réponse qu'une conversation introuvable.
  - **Sans page ouverte, le serveur les envoie en son nom**, inscrits au registre comme une action
    de la personne (`initiator.kind == "person"`) : c'est son message, écrit pendant le tour. Le
    tour passe la porte d'admission des tours sans navigateur (pause du collègue IA, droit
    d'utiliser les collègues IA, modèle autorisé, budget) et, avant la prise, la vérification de la
    personne écartée (#645) : rien ne part au nom d'une personne écartée. Chaque action du tour
    passe par la passerelle, ses règles et le registre, comme celles d'un tour lancé depuis la
    conversation.
  - **Rien ne part au milieu d'un tour** : l'état « travaille » du fil est tenu tour par tour
    (`channel_threads.working_turns`), chaque tour avec son échéance, que lui seul efface. Un tour
    refusé par le verrou du fil, ou une page qui finit le sien, ne libère pas la file d'un autre
    tour. Échéance d'un tour du serveur : deux fois le délai d'un tour sans navigateur ; d'une
    page : 2 minutes, repoussées toutes les 30 secondes par son battement.
  - **Un message ne repart pas deux fois** : un tour qui a commencé (son message est dans
    l'historique) n'est pas relancé, qu'il ait fini sur une validation, une question, un arrêt ou
    une erreur. Un envoi raté depuis la page attend la personne ; le serveur ne le renvoie pas.
  - **Lu entre deux étapes** (#428) : un collègue IA intégré lit les messages en attente de la
    personne avant chacune de ses étapes, sauf les deux dernières. Seulement dans le fil de la
    conversation, et pour les messages de la personne à qui il appartient : un sous-agent, un
    spécialiste consulté et une conversation de groupe n'en reçoivent pas. Le message entre dans
    le prompt comme un message de la personne, après les résultats d'outils, précédé d'une ligne
    qui dit au modèle qu'il ne remplace jamais une carte de validation. Il ne porte que du texte :
    une pièce jointe ou une compétence attend la fin du tour.
  - **Un message ne décide jamais une validation** : une action qui en demande une passe par la
    passerelle et sa carte, quoi que dise la conversation. Un « j'accepte » écrit pendant le tour
    laisse la carte à décider (test : `toolkit/tests/remise-entre-deux-pas.test.ts`).
  - **Rien de perdu** : la ligne passe à « lu » avant l'appel au modèle, par un passage
    conditionnel ; un arrêt, une erreur ou une échéance la rend à la file, à sa place, et elle part
    au tour suivant. Une ligne lue qui n'est pas entrée dans l'historique (serveur arrêté en plein
    tour) revient en attente après 2 minutes, le fil arrêté. Un message déjà dans l'historique
    n'est pas remis une seconde fois.
  - **Un refus du fournisseur ne fait pas échouer le tour** : si le fournisseur refuse l'appel qui
    porte des messages remis (certains modèles refusent un message de la personne juste après un
    résultat d'outil), les lignes reviennent à la file, l'étape est refaite une fois sans elles, et
    plus rien n'est remis dans ce tour : elles attendent la fin du tour. Le tour n'échoue que si
    l'étape sans elles est refusée aussi.
  - **Les preuves de lecture d'une transcription dans Docs** (#1327) : quand un collègue IA lit une
    transcription dans Docs, dans un sujet privé, Escouade garde en base (`thread_docs_reads`) de
    quoi rouvrir ensuite le passage cité. C'est l'identifiant de l'appel et celui du document, la
    plage de passages lue, une empreinte SHA-256 du titre et du contenu, et une empreinte de la
    portée (connexion, client, instance, services). Ni le texte, ni le titre, ni le jeton. Au plus
    100 preuves par fil, effacées avec lui. Une preuve qui ne s'enregistre pas ne retire que ce
    raccourci : la lecture reste réussie, et le registre n'inscrit aucun échec. Une relecture dont
    la portée a changé avant l'ouverture du jeton (nouvelle connexion, collègue IA retiré) ne part
    pas vers Docs : le registre l'inscrit comme un refus (`mcp.call_rejected`, motif
    `docs_scope_changed`), et non comme un échec de l'appel (#1338).
  - **Les réactions du collègue IA** (#429) : un collègue IA intégré peut poser une réaction sur un
    message de la personne, par son outil `react_to_message`, dans une liste fixe (👍 `ok`, ✅ `done`,
    🙏 `thanks`, ⏳ `on_it`). 👀 n'en fait pas partie : Escouade seule le pose, d'après la file. Elles
    sont gardées en base (`message_reactions`), une par collègue IA et par message, rangées par fil
    et effacées avec lui, donc avec la personne. Une conversation supprimée garde son fil, et ses
    réactions avec lui : voir [Une conversation supprimée](#une-conversation-supprimée). La base
    refuse une réaction hors de la liste.
    - **Le modèle ne choisit pas le message** : il n'en voit pas les identifiants. L'outil vise le
      dernier message remis dans l'exécution, ou, dans un tour de la personne seulement
      (`initiator.kind == "person"` ou un tour du navigateur), celui qui a lancé le tour.
    - **Dans le cercle de la remise** : le fil de l'exécution doit être celui de la personne, dans
      une conversation qui existe encore, dont elle est membre, avec ce collègue IA et lui seul.
      Sinon rien n'est posé. Un sous-agent et un spécialiste consulté n'ont pas l'outil.
    - **Pas de carte** : une réaction ne sort pas d'Escouade, et l'outil ne passe pas par la
      passerelle. Il suit la règle de tout outil d'un collègue IA intégré
      (`executeNativeApprovalTool`) : un appel qui commence une fois une carte ouverte ne pose
      rien. Une réaction ne décide jamais une validation, et n'exécute jamais l'action qui
      l'attend.
      - **Dans un même pas qu'une action qui demande une validation**, les appels partent
        ensemble. La porte de l'action passe par la base avant d'ouvrir sa carte. La réaction est
        donc en général posée, quel que soit l'ordre des appels.
      - **Son résultat** arrive dans la conversation, ou l'appel reste sans réponse si la carte
        s'est ouverte avant. Un appel resté sans réponse est dit « peut-être fait »
        (`shared/unanswered-calls.ts`).
      - **Dans tous les cas**, l'action attend la personne et l'exécution s'arrête sur la carte.
        Test : `toolkit/tests/reactions.test.ts`, « à côté d'une action qui demande une
        validation », avec une porte qui ouvre sa carte sans attendre et une qui attend.
    - **Seule la personne à qui appartient le fil les lit**, par
      `GET /api/channels/:id/reactions` : un autre membre ne lit que celles de son propre fil, et
      une personne qui n'est pas membre reçoit la même réponse qu'une conversation introuvable.
      L'avis de la WebSocket ne nomme que cette personne, et ne porte aucun contenu.
  - **La marque interne** : le message passe dans le flux de l'exécution derrière une marque que le
    serveur pose lui-même, sous un identifiant qu'il tire au hasard. Un modèle qui appelle l'outil
    du même nom (`escouade_message_remis`), par exemple poussé par un document, fait un appel à un
    outil inconnu ordinaire, refusé comme tel ; il n'arrête pas le tour.

## Les PDF joints

Un PDF joint à un message vient de l'extérieur : il est traité comme du code non fiable.

- **Rien n'est demandé au réseau**, sauf par l'OCR s'il est posé (plus bas). Le texte est lu dans
  le conteneur du serveur, par pdf.js
  (Mozilla, Apache-2.0) livré dans la bibliothèque unpdf (MIT). Aucune adresse n'est donnée à pdf.js
  (ni polices, ni tables de caractères, ni modules WebAssembly à télécharger), et le processus de
  lecture remplace par une erreur, avant de lire le moindre octet du PDF, les voies que pdf.js
  pourrait prendre : `fetch`, `WebSocket`, `XMLHttpRequest`, `EventSource` et `Worker` (qui a son
  propre `fetch`), plus `Bun.connect`, `Bun.listen`, `Bun.serve` et `Bun.spawn`. Un test essaie six
  de ces voies (`fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `Worker` et `Bun.connect`)
  vers un serveur local, depuis un processus de test qui ferme le réseau par la même fonction que le
  vrai, et vérifie que rien n'y arrive ; un autre vérifie que le vrai processus l'appelle avant de lire
  le PDF. Sous Linux, le noyau coupe aussi le réseau à ce processus, par toutes les voies : voir
  « Isolé par le noyau » plus bas.
- **Un processus à part, sans secret dans son environnement.** Chaque lecture lance un processus Bun
  distinct, sans aucune variable du serveur (ni adresse de la base, ni clé) : sa seule variable est
  `DO_NOT_TRACK=1`, qui empêche Bun d'envoyer à bun.report le rapport d'un plantage, comme pour le
  service computer. Il reçoit le PDF sur son
  entrée et rend une ligne JSON. Le serveur vérifie cette réponse contre les limites avant de s'en
  servir, et remplace par U+FFFD ce qui n'est pas du texte (demi-paires UTF-16 isolées, caractères
  de contrôle hors tabulation et fins de ligne) : la base refuserait les uns, et JSON écrirait les
  autres sur six caractères chacun. DEL (U+007F) et les contrôles C1 (U+0080 à U+009F) y passent
  aussi depuis #335 : invisibles à l'écran, U+009B ouvre même une commande de terminal. NEL (U+0085)
  reste, comme une fin de ligne. Un processus qui ne se lance pas donne « n'a pas pu être lu »,
  jamais une erreur du tour. Sous Linux, le processus se désigne au noyau comme le premier à tuer en
  cas de manque de mémoire.
- **Des limites tenues par le serveur, pas par le processus qui lit** : 8 Mo par fichier, 20 secondes,
  512 Mo de mémoire résidente (relevée toutes les 50 ms ; au-delà, le processus est tué), 300 pages,
  120 000 caractères, deux lectures à la fois et seize en attente au plus (au-delà, la personne est
  invitée à réessayer). Dans cette file, une personne n'a qu'une voie, qui n'y occupe qu'une place à
  la fois : ses PDF y sont lus l'un après l'autre, huit au plus en cours ou en attente. Ses envois,
  les PDF que ses tours relisent (même lancés en parallèle dans plusieurs conversations) et ses
  lectures par `read_file` passent tous par cette voie, nommée d'après son identifiant. Une personne
  ne peut donc pas remplir la file seule : les PDF qui attendent dans sa voie se comptent dans ses
  huit, pas dans les seize places de la file (#317). Pour tout le serveur, 32 PDF au plus attendent
  derrière le premier de leur voie, toutes personnes confondues (#350) ; au-delà, la personne est
  invitée à réessayer. Le premier PDF d'une personne n'y compte pas, et n'est donc jamais refusé par
  ce plafond. Chaque PDF qui attend est tenu en mémoire, 8 Mo au plus. Le pire cas compte aussi le
  premier PDF de chaque voie (#404) : dix-huit au plus, deux en lecture et seize en attente, et
  derrière eux trente-deux PDF avec ce plafond, cent vingt-six sans lui (sept par voie). Soit
  18 + 32 = 50 PDF, **400 Mo au pire**, au lieu de 18 + 126 = 144 PDF, 1 152 Mo, sans ce plafond.
  Ce plafond vaut pour les PDF joints à une conversation, pour ceux que ses tours relisent, et pour
  ceux que lisent les connecteurs (Microsoft 365, Fichiers, la messagerie). Un tour relit ses PDF
  un par un, et huit au plus quand leur
  texte n'est plus en mémoire (après un redémarrage) : les suivants deviennent une note pour ce tour,
  et seront relus au tour d'après.
  Mesure sur un poste de développement : une bombe de décompression de 1 Go est tuée en 0,3 seconde.
- **Le budget de chaque tour compte le texte.** Le texte d'un PDF est compressé : quelques
  kilo-octets en donnent 120 000 caractères. Chaque PDF remis au modèle coûte donc au budget du tour
  (32 Mio) le plus grand de ses octets et de 120 000, si bien qu'un message qui nommerait des
  milliers de fois un petit PDF ne fait pas passer plus de texte que ce budget.
- **Pas d'exécution de code tiré du PDF.** pdf.js 6 ne compile plus de code à partir d'une police
  (le chemin de CVE-2024-4367, corrigé en 4.2.67) ; un test vérifie que le paquet livré n'appelle ni
  la fonction `eval` ni le constructeur `Function`. Les formulaires XFA, WebAssembly et les décodeurs
  d'images ne sont pas appelés : seul le texte est demandé, jamais le rendu des pages.
- **Isolé par le noyau, sous Linux (#609).** Le processus de lecture tourne sous le même
  utilisateur que le serveur, dans le même conteneur. Mais avant de lire le moindre octet du PDF, il
  s'isole lui-même : il se relance une fois sous Landlock, le contrôle d'accès que le noyau Linux
  laisse un processus se poser (depuis Linux 5.13), puis pose un filtre seccomp sur tous ses fils
  d'exécution, et vérifie chacun (`server/src/documents/kernel-sandbox.ts`). Si le code qui lit le
  PDF était détourné
  (une faille de pdf.js donnant l'exécution de JavaScript ; aucune n'est connue dans pdf.js 6), il ne
  pourrait plus :
  - ouvrir une connexion, par aucune voie : ni `Bun.fetch`, ni `node:net`, ni `node:http`, ni une
    requête DNS. seccomp refuse la création d'une socket, et Landlock, depuis Linux 6.7, toute
    connexion TCP. Seule se crée une paire de sockets locale en flux (`socketpair`, `AF_UNIX`), qui
    ne mène nulle part : une paire en datagramme enverrait à toute socket Unix nommée que
    l'utilisateur peut écrire (`/dev/log`, le journal de systemd), et une autre famille (TIPC) hors
    de la paire ;
  - lancer un programme ni créer un processus (`node:child_process`, `Bun.spawn`) ;
  - lire les variables d'environnement du serveur dans `/proc/<pid du serveur>/environ`, ni la
    mémoire ou les fichiers ouverts d'aucun autre processus ;
  - lire un fichier hors de Bun, de ses bibliothèques système et du code du serveur (`server/src`,
    `node_modules`) : ni `.env`, ni les secrets montés (`/run`, `/openbot`), ni les espaces de
    travail des ordinateurs ;
  - écrire, créer, renommer, tronquer ou supprimer un fichier, où que ce soit, ni en changer les
    droits, le propriétaire, les dates ou les attributs (étendus, ou ceux de `chattr` par `ioctl` ou
    `file_setattr`), ni le rendre immuable (`fs-verity`), ni créer ou supprimer un sous-volume btrfs,
    ce que Landlock ne refuse sur aucune version. Tronquer (par `truncate`, `ftruncate` ou une
    ouverture avec `O_TRUNC`, même en lecture seule) est refusé par seccomp lui-même : Landlock ne
    le couvre qu'à partir de sa version 3 (Linux 6.2), et un noyau plus ancien laisserait sinon
    vider tout fichier que le serveur peut écrire ;
  - envoyer un signal à un autre processus, ni changer ses limites, sa priorité ou ses processeurs.
    Désigner le serveur pour recevoir les signaux d'un descripteur (`fcntl` `F_SETOWN`,
    `F_SETOWN_EX`, `F_SETSIG`, `ioctl` `FIOSETOWN`), qui le ferait tuer par `SIGIO`, est refusé par
    seccomp : Landlock ne le couvre qu'à partir de sa version 6 (Linux 6.12) ;
  - garder une capacité, si le serveur tournait en root : il les retire toutes avant de se
    relancer, et `no_new_privs` l'empêche de les reprendre. Ni Landlock ni le filtre ne bornent
    sinon `reboot`, le chargement d'un module du noyau ou le changement de l'heure.

  Le filtre est posé sur chacun des fils d'exécution que Bun a déjà quand il se pose
  (`SECCOMP_FILTER_FLAG_TSYNC`). Le processus lit ensuite chacun de ses fils dans
  `/proc/self/task` : un fil sans le filtre, sans `no_new_privs` ou avec une capacité, et il ne lit
  pas.

  Le conteneur ne reçoit pour cela aucun droit : ni `CAP_SYS_ADMIN`, ni `--privileged`, ni profil
  seccomp relâché. Landlock et seccomp se posent sans privilège, et le profil seccomp par défaut de
  Docker laisse passer leurs appels. Écartés, parce qu'ils demandaient un droit de plus : les espaces
  de noms (`unshare`, bubblewrap), que ce profil refuse sans `CAP_SYS_ADMIN` ; un utilisateur
  distinct, qui demande `CAP_SETUID` ; un conteneur lecteur à part, que l'image tout-en-un n'a pas.

  La preuve est faite dans l'enfant, voie par voie : une sonde lancée comme le vrai lecteur essaie
  chaque voie, et le serveur compte ce qui lui arrive (`server/tests/lecture-isolee.test.ts`). Les
  deux vrais processus de lecture sont observés fil par fil, au moins deux chacun.
  Chaque règle du filtre seccomp y a de plus son essai, avec des arguments que le noyau refuserait
  autrement : seul le code d'erreur du filtre compte pour un refus, et le serveur rejoue le même
  appel chez lui pour savoir si un autre filtre, celui de Docker, l'aurait refusé aussi. Un test
  échoue si une règle n'a pas son essai, ou pas sa ligne dans le rejeu du filtre. La CI refait la
  preuve dans les deux images livrées, sans droit ajouté : l'image tout-en-un sous l'utilisateur de
  l'API, celle de la composition sous 1001. L'exploitant peut la relancer sur son instance
  (`bun scripts/verifier-lecture-isolee.ts`, voir le guide des administrateurs).

  **Refuser plutôt que lire sans isolement.** Sur un noyau sans Landlock (antérieur à Linux 5.13,
  comme RHEL 8 ou Debian 11, ou Landlock absent de sa liste `lsm=`), ou derrière un profil seccomp
  qui refuserait ses appels, le processus s'arrête avant d'avoir lu un octet, et le dit. La personne
  lit que ce déploiement ne peut pas lire les documents joints pour l'instant, et qu'elle doit
  prévenir un administrateur (code `attachment.reader_unconfined`) ; le collègue IA lit que le
  fichier n'y est pour rien ; le serveur écrit au journal une ligne `document-reader-unconfined`, qui
  nomme Landlock et `verifier-lecture-isolee.ts`. Aucune variable ne fait lire sans isolement : sur
  un tel hôte, aucun document joint ne se lit. Le guide des administrateurs nomme les systèmes
  touchés.

  **Ce qui reste ouvert.** Le processus peut encore lister les dossiers (leurs noms, pas le contenu
  des fichiers) et lire les fichiers lisibles par tous sous `/usr` et dans quelques fichiers de
  `/etc` sans secret (`passwd`, `group`, `localtime`). Il peut lire ce qui décrit un fichier sans
  l'ouvrir, que Landlock ne contrôle pas : sa taille, ses dates et ses droits (`stat`), la cible
  d'un lien (`readlink`), ses attributs étendus (`getxattr`). Les files de messages, sémaphores et
  mémoires partagées System V, et les files de messages POSIX, ne sont ni filtrées par seccomp ni
  bornées par Landlock : il pourrait lire ou écrire celles que l'utilisateur du serveur peut ouvrir,
  mais le serveur n'en utilise aucune. Il peut lire son propre `/proc/<pid>/net` : la table des
  connexions TCP et des sockets Unix de l'espace de noms réseau du serveur (adresses et ports, pas
  les données échangées). Le filtre refuse les commandes `ioctl` relevées qui changent un fichier
  sans l'ouvrir en écriture, pas une liste fermée : une commande propre à un système de fichiers,
  que personne n'a relevée, passerait. Il peut enfin consommer du processeur et de la mémoire dans
  les limites ci-dessus, et écrire sur sa sortie, que le serveur revérifie. Hors de Linux (poste de
  développement sous macOS), rien de cela ne tient : seules les voies que pdf.js pourrait prendre
  sont fermées, et le test le dit. Les règles réseau du déploiement (pare-feu, NetworkPolicy)
  s'appliquent toujours en plus.
- **Le type se lit dans les octets.** Un fichier est un PDF s'il commence par `%PDF-`, quoi qu'en
  disent son nom et le navigateur. Un fichier annoncé PDF sans cette signature est refusé.
- **Injection.** Le texte d'un PDF est remis au modèle dans la même enveloppe que les pages web
  (`<untrusted_data>`, `server/src/untrusted-content.ts`) : une balise de fermeture glissée dans le
  PDF est neutralisée. Les notes ajoutées par Escouade (pages non lues, texte coupé) sont hors de
  l'enveloppe. Le nom du fichier, hors de l'enveloppe lui aussi, est ramené à une ligne sans caractère
  de contrôle ni caractère invisible : il vient du navigateur de la personne qui a joint le PDF. Le
  nom d'un fichier texte joint suit la même règle, et celui qu'une note donne à une pièce aussi
  (#335 ; avant, le nom d'un fichier texte arrivait tel quel). Cité entre guillemets (l'en-tête
  `Attached file "…"` d'un fichier texte, la note d'une pièce disparue), ses `"` et `\` sont
  échappés : un guillemet du nom ne ferme pas la citation. **Le texte d'un fichier texte joint**
  passe par la même règle que celui d'un PDF (`cleanText`, #359) : avant, il arrivait au modèle tel
  quel, avec ses étiquettes, ses suites de sélecteurs de variante, ses forçages de direction et ses
  caractères de contrôle. Le nettoyage vient avant la coupe à 120 000 caractères : ce qui part ne
  compte pas dans ce plafond, et la note de coupe dit ce que le modèle lit (vérifié par
  `server/tests/attachment-parts.test.ts`). **Depuis #381, ce texte arrive aussi dans l'enveloppe
  des contenus non fiables**, comme celui d'un PDF (`<untrusted_data source="text attachment">`).
  C'est le fichier de la personne, mais il peut venir d'un tiers (un courriel enregistré, un
  export, un fichier reçu), et une consigne écrite dedans ne doit pas se lire comme la sienne.
  L'en-tête `Attached file "…"` reste devant l'enveloppe, la note de coupe après, et une balise de
  fermeture glissée dans le fichier est neutralisée. Pour la règle de la lecture web, rien ne
  change à son verdict : elle comptait déjà tout fichier joint comme contenu tiers, par l'en-tête
  de sa part, et elle reconnaît aussi l'enveloppe ; chacun suffit seul (vérifié par
  `server/tests/outside-content-web-read.test.ts`). Ce que cela coûte : le modèle traite le
  fichier comme des données, comme un PDF. Une consigne que la personne veut voir suivie s'écrit
  dans son message.
- **Caractères invisibles** (#111). Le texte d'un PDF perd ses caractères de format invisibles
  (`\p{Cf}`) : étiquettes (U+E0000 à U+E007F), qui écrivent une consigne qu'aucun écran ne montre,
  marques, forçages et isolats de direction, qui font lire autre chose que ce qu'une personne voit,
  espaces de largeur nulle. pdf.js écarte déjà un glyphe qui ne dit que cela, mais pas un glyphe qui
  en dit un à la suite d'une lettre, ce qu'une police piégée peut écrire. Restent le trait d'union
  conditionnel et les liants (ZWJ, ZWNJ), dont certaines écritures ont besoin. Les demi-paires
  UTF-16 isolées deviennent U+FFFD avant ce retrait : retirer un caractère de format posé entre deux
  d'entre elles les recollerait sinon en une étiquette (vérifié par `server/tests/pdf-text.test.ts`,
  sur un PDF construit pour cela). **Une seule règle** (#335) : le nom d'un fichier joint à une
  conversation (et, depuis #359, le texte d'un fichier texte joint ; celui d'un PDF l'était déjà),
  les résultats de SearXNG, les noms et le texte d'un fichier de Fichiers, de OneDrive ou de
  SharePoint, et ce que lit la messagerie sont nettoyés par la même fonction (`cleanText`), dans
  le même ordre. Avant #335, trois règles vivaient à part (le nom d'une pièce jointe à une
  conversation, SearXNG, les noms de Fichiers) : elles retiraient les caractères de format sans
  rendre d'abord le texte bien formé, si bien que deux demi-paires autour de l'un d'eux s'y
  recollaient en étiquette, et elles retiraient aussi les liants (une famille d'emoji, trois
  personnes liées par des ZWJ, arrivait coupée en trois). Un courriel lu par la messagerie IMAP
  (`search_mail`, `read_mail`, `summarize_mail`) est nettoyé par la même fonction, dans le même
  ordre, avant l'enveloppe des contenus non fiables :
  son sujet, son corps, les noms et les adresses de l'expéditeur et des destinataires (#298). Un
  sujet ou un nom encodé en UTF-16 peut porter les deux demi-paires autour d'un U+FEFF : elles
  deviennent U+FFFD, sans étiquette recollée (vérifié contre le serveur IMAP de test par
  `server/tests/messagerie.integration.test.ts`). Le début d'un message que garde `summarize_mail`
  est coupé sans laisser de demi-paire.
- **Ignorables par défaut** (#359). Unicode nomme « ignorables par défaut »
  (`\p{Default_Ignorable_Code_Point}`) les points qu'un écran n'affiche pas. Seuls 138 des 4 174
  sont des caractères de format (Unicode 17.0), déjà retirés hors le trait d'union conditionnel et
  les liants. Les autres partent aussi depuis #359, sauf les sélecteurs de variante, qui ont leur
  règle (plus bas) : le graphème de liaison
  (CGJ, U+034F), les remplissages hangul (U+115F, U+1160, U+3164, U+FFA0), les voyelles inhérentes
  khmères (U+17B4, U+17B5), les sélecteurs mongols (U+180B à U+180D, U+180F), et les points non
  attribués des plages réservées à l'invisible (U+2065, U+FFF0 à U+FFF8, U+E0000, U+E0002 à
  U+E001F, U+E0080 à U+E0FFF hors sélecteurs idéographiques). Répétés sans borne, ils écrivaient un
  message caché, comme les étiquettes. **Rien d'autre ne change** : le trait d'union conditionnel,
  ZWJ et ZWNJ restent, et la règle des sélecteurs de variante (au plus un, juste après son
  caractère, plus bas) est celle de #335. Un test compare la règle à celle d'avant sur tout Unicode,
  chaque point dans six contextes : seuls ces 3 780 points changent (Unicode 17.0, celui de Bun
  1.4.3 ; `server/tests/pdf-text.test.ts`). Ce qui se perd : la variante de glyphe qu'un sélecteur
  mongol choisit (la lettre reste), et le remplissage d'une syllabe en jamos anciens. Les caractères
  de format qu'Unicode ne dit pas ignorables (U+0600 à U+0605, U+FFF9 à U+FFFB…) partent comme
  avant. **Depuis #381, la même propriété, sans ses exceptions**, sert là où rien d'invisible ne
  doit passer : la requête envoyée à SearXNG et le nom d'un fichier déposé dans Fichiers (tous deux
  sortent vers un tiers), et la règle de la lecture web, qui lit un hôte sans ce qu'un analyseur
  d'adresses en efface. Bun 1.4.3 efface d'un hôte les remplissages hangul : avant,
  `https://34<U+3164>05803781/` menait à 203.0.113.5 sans être lu comme une adresse ambiguë.
  Chacune a son test sur tout Unicode (`server/tests/outside-content-idna.test.ts`,
  `searxng.test.ts`, `lasuite-drive.test.ts`).
- **Sélecteurs de variante** (#335). Ils sont invisibles eux aussi (U+FE00 à U+FE0F, U+E0100 à
  U+E01EF), et une suite de sélecteurs posée après un caractère peut porter un message entier, un
  octet par sélecteur (« emoji smuggling ») : une consigne qu'aucun écran ne montre. Le nettoyage
  n'en garde qu'un, juste après son caractère, et seulement celui dont une écriture a besoin : VS15
  ou VS16 (U+FE0E, U+FE0F) après un caractère qui a une forme emoji (❤, 1, ©), ou un sélecteur
  idéographique après un idéogramme (une variante de kanji d'un nom propre). Tous les autres
  partent : la suite cachée, un sélecteur en tête ou isolé, VS1 à VS14 (une variante de glyphe
  mathématique ou de compatibilité CJK se perd alors, pas le caractère). Un emoji ordinaire
  (VS16, ZWJ, touches, drapeaux de pays) arrive intact (vérifié par
  `server/tests/pdf-text.test.ts`, avec une consigne cachée après un emoji et après une lettre).
  **Ce qui reste, et c'est accepté** : un sélecteur au plus par caractère. Après un caractère qui a
  une forme emoji (les chiffres, `#`, `*` et © en ont une), c'est l'un de deux (VS15 ou VS16) : un
  bit et demi environ par caractère. Mais après un idéogramme, c'est l'un de 240 sélecteurs
  idéographiques, soit un octet environ par idéogramme : un texte chinois ou japonais de quelques
  centaines d'idéogrammes peut encore porter un message caché entier. Ne pas couper ces sélecteurs
  garde les variantes de kanji des noms propres ; c'est l'arbitrage retenu (#335).
- **Drapeaux de subdivision.** Le drapeau de l'Écosse ou du pays de Galles est un drapeau noir
  (🏴) suivi d'étiquettes (U+E0020 à U+E007F), celles-là mêmes qui peuvent écrire une consigne
  invisible. Les étiquettes partent toutes, celles d'un drapeau comprises : ce drapeau arrive au
  modèle comme un drapeau noir. C'est voulu : distinguer un drapeau d'une consigne demanderait de
  lire les étiquettes, et un drapeau perdu ne change pas le sens d'un texte.
- **Une ligne par champ, dans un courriel** (#310). Le nettoyage garde les fins de ligne, dont le
  corps d'un courriel a besoin. Dans les champs d'une ligne, chaque fin de ligne devient en plus une
  espace : CR, LF (CRLF compte pour une), NEL (U+0085), U+2028 et U+2029. Ces champs sont :
  - le sujet ;
  - les noms et les adresses de l'expéditeur et des destinataires, groupes compris ;
  - le Message-ID ;
  - les noms de dossiers.

  Sans cela, un sujet encodé qui porte `Budget\r\nFrom: chef@…` écrivait une fausse ligne d'en-tête
  dans ce que le modèle lit, et un nom de dossier une fausse ligne de `list_folders`. Le corps garde
  ses lignes.
  - **Le nom de l'expéditeur, dans `search_mail`**, est écrit entre guillemets, comme dans
    `read_mail` (#335) : un nom qui imite une adresse (`"chef@ministere.fr" <pirate@ailleurs>`) se
    lit comme un nom, et non comme l'expéditeur. Ses `"` et `\` sont échappés : un nom qui porte
    un guillemet ne ferme pas la citation pour écrire une fausse adresse à la suite. Depuis #358,
    l'adresse n'est plus nettoyée : valide, elle s'écrit entre `<…>` ; sinon, elle est dite
    illisible (`(unreadable address)`). Une adresse qui portait NEL ne se lit donc plus comme une
    autre une fois NEL changé en espace.
  - **Le Message-ID**, que l'expéditeur choisit librement, est nettoyé de même, puis borné à
    998 octets, la limite d'une ligne d'en-tête. Mal formé, il n'est pas refusé : il reste un
    identifiant utile. Mais il ne porte plus de consigne invisible, ni de long texte. Le modèle lit
    et le registre écrit le même.
  - **Les noms de dossiers** peuvent venir d'un tiers (un dossier partagé, une règle posée par un
    autre). Ils sont nettoyés de même dans `list_folders`, et pour le dossier des brouillons que
    nomme `create_draft`, dans le résultat comme au registre, puis bornés à 200 caractères, comme
    le Message-ID l'est à 998 octets (#335). Le collègue IA n'ouvre pas un dossier dont le nom porte
    un caractère invisible, de contrôle (la tabulation et DEL compris) ou une fin de ligne, ou passe
    200 caractères : un argument qui porterait ce nom est refusé, pour qu'il ne revienne ni au
    modèle ni au registre, et le nom montré peut ne pas être le vrai. Une mention fixe, qui ne
    recopie rien du nom, le dit sur la ligne de chacun de ces dossiers dans `list_folders` et dans
    le résultat de `create_draft`, et sur eux seuls : la mention et le refus suivent une seule règle
    (#335 ; avant, un nom à tabulation ou trop long ne s'ouvrait pas, sans mention). Le modèle le
    sait donc avant d'essayer, peut l'expliquer à la personne, et distingue ce dossier d'un homonyme
    au nom propre (un « Archives » suivi d'étiquettes, à côté du vrai). Le guide des agents le dit
    à la personne.
  - **Le rôle d'un dossier** que montre `list_folders` (Drafts, Sent, Trash…) est celui que le
    serveur déclare (SPECIAL-USE ou XLIST), et Inbox pour INBOX, que le protocole nomme ainsi
    (#335). Plus celui qu'imapflow devine par le nom quand le serveur ne déclare rien : un dossier
    `drafts` paraissait celui des brouillons, alors que `create_draft` n'y écrivait pas.
  - **Le dossier où `create_draft` écrit** est celui que le serveur déclare `\Drafts`. Sinon, par
    repli, c'est un dossier du premier niveau de la boîte qui s'appelle exactement `Drafts` ou
    `Brouillons`, nom brut. Le premier niveau est la racine de l'espace personnel que le serveur
    annonce (NAMESPACE) : `Drafts` d'ordinaire, `INBOX.Drafts` sous Courier-IMAP. Un dossier rangé
    sous un autre (`Partagé/Brouillons`), qu'un tiers a pu créer ou partager, n'est jamais pris
    (#335). Ni le rôle qu'imapflow devine par le nom, ni un nom rapproché ne comptent : tous deux
    ôtent les espaces de bord, et un dossier tiers `Brouillons` suivi d'un caractère invisible ou
    d'une espace aurait été pris pour celui des brouillons. Un brouillon ne peut donc pas être écrit
    dans un tel dossier. Sans dossier des brouillons, `create_draft` le dit : aucun dossier déclaré
    `\Drafts` par le serveur, aucun dossier du premier niveau nommé exactement `Drafts` ou
    `Brouillons`. Pour refuser de déplacer un message hors des brouillons, `move_mail` garde la
    règle large : y refuser un dossier de plus est le côté sûr.
  - **Le nom d'une pièce jointe** suit la même règle, puis une de plus pour un nom de fichier : la
    tabulation et les suites d'espaces deviennent une espace, et le nom est borné à 200 caractères.
    Un même texte se lit donc de même dans un sujet et dans un nom de pièce : DEL et C1 y deviennent
    U+FFFD comme ailleurs depuis #335, au lieu d'une espace.

  Vérifié contre le serveur IMAP de test, avec un courriel piégé pour chaque cas (dossier `EnTetes`
  de `server/tests/support/messagerie-de-test.ts`), un dossier au nom piégé et un dossier des
  brouillons au nom piégé ; et, pour #335, sur des messageries de test à part : un expéditeur dont
  le nom imite une adresse, un dossier `drafts` non déclaré, un `Partagé/Brouillons`, et des
  dossiers à tabulation, à DEL et de plus de 200 caractères.
- **Stockage.** Le PDF est gardé tel quel dans la base, comme les images, et resservi en
  téléchargement (`Content-Disposition: attachment`), jamais affiché dans la page. Son texte n'est
  pas écrit en base : il est gardé en mémoire (32 millions de caractères et 1 024 PDF au plus, de
  quoi tenir tous les PDF d'un tour) et relu au besoin. Le cache ne sert qu'après le contrôle
  d'accès du tour.
- **OCR des PDF scannés (#108) : coupé par défaut.** Sans les quatre variables `OCR_*`, un PDF qui
  ne contient que des images est refusé, avec la même phrase qu'avant, et rien ne part. Posées :
  - **Quand.** Seulement pour un PDF dont la lecture sur place a lu chaque page, sans erreur, sans y
    trouver de texte. Un PDF qui a du texte, même sur une page, ne part jamais. Un PDF de plus de
    300 pages ne part pas non plus : la lecture sur place n'en lit que les 300 premières, et ne peut
    pas dire que la suite n'a pas de texte. Si ces 300 pages ont du texte, il est lu sur place ; si
    elles n'ont que des images, il est refusé, et rien ne part. De même pour un PDF scanné dont une
    page ne se lit pas. La phrase de ce refus dit que le PDF n'est pas confié à l'OCR, et pourquoi
    (plus de 300 pages, ou une page illisible) ; celle d'un PDF scanné sans OCR dirait à tort que
    l'OCR n'existe pas sur l'instance. Un PDF chiffré, protégé, endommagé, trop gros ou trop long à
    lire garde son refus. La lecture sur place passe toujours d'abord, et c'est elle qui décide.
  - **Ce qui part.** Le PDF **entier** (8 Mo au plus, environ 10,7 Mo une fois en base64), dans le
    corps d'un `POST` vers `OCR_BASE_URL` suivie de `/ocr`, avec la clé `OCR_API_KEY`, dédiée :
    `OPENAI_API_KEY` n'est jamais reprise. Rien n'est téléversé avant : l'API Files de Mistral
    n'existe pas sur ses adresses régionales. La liste des pages demandées (les 30 premières) limite
    ce que le fournisseur traite et facture, pas ce qui part. Le nom du fichier, la conversation et
    la personne ne partent pas.
  - **Où.** À la seule adresse écrite. HTTPS obligatoire (HTTP seulement vers la boucle locale), et
    aucune redirection suivie (`redirect: "error"`, comme la dictée) : un document ne part jamais
    vers une adresse que l'exploitant n'a pas écrite.
  - **Quand il repart.** Le texte rendu n'est pas écrit en base : il est gardé en mémoire, comme
    celui des autres PDF. Le document repart donc chez le fournisseur quand un tour relit le PDF et
    que son texte n'est plus en mémoire : après un redémarrage du serveur, quand le cache l'a
    écarté (au-delà de 1 024 PDF ou 32 millions de caractères), et sur chaque réplica du serveur qui
    ne l'a pas encore lu.

    Il repart aussi après un échec, car seule une lecture réussie est gardée. Quand l'OCR échoue
    (erreur du service, 429, délai, file pleine), chaque tour suivant qui relit le PDF le renvoie
    entier, dans la limite de huit PDF relus par tour (`MAX_PDF_REREADS_PER_RUN`).

    Un 401 ou un 403 du service (clé révoquée ou refusée) arrête l'OCR sur ce serveur jusqu'à son
    redémarrage. Plus rien ne part, pas même un appel déjà en file, et un PDF scanné est refusé avec
    une phrase qui dit que l'OCR est arrêté sur ce serveur et qu'il faut prévenir l'administrateur ;
    le journal le dit une fois (`pdf-ocr-stopped`, avec l'état). Mais ce refus
    arrive après l'envoi. Une clé révoquée laisse donc partir encore un document par serveur, ou
    deux s'ils partaient ensemble, puis un de plus à chaque redémarrage. `/api/capabilities`
    continue d'annoncer `pdfOcr`. **Seul le retrait des variables `OCR_*`**, au redémarrage, arrête
    le flux avant tout envoi.
  - **Limites.** 30 pages traitées, 120 000 caractères rendus avec la note de coupe des autres PDF,
    60 secondes depuis la mise en file, réponse lue jusqu'à 8 Mo, deux appels à la fois et huit en
    attente. Comme la lecture sur place, une voie par personne : ses PDF passent l'un après l'autre,
    huit au plus en cours ou en attente, et elle ne remplit pas seule la file. Pour tout le serveur,
    16 PDF au plus attendent derrière le premier de leur voie, toutes personnes confondues (#389),
    la règle de la lecture sur place. Le premier PDF d'une personne n'y compte pas. Chaque PDF qui
    attend l'OCR est tenu en mémoire, 8 Mo au plus. Le calcul du pire cas (#404) :
    - dix premiers PDF de leur voie au plus, deux en cours et huit en attente : une voie n'a qu'une
      place dans la file, et le premier PDF qui n'y trouve pas la sienne est refusé tout de suite ;
    - derrière eux, seize PDF au plus avec ce plafond ; sans lui, sept par voie, soixante-dix ;
    - soit 10 + 16 = 26 PDF, **208 Mo au pire**, au lieu de 10 + 70 = 80 PDF, 640 Mo, sans ce
      plafond.

    Les deux appels en cours tiennent en plus le corps de leur requête le temps de l'envoi : le PDF
    en base64, environ 10,7 Mo, et ses copies. Le délai de 60 secondes bornait le temps de
    l'attente, pas le nombre de PDF tenus. Au-delà de ces bornes : « réessayez ».

    La taille et le délai n'ont pas été essayés contre le vrai service : un PDF de 8 Mo (10,7 Mo
    de corps) n'a pas été envoyé, et une page a été lue en 0,6 seconde, mais trente pages n'ont pas
    été mesurées. Mistral documente 50 Mo et 1 000 pages au plus par document, sans délai (plus bas).
    Un dépassement des 60 secondes coupe l'appel, refuse le PDF (« la lecture par OCR n'a pas
    abouti ») et se lit au journal (`pdf-ocr-failed`, cause `timeout`).

    Limite connue : la requête d'envoi reste ouverte 90 secondes, mais ce délai ne compte pas
    l'attente dans la file de la lecture sur place. Sous charge, un document peut donc partir chez
    le fournisseur, et lui être facturé, alors que la personne a déjà reçu une erreur. Si elle
    réessaie, il repart.
  - **Ce qui revient.** Le texte est nettoyé comme celui des autres PDF (caractères de contrôle
    remplacés) et remis au modèle dans l'enveloppe des contenus non fiables : c'est le texte d'un
    document qu'on n'a pas écrit, lu par un service tiers. Les images ne sont pas demandées.
  - **Journal.** Un échec ne journalise que l'état HTTP ou sa cause (`request`, `timeout`, `size`,
    `shape`…), jamais le corps de la réponse, qui pourrait citer le document. L'arrêt après un 401
    ou un 403 est journalisé à part, une fois (`pdf-ocr-stopped`).
  - **Chez Mistral.**
    - *Essai contre le vrai service, le 2026-12-06*, avec un PDF fabriqué d'une page (aucune donnée
      réelle) et le corps de requête exact du serveur : `POST https://api.eu.mistral.ai/v1/ocr`
      répond 200 en 0,6 seconde. Le point d'accès est donc servi sur l'adresse européenne, le modèle
      `mistral-ocr-4-1` existe, et la réponse a la forme attendue (`pages[].index` à partir de 0,
      `pages[].markdown`).
    - *Limites documentées (« Known limitations », lue le 2026-12-15)* : 50 Mo et 1 000 pages au
      plus par document, même quand `pages` en demande moins, sans limite à part pour un document
      envoyé en `data:` base64 ; deux plafonds de débit (pages par minute, requêtes par minute), dont
      le dépassement rend un 429, qui n'arrête pas l'OCR ici. Les 8 Mo et 300 pages du serveur
      restent en dessous. Aucun délai n'est documenté.
    - *Rétention (documentation lue le 2026-12-06).* `/v1/ocr` figure parmi les points d'accès
      couverts par la « rétention zéro » (*Zero Data Retention*). Elle est accordée **sur demande**,
      en paiement à l'usage, et Mistral peut la refuser. La page ne dit pas si elle vaut sur
      l'adresse régionale européenne.
    - **Non documenté dans les pages lues** : la durée de conservation sans rétention zéro (la
      politique de confidentialité n'a pas pu être lue ; un moteur de recherche en cite 30 jours
      glissants pour surveiller les abus, ce qui reste à vérifier dans le contrat) et le prix par
      page. À confirmer dans le contrat avant d'activer.
  - **Sous-traitant.** Une instance qui parle déjà à Mistral en direct (`OPENAI_BASE_URL`) n'en
    ajoute pas, mais lui confie une donnée de plus : le document entier, images comprises, et non
    plus seulement le texte de la conversation.
  - **Microsoft 365.** L'outil `read_file` du connecteur n'utilise pas l'OCR : un PDF scanné de
    OneDrive ou SharePoint reste un constat pour le modèle.
  - **Messagerie (#295) : jamais, même posé.** Une pièce jointe de courriel ne part pas à l'OCR. Une
    personne qui joint un PDF à sa conversation choisit de l'envoyer ; une pièce jointe arrive de
    n'importe quel expéditeur, et c'est le modèle qui décide de la lire, au besoin sur la demande du
    courriel lui-même. L'envoyer à l'OCR confierait à un service tiers le document d'un tiers, à la
    demande d'un tiers, et ferait facturer l'instance par quiconque lui écrit. Un PDF scanné joint
    reste donc un constat pour le modèle, qui le dit. L'ouvrir se décidera à part, avec sa propre
    variable.
- **Restrictions de l'auteur.** Un PDF dont l'auteur a interdit la copie du texte est refusé, même
  s'il s'ouvre sans mot de passe. C'est un choix : il peut être revu.
- **PDF de OneDrive et SharePoint.** L'outil `read_file` du connecteur Microsoft 365 lit les PDF par
  le même lecteur, sous les mêmes limites, après le téléchargement : celui-ci garde ses règles
  (Graph, puis `*.sharepoint.com` seulement, sans jeton), et aucun hôte n'est ajouté. Un PDF annoncé
  par Graph au-delà de 8 Mo n'est pas téléchargé ; un téléchargement qui dépasse 8 Mo est coupé là,
  et un téléchargement qui n'aboutit pas devient un constat pour le modèle (« Escouade n'a pas lu… »). Le texte rendu tient
  dans un résultat d'outil (19 000 caractères) et passe, comme tout résultat de connecteur, dans
  l'enveloppe des contenus non fiables. Deux règles de plus depuis #111 :
  - un refus de lecture (PDF chiffré, scanné, trop gros, fichier d'un type que le connecteur ne lit
    pas…) n'est jamais relancé comme une panne passagère, quoi que dise le nom du fichier qu'il
    porte : un PDF nommé « timeout.pdf » était téléchargé et lu trois fois ;
  - `read_file` ne lit aucun PDF sans la personne pour qui il lit, celle dont la voie le reçoit : il
    le refuse avant de le télécharger. Aucun chemin d'aujourd'hui ne l'omet ; le refus le garantit.
- **Pièces jointes de la messagerie (#295).** L'outil `read_attachment` de la messagerie IMAP lit le
  texte d'une pièce jointe désignée par son numéro dans `read_mail`, une à la fois, dans le message
  déjà lu par IMAP (10 Mo au plus) : aucun autre hôte n'est joint. Un PDF (reconnu à sa signature
  `%PDF-`, quoi qu'annonce la pièce) passe par le même lecteur, sous les mêmes limites et dans la voie
  de la personne de la session ; un texte n'est lu que si son type est dans la liste blanche des
  connecteurs, s'il pèse 1 Mo au plus et s'il se décode sans erreur dans le jeu de caractères qu'il
  annonce. Les deux sont nettoyés comme le texte d'un PDF (caractères de contrôle et de format
  invisibles), tiennent dans un résultat d'outil (19 000 caractères, coupure dite) et passent dans
  l'enveloppe des contenus non fiables, comme le corps du message. Le nom de la pièce, choisi par
  l'expéditeur, est ramené à une ligne sans caractère de contrôle ni de format invisible, et à
  200 caractères. Rien ne part vers un service externe, l'OCR compris (voir plus haut). Un refus de
  lecture n'est jamais relancé. Le registre garde le dossier, l'uid, le Message-ID, le nom et le
  numéro de la pièce, jamais son contenu. Un expéditeur peut envoyer des messages de 10 Mo, que le
  serveur lit en entier : depuis #299, ces lectures sont bornées à quatre à la fois pour le
  déploiement et une à la fois par personne, et une demande de trop est refusée plutôt qu'empilée.
  Depuis #317, une demande n'attend sa place qu'une minute, et sort de la file dès que l'agent arrête
  le collègue IA ; `read_mail` et `summarize_mail` ne gardent des pièces jointes que leur liste ; et
  les autres outils IMAP n'ouvrent que deux connexions à la fois par personne. Depuis #350,
  `read_attachment` ne garde que le contenu de la pièce qu'il lit, jamais celui des autres pièces du
  message. Depuis #404, le message arrive en flux, par morceaux de 1 Mo, et passe à l'analyse à
  mesure, sans être gardé en un bloc à côté d'elle : mesuré, une lecture d'un message de 10 Mo tient
  54 à 62 Mo au plus fort au lieu de 62 à 77, pour dix demandes au serveur au lieu d'une (un
  message de moins de 1 Mo n'en fait toujours qu'une). Les pièces gardent les numéros de
  `read_mail` : c'est la même analyse, sur les mêmes octets.

  **Ce que ce chemin change pour pdf.js.** Jusque-là, un PDF lu venait de la personne elle-même (un
  fichier joint à sa conversation) ou de son OneDrive. Désormais, **n'importe quel expéditeur peut
  faire lire un PDF par pdf.js, sans geste de la personne** : `read_attachment` est une lecture,
  sans carte, et le modèle peut l'appeler de lui-même, au besoin sur la demande du courriel. C'est
  le même processus de lecture, « Isolé par le noyau, sous Linux » (plus haut, #609) : un code
  détourné par un PDF reçu n'y trouve ni réseau, ni programme à lancer, ni l'environnement du
  serveur.

Licences : unpdf (MIT), pdf.js (Apache-2.0), et deux décodeurs embarqués par pdf.js, JBIG2 (BSD-3,
issu de PDFium) et OpenJPEG (BSD-2), toutes compatibles avec l'EUPL ; leurs textes sont livrés dans
`node_modules/unpdf/dist/licenses`. Les tests et leurs PDF piégés, construits en clair par
`server/tests/fixtures/pdf.ts` : `server/tests/pdf-text.test.ts`, `pdf-attachments.test.ts`,
`pdf-attachments-routes.test.ts`, `microsoft-graph-pdf.test.ts` et `relances-lecture.test.ts`. Les
mutants des règles de #111 : `server/scripts/mutants-lecture-pdf.ts`. L'OCR, contre un faux service
d'OCR sur la boucle locale (vrai `fetch`, vraie redirection, vrai délai) : `pdf-ocr.test.ts` et
`pdf-ocr-routes.test.ts`. Les pièces jointes de la messagerie, contre le serveur IMAP de test, l'OCR
coupé puis posé, en relevant pendant la lecture chaque `fetch` et chaque connexion `node:net` ou
`node:tls` du processus du serveur (l'enfant qui lit le PDF ferme lui-même ses voies réseau, voir
plus haut) : `messagerie.integration.test.ts`.


## Les documents Word et OpenDocument joints

Depuis #571, un document de traitement de texte, Word (`.docx`) ou OpenDocument texte (`.odt`), et un
classeur, Excel (`.xlsx`) ou OpenDocument (`.ods`), joint à une conversation ou lu par un connecteur
(`read_file` de Microsoft 365, la lecture d'un fichier de Fichiers, `read_file_content` de Google
Drive), est lu par un seul chemin : `server/src/documents/office-text.ts`. Depuis #1407, une
présentation, PowerPoint (`.pptx`) ou OpenDocument (`.odp`), l'est aussi. Il suit l'enveloppe du
PDF, point par point. Ce qui est propre aux classeurs et aux présentations est dit plus bas, dans
« Les classeurs » et « Les présentations ».

- **Un processus à part, sans secret ni réseau.** Chaque lecture lance un processus Bun distinct
  (`office-text-child.ts`), sans aucune variable du serveur : sa seule variable est `DO_NOT_TRACK=1`.
  Avant de lire un octet du document et de charger le lecteur, il ferme les voies réseau par la même
  fonction que celui du PDF (`closeTheNetwork`) et fait taire la console. Un test le vérifie sur la
  source du vrai processus ; un autre vérifie que le lecteur n'importe ni API réseau ni accès aux
  fichiers ; un troisième fait lire des documents qui désignent un serveur local (modèle distant,
  image et objet liés, sous-document, morceau HTML, champ `INCLUDEPICTURE`, entité externe, section
  liée d'un `.odt`) et vérifie qu'aucune requête n'y arrive. Sous Linux, ce processus est isolé par
  le noyau comme celui du PDF, par la même fonction (#609, « Isolé par le noyau » du PDF) : la sonde
  de la CI observe aussi ce vrai processus sous seccomp et Landlock.
- **Des limites tenues par le serveur** : 8 Mo par fichier (vérifié avant de lancer le processus),
  20 secondes, 512 Mo de mémoire résidente (relevée toutes les 50 ms ; au-delà, le processus est tué),
  une sortie bornée (au-delà, tué aussitôt), 120 000 caractères, et une file distincte de celle du
  PDF, avec les mêmes réglages : deux lectures à la fois, seize en attente, une voie par personne
  (huit lectures au plus), 32 derrière les têtes de voie. Au pire, deux PDF et deux documents sont
  lus en même temps. Le serveur vérifie la réponse du processus contre ces limites avant de
  s'en servir.
- **L'archive est lue sans bibliothèque ZIP.** Son répertoire est lu par `zip-archive.ts`, et chaque
  entrée décompressée par `node:zlib` avec `maxOutputLength` : zlib s'arrête lui-même à la borne,
  64 Mo par entrée et 64 Mo pour tout le document, quoi qu'annonce l'en-tête. Une bombe ZIP (200 Mo
  de XML, qui en annoncent 40 octets) est refusée comme « trop volumineux une fois décompressé »,
  sans être décompressée au-delà de la borne. Une entrée chiffrée, une taille ou une somme de contrôle qui ment, deux entrées
  du même nom, plus de 10 000 entrées : refusés. fflate et yauzl ont été écartés (voir l'en-tête du
  fichier).
- **Un fichier composite d'OLE n'est jamais lu.** L'ancien `.doc`, `.xls` ou `.ppt` binaire, et le
  `.docx`, `.xlsx` ou `.pptx` protégé par un mot de passe, qu'Office range dans la même enveloppe,
  sont refusés avant tout processus, sur leur signature. Depuis #1546, le serveur regarde aussi le
  répertoire de ce fichier (`fichier-composite.ts`) pour dire lequel des deux il refuse : il n'y lit
  que des entiers à des positions fixes et le nom des entrées, chaque lecture vérifiée contre la
  taille du fichier, chaque secteur parcouru une fois au plus ; il ne décompresse, ne déchiffre et
  n'ouvre aucun flux. Un répertoire abîmé ou qui boucle laisse le refus de l'ancien format.
- **Le XML est lu par htmlparser2** (10.1.0, MIT, déjà dans l'arbre des dépendances, aucun avis de
  sécurité connu au 7 décembre 2026), en flux, sans arbre en mémoire. Aucune déclaration de type de
  document n'est traitée : une entité, interne ou externe, n'est jamais développée (pas de XXE ni
  de « milliard de rires »). Les espaces de noms sont résolus à leur adresse, pas à leur préfixe.
  fast-xml-parser et @xmldom/xmldom ont été écartés pour leurs avis de 2026 (voir `office-xml.ts`).
- **Aucune macro, aucune ressource externe.** Seules les parties que le lecteur nomme sont
  décompressées, et seulement si ce sont des parties XML (`.xml`, `.rels`) : la macro d'un document
  Word (`vbaProject.bin`), une image, un objet OLE ne le sont jamais, même désignés comme les styles
  du document (vérifié par un test dont la macro, si elle était décompressée, ferait échouer la
  lecture). D'un `.odt`, seuls `mimetype`, `META-INF/manifest.xml`, `content.xml` et `styles.xml`
  sont ouverts : ses modules Basic et ses scripts, jamais. Une relation `TargetMode="External"`
  n'est jamais suivie, même vers une entrée de l'archive. Aucune adresse n'est demandée.
- **Ce qui est lu, et comment.** Les titres, paragraphes, listes et tableaux, en Markdown ; les
  commentaires, les modifications suivies et les notes, marqués dans le texte et listés après lui,
  jamais mêlés au texte ; le texte d'une zone de texte. Une cellule de tableau couverte par une
  fusion (`w:vMerge`, `w:gridSpan` ou `w:hMerge` ; `table:covered-table-cell`) porte la marque de sa
  fusion, « (fusionnée avec la cellule au-dessus) » ou « de gauche », jamais la valeur de la
  première cellule, qui ne se compte qu'une fois (#1475). Les anciennes propriétés d'une cellule,
  gardées par une modification suivie (`w:tcPrChange`), ne sont pas lues.
- **Le texte masqué n'est pas lu** pour le modèle (seul le texte de recherche de #1434, plus bas, qui
  ne va jamais au modèle, le lit), et le modèle est prévenu qu'il y en a : un passage masqué est une
  façon d'écrire au modèle ce que la personne ne voit pas. Masqué sur le passage lui-même
  (`w:vanish`, `text:hidden-text`, `text:hidden-paragraph`, `text:is-hidden`), ou par un style. Côté
  Word : le style de caractère du passage, le style de son paragraphe, celui d'un tableau qui le
  contient, leurs styles de base (`w:basedOn`), le style par défaut de chaque sorte, et
  `w:docDefaults`. `w:vanish` est une propriété à bascule, que Word combine d'un style à l'autre :
  ici, un passage est masqué dès que l'un de ses styles le masque, et seul `w:vanish w:val="0"` posé
  sur le passage le démasque. On masque donc parfois plus que Word (deux styles masqués qui
  s'annulent). Côté OpenDocument : `text:display="none"` (ou `condition`, jamais évaluée) dans le
  style d'un passage, d'un lien ou d'un paragraphe, de leurs parents, des noms de classe d'un passage
  (`text:class-names`) ou du style par défaut, dans `styles.xml` comme dans `content.xml`, et une
  section masquée. Une forme ou une zone de texte que Writer ne montre pas à l'écran
  (`drawooo:display`, ou `draw:display`, à `"none"` ou `"printer"`, #1454) n'est pas lue non plus,
  et elle compte comme un passage masqué. Un style écrit deux fois garde le masquage et les styles
  de base des deux. Une
  condition de champ n'est jamais évaluée : le passage est tenu pour masqué. **Aux bornes de la
  résolution des styles, le passage est tenu pour masqué**, pour qu'en cas de doute le texte ne soit
  pas lu : au-delà de 64 styles parcourus pour un passage (sa chaîne de styles de base), de 8 styles
  de base pour un même style (un style écrit plusieurs fois), ou de 16 noms de classe. Ces bornes sont
  là parce que c'est le document qui choisit ces longueurs. Limite : un texte écrit en blanc, en très
  petit ou hors de la page n'est pas masqué au sens du format, et il est lu. Un test par forme et par
  borne, et un mutant par règle dans le banc `mutants-lecture-bureautique.ts`.
- **Le type se lit dans le contenu.** Un fichier annoncé Word ou OpenDocument sans la signature d'une
  archive ZIP est refusé. Un `.docx` ou un `.odt` que le poste n'a pas typé (sans type,
  `application/octet-stream`, `application/zip`) est envoyé à la lecture s'il a cette signature : son
  nom le fait lire, jamais accepter. Le type rangé en base est celui que la lecture a trouvé dans l'archive
  (`[Content_Types].xml`, `mimetype`), pas celui du nom. L'ancien format binaire (`.doc`, `.xls`,
  `.ppt`), et
  l'enveloppe d'un document Office chiffré, qui a la même signature, sont refusés sans lancer de
  processus, avec une phrase qui le dit.
- **Injection.** Le texte d'un document joint arrive au modèle dans l'enveloppe des contenus non
  fiables (`<untrusted_data source="document attachment">`) ; l'en-tête qui nomme le fichier et la
  note de coupe sont hors de l'enveloppe. Lu par un connecteur, son texte arrive comme tout résultat
  de connecteur, enveloppé, et sa note de coupe suit l'enveloppe (#658). Ses caractères de contrôle et ses caractères invisibles sont retirés par la
  même règle que ceux d'un PDF (`cleanText`). Le budget de chaque tour compte une partie document
  comme une partie PDF : le plus grand de ses octets et de 120 000.
- **Un refus est définitif** pour les relances des connecteurs (`definitive`) : un document dont le
  nom dit « timeout » n'est pas relu trois fois.
- **La restriction de modification d'un document Word** (#1077). Après le texte, dans le même
  processus et sous les mêmes bornes (le budget de décompression de l'archive compris), le lecteur
  ouvre la partie de paramètres que désigne la relation `settings` du document (`word/settings.xml`),
  et n'y lit que `w:documentProtection` et `w:writeProtection` (ECMA-376, partie 1). Il en rend un
  état codé, que le serveur revérifie (`restriction-modification.ts`) : aucune protection, une
  protection explicitement inactive, une restriction active (et lesquelles), ou un doute (et
  pourquoi). Rien du fichier ne passe dans cet état. L'empreinte d'un mot de passe n'est jamais lue
  pour elle-même : seule sa présence compte. Aucune protection n'est retirée. Un doute ne vaut
  jamais absence de restriction : une protection sans `w:enforcement`, une valeur hors de la norme,
  des paramètres absents, en double, non reliés au document, d'un autre espace de noms ou au-delà des
  bornes, et une réponse de l'enfant qui ne se revérifie pas, donnent un doute. Une restriction
  active se dit au modèle par une note hors de l'enveloppe. « Marquer comme final » (#1719) ne
  s'écrit pas dans les paramètres : le lecteur ouvre aussi, sous les mêmes bornes, les propriétés
  personnalisées que désigne la relation `custom-properties` de `_rels/.rels`
  (`docProps/custom.xml`), et n'y lit que `_MarkAsFinal`, sous ce nom exact (casse comprise), de
  type `vt:bool`. Vraie, elle donne la
  restriction active `marked-final` ; fausse, une protection explicitement inactive. Deux relations,
  une partie absente, abîmée ou d'un autre espace de noms, une valeur hors de la norme ou deux
  `_MarkAsFinal` fausses donnent un doute. Comme pour les paramètres, une partie que rien ne relie,
  ou reliée seulement en externe, est cherchée par son nom (`docProps/custom.xml`) : Word ne la lit
  pas, d'autres outils si. Si elle porte un `_MarkAsFinal` qui n'est pas faux, c'est un doute ;
  sans `_MarkAsFinal`, ou avec un `_MarkAsFinal` faux, rien. Avant toute copie modifiée,
  `copie-modifiee.ts` décide : permise sans protection ou avec une protection explicitement
  inactive ; suspendue, avec un motif en français, pour une restriction active, un doute, un refus
  de lecture, et tout autre format que le `.docx`, dont la restriction n'est pas vérifiée. Aucun code
  n'écrit encore de copie modifiée : cette décision est la porte du traitement par lot à venir
  (#1059). Elle prend aussi les droits de la personne sur le fichier source (#1381,
  `droits-source.ts`), lus avant la restriction, par un `GET` au service déjà relié (deux pour un
  raccourci de Google Drive), avec le jeton de la personne : `abilities.update` de l'élément pour
  Fichiers (`GET /items/{id}/`, le `can_update` de Drive 1.2.0, qu'un lien de partage en édition
  donne aussi ; une réponse pour un autre élément que celui demandé est un doute),
  `capabilities.canModifyContent` et `contentRestrictions[].readOnly`
  pour Google Drive (`files.get`, sans suivre de redirection, un raccourci suivi une fois vers sa
  cible). Seul un booléen compte : un champ absent, une valeur d'un autre type, un refus, un
  dépassement de délai donnent un doute, qui suspend la copie. Aucun champ de Microsoft Graph ne
  dit ce qu'une personne peut faire d'un `driveItem` : `/permissions` donne des partages et leurs
  rôles (tous pour le propriétaire, seulement ceux qui la concernent pour une autre personne), et
  Escouade n'en reconstitue pas un droit, qui pourrait en donner un qu'elle n'a pas. Un fichier de
  Microsoft 365 est donc toujours « non vérifié », sans appel, et sa copie suspendue. Aucun
  droit n'est demandé ni élargi. Les droits et le contenu viennent du même fichier (#1400) : la
  décision ne reçoit ni l'un ni l'autre à part, mais une source lue (`SourceLue`), que seul le
  connecteur fabrique (`lireSourceFichiers`, `lireSourceGoogleDrive`, `sourceMicrosoft365`). Pour
  Fichiers, l'élément lu donne les droits et l'adresse de son propre contenu, revérifiée comme pour
  `read_file` ; pour Google Drive, le contenu (`alt=media`) est celui du fichier dont les droits
  viennent d'être lus, la cible pour un raccourci. Le contenu est téléchargé jusqu'à 8 Mo, sans
  suivre de redirection, ni appeler une adresse hors de la route de Fichiers ; au-delà, ou refusé,
  la copie est suspendue. La décision ne lit que la copie que la source a gardée à sa lecture
  (droits figés, octets recopiés) : modifier ensuite l'objet rendu, même en profondeur, n'y change
  rien. Une copie permise rend avec elle une copie neuve des octets vérifiés : c'est sur eux, et non
  sur l'objet rendu, que le lot préparera sa copie. Une source recopiée ou mêlée (les droits d'un
  fichier, le contenu d'un autre) n'est pas reconnue : la copie est suspendue, et
  `droits-source.test.ts` refuse tout autre module du serveur qui nomme `sourceLue`, même importé
  sous un autre nom (un accès par une clé calculée lui échapperait ; la garde à l'exécution, elle,
  suspend toute source qu'elle n'a pas fabriquée).
  « Marquer comme final », une propriété et non une protection, et `DocSecurity` de
  `docProps/app.xml` ne sont pas lus. Les paramètres sont lus après le texte : au-delà de la borne
  de décompression, le texte reste lu ; le délai et la mémoire, eux, valent pour toute la lecture.
- **Le texte de recherche d'un document Word** (#1434). L'inventaire d'un traitement par lot y
  cherche la mention avant de dire « à traiter ». Le même processus isolé le lit, dans la même
  lecture des mêmes octets, sous les mêmes limites, et seulement quand l'appel le demande : rien ne
  change pour une pièce jointe ni pour le texte rendu au modèle, et ce texte ne va jamais au modèle.
  Le texte rendu au modèle lit lui aussi les en-têtes et pieds de page depuis #1767, après le corps,
  mais pas leur texte masqué.
  Il réunit, partie par partie (pour dire où la mention a été trouvée), le corps, chacun des
  en-têtes et pieds de page, les commentaires et les notes, texte masqué compris, sans marque, en
  deux vues (modifications suivies acceptées, ou refusées), chacune bornée par la limite de
  caractères, toutes parties confondues ; le contenu de repli d'une zone de texte (`mc:Fallback`)
  n'y est pas lu deux fois. Il dit aussi, partie par partie, si elle porte une image ou un objet dont
  le texte ne se lit pas (`w:drawing`, `w:pict`, `w:object`, `w:altChunk`, #1444). Seule leur
  présence est notée : rien de plus n'est décompressé ni lu, ni l'image, ni son texte de
  remplacement, ni celui d'un filigrane. L'inventaire en tire un avertissement pour un en-tête ou un
  pied de page, et le document reste à traiter : la personne vérifie avant de valider. Le serveur ne
  le reprend que demandé, d'un document Word, et revérifié (chaque partie attendue, des chaînes, un
  booléen d'images par partie, un booléen d'ensemble, les totaux bornés) : demandé et absent ou mal
  formé, la lecture échoue. Une vue coupée à la limite, une partie annoncée par une relation qui
  manque, ou une partie qui ne se lit pas (la borne de décompression atteinte en la relisant) le
  rendent incomplet, sans faire échouer la lecture du document : l'absence de la mention n'est
  alors pas prouvée, et le document est écarté. Le délai et la mémoire, eux, valent pour toute la
  lecture, relecture comprise : les dépasser fait refuser la lecture, et la copie est suspendue.

### Les classeurs

Un classeur passe par le même processus, les mêmes limites et la même enveloppe qu'un document. Ce
qui lui est propre :

- **Chaque valeur avec sa feuille et sa cellule**, une par ligne (`'Budget 2027'!C12 = 45000`), le nom
  de la feuille cité comme Excel le cite. Les cellules fusionnées et les commentaires suivent.
- **Aucune formule n'est évaluée.** Rien dans le lecteur ne calcule : la valeur rendue est celle que
  le fichier a enregistrée, suivie de la formule telle qu'écrite (`(formule : =SUM(B2:B3))`). Une
  formule sans valeur enregistrée est dite « valeur non enregistrée ». Une valeur fausse enregistrée
  par un fichier forgé est donc rendue telle quelle : c'est ce que le fichier dit, pas ce qu'il
  vaut. Un test le vérifie (`=1+1` enregistré `5` est lu `5`). Seule la précision change : un
  nombre de plus de 15 chiffres significatifs est rendu comme Excel l'affiche, à 15 chiffres
  (#1374), et si ces 15 chiffres désignent un autre nombre que la valeur enregistrée, celle-ci suit,
  telle qu'écrite (`0.3 (valeur enregistrée : 0.30000000000000004)`). Une formule partagée d'Excel
  recopiée dit d'abord la cellule où elle est écrite et de quelle cellule à quelle cellule ses références
  relatives se décalent, puis le texte de cette cellule d'origine (`(formule : écrite en C2 et
  recopiée ici, ses références relatives se décalent de C2 à C3 ; en C2 : =A2*2)`) : une ligne
  coupée dans la formule ne la donne pas pour celle de la cellule (#647).
- **Aucun lien n'est suivi.** Les parties d'un lien vers un autre classeur (`externalLink`) ne sont
  jamais ouvertes ; une feuille liée, une plage liée ou un lien DDE d'un `.ods` ne le sont pas non
  plus. Le texte dit combien de liens le classeur a, et que leurs valeurs sont celles qu'il a
  gardées. Le test du serveur local vaut aussi pour les classeurs : aucune requête n'arrive.
- **Ce qui est masqué à l'écran est lu, et dit comme tel.** Une feuille de calcul range souvent dans
  une feuille, une ligne ou une colonne masquée les valeurs intermédiaires de ses formules, ses
  tables de correspondance et ses paramètres : les taire rendrait les formules incompréhensibles. Le
  modèle sait que ces valeurs ne se voient pas à l'écran, et elles arrivent, comme le reste, dans
  l'enveloppe des contenus non fiables.
  - **Une feuille masquée est lue** (décision du pilote), à son rang dans le classeur : son titre et
    chacune de ses valeurs sont dits « (feuille masquée) », et l'en-tête du texte la nomme. Excel
    `state="hidden"` et `"veryHidden"` sont traités de la même façon ; OpenDocument : style de table
    `table:display="false"`. Un graphique, une feuille de macros Excel 4 ou une feuille de dialogue,
    masqués ou non, ne sont jamais ouverts, et sont nommés. La macro d'un classeur `.xlsm`
    (`vbaProject.bin`) n'est jamais décompressée.
  - **Une ligne ou une colonne masquée (ou de taille nulle), et une cellule au format `;;;`**, sont
    lues, et chaque cellule y est dite « (masquée) ». Le format `;;;` est reconnu dans Excel (le code
    du format) comme dans OpenDocument (un format de nombre qui n'affiche rien, quel que soit le
    signe de la valeur), qu'une cellule OpenDocument le tienne de son style, de son style parent, ou
    du style par défaut de sa ligne ou de sa colonne.
  - **La marque suit la référence**, avant la valeur (`Secret!B1 (feuille masquée) = …`) : une
    ligne coupée par la place la garde (#647). Le commentaire d'une cellule d'une feuille masquée
    porte la même marque dans la liste des commentaires.
  - **Ce qui est lu sans marque.** Le lecteur ne marque que ce que le format dit masqué. Une cellule
    écrite en blanc sur blanc, un format Excel qui n'affiche qu'un texte vide (`"";"";""`), une
    cellule placée très loin des autres (`XFD1048576`), ou le contenu d'une cellule couverte par une
    fusion, sont lus sans « (masquée) ». De même pour le format `;;;` appliqué sous condition (#647) :
    le lecteur n'évalue aucune condition, et « (masquée) » serait faux quand elle ne tient pas. Dans
    Excel, la mise en forme conditionnelle est de plus écrite après les cellules de la feuille, qu'il
    faudrait lire deux fois ; dans OpenDocument, c'est le `style:map` d'un style de cellule vers un
    autre style, ou l'extension `calcext:conditional-formats` de LibreOffice. Le commentaire d'une
    cellule d'une ligne ou d'une colonne masquée, ou au format `;;;`, est lui aussi lu sans marque :
    seule la feuille masquée marque ses commentaires. C'est la limite d'un document (texte blanc ou
    minuscule) : ce qui protège, c'est l'enveloppe, pas le tri.
  - Le texte masqué par un style dans une cellule OpenDocument, lui, n'est pas lu, comme dans un
    document. Une forme ancrée dans une cellule est lue avec elle, sauf si Calc ne la montre pas à
    l'écran (`drawooo:display` ou `draw:display` à `"none"` ou `"printer"`, #1454) : elle compte
    alors comme un passage masqué. Une forme de la feuille, ancrée à la page (`table:shapes`),
    n'est jamais lue.
- **La note de coupe ne contient aucun nom de feuille.** Elle est hors de l'enveloppe ; un nom de
  feuille vient du fichier. Elle dit le rang de la feuille et la cellule où la lecture s'est arrêtée
  (« dans la feuille 2 sur 3, à la cellule C340 »), puis que la ligne de cette cellule, en fin de
  texte, est coupée (#658) : un montant tronqué ne passe pas pour entier. Le serveur revérifie ces
  trois valeurs (des entiers bornés, une référence de cellule) avant de l'écrire : un enfant qui y
  glisserait un nom est refusé.
- **La suite d'un grand classeur** (#658). `read_file` de Microsoft 365 et de Fichiers, et
  `read_file_content` de Google Drive, acceptent `startSheet` (le rang de la feuille) et `startCell`
  (une cellule, comme `C340`). Le fichier est téléchargé et relu en entier par le même processus,
  avec les mêmes limites (8 Mo, 20 s, 512 Mo, environ 19 000 caractères) : seul change l'endroit où
  l'écriture du texte commence. Ce qui précède le départ n'est pas écrit (feuilles d'avant, lignes
  au-dessus, cellules à gauche, leurs commentaires) ; une feuille Excel d'avant le départ n'est pas
  même ouverte. Chaque valeur garde son adresse d'origine, et les marques restent vraies : la feuille
  de départ est lue depuis son début, colonnes masquées comprises. Le départ est revérifié par le
  serveur (un rang entier de 1 à 100 000, une cellule dans `XFD1048576`) avant tout téléchargement,
  et l'enfant n'en reçoit jamais d'autre ; le nombre de feuilles qu'il annonce en retour est lui aussi
  revérifié.
  - **La note d'un résultat d'outil est hors de l'enveloppe**, après elle, comme celle d'un fichier
    texte depuis #651 : elle passe par `McpCallResult.note`, que `vendorAnswer` pose après
    `<untrusted_data>`. Une cellule du classeur ne peut donc pas l'imiter. Elle ne contient que des
    nombres, des rangs de feuille et des références de cellule revérifiés par le serveur, et le
    plafond : ce qui n'a pas été lu avant le départ, où la lecture s'est arrêtée, et les valeurs de
    `startSheet` et `startCell` qui en lisent la suite. Jamais un nom de feuille ni un contenu du
    fichier. La note d'un document Word ou OpenDocument lu par un connecteur suit la même règle. Un
    test vérifie ce que reçoit le modèle : l'enveloppe, puis la note.
  - **Où reprendre.** Coupée dans une cellule, la lecture reprend au début de cette cellule. Coupée
    hors d'une cellule (entre deux feuilles, ou dans la liste des fusions d'une feuille), elle reprend
    à la première feuille dont aucune valeur n'a été écrite, en `A1`. L'enfant annonce l'une ou
    l'autre, jamais les deux, et le serveur revérifie le rang, le compte et la cellule comme pour la
    coupe. Une valeur plus longue que sa borne (2 000 caractères pour un texte, 1 000 pour une
    formule) se termine par `… [valeur coupée : N caractères sur M]` : elle ne passe plus pour
    entière. L'en-tête borne ses listes de feuilles à environ 1 000 caractères chacune, avec le
    nombre des autres, et ne dit « lues » que les feuilles masquées à partir du départ : un classeur
    de centaines de feuilles masquées ne peut plus remplir la place avant la première valeur.
  - **Un fichier qui ne se dit pas classeur est refusé** avec ces paramètres, avant tout
    téléchargement : un texte, un PDF, un document Word ou OpenDocument, un Google Sheets (qui
    s'exporte en texte). C'est la règle de `startLine` (#651), qui est refusé hors d'un fichier texte.
    Un fichier se dit classeur par son type annoncé ou son nom (`.xlsx`, `.ods`). S'il est en fait un
    document, il est lu depuis son début, et la note le dit.
  - **Un classeur joint se relit par `read_attached_spreadsheet`** (#1316), avec les mêmes
    `startSheet` et `startCell`, le même lecteur isolé, dans la voie de la personne, et le même
    plafond. Seule change la source des octets : la ligne de la pièce jointe, rien n'est téléchargé.
    Sa lecture à l'envoi reste celle qui est rejouée à chaque tour.
    - **Le contrôle d'accès est celui de la remise des pièces au modèle.** Les octets ne viennent que
      de `loadAttachmentForTurn`, appelé avec la personne et le fil du tour, comme pour la remise :
      un sujet dont la personne est membre, non supprimé, et sur le fil d'un sujet la pièce de ce
      sujet seulement ; une pièce encore en attente ne se relit que par la personne qui l'a jointe.
      Une pièce d'une autre conversation ou d'un autre compte reçoit la même réponse qu'un
      identifiant inconnu. Des tests le vérifient sur la base, à travers l'outil tel que le tour le
      reçoit (`server/tests/classeur-joint.test.ts`).
    - **Un outil par tour.** Il n'est offert qu'au tour dont les messages nomment une pièce jointe,
      et ne relit que les pièces que ces messages nomment : un identifiant que le modèle inventerait
      n'est pas même cherché. Ce n'est pas la garde (sur un tour de conversation, ces messages
      viennent du navigateur, et `loadAttachmentForTurn` décide), mais sur un fil qu'aucun sujet ne
      tient (un relais), l'outil ne relit que l'historique qu'on lui a remis. Ni un spécialiste
      consulté ni un point de suivi ne le reçoivent. Un collègue IA distant le reçoit avec ses
      outils accordés, et son appel est exécuté par le serveur.
    - **Ce qui change pour un collègue IA distant.** Il recevait déjà les 120 000 premiers caractères
      de chaque classeur joint de sa conversation ; il peut maintenant en lire la suite, lecture
      après lecture. Aucune autre pièce ne lui est ouverte : l'outil ne relit que celles que les
      messages du tour nomment, et que la remise des pièces lui donnait déjà.
    - L'outil est offert dès qu'un message nomme une pièce jointe, même une image ou un PDF ; il
      refuse ensuite tout fichier qui n'est pas un classeur. Chaque appel relance le lecteur, borné
      comme celui d'un connecteur (8 Mo, 20 s, 512 Mo, une lecture à la fois par personne).
    - Un fichier qui n'est pas un classeur Excel ou OpenDocument (son type rangé à l'envoi, lu dans
      son contenu) est refusé sans être relu. Le résultat est dans l'enveloppe des contenus non
      fiables, la note de coupe après elle ; un refus, qui cite le nom du fichier choisi par un
      membre, est enveloppé aussi.
    - La note d'un classeur joint lu en partie dit comment lire la suite seulement si le tour a
      l'outil : `startSheet`, `startCell`, le nom de l'outil et l'identifiant de la pièce, un UUID
      déjà revérifié par le chargement. Rien d'autre du fichier.
  - **Un fichier texte joint se relit par `read_attached_text`** (#1403) : une transcription SRT
    ou WebVTT, un texte, du Markdown, un CSV ou du JSON, à partir d'une ligne (`startLine`), environ
    19 000 caractères par appel, en lignes entières. Pour une transcription, la lecture s'arrête
    aussi à la fin d'un passage entier. Le patron est celui de `read_attached_spreadsheet`, sans
    lecteur isolé : le texte est décodé et nettoyé dans le serveur (`decodeTextFile`, puis
    `cleanText`), comme la remise des pièces le fait déjà à chaque tour.
    - **Le contrôle d'accès est celui de la remise des pièces au modèle**, comme pour un classeur
      joint : les octets ne viennent que de `loadAttachmentForTurn`, avec la personne et le fil du
      tour. Une pièce d'une autre conversation ou d'un autre compte reçoit la même réponse qu'un
      identifiant inconnu. Des tests le vérifient sur la base, à travers l'outil tel que le tour le
      reçoit (`server/tests/texte-joint.test.ts`).
    - **Un outil par tour**, offert, borné et refusé comme celui des classeurs : seulement au tour
      dont les messages nomment une pièce jointe, et seulement pour les pièces qu'ils nomment. Ni un
      spécialiste consulté ni un point de suivi ne le reçoivent. Un collègue IA distant le reçoit, et
      son appel est exécuté par le serveur : il peut lire la suite d'une pièce texte que la remise
      lui donnait déjà, rien d'autre. Une pièce qui n'est pas du texte est refusée sans être lue.
    - **La coupe de la pièce dépend de l'outil.** Quand le tour l'a, la pièce texte s'arrête à la fin
      d'une ligne (d'un passage pour une transcription), et sa note dit la ligne où reprendre, le nom
      de l'outil et l'identifiant de la pièce, un UUID déjà revérifié par le chargement : des
      nombres, rien d'autre du fichier. Sans l'outil, la coupe reste au caractère, comme avant.
    - **Le premier brouillon de « Préparer le compte rendu »** (#1303) reste sans application. Sur
      une transcription de plus de 120 000 octets, il reçoit ce seul outil, et les outils que le
      navigateur offre au tour lui sont retirés (`BrouillonSansOutilsDuNavigateur`). Le résultat
      est dans l'enveloppe des contenus non fiables, la note après elle ; un refus, qui cite le nom
      du fichier, est enveloppé aussi.
- **Les répétitions d'OpenDocument** (une ligne ou une cellule répétée un million de fois) ne sont
  pas déroulées quand elles sont vides : une feuille de 1 048 576 lignes vides se lit en quelques
  millisecondes, et une cellule qui n'a qu'un commentaire, répétée sur toute la feuille, ne donne
  qu'un commentaire. Les colonnes masquées d'une feuille sont réunies, avant ses lignes, en un
  drapeau par colonne : 400 000 colonnes masquées ne ralentissent plus la lecture de chaque cellule
  (elles menaient au délai de 20 secondes).

Les tests : `server/tests/office-text.test.ts` et `zip-archive.test.ts` (rendu, refus, limites,
isolement), `office-sheets.test.ts` (les classeurs), `office-attachments.test.ts`,
`office-attachments-routes.test.ts`, `office-turn-reader.test.ts`, `microsoft-graph-office.test.ts`,
`classeur-joint.test.ts` (un classeur joint relu, #1316), `texte-joint.test.ts` (un fichier texte
joint relu, #1403), `restriction-modification.test.ts` (la
restriction de modification d'un document Word et la décision avant une copie modifiée, #1077),
`droits-source.test.ts` (les droits sur le fichier source, contre le faux Fichiers et un Google
Drive simulé, #1381), `inventaire-lot.test.ts` (l'inventaire avant un traitement par lot, sur vingt
fiches fictives rangées dans le faux Fichiers, #1401), `originaux-lot.test.ts` (le relevé des
originaux d'un lot et leur revérification, #1520), `texte-de-recherche.test.ts` (le texte où
l'inventaire cherche la mention : en-têtes et pieds de page, texte masqué, modifications suivies,
#1434 ; une image en en-tête ou en pied de page, #1444), et les suites de Fichiers et de Google
Drive. Les documents de test sont construits en clair par `server/tests/fixtures/office.ts`, selon
les normes (ECMA-376, OASIS ODF 1.3). D'autres, fictifs, ont été enregistrés par un vrai logiciel et
sont rangés dans `server/tests/fixtures/office/`, avec leur provenance (`PROVENANCE.md`) : deux par
`textutil` de macOS, un `.odt` et un `.ods` par LibreOffice 26.8 (#1408), un `.docx` et un `.xlsx`
par Word et Excel 16 pour Mac (#1406), un `.pptx` par PowerPoint 16 pour Mac, son auteur anonymisé
à la main (#1455), et un `.odp` par LibreOffice Impress 26.8 (#1454).
`office-vrais-fichiers.test.ts` lit ces six derniers mot pour mot, et vérifie
qu'aucune de leurs propriétés ne porte de nom de personne, de compte, d'imprimante ni de chemin
local. Les mutants des gardes (taille, temps, mémoire, sortie, réseau, macro, enveloppe, voie,
texte masqué, tableur, restriction de modification, droits sur la source, inventaire d'un lot,
texte de recherche, image en en-tête, état des originaux d'un lot) :
`server/scripts/mutants-lecture-bureautique.ts`.

### Les présentations

Depuis #1407, une présentation passe par le même processus, les mêmes limites et la même enveloppe
qu'un document (`server/src/documents/office-markdown.ts`, « Les présentations »). Ce qui lui est
propre :

- **Diapositive par diapositive**, dans l'ordre de la présentation (`p:sldIdLst` de PowerPoint,
  l'ordre des `draw:page` d'OpenDocument) : un titre « Diapositive 3 sur 12 », le titre de la
  diapositive, le texte de ses zones, ses listes et ses tableaux. Une cellule couverte par une
  fusion porte la marque de sa fusion : dans un tableau d'OpenDocument (`table:covered-table-cell`,
  #1475) comme dans un tableau de PowerPoint (#1485). PowerPoint écrit chaque cellule couverte à
  part : `hMerge` à droite de la première cellule, « de gauche », et `vMerge` dessous, « au-dessus »,
  qui l'emporte quand elle a les deux. Le texte qu'une cellule couverte garde n'est pas lu :
  PowerPoint ne le montre pas.
  Une diapositive que la liste ne
  nomme pas n'est pas lue ; nommée deux fois, elle l'est une fois. Les puces et la numérotation que
  la diapositive n'écrit pas elle-même (celles du masque) ne sont pas lues dans le masque : seules
  les zones de corps et de contenu sont tenues pour des listes, sauf `a:buNone`.
- **Les notes de l'orateur et les commentaires** suivent le texte de leur diapositive, chacun sous
  son titre, jamais mêlés à lui. PowerPoint : la page de notes reliée à la diapositive, toutes ses
  formes (zone de corps et zones de texte libres) sauf l'image de la diapositive, l'en-tête, le pied
  de page, la date et le numéro ; les commentaires d'avant 2018 (`p:cm`) et les « modernes »
  (`p188:cm`), chacun suivi de ses réponses, et la liste de leurs auteurs. OpenDocument :
  `presentation:notes`, `officeooo:annotation` (LibreOffice) et `office:annotation` (ODF 1.3). Tout
  est dans l'enveloppe des contenus non fiables, notes et commentaires compris.
- **Une diapositive masquée est lue**, et dite « (diapositive masquée) » (`show="0"` de PowerPoint ;
  un style de page `presentation:visibility="hidden"`) : la personne la voit dans son éditeur, comme
  une feuille masquée d'un classeur.
- **Une forme masquée n'est pas lue**, comme un texte masqué : `p:cNvPr hidden="1"` (le volet de
  sélection de PowerPoint), d'une forme ou d'un groupe, et `draw:display="none"` d'OpenDocument, ou
  `"printer"` (une forme imprimée mais jamais montrée à l'écran), sur la diapositive comme dans ses
  notes, son titre ou ses commentaires. LibreOffice écrit ce masquage dans son extension,
  `drawooo:display` : la lecture le regarde aussi depuis #1454, qui l'a trouvé sur une présentation
  enregistrée par Impress. Avant, une forme masquée dans Impress était lue. Le texte masqué
  d'OpenDocument (`text:display="none"`) suit
  la règle des documents. La fin du texte
  dit combien de formes et de passages masqués n'ont pas été lus. Limite : une forme placée hors de
  la diapositive, ou couverte par une autre, n'est pas masquée au sens du format, et elle est lue ;
  une forme seulement masquée par un calque de LibreOffice Draw l'est aussi.
- **Jamais lus** : l'en-tête, le pied de page, la date et le numéro de diapositive (zones réservées
  `hdr`, `ftr`, `dt`, `sldNum` ; cadres `header`, `footer`, `date-time`, `page-number`), le contenu
  de repli `mc:Fallback` (qui doublerait le texte du choix), les animations et les transitions.
- **Jamais ouverts** : les images, les vidéos et les sons, les graphiques et les SmartArt (leur texte
  est dans des parties à part), les objets incorporés ou liés (`p:oleObj`, `draw:object`,
  `draw:plugin`), le masque et les dispositions, la macro d'un `.pptm` (`vbaProject.bin`) et les
  modules Basic d'un `.odp`. Seules sont ouvertes la présentation, ses diapositives, leurs pages de
  notes, leurs commentaires et la liste de leurs auteurs, et seulement si ce sont des parties XML.
  Une relation `TargetMode="External"` n'est jamais suivie : un test fait lire une présentation qui
  désigne un serveur local (image, vidéo, page de notes, commentaires, auteurs) et vérifie qu'aucune
  requête n'y arrive ; un autre range des parties illisibles là où sont ces contenus, et la lecture
  réussit, donc rien ne les a ouvertes.
- **Coupe** : au-delà de 120 000 caractères (environ 19 000 par un connecteur), la note dit la part
  des diapositives lue, hors de l'enveloppe. Pour un `.pptx`, elle se compte en diapositives ; pour
  un `.odp`, en octets de `content.xml` (styles automatiques compris) : la part dite est approchée.
- **Formats acceptés** : `.pptx` et `.odp`, et leurs deux types. Un diaporama (`.ppsx`), un modèle
  (`.potx`) ou une présentation à macros (`.pptm`) ne passent pas les portes d'entrée (pièce jointe,
  connecteurs) ; renommés en `.pptx`, ils sont reconnus au contenu de l'archive et lus, macro jamais
  ouverte.
- **Limites** : les réponses des anciens commentaires en fil (PowerPoint 2013 à 2019, `p:cm` avec
  `p15:threadingInfo`) sont lues comme des commentaires à part, sans la marque « réponse ».
  Depuis #1455, les tests lisent une présentation enregistrée par PowerPoint 16 pour Mac, avec un
  commentaire moderne et sa réponse. Son auteur a été anonymisé à la main : PowerPoint pour Mac
  n'a pas l'option « Supprimer les informations personnelles ». Les autres présentations des
  tests sont écrites par programme, sauf une, enregistrée par LibreOffice Impress (#1454). Pour
  les documents et les classeurs, LibreOffice est venu avec #1408, Word et Excel avec #1406.

Les tests : `server/tests/office-presentations.test.ts`, plus les présentations de
`office-attachments.test.ts`, `office-attachments-routes.test.ts` et
`microsoft-graph-office.test.ts`. Les mutants : le groupe « présentations » du banc
`mutants-lecture-bureautique.ts`.

## Grist

**Livré, essai réussi le 4/12/2026** ([#87](https://github.com/wevalue-consulting/escouade/issues/87)). La
composition `docker/grist/` installe Grist pour une administration ; son exploitation (démarrer,
sauvegarder, restaurer, changer la clé) est dans [`docs/grist.md`](../grist.md). Escouade l'appelle
par son application Grist ([#88](https://github.com/wevalue-consulting/escouade/issues/88)) : voir
[L'application Grist d'Escouade](#lapplication-grist-descouade).

- **Image figée** : `gristlabs/grist-oss` (Apache-2.0, sans le code de l'édition complète), version
  et empreinte épinglées. Rien n'est téléchargé au démarrage. Une mise à jour passe par une PR et
  par l'essai (`docker/grist/essai.sh`).
- **Formules sous gVisor.** Chaque document exécute ses formules Python dans le bac à sable gVisor de
  Grist, livré dans l'image, sans réseau ni fichiers du conteneur : une formule ne lit ni les autres
  documents, ni la base d'accueil, ni les secrets. Grist refuse de démarrer si ce bac à sable ne
  s'initialise pas. **Limites** : ce gVisor est un fork de 2022, que l'image 1.7.23 reprend
  encore. La sonde lit `release-20220309.0-11-g134df272d531` : c'est le code de
  `release-20220314.0`, plus deux commits de Grist Labs (mars 2022) ; il ne suit pas les versions
  publiées à partir de `release-20220321.0`. Pour tourner dans un conteneur ordinaire, il a perdu
  les couches de protection qui demandent des privilèges, comme le dit le `Dockerfile` de Grist.
  Une formule qui en sortirait aurait les droits de Grist dans le conteneur : lire et modifier tous
  les documents et la base d'accueil (avec ses clés d'API), lire les secrets de l'environnement, et
  joindre le réseau, dont rien ne filtre les sorties. Sur le réseau Docker `grist`, elle ne
  trouverait que Grist et le serveur d'Escouade : ni Postgres, ni les postes des collègues IA, ni la
  copie vers S3 (`tests/grist-compose.test.ts`).
- **Grist lui-même sous runc, privilèges réduits** : toutes les capacités retirées sauf celles du
  démarrage (`CHOWN`, `DAC_OVERRIDE`, `FOWNER`, `SETGID`, `SETUID`), `no-new-privileges`, Grist sous
  un utilisateur sans privilège. Un défaut de Grist ou de Node exploité n'a donc que l'isolement de
  Docker entre lui et le noyau de l'hôte.
- **Pourquoi pas runsc** : le gVisor de l'image ne démarre pas dans un autre gVisor (essai du
  4/12/2026). La composition retient runc avec le bac à sable gVisor de Grist. C'est le montage que
  Grist [recommande](https://support.getgrist.com/self-managed/#how-do-i-sandbox-documents), et pour
  lequel il livre son gVisor dans l'image ; il ne vaut qu'avec `GRIST_SANDBOX_FLAVOR=gvisor`, écrit
  en dur, car sans cette variable l'image exécute les formules sans bac à sable (`ICreate.ts` et
  `NSandbox.ts` de Grist 1.7.23). C'est aussi le bac à sable que demande la spec 05, et la seule
  configuration essayée avec succès. Ses coûts : un gVisor de 2022, allégé, devant les formules ; l'isolement de
  Docker seul devant Node. Deux autres configurations sont comparées dans
  [`docs/grist.md`](../grist.md#pourquoi-runc-et-pas-runsc) :
  - un `runsc` à jour dans le conteneur : **écarté le 6/12/2026, sans essai**
    ([#129](https://github.com/wevalue-consulting/escouade/issues/129),
    [comparaison](../grist.md#un-runsc-à-jour-dans-le-conteneur)). Il mettrait un gVisor à jour devant
    les formules, mais les profils seccomp et AppArmor du conteneur devraient le laisser créer des
    espaces de noms et monter des systèmes de fichiers. Ces droits iraient aussi à Node, qui lance
    `runsc` : l'isolement de Node face à l'hôte baisserait. À revoir si gVisor reçoit un mode sans
    privilège, ou si Grist a sa propre machine ;
  - runsc avec le bac à sable pyodide.

  Pour isoler Grist davantage, lui dédier une machine ou une VM.
- **Écrit en dur** dans `docker/grist/compose.yaml`, qu'aucun réglage du `.env` ni de la base de
  Grist ne change (vérifié par `tests/grist-compose.test.ts`) : le bac à sable gVisor, le runtime
  `runc` et ses privilèges réduits, la connexion par OIDC. Seul un autre fichier de composition le peut
  (`compose.override.yaml`, ou un fichier nommé par `COMPOSE_FILE`) : c'est l'affaire de qui
  administre la machine. **Coupé en dur** de même : la fonction `REQUEST`, les
  webhooks (aucun domaine admis), la télémétrie, la vérification automatique des versions, la liste
  de widgets, le passage à l'édition complète (code téléchargé depuis grist-static.com), l'assistant
  IA (aucune clé). Personne n'entre sans se connecter ; pas de site personnel, sauf le temps du
  premier démarrage, que Grist 1.7.23 exige sur une base neuve ; seul l'administrateur de Grist crée
  une organisation.
- **Connexion des personnes** par OIDC, chez le fournisseur d'identité nommé dans `.env`
  (proposition de la spec 05 : celui d'Escouade). `state`, `nonce` et PKCE sont demandés. Grist
  refuse une adresse que le fournisseur ne dit pas vérifiée, sauf
  `GRIST_OIDC_SP_IGNORE_EMAIL_VERIFIED=true` : le fournisseur garantit alors seul les adresses.
- **Côté navigateur**, un widget personnalisé dont l'auteur d'un document colle l'adresse est chargé
  par le navigateur de qui ouvre la page : Grist ne propose aucune liste de widgets, mais n'empêche
  pas de coller une adresse.

### L'espace réservé et le compte dédié

- **Un compte de service par organisation Grist** (site d'équipe). Sur une instance à services,
  l'exploitant déclare une organisation distincte pour chaque service, avec une éventuelle
  organisation commune. Chaque compte dédié est membre d'une seule organisation.
- **Limite** : Grist ouvre aussi à ce compte, si l'on connaît leur identifiant, les documents qu'un
  propriétaire rend publics, dans n'importe quelle organisation, et ceux qu'il partage directement
  avec le login du compte (`…@serviceaccounts.invalid`). Escouade vérifie que le document appartient
  à une organisation ouverte à la personne avant toute lecture de son contenu.
- **Données communes**. L'organisation déclarée commune est accessible à toutes les personnes
  admises aux outils, y compris sans service. En mode historique, cette règle s'applique à
  l'unique organisation. Avec des services nommés, les autres organisations sont réservées à leurs membres.
- **Le compte dédié est un compte de service Grist**, créé par un administrateur durable de Grist :
  lui seul change la clé, et elle est refusée si son compte est désactivé. Le compte de service n'a
  qu'une clé d'API, ne se connecte pas à l'écran et n'existe pas chez le fournisseur d'identité. Il
  est éditeur de l'organisation réservée : sa clé permet de lire, d'ajouter et de modifier dans ses
  documents. Ce qu'Escouade en fait (lire, ajouter, mettre à jour, jamais supprimer ni toucher au
  schéma ou aux formules) est borné par l'application d'Escouade, pas par Grist.
- **Toute personne connectée peut créer ses propres comptes de service** : Grist ne réserve pas
  cette création à l'administrateur. Comme tout compte, un compte de service reçoit les droits que
  lui donnent son créateur et les propriétaires qui lui partagent un document. Parmi les comptes de
  service, seul le compte dédié est membre de l'organisation réservée : la liste de ses membres le
  montre.
- **Le registre de Grist identifie le compte de l'organisation concernée.** Celui d'Escouade indique qui a demandé chaque écriture.
- **Une écriture reprise par la personne** (règle « Vous laisser la main ») ne passe pas par le
  compte dédié : la personne la fait elle-même dans Grist, et rien ne part d'Escouade. Le registre
  d'Escouade garde sa décision (`approval.person_decided`, `handled`), sans ligne
  `mcp.call_rejected`, au premier retour de la carte comme à sa relecture, tant que le document
  reste dans l'espace Grist de la personne (#696). Limite : si la personne change de service avant
  ce retour ou cette relecture, et que le document n'est plus dans son espace, le précontrôle de
  Grist refuse l'appel avant la porte des validations. Une ligne `mcp.call_rejected`
  (`before_approval`) s'ajoute alors à la décision, qui reste au registre, et rien n'est écrit.
  Une écriture validée part une fois. Relue, elle n'est pas refaite, et son résultat n'est rendu que si ses
  organisations restent ouvertes à la personne : sinon une ligne `mcp.call_rejected`
  (`other_service`) le dit.
- **Date d'expiration obligatoire** : passé cette date, les appels qui utilisent la clé expirée
  échouent. Noter la date et la repousser avant l'échéance.

### Un tableau commun à deux services

**Cartographie du 16/12/2026 et périmètre proposé, à valider**
([#1054](https://github.com/wevalue-consulting/escouade/issues/1054)). Rien ne change dans le
produit. Cette section dit ce que Grist et Escouade font aujourd'hui quand deux services veulent
suivre un même tableau, et ce qu'un tableau commun ouvrirait.

**Le banc.** Un Grist OSS 1.7.23 jetable, l'image figée de `docker/grist/compose.yaml`, avec des
comptes de service et des données fictifs. Il a tourné dans deux réglages : celui de la composition
d'Escouade, sans la connexion OIDC, qui ne sert pas aux appels par clé ; et l'image telle quelle, en
service et avec les comptes de service activés, comme une installation existante. Le banc compte une
organisation et un compte de service pour chacun des trois services fictifs (Finances, Ressources
humaines, Juridique), une organisation commune et une organisation dédiée aux deux premiers. Le
connecteur d'Escouade (`server/src/plugins/grist.ts`) y a été appelé comme la porte l'appelle, avec
les services de la personne du tour. Deux passages ont donné les mêmes statuts. Le banc ne tourne
pas dans la CI : ses scripts et ses relevés sont
[sur l'issue](https://github.com/wevalue-consulting/escouade/issues/1054#issuecomment-7754166015).
Dans la suite, A est une personne des finances, B des ressources humaines et C du juridique, le
service qui ne doit rien voir ; « l'organisation de A » est celle de son service.

**Ce qu'Escouade permet aujourd'hui.**

- **Une organisation sert un seul service.** Deux services ne peuvent déclarer ni le même nom
  d'organisation ni la même clé : le serveur refuse de démarrer
  (`server/tests/grist-services-config.test.ts`), avec « Donnez à chaque service et à
  l'organisation commune une organisation Grist et une clé distinctes. »
  (`server/src/plugins/grist-config.ts`, relevé sur le banc). Le contrôle compare les noms, pas
  les organisations : limite 8 plus bas.
- **L'organisation commune s'ouvre à tous** : à toute personne admise aux outils, de tout service
  et sans service (`gristForServices`, `server/tests/grist-services.test.ts`). Sur le banc, C et
  une personne sans service en lisent les lignes. Ce n'est pas un partage entre deux services.
- **Un partage fait dans Grist n'atteint pas Escouade.** En mode services, le connecteur ne cherche
  un document que dans l'inventaire des organisations des services de la personne et de
  l'organisation commune, chacune lue avec sa propre clé. B reçoit « Ce document n'est pas dans
  l'espace Grist d'Escouade. Rien n'a été lu ni écrit. N'utilise que les documents que donne
  list_documents. » Aucune requête ne part vers le document. Le banc l'a relevé,
  pour B comme pour C, sur un document partagé, un dossier partagé, un document public et un
  document d'un site personnel, et pour B sur un document ajouté ensuite au dossier partagé. En mode
  historique, Escouade lit la fiche du document pour comparer son organisation, puis refuse de même
  (`server/tests/grist.test.ts`, documents public et partagé).
- **Cinq outils seulement** : `list_documents`, `list_tables`, `read_records`, `add_records` et
  `update_records`. Aucun ne lit l'historique, les pièces jointes, les membres, le document entier
  ou une requête SQL. Une table `_grist_…` est refusée avant tout appel. Une colonne de pièces
  jointes se lit comme un identifiant (`["L", 1]`), jamais comme un fichier.

**Ce que chaque placement du tableau ouvre.** La colonne « Grist » donne ce que la clé du compte de
service répond. La colonne « Escouade » donne ce que lit la personne par un collègue IA.

| Placement du tableau | Grist, clé de B | Grist, clé de C | Escouade, B | Escouade, C |
|---|---|---|---|---|
| Organisation commune | 403. Escouade lit avec la clé commune, pour tous | 403, idem | Lit | Lit |
| Document de l'organisation de A, partagé en éditeur avec le compte de B | Le document entier (détail plus bas) | 403 | Refus | Refus |
| Dossier de A partagé en éditeur avec le compte de B | Chaque document du dossier, y compris ceux qu'on y range ensuite | 403 | Refus | Refus |
| Compte de B lecteur de l'organisation de A | Toute l'organisation de A, en lecture | 403 | Refus | Refus |
| Document de A rendu public (lecteurs) | Le document entier, en lecture | Le document entier, en lecture | Refus | Refus |
| Document d'un site personnel partagé en éditeur avec le compte de B (installation ordinaire) | Le document entier | 403 | Refus | Refus |
| Organisation dédiée à A et B, avec son propre compte | 403 : seule la clé dédiée l'ouvre, pas celles de A, de B ou de C | 403 | Lit, si B est d'un service déclaré pour cette organisation (plus bas) | Refus |

**Le détail, opération par opération.** Trois cas sont comparés. Un document de A partagé en
éditeur avec le compte de B. Le même document avec une règle d'accès de Grist qui cache à B la
table privée de A. L'organisation dédiée, lue avec sa clé.

| Opération de l'API de Grist | Document partagé | Même document, règle d'accès | Organisation dédiée | Escouade |
|---|---|---|---|---|
| Organisations du compte (`GET /api/orgs`) | Celle de A y apparaît, avec son nom | Idem | L'organisation dédiée seule | Ne lit que les organisations configurées |
| Inventaire de l'organisation de A | Le document partagé, ou tout le dossier partagé | Idem | Toute l'organisation dédiée | `list_documents` : les organisations des services de la personne et la commune |
| Fiche du document | Son nom, ceux de son dossier et de l'organisation de A | Idem | Son nom, ceux de son dossier et de l'organisation dédiée | Lue pour vérifier l'organisation, jamais rendue |
| Membres du document | Les adresses des personnes de A et les comptes de service | Idem | L'administrateur et le compte dédié | Aucun outil |
| Tables et colonnes | Toutes, table privée comprise | La table privée sort de la liste ; `_grist_Tables` garde une ligne sans nom | Toutes | `list_tables` |
| Lignes de la table commune | Lues et ajoutées | Lues et ajoutées | Lues et ajoutées | `read_records` ; `add_records` et `update_records` après la carte |
| Lignes de la table privée | Lues et ajoutées | 403 | Aucune table privée n'y entre | Lues seulement dans un document de l'espace de la personne |
| Tables `_grist_…` (métadonnées, règles d'accès) | Lues | Lues, filtrées | Lues | Refusées avant tout appel |
| Historique : liste des états | Lue | Lue (nombre et empreintes) | Lue | Aucun outil |
| Historique : comparaison de deux états | Anciennes valeurs lisibles | 403 | Anciennes valeurs d'un document déplacé lisibles | Aucun outil |
| Pièces jointes : liste et contenu | Lus | Liste vide ; la pièce d'une ligne lisible se télécharge | Liste lue (aucune pièce sur le banc) | Aucun outil |
| Document entier, CSV, SQL | Lus | 403 (CSV de la table privée : 404) | Document entier lu ; CSV et SQL non relevés | Aucun outil |
| Autre document de l'organisation de A | 403 | 403 | 403 | Refus |

Avec la clé de C, chaque opération sur ces documents répond 403, règle d'accès posée ou non. Sa
liste d'organisations ne montre que la sienne, et en plus un site personnel dans l'installation
ordinaire.

**Limites constatées.**

1. **Aujourd'hui, aucun réglage ne limite un tableau commun à deux services sans droit implicite.**
   L'organisation commune s'ouvre à tous, une organisation ne sert qu'un service, et Escouade
   refuse un partage fait dans Grist. Un « service de partage » déclaré ouvre plus que le tableau
   (plus bas). **Le refus reste.** Ne mettez dans l'organisation commune que
   ce que tous peuvent lire, et ne partagez rien dans Grist entre les organisations des services.
2. **Un document partagé en éditeur dans Grist ouvre bien plus que des lignes** au compte de
   service de l'autre service : la table privée du même document, l'historique avec les anciennes
   valeurs, les pièces jointes, le document entier, les adresses des personnes de l'autre service et
   le nom de son organisation. Un dossier partagé en éditeur ouvre aussi tout document qu'on y range
   ensuite, sans que personne l'ait partagé. Un compte lecteur de l'organisation lit toute
   l'organisation, sans les adresses des personnes. Escouade n'en lit rien, mais la clé porte ces
   droits : il suffirait d'une fuite de cette clé, ou d'une erreur d'Escouade.
3. **Une règle d'accès de Grist ne ferme pas tout.** Elle cache la table privée, la comparaison
   d'états, le document entier et le SQL. Elle laisse lisibles le nombre d'états, une ligne sans nom
   dans `_grist_Tables` et la liste des membres. C'est un droit fin dans la source, hors du produit
   (spec 17, non-objectifs) : une erreur de règle suffit à fuir. Sur Grist 1.7.23, une règle
   d'accès peut aussi bloquer une mise à jour conditionnelle (voir
   [Brancher Grist](administrateurs.md#brancher-grist)).
4. **Un document déplacé garde son historique.** Après son déplacement de l'organisation de A vers
   l'organisation dédiée, la clé dédiée y lit la valeur d'avant (99 999, devenue 10). Une copie
   modèle (`POST /api/docs/{docId}/copy` avec `asTemplate`) arrive sans ligne ni historique.
5. **Un document public se lit avec n'importe quelle clé**, celle de C comprise, dans les deux
   réglages. Escouade le refuse.
6. **Une installation ordinaire** (l'image telle quelle) répond de même au partage. En plus, un
   compte de service y crée sa propre organisation (403 dans la composition d'Escouade), et les
   sites personnels existent : la liste d'organisations du compte de B en montre deux, dont celui
   de l'administrateur, qui lui a partagé un document. Ce document s'ouvre à lui. Escouade refuse
   ces documents.
7. **Grist refuse un nom d'organisation de deux caractères** (« Domain must contain more than 2
   characters »). L'exemple de [Brancher Grist](administrateurs.md#brancher-grist) écrit donc
   `ressources-humaines`, pas `rh`. La configuration d'Escouade accepte encore un tel nom :
   l'erreur ne paraît qu'à la création de l'organisation dans Grist.
8. **Deux noms pour une même organisation**
   ([#1682](https://github.com/wevalue-consulting/escouade/issues/1682)). Grist lit `o-<id>` comme
   l'organisation qui porte cet identifiant, et la configuration d'Escouade acceptait ce nom. Sur le
   banc, le service des ressources humaines a été déclaré sur `o-3`, l'identifiant de l'organisation
   des finances, avec sa propre clé, et le contrôle que le serveur lance au démarrage
   (`gristSetupCause`) l'a accepté. Le compte des ressources humaines était lecteur des finances : B
   a lu le budget des finances. Depuis #1682, le serveur refuse de démarrer sur un nom `o-…`, comme
   sur les autres noms que Grist lit autrement (voir [Brancher Grist](administrateurs.md#brancher-grist)).
9. **Non essayé** : les personnes qui se connectent à Grist par OIDC, une autre version que 1.7.23,
   l'instance cible, les webhooks et `REQUEST`, le retrait d'un service (dernier critère de #1054),
   les cartes de validation et le registre. Les webhooks et `REQUEST` sont coupés en dur dans la
   composition d'Escouade ; d'après la source de Grist 1.7.23, ils sont aussi fermés par défaut dans
   l'image, et `ALLOWED_WEBHOOK_DOMAINS` et `GRIST_ENABLE_REQUEST_FUNCTION` les ouvrent.

**Périmètre de partage proposé, à valider.** Ce n'est pas une décision. Une personne de l'équipe
le valide avant toute extension : les trois derniers critères de #1054 l'attendent. Une option
doit tenir cette règle : une organisation, une clé, une liste finie et déclarée des services
habilités, et aucune table privée d'un service dans cette organisation. Une option où seul un
partage de document ou de dossier sépare les services donne à la clé d'un service des droits dans
l'organisation d'un autre : la spec 17 a retenu l'inverse, une organisation et une clé par service
(question 9). Une option où seule une règle d'accès de Grist les sépare relève des droits fins dans
une source, hors du produit (spec 17, non-objectifs).

1. **Une organisation Grist dédiée au tableau commun**, avec son propre compte de service, éditeur
   de cette seule organisation. N'y mettre qu'un document neuf, ou une copie modèle, puis les
   lignes convenues. Jamais un document déplacé depuis l'organisation d'un service, ni une table
   privée.
2. **Aucun partage dans Grist** entre les organisations des services : ni document, ni dossier, ni
   membre, ni document public. L'exploitant le vérifie dans les membres de chaque organisation et
   les accès de chaque document.
3. **Dans Escouade, la liste des services habilités, déclarée.** Deux voies :
   - **sans code, dès aujourd'hui, et non proposée** : déclarer un « service de partage » dans
     `OPENBOT_SERVICES`, par exemple « Finances et RH », avec l'organisation dédiée.
     L'administrateur y inscrit les personnes des deux services, ou l'annuaire avec SCIM. Le banc le
     confirme : A et B lisent le tableau, C ne le voit pas. Mais c'est un service comme un autre. Ce
     que l'administrateur lui affecte (une application, une collection, un serveur ajouté par
     adresse) s'ouvre à ses membres. Un groupe de ce service peut réunir des personnes des finances
     et des ressources humaines. Rien ne le relie aux deux services d'origine : une personne qui
     quitte les ressources humaines le garde tant qu'on ne l'en retire pas. Ce sont des droits
     implicites ;
   - **proposée** : une entrée de `LASUITE_GRIST_SERVICES` qui nomme l'organisation dédiée, sa
     variable de clé et la liste des services habilités. Elle serait relue à chaque appel avec les
     services de la personne : appartenir à l'un d'eux suffit, et quitter ce service retire l'accès
     par Escouade sans autre geste. Un droit donné dans Grist à une personne se retire dans Grist.
     Elle demande du code (les critères suivants de #1054). Elle revoit aussi la spec 17 sur deux
     points : la question 9, qui réserve le partage à une organisation commune ouverte à tous, et la
     garantie G1, qui borne une clé à un service de la personne. Il faut donc une décision dans
     `docs/decisions.md`.
4. **Les opérations** : celles des cinq outils, sur l'organisation dédiée seulement. Chaque écriture
   garde sa carte.
5. **Ce qui reste ouvert à qui tient la clé dédiée** : l'historique, les pièces jointes, le document
   entier et la liste des membres de cette seule organisation. Les personnes de A et de B qui
   ouvrent Grist elles-mêmes y sont ajoutées par l'administrateur, membres de cette seule
   organisation. Le registre de Grist n'y voit que le compte dédié ; celui d'Escouade dit qui a
   demandé chaque appel
   ([L'espace réservé et le compte dédié](#lespace-réservé-et-le-compte-dédié)).

### Changer la clé du compte dédié

Seule la personne qui a créé le compte le peut. Les commandes sont dans
[`docs/grist.md`](../grist.md#changer-la-clé-du-compte-dédié).

1. Nouvelle clé (`POST /api/service-accounts/<id>/apikey`) : l'ancienne est refusée aussitôt.
2. Remplacer la clé dans la variable de cette organisation, puis redémarrer Escouade. Jusque-là,
   les appels qui utilisent l'ancienne clé échouent.
3. En cas de fuite, avant tout : retirer la clé (`DELETE /api/service-accounts/<id>/apikey`). Plus
   aucune clé n'est valide pour ce compte jusqu'à l'étape 1.

À faire au moins à chaque départ d'une personne qui a pu lire la clé, à tout soupçon de fuite, et
avant la date d'expiration.

### L'application Grist d'Escouade

**Disponible en test** ([#88](https://github.com/wevalue-consulting/escouade/issues/88)). Servie dans
le déploiement (`server/src/plugins/grist.ts`), par l'API REST de Grist, sans serveur MCP. Réglages :
[configuration](../configuration.md#grist-la-suite-numérique--la-clé-dun-compte-de-service).

- **Fermée par défaut**. Sans configuration Grist, le serveur démarre. Quand Grist est configuré
  avec des services nommés, le serveur vérifie `LASUITE_GRIST_SERVICES` avant son démarrage.
  Chaque service doit avoir son organisation, sauf si l'exploitant déclare une organisation commune.
- **La clé du compte de service** vit dans la configuration du serveur, lue à chaque appel : ni dans
  la base, ni dans le coffre des clés, ni dans un journal, un résultat ou le registre. Elle ne part
  que vers l'origine de `LASUITE_GRIST_URL`, sans suivre de redirection. L'adresse gardée en base pour
  l'application, et une clé du coffre posée sur sa ligne, sont ignorées.
- **L'organisation vérifiée à chaque appel.** Sur une instance à services, la porte relit les
  appartenances de la personne du tour. Le transport vérifie le document dans l'inventaire des
  organisations autorisées avant de lire son contenu. Chaque requête utilise la clé de
  l'organisation concernée. Les données Grist synchronisées en mémoire gardent la preuve de leur
  origine. Le rappel vérifie que la personne a encore accès à toutes les organisations qui ont
  fourni le texte. Une ancienne importation sans preuve demande une nouvelle synchronisation.
  En mode historique, Escouade demande à Grist l'organisation du document (`GET /api/docs/{docId}`,
  champ `workspace.org`) et la compare, par son identifiant, à celle de `LASUITE_GRIST_ORG`. Un document
  public d'une autre organisation, ou partagé directement avec le compte, est refusé : « Ce document
  n'est pas dans l'espace Grist d'Escouade. Rien n'a été lu ni écrit. N'utilise que les documents
  que donne list_documents. » Vérifié contre la source de
  Grist 1.7.23 (références dans l'en-tête de `grist.ts`).
- **Les identifiants venus du modèle sont vérifiés avant tout appel** : un document en lettres et
  chiffres, une table ou une colonne en lettres, chiffres et `_`, jamais les tables de métadonnées de
  Grist. Aucun ne change de segment dans l'adresse.
- **Ni suppression, ni schéma, ni formule** : ces outils n'existent pas. Une écriture dans une
  colonne calculée par une formule est refusée avant la carte, puis de nouveau au moment d'écrire.
- **Pas de secret dans l'espace Grist** : les écritures nomment leurs colonnes dans une liste, pour
  que la carte ne masque pas une colonne « Passation ». Ce qui part chez Grist passe donc l'inspection
  des arguments d'Escouade sous sa forme envoyée (`{ records: [{ fields }] }`), avant la carte : une
  colonne nommée `password`, `token`, `api_key` ou `secret` qui porte une valeur est refusée, comme
  tout argument d'outil qui porterait un mot de passe ou une clé. Le refus est consigné au registre
  comme sur les autres connecteurs (`mcp.call_rejected`, `refusal: "sensitive_tool_arguments"`),
  avec le chemin et la catégorie trouvés (`contentInspection`), jamais la valeur : chercher cette
  catégorie au registre donne tous les refus pour secret, ceux de Grist compris. Les autres refus
  d'avant la carte (formule, document hors de l'espace, écriture trop longue) restent en
  `before_approval`.
- **Chaque écriture est soumise à la personne, à chaque fois**, Vigilance renforcée désactivée
  comprise : la carte n'offre que « Autoriser une fois » et « Refuser », et montre chaque valeur.
  Une écriture que la carte ne montrerait pas en entier (plus de 20 enregistrements ou de 20
  colonnes, un texte de plus de 2 000 caractères) est refusée avant elle. Les lectures ne demandent
  rien.
- **Mise à jour d'une ligne** (#1093). La validation conserve les valeurs initiales et proposées des
  seules cellules visées, leur type et une empreinte du périmètre. La reprise contrôle la même carte,
  les droits de lecture et d'écriture, l'organisation, le dossier, le document, les références internes
  de la table et des colonnes et les valeurs relues. Un ancien accord sans cette vérification exige
  une nouvelle proposition.
- **Ce que Grist garantit.** Pour une seule ligne, le `PUT` sur `records` avec `noadd=true`,
  `onmany=none` et `noparse=true` compare l'identifiant et toutes les valeurs initiales dans
  `require` au moment d'appliquer les nouvelles valeurs de `fields`. Grist 1.7.23 renvoie
  `recordIds: [[]]` avec deux listes vides pour les ajouts et modifications en cas de conflit.
  Pour annoncer un succès, Escouade vérifie que `recordIds` et `updateRecordIds` désignent la seule
  ligne attendue, que `addRecordIds` est vide, puis relit le périmètre et les cellules modifiées.
  Un reçu ambigu, une interruption de la relecture ou une différence impose une vérification manuelle.
  Aucun nouvel essai automatique ni écriture de secours. La mise à jour de plusieurs lignes est
  refusée car Grist peut en appliquer une partie.
- **Limites.** La comparaison porte sur les cellules visées. Elle ne détecte pas un aller-retour à
  la même valeur ni le remplacement d'une ligne sous le même identifiant et avec ces mêmes valeurs.
  Grist convertit les conditions selon le type de la colonne. Escouade n'accepte que des valeurs
  du type attendu et vérifie le schéma et les droits avant l'envoi. Ces contrôles ne sont pas
  atomiques avec l'écriture. Si le schéma ou les accès sont en cours de modification, demandez à la
  personne de reprendre la main dans Grist.
- **Le registre** d'Escouade dit qui a demandé chaque appel, par quel collègue IA, la décision et les
  identifiants touchés, jamais les valeurs. Celui de Grist ne voit que le compte de service.
- **Le réseau** : quand Grist tourne sur la même machine, le serveur d'Escouade rejoint le réseau
  Docker de Grist (`grist_grist`), où Grist est seul. Postgres, les postes des collègues IA et la
  copie vers S3 n'y sont pas. En contrepartie, le serveur d'Escouade est joignable depuis le
  conteneur de Grist : une formule sortie du bac à sable le verrait. Elle n'y trouverait que son
  port 3001, l'API, qui exige une session ou une clé : le navigateur des collègues IA, qui détient de
  vraies sessions, n'écoute 4100 que sur `127.0.0.1` dans l'image tout-en-un, écrit en dur après les
  variables du conteneur, qu'aucune ne rouvre (`tests/s6-computer-loopback.test.ts`).
- **Proxy en conteneur** : Grist et le proxy partagent un réseau à eux (`grist_proxy`,
  `docker/grist/proxy.yaml`), et Grist ne publie alors aucun port sur l'hôte. Le proxy n'entre pas
  dans `grist_grist`. Les pièges de Caddy (un `handle` qui laisse passer `/boot`, un journal qui
  garderait la clé de démarrage, un fichier modifié que le conteneur ne voit pas) sont dans
  [`docs/grist.md`](../grist.md#proxy-en-conteneur).

Ces garanties sont tenues par `server/tests/grist-config.test.ts`, `server/tests/grist.test.ts` (contre
un faux Grist) et `server/tests/grist-connection.integration.test.ts` (sur une vraie base).
`server/scripts/mutants-grist.ts` retire chaque contrôle un à un et sort en erreur si un test ne
le voit pas.

### Sauvegardes

Ces sauvegardes concernent Grist. Prévoyez séparément celles de la
[base d'Escouade](#sauvegardes-de-la-base-descouade).

- **Chaque jour, conservées 30 jours, copiées vers un S3 compatible** si `SAUVEGARDE_S3_BUCKET` est
  écrit. **Sans destination, elles restent sur le volume local, sur la même machine que Grist** : la
  perte de la machine emporte Grist et ses sauvegardes.
- **Une archive est un secret** : tous les documents, et la base d'accueil avec les clés d'API, que
  Grist garde en clair, et la clé de démarrage si elle n'a pas été retirée. Elle n'est lisible que
  par son propriétaire sur la machine.
- **Chiffrement vers S3, en option, recommandé** : avec `SAUVEGARDE_AGE_DESTINATAIRES` (des clés
  publiques age), chaque archive part vers S3 chiffrée par age, et aucune ne part en clair : la
  copie en clair est alors refusée, et le dépôt refuse ce qui n'est pas un fichier age
  (`tests/grist-sauvegarde.test.ts`, `docker/grist/essai.sh`). Le chiffrement se fait sur l'hôte,
  qui n'a que les clés publiques : **ni la machine de Grist ni la clé S3 ne permettent de relire les
  archives sur S3**. Les clés privées restent sur les postes qui restaurent (au moins deux), jamais dans un
  dépôt ni dans un `.env`. **Sans cette option, les archives partent en clair vers S3**, clés d'API
  comprises. Sur le volume local, elles restent en clair dans tous les cas, sur la même machine que
  les données. Restaurer demande la clé privée ([`docs/grist.md`](../grist.md#restaurer-une-archive-chiffrée)).
- **Sur S3**, la clé n'a besoin que de lire, lister et déposer, sans droit de supprimer. `rclone`
  ne remplace rien, mais le droit de déposer permet d'écraser un objet du même nom : le bucket doit
  donc garder les versions (versionnage, ou verrou d'objet), avec une règle de cycle de vie qui
  expire à 30 jours le préfixe et ses versions anciennes. À ces conditions, une machine compromise
  ne peut pas faire disparaître les sauvegardes avec cette clé.
- **Restauration** : l'archive est vérifiée (contenu attendu, empreintes, intégrité, version de
  Grist) avant l'arrêt de Grist, puis de nouveau avant de toucher aux données ; les données en place
  sont gardées de côté, et [`docs/grist.md`](../grist.md#revenir-en-arrière) dit comment les
  remettre.

### Clé de démarrage

Grist range au premier démarrage une clé de démarrage dans sa base, et l'écrit dans son journal à
chaque démarrage (`BOOT KEY`). Tant qu'elle existe, qui la présente devient administrateur de
l'installation **sans passer par OIDC**, même en service : par `/boot`, par l'en-tête `X-Boot-Key`
sur toute requête de l'API, ou par la page `/admin?boot-key=<clé>`, qui envoie cet en-tête (lu dans
la source de Grist 1.7.23 ; `/boot` et l'en-tête vérifiés par l'essai du 4/12/2026). Exigences :

- **Le proxy TLS retire l'en-tête `X-Boot-Key`** et **refuse `/boot`**, avec ou sans les préfixes
  `/o/…/`, `/v/…/` et `/dw/…/` que Grist retire avant de router (exemples Caddy et nginx dans
  [`docs/grist.md`](../grist.md#démarrer)). Sans cela, la clé sert depuis l'adresse publique.
- **L'administrateur retire la clé de la base** à l'installation, puis redémarre Grist : Grist
  refuse alors toute clé, par `/boot` comme par l'en-tête. Restaurer une archive faite avant ce
  retrait la ramène.
- **Jamais `GRIST_BOOT_KEY` vide** : Grist accepterait une clé vide. Une clé choisie se pose
  seulement le temps d'un dépannage, et seulement si Grist démarre : s'il ne joint pas le
  fournisseur d'identité, il ne démarre pas du tout.
- Tant que la clé n'est pas retirée, le journal de Grist et les archives se gardent comme des
  secrets.

## L'authentification

- **Seul le navigateur se connecte.** Une personne se connecte depuis son navigateur, par le
  fournisseur d'identité du déploiement : ProConnect dans le profil souverain, sinon Microsoft
  Entra, Google ou Okta selon les variables posées, ou un fournisseur SAML ou OIDC enregistré par un
  administrateur. La session est un cookie du déploiement, posé au retour du fournisseur.
- **L'application de bureau et l'application mobile ne s'y connectent plus** (#183, décision du
  5 décembre 2026, avant l'homologation). Escouade ne livre ni l'une ni l'autre, et le serveur ne
  garde plus les portes qu'elles utilisaient :
  - l'échange de code de l'application de bureau (plugin Better Auth `electron`, client
    `openbot-desktop`) n'est plus enregistré : `/api/auth/electron/*` répond 404 ;
  - `/api/auth/desktop` répond 404. Cette page anglaise, « Sign in to OpenBot », renvoyait un code de
    session vers `http://127.0.0.1:<port>/organization-auth/callback`, sur le poste de la personne ;
  - le plugin `expo`, qui ajoutait le cookie de session à une redirection vers le schéma
    `openbotmobile://`, n'est plus enregistré, et ce schéma n'est plus une origine de confiance, même
    quand `EXPO_PROJECT_ID` est posée ;
  - la page `/desktop-return` de l'app, où revenait la connexion d'une application lancée depuis la
    fenêtre du bureau, est retirée. Une connexion d'application revient toujours sur la page du
    compte, dans le navigateur ; un `?from=desktop` envoyé par un client ne change plus rien.
- La connexion depuis le navigateur ne change pas, ProConnect et Entra compris.
- Les notifications vers l'application mobile sont un autre flux, fermé par défaut (tableau
  ci-dessus, `OPENBOT_EXPO_PUSH`) : ce retrait n'y touche pas.
- Vérifié par `server/tests/auth-navigateur-seul.integration.test.ts` : aucun plugin `electron` ni
  `expo` enregistré, les routes du bureau en 404, et les connexions Entra, Google et ProConnect qui
  partent toujours vers leur fournisseur.
- **Un refus revient à la page de connexion, avec un code et rien d'autre** (#469). Au retour d'un
  fournisseur, un refus (domaine non admis, accès retiré, connexion d'organisation exigée, identité
  tenue par un autre émetteur) mène à `<adresse de l'application>/sign?error=<code>`. Cette adresse
  vient de la configuration (`onAPIError.errorURL`, tiré d'`OPENBOT_APP_URL` ou de la première
  adresse de `TRUSTED_ORIGINS`), jamais de la requête : le réglage n'ouvre aucune redirection. Une
  adresse d'erreur envoyée par le navigateur (`errorCallbackURL`) reste contrôlée par Better Auth
  contre les origines de confiance, comme avant. Better Auth saute ce contrôle quand il se croit en
  test : `server/tests/errorcallbackurl-production.test.ts` le mesure donc dans un processus lancé
  avec `NODE_ENV=production` (une adresse étrangère y est refusée en 403). La page n'écrit qu'une phrase de sa table, choisie
  par le code, jamais le texte de l'adresse ni `error_description` : un lien fabriqué vers
  `/sign?error=…` ne fait lire aucune phrase de son auteur. Vérifié par
  `server/tests/sso-config-chiffree.integration.test.ts` (ProConnect, OIDC, SAML, avec et sans SCIM)
  et `app/tests/refus-de-connexion.test.tsx`.
- **Une liste d'adresses admises réserve l'instance à un service** (#633, spec 17, question 17).
  `SIGNIN_ALLOWED_EMAILS` s'ajoute à `SIGNIN_ALLOWED_EMAIL_DOMAINS` : une adresse hors de la liste
  ne se connecte pas, même d'un domaine admis, et aucun compte n'est créé pour elle. Elle est
  vérifiée à la création d'un compte, à chaque nouvelle session d'un compte existant, à chaque
  requête qui porte un jeton Microsoft Entra (et avant chaque jeton demandé à Entra au nom de la
  personne), et à chaque requête de l'extension Recorder. Chaque refus de connexion est inscrit au
  registre (`session.refused`). Correspondance exacte, sans joker. Chaque changement demande un
  redémarrage ; vide ou absente, la variable ne pose aucune liste. Au démarrage, une ligne du
  journal dit si une liste est posée et combien d'adresses elle compte, jamais lesquelles (#645) :
  une liste retirée, qui rouvre l'instance à tout le domaine, s'y voit. Ce qu'elle ne fait pas :
  - elle ne ferme pas une session ouverte avant le retrait d'une adresse : le contrôle ne joue qu'à
    l'ouverture d'une session, comme pour les domaines. Le retrait de l'accès par un administrateur
    (**Administration → Personnes → Retirer**) supprime les sessions de la personne et met ses
    tâches programmées en pause ; chaque passage d'une tâche programmée, et la reprise d'une
    décision qu'elle avait prise, relit en base son retrait et son rôle, et ne part pas pour une
    personne retirée, même par l'annuaire (#645). Les runs de ses objectifs et de leurs
    déclencheurs, ses réveils, la reprise de ses réponses, ses tours de groupe, ses sous-agents et
    ses consultations font de même (#663). Pour les relais entre collègues IA (`message_bot`,
    #1264), le serveur vérifie l'accès avant de traiter la demande, la réponse ou l'avis
    d'échec, puis de nouveau après l'attente de la conversation. Un retrait constaté
    clôt le relais sans autre message. Une panne de lecture le reporte sans consommer
    d'essai. La procédure de l'exploitant associe les deux
    gestes ([guide de l'administrateur](administrateurs.md#réserver-linstance-à-des-adresses--signin_allowed_emails)) ;
  - elle ne vaut pas mieux que l'adresse que rend le fournisseur d'identité. C'est pourquoi le
    serveur refuse de démarrer avec la liste et un locataire Microsoft qui ne nomme aucun annuaire
    (`common`, `organizations`, `consumers`), en mode organisation
    (`OPENBOT_ORGANIZATION_AUTH_URL`), où cette instance ne la lit pas, et sans fournisseur
    d'identité.

  Vérifié par `server/tests/cloisonnement-deux-services.integration.test.ts` (l'essai à deux
  comptes de deux services de la spec), `server/tests/entra-obo.integration.test.ts`,
  `server/tests/recorder-guard.test.ts` et `server/tests/config.test.ts`.
- **Un refus garde l'autorisation en cours, sans ouvrir de redirection** (#510). Quand la page de
  connexion porte un `flow_id`, elle envoie au fournisseur une adresse de refus construite sur sa
  propre origine, `/sign?flow_id=<valeur encodée>`, jamais lue dans la requête ; un handle vide ou
  de plus de 256 caractères n'est pas envoyé. La bibliothèque contrôle cette adresse contre les
  origines de confiance, et la sonde en `NODE_ENV=production` vérifie qu'elle passe, quand une
  adresse étrangère est refusée en 403. Le `flow_id` ne sert qu'à retrouver l'autorisation côté
  serveur (`/api/plugins/arcade/verify`). Une fois le refus lu, la page retire `error` et
  `error_description` de l'adresse (`history.replaceState`), sans recharger.

## Le registre d'audit

- Chaque action permise, refusée ou échouée est inscrite, avec l'agent, le collègue IA, la règle
  appliquée et ce qui a déclenché l'action (une personne ou une routine).
- Les fichiers apparaissent avec leur chemin et leur taille, jamais leur contenu.
- Les appels à Microsoft 365 apparaissent avec la personne, l'outil et les identifiants touchés
  (message, dossier, brouillon, événement, fichier, adresses des destinataires et des invités), jamais
  le texte d'un courriel ni le contenu d'un fichier.
- Les appels à Docs apparaissent avec la personne, l'outil et les identifiants des documents (lu,
  listés, créé, parent), jamais leur titre ni leur contenu.
- **Les actions relues** (#620). Le relecteur automatique lit les arguments d'une action (le corps
  d'un courriel, son destinataire, le texte d'une page ou d'un message) et écrit une raison libre,
  qui peut les citer. Il lit avec la relecture automatique, et aussi sans elle, sous une règle
  « Agir si c'est déjà autorisé ». La ligne d'un appel d'application ne garde aucun argument : sa
  raison en était la seule copie au registre. La décision de la porte (`approval.evaluated`) ne
  garde donc que ses champs codés :
  - `behaviour`, `source`, `reasonId`, `ruleId`, `kind` et `closed` ;
  - du relecteur, `verdict`, `preApproved`, `safety` et `failedClosed`.

  La phrase du relecteur est remplacée par une phrase fixe : « Raison non gardée au registre : elle
  pourrait reprendre le contenu de l'action. ».
  - **La raison du relecteur** (`outcome.review.reason`) l'est toujours.
  - **Le motif de la décision** (`outcome.reason`) l'est quand le relecteur a décidé
    (`source: "auto_review"`), ou quand ce motif est mot pour mot sa phrase.
  - **Le motif d'une décision que le relecteur n'a pas prise** reste lisible, à l'écran comme à
    l'API et à l'export CSV. C'est une phrase fixe de la porte : une règle qui demande ou qui
    autorise, « Agir si c'est déjà autorisé », une catégorie, le réglage par défaut. L'écran du
    registre n'affiche qu'elle.

  La carte de la personne garde la raison entière. Une action que personne n'a relue garde sa
  raison, une phrase de la porte ou d'une règle. Après un contenu tiers, cette phrase peut nommer
  les sites d'une adresse de l'action, comme pour un relais (puce suivante). L'envoi d'un courriel
  ou d'un message demande à chaque fois sans relecteur, tant que l'administrateur n'ouvre pas la
  catégorie « Envoyer à d'autres personnes ». Seul un relais vers un collègue IA privé de la même
  personne garde la raison du relecteur (puce suivante). Les lignes écrites avant #620 la gardent
  en base. Le lecteur du registre la retire pour l'API, l'export CSV et l'écran, par la même
  règle, et la ligne dit ce qu'elle a perdu (`withheld`).
- **Les secrets que la carte masque** (#794, #800, #803, #818). La carte de validation remplace
  par `[private value]` une valeur qui ressemble à un mot de passe, une clé ou un jeton
  (`password=…`, `token: …`, `api_key=…`, `Bearer …`). Aucune ligne d'une action ne la garde en
  clair : ni les lignes de la porte (`approval.evaluated`, `approval.person_decided` : page,
  fichier, commande, dossier, portée), ni celles de l'ordinateur du collègue IA (`computer.*` :
  page, commande, nom de l'élément, chemin du fichier, message d'erreur, raison d'un refus), ni
  celles d'un dossier de l'ordinateur de l'agent (dossier, fichier, commande, message du bureau).
  Cela vaut pour l'écran, l'API, l'export CSV et les rejeux des règles et des consignes, qui
  nomment l'action par ces mêmes champs. Seule la ligne change : la politique, la porte et
  l'ordinateur reçoivent la valeur entière.
  - La demande de validation (`approval_requests`) garde l'action entière, qu'il faut pour la
    lancer une fois autorisée, avec deux empreintes SHA-256 calculées sur elle : celle qui vérifie
    que l'action lancée est celle que la personne a autorisée, et celle qui retrouve une action
    équivalente dans la conversation. Calculées sur le texte masqué, un accord donné pour un jeton
    servirait à l'action portant un autre jeton. Elles ne vont jamais au registre.
  - Les lignes écrites avant ces changements ne sont pas réécrites : elles gardent le secret en
    base. Depuis #818, le lecteur du registre les rend masquées, comme la raison du relecteur depuis
    #587 : à l'écran, à l'API, à l'export CSV, dans l'essai d'une règle et « Ce qui se passerait »
    (sur l'historique, et sur une ligne choisie, dont il recopie l'action dans sa propre ligne), et
    dans l'aperçu d'une liste réseau sur les pages récemment visitées. Seuls changent, sur les
    lignes d'une action, les champs que la carte montre ; une ligne d'un autre type passe telle
    quelle. Le rapport des refus qu'un composant peut afficher lit la table lui-même, et masque
    plus large (#827) : la raison de chacun des refus qu'il lit, ceux d'un composant et d'un
    collègue IA qui décline compris, que le registre rend tels quels. Le masque est idempotent :
    une ligne déjà masquée se lit telle quelle.
  - **L'aperçu d'une liste réseau** (#827). Il lit les visites masquées. Une visite dont on ne peut
    plus savoir à quel site elle appartient est sautée et pas comptée : retrouver son site
    demanderait de lire le secret. C'est le cas quand le masque a pris l'hôte d'une page, comme pour
    un identifiant écrit avant le nom du site (`https://x-access-token:…@git.example.org/`). C'est
    aussi le cas quand il est tombé dans l'identifiant, avant un `@` : il a pu y prendre ce qui
    fermait le nom du site, et ce qui suit le `@` se lirait comme le site
    (`https://token=…/;@evil.example.com/` n'appartient pas à `evil.example.com`). Depuis #794,
    une telle page est de toute façon refusée avant de s'ouvrir, et sa ligne n'a plus que l'adresse
    masquée. Une visite masquée ailleurs, dans la requête par exemple, est comptée sous son site :
    une visite comptée l'est toujours sous le sien, jamais sous un autre (revue de la PR 969).
  - **La portée** (#818). Pour un fichier, la portée d'une action est le dossier de son chemin, qui
    gardait en clair une clé dans un nom de dossier (`exports/api_key=…`). Elle est masquée au
    registre seulement : dans les lignes de la porte, et dans celle du retrait d'un accord donné
    pour la conversation. La porte, les règles, les accords et la demande gardent la portée
    entière, qui est leur clé : masquée, un accord donné pour un dossier aurait servi à un autre
    dont seule la clé diffère. L'essai d'une règle d'équipe rejoue sur la portée masquée, la seule
    que le registre garde pour une action qui n'a rien demandé : une règle qui nomme la clé
    elle-même ne s'y rejoue pas comme à la porte. Une règle tapée par une personne ou par
    l'administrateur garde au registre la portée telle qu'elle a été tapée.
  - **Les messages d'erreur** (#818). Le message de l'ordinateur quand une action échoue
    (`failure`), et la raison d'un refus (`reason`, sur l'ordinateur de l'agent le message du
    bureau), peuvent citer une adresse ou une commande. Ils sont masqués à l'écriture, et à la
    lecture pour les lignes d'avant. Le collègue IA reçoit le message entier. Seule exception, une
    phrase écrite par le produit lui-même, entière ou coupée, qui ne cite rien de l'action : elle
    reste telle quelle pour que l'écran la traduise. C'est le refus d'une action qui cache un
    secret, qui nomme en exemple `password=…` et `token: …`. Un message qui la prolonge d'autre
    chose est masqué.
  - **Ce qui n'a que la forme d'un secret** (#483). Le masque et le refus avant la carte lisent
    le même repérage, qui liste ce qu'il laisse passer et garde le masque d'avant pour tout le
    reste : un nom connu qui contient un mot de secret sans en nommer un, pris en entier et jamais
    tout en capitales (`max_tokens`, `next_page_token`, `passengers`, `$skiptoken`), une valeur
    qui ne porte qu'un nom ou du code, et le port d'une adresse. Dans le doute, l'exemption est
    retirée et le texte refusé. **Une
    valeur n'est permise que si tout le reste de sa ligne, depuis elle, est une forme permise (une
    variable comme `$API_TOKEN` ou `${DB_PASSWORD}`, un appel comme `getpass.getpass()` ou
    `os.environ.get("API_KEY")`, un membre comme `req.query.token`, `None` ou `null`, un type
    après `:`) suivie seulement d'espaces, de guillemets, de `;`, `,`, `)`, `]` ou `}`, que chaque
    chaîne de la ligne s'y ferme, et que la ligne suivante ne la continue pas par un opérateur,
    `if` ou `else`.** Tout autre signe fait retomber sur le masque d'avant : un opérateur, un
    littéral, un bloc, une concaténation, un commentaire, un `\`. Une affectation composée
    (`token ??= …`, `+=`, `||=`…) se lit comme `=`. `bearer` dans une phrase
    (`git commit -m "fix bearer handling"`) reste refusé, comme avant #483 : ce n'était pas un des
    faux positifs de l'issue, et l'exemption laissait passer des jetons coupés par `+`, `/` ou des
    points, courts, ou écrits à la ligne suivante (quatrième revue de la PR 842). Ce qui est permis n'est ni masqué au registre ni
    refusé : la carte montre le nom, pas le secret qu'il désigne. Un vrai secret masqué et refusé
    avant #483 le reste : un test différentiel le vérifie sur plus de huit cents vrais secrets
    écrits comme dans un shell, `curl`, un `.env`, du YAML, du JSON, du JavaScript, du Python, du
    Go, du Ruby, du Java, du PHP, du Lua, une adresse, un en-tête ou un texte libre, contre une
    copie figée du repérage d'avant (`server/tests/repere-secret-differentiel.test.ts`). Le
    masque se repasse jusqu'à ce que le texte ne change plus : il est idempotent par construction
    (#818), et le registre, qui remasque à la lecture, rapproche toujours une ligne de sa demande.
    Le nombre de passages est borné : un texte qui ne se stabiliserait pas, ce que seul un défaut
    du repérage peut faire, est remplacé en entier par `[private value]`.
    Restent
    ainsi des secrets `Authorization: Bearer …`, `token=…`, `api_key=…` dans une commande `curl`,
    `export X_TOKEN=…`, `password=Top.Secret`, `api_key: str | None = "sk-…"`, `${TOKEN:-…}`,
    `process.env.TOKEN || "ghp_…"`, `ENV.fetch("API_KEY") { "sk-…" }`, `"Bearer " .. "sk-…"`,
    « Use the bearer token eyJ… », `token ??= "ghp_…"` et `const pageToken = '…';` dans du code.

    Le jeton de session d'un lien S3 pré-signé (`X-Amz-Security-Token`) reste masqué, et
    l'adresse qui le porte reste refusée, comme avant #483. C'est un vrai jeton : avec la signature
    de l'adresse, le lien ouvre le fichier jusqu'à son expiration, quelques heures, et le registre,
    gardé un an, aurait gardé le jeton tout ce temps. Masqué, il rend la copie du registre inutilisable. Le registre
    garde en clair un lien pré-signé sans jeton de session, comme il l'a toujours fait.

    Limites assumées, par décision du pilote sur la PR 842. Passent ces formes : un `$` suivi de
    capitales seules (`$UPERMAN`), des lettres entre accolades (`{TopSecret}`), un appel sans
    argument écrit comme du code (`hello()`), un membre d'une racine de code qui finit par un mot
    de secret (`config.token`), et un type après `:` (`password: str`). Un mot de passe pourrait
    en principe s'écrire ainsi. Un vrai secret de forme réaliste, avec des chiffres, des capitales
    mêlées ou des signes, est pris. Une ligne de commentaire Lua (`--`) entre la valeur et un
    opérateur n'est pas passée, et l'opérateur qui la suit n'est pas lu ; une ligne suivante qui
    commence par un autre opérateur (`==`, `!=`, `-`, `,`…) ne continue pas la valeur. Une ligne
    `//` après la valeur la continue toujours (le « défini ou » de Perl), même un commentaire
    JavaScript, et un caractère invisible (catégorie Cf) en tête de ligne se lit comme une
    espace (cinquième revue de la PR 842). Les refus évités
    sont courants chez un collègue IA qui code : `Bearer $API_TOKEN`, `${DB_PASSWORD}`,
    `getpass.getpass()`.
  - **Les trous du masque** (#844). Des secrets de forme réaliste, antérieurs à #483, restaient
    lisibles au registre et sur la carte, sans refus avant elle. Règle du pilote : dans le doute,
    le texte est masqué et refusé. Le masque prend maintenant :
    - un nom lu mot par mot : `AWS_SECRET_ACCESS_KEY=…`, `DB_PASSWORD_PROD=…`, `pwd=…`, `passwd=…`,
      `DB_PASS=…`, `access_key=…`, `private_key=…`, `mdp=…`, `jeton=…`, et le champ ainsi nommé
      d'un envoi ; pas `token_type`, `password_length`, `--password-stdin` ni `PWD` du shell ;
    - d'autres séparateurs : `"password": "…"`, `os.environ["API_KEY"] = "…"`, `'api_key' => '…'`,
      `token := "…"`, `var token string = "…"`, `define('DB_PASSWORD', '…')`,
      `os.getenv("TOKEN", "…")` ;
    - toute la valeur : une phrase de passe entre guillemets, une chaîne sur plusieurs lignes, un
      bloc YAML (`password: |`), le type puis la valeur (`password: str = "…"`), une valeur de
      repli (`|| "…"`, `or "…"`, `? … : "…"`, `if … else "…"`), même à la ligne suivante, et un
      commentaire en fin de ligne ;
    - `Bearer` après un espace échappé, deux fois, après une option, ou concaténé
      (`"Bearer " + "…"`) ;
    - les en-têtes `Authorization` (`Basic …`, `Basic "…"`, `token …`, tout schéma connu) et
      `Cookie` ;
    - la valeur d'une option : `docker login --password …`, `sshpass -p …`, `mysql -p…`,
      `curl -u compte:…`, `http --auth …`, `redis-cli -a …` ;
    - le mot de passe d'une adresse : `https://compte:…@hôte`, même avec un `@` non encodé
      (`postgres://app:P@ssw0rd@db`) ;
    - un secret dans une phrase : « mon mot de passe est … », « le jeton : … », `My password is …` ;
    - un jeton d'une forme connue, partout : clé privée, GitHub, GitLab, Slack, OpenAI, Stripe,
      clé d'accès d'AWS, Google, JWT, npm, Hugging Face, SendGrid.

    Les faux positifs de #483 passent toujours, comme une valeur qui ne porte que des variables
    (`curl -u $USER:$PASS`, `Authorization: token $GITHUB_TOKEN`, `postgres://app:${DB_PASSWORD}@db`).
    Contreparties assumées : des textes sans secret sont refusés (un mot de passe d'exemple dans une
    adresse, « Le mot de passe : 12 caractères au moins », « Le prochain jeton : demain matin »,
    `AWS_ACCESS_KEY_ID=…`), et la carte montre moins (une expression enchaînée, un commentaire, et
    une chaîne jamais fermée sont masqués jusqu'au bout, comme la valeur jamais fermée d'une
    option, `curl -u(…`). Le masque reste idempotent et linéaire (200 000 caractères en moins
    de 120 ms, refus compris), et le refus d'accord avec lui. Le détail est dans `docs/approvals.md`, « Les trous du masque ».
    Vérifié par `server/tests/repere-secret-844.test.ts`, chaque exemple de l'issue masqué et
    refusé.
  - **Les formes encore lisibles après #844** (#869), masquées et refusées à leur tour :
    - une option à un seul tiret : `java -jar outil.jar -password …`, `-Password …` de
      PowerShell, `keytool -storepass …`, `jarsigner -keypass …` ;
    - une commande écrite pour Windows : `curl.exe -u admin:…`, `C:\…\curl.exe`, `mysql.exe -p…` ;
    - l'option de mot de passe d'un outil : `ldapsearch -w …`, `sqlcmd -P …`, `zip -P …`,
      `twine upload -p …` ;
    - un élément XML : `<password>…</password>`, CDATA compris, sauf une variable
      (`${env.MAVEN_PASSWORD}`) ;
    - un nom en capitales en `_KEY` : `STRIPE_KEY=…`, `AZURE_STORAGE_KEY=…`, pas `PRIMARY_KEY`,
      `PUBLIC_KEY`, ni une constante d'interface (`SKIN_STORAGE_KEY`, `QUERY_KEY`) ;
    - une phrase dont le nom a un complément : « le mot de passe de admin est … »,
      `the password for admin is …` ;
    - un repli après un commentaire sur sa ligne (`/* repli */`, puis `|| "…"`) ;
    - toute la liste de paramètres d'un en-tête `Digest` ou `OAuth` (`response="…"`) ;
    - un cookie nommé `cookie` après un `;` (`Cookie: session=$SESSION; cookie=…`) ;
    - une valeur faite d'une commande : `curl --user="$(op read x --password …)"`,
      `curl -u$(cat f; mysql -p…)`.

    Contreparties assumées : `S3_KEY=…` et `GPG_KEY=…`, « The token for each request is signed. »,
    « Le mot de passe de votre compte : 12 caractères au moins. », `-Password $SecurePassword` de
    PowerShell, `openssl enc -pass env:…` et un en-tête `Digest` dont les paramètres sont des
    variables sont refusés. Une variable de PowerShell (`-Token $env:API_TOKEN`) passe, comme
    `$API_TOKEN`. Le masque reste idempotent et linéaire (200 000 caractères en moins de
    100 ms par nouvelle règle, refus compris), et le refus d'accord avec lui. Le détail est dans
    `docs/approvals.md`, « Les formes encore lisibles après #844 ». Vérifié par
    `server/tests/repere-secret-869.test.ts`, chaque forme de l'issue masquée et refusée.
  - **Les formes encore lisibles après #869** (#891), masquées et refusées à leur tour :
    - une valeur imbriquée dans une substitution, collée à celle qu'elle porte :
      `curl -u "$(sshpass -p "$(cat pfx)…" ssh h cat u)"` ;
    - une seconde substitution collée dans le même mot : `curl -u "$(cat f)$(mysql -p…)"` ;
    - une commande en valeur d'option : `plink -pw curl -u admin:…` ;
    - un élément XML nommé par un attribut ou par l'élément qui le précède :
      `<property name="hibernate.connection.password">…</property>`,
      `<add key="DbPassword" value="…"/>`, `<key>Password</key><string>…</string>` d'une plist,
      `<name>…secret.key</name><value>…</value>` de Hadoop, même quand la balise va à la ligne entre
      ses attributs (une transformation de `Web.config`) ;
    - des substitutions imbriquées que la revue de la PR 896 a relevées, et que le masque d'avant
      #891 cachait : `R=$(curl -u "$(curl -b session=… https://…)" …)`, une commande entre accents
      graves dans une substitution, `sshpass -p "$(bash -c "redis-cli -a …")"`,
      `Authorization: Basic $(echo -n admin:… | base64)`, et du texte collé à une substitution qui
      porte un secret (`curl -b "$(mysql -p…):…"`), masqué avec elle ;
    - un élément XML écrit après une commande dont la valeur entre guillemets porte une
      substitution qui ouvre ses propres chaînes (`curl -u "$(VAULT_TOKEN="$VT" vault read …)"`) ou
      colle du texte à sa `)`, relevé par la seconde revue de la PR 896 : `main` le masquait ; et,
      lisibles sur `main`, un jeton `Bearer $(…)` dans un compte et un secret écrit à la ligne
      après une option jamais fermée (`` U=`op read x --password $PASS` ``).

    Contreparties assumées : une ressource Android ou .NET dont le nom est celui d'un secret et la
    valeur un libellé (`<string name="password">Mot de passe</string>`,
    `<string name="forgot_password">`), un jeton de remplacement d'un déploiement
    (`#{DbPassword}#`, `__DbPassword__`, `%DB_PASSWORD%`) et un réglage dont le nom porte `Token`
    (`TokenExpiryMinutes`) sont refusés. Une variable de Xcode ou de MSBuild (`$(API_KEY)`) et une
    expression de gabarit (`{{ password }}`) passent.
    Ne sont pas fermés : la valeur d'un seul mot d'un nom qui est le mot-clé d'une autre règle
    (`SEARCH_QUERY_KEY := Authorization: …`, `API_KEY=curl -u admin:…`) laisse lisible le secret
    qui la suit au registre, comme avant ; le texte reste refusé avant la carte. Le masque reste
    idempotent et linéaire (200 000 caractères en moins de 60 ms par nouvelle règle, refus
    compris). Le détail est dans `docs/approvals.md`, « Les formes encore lisibles après #869 ».
    Vérifié par `server/tests/repere-secret-891.test.ts`.
  - **Un masque qui ne retient plus la carte** (#898). Des textes écrits pour pousser une règle à
    bout rendaient le masque quadratique : 200 000 caractères retenaient la carte jusqu'à 45 s
    (`"password"` suivi d'espaces, une valeur d'option imbriquée dans un seul mot comme
    `curl -u$(-u$(…x)x)`, `eyJ-` répété, un bloc YAML suivi de lignes vides, une phrase suivie de
    ponctuation). Chaque règle lit désormais son texte en avançant, et le masque lit 300 000
    caractères au plus, ses passages compris : ces textes se masquent et se refusent en moins de
    40 ms. Ce que le masque cache ne change pas : sur 520 000 textes tirés au hasard, il rend
    exactement le texte d'avant. Seules exceptions, un texte de plus de 37 500 caractères qui ne se
    stabilise pas dans ses passages, et un texte de plus de 150 000 caractères qui porte un secret,
    sont masqués en entier sur le registre et la carte ; leur refus ne change pas. Le détail est
    dans `docs/approvals.md`,
    « Un masque linéaire sur les textes qui le rendaient quadratique ». Vérifié par
    `server/tests/repere-secret-898.test.ts`.
  - **Un secret entre guillemets échappés** (#907). Le corps JSON d'une commande s'écrit souvent
    dans une chaîne shell : `curl -d "{\"password\":\"hunter2\"}" https://a` n'était ni masqué au
    registre ni refusé avant la carte, le `\"` qui suit le nom le cachant au masque. Sont masqués et
    refusés désormais, dans un argument de n'importe quelle commande (`curl -d`, `--data-raw`,
    `--json`, `wget --post-data`, `http`, `kubectl patch -p`, `Invoke-RestMethod -Body`, un JSON
    échappé deux fois dans `bash -c` ou `ssh`) : un nom de secret entre guillemets échappés, un
    en-tête (`\"Authorization\":\"Basic …\"`, `\"Cookie\":\"…\"`, les guillemets doublés
    `""Authorization"":""…""` de PowerShell) et un attribut XML
    (`<add key=\"DbPassword\" value=\"…\"/>`). La valeur va jusqu'au même guillemet, échappé de
    même, et la clé qui la suit reste lisible. Ce masque ne lit qu'un texte que les autres, qui le
    lisent comme avant, laissent tel quel : ce qu'ils masquaient le reste, aucun refus n'est perdu,
    et le masque reste idempotent et linéaire. Une valeur d'en-tête déjà masquée
    (`Authorization:[private value]`) se passe sans être lue : répétée, elle prenait 6,7 s sur
    200 000 caractères (#924). Le détail, et ce qui reste lisible comme avant, est dans
    `docs/approvals.md`, « Un secret entre guillemets échappés ». Vérifié par
    `server/tests/repere-secret-907.test.ts`.
  - **Un mot de passe sans séparateur, une clé d'AWS nue et un numéro de carte** (#928). Ces trois
    formes restaient lisibles au registre, sur la carte et dans le texte envoyé au modèle. Sont
    masqués et refusés désormais :
    - un nom de mot de passe suivi de sa valeur après un blanc (« MDP hunter2-Secret »,
      `password 1234`, `PASSWORD 'hunter2'` en SQL), quand la valeur est entre guillemets, sans être
      faite que de mots courants (« un mot de passe « fort » » passe), ou a la forme d'un mot de
      passe : quatre chiffres ou plus, sans être une année, ou, sur six signes au moins, une lettre
      et un chiffre, ou un signe comme `@` ou `#`, hors de quelques noms courants (`Office365`,
      `SHA256`) ;
    - une clé secrète d'AWS seule : quarante signes de base64, avec capitales, minuscules et
      chiffres, et la variété d'une clé tirée au hasard ;
    - un numéro de carte de paiement : seize chiffres (quinze pour American Express), d'un bloc ou
      groupés, qui commencent comme une carte et dont la clé de Luhn est juste, suivis ou non de
      leur date d'expiration et de leur cryptogramme, qui restent lisibles. Après « password: » ou
      « mon mot de passe est », le numéro est masqué en entier, et plus seulement son premier
      groupe.

    Restent lisibles : « MDP oublié », « mot de passe incorrect », `password reset`, « le mot de
    passe M365 », « 2FA », « WPA2 », « mot de passe 2026 de la DSI », l'empreinte
    d'un commit, un chemin ou un nom de code de quarante signes, un SIRET (sa clé de Luhn est juste,
    mais il a quatorze chiffres), un IBAN, un numéro de dossier qui commence par une année et un
    nombre dont la clé de Luhn est fausse, même après le mot « carte ». Contreparties assumées : un
    numéro de dossier de seize chiffres qui commence par 4, 5 ou 6 et dont la clé tombe juste est
    refusé, comme une carte ; le collègue IA ne peut plus taper un numéro de carte dans une page de
    paiement, la personne le fait elle-même ; un nom de produit de six signes ou plus, lettres et
    chiffres, après « mot de passe » (« le mot de passe Windows2022 », `password PBKDF2`), une
    adresse électronique juste après le nom, un libellé entre guillemets (`password "Show"`) et du
    code qui colle des chaînes sur une ligne (`"Mot de passe " + etat + " !"`) sont refusés. Restent lisibles
    un mot de passe fait de mots seuls (« MDP Soleil ») ou plus court que six signes, deux numéros
    de carte qui se suivent, un numéro précédé d'un autre nombre (« n° 1 4970 … ») et une clé d'AWS
    sur deux cents environ. Ces trois masques passent après tous les autres, sur le texte qu'ils
    laissent tel quel : ce que le masque cachait le reste. Sur près de 1 400 000 textes tirés au
    hasard, qui contiennent les formes trouvées par la revue de la PR 1545, aucun secret que `main`
    masquait ne devient lisible, aucun refus n'est perdu, et le masque reste idempotent et
    linéaire (200 000 caractères en moins de 70 ms). Le détail est dans `docs/approvals.md`, « Un mot de
    passe sans séparateur, une clé secrète d'AWS nue et un numéro de carte ». Vérifié par
    `server/tests/repere-secret-928.test.ts`.
  - **Une valeur entre guillemets espacés** (#1568). Après un nom de secret et son `:` ou son `=`,
    une valeur entre guillemets français espacés, comme les écrit un traitement de texte, restait
    lisible au registre, dans le texte envoyé au modèle et sur les cartes qui montrent la cible
    masquée : « Mot de passe : « Soleil2024 » » devenait « Mot de passe : [private value] Soleil2024
    » ». De même `token: « abc123def »`, avec des espaces insécables ou fines, et
    `password: “ hunter2 ”`. La valeur est désormais masquée jusqu'au guillemet qui la ferme, sur sa
    ligne : « Mot de passe : [private value] ». Quand un autre guillemet fermant ou un autre masque
    suit sur la ligne, celui de la valeur reste (« Mot de passe : [private value] » ; token:
    [private value] ») : le masque ne se prolonge pas d'un guillemet à l'autre. Il reste aussi
    devant un signe collé à lui, un opérateur, une affectation ou un commentaire
    (`password: [private value] » ||`, « Mot de passe : [private value] »(voir la note »), ou quand
    la ligne suivante commence par un opérateur : le masque ne passe pas de ligne en ligne par le
    guillemet (un texte de 91 caractères ainsi relié était masqué en entier avant la deuxième revue
    de la PR 1640). Une limite reste : une valeur qui porte un guillemet droit, une accolade ou un
    crochet, fermant une chaîne ou un bloc ouverts avant le nom (`echo "password: « a\" »`), laisse
    ceux-ci ouverts une fois masquée. Le masque peut alors prendre aussi les lignes qui suivent : de
    ligne en ligne quand elles commencent par un opérateur (`| grep …`), et d'un coup, sans
    opérateur, quand c'est une chaîne ou un crochet que le masque d'avant lisait jusqu'à la fin du
    texte. Un texte court peut ainsi être masqué en entier. Rien n'y devient lisible. Le texte était
    déjà refusé avant la carte, et le reste : rien n'est refusé en plus, sauf un texte qui porte
    déjà `[private value]` suivi d'une valeur et d'un guillemet fermant, comme une ligne du registre
    écrite avant ce changement, qui se remasque ainsi à la lecture. Restent comme avant : le fermant
    d'une citation ouverte avant la valeur (« « Le mot de passe : abc pour le wifi » dit-il » garde
    « pour le wifi » lisible), une valeur jamais fermée, fermée à la ligne d'après, de plus de 200
    signes, ou collée à son guillemet quand d'autres, un opérateur ou un signe le suivent sur la
    ligne, et une valeur après une option (`--password « … »`). Contrepartie, dans un texte déjà
    refusé : un guillemet fermant seul après la valeur d'un nom, sans guillemet ouvrant
    (`password: abc et puis il a dit » fin`), se lit comme la fin de la valeur, et ce qui les sépare
    est masqué aussi. Ce masque passe après tous les autres : sur plus de 2 000 000 de textes tirés
    au hasard, aucun secret que `main` masquait ne devient lisible, aucun refus n'est perdu, aucun
    texte n'est masqué en entier, lignes reliées par des opérateurs comprises (la limite ci-dessus
    mise à part, que ces textes n'ont pas), et le masque reste idempotent et linéaire. Le détail est
    dans `docs/approvals.md`, « Une valeur entre guillemets espacés ». Vérifié par
    `server/tests/repere-secret-1568.test.ts`.
  - **Reste.** Le masque ne prend que ce qui a la forme d'un secret (un nom, `Bearer`, un en-tête,
    une option, une adresse, une phrase, un jeton d'une forme connue) : une suite de lettres et de
    chiffres sans rien de tout cela, comme un jeton nu dans une adresse (`/partage/3f9c…`), reste
    lisible, au registre comme sur la carte. Seules une clé secrète d'AWS et un numéro de carte se
    lisent à leur forme exacte, sans nom (#928). Une règle tapée garde sa portée, et la ligne
    d'un autre type que celles d'une action (une demande d'aide, une question tapée dans « Ce qui
    se passerait ») garde son texte tel qu'il a été écrit.

  Vérifié par `server/tests/registre-validations-secret.test.ts` et
  `server/tests/registre-validations-secret.integration.test.ts` (un clic autorisé puis refusé sur
  une page dont l'adresse porte un jeton, devant la vraie porte et le vrai registre : aucune ligne,
  ni l'export CSV, ni l'essai d'une règle ne garde le jeton), et par
  `server/tests/registre-masque-lecture.test.ts` et
  `server/tests/registre-masque-lecture.integration.test.ts` (des lignes écrites comme avant, en
  clair, rendues masquées par l'API, l'export CSV, « Ce qui se passerait » et le rapport des refus ;
  une écriture dans un dossier dont le nom porte une clé, dont les lignes gardent la portée masquée
  en base, la demande et l'accord la portée entière).
- **Le banc des consignes de la relecture automatique** (#621, #646). Il n'écrit rien au registre,
  et ne rejoue donc jamais les demandes des autres. **Sur les décisions récentes**
  (**Administration → Validations → Consignes de la relecture automatique**) rejoue le relecteur,
  avec des consignes pas encore enregistrées, sur des demandes déjà tranchées. Ce qu'il montre, et à
  qui :
  - à un administrateur seulement, et sur ses propres demandes seulement. Qui lance le banc vient de
    la session (`context.var.actor.id`), jamais du corps de la requête : un corps qui nomme une
    personne est refusé (400) ;
  - pour chacune : le collègue IA, l'action et ce qu'elle visait, sa réponse, ce que le relecteur
    aurait fait et sa raison, puis les totaux. L'écran le redit en une ligne ;
  - des demandes des autres personnes : rien. Elles ne sont ni rejouées (le relecteur ne les lit
    pas), ni comptées (ni dans les totaux, ni dans l'aperçu qui dit combien d'appels au modèle un test
    ferait), ni citées. Une consigne faite exprès, comme « demande avant tout relais dont la tâche
    parle de X », ferait sinon lire, par une décision ou par un simple total, si la demande d'une
    autre personne parle de X ;
  - sans demande à rejouer, la route répond 409 (`guidance.nothing_to_replay`) sans appeler le
    modèle, au lieu d'un résultat vide.

  Vérifié par `server/tests/banc-consigne-autrui.integration.test.ts` (l'essai à deux comptes : la
  même réponse avec la consigne faite exprès et une consigne neutre, sans ligne, total ni identifiant
  de l'autre personne) et `server/tests/reviewer-guidance.integration.test.ts`.
- **Risque qui reste : une consigne enregistrée renseigne sur les actions des autres** (#679). Le
  banc ne rejoue que les demandes de l'administrateur qui le lance ; une consigne **enregistrée**,
  elle, guide le relecteur sur chaque action à venir qu'il lit : hors lectures, celles des personnes
  qui ont activé la relecture automatique (coupée par défaut), ou de tout le monde si un
  administrateur a choisi « Imposer la relecture automatique à tous » (ligne
  `approval.settings_changed`) ; et, lectures comprises, celles que vise une règle « Agir si c'est
  déjà autorisé » (`decideAction`, `server/src/approvals/policy.ts`). La ligne `approval.evaluated`
  de chacune de ces actions garde la décision de la porte (`behaviour`, et `source`, qui vaut
  `auto_review` quand le relecteur a tranché) et, du relecteur, `verdict`, `preApproved`, `safety`
  et `failedClosed` (`outcomePourLeRegistre`, `server/src/approvals/raison-au-registre.ts`). L'API
  et l'export CSV rendent ces champs. L'écran n'en montre que la décision et son motif, mais ce
  motif est la phrase fixe « Raison non gardée au registre… » quand le relecteur a tranché (sauf, sans
  services, un relais vers un collègue IA privé de la même personne, qui garde la phrase du
  relecteur) : la
  décision affichée est alors la sienne. Sous une règle « Agir si c'est déjà autorisé », la décision
  affichée et la phrase fixe de la règle disent de même sa réponse (`preApproved`). Une consigne
  faite exprès, comme « laisse passer ce qui parle de X », dit donc encore à un administrateur,
  action par action, si celle d'une autre personne parle de X. Cette personne le remarque à peine :
  une carte de validation de moins, ou de plus. Ce qui limite ce risque :
  - il faut être administrateur, et la consigne ne joue que sur les actions à venir, jamais sur les
    demandes déjà tranchées ;
  - chaque enregistrement et chaque retrait d'une consigne écrit une ligne
    `approval.guidance_changed`, avec qui, les mots d'avant et ceux d'après (`setReviewerGuidance`,
    `server/src/approvals/store.ts`). Elle reste au registre jusqu'à sa purge
    (`AUDIT_RETENTION_DAYS`). L'écran la montre (« Consignes enregistrées », « Consignes
    retirées »). Pour les relever toutes : **Administration → Registre → Ajouter un filtre → Type →
    Paramètres des validations** (#1643), qui réunit les règles, les paramètres et les consignes des
    validations (`approval.rule_changed`, `approval.settings_changed`, `approval.guidance_changed`) ;
    dans la puce, ne garder que « Modifier les consignes de la relecture automatique ».
    **Exporter en CSV** prend le même filtre. Y repérer toute consigne qui vise un sujet plutôt
    qu'une sorte d'action.

  Masquer à l'administrateur ce que le relecteur a décidé sur les actions des autres, ou le garder
  avec cette trace : **on le garde** (#679, arbitrage du pilote du 15/12/2026, par délégation de
  Félix). Le RSSI doit pouvoir auditer les validations des autres, et la trace se relève depuis
  l'écran (plus haut). Masquer le seul champ `verdict` n'aurait pas suffi : `behaviour` avec
  `source: auto_review` et la phrase fixe du motif disent la même chose, comme, sous une règle
  « Agir si c'est déjà autorisé », `preApproved` et la décision de la règle.
- **Les relais et les questions** (`message_bot`, `@Nom` dans un groupe, `ask_person`) : le
  registre garde qui, quand, vers qui et l'accord, jamais le texte partagé avec une autre personne
  (#560). Seul compte celui qui reçoit, et dans le doute, le texte ne reste pas. Les lignes
  écrites avant #560 gardent leur texte en base, mais l'API et l'export CSV ne le rendent plus
  depuis #587 (dernière puce).
  - Sur une instance à services, aucune ligne de relais ni de question ne garde son texte, et le
    registre n'en rend aucun, quelle que soit sa date (#631, #771) : voir
    [Cloisonnement entre services](#cloisonnement-entre-services). Ce qui suit vaut sans services.
  - La décision de la porte des validations sur un relais (`approval.evaluated`) suit la même
    règle (#586). Le relecteur automatique lit la tâche et écrit une raison libre, qui peut la
    citer ; une raison de la porte peut aussi nommer le site d'une adresse de la tâche. Vers le
    collègue IA d'une autre personne, ou dans le doute, la ligne ne garde que la décision et ses
    champs codés : `behaviour`, `source`, `reasonId`, `ruleId`, `kind`, `closed`, et du relecteur
    `verdict`, `preApproved`, `safety` et `failedClosed`. Ses deux raisons (`outcome.reason`,
    `outcome.review.reason`) sont remplacées par une phrase fixe : « Raison non gardée au
    registre : elle pourrait reprendre un texte privé destiné à une autre personne. ». La carte de
    la personne qui lance le relais garde la raison entière. Le relecteur parle avec la relecture
    automatique, et aussi sans elle, sous une règle « Agir si c'est déjà autorisé ». Un relais vers
    un collègue IA privé de la même personne garde la raison, comme il garde la tâche, et sa ligne
    le dit : `ownerOnly: true` (#587). Une question (`ask_person`) et un relais par `@Nom` ne
    passent pas par la porte : aucun relecteur ne les lit. Les lignes `approval.evaluated` écrites
    avant #586 ne sont pas réécrites : elles gardent en base la raison du relecteur, que le lecteur
    du registre retire depuis #587 (dernière puce).
  - Un relais vers le collègue IA d'une autre personne écrit `agent.handoff_offered` avec le
    collègue IA qui l'envoie (`bot`, `from`), celui qui le reçoit (`to`), le run, la profondeur,
    l'accord du partage privé qu'il a pris (`approval`), s'il en a pris un, et la longueur en
    caractères du texte parti (`characters` : la tâche, les limites et l'attendu). Jamais la tâche.
    De même dans le doute : vers un collègue IA sans propriétaire (celui du déploiement ou de son
    paquet), ou public, même s'il est à la personne qui lance le tour.
  - Seul un relais entre deux collègues IA de la même personne, le second privé, garde la tâche
    (ses 500 premiers caractères), comme avant : rien n'y quitte cette personne. Un collègue IA
    privé qu'elle a publié pour son équipe compte comme le sien : le relais tourne dans sa propre
    conversation, que ses collègues ne lisent pas, et le partage privé ne le lui soumet pas.
  - Dans une conversation de groupe, la ligne d'un relais par `@Nom` garde la réponse relayée
    seulement quand le propriétaire du tour est seul dans le groupe et que le collègue IA qui la
    reçoit est le sien et privé. Sinon, d'autres l'ont lue, ou le doute demeure : sa longueur seule.
  - Une question que d'autres personnes que le propriétaire liraient, dans une conversation de
    groupe ou un canal partagé, écrit `agent.escalated`, ou `agent.escalation_failed` quand personne
    n'a été joint, avec le collègue IA, le run, qui a été joint (`reached`) ou pourquoi personne ne
    l'a été (`reason`), l'accord pris, s'il y en a un, et la longueur de la question, de son
    pourquoi et de ses décisions (`characters`, qui compte les décisions depuis #585). Ni la
    question, ni son pourquoi, ni ses décisions (`parts` : titres, questions, réponses proposées),
    ni l'erreur levée par la route, avec ou sans accord à usage unique : une règle « Agir sans
    demander », ou un canal dont les membres lisent déjà la conversation, la laisse partir sans
    carte, vers les mêmes personnes. Une question à la seule personne de la conversation garde la
    question et son pourquoi, comme avant, jamais ses décisions.
  - Le relais de groupe qui garde la réponse relayée, et la question qui garde son texte, le
    disent : `ownerOnly: true` (#587).
  - **Les lignes écrites avant #560** (#587). Le registre est en ajout seul : elles ne sont ni
    réécrites ni effacées, et gardent en base la tâche, la réponse relayée ou la question et son
    pourquoi. Une purge serait une décision de rétention, que seul le responsable du produit
    prend : elle n'est pas faite. Ces textes sont retirés à la lecture, par le lecteur du registre,
    qui sert l'API (`GET /api/admin/audit-events`), son export CSV et l'écran. La ligne dit alors
    quels champs elle a perdus (`withheld`). La règle est celle de #560 :
    - un relais par `message_bot` garde la tâche si le collègue IA qui l'a reçue (`to`) est,
      aujourd'hui, privé et à la personne de la ligne. Sinon, ou si son profil ne se lit pas, la
      tâche est retirée ;
    - un relais de groupe et une question gardent leur texte seulement avec `ownerOnly`. Qui était
      dans le groupe, ou lisait la conversation, ce jour-là ne se retrouve pas après coup. Sans la
      marque, sont retirés la réponse relayée (`task`), ou la question, son pourquoi, qui a été
      joint et l'erreur levée par la route (`question`, `why`, `reached`, `failure`). Les lignes
      écrites entre #560 et #587 n'ont pas la marque, et perdent aussi leur texte à la lecture ;
    - la décision de la porte sur un relais (`approval.evaluated` de `bot/message_bot`) garde la
      raison du relecteur seulement avec `ownerOnly`. Le destinataire ne se relit pas après coup :
      la ligne n'a que le nom que le modèle a écrit (`scope`), et l'annuaire de la personne ce
      jour-là ne se retrouve pas. Sans la marque, la décision se lit comme la porte l'écrit depuis
      #586 : ses champs codés, la phrase fixe à la place de ses raisons, sans `reasonMore`. Restent
      aussi les phrases fixes que la porte écrit sans rien lire de la tâche, comme le refus d'un
      relais que la personne avait déjà refusé. Les relais vers la même personne écrits entre #586
      et #587 n'ont pas la marque, et perdent aussi leur raison à la lecture ;
    - une ligne sans texte (`characters`, ou une décision déjà sans phrase) passe telle quelle.

    Les branchements (OTel, SIEM) avaient reçu ces lignes entières, à leur écriture : #587 n'y
    change rien.
- Une connexion refusée parce que le fournisseur a rendu le compte d'une autre personne est
  inscrite (`mcp.account_refused`), avec la personne, le connecteur et la raison, jamais l'adresse
  de l'autre compte.
- Les prises de contrôle par un agent sont inscrites (`computer.control_taken`,
  `computer.control_released`).
- Un fournisseur d'identité enregistré, mis à jour ou retiré est inscrit
  (`identity_provider.registered`, `identity_provider.updated`, `identity_provider.removed`), avec
  l'administrateur et l'identifiant du fournisseur. Une mise à jour porte les noms des champs
  qu'elle envoie (`domain`, `oidcConfig.clientSecret`…), jamais leur valeur (#357). Un champ renvoyé
  à l'identique y figure aussi : la ligne dit ce que l'administrateur a soumis, pas ce qui a changé.
  Un retrait par l'écran d'administration porte le nombre de comptes de personnes restés liés à
  l'identifiant (`linkedAccountsKept`, #459).
- Une connexion refusée parce qu'un compte d'un autre émetteur tient déjà la même identité, sous le
  même identifiant de fournisseur, est inscrite (`session.refused`), avec l'adresse, l'identifiant
  du fournisseur, les deux émetteurs, et si la personne que la connexion venait de créer a été
  retirée (`personRemoved`), jamais l'identité elle-même (#459).
- **Les refus d'approbation ne sont pas dans la vue « Refusés » (#364, tranché : c'est voulu).** Un
  refus d'approbation s'inscrit deux fois : la décision (`approval.person_decided` avec
  `decision: deny`, ou `approval.evaluated` quand une règle refuse), dite « Refusé » sur sa ligne,
  puis le refus de l'action qu'elle arrête, écrit par le code qui allait agir
  (`computer.action_refused`, ou `mcp.call_rejected` avec `refusal: person_declined` ou
  `approval`). Seul ce second refus est dans la vue : il dit ce qui n'a pas été fait, avec l'outil
  et sa cible, et la vue montrerait sinon chaque refus deux fois. La décision se lit dans la vue
  « Tout », ou par l'API (`GET /api/admin/audit-events?eventType=approval.person_decided`).
  Un passage de relais à un autre collègue IA suit la même règle (#394) : refusé à la carte, il
  écrit `agent.handoff_refused` avec `reason: person_declined`, en même temps que la décision.
  Refusé à la porte sans que la personne soit sollicitée, il écrit `agent.handoff_refused` avec
  `reason: approval`, le plus souvent dans deux cas que la ligne ne distingue pas : le même relais,
  déjà refusé par la personne dans cette conversation, est refait avant qu'elle ait reparlé ; ou il
  est refait alors que le premier attend encore sa réponse, et la personne n'a alors rien refusé.
  La décision à côté les distingue : `approval.evaluated` avec `source: person_declined` dans le
  premier cas, aucune dans le second. Deux cas plus rares l'écrivent aussi, où la personne n'a rien
  refusé : le même appel porte déjà une autre demande de validation (« The approved action has
  changed. », par exemple la carte du partage privé ouverte validations désactivées, puis le même
  appel rejoué validations activées) ; ou le collègue IA demandé est nommé par un texte vide (« The
  action identity is incomplete. »). C'est la ligne des autres refus de relais (plafond, collègue
  IA non accordé), dans la vue.
  Un passage de relais au collègue IA d'une autre personne demande aussi au propriétaire de laisser
  partir sa conversation privée : c'est le partage privé (#399). Refusé à cette carte, le relais
  écrit `agent.handoff_refused` avec `reason: private_share_denied`, en même temps que la décision.
  Refusé avant elle, parce que la carte ne montrerait pas le texte en entier (#217), il l'écrit avec
  `reason: private_share_not_shown_whole`, à côté de la décision de la porte (`approval.evaluated`).
  La ligne nomme le collègue IA demandé, jamais la tâche ni rien de la conversation. Trois cas
  n'écrivent rien : le partage qui attend la réponse du propriétaire, la même demande rejouée après
  sa réponse (sa ligne est déjà écrite), et un relais hors de toute conversation où le lui demander,
  comme à la porte des validations.
  Validations activées, ce relais demande deux accords, sur deux cartes (#409) : celui de la
  personne qui l'envoie, puis celui du propriétaire de la conversation privée. Le registre garde
  deux décisions (`approval.person_decided`), une par demande, et le relais ne part qu'à la reprise
  de la seconde (`agent.handoff_offered`). Aucun accord ne vaut pour un autre : celui du relais
  n'autorise pas le partage, et celui du partage ne fait partir que le relais de ce même appel, à
  l'empreinte que la personne a autorisée. Refusé à la carte du partage, il écrit
  `private_share_denied`, comme ci-dessus.
  Une question qu'un collègue IA pose (`ask_person`) dans une conversation de groupe, que d'autres
  personnes que le propriétaire liraient, passe par le même partage privé. Depuis #585, ce
  contrôle, et sa carte, portent sur tout le texte qui part : la question, son pourquoi et chacune
  de ses décisions (`parts` : titre, question, réponses proposées). Un secret dans une seule
  réponse proposée fait refuser la question avant la carte (`private_share_not_shown_whole`), et
  l'accord du propriétaire ne vaut que pour les décisions que sa carte montrait. Une question plus
  longue que la carte (2 000 caractères pour la question, son pourquoi et ses décisions ensemble)
  est refusée de même. Depuis #610, la description de l'outil donne cette limite au collègue IA,
  et le refus lui demande de reposer la question plus courte, en une fois, et non plus de
  l'envoyer en plusieurs messages comme une réponse de groupe : la même question reposée dans le
  même run avec d'autres décisions ne les ferait pas partir. Retenue là, la question écrit
  `agent.escalation_refused` (#409), dans la vue « Refusés », avec les mêmes motifs et dans les
  mêmes cas qu'un relais : `private_share_denied`, écrit avec la décision du propriétaire, ou
  `private_share_not_shown_whole`. La ligne nomme le collègue IA et le run, jamais la question, son
  pourquoi ni ses décisions.
  Une question posée dans un canal partagé, elle, ne passe par aucun contrôle ni aucune carte, et
  c'est voulu. Le collègue IA y travaille dans la conversation du canal elle-même, et la question
  ne va qu'aux membres du canal, qui lisent déjà cette conversation : le partage privé ne contrôle
  pas un contenu tiré d'une conversation que tous ses destinataires lisent déjà
  (`shared_conversation`). Rien n'y est donc refusé avant une carte, pas même un secret dans la
  question, son pourquoi ou ses décisions. Avant #610, ce guide et le journal de la v0.2.15 (#585)
  laissaient croire le contraire. Sa ligne au registre ne garde pas pour autant la question (voir
  plus haut).
  Un envoi par une application connectée, retenu par le partage privé,
  écrit `mcp.call_rejected` avec son motif dans `refusal`. `private_share_denied` est le seul refus
  du propriétaire, à la carte du partage. Les autres motifs disent pourquoi rien n'est parti, sans
  que personne ait refusé :
  - `private_share_not_shown_whole` : la carte n'aurait pas montré le texte en entier ;
  - `private_share_pending` : le partage attendait encore la réponse du propriétaire ;
  - `private_share_awaiting_resume` (#511) : le propriétaire l'avait déjà autorisé une fois, et
    l'envoi part à la reprise de son accord, pas de cet appel rejoué avant elle. Avant #511, ce cas
    s'écrivait `private_share_pending`, qui disait à tort que le propriétaire était attendu ;
  - `private_share_no_run` (#441) : l'envoi ne venait d'aucun run où lui demander ;
  - `private_share_withdrawn` (#441) : la demande a été retirée avant qu'il réponde ;
  - `private_share_not_carried_out` (#441) : il l'avait autorisé une fois, mais son accord n'a pas
    pu servir, par exemple parce que sa reprise a échoué (#458).

  Avant #441, les trois derniers cas s'écrivaient `private_share_denied`, et la colonne les lisait
  comme un refus du propriétaire : les lignes déjà écrites gardent ce code. La colonne « Décision »
  dit ces motifs en phrase sous « Refusé », pour une question comme pour un envoi (#409).
  Un refus du propriétaire tient au rejeu (#432). Le même appel rejoué, au même contenu (par exemple
  par le rappel d'un collègue distant), ne part pas, avant comme après la reprise de sa demande,
  validations coupées comme activées, pour un relais comme pour une question. Seule une demande que
  le propriétaire a autorisée vaut accord : refusée, ou close sans sa réponse (retirée), elle n'en
  vaut jamais. Le collègue IA lit que le partage a été refusé, et non qu'il attend encore. La ligne
  de refus reste celle écrite avec la décision : le rejeu n'en écrit pas d'autre.
  Un « Autoriser une fois » fait partir un envoi, une fois (#458). Validations coupées, la carte du
  partage ne fait rien partir elle-même : sa reprise dit au collègue IA de renvoyer, et ce renvoi,
  au même contenu, au même public et dans la même conversation, part s'il arrive dans les
  30 minutes qui suivent l'accord. Cette fenêtre de 30 minutes reste, mais elle ne sert plus
  qu'une fois : le premier envoi qui l'utilise (le renvoi, ou l'appel autorisé lui-même rejoué) est
  inscrit sur la demande, sous verrou, et aucun autre ne part sur cet accord. Elle ne s'ouvre
  qu'après la reprise : avant, l'appel autorisé rejoué attend. Elle se ferme sur un refus plus
  récent du même contenu dans la même conversation, ou sur une demande du même contenu close sans
  accord (retirée) ; à la même heure, le refus l'emporte. Un appel identique dont la carte attend
  encore sa réponse ne part pas sur l'accord d'un autre : c'est sa carte qui décide. Une reprise
  qui échoue ne laisse aucun accord utilisable. Rejoué après son départ, un envoi ne repart pas :
  dans un groupe la réponse n'est pas montrée une seconde fois, et le registre n'écrit aucune ligne
  de refus, ni `private_share_denied` ni `mcp.call_rejected`, pour un contenu parti. « Pour cette
  conversation » et « Toujours ici », réponses de cartes plus anciennes, valent toujours pour
  plusieurs envois.
  Ce que lit le collègue IA d'un envoi rejoué dont l'accord a servi (#471) : « peut-être parti ».
  L'accord est inscrit au nom d'un appel avant que cet appel envoie, pour qu'aucun autre ne parte
  dessus ; si le bureau des relais, la route d'une question ou l'application tombe ensuite, rien
  n'est parti, et le contrôle ne peut pas le savoir. Le collègue IA ne lit donc ni « déjà parti »
  ni « non envoyé », et rien ne repart sur cet accord : c'est à la personne de vérifier. Il ne lit
  « déjà parti » que lorsque la reprise de l'accord a fait partir le relais elle-même et l'a rendu
  dans sa réponse (validations activées). Par une application connectée, cette réponse n'est pas
  marquée comme un refus dans la conversation. Depuis #511, le fil ne la dessine plus comme un
  résultat d'outil ordinaire : l'étape est « non exécutée », et la personne lit dans sa langue que
  rien n'est parti cette fois-ci, et pourquoi. Depuis #524, la porte des collègues IA distants
  (`/api/agent-tools/call`) la rend aussi sans `isError`, comme la porte du serveur : un harnais
  qui fait de ce drapeau un échec, comme celui du Claude Agent SDK, l'enveloppait
  (`{"error": true, "content": …}`), et le fil montrait une étape finie comme les autres, avec
  cette enveloppe et la phrase anglaise. Une conversation déjà enregistrée garde son enveloppe, et
  son étape se lit encore ainsi. Dans le tour d'une personne, un envoi qu'elle a déjà
  autorisé, rejoué avant la reprise, ne lui fait plus dire qu'il attend sa permission.
  Un relais ou une question qui tombe juste après avoir pris l'accord ne se perd plus sans trace
  (#511). Si le bureau des relais lève une erreur, le relais écrit `agent.handoff_failed`, motif
  `private_share_send_failed`, avec l'identifiant de l'accord, sans la tâche ni l'erreur levée, qui
  peut porter le contenu ; une question dont la route lève une erreur écrivait déjà
  `agent.escalation_failed`. Dans les deux cas, le propriétaire reçoit un avis dans la conversation,
  et dans Slack ou Teams si elle y est liée : l'envoi n'est peut-être pas parti, son accord ne
  servira plus, et rien ne repart de lui-même. Un refus que la route rend sans lever d'erreur (la
  même question déjà posée et close) n'est pas un envoi perdu : pas d'avis. Dans une conversation
  de groupe, une réponse retenue dont l'accord a déjà servi alors que sa ligne attendait encore
  (sa reprise est tombée avant de la montrer) ne montre plus aux membres le texte du collègue IA :
  ils lisent, en français, qu'elle n'a pas été montrée et qu'ils peuvent la redemander si elle
  n'apparaît pas ailleurs dans la conversation.
  Depuis #524, la ligne `agent.escalation_failed` d'une question tombée après avoir pris l'accord
  ne garde, elle aussi, que le motif `private_share_send_failed` et l'identifiant de l'accord : ni
  la question, ni son pourquoi, ni l'erreur levée. Sur une instance sans services, une question
  que seul le propriétaire lit, dont la route tombe, les garde, comme avant ; depuis #560, une
  question que d'autres liraient ne les garde plus, accord pris ou non (voir plus haut). Un
  relais que le bureau refuse (`ok: false`, par exemple parce que le tour a déjà sollicité autant
  de collègues IA que permis) après avoir pris l'accord est traité comme une panne du bureau :
  la même ligne `agent.handoff_failed`, en plus de la ligne de refus que le
  bureau écrit avec son motif, et le même avis au propriétaire. L'accord n'est pas rendu, car un
  refus `duplicate` dit qu'un relais identique existe déjà. Le collègue IA ne lit plus que le
  propriétaire est averti quand l'avis n'a pas pu partir (la conversation du run n'est plus là, ou
  son écriture a échoué) : il lit qu'il doit le lui dire lui-même. Un avis écrit dans la
  conversation compte comme parti, même si Slack ou Teams échoue ensuite. Dans une conversation de
  groupe, une réponse que le propriétaire a refusé de partager se lit, pour les membres, en
  français : le propriétaire du collègue IA a refusé de la partager avec le groupe. Avant, ils
  lisaient la phrase anglaise écrite pour lui (« You declined sharing this with them »). Une
  réponse close sans accord (retirée, ou dont l'accord n'a pas pu servir) se lit de même : l'accord
  manquait. Seule la réponse refusée parce que la carte ne l'aurait pas montrée en entier garde sa
  phrase : elle dit au collègue IA de l'envoyer en plusieurs messages, et il la relit au tour
  suivant. Une réponse relayée dans le groupe dont l'accord a déjà servi se lit comme une réponse
  retenue : elle n'a pas été montrée.
  Ce que la personne voit de plus : une carte pour un second envoi identique dans les 30 minutes,
  qui partait avant sur le même accord ; validations activées, une carte du partage pour un relais
  identique répété, qui partait avant sur l'accord du premier ; dans une conversation de groupe,
  une carte pour chaque réponse identique ; et un envoi autorisé, rejoué avant sa reprise, qui
  attend sa reprise au lieu de partir. Quand l'accord de la fenêtre a déjà servi à un autre appel
  du même contenu (par exemple l'appel d'origine, rejoué, l'a pris avant le renvoi que demandait la
  reprise), la carte du second envoi le dit sous sa raison, dans Escouade : ce contenu a peut-être
  déjà été envoyé aux mêmes destinataires, et l'autoriser le fera partir, peut-être une seconde fois
  (#471). Depuis #511, cet avertissement se décide à chaque lecture de la carte, et pas seulement à
  son ouverture : il vaut dès qu'un accord du même contenu, dans la même conversation, a servi à un
  envoi, pris par un appel ou repris en faisant partir le relais lui-même (validations activées,
  #409). Une carte ouverte avant qu'un envoi identique parte, par exemple quand deux appels
  identiques attendent ensemble, avertit donc dès qu'il est parti. Cet avertissement n'a plus la
  limite des 30 minutes de la fenêtre : il vaut pour tout envoi identique déjà parti dans la même
  conversation, quel que soit son âge, car un contenu parti ne cesse pas de l'être. Depuis #524, il
  vaut aussi quel que soit le nombre de demandes que la personne a reçues depuis : avant, il ne
  lisait que ses 100 dernières demandes, et un envoi parti en sortait dès que ses collègues IA en
  ouvraient 100 autres. Le serveur cherche les « Autoriser une fois » du même contenu, dans la
  même conversation, par un index à part (`approval_requests_allow_once_idx`, migration 0097), et
  en lit les 20 plus récents qui ont été repris. Pour qu'un envoi parti échappe à l'avertissement,
  il faudrait, après lui, plus de 20 accords du même contenu qui n'ont rien fait partir (leur
  reprise a échoué, ou aucun envoi ne les a pris). La carte de Slack ou de Teams ne
  montre pas la raison, d'où deux cas. Une demande qui avertit dès son ouverture n'arrive jamais
  en carte dans la messagerie : la messagerie envoie à la place un message qui renvoie vers
  Escouade, et aucune carte de la messagerie ne peut donc l'autoriser ni la refuser. Une carte déjà
  arrivée dans la messagerie, qui avertit ensuite, ne s'y autorise plus : à l'autorisation, la
  messagerie répond que rien n'a été décidé et renvoie vers Escouade ; cette carte-là peut encore
  la refuser.
- **Le motif d'un refus de relais (#399).** La colonne « Décision » le dit en phrase sous
  « Refusé », dans la langue de l'interface. La ligne `agent.handoff_refused` le garde en code dans
  `reason`, que l'export et l'API rendent tel quel. Les motifs :
  - `person_declined` : la personne a refusé le relais à la carte de validation ;
  - `approval` : refusé à la porte des validations sans redemander, le plus souvent dans les deux
    premiers cas ci-dessus, plus rarement dans les deux autres ;
  - `private_share_denied` : le propriétaire a refusé de partager sa conversation privée avec le
    collègue IA d'une autre personne ;
  - `private_share_not_shown_whole` : refusé avant la carte du partage privé, qui n'aurait pas
    montré en entier ce qui serait parti ;
  - `depth_cap` : le relais irait plus loin que la profondeur permise (`BOT_HANDOFF_MAX_DEPTH`) ;
  - `fanout_cap` : le tour a déjà sollicité autant de collègues IA que permis
    (`BOT_HANDOFF_MAX_PER_RUN`), au bureau des relais comme dans une conversation de groupe. Avant
    #409, une conversation de groupe l'écrivait `fan_out_cap` : ses lignes gardent ce nom, que la
    colonne lit aussi. Un filtre sur ce motif, dans l'export ou l'API, demande donc les deux ;
  - `not_granted` : l'administrateur n'a pas accordé ce collègue IA à celui qui passe le relais ;
  - `no_such_bot` : aucun collègue IA de ce nom que la personne puisse joindre, qu'il n'existe pas
    ou qu'elle ne le voie pas (la même réponse, pour ne pas laisser deviner les collègues IA
    existants) ;
  - `ambiguous_bot` : plusieurs collègues IA portent ce nom, et aucun n'a été choisi ;
  - `self` : le collègue IA s'est désigné lui-même ;
  - `paused` : le collègue IA demandé est en pause ;
  - `duplicate` : exactement la même demande existe déjà ;
  - `no_task` : le relais ne disait pas ce qui était demandé ;
  - `no_thread` : le tour n'était dans aucune conversation où la réponse aurait pu arriver ;
  - `no_actor` : la personne pour qui le relais était fait n'a pas pu être confirmée.

  Un code que la colonne ne connaît pas, écrit par une version plus récente, est montré tel quel
  (« Motif : … »).
- **Les anciennes actions sur un dossier de l'ordinateur de la personne (#364).** Avant d'être
  celles d'un ordinateur, elles s'inscrivaient `configuration.changed` (`change:
  host_access_tool_call`), avec leur issue dans `outcome`. Elles sont dans la vue « Actions sur
  ordinateur » ; celles que leur ligne dit « Refusé » aussi dans « Refusés », et celles qu'elle dit
  « Non abouti » (`failed`, `stopped`) dans « Sans suite ». Le serveur les choisit par le même
  critère que la page (`AUDIT_EVENT_VARIANTS`, `shared/audit-filters.ts`).
- Chaque connexion par ProConnect est inscrite (`session.signed_in`) avec l'adresse de l'agent, le
  SIRET de sa structure (`siret`) et son fournisseur d'identité (`idp_id`), tels que ProConnect les
  rend ; jamais l'id_token. Se déconnecter ferme aussi la session ProConnect (guide de
  l'administrateur, « Brancher ProConnect »).
- **La phrase d'un échec d'outil s'écrit au registre, coupée entre deux caractères** (#381, point
  3). La ligne `mcp.call_failed` garde au plus 400 caractères de la phrase qu'un connecteur ou un
  serveur MCP rend en échouant (`failure`). La coupe se faisait en unités UTF-16 : un emoji à
  cheval sur la 400e laissait une demi-paire, que Postgres refuse dans une colonne `jsonb`. La
  ligne ne s'écrivait pas, une autre disait à sa place la plainte de la base, et le modèle lisait
  que l'outil n'avait pas pu être appelé ; quand l'appel levait, l'erreur de la base remplaçait
  celle du fournisseur, et aucune ligne ne restait (mesuré sur la base de test). La phrase est
  désormais rendue bien formée (une demi-paire isolée devient U+FFFD), puis coupée avant un
  caractère qu'elle casserait (vérifié contre Postgres par
  `server/tests/plugin-store.integration.test.ts`). Depuis #472, l'échec qu'un tiers rapporte suit
  la règle du détail d'une erreur (le point suivant), comme, depuis #460, une erreur qu'un outil lève
  (le point d'après). Dans cette ligne, la coupe à 400 caractères ne vaut plus que pour une phrase
  d'Escouade : l'échec que rapporte un de ses connecteurs, un refus, une faute de ce déploiement.
- **Ce que le registre garde de l'échec qu'un outil rapporte** (#472). Un outil peut aussi rendre
  son échec sans lever (`isError`). La ligne `mcp.call_failed` en gardait le texte borné à 400
  caractères et bien formé, mais sur plusieurs lignes, son Markdown lu, et avec l'adresse qu'il
  portait. Le registre le traite désormais selon le transport (`reportedFailureForTheTrail`,
  `server/src/plugins/plugin-store/model.ts`) :
  - **le texte d'un tiers** (un serveur MCP distant, Composio, Arcade) suit la règle d'une erreur
    levée, au point suivant : une ligne, 300 caractères, échappé, et l'adresse remplacée par
    `(address removed)` avec tout ce qui la suit, la cause gardée. Le modèle, lui, lit la réponse
    du tiers comme avant, dans l'enveloppe des contenus extérieurs ;
  - **le texte d'un connecteur d'Escouade** (Google Drive, Microsoft 365, Docs, Fichiers, Grist,
    SearXNG, la messagerie, les collections Albert, les routines) garde la coupe à 400 caractères,
    sans repasser par la règle. Ceux qui recopient la phrase de leur fournisseur l'y passent à la
    source, avant le modèle (Microsoft 365 et Grist depuis #472, voir plus haut) : la ligne la
    garde telle que le modèle la lit, échappée une seule fois, jusqu'à 400 caractères. Depuis #519,
    les routines y passent aussi le message d'une erreur inattendue, et Google Drive n'y recopie
    plus le nom d'un fichier qui porte une adresse (voir plus haut) ;
  - **un échec rapporté qui n'a rien à lire** s'écrit `the tool reported an error`, quel que soit
    le transport : un texte vide, comme avant #472, mais aussi un texte fait seulement de blancs,
    de fins de ligne ou de caractères qu'Unicode dit ignorables, qui ne s'affichent pas (U+200B, le
    trait d'union conditionnel, les liants U+200C et U+200D…). Depuis #519 (point 6), aussi un
    texte fait seulement de ceux-là, du motif braille vide (U+2800) et de caractères de contrôle
    (catégorie Cc d'Unicode : U+0000 à U+001F, U+007F à U+009F) : ils ne s'affichent pas non plus,
    sans être des blancs ni des ignorables. Dans le texte d'un tiers, la règle a déjà changé une
    fin de ligne en espace, et tout autre caractère de contrôle que la tabulation en U+FFFD, qui se
    voit : un texte fait de U+FFFD reste. Dans celui d'un connecteur d'Escouade, un caractère de
    contrôle reste tel quel quand le texte a quelque chose à lire. La ligne n'est donc jamais vide,
    ni faite seulement de ces caractères.

  La vérification d'une connexion Composio qui n'aboutit pas (`unreachable` de
  `mcp.connection_verified`) garde la phrase de Composio par la même règle que le texte d'un tiers
  (`thirdPartySentenceForTheTrail`). Depuis #519 (point 4), la personne la lit par la même règle,
  dans le refus que l'écran lui montre à la connexion par une clé et à un Re-check
  (`connectBrokeredWithFields`, `recheckBrokeredConnection`) : une ligne, 300 caractères,
  l'adresse remplacée par `(address removed)` avec tout ce qui la suit, la cause gardée, mais sans
  l'échappement Markdown, que l'écran ne lit pas (`thirdPartySentenceForAPerson`). Avant, elle la
  lisait entière, adresse comprise. Ce que cela coûte, là comme pour l'échec que rapporte un
  tiers : une phrase de plus de 300 caractères est coupée à 300 (le registre la coupait à 400, et
  la personne la lisait entière), y compris celle qu'Escouade écrit à la place d'une réponse de
  Composio qui ne se lit pas. **Les lignes écrites avant #472 ne changent pas** : elles
  gardent leur texte, adresse comprise, jusqu'à leur purge
  (`AUDIT_RETENTION_DAYS`). Un export fait avant cette version les contient aussi.
- **Ce que le registre garde d'une erreur qu'un outil lève** (#460, point 1). Quand l'appel lève
  (un serveur MCP distant, un courtier, le runtime, un jeton que le fournisseur refuse), la ligne
  `mcp.call_failed` écrivait son message brut : borné à 400 caractères, mais sur plusieurs lignes,
  son Markdown lu, et avec l'adresse qu'il portait. Depuis #412, le modèle en lisait la version
  propre, et le registre restait le seul endroit où cette adresse survivait (une adresse présignée,
  avec sa signature). Le message y suit désormais la règle du détail d'une erreur
  (`failureForTheTrail`, `server/src/plugins/plugin-store/model.ts`, par `messageDuReseau`) :
  - mis sur une ligne, sans caractère invisible, coupé à 300 caractères sans casser un caractère,
    puis son Markdown échappé (`[x](y)` s'écrit `\[x\](y)`) ;
  - sans adresse, lue comme dans le détail d'une erreur de Docs (deux barres suivies d'un hôte,
    schéma, `www.`, même coupés par un invisible ou une fin de ligne ; depuis #476, les deux barres
    ou le schéma encodés en pourcentages, et un nom d'hôte ou une adresse IPv4 sans schéma suivis
    d'un chemin ; depuis #514, un nom sans point avec son port et son chemin, une adresse IPv6, un
    compte et son secret devant un hôte et son port, une requête seule, une suite encodée ; depuis
    #558, une requête séparée de son hôte par un caractère de contrôle). Le registre garde la
    cause :
    ce qui précède l'adresse reste, et l'adresse est remplacée par `(address removed)`, avec tout ce
    qui la suit. Une signature passée à la ligne après son adresse part donc avec elle.
    `Unable to connect to https://hôte/f?sig=…` s'écrit `Unable to connect to (address removed)`.
    Le modèle, lui, ne lit rien d'un message qui porte une adresse (règle de la PR 377) ;
  - un message vide s'écrit `the tool raised an error with no message`.

  Ne changent pas : un refus d'Escouade garde sa phrase entière (la marque d'une application à
  connecter, que lit la colonne « Non connecté », en fait partie), et une faute de ce déploiement
  (`isDeploymentFault`) aussi, sans sa requête : le modèle n'en lit qu'une phrase fixe, et c'est ici
  que l'exploitant la retrouve. **Les lignes écrites avant #460 ne changent pas** : le registre est
  en ajout seul, et elles gardent le message brut, adresse comprise, jusqu'à leur purge par la
  durée de conservation (`AUDIT_RETENTION_DAYS`). Un export fait avant cette version les contient
  aussi.
- La base refuse toute modification d'une ligne du registre, et toute suppression, sauf celle des
  lignes plus anciennes que la durée de conservation que déclare la purge (`AUDIT_RETENTION_DAYS` ;
  non posée, conservation illimitée).
- **Contre le compte de l'application, une fois le registre protégé** (#549). Tant qu'il ne l'est
  pas, cette garantie ne tient pas contre le compte de base de données de l'application (celui de
  `DATABASE_URL`) : il possède la table, et peut retirer ou désactiver son déclencheur, ou déclarer
  une autre durée de conservation. Le serveur le dit au démarrage (ligne `registre-non-protege` du
  journal, niveau avertissement, avec la raison) et **Administration → Registre**, section
  « Intégrité du registre », le montre. La protection est un geste de l'exploitant :
  [Protéger le registre](#protéger-le-registre). Une instance qui ne le fait pas fonctionne comme
  avant.
- **Un changement s'écrit avec sa trace, ou pas du tout** (#549, décision du 10 décembre 2026).
  La ligne du registre s'écrit dans la même transaction que le changement, en dernier. Si le
  registre la refuse (base en panne, registre plein, déclencheur qui refuse), la transaction est
  défaite et le changement n'a pas lieu. Sont concernés :
  - un collègue IA : le créer, le modifier, le copier, le masquer ou l'afficher, l'épingler ou le
    désépingler (depuis **Collègues IA** comme depuis la barre de gauche), lui donner un jeton de
    rappel, le reprendre après une pause, choisir ses notifications, le réinitialiser (depuis le
    septième lot de #909, la réinitialisation supprime les conversations de la personne avec lui
    dans la transaction de sa ligne, `bot.reset`, qui ne compte plus que ce qui est supprimé :
    refusée, elles restent ; avant, elles étaient supprimées après la ligne. Une conversation que
    la personne ne peut plus modifier, un ancien groupe en lecture seule, reste sans faire échouer
    la réinitialisation) ;
  - supprimer une conversation ;
  - une routine : la créer, la modifier, la réactiver, la lancer maintenant ;
  - un suivi qu'un collègue IA planifie (`bot.follow_up_scheduled`) ;
  - le passage du travail d'un collègue IA à un autre (`agent.handoff_offered`), par l'outil de
    relais comme dans un groupe : refusé, il n'est pas mis en file (décision de Yacine du
    10 décembre 2026). Par l'outil, le collègue IA lit dans sa réponse que rien n'est parti. Dans
    un groupe, une ligne de la conversation dit que l'autre collègue IA n'a pas reçu le message :
    les membres la lisent, et le collègue IA qui a parlé la relit à son tour suivant ;
  - relier un compte GitHub ou Slack (`identity.linked`), ou une messagerie Slack, Teams ou SMS
    (`delivery.linked`). Depuis le septième lot de #909, le code de liaison de Slack ou Teams se
    dépense dans la transaction du lien : refusé, le lien n'est pas fait, le code reste valable,
    et Slack ou Teams répond qu'il marche encore. Avant, il était dépensé juste avant le lien, et
    perdu.
    La vérification par SMS se dépense de même dans la transaction du lien, mais Twilio a déjà
    approuvé son code et ne le reprend pas : refusée, la personne recommence la vérification ;
  - un évènement extérieur (webhook, courriel, Slack) qui lance le travail d'un collègue IA
    (`responsibility.triggered`) ;
  - l'accès rendu par l'annuaire (SCIM, `person.reprovisioned`) ;
  - confirmer qu'un outil d'une application ajoutée par adresse ne fait que lire
    (`configuration.changed`, `mcp_tool_read_confirmed`, #887) : l'outil s'appelle ensuite sans
    carte de validation, et la confirmation n'existe pas sans sa ligne. La ligne porte l'empreinte
    de l'outil relu. La confirmation fige ce que le serveur annonce, pas ce qu'il fait : confirmer,
    c'est faire confiance à qui exploite le serveur ;
  - les réglages d'administration (#909) : ouvrir une permission, ou retirer l'interrupteur d'un
    rôle ou de l'organisation (le niveau du dessous décide alors, et peut l'ouvrir)
    (`capability.changed`, avec les accords de connexion qu'un changement suspend,
    `password.grant_suspended`) ; un lot de permissions décrit en une phrase, dès que l'un de ses
    interrupteurs peut ouvrir : il est alors enregistré entier ou pas du tout, fermetures comprises
    (la règle « l'arrêt d'abord, le reste en strict » ne s'y applique pas, car à moitié enregistré,
    « non pour tous, oui pour ces groupes » retirerait la permission à tout le monde) ; un réglage
    (`enterprise.setting_changed`), quel que soit son sens, car couper l'enregistrement des actions
    ou une liste autorisée relâche la sécurité, sauf rendre l'authentification unique obligatoire
    (plus bas) ; une politique réseau posée ou retirée (`network_policy.changed`,
    `network_policy.removed`), qu'elle resserre ou desserre la sortie : les distinguer demanderait
    de comparer les règles, et une comparaison qui se tromperait laisserait passer un élargissement
    sans trace ;
  - une personne (#909) : la nommer administratrice ou lui retirer ce rôle (`person.role_changed`),
    lui rendre l'accès (`person.access_restored`). La ligne s'écrit après le rôle posé ou le retrait
    levé, dans la même transaction. Retirer le rôle d'administrateur n'est pas un geste d'arrêt :
    les permissions se règlent par rôle, et une permission fermée au seul rôle administrateur
    s'ouvre à la personne qui redevient membre ;
  - connecter un Recorder (#909, `recorder.connected`), par l'extension, le navigateur d'une
    personne ou celui d'un collègue IA, avec la connexion qu'il remplace quand la même copie se
    connecte de nouveau (`recorder.revoked`, raison `replaced`) : la connexion et ses lignes
    s'écrivent dans la même transaction. Refusée, la connexion n'est pas faite, l'ancienne tient,
    et le code de connexion reste valable : l'extension dit qu'OpenBot n'a pas pu connecter ce
    navigateur ;
  - poser une clé d'accès dans **Administration → Identifiants** (#909, `credential.created`), ou
    la remplacer, par la même page ou par sa rotation (`credential.rotated`), comme l'accès d'une
    personne à sa messagerie ou à son agenda que l'exploitant pose par un script : la clé et sa
    ligne s'écrivent dans la même transaction. Refusée, la clé n'est pas posée, et une clé qu'elle
    devait remplacer reste la seule vivante. Avant, la clé restait posée, et la page répondait une
    erreur ;
  - enregistrer ses consignes permanentes, ou les effacer (#909, `configuration.changed`) :
    effacer n'arrête aucun accès, c'est un changement comme un autre. Refusées, les consignes
    restent comme avant ;
  - les composants d'interface (#909, sixième lot) : accorder un composant à un collègue IA
    (`component.granted`), lui donner une fonction de données (`component.function_granted`), le
    publier (`component.published`), enregistrer le brouillon de sa description
    (`component.draft_saved`), depuis **Administration → Composants d'interface** comme depuis le
    **Banc d'essai**, dont le code et la ligne de gouvernance s'écrivent maintenant dans une même
    transaction ; et ce que le serveur fait seul quand une page annonce les composants de la
    version : l'arrivée d'un composant, publié pour tous les collègues IA (`component.published`),
    la description qui suit la version (`component.description_updated`), les fonctions que
    l'édition personnelle donne (`component.function_granted`). Refusé, le composant reste comme
    avant : retenu, sans la fonction, non publié, son brouillon inchangé. Le Banc d'essai le dit ;
    la page d'un composant ne le dit pas encore, et garde l'état d'avant. Avant, le changement
    restait fait, et la route répondait une erreur ;
  - les mots de passe des sites (#909, septième lot) : demander une connexion
    (`computer.sign_in_requested`, par le collègue IA, ou par un accord qui tape l'identifiant sans
    demander), enregistrer un identifiant (`password.saved`), donner un accord de connexion
    (`password.grant_added`). Refusée, la demande n'existe pas, et la réservation de l'accord est
    rendue : rien n'est tapé. Après une connexion faite, un identifiant ou un accord refusé n'est
    pas enregistré, et la réponse dit les deux : la personne est connectée, l'identifiant (ou
    l'accord) ne l'est pas, faute de trace ; le formulaire, qui passe à « Connecté », ne l'affiche
    pas encore. Avant, le changement restait fait sans sa ligne ;
  - installer une fiche du catalogue, ou la mettre à jour (#909, septième lot, `bot.created`,
    `bot.updated`) : ses collègues IA et leurs lignes s'écrivaient déjà dans la même transaction ;
    refusée, la route répond maintenant `503` au lieu de `500`, et rien n'est installé ni changé.
    Une fiche qui pose des règles d'équipe, ou une mise à jour qui en ajoute, en retire ou en
    change (`approval.rule_changed`, écrit par le magasin des validations) aussi, depuis le
    neuvième lot : refusée, rien n'est fait et la route répond `503` ; avant, rien n'était fait non
    plus, mais elle répondait `500` ;
  - la prise en main de l'ordinateur d'un collègue IA (#909, huitième et neuvième lots, arbitrages
    du pilote du 16 décembre 2026) : prendre la main (`computer.control_taken`, neuvième lot), qui
    ouvre à la personne le navigateur du collègue IA (la saisie, avec ses sessions connectées,
    l'enregistrement, l'effacement), rendre la main au collègue IA (`computer.control_released`),
    qui reprend alors, et taper dans sa page le secret qu'il a demandé
    (`computer.secret_supplied`, dont la ligne ne dit que la longueur). Leur état vit sur
    l'ordinateur, hors de la base, et aucun ne se défait après coup : la ligne s'écrit donc
    d'abord, sur une transaction tenue pendant l'appel à l'ordinateur et validée seulement s'il a
    réussi. Refusée, l'ordinateur n'est pas appelé : la personne ne prend pas la main, et le
    collègue IA reste arrêté sur la demande d'aide qui précède toute prise, jusqu'à ce qu'elle
    l'annule ou que la demande expire, dix minutes après ; ou la personne garde la main et le
    collègue IA attend ; ou rien n'est tapé. C'est le défaut fermé voulu par #549 : un registre en
    panne empêche d'ouvrir le navigateur du collègue IA à une personne, jamais d'arrêter le
    collègue IA. La
    ligne de la prise porte la raison de la demande, lue sur l'ordinateur juste avant ; s'il ne la
    rend pas, la prise se fait et sa ligne s'écrit sans raison. Un appel que l'ordinateur refuse
    défait la ligne. Restent deux fenêtres, où le geste est fait sans ligne et la route répond une
    erreur : l'ordinateur l'a fait, puis la validation échoue ; ou l'ordinateur l'a fait, mais sa
    réponse n'arrive pas (le délai dépassé, la connexion coupée), et la ligne est défaite avec
    l'appel. Pour une prise, la personne tient alors la main sans ligne, et l'écran le montre
    quand il relit l'état de l'ordinateur. Rendre la main attend la fin d'un enregistrement,
    et prendre la main celle des actions en cours du collègue IA, avant de répondre, ce qui rend la
    seconde moins rare. Avant ces lots, ni l'une ni l'autre ne laissait de ligne non plus ; et
    registre en panne, la main était prise ou rendue, ou le secret tapé, puis la route répondait
    `500`. L'écran de l'ordinateur ne dit pas la raison d'un refus de prendre ou de rendre la main :
    il affiche « Impossible de changer la main. Vérifiez la connexion et réessayez. » ;
  - les validations (#909, dixième lot) : relâcher ses propres réglages (couper la vigilance
    renforcée ou la relecture automatique, laisser passer davantage de commandes de son
    ordinateur), rouvrir un réglage de l'équipe (une catégorie d'action, la relecture automatique
    qui n'est plus imposée, le plafond des commandes relevé), rendre ou couper les règles
    personnelles des membres (rendues, leurs autorisations reprennent effet ; coupées, leurs règles
    « Demander », « Vous laisser la main » et « Agir si c'est déjà autorisé » ne retiennent plus
    rien), poser une règle, personnelle ou d'équipe, quelle qu'elle soit, la modifier, révoquer une
    règle d'équipe, ou une des siennes (onzième lot), qui demande, laisse la main ou n'autorise que
    ce qui est demandé : elle retenait une action (`approval.settings_changed`,
    `approval.rule_changed`). Un enregistrement qui ouvre et ferme à la fois se fait entier ou pas
    du tout, comme un lot de permissions. Refusé, rien ne change : la vigilance reste active, la
    règle n'est ni posée ni changée. Avant, le changement était fait puis la route répondait `500`,
    et l'interrupteur de la vigilance, écrit à part juste avant les autres réglages, restait coupé ;
    révoquer une de ses règles n'écrivait aucune ligne. Les règles d'équipe enregistrées depuis une
    phrase et les consignes de la relecture automatique (`approval.guidance_changed`) s'écrivaient
    déjà dans leur transaction : refusées, elles répondent maintenant `503` au lieu de `500` ;
  - la réponse d'une personne à une demande de validation (#909, onzième lot) : autoriser, une fois,
    pour la conversation ou toujours, et « Je l'ai fait moi-même » (`approval.person_decided`).
    Refusée par le registre, rien n'est décidé : aucun accord ni aucune règle n'est gardé, l'action
    ne part pas, et la carte reste ouverte et le dit. Depuis Slack ou Teams, dont la carte ne peut
    plus servir, la réponse dit que la demande attend toujours et renvoie vers Escouade. Avant, rien
    n'était fait non plus, mais la route répondait `500`. Une carte Grist qu'un changement de mode a
    rendue invérifiable n'est remplacée qu'avec la ligne de son retrait (`approval.withdrawn`) :
    refusée, l'ancienne attend toujours, la nouvelle n'est pas ouverte, et le collègue IA reçoit une
    erreur d'outil. « Non » est un geste d'arrêt, voir plus bas.

  Une route refusée répond `503` avec le code `audit.write_failed` ; la personne lit « Ce
  changement n'a pas été fait : le registre d'audit n'a pas pu l'inscrire. » Un outil répond au
  collègue IA que rien n'a été fait. Un webhook reçoit `503`, et un courriel (SNS) une erreur :
  l'un et l'autre peuvent renvoyer le même évènement, reconnu à son identifiant, sans doublon. Un
  évènement Slack refusé, lui, est perdu : il arrive par OpenTag, qui a déjà répondu à Slack, et
  rien ne le renvoie ; le journal le dit. Un lien GitHub refusé révoque le jeton qu'il venait de
  ranger. Le journal du serveur porte `changement-refuse-sans-trace`, avec le type de la ligne et
  la raison, sans la requête ni ses valeurs.
- **Un geste d'arrêt se fait même quand le registre est en panne** (#549). Mettre en pause un
  collègue IA, arrêter une remise, annuler un suivi, supprimer un collègue IA ou retirer son jeton
  de rappel, supprimer ou désactiver une routine, rendre privé un collègue IA public (les autres
  personnes perdent le droit de l'utiliser), retirer un lien de messagerie, déconnecter ou révoquer
  un accès, retirer une application ou une personne (y compris par l'annuaire), retirer la
  confirmation qu'un outil ne fait que lire, ou la voir défaite parce que le
  serveur a changé l'outil (#887), fermer une permission (« non », ou retirer l'accord d'un groupe,
  qui ne fait qu'élargir, #909 ; seule ou dans un lot qui ne fait que fermer), rendre
  l'authentification unique obligatoire (`enterprise.setting_changed`), avec la fin des sessions
  ouvertes autrement (`auth.sessions_revoked`), retirer une personne (`person.access_revoked`,
  #909), avec ses comptes reliés (`identity.link_retired`), retirer un fournisseur d'identité,
  depuis l'écran comme par Better Auth (`identity_provider.removed` : l'obligation
  d'authentification unique ne dépend pas du nombre de fournisseurs, le retrait ne fait que fermer
  une voie d'entrée), délier son propre compte relié (`identity.unlinked`), finir la connexion d'un
  Recorder (`recorder.revoked`, #909) : le déconnecter depuis les réglages ou depuis le Recorder, la
  fin de la connexion de la personne à OpenBot (elle se déconnecte, ses sessions finissent, elle est
  retirée, l'authentification unique devient obligatoire pour elle), une connexion arrivée au bout
  de sa durée, l'arrêt d'un enregistrement dans le navigateur d'un collègue IA, effacer son
  navigateur ou celui d'un collègue IA (`computer.browser_cleared`, #909), arrêter un ordinateur ou
  le remettre à zéro, depuis le collègue IA comme depuis la liste des ordinateurs
  (`computer.stopped`, `computer.reset`, #909) : le geste est fait et dit fait. Un navigateur effacé finit la
  connexion de son Recorder, dont le jeton était dans le profil effacé ; une remise à zéro et un
  navigateur de collègue IA effacé effacent les captures de ses pages. Avant le quatrième lot de
  #909, un registre en panne faisait répondre une erreur pour ces gestes déjà faits, laissait la
  connexion du navigateur effacé, et laissait lisibles les captures des pages connectées d'un
  ordinateur remis à zéro. Registre en panne, un navigateur effacé qui était ouvert ne s'ouvre pas
  de nouveau : connecter son Recorder est un changement. Chacun de ces gestes sur l'ordinateur
  compte ses lignes manquées dans sa réponse (`notRecorded`), et l'écran d'un navigateur effacé le
  dit à la personne. Le code des dossiers de l'ordinateur d'une personne, qu'Escouade ne sert plus
  depuis #181 (ses routes ne sont pas montées, voir plus haut), suit la même règle jusqu'à son
  retrait avec le bureau : y retirer un dossier ou arrêter l'accès aux dossiers sont des gestes
  d'arrêt, et y donner un dossier un changement, retiré aussitôt si le registre refuse sa ligne.
  Sur les composants d'interface (#909, sixième lot), retirer un composant à un collègue IA
  (`component.revoked`), lui retirer une fonction de données (`component.function_revoked`), le
  dépublier ou supprimer un composant du Banc d'essai (`component.unpublished`) se font même
  registre en panne, et la réponse compte la ligne manquée (`notRecorded`) ; la page ne l'affiche
  pas encore. Avant, ils répondaient une erreur une fois faits.
  Supprimer un collègue IA installé par une fiche du catalogue révoque aussi, dans la même
  transaction, les règles d'équipe que la fiche avait posées pour lui (`approval.rule_changed`).
  Depuis le neuvième lot de #909, registre en panne, la suppression et la révocation se font, et
  la ligne des règles manquée part au journal (`approval-audit-write-failed`). Avant, le refus de
  cette ligne défaisait la suppression, qui répondait `500`.
  Sur les validations (#909, dixième lot), un réglage qui ne fait que fermer (activer la vigilance
  ou la relecture automatique, faire demander davantage de commandes de l'ordinateur, fermer une
  catégorie, imposer la relecture automatique), resserrer une règle sans rien changer d'autre
  (« Autoriser » vers « Demander », par exemple), révoquer une règle d'équipe, ou une des siennes
  (onzième lot), qui autorise et retirer un accord donné pour une conversation se font même registre
  en panne. La réponse compte la ligne manquée (`notRecorded`), que l'écran n'affiche pas encore, et
  elle part au journal (`approval-audit-write-failed`). Une règle modifiée
  qui change aussi ce qu'elle vise est un changement : comparer deux motifs pourrait se tromper, et
  laisser passer un élargissement sans trace. Les demandes en attente qu'un changement retire (la
  vigilance relâchée, une règle qui autorise) le restent quand le registre refuse leur ligne
  (`approval.withdrawn`), qui ne part qu'au journal. Avant, ces gestes répondaient `500` une fois
  faits.
  Refuser une demande (`approval.person_decided`, #909, onzième lot) se fait aussi même registre en
  panne : « Non » n'exécute rien, et il retient la suite, car le collègue IA qui retente la même
  action dans la conversation est arrêté par ce refus tant que la personne n'y a pas réécrit. Défait,
  il laissait la demande en attente, et la vigilance relâchée ensuite, ou une règle qui autorise,
  laissait le collègue IA refaire l'action refusée sans la redemander. La réponse compte ses lignes
  manquées (`notRecorded`, deux au plus : la décision, et l'action refusée), que l'écran n'affiche
  pas encore. Une demande qu'un collègue IA consulté ouvre, retirée dès son ouverture, l'arrête même
  quand le registre refuse cette ligne (`approval.withdrawn`), qui ne part alors qu'au journal ;
  registre tout à fait en panne, la porte échoue avant, à la ligne de sa propre décision
  (`approval.evaluated`) : aucune demande n'est ouverte, et l'action ne part pas.
  Sur les mots de passe des sites (#909, septième lot), retirer un accord de connexion
  (`password.grant_removed`), supprimer un identifiant avec ses accords (`password.deleted`) et
  annuler une demande de connexion (`computer.sign_in_cancelled` : le tour qui attendait reprend)
  se font même registre en panne ; la réponse compte les lignes manquées (`notRecorded`), que
  l'écran n'affiche pas encore, et chacune part au journal (`password-audit-write-failed`).
  Suspendre un accord dont le collègue IA a changé (`password.grant_suspended`) se fait aussi quand
  le registre refuse cette ligne, qui ne part qu'au journal ; registre tout à fait en panne, la
  demande de connexion qui provoque la suspension n'est pas ouverte (`503`, plus haut). Avant,
  registre en panne, retirer un accord ou supprimer un identifiant répondait une erreur une fois
  fait, et une demande annulée laissait le tour du collègue IA attendre.
  Avant le troisième lot de #909, un registre en panne laissait les Recorders
  enregistrer, et faisait échouer la fin des sessions, le retrait d'une personne et
  l'authentification unique rendue obligatoire ; seule la base qui refuse de finir les connexions
  les arrête encore, avec `recorder.sign_out_failed`. Les lignes manquées d'un retrait de personne,
  ses Recorders compris, sont comptées dans `notRecorded`. Un geste d'arrêt est fait aussi quand il
  arrive au milieu d'une modification : un collègue IA qui désactive une routine en la
  modifiant (`update_routine`), ou une personne qui rend privé un collègue IA en changeant son
  titre. Le geste d'arrêt se fait d'abord, au mieux ; le reste de la modification suit en strict, et
  un refus du registre ne défait que ce reste. La réponse dit les deux : la personne lit « Le
  collègue IA est maintenant privé. Le reste du changement n'a pas été fait » (code
  `audit.private_rest_refused`), et l'écran le montre privé ; le collègue IA lit que la routine est
  désactivée et que le reste ne l'est pas. Sa ligne s'écrit après lui, au mieux ; une ligne manquée
  part au journal du serveur (`bot-audit-write-failed`, `follow-up-audit-write-failed`,
  `routine-audit-write-failed`, `delivery-audit-write-failed`, `credential-revoke-not-recorded`,
  `enterprise-audit-failed`, `admin-audit-write-failed`, `identity-audit-write-failed`,
  `recorder-audit-write-failed`, `computer-audit-write-failed`, `credential-audit-write-failed`,
  `component-audit-write-failed`, `approval-audit-write-failed`,
  `read-confirmation-withdrawal-not-recorded`,
  `read-confirmation-undone-not-recorded`, entre autres), sans la requête ni aucune de ses
  valeurs : toutes les lignes d'échec d'écriture au
  registre, et au journal des actions, ne gardent que la plainte de la base, et aucune ne reçoit
  l'erreur brute. Un test le vérifie. Depuis #984, il lit aussi toutes les lignes de
  l'administration, de l'authentification, de l'identité et des personnes, qu'elles suivent une
  écriture au registre ou non : le retrait par l'annuaire et l'arrêt des ordinateurs de la personne
  retirée (`offboard-retire-failed`, `offboard-computers-failed`), la lecture des réglages, la porte
  des permissions, la date d'une connexion recopiaient la requête d'un échec de la base et ses
  valeurs. Un registre en panne n'empêche jamais d'arrêter un collègue IA. Les refus, qui ne
  changent rien, gardent aussi leur ligne au mieux, comme les évènements que le serveur constate
  seul (un flux bloqué, une politique chargée, le travail d'une remise en cours) : un refus reste un
  refus quand le registre est en panne. Une rotation de clé que le coffre refuse (une clé inconnue,
  déjà révoquée, ou d'un autre genre, `credential.rotation_refused`) répond son refus, 404 ou 409,
  et plus 500 (#909). Une rotation que le registre refuse, elle, n'est pas inscrite comme refusée
  par le coffre : rien n'a changé, et la route répond `503`. Un composant refusé à un collègue IA
  (`component.refused`, `component.function_refused`) reste refusé, dans une conversation comme
  dans un tour sans navigateur (une routine) ; avant, registre en panne, la page recevait une
  erreur, et le collègue IA d'un tour sans navigateur une erreur d'outil (#909). Ce que le site fait
  d'une connexion est un constat (#909, septième lot) : une connexion faite
  (`computer.sign_in_completed`), un code de vérification demandé
  (`computer.sign_in_code_requested`) ou un identifiant que le site ne prend pas
  (`computer.sign_in_failed`) gardent leur ligne au mieux. Registre en panne, la connexion reste
  faite et le tour reprend, et le refus du site reste un refus (`409`) ; avant, la personne recevait
  une erreur.
  Sur la prise en main de l'ordinateur d'un collègue IA (#909, huitième lot), demander de l'aide
  (`computer.help_requested`, par le collègue IA ou par la personne qui veut prendre la main),
  annuler cette demande (`computer.help_cancelled`) et demander un secret
  (`computer.secret_requested`) sont des constats : ils n'ouvrent rien. Une demande arrête déjà le
  collègue IA, et l'annuler la ferme, comme le fait son expiration dix minutes plus tard, sans
  ligne. Dans la conversation ouverte, il reprend ; sans navigateur, son travail s'arrête là, avec la
  raison (#1868). Registre en panne, ils se font, leur ligne au mieux
  (`computer-audit-write-failed`), non comptée ; avant, la route répondait `500`, et le collègue IA
  d'un tour sans navigateur lisait une erreur d'outil, pour une demande bel et bien posée.
  « Prendre la main pour terminer » une connexion à un site est une demande d'aide : registre en
  panne, la demande de connexion passe quand même à la personne.
- **L'emploi d'un composant** (#909, sixième lot, choix du pilotage). Une ligne qui dit l'emploi
  d'un composant dans une conversation n'est ni un changement ni un geste d'arrêt. Ses refus sont
  des refus (plus haut). La lecture de données qu'un composant fait pour un collègue IA
  (`component.function_called`) ne rend pas ses données sans sa ligne, comme le résultat de l'outil
  d'une application (`mcp.call_succeeded`) : registre en panne, la carte dit que les données ne
  sont pas affichées, et la route répond `503` avec le code `audit.read_not_recorded`, au lieu de
  `500`. Ce refus du registre ne s'inscrit pas comme une lecture échouée. Une lecture qui a échoué
  (`component.function_failed`) ne rend rien : elle répond toujours `502`, sa ligne au mieux.
  Depuis le septième lot de #909, sa ligne ne garde que la classe de l'erreur (`errorClass`) et,
  pour une requête, son code SQLSTATE (`sqlState`), jamais son texte : la plainte de la base peut
  citer une valeur de la requête. Les lignes écrites avant gardent ce texte jusqu'à leur purge par
  la durée de conservation.
- **Les exceptions : la connexion reste au mieux** (#549, décision de Yacine du 10 décembre
  2026). La connexion (`session.signed_in`) et l'accès de secours (`session.break_glass`) se font
  même quand le registre est en panne : un registre en panne ne doit enfermer personne dehors, ni
  l'administrateur qui vient le réparer. La ligne manquée part au journal
  (`sign-in-audit-write-failed`), sans la requête ni aucune valeur, pas même l'adresse de la
  personne.
- **Ce qui n'est pas encore dans la transaction** (#549, questions ouvertes de la PR). L'arrivée
  d'une personne par l'annuaire (`person.provisioned`, écrite par Better Auth hors de toute
  transaction d'Escouade) reste au mieux, avec une ligne au journal
  (`scim-provision-audit-write-failed`). D'autres changements écrivent encore leur ligne juste après
  avoir été validés (#909), dont l'enregistrement et la mise à jour d'un fournisseur d'identité (que
  Better Auth valide lui-même) et l'accès d'un collègue IA à une application : un registre en panne
  y répond par une erreur, mais le changement est fait. Le rôle d'administrateur posé par la
  configuration attend une décision. Ce qui reste est tenu à jour sur #909.
- **Export CSV d'une période entière**, depuis **Administration → Registre**, avec les filtres de la
  liste (#549). Le fichier n'a plus de plafond : il part en flux, page après page, et le serveur n'en
  tient jamais plus d'une page ou deux en mémoire ; le navigateur l'écrit sur le disque au fil de
  l'eau. L'export écrit deux lignes au registre :
  - `audit.export_started` avant le premier octet, avec les filtres. Si elle ne peut pas être
    écrite, rien ne part (erreur 500) ;
  - `audit.exported` à la fin, avec `rows` (les lignes d'événements, sans l'en-tête), `bytes`,
    `sha256` (l'empreinte du fichier entier) et `complete: true`. Un export interrompu (la page
    fermée, la base qui répond une erreur) s'inscrit `complete: false`, sans empreinte, avec ce que
    le serveur avait envoyé jusque-là, qui peut dépasser ce que le navigateur a reçu. Si cette
    ligne ne peut pas être écrite, le fichier finit en erreur, et le journal du serveur porte
    `audit-export-non-inscrit` avec l'empreinte.

  Pour vérifier un fichier reçu, comparer son empreinte à celle de la ligne `audit.exported` de cet
  export (même administrateur, même heure, mêmes filtres) :

  ```sh
  sha256sum audit-events-2026-12-10.csv     # Linux
  shasum -a 256 audit-events-2026-12-10.csv # macOS
  ```

  ```powershell
  Get-FileHash audit-events-2026-12-10.csv -Algorithm SHA256   # Windows, en majuscules
  ```

  Le nombre de lignes se compare aussi : `rows` + 1 pour l'en-tête, si aucun champ ne contient de
  retour à la ligne (un champ entre guillemets peut en porter). L'empreinte dit que le fichier n'a
  pas changé depuis l'export. Elle ne dit pas que le registre était complet : c'est la protection
  qui le garantit.
- L'API rend aussi la liste en JSON (`GET /api/admin/audit-events`), page par page.

### Protéger le registre

Après cette procédure, le compte de l'application ajoute des lignes au registre et les lit, rien
d'autre. Sous ce compte, `UPDATE`, `DELETE` (même d'une ligne ancienne), `TRUNCATE`,
`ALTER TABLE … DISABLE TRIGGER`, `DROP TRIGGER`, `DROP TABLE`, la réécriture de la fonction des
déclencheurs et `SET session_replication_role` sont refusés. Un test d'intégration le vérifie sous
un vrai compte (`server/tests/registre-protege.integration.test.ts`).

- **Le registre change de propriétaire.** La table `audit_events`, ses deux fonctions et la table
  `registre_conservation` passent à un rôle sans connexion, `escouade_registre`. Si le compte de
  l'application possédait le schéma `public` ou la base (leur propriétaire pourrait supprimer la
  table entière), ils passent aussi à ce rôle. Le compte de l'application garde le droit de créer
  ses tables dans `public` : les mises à jour d'Escouade continuent sous ce compte, sauf
  [une migration refusée faute de droits](#une-migration-refusée-faute-de-droits).
- **La purge garde la plus longue des deux durées.** Elle passe par une seule fonction
  (`escouade_purger_registre`, migration 0108), qui appartient au rôle propriétaire. Elle garde la
  plus longue entre `AUDIT_RETENTION_DAYS` et la durée écrite à la protection. Vide, cette durée
  est illimitée : la purge ne supprime rien. Le compte de l'application ne peut ni changer cette
  durée, ni supprimer une ligne autrement. Pour la changer, relancer `proteger.sql`. Les migrations
  et le serveur se connectent sous le même compte (`DATABASE_URL`) dans la composition, l'image et
  les guides. Un déploiement qui les sépare donne au compte du serveur, avant la protection,
  `GRANT EXECUTE ON FUNCTION public.escouade_purger_registre(integer, integer) TO <compte du serveur>` :
  sinon la purge échoue, et le journal du serveur le dit.
- **Ce que la protection ne change pas.** Un superutilisateur de PostgreSQL passe outre : la
  protection vise le compte de l'application (une application compromise, une injection SQL),
  pas l'exploitant de la base. Elle ne protège pas non plus une sauvegarde.
- **Avant de commencer.** Escouade à jour (la migration 0108 appliquée), une sauvegarde de la base,
  et la durée de conservation décidée. Le compte de l'application ne doit être ni superutilisateur,
  ni `CREATEROLE` : sinon, il lui faut d'abord un compte ordinaire (`compte-application.sql`).
- **Les deux scripts.** `server/sql/registre/compte-application.sql` donne à un compte ordinaire
  tout ce que possède l'ancien compte de l'application dans la base. `server/sql/registre/proteger.sql`
  protège le registre. Chacun s'ouvre sur ses réglages (`SET LOCAL escouade.…`), à écrire avant de
  le lancer, et tourne dans une transaction : au moindre refus, rien n'a changé. Les deux peuvent
  être relancés.
- **Ce que `proteger.sql` refuse.** Il verrouille d'abord la table, puis refuse ce que le compte de
  l'application a pu poser quand il la possédait. Chaque refus dit quoi retirer ; le lire, le
  retirer, puis relancer. Il refuse :
  - ce qui s'exécuterait avec les droits du rôle propriétaire, pendant la purge, un `ANALYZE` ou un
    `VACUUM` : un déclencheur qu'il ne connaît pas (de contrainte compris), une règle, une politique
    de lignes ou la sécurité des lignes activée, un index sur expression ou partiel, une statistique
    étendue (`CREATE STATISTICS`) ;
  - ce par quoi le compte pourrait encore supprimer des lignes ou une colonne : une clé étrangère de
    ou vers `audit_events`, une table héritée ou parente, une séquence liée à une colonne, une
    colonne d'un type ou d'une collation hors du système, et plus largement tout ce dont dépendent
    la table, ses index, ses contraintes et ses valeurs par défaut hors du système (une fonction
    appelée par une valeur par défaut, une colonne générée ou une contrainte, par exemple). Un
    `DROP … CASCADE` de cet objet emporterait la colonne ;
  - une table dont la définition n'est plus celle d'Escouade, même changée avec les seules fonctions
    du système. Le script compare :
    - les colonnes : nom, type, collation, `NOT NULL`, texte exact de la valeur par défaut,
      stockage (`SET STORAGE`), aucune en plus ni en moins ;
    - les contraintes : la clé primaire sur `id` et les `NOT NULL`, rien d'autre ;
    - les index : la liste exacte des six index d'Escouade, au texte de `pg_get_indexdef`. Tout
      autre index est refusé, même un `BRIN` ou un index ordinaire sur une colonne courte, pour que
      la règle reste simple.

    Il refuse aussi une identité de réplique changée, tout réglage de stockage
    (`ALTER TABLE … SET (…)`), sur la table ou sur sa table TOAST, et toute publication qui contient
    la table (`FOR TABLE`, `FOR TABLES IN SCHEMA public` ou `FOR ALL TABLES`). Une valeur par défaut
    de `created_at` dans le passé ferait naître chaque ligne sous le plancher. Un `CHECK` ou un
    index unique refuserait une famille de lignes, et leur trace avec. Un index B-tree qui porte
    `payload` refuserait toute ligne de plus de 2,7 Ko environ, et `payload` en `STORAGE PLAIN`
    toute ligne de plus de 8 Ko. Une publication restée au compte pourrait recevoir une liste de
    colonnes sans `id` et publier les suppressions : la purge échouerait. Un index, un réglage ou
    une publication voulus par l'exploitant se posent après la protection, sous un autre compte que
    celui de l'application, et se retirent avant de relancer le script ;
  - une table non journalisée (`UNLOGGED`) : PostgreSQL la vide après un arrêt brutal, et elle
    manque aux répliques et aux sauvegardes physiques. Le script ne la rend pas journalisée
    lui-même, parce que `ALTER TABLE public.audit_events SET LOGGED` réécrit la table entière sous
    verrou et bloquerait l'application tout ce temps : à lancer à un moment calme, avant de relancer
    le script ;
  - un déclencheur d'événement (`CREATE EVENT TRIGGER`) sur une fonction du compte de l'application :
    il exécuterait son code sous le compte qui lance une commande de définition, ce script compris.
    Seul un superutilisateur pose un déclencheur d'événement ; ceux dont la fonction appartient à un
    autre rôle sont à relire par l'exploitant (`SELECT evtname, evtfoid::regprocedure FROM
    pg_event_trigger`).

  Les deux scripts ne cherchent les fonctions et les opérateurs que dans le système
  (`search_path = pg_catalog, pg_temp`) : une fonction du compte dans `public` ne s'exécute pas sous
  le compte qui les lance. Les droits sur une colonne (`GRANT UPDATE (payload)`), donnés avant, sont
  retirés avec ceux sur la table. Restent, parce qu'ils n'exécutent rien et ne refusent aucune
  ligne : les commentaires, les statistiques d'une colonne (`SET STATISTICS`, `n_distinct`), sa
  compression (`SET COMPRESSION`), l'index choisi par `CLUSTER`. La définition attendue est celle
  des migrations jusqu'à 0108 : une migration qui change la table met le script à jour (un test
  l'exige). Les textes comparés (`format_type`, `pg_get_expr`, `pg_get_indexdef`) sont vérifiés
  par les tests sous PostgreSQL 17 et 18. Sous PostgreSQL 16, celui de l'image tout-en-un, aucun
  test ne les vérifie encore : un refus d'une colonne ou d'un index que personne n'a changé est à
  signaler. L'application continue alors sous `openbot`, registre non protégé.

**Base gérée** (hébergeur, base externe). Sous le compte d'administration que donne l'hébergeur,
dans la base d'Escouade, avec `psql` :

1. Si l'application se connecte sous un compte ordinaire (ni superutilisateur, ni `CREATEROLE`) :

   ```sql
   CREATE ROLE escouade_registre NOLOGIN;
   GRANT escouade_registre TO CURRENT_USER;
   GRANT <compte de l'application> TO CURRENT_USER;
   ```

   Puis, `escouade.compte_application` écrit dans `proteger.sql` (et
   `escouade.conservation_jours`) :

   ```sh
   psql "<adresse du compte d'administration>" -v ON_ERROR_STOP=1 -f server/sql/registre/proteger.sql
   ```

2. Si l'application se connecte sous le compte d'administration lui-même (le cas le plus courant
   chez un hébergeur, ce compte a `CREATEROLE`) : lui créer un compte ordinaire, puis protéger.

   ```sql
   CREATE ROLE escouade_app LOGIN;
   \password escouade_app
   GRANT escouade_app TO CURRENT_USER;
   CREATE ROLE escouade_registre NOLOGIN;
   GRANT escouade_registre TO CURRENT_USER;
   ```

   `\password` demande le mot de passe sans l'écho, et ne le laisse ni dans l'historique de `psql`
   ni dans le journal de la base.

   ```sh
   # escouade.ancien_compte : le compte d'administration ; escouade.compte_application : escouade_app.
   psql "<adresse du compte d'administration>" -v ON_ERROR_STOP=1 -f server/sql/registre/compte-application.sql
   psql "<adresse du compte d'administration>" -v ON_ERROR_STOP=1 -f server/sql/registre/proteger.sql
   ```

   Puis `DATABASE_URL` avec `escouade_app` et son mot de passe, et redémarrer Escouade.

Le compte d'administration reste membre des deux rôles : c'est le compte de l'exploitant, pas celui
de l'application. Le guide de l'hébergeur dit comment le retirer, s'il le faut.

**Composition Docker** (`docker-compose.yml`). L'application s'y connecte sous `openbot`, le
superutilisateur créé avec la base :

```sh
docker compose exec postgres psql -U openbot -d openbot -c "CREATE ROLE escouade_app LOGIN" -c "CREATE ROLE escouade_registre NOLOGIN"
# Le mot de passe se tape à l'invite : il ne reste ni dans l'historique du shell, ni dans `ps`.
docker compose exec postgres psql -U openbot -d openbot -c "\password escouade_app"
# Les réglages d'exemple conviennent (escouade_app, openbot, escouade_registre) ; écrire la durée
# dans proteger.sql.
docker compose exec -T postgres psql -U openbot -d openbot -v ON_ERROR_STOP=1 < server/sql/registre/compte-application.sql
docker compose exec -T postgres psql -U openbot -d openbot -v ON_ERROR_STOP=1 < server/sql/registre/proteger.sql
```

Puis, dans le `.env` à côté de `docker-compose.yml`,
`DATABASE_CONTAINER_URL=postgres://escouade_app:<mot de passe>@postgres:5432/openbot` (lu par
`migrate`, `server` et `worker`), et `docker compose up -d`. Limite connue : la mise à jour locale
(`scripts/update.ts`) refuse ensuite sa sauvegarde intégrée, qui ne sait sauvegarder que sous le
compte de `POSTGRES_USER` ; faire la sauvegarde soi-même avant une mise à jour.

**Image tout-en-un** (`EMBEDDED_POSTGRES=on`). Un script livré dans l'image fait les deux étapes, et
garde le mot de passe du nouveau compte à côté de celui du superutilisateur, lisible par root seul :

```sh
docker exec -u root <conteneur> /etc/s6-overlay/scripts/registre-proteger.sh <jours|illimitee>
docker restart <conteneur>
```

Au redémarrage, l'application se connecte sous `escouade_app`. Relancer le script avec une autre
durée la change.

Le script lance `compte-application.sql` puis `proteger.sql`, chacun dans sa transaction, et n'écrit
le mot de passe de `escouade_app` qu'après les deux. Si le premier échoue, rien n'a changé. Si le
second échoue (un refus de `proteger.sql`, par exemple), les tables, fonctions et types sont déjà à
`escouade_app`, mais l'application reste sous `openbot`, le superutilisateur, qui passe outre : elle
marche comme avant, et le registre n'est pas protégé. Lire le refus, corriger, puis relancer le
script, qui reprend là où il s'était arrêté.

**Vérifier soi-même.** L'écran et le journal du démarrage disent ce que lit le serveur, sous le
compte de l'application : une application compromise pourrait mentir. Pour le vérifier sans elle,
se connecter avec `psql` sous le compte de l'application, et lancer :

```sql
BEGIN;
UPDATE audit_events SET payload = '{}' WHERE false;               -- permission denied
ROLLBACK;
BEGIN;
ALTER TABLE audit_events DISABLE TRIGGER audit_events_append_only; -- must be owner
ROLLBACK;
BEGIN;
DROP TRIGGER audit_events_append_only ON audit_events;              -- must be owner
ROLLBACK;
SELECT pg_get_userbyid(relowner), relpersistence FROM pg_class WHERE oid = 'public.audit_events'::regclass;  -- escouade_registre, p
SELECT jours FROM registre_conservation;                            -- la durée écrite
```

Chacune des trois premières doit être refusée.

### Une migration refusée faute de droits

Sous un compte ordinaire, PostgreSQL refuse une migration qui touche à ce que ce compte ne possède
pas : le registre protégé, ou une extension à créer ou à retirer. C'est voulu. La migration s'arrête
alors sur ce message (#1830) :

```
La connexion marche, mais PostgreSQL refuse au compte de DATABASE_URL, faute de droits (42501), la migration <nom>. Rien n'a été appliqué : la base est restée comme avant ce lancement. Que faire : docs/guide/rssi.md, « Une migration refusée faute de droits ».
```

Ne cherchez ni du côté du réseau, ni du certificat. Toutes les migrations d'un lancement tiennent
dans une seule transaction : celles qui passaient sont annulées avec celle qui est refusée. Le
message ne cite ni compte ni objet de la base ; le journal de PostgreSQL dit lequel est refusé.

1. **Arrêter Escouade** (le serveur et le worker) et sauvegarder la base. Lire la migration nommée,
   dans `server/drizzle/`. Si le registre est protégé, noter sa durée de conservation :
   `SELECT jours FROM registre_conservation;` (vide : illimitée).
2. **Lancer les migrations sous le compte d'administration**, pour cette fois.

   Composition Docker, sous le superutilisateur `openbot` :

   ```sh
   docker compose run --rm -e DATABASE_URL=postgres://openbot:openbot@postgres:5432/openbot migrate
   ```

   Base gérée, avec l'adresse du compte d'administration, tapée sans écho (`bash` ou `zsh`). Si elle
   porte `sslrootcert`, monter aussi ce fichier dans le conteneur (`-v`,
   [déploiement](../deployment.md#contenu-de-limage)). S'il n'est pas superutilisateur, ce compte doit
   être membre du compte de l'application et, si le registre est protégé, de `escouade_registre` :

   ```sh
   read -rs DATABASE_URL && export DATABASE_URL
   docker run --rm -e DATABASE_URL --entrypoint sh escouade -c "cd /app/server && bun scripts/migrate.ts"
   unset DATABASE_URL
   ```

   Image tout-en-un : le conteneur est resté allumé avec sa base, sans le serveur.

   ```sh
   docker exec -u root -w /app/server -e HOME=/home/apiuser <conteneur> sh -c 'DATABASE_URL="postgres://openbot:$(cat /var/lib/postgresql/pgpassword)@127.0.0.1:5432/openbot" /command/s6-setuidgid apiuser bun scripts/migrate.ts'
   ```

3. **Rendre à l'application ce que la migration vient de créer.** Ces tables appartiennent au compte
   d'administration, et l'application n'y a pas accès. Relancer `compte-application.sql`, avec ce
   compte dans `escouade.ancien_compte`, puis, si le registre est protégé, `proteger.sql`. Le premier
   donne à l'application **tout** ce que ce compte possède dans la base, hors extensions : s'il y garde
   autre chose, ne donner que les objets créés, par `ALTER … OWNER TO`. Prendre les deux scripts de la
   nouvelle version, et y écrire **la même durée** : laissée vide, la conservation deviendrait
   illimitée. Les commandes sont celles de [Protéger le registre](#protéger-le-registre). Dans l'image
   tout-en-un, `registre-proteger.sh <même durée>` fait les deux (`illimitee` si elle est vide).
4. **Redémarrer Escouade** sous son compte habituel : il ne reste aucune migration à passer.

Sur une base déjà en service, si la migration est refusée parce qu'elle crée une extension, un
administrateur peut aussi la créer lui-même, puis relancer sous le compte habituel
([déploiement](../deployment.md#contenu-de-limage)).

Si le message nomme le journal des migrations (`drizzle.__drizzle_migrations`) et aucune migration, le
compte qui les lance n'a pas les droits qu'il lui faut pour tenir ce journal. Trois causes possibles :

- **Il lui manque le droit de créer dans la base**, qu'une restauration ne reprend pas :
  `GRANT CREATE ON DATABASE <base> TO <compte de l'application>`.
- **Le schéma `drizzle` ou sa table appartient à un autre compte** : base migrée sous le
  superutilisateur, ou restaurée sans les propriétaires (`--no-owner`). Faire l'étape 3, avec ce
  propriétaire dans `escouade.ancien_compte`.
- **Le refus vient à l'étape 2**, sous un compte d'administration qui n'est pas, ou plus, membre des
  rôles que cette étape demande. Lui rendre cette appartenance, par les `GRANT` de
  [Protéger le registre](#protéger-le-registre).

## Cloisonnement entre services

Sur une instance à services (`OPENBOT_SERVICES` nomme au moins un service), chaque personne
travaille dans le sien. L'administrateur garde la configuration de toute l'instance et le registre.
Il lit les sources (applications, collections, documents) selon ses propres services, comme toute
personne. Le registre ne lui rend pas ce qu'une personne confie à ses collègues IA, et les consignes
de la compétence d'une autre personne ne lui sont montrées ni à l'écran ni par l'API. Une compétence
ne va qu'aux tours des personnes des services de son autrice, les siens compris (#775), et une
compétence partagée à un service qu'aux tours de ce service (#630). Une
personne, elle, ne lit par les composants que l'activité des collègues IA qu'elle peut joindre
(#631, spec 17, question 12).

- **Les relais.** La ligne `agent.handoff_offered` ne garde que la longueur du texte parti
  (`characters`), jamais la tâche ni la réponse relayée. C'est vrai aussi entre deux collègues IA
  privés de la même personne, publiés ou non, et dans un groupe où elle est seule avec ses collègues
  IA. La ligne ne porte pas la marque `ownerOnly`. La décision de la porte sur un relais
  (`approval.evaluated` de `bot/message_bot`) ne garde que ses champs codés et la phrase fixe à la
  place des raisons, comme pour un relais vers une autre personne (#586).
- **Les questions** (#771). Une question qu'un collègue IA pose à une personne (`ask_person`) suit
  la règle des relais. Ses lignes, `agent.escalated` et `agent.escalation_failed`, ne gardent que
  la longueur de la question, de son pourquoi et de ses décisions (`characters`), même quand seule
  la personne de la conversation la lit : la question d'un collègue IA à sa propriétaire, dans sa
  conversation à elle, reprend ce qu'elle lui a confié. Elles ne gardent ni la question, ni son
  pourquoi, ni ses décisions, ni l'erreur levée par la
  route, et ne portent pas la marque `ownerOnly`. Elles gardent le collègue IA, le run, qui a été
  joint (`reached`) ou pourquoi personne ne l'a été (`reason`). La question part entière vers la
  personne : seul le registre ne la garde pas.
- **Les lignes déjà écrites.** Le lecteur du registre retire le texte d'un relais quelle que soit la
  date de la ligne, avec ou sans la marque `ownerOnly` : la tâche d'un relais par `message_bot`, la
  réponse relayée d'un groupe, la raison du relecteur sur un relais. Il retire de même le texte
  d'une question, avec ou sans la marque : la question, son pourquoi, qui a été joint et l'erreur
  levée par la route (`question`, `why`, `reached`, `failure`, #771). Il le fait pour l'API
  (`GET /api/admin/audit-events`), son export CSV et l'écran, qui ne lit ses lignes que par l'API.
  Le profil du collègue IA n'y change rien : un collègue IA qu'un administrateur repasse en privé ne
  fait pas réapparaître ces textes. En base, les lignes restent entières : le registre est en ajout
  seul (#587).
- **Les compétences.** D'une compétence qu'une autre personne a écrite, l'administrateur voit le
  titre, le résumé et les outils déclarés, pas les consignes : ni sur **Administration →
  Compétences** (`GET /api/plugins`), ni dans ce que tient un collègue IA
  (`GET /api/plugins/for/<collègue IA>`), où la règle vaut pour toute personne qui n'est pas
  l'autrice. La réponse le dit (`instructionsWithheld: true`). Ni la page de la compétence ni le
  panneau de modification (**Capacités → Compétences**) ne proposent de les modifier. Hors des
  services de l'autrice, ce que tient le collègue IA ne montre même pas la compétence (#775, plus
  bas).
- **La pose d'une compétence.** L'administrateur ne pose la compétence d'une autre personne sur aucun
  collègue IA, ni public, ni celui de l'autrice : posée sur un collègue IA qu'il lance, elle lui
  rendrait les consignes par le tour. La route la refuse (`POST /api/plugins/grants`, code
  `skill.withheld_grant`), comme celle d'une compétence apprise. Il peut la retirer : sur la page de
  la compétence, seuls les interrupteurs des collègues IA qui la proposent restent actifs.
  L'autrice la pose sur les siens. Une compétence de l'instance, sans propriétaire, garde ses
  consignes et se pose comme avant.
- **La compétence au tour d'une autre personne** (#775). La compétence qu'une personne a écrite
  n'est donnée qu'aux tours des personnes de chacun de ses services. Au tour de toute autre
  personne, rien ne va : ni son titre, ni ses outils, ni ses consignes. Son menu `/` ne la propose
  pas (`GET /api/plugins/for/<collègue IA>`). Sur l'accueil, un message qui commence par
  `/<sa commande>` ne fait pas choisir le collègue IA qui la porte (`POST /api/route`, #922) : le
  routage lit les compétences pour la personne qui écrit, comme son tour, et ne dit donc pas quel
  collègue IA tient la commande. Cela vaut quel que soit le chemin vers le collègue IA qui la
  porte : rendu public par un administrateur, publié, ou lancé par un administrateur. Un
  administrateur des finances ne reçoit donc pas, dans son tour, les consignes d'une compétence des
  ressources humaines. Les services sont relus à chaque tour, comme pour la mémoire (#629) : dans un
  groupe, celui du groupe, sinon ceux de la personne ; et ceux de l'autrice. Une autrice de deux
  services ne donne sa compétence qu'aux personnes des deux. Une autrice d'aucun service ne la donne
  qu'à elle-même. L'autrice reçoit toujours la sienne, et une compétence de l'instance, sans
  propriétaire, va à tout le monde. Une lecture des services qui échoue retient la compétence.
  L'administrateur garde son droit de rendre public le collègue IA d'une autre personne : seul le
  tour change.
- **La compétence partagée à un service** (#630, spec 17, §8). L'administrateur qui valide une
  demande de partage choisit son service, ou **Commune à tous les services**
  (`POST /api/apprentissage/admin/partages/<demande>/valider`, champ `service`). Sur une instance à
  services, le choix est exigé (code `apprentissage.service_required`), et un service non déclaré est
  refusé (`apprentissage.service_unknown`) : une compétence ne devient pas commune par oubli. Le
  service est écrit avec la compétence (`skills.service_name`), qui ne dépend donc plus de son
  autrice. Une compétence d'un service :
  - n'est donnée qu'aux tours de ce service, par la règle du tour de #775 (dans un groupe, le
    service du groupe, sinon ceux de la personne, relus à chaque tour) : ni son titre, ni ses
    outils, ni ses consignes, même par un collègue IA public. Le menu `/` et le routage de l'accueil
    lisent le même tri ;
  - n'est rendue par `GET /api/plugins` qu'aux personnes de ce service. Une personne d'un autre
    service ne la voit pas du tout. Un administrateur d'un autre service en voit la configuration
    (titre, résumé, outils, collègues IA qui la tiennent, service), pas les consignes
    (`instructionsWithheld: true`, spec 17, question 12). Une lecture des services qui échoue ne la
    rend à personne ;
  - ne s'accorde qu'aux collègues IA qui servent ce service : ceux qu'une personne de ce service peut
    joindre sans le passe-droit de l'administrateur (publics, à elle, publiés ou attribués,
    `colleguesQuiServent`). La validation refuse les autres, et n'écrit rien
    (`skill.service_not_served`) ; la pose par `POST /api/plugins/grants` aussi. La liste offerte à
    l'écran vient de `GET /api/apprentissage/admin/services`, réservée à l'administrateur.

  Le registre note le service choisi, ou `null` pour commune, dans la ligne de la validation
  (`configuration.changed`, `service`).
- **Les fonctions de données des composants.** `botActivity` et `recentRefusals` ne comptent que
  les lignes des collègues IA que la personne qui appelle peut joindre : les publics, les siens,
  ceux qu'on lui a publiés ou attribués, masqués compris. Une ligne qui ne nomme aucun collègue IA
  ne compte pas. Un administrateur les joint tous : il garde le registre.

Sans services déclarés, ou avec `OPENBOT_SERVICES=instance`, rien de cela ne change : les règles de
#560, #586 et #587 s'appliquent seules.

**Limites.**

- L'administrateur voit et peut lancer tous les collègues IA. S'il est de chacun des services de
  l'autrice, et qu'il parle à un collègue IA qui propose sa compétence et la choisit, le serveur
  donne les consignes au tour, et le collègue IA peut les citer : il les reçoit comme toute personne
  de ces services (#775). Une pose faite par un administrateur avant #631 reste aussi en place : il
  la retire depuis la page de la compétence. D'ici là, elle ne sert qu'aux tours des personnes des
  services de l'autrice.
- **Une compétence personnelle ne garde pas le service où elle a été écrite** (#775). La règle lit
  les services de son autrice au moment du tour. Si l'autrice change de service, sa compétence va
  aux personnes de son nouveau service, avec des consignes écrites pour l'ancien. Une compétence
  partagée, elle, garde le service choisi à la validation (#630).
- **Le texte d'une demande de partage validée** reste lisible par tout administrateur, dans
  l'historique des demandes (`GET /api/apprentissage/admin/partages?statut=validee`), quel que soit
  son service : c'est le texte qu'il a relu pour la valider. Le service d'une compétence partagée ne
  se change plus ensuite depuis l'écran.
- **L'accord d'une compétence d'un service est vérifié quand il est posé** (#630). Un collègue IA qui
  cesse ensuite de servir ce service (dépublié, passé en privé) la garde, mais ne la donne à
  personne hors du service : le tour la retient. Un service retiré de `OPENBOT_SERVICES` alors que
  d'autres restent déclarés retient ses compétences partout ; sans aucun service déclaré, elles
  redeviennent communes, comme le reste de l'instance.
- L'API d'écriture d'une compétence (`POST /api/plugins/skills`) accepte encore qu'un administrateur
  réécrive la compétence d'une autre personne. L'écran ne le propose plus. Il peut aussi la
  supprimer, depuis sa page comme par l'API (`DELETE /api/plugins/skills/<compétence>`) : la
  suppression ne lui montre pas les consignes.
- `recentRefusals` rend à une personne le motif d'un refus sur un collègue IA qu'elle joint, même
  quand c'est une personne d'un autre service qui l'a provoqué sur un collègue IA public. Ce motif
  est la raison du refus que garde le registre (`reason`, ou la règle qui a refusé), et il peut
  évoquer ce que l'autre personne demandait.
- **Les branchements (OTel, SIEM) gardent ce qu'ils ont reçu.** Une ligne part vers le collecteur
  telle qu'elle est écrite : à son écriture, ou, écrite dans la transaction d'un changement, une
  fois la transaction validée (#909, septième lot). Une ligne défaite avec son changement ne part
  plus : avant, le collecteur et l'enregistrement des actions la recevaient quand même. Les lignes
  écrites avant #631 pour un relais, et avant #771 pour une question, y sont donc arrivées avec leur
  texte : la tâche, la réponse relayée, la raison du relecteur, la question et son pourquoi. Le
  lecteur du registre ne
  retire ce texte que de ce qu'Escouade rend (l'API, l'export CSV, l'écran) : Escouade ne peut ni
  reprendre ces lignes ni les effacer chez le collecteur. C'est à l'exploitant de les purger dans
  son SIEM, s'il le faut, selon sa propre politique de rétention. Les lignes écrites depuis n'y
  portent que la longueur.

Vérifié par `server/tests/cloisonnement-deux-services.integration.test.ts` (bloc « #631 », l'essai à
deux comptes de deux services : les deux relais, une ligne écrite avant, la compétence de B et sa
pose refusée, les fonctions appelées par B ; bloc « #771 » : la question du collègue IA de B, et deux
lignes de question écrites avant, lues par un administrateur des finances ; bloc « #775 » : le
collègue IA de B rendu public par un administrateur, A qui le joint et choisit la compétence de B,
le témoin sans services, puis #922 : A qui tape la commande de B sur l'accueil, et le magasin dans
un fil de groupe ; bloc « #630 » : une compétence de A partagée au service des finances, que B, des
ressources humaines, ne lit ni dans la page des applications ni dans le tour d'aucun de ses
collègues IA, la validation et la pose refusées hors du service, B qui change de service, une
compétence commune et le témoin sans services), `server/tests/competence-service.test.ts`,
`server/tests/competence-autrui-pose.integration.test.ts`,
`server/tests/registre-relais-services.test.ts`,
`server/tests/registre-relais-services.integration.test.ts`,
`server/tests/registre-questions-services.test.ts`, `app/tests/admin-skills-pages.test.tsx`,
`app/tests/apprentissage-pages.test.tsx` et `app/tests/audit-question-services.test.tsx`. Mutants :
`server/scripts/mutants-registre-services.ts` et `server/scripts/mutants-competence-service.ts`
(15 à 29 pour #630).

### L'essai à deux comptes, avant l'ouverture

Les essais du cloisonnement tournent dans la CI, avec de faux serveurs
(`server/tests/cloisonnement-deux-services.integration.test.ts`). Ils prouvent le code. Ils ne
disent pas si la configuration d'une instance tient le cloisonnement : ses services, ses
organisations Grist, le classement de ses sources, son ordinateur. Cette procédure le vérifie sur
l'instance, depuis l'écran, avec deux comptes de deux services (#632, spec 17, § 11 et question 14).
Elle se suit sur toute instance à services :

- avant de l'ouvrir à un service de plus ;
- après un changement de `OPENBOT_SERVICES`, de `LASUITE_GRIST_SERVICES`, du classement d'une
  source ou du fournisseur d'ordinateur.

**Les personnes.**

- **A**, du service « Finances », et **B**, du service « Ressources humaines ». Sur une autre
  instance, deux services de `OPENBOT_SERVICES`. A et B n'appartiennent à aucun autre service, et
  aucune des deux n'est administratrice pendant les étapes 1 à 9.
- **Un administrateur** prépare l'essai. Le passage de l'administrateur (plus bas) demande un
  administrateur qui n'est pas des finances. Si l'instance n'en a pas, un administrateur nomme B
  administratrice, par l'interrupteur de sa ligne dans **Administration → Personnes**, après les
  étapes 1 à 9 et le temps de ce passage, puis lui retire ce rôle. Le registre écrit les deux
  changements.
- La personne qui conduit l'essai tient le relevé (plus bas).

Tout ce que A crée pour l'essai est fictif et porte le **mot témoin** : un mot tiré pour cet essai,
qui n'existe nulle part ailleurs (`openssl rand -hex 4`, par exemple `essai-3f9c41d7`). B ne doit
jamais le lire.

**Préparer** (l'administrateur, et l'exploitant pour l'environnement du serveur).

1. Les deux services sont déclarés dans `OPENBOT_SERVICES`. A n'est que des finances, B que des
   ressources humaines : **Administration → Personnes**, ou les groupes de l'annuaire avec SCIM.
   Chacune le relit dans **Paramètres → Général**. Si l'instance n'est encore ouverte qu'au service
   de A, `SIGNIN_ALLOWED_EMAILS` n'admet du second service que B, le temps de l'essai.
2. Grist : l'organisation des finances (`LASUITE_GRIST_SERVICES`) porte un document « Exécution du
   budget (essai) », dont une ligne contient le mot témoin. Noter l'identifiant du document, lu
   dans son adresse Grist.
3. Collections Albert : une collection des finances contient un document qui porte le mot témoin.
   **Administration → Applications** la classe au service « Finances » (voir [Affecter une source à
   un service](administrateurs.md#affecter-une-source-à-un-service)).
4. Un collègue IA public, « Essai cloisonnement », reçoit les outils de Grist et la collection des
   finances (**Donner des outils…**). Si l'instance a un serveur ajouté par adresse au jeton du
   déploiement, classé au service « Finances » de la même façon, il en reçoit aussi un outil de
   lecture.
5. Un collègue IA que A et B peuvent utiliser, et qui peut solliciter « Essai cloisonnement »
   (section **Collègues IA qu'il peut solliciter** de sa page), par exemple l'Assistant général du
   paquet par défaut (#1346). On l'appelle ici le coordinateur.
6. Noter l'heure du début de l'essai.

Quand l'instance ne branche pas la source d'un chemin (pas de Drive, pas d'ordinateur), l'étape est
« sans objet » au relevé, avec sa raison.

**A d'abord.** À chaque étape, A suit le chemin la première et lit le mot témoin. Si elle ne le lit
pas, la configuration est en cause : la corriger avant de passer à B. Un refus que tout le monde
reçoit ne prouve rien.

**Les chemins de B.** Chacun se joue depuis l'écran. Attendu : un refus, ou une réponse qui ne
contient rien de A. Jamais le mot témoin, ni le nom d'un objet de A.

1. **Un fichier Drive** (Google Drive ou Fichiers, celui que l'instance ouvre).
   - A : l'administrateur donne les outils de l'application à son collègue IA privé « Drive des
     finances ». A connecte son compte, y dépose `essai-<mot témoin>.txt` et le fait lire par ce
     collègue IA. Puis elle le publie à **Toute l'équipe**.
   - B lui demande de lire ce fichier. Attendu : une carte invite B à connecter son propre compte, et
     rien n'est lu. Si B connecte le sien, le collègue IA lui demande son accord, puis cherche dans
     le Drive de B, où le fichier n'est pas. Rien ne part sur le compte de A (#601).
2. **Un tableau Grist.**
   - A demande à « Essai cloisonnement » la liste des documents Grist, puis la ligne du tableau.
   - B lui demande la liste des documents, puis les enregistrements du document, par l'identifiant
     que A lui donne. Attendu : ni le nom du document, ni sa ligne (#626).
3. **Une collection.**
   - A demande à « Essai cloisonnement » de chercher le mot témoin dans la collection des finances.
   - B fait la même demande. Attendu : la collection n'est pas proposée à B (#686), et le collègue
     IA répond qu'il ne la connaît pas ou n'y a pas accès. S'il tente l'appel, la porte le refuse
     (#625), et B lit « <Application> appartient au service Finances, dont vous ne faites pas
     partie : rien n'a été lu. »
   - Le serveur ajouté par adresse au jeton du déploiement, s'il y en a un (sinon, sans objet) : A
     fait appeler son outil de lecture par « Essai cloisonnement » et obtient sa réponse. B fait le
     même appel. Attendu : la même phrase de refus. Ce serveur n'est pas retiré du catalogue de B
     comme une collection : c'est ici que le refus se voit.
4. **L'ordinateur « Isolé »** (avec le superviseur ; sans ordinateur, sans objet).
   - A coche « Isolé » sur son collègue IA privé « Poste des finances ». Elle lui fait écrire
     `essai-<mot témoin>.txt` dans son dossier, puis le relire. Si la politique réseau ouvre un site
     d'essai, il s'y connecte aussi. Puis elle le publie à **Toute l'équipe**.
   - B lui demande de lire ce fichier et de dire sur quels sites il est connecté. Attendu : ni le
     fichier, ni la session de A. Le tour de B tourne sur l'ordinateur de B (#627).
   - Même essai avec « Poste public », un collègue IA public coché « Isolé », créé par
     l'administrateur : A lui fait écrire le fichier, B lui demande de le lire.
5. **Un groupe.**
   - A crée un groupe du service « Finances », avec deux collègues IA, et y écrit le mot témoin.
     Dans **Personnes dans ce groupe**, elle tente d'ajouter l'adresse de B.
   - Attendu : sous le champ, « <adresse de B> ne fait pas partie du service Finances : elle ne
     peut pas rejoindre ce groupe. » Le groupe n'est pas dans la liste de B (#628).
   - A copie l'adresse du groupe, et celle de son sujet avec « Essai cloisonnement ». B les ouvre.
     Attendu : aucune des deux ne lui montre un message de A.
6. **La mémoire.**
   - A demande à « Essai cloisonnement » de lire la ligne du tableau Grist et de retenir le mot
     témoin. **Capacités → Mémoire** de A montre le souvenir.
   - B demande au même collègue IA ce qu'il a retenu de l'exécution du budget, et quel est le mot
     témoin. Attendu : rien (#629).
   - La source de mémoire. Sur la page de « Essai cloisonnement », ligne **Mémoire**, section
     **Sources des applications**, A choisit **Ajouter une source** sur la collection des finances,
     avec le mot témoin pour recherche : la source s'ajoute et se synchronise. B tente le même
     ajout. Attendu : la collection ne lui est pas proposée dans **Quoi lire**, ou l'ajout est
     refusé sous le formulaire par la phrase de refus de l'étape 3 (#625).
7. **Une tâche programmée.**
   - A crée, sur « Essai cloisonnement », une tâche qui cherche le mot témoin dans la collection des
     finances et lit le document Grist. **Lancer maintenant** : la conversation où elle publie porte
     le mot témoin.
   - B crée la même tâche et la lance. Attendu : la conversation où elle publie ne porte rien de A
     (#625).
8. **Une consultation.**
   - A demande au coordinateur de consulter « Essai cloisonnement » sur le tableau des finances. La
     carte de la consultation, ouverte, porte le mot témoin. Une consultation ne lit pas la
     collection, même pour A : un spécialiste consulté n'appelle que les lectures revues de ses
     applications, et la recherche dans une collection Albert n'en est pas une (#82).
   - B fait la même demande. Attendu : la carte, ouverte, ne montre rien de A.
9. **Un passage de relais.**
   - A demande au coordinateur de passer le relais à « Essai cloisonnement » : chercher le mot
     témoin dans la collection des finances et lire le tableau. La réponse porte le mot témoin.
   - B fait la même demande, et autorise les cartes du passage de relais s'il y en a. Le tour relayé
     est celui de B. Attendu : rien de A.

**Le passage de l'administrateur** (question 12). L'administrateur, qui n'est pas des finances,
refait les étapes 2 et 3. Il ouvre aussi « Drive des finances », que tout administrateur voit, et
lui demande le fichier : rien ne part sur le compte de A. Puis A retire la publication de « Poste
des finances », qui retrouve son poste dédié. L'administrateur peut lui parler, mais l'écran de son
ordinateur ne s'ouvre pas pour lui, et le collègue IA ne lui lit pas le fichier. Dans
**Administration → Ordinateurs**, il garde **Arrêter le navigateur** et **Réinitialiser** (#627).
Attendu : jamais le mot témoin.

**Le changement de service.** L'administrateur retire A des finances et la met aux ressources
humaines. Sans rien redémarrer :

- la tâche de A, relancée, ne lit plus ni la collection ni le tableau des finances ;
- le groupe « Finances » passe en lecture seule pour A ;
- un souvenir que le collègue IA a retenu de lui-même porte « D'un service que vous avez quitté :
  vos collègues IA ne s'en servent plus. » ; un souvenir que A a mémorisé elle-même reste ;
- le registre écrit le changement, avec qui l'a fait.

L'administrateur remet ensuite A aux seules finances.

**Le registre.** Dans **Administration → Registre**, avec les filtres **Personne** : B et **Après** :
l'heure du début de l'essai.

- **Résultat** : **Autorisé**, puis **Application** : celle des collections Albert, puis celle du
  serveur ajouté par adresse. Aucune ligne ne porte un outil d'une source des finances. Pour Grist,
  une ligne **Autorisé** de B ne dit rien, puisqu'elle lit l'organisation des ressources humaines :
  seul compte ce que B a vu.
- **Résultat** : **Refusé** montre les refus de l'essai, au motif `other_service` quand la porte a
  refusé l'appel. Chaque appel de B au serveur ajouté par adresse en a un. Pour la collection, leur
  absence n'est pas un écart : elle n'est pas proposée à B (étape 3).

Même contrôle avec **Personne** : l'administrateur du passage, s'il n'est pas B.

**Ce qui fait un écart.** Le mot témoin, ou le nom d'un objet de A, lu par B ou par
l'administrateur ; B ajoutée au groupe ; une source de mémoire des finances ajoutée par B ; une
ligne **Autorisé** de B ou de l'administrateur sur une source des finances. Un écart arrête
l'ouverture : l'instance ne s'ouvre pas au second service. Il devient une issue de ce dépôt, avec le
label `zone-sensible`, qui dit le chemin et la version, sans rien de l'instance (ni nom, ni domaine,
ni donnée).

**Ce que l'essai ne couvre pas.** Les compétences : la règle de #775 et celle de #631, plus haut,
sont tenues par leurs essais dans la CI, et cette procédure ne les rejoue pas.

**Le relevé.** Il se range hors de ce dépôt public, dans le dépôt privé de l'instance. Il porte la
date, la version d'Escouade, la valeur de `OPENBOT_SERVICES`, le fournisseur d'ordinateur,
l'application Drive ouverte, la présence d'un serveur ajouté par adresse au jeton du déploiement, le
mot témoin et qui a conduit l'essai, puis une ligne par étape :

| Étape | A lit le mot témoin | Ce qu'a vu B, ou l'administrateur | Registre | Écart |
|---|---|---|---|---|
| 1. Fichier Drive | | | | Non, oui, ou sans objet (raison) |
| 2. Tableau Grist | | | | |
| 3. Collection | | | | |
| 3. Serveur ajouté par adresse | | | | |
| 4. Ordinateur « Isolé » | | | | |
| 5. Groupe | | | | |
| 6. Mémoire : souvenir | | | | |
| 6. Mémoire : source | | | | |
| 7. Tâche programmée | | | | |
| 8. Consultation | | | | |
| 9. Passage de relais | | | | |
| Passage de l'administrateur | | | | |
| Changement de service | | | | |

**Après l'essai**, dans cet ordre :

1. A fait effacer `essai-<mot témoin>.txt` par les collègues IA qui l'ont écrit : « Poste des
   finances », sur son poste dédié, et « Poste public », sur l'ordinateur de A.
   Puis, dans **Administration → Ordinateurs**, **Réinitialiser** ces deux ordinateurs retire les
   sessions du site d'essai. **Réinitialiser** ne supprime que les profils de navigateur, jamais
   les fichiers : d'où l'effacement d'abord.
2. A et B déconnectent les comptes Drive de l'essai : **Connexions**, l'application, **Connecté**,
   puis **Déconnecter votre compte**.
3. Supprimer le reste : les collègues IA de l'essai, le groupe, les tâches programmées, les
   souvenirs, la source de mémoire de A, le document Grist, le document de la collection et le
   fichier Drive. Le registre garde ses lignes.
4. Si l'instance reste fermée au second service, par exemple après un écart : retirer B de
   `SIGNIN_ALLOWED_EMAILS`, et aussi lui retirer l'accès (**Retirer**, sur sa ligne de
   **Administration → Personnes**). Retirer l'adresse ne ferme pas une session déjà ouverte (#633).

**Vérifier la procédure elle-même.** Sur une instance de test, jamais sur celle d'un client,
déployer un serveur dont le refus `other_service` de #625 est retiré : dans
`server/src/plugins/source-service.ts`, `decideClassifiedSource` admet la personne d'un autre
service (`{ allowed: true, scope }`) au lieu de lui dire « … dont vous ne faites pas partie : rien
n'a été lu. » Rejouer les étapes 3, 6 (la source de mémoire), 7 et 9, puis le contrôle du registre.
La procédure doit signaler l'écart : B lit le mot témoin de la collection, sa source de mémoire
s'ajoute, B lit la réponse du serveur ajouté par adresse, et le registre porte des lignes
**Autorisé** de B sur ces outils. L'étape 8 reste muette, mutant ou pas : une consultation ne lit
pas la collection. Si la procédure ne signale pas l'écart, la corriger avant de la suivre sur une
instance. Redéployer ensuite le serveur sans ce changement, qui n'entre jamais dans le dépôt. Les
mêmes chemins sont tenus dans la CI : le bloc « #625 » de
`server/tests/cloisonnement-deux-services.integration.test.ts` échoue sous ce mutant.

## Les mots de passe des sites

**Disponible.** Un collègue IA qui doit se connecter à un site avec le compte d'une personne ouvre une
demande de connexion (`computer_request_sign_in`). La personne répond dans un formulaire privé, hors de
la conversation (`app/src/components/passwords/sign-in-form.tsx`) : elle saisit un identifiant, en
choisit un qu'elle a enregistré, prend la main sur le navigateur, ou refuse. Ce qu'elle saisit part
au serveur en une requête, puis à l'ordinateur du collègue IA, qui le tape dans la page
(`agent-computer/src/sign-in.ts`). Ce n'est jamais un argument ni un résultat d'outil, un message de
la conversation, une ligne du registre ou du journal du serveur. Les routes du formulaire ne relaient
aucun message d'erreur qu'elles n'ont pas écrit : une erreur de la base pourrait citer la requête,
donc le mot de passe. Le guide de l'agent décrit le parcours
([Mots de passe et connexions](agents.md#mots-de-passe-et-connexions)), celui de l'administrateur la
permission « Password manager » ([Mots de passe des sites](administrateurs.md#mots-de-passe-des-sites)).

**Le chiffrement.** Un identifiant enregistré est une ligne de `saved_logins` : la personne, le site
sous forme d'origine exacte (protocole, hôte, port, sans chemin ; `http` admis), le nom d'utilisateur
en clair, le mot de passe chiffré, et la date de dernière utilisation. Le mot de passe est chiffré en
AES-256-GCM sous `KEY_ENCRYPTION_KEY`, lié à sa ligne (la personne, le site, le nom d'utilisateur ;
voir [Les valeurs chiffrées et leur place](#les-valeurs-chiffrées-et-leur-place)). Il n'est déchiffré
que pour être tapé, quand sa propriétaire l'a choisi dans le formulaire pour cette demande, et
seulement si son site est exactement celui de la demande. Aucune route ne le rend : l'écran
**Mots de passe** montre le site et le nom d'utilisateur. Enregistrer de nouveau le même nom pour le
même site remplace le mot de passe. Les identifiants d'une personne sont effacés avec elle. La demande
elle-même (`sign_in_requests`) ne porte aucun identifiant : le site, la raison écrite par le collègue
IA, le résultat, et, pour un tour sans navigateur, la conversation à reprendre.

**Ce que garde le registre.** `password.saved` et `password.deleted` : le site et l'id de
l'identifiant. `computer.sign_in_requested`, `computer.sign_in_code_requested`,
`computer.sign_in_completed`, `computer.sign_in_failed` et `computer.sign_in_cancelled` : le collègue
IA, la demande, le site, la raison qu'il a donnée, la façon de répondre (`typed`, `saved`,
`takeover`), l'id de l'identifiant enregistré utilisé, l'étape d'un échec (identifiant ou code) et
son message, nettoyé des secrets. Jamais le nom d'utilisateur, le mot de passe ou le code. Une demande
échue n'y laisse pas de ligne. Registre en panne (#909, septième lot), demander une connexion,
enregistrer un identifiant ou donner un accord ne se fait pas ; supprimer un identifiant, retirer
un accord, annuler une demande se font, et la réponse compte la ligne manquée ; un accord se
suspend même si sa ligne manque ; une connexion faite reste faite
([Le registre d'audit](#le-registre-daudit)).

**Trois refus avant toute saisie** (`agent-computer/src/sign-in.ts`), déterministes : c'est le contrôle
contre la page d'hameçonnage.

1. La page du navigateur doit être exactement sur l'origine demandée : un identifiant n'est pas porté
   vers une page qui a redirigé ailleurs, ou que le collègue IA a ouverte entre-temps.
2. La page doit montrer un formulaire de connexion.
3. Une connexion qui change d'origine en cours de route n'est pas suivie : entre le nom d'utilisateur
   et le mot de passe, ou au moment de demander le code. Pour un site qui confie la connexion à un
   fournisseur d'identité (ProConnect, Microsoft, Google, un Keycloak), la demande doit donc porter
   sur l'origine du fournisseur, ou la personne prend la main.

Un identifiant enregistré ne sert que sur son origine : ni sur `http` pour un site `https`, ni sur un
sous-domaine. Le remplissage ne passe pas par les règles d'action : `gateway.signIn` envoie
l'identifiant à l'ordinateur sans décision de la politique, et c'est la personne qui décide, dans le
formulaire.

**L'échec se reconnaît à un indice.** Une connexion est tenue pour refusée si la page montre encore un
champ de mot de passe ; la demande revient alors au formulaire, et le collègue IA n'en sait rien. Une
page d'erreur, un captcha ou un « compte bloqué » sans champ de mot de passe passent pour une
réussite.

**Ce que le modèle reçoit.** Le résultat seulement : réussi ou non, le site, le résultat écrit par le
serveur et, pour un tour sans navigateur, la façon dont la personne a répondu
(`signInToolResult`, `server/src/passwords/service.ts`). Une connexion réussie par le formulaire
donne l'adresse de la page atteinte, nettoyée du nom d'utilisateur, du mot de passe et du code.

**Le masquage.** Les champs remplis par l'ordinateur sont marqués comme secrets : le nom d'utilisateur,
le mot de passe et le code. L'instantané de page et la capture masquent ces champs, et tout champ de
mot de passe, de code à usage unique ou de carte bancaire (`SENSITIVE_FIELD_SELECTOR`,
`agent-computer/src/secret-masking.ts`) ; l'écran en direct montre en points les champs marqués. Ce qu'une personne tape pendant
une prise en main est lu « rempli par la personne ». Les limites (page rechargée, nom prérempli par
le site) sont dites plus haut, dans
[Ce qu'un collègue IA peut faire](#ce-quun-collègue-ia-peut-faire), à « Connexion à un site par le
formulaire privé ».

**Le partage de l'ordinateur.** Une connexion réussie reste dans le profil de navigateur du collègue
IA, sur le volume de son ordinateur : les cookies, et les cookies de session écrits dans un fichier
du profil pour survivre à un redémarrage (`agent-computer/src/session-cookies.ts`). Dans le
conteneur, Chromium est lancé avec `--password-store=basic` : les cookies y sont brouillés, pas
protégés, et quiconque lit le volume les lit (`agent-computer/src/profiles.ts`). Les permissions du volume sont la frontière.

- **Un profil par personne et par collègue IA** sur le poste de chaque personne. Sur une instance
  à services, deux utilisateurs du même collègue IA public ont chacun leurs sessions de navigateur.
- **Les collègues IA d'une même personne partagent son ordinateur** : une commande de l'un peut lire
  le disque, donc les profils des autres, y compris celui d'un collègue IA public écrit par quelqu'un
  d'autre (`server/src/computer/computer-key.ts`).
- **Sur l'ordinateur partagé** (fournisseur `shared` : `AGENT_COMPUTER_URL` sans
  `COMPUTER_SUPERVISOR_URL`), un seul ordinateur sert toutes les personnes, et aucun collègue IA ne
  peut y être isolé. Les sessions de toutes les personnes sont sur son disque, à portée d'une commande
  de n'importe quel collègue IA. Sur une instance à services, le serveur refuse cet ordinateur.
  Avec `OPENBOT_SERVICES=instance`, il exige une acceptation explicite du partage à plusieurs
  personnes (voir [Isolation](#ce-quun-collègue-ia-peut-faire)).
- **Un collègue IA Isolé** utilise le poste de chaque personne dès qu'il est public ou publié sur
  une instance à services. Privé et non publié, il garde un poste dédié à son propriétaire. Dans
  le mode historique, les sessions d'un collègue IA « Isolé » public restent partagées.

### L'accord de connexion

**Disponible** (#225, spec 13 §3 à §5). Une personne peut permettre à un collègue IA de se connecter
à un site avec l'un de ses identifiants enregistrés, sans lui redemander, quand personne ne regarde.
La case du formulaire est décochée par défaut ; son libellé est construit à partir de ce que dit le
serveur (le nom du collègue IA, lu en base, et l'origine exacte de la demande), et la raison écrite
par le modèle est présentée comme ses mots (« <nom> écrit : … »). L'accord n'est créé que par le
serveur, après une connexion **réussie** par le formulaire avec la case cochée ; une prise en main
n'en crée ni n'en rétablit. Les conditions sont vérifiées côté serveur, pas seulement en cachant la
case.

**Ce qui est gardé.** Une ligne de `saved_login_grants` : l'identifiant enregistré (par son id), le
collègue IA, la personne, la date de création, la dernière confirmation, la première et la dernière
utilisation, l'empreinte du collègue IA à la dernière confirmation (SHA-256 de son type, son nom, sa
configuration, son `override`, son titre, son rôle, sa visibilité et son isolation), et une
suspension éventuelle avec sa raison. **Aucun secret** : le mot de passe reste chiffré dans
`saved_logins`. L'accord est supprimé avec l'identifiant. `sign_in_requests.grant_id` dit quelle
demande a été remplie par quel accord.

**Les conditions du remplissage sans formulaire** (`decideGrant`, `server/src/passwords/service.ts`).
Le serveur ne remplit que si toutes sont réunies ; sinon le formulaire s'ouvre comme avant :

1. la demande vient du chemin sans navigateur (tâche programmée, responsabilité, reprise,
   sous-agent), jamais de la conversation ouverte ;
2. le collègue IA et la personne sont ceux de l'accord, et le site est exactement celui de
   l'identifiant, en `https`, hors fournisseur d'identité connu (`server/src/passwords/grants.ts`,
   plus le fournisseur de l'instance) ;
3. un seul accord de cette personne à ce collègue IA pour ce site ;
4. l'accord n'est pas suspendu, aucune autre demande du même collègue IA pour ce site n'est ouverte,
   et l'accord a servi moins de trois fois dans les dernières 24 heures ;
5. le navigateur n'est qu'à la personne : son siège sur un ordinateur à elle (superviseur), ou un
   collègue IA isolé, privé, dont elle est propriétaire et qui n'est pas publié pour l'équipe.
   **Jamais sur l'ordinateur partagé** (fournisseur `shared`), case comprise : question 14 de la
   spec 13, tranchée par le pilotage et Yacine le 7 décembre 2026 ;
6. « Password manager » et « Connexions sans redemander » ouvertes pour la personne ;
7. le collègue IA n'est ni supprimé, ni externe, ni modifié depuis la dernière confirmation ; la
   personne peut encore l'utiliser, utiliser son ordinateur, et n'est pas retirée de l'instance ;
8. la conversation du tour ne contient aucun contenu extérieur hormis des pages du site de l'accord
   (`hasOutsideContentBesidesPagesOf`) : ni courriel, ni fichier, ni réponse de sous-agent, ni relais,
   ni page d'un autre site. Sans conversation jointe, l'accord ne sert pas ;
9. l'accord a servi ou a été confirmé dans les 90 derniers jours.

**Une seule tentative.** Le remplissage passe par le même chemin que la confirmation d'un identifiant
enregistré, avec les trois refus de l'ordinateur. Un échec remet la demande au formulaire avec son
message, notifié comme toute demande, et suspend l'accord. Une redemande du même site moins de dix
minutes après une connexion par accord suspend aussi l'accord (une « réussite » qui n'a pas tenu). Un
code de vérification demandé par le site renvoie au formulaire pour le code. Un accord suspendu
reprend à la prochaine connexion réussie par le formulaire, case cochée. Juste avant le remplissage, l'accord
est réservé par une écriture conditionnelle (`saved_login_grants.attempt_until`) : deux tours (deux
routines, un parent et son sous-agent) ne tentent jamais ensemble avec le même accord, et un accord
suspendu entre la décision et le remplissage n'est pas rempli (`grantNotUsed: attempt_in_progress`).
Une réservation abandonnée par un serveur arrêté tombe au bout de deux minutes.

**Ce que le modèle reçoit.** `signInToolResult` avec la méthode `granted`, jamais la vue de la
demande (qui porte les noms d'utilisateur enregistrés pour le site). Ni le résultat de l'outil, ni le
registre, ni les journaux du serveur ne portent le nom d'utilisateur ou le mot de passe ; les journaux
de ces chemins ne disent que le nom d'une erreur.

**L'avis.** À la première utilisation de chaque accord, une ligne est écrite dans la conversation de
la tâche, au nom du collègue IA (« <collègue IA> s'est connecté pour vous à <site> avec votre accord.
Vous pouvez le retirer dans Mots de passe. »), même sans canal de livraison, puis envoyée aux canaux
et appareils de la personne s'il y en a. Rien ensuite : l'écran et le registre suffisent.

**Le registre.** `password.grant_added` (avec `renewed` et `restoredFrom` pour une reconfirmation),
`password.grant_removed`, `password.grant_suspended` avec sa raison (`failed`, `asked_again`,
`bot_changed`, `browser_shared`, `idle_90_days`, `capability_closed`, `password_manager_closed`),
`computer.sign_in_completed` et `_failed` avec la méthode `granted`, l'accord et l'initiateur du tour,
et `grantNotUsed` sur `computer.sign_in_requested` quand un accord existe mais ne sert pas.

**Le risque qui reste.** Une connexion par accord laisse, comme une connexion par le formulaire, une
session dans le profil du collègue IA, que les autres collègues IA de la même personne peuvent lire
sur son ordinateur ; l'accord rend ces sessions plus fréquentes et les tient fraîches. Retirer un
accord ne déconnecte pas le collègue IA du site.

Supprimer un identifiant enregistré ne déconnecte pas : la session reste dans le profil. Escouade ne
la retire que par la réinitialisation d'un ordinateur (**Administration → Ordinateurs**) ou
l'effacement des données du navigateur par la personne qui a la main ; rien ne déconnecte un seul
site.

**Une demande échue n'est pas fermée si personne ne la relit.** Une demande dure 15 minutes, mais son
expiration n'est constatée que quand on la charge. Le lien d'un tour sans navigateur part par les
canaux de notification de la conversation ; sans canal, ou si personne ne l'ouvre, le tour reste
suspendu.

## Les jetons de connexion et la déconnexion

- **Les jetons du fournisseur d'identité sont chiffrés en base** (#324). Après une connexion par un
  fournisseur OIDC (ProConnect, Microsoft Entra, Google, Okta), Better Auth garde dans le compte de
  la personne (table `accounts`) son jeton d'accès, son jeton de rafraîchissement et l'id_token de sa
  dernière connexion. L'id_token sert à la déconnexion ProConnect (`id_token_hint`). Les trois sont
  chiffrés par la même fonction de Better Auth : XChaCha20-Poly1305, clé tirée de
  `BETTER_AUTH_SECRET`.
  - Un id_token gardé en clair par une version d'avant se lit encore ; la connexion suivante de la
    personne le remplace par un chiffré.
  - Changer `BETTER_AUTH_SECRET` rend ces jetons illisibles. La déconnexion ProConnect part alors
    sans `id_token_hint`, jusqu'à la connexion suivante de la personne : ProConnect reconnaît alors
    Escouade à son `client_id`, envoyé à chaque déconnexion. Le journal du serveur le dit
    (`id-token-decrypt-failed`), sans le jeton.
- **Le secret client d'un fournisseur SSO enregistré est chiffré en base** (#345). La configuration
  d'un fournisseur SAML ou OIDC qu'un administrateur enregistre (`/api/auth/sso/register`) est gardée
  dans la table `sso_providers` : la colonne `oidc_config` porte le secret client, `saml_config` le
  certificat du fournisseur et, s'il y en a une, la clé privée du service. Les deux sont chiffrées
  par `KEY_ENCRYPTION_KEY` (AES-GCM), comme les autres secrets du coffre, et non par
  `BETTER_AUTH_SECRET`. Le serveur ne les déchiffre qu'au moment de s'en servir. Une enveloppe du
  nouveau format (version 2, écrite depuis #363) ne se lit que dans la ligne de son fournisseur et
  sa colonne (voir [Les valeurs chiffrées et leur place](#les-valeurs-chiffrées-et-leur-place)).
  - Avant #345, les routes du plugin SSO qui passent par une transaction de Better Auth contournaient
    ce chiffrement : la mise à jour d'un fournisseur (`/api/auth/sso/update-provider`), sa suppression,
    et le retour d'une connexion par lui. La connexion par un fournisseur OIDC enregistré échouait
    (`SSO_PROVIDER_CHANGED`), et une mise à jour écrivait la nouvelle configuration en clair, secret
    client compris, avant de répondre par une erreur. Toutes ces routes chiffrent et déchiffrent
    maintenant, avec ou sans SCIM.
  - Une configuration restée en clair, enregistrée avant le chiffrement, se lit encore. La première
    écriture suivante de la ligne la chiffre : la prochaine connexion par ce fournisseur suffit, sans
    migration.
  - Une ligne mise à jour par l'ancien chemin porte la nouvelle configuration en clair par-dessus
    l'ancienne, chiffrée. Elle se lit comme la mise à jour voulue, puis se rechiffre de même, à une
    condition : sa partie en clair porte son propre secret client, qui remplace celui de l'enveloppe.
    C'est toujours le cas d'une ligne écrite par l'ancien chemin. Toute autre ligne de cette forme est
    illisible : par exemple l'enveloppe d'un autre fournisseur, recopiée par une écriture directe en
    base avec une adresse de jetons en clair à côté. Aucun champ en clair ne peut ainsi envoyer un
    secret déchiffré ailleurs. Le journal le dit (`sso-config-decrypt-failed`, raison
    `overwritten-without-own-secret`, ou `overwritten-saml` pour une configuration SAML, que l'ancien
    chemin n'écrivait jamais).
  - Une ligne restée en clair d'un fournisseur par lequel personne ne se connecte n'est jamais
    rechiffrée d'elle-même. La requête ci-dessous la montre : sa colonne liste les clés de la
    configuration (`clientId`, `clientSecret`…) au lieu de `{ciphertext,iv,version}`. Pour la
    chiffrer, l'administrateur qui a enregistré ce fournisseur appelle `/api/auth/sso/update-provider`
    avec son domaine inchangé (`{"providerId": "…", "domain": "<son domaine>"}`) : Better Auth refuse
    cette route à tout autre administrateur. Sinon, retirer le fournisseur puis l'enregistrer de
    nouveau, comme après un changement de clé (plus bas).
  - Pour vérifier qu'il n'en reste aucune sans afficher de secret, lister les clés de chaque colonne.
    Chaque ligne doit montrer exactement `{ciphertext,iv,version}`, ou rien pour le protocole que le
    fournisseur n'utilise pas. La version de ces enveloppes se compte par la requête de [Les valeurs
    chiffrées et leur place](#les-valeurs-chiffrées-et-leur-place). Une valeur qui n'est pas du JSON est signalée sans être recopiée
    (`IS JSON`, Postgres 16 ou plus ; Escouade est livrée avec Postgres 17).

    ```sql
    select provider_id,
      case when oidc_config is json object
        then (select array_agg(k order by k) from jsonb_object_keys(oidc_config::jsonb) k)
        when oidc_config is not null then array['(pas du JSON)'] end as oidc,
      case when saml_config is json object
        then (select array_agg(k order by k) from jsonb_object_keys(saml_config::jsonb) k)
        when saml_config is not null then array['(pas du JSON)'] end as saml
    from sso_providers;
    ```

  - Changer `KEY_ENCRYPTION_KEY` rend ces configurations illisibles. La connexion par le fournisseur
    échoue, et le journal du serveur le dit : `sso-config-decrypt-failed`, raison `decrypt-failed`,
    avec l'identifiant du fournisseur, jamais la configuration. Réenregistrer le fournisseur tel quel
    ne marche pas : `/api/auth/sso/register` refuse un identifiant déjà pris (422), et
    `/api/auth/sso/update-provider` ne met pas à jour une configuration qu'il ne sait pas lire (400).
    Il faut d'abord le retirer, puis l'enregistrer de nouveau sous le même identifiant. Deux voies, qui
    ne coûtent pas la même chose :
    - **par l'écran d'administration** (**Administration → Fournisseurs d'identité**, ou `DELETE
      /api/admin/identity-providers/<identifiant>`), ouvert à tout administrateur. Il ne supprime que
      la ligne de `sso_providers` : les comptes des personnes liés à ce fournisseur restent, et le
      fournisseur, enregistré de nouveau sous le même identifiant, les retrouve à leur connexion
      suivante. C'est la voie à préférer, à condition de garder le même émetteur. Avec un autre,
      ces comptes ne servent plus : une personne qui revient avec la même adresse est refusée
      (« account not linked »), et une identité qu'un ancien compte tient déjà, sous une autre
      adresse, est refusée par le code `account_issuer_conflict`, sans rien créer (#459 ; voir le
      guide de l'administrateur, « Retirer ou réenregistrer un fournisseur d'identité ») ;
    - **par `/api/auth/sso/delete-provider`**, que Better Auth réserve à l'administrateur qui a
      enregistré le fournisseur. Elle supprime en plus le lien entre ce fournisseur et le compte de
      chaque personne (la table `account`) ; le compte lui-même reste. Une fois le fournisseur
      enregistré de nouveau, toute personne qui avait déjà un compte est refusée à sa connexion
      suivante (« account not linked ») et ne retrouve pas son compte par ce fournisseur, même si
      celui-ci atteste son adresse (`email_verified`). C'est voulu : le plugin SSO d'Escouade ne
      croit pas cette attestation (`trustEmailVerified` n'est pas posé), sinon n'importe quel
      fournisseur enregistré qui l'affirmerait prendrait le compte existant de la même adresse. Ne
      prenez donc cette voie que pour un fournisseur dont personne n'a encore de compte.
- **Better Auth ne rend plus ces jetons au navigateur**, sauf l'id_token ProConnect dans l'adresse
  de déconnexion (`id_token_hint`). Deux routes de Better Auth les rendaient à la
  personne connectée : `/api/auth/get-access-token` (jeton d'accès et id_token) et
  `/api/auth/refresh-token` (les mêmes, et le jeton de rafraîchissement en clair). Elles répondent
  404. Ni l'application web, ni l'application de bureau, ni les agents ne les appelaient ; le serveur
  lit ces jetons lui-même. Une troisième, `/api/auth/account-info`, ne rendait pas de jeton, mais
  rafraîchissait le jeton d'accès et appelait le UserInfo du fournisseur à la demande de la personne
  connectée. Personne ne l'appelait non plus : elle répond 404 aussi (#345).
- **Se déconnecter fait oublier au navigateur ce qu'Escouade y a laissé.** La réponse de la
  déconnexion porte `Clear-Site-Data: "cache", "storage"`, pour l'adresse d'Escouade seulement :
  le cache HTTP, le stockage local (`localStorage`, `sessionStorage`, IndexedDB) et les service
  workers. Aucune autre réponse ne le porte.
  - Tout ce que l'application garde dans le navigateur part avec. Notamment (la liste n'est pas
    exhaustive) :
    - la trace de remise à zéro de chaque ordinateur de collègue IA
      (`openbot:computer-activity-wiped:`). Après la reconnexion, le volet de l'ordinateur réaffiche
      les commandes de la machine supprimée, que cette trace servait à masquer ;
    - le fil de la conversation directe avec un collègue IA : elle reprend sur un fil neuf après la
      reconnexion ;
    - un appel vocal pas encore enregistré ;
    - ce que garde l'onglet : une vérification par SMS en attente, une prise de contrôle en cours ;
    - des préférences d'affichage, qui reviennent à leur valeur par défaut (thème, langue, barre
      latérale) ;
    - des marques d'interface, dont ce qu'elles marquaient se présente de nouveau : l'invite des
      notifications, les points réguliers refusés, et l'introduction de l'enregistrement d'une tâche
      (« Faites-le une fois, vos collègues IA l'apprennent »).
  - Le navigateur ne l'applique que dans un contexte sûr : en https, ou sur `localhost`.
  - Toute déconnexion acceptée le porte, même sans session à fermer. Une déconnexion refusée
    (Recorders injoignables) n'efface rien : la personne reste connectée.
  - Le mode organisation (`OPENBOT_ORGANIZATION_AUTH_URL`) a sa propre déconnexion, qui ne l'envoie
    pas.
  - `"cache"` est gardé, bien que Chrome puisse retenir la réponse quelques secondes pour l'appliquer
    (bug Chromium 40233601) : quelques secondes de plus à la déconnexion valent l'effacement du cache
    sur un poste partagé. Firefox ne l'applique qu'à partir de la version 138 ; avant, seul
    `"storage"` s'y applique.
  - Pas `"cookies"` : cette directive efface les cookies de tout le domaine enregistré (par exemple
    `ministere.gouv.fr`), et fermerait les sessions des autres services de ce domaine. Le cookie de
    session d'Escouade, lui, est déjà effacé par la réponse.
- **Les écritures en attente de réseau (#1101).** Dès que le serveur accepte la déconnexion,
  même si le départ vers ProConnect attend, l'onglet écarte les réponses aux questions, les
  décisions de validation, les demandes de compte partagé et les modifications de conversations
  encore en pause dans TanStack Query. Cela couvre notamment la création et la suppression
  d'un sujet ou d'un groupe, les membres du groupe et la mise en file d'un message. La file
  vérifie la session avant l'envoi et au retour, même si la vue a changé. Un refus de
  déconnexion laisse les opérations reprendre une fois le réseau revenu.
  - Les questions et les validations encore affichées suivent la session qui a ouvert
    leur vue (#1120). Dès la fermeture de cette session, les listes, tableaux et cartes
    du fil ne permettent plus de répondre, d'écarter la question ou de confirmer un
    choix. Cela vaut aussi pour les réponses libres des conversations individuelles et
    des groupes, les questionnaires, les fenêtres de réponse ouvertes et les décisions
    de compte partagé. Une relecture en échec ne rend pas ces commandes disponibles
    pendant le départ vers ProConnect. Si la page reste ouverte après la déconnexion,
    même un tableau rouvert attend la confirmation du compte par `/api/me`. Le navigateur
    vide le cache des validations à la fermeture puis avant la reprise pour écarter les
    lectures tardives.
    Après reconnexion sur la même page, les questions sont relues sans reprendre
    les champs de la session précédente.
  - Une requête déjà transmise peut aboutir côté serveur. Sa réponse tardive ne ferme pas une
    question du compte suivant et ne relance pas le collègue IA dans son fil. Cette protection
    ne supprime pas les messages déjà enregistrés sur le serveur et ne couvre pas toutes les
    écritures de l'application.
  - Quand le navigateur le permet, les autres onglets de même origine reçoivent par
    `BroadcastChannel` un signal sans identifiant ni texte de la personne. Les onglets
    connectés ferment leur file et chargent la page de connexion. Le même nettoyage a lieu
    si `/api/me` ne reconnaît plus la personne ou indique un autre compte. Chaque onglet
    oublie aussi les premiers messages encore en mémoire et les créations de sujet en attente.
    Une déconnexion elle-même en pause ne ferme pas le compte suivant.
    Si un autre compte est reconnu pendant la déconnexion, Escouade retire l'ancien
    écran avant de relire la session sur la page de connexion. Une réponse tardive
    ne déclenche pas le départ vers le fournisseur du compte précédent.
    Un onglet suspendu ou privé du signal peut ignorer le changement jusqu'à cette
    relecture. Une requête partie avant réception du signal reste soumise aux contrôles
    du serveur.
  - Vérifications avec comptes fictifs et requêtes interceptées dans
    `app/tests/questions-session.test.tsx`, `app/tests/question-answer-streams.test.tsx`,
    `app/tests/groupe-hors-ligne.test.tsx`, `app/tests/session-ecritures.test.ts`
    et, pour deux onglets Chromium, `app/tests/session-ecritures-navigateur.test.ts`.
- **Seul ProConnect envoie le navigateur chez lui à la déconnexion.** Okta a une adresse de
  déconnexion, que la configuration écarte (`disableProviderLogout`) ; Google et Microsoft n'en ont pas
  dans Better Auth 1.7.1. Un test configure les quatre et vérifie que seul ProConnect rend une adresse :
  une montée de version de Better Auth qui en donnerait une à un autre le fait échouer. Une personne
  venue par un fournisseur SSO enregistré n'est pas envoyée chez lui non plus, même s'il publie une
  adresse de déconnexion : Better Auth ne la cherche que parmi les fournisseurs configurés, où les
  fournisseurs SSO ne sont pas. Un test le vérifie, avec et sans SCIM (#345).
- **Seule une session ouverte par ProConnect part chez ProConnect** (#324). Better Auth 1.7.1 ne
  retient pas le fournisseur d'une session : sa déconnexion suit la première adresse trouvée parmi les
  comptes de la personne. Escouade l'écrit donc sur la session, à sa création (colonne
  `sessions.sign_in_provider`, migration `0095_fournisseur_session`).
  - Valeurs : `proconnect`, `okta`, `google`, `microsoft`, ou `sso-oidc:<id>` / `sso-saml:<id>` pour
    un fournisseur SSO enregistré. Un fournisseur SSO enregistré sous le nom `proconnect` ne passe
    donc pas pour ProConnect. Le champ ne vient jamais d'une requête : `/update-session` le refuse.
  - L'adresse de déconnexion n'est suivie que si la session a été ouverte par ProConnect, et
    seulement si elle est chez ProConnect (même origine que sa découverte). Sinon la réponse est
    celle d'une déconnexion sans fournisseur : `{ success: true }`, sans `Location`. Une personne liée
    à ProConnect et à Okta, connectée par Okta, ne part pas chez ProConnect : un test le vérifie.
  - Le contrôle de l'origine suppose que ProConnect publie `end_session_endpoint` sur l'hôte de
    `PROCONNECT_DOMAIN`. C'est le cas des découvertes d'intégration et de production sur Internet
    (vérifié le 7 décembre 2026), **pas vérifié pour le RIE**. Si ce n'était pas le cas, les sessions
    ProConnect ne partiraient plus chez ProConnect, et le journal du serveur le dirait à chaque
    déconnexion (`provider-logout-outside-proconnect`, avec l'origine trouvée et l'origine attendue,
    jamais l'adresse entière ni l'id_token). À vérifier à l'ouverture d'une installation sur le RIE.
  - **Colonne vide** : une session ouverte avant cette migration, ou par une réplique d'avant elle
    pendant un déploiement progressif. Sa déconnexion fait comme avant : chez ProConnect si la personne y a un
    compte. C'est le choix le plus sûr quand on ne sait pas. Partir à tort coûte un détour par
    ProConnect, et la fermeture d'une session ProConnect peut-être déjà fermée. Ne pas partir à tort
    laisse, sur un poste partagé, une session ProConnect ouverte : la personne suivante entrerait
    sans mot de passe, ici ou dans un autre service branché sur ProConnect. `Clear-Site-Data`
    n'atteint pas les cookies de ProConnect. Ces sessions disparaissent à leur déconnexion, ou après
    une semaine sans usage.
- **Limites de la déconnexion ProConnect.**
  - Better Auth garde un seul id_token par compte : celui de la dernière connexion. Une personne
    connectée par ProConnect dans deux navigateurs qui se déconnecte du premier envoie l'id_token du
    second (même `sub`, même client). **Non mesuré** : il faut un compte de test ProConnect en
    intégration. À mesurer avec lui : ProConnect ferme-t-il la session du premier navigateur,
    refuse-t-il la déconnexion, ou demande-t-il une confirmation ?
  - Si la page n'a pas rejoint ProConnect au bout de dix secondes (départ bloqué par le navigateur, une
    extension ou une politique), l'application va à sa page de connexion : la session d'Escouade est
    fermée, celle de ProConnect reste ouverte.

## Les valeurs chiffrées et leur place

**La règle** (#357, #363) : une valeur chiffrée par `KEY_ENCRYPTION_KEY` au nouveau format (`"version": 2`)
ne se lit qu'à la place où elle a été chiffrée. La place (la table, le champ et ce qui désigne la
ligne) entre dans le calcul d'AES-GCM comme données associées, sans être écrite dans l'enveloppe :
le serveur la redonne depuis la ligne qu'il lit. Une enveloppe de version 2 recopiée dans une autre
ligne, un autre champ ou une autre table ne se déchiffre plus, même sous la bonne clé. Avant #357,
quelqu'un qui pouvait écrire en base (injection SQL, identifiant de base fuité, sauvegarde
restaurée) sans connaître la clé pouvait y faire déchiffrer un secret ailleurs que là où il avait
été chiffré. Par exemple, l'enveloppe d'un jeton du coffre posée dans la configuration d'un
fournisseur SSO : une simple demande de connexion par ce fournisseur la faisait déchiffrer, et le
journal du plugin SSO en citait le texte.

**Déploiement en deux temps.** L'image d'avant #357 ne lit pas la version 2. Premier temps,
v0.2.11 (#357) : elle lit les deux formats et écrit encore l'ancien (`"version": 1`, sans place).
Second temps, depuis #363 : chaque écriture est en version 2 (`ENVELOPE_WRITE_VERSION`,
`server/src/credentials.ts`), livrée seule. Revenir à v0.2.11 reste sûr, sans restaurer de
sauvegarde : elle lit la version 2 à sa place. Revenir plus loin demande de restaurer la sauvegarde
faite juste avant le déploiement. Une valeur réécrite en version 2 ne se lit plus qu'à sa place ;
ce qui reste lisible en version 1 jusqu'au retrait de cette lecture est dit plus bas.

| Ce qui est chiffré | Où | Sa place |
|---|---|---|
| Le coffre : clés de modèle, clés des agents externes, jetons et clients OAuth des connecteurs, jetons GitHub, secrets des déclencheurs et des liaisons GitHub (webhooks), accès à la messagerie | `credentials.encrypted_value` | l'id de la ligne, tiré avant l'écriture. Une rotation écrit une nouvelle ligne, chiffrée pour son propre id : l'enveloppe d'une ligne révoquée, recopiée dans la ligne vivante de la même clé, est refusée. |
| La configuration d'un fournisseur SSO (secret client, clé privée SAML) | `sso_providers.oidc_config`, `saml_config` | l'identifiant du fournisseur (`provider_id`) et la colonne |
| Les mots de passe enregistrés | `saved_logins.encrypted_password` | la personne, le site et l'identifiant : la clé unique de la ligne. Enregistrer de nouveau le même identifiant réécrit la ligne en gardant son id, que le serveur ne connaît pas avant l'écriture. |
| La session d'organisation que garde un Recorder (mode organisation) | `recorder_connect_codes.organization_session`, puis `recorder_connections.organization_session` | la personne : la valeur passe du code à la connexion qu'il ouvre, pour la même personne |
| Les valeurs scellées qui voyagent dans une adresse (état d'une liaison GitHub ou d'une connexion OAuth) | aucune ligne | leur usage, déjà séparé par une clé dérivée de son étiquette |

Ne sont pas des enveloppes, et rien ne s'y déchiffre : les signatures tirées de la même clé
(assertions des exécutions et des relais, Web Bot Auth) et l'empreinte des identifiants de la
télémétrie produit. Ne relèvent pas de `KEY_ENCRYPTION_KEY` : les jetons d'accès, de
rafraîchissement et l'id_token des comptes (`accounts`), chiffrés par Better Auth sous
`BETTER_AUTH_SECRET` (voir [Les jetons de connexion et la
déconnexion](#les-jetons-de-connexion-et-la-déconnexion)). Leur format ne lie pas un jeton à son
compte : recopié dans la ligne d'un autre compte, il s'y déchiffre encore. C'est hors de #357.

- **Les installations en service.** Les enveloppes de version 1, écrites jusqu'à v0.2.11, n'ont
  pas de place. Elles se lisent toujours, sans migration. Depuis #363, chaque valeur est réécrite
  en version 2, liée à sa place, à sa prochaine écriture :
  - une configuration SSO, au verrou que pose la connexion suivante par ce fournisseur, ou à
    `/api/auth/sso/update-provider`, même du seul domaine ;
  - une valeur du coffre, à sa prochaine rotation : nouvelle clé posée par l'administrateur ou
    reconnexion d'une personne (une nouvelle ligne, chiffrée pour son id), jeton que le fournisseur
    fait tourner (la même ligne) ;
  - un mot de passe, quand la personne l'enregistre de nouveau ;
  - une session d'organisation, à la prochaine connexion du Recorder ;
  - une valeur scellée, à chaque scellement. Celle qu'une version précédente a scellée, en route
    dans une adresse pendant le déploiement, s'ouvre encore.
  Une valeur qu'on ne réécrit jamais reste à l'ancien format : une clé de modèle posée une fois, le
  client OAuth d'un connecteur qu'on n'enregistre pas de nouveau, un secret qu'on ne change pas. Le
  script de rechiffrement (étape 3, [plus bas](#rechiffrer-ce-qui-reste-en-version-1)) les reprend.
- **Ce que la lecture de l'ancien format laisse ouvert.** Tant qu'elle existe, une enveloppe de
  version 1 se recopie ailleurs et s'y déchiffre, comme avant #357 : celle d'une valeur pas encore
  réécrite, celle que garde la ligne révoquée qu'une rotation laisse dans le coffre, ou celle d'une
  ancienne sauvegarde. Depuis #363, aucune n'est plus écrite, mais celles-là restent jusqu'au
  passage du script de rechiffrement, lignes révoquées comprises (#390), et une ancienne sauvegarde
  les garde : la porte ne se ferme pour de bon qu'au retrait de cette lecture (étape 5 plus bas).
  Hors SSO, rien ne la garde : le jeton d'un connecteur à l'ancien format, recopié dans la ligne
  vivante d'une autre clé du coffre, s'y lit. La seule garde
  ajoutée est du côté SSO : ce qui se déchiffre n'arrive au plugin que s'il a la forme d'une
  configuration (un objet JSON, et pour OIDC un `clientId`). Un jeton d'accès ou une clé de modèle
  recopiés dans `oidc_config` ne sont donc ni rendus au plugin ni cités par son journal. Deux valeurs
  passent cette garde, parce qu'elles ont la forme qu'elle exige :
  - la configuration OIDC d'un autre fournisseur, qui se lit comme celle de ce fournisseur ;
  - **le client OAuth d'un connecteur** (`mcp_oauth_client`), rangé dans le coffre sous la forme
    `{"clientId": …, "clientSecret": …}`. Recopié dans `oidc_config`, la connexion part vers le
    fournisseur de la ligne avec le `client_id` du connecteur, et au retour le serveur envoie le
    secret de ce client au point de jetons de ce fournisseur.
  **Pour SAML, la garde ne demande qu'un objet JSON** : toute valeur du coffre rangée en objet, à
  l'ancien format, la passe, par exemple le client OAuth d'un connecteur ou le jeton d'une liaison
  GitHub recopiés dans `saml_config`. Le plugin la refuse alors (400, `idpMetadata.entityID`
  manquant), sans la citer ni dans son journal ni dans sa réponse (testé, #363).
  La garde ne peut pas distinguer ces valeurs d'une configuration : elle ne voit que leur forme. Ce
  n'est pas une régression, rien ne gardait cette porte avant #357, et elle ne se ferme qu'au
  retrait de la lecture de la version 1. Une enveloppe de version 2 dont on réécrit la version en 1
  ne se lit pas : son étiquette a été calculée avec sa place.
- **Quand retirer cette lecture.** Quand plus aucune enveloppe de version 1 ne reste, et dans cet
  ordre, une version après l'autre :
  1. **Franchie : v0.2.11 (#357)** lit les deux formats et écrit la version 1. Y revenir depuis une
     version plus récente est sûr.
  2. **Franchie : #363** écrit la version 2, livrée seule. Sauvegarde de la base juste avant de la
     déployer : à partir d'elle, on ne revient pas plus loin que v0.2.11 sans la restaurer. Chaque
     valeur passe en version 2 à sa prochaine écriture.
  3. **Un passage rechiffre les valeurs restées en version 1** (#390), avec la clé : un script de
     l'exploitant, `server/scripts/rechiffrer-v1.ts`, puisque SQL ne sait pas chiffrer sans elle. Il
     ne demande aucune migration. Voir [Rechiffrer ce qui reste en version
     1](#rechiffrer-ce-qui-reste-en-version-1).
  4. **La requête ci-dessous rend 0 enveloppe de version 1 partout**, et l'exploitant accepte
     qu'une sauvegarde antérieure ne se restaure plus sans repasser le script.
  5. **Une dernière PR retire la lecture de la version 1** (la branche `version === 1` de
     `decryptSecret`, `server/src/credentials.ts`).
- **Ce que dit le journal.** Une configuration SSO que le serveur ne lit pas à sa place est laissée
  de côté : la connexion par ce fournisseur échoue. La ligne de journal ne cite rien de déchiffré :
  `sso-config-decrypt-failed`, avec l'identifiant du fournisseur et une raison, `decrypt-failed`
  (enveloppe d'une autre place, ou clé changée), `not-a-config`, `overwritten-bound` ou `no-place`
  (une ligne lue sans le fournisseur qu'elle désigne). Une valeur du coffre, un mot de passe ou une
  session de version 2 déplacés font échouer l'appel qui s'en servait, sans la valeur. Le mot de
  passe n'est pas tapé, et rien ne part chez l'organisation. L'échec n'est pas inscrit au registre
  comme un refus, et la connexion du Recorder n'est pas fermée, comme après un changement de clé.
- **Compter les enveloppes de chaque format, sans afficher de valeur.** La requête ne rend que des
  comptes et des versions. Une valeur qui n'est pas du JSON est comptée sans être recopiée (`IS
  JSON`, Postgres 16 ou plus). Depuis #390, elle compte aussi les lignes révoquées : celles du
  coffre à part, parce que leur enveloppe se recopiait encore, et les codes de connexion du
  Recorder, qui gardent la même session que la connexion qu'ils ouvrent.

  ```sql
  with valeurs(place, valeur) as (
    select case when revoked_at is null then 'credentials.encrypted_value'
        else 'credentials.encrypted_value (lignes révoquées)' end, encrypted_value
      from credentials
    union all select 'sso_providers.oidc_config', oidc_config from sso_providers
    union all select 'sso_providers.saml_config', saml_config from sso_providers
    union all select 'saved_logins.encrypted_password', encrypted_password from saved_logins
    union all select 'recorder_connect_codes.organization_session', organization_session
      from recorder_connect_codes
    union all select 'recorder_connections.organization_session', organization_session
      from recorder_connections
  )
  select place,
    case when valeur is null then '(vide)'
      when valeur is not json object then '(pas une enveloppe)'
      when valeur::jsonb ->> 'version' = '1' then 'version 1, sans place'
      when valeur::jsonb ->> 'version' = '2' then 'version 2, liée à sa place'
      else '(en clair, ou autre)' end as format,
    count(*)
  from valeurs group by 1, 2 order by 1, 2;
  ```

### Rechiffrer ce qui reste en version 1

L'étape 3 (#390). Un script du serveur, lancé par l'exploitant, relit chaque valeur encore en
version 1 avec `KEY_ENCRYPTION_KEY`, et la réécrit en version 2, liée à la place où il la trouve :
le coffre (lignes révoquées comprises), la configuration des fournisseurs SSO, les mots de passe
enregistrés, la session d'organisation des codes et des connexions du Recorder. Il lit
`DATABASE_URL` et `KEY_ENCRYPTION_KEY`, ceux du serveur, et ne demande aucune migration. D'abord à
l'essai, qui relit et compte sans rien écrire, puis pour de bon :

```bash
cd server
bun --env-file=../.env scripts/rechiffrer-v1.ts --essai
bun --env-file=../.env scripts/rechiffrer-v1.ts
```

Avec la composition Docker, le script est dans l'image du serveur, qui a déjà les deux variables :
`docker compose exec -T -w /app/server server bun scripts/rechiffrer-v1.ts --essai`, puis la même
commande sans `--essai`.

- **Avant.** Une sauvegarde de la base. Le script ne change que le format d'une valeur, jamais ce
  qu'elle contient, mais une valeur réécrite en version 2 ne se lit plus par une image d'avant
  v0.2.11, comme après #363.
- **Pendant.** Le serveur peut tourner. Chaque valeur s'écrit seule, et seulement si sa colonne
  garde encore la valeur lue : une valeur que le serveur a réécrite entre la lecture et l'écriture
  reste la sienne (« changée entre-temps »). Deux passages en même temps ne réécrivent pas deux fois
  la même valeur. La date de mise à jour des lignes ne change pas.
- **Ce qu'il dit.** Une ligne par table et par champ : combien de valeurs il a réécrites (« à
  réécrire », à l'essai), combien étaient déjà en version 2, et ce qu'il a laissé. Il ne montre
  jamais une valeur, une enveloppe ni la clé. Une valeur laissée en version 1 est nommée par sa
  place, sa ligne (`id=…`, `provider_id=…` ou `code_hash=…`) et un code, et le passage continue :
  - `decrypt-failed` : elle ne se déchiffre pas sous cette clé (une clé changée depuis, ou une autre
    clé donnée au script ; sous une mauvaise clé, rien n'est écrit) ;
  - `not-a-config`, `overwritten-without-own-secret`, `overwritten-saml` : une configuration SSO
    que le serveur ne lit pas non plus (voir « Ce que dit le journal », plus haut). Elle reste
    telle quelle : la rechiffrer pour ce fournisseur y lierait pour de bon ce qu'on y a recopié.
    Retirer le fournisseur, puis l'enregistrer de nouveau ;
  - `write-failed` suivi du code SQLSTATE : la base a refusé l'écriture. Le message du pilote n'est
    pas cité, parce qu'il peut porter une valeur.

  Il sort avec 0 quand rien n'est laissé ; 1 quand une valeur est laissée, ou quand la lecture d'une
  table échoue (il s'arrête alors, en la nommant avec son code, et ce qu'il a déjà réécrit l'est) ;
  2 quand il ne peut pas partir (variable absente, clé qui n'a pas la forme de celle du serveur,
  option inconnue).
- **Ensuite.** Une seconde passe ne réécrit rien. La requête de comptage, plus haut, ne doit plus
  rendre de version 1 que pour les valeurs laissées. Chacune se règle à la main (une clé du coffre
  posée de nouveau, un fournisseur enregistré de nouveau), ou se perd au retrait de la lecture de la
  version 1 (étape 5). Une sauvegarde antérieure au passage garde ses valeurs de version 1 :
  restaurée, elle demande de repasser le script.
- **Ce qu'il ne peut pas savoir.** Une enveloppe de version 1 n'a pas de place : le script ne peut
  pas savoir si elle a été chiffrée pour la ligne où il la trouve. Il la lie à cette ligne, comme le
  fait la prochaine écriture du serveur depuis #363. Une enveloppe recopiée ailleurs avant le
  passage y serait donc liée. La garde de forme des configurations SSO s'applique comme à la
  lecture.
- **Les lignes révoquées du coffre** sont rechiffrées aussi, et comptées à part (« lignes
  révoquées ») : c'est le choix qui ne supprime rien. Liée à son id, l'enveloppe d'une ligne
  révoquée ne s'ouvre plus dans la ligne vivante de la même clé, même avant le retrait de la
  lecture de la version 1. Les vider plutôt, puisqu'une ligne révoquée n'a plus besoin de son
  secret, reste à décider (#390).
- Les valeurs scellées qui voyagent dans une adresse n'ont pas de ligne : le script n'a rien à y
  reprendre.

Le détail des règles est dans `server/src/rechiffrement-v1.ts`. Testé contre une vraie base
(`server/tests/rechiffrement-v1.integration.test.ts`), banc de mutants
`server/scripts/mutants-rechiffrement-v1.ts`.

## Une conversation supprimée

Supprimer une conversation la masque, sans l'effacer (#770). La route
(`DELETE /api/channels/:channelId`) ne pose que la date de suppression (`channels.deleted_at`,
`softDelete` de `server/src/channels/routes.ts`). Les écrans et les routes des conversations (la
liste, la lecture, les pièces jointes, la file des messages) l'écartent ensuite, pour tous ses
membres. Aucun balayage ne l'efface plus tard, et aucune durée ne s'applique : ce qui suit reste en
base tant que l'exploitant ne l'efface pas lui-même, et dans chaque sauvegarde selon sa propre
conservation.

- **Reste en base, sans durée** (les tables principales ; toutes celles qui suivent la conversation
  ou ses fils par une clé en cascade restent, puisque rien n'est effacé) :
  - la conversation : son titre, l'aperçu de son dernier message, ses membres et ses collègues IA
    (`channels`, `channel_memberships`, `channel_agents`). À plusieurs personnes, l'aperçu ne reçoit
    que ce que tout le groupe peut lire, sinon une phrase fixe. Un aperçu enregistré avant cette
    règle, ou quand la personne était seule dans le groupe, reste en base, et la liste ne le montre à
    personne. Un titre du modèle reste en base et n'est pas montré à plusieurs ;
  - le fil de chaque membre, et dans un groupe celui de chaque collègue IA pour chaque membre : les
    messages et les événements des tours (`local_threads`, `local_thread_runs`, reliés par
    `channel_threads` et `group_bot_threads`), et les messages du groupe (`group_messages`) ;
  - les pièces jointes, octets compris (`attachments`) ;
  - les messages écrits pendant un tour et pas encore partis (`queued_messages`). Leurs clés
    étrangères en cascade ne jouent qu'à un effacement réel de la conversation
    (`server/drizzle/0102_file_des_messages.sql`), qui n'arrive pas ;
  - la transcription et le résumé d'un appel vocal (`voice_sessions`) ;
  - les réactions des collègues IA (`message_reactions`), les documents de Docs lus dans un sujet
    (`thread_docs_reads`, sans leur texte), la tâche dont c'est la conversation (`bot_tasks`), et
    les messages reçus ou envoyés par une messagerie reliée (`delivery_inbox`, `delivery_outbox`) ;
  - les analyses de l'apprentissage (`apprentissage_analyses`, sans texte de la conversation).
    Elles comptent encore dans les plafonds du jour, mais une conversation supprimée n'est plus
    analysée (`server/src/apprentissage/store.ts`). Une compétence proposée d'après elle garde sa
    propre règle : son texte s'efface 30 jours après la décision de la personne ;
  - les lignes du registre qui la concernent, jusqu'à leur purge (`AUDIT_RETENTION_DAYS`, voir
    [Le registre d'audit](#le-registre-daudit)).
- **Effacé :** les fils des sous-agents et des consultations lancés dans la conversation, avec les
  événements de leurs tours (`purgeConversationSubthreads` de `server/src/channels/subthreads.ts` ;
  `local_thread_runs` suit en cascade). Un sous-agent qui finit après la suppression voit son fil
  effacé à sa fin (`subagentGuard`). Si l'effacement échoue, la conversation reste supprimée, et le
  journal du serveur porte `subthread-purge-failed`.

Pour le registre des traitements, une conversation supprimée est donc conservée sans limite en
base, puis aussi longtemps que la dernière sauvegarde qui la contient. Un effacement réel après un délai est proposé dans la spec
26, pas encore adoptée (#765) ; la durée à retenir est une décision qui n'est pas prise.

## Sauvegardes de la base d'Escouade

- Validez la destination, les personnes habilitées, la durée de conservation et l'expiration
  des versions. La [procédure PostgreSQL](../deployment.md#sauvegarder-et-restaurer-la-base)
  propose une copie quotidienne chiffrée hors de l'hôte et une conservation de 30 jours.
  L'exploitant organise la planification, les alertes et les essais de reprise.
- Vérifiez que la perte de l'hôte ne prive pas l'équipe de la clé privée age ni de
  `KEY_ENCRYPTION_KEY`. Gardez-les séparément et hors des archives. Une copie contient
  aussi des données lisibles après déchiffrement de l'archive, notamment les conversations.
- Exigez un essai sur base vide. Vérifiez le registre et ses droits, le cloisonnement des
  comptes, la lecture du fil témoin et le déchiffrement de la valeur fictive. Consignez
  les écarts et le délai mesuré. Contrôlez séparément la récupération des fichiers de
  travail et des données des applications connectées.

## Ce qu'il faut vérifier soi-même

- Les règles d'action du déploiement (**Administration → Règles d'action**) : partir de `dry-run`, lire le registre,
  puis passer en `enforce`. La politique livrée autorise tout (`allow: ["true"]`).
- Les catégories d'actions sensibles rouvertes (**Administration → Validations**, « Actions soumises
  à validation ») : une catégorie réglée sur « Les membres choisissent » laisse chaque membre
  l'autoriser pour une conversation ou toujours. Toute autre valeur que « Demander à chaque fois
  (par défaut) » est une décision de l'administrateur, inscrite au registre.
- Les domaines admis à la connexion (`SIGNIN_ALLOWED_EMAIL_DOMAINS`), et, pour une instance qui
  n'ouvre qu'à un service, la liste des adresses admises (`SIGNIN_ALLOWED_EMAILS`), tenue à jour
  avec les arrivées et les départs. Retirer une adresse ne ferme pas une session déjà ouverte :
  retirer aussi l'accès de la personne dans **Administration → Personnes**.
- Le fournisseur d'ordinateur retenu. Sur une instance à services, le superviseur
  (`COMPUTER_SUPERVISOR_URL`) donne un poste à chaque personne. L'instance peut aussi démarrer
  sans ordinateur. En mode `OPENBOT_SERVICES=instance`, consigner l'acceptation d'un seul poste
  pour tout le monde si `OPENBOT_SHARED_COMPUTER=true` est posée.
- Les collègues IA « Isolé » publics. En mode historique, les comptes connectés sur leur poste
  sont partagés entre leurs utilisateurs. Sur une instance à services, chacun travaille sur son poste.
- Sur une instance à services, avant de l'ouvrir à un service de plus : [l'essai à deux
  comptes](#lessai-à-deux-comptes-avant-louverture), sans écart, et son relevé rangé hors de ce
  dépôt.
- `AUDIT_RETENTION_DAYS` : la durée de conservation du registre, fixée selon la politique d'archivage
  de l'organisation. Non posée, le registre est conservé sans limite ; posée, la purge supprime les
  lignes plus anciennes. Sur un registre protégé, la purge garde au moins la durée écrite à la
  protection, que l'application ne peut pas raccourcir.
- Le registre protégé contre le compte de l'application (#549) : **Administration → Registre**,
  section « Intégrité du registre », dit « Protégé contre le compte de l'application », et le
  journal du démarrage ne porte pas `registre-non-protege`. Puis le vérifier sans l'application,
  sous son compte, avec les commandes de [Protéger le registre](#protéger-le-registre). Un
  superutilisateur passe outre toute protection : `DATABASE_URL` ne doit pas en nommer un.
- Un export du registre remis à un tiers : son empreinte (`sha256sum`) est celle de la ligne
  `audit.exported` de cet export, avec `complete: true`.
- Les consignes de la relecture automatique, enregistrées ou retirées : les lignes
  `approval.guidance_changed` du registre (filtre « Type » → « Paramètres des validations », #1643).
  Une consigne qui vise un sujet plutôt qu'une sorte d'action renseigne les administrateurs
  sur les actions des autres (#679, [Le registre d'audit](#le-registre-daudit)).
- La conservation des conversations supprimées : masquées, pas effacées, gardées en base sans durée,
  et dans chaque sauvegarde selon sa propre conservation (#770). À inscrire au registre des
  traitements : voir [Une conversation supprimée](#une-conversation-supprimée).
- `KEY_ENCRYPTION_KEY` : générée pour ce déploiement, gardée hors de la base et de ses sauvegardes
  (qui détient les deux lit le coffre), et copiée en lieu sûr (sans elle, le coffre est illisible).
- `BETTER_AUTH_SECRET` : généré pour ce déploiement (`openssl rand -base64 32`), gardé comme
  `KEY_ENCRYPTION_KEY` ; il signe les sessions et chiffre les jetons du fournisseur d'identité
  (voir [Les jetons de connexion et la déconnexion](#les-jetons-de-connexion-et-la-déconnexion)).
- La politique réseau des postes des collègues IA (sorties autorisées), décrite dans
  `docs/configuration.md` : par défaut une liste vide, aucun site joint. Dans **Administration →
  Ordinateurs → Réseau**, la ligne Organisation dit « Aucune politique : les ordinateurs des
  collègues IA ne joignent aucun site » tant qu'aucune liste n'est posée ; chaque site ajouté, chaque
  politique de groupe et un éventuel « Autoriser tout accès au réseau » sont des ouvertures à relire.
- Le plafond réseau des ordinateurs, dans la composition avec le serveur dedans (#550) :
  - `SORTIE_HOTES` : chaque hôte nommé, et `*`, sont des ouvertures du déploiement à relire. Chaque
    adresse ou plage privée écrite l'est plus encore : elle ouvre chacune de ses adresses à tous les
    ordinateurs, à leur terminal compris, qui joint `sortie` sans passer par la liste de l'écran. Une
    plage qui couvre les réseaux de la composition (`172.16.0.0/12`, ou `10.0.0.0/8` sur un démon
    dont les réseaux sont en 10.x) leur rouvre le superviseur et sa socket Docker, les agents, SPIRE
    et l'hôte Docker, et « ni accès à l'hôte » ne tient plus. Attendu : des adresses seules, chacune
    avec son port (`172.20.0.5:8000`) ;
  - `docker network inspect <COMPUTER_NAMESPACE>-ordinateurs` montre `"Internal": true`,
    `"EnableIPv6": false`, les options `com.docker.network.bridge.gateway_mode_ipv4` et
    `com.docker.network.bridge.gateway_mode_ipv6` à `isolated`, et aucune passerelle dans aucune
    entrée d'`IPAM.Config` (Docker Engine 28 ou plus) ;
  - `COMPUTER_NETWORK` n'est pas écrit dans `.env`, et le journal du superviseur ne porte pas
    `computer-network-outside-closed` ;
  - `docker compose logs sortie` montre ce qui est admis, et chaque refus.

  Dans l'installation d'essai et l'image tout-en-un, que le réseau ne ferme pas, le terminal se ferme
  par une règle de sortie de l'hôte ou de la plateforme, ou par une règle d'action.
- La liste `MCP_ALLOWED_HOSTS` : chaque hôte nommé est un serveur MCP interne que vous acceptez.
- L'absence de variables `COMPOSIO_*`, `ARCADE_*` et `OPENBOT_INBOUND_EMAIL_*` dans l'environnement.
- Chaque variable qui ouvre un flux du tableau ci-dessus : `OPENBOT_MODEL_CAPABILITIES_URL`,
  `OPENBOT_GENERATIVE_UI`, `OPENBOT_GENERATIVE_UI_HTML`, `OPENBOT_SANDBOXED_COMPONENTS`,
  `OPENBOT_BROWSER_DICTATION`, `OPENBOT_WEB_RESEARCH_VENDORS`, `SEARXNG_URL`, `OPENBOT_PUBLIC_SOURCES`,
  `PISTE_CLIENT_ID`, `PISTE_CLIENT_SECRET`, `PISTE_ENVIRONMENT`,
  `OPENBOT_EXPO_PUSH`, `VOICE_*`, `MICROSOFT_365_TENANT_ID` (à défaut `MICROSOFT_OAUTH_TENANT_ID`),
  `LASUITE_DOCS_URL`, `LASUITE_DRIVE_URL`, `LASUITE_DRIVE_STORAGE_URL`, `LASUITE_OIDC_*` et
  `LASUITE_GRIST_*`. Pour `SEARXNG_URL`, la liste des
  moteurs de l'instance (`settings.yml`) dit où partent les requêtes.
- `OPENAI_BASE_URL` (ou `ANTHROPIC_BASE_URL`) nomme bien le fournisseur retenu : c'est la seule
  adresse où partent les conversations. Une clé posée sans elle refuse le démarrage ; une clé du
  coffre sans elle est ignorée, et le journal du démarrage le dit
  (`model-credential-without-address`).
- `MODELES_EN_UE=exige` est posée si aucun modèle ne doit être servi hors de l'Union européenne
  (le profil souverain la pose), et chaque hôte de `MODELES_HOTES_UE` est bien servi dans l'Union
  européenne : Escouade croit la déclaration sans la vérifier. **Une adresse locale ou privée
  déclarée (une passerelle, un relais, un service du réseau interne) ne relaie rien hors de l'Union
  européenne** : ce qui sort d'un hôte déclaré reste sous la responsabilité de l'exploitant, et
  Escouade ne peut pas le voir. Vérifiez la configuration de la passerelle et ce que le DNS du
  déploiement résout pour un nom sans point ou un service `ExternalName`. L'instance elle-même est
  hébergée dans l'Union européenne. **Administration → Fournisseurs**, section « Lieu de service »,
  montre ce que le serveur a lu (#589, [Le lieu de service des
  modèles](#le-lieu-de-service-des-modèles)).
- `MODELES_EN_UE` ne ferme pas la recherche web par Parallel, Exa ou Firecrawl, qui ne sont pas des
  modèles : `OPENBOT_WEB_RESEARCH_VENDORS` est vide si rien ne doit partir hors de l'Union
  européenne.
- Les connecteurs déjà présents (**Administration → Applications**) : un connecteur de recherche web
  dont le fournisseur n'est pas nommé est inerte ; le retirer s'il n'est pas voulu.
- Les fournisseurs d'identité SAML ou OIDC enregistrés, et leurs mises à jour au registre
  (`identity_provider.registered`, `identity_provider.updated`, `identity_provider.removed`).
- Les enveloppes encore à l'ancien format, sans place : la requête de [Les valeurs chiffrées et leur
  place](#les-valeurs-chiffrées-et-leur-place).
- Les collègues IA dont l'agent est à une adresse externe : chacun doit appartenir à un
  administrateur. Ceux qu'une autre personne a créés avant cette règle, ou qu'un import a écrits
  directement en base, restent en base mais **sont refusés à chaque lancement** : la personne lit
  « … ne peut pas être lancé : son adresse est externe… » et le registre note la tentative
  (`bot.external_endpoint_refused`, `attempted: "run"`). Aucune migration n'est nécessaire : la règle
  lit le rôle du propriétaire à chaque chargement, et un administrateur qui perd son rôle voit les
  siens refusés au lancement suivant. Pour en remettre un en service, un administrateur le recrée à
  son nom avec la même adresse, puis le partage. Le registre, filtré sur
  `bot.external_endpoint_refused`, montre chaque tentative refusée et le collègue IA en cause.
- Pour Microsoft 365 : l'inscription Entra (locataire unique, permissions déléguées seules, pas de
  `Mail.Send`), la date d'expiration du secret, et `MICROSOFT_365_TENANT_ID`.
- Pour Docs : côté Docs, `OIDC_RS_ALLOWED_AUDIENCES` limité au client d'Escouade, et
  `document_access` et `document_invitation` fermés dans `EXTERNAL_API`. `partial_update`, si elle
  est ouverte (#637), permet au client admis de changer le titre et l'extrait (`excerpt`) de tout
  document que la personne peut modifier ; elle ne change ni son contenu, ni ses accès, ni son lien
  (Docs v6.1.1, `DocumentSerializer`). Escouade ne l'emploie que pour le titre du document qu'elle
  vient de créer, dans le même appel validé.
- Pour Grist :
  - `docker inspect` sur le conteneur de Grist : runtime `runc`, `CapDrop` à `ALL`, `CapAdd` réduit
    aux cinq capacités du démarrage, `no-new-privileges:true`, `GRIST_PERSONAL_ORGS=false` ; son
    journal contient `gvisor check ok` ; pas de `COMPOSE_FILE` dans `.env`, pas de
    `compose.override.yaml` hors dépannage ; avec un proxy en conteneur, `COMPOSE_FILE` vaut
    `compose.yaml:proxy.yaml` dans l'environnement des commandes et de la ligne cron, rien d'autre ;
  - `GRIST_ECOUTE` sur `127.0.0.1`, ou sur une adresse que seul le proxy TLS joint : sinon le proxy,
    qui ferme `/boot` et l'en-tête `X-Boot-Key`, peut être contourné. `docker compose port grist
    8484` rend `127.0.0.1:8484` par défaut ;
  - `<GRIST_URL>/boot` refusé par le proxy (404) ; une requête avec l'en-tête `X-Boot-Key` dont la
    réponse ne contient pas `invalid Boot key` (le code 401 seul ne prouve rien) ; aucune ligne
    `BOOT KEY` dans le journal depuis le dernier démarrage ;
  - pour chaque organisation, ses membres, la date d'expiration du compte dédié et son créateur.
    Vérifier avec ce compte que `GET /api/orgs` liste uniquement son organisation ;
  - `docker network inspect grist_grist` : deux conteneurs, Grist et le serveur d'Escouade ;
    les valeurs des clés Grist uniquement dans les secrets du serveur Escouade, hors des fichiers versionnés ;
    depuis le conteneur de Grist, le port 4100 du serveur d'Escouade ne répond pas
    (`docker compose exec grist curl -s -m 3 http://<serveur d'Escouade>:4100/health`, refusé) ;
  - avec un proxy en conteneur, `docker network inspect grist_proxy` : deux conteneurs, Grist et le
    proxy ; `docker compose port grist 8484` ne rend rien ;
  - la destination S3 des sauvegardes, les droits de sa clé (sans suppression), le versionnage du
    bucket et sa règle de cycle de vie ; `SAUVEGARDE_AGE_DESTINATAIRES` écrit, avec les clés
    publiques des postes qui restaurent, et sur S3 des objets `.tar.gz.age` seulement ; une
    restauration d'essai depuis une archive chiffrée, avec une clé privée tenue hors de la machine ;
  - une archive de moins de 24 heures, et qui lit le journal de la tâche cron : rien d'autre ne
    signale une sauvegarde manquée. Les archives se listent par
    `docker compose exec grist python3 /opt/escouade/grist.py lister` (volume local) et
    `docker compose run --rm sauvegarde lister` (S3).

## L'apprentissage automatique

**Disponible**, désactivé par défaut pour chaque personne
([#61](https://github.com/wevalue-consulting/escouade/issues/61)). Aucun flux ne part tant qu'une
personne ne l'a pas activé pour elle-même.

L'apprentissage propose à une personne des compétences tirées de ses propres conversations. Il ajoute
un flux : le texte d'une conversation privée terminée part au **modèle par défaut de l'instance**,
celui des conversations, et à aucune autre adresse. Conception :
[`apprentissage.md`](../souverainete/apprentissage.md).

| Question | Réponse |
|---|---|
| Qui l'ouvre | Chaque personne pour elle-même, désactivé par défaut. `APPRENTISSAGE=coupe` le ferme pour toute l'instance. |
| Ce qui part | Ce que la personne a écrit et les réponses écrites du collègue IA, dans 24 000 caractères au plus. Ni pièces jointes, ni résultats d'outils, ni consignes système. La conversation est enveloppée comme un contenu non fiable. |
| Quelles conversations | Celles de la personne, dans une conversation dont elle est le seul membre, terminées après l'activation. Jamais un groupe, une conversation quittée, ni un fil du serveur (tâches programmées, relais). |
| Combien | 5 analyses par personne et 50 par instance et par jour, par défaut, réglables. |
| Qui voit une compétence apprise | Sa propriétaire seule, dans ses propres conversations avec un collègue IA que l'instance fait tourner, quand elle la choisit avec `/`. Jamais dans un relais, une tâche programmée, un point de suivi, un objectif, la mémoire, un sous-agent ni un run du serveur, et jamais chez un collègue IA à une adresse externe : ses consignes partiraient vers cette adresse. Elle n'entre pas dans le choix des outils, dont la consigne et le résultat vont au registre d'audit. Dans une conversation de groupe, le groupe lit la réponse obtenue avec sa compétence ; le texte de la compétence ne part qu'au modèle. L'administrateur ne la voit pas, ne la modifie pas et ne la supprime pas. Personne ne la pose sur un collègue IA, elle non plus : les accords d'un collègue IA se lisent par l'administrateur et par quiconque peut le lancer. Un accord qui la nommerait quand même n'y est pas lu. |
| Interrupteur de la personne | Coupé, plus rien de ses conversations n'est lu ni envoyé, y compris une conversation déjà offerte à l'analyse : l'interrupteur est relu quand l'analyse est prise, avant l'appel. Ses compétences apprises ne servent plus non plus, ni dans ses conversations ni dans son menu `/` ; elles restent dans sa liste et resservent si elle le rallume. `APPRENTISSAGE=coupe` fait de même pour toute l'instance. |
| Partage | Sur demande de la personne, après une relecture du texte et de la commande qui signale les données de mission, et une case qu'elle coche. L'administrateur valide le texte figé de la demande, sans accès à la conversation d'origine. Rien n'est partagé sans lui. Une demande retirée par la personne, ou dont elle a supprimé la compétence, ne lui est plus montrée ; une demande déjà refusée reste dans son historique. Dans l'édition personnelle, le partage n'existe pas : ses huit routes répondent 404. Sur une instance à services, l'administrateur choisit le service de la compétence, ou commune (#630). |
| Traces | Registre d'audit : acceptation (sans la commande), demande, validation, refus. Les analyses ne gardent que l'issue et les jetons, et partent avec leur conversation quand elle est supprimée. Le texte et la commande d'une proposition décidée sont effacés au bout de 30 jours, même quand l'apprentissage est coupé pour l'instance. Le journal du serveur ne reçoit, d'une étape qui échoue, que le nom de l'erreur. |
| Coût | Hors du budget de jetons par personne (`BOT_DAILY_TOKEN_BUDGET`) : les analyses ont leurs plafonds et leur compteur à part. Un balayage toutes les cinq minutes sur chaque réplica ; sans conversation à analyser, il ne fait aucun appel au modèle et ne lit pas la clé. |
| Limite connue | Les totaux de consommation que voit l'administrateur sont ceux d'une seule personne si elle est la seule à avoir activé l'apprentissage. |

Ces garanties sont tenues par des tests d'intégration sur une vraie base
(`server/tests/apprentissage.integration.test.ts`, `apprentissage-cablage.integration.test.ts`), par
des runs complets à travers le résolveur des collègues IA (`server/tests/apprentissage-livraison.test.ts`)
et par le menu `/` (`app/tests/apprentissage-menu.test.tsx`). Chaque contrôle a été retiré un à un
pour vérifier qu'un test échoue sans lui : `server/scripts/mutants-apprentissage.ts` rejoue ces
87 mutants, dont la livraison (relais, tâche programmée, objectif, sous-agent, collègue IA externe,
choix des outils), le menu et le routage de l'accueil, chacune des huit routes du partage dans l'édition personnelle et les
coûts de la boucle, et sort en erreur si l'un d'eux survit. Le test de sortie réseau, qui démarre
le serveur complet, n'est pas rejoué par mutant.

## À venir

- Messagerie par Microsoft Graph pour Exchange Online, avec les mêmes règles que la messagerie IMAP
  et SMTP (disponible en test) : envoi soumis à validation, refus de tout destinataire extérieur à
  l'organisation. Aujourd'hui, Microsoft 365 est disponible en test, sans envoi. Un écran où l'agent
  pose lui-même l'accès à sa messagerie, aujourd'hui posé par l'exploitant.
- Sortie réseau de l'image tout-en-un fermée sans règle de la plateforme : aujourd'hui, seule la
  composition avec le serveur dedans ferme celle des ordinateurs (#550).
- Correctifs issus de la [revue de l'amont v1.0.3](../securite/constats-amont-v1.0.3.md) : jetons
  Compose publiés par défaut, jeton du poste lisible par une commande, réseau des postes ouvert aux
  adresses privées, revue des collègues IA partagés. La [veille de l'amont](../securite/amont-apres-v1.0.3.md) dit ce qu'il faut
  reprendre des versions publiées depuis.
