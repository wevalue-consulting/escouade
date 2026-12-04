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

La recherche sert dans une conversation et dans une routine. Pas dans un check-in (un rappel que le
collègue IA lance de lui-même) : un check-in ne lit que les applications que la personne a branchées
avec son propre compte, et SearXNG est appelé au nom du déploiement.

**L'outil.** `web_search` prend une requête courte (400 caractères au plus) et, au choix, une langue
(`fr`, `en`, `fr-FR`, `all`…), une période (`day`, `week`, `month`, `year`) et un nombre de résultats
(10 au plus, 8 par défaut). Il renvoie, pour chaque résultat, son titre, son adresse, un court extrait
et sa date quand le moteur la donne. Il ne lit pas les pages : le collègue IA ouvre celles qu'il retient
avec son navigateur (`computer_navigate`), sous la politique réseau des postes, les règles d'action et
l'audit habituels, et répond à partir du texte de la page, pas de l'extrait. Le serveur n'a donc aucun
outil qui lirait une adresse donnée par le modèle.

**Après une recherche, chaque nouveau site demande une fois.** Les titres et extraits des résultats sont
écrits par des inconnus : la réponse de `web_search` compte comme un contenu tiers. Ouvrir ensuite un
site pas encore lu dans la conversation demande donc à la personne, une fois par site ; la suite de la
lecture sur ce site ne redemande pas. Une requête qui porte elle-même une adresse `https:` demande
aussi. Voir [Lire le web après un contenu tiers](approvals.md#lire-le-web-après-un-contenu-tiers).

**Ce qui part, et vers où.**

- Le serveur appelle une seule adresse : celle de `SEARXNG_URL`, suivie de `/search`. L'adresse
  enregistrée en base pour le connecteur n'est pas lue, et une redirection n'est pas suivie : elle est
  refusée.
- La requête de l'outil part en `POST`, dans le corps, et non dans l'adresse : elle ne s'écrit dans
  aucun journal d'accès. Le corps ne contient que la requête, la langue, la période, le format
  (`json`) et la page (`1`). Aucune donnée sur la personne ni sur le collègue IA (identifiant,
  conversation, compte, jeton) ne part, ni aucun argument que le modèle ajouterait.
- La syntaxe que SearXNG lit dans la requête est désarmée : en tête d'un mot, `!moteur` (même un
  moteur désactivé), `!!bang` (renvoi vers un site tiers), `?`, `:langue` et `<délai` perdent leur
  préfixe. SearXNG coupe les mots à tout espacement que Python reconnaît, dont des caractères de
  contrôle (U+001C à U+001F, U+0085) : ceux-ci, et tout caractère de contrôle, de format ou
  d'espacement, deviennent d'abord une espace ordinaire. Une page lue par le collègue IA ne peut pas
  lui faire choisir les moteurs.
- SearXNG transmet la requête aux moteurs qu'il interroge, depuis le déploiement. Les moteurs voient
  la requête et l'adresse IP du déploiement, jamais la personne.
- Au plus 60 recherches de l'outil par minute et par processus serveur, pour ne pas faire bannir
  l'adresse du déploiement par les moteurs. Avec plusieurs réplicas (chart Helm, deux par défaut), la
  limite d'ensemble est ce chiffre fois le nombre de réplicas : posez alors une limite commune devant
  SearXNG (proxy).
- Si le serveur sort par un proxy (`HTTP_PROXY`), nommez SearXNG dans `NO_PROXY` : sinon la requête
  passe par ce proxy, en clair si `SEARXNG_URL` est en http.

**Contenu non fiable.** Les résultats sont des textes écrits par des tiers. Le serveur ne garde que les
adresses http et https sans identifiant, et écarte la boucle locale, les adresses privées, les noms à
un seul mot (même écrits avec un point au bout) et les métadonnées du nuage ; un nom interne à
plusieurs mots (`*.svc.cluster.local`, `*.internal`) ne se reconnaît pas et passe. Il retire les
caractères de contrôle et les caractères invisibles ou de direction, coupe titres et extraits, et le collègue IA les reçoit dans l'enveloppe de contenu non fiable de tout connecteur, celle qui
empêche un texte trouvé sur le web de se faire passer pour une consigne.

**Ce que l'instance SearXNG doit avoir.** `json` dans `search.formats` de son `settings.yml`, sans quoi
elle refuse les recherches du serveur (403) ; les seuls moteurs voulus, gardés par
`use_default_settings.engines.keep_only` (un moteur seulement désactivé reste chargé) ; aucun port
publié ni route publique ; son propre nom et son propre port, que rien d'autre ne partage (la
politique réseau du navigateur de la personne admet ce nom et les noms en dessous, sur ce port) ; pas
de journal des requêtes, ni d'accès ni d'application. Ce dernier point compte aussi pour la barre d'adresse (plus
bas) : elle ouvre une page de résultats, donc la requête y est dans l'adresse (`GET /search?q=`), et
seul un journal d'accès coupé l'empêche d'être écrite (pour l'image officielle,
`GRANIAN_LOG_ACCESS_ENABLED=false`). Son limiteur intégré, conçu pour une instance publique, juge par
adresse IP : ici, le serveur et, dans l'image tout-en-un, les navigateurs des personnes l'appellent
depuis la même adresse, qu'il ne saurait pas départager. Il reste coupé : la retenue de l'outil est
celle du serveur, ci-dessus, et les recherches de la barre sont celles d'une personne qui navigue,
hors de ce budget. Un exemple d'instance se trouve dans la configuration de déploiement de
l'exploitant, hors de ce dépôt.

**Avec le chart Helm.** Quand `networkPolicy.enabled` est vrai, le serveur et les postes ne sortent
que vers l'internet public sur les ports 80 et 443 : ajoutez l'adresse et le port de SearXNG à
`networkPolicy.extraEgress` (serveur) et à `networkPolicy.computerExtraEgress` (postes, pour la barre
d'adresse). Sans cela, la recherche échoue proprement et la barre tombe sur une page d'erreur.
`computerExtraEgress` ouvre SearXNG à tous les postes, ceux des collègues IA compris : leur politique
réseau d'organisation doit alors ne pas l'admettre (plus bas).

**La barre d'adresse de l'écran Navigateur.** Des mots tapés qui ne sont pas une adresse y deviennent
une recherche. Quand `SEARXNG_URL` est posée, cette recherche s'ouvre sur la page de résultats du
SearXNG du déploiement. Ce navigateur, celui de la personne, tourne sur un poste du déploiement et
ne sort que vers l'internet public et les adresses d'Escouade ; le nom de SearXNG (et les noms en
dessous, sur son port seulement ; rien d'autre sur son réseau) s'y ajoute. C'est cette politique
réseau, et elle seule, qui lui ouvre SearXNG : la route de ce navigateur n'applique pas le contrôle de navigation des collègues IA,
et un durcissement de ce contrôle ne la ferme pas. Le poste doit être sur le même réseau que
SearXNG : c'est le cas dans l'image tout-en-un, où il tourne dans le conteneur du serveur.

Sans `SEARXNG_URL`, la recherche s'ouvre sur **Qwant**, et non sur le moteur par défaut de Chrome :
Google, Bing et DuckDuckGo sont des sociétés américaines ; Qwant est une société française, de droit
européen, qui ne profile pas ses utilisateurs et répond en partie depuis son propre index ;
Startpage, néerlandais, ne ferait que relayer la requête à Google.

La barre du navigateur d'un collègue IA, quand une personne en prend la main, cherche toujours sur
Qwant : SearXNG n'est servi qu'à la barre de la personne. Un collègue IA cherche par l'outil
`web_search`, pas en ouvrant SearXNG dans son navigateur. Quand `SEARXNG_URL` est posée, sa
navigation (adresse tapée ou lien suivi) refuse donc, sur tout port et quelle que soit sa politique
réseau : le nom de `SEARXNG_URL` et les noms en dessous ; les noms internes qui commencent par le même
mot (avec `http://searxng:8080` : `searxng.<espace>.svc`, `searxng.<espace>.svc.cluster.local`,
`searxng.internal`) ; et son adresse quand `SEARXNG_URL` en est une. Ses autres noms,
`searxng.<espace>` ou un nom public qui pointe vers son adresse (`*.nip.io`), ne sont pas des noms
internes : ni ce refus ni la règle suivante ne les retiennent, seul le filtre réseau du poste le
pourra (#112). Le nom de `SEARXNG_URL` doit donc être propre à SearXNG : tout cet hôte est
refusé aux collègues IA.

Elle refuse aussi un nom du réseau interne écrit tel quel (un seul mot comme `searxng`, même écrit
`searxng.`, ou un nom en `.local`, `.svc`, `.internal`, `.lan`, `.home.arpa` ou `.localdomain`), sauf si
une règle de domaine de sa politique réseau le couvre, sur ce port. Une règle de plage (`10.0.0.0/8`)
n'ouvre aucun nom interne à ce contrôle ; le filtre du poste, lui, admet tout autre nom qui se résout
dans la plage (`*.nip.io`, un nom d'intranet).

Ce contrôle ne juge que l'adresse que le collègue IA ouvre, telle qu'elle est écrite, sans
résolution DNS. Sous « tout autoriser », le défaut, le filtre réseau de son ordinateur ne refuse que
les métadonnées du nuage. Restent donc ouverts :

- un nom public qui pointe vers une adresse privée (`172.18.0.4.nip.io`, ou un nom dont un tiers
  change la réponse, le *DNS rebinding*), et un nom interne à plusieurs mots non réservé
  (`searxng.escouade`, un service et son espace de noms Kubernetes) ;
- ce que la page charge ou fait d'elle-même (redirection, image, script), et les formulaires,
  boutons et saisies suivies d'Entrée ;
- le terminal du collègue IA (`curl`, y compris `curl --noproxy '*'`).

Avant de poser `SEARXNG_URL`, donnez donc aux collègues IA une politique réseau d'organisation en
liste d'autorisation qui n'admet ni l'adresse de SearXNG (aucune plage qui la contient) ni aucun de ses
noms (aucune règle de domaine qui les couvre, joker ou domaine sans point compris), verrouillée si une
politique de groupe ne doit pas la remplacer. Elle ferme le navigateur et les commandes qui passent par le proxy du filtre,
pas une connexion directe du terminal (`curl --noproxy '*'`, une socket brute). Celle-ci ne se ferme
que si l'ordinateur des collègues IA n'est pas sur le réseau de SearXNG, ou si le terminal leur est
retiré (règle d'action `deny: intent == "run_command"`). Dans l'image tout-en-un, l'ordinateur tourne
dans le conteneur du serveur, donc sur le réseau de SearXNG.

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
