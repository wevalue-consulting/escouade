# Recherche sur le web public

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
et non par le nom propre à un fournisseur. Une déclaration de rôle n'accorde rien.

## Ajouter un fournisseur

Un fournisseur est une entrée du catalogue (`server/src/plugins/catalogue.ts`) et ses deux outils dans
`RESEARCH_TOOLS` (`shared/research.ts`). Une piste pour Escouade : un moteur de recherche hébergé dans
l'Union européenne, ou un service de l'État, exposé en serveur MCP.
