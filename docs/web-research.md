# Recherche sur le web public

Escouade offre deux voies pour qu'un collègue IA cherche sur le web public :

- **SearXNG**, hébergé par le déploiement lui-même (section suivante). C'est la voie prévue pour
  Escouade : seule la requête sort, et elle part du déploiement vers les moteurs qu'il a choisis.
- trois services hérités d'OpenBot, **Parallel**, **Exa** et **Firecrawl**, hors de l'Union
  européenne et fermés par défaut (plus bas).

## SearXNG, le moteur du déploiement

[SearXNG](https://docs.searxng.org/) est un métamoteur libre (AGPL) : il interroge des moteurs de
recherche pour le compte de ses utilisateurs, sans compte ni traceur, et renvoie leurs résultats
réunis. Le déploiement le fait tourner à côté du serveur, sur un réseau interne que rien d'autre ne
voit, et l'exploitant choisit les moteurs qu'il interroge.

**Ouverture.** L'exploitant écrit l'adresse interne de son SearXNG dans `SEARXNG_URL`, par exemple
`SEARXNG_URL=http://searxng:8080`. Sans elle, ou vide, l'entrée SearXNG du catalogue n'est pas offerte
et un connecteur déjà en base est refusé à l'appel, comme pour les fournisseurs fermés. Une adresse
mal écrite refuse le démarrage du serveur : autre protocole que http ou https, identifiant ou mot de
passe dans l'adresse, requête (`?`) ou fragment (`#`), adresse de métadonnées du nuage.

**Mise en service.**

1. En tant qu'administrateur, ouvrir **Administration → Applications** et ajouter **SearXNG**. Aucune
   adresse ni clé n'est demandée : l'adresse est celle de `SEARXNG_URL`, lue à chaque appel.
2. Accorder son outil `web_search` aux collègues IA concernés (par exemple Veille).
3. Leur donner une compétence qui déclare `@research/search`, comme `research-public-web`.

**L'outil.** `web_search` prend une requête courte (400 caractères au plus) et, au choix, une langue
(`fr`, `en`, `fr-FR`, `all`…), une période (`day`, `week`, `month`, `year`) et un nombre de résultats
(10 au plus, 8 par défaut). Il renvoie, pour chaque résultat, son titre, son adresse, un court extrait
et sa date quand le moteur la donne. Il ne lit pas les pages : le collègue IA ouvre celles qu'il retient
avec son navigateur (`computer_navigate`), sous la politique réseau des postes, les règles d'action et
l'audit habituels, et répond à partir du texte de la page, pas de l'extrait. Le serveur n'a donc aucun
outil qui lirait une adresse donnée par le modèle.

**Ce qui part, et vers où.**

- Le serveur appelle une seule adresse : celle de `SEARXNG_URL`, suivie de `/search`. L'adresse
  enregistrée en base pour le connecteur n'est pas lue, et une redirection n'est pas suivie : elle est
  refusée.
- La requête de l'outil part en `POST`, dans le corps, et non dans l'adresse : elle ne s'écrit dans
  aucun journal d'accès. Le corps ne contient que la requête, la langue, la période, le format
  (`json`) et la page (`1`). Aucune donnée sur la personne ni sur le collègue IA (identifiant, conversation, compte, jeton)
  ne part, ni aucun argument que le modèle ajouterait.
- SearXNG transmet la requête aux moteurs qu'il interroge, depuis le déploiement. Les moteurs voient
  la requête et l'adresse IP du déploiement, jamais la personne.
- Au plus 60 recherches par minute pour tout le serveur, pour ne pas faire bannir l'adresse du
  déploiement par les moteurs.

**Contenu non fiable.** Les résultats sont des textes écrits par des tiers. Le serveur ne garde que les
adresses http et https sans identifiant, retire les caractères de contrôle, coupe titres et extraits,
et le collègue IA les reçoit dans l'enveloppe de contenu non fiable de tout connecteur, celle qui
empêche un texte trouvé sur le web de se faire passer pour une consigne.

**Ce que l'instance SearXNG doit avoir.** `json` dans `search.formats` de son `settings.yml`, sans quoi
elle refuse les recherches du serveur (403) ; aucun port publié ni route publique ; pas de journal des
requêtes, ni d'accès ni d'application. Ce dernier point compte aussi pour la barre d'adresse (plus
bas) : elle ouvre une page de résultats, donc la requête y est dans l'adresse (`GET /search?q=`), et
seul un journal d'accès coupé l'empêche d'être écrite (pour l'image officielle,
`GRANIAN_LOG_ACCESS_ENABLED=false`). Son limiteur intégré, conçu pour une instance publique et qui
juge par adresse IP, n'a pas d'utilité ici, où une seule adresse (le serveur) parle pour tout le monde : la limite est celle du
serveur, ci-dessus. Un exemple d'instance se trouve dans la configuration de déploiement de
l'exploitant, hors de ce dépôt.

**La barre d'adresse de l'écran Navigateur.** Des mots tapés qui ne sont pas une adresse y deviennent
une recherche. Quand `SEARXNG_URL` est posée, cette recherche s'ouvre sur la page de résultats du
SearXNG du déploiement. Ce navigateur, celui de la personne, tourne sur un poste du déploiement et
ne sort que vers l'internet public et les adresses d'Escouade ; l'origine de SearXNG (son hôte et son
port, rien d'autre sur son réseau) s'y ajoute. C'est cette politique réseau, et elle seule, qui lui
ouvre SearXNG : la route de ce navigateur n'applique pas le contrôle de navigation des collègues IA,
et un durcissement de ce contrôle ne la ferme pas. Le poste doit être sur le même réseau que
SearXNG : c'est le cas dans l'image tout-en-un, où il tourne dans le conteneur du serveur.

Sans `SEARXNG_URL`, la recherche s'ouvre sur **Qwant**, et non sur le moteur par défaut de Chrome :
Google, Bing et DuckDuckGo sont des sociétés américaines ; Qwant est une société française, de droit
européen, qui ne profile pas ses utilisateurs et répond en partie depuis son propre index ;
Startpage, néerlandais, ne ferait que relayer la requête à Google.

La barre du navigateur d'un collègue IA, quand une personne en prend la main, cherche toujours sur
Qwant : ce navigateur sort sous la politique réseau du collègue IA, qui n'admet pas SearXNG, et ne
doit pas l'admettre. Un collègue IA cherche par l'outil `web_search`, pas en ouvrant SearXNG dans son
navigateur.

## Parallel, Exa et Firecrawl

Le catalogue de connecteurs hérité d'OpenBot propose trois fournisseurs de recherche sur le web public :
**Parallel**, **Exa** et **Firecrawl**. Chacun donne à un collègue IA un outil de recherche, qui trouve
des sources pour une requête, et un outil de lecture, qui lit des pages à partir de leur adresse. Aucun
n'utilise le navigateur du collègue IA.

> **Dans Escouade, ces fournisseurs sont fermés par défaut.** Ce sont des services situés hors de
> l'Union européenne : les requêtes et adresses qu'un collègue IA leur transmet quittent le
> déploiement. Tant que l'exploitant ne les nomme pas dans `OPENBOT_WEB_RESEARCH_VENDORS`, aucun
> n'apparaît dans les connecteurs, aucun ne peut être ajouté, et l'édition personnelle n'ajoute plus
> Parallel à son premier démarrage. Leur ouverture est une décision de l'exploitant, à documenter dans
> le dossier d'homologation. À défaut, un collègue IA peut consulter le web public avec son propre
> navigateur, sous les règles d'action et l'audit habituels.

| Entrée du catalogue | Outil de recherche | Outil de lecture | Identifiant |
|---|---|---|---|
| Parallel Search | `web_search` | `web_fetch` | Aucun ; limites gérées par le fournisseur |
| Parallel Search (clé d'API) | `web_search` | `web_fetch` | Clé d'API du déploiement |
| Exa Search | `web_search_exa` | `web_fetch_exa` | Aucun ; gratuit, débit limité |
| Exa Search (clé d'API) | `web_search_exa` | `web_fetch_exa` | Clé d'API du déploiement |
| Firecrawl | `firecrawl_search` | `firecrawl_scrape` | Aucun |
| Firecrawl (clé d'API) | `firecrawl_search` | `firecrawl_scrape` | Clé d'API du déploiement |

## Activer la recherche

0. L'exploitant nomme les fournisseurs admis, séparés par des virgules :
   `OPENBOT_WEB_RESEARCH_VENDORS=parallel,exa,firecrawl` (ou une partie). Un connecteur déjà
   ajouté dont le fournisseur n'est pas nommé reste affiché, mais ses appels et la relecture de ses
   outils sont refusés. Un appel refusé est inscrit au registre d'audit ; une relecture refusée
   affiche sa raison sur la ligne du connecteur. Le retirer s'il n'est pas voulu.
1. En tant qu'administrateur, ouvrir Connecteurs et ajouter un fournisseur du catalogue. Pour les
   entrées avec clé, saisir la clé ; elle est stockée dans le coffre du serveur.
2. Accorder les outils de recherche et de lecture aux collègues IA concernés.
3. Demander une recherche au collègue IA. Il cherche, lit les sources retenues et cite leurs adresses.

## Ce qui est transmis

Le fournisseur reçoit les objectifs et requêtes choisis par le modèle, les adresses publiques
demandées et, pour Parallel, un identifiant de session. Ces éléments peuvent contenir des informations
issues de la demande de l'agent ; le collègue IA a pour consigne de ne pas transmettre d'éléments privés
inutiles à la recherche. Les conversations complètes ne sont pas transmises.

Chaque appel passe par `PluginStore.callTool`, avec les droits, les règles d'action et l'audit
habituels. Une règle peut refuser ces outils, par exemple `mcp.server == 'parallel'`.

## Les compétences déclarent des rôles

Une compétence désigne les outils de recherche par leur rôle, `@research/search` et `@research/fetch`,
et non par le nom propre à un fournisseur. Une déclaration de rôle n'accorde rien. Avec SearXNG, seul
`@research/search` trouve un outil ; la lecture passe par le navigateur du collègue IA.

## Ajouter un fournisseur

Un fournisseur est une entrée du catalogue (`server/src/plugins/catalogue.ts`) et ses outils dans
`RESEARCH_TOOLS` (`shared/research.ts`) : un outil de recherche, et soit son propre outil de lecture
(`fetch`), soit l'outil du collègue IA qui lit les pages trouvées (`reader`), comme pour SearXNG.
