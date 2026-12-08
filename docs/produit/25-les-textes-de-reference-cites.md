<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 25 · Les textes de référence, lus à la source et cités

Statut : proposée, **à confirmer par Félix**. Écrite le 8 décembre 2026
([#764](https://github.com/wevalue-consulting/escouade/issues/764)). Proposée par Yacine,
mainteneur, le même jour, après un relevé de ce qui distinguerait Escouade parmi les produits
souverains : des collègues IA qui lisent le droit et les démarches à la source, et le citent de
façon vérifiable. Le palier, l'étape et le lot ci-dessous sont des propositions, comme toute la
spec. Les faits sur le code sont relevés sur `main` au commit `e82c4e0`, et les numéros de ligne
renvoient à ce commit. Les faits sur les sources publiques ont été lus sur leurs pages publiques le
8 décembre 2026, sans compte ni connexion (« Sources consultées », en fin de spec) ; ce qui n'a pas
pu l'être est marqué « non vérifié ». Une revue d'agent (« à corriger », sur la PR 766) a été prise
en compte le même jour.

Palier : C, ce que les agents voient chaque jour ou chaque semaine (proposé) ; B si le premier
client retient un cas d'usage qui cite des textes, comme le projet de délibération
([#577](https://github.com/wevalue-consulting/escouade/issues/577)). Étape : pilote
administration (proposée). Lot : briques publiques (proposé).

Mots de cette spec :

- **Source de référence** : une base publique qui fait foi pour ce qu'elle publie, tenue par une
  administration : Légifrance pour les textes, les fiches de service-public pour les démarches,
  l'annuaire de l'administration pour les services, la base Sirene pour les entreprises. Elle est
  la même pour tout le monde.
- **Référence** : ce qui désigne un texte ou un article sans ambiguïté : sa nature, son numéro, sa
  date, et pour un article son numéro dans un code ou un texte (« article L2121-7 du code général
  des collectivités territoriales »).
- **Article, version d'article** : un article consolidé change au fil des textes qui le modifient,
  et chaque modification en crée une nouvelle version. Légifrance donne à chaque version son propre
  identifiant (`LEGIARTI…`), et relie toutes les versions d'un même article par un identifiant
  commun, le CID ; les textes et les sections suivent la même règle (« Sources consultées »). Dans
  cette spec, *l'article* se désigne par son CID, ou par un code et un numéro ; *la version*, par
  son `LEGIARTI`.
- **Version en vigueur à une date** : à une date donnée, une seule version d'un article
  s'applique. Une citation sans date ne dit pas laquelle.
- **Lu à la source** : une version d'article dont l'outil de lecture (`get_article`, point 1) a
  rendu le texte dans cette conversation. Une référence seulement trouvée par une recherche, ou
  seulement vérifiée par `check_references`, n'est pas lue ; un article cité dans le texte d'un
  article lu ne l'est pas non plus.

## Pourquoi

Un agent public ne peut pas se fier à un texte de loi cité « de mémoire » par un modèle. Un modèle
invente des références qui ont l'air justes, cite un article abrogé, ou la version d'avant une
réforme. Le cas d'usage du projet de délibération le dit : « rien ne vérifie qu'une référence de
texte existe », et la question reste à trancher entre une consigne seule et une vérification
(#577, « Ce qui manque »). La synthèse sourcée (#576) a un manque voisin, mais autre : rien ne
vérifie la page d'un document joint à laquelle renvoie un chiffre. Cette spec ne le ferme pas.

Les sources qui font foi sont publiques, et l'État les ouvre : la DILA publie Légifrance par une
API et en données ouvertes, l'annuaire de l'administration et les fiches de service-public en
données ouvertes, l'INSEE la base Sirene. Les lire à la source, et citer chaque article avec sa
version et son lien, rendrait les collègues IA fiables sur le droit et les démarches, là où un
assistant généraliste se trompe. C'est aussi un avantage d'Escouade sur les produits qui ne lisent
que le web : la source est l'administration elle-même, et ce qui sort ne part qu'à elle.

## Objectifs et non-objectifs

Objectifs :

- Un collègue IA lit un article ou un texte sur Légifrance, dans sa version en vigueur à une date,
  et le cite avec sa référence, sa date de version et son lien permanent.
- Il vérifie qu'une liste de références existe et dit, pour chacune, si elle est en vigueur,
  abrogée ou introuvable : les visas d'un projet de délibération, par exemple.
- La personne voit, dans la réponse, quelles références ont été lues à la source dans la
  conversation, et lesquelles ne l'ont pas été.
- Rien ne sort sans une variable écrite par l'exploitant. Ce qui sort est dit dans le guide du
  RSSI, et ne porte jamais la personne, le collègue IA ni la conversation.
- Une voie où rien ne sort : une copie locale des données ouvertes de Légifrance, au choix de
  l'exploitant.
- Les sources suivantes (service-public, annuaire, entreprises, marchés publics, jurisprudence),
  chacune par la même porte, quand un cas d'usage la demande.

Non-objectifs :

- **Un avis juridique.** Le collègue IA lit et cite ; il ne garantit pas une interprétation. Le
  guide des agents le dit.
- **Écrire dans une source.** Toutes ces sources se lisent ; aucune écriture n'est prévue.
- **Les textes d'une collectivité** (ses délibérations, ses arrêtés) : ils ne sont pas dans
  Légifrance. Ils se lisent dans ses documents, par les applications qui existent.
- **Remplacer la recherche sur le web.** SearXNG reste la voie pour ce qui n'est pas dans une
  source de référence (`docs/guide/administrateurs.md:2994-3011`).
- **Les bases payantes** ou réservées (éditeurs juridiques privés).
- **Une copie locale de toutes les sources.** Seule celle de Légifrance est proposée (issue 4).

## Ce qui existe déjà

### Ce que disent les collègues IA du paquet

- **Veille** cherche « les textes publiés qui concernent la question posée » et cite « chaque
  point avec la référence du texte (nature, numéro, date) ». Sa consigne lui interdit de présenter
  un souvenir comme le contenu d'un texte (`examples/service-public/agents.yaml:106-129`, consigne
  aux lignes 112-118). C'est une consigne : aucun outil du paquet ne lui donne une source de
  textes. Ses compétences, `find-a-document` et `check-a-claim`, déclarent des outils de Google
  Drive (`examples/service-public/skills.yaml:25-36` et `:72-82`), et sa proposition de départ
  demande de joindre le texte en PDF (`agents.yaml:122-129`).
- **Documentation** répond à partir des documents de l'administration et cite ses sources ; sa
  consigne lui interdit de répondre « de mémoire comme si cela venait d'une source »
  (`agents.yaml:130-152`).
- **Un PDF joint** est lu page par page, chaque page précédée de « [Page N sur M] »
  (`server/src/documents/pdf-text.ts:154`) : le collègue IA cite la page d'un texte que la personne
  a joint. Il ne sait pas si ce texte est la version en vigueur.

### La recherche sur le web et la navigation

- **SearXNG**, que l'exploitant fait tourner dans le déploiement, ouvert par `SEARXNG_URL`, donne
  un outil `web_search` qu'un administrateur accorde à un collègue IA
  (`docs/guide/administrateurs.md:2994-3011`). Le collègue IA ouvre ensuite les pages retenues
  avec son navigateur. La requête part vers les moteurs que SearXNG interroge
  (`docs/guide/rssi.md:27`).
- **La navigation de l'ordinateur des collègues IA** n'admet que les sites qu'un administrateur a
  ajoutés. Le guide donne une liste d'exemple pour les sites publics de l'État, où figurent
  `legifrance.gouv.fr` et `service-public.fr` (`docs/guide/administrateurs.md:3291-3302`). Un
  collègue IA lit donc aujourd'hui Légifrance comme une page web : du HTML, sans état juridique
  structuré, sans garantie sur la version lue.
- **Ce que la compétence de recherche demande au modèle** : n'envoyer que ce qui sert à la
  recherche, jamais une conversation entière ni un document privé
  (`examples/service-public/skills.yaml:11-23`). C'est une consigne ; le guide le dit
  (`docs/web-research.md:236-244`).

### Comment s'ajoute une source

- **Un connecteur intégré** est une entrée du catalogue (`server/src/plugins/catalogue.ts`) et un
  transport (`server/src/plugins/transport.ts:233-287`). SearXNG en est le modèle le plus proche
  (`catalogue.ts:753-778`, `server/src/plugins/searxng.ts:1-38`) :
  - l'hôte de l'entrée est un nom fixe (`builtin://searxng`), et l'adresse réelle n'est lue que
    dans la configuration, à chaque appel : une ligne de la base retouchée ne peut rien rediriger ;
  - l'entrée n'est offerte que si la variable est posée (`catalogueOffered`, `catalogue.ts:1404`,
    ligne de SearXNG à `:1420`) ; un connecteur déjà en base est refusé à l'appel sinon ;
  - seuls les champs de l'outil partent, vérifiés, dans le corps d'un `POST` ; rien sur la personne,
    le collègue IA ni la conversation ; aucune redirection suivie ;
  - un plafond de 60 recherches par minute et par processus (`docs/guide/rssi.md:27`).
- **Une clé tenue par le déploiement** se déclare `deployment-config` : écrite dans la
  configuration, relue par le transport à chaque appel, jamais en base ni à l'écran
  (`catalogue.ts:94-104`). Grist et les collections Albert l'emploient.
- **Un serveur MCP** peut aussi être branché. Interne au déploiement, il n'est admis que si son hôte
  est nommé dans `MCP_ALLOWED_HOSTS` ; public, sur décision d'un administrateur
  (`docs/guide/rssi.md:44-45`). Des serveurs MCP libres pour Légifrance existent hors d'Escouade
  (« Sources consultées ») : un exploitant pourrait donc en faire tourner un aujourd'hui, sans code
  d'Escouade (voir « Autres voies écartées »).

### Ce que lit le modèle, et la marque du contenu extérieur

- **Toute réponse d'un connecteur** arrive au modèle dans l'enveloppe du contenu non fiable
  (`vendorAnswer`, `server/src/plugins/tools.ts:79-97`) : c'est une donnée, jamais une consigne.
- **Une conversation qui a lu un contenu tiers** porte la marque du contenu extérieur : ouvrir
  ensuite un site pas encore ouvert dans la conversation demande à la personne, sur une carte
  fermée (`server/src/approvals/outside-content.ts:20-74`). Un texte lu sur Légifrance par un
  connecteur poserait cette marque, comme toute réponse de connecteur.
- **Les adresses dans un résultat d'outil** ne sont pas cliquables quand elles sont nues ; un
  connecteur qui écrit lui-même un lien entre crochets ou entre chevrons le garde cliquable. Dans la
  réponse du collègue IA, les liens restent des liens (`docs/guide/agents.md:110-114`,
  `docs/guide/rssi.md:835-850`).

### Le service et les tâches

- **Une source lue avec une clé de l'instance** porte un service, ou « commune », sur une instance
  à services ; sans l'un ni l'autre, elle est fermée (spec 17, point 3). Le serveur l'applique
  (`decideSourceService`, `server/src/plugins/source-service.ts:35-83`) : la personne lit alors
  « <Application> n'est rattachée à aucun service déclaré et n'est pas commune. Rien n'a été lu. »
  (`:72`). L'administrateur choisit « Commune à tous les services » ou un service
  (`app/src/components/plugins/source-services.tsx:155`, `docs/guide/administrateurs.md:1386`).
- **Ce que ce classement vise** : les accès au jeton du déploiement, les comptes partagés d'un
  courtier qui ont un schéma d'authentification, et chaque collection Albert (`sourceServiceKey`,
  `source-service.ts:8-24`). Une entrée `deployment-config` autre qu'Albert n'y entre pas : son
  accès est `credential: "none"` (`server/src/plugins/access.ts:112`). Une entrée Légifrance
  déclarée ainsi échapperait donc à la règle de la spec 17 sans que personne l'ait décidé ; le
  point 1 l'y range (question 10).
- **Dans un point de suivi**, seule une lecture d'une application que la personne a connectée
  elle-même passe sans carte ; la recherche SearXNG sert en conversation et dans une tâche
  programmée (`docs/guide/administrateurs.md:3008-3010`, `server/src/approvals/service.ts:486-496`).

### Ce que publient les sources (vérifié sur leurs pages publiques)

- **Légifrance, par l'API de la DILA sur PISTE.** Gratuite après inscription sur le portail PISTE ;
  l'application de l'exploitant accepte les conditions d'utilisation de l'API Légifrance et reçoit
  un identifiant et un secret de client, échangés contre un jeton OAuth 2.0. L'API offre la
  recherche et la consultation (un article, un texte, un code). Sa fiche sur data.gouv.fr la dit
  en accès restreint, avec des « appels API […] limités par quotas par jetons d'accès », et donne
  l'adresse du bac d'essai de PISTE. Le montant des quotas, les adresses exactes et le paramètre
  de date de version sont non vérifiés : les conditions d'utilisation en PDF n'ont pas été lues en
  entier.
- **Légifrance en données ouvertes.** La DILA publie les bases LEGI (codes, lois et règlements
  consolidés, depuis 1945) et JORF (édition « Lois et décrets » du Journal officiel, depuis 1990) en
  XML, sur un serveur HTTPS public (`echanges.dila.gouv.fr/OPENDATA/`), avec leurs DTD. Sur
  data.gouv.fr, la fiche de LEGI annonce une mise à jour quotidienne et une couverture depuis le
  1er janvier 1945 ; celles de LEGI et de JORF portent la Licence Ouverte 1.0 (`fr-lo`, « Licence
  Ouverte / Open Licence »). Reste à confirmer qu'elle vaut pour les fichiers du serveur de la DILA
  eux-mêmes. La taille de l'archive complète est non vérifiée.
- **Les fiches de service-public et l'annuaire de l'administration.** Publiées par la DILA en
  données ouvertes, sous la Licence Ouverte, réutilisables « sous réserve de mentionner la source et
  la date de mise à jour de l'information ». L'annuaire a une API ouverte, mise à jour chaque jour
  ouvré ; la fiche de sa base locale porte la Licence Ouverte 1.0, la fiche de l'API renvoie à la
  version 2.0. Service-public a changé de domaine le 1er octobre 2025 pour
  `service-public.gouv.fr`, et l'ancienne adresse redirige vers la nouvelle ; la liste d'exemple du
  guide des administrateurs donne encore l'ancienne (#768).
- **Les entreprises.** L'API Recherche d'entreprises ne demande pas de clé et se met à jour chaque
  jour à partir de Sirene, sans toutes ses données ni les entreprises non diffusibles ; l'API Sirene
  de l'INSEE demande une clé gratuite, limitée à 30 requêtes par minute.
- **Les marchés publics.** Les avis du BOAMP sont publiés par la DILA sous Licence Ouverte 1.0
  (`fr-lo`), par une API ouverte.
- **La jurisprudence.** Judilibre, l'API de la Cour de cassation, passe par PISTE, gratuite après
  inscription ; les décisions sont pseudonymisées.

## Ce qu'on ajoute

### 1. Légifrance, une application intégrée en lecture seule (issue 1)

Une entrée « Légifrance » dans le catalogue, sur le modèle de SearXNG : un hôte fixe
(`builtin://legifrance`, nom proposé), un transport `legifrance`, une clé `deployment-config`,
aucune écriture (`writeTools` vide). Un administrateur l'ajoute dans Administration > Applications,
puis accorde ses outils aux collègues IA qui en ont besoin.

**Ce qui l'ouvre.** L'entrée n'est offerte que si l'exploitant a écrit, lui-même :

- `PISTE_CLIENT_ID` et `PISTE_CLIENT_SECRET`, l'identifiant et le secret de l'application que
  l'exploitant a créée sur PISTE (noms proposés ; les mêmes serviront à Judilibre) ;
- `legifrance` dans `OPENBOT_PUBLIC_SOURCES`, la liste des sources de référence ouvertes (nom
  proposé, sur le modèle de `OPENBOT_WEB_RESEARCH_VENDORS`). Une clé posée ne suffit pas : chaque
  source s'ouvre par son nom.

Sans l'un ou l'autre, l'entrée n'est pas offerte, et un connecteur déjà en base est refusé à
l'appel sans rien envoyer, comme SearXNG (`catalogueOffered`). Une valeur vide compte comme absente.
`sovereign-defaults.ts` n'a rien à écrire. L'absence ne ferme pourtant l'entrée que si elle a sa
branche :

- **le piège** : `catalogueOffered` offre toute entrée dont il ne connaît pas le fournisseur
  (`if (!WEB_RESEARCH_VENDORS.includes(vendor)) return true;`, `catalogue.ts:1421`). Une entrée
  Légifrance sans branche placée avant cette ligne serait offerte sans aucune variable ;
- **le refus** : celui d'une entrée fermée nomme aujourd'hui `OPENBOT_WEB_RESEARCH_VENDORS`
  (`closedEntryRefusal`, `catalogue.ts:1491`). Légifrance a sa phrase, qui nomme les variables
  qui manquent, jamais leur valeur, comme celle de SearXNG (`:1489-1490`).

**Les adresses.** Les adresses de PISTE sont écrites dans le code, pas dans la configuration :
deux pour la production (le jeton, l'API), deux pour le bac d'essai, que choisit
`PISTE_ENVIRONMENT=sandbox` (nom proposé), pour les essais de l'exploitant. L'exploitant n'en saisit
aucune, et le guide du RSSI nomme les quatre ; l'issue les relève dans la documentation de PISTE.
Le transport n'appelle que les deux de l'environnement choisi, ne suit aucune redirection, et refuse
une réponse trop longue sans la lire jusqu'au bout.

**Trois outils, qui lisent** (noms proposés, en anglais comme les autres outils) :

- `get_article` : un article, désigné par son CID, ou par un code (ou un texte) et un numéro
  d'article ; une date, aujourd'hui par défaut. Rend la version en vigueur à cette date, avec son
  texte. Un identifiant de version (`LEGIARTI…`) passé à l'outil est ramené à son article : l'outil
  rend la version en vigueur à la date demandée, et dit si c'est celle qu'on lui a passée.
- `check_references` : jusqu'à 20 références d'un coup (nombre proposé), chacune avec sa date. Rend,
  pour chacune : trouvée ou introuvable, l'identifiant de la version en vigueur à cette date, et
  son état (en vigueur, abrogée, modifiée depuis, pas encore en vigueur). Aucun texte. C'est
  l'outil des visas d'un projet.
- `search_texts` : une recherche par mots, 200 caractères au plus (nombre proposé), dans un fonds
  (codes, textes consolidés, Journal officiel) et une période. Rend au plus 10 résultats, chacun
  avec sa référence et son CID, sans texte : le collègue IA lit ensuite l'article par
  `get_article`.

**Ce que rend un article.** Deux parties. La partie structurée : la référence en clair, le CID de
l'article, l'identifiant de la version rendue (`LEGIARTI`), son état, les dates de début et de fin
de cette version, la date demandée, le lien permanent de cette version, et la date de la lecture.
Puis le texte, à part, borné (20 000 caractères, nombre proposé, avec la mention de la coupe). Le
connecteur écrit le lien entre chevrons, pour qu'il reste cliquable (`docs/guide/rssi.md:835-850`),
et une ligne « Lu sur Légifrance (DILA) le <date> ». Une référence introuvable rend « introuvable »
et rien d'autre : jamais l'article voisin, jamais le résultat d'une recherche à sa place. Un article
abrogé est dit abrogé, avec la date de son abrogation. `check_references` rend la même partie
structurée, sans le texte. L'application ne lit que la partie structurée (point 3). La forme exacte
des liens permanents, et la façon dont ils portent la version, se vérifient dans l'issue.

**Ce qui sort.** Le guide du RSSI le dit, ligne par ligne :

- pour le jeton : l'identifiant et le secret de l'application, vers l'adresse du jeton de PISTE ;
- pour `get_article` et `check_references` : des références et des dates, rien d'autre ;
- pour `search_texts` : les mots de la recherche, choisis par le modèle, et les filtres. Ces mots
  peuvent venir de la demande de la personne, comme pour SearXNG ; ils partent par PISTE, la
  plateforme d'API de l'État, à la DILA, et à personne d'autre. Ils sont nettoyés comme ceux de
  SearXNG (aucun caractère qu'un écran n'affiche pas) et bornés à 200 caractères. La compétence
  (point 6) demande de n'y mettre ni nom de personne ni donnée du dossier ;
- jamais l'identité de la personne, du collègue IA, ni la conversation ; aucun en-tête choisi par un
  appelant ; seuls les champs vérifiés de l'outil, dans le corps d'un `POST`.

**Le plafond.** Comme SearXNG : un plafond d'appels par minute et par processus serveur (60,
proposé, à ajuster aux quotas de PISTE quand ils seront lus). Un quota atteint chez PISTE rend au
collègue IA un refus qui le dit, et à la personne une phrase en français ; aucun nouvel essai
automatique.

**Le contenu extérieur.** La réponse arrive dans l'enveloppe de tout connecteur (`vendorAnswer`) et
pose la marque du contenu extérieur (question 4). Un texte de loi est une donnée : une phrase d'un
article ne donne aucune consigne au collègue IA.

**Le service.** Légifrance se lit avec la clé PISTE de l'instance : c'est une source à clé de
l'instance, et la règle de la spec 17 (point 3) s'y applique sans exception (question 10).
`sourceServiceKey` la classe par application, comme un serveur au jeton du déploiement, bien que sa
clé soit `deployment-config`. Sur une instance à services, l'administrateur la déclare « Commune à
tous les services » (ou la rattache à un service) ; tant qu'elle n'est ni l'une ni l'autre, elle
est fermée, avec la phrase d'aujourd'hui. Sur une instance sans services déclarés, rien ne change.
Le guide des administrateurs dit qu'une source de référence se déclare commune : elle ne rend que
des données publiques, et rien de ce qu'Escouade garde.

**Les tâches.** Comme SearXNG : en conversation et dans une tâche programmée. Dans un point de
suivi, une lecture qui n'est pas celle d'une application de la personne demande, par la règle
d'aujourd'hui (`service.ts:486-496`) ; rien ne change.

**Le registre.** Chaque appel est inscrit, comme celui de tout connecteur : l'outil, les références
lues ou vérifiées, le nombre de résultats d'une recherche. Ni les mots d'une recherche, ni le texte
rendu (question 6), comme le registre des collections Albert, qui ne garde « jamais la question ni
les passages » (`docs/guide/rssi.md:31`).

### 2. Ce que contient une citation

Le collègue IA cite un texte sous cette forme, que la compétence lui donne (point 6) :

- la référence en clair : « article L2121-7 du code général des collectivités territoriales » ;
- la version : « dans sa version en vigueur au 8 décembre 2026 », ou à la date que la question
  demande (la date d'une séance, par exemple) ;
- le lien permanent de la version lue, tel que l'outil l'a rendu ;
- et, quand il rapporte le contenu, la phrase qu'il s'apprête à résumer, entre guillemets.

Une référence que la source n'a pas trouvée n'est jamais présentée comme un texte : elle est dite
« introuvable sur Légifrance » et marquée « à vérifier ». Une référence tirée de la mémoire du modèle
ou d'un document de la personne, et non lue à la source, est dite telle.

### 3. La mention « Lu à la source » dans la réponse (issue 3)

À l'écran, chaque lien vers Légifrance de la réponse du collègue IA porte une courte mention, fixe,
écrite par l'application (le skill `openbot-copy` fixe les mots ; textes proposés) :

- « Lu à la source » quand la version du lien (son `LEGIARTI`) est celle dont `get_article` a rendu
  le texte dans cette conversation ;
- « Référence vérifiée » quand cette version n'a été rendue que par `check_references` : la
  référence existe et son état à la date demandée est connu, mais son texte n'a pas été lu
  (question 11) ;
- « Non vérifié » sinon : un lien écrit de mémoire ou recopié d'une page, un résultat de
  `search_texts` jamais ouvert, un article cité dans le texte d'un autre, ou une autre version de
  l'article que celle qui a été lue.

**Ce que lit l'application.** Seulement la partie structurée des résultats de `get_article` et de
`check_references` : l'identifiant de la version rendue, ses dates, et l'outil qui l'a rendue.
Jamais un identifiant relevé dans le texte d'un article, ni dans les résultats de `search_texts`.
Elle le fait à partir des résultats d'outil de la conversation, qu'elle a déjà (question 5).

**Les dates de la version.** La mention donne aussi, au survol et au clavier, les dates de la
version lue (« en vigueur du … au … ») et le jour de la lecture. Limite : la mention dit quelle
version a été lue, pas qu'elle est celle de la date écrite dans la phrase du collègue IA ;
l'application ne compare pas ces deux dates, mais les dates montrées permettent à la personne de le
faire. Un lien qui ne désigne pas une version (l'article sans date, une page de recherche) porte
« Non vérifié ».

La mention est un texte, pas seulement une couleur, et se lit au clavier et par un lecteur d'écran
(spec 03, « Accessible »). Elle ne change ni le lien ni le texte du modèle. Les liens vers d'autres
sites ne portent aucune mention. Une référence écrite sans lien n'a pas de mention : la compétence
demande un lien pour chaque référence.

Ce n'est pas un contrôle de sécurité : c'est une aide à la relecture. Le registre, lui, garde ce
qui a été lu (point 1).

### 4. Vérifier une liste de références

Pour un projet de délibération (#577), le collègue IA passe les visas qu'il a écrits par
`check_references`, avec la date de la séance, avant de rendre le projet. Chaque visa introuvable
ou abrogé est marqué « à vérifier » dans le projet, avec la raison. La compétence le demande ; la
mention du point 3 montre à la personne ce qui a été vérifié (« Référence vérifiée ») et ce qui a
été lu (« Lu à la source »). C'est la réponse de cette spec à la
question laissée ouverte par #577 : une vérification à la source, et pas une recherche sur le web.

### 5. Ce que voit la personne

- **L'administrateur**, dans Administration > Applications : l'entrée « Légifrance », avec une
  phrase qui dit ce qu'elle lit et ce qui sort (texte proposé : « Codes, lois et règlements,
  lus sur Légifrance (DILA) dans leur version en vigueur à la date demandée. Lecture seule. Seuls
  des références et les mots d'une recherche partent à la DILA. »). Sans les variables, l'entrée
  n'apparaît pas, comme SearXNG.
- **L'agent**, dans la conversation : l'étape de l'outil, comme pour tout connecteur, avec la
  référence lue ; la réponse et ses mentions (point 3).
- **Les refus** (quota atteint, clé refusée par PISTE, source fermée) : une phrase en français, par
  un code que l'application traduit (spec 11, règle des codes d'erreur), jamais le texte de PISTE.

### 6. La compétence et le paquet (issue 2)

- **Une compétence** `cite-a-legal-text` (slug proposé), qui déclare les trois outils de Légifrance,
  et dont la consigne demande : lire chaque texte par l'outil avant de le citer ; citer sous la forme
  du point 2, lien compris ; passer une liste de visas par `check_references` ; ne jamais garder
  une référence introuvable sans « à vérifier » ; ne mettre dans une recherche que des mots de droit,
  ni nom de personne ni donnée du dossier. La compétence n'accorde rien : l'administrateur accorde
  les outils (`skills.yaml:6-8`).
- **Veille** et **Documentation** reçoivent la compétence dans le paquet par défaut. Veille reçoit
  une proposition de départ qui vérifie les visas d'un projet, avec les outils qu'elle demande.
- Sans l'application branchée, la compétence le dit, et le collègue IA aussi : la règle de la
  consigne de Documentation (« si tu n'as pas d'outil pour une source […] dis-le simplement »)
  vaut.

### 7. La copie locale, où rien ne sort (issue 4)

Au choix de l'exploitant, `legifrance-locale` dans `OPENBOT_PUBLIC_SOURCES` (nom proposé) : le
serveur télécharge les bases LEGI et JORF depuis le serveur de données ouvertes de la DILA, les
range dans la base PostgreSQL du déploiement avec un index de recherche en texte intégral en
français, et les met à jour chaque jour. Les trois outils lisent alors cette copie :

- **ce qui sort** : le seul téléchargement, qui ne porte rien sur la personne, le collègue IA ni la
  conversation ; aucune référence, aucun mot de recherche ;
- **ce qu'il en coûte** : la place (non vérifiée, à mesurer), le temps d'un premier import, une tâche
  de mise à jour, et une migration ;
- **la date de la copie** : chaque réponse dit « Lu dans la copie de Légifrance du <date> ». Une copie
  de plus de trois jours (proposé) le dit au collègue IA, qui le dit à la personne ;
- **la licence** : les fiches de LEGI et de JORF sur data.gouv.fr portent la Licence Ouverte 1.0 ;
  qu'elle vaille pour les fichiers du serveur de la DILA se confirme avant l'issue.

Cette voie sert l'exploitant dont l'homologation refuse tout appel vers l'extérieur pendant une
conversation. Elle vient après l'issue 1, qui prouve l'usage à moindre coût.

### 8. Les sources suivantes

Chacune par la même porte : une entrée du catalogue, un transport en lecture, ouverte par son nom
dans `OPENBOT_PUBLIC_SOURCES`, avec sa clé si elle en demande une, sa ligne dans le guide du RSSI et
sa ligne dans la matrice des flux (#551). Ordre proposé (question 9) :

1. **Service-public : les fiches de démarches et l'annuaire de l'administration** (issue 5). Pour
   répondre à un usager ou à un collègue : quelle démarche, quel service compétent, quelles
   coordonnées. L'annuaire a une API sans clé ; les fiches sont publiées en données ouvertes, une
   copie locale est donc possible dès le départ.
2. **Les entreprises**, par l'API Recherche d'entreprises, sans clé : un fournisseur, un
   demandeur de subvention, un titulaire de marché.
3. **Les marchés publics**, par l'API du BOAMP.
4. **La jurisprudence**, par Judilibre, avec les clés PISTE du point 1.
5. **Les jeux de données de data.gouv.fr**.

Une source ne s'ajoute que quand un cas d'usage la demande, et chacune est son issue.

### 9. Les guides

- **Le guide des administrateurs** : une section « Brancher Légifrance », à côté de « Ouvrir la
  recherche sur le web » : créer l'application sur PISTE, accepter les conditions, poser les
  variables, ajouter l'application, la déclarer « Commune à tous les services » sur une instance à
  services (point 1, « Le service »), accorder les outils ; puis la copie locale.
- **Le guide du RSSI** : une ligne dans « Ce qui sort du déploiement » (fermée par défaut, ce qui
  l'ouvre, les adresses, ce qui part, le registre), et une par source suivante.
- **Le guide des agents** : demander un texte, lire une citation, ce que veulent dire « Lu à la
  source », « Référence vérifiée » et « Non vérifié », les dates de la version montrées au survol,
  et les limites : la mention ne compare pas ces dates à celle de la phrase, et une citation n'est
  pas un avis juridique.
- **`docs/configuration.md`** : les variables.
- **La matrice des flux** du dossier de sécurité type (#551), si elle est fusionnée avant : une
  ligne par adresse.

## Autres voies écartées

1. **La recherche sur le web, puis la page de Légifrance.** Possible aujourd'hui (SearXNG, puis la
   navigation, si l'administrateur admet `legifrance.gouv.fr`). Écartée comme réponse à #577 : la
   requête part aux moteurs choisis par SearXNG ; la page est du HTML, sans état juridique
   structuré, et la version lue n'est pas sûre ; rien ne permet de marquer une référence comme lue.
   Elle reste la voie de ce qui n'est pas dans une source de référence.
2. **Un serveur MCP pour Légifrance, dans le déploiement.** Un exploitant peut en faire tourner un
   aujourd'hui (`MCP_ALLOWED_HOSTS`). Écarté comme voie du produit : le code n'est pas relu ici, la
   clé PISTE vit dans ce programme, le format de la citation et du lien n'est pas tenu, ce qui sort
   n'est pas borné par Escouade, et le guide du RSSI ne peut pas le décrire. L'exploitant qui le
   fait le fait à ses risques ; le guide le dira.
3. **Un serveur MCP public tenu par un tiers.** Écarté : les mots de la recherche partiraient chez un
   opérateur inconnu, et la clé serait la sienne ou devrait lui être confiée.
4. **Les textes déposés dans une collection Albert.** Écartée : une copie figée, sans version ni
   état, qui vieillit sans le dire.
5. **La copie locale d'abord.** Écartée comme premier pas : elle coûte une migration, une tâche de
   mise à jour et de la place, avant d'avoir prouvé l'usage. Elle reste l'issue 4.
6. **Une vérification automatique de toutes les références d'une réponse, par le serveur, après le
   tour.** Écartée en v1 (question 8) : elle enverrait à la DILA des références que le collègue IA
   n'a pas choisi d'envoyer, et un appel de plus à chaque réponse ; la mention du point 3 suffit à
   la relecture.
7. **Une consigne seule.** Ce que fait Veille aujourd'hui. Écartée : un modèle qui invente une
   référence la présente avec la même assurance qu'une vraie.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Les mots d'une recherche portent une donnée du dossier (un nom de bénéficiaire) | Bornés à 200 caractères, nettoyés ; la compétence demande des mots de droit ; ils ne partent qu'à l'API de l'État (PISTE, DILA) ; le guide du RSSI le dit ; la copie locale (issue 4) supprime le flux |
| Le collègue IA cite une référence sans l'avoir lue | La mention « Non vérifié » ou « Référence vérifiée » à l'écran, tirée de la seule partie structurée des résultats ; `check_references` pour une liste ; la compétence |
| Une version périmée présentée comme en vigueur | Chaque réponse porte la version rendue (`LEGIARTI`), la date demandée et les dates de cette version ; la mention les montre à la personne (point 3) ; la copie locale dit son âge |
| Le quota de PISTE atteint en pleine séance de travail | Plafond par minute dans Escouade ; un refus qui le dit en français ; la copie locale pour un usage intensif |
| La clé PISTE fuit | Elle reste dans la configuration, jamais en base, à l'écran ni dans le registre (`deployment-config`) ; elle ne donne accès qu'à des données publiques |
| Un texte lu contient une phrase qui ressemble à une consigne | L'enveloppe du contenu non fiable et la marque du contenu extérieur, gardées (question 4) |
| PISTE change ses adresses ou son format | Les adresses sont dans le code, avec un test du format sur des réponses enregistrées ; un changement casse le test, pas la conversation en silence |
| La copie locale prend trop de place | Mesurée avant l'issue 4 ; elle reste une option de l'exploitant |
| Un agent prend la citation pour un avis juridique | Le guide des agents le dit ; la compétence ne conclut pas à la place de l'agent |

## Questions ouvertes

1. **Les sources de la première issue.** Proposition : Légifrance seul, codes et textes consolidés
   (LEGI) et Journal officiel (JORF), par l'API sur PISTE.
2. **La voie.** Proposition : une application intégrée en lecture seule (point 1) ; la copie
   locale ensuite, au choix de l'exploitant (point 7) ; un serveur MCP n'est pas la voie du produit.
3. **Les variables.** Proposition : `PISTE_CLIENT_ID` et `PISTE_CLIENT_SECRET` pour les clés,
   `OPENBOT_PUBLIC_SOURCES` pour ouvrir chaque source par son nom, `PISTE_ENVIRONMENT=sandbox` pour
   le bac d'essai ; les quatre adresses dans le code.
4. **La marque du contenu extérieur après une lecture de Légifrance.** Proposition : gardée, comme
   pour tout connecteur. Une exception pour les sources de référence toucherait
   `server/src/approvals/` pour un gain faible : ouvrir un nouveau site après avoir lu un article
   demandera une fois.
5. **Où se calculent les mentions du point 3.** Proposition : dans l'application, à partir de la
   partie structurée des résultats d'outil de la conversation. Une version lue dans une
   consultation, dont le fil n'est pas dans la conversation, s'affiche « Non vérifié » ; si cela
   gêne, le serveur rendra plus tard les versions lues avec la réponse.
6. **Ce que garde le registre.** Proposition : l'outil, les références lues ou vérifiées, le nombre
   de résultats ; ni les mots d'une recherche, ni le texte rendu.
7. **La date par défaut.** Proposition : le jour de l'appel, à l'heure de Paris ; le collègue IA
   passe une autre date quand la question en porte une (la date d'une séance, d'un fait).
8. **Vérifier toutes les références d'une réponse, par le serveur.** Proposition : non en v1 (voie
   écartée 6) ; à reprendre si la mention ne suffit pas aux relecteurs.
9. **L'ordre des sources suivantes.** Proposition : service-public (fiches et annuaire), entreprises,
   marchés publics, jurisprudence, data.gouv.fr ; chacune quand un cas d'usage la demande.
10. **Le service (spec 17, point 3).** Proposition : Légifrance entre dans la règle de la spec 17
    sans exception. `sourceServiceKey` la classe par application ; sur une instance à services,
    l'administrateur la déclare « Commune à tous les services », et elle reste fermée tant qu'il ne
    l'a pas fait. L'autre voie : une exception écrite dans le code pour les sources de référence,
    ouvertes à tous sans déclaration puisqu'elles ne rendent que des données publiques. Elle
    épargne un geste à l'administrateur, mais fait une exception à la règle de la spec 17, et se
    décide avec elle.
11. **Une troisième mention, « Référence vérifiée ».** Proposition : oui, pour une version que
    `check_references` seul a rendue : la référence existe et son état est connu, mais son texte n'a
    pas été lu. L'autre voie : deux mentions, et une référence vérifiée sans être lue porte « Non
    vérifié ». Plus simple, mais la vérification des visas (point 4) ne se verrait pas à l'écran.
12. **Palier et étape.** Proposition : palier C, étape pilote administration, pour les issues 1 à 3 ;
    plus tard pour les issues 4 et 5, sauf si l'homologation du premier client refuse tout appel
    vers l'extérieur (issue 4) ou si un cas d'usage d'accueil des usagers est retenu (issue 5).
    Palier B si le premier client retient #577 ou un autre cas d'usage qui cite des textes.

## Terminé quand

1. Quand manque l'une de ces trois valeurs, `PISTE_CLIENT_ID`, `PISTE_CLIENT_SECRET` ou
   `legifrance` dans `OPENBOT_PUBLIC_SOURCES`, l'entrée Légifrance n'est pas offerte, et un
   connecteur déjà en base est refusé à l'appel sans aucune requête, avec une phrase à lui qui nomme
   les variables qui manquent, jamais leur valeur. Une valeur vide compte comme absente. Sa branche
   précède, dans `catalogueOffered`, la ligne qui offre un fournisseur inconnu
   (`catalogue.ts:1421`). Testé en retirant chaque valeur tour à tour.
2. Avec elles, le transport n'appelle que les deux adresses de PISTE de l'environnement choisi,
   parmi les quatre écrites dans le code, jamais l'adresse rangée en base, et refuse une
   redirection. Testé contre un serveur simulé.
3. La requête de `get_article` et de `check_references` ne porte que des références et des dates ;
   celle de `search_texts`, des mots bornés et nettoyés et des filtres ; aucune ne porte la
   personne, le collègue IA ni la conversation. Testé en lisant la requête envoyée.
4. Un article rendu porte, dans sa partie structurée, sa référence, son CID, l'identifiant de la
   version rendue, son état, les dates de cette version, la date demandée et son lien permanent
   entre chevrons ; puis son texte, borné ; le tout dans l'enveloppe du contenu non fiable. Un
   identifiant de version passé à `get_article` est ramené à son article, et la réponse dit quand la
   version rendue est une autre. Un article abrogé est dit abrogé ; une référence introuvable rend
   « introuvable » et rien d'autre. Testé sur des réponses enregistrées (issue 1, prérequis).
5. Sur une instance à services, Légifrance non classée est refusée à l'appel avec la phrase de la
   spec 17 (`source-service.ts:72`), sans aucune requête vers PISTE ; déclarée « Commune à tous les
   services », elle est lue par une personne de chacun de deux services. Sur une instance sans
   services, elle se lit sans déclaration. Testé.
6. Au-delà du plafond, et sur un quota atteint chez PISTE, l'appel est refusé avec un code que
   l'application traduit en français ; aucun nouvel essai automatique. Testé.
7. Chaque appel est inscrit au registre avec l'outil et les références, sans les mots d'une
   recherche ni le texte rendu. Testé.
8. Dans la réponse, un lien vers Légifrance dont la version est celle que `get_article` a rendue
   dans la conversation porte « Lu à la source » ; une version que `check_references` seul a
   rendue, « Référence vérifiée » ; tout autre lien vers Légifrance, « Non vérifié », même quand son
   identifiant figure dans le texte d'un article lu ou dans un résultat de `search_texts` ; un lien
   vers un autre site, rien. La mention montre les dates de la version et le jour de la lecture, et
   se lit au clavier et par un lecteur d'écran. Test de composant.
9. Sur un projet de délibération fictif, avec un visa juste, un visa abrogé et un visa inventé,
   Veille, avec la compétence, rend les deux derniers marqués « à vérifier » avec leur raison.
   Démontré ; et testé avec un modèle injecté qui appelle `check_references`, contre des réponses
   enregistrées de la source.
10. Avec la copie locale (issue 4), aucune requête ne part vers PISTE ; seul le téléchargement part
    vers le serveur de la DILA ; chaque réponse dit la date de la copie. Testé.
11. Le guide des administrateurs, celui du RSSI, celui des agents et `docs/configuration.md` le
    disent, dans le commit de chaque issue ; la matrice des flux de #551 a sa ligne si elle existe.

## Découpage en issues

Toutes dans ce dépôt ; lot : briques publiques (proposé). Les noms nouveaux (`builtin://legifrance`,
le transport `legifrance`, `PISTE_CLIENT_ID`, `PISTE_CLIENT_SECRET`, `PISTE_ENVIRONMENT`,
`OPENBOT_PUBLIC_SOURCES`, les trois outils, la compétence `cite-a-legal-text`, les codes du
catalogue) sont des propositions que l'issue confirme. L'ouverture sur une instance se fait dans sa
configuration, hors de ce dépôt.

**Bancs de mutants.** Un banc exige que chaque passage qu'il cherche apparaisse une seule fois dans
son fichier, et s'arrête sinon (`mutants-searxng.ts:581-584`, `mutants-grist.ts:671-674`). Une
entrée Légifrance recopiée d'un passage cherché casserait donc un banc sans toucher au passage
d'origine : ainsi l'entrée de Grist, que `mutants-grist.ts` désigne par son commentaire et
`auth: Object.freeze({ kind: "deployment-config" })`. L'issue écrit ses propres lignes, et lance le
contrôle à sec (`server/tests/bancs-mutants-a-sec.test.ts`) avant sa PR. Une issue qui change un
passage cherché met son banc à jour dans la même PR (`CLAUDE.md`). Les bancs qui cherchent dans les
fichiers que l'issue 1 touchera :

- `catalogue.ts` : `mutants-searxng.ts` (la ligne de SearXNG de `catalogueOffered`, `:1420`),
  `mutants-grist.ts` (l'entrée de Grist, `return entry?.auth.kind === "deployment-config"` de
  `configurationRefusal`), et `mutants-compte-oauth.ts`, `mutants-invitation.ts`,
  `mutants-lasuite.ts` ;
- `tools.ts` : `mutants-searxng.ts` (l'enveloppe de `vendorAnswer`, la branche
  `else if (reader) provider = …`) et `mutants-invitation.ts` ;
- `access.ts` : `mutants-grist.ts` (`"deployment-config": "none",`) et `mutants-invitation.ts` ;
- `transport.ts` : `mutants-lasuite.ts` ;
- `server/src/config.ts` : `mutants-searxng.ts` (`if (searxngProblem) {`), `mutants-vigilance.ts`,
  `mutants-dictee-navigateur.ts`, `mutants-retrait-intelligence.ts` ;
- `app/src/lib/i18n/server-words.ts`, pour les codes de refus : `mutants-compte-oauth.ts`,
  `mutants-elision.ts`, `mutants-menage-v1.ts` ;
- `server/src/plugins/plugin-store/calls.ts` : `mutants-consultation.ts`, `mutants-grist.ts`,
  `mutants-invitation.ts`, `mutants-lasuite.ts`, `mutants-memoire-service.ts`,
  `mutants-vigilance.ts` ;
- `source-service.ts` et un nouveau fichier du transport de Légifrance : aucun banc.

1. **Légifrance, une application intégrée en lecture seule.** L'entrée du catalogue, le transport,
   les trois outils, les variables, les adresses de PISTE, le plafond, le registre, les codes de
   refus, le classement de la source par `sourceServiceKey` (§1, §2, §5). Le guide des
   administrateurs, du RSSI, `configuration.md`. Palier C, étape pilote administration. **Zone
   sensible : oui**, un nouvel appel vers l'extérieur (`CLAUDE.md`, « Zones sensibles »).
   Prérequis : un geste humain, qu'aucune session d'agent ne fait (elle ne crée aucun compte) : un
   mainteneur crée sur PISTE l'application de bac d'essai, accepte les conditions de l'API
   Légifrance, et garde son identifiant et son secret hors du dépôt ; l'issue le dit par sa ligne
   « Attend : » tant que l'application n'existe pas (`CLAUDE.md`, « Rendre une carte »). En
   attendant, les tests partent de réponses écrites d'après la documentation publique de PISTE ;
   l'issue dit lesquelles restent à confronter au bac d'essai. Recoupe #551 (la matrice des flux).
   Bancs : ceux du paragraphe ci-dessus, pour chaque fichier que l'issue touche.
2. **La compétence, Veille et Documentation.** La compétence `cite-a-legal-text`, la consigne, le
   paquet par défaut, la proposition de départ de Veille, et la démonstration sur un projet de
   délibération fictif (§2, §4, §6). Le guide des agents. Palier C, étape pilote administration.
   Zone sensible : non. Prérequis : issue 1. Recoupe #577. Bancs : aucun.
3. **La mention « Lu à la source » dans la réponse.** L'application relève, dans la seule partie
   structurée des résultats de `get_article` et de `check_references` de la conversation, les
   versions rendues, et pose l'une des trois mentions à côté de chaque lien vers Légifrance de la
   réponse, avec les dates de la version (§3). Le guide des agents. Palier C, étape pilote
   administration. Zone sensible : non, elle ne change ni ce qui sort ni une décision du serveur.
   Prérequis : issue 1. Avant de toucher à l'écran, le skill `modern-web-guidance` et
   `openbot-copy` (`CLAUDE.md`). Bancs : aucun, sauf si l'issue touche les passages que
   `mutants-identite.ts` cherche dans `chat-transcript.tsx`, ou que `mutants-consultation.ts`
   cherche dans `tool-activity.tsx` et dans `app/src/lib/plugins/tool-result.ts`
   (`withoutUntrustedEnvelope(asText(text))`, `:84`).
4. **La copie locale de Légifrance.** Le téléchargement, l'import, l'index en français, la mise à
   jour, la date de la copie, les outils qui la lisent (§7). Le guide des administrateurs et du RSSI.
   Palier C, étape plus tard, sauf question 12. **Zone sensible : oui**, une migration et un nouvel
   appel vers l'extérieur. Prérequis : issue 1 ; la licence des fichiers et la place mesurées.
   Bancs : aucun connu.
5. **Service-public : les fiches de démarches et l'annuaire.** Deux sources de plus par la même
   porte (§8, 1). Le guide des administrateurs, du RSSI et des agents. Palier C, étape plus tard,
   sauf question 12. **Zone sensible : oui**, de nouveaux appels vers l'extérieur. Prérequis :
   issue 1. Bancs : comme l'issue 1. Service-public demande de citer la source et la date de mise
   à jour de chaque information : la réponse de l'outil les porte.

Les sources suivantes (entreprises, marchés publics, jurisprudence, data.gouv.fr) ont chacune leur
issue, créée quand un cas d'usage la demande.

## Sources consultées

Pages publiques lues le 8 décembre 2026, sans compte ni connexion.

- [API Légifrance, sur data.gouv.fr](https://www.data.gouv.fr/dataservices/legifrance/), et sa
  [fiche en JSON](https://www.data.gouv.fr/api/1/dataservices/legifrance/) (accès restreint,
  quotas par jeton, bac d'essai) ;
  [conditions d'utilisation de l'API Légifrance, sur PISTE](https://piste.gouv.fr/images/cgu/DILA_Legifrance_Beta_v2.pdf)
  (PDF, non lu en entier).
- [LEGI : codes, lois et règlements consolidés](https://www.data.gouv.fr/datasets/legi-codes-lois-et-reglements-consolides)
  ([fiche en JSON](https://www.data.gouv.fr/api/1/datasets/legi-codes-lois-et-reglements-consolides/) :
  licence `fr-lo`, mise à jour quotidienne, depuis 1945) ;
  [JORF : l'édition « Lois et décrets » du Journal officiel](https://www.data.gouv.fr/datasets/jorf-les-donnees-de-l-edition-lois-et-decrets-du-journal-officiel)
  ([fiche en JSON](https://www.data.gouv.fr/api/1/datasets/jorf-les-donnees-de-l-edition-lois-et-decrets-du-journal-officiel/) :
  licence `fr-lo`).
- Le CID et les versions d'un article, décrits par la bibliothèque libre pylegifrance :
  [CID, consolidation et versions](https://pylegifrance.github.io/pylegifrance/en/concepts/cid-and-versioning/).
- [Service-public : mise à disposition des données](https://www.service-public.gouv.fr/a-propos/donnees-ouvertes)
  (la source et la date de mise à jour à mentionner) ;
  [annuaire de l'administration, base de données locales](https://www.data.gouv.fr/api/1/datasets/service-public-gouv-fr-annuaire-de-ladministration-base-de-donnees-locales/)
  (fiche en JSON, licence `fr-lo`) ;
  [présentation de l'API Annuaire de l'administration, par la DILA](https://echanges.dila.gouv.fr/OPENDATA/RefOrgaAdminEtat/Documentation/DILA_API-Annuaire_l_administration_Service-public.gouv.fr_Presentation_20251001.pdf).
- [API Recherche d'entreprises](https://www.data.gouv.fr/dataservices/api-recherche-dentreprises) ;
  [API Sirene](https://www.data.gouv.fr/dataservices/api-sirene-open-data).
- [API BOAMP](https://www.data.gouv.fr/datasets/api-boamp)
  ([fiche en JSON](https://www.data.gouv.fr/api/1/datasets/api-boamp/) : licence `fr-lo`).
- [API Judilibre](https://www.data.gouv.fr/dataservices/api-judilibre) ;
  [conditions d'utilisation des données ouvertes, sur PISTE](https://piste.gouv.fr/images/cgu/CGU_open_data_V8.pdf)
  (PDF, non lu en entier).
- Un serveur MCP libre pour Légifrance, hors d'Escouade, cité pour la voie écartée 2 :
  [mcp-server-legifrance](https://glama.ai/mcp/servers/@pylegifrance/mcp-server-legifrance/blob/3c20aa7fc5a8b60d024f6276ca0f813ecb5d8d6f/src/server.py),
  bâti sur la bibliothèque [pylegifrance](https://pylegifrance.github.io/pylegifrance/en/concepts/piste-oauth/),
  qui décrit aussi l'accès par PISTE.
