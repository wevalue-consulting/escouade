<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 29 · Toutes les données ouvertes de l'État, lues à la source

Statut : proposée. Écrite le 9 décembre 2026
([#870](https://github.com/wevalue-consulting/escouade/issues/870)) à la demande de Yacine,
mainteneur : donner aux collègues IA l'accès à **tout** l'open data de l'État, « feature importante à
développer en priorité ». Yacine a tranché le même jour : **l'accès à tout, sans liste de jeux
choisis**. Les faits sur le code sont relevés sur `main` au commit `0705a778`, et les numéros de ligne
renvoient à ce commit. Ceux de la spec 25, encore en revue
([PR 766](https://github.com/wevalue-consulting/escouade/pull/766)), au commit `33105302` de sa
branche. Les faits sur data.gouv.fr ont été lus le 9 décembre 2026 sur ses pages et son API
(« Sources consultées ») ; « constaté » marque un appel fait ce jour-là, sans page qui le documente.

Palier : B, l'agent du client et ses cas d'usage (proposé). Étape : v1 (proposée). Lot : briques
publiques. Rang : Yacine demande la tête du Project ; l'exception du `CLAUDE.md` (« Le Project »)
veut la confirmation de Félix (question 1).

Mots de cette spec :

- **Données ouvertes de l'État** : ce que publie data.gouv.fr, la plateforme ouverte des données
  publiques : son catalogue de jeux de données et de leurs ressources (fichiers), et son catalogue
  d'API (`dataservices`), qui a repris celui d'api.gouv.fr.
- **Jeu de données** : une fiche du catalogue (titre, producteur, licence, dernière mise à jour) et ses
  ressources.
- **Ressource** : un fichier d'un jeu (CSV, XLSX, JSON, PDF…), désigné par son identifiant (`rid`).
- **Tableau** : une ressource que l'API tabulaire de data.gouv.fr sait interroger (§3).
- **API ouverte** : une API du catalogue marquée `access_type: open`, sans clé.
- **L'application** : l'application intégrée « Données ouvertes » que cette spec ajoute (§1).

## Pourquoi

Un agent public passe une part de son temps à chercher un chiffre, une liste ou un référentiel que
l'État publie déjà : les communes d'un département, les effectifs d'un établissement, les
subventions versées, les entreprises d'un secteur, les marchés attribués, la qualité de l'eau. Tout
cela est sur data.gouv.fr, sous licence ouverte, et se lit sans clé. Un collègue IA qui sait le
trouver, l'interroger et le citer répond juste là où un assistant généraliste invente un chiffre.

Ce qui existe ne le permet pas :

- aucun collègue IA du paquet n'a d'outil de données publiques : Veille cite des textes par la
  recherche sur le web, et sa proposition de départ ne demande aucun outil
  (`examples/service-public/agents.yaml:145-168`) ;
- data.gouv.fr n'apparaît que comme une adresse d'exemple que l'ordinateur des collègues IA peut
  ouvrir (`docs/guide/administrateurs.md:3639`), c'est-à-dire de la navigation dans des pages, pas une
  lecture des données ;
- la spec 25 (Légifrance, en revue) ne met data.gouv.fr qu'en cinquième et dernière des « sources
  suivantes », « quand un cas d'usage la demande » (spec 25, §8, l. 625).

L'ampleur du catalogue interdit une liste choisie à la main : 77 642 jeux de données, 401 644
ressources, 7 307 organisations productrices et 1 625 API (`GET /api/1/site/`, constaté le 9 décembre
2026). Une liste serait toujours en retard, et le jeu utile n'y serait pas. D'où la décision de
Yacine : tout le catalogue, et le collègue IA cherche.

## Objectifs et non-objectifs

Objectifs :

- Un collègue IA cherche dans **tout** le catalogue de data.gouv.fr, lit la fiche d'un jeu et la
  liste de ses ressources (§2).
- Il interroge un tableau sans le télécharger : filtrer, trier, choisir les colonnes, compter
  (§3).
- Il trouve une API publique dans le catalogue des API et appelle les API ouvertes de l'État, en
  lecture (§5).
- Chaque chiffre qu'il en tire se cite : jeu, producteur, licence, date de dernière mise à jour,
  lien (§4), comme la Licence Ouverte le demande.
- Rien ne sort tant que l'exploitant n'a pas ouvert la source, d'un seul interrupteur, pour tout le
  catalogue à la fois (§6). Ouvert dans le profil souverain et sur la première instance.
- Un accès possible en quelques jours, par une entrée revue au catalogue pour le serveur MCP
  officiel de data.gouv.fr (§7), le temps que l'application soit livrée.

Non-objectifs :

- Une liste de jeux choisis, un réglage par jeu ou par producteur : écarté par Yacine.
- Les API à habilitation (DataPass : API Entreprise, API Particulier, Sirene v4, Légifrance sur
  PISTE…) : chacune demande une démarche de l'exploitant et un cadre juridique. Plus tard, et
  Légifrance est l'affaire de la spec 25.
- Écrire sur data.gouv.fr (publier un jeu, commenter) : l'application ne fait que lire.
- Une copie locale du catalogue : voir « Autres voies écartées ».
- Des cartes, des graphiques ou des tableaux dessinés dans la conversation : ce que rend un outil est
  du texte ; un document produit suit la spec 18.

## Ce qui existe déjà

### Ajouter une application intégrée

- Le catalogue des applications est `server/src/plugins/catalogue.ts`. Grist est l'exemple d'une
  application à clé (`catalogue.ts:1176-1222` : `transport`, `auth: { kind: "deployment-config" }`,
  `writeTools`, `readTools`). SearXNG est le modèle le plus proche d'une source publique : un hôte
  fixe `builtin://searxng`, `auth: none`, aucun outil d'écriture, offert seulement si sa variable est
  posée (`catalogue.ts:752-777`).
- Un outil qui n'est pas nommé dans `readTools` compte comme une écriture
  (`catalogue.ts:1205-1208`).
- `catalogueOffered` décide qui est offert, relu à chaque appel (`catalogue.ts:1404-1427`). Piège : un
  fournisseur que la fonction ne connaît pas est offert par défaut (`catalogue.ts:1421`) ; la spec 25
  le relève aussi (l. 286-291). Le refus d'une entrée fermée dit que rien n'a été envoyé
  (`catalogue.ts:1488-1491`).
- L'administrateur ajoute l'application dans Administration > Applications
  (`server/src/plugins/route-groups/servers.ts:190-191`), puis accorde ses outils à chaque collègue
  IA (`server/src/plugins/route-groups/grants.ts:374`, `:559`).
- Le paquet n'accorde aucun outil : « Seeding an MCP grant would be the opposite »
  (`server/src/tenant-package.ts:207-210`, spec 05, `05-briques-publiques.md:86-89`). Il peut
  proposer un départ qui demande des outils en lecture accordés (`agents.yaml:11-17`, `:144`).

### Ce que lit le modèle

- Tout résultat d'application passe par `vendorAnswer` (`server/src/plugins/tools.ts:79-97`), qui le
  marque comme contenu extérieur (`markUntrusted`, `server/src/untrusted-content.ts:63-68`, balise
  `<untrusted_data source=…>`).
- Un résultat est coupé à 20 000 caractères (`MAX_RESULT_CHARS`, `server/src/plugins/mcp.ts:41`).

### La sortie réseau et le registre

- `server/src/sovereign-defaults.ts` coupe la télémétrie et ferme quelques sorties
  (l. 20-47). Les autres sorties sont fermées par l'absence de leur variable (`SEARXNG_URL`,
  `OPENBOT_WEB_RESEARCH_VENDORS`…). La spec 08 veut chaque sortie fermée tant que l'exploitant ne
  l'ouvre pas, et tenue par un test (`08-defauts-fermes.md:62-90`).
- Un serveur MCP public s'ajoute « sur décision de l'administrateur » (`docs/guide/rssi.md:46`) :
  https exigé, pas d'adresse privée, pas d'identifiant ni de paramètre dans l'adresse
  (`customUrlRefusal`, `catalogue.ts:1862` et suivantes).
- Le guide du RSSI tient le tableau de ce qui sort du déploiement (`docs/guide/rssi.md:9-63`). La
  matrice des flux de l'homologation (#551) n'est pas encore écrite (`rssi.md:3223`).
- Le registre garde chaque appel d'outil (`mcp.call_succeeded`, `mcp.call_failed`,
  `server/src/plugins/plugin-store/calls.ts:1383-1384`), sans le contenu d'un résultat réussi
  (l. 1388-1397).

### Les specs voisines

- **Spec 25** (Légifrance, en revue) : une application intégrée `builtin://legifrance` sur le modèle
  de SearXNG, ouverte par son nom dans une nouvelle variable `OPENBOT_PUBLIC_SOURCES` (spec 25,
  l. 272-282) ; une citation et trois mentions posées par l'application, « Lu à la source »,
  « Référence vérifiée », « Non vérifié » (§3, l. 486-536) ; une compétence de citation ; les
  serveurs MCP écartés comme voie du produit, interne ou public tenu par un tiers (l. 658-664).
- **Spec 17** : une source sans clé d'instance (`auth: none`) n'est rattachée à aucun service
  (`server/src/plugins/source-service.ts:8-24`) ; elle est commune à tous.
- **Spec 18** : aucun CSV qui sort d'Escouade ne porte de formule venue du contenu
  (`18-documents-de-l-administration.md:75-78`). Un tableau de données publiques exporté y passe.

### Ce que publie data.gouv.fr (lu le 9 décembre 2026)

- **Le catalogue** : `https://www.data.gouv.fr/api/1/` (et `/api/2/` pour la recherche). La lecture
  se fait sans clé ; une clé n'est exigée qu'en écriture. La recherche de jeux prend `q`,
  `organization`, `tag`, `format`, `license`, `geozone`, `temporal_coverage`, `badge`,
  `organization_badge` (dont `public-service` et `certified`), `access_type`, `sort` (`last_update`,
  `reuses`, `views`…), `page`, `page_size`. Une fiche porte le titre, la description, le producteur,
  la licence, `last_update`, `frequency`, la couverture, et ses ressources (`url`, `format`,
  `filesize`, `last_modified`, `checksum`, `schema`). Aucune limite de débit n'est publiée pour
  cette API, et ses réponses n'en annoncent pas (constaté).
- **L'API tabulaire** : `https://tabular-api.data.gouv.fr/api`, « en version beta », lecture seule,
  « limité à 100 appels par seconde ». Elle couvre d'elle-même, en quelques minutes, les CSV et
  CSV.gz jusqu'à 100 Mo, les XLS et Parquet jusqu'à 50 Mo, les XLSX jusqu'à 12,5 Mo. Une ressource
  s'y lit par son `rid` (`/api/resources/<rid>/data/`) : filtres `colonne__exact`, `__contains`,
  `__in`, `__less`, `__greater`…, tri `colonne__sort=asc|desc`, `columns=`, pages de 50 lignes au
  plus, `meta.total`. Les agrégations (`groupby`, `count`, `sum`, `avg`, `min`, `max`) existent mais
  sont « disabled by default » et s'activent par ressource côté data.gouv.fr.
- **Le catalogue des API** (`/api/1/dataservices/`) : 1 625 API, dont 1 458 `open`, 45
  `open_with_account` (clé gratuite) et 122 `restricted` (habilitation). Chaque fiche donne
  `base_api_url`, `rate_limiting`, la documentation OpenAPI (`machine_documentation_url`) et, pour
  une API restreinte, l'adresse de la demande d'accès. api.gouv.fr redirige désormais vers ce
  catalogue (301, constaté).
- **Des API ouvertes utiles**, toutes sans clé : Recherche d'entreprises
  (`recherche-entreprises.api.gouv.fr`, 7 appels par seconde), Adresse (`data.geopf.fr/geocodage`,
  50 par seconde et par adresse IP), Découpage administratif (`geo.api.gouv.fr` ; 50 ou 10 par
  seconde, deux pages officielles se contredisent), Annuaire de l'administration
  (`api-lannuaire.service-public.gouv.fr`), Melodi de l'INSEE (`api.insee.fr/melodi/`, 20 par
  seconde), BOAMP et BODACC (`boamp-datadila.opendatasoft.com`, `bodacc-datadila.opendatasoft.com`),
  Hub'Eau (`hubeau.eaufrance.fr`), Base Carbone de l'ADEME. Avec une clé gratuite : Sirene de
  l'INSEE (`api.insee.fr/api-sirene/3.11`, 30 requêtes par minute), Météo-France.
- **Les licences** : la Licence Ouverte 2.0 domine (`lov2`, `fr-lo`), avec l'ODbL et quelques autres
  (`/api/1/datasets/licenses/`). La Licence Ouverte demande de mentionner au moins le producteur et la
  date de la dernière mise à jour, un lien suffisant, sans laisser croire à un aval officiel.
- **Le serveur MCP officiel** : `github.com/datagouv/datagouv-mcp`, sous licence MIT, en Python,
  publié en versions (des v0.2 au printemps 2026, la v1.0.0 le 4 septembre, la v1.0.3 le 16 novembre
  2026) ; une instance
  hébergée par l'équipe de data.gouv.fr à `https://mcp.data.gouv.fr/mcp`, sans authentification, en
  Streamable HTTP seulement. Son annonce du 25 février 2026, antérieure à la v1.0, le disait
  « expérimental ». Dix outils en lecture : `search_datasets`,
  `search_organizations`, `get_dataset_info`, `list_dataset_resources`, `get_resource_info`,
  `query_resource_data`, `search_dataservices`, `get_dataservice_info`,
  `get_dataservice_openapi_spec`, `get_metrics`. Il s'auto-héberge (`docker compose up -d`) ; il
  appelle alors lui-même data.gouv.fr et son API tabulaire. Il lit les fiches des API mais ne les
  appelle pas.
- **Les autres portails** nationaux (INSEE Melodi, Géoplateforme de l'IGN, data.economie.gouv.fr,
  data.education.gouv.fr, la DREES, ODRÉ…) sont moissonnés par data.gouv.fr : leurs jeux sont dans le
  catalogue. transport.data.gouv.fr s'appuie sur lui.

## Ce qu'on ajoute

### 1. L'application « Données ouvertes »

Une application intégrée en lecture seule, sur le modèle de SearXNG et de la Légifrance de la spec
25 : `builtin://donnees-ouvertes`, un transport `donnees-ouvertes` écrit dans le serveur,
`auth: none`, `writeTools` vide, tous ses outils dans `readTools`.

- **Ouverture.** Elle n'est offerte que si `donnees-ouvertes` figure dans `OPENBOT_PUBLIC_SOURCES`,
  la variable que la spec 25 propose aussi (spec 25, l. 272-282). L'issue 0 de cette spec la crée
  (§7) ; la spec 25 l'étend avec `legifrance`. Le même nom, `donnees-ouvertes`, ouvre l'entrée du §7
  et l'application : un seul interrupteur pour les données ouvertes, quelle que soit la voie.
  `catalogueOffered` la nomme explicitement, pour ne pas tomber dans le défaut ouvert de
  `catalogue.ts:1421`, et un test tient qu'elle est fermée sans la variable.
- **Hôtes.** Les adresses sont écrites dans le code : `www.data.gouv.fr` et
  `tabular-api.data.gouv.fr` pour la partie 1 ; les hôtes des API ouvertes pour la partie 2 (§5). Pas
  d'adresse fournie par le modèle, pas de redirection suivie vers un autre hôte, https seulement.
  `DONNEES_OUVERTES_ENVIRONNEMENT=demo` vise `demo.data.gouv.fr`, pour les essais.
- **Bornes.** Une réponse du serveur distant lue au plus jusqu'à 2 Mo ; un délai de 15 s par appel ;
  au plus 10 appels par seconde vers data.gouv.fr pour toute l'instance, sous la limite publiée de
  l'API tabulaire et par courtoisie pour une API qui n'en publie pas. Un refus pour cause de débit
  (429) est dit au modèle avec le délai à attendre, sans réessai automatique.
- **Ce que voit le modèle.** Un texte court, structuré, pensé pour la citation (§4), pas le JSON
  brut. Il passe par `vendorAnswer` : il est marqué comme contenu extérieur et coupé à 20 000
  caractères. Les descriptions des fiches sont écrites par les producteurs, parfois par n'importe
  quel compte : elles sont du contenu extérieur, jamais des consignes (« Risques et mesures »).
- **Le service.** Sans clé d'instance, l'application n'est rattachée à aucun service : elle est
  commune à tous (spec 17).

### 2. Chercher et lire le catalogue (partie 1)

Quatre outils :

- `search_datasets` : `query` (obligatoire), `organization`, `tag`, `format`, `geozone`, `producers`
  (un filtre, pas un classement : `public-service`, les producteurs badgés « service public », par
  défaut ; `local-authority`, les collectivités territoriales ; `all`, tout le catalogue, qui reste
  lisible en entier). Une seule valeur par recherche : l'API de data.gouv.fr ne prend qu'un badge à
  la fois (`organization_badge`), et une recherche ne fusionne jamais deux réponses, ce qui
  fausserait les pages et le total. `sort` (pertinence, `last_update`, `reuses`), `page`. Rend au
  plus 10 jeux par page, chacun avec son identifiant, son titre, son producteur, sa licence, sa
  dernière mise à jour, le nombre et les formats de ses ressources, et son lien. Le total trouvé est
  dit.
- `get_dataset` : `dataset` (identifiant ou slug). Rend la fiche : description coupée à 2 000
  caractères, producteur, licence, fréquence, couverture, dernière mise à jour, et chaque ressource
  avec son `rid`, son format, sa taille, sa dernière modification, et si elle s'interroge comme un
  tableau (§3).
- `search_organizations` : trouver un producteur (« la DREES », « la commune de Lyon ») et son
  identifiant, pour filtrer la recherche.
- `search_apis` : chercher dans le catalogue des API ; rend chaque API avec son type d'accès
  (ouverte, clé gratuite, habilitation), son producteur, son adresse de base et sa documentation.
  Pour une API à habilitation, l'outil dit qu'Escouade ne l'appelle pas et donne l'adresse de la
  demande d'accès.

### 3. Interroger un tableau (partie 1)

- `query_table` : `resource` (le `rid`), `filters` (liste de `{ column, op, value }`, avec les
  opérateurs de l'API tabulaire : `exact`, `differs`, `contains`, `in`, `less`, `greater`,
  `strictly_less`, `strictly_greater`, `isnull`, `isnotnull`), `columns`, `sort`, `page`. Rend au plus
  50 lignes, en tableau texte, avec le total de lignes qui répondent au filtre, les noms des
  colonnes, et le lien vers la ressource.
- `describe_table` : les colonnes d'un tableau, leur type détecté et quelques valeurs, par le profil
  de l'API tabulaire (`/profile/`). Le collègue IA s'en sert avant de filtrer.
- `count_table` : compter ou sommer par groupe (`group_by`, `count`, `sum`, `avg`, `min`, `max`).
  Quand data.gouv.fr a activé les agrégations sur la ressource, l'outil les lui demande. Sinon, le
  serveur d'Escouade lit les pages lui-même et calcule, jusqu'à 5 000 lignes (100 pages) ; au-delà,
  il le dit et propose un filtre. Ces calculs ont leur propre débit, 2 appels par seconde pour tous
  les calculs de l'instance à la fois, pris sur les 10 de l'instance, pour ne pas priver les autres
  appels ; un calcul s'arrête à 50 s, sous la borne de 60 s d'un appel d'outil, et dit où il s'est
  arrêté. Question 5.
- Une ressource que l'API tabulaire ne couvre pas (trop grande, PDF, JSON, ZIP) : l'outil le dit et
  donne le lien. La lecture de ces fichiers est l'issue 4 (« Découpage en issues »).

### 4. Citer une donnée

Chaque résultat de l'application se termine par sa référence, que le collègue IA recopie dans sa
réponse :

> Source : « Titre du jeu », Producteur, Licence Ouverte 2.0, mis à jour le 3 décembre 2026 —
> https://www.data.gouv.fr/datasets/…

- Le titre, le producteur, la licence et la date viennent de la fiche, jamais du modèle. La date est
  celle de la dernière mise à jour de la ressource lue, ou du jeu quand aucune ressource n'est lue.
- La mention à l'écran suit la spec 25 (§3, « Lu à la source ») : elle se pose lien par lien, par
  le serveur et pas par le modèle, en comparant les liens de la réponse à ceux que l'application a
  rendus dans la partie structurée de ses résultats. Chaque outil de cette spec rend donc, à côté du
  texte, une partie structurée : pour chaque jeu, ressource ou API lue, son lien, son titre, son
  producteur, sa licence et sa date. Un lien de la réponse vers data.gouv.fr qui n'y figure pas ne
  porte aucune mention, comme un lien vers un autre site. Si la spec 29 est livrée avant la 25, elle
  pose ce mécanisme et la 25 le reprend.
- Une compétence `cite-open-data` dit au collègue IA de citer chaque chiffre, de ne jamais donner un
  chiffre de mémoire quand une donnée publique existe, et de dire la date de la donnée quand elle a
  plus d'un an.
- Pour un tableau exporté par la personne, la règle de la spec 18 vaut : aucune formule venue du
  contenu.

### 5. Appeler les API ouvertes de l'État (partie 2)

- `call_open_api` : `api` (l'identifiant de l'API dans le catalogue), `path`, `query` (paramètres
  de requête). GET seulement, sans corps ni en-tête fournis par le modèle.
- L'API doit être `open` dans le catalogue (ou à clé gratuite, avec la clé de l'exploitant : dernier
  point), et son producteur badgé « service public » ou
  « collectivité territoriale » (question 4). L'adresse appelée est sa `base_api_url`, relue dans le
  catalogue au moment de l'appel ; le `path` ne peut pas en sortir (pas de `..`, pas d'hôte, pas de
  schéma). L'hôte doit être public : les règles de `customUrlRefusal` valent, et plus qu'elles, qui ne
  lisent que le nom (`catalogue.ts:1862` et suivantes). Le nom est résolu au moment de l'appel, une
  adresse privée, de bouclage ou celle des identifiants du cloud est refusée, et la connexion se fait
  à l'adresse vérifiée, pour qu'un nom public qui pointe vers le réseau interne ne passe pas.
- Les bornes du §1 valent, et la limite publiée de chaque API (`rate_limiting`) est respectée quand
  elle se lit.
- Le résultat (JSON le plus souvent) est rendu tel quel, coupé à 20 000 caractères, avec sa
  référence : l'API, son producteur, l'adresse appelée et l'heure.
- `get_api_doc` : la documentation OpenAPI de l'API, résumée (chemins, paramètres), pour que le
  collègue IA sache quoi appeler.
- Les API à clé gratuite (Sirene de l'INSEE, Météo-France) : une clé par API, posée par
  l'exploitant dans le coffre de l'instance (`DONNEES_OUVERTES_CLE_SIRENE`,
  `DONNEES_OUVERTES_CLE_METEO_FRANCE`), jamais dans la conversation (question 7). Livrées par #878.
  La clé ne part que dans l'en-tête que l'API documente, vers l'origine et sous le chemin écrits dans
  le code pour elle, jamais vers l'adresse qu'une fiche donnerait. Météo-France : ses fiches donnent
  la page de l'API sur son portail ; l'adresse se lit dans la description OpenAPI que la fiche donne,
  sur le portail, et n'est retenue que sous l'origine de la clé.

### 6. Ouvrir, accorder, voir

- **L'exploitant** ouvre la source : `OPENBOT_PUBLIC_SOURCES=donnees-ouvertes`, qui ouvre l'application
  (et ouvrait l'entrée du §7, retirée par #879). Fermée dans le code (règle du fork, spec 08) ; ouverte dans
  `.env.souverain.example`, avec une ligne qui dit ce qui sort
  et vers qui ; ouverte sur la première instance (dépôt privé de l'instance). Un seul interrupteur
  ouvre tout le catalogue : décision de Yacine.
- **L'administrateur** ajoute l'application dans Administration > Applications. La spec proposait
  qu'une source publique sans clé, en lecture seule, soit accordée par le paquet à ses collègues IA
  qui la demandent (Veille et Documentation, puis Subventions et Courrier pour les entreprises et les
  adresses) : ce serait une exception à la règle « le paquet n'accorde aucun outil »
  (`tenant-package.ts:207-210`). La question 3 a tranché : pas d'exception. L'administrateur accorde
  les outils à la main, comme pour Grist.
- **La personne** voit dans la conversation l'appel d'outil comme pour toute application, la
  référence dans la réponse, et la mention « Lu à la source ».
- **Le registre** garde chaque appel : l'outil, le jeu ou l'API, la ressource, le nombre de lignes
  rendues ; pas les mots de recherche (comme la question 6 de la spec 25), pas le contenu rendu.
- **Le guide du RSSI** ajoute sa ligne au tableau de ce qui sort (`rssi.md:22-63`) : les hôtes, ce qui
  part (les mots de recherche, les filtres, les identifiants de jeux), vers qui (la DINUM, qui opère
  data.gouv.fr ; les producteurs des API ouvertes pour la partie 2), la variable et son défaut. La
  même ligne ira dans la matrice des flux (#551).

### 7. Dès maintenant : une entrée revue pour le serveur MCP officiel

**Retirée par #879** : la question 8 a choisi l'application entière (`docs/decisions.md`, D14).
Ce paragraphe dit ce que l'entrée a été, de #873 à #879.

Ajouter le serveur hébergé `https://mcp.data.gouv.fr/mcp` à la main, par son adresse, ne suffit pas.
Un serveur ajouté ainsi n'a pas d'entrée revue au catalogue : chacun de ses outils compte comme une
écriture (`classifyTool`, `catalogue.ts:1616` et suivantes, « pas d'entrée, écriture »), et ce qu'il
annonce de lui-même (`readOnlyHint`) n'est pas cru (`server/src/plugins/mcp.ts:450-478`). Sous la
Vigilance renforcée du profil souverain, chaque recherche demanderait une validation à la personne,
et aucune proposition de départ du paquet ne pourrait nommer ces outils.

D'où une petite issue de code, avant l'application : une entrée du catalogue pour ce serveur, sur le
modèle des recherches web à hôte fixe (Parallel, Exa : `catalogue.ts:669-700` et suivantes) :

- `key: "datagouv-mcp"`, `host: "https://mcp.data.gouv.fr"`, `path: "/mcp"`, `auth: none`,
  `writeTools` vide, et ses dix outils nommés dans `readTools` après relecture de leur code à la
  v1.0.3. L'instance hébergée suit les versions de son équipe, pas cette relecture : un outil qu'elle
  ajouterait compterait comme une écriture, jusqu'à une nouvelle relecture ;
- offerte seulement si `donnees-ouvertes` figure dans `OPENBOT_PUBLIC_SOURCES`, qu'elle crée, nommée dans
  `catalogueOffered`, fermée sans la variable, un test pour chaque ;
- sa ligne au guide du RSSI : les mots de recherche et les identifiants partent vers le serveur de
  l'équipe de data.gouv.fr, qui appelle lui-même l'API. La spec 25 écarte un serveur MCP public
  « tenu par un tiers » (l. 663-664) : celui-ci est tenu par l'opérateur de la donnée.

Ce que ça donne : la recherche dans tout le catalogue, les fiches, l'interrogation des tableaux
(`query_resource_data`), la recherche d'API, en lecture, sans carte de validation, par le chemin de
toute application (marque du contenu extérieur, coupe, registre). Ce que ça ne donne pas : la partie
structurée et la mention du §4, l'appel des API (§5), nos bornes (§1).

À vérifier sur l'instance : que le serveur d'Escouade y joint l'extérieur en https.

L'issue 1 dira, mesures à l'appui sur l'instance, si l'application du §1 remplace cette entrée ou
s'ajoute à elle pour ce qui lui manque (question 8). Tranché : elle la remplace (question 8, #879).

## Autres voies écartées

- **Une liste de jeux choisis.** Toujours en retard sur un catalogue de 77 000 jeux, et le jeu utile
  n'y serait pas. Écartée par Yacine le 9 décembre 2026.
- **Une copie locale de tout le catalogue**, pour que rien ne sorte. 400 000 ressources, des
  centaines de gigaoctets, des mises à jour quotidiennes : hors de portée d'une instance. Une copie
  de quelques jeux de référence (communes, établissements) reste possible plus tard, sur le modèle de
  la copie locale de Légifrance (spec 25, §7), si un client ferme toute sortie.
- **Le serveur MCP officiel comme seule voie du produit.** Il est publié en versions, en v1 depuis
  septembre 2026, et tenu par l'équipe de data.gouv.fr ; c'est la voie la plus rapide, et le §7 la
  prend. Il ne suffit pas seul : il ne rend pas la partie structurée qui pose la mention du §4,
  n'appelle pas les API, n'a pas nos bornes ; hébergé, il ajoute un intermédiaire, et auto-hébergé,
  un service Python de plus à faire tourner et suivre dans chaque déploiement. Ses outils ont guidé
  ceux des §2 et §3. Question 8.
- **La navigation de l'ordinateur sur data.gouv.fr.** Possible aujourd'hui, lente, et le collègue
  IA lit des pages, pas des données : pas de filtre, pas de total, pas de référence sûre.
- **Télécharger la ressource entière et la donner au modèle.** Un CSV de 100 Mo ne tient pas dans
  un contexte ; l'API tabulaire filtre à la source.
- **Toutes les API `open`, quel que soit leur producteur.** Le catalogue accepte des API publiées
  par d'autres comptes que les services publics. Appeler n'importe laquelle, c'est laisser le
  contenu d'une fiche choisir où partent les requêtes. Limité aux producteurs badgés « service
  public » ou « collectivité territoriale » (question 4).

## Risques et mesures

| Risque | Mesure |
|---|---|
| Une fiche ou une cellule contient des consignes pour le modèle (injection). | Tout résultat est marqué comme contenu extérieur (`markUntrusted`) ; l'application ne fait que lire ; toute écriture ailleurs passe par une carte de validation ; la recherche filtre par défaut sur les producteurs « service public ». |
| Les mots de recherche révèlent un dossier (un nom, une adresse). | La ligne du guide du RSSI le dit ; la compétence demande de chercher des catégories, pas des personnes ; l'exploitant peut ne pas ouvrir la source ; le registre ne garde pas les mots. |
| Une API du catalogue pointe vers un hôte hostile. | Seules les API `open` de producteurs « service public » ou « collectivité territoriale », nom résolu et adresse publique vérifiée, https, GET, `path` borné, aucune redirection vers un autre hôte. |
| data.gouv.fr limite ou refuse nos appels. | 10 appels par seconde au plus pour l'instance, délai de 15 s, 429 dit au modèle sans réessai. |
| L'API tabulaire, en bêta, change. | Un test d'intégration sur `demo.data.gouv.fr`, hors de la CI ordinaire, et des réponses enregistrées dans les tests unitaires. Une réponse d'une autre forme est dite telle au modèle, sans source, jamais lue comme une réponse vide (#1560). |
| Un chiffre ancien cité comme actuel. | La date de dernière mise à jour est dans chaque référence ; la compétence demande de dire l'âge d'une donnée de plus d'un an. |
| Une donnée personnelle dans un jeu (un nom dans un tableau publié). | Elle est publique par décision de son producteur ; la règle d'Escouade sur la mémoire vaut : le collègue IA n'en garde rien. |
| Un résultat trop long sature le contexte. | 10 jeux ou 50 lignes par page, descriptions coupées, 20 000 caractères au plus. |

## Questions ouvertes

1. **Félix : la tête du Project ?** Yacine la demande. L'exception du `CLAUDE.md` veut ta
   confirmation. Proposé : les issues 0 et 1 en tête, les suivantes à leur palier.
2. **Félix : le défaut.** Proposé : fermé dans le code, ouvert dans le profil souverain et sur la
   première instance. L'ouvrir dans le code, même vers les hôtes de l'État, contredirait la règle du
   fork (« rien ne doit sortir du déploiement sans autorisation explicite ») et la spec 08 : il
   faudrait changer la règle elle-même, ce que la spec ne propose pas.
3. **Le paquet peut-il accorder une source publique en lecture ?** Proposé : oui, pour une source
   sans clé et sans outil d'écriture, ouverte par l'exploitant ; une exception écrite à la règle de
   la spec 05, avec son test.
   **Tranchée : non.** Le paquet n'accorde aucun outil, sans exception, comme le veut la règle de la
   spec 05. L'ouverture par l'exploitant et l'accord par un administrateur restent deux gestes
   distincts : c'est le second qui décide quel collègue IA fait partir des mots de recherche vers
   data.gouv.fr. Arbitrage de la session de pilotage le 14 décembre 2026
   ([commentaire sur #1393](https://github.com/wevalue-consulting/escouade/issues/1393#issuecomment-7714904330)), confirmé par Félix le 15 décembre 2026 vers 8 h 35 UTC (QCM de la session de pilotage du Mac).
4. **Quelles API appeler ?** Proposé : `open` et producteur badgé « service public » ou
   « collectivité territoriale ». Ou toutes les
   `open` ? Ou une liste tenue dans le code (une douzaine d'API utiles) ?
   **Tranchée : la réponse proposée** (`docs/decisions.md`, D15). Toutes les `open` ouvriraient des
   hôtes privés lus dans un catalogue que personne ne relit ; une liste dans le code serait à tenir à
   chaque nouvelle API publique. Arbitrage de la session de pilotage le 14 décembre 2026
   ([commentaire sur #876](https://github.com/wevalue-consulting/escouade/issues/876#issuecomment-7713722815)), confirmé par Félix le 15 décembre 2026 vers 8 h 35 UTC (QCM de la session de pilotage du Mac). Livrée par #876.
5. **Les comptes et sommes** quand data.gouv.fr n'a pas activé les agrégations : calculés par
   Escouade jusqu'à 5 000 lignes (proposé), ou refusés ?
6. **L'ordre avec la spec 25.** La variable `OPENBOT_PUBLIC_SOURCES` et la mention « Lu à la
   source » sont communes. L'issue 0 crée la variable ; la mention est posée par la première des deux
   specs qui la livre.
7. **Les clés gratuites** (Sirene, Météo-France) : une variable par API, ou une liste
   `DONNEES_OUVERTES_CLES` ? À trancher dans l'issue 5.
   **Tranchée : une variable par API** (`docs/decisions.md`, D16 ; par exemple
   `DONNEES_OUVERTES_CLE_SIRENE`), chacune dans le coffre de l'instance. Chaque clé se pose, se fait tourner et se retire seule ; une API sans sa
   variable reste fermée ; une liste unique mêlerait plusieurs secrets dans une même valeur. Arbitrage
   de la session de pilotage le 14 décembre 2026 ([commentaire sur #878](https://github.com/wevalue-consulting/escouade/issues/878#issuecomment-7714907596)), confirmé par Félix le 15 décembre 2026 vers 8 h 35 UTC (QCM de la session de pilotage du Mac).
8. **L'application, ou l'entrée du §7 complétée ?** Une fois l'entrée du §7 en service, l'issue 1
   mesure ce qui manque (la mention, les bornes, la qualité des réponses) et choisit : l'application
   entière du §1, ou une application réduite à la partie structurée et aux appels d'API, à côté du
   serveur MCP officiel. Proposé : l'application entière, pour ne pas dépendre d'un intermédiaire.
   **Tranchée le 15 décembre 2026 : l'application entière** (`docs/decisions.md`, D14). Proposée
   par la session de pilotage le 14 décembre
   ([commentaire sur #879](https://github.com/wevalue-consulting/escouade/issues/879#issuecomment-7713723992)),
   confirmée par Félix le 15 décembre 2026 vers 8 h 35 UTC. Essayées le 14 décembre au soir sur la
   première instance, par deux collègues IA et sur deux questions différentes : l'application a
   répondu sur la qualité de l'air en 5 appels et environ 35 s, en citant jeu, producteur, licence,
   date et lien ; le serveur MCP officiel, sur les budgets des communes, en 24 appels et environ 60 s.
   L'entrée du §7 est retirée par #879.

## Terminé quand

- Sans `donnees-ouvertes` dans `OPENBOT_PUBLIC_SOURCES`, l'application n'est pas offerte, et son appel
  est refusé sans rien envoyer : un test.
- Ouverte et accordée, un collègue IA trouve un jeu par une recherche libre, en lit la fiche, et
  interroge un tableau avec un filtre et un tri ; un test d'intégration sur `demo.data.gouv.fr` le
  vérifie, et les tests unitaires tournent sur des réponses enregistrées.
- Chaque résultat porte sa référence (titre, producteur, licence, date, lien), tirée de la fiche ;
  un test compare la référence à la fiche enregistrée.
- Aucun appel ne part vers un autre hôte que ceux écrits dans le code (partie 1) ou qu'une API
  `open` de producteur public (partie 2) : un test par refus (hôte privé, nom public qui se résout en
  adresse privée, redirection, `path` qui sort, API restreinte).
- Les bornes tiennent : 10 jeux ou 50 lignes par page, 2 Mo lus, 15 s, 10 appels par seconde.
- Le registre inscrit chaque appel sans les mots de recherche.
- Le guide des agents dit ce que le collègue IA sait faire ; le guide des administrateurs dit comment
  ouvrir et accorder ; le guide du RSSI a sa ligne. Dans le même commit que chaque partie.

## Découpage en issues

Dans l'ordre de valeur, la première d'abord :

0. **Une entrée revue au catalogue pour le serveur MCP officiel de data.gouv.fr** (§7) : l'entrée,
   ses dix outils en lecture, `OPENBOT_PUBLIC_SOURCES`, les tests du défaut fermé, la ligne du guide du
   RSSI ; puis son ouverture sur la première instance. Zone sensible (nouvel appel vers l'extérieur).
   Palier B, v1.
1. **Données ouvertes, partie 1 : le catalogue et les tableaux** (§1 à §4, §6) : l'application,
   `OPENBOT_PUBLIC_SOURCES`, les outils de recherche, de fiche et de tableau, la référence, le
   registre, les guides. Zone sensible (sortie réseau). Palier B, v1. Tranche d'abord la question 8.
2. **Données ouvertes : la compétence et le paquet** : `cite-open-data`, les consignes de Veille et
   de Documentation, et l'accord du paquet si la question 3 le permet. Palier B, v1. Après l'issue 1.
3. **Données ouvertes, partie 2 : appeler les API ouvertes de l'État** (§5). Zone sensible. Palier
   B, v1. Après l'issue 1 ; attend la question 4. Faite : #876 (question 4 tranchée, D15).
4. **Données ouvertes : les fichiers hors tableau** (PDF, JSON, ZIP hébergés par data.gouv.fr), lus
   comme une pièce jointe, avec les mêmes bornes. Palier C.
5. **Données ouvertes : les API à clé gratuite** (Sirene de l'INSEE, Météo-France), clé de
   l'exploitant. Palier C. Question 7 tranchée : une variable par API. Faite : #878, sur réponses
   simulées ; l'essai réel attend la clé (geste de l'exploitant).
6. **Retirer l'entrée du serveur MCP officiel**, si la question 8 choisit l'application entière,
   quand l'issue 1 est déployée. Palier C. Faite : #879.

## Sources consultées

Lues le 9 décembre 2026.

- [Guide de l'API de data.gouv.fr](https://guides.data.gouv.fr/llms-full.txt) (prise en main,
  authentification, FAQ des limites) et sa spécification
  ([v1](https://www.data.gouv.fr/api/1/swagger.json), [v2](https://www.data.gouv.fr/api/2/swagger.json)).
- [Chiffres du site](https://www.data.gouv.fr/api/1/site/) (77 642 jeux, 401 644 ressources, 7 307
  organisations, 1 625 API).
- [API tabulaire, fiche](https://www.data.gouv.fr/dataservices/api-tabulaire-data-gouv-fr-beta) et
  [dépôt](https://github.com/datagouv/api-tabular).
- [Catalogue des API](https://www.data.gouv.fr/dataservices) et son
  [API](https://www.data.gouv.fr/api/1/dataservices/) ; api.gouv.fr y redirige.
- [Serveur MCP de data.gouv.fr](https://github.com/datagouv/datagouv-mcp) et
  [son annonce](https://www.data.gouv.fr/posts/experimentation-autour-dun-serveur-mcp-pour-datagouv).
- [Licence Ouverte 2.0](https://github.com/etalab/licence-ouverte/blob/master/LO.md) et
  [les licences de data.gouv.fr](https://www.data.gouv.fr/pages/legal/licences).
- Les fiches des API citées au « Ce que publie data.gouv.fr », dans le catalogue des API.
