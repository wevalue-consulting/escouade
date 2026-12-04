<!-- SPDX-License-Identifier: EUPL-1.2 -->
<!-- Copyright (c) 2026 WeValue Consulting -->

# Spec 05 · Grist et Docs, briques de La Suite numérique

Statut : en revue. Version d'origine validée par Yacine le 4 décembre 2026, reprise le même jour
selon les arbitrages de Félix ([#68](https://github.com/wevalue-consulting/escouade/issues/68)) et
les deux revues Elephant-Goldfish.

Étape : v1 pour Grist sur l'instance WeValue, pilote administration pour Docs. Lot : briques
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

- Supprimer quoi que ce soit dans Grist ou Docs : aucun outil de suppression n'existe.
- Docs sur l'instance WeValue : WeValue n'utilise pas ProConnect, et #64 décrit ce qu'il lui faudrait
  (un fournisseur d'identité que Docs interroge). À reprendre dans une spec à part si WeValue le
  décide.
- Fichiers, Tchap et Visio : une spec chacun, plus tard, dans cet ordre.

## Ce qui existe déjà

- **Grist en local** : `docker/mcp/` lance Grist et un serveur MCP communautaire
  (`grist-mcp-server`), ajouté par adresse. Un collègue IA y a lu un tableau, et une écriture a
  demandé une validation. C'est une pile d'essai : image `grist:latest`, paquet npm téléchargé à
  chaque démarrage, Grist sans connexion (une seule personne), pas de sauvegarde. L'écriture n'a été
  essayée qu'avec un petit modèle local (`qwen3:8b`), qui donnait le nom du document au lieu de son
  identifiant et devinait les colonnes (`docs/souverainete/plan-retrait-intelligence.md`).
- **Le classement des outils** (`classifyTool`, `server/src/plugins/catalogue.ts`) : tout outil d'un
  serveur ajouté par adresse est une écriture, faute d'entrée de catalogue revue qui nomme ses
  lectures. Par ce serveur, chaque lecture de Grist demande donc une validation, et un spécialiste
  consulté (spec 01) n'en voit aucune.
- **Le branchement d'une application** : un hôte nommé dans `MCP_ALLOWED_HOSTS`, puis l'application
  ajoutée et ses outils accordés par un administrateur, dans Administration > Applications. Le paquet
  de l'instance refuse exprès d'ajouter une application ou d'en accorder les outils
  (`server/src/tenant-package.ts`).
- **Les jetons d'accès par personne** : Escouade sait garder un jeton d'accès par personne pour une
  application (`mcp_user_token`, mode de compte par personne).
- **Docs, en revue** (pas encore dans `main`) : la PR
  [#64](https://github.com/wevalue-consulting/escouade/pull/64), qui ferme
  [#7](https://github.com/wevalue-consulting/escouade/issues/7). Une application servie par Escouade,
  sans serveur MCP, qui présente le jeton OIDC de la personne à l'API externe de Docs. Lectures libres ;
  une seule écriture, `create_document`, sur une carte de validation fermée (« Autoriser une fois » ou
  « Refuser ») ; pas de suppression. Une pile locale reproductible, Docs et Keycloak
  (`docker/lasuite/`), et des tests contre un faux Docs. Essayée de bout en bout avec Keycloak, pas
  avec ProConnect. La PR établit que ProConnect n'offre pas `offline_access` et que ses jetons de
  renouvellement sont courts : sous ProConnect, la personne se reconnecte à Docs quand le sien
  expire.

## Ce qu'on ajoute

### 1. Grist sur l'instance WeValue (v1)

- **Grist en images figées** (arbitrage de Félix,
  [#68](https://github.com/wevalue-consulting/escouade/issues/68)) : une composition générique dans le
  dépôt `escouade`, sous `docker/`, avec une image Grist construite une fois, sans téléchargement au
  démarrage, la connexion des personnes et une sauvegarde de ses documents. Grist exécute les
  formules en Python : il tourne avec son bac à sable gVisor, la fonction `REQUEST` coupée. Toute
  administration peut reprendre la composition. Elle n'a pas de serveur MCP.
- **Une application Grist servie par Escouade**, comme Docs dans
  [#64](https://github.com/wevalue-consulting/escouade/pull/64) : Escouade appelle lui-même l'API de
  Grist. Son entrée de catalogue est revue et nomme ses lectures et ses écritures (`readTools`,
  `writeTools`) : un collègue IA lit sans demander, et un spécialiste consulté peut lire Grist
  (spec 01). L'hôte de Grist, la clé et l'espace viennent de la configuration du déploiement, jamais
  d'un appelant ni de la base.
- **Ses outils** : lister les documents de l'espace réglé et leurs tables, lire des enregistrements,
  ajouter et mettre à jour des enregistrements. Aucun outil ne supprime ni ne touche au schéma ou aux
  formules : ils n'existent pas. À chaque appel, l'application vérifie que le document demandé est
  dans l'espace réglé. Le bac à sable public s'en sert avec un document pris dans la session, sans
  outil de liste (spec 04).
- **Une clé de service limitée à un espace Grist réservé** à Escouade (même arbitrage). Dans Grist,
  une clé appartient à un compte et porte tous ses droits : c'est donc la clé d'un compte Grist
  dédié, membre de ce seul espace, créé par l'administrateur de Grist, dont la clé est changée selon
  le guide RSSI. La règle est écrite dans le guide RSSI (`docs/guide/rssi.md`) : ne mettre dans cet
  espace que ce que tous les agents de l'instance peuvent voir par un collègue IA.
- **Sur l'instance WeValue**, la composition tourne à côté d'Escouade, sur le réseau interne. Ce qui
  est propre à l'instance (adresses, secrets, espace réservé) vit dans le dépôt privé
  `escouade-wevalue`. Un administrateur active l'application Grist et accorde ses outils, pas à pas
  selon le guide administrateurs, avec captures. Une restauration de sauvegarde est essayée une fois.
- Le registre d'Escouade dit qui a demandé chaque écriture ; celui de Grist n'en voit que la clé de
  service.

### 2. Docs avec ProConnect (pilote administration)

L'application Docs de #64 fonctionne avec un fournisseur d'identité qui donne à Escouade un jeton d'accès que Docs
accepte. Avant d'engager le pilote :

- **Vérifier avec ProConnect**, sur son environnement d'essai (« intégration »), que la personne peut
  connecter son compte Docs à Escouade avec la seule portée `openid` : client OIDC d'Escouade
  accepté, jeton de renouvellement rendu, jeton accepté par l'introspection de Docs. #64 liste ce
  qui peut échouer : pas de `nonce` envoyé, `refresh_token` exigé.
- **Côté Docs**, l'exploitant de Docs doit accepter le client d'Escouade
  (`OIDC_RS_ALLOWED_AUDIENCES`). Si ce n'est pas l'administration, la demande passe par lui, et le
  pilote l'attend.
- **Compte rendu par le fournisseur**, signalé par #64 : il n'est pas comparé à la personne
  d'Escouade, si bien qu'une session restée ouverte sur un poste partagé peut ranger le compte Docs
  d'une autre personne. La connexion demande `prompt=login` et compare l'identité rendue à celle de
  la personne.
- **Repli** si ProConnect ne le permet pas : le fournisseur d'identité de l'administration, s'il
  sert aussi Docs ; sinon, Docs reste hors du pilote.
- **Jeton expiré.** Pendant un tour de la personne, consultations comprises (spec 01), l'outil Docs
  refuse par un message de refus, et la carte propose « Reconnecter Docs ». Pour une exécution sans la
  personne (routine, passage de relais livré plus tard), la tâche s'arrête et le dit à la personne,
  qui reconnecte Docs puis relance.

## Autres voies écartées

1. **Une clé d'API Grist par personne.** Le registre de Grist dirait qui a écrit. Écartée pour la v1
   (arbitrage de Félix, [#68](https://github.com/wevalue-consulting/escouade/issues/68)) : chaque Valuer devrait créer sa clé dans Grist et la coller dans
   Escouade. La clé de service limitée à un espace réservé borne ce que voit un collègue IA sans cette
   étape. À reprendre pour le pilote si
   une administration exige le registre de Grist.
2. **Une clé de service sur tout Grist.** Écartée : un collègue IA verrait tous les documents de
   l'instance, quels que soient les droits de la personne.
3. **Le serveur MCP communautaire de Grist**, figé et ajouté par adresse. Écartée : faute d'entrée de
   catalogue revue, `classifyTool` classe tous ses outils en écriture, si bien qu'aucune lecture ne
   se fait sans demander et qu'un spécialiste consulté ne lit rien (spec 01). Il offre aussi des
   outils de schéma et de formule, et le bac à sable public aurait besoin d'une seconde intégration.
   Lui écrire une entrée revue suivrait à la main les outils d'un serveur tiers.
4. **Déployer la pile `docker/mcp/` telle quelle.** Écartée : pas de connexion, pas de sauvegarde,
   des versions qui changent à chaque démarrage.
5. **Un serveur MCP pour Docs.** Écartée par
   [#64](https://github.com/wevalue-consulting/escouade/pull/64) : les deux serveurs communautaires demandent soit
   les cookies de session de la personne, soit un jeton partagé ; le serveur officiel n'est pas
   fusionné et demande des portées que ProConnect n'annonce pas.

## Risques et mesures

| Risque | Mesure |
|---|---|
| Un collègue IA lit un document Grist qu'une personne ne devrait pas voir. | Espace réservé à Escouade ; règle écrite dans le guide RSSI. |
| Le registre de Grist ne dit pas qui a écrit. | Le registre d'Escouade fait foi : personne, collègue IA, document, validation. |
| Une écriture Grist mal formée par le modèle abîme un tableau. | Carte de validation qui montre ce qui sera écrit ; sauvegarde ; choix du modèle selon la spec 06. |
| Une formule Grist exécute du code. | Aucun outil de formule ni de schéma ; Grist sous gVisor, sans `REQUEST`. |
| La clé de service fuit. | Compte Grist dédié, membre du seul espace réservé ; clé changée selon le guide RSSI. |
| Un compte Docs d'une autre personne est rangé sous la personne (poste partagé). | `prompt=login` et comparaison de l'identité rendue. |
| Une mise à jour de Grist casse l'application. | Image figée, mise à jour à la main après essai ; tests contre un faux Grist, comme Docs dans #64. |
| ProConnect ne permet pas la connexion de Docs. | Vérification avant le pilote, repli décrit plus haut. |
| Le jeton d'accès de la personne expire, souvent sous ProConnect. | Message de refus et « Reconnecter Docs » ; pas d'erreur muette. |

## Questions ouvertes

1. Grist se connecte-t-il par le même fournisseur d'identité qu'Escouade sur l'instance WeValue ?
   Proposition : oui, pour que les Valuers n'aient pas un compte de plus.

## Terminé quand

- Grist : sur l'instance WeValue, un collègue IA livré par le paquet de l'instance lit un tableau de
  l'espace réservé sans demander et le met à jour après une carte de validation, démonstration
  enregistrée.
- Un document hors de l'espace réservé n'est ni lu ni modifié par un collègue IA, même quand le
  modèle le demande, test à l'appui avec la clé du compte dédié.
- `classifyTool` classe chaque outil de l'application Grist selon son entrée revue, et un spécialiste
  consulté lit un tableau sans demander, test à l'appui.
- Le registre d'Escouade dit, pour une écriture Grist, la personne, le collègue IA, le document et
  la validation, test à l'appui.
- L'application Grist n'a aucun outil de suppression, de schéma ou de formule, et Docs aucun outil
  de suppression, test à l'appui.
- La composition générique de Grist démarre sans téléchargement, avec une image figée, la connexion
  des personnes et gVisor, vérifiée par un essai écrit dans l'issue ; une restauration de sauvegarde a
  été essayée sur l'instance WeValue, et le résultat est écrit dans son issue.
- Pages du guide `docs/guide/administrateurs.md` (brancher Grist) et `docs/guide/rssi.md` (la clé
  et l'espace réservé) à jour.
- Docs (pilote) : #64 fusionnée ; sur l'environnement d'intégration de ProConnect, une personne
  connecte Docs, un collègue IA crée un document après validation et le retrouve ; un jeton d'accès
  expiré donne un message de refus et « Reconnecter Docs », et un compte Docs rendu pour une autre
  personne est refusé, test à l'appui.
- Si ProConnect ne le permet pas, le repli est décidé et écrit dans cette spec, et l'objectif Docs
  est retiré du pilote ou reporté au fournisseur d'identité de l'administration.

## Découpage en issues

1. Grist en images figées : composition générique, connexion des personnes, sauvegarde, gVisor sans
   `REQUEST` ; guide RSSI (v1, dépôt `escouade`). Prérequis : aucun.
2. Application Grist servie par Escouade : entrée de catalogue revue, hôte, clé et espace réglés par
   le déploiement, document vérifié dans l'espace, tests contre un faux Grist ; guide administrateurs
   (v1, dépôt `escouade`, zone sensible : nouvel appel sortant). Prérequis : issue 1.
3. Grist sur l'instance WeValue : espace réservé, compte Grist dédié et sa clé, application activée
   par un administrateur, restauration essayée (v1, dépôt `escouade-wevalue`). Prérequis : issues 1
   et 2, et l'instance WeValue installée ([#19](https://github.com/wevalue-consulting/escouade/issues/19)).
4. Docs avec ProConnect : vérification, repli, reconnexion quand le jeton d'accès expire (pilote
   administration, dépôt `escouade`). Prérequis : #64 fusionnée, ProConnect (#4).
