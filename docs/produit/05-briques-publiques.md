<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 05 · Grist et Docs, briques de La Suite numérique

Statut : validée par Yacine le 4 décembre 2026, reprise le même jour selon la revue et les arbitrages
de Félix ([#68](https://github.com/wevalue-consulting/escouade/issues/68)), puis selon la seconde
revue. Étape : v1 pour Grist sur l'instance WeValue, pilote administration pour Docs. Lot : briques
publiques.

## Pourquoi

Une administration veut des collègues IA qui travaillent dans les outils qu'elle utilise déjà, ceux de
La Suite numérique, plutôt que dans ceux d'un éditeur étranger. Grist (tableaux) et Docs (documents)
sont les deux premiers.

## Objectifs et non-objectifs

Objectifs :

- Grist sur l'instance WeValue : un collègue IA lit un tableau sans demander et le met à jour après
  validation.
- Docs pour le pilote : un collègue IA lit et crée des documents avec le compte de la personne, en
  passant par ProConnect.

Non-objectifs :

- Supprimer quoi que ce soit dans Grist ou Docs.
- Fichiers, Tchap et Visio : une spec chacun, plus tard, dans cet ordre.

## Ce qui existe déjà

- **Grist en local** : `docker/mcp/` lance Grist et un serveur MCP communautaire
  (`grist-mcp-server`). Un collègue IA y lit sans validation et écrit après validation. C'est une
  pile d'essai : image `grist:latest`, paquet npm téléchargé à chaque démarrage, Grist sans
  connexion (un seul utilisateur), pas de sauvegarde. L'écriture n'a été essayée qu'avec un petit
  modèle local, qui remplit mal les paramètres d'écriture.
- **Le branchement d'une application** : un hôte nommé dans `MCP_ALLOWED_HOSTS`, puis l'application
  ajoutée dans Administration > Applications, ou par le paquet de l'instance.
- **Les identifiants par personne** : Escouade sait garder un identifiant par personne pour une
  application (`mcp_user_token`, mode de compte par personne).
- **Docs** : la PR [#64](https://github.com/wevalue-consulting/escouade/pull/64), en revue, qui ferme
  [#7](https://github.com/wevalue-consulting/escouade/issues/7). Un connecteur servi par Escouade, sans
  serveur MCP, qui présente le jeton OIDC de la personne à l'API externe de Docs. Lectures libres ;
  une seule écriture, `create_document`, sur une carte de validation fermée (« Autoriser une fois » ou
  « Refuser ») ; pas de suppression. Une pile locale reproductible, Docs et Keycloak
  (`docker/lasuite/`), et des tests contre un faux Docs. Essayée de bout en bout avec Keycloak, pas
  avec ProConnect. La PR établit que ProConnect n'offre pas `offline_access` et que ses jetons de
  renouvellement sont courts : sous ProConnect, la personne se reconnecte à Docs quand le sien
  expire.

## Ce qu'on ajoute

### 1. Grist sur l'instance WeValue (v1)

- Une composition générique dans ce dépôt, sous `docker/` : Grist et son serveur MCP, à versions
  figées (une image Grist et une image du serveur MCP construites une fois, sans téléchargement au
  démarrage), avec connexion et sauvegarde. Toute administration peut la reprendre.
- Sur l'instance WeValue, cette composition tourne à côté d'Escouade, sur le réseau interne. Ce qui
  est propre à l'instance (adresses, secrets, espace réservé) vit dans le dépôt privé
  `escouade-wevalue`.
- La connexion des personnes à Grist, et une sauvegarde de ses documents, avec une procédure de
  restauration essayée une fois.
- Une clé de service limitée à un espace Grist réservé à Escouade (arbitrage de Félix, #68). Un
  collègue IA ne voit que les documents de cet espace. La règle est écrite dans le guide RSSI
  (`docs/guide/rssi.md`) : ne mettre dans cet espace que ce que tous les agents de l'instance peuvent
  voir par un collègue IA.
- Le registre d'Escouade dit qui a demandé chaque écriture ; celui de Grist n'en voit que la clé de
  service.
- `MCP_ALLOWED_HOSTS` nomme l'hôte du serveur MCP ; l'application Grist est ajoutée par le paquet de
  l'instance.
- Le guide administrateurs explique le branchement pas à pas, avec captures.

### 2. Docs avec ProConnect (pilote administration)

Le connecteur de #64 marche avec un fournisseur d'identité qui donne à Escouade un jeton que Docs
accepte. Avant d'engager le pilote :

- **Vérifier avec ProConnect**, sur son environnement d'essai (« intégration »), que la personne peut
  connecter son compte Docs à Escouade avec la seule portée `openid` : client OIDC d'Escouade
  accepté, jeton de renouvellement rendu, jeton accepté par l'introspection de Docs. #64 liste ce
  qui peut échouer (pas de `nonce` envoyé, `refresh_token` exigé).
- **Repli** si ProConnect ne le permet pas : le fournisseur d'identité de l'administration, s'il
  sert aussi Docs ; sinon, Docs reste hors du pilote.
- **Jeton expiré.** Pendant un tour de la personne, consultations comprises (spec 01), l'outil Docs
  refuse par une phrase, et la carte propose « Reconnecter Docs ». Pour une exécution sans la
  personne (routine, passage de relais livré plus tard), la tâche s'arrête et le dit à la personne,
  qui reconnecte Docs puis relance.

## Autres voies écartées

1. **Une clé d'API Grist par personne.** Le registre de Grist dirait qui a écrit. Écartée pour la v1
   (arbitrage de Félix, #68) : chaque Valuer devrait créer sa clé dans Grist et la coller dans
   Escouade, et le serveur MCP retenu n'a pas été vérifié sur ce point. La clé de service limitée à un
   espace réservé borne ce que voit un collègue IA sans cette étape. À reprendre pour le pilote si
   une administration exige le registre de Grist.
2. **Une clé de service sur tout Grist.** Écartée : un collègue IA verrait tous les documents de
   l'instance, quels que soient les droits de la personne.
3. **Déployer la pile `docker/mcp/` telle quelle.** Écartée : pas de connexion, pas de sauvegarde,
   des versions qui changent à chaque démarrage.
4. **Un serveur MCP pour Docs.** Écartée par #64 : les deux serveurs communautaires demandent soit
   les cookies de session de la personne, soit un jeton partagé ; le serveur officiel n'est pas
   fusionné et demande des portées que ProConnect n'annonce pas.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Un collègue IA lit un document Grist qu'une personne ne devrait pas voir. | Espace réservé à Escouade ; règle écrite dans le guide RSSI. |
| Le registre de Grist ne dit pas qui a écrit. | Le registre d'Escouade fait foi : personne, collègue IA, document, validation. |
| Une écriture Grist mal formée par le modèle abîme un tableau. | Carte de validation qui montre ce qui sera écrit ; sauvegarde ; choix du modèle selon la spec 06. |
| Une mise à jour de Grist ou du serveur MCP casse le branchement. | Versions figées, mises à jour à la main après essai. |
| ProConnect ne permet pas la connexion de Docs. | Vérification avant le pilote, repli décrit plus haut. |
| Le jeton de la personne expire, souvent sous ProConnect. | Refus par une phrase et « Reconnecter Docs » ; pas d'erreur muette. |

## Questions ouvertes

1. Grist se connecte-t-il par le même fournisseur d'identité qu'Escouade sur l'instance WeValue ?
   Proposition : oui, pour que les Valuers n'aient pas un compte de plus.
2. Le paquet de l'instance WeValue ajoute-t-il l'application Grist, ou l'administrateur à la main ?
   Proposition : le paquet, pour que l'instance se reconstruise sans manipulation.

## Terminé quand

- Grist : sur l'instance WeValue, un collègue IA livré par le paquet de l'instance lit un tableau de
  l'espace réservé sans demander et le met à jour après une carte de validation ; une restauration
  de sauvegarde a été essayée ; guides administrateurs et RSSI à jour.
- La composition générique de Grist démarre sans téléchargement au démarrage, test à l'appui.
- Docs : #64 fusionnée ; sur l'environnement d'intégration de ProConnect, une personne connecte
  Docs, un collègue IA crée un document après validation et le retrouve ; ou bien le repli est
  décidé et écrit dans cette spec.

## Découpage en issues

1. Composition générique de Grist et de son serveur MCP, à versions figées, avec connexion et
   sauvegarde (v1).
2. Grist sur l'instance WeValue : espace réservé, clé de service, paquet de l'instance, guide RSSI
   (v1 ; la configuration propre à l'instance va dans `escouade-wevalue`).
3. Docs avec ProConnect : vérification, repli, reconnexion quand le jeton expire (pilote
   administration).
